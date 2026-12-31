//! 手写最多 10 轮的小说深度分析 Agent（结构化 JSON 动作协议，兼容 OpenAI 兼容流式接口）。

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;
use std::time::Instant;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio::sync::Mutex;

use crate::ai::client::{
    extract_json_block, strip_think_tags, truncate_chars, StreamCancelHandle, AI_STREAM_CANCELLED_ERR,
};
use crate::ai::knowledge::{self, list_events, AgentCandidateFact};
use crate::ai::rag::{load_local_chapter, search_book_bm25};
use crate::models::*;
use crate::storage::Storage;

pub const AGENT_MAX_ROUNDS: usize = 10;
pub const AGENT_TOOL_ROUNDS: usize = 8;

const TOOL_NAMES_DESC: &str = "\
可用只读工具（所有 chapterIndex / startChapter / endChapter 均为 0 开始的章节索引，第 1 章对应 0，第 N 章填 N-1）：\n\
1. search_book：全文关键词检索（BM25）。必填 query；可选 topK（默认 6，1~12）。返回 [引用 第N章 标题] 原文片段。\n\
2. read_chapter：读取单章本地正文切片。必填 chapterIndex；可选 startParagraph（默认 0）、maxChars（默认 3500，500~8000）。\n\
3. get_chapter_summary：查询章节摘要。传 chapterIndex 查单章，或传 startChapter/endChapter 查范围（最多 20 章）。\n\
4. get_recent_story：查询最近剧情。可选 count（默认 5，1~15），返回当前进度往前若干章摘要与关键事件。\n\
5. get_character：查询人物档案。传 name 或 characterId，返回等级 S/A/B/C、身份、状态、势力、境界、性格、出场与属性。\n\
6. get_character_timeline：查询人物经历时间线。传 name 或 characterId，可选 limit（默认 15，1~50）。\n\
7. get_relationships：查询人物关系。可选 name 或 characterId（不传返回核心人物的前 30 条关系边）。\n\
8. get_events：查询事件列表。可选 characterName/characterId、query、limit（默认 12）。\n\
9. get_event_detail：查询事件完整详情与证据。必填 eventId 或 title。\n\
10. get_faction：查询势力与成员。可选 name（不传返回前 20 个主要势力）。\n\
11. get_clues：查询伏笔与推进记录。可选 status（模糊匹配，如“未解”）、limit（默认 20）。";

/// 生产入口：手写最多 10 轮深度分析循环，并负责最终回答的平滑流式推送与取消。
/// 注：移除了桩代码中未在参数中出现的 Fut 泛型参数，避免正常调用触发 E0282 推导失败。
pub async fn run_deep_agent<F>(
    storage: Storage,
    settings: AppSettings,
    app: Option<AppHandle>,
    req: AiAskRequest,
    cancel_handle: Option<StreamCancelHandle>,
    mut on_progress: F,
) -> Result<AiAskResponse, String>
where
    F: FnMut(AgentProgressEvent) + Send,
{
    if settings.ai_base_url.trim().is_empty() {
        return Err("请先在「我的 → AI 助手设置」中配置 AI 服务地址（ai_base_url）".to_string());
    }
    let resolved = crate::ai::memory::resolve_memory_model(&settings);
    let model = if resolved.trim().is_empty() {
        settings.ai_model.trim().to_string()
    } else {
        resolved.trim().to_string()
    };
    if model.is_empty() {
        return Err("请先在「我的 → AI 助手设置」中选择或填写模型名称".to_string());
    }

    let run_id = req
        .stream_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            format!(
                "deep-{}",
                crate::storage::stable_id(&format!(
                    "{}:{}:{}",
                    req.book_id,
                    req.current_chapter,
                    chrono::Local::now().to_rfc3339()
                ))
            )
        });

    if is_cancelled(&cancel_handle) {
        return Err(AI_STREAM_CANCELLED_ERR.to_string());
    }

    let max_chapter_index = req.current_chapter;
    let focus_label = build_focus_label(&storage, &req, max_chapter_index);

    let runner_storage = storage.clone();
    let runner_settings = settings.clone();
    let runner_model = model;
    let runner_cancel = cancel_handle.clone();
    let model_runner: AgentModelRunner = Arc::new(
        move |messages: Vec<AiChatTurn>, _round: usize, max_tokens: u32, _timeout_secs: u32| {
            let storage = runner_storage.clone();
            let settings = runner_settings.clone();
            let model = runner_model.clone();
            let cancel_handle = runner_cancel.clone();
            Box::pin(async move {
                let out = crate::ai::client::chat_completion_stream_with_effort_and_cancel(
                    &storage,
                    &settings.ai_base_url,
                    &settings.ai_api_key,
                    &settings.proxy_url,
                    &model,
                    messages,
                    max_tokens,
                    settings.ai_temperature.clamp(0.0, 0.7),
                    settings.ai_daily_call_limit,
                    true,
                    None,
                    crate::ai::client::AI_STREAM_IDLE_TIMEOUT_SECS,
                    crate::ai::client::AI_STREAM_TOTAL_TIMEOUT_SECS,
                    cancel_handle,
                    |_delta, _chars| {},
                )
                .await?;
                Ok((out.text, out.usage))
            })
        },
    );

    let mut res = match run_agent_with_runner(
        &storage,
        max_chapter_index,
        &req.book_id,
        &req.question,
        focus_label.as_deref(),
        model_runner,
        cancel_handle.clone(),
        |mut event: AgentProgressEvent| {
            event.run_id = run_id.clone();
            if let Some(app_handle) = &app {
                let _ = app_handle.emit("ai:deep-agent-progress", &event);
            }
            on_progress(event);
        },
    )
    .await
    {
        Ok(res) => res,
        Err(err) => return Err(err),
    };

    if is_cancelled(&cancel_handle) {
        let event = AgentProgressEvent {
            run_id: run_id.clone(),
            book_id: req.book_id.clone(),
            phase: "cancelled".to_string(),
            round: res.rounds,
            max_rounds: AGENT_MAX_ROUNDS,
            message: AI_STREAM_CANCELLED_ERR.to_string(),
            tool: None,
            citations: res.citations.clone(),
            delta: None,
            tool_trace: res.tool_trace.clone(),
        };
        if let Some(app_handle) = &app {
            let _ = app_handle.emit("ai:deep-agent-progress", &event);
        }
        on_progress(event);
        return Err(AI_STREAM_CANCELLED_ERR.to_string());
    }

    let chars: Vec<char> = res.answer.chars().collect();
    for slice in chars.chunks(12) {
        if is_cancelled(&cancel_handle) {
            let event = AgentProgressEvent {
                run_id: run_id.clone(),
                book_id: req.book_id.clone(),
                phase: "cancelled".to_string(),
                round: res.rounds,
                max_rounds: AGENT_MAX_ROUNDS,
                message: AI_STREAM_CANCELLED_ERR.to_string(),
                tool: None,
                citations: res.citations.clone(),
                delta: None,
                tool_trace: res.tool_trace.clone(),
            };
            if let Some(app_handle) = &app {
                let _ = app_handle.emit("ai:deep-agent-progress", &event);
            }
            on_progress(event);
            return Err(AI_STREAM_CANCELLED_ERR.to_string());
        }
        let chunk: String = slice.iter().collect();
        let progress_event = AgentProgressEvent {
            run_id: run_id.clone(),
            book_id: req.book_id.clone(),
            phase: "writing".to_string(),
            round: res.rounds,
            max_rounds: AGENT_MAX_ROUNDS,
            message: "正在输出最终分析".to_string(),
            tool: None,
            citations: res.citations.clone(),
            delta: Some(chunk.clone()),
            tool_trace: Vec::new(),
        };
        if let Some(app_handle) = &app {
            let _ = app_handle.emit("ai:deep-agent-progress", &progress_event);
            let _ = app_handle.emit(
                "ai:ask-stream-delta",
                json!({
                    "streamId": req.stream_id,
                    "bookId": req.book_id,
                    "delta": chunk,
                }),
            );
        }
        on_progress(progress_event);
        tokio::time::sleep(std::time::Duration::from_millis(6)).await;
    }

    if is_cancelled(&cancel_handle) {
        let event = AgentProgressEvent {
            run_id: run_id.clone(),
            book_id: req.book_id.clone(),
            phase: "cancelled".to_string(),
            round: res.rounds,
            max_rounds: AGENT_MAX_ROUNDS,
            message: AI_STREAM_CANCELLED_ERR.to_string(),
            tool: None,
            citations: res.citations.clone(),
            delta: None,
            tool_trace: res.tool_trace.clone(),
        };
        if let Some(app_handle) = &app {
            let _ = app_handle.emit("ai:deep-agent-progress", &event);
        }
        on_progress(event);
        return Err(AI_STREAM_CANCELLED_ERR.to_string());
    }

    let done_event = AgentProgressEvent {
        run_id: run_id.clone(),
        book_id: req.book_id.clone(),
        phase: "done".to_string(),
        round: res.rounds,
        max_rounds: AGENT_MAX_ROUNDS,
        message: "深度分析完成".to_string(),
        tool: None,
        citations: res.citations.clone(),
        delta: None,
        tool_trace: res.tool_trace.clone(),
    };
    if let Some(app_handle) = &app {
        let _ = app_handle.emit("ai:deep-agent-progress", &done_event);
    }
    on_progress(done_event);

    res.mode = "deep".to_string();
    Ok(res)
}

/// 可测试的运行器抽象。
/// 参数约定：`(messages, round, max_tokens, timeout_secs)`，其中 `round` 为当前模型轮次（1-based，1~10），
/// `max_tokens` 为最大输出 token 数（4096），`timeout_secs` 为超时秒数提示（300）。
pub type AgentModelRunner = Arc<
    dyn Fn(Vec<AiChatTurn>, usize, u32, u32) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(String, AiUsageStats), String>> + Send>>
        + Send
        + Sync,
>;

enum ParsedAgentAction {
    Tool {
        tool: String,
        args: Value,
    },
    ToolBatch {
        calls: Vec<(String, Value)>,
    },
    Final {
        answer: String,
        candidates: Vec<AgentCandidateFact>,
    },
    Verify {
        answer: String,
        candidates: Vec<AgentCandidateFact>,
    },
    PureText {
        text: String,
    },
    Invalid {
        reason: String,
    },
}

#[derive(Default)]
struct CandidateCommitReport {
    applied_ids: Vec<String>,
    conflict_count: usize,
    committed_lines: Vec<String>,
    rejected_count: usize,
    error: Option<String>,
}

impl CandidateCommitReport {
    fn feedback_text(&self, total_candidates_seen: usize) -> String {
        let mut text = format!(
            "[本地核验与自动入档结果]\napplied_count={}（通过核验并入档的变更数），conflict_count={}（进入待核对冲突数）。\n",
            self.applied_ids.len(),
            self.conflict_count
        );
        if self.committed_lines.is_empty() {
            text.push_str("本次提交中没有候选事实通过原文证据核验。\n");
        } else {
            text.push_str("已通过原文核验并提交入档的事实：\n");
            for line in &self.committed_lines {
                text.push_str("- ");
                text.push_str(line);
                text.push('\n');
            }
        }
        if self.rejected_count > 0 {
            text.push_str(&format!(
                "另有 {} 条候选因未在指定章节找到匹配原文或超出当前阅读进度被本地剔除，严禁当作已证实事实写入最终回答。\n",
                self.rejected_count
            ));
        }
        if let Some(err) = &self.error {
            text.push_str(&format!("知识库写入提示：{}\n", err));
        }
        if total_candidates_seen == 0 {
            text.push_str("说明：模型此前未提供 candidate_updates（数量为 0）。\n");
        }
        text
    }
}

