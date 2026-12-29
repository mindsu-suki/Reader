use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum BookKind {
    Demo,
    Txt,
    Epub,
    Online,
    SmartUrl,
    Legado,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    pub id: String,
    pub chapter_index: usize,
    pub chapter_title: String,
    pub scroll_ratio: f64,
    pub snippet: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterMeta {
    pub index: usize,
    pub title: String,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub cached: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterContent {
    pub book_id: String,
    pub chapter_index: usize,
    pub title: String,
    pub paragraphs: Vec<String>,
    pub raw_char_count: usize,
    pub cleaned_ads_count: usize,
    pub from_cache: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookMeta {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub author: String,
    pub kind: BookKind,
    /// Local path for Txt/Epub, book URL for Online/SmartUrl/Legado
    #[serde(default)]
    pub path_or_url: String,
    /// BookSource ID for Online books
    #[serde(default)]
    pub source_id: Option<String>,
    #[serde(default)]
    pub source_name: Option<String>,
    /// Fake code filename used in IDE disguise mode (e.g. "SessionManager.java")
    #[serde(default)]
    pub disguise_filename: String,
    pub total_chapters: usize,
    pub current_chapter: usize,
    pub scroll_ratio: f64,
    #[serde(default)]
    pub last_read_at: String,
    #[serde(default)]
    pub bookmarks: Vec<Bookmark>,
    /// Legado server base url when kind == Legado
    #[serde(default)]
    pub legado_server: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanRule {
    pub id: String,
    pub name: String,
    pub pattern: String,
    pub is_regex: bool,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookSource {
    pub id: String,
    pub name: String,
    pub host: String,
    #[serde(default)]
    pub group: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// Search URL template containing `%s`
    pub search_url: String,
    /// "GET" or "POST"
    #[serde(default = "default_get")]
    pub search_method: String,
    /// POST body template containing `%s`
    #[serde(default)]
    pub search_params: String,
    /// "auto", "utf-8", "gbk"
    #[serde(default = "default_charset")]
    pub charset: String,

    // Search result selectors (CSS or XPath)
    #[serde(default)]
    pub book_name_rule: String,
    #[serde(default)]
    pub book_url_rule: String,
    #[serde(default)]
    pub book_author_rule: String,

    // Optional intermediate chapter page link from detail page
    #[serde(default)]
    pub chapter_page_rule: String,

    // Chapter list selectors
    #[serde(default)]
    pub chapter_title_rule: String,
    #[serde(default)]
    pub chapter_url_rule: String,
    #[serde(default)]
    pub chapter_next_url_rule: String,

    // Chapter content selectors
    #[serde(default)]
    pub content_rule: String,
    #[serde(default)]
    pub content_next_url_rule: String,
    #[serde(default)]
    pub content_next_keyword: String,

    // Extra per-source ad filter
    #[serde(default)]
    pub content_filter_regex: String,
}

fn default_true() -> bool {
    true
}
fn default_get() -> String {
    "GET".to_string()
}
fn default_charset() -> String {
    "auto".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResultItem {
    pub source_id: String,
    pub source_name: String,
    pub title: String,
    pub author: String,
    pub book_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceHealthResult {
    pub source_id: String,
    pub source_name: String,
    pub host: String,
    pub ok: bool,
    pub status_code: u16,
    pub latency_ms: u64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleTestPreview {
    pub ok: bool,
    pub title: String,
    pub items_count: usize,
    pub sample_items: Vec<String>,
    pub sample_text: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub theme_id: String,
    /// "clean" | "line-comment" | "block-doc" | "code-wrap" | "log-stream"
    pub disguise_mode: String,
    pub disguise_filenames: bool,
    pub show_line_numbers: bool,
    pub line_number_offset: usize,
    pub show_sidebar: bool,
    pub show_status_bar: bool,
    pub show_breadcrumbs: bool,
    pub font_family: String,
    pub font_size: f32,
    pub line_height: f32,
    pub letter_spacing: f32,
    pub paragraph_gap: f32,
    pub content_max_width: u32,
    pub text_indent: bool,
    pub opacity: f32,
    pub always_on_top: bool,
    pub boss_hotkey: String,
    pub hide_on_mouse_leave: bool,
    pub panic_on_mouse_leave: bool,
    pub auto_scroll_speed: u32,
    pub enable_builtin_ad_clean: bool,
    pub custom_clean_rules: Vec<CleanRule>,
    pub chapter_regex: String,
    pub proxy_url: String,
    pub legado_server_url: String,
    pub open_book_ids: Vec<String>,
    pub active_book_id: Option<String>,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme_id: "vscode-dark".to_string(),
            disguise_mode: "block-doc".to_string(),
            disguise_filenames: true,
            show_line_numbers: true,
            line_number_offset: 108,
            show_sidebar: true,
            show_status_bar: true,
            show_breadcrumbs: true,
            font_family: "'JetBrains Mono', 'Cascadia Code', 'Consolas', 'Microsoft YaHei UI', monospace".to_string(),
            font_size: 14.0,
            line_height: 1.78,
            letter_spacing: 0.2,
            paragraph_gap: 10.0,
            content_max_width: 820,
            text_indent: false,
            opacity: 1.0,
            always_on_top: false,
            boss_hotkey: "Alt+H".to_string(),
            hide_on_mouse_leave: false,
            panic_on_mouse_leave: false,
            auto_scroll_speed: 35,
            enable_builtin_ad_clean: true,
            custom_clean_rules: vec![],
            chapter_regex: String::new(),
            proxy_url: String::new(),
            legado_server_url: "http://192.168.1.100:1122".to_string(),
            open_book_ids: vec!["demo-guide".to_string()],
            active_book_id: Some("demo-guide".to_string()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppBootstrap {
    pub settings: AppSettings,
    pub books: Vec<BookMeta>,
    pub sources: Vec<BookSource>,
    pub data_dir: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextSearchHit {
    pub chapter_index: usize,
    pub chapter_title: String,
    pub snippet: String,
}

/// Legacy binbyu/Reader misc/bs.json schema for direct 1-click import
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyBookSource {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub query_url: String,
    #[serde(default)]
    pub query_method: i32,
    #[serde(default)]
    pub query_params: String,
    #[serde(default)]
    pub query_charset: i32,
    #[serde(default)]
    pub book_name_xpath: String,
    #[serde(default)]
    pub book_mainpage_xpath: String,
    #[serde(default)]
    pub book_author_xpath: String,
    #[serde(default)]
    pub enable_chapter_page: bool,
    #[serde(default)]
    pub chapter_page_xpath: String,
    #[serde(default)]
    pub chapter_title_xpath: String,
    #[serde(default)]
    pub chapter_url_xpath: String,
    #[serde(default)]
    pub enable_chapter_next: bool,
    #[serde(default)]
    pub chapter_next_url_xpath: String,
    #[serde(default)]
    pub content_xpath: String,
    #[serde(default)]
    pub enable_content_next: bool,
    #[serde(default)]
    pub content_next_url_xpath: String,
    #[serde(default)]
    pub content_next_keyword: String,
    #[serde(default)]
    pub content_filter_type: i32,
    #[serde(default)]
    pub content_filter_keyword: String,
}
