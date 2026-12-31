//! 统一人物志 ↔ 音色档案（voices.json）↔ 历史听书分析缓存 的同步与迁移。
//!
//! - 旧版已听章节解析出的角色（voices.json、character-index.json、历史章节缓存里的对白归属）
//!   都要能在统一人物志里找到；不重要/已归档角色归档保留，详情与音色面板里能搜到、看到并随时“调出来”。
//! - 手动设置优先：手动调级/调回活跃不会被自动规则立刻改回去。
//! - 调出来或改了等级后，已听章节的既有分析归属立即同步更新；同时给受影响章节缓存打上
//!   dirty_role_names，用户重新听这些章节时会结合新角色档案重新复核 AI 分析。

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use crate::models::{CharacterHistoryItem, CharacterProfile, KnowledgeBase};
use crate::storage::{stable_id, write_text_atomic, Storage};

use super::store::{load_chapter_cache, roles_dir};
use super::templates::{
    is_generic_role_name, normalize_age_group, normalize_gender, select_template_id_excluding,
    template_defaults_excluding,
};
use super::types::RoleCharacter;

#[derive(Debug, Clone, Default)]
pub(crate) struct LegacyRoleSeed {
    pub id: String,
    pub name: String,
    pub aliases: Vec<String>,
    pub tier: String,
    pub gender: String,
    pub age_group: String,
    pub personality: Vec<String>,
    pub dialogue_chapters: Vec<usize>,
    pub appearance_chapters: Vec<usize>,
    pub total_lines: usize,
    pub archived: bool,
    pub locked: bool,
    pub from_voices: bool,
}

pub(crate) fn norm_person_name(s: &str) -> String {
    s.trim().to_lowercase()
}

pub(crate) fn is_generic_speaker_name(name: &str) -> bool {
    is_generic_role_name(name.trim())
}

fn chapter_index_from_file(path: &Path) -> Option<usize> {
    let stem = path.file_stem()?.to_str()?;
    stem.strip_prefix("ch_").unwrap_or(stem).parse::<usize>().ok()
}

