use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sha2::{Digest, Sha256};

use crate::crawler::presets::builtin_presets;
use crate::models::{AppSettings, BookKind, BookMeta, BookSource, ChapterContent, ChapterMeta};

static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

const DISGUISE_POOL: &[&str] = &[
    "SessionManager.java",
    "StreamTokenizer.rs",
    "HttpPipeline.ts",
    "CacheStrategy.go",
    "AstLowering.cpp",
    "QueryPlanner.kt",
    "EventDispatcher.ts",
    "ConfigLoader.rs",
    "MetricsCollector.py",
    "LayoutEngine.tsx",
    "AuthMiddleware.java",
    "IndexBuilder.cpp",
];

pub fn validate_book_id(book_id: &str) -> Result<(), String> {
    if book_id.is_empty()
        || !book_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("无效的 book_id".to_string());
    }
    Ok(())
}

pub fn stable_id(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(16);
    for b in &digest[..8] {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{:02x}", b);
    }
    hex
}

pub fn pick_disguise_filename(seed: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(seed.as_bytes());
    let digest = hasher.finalize();
    let idx = (digest[0] as usize) % DISGUISE_POOL.len();
    DISGUISE_POOL[idx].to_string()
}

fn backup_corrupt_file(path: &Path) {
    let ts = chrono::Local::now().format("%Y%m%d%H%M%S").to_string();
    let fname = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "data.json".to_string());
    let bak = path.with_file_name(format!("{fname}.corrupt.{ts}.bak"));
    let _ = fs::copy(path, bak);
}

pub fn write_bytes_atomic_opts(path: &Path, data: &[u8], sync: bool) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create dir: {e}"))?;
    }
    let pid = std::process::id();
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let fname = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "data".to_string());
    let tmp = path.with_file_name(format!("{fname}.{pid}.{seq}.tmp"));

    let write_res = (|| -> Result<(), String> {
        let mut f = File::create(&tmp).map_err(|e| format!("Failed to create temp file: {e}"))?;
        f.write_all(data)
            .map_err(|e| format!("Failed to write temp file: {e}"))?;
        if sync {
            let _ = f.sync_all();
        }
        Ok(())
    })();

    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }

    let mut last_err = None;
    for attempt in 0..5 {
        match fs::rename(&tmp, path) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_err = Some(e);
                if attempt < 4 {
                    std::thread::sleep(Duration::from_millis(20));
                }
            }
        }
    }

    let _ = fs::remove_file(&tmp);
    Err(format!(
        "Failed to replace target file: {}",
        last_err.map(|e| e.to_string()).unwrap_or_default()
    ))
}

pub fn write_bytes_atomic(path: &Path, data: &[u8]) -> Result<(), String> {
    write_bytes_atomic_opts(path, data, true)
}

pub fn write_text_atomic(path: &Path, content: &str) -> Result<(), String> {
    write_bytes_atomic(path, content.as_bytes())
}

#[derive(Debug, Clone)]
pub struct Storage {
    root: PathBuf,
    write_lock: Arc<Mutex<()>>,
}

impl Storage {
    pub fn new(app_data_dir: Option<PathBuf>) -> Self {
        #[cfg(desktop)]
        let root = {
            // Prefer portable directory next to executable if writable, else AppData
            let portable = std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|d| d.join("reader_data")));

