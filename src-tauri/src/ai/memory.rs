use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::sync::Arc;

use once_cell::sync::Lazy;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::ai::client::{
    chat_completion_stream_with_effort, chat_completion_stream_with_progress, extract_json_block,
    truncate_chars, AI_REASONING_EFFORT_DEFAULT, AI_STREAM_CANCELLED_ERR,
    AI_STREAM_IDLE_TIMEOUT_SECS, AI_STREAM_TOTAL_TIMEOUT_SECS,
};
use crate::ai::knowledge;
use crate::ai::rag::{load_local_chapter, search_book_bm25_scoped};
use crate::models::{
    AiChapterSummaryResult, AiChatTurn, AiMemorySyncResult, AiRecapResult, AiTextResult,
    AiUsageStats, AppSettings, BookAiMemory, ChapterExtraction, ChapterMemoryEntry,
    ExtractedCharacter, ExtractedClue, ExtractedEvent, ExtractedFaction, ExtractedParticipant,
    ExtractedRelationship, MemoryCharacter, MemoryClue, MemoryFaction, StoryEvent,
};
use crate::storage::{stable_id, Storage};

const SPOILER_REDACTED_STATUS: &str = "防剧透已隐藏";

#[derive(Clone)]
pub struct MemoryClearGuard {
    pub global_seq: Arc<AtomicU64>,
    pub global_snapshot: u64,
    pub book_seq: Arc<AtomicU64>,
    pub book_snapshot: u64,
}