/// Collect every character ever resolved by legacy listening:
/// 1) voices.json characters, 2) character-index.json entries,
/// 3) speakers in historical chapter analysis caches (chapters/*.json).
pub(crate) fn collect_legacy_role_seeds(storage: &Storage, book_id: &str) -> Vec<LegacyRoleSeed> {
    let Ok(dir) = roles_dir(storage, book_id) else {
        return Vec::new();
    };
    let mut seeds: Vec<LegacyRoleSeed> = Vec::new();

    let push_or_merge = |seeds: &mut Vec<LegacyRoleSeed>, seed: LegacyRoleSeed| {
        let seed_norm = norm_person_name(&seed.name);
        let pos = seeds.iter().position(|s| {
            norm_person_name(&s.name) == seed_norm
                || (!seed.id.is_empty() && s.id == seed.id)
                || seed.aliases.iter().any(|a| norm_person_name(a) == norm_person_name(&s.name))
                || s.aliases.iter().any(|a| norm_person_name(a) == seed_norm)
        });
        if let Some(i) = pos {
            let s = &mut seeds[i];
            if s.id.is_empty() && !seed.id.is_empty() {
                s.id = seed.id.clone();
            }
            for a in &seed.aliases {
                if a.trim() != s.name && !s.aliases.iter().any(|x| x == a) {
                    s.aliases.push(a.clone());
                }
            }
            for &c in &seed.dialogue_chapters {
                if !s.dialogue_chapters.contains(&c) {
                    s.dialogue_chapters.push(c);
                }
            }
            for &c in &seed.appearance_chapters {
                if !s.appearance_chapters.contains(&c) {
                    s.appearance_chapters.push(c);
                }
            }
            s.dialogue_chapters.sort_unstable();
            s.appearance_chapters.sort_unstable();
            if seed.from_voices || (seed.tier != "C" && s.tier == "C") {
                s.tier = seed.tier.clone();
            }
            if s.gender == "unknown" || s.gender.is_empty() {
                s.gender = seed.gender.clone();
            }
            if s.age_group == "unknown" || s.age_group.is_empty() {
                s.age_group = seed.age_group.clone();
            }
            for p in &seed.personality {
                if s.personality.len() < 8 && !s.personality.contains(p) {
                    s.personality.push(p.clone());
                }
            }
            s.total_lines = s.total_lines.saturating_add(seed.total_lines);
            if seed.from_voices {
                s.from_voices = true;
                s.locked = seed.locked;
                s.archived = seed.archived;
            }
        } else {
            seeds.push(seed);
        }
    };

    // 1) voices.json (preserve exact ids and archive/lock flags)
    if let Ok(raw) = fs::read_to_string(dir.join("voices.json")) {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
            if let Some(arr) = val.get("characters").and_then(|c| c.as_array()) {
                for item in arr {
                    let Ok(c) = serde_json::from_value::<RoleCharacter>(item.clone()) else {
                        continue;
                    };
                    if c.name.trim().is_empty() {
                        continue;
                    }
                    let mut dlg = c.dialogue_chapters.clone();
                    if dlg.is_empty() && c.dialogue_chapter_count > 0 {
                        dlg.push(c.first_chapter);
                    }
                    dlg.sort_unstable();
                    dlg.dedup();
                    push_or_merge(
                        &mut seeds,
                        LegacyRoleSeed {
                            id: c.id.clone(),
                            name: c.name.clone(),
                            aliases: c.aliases.clone(),
                            tier: if c.tier.trim().is_empty() { "B".into() } else { c.tier.clone() },
                            gender: normalize_gender(&c.gender),
                            age_group: normalize_age_group(&c.age_group),
                            personality: c.personality.clone(),
                            dialogue_chapters: dlg,
                            appearance_chapters: c.dialogue_chapters.clone(),
                            total_lines: c.total_lines,
                            archived: c.archived,
                            locked: c.locked,
                            from_voices: true,
                        },
                    );
                }
            }
        }
    }

    // 2) character-index.json (temporary / C-tier roles parsed in old versions)
    if let Ok(raw) = fs::read_to_string(dir.join("character-index.json")) {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
            if let Some(arr) = val.get("entries").and_then(|c| c.as_array()) {
                for item in arr {
                    let name = item
                        .get("name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if name.is_empty() {
                        continue;
                    }
                    let mut dlg: Vec<usize> = item
                        .get("dialogueChapters")
                        .and_then(|v| v.as_array())
                        .map(|a| a.iter().filter_map(|x| x.as_u64().map(|n| n as usize)).collect())
                        .unwrap_or_default();
                    dlg.sort_unstable();
                    dlg.dedup();
                    let first_ch = item.get("firstChapter").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                    let last_ch = item
                        .get("lastChapter")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(first_ch as u64) as usize;
                    let aliases: Vec<String> = item
                        .get("aliases")
                        .and_then(|v| v.as_array())
                        .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
                        .unwrap_or_default();
                    let total_lines = item
                        .get("totalLines")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(dlg.len() as u64) as usize;
                    let mut apps = dlg.clone();
                    if apps.is_empty() {
                        apps.push(first_ch);
                    }
                    if !apps.contains(&last_ch) {
                        apps.push(last_ch);
                    }
                    push_or_merge(
                        &mut seeds,
                        LegacyRoleSeed {
                            id: String::new(),
                            name,
                            aliases,
                            tier: "C".to_string(),
                            gender: normalize_gender(
                                item.get("gender").and_then(|v| v.as_str()).unwrap_or("unknown"),
                            ),
                            age_group: normalize_age_group(
                                item.get("ageGroup").and_then(|v| v.as_str()).unwrap_or("unknown"),
                            ),
                            personality: item
                                .get("personality")
                                .and_then(|v| v.as_array())
                                .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
                                .unwrap_or_default(),
                            dialogue_chapters: dlg,
                            appearance_chapters: apps,
                            total_lines,
                            archived: true,
                            locked: false,
                            from_voices: false,
                        },
                    );
                }
            }
        }
    }

    // 3) Historical chapter analysis caches: recover named speakers that never made it into
    //    voices.json or character-index.json (e.g. cache-only or pre-index recordings).
    let ch_dir = dir.join("chapters");
    let mut cache_files: Vec<PathBuf> = Vec::new();
    if let Ok(rd) = fs::read_dir(&ch_dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.extension().and_then(|s| s.to_str()) == Some("json") {
                cache_files.push(p);
            }
        }
    }
    cache_files.sort();

    for path in cache_files {
        let Some(file_ch) = chapter_index_from_file(&path) else {
            continue;
        };
        let Some(ch) = load_chapter_cache(&dir, file_ch) else {
            continue;
        };
        let ch_idx = ch.chapter_index;
        for raw in &ch.raw_assignments {
            if raw.is_narration || raw.confidence < 0.5 {
                continue;
            }
            let spk = raw.speaker.trim();
            if spk.is_empty() || spk == "旁白" || is_generic_speaker_name(spk) {
                continue;
            }
            push_or_merge(
                &mut seeds,
                LegacyRoleSeed {
                    id: String::new(),
                    name: spk.to_string(),
                    aliases: Vec::new(),
                    tier: match raw.importance.as_str() {
                        "S" => "S",
                        "A" => "A",
                        _ => "C",
                    }
                    .to_string(),
                    gender: normalize_gender(&raw.gender),
                    age_group: normalize_age_group(&raw.age_group),
                    personality: raw.personality.iter().take(8).cloned().collect(),
                    dialogue_chapters: vec![ch_idx],
                    appearance_chapters: vec![ch_idx],
                    total_lines: 1,
                    archived: true,
                    locked: false,
                    from_voices: false,
                },
            );
        }
    }

    for s in &mut seeds {
        s.dialogue_chapters.sort_unstable();
        s.dialogue_chapters.dedup();
        s.appearance_chapters.sort_unstable();
        s.appearance_chapters.dedup();
        if !s.from_voices {
            // Roles only seen in temporary index / chapter caches default to C and archived
            // (不重要角色归档保留，但人物志与音色面板里都能看到并调出来).
            if s.tier != "S" && s.tier != "A" {
                s.tier = "C".to_string();
            }
            s.archived = true;
        }
    }

    seeds
}

