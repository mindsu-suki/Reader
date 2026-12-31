use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::models::BookAiMemory;
use crate::storage::{write_text_atomic, Storage};

use super::templates::{
    is_generic_role_name, normalize_emotion, select_template_id_excluding,
    template_defaults_excluding, DEFAULT_NARRATOR_VOICE,
};
use super::types::{
    CharacterIndexEntry, ChapterAnalysisCache, RawAssignment, RoleCharacter,
    StoredCharacterIndex, StoredRoleCharacters, TtsSegmentAnnotation,
};

pub const ARCHIVE_GAP_CHAPTERS: usize = 50;
pub const PROMOTE_B_CHAPTERS: usize = 3;
pub const PROMOTE_A_CHAPTERS: usize = 10;
const INDEX_CHAPTER_WINDOW: usize = 5;

pub fn roles_dir(storage: &Storage, book_id: &str) -> Result<PathBuf, String> {
    Ok(storage.book_tts_roles_dir(book_id)?)
}

fn voices_path(dir: &Path) -> PathBuf {
    dir.join("voices.json")
}

fn index_path(dir: &Path) -> PathBuf {
    dir.join("character-index.json")
}

fn chapters_dir(dir: &Path) -> PathBuf {
    dir.join("chapters")
}

pub fn chapter_cache_path(dir: &Path, chapter_index: usize) -> PathBuf {
    chapters_dir(dir).join(format!("{chapter_index}.json"))
}

pub fn read_json_file<T: serde::de::DeserializeOwned + Default>(path: &Path) -> T {
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<T>(&raw).ok())
        .unwrap_or_default()
}

pub fn write_json_file<T: serde::Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let raw = serde_json::to_string_pretty(value).map_err(|e| format!("序列化失败: {e}"))?;
    write_text_atomic(path, &raw)
}

pub fn load_characters(dir: &Path) -> Vec<RoleCharacter> {
    read_json_file::<StoredRoleCharacters>(&voices_path(dir)).characters
}

pub fn save_characters(dir: &Path, characters: &[RoleCharacter]) -> Result<(), String> {
    write_json_file(
        &voices_path(dir),
        &StoredRoleCharacters {
            version: 1,
            characters: characters.to_vec(),
        },
    )
}

pub fn load_index(dir: &Path) -> Vec<CharacterIndexEntry> {
    read_json_file::<StoredCharacterIndex>(&index_path(dir)).entries
}

pub fn save_index(dir: &Path, entries: &[CharacterIndexEntry]) -> Result<(), String> {
    write_json_file(
        &index_path(dir),
        &StoredCharacterIndex {
            version: 1,
            entries: entries.to_vec(),
        },
    )
}

pub fn load_chapter_cache(dir: &Path, chapter_index: usize) -> Option<ChapterAnalysisCache> {
    let path = chapter_cache_path(dir, chapter_index);
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

pub fn save_chapter_cache(dir: &Path, cache: &ChapterAnalysisCache) -> Result<(), String> {
    write_json_file(&chapter_cache_path(dir, cache.chapter_index), cache)
}

pub fn clear_analysis_cache_files(dir: &Path) -> Result<(), String> {
    let ch_dir = chapters_dir(dir);
    if ch_dir.exists() {
        fs::remove_dir_all(&ch_dir).map_err(|e| format!("清理配音分析缓存失败: {e}"))?;
    }
    // Also drop un-promoted index entries so re-analysis starts clean, while voices.json
    // (especially locked voice settings) is never touched.
    let _ = save_index(dir, &[]);
    // Only re-open active chapters on future commits; archived roles keep their archive
    // status and voice memory so re-listening earlier chapters cannot resurrect them.
    let mut chars = load_characters(dir);
    for c in chars.iter_mut() {
        c.dialogue_chapters.clear();
        c.dialogue_chapter_count = 0;
        c.total_lines = 0;
    }
    let _ = save_characters(dir, &chars);
    Ok(())
}

pub fn chapter_content_hash(title: &str, paragraphs: &[String]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"reader-tts-roles-v1\n");
    hasher.update(title.as_bytes());
    hasher.update(b"\n");
    hasher.update(paragraphs.join("\n").as_bytes());
    hex_lower(&hasher.finalize())
}

pub fn stable_temp_id(key: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(key.as_bytes());
    let hex = hex_lower(&hasher.finalize());
    format!("tmp_{}", &hex[..12])
}

