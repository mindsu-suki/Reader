//! AI 伴读 V2 Tauri 命令：人物志、事件、关系图谱、记忆变更、深度 Agent 与完整重建。

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Emitter, State};

use crate::ai::agent::run_deep_agent;
use crate::ai::client::{
    chat_completion_stream_with_effort_and_cancel, truncate_chars, StreamCancelHandle,
    AI_REASONING_EFFORT_DEFAULT, AI_STREAM_IDLE_TIMEOUT_SECS, AI_STREAM_TOTAL_TIMEOUT_SECS,
};
use crate::ai::knowledge;
use crate::ai::memory::{build_memory_context, filter_memory_for_chapter};
use crate::ai::rag::{load_local_chapter, search_book_bm25};
use crate::ai::rebuild;
use crate::commands::{
    fetch_and_cache_chapter_inner, lock_unpoisoned, resolve_book_info, AppState,
};
use crate::models::*;
use crate::storage::{validate_book_id, Storage};

fn validate_and_current(book_id: &str, current_chapter: usize) -> Result<usize, String> {
    validate_book_id(book_id)?;
    Ok(current_chapter)
}

struct AskCancelGuard {
    cancels: Arc<Mutex<HashMap<String, StreamCancelHandle>>>,
    key: Option<String>,
}

impl Drop for AskCancelGuard {
    fn drop(&mut self) {
        if let Some(ref k) = self.key {
            lock_unpoisoned(&self.cancels).remove(k);
        }
    }
}

fn register_ask_cancel(
    cancels: &Arc<Mutex<HashMap<String, StreamCancelHandle>>>,
    stream_id: &Option<String>,
) -> (Option<StreamCancelHandle>, AskCancelGuard) {
    let sid = stream_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let handle = sid.as_ref().map(|k| {
        let h = StreamCancelHandle::new();
        lock_unpoisoned(cancels).insert(k.clone(), h.clone());
        h
    });
    let guard = AskCancelGuard {
        cancels: cancels.clone(),
        key: sid,
    };
    (handle, guard)
}

#[tauri::command]
pub async fn ai_recap_recent_v2(
    book_id: String,
    current_chapter: usize,
    count: usize,
    state: State<'_, AppState>,
) -> Result<AiRecapResult, String> {
    validate_book_id(&book_id)?;
    let (book_title, _, is_demo) = resolve_book_info(&state, &book_id);
    let settings = lock_unpoisoned(&state.settings).clone();
    crate::ai::memory::recap_recent_chapters_v2(
        &state.storage,
        &settings,
        &book_id,
        is_demo,
        &book_title,
        current_chapter,
        count,
    )
    .await
}

