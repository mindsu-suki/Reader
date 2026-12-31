use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceTemplateInfo {
    pub id: String,
    pub name: String,
    pub voice: String,
    pub pitch: i32,
    pub rate: i32,
    pub gender: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct RoleCharacter {
    pub id: String,
    pub name: String,
    pub aliases: Vec<String>,
    pub tier: String,
    pub gender: String,
    pub age_group: String,
    pub personality: Vec<String>,
    pub voice_template: String,
    pub voice: String,
    pub pitch: i32,
    pub rate: i32,
    pub locked: bool,
    pub archived: bool,
    pub first_chapter: usize,
    pub last_chapter: usize,
    pub dialogue_chapter_count: usize,
    pub total_lines: usize,
    pub last_seen_chapter: usize,
    /// Sorted unique chapter indices used for deduplicated promotion/archiving.
    pub dialogue_chapters: Vec<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsSegmentAnnotation {
    pub id: usize,
    pub speaker_name: String,
    pub character_id: Option<String>,
    pub tier: String,
    pub is_narration: bool,
    pub voice: String,
    pub pitch: i32,
    pub rate: i32,
    pub emotion: String,
    pub confidence: f32,
    pub template_id: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TtsRoleStats {
    pub total_characters: usize,
    pub core_count: usize,
    pub important_count: usize,
    pub recent_count: usize,
    pub archived_count: usize,
    pub locked_count: usize,
    pub temporary_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TtsAnalyzeInputPiece {
    pub id: usize,
    pub text: String,
    pub para_index: usize,
    pub kind: String,
}

impl Default for TtsAnalyzeInputPiece {
    fn default() -> Self {
        Self {
            id: 0,
            text: String::new(),
            para_index: 0,
            kind: "narration".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsAnalyzeChapterResponse {
    pub book_id: String,
    pub chapter_index: usize,
    pub from_cache: bool,
    pub committed: bool,
    pub segments: Vec<TtsSegmentAnnotation>,
    pub stats: TtsRoleStats,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleCharacterListResponse {
    pub characters: Vec<RoleCharacter>,
    pub stats: TtsRoleStats,
    pub templates: Vec<VoiceTemplateInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct RawAssignment {
    pub id: usize,
    pub speaker: String,
    pub is_generic: bool,
    pub emotion: String,
    pub confidence: f32,
    pub gender: String,
    pub age_group: String,
    pub personality: Vec<String>,
    pub importance: String,
    pub is_narration: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ChapterAnalysisCache {
    pub book_id: String,
    pub chapter_index: usize,
    pub content_hash: String,
    pub committed: bool,
    pub raw_assignments: Vec<RawAssignment>,
    pub analyzed_at: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unresolved_ids: Vec<usize>,
    /// Roles that were manually promoted / edited after this chapter was analyzed.
    /// Non-empty means next listen (or commit) must re-run AI analysis for related dialogue.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dirty_role_names: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CharacterIndexEntry {
    pub key: String,
    pub name: String,
    pub aliases: Vec<String>,
    pub gender: String,
    pub age_group: String,
    pub personality: Vec<String>,
    pub voice_template: String,
    pub voice: String,
    pub pitch: i32,
    pub rate: i32,
    pub first_chapter: usize,
    pub last_chapter: usize,
    pub dialogue_chapters: Vec<usize>,
    pub windows: Vec<usize>,
    pub total_lines: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredRoleCharacters {
    pub version: u32,
    pub characters: Vec<RoleCharacter>,
}

impl Default for StoredRoleCharacters {
    fn default() -> Self {
        Self {
            version: 1,
            characters: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredCharacterIndex {
    pub version: u32,
    pub entries: Vec<CharacterIndexEntry>,
}

impl Default for StoredCharacterIndex {
    fn default() -> Self {
        Self {
            version: 1,
            entries: Vec::new(),
        }
    }
}

pub fn compute_role_stats(characters: &[RoleCharacter]) -> TtsRoleStats {
    let mut stats = TtsRoleStats::default();
    for c in characters {
        stats.total_characters += 1;
        if c.tier == "C" {
            stats.temporary_count += 1;
        }
        if c.locked {
            stats.locked_count += 1;
        }
        if c.archived {
            stats.archived_count += 1;
            continue;
        }
        match c.tier.as_str() {
            "S" => stats.core_count += 1,
            "A" => stats.important_count += 1,
            "B" => stats.recent_count += 1,
            _ => {}
        }
    }
    stats
}

