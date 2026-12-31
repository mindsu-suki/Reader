use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use super::analyze::{
    cancel_requests, extract_speaker_from_narration, heuristic_assignments,
    inflight_cancel_count_for_test, register_cancel_for_test, run_analysis_with_runner, AiRunner,
    AnalyzeContext,
};
use super::store::{
    build_annotations_for_assignments, clear_analysis_cache_files, commit_chapter_assignments,
    commit_chapter_assignments_reconciled, find_character_by_name_or_alias, load_chapter_cache,
    load_characters, load_index, save_characters, save_index, select_candidate_context,
    speaker_index_key,
};
use super::templates::{
    builtin_voice_templates, is_generic_role_name, select_template_id_excluding,
    template_defaults_excluding,
};
use super::types::{CharacterIndexEntry, RawAssignment, RoleCharacter, TtsAnalyzeInputPiece};
use crate::models::{AppSettings, BookAiMemory, MemoryCharacter};
use crate::storage::{write_text_atomic, Storage};

fn temp_dir(tag: &str) -> PathBuf {
    static SEQ: AtomicUsize = AtomicUsize::new(1);
    let n = SEQ.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "reader_tts_roles_test_{}_{}_{}",
        std::process::id(),
        tag,
        n
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn speaker_ann(id: usize, name: &str, importance: &str) -> RawAssignment {
    RawAssignment {
        id,
        speaker: name.to_string(),
        is_generic: is_generic_role_name(name),
        emotion: "neutral".to_string(),
        confidence: 0.95,
        gender: if name.contains('柳') { "female".into() } else { "male".into() },
        age_group: "young_adult".to_string(),
        personality: if name.contains('柳') { vec!["清冷".into()] } else { vec![] },
        importance: importance.to_string(),
        is_narration: false,
    }
}

fn piece(id: usize, kind: &str, text: &str) -> TtsAnalyzeInputPiece {
    TtsAnalyzeInputPiece {
        id,
        text: text.to_string(),
        para_index: id,
        kind: kind.to_string(),
    }
}

fn settings_with_ai() -> AppSettings {
    let mut s = AppSettings::default();
    s.ai_base_url = "https://example.com/v1".to_string();
    s.ai_api_key = "sk-test".to_string();
    s.ai_model = "test-model".to_string();
    s.ai_memory_model = "mem-model".to_string();
    s
}

#[test]
fn templates_have_16_unique_valid_entries() {
    let list = builtin_voice_templates();
    assert_eq!(list.len(), 16);
    let allowed = [
        "zh-CN-YunxiNeural",
        "zh-CN-YunjianNeural",
        "zh-CN-YunyangNeural",
        "zh-CN-YunxiaNeural",
        "zh-CN-XiaoxiaoNeural",
        "zh-CN-XiaoyiNeural",
    ];
    let mut ids: Vec<&str> = list.iter().map(|t| t.id.as_str()).collect();
    ids.sort();
    ids.dedup();
    assert_eq!(ids.len(), 16);
    for t in &list {
        assert!(allowed.contains(&t.voice.as_str()), "unexpected voice {}", t.voice);
    }
}

#[test]
fn speaker_heuristics_extract_names_in_prefix_and_suffix_positions() {
    let known = vec!["柳如烟".to_string(), "林凡".to_string()];
    let pre = extract_speaker_from_narration("柳如烟冷冷地说道", &known, true).unwrap();
    assert_eq!(pre.0, "柳如烟");
    assert!(pre.1 >= 0.85);
    let post = extract_speaker_from_narration("林凡有些惊讶地说道。", &known, false).unwrap();
    assert_eq!(post.0, "林凡");
    let elder = extract_speaker_from_narration("白发长老缓缓说道", &[], true).unwrap();
    assert!(elder.0.contains("长老"), "got {}", elder.0);
    assert_eq!(extract_speaker_from_narration("柳如烟缓缓开口。", &[], true).unwrap().0, "柳如烟");
    assert_eq!(
        extract_speaker_from_narration("林凡有些惊讶地说道", &known, true).unwrap().0,
        "林凡"
    );
    assert_eq!(
        extract_speaker_from_narration("旁边之人低声道", &[], true).unwrap().0,
        "旁边之人"
    );
    assert!(extract_speaker_from_narration("他张了张嘴，终究没有开口。", &[], true).is_none());
}

#[test]
fn heuristic_segments_distinguish_dialogue_and_narration_and_local_speakers() {
    let pieces = vec![
        piece(1, "narration", "林凡推门而入，柳如烟正坐在窗前。"),
        piece(2, "dialogue", "“你终于来了。”"),
        piece(3, "narration", "柳如烟冷冷地说道。"),
        piece(4, "dialogue", "“你一直在等我？”"),
    ];
    let anns = heuristic_assignments(&pieces, &[], 0);
    assert!(anns[0].is_narration);
    assert_eq!(anns[1].speaker, "柳如烟", "speaker={}", anns[1].speaker);
}

#[test]
fn preview_then_commit_uses_cache_and_never_recalls_ai_or_double_counts() {
    let root = temp_dir("preview_commit");
    let storage = Storage::new_for_test(root.clone());
    let calls = Arc::new(AtomicUsize::new(0));
    let calls_c = calls.clone();
    let runner: AiRunner = Arc::new(move |_messages, _model, _mt, _t, _lim, _count, _to| {
        let calls_c = calls_c.clone();
        Box::pin(async move {
            calls_c.fetch_add(1, Ordering::SeqCst);
            Ok("{\"assignments\":[{\"id\":2,\"speaker\":\"柳如烟\",\"isGeneric\":false,\"emotion\":\"cold\",\"confidence\":0.95,\"gender\":\"female\",\"ageGroup\":\"young_adult\",\"personality\":[\"清冷\"],\"importance\":\"S\",\"isNarration\":false}]}".to_string())
        })
    });
    let pieces = vec![
        piece(1, "narration", "林凡推门而入，柳如烟正坐在窗前。"),
        piece(2, "dialogue", "“你终于来了。”"),
    ];
    let paragraphs = vec!["林凡推门而入，柳如烟正坐在窗前。“你终于来了。”".to_string()];
    let make_ctx = |preview: bool| AnalyzeContext {
        storage: storage.clone(),
        settings: settings_with_ai(),
        book_id: "book-1".to_string(),
        chapter_index: 0,
        title: "第1章".to_string(),
        paragraphs: paragraphs.clone(),
        pieces: pieces.clone(),
        narrator_voice: "zh-CN-YunjianNeural".to_string(),
        preview_only: preview,
        force: false,
        request_id: Some("req-1".to_string()),
        memory: BookAiMemory::default(),
    };
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        let prev = run_analysis_with_runner(make_ctx(true), runner.clone()).await.unwrap();
        assert!(!prev.committed);
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        let commit = run_analysis_with_runner(make_ctx(false), runner.clone()).await.unwrap();
        assert!(commit.committed);
        assert!(commit.from_cache);
        assert_eq!(calls.load(Ordering::SeqCst), 1, "commit must reuse preview cache without calling AI");
        for _ in 0..5 {
            let replay = run_analysis_with_runner(make_ctx(false), runner.clone()).await.unwrap();
            assert!(replay.from_cache);
        }
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        let chars = load_characters(&storage.book_tts_roles_dir("book-1").unwrap());
        assert_eq!(chars.len(), 1);
        assert_eq!(chars[0].name, "柳如烟");
        assert_eq!(chars[0].dialogue_chapter_count, 1);
        assert_eq!(chars[0].total_lines, 1);
        let female = prev.segments.iter().find(|s| !s.is_narration).unwrap();
        assert_eq!(female.voice, "zh-CN-XiaoxiaoNeural");
        let narr = prev.segments.iter().find(|s| s.is_narration).unwrap();
        assert_eq!(narr.voice, "zh-CN-YunjianNeural");
        clear_analysis_cache_files(&storage.book_tts_roles_dir("book-1").unwrap()).unwrap();
        let _after_clear = run_analysis_with_runner(make_ctx(false), runner.clone()).await.unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 2, "after cache clear re-analysis calls AI once");
        let chars_after = load_characters(&storage.book_tts_roles_dir("book-1").unwrap());
        assert_eq!(chars_after[0].voice, chars[0].voice);
        assert_eq!(chars_after[0].dialogue_chapter_count, 1);
    });
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn promotion_archival_dedup_and_locking_rules_hold() {
    let dir = temp_dir("lifecycle");
    for ch in [1usize, 3, 5] {
        commit_chapter_assignments(&dir, ch, &[speaker_ann(1, "陈风", "")], "").unwrap();
    }
    let chars = load_characters(&dir);
    let chen = chars.iter().find(|c| c.name == "陈风").unwrap();
    assert_eq!(chen.tier, "B");
    assert_eq!(chen.dialogue_chapter_count, 3);
    for ch in [10usize, 12, 14, 16, 18, 20, 22] {
        commit_chapter_assignments(&dir, ch, &[speaker_ann(1, "陈风", "")], "").unwrap();
    }
    let chars = load_characters(&dir);
    let chen = chars.iter().find(|c| c.name == "陈风").unwrap();
    assert_eq!(chen.tier, "A");
    assert_eq!(chen.dialogue_chapter_count, 10);
    let mut chars = load_characters(&dir);
    chars.clear();
    chars.push(RoleCharacter {
        id: "c-b".into(), name: "阶段性配角".into(), aliases: vec![], tier: "B".into(),
        gender: "female".into(), age_group: "youth".into(), personality: vec![],
        voice_template: "female_lively".into(), voice: "zh-CN-XiaoyiNeural".into(),
        pitch: 6, rate: 8, locked: false, archived: false,
        first_chapter: 10, last_chapter: 10, dialogue_chapter_count: 2, total_lines: 4,
        last_seen_chapter: 10, dialogue_chapters: vec![10, 11],
    });
    chars.push(RoleCharacter {
        id: "c-s".into(), name: "核心主角".into(), aliases: vec![], tier: "S".into(),
        gender: "male".into(), age_group: "young_adult".into(), personality: vec![],
        voice_template: "male_youth_calm".into(), voice: "zh-CN-YunxiNeural".into(),
        pitch: -3, rate: -3, locked: false, archived: false,
        first_chapter: 1, last_chapter: 10, dialogue_chapter_count: 5, total_lines: 20,
        last_seen_chapter: 10, dialogue_chapters: vec![1, 2, 3, 4, 10],
    });
    save_characters(&dir, &chars).unwrap();
    commit_chapter_assignments(&dir, 60, &[speaker_ann(1, "核心主角", "S")], "").unwrap();
    assert!(!load_characters(&dir).iter().find(|c| c.name == "阶段性配角").unwrap().archived);
    commit_chapter_assignments(&dir, 61, &[speaker_ann(1, "核心主角", "S")], "").unwrap();
    let after61 = load_characters(&dir);
    let b_role = after61.iter().find(|c| c.name == "阶段性配角").unwrap();
    assert!(b_role.archived);
    assert_eq!(b_role.voice, "zh-CN-XiaoyiNeural");
    commit_chapter_assignments(&dir, 70, &[speaker_ann(1, "阶段性配角", "")], "").unwrap();
    let after70 = load_characters(&dir);
    let b_back = after70.iter().find(|c| c.name == "阶段性配角").unwrap();
    assert!(!b_back.archived);
    assert_eq!(b_back.voice, "zh-CN-XiaoyiNeural");
    let mut locked_chars = load_characters(&dir);
    let b_idx = locked_chars.iter().position(|c| c.name == "阶段性配角").unwrap();
    locked_chars[b_idx].locked = true;
    locked_chars[b_idx].voice = "zh-CN-YunyangNeural".to_string();
    locked_chars[b_idx].pitch = -15;
    save_characters(&dir, &locked_chars).unwrap();
    commit_chapter_assignments(&dir, 71, &[speaker_ann(1, "阶段性配角", "B")], "").unwrap();
    let locked_after = load_characters(&dir);
    let locked_role = locked_after.iter().find(|c| c.name == "阶段性配角").unwrap();
    assert_eq!(locked_role.voice, "zh-CN-YunyangNeural");
    assert_eq!(locked_role.pitch, -15);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn generic_roles_do_not_merge_across_scene_windows() {
    let (k1, gen1, _) = speaker_index_key("店小二", 10, true);
    let (k2, gen2, _) = speaker_index_key("店小二", 510, true);
    assert!(gen1 && gen2);
    assert_ne!(k1, k2, "shop waiters 500 chapters apart must not share one character identity");
    let (name_k1, g1, _) = speaker_index_key("王五", 10, false);
    let (name_k2, g2, _) = speaker_index_key("王五", 510, false);
    assert!(!g1 && !g2);
    assert_eq!(name_k1, name_k2);
}

#[test]
fn candidate_context_is_bounded_and_spoiler_safe() {
    let mut chars: Vec<RoleCharacter> = Vec::new();
    for i in 0..60 {
        chars.push(RoleCharacter {
            id: format!("c{i}"), name: format!("人物{i}"), aliases: vec![format!("别名{i}")],
            tier: if i < 8 { "S".into() } else { "A".into() }, gender: "male".into(), age_group: "youth".into(),
            personality: vec![], voice_template: "male_youth_calm".into(), voice: "zh-CN-YunxiNeural".into(),
            pitch: 0, rate: 0, locked: false, archived: false,
            first_chapter: if i >= 50 { 100 } else { 0 },
            last_chapter: 10, dialogue_chapter_count: 5, total_lines: 10, last_seen_chapter: 10,
            dialogue_chapters: vec![],
        });
    }
    let chapter_text = (0..60).map(|i| format!("人物{i}")).collect::<Vec<_>>().join("、");
    let candidates = select_candidate_context(&chars, &[], &BookAiMemory::default(), &chapter_text, 20);
    assert!(candidates.len() <= 30);
    for c in &candidates {
        for idx in 50..60 {
            assert!(!c.contains(&format!("人物{idx}（ID:")), "spoiler character leaked: {c}");
        }
    }
    let mut mem = BookAiMemory::default();
    mem.characters.push(MemoryCharacter {
        name: "人物0".into(), aliases: vec!["魔教教主".into()], role: "教主".into(),
        status: "".into(), first_chapter: 0, last_chapter: 50,
    });
    let cand2 = select_candidate_context(&chars[..1], &[], &mem, "人物0", 20);
    assert!(cand2.iter().all(|s| !s.contains("魔教教主")));
}

#[test]
fn ai_failure_and_bad_json_degrade_gracefully_to_local_heuristics() {
    let root = temp_dir("degrade");
    let storage = Storage::new_for_test(root.clone());
    let runner: AiRunner = Arc::new(|_m, _model, _mt, _t, _lim, _count, _to| {
        Box::pin(async move { Err("模拟网关超时".to_string()) })
    });
    let pieces = vec![
        piece(1, "narration", "柳如烟缓缓开口。"),
        piece(2, "dialogue", "“此事不必再提。”"),
    ];
    let ctx = AnalyzeContext {
        storage: storage.clone(),
        settings: settings_with_ai(),
        book_id: "book-2".to_string(),
        chapter_index: 0,
        title: "第一章".to_string(),
        paragraphs: vec!["柳如烟缓缓开口。“此事不必再提。”".into()],
        pieces: pieces.clone(),
        narrator_voice: "zh-CN-YunjianNeural".into(),
        preview_only: false,
        force: false,
        request_id: None,
        memory: BookAiMemory::default(),
    };
    let rt = tokio::runtime::Runtime::new().unwrap();
    let res = rt.block_on(run_analysis_with_runner(ctx, runner)).unwrap();
    assert!(res.committed);
    let d = res.segments.iter().find(|s| s.id == 2).unwrap();
    assert!(!d.is_narration, "heuristic should identify 柳如烟 before failure fallback");
    assert_eq!(d.speaker_name, "柳如烟");
    let bad_runner: AiRunner = Arc::new(|_m, _model, _mt, _t, _lim, _count, _to| {
        Box::pin(async move { Ok("抱歉，我无法分析这段文字。".to_string()) })
    });
    let ctx2 = AnalyzeContext {
        storage,
        settings: settings_with_ai(),
        book_id: "book-2".to_string(),
        chapter_index: 1,
        title: "第二章".to_string(),
        paragraphs: vec!["林凡问了一句。“什么？”".into()],
        pieces: vec![
            piece(1, "narration", "林凡问了一句。"),
            piece(2, "dialogue", "“什么？”"),
        ],
        narrator_voice: "zh-CN-YunjianNeural".into(),
        preview_only: false,
        force: false,
        request_id: None,
        memory: BookAiMemory::default(),
    };
    let res2 = rt.block_on(run_analysis_with_runner(ctx2, bad_runner)).unwrap();
    assert!(res2.committed);
    assert!(res2.segments.iter().any(|s| !s.is_narration));
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn find_character_respects_spoiler_first_chapter() {
    let chars = vec![RoleCharacter {
        id: "c1".into(), name: "神秘人".into(), aliases: vec!["魔尊".into()], tier: "S".into(),
        gender: "male".into(), age_group: "young_adult".into(), personality: vec![],
        voice_template: "male_authority".into(), voice: "zh-CN-YunjianNeural".into(),
        pitch: -8, rate: -6, locked: false, archived: false,
        first_chapter: 50, last_chapter: 60, dialogue_chapter_count: 1, total_lines: 1,
        last_seen_chapter: 50, dialogue_chapters: vec![50],
    }];
    assert!(find_character_by_name_or_alias(&chars, "魔尊", Some(20)).is_none());
    assert!(find_character_by_name_or_alias(&chars, "魔尊", Some(60)).is_some());
}

#[test]
fn write_text_atomic_persists_chapter_cache() {
    let root = temp_dir("atomic");
    let p = root.join("sub").join("a.json");
    write_text_atomic(&p, "{\"ok\":true}").unwrap();
    assert_eq!(std::fs::read_to_string(&p).unwrap(), "{\"ok\":true}");
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn partial_cache_completion_and_force_reanalysis_do_not_duplicate_ai_or_stats() {
    let root = temp_dir("partial_cache");
    let storage = Storage::new_for_test(root.clone());
    let calls = Arc::new(AtomicUsize::new(0));
    let calls_c = calls.clone();
    let runner: AiRunner = Arc::new(move |_messages, _model, _mt, _t, _lim, _count, _to| {
        let calls_c = calls_c.clone();
        Box::pin(async move {
            calls_c.fetch_add(1, Ordering::SeqCst);
            Ok("{\"assignments\":[{\"id\":3,\"speaker\":\"林凡\",\"isGeneric\":false,\"emotion\":\"happy\",\"confidence\":0.95,\"gender\":\"male\",\"ageGroup\":\"youth\",\"personality\":[\"热血\"],\"importance\":\"A\",\"isNarration\":false},{\"id\":4,\"speaker\":\"林凡\",\"isGeneric\":false,\"emotion\":\"neutral\",\"confidence\":0.95,\"gender\":\"male\",\"ageGroup\":\"youth\",\"personality\":[\"热血\"],\"importance\":\"A\",\"isNarration\":false}]}".to_string())
        })
    });
    let paragraphs = vec!["林凡推门而入。“第一句话。”柳如烟点头。“第二句话。”".to_string()];
    // Partial commit (playback started mid-chapter and committed only piece 2 initially).
    commit_chapter_assignments(&storage.book_tts_roles_dir("book-p").unwrap(), 0, &[
        RawAssignment {
            id: 2, speaker: "旁白".into(), is_generic: false, emotion: "neutral".into(),
            confidence: 0.5, gender: "unknown".into(), age_group: "unknown".into(),
            personality: vec![], importance: String::new(), is_narration: true,
        }
    ], "zh-CN-YunjianNeural").unwrap();
    let base_ctx = |preview: bool, force: bool| AnalyzeContext {
        storage: storage.clone(),
        settings: settings_with_ai(),
        book_id: "book-p".to_string(),
        chapter_index: 0,
        title: "第1章".to_string(),
        paragraphs: paragraphs.clone(),
        pieces: vec![
            piece(1, "narration", "林凡推门而入。"),
            piece(2, "dialogue", "“第一句话。”"),
            piece(3, "dialogue", "“第二句话。”"),
        ],
        narrator_voice: "zh-CN-YunjianNeural".to_string(),
        preview_only: preview,
        force,
        request_id: Some(format!("req-partial-{}", preview)),
        memory: BookAiMemory::default(),
    };
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        let first = run_analysis_with_runner(base_ctx(false, false), runner.clone()).await.unwrap();
        assert!(first.committed);
        assert!(calls.load(Ordering::SeqCst) >= 1);
        let after_first = calls.load(Ordering::SeqCst);

        // Repeat listen must be 100% cache hit (0 extra AI calls) and keep total_lines stable.
        let again = run_analysis_with_runner(base_ctx(false, false), runner.clone()).await.unwrap();
        assert!(again.from_cache && again.committed);
        assert_eq!(calls.load(Ordering::SeqCst), after_first);

        // Force with AI offline must reuse cached labels (not wipe with heuristics) and not inflate lines.
        let mut offline_ctx = base_ctx(false, true);
        offline_ctx.settings.ai_base_url = String::new();
        offline_ctx.settings.ai_memory_model = String::new();
        offline_ctx.settings.ai_model = String::new();
        let forced = run_analysis_with_runner(offline_ctx, runner.clone()).await.unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), after_first);
        let before_lines = load_characters(&storage.book_tts_roles_dir("book-p").unwrap())
            .iter().map(|c| (c.name.clone(), c.total_lines)).collect::<Vec<_>>();
        let _ = forced;
        // Force with AI online reconciles line count instead of doubling it.
        let mut online_force = base_ctx(false, true);
        online_force.pieces = vec![
            piece(1, "narration", "林凡推门而入。"),
            piece(2, "dialogue", "“第一句话。”"),
            piece(3, "dialogue", "“第二句话。”"),
        ];
        run_analysis_with_runner(online_force, runner.clone()).await.unwrap();
        let after_force_chars = load_characters(&storage.book_tts_roles_dir("book-p").unwrap());
        for (name, lines) in before_lines {
            let c = after_force_chars.iter().find(|c| c.name == name).unwrap();
            assert!(c.total_lines <= lines + 1, "lines for {name} inflated: before={lines} after={}", c.total_lines);
        }
    });
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn clearing_analysis_cache_preserves_archive_status_and_voice_memory() {
    let dir = temp_dir("clear_preserve");
    let mut chars = vec![RoleCharacter {
        id: "c-arc".into(), name: "旧识".into(), aliases: vec![], tier: "B".into(),
        gender: "female".into(), age_group: "young_adult".into(), personality: vec![],
        voice_template: "female_cold".into(), voice: "zh-CN-XiaoxiaoNeural".into(),
        pitch: -5, rate: -6, locked: false, archived: true,
        first_chapter: 1, last_chapter: 2, dialogue_chapter_count: 1, total_lines: 2,
        last_seen_chapter: 2, dialogue_chapters: vec![1, 2],
    }];
    save_characters(&dir, &chars).unwrap();
    clear_analysis_cache_files(&dir).unwrap();
    chars = load_characters(&dir);
    assert!(chars[0].archived, "archived status must survive cache clear");
    assert_eq!(chars[0].voice, "zh-CN-XiaoxiaoNeural");
    assert!(chars[0].dialogue_chapters.is_empty());
    // Re-listening an old pre-archival chapter must NOT un-archive the character.
    commit_chapter_assignments(&dir, 1, &[speaker_ann(1, "旧识", "")], "").unwrap();
    assert!(load_characters(&dir)[0].archived);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn cancel_guard_cleans_own_generation_only_and_delivers_signal() {
    let before = inflight_cancel_count_for_test();
    {
        let (g1, rx1) = register_cancel_for_test("req-shared", "book-c1");
        assert_eq!(inflight_cancel_count_for_test(), before + 1);
        assert!(!*rx1.borrow());
        assert!(cancel_requests(Some("req-shared"), None));
        assert!(*rx1.borrow(), "watch receiver must observe cancel even while sender stays alive");

        // A second request with the same request_id replaces the entry with a newer generation.
        let (g2, _rx2) = register_cancel_for_test("req-shared", "book-c1");
        drop(g1);
        assert_eq!(
            inflight_cancel_count_for_test(),
            before + 1,
            "dropping old guard must NOT remove newer generation entry"
        );
        drop(g2);
        assert_eq!(inflight_cancel_count_for_test(), before);
    }
}

#[test]
fn preview_never_downgrades_committed_cache_or_overwrites_ai_speaker_with_local_fallback() {
    let root = temp_dir("preview_after_commit");
    let storage = Storage::new_for_test(root.clone());
    let runner: AiRunner = Arc::new(|_m, _model, _mt, _t, _lim, _count, _to| {
        Box::pin(async move {
            Ok("{\"assignments\":[{\"id\":2,\"speaker\":\"柳如烟\",\"isGeneric\":false,\"emotion\":\"cold\",\"confidence\":0.96,\"gender\":\"female\",\"ageGroup\":\"young_adult\",\"personality\":[\"清冷\"],\"importance\":\"A\",\"isNarration\":false}]}".to_string())
        })
    });
    let paragraphs = vec!["夜深了。“谁在那里？”".to_string()];
    let pieces = vec![
        piece(1, "narration", "夜深了。"),
        piece(2, "dialogue", "“谁在那里？”"),
    ];
    let make_ctx = |preview: bool, req: &str| AnalyzeContext {
        storage: storage.clone(),
        settings: settings_with_ai(),
        book_id: "book-race".to_string(),
        chapter_index: 0,
        title: "第1章".to_string(),
        paragraphs: paragraphs.clone(),
        pieces: pieces.clone(),
        narrator_voice: "zh-CN-YunjianNeural".to_string(),
        preview_only: preview,
        force: false,
        request_id: Some(req.to_string()),
        memory: BookAiMemory::default(),
    };
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        // Commit first (AI assigns 柳如烟).
        let committed = run_analysis_with_runner(make_ctx(false, "r1"), runner.clone()).await.unwrap();
        assert!(committed.committed);
        assert!(committed.segments.iter().any(|s| s.id == 2 && !s.is_narration && s.speaker_name == "柳如烟"));

        // Now a late preview arrives with a runner that FAILS AI (simulating slow/failed retry).
        // Preview must hit cache anyway; to test merge path, also run force=false preview on cache:
        let late_preview = run_analysis_with_runner(make_ctx(true, "p-late"), runner.clone()).await.unwrap();
        assert!(late_preview.committed, "preview after commit must report committed cache state");
        let seg2 = late_preview.segments.iter().find(|s| s.id == 2).unwrap();
        assert!(!seg2.is_narration, "committed AI speaker must survive late preview");

        let dir = storage.book_tts_roles_dir("book-race").unwrap();
        let cache = load_chapter_cache(&dir, 0).unwrap();
        assert!(cache.committed, "cache file on disk must stay committed=true");
    });
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn back_to_back_dialogue_without_adjacent_narration_does_not_all_inherit_distant_speaker() {
    let pieces = vec![
        piece(1, "narration", "柳如烟轻声说道。"),
        piece(2, "dialogue", "“第一句。”"),
        piece(3, "dialogue", "“第二句。”"),
        piece(4, "dialogue", "“第三句。”"),
    ];
    let anns = heuristic_assignments(&pieces, &[], 0);
    assert_eq!(anns[1].speaker, "柳如烟");
    // Lines 2 and 3 have NO adjacent narration cue; they must stay unconfident/generic
    // so AI handles them instead of assigning all 3 lines to 柳如烟.
    assert!(
        anns[2].is_generic || anns[2].confidence < 0.85 || anns[2].speaker != "柳如烟",
        "line 2 without adjacent cue must not blindly inherit speaker: {:?}",
        anns[2]
    );
}

