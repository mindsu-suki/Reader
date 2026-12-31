//! 统一小说知识库（V2）：人物、经历、事件、关系、势力、伏笔、证据与按章节防剧透回放。

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::fs;

use serde::{Deserialize, Serialize};

use crate::ai::rag::load_local_chapter;
use crate::models::*;
use crate::storage::{stable_id, Storage};

pub const KNOWLEDGE_VERSION: u32 = 2;
pub const MAX_TIER_GAP_B: usize = 50;

const GENERIC_ROOTS: &[&str] = &[
    "店小二", "小二", "掌柜", "伙计", "守卫", "侍卫", "士兵", "门卫", "护卫", "路人", "路人甲",
    "群众", "围观者", "弟子", "门人", "侍女", "丫鬟", "仆人", "下人", "仆役", "黑衣人", "白衣人",
    "灰衣人", "青衣人", "蒙面人", "神秘人", "陌生人", "男子", "女子", "老者", "老人", "少年", "少女",
    "青年", "中年人", "汉子", "壮汉", "声音", "有人", "某人", "众人",
];

fn now_iso() -> String {
    chrono::Local::now().to_rfc3339()
}

fn norm_name(s: &str) -> String {
    s.trim().to_lowercase()
}

fn normalize_importance(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "s" | "critical" | "high" | "urgent" | "核心" | "重大" => "S".to_string(),
        "a" | "major" | "medium" | "important" | "normal" | "重要" => "A".to_string(),
        "c" => "C".to_string(),
        _ => "B".to_string(),
    }
}

fn importance_rank(importance: &str) -> u8 {
    match importance.trim().to_ascii_lowercase().as_str() {
        "critical" | "s" | "high" => 4,
        "major" | "a" | "important" | "medium" | "normal" => 3,
        "important_b" | "b" => 2,
        "minor" | "c" | "low" => 1,
        _ => 2,
    }
}

fn tier_rank(tier: &str) -> u8 {
    match tier {
        "S" => 0,
        "A" => 1,
        "B" => 2,
        "C" => 3,
        _ => 4,
    }
}

fn normalize_tier(raw: &str, fallback: &str) -> String {
    match raw.trim().to_ascii_uppercase().as_str() {
        "S" => "S".to_string(),
        "A" => "A".to_string(),
        "B" => "B".to_string(),
        "C" => "C".to_string(),
        _ => fallback.to_string(),
    }
}

fn normalize_polarity(raw: &str) -> String {
    let s = raw.trim().to_lowercase();
    if s.contains("positive") || s.contains("ally") || s.contains("friend")
        || ["友善", "信任", "盟友", "亲情", "友好", "爱慕", "忠诚", "师徒", "同伴"]
            .iter()
            .any(|k| s.contains(k))
    {
        "positive".to_string()
    } else if s.contains("negative") || s.contains("enemy") || s.contains("hostile")
        || ["敌对", "仇恨", "怀疑", "仇", "背叛", "杀意", "反派", "敌对"]
            .iter()
            .any(|k| s.contains(k))
    {
        "negative".to_string()
    } else {
        "neutral".to_string()
    }
}

pub fn is_generic_name(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.chars().count() < 2 {
        return false;
    }
    if GENERIC_ROOTS.contains(&trimmed) {
        return true;
    }
    for root in GENERIC_ROOTS {
        if let Some(rest) = trimmed.strip_prefix(root) {
            let n = rest.chars().count();
            if n >= 1
                && n <= 2
                && rest.chars().all(|c| {
                    c.is_ascii_digit()
                        || matches!(
                            c,
                            '一' | '二' | '三' | '四' | '五' | '甲' | '乙' | '丙' | '丁' | '们'
                        )
                })
            {
                return true;
            }
        }
    }
    false
}

fn is_pronoun_or_noise(name: &str) -> bool {
    let n = name.trim();
    if n.chars().count() < 2 {
        return true;
    }
    matches!(
        n,
        "他们" | "她们" | "我们" | "你们" | "自己" | "大家" | "众人"
            | "此人" | "那人" | "旁人" | "对方" | "说话人" | "旁白" | "未知" | "不明" | "无名"
    )
}

fn new_char_id(book_id: &str, canonical_name: &str) -> String {
    format!(
        "char_{}",
        stable_id(&format!("{}:{}", book_id, norm_name(canonical_name)))
    )
}

fn push_unique_sorted_usize(vec: &mut Vec<usize>, value: usize) {
    if !vec.contains(&value) {
        vec.push(value);
        vec.sort_unstable();
    }
}

fn push_unique_string_bounded(vec: &mut Vec<String>, value: &str, max_len: usize) {
    let t = value.trim();
    if t.is_empty() || vec.iter().any(|x| x.eq_ignore_ascii_case(t)) {
        return;
    }
    vec.push(t.to_string());
    if vec.len() > max_len {
        let drop_n = vec.len() - max_len;
        vec.drain(0..drop_n);
    }
}

fn builtin_voice_pool() -> Vec<(&'static str, &'static str, &'static str, i32, i32, &'static str)> {
    vec![
        ("male_youth_bright", "阳光青年", "zh-CN-YunxiNeural", 3, 5, "male"),
        ("male_youth_calm", "沉稳青年", "zh-CN-YunxiNeural", -3, -3, "male"),
        ("male_teen_hot", "热血少年", "zh-CN-YunxiaNeural", 5, 8, "male"),
        ("male_mature", "成熟男性", "zh-CN-YunjianNeural", -3, -3, "male"),
        ("male_authority", "威严男性", "zh-CN-YunjianNeural", -8, -6, "male"),
        ("male_elder", "年迈老者", "zh-CN-YunyangNeural", -12, -12, "male"),
        ("male_scholar", "儒雅男性", "zh-CN-YunyangNeural", -3, -5, "male"),
        ("female_lively", "活泼少女", "zh-CN-XiaoyiNeural", 6, 8, "female"),
        ("female_innocent", "天真少女", "zh-CN-XiaoyiNeural", 9, 4, "female"),
        ("female_gentle", "温柔女性", "zh-CN-XiaoxiaoNeural", 2, -3, "female"),
        ("female_cold", "清冷女性", "zh-CN-XiaoxiaoNeural", -5, -6, "female"),
        ("female_mature", "成熟女性", "zh-CN-XiaoxiaoNeural", -7, -3, "female"),
        ("female_elder", "年长女性", "zh-CN-XiaoxiaoNeural", -10, -12, "female"),
        ("female_mysterious", "神秘女性", "zh-CN-XiaoyiNeural", -6, -8, "female"),
    ]
}

fn template_display_name(tpl_id: &str) -> String {
    for (id, name, _, _, _, _) in builtin_voice_pool() {
        if id == tpl_id {
            return name.to_string();
        }
    }
    String::new()
}

fn pick_default_voice(gender: &str, age_group: &str, personality: &[String], narrator_voice: &str) -> (String, String, i32, i32) {
    let pool: Vec<_> = builtin_voice_pool()
        .into_iter()
        .filter(|t| t.2 != narrator_voice)
        .collect();
    let g = gender.trim().to_lowercase();
    let ag = age_group.trim().to_lowercase();
    let ptext = personality.join(" ");
    let want_elder = ag.contains("elder") || ptext.contains("老");
    let want_cold = ptext.contains("冷") || ptext.contains("沉");
    let want_lively = ptext.contains("活") || ptext.contains("跳") || ptext.contains("热");
    let chosen = pool
        .iter()
        .find(|t| {
            if g != "male" && g != "female" {
                return false;
            }
            if t.5 != g {
                return false;
            }
            if want_elder {
                t.0.contains("elder") || t.0.contains("authority")
            } else if want_cold {
                t.0.contains("cold") || t.0.contains("calm") || t.0.contains("mature")
            } else if want_lively {
                t.0.contains("lively") || t.0.contains("bright") || t.0.contains("hot")
            } else {
                t.0.contains("gentle") || t.0.contains("mature") || t.0.contains("teen") || t.0.contains("scholar")
            }
        })
        .copied()
        .or_else(|| pool.first().copied())
        .unwrap_or(("male_youth_calm", "沉稳青年", "zh-CN-YunxiNeural", -3, -3, "male"));
    (chosen.0.to_string(), chosen.2.to_string(), chosen.3, chosen.4)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct VoiceRoleJson {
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
    pub dialogue_chapters: Vec<usize>,
}

fn load_voice_roles(storage: &Storage, book_id: &str) -> Vec<VoiceRoleJson> {
    let Ok(dir) = storage.book_tts_roles_dir(book_id) else {
        return Vec::new();
    };
    let Ok(raw) = fs::read_to_string(dir.join("voices.json")) else {
        return Vec::new();
    };
    let val: serde_json::Value = serde_json::from_str(&raw).unwrap_or_default();
    val.get("characters")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|v| serde_json::from_value::<VoiceRoleJson>(v).ok())
        .filter(|r| !r.name.trim().is_empty())
        .collect()
}

fn load_index_roles(storage: &Storage, book_id: &str) -> Vec<VoiceRoleJson> {
    let Ok(dir) = storage.book_tts_roles_dir(book_id) else {
        return Vec::new();
    };
    let Ok(raw) = fs::read_to_string(dir.join("character-index.json")) else {
        return Vec::new();
    };
    let val: serde_json::Value = serde_json::from_str(&raw).unwrap_or_default();
    val.get("entries")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|v| serde_json::from_value::<VoiceRoleJson>(v).ok())
        .filter(|r| !r.name.trim().is_empty())
        .collect()
}

fn voice_roles_match(profile_name: &str, aliases: &[String], r: &VoiceRoleJson) -> bool {
    let pn = norm_name(profile_name);
    if !pn.is_empty() && (norm_name(&r.name) == pn || r.aliases.iter().any(|a| norm_name(a) == pn)) {
        return true;
    }
    aliases.iter().any(|a| {
        let al = norm_name(a);
        !al.is_empty() && (norm_name(&r.name) == al || r.aliases.iter().any(|ra| norm_name(ra) == al))
    })
}

fn find_voice_role_for_profile<'a>(voice_roles: &'a [VoiceRoleJson], p: &CharacterProfile) -> Option<&'a VoiceRoleJson> {
    if let Some(vid) = &p.voice_id {
        if let Some(r) = voice_roles.iter().find(|r| &r.id == vid) {
            return Some(r);
        }
    }
    voice_roles
        .iter()
        .find(|r| r.id == p.id)
        .or_else(|| voice_roles.iter().find(|r| voice_roles_match(&p.name, &p.aliases, r)))
}

fn narrator_voice_from_settings(_storage: &Storage) -> String {
    "zh-CN-YunxiNeural".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct ProfileSnapshot {
    role: String,
    status: String,
    affiliation: String,
    realm: String,
    personality: Vec<String>,
    tier: String,
    aliases: Vec<String>,
    tier_locked: bool,
    manual_override: bool,
    archived: bool,
    archived_reason: String,
}

impl ProfileSnapshot {
    fn from_profile(p: &CharacterProfile) -> Self {
        Self {
            role: p.role.clone(),
            status: p.status.clone(),
            affiliation: p.affiliation.clone(),
            realm: p.realm.clone(),
            personality: p.personality.clone(),
            tier: p.tier.clone(),
            aliases: p.aliases.clone(),
            tier_locked: p.tier_locked,
            manual_override: p.manual_override,
            archived: p.archived,
            archived_reason: p.archived_reason.clone(),
        }
    }
}

fn snapshot_detail(p: &CharacterProfile) -> String {
    serde_json::to_string(&ProfileSnapshot::from_profile(p)).unwrap_or_else(|_| "{}".to_string())
}

fn make_history_item(
    chapter_index: usize,
    kind: &str,
    title: impl AsRef<str>,
    detail: impl AsRef<str>,
    source: &str,
    evidence: Vec<AiEvidence>,
    event_id: Option<String>,
) -> CharacterHistoryItem {
    let title = title.as_ref();
    let detail = detail.as_ref();
    CharacterHistoryItem {
        id: format!(
            "h_{}",
            stable_id(&format!("{}:{}:{}:{}", chapter_index, kind, title, detail))
        ),
        chapter_index,
        effective_chapter: None,
        kind: kind.to_string(),
        title: title.to_string(),
        detail: detail.to_string(),
        event_id,
        evidence,
        source: source.to_string(),
        created_at: now_iso(),
    }
}

fn push_snapshot_with_eff(
    histories: &mut BTreeMap<String, Vec<CharacterHistoryItem>>,
    p: &CharacterProfile,
    chapter_index: usize,
    effective_chapter: usize,
    source: &str,
) {
    let mut item = make_history_item(
        chapter_index,
        "snapshot",
        &format!("{}档案快照", p.name),
        &snapshot_detail(p),
        source,
        Vec::new(),
        None,
    );
    item.effective_chapter = Some(effective_chapter);
    let list = histories.entry(p.id.clone()).or_default();
    if let Some(pos) = list.iter().position(|x| {
        x.effective_chapter.unwrap_or(x.chapter_index) == effective_chapter && x.detail == item.detail
    }) {
        list.remove(pos);
    }
    list.push(item);
}

fn push_snapshot(histories: &mut BTreeMap<String, Vec<CharacterHistoryItem>>, p: &CharacterProfile, chapter_index: usize, source: &str) {
    push_snapshot_with_eff(histories, p, chapter_index, chapter_index, source);
}

fn item_effective_chapter(h: &CharacterHistoryItem) -> usize {
    h.effective_chapter.unwrap_or(h.chapter_index)
}

fn knowledge_write_mutex() -> &'static std::sync::Mutex<()> {
    static LOCK: once_cell::sync::Lazy<std::sync::Mutex<()>> =
        once_cell::sync::Lazy::new(|| std::sync::Mutex::new(()));
    &LOCK
}

pub fn save_knowledge(storage: &Storage, kb: &KnowledgeBase) -> Result<(), String> {
    let path = storage.book_knowledge_path(&kb.book_id)?;
    storage.write_json_atomic_public(&path, kb)
}

pub fn update_knowledge<F, R>(
    storage: &Storage,
    book_id: &str,
    mutate: F,
) -> Result<R, String>
where
    F: FnOnce(&mut KnowledgeBase) -> Result<R, String>,
{
    let _guard = knowledge_write_mutex().lock().unwrap_or_else(|e| e.into_inner());
    let mut kb = load_knowledge_inner_without_legacy_sync(storage, book_id);
    let out = mutate(&mut kb)?;
    kb.revision = kb.revision.saturating_add(1);
    kb.updated_at = now_iso();
    save_knowledge(storage, &kb)?;
    Ok(out)
}

pub fn load_knowledge(storage: &Storage, book_id: &str) -> KnowledgeBase {
    let _guard = knowledge_write_mutex().lock().unwrap_or_else(|e| e.into_inner());
    load_knowledge_inner(storage, book_id)
}

fn load_knowledge_inner(storage: &Storage, book_id: &str) -> KnowledgeBase {
    let mut kb = load_knowledge_inner_without_legacy_sync(storage, book_id);
    let path = storage.book_knowledge_path(book_id).ok();
    if path.as_ref().map(|p| p.exists()).unwrap_or(false)
        && sync_legacy_roles_into_kb(storage, book_id, &mut kb)
    {
        kb.updated_at = now_iso();
        let _ = save_knowledge(storage, &kb);
    }
    kb
}

fn load_knowledge_inner_without_legacy_sync(storage: &Storage, book_id: &str) -> KnowledgeBase {
    if let Ok(path) = storage.book_knowledge_path(book_id) {
        if path.exists() {
            let mut kb: KnowledgeBase = storage.read_json_file(&path);
            if kb.version == 0 {
                kb.version = KNOWLEDGE_VERSION;
            }
            kb.book_id = book_id.to_string();
            return kb;
        }
    }
    let mut migrated = migrate_from_legacy(storage, book_id);
    let seeds = crate::tts::roles::sync::collect_legacy_role_seeds(storage, book_id);
    crate::tts::roles::sync::merge_legacy_seeds_into_kb(&mut migrated, &seeds);
    migrated.legacy_cache_sync_stamp = legacy_cache_sync_stamp(storage, book_id);
    let _ = save_knowledge(storage, &migrated);
    migrated
}

fn legacy_cache_sync_stamp(storage: &Storage, book_id: &str) -> String {
    let Ok(dir) = storage.book_tts_roles_dir(book_id) else {
        return String::new();
    };
    let ch_dir = dir.join("chapters");
    let mut stamp = String::new();
    for name in ["voices.json", "character-index.json"] {
        let p = dir.join(name);
        if let Ok(meta) = fs::metadata(&p) {
            stamp.push_str(&format!("{}:{};", name, meta.len()));
        }
    }
    if let Ok(rd) = fs::read_dir(&ch_dir) {
        let mut rows: Vec<(String, u64)> = Vec::new();
        for entry in rd.flatten() {
            let p = entry.path();
            if p.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            let fname = entry.file_name().to_string_lossy().to_string();
            let size = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            rows.push((fname, size));
        }
        rows.sort();
        stamp.push_str(&format!("{}:", rows.len()));
        for (f, sz) in rows {
            stamp.push_str(&format!("{}={};", f, sz));
        }
    }
    stamp
}