fn verify_and_apply_candidates(
    storage: &Storage,
    book_id: &str,
    max_chapter_index: usize,
    candidates: &[AgentCandidateFact],
    processed_keys: &mut HashSet<String>,
) -> CandidateCommitReport {
    let mut report = CandidateCommitReport::default();
    let mut valid: Vec<AgentCandidateFact> = Vec::new();

    for cand in candidates {
        let key = candidate_key(cand);
        if !processed_keys.insert(key) {
            continue;
        }
        if cand.chapter_index > max_chapter_index || cand.quote.trim().is_empty() {
            report.rejected_count += 1;
            continue;
        }
        match knowledge::verify_quote_evidence(storage, book_id, cand.chapter_index, &cand.quote) {
            Some(ev) if ev.chapter_index <= max_chapter_index => {
                let mut verified = cand.clone();
                if !ev.quote.trim().is_empty() {
                    verified.quote = ev.quote;
                }
                report.committed_lines.push(format!(
                    "[{}] {}（第{}章）{}，证据原文：「{}」",
                    if verified.kind.is_empty() { "fact" } else { &verified.kind },
                    if verified.character_name.is_empty() { &verified.title } else { &verified.character_name },
                    verified.chapter_index + 1,
                    if verified.detail.is_empty() { &verified.status } else { &verified.detail },
                    truncate_chars(&verified.quote, 80)
                ));
                valid.push(verified);
            }
            _ => {
                report.rejected_count += 1;
            }
        }
    }

    if !valid.is_empty() {
        match knowledge::apply_agent_candidates(storage, book_id, "agent", max_chapter_index, &valid) {
            Ok((ids, conflicts)) => {
                for id in ids {
                    if !report.applied_ids.contains(&id) {
                        report.applied_ids.push(id);
                    }
                }
                report.conflict_count += conflicts;
            }
            Err(e) => {
                report.error = Some(format!("自动入档调用失败：{e}"));
                report.committed_lines.clear();
            }
        }
    }

    report
}

fn candidate_key(c: &AgentCandidateFact) -> String {
    format!(
        "{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}\u{1f}{}",
        c.kind, c.character_name, c.target_name, c.title, c.detail, c.status, c.relation_type, c.polarity, c.chapter_index, c.quote
    )
}

