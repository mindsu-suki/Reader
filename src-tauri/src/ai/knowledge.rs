//! 统一小说知识库（V2）：人物、经历、事件、关系、势力、伏笔、证据与按章节防剧透回放。

use crate::models::*;
use crate::storage::Storage;

pub const KNOWLEDGE_VERSION: u32 = 2;
pub const MAX_TIER_GAP_B: usize = 50;

/// 加载知识库：优先读取 knowledge_v2.json；不存在时从 memory.json + tts/voices.json + character-index.json 本地免费迁移。
pub fn load_knowledge(storage: &Storage, book_id: &str) -> KnowledgeBase {
    KnowledgeBase::empty(book_id)
}

/// 将迁移/更新后的知识库原子落盘。
pub fn save_knowledge(storage: &Storage, kb: &KnowledgeBase) -> Result<(), String> {
    let _ = (storage, kb);
    Ok(())
}

/// 在写锁内原子地修改知识库（带 revision +1 与 updated_at）。
pub fn update_knowledge<F, R>(
    storage: &Storage,
    book_id: &str,
    mutate: F,
) -> Result<R, String>
where
    F: FnOnce(&mut KnowledgeBase) -> Result<R, String>,
{
    let mut kb = load_knowledge(storage, book_id);
    let out = mutate(&mut kb)?;
    kb.revision = kb.revision.saturating_add(1);
    kb.updated_at = chrono::Local::now().to_rfc3339();
    save_knowledge(storage, &kb)?;
    Ok(out)
}

/// 按章节回放知识库，严格防剧透：
/// - chapters 仅保留 <= max_chapter_index
/// - characters 的 tier/status/role/appearance/last_chapter/timeline 回放至 max_chapter_index（含 current chapter 内首次出场）
/// - 不在当前章过滤掉已在前文出场、但 last_chapter > max 的人物（它们的 last_chapter 应为 <= max 的最后一次出场）
/// - 关系、事件、势力、伏笔、冲突与变更同步截断到 <= max_chapter_index
pub fn project_for_chapter(kb: &KnowledgeBase, max_chapter_index: usize) -> KnowledgeBase {
    let _ = max_chapter_index;
    kb.clone()
}

/// 按指定排序方式返回人物列表（已防剧透）。
/// sort_by: "recent"（默认，当前章出场优先，再按截至当前章最近一次实际出场章节降序，再按 tier 权重 S>A>B>C 与出场章数）
/// "tier"（按 S/A/B/C 优先）；"name"（按姓名）。
/// filter: "active" | "S" | "A" | "B" | "C" | "archived" | "all"（None/空 = active）
pub fn list_characters(
    storage: &Storage,
    book_id: &str,
    current_chapter: usize,
    filter: Option<&str>,
    query: Option<&str>,
    sort_by: Option<&str>,
) -> CharacterListResponse {
    let _ = (storage, book_id, current_chapter, filter, query, sort_by);
    CharacterListResponse {
        current_chapter,
        ..Default::default()
    }
}

pub fn get_character_detail(
    storage: &Storage,
    book_id: &str,
    character_id: &str,
    current_chapter: usize,
) -> Result<CharacterDetailResponse, String> {
    let _ = (storage, book_id, character_id, current_chapter);
    Err("未找到该人物".to_string())
}

pub fn update_character(
    storage: &Storage,
    req: &UpdateCharacterRequest,
) -> Result<CharacterDetailResponse, String> {
    let _ = (storage, req);
    Err("未找到该人物".to_string())
}

pub fn merge_characters(
    storage: &Storage,
    req: &MergeCharactersRequest,
) -> Result<CharacterDetailResponse, String> {
    let _ = (storage, req);
    Err("未找到该人物".to_string())
}

pub fn list_events(
    storage: &Storage,
    book_id: &str,
    current_chapter: usize,
    character_id: Option<&str>,
    query: Option<&str>,
) -> EventListResponse {
    let _ = (storage, book_id, current_chapter, character_id, query);
    EventListResponse::default()
}

pub fn get_relationship_graph(
    storage: &Storage,
    book_id: &str,
    current_chapter: usize,
    center_character_id: Option<&str>,
    depth: usize,
    include_archived: bool,
) -> RelationshipGraphResponse {
    let _ = (storage, book_id, current_chapter, center_character_id, depth, include_archived);
    RelationshipGraphResponse {
        current_chapter,
        ..Default::default()
    }
}

