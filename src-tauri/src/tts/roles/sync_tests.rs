use std::fs;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use crate::ai::knowledge;
use crate::models::{AiChatTurn, AppSettings, ChapterContent, UpdateCharacterRequest};
use crate::storage::Storage;

use super::super::analyze::{run_analysis_with_runner, AiRunner, AnalyzeContext};
use super::super::store::{load_chapter_cache, load_characters, save_chapter_cache, save_characters};
use super::super::types::{ChapterAnalysisCache, RawAssignment, RoleCharacter, TtsAnalyzeInputPiece};
use super::collect_legacy_role_seeds;

fn temp_storage(tag: &str) -> (std::path::PathBuf, Storage, String) {
    static SEQ: AtomicUsize = AtomicUsize::new(1);
    let n = SEQ.fetch_add(1, Ordering::Relaxed);
    let root = std::env::temp_dir().join(format!(
        "reader_sync_test_{}_{}_{}",
        tag,
        std::process::id(),
        n
    ));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    let storage = Storage::new_for_test(root.clone());
    let book_id = format!("syncbook{}", n);
    (root, storage, book_id)
}

fn save_text_chapter(storage: &Storage, book_id: &str, idx: usize, paragraphs: Vec<&str>) {
    let ch = ChapterContent {
        book_id: book_id.to_string(),
        chapter_index: idx,
        title: format!("第{}章", idx + 1),
        paragraphs: paragraphs.into_iter().map(str::to_string).collect(),
        raw_char_count: 100,
        cleaned_ads_count: 0,
        from_cache: true,
    };
    storage.save_cached_chapter(&ch).unwrap();
}

fn make_ctx(
    storage: &Storage,
    book_id: &str,
    chapter_index: usize,
    preview_only: bool,
    paragraphs: &[&str],
) -> AnalyzeContext {
    let pieces = paragraphs
        .iter()
        .enumerate()
        .map(|(i, text)| {
            let is_d = text.contains('“');
            TtsAnalyzeInputPiece {
                id: i + 1,
                text: text.to_string(),
                para_index: i,
                kind: if is_d { "dialogue" } else { "narration" }.to_string(),
            }
        })
        .collect();
    AnalyzeContext {
        storage: storage.clone(),
        settings: {
            let mut s = AppSettings::default();
            s.ai_base_url = "https://example.com/v1".into();
            s.ai_model = "test-model".into();
            s
        },
        book_id: book_id.to_string(),
        chapter_index,
        title: format!("第{}章", chapter_index + 1),
        paragraphs: paragraphs.iter().map(|s| s.to_string()).collect(),
        pieces,
        narrator_voice: "zh-CN-YunxiNeural".into(),
        preview_only,
        force: false,
        request_id: None,
        memory: storage.load_book_ai_memory(book_id),
    }
}