pub fn stable_char_id(name: &str, chapter: usize) -> String {
    let mut hasher = Sha256::new();
    hasher.update(format!("{chapter}:{name}").as_bytes());
    let hex = hex_lower(&hasher.finalize());
    format!("ch_{}", &hex[..12])
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

pub fn speaker_index_key(name: &str, chapter_index: usize, force_generic: bool) -> (String, bool, usize) {
    let clean = name.trim();
    let generic = force_generic || is_generic_role_name(clean);
    let window = chapter_index / INDEX_CHAPTER_WINDOW;
    if generic {
        (format!("scene:{window}:{clean}"), true, window)
    } else {
        (format!("name:{clean}"), false, window)
    }
}

pub fn find_character_by_name_or_alias(
    characters: &[RoleCharacter],
    name: &str,
    max_chapter: Option<usize>,
) -> Option<usize> {
    let target = name.trim();
    if target.is_empty() || is_generic_role_name(target) {
        return None;
    }
    characters.iter().position(|c| {
        if let Some(max_ch) = max_chapter {
            if c.first_chapter > max_ch {
                return false;
            }
        }
        c.name == target || c.aliases.iter().any(|a| a == target)
    })
}

pub fn find_index_by_name_or_alias<'a>(
    entries: &'a [CharacterIndexEntry],
    name: &str,
    chapter_index: usize,
) -> Option<&'a CharacterIndexEntry> {
    let target = name.trim();
    if target.is_empty() {
        return None;
    }
    let (key, _, _) = speaker_index_key(target, chapter_index, is_generic_role_name(target));
    if let Some(hit) = entries.iter().find(|e| e.key == key) {
        return Some(hit);
    }
    if is_generic_role_name(target) {
        return None;
    }
    entries
        .iter()
        .find(|e| e.name == target || e.aliases.iter().any(|a| a == target))
}

pub fn push_unique_bounded(vec: &mut Vec<usize>, value: usize, max_len: usize) {
    if !vec.contains(&value) {
        vec.push(value);
        vec.sort_unstable();
    }
    if vec.len() > max_len {
        let drop_n = vec.len() - max_len;
        vec.drain(0..drop_n);
    }
}

pub fn push_unique_string(vec: &mut Vec<String>, value: &str, max_len: usize) {
    let v = value.trim();
    if v.is_empty() || vec.iter().any(|x| x == v) {
        return;
    }
    vec.push(v.to_string());
    if vec.len() > max_len {
        vec.truncate(max_len);
    }
}

fn merge_alias_lists(target: &mut Vec<String>, incoming: &[String], primary: &str) {
    for a in incoming {
        let t = a.trim();
        if t.is_empty() || t == primary {
            continue;
        }
        push_unique_string(target, t, 24);
    }
}

/// Core per-book commit transaction (pure in-memory + atomic file writes, safe inside book mutex).
/// Returns the persisted (or preview-local) character view for resolving segment voices.
pub fn commit_chapter_assignments(
    dir: &Path,
    chapter_index: usize,
    raw_assignments: &[RawAssignment],
    narrator_voice: &str,
) -> Result<Vec<RoleCharacter>, String> {
    commit_chapter_assignments_inner(dir, chapter_index, raw_assignments, None, narrator_voice)
}

/// Same commit rules, but reconciles `total_lines` against a previous commit of the same
/// chapter so forced re-analysis never inflates dialogue counts.
pub fn commit_chapter_assignments_reconciled(
    dir: &Path,
    chapter_index: usize,
    raw_assignments: &[RawAssignment],
    previous_raw: &[RawAssignment],
    narrator_voice: &str,
) -> Result<Vec<RoleCharacter>, String> {
    let mut prev_counts: HashMap<String, usize> = HashMap::new();
    for raw in previous_raw {
        if raw.is_narration || raw.speaker.trim().is_empty() || raw.speaker.trim() == "旁白" {
            continue;
        }
        let generic = raw.is_generic || is_generic_role_name(raw.speaker.trim());
        let (key, _, _) = speaker_index_key(raw.speaker.trim(), chapter_index, generic);
        *prev_counts.entry(key).or_insert(0) += 1;
    }
    commit_chapter_assignments_inner(
        dir,
        chapter_index,
        raw_assignments,
        Some(&prev_counts),
        narrator_voice,
    )
}