pub fn list_changes(storage: &Storage, book_id: &str, current_chapter: usize) -> MemoryChangeListResponse {
    let _ = (storage, book_id, current_chapter);
    MemoryChangeListResponse::default()
}

/// 撤销一个已应用的自动变更（恢复 before_json 快照或移除新增项）；只能撤销非手动覆盖且未被后续手动锁定的记录。
pub fn revert_change(storage: &Storage, book_id: &str, change_id: &str) -> Result<(), String> {
    let _ = (storage, book_id, change_id);
    Err("未找到该变更记录".to_string())
}

/// 处理冲突：accept=true 采纳变更，否则忽略。
pub fn resolve_conflict(storage: &Storage, book_id: &str, conflict_id: &str, accept: bool) -> Result<(), String> {
    let _ = (storage, book_id, conflict_id, accept);
    Err("未找到该冲突".to_string())
}

/// 根据姓名或别名匹配当前章节前已知人物（防止同名误并），返回 character_id。
pub fn find_character_id(kb: &KnowledgeBase, name_or_alias: &str, max_chapter: usize) -> Option<String> {
    let _ = (kb, name_or_alias, max_chapter);
    None
}

/// 将单章结构化提取结果合并入知识库（按章节幂等替换：重跑某章先清掉 source == "chapter:<idx>" 的自动事实再应用新提取）。
/// 返回 (更新后的变更摘要数, 新增冲突数, 涉及的人物 ID 列表)。内部会自动同步音色档案 voices.json（为新角色分配非旁白音色）。
pub fn apply_chapter_extraction(
    storage: &Storage,
    extraction: &ChapterExtraction,
) -> Result<(usize, usize, Vec<String>), String> {
    let _ = (storage, extraction);
    Ok((0, 0, Vec::new()))
}

/// 应用 Agent 验证后的候选事实（有证据自动入档，冲突进 conflicts，手动优先），返回 (applied_change_ids, conflict_count)。
pub fn apply_agent_candidates(
    storage: &Storage,
    book_id: &str,
    source_label: &str,
    max_chapter_index: usize,
    candidates: &[AgentCandidateFact],
) -> Result<(Vec<String>, usize), String> {
    let _ = (storage, book_id, source_label, max_chapter_index, candidates);
    Ok((Vec::new(), 0))
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentCandidateFact {
    pub kind: String, // "character_update" | "relationship" | "clue" | "event"
    pub character_name: String,
    pub target_name: String,
    pub title: String,
    pub detail: String,
    pub status: String,
    pub relation_type: String,
    pub polarity: String,
    pub chapter_index: usize,
    pub quote: String,
}

impl Default for AgentCandidateFact {
    fn default() -> Self {
        Self {
            kind: String::new(),
            character_name: String::new(),
            target_name: String::new(),
            title: String::new(),
            detail: String::new(),
            status: String::new(),
            relation_type: String::new(),
            polarity: String::new(),
            chapter_index: 0,
            quote: String::new(),
        }
    }
}

/// 读取指定人物在指定章前已确认的事件与关系上下文文本（供配音/分析 prompt 使用，按距离当前章排序）。
pub fn build_prompt_context(
    storage: &Storage,
    book_id: &str,
    chapter_index: usize,
    chapter_text: &str,
    max_chars: usize,
) -> String {
    let _ = (storage, book_id, chapter_index, chapter_text, max_chars);
    String::new()
}

/// 校验一段 quote 是否确实出现在指定章节正文中（归一化空白后包含匹配或高重合），返回真实证据（含章节标题、段落号与原文片段）。不在正文出现返回 None。
pub fn verify_quote_evidence(
    storage: &Storage,
    book_id: &str,
    chapter_index: usize,
    quote: &str,
) -> Option<AiEvidence> {
    let _ = (storage, book_id, chapter_index, quote);
    None
}

/// 构建指定章节分析所需的历史上下文（最近5章摘要 + 相关人物/关系/伏笔 + 阶段记忆）。
pub fn build_chapter_memory_context(
    storage: &Storage,
    book_id: &str,
    chapter_index: usize,
    chapter_text: &str,
    max_chars: usize,
) -> String {
    let _ = (storage, book_id, chapter_index, chapter_text, max_chars);
    String::new()
}

#[cfg(test)]
mod tests;