/// 注入自定义 model_runner 的 Agent 核心循环，严格限制最多 10 次模型调用。
pub async fn run_agent_with_runner<F>(
    storage: &Storage,
    max_chapter_index: usize,
    book_id: &str,
    question: &str,
    focus_label: Option<&str>,
    model_runner: AgentModelRunner,
    cancel_handle: Option<StreamCancelHandle>,
    mut on_progress: F,
) -> Result<AiAskResponse, String>
where
    F: FnMut(AgentProgressEvent) + Send,
{
    let run_id = format!(
        "deep-{}",
        crate::storage::stable_id(&format!(
            "{}:{}:{}:{}",
            book_id,
            max_chapter_index,
            question,
            chrono::Local::now().to_rfc3339()
        ))
    );
    let make_event = |phase: &str,
                     round: usize,
                     message: String,
                     tool: Option<String>,
                     citations: Vec<RagCitation>,
                     tool_trace: &[AgentToolTrace]| AgentProgressEvent {
        run_id: run_id.clone(),
        book_id: book_id.to_string(),
        phase: phase.to_string(),
        round,
        max_rounds: AGENT_MAX_ROUNDS,
        message,
        tool,
        citations,
        delta: None,
        tool_trace: tool_trace.to_vec(),
    };

    let mut all_citations: Vec<RagCitation> = Vec::new();
    let mut chapter_indices: HashSet<usize> = HashSet::new();
    let mut tool_trace: Vec<AgentToolTrace> = Vec::new();

    if is_cancelled(&cancel_handle) {
        on_progress(make_event(
            "cancelled",
            0,
            AI_STREAM_CANCELLED_ERR.to_string(),
            None,
            Vec::new(),
            &tool_trace,
        ));
        return Err(AI_STREAM_CANCELLED_ERR.to_string());
    }

    let mut prefetch_blocks = Vec::new();
    if let Ok((text, cites, chs)) = execute_agent_tool(
        storage,
        book_id,
        max_chapter_index,
        "get_recent_story",
        &json!({ "count": 5 }),
    ) {
        absorb_tool_output(&mut all_citations, &mut chapter_indices, cites, chs, max_chapter_index);
        prefetch_blocks.push(format!("【近期剧情摘要与关键事件（get_recent_story）】\n{text}"));
    }
    if let Some(focus) = focus_label.map(str::trim).filter(|s| !s.is_empty()) {
        let focus_name = focus.split('（').next().unwrap_or(focus).trim();
        if let Ok((text, cites, chs)) = execute_agent_tool(
            storage,
            book_id,
            max_chapter_index,
            "get_character",
            &json!({ "name": focus_name }),
        ) {
            absorb_tool_output(&mut all_citations, &mut chapter_indices, cites, chs, max_chapter_index);
            prefetch_blocks.push(format!("【聚焦对象档案预查（get_character）】\n{text}"));
        }
    }
    let initial_query: String = question.trim().chars().take(24).collect();
    if initial_query.chars().count() >= 2 {
        if let Ok((text, cites, chs)) = execute_agent_tool(
            storage,
            book_id,
            max_chapter_index,
            "search_book",
            &json!({ "query": initial_query, "topK": 4 }),
        ) {
            absorb_tool_output(&mut all_citations, &mut chapter_indices, cites, chs, max_chapter_index);
            prefetch_blocks.push(format!("【问题相关原文初筛（search_book）】\n{text}"));
        }
    }

    let system_prompt = build_agent_system_prompt(max_chapter_index);
    let prefetch_text = if prefetch_blocks.is_empty() {
        "（本地暂无已缓存的摘要或预检索命中，可通过工具继续查证）".to_string()
    } else {
        prefetch_blocks.join("\n\n")
    };
    let initial_user = format!(
        "【读者问题】\n{question}\n\n【聚焦对象】\n{}\n\n【当前阅读进度与防剧透边界】\n读者当前只读到第 {} 章（max_chapter_index = {}，chapterIndex 从 0 开始，第 1 章对应 0）。严禁透露、读取或检索第 {} 章之后的任何内容。\n\n【初始上下文（本地已预取，不占模型轮次）】\n{}\n\n请开始第 1 轮分析，严格按系统提示的 JSON 协议输出单个 JSON 对象。",
        focus_label.map(str::trim).filter(|s| !s.is_empty()).unwrap_or("无特定聚焦对象"),
        max_chapter_index + 1,
        max_chapter_index,
        max_chapter_index + 1,
        truncate_chars(&prefetch_text, 18000)
    );

    let mut messages = vec![
        AiChatTurn {
            role: "system".to_string(),
            content: system_prompt,
        },
        AiChatTurn {
            role: "user".to_string(),
            content: initial_user,
        },
    ];

    let mut usage = storage.load_ai_usage();
    let mut rounds_called = 0usize;
    let mut consecutive_parse_failures = 0usize;
    let mut verify_draft: Option<String> = None;
    let mut final_answer: Option<String> = None;
    let mut last_fallback_text = String::new();
    let mut pending_candidates: Vec<AgentCandidateFact> = Vec::new();
    let mut processed_candidate_keys: HashSet<String> = HashSet::new();
    let mut total_applied_ids: Vec<String> = Vec::new();
    let mut total_conflict_count = 0usize;
    let mut last_commit_feedback = String::from("尚未执行本地候选核验。");
    let mut verify_report_to_send: Option<CandidateCommitReport> = None;
    let mut total_candidates_seen = 0usize;

    for round in 1..=AGENT_MAX_ROUNDS {
        if is_cancelled(&cancel_handle) {
            on_progress(make_event(
                "cancelled",
                round,
                AI_STREAM_CANCELLED_ERR.to_string(),
                None,
                all_citations.clone(),
                &tool_trace,
            ));
            return Err(AI_STREAM_CANCELLED_ERR.to_string());
        }

        if round == AGENT_TOOL_ROUNDS + 1 {
            messages.push(AiChatTurn {
                role: "user".to_string(),
                content: format!(
                    "【第 {} 轮：本地核验轮】查证阶段已结束，禁止再调用任何工具。请回顾全部已获得的证据，输出单个 JSON 对象：{{\"thought\":\"核验说明\",\"action\":\"verify\",\"answer\":\"完整回答草稿（Markdown，包含明确章节引用，如第12章）\",\"candidate_updates\":[...]}}。注意 quote 必须原样摘自工具返回原文，chapterIndex <= {}。",
                    round,
                    max_chapter_index
                ),
            });
        } else if round == AGENT_MAX_ROUNDS {
            let feedback = verify_report_to_send
                .take()
                .map(|r| r.feedback_text(total_candidates_seen))
                .unwrap_or_else(|| {
                    let report = verify_and_apply_candidates(
                        storage,
                        book_id,
                        max_chapter_index,
                        &pending_candidates,
                        &mut processed_candidate_keys,
                    );
                    for id in &report.applied_ids {
                        if !total_applied_ids.contains(id) {
                            total_applied_ids.push(id.clone());
                        }
                    }
                    total_conflict_count += report.conflict_count;
                    let text = report.feedback_text(total_candidates_seen);
                    last_commit_feedback = text.clone();
                    if last_commit_feedback.is_empty() {
                        "本地核验完成。".to_string()
                    } else {
                        text
                    }
                });
            messages.push(AiChatTurn {
                role: "user".to_string(),
                content: format!(
                    "{}\n【第 {} 轮：最终回答轮（最后一轮）】禁止再输出任何工具调用。请基于全部证据与上述本地核验结果，输出最终 JSON：{{\"thought\":\"...\",\"action\":\"final\",\"answer\":\"最终 Markdown 回答（包含明确章节引用，如第12章）\"}}。",
                    feedback, round
                ),
            });
        }

        on_progress(make_event(
            "thinking",
            round,
            match round {
                r if r <= AGENT_TOOL_ROUNDS => format!("第 {r}/{AGENT_MAX_ROUNDS} 轮：推理与工具查证"),
                r if r == AGENT_TOOL_ROUNDS + 1 => "第 9/10 轮：证据核验".to_string(),
                _ => "第 10/10 轮：生成最终回答".to_string(),
            },
            None,
            Vec::new(),
            &tool_trace,
        ));

        let runner_result = model_runner(messages.clone(), round, 4096, 300).await;
        rounds_called = round;

        let raw_output = match runner_result {
            Ok((text, u)) => {
                usage = u;
                text
            }
            Err(err) => {
                if err == AI_STREAM_CANCELLED_ERR || is_cancelled(&cancel_handle) {
                    on_progress(make_event(
                        "cancelled",
                        round,
                        AI_STREAM_CANCELLED_ERR.to_string(),
                        None,
                        all_citations.clone(),
                        &tool_trace,
                    ));
                    return Err(AI_STREAM_CANCELLED_ERR.to_string());
                }
                usage = storage.load_ai_usage();
                if round >= AGENT_TOOL_ROUNDS + 1 {
                    if let Some(draft) = verify_draft.clone().filter(|s| !s.trim().is_empty()) {
                        final_answer = Some(draft);
                        break;
                    }
                }
                return Err(err);
            }
        };

        if is_cancelled(&cancel_handle) {
            on_progress(make_event(
                "cancelled",
                round,
                AI_STREAM_CANCELLED_ERR.to_string(),
                None,
                all_citations.clone(),
                &tool_trace,
            ));
            return Err(AI_STREAM_CANCELLED_ERR.to_string());
        }

        let cleaned_text = strip_think_tags(&raw_output);
        match parse_agent_action(&raw_output) {
            ParsedAgentAction::Final { answer, candidates } => {
                total_candidates_seen += candidates.len();
                pending_candidates.extend(candidates);
                if !answer.trim().is_empty() {
                    final_answer = Some(answer);
                    break;
                }
                consecutive_parse_failures += 1;
            }
            ParsedAgentAction::Verify { answer, candidates } => {
                consecutive_parse_failures = 0;
                total_candidates_seen += candidates.len();
                pending_candidates.extend(candidates);
                let report = verify_and_apply_candidates(
                    storage,
                    book_id,
                    max_chapter_index,
                    &pending_candidates,
                    &mut processed_candidate_keys,
                );
                for id in &report.applied_ids {
                    if !total_applied_ids.contains(id) {
                        total_applied_ids.push(id.clone());
                    }
                }
                total_conflict_count += report.conflict_count;
                last_commit_feedback = report.feedback_text(total_candidates_seen);
                if !answer.trim().is_empty() {
                    verify_draft = Some(answer.clone());
                    last_fallback_text = answer.clone();
                }
                messages.push(AiChatTurn {
                    role: "assistant".to_string(),
                    content: truncate_chars(&cleaned_text, 6000),
                });

                if round >= AGENT_TOOL_ROUNDS + 1 && round < AGENT_MAX_ROUNDS {
                    verify_report_to_send = Some(report);
                    continue;
                } else {
                    final_answer = verify_draft.clone();
                    break;
                }
            }
            ParsedAgentAction::Tool { tool, args } => {
                consecutive_parse_failures = 0;
                messages.push(AiChatTurn {
                    role: "assistant".to_string(),
                    content: truncate_chars(&cleaned_text, 4000),
                });
                let observation = run_single_tool_step(
                    storage,
                    book_id,
                    max_chapter_index,
                    round,
                    &tool,
                    &args,
                    &cancel_handle,
                    &mut all_citations,
                    &mut chapter_indices,
                    &mut tool_trace,
                    &make_event,
                    &mut on_progress,
                );
                let observation = match observation {
                    Ok(text) => text,
                    Err(err) => return Err(err),
                };
                last_fallback_text = observation.clone();
                let observation = append_round_guidance(observation, round);
                messages.push(AiChatTurn {
                    role: "user".to_string(),
                    content: observation,
                });
                if round >= AGENT_MAX_ROUNDS {
                    break;
                }
            }
            ParsedAgentAction::ToolBatch { calls } => {
                consecutive_parse_failures = 0;
                messages.push(AiChatTurn {
                    role: "assistant".to_string(),
                    content: truncate_chars(&cleaned_text, 4000),
                });
                let mut result_blocks = Vec::new();
                for (tool, args) in calls.into_iter().take(6) {
                    if is_cancelled(&cancel_handle) {
                        on_progress(make_event(
                            "cancelled",
                            round,
                            AI_STREAM_CANCELLED_ERR.to_string(),
                            None,
                            all_citations.clone(),
                            &tool_trace,
                        ));
                        return Err(AI_STREAM_CANCELLED_ERR.to_string());
                    }
                    let text = run_single_tool_step(
                        storage,
                        book_id,
                        max_chapter_index,
                        round,
                        &tool,
                        &args,
                        &cancel_handle,
                        &mut all_citations,
                        &mut chapter_indices,
                        &mut tool_trace,
                        &make_event,
                        &mut on_progress,
                    )?;
                    result_blocks.push(text);
                }
                last_fallback_text = result_blocks.join("\n\n");
                let observation = append_round_guidance(last_fallback_text.clone(), round);
                messages.push(AiChatTurn {
                    role: "user".to_string(),
                    content: observation,
                });
                if round >= AGENT_MAX_ROUNDS {
                    break;
                }
            }
            ParsedAgentAction::PureText { text } => {
                if !text.trim().is_empty() {
                    final_answer = Some(text);
                    break;
                }
                consecutive_parse_failures += 1;
            }
            ParsedAgentAction::Invalid { reason } => {
                consecutive_parse_failures += 1;
                if consecutive_parse_failures >= 2 || round >= AGENT_MAX_ROUNDS {
                    if let Some(draft) = verify_draft.clone().filter(|s| !s.trim().is_empty()) {
                        final_answer = Some(draft);
                    } else if !cleaned_text.trim().is_empty() {
                        final_answer = Some(cleaned_text.clone());
                    }
                    break;
                }
                messages.push(AiChatTurn {
                    role: "assistant".to_string(),
                    content: truncate_chars(&cleaned_text, 3000),
                });
                messages.push(AiChatTurn {
                    role: "user".to_string(),
                    content: format!(
                        "[协议纠正提示] 你上一轮的输出未通过 JSON 解析或缺少有效动作（{reason}）。请只输出一个合法 JSON 对象（不要用 Markdown 代码块包裹）：查证用 {{\"thought\":\"...\",\"action\":\"tool\",\"tool\":\"工具名\",\"args\":{{...}}}} 或 action=\"tool_batch\"；给出结论用 {{\"thought\":\"...\",\"action\":\"final\",\"answer\":\"Markdown 最终回答\"}}。这是最后一次格式纠正机会。"
                    ),
                });
            }
        }
    }

    if final_answer.as_deref().map(str::trim).unwrap_or("").is_empty() {
        if let Some(draft) = verify_draft.filter(|s| !s.trim().is_empty()) {
            final_answer = Some(draft);
        } else if !last_fallback_text.trim().is_empty() {
            let parsed_again = strip_think_tags(&last_fallback_text);
            if !parsed_again.trim_start().starts_with('[') {
                final_answer = Some(parsed_again);
            } else {
                final_answer = Some(build_fallback_answer(
                    question,
                    max_chapter_index,
                    &tool_trace,
                    &last_fallback_text,
                ));
            }
        }
    }
    let mut answer = final_answer.unwrap_or_default().trim().to_string();
    if answer.is_empty() {
        answer = build_fallback_answer(question, max_chapter_index, &tool_trace, &last_fallback_text);
    }

    if is_cancelled(&cancel_handle) {
        on_progress(make_event(
            "cancelled",
            rounds_called,
            AI_STREAM_CANCELLED_ERR.to_string(),
            None,
            all_citations.clone(),
            &tool_trace,
        ));
        return Err(AI_STREAM_CANCELLED_ERR.to_string());
    }

    on_progress(make_event(
        "committing",
        rounds_called,
        "正在核验证据并同步知识库".to_string(),
        None,
        all_citations.clone(),
        &tool_trace,
    ));

    let remaining_report = verify_and_apply_candidates(
        storage,
        book_id,
        max_chapter_index,
        &pending_candidates,
        &mut processed_candidate_keys,
    );
    for id in remaining_report.applied_ids {
        if !total_applied_ids.contains(&id) {
            total_applied_ids.push(id);
        }
    }
    total_conflict_count += remaining_report.conflict_count;

    all_citations.retain(|c| c.chapter_index <= max_chapter_index);
    all_citations.truncate(20);
    let used_memory_chapters = chapter_indices
        .iter()
        .filter(|&&idx| idx <= max_chapter_index)
        .count();

    on_progress(make_event(
        "done",
        rounds_called,
        format!(
            "自动记录 {} 条新事实，{} 条进入待核对",
            total_applied_ids.len(),
            total_conflict_count
        ),
        None,
        all_citations.clone(),
        &tool_trace,
    ));

    Ok(AiAskResponse {
        answer,
        citations: all_citations,
        used_memory_chapters,
        usage,
        mode: "deep".to_string(),
        tool_trace,
        rounds: rounds_called,
        applied_change_ids: total_applied_ids,
        conflict_count: total_conflict_count,
    })
}

#[allow(clippy::too_many_arguments)]
fn run_single_tool_step<M, P>(
    storage: &Storage,
    book_id: &str,
    max_chapter_index: usize,
    round: usize,
    tool: &str,
    args: &Value,
    cancel_handle: &Option<StreamCancelHandle>,
    all_citations: &mut Vec<RagCitation>,
    chapter_indices: &mut HashSet<usize>,
    tool_trace: &mut Vec<AgentToolTrace>,
    make_event: &M,
    on_progress: &mut P,
) -> Result<String, String>
where
    M: Fn(&str, usize, String, Option<String>, Vec<RagCitation>, &[AgentToolTrace]) -> AgentProgressEvent,
    P: FnMut(AgentProgressEvent),
{
    if is_cancelled(cancel_handle) {
        on_progress(make_event(
            "cancelled",
            round,
            AI_STREAM_CANCELLED_ERR.to_string(),
            None,
            all_citations.clone(),
            tool_trace,
        ));
        return Err(AI_STREAM_CANCELLED_ERR.to_string());
    }

    let query_desc = describe_tool_query(tool, args);
    on_progress(make_event(
        "tool",
        round,
        format!("正在查询：{query_desc}"),
        Some(tool.to_string()),
        Vec::new(),
        tool_trace,
    ));

    let started = Instant::now();
    let outcome = execute_agent_tool(storage, book_id, max_chapter_index, tool, args);
    let duration_ms = started.elapsed().as_millis() as u64;

    match outcome {
        Ok((text, cites, chs)) => {
            let chs_clean = unique_sorted_chapters(chs, max_chapter_index);
            absorb_tool_output(all_citations, chapter_indices, cites, chs_clean.clone(), max_chapter_index);
            tool_trace.push(AgentToolTrace {
                round,
                tool: tool.to_string(),
                query: query_desc.clone(),
                summary: clean_summary(&text, 120),
                chapter_indices: chs_clean,
                duration_ms,
            });
            Ok(format!("[工具结果 {tool}] (查询: {query_desc})\n{text}"))
        }
        Err(err) => {
            tool_trace.push(AgentToolTrace {
                round,
                tool: tool.to_string(),
                query: query_desc.clone(),
                summary: clean_summary(&err, 120),
                chapter_indices: Vec::new(),
                duration_ms,
            });
            Ok(format!("[工具结果 {tool}] (查询: {query_desc})\n查询失败：{err}"))
        }
    }
}