/// Match a knowledge profile to a seed by id, voice_id, name or alias.
pub(crate) fn profile_matches_seed(p: &CharacterProfile, seed: &LegacyRoleSeed) -> bool {
    if !seed.id.is_empty() && (p.id == seed.id || p.voice_id.as_deref() == Some(seed.id.as_str())) {
        return true;
    }
    let pn = norm_person_name(&p.name);
    let sn = norm_person_name(&seed.name);
    if !pn.is_empty() && (pn == sn || seed.aliases.iter().any(|a| norm_person_name(a) == pn)) {
        return true;
    }
    p.aliases.iter().any(|a| {
        let al = norm_person_name(a);
        !al.is_empty() && (al == sn || seed.aliases.iter().any(|ra| norm_person_name(ra) == al))
    })
}

/// Merge legacy seeds into an in-memory KnowledgeBase (called under knowledge write lock).
/// Never overwrites manual tier/archive edits; unions historical appearance/dialogue chapters.
pub(crate) fn merge_legacy_seeds_into_kb(kb: &mut KnowledgeBase, seeds: &[LegacyRoleSeed]) -> bool {
    let mut changed = false;
    let now = chrono::Local::now().to_rfc3339();

    for seed in seeds {
        let name = seed.name.trim();
        if name.is_empty() {
            continue;
        }
        if let Some(pos) = kb.characters.iter().position(|p| profile_matches_seed(p, seed)) {
            let p = &mut kb.characters[pos];
            let mut local_changed = false;
            for &ch in seed.dialogue_chapters.iter().chain(seed.appearance_chapters.iter()) {
                if !p.appearance_chapters.contains(&ch) {
                    p.appearance_chapters.push(ch);
                    local_changed = true;
                }
            }
            for &ch in &seed.dialogue_chapters {
                if !p.dialogue_chapters.contains(&ch) {
                    p.dialogue_chapters.push(ch);
                    local_changed = true;
                }
            }
            p.appearance_chapters.sort_unstable();
            p.dialogue_chapters.sort_unstable();
            if !p.appearance_chapters.is_empty() {
                p.first_chapter = p.first_chapter.min(*p.appearance_chapters.first().unwrap());
                p.last_chapter = p.last_chapter.max(*p.appearance_chapters.last().unwrap());
                p.last_seen_chapter = p.last_seen_chapter.max(p.last_chapter);
            }
            if p.total_lines < seed.total_lines {
                p.total_lines = seed.total_lines;
                local_changed = true;
            }
            if (p.gender.is_empty() || p.gender == "unknown") && seed.gender != "unknown" && !seed.gender.is_empty() {
                p.gender = seed.gender.clone();
                local_changed = true;
            }
            if (p.age_group.is_empty() || p.age_group == "unknown")
                && seed.age_group != "unknown"
                && !seed.age_group.is_empty()
            {
                p.age_group = seed.age_group.clone();
                local_changed = true;
            }
            for pt in &seed.personality {
                if p.personality.len() < 8 && !p.personality.contains(pt) {
                    p.personality.push(pt.clone());
                    local_changed = true;
                }
            }
            if p.voice_id.is_none() && !seed.id.is_empty() {
                p.voice_id = Some(seed.id.clone());
                local_changed = true;
            }
            if seed.from_voices && !p.manual_override && !p.tier_locked {
                if p.tier != seed.tier && seed.tier != "C" {
                    p.tier = seed.tier.clone();
                    local_changed = true;
                }
            }
            if seed.from_voices && seed.archived && !p.manual_override && !p.archived {
                p.archived = true;
                p.archived_reason = "音色档案已归档".to_string();
                local_changed = true;
            } else if !seed.from_voices && !p.manual_override && !p.tier_locked && p.tier == "C" && !p.archived {
                p.archived = true;
                p.archived_reason = "群演/次要角色自动归档".to_string();
                local_changed = true;
            }
            if local_changed {
                p.updated_at = now.clone();
                changed = true;
            }
            continue;
        }

        // New character not yet in knowledge base -> add it, matching voices.json id when available.
        let mut dlg = seed.dialogue_chapters.clone();
        dlg.sort_unstable();
        dlg.dedup();
        let mut apps = seed.appearance_chapters.clone();
        for &c in &dlg {
            if !apps.contains(&c) {
                apps.push(c);
            }
        }
        apps.sort_unstable();
        apps.dedup();
        let first_ch = apps.first().copied().unwrap_or(0);
        let last_ch = apps.last().copied().unwrap_or(first_ch);

        let id = if !seed.id.is_empty() {
            seed.id.clone()
        } else {
            format!("char_{}", stable_id(&format!("{}:{}:legacy", kb.book_id, norm_person_name(name))))
        };
        let id = if kb
            .characters
            .iter()
            .any(|c| c.id == id && norm_person_name(&c.name) != norm_person_name(name))
        {
            format!("char_{}", stable_id(&format!("{}:{}:seed:{}", kb.book_id, norm_person_name(name), first_ch)))
        } else {
            id
        };

        let tier = if seed.tier.is_empty() {
            if is_generic_speaker_name(name) {
                "C".to_string()
            } else {
                "B".to_string()
            }
        } else {
            seed.tier.clone()
        };
        let archived = if seed.from_voices {
            seed.archived || tier == "C"
        } else {
            seed.archived || is_generic_speaker_name(name)
        };
        let archived_reason = if archived {
            if is_generic_speaker_name(name) || tier == "C" {
                "群演/次要角色归档".to_string()
            } else {
                "旧版音色档案归档".to_string()
            }
        } else {
            String::new()
        };

        let p = CharacterProfile {
            id: id.clone(),
            name: name.to_string(),
            aliases: seed.aliases.iter().filter(|a| a.trim() != name).cloned().collect(),
            tier: tier.clone(),
            tier_locked: seed.locked && seed.from_voices && tier != "C",
            gender: seed.gender.clone(),
            age_group: seed.age_group.clone(),
            personality: seed.personality.iter().take(8).cloned().collect(),
            first_chapter: first_ch,
            last_chapter: last_ch,
            last_seen_chapter: last_ch,
            appearance_chapters: apps,
            dialogue_chapters: dlg,
            total_lines: seed.total_lines,
            archived,
            archived_reason,
            voice_id: Some(id.clone()),
            updated_at: now.clone(),
            ..CharacterProfile::default()
        };
        kb.histories.entry(id.clone()).or_default().push(CharacterHistoryItem {
            id: format!("h_seed_{}", stable_id(&format!("{}:{}", id, first_ch))),
            chapter_index: first_ch,
            effective_chapter: Some(first_ch),
            kind: "migration".to_string(),
            title: format!("旧版听书记录收录 · {}", p.name),
            detail: format!("从历史音色档案/章节分析收录，出场 {} 章", p.dialogue_chapters.len()),
            event_id: None,
            evidence: Vec::new(),
            source: "legacy_sync".to_string(),
            created_at: now.clone(),
        });
        kb.characters.push(p);
        changed = true;
    }

    changed
}