fn commit_chapter_assignments_inner(
    dir: &Path,
    chapter_index: usize,
    raw_assignments: &[RawAssignment],
    previous_counts: Option<&HashMap<String, usize>>,
    narrator_voice: &str,
) -> Result<Vec<RoleCharacter>, String> {
    let mut characters = load_characters(dir);
    let mut index = load_index(dir);
    let narrator = effective_narrator_voice(narrator_voice);

    // Count dialogue lines per speaker (deduplicated by speaker key within this chapter).
    let mut per_key: HashMap<String, Vec<(&RawAssignment, String, bool, usize)>> = HashMap::new();
    for raw in raw_assignments {
        if raw.is_narration || raw.speaker.trim().is_empty() || raw.speaker.trim() == "旁白" {
            continue;
        }
        if raw.confidence < 0.5 && is_generic_role_name(&raw.speaker) {
            // Low confidence pronoun still speaks if AI kept it as a character.
        }
        let clean_speaker = raw.speaker.trim();
        let generic = raw.is_generic || is_generic_role_name(clean_speaker);
        let (key, _, window) = speaker_index_key(clean_speaker, chapter_index, generic);
        per_key
            .entry(key)
            .or_default()
            .push((raw, clean_speaker.to_string(), generic, window));
    }

    let current_per_keys: HashSet<String> = per_key.keys().cloned().collect();
    for (key, group) in per_key {
        let lines = group.len();
        let prev_lines = previous_counts
            .and_then(|map| map.get(&key).copied())
            .unwrap_or(0);
        let sample = group[0].0;
        let name = group[0].1.clone();
        let is_generic = group[0].2;
        let window = group[0].3;

        if !is_generic {
            if let Some(pos) = find_character_by_name_or_alias(&characters, &name, None) {
                let c = &mut characters[pos];
                let already_counted = c.dialogue_chapters.contains(&chapter_index);
                let reappears_in_newer_chapter = chapter_index > c.last_chapter;
                if lines > 0 || previous_counts.is_none() {
                    push_unique_bounded(&mut c.dialogue_chapters, chapter_index, 2048);
                } else {
                    c.dialogue_chapters.retain(|ch| *ch != chapter_index);
                }
                c.dialogue_chapter_count = c.dialogue_chapters.len();
                if let Some(_) = previous_counts {
                    c.total_lines = (c.total_lines as isize + lines as isize - prev_lines as isize).max(0) as usize;
                } else if !already_counted {
                    c.total_lines = c.total_lines.saturating_add(lines);
                }
                c.first_chapter = c.first_chapter.min(chapter_index);
                c.last_chapter = c.last_chapter.max(chapter_index);
                c.last_seen_chapter = c.last_seen_chapter.max(chapter_index);
                if sample.gender != "unknown" && !sample.gender.is_empty() && c.gender == "unknown" {
                    c.gender = sample.gender.clone();
                }
                if sample.age_group != "unknown" && !sample.age_group.is_empty() {
                    if c.age_group.is_empty() || c.age_group == "unknown" {
                        c.age_group = sample.age_group.clone();
                    }
                }
                for p in &sample.personality {
                    push_unique_string(&mut c.personality, p, 8);
                }
                // Reappearing an archived B-tier role un-archives it ONLY when it speaks
                // in a chapter after its last known appearance. Re-listening to old chapters
                // must not bring retired characters back into the active cast.
                if c.archived && !c.locked && c.tier == "B" && reappears_in_newer_chapter {
                    c.archived = false;
                }
                if c.voice == narrator {
                    rebind_character_voice_excluding(c, &narrator);
                }
                // Index carries any earlier pre-promotion chapters for statistics continuity.
                let mut merged_history: Vec<usize> = c.dialogue_chapters.clone();
                if let Some(idx_pos) = index.iter().position(|e| e.name == c.name || e.key == key) {
                    for ch in &index[idx_pos].dialogue_chapters {
                        push_unique_bounded(&mut merged_history, *ch, 2048);
                    }
                    index.remove(idx_pos);
                }
                if previous_counts.is_some() && lines == 0 {
                    merged_history.retain(|ch| *ch != chapter_index);
                }
                for ch in &merged_history {
                    push_unique_bounded(&mut c.dialogue_chapters, *ch, 2048);
                }
                c.dialogue_chapter_count = c.dialogue_chapters.len();
                continue;
            }

            // Check if this speaker is already tracked as a temporary index entry.
            if let Some(pos) = index.iter().position(|e| e.key == key) {
                let entry = &mut index[pos];
                let already_counted = entry.dialogue_chapters.contains(&chapter_index);
                if lines > 0 || previous_counts.is_none() {
                    push_unique_bounded(&mut entry.dialogue_chapters, chapter_index, 64);
                    push_unique_bounded(&mut entry.windows, window, 64);
                } else {
                    entry.dialogue_chapters.retain(|ch| *ch != chapter_index);
                }
                if let Some(_) = previous_counts {
                    entry.total_lines = (entry.total_lines as isize + lines as isize - prev_lines as isize).max(0) as usize;
                } else if !already_counted {
                    entry.total_lines = entry.total_lines.saturating_add(lines);
                }
                entry.first_chapter = entry.first_chapter.min(chapter_index);
                entry.last_chapter = entry.last_chapter.max(chapter_index);
                if entry.gender == "unknown" && !sample.gender.is_empty() {
                    entry.gender = sample.gender.clone();
                }
                if entry.age_group == "unknown" && !sample.age_group.is_empty() {
                    entry.age_group = sample.age_group.clone();
                }
                for p in &sample.personality {
                    push_unique_string(&mut entry.personality, p, 8);
                }
                if entry.voice == narrator {
                    rebind_index_voice_excluding(entry, &narrator);
                }
                // Promotion check from index (non-generic named characters).
                if !entry.dialogue_chapters.is_empty() {
                    let count = entry.dialogue_chapters.len();
                    let importance = sample.importance.as_str();
                    if count >= PROMOTE_B_CHAPTERS || matches!(importance, "A" | "S") {
                        let target_tier = if count >= PROMOTE_A_CHAPTERS || importance == "S" {
                            "S"
                        } else if importance == "A" || count >= PROMOTE_A_CHAPTERS {
                            if importance == "S" { "S" } else { "A" }
                        } else {
                            "B"
                        };
                        // If importance == A but count < 3 and not obviously elder/title role, keep B unless AI says important.
                        let target_tier = if importance == "A" {
                            "A"
                        } else {
                            target_tier
                        };
                        let mut c = role_from_index_entry(entry, target_tier);
                        c.dialogue_chapters = entry.dialogue_chapters.clone();
                        c.dialogue_chapter_count = c.dialogue_chapters.len();
                        characters.push(c);
                        index.remove(pos);
                    }
                }
            } else {
                if lines == 0 && previous_counts.is_some() {
                    continue;
                }
                let importance = match sample.importance.as_str() {
                    "S" => "S",
                    "A" => "A",
                    _ => "",
                };
                if importance == "S" || importance == "A" {
                    let tid = select_template_id_excluding(
                        &sample.gender,
                        &sample.age_group,
                        &sample.personality,
                        &name,
                        "",
                        &narrator,
                    );
                    let (tpl, voice, pitch, rate) = template_defaults_excluding(&tid, &narrator);
                    let mut dialogue_chapters = vec![chapter_index];
                    dialogue_chapters.sort_unstable();
                    let mut aliases = Vec::new();
                    merge_alias_lists(&mut aliases, &[], &name);
                    characters.push(RoleCharacter {
                        id: stable_char_id(&name, chapter_index),
                        name: name.clone(),
                        aliases,
                        tier: importance.to_string(),
                        gender: if sample.gender.is_empty() { "unknown".into() } else { sample.gender.clone() },
                        age_group: if sample.age_group.is_empty() { "unknown".into() } else { sample.age_group.clone() },
                        personality: sample.personality.iter().take(8).cloned().collect(),
                        voice_template: tpl,
                        voice,
                        pitch,
                        rate,
                        locked: false,
                        archived: false,
                        first_chapter: chapter_index,
                        last_chapter: chapter_index,
                        dialogue_chapter_count: 1,
                        total_lines: lines,
                        last_seen_chapter: chapter_index,
                        dialogue_chapters,
                    });
                } else {
                    let tid = select_template_id_excluding(
                        &sample.gender,
                        &sample.age_group,
                        &sample.personality,
                        &name,
                        "",
                        &narrator,
                    );
                    let (tpl, voice, pitch, rate) = template_defaults_excluding(&tid, &narrator);
                    index.push(CharacterIndexEntry {
                        key: key.clone(),
                        name: name.clone(),
                        aliases: Vec::new(),
                        gender: sample.gender.clone(),
                        age_group: sample.age_group.clone(),
                        personality: sample.personality.iter().take(8).cloned().collect(),
                        voice_template: tpl,
                        voice,
                        pitch,
                        rate,
                        first_chapter: chapter_index,
                        last_chapter: chapter_index,
                        dialogue_chapters: vec![chapter_index],
                        windows: vec![window],
                        total_lines: lines,
                    });
                }
            }
        } else {
            // Generic role (e.g. shop waiter) stays scene-scoped; never merges across far chapters.
            // Promotion to B is allowed only if it recurs across many chapters and multiple scene windows.
            if let Some(pos) = index.iter().position(|e| e.key == key) {
                let entry = &mut index[pos];
                let already_counted = entry.dialogue_chapters.contains(&chapter_index);
                if lines > 0 || previous_counts.is_none() {
                    push_unique_bounded(&mut entry.dialogue_chapters, chapter_index, 64);
                    push_unique_bounded(&mut entry.windows, window, 64);
                } else {
                    entry.dialogue_chapters.retain(|ch| *ch != chapter_index);
                }
                if let Some(_) = previous_counts {
                    entry.total_lines = (entry.total_lines as isize + lines as isize - prev_lines as isize).max(0) as usize;
                } else if !already_counted {
                    entry.total_lines = entry.total_lines.saturating_add(lines);
                }
                entry.last_chapter = entry.last_chapter.max(chapter_index);
            } else {
                if lines == 0 && previous_counts.is_some() {
                    continue;
                }
                let tid = select_template_id_excluding(
                    &sample.gender,
                    &sample.age_group,
                    &sample.personality,
                    &name,
                    "",
                    &narrator,
                );
                let (tpl, voice, pitch, rate) = template_defaults_excluding(&tid, &narrator);
                index.push(CharacterIndexEntry {
                    key: key.clone(),
                    name: name.clone(),
                    aliases: Vec::new(),
                    gender: sample.gender.clone(),
                    age_group: sample.age_group.clone(),
                    personality: sample.personality.iter().take(8).cloned().collect(),
                    voice_template: tpl,
                    voice,
                    pitch,
                    rate,
                    first_chapter: chapter_index,
                    last_chapter: chapter_index,
                    dialogue_chapters: vec![chapter_index],
                    windows: vec![window],
                    total_lines: lines,
                });
            }
        }
    }

    // Reconcile speakers from the previous committed version that no longer speak in this chapter.
    if let Some(prev_map) = previous_counts {
        for (prev_key, prev_lines) in prev_map {
            if current_per_keys.contains(prev_key) || *prev_lines == 0 {
                continue;
            }
            if prev_key.starts_with("scene:") {
                if let Some(entry) = index.iter_mut().find(|e| e.key.as_str() == prev_key.as_str()) {
                    entry.total_lines = entry.total_lines.saturating_sub(*prev_lines);
                    entry.dialogue_chapters.retain(|ch| *ch != chapter_index);
                }
            } else if let Some(name) = prev_key.strip_prefix("name:") {
                if let Some(pos) = find_character_by_name_or_alias(&characters, name, None) {
                    let c = &mut characters[pos];
                    c.total_lines = c.total_lines.saturating_sub(*prev_lines);
                    // Only drop this chapter from history if another speaker sharing this character
                    // did not keep lines in the chapter (same character cannot be two keys, so safe).
                    c.dialogue_chapters.retain(|ch| *ch != chapter_index);
                    c.dialogue_chapter_count = c.dialogue_chapters.len();
                } else if let Some(entry) = index.iter_mut().find(|e| e.key.as_str() == prev_key.as_str() || e.name == name) {
                    entry.total_lines = entry.total_lines.saturating_sub(*prev_lines);
                    entry.dialogue_chapters.retain(|ch| *ch != chapter_index);
                }
            }
        }
        index.retain(|e| !e.dialogue_chapters.is_empty() || e.total_lines > 0);
    }

    // Bound unpromoted C-tier index growth: one-off named passersby and old generic scene
    // windows are LRU-evicted above caps so a 2000-chapter book never accumulates thousands
    // of transient index entries. Promoted characters live in voices.json and are never touched.
    const MAX_NAMED_INDEX_ENTRIES: usize = 600;
    const MAX_GENERIC_INDEX_ENTRIES: usize = 120;
    evict_stale_index_entries(&mut index, chapter_index, MAX_NAMED_INDEX_ENTRIES, MAX_GENERIC_INDEX_ENTRIES);

    // Apply promotions for B -> A by chapter count, and A/S preservation.
    for c in characters.iter_mut() {
        if c.tier == "B" && c.dialogue_chapters.len() >= PROMOTE_A_CHAPTERS {
            c.tier = "A".to_string();
        }
    }

    // Apply automatic archiving of B-tier roles absent from > 50 processed chapters.
    for c in characters.iter_mut() {
        if c.tier == "B" && !c.locked && !c.archived {
            if chapter_index > c.last_chapter
                && chapter_index.saturating_sub(c.last_chapter) > ARCHIVE_GAP_CHAPTERS
            {
                c.archived = true;
            }
        }
    }

    for c in characters.iter_mut() {
        if c.voice == narrator {
            rebind_character_voice_excluding(c, &narrator);
        }
    }
    for entry in index.iter_mut() {
        if entry.voice == narrator {
            rebind_index_voice_excluding(entry, &narrator);
        }
    }

    save_characters(dir, &characters)?;
    save_index(dir, &index)?;
    Ok(characters)
}