#[test]
fn legacy_voices_index_and_chapter_caches_all_preserved_in_character_book() {
    let (root, storage, bid) = temp_storage("preserve");
    let dir = storage.book_tts_roles_dir(&bid).unwrap();
    fs::create_dir_all(&dir).unwrap();

    save_characters(
        &dir,
        &[RoleCharacter {
            id: "voice_old_liu".into(),
            name: "柳如烟".into(),
            aliases: vec!["烟儿".into()],
            tier: "B".into(),
            gender: "female".into(),
            age_group: "young_adult".into(),
            personality: vec!["清冷".into()],
            voice_template: "female_gentle".into(),
            voice: "zh-CN-XiaoyiNeural".into(),
            pitch: 9,
            rate: -5,
            locked: true,
            archived: true,
            first_chapter: 0,
            last_chapter: 4,
            dialogue_chapter_count: 3,
            total_lines: 12,
            last_seen_chapter: 4,
            dialogue_chapters: vec![0, 2, 4],
        }],
    )
    .unwrap();

    fs::write(
        dir.join("character-index.json"),
        serde_json::json!({
            "version": 1,
            "entries": [{
                "key": "name:沈青禾",
                "name": "沈青禾",
                "gender": "female",
                "ageGroup": "young_adult",
                "voiceTemplate": "female_gentle",
                "voice": "zh-CN-XiaoxiaoNeural",
                "firstChapter": 1,
                "lastChapter": 3,
                "dialogueChapters": [1, 3],
                "totalLines": 4
            }]
        })
        .to_string(),
    )
    .unwrap();

    let ch_dir = dir.join("chapters");
    fs::create_dir_all(&ch_dir).unwrap();
    save_chapter_cache(
        &dir,
        &ChapterAnalysisCache {
            book_id: bid.clone(),
            chapter_index: 7,
            content_hash: "hash7".into(),
            committed: true,
            raw_assignments: vec![RawAssignment {
                id: 1,
                speaker: "顾长风".into(),
                is_generic: false,
                emotion: "neutral".into(),
                confidence: 0.95,
                gender: "male".into(),
                age_group: "middle_aged".into(),
                personality: vec!["豪爽".into()],
                importance: "B".into(),
                is_narration: false,
            }],
            analyzed_at: "2026-01-01T00:00:00Z".into(),
            unresolved_ids: vec![],
            dirty_role_names: vec![],
        },
    )
    .unwrap();

    let seeds = collect_legacy_role_seeds(&storage, &bid);
    assert_eq!(seeds.len(), 3, "voices + index + cache-only speaker all collected");

    let kb = knowledge::load_knowledge(&storage, &bid);
    assert_eq!(kb.characters.len(), 3);
    let liu = kb.characters.iter().find(|c| c.name == "柳如烟").unwrap();
    assert_eq!(liu.id, "voice_old_liu");
    assert!(liu.archived, "legacy archived voice role stays archived");
    assert_eq!(liu.dialogue_chapters, vec![0, 2, 4]);
    let saved_voices = load_characters(&dir);
    assert!(saved_voices.iter().any(|c| c.name == "柳如烟" && c.locked && c.voice == "zh-CN-XiaoyiNeural"));

    let detail = knowledge::get_character_detail(&storage, &bid, "voice_old_liu", 10).unwrap();
    assert_eq!(detail.voice.unwrap().voice, "zh-CN-XiaoyiNeural");

    let shen = kb.characters.iter().find(|c| c.name == "沈青禾").unwrap();
    assert!(shen.archived);
    assert_eq!(shen.tier, "C");
    assert!(shen.dialogue_chapters.contains(&1) && shen.dialogue_chapters.contains(&3));
    let gu = kb.characters.iter().find(|c| c.name == "顾长风").unwrap();
    assert!(gu.dialogue_chapters.contains(&7));

    let archived_list = knowledge::list_characters(&storage, &bid, 10, Some("archived"), None, None);
    assert_eq!(archived_list.characters.len(), 3);
    let searched_arch = knowledge::list_characters(&storage, &bid, 10, Some("all"), Some("沈青禾"), None);
    assert_eq!(searched_arch.characters.len(), 1);

    // TTS characters endpoint search must find archived roles even when query is non-empty
    let tts_search = crate::tts::roles::get_characters_with_storage(&storage, bid.clone(), None, Some(false), Some("沈青禾".into()), None, None).unwrap();
    assert_eq!(tts_search.characters.len(), 1, "tts_get_characters search finds archived legacy role");
    assert!(tts_search.characters[0].archived);

    let kb2 = knowledge::load_knowledge(&storage, &bid);
    assert_eq!(kb2.characters.len(), 3);
    assert_eq!(kb2.revision, kb.revision, "repeat load is idempotent and does not bump revision endlessly");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn promoting_archived_role_syncs_heard_caches_and_reruns_ai_on_relisten() {
    let (root, storage, bid) = temp_storage("promote_relisten");
    let ch_paras = vec!["“你走。”柳如烟说道。", "顾长风冷笑一声。", "“此事与我无关。”他说道。"];
    save_text_chapter(&storage, &bid, 0, ch_paras.to_vec());

    let dir = storage.book_tts_roles_dir(&bid).unwrap();
    fs::create_dir_all(&dir).unwrap();
    save_characters(
        &dir,
        &[RoleCharacter {
            id: "voice_liu".into(),
            name: "柳如烟".into(),
            tier: "A".into(),
            gender: "female".into(),
            voice: "zh-CN-XiaoyiNeural".into(),
            voice_template: "female_gentle".into(),
            first_chapter: 0,
            last_chapter: 0,
            dialogue_chapter_count: 1,
            dialogue_chapters: vec![0],
            total_lines: 1,
            ..RoleCharacter::default()
        }],
    )
    .unwrap();

    let calls = Arc::new(AtomicUsize::new(0));
    let calls_clone = calls.clone();
    let runner: AiRunner = Arc::new(move |messages: Vec<AiChatTurn>, _m, _mt, _t, _dl, _cl, _to| {
        let n = calls_clone.fetch_add(1, Ordering::SeqCst);
        let last_user = messages.iter().filter(|m| m.role == "user").last().map(|m| m.content.clone()).unwrap_or_default();
        let prompt_has_gu = last_user.contains("顾长风");
        Box::pin(async move {
            if n == 0 {
                Ok(r#"{"assignments":[{"id":1,"speaker":"柳如烟","gender":"female","confidence":0.95,"importance":"A"}]}"#.to_string())
            } else {
                assert!(prompt_has_gu, "re-listen prompt must include newly promoted character 顾长风");
                Ok(r#"{"assignments":[{"id":1,"speaker":"柳如烟","gender":"female","confidence":0.96,"importance":"A"},{"id":3,"speaker":"顾长风","gender":"male","confidence":0.95,"importance":"B"}]}"#.to_string())
            }
        })
    });

    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    rt.block_on(async {
        let r1 = run_analysis_with_runner(
            make_ctx(&storage, &bid, 0, false, &ch_paras),
            runner.clone(),
        )
        .await
        .unwrap();
        assert!(r1.committed);
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    });

    knowledge::update_knowledge(&storage, &bid, |kb| {
        kb.characters.push(crate::models::CharacterProfile {
            id: "gu_c".into(),
            name: "顾长风".into(),
            tier: "C".into(),
            gender: "male".into(),
            first_chapter: 0,
            last_chapter: 0,
            archived: true,
            voice_id: Some("gu_c".into()),
            ..crate::models::CharacterProfile::default()
        });
        Ok(())
    }).unwrap();

    let detail = knowledge::update_character(
        &storage,
        &UpdateCharacterRequest {
            book_id: bid.clone(),
            character_id: "gu_c".into(),
            current_chapter: Some(0),
            tier: Some("B".into()),
            archived: Some(false),
            ..UpdateCharacterRequest::default()
        },
    ).unwrap();
    assert!(!detail.profile.archived);
    assert_eq!(detail.profile.tier, "B");

    let voices_after = load_characters(&dir);
    let gu_voice = voices_after.iter().find(|c| c.name == "顾长风").expect("顾长风 must appear in voices.json after promotion");
    assert_eq!(gu_voice.tier, "B");
    assert!(!gu_voice.archived);
    assert_ne!(gu_voice.voice, "zh-CN-YunxiNeural");

    let cache_marked = load_chapter_cache(&dir, 0).unwrap();
    assert!(!cache_marked.dirty_role_names.is_empty(), "chapter cache must be marked dirty for reanalysis");

    rt.block_on(async {
        let prev = run_analysis_with_runner(
            make_ctx(&storage, &bid, 0, true, &ch_paras),
            runner.clone(),
        ).await.unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 2, "dirty preview re-runs AI once with promoted character context");
        let gu_seg = prev.segments.iter().find(|s| s.speaker_name == "顾长风");
        assert!(gu_seg.is_some(), "preview segment 3 assigned to 顾长风");
        assert!(!gu_seg.unwrap().is_narration);
    });
    assert!(load_chapter_cache(&dir, 0).unwrap().dirty_role_names.is_empty(), "dirty cleared after fresh preview analysis");

    rt.block_on(async {
        let re = run_analysis_with_runner(
            make_ctx(&storage, &bid, 0, false, &ch_paras),
            runner.clone(),
        ).await.unwrap();
        assert!(re.committed);
        assert!(re.from_cache, "commit after preview reuses fresh cache");
        assert_eq!(calls.load(Ordering::SeqCst), 2, "commit reuses preview cache with 0 extra AI calls");
        let gu_seg = re.segments.iter().find(|s| s.speaker_name == "顾长风");
        assert!(gu_seg.is_some(), "segment 3 now spoken by 顾长风");
        assert!(!gu_seg.unwrap().is_narration);
    });
    let after_cache = load_chapter_cache(&dir, 0).unwrap();
    assert!(after_cache.dirty_role_names.is_empty(), "dirty flag cleared after re-listen");

    rt.block_on(async {
        let cached_re = run_analysis_with_runner(
            make_ctx(&storage, &bid, 0, false, &ch_paras),
            runner.clone(),
        ).await.unwrap();
        assert!(cached_re.from_cache);
        assert_eq!(calls.load(Ordering::SeqCst), 2, "re-listen after refresh uses new cache with 0 extra AI calls");
    });
    let _ = fs::remove_dir_all(root);
}
