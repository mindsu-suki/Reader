mod analyze;
pub(crate) mod store;
mod templates;
pub(crate) mod types;

#[cfg(test)]
mod tests;

use tauri::State;

use crate::commands::{lock_unpoisoned, AppState};
use crate::models::BookKind;
use crate::storage::{validate_book_id, Storage};

use analyze::{production_ai_runner, run_analysis_with_runner, AnalyzeContext};
use store::{
    clear_analysis_cache_files, find_character_by_name_or_alias, load_characters, load_index,
    effective_narrator_voice, role_from_index_entry, roles_dir, save_characters,
    write_json_file,
};
use types::compute_role_stats;
use templates::{
    filter_templates_excluding_voice, select_template_id_excluding, template_defaults_excluding,
};
use types::{
    CharacterIndexEntry, RoleCharacter, RoleCharacterListResponse, StoredCharacterIndex,
    TtsAnalyzeChapterResponse, TtsAnalyzeInputPiece,
};

async fn fetch_missing_chapters_for_tts(
    app: &tauri::AppHandle,
    book_id: &str,
    chapter_index: usize,
    state: &AppState,
) {
    let book = {
        let books = lock_unpoisoned(&state.books);
        books.iter().find(|b| b.id == book_id).cloned()
    };
    let Some(book) = book else { return };
    if !matches!(
        book.kind,
        BookKind::Online | BookKind::SmartUrl | BookKind::Legado
    ) {
        return;
    }
    if state.storage.has_cached_chapter(book_id, chapter_index) {
        return;
    }
    if state.storage.load_chapters_meta_raw(book_id).is_none() {
        return;
    }
    // Reuse the normal chapter fetch & cache command logic.
    let chapter_meta = state
        .storage
        .load_chapters_meta_raw(book_id)
        .and_then(|list| list.get(chapter_index).cloned());
    let Some(meta) = chapter_meta else { return };
    let settings = lock_unpoisoned(&state.settings).clone();
    let content = match book.kind {
        BookKind::Online => {
            let sid = book.source_id.clone().unwrap_or_default();
            let src = {
                let sources = lock_unpoisoned(&state.sources);
                sources.iter().find(|s| s.id == sid).cloned()
            };
            crate::crawler::engine::fetch_online_chapter_content(
                &book.id,
                &meta,
                src.as_ref(),
                &settings.proxy_url,
                settings.enable_builtin_ad_clean,
                &settings.custom_clean_rules,
            )
            .await
        }
        BookKind::SmartUrl => {
            crate::crawler::engine::fetch_online_chapter_content(
                &book.id,
                &meta,
                None,
                &settings.proxy_url,
                settings.enable_builtin_ad_clean,
                &settings.custom_clean_rules,
            )
            .await
        }
        BookKind::Legado => {
            let server = book
                .legado_server
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| settings.legado_server_url.clone());
            crate::legado::fetch_legado_content(
                &server,
                &book.id,
                &book.path_or_url,
                &meta,
                &settings.proxy_url,
                settings.enable_builtin_ad_clean,
                &settings.custom_clean_rules,
            )
            .await
        }
        _ => return,
    };
    if let Ok(content) = content {
        let _ = state.storage.save_cached_chapter(&content);
    }
    let _ = app;
}