            if let Some(dir) = portable {
                if Self::is_writable_dir(&dir) {
                    dir
                } else {
                    app_data_dir.unwrap_or_else(|| PathBuf::from("./reader_data"))
                }
            } else {
                app_data_dir.unwrap_or_else(|| PathBuf::from("./reader_data"))
            }
        };

        #[cfg(not(desktop))]
        let root = app_data_dir.unwrap_or_else(|| PathBuf::from("./reader_data"));

        let _ = fs::create_dir_all(root.join("cache"));
        Self {
            root,
            write_lock: Arc::new(Mutex::new(())),
        }
    }

    #[cfg(desktop)]
    fn is_writable_dir(dir: &Path) -> bool {
        if fs::create_dir_all(dir).is_err() {
            return false;
        }
        let probe = dir.join(".write_probe");
        if fs::write(&probe, b"ok").is_ok() {
            let _ = fs::remove_file(&probe);
            true
        } else {
            false
        }
    }

    pub fn imports_dir(&self) -> PathBuf {
        let dir = self.root.join("imports");
        let _ = fs::create_dir_all(&dir);
        dir
    }

    pub fn exports_dir(&self) -> PathBuf {
        let dir = self.root.join("exports");
        let _ = fs::create_dir_all(&dir);
        dir
    }

    pub fn data_dir_string(&self) -> String {
        self.root.to_string_lossy().to_string()
    }

    fn settings_path(&self) -> PathBuf {
        self.root.join("settings.json")
    }

    fn books_path(&self) -> PathBuf {
        self.root.join("books.json")
    }

    fn sources_path(&self) -> PathBuf {
        self.root.join("sources.json")
    }

    fn book_cache_dir(&self, book_id: &str) -> Result<PathBuf, String> {
        validate_book_id(book_id)?;
        Ok(self.root.join("cache").join(book_id))
    }

    fn chapter_cache_path(&self, book_id: &str, chapter_index: usize) -> Result<PathBuf, String> {
        Ok(self
            .book_cache_dir(book_id)?
            .join(format!("ch_{chapter_index:05}.json")))
    }

    fn write_json_atomic_opts<T: serde::Serialize>(
        &self,
        path: &Path,
        value: &T,
        sync: bool,
    ) -> Result<(), String> {
        let _guard = self.write_lock.lock().unwrap_or_else(|e| e.into_inner());
        let data = serde_json::to_string_pretty(value)
            .map_err(|e| format!("Failed to serialize json: {e}"))?;
        write_bytes_atomic_opts(path, data.as_bytes(), sync)
    }

    fn write_json_atomic<T: serde::Serialize>(&self, path: &Path, value: &T) -> Result<(), String> {
        self.write_json_atomic_opts(path, value, true)
    }

    pub fn load_settings(&self) -> AppSettings {
        let path = self.settings_path();
        let mut settings = match fs::read_to_string(&path) {
            Ok(raw) => match serde_json::from_str::<AppSettings>(&raw) {
                Ok(settings) => settings,
                Err(_) => {
                    backup_corrupt_file(&path);
                    AppSettings::default()
                }
            },
            Err(e) if e.kind() == ErrorKind::NotFound => AppSettings::default(),
            Err(_) => AppSettings::default(),
        };
        settings.sanitize();
        settings
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        self.write_json_atomic(&self.settings_path(), settings)
    }

    pub fn load_books(&self) -> Vec<BookMeta> {
        let path = self.books_path();
        match fs::read_to_string(&path) {
            Ok(raw) => match serde_json::from_str::<Vec<BookMeta>>(&raw) {
                Ok(mut books) => {
                    if books.is_empty() {
                        books.push(demo_book_meta());
                    }
                    books
                }
                Err(_) => {
                    // Never overwrite a corrupt books.json silently!
                    backup_corrupt_file(&path);
                    vec![demo_book_meta()]
                }
            },
            Err(e) if e.kind() == ErrorKind::NotFound => {
                let books = vec![demo_book_meta()];
                let _ = self.save_books(&books);
                books
            }
            Err(_) => vec![demo_book_meta()],
        }
    }

    pub fn save_books(&self, books: &[BookMeta]) -> Result<(), String> {
        self.write_json_atomic(&self.books_path(), &books)
    }

    pub fn load_sources(&self) -> Vec<BookSource> {
        let path = self.sources_path();
        match fs::read_to_string(&path) {
            Ok(raw) => match serde_json::from_str::<Vec<BookSource>>(&raw) {
                Ok(list) => list,
                Err(_) => {
                    // Never overwrite a corrupt sources.json silently!
                    backup_corrupt_file(&path);
                    builtin_presets()
                }
            },
            Err(e) if e.kind() == ErrorKind::NotFound => {
                let presets = builtin_presets();
                let _ = self.save_sources(&presets);
                presets
            }
            Err(_) => builtin_presets(),
        }
    }

    pub fn save_sources(&self, sources: &[BookSource]) -> Result<(), String> {
        self.write_json_atomic(&self.sources_path(), &sources)
    }

    pub fn load_chapters_meta_raw(&self, book_id: &str) -> Option<Vec<ChapterMeta>> {
        let path = self.book_cache_dir(book_id).ok()?.join("chapters.json");
        let raw = fs::read_to_string(path).ok()?;
        serde_json::from_str(&raw).ok()
    }

    pub fn load_chapters_meta(&self, book_id: &str) -> Option<Vec<ChapterMeta>> {
        let dir = self.book_cache_dir(book_id).ok()?;
        let mut list = self.load_chapters_meta_raw(book_id)?;
        let mut existing_files = HashSet::new();
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                existing_files.insert(entry.file_name().to_string_lossy().into_owned());
            }
        }
        for ch in &mut list {
            ch.cached = existing_files.contains(&format!("ch_{:05}.json", ch.index));
        }
        Some(list)
    }

    pub fn save_chapters_meta(&self, book_id: &str, chapters: &[ChapterMeta]) -> Result<(), String> {
        let path = self.book_cache_dir(book_id)?.join("chapters.json");
        self.write_json_atomic(&path, &chapters)
    }

    pub fn has_cached_chapter(&self, book_id: &str, chapter_index: usize) -> bool {
        self.chapter_cache_path(book_id, chapter_index)
            .map(|p| p.exists())
            .unwrap_or(false)
    }

    pub fn load_cached_chapter(&self, book_id: &str, chapter_index: usize) -> Option<ChapterContent> {
        let path = self.chapter_cache_path(book_id, chapter_index).ok()?;
        let raw = fs::read_to_string(path).ok()?;
        let mut content: ChapterContent = serde_json::from_str(&raw).ok()?;
        content.from_cache = true;
        Some(content)
    }

    pub fn save_cached_chapter(&self, content: &ChapterContent) -> Result<(), String> {
        let path = self.chapter_cache_path(&content.book_id, content.chapter_index)?;
        self.write_json_atomic(&path, content)
    }

    pub fn save_cached_chapter_fast(&self, content: &ChapterContent) -> Result<(), String> {
        let path = self.chapter_cache_path(&content.book_id, content.chapter_index)?;
        self.write_json_atomic_opts(&path, content, false)
    }

    pub fn clear_book_cache(&self, book_id: &str) -> Result<(), String> {
        let dir = self.book_cache_dir(book_id)?;
        if dir.exists() {
            fs::remove_dir_all(&dir).map_err(|e| format!("Failed to clear cache: {e}"))?;
        }
        Ok(())
    }
}

