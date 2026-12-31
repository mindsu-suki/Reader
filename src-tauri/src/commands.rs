use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
#[cfg(desktop)]
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

#[cfg(desktop)]
use tauri::menu::MenuItem;
#[cfg(desktop)]
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use percent_encoding::percent_decode_str;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, State, WebviewWindow};
#[cfg(desktop)]
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use tokio::sync::Semaphore;

use crate::ai::client::{
    chat_completion_stream_with_effort_and_cancel, chat_completion_stream_with_progress,
    chat_completion_with_timeout, extract_json_block, list_models, truncate_chars,
    StreamCancelHandle, AI_META_TIMEOUT_SECS, AI_REASONING_EFFORT_DEFAULT,
    AI_STREAM_IDLE_TIMEOUT_SECS, AI_STREAM_TOTAL_TIMEOUT_SECS,
};
use crate::ai::memory::{
    build_memory_context, filter_memory_for_chapter, recap_recent_chapters,
    summarize_single_chapter, sync_chapters_batch_with_progress, MemoryClearGuard,
};
use crate::ai::rag::{load_local_chapter, search_book_bm25};
use crate::ai::source_gen::generate_source_rules;
use crate::books::epub::parse_epub_file;
use crate::books::txt::{build_chapter_content, parse_txt_file_with_title};
use crate::crawler::engine::{
    check_source_health, fetch_online_chapter_content, fetch_online_chapters, search_all_sources,
    test_rule_on_url,
};
use crate::crawler::http::{build_client, fetch_get, validate_public_http_url};
use crate::crawler::presets::{builtin_presets, parse_import_sources};
use crate::crawler::smart_extract::smart_extract_toc;
use crate::legado::{
    fetch_legado_bookshelf, fetch_legado_chapters, fetch_legado_content, normalize_server_url,
    sync_legado_progress, LegadoShelfItem,
};
use crate::models::{
    AiAskResponse, AiBookRecommendation, AiChapterSummaryResult, AiChatTurn,
    AiGeneratedSourceRules, AiMemorySyncResult, AiModelInfo, AiRecommendResult, AiRefineResult,
    AiTestResult, AiTextResult, AiUsageStats, AppBootstrap, AppSettings, BookAiMemory, BookKind,
    BookMemoryIndex, BookMeta, BookSource, Bookmark, ChapterContent, ChapterMeta, CustomFontMeta,
    RuleTestPreview, SearchResultItem, SourceHealthResult, TextSearchHit,
};
use crate::storage::{
    demo_chapter_content, demo_chapters_meta, pick_disguise_filename, stable_id, validate_book_id,
    write_bytes_atomic, write_text_atomic, Storage,
};

const MAX_HEALTH_CONCURRENCY: usize = 8;
const MAX_IMPORT_BYTES: usize = 64 * 1024 * 1024;
const MAX_FONT_BYTES: usize = 32 * 1024 * 1024;
const MAX_MOBILE_EXPORT_CONTENT_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileExportResult {
    pub path: String,
    pub filename: String,
    pub chapter_count: usize,
    pub content: Option<String>,
}

fn emit_books_sync(app: &AppHandle, books: &[BookMeta]) {
    #[cfg(desktop)]
    let _ = app.emit("sync:books", books);
    #[cfg(not(desktop))]
    let _ = (app, books);
}

fn emit_sources_sync(app: &AppHandle, sources: &[BookSource]) {
    #[cfg(desktop)]
    let _ = app.emit("sync:sources", sources);
    #[cfg(not(desktop))]
    let _ = (app, sources);
}

fn short_sha256_hex8(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(8);
    for b in &digest[..4] {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{:02x}", b);
    }
    hex
}

