//! V2 伴读系统跨模块集成测试（知识库 ↔ 音色 ↔ 重建备份回滚 ↔ 防剧透）。
//! 全部使用临时目录本地读写，不发起任何网络或 AI 请求。

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

use crate::ai::knowledge;
use crate::ai::rebuild;
use crate::models::*;
use crate::storage::Storage;

static SEQ: AtomicUsize = AtomicUsize::new(1);

fn temp_storage(tag: &str) -> (PathBuf, Storage, String) {
    let n = SEQ.fetch_add(1, Ordering::Relaxed);
    let root = std::env::temp_dir().join(format!(
        "reader_v2_integration_{}_{}_{}",
        tag,
        std::process::id(),
        n
    ));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    let storage = Storage::new_for_test(root.clone());
    let book_id = format!("itestbook{}", n);
    (root, storage, book_id)
}

fn save_voice_entry(storage: &Storage, book_id: &str, id: &str, name: &str, voice: &str, tier: &str) {
    let dir = storage.book_tts_roles_dir(book_id).unwrap();
    fs::create_dir_all(&dir).unwrap();
    let payload = serde_json::json!({
        "version": 1,
        "characters": [{
            "id": id,
            "name": name,
            "aliases": [],
            "tier": tier,
            "gender": "female",
            "ageGroup": "young_adult",
            "personality": ["清冷"],
            "voiceTemplate": "female_cold",
            "voice": voice,
            "pitch": -2,
            "rate": 0,
            "locked": true,
            "archived": false,
            "firstChapter": 0,
            "lastChapter": 10,
            "dialogueChapterCount": 4,
            "totalLines": 30,
            "lastSeenChapter": 10,
            "dialogueChapters": [0, 2, 6, 10]
        }]
    });
    storage
        .write_json_atomic_public(&dir.join("voices.json"), &payload)
        .unwrap();
}

#[test]
fn character_and_voice_share_unified_id_after_migration() {
    let (root, storage, bid) = temp_storage("unified_id");
    save_voice_entry(&storage, &bid, "role_liu_001", "柳如烟", "zh-CN-XiaoxiaoNeural", "A");

    let kb = knowledge::load_knowledge(&storage, &bid);
    let matched = kb
        .characters
        .iter()
        .find(|c| c.name == "柳如烟")
        .expect("柳如烟应从 voices.json 免费迁移进人物志");
    assert_eq!(
        matched.id, "role_liu_001",
        "命中已有 voices.json 角色时必须沿用其 id 作为人物志主键"
    );
    assert_eq!(matched.voice_id.as_deref(), Some("role_liu_001"));

    let detail = knowledge::get_character_detail(&storage, &bid, "role_liu_001", 10)
        .expect("应能按统一 id 获取人物详情");
    assert_eq!(detail.profile.name, "柳如烟");
    if let Some(v) = &detail.voice {
        assert_eq!(v.voice, "zh-CN-XiaoxiaoNeural");
    }

    let _ = fs::remove_dir_all(root);
}

#[test]
fn rebuild_backup_and_rollback_restores_files() {
    let (root, storage, bid) = temp_storage("rollback");
    let mut mem = storage.load_book_ai_memory(&bid);
    mem.chapters.insert(
        0,
        ChapterMemoryEntry {
            chapter_index: 0,
            chapter_title: "第一章 起点".to_string(),
            summary: "原始摘要：主角尚未拜师".to_string(),
            key_events: vec!["原始事件".to_string()],
            characters_mentioned: vec!["林凡".to_string()],
            updated_at: "2026-01-01T00:00:00+08:00".to_string(),
        },
    );
    storage.save_book_ai_memory(&mem).unwrap();

    let mut kb = knowledge::load_knowledge(&storage, &bid);
    kb.characters.push(CharacterProfile {
        id: "char_lin".into(),
        name: "林凡".into(),
        tier: "S".into(),
        tier_locked: true,
        manual_override: true,
        first_chapter: 0,
        last_chapter: 0,
        appearance_chapters: vec![0],
        ..CharacterProfile::default()
    });
    knowledge::save_knowledge(&storage, &kb).unwrap();

    let (ctrl, spawned) = rebuild::prepare_new_rebuild(&storage, &bid, 2, false).unwrap();
    assert!(spawned);
    ctrl.cancelled.store(true, Ordering::SeqCst);
    ctrl.running.store(false, Ordering::SeqCst);

    let mut changed = storage.load_book_ai_memory(&bid);
    changed.chapters.insert(
        0,
        ChapterMemoryEntry {
            chapter_index: 0,
            chapter_title: "第一章".into(),
            summary: "被重建改写的新摘要".into(),
            key_events: vec![],
            characters_mentioned: vec![],
            updated_at: "2026-12-31T17:00:00+08:00".into(),
        },
    );
    storage.save_book_ai_memory(&changed).unwrap();
    let mut kb2 = knowledge::load_knowledge(&storage, &bid);
    kb2.characters.clear();
    knowledge::save_knowledge(&storage, &kb2).unwrap();

    let status = rebuild::control_rebuild(&storage, &bid, "rollback").unwrap();
    assert_eq!(status.state, "idle");

    let restored_mem = storage.load_book_ai_memory(&bid);
    assert_eq!(
        restored_mem.chapters.get(&0).map(|e| e.summary.as_str()),
        Some("原始摘要：主角尚未拜师")
    );
    let restored_kb = knowledge::load_knowledge(&storage, &bid);
    assert!(restored_kb.characters.iter().any(|c| c.id == "char_lin" && c.tier_locked));

    let _ = fs::remove_dir_all(root);
}