fn append_round_guidance(mut observation: String, round: usize) -> String {
    if round >= AGENT_MAX_ROUNDS {
        observation.push_str("\n\n已达最大轮次（第 10 轮）。");
    } else if round >= AGENT_TOOL_ROUNDS {
        observation.push_str("\n\n提示：查证轮次已结束，下一轮请直接基于证据输出完整回答草稿（第 9 轮 action=verify，第 10 轮 action=final），不要继续调用工具。");
    } else {
        observation.push_str("\n\n请继续输出下一步 JSON 动作；若证据已足，输出 action=\"final\" 与完整 answer。");
    }
    observation
}

fn absorb_tool_output(
    all_citations: &mut Vec<RagCitation>,
    chapter_indices: &mut HashSet<usize>,
    citations: Vec<RagCitation>,
    chapters: Vec<usize>,
    max_chapter_index: usize,
) {
    for c in citations {
        if c.chapter_index <= max_chapter_index
            && !all_citations
                .iter()
                .any(|existing| existing.chapter_index == c.chapter_index && existing.snippet == c.snippet)
        {
            all_citations.push(c);
        }
    }
    for idx in chapters {
        if idx <= max_chapter_index {
            chapter_indices.insert(idx);
        }
    }
}

fn is_cancelled(handle: &Option<StreamCancelHandle>) -> bool {
    handle.as_ref().is_some_and(|h| h.is_cancelled())
}

fn clean_summary(text: &str, max_chars: usize) -> String {
    let compact = text.split_whitespace().collect::<Vec<_>>().join(" ");
    truncate_chars(&compact, max_chars)
}

fn unique_sorted_chapters(chapters: Vec<usize>, max_chapter_index: usize) -> Vec<usize> {
    let mut set: Vec<usize> = chapters
        .into_iter()
        .filter(|&idx| idx <= max_chapter_index)
        .collect();
    set.sort_unstable();
    set.dedup();
    set
}

fn build_fallback_answer(
    question: &str,
    max_chapter_index: usize,
    tool_trace: &[AgentToolTrace],
    last_text: &str,
) -> String {
    let cleaned = strip_think_tags(last_text);
    if !cleaned.trim().is_empty()
        && !cleaned.trim_start().starts_with('{')
        && !cleaned.trim_start().starts_with("[工具结果")
        && !cleaned.contains("\"action\"")
    {
        return cleaned.trim().to_string();
    }
    if let Some(last_ok) = tool_trace
        .iter()
        .rev()
        .find(|t| !t.summary.is_empty() && !t.summary.starts_with("未知工具") && !t.summary.starts_with("防剧透限制"))
    {
        return format!(
            "针对问题「{}」，在截至第{}章的阅读范围内已完成本地查证（共执行 {} 次工具查询）。\n\n最近一轮「{}」查证要点：{}\n\n（说明：模型在限定轮次内未按协议输出完整总结，以上依据已获取的本地工具查证结果汇总。）",
            truncate_chars(question, 80),
            max_chapter_index + 1,
            tool_trace.len(),
            last_ok.tool,
            last_ok.summary
        );
    }
    format!(
        "关于「{}」：截至当前阅读进度（第{}章），已执行本地上下文与原文查询，暂未获得足够的直接证据形成确定结论，建议继续阅读后换个角度追问。",
        truncate_chars(question, 80),
        max_chapter_index + 1
    )
}

fn build_agent_system_prompt(max_chapter_index: usize) -> String {
    format!(
        "你是小说深度阅读分析专家，擅长通过多轮原文查证、人物档案、时间线、关系网、事件与伏笔交叉验证，给出严谨、有章节出处的深度阅读分析。\n\n\
【防剧透铁律】\n\
1. 读者当前只读到第 {reader_chapter} 章（max_chapter_index = {max_chapter_index}，chapterIndex 从 0 开始，第 1 章对应 0）。\n\
2. 严禁透露、暗示或推测第 {reader_chapter} 章之后的任何剧情、人物结局、隐藏身份或反转；严禁调用工具试图读取或搜索第 {reader_chapter} 章之后的内容。\n\
3. 所有结论必须基于工具返回的前文证据或本地知识库；证据不足时明确说明“截至第 {reader_chapter} 章尚未明确交代”，绝不编造。\n\n\
【输出协议（严格遵守）】\n\
每轮只输出一个合法的 JSON 对象，禁止包裹 Markdown 代码块（```），禁止在 JSON 外输出任何多余文字。\n\
- 第 1~{tool_rounds} 轮（查证阶段）支持两种形式：\n\
  1) 单工具：{{\"thought\":\"推理简述\",\"action\":\"tool\",\"tool\":\"search_book\",\"args\":{{\"query\":\"王长老 魔宗\"}}}}\n\
  2) 多工具并行（推荐每轮 2~3 个互补查询）：{{\"thought\":\"推理简述\",\"action\":\"tool_batch\",\"calls\":[{{\"tool\":\"get_character\",\"args\":{{\"name\":\"王长老\"}}}},{{\"tool\":\"search_book\",\"args\":{{\"query\":\"王长老 魔宗\"}}}}]}}\n\
- 证据充分可提前结束（第 1~{tool_rounds} 轮均可）：\n\
  {{\"thought\":\"证据已足\",\"action\":\"final\",\"answer\":\"Markdown 最终回答（包含明确章节引用，如第12章）\",\"candidate_updates\":[{{\"kind\":\"character_update\",\"characterName\":\"王长老\",\"targetName\":\"\",\"title\":\"\",\"detail\":\"确认其为魔宗内应\",\"status\":\"已确认卧底身份\",\"relationType\":\"\",\"polarity\":\"\",\"chapterIndex\":99,\"quote\":\"原文真实句子\"}}]}}\n\
- 第 9 轮（核验轮）：输出 {{\"thought\":\"...\",\"action\":\"verify\",\"answer\":\"完整回答草稿\",\"candidate_updates\":[...]}}。\n\
- 第 10 轮（最终轮）：输出 {{\"action\":\"final\",\"answer\":\"最终 Markdown 回答\"}}。\n\n\
【工具列表】\n\
{tools}\n\n\
【最终回答格式要求】\n\
- 使用清晰的 Markdown 结构（小标题、分点论证），直接回应读者问题，分析人物动机、行为逻辑、线索伏笔与因果链。\n\
- 关键论断必须标注明确的人类可读章节引用，格式如（第12章）或【第12章】，章节号不得超过第 {reader_chapter} 章。\n\n\
【candidate_updates 填写铁律】\n\
- 用于把本次新查证确认的重要事实沉淀到知识库（kind 可选 character_update / relationship / clue / event）。\n\
- quote 必须是从工具返回的原文中原样复制的短句（逐字一致，不要改写、不要概括、不要加省略号），且确实出现在 chapterIndex 对应的章节里。\n\
- chapterIndex 是 0 开始的章节索引（第 N 章填 N-1），必须 <= {max_chapter_index}。\n\
- 不确定、推测性或没有原文原句支撑的内容一律不要写入 candidate_updates；没有新增事实时传空数组 []。",
        reader_chapter = max_chapter_index + 1,
        max_chapter_index = max_chapter_index,
        tool_rounds = AGENT_TOOL_ROUNDS,
        tools = TOOL_NAMES_DESC,
    )
}

fn parse_candidate_list(value: Option<&Value>) -> Vec<AgentCandidateFact> {
    let Some(arr) = value.and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|item| {
            let obj = item.as_object()?;
            let get_str = |keys: &[&str]| -> String {
                keys.iter()
                    .find_map(|k| obj.get(*k).and_then(|v| v.as_str()))
                    .unwrap_or("")
                    .trim()
                    .to_string()
            };
            let kind_raw = get_str(&["kind"]);
            let kind = match kind_raw.as_str() {
                "" => "character_update".to_string(),
                "character" | "character_status" => "character_update".to_string(),
                "relation" => "relationship".to_string(),
                other => other.to_string(),
            };
            let cand = AgentCandidateFact {
                kind,
                character_name: get_str(&["characterName", "character_name"]),
                target_name: get_str(&["targetName", "target_name"]),
                title: get_str(&["title"]),
                detail: get_str(&["detail"]),
                status: get_str(&["status"]),
                relation_type: get_str(&["relationType", "relation_type"]),
                polarity: get_str(&["polarity"]),
                chapter_index: arg_usize(item, &["chapterIndex", "chapter_index"]).unwrap_or(0),
                quote: get_str(&["quote"]),
            };
            if cand.detail.is_empty() && cand.quote.is_empty() && cand.status.is_empty() {
                None
            } else {
                Some(cand)
            }
        })
        .collect()
}

fn parse_agent_action(raw: &str) -> ParsedAgentAction {
    let cleaned = strip_think_tags(raw);
    let json_block = extract_json_block(raw);
    let parsed = serde_json::from_str::<Value>(&json_block);

    if let Ok(Value::Object(obj)) = parsed {
        let get_map_str = |keys: &[&str]| -> String {
            keys.iter()
                .find_map(|k| obj.get(*k).and_then(|v| v.as_str()))
                .unwrap_or("")
                .trim()
                .to_string()
        };
        let action = get_map_str(&["action"]).to_ascii_lowercase();
        let answer = get_map_str(&["answer"]);
        let candidates = parse_candidate_list(obj.get("candidate_updates").or_else(|| obj.get("candidateUpdates")));

        if action == "tool" || (action.is_empty() && obj.get("tool").and_then(|v| v.as_str()).is_some()) {
            let tool = get_map_str(&["tool"]);
            if tool.is_empty() {
                return ParsedAgentAction::Invalid {
                    reason: "action 为 tool 但缺少 tool 字段".to_string(),
                };
            }
            let args = obj
                .get("args")
                .or_else(|| obj.get("arguments"))
                .filter(|v| v.is_object())
                .cloned()
                .unwrap_or_else(|| Value::Object(obj.clone()));
            return ParsedAgentAction::Tool { tool, args };
        }

        if action == "tool_batch" {
            let calls_val = obj.get("calls").or_else(|| obj.get("tools"));
            let mut calls = Vec::new();
            if let Some(arr) = calls_val.and_then(|v| v.as_array()) {
                for item in arr {
                    let Some(call_obj) = item.as_object() else { continue };
                    let tool = call_obj
                        .get("tool")
                        .or_else(|| call_obj.get("name"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if tool.is_empty() {
                        continue;
                    }
                    let args = call_obj
                        .get("args")
                        .or_else(|| call_obj.get("arguments"))
                        .filter(|v| v.is_object())
                        .cloned()
                        .unwrap_or_else(|| item.clone());
                    calls.push((tool, args));
                }
            }
            if !calls.is_empty() {
                return ParsedAgentAction::ToolBatch { calls };
            }
            if !answer.is_empty() {
                return ParsedAgentAction::Final { answer, candidates };
            }
            return ParsedAgentAction::Invalid {
                reason: "action 为 tool_batch 但 calls 为空或格式不正确".to_string(),
            };
        }

        if action == "verify" && !answer.is_empty() {
            return ParsedAgentAction::Verify { answer, candidates };
        }

        if !answer.is_empty() && (action.is_empty() || action == "final" || action == "verify" || action == "answer") {
            return ParsedAgentAction::Final { answer, candidates };
        }

        return ParsedAgentAction::Invalid {
            reason: if action.is_empty() {
                "JSON 缺少有效 action 与非空 answer".to_string()
            } else {
                format!("未支持或字段不完整的 action: {action}")
            },
        };
    }

    let trimmed = cleaned.trim();
    let looks_like_protocol = trimmed.starts_with('{')
        || trimmed.starts_with('[')
        || trimmed.starts_with("```")
        || trimmed.contains("\"action\"")
        || trimmed.contains("\"tool\"");
    if !trimmed.is_empty() && !looks_like_protocol {
        return ParsedAgentAction::PureText {
            text: trimmed.to_string(),
        };
    }

    ParsedAgentAction::Invalid {
        reason: "返回内容不是合法的 JSON 对象".to_string(),
    }
}

fn build_focus_label(storage: &Storage, req: &AiAskRequest, max_chapter_index: usize) -> Option<String> {
    let kb = knowledge::project_for_chapter(&knowledge::load_knowledge(storage, &req.book_id), max_chapter_index);
    if let Some(cid) = req.focus_character_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(ch) = kb.characters.iter().find(|c| c.id == cid && c.first_chapter <= max_chapter_index) {
            return Some(format!("{}（人物ID: {}）", ch.name, ch.id));
        }
        return Some(format!("人物ID {cid}"));
    }
    if let Some(eid) = req.focus_event_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(ev) = kb.events.iter().find(|e| e.id == eid && e.first_chapter <= max_chapter_index) {
            return Some(format!("事件「{}」（事件ID: {}）", ev.title, ev.id));
        }
        return Some(format!("事件ID {eid}"));
    }
    if let Some(clid) = req.focus_clue_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(cl) = kb.clues.iter().find(|c| c.id == clid && c.first_chapter <= max_chapter_index) {
            return Some(format!("伏笔「{}」", cl.title));
        }
        return Some(format!("伏笔ID {clid}"));
    }
    None
}