fn rebind_voice_fields(
    gender: &str,
    age_group: &str,
    personality: &[String],
    name: &str,
    locked: bool,
    narrator: &str,
    old_pitch: i32,
    old_rate: i32,
) -> (String, String, i32, i32) {
    let tid = select_template_id_excluding(gender, age_group, personality, name, "", narrator);
    let (tpl, voice, pitch, rate) = template_defaults_excluding(&tid, narrator);
    if locked {
        (tpl, voice, old_pitch, old_rate)
    } else {
        (tpl, voice, pitch, rate)
    }
}

fn rebind_character_voice_excluding(c: &mut RoleCharacter, narrator: &str) {
    let (tpl, voice, pitch, rate) = rebind_voice_fields(
        &c.gender,
        &c.age_group,
        &c.personality,
        &c.name,
        c.locked,
        narrator,
        c.pitch,
        c.rate,
    );
    c.voice_template = tpl;
    c.voice = voice;
    c.pitch = pitch;
    c.rate = rate;
}

fn rebind_index_voice_excluding(entry: &mut CharacterIndexEntry, narrator: &str) {
    let (tpl, voice, pitch, rate) = rebind_voice_fields(
        &entry.gender,
        &entry.age_group,
        &entry.personality,
        &entry.name,
        false,
        narrator,
        entry.pitch,
        entry.rate,
    );
    entry.voice_template = tpl;
    entry.voice = voice;
    entry.pitch = pitch;
    entry.rate = rate;
}