fn sync_legacy_roles_into_kb(storage: &Storage, book_id: &str, kb: &mut KnowledgeBase) -> bool {
    let stamp = legacy_cache_sync_stamp(storage, book_id);
    if stamp == kb.legacy_cache_sync_stamp {
        return false;
    }
    let seeds = crate::tts::roles::sync::collect_legacy_role_seeds(storage, book_id);
    let mut changed = crate::tts::roles::sync::merge_legacy_seeds_into_kb(kb, &seeds);
    // Ensure every profile has a corresponding entry in voices.json in ONE batch write,
    // preserving existing voices/locks and only writing to disk when something was added/changed.
    let narrator = narrator_voice_from_settings(storage);
    let mut voices_changed = false;
    if let Ok(roles_dir) = storage.book_tts_roles_dir(book_id) {
        let _ = fs::create_dir_all(&roles_dir);
        let path = roles_dir.join("voices.json");
        let mut root: serde_json::Value = fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_else(|| serde_json::json!({ "version": 1, "characters": [] }));
        if !root.get("characters").map(|c| c.is_array()).unwrap_or(false) {
            root["characters"] = serde_json::json!([]);
        }
        let mut arr = root["characters"].as_array().cloned().unwrap_or_default();
        for p in &kb.characters {
            if is_pronoun_or_noise(&p.name) {
                continue;
            }
            let pos = arr.iter().position(|item| {
                let vid = item.get("id").and_then(|v| v.as_str()).unwrap_or("");
                if vid == p.id || p.voice_id.as_deref() == Some(vid) {
                    return true;
                }
                let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("");
                name == p.name || p.aliases.iter().any(|a| a == name)
            });
            if let Some(i) = pos {
                let obj = arr[i].as_object_mut().unwrap();
                let voice_id = obj.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let is_voice_locked = obj.get("locked").and_then(|v| v.as_bool()).unwrap_or(false);
                // Mirror manual profile archive/tier overrides into voices.json so both panels agree.
                if p.manual_override || p.tier_locked {
                    if obj.get("tier").and_then(|v| v.as_str()) != Some(p.tier.as_str())
                        || obj.get("archived").and_then(|v| v.as_bool()) != Some(p.archived)
                    {
                        obj.insert("tier".into(), serde_json::json!(p.tier));
                        obj.insert("archived".into(), serde_json::json!(p.archived));
                        voices_changed = true;
                    }
                }
                if voice_id != p.id {
                    obj.insert("id".into(), serde_json::json!(p.id));
                    voices_changed = true;
                }
                let cur_voice = obj.get("voice").and_then(|v| v.as_str()).unwrap_or("");
                if !is_voice_locked && (cur_voice.is_empty() || cur_voice == narrator) {
                    let (tpl, voice, pitch, rate) = crate::tts::roles::sync::pick_non_narrator_defaults(
                        &p.gender, &p.age_group, &p.personality, &p.name, &narrator,
                    );
                    obj.insert("voiceTemplate".into(), serde_json::json!(tpl));
                    obj.insert("voice".into(), serde_json::json!(voice));
                    obj.insert("pitch".into(), serde_json::json!(pitch));
                    obj.insert("rate".into(), serde_json::json!(rate));
                    voices_changed = true;
                }
            } else {
                let (tpl, voice, pitch, rate) = crate::tts::roles::sync::pick_non_narrator_defaults(
                    &p.gender, &p.age_group, &p.personality, &p.name, &narrator,
                );
                arr.push(serde_json::json!({
                    "id": p.id,
                    "name": p.name,
                    "aliases": p.aliases,
                    "tier": p.tier,
                    "gender": p.gender,
                    "ageGroup": p.age_group,
                    "personality": p.personality,
                    "voiceTemplate": tpl,
                    "voice": voice,
                    "pitch": pitch,
                    "rate": rate,
                    "locked": false,
                    "archived": p.archived,
                    "firstChapter": p.first_chapter,
                    "lastChapter": p.last_chapter,
                    "dialogueChapterCount": p.dialogue_chapters.len(),
                    "totalLines": p.total_lines,
                    "lastSeenChapter": p.last_seen_chapter,
                    "dialogueChapters": p.dialogue_chapters,
                }));
                voices_changed = true;
            }
        }
        if voices_changed {
            root["characters"] = serde_json::Value::Array(arr);
            let _ = storage.write_json_atomic_public(&path, &root);
        }
    }
    let new_stamp = legacy_cache_sync_stamp(storage, book_id);
    if new_stamp != kb.legacy_cache_sync_stamp {
        kb.legacy_cache_sync_stamp = new_stamp;
        changed = true;
    }
    changed || voices_changed
}

fn guess_tier_from_role(role: &str) -> String {
    if role.contains("主角") || role.contains("男主") || role.contains("女主") {
        "S".to_string()
    } else if role.contains("反派") || role.contains("长老") || role.contains("师父") || role.contains("重要") {
        "A".to_string()
    } else {
        "B".to_string()
    }
}

fn migrate_from_legacy(storage: &Storage, book_id: &str) -> KnowledgeBase {
    let mut kb = KnowledgeBase::empty(book_id);
    kb.updated_at = now_iso();
    let mem = storage.load_book_ai_memory(book_id);
    kb.chapters = mem.chapters.clone();

    let voice_roles = load_voice_roles(storage, book_id);
    let index_roles = load_index_roles(storage, book_id);
    let mut histories: BTreeMap<String, Vec<CharacterHistoryItem>> = BTreeMap::new();

    for mc in &mem.characters {
        let name = mc.name.trim();
        if name.is_empty() {
            continue;
        }
        let vr = voice_roles.iter().find(|r| voice_roles_match(name, &[], r));
        let (id, tier, voice_id) = if let Some(r) = vr {
            (r.id.clone(), normalize_tier(&r.tier, "B"), Some(r.id.clone()))
        } else {
            let cid = new_char_id(book_id, name);
            (cid.clone(), guess_tier_from_role(&mc.role), Some(cid))
        };
        if kb.characters.iter().any(|c| c.id == id || c.name == name) {
            continue;
        }
        let mut apps: Vec<usize> = kb
            .chapters
            .values()
            .filter(|ch| ch.characters_mentioned.iter().any(|n| n.trim() == name))
            .map(|ch| ch.chapter_index)
            .collect();
        if apps.is_empty() {
            apps.push(mc.first_chapter.min(mc.last_chapter));
        }
        apps.sort_unstable();
        apps.dedup();
        let first_ch = apps.first().copied().unwrap_or(mc.first_chapter);
        let last_app = apps.last().copied().unwrap_or(mc.last_chapter).max(mc.last_chapter.min(apps.last().copied().unwrap_or(mc.last_chapter)));
        let p = CharacterProfile {
            id: id.clone(),
            name: name.to_string(),
            tier,
            gender: vr.map(|r| r.gender.clone()).unwrap_or_default(),
            age_group: vr.map(|r| r.age_group.clone()).unwrap_or_default(),
            personality: vr.map(|r| r.personality.clone()).unwrap_or_default(),
            role: mc.role.clone(),
            status: mc.status.clone(),
            first_chapter: first_ch,
            last_chapter: last_app,
            last_seen_chapter: last_app,
            appearance_chapters: apps,
            voice_id,
            updated_at: now_iso(),
            ..CharacterProfile::default()
        };
        push_snapshot(&mut histories, &p, first_ch, "migration");
        kb.characters.push(p);
    }

    for vr in &voice_roles {
        if kb.characters.iter().any(|c| c.id == vr.id || voice_roles_match(&c.name, &c.aliases, vr)) {
            if let Some(c) = kb.characters.iter_mut().find(|c| c.id != vr.id && voice_roles_match(&c.name, &c.aliases, vr)) {
                c.voice_id = Some(vr.id.clone());
                c.gender = if c.gender.is_empty() { vr.gender.clone() } else { c.gender.clone() };
                c.age_group = if c.age_group.is_empty() { vr.age_group.clone() } else { c.age_group.clone() };
            }
            continue;
        }
        let is_gen = is_generic_name(&vr.name) || vr.tier == "C";
        let mut dlg = vr.dialogue_chapters.clone();
        dlg.sort_unstable();
        dlg.dedup();
        let first_ch = if dlg.is_empty() { vr.first_chapter } else { *dlg.first().unwrap() };
        let last_app = *dlg.last().unwrap_or(&vr.last_chapter).max(&vr.last_seen_chapter);
        let p = CharacterProfile {
            id: vr.id.clone(),
            name: vr.name.clone(),
            aliases: vr.aliases.clone(),
            tier: if is_gen { "C".to_string() } else { normalize_tier(&vr.tier, "B") },
            tier_locked: vr.locked && vr.tier != "C",
            gender: vr.gender.clone(),
            age_group: vr.age_group.clone(),
            personality: vr.personality.clone(),
            first_chapter: first_ch,
            last_chapter: last_app,
            last_seen_chapter: last_app,
            appearance_chapters: dlg.clone(),
            dialogue_chapters: dlg,
            total_lines: vr.total_lines,
            archived: vr.archived || is_gen,
            archived_reason: if is_gen {
                "群演/一次性角色".to_string()
            } else if vr.archived {
                "音色档案已归档".to_string()
            } else {
                String::new()
            },
            voice_id: Some(vr.id.clone()),
            updated_at: now_iso(),
            ..CharacterProfile::default()
        };
        push_snapshot(&mut histories, &p, first_ch, "voices_migration");
        kb.characters.push(p);
    }

    for ir in &index_roles {
        if kb.characters.iter().any(|c| voice_roles_match(&c.name, &c.aliases, ir)) {
            continue;
        }
        let cid = new_char_id(book_id, &ir.name);
        let first_ch = ir.dialogue_chapters.first().copied().unwrap_or(ir.first_chapter);
        let last_app = ir.dialogue_chapters.last().copied().unwrap_or(ir.last_chapter).max(ir.last_chapter);
        let p = CharacterProfile {
            id: cid.clone(),
            name: ir.name.clone(),
            aliases: ir.aliases.clone(),
            tier: "C".to_string(),
            gender: ir.gender.clone(),
            age_group: ir.age_group.clone(),
            personality: ir.personality.clone(),
            first_chapter: first_ch,
            last_chapter: last_app,
            last_seen_chapter: last_app,
            appearance_chapters: ir.dialogue_chapters.clone(),
            dialogue_chapters: ir.dialogue_chapters.clone(),
            total_lines: ir.total_lines,
            archived: true,
            archived_reason: "次要/未晋升角色自动归档".to_string(),
            voice_id: Some(cid),
            updated_at: now_iso(),
            ..CharacterProfile::default()
        };
        push_snapshot(&mut histories, &p, first_ch, "index_migration");
        kb.characters.push(p);
    }

    for mf in &mem.factions {
        if mf.name.trim().is_empty() || kb.factions.iter().any(|f| f.name == mf.name) {
            continue;
        }
        kb.factions.push(FactionRecord {
            id: format!("fac_{}", stable_id(&format!("{}:{}", book_id, mf.name))),
            name: mf.name.clone(),
            description: mf.description.clone(),
            first_chapter: mf.last_chapter,
            last_chapter: mf.last_chapter,
            updated_at: now_iso(),
            ..FactionRecord::default()
        });
    }
    for mc in &mem.clues {
        let label = if mc.detail.trim().is_empty() { mc.title.trim() } else { mc.detail.trim() };
        if label.is_empty() {
            continue;
        }
        let title: String = if mc.title.trim().is_empty() { label.chars().take(36).collect() } else { mc.title.clone() };
        if kb.clues.iter().any(|c| c.detail == label) {
            continue;
        }
        kb.clues.push(ClueRecord {
            id: format!("clue_{}", stable_id(&format!("{}:{}", book_id, label))),
            title,
            detail: label.to_string(),
            status: mc.status.clone(),
            first_chapter: mc.first_chapter,
            last_chapter: mc.last_chapter,
            evidence: Vec::new(),
            history: vec![ClueProgress {
                chapter_index: mc.first_chapter,
                status: mc.status.clone(),
                detail: label.to_string(),
                evidence: Vec::new(),
            }],
            updated_at: now_iso(),
        });
    }

    kb.histories = histories;
    kb.revision = 1;
    kb
}

fn recompute_auto_tier_and_archive(p: &mut CharacterProfile, current_chapter: usize) {
    if p.tier_locked || p.manual_override {
        return;
    }
    if is_generic_name(&p.name) {
        p.tier = "C".to_string();
    }
    match p.tier.as_str() {
        "C" => {
            if !is_generic_name(&p.name) && p.appearance_chapters.len() >= 3 {
                p.tier = "B".to_string();
                p.archived = false;
                p.archived_reason.clear();
            } else {
                p.archived = true;
                p.archived_reason = "群演/一次性角色".to_string();
            }
        }
        "B" => {
            if p.appearance_chapters.len() >= 10 {
                p.tier = "A".to_string();
                p.archived = false;
                p.archived_reason.clear();
            } else if current_chapter.saturating_sub(p.last_chapter) > MAX_TIER_GAP_B {
                p.archived = true;
                p.archived_reason = format!("超过 {} 章未出场自动归档", MAX_TIER_GAP_B);
            } else if p.archived_reason.contains("超过") || p.archived_reason.contains("群演") {
                p.archived = false;
                p.archived_reason.clear();
            }
        }
        _ => {}
    }
}

pub fn project_for_chapter(kb: &KnowledgeBase, max_chapter_index: usize) -> KnowledgeBase {
    let mut out = kb.clone();
    out.chapters = kb
        .chapters
        .iter()
        .filter(|(&idx, _)| idx <= max_chapter_index)
        .map(|(&k, v)| (k, v.clone()))
        .collect();

    out.main_quest = kb
        .main_quest_history
        .iter()
        .filter(|u| u.chapter_index <= max_chapter_index)
        .last()
        .map(|u| u.main_quest.clone())
        .unwrap_or_default();
    let mut stage_entries: Vec<&ChapterMemoryEntry> = out.chapters.values().collect();
    stage_entries.sort_by_key(|e| std::cmp::Reverse(e.chapter_index));
    let mut replayed_stage = String::new();
    for e in stage_entries.into_iter().take(20) {
        let line = format!("第{}章 {}：{}\n", e.chapter_index + 1, e.chapter_title, e.summary);
        if replayed_stage.chars().count() + line.chars().count() > 1200 {
            break;
        }
        replayed_stage.push_str(&line);
    }
    out.stage_summary = replayed_stage;

    let mut valid_ids: HashSet<String> = HashSet::new();
    let mut characters = Vec::new();
    let mut histories: BTreeMap<String, Vec<CharacterHistoryItem>> = BTreeMap::new();

    for ch in &kb.characters {
        if ch.first_chapter > max_chapter_index {
            continue;
        }
        let mut p = ch.clone();
        let mut apps: Vec<usize> = ch
            .appearance_chapters
            .iter()
            .copied()
            .filter(|&c| c <= max_chapter_index)
            .collect();
        apps.sort_unstable();
        apps.dedup();

        let real_last = if !apps.is_empty() {
            *apps.last().unwrap()
        } else if ch.dialogue_chapters.iter().any(|&c| c <= max_chapter_index) {
            *ch.dialogue_chapters.iter().filter(|&&c| c <= max_chapter_index).max().unwrap()
        } else {
            ch.first_chapter
        };
        p.appearance_chapters = apps;
        p.dialogue_chapters = ch
            .dialogue_chapters
            .iter()
            .copied()
            .filter(|&c| c <= max_chapter_index)
            .collect();
        p.last_chapter = real_last;
        p.last_seen_chapter = real_last;

        let mut hlist: Vec<CharacterHistoryItem> = kb
            .histories
            .get(&ch.id)
            .into_iter()
            .flatten()
            .filter(|h| item_effective_chapter(h) <= max_chapter_index)
            .cloned()
            .collect();
        hlist.sort_by_key(|h| item_effective_chapter(h));

        let mut restored_from_snapshot = false;
        if let Some(snap_item) = hlist.iter().rev().find(|h| h.kind == "snapshot") {
            if let Ok(snap) = serde_json::from_str::<ProfileSnapshot>(&snap_item.detail) {
                restored_from_snapshot = true;
                let keep_manual_archive = ch.manual_override && ch.archived != snap.archived;
                p.role = snap.role;
                p.status = snap.status;
                p.affiliation = snap.affiliation;
                p.realm = snap.realm;
                p.personality = snap.personality;
                if !snap.tier.is_empty() {
                    p.tier = if ch.tier_locked && !snap.tier_locked { ch.tier.clone() } else { snap.tier.clone() };
                }
                p.aliases = snap.aliases;
                p.tier_locked = ch.tier_locked || snap.tier_locked;
                p.manual_override = snap.manual_override || keep_manual_archive;
                p.archived = if keep_manual_archive { ch.archived } else { snap.archived };
                p.archived_reason = if p.archived { if keep_manual_archive { ch.archived_reason.clone() } else { snap.archived_reason } } else { String::new() };
            }
        }
        if !restored_from_snapshot && ch.manual_override {
            let first_manual_ch = kb
                .histories
                .get(&ch.id)
                .into_iter()
                .flatten()
                .filter(|h| h.source == "manual")
                .map(item_effective_chapter)
                .min();
            if first_manual_ch.map(|m| m <= max_chapter_index).unwrap_or(true) {
                p.manual_override = true;
            }
        }

        if !p.tier_locked && !p.manual_override {
            recompute_auto_tier_and_archive(&mut p, max_chapter_index);
        } else if p.tier == "C" && !p.manual_override {
            p.archived = true;
            if p.archived_reason.is_empty() {
                p.archived_reason = "群演/一次性角色".to_string();
            }
        }

        valid_ids.insert(p.id.clone());
        histories.insert(p.id.clone(), hlist);
        characters.push(p);
    }

    out.characters = characters;
    out.histories = histories;

    out.relationships = kb
        .relationships
        .iter()
        .filter(|r| {
            r.first_chapter <= max_chapter_index
                && valid_ids.contains(&r.from_character_id)
                && valid_ids.contains(&r.to_character_id)
        })
        .map(|r| {
            let mut rel = r.clone();
            rel.history.retain(|h| h.chapter_index <= max_chapter_index);
            if let Some(last) = rel.history.last() {
                rel.relation_type = last.relation_type.clone();
                rel.description = last.description.clone();
                rel.polarity = last.polarity.clone();
                rel.last_chapter = last.chapter_index;
            } else {
                rel.last_chapter = rel.first_chapter;
            }
            rel.evidence.retain(|e| e.chapter_index <= max_chapter_index);
            rel
        })
        .collect();

    out.events = kb
        .events
        .iter()
        .filter(|e| e.first_chapter <= max_chapter_index)
        .filter_map(|e| {
            let mut ev = e.clone();
            ev.evidence.retain(|evid| evid.chapter_index <= max_chapter_index);
            if !e.evidence.is_empty() && ev.evidence.is_empty() {
                return None;
            }
            let latest_evidence_ch = ev.evidence.iter().map(|evid| evid.chapter_index).max();
            ev.last_chapter = match latest_evidence_ch {
                Some(mx) if e.last_chapter > max_chapter_index => mx,
                _ => e.last_chapter.min(max_chapter_index),
            };
            ev.participants.retain(|p| valid_ids.contains(&p.character_id));
            if ev.participants.is_empty() && !e.participants.is_empty() {
                return None;
            }
            Some(ev)
        })
        .collect();

    out.factions = kb
        .factions
        .iter()
        .filter(|f| f.first_chapter <= max_chapter_index)
        .map(|f| {
            let mut fc = f.clone();
            fc.last_chapter = fc.last_chapter.min(max_chapter_index);
            fc.members.retain(|m| {
                kb.characters
                    .iter()
                    .find(|c| &c.name == m || c.aliases.contains(m))
                    .map(|c| valid_ids.contains(&c.id))
                    .unwrap_or(true)
            });
            fc.evidence.retain(|e| e.chapter_index <= max_chapter_index);
            fc
        })
        .collect();

    out.clues = kb
        .clues
        .iter()
        .filter(|c| c.first_chapter <= max_chapter_index)
        .filter_map(|c| {
            let mut cl = c.clone();
            cl.history.retain(|h| h.chapter_index <= max_chapter_index);
            if cl.history.is_empty() && c.first_chapter > max_chapter_index {
                return None;
            }
            if let Some(last) = cl.history.last() {
                cl.status = last.status.clone();
                cl.detail = last.detail.clone();
                cl.last_chapter = last.chapter_index;
            } else {
                cl.last_chapter = cl.first_chapter;
            }
            cl.evidence.retain(|e| e.chapter_index <= max_chapter_index);
            Some(cl)
        })
        .collect();

    out.changes.retain(|c| c.chapter_index <= max_chapter_index);
    out.conflicts.retain(|c| c.chapter_index <= max_chapter_index);
    out
}