fn describe_tool_query(tool: &str, args: &Value) -> String {
    match tool {
        "search_book" => arg_str(args, &["query"]).unwrap_or("关键词检索").to_string(),
        "read_chapter" => match arg_usize(args, &["chapterIndex", "chapter_index"]) {
            Some(idx) => format!("第{}章正文", idx + 1),
            None => "章节正文".to_string(),
        },
        "get_chapter_summary" => {
            if let Some(idx) = arg_usize(args, &["chapterIndex", "chapter_index"]) {
                format!("第{}章摘要", idx + 1)
            } else if let Some(start) = arg_usize(args, &["startChapter", "start_chapter"]) {
                let end = arg_usize(args, &["endChapter", "end_chapter"]).unwrap_or(start);
                format!("第{}~{}章摘要", start + 1, end + 1)
            } else {
                "章节摘要".to_string()
            }
        }
        "get_recent_story" => {
            let count = arg_usize(args, &["count"]).unwrap_or(5).clamp(1, 15);
            format!("最近 {count} 章剧情")
        }
        "get_character" | "get_character_timeline" => {
            let id = arg_str(args, &["name", "characterId", "character_name", "character_id"]).unwrap_or("");
            if id.is_empty() { tool.to_string() } else { id.to_string() }
        }
        "get_relationships" => arg_str(args, &["name", "characterId", "character_name", "character_id"])
            .map(str::to_string)
            .unwrap_or_else(|| "核心关系网".to_string()),
        "get_events" => {
            let name = arg_str(args, &["characterName", "character_name", "characterId", "character_id"]).unwrap_or("");
            let query = arg_str(args, &["query"]).unwrap_or("");
            if !name.is_empty() && !query.is_empty() {
                format!("{name} / {query}")
            } else if !name.is_empty() {
                name.to_string()
            } else if !query.is_empty() {
                query.to_string()
            } else {
                "近期事件".to_string()
            }
        }
        "get_event_detail" => arg_str(args, &["title", "eventId", "event_id"])
            .map(str::to_string)
            .unwrap_or_else(|| "事件详情".to_string()),
        "get_faction" => arg_str(args, &["name"])
            .map(str::to_string)
            .unwrap_or_else(|| "主要势力".to_string()),
        "get_clues" => arg_str(args, &["status"])
            .map(str::to_string)
            .unwrap_or_else(|| "伏笔列表".to_string()),
        _ => truncate_chars(&args.to_string(), 60),
    }
}

fn arg_str<'a>(args: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter()
        .find_map(|k| args.get(*k).and_then(|v| v.as_str()))
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn arg_usize(args: &Value, keys: &[&str]) -> Option<usize> {
    for key in keys {
        if let Some(v) = args.get(*key) {
            if let Some(n) = v.as_u64() {
                return Some(n as usize);
            }
            if let Some(s) = v.as_str() {
                if let Ok(n) = s.trim().parse::<usize>() {
                    return Some(n);
                }
            }
        }
    }
    None
}

fn known_characters_at(kb: &KnowledgeBase, max_chapter_index: usize) -> Vec<CharacterProfile> {
    kb.characters
        .iter()
        .filter(|c| c.first_chapter <= max_chapter_index)
        .cloned()
        .collect()
}

fn find_character_in_list(characters: &[CharacterProfile], identifier: &str) -> Option<CharacterProfile> {
    let trimmed = identifier.trim();
    if trimmed.is_empty() {
        return None;
    }
    characters
        .iter()
        .find(|c| c.id == trimmed)
        .or_else(|| characters.iter().find(|c| c.name.trim() == trimmed))
        .or_else(|| characters.iter().find(|c| c.aliases.iter().any(|a| a.trim() == trimmed)))
        .or_else(|| {
            let lower = trimmed.to_lowercase();
            characters.iter().find(|c| {
                c.name.trim().to_lowercase() == lower
                    || c.aliases.iter().any(|a| a.trim().to_lowercase() == lower)
            })
        })
        .cloned()
}

fn known_character_names_hint(characters: &[CharacterProfile]) -> String {
    let mut sorted: Vec<&CharacterProfile> = characters.iter().collect();
    sorted.sort_by(|a, b| {
        tier_rank(&b.tier)
            .cmp(&tier_rank(&a.tier))
            .then_with(|| b.last_chapter.cmp(&a.last_chapter))
            .then_with(|| a.name.cmp(&b.name))
    });
    let names: Vec<&str> = sorted.into_iter().take(20).map(|c| c.name.as_str()).collect();
    if names.is_empty() {
        "未找到匹配的人物，且当前进度下知识库暂无已知人物。可先用 search_book 检索该名字确认前文是否出现过。".to_string()
    } else {
        format!(
            "未找到匹配的人物，请换用准确姓名或别名（也可先用 search_book 查原文称呼）。截至当前进度已知人物（最多20个）：{}",
            names.join("、")
        )
    }
}

fn tier_rank(tier: &str) -> u8 {
    match tier.trim().to_ascii_uppercase().as_str() {
        "S" => 4,
        "A" => 3,
        "B" => 2,
        _ => 1,
    }
}

fn evidence_to_citations(evidence: &[AiEvidence], max_chapter_index: usize, limit: usize) -> Vec<RagCitation> {
    let mut out: Vec<RagCitation> = Vec::new();
    for ev in evidence {
        if ev.chapter_index > max_chapter_index || out.len() >= limit {
            continue;
        }
        let snippet = if !ev.quote.trim().is_empty() {
            truncate_chars(&ev.quote, 300)
        } else {
            truncate_chars(&ev.snippet, 300)
        };
        if snippet.is_empty() || out.iter().any(|c| c.chapter_index == ev.chapter_index && c.snippet == snippet) {
            continue;
        }
        out.push(RagCitation {
            chapter_index: ev.chapter_index,
            chapter_title: ev.chapter_title.clone(),
            snippet,
            score: 0.85,
        });
    }
    out
}

fn chapter_range_label(first: usize, last: usize) -> String {
    let start = first + 1;
    let end = last + 1;
    if start >= end {
        format!("第{start}章")
    } else {
        format!("第{start}~{end}章")
    }
}

/// 纯函数工具执行入口：强制只读，所有返回内容严格限制在 `chapter_index <= max_chapter_index`。
pub fn execute_agent_tool(
    storage: &Storage,
    book_id: &str,
    max_chapter_index: usize,
    tool: &str,
    arguments: &Value,
) -> Result<(String, Vec<RagCitation>, Vec<usize>), String> {
    let empty_args = json!({});
    let args = if arguments.is_object() { arguments } else { &empty_args };
    let result = match tool {
        "search_book" => tool_search_book(storage, book_id, max_chapter_index, args),
        "read_chapter" => tool_read_chapter(storage, book_id, max_chapter_index, args),
        "get_chapter_summary" => tool_get_chapter_summary(storage, book_id, max_chapter_index, args),
        "get_recent_story" => tool_get_recent_story(storage, book_id, max_chapter_index, args),
        "get_character" => tool_get_character(storage, book_id, max_chapter_index, args),
        "get_character_timeline" => tool_get_character_timeline(storage, book_id, max_chapter_index, args),
        "get_relationships" => tool_get_relationships(storage, book_id, max_chapter_index, args),
        "get_events" => tool_get_events(storage, book_id, max_chapter_index, args),
        "get_event_detail" => tool_get_event_detail(storage, book_id, max_chapter_index, args),
        "get_faction" => tool_get_faction(storage, book_id, max_chapter_index, args),
        "get_clues" => tool_get_clues(storage, book_id, max_chapter_index, args),
        _ => return Err(format!("未知工具: {}", tool)),
    };

    result.map(|(text, mut citations, chapters)| {
        citations.retain(|c| c.chapter_index <= max_chapter_index);
        (text, citations, unique_sorted_chapters(chapters, max_chapter_index))
    })
}

fn tool_search_book(
    storage: &Storage,
    book_id: &str,
    max_chapter_index: usize,
    args: &Value,
) -> Result<(String, Vec<RagCitation>, Vec<usize>), String> {
    let query = arg_str(args, &["query"]).ok_or_else(|| "search_book 需要非空参数 query".to_string())?;
    let top_k = arg_usize(args, &["topK", "top_k"]).unwrap_or(6).clamp(1, 12);
    let is_demo = book_id == "demo-guide";
    let mut citations = search_book_bm25(storage, book_id, is_demo, max_chapter_index, query, top_k);
    citations.retain(|c| c.chapter_index <= max_chapter_index);
    if citations.is_empty() {
        return Ok((
            format!("在截至第{}章的已缓存正文中未检索到与「{query}」匹配的片段。可换用人物名、功法名、地名等更短关键词重试。", max_chapter_index + 1),
            Vec::new(),
            Vec::new(),
        ));
    }
    let chapters: Vec<usize> = citations.iter().map(|c| c.chapter_index).collect();
    let text = citations
        .iter()
        .map(|c| format!("[引用 第{}章 {}] {}", c.chapter_index + 1, c.chapter_title.trim(), c.snippet.trim()))
        .collect::<Vec<_>>()
        .join("\n\n");
    Ok((text, citations, chapters))
}