fn evict_stale_index_entries(
    index: &mut Vec<CharacterIndexEntry>,
    _current_chapter: usize,
    max_named: usize,
    max_generic: usize,
) {
    evict_by_last_chapter(index, max_named, false);
    evict_by_last_chapter(index, max_generic, true);
}

fn evict_by_last_chapter(
    index: &mut Vec<CharacterIndexEntry>,
    max_count: usize,
    generic: bool,
) {
    let count = index
        .iter()
        .filter(|e| e.key.starts_with("scene:") == generic)
        .count();
    if count <= max_count {
        return;
    }
    let mut candidates: Vec<(usize, usize)> = index
        .iter()
        .enumerate()
        .filter(|(_, e)| e.key.starts_with("scene:") == generic)
        .map(|(i, e)| (i, e.last_chapter))
        .collect();
    candidates.sort_by_key(|(_, last_ch)| *last_ch);
    let mut remove_ids: Vec<usize> = candidates
        .into_iter()
        .take(count - max_count)
        .map(|(i, _)| i)
        .collect();
    remove_ids.sort_unstable_by(|a, b| b.cmp(a));
    for i in remove_ids {
        index.remove(i);
    }
}

pub fn role_from_index_entry(entry: &CharacterIndexEntry, tier: &str) -> RoleCharacter {
    RoleCharacter {
        id: stable_char_id(&entry.name, entry.first_chapter),
        name: entry.name.clone(),
        aliases: entry.aliases.clone(),
        tier: tier.to_string(),
        gender: entry.gender.clone(),
        age_group: entry.age_group.clone(),
        personality: entry.personality.clone(),
        voice_template: entry.voice_template.clone(),
        voice: entry.voice.clone(),
        pitch: entry.pitch,
        rate: entry.rate,
        locked: false,
        archived: false,
        first_chapter: entry.first_chapter,
        last_chapter: entry.last_chapter,
        dialogue_chapter_count: entry.dialogue_chapters.len(),
        total_lines: entry.total_lines,
        last_seen_chapter: entry.last_chapter,
        dialogue_chapters: entry.dialogue_chapters.clone(),
    }
}

