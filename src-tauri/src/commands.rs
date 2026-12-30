use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use crate::books::epub::parse_epub_file;
use crate::books::txt::{build_chapter_content, parse_txt_file};
use crate::crawler::engine::{
    check_source_health, fetch_online_chapter_content, fetch_online_chapters, search_all_sources,
    test_rule_on_url,
};
use crate::crawler::http::{build_client, fetch_get};
use crate::crawler::presets::{builtin_presets, parse_import_sources};
use crate::crawler::smart_extract::smart_extract_toc;
use crate::legado::{
    fetch_legado_bookshelf, fetch_legado_chapters, fetch_legado_content, sync_legado_progress,
    LegadoShelfItem,
};
use crate::models::{
    AppBootstrap, AppSettings, BookKind, BookMeta, BookSource, Bookmark, ChapterContent,
    ChapterMeta, RuleTestPreview, SearchResultItem, SourceHealthResult, TextSearchHit,
};
use crate::storage::{
    demo_chapter_content, demo_chapters_meta, pick_disguise_filename, stable_id, Storage,
};

pub struct AppState {
    pub storage: Storage,
    pub settings: Mutex<AppSettings>,
    pub books: Mutex<Vec<BookMeta>>,
    pub sources: Mutex<Vec<BookSource>>,
    pub boss_shortcut_paused: AtomicBool,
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
            books: Mutex::new(books),
            sources: Mutex::new(sources),
            boss_shortcut_paused: AtomicBool::new(false),
        }
    }
}

pub fn toggle_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let visible = win.is_visible().unwrap_or(true);
        let minimized = win.is_minimized().unwrap_or(false);
        if visible && !minimized {
            let _ = app.emit_to("main", "reader:hidden", ());
            let _ = win.hide();
            if let Some(panel) = app.get_webview_window("panel") {
                let _ = panel.hide();
            }
        } else {
            let _ = win.unminimize();
            let _ = win.show();
            let _ = win.set_focus();
        }
    }
}

#[tauri::command]
pub async fn open_panel_window(app: AppHandle, tab: String) -> Result<(), String> {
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
        "scrollRatio": scroll_ratio,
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
                _ => t,
            }
        })
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join("+")
}

pub fn register_boss_shortcut(app: &AppHandle, hotkey: &str) -> Result<(), String> {
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    let normalized = normalize_global_shortcut(hotkey);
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
    } else if state.boss_shortcut_paused.swap(false, Ordering::SeqCst) {
        let hotkey = state.settings.lock().unwrap().boss_hotkey.clone();
        register_boss_shortcut(&app, &hotkey)
    } else {
        Ok(())
    }
}

#[tauri::command]
pub fn bootstrap_app(state: State<'_, AppState>) -> Result<AppBootstrap, String> {
    let settings = state.settings.lock().unwrap().clone();
    let books = state.books.lock().unwrap().clone();
    let sources = state.sources.lock().unwrap().clone();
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
    state: State<'_, AppState>,
    settings: AppSettings,
) -> Result<(), String> {
    let old_hotkey = state.settings.lock().unwrap().boss_hotkey.clone();
    let new_hotkey = settings.boss_hotkey.clone();

    if old_hotkey != new_hotkey {
        state.boss_shortcut_paused.store(false, Ordering::SeqCst);
        if let Err(err) = register_boss_shortcut(&app, &new_hotkey) {
            let _ = register_boss_shortcut(&app, &old_hotkey);
            let current = state.settings.lock().unwrap().clone();
            let _ = app.emit("sync:settings", &current);
            return Err(err);
        }
    }

    *state.settings.lock().unwrap() = settings.clone();
    state.storage.save_settings(&settings)?;
    let _ = app.emit("sync:settings", &settings);
    Ok(())
}

#[tauri::command]
pub fn toggle_window_visibility(app: AppHandle) {
    toggle_main_window(&app);
}