fn profile_matches_query(p: &CharacterProfile, q: &str) -> bool {
    let qn = norm_name(q);
    if qn.is_empty() {
        return true;
    }
    norm_name(&p.name).contains(&qn)
        || p.aliases.iter().any(|a| norm_name(a).contains(&qn))
        || norm_name(&p.role).contains(&qn)
}

pub fn list_characters(
    storage: &Storage,
    book_id: &str,
    current_chapter: usize,
    filter: Option<&str>,
    query: Option<&str>,
    sort_by: Option<&str>,
) -> CharacterListResponse {
    let kb = load_knowledge(storage, book_id);
    let proj = project_for_chapter(&kb, current_chapter);
    let voice_roles = load_voice_roles(storage, book_id);

    let mut counts = CharacterTierCounts::default();
    for p in &proj.characters {
        if p.archived {
            counts.archived += 1;
        } else {
            counts.active += 1;
            match p.tier.as_str() {
                "S" => counts.s += 1,
                "A" => counts.a += 1,
                "B" => counts.b += 1,
                "C" => counts.c += 1,
                _ => {}
            }
        }
    }

    let f = filter.map(str::trim).unwrap_or("").to_string();
    let q = query.unwrap_or("");
    let mut items: Vec<CharacterListItem> = proj
        .characters
        .iter()
        .filter(|p| match f.as_str() {
            "" | "active" => !p.archived,
            "S" => p.tier == "S",
            "A" => p.tier == "A",
            "B" => p.tier == "B",
            "C" => p.tier == "C",
            "archived" => p.archived,
            "all" => true,
            other => p.tier.eq_ignore_ascii_case(other),
        })
        .filter(|p| profile_matches_query(p, q))
        .map(|p| {
            let last_app = p.last_chapter.min(current_chapter);
            let mentioned = p.appearance_chapters.contains(&current_chapter);
            let vr = find_voice_role_for_profile(&voice_roles, p);
            let recent_text = if last_app == current_chapter {
                "本章出场".to_string()
            } else {
                format!("{} 章前出场", current_chapter.saturating_sub(last_app))
            };
            let (has_voice, voice_summary) = if let Some(r) = vr {
                let tname = template_display_name(&r.voice_template);
                let mut desc = if !tname.is_empty() {
                    tname
                } else if !r.voice.is_empty() {
                    r.voice
                        .replace("zh-CN-", "")
                        .replace("Neural", "")
                } else {
                    "已配置音色".to_string()
                };
                if r.locked {
                    desc.push_str(" · 已锁定");
                }
                (true, desc)
            } else if p.voice_id.is_some() {
                (true, "已关联音色档案".to_string())
            } else {
                (false, "未配置专属音色".to_string())
            };
            CharacterListItem {
                profile: p.clone(),
                last_appearance: last_app,
                appearance_distance: current_chapter.saturating_sub(last_app),
                recent_text,
                has_voice,
                voice_summary,
                mentioned_in_current: mentioned,
            }
        })
        .collect();

    let mode = sort_by.map(str::trim).unwrap_or("");
    items.sort_by(|a, b| match mode {
        "tier" => tier_rank(&a.profile.tier)
            .cmp(&tier_rank(&b.profile.tier))
            .then_with(|| b.last_appearance.cmp(&a.last_appearance))
            .then_with(|| b.profile.appearance_chapters.len().cmp(&a.profile.appearance_chapters.len()))
            .then_with(|| a.profile.name.cmp(&b.profile.name)),
        "name" => a.profile.name.cmp(&b.profile.name),
        _ => b
            .mentioned_in_current
            .cmp(&a.mentioned_in_current)
            .then_with(|| b.last_appearance.cmp(&a.last_appearance))
            .then_with(|| tier_rank(&a.profile.tier).cmp(&tier_rank(&b.profile.tier)))
            .then_with(|| b.profile.appearance_chapters.len().cmp(&a.profile.appearance_chapters.len()))
            .then_with(|| a.profile.name.cmp(&b.profile.name)),
    });

    let total = items.len();
    CharacterListResponse {
        characters: items,
        total,
        counts,
        current_chapter,
    }
}

pub fn find_character_id(kb: &KnowledgeBase, name_or_alias: &str, max_chapter: usize) -> Option<String> {
    let target = norm_name(name_or_alias);
    if is_pronoun_or_noise(name_or_alias) || target.is_empty() {
        return None;
    }
    kb.characters
        .iter()
        .find(|c| c.first_chapter <= max_chapter && norm_name(&c.name) == target)
        .map(|c| c.id.clone())
        .or_else(|| {
            kb.characters
                .iter()
                .find(|c| {
                    c.first_chapter <= max_chapter && c.aliases.iter().any(|a| norm_name(a) == target)
                })
                .map(|c| c.id.clone())
        })
}

pub fn get_character_detail(
    storage: &Storage,
    book_id: &str,
    character_id: &str,
    current_chapter: usize,
) -> Result<CharacterDetailResponse, String> {
    let kb = load_knowledge(storage, book_id);
    let proj = project_for_chapter(&kb, current_chapter);
    let profile = proj
        .characters
        .iter()
        .find(|c| c.id == character_id || (character_id.trim() == c.name.trim()))
        .cloned()
        .ok_or_else(|| "未找到该人物（或该人物在当前阅读进度后尚未登场）".to_string())?;

    let mut timeline: Vec<CharacterHistoryItem> = proj
        .histories
        .get(&profile.id)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|h| h.kind != "snapshot" && item_effective_chapter(h) <= current_chapter)
        .collect();
    timeline.sort_by(|a, b| b.chapter_index.cmp(&a.chapter_index).then_with(|| b.created_at.cmp(&a.created_at)));

    let mut events: Vec<StoryEvent> = proj
        .events
        .iter()
        .filter(|e| {
            e.participants.iter().any(|p| {
                p.character_id == profile.id
                    || p.character_name == profile.name
                    || profile.aliases.contains(&p.character_name)
            })
        })
        .cloned()
        .collect();
    events.sort_by(|a, b| {
        importance_rank(&a.importance)
            .cmp(&importance_rank(&b.importance))
            .reverse()
            .then_with(|| b.last_chapter.cmp(&a.last_chapter))
    });

    let mut relationships = Vec::new();
    let mut related_map: HashMap<String, CharacterBrief> = HashMap::new();
    for rel in &proj.relationships {
        let is_from = rel.from_character_id == profile.id;
        let is_to = rel.to_character_id == profile.id;
        if !is_from && !is_to {
            continue;
        }
        let other_id = if is_from { &rel.to_character_id } else { &rel.from_character_id };
        let Some(other) = proj.characters.iter().find(|c| &c.id == other_id) else {
            continue;
        };
        let direction = if is_from && is_to {
            "both"
        } else if is_from {
            if rel.directed { "out" } else { "both" }
        } else if rel.directed {
            "in"
        } else {
            "both"
        };
        relationships.push(RelationshipEdgeView {
            relationship: rel.clone(),
            other_character_id: other.id.clone(),
            other_character_name: other.name.clone(),
            other_tier: other.tier.clone(),
            direction: direction.to_string(),
        });
        related_map.entry(other.id.clone()).or_insert_with(|| CharacterBrief {
            id: other.id.clone(),
            name: other.name.clone(),
            tier: other.tier.clone(),
            role: other.role.clone(),
        });
    }

    // 补充共同出场较多的相关人物
    let mut co_counts: Vec<(usize, &CharacterProfile)> = Vec::new();
    for c in &proj.characters {
        if c.id == profile.id {
            continue;
        }
        let common = profile
            .appearance_chapters
            .iter()
            .filter(|ch| c.appearance_chapters.contains(ch))
            .count();
        if common > 0 {
            co_counts.push((common, c));
        }
    }
    co_counts.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.last_chapter.cmp(&a.1.last_chapter)));
    for (_, c) in co_counts.into_iter().take(8) {
        related_map.entry(c.id.clone()).or_insert_with(|| CharacterBrief {
            id: c.id.clone(),
            name: c.name.clone(),
            tier: c.tier.clone(),
            role: c.role.clone(),
        });
    }
    let mut related_characters: Vec<CharacterBrief> = related_map.into_values().collect();
    related_characters.sort_by(|a, b| tier_rank(&a.tier).cmp(&tier_rank(&b.tier)));
    related_characters.truncate(8);

    let state_at_chapter = CharacterStateSnapshot {
        chapter_index: current_chapter,
        role: profile.role.clone(),
        status: profile.status.clone(),
        affiliation: profile.affiliation.clone(),
        realm: profile.realm.clone(),
        personality: profile.personality.clone(),
        summary: format!("{} · {}", profile.role, profile.status)
            .trim_matches(' ')
            .trim_matches('·')
            .trim()
            .to_string(),
    };

    let voice_roles = load_voice_roles(storage, book_id);
    let voice = find_voice_role_for_profile(&voice_roles, &profile).map(|r| {
        let tname = template_display_name(&r.voice_template);
        VoiceProfileView {
            character_id: r.id.clone(),
            voice: r.voice.clone(),
            voice_template: r.voice_template.clone(),
            pitch: r.pitch,
            rate: r.rate,
            locked: r.locked,
            template_name: tname,
        }
    });

    Ok(CharacterDetailResponse {
        profile,
        timeline,
        events,
        relationships,
        state_at_chapter,
        voice,
        related_characters,
    })
}

pub fn update_character(
    storage: &Storage,
    req: &UpdateCharacterRequest,
) -> Result<CharacterDetailResponse, String> {
    validate_book_id_simple(&req.book_id)?;
    let mut updated_id = req.character_id.clone();
    let mut old_name: Option<String> = None;
    let mut eff_ch_for_snap = 0usize;
    let mut affects_speaker_identity = false;
    update_knowledge(storage, &req.book_id, |kb| {
        let pos = kb
            .characters
            .iter()
            .position(|c| c.id == req.character_id)
            .ok_or_else(|| "未找到该人物".to_string())?;
        let before = kb.characters[pos].clone();
        old_name = Some(before.name.clone());
        let mut after = before.clone();
        if let Some(ref name) = req.name {
            let n = name.trim();
            if !n.is_empty() {
                after.name = n.to_string();
            }
        }
        if let Some(ref aliases) = req.aliases {
            after.aliases = aliases
                .iter()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty() && s != &after.name)
                .collect();
        }

        // Effective progress chapter: use caller's current reading chapter when given so
        // the manual edit takes effect right away at the user's current reading progress.
        let latest_known = latest_relevant_chapter(kb);
        eff_ch_for_snap = req
            .current_chapter
            .unwrap_or(latest_known)
            .max(after.appearance_chapters.last().copied().unwrap_or(after.first_chapter));

        let mut is_promoted_from_archive_or_c = false;
        if let Some(ref tier) = req.tier {
            let t = normalize_tier(tier, &after.tier);
            after.tier = t.clone();
            if req.tier_locked.is_some() {
                after.tier_locked = req.tier_locked.unwrap_or(false);
            } else if after.tier != before.tier {
                after.tier_locked = true;
            }
            if req.archived.is_none() {
                if t == "C" {
                    after.archived = true;
                    after.archived_reason = "手动设为 C 级群演归档".to_string();
                } else if after.archived {
                    after.archived = false;
                    after.archived_reason.clear();
                    is_promoted_from_archive_or_c = true;
                } else if t != "C" && before.tier == "C" {
                    is_promoted_from_archive_or_c = true;
                }
            } else if req.archived == Some(false) && t != "C" && (before.archived || before.tier == "C") {
                is_promoted_from_archive_or_c = true;
            }
        } else if let Some(tl) = req.tier_locked {
            after.tier_locked = tl;
        }

        if let Some(arch) = req.archived {
            let was_archived = after.archived;
            after.archived = arch;
            after.archived_reason = if arch { "手动归档".to_string() } else { String::new() };
            // If user explicitly un-archives a C-tier character without specifying a new tier,
            // promote to B (and lock) so auto rules don't immediately archive them again.
            if !arch && after.tier == "C" {
                after.tier = "B".to_string();
                after.tier_locked = true;
            }
            if was_archived && !arch {
                is_promoted_from_archive_or_c = true;
            }
        }

        // If user changed role/status/name manually, protect manual status against AI overwrites.
        if req.status.is_some() || req.role.is_some() || req.name.is_some() {
            after.manual_override = true;
        }
        if is_promoted_from_archive_or_c {
            after.manual_override = true;
        }
        after.updated_at = now_iso();
        affects_speaker_identity = after.tier != before.tier
            || after.archived != before.archived
            || after.name != before.name
            || (req.aliases.is_some() && after.aliases != before.aliases);
        let ch_idx = after
            .appearance_chapters
            .last()
            .copied()
            .unwrap_or(after.first_chapter);
        kb.characters[pos] = after.clone();
        updated_id = after.id.clone();

        kb.histories.entry(after.id.clone()).or_default().push(make_history_item(
            eff_ch_for_snap,
            "manual",
            if is_promoted_from_archive_or_c { format!("手动调出角色 · {}", after.name) } else { format!("手动编辑档案 · {}", after.name) },
            format!("等级 {}，身份 {}，状态 {}", after.tier, after.role, after.status),
            "manual",
            Vec::new(),
            None,
        ));
        push_snapshot_with_eff(&mut kb.histories, &after, ch_idx, eff_ch_for_snap, "manual");

        let change = MemoryChange {
            id: format!("chg_{}", stable_id(&format!("manual:{}:{}", after.id, now_iso()))),
            book_id: req.book_id.clone(),
            kind: "manual_edit".to_string(),
            entity_type: "character".to_string(),
            entity_id: after.id.clone(),
            entity_label: after.name.clone(),
            summary: if is_promoted_from_archive_or_c {
                format!("调出角色「{}」为 {} 级活跃角色", after.name, after.tier)
            } else {
                format!("手动修改人物档案（等级 {}）", after.tier)
            },
            chapter_index: ch_idx,
            source: "manual".to_string(),
            evidence: Vec::new(),
            status: "applied".to_string(),
            before_json: serde_json::to_string(&before).unwrap_or_default(),
            after_json: serde_json::to_string(&after).unwrap_or_default(),
            created_at: now_iso(),
            reverted_at: String::new(),
        };
        kb.changes.insert(0, change);
        Ok(())
    })?;

    // Sync voices.json (create if missing so brought-out characters always get a real voice profile)
    // and immediately update cached chapter annotations + mark for AI reanalysis on next listen.
    let kb_now = load_knowledge(storage, &req.book_id);
    if let Some(p) = kb_now.characters.iter().find(|c| c.id == updated_id) {
        let narrator = narrator_voice_from_settings(storage);
        let _ = crate::tts::roles::sync::upsert_profile_in_voices_json(storage, &req.book_id, p, &narrator);
        let _ = crate::tts::roles::sync::sync_character_to_chapter_caches(
            storage,
            &req.book_id,
            p,
            old_name.as_deref(),
            affects_speaker_identity,
        );
    }

    get_character_detail(
        storage,
        &req.book_id,
        &updated_id,
        req.current_chapter.unwrap_or(eff_ch_for_snap),
    )
}
fn validate_book_id_simple(book_id: &str) -> Result<(), String> {
    crate::storage::validate_book_id(book_id)
}

