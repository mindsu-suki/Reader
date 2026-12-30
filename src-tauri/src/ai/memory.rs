use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use serde::Deserialize;

use crate::ai::client::{
    chat_completion_stream_with_effort, chat_completion_stream_with_progress, extract_json_block,
    truncate_chars, AI_REASONING_EFFORT_COMPLEX, AI_STREAM_IDLE_TIMEOUT_SECS,
    AI_STREAM_TOTAL_TIMEOUT_SECS,
};
use crate::ai::rag::load_local_chapter;
use crate::models::{
    AiChapterSummaryResult, AiChatTurn, AiMemorySyncResult, AiTextResult, AppSettings,
    BookAiMemory, ChapterMemoryEntry, MemoryCharacter, MemoryClue, MemoryFaction,
};
use crate::storage::Storage;

const MAX_CHAPTERS_PER_BATCH: usize = 5;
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
    let model = resolve_memory_model(settings);
    let mut unique_indices: Vec<usize> = chapter_indices;
    unique_indices.sort();
    unique_indices.dedup();

    let mut memory = storage.load_book_ai_memory(book_id);
    let pending: Vec<usize> = if force {
        unique_indices
    } else {
        unique_indices
            .into_iter()
            .filter(|idx| !memory.chapters.contains_key(idx))
            .collect()
    };

    let mut available_chapters = Vec::new();
    let mut skipped_uncached_chapters = Vec::new();
    for idx in pending {
        if let Some(ch) = load_local_chapter(storage, book_id, is_demo, idx) {
            available_chapters.push(ch);
        } else {
            skipped_uncached_chapters.push(idx);
        }
    }

    if available_chapters.is_empty() {
        let index = storage.load_book_memory_index(book_id);
        let usage = storage.load_ai_usage();
        return Ok(AiMemorySyncResult {
            synced_chapters: Vec::new(),
            skipped_uncached_chapters,
            index,
            memory,
            usage,
        });
    }

    let max_ctx = (settings.ai_max_context_chars as usize).clamp(2000, 50000);
    let mut all_synced = Vec::new();
    let mut latest_usage = storage.load_ai_usage();

    for batch in available_chapters.chunks(MAX_CHAPTERS_PER_BATCH) {
        if clear_guard.as_ref().is_some_and(|g| g.is_cleared()) {
            let fresh_mem = storage.load_book_ai_memory(book_id);
            let index = storage.load_book_memory_index(book_id);
            return Ok(AiMemorySyncResult {
                synced_chapters: Vec::new(),
                skipped_uncached_chapters,
                index,
                memory: fresh_mem,
                usage: latest_usage,
            });
        }
        let batch_indices: Vec<usize> = batch.iter().map(|c| c.chapter_index).collect();
        let batch_max = *batch_indices.iter().max().unwrap_or(&0);
        let mut chapter_titles: HashMap<usize, String> = HashMap::new();
        for ch in batch {
            chapter_titles.insert(ch.chapter_index, ch.title.clone());
        }

        let per_chapter_budget = ((max_ctx.saturating_sub(1600)) / batch.len()).max(600);
        let entity_hint = build_existing_entities_hint(&memory, batch_max);

        let mut user_prompt = String::new();
        if !entity_hint.is_empty() {
            user_prompt.push_str("已有档案（请尽量沿用相同人物名、势力名、伏笔标题以便增量合并）：\n");
            user_prompt.push_str(&truncate_chars(&entity_hint, 1000));
            user_prompt.push_str("\n\n");
        }
        user_prompt.push_str("请整理以下章节：\n\n");

        for ch in batch {
            let full_text = ch.paragraphs.join("\n");
            let body = truncate_chars(&full_text, per_chapter_budget);
            user_prompt.push_str(&format!(
                "=== chapterIndex={}（第{}章）标题：{} ===\n{}\n\n",
                ch.chapter_index,
                ch.chapter_index.saturating_add(1),
                ch.title,
                body
            ));
        }

        let system_prompt = concat!(
            "你是小说阅读记忆提取助手。请严格根据提供的章节正文提取客观剧情记忆，不得臆造或剧透未提供章节。",
            "只输出一个合法 JSON 对象，不要使用 Markdown 代码块或任何额外解释文字。",
            "重要：chapters/characters/factions/clues 中的 chapterIndex、firstChapter、lastChapter 必须严格使用题目给出的 0-based 数字（例如 chapterIndex=0 就填 0，不要填 1）。",
            "JSON 结构：\n",
            "{\"chapters\":[{\"chapterIndex\":0,\"summary\":\"100到150字客观摘要\",\"keyEvents\":[\"关键事件\"],\"charactersMentioned\":[\"人物名\"]}],",
            "\"characters\":[{\"name\":\"人物名\",\"aliases\":[\"别名\"],\"role\":\"简短身份定位\",\"status\":\"当前状态\",\"firstChapter\":0,\"lastChapter\":0}],",
            "\"factions\":[{\"name\":\"势力或设定名\",\"description\":\"一句话说明\",\"lastChapter\":0}],",
            "\"clues\":[{\"title\":\"伏笔标题\",\"detail\":\"简短说明\",\"status\":\"未解|推进中|已回收\",\"firstChapter\":0,\"lastChapter\":0}]}"
        );

        let messages = vec![
            AiChatTurn {
                role: "system".to_string(),
                content: system_prompt.to_string(),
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
        let max_tokens = if batch.len() > 1 { 8192 } else { 4096 };
        let out = chat_completion_stream_with_effort(
            storage,
            &settings.ai_base_url,
            &settings.ai_api_key,
            &settings.proxy_url,
            &model,
            messages,
            max_tokens,
            temperature,
            settings.ai_daily_call_limit,
            true,
            Some(AI_REASONING_EFFORT_COMPLEX),
            AI_STREAM_IDLE_TIMEOUT_SECS,
            AI_STREAM_TOTAL_TIMEOUT_SECS,
            |_delta, chars| {
                if let Some(cb) = &on_stream_progress {
                    cb(chars);
                }
            },
        )
        .await?;
        let reply = out.text;
        latest_usage = out.usage;

        if clear_guard.as_ref().is_some_and(|g| g.is_cleared()) {
            let fresh_mem = storage.load_book_ai_memory(book_id);
            let index = storage.load_book_memory_index(book_id);
            return Ok(AiMemorySyncResult {
                synced_chapters: Vec::new(),
                skipped_uncached_chapters,
                index,
                memory: fresh_mem,
                usage: latest_usage,
            });
        }

        let update_outcome = storage.update_book_ai_memory_if(
            book_id,
            || !clear_guard.as_ref().is_some_and(|g| g.is_cleared()),
            |updated_mem| {
                merge_memory_update_json(updated_mem, &reply, &chapter_titles, &batch_indices)
            },
        )?;
        let Some((updated_mem, synced)) = update_outcome else {
            let fresh_mem = storage.load_book_ai_memory(book_id);
            let index = storage.load_book_memory_index(book_id);
            return Ok(AiMemorySyncResult {
                synced_chapters: Vec::new(),
                skipped_uncached_chapters,
                index,
                memory: fresh_mem,
                usage: latest_usage,
            });
        };
        memory = updated_mem;
        all_synced.extend(synced);
    }

    all_synced.sort();
    all_synced.dedup();
    let index = storage.load_book_memory_index(book_id);
    Ok(AiMemorySyncResult {
        synced_chapters: all_synced,
        skipped_uncached_chapters,
        index,
        memory,
        usage: latest_usage,
    })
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
    let clamped_count = count.clamp(1, 20);
    let start = current_chapter.saturating_sub(clamped_count - 1);
    let memory = storage.load_book_ai_memory(book_id);
    let max_ctx = (settings.ai_max_context_chars as usize).clamp(2000, 50000);

    let mut missing_indices = Vec::new();
    for idx in start..=current_chapter {
        if !memory.chapters.contains_key(&idx) {
            missing_indices.push(idx);
        }
    }
    let excerpt_budget = if missing_indices.is_empty() {
        0
    } else {
        ((max_ctx.saturating_sub(2400)) / missing_indices.len()).clamp(400, 2200)
    };

    let mut sections = Vec::new();
    for idx in start..=current_chapter {
        if let Some(entry) = memory.chapters.get(&idx) {
            let events = if entry.key_events.is_empty() {
                String::new()
            } else {
                format!("\n关键事件：{}", entry.key_events.join("；"))
            };
            sections.push(format!(
                "【第{}章 {}】（记忆摘要）\n{}{}",
                idx.saturating_add(1),
                entry.chapter_title,
                entry.summary,
                events
            ));
        } else if let Some(ch) = load_local_chapter(storage, book_id, is_demo, idx) {
            let excerpt = truncate_chars(&ch.paragraphs.join("\n"), excerpt_budget);
            sections.push(format!(
                "【第{}章 {}】（原文节选）\n{}",
                idx.saturating_add(1),
                ch.title,
                excerpt
            ));
        }
    }

    if sections.is_empty() {
        return Err("当前章节范围内没有已记忆或已缓存的正文内容，无法生成前情提要".to_string());
    }

    let system_prompt = format!(
        "你是《{book_title}》的防剧透阅读助手。请仅根据下方第{}章至第{}章的内容，为读者撰写一份连贯清晰的前情提要（约300至600字）。严禁提及或暗示第{}章之后的任何剧情。",
        start.saturating_add(1),
        current_chapter.saturating_add(1),
        current_chapter.saturating_add(1)
    );
    let user_prompt = format!(
        "{}\n\n请按时间顺序串联：主线推进、关键人物状态变化、以及尚未回收的悬念伏笔。",
        sections.join("\n\n")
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

    Ok(AiTextResult {
        content: out.text,
        from_cache: false,
        usage: out.usage,
    })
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
}