#[tauri::command]
pub async fn ai_ask_book_v2(
    app: AppHandle,
    req: AiAskRequest,
    state: State<'_, AppState>,
) -> Result<AiAskResponse, String> {
    validate_book_id(&req.book_id)?;
    let trimmed_q = req.question.trim().to_string();
    if trimmed_q.is_empty() {
        return Err("请输入要提问的内容".to_string());
    }
    let max_chapter = req.current_chapter;
    let (book_title, book_author, is_demo) = resolve_book_info(&state, &req.book_id);
    let settings = lock_unpoisoned(&state.settings).clone();
    let storage = state.storage.clone();

    if req.deep_mode.unwrap_or(false) {
        let (cancel_handle, _cancel_guard) =
            register_ask_cancel(&state.ai_ask_cancels, &req.stream_id);
        let _agent_guard = crate::ai::agent::agent_mutex().lock().await;
        return run_deep_agent(
            storage,
            settings,
            Some(app),
            req.clone(),
            cancel_handle,
            |_ev: AgentProgressEvent| {},
        )
        .await;
    }

    // 普通问答：复用“章节摘要 + 统一知识库上下文 + 最近 5 章 + BM25 原文 + 当前章尾部”单轮回答
    let storage_bg = storage.clone();
    let bid_bg = req.book_id.clone();
    let q_bg = trimmed_q.clone();
    let max_ctx = (settings.ai_max_context_chars as usize).clamp(2000, 50000);
    let focus_id = req.focus_character_id.clone();

    let (citations, context_block, used_memory_chapters, fallback_excerpt, kb_context) =
        tokio::task::spawn_blocking(move || {
            let mem_budget = (max_ctx * 30 / 100).clamp(800, 6000);
            let kb_budget = (max_ctx * 20 / 100).clamp(800, 5000);
            let rag_budget = (max_ctx * 25 / 100).clamp(800, 5000);
            let chapter_budget_base = (max_ctx * 25 / 100).clamp(1000, 4000);

            let memory = storage_bg.load_book_ai_memory(&bid_bg);
            let filtered = filter_memory_for_chapter(&memory, max_chapter);
            let used_mem_count = filtered.chapters.len();
            let memory_context = build_memory_context(&memory, max_chapter, mem_budget);
            let kb_ctx = knowledge::build_chapter_memory_context(
                &storage_bg,
                &bid_bg,
                max_chapter,
                &q_bg,
                kb_budget,
            );

            let mut citations = search_book_bm25(&storage_bg, &bid_bg, is_demo, max_chapter, &q_bg, 6);
            let mut rag_used = 0usize;
            let mut kept = 0usize;
            for c in &citations {
                let len = c.snippet.chars().count();
                if kept > 0 && rag_used + len > rag_budget {
                    break;
                }
                rag_used += len;
                kept += 1;
            }
            citations.truncate(kept);
            let leftover = (mem_budget.saturating_sub(memory_context.chars().count()))
                + rag_budget.saturating_sub(rag_used);
            let chapter_budget = chapter_budget_base + leftover;
            let fallback_excerpt = load_local_chapter(&storage_bg, &bid_bg, is_demo, max_chapter)
                .map(|ch| {
                    let full = ch.paragraphs.join("\n");
                    let total = full.chars().count();
                    if total <= chapter_budget {
                        full
                    } else {
                        let tail: String = full.chars().skip(total - chapter_budget).collect();
                        format!("…{tail}")
                    }
                })
                .unwrap_or_default();
            let mut combined = String::new();
            if !memory_context.is_empty() {
                combined.push_str(&memory_context);
            }
            (citations, combined, used_mem_count, fallback_excerpt, kb_ctx)
        })
        .await
        .map_err(|e| format!("检索本地阅读记忆失败: {e}"))?;

    let author_note = if book_author.trim().is_empty() {
        String::new()
    } else {
        format!("（作者：{}）", book_author.trim())
    };
    let mut system_prompt = format!(
        "你是《{book_title}》{author_note}的防剧透专属阅读助手。读者当前只读到第{}章（chapterIndex={}）。\n\
        铁律：\n\
        1. 严禁剧透或暗示第{}章之后的任何剧情、人物结局、隐藏身份或反转；\n\
        2. 优先依据下方提供的「阅读记忆档案」「人物与剧情档案」和「本地原文引用」作答；若资料不足以确定，请如实说明目前前文尚未提及，不要编造；\n\
        3. 回答简洁清晰，涉及人物时优先按距离当前章最近出场的顺序组织，并点出相关章节号。",
        max_chapter.saturating_add(1),
        max_chapter,
        max_chapter.saturating_add(1)
    );
    if !kb_context.trim().is_empty() {
        system_prompt.push_str("\n\n=== 人物与剧情档案（已按当前章防剧透回放）===\n");
        system_prompt.push_str(kb_context.trim());
    }
    if !context_block.is_empty() {
        system_prompt.push_str("\n\n=== 阅读记忆档案（已防剧透隔离）===\n");
        system_prompt.push_str(&context_block);
    }
    if !citations.is_empty() {
        system_prompt.push_str("\n\n=== 本地原文引用（BM25 检索）===\n");
        for (i, c) in citations.iter().enumerate() {
            system_prompt.push_str(&format!(
                "[引用{}] 第{}章 {}：{}\n",
                i + 1,
                c.chapter_index.saturating_add(1),
                c.chapter_title,
                c.snippet
            ));
        }
    }
    if !fallback_excerpt.is_empty() {
        system_prompt.push_str(&format!(
            "\n\n=== 当前第{}章原文（读者最近读到的部分）===\n{}\n",
            max_chapter.saturating_add(1),
            fallback_excerpt
        ));
    }
    if let Some(fid) = focus_id.filter(|s| !s.trim().is_empty()) {
        if let Ok(detail) =
            knowledge::get_character_detail(&storage, &req.book_id, &fid, max_chapter)
        {
            system_prompt.push_str(&format!(
                "\n\n=== 本次聚焦人物：{}（{}）===\n{}（身份：{}，状态：{}）\n",
                detail.profile.name,
                detail.profile.tier,
                detail.profile.role,
                detail.profile.role,
                detail.profile.status
            ));
        }
    }

    let mut messages = vec![AiChatTurn {
        role: "system".to_string(),
        content: system_prompt,
    }];
    let hist_start = req.history.len().saturating_sub(8);
    for turn in &req.history[hist_start..] {
        let role = turn.role.trim().to_ascii_lowercase();
        if role != "user" && role != "assistant" {
            continue;
        }
        let content = turn.content.trim();
        if content.is_empty() {
            continue;
        }
        messages.push(AiChatTurn {
            role,
            content: truncate_chars(content, 1500),
        });
    }
    messages.push(AiChatTurn {
        role: "user".to_string(),
        content: trimmed_q,
    });

    let (cancel_handle, _cancel_guard) = register_ask_cancel(&state.ai_ask_cancels, &req.stream_id);
    let sid = req
        .stream_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let mut pending_buf = String::new();
    let mut last_emit: Option<std::time::Instant> = None;
    let out = chat_completion_stream_with_effort_and_cancel(
        &storage,
        &settings.ai_base_url,
        &settings.ai_api_key,
        &settings.proxy_url,
        &settings.ai_model,
        messages,
        4096,
        settings.ai_temperature,
        settings.ai_daily_call_limit,
        true,
        Some(AI_REASONING_EFFORT_DEFAULT),
        AI_STREAM_IDLE_TIMEOUT_SECS,
        AI_STREAM_TOTAL_TIMEOUT_SECS,
        cancel_handle,
        |delta, _chars| {
            let Some(ref active_sid) = sid else { return };
            if delta.is_empty() {
                return;
            }
            pending_buf.push_str(delta);
            let should_emit = last_emit
                .map(|t| {
                    t.elapsed() >= std::time::Duration::from_millis(40) || pending_buf.len() >= 24
                })
                .unwrap_or(true);
            if should_emit {
                let chunk = std::mem::take(&mut pending_buf);
                last_emit = Some(std::time::Instant::now());
                let _ = app.emit(
                    "ai:ask-stream-delta",
                    serde_json::json!({
                        "streamId": active_sid,
                        "bookId": &req.book_id,
                        "delta": chunk,
                    }),
                );
            }
        },
    )
    .await?;

    if let Some(ref active_sid) = sid {
        if !pending_buf.is_empty() {
            let chunk = std::mem::take(&mut pending_buf);
            let _ = app.emit(
                "ai:ask-stream-delta",
                serde_json::json!({
                    "streamId": active_sid,
                    "bookId": &req.book_id,
                    "delta": chunk,
                }),
            );
        }
    }

    Ok(AiAskResponse {
        answer: out.text,
        citations,
        used_memory_chapters,
        usage: out.usage,
        mode: "normal".to_string(),
        tool_trace: Vec::new(),
        rounds: 1,
        applied_change_ids: Vec::new(),
        conflict_count: 0,
    })
}