fn latest_relevant_chapter(kb: &KnowledgeBase) -> usize {
    kb.chapters
        .keys()
        .next_back()
        .copied()
        .unwrap_or_else(|| {
            kb.characters
                .iter()
                .flat_map(|c| c.appearance_chapters.iter().copied().chain(std::iter::once(c.last_chapter)))
                .max()
                .unwrap_or(0)
        })
}

fn save_voice_roles_sync<F>(
    storage: &Storage,
    book_id: &str,
    f: F,
) -> Result<(), String>
where
    F: FnOnce(&mut Vec<serde_json::Value>) -> Result<(), String>,
{
    let dir = storage.book_tts_roles_dir(book_id)?;
    fs::create_dir_all(&dir).map_err(|e| format!("创建配音目录失败: {e}"))?;
    let path = dir.join("voices.json");
    let mut root: serde_json::Value = fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_else(|| serde_json::json!({ "version": 1, "characters": [] }));
    if !root.get("characters").map(|c| c.is_array()).unwrap_or(false) {
        root["characters"] = serde_json::json!([]);
    }
    let mut arr = root["characters"].as_array().cloned().unwrap_or_default();
    f(&mut arr)?;
    root["characters"] = serde_json::Value::Array(arr);
    storage.write_json_atomic_public(&path, &root)
}

pub fn merge_characters(
    storage: &Storage,
    req: &MergeCharactersRequest,
) -> Result<CharacterDetailResponse, String> {
    validate_book_id_simple(&req.book_id)?;
    if req.source_character_id.trim() == req.target_character_id.trim() {
        return Err("不能将人物合并到自身".to_string());
    }
    let mut target_id = req.target_character_id.clone();
    update_knowledge(storage, &req.book_id, |kb| {
        let src_pos = kb
            .characters
            .iter()
            .position(|c| c.id == req.source_character_id)
            .ok_or_else(|| "未找到源人物".to_string())?;
        let tgt_pos = kb
            .characters
            .iter()
            .position(|c| c.id == req.target_character_id)
            .ok_or_else(|| "未找到目标人物".to_string())?;
        let source = kb.characters[src_pos].clone();
        let before_target = kb.characters[tgt_pos].clone();
        let mut target = before_target.clone();

        push_unique_string_bounded(&mut target.aliases, &source.name, 20);
        for al in &source.aliases {
            push_unique_string_bounded(&mut target.aliases, al, 20);
        }
        for &ch in &source.appearance_chapters {
            push_unique_sorted_usize(&mut target.appearance_chapters, ch);
        }
        for &ch in &source.dialogue_chapters {
            push_unique_sorted_usize(&mut target.dialogue_chapters, ch);
        }
        target.appearance_chapters.sort_unstable();
        target.dialogue_chapters.sort_unstable();
        target.first_chapter = target.first_chapter.min(source.first_chapter);
        target.last_chapter = target.last_chapter.max(source.last_chapter);
        target.last_seen_chapter = target.last_seen_chapter.max(source.last_seen_chapter);
        target.total_lines += source.total_lines;
        if !source.locked_voice_guard() {
            target.tier = if tier_rank(&source.tier) < tier_rank(&target.tier) {
                source.tier.clone()
            } else {
                target.tier.clone()
            };
        }
        if target.voice_id.is_none() {
            target.voice_id = source.voice_id.clone();
        }
        target.updated_at = now_iso();

        // 合并 timeline
        let mut t_hist = kb.histories.remove(&source.id).unwrap_or_default();
        let target_hist = kb.histories.entry(target.id.clone()).or_default();
        t_hist.retain(|h| h.kind != "snapshot");
        target_hist.extend(t_hist);
        target_hist.push(make_history_item(
            target.last_chapter,
            "merge",
            "合并同名/同身份人物",
            format!("已将「{}」合并进「{}」", source.name, target.name),
            "manual",
            Vec::new(),
            None,
        ));
        let eff_ch = target.last_chapter.max(latest_relevant_chapter(kb));
        push_snapshot_with_eff(&mut kb.histories, &target, target.last_chapter, eff_ch, "manual");

        kb.characters.remove(src_pos);
        let tgt_now = kb.characters.iter().position(|c| c.id == target.id).unwrap();
        kb.characters[tgt_now] = target.clone();
        target_id = target.id.clone();

        // 重映射事件参与者与关系
        for ev in kb.events.iter_mut() {
            let mut has_target = ev.participants.iter().any(|p| p.character_id == target.id);
            let mut i = 0;
            while i < ev.participants.len() {
                if ev.participants[i].character_id == source.id {
                    if has_target {
                        ev.participants.remove(i);
                        continue;
                    } else {
                        ev.participants[i].character_id = target.id.clone();
                        ev.participants[i].character_name = target.name.clone();
                        has_target = true;
                    }
                }
                i += 1;
            }
        }
        let mut new_rels: Vec<RelationshipRecord> = Vec::new();
        for mut rel in kb.relationships.drain(..) {
            if rel.from_character_id == source.id {
                rel.from_character_id = target.id.clone();
            }
            if rel.to_character_id == source.id {
                rel.to_character_id = target.id.clone();
            }
            if rel.from_character_id == rel.to_character_id {
                continue;
            }
            if let Some(existing) = new_rels.iter_mut().find(|r| {
                r.from_character_id == rel.from_character_id
                    && r.to_character_id == rel.to_character_id
                    && r.relation_type == rel.relation_type
            }) {
                existing.history.extend(rel.history.drain(..));
                existing.history.sort_by_key(|h| h.chapter_index);
                existing.last_chapter = existing.last_chapter.max(rel.last_chapter);
            } else {
                new_rels.push(rel);
            }
        }
        kb.relationships = new_rels;

        kb.changes.insert(
            0,
            MemoryChange {
                id: format!("chg_{}", stable_id(&format!("merge:{}:{}", source.id, target.id))),
                book_id: req.book_id.clone(),
                kind: "merge".to_string(),
                entity_type: "character".to_string(),
                entity_id: target.id.clone(),
                entity_label: target.name.clone(),
                summary: format!("合并人物「{}」到「{}」", source.name, target.name),
                chapter_index: target.last_chapter,
                source: "manual".to_string(),
                evidence: Vec::new(),
                status: "applied".to_string(),
                before_json: serde_json::to_string(&before_target).unwrap_or_default(),
                after_json: serde_json::to_string(&target).unwrap_or_default(),
                created_at: now_iso(),
                reverted_at: String::new(),
            },
        );
        Ok(())
    })?;

    // 同步 voices.json：删除 source id，加入 source 名字到 target aliases
    let kb_now = load_knowledge(storage, &req.book_id);
    if let Some(t) = kb_now.characters.iter().find(|c| c.id == target_id).cloned() {
        let src_kb = load_knowledge(storage, &req.book_id);
        let src_names: Vec<String> = {
            let _ = src_kb;
            vec![t.name.clone()]
        };
        let _ = src_names;
        let _ = save_voice_roles_sync(storage, &req.book_id, |arr| {
            arr.retain(|item| {
                item.get("id").and_then(|v| v.as_str()).unwrap_or("") != req.source_character_id
            });
            for item in arr.iter_mut() {
                if item.get("id").and_then(|v| v.as_str()).unwrap_or("") == t.id {
                    item["aliases"] = serde_json::json!(t.aliases);
                    item["tier"] = serde_json::json!(t.tier);
                    item["name"] = serde_json::json!(t.name);
                }
            }
            Ok(())
        });
    }

    get_character_detail(
        storage,
        &req.book_id,
        &target_id,
        latest_relevant_chapter(&kb_now),
    )
}

trait VoiceLockGuard {
    fn locked_voice_guard(&self) -> bool;
}
impl VoiceLockGuard for CharacterProfile {
    fn locked_voice_guard(&self) -> bool {
        self.tier_locked || self.manual_override
    }
}

pub fn list_events(
    storage: &Storage,
    book_id: &str,
    current_chapter: usize,
    character_id: Option<&str>,
    query: Option<&str>,
) -> EventListResponse {
    let kb = load_knowledge(storage, book_id);
    let proj = project_for_chapter(&kb, current_chapter);
    let q = query.unwrap_or("").trim().to_lowercase();
    let cid = character_id.unwrap_or("").trim();

    let mut events: Vec<StoryEvent> = proj
        .events
        .into_iter()
        .filter(|e| {
            if cid.is_empty() {
                return true;
            }
            e.participants.iter().any(|p| p.character_id == cid || p.character_name == cid)
                || proj.characters.iter().any(|c| {
                    c.id == cid
                        && e.participants.iter().any(|p| {
                            p.character_name == c.name || c.aliases.contains(&p.character_name)
                        })
                })
        })
        .filter(|e| {
            if q.is_empty() {
                return true;
            }
            e.title.to_lowercase().contains(&q)
                || e.summary.to_lowercase().contains(&q)
                || e.participants.iter().any(|p| p.character_name.to_lowercase().contains(&q) || p.action.to_lowercase().contains(&q))
        })
        .collect();
    events.sort_by(|a, b| {
        importance_rank(&a.importance)
            .cmp(&importance_rank(&b.importance))
            .reverse()
            .then_with(|| b.last_chapter.cmp(&a.last_chapter))
            .then_with(|| b.first_chapter.cmp(&a.first_chapter))
    });
    let mut chapters_covered: Vec<usize> = events.iter().map(|e| e.last_chapter).collect();
    chapters_covered.sort_unstable();
    chapters_covered.dedup();
    let total = events.len();
    EventListResponse {
        events,
        total,
        chapters_covered,
    }
}

pub fn get_relationship_graph(
    storage: &Storage,
    book_id: &str,
    current_chapter: usize,
    center_character_id: Option<&str>,
    depth: usize,
    include_archived: bool,
) -> RelationshipGraphResponse {
    let kb = load_knowledge(storage, book_id);
    let proj = project_for_chapter(&kb, current_chapter);
    let d = depth.clamp(1, 2);

    let center_owned: Option<String> = center_character_id
        .filter(|s| !s.trim().is_empty())
        .and_then(|cid| {
            proj.characters
                .iter()
                .find(|c| c.id == cid || c.name == cid)
                .map(|c| c.id.clone())
        });

    let mut selected_ids: Vec<String> = Vec::new();
    let mut in_selected: HashSet<String> = HashSet::new();

    if let Some(ref root_id) = center_owned {
        let mut visited: HashSet<String> = HashSet::new();
        let mut q: VecDeque<(String, usize)> = VecDeque::new();
        visited.insert(root_id.clone());
        q.push_back((root_id.clone(), 0));
        while let Some((cur, dist)) = q.pop_front() {
            if in_selected.len() >= 60 {
                break;
            }
            if !in_selected.contains(&cur) {
                selected_ids.push(cur.clone());
                in_selected.insert(cur.clone());
            }
            if dist >= d {
                continue;
            }
            for rel in &proj.relationships {
                let next = if rel.from_character_id == cur {
                    Some(&rel.to_character_id)
                } else if rel.to_character_id == cur {
                    Some(&rel.from_character_id)
                } else {
                    None
                };
                if let Some(nid) = next {
                    if !visited.contains(nid) {
                        let keep = proj
                            .characters
                            .iter()
                            .find(|c| &c.id == nid)
                            .map(|c| include_archived || !c.archived || &c.id == root_id)
                            .unwrap_or(false);
                        if keep {
                            visited.insert(nid.clone());
                            q.push_back((nid.clone(), dist + 1));
                        }
                    }
                }
            }
        }
    } else {
        let mut pool: Vec<&CharacterProfile> = proj
            .characters
            .iter()
            .filter(|c| include_archived || !c.archived)
            .collect();
        pool.sort_by(|a, b| {
            tier_rank(&a.tier)
                .cmp(&tier_rank(&b.tier))
                .then_with(|| b.appearance_chapters.len().cmp(&a.appearance_chapters.len()))
                .then_with(|| b.last_chapter.cmp(&a.last_chapter))
        });
        // 优先挑有边连接的核心人物
        for p in pool {
            if selected_ids.len() >= 40 {
                break;
            }
            let has_edge = proj.relationships.iter().any(|r| {
                r.from_character_id == p.id || r.to_character_id == p.id
            });
            if has_edge || selected_ids.is_empty() {
                selected_ids.push(p.id.clone());
                in_selected.insert(p.id.clone());
            }
        }
        for p in proj.characters.iter().filter(|c| include_archived || !c.archived) {
            if selected_ids.len() >= 40 {
                break;
            }
            if in_selected.insert(p.id.clone()) {
                selected_ids.push(p.id.clone());
            }
        }
    }

    let nodes: Vec<GraphNode> = selected_ids
        .iter()
        .filter_map(|id| proj.characters.iter().find(|c| &c.id == id))
        .map(|c| GraphNode {
            id: c.id.clone(),
            label: c.name.clone(),
            tier: c.tier.clone(),
            role: c.role.clone(),
            archived: c.archived,
            chapter_count: c.appearance_chapters.len(),
            is_focus: center_owned.as_deref() == Some(c.id.as_str()),
        })
        .collect();

    let edges: Vec<GraphEdge> = proj
        .relationships
        .iter()
        .filter(|r| in_selected.contains(&r.from_character_id) && in_selected.contains(&r.to_character_id))
        .map(|r| {
            let strength = (r.history.len().min(5) as i32).max(1);
            GraphEdge {
                id: r.id.clone(),
                source: r.from_character_id.clone(),
                target: r.to_character_id.clone(),
                label: r.relation_type.clone(),
                polarity: normalize_polarity(&r.polarity),
                directed: r.directed,
                strength,
                first_chapter: r.first_chapter,
                last_chapter: r.last_chapter,
                event_id: r.evidence.first().map(|_| None).flatten(),
            }
        })
        .collect();

    RelationshipGraphResponse {
        nodes,
        edges,
        current_chapter,
    }
}

pub fn list_changes(storage: &Storage, book_id: &str, current_chapter: usize) -> MemoryChangeListResponse {
    let kb = load_knowledge(storage, book_id);
    let proj = project_for_chapter(&kb, current_chapter);
    let mut changes = kb.changes.clone();
    changes.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    changes.truncate(120);
    let mut conflicts = kb.conflicts.clone();
    conflicts.retain(|c| c.chapter_index <= current_chapter);
    conflicts.sort_by(|a, b| a.resolved.cmp(&b.resolved).then_with(|| b.created_at.cmp(&a.created_at)));
    let _ = proj;
    MemoryChangeListResponse { changes, conflicts }
}