pub(crate) fn pick_non_narrator_defaults(
    gender: &str,
    age_group: &str,
    personality: &[String],
    name: &str,
    narrator_voice: &str,
) -> (String, String, i32, i32) {
    let tid = select_template_id_excluding(gender, age_group, personality, name, "", narrator_voice);
    template_defaults_excluding(&tid, narrator_voice)
}

/// Ensure a non-narrator voice RoleCharacter exists for this profile in `voices.json` and
/// update its tier / archived / metadata from knowledge. Preserves locked voice settings.
pub(crate) fn upsert_profile_in_voices_json(
    storage: &Storage,
    book_id: &str,
    p: &CharacterProfile,
    narrator_voice: &str,
) -> Result<(), String> {
    let dir = roles_dir(storage, book_id)?;
    fs::create_dir_all(&dir).map_err(|e| format!("创建配音目录失败: {e}"))?;
    let path = dir.join("voices.json");
    let mut root: serde_json::Value = fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| serde_json::json!({ "version": 1, "characters": [] }));
    if !root.get("characters").map(|c| c.is_array()).unwrap_or(false) {
        root["characters"] = serde_json::json!([]);
    }
    let mut arr = root["characters"].as_array().cloned().unwrap_or_default();

    let pos = arr.iter().position(|item| {
        let vid = item.get("id").and_then(|v| v.as_str()).unwrap_or("");
        if vid == p.id || p.voice_id.as_deref() == Some(vid) {
            return true;
        }
        let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let valiases: Vec<String> = item
            .get("aliases")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
            .unwrap_or_default();
        name == p.name
            || p.aliases.iter().any(|a| a == name)
            || valiases.iter().any(|va| p.name == *va || p.aliases.contains(va))
    });

    if let Some(i) = pos {
        let obj = arr[i].as_object_mut().unwrap();
        let is_voice_locked = obj.get("locked").and_then(|v| v.as_bool()).unwrap_or(false);
        obj.insert("name".into(), serde_json::json!(p.name));
        obj.insert("tier".into(), serde_json::json!(p.tier));
        obj.insert("archived".into(), serde_json::json!(p.archived));
        obj.insert("lastChapter".into(), serde_json::json!(p.last_chapter));
        obj.insert("lastSeenChapter".into(), serde_json::json!(p.last_seen_chapter));
        obj.insert("dialogueChapters".into(), serde_json::json!(p.dialogue_chapters));
        obj.insert("dialogueChapterCount".into(), serde_json::json!(p.dialogue_chapters.len()));
        obj.insert("totalLines".into(), serde_json::json!(p.total_lines));
        if !p.aliases.is_empty() {
            obj.insert("aliases".into(), serde_json::json!(p.aliases));
        }
        if !p.gender.is_empty() && p.gender != "unknown" {
            obj.insert("gender".into(), serde_json::json!(p.gender));
        }
        if !p.age_group.is_empty() && p.age_group != "unknown" {
            obj.insert("ageGroup".into(), serde_json::json!(p.age_group));
        }
        if !p.personality.is_empty() {
            obj.insert("personality".into(), serde_json::json!(p.personality));
        }
        let cur_voice = obj.get("voice").and_then(|v| v.as_str()).unwrap_or("");
        if !is_voice_locked && (cur_voice.is_empty() || cur_voice == narrator_voice) {
            let (tpl, voice, pitch, rate) =
                pick_non_narrator_defaults(&p.gender, &p.age_group, &p.personality, &p.name, narrator_voice);
            obj.insert("voiceTemplate".into(), serde_json::json!(tpl));
            obj.insert("voice".into(), serde_json::json!(voice));
            obj.insert("pitch".into(), serde_json::json!(pitch));
            obj.insert("rate".into(), serde_json::json!(rate));
        }
        obj.insert("id".into(), serde_json::json!(p.id));
    } else {
        let (tpl, voice, pitch, rate) =
            pick_non_narrator_defaults(&p.gender, &p.age_group, &p.personality, &p.name, narrator_voice);
        arr.push(serde_json::json!({
            "id": p.id,
            "name": p.name,
            "aliases": p.aliases,
            "tier": p.tier,
            "gender": p.gender,
            "ageGroup": p.age_group,
            "personality": p.personality,
            "voiceTemplate": tpl,
            "voice": voice,
            "pitch": pitch,
            "rate": rate,
            "locked": false,
            "archived": p.archived,
            "firstChapter": p.first_chapter,
            "lastChapter": p.last_chapter,
            "dialogueChapterCount": p.dialogue_chapters.len(),
            "totalLines": p.total_lines,
            "lastSeenChapter": p.last_seen_chapter,
            "dialogueChapters": p.dialogue_chapters,
        }));
    }

    root["characters"] = serde_json::Value::Array(arr);
    storage.write_json_atomic_public(&path, &root)
}