pub fn demo_book_meta() -> BookMeta {
    BookMeta {
        id: "demo-guide".to_string(),
        title: "Reader v4 极客阅读指南".to_string(),
        author: "Reader IDE".to_string(),
        kind: BookKind::Demo,
        path_or_url: String::new(),
        source_id: None,
        source_name: Some("内置文档".to_string()),
        disguise_filename: "WorkspaceEngine.ts".to_string(),
        total_chapters: 3,
        current_chapter: 0,
        scroll_ratio: 0.0,
        last_read_at: chrono::Local::now().to_rfc3339(),
        bookmarks: vec![],
        legado_server: None,
    }
}

pub fn demo_chapters_meta() -> Vec<ChapterMeta> {
    vec![
        ChapterMeta {
            index: 0,
            title: "第1章 悬浮窗融入 IDE 指南".to_string(),
            url: String::new(),
            cached: true,
            remote_index: None,
        },
        ChapterMeta {
            index: 1,
            title: "第2章 笔趣阁与无广告书源抓取".to_string(),
            url: String::new(),
            cached: true,
            remote_index: None,
        },
        ChapterMeta {
            index: 2,
            title: "第3章 快捷键与隐身操控".to_string(),
            url: String::new(),
            cached: true,
            remote_index: None,
        },
    ]
}