pub fn revert_change(storage: &Storage, book_id: &str, change_id: &str) -> Result<(), String> {
    validate_book_id_simple(book_id)?;
    update_knowledge(storage, book_id, |kb| {
        let pos = kb
            .changes
            .iter()
            .position(|c| c.id == change_id)
            .ok_or_else(|| "未找到该变更记录".to_string())?;
        let change = kb.changes[pos].clone();
        if change.status != "applied" {
            return Err("该变更已被撤销或未生效，无法重复撤销".to_string());
        }
        if change.source == "manual" {
            return Err("手动修改的记录不支持一键撤销（可直接再次编辑）".to_string());
        }
        match change.entity_type.as_str() {
            "character" => {
                if let Some(cur) = kb.characters.iter().find(|c| c.id == change.entity_id) {
                    if cur.manual_override || cur.tier_locked {
                        return Err("该人物已被手动锁定，不能覆盖手动设置；请先解锁后再撤销".to_string());
                    }
                }
                if change.before_json.trim().is_empty() || change.before_json.trim() == "null" {
                    kb.characters.retain(|c| c.id != change.entity_id);
                } else if let Ok(before_p) = serde_json::from_str::<CharacterProfile>(&change.before_json) {
                    if let Some(slot) = kb.characters.iter_mut().find(|c| c.id == change.entity_id) {
                        *slot = before_p.clone();
                    } else {
                        kb.characters.push(before_p.clone());
                    }
                    let eff_ch = change.chapter_index.max(latest_relevant_chapter(kb));
                    push_snapshot_with_eff(&mut kb.histories, &before_p, change.chapter_index, eff_ch, "revert");
                    let mut hist_item = make_history_item(
                        change.chapter_index,
                        "revert",
                        format!("撤销变更：{}", change.summary),
                        snapshot_detail(&before_p),
                        "revert",
                        Vec::new(),
                        None,
                    );
                    hist_item.effective_chapter = Some(eff_ch);
                    kb.histories.entry(before_p.id.clone()).or_default().push(hist_item);
                }
            }
            "relationship" => {
                if change.before_json.trim().is_empty() || change.before_json.trim() == "null" {
                    kb.relationships.retain(|r| r.id != change.entity_id);
                } else if let Ok(before_r) = serde_json::from_str::<RelationshipRecord>(&change.before_json) {
                    if let Some(slot) = kb.relationships.iter_mut().find(|r| r.id == change.entity_id) {
                        *slot = before_r;
                    } else {
                        kb.relationships.push(before_r);
                    }
                }
            }
            "event" => {
                if change.before_json.trim().is_empty() || change.before_json.trim() == "null" {
                    kb.events.retain(|e| e.id != change.entity_id);
                } else if let Ok(before_e) = serde_json::from_str::<StoryEvent>(&change.before_json) {
                    if let Some(slot) = kb.events.iter_mut().find(|e| e.id == change.entity_id) {
                        *slot = before_e;
                    } else {
                        kb.events.push(before_e);
                    }
                }
            }
            "clue" => {
                if change.before_json.trim().is_empty() || change.before_json.trim() == "null" {
                    kb.clues.retain(|c| c.id != change.entity_id);
                } else if let Ok(before_c) = serde_json::from_str::<ClueRecord>(&change.before_json) {
                    if let Some(slot) = kb.clues.iter_mut().find(|c| c.id == change.entity_id) {
                        *slot = before_c;
                    } else {
                        kb.clues.push(before_c);
                    }
                }
            }
            "faction" => {
                if change.before_json.trim().is_empty() || change.before_json.trim() == "null" {
                    kb.factions.retain(|f| f.id != change.entity_id);
                } else if let Ok(before_f) = serde_json::from_str::<FactionRecord>(&change.before_json) {
                    if let Some(slot) = kb.factions.iter_mut().find(|f| f.id == change.entity_id) {
                        *slot = before_f;
                    } else {
                        kb.factions.push(before_f);
                    }
                }
            }
            _ => {
                return Err("该类型的变更暂不支持一键撤销".to_string());
            }
        }
        kb.changes[pos].status = "reverted".to_string();
        kb.changes[pos].reverted_at = now_iso();
        Ok(())
    })
}

pub fn resolve_conflict(storage: &Storage, book_id: &str, conflict_id: &str, accept: bool) -> Result<(), String> {
    validate_book_id_simple(book_id)?;
    update_knowledge(storage, book_id, |kb| {
        let pos = kb
            .conflicts
            .iter()
            .position(|c| c.id == conflict_id)
            .ok_or_else(|| "未找到该冲突".to_string())?;
        let conflict = kb.conflicts[pos].clone();
        kb.conflicts[pos].resolved = true;
        if !accept || conflict.change_id.is_empty() {
            // 忽略时也把关联的待处理变更标记为 ignored，避免残留 pending 状态
            if let Some(ch) = kb.changes.iter_mut().find(|c| c.id == conflict.change_id) {
                if ch.status == "pending" {
                    ch.status = "ignored".to_string();
                }
            }
            return Ok(());
        }
        if let Some(ch_pos) = kb.changes.iter().position(|c| c.id == conflict.change_id) {
            let ch = kb.changes[ch_pos].clone();
            if ch.status == "pending" {
                apply_serialized_change(kb, &ch);
                kb.changes[ch_pos].status = "applied".to_string();
            }
        } else if !conflict.change_id.is_empty() {
            // 未关联 change_id 时，冲突本身若来自某条被拦截的变更（已存 after_json）则直接应用
            apply_conflict_inline(kb, &conflict);
        }
        Ok(())
    })
}

fn apply_serialized_change(kb: &mut KnowledgeBase, ch: &MemoryChange) {
    if ch.after_json.trim().is_empty() {
        return;
    }
    match ch.entity_type.as_str() {
        "character" => {
            if let Ok(p) = serde_json::from_str::<CharacterProfile>(&ch.after_json) {
                if let Some(slot) = kb.characters.iter_mut().find(|c| c.id == p.id) {
                    *slot = p.clone();
                } else {
                    kb.characters.push(p.clone());
                }
                let eff_ch = ch.chapter_index.max(latest_relevant_chapter(kb));
                push_snapshot_with_eff(&mut kb.histories, &p, ch.chapter_index, eff_ch, "resolve_conflict");
                let mut hist_item = make_history_item(
                    ch.chapter_index,
                    "conflict_applied",
                    format!("采纳变更：{}", ch.summary),
                    snapshot_detail(&p),
                    "resolve_conflict",
                    ch.evidence.clone(),
                    None,
                );
                hist_item.effective_chapter = Some(eff_ch);
                kb.histories.entry(p.id.clone()).or_default().push(hist_item);
            }
        }
        "relationship" => {
            if let Ok(r) = serde_json::from_str::<RelationshipRecord>(&ch.after_json) {
                if let Some(slot) = kb.relationships.iter_mut().find(|x| x.id == r.id) {
                    *slot = r;
                } else {
                    kb.relationships.push(r);
                }
            }
        }
        "event" => {
            if let Ok(e) = serde_json::from_str::<StoryEvent>(&ch.after_json) {
                if let Some(slot) = kb.events.iter_mut().find(|x| x.id == e.id) {
                    *slot = e;
                } else {
                    kb.events.push(e);
                }
            }
        }
        "clue" => {
            if let Ok(c) = serde_json::from_str::<ClueRecord>(&ch.after_json) {
                if let Some(slot) = kb.clues.iter_mut().find(|x| x.id == c.id) {
                    *slot = c;
                } else {
                    kb.clues.push(c);
                }
            }
        }
        _ => {}
    }
}

fn apply_conflict_inline(kb: &mut KnowledgeBase, conflict: &MemoryConflict) {
    if conflict.entity_type == "character" && !conflict.entity_id.is_empty() {
        if let Some(p) = kb.characters.iter_mut().find(|c| c.id == conflict.entity_id) {
            if !p.tier_locked && !p.manual_override && !conflict.description.trim().is_empty() {
                p.status = conflict.description.clone();
            }
        }
    }
}

fn normalize_gender(raw: &str) -> String {
    let s = raw.trim().to_lowercase();
    if s == "male" || s.contains("男") {
        "male".to_string()
    } else if s == "female" || s.contains("女") {
        "female".to_string()
    } else {
        "unknown".to_string()
    }
}

fn normalize_age_group(raw: &str) -> String {
    let s = raw.trim().to_lowercase();
    if s.contains("child") || s.contains("孩童") || s.contains("儿童") || s.contains("幼") {
        "child".to_string()
    } else if s == "teen" || s == "youth" || s.contains("少年") || s.contains("少女") {
        "youth".to_string()
    } else if s.contains("young") || s.contains("青年") {
        "young_adult".to_string()
    } else if s.contains("middle") || s.contains("中年") || s.contains("adult") {
        "middle_aged".to_string()
    } else if s.contains("elder") || s.contains("old") || s.contains("老") || s.contains("老年") {
        "elder".to_string()
    } else {
        "unknown".to_string()
    }
}

fn sync_memory_entry(
    storage: &Storage,
    book_id: &str,
    extraction: &ChapterExtraction,
    mentioned: &[String],
    chars: &[CharacterProfile],
) {
    let entry = ChapterMemoryEntry {
        chapter_index: extraction.chapter_index,
        chapter_title: extraction.chapter_title.clone(),
        summary: extraction.summary.clone(),
        key_events: extraction.key_events.clone(),
        characters_mentioned: mentioned.to_vec(),
        updated_at: now_iso(),
    };
    let main_q = extraction.main_quest_update.clone();
    let ex_chars: Vec<ExtractedCharacter> = extraction.characters.clone();
    let ex_factions = extraction.factions.clone();
    let ex_clues = extraction.clues.clone();
    let char_snapshot: Vec<CharacterProfile> = chars.to_vec();

    let _ = storage.update_book_ai_memory_if(
        book_id,
        || true,
        |mem| {
            mem.chapters.insert(extraction.chapter_index, entry.clone());
            let _ = &main_q;
            for ec in &ex_chars {
                if ec.is_generic || is_pronoun_or_noise(&ec.name) {
                    continue;
                }
                if let Some(mc) = mem.characters.iter_mut().find(|m| m.name == ec.name.trim()) {
                    if !ec.role.trim().is_empty() {
                        mc.role = ec.role.clone();
                    }
                    if !ec.status.trim().is_empty() {
                        mc.status = ec.status.clone();
                    }
                    mc.last_chapter = mc.last_chapter.max(extraction.chapter_index);
                } else {
                    mem.characters.push(MemoryCharacter {
                        name: ec.name.trim().to_string(),
                        aliases: ec.aliases.clone(),
                        role: ec.role.clone(),
                        status: ec.status.clone(),
                        first_chapter: extraction.chapter_index,
                        last_chapter: extraction.chapter_index,
                    });
                }
            }
            for mf in &ex_factions {
                if mf.name.trim().is_empty() {
                    continue;
                }
                if let Some(existing) = mem.factions.iter_mut().find(|f| f.name == mf.name.trim()) {
                    if !mf.description.trim().is_empty() {
                        existing.description = mf.description.clone();
                    }
                    existing.last_chapter = existing.last_chapter.max(extraction.chapter_index);
                } else {
                    mem.factions.push(MemoryFaction {
                        name: mf.name.trim().to_string(),
                        description: mf.description.clone(),
                        last_chapter: extraction.chapter_index,
                    });
                }
            }
            for clue in &ex_clues {
                let det = if clue.detail.trim().is_empty() { clue.title.trim() } else { clue.detail.trim() };
                if det.is_empty() || mem.clues.iter().any(|c| c.detail == det || c.title == clue.title.trim()) {
                    continue;
                }
                mem.clues.push(MemoryClue {
                    title: if clue.title.trim().is_empty() { det.chars().take(36).collect() } else { clue.title.trim().to_string() },
                    detail: det.to_string(),
                    status: if clue.status.trim().is_empty() { "未解".to_string() } else { clue.status.clone() },
                    first_chapter: extraction.chapter_index,
                    last_chapter: extraction.chapter_index,
                });
            }
            let _ = char_snapshot;
            let mut recent: Vec<&ChapterMemoryEntry> = mem
                .chapters
                .values()
                .filter(|e| e.chapter_index <= extraction.chapter_index)
                .collect();
            recent.sort_by_key(|e| std::cmp::Reverse(e.chapter_index));
            let mut stage = String::new();
            for e in recent.into_iter().take(20) {
                let line = format!("第{}章 {}：{}\n", e.chapter_index + 1, e.chapter_title, e.summary);
                if stage.chars().count() + line.chars().count() > 1200 {
                    break;
                }
                stage.push_str(&line);
            }
            let _ = stage;
            Ok(())
        },
    );
}

/// 同步非 generic 人物到 voices.json（新角色分配非旁白音色，已有角色未锁定时对齐等级/出场信息，不动已锁定音色）
fn sync_extraction_voices(
    storage: &Storage,
    book_id: &str,
    touched_ids: &[String],
) -> Result<(), String> {
    let kb = load_knowledge(storage, book_id);
    let narrator = narrator_voice_from_settings(storage);
    save_voice_roles_sync(storage, book_id, |arr| {
        for tid in touched_ids {
            let Some(p) = kb.characters.iter().find(|c| &c.id == tid) else { continue };
            if is_generic_name(&p.name) && p.tier == "C" {
                // 群演若已存在则确保归档，不为路人新建专属音色档案
                for item in arr.iter_mut() {
                    if item.get("id").and_then(|v| v.as_str()).unwrap_or("") == p.id
                        || item.get("name").and_then(|v| v.as_str()).unwrap_or("") == p.name
                    {
                        if let Some(o) = item.as_object_mut() {
                            o.insert("tier".into(), serde_json::json!("C"));
                            o.insert("archived".into(), serde_json::json!(true));
                        }
                    }
                }
                continue;
            }

            let pos = arr.iter().position(|item| {
                let vid = item.get("id").and_then(|v| v.as_str()).unwrap_or("");
                vid == p.id || vid == p.voice_id.as_deref().unwrap_or("") || {
                    let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("");
                    name == p.name || p.aliases.iter().any(|a| a == name)
                }
            });

            if let Some(i) = pos {
                if let Some(obj) = arr[i].as_object_mut() {
                    obj.insert("id".into(), serde_json::json!(p.id));
                    obj.insert("name".into(), serde_json::json!(p.name));
                    obj.insert("tier".into(), serde_json::json!(p.tier));
                    obj.insert("archived".into(), serde_json::json!(p.archived));
                    obj.insert("lastChapter".into(), serde_json::json!(p.last_chapter));
                    obj.insert("lastSeenChapter".into(), serde_json::json!(p.last_seen_chapter));
                    obj.insert("dialogueChapters".into(), serde_json::json!(p.dialogue_chapters));
                    obj.insert("dialogueChapterCount".into(), serde_json::json!(p.dialogue_chapters.len()));
                    obj.insert("totalLines".into(), serde_json::json!(p.total_lines));
                    if !p.aliases.is_empty() {
                        obj.insert("aliases".into(), serde_json::json!(p.aliases));
                    }
                    if p.gender != "unknown" && !p.gender.is_empty() {
                        obj.insert("gender".into(), serde_json::json!(p.gender));
                    }
                    if p.age_group != "unknown" && !p.age_group.is_empty() {
                        obj.insert("ageGroup".into(), serde_json::json!(p.age_group));
                    }
                    let is_locked = obj.get("locked").and_then(|v| v.as_bool()).unwrap_or(false);
                    let cur_voice = obj.get("voice").and_then(|v| v.as_str()).unwrap_or("");
                    if !is_locked && (cur_voice.is_empty() || cur_voice == narrator) {
                        let (tpl, voice, pitch, rate) = pick_default_voice(&p.gender, &p.age_group, &p.personality, &narrator);
                        obj.insert("voiceTemplate".into(), serde_json::json!(tpl));
                        obj.insert("voice".into(), serde_json::json!(voice));
                        obj.insert("pitch".into(), serde_json::json!(pitch));
                        obj.insert("rate".into(), serde_json::json!(rate));
                    }
                }
            } else {
                let (tpl, voice, pitch, rate) = pick_default_voice(&p.gender, &p.age_group, &p.personality, &narrator);
                arr.push(serde_json::json!({
                    "id": p.id,
                    "name": p.name,
                    "aliases": p.aliases,
                    "tier": p.tier,
                    "gender": p.gender,
                    "ageGroup": p.age_group,
                    "personality": p.personality,
                    "voiceTemplate": tpl,
                    "voice": voice,
                    "pitch": pitch,
                    "rate": rate,
                    "locked": false,
                    "archived": p.archived,
                    "firstChapter": p.first_chapter,
                    "lastChapter": p.last_chapter,
                    "dialogueChapterCount": p.dialogue_chapters.len(),
                    "totalLines": p.total_lines,
                    "lastSeenChapter": p.last_seen_chapter,
                    "dialogueChapters": p.dialogue_chapters,
                }));
            }
        }
        Ok(())
    })
}

pub fn apply_chapter_extraction(
    storage: &Storage,
    extraction: &ChapterExtraction,
) -> Result<(usize, usize, Vec<String>), String> {
    if extraction.book_id.trim().is_empty() {
        return Err("ChapterExtraction 缺少 book_id，请使用 apply_chapter_extraction_for_book".to_string());
    }
    apply_chapter_extraction_for_book(storage, &extraction.book_id, extraction)
}