fn tool_read_chapter(
    storage: &Storage,
    book_id: &str,
    max_chapter_index: usize,
    args: &Value,
) -> Result<(String, Vec<RagCitation>, Vec<usize>), String> {
    let chapter_index = arg_usize(args, &["chapterIndex", "chapter_index"])
        .ok_or_else(|| "read_chapter 缺少必填参数 chapterIndex（0 开始，第 N 章填 N-1）".to_string())?;
    if chapter_index > max_chapter_index {
        return Err(format!(
            "防剧透限制：第{}章超出当前阅读进度，禁止读取",
            chapter_index + 1
        ));
    }
    let start_paragraph = arg_usize(args, &["startParagraph", "start_paragraph"]).unwrap_or(0);
    let max_chars = arg_usize(args, &["maxChars", "max_chars"])
        .unwrap_or(3500)
        .clamp(500, 8000);
    let is_demo = book_id == "demo-guide";
    let chapter = load_local_chapter(storage, book_id, is_demo, chapter_index).ok_or_else(|| {
        format!("未找到第{}章的本地缓存正文（该章可能尚未缓存到本地）", chapter_index + 1)
    })?;

    let mut body = String::new();
    let mut used_chars = 0usize;
    let mut truncated = false;
    let total_paras = chapter.paragraphs.len();
    for para in chapter.paragraphs.iter().skip(start_paragraph) {
        let trimmed = para.trim();
        if trimmed.is_empty() {
            continue;
        }
        let line = format!("{}\n", trimmed);
        let len = line.chars().count();
        if used_chars + len > max_chars {
            let remaining = max_chars.saturating_sub(used_chars);
            if remaining > 20 {
                body.push_str(&truncate_chars(&line, remaining));
            }
            truncated = true;
            break;
        }
        body.push_str(&line);
        used_chars += len;
    }
    if start_paragraph >= total_paras {
        body = format!("（本章共 {} 段，startParagraph={} 已超出段落总数）", total_paras, start_paragraph);
    } else if truncated {
        body.push_str("\n…（本段切片已达 maxChars 上限，如需后续内容请调大 startParagraph 继续读取）");
    }

    let header = format!(
        "【第{}章 {}】（chapterIndex={}，本章共 {} 段，从段落 {} 起）\n",
        chapter_index + 1,
        chapter.title,
        chapter_index,
        total_paras,
        start_paragraph
    );
    let full_text = format!("{header}{body}");
    let citation = RagCitation {
        chapter_index,
        chapter_title: chapter.title,
        snippet: truncate_chars(&body, 360),
        score: 1.0,
    };
    Ok((full_text, vec![citation], vec![chapter_index]))
}

fn merged_chapter_summaries(
    storage: &Storage,
    book_id: &str,
    max_chapter_index: usize,
    projected_chapters: &BTreeMap<usize, ChapterMemoryEntry>,
) -> BTreeMap<usize, ChapterMemoryEntry> {
    let mut merged = projected_chapters
        .iter()
        .filter(|(&idx, _)| idx <= max_chapter_index)
        .map(|(&idx, entry)| (idx, entry.clone()))
        .collect::<BTreeMap<_, _>>();
    let memory = storage.load_book_ai_memory(book_id);
    for (idx, entry) in memory.chapters {
        if idx <= max_chapter_index && !merged.contains_key(&idx) {
            merged.insert(idx, entry);
        }
    }
    merged
}

fn tool_get_chapter_summary(
    storage: &Storage,
    book_id: &str,
    max_chapter_index: usize,
    args: &Value,
) -> Result<(String, Vec<RagCitation>, Vec<usize>), String> {
    let mut indices: Vec<usize> = Vec::new();
    if let Some(idx) = arg_usize(args, &["chapterIndex", "chapter_index"]) {
        if idx > max_chapter_index {
            return Err(format!(
                "防剧透限制：第{}章摘要超出当前阅读进度，禁止读取",
                idx + 1
            ));
        }
        indices.push(idx);
    } else {
        let mut start = arg_usize(args, &["startChapter", "start_chapter"])
            .ok_or_else(|| "get_chapter_summary 需要 chapterIndex 或 startChapter/endChapter 参数".to_string())?;
        let mut end = arg_usize(args, &["endChapter", "end_chapter"]).unwrap_or(start);
        if end < start {
            std::mem::swap(&mut start, &mut end);
        }
        if start > max_chapter_index {
            return Err(format!(
                "防剧透限制：第{}章起超出当前阅读进度，禁止读取",
                start + 1
            ));
        }
        let capped_end = end.min(start.saturating_add(19)).min(max_chapter_index);
        for idx in start..=capped_end {
            indices.push(idx);
        }
    }

    let kb = knowledge::project_for_chapter(&knowledge::load_knowledge(storage, book_id), max_chapter_index);
    let summaries = merged_chapter_summaries(storage, book_id, max_chapter_index, &kb.chapters);
    let mut lines = Vec::new();
    let mut citations = Vec::new();
    let mut chapters = Vec::new();

    for idx in indices {
        chapters.push(idx);
        match summaries.get(&idx) {
            Some(entry) => {
                let title = if entry.chapter_title.trim().is_empty() {
                    format!("第{}章", idx + 1)
                } else {
                    entry.chapter_title.clone()
                };
                let mut block = format!("第{}章 {}：{}", idx + 1, title, entry.summary.trim());
                if !entry.key_events.is_empty() {
                    block.push_str(&format!("\n  关键事件：{}", entry.key_events.join("；")));
                }
                if !entry.characters_mentioned.is_empty() {
                    block.push_str(&format!("\n  出场人物：{}", entry.characters_mentioned.join("、")));
                }
                citations.push(RagCitation {
                    chapter_index: idx,
                    chapter_title: title,
                    snippet: truncate_chars(&entry.summary, 300),
                    score: 0.8,
                });
                lines.push(block);
            }
            None => {
                let fallback = load_local_chapter(storage, book_id, book_id == "demo-guide", idx)
                    .map(|ch| {
                        let text = ch.paragraphs.join(" ");
                        format!("第{}章 {}（尚未生成摘要，本地正文开头摘录）：{}", idx + 1, ch.title, truncate_chars(&text, 400))
                    })
                    .unwrap_or_else(|| format!("第{}章：暂无本地摘要，且正文未缓存（可用 read_chapter 确认）", idx + 1));
                lines.push(fallback);
            }
        }
    }

    if lines.is_empty() {
        return Ok(("未查询到有效范围内的章节摘要。".to_string(), Vec::new(), Vec::new()));
    }
    Ok((lines.join("\n\n"), citations, chapters))
}

fn tool_get_recent_story(
    storage: &Storage,
    book_id: &str,
    max_chapter_index: usize,
    args: &Value,
) -> Result<(String, Vec<RagCitation>, Vec<usize>), String> {
    let count = arg_usize(args, &["count"]).unwrap_or(5).clamp(1, 15);
    let start_idx = max_chapter_index.saturating_sub(count.saturating_sub(1));
    let kb = knowledge::project_for_chapter(&knowledge::load_knowledge(storage, book_id), max_chapter_index);
    let summaries = merged_chapter_summaries(storage, book_id, max_chapter_index, &kb.chapters);
    let mut lines = Vec::new();
    let mut citations = Vec::new();
    let mut chapters = Vec::new();

    for idx in start_idx..=max_chapter_index {
        let mut block = String::new();
        let mut snippet_for_citation = String::new();
        if let Some(entry) = summaries.get(&idx) {
            block.push_str(&format!("第{}章 {}：{}", idx + 1, entry.chapter_title, entry.summary.trim()));
            snippet_for_citation = entry.summary.clone();
            if !entry.key_events.is_empty() {
                block.push_str(&format!("\n  关键事件：{}", entry.key_events.join("；")));
            }
            chapters.push(idx);
        } else if let Some(ch) = load_local_chapter(storage, book_id, book_id == "demo-guide", idx) {
            let excerpt = truncate_chars(&ch.paragraphs.join(" "), 320);
            block.push_str(&format!("第{}章 {}（未生成摘要，正文片段摘录）：{}", idx + 1, ch.title, excerpt));
            snippet_for_citation = excerpt;
            chapters.push(idx);
        } else {
            block.push_str(&format!("第{}章：（本地未缓存摘要与正文）", idx + 1));
        }

        let related_events: Vec<&StoryEvent> = kb
            .events
            .iter()
            .filter(|e| {
                e.first_chapter <= max_chapter_index
                    && e.first_chapter <= idx
                    && e.last_chapter.min(max_chapter_index).max(e.first_chapter) >= idx
            })
            .take(5)
            .collect();
        if !related_events.is_empty() {
            let ev_desc: Vec<String> = related_events
                .iter()
                .map(|e| format!("《{}》({})", e.title, e.importance))
                .collect();
            block.push_str(&format!("\n  相关事件：{}", ev_desc.join("、")));
            chapters.push(idx);
            if snippet_for_citation.is_empty() {
                snippet_for_citation = related_events
                    .iter()
                    .map(|e| e.summary.as_str())
                    .collect::<Vec<_>>()
                    .join(" ");
            }
        }
        if !snippet_for_citation.trim().is_empty() {
            citations.push(RagCitation {
                chapter_index: idx,
                chapter_title: summaries
                    .get(&idx)
                    .map(|e| e.chapter_title.clone())
                    .filter(|t| !t.trim().is_empty())
                    .unwrap_or_else(|| format!("第{}章", idx + 1)),
                snippet: truncate_chars(&snippet_for_citation, 260),
                score: 0.75,
            });
        }
        lines.push(block);
    }

    Ok((
        format!("截至第{}章的近期剧情（共回溯 {} 章）：\n{}", max_chapter_index + 1, count, lines.join("\n\n")),
        citations,
        chapters,
    ))
}

