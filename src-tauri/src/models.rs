use std::collections::BTreeMap;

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
    /// Original remote chapter index (e.g. Legado 1-based / non-contiguous index).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_index: Option<usize>,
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
    #[serde(default)]
    pub chapter_next_keyword_rule: String,
    #[serde(default)]
    pub chapter_next_keyword: String,

    // Chapter content selectors
    #[serde(default)]
    pub content_rule: String,
    #[serde(default)]
    pub content_next_url_rule: String,
    #[serde(default)]
    pub content_next_keyword_rule: String,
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
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub theme_id: String,
    /// Exact editor colors & separate background/text opacities to blend seamlessly into IDEA / VS Code
    pub bg_color: String,
    pub text_color: String,
    pub title_color: String,
    pub bg_opacity: f32,
    pub text_opacity: f32,
    pub font_family: String,
    pub font_size: f32,
    pub line_height: f32,
    pub letter_spacing: f32,
    pub paragraph_gap: f32,
    pub padding_x: u32,
    pub padding_y: u32,
    #[serde(default)]
    pub padding_left: Option<u32>,
    #[serde(default)]
    pub padding_right: Option<u32>,
    pub text_indent: bool,
    pub show_border: bool,
    pub show_chapter_title: bool,
    pub show_progress_hint: bool,
    /// Optional lightweight line prefix: "none" | "slash" (// ) | "star" (* ) | "hash" (# )
    pub prefix_style: String,
    pub always_on_top: bool,
    pub skip_taskbar: bool,
    pub click_to_page: bool,
    pub enable_mouse_lr_hide: bool,
    pub hide_on_mouse_leave: bool,
    pub boss_hotkey: String,
    pub page_up_hotkey: String,
    pub page_down_hotkey: String,
    pub toggle_toolbar_hotkey: String,
    pub prev_chapter_hotkey: String,
    pub next_chapter_hotkey: String,
    pub auto_scroll_hotkey: String,
    pub toggle_top_hotkey: String,
    pub auto_scroll_speed: u32,
    pub auto_page_interval: f32,
    pub auto_page_mode: String,
    pub auto_page_chars_per_min: u32,
    pub auto_page_sec_per_line: f32,
    pub auto_page_min_interval: f32,
    pub auto_page_max_interval: f32,
    pub auto_page_extra_pause: f32,
    pub auto_page_show_countdown: bool,
    pub mobile_theme_id: String,
    pub mobile_page_turn_mode: String,
    pub mobile_font_size: f32,
    pub mobile_line_height: f32,
    pub mobile_paragraph_gap: f32,
    pub mobile_padding_x: u32,
    #[serde(default)]
    pub mobile_padding_left: Option<u32>,
    #[serde(default)]
    pub mobile_padding_right: Option<u32>,
    pub mobile_font_family: String,
    pub mobile_font_weight: u16,
    pub mobile_brightness: f32,
    pub mobile_keep_screen_on: bool,
    pub mobile_skip_first_indent: bool,
    pub mobile_burn_in_enabled: bool,
    pub mobile_burn_in_preset: String,
    pub mobile_burn_in_pixel_shift: bool,
    pub mobile_burn_in_shift_interval_sec: u32,
    pub mobile_burn_in_shift_amplitude_px: u32,
    pub mobile_burn_in_hide_status_bar: bool,
    pub mobile_burn_in_dim_chrome: bool,
    pub mobile_burn_in_immersive: bool,
    pub mobile_burn_in_idle_dim_enabled: bool,
    pub mobile_burn_in_idle_minutes: u32,
    pub mobile_burn_in_idle_dim_opacity: f32,
    pub mobile_burn_in_oled_soft_contrast: bool,
    pub enable_builtin_ad_clean: bool,
    pub custom_clean_rules: Vec<CleanRule>,
    pub chapter_regex: String,
    pub proxy_url: String,
    pub legado_server_url: String,
    pub active_book_id: Option<String>,
    pub ai_base_url: String,
    pub ai_api_key: String,
    pub ai_model: String,
    pub ai_memory_model: String,
    pub ai_auto_memory_enabled: bool,
    pub ai_auto_memory_batch_size: u32,
    pub ai_daily_call_limit: u32,
    pub ai_max_context_chars: u32,
    pub ai_temperature: f32,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme_id: "idea-new-dark".to_string(),
            bg_color: "#1E1F22".to_string(),
            text_color: "#BCBEC4".to_string(),
            title_color: "#7A7E85".to_string(),
            bg_opacity: 1.0,
            text_opacity: 0.95,
            font_family: "'JetBrains Mono', 'Consolas', 'Microsoft YaHei UI', monospace".to_string(),
            font_size: 13.0,
            line_height: 1.65,
            letter_spacing: 0.0,
            paragraph_gap: 6.0,
            padding_x: 14,
            padding_y: 10,
            padding_left: None,
            padding_right: None,
            text_indent: false,
            show_border: false,
            show_chapter_title: true,
            show_progress_hint: false,
            prefix_style: "none".to_string(),
            always_on_top: true,
            skip_taskbar: false,
            click_to_page: false,
            enable_mouse_lr_hide: true,
            hide_on_mouse_leave: false,
            boss_hotkey: "Alt+H".to_string(),
            page_up_hotkey: "W".to_string(),
            page_down_hotkey: "S".to_string(),
            toggle_toolbar_hotkey: "F11".to_string(),
            prev_chapter_hotkey: "ArrowLeft".to_string(),
            next_chapter_hotkey: "ArrowRight".to_string(),
            auto_scroll_hotkey: "Space".to_string(),
            toggle_top_hotkey: "Ctrl+T".to_string(),
            auto_scroll_speed: 32,
            auto_page_interval: 4.0,
            auto_page_mode: "fixed".to_string(),
            auto_page_chars_per_min: 450,
            auto_page_sec_per_line: 1.2,
            auto_page_min_interval: 1.5,
            auto_page_max_interval: 45.0,
            auto_page_extra_pause: 0.5,
            auto_page_show_countdown: true,
            mobile_theme_id: "paper-warm".to_string(),
            mobile_page_turn_mode: "slide".to_string(),
            mobile_font_size: 19.0,
            mobile_line_height: 1.85,
            mobile_paragraph_gap: 14.0,
            mobile_padding_x: 20,
            mobile_padding_left: None,
            mobile_padding_right: None,
            mobile_font_family: "serif".to_string(),
            mobile_font_weight: 400,
            mobile_brightness: 1.0,
            mobile_keep_screen_on: true,
            mobile_skip_first_indent: false,
            mobile_burn_in_enabled: true,
            mobile_burn_in_preset: "balanced".to_string(),
            mobile_burn_in_pixel_shift: true,
            mobile_burn_in_shift_interval_sec: 60,
            mobile_burn_in_shift_amplitude_px: 4,
            mobile_burn_in_hide_status_bar: false,
            mobile_burn_in_dim_chrome: true,
            mobile_burn_in_immersive: true,
            mobile_burn_in_idle_dim_enabled: true,
            mobile_burn_in_idle_minutes: 3,
            mobile_burn_in_idle_dim_opacity: 0.72,
            mobile_burn_in_oled_soft_contrast: false,
            enable_builtin_ad_clean: true,
            custom_clean_rules: vec![],
            chapter_regex: String::new(),
            proxy_url: String::new(),
            legado_server_url: "http://192.168.1.100:1122".to_string(),
            active_book_id: Some("demo-guide".to_string()),
            ai_base_url: String::new(),
            ai_api_key: String::new(),
            ai_model: String::new(),
            ai_memory_model: String::new(),
            ai_auto_memory_enabled: true,
            ai_auto_memory_batch_size: 1,
            ai_daily_call_limit: 100,
            ai_max_context_chars: 12000,
            ai_temperature: 0.5,
        }
    }
}