pub fn apply_chapter_extraction_for_book(
    storage: &Storage,
    book_id: &str,
    extraction: &ChapterExtraction,
) -> Result<(usize, usize, Vec<String>), String> {
    validate_book_id_simple(book_id)?;
    let chapter_idx = extraction.chapter_index;
    let source_label = format!("chapter:{}", chapter_idx);
    let voice_roles = load_voice_roles(storage, book_id);
    let mut touched_ids: Vec<String> = Vec::new();
    let mut mentioned_names: Vec<String> = Vec::new();
    let mut updated_count = 0usize;
    let mut conflict_count = 0usize;

    update_knowledge(storage, book_id, |kb| {
        kb.chapters.remove(&chapter_idx);
        kb.chapters.insert(
            chapter_idx,
            ChapterMemoryEntry {
                chapter_index: chapter_idx,
                chapter_title: extraction.chapter_title.clone(),
                summary: extraction.summary.clone(),
                key_events: extraction.key_events.clone(),
                characters_mentioned: Vec::new(),
                updated_at: now_iso(),
            },
        );
        if !extraction.main_quest_update.trim().is_empty() {
            kb.main_quest = extraction.main_quest_update.clone();
            kb.main_quest_history.retain(|u| u.chapter_index != chapter_idx);
            kb.main_quest_history.push(MainQuestUpdate {
                chapter_index: chapter_idx,
                main_quest: extraction.main_quest_update.clone(),
            });
            kb.main_quest_history.sort_by_key(|u| u.chapter_index);
        }

        // 1) 按章幂等清理旧的自动派生记录（保留快照中早于本章的状态，但移除本章快照与经历再重建）
        kb.changes.retain(|c| !(c.source == source_label && c.status == "applied" && c.kind != "manual_edit"));
        for hist in kb.histories.values_mut() {
            hist.retain(|h| !(h.source == source_label && h.chapter_index == chapter_idx));
        }
        for rel in kb.relationships.iter_mut() {
            rel.history.retain(|h| !(h.chapter_index == chapter_idx && rel.evidence.iter().any(|e| e.content_hash.contains(&source_label)) || (h.chapter_index == chapter_idx && rel.first_chapter == chapter_idx)));
        }
        kb.relationships.retain(|r| !(r.first_chapter == chapter_idx && r.history.is_empty() && r.evidence.iter().any(|e| e.chapter_index == chapter_idx && e.content_hash.starts_with(&source_label))));
        for ev in kb.events.iter_mut() {
            ev.evidence.retain(|e| !(e.chapter_index == chapter_idx && e.content_hash.starts_with(&source_label)));
        }
        for cl in kb.clues.iter_mut() {
            cl.history.retain(|h| !(h.chapter_index == chapter_idx && h.evidence.iter().any(|e| e.content_hash.starts_with(&source_label))));
            if let Some(last) = cl.history.last().cloned() {
                cl.status = last.status;
                cl.detail = last.detail;
            }
        }

        // 2) 处理人物
        for ec in &extraction.characters {
            let raw_name = ec.name.trim();
            if raw_name.is_empty() || is_pronoun_or_noise(raw_name) {
                continue;
            }
            let is_gen = ec.is_generic || is_generic_name(raw_name) || normalize_tier(&ec.tier, "") == "C" && is_generic_name(raw_name);
            if !mentioned_names.contains(&raw_name.to_string()) {
                mentioned_names.push(raw_name.to_string());
            }

            let matched_pos = if is_gen {
                kb.characters.iter().position(|c| c.name == raw_name)
            } else {
                find_character_id(kb, raw_name, chapter_idx)
                    .and_then(|id| kb.characters.iter().position(|c| c.id == id))
            };

            let evidence_quotes: Vec<String> = ec.evidence_quotes.clone();
            let verified_evid: Vec<AiEvidence> = evidence_quotes
                .iter()
                .filter_map(|q| verify_quote_evidence(storage, book_id, chapter_idx, q))
                .map(|mut e| {
                    e.content_hash = source_label.clone();
                    e
                })
                .collect();

            let is_speak = ec.appearance_type.eq_ignore_ascii_case("speak")
                || ec.appearance_type.contains("对话")
                || ec.appearance_type.contains("说话")
                || !evidence_quotes.is_empty();

            let (cid, is_new, before_json) = if let Some(pos) = matched_pos {
                let before = kb.characters[pos].clone();
                (before.id.clone(), false, serde_json::to_string(&before).unwrap_or_default())
            } else {
                let id = new_char_id(book_id, raw_name);
                let init_tier = if is_gen {
                    "C".to_string()
                } else {
                    normalize_tier(&ec.tier, if is_gen { "C" } else { "B" })
                };
                let p = CharacterProfile {
                    id: id.clone(),
                    name: raw_name.to_string(),
                    aliases: ec.aliases.iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty() && s != raw_name).collect(),
                    tier: init_tier,
                    gender: normalize_gender(&ec.gender),
                    age_group: normalize_age_group(&ec.age_group),
                    personality: ec.personality.clone(),
                    role: ec.role.clone(),
                    status: ec.status.clone(),
                    affiliation: ec.affiliation.clone(),
                    realm: ec.realm.clone(),
                    attributes: ec.attributes.clone(),
                    first_chapter: chapter_idx,
                    last_chapter: chapter_idx,
                    last_seen_chapter: chapter_idx,
                    archived: is_gen,
                    archived_reason: if is_gen { "群演/一次性角色".to_string() } else { String::new() },
                    voice_id: Some(id.clone()),
                    updated_at: now_iso(),
                    ..CharacterProfile::default()
                };
                kb.characters.push(p);
                let new_pos = kb.characters.len() - 1;
                let _ = new_pos;
                (id, true, String::new())
            };

            if !touched_ids.contains(&cid) {
                touched_ids.push(cid.clone());
            }
            let pos = kb.characters.iter().position(|c| c.id == cid).unwrap();
            let p = &mut kb.characters[pos];
            push_unique_sorted_usize(&mut p.appearance_chapters, chapter_idx);
            if is_speak {
                push_unique_sorted_usize(&mut p.dialogue_chapters, chapter_idx);
                p.total_lines = p.total_lines.saturating_add(1);
            }
            p.first_chapter = p.first_chapter.min(chapter_idx);
            p.last_chapter = *p.appearance_chapters.last().unwrap_or(&chapter_idx);
            p.last_seen_chapter = p.last_chapter;

            if !p.tier_locked && !p.manual_override {
                let incoming_tier = normalize_tier(&ec.tier, "");
                if incoming_tier == "S" || (incoming_tier == "A" && tier_rank(&p.tier) > 1 && !is_gen) {
                    p.tier = incoming_tier;
                } else if is_gen {
                    p.tier = "C".to_string();
                }
                if ec.gender != "unknown" && !ec.gender.trim().is_empty() && p.gender != "male" && p.gender != "female" {
                    p.gender = normalize_gender(&ec.gender);
                } else if !is_gen && (ec.gender == "male" || ec.gender == "female") {
                    p.gender = ec.gender.clone();
                }
                if p.age_group == "unknown" || p.age_group.is_empty() {
                    p.age_group = normalize_age_group(&ec.age_group);
                }
                for pt in &ec.personality {
                    push_unique_string_bounded(&mut p.personality, pt, 8);
                }
                if p.role.is_empty() && !ec.role.trim().is_empty() {
                    p.role = ec.role.clone();
                } else if !ec.role.trim().is_empty() && !p.role.contains(&ec.role) {
                    if !p.role.is_empty() {
                        p.role.push_str(" · ");
                    }
                    p.role.push_str(ec.role.trim());
                    p.role = p.role.chars().take(60).collect();
                }
                if !ec.status.trim().is_empty() {
                    p.status = ec.status.clone();
                }
                if !ec.affiliation.trim().is_empty() {
                    p.affiliation = ec.affiliation.clone();
                }
                if !ec.realm.trim().is_empty() {
                    p.realm = ec.realm.clone();
                }
                for (k, v) in &ec.attributes {
                    if !v.trim().is_empty() {
                        p.attributes.insert(k.clone(), v.clone());
                    }
                }
                for al in &ec.aliases {
                    if al.trim() != p.name {
                        push_unique_string_bounded(&mut p.aliases, al, 12);
                    }
                }
                recompute_auto_tier_and_archive(p, chapter_idx);
            }
            p.updated_at = now_iso();
            let p_after = p.clone();

            // 若与手动锁定的人物冲突（例如 AI 想把 S 锁定主角改成 B 或改身份），记入待核对
            if (p_after.tier_locked || p_after.manual_override) && !ec.status.trim().is_empty() && p_after.status != ec.status.trim() && p_after.manual_override {
                // 手动 override 的人物不重复刷冲突，仅在有明显身份冲突时记录
            }
            if p_after.tier_locked {
                let ai_t = normalize_tier(&ec.tier, "");
                if !ai_t.is_empty() && ai_t != p_after.tier {
                    let chg = MemoryChange {
                        id: format!("chg_{}", stable_id(&format!("lock-tier:{}:{}:{}", cid, chapter_idx, ai_t))),
                        book_id: book_id.to_string(),
                        kind: "tier_suggestion".to_string(),
                        entity_type: "character".to_string(),
                        entity_id: cid.clone(),
                        entity_label: p_after.name.clone(),
                        summary: format!("AI 建议将「{}」等级调整为 {}（当前手动锁定为 {}）", p_after.name, ai_t, p_after.tier),
                        chapter_index: chapter_idx,
                        source: source_label.clone(),
                        evidence: verified_evid.clone(),
                        status: "pending".to_string(),
                        before_json: before_json.clone(),
                        after_json: serde_json::to_string(&p_after).unwrap_or_default(),
                        created_at: now_iso(),
                        reverted_at: String::new(),
                    };
                    if !kb.changes.iter().any(|c| c.id == chg.id) {
                        kb.conflicts.push(MemoryConflict {
                            id: format!("conf_{}", chg.id),
                            entity_type: "character".to_string(),
                            entity_id: cid.clone(),
                            entity_label: p_after.name.clone(),
                            description: chg.summary.clone(),
                            chapter_index: chapter_idx,
                            change_id: chg.id.clone(),
                            evidence: verified_evid.clone(),
                            created_at: now_iso(),
                            resolved: false,
                        });
                        kb.changes.insert(0, chg);
                        conflict_count += 1;
                    }
                }
            }

            let histories = kb.histories.entry(cid.clone()).or_default();
            if is_new {
                histories.push(make_history_item(
                    chapter_idx,
                    "appearance",
                    format!("首次出场 · {}", chapter_idx + 1),
                    if extraction.summary.is_empty() { ec.timeline_summary.clone() } else { format!("{}：{}", extraction.chapter_title, ec.timeline_summary) },
                    &source_label,
                    verified_evid.clone(),
                    None,
                ));
            } else if !ec.timeline_summary.trim().is_empty() {
                histories.push(make_history_item(
                    chapter_idx,
                    "event",
                    format!("第{}章经历", chapter_idx + 1),
                    ec.timeline_summary.clone(),
                    &source_label,
                    verified_evid.clone(),
                    None,
                ));
            }
            push_snapshot(&mut kb.histories, &p_after, chapter_idx, &source_label);

            let after_json = serde_json::to_string(&p_after).unwrap_or_default();
            if before_json != after_json && !p_after.tier_locked {
                kb.changes.push(MemoryChange {
                    id: format!("chg_{}", stable_id(&format!("extract:{}:{}:{}", cid, chapter_idx, after_json.len()))),
                    book_id: book_id.to_string(),
                    kind: if is_new { "create".to_string() } else { "update".to_string() },
                    entity_type: "character".to_string(),
                    entity_id: cid.clone(),
                    entity_label: p_after.name.clone(),
                    summary: format!("{}「{}」档案（{}级）", if is_new { "收录人物" } else { "更新人物" }, p_after.name, p_after.tier),
                    chapter_index: chapter_idx,
                    source: source_label.clone(),
                    evidence: verified_evid,
                    status: "applied".to_string(),
                    before_json,
                    after_json,
                    created_at: now_iso(),
                    reverted_at: String::new(),
                });
                updated_count += 1;
            }
        }

        // 3) 关系合并
        for er in &extraction.relationships {
            let from_id = find_character_id(kb, &er.from_name, chapter_idx);
            let to_id = find_character_id(kb, &er.to_name, chapter_idx);
            let (Some(fid), Some(tid)) = (from_id, to_id) else { continue };
            if fid == tid || er.relation_type.trim().is_empty() {
                continue;
            }
            let evid = verify_quote_evidence(storage, book_id, chapter_idx, &er.quote)
                .into_iter()
                .map(|mut e| {
                    e.content_hash = source_label.clone();
                    e
                })
                .collect::<Vec<_>>();
            let polarity = normalize_polarity(&er.polarity);
            let pair_match = |r: &RelationshipRecord| {
                if er.directed {
                    r.from_character_id == fid && r.to_character_id == tid
                } else {
                    (r.from_character_id == fid && r.to_character_id == tid)
                        || (r.from_character_id == tid && r.to_character_id == fid)
                }
            };
            if let Some(existing) = kb.relationships.iter_mut().find(|r| pair_match(r)) {
                let already_this_chapter = existing.history.iter().any(|h| h.chapter_index == chapter_idx && h.relation_type == er.relation_type);
                if !already_this_chapter {
                    if existing.relation_type != er.relation_type && existing.polarity != polarity && !existing.evidence.is_empty() {
                        // 时序变化：自动追加 history，不覆盖历史
                    }
                    existing.history.push(RelationshipChange {
                        chapter_index: chapter_idx,
                        relation_type: er.relation_type.clone(),
                        description: er.description.clone(),
                        polarity: polarity.clone(),
                        evidence: evid.clone(),
                    });
                    existing.history.sort_by_key(|h| h.chapter_index);
                }
                existing.relation_type = er.relation_type.clone();
                existing.description = er.description.clone();
                existing.polarity = polarity;
                existing.last_chapter = chapter_idx.max(existing.last_chapter);
                existing.updated_at = now_iso();
                for e in evid {
                    existing.evidence.push(e);
                }
                if existing.evidence.len() > 30 {
                    let drop_n = existing.evidence.len() - 30;
                    existing.evidence.drain(0..drop_n);
                }
            } else {
                let rel = RelationshipRecord {
                    id: format!("rel_{}", stable_id(&format!("{}:{}:{}:{}", book_id, fid, tid, er.relation_type))),
                    from_character_id: fid,
                    to_character_id: tid,
                    relation_type: er.relation_type.clone(),
                    description: er.description.clone(),
                    polarity,
                    directed: er.directed,
                    first_chapter: chapter_idx,
                    last_chapter: chapter_idx,
                    history: vec![RelationshipChange {
                        chapter_index: chapter_idx,
                        relation_type: er.relation_type.clone(),
                        description: er.description.clone(),
                        polarity: normalize_polarity(&er.polarity),
                        evidence: evid.clone(),
                    }],
                    evidence: evid,
                    updated_at: now_iso(),
                };
                kb.relationships.push(rel);
                updated_count += 1;
            }
        }

        // 4) 大事件合并
        for ee in &extraction.events {
            if ee.title.trim().is_empty() || (!ee.is_major && normalize_importance(&ee.importance) == "C") {
                continue;
            }
            let evid: Vec<AiEvidence> = ee
                .quotes
                .iter()
                .filter_map(|q| verify_quote_evidence(storage, book_id, chapter_idx, q))
                .map(|mut e| {
                    e.content_hash = source_label.clone();
                    e
                })
                .collect();
            let mut parts: Vec<CharacterEventRole> = Vec::new();
            for p in &ee.participants {
                let cname = p.character_name.trim();
                if cname.is_empty() {
                    continue;
                }
                let cid = find_character_id(kb, cname, chapter_idx).unwrap_or_else(|| {
                    // 事件参与但本章未单列人物卡：先补一个人物卡
                    if is_pronoun_or_noise(cname) {
                        return String::new();
                    }
                    String::new()
                });
                let (final_id, final_name) = if cid.is_empty() {
                    if let Some(existing_c) = kb.characters.iter().find(|c| c.name == cname) {
                        (existing_c.id.clone(), existing_c.name.clone())
                    } else {
                        continue;
                    }
                } else {
                    let c = kb.characters.iter().find(|c| c.id == cid).unwrap();
                    (c.id.clone(), c.name.clone())
                };
                if !parts.iter().any(|x| x.character_id == final_id) {
                    parts.push(CharacterEventRole {
                        character_id: final_id,
                        character_name: final_name,
                        role_in_event: if p.role_in_event.trim().is_empty() { "参与者".to_string() } else { p.role_in_event.clone() },
                        action: p.action.clone(),
                        impact: p.impact.clone(),
                        outcome: String::new(),
                    });
                }
            }
            if let Some(existing) = kb.events.iter_mut().find(|e| e.title.trim() == ee.title.trim()) {
                if existing.first_chapter > chapter_idx {
                    existing.first_chapter = chapter_idx;
                }
                existing.last_chapter = existing.last_chapter.max(chapter_idx);
                existing.summary = ee.summary.clone();
                if normalize_importance(&ee.importance) != "C" {
                    existing.importance = normalize_importance(&ee.importance);
                }
                if !ee.status.trim().is_empty() {
                    existing.status = ee.status.clone();
                }
                for p in parts {
                    if let Some(old_p) = existing.participants.iter_mut().find(|x| x.character_id == p.character_id) {
                        if !p.action.trim().is_empty() {
                            old_p.action = p.action;
                        }
                        if !p.impact.trim().is_empty() {
                            old_p.impact = p.impact;
                        }
                    } else {
                        existing.participants.push(p);
                    }
                }
                for e in evid {
                    if !existing.evidence.iter().any(|x| x.quote == e.quote && x.chapter_index == e.chapter_index) {
                        existing.evidence.push(e);
                    }
                }
                existing.updated_at = now_iso();
            } else {
                let ev = StoryEvent {
                    id: format!("ev_{}", stable_id(&format!("{}:{}:{}", book_id, chapter_idx, ee.title.trim()))),
                    title: ee.title.trim().to_string(),
                    summary: ee.summary.clone(),
                    importance: if ee.importance.trim().is_empty() {
                        if ee.is_major { "A".to_string() } else { "B".to_string() }
                    } else {
                        normalize_importance(&ee.importance)
                    },
                    status: if ee.status.trim().is_empty() { "已发生".to_string() } else { ee.status.clone() },
                    first_chapter: chapter_idx,
                    last_chapter: chapter_idx,
                    participants: parts,
                    faction_names: ee.faction_names.clone(),
                    clue_titles: ee.clue_titles.clone(),
                    evidence: evid,
                    updated_at: now_iso(),
                };
                kb.events.push(ev);
                updated_count += 1;
            }
        }

        // 5) 势力与伏笔
        for ef in &extraction.factions {
            if ef.name.trim().is_empty() {
                continue;
            }
            let evid = verify_quote_evidence(storage, book_id, chapter_idx, &ef.quote).into_iter().collect::<Vec<_>>();
            if let Some(f) = kb.factions.iter_mut().find(|f| f.name == ef.name.trim()) {
                if !ef.description.trim().is_empty() {
                    f.description = ef.description.clone();
                }
                for m in &ef.member_names {
                    push_unique_string_bounded(&mut f.members, m, 50);
                }
                f.last_chapter = f.last_chapter.max(chapter_idx);
                for e in evid {
                    f.evidence.push(e);
                }
                f.updated_at = now_iso();
            } else {
                kb.factions.push(FactionRecord {
                    id: format!("fac_{}", stable_id(&format!("{}:{}", book_id, ef.name.trim()))),
                    name: ef.name.trim().to_string(),
                    description: ef.description.clone(),
                    aliases: ef.aliases.clone(),
                    members: ef.member_names.clone(),
                    first_chapter: chapter_idx,
                    last_chapter: chapter_idx,
                    evidence: evid,
                    updated_at: now_iso(),
                });
            }
        }
        for ec in &extraction.clues {
            let title = ec.title.trim();
            let detail = ec.detail.trim();
            if title.is_empty() && detail.is_empty() {
                continue;
            }
            let key = if title.is_empty() { detail } else { title };
            let evid = verify_quote_evidence(storage, book_id, chapter_idx, &ec.quote).into_iter().map(|mut e| {
                e.content_hash = source_label.clone();
                e
            }).collect::<Vec<_>>();
            let st = if ec.status.trim().is_empty() { "未解".to_string() } else { ec.status.clone() };
            if let Some(cl) = kb.clues.iter_mut().find(|c| c.title == key || c.title.contains(key) || (!key.is_empty() && c.detail.contains(key))) {
                if !cl.history.iter().any(|h| h.chapter_index == chapter_idx && h.status == st) {
                    cl.history.push(ClueProgress {
                        chapter_index: chapter_idx,
                        status: st.clone(),
                        detail: if detail.is_empty() { key.to_string() } else { detail.to_string() },
                        evidence: evid.clone(),
                    });
                }
                cl.status = st;
                if !detail.is_empty() {
                    cl.detail = detail.to_string();
                }
                cl.last_chapter = cl.last_chapter.max(chapter_idx);
                cl.evidence.extend(evid);
                cl.updated_at = now_iso();
            } else {
                kb.clues.push(ClueRecord {
                    id: format!("clue_{}", stable_id(&format!("{}:{}", book_id, key))),
                    title: key.chars().take(40).collect(),
                    detail: if detail.is_empty() { key.to_string() } else { detail.to_string() },
                    status: st.clone(),
                    first_chapter: chapter_idx,
                    last_chapter: chapter_idx,
                    history: vec![ClueProgress {
                        chapter_index: chapter_idx,
                        status: st,
                        detail: if detail.is_empty() { key.to_string() } else { detail.to_string() },
                        evidence: evid.clone(),
                    }],
                    evidence: evid,
                    updated_at: now_iso(),
                });
            }
        }

        if let Some(ch) = kb.chapters.get_mut(&chapter_idx) {
            ch.characters_mentioned = mentioned_names.clone();
        }
        let mut recent: Vec<&ChapterMemoryEntry> = kb
            .chapters
            .values()
            .filter(|e| e.chapter_index <= chapter_idx)
            .collect();
        recent.sort_by_key(|e| std::cmp::Reverse(e.chapter_index));
        let mut stage = String::new();
        for e in recent.into_iter().take(20) {
            let line = format!("第{}章 {}：{}\n", e.chapter_index + 1, e.chapter_title, e.summary);
            if stage.chars().count() + line.chars().count() > 1200 {
                break;
            }
            stage.push_str(&line);
        }
        kb.stage_summary = stage;
        kb.changes.retain(|c| c.source != "chapter:__none__");
        let _ = voice_roles;
        Ok(())
    })?;

    // 同步 memory.json 与 voices.json
    let kb_after = load_knowledge(storage, book_id);
    let touched_profiles: Vec<CharacterProfile> = kb_after
        .characters
        .iter()
        .filter(|c| touched_ids.contains(&c.id))
        .cloned()
        .collect();
    sync_memory_entry(storage, book_id, extraction, &mentioned_names, &touched_profiles);
    sync_extraction_voices(storage, book_id, &touched_ids)?;

    Ok((updated_count, conflict_count, touched_ids))
}

