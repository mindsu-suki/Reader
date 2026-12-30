pub mod books;
pub mod cleaner;
pub mod commands;
pub mod crawler;
pub mod legado;
pub mod models;
pub mod storage;

use std::path::PathBuf;
use std::sync::atomic::Ordering;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager};

use crate::commands::{register_boss_shortcut, toggle_main_window, AppState};

fn fallback_app_data_dir() -> Option<PathBuf> {
    std::env::var_os("APPDATA")
        .or_else(|| std::env::var_os("LOCALAPPDATA"))
        .map(|base| PathBuf::from(base).join("com.reader.floating"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Initialize & register AppState BEFORE tauri::Builder creates any pre-configured WebView windows,
    // eliminating the Windows WebView2 startup race ("state not managed for field `state` on command `bootstrap_app`").
    let initial_state = AppState::init(fallback_app_data_dir());

    tauri::Builder::default()
        .manage(initial_state)
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(|app| {
            let state = app.state::<AppState>();
            let (boss_hotkey, always_on_top, skip_taskbar) = {
                let s = state.settings.lock().unwrap();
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
                    let state = app_handle.state::<AppState>();
                    if state.boss_shortcut_paused.swap(false, Ordering::SeqCst) {
                        let hotkey = state.settings.lock().unwrap().boss_hotkey.clone();
                        let _ = register_boss_shortcut(app_handle, &hotkey);
                    }
                    let _ = window.hide();
                }
            }
            "main" => {
                if let tauri::WindowEvent::CloseRequested { .. } = event {
                    window.app_handle().exit(0);
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            commands::bootstrap_app,
            commands::save_settings,
            commands::set_boss_shortcut_paused,
            commands::toggle_window_visibility,
            commands::open_panel_window,
            commands::navigate_main_window,
            commands::import_local_book,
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
            commands::search_in_book,
            commands::search_online_books,
            commands::save_book_sources,
            commands::reset_preset_sources,
            commands::import_sources_json,
            commands::check_all_sources_health,
            commands::test_book_source_rule,
            commands::legado_list_shelf,
            commands::legado_add_book,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Reader v4");
}