pub fn demo_chapter_content(chapter_index: usize) -> ChapterContent {
    let (title, paragraphs): (&str, Vec<&str>) = match chapter_index {
        0 => (
            "第1章 悬浮窗融入 IDE 指南",
            vec![
                "欢迎使用 Reader 极简悬浮窗版！整个窗口无边框、无外阴影、默认隐藏菜单栏，不遮挡一行文字，可直接自由贴合到 IntelliJ IDEA / VS Code 的编辑器空白区、底部控制台或代码旁边。",
                "聚焦本窗口时按【F11】可切换显示/隐藏顶部常驻菜单栏（用于拖拽移动窗口、切换配色、打开目录与设置）；鼠标移到顶部不再误弹出。按右键同样可打开快捷菜单。",
                "如果背景色与你正在用的 IDE 有一丁点色差，按右键 →「外观 / 快捷键 / 净化设置」可以直接微调背景色 HEX、文字色 HEX、字体、字号、行高与内边距，实现肉眼零边界无缝融入。",
                "按住窗口四条边或四个角可以任意拉伸大小（最小支持缩成单行/双行极窄条）；小窗口下按【W / S】会严格按行精准翻页，自动隐藏半截裁切行，下一页正好落在当前完整显示的最后一行的下一行。",
            ],
        ),
        1 => (
            "第2章 笔趣阁与无广告书源抓取",
            vec![
                "右键 →「笔趣阁搜书 / URL 直连」：支持多书源并发搜书，或者直接粘贴任意小说网站的目录页链接，Rust 后端会自动识别 GBK/UTF-8 编码、提取目录、剥离所有弹窗/水印/推广广告，统一按你当前的悬浮窗样式纯净显示。",
                "右键 →「书源管理」：内置多套笔趣阁与中文小说站模板，支持一键批量测速、一键改域名、兼容导入原版 Reader 的 bs.json，还带实时规则调试器。",
                "翻页时自动缓存已读章节并在后台静默预加载下一章；同时支持本地 TXT（自动防乱码）、EPUB 电子书直接拖入窗口打开，以及局域网 Legado 开源阅读同步。",
            ],
        ),
        _ => (
            "第3章 快捷键与隐身操控",
            vec![
                "【滚轮 / W / S 精准按行翻页】鼠标滚轮上下滚动，或按默认 W 上一页 / S 下一页（仅聚焦本窗口时生效，兼容中文输入法，可在设置中自定义），均严格按完整行翻页、绝不裁切文字，下一页正好接续当前最后一行的下一行。",
                "【直接拖拽移动 & F11 常驻菜单栏】阅读区禁止选中文字，按住窗口内任意正文直接拖动即可移动悬浮窗位置；聚焦本窗口时按 F11 展示顶部常驻菜单栏，再按一次隐藏，不再因鼠标移到顶部误弹出。",
                "【Alt + H 全局老板键】系统级全局生效（任意软件焦点下秒隐/秒显至托盘），也支持【鼠标左右键同时按下】或【Esc】快速隐藏窗口。",
                "【更多快捷操作】← / → 切换上一章 / 下一章；空格键开启/暂停定时自动翻页（跨章自动衔接，可在设置中调整秒/页间隔）；Ctrl + T 窗口置顶；Ctrl + 滚轮调背景透明度，Alt + 滚轮调文字透明度，Ctrl + =/- 缩放字号；全部快捷键均可在「外观与设置 → 快捷键设置」自定义。",
                "若窗口不小心调得太透明或拖丢了，右键点击右下角系统托盘图标 →「重置窗口居中并恢复不透明」即可一键找回。",
            ],
        ),
    };

    let vec_paras: Vec<String> = paragraphs.into_iter().map(|s| s.to_string()).collect();
    let raw_char_count = vec_paras.iter().map(|p| p.chars().count()).sum();
    ChapterContent {
        book_id: "demo-guide".to_string(),
        chapter_index,
        title: title.to_string(),
        paragraphs: vec_paras,
        raw_char_count,
        cleaned_ads_count: 0,
        from_cache: true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_book_id_blocks_traversal() {
        assert!(validate_book_id("demo-guide").is_ok());
        assert!(validate_book_id("local-a1b2c3d4").is_ok());
        assert!(validate_book_id("ol_123").is_ok());
        assert!(validate_book_id("").is_err());
        assert!(validate_book_id("..").is_err());
        assert!(validate_book_id("../secret").is_err());
        assert!(validate_book_id("C:\\Windows").is_err());
        assert!(validate_book_id("a/b").is_err());
    }
}