pub fn apply_agent_candidates(
    storage: &Storage,
    book_id: &str,
    source_label: &str,
    max_chapter_index: usize,
    candidates: &[AgentCandidateFact],
) -> Result<(Vec<String>, usize), String> {
    validate_book_id_simple(book_id)?;
    let mut applied_ids: Vec<String> = Vec::new();
    let mut conflict_count = 0usize;

    struct VerifiedCand {
        cand: AgentCandidateFact,
        evidence: AiEvidence,
    }
    let mut verified_list: Vec<VerifiedCand> = Vec::new();
    for c in candidates {
        if c.chapter_index > max_chapter_index || c.quote.trim().is_empty() {
            continue;
        }
        if let Some(mut ev) = verify_quote_evidence(storage, book_id, c.chapter_index, &c.quote) {
            if ev.chapter_index <= max_chapter_index {
                ev.content_hash = format!("{}:agent", source_label);
                verified_list.push(VerifiedCand {
                    cand: c.clone(),
                    evidence: ev,
                });
            }
        }
    }
    if verified_list.is_empty() {
        return Ok((Vec::new(), 0));
    }

    let now = now_iso();
    let source_for_hist = if source_label.trim().is_empty() {
        "agent".to_string()
    } else {
        source_label.to_string()
    };
    update_knowledge(storage, book_id, |kb| {
        for vc in &verified_list {
            let c = &vc.cand;
            let evid = vec![vc.evidence.clone()];
            let ch_idx = c.chapter_index.min(max_chapter_index);
            match c.kind.as_str() {
                "character_update" | "character" => {
                    let name = if !c.character_name.trim().is_empty() {
                        c.character_name.trim()
                    } else {
                        c.title.trim()
                    };
                    if name.is_empty() || is_pronoun_or_noise(name) {
                        continue;
                    }
                    let target_id = find_character_id(kb, name, ch_idx).unwrap_or_else(|| {
                        let id = new_char_id(book_id, name);
                        kb.characters.push(CharacterProfile {
                            id: id.clone(),
                            name: name.to_string(),
                            tier: "B".to_string(),
                            first_chapter: ch_idx,
                            last_chapter: ch_idx,
                            last_seen_chapter: ch_idx,
                            appearance_chapters: vec![ch_idx],
                            voice_id: Some(id.clone()),
                            updated_at: now.clone(),
                            ..CharacterProfile::default()
                        });
                        id
                    });

                    let pos = kb.characters.iter().position(|x| x.id == target_id).unwrap();
                    let before = kb.characters[pos].clone();
                    let detail_text = if !c.detail.trim().is_empty() {
                        c.detail.trim().to_string()
                    } else if !c.title.trim().is_empty() {
                        c.title.trim().to_string()
                    } else {
                        c.status.trim().to_string()
                    };

                    let conflict_reason = if before.manual_override {
                        Some(format!(
                            "人物「{}」已被手动修改（当前状态：{}，身份：{}），深度分析候选结论：{}",
                            before.name, before.status, before.role, detail_text
                        ))
                    } else if !before.status.trim().is_empty()
                        && !c.status.trim().is_empty()
                        && c.status.trim() != before.status.trim()
                        && is_explicit_contradiction(&before.status, c.status.trim())
                    {
                        Some(format!(
                            "「{}」状态结论存在出入：原记录「{}」，新证据指向「{}」",
                            before.name, before.status, c.status.trim()
                        ))
                    } else {
                        None
                    };

                    let mut after = before.clone();
                    if !c.status.trim().is_empty() {
                        after.status = c.status.trim().to_string();
                    }
                    if !detail_text.is_empty() {
                        after.attributes.insert("深度分析核验".to_string(), detail_text.clone());
                        if c.title.contains("身份") || c.title.contains("真实") {
                            after.role = detail_text.clone();
                        }
                    }
                    push_unique_sorted_usize(&mut after.appearance_chapters, ch_idx);
                    after.last_chapter = after.last_chapter.max(ch_idx).min(max_chapter_index);
                    after.updated_at = now.clone();
                    push_unique_sorted_usize(&mut kb.characters[pos].appearance_chapters, ch_idx);

                    let change_id = format!(
                        "chg_{}",
                        stable_id(&format!(
                            "agent:{}:{}:{}:{}:{}",
                            book_id,
                            target_id,
                            ch_idx,
                            c.status.trim(),
                            detail_text
                        ))
                    );
                    if kb.changes.iter().any(|x| {
                        x.id == change_id && (x.status == "applied" || x.status == "pending")
                    }) {
                        continue;
                    }
                    let change_id = if kb.changes.iter().any(|x| x.id == change_id) {
                        format!("{}_r{}", change_id, kb.changes.len())
                    } else {
                        change_id
                    };

                    if let Some(reason) = conflict_reason {
                        kb.changes.push(MemoryChange {
                            id: change_id.clone(),
                            book_id: book_id.to_string(),
                            kind: "agent_candidate".to_string(),
                            entity_type: "character".to_string(),
                            entity_id: target_id.clone(),
                            entity_label: before.name.clone(),
                            summary: detail_text.clone(),
                            chapter_index: ch_idx,
                            source: source_for_hist.clone(),
                            evidence: evid.clone(),
                            status: "pending".to_string(),
                            before_json: serde_json::to_string(&before).unwrap_or_default(),
                            after_json: serde_json::to_string(&after).unwrap_or_default(),
                            created_at: now.clone(),
                            reverted_at: String::new(),
                        });
                        kb.conflicts.push(MemoryConflict {
                            id: format!("conf_{}", change_id),
                            entity_type: "character".to_string(),
                            entity_id: target_id.clone(),
                            entity_label: before.name.clone(),
                            description: reason,
                            chapter_index: ch_idx,
                            change_id: change_id.clone(),
                            evidence: evid.clone(),
                            created_at: now.clone(),
                            resolved: false,
                        });
                        conflict_count += 1;
                    } else {
                        kb.characters[pos] = after.clone();
                        let eff_ch = ch_idx.max(latest_relevant_chapter(kb));
                        let mut hist_item = make_history_item(
                            ch_idx,
                            "agent",
                            if c.title.is_empty() { format!("深度分析记录 · 第{}章", ch_idx + 1) } else { c.title.clone() },
                            if detail_text.is_empty() { c.status.clone() } else { detail_text.clone() },
                            &source_for_hist,
                            evid.clone(),
                            None,
                        );
                        hist_item.effective_chapter = Some(eff_ch);
                        kb.histories.entry(target_id.clone()).or_default().push(hist_item);
                        push_snapshot_with_eff(&mut kb.histories, &after, ch_idx, eff_ch, &source_for_hist);
                        kb.changes.push(MemoryChange {
                            id: change_id.clone(),
                            book_id: book_id.to_string(),
                            kind: "agent_fact".to_string(),
                            entity_type: "character".to_string(),
                            entity_id: target_id,
                            entity_label: after.name.clone(),
                            summary: detail_text,
                            chapter_index: ch_idx,
                            source: source_for_hist.clone(),
                            evidence: evid,
                            status: "applied".to_string(),
                            before_json: serde_json::to_string(&before).unwrap_or_default(),
                            after_json: serde_json::to_string(&after).unwrap_or_default(),
                            created_at: now.clone(),
                            reverted_at: String::new(),
                        });
                        applied_ids.push(change_id);
                    }
                }
                "relationship" => {
                    let Some(fid) = find_character_id(kb, &c.character_name, ch_idx) else { continue };
                    let Some(tid) = find_character_id(kb, &c.target_name, ch_idx) else { continue };
                    if fid == tid {
                        continue;
                    }
                    let rel_type = if !c.relation_type.trim().is_empty() {
                        c.relation_type.trim().to_string()
                    } else if !c.title.trim().is_empty() {
                        c.title.trim().to_string()
                    } else {
                        "相关".to_string()
                    };
                    let polarity = normalize_polarity(&c.polarity);
                    let pair_match = |r: &RelationshipRecord| {
                        (r.from_character_id == fid && r.to_character_id == tid)
                            || (r.from_character_id == tid && r.to_character_id == fid)
                    };
                    let before_json = kb
                        .relationships
                        .iter()
                        .find(|r| pair_match(r))
                        .map(|r| serde_json::to_string(r).unwrap_or_default())
                        .unwrap_or_default();
                    let rel_after = if let Some(existing) = kb.relationships.iter_mut().find(|r| pair_match(r)) {
                        if !existing.history.iter().any(|h| h.chapter_index == ch_idx && h.description == c.detail) {
                            existing.history.push(RelationshipChange {
                                chapter_index: ch_idx,
                                relation_type: rel_type.clone(),
                                description: c.detail.clone(),
                                polarity: polarity.clone(),
                                evidence: evid.clone(),
                            });
                        }
                        existing.history.sort_by_key(|h| h.chapter_index);
                        existing.relation_type = rel_type.clone();
                        if !c.detail.is_empty() {
                            existing.description = c.detail.clone();
                        }
                        existing.polarity = polarity;
                        existing.last_chapter = existing.last_chapter.max(ch_idx);
                        for e in evid.clone() {
                            if !existing.evidence.iter().any(|x| x.id == e.id) {
                                existing.evidence.push(e);
                            }
                        }
                        existing.updated_at = now.clone();
                        existing.clone()
                    } else {
                        let rel = RelationshipRecord {
                            id: format!("rel_{}", stable_id(&format!("{}:{}:{}:{}", book_id, fid, tid, rel_type))),
                            from_character_id: fid,
                            to_character_id: tid,
                            relation_type: rel_type.clone(),
                            description: c.detail.clone(),
                            polarity: polarity.clone(),
                            directed: false,
                            first_chapter: ch_idx,
                            last_chapter: ch_idx,
                            history: vec![RelationshipChange {
                                chapter_index: ch_idx,
                                relation_type: rel_type,
                                description: c.detail.clone(),
                                polarity,
                                evidence: evid.clone(),
                            }],
                            evidence: evid.clone(),
                            updated_at: now.clone(),
                        };
                        kb.relationships.push(rel.clone());
                        rel
                    };
                    let change_id = format!(
                        "chg_{}",
                        stable_id(&format!("agentrel:{}:{}:{}", rel_after.id, ch_idx, c.detail))
                    );
                    let has_active = kb.changes.iter().any(|x| {
                        x.id == change_id && (x.status == "applied" || x.status == "pending")
                    });
                    if !has_active {
                        let change_id = if kb.changes.iter().any(|x| x.id == change_id) {
                            format!("{}_r{}", change_id, kb.changes.len())
                        } else {
                            change_id
                        };
                        kb.changes.push(MemoryChange {
                            id: change_id.clone(),
                            book_id: book_id.to_string(),
                            kind: "agent_fact".to_string(),
                            entity_type: "relationship".to_string(),
                            entity_id: rel_after.id.clone(),
                            entity_label: format!("{} 与 {}", c.character_name, c.target_name),
                            summary: format!("{}：{}", rel_after.relation_type, c.detail),
                            chapter_index: ch_idx,
                            source: source_for_hist.clone(),
                            evidence: evid,
                            status: "applied".to_string(),
                            before_json,
                            after_json: serde_json::to_string(&rel_after).unwrap_or_default(),
                            created_at: now.clone(),
                            reverted_at: String::new(),
                        });
                        applied_ids.push(change_id);
                    }
                }
                "clue" => {
                    let title = if !c.title.trim().is_empty() {
                        c.title.trim().to_string()
                    } else {
                        c.detail.chars().take(24).collect()
                    };
                    if title.is_empty() {
                        continue;
                    }
                    let detail = if !c.detail.trim().is_empty() {
                        c.detail.trim().to_string()
                    } else {
                        title.clone()
                    };
                    let st = if !c.status.trim().is_empty() {
                        c.status.trim().to_string()
                    } else {
                        "线索已确认".to_string()
                    };
                    let before_cl = kb.clues.iter().find(|cl| cl.title == title).cloned();
                    let cl_after = if let Some(existing) = kb.clues.iter_mut().find(|cl| cl.title == title) {
                        existing.detail = detail.clone();
                        existing.status = st.clone();
                        existing.last_chapter = existing.last_chapter.max(ch_idx);
                        existing.history.push(ClueProgress {
                            chapter_index: ch_idx,
                            status: st.clone(),
                            detail: detail.clone(),
                            evidence: evid.clone(),
                        });
                        existing.updated_at = now.clone();
                        existing.clone()
                    } else {
                        let cl = ClueRecord {
                            id: format!("clue_{}", stable_id(&format!("{}:{}", book_id, title))),
                            title: title.clone(),
                            detail: detail.clone(),
                            status: st.clone(),
                            first_chapter: ch_idx,
                            last_chapter: ch_idx,
                            history: vec![ClueProgress {
                                chapter_index: ch_idx,
                                status: st.clone(),
                                detail: detail.clone(),
                                evidence: evid.clone(),
                            }],
                            evidence: evid.clone(),
                            updated_at: now.clone(),
                        };
                        kb.clues.push(cl.clone());
                        cl
                    };
                    let change_id = format!(
                        "chg_{}",
                        stable_id(&format!("agentclue:{}:{}:{}", cl_after.id, ch_idx, detail))
                    );
                    if !kb.changes.iter().any(|x| x.id == change_id) {
                        kb.changes.push(MemoryChange {
                            id: change_id.clone(),
                            book_id: book_id.to_string(),
                            kind: "agent_fact".to_string(),
                            entity_type: "clue".to_string(),
                            entity_id: cl_after.id.clone(),
                            entity_label: title,
                            summary: detail,
                            chapter_index: ch_idx,
                            source: source_for_hist.clone(),
                            evidence: evid,
                            status: "applied".to_string(),
                            before_json: before_cl.map(|b| serde_json::to_string(&b).unwrap_or_default()).unwrap_or_default(),
                            after_json: serde_json::to_string(&cl_after).unwrap_or_default(),
                            created_at: now.clone(),
                            reverted_at: String::new(),
                        });
                        applied_ids.push(change_id);
                    }
                }
                "event" => {
                    let title = if !c.title.trim().is_empty() {
                        c.title.trim().to_string()
                    } else {
                        c.detail.chars().take(24).collect()
                    };
                    if title.is_empty() {
                        continue;
                    }
                    let before_ev = kb.events.iter().find(|e| e.title == title).cloned();
                    let detail = if !c.detail.trim().is_empty() { c.detail.clone() } else { c.title.clone() };
                    let ev_after = if let Some(existing) = kb.events.iter_mut().find(|e| e.title == title) {
                        if !detail.is_empty() {
                            existing.summary = detail.clone();
                        }
                        if !c.status.trim().is_empty() {
                            existing.status = c.status.clone();
                        }
                        existing.last_chapter = existing.last_chapter.max(ch_idx);
                        for e in evid.clone() {
                            if !existing.evidence.iter().any(|x| x.id == e.id) {
                                existing.evidence.push(e);
                            }
                        }
                        existing.updated_at = now.clone();
                        existing.clone()
                    } else {
                        let cid = find_character_id(kb, &c.character_name, ch_idx);
                        let mut parts = Vec::new();
                        if let Some(cid_v) = cid {
                            let cn = kb
                                .characters
                                .iter()
                                .find(|x| x.id == cid_v)
                                .map(|x| x.name.clone())
                                .unwrap_or_else(|| c.character_name.clone());
                            parts.push(CharacterEventRole {
                                character_id: cid_v,
                                character_name: cn,
                                role_in_event: "核心人物".to_string(),
                                action: detail.clone(),
                                impact: String::new(),
                                outcome: String::new(),
                            });
                        }
                        let ev = StoryEvent {
                            id: format!("ev_{}", stable_id(&format!("{}:{}:{}", book_id, ch_idx, title))),
                            title: title.clone(),
                            summary: detail.clone(),
                            importance: "A".to_string(),
                            status: if c.status.trim().is_empty() { "已发生".to_string() } else { c.status.clone() },
                            first_chapter: ch_idx,
                            last_chapter: ch_idx,
                            participants: parts,
                            evidence: evid.clone(),
                            updated_at: now.clone(),
                            ..StoryEvent::default()
                        };
                        kb.events.push(ev.clone());
                        ev
                    };
                    let change_id = format!(
                        "chg_{}",
                        stable_id(&format!("agentev:{}:{}:{}", ev_after.id, ch_idx, detail))
                    );
                    if !kb.changes.iter().any(|x| x.id == change_id) {
                        kb.changes.push(MemoryChange {
                            id: change_id.clone(),
                            book_id: book_id.to_string(),
                            kind: "agent_fact".to_string(),
                            entity_type: "event".to_string(),
                            entity_id: ev_after.id.clone(),
                            entity_label: title,
                            summary: detail,
                            chapter_index: ch_idx,
                            source: source_for_hist.clone(),
                            evidence: evid,
                            status: "applied".to_string(),
                            before_json: before_ev.map(|b| serde_json::to_string(&b).unwrap_or_default()).unwrap_or_default(),
                            after_json: serde_json::to_string(&ev_after).unwrap_or_default(),
                            created_at: now.clone(),
                            reverted_at: String::new(),
                        });
                        applied_ids.push(change_id);
                    }
                }
                _ => {}
            }
        }
        Ok(())
    })?;
    Ok((applied_ids, conflict_count))
}