#[tauri::command]
pub async fn tts_analyze_chapter(
    book_id: String,
    chapter_index: usize,
    title: String,
    paragraphs: Vec<String>,
    pieces: Vec<TtsAnalyzeInputPiece>,
    narrator_voice: String,
    preview_only: Option<bool>,
    force: Option<bool>,
    request_id: Option<String>,
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<TtsAnalyzeChapterResponse, String> {
    validate_book_id(&book_id)?;
    // If caller only knows chapterIndex, fall back to cached chapter text when paragraphs/pieces are empty.
    let mut final_paragraphs = paragraphs;
    if final_paragraphs.is_empty() {
        let is_demo = book_id == "demo-guide"
            || lock_unpoisoned(&state.books)
                .iter()
                .any(|b| b.id == book_id && b.kind == BookKind::Demo);
        if is_demo {
            let c = crate::storage::demo_chapter_content(chapter_index);
            if chapter_index < 3 {
                final_paragraphs = c.paragraphs;
            }
        } else {
            fetch_missing_chapters_for_tts(&app, &book_id, chapter_index, &state).await;
            if let Some(c) = state.storage.load_cached_chapter(&book_id, chapter_index) {
                final_paragraphs = c.paragraphs;
            }
        }
    }
    let settings = lock_unpoisoned(&state.settings).clone();
    let memory = state.storage.load_book_ai_memory(&book_id);
    let runner = production_ai_runner(state.storage.clone(), settings.clone());
    let ctx = AnalyzeContext {
        storage: state.storage.clone(),
        settings,
        book_id,
        chapter_index,
        title,
        paragraphs: final_paragraphs,
        pieces,
        narrator_voice,
        preview_only: preview_only.unwrap_or(false),
        force: force.unwrap_or(false),
        request_id,
        memory,
    };
    run_analysis_with_runner(ctx, runner).await
}

#[tauri::command]
pub fn tts_get_characters(
    book_id: String,
    tier: Option<String>,
    include_archived: Option<bool>,
    query: Option<String>,
    limit: Option<usize>,
    narrator_voice: Option<String>,
    state: State<'_, AppState>,
) -> Result<RoleCharacterListResponse, String> {
    validate_book_id(&book_id)?;
    let dir = roles_dir(&state.storage, &book_id)?;
    let narrator = effective_narrator_voice(narrator_voice.as_deref().unwrap_or(""));
    let mut characters = load_characters(&dir);
    let stats = compute_role_stats(&characters);
    let tier_filter = tier.as_deref().map(str::trim).unwrap_or("");
    let q = query.as_deref().map(str::trim).unwrap_or("").to_lowercase();
    let include_archived_flag = include_archived.unwrap_or(false);

    if tier_filter == "C" {
        for e in load_index(&dir) {
            characters.push(role_from_index_entry(&e, "C"));
        }
    }
    characters.retain(|c| {
        if !q.is_empty() {
            let hit = c.name.to_lowercase().contains(&q)
                || c.aliases.iter().any(|a| a.to_lowercase().contains(&q));
            if !hit {
                return false;
            }
        }
        if tier_filter == "archived" {
            return c.archived;
        }
        if !tier_filter.is_empty() {
            return &c.tier == tier_filter;
        }
        if include_archived_flag {
            return true;
        }
        if c.archived {
            return false;
        }
        // Default home view: S, A, B (recent) + all locked characters. C-tier index entries are not shown.
        matches!(c.tier.as_str(), "S" | "A" | "B") || c.locked
    });

    for c in characters.iter_mut() {
        if c.voice == narrator {
            let tid = select_template_id_excluding(
                &c.gender,
                &c.age_group,
                &c.personality,
                &c.name,
                "",
                &narrator,
            );
            let (tpl, voice, _, _) = template_defaults_excluding(&tid, &narrator);
            c.voice_template = tpl;
            c.voice = voice;
        }
    }

    characters.sort_by(|a, b| {
        let rank = |t: &str| match t {
            "S" => 0,
            "A" => 1,
            "B" => 2,
            _ => 3,
        };
        rank(&a.tier)
            .cmp(&rank(&b.tier))
            .then_with(|| b.locked.cmp(&a.locked))
            .then_with(|| b.last_chapter.cmp(&a.last_chapter))
    });

    let default_limit = if !q.is_empty() || !tier_filter.is_empty() { 100 } else { 50 };
    let cap = limit.unwrap_or(default_limit).clamp(1, 200);
    characters.truncate(cap);

    Ok(RoleCharacterListResponse {
        characters,
        stats,
        templates: filter_templates_excluding_voice(&narrator),
    })
}

fn locate_character_mut(
    characters: &mut Vec<RoleCharacter>,
    character_id: Option<&str>,
    character_name: Option<&str>,
) -> Option<usize> {
    if let Some(id) = character_id.filter(|s| !s.trim().is_empty()) {
        if let Some(pos) = characters.iter().position(|c| &c.id == id.trim()) {
            return Some(pos);
        }
    }
    if let Some(name) = character_name.filter(|s| !s.trim().is_empty()) {
        let n = name.trim();
        if let Some(pos) = find_character_by_name_or_alias(characters, n, None) {
            return Some(pos);
        }
        if let Some(pos) = characters.iter().position(|c| c.name == n || c.aliases.iter().any(|a| a == n)) {
            return Some(pos);
        }
    }
    None
}

fn promote_index_to_character(
    dir: &std::path::Path,
    character_id: Option<&str>,
    character_name: Option<&str>,
) -> Result<Option<RoleCharacter>, String> {
    let mut entries = load_index(dir);
    let found_pos = entries.iter().position(|e| {
        character_id.map(|id| id == e.key || id == crate::tts::roles::store::stable_temp_id(&e.key)).unwrap_or(false)
            || character_name.map(|n| e.name == n || e.aliases.iter().any(|a| a == n)).unwrap_or(false)
    });
    if let Some(pos) = found_pos {
        let entry = entries.remove(pos);
        let c = role_from_index_entry(&entry, "B");
        save_character_index_entries(dir, &entries)?;
        // Merge with existing same-name character if one already exists.
        let mut chars = load_characters(dir);
        if let Some(existing) = find_character_by_name_or_alias(&chars, &entry.name, None) {
            return Ok(Some(chars[existing].clone()));
        }
        chars.push(c.clone());
        save_characters(dir, &chars)?;
        return Ok(Some(c));
    }
    Ok(None)
}

fn save_character_index_entries(
    dir: &std::path::Path,
    entries: &[CharacterIndexEntry],
) -> Result<(), String> {
    write_json_file(
        &dir.join("character-index.json"),
        &StoredCharacterIndex {
            version: 1,
            entries: entries.to_vec(),
        },
    )
}

#[tauri::command]
pub fn tts_update_character_voice(
    book_id: String,
    character_id: Option<String>,
    character_name: Option<String>,
    voice: String,
    pitch: i32,
    rate: i32,
    voice_template: Option<String>,
    locked: Option<bool>,
    tier: Option<String>,
    narrator_voice: Option<String>,
    state: State<'_, AppState>,
) -> Result<RoleCharacter, String> {
    validate_book_id(&book_id)?;
    let v = voice.trim().to_string();
    if v.is_empty() {
        return Err("音色不能为空".to_string());
    }
    let narrator = effective_narrator_voice(narrator_voice.as_deref().unwrap_or(""));
    if v == narrator {
        return Err("该音色已设为旁白音色，不能分配给角色".to_string());
    }
    let dir = roles_dir(&state.storage, &book_id)?;
    let mut chars = load_characters(&dir);
    let pos = match locate_character_mut(
        &mut chars,
        character_id.as_deref(),
        character_name.as_deref(),
    ) {
        Some(p) => p,
        None => {
            if let Some(c) = promote_index_to_character(
                &dir,
                character_id.as_deref(),
                character_name.as_deref(),
            )? {
                chars = load_characters(&dir);
                locate_character_mut(&mut chars, Some(&c.id), Some(&c.name)).unwrap_or_else(|| {
                    chars.push(c.clone());
                    chars.len() - 1
                })
            } else {
                // Allow creating a character profile directly from current speaker name.
                let name = character_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| "未找到该角色档案".to_string())?;
                let tid = select_template_id_excluding(
                    "unknown",
                    "unknown",
                    &[],
                    name,
                    "",
                    &narrator,
                );
                let (tpl, _, _, _) = template_defaults_excluding(&tid, &narrator);
                let nc = RoleCharacter {
                    id: format!("manual_{}", chapter_like_hash(name)),
                    name: name.to_string(),
                    aliases: Vec::new(),
                    tier: tier.clone().unwrap_or_else(|| "B".to_string()),
                    gender: "unknown".to_string(),
                    age_group: "unknown".to_string(),
                    personality: Vec::new(),
                    voice_template: tpl,
                    voice: v.clone(),
                    pitch: pitch.clamp(-50, 50),
                    rate: rate.clamp(-50, 100),
                    locked: locked.unwrap_or(true),
                    archived: false,
                    first_chapter: 0,
                    last_chapter: 0,
                    dialogue_chapter_count: 0,
                    total_lines: 0,
                    last_seen_chapter: 0,
                    dialogue_chapters: Vec::new(),
                };
                chars.push(nc);
                chars.len() - 1
            }
        }
    };

    {
        let c = &mut chars[pos];
        c.voice = v;
        c.pitch = pitch.clamp(-50, 50);
        c.rate = rate.clamp(-50, 100);
        if let Some(tid) = voice_template.filter(|s| !s.trim().is_empty()) {
            c.voice_template = tid;
        }
        c.locked = locked.unwrap_or(true);
        if let Some(t) = tier.as_deref().map(str::trim).filter(|s| matches!(*s, "S" | "A" | "B" | "C")) {
            c.tier = t.to_string();
        }
        if c.archived && (c.locked || matches!(c.tier.as_str(), "S" | "A")) {
            c.archived = false;
        }
    }
    let out = chars[pos].clone();
    save_characters(&dir, &chars)?;
    // Voice settings live outside chapter caches, but drop uncommitted previews so the
    // next listen refreshes every annotation with the newly saved voice.
    let ch_dir = dir.join("chapters");
    if ch_dir.exists() {
        if let Ok(rd) = std::fs::read_dir(&ch_dir) {
            for entry in rd.flatten() {
                let p = entry.path();
                if p.extension().and_then(|s| s.to_str()) == Some("json") {
                    let is_uncommitted = std::fs::read_to_string(&p)
                        .ok()
                        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
                        .map(|v| !v.get("committed").and_then(|b| b.as_bool()).unwrap_or(false))
                        .unwrap_or(true);
                    if is_uncommitted {
                        let _ = std::fs::remove_file(p);
                    }
                }
            }
        }
    }
    Ok(out)
}