fn tool_get_character(
    storage: &Storage,
    book_id: &str,
    max_chapter_index: usize,
    args: &Value,
) -> Result<(String, Vec<RagCitation>, Vec<usize>), String> {
    let name_arg = arg_str(args, &["name"]);
    let id_arg = arg_str(args, &["characterId", "character_id"]);
    if name_arg.is_none() && id_arg.is_none() {
        return Err("get_character 需要 name 或 characterId 参数".to_string());
    }
    let kb = knowledge::project_for_chapter(&knowledge::load_knowledge(storage, book_id), max_chapter_index);
    let characters = known_characters_at(&kb, max_chapter_index);

    let found = if let Some(id) = id_arg {
        find_character_in_list(&characters, id)
    } else if let Some(name) = name_arg {
        find_character_in_list(&characters, name)
    } else {
        None
    };

    let Some(profile) = found else {
        let identifier = id_arg.or(name_arg).unwrap_or("");
        return Ok((
            format!("未找到「{identifier}」。{}", known_character_names_hint(&characters)),
            Vec::new(),
            Vec::new(),
        ));
    };

    let mut appearances: Vec<usize> = profile
        .appearance_chapters
        .iter()
        .copied()
        .filter(|&c| c <= max_chapter_index)
        .collect();
    for &c in &profile.dialogue_chapters {
        if c <= max_chapter_index {
            appearances.push(c);
        }
    }
    appearances.sort_unstable();
    appearances.dedup();
    let appearance_count = appearances.len();
    let last_seen = profile.last_chapter.min(max_chapter_index);

    let mut text = format!(
        "【人物档案】{}\n\
         - 人物ID：{}\n\
         - 别名：{}\n\
         - 当前等级：{}（S=核心/A=重要/B=阶段/C=群演）\n\
         - 身份定位 role：{}\n\
         - 当前状态 status：{}\n\
         - 所属势力 affiliation：{}\n\
         - 修为境界 realm：{}\n\
         - 性格 personality：{}\n\
         - 首次出场：第{}章（chapterIndex={}）\n\
         - 最近出场（截至当前进度）：第{}章（chapterIndex={}）\n\
         - 出场章节数（去重）：{}",
        profile.name,
        profile.id,
        if profile.aliases.is_empty() { "无".to_string() } else { profile.aliases.join("、") },
        if profile.tier.is_empty() { "C" } else { &profile.tier },
        if profile.role.is_empty() { "未知" } else { &profile.role },
        if profile.status.is_empty() { "未知" } else { &profile.status },
        if profile.affiliation.is_empty() { "未知" } else { &profile.affiliation },
        if profile.realm.is_empty() { "未提及" } else { &profile.realm },
        if profile.personality.is_empty() { "未提及".to_string() } else { profile.personality.join("、") },
        profile.first_chapter + 1,
        profile.first_chapter,
        last_seen + 1,
        last_seen,
        appearance_count,
    );
    if !profile.attributes.is_empty() {
        let attrs: Vec<String> = profile.attributes.iter().map(|(k, v)| format!("{k}: {v}")).collect();
        text.push_str(&format!("\n- 重要属性 attributes：\n  {}", attrs.join("\n  ")));
    }

    let mut citations = Vec::new();
    if !profile.id.is_empty() {
        if let Ok(detail) = knowledge::get_character_detail(storage, book_id, &profile.id, max_chapter_index) {
            for item in &detail.timeline {
                if item.chapter_index <= max_chapter_index && citations.len() < 8 {
                    citations.extend(evidence_to_citations(&item.evidence, max_chapter_index, 8 - citations.len()));
                }
            }
        }
    }

    Ok((text, citations, appearances))
}

fn tool_get_character_timeline(
    storage: &Storage,
    book_id: &str,
    max_chapter_index: usize,
    args: &Value,
) -> Result<(String, Vec<RagCitation>, Vec<usize>), String> {
    let identifier = arg_str(args, &["name", "characterId", "character_name", "character_id"])
        .ok_or_else(|| "get_character_timeline 需要 name 或 characterId 参数".to_string())?;
    let limit = arg_usize(args, &["limit"]).unwrap_or(15).clamp(1, 50);
    let kb = knowledge::project_for_chapter(&knowledge::load_knowledge(storage, book_id), max_chapter_index);
    let characters = known_characters_at(&kb, max_chapter_index);
    let Some(profile) = find_character_in_list(&characters, identifier) else {
        return Ok((known_character_names_hint(&characters), Vec::new(), Vec::new()));
    };

    let mut items: Vec<CharacterHistoryItem> = Vec::new();
    if !profile.id.is_empty() {
        if let Ok(detail) = knowledge::get_character_detail(storage, book_id, &profile.id, max_chapter_index) {
            items = detail.timeline;
        }
    }
    let mut filtered: Vec<&CharacterHistoryItem> = items
        .iter()
        .filter(|item| item.chapter_index <= max_chapter_index)
        .collect();
    filtered.sort_by_key(|item| item.chapter_index);

    let mut citations = Vec::new();
    let mut chapters = Vec::new();
    let mut lines = Vec::new();
    for item in filtered.into_iter().take(limit) {
        chapters.push(item.chapter_index);
        lines.push(format!(
            "- 第{}章「{}」[{}]：{}",
            item.chapter_index + 1, item.title, item.kind, item.detail
        ));
        if citations.len() < 10 {
            citations.extend(evidence_to_citations(&item.evidence, max_chapter_index, 10 - citations.len()));
        }
    }

    let text = if lines.is_empty() {
        format!(
            "截至第{}章，知识库中人物「{}」暂无已确认的时间线记录（可尝试 get_events 传 characterName 查询相关事件）。",
            max_chapter_index + 1,
            profile.name
        )
    } else {
        format!(
            "【{} 的经历时间线】（截至第{}章，显示前 {} 条）\n{}",
            profile.name,
            max_chapter_index + 1,
            lines.len(),
            lines.join("\n")
        )
    };
    Ok((text, citations, chapters))
}

fn tool_get_relationships(
    storage: &Storage,
    book_id: &str,
    max_chapter_index: usize,
    args: &Value,
) -> Result<(String, Vec<RagCitation>, Vec<usize>), String> {
    let kb = knowledge::project_for_chapter(&knowledge::load_knowledge(storage, book_id), max_chapter_index);
    let characters = known_characters_at(&kb, max_chapter_index);
    let mut id_to_name: HashMap<String, String> = HashMap::new();
    for c in &characters {
        if !c.id.is_empty() {
            id_to_name.insert(c.id.clone(), c.name.clone());
        }
        id_to_name.entry(c.name.clone()).or_insert_with(|| c.name.clone());
    }

    let filter_identifier = arg_str(args, &["name", "characterId", "character_name", "character_id"]);
    let filter_profile = match filter_identifier {
        Some(id) => match find_character_in_list(&characters, id) {
            Some(p) => Some(p),
            None => return Ok((known_character_names_hint(&characters), Vec::new(), Vec::new())),
        },
        None => None,
    };

    let mut degrees: HashMap<String, usize> = HashMap::new();
    let valid_edges: Vec<&RelationshipRecord> = kb
        .relationships
        .iter()
        .filter(|r| {
            r.first_chapter <= max_chapter_index
                && id_to_name.contains_key(&r.from_character_id)
                && id_to_name.contains_key(&r.to_character_id)
        })
        .collect();
    for edge in &valid_edges {
        *degrees.entry(edge.from_character_id.clone()).or_insert(0) += 1;
        *degrees.entry(edge.to_character_id.clone()).or_insert(0) += 1;
    }

    let mut selected: Vec<&RelationshipRecord> = valid_edges
        .into_iter()
        .filter(|r| {
            if let Some(p) = &filter_profile {
                r.from_character_id == p.id
                    || r.to_character_id == p.id
                    || r.from_character_id == p.name
                    || r.to_character_id == p.name
            } else {
                true
            }
        })
        .collect();

    selected.sort_by(|a, b| {
        let score = |r: &RelationshipRecord| -> usize {
            degrees.get(&r.from_character_id).copied().unwrap_or(0) + degrees.get(&r.to_character_id).copied().unwrap_or(0)
        };
        score(b).cmp(&score(a)).then_with(|| b.last_chapter.cmp(&a.last_chapter))
    });

    let limit = if filter_profile.is_some() { 50 } else { 30 };
    selected.truncate(limit);

    let mut lines = Vec::new();
    let mut chapters = Vec::new();
    let mut citations = Vec::new();
    for r in selected {
        let from_name = id_to_name.get(&r.from_character_id).cloned().unwrap_or_else(|| r.from_character_id.clone());
        let to_name = id_to_name.get(&r.to_character_id).cloned().unwrap_or_else(|| r.to_character_id.clone());
        let last_ch = r.last_chapter.min(max_chapter_index).max(r.first_chapter);
        lines.push(format!(
            "- {} -> {} | 关系类型：{} | 描述：{} | 正负向：{} | 首次确认：第{}章 | 最近确认：第{}章",
            from_name,
            to_name,
            if r.relation_type.is_empty() { "未标注" } else { &r.relation_type },
            if r.description.is_empty() { "无补充描述" } else { &r.description },
            if r.polarity.is_empty() { "中性/未标注" } else { &r.polarity },
            r.first_chapter + 1,
            last_ch + 1
        ));
        chapters.push(r.first_chapter);
        chapters.push(last_ch);
        if citations.len() < 8 {
            citations.extend(evidence_to_citations(&r.evidence, max_chapter_index, 8 - citations.len()));
        }
    }

    let text = if lines.is_empty() {
        "截至当前进度暂无符合条件的关系记录。".to_string()
    } else {
        format!("【人物关系（已防剧透）】共 {} 条：\n{}", lines.len(), lines.join("\n"))
    };
    Ok((text, citations, chapters))
}

fn tool_get_events(
    storage: &Storage,
    book_id: &str,
    max_chapter_index: usize,
    args: &Value,
) -> Result<(String, Vec<RagCitation>, Vec<usize>), String> {
    let character_name = arg_str(args, &["characterName", "character_name"]);
    let character_id_arg = arg_str(args, &["characterId", "character_id"]);
    let query = arg_str(args, &["query"]);
    let limit = arg_usize(args, &["limit"]).unwrap_or(12).clamp(1, 50);

    let kb = knowledge::project_for_chapter(&knowledge::load_knowledge(storage, book_id), max_chapter_index);
    let characters = known_characters_at(&kb, max_chapter_index);

    let resolved_character_id = if let Some(cid) = character_id_arg {
        find_character_in_list(&characters, cid).map(|c| c.id).or_else(|| Some(cid.to_string()))
    } else if let Some(cname) = character_name {
        find_character_in_list(&characters, cname).map(|c| c.id)
    } else {
        None
    };
    let query_fallback;
    let effective_query = if query.is_some() {
        query
    } else if resolved_character_id.is_none() {
        query_fallback = character_name.map(str::to_string);
        query_fallback.as_deref()
    } else {
        None
    };

    let resp = list_events(storage, book_id, max_chapter_index, resolved_character_id.as_deref(), effective_query);
    let mut events = resp.events;
    if events.is_empty() && (character_name.is_some() || character_id_arg.is_some() || query.is_some()) {
        let broad = list_events(storage, book_id, max_chapter_index, None, query.or(character_name));
        events = broad.events;
    }

    events.retain(|e| e.first_chapter <= max_chapter_index);
    events.truncate(limit);

    let mut lines = Vec::new();
    let mut citations = Vec::new();
    let mut chapters = Vec::new();
    for ev in &events {
        let last_eff = ev.last_chapter.min(max_chapter_index).max(ev.first_chapter);
        let participants = ev
            .participants
            .iter()
            .map(|p| {
                if p.role_in_event.is_empty() {
                    p.character_name.clone()
                } else {
                    format!("{}({})", p.character_name, p.role_in_event)
                }
            })
            .collect::<Vec<_>>()
            .join("、");
        lines.push(format!(
            "- 《{}》（ID: {}）| 章节范围：{} | 重要性：{} | 状态：{} | 参与者：{}\n  摘要：{}",
            ev.title,
            ev.id,
            chapter_range_label(ev.first_chapter, last_eff),
            if ev.importance.is_empty() { "未标注" } else { &ev.importance },
            if ev.status.is_empty() { "未标注" } else { &ev.status },
            if participants.is_empty() { "未标注" } else { &participants },
            ev.summary
        ));
        chapters.push(ev.first_chapter);
        if citations.len() < 8 {
            citations.extend(evidence_to_citations(&ev.evidence, max_chapter_index, 8 - citations.len()));
        }
    }

    let text = if lines.is_empty() {
        format!("截至第{}章未找到符合条件的已确认事件。", max_chapter_index + 1)
    } else {
        format!("【事件列表】（截至第{}章，共 {} 条）\n{}", max_chapter_index + 1, lines.len(), lines.join("\n"))
    };
    Ok((text, citations, chapters))
}

