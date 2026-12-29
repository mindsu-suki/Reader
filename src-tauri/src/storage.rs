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
            title: "第1章 完美融入你的 IDE".to_string(),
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
            title: "第3章 快捷键与摸鱼防御体系".to_string(),
            url: String::new(),
            cached: true,
        },
    ]
}

pub fn demo_chapter_content(chapter_index: usize) -> ChapterContent {
    let (title, paragraphs): (&str, Vec<&str>) = match chapter_index {
        0 => (
            "第1章 完美融入你的 IDE",
            vec![
                "欢迎来到 Reader v4（Rust + Tauri v2 全新重构版）。你现在看到的每一处配色、字体、行号槽、顶部标签栏和底部状态栏，都按照主流 IDE 的视觉规范逐像素还原。",
                "点击顶部主题切换器或按下 Ctrl+Shift+P 打开命令面板，即可在 8 套高还原度主题之间瞬切：VS Code Dark+、VS Code Light+、One Dark Pro、IntelliJ IDEA New UI Dark、IDEA Darcula、IDEA Light、Tokyo Night 以及 Terminal Ghost。",
                "切换 VS Code 主题时，窗口会自动呈现经典的左侧 Activity Bar、标签栏和面包屑导航；切换 IntelliJ IDEA 主题时，顶部会切换为 IDEA New UI 风格工具栏（包含分支名与 Run/Debug 伪装图标）以及左右 Tool Window 窄条。",
                "更进一步，你可以在右侧状态栏或设置中切换 5 种内容伪装渲染风格：纯净阅读、// 单行注释、/** JSDoc 注释块 */、Code Wrap 语法包裹，以及 [INFO] 实时运行日志流。",
                "开启“书名代码化”后，你导入的小说在标签栏和文件树里会自动显示为 SessionManager.java、StreamTokenizer.rs 等逼真源码文件名，鼠标悬停才会浮现真实书名。",
            ],
        ),
        1 => (
            "第2章 笔趣阁与无广告书源抓取",
            vec![
                "Reader v4 内置纯 Rust 高性能网络抓取与净化引擎，专门把笔趣阁等在线小说站点的章节正文抽离出来，剥离所有弹窗、推广水印、防盗乱码与分页碎片，全部统一按照你配置的 IDE 主题样式无广告渲染。",
                "引擎支持两种阅读在线小说的方式：第一，在“在线搜书”面板中直接通过书源搜索书名并一键加入书架，支持批量测试各书源连通性与耗时；第二，如果某个站点更换了域名，你无需手写规则，直接把任意小说的目录页链接粘贴进“直连 URL 智能嗅探”，Rust 后端会自动识别 GBK/UTF-8 编码、聚类提取完整目录并智能抽取正文。",
                "书源引擎同时支持简洁的 CSS 选择器以及原版 binbyu/Reader 的 XPath 语法，你可以在“书源管理”中一键导入原版 misc/bs.json 书源，也可以随时新增、编辑或在线测试规则提取效果。",
                "阅读时，引擎会自动将读过的章节缓存到本地，并在后台静默预加载下一章，翻页几乎零等待。同时保留了本地 TXT（自动防乱码）、EPUB 电子书导入与局域网 Legado 开源阅读同步。",
            ],
        ),
        _ => (
            "第3章 快捷键与摸鱼防御体系",
            vec![
                "【全局老板键】默认 Alt + H：无论当前焦点在哪个软件，一键瞬间隐藏整个窗口至系统托盘，再按一次原位恢复（可在设置中自定义热键）。",
                "【紧急伪代码屏】按下 Ctrl + Shift + X（或点击状态栏盾牌图标）：瞬间把阅读区替换为一段逼真的分布式缓存引擎源码，连正在翻页的手势都看不出破绽，适合有人直接走到工位背后时使用。",
                "【无边框极简隐身】按下 F12：隐藏全部侧边栏、标题栏和状态栏，仅保留半透明极简文本浮层，按住顶部隐形条可拖拽叠放到真实 IDE 的终端面板或空白区域，搭配 Ctrl + 滚轮调节窗口透明度与 Ctrl + T 置顶。",
                "【阅读操作】← / → 切换上一章 / 下一章，PageUp / PageDown 或 Space 翻页，Ctrl + F 全书关键词检索，Ctrl + M 添加书签，Ctrl + Shift + P 打开仿 IDE 命令面板快速执行任何指令。",
                "免责声明：本软件为开源免费技术学习工具，本身不提供也不存储任何版权内容，所有网络规则均由用户自行配置与导入。",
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
