use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

use super::*;

static TEST_SEQ: AtomicUsize = AtomicUsize::new(1);

fn make_env(tag: &str) -> (PathBuf, Storage, String) {
    let n = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
    let root = std::env::temp_dir().join(format!("reader_kb_test_{}_{}_{}", tag, std::process::id(), n));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    let storage = Storage::new_for_test(root.clone());
    (root, storage, format!("kbbook{}", n))
}

fn put_chapter(storage: &Storage, book_id: &str, idx: usize, title: &str, paras: Vec<&str>) {
    storage
        .save_cached_chapter(&ChapterContent {
            book_id: book_id.to_string(),
            chapter_index: idx,
            title: title.to_string(),
            paragraphs: paras.into_iter().map(str::to_string).collect(),
            raw_char_count: 100,
            cleaned_ads_count: 0,
            from_cache: true,
        })
        .unwrap();
}

fn sample_extraction(book_id: &str, idx: usize, chars: Vec<ExtractedCharacter>) -> ChapterExtraction {
    ChapterExtraction {
        book_id: book_id.to_string(),
        chapter_index: idx,
        chapter_title: format!("第{}章", idx + 1),
        summary: format!("第{}章摘要内容", idx + 1),
        key_events: vec![format!("事件{}", idx + 1)],
        main_quest_update: String::new(),
        characters: chars,
        relationships: Vec::new(),
        events: Vec::new(),
        factions: Vec::new(),
        clues: Vec::new(),
    }
}

fn ec(name: &str, tier: &str, is_generic: bool, role: &str, status: &str) -> ExtractedCharacter {
    ExtractedCharacter {
        name: name.to_string(),
        tier: tier.to_string(),
        gender: "male".to_string(),
        age_group: "young_adult".to_string(),
        role: role.to_string(),
        status: status.to_string(),
        is_generic,
        timeline_summary: format!("{}在本章行动", name),
        appearance_type: "speak".to_string(),
        ..ExtractedCharacter::default()
    }
}