#[test]
fn one_off_named_passersby_are_bounded_and_promoted_roles_survive_eviction() {
    let dir = temp_dir("index_cap");
    // A named character appears in 3 chapters (promotes to B in voices.json).
    for ch in [0usize, 1, 2] {
        commit_chapter_assignments(&dir, ch, &[speaker_ann(1, "常驻配角", "")], "").unwrap();
    }
    assert!(load_characters(&dir).iter().any(|c| c.name == "常驻配角" && c.tier == "B"));

    // Simulate 700 one-off named passersby across 700 chapters (never reappear).
    for ch in 3..703usize {
        let name = format!("路人{:04}", ch);
        commit_chapter_assignments(&dir, ch, &[speaker_ann(1, &name, "")], "").unwrap();
    }
    let index = load_index(&dir);
    assert!(
        index.len() <= 600,
        "unpromoted index entries must be bounded at 600, got {}",
        index.len()
    );
    // Most recently seen one-off names are kept for immediate reuse.
    assert!(index.iter().any(|e| e.name == "路人0702"));
    // Oldest one-off names got evicted, while promoted character stays in voices.json untouched.
    assert!(!index.iter().any(|e| e.name == "路人0003"));
    assert!(load_characters(&dir).iter().any(|c| c.name == "常驻配角" && c.tier == "B"));
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn template_selection_excluding_narrator_avoids_excluded_voice() {
    for narrator in [
        "zh-CN-YunxiNeural",
        "zh-CN-XiaoxiaoNeural",
        "zh-CN-YunjianNeural",
        "  zh-CN-YunxiNeural  ",
    ] {
        let clean = narrator.trim();
        let tid = select_template_id_excluding("male", "young_adult", &[], "林凡", "沉稳", narrator);
        let (_, voice, _, _) = template_defaults_excluding(&tid, narrator);
        assert_ne!(voice, clean);

        let (tpl, voice, _, _) = template_defaults_excluding("male_youth_calm", narrator);
        assert_ne!(voice, clean);
        assert_ne!(tpl, "");

        let female_tid = select_template_id_excluding("female", "young_adult", &["清冷".into()], "柳如烟", "", narrator);
        let (_, female_voice, _, _) = template_defaults_excluding(&female_tid, narrator);
        assert_ne!(female_voice, clean);
    }
}

#[test]
fn commit_and_annotations_never_assign_narrator_voice_to_roles() {
    for narrator in [
        "",
        "zh-CN-YunxiNeural",
        "zh-CN-XiaoxiaoNeural",
        "zh-CN-YunjianNeural",
    ] {
        let effective_narrator = if narrator.trim().is_empty() {
            "zh-CN-YunxiNeural"
        } else {
            narrator
        };
        let dir = temp_dir("exclude_narrator_commit");
        let raw = vec![
            RawAssignment { id: 1, speaker: "旁白".into(), is_narration: true, confidence: 1.0, ..Default::default() },
            speaker_ann(2, "林凡", "S"),
            speaker_ann(3, "柳如烟", "S"),
            speaker_ann(4, "配角甲", ""),
            speaker_ann(5, "店小二", ""),
        ];
        commit_chapter_assignments(&dir, 0, &raw, narrator).unwrap();
        let chars = load_characters(&dir);
        let index = load_index(&dir);
        assert!(chars.iter().all(|c| c.voice != effective_narrator));
        assert!(index.iter().all(|e| e.voice != effective_narrator));
        let anns = build_annotations_for_assignments(&raw, &chars, &index, 0, narrator);
        for ann in &anns {
            if ann.is_narration {
                assert_eq!(ann.voice, effective_narrator);
            } else {
                assert_ne!(ann.voice, effective_narrator, "role {} used narrator voice", ann.speaker_name);
            }
        }

        let reconciled = commit_chapter_assignments_reconciled(&dir, 0, &raw, &raw, narrator).unwrap();
        assert!(reconciled.iter().all(|c| c.voice != effective_narrator));
        let _ = std::fs::remove_dir_all(dir);
    }
}

#[test]
fn preexisting_locked_and_index_narrator_conflicts_rebind_in_preview_and_commit() {
    for narrator in ["zh-CN-YunxiNeural", "zh-CN-XiaoxiaoNeural", "zh-CN-YunjianNeural"] {
        let root = temp_dir(&format!("locked_narrator_{}", narrator.len()));
        let storage = Storage::new_for_test(root.clone());
        let dir = storage.book_tts_roles_dir("book-locked-narrator").unwrap();
        save_characters(&dir, &[RoleCharacter {
            id: "locked-1".into(), name: "锁定角色".into(), aliases: vec![], tier: "S".into(),
            gender: "female".into(), age_group: "young_adult".into(), personality: vec!["清冷".into()],
            voice_template: "female_cold".into(), voice: narrator.into(),
            pitch: -17, rate: 11, locked: true, archived: false,
            first_chapter: 0, last_chapter: 0, dialogue_chapter_count: 1, total_lines: 1,
            last_seen_chapter: 0, dialogue_chapters: vec![0],
        }]).unwrap();
        let (idx_key, _, window) = speaker_index_key("索引角色", 0, false);
        save_index(&dir, &[CharacterIndexEntry {
            key: idx_key, name: "索引角色".into(), aliases: vec![],
            gender: "male".into(), age_group: "young_adult".into(), personality: vec![],
            voice_template: "male_youth_calm".into(), voice: narrator.into(), pitch: 0, rate: 0,
            first_chapter: 0, last_chapter: 0, dialogue_chapters: vec![], windows: vec![window], total_lines: 0,
        }]).unwrap();

        let runner: AiRunner = Arc::new(|_m, _model, _mt, _t, _lim, _count, _to| {
            Box::pin(async move {
                Ok("{\"assignments\":[{\"id\":2,\"speaker\":\"锁定角色\",\"isGeneric\":false,\"emotion\":\"neutral\",\"confidence\":0.98,\"gender\":\"female\",\"ageGroup\":\"young_adult\",\"personality\":[\"清冷\"],\"importance\":\"S\",\"isNarration\":false},{\"id\":3,\"speaker\":\"索引角色\",\"isGeneric\":false,\"emotion\":\"neutral\",\"confidence\":0.98,\"gender\":\"male\",\"ageGroup\":\"young_adult\",\"personality\":[],\"importance\":\"B\",\"isNarration\":false}]}".to_string())
            })
        });
        let make_ctx = |preview: bool| AnalyzeContext {
            storage: storage.clone(),
            settings: settings_with_ai(),
            book_id: "book-locked-narrator".into(),
            chapter_index: 0,
            title: "第一章".into(),
            paragraphs: vec!["两人交谈。“第一句。”“第二句。”".into()],
            pieces: vec![
                piece(1, "narration", "两人交谈。"),
                piece(2, "dialogue", "“第一句。”"),
                piece(3, "dialogue", "“第二句。”"),
            ],
            narrator_voice: narrator.into(),
            preview_only: preview,
            force: false,
            request_id: None,
            memory: BookAiMemory::default(),
        };

        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let preview = run_analysis_with_runner(make_ctx(true), runner.clone()).await.unwrap();
            assert!(!preview.committed);
            assert!(preview.segments.iter().any(|s| s.is_narration && s.voice == narrator));
            let dialogue: Vec<_> = preview.segments.iter().filter(|s| !s.is_narration).collect();
            assert_eq!(dialogue.len(), 2);
            for seg in &dialogue {
                assert_ne!(seg.voice, narrator, "preview role {} used narrator voice", seg.speaker_name);
            }
            assert_eq!(load_characters(&dir)[0].voice, narrator, "preview must not write voices.json");

            let committed = run_analysis_with_runner(make_ctx(false), runner.clone()).await.unwrap();
            assert!(committed.committed);
            for seg in committed.segments.iter().filter(|s| !s.is_narration) {
                assert_ne!(seg.voice, narrator);
            }
            for seg in committed.segments.iter().filter(|s| s.is_narration) {
                assert_eq!(seg.voice, narrator);
            }
            let disk_chars = load_characters(&dir);
            let locked = disk_chars.iter().find(|c| c.name == "锁定角色").unwrap();
            assert!(locked.locked);
            assert_ne!(locked.voice, narrator);
            assert_eq!((locked.pitch, locked.rate), (-17, 11));
            assert!(disk_chars.iter().all(|c| c.voice != narrator));
            assert!(load_index(&dir).iter().all(|e| e.voice != narrator));
        });
        let _ = std::fs::remove_dir_all(root);
    }
}

