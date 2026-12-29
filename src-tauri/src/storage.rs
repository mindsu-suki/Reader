use std::fs;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::crawler::presets::builtin_presets;
use crate::models::{AppSettings, BookKind, BookMeta, BookSource, ChapterContent, ChapterMeta};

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

pub fn stable_id(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(16);
    for b in &digest[..8] {
        use std::fmt::Write;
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

#[derive(Debug, Clone)]
pub struct Storage {
    root: PathBuf,
}

impl Storage {
    pub fn new(app_data_dir: Option<PathBuf>) -> Self {
        // Prefer portable directory next to executable if writable, else AppData
        let portable = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.join("reader_data")));

        let root = if let Some(dir) = portable {
            if Self::is_writable_dir(&dir) {
                dir
            } else {
                app_data_dir.unwrap_or_else(|| PathBuf::from("./reader_data"))
            }
        } else {
            app_data_dir.unwrap_or_else(|| PathBuf::from("./reader_data"))
        };

        let _ = fs::create_dir_all(root.join("cache"));
        Self { root }
    }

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

    fn book_cache_dir(&self, book_id: &str) -> PathBuf {
        self.root.join("cache").join(book_id)
    }

    fn write_json_atomic<T: serde::Serialize>(&self, path: &Path, value: &T) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed to create dir: {e}"))?;
        }
        let data = serde_json::to_string_pretty(value)
            .map_err(|e| format!("Failed to serialize json: {e}"))?;
        let tmp = path.with_extension("json.tmp");
        fs::write(&tmp, data).map_err(|e| format!("Failed to write temp file: {e}"))?;
        fs::rename(&tmp, path).or_else(|_| {
            let _ = fs::remove_file(path);
            fs::rename(&tmp, path)
        }).map_err(|e| format!("Failed to replace target file: {e}"))?;
        Ok(())
    }

    pub fn load_settings(&self) -> AppSettings {
        fs::read_to_string(self.settings_path())
            .ok()
            .and_then(|s| serde_json::from_str::<AppSettings>(&s).ok())
            .unwrap_or_default()
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        self.write_json_atomic(&self.settings_path(), settings)
    }

    pub fn load_books(&self) -> Vec<BookMeta> {
        let mut books: Vec<BookMeta> = fs::read_to_string(self.books_path())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();

        if books.is_empty() {
            books.push(demo_book_meta());
            let _ = self.save_books(&books);
        }
        books
    }

    pub fn save_books(&self, books: &[BookMeta]) -> Result<(), String> {
        self.write_json_atomic(&self.books_path(), &books)
    }

    pub fn load_sources(&self) -> Vec<BookSource> {
        let existing: Option<Vec<BookSource>> = fs::read_to_string(self.sources_path())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok());

        match existing {
            Some(list) if !list.is_empty() => list,
            _ => {
                let presets = builtin_presets();
                let _ = self.save_sources(&presets);
                presets
            }
        }
    }

    pub fn save_sources(&self, sources: &[BookSource]) -> Result<(), String> {
        self.write_json_atomic(&self.sources_path(), &sources)
    }

    pub fn load_chapters_meta(&self, book_id: &str) -> Option<Vec<ChapterMeta>> {
        let path = self.book_cache_dir(book_id).join("chapters.json");
        let raw = fs::read_to_string(path).ok()?;
        let mut list: Vec<ChapterMeta> = serde_json::from_str(&raw).ok()?;
        for ch in &mut list {
            ch.cached = self.chapter_cache_path(book_id, ch.index).exists();
        }
        Some(list)
    }

    pub fn save_chapters_meta(&self, book_id: &str, chapters: &[ChapterMeta]) -> Result<(), String> {
        let path = self.book_cache_dir(book_id).join("chapters.json");
        self.write_json_atomic(&path, &chapters)
    }

    fn chapter_cache_path(&self, book_id: &str, chapter_index: usize) -> PathBuf {
        self.book_cache_dir(book_id)
            .join(format!("ch_{chapter_index:05}.json"))
    }

    pub fn load_cached_chapter(&self, book_id: &str, chapter_index: usize) -> Option<ChapterContent> {
        let path = self.chapter_cache_path(book_id, chapter_index);
        let raw = fs::read_to_string(path).ok()?;
        let mut content: ChapterContent = serde_json::from_str(&raw).ok()?;
        content.from_cache = true;
        Some(content)
    }

    pub fn save_cached_chapter(&self, content: &ChapterContent) -> Result<(), String> {
        let path = self.chapter_cache_path(&content.book_id, content.chapter_index);
        self.write_json_atomic(&path, content)
    }

    pub fn clear_book_cache(&self, book_id: &str) -> Result<(), String> {
        let dir = self.book_cache_dir(book_id);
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
        },
        ChapterMeta {
            index: 1,
            title: "第2章 笔趣阁与无广告书源抓取".to_string(),
            url: String::new(),
            cached: true,
        },
        ChapterMeta {
            index: 2,
            title: "第3章 快捷键与隐身操控".to_string(),
            url: String::new(),
            cached: true,
        },
    ]
}

pub fn demo_chapter_content(chapter_index: usize) -> ChapterContent {
    let (title, paragraphs): (&str, Vec<&str>) = match chapter_index {
        0 => (
            "第1章 悬浮窗融入 IDE 指南",
            vec![
                "欢迎使用 Reader 极简悬浮窗版！整个窗口无边框、无外阴影、无任何多余工具栏，默认即可自由拖拽贴合到 IntelliJ IDEA / VS Code 的编辑器空白区、底部控制台或代码旁边。",
                "右键点击窗口任意位置（或将鼠标移到窗口最顶部边缘），即可一键切换 10 套精准对齐真实 IDE 的配色、字体与字号预设：IntelliJ IDEA New UI Dark（正文/注释灰）、IDEA Darcula、IDEA Light、VS Code Dark Modern / Dark+ / 注释绿 / One Dark Pro / Light+，以及背景 0% 的纯透明文字浮层。",
                "如果背景色与你正在用的 IDE 有一丁点色差，按右键 →「外观与主题设置」可以直接微调背景色 HEX、文字色 HEX、字体、字号、行高与内边距，实现肉眼零边界无缝融入。",
                "按住窗口四条边或四个角可以任意拉伸大小（最小支持缩成单行/双行极窄条），按住顶部热区即可随意拖动位置。",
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
                "【全局无缝滚屏】无需手动点下一章！直接向下滚动鼠标滚轮，接近章尾时自动后台衔接下一章；在章首继续向上滚动，自动无跳动衔接上一章；按【空格键】可跨章节无限平滑自动滚屏。",
                "【Ctrl + 滚轮】实时调节背景透明度（支持 0% 背景全透明、文字保持不透明！）；【Alt + 滚轮】独立调节文字透明度；【Ctrl + = / -】缩放字号。",
                "【Alt + H】系统级全局老板键，随时一键秒隐/秒显至托盘；也可以【鼠标左右键同时按下】或按【Esc】快速隐藏窗口。",
                "【Ctrl + T】切换窗口置顶；【右键菜单】随时切换 IDEA / VS Code 配色预设、打开目录、笔趣阁搜书或外观微调。",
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