fn chapter_like_hash(s: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(s.as_bytes());
    format!("{:x}", h.finalize())[..10].to_string()
}

#[tauri::command]
pub fn tts_reset_character_voice(
    book_id: String,
    character_id: Option<String>,
    character_name: Option<String>,
    narrator_voice: Option<String>,
    state: State<'_, AppState>,
) -> Result<RoleCharacter, String> {
    validate_book_id(&book_id)?;
    let narrator = effective_narrator_voice(narrator_voice.as_deref().unwrap_or(""));
    let dir = roles_dir(&state.storage, &book_id)?;
    let mut chars = load_characters(&dir);
    let pos = locate_character_mut(
        &mut chars,
        character_id.as_deref(),
        character_name.as_deref(),
    )
    .ok_or_else(|| "未找到该角色档案".to_string())?;
    {
        let c = &mut chars[pos];
        c.locked = false;
        let tid = select_template_id_excluding(
            &c.gender,
            &c.age_group,
            &c.personality,
            &c.name,
            "",
            &narrator,
        );
        let (tpl, voice, pitch, rate) = template_defaults_excluding(&tid, &narrator);
        c.voice_template = tpl;
        c.voice = voice;
        c.pitch = pitch;
        c.rate = rate;
    }
    let out = chars[pos].clone();
    save_characters(&dir, &chars)?;
    Ok(out)
}

#[tauri::command]
pub fn tts_cancel_analysis(
    request_id: Option<String>,
    book_id: Option<String>,
) -> Result<bool, String> {
    Ok(analyze::cancel_requests(
        request_id.as_deref(),
        book_id.as_deref(),
    ))
}

#[tauri::command]
pub fn tts_clear_analysis_cache(
    book_id: Option<String>,
    include_locked: Option<bool>,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let _ = include_locked;
    let storage: Storage = state.storage.clone();
    if let Some(bid) = book_id.filter(|s| !s.trim().is_empty()) {
        validate_book_id(&bid)?;
        analyze::cancel_requests(None, Some(&bid));
        let dir = roles_dir(&storage, &bid)?;
        clear_analysis_cache_files(&dir)?;
        return Ok(true);
    }
    // Clear all books' analysis caches while preserving voices.json.
    let books = lock_unpoisoned(&state.books).clone();
    for b in books {
        if let Ok(dir) = roles_dir(&storage, &b.id) {
            let _ = clear_analysis_cache_files(&dir);
        }
    }
    Ok(true)
}