#[test]
fn speaker_rules_prefer_preposition_subject_over_object() {
    let known = vec!["林凡".to_string(), "柳如烟".to_string()];

    let hit_a = extract_speaker_from_narration("林凡对柳如烟说：", &known, true).unwrap();
    assert_eq!(hit_a.0, "林凡");
    assert!((hit_a.1 - 0.96).abs() < f32::EPSILON);

    let known_chars = vec![
        RoleCharacter {
            id: "c-lf".into(),
            name: "林凡".into(),
            tier: "S".into(),
            first_chapter: 0,
            last_chapter: 0,
            ..Default::default()
        },
        RoleCharacter {
            id: "c-lry".into(),
            name: "柳如烟".into(),
            tier: "S".into(),
            gender: "female".into(),
            first_chapter: 0,
            last_chapter: 0,
            ..Default::default()
        },
    ];
    let pieces_a = vec![
        piece(1, "narration", "林凡对柳如烟说："),
        piece(2, "dialogue", "“你先走。”"),
    ];
    let anns_a = heuristic_assignments(&pieces_a, &known_chars, 0);
    assert_eq!(anns_a[1].speaker, "林凡");
    assert!((anns_a[1].confidence - 0.96).abs() < f32::EPSILON);

    let hit_b = extract_speaker_from_narration("柳如烟向林凡问道：“你要去哪？”", &known, true).unwrap();
    assert_eq!(hit_b.0, "柳如烟");
    assert!(hit_b.1 >= 0.85);

    let pieces_b = vec![piece(1, "dialogue", "柳如烟向林凡问道：“你要去哪？”")];
    let anns_b = heuristic_assignments(&pieces_b, &known_chars, 0);
    assert_eq!(anns_b[0].speaker, "柳如烟");
    assert!(anns_b[0].confidence >= 0.85);

    let unknown_prep = extract_speaker_from_narration(
        "王管事向赵掌柜低声说道：“……”",
        &[],
        true,
    )
    .unwrap();
    assert_eq!(unknown_prep.0, "王管事", "got {}", unknown_prep.0);
    assert!(unknown_prep.1 < 0.85);

    // End-to-end: with 林凡、柳如烟 known in memory, 用例 A must resolve locally without AI.
    let root = temp_dir("case_a_no_ai");
    let storage = Storage::new_for_test(root.clone());
    let calls = Arc::new(AtomicUsize::new(0));
    let calls_c = calls.clone();
    let runner: AiRunner = Arc::new(move |_m, _model, _mt, _t, _lim, _count, _to| {
        let c = calls_c.clone();
        Box::pin(async move {
            c.fetch_add(1, Ordering::SeqCst);
            Ok("{}".to_string())
        })
    });
    let ctx = AnalyzeContext {
        storage,
        settings: settings_with_ai(),
        book_id: "book-case-a".into(),
        chapter_index: 0,
        title: "第一章".into(),
        paragraphs: vec!["林凡对柳如烟说：“你先走。”".into()],
        pieces: pieces_a,
        narrator_voice: "zh-CN-YunjianNeural".into(),
        preview_only: false,
        force: false,
        request_id: None,
        memory: BookAiMemory {
            characters: vec![
                crate::models::MemoryCharacter {
                    name: "林凡".into(),
                    first_chapter: 0,
                    last_chapter: 0,
                    ..Default::default()
                },
                crate::models::MemoryCharacter {
                    name: "柳如烟".into(),
                    first_chapter: 0,
                    last_chapter: 0,
                    ..Default::default()
                },
            ],
            ..Default::default()
        },
    };
    let rt = tokio::runtime::Runtime::new().unwrap();
    let res = rt.block_on(run_analysis_with_runner(ctx, runner)).unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 0, "高置信度已知人物不应送 AI");
    assert!(res.segments.iter().any(|s| s.id == 2 && s.speaker_name == "林凡"));
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn dialogue_narration_dialogue_does_not_reuse_consumed_narration() {
    let known_chars = vec![RoleCharacter {
        id: "c-linfan".into(),
        name: "林凡".into(),
        tier: "S".into(),
        first_chapter: 0,
        last_chapter: 0,
        ..Default::default()
    }];
    let pieces = vec![
        piece(1, "dialogue", "“你先走。”"),
        piece(2, "narration", "林凡说道。"),
        piece(3, "dialogue", "“那你呢？”"),
    ];
    let anns = heuristic_assignments(&pieces, &known_chars, 0);
    assert_eq!(anns[0].speaker, "林凡");
    assert!(anns[0].confidence >= 0.85);
    assert!(
        anns[2].confidence < 0.85 || anns[2].is_generic || anns[2].speaker != "林凡",
        "D3 must not inherit speaker from consumed middle narration: {:?}",
        anns[2]
    );

    let root = temp_dir("dnd_ai_handoff");
    let storage = Storage::new_for_test(root.clone());
    let dir = storage.book_tts_roles_dir("book-dnd").unwrap();
    save_characters(&dir, &known_chars).unwrap();

    let seen_prompts = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let seen_c = seen_prompts.clone();
    let runner: AiRunner = Arc::new(move |messages, _m, _mt, _t, _lim, _count, _to| {
        let prompt = messages
            .iter()
            .find(|t| t.role == "user")
            .map(|t| t.content.clone())
            .unwrap_or_default();
        seen_c.lock().unwrap().push(prompt.clone());
        Box::pin(async move {
            assert!(prompt.contains("[id=3] D*"), "D3 should be marked as AI target:\n{prompt}");
            assert!(!prompt.contains("[id=1] D*"), "D1 is locally resolved and should not be D*");
            Ok("{\"assignments\":[{\"id\":3,\"speaker\":\"柳如烟\",\"isGeneric\":false,\"emotion\":\"surprised\",\"confidence\":0.93,\"gender\":\"female\",\"ageGroup\":\"young_adult\",\"personality\":[],\"importance\":\"A\",\"isNarration\":false}]}".to_string())
        })
    });
    let ctx = AnalyzeContext {
        storage,
        settings: settings_with_ai(),
        book_id: "book-dnd".to_string(),
        chapter_index: 0,
        title: "第一章".to_string(),
        paragraphs: vec!["“你先走。”林凡说道。“那你呢？”".to_string()],
        pieces,
        narrator_voice: "zh-CN-YunjianNeural".into(),
        preview_only: false,
        force: false,
        request_id: None,
        memory: BookAiMemory {
            characters: vec![
                crate::models::MemoryCharacter {
                    name: "林凡".into(),
                    first_chapter: 0,
                    last_chapter: 0,
                    ..Default::default()
                },
                crate::models::MemoryCharacter {
                    name: "柳如烟".into(),
                    first_chapter: 0,
                    last_chapter: 0,
                    ..Default::default()
                },
            ],
            ..Default::default()
        },
    };
    let rt = tokio::runtime::Runtime::new().unwrap();
    let res = rt.block_on(run_analysis_with_runner(ctx, runner)).unwrap();
    assert_eq!(seen_prompts.lock().unwrap().len(), 1);
    let s1 = res.segments.iter().find(|s| s.id == 1).unwrap();
    let s3 = res.segments.iter().find(|s| s.id == 3).unwrap();
    assert_eq!(s1.speaker_name, "林凡");
    assert!(!s3.is_narration);
    assert_eq!(s3.speaker_name, "柳如烟");
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn candidate_context_orders_recently_seen_over_distant_high_tier() {
    let chars = vec![
        RoleCharacter {
            id: "char-b".into(),
            name: "乙配".into(),
            tier: "B".into(),
            gender: "male".into(),
            first_chapter: 0,
            last_chapter: 59,
            dialogue_chapter_count: 3,
            ..Default::default()
        },
        RoleCharacter {
            id: "char-a".into(),
            name: "甲尊".into(),
            tier: "A".into(),
            gender: "male".into(),
            first_chapter: 0,
            last_chapter: 20,
            dialogue_chapter_count: 20,
            ..Default::default()
        },
        RoleCharacter {
            id: "char-here".into(),
            name: "本章人".into(),
            tier: "C".into(),
            gender: "female".into(),
            first_chapter: 0,
            last_chapter: 60,
            ..Default::default()
        },
    ];
    let out = select_candidate_context(
        &chars,
        &[],
        &BookAiMemory::default(),
        "本章人出现在这里。",
        60,
    );
    let pos_here = out.iter().position(|s| s.starts_with("本章人（ID:char-here")).unwrap();
    let pos_b = out.iter().position(|s| s.starts_with("乙配（ID:char-b")).unwrap();
    let pos_a = out.iter().position(|s| s.starts_with("甲尊（ID:char-a")).unwrap();
    assert!(pos_here < pos_b && pos_b < pos_a, "unexpected order: {out:?}");
    assert!(out[pos_here].contains("本章出场"));
    assert!(out[pos_b].contains("最近出场:第59章(距本章1章)"), "{}", out[pos_b]);
    assert!(out[pos_a].contains("最近出场:第20章(距本章40章)"), "{}", out[pos_a]);
}

#[test]
fn unresolved_cache_retries_failed_ai_then_hits_complete_cache() {
    let root = temp_dir("unresolved_retry");
    let storage = Storage::new_for_test(root.clone());
    let calls = Arc::new(AtomicUsize::new(0));
    let calls_c = calls.clone();
    let runner: AiRunner = Arc::new(move |_m, _model, _mt, _t, _lim, _count, _to| {
        let n = calls_c.fetch_add(1, Ordering::SeqCst);
        Box::pin(async move {
            if n == 0 {
                Err("模拟 AI 首次超时".to_string())
            } else {
                Ok("{\"assignments\":[{\"id\":2,\"speaker\":\"柳如烟\",\"isGeneric\":false,\"emotion\":\"cold\",\"confidence\":0.95,\"gender\":\"female\",\"ageGroup\":\"young_adult\",\"personality\":[\"清冷\"],\"importance\":\"S\",\"isNarration\":false}]}".to_string())
            }
        })
    });
    let pieces = vec![
        piece(1, "narration", "夜风掠过庭院。"),
        piece(2, "dialogue", "“谁在那里？”"),
    ];
    let make_ctx = || AnalyzeContext {
        storage: storage.clone(),
        settings: settings_with_ai(),
        book_id: "book-unresolved".to_string(),
        chapter_index: 0,
        title: "第一章".to_string(),
        paragraphs: vec!["夜风掠过庭院。“谁在那里？”".to_string()],
        pieces: pieces.clone(),
        narrator_voice: "zh-CN-YunjianNeural".into(),
        preview_only: false,
        force: false,
        request_id: None,
        memory: BookAiMemory::default(),
    };
    let dir = storage.book_tts_roles_dir("book-unresolved").unwrap();
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        let first = run_analysis_with_runner(make_ctx(), runner.clone()).await.unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert!(first.segments.iter().any(|s| s.id == 2 && !s.is_narration));
        let cache1 = load_chapter_cache(&dir, 0).unwrap();
        assert_eq!(cache1.unresolved_ids, vec![2]);

        let second = run_analysis_with_runner(make_ctx(), runner.clone()).await.unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 2, "unresolved cache must trigger AI retry");
        assert!(second.segments.iter().any(|s| s.id == 2 && s.speaker_name == "柳如烟"));
        let cache2 = load_chapter_cache(&dir, 0).unwrap();
        assert!(cache2.unresolved_ids.is_empty());

        let third = run_analysis_with_runner(make_ctx(), runner.clone()).await.unwrap();
        assert!(third.from_cache);
        assert_eq!(calls.load(Ordering::SeqCst), 2, "complete cache must skip AI");
    });
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn local_high_confidence_and_narration_are_not_recorded_in_unresolved_ids() {
    let root = temp_dir("no_unresolved_on_local");
    let storage = Storage::new_for_test(root.clone());
    let dir = storage.book_tts_roles_dir("book-local-only").unwrap();
    save_characters(
        &dir,
        &[RoleCharacter {
            id: "c-lf".into(),
            name: "林凡".into(),
            tier: "S".into(),
            first_chapter: 0,
            last_chapter: 0,
            ..Default::default()
        }],
    )
    .unwrap();
    let runner: AiRunner = Arc::new(|_m, _model, _mt, _t, _lim, _count, _to| {
        Box::pin(async move { Err("network down".to_string()) })
    });
    let ctx = AnalyzeContext {
        storage,
        settings: settings_with_ai(),
        book_id: "book-local-only".into(),
        chapter_index: 0,
        title: "第一章".into(),
        paragraphs: vec!["林凡说道：“我没事。”".into()],
        pieces: vec![
            piece(1, "narration", "林凡说道："),
            piece(2, "dialogue", "“我没事。”"),
        ],
        narrator_voice: "zh-CN-YunjianNeural".into(),
        preview_only: false,
        force: false,
        request_id: None,
        memory: BookAiMemory::default(),
    };
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(run_analysis_with_runner(ctx, runner)).unwrap();
    let cache = load_chapter_cache(&dir, 0).unwrap();
    assert!(cache.unresolved_ids.is_empty(), "{:?}", cache.unresolved_ids);
    let legacy: super::types::ChapterAnalysisCache = serde_json::from_str(
        "{\"bookId\":\"b\",\"chapterIndex\":0,\"contentHash\":\"h\",\"committed\":true,\"rawAssignments\":[],\"analyzedAt\":\"\"}",
    )
    .unwrap();
    assert!(legacy.unresolved_ids.is_empty());
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn garbage_ai_reply_is_marked_unresolved_and_retried_until_resolved() {
    let root = temp_dir("garbage_retry");
    let storage = Storage::new_for_test(root.clone());
    let calls = Arc::new(AtomicUsize::new(0));
    let calls_c = calls.clone();
    let runner: AiRunner = Arc::new(move |_m, _model, _mt, _t, _lim, _count, _to| {
        let n = calls_c.fetch_add(1, Ordering::SeqCst);
        Box::pin(async move {
            if n == 0 {
                Ok("抱歉，我无法分析这段文字。".to_string())
            } else {
                Ok("{\"assignments\":[{\"id\":2,\"speaker\":\"林凡\",\"isGeneric\":false,\"emotion\":\"neutral\",\"confidence\":0.92,\"gender\":\"male\",\"ageGroup\":\"young_adult\",\"personality\":[],\"importance\":\"S\",\"isNarration\":false}]}".to_string())
            }
        })
    });
    let make_ctx = || AnalyzeContext {
        storage: storage.clone(),
        settings: settings_with_ai(),
        book_id: "book-garbage".to_string(),
        chapter_index: 0,
        title: "第一章".to_string(),
        paragraphs: vec!["风停了。“你听见了吗？”".to_string()],
        pieces: vec![
            piece(1, "narration", "风停了。"),
            piece(2, "dialogue", "“你听见了吗？”"),
        ],
        narrator_voice: "zh-CN-YunjianNeural".into(),
        preview_only: false,
        force: false,
        request_id: None,
        memory: BookAiMemory::default(),
    };
    let dir = storage.book_tts_roles_dir("book-garbage").unwrap();
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        let first = run_analysis_with_runner(make_ctx(), runner.clone()).await.unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert_eq!(load_chapter_cache(&dir, 0).unwrap().unresolved_ids, vec![2]);
        let _ = first;

        let second = run_analysis_with_runner(make_ctx(), runner.clone()).await.unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert!(second.segments.iter().any(|s| s.id == 2 && s.speaker_name == "林凡"));
        assert!(load_chapter_cache(&dir, 0).unwrap().unresolved_ids.is_empty());

        let third = run_analysis_with_runner(make_ctx(), runner.clone()).await.unwrap();
        assert!(third.from_cache);
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    });
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn scene_memory_and_knowledge_context_flow_into_next_batch_prompt() {
    let root = temp_dir("scene_memory");
    let storage = Storage::new_for_test(root.clone());
    let prompts = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let prompts_c = prompts.clone();
    let runner: AiRunner = Arc::new(move |messages, _m, _mt, _t, _lim, _count, _to| {
        let prompt = messages
            .iter()
            .find(|t| t.role == "user")
            .map(|t| t.content.clone())
            .unwrap_or_default();
        prompts_c.lock().unwrap().push(prompt.clone());
        Box::pin(async move {
            Ok("{\"assignments\":[{\"id\":1,\"speaker\":\"林凡\",\"confidence\":0.95,\"isNarration\":false},{\"id\":100,\"speaker\":\"柳如烟\",\"confidence\":0.95,\"isNarration\":false}]}".to_string())
        })
    });
    let mut settings = settings_with_ai();
    settings.ai_max_context_chars = 2000;
    let mut pieces = Vec::new();
    for i in 0..40usize {
        pieces.push(piece(i + 1, "dialogue", &format!("“第{}句无署名对白，用来撑大上下文预算测试跨批次场景记忆传递效果。”", i + 1)));
    }
    let paragraphs = vec![pieces.iter().map(|p| p.text.as_str()).collect::<Vec<_>>().join("")];
    let ctx = AnalyzeContext {
        storage,
        settings,
        book_id: "book-scene".into(),
        chapter_index: 0,
        title: "第一章".into(),
        paragraphs,
        pieces,
        narrator_voice: "zh-CN-YunjianNeural".into(),
        preview_only: true,
        force: false,
        request_id: None,
        memory: BookAiMemory::default(),
    };
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(run_analysis_with_runner(ctx, runner)).unwrap();
    let captured = prompts.lock().unwrap();
    assert!(captured.len() >= 2, "expected multiple batches, got {}", captured.len());
    assert!(captured[0].contains("【任务】"));
    assert!(captured[1].contains("上一批说话顺序："), "{}", captured[1]);
    assert!(captured[1].contains("林凡"), "{}", captured[1]);
    assert!(captured[1].contains("同一场景连续对话中若未指明说话人"), "{}", captured[1]);
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn knowledge_tier_alignment_and_voice_write_back_roundtrip() {
    use super::{get_characters_with_storage, update_character_voice_with_storage};

    let root = temp_dir("kb_sync");
    let storage = Storage::new_for_test(root.clone());
    let book_id = "book-sync";
    let dir = storage.book_tts_roles_dir(book_id).unwrap();
    save_characters(
        &dir,
        &[
            RoleCharacter {
                id: "shared-1".into(),
                name: "林凡".into(),
                tier: "B".into(),
                gender: "male".into(),
                first_chapter: 0,
                last_chapter: 0,
                ..Default::default()
            },
            RoleCharacter {
                id: "shared-2".into(),
                name: "柳如烟".into(),
                tier: "B".into(),
                gender: "female".into(),
                first_chapter: 0,
                last_chapter: 0,
                ..Default::default()
            },
        ],
    )
    .unwrap();
    let kb_path = storage.book_knowledge_path(book_id).unwrap();
    std::fs::create_dir_all(kb_path.parent().unwrap()).unwrap();
    write_text_atomic(
        &kb_path,
        &serde_json::to_string_pretty(&serde_json::json!({
            "version": 2,
            "bookId": book_id,
            "revision": 7,
            "updatedAt": "2026-01-01T00:00:00+08:00",
            "characters": [
                { "id": "shared-1", "tier": "A", "tierLocked": false, "manualOverride": false, "voiceId": "shared-1" },
                { "id": "shared-2", "tier": "S", "tierLocked": true, "manualOverride": false, "voiceId": "shared-2" }
            ]
        }))
        .unwrap(),
    )
    .unwrap();

    let listed = get_characters_with_storage(&storage, book_id.into(), None, None, None, None, None).unwrap();
    let c1 = listed.characters.iter().find(|c| c.id == "shared-1").unwrap();
    let c2 = listed.characters.iter().find(|c| c.id == "shared-2").unwrap();
    assert_eq!(c1.tier, "B", "unlocked knowledge tier must not override voices.json");
    assert_eq!(c2.tier, "S", "tierLocked knowledge tier must override voices.json");

    let updated = update_character_voice_with_storage(
        &storage,
        book_id.to_string(),
        Some("shared-1".to_string()),
        None,
        "zh-CN-XiaoyiNeural".to_string(),
        4,
        6,
        Some("male_youth_calm".to_string()),
        Some(true),
        Some("A".to_string()),
        None,
    )
    .unwrap();
    assert_eq!(updated.voice, "zh-CN-XiaoyiNeural");
    assert_eq!(updated.tier, "A");

    let kb_after: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&kb_path).unwrap()).unwrap();
    assert_eq!(kb_after["revision"].as_u64(), Some(8));
    assert_ne!(kb_after["updatedAt"].as_str(), Some("2026-01-01T00:00:00+08:00"));
    let ch1 = &kb_after["characters"][0];
    assert_eq!(ch1["voiceId"].as_str(), Some("shared-1"));
    assert_eq!(ch1["tier"].as_str(), Some("A"));
    assert_eq!(ch1["tierLocked"].as_bool(), Some(true));

    let listed_after = get_characters_with_storage(&storage, book_id.into(), None, None, None, None, None).unwrap();
    assert_eq!(
        listed_after.characters.iter().find(|c| c.id == "shared-1").unwrap().tier,
        "A"
    );
    let _ = std::fs::remove_dir_all(root);
}