impl MemoryClearGuard {
    pub fn is_cleared(&self) -> bool {
        self.global_seq.load(Ordering::SeqCst) != self.global_snapshot
            || self.book_seq.load(Ordering::SeqCst) != self.book_snapshot
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ParsedMemoryPayload {
    chapters: Vec<ParsedChapterEntry>,
    characters: Vec<ParsedCharacter>,
    factions: Vec<ParsedFaction>,
    clues: Vec<ParsedClue>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ParsedChapterEntry {
    chapter_index: Option<usize>,
    summary: String,
    key_events: Vec<String>,
    characters_mentioned: Vec<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ParsedCharacter {
    name: String,
    aliases: Vec<String>,
    role: String,
    status: String,
    first_chapter: Option<usize>,
    last_chapter: Option<usize>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ParsedFaction {
    name: String,
    description: String,
    last_chapter: Option<usize>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ParsedClue {
    title: String,
    detail: String,
    status: String,
    first_chapter: Option<usize>,
    last_chapter: Option<usize>,
}

pub fn resolve_memory_model(settings: &AppSettings) -> String {
    let mem = settings.ai_memory_model.trim();
    if !mem.is_empty() {
        mem.to_string()
    } else {
        settings.ai_model.trim().to_string()
    }
}

/// Strictly isolate book memory to facts introduced at or before `max_chapter_index`.
pub fn filter_memory_for_chapter(memory: &BookAiMemory, max_chapter_index: usize) -> BookAiMemory {
    let chapters = memory
        .chapters
        .iter()
        .filter(|(&idx, _)| idx <= max_chapter_index)
        .map(|(&idx, entry)| (idx, entry.clone()))
        .collect();

    let characters = memory
        .characters
        .iter()
        .filter(|c| c.first_chapter <= max_chapter_index)
        .map(|c| {
            let mut cloned = c.clone();
            if cloned.last_chapter > max_chapter_index {
                cloned.aliases = Vec::new();
                cloned.role = "（后续章节有新动态，已隐藏防剧透）".to_string();
                cloned.status = SPOILER_REDACTED_STATUS.to_string();
                cloned.last_chapter = max_chapter_index;
            }
            cloned
        })
        .collect();

    let factions = memory
        .factions
        .iter()
        .filter(|f| f.last_chapter <= max_chapter_index)
        .cloned()
        .collect();

    let clues = memory
        .clues
        .iter()
        .filter(|c| c.first_chapter <= max_chapter_index)
        .map(|c| {
            let mut cloned = c.clone();
            if cloned.last_chapter > max_chapter_index {
                cloned.detail = "（后续章节已推进，当前进度下已隐藏防剧透）".to_string();
                cloned.status = SPOILER_REDACTED_STATUS.to_string();
                cloned.last_chapter = max_chapter_index;
            }
            cloned
        })
        .collect();

    BookAiMemory {
        book_id: memory.book_id.clone(),
        updated_at: memory.updated_at.clone(),
        chapters,
        characters,
        factions,
        clues,
    }
}

fn push_bounded(out: &mut String, used_chars: &mut usize, max_chars: usize, line: &str) -> bool {
    let line_len = line.chars().count();
    if *used_chars + line_len <= max_chars {
        out.push_str(line);
        *used_chars += line_len;
        true
    } else {
        let remaining = max_chars.saturating_sub(*used_chars);
        if remaining > 4 {
            out.push_str(&truncate_chars(line, remaining));
            *used_chars = max_chars;
        }
        false
    }
}

/// Format anti-spoiler character/faction/clue/summary memory into a bounded context string.
pub fn build_memory_context(
    memory: &BookAiMemory,
    max_chapter_index: usize,
    max_chars: usize,
) -> String {
    if max_chars == 0 {
        return String::new();
    }
    let filtered = filter_memory_for_chapter(memory, max_chapter_index);
    if filtered.chapters.is_empty()
        && filtered.characters.is_empty()
        && filtered.factions.is_empty()
        && filtered.clues.is_empty()
    {
        return String::new();
    }

    let mut out = String::new();
    let mut used = 0usize;

    if !filtered.characters.is_empty() {
        let mut chars = filtered.characters;
        chars.sort_by(|a, b| b.last_chapter.cmp(&a.last_chapter));
        if !push_bounded(&mut out, &mut used, max_chars, "【已知人物】\n") {
            return out;
        }
        for c in chars.into_iter().take(30) {
            let line = if c.status == SPOILER_REDACTED_STATUS {
                format!(
                    "- {}（首次见于第{}章，后续动态已防剧透隐藏）\n",
                    c.name,
                    c.first_chapter.saturating_add(1)
                )
            } else {
                let alias_str = if c.aliases.is_empty() {
                    String::new()
                } else {
                    format!("（别名：{}）", c.aliases.join("、"))
                };
                format!(
                    "- {}{} | 定位：{} | 状态：{} | 初见：第{}章\n",
                    c.name,
                    alias_str,
                    if c.role.is_empty() { "未知" } else { &c.role },
                    if c.status.is_empty() { "未知" } else { &c.status },
                    c.first_chapter.saturating_add(1)
                )
            };
            if !push_bounded(&mut out, &mut used, max_chars, &line) {
                return out;
            }
        }
        let _ = push_bounded(&mut out, &mut used, max_chars, "\n");
    }

    if !filtered.factions.is_empty() && used < max_chars {
        let mut factions = filtered.factions;
        factions.sort_by(|a, b| b.last_chapter.cmp(&a.last_chapter));
        if !push_bounded(&mut out, &mut used, max_chars, "【势力与设定】\n") {
            return out;
        }
        for f in factions.into_iter().take(15) {
            let line = format!("- {}：{}\n", f.name, f.description);
            if !push_bounded(&mut out, &mut used, max_chars, &line) {
                return out;
            }
        }
        let _ = push_bounded(&mut out, &mut used, max_chars, "\n");
    }

    if !filtered.clues.is_empty() && used < max_chars {
        let mut clues = filtered.clues;
        clues.sort_by(|a, b| b.last_chapter.cmp(&a.last_chapter));
        if !push_bounded(&mut out, &mut used, max_chars, "【线索与伏笔】\n") {
            return out;
        }
        for cl in clues.into_iter().take(20) {
            let line = if cl.status == SPOILER_REDACTED_STATUS {
                format!(
                    "- {}（首次出现于第{}章，后续进展已防剧透隐藏）\n",
                    cl.title,
                    cl.first_chapter.saturating_add(1)
                )
            } else {
                let status = if cl.status.is_empty() {
                    "推进中"
                } else {
                    &cl.status
                };
                format!("- {} [{}]：{}\n", cl.title, status, cl.detail)
            };
            if !push_bounded(&mut out, &mut used, max_chars, &line) {
                return out;
            }
        }
        let _ = push_bounded(&mut out, &mut used, max_chars, "\n");
    }

    if !filtered.chapters.is_empty() && used < max_chars {
        if !push_bounded(&mut out, &mut used, max_chars, "【近期已读章节记忆】\n") {
            return out;
        }
        // Pack most recent chapters first while budget permits, then keep them clearly labeled
        let mut recent: Vec<&ChapterMemoryEntry> = filtered.chapters.values().rev().collect();
        let mut picked: Vec<&ChapterMemoryEntry> = Vec::new();
        let mut preview_used = used;
        for entry in recent.drain(..) {
            let est = entry.chapter_title.chars().count() + entry.summary.chars().count() + 18;
            if preview_used + est > max_chars && !picked.is_empty() {
                break;
            }
            picked.push(entry);
            preview_used += est;
            if picked.len() >= 18 {
                break;
            }
        }
        picked.reverse();
        for entry in picked {
            let events = if entry.key_events.is_empty() {
                String::new()
            } else {
                format!("（要点：{}）", entry.key_events.join("；"))
            };
            let line = format!(
                "- 第{}章 {}：{}{}\n",
                entry.chapter_index.saturating_add(1),
                entry.chapter_title,
                entry.summary,
                events
            );
            if !push_bounded(&mut out, &mut used, max_chars, &line) {
                return out;
            }
        }
    }

    out.trim().to_string()
}

fn clean_string_list(items: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in items {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let key = trimmed.to_lowercase();
        if seen.insert(key) {
            out.push(trimmed.to_string());
        }
    }
    out
}

fn merge_aliases(existing: &mut Vec<String>, incoming: Vec<String>, primary_name: &str) {
    let primary_lower = primary_name.trim().to_lowercase();
    let mut seen: HashSet<String> = existing.iter().map(|s| s.trim().to_lowercase()).collect();
    for raw in incoming {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let key = trimmed.to_lowercase();
        if key == primary_lower {
            continue;
        }
        if seen.insert(key) {
            existing.push(trimmed.to_string());
        }
    }
}

/// Merge parsed LLM JSON memory update into `memory` safely:
/// - Handles 1-based off-by-one chapterIndex returned by models (both single-chapter and full-batch shifts).
/// - Only writes chapter summaries belonging to `requested_indices`.
/// - Deduplicates characters/factions by name and clues by title (case-insensitive trimmed).
/// - Preserves earliest `first_chapter`, latest `last_chapter`, and refuses to let older sync overwrite newer status.
pub fn merge_memory_update_json(
    memory: &mut BookAiMemory,
    raw_json: &str,
    chapter_titles: &HashMap<usize, String>,
    requested_indices: &[usize],
) -> Result<Vec<usize>, String> {
    if requested_indices.is_empty() {
        return Ok(Vec::new());
    }

    let extracted = extract_json_block(raw_json);
    let parsed: ParsedMemoryPayload = serde_json::from_str(&extracted)
        .map_err(|e| format!("AI 返回的记忆 JSON 无法解析，未修改本地记忆: {e}"))?;

    let req_set: HashSet<usize> = requested_indices.iter().copied().collect();
    let min_req = *requested_indices.iter().min().unwrap_or(&0);
    let max_req = *requested_indices.iter().max().unwrap_or(&0);

    let explicit_indices: Vec<usize> = parsed
        .chapters
        .iter()
        .filter_map(|c| c.chapter_index)
        .collect();
    let all_shift_match = !explicit_indices.is_empty()
        && explicit_indices
            .iter()
            .all(|&idx| idx >= 1 && req_set.contains(&(idx - 1)));
    let batch_shifted_1based =
        all_shift_match && explicit_indices.iter().any(|idx| !req_set.contains(idx));

    let normalize_entity_chapter = |raw: Option<usize>, fallback: usize| -> usize {
        match raw {
            Some(v) => {
                let adjusted = if batch_shifted_1based {
                    v.saturating_sub(1)
                } else {
                    v
                };
                if requested_indices.len() == 1 {
                    requested_indices[0]
                } else {
                    adjusted.min(max_req)
                }
            }
            None => fallback,
        }
    };

    let now = chrono::Local::now().to_rfc3339();
    let mut updated_indices: Vec<usize> = Vec::new();
    let mut updated_set: HashSet<usize> = HashSet::new();

    for entry in parsed.chapters {
        let summary = entry.summary.trim().to_string();
        if summary.is_empty() {
            continue;
        }
        let resolved_idx = if requested_indices.len() == 1 {
            requested_indices[0]
        } else {
            match entry.chapter_index {
                Some(idx) if batch_shifted_1based && idx >= 1 && req_set.contains(&(idx - 1)) => {
                    idx - 1
                }
                Some(idx) if !batch_shifted_1based && req_set.contains(&idx) => idx,
                _ => continue,
            }
        };

        if !req_set.contains(&resolved_idx) {
            continue;
        }

        let title = chapter_titles
            .get(&resolved_idx)
            .cloned()
            .unwrap_or_else(|| format!("第{}章", resolved_idx.saturating_add(1)));

        memory.chapters.insert(
            resolved_idx,
            ChapterMemoryEntry {
                chapter_index: resolved_idx,
                chapter_title: title,
                summary,
                key_events: clean_string_list(entry.key_events),
                characters_mentioned: clean_string_list(entry.characters_mentioned),
                updated_at: now.clone(),
            },
        );
        if updated_set.insert(resolved_idx) {
            updated_indices.push(resolved_idx);
        }
    }

    if updated_indices.is_empty() {
        return Err("AI 未返回任何与请求章节匹配的有效摘要，未修改本地记忆".to_string());
    }

    for inc in parsed.characters {
        let name = inc.name.trim().to_string();
        if name.is_empty() {
            continue;
        }
        let key = name.to_lowercase();
        let mut inc_first = normalize_entity_chapter(inc.first_chapter, min_req);
        let inc_last = normalize_entity_chapter(inc.last_chapter, max_req);
        if inc_first > inc_last {
            inc_first = inc_last;
        }
        let role = inc.role.trim().to_string();
        let status = inc.status.trim().to_string();

        if let Some(existing) = memory
            .characters
            .iter_mut()
            .find(|c| c.name.trim().to_lowercase() == key)
        {
            let primary = existing.name.clone();
            merge_aliases(&mut existing.aliases, inc.aliases, &primary);
            if !role.is_empty() && (existing.role.is_empty() || inc_last >= existing.last_chapter) {
                existing.role = role;
            }
            if !status.is_empty() && inc_last >= existing.last_chapter {
                existing.status = status;
            }
            existing.first_chapter = existing.first_chapter.min(inc_first);
            existing.last_chapter = existing.last_chapter.max(inc_last);
        } else {
            let mut aliases = Vec::new();
            merge_aliases(&mut aliases, inc.aliases, &name);
            memory.characters.push(MemoryCharacter {
                name,
                aliases,
                role,
                status,
                first_chapter: inc_first,
                last_chapter: inc_last,
            });
        }
    }

    for inc in parsed.factions {
        let name = inc.name.trim().to_string();
        if name.is_empty() {
            continue;
        }
        let key = name.to_lowercase();
        let inc_last = normalize_entity_chapter(inc.last_chapter, max_req);
        let desc = inc.description.trim().to_string();

        if let Some(existing) = memory
            .factions
            .iter_mut()
            .find(|f| f.name.trim().to_lowercase() == key)
        {
            if !desc.is_empty() && inc_last >= existing.last_chapter {
                existing.description = desc;
            }
            existing.last_chapter = existing.last_chapter.max(inc_last);
        } else {
            memory.factions.push(MemoryFaction {
                name,
                description: desc,
                last_chapter: inc_last,
            });
        }
    }

    for inc in parsed.clues {
        let title = inc.title.trim().to_string();
        if title.is_empty() {
            continue;
        }
        let key = title.to_lowercase();
        let mut inc_first = normalize_entity_chapter(inc.first_chapter, min_req);
        let inc_last = normalize_entity_chapter(inc.last_chapter, max_req);
        if inc_first > inc_last {
            inc_first = inc_last;
        }
        let detail = inc.detail.trim().to_string();
        let status = inc.status.trim().to_string();

        if let Some(existing) = memory
            .clues
            .iter_mut()
            .find(|c| c.title.trim().to_lowercase() == key)
        {
            if !detail.is_empty() && inc_last >= existing.last_chapter {
                existing.detail = detail;
            }
            if !status.is_empty() && inc_last >= existing.last_chapter {
                existing.status = status;
            }
            existing.first_chapter = existing.first_chapter.min(inc_first);
            existing.last_chapter = existing.last_chapter.max(inc_last);
        } else {
            memory.clues.push(MemoryClue {
                title,
                detail,
                status,
                first_chapter: inc_first,
                last_chapter: inc_last,
            });
        }
    }

    updated_indices.sort();
    memory.updated_at = now;
    Ok(updated_indices)
}

fn build_existing_entities_hint(memory: &BookAiMemory, max_chapter: usize) -> String {
    let filtered = filter_memory_for_chapter(memory, max_chapter);
    let mut parts = Vec::new();
    if !filtered.characters.is_empty() {
        let names: Vec<String> = filtered
            .characters
            .iter()
            .rev()
            .take(25)
            .map(|c| c.name.clone())
            .collect();
        parts.push(format!("已知人物：{}", names.join("、")));
    }
    if !filtered.factions.is_empty() {
        let names: Vec<String> = filtered
            .factions
            .iter()
            .rev()
            .take(15)
            .map(|f| f.name.clone())
            .collect();
        parts.push(format!("已知势力：{}", names.join("、")));
    }
    if !filtered.clues.is_empty() {
        let names: Vec<String> = filtered
            .clues
            .iter()
            .rev()
            .take(15)
            .map(|c| c.title.clone())
            .collect();
        parts.push(format!("已知伏笔：{}", names.join("、")));
    }
    parts.join("\n")
}

/// Sync up to multiple chapters into persistent `memory.json` (packing up to 5 chapters per LLM call)
/// using SSE streaming so long multi-chapter batches do not trigger non-stream idle timeouts / HTTP 499.
/// Respects `force = false` (skips already memorized chapters) and skips uncached online chapters.
#[allow(clippy::too_many_arguments)]
pub async fn sync_chapters_batch_with_progress(
    storage: &Storage,
    settings: &AppSettings,
    book_id: &str,
    is_demo: bool,
    chapter_indices: Vec<usize>,
    force: bool,
    clear_guard: Option<MemoryClearGuard>,
    on_stream_progress: Option<Arc<dyn Fn(usize) + Send + Sync>>,
) -> Result<AiMemorySyncResult, String> {
    extract_and_store_chapters_v2(
        storage,
        settings,
        book_id,
        is_demo,
        &chapter_indices,
        force,
        clear_guard,
        on_stream_progress,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn sync_chapters_batch(
    storage: &Storage,
    settings: &AppSettings,
    book_id: &str,
    is_demo: bool,
    chapter_indices: Vec<usize>,
    force: bool,
    clear_guard: Option<MemoryClearGuard>,
) -> Result<AiMemorySyncResult, String> {
    sync_chapters_batch_with_progress(
        storage,
        settings,
        book_id,
        is_demo,
        chapter_indices,
        force,
        clear_guard,
        None,
    )
    .await
}

/// Return cached summary (0 tokens!) when `!force`, otherwise generate and persist into `memory.json`.
#[allow(clippy::too_many_arguments)]
pub async fn summarize_single_chapter(
    storage: &Storage,
    settings: &AppSettings,
    book_id: &str,
    is_demo: bool,
    chapter_index: usize,
    force: bool,
    clear_guard: Option<MemoryClearGuard>,
) -> Result<AiChapterSummaryResult, String> {
    if !force {
        let memory = storage.load_book_ai_memory(book_id);
        if let Some(entry) = memory.chapters.get(&chapter_index) {
            return Ok(AiChapterSummaryResult {
                chapter_index: entry.chapter_index,
                chapter_title: entry.chapter_title.clone(),
                summary: entry.summary.clone(),
                key_events: entry.key_events.clone(),
                from_cache: true,
                usage: storage.load_ai_usage(),
            });
        }
    }

    let result = sync_chapters_batch(
        storage,
        settings,
        book_id,
        is_demo,
        vec![chapter_index],
        force,
        clear_guard.clone(),
    )
    .await?;

    if clear_guard.as_ref().is_some_and(|g| g.is_cleared()) {
        return Err("阅读记忆已清空，已取消本次摘要写入".to_string());
    }

    let Some(entry) = result.memory.chapters.get(&chapter_index) else {
        return Err("该章节尚未缓存到本地，请先打开阅读后再生成摘要".to_string());
    };

    Ok(AiChapterSummaryResult {
        chapter_index: entry.chapter_index,
        chapter_title: entry.chapter_title.clone(),
        summary: entry.summary.clone(),
        key_events: entry.key_events.clone(),
        from_cache: false,
        usage: result.usage,
    })
}

/// Synthesize a cohesive anti-spoiler "前情提要" covering `current_chapter - count + 1 ..= current_chapter`.
pub async fn recap_recent_chapters(
    storage: &Storage,
    settings: &AppSettings,
    book_id: &str,
    is_demo: bool,
    book_title: &str,
    current_chapter: usize,
    count: usize,
) -> Result<AiTextResult, String> {
    let r = recap_recent_chapters_v2(
        storage,
        settings,
        book_id,
        is_demo,
        book_title,
        current_chapter,
        count,
    )
    .await?;
    Ok(AiTextResult {
        content: r.content,
        from_cache: r.from_cache,
        usage: r.usage,
    })
}

// ============================================================================
// V2 章节完整正文结构化提取与前情提要（动态分批、不截断章末、历史摘要 + BM25 原文注入）
// ============================================================================

#[derive(Debug, Clone)]
pub struct ChapterTextChunk {
    pub chapter_index: usize,
    pub chapter_title: String,
    /// 需要 AI 提取的正文文本（完整不截断）
    pub body: String,
    /// 前文重叠参考段（提示 AI 不重复为参考段生成摘要）
    pub overlap_prefix: String,
    pub part_index: usize,
    pub part_total: usize,
}

impl ChapterTextChunk {
    pub fn is_single_full_chapter(&self) -> bool {
        self.part_total == 1 && self.overlap_prefix.is_empty()
    }

    pub fn non_overlap_char_count(&self) -> usize {
        self.body.chars().count()
    }
}

fn split_into_paragraph_pieces(text: &str, paragraph_budget: usize) -> Vec<String> {
    let mut pieces: Vec<String> = Vec::new();
    for raw in text.split('\n') {
        let p = raw.trim();
        if p.is_empty() {
            continue;
        }
        let len = p.chars().count();
        if len <= paragraph_budget {
            pieces.push(p.to_string());
        } else {
            let mut cur = String::new();
            for sentence in split_long_paragraph_sentences(p, paragraph_budget) {
                if cur.chars().count() + sentence.chars().count() > paragraph_budget && !cur.is_empty() {
                    pieces.push(std::mem::take(&mut cur));
                }
                cur.push_str(&sentence);
            }
            if !cur.is_empty() {
                pieces.push(cur);
            }
        }
    }
    if pieces.is_empty() && !text.trim().is_empty() {
        pieces.push(text.trim().to_string());
    }
    pieces
}

fn split_long_paragraph_sentences(p: &str, budget: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    for ch in p.chars() {
        cur.push(ch);
        let c = cur.chars().count();
        if c >= budget || (c > budget / 3 && matches!(ch, '。' | '！' | '？' | '!' | '?' | '；' | ';')) {
            out.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// 计算动态正文预算：常见章节（4000~5000 字）整章保留，不截断章末反转。
pub fn text_budget_for_context(max_ctx: usize) -> usize {
    let m = max_ctx.clamp(2000, 50000);
    ((m * 60 / 100).max(8000)).min(30000)
}

/// 将章节列表切成批次：每批内含完整正文块，单章超长时按自然段切块并附带前段末尾 <=300 字参考。
pub fn plan_chapter_batches(
    chapters: &[(usize, String, String)],
    max_ctx: usize,
) -> Vec<Vec<ChapterTextChunk>> {
    let text_budget = text_budget_for_context(max_ctx);
    let mut all_chunks: Vec<ChapterTextChunk> = Vec::new();

    for (idx, title, text) in chapters {
        let clean = text.trim();
        if clean.is_empty() {
            continue;
        }
        let total_chars = clean.chars().count();
        if total_chars <= text_budget {
            all_chunks.push(ChapterTextChunk {
                chapter_index: *idx,
                chapter_title: title.clone(),
                body: clean.to_string(),
                overlap_prefix: String::new(),
                part_index: 1,
                part_total: 1,
            });
            continue;
        }

        // 超长章节按自然段分块：单块目标预算取 text_budget*60% 使带上重叠参考也不超 text_budget
        let chunk_target = ((text_budget * 60) / 100).max(2500);
        let pieces = split_into_paragraph_pieces(clean, chunk_target.min(3000));
        let mut raw_blocks: Vec<String> = Vec::new();
        let mut cur = String::new();
        for piece in pieces {
            let plen = piece.chars().count();
            let clen = cur.chars().count();
            if clen + plen > chunk_target && !cur.is_empty() {
                raw_blocks.push(std::mem::take(&mut cur));
            }
            if !cur.is_empty() {
                cur.push('\n');
            }
            cur.push_str(&piece);
        }
        if !cur.is_empty() {
            raw_blocks.push(cur);
        }
        let part_total = raw_blocks.len();
        let mut prev_tail = String::new();
        for (pi, block) in raw_blocks.into_iter().enumerate() {
            let overlap_prefix = if pi == 0 {
                String::new()
            } else {
                let chars: Vec<char> = prev_tail.chars().collect();
                chars.iter().skip(chars.len().saturating_sub(300)).collect()
            };
            prev_tail = block.clone();
            all_chunks.push(ChapterTextChunk {
                chapter_index: *idx,
                chapter_title: title.clone(),
                body: block,
                overlap_prefix,
                part_index: pi + 1,
                part_total,
            });
        }
    }

    // 贪心顺序装箱：同章多分段允许连续放同批或跨批，按非重叠字数控制预算
    let mut batches: Vec<Vec<ChapterTextChunk>> = Vec::new();
    let mut cur_batch: Vec<ChapterTextChunk> = Vec::new();
    let mut cur_chars = 0usize;
    for ch in all_chunks {
        let clen = ch.non_overlap_char_count() + ch.overlap_prefix.chars().count();
        if !cur_batch.is_empty() && cur_chars + clen > text_budget {
            batches.push(std::mem::take(&mut cur_batch));
            cur_chars = 0;
        }
        cur_chars += ch.non_overlap_char_count() + ch.overlap_prefix.chars().count();
        cur_batch.push(ch);
    }
    if !cur_batch.is_empty() {
        batches.push(cur_batch);
    }
    batches
}

const V2_SYSTEM_PROMPT: &str = concat!(
    "你是小说阅读记忆与人物志提取专家。请严格根据给定的【完整章节正文】提取结构化事实，严禁剧透未提供的后续章节，严禁编造正文中不存在的内容。",
    "只输出一个合法 JSON 对象（顶层为 {\"chapters\":[...]}），不要 Markdown 代码块或任何多余解释。",
    "硬性规则：\n",
    "1. chapterIndex 必须使用题目中标注的 0-based 数字（例如 chapterIndex=10 表示第11章就填 10）。同一章若有多个 part（分段）出现在同一批中，只合并输出该 chapterIndex 的一个汇总对象。\n",
    "2. summary 每章 100~180 字客观概括完整章首到章末的剧情（必须包含章末关键转折，不得只概括前半章）；keyEvents 3~8 条具体事件。\n",
    "3. characters：提取本章所有有名有姓或明确身份的重要角色，并给出评级 tier（S=主角/核心男女主；A=重要配角/长期反派/师长；B=阶段性有名配角；C=一次性路人/店小二/守卫/群演）。C 级或无名路人/群演必须 isGeneric=true（但纯无名的、一闪而过的群体可不必全部列出）。",
    "每个人物给出 gender（male/female/unknown）、ageGroup（child/youth/young_adult/middle_aged/elder/unknown）、personality（性格词数组）、role（身份定位）、status（本章结束时状态，如修为/处境/生死/去向）、affiliation（所属势力）、realm（境界，无则空）、",
    "appearanceType（speak=本章有对白或明确行动，mention=仅被提及）、timelineSummary（该角色在本章具体做了什么/经历了什么，40~100字，涉及状态变化要写清）、evidenceQuotes（1~2句从本章原文中原样摘抄的短句10~40字，严禁改写）、isGeneric（布尔）。\n",
    "4. relationships：人物间关系，字段 fromName、toName、relationType（如师徒/道侣/宿敌/同门/主仆/父子）、description、polarity（positive/negative/neutral）、directed（布尔）、quote（原文真实短句）。\n",
    "5. events：本章发生的重要事件/大事件，字段 title、summary、importance（S/A/B/C）、status、isMajor（是否值得记入大事记的关键事件）、participants（数组，每项含 characterName、roleInEvent（如发起者/主导者/参与者/协助者/受害者/对抗者）、action（该人物在此事件中的具体行动）、impact（该行动造成的影响））、factionNames、clueTitles、quotes（原文真实短句数组）。\n",
    "6. factions（name/description/aliases/memberNames/quote）与 clues（title/detail/status/isNew/quote：记录本章新埋设或推进、揭晓的伏笔线索，status 用 未解/推进中/已回收）。所有 quote 字段必须原样摘抄正文，找不到原文则留空字符串。"
);

fn jstr(v: &Value, keys: &[&str]) -> String {
    for k in keys {
        if let Some(val) = v.get(*k) {
            if let Some(s) = val.as_str() {
                return s.trim().to_string();
            }
            if val.is_number() {
                return val.to_string();
            }
        }
    }
    String::new()
}

fn jbool(v: &Value, keys: &[&str]) -> bool {
    for k in keys {
        if let Some(val) = v.get(*k) {
            if let Some(b) = val.as_bool() {
                return b;
            }
            if let Some(s) = val.as_str() {
                return matches!(s.trim().to_lowercase().as_str(), "true" | "1" | "是");
            }
        }
    }
    false
}

fn jvec_str(v: &Value, keys: &[&str]) -> Vec<String> {
    for k in keys {
        if let Some(val) = v.get(*k) {
            if let Some(arr) = val.as_array() {
                return arr
                    .iter()
                    .filter_map(|x| x.as_str().map(str::to_string).or_else(|| x.get("name").and_then(|n| n.as_str()).map(str::to_string)))
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
            }
            if let Some(s) = val.as_str() {
                let t = s.trim();
                if !t.is_empty() {
                    return vec![t.to_string()];
                }
            }
        }
    }
    Vec::new()
}

fn norm_gender_m(raw: &str) -> String {
    let s = raw.trim().to_lowercase();
    if s == "male" || s.contains('男') {
        "male".to_string()
    } else if s == "female" || s.contains('女') {
        "female".to_string()
    } else {
        "unknown".to_string()
    }
}

fn norm_age_m(raw: &str) -> String {
    let s = raw.trim().to_lowercase();
    if s.contains("child") || s.contains("幼") || s.contains("孩童") {
        "child".to_string()
    } else if s == "teen" || s == "youth" || s.contains("少年") || s.contains("少女") {
        "youth".to_string()
    } else if s.contains("young") || s.contains("青年") {
        "young_adult".to_string()
    } else if s.contains("middle") || s.contains("中年") {
        "middle_aged".to_string()
    } else if s.contains("elder") || s.contains("old") || s.contains("老年") {
        "elder".to_string()
    } else {
        "unknown".to_string()
    }
}

fn norm_polarity_m(raw: &str) -> String {
    let s = raw.trim().to_lowercase();
    if s.contains("pos") || s.contains("友") || s.contains("亲") || s.contains("爱") || s.contains("盟") {
        "positive".to_string()
    } else if s.contains("neg") || s.contains("敌") || s.contains("仇") || s.contains("恨") {
        "negative".to_string()
    } else {
        "neutral".to_string()
    }
}

fn value_to_extracted_char(v: &Value) -> ExtractedCharacter {
    let mut attrs = std::collections::BTreeMap::new();
    if let Some(obj) = v.get("attributes").and_then(|x| x.as_object()) {
        for (k, val) in obj {
            if let Some(s) = val.as_str() {
                attrs.insert(k.clone(), s.to_string());
            }
        }
    }
    let name = jstr(v, &["name", "characterName"]);
    let is_generic = jbool(v, &["isGeneric", "generic"]) || crate::ai::knowledge::is_generic_name(&name);
    ExtractedCharacter {
        name,
        aliases: jvec_str(v, &["aliases", "alias"]),
        tier: jstr(v, &["tier", "importance"]),
        gender: norm_gender_m(&jstr(v, &["gender"])),
        age_group: norm_age_m(&jstr(v, &["ageGroup", "age"])),
        personality: jvec_str(v, &["personality", "traits"]),
        role: jstr(v, &["role", "identity"]),
        status: jstr(v, &["status", "condition"]),
        affiliation: jstr(v, &["affiliation", "faction"]),
        realm: jstr(v, &["realm", "cultivation"]),
        appearance_type: jstr(v, &["appearanceType", "appearance_type"]),
        importance_reason: jstr(v, &["importanceReason"]),
        timeline_summary: jstr(v, &["timelineSummary", "timeline", "summary"]),
        attributes: attrs,
        evidence_quotes: jvec_str(v, &["evidenceQuotes", "quotes", "evidence"]),
        is_generic,
    }
}

fn parse_chapter_items_from_reply(raw_reply: &str) -> Vec<Value> {
    let cleaned = extract_json_block(raw_reply);
    let val: Value = match serde_json::from_str(&cleaned) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    if let Some(arr) = val.as_array() {
        return arr.clone();
    }
    if let Some(arr) = val.get("chapters").and_then(|x| x.as_array()) {
        return arr.clone();
    }
    if val.get("summary").and_then(|s| s.as_str()).is_some() {
        return vec![val];
    }
    Vec::new()
}

fn value_to_chapter_extraction(book_id: &str, item: &Value, fallback_idx: usize, fallback_title: &str) -> ChapterExtraction {
    let characters: Vec<ExtractedCharacter> = item
        .get("characters")
        .and_then(|c| c.as_array())
        .map(|arr| arr.iter().map(value_to_extracted_char).filter(|c| !c.name.is_empty()).collect())
        .unwrap_or_default();

    let mut relationships = Vec::new();
    if let Some(arr) = item.get("relationships").and_then(|r| r.as_array()) {
        for r in arr {
            let from_name = jstr(r, &["fromName", "from", "source"]);
            let to_name = jstr(r, &["toName", "to", "target"]);
            let rt = jstr(r, &["relationType", "relation", "type"]);
            if !from_name.is_empty() && !to_name.is_empty() && !rt.is_empty() {
                relationships.push(ExtractedRelationship {
                    from_name,
                    to_name,
                    relation_type: rt,
                    description: jstr(r, &["description", "detail"]),
                    polarity: norm_polarity_m(&jstr(r, &["polarity", "sentiment"])),
                    directed: jbool(r, &["directed"]),
                    quote: jstr(r, &["quote", "evidence"]),
                });
            }
        }
    }

    let mut events = Vec::new();
    if let Some(arr) = item.get("events").and_then(|e| e.as_array()) {
        for e in arr {
            let mut participants = Vec::new();
            if let Some(ps) = e.get("participants").and_then(|p| p.as_array()) {
                for p in ps {
                    let cname = jstr(p, &["characterName", "name", "character"]);
                    if !cname.is_empty() {
                        participants.push(ExtractedParticipant {
                            character_name: cname,
                            role_in_event: jstr(p, &["roleInEvent", "role"]),
                            action: jstr(p, &["action"]),
                            impact: jstr(p, &["impact"]),
                        });
                    }
                }
            }
            let title = jstr(e, &["title", "name"]);
            if !title.is_empty() {
                events.push(ExtractedEvent {
                    title,
                    summary: jstr(e, &["summary", "detail"]),
                    importance: jstr(e, &["importance", "tier"]),
                    status: jstr(e, &["status"]),
                    is_major: jbool(e, &["isMajor", "major"]),
                    participants,
                    faction_names: jvec_str(e, &["factionNames", "factions"]),
                    clue_titles: jvec_str(e, &["clueTitles", "clues"]),
                    quotes: jvec_str(e, &["quotes", "evidenceQuotes"]),
                });
            }
        }
    }

    let factions = item
        .get("factions")
        .and_then(|f| f.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|f| {
                    let name = jstr(f, &["name"]);
                    if name.is_empty() {
                        return None;
                    }
                    Some(ExtractedFaction {
                        name,
                        description: jstr(f, &["description"]),
                        aliases: jvec_str(f, &["aliases"]),
                        member_names: jvec_str(f, &["memberNames", "members"]),
                        quote: jstr(f, &["quote", "evidence"]),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let clues = item
        .get("clues")
        .and_then(|c| c.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|c| {
                    let title = jstr(c, &["title", "name"]);
                    let detail = jstr(c, &["detail", "description"]);
                    if title.is_empty() && detail.is_empty() {
                        return None;
                    }
                    Some(ExtractedClue {
                        title,
                        detail,
                        status: jstr(c, &["status"]),
                        is_new: jbool(c, &["isNew"]),
                        quote: jstr(c, &["quote", "evidence"]),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let summary = jstr(item, &["summary"]);
    let chapter_index = item
        .get("chapterIndex")
        .and_then(|v| v.as_u64())
        .map(|n| n as usize)
        .unwrap_or(fallback_idx);
    ChapterExtraction {
        book_id: book_id.to_string(),
        chapter_index,
        chapter_title: jstr(item, &["chapterTitle", "title"]).trim().to_string().if_empty_or(fallback_title),
        summary,
        key_events: jvec_str(item, &["keyEvents", "key_events"]),
        main_quest_update: jstr(item, &["mainQuestUpdate", "mainQuest"]),
        characters,
        relationships,
        events,
        factions,
        clues,
    }
}

trait StrExt {
    fn if_empty_or(&self, fallback: &str) -> String;
}
impl StrExt for str {
    fn if_empty_or(&self, fallback: &str) -> String {
        if self.trim().is_empty() {
            fallback.to_string()
        } else {
            self.to_string()
        }
    }
}

fn resolve_item_chapter_index(item: &Value, requested: &[usize], used: &mut HashSet<usize>) -> Option<usize> {
    let raw = item.get("chapterIndex").and_then(|v| v.as_u64()).map(|n| n as usize);
    let only_one = *requested.first().unwrap_or(&0);
    if requested.len() == 1 {
        return Some(only_one);
    }
    match raw {
        Some(idx) if requested.contains(&idx) && !used.contains(&idx) => Some(idx),
        Some(idx) if idx >= 1 && requested.contains(&(idx - 1)) && !used.contains(&(idx - 1)) => Some(idx - 1),
        Some(idx) if requested.contains(&idx) => Some(idx),
        _ => {
            // 按位置顺序兜底匹配尚未分配的章节
            requested.iter().copied().find(|i| !used.contains(i))
        }
    }
}

fn merge_local_chapter_parts(parts: &[ChapterExtraction], chapter_index: usize, title: &str) -> ChapterExtraction {
    let mut summary_parts = Vec::new();
    let mut key_events: Vec<String> = Vec::new();
    let mut chars: Vec<ExtractedCharacter> = Vec::new();
    let mut rels: Vec<ExtractedRelationship> = Vec::new();
    let mut events: Vec<ExtractedEvent> = Vec::new();
    let mut factions: Vec<ExtractedFaction> = Vec::new();
    let mut clues: Vec<ExtractedClue> = Vec::new();
    let mut main_q = String::new();

    for p in parts {
        if !p.summary.trim().is_empty() {
            summary_parts.push(p.summary.trim().to_string());
        }
        for ke in &p.key_events {
            if !key_events.contains(ke) {
                key_events.push(ke.clone());
            }
        }
        for c in &p.characters {
            if let Some(ex) = chars.iter_mut().find(|x| x.name == c.name) {
                if ex.tier == "C" && c.tier != "C" {
                    ex.tier = c.tier.clone();
                    ex.is_generic = false;
                }
                if !c.timeline_summary.is_empty() && !ex.timeline_summary.contains(&c.timeline_summary) {
                    ex.timeline_summary = format!("{}；{}", ex.timeline_summary, c.timeline_summary);
                }
                for al in &c.aliases {
                    if !ex.aliases.contains(al) {
                        ex.aliases.push(al.clone());
                    }
                }
                for q in &c.evidence_quotes {
                    if !ex.evidence_quotes.contains(q) {
                        ex.evidence_quotes.push(q.clone());
                    }
                }
            } else {
                chars.push(c.clone());
            }
        }
        for r in &p.relationships {
            if !rels.iter().any(|x| x.from_name == r.from_name && x.to_name == r.to_name && x.relation_type == r.relation_type) {
                rels.push(r.clone());
            }
        }
        for e in &p.events {
            if !events.iter().any(|x| x.title == e.title) {
                events.push(e.clone());
            }
        }
        for f in &p.factions {
            if !factions.iter().any(|x| x.name == f.name) {
                factions.push(f.clone());
            }
        }
        for c in &p.clues {
            if !clues.iter().any(|x| x.title == c.title && x.title.len() > 0) {
                clues.push(c.clone());
            }
        }
        if !p.main_quest_update.is_empty() {
            main_q = p.main_quest_update.clone();
        }
    }
    let joined = summary_parts.join("……");
    ChapterExtraction {
        book_id: parts.first().map(|p| p.book_id.clone()).unwrap_or_default(),
        chapter_index,
        chapter_title: title.to_string(),
        summary: truncate_chars(&joined, 600),
        key_events: key_events.into_iter().take(12).collect(),
        main_quest_update: main_q,
        characters: chars,
        relationships: rels,
        events,
        factions,
        clues,
    }
}

async fn call_extract_llm(
    storage: &Storage,
    settings: &AppSettings,
    model: &str,
    user_prompt: String,
    max_tokens: u32,
    on_stream_progress: Option<&Arc<dyn Fn(usize) + Send + Sync>>,
) -> Result<(String, AiUsageStats), String> {
    let messages = vec![
        AiChatTurn {
            role: "system".to_string(),
            content: V2_SYSTEM_PROMPT.to_string(),
        },
        AiChatTurn {
            role: "user".to_string(),
            content: user_prompt,
        },
    ];
    let temperature = if settings.ai_temperature.is_finite() {
        settings.ai_temperature.clamp(0.0, 0.4)
    } else {
        0.2
    };
    let cb = on_stream_progress.cloned();
    let out = chat_completion_stream_with_effort(
        storage,
        &settings.ai_base_url,
        &settings.ai_api_key,
        &settings.proxy_url,
        model,
        messages,
        max_tokens,
        temperature,
        settings.ai_daily_call_limit,
        true,
        Some(AI_REASONING_EFFORT_DEFAULT),
        AI_STREAM_IDLE_TIMEOUT_SECS,
        AI_STREAM_TOTAL_TIMEOUT_SECS,
        move |_delta, chars| {
            if let Some(cb) = &cb {
                cb(chars);
            }
        },
    )
    .await?;
    Ok((out.text, out.usage))
}

fn store_extraction_fallback_mem(
    storage: &Storage,
    book_id: &str,
    extraction: &ChapterExtraction,
) {
    let entry = ChapterMemoryEntry {
        chapter_index: extraction.chapter_index,
        chapter_title: extraction.chapter_title.clone(),
        summary: extraction.summary.clone(),
        key_events: extraction.key_events.clone(),
        characters_mentioned: extraction.characters.iter().map(|c| c.name.clone()).collect(),
        updated_at: chrono::Local::now().to_rfc3339(),
    };
    let _ = storage.update_book_ai_memory_if(book_id, || true, |mem| {
        mem.chapters.insert(extraction.chapter_index, entry);
        Ok(())
    });
}

fn persist_extraction(storage: &Storage, book_id: &str, extraction: &ChapterExtraction) -> bool {
    match knowledge::apply_chapter_extraction_for_book(storage, book_id, extraction) {
        Ok(_) => true,
        Err(e) => {
            eprintln!("[ai] apply_chapter_extraction 失败，使用兜底 memory 写入: {e}");
            store_extraction_fallback_mem(storage, book_id, extraction);
            true
        }
    }
}

/// 核心 V2 提取函数：完整正文动态分批 + 前情摘要/人物知识库/BM25 原文检索注入 + 结构化知识库落盘。
#[allow(clippy::too_many_arguments)]
pub async fn extract_and_store_chapters_v2(
    storage: &Storage,
    settings: &AppSettings,
    book_id: &str,
    is_demo: bool,
    chapter_indices: &[usize],
    force: bool,
    clear_guard: Option<MemoryClearGuard>,
    on_progress: Option<Arc<dyn Fn(usize) + Send + Sync>>,
) -> Result<AiMemorySyncResult, String> {
    let mut unique: Vec<usize> = chapter_indices.to_vec();
    unique.sort_unstable();
    unique.dedup();

    let mem0 = storage.load_book_ai_memory(book_id);
    let pending: Vec<usize> = if force {
        unique
    } else {
        unique.into_iter().filter(|i| !mem0.chapters.contains_key(i)).collect()
    };

    let mut loaded: Vec<(usize, String, String)> = Vec::new();
    let mut skipped_uncached: Vec<usize> = Vec::new();
    for idx in pending {
        if let Some(ch) = load_local_chapter(storage, book_id, is_demo, idx) {
            let text = ch.paragraphs.join("\n");
            loaded.push((idx, ch.title, text));
        } else {
            skipped_uncached.push(idx);
        }
    }
    skipped_uncached.sort_unstable();
    skipped_uncached.dedup();

    if loaded.is_empty() {
        return Ok(AiMemorySyncResult {
            synced_chapters: Vec::new(),
            skipped_uncached_chapters: skipped_uncached,
            index: storage.load_book_memory_index(book_id),
            memory: storage.load_book_ai_memory(book_id),
            usage: storage.load_ai_usage(),
        });
    }

    let max_ctx = (settings.ai_max_context_chars as usize).clamp(2000, 50000);
    let batches = plan_chapter_batches(&loaded, max_ctx);
    let model = resolve_memory_model(settings);
    let temperature_model = model;
    let mut latest_usage = storage.load_ai_usage();
    let mut synced_set: HashSet<usize> = HashSet::new();

    // 收集每章（非重叠）分段提取的结果，按章聚合
    let mut chapter_parts: HashMap<usize, Vec<ChapterExtraction>> = HashMap::new();
    let mut chapter_titles: HashMap<usize, String> = HashMap::new();
    for (idx, title, _) in &loaded {
        chapter_titles.insert(*idx, title.clone());
    }

    for batch in &batches {
        if clear_guard.as_ref().is_some_and(|g| g.is_cleared()) {
            break;
        }
        let mut batch_chapter_ids: Vec<usize> = batch.iter().map(|c| c.chapter_index).collect();
        batch_chapter_ids.sort_unstable();
        batch_chapter_ids.dedup();
        let batch_min_idx = *batch_chapter_ids.first().unwrap_or(&0);

        let history_budget = (max_ctx * 22 / 100).clamp(500, 3500);
        let query_hint = format!(
            "{} {}",
            chapter_titles.get(&batch_min_idx).cloned().unwrap_or_default(),
            batch.iter().map(|c| c.body.chars().take(600).collect::<String>()).collect::<Vec<_>>().join(" ")
        );
        let hist_ctx = knowledge::build_chapter_memory_context(
            storage,
            book_id,
            batch_min_idx,
            &query_hint,
            history_budget,
        );
        let bm25_budget = (max_ctx * 8 / 100).clamp(300, 2000);
        let mut rag_ctx = String::new();
        if batch_min_idx > 0 {
            let bm25_query: String = format!(
                "{} {}",
                chapter_titles.get(&batch_min_idx).cloned().unwrap_or_default(),
                batch.first().map(|c| c.body.chars().take(180).collect::<String>()).unwrap_or_default()
            );
            let hits = search_book_bm25_scoped(storage, book_id, is_demo, 0, batch_min_idx - 1, &bm25_query, 4);
            for h in hits {
                let line = format!("[第{}章 {}] {}\n", h.chapter_index + 1, h.chapter_title, h.snippet);
                if rag_ctx.chars().count() + line.chars().count() > bm25_budget {
                    break;
                }
                rag_ctx.push_str(&line);
            }
        }

        let mut body_block = String::new();
        for ch in batch {
            if ch.part_total > 1 {
                body_block.push_str(&format!(
                    "\n=== chapterIndex={}（第{}章 第{}/{}部分）标题：{} ===\n",
                    ch.chapter_index,
                    ch.chapter_index + 1,
                    ch.part_index,
                    ch.part_total,
                    ch.chapter_title
                ));
                if !ch.overlap_prefix.is_empty() {
                    body_block.push_str(&format!("（以下为前段末尾参考，不要重复为该参考段单独生成摘要，仅用于衔接语境）\n{}\n（参考结束，以下为本段需提取正文）\n", ch.overlap_prefix));
                }
                body_block.push_str(&ch.body);
                body_block.push('\n');
            } else {
                body_block.push_str(&format!(
                    "\n=== chapterIndex={}（第{}章 完整正文）标题：{} ===\n{}\n",
                    ch.chapter_index,
                    ch.chapter_index + 1,
                    ch.chapter_title,
                    ch.body
                ));
            }
        }

        let mut user_prompt = String::new();
        if !hist_ctx.trim().is_empty() {
            user_prompt.push_str("【前情与人物记忆（仅供理解上下文，不要把这些历史章节写入本次 chapters 数组！）】\n");
            user_prompt.push_str(hist_ctx.trim());
            user_prompt.push_str("\n\n");
        }
        if !rag_ctx.is_empty() {
            user_prompt.push_str("【相关历史原文检索（仅供对照前文伏笔，不要写入本次 chapters！）】\n");
            user_prompt.push_str(&rag_ctx);
            user_prompt.push_str("\n");
        }
        user_prompt.push_str(&format!(
            "【本次需要提取的章节 chapterIndex 列表（0-based，必须严格原样使用）：{:?}】\n请为以上每个非分段章节或章节分段输出 JSON。本次 chapters 只包含这些 chapterIndex：{}\n",
            batch_chapter_ids,
            batch_chapter_ids.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(", ")
        ));
        user_prompt.push_str(&body_block);

        let max_tokens = if batch_chapter_ids.len() >= 2 || body_block.chars().count() > 4500 {
            8192
        } else {
            4096
        };

        let llm_res = call_extract_llm(
            storage,
            settings,
            &temperature_model,
            user_prompt.clone(),
            max_tokens,
            on_progress.as_ref(),
        )
        .await;

        if clear_guard.as_ref().is_some_and(|g| g.is_cleared()) {
            break;
        }

        let mut got_for_chapter: HashSet<usize> = HashSet::new();
        match llm_res {
            Ok((reply, usage)) => {
                latest_usage = usage;
                let items = parse_chapter_items_from_reply(&reply);
                // 若批次里所有章都在同一批分成了同一章的多个 part，需要合并后提取；分开处理：先按 chapterIndex 收集本批返回对象
                for item in &items {
                    if let Some(cid) = resolve_item_chapter_index(item, &batch_chapter_ids, &mut got_for_chapter) {
                        // 若本章被拆成多段且本批包含了多段，模型可能返回一个合并对象或多个分段对象
                        let title = chapter_titles.get(&cid).cloned().unwrap_or_default();
                        let ex = value_to_chapter_extraction(book_id, item, cid, &title);
                        got_for_chapter.insert(cid);
                        if !ex.summary.trim().is_empty() {
                            chapter_parts.entry(cid).or_default().push(ex);
                        }
                    }
                }
            }
            Err(err) => {
                if err.contains(AI_STREAM_CANCELLED_ERR) {
                    return Err(err);
                }
                // 批失败时保留错误继续尝试单章重试
            }
        }

        // 本批直接对完整单章（非分段）且未拿到的做逐章单请求重试
        for &cid in &batch_chapter_ids {
            let chapter_in_batch: Vec<&ChapterTextChunk> = batch.iter().filter(|c| c.chapter_index == cid).collect();
            let all_parts_for_ch = chapter_in_batch.iter().filter(|c| c.part_total == 1).count();
            if all_parts_for_ch == chapter_in_batch.len() && got_for_chapter.contains(&cid) {
                continue;
            }
        }
    }

    // 对缺失或分段合并的章节做单章完整（或分段整合）补齐
    for (idx, title, text) in &loaded {
        if clear_guard.as_ref().is_some_and(|g| g.is_cleared()) {
            break;
        }
        let existing_parts = chapter_parts.get(idx).cloned().unwrap_or_default();
        // 判断该章是否已在分批阶段完整拿到（单块章节且有非空摘要）
        let expected_parts = batches
            .iter()
            .flat_map(|b| b.iter())
            .filter(|c| c.chapter_index == *idx)
            .count();

        if existing_parts.len() >= expected_parts && expected_parts == 1 {
            let ex = &existing_parts[0];
            if !ex.summary.trim().is_empty() {
                if persist_extraction(storage, book_id, ex) {
                    synced_set.insert(*idx);
                }
            }
            continue;
        }

        if expected_parts > 1 {
            // 多分段章节：如果已有分段结果，先尝试用一次轻量整合请求合成统一 JSON，失败用本地合并
            if existing_parts.len() >= expected_parts {
                let merged_local = merge_local_chapter_parts(&existing_parts, *idx, title);
                let hist_ctx = knowledge::build_chapter_memory_context(storage, book_id, *idx, text, 1500);
                let mut prompt = format!(
                    "请将以下第{}章（chapterIndex={}）的各分段提取结果合并为**一个**完整章节 JSON 对象（输出 {{\"chapters\":[ ... ]}}，chapters 只含该章一个元素，summary 100~180字且包含本章最终结局/章末转折，keyEvents/characters/events/relationships/clues 去重汇总完整）：\n",
                    idx + 1,
                    idx
                );
                if !hist_ctx.is_empty() {
                    prompt.push_str(&format!("前情参考（不写入结果）：{}\n", truncate_chars(&hist_ctx, 800)));
                }
                prompt.push_str(&serde_json::to_string_pretty(&existing_parts).unwrap_or_default());
                let merged_ex = match call_extract_llm(storage, settings, &resolve_memory_model(settings), prompt, 6144, None).await {
                    Ok((reply, usage)) => {
                        latest_usage = usage;
                        let items = parse_chapter_items_from_reply(&reply);
                        items
                            .into_iter()
                            .map(|it| value_to_chapter_extraction(book_id, &it, *idx, title))
                            .find(|e| e.chapter_index == *idx && !e.summary.trim().is_empty())
                            .unwrap_or(merged_local.clone())
                    }
                    Err(_) => merged_local.clone(),
                };
                let mut final_ex = merged_ex;
                final_ex.chapter_index = *idx;
                final_ex.chapter_title = title.clone();
                final_ex.book_id = book_id.to_string();
                if persist_extraction(storage, book_id, &final_ex) {
                    synced_set.insert(*idx);
                }
                continue;
            }
        }

        // 未拿到或分段不全：按章独立重试（整章完整正文 + 历史上下文）
        let budget = text_budget_for_context(max_ctx);
        if text.chars().count() <= budget {
            let hist_ctx = knowledge::build_chapter_memory_context(storage, book_id, *idx, text, (max_ctx * 20 / 100).clamp(500, 2500));
            let mut prompt = String::new();
            if !hist_ctx.is_empty() {
                prompt.push_str(&format!("【前情记忆（参考）】\n{}\n\n", hist_ctx));
            }
            prompt.push_str(&format!(
                "【本次只提取这一章 chapterIndex={}（第{}章）】\n=== chapterIndex={} 标题：{} ===\n{}\n",
                idx,
                idx + 1,
                idx,
                title,
                text
            ));
            if let Ok((reply, usage)) = call_extract_llm(storage, settings, &resolve_memory_model(settings), prompt, 8192, on_progress.as_ref()).await {
                latest_usage = usage;
                if !clear_guard.as_ref().is_some_and(|g| g.is_cleared()) {
                    let items = parse_chapter_items_from_reply(&reply);
                    for it in items {
                        let mut ex = value_to_chapter_extraction(book_id, &it, *idx, title);
                        ex.chapter_index = *idx;
                        ex.chapter_title = title.clone();
                        ex.book_id = book_id.to_string();
                        if !ex.summary.trim().is_empty() && persist_extraction(storage, book_id, &ex) {
                            synced_set.insert(*idx);
                            break;
                        }
                    }
                }
            }
        } else {
            // 超长单章仍未完整：重切小块逐块提取再本地合并
            let single_batches = plan_chapter_batches(&[(*idx, title.clone(), text.clone())], max_ctx);
            let mut parts_ok = Vec::new();
            for b in &single_batches {
                if clear_guard.as_ref().is_some_and(|g| g.is_cleared()) {
                    break;
                }
                let mut p = format!("本次只提取第{}章 chapterIndex={} 的第分段正文：\n", idx + 1, idx);
                for ch in b.iter().filter(|c| c.chapter_index == *idx) {
                    if !ch.overlap_prefix.is_empty() {
                        p.push_str(&format!("[前段参考]\n{}\n[/前段参考]\n", ch.overlap_prefix));
                    }
                    p.push_str(&ch.body);
                    p.push('\n');
                }
                if let Ok((reply, usage)) = call_extract_llm(storage, settings, &resolve_memory_model(settings), p, 6144, None).await {
                    latest_usage = usage;
                    for it in parse_chapter_items_from_reply(&reply) {
                        let mut ex = value_to_chapter_extraction(book_id, &it, *idx, title);
                        ex.chapter_index = *idx;
                        if !ex.summary.is_empty() {
                            parts_ok.push(ex);
                        }
                    }
                }
            }
            if !parts_ok.is_empty() {
                let mut merged = merge_local_chapter_parts(&parts_ok, *idx, title);
                merged.chapter_title = title.clone();
                merged.book_id = book_id.to_string();
                if persist_extraction(storage, book_id, &merged) {
                    synced_set.insert(*idx);
                }
            }
        }
    }

    let mut all_synced: Vec<usize> = synced_set.into_iter().collect();
    all_synced.sort_unstable();
    Ok(AiMemorySyncResult {
        synced_chapters: all_synced,
        skipped_uncached_chapters: skipped_uncached,
        index: storage.load_book_memory_index(book_id),
        memory: storage.load_book_ai_memory(book_id),
        usage: latest_usage,
    })
}

/// 前情提要窗口纯构建函数：返回（各章内容区块文本, 覆盖章列表, 缺失章列表, 是否用了原文）
pub fn build_recap_sections(
    storage: &Storage,
    book_id: &str,
    is_demo: bool,
    start: usize,
    current_chapter: usize,
    max_ctx: usize,
) -> (String, Vec<usize>, Vec<usize>, bool) {
    let kb = knowledge::load_knowledge(storage, book_id);
    let proj_kb = knowledge::project_for_chapter(&kb, current_chapter);
    let memory = storage.load_book_ai_memory(book_id);
    let window_len = current_chapter.saturating_sub(start) + 1;
    let missing_summaries = (start..=current_chapter)
        .filter(|idx| {
            !proj_kb.chapters.get(idx).map(|e| !e.summary.trim().is_empty()).unwrap_or(false)
                && !memory.chapters.get(idx).map(|e| !e.summary.trim().is_empty()).unwrap_or(false)
        })
        .count()
        .max(1);
    let per_chapter_quota = ((max_ctx.clamp(2000, 50000) * 55 / 100) / missing_summaries).max(800);

    let mut sections = Vec::new();
    let mut covered = Vec::new();
    let mut missing = Vec::new();
    let mut from_full_text = false;

    for idx in start..=current_chapter {
        let kb_entry = proj_kb.chapters.get(&idx).filter(|e| !e.summary.trim().is_empty());
        let mem_entry = memory.chapters.get(&idx).filter(|e| !e.summary.trim().is_empty());
        if let Some(entry) = kb_entry.or(mem_entry) {
            let events = if entry.key_events.is_empty() {
                String::new()
            } else {
                format!("\n关键事件：{}", entry.key_events.join("；"))
            };
            sections.push(format!(
                "【第{}章 {}】（记忆摘要）\n{}{}",
                idx + 1,
                entry.chapter_title,
                entry.summary,
                events
            ));
            covered.push(idx);
        } else if let Some(ch) = load_local_chapter(storage, book_id, is_demo, idx) {
            let full = ch.paragraphs.join("\n");
            let excerpt = build_head_mid_tail_excerpt(&full, per_chapter_quota);
            from_full_text = true;
            sections.push(format!(
                "【第{}章 {}】（{}）\n{}",
                idx + 1,
                ch.title,
                if excerpt == full { "完整正文" } else { "原文首尾与中段关键片段" },
                excerpt
            ));
            covered.push(idx);
        } else {
            missing.push(idx);
        }
    }

    // 窗口内相交的关键大事件（含角色作用）
    let relevant_events: Vec<&StoryEvent> = proj_kb
        .events
        .iter()
        .filter(|e| e.last_chapter >= start && e.first_chapter <= current_chapter)
        .collect();
    if !relevant_events.is_empty() {
        let mut ev_block = String::from("\n【窗口内关键大事件与人物作用】\n");
        for e in relevant_events.into_iter().take(12) {
            ev_block.push_str(&format!("- {}（第{}~{}章）：{}", e.title, e.first_chapter + 1, e.last_chapter + 1, e.summary));
            for p in e.participants.iter().take(8) {
                ev_block.push_str(&format!(" [{}：{}-{}]", p.character_name, p.role_in_event, p.action));
            }
            ev_block.push('\n');
        }
        sections.push(ev_block);
    }

    let _ = window_len;
    (sections.join("\n\n"), covered, missing, from_full_text)
}

fn build_head_mid_tail_excerpt(full: &str, quota: usize) -> String {
    let chars: Vec<char> = full.chars().collect();
    let total = chars.len();
    if total <= quota {
        return full.to_string();
    }
    let head_n = ((total as f64) * 0.35) as usize;
    let mid_n = ((total as f64) * 0.25) as usize;
    let tail_n = quota.saturating_sub(head_n + mid_n).min(total);
    let mid_start = total / 2 - mid_n / 2;
    let head: String = chars.iter().take(head_n).collect();
    let mid: String = chars.iter().skip(mid_start).take(mid_n).collect();
    let tail: String = chars.iter().skip(total - tail_n).take(tail_n).collect();
    format!("{}\n……（中段节选）……\n{}\n……（章末关键转折）……\n{}", head, mid, tail)
}

static RECAP_CACHE: Lazy<Mutex<Vec<(String, AiRecapResult)>>> = Lazy::new(|| Mutex::new(Vec::new()));

pub async fn recap_recent_chapters_v2(
    storage: &Storage,
    settings: &AppSettings,
    book_id: &str,
    is_demo: bool,
    book_title: &str,
    current_chapter: usize,
    count: usize,
) -> Result<AiRecapResult, String> {
    let clamped_count = count.clamp(1, 20);
    let start = current_chapter.saturating_sub(clamped_count - 1);
    let max_ctx = settings.ai_max_context_chars as usize;
    let (sections_text, covered_chapters, missing_chapters, from_full_text) =
        build_recap_sections(storage, book_id, is_demo, start, current_chapter, max_ctx);

    if covered_chapters.is_empty() {
        return Err("当前章节范围内没有已记忆或已缓存的正文内容，无法生成前情提要".to_string());
    }

    let fp = stable_id(&format!("{}:{}", sections_text, current_chapter));
    let cache_key = format!("{}:{}:{}:{}", book_id, start, current_chapter, fp);
    if let Ok(cache) = RECAP_CACHE.lock() {
        if let Some((_, hit)) = cache.iter().rev().find(|(k, _)| k == &cache_key) {
            let mut out = hit.clone();
            out.from_cache = true;
            out.usage = storage.load_ai_usage();
            return Ok(out);
        }
    }

    let missing_note = if missing_chapters.is_empty() {
        String::new()
    } else {
        format!(
            "注意：窗口内第 {} 章的正文和摘要暂未缓存，未纳入回顾，请在提要末尾一句话如实提醒读者这些章节暂未覆盖。",
            missing_chapters.iter().map(|m| (m + 1).to_string()).collect::<Vec<_>>().join("、")
        )
    };
    let system_prompt = format!(
        "你是《{book_title}》的防剧透阅读助手。请仅根据下方第{}章至第{}章的内容，为读者撰写一份连贯清晰的前情提要（约300至600字）。严禁提及或暗示第{}章之后的任何剧情、人物结局或身份反转。{}",
        start + 1,
        current_chapter + 1,
        current_chapter + 1,
        missing_note
    );
    let user_prompt = format!(
        "{}\n\n请按时间顺序串联：主线推进、关键人物状态变化与动机、人物关系演进，以及尚未回收的悬念伏笔。",
        sections_text
    );
    let messages = vec![
        AiChatTurn {
            role: "system".to_string(),
            content: system_prompt,
        },
        AiChatTurn {
            role: "user".to_string(),
            content: user_prompt,
        },
    ];
    let out = chat_completion_stream_with_progress(
        storage,
        &settings.ai_base_url,
        &settings.ai_api_key,
        &settings.proxy_url,
        &settings.ai_model,
        messages,
        2048,
        settings.ai_temperature,
        settings.ai_daily_call_limit,
        true,
        AI_STREAM_IDLE_TIMEOUT_SECS,
        AI_STREAM_TOTAL_TIMEOUT_SECS,
        |_| {},
    )
    .await?;

    let result = AiRecapResult {
        content: out.text,
        from_cache: false,
        usage: out.usage,
        recap_count: covered_chapters.len(),
        covered_chapters,
        requested_count: current_chapter.saturating_sub(start) + 1,
        from_full_text,
        missing_chapters,
    };
    if let Ok(mut cache) = RECAP_CACHE.lock() {
        if cache.len() >= 32 {
            cache.remove(0);
        }
        cache.push((cache_key, result.clone()));
    }
    Ok(result)
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filter_memory_for_chapter_blocks_future_spoilers_and_clamps_last_chapter() {
        let mut mem = BookAiMemory::empty("b1");
        mem.chapters.insert(
            0,
            ChapterMemoryEntry {
                chapter_index: 0,
                chapter_title: "第1章".to_string(),
                summary: "初遇".to_string(),
                key_events: vec![],
                characters_mentioned: vec![],
                updated_at: String::new(),
            },
        );
        mem.chapters.insert(
            2,
            ChapterMemoryEntry {
                chapter_index: 2,
                chapter_title: "第3章".to_string(),
                summary: "反转剧透".to_string(),
                key_events: vec![],
                characters_mentioned: vec![],
                updated_at: String::new(),
            },
        );
        mem.characters.push(MemoryCharacter {
            name: "林凡".to_string(),
            aliases: vec!["暗影剑魔".to_string()],
            role: "后期反转身份".to_string(),
            status: "已黑化".to_string(),
            first_chapter: 0,
            last_chapter: 5,
        });
        mem.characters.push(MemoryCharacter {
            name: "幕后黑手".to_string(),
            aliases: vec![],
            role: "反派".to_string(),
            status: "潜伏".to_string(),
            first_chapter: 3,
            last_chapter: 5,
        });
        mem.factions.push(MemoryFaction {
            name: "青云宗".to_string(),
            description: "正道宗门".to_string(),
            last_chapter: 1,
        });
        mem.factions.push(MemoryFaction {
            name: "天魔殿".to_string(),
            description: "后续宗门".to_string(),
            last_chapter: 4,
        });
        mem.clues.push(MemoryClue {
            title: "断剑".to_string(),
            detail: "其实是上古魔器".to_string(),
            status: "已回收".to_string(),
            first_chapter: 1,
            last_chapter: 6,
        });
        mem.clues.push(MemoryClue {
            title: "后期密信".to_string(),
            detail: "剧透".to_string(),
            status: "未解".to_string(),
            first_chapter: 3,
            last_chapter: 3,
        });

        let filtered = filter_memory_for_chapter(&mem, 1);
        assert_eq!(filtered.chapters.len(), 1);
        assert!(filtered.chapters.contains_key(&0));
        assert_eq!(filtered.characters.len(), 1);
        assert_eq!(filtered.characters[0].name, "林凡");
        assert_eq!(filtered.characters[0].first_chapter, 0);
        assert_eq!(filtered.characters[0].last_chapter, 1);
        assert!(filtered.characters[0].aliases.is_empty());
        assert_eq!(
            filtered.characters[0].role,
            "（后续章节有新动态，已隐藏防剧透）"
        );
        assert_eq!(filtered.characters[0].status, "防剧透已隐藏");
        assert_eq!(filtered.factions.len(), 1);
        assert_eq!(filtered.factions[0].name, "青云宗");
        assert_eq!(filtered.clues.len(), 1);
        assert_eq!(filtered.clues[0].title, "断剑");
        assert_eq!(filtered.clues[0].first_chapter, 1);
        assert_eq!(filtered.clues[0].last_chapter, 1);
        assert_eq!(
            filtered.clues[0].detail,
            "（后续章节已推进，当前进度下已隐藏防剧透）"
        );
        assert_eq!(filtered.clues[0].status, "防剧透已隐藏");

        let ctx = build_memory_context(&mem, 1, 2000);
        assert!(ctx.contains("林凡（首次见于第1章，后续动态已防剧透隐藏）"));
        assert!(ctx.contains("断剑（首次出现于第2章，后续进展已防剧透隐藏）"));
        assert!(!ctx.contains("暗影剑魔"));
        assert!(!ctx.contains("后期反转身份"));
        assert!(!ctx.contains("已黑化"));
        assert!(!ctx.contains("其实是上古魔器"));
        assert!(!ctx.contains("已回收"));
    }

    #[test]
    fn merge_memory_update_drops_hallucinated_mixed_index_instead_of_overwriting() {
        let mut mem = BookAiMemory::empty("b1");
        mem.chapters.insert(
            12,
            ChapterMemoryEntry {
                chapter_index: 12,
                chapter_title: "第13章".to_string(),
                summary: "原始第13章摘要".to_string(),
                key_events: vec![],
                characters_mentioned: vec![],
                updated_at: String::new(),
            },
        );

        let mut titles = HashMap::new();
        titles.insert(10, "第11章".to_string());
        titles.insert(11, "第12章".to_string());
        titles.insert(12, "第13章".to_string());

        let mixed_json = r#"{
            "chapters": [
                {"chapterIndex": 10, "summary": "第11章摘要", "keyEvents": []},
                {"chapterIndex": 11, "summary": "第12章摘要", "keyEvents": []},
                {"chapterIndex": 13, "summary": "幻觉越界摘要", "keyEvents": []}
            ],
            "characters": [],
            "factions": [],
            "clues": []
        }"#;
        let synced =
            merge_memory_update_json(&mut mem, mixed_json, &titles, &[10, 11, 12]).unwrap();
        assert_eq!(synced, vec![10, 11]);
        assert_eq!(mem.chapters.get(&10).unwrap().summary, "第11章摘要");
        assert_eq!(mem.chapters.get(&11).unwrap().summary, "第12章摘要");
        assert_eq!(mem.chapters.get(&12).unwrap().summary, "原始第13章摘要");
    }

    #[test]
    fn merge_memory_update_deduplicates_and_handles_1based_single_and_batch_shifts() {
        let mut mem = BookAiMemory::empty("b1");
        mem.characters.push(MemoryCharacter {
            name: "LinFan".to_string(),
            aliases: vec!["小凡".to_string()],
            role: "外门弟子".to_string(),
            status: "健康".to_string(),
            first_chapter: 0,
            last_chapter: 0,
        });

        let mut titles = HashMap::new();
        titles.insert(0, "第1章 开端".to_string());
        titles.insert(1, "第2章 试炼".to_string());
        titles.insert(2, "第3章 突破".to_string());

        // Single chapter 0 where model wrongly returned chapterIndex: 1
        let single_json = r#"{
            "chapters": [{"chapterIndex": 1, "summary": "第1章摘要", "keyEvents": ["入门"], "charactersMentioned": ["linfan"]}],
            "characters": [{"name": "linfan", "aliases": ["林师弟", "linfan", "小凡"], "role": "主角", "status": "筑基", "firstChapter": 1, "lastChapter": 1}],
            "factions": [{"name": "青云宗", "description": "名门正派", "lastChapter": 1}],
            "clues": [{"title": "古玉", "detail": "神秘", "status": "未解", "firstChapter": 1, "lastChapter": 1}]
        }"#;
        let synced = merge_memory_update_json(&mut mem, single_json, &titles, &[0]).unwrap();
        assert_eq!(synced, vec![0]);
        assert!(mem.chapters.contains_key(&0));
        assert_eq!(mem.characters.len(), 1);
        assert_eq!(mem.characters[0].aliases, vec!["小凡", "林师弟"]);
        assert_eq!(mem.characters[0].first_chapter, 0);
        assert_eq!(mem.characters[0].last_chapter, 0);

        // Batch [0, 1, 2] where model returned 1-based [1, 2, 3]
        let batch_json = r#"{
            "chapters": [
                {"chapterIndex": 1, "summary": "重写第1章", "keyEvents": []},
                {"chapterIndex": 2, "summary": "第2章试炼", "keyEvents": ["大比"]},
                {"chapterIndex": 3, "summary": "第3章突破", "keyEvents": ["结丹"]}
            ],
            "characters": [{"name": "LinFan", "aliases": [], "role": "内门弟子", "status": "结丹", "firstChapter": 2, "lastChapter": 3}],
            "factions": [],
            "clues": []
        }"#;
        let synced2 =
            merge_memory_update_json(&mut mem, batch_json, &titles, &[0, 1, 2]).unwrap();
        assert_eq!(synced2, vec![0, 1, 2]);
        assert_eq!(mem.chapters.get(&0).unwrap().summary, "重写第1章");
        assert_eq!(mem.chapters.get(&1).unwrap().summary, "第2章试炼");
        assert_eq!(mem.chapters.get(&2).unwrap().summary, "第3章突破");
        assert_eq!(mem.characters[0].first_chapter, 0);
        assert_eq!(mem.characters[0].last_chapter, 2);
        assert_eq!(mem.characters[0].status, "结丹");
    }

    #[tokio::test]
    async fn sync_chapters_batch_reports_skipped_uncached_chapters() {
        static TEST_SEQ: AtomicU64 = AtomicU64::new(1);
        let seq = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "reader_memory_skipped_test_{}_{}",
            std::process::id(),
            seq
        ));
        let _ = std::fs::remove_dir_all(&root);
        let storage = Storage::new_for_test(root.clone());
        let settings = AppSettings::default();
        let book_id = "online-uncached-test";

        let mut existing = BookAiMemory::empty(book_id);
        existing.chapters.insert(
            1,
            ChapterMemoryEntry {
                chapter_index: 1,
                chapter_title: "第2章".to_string(),
                summary: "已有记忆".to_string(),
                key_events: vec![],
                characters_mentioned: vec![],
                updated_at: String::new(),
            },
        );
        storage.save_book_ai_memory(&existing).unwrap();

        let res = sync_chapters_batch(
            &storage,
            &settings,
            book_id,
            false,
            vec![3, 1, 3, 2],
            false,
            None,
        )
        .await
        .unwrap();
        assert!(res.synced_chapters.is_empty());
        assert_eq!(res.skipped_uncached_chapters, vec![2, 3]);
        let json = serde_json::to_value(&res).unwrap();
        assert_eq!(json["skippedUncachedChapters"], serde_json::json!([2, 3]));

        let res_force = sync_chapters_batch(
            &storage,
            &settings,
            book_id,
            false,
            vec![3, 1, 2],
            true,
            None,
        )
        .await
        .unwrap();
        assert!(res_force.synced_chapters.is_empty());
        assert_eq!(res_force.skipped_uncached_chapters, vec![1, 2, 3]);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn v2_plan_batches_preserves_full_4000_char_chapters_including_ending() {
        let mut chapters = Vec::new();
        for i in 0..5usize {
            let prefix = format!("第{}章正文开始。", i + 1);
            let marker = format!("第{}章末终极反转暗号", i + 1);
            let fill = "竹林深处的剑光闪烁。".repeat(200);
            let mut text = format!("{}{}", prefix, fill);
            while text.chars().count() + marker.chars().count() < 4000 {
                text.push_str("风过林梢。");
            }
            text.push_str(&marker);
            chapters.push((i, format!("第{}章", i + 1), text));
        }
        let batches = plan_chapter_batches(&chapters, 12000);
        let mut reconstructed: HashMap<usize, String> = HashMap::new();
        for b in &batches {
            for ch in b {
                assert!(ch.part_total == 1, "4000字章节应整章一块不拆，实际 part_total={}", ch.part_total);
                reconstructed.insert(ch.chapter_index, ch.body.clone());
            }
        }
        for (idx, _, full) in &chapters {
            assert_eq!(reconstructed.get(idx).unwrap(), full, "第{}章全文（含章末反转）必须一字不差保留", idx + 1);
        }
    }

    #[test]
    fn v2_plan_batches_splits_oversized_single_chapter_by_paragraphs_without_loss() {
        let mut paras = Vec::new();
        for i in 0..180usize {
            paras.push(format!("第{}段：林凡在秘境中探寻上古遗迹，发现了未知的石碑与符文。", i + 1).repeat(4));
        }
        let full = paras.join("\n");
        assert!(full.chars().count() > 15000);
        let batches = plan_chapter_batches(&[(0, "超长章".to_string(), full.clone())], 12000);
        let mut non_overlap = String::new();
        let mut count = 0;
        for b in &batches {
            for ch in b {
                if ch.part_index == 1 {
                    assert!(ch.overlap_prefix.is_empty());
                } else {
                    assert!(!ch.overlap_prefix.is_empty(), "第2段起应带前文末尾参考");
                }
                if count > 0 {
                    non_overlap.push('\n');
                }
                non_overlap.push_str(&ch.body);
                count += 1;
            }
        }
        assert_eq!(non_overlap, full, "按段落切块后的非重叠正文拼接必须等于原文");
    }

    #[test]
    fn v2_recap_sections_includes_ending_reversal_for_uncached_summary_long_chapter() {
        static RSEQ: AtomicU64 = AtomicU64::new(1);
        let seq = RSEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!("reader_recap_test_{}_{}", std::process::id(), seq));
        let _ = std::fs::remove_dir_all(&root);
        let storage = Storage::new_for_test(root.clone());
        let bid = "recapbook";
        let mut text = "故事开头的伏笔：一把断剑。".to_string();
        while text.chars().count() < 9000 {
            text.push_str("中间发生了很多平淡的修炼日常。");
        }
        text.push_str("章末终极反转：师父其实是魔尊！");
        storage
            .save_cached_chapter(&crate::models::ChapterContent {
                book_id: bid.to_string(),
                chapter_index: 0,
                title: "第一章".to_string(),
                paragraphs: text.split('。').map(|s| format!("{}。", s)).collect(),
                raw_char_count: text.chars().count(),
                cleaned_ads_count: 0,
                from_cache: true,
            })
            .unwrap();
        let (sections, covered, missing, from_full) = build_recap_sections(&storage, bid, false, 0, 0, 12000);
        assert_eq!(covered, vec![0]);
        assert!(missing.is_empty());
        assert!(from_full);
        assert!(sections.contains("断剑"), "必须保留开头铺垫");
        assert!(sections.contains("师父其实是魔尊"), "必须保留章末反转：{}", sections);
        let _ = std::fs::remove_dir_all(&root);
    }
}