fn is_explicit_contradiction(old_status: &str, new_status: &str) -> bool {
    let dead_words = ["死亡", "身亡", "陨落", "战死", "被杀", "已死", "濒死", "垂死", "命悬一线"];
    let alive_words = ["活着", "存活", "复活", "归来", "现身", "在世", "痊愈", "康复", "平安"];
    let old_dead = dead_words.iter().any(|w| old_status.contains(w));
    let new_dead = dead_words.iter().any(|w| new_status.contains(w));
    let old_alive = alive_words.iter().any(|w| old_status.contains(w));
    let new_alive = alive_words.iter().any(|w| new_status.contains(w));
    (old_dead && new_alive) || (old_alive && new_dead)
}

fn is_ignored_match_char(c: char) -> bool {
    !c.is_alphanumeric()
}

fn normalize_text_for_match(s: &str) -> String {
    s.chars()
        .filter(|&c| !is_ignored_match_char(c))
        .collect::<String>()
        .to_lowercase()
}

pub fn verify_quote_evidence(
    storage: &Storage,
    book_id: &str,
    chapter_index: usize,
    quote: &str,
) -> Option<AiEvidence> {
    let q = quote.trim();
    if q.chars().count() < 4 {
        return None;
    }
    let chapter = load_local_chapter(storage, book_id, book_id == "demo-guide", chapter_index)?;
    let nq = normalize_text_for_match(q);
    if nq.chars().count() < 4 {
        return None;
    }
    let full_text = chapter.paragraphs.join("\n");
    let norm_paragraphs: Vec<String> = chapter.paragraphs.iter().map(|p| normalize_text_for_match(p)).collect();

    for (idx, np) in norm_paragraphs.iter().enumerate() {
        if np.contains(&nq) {
            let raw_para = chapter.paragraphs[idx].trim();
            let clean_quote = locate_clean_quote(raw_para, &nq)
                .unwrap_or_else(|| q.chars().take(100).collect());
            return Some(AiEvidence {
                id: format!("ev_{}", stable_id(&format!("{}:{}:{}:{}", book_id, chapter_index, idx, nq))),
                chapter_index,
                chapter_title: chapter.title.clone(),
                paragraph_index: Some(idx),
                snippet: raw_para.chars().take(160).collect(),
                content_hash: stable_id(&full_text),
                quote: clean_quote,
            });
        }
    }

    let norm_all = normalize_text_for_match(&full_text);
    if norm_all.contains(&nq) {
        if let Some(real_quote) = locate_clean_quote(&full_text, &nq) {
            return Some(AiEvidence {
                id: format!("ev_{}", stable_id(&format!("{}:{}:all:{}", book_id, chapter_index, nq))),
                chapter_index,
                chapter_title: chapter.title.clone(),
                paragraph_index: None,
                snippet: full_text.chars().take(160).collect(),
                content_hash: stable_id(&full_text),
                quote: real_quote,
            });
        }
    }

    if nq.chars().count() >= 28 {
        let chars_q: Vec<char> = nq.chars().collect();
        let head: String = chars_q.iter().take(14).collect();
        let tail: String = chars_q.iter().rev().take(14).collect::<Vec<_>>().into_iter().rev().collect();
        for (idx, np) in norm_paragraphs.iter().enumerate() {
            if let (Some(hp), Some(tp)) = (np.find(&head), np.rfind(&tail)) {
                if hp <= tp && tp - hp <= nq.chars().count() * 3 + 20 {
                    let raw_para = chapter.paragraphs[idx].trim();
                    return Some(AiEvidence {
                        id: format!("ev_{}", stable_id(&format!("{}:{}:fuzzy:{}", book_id, chapter_index, head))),
                        chapter_index,
                        chapter_title: chapter.title.clone(),
                        paragraph_index: Some(idx),
                        snippet: raw_para.chars().take(160).collect(),
                        content_hash: stable_id(&full_text),
                        quote: raw_para.chars().take(100).collect(),
                    });
                }
            }
        }
    }
    None
}

fn locate_clean_quote(raw_para: &str, norm_q: &str) -> Option<String> {
    let raw_chars: Vec<char> = raw_para.chars().collect();
    let mut norm_positions: Vec<(usize, char)> = Vec::new();
    for (i, ch) in raw_chars.iter().enumerate() {
        if !is_ignored_match_char(*ch) {
            for lc in ch.to_lowercase() {
                norm_positions.push((i, lc));
            }
        }
    }
    let norm_str: String = norm_positions.iter().map(|(_, c)| *c).collect();
    let start = norm_str.find(norm_q)?;
    let end_norm = start + norm_q.chars().count();
    if start >= norm_positions.len() || end_norm == 0 || end_norm - 1 >= norm_positions.len() {
        return None;
    }
    let raw_start = norm_positions[start].0;
    let raw_end = norm_positions[end_norm - 1].0;
    let slice: String = raw_chars[raw_start..=raw_end].iter().collect();
    Some(slice.chars().take(120).collect())
}

pub fn build_prompt_context(
    storage: &Storage,
    book_id: &str,
    chapter_index: usize,
    chapter_text: &str,
    max_chars: usize,
) -> String {
    let kb = load_knowledge(storage, book_id);
    let proj = project_for_chapter(&kb, chapter_index);
    let mut out = String::new();
    let push_line = |out: &mut String, line: &str| {
        if max_chars > 0 && out.chars().count() + line.chars().count() + 1 > max_chars {
            return false;
        }
        out.push_str(line);
        out.push('\n');
        true
    };

    let mut chars_sorted: Vec<&CharacterProfile> = proj.characters.iter().collect();
    chars_sorted.sort_by(|a, b| {
        let a_manual = a.tier_locked || (a.manual_override && !a.archived);
        let b_manual = b.tier_locked || (b.manual_override && !b.archived);
        let a_in_text = chapter_text.contains(&a.name) || a.aliases.iter().any(|al| chapter_text.contains(al));
        let b_in_text = chapter_text.contains(&b.name) || b.aliases.iter().any(|al| chapter_text.contains(al));
        a_manual
            .cmp(&b_manual)
            .reverse()
            .then_with(|| b_in_text.cmp(&a_in_text))
            .then_with(|| b.last_chapter.cmp(&a.last_chapter))
            .then_with(|| tier_rank(&a.tier).cmp(&tier_rank(&b.tier)))
    });
    push_line(&mut out, "【已知人物档案（手动锁定/重点角色优先，其余按距离本章出场远近排序）】");
    for p in chars_sorted.into_iter().take(28) {
        let alias_part = if p.aliases.is_empty() {
            String::new()
        } else {
            format!("（别名：{}）", p.aliases.join("/"))
        };
        let last_desc = if p.last_chapter == chapter_index {
            "本章出场".to_string()
        } else {
            format!("最近出场第{}章", p.last_chapter + 1)
        };
        let line = format!(
            "- {}{}：等级 {}，身份 {}，状态 {}，性格 [{}]，{}",
            p.name,
            alias_part,
            p.tier,
            if p.role.is_empty() { "待定" } else { &p.role },
            if p.status.is_empty() { "未知" } else { &p.status },
            p.personality.join("、"),
            last_desc
        );
        if !push_line(&mut out, &line) {
            break;
        }
    }
    out
}

pub fn build_chapter_memory_context(
    storage: &Storage,
    book_id: &str,
    chapter_index: usize,
    chapter_text: &str,
    max_chars: usize,
) -> String {
    let budget = max_chars.max(400);
    let kb = load_knowledge(storage, book_id);
    let prior_max = chapter_index.saturating_sub(1);
    let proj = if chapter_index == 0 {
        let mut empty = kb.clone();
        empty.chapters.clear();
        empty.characters.retain(|c| c.first_chapter < chapter_index);
        empty
    } else {
        project_for_chapter(&kb, prior_max)
    };

    let mut out = String::new();
    let push_block = |out: &mut String, block: &str| {
        if out.chars().count() + block.chars().count() > budget {
            return false;
        }
        out.push_str(block);
        if !block.ends_with('\n') {
            out.push('\n');
        }
        true
    };

    if !proj.main_quest.trim().is_empty() {
        push_block(&mut out, &format!("【当前主线任务】{}\n", proj.main_quest.trim()));
    }
    if !proj.stage_summary.trim().is_empty() {
        push_block(&mut out, &format!("【阶段剧情总结】{}\n", proj.stage_summary.trim()));
    }

    let mut recent_keys: Vec<usize> = proj.chapters.keys().copied().collect();
    recent_keys.sort_unstable();
    let start_pos = recent_keys.len().saturating_sub(5);
    push_block(&mut out, "【最近5章剧情摘要】");
    for k in &recent_keys[start_pos..] {
        let Some(ch) = proj.chapters.get(k) else { continue };
        let events = if ch.key_events.is_empty() {
            String::new()
        } else {
            format!(
                "；关键事件：{}",
                ch.key_events.iter().take(4).cloned().collect::<Vec<_>>().join("；")
            )
        };
        let block = format!("- 第{}章 {}：{}{}\n", k + 1, ch.chapter_title, ch.summary, events);
        if !push_block(&mut out, &block) {
            break;
        }
    }

    let recent_window: Vec<usize> = (prior_max.saturating_sub(4)..=prior_max).collect();
    let mut rel_chars: Vec<&CharacterProfile> = proj
        .characters
        .iter()
        .filter(|p| {
            chapter_text.contains(&p.name)
                || p.aliases.iter().any(|a| chapter_text.contains(a))
                || p.appearance_chapters.iter().any(|c| recent_window.contains(c))
                || (!p.archived && (p.tier == "S" || p.tier == "A"))
        })
        .collect();
    rel_chars.sort_by(|a, b| {
        let a_txt = chapter_text.contains(&a.name);
        let b_txt = chapter_text.contains(&b.name);
        b_txt
            .cmp(&a_txt)
            .then_with(|| b.last_chapter.cmp(&a.last_chapter))
            .then_with(|| tier_rank(&a.tier).cmp(&tier_rank(&b.tier)))
    });
    if !rel_chars.is_empty() {
        push_block(&mut out, "【相关人物档案（已按当前阅读进度回放）】");
        for p in rel_chars.into_iter().take(20) {
            let rel_desc: Vec<String> = proj
                .relationships
                .iter()
                .filter(|r| r.from_character_id == p.id || r.to_character_id == p.id)
                .take(3)
                .map(|r| {
                    let other_id = if r.from_character_id == p.id {
                        &r.to_character_id
                    } else {
                        &r.from_character_id
                    };
                    let oname = proj
                        .characters
                        .iter()
                        .find(|c| &c.id == other_id)
                        .map(|c| c.name.clone())
                        .unwrap_or_default();
                    format!("与{}是{}", oname, r.relation_type)
                })
                .collect();
            let line = format!(
                "- {}（{}级，{}，状态：{}{}，最近出场第{}章）{}\n",
                p.name,
                p.tier,
                if p.role.is_empty() { "身份未知" } else { &p.role },
                if p.status.is_empty() { "未知" } else { &p.status },
                if p.aliases.is_empty() { String::new() } else { format!("，别名：{}", p.aliases.join("/")) },
                p.last_chapter + 1,
                if rel_desc.is_empty() { String::new() } else { format!("；关系：{}", rel_desc.join("、")) }
            );
            if !push_block(&mut out, &line) {
                break;
            }
        }
    }

    let open_clues: Vec<&ClueRecord> = proj
        .clues
        .iter()
        .filter(|c| !c.status.contains("已回收") && !c.status.contains("已解决") && !c.status.contains("已揭晓"))
        .collect();
    if !open_clues.is_empty() {
        push_block(&mut out, "【尚未回收的伏笔线索】");
        for c in open_clues.into_iter().take(10) {
            if !push_block(&mut out, &format!("- {}（{}）：{}\n", c.title, c.status, c.detail)) {
                break;
            }
        }
    }
    out
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AgentCandidateFact {
    pub kind: String,
    pub character_name: String,
    pub target_name: String,
    pub title: String,
    pub detail: String,
    pub status: String,
    pub relation_type: String,
    pub polarity: String,
    pub quote: String,
    pub chapter_index: usize,
}

#[cfg(test)]
#[path = "knowledge_tests.rs"]
mod knowledge_tests;