fn tool_get_event_detail(
    storage: &Storage,
    book_id: &str,
    max_chapter_index: usize,
    args: &Value,
) -> Result<(String, Vec<RagCitation>, Vec<usize>), String> {
    let event_id = arg_str(args, &["eventId", "event_id"]);
    let title = arg_str(args, &["title"]);
    if event_id.is_none() && title.is_none() {
        return Err("get_event_detail 需要 eventId 或 title 参数".to_string());
    }

    let kb = knowledge::project_for_chapter(&knowledge::load_knowledge(storage, book_id), max_chapter_index);
    let mut pool: Vec<StoryEvent> = kb.events;
    let listed = list_events(storage, book_id, max_chapter_index, None, title);
    for ev in listed.events {
        if !pool.iter().any(|existing| existing.id == ev.id) {
            pool.push(ev);
        }
    }

    let matched = if let Some(eid) = event_id {
        pool.iter().find(|e| e.id == eid)
    } else {
        None
    }
    .or_else(|| {
        title.and_then(|t| {
            pool.iter()
                .find(|e| e.title == t)
                .or_else(|| pool.iter().find(|e| e.title.contains(t) || t.contains(&e.title)))
        })
    })
    .filter(|e| e.first_chapter <= max_chapter_index);

    let Some(ev) = matched else {
        return Ok((
            "未找到匹配的事件（或该事件首次出现于当前阅读进度之后）。请先用 get_events 查询截至当前进度的事件标题或 ID 后再试。".to_string(),
            Vec::new(),
            Vec::new(),
        ));
    };

    let last_eff = ev.last_chapter.min(max_chapter_index).max(ev.first_chapter);
    let mut text = format!(
        "【事件详情】{}\n- 事件ID：{}\n- 章节范围：{}\n- 重要性：{}\n- 状态：{}\n- 完整描述：{}\n",
        ev.title, ev.id, chapter_range_label(ev.first_chapter, last_eff), ev.importance, ev.status, ev.summary
    );
    if !ev.faction_names.is_empty() {
        text.push_str(&format!("- 相关势力：{}\n", ev.faction_names.join("、")));
    }
    text.push_str("- 参与者角色：\n");
    if ev.participants.is_empty() {
        text.push_str("  （无已记录参与者）\n");
    } else {
        for p in &ev.participants {
            text.push_str(&format!(
                "  · {} | role_in_event：{} | action：{} | impact：{} | outcome：{}\n",
                p.character_name, p.role_in_event, p.action, p.impact, p.outcome
            ));
        }
    }

    let valid_evidence: Vec<&AiEvidence> = ev.evidence.iter().filter(|e| e.chapter_index <= max_chapter_index).collect();
    text.push_str("- 原文证据（仅当前进度内）：\n");
    if valid_evidence.is_empty() {
        text.push_str("  （暂无已记录原文证据）\n");
    } else {
        for e in &valid_evidence {
            let quote = if !e.quote.trim().is_empty() { &e.quote } else { &e.snippet };
            text.push_str(&format!("  · 第{}章 {}：「{}」\n", e.chapter_index + 1, e.chapter_title, quote));
        }
    }

    let citations = evidence_to_citations(&ev.evidence, max_chapter_index, 10);
    let mut chapters: Vec<usize> = citations.iter().map(|c| c.chapter_index).collect();
    chapters.push(ev.first_chapter);
    Ok((text, citations, chapters))
}

fn tool_get_faction(
    storage: &Storage,
    book_id: &str,
    max_chapter_index: usize,
    args: &Value,
) -> Result<(String, Vec<RagCitation>, Vec<usize>), String> {
    let name_filter = arg_str(args, &["name"]);
    let kb = knowledge::project_for_chapter(&knowledge::load_knowledge(storage, book_id), max_chapter_index);
    let characters = known_characters_at(&kb, max_chapter_index);

    let mut alias_or_id_to_name: HashMap<String, String> = HashMap::new();
    for c in &characters {
        alias_or_id_to_name.insert(c.name.clone(), c.name.clone());
        if !c.id.is_empty() {
            alias_or_id_to_name.insert(c.id.clone(), c.name.clone());
        }
        for a in &c.aliases {
            alias_or_id_to_name.entry(a.clone()).or_insert_with(|| c.name.clone());
        }
    }

    #[derive(Clone)]
    struct FactionView {
        name: String,
        description: String,
        aliases: Vec<String>,
        members: Vec<String>,
        first_chapter: usize,
        last_chapter: usize,
        evidence: Vec<AiEvidence>,
    }

    let mut views: Vec<FactionView> = kb
        .factions
        .iter()
        .filter(|f| f.first_chapter <= max_chapter_index)
        .map(|f| FactionView {
            name: f.name.clone(),
            description: f.description.clone(),
            aliases: f.aliases.clone(),
            members: f.members.clone(),
            first_chapter: f.first_chapter,
            last_chapter: f.last_chapter,
            evidence: f.evidence.clone(),
        })
        .collect();

    let legacy_mem = crate::ai::memory::filter_memory_for_chapter(&storage.load_book_ai_memory(book_id), max_chapter_index);
    for mf in legacy_mem.factions {
        if mf.last_chapter <= max_chapter_index && !views.iter().any(|v| v.name == mf.name) {
            views.push(FactionView {
                name: mf.name,
                description: mf.description,
                aliases: Vec::new(),
                members: Vec::new(),
                first_chapter: max_chapter_index.min(mf.last_chapter),
                last_chapter: mf.last_chapter,
                evidence: Vec::new(),
            });
        }
    }

    let filtered: Vec<FactionView> = match name_filter {
        Some(name) => {
            let exact: Vec<FactionView> = views
                .iter()
                .filter(|f| f.name == name || f.aliases.iter().any(|a| a == name))
                .cloned()
                .collect();
            if !exact.is_empty() {
                exact
            } else {
                views
                    .iter()
                    .filter(|f| f.name.contains(name) || name.contains(&f.name) || f.aliases.iter().any(|a| a.contains(name)))
                    .cloned()
                    .collect()
            }
        }
        None => {
            let mut sorted = views.clone();
            sorted.sort_by(|a, b| b.last_chapter.cmp(&a.last_chapter).then_with(|| b.members.len().cmp(&a.members.len())));
            sorted.into_iter().take(20).collect()
        }
    };

    let mut lines = Vec::new();
    let mut citations = Vec::new();
    let mut chapters = Vec::new();
    for f in filtered {
        let mut safe_members: Vec<String> = f
            .members
            .iter()
            .filter_map(|m| alias_or_id_to_name.get(m.trim()).cloned())
            .collect::<HashSet<_>>()
            .into_iter()
            .collect();
        safe_members.sort();
        chapters.push(f.first_chapter);
        if citations.len() < 6 {
            citations.extend(evidence_to_citations(&f.evidence, max_chapter_index, 6 - citations.len()));
        }
        lines.push(format!(
            "- 势力「{}」{}（首见第{}章）\n  描述：{}\n  已知成员（仅当前进度已出场人物）：{}",
            f.name,
            if f.aliases.is_empty() { String::new() } else { format!("（别名：{}）", f.aliases.join("、")) },
            f.first_chapter + 1,
            if f.description.is_empty() { "暂无描述" } else { &f.description },
            if safe_members.is_empty() { "暂无已确认出场成员".to_string() } else { safe_members.join("、") }
        ));
    }

    let text = if lines.is_empty() {
        "截至当前进度未找到符合条件的势力记录。".to_string()
    } else {
        format!("【势力与成员】（截至第{}章）\n{}", max_chapter_index + 1, lines.join("\n"))
    };
    Ok((text, citations, chapters))
}

fn tool_get_clues(
    storage: &Storage,
    book_id: &str,
    max_chapter_index: usize,
    args: &Value,
) -> Result<(String, Vec<RagCitation>, Vec<usize>), String> {
    let status_filter = arg_str(args, &["status"]).map(str::to_lowercase);
    let limit = arg_usize(args, &["limit"]).unwrap_or(20).clamp(1, 100);
    let kb = knowledge::project_for_chapter(&knowledge::load_knowledge(storage, book_id), max_chapter_index);

    let mut lines = Vec::new();
    let mut citations = Vec::new();
    let mut chapters = Vec::new();

    for clue in kb.clues.iter().filter(|c| c.first_chapter <= max_chapter_index) {
        let safe_history: Vec<&ClueProgress> = clue.history.iter().filter(|h| h.chapter_index <= max_chapter_index).collect();
        let effective_status = safe_history
            .last()
            .map(|h| h.status.as_str())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&clue.status);
        if let Some(want) = &status_filter {
            if !effective_status.to_lowercase().contains(want.as_str()) {
                continue;
            }
        }
        if lines.len() >= limit {
            break;
        }

        let effective_detail = safe_history
            .iter()
            .rev()
            .map(|h| h.detail.as_str())
            .find(|d| !d.trim().is_empty())
            .unwrap_or(&clue.detail);
        chapters.push(clue.first_chapter);

        let mut block = format!(
            "- 伏笔「{}」| 截至第{}章状态：{} | 最新详情：{}",
            clue.title,
            max_chapter_index + 1,
            if effective_status.trim().is_empty() { "未标注" } else { effective_status },
            if effective_detail.trim().is_empty() { "暂无" } else { effective_detail }
        );
        if safe_history.is_empty() {
            block.push_str("\n  推进记录：暂无更多已记录节点");
        } else {
            block.push_str("\n  推进记录（history，仅含 <= 当前进度）：");
            for h in safe_history.iter().take(12) {
                block.push_str(&format!("\n    · 第{}章 [{}] {}", h.chapter_index + 1, h.status, h.detail));
                chapters.push(h.chapter_index);
                if citations.len() < 8 {
                    citations.extend(evidence_to_citations(&h.evidence, max_chapter_index, 8 - citations.len()));
                }
            }
        }
        if citations.len() < 8 {
            citations.extend(evidence_to_citations(&clue.evidence, max_chapter_index, 8 - citations.len()));
        }
        lines.push(block);
    }

    let text = if lines.is_empty() {
        format!("截至第{}章未找到符合条件（status 过滤）的伏笔记录。", max_chapter_index + 1)
    } else {
        format!("【伏笔与推进记录】（截至第{}章，共 {} 条）\n{}", max_chapter_index + 1, lines.len(), lines.join("\n"))
    };
    Ok((text, citations, chapters))
}

pub fn agent_mutex() -> &'static Arc<Mutex<()>> {
    static CELL: once_cell::sync::Lazy<Arc<Mutex<()>>> = once_cell::sync::Lazy::new(|| Arc::new(Mutex::new(())));
    &CELL
}

#[cfg(test)]
#[path = "agent_tests.rs"]
mod agent_tests;