#[tauri::command]
pub fn ai_cancel_deep_agent(run_id: String, state: State<'_, AppState>) -> Result<bool, String> {
    crate::commands::ai_cancel_ask_stream(run_id, state)
}

#[tauri::command]
pub fn ai_list_characters(
    book_id: String,
    current_chapter: usize,
    filter: Option<String>,
    query: Option<String>,
    sort_by: Option<String>,
    state: State<'_, AppState>,
) -> Result<CharacterListResponse, String> {
    let ch = validate_and_current(&book_id, current_chapter)?;
    Ok(knowledge::list_characters(
        &state.storage,
        &book_id,
        ch,
        filter.as_deref(),
        query.as_deref(),
        sort_by.as_deref(),
    ))
}

#[tauri::command]
pub fn ai_get_character_detail(
    book_id: String,
    character_id: String,
    current_chapter: usize,
    state: State<'_, AppState>,
) -> Result<CharacterDetailResponse, String> {
    let ch = validate_and_current(&book_id, current_chapter)?;
    knowledge::get_character_detail(&state.storage, &book_id, &character_id, ch)
}

#[tauri::command]
pub async fn ai_update_character(
    req: UpdateCharacterRequest,
    state: State<'_, AppState>,
) -> Result<CharacterDetailResponse, String> {
    let storage = state.storage.clone();
    tokio::task::spawn_blocking(move || knowledge::update_character(&storage, &req))
        .await
        .map_err(|e| format!("更新人物失败: {e}"))?
}

