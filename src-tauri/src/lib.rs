pub mod ai;
pub mod books;
pub mod cleaner;
pub mod commands;
pub mod commands_ai_v2;
pub mod crawler;
pub mod legado;
pub mod models;
pub mod storage;
pub mod tts;

#[cfg(desktop)]
use std::path::PathBuf;

#[cfg(desktop)]
use tauri::menu::{Menu, MenuItem};
#[cfg(desktop)]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
#[cfg(desktop)]
use tauri::Emitter;
use tauri::Manager;

#[cfg(desktop)]
use crate::commands::{
    lock_unpoisoned, register_boss_shortcut, resume_boss_shortcut_if_paused, toggle_main_window,
};
use crate::commands::AppState;

#[cfg(desktop)]
fn fallback_app_data_dir() -> Option<PathBuf> {
    std::env::var_os("APPDATA")
        .or_else(|| std::env::var_os("LOCALAPPDATA"))
        .map(|base| PathBuf::from(base).join("com.reader.floating"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default().plugin(tauri_plugin_dialog::init());

    #[cfg(desktop)]
    {
        // Initialize & register AppState BEFORE tauri::Builder creates any pre-configured WebView windows,
        // eliminating the Windows WebView2 startup race ("state not managed for field `state` on command `bootstrap_app`").
        let initial_state = AppState::init(fallback_app_data_dir());
        builder = builder
            .manage(initial_state)
            .plugin(tauri_plugin_global_shortcut::Builder::new().build())
            .setup(|app| {
                let state = app.state::<AppState>();
                let (boss_hotkey, always_on_top, skip_taskbar) = {
                    let s = lock_unpoisoned(&state.settings);
                    (s.boss_hotkey.clone(), s.always_on_top, s.skip_taskbar)
                };

                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.set_always_on_top(always_on_top);
                    let _ = win.set_skip_taskbar(skip_taskbar);
                }

                // Register global boss key (default Alt+H)
                let _ = register_boss_shortcut(app.handle(), &boss_hotkey);

                // Build discreet system tray menu
                let toggle_label = if boss_hotkey.trim().is_empty() {
                    "显示 / 隐藏悬浮窗".to_string()
                } else {
                    format!("显示 / 隐藏悬浮窗 ({})", boss_hotkey.trim())
                };
                let show_item = MenuItem::with_id(app, "toggle", toggle_label, true, None::<&str>)?;
                *lock_unpoisoned(&state.tray_toggle_item) = Some(show_item.clone());
                let center_item = MenuItem::with_id(app, "center", "重置窗口居中并恢复不透明", true, None::<&str>)?;
                let quit_item = MenuItem::with_id(app, "quit", "退出 Reader", true, None::<&str>)?;
                let menu = Menu::with_items(app, &[&show_item, &center_item, &quit_item])?;

                let mut tray_builder = TrayIconBuilder::new()
                    .menu(&menu)
                    .tooltip("Reader")
                    .on_menu_event(|app, event| match event.id.as_ref() {
                        "toggle" => toggle_main_window(app),
                        "center" => {
                            if let Some(win) = app.get_webview_window("main") {
                                let _ = win.unminimize();
                                let _ = win.show();
                                let _ = win.center();
                                let _ = win.set_focus();
                            }
                            let _ = app.emit("reader:reset-opacity", ());
                        }
                        "quit" => app.exit(0),
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } = event
                        {
                            toggle_main_window(tray.app_handle());
                        }
                    });

                if let Some(icon) = app.default_window_icon() {
                    tray_builder = tray_builder.icon(icon.clone());
                }
                let _ = tray_builder.build(app);

                Ok(())
            })
            .on_window_event(|window, event| match window.label() {
                "panel" => {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        // Hide instead of destroying so reopening is instant and never deadlocks WebView2
                        api.prevent_close();
                        let app_handle = window.app_handle();
                        let _ = resume_boss_shortcut_if_paused(app_handle);
                        let _ = window.hide();
                    }
                }
                "main" => {
                    if let tauri::WindowEvent::CloseRequested { .. } = event {
                        window.app_handle().exit(0);
                    }
                }
                _ => {}
            });
    }

    #[cfg(not(desktop))]
    {
        builder = builder.setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .or_else(|_| app.path().app_local_data_dir())
                .or_else(|_| app.path().cache_dir())
                .ok();
            app.manage(AppState::init(app_data_dir));
            Ok(())
        });
    }

    builder
        .invoke_handler(tauri::generate_handler![
            commands::bootstrap_app,
            commands::save_settings,
            commands::set_boss_shortcut_paused,
            commands::toggle_window_visibility,
            commands::open_panel_window,
            commands::consume_pending_panel_tab,
            commands::navigate_main_window,
            commands::import_local_book,
            commands::import_local_book_bytes,
            commands::import_custom_font_bytes,
            commands::begin_local_import,
            commands::append_local_import_chunk,
            commands::finish_local_book_import,
            commands::finish_custom_font_import,
            commands::abort_local_import,
            commands::list_custom_fonts,
            commands::read_custom_font_bytes,
            commands::delete_custom_font,
            commands::add_online_book,
            commands::add_smart_url_book,
            commands::get_book_chapters,
            commands::refresh_book_chapters,
            commands::get_chapter_content,
            commands::update_book_progress,
            commands::update_book_disguise_name,
            commands::add_bookmark,
            commands::remove_bookmark,
            commands::remove_book,
            commands::export_book_txt,
            commands::export_book_txt_mobile,
            commands::validate_regex_pattern,
            commands::search_in_book,
            commands::search_online_books,
            commands::save_book_sources,
            commands::reset_preset_sources,
            commands::import_sources_json,
            commands::check_all_sources_health,
            commands::test_book_source_rule,
            commands::legado_list_shelf,
            commands::legado_add_book,
            commands::ai_list_models,
            commands::ai_test_connection,
            commands::ai_get_usage,
            commands::ai_get_book_memory_index,
            commands::ai_get_all_memory_counts,
            commands::ai_get_book_memory,
            commands::ai_sync_book_memory,
            commands::ai_clear_book_memory,
            commands::ai_clear_all_cache,
            commands::ai_ask_book,
            commands::ai_cancel_ask_stream,
            commands::ai_summarize_chapter,
            commands::ai_recap_recent,
            commands::ai_refine_chapter,
            commands::ai_generate_source_rules,
            commands::ai_recommend_books,
            commands_ai_v2::ai_recap_recent_v2,
            commands_ai_v2::ai_ask_book_v2,
            commands_ai_v2::ai_cancel_deep_agent,
            commands_ai_v2::ai_list_characters,
            commands_ai_v2::ai_get_character_detail,
            commands_ai_v2::ai_update_character,
            commands_ai_v2::ai_merge_characters,
            commands_ai_v2::ai_list_events,
            commands_ai_v2::ai_get_relationship_graph,
            commands_ai_v2::ai_get_memory_changes,
            commands_ai_v2::ai_revert_memory_change,
            commands_ai_v2::ai_resolve_memory_conflict,
            commands_ai_v2::ai_get_knowledge_overview,
            commands_ai_v2::ai_estimate_rebuild,
            commands_ai_v2::ai_start_rebuild,
            commands_ai_v2::ai_control_rebuild,
            commands_ai_v2::ai_get_rebuild_status,
            tts::tts_synthesize,
            tts::tts_prefetch,
            tts::tts_list_voices,
            tts::tts_cache_size,
            tts::tts_clear_cache,
            tts::roles::tts_analyze_chapter,
            tts::roles::tts_get_characters,
            tts::roles::tts_update_character_voice,
            tts::roles::tts_reset_character_voice,
            tts::roles::tts_cancel_analysis,
            tts::roles::tts_clear_analysis_cache,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Reader v4");
}


