//! Task 3 Agent 单元测试。
//! 由控制器在 `lib.rs` 挂载：`#[cfg(test)] #[path = "ai/agent_tests.rs"] mod agent_tests;`。
//! 所有测试通过 `crate::ai::agent` 公开入口调用，不依赖父模块路径。

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::json;

use crate::ai::agent::{execute_agent_tool, run_agent_with_runner, run_deep_agent, AgentModelRunner};
use crate::ai::client::{StreamCancelHandle, AI_STREAM_CANCELLED_ERR};
use crate::ai::knowledge;
use crate::models::*;
use crate::storage::Storage;

static TEST_SEQ: AtomicUsize = AtomicUsize::new(1);

fn make_storage(name: &str) -> (PathBuf, Storage) {
    let id = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
    let root = std::env::temp_dir().join(format!(
        "reader_agent_test_{}_{}_{}",
        name,
        std::process::id(),
        id
    ));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).expect("create temp storage root");
    let storage = Storage::new_for_test(root.clone());
    (root, storage)
}

fn save_chapter(storage: &Storage, book_id: &str, index: usize, title: &str, paragraphs: Vec<&str>) {
    let paras: Vec<String> = paragraphs.into_iter().map(str::to_string).collect();
    let raw_char_count = paras.iter().map(|p| p.chars().count()).sum();
    storage
        .save_cached_chapter(&ChapterContent {
            book_id: book_id.to_string(),
            chapter_index: index,
            title: title.to_string(),
            paragraphs: paras,
            raw_char_count,
            cleaned_ads_count: 0,
            from_cache: true,
        })
        .expect("save cached chapter");
}

fn make_three_chapter_book(storage: &Storage, book_id: &str) {
    save_chapter(
        storage,
        book_id,
        0,
        "第1章 初入青云",
        vec![
            "林凡背着普通铁剑拜入青云宗外门，每日在竹林中挑水劈柴。",
            "王长老负责外门弟子的戒律考核。",
        ],
    );
    save_chapter(
        storage,
        book_id,
        1,
        "第2章 竹林练剑",
        vec![
            "清晨雾气未散，林凡在竹林中练剑。",
            "他收剑而立，心中思索昨夜听到的剑诀。",
        ],
    );
    save_chapter(
        storage,
        book_id,
        2,
        "第3章 绝密追杀令",
        vec![
            "宗主密室中降下天剑绝杀令，命人秘密追杀魔宗余孽。",
            "这道密令绝不能外传。",
        ],
    );
}

fn block_on<F: std::future::Future>(fut: F) -> F::Output {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("build tokio runtime")
        .block_on(fut)
}

fn text_response(text: &str) -> Result<(String, AiUsageStats), String> {
    Ok((text.to_string(), AiUsageStats::default()))
}