#[test]
fn migrates_memory_and_voices_with_unified_id() {
    let (root, storage, bid) = make_env("migrate");
    let tts_dir = storage.book_tts_roles_dir(&bid).unwrap();
    fs::create_dir_all(&tts_dir).unwrap();
    fs::write(
        tts_dir.join("voices.json"),
        serde_json::to_string_pretty(&serde_json::json!({
            "version": 1,
            "characters": [{
                "id": "voice_liu_99",
                "name": "柳如烟",
                "tier": "A",
                "voice": "zh-CN-XiaoxiaoNeural",
                "voiceTemplate": "female_gentle",
                "gender": "female",
                "ageGroup": "young_adult",
                "dialogueChapters": [1, 3],
                "firstChapter": 1,
                "lastChapter": 3,
                "lastSeenChapter": 3
            }]
        }))
        .unwrap(),
    )
    .unwrap();
    let mut mem = storage.load_book_ai_memory(&bid);
    mem.characters.push(MemoryCharacter {
        name: "柳如烟".into(),
        role: "女主".into(),
        first_chapter: 1,
        last_chapter: 3,
        ..MemoryCharacter::default()
    });
    storage.save_book_ai_memory(&mem).unwrap();
    let kb = load_knowledge(&storage, &bid);
    assert_eq!(kb.characters.len(), 1);
    assert_eq!(kb.characters[0].id, "voice_liu_99");
    assert_eq!(kb.characters[0].voice_id.as_deref(), Some("voice_liu_99"));
    assert_eq!(kb.characters[0].role, "女主");
    let detail = get_character_detail(&storage, &bid, "voice_liu_99", 10).unwrap();
    assert_eq!(detail.voice.unwrap().voice, "zh-CN-XiaoxiaoNeural");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn project_for_chapter_uses_real_last_appearance_not_min_clamp() {
    let mut kb = KnowledgeBase::empty("b");
    kb.characters.push(CharacterProfile {
        id: "c1".into(),
        name: "林凡".into(),
        tier: "S".into(),
        first_chapter: 0,
        last_chapter: 490,
        last_seen_chapter: 490,
        appearance_chapters: vec![0, 5, 490],
        ..CharacterProfile::default()
    });
    kb.histories.insert(
        "c1".into(),
        vec![
            CharacterHistoryItem {
                chapter_index: 0,
                kind: "snapshot".into(),
                detail: serde_json::to_string(&ProfileSnapshot {
                    tier: "B".into(),
                    role: "外门弟子".into(),
                    status: "炼气三层".into(),
                    ..ProfileSnapshot::default()
                })
                .unwrap(),
                ..CharacterHistoryItem::default()
            },
            CharacterHistoryItem {
                chapter_index: 200,
                kind: "snapshot".into(),
                detail: serde_json::to_string(&ProfileSnapshot {
                    tier: "S".into(),
                    role: "圣子".into(),
                    status: "渡劫期".into(),
                    ..ProfileSnapshot::default()
                })
                .unwrap(),
                ..CharacterHistoryItem::default()
            },
        ],
    );
    kb.characters.push(CharacterProfile {
        id: "future".into(),
        name: "未来人".into(),
        first_chapter: 300,
        last_chapter: 400,
        appearance_chapters: vec![300],
        ..CharacterProfile::default()
    });
    let p100 = project_for_chapter(&kb, 100);
    assert_eq!(p100.characters.len(), 1);
    let p = &p100.characters[0];
    assert_eq!(p.last_chapter, 5, "last_chapter 必须是 <=100 的真实最近出场章 5，不能是 100");
    assert_eq!(p.appearance_chapters, vec![0, 5]);
    assert_eq!(p.tier, "B");
    assert_eq!(p.status, "炼气三层");
}

#[test]
fn relationship_history_replay_reverts_state_at_old_chapter() {
    let (root, storage, bid) = make_env("rel_replay");
    apply_chapter_extraction_for_book(&storage, &bid, &sample_extraction(&bid, 0, vec![ec("林凡", "S", false, "主角", "平安")])).unwrap();
    let mut ex1 = sample_extraction(&bid, 2, vec![ec("王长老", "A", false, "长老", "健在")]);
    ex1.relationships.push(ExtractedRelationship {
        from_name: "林凡".into(),
        to_name: "王长老".into(),
        relation_type: "师徒".into(),
        polarity: "positive".into(),
        description: "亲传师徒".into(),
        ..ExtractedRelationship::default()
    });
    apply_chapter_extraction_for_book(&storage, &bid, &ex1).unwrap();
    let mut ex10 = sample_extraction(&bid, 10, vec![ec("林凡", "S", false, "主角", "重伤")]);
    ex10.relationships.push(ExtractedRelationship {
        from_name: "林凡".into(),
        to_name: "王长老".into(),
        relation_type: "反目成仇".into(),
        polarity: "negative".into(),
        description: "王长老背叛师门".into(),
        ..ExtractedRelationship::default()
    });
    apply_chapter_extraction_for_book(&storage, &bid, &ex10).unwrap();
    let kb = load_knowledge(&storage, &bid);
    let p2 = project_for_chapter(&kb, 2);
    assert_eq!(p2.relationships.len(), 1);
    assert_eq!(p2.relationships[0].relation_type, "师徒");
    let lf = p2.characters.iter().find(|c| c.name == "林凡").unwrap();
    assert_eq!(lf.status, "平安");
    let p10 = project_for_chapter(&kb, 10);
    assert_eq!(p10.relationships[0].relation_type, "反目成仇");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn list_characters_recent_sort_uses_current_and_true_last_appearance() {
    let (root, storage, bid) = make_env("recent_sort");
    for (idx, names) in [
        (5usize, vec!["甲五"]),
        (98usize, vec!["丙98"]),
        (100usize, vec!["丁本章", "甲五"]),
    ] {
        let chars = names.into_iter().map(|n| ec(n, if n == "甲五" { "B" } else { "S" }, false, "", "")).collect();
        apply_chapter_extraction_for_book(&storage, &bid, &sample_extraction(&bid, idx, chars)).unwrap();
    }
    apply_chapter_extraction_for_book(&storage, &bid, &sample_extraction(&bid, 490, vec![ec("乙490", "S", false, "", "")])).unwrap();
    let res = list_characters(&storage, &bid, 100, Some("active"), None, None);
    let names: Vec<&str> = res.characters.iter().map(|c| c.profile.name.as_str()).collect();
    assert_eq!(names, vec!["丁本章", "甲五", "丙98"]);
    assert_eq!(res.characters[0].recent_text, "本章出场");
    assert_eq!(res.characters[2].recent_text, "2 章前出场");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn generic_c_archived_and_b_archived_after_50_and_revive() {
    let (root, storage, bid) = make_env("archive");
    apply_chapter_extraction_for_book(&storage, &bid, &sample_extraction(&bid, 0, vec![ec("店小二", "C", true, "", ""), ec("林长老", "B", false, "", "")])).unwrap();
    let c_res = list_characters(&storage, &bid, 0, Some("active"), None, None);
    assert_eq!(c_res.characters.len(), 1);
    assert_eq!(c_res.characters[0].profile.name, "林长老");
    let archived = list_characters(&storage, &bid, 0, Some("archived"), None, None);
    assert_eq!(archived.characters.len(), 1);
    assert_eq!(archived.characters[0].profile.name, "店小二");
    let c_filter = list_characters(&storage, &bid, 0, Some("C"), None, None);
    assert_eq!(c_filter.characters.len(), 1);
    let kb = project_for_chapter(&load_knowledge(&storage, &bid), 60);
    let b_at_60 = kb.characters.iter().find(|c| c.name == "林长老").unwrap();
    assert!(b_at_60.archived);
    apply_chapter_extraction_for_book(&storage, &bid, &sample_extraction(&bid, 61, vec![ec("林长老", "B", false, "", "")])).unwrap();
    let after = list_characters(&storage, &bid, 61, Some("active"), None, None);
    assert!(after.characters.iter().any(|c| c.profile.name == "林长老"));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn tier_promotion_and_tier_locked_protection() {
    let (root, storage, bid) = make_env("promotion");
    for idx in [0usize, 2, 4] {
        apply_chapter_extraction_for_book(&storage, &bid, &sample_extraction(&bid, idx, vec![ec("赵铁柱", "C", false, "", "")])).unwrap();
    }
    let kb = load_knowledge(&storage, &bid);
    let p = kb.characters.iter().find(|c| c.name == "赵铁柱").unwrap();
    assert_eq!(p.tier, "B");
    update_character(
        &storage,
        &UpdateCharacterRequest {
            book_id: bid.clone(),
            character_id: p.id.clone(),
            tier: Some("S".into()),
            ..UpdateCharacterRequest::default()
        },
    )
    .unwrap();
    for idx in 5..12 {
        apply_chapter_extraction_for_book(&storage, &bid, &sample_extraction(&bid, idx, vec![ec("赵铁柱", "C", true, "", "")])).unwrap();
    }
    let kb2 = load_knowledge(&storage, &bid);
    let p2 = kb2.characters.iter().find(|c| c.name == "赵铁柱").unwrap();
    assert_eq!(p2.tier, "S");
    assert!(p2.tier_locked);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn apply_chapter_extraction_is_idempotent_per_chapter() {
    let (root, storage, bid) = make_env("idempotent");
    put_chapter(&storage, &bid, 0, "第1章", vec!["林凡在竹林中练剑。柳如烟在一旁看着。"]);
    let mut ex = sample_extraction(&bid, 0, vec![ec("林凡", "S", false, "主角", "")]);
    ex.characters[0].evidence_quotes = vec!["林凡在竹林中练剑。".into()];
    ex.characters.push(ec("柳如烟", "A", false, "师姐", ""));
    ex.relationships.push(ExtractedRelationship {
        from_name: "林凡".into(),
        to_name: "柳如烟".into(),
        relation_type: "同门".into(),
        quote: "柳如烟在一旁看着。".into(),
        ..ExtractedRelationship::default()
    });
    apply_chapter_extraction_for_book(&storage, &bid, &ex).unwrap();
    apply_chapter_extraction_for_book(&storage, &bid, &ex).unwrap();
    let kb = load_knowledge(&storage, &bid);
    assert_eq!(kb.characters.iter().filter(|c| c.name == "柳如烟").count(), 1);
    assert_eq!(kb.relationships.len(), 1);
    let l = kb.characters.iter().find(|c| c.name == "林凡").unwrap();
    assert_eq!(l.appearance_chapters.iter().filter(|&&c| c == 0).count(), 1);
    let mem = storage.load_book_ai_memory(&bid);
    assert!(mem.chapters.contains_key(&0));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn revert_change_restores_snapshot_and_respects_manual_override() {
    let (root, storage, bid) = make_env("revert");
    apply_chapter_extraction_for_book(&storage, &bid, &sample_extraction(&bid, 0, vec![ec("林凡", "B", false, "", "健康")])).unwrap();
    apply_chapter_extraction_for_book(&storage, &bid, &sample_extraction(&bid, 1, vec![ec("林凡", "B", false, "", "重伤")])).unwrap();
    let ch = list_changes(&storage, &bid, 1)
        .changes
        .into_iter()
        .find(|c| c.chapter_index == 1 && c.entity_label == "林凡" && c.status == "applied" && c.before_json.contains("健康"))
        .expect("应找到第1章更新状态为重伤的变更记录");
    revert_change(&storage, &bid, &ch.id).unwrap();
    let kb = load_knowledge(&storage, &bid);
    let lf = kb.characters.iter().find(|c| c.name == "林凡").unwrap();
    assert_eq!(lf.status, "健康");
    update_character(
        &storage,
        &UpdateCharacterRequest {
            book_id: bid.clone(),
            character_id: lf.id.clone(),
            status: Some("手动锁定状态".into()),
            ..UpdateCharacterRequest::default()
        },
    )
    .unwrap();
    assert!(revert_change(&storage, &bid, &ch.id).is_err());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn merge_characters_avoids_self_loops_and_keeps_timeline() {
    let (root, storage, bid) = make_env("merge");
    apply_chapter_extraction_for_book(&storage, &bid, &sample_extraction(&bid, 0, vec![ec("林凡", "S", false, "", ""), ec("林凡师兄", "B", false, "", "")])).unwrap();
    let kb = load_knowledge(&storage, &bid);
    let src = kb.characters.iter().find(|c| c.name == "林凡师兄").unwrap().id.clone();
    let tgt = kb.characters.iter().find(|c| c.name == "林凡").unwrap().id.clone();
    merge_characters(
        &storage,
        &MergeCharactersRequest {
            book_id: bid.clone(),
            source_character_id: src.clone(),
            target_character_id: tgt.clone(),
        },
    )
    .unwrap();
    let after = load_knowledge(&storage, &bid);
    assert!(after.characters.iter().all(|c| c.id != src));
    assert!(after.characters.iter().any(|c| c.id == tgt && c.aliases.contains(&"林凡师兄".to_string())));
    assert!(after.relationships.iter().all(|r| r.from_character_id != r.to_character_id));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn verify_quote_evidence_rejects_fabricated_quotes() {
    let (root, storage, bid) = make_env("quote");
    put_chapter(&storage, &bid, 0, "第1章", vec!["林凡在竹林中练剑，剑气纵横三千里。", "“你先走。”林凡说道。"]);
    let ok = verify_quote_evidence(&storage, &bid, 0, "林凡在竹林中练剑").unwrap();
    assert_eq!(ok.quote, "林凡在竹林中练剑");
    assert!(verify_quote_evidence(&storage, &bid, 0, "剑气纵横三千里").is_some());
    assert!(verify_quote_evidence(&storage, &bid, 0, "王长老其实是魔教教主").is_none());
    assert!(verify_quote_evidence(&storage, &bid, 1, "林凡在竹林中练剑").is_none());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn agent_candidates_verify_quote_and_handle_contradictions() {
    let (root, storage, bid) = make_env("agent_cand");
    put_chapter(&storage, &bid, 0, "第1章", vec!["林凡在竹林中练剑。"]);
    apply_chapter_extraction_for_book(&storage, &bid, &sample_extraction(&bid, 0, vec![ec("林凡", "S", false, "主角", "健康")])).unwrap();
    let candidates = vec![
        AgentCandidateFact {
            kind: "character_update".into(),
            character_name: "林凡".into(),
            detail: "林凡在竹林中练剑".into(),
            status: "练剑中".into(),
            chapter_index: 0,
            quote: "林凡在竹林中练剑。".into(),
            ..AgentCandidateFact::default()
        },
        AgentCandidateFact {
            kind: "character_update".into(),
            character_name: "林凡".into(),
            detail: "编造句".into(),
            status: "魔教教主".into(),
            chapter_index: 0,
            quote: "林凡其实是魔教教主转世。".into(),
            ..AgentCandidateFact::default()
        },
    ];
    let (ids, _) = apply_agent_candidates(&storage, &bid, "agent", 0, &candidates).unwrap();
    assert_eq!(ids.len(), 1);
    update_knowledge(&storage, &bid, |k| {
        for c in k.characters.iter_mut().filter(|c| c.name == "林凡") {
            c.status = "重伤濒死".to_string();
            c.manual_override = false;
        }
        Ok(())
    })
    .unwrap();
    let (_, c2) = apply_agent_candidates(
        &storage,
        &bid,
        "agent",
        0,
        &[AgentCandidateFact {
            kind: "character_update".into(),
            character_name: "林凡".into(),
            detail: "林凡又活着现身了".into(),
            status: "活着现身".into(),
            chapter_index: 0,
            quote: "林凡在竹林中练剑。".into(),
            ..AgentCandidateFact::default()
        }],
    )
    .unwrap();
    assert_eq!(c2, 1);
    let changes = list_changes(&storage, &bid, 0);
    let cid = changes.conflicts.iter().find(|c| !c.resolved).unwrap().id.clone();
    resolve_conflict(&storage, &bid, &cid, false).unwrap();
    assert!(list_changes(&storage, &bid, 0).conflicts.iter().find(|c| c.id == cid).unwrap().resolved);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn chapter_memory_context_never_leaks_current_or_future_chapters() {
    let (root, storage, bid) = make_env("ctx");
    apply_chapter_extraction_for_book(&storage, &bid, &sample_extraction(&bid, 1, vec![ec("林凡", "S", false, "主角", "前期")])).unwrap();
    apply_chapter_extraction_for_book(
        &storage,
        &bid,
        &ChapterExtraction {
            summary: "未来剧透标记：柳如烟黑化成魔后".to_string(),
            ..sample_extraction(&bid, 5, vec![ec("柳如烟", "S", false, "魔后", "入魔")])
        },
    )
    .unwrap();
    let ctx = build_chapter_memory_context(&storage, &bid, 3, "林凡走在路上", 3000);
    assert!(ctx.contains("林凡"));
    assert!(!ctx.contains("柳如烟黑化成魔后"));
    assert!(!ctx.contains("魔后"));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn relationship_graph_depth_and_center() {
    let (root, storage, bid) = make_env("graph");
    let mut ex = sample_extraction(&bid, 0, vec![ec("林凡", "S", false, "", ""), ec("柳如烟", "A", false, "", ""), ec("王长老", "A", false, "", "")]);
    ex.relationships.push(ExtractedRelationship {
        from_name: "林凡".into(),
        to_name: "柳如烟".into(),
        relation_type: "道侣".into(),
        polarity: "positive".into(),
        ..ExtractedRelationship::default()
    });
    ex.relationships.push(ExtractedRelationship {
        from_name: "柳如烟".into(),
        to_name: "王长老".into(),
        relation_type: "师叔".into(),
        polarity: "positive".into(),
        ..ExtractedRelationship::default()
    });
    apply_chapter_extraction_for_book(&storage, &bid, &ex).unwrap();
    let g1 = get_relationship_graph(&storage, &bid, 10, Some("林凡"), 1, false);
    assert_eq!(g1.nodes.len(), 2);
    assert!(g1.nodes.iter().any(|n| n.label == "林凡" && n.is_focus));
    let g2 = get_relationship_graph(&storage, &bid, 10, Some("林凡"), 2, false);
    assert_eq!(g2.nodes.len(), 3);
    let all_g = get_relationship_graph(&storage, &bid, 10, None, 1, false);
    assert_eq!(all_g.edges.len(), 2);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn revert_and_resolve_write_replay_snapshots() {
    let (root, storage, bid) = make_env("replay_after_mutation");
    put_chapter(&storage, &bid, 0, "第1章", vec!["林凡在竹林中练剑，剑气纵横三千里。"]);
    apply_chapter_extraction_for_book(&storage, &bid, &sample_extraction(&bid, 0, vec![ec("林凡", "B", false, "弟子", "健康")])).unwrap();
    apply_chapter_extraction_for_book(&storage, &bid, &sample_extraction(&bid, 1, vec![ec("林凡", "B", false, "弟子", "重伤")])).unwrap();

    let ch = list_changes(&storage, &bid, 1)
        .changes
        .into_iter()
        .find(|c| c.chapter_index == 1 && c.entity_label == "林凡" && c.status == "applied" && c.before_json.contains("健康"))
        .unwrap();
    revert_change(&storage, &bid, &ch.id).unwrap();
    let projected = project_for_chapter(&load_knowledge(&storage, &bid), 5);
    let lf = projected.characters.iter().find(|c| c.name == "林凡").unwrap();
    assert_eq!(lf.status, "健康", "revert must also update snapshot replay");

    let (_, conflicts) = apply_agent_candidates(
        &storage,
        &bid,
        "agent",
        1,
        &[AgentCandidateFact {
            kind: "character_update".into(),
            character_name: "林凡".into(),
            detail: "林凡在竹林中练剑".into(),
            status: "练剑中".into(),
            chapter_index: 0,
            quote: "林凡在竹林中练剑。".into(),
            ..AgentCandidateFact::default()
        }],
    ).unwrap();
    assert!(conflicts >= 0);
    update_knowledge(&storage, &bid, |k| {
        if let Some(c) = k.characters.iter_mut().find(|c| c.name == "林凡") {
            c.manual_override = true;
        }
        Ok(())
    }).unwrap();
    let (_, c_conflict) = apply_agent_candidates(
        &storage,
        &bid,
        "agent",
        1,
        &[AgentCandidateFact {
            kind: "character_update".into(),
            character_name: "林凡".into(),
            detail: "林凡在竹林中练剑".into(),
            status: "闭关修炼".into(),
            chapter_index: 0,
            quote: "林凡在竹林中练剑。".into(),
            ..AgentCandidateFact::default()
        }],
    ).unwrap();
    assert_eq!(c_conflict, 1);
    let pending = list_changes(&storage, &bid, 5).conflicts.into_iter().find(|c| !c.resolved).unwrap();
    resolve_conflict(&storage, &bid, &pending.id, true).unwrap();
    let projected_after = project_for_chapter(&load_knowledge(&storage, &bid), 5);
    assert_eq!(projected_after.characters.iter().find(|c| c.name == "林凡").unwrap().status, "闭关修炼", "resolve accept must update snapshot replay");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn voice_lock_and_tier_lock_are_independent_and_manual_c_archives() {
    let (root, storage, bid) = make_env("lock_sep");
    apply_chapter_extraction_for_book(&storage, &bid, &sample_extraction(&bid, 0, vec![ec("赵铁柱", "B", false, "镖师", "健康")])).unwrap();
    let kb = load_knowledge(&storage, &bid);
    let zhao = kb.characters.iter().find(|c| c.name == "赵铁柱").unwrap().clone();
    let dir = storage.book_tts_roles_dir(&bid).unwrap();
    let voices_path = dir.join("voices.json");
    let mut v: serde_json::Value = serde_json::from_str(&fs::read_to_string(&voices_path).unwrap()).unwrap();
    if let Some(arr) = v["characters"].as_array_mut() {
        if let Some(item) = arr.iter_mut().find(|i| i["id"] == zhao.id) {
            item["locked"] = serde_json::json!(true);
            item["voice"] = serde_json::json!("zh-CN-YunxiNeural");
        }
    }
    fs::write(&voices_path, serde_json::to_string_pretty(&v).unwrap()).unwrap();

    // Changing role/status without touching tier must keep voice lock untouched.
    update_character(&storage, &UpdateCharacterRequest {
        book_id: bid.clone(),
        character_id: zhao.id.clone(),
        role: Some("总镖头".into()),
        ..UpdateCharacterRequest::default()
    }).unwrap();
    let v2: serde_json::Value = serde_json::from_str(&fs::read_to_string(&voices_path).unwrap()).unwrap();
    let item = v2["characters"].as_array().unwrap().iter().find(|i| i["id"] == zhao.id).unwrap();
    assert_eq!(item["locked"].as_bool(), Some(true), "profile edit must not unlock voice");
    assert_eq!(item["voice"].as_str(), Some("zh-CN-YunxiNeural"));

    // Setting tier to C archives automatically and still keeps voice lock untouched.
    update_character(&storage, &UpdateCharacterRequest {
        book_id: bid.clone(),
        character_id: zhao.id.clone(),
        tier: Some("C".into()),
        ..UpdateCharacterRequest::default()
    }).unwrap();
    let kb_after = load_knowledge(&storage, &bid);
    let za = kb_after.characters.iter().find(|c| c.id == zhao.id).unwrap();
    assert_eq!(za.tier, "C");
    assert!(za.archived, "manual tier C must auto-archive");
    let proj = project_for_chapter(&kb_after, 10);
    assert!(proj.characters.iter().find(|c| c.id == zhao.id).unwrap().archived, "archived C stays archived after replay");
    let v3: serde_json::Value = serde_json::from_str(&fs::read_to_string(&voices_path).unwrap()).unwrap();
    assert_eq!(v3["characters"].as_array().unwrap().iter().find(|i| i["id"] == zhao.id).unwrap()["locked"].as_bool(), Some(true));
    let _ = fs::remove_dir_all(root);
}

#[test]
fn list_events_importance_order_and_main_quest_projection() {
    let (root, storage, bid) = make_env("event_sort");
    for ch_idx in [0usize, 3] {
        let mut ex = sample_extraction(&bid, ch_idx, vec![ec("林凡", "A", false, "", "")]);
        ex.main_quest_update = if ch_idx == 0 { "寻找师门".into() } else { "为柳如烟复仇".into() };
        ex.events.push(ExtractedEvent {
            title: if ch_idx == 0 { "初入宗门" } else { "门派大战" }.into(),
            summary: if ch_idx == 0 { "拜入青云" } else { "正魔大战爆发" }.into(),
            importance: if ch_idx == 0 { "minor" } else { "critical" }.into(),
            status: "已发生".into(),
            participants: vec![ExtractedParticipant { character_name: "林凡".into(), role_in_event: "参战".into(), action: "出手".into(), impact: "立功".into() }],
            ..ExtractedEvent::default()
        });
        apply_chapter_extraction_for_book(&storage, &bid, &ex).unwrap();
    }
    let p0 = project_for_chapter(&load_knowledge(&storage, &bid), 0);
    assert_eq!(p0.main_quest, "寻找师门");
    let p2 = project_for_chapter(&load_knowledge(&storage, &bid), 2);
    assert_eq!(p2.main_quest, "寻找师门", "chapter 3 quest must not leak to chapter 2");
    let p5 = project_for_chapter(&load_knowledge(&storage, &bid), 5);
    assert_eq!(p5.main_quest, "为柳如烟复仇");

    let all = list_events(&storage, &bid, 5, None, None);
    assert_eq!(all.events.len(), 2);
    assert_eq!(all.events[0].importance, "S", "critical maps to S and outranks minor");
    let only_lin = list_events(&storage, &bid, 5, Some("林凡"), None);
    assert_eq!(only_lin.events.len(), 2);
    let _ = fs::remove_dir_all(root);
}