impl AppSettings {
    pub fn sanitize(&mut self) {
        let d = Self::default();
        let sanitize_f32 = |v: f32, fallback: f32, min: f32, max: f32| {
            if v.is_finite() {
                v.clamp(min, max)
            } else {
                fallback.clamp(min, max)
            }
        };

        self.bg_opacity = sanitize_f32(self.bg_opacity, d.bg_opacity, 0.0, 1.0);
        self.text_opacity = sanitize_f32(self.text_opacity, d.text_opacity, 0.15, 1.0);
        self.font_size = sanitize_f32(self.font_size, d.font_size, 10.0, 28.0);
        self.line_height = sanitize_f32(self.line_height, d.line_height, 1.1, 3.0);
        self.letter_spacing = sanitize_f32(self.letter_spacing, d.letter_spacing, -1.0, 6.0);
        self.paragraph_gap = sanitize_f32(self.paragraph_gap, d.paragraph_gap, 0.0, 40.0);
        self.padding_x = self.padding_x.clamp(0, 64);
        self.padding_y = self.padding_y.clamp(0, 64);
        self.padding_left = self.padding_left.map(|v| v.clamp(0, 64));
        self.padding_right = self.padding_right.map(|v| v.clamp(0, 64));
        self.auto_scroll_speed = self.auto_scroll_speed.clamp(1, 200);
        self.auto_page_interval =
            sanitize_f32(self.auto_page_interval, d.auto_page_interval, 0.5, 120.0);
        self.auto_page_chars_per_min = self.auto_page_chars_per_min.clamp(60, 3000);
        self.auto_page_sec_per_line =
            sanitize_f32(self.auto_page_sec_per_line, d.auto_page_sec_per_line, 0.2, 10.0);
        self.auto_page_min_interval =
            sanitize_f32(self.auto_page_min_interval, d.auto_page_min_interval, 0.5, 120.0);
        self.auto_page_max_interval = sanitize_f32(
            self.auto_page_max_interval,
            d.auto_page_max_interval,
            self.auto_page_min_interval,
            300.0,
        );
        self.auto_page_extra_pause =
            sanitize_f32(self.auto_page_extra_pause, d.auto_page_extra_pause, 0.0, 30.0);
        self.mobile_font_size =
            sanitize_f32(self.mobile_font_size, d.mobile_font_size, 12.0, 36.0);
        self.mobile_line_height =
            sanitize_f32(self.mobile_line_height, d.mobile_line_height, 1.2, 3.0);
        self.mobile_paragraph_gap =
            sanitize_f32(self.mobile_paragraph_gap, d.mobile_paragraph_gap, 0.0, 40.0);
        self.mobile_padding_x = self.mobile_padding_x.clamp(0, 48);
        self.mobile_padding_left = self.mobile_padding_left.map(|v| v.clamp(0, 48));
        self.mobile_padding_right = self.mobile_padding_right.map(|v| v.clamp(0, 48));
        self.mobile_font_family = self.mobile_font_family.trim().to_string();
        let valid_mobile_font = matches!(
            self.mobile_font_family.as_str(),
            "serif" | "system" | "heiti" | "kaiti" | "mono"
        ) || self
            .mobile_font_family
            .strip_prefix("custom:")
            .is_some_and(|id| {
                !id.is_empty()
                    && id.len() <= 64
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            });
        if !valid_mobile_font {
            self.mobile_font_family = d.mobile_font_family;
        }
        if !matches!(self.mobile_font_weight, 300 | 400 | 500) {
            self.mobile_font_weight = d.mobile_font_weight;
        }
        self.mobile_brightness =
            sanitize_f32(self.mobile_brightness, d.mobile_brightness, 0.2, 1.0);
        if !matches!(
            self.mobile_burn_in_preset.as_str(),
            "gentle" | "balanced" | "strong" | "custom"
        ) {
            self.mobile_burn_in_preset = d.mobile_burn_in_preset;
        }
        self.mobile_burn_in_shift_interval_sec =
            self.mobile_burn_in_shift_interval_sec.clamp(15, 300);
        self.mobile_burn_in_shift_amplitude_px =
            self.mobile_burn_in_shift_amplitude_px.clamp(1, 8);
        self.mobile_burn_in_idle_minutes = self.mobile_burn_in_idle_minutes.clamp(1, 30);
        self.mobile_burn_in_idle_dim_opacity = sanitize_f32(
            self.mobile_burn_in_idle_dim_opacity,
            d.mobile_burn_in_idle_dim_opacity,
            0.30,
            0.92,
        );

        if !matches!(self.auto_page_mode.as_str(), "fixed" | "chars" | "lines") {
            self.auto_page_mode = d.auto_page_mode;
        }
        if !matches!(
            self.mobile_page_turn_mode.as_str(),
            "slide" | "cover" | "scroll" | "none"
        ) {
            self.mobile_page_turn_mode = d.mobile_page_turn_mode;
        }
        if !matches!(self.prefix_style.as_str(), "none" | "slash" | "star" | "hash") {
            self.prefix_style = d.prefix_style;
        }
        if !matches!(self.ai_auto_memory_batch_size, 1 | 3 | 5) {
            self.ai_auto_memory_batch_size = d.ai_auto_memory_batch_size;
        }
        self.ai_daily_call_limit = self.ai_daily_call_limit.min(10000);
        self.ai_max_context_chars = self.ai_max_context_chars.clamp(2000, 50000);
        self.ai_temperature = sanitize_f32(self.ai_temperature, d.ai_temperature, 0.0, 1.5);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AiUsageStats {
    pub date: String,
    pub today_calls: u32,
    pub today_prompt_tokens: u64,
    pub today_completion_tokens: u64,
    pub total_calls: u64,
    pub total_prompt_tokens: u64,
    pub total_completion_tokens: u64,
}

impl Default for AiUsageStats {
    fn default() -> Self {
        Self {
            date: chrono::Local::now().format("%Y-%m-%d").to_string(),
            today_calls: 0,
            today_prompt_tokens: 0,
            today_completion_tokens: 0,
            total_calls: 0,
            total_prompt_tokens: 0,
            total_completion_tokens: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelInfo {
    pub id: String,
    pub display_name: String,
    pub owned_by: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub model: String,
    pub reply: String,
    pub usage: AiUsageStats,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RagCitation {
    pub chapter_index: usize,
    pub chapter_title: String,
    pub snippet: String,
    pub score: f32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ChapterMemoryEntry {
    pub chapter_index: usize,
    pub chapter_title: String,
    pub summary: String,
    pub key_events: Vec<String>,
    pub characters_mentioned: Vec<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MemoryCharacter {
    pub name: String,
    pub aliases: Vec<String>,
    pub role: String,
    pub status: String,
    pub first_chapter: usize,
    pub last_chapter: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MemoryFaction {
    pub name: String,
    pub description: String,
    pub last_chapter: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MemoryClue {
    pub title: String,
    pub detail: String,
    pub status: String,
    pub first_chapter: usize,
    pub last_chapter: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BookAiMemory {
    pub book_id: String,
    pub updated_at: String,
    pub chapters: BTreeMap<usize, ChapterMemoryEntry>,
    pub characters: Vec<MemoryCharacter>,
    pub factions: Vec<MemoryFaction>,
    pub clues: Vec<MemoryClue>,
}

impl BookAiMemory {
    pub fn empty(book_id: &str) -> Self {
        Self {
            book_id: book_id.to_string(),
            updated_at: String::new(),
            chapters: BTreeMap::new(),
            characters: Vec::new(),
            factions: Vec::new(),
            clues: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BookMemoryIndex {
    pub book_id: String,
    pub memorized_chapters: Vec<usize>,
    pub total_memorized: usize,
    pub characters_count: usize,
    pub clues_count: usize,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiMemorySyncResult {
    pub synced_chapters: Vec<usize>,
    #[serde(default)]
    pub skipped_uncached_chapters: Vec<usize>,
    pub index: BookMemoryIndex,
    pub memory: BookAiMemory,
    pub usage: AiUsageStats,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatTurn {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiAskResponse {
    pub answer: String,
    pub citations: Vec<RagCitation>,
    pub used_memory_chapters: usize,
    pub usage: AiUsageStats,
    #[serde(default)]
    pub mode: String,
    #[serde(default)]
    pub tool_trace: Vec<AgentToolTrace>,
    #[serde(default)]
    pub rounds: usize,
    #[serde(default)]
    pub applied_change_ids: Vec<String>,
    #[serde(default)]
    pub conflict_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChapterSummaryResult {
    pub chapter_index: usize,
    pub chapter_title: String,
    pub summary: String,
    pub key_events: Vec<String>,
    pub from_cache: bool,
    pub usage: AiUsageStats,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTextResult {
    pub content: String,
    pub from_cache: bool,
    pub usage: AiUsageStats,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AiRecapResult {
    pub content: String,
    pub from_cache: bool,
    pub usage: AiUsageStats,
    pub covered_chapters: Vec<usize>,
    pub requested_count: usize,
    pub from_full_text: bool,
    pub missing_chapters: Vec<usize>,
    pub recap_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiRefineResult {
    pub chapter: ChapterContent,
    pub usage: AiUsageStats,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiGeneratedSourceRules {
    pub book_name_rule: String,
    pub book_url_rule: String,
    pub book_author_rule: String,
    pub chapter_title_rule: String,
    pub chapter_url_rule: String,
    pub content_rule: String,
    pub explanation: String,
    pub usage: AiUsageStats,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AiBookRecommendation {
    pub title: String,
    pub author: String,
    pub reason: String,
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiRecommendResult {
    pub recommendations: Vec<AiBookRecommendation>,
    pub usage: AiUsageStats,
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
pub struct CustomFontMeta {
    pub id: String,
    pub name: String,
    pub filename: String,
    pub size_bytes: u64,
    pub added_at: String,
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
    pub chapter_next_keyword_xpath: String,
    #[serde(default)]
    pub chapter_next_keyword: String,
    #[serde(default)]
    pub content_xpath: String,
    #[serde(default)]
    pub enable_content_next: bool,
    #[serde(default)]
    pub content_next_url_xpath: String,
    #[serde(default)]
    pub content_next_keyword_xpath: String,
    #[serde(default)]
    pub content_next_keyword: String,
    #[serde(default)]
    pub content_filter_type: i32,
    #[serde(default)]
    pub content_filter_keyword: String,
}

#[cfg(test)]
mod tests {
    use super::AppSettings;

    #[test]
    fn burn_in_settings_defaults_and_backward_compat() {
        let mut parsed: AppSettings = serde_json::from_str(r#"{"mobileThemeId":"night-oled"}"#)
            .expect("legacy JSON without burn-in fields should deserialize");
        parsed.sanitize();
        assert_eq!(parsed.mobile_theme_id, "night-oled");
        assert!(parsed.mobile_burn_in_enabled);
        assert_eq!(parsed.mobile_burn_in_preset, "balanced");
        assert!(parsed.mobile_burn_in_pixel_shift);
        assert_eq!(parsed.mobile_burn_in_shift_interval_sec, 60);
        assert_eq!(parsed.mobile_burn_in_shift_amplitude_px, 4);
        assert!(!parsed.mobile_burn_in_hide_status_bar);
        assert!(parsed.mobile_burn_in_dim_chrome);
        assert!(parsed.mobile_burn_in_immersive);
        assert!(parsed.mobile_burn_in_idle_dim_enabled);
        assert_eq!(parsed.mobile_burn_in_idle_minutes, 3);
        assert!((parsed.mobile_burn_in_idle_dim_opacity - 0.72).abs() < 1e-6);
        assert!(!parsed.mobile_burn_in_oled_soft_contrast);
    }

    #[test]
    fn burn_in_settings_sanitize_clamps_and_whitelists() {
        let mut s = AppSettings {
            mobile_burn_in_preset: "invalid".to_string(),
            mobile_burn_in_shift_interval_sec: 1,
            mobile_burn_in_shift_amplitude_px: 99,
            mobile_burn_in_idle_minutes: 0,
            mobile_burn_in_idle_dim_opacity: f32::NAN,
            ..AppSettings::default()
        };
        s.sanitize();
        assert_eq!(s.mobile_burn_in_preset, "balanced");
        assert_eq!(s.mobile_burn_in_shift_interval_sec, 15);
        assert_eq!(s.mobile_burn_in_shift_amplitude_px, 8);
        assert_eq!(s.mobile_burn_in_idle_minutes, 1);
        assert!((s.mobile_burn_in_idle_dim_opacity - 0.72).abs() < 1e-6);

        s.mobile_burn_in_shift_interval_sec = 999;
        s.mobile_burn_in_shift_amplitude_px = 0;
        s.mobile_burn_in_idle_minutes = 120;
        s.mobile_burn_in_idle_dim_opacity = 0.99;
        s.sanitize();
        assert_eq!(s.mobile_burn_in_shift_interval_sec, 300);
        assert_eq!(s.mobile_burn_in_shift_amplitude_px, 1);
        assert_eq!(s.mobile_burn_in_idle_minutes, 30);
        assert!((s.mobile_burn_in_idle_dim_opacity - 0.92).abs() < 1e-6);
    }

    #[test]
    fn padding_and_font_settings_backward_compat_and_sanitize() {
        let mut legacy: AppSettings = serde_json::from_str(r#"{"mobilePaddingX":28,"paddingX":22}"#)
            .expect("legacy JSON without split padding or mobile font should deserialize");
        legacy.sanitize();
        assert_eq!(legacy.mobile_padding_x, 28);
        assert_eq!(legacy.mobile_padding_left, None);
        assert_eq!(legacy.mobile_padding_right, None);
        assert_eq!(legacy.padding_x, 22);
        assert_eq!(legacy.padding_left, None);
        assert_eq!(legacy.padding_right, None);
        assert_eq!(legacy.mobile_font_family, "serif");
        assert_eq!(legacy.mobile_font_weight, 400);

        let mut custom = AppSettings {
            mobile_padding_left: Some(99),
            mobile_padding_right: Some(0),
            padding_left: Some(120),
            padding_right: Some(4),
            mobile_font_family: "custom:font-a1b2c3d4".to_string(),
            mobile_font_weight: 500,
            ..AppSettings::default()
        };
        custom.sanitize();
        assert_eq!(custom.mobile_padding_left, Some(48));
        assert_eq!(custom.mobile_padding_right, Some(0));
        assert_eq!(custom.padding_left, Some(64));
        assert_eq!(custom.padding_right, Some(4));
        assert_eq!(custom.mobile_font_family, "custom:font-a1b2c3d4");
        assert_eq!(custom.mobile_font_weight, 500);

        let mut bad = AppSettings {
            mobile_font_family: "custom:../evil".to_string(),
            mobile_font_weight: 999,
            ..AppSettings::default()
        };
        bad.sanitize();
        assert_eq!(bad.mobile_font_family, "serif");
        assert_eq!(bad.mobile_font_weight, 400);
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AiEvidence {
    pub id: String,
    pub chapter_index: usize,
    pub chapter_title: String,
    pub paragraph_index: Option<usize>,
    pub snippet: String,
    pub content_hash: String,
    pub quote: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CharacterStateSnapshot {
    pub chapter_index: usize,
    pub role: String,
    pub status: String,
    pub affiliation: String,
    pub realm: String,
    pub personality: Vec<String>,
    pub summary: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CharacterHistoryItem {
    pub id: String,
    pub chapter_index: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effective_chapter: Option<usize>,
    pub kind: String,
    pub title: String,
    pub detail: String,
    pub event_id: Option<String>,
    pub evidence: Vec<AiEvidence>,
    pub source: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CharacterProfile {
    pub id: String,
    pub name: String,
    pub aliases: Vec<String>,
    pub tier: String,
    pub tier_locked: bool,
    pub gender: String,
    pub age_group: String,
    pub personality: Vec<String>,
    pub role: String,
    pub status: String,
    pub affiliation: String,
    pub realm: String,
    pub attributes: std::collections::BTreeMap<String, String>,
    pub first_chapter: usize,
    pub last_chapter: usize,
    pub last_seen_chapter: usize,
    pub appearance_chapters: Vec<usize>,
    pub dialogue_chapters: Vec<usize>,
    pub total_lines: usize,
    pub archived: bool,
    pub archived_reason: String,
    pub manual_override: bool,
    pub voice_id: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CharacterEventRole {
    pub character_id: String,
    pub character_name: String,
    pub role_in_event: String,
    pub action: String,
    pub impact: String,
    pub outcome: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StoryEvent {
    pub id: String,
    pub title: String,
    pub summary: String,
    pub importance: String,
    pub status: String,
    pub first_chapter: usize,
    pub last_chapter: usize,
    pub participants: Vec<CharacterEventRole>,
    pub faction_names: Vec<String>,
    pub clue_titles: Vec<String>,
    pub evidence: Vec<AiEvidence>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RelationshipChange {
    pub chapter_index: usize,
    pub relation_type: String,
    pub description: String,
    pub polarity: String,
    pub evidence: Vec<AiEvidence>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RelationshipRecord {
    pub id: String,
    pub from_character_id: String,
    pub to_character_id: String,
    pub relation_type: String,
    pub description: String,
    pub polarity: String,
    pub directed: bool,
    pub first_chapter: usize,
    pub last_chapter: usize,
    pub history: Vec<RelationshipChange>,
    pub evidence: Vec<AiEvidence>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FactionRecord {
    pub id: String,
    pub name: String,
    pub description: String,
    pub aliases: Vec<String>,
    pub members: Vec<String>,
    pub first_chapter: usize,
    pub last_chapter: usize,
    pub evidence: Vec<AiEvidence>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ClueProgress {
    pub chapter_index: usize,
    pub status: String,
    pub detail: String,
    pub evidence: Vec<AiEvidence>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ClueRecord {
    pub id: String,
    pub title: String,
    pub detail: String,
    pub status: String,
    pub first_chapter: usize,
    pub last_chapter: usize,
    pub history: Vec<ClueProgress>,
    pub evidence: Vec<AiEvidence>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MemoryChange {
    pub id: String,
    pub book_id: String,
    pub kind: String,
    pub entity_type: String,
    pub entity_id: String,
    pub entity_label: String,
    pub summary: String,
    pub chapter_index: usize,
    pub source: String,
    pub evidence: Vec<AiEvidence>,
    pub status: String,
    pub before_json: String,
    pub after_json: String,
    pub created_at: String,
    pub reverted_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MemoryConflict {
    pub id: String,
    pub entity_type: String,
    pub entity_id: String,
    pub entity_label: String,
    pub description: String,
    pub chapter_index: usize,
    pub change_id: String,
    pub evidence: Vec<AiEvidence>,
    pub created_at: String,
    pub resolved: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct KnowledgeBase {
    pub version: u32,
    pub book_id: String,
    pub revision: u64,
    pub updated_at: String,
    pub stage_summary: String,
    pub main_quest: String,
    pub chapters: std::collections::BTreeMap<usize, ChapterMemoryEntry>,
    pub characters: Vec<CharacterProfile>,
    pub events: Vec<StoryEvent>,
    pub relationships: Vec<RelationshipRecord>,
    pub factions: Vec<FactionRecord>,
    pub clues: Vec<ClueRecord>,
    pub changes: Vec<MemoryChange>,
    pub conflicts: Vec<MemoryConflict>,
    #[serde(default)]
    pub histories: std::collections::BTreeMap<String, Vec<CharacterHistoryItem>>,
    #[serde(default)]
    pub main_quest_history: Vec<MainQuestUpdate>,
    /// Fingerprint of legacy TTS chapter analysis caches last scanned for missing roles.
    #[serde(default)]
    pub legacy_cache_sync_stamp: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MainQuestUpdate {
    pub chapter_index: usize,
    pub main_quest: String,
}

impl KnowledgeBase {
    pub fn empty(book_id: &str) -> Self {
        Self {
            version: 2,
            book_id: book_id.to_string(),
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CharacterBrief {
    pub id: String,
    pub name: String,
    pub tier: String,
    pub role: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CharacterTierCounts {
    pub active: usize,
    pub s: usize,
    pub a: usize,
    pub b: usize,
    pub c: usize,
    pub archived: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CharacterListItem {
    pub profile: CharacterProfile,
    pub last_appearance: usize,
    pub appearance_distance: usize,
    pub recent_text: String,
    pub has_voice: bool,
    pub voice_summary: String,
    pub mentioned_in_current: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CharacterListResponse {
    pub characters: Vec<CharacterListItem>,
    pub total: usize,
    pub counts: CharacterTierCounts,
    pub current_chapter: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VoiceProfileView {
    pub character_id: String,
    pub voice: String,
    pub voice_template: String,
    pub pitch: i32,
    pub rate: i32,
    pub locked: bool,
    pub template_name: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RelationshipEdgeView {
    pub relationship: RelationshipRecord,
    pub other_character_id: String,
    pub other_character_name: String,
    pub other_tier: String,
    pub direction: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CharacterDetailResponse {
    pub profile: CharacterProfile,
    pub timeline: Vec<CharacterHistoryItem>,
    pub events: Vec<StoryEvent>,
    pub relationships: Vec<RelationshipEdgeView>,
    pub state_at_chapter: CharacterStateSnapshot,
    pub voice: Option<VoiceProfileView>,
    pub related_characters: Vec<CharacterBrief>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EventListResponse {
    pub events: Vec<StoryEvent>,
    pub total: usize,
    pub chapters_covered: Vec<usize>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GraphNode {
    pub id: String,
    pub label: String,
    pub tier: String,
    pub role: String,
    pub archived: bool,
    pub chapter_count: usize,
    pub is_focus: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GraphEdge {
    pub id: String,
    pub source: String,
    pub target: String,
    pub label: String,
    pub polarity: String,
    pub directed: bool,
    pub strength: i32,
    pub first_chapter: usize,
    pub last_chapter: usize,
    pub event_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RelationshipGraphResponse {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
    pub current_chapter: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UpdateCharacterRequest {
    pub book_id: String,
    pub character_id: String,
    #[serde(default)]
    pub current_chapter: Option<usize>,
    pub name: Option<String>,
    pub aliases: Option<Vec<String>>,
    pub tier: Option<String>,
    pub tier_locked: Option<bool>,
    pub archived: Option<bool>,
    pub role: Option<String>,
    pub status: Option<String>,
    pub gender: Option<String>,
    pub age_group: Option<String>,
    pub personality: Option<Vec<String>>,
    pub attributes: Option<std::collections::BTreeMap<String, String>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MergeCharactersRequest {
    pub book_id: String,
    pub source_character_id: String,
    pub target_character_id: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MemoryChangeListResponse {
    pub changes: Vec<MemoryChange>,
    pub conflicts: Vec<MemoryConflict>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentToolTrace {
    pub round: usize,
    pub tool: String,
    pub query: String,
    pub summary: String,
    pub chapter_indices: Vec<usize>,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentProgressEvent {
    pub run_id: String,
    pub book_id: String,
    pub phase: String,
    pub round: usize,
    pub max_rounds: usize,
    pub message: String,
    pub tool: Option<String>,
    pub citations: Vec<RagCitation>,
    pub delta: Option<String>,
    pub tool_trace: Vec<AgentToolTrace>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AiAskRequest {
    pub book_id: String,
    pub current_chapter: usize,
    pub question: String,
    pub history: Vec<AiChatTurn>,
    pub stream_id: Option<String>,
    pub deep_mode: Option<bool>,
    pub focus_character_id: Option<String>,
    pub focus_event_id: Option<String>,
    pub focus_clue_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ExtractedCharacter {
    pub name: String,
    pub aliases: Vec<String>,
    pub tier: String,
    pub gender: String,
    pub age_group: String,
    pub personality: Vec<String>,
    pub role: String,
    pub status: String,
    pub affiliation: String,
    pub realm: String,
    pub appearance_type: String,
    pub importance_reason: String,
    pub timeline_summary: String,
    pub attributes: std::collections::BTreeMap<String, String>,
    pub evidence_quotes: Vec<String>,
    pub is_generic: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ExtractedRelationship {
    pub from_name: String,
    pub to_name: String,
    pub relation_type: String,
    pub description: String,
    pub polarity: String,
    pub directed: bool,
    pub quote: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ExtractedParticipant {
    pub character_name: String,
    pub role_in_event: String,
    pub action: String,
    pub impact: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ExtractedEvent {
    pub title: String,
    pub summary: String,
    pub importance: String,
    pub status: String,
    pub is_major: bool,
    pub participants: Vec<ExtractedParticipant>,
    pub faction_names: Vec<String>,
    pub clue_titles: Vec<String>,
    pub quotes: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ExtractedFaction {
    pub name: String,
    pub description: String,
    pub aliases: Vec<String>,
    pub member_names: Vec<String>,
    pub quote: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ExtractedClue {
    pub title: String,
    pub detail: String,
    pub status: String,
    pub is_new: bool,
    pub quote: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ChapterExtraction {
    #[serde(default)]
    pub book_id: String,
    pub chapter_index: usize,
    pub chapter_title: String,
    pub summary: String,
    pub key_events: Vec<String>,
    pub main_quest_update: String,
    pub characters: Vec<ExtractedCharacter>,
    pub relationships: Vec<ExtractedRelationship>,
    pub events: Vec<ExtractedEvent>,
    pub factions: Vec<ExtractedFaction>,
    pub clues: Vec<ExtractedClue>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RebuildEstimate {
    pub book_id: String,
    pub current_chapter: usize,
    pub target_count: usize,
    pub cached_chapters: usize,
    pub uncached_chapters: usize,
    pub already_memorized: usize,
    pub missing_indices: Vec<usize>,
    pub estimated_batches: usize,
    pub estimated_calls_min: usize,
    pub estimated_calls_max: usize,
    pub estimated_prompt_tokens: u64,
    pub today_remaining_calls: u64,
    pub online_book: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RebuildStatus {
    pub book_id: String,
    pub run_id: String,
    pub state: String,
    pub total_chapters: usize,
    pub completed_chapters: usize,
    pub current_chapter: Option<usize>,
    pub cached_chapters: usize,
    pub fetched_chapters: usize,
    pub failed_chapters: Vec<usize>,
    pub message: String,
    pub usage: AiUsageStats,
    pub started_at: String,
    pub updated_at: String,
    pub can_rollback: bool,
}