#[tauri::command]
pub async fn ai_merge_characters(
    req: MergeCharactersRequest,
    state: State<'_, AppState>,
) -> Result<CharacterDetailResponse, String> {
    let storage = state.storage.clone();
    tokio::task::spawn_blocking(move || knowledge::merge_characters(&storage, &req))
        .await
        .map_err(|e| format!("合并人物失败: {e}"))?
}

#[tauri::command]
pub fn ai_list_events(
    book_id: String,
    current_chapter: usize,
    character_id: Option<String>,
    query: Option<String>,
    state: State<'_, AppState>,
) -> Result<EventListResponse, String> {
    let ch = validate_and_current(&book_id, current_chapter)?;
    Ok(knowledge::list_events(
        &state.storage,
        &book_id,
        ch,
        character_id.as_deref(),
        query.as_deref(),
    ))
}

#[tauri::command]
pub fn ai_get_relationship_graph(
    book_id: String,
    current_chapter: usize,
    center_character_id: Option<String>,
    depth: Option<usize>,
    include_archived: Option<bool>,
    state: State<'_, AppState>,
) -> Result<RelationshipGraphResponse, String> {
    let ch = validate_and_current(&book_id, current_chapter)?;
    Ok(knowledge::get_relationship_graph(
        &state.storage,
        &book_id,
        ch,
        center_character_id.as_deref(),
        depth.unwrap_or(1).clamp(1, 3),
        include_archived.unwrap_or(false),
    ))
}

#[tauri::command]
pub fn ai_get_memory_changes(
    book_id: String,
    current_chapter: usize,
    state: State<'_, AppState>,
) -> Result<MemoryChangeListResponse, String> {
    let ch = validate_and_current(&book_id, current_chapter)?;
    Ok(knowledge::list_changes(&state.storage, &book_id, ch))
}

#[tauri::command]
pub async fn ai_revert_memory_change(
    book_id: String,
    change_id: String,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let storage = state.storage.clone();
    tokio::task::spawn_blocking(move || {
        knowledge::revert_change(&storage, &book_id, &change_id).map(|_| true)
    })
    .await
    .map_err(|e| format!("撤销变更失败: {e}"))?
}

#[tauri::command]
pub async fn ai_resolve_memory_conflict(
    book_id: String,
    conflict_id: String,
    accept: bool,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let storage = state.storage.clone();
    tokio::task::spawn_blocking(move || {
        knowledge::resolve_conflict(&storage, &book_id, &conflict_id, accept).map(|_| true)
    })
    .await
    .map_err(|e| format!("处理冲突失败: {e}"))?
}

#[tauri::command]
pub fn ai_get_knowledge_overview(
    book_id: String,
    current_chapter: usize,
    state: State<'_, AppState>,
) -> Result<KnowledgeBase, String> {
    let ch = validate_and_current(&book_id, current_chapter)?;
    let kb = knowledge::load_knowledge(&state.storage, &book_id);
    Ok(knowledge::project_for_chapter(&kb, ch))
}

fn find_book_and_metas(state: &State<'_, AppState>, book_id: &str) -> (BookKind, bool, usize, Option<BookMeta>, Vec<ChapterMeta>) {
    let (kind, is_demo, book) = {
        let books = lock_unpoisoned(&state.books);
        if let Some(b) = books.iter().find(|b| b.id == book_id) {
            (b.kind.clone(), b.kind == BookKind::Demo, Some(b.clone()))
        } else if book_id == "demo-guide" {
            (BookKind::Demo, true, None)
        } else {
            (BookKind::Txt, false, None)
        }
    };
    let metas = state.storage.load_chapters_meta_raw(book_id).unwrap_or_default();
    (kind, is_demo, metas.len(), book, metas)
}

#[tauri::command]
pub fn ai_estimate_rebuild(
    book_id: String,
    current_chapter: usize,
    state: State<'_, AppState>,
) -> Result<RebuildEstimate, String> {
    validate_book_id(&book_id)?;
    let (kind, _, len, _, _) = find_book_and_metas(&state, &book_id);
    let settings = lock_unpoisoned(&state.settings).clone();
    rebuild::estimate_rebuild(&state.storage, &settings, &book_id, current_chapter, kind, len)
}