pub fn effective_narrator_voice(narrator_voice: &str) -> String {
    let v = narrator_voice.trim();
    if v.is_empty() {
        DEFAULT_NARRATOR_VOICE.to_string()
    } else {
        v.to_string()
    }
}

/// Build final segment annotations for pieces, resolving fixed voices + avoiding same-scene collisions.
pub fn build_annotations_for_assignments(
    assignments: &[RawAssignment],
    characters: &[RoleCharacter],
    index: &[CharacterIndexEntry],
    chapter_index: usize,
    narrator_voice: &str,
) -> Vec<TtsSegmentAnnotation> {
    let narrator = effective_narrator_voice(narrator_voice);
    #[derive(Clone)]
    struct VoicePick {
        voice: String,
        pitch: i32,
        rate: i32,
        tier: String,
        display_name: String,
        character_id: Option<String>,
        template_id: String,
    }

    let mut picks: HashMap<String, VoicePick> = HashMap::new();
    let mut used_primary: HashSet<String> = HashSet::new();

    for raw in assignments {
        if raw.is_narration {
            continue;
        }
        let name = raw.speaker.trim();
        if name.is_empty() || name == "旁白" {
            continue;
        }
        let generic = raw.is_generic || is_generic_role_name(name);
        let (key, _, _) = speaker_index_key(name, chapter_index, generic);
        if picks.contains_key(&key) {
            continue;
        }
        if !generic {
            if let Some(c) = find_character_by_name_or_alias(characters, name, None)
                .map(|i| &characters[i])
            {
                if c.first_chapter <= chapter_index {
                    let (voice, template_id) = non_narrator_voice_for(
                        &c.voice,
                        &c.voice_template,
                        &c.gender,
                        &c.age_group,
                        &c.personality,
                        &c.name,
                        &narrator,
                    );
                    used_primary.insert(voice.clone());
                    picks.insert(
                        key.clone(),
                        VoicePick {
                            voice,
                            pitch: c.pitch,
                            rate: c.rate,
                            tier: c.tier.clone(),
                            display_name: c.name.clone(),
                            character_id: Some(c.id.clone()),
                            template_id,
                        },
                    );
                    continue;
                }
            }
            if let Some(entry) = find_index_by_name_or_alias(index, name, chapter_index) {
                let (voice, template_id) = non_narrator_voice_for(
                    &entry.voice,
                    &entry.voice_template,
                    &entry.gender,
                    &entry.age_group,
                    &entry.personality,
                    &entry.name,
                    &narrator,
                );
                let mut pitch = entry.pitch;
                if used_primary.contains(&voice) {
                    pitch += if pitch >= 0 { -4 } else { 4 };
                }
                used_primary.insert(voice.clone());
                picks.insert(
                    key.clone(),
                    VoicePick {
                        voice,
                        pitch,
                        rate: entry.rate,
                        tier: "C".to_string(),
                        display_name: name.to_string(),
                        character_id: Some(stable_temp_id(&key)),
                        template_id,
                    },
                );
                continue;
            }
        }
        // New or unmapped generic speaker -> pick template & avoid clashing with fixed voices in scene.
        let tid = select_template_id_excluding(
            &raw.gender,
            &raw.age_group,
            &raw.personality,
            name,
            "",
            &narrator,
        );
        let (tpl, base_voice, base_pitch, base_rate) = template_defaults_excluding(&tid, &narrator);
        let mut pitch = base_pitch;
        if used_primary.contains(&base_voice) {
            let shift = if raw.gender == "female" { 4 } else { -4 };
            pitch = (pitch + shift).clamp(-40, 40);
        }
        used_primary.insert(base_voice.clone());
        picks.insert(
            key.clone(),
            VoicePick {
                voice: base_voice,
                pitch,
                rate: base_rate,
                tier: if generic { "C".to_string() } else { "B".to_string() },
                display_name: name.to_string(),
                character_id: Some(stable_temp_id(&key)),
                template_id: tpl,
            },
        );
    }

    let mut out = Vec::with_capacity(assignments.len());
    let mut by_id: HashMap<usize, TtsSegmentAnnotation> = HashMap::new();
    for raw in assignments {
        let ann = if raw.is_narration || raw.speaker.trim().is_empty() || raw.speaker.trim() == "旁白" {
            TtsSegmentAnnotation {
                id: raw.id,
                speaker_name: "旁白".to_string(),
                character_id: None,
                tier: "N".to_string(),
                is_narration: true,
                voice: narrator.clone(),
                pitch: 0,
                rate: 0,
                emotion: "neutral".to_string(),
                confidence: raw.confidence,
                template_id: "narrator".to_string(),
            }
        } else {
            let name = raw.speaker.trim();
            let generic = raw.is_generic || is_generic_role_name(name);
            let (key, _, _) = speaker_index_key(name, chapter_index, generic);
            let pick = picks.get(&key).cloned();
            match pick {
                Some(p) => TtsSegmentAnnotation {
                    id: raw.id,
                    speaker_name: p.display_name,
                    character_id: p.character_id,
                    tier: p.tier,
                    is_narration: false,
                    voice: p.voice,
                    pitch: p.pitch,
                    rate: p.rate,
                    emotion: normalize_emotion(&raw.emotion),
                    confidence: raw.confidence,
                    template_id: p.template_id,
                },
                None => TtsSegmentAnnotation {
                    id: raw.id,
                    speaker_name: "旁白".to_string(),
                    character_id: None,
                    tier: "N".to_string(),
                    is_narration: true,
                    voice: narrator.clone(),
                    pitch: 0,
                    rate: 0,
                    emotion: "neutral".to_string(),
                    confidence: raw.confidence,
                    template_id: "narrator".to_string(),
                },
            }
        };
        by_id.insert(raw.id, ann.clone());
        out.push(ann);
    }
    out.sort_by_key(|a| a.id);
    out
}