pub fn lock_unpoisoned<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn sanitize_scroll_ratio(ratio: f64) -> f64 {
    if ratio.is_finite() {
        ratio.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

fn normalize_local_path_key(path: &str) -> String {
    if cfg!(windows) {
        path.trim().replace('\\', "/").to_ascii_lowercase()
    } else {
        path.trim().to_string()
    }
}

#[cfg(desktop)]
fn format_tray_toggle_label(boss_hotkey: &str) -> String {
    if boss_hotkey.trim().is_empty() {
        "显示 / 隐藏悬浮窗".to_string()
    } else {
        format!("显示 / 隐藏悬浮窗 ({})", boss_hotkey.trim())
    }
}

pub struct AppState {
    pub storage: Storage,
    pub settings: Mutex<AppSettings>,
    pub books: Arc<Mutex<Vec<BookMeta>>>,
    pub sources: Mutex<Vec<BookSource>>,
    pub boss_shortcut_paused: AtomicBool,
    #[cfg(desktop)]
    pub tray_toggle_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    pub pending_panel_tab: Mutex<Option<String>>,
    pub legado_sync_seq: Arc<Mutex<HashMap<String, u64>>>,
    pub ai_global_clear_seq: Arc<AtomicU64>,
    pub ai_book_clear_seqs: Mutex<HashMap<String, Arc<AtomicU64>>>,
    pub ai_book_sync_locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    pub ai_ask_cancels: Arc<Mutex<HashMap<String, StreamCancelHandle>>>,
}

impl AppState {
    pub fn init(app_data_dir: Option<PathBuf>) -> Self {
        let storage = Storage::new(app_data_dir);
        let settings = storage.load_settings();
        let books = storage.load_books();
        let sources = storage.load_sources();
        Self {
            storage,
            settings: Mutex::new(settings),
            books: Arc::new(Mutex::new(books)),
            sources: Mutex::new(sources),
            boss_shortcut_paused: AtomicBool::new(false),
            #[cfg(desktop)]
            tray_toggle_item: Mutex::new(None),
            pending_panel_tab: Mutex::new(None),
            legado_sync_seq: Arc::new(Mutex::new(HashMap::new())),
            ai_global_clear_seq: Arc::new(AtomicU64::new(0)),
            ai_book_clear_seqs: Mutex::new(HashMap::new()),
            ai_book_sync_locks: Mutex::new(HashMap::new()),
            ai_ask_cancels: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub(crate) fn book_clear_seq(&self, book_id: &str) -> Arc<AtomicU64> {
        let mut map = lock_unpoisoned(&self.ai_book_clear_seqs);
        map.entry(book_id.to_string())
            .or_insert_with(|| Arc::new(AtomicU64::new(0)))
            .clone()
    }

    pub(crate) fn book_sync_lock(&self, book_id: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut map = lock_unpoisoned(&self.ai_book_sync_locks);
        map.entry(book_id.to_string())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    }
}

#[cfg(desktop)]
pub fn resume_boss_shortcut_if_paused(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    if state.boss_shortcut_paused.swap(false, Ordering::SeqCst) {
        let hotkey = lock_unpoisoned(&state.settings).boss_hotkey.clone();
        if let Err(err) = register_boss_shortcut(app, &hotkey) {
            state.boss_shortcut_paused.store(true, Ordering::SeqCst);
            return Err(err);
        }
    }
    Ok(())
}

#[cfg(not(desktop))]
pub fn resume_boss_shortcut_if_paused(_app: &AppHandle) -> Result<(), String> {
    Ok(())
}

#[cfg(desktop)]
pub fn toggle_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let visible = win.is_visible().unwrap_or(true);
        let minimized = win.is_minimized().unwrap_or(false);
        if visible && !minimized {
            let _ = app.emit_to("main", "reader:hidden", ());
            let _ = win.hide();
            if let Some(panel) = app.get_webview_window("panel") {
                let _ = resume_boss_shortcut_if_paused(app);
                let _ = panel.hide();
            }
        } else {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
        }
    }
}

#[cfg(not(desktop))]
pub fn toggle_main_window(_app: &AppHandle) {}

#[cfg(desktop)]
#[tauri::command]
pub async fn open_panel_window(
    app: AppHandle,
    state: State<'_, AppState>,
    tab: String,
) -> Result<(), String> {
    *lock_unpoisoned(&state.pending_panel_tab) = Some(tab.clone());

    if let Some(panel) = app.get_webview_window("panel") {
        let _ = app.emit_to("panel", "panel:switch-tab", &tab);
        let _ = panel.unminimize();
        let _ = panel.show();
        let _ = panel.set_focus();
        return Ok(());
    }

    // Fallback async build (never blocks Windows WebView2 main message loop)
    let width = if tab == "sources" { 860.0 } else { 760.0 };
    let height = if tab == "sources" { 580.0 } else { 560.0 };
    let tab_json = serde_json::to_string(&tab).unwrap_or_else(|_| "\"settings\"".to_string());
    let init_js = format!("window.__READER_PANEL_TAB__ = {tab_json};");

    WebviewWindowBuilder::new(&app, "panel", WebviewUrl::App("index.html".into()))
        .title("Reader — 管理与外观设置")
        .inner_size(width, height)
        .min_inner_size(560.0, 420.0)
        .center()
        .always_on_top(true)
        .decorations(true)
        .resizable(true)
        .theme(Some(tauri::Theme::Dark))
        .initialization_script(init_js)
        .build()
        .map_err(|e| format!("打开独立管理窗口失败: {e}"))?;
    Ok(())
}

#[cfg(not(desktop))]
#[tauri::command]
pub async fn open_panel_window(
    _app: AppHandle,
    state: State<'_, AppState>,
    tab: String,
) -> Result<(), String> {
    *lock_unpoisoned(&state.pending_panel_tab) = Some(tab);
    Ok(())
}

#[tauri::command]
pub fn consume_pending_panel_tab(state: State<'_, AppState>) -> Option<String> {
    lock_unpoisoned(&state.pending_panel_tab).take()
}

#[tauri::command]
pub fn navigate_main_window(
    app: AppHandle,
    book_id: String,
    chapter_index: Option<usize>,
    scroll_ratio: Option<f64>,
) -> Result<(), String> {
    let payload = serde_json::json!({
        "bookId": book_id,
        "chapterIndex": chapter_index,
        "scrollRatio": scroll_ratio.map(sanitize_scroll_ratio),
    });
    let _ = app.emit_to("main", "sync:navigate", payload);
    Ok(())
}

/// Translate frontend canonical hotkey tokens (e.g. "Alt+H", "Ctrl+Shift+`", "Alt+[")
/// into syntax accepted by `tauri_plugin_global_shortcut::Shortcut::from_str`.
pub fn normalize_global_shortcut(raw: &str) -> String {
    raw.split('+')
        .map(|part| {
            let t = part.trim();
            match t {
                "," => "Comma",
                "." => "Period",
                "[" => "BracketLeft",
                "]" => "BracketRight",
                "-" => "Minus",
                "=" => "Equal",
                "/" => "Slash",
                "`" => "Backquote",
                ";" => "Semicolon",
                "'" => "Quote",
                "\\" => "Backslash",
                "NumpadAdd" => "NumpadAdd",
                "NumpadSubtract" => "NumpadSubtract",
                "NumpadMultiply" => "NumpadMultiply",
                "NumpadDivide" => "NumpadDivide",
                "NumpadDecimal" => "NumpadDecimal",
                _ => t,
            }
        })
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join("+")
}

#[cfg(desktop)]
pub fn register_boss_shortcut(app: &AppHandle, hotkey: &str) -> Result<(), String> {
    let normalized = normalize_global_shortcut(hotkey);
    if !normalized.is_empty() {
        // Validate BEFORE unregistering the currently working shortcut
        Shortcut::from_str(&normalized)
            .map_err(|e| format!("无效的全局老板键 ({hotkey}): {e}"))?;
    }

    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    if normalized.is_empty() {
        return Ok(());
    }
    gs.on_shortcut(normalized.as_str(), |app_handle, _shortcut, event| {
        if event.state == ShortcutState::Pressed {
            toggle_main_window(app_handle);
        }
    })
    .map_err(|e| format!("注册全局老板键 ({hotkey}) 失败: {e}"))
}

#[cfg(not(desktop))]
pub fn register_boss_shortcut(_app: &AppHandle, _hotkey: &str) -> Result<(), String> {
    Ok(())
}

#[cfg(desktop)]
#[tauri::command]
pub fn set_boss_shortcut_paused(
    app: AppHandle,
    state: State<'_, AppState>,
    paused: bool,
) -> Result<(), String> {
    if paused {
        state.boss_shortcut_paused.store(true, Ordering::SeqCst);
        let _ = app.global_shortcut().unregister_all();
        Ok(())
    } else {
        resume_boss_shortcut_if_paused(&app)
    }
}

#[cfg(not(desktop))]
#[tauri::command]
pub fn set_boss_shortcut_paused(
    _app: AppHandle,
    _state: State<'_, AppState>,
    _paused: bool,
) -> Result<(), String> {
    Ok(())
}

#[tauri::command]
pub fn bootstrap_app(state: State<'_, AppState>) -> Result<AppBootstrap, String> {
    let settings = lock_unpoisoned(&state.settings).clone();
    let books = lock_unpoisoned(&state.books).clone();
    let sources = lock_unpoisoned(&state.sources).clone();
    Ok(AppBootstrap {
        settings,
        books,
        sources,
        data_dir: state.storage.data_dir_string(),
    })
}

#[tauri::command]
pub fn save_settings(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<(), String> {
    let mut settings = settings;
    settings.sanitize();

    #[cfg(desktop)]
    let (old_hotkey, new_hotkey, hotkey_changed) = {
        let old = lock_unpoisoned(&state.settings).boss_hotkey.clone();
        let new = settings.boss_hotkey.clone();
        let changed = old != new;
        if changed {
            state.boss_shortcut_paused.store(false, Ordering::SeqCst);
            if let Err(err) = register_boss_shortcut(&app, &new) {
                let _ = register_boss_shortcut(&app, &old);
                return Err(err);
            }
        }
        (old, new, changed)
    };

    // Persist to disk BEFORE committing in-memory state
    if let Err(err) = state.storage.save_settings(&settings) {
        #[cfg(desktop)]
        if hotkey_changed {
            let _ = register_boss_shortcut(&app, &old_hotkey);
        }
        return Err(err);
    }

    *lock_unpoisoned(&state.settings) = settings.clone();

    #[cfg(desktop)]
    {
        if hotkey_changed {
            if let Some(item) = lock_unpoisoned(&state.tray_toggle_item).as_ref() {
                let _ = item.set_text(format_tray_toggle_label(&new_hotkey));
            }
        }

        // Emit only to the OTHER window to prevent stale echoes overwriting rapid local adjustments
        let target = if window.label() == "main" {
            "panel"
        } else {
            "main"
        };
        let _ = app.emit_to(target, "sync:settings", &settings);
    }
    #[cfg(not(desktop))]
    let _ = (&app, &window);

    Ok(())
}

#[tauri::command]
pub fn toggle_window_visibility(app: AppHandle) {
    toggle_main_window(&app);
}

fn sanitize_safe_stem(raw_stem: &str, fallback: &str) -> String {
    let cleaned_stem: String = raw_stem
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| {
            if c.is_alphanumeric()
                || matches!(c, ' ' | '-' | '_' | '.' | '(' | ')' | '（' | '）')
            {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned_stem.trim_matches(|c: char| c == ' ' || c == '.');
    let mut safe_stem: String = if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed
            .chars()
            .take(80)
            .collect::<String>()
            .trim_end_matches(|c: char| c == ' ' || c == '.')
            .to_string()
    };
    if safe_stem.is_empty() {
        safe_stem = fallback.to_string();
    }
    let head = safe_stem
        .split('.')
        .next()
        .unwrap_or(&safe_stem)
        .to_ascii_uppercase();
    let is_reserved = matches!(
        head.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    );
    if is_reserved {
        safe_stem = format!("_{safe_stem}");
    }
    safe_stem
}

fn extract_display_stem(raw: &str) -> Option<String> {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or(raw).trim();
    let (raw_stem, _) = base.rsplit_once('.')?;
    let trimmed = raw_stem.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn sanitize_import_filename(raw: &str) -> Result<(String, String), String> {
    let base = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(raw)
        .trim();
    if base.is_empty() {
        return Err("文件名不能为空".to_string());
    }
    let Some((raw_stem, raw_ext)) = base.rsplit_once('.') else {
        return Err("文件缺少扩展名（仅支持 .txt / .epub）".to_string());
    };
    let ext = raw_ext.trim().to_ascii_lowercase();
    if ext != "txt" && ext != "epub" {
        return Err(format!("暂不支持的文件格式: .{ext}（支持 .txt / .epub）"));
    }
    let safe_stem = sanitize_safe_stem(raw_stem, "imported_book");
    Ok((safe_stem, ext))
}

fn import_local_book_impl(
    app: &AppHandle,
    state: &AppState,
    path: String,
    title_override: Option<String>,
) -> Result<BookMeta, String> {
    let pb = PathBuf::from(&path);
    if !pb.exists() {
        return Err(format!("文件不存在: {path}"));
    }
    let ext = pb
        .extension()
        .map(|s| s.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();

    let settings = lock_unpoisoned(&state.settings).clone();
    let (kind, parsed) = match ext.as_str() {
        "txt" => (
            BookKind::Txt,
            parse_txt_file_with_title(
                &pb,
                title_override.as_deref(),
                &settings.chapter_regex,
                settings.enable_builtin_ad_clean,
                &settings.custom_clean_rules,
            )?,
        ),
        "epub" => (
            BookKind::Epub,
            parse_epub_file(
                &pb,
                settings.enable_builtin_ad_clean,
                &settings.custom_clean_rules,
            )?,
        ),
        _ => return Err(format!("暂不支持的文件格式: .{ext}（支持 .txt / .epub）")),
    };

    let book_id = format!("local-{}", stable_id(&normalize_local_path_key(&path)));
    let total_chapters = parsed.chapters.len();

    // Clear stale chapter files after parsing succeeds so re-imports never leave orphaned chapters.
    // Keep user's manual TTS voice assignments.
    let _ = state.storage.clear_book_cache_preserving_tts_roles(&book_id);

    let mut chapter_metas = Vec::with_capacity(total_chapters);
    for ch in parsed.chapters {
        let meta = ch.meta.clone();
        let content = build_chapter_content(&book_id, ch);
        state.storage.save_cached_chapter_fast(&content)?;
        chapter_metas.push(meta);
    }
    state.storage.save_chapters_meta(&book_id, &chapter_metas)?;

    let now = chrono::Local::now().to_rfc3339();
    let (book_meta, snapshot) = {
        let mut books = lock_unpoisoned(&state.books);
        let meta = if let Some(existing) = books.iter_mut().find(|b| b.id == book_id) {
            existing.title = parsed.title;
            existing.author = parsed.author;
            existing.total_chapters = total_chapters;
            existing.current_chapter = existing
                .current_chapter
                .min(total_chapters.saturating_sub(1));
            existing.path_or_url = path;
            existing.last_read_at = now;
            existing.clone()
        } else {
            let meta = BookMeta {
                id: book_id.clone(),
                title: parsed.title.clone(),
                author: parsed.author,
                kind,
                path_or_url: path,
                source_id: None,
                source_name: Some("本地文件".into()),
                disguise_filename: pick_disguise_filename(&parsed.title),
                total_chapters,
                current_chapter: 0,
                scroll_ratio: 0.0,
                last_read_at: now,
                bookmarks: vec![],
                legado_server: None,
            };
            books.insert(0, meta.clone());
            meta
        };
        state.storage.save_books(&books)?;
        (meta, books.clone())
    };
    emit_books_sync(app, &snapshot);
    Ok(book_meta)
}

#[tauri::command(async)]
pub fn import_local_book(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<BookMeta, String> {
    import_local_book_impl(&app, &state, path, None)
}

#[tauri::command(async)]
pub fn import_local_book_bytes(
    app: AppHandle,
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<BookMeta, String> {
    let raw_bytes: Vec<u8> = match request.body() {
        tauri::ipc::InvokeBody::Raw(b) => {
            if b.is_empty() {
                return Err("文件内容为空".to_string());
            }
            if b.len() > MAX_IMPORT_BYTES {
                return Err("文件超过 64 MB 大小上限".to_string());
            }
            b.clone()
        }
        _ => return Err("预期原始二进制文件数据".to_string()),
    };
    let raw_filename = request
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .map(|s| percent_decode_str(s).decode_utf8_lossy().into_owned())
        .ok_or_else(|| "缺少 x-file-name 请求头".to_string())?;

    import_local_book_from_bytes(&app, &state, &raw_filename, &raw_bytes)
}

fn import_local_book_from_bytes(
    app: &AppHandle,
    state: &AppState,
    raw_filename: &str,
    raw_bytes: &[u8],
) -> Result<BookMeta, String> {
    if raw_bytes.is_empty() {
        return Err("文件内容为空".to_string());
    }
    if raw_bytes.len() > MAX_IMPORT_BYTES {
        return Err("文件超过 64 MB 大小上限".to_string());
    }
    let title_override = extract_display_stem(raw_filename);
    let (safe_stem, ext) = sanitize_import_filename(raw_filename)?;
    let hash8 = short_sha256_hex8(raw_bytes);
    let target_path = state
        .storage
        .imports_dir()
        .join(format!("{safe_stem}_{hash8}.{ext}"));
    let target_str = target_path.to_string_lossy().to_string();
    let target_key = normalize_local_path_key(&target_str);
    let already_referenced = lock_unpoisoned(&state.books)
        .iter()
        .any(|b| normalize_local_path_key(&b.path_or_url) == target_key);

    write_bytes_atomic(&target_path, raw_bytes)
        .map_err(|e| format!("保存导入文件失败: {e}"))?;
    match import_local_book_impl(app, state, target_str, title_override) {
        Ok(meta) => Ok(meta),
        Err(e) => {
            if !already_referenced {
                let _ = std::fs::remove_file(&target_path);
            }
            Err(e)
        }
    }
}

fn sanitize_font_filename(raw: &str) -> Result<(String, String), String> {
    let base = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(raw)
        .trim();
    if base.is_empty() {
        return Err("字体文件名不能为空".to_string());
    }
    let Some((raw_stem, raw_ext)) = base.rsplit_once('.') else {
        return Err("字体文件缺少扩展名（仅支持 .ttf / .otf / .woff2 / .woff）".to_string());
    };
    let ext = raw_ext.trim().to_ascii_lowercase();
    if !matches!(ext.as_str(), "ttf" | "otf" | "woff2" | "woff") {
        return Err(format!(
            "暂不支持的字体格式: .{ext}（支持 .ttf / .otf / .woff2 / .woff）"
        ));
    }
    let safe_stem = sanitize_safe_stem(raw_stem, "custom_font");
    Ok((safe_stem, ext))
}

fn validate_font_magic(ext: &str, bytes: &[u8]) -> Result<(), String> {
    if bytes.len() < 4 {
        return Err("所选文件过小，不是有效的字体文件".to_string());
    }
    let head = &bytes[..4];
    let ok = match ext {
        "woff2" => head == b"wOF2",
        "woff" => head == b"wOFF",
        "ttf" => {
            head == [0x00, 0x01, 0x00, 0x00]
                || head == b"true"
                || head == b"typ1"
                || head == b"OTTO"
                || head == b"ttcf"
        }
        "otf" => {
            head == b"OTTO"
                || head == [0x00, 0x01, 0x00, 0x00]
                || head == b"ttcf"
        }
        _ => false,
    };
    if !ok {
        return Err("所选文件不是有效的字体文件（文件头校验失败）".to_string());
    }
    Ok(())
}

#[tauri::command(async)]
pub fn import_custom_font_bytes(
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<CustomFontMeta, String> {
    let raw_bytes: Vec<u8> = match request.body() {
        tauri::ipc::InvokeBody::Raw(b) => {
            if b.is_empty() {
                return Err("字体文件内容为空".to_string());
            }
            if b.len() > MAX_FONT_BYTES {
                return Err("字体文件超过 32 MB 大小上限".to_string());
            }
            b.clone()
        }
        _ => return Err("预期原始二进制字体数据".to_string()),
    };
    let raw_filename = request
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .map(|s| percent_decode_str(s).decode_utf8_lossy().into_owned())
        .ok_or_else(|| "缺少 x-file-name 请求头".to_string())?;

    import_custom_font_from_bytes(&state, &raw_filename, &raw_bytes)
}

fn import_custom_font_from_bytes(
    state: &AppState,
    raw_filename: &str,
    raw_bytes: &[u8],
) -> Result<CustomFontMeta, String> {
    if raw_bytes.is_empty() {
        return Err("字体文件内容为空".to_string());
    }
    if raw_bytes.len() > MAX_FONT_BYTES {
        return Err("字体文件超过 32 MB 大小上限".to_string());
    }
    let display_name = extract_display_stem(raw_filename);
    let (safe_stem, ext) = sanitize_font_filename(raw_filename)?;
    validate_font_magic(&ext, raw_bytes)?;

    let hash8 = short_sha256_hex8(raw_bytes);
    let id = format!("font-{hash8}");
    let filename = format!("{id}.{ext}");
    let meta = CustomFontMeta {
        id,
        name: display_name.unwrap_or(safe_stem),
        filename,
        size_bytes: raw_bytes.len() as u64,
        added_at: chrono::Local::now().to_rfc3339(),
    };
    state.storage.save_custom_font(meta, raw_bytes)
}

const MAX_UPLOAD_CHUNK_BYTES: usize = 1024 * 1024;
static LOCAL_IMPORT_COUNTER: AtomicU64 = AtomicU64::new(0);

fn base64_val(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

/// Pure-std base64 decoder (accepts standard `=` padding, ignores ASCII whitespace).
pub fn decode_base64_std(s: &str) -> Result<Vec<u8>, String> {
    let clean: Vec<u8> = s
        .bytes()
        .filter(|b| !matches!(b, b' ' | b'\t' | b'\r' | b'\n'))
        .collect();
    if clean.is_empty() {
        return Ok(Vec::new());
    }
    let padded = clean.len() % 4 == 0;
    if !padded && clean.len() % 4 == 1 {
        return Err("Base64 数据长度无效".to_string());
    }
    let mut padding = 0usize;
    for &b in clean.iter().rev() {
        if b == b'=' {
            padding += 1;
        } else {
            break;
        }
    }
    if padding > 2 || (!padded && padding > 0) {
        return Err("Base64 填充符不正确".to_string());
    }

    let mut out = Vec::with_capacity(clean.len() / 4 * 3);
    let body_len = clean.len() - padding;
    let mut i = 0usize;
    while i + 4 <= body_len {
        let a = base64_val(clean[i]).ok_or_else(|| "Base64 含非法字符".to_string())? as u32;
        let b = base64_val(clean[i + 1]).ok_or_else(|| "Base64 含非法字符".to_string())? as u32;
        let c = base64_val(clean[i + 2]).ok_or_else(|| "Base64 含非法字符".to_string())? as u32;
        let d = base64_val(clean[i + 3]).ok_or_else(|| "Base64 含非法字符".to_string())? as u32;
        let n = (a << 18) | (b << 12) | (c << 6) | d;
        out.push(((n >> 16) & 0xff) as u8);
        out.push(((n >> 8) & 0xff) as u8);
        out.push((n & 0xff) as u8);
        i += 4;
    }

    let rem = body_len - i;
    if rem == 1 {
        return Err("Base64 数据不完整".to_string());
    }
    if rem == 2 {
        let a = base64_val(clean[i]).ok_or_else(|| "Base64 含非法字符".to_string())? as u32;
        let b = base64_val(clean[i + 1]).ok_or_else(|| "Base64 含非法字符".to_string())? as u32;
        if b & 0x0f != 0 {
            return Err("Base64 末尾编码不规范".to_string());
        }
        let n = (a << 18) | (b << 12);
        out.push(((n >> 16) & 0xff) as u8);
    } else if rem == 3 {
        let a = base64_val(clean[i]).ok_or_else(|| "Base64 含非法字符".to_string())? as u32;
        let b = base64_val(clean[i + 1]).ok_or_else(|| "Base64 含非法字符".to_string())? as u32;
        let c = base64_val(clean[i + 2]).ok_or_else(|| "Base64 含非法字符".to_string())? as u32;
        if c & 0x03 != 0 {
            return Err("Base64 末尾编码不规范".to_string());
        }
        let n = (a << 18) | (b << 12) | (c << 6);
        out.push(((n >> 16) & 0xff) as u8);
        out.push(((n >> 8) & 0xff) as u8);
    }

    if padding > 0 {
        let expected_len = (clean.len() / 4) * 3 - padding;
        if out.len() != expected_len {
            return Err("Base64 填充与数据长度不一致".to_string());
        }
    }
    Ok(out)
}

fn validate_upload_id(upload_id: &str) -> Result<(), String> {
    let len = upload_id.len();
    if !(8..=64).contains(&len)
        || !upload_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("无效的上传会话 ID".to_string());
    }
    Ok(())
}

fn local_import_staging_part(state: &AppState, upload_id: &str) -> Result<PathBuf, String> {
    validate_upload_id(upload_id)?;
    let dir = state.storage.imports_dir().join(".staging");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建临时导入目录失败: {e}"))?;
    Ok(dir.join(format!("{upload_id}.part")))
}

fn read_staging_part_bytes(part_path: &std::path::Path, max_bytes: usize) -> Result<Vec<u8>, String> {
    let bytes = std::fs::read(part_path).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "导入会话不存在或已结束，请重新导入".to_string()
        } else {
            format!("读取临时导入文件失败: {e}")
        }
    })?;
    if bytes.len() > max_bytes {
        return Err(format!(
            "临时导入文件超过 {} MB 大小上限",
            max_bytes / (1024 * 1024)
        ));
    }
    Ok(bytes)
}

#[tauri::command(async)]
pub fn begin_local_import(
    app: AppHandle,
    state: State<'_, AppState>,
    kind: String,
) -> Result<String, String> {
    let _ = &app;
    if kind != "book" && kind != "font" {
        return Err("导入类型 kind 只能是 book 或 font".to_string());
    }
    let dir = state.storage.imports_dir().join(".staging");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建临时导入目录失败: {e}"))?;
    for _ in 0..16 {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let counter = LOCAL_IMPORT_COUNTER.fetch_add(1, Ordering::Relaxed);
        let upload_id = format!("u{:x}{:x}", nanos, counter);
        let part_path = dir.join(format!("{upload_id}.part"));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&part_path)
        {
            Ok(_) => return Ok(upload_id),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("创建临时导入文件失败: {e}")),
        }
    }
    Err("生成唯一导入会话 ID 失败，请重试".to_string())
}

#[tauri::command]
pub fn append_local_import_chunk(
    state: State<'_, AppState>,
    upload_id: String,
    chunk_base64: String,
) -> Result<u64, String> {
    let part_path = local_import_staging_part(&state, &upload_id)?;
    if !part_path.is_file() {
        return Err("导入会话不存在或已结束，请重新导入".to_string());
    }
    // 1 MB binary is ~1.4 MB base64; reject oversized payloads before allocating.
    if chunk_base64.len() > MAX_UPLOAD_CHUNK_BYTES * 2 {
        return Err("单个分片大小不能超过 1 MB".to_string());
    }
    let bytes = decode_base64_std(&chunk_base64)?;
    if bytes.len() > MAX_UPLOAD_CHUNK_BYTES {
        return Err("单个分片大小不能超过 1 MB".to_string());
    }

    let mut file = OpenOptions::new()
        .append(true)
        .open(&part_path)
        .map_err(|e| format!("打开临时导入文件失败: {e}"))?;
    file.write_all(&bytes)
        .map_err(|e| format!("写入临时导入分片失败: {e}"))?;
    let len = file
        .metadata()
        .map_err(|e| format!("读取临时文件大小失败: {e}"))?
        .len();
    drop(file);

    if len > MAX_IMPORT_BYTES as u64 {
        let _ = std::fs::remove_file(&part_path);
        return Err("导入文件超过 64 MB 大小上限".to_string());
    }
    Ok(len)
}

#[tauri::command(async)]
pub fn finish_local_book_import(
    app: AppHandle,
    state: State<'_, AppState>,
    upload_id: String,
    filename: String,
) -> Result<BookMeta, String> {
    let part_path = local_import_staging_part(&state, &upload_id)?;
    let result = read_staging_part_bytes(&part_path, MAX_IMPORT_BYTES)
        .and_then(|bytes| import_local_book_from_bytes(&app, &state, &filename, &bytes));
    let _ = std::fs::remove_file(&part_path);
    result
}

#[tauri::command(async)]
pub fn finish_custom_font_import(
    state: State<'_, AppState>,
    upload_id: String,
    filename: String,
) -> Result<CustomFontMeta, String> {
    let part_path = local_import_staging_part(&state, &upload_id)?;
    let result = read_staging_part_bytes(&part_path, MAX_FONT_BYTES)
        .and_then(|bytes| import_custom_font_from_bytes(&state, &filename, &bytes));
    let _ = std::fs::remove_file(&part_path);
    result
}

#[tauri::command]
pub fn abort_local_import(
    state: State<'_, AppState>,
    upload_id: String,
) -> Result<(), String> {
    let part_path = local_import_staging_part(&state, &upload_id)?;
    match std::fs::remove_file(&part_path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("清理临时导入文件失败: {e}")),
    }
}

#[tauri::command]
pub fn list_custom_fonts(state: State<'_, AppState>) -> Result<Vec<CustomFontMeta>, String> {
    Ok(state.storage.list_custom_fonts())
}

#[tauri::command(async)]
pub fn read_custom_font_bytes(
    state: State<'_, AppState>,
    font_id: String,
) -> Result<tauri::ipc::Response, String> {
    let bytes = state.storage.read_custom_font_bytes(&font_id)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn delete_custom_font(state: State<'_, AppState>, font_id: String) -> Result<(), String> {
    state.storage.delete_custom_font(&font_id)
}

#[tauri::command]
pub async fn add_online_book(
    app: AppHandle,
    state: State<'_, AppState>,
    source_id: String,
    title: String,
    author: String,
    book_url: String,
) -> Result<BookMeta, String> {
    validate_public_http_url(&book_url)?;
    let source = {
        let sources = lock_unpoisoned(&state.sources);
        sources
            .iter()
            .find(|s| s.id == source_id)
            .cloned()
            .ok_or_else(|| "未找到对应的书源".to_string())?
    };
    let proxy = lock_unpoisoned(&state.settings).proxy_url.clone();

    let chapters = fetch_online_chapters(&source, &book_url, &proxy).await?;
    let book_id = format!("ol-{}", stable_id(&format!("{}-{}", source.id, book_url)));
    state.storage.save_chapters_meta(&book_id, &chapters)?;

    let now = chrono::Local::now().to_rfc3339();
    let (book_meta, snapshot) = {
        let mut books = lock_unpoisoned(&state.books);
        let meta = if let Some(existing) = books.iter_mut().find(|b| b.id == book_id) {
            existing.total_chapters = chapters.len();
            existing.current_chapter = existing
                .current_chapter
                .min(chapters.len().saturating_sub(1));
            existing.last_read_at = now;
            existing.clone()
        } else {
            let meta = BookMeta {
                id: book_id,
                title: title.clone(),
                author,
                kind: BookKind::Online,
                path_or_url: book_url,
                source_id: Some(source.id),
                source_name: Some(source.name),
                disguise_filename: pick_disguise_filename(&title),
                total_chapters: chapters.len(),
                current_chapter: 0,
                scroll_ratio: 0.0,
                last_read_at: now,
                bookmarks: vec![],
                legado_server: None,
            };
            books.insert(0, meta.clone());
            meta
        };
        state.storage.save_books(&books)?;
        (meta, books.clone())
    };
    emit_books_sync(&app, &snapshot);
    Ok(book_meta)
}

#[tauri::command]
pub async fn add_smart_url_book(
    app: AppHandle,
    state: State<'_, AppState>,
    toc_url: String,
) -> Result<BookMeta, String> {
    let parsed_url = validate_public_http_url(&toc_url)?;
    let url = parsed_url.to_string();
    let proxy = lock_unpoisoned(&state.settings).proxy_url.clone();
    let client = build_client(&proxy, 15)?;
    let resp = fetch_get(&client, &url, None, "auto").await?;
    let smart = smart_extract_toc(&resp.html, &resp.final_url)?;

    let book_id = format!("smart-{}", stable_id(&resp.final_url));
    state.storage.save_chapters_meta(&book_id, &smart.chapters)?;

    let now = chrono::Local::now().to_rfc3339();
    let (book_meta, snapshot) = {
        let mut books = lock_unpoisoned(&state.books);
        let meta = if let Some(existing) = books.iter_mut().find(|b| b.id == book_id) {
            existing.total_chapters = smart.chapters.len();
            existing.current_chapter = existing
                .current_chapter
                .min(smart.chapters.len().saturating_sub(1));
            existing.last_read_at = now;
            existing.clone()
        } else {
            let meta = BookMeta {
                id: book_id,
                title: smart.title.clone(),
                author: smart.author,
                kind: BookKind::SmartUrl,
                path_or_url: resp.final_url,
                source_id: None,
                source_name: Some("智能直连".into()),
                disguise_filename: pick_disguise_filename(&smart.title),
                total_chapters: smart.chapters.len(),
                current_chapter: 0,
                scroll_ratio: 0.0,
                last_read_at: now,
                bookmarks: vec![],
                legado_server: None,
            };
            books.insert(0, meta.clone());
            meta
        };
        state.storage.save_books(&books)?;
        (meta, books.clone())
    };
    emit_books_sync(&app, &snapshot);
    Ok(book_meta)
}

#[tauri::command]
pub fn get_book_chapters(
    state: State<'_, AppState>,
    book_id: String,
) -> Result<Vec<ChapterMeta>, String> {
    if book_id == "demo-guide" {
        return Ok(demo_chapters_meta());
    }
    validate_book_id(&book_id)?;
    state
        .storage
        .load_chapters_meta(&book_id)
        .ok_or_else(|| "未找到该书章节目录缓存，请尝试刷新目录".to_string())
}

#[tauri::command]
pub async fn refresh_book_chapters(
    app: AppHandle,
    state: State<'_, AppState>,
    book_id: String,
) -> Result<Vec<ChapterMeta>, String> {
    if book_id != "demo-guide" {
        validate_book_id(&book_id)?;
    }
    let book = {
        let books = lock_unpoisoned(&state.books);
        books
            .iter()
            .find(|b| b.id == book_id)
            .cloned()
            .ok_or_else(|| "书籍不存在".to_string())?
    };
    let proxy = lock_unpoisoned(&state.settings).proxy_url.clone();

    let chapters = match book.kind {
        BookKind::Demo => demo_chapters_meta(),
        BookKind::Online => {
            let sid = book.source_id.clone().unwrap_or_default();
            let src = lock_unpoisoned(&state.sources)
                .iter()
                .find(|s| s.id == sid)
                .cloned()
                .ok_or_else(|| "关联书源已删除".to_string())?;
            fetch_online_chapters(&src, &book.path_or_url, &proxy).await?
        }
        BookKind::SmartUrl => {
            validate_public_http_url(&book.path_or_url)?;
            let client = build_client(&proxy, 15)?;
            let resp = fetch_get(&client, &book.path_or_url, None, "auto").await?;
            smart_extract_toc(&resp.html, &resp.final_url)?.chapters
        }
        BookKind::Legado => {
            let server = book
                .legado_server
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| lock_unpoisoned(&state.settings).legado_server_url.clone());
            fetch_legado_chapters(&server, &book.path_or_url, &proxy).await?
        }
        BookKind::Txt | BookKind::Epub => {
            return state
                .storage
                .load_chapters_meta(&book_id)
                .ok_or_else(|| "本地书目录缺失，请重新导入".to_string());
        }
    };

    state.storage.save_chapters_meta(&book_id, &chapters)?;
    let snapshot = {
        let mut books = lock_unpoisoned(&state.books);
        if let Some(b) = books.iter_mut().find(|b| b.id == book_id) {
            b.total_chapters = chapters.len();
            b.current_chapter = b.current_chapter.min(chapters.len().saturating_sub(1));
        }
        let _ = state.storage.save_books(&books);
        books.clone()
    };
    emit_books_sync(&app, &snapshot);
    Ok(chapters)
}

pub(crate) async fn fetch_and_cache_single_chapter(
    state: &State<'_, AppState>,
    book: &BookMeta,
    chapter: &ChapterMeta,
) -> Result<ChapterContent, String> {
    let settings = {
        let s = lock_unpoisoned(&state.settings);
        s.clone()
    };
    let sources = { lock_unpoisoned(&state.sources).clone() };
    fetch_and_cache_chapter_inner(&state.storage, &settings, &sources, book, chapter).await
}

pub(crate) async fn fetch_and_cache_chapter_inner(
    storage: &Storage,
    settings: &AppSettings,
    sources: &[BookSource],
    book: &BookMeta,
    chapter: &ChapterMeta,
) -> Result<ChapterContent, String> {
    let content = match book.kind {
        BookKind::Online => {
            let sid = book.source_id.clone().unwrap_or_default();
            let src = sources.iter().find(|s| s.id == sid).cloned();
            fetch_online_chapter_content(
                &book.id,
                chapter,
                src.as_ref(),
                &settings.proxy_url,
                settings.enable_builtin_ad_clean,
                &settings.custom_clean_rules,
            )
            .await?
        }
        BookKind::SmartUrl => {
            fetch_online_chapter_content(
                &book.id,
                chapter,
                None,
                &settings.proxy_url,
                settings.enable_builtin_ad_clean,
                &settings.custom_clean_rules,
            )
            .await?
        }
        BookKind::Legado => {
            let server = book
                .legado_server
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| settings.legado_server_url.clone());
            fetch_legado_content(
                &server,
                &book.id,
                &book.path_or_url,
                chapter,
                &settings.proxy_url,
                settings.enable_builtin_ad_clean,
                &settings.custom_clean_rules,
            )
            .await?
        }
        BookKind::Txt | BookKind::Epub | BookKind::Demo => {
            return Err("该本地章节缓存缺失，请重新导入文件".into());
        }
    };

    let _ = storage.save_cached_chapter(&content);
    Ok(content)
}

#[tauri::command]
pub async fn get_chapter_content(
    state: State<'_, AppState>,
    book_id: String,
    chapter_index: usize,
    force_refresh: Option<bool>,
) -> Result<ChapterContent, String> {
    if book_id == "demo-guide" {
        if chapter_index >= 3 {
            return Err(format!("章节索引越界: {chapter_index}"));
        }
        return Ok(demo_chapter_content(chapter_index));
    }
    validate_book_id(&book_id)?;

    let force = force_refresh.unwrap_or(false);
    if !force {
        if let Some(cached) = state.storage.load_cached_chapter(&book_id, chapter_index) {
            spawn_prefetch_next(&state, &book_id, chapter_index);
            return Ok(cached);
        }
    }

    let book = {
        let books = lock_unpoisoned(&state.books);
        books
            .iter()
            .find(|b| b.id == book_id)
            .cloned()
            .ok_or_else(|| "书籍不存在".to_string())?
    };

    let chapters = state
        .storage
        .load_chapters_meta_raw(&book_id)
        .ok_or_else(|| "章节目录缺失".to_string())?;
    let chapter = chapters
        .get(chapter_index)
        .cloned()
        .ok_or_else(|| format!("章节索引越界: {chapter_index}"))?;

    let content = fetch_and_cache_single_chapter(&state, &book, &chapter).await?;
    spawn_prefetch_next(&state, &book_id, chapter_index);
    Ok(content)
}

/// Silently prefetch the next chapter in background for zero-latency turning on Biquge sites.
fn spawn_prefetch_next(state: &State<'_, AppState>, book_id: &str, current_index: usize) {
    let next_index = current_index + 1;
    if state.storage.has_cached_chapter(book_id, next_index) {
        return;
    }

    let book = {
        let books = lock_unpoisoned(&state.books);
        books.iter().find(|b| b.id == book_id).cloned()
    };
    let Some(book) = book else {
        return;
    };
    if !matches!(
        book.kind,
        BookKind::Online | BookKind::SmartUrl | BookKind::Legado
    ) {
        return;
    }

    let Some(chapters) = state.storage.load_chapters_meta_raw(book_id) else {
        return;
    };
    let Some(next_chapter) = chapters.get(next_index).cloned() else {
        return;
    };

    let storage = state.storage.clone();
    let books_arc = Arc::clone(&state.books);
    let settings = lock_unpoisoned(&state.settings).clone();
    let source = book.source_id.as_ref().and_then(|sid| {
        lock_unpoisoned(&state.sources)
            .iter()
            .find(|s| &s.id == sid)
            .cloned()
    });
    let book_id_owned = book_id.to_string();

    tokio::spawn(async move {
        let res = match book.kind {
            BookKind::Online => {
                fetch_online_chapter_content(
                    &book_id_owned,
                    &next_chapter,
                    source.as_ref(),
                    &settings.proxy_url,
                    settings.enable_builtin_ad_clean,
                    &settings.custom_clean_rules,
                )
                .await
            }
            BookKind::SmartUrl => {
                fetch_online_chapter_content(
                    &book_id_owned,
                    &next_chapter,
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
                    .unwrap_or(settings.legado_server_url);
                fetch_legado_content(
                    &server,
                    &book_id_owned,
                    &book.path_or_url,
                    &next_chapter,
                    &settings.proxy_url,
                    settings.enable_builtin_ad_clean,
                    &settings.custom_clean_rules,
                )
                .await
            }
            _ => return,
        };
        if let Ok(content) = res {
            // Do not resurrect cache if the user deleted this book while prefetch was in flight
            let still_exists = lock_unpoisoned(&books_arc)
                .iter()
                .any(|b| b.id == book_id_owned);
            if still_exists {
                let _ = storage.save_cached_chapter(&content);
            }
        }
    });
}

#[tauri::command]
pub async fn update_book_progress(
    app: AppHandle,
    state: State<'_, AppState>,
    book_id: String,
    chapter_index: usize,
    scroll_ratio: f64,
    chapter_title: Option<String>,
) -> Result<(), String> {
    let clamped = sanitize_scroll_ratio(scroll_ratio);
    let (resolved_chapter, legado_sync_info) = {
        let mut books = lock_unpoisoned(&state.books);
        let Some(b) = books.iter_mut().find(|b| b.id == book_id) else {
            return Ok(());
        };
        let resolved_ch = if b.total_chapters > 0 {
            chapter_index.min(b.total_chapters - 1)
        } else {
            0
        };
        b.current_chapter = resolved_ch;
        b.scroll_ratio = clamped;
        b.last_read_at = chrono::Local::now().to_rfc3339();
        let sync = if b.kind == BookKind::Legado {
            Some((
                b.legado_server.clone().filter(|s| !s.trim().is_empty()),
                b.title.clone(),
                b.author.clone(),
            ))
        } else {
            None
        };
        state.storage.save_books(&books)?;
        (resolved_ch, sync)
    };

    #[cfg(desktop)]
    let _ = app.emit_to(
        "panel",
        "sync:progress",
        serde_json::json!({
            "bookId": book_id,
            "chapterIndex": resolved_chapter,
            "scrollRatio": clamped,
        }),
    );
    #[cfg(not(desktop))]
    let _ = &app;

    if let Some((srv_opt, name, author)) = legado_sync_info {
        let remote_idx = state
            .storage
            .load_chapters_meta_raw(&book_id)
            .and_then(|list| list.get(resolved_chapter).and_then(|c| c.remote_index))
            .unwrap_or(resolved_chapter);
        let settings = lock_unpoisoned(&state.settings).clone();
        let srv = srv_opt.unwrap_or(settings.legado_server_url);
        let ch_title = chapter_title.unwrap_or_default();
        let seq_map = Arc::clone(&state.legado_sync_seq);
        let my_seq = {
            let mut map = lock_unpoisoned(&seq_map);
            let entry = map.entry(book_id.clone()).or_insert(0);
            *entry += 1;
            *entry
        };
        let bid = book_id.clone();
        tokio::spawn(async move {
            // Skip stale sync before issuing HTTP request
            if lock_unpoisoned(&seq_map).get(&bid).copied() != Some(my_seq) {
                return;
            }
            let _ = sync_legado_progress(
                &srv,
                &name,
                &author,
                remote_idx,
                &ch_title,
                &settings.proxy_url,
            )
            .await;
        });
    }
    Ok(())
}

#[tauri::command]
pub fn update_book_disguise_name(
    state: State<'_, AppState>,
    book_id: String,
    disguise_filename: String,
) -> Result<(), String> {
    let mut books = lock_unpoisoned(&state.books);
    let Some(b) = books.iter_mut().find(|b| b.id == book_id) else {
        return Err("书籍不存在".to_string());
    };
    b.disguise_filename = disguise_filename.trim().to_string();
    state.storage.save_books(&books)
}

#[tauri::command]
pub fn add_bookmark(
    app: AppHandle,
    state: State<'_, AppState>,
    book_id: String,
    chapter_index: usize,
    chapter_title: String,
    scroll_ratio: f64,
    snippet: String,
) -> Result<Bookmark, String> {
    let now = chrono::Local::now().to_rfc3339();
    let bm = Bookmark {
        id: stable_id(&format!("{book_id}-{chapter_index}-{now}")),
        chapter_index,
        chapter_title,
        scroll_ratio: sanitize_scroll_ratio(scroll_ratio),
        snippet,
        created_at: now,
    };
    let snapshot = {
        let mut books = lock_unpoisoned(&state.books);
        let Some(b) = books.iter_mut().find(|b| b.id == book_id) else {
            return Err("书籍不存在".to_string());
        };
        b.bookmarks.insert(0, bm.clone());
        state.storage.save_books(&books)?;
        books.clone()
    };
    emit_books_sync(&app, &snapshot);
    Ok(bm)
}

#[tauri::command]
pub fn remove_bookmark(
    app: AppHandle,
    state: State<'_, AppState>,
    book_id: String,
    bookmark_id: String,
) -> Result<(), String> {
    let snapshot = {
        let mut books = lock_unpoisoned(&state.books);
        let Some(b) = books.iter_mut().find(|b| b.id == book_id) else {
            return Err("书籍不存在".to_string());
        };
        let before = b.bookmarks.len();
        b.bookmarks.retain(|m| m.id != bookmark_id);
        if b.bookmarks.len() == before {
            return Err("书签不存在".to_string());
        }
        state.storage.save_books(&books)?;
        books.clone()
    };
    emit_books_sync(&app, &snapshot);
    Ok(())
}

#[tauri::command]
pub fn remove_book(app: AppHandle, state: State<'_, AppState>, book_id: String) -> Result<(), String> {
    if book_id != "demo-guide" {
        validate_book_id(&book_id)?;
    }
    let (snapshot, orphan_import_path) = {
        let mut books = lock_unpoisoned(&state.books);
        let removed_path = books
            .iter()
            .find(|b| b.id == book_id)
            .filter(|b| matches!(b.kind, BookKind::Txt | BookKind::Epub))
            .map(|b| b.path_or_url.clone())
            .filter(|p| !p.trim().is_empty());
        books.retain(|b| b.id != book_id);
        state.storage.save_books(&books)?;
        let orphan = removed_path.filter(|p| {
            let key = normalize_local_path_key(p);
            !books
                .iter()
                .any(|b| normalize_local_path_key(&b.path_or_url) == key)
        });
        (books.clone(), orphan)
    };
    let _ = state.storage.clear_book_cache(&book_id);
    if let Some(path) = orphan_import_path {
        if let (Ok(canon_file), Ok(canon_imports)) = (
            std::fs::canonicalize(&path),
            std::fs::canonicalize(state.storage.imports_dir()),
        ) {
            if canon_file.starts_with(&canon_imports) {
                let _ = std::fs::remove_file(&canon_file);
            }
        }
    }
    emit_books_sync(&app, &snapshot);
    Ok(())
}

fn collect_exported_txt(storage: &Storage, book_id: &str) -> Result<(String, usize), String> {
    let chapters = if book_id == "demo-guide" {
        demo_chapters_meta()
    } else {
        storage
            .load_chapters_meta_raw(book_id)
            .ok_or_else(|| "未找到章节目录".to_string())?
    };

    let mut out = String::new();
    let mut exported = 0usize;
    for ch in chapters {
        let content = if book_id == "demo-guide" {
            Some(demo_chapter_content(ch.index))
        } else {
            storage.load_cached_chapter(book_id, ch.index)
        };
        if let Some(c) = content {
            out.push_str(&c.title);
            out.push_str("\r\n\r\n");
            for p in c.paragraphs {
                out.push_str("    ");
                out.push_str(&p);
                out.push_str("\r\n");
            }
            out.push_str("\r\n");
            exported += 1;
        }
    }
    if exported == 0 {
        return Err("没有可导出的已缓存章节，请先在线阅读缓存部分章节后再导出。".to_string());
    }
    Ok((out, exported))
}

#[tauri::command(async)]
pub fn export_book_txt(
    state: State<'_, AppState>,
    book_id: String,
    target_path: String,
) -> Result<usize, String> {
    if book_id != "demo-guide" {
        validate_book_id(&book_id)?;
    }
    let (out, exported) = collect_exported_txt(&state.storage, &book_id)?;
    write_text_atomic(&PathBuf::from(&target_path), &out)
        .map_err(|e| format!("写入导出文件失败: {e}"))?;
    Ok(exported)
}

#[tauri::command(async)]
pub fn export_book_txt_mobile(
    state: State<'_, AppState>,
    book_id: String,
) -> Result<MobileExportResult, String> {
    if book_id != "demo-guide" {
        validate_book_id(&book_id)?;
    }
    let raw_title = lock_unpoisoned(&state.books)
        .iter()
        .find(|b| b.id == book_id)
        .map(|b| b.title.clone())
        .unwrap_or_else(|| "exported_book".to_string());
    let (out, exported) = collect_exported_txt(&state.storage, &book_id)?;
    let safe_stem = sanitize_safe_stem(&raw_title, "exported_book");
    let filename = format!("{safe_stem}.txt");
    let target_path = state.storage.exports_dir().join(&filename);
    write_text_atomic(&target_path, &out)
        .map_err(|e| format!("写入导出文件失败: {e}"))?;
    let content = if out.len() <= MAX_MOBILE_EXPORT_CONTENT_BYTES {
        Some(out)
    } else {
        None
    };
    Ok(MobileExportResult {
        path: target_path.to_string_lossy().to_string(),
        filename,
        chapter_count: exported,
        content,
    })
}

#[tauri::command]
pub fn validate_regex_pattern(pattern: String) -> Result<(), String> {
    let trimmed = pattern.trim();
    if trimmed.is_empty() {
        return Err("正则表达式不能为空".to_string());
    }
    let re = regex::Regex::new(trimmed).map_err(|e| format!("正则表达式无效: {e}"))?;
    if re.is_match("") {
        return Err("正则表达式不能匹配空字符串（如 .* / ^ / a*）".to_string());
    }
    Ok(())
}

#[tauri::command(async)]
pub fn search_in_book(
    state: State<'_, AppState>,
    book_id: String,
    keyword: String,
) -> Result<Vec<TextSearchHit>, String> {
    let kw = keyword.trim();
    if kw.is_empty() {
        return Ok(vec![]);
    }
    if book_id != "demo-guide" {
        validate_book_id(&book_id)?;
    }
    let kw_lower = kw.to_lowercase();
    let chapters = if book_id == "demo-guide" {
        demo_chapters_meta()
    } else {
        state
            .storage
            .load_chapters_meta_raw(&book_id)
            .unwrap_or_default()
    };

    let mut hits = Vec::new();
    for ch in chapters {
        let content = if book_id == "demo-guide" {
            Some(demo_chapter_content(ch.index))
        } else {
            state.storage.load_cached_chapter(&book_id, ch.index)
        };
        let Some(c) = content else {
            continue;
        };
        for para in &c.paragraphs {
            let para_lower = para.to_lowercase();
            if let Some(byte_pos) = para_lower.find(&kw_lower) {
                let match_char = para_lower[..byte_pos].chars().count();
                let chars: Vec<char> = para.chars().collect();
                let start = match_char.min(chars.len()).saturating_sub(24);
                let end = (start + 80).min(chars.len());
                let mut snippet: String = chars[start..end].iter().collect();
                if start > 0 {
                    snippet = format!("…{snippet}");
                }
                if end < chars.len() {
                    snippet.push('…');
                }
                hits.push(TextSearchHit {
                    chapter_index: ch.index,
                    chapter_title: ch.title.clone(),
                    snippet,
                });
                break;
            }
        }
        if hits.len() >= 100 {
            break;
        }
    }
    Ok(hits)
}

#[tauri::command]
pub async fn search_online_books(
    state: State<'_, AppState>,
    keyword: String,
    source_id: Option<String>,
) -> Result<Vec<SearchResultItem>, String> {
    if keyword.trim().is_empty() {
        return Ok(vec![]);
    }
    let sources = lock_unpoisoned(&state.sources).clone();
    let proxy = lock_unpoisoned(&state.settings).proxy_url.clone();
    search_all_sources(&sources, &keyword, source_id.as_deref(), &proxy).await
}

#[tauri::command]
pub fn save_book_sources(
    app: AppHandle,
    state: State<'_, AppState>,
    sources: Vec<BookSource>,
) -> Result<(), String> {
    state.storage.save_sources(&sources)?;
    *lock_unpoisoned(&state.sources) = sources.clone();
    emit_sources_sync(&app, &sources);
    Ok(())
}

#[tauri::command]
pub fn reset_preset_sources(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<BookSource>, String> {
    let presets = builtin_presets();
    state.storage.save_sources(&presets)?;
    *lock_unpoisoned(&state.sources) = presets.clone();
    emit_sources_sync(&app, &presets);
    Ok(presets)
}

#[tauri::command]
pub fn import_sources_json(
    app: AppHandle,
    state: State<'_, AppState>,
    json_content: String,
) -> Result<Vec<BookSource>, String> {
    let imported = parse_import_sources(&json_content)?;
    let merged = {
        let mut list = lock_unpoisoned(&state.sources).clone();
        for item in imported {
            if let Some(existing) = list
                .iter_mut()
                .find(|s| s.id == item.id || s.name == item.name)
            {
                *existing = item;
            } else {
                list.push(item);
            }
        }
        list
    };
    state.storage.save_sources(&merged)?;
    *lock_unpoisoned(&state.sources) = merged.clone();
    emit_sources_sync(&app, &merged);
    Ok(merged)
}

#[tauri::command]
pub async fn check_all_sources_health(
    state: State<'_, AppState>,
) -> Result<Vec<SourceHealthResult>, String> {
    let sources = lock_unpoisoned(&state.sources).clone();
    let proxy = lock_unpoisoned(&state.settings).proxy_url.clone();
    let sem = Arc::new(Semaphore::new(MAX_HEALTH_CONCURRENCY));
    let mut handles = Vec::with_capacity(sources.len());
    for s in sources {
        let p = proxy.clone();
        let permit_sem = Arc::clone(&sem);
        handles.push(tokio::spawn(async move {
            let _permit = permit_sem.acquire().await.ok();
            check_source_health(s, p).await
        }));
    }
    let mut results = Vec::new();
    for h in handles {
        if let Ok(r) = h.await {
            results.push(r);
        }
    }
    Ok(results)
}

#[tauri::command]
pub async fn test_book_source_rule(
    state: State<'_, AppState>,
    url: String,
    mode: String,
    rule: String,
    charset: String,
    content_filter_regex: Option<String>,
) -> Result<RuleTestPreview, String> {
    validate_public_http_url(&url)?;
    let (proxy, enable_builtin, custom_rules) = {
        let settings = lock_unpoisoned(&state.settings);
        (
            settings.proxy_url.clone(),
            settings.enable_builtin_ad_clean,
            settings.custom_clean_rules.clone(),
        )
    };
    Ok(test_rule_on_url(
        &url,
        &mode,
        &rule,
        &charset,
        &proxy,
        enable_builtin,
        &custom_rules,
        content_filter_regex.as_deref(),
    )
    .await)
}

#[tauri::command]
pub async fn legado_list_shelf(
    state: State<'_, AppState>,
    server_url: String,
) -> Result<Vec<LegadoShelfItem>, String> {
    let normalized = normalize_server_url(&server_url)?;
    let proxy = lock_unpoisoned(&state.settings).proxy_url.clone();
    fetch_legado_bookshelf(&normalized, &proxy).await
}

#[tauri::command]
pub async fn legado_add_book(
    app: AppHandle,
    state: State<'_, AppState>,
    server_url: String,
    item: LegadoShelfItem,
) -> Result<BookMeta, String> {
    let normalized = normalize_server_url(&server_url)?;
    let proxy = lock_unpoisoned(&state.settings).proxy_url.clone();
    let chapters = fetch_legado_chapters(&normalized, &item.book_url, &proxy).await?;
    let book_id = format!(
        "legado-{}",
        stable_id(&format!("{}-{}", normalized, item.book_url))
    );
    state.storage.save_chapters_meta(&book_id, &chapters)?;

    let now = chrono::Local::now().to_rfc3339();
    let target_ch = item.dur_chapter_index.min(chapters.len().saturating_sub(1));
    let (meta, snapshot) = {
        let mut books = lock_unpoisoned(&state.books);
        let m = if let Some(existing) = books.iter_mut().find(|b| b.id == book_id) {
            existing.total_chapters = chapters.len();
            if existing.current_chapter != target_ch {
                existing.current_chapter = target_ch;
                existing.scroll_ratio = 0.0;
            }
            existing.legado_server = Some(normalized);
            existing.last_read_at = now;
            existing.clone()
        } else {
            let m = BookMeta {
                id: book_id,
                title: item.name.clone(),
                author: item.author,
                kind: BookKind::Legado,
                path_or_url: item.book_url,
                source_id: None,
                source_name: Some("Legado 同步".into()),
                disguise_filename: pick_disguise_filename(&item.name),
                total_chapters: chapters.len(),
                current_chapter: target_ch,
                scroll_ratio: 0.0,
                last_read_at: now,
                bookmarks: vec![],
                legado_server: Some(normalized),
            };
            books.insert(0, m.clone());
            m
        };
        state.storage.save_books(&books)?;
        (m, books.clone())
    };
    emit_books_sync(&app, &snapshot);
    Ok(meta)
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct RawRecommendPayload {
    recommendations: Vec<AiBookRecommendation>,
}

pub(crate) fn resolve_book_info(state: &State<'_, AppState>, book_id: &str) -> (String, String, bool) {
    let books = lock_unpoisoned(&state.books);
    let found = books.iter().find(|b| b.id == book_id);
    (
        found
            .map(|b| b.title.clone())
            .unwrap_or_else(|| "当前书籍".to_string()),
        found.map(|b| b.author.clone()).unwrap_or_default(),
        found
            .map(|b| b.kind == BookKind::Demo)
            .unwrap_or(book_id == "demo-guide"),
    )
}

#[tauri::command]
pub async fn ai_list_models(
    base_url: String,
    api_key: String,
    state: State<'_, AppState>,
) -> Result<Vec<AiModelInfo>, String> {
    let proxy = lock_unpoisoned(&state.settings).proxy_url.clone();
    list_models(&base_url, &api_key, &proxy).await
}

#[tauri::command]
pub async fn ai_test_connection(
    base_url: String,
    api_key: String,
    model: String,
    state: State<'_, AppState>,
) -> Result<AiTestResult, String> {
    let model_trimmed = model.trim().to_string();
    if model_trimmed.is_empty() {
        return Err("请先选择或填写要测试的模型名称".to_string());
    }
    let proxy = lock_unpoisoned(&state.settings).proxy_url.clone();
    let messages = vec![AiChatTurn {
        role: "user".to_string(),
        content: "请只回复 OK".to_string(),
    }];
    let started = std::time::Instant::now();
    let (reply, usage) = chat_completion_with_timeout(
        &state.storage,
        &base_url,
        &api_key,
        &proxy,
        &model_trimmed,
        messages,
        32,
        0.0,
        0,
        false,
        AI_META_TIMEOUT_SECS,
    )
    .await?;
    let latency_ms = started.elapsed().as_millis() as u64;
    Ok(AiTestResult {
        ok: true,
        latency_ms,
        model: model_trimmed,
        reply,
        usage,
    })
}

#[tauri::command(async)]
pub fn ai_get_usage(state: State<'_, AppState>) -> Result<AiUsageStats, String> {
    Ok(state.storage.load_ai_usage())
}

#[tauri::command(async)]
pub fn ai_get_book_memory_index(
    book_id: String,
    state: State<'_, AppState>,
) -> Result<BookMemoryIndex, String> {
    validate_book_id(&book_id)?;
    Ok(state.storage.load_book_memory_index(&book_id))
}

#[tauri::command(async)]
pub fn ai_get_all_memory_counts(
    state: State<'_, AppState>,
) -> Result<HashMap<String, usize>, String> {
    Ok(state.storage.load_all_memory_counts())
}

#[tauri::command(async)]
pub fn ai_get_book_memory(
    book_id: String,
    max_chapter_index: Option<usize>,
    state: State<'_, AppState>,
) -> Result<BookAiMemory, String> {
    validate_book_id(&book_id)?;
    let mem = state.storage.load_book_ai_memory(&book_id);
    Ok(match max_chapter_index {
        Some(max_ch) => filter_memory_for_chapter(&mem, max_ch),
        None => mem,
    })
}

#[tauri::command]
pub async fn ai_sync_book_memory(
    app: AppHandle,
    book_id: String,
    chapter_indices: Vec<usize>,
    force: bool,
    fetch_uncached: Option<bool>,
    state: State<'_, AppState>,
) -> Result<AiMemorySyncResult, String> {
    validate_book_id(&book_id)?;
    let (_, _, is_demo) = resolve_book_info(&state, &book_id);
    let settings = lock_unpoisoned(&state.settings).clone();
    let book_clear_seq = state.book_clear_seq(&book_id);
    let clear_guard = MemoryClearGuard {
        global_seq: state.ai_global_clear_seq.clone(),
        global_snapshot: state.ai_global_clear_seq.load(Ordering::SeqCst),
        book_seq: book_clear_seq.clone(),
        book_snapshot: book_clear_seq.load(Ordering::SeqCst),
    };
    if fetch_uncached.unwrap_or(false) {
        let book_lock = state.book_sync_lock(&book_id);
        let _fetch_guard = book_lock.lock().await;
        let book = {
            let books = lock_unpoisoned(&state.books);
            books.iter().find(|b| b.id == book_id).cloned()
        };
        if let Some(book) = book {
            if matches!(
                book.kind,
                BookKind::Online | BookKind::SmartUrl | BookKind::Legado
            ) {
                let mut target_indices = chapter_indices.clone();
                target_indices.sort();
                target_indices.dedup();
                let existing_memory = state.storage.load_book_ai_memory(&book_id);
                if let Some(chapters) = state.storage.load_chapters_meta_raw(&book_id) {
                    let mut fetched_any = false;
                    let delay_ms = if matches!(book.kind, BookKind::Legado) {
                        60
                    } else {
                        250
                    };
                    for idx in target_indices {
                        if !force && existing_memory.chapters.contains_key(&idx) {
                            continue;
                        }
                        if state.storage.has_cached_chapter(&book_id, idx) {
                            continue;
                        }
                        if clear_guard.is_cleared() {
                            break;
                        }
                        if let Some(chapter) = chapters.get(idx) {
                            if fetched_any {
                                tokio::time::sleep(std::time::Duration::from_millis(delay_ms))
                                    .await;
                            }
                            if clear_guard.is_cleared() {
                                break;
                            }
                            let _ =
                                fetch_and_cache_single_chapter(&state, &book, chapter).await;
                            fetched_any = true;
                        }
                    }
                }
            }
        }
    }

    static STREAM_BATCH_SEQ: AtomicU64 = AtomicU64::new(1);
    let batch_id = STREAM_BATCH_SEQ.fetch_add(1, Ordering::Relaxed);
    let last_emit = Arc::new(Mutex::new(
        std::time::Instant::now()
            .checked_sub(std::time::Duration::from_millis(250))
            .unwrap_or_else(std::time::Instant::now),
    ));
    let app_for_emit = app.clone();
    let bid_for_emit = book_id.clone();
    let progress_cb: Arc<dyn Fn(usize) + Send + Sync> = Arc::new(move |chars: usize| {
        let should_emit = {
            let mut guard = lock_unpoisoned(&last_emit);
            if guard.elapsed() >= std::time::Duration::from_millis(200) {
                *guard = std::time::Instant::now();
                true
            } else {
                false
            }
        };
        if should_emit {
            let _ = app_for_emit.emit(
                "ai:memory-stream-progress",
                serde_json::json!({
                    "bookId": bid_for_emit,
                    "batchId": batch_id,
                    "receivedChars": chars,
                }),
            );
        }
    });

    sync_chapters_batch_with_progress(
        &state.storage,
        &settings,
        &book_id,
        is_demo,
        chapter_indices,
        force,
        Some(clear_guard),
        Some(progress_cb),
    )
    .await
}

#[tauri::command(async)]
pub fn ai_clear_book_memory(
    book_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    validate_book_id(&book_id)?;
    let book_seq = state.book_clear_seq(&book_id);
    book_seq.fetch_add(1, Ordering::SeqCst);
    state.storage.clear_book_ai_memory(&book_id)
}

#[tauri::command(async)]
pub fn ai_clear_all_cache(state: State<'_, AppState>) -> Result<(), String> {
    state.ai_global_clear_seq.fetch_add(1, Ordering::SeqCst);
    state.storage.clear_all_ai_cache()
}

#[tauri::command]
pub async fn ai_ask_book(
    app: AppHandle,
    book_id: String,
    current_chapter: usize,
    question: String,
    history: Vec<AiChatTurn>,
    stream_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<AiAskResponse, String> {
    validate_book_id(&book_id)?;
    let trimmed_q = question.trim().to_string();
    if trimmed_q.is_empty() {
        return Err("请输入要提问的内容".to_string());
    }

    let (book_title, book_author, is_demo) = resolve_book_info(&state, &book_id);
    let settings = lock_unpoisoned(&state.settings).clone();
    let storage = state.storage.clone();
    let bid_bg = book_id.clone();
    let q_bg = trimmed_q.clone();
    let max_ctx = (settings.ai_max_context_chars as usize).clamp(2000, 50000);

    let (citations, memory_context, used_memory_chapters, fallback_excerpt) =
        tokio::task::spawn_blocking(move || {
            // 预算分配：记忆 35% / BM25 原文 35% / 当前章 30%，记忆用不满的额度让给当前章
            let mem_budget = (max_ctx * 35 / 100).clamp(800, 6000);
            let rag_budget = (max_ctx * 35 / 100).clamp(800, 6000);
            let chapter_budget_base = (max_ctx * 30 / 100).clamp(1200, 4000);

            let memory = storage.load_book_ai_memory(&bid_bg);
            let filtered = filter_memory_for_chapter(&memory, current_chapter);
            let used_mem_count = filtered.chapters.len();
            let memory_context = build_memory_context(&memory, current_chapter, mem_budget);
            let mem_leftover = mem_budget.saturating_sub(memory_context.chars().count());

            let mut citations =
                search_book_bm25(&storage, &bid_bg, is_demo, current_chapter, &q_bg, 6);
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
            let rag_leftover = rag_budget.saturating_sub(rag_used);

            // 始终附带当前章末尾原文（读者最近读到的位置），不再仅作兜底
            let chapter_budget = chapter_budget_base + mem_leftover + rag_leftover;
            let fallback_excerpt =
                load_local_chapter(&storage, &bid_bg, is_demo, current_chapter)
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
            (citations, memory_context, used_mem_count, fallback_excerpt)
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
        2. 优先依据下方提供的「阅读记忆档案」和「本地原文引用」作答；若资料不足以确定，请如实说明目前前文尚未提及，不要编造；\n\
        3. 回答简洁清晰，尽量点出相关章节号。",
        current_chapter.saturating_add(1),
        current_chapter,
        current_chapter.saturating_add(1)
    );

    if !memory_context.is_empty() {
        system_prompt.push_str("\n\n=== 阅读记忆档案（已防剧透隔离）===\n");
        system_prompt.push_str(&memory_context);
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
            current_chapter.saturating_add(1),
            fallback_excerpt
        ));
    }

    let mut messages = vec![AiChatTurn {
        role: "system".to_string(),
        content: system_prompt,
    }];

    let hist_start = history.len().saturating_sub(8);
    for turn in &history[hist_start..] {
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

    let sid = stream_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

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

    let cancels_arc = state.ai_ask_cancels.clone();
    let cancel_handle = sid.as_ref().map(|k| {
        let handle = StreamCancelHandle::new();
        lock_unpoisoned(&cancels_arc).insert(k.clone(), handle.clone());
        handle
    });
    let _cancel_guard = AskCancelGuard {
        cancels: cancels_arc,
        key: sid.clone(),
    };

    let mut pending_buf = String::new();
    let mut last_emit: Option<std::time::Instant> = None;

    let out = chat_completion_stream_with_effort_and_cancel(
        &state.storage,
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
            let Some(ref active_sid) = sid else {
                return;
            };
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
                        "bookId": &book_id,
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
                    "bookId": &book_id,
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
pub fn ai_cancel_ask_stream(
    stream_id: String,
    state: State<'_, AppState>,
) -> Result<bool, String> {
    let trimmed = stream_id.trim();
    if trimmed.is_empty() {
        return Ok(false);
    }
    let handle = lock_unpoisoned(&state.ai_ask_cancels).get(trimmed).cloned();
    if let Some(h) = handle {
        h.cancel();
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
pub async fn ai_summarize_chapter(
    book_id: String,
    chapter_index: usize,
    force: bool,
    state: State<'_, AppState>,
) -> Result<AiChapterSummaryResult, String> {
    validate_book_id(&book_id)?;
    let (_, _, is_demo) = resolve_book_info(&state, &book_id);
    let settings = lock_unpoisoned(&state.settings).clone();
    let book_clear_seq = state.book_clear_seq(&book_id);
    let clear_guard = MemoryClearGuard {
        global_seq: state.ai_global_clear_seq.clone(),
        global_snapshot: state.ai_global_clear_seq.load(Ordering::SeqCst),
        book_seq: book_clear_seq.clone(),
        book_snapshot: book_clear_seq.load(Ordering::SeqCst),
    };
    let book_lock = state.book_sync_lock(&book_id);
    let _guard = book_lock.lock().await;
    summarize_single_chapter(
        &state.storage,
        &settings,
        &book_id,
        is_demo,
        chapter_index,
        force,
        Some(clear_guard),
    )
    .await
}

#[tauri::command]
pub async fn ai_recap_recent(
    book_id: String,
    current_chapter: usize,
    count: usize,
    state: State<'_, AppState>,
) -> Result<AiTextResult, String> {
    validate_book_id(&book_id)?;
    let (book_title, _, is_demo) = resolve_book_info(&state, &book_id);
    let settings = lock_unpoisoned(&state.settings).clone();
    recap_recent_chapters(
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
pub async fn ai_refine_chapter(
    book_id: String,
    chapter_index: usize,
    state: State<'_, AppState>,
) -> Result<AiRefineResult, String> {
    validate_book_id(&book_id)?;
    let (_, _, is_demo) = resolve_book_info(&state, &book_id);
    let settings = lock_unpoisoned(&state.settings).clone();
    let storage = state.storage.clone();
    let bid_bg = book_id.clone();

    let orig = tokio::task::spawn_blocking(move || {
        load_local_chapter(&storage, &bid_bg, is_demo, chapter_index)
    })
    .await
    .map_err(|e| format!("读取本地章节失败: {e}"))?
    .ok_or_else(|| "该章节尚未缓存到本地，请先打开阅读后再进行 AI 精校".to_string())?;

    let original_text = orig.paragraphs.join("\n");
    let original_chars = original_text.chars().count();
    let max_ctx = (settings.ai_max_context_chars as usize).clamp(2000, 50000);
    if original_chars == 0 {
        return Err("该章节正文为空，无需精校".to_string());
    }
    if original_chars > max_ctx {
        return Err(format!(
            "该章节字数（{original_chars} 字）超过当前 AI 上下文上限（{max_ctx} 字），请先在 AI 设置中调大上下文上限后再精校，以免截断正文"
        ));
    }

    let messages = vec![
        AiChatTurn {
            role: "system".to_string(),
            content: concat!(
                "你是专业的小说文本精校助手。请对用户给出的章节正文进行净化与排版修复：\n",
                "1. 彻底移除混入正文的广告、求票/求收藏话术、网站水印、防盗乱码与无意义符号；\n",
                "2. 修复错误断行、多余空格与明显的错乱标点；\n",
                "3. 严格忠实原作剧情、对话与文风，严禁删减情节、严禁续写或总结；\n",
                "4. 直接输出精校后的纯正文段落，段落间用一个空行分隔，不要添加标题、解释说明或 Markdown 代码块。"
            )
            .to_string(),
        },
        AiChatTurn {
            role: "user".to_string(),
            content: format!("章节：{}\n\n{}", orig.title, original_text),
        },
    ];

    let temp = if settings.ai_temperature.is_finite() {
        settings.ai_temperature.clamp(0.0, 0.25)
    } else {
        0.15
    };
    let out = chat_completion_stream_with_progress(
        &state.storage,
        &settings.ai_base_url,
        &settings.ai_api_key,
        &settings.proxy_url,
        &settings.ai_model,
        messages,
        8192,
        temp,
        settings.ai_daily_call_limit,
        true,
        AI_STREAM_IDLE_TIMEOUT_SECS,
        AI_STREAM_TOTAL_TIMEOUT_SECS,
        |_| {},
    )
    .await?;

    if out.finish_reason == "length" {
        return Err("AI 精修输出被截断，未覆盖原章节".to_string());
    }

    let paragraphs: Vec<String> = out
        .text
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty() && !l.starts_with("```"))
        .map(|l| l.to_string())
        .collect();
    let refined_chars: usize = paragraphs.iter().map(|p| p.chars().count()).sum();
    if paragraphs.is_empty() || (original_chars > 120 && refined_chars * 10 < original_chars * 7) {
        return Err("AI 精修结果过短，疑似遗漏正文，未覆盖原章节".to_string());
    }

    let removed_paras = orig.paragraphs.len().saturating_sub(paragraphs.len());
    let refined = ChapterContent {
        book_id: orig.book_id,
        chapter_index: orig.chapter_index,
        title: orig.title,
        paragraphs,
        raw_char_count: refined_chars,
        cleaned_ads_count: orig.cleaned_ads_count.saturating_add(removed_paras),
        from_cache: true,
    };

    if !is_demo && book_id != "demo-guide" {
        let storage_save = state.storage.clone();
        let refined_save = refined.clone();
        tokio::task::spawn_blocking(move || storage_save.save_cached_chapter(&refined_save))
            .await
            .map_err(|e| format!("保存精校章节任务异常: {e}"))??;
    }

    Ok(AiRefineResult {
        chapter: refined,
        usage: out.usage,
    })
}

#[tauri::command]
pub async fn ai_generate_source_rules(
    url: String,
    mode: String,
    charset: String,
    state: State<'_, AppState>,
) -> Result<AiGeneratedSourceRules, String> {
    let settings = lock_unpoisoned(&state.settings).clone();
    generate_source_rules(&state.storage, &settings, &url, &mode, &charset).await
}

#[tauri::command]
pub async fn ai_recommend_books(
    state: State<'_, AppState>,
) -> Result<AiRecommendResult, String> {
    let shelf_summary = {
        let books = lock_unpoisoned(&state.books);
        let items: Vec<String> = books
            .iter()
            .filter(|b| b.kind != BookKind::Demo && b.id != "demo-guide")
            .take(30)
            .map(|b| {
                let author = if b.author.trim().is_empty() {
                    "未知"
                } else {
                    b.author.trim()
                };
                format!(
                    "- 《{}》 作者：{} 进度：{}/{}章",
                    b.title,
                    author,
                    b.current_chapter.saturating_add(1),
                    b.total_chapters
                )
            })
            .collect();
        items.join("\n")
    };
    let settings = lock_unpoisoned(&state.settings).clone();

    let user_prompt = if shelf_summary.is_empty() {
        "读者书架目前为空。请推荐 5 本口碑极佳、题材多样的中文网文或经典小说（覆盖仙侠、玄幻、科幻、悬疑、历史等）。".to_string()
    } else {
        format!(
            "以下是读者书架上的书籍列表及阅读进度（不包含正文）：\n{shelf_summary}\n\n请根据以上口味推荐 4 至 6 本读者可能会喜欢、且未出现在书架中的中文小说。"
        )
    };

    let messages = vec![
        AiChatTurn {
            role: "system".to_string(),
            content: concat!(
                "你是资深中文网文与小说荐书助手。请只输出一个合法 JSON 对象，不要包含 Markdown 代码块或多余文字。\n",
                "JSON 结构：{\"recommendations\":[{\"title\":\"书名\",\"author\":\"作者\",\"reason\":\"1至2句推荐理由\",\"tags\":[\"标签1\",\"标签2\"]}]}"
            )
            .to_string(),
        },
        AiChatTurn {
            role: "user".to_string(),
            content: user_prompt,
        },
    ];

    let out = chat_completion_stream_with_progress(
        &state.storage,
        &settings.ai_base_url,
        &settings.ai_api_key,
        &settings.proxy_url,
        &settings.ai_model,
        messages,
        2048,
        settings.ai_temperature,
        settings.ai_daily_call_limit,
        true,
        AI_STREAM_IDLE_TIMEOUT_SECS,
        AI_STREAM_TOTAL_TIMEOUT_SECS,
        |_| {},
    )
    .await?;
    let reply = out.text;
    let usage = out.usage;

    let slice = extract_json_block(&reply);
    let raw_list: Vec<AiBookRecommendation> =
        if let Ok(obj) = serde_json::from_str::<RawRecommendPayload>(&slice) {
            obj.recommendations
        } else {
            serde_json::from_str::<Vec<AiBookRecommendation>>(&slice)
                .map_err(|e| format!("AI 返回的荐书 JSON 无法解析: {e}"))?
        };

    let recommendations: Vec<AiBookRecommendation> = raw_list
        .into_iter()
        .filter(|r| !r.title.trim().is_empty())
        .map(|mut r| {
            r.title = r.title.trim().to_string();
            r.author = r.author.trim().to_string();
            r.reason = r.reason.trim().to_string();
            r.tags = r
                .tags
                .into_iter()
                .map(|t| t.trim().to_string())
                .filter(|t| !t.is_empty())
                .take(5)
                .collect();
            r
        })
        .take(6)
        .collect();

    Ok(AiRecommendResult {
        recommendations,
        usage,
    })
}

#[cfg(test)]
mod tests {
    #[cfg(desktop)]
    use std::str::FromStr;
    #[cfg(desktop)]
    use tauri_plugin_global_shortcut::Shortcut;

    #[cfg(desktop)]
    use super::normalize_global_shortcut;
    use super::{
        decode_base64_std, sanitize_font_filename, sanitize_import_filename,
        sanitize_scroll_ratio, validate_font_magic, validate_regex_pattern,
    };

    #[test]
    fn base64_std_decodes_padding_whitespace_and_rejects_invalid() {
        assert_eq!(decode_base64_std("").unwrap(), Vec::<u8>::new());
        assert_eq!(decode_base64_std("TQ==").unwrap(), b"M".to_vec());
        assert_eq!(decode_base64_std("TWE=").unwrap(), b"Ma".to_vec());
        assert_eq!(decode_base64_std("TWFu").unwrap(), b"Man".to_vec());
        assert_eq!(decode_base64_std("T W\r\nFu\t").unwrap(), b"Man".to_vec());
        assert_eq!(decode_base64_std("//+/").unwrap(), vec![0xff, 0xff, 0xbf]);
        assert!(decode_base64_std("TQ==TQ==").is_err());
        assert!(decode_base64_std("TWE*").is_err());
        assert!(decode_base64_std("A").is_err());
        assert!(decode_base64_std("A===").is_err());
    }
    use crate::models::AppSettings;

    #[cfg(desktop)]
    #[test]
    fn normalize_global_shortcut_parses_in_tauri_plugin() {
        let cases = [
            ("Alt+H", "Alt+H"),
            ("Ctrl+Shift+H", "Ctrl+Shift+H"),
            ("Alt+`", "Alt+Backquote"),
            ("Ctrl+Alt+]", "Ctrl+Alt+BracketRight"),
            ("F9", "F9"),
            ("Alt+Space", "Alt+Space"),
        ];
        for (input, expected) in cases {
            let norm = normalize_global_shortcut(input);
            assert_eq!(norm, expected);
            assert!(
                Shortcut::from_str(&norm).is_ok(),
                "Shortcut::from_str failed for {norm}"
            );
        }
    }

    #[test]
    fn legacy_settings_json_gets_default_hotkeys() {
        let legacy = r#"{"themeId":"idea-new-comment","bossHotkey":"Alt+H"}"#;
        let parsed: AppSettings = serde_json::from_str(legacy).unwrap();
        assert_eq!(parsed.boss_hotkey, "Alt+H");
        assert_eq!(parsed.page_up_hotkey, "W");
        assert_eq!(parsed.page_down_hotkey, "S");
        assert_eq!(parsed.toggle_toolbar_hotkey, "F11");
        assert_eq!(parsed.prev_chapter_hotkey, "ArrowLeft");
        assert_eq!(parsed.next_chapter_hotkey, "ArrowRight");
        assert_eq!(parsed.auto_scroll_hotkey, "Space");
        assert_eq!(parsed.toggle_top_hotkey, "Ctrl+T");
        assert!((parsed.auto_page_interval - 4.0).abs() < f32::EPSILON);
        assert_eq!(parsed.auto_page_mode, "fixed");
        assert_eq!(parsed.auto_page_chars_per_min, 450);
        assert!((parsed.auto_page_sec_per_line - 1.2).abs() < f32::EPSILON);
        assert!((parsed.auto_page_min_interval - 1.5).abs() < f32::EPSILON);
        assert!((parsed.auto_page_max_interval - 45.0).abs() < f32::EPSILON);
        assert!((parsed.auto_page_extra_pause - 0.5).abs() < f32::EPSILON);
        assert!(parsed.auto_page_show_countdown);
        assert_eq!(parsed.mobile_theme_id, "paper-warm");
        assert_eq!(parsed.mobile_page_turn_mode, "slide");
        assert!((parsed.mobile_font_size - 19.0).abs() < f32::EPSILON);
        assert!((parsed.mobile_line_height - 1.85).abs() < f32::EPSILON);
        assert!((parsed.mobile_paragraph_gap - 14.0).abs() < f32::EPSILON);
        assert_eq!(parsed.mobile_padding_x, 20);
        assert!((parsed.mobile_brightness - 1.0).abs() < f32::EPSILON);
        assert!(parsed.mobile_keep_screen_on);
        assert!(!parsed.mobile_skip_first_indent);
    }

    #[test]
    fn sanitize_import_filename_strips_traversal_and_checks_ext() {
        assert_eq!(
            sanitize_import_filename("../../凡人修仙传.txt").unwrap(),
            ("凡人修仙传".to_string(), "txt".to_string())
        );
        assert_eq!(
            sanitize_import_filename("C:\\tmp\\book:1?.EPUB").unwrap(),
            ("book_1_".to_string(), "epub".to_string())
        );
        assert!(sanitize_import_filename("evil.exe").is_err());
        assert!(sanitize_import_filename("noext").is_err());
    }

    #[test]
    fn sanitize_scroll_ratio_handles_non_finite() {
        assert_eq!(sanitize_scroll_ratio(f64::NAN), 0.0);
        assert_eq!(sanitize_scroll_ratio(f64::INFINITY), 0.0);
        assert_eq!(sanitize_scroll_ratio(-0.5), 0.0);
        assert_eq!(sanitize_scroll_ratio(1.5), 1.0);
        assert_eq!(sanitize_scroll_ratio(0.42), 0.42);
    }

    #[test]
    fn app_settings_sanitize_clamps_non_finite_and_invalid_modes() {
        let mut s = AppSettings {
            bg_opacity: f32::NAN,
            text_opacity: 0.01,
            font_size: 99.0,
            line_height: f32::INFINITY,
            letter_spacing: -9.0,
            paragraph_gap: 100.0,
            padding_x: 200,
            padding_y: 999,
            auto_scroll_speed: 0,
            auto_page_interval: 0.0,
            auto_page_chars_per_min: 10,
            auto_page_sec_per_line: 99.0,
            auto_page_min_interval: 80.0,
            auto_page_max_interval: 10.0,
            auto_page_extra_pause: f32::NEG_INFINITY,
            mobile_font_size: 2.0,
            mobile_line_height: 5.0,
            mobile_paragraph_gap: -3.0,
            mobile_padding_x: 100,
            mobile_brightness: 2.5,
            auto_page_mode: "bogus".to_string(),
            mobile_page_turn_mode: "curl".to_string(),
            prefix_style: "dash".to_string(),
            ..AppSettings::default()
        };
        s.sanitize();
        let d = AppSettings::default();
        assert_eq!(s.bg_opacity, d.bg_opacity);
        assert_eq!(s.text_opacity, 0.15);
        assert_eq!(s.font_size, 28.0);
        assert_eq!(s.line_height, d.line_height);
        assert_eq!(s.letter_spacing, -1.0);
        assert_eq!(s.paragraph_gap, 40.0);
        assert_eq!(s.padding_x, 64);
        assert_eq!(s.padding_y, 64);
        assert_eq!(s.auto_scroll_speed, 1);
        assert_eq!(s.auto_page_interval, 0.5);
        assert_eq!(s.auto_page_chars_per_min, 60);
        assert_eq!(s.auto_page_sec_per_line, 10.0);
        assert_eq!(s.auto_page_min_interval, 80.0);
        assert_eq!(s.auto_page_max_interval, 80.0);
        assert_eq!(s.auto_page_extra_pause, d.auto_page_extra_pause);
        assert_eq!(s.mobile_font_size, 12.0);
        assert_eq!(s.mobile_line_height, 3.0);
        assert_eq!(s.mobile_paragraph_gap, 0.0);
        assert_eq!(s.mobile_padding_x, 48);
        assert_eq!(s.mobile_brightness, 1.0);
        assert_eq!(s.auto_page_mode, "fixed");
        assert_eq!(s.mobile_page_turn_mode, "slide");
        assert_eq!(s.prefix_style, "none");
    }

    #[test]
    fn validate_regex_pattern_accepts_rust_flags_and_rejects_empty_or_lookahead() {
        assert!(validate_regex_pattern(r"(?i)chapter\s+\d+".to_string()).is_ok());
        assert!(validate_regex_pattern(r"^第[0-9一二三]+章".to_string()).is_ok());
        assert!(validate_regex_pattern("".to_string()).is_err());
        assert!(validate_regex_pattern("   ".to_string()).is_err());
        assert!(validate_regex_pattern(".*".to_string()).is_err());
        assert!(validate_regex_pattern(r"(?=abc)abc".to_string()).is_err());
    }

    #[test]
    fn sanitize_import_filename_handles_reserved_names_and_trailing_dots() {
        assert_eq!(
            sanitize_import_filename("CON.txt").unwrap(),
            ("_CON".to_string(), "txt".to_string())
        );
        assert_eq!(
            sanitize_import_filename("lpt9.part2.epub").unwrap(),
            ("_lpt9.part2".to_string(), "epub".to_string())
        );
        assert_eq!(
            sanitize_import_filename("nul.TXT").unwrap(),
            ("_nul".to_string(), "txt".to_string())
        );
        let long_name = format!("{}. .txt", "a".repeat(79));
        let (stem, ext) = sanitize_import_filename(&long_name).unwrap();
        assert_eq!(ext, "txt");
        assert_eq!(stem, "a".repeat(79));
        assert!(!stem.ends_with('.') && !stem.ends_with(' '));
        let long_dot_name = format!("{}.... .txt", "b".repeat(79));
        let (stem2, _) = sanitize_import_filename(&long_dot_name).unwrap();
        assert_eq!(stem2, "b".repeat(79));
        let cut_dot_name = format!("{}. .z.txt", "c".repeat(78));
        let (stem3, _) = sanitize_import_filename(&cut_dot_name).unwrap();
        assert_eq!(stem3, "c".repeat(78));
    }

    #[test]
    fn custom_font_validation_checks_extension_and_magic_header() {
        assert_eq!(
            sanitize_font_filename("LXGWWenKai-Regular.ttf").unwrap(),
            ("LXGWWenKai-Regular".to_string(), "ttf".to_string())
        );
        assert_eq!(
            sanitize_font_filename("my_font.WOFF2").unwrap(),
            ("my_font".to_string(), "woff2".to_string())
        );
        assert!(sanitize_font_filename("malware.exe").is_err());
        assert!(sanitize_font_filename("noext").is_err());

        assert!(validate_font_magic("ttf", &[0x00, 0x01, 0x00, 0x00, 0x00]).is_ok());
        assert!(validate_font_magic("otf", b"OTTO\x00\x00").is_ok());
        assert!(validate_font_magic("woff2", b"wOF2\x00\x00").is_ok());
        assert!(validate_font_magic("ttf", b"<html>not a font</html>").is_err());
        assert!(validate_font_magic("woff2", b"bad").is_err());
    }
}