fn spawn_rebuild_worker(
    app: AppHandle,
    state: &State<'_, AppState>,
    book_id: &str,
    current_chapter: usize,
    ctrl: Arc<rebuild::RebuildControl>,
) {
    let worker_storage = state.storage.clone();
    let worker_settings = lock_unpoisoned(&state.settings).clone();
    let book_id_owned = book_id.to_string();
    let (kind, is_demo, _, book_opt, metas) = find_book_and_metas(state, book_id);
    let online_book = rebuild::is_online_kind(kind);
    let sources = { lock_unpoisoned(&state.sources).clone() };
    let global_seq = state.ai_global_clear_seq.clone();
    let book_seq = state.book_clear_seq(book_id);

    let fetch_storage = worker_storage.clone();
    let fetch_settings = worker_settings.clone();
    let fetch_one = move |idx: usize| -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<bool, String>> + Send>> {
        let storage = fetch_storage.clone();
        let settings = fetch_settings.clone();
        let sources = sources.clone();
        let book_opt = book_opt.clone();
        let metas = metas.clone();
        Box::pin(async move {
            if idx >= metas.len() {
                return Ok(false);
            }
            let Some(ref book) = book_opt else {
                return Ok(false);
            };
            fetch_and_cache_chapter_inner(&storage, &settings, &sources, book, &metas[idx])
                .await
                .map(|_| true)
        })
    };

    let app_emit = app.clone();
    let bid_emit = book_id_owned.clone();
    let on_batch_done: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
        let _ = app_emit.emit(
            "ai:rebuild-progress",
            serde_json::json!({ "bookId": &bid_emit }),
        );
    });

    // Keep current_chapter referenced for debugging clarity when current_chapter is beyond target.
    let _ = current_chapter;
    tauri::async_runtime::spawn(async move {
        rebuild::run_rebuild_task(
            worker_storage,
            worker_settings,
            book_id_owned,
            is_demo,
            online_book,
            ctrl,
            global_seq,
            book_seq,
            fetch_one,
            Some(on_batch_done),
        )
        .await;
    });
}

#[tauri::command]
pub fn ai_start_rebuild(
    app: AppHandle,
    book_id: String,
    current_chapter: usize,
    state: State<'_, AppState>,
) -> Result<RebuildStatus, String> {
    validate_book_id(&book_id)?;
    let settings = lock_unpoisoned(&state.settings).clone();
    if settings.ai_base_url.trim().is_empty() || settings.ai_model.trim().is_empty() {
        return Err("请先在「我的 → AI 助手设置」中配置 AI 网关后再完整重建".to_string());
    }
    let (ctrl, should_spawn) =
        rebuild::prepare_new_rebuild(&state.storage, &book_id, current_chapter, false)?;
    let status = rebuild::get_rebuild_status(&state.storage, &book_id);
    if should_spawn {
        spawn_rebuild_worker(app, &state, &book_id, current_chapter, ctrl);
    }
    Ok(status)
}

#[tauri::command]
pub fn ai_control_rebuild(
    app: AppHandle,
    book_id: String,
    action: String,
    state: State<'_, AppState>,
) -> Result<RebuildStatus, String> {
    validate_book_id(&book_id)?;
    let status = rebuild::control_rebuild(&state.storage, &book_id, &action)?;
    if action == "resume" && !rebuild::is_task_running(&book_id) {
        let target = rebuild::resumable_target_chapter(&state.storage, &book_id)
            .unwrap_or(status.current_chapter.unwrap_or(0));
        let (ctrl, should_spawn) =
            rebuild::prepare_new_rebuild(&state.storage, &book_id, target, true)?;
        if should_spawn {
            spawn_rebuild_worker(app, &state, &book_id, target, ctrl);
        }
        return Ok(rebuild::get_rebuild_status(&state.storage, &book_id));
    }
    Ok(status)
}

#[tauri::command]
pub fn ai_get_rebuild_status(
    book_id: String,
    state: State<'_, AppState>,
) -> Result<RebuildStatus, String> {
    validate_book_id(&book_id)?;
    Ok(rebuild::get_rebuild_status(&state.storage, &book_id))
}