fn non_narrator_voice_for(
    voice: &str,
    template_id: &str,
    gender: &str,
    age_group: &str,
    personality: &[String],
    name: &str,
    narrator: &str,
) -> (String, String) {
    if voice != narrator {
        return (voice.to_string(), template_id.to_string());
    }
    let tid = select_template_id_excluding(gender, age_group, personality, name, "", narrator);
    let (tpl, replacement, _, _) = template_defaults_excluding(&tid, narrator);
    (replacement, tpl)
}

/// Select at most 30 spoiler-safe candidate characters for an AI prompt.
pub fn select_candidate_context(
    characters: &[RoleCharacter],
    index: &[CharacterIndexEntry],
    memory: &BookAiMemory,
    chapter_text: &str,
    chapter_index: usize,
) -> Vec<String> {
    const MAX_CANDIDATES: usize = 30;
    let mut out: Vec<String> = Vec::new();
    let mut seen_ids: HashSet<String> = HashSet::new();

    // Spoiler map from AI memory for chapters after chapter_index.
    let mut redacted_names: HashMap<String, bool> = HashMap::new();
    for m in &memory.characters {
        if m.last_chapter > chapter_index {
            redacted_names.insert(m.name.clone(), true);
            for a in &m.aliases {
                redacted_names.insert(a.clone(), true);
            }
        }
    }

    let push_candidate = |s: String, id: &str, out: &mut Vec<String>, seen_ids: &mut HashSet<String>| {
        if out.len() < MAX_CANDIDATES && seen_ids.insert(id.to_string()) {
            out.push(s);
        }
    };
    let format_character = |c: &RoleCharacter, suffix: &str, redact_aliases: bool| {
        let gender_cn = if c.gender == "female" {
            "女"
        } else if c.gender == "male" {
            "男"
        } else {
            "未知"
        };
        let alias_str = if redact_aliases {
            String::new()
        } else {
            c.aliases.join("/")
        };
        format!(
            "{}（ID:{}，{}，性别:{}，别名:{}{}）",
            c.name, c.id, c.tier, gender_cn, alias_str, suffix
        )
    };

    // 1) Direct name/alias matches in chapter text (up to 15).
    let mut direct: Vec<&RoleCharacter> = characters
        .iter()
        .filter(|c| {
            c.first_chapter <= chapter_index
                && (chapter_text.contains(&c.name)
                    || c.aliases.iter().any(|a| !a.is_empty() && chapter_text.contains(a)))
        })
        .collect();
    direct.sort_by(|a, b| b.last_chapter.cmp(&a.last_chapter));
    for c in direct.into_iter().take(15) {
        let s = format_character(c, "，本章出场", false);
        push_candidate(s, &c.id, &mut out, &mut seen_ids);
    }

    // 2) Other known characters sorted by nearest real appearance (up to 10).
    let mut recent: Vec<&RoleCharacter> = characters
        .iter()
        .filter(|c| c.first_chapter <= chapter_index && !seen_ids.contains(&c.id))
        .collect();
    recent.sort_by(|a, b| {
        let last_a = a.last_chapter.min(chapter_index);
        let last_b = b.last_chapter.min(chapter_index);
        (chapter_index - last_a)
            .cmp(&(chapter_index - last_b))
            .then_with(|| b.last_chapter.cmp(&a.last_chapter))
            .then_with(|| a.name.cmp(&b.name))
    });
    for c in recent.into_iter().take(10) {
        let last = c.last_chapter.min(chapter_index);
        let gap = chapter_index - last;
        let suffix = format!("，最近出场:第{last}章(距本章{gap}章)");
        let s = format_character(c, &suffix, false);
        push_candidate(s, &c.id, &mut out, &mut seen_ids);
    }

    // 3) S-tier core characters to fill up to 5 slots (filtered for spoilers).
    let mut core: Vec<&RoleCharacter> = characters
        .iter()
        .filter(|c| {
            c.first_chapter <= chapter_index
                && c.tier == "S"
                && !seen_ids.contains(&c.id)
        })
        .collect();
    core.sort_by(|a, b| b.dialogue_chapter_count.cmp(&a.dialogue_chapter_count));
    let mut core_added = 0usize;
    for c in core {
        if core_added >= 5 {
            break;
        }
        let before_len = out.len();
        let redacted = redacted_names.get(&c.name).copied().unwrap_or(false);
        let s = format_character(c, "", redacted);
        push_candidate(s, &c.id, &mut out, &mut seen_ids);
        if out.len() > before_len {
            core_added += 1;
        }
    }

    // 4) Up to 2 temporary characters from character-index.json appearing in this chapter.
    let mut idx_recent: Vec<&CharacterIndexEntry> = index
        .iter()
        .filter(|e| {
            e.first_chapter <= chapter_index
                && (chapter_text.contains(&e.name)
                    || e.aliases.iter().any(|a| !a.is_empty() && chapter_text.contains(a)))
                && !seen_ids.contains(&e.key)
        })
        .collect();
    idx_recent.sort_by(|a, b| b.last_chapter.cmp(&a.last_chapter));
    for e in idx_recent.into_iter().take(2) {
        push_candidate(
            format!("{}（临时角色，性别:{}）", e.name, e.gender),
            &e.key,
            &mut out,
            &mut seen_ids,
        );
    }

    out
}