#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CharacterChapterSyncSummary {
    pub updated_chapters: usize,
    pub marked_for_reanalysis: usize,
    pub dialogue_chapters: Vec<usize>,
}

/// Immediately update cached AI speaker annotations on already-listened chapters and
/// mark them so that re-listening re-runs AI analysis for related dialogue.
pub(crate) fn sync_character_to_chapter_caches(
    storage: &Storage,
    book_id: &str,
    profile: &CharacterProfile,
    old_name: Option<&str>,
    mark_for_reanalysis: bool,
) -> CharacterChapterSyncSummary {
    let mut summary = CharacterChapterSyncSummary::default();
    let Ok(dir) = roles_dir(storage, book_id) else {
        return summary;
    };
    let ch_dir = dir.join("chapters");
    if !ch_dir.exists() {
        return summary;
    }

    let names: Vec<String> = {
        let mut v = vec![profile.name.clone()];
        for a in &profile.aliases {
            v.push(a.clone());
        }
        if let Some(on) = old_name {
            if !on.trim().is_empty() && !v.iter().any(|x| x == on) {
                v.push(on.to_string());
            }
        }
        v.into_iter().filter(|s| s.trim().chars().count() >= 2).collect()
    };

    let mut touched_chapters: Vec<usize> = profile.dialogue_chapters.clone();
    let mut updated_files: Vec<(PathBuf, ChapterAnalysisCacheWithDirty)> = Vec::new();

    if let Ok(rd) = fs::read_dir(&ch_dir) {
        for entry in rd.flatten() {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            let Some(file_ch) = chapter_index_from_file(&path) else {
                continue;
            };
            let Some(mut cache) = load_chapter_cache(&dir, file_ch) else {
                continue;
            };
            let ch_idx = cache.chapter_index;
            let mut touched = 0usize;

            for raw in cache.raw_assignments.iter_mut() {
                if raw.is_narration {
                    continue;
                }
                let matches_name = names.iter().any(|n| norm_person_name(n) == norm_person_name(&raw.speaker));
                if matches_name {
                    touched += 1;
                    raw.speaker = profile.name.clone();
                    if !profile.gender.is_empty() {
                        raw.gender = profile.gender.clone();
                    }
                    if !profile.age_group.is_empty() {
                        raw.age_group = profile.age_group.clone();
                    }
                    if !profile.personality.is_empty() {
                        raw.personality = profile.personality.iter().take(8).cloned().collect();
                    }
                    raw.importance = profile.tier.clone();
                    if !profile.archived && profile.tier != "C" {
                        raw.is_generic = false;
                    }
                }
            }

            // Also check cached chapter text: if this promoted (active non-C) character is mentioned
            // in the chapter even though previous AI analysis didn't assign lines to them,
            // mark chapter for re-analysis so re-listening picks them up.
            let mut mention_hit = false;
            if mark_for_reanalysis && !profile.archived && profile.tier != "C" {
                if let Some(body) = crate::ai::rag::load_local_chapter(storage, book_id, book_id == "demo-guide", ch_idx) {
                    let text = body.paragraphs.join("\n");
                    mention_hit = names.iter().any(|n| !n.trim().is_empty() && text.contains(n.as_str()));
                }
            }

            if touched > 0 || mention_hit {
                if !touched_chapters.contains(&ch_idx) {
                    touched_chapters.push(ch_idx);
                }
                if mark_for_reanalysis {
                    for n in &names {
                        if !cache.dirty_role_names.iter().any(|x| norm_person_name(x) == norm_person_name(n)) {
                            cache.dirty_role_names.push(n.clone());
                        }
                    }
                    summary.marked_for_reanalysis += 1;
                }
                updated_files.push((path, cache));
            }
        }
    }

    summary.updated_chapters = updated_files.len();
    touched_chapters.sort_unstable();
    touched_chapters.dedup();
    summary.dialogue_chapters = touched_chapters;
    for (path, cache) in updated_files {
        if let Ok(s) = serde_json::to_string_pretty(&cache) {
            let _ = write_text_atomic(&path, &s);
        }
    }
    summary
}

type ChapterAnalysisCacheWithDirty = super::types::ChapterAnalysisCache;

#[cfg(test)]
#[path = "sync_tests.rs"]
mod sync_tests;