#[tauri::command]
pub fn import_local_book(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<BookMeta, String> {
    let pb = PathBuf::from(&path);
    if !pb.exists() {
        return Err(format!("文件不存在: {path}"));
    }
    let ext = pb
        .extension()
        .map(|s| s.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();

    let settings = state.settings.lock().unwrap().clone();
    let (kind, parsed) = match ext.as_str() {
        "txt" => (
            BookKind::Txt,
            parse_txt_file(
                &pb,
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

    let book_id = format!("local-{}", stable_id(&path));
    let total_chapters = parsed.chapters.len();

    let mut chapter_metas = Vec::with_capacity(total_chapters);
    for (meta, paras) in parsed.chapters {
        let content = build_chapter_content(&book_id, &meta, paras);
        state.storage.save_cached_chapter(&content)?;
        chapter_metas.push(meta);
    }
    state.storage.save_chapters_meta(&book_id, &chapter_metas)?;

    let now = chrono::Local::now().to_rfc3339();
    let mut books = state.books.lock().unwrap();
    let book_meta = if let Some(existing) = books.iter_mut().find(|b| b.id == book_id) {
        existing.title = parsed.title;
        existing.author = parsed.author;
        existing.total_chapters = total_chapters;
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
    let _ = app.emit("sync:books", books.clone());
    Ok(book_meta)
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
    let source = {
        let sources = state.sources.lock().unwrap();
        sources
            .iter()
            .find(|s| s.id == source_id)
            .cloned()
            .ok_or_else(|| "未找到对应的书源".to_string())?
    };
    let proxy = state.settings.lock().unwrap().proxy_url.clone();

    let chapters = fetch_online_chapters(&source, &book_url, &proxy).await?;
    let book_id = format!("ol-{}", stable_id(&format!("{}-{}", source.id, book_url)));
    state.storage.save_chapters_meta(&book_id, &chapters)?;

    let now = chrono::Local::now().to_rfc3339();
    let mut books = state.books.lock().unwrap();
    let book_meta = if let Some(existing) = books.iter_mut().find(|b| b.id == book_id) {
        existing.total_chapters = chapters.len();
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
    let _ = app.emit("sync:books", books.clone());
    Ok(book_meta)
}

#[tauri::command]
pub async fn add_smart_url_book(
    app: AppHandle,
    state: State<'_, AppState>,
    toc_url: String,
) -> Result<BookMeta, String> {
    let url = toc_url.trim().to_string();
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err("请输入以 http:// 或 https:// 开头的小说目录页 URL".into());
    }
    let proxy = state.settings.lock().unwrap().proxy_url.clone();
    let client = build_client(&proxy, 15)?;
    let resp = fetch_get(&client, &url, None, "auto").await?;
    let smart = smart_extract_toc(&resp.html, &resp.final_url)?;

    let book_id = format!("smart-{}", stable_id(&resp.final_url));
    state.storage.save_chapters_meta(&book_id, &smart.chapters)?;

    let now = chrono::Local::now().to_rfc3339();
    let mut books = state.books.lock().unwrap();
    let book_meta = if let Some(existing) = books.iter_mut().find(|b| b.id == book_id) {
        existing.total_chapters = smart.chapters.len();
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
    let _ = app.emit("sync:books", books.clone());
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
    state
        .storage
        .load_chapters_meta(&book_id)
        .ok_or_else(|| "未找到该书章节目录缓存，请尝试刷新目录".to_string())
}

#[tauri::command]
pub async fn refresh_book_chapters(
    state: State<'_, AppState>,
    book_id: String,
) -> Result<Vec<ChapterMeta>, String> {
    let book = {
        let books = state.books.lock().unwrap();
        books
            .iter()
            .find(|b| b.id == book_id)
            .cloned()
            .ok_or_else(|| "书籍不存在".to_string())?
    };
    let proxy = state.settings.lock().unwrap().proxy_url.clone();

    let chapters = match book.kind {
        BookKind::Demo => demo_chapters_meta(),
        BookKind::Online => {
            let sid = book.source_id.clone().unwrap_or_default();
            let src = state
                .sources
                .lock()
                .unwrap()
                .iter()
                .find(|s| s.id == sid)
                .cloned()
                .ok_or_else(|| "关联书源已删除".to_string())?;
            fetch_online_chapters(&src, &book.path_or_url, &proxy).await?
        }
        BookKind::SmartUrl => {
            let client = build_client(&proxy, 15)?;
            let resp = fetch_get(&client, &book.path_or_url, None, "auto").await?;
            smart_extract_toc(&resp.html, &resp.final_url)?.chapters
        }
        BookKind::Legado => {
            let server = book
                .legado_server
                .clone()
                .unwrap_or_else(|| state.settings.lock().unwrap().legado_server_url.clone());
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
    {
        let mut books = state.books.lock().unwrap();
        if let Some(b) = books.iter_mut().find(|b| b.id == book_id) {
            b.total_chapters = chapters.len();
        }
        let _ = state.storage.save_books(&books);
    }
    Ok(chapters)
}

#[tauri::command]
pub async fn get_chapter_content(
    state: State<'_, AppState>,
    book_id: String,
    chapter_index: usize,
    force_refresh: Option<bool>,
) -> Result<ChapterContent, String> {
    if book_id == "demo-guide" {
        return Ok(demo_chapter_content(chapter_index));
    }

    let force = force_refresh.unwrap_or(false);
    if !force {
        if let Some(cached) = state.storage.load_cached_chapter(&book_id, chapter_index) {
            spawn_prefetch_next(&state, &book_id, chapter_index);
            return Ok(cached);
        }
    }

    let book = {
        let books = state.books.lock().unwrap();
        books
            .iter()
            .find(|b| b.id == book_id)
            .cloned()
            .ok_or_else(|| "书籍不存在".to_string())?
    };

    let chapters = state
        .storage
        .load_chapters_meta(&book_id)
        .ok_or_else(|| "章节目录缺失".to_string())?;
    let chapter = chapters
        .get(chapter_index)
        .cloned()
        .ok_or_else(|| format!("章节索引越界: {chapter_index}"))?;

    let settings = state.settings.lock().unwrap().clone();
    let content = match book.kind {
        BookKind::Online => {
            let sid = book.source_id.clone().unwrap_or_default();
            let src = state
                .sources
                .lock()
                .unwrap()
                .iter()
                .find(|s| s.id == sid)
                .cloned();
            fetch_online_chapter_content(
                &book_id,
                &chapter,
                src.as_ref(),
                &settings.proxy_url,
                settings.enable_builtin_ad_clean,
                &settings.custom_clean_rules,
            )
            .await?
        }
        BookKind::SmartUrl => {
            fetch_online_chapter_content(
                &book_id,
                &chapter,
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
                .unwrap_or_else(|| settings.legado_server_url.clone());
            fetch_legado_content(
                &server,
                &book_id,
                &book.path_or_url,
                &chapter,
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

    let _ = state.storage.save_cached_chapter(&content);
    spawn_prefetch_next(&state, &book_id, chapter_index);
    Ok(content)
}

/// Silently prefetch the next chapter in background for zero-latency turning on Biquge sites.
fn spawn_prefetch_next(state: &State<'_, AppState>, book_id: &str, current_index: usize) {
    let next_index = current_index + 1;
    if state.storage.load_cached_chapter(book_id, next_index).is_some() {
        return;
    }

    let book = {
        let books = state.books.lock().unwrap();
        books.iter().find(|b| b.id == book_id).cloned()
    };
    let Some(book) = book else {
        return;
    };
    if !matches!(book.kind, BookKind::Online | BookKind::SmartUrl | BookKind::Legado) {
        return;
    }

    let Some(chapters) = state.storage.load_chapters_meta(book_id) else {
        return;
    };
    let Some(next_chapter) = chapters.get(next_index).cloned() else {
        return;
    };

    let storage = state.storage.clone();
    let settings = state.settings.lock().unwrap().clone();
    let source = book.source_id.as_ref().and_then(|sid| {
        state
            .sources
            .lock()
            .unwrap()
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
            let _ = storage.save_cached_chapter(&content);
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
    let clamped = scroll_ratio.clamp(0.0, 1.0);
    let legado_sync_info = {
        let mut books = state.books.lock().unwrap();
        let mut sync = None;
        if let Some(b) = books.iter_mut().find(|b| b.id == book_id) {
            b.current_chapter = chapter_index;
            b.scroll_ratio = clamped;
            b.last_read_at = chrono::Local::now().to_rfc3339();
            if b.kind == BookKind::Legado {
                sync = Some((
                    b.legado_server.clone(),
                    b.title.clone(),
                    b.author.clone(),
                ));
            }
        }
        state.storage.save_books(&books)?;
        sync
    };

    let _ = app.emit_to(
        "panel",
        "sync:progress",
        serde_json::json!({
            "bookId": book_id,
            "chapterIndex": chapter_index,
            "scrollRatio": clamped,
        }),
    );

    if let Some((srv_opt, name, author)) = legado_sync_info {
        let settings = state.settings.lock().unwrap().clone();
        let srv = srv_opt.unwrap_or(settings.legado_server_url);
        let ch_title = chapter_title.unwrap_or_default();
        let _ = sync_legado_progress(
            &srv,
            &name,
            &author,
            chapter_index,
            &ch_title,
            &settings.proxy_url,
        )
        .await;
    }
    Ok(())
}

#[tauri::command]
pub fn update_book_disguise_name(
    state: State<'_, AppState>,
    book_id: String,
    disguise_filename: String,
) -> Result<(), String> {
    let mut books = state.books.lock().unwrap();
    if let Some(b) = books.iter_mut().find(|b| b.id == book_id) {
        b.disguise_filename = disguise_filename.trim().to_string();
    }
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
        scroll_ratio,
        snippet,
        created_at: now,
    };
    let mut books = state.books.lock().unwrap();
    if let Some(b) = books.iter_mut().find(|b| b.id == book_id) {
        b.bookmarks.insert(0, bm.clone());
    }
    state.storage.save_books(&books)?;
    let _ = app.emit("sync:books", books.clone());
    Ok(bm)
}

#[tauri::command]
pub fn remove_bookmark(
    app: AppHandle,
    state: State<'_, AppState>,
    book_id: String,
    bookmark_id: String,
) -> Result<(), String> {
    let mut books = state.books.lock().unwrap();
    if let Some(b) = books.iter_mut().find(|b| b.id == book_id) {
        b.bookmarks.retain(|m| m.id != bookmark_id);
    }
    state.storage.save_books(&books)?;
    let _ = app.emit("sync:books", books.clone());
    Ok(())
}

#[tauri::command]
pub fn remove_book(app: AppHandle, state: State<'_, AppState>, book_id: String) -> Result<(), String> {
    let snapshot = {
        let mut books = state.books.lock().unwrap();
        books.retain(|b| b.id != book_id);
        state.storage.save_books(&books)?;
        books.clone()
    };
    let _ = state.storage.clear_book_cache(&book_id);
    let _ = app.emit("sync:books", snapshot);
    Ok(())
}

#[tauri::command]
pub fn export_book_txt(
    state: State<'_, AppState>,
    book_id: String,
    target_path: String,
) -> Result<usize, String> {
    let chapters = if book_id == "demo-guide" {
        demo_chapters_meta()
    } else {
        state
            .storage
            .load_chapters_meta(&book_id)
            .ok_or_else(|| "未找到章节目录".to_string())?
    };

    let mut out = String::new();
    let mut exported = 0usize;
    for ch in chapters {
        let content = if book_id == "demo-guide" {
            Some(demo_chapter_content(ch.index))
        } else {
            state.storage.load_cached_chapter(&book_id, ch.index)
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
    fs::write(&target_path, out).map_err(|e| format!("写入导出文件失败: {e}"))?;
    Ok(exported)
}

#[tauri::command]
pub fn search_in_book(
    state: State<'_, AppState>,
    book_id: String,
    keyword: String,
) -> Result<Vec<TextSearchHit>, String> {
    let kw = keyword.trim();
    if kw.is_empty() {
        return Ok(vec![]);
    }
    let chapters = if book_id == "demo-guide" {
        demo_chapters_meta()
    } else {
        state.storage.load_chapters_meta(&book_id).unwrap_or_default()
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
            if para.contains(kw) {
                let snippet: String = para.chars().take(80).collect();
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
    let sources = state.sources.lock().unwrap().clone();
    let proxy = state.settings.lock().unwrap().proxy_url.clone();
    Ok(search_all_sources(&sources, &keyword, source_id.as_deref(), &proxy).await)
}

#[tauri::command]
pub fn save_book_sources(
    app: AppHandle,
    state: State<'_, AppState>,
    sources: Vec<BookSource>,
) -> Result<(), String> {
    *state.sources.lock().unwrap() = sources.clone();
    state.storage.save_sources(&sources)?;
    let _ = app.emit("sync:sources", &sources);
    Ok(())
}

#[tauri::command]
pub fn reset_preset_sources(app: AppHandle, state: State<'_, AppState>) -> Result<Vec<BookSource>, String> {
    let presets = builtin_presets();
    *state.sources.lock().unwrap() = presets.clone();
    state.storage.save_sources(&presets)?;
    let _ = app.emit("sync:sources", &presets);
    Ok(presets)
}

#[tauri::command]
pub fn import_sources_json(
    app: AppHandle,
    state: State<'_, AppState>,
    json_content: String,
) -> Result<Vec<BookSource>, String> {
    let imported = parse_import_sources(&json_content)?;
    let mut sources = state.sources.lock().unwrap();
    for item in imported {
        if let Some(existing) = sources.iter_mut().find(|s| s.id == item.id || s.name == item.name)
        {
            *existing = item;
        } else {
            sources.push(item);
        }
    }
    let cloned = sources.clone();
    state.storage.save_sources(&cloned)?;
    let _ = app.emit("sync:sources", &cloned);
    Ok(cloned)
}

#[tauri::command]
pub async fn check_all_sources_health(
    state: State<'_, AppState>,
) -> Result<Vec<SourceHealthResult>, String> {
    let sources = state.sources.lock().unwrap().clone();
    let proxy = state.settings.lock().unwrap().proxy_url.clone();
    let mut handles = Vec::with_capacity(sources.len());
    for s in sources {
        let p = proxy.clone();
        handles.push(tokio::spawn(async move { check_source_health(s, p).await }));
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
) -> Result<RuleTestPreview, String> {
    let proxy = state.settings.lock().unwrap().proxy_url.clone();
    Ok(test_rule_on_url(&url, &mode, &rule, &charset, &proxy).await)
}

#[tauri::command]
pub async fn legado_list_shelf(
    state: State<'_, AppState>,
    server_url: String,
) -> Result<Vec<LegadoShelfItem>, String> {
    let proxy = state.settings.lock().unwrap().proxy_url.clone();
    fetch_legado_bookshelf(&server_url, &proxy).await
}

#[tauri::command]
pub async fn legado_add_book(
    app: AppHandle,
    state: State<'_, AppState>,
    server_url: String,
    item: LegadoShelfItem,
) -> Result<BookMeta, String> {
    let proxy = state.settings.lock().unwrap().proxy_url.clone();
    let chapters = fetch_legado_chapters(&server_url, &item.book_url, &proxy).await?;
    let book_id = format!("legado-{}", stable_id(&format!("{}-{}", server_url, item.book_url)));
    state.storage.save_chapters_meta(&book_id, &chapters)?;

    let now = chrono::Local::now().to_rfc3339();
    let mut books = state.books.lock().unwrap();
    let meta = if let Some(existing) = books.iter_mut().find(|b| b.id == book_id) {
        existing.total_chapters = chapters.len();
        existing.current_chapter = item.dur_chapter_index.min(chapters.len().saturating_sub(1));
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
            current_chapter: item.dur_chapter_index.min(chapters.len().saturating_sub(1)),
            scroll_ratio: 0.0,
            last_read_at: now,
            bookmarks: vec![],
            legado_server: Some(server_url),
        };
        books.insert(0, m.clone());
        m
    };
    state.storage.save_books(&books)?;
    let _ = app.emit("sync:books", books.clone());
    Ok(meta)
}

#[cfg(test)]
mod tests {
    use std::str::FromStr;
    use tauri_plugin_global_shortcut::Shortcut;

    use super::normalize_global_shortcut;
    use crate::models::AppSettings;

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
    }
}