#[test]
fn tool_only_runner_stops_at_exactly_ten_rounds() {
    let (root, storage) = make_storage("ten_rounds");
    let book_id = "book-ten-rounds";
    make_three_chapter_book(&storage, book_id);

    let calls = Arc::new(AtomicUsize::new(0));
    let calls_in_runner = calls.clone();
    let seen_round_args = Arc::new(Mutex::new(Vec::new()));
    let seen_round_args_in_runner = seen_round_args.clone();

    let runner: AgentModelRunner = Arc::new(move |_messages, round, max_tokens, timeout_secs| {
        calls_in_runner.fetch_add(1, Ordering::SeqCst);
        seen_round_args_in_runner
            .lock()
            .unwrap()
            .push((round, max_tokens, timeout_secs));
        Box::pin(async move {
            text_response(r#"{"thought":"继续查证","action":"tool","tool":"get_recent_story","args":{"count":3}}"#)
        })
    });

    let phases = Arc::new(Mutex::new(Vec::new()));
    let phases_cb = phases.clone();
    let res = block_on(run_agent_with_runner(
        &storage,
        1,
        book_id,
        "林凡最近经历了什么？",
        None,
        runner,
        None,
        move |ev| phases_cb.lock().unwrap().push((ev.phase, ev.round)),
    ))
    .expect("tool loop should still return non-empty fallback answer");

    assert_eq!(calls.load(Ordering::SeqCst), 10, "model must be called exactly 10 times");
    assert_eq!(res.rounds, 10);
    assert!(!res.answer.trim().is_empty(), "fallback answer must be non-empty");
    assert_eq!(res.mode, "deep");
    assert_eq!(res.tool_trace.len(), 10, "each of the 10 rounds ran one tool");
    assert!(res.tool_trace.iter().all(|t| t.tool == "get_recent_story"));

    let args = seen_round_args.lock().unwrap();
    assert_eq!(args.len(), 10);
    for (i, (round, max_tokens, timeout_secs)) in args.iter().enumerate() {
        assert_eq!(*round, i + 1, "round argument is 1-based current round");
        assert_eq!(*max_tokens, 4096);
        assert_eq!(*timeout_secs, 300);
    }

    let phases = phases.lock().unwrap();
    for r in 1..=10 {
        assert!(phases.contains(&("thinking".to_string(), r)));
        assert!(phases.contains(&("tool".to_string(), r)));
    }
    assert!(phases.contains(&("committing".to_string(), 10)));
    assert!(phases.iter().any(|(p, _)| p == "done"));

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn early_final_on_round_three_stops_runner() {
    let (root, storage) = make_storage("early_final");
    let book_id = "book-early-final";
    make_three_chapter_book(&storage, book_id);

    let calls = Arc::new(AtomicUsize::new(0));
    let calls_cb = calls.clone();
    let runner: AgentModelRunner = Arc::new(move |_messages, _round, _max_tokens, _timeout| {
        let current = calls_cb.fetch_add(1, Ordering::SeqCst) + 1;
        Box::pin(async move {
            if current < 3 {
                text_response(r#"{"thought":"再查一下","action":"tool","tool":"search_book","args":{"query":"林凡","topK":2}}"#)
            } else {
                text_response("{\"thought\":\"证据已足\",\"action\":\"final\",\"answer\":\"林凡近期在竹林刻苦练剑（第2章）。\"}")
            }
        })
    });

    let res = block_on(run_agent_with_runner(
        &storage,
        1,
        book_id,
        "林凡最近在做什么？",
        None,
        runner,
        None,
        |_ev| {},
    ))
    .expect("run succeeds");

    assert_eq!(calls.load(Ordering::SeqCst), 3);
    assert_eq!(res.rounds, 3);
    assert_eq!(res.answer, "林凡近期在竹林刻苦练剑（第2章）。");
    assert_eq!(res.tool_trace.len(), 2);
    assert!(res.citations.iter().all(|c| c.chapter_index <= 1));

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn plain_chinese_text_is_used_directly_as_final_answer() {
    let (root, storage) = make_storage("plain_text");
    let expected = "截至第2章，林凡正在青云宗竹林练剑，尚未出现魔宗相关线索（第2章）。";
    let calls = Arc::new(AtomicUsize::new(0));
    let calls_cb = calls.clone();
    let runner: AgentModelRunner = Arc::new(move |_m, _r, _t, _to| {
        calls_cb.fetch_add(1, Ordering::SeqCst);
        let text = expected.to_string();
        Box::pin(async move { text_response(&text) })
    });

    let res = block_on(run_agent_with_runner(
        &storage,
        1,
        "book-plain",
        "林凡在干什么",
        None,
        runner,
        None,
        |_ev| {},
    ))
    .expect("plain text is accepted");

    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(res.rounds, 1);
    assert_eq!(res.answer, expected);

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn read_chapter_and_search_book_enforce_anti_spoiler_boundary() {
    let (root, storage) = make_storage("spoiler_tools");
    let book_id = "book-spoiler-tools";
    make_three_chapter_book(&storage, book_id);
    let max_chapter_index = 1;

    let blocked = execute_agent_tool(
        &storage,
        book_id,
        max_chapter_index,
        "read_chapter",
        &json!({ "chapterIndex": 2 }),
    );
    assert!(blocked.is_err(), "reading chapter beyond progress must Err");
    let err = blocked.unwrap_err();
    assert!(err.contains("防剧透限制") && err.contains('3'), "unexpected error: {err}");

    let (text, citations, chapters) = execute_agent_tool(
        &storage,
        book_id,
        max_chapter_index,
        "search_book",
        &json!({ "query": "天剑绝杀令", "topK": 6 }),
    )
    .expect("search_book returns Ok with empty hits when only future chapters match");
    assert!(citations.is_empty(), "must not return citations from chapter 3: {citations:?}");
    assert!(chapters.is_empty());
    assert!(!text.contains("宗主密室中降下"), "future raw text must not leak: {text}");

    let (allowed_text, allowed_cites, _) = execute_agent_tool(
        &storage,
        book_id,
        2,
        "search_book",
        &json!({ "query": "天剑绝杀令" }),
    )
    .expect("allowed search");
    assert!(!allowed_cites.is_empty());
    assert!(allowed_cites.iter().all(|c| c.chapter_index == 2));
    assert!(allowed_text.contains("天剑绝杀令"));

    let (ch_text, ch_cites, ch_indices) = execute_agent_tool(
        &storage,
        book_id,
        max_chapter_index,
        "read_chapter",
        &json!({ "chapterIndex": 1 }),
    )
    .expect("read chapter 2 allowed");
    assert!(ch_text.contains("林凡在竹林中练剑。"));
    assert_eq!(ch_cites.len(), 1);
    assert_eq!(ch_cites[0].chapter_index, 1);
    assert_eq!(ch_indices, vec![1]);

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn fabricated_candidate_quote_never_produces_applied_change() {
    let (root, storage) = make_storage("anti_pollution");
    let book_id = "book-anti-pollution";
    make_three_chapter_book(&storage, book_id);

    let mut memory = BookAiMemory::empty(book_id);
    memory.characters.push(MemoryCharacter {
        name: "林凡".to_string(),
        aliases: vec!["小林".to_string()],
        role: "外门弟子".to_string(),
        status: "修炼中".to_string(),
        first_chapter: 0,
        last_chapter: 1,
    });
    storage.save_book_ai_memory(&memory).expect("save legacy memory");

    let mut kb = KnowledgeBase::empty(book_id);
    kb.characters.push(CharacterProfile {
        id: "char-linfan".to_string(),
        name: "林凡".to_string(),
        aliases: vec!["小林".to_string()],
        tier: "S".to_string(),
        role: "外门弟子".to_string(),
        status: "修炼中".to_string(),
        first_chapter: 0,
        last_chapter: 1,
        last_seen_chapter: 1,
        appearance_chapters: vec![0, 1],
        ..CharacterProfile::default()
    });
    if let Ok(path) = storage.book_knowledge_path(book_id) {
        storage
            .write_json_atomic_public(&path, &kb)
            .expect("seed knowledge_v2.json");
    }

    let real_quote = "林凡在竹林中练剑。";
    let fake_quote = "王长老其实是魔教教主";
    let fake_detail = "编造事实：王长老真实身份是魔教教主";
    let real_detail = "林凡在竹林中勤奋练剑，剑法日益精进";

    let runner: AgentModelRunner = Arc::new(move |_m, round, _t, _to| {
        Box::pin(async move {
            if round == 1 {
                text_response(r#"{"thought":"先读第2章原文确认","action":"tool","tool":"read_chapter","args":{"chapterIndex":1}}"#)
            } else {
                let payload = json!({
                    "thought": "证据已足",
                    "action": "final",
                    "answer": "林凡在第2章竹林中坚持练剑（第2章）。至于王长老是否为魔教教主，原文并未提及。",
                    "candidate_updates": [
                        {
                            "kind": "character_update",
                            "characterName": "林凡",
                            "detail": real_detail,
                            "status": "竹林练剑",
                            "chapterIndex": 1,
                            "quote": real_quote
                        },
                        {
                            "kind": "character_update",
                            "characterName": "王长老",
                            "detail": fake_detail,
                            "status": fake_quote,
                            "chapterIndex": 1,
                            "quote": fake_quote
                        }
                    ]
                });
                text_response(&payload.to_string())
            }
        })
    });

    let res = block_on(run_agent_with_runner(
        &storage,
        1,
        book_id,
        "林凡与王长老最近有什么举动？",
        None,
        runner,
        None,
        |_ev| {},
    ))
    .expect("agent completes");

    assert_eq!(res.rounds, 2);
    assert_eq!(res.tool_trace.len(), 1, "round 1 tool trace recorded");

    assert!(
        knowledge::verify_quote_evidence(&storage, book_id, 1, fake_quote).is_none(),
        "fabricated quote must never verify against real chapter text"
    );

    let kb_after = knowledge::load_knowledge(&storage, book_id);
    let changes_after = knowledge::list_changes(&storage, book_id, 1);
    let mut all_changes = kb_after.changes.clone();
    for c in changes_after.changes.clone() {
        if !all_changes.iter().any(|existing| existing.id == c.id) {
            all_changes.push(c);
        }
    }

    for change in &all_changes {
        let is_applied = change.status == "applied" || change.status.is_empty();
        if !is_applied {
            continue;
        }
        let evidence_has_fake = change
            .evidence
            .iter()
            .any(|ev| ev.quote.contains(fake_quote) || ev.snippet.contains(fake_quote));
        let body_has_fake = change.summary.contains("王长老其实是魔教")
            || change.after_json.contains(fake_quote)
            || change.after_json.contains("王长老其实是魔教教主");
        assert!(
            !evidence_has_fake && !body_has_fake,
            "fabricated fact leaked into applied change: {change:?}"
        );
    }

    for ch in &kb_after.characters {
        let serialized = serde_json::to_string(ch).unwrap_or_default();
        assert!(
            !serialized.contains("王长老其实是魔教") && !serialized.contains(fake_quote),
            "fabricated status/detail polluted character {}: {serialized}",
            ch.name
        );
    }

    assert!(
        !res
            .applied_change_ids
            .iter()
            .any(|id| all_changes.iter().any(|c| &c.id == id && c.summary.contains("王长老其实是魔教"))),
        "applied_change_ids must not include fake candidate"
    );

    let real_ev = knowledge::verify_quote_evidence(&storage, book_id, 1, real_quote);
    if let Some(ev) = real_ev {
        assert_eq!(ev.chapter_index, 1);
        assert!(
            !res.applied_change_ids.is_empty(),
            "real evidence must produce non-empty applied_change_ids when kernel is implemented"
        );
        let linfan_updated = kb_after.characters.iter().any(|c| {
            c.name == "林凡"
                && (c.status.contains("竹林练剑")
                    || c.attributes.values().any(|v| v.contains("竹林") || v.contains("练剑")))
        });
        let real_change_recorded = all_changes.iter().any(|c| {
            (c.status == "applied" || c.status.is_empty() || res.applied_change_ids.contains(&c.id))
                && (c.summary.contains("竹林") || c.after_json.contains("竹林练剑"))
        });
        assert!(
            linfan_updated || real_change_recorded,
            "real evidence-backed update must be recorded"
        );
    }

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn pre_cancelled_handle_skips_runner_and_returns_cancelled_error() {
    let (root, storage) = make_storage("cancel");
    let cancel_handle = StreamCancelHandle::new();
    cancel_handle.cancel();

    let calls = Arc::new(AtomicUsize::new(0));
    let calls_cb = calls.clone();
    let runner: AgentModelRunner = Arc::new(move |_m, _r, _t, _to| {
        calls_cb.fetch_add(1, Ordering::SeqCst);
        Box::pin(async move { panic!("runner must never be invoked after cancellation") })
    });

    let phases = Arc::new(Mutex::new(Vec::new()));
    let phases_cb = phases.clone();
    let err = block_on(run_agent_with_runner(
        &storage,
        1,
        "book-cancel",
        "测试取消",
        None,
        runner,
        Some(cancel_handle),
        move |ev| phases_cb.lock().unwrap().push(ev.phase),
    ))
    .expect_err("pre-cancelled run must return Err");

    assert_eq!(err, AI_STREAM_CANCELLED_ERR);
    assert_eq!(calls.load(Ordering::SeqCst), 0, "runner call count must be 0");
    assert!(phases.lock().unwrap().contains(&"cancelled".to_string()));

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn consecutive_invalid_json_twice_ends_loop_without_infinite_retry() {
    let (root, storage) = make_storage("bad_json");
    let calls = Arc::new(AtomicUsize::new(0));
    let calls_cb = calls.clone();
    let runner: AgentModelRunner = Arc::new(move |_messages, _r, _t, _to| {
        let n = calls_cb.fetch_add(1, Ordering::SeqCst) + 1;
        Box::pin(async move {
            if n == 1 {
                text_response("```json\n{\"action\": \"tool\", broken")
            } else {
                text_response("{\"action\": \"tool\", \"tool\":")
            }
        })
    });

    let res = block_on(run_agent_with_runner(
        &storage,
        1,
        "book-bad-json",
        "测试解析容错",
        None,
        runner,
        None,
        |_ev| {},
    ))
    .expect("two consecutive failures must terminate gracefully");

    assert_eq!(
        calls.load(Ordering::SeqCst),
        2,
        "must stop after 2 consecutive parse failures"
    );
    assert_eq!(res.rounds, 2);
    assert!(!res.answer.trim().is_empty());

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn think_tags_and_markdown_fence_wrapped_json_are_supported() {
    let (root, storage) = make_storage("fences");
    let book_id = "book-fences";
    make_three_chapter_book(&storage, book_id);

    let runner: AgentModelRunner = Arc::new(move |_m, round, _t, _to| {
        Box::pin(async move {
            if round == 1 {
                text_response(
                    "<think>我需要先检索林凡</think>\n```json\n{\"thought\":\"检索林凡\",\"action\":\"tool\",\"tool\":\"search_book\",\"args\":{\"query\":\"竹林练剑\"}}\n```",
                )
            } else {
                text_response(r#"{"action":"final","answer":"林凡在竹林中练剑（第2章）。"}"#)
            }
        })
    });

    let res = block_on(run_agent_with_runner(
        &storage,
        1,
        book_id,
        "林凡练剑吗？",
        None,
        runner,
        None,
        |_ev| {},
    ))
    .expect("run ok");

    assert_eq!(res.rounds, 2);
    assert_eq!(res.tool_trace.len(), 1);
    assert_eq!(res.tool_trace[0].tool, "search_book");
    assert_eq!(res.answer, "林凡在竹林中练剑（第2章）。");

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn tool_batch_runs_multiple_tools_and_records_trace() {
    let (root, storage) = make_storage("batch");
    let book_id = "book-batch";
    make_three_chapter_book(&storage, book_id);

    let runner: AgentModelRunner = Arc::new(move |_m, round, _t, _to| {
        Box::pin(async move {
            if round == 1 {
                text_response(
                    r#"{"thought":"并行查人物和原文","action":"tool_batch","calls":[{"tool":"search_book","args":{"query":"竹林练剑"}},{"tool":"read_chapter","args":{"chapterIndex":1}},{"tool":"get_recent_story","args":{"count":2}}]}"#,
                )
            } else {
                text_response(r#"{"thought":"证据足够","action":"final","answer":"综合三处证据，林凡在第2章竹林练剑（第1章、第2章）。"}"#)
            }
        })
    });

    let res = block_on(run_agent_with_runner(
        &storage,
        1,
        book_id,
        "综合查一下林凡",
        None,
        runner,
        None,
        |_ev| {},
    ))
    .expect("batch run ok");

    assert_eq!(res.rounds, 2);
    assert_eq!(res.tool_trace.len(), 3);
    assert!(res.tool_trace.iter().all(|t| t.round == 1));
    assert!(res.tool_trace.iter().all(|t| t.summary.chars().count() <= 120));
    assert!(res.citations.iter().all(|c| c.chapter_index <= 1));
    assert!(res.used_memory_chapters >= 1);

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn verify_round_nine_feeds_commit_result_into_round_ten_and_uses_draft_on_failure() {
    let (root, storage) = make_storage("verify_round");
    make_three_chapter_book(&storage, "book-verify");
    let draft = "核验草稿：林凡在第2章竹林中练剑（第2章），王长老负责外门戒律（第1章）。";

    let round10_saw_commit_feedback = Arc::new(Mutex::new(false));
    let flag_cb = round10_saw_commit_feedback.clone();
    let draft_in_runner = draft.to_string();

    let runner: AgentModelRunner = Arc::new(move |messages, round, _t, _to| {
        let draft = draft_in_runner.clone();
        let flag = flag_cb.clone();
        Box::pin(async move {
            match round {
                1..=8 => {
                    text_response(r#"{"action":"tool","tool":"get_recent_story","args":{"count":2}}"#)
                }
                9 => {
                    let payload = json!({
                        "thought": "核验草稿",
                        "action": "verify",
                        "answer": draft,
                        "candidate_updates": []
                    });
                    text_response(&payload.to_string())
                }
                10 => {
                    let last_user = messages
                        .iter()
                        .rev()
                        .find(|m| m.role == "user")
                        .map(|m| m.content.as_str())
                        .unwrap_or("");
                    *flag.lock().unwrap() = last_user.contains("applied_count")
                        && last_user.contains("conflict_count")
                        && last_user.contains("核验");
                    Err("模拟第10轮网关超时".to_string())
                }
                _ => panic!("round must never exceed 10"),
            }
        })
    });

    let res = block_on(run_agent_with_runner(
        &storage,
        1,
        "book-verify",
        "林凡近况如何？",
        None,
        runner,
        None,
        |_ev| {},
    ))
    .expect("round 9 draft must fallback when round 10 model call fails");

    assert!(
        *round10_saw_commit_feedback.lock().unwrap(),
        "round 10 prompt must contain local verification results"
    );
    assert_eq!(res.rounds, 10);
    assert_eq!(res.answer, draft);

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn tool_validation_errors_and_unknown_tool_messages() {
    let (root, storage) = make_storage("tool_args");
    let book_id = "book-tool-args";
    make_three_chapter_book(&storage, book_id);

    assert!(execute_agent_tool(&storage, book_id, 1, "search_book", &json!({ "query": "  " })).is_err());
    assert!(execute_agent_tool(&storage, book_id, 1, "read_chapter", &json!({})).is_err());
    assert!(execute_agent_tool(&storage, book_id, 1, "get_character", &json!({})).is_err());
    assert!(execute_agent_tool(&storage, book_id, 1, "get_event_detail", &json!({})).is_err());

    let unknown = execute_agent_tool(&storage, book_id, 1, "delete_knowledge", &json!({})).unwrap_err();
    assert_eq!(unknown, "未知工具: delete_knowledge");

    let calls = Arc::new(AtomicUsize::new(0));
    let calls_cb = calls.clone();
    let runner: AgentModelRunner = Arc::new(move |_m, _r, _t, _to| {
        let n = calls_cb.fetch_add(1, Ordering::SeqCst) + 1;
        Box::pin(async move {
            if n == 1 {
                text_response(r#"{"action":"tool","tool":"nonexistent_tool","args":{}}"#)
            } else {
                text_response(r#"{"action":"final","answer":"已知工具无法直接回答，但截至第2章林凡在练剑（第2章）。"}"#)
            }
        })
    });
    let res = block_on(run_agent_with_runner(
        &storage,
        1,
        book_id,
        "测试未知工具",
        None,
        runner,
        None,
        |_ev| {},
    ))
    .expect("unknown tool inside loop handled");
    assert_eq!(res.rounds, 2);
    assert_eq!(res.tool_trace[0].tool, "nonexistent_tool");

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn run_deep_agent_validates_missing_gateway_config_before_network() {
    let (root, storage) = make_storage("deep_cfg");
    let settings = AppSettings::default();
    let req = AiAskRequest {
        book_id: "book-cfg".to_string(),
        current_chapter: 1,
        question: "测试配置校验".to_string(),
        deep_mode: Some(true),
        ..AiAskRequest::default()
    };
    let err = block_on(run_deep_agent(
        storage.clone(),
        settings,
        None,
        req.clone(),
        None,
        |_ev| {},
    ))
    .expect_err("empty base url must fail fast");
    assert!(
        err.contains("AI") || err.contains("配置") || err.contains("地址"),
        "err: {err}"
    );

    let mut settings_with_url = AppSettings::default();
    settings_with_url.ai_base_url = "http://127.0.0.1:1/v1".to_string();
    let err_model = block_on(run_deep_agent(
        storage,
        settings_with_url,
        None,
        req,
        None,
        |_ev| {},
    ))
    .expect_err("empty model must fail fast");
    assert!(err_model.contains("模型"), "err: {err_model}");

    let _ = fs::remove_dir_all(&root);
}
