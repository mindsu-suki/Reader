use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};

use std::sync::{Arc, Mutex};

use once_cell::sync::Lazy;
use serde::Deserialize;

use crate::ai::client::{chat_completion_with_timeout, extract_json_block, truncate_chars};
use crate::ai::memory::filter_memory_for_chapter;
use crate::models::{AiChatTurn, AppSettings, BookAiMemory};
use crate::storage::{validate_book_id, Storage};

use super::store::{
    build_annotations_for_assignments, chapter_content_hash, commit_chapter_assignments,
    commit_chapter_assignments_reconciled, effective_narrator_voice, load_chapter_cache,
    load_characters, load_index, save_chapter_cache, select_candidate_context,
};
use super::templates::{is_generic_role_name, normalize_age_group, normalize_emotion, normalize_gender};
use super::types::{
    compute_role_stats, ChapterAnalysisCache, RawAssignment, TtsAnalyzeChapterResponse,
    TtsAnalyzeInputPiece, TtsSegmentAnnotation,
};

pub type AiRunner = Arc<
    dyn Fn(
            Vec<AiChatTurn>,
            String,
            u32,
            f32,
            u32,
            bool,
            u64,
        ) -> Pin<Box<dyn Future<Output = Result<String, String>> + Send>>
        + Send
        + Sync,
>;

const AI_ANALYZE_TIMEOUT_SECS: u64 = 25;
const MAX_CANDIDATES: usize = 30;
const MAX_BATCH_ITEMS: usize = 110;

static BOOK_LOCKS: Lazy<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
static INFLIGHT_CANCELS: Lazy<Mutex<HashMap<String, CancelEntry>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
static CANCEL_GENERATION: AtomicU64  = AtomicU64::new(1);

struct CancelEntry {
    book_id: String,
    generation: u64,
    tx: tokio::sync::watch::Sender<bool>,
}

/// Owns one cancel registration. Dropping it removes only its own generation, so an
/// earlier request sharing the same request_id can never remove a newer registration.
pub(crate) struct CancelGuard {
    request_id: String,
    generation: u64,
    rx: tokio::sync::watch::Receiver<bool>,
}

impl CancelGuard {
    fn register(request_id: Option<&str>, book_id: &str) -> Option<Self> {
        let rid = request_id.map(str::trim).filter(|s| !s.is_empty())?;
        let (tx, rx) = tokio::sync::watch::channel(false);
        let generation = CANCEL_GENERATION.fetch_add(1, Ordering::Relaxed);
        {
            let mut map = INFLIGHT_CANCELS.lock().unwrap_or_else(|e| e.into_inner());
            map.insert(
                rid.to_string(),
                CancelEntry {
                    book_id: book_id.to_string(),
                    generation,
                    tx,
                },
            );
        }
        Some(Self {
            request_id: rid.to_string(),
            generation,
            rx,
        })
    }

    fn is_cancelled(&self) -> bool {
        *self.rx.borrow()
    }
}

impl Drop for CancelGuard {
    fn drop(&mut self) {
        let mut map = INFLIGHT_CANCELS.lock().unwrap_or_else(|e| e.into_inner());
        let owned = map
            .get(&self.request_id)
            .map(|entry| entry.generation == self.generation)
            .unwrap_or(false);
        if owned {
            map.remove(&self.request_id);
        }
    }
}

fn book_lock(book_id: &str) -> Arc<tokio::sync::Mutex<()>> {
    let mut map = BOOK_LOCKS.lock().unwrap_or_else(|e| e.into_inner());
    map.entry(book_id.to_string())
        .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
        .clone()
}

pub fn register_cancel(request_id: &str, book_id: &str) -> tokio::sync::watch::Receiver<bool> {
    let (tx, rx) = tokio::sync::watch::channel(false);
    if !request_id.trim().is_empty() {
        let generation = CANCEL_GENERATION.fetch_add(1, Ordering::Relaxed);
        let mut map = INFLIGHT_CANCELS.lock().unwrap_or_else(|e| e.into_inner());
        map.insert(
            request_id.to_string(),
            CancelEntry {
                book_id: book_id.to_string(),
                generation,
                tx,
            },
        );
    }
    rx
}

pub fn unregister_cancel(request_id: &str) {
    if !request_id.trim().is_empty() {
        let mut map = INFLIGHT_CANCELS.lock().unwrap_or_else(|e| e.into_inner());
        map.remove(request_id);
    }
}
pub fn cancel_requests(request_id: Option<&str>, book_id: Option<&str>) -> bool {
    let rid = request_id.map(str::trim).filter(|s| !s.is_empty());
    let bid = book_id.map(str::trim).filter(|s| !s.is_empty());
    if rid.is_none() && bid.is_none() {
        return false;
    }
    let map = INFLIGHT_CANCELS.lock().unwrap_or_else(|e| e.into_inner());
    let mut cancelled = false;
    // Signal senders without removing entries; each owner's CancelGuard removes its own
    // entry on exit (return, error, cancellation, or future drop). Keeping the sender alive
    // also means repeated book-level cancels remain idempotently observable.
    for (key, entry) in map.iter() {
        let hit_rid = rid.map(|r| key.as_str() == r).unwrap_or(false);
        let hit_bid = bid.map(|b| entry.book_id == b).unwrap_or(false);
        if hit_rid || hit_bid {
            let _ = entry.tx.send(true);
            cancelled = true;
        }
    }
    cancelled
}

#[cfg(test)]
pub(crate) fn inflight_cancel_count_for_test() -> usize {
    INFLIGHT_CANCELS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .len()
}

#[cfg(test)]
pub(crate) fn register_cancel_for_test(
    request_id: &str,
    book_id: &str,
) -> (CancelGuard, tokio::sync::watch::Receiver<bool>) {
    let guard = CancelGuard::register(Some(request_id), book_id).expect("non-empty request id");
    let rx = guard.rx.clone();
    (guard, rx)
}

const SPEECH_VERBS: &[&str] = &[
    "低声说道", "沉声说道", "冷冷地说道", "淡淡地说道", "轻声说道", "缓缓说道", "开口说道",
    "低声道", "轻声道", "高声道", "朗声道", "沉声道", "冷声道", "柔声道", "缓声道", "厉声道",
    "寒声道", "温声道", "悄声道", "细声道", "娇声道", "脆声道", "哑声道", "嘶声道",
    "厉声喝道", "冷笑道", "冷哼道", "嘟囔道", "嘀咕道", "回应道", "接口道", "补充道", "解释道",
    "反问道", "质问道", "追问道", "安慰道", "劝说道", "娇喝道", "怒喝道", "大喝道", "断喝道",
    "开口", "发问", "追问", "反问", "喝问", "质问", "念叨", "呢喃", "喃喃", "低语", "细语",
    "说道", "问道", "答道", "喊道", "叫道", "笑道", "怒道", "喝道", "骂道", "斥道", "叹道",
    "吼道", "说", "问", "道",
];

const NAME_PREFIX_NOISE: &[&str] = &[
    "只见", "却见", "这时", "此时", "突然", "忽然", "闻言", "随即", "紧接着",
    "一旁", "旁边", "身后", "身前", "此刻", "当下", "随后",
];

/// Extract likely speaker name from a narration fragment adjacent to a quote.
pub fn extract_speaker_from_narration(
    text: &str,
    known_names: &[String],
    prefer_end: bool,
) -> Option<(String, f32)> {
    let cleaned = text.trim();
    if cleaned.is_empty() {
        return None;
    }

    const CLAUSE_SEPARATORS: &[char] =
        &['，', ',', '。', '！', '？', '!', '?', '；', ';', '：', '“', '”', '"', '\n'];
    let clauses: Vec<&str> = cleaned
        .split(|c: char| CLAUSE_SEPARATORS.contains(&c))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();

    let verb_clause_indices: Vec<usize> = clauses
        .iter()
        .enumerate()
        .filter(|(_, c)| find_speech_verb(c, false).is_some())
        .map(|(idx, _)| idx)
        .collect();

    if let Some(&anchor) = if prefer_end {
        verb_clause_indices.last()
    } else {
        verb_clause_indices.first()
    } {
        let (start_clause, end_clause) = if prefer_end {
            (anchor.saturating_sub(1), anchor)
        } else {
            (anchor, (anchor + 1).min(clauses.len().saturating_sub(1)))
        };
        let window = clauses[start_clause..=end_clause].join("，");
        if let Some((v_start, _)) = find_speech_verb(&window, false) {
            if let Some(name) = find_known_speaker_in_window(&window, v_start, known_names) {
                return Some((name, 0.96));
            }
        }
    }

    let search_zone: String = if prefer_end {
        cleaned.chars().rev().take(50).collect::<String>().chars().rev().collect()
    } else {
        cleaned.chars().take(50).collect()
    };

    if let Some((v_start, _)) = find_speech_verb(&search_zone, prefer_end) {
        let before = &search_zone[..v_start];
        if let Some(name) = extract_name_before_verb(before) {
            return Some((name, 0.82));
        }
    }
    None
}

fn find_speech_verb(text: &str, reject_far_trailing: bool) -> Option<(usize, usize)> {
    let mut verb_hit: Option<(usize, usize)> = None;
    for v in SPEECH_VERBS {
        if v.is_empty() {
            continue;
        }
        for (idx, _) in text.match_indices(v) {
            let prefix = text[..idx].trim_end_matches(|c: char| c.is_whitespace() || c == '地');
            let negated = if v.starts_with("开口") {
                prefix.ends_with('没')
                    || prefix.ends_with("没有")
                    || prefix.ends_with("未")
                    || prefix.ends_with("不曾")
                    || prefix.ends_with("不再")
            } else {
                prefix.ends_with("没有") || prefix.ends_with("不曾")
            };
            if negated {
                continue;
            }
            let end = idx + v.len();
            if reject_far_trailing {
                let trailing = text[end..].trim_matches(|c: char| {
                    c.is_whitespace()
                        || "，,。！？!?：:；;“”\"'’）)".contains(c)
                        || c == '了'
                        || c == '着'
                });
                if trailing.chars().count() > 6 {
                    continue;
                }
            }
            if verb_hit
                .map(|(cur_idx, cur_end)| idx < cur_idx || (idx == cur_idx && end > cur_end))
                .unwrap_or(true)
            {
                verb_hit = Some((idx, end));
            }
        }
    }
    verb_hit
}

fn is_speech_preposition(c: char) -> bool {
    matches!(c, '对' | '向' | '跟' | '和' | '与' | '冲' | '朝')
}

fn find_known_speaker_in_window(
    window: &str,
    verb_start: usize,
    known_names: &[String],
) -> Option<String> {
    let mut ordered_names: Vec<&str> = known_names
        .iter()
        .map(String::as_str)
        .filter(|n| n.chars().count() >= 2 && !is_generic_role_name(n))
        .collect();
    ordered_names.sort_by_key(|n| std::cmp::Reverse(n.len()));
    ordered_names.dedup();

    // Claim non-overlapping spans so a short alias never splits a longer full name.
    let mut claimed: Vec<(usize, usize)> = Vec::new();
    let mut occurrences: Vec<(usize, usize, &str)> = Vec::new();
    for name in ordered_names {
        for (start, _) in window.match_indices(name) {
            let end = start + name.len();
            if claimed.iter().any(|(s, e)| start < *e && end > *s) {
                continue;
            }
            claimed.push((start, end));
            occurrences.push((start, end, name));
        }
    }
    occurrences.sort_by_key(|(start, _, _)| *start);

    // Prepositional structure `X 对/向/... Y 说`: the leftmost name followed by a
    // preposition before the verb is the subject X, never the object Y.
    for &(start, end, name) in &occurrences {
        if start >= verb_start {
            continue;
        }
        if window[end..]
            .trim_start()
            .chars()
            .next()
            .map(is_speech_preposition)
            .unwrap_or(false)
        {
            return Some(name.to_string());
        }
    }

    // No preposition subject: pick the known name closest to the verb, excluding
    // objects immediately preceded by a preposition (`对柳如烟说` must not pick 柳如烟).
    let mut best: Option<(usize, &str)> = None;
    for &(start, end, name) in &occurrences {
        if end > verb_start {
            continue;
        }
        let next_is_prep = window[end..]
            .trim_start()
            .chars()
            .next()
            .map(is_speech_preposition)
            .unwrap_or(false);
        let prev_is_prep = window[..start]
            .trim_end()
            .chars()
            .next_back()
            .map(is_speech_preposition)
            .unwrap_or(false);
        if next_is_prep || prev_is_prep {
            continue;
        }
        let dist = verb_start - end;
        if best.map(|(d, _)| dist < d).unwrap_or(true) {
            best = Some((dist, name));
        }
    }
    best.map(|(_, name)| name.to_string())
}

fn extract_name_before_verb(before: &str) -> Option<String> {
    // Drop trailing clause before the last comma/colon so "心中一凛，林凡" yields "林凡".
    let clause = before
        .split(|c: char| "，,：:；;".contains(c))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .last()
        .unwrap_or(before);
    // In `X 向/对/跟/和/与 Y <verb>`, `before` ends with `X 向 Y`; if a name-like
    // object follows the preposition, the subject candidate precedes the preposition.
    for (idx, ch) in clause.char_indices().rev() {
        if matches!(ch, '向' | '对' | '跟' | '和' | '与' | '冲' | '朝') {
            let after = clause[idx + ch.len_utf8()..].trim();
            let before_part = clause[..idx].trim();
            if !before_part.is_empty() && clean_name_candidate(after).is_some() {
                return extract_name_before_verb(before_part);
            }
        }
    }
    clean_name_candidate(clause)
}

fn clean_name_candidate(clause: &str) -> Option<String> {
    let trimmed = strip_trailing_modifier_words(clause);
    if trimmed.is_empty() {
        return None;
    }
    let rev: Vec<char> = trimmed
        .chars()
        .rev()
        .take_while(|c| is_name_char(*c))
        .collect();
    let mut word: String = rev.into_iter().rev().collect();
    if word.is_empty() {
        return None;
    }
    loop {
        let mut changed = false;
        for p in NAME_PREFIX_NOISE {
            if let Some(rest) = word.strip_prefix(p) {
                if rest.chars().count() >= 2
                    && !rest.starts_with("之人")
                    && !rest.starts_with("的人")
                {
                    word = rest.to_string();
                    changed = true;
                }
            }
        }
        if !changed {
            break;
        }
    }
    if word.chars().count() > 4 {
        if let Some(title) = extract_title_suffix(&word) {
            return Some(title);
        }
        word = strip_adverb_prefixes(&word);
        if word.chars().count() > 4 {
            word = word.chars().take(3).collect();
        }
    } else {
        word = strip_adverb_prefixes(&word);
    }
    if word.chars().count() < 2 || word.chars().count() > 6 {
        return None;
    }
    if matches!(word.as_str(), "他" | "她" | "它" | "其") {
        return None;
    }
    Some(word)
}

fn strip_trailing_modifier_words(mut s: &str) -> &str {
    loop {
        let trimmed = s.trim_end_matches(|c: char| {
            c.is_whitespace()
                || "。！？!?“”\"'’（）()".contains(c)
                || matches!(c, '地' | '的' | '着' | '了' | '过')
        });
        if trimmed.is_empty() {
            return trimmed;
        }
        let mut cut: Option<usize> = None;
        for w in MODIFIER_TAIL_WORDS {
            if let Some(rest) = trimmed.strip_suffix(w) {
                let next = rest.trim_end_matches(|c: char| {
                    c.is_whitespace()
                        || "。！？!?“”\"'’（）()，,：:".contains(c)
                        || matches!(c, '地' | '的' | '着' | '了' | '过')
                });
                if next.is_empty() {
                    continue;
                }
                cut = Some(rest.len());
                break;
            }
        }
        match cut {
            Some(_) => {
                // Recompute `next` on the trimmed slice for clarity and borrow safety.
                let mut trimmed = s.trim_end_matches(|c: char| {
                    c.is_whitespace()
                        || "。！？!?“”\"'’（）()".contains(c)
                        || matches!(c, '地' | '的' | '着' | '了' | '过')
                });
                for w in MODIFIER_TAIL_WORDS {
                    if let Some(rest) = trimmed.strip_suffix(w) {
                        let next = rest.trim_end_matches(|c: char| {
                            c.is_whitespace()
                                || "。！？!?“”\"'’（）()，,：:".contains(c)
                                || matches!(c, '地' | '的' | '着' | '了' | '过')
                        });
                        if !next.is_empty() {
                            trimmed = next;
                            break;
                        }
                    }
                }
                s = trimmed;
                continue;
            }
            _ => return trimmed,
        }
    }
}

const MODIFIER_TAIL_WORDS: &[&str] = &[
    "有些惊讶", "有些意外", "有些疑惑", "有些不解", "有些无奈", "有些着急", "有些兴奋",
    "有些紧张", "有些担忧", "有些犹豫", "有些恼怒", "有些不悦",
    "十分惊讶", "十分意外", "非常惊讶", "十分平静", "十分淡定", "非常平静",
    "略显惊讶", "略显疲惫", "略显无奈", "微微一愣", "微微一怔", "微微皱眉", "微微点头",
    "微微摇头", "点了点头", "摇了摇头", "皱了皱眉", "叹了口气", "笑了一声", "冷哼一声",
    "轻笑一声", "苦笑一声", "沉吟片刻", "思索片刻", "犹豫片刻", "停顿片刻", "沉默了片刻",
    "沉默片刻", "愣了一下", "怔了一下", "吓了一跳", "吃了一惊", "想了想", "深吸一口气",
    "吸了口气", "眯了眯眼", "挑了挑眉", "耸了耸肩", "摆了摆手", "挥了挥手",
    "神色复杂", "神色凝重", "神色平静", "神色淡然", "面色平静", "面色一沉", "脸色一沉",
    "脸色微变", "面不改色", "不动声色", "波澜不惊", "不疾不徐", "慢条斯理", "意味深长",
    "若有所思", "若有所悟", "心有余悸", "感慨万千", "百感交集", "一字一顿", "一字一句",
    "斩钉截铁", "义正言辞", "理直气壮", "理所当然", "不以为意", "不置可否", "不以为然",
    "不怀好意", "不冷不热", "不咸不淡", "异口同声",
    "温声", "柔声", "缓声", "慢声", "朗声", "清声", "脆声", "哑声", "嘶声", "颤声", "泣声",
    "齐声", "同声",
    "平静", "淡然", "淡淡", "冷冷", "冷然", "漠然", "淡然一笑", "微微一笑", "轻轻一笑",
    "淡淡一笑", "好奇", "疑惑", "诧异", "惊讶", "吃惊", "意外", "不解", "茫然", "错愕",
    "震惊", "惊愕", "骇然", "凛然", "肃然", "庄重", "严肃", "认真", "郑重", "谨慎", "小心",
    "小心翼翼", "轻声", "低声", "高声", "大声", "小声", "悄声", "细声", "沉声", "厉声",
    "冷声", "愤怒", "恼怒", "大怒", "暴怒", "生气", "气愤", "愤慨", "伤心", "悲伤", "难过",
    "悲痛", "哀痛", "哀伤", "凄然", "黯然", "惆怅", "失落", "沮丧", "绝望", "恐惧", "害怕",
    "惊恐", "惊慌", "慌张", "慌乱", "紧张", "焦急", "着急", "焦虑", "烦躁", "不耐烦", "不耐",
    "无奈", "无可奈何", "苦笑", "哭笑不得", "摇头", "点头", "叹息", "叹气", "感慨", "感叹",
    "赞叹", "称赞", "赞许", "欣慰", "满意", "得意", "自豪", "骄傲", "狂妄", "傲慢", "轻蔑",
    "不屑", "鄙夷", "嘲讽", "讥笑", "嘲笑", "戏谑", "调侃", "玩笑", "打趣", "笑眯眯",
    "笑呵呵", "乐呵呵", "笑嘻嘻", "怒气冲冲", "气势汹汹", "杀气腾腾", "杀意凛然", "寒声",
    "冰寒", "森然", "阴冷", "阴森", "阴恻恻", "恶狠狠", "凶巴巴", "恶声", "厉色", "正色",
    "激动", "兴奋", "振奋", "激昂", "慷慨", "热血沸腾", "心潮澎湃", "迫不及待",
    "连忙", "赶忙", "急忙", "赶紧", "慌忙", "匆匆", "匆忙", "忙不迭", "应声",
    "回答", "回应", "回复",
];

fn is_name_char(c: char) -> bool {
    ('\u{4e00}'..='\u{9fff}').contains(&c) || c.is_ascii_alphanumeric() || c == '·'
}

fn strip_adverb_prefixes(word: &str) -> String {
    const ADVERBS: &[&str] = &[
        "终于", "突然", "忽然", "连忙", "赶忙", "急忙", "慢慢", "缓缓", "轻轻", "淡淡", "冷冷", "微微",
        "轻声", "低声", "高声", "大声", "小声", "沉声", "朗声", "开口", "又", "也", "才", "就", "便",
        "却", "还", "再", "都", "并", "忙", "急", "连", "轻", "淡", "冷", "怒", "微", "苦", "笑",
        "低", "高", "沉", "柔", "缓",
    ];
    let mut s = word.to_string();
    loop {
        let mut changed = false;
        for a in ADVERBS {
            if let Some(rest) = s.strip_prefix(a) {
                if rest.chars().count() >= 2 {
                    s = rest.to_string();
                    changed = true;
                }
            }
        }
        if !changed {
            break;
        }
    }
    s
}

fn extract_title_suffix(word: &str) -> Option<String> {
    const SUFFIXES: &[&str] = &[
        "太上长老", "大长老", "二长老", "长老", "掌门", "宗主", "谷主", "楼主", "门主", "帮主",
        "真人", "仙子", "圣女", "圣子", "神子", "姑娘", "公子", "小姐", "少爷", "前辈", "师兄",
        "师姐", "师弟", "师妹", "道友", "施主", "陛下", "殿下", "太子", "王爷", "将军", "大人",
        "老板", "掌柜", "城主", "家主", "盟主", "教主", "皇帝",
    ];
    let chars: Vec<char> = word.chars().collect();
    for s in SUFFIXES {
        if word.ends_with(s) {
            let slen = s.chars().count();
            if chars.len() > slen {
                let start = chars.len().saturating_sub(slen + 2);
                let prefix: String = chars[start..chars.len() - slen].iter().collect();
                let cleaned_prefix = strip_adverb_prefixes(&prefix);
                if !cleaned_prefix.is_empty() {
                    let last_two: String = cleaned_prefix
                        .chars()
                        .rev()
                        .take(2)
                        .collect::<Vec<_>>()
                        .into_iter()
                        .rev()
                        .collect();
                    return Some(format!("{last_two}{s}"));
                }
            }
            return Some(s.to_string());
        }
    }
    None
}

fn extract_pronoun_or_title(text: &str) -> Option<String> {
    const PRONOUNS: &[&str] = &[
        "他", "她", "少年", "少女", "老者", "老人", "男子", "女子", "黑衣人", "白衣人", "店小二",
        "小二", "掌柜", "长老", "掌门", "守卫", "丫鬟", "侍女",
    ];
    for p in PRONOUNS {
        if text.contains(p) {
            return Some(p.to_string());
        }
    }
    None
}

pub fn heuristic_assignments(
    pieces: &[TtsAnalyzeInputPiece],
    characters: &[super::types::RoleCharacter],
    chapter_index: usize,
) -> Vec<RawAssignment> {
    let known_names: Vec<String> = characters
        .iter()
        .filter(|c| c.first_chapter <= chapter_index)
        .flat_map(|c| {
            let mut v = vec![c.name.clone()];
            v.extend(c.aliases.clone());
            v
        })
        .collect();

    let mut out: Vec<RawAssignment> = Vec::with_capacity(pieces.len());
    for (i, piece) in pieces.iter().enumerate() {
        if piece.kind != "dialogue" {
            out.push(RawAssignment {
                id: piece.id,
                speaker: "旁白".to_string(),
                is_generic: false,
                emotion: "neutral".to_string(),
                confidence: 1.0,
                gender: "unknown".to_string(),
                age_group: "unknown".to_string(),
                personality: Vec::new(),
                importance: String::new(),
                is_narration: true,
            });
            continue;
        }

        // Strip quotes so verbs inside quotes (e.g. “你说呢？” followed by narration) don't mislead self scan.
        let outside_quotes: String = {
            let mut s = String::new();
            let mut in_q = false;
            for ch in piece.text.chars() {
                if matches!(ch, '“' | '「' | '『' | '"') {
                    in_q = true;
                    s.push(' ');
                } else if matches!(ch, '”' | '」' | '』' | '"') {
                    in_q = false;
                    s.push(' ');
                } else if !in_q {
                    s.push(ch);
                } else {
                    s.push(' ');
                }
            }
            s
        };

        let mut found: Option<(String, f32)> = None;
        if outside_quotes.trim().len() >= 4 {
            if let Some((name, conf)) =
                extract_speaker_from_narration(&outside_quotes, &known_names, true)
            {
                found = Some((name, conf.min(0.88)));
            }
        }

        // Only inherit from *immediately* adjacent narration (no other dialogue in between);
        // and never reuse a narration cue that already followed an earlier dialogue (D N D).
        let prev_adjacent_narration: Option<&str> = if i > 0 && pieces[i - 1].kind == "narration" {
            let already_attributed =
                i >= 2 && pieces[i - 2].kind == "dialogue";
            if already_attributed {
                None
            } else {
                Some(pieces[i - 1].text.as_str())
            }
        } else {
            None
        };
        let next_adjacent_narration: Option<&str> =
            if i + 1 < pieces.len() && pieces[i + 1].kind == "narration" {
                Some(pieces[i + 1].text.as_str())
            } else {
                None
            };
        let prev_narration = prev_adjacent_narration;
        let next_narration = next_adjacent_narration;

        if found.is_none() {
            if let Some(prev) = prev_narration {
                if let Some(hit) = extract_speaker_from_narration(prev, &known_names, true) {
                    found = Some(hit);
                }
            }
        }
        if found.is_none() {
            if let Some(next) = next_narration {
                if let Some((name, _)) = extract_speaker_from_narration(next, &known_names, false) {
                    let known = known_names.iter().any(|n| n == &name);
                    found = Some((name, if known { 0.88 } else { 0.82 }));
                }
            }
        }

        let (speaker, confidence, is_generic) = match found {
            Some((name, conf)) => {
                let generic = is_generic_role_name(&name);
                (name, conf, generic)
            }
            None => {
                let pronoun_source = prev_narration
                    .into_iter()
                    .chain(next_narration.into_iter())
                    .find_map(extract_pronoun_or_title)
                    .unwrap_or_else(|| "神秘说话人".to_string());
                (pronoun_source, 0.55, true)
            }
        };

        let matched_char = characters
            .iter()
            .find(|c| c.name == speaker || c.aliases.iter().any(|a| *a == speaker));
        out.push(RawAssignment {
            id: piece.id,
            speaker: speaker.clone(),
            is_generic: is_generic || is_generic_role_name(&speaker),
            emotion: infer_local_emotion(&piece.text),
            confidence,
            gender: matched_char
                .map(|c| c.gender.clone())
                .unwrap_or_else(|| "unknown".to_string()),
            age_group: matched_char
                .map(|c| c.age_group.clone())
                .unwrap_or_else(|| "unknown".to_string()),
            personality: matched_char
                .map(|c| c.personality.clone())
                .unwrap_or_default(),
            importance: matched_char
                .map(|c| c.tier.clone())
                .unwrap_or_default(),
            is_narration: false,
        });
    }
    out
}

fn infer_local_emotion(text: &str) -> String {
    if text.contains('！') || text.contains('!') {
        if text.contains("怒") || text.contains("该死") || text.contains("滚") || text.contains("杀") {
            return "angry".to_string();
        }
        if text.contains("惊") || text.contains("怎么") || text.contains("难道") || text.contains("不可能") {
            return "surprised".to_string();
        }
    }
    if text.contains("？") || text.contains('?') {
        return "surprised".to_string();
    }
    "neutral".to_string()
}

#[derive(Debug, Deserialize, Default)]
#[serde(default)]
struct RawAiResponse {
    assignments: Vec<RawAiAssignment>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct RawAiAssignment {
    id: usize,
    speaker: String,
    is_generic: bool,
    emotion: String,
    confidence: f32,
    gender: String,
    age_group: String,
    personality: Vec<String>,
    importance: String,
    is_narration: bool,
}

fn parse_ai_assignments(text: &str) -> Result<Vec<RawAssignment>, String> {
    let json_slice = extract_json_block(text);
    let parsed_vec: Vec<RawAiAssignment> = if let Ok(obj) =
        serde_json::from_str::<RawAiResponse>(&json_slice)
    {
        obj.assignments
    } else if let Ok(arr) = serde_json::from_str::<Vec<RawAiAssignment>>(&json_slice) {
        arr
    } else {
        return Err("AI 返回的配音分析不是有效 JSON".to_string());
    };
    Ok(parsed_vec
        .into_iter()
        .map(|a| RawAssignment {
            id: a.id,
            speaker: clean_ai_speaker(&a.speaker),
            is_generic: a.is_generic,
            emotion: normalize_emotion(&a.emotion),
            confidence: a.confidence.clamp(0.0, 1.0),
            gender: normalize_gender(&a.gender),
            age_group: normalize_age_group(&a.age_group),
            personality: a.personality.into_iter().take(8).collect(),
            importance: normalize_importance(&a.importance),
            is_narration: a.is_narration,
        })
        .collect())
}

fn clean_ai_speaker(raw: &str) -> String {
    let s = raw.trim().trim_matches(|c| "\"'“”「」『』 ".contains(c));
    for suffix in ["说道", "道", "说", "问", "笑道", "答道", "喝道"] {
        if let Some(rest) = s.strip_suffix(suffix) {
            if rest.chars().count() >= 2 {
                return rest.trim().to_string();
            }
        }
    }
    s.to_string()
}

fn normalize_importance(raw: &str) -> String {
    match raw.trim().to_uppercase().as_str() {
        "S" => "S".to_string(),
        "A" => "A".to_string(),
        "B" => "B".to_string(),
        "C" => "C".to_string(),
        _ => String::new(),
    }
}

fn build_ai_prompt(
    title: &str,
    pieces: &[TtsAnalyzeInputPiece],
    local: &[RawAssignment],
    candidates: &[String],
    target_dialogue_ids: &HashSet<usize>,
    knowledge_context: &str,
    scene_memory: Option<&str>,
) -> String {
    let cand_block = if candidates.is_empty() {
        "（暂无已知人物档案）".to_string()
    } else {
        candidates.join("\n")
    };
    let mut lines = Vec::new();
    lines.push(format!("【章节标题】{title}"));
    lines.push(format!("【候选已知人物（最多{MAX_CANDIDATES}人）】\n{cand_block}"));
    lines.push("【按顺序排列的正文片段（N=旁白，D=对白，D*=疑难对白）】".to_string());

    for (idx, piece) in pieces.iter().enumerate() {
        let la = local.get(idx);
        if piece.kind == "narration" {
            let text = truncate_chars(&piece.text, 140);
            lines.push(format!("[id={}] N: {}", piece.id, text));
        } else {
            let hint = la
                .map(|l| format!("本地推测:{}（置信度{}）", l.speaker, l.confidence))
                .unwrap_or_default();
            let mark = if target_dialogue_ids.contains(&piece.id) {
                "D*"
            } else {
                "D"
            };
            lines.push(format!(
                "[id={}] {}: {} ({})",
                piece.id,
                mark,
                truncate_chars(&piece.text, 220),
                hint
            ));
        }
    }
    let kb_trimmed = knowledge_context.trim();
    if !kb_trimmed.is_empty() {
        lines.push(format!("【相关背景】\n{}", truncate_chars(kb_trimmed, 1500)));
    }
    if let Some(hint) = scene_memory.map(str::trim).filter(|s| !s.is_empty()) {
        lines.push(hint.to_string());
    }
    lines.push(
        "【任务】判断所有 D 和 D* 片段的说话人。N 片段为旁白无需输出。优先沿用正确的本地推测，重点纠正 D* 疑难对白。只输出合法 JSON。".to_string(),
    );
    lines.join("\n")
}

#[derive(Debug, Default)]
struct SceneMemory {
    recent_speakers: Vec<String>,
}

impl SceneMemory {
    const MAX_SPEAKERS: usize = 5;

    fn observe_batch(&mut self, pieces: &[TtsAnalyzeInputPiece], items: &[RawAssignment]) {
        let by_id: HashMap<usize, &RawAssignment> =
            items.iter().map(|a| (a.id, a)).collect();
        for p in pieces {
            if p.kind == "narration" {
                continue;
            }
            let Some(item) = by_id.get(&p.id) else {
                continue;
            };
            if item.is_narration {
                continue;
            }
            let clean = item.speaker.trim();
            if clean.is_empty() || clean == "旁白" {
                continue;
            }
            self.recent_speakers.push(clean.to_string());
            if self.recent_speakers.len() > Self::MAX_SPEAKERS {
                let drop_n = self.recent_speakers.len() - Self::MAX_SPEAKERS;
                self.recent_speakers.drain(0..drop_n);
            }
        }
    }

    fn prompt_hint(&self) -> Option<String> {
        if self.recent_speakers.is_empty() {
            return None;
        }
        Some(format!(
            "【场景记忆】上一批说话顺序：{}\n提示：同一场景连续对话中若未指明说话人，参考在场人物对话轮替规律判断。",
            self.recent_speakers.join(" -> ")
        ))
    }
}

fn unconsumed_prev_narration(
    pieces: &[TtsAnalyzeInputPiece],
    i: usize,
) -> Option<&TtsAnalyzeInputPiece> {
    if i > 0
        && pieces[i - 1].kind == "narration"
        && !(i >= 2 && pieces[i - 2].kind == "dialogue")
    {
        Some(&pieces[i - 1])
    } else {
        None
    }
}

const SYSTEM_PROMPT: &str = "你是小说有声书配音导演。你的任务是根据小说上下文识别对白片段的说话人和情绪，并初步评估出场人物的重要程度与声音特征。严格只输出一个 JSON 对象，不要 Markdown 代码块，不要任何额外解释。JSON 格式：{\"assignments\":[{\"id\":数字,\"speaker\":\"人物姓名或旁白\",\"isGeneric\":false,\"emotion\":\"neutral|happy|angry|sad|fear|cold|surprised|weak|whisper\",\"confidence\":0.0到1.0,\"gender\":\"male|female|unknown\",\"ageGroup\":\"child|youth|young_adult|middle_aged|elder|unknown\",\"personality\":[\"简短性格词\"],\"importance\":\"S|A|B|C\",\"isNarration\":false}]}。规则：1. speaker 用人物本名（优先使用候选已知人物的名字，不要带「说道」等后缀）；2. 店小二、守卫、路人、黑衣人等一次性无名角色将 isGeneric 设为 true；3. importance：S=核心主角团，A=重要配角/长期反派，B=阶段性配角，C=路人或一次性角色；4. 实在无法确定说话人时将 confidence 设为低于 0.5 或设为「旁白」，不要瞎编人名。";

pub struct AnalyzeContext {
    pub storage: Storage,
    pub settings: AppSettings,
    pub book_id: String,
    pub chapter_index: usize,
    pub title: String,
    pub paragraphs: Vec<String>,
    pub pieces: Vec<TtsAnalyzeInputPiece>,
    pub narrator_voice: String,
    pub preview_only: bool,
    pub force: bool,
    pub request_id: Option<String>,
    pub memory: BookAiMemory,
}

pub fn collect_all_known_names(
    dir: &std::path::Path,
    memory: &BookAiMemory,
    chapter_index: usize,
) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for c in load_characters(dir) {
        if c.first_chapter <= chapter_index {
            names.push(c.name);
            names.extend(c.aliases);
        }
    }
    for m in filter_memory_for_chapter(memory, chapter_index).characters {
        names.push(m.name);
        names.extend(m.aliases);
    }
    let mut dedup: Vec<String> = Vec::new();
    for n in names {
        if n.chars().count() < 2 || is_generic_role_name(&n) {
            continue;
        }
        if !dedup.contains(&n) {
            dedup.push(n);
        }
        if dedup.len() >= 300 {
            break;
        }
    }
    dedup
}

pub async fn run_analysis_with_runner(
    ctx: AnalyzeContext,
    runner: AiRunner,
) -> Result<TtsAnalyzeChapterResponse, String> {
    validate_book_id(&ctx.book_id)?;
    let dir = ctx.storage.book_tts_roles_dir(&ctx.book_id)?;
    std::fs::create_dir_all(dir.join("chapters"))
        .map_err(|e| format!("创建配音缓存目录失败: {e}"))?;

    let mut pieces = ctx.pieces.clone();
    pieces.sort_by_key(|p| p.id);
    pieces.dedup_by_key(|p| p.id);
    let content_hash = chapter_content_hash(&ctx.title, &ctx.paragraphs);
    let book_mutex = book_lock(&ctx.book_id);
    let narrator = effective_narrator_voice(&ctx.narrator_voice);
    let ai_model = if !ctx.settings.ai_memory_model.trim().is_empty() {
        ctx.settings.ai_memory_model.trim().to_string()
    } else {
        ctx.settings.ai_model.trim().to_string()
    };
    let ai_available = !ctx.settings.ai_base_url.trim().is_empty() && !ai_model.is_empty();

    // ---- Fast path: chapter cache hit (no AI call) ----
    {
        let _guard = book_mutex.lock().await;
        if !ctx.force {
            if let Some(cached) = load_chapter_cache(&dir, ctx.chapter_index) {
                if cached.content_hash == content_hash {
                    let cached_ids: HashSet<usize> = cached
                        .raw_assignments
                        .iter()
                        .map(|a| a.id)
                        .collect();
                    let missing_ids: Vec<usize> = pieces
                        .iter()
                        .filter(|p| !cached_ids.contains(&p.id))
                        .map(|p| p.id)
                        .collect();
                    if missing_ids.is_empty()
                        && cached.dirty_role_names.is_empty()
                        && (!ai_available || cached.unresolved_ids.is_empty())
                    {
                        let mut characters = load_characters(&dir);
                        let mut committed_now = cached.committed;
                        if !ctx.preview_only && !cached.committed {
                            characters = commit_chapter_assignments(
                                &dir,
                                ctx.chapter_index,
                                &cached.raw_assignments,
                                &narrator,
                            )?;
                            let mut updated_cache = cached.clone();
                            updated_cache.committed = true;
                            updated_cache.analyzed_at = chrono::Local::now().to_rfc3339();
                            save_chapter_cache(&dir, &updated_cache)?;
                            committed_now = true;
                        }
                        let index = load_index(&dir);
                        let mut annotations = build_annotations_for_assignments(
                            &cached.raw_assignments,
                            &characters,
                            &index,
                            ctx.chapter_index,
                            &narrator,
                        );
                        apply_piece_kinds(&pieces, &mut annotations, &narrator);
                        return Ok(TtsAnalyzeChapterResponse {
                            book_id: ctx.book_id.clone(),
                            chapter_index: ctx.chapter_index,
                            from_cache: true,
                            committed: committed_now,
                            segments: annotations,
                            stats: compute_role_stats(&characters),
                        });
                    }
                    // Partial cache (e.g. playback started mid-chapter and committed first few
                    // pieces only): fall through and analyze only the missing pieces, reusing
                    // every cached assignment so AI never sees the same line twice.
                }
            }
        }
    }

    // If force=true on an already-committed chapter and AI is not configured, reuse cached AI
    // speaker labels and only rebind voices, rather than wiping AI labels with local heuristics.
    let force_reuse_cache = ctx.force && ctx.settings.ai_base_url.trim().is_empty();
    if force_reuse_cache {
        let _guard = book_mutex.lock().await;
        if let Some(cached) = load_chapter_cache(&dir, ctx.chapter_index) {
            if cached.content_hash == content_hash {
                let characters = load_characters(&dir);
                let index = load_index(&dir);
                let mut annotations = build_annotations_for_assignments(
                    &cached.raw_assignments,
                    &characters,
                    &index,
                    ctx.chapter_index,
                    &narrator,
                );
                apply_piece_kinds(&pieces, &mut annotations, &narrator);
                return Ok(TtsAnalyzeChapterResponse {
                    book_id: ctx.book_id.clone(),
                    chapter_index: ctx.chapter_index,
                    from_cache: true,
                    committed: cached.committed,
                    segments: annotations,
                    stats: compute_role_stats(&characters),
                });
            }
        }
    }

    let known_names = {
        let _guard = book_mutex.lock().await;
        collect_all_known_names(&dir, &ctx.memory, ctx.chapter_index)
    };
    let existing_cache: Option<ChapterAnalysisCache> = if !ctx.force {
        load_chapter_cache(&dir, ctx.chapter_index)
            .filter(|c| c.content_hash == content_hash)
    } else {
        None
    };

    let chars_for_heuristic = load_characters(&dir);
    let all_local = heuristic_assignments(&pieces, &chars_for_heuristic, ctx.chapter_index);
    // Re-run narration cue extraction with the full known_names set (characters + AI memory)
    // without overriding inline/outside-quote labels that heuristic_assignments already found.
    let mut local_all = all_local.clone();
    for (i, p) in pieces.iter().enumerate() {
        if p.kind != "dialogue" {
            continue;
        }
        // Only re-check from adjacent narration if local heuristic didn't already find a cue
        // from the piece's own outside-quotes text or immediate neighbors.
        let already_confident = local_all[i].confidence >= 0.85
            && !local_all[i].is_generic
            && !is_generic_role_name(&local_all[i].speaker);
        if already_confident {
            continue;
        }
        let prev = unconsumed_prev_narration(&pieces, i);
        let next = if i + 1 < pieces.len() && pieces[i + 1].kind == "narration" {
            Some(&pieces[i + 1])
        } else {
            None
        };
        let hit = prev
            .and_then(|q| extract_speaker_from_narration(&q.text, &known_names, true))
            .or_else(|| {
                next.and_then(|q| {
                    extract_speaker_from_narration(&q.text, &known_names, false).map(|(name, _)| {
                        let known = known_names.iter().any(|n| n == &name);
                        (name, if known { 0.88 } else { 0.82 })
                    })
                })
            });
        if let Some((name, conf)) = hit {
            local_all[i].speaker = name.clone();
            local_all[i].confidence = conf;
            local_all[i].is_generic = is_generic_role_name(&name);
        }
    }

    let dirty_role_names: Vec<String> = existing_cache
        .as_ref()
        .map(|c| c.dirty_role_names.clone())
        .unwrap_or_default();
    let has_dirty_roles = !dirty_role_names.is_empty();
    // A dirty chapter was affected by a manual role promotion / tier / archive edit.
    // When actually listening (commit), re-run AI over dialogue so newly surfaced characters
    // can claim previously misassigned or unassigned lines. Preview never spends AI quota and
    // never clears dirty flags.
    let dirty_reanalyze_all = has_dirty_roles && !ctx.force;

    let cached_by_id: HashMap<usize, &RawAssignment> = existing_cache
        .as_ref()
        .map(|c| c.raw_assignments.iter().map(|a| (a.id, a)).collect())
        .unwrap_or_default();

    let mut target_dialogue_ids: HashSet<usize> = HashSet::new();
    let retry_unresolved_ids: HashSet<usize> = existing_cache
        .as_ref()
        .map(|c| c.unresolved_ids.iter().copied().collect())
        .unwrap_or_default();
    for (i, p) in pieces.iter().enumerate() {
        if p.kind != "dialogue" {
            continue;
        }
        if dirty_reanalyze_all || retry_unresolved_ids.contains(&p.id) {
            target_dialogue_ids.insert(p.id);
            continue;
        }
        let already_cached = cached_by_id
            .get(&p.id)
            .map(|c| {
                // Previously finalized (not pure narration fallback) -> keep, 0 extra AI cost.
                // Narration entries may be real narration or a previously unannotated fallback;
                // re-check those only when force is set or local heuristic disagrees strongly.
                if c.is_narration {
                    ctx.force || local_all[i].confidence >= 0.85 && local_all[i].speaker == "旁白"
                } else {
                    !ctx.force
                }
            })
            .unwrap_or(false);
        if already_cached {
            continue;
        }
        if local_all[i].confidence < 0.85 || local_all[i].is_generic || existing_cache.is_some() {
            target_dialogue_ids.insert(p.id);
        }
    }
    let model = ai_model;
    let ai_ready = ai_available && !target_dialogue_ids.is_empty();

    let mut merged_by_id: HashMap<usize, RawAssignment> = cached_by_id
        .iter()
        .map(|(id, a)| (*id, (*a).clone()))
        .collect();
    for (i, item) in local_all.iter().enumerate() {
        if target_dialogue_ids.contains(&pieces[i].id) {
            if has_dirty_roles && (ctx.preview_only || !ai_available) {
                // Keep cached AI speaker ownership unless the local heuristic has a confident
                // match for a named character (which may include the newly promoted role).
                let keep_cached = cached_by_id.get(&item.id).map(|old| {
                    !old.is_narration && (item.confidence < 0.88 || item.is_generic)
                }).unwrap_or(false);
                if keep_cached {
                    continue;
                }
            }
            merged_by_id.insert(item.id, item.clone());
        } else {
            merged_by_id.entry(item.id).or_insert_with(|| item.clone());
        }
    }

    let mut ai_returned_ids: HashSet<usize> = HashSet::new();
    let mut unresolved_set: HashSet<usize> = if ctx.force {
        HashSet::new()
    } else {
        existing_cache
            .as_ref()
            .map(|c| c.unresolved_ids.iter().copied().collect())
            .unwrap_or_default()
    };
    if ai_ready {
        // Cancel-aware wrapper over the AI batch loop.
        let candidates = {
            let _guard = book_mutex.lock().await;
            select_candidate_context(
                &load_characters(&dir),
                &load_index(&dir),
                &ctx.memory,
                &ctx.paragraphs.join("\n"),
                ctx.chapter_index,
            )
        };
        let chapter_text = ctx.paragraphs.join("\n");
        let knowledge_context = crate::ai::knowledge::build_prompt_context(
            &ctx.storage,
            &ctx.book_id,
            ctx.chapter_index,
            &chapter_text,
            1500,
        );
        let max_ctx = (ctx.settings.ai_max_context_chars as usize).clamp(2000, 50000);
        let batch_char_budget = ((max_ctx as f32) * 0.6) as usize;

        let mut batches: Vec<Vec<usize>> = Vec::new();
        let mut cur: Vec<usize> = Vec::new();
        let mut cur_chars = 0usize;
        for (idx, p) in pieces.iter().enumerate() {
            if !target_dialogue_ids.contains(&p.id) {
                continue;
            }
            let start = idx.saturating_sub(2);
            let end = (idx + 3).min(pieces.len());
            for j in start..end {
                if !cur.contains(&j) {
                    let len = pieces[j].text.chars().count().min(220) + 20;
                    if (cur_chars + len > batch_char_budget || cur.len() >= MAX_BATCH_ITEMS)
                        && !cur.is_empty()
                    {
                        batches.push(cur.clone());
                        cur.clear();
                        cur_chars = 0;
                    }
                    cur.push(j);
                    cur_chars += len;
                }
            }
        }
        if !cur.is_empty() {
            batches.push(cur);
        }

        let temp = if ctx.settings.ai_temperature.is_finite() {
            ctx.settings.ai_temperature.clamp(0.0, 0.4)
        } else {
            0.2
        };
        let cancel_guard = CancelGuard::register(ctx.request_id.as_deref(), &ctx.book_id);
        let mut cancel_rx = cancel_guard.as_ref().map(|g| g.rx.clone());
        let mut was_cancelled = false;
        let mut scene_memory = SceneMemory::default();

        for batch_indices in batches {
            if let Some(rx) = cancel_rx.as_ref() {
                if *rx.borrow() {
                    was_cancelled = true;
                    break;
                }
            }
            let batch_pieces: Vec<TtsAnalyzeInputPiece> =
                batch_indices.iter().map(|&j| pieces[j].clone()).collect();
            let batch_local: Vec<RawAssignment> =
                batch_indices.iter().map(|&j| local_all[j].clone()).collect();
            let batch_target_ids: HashSet<usize> = batch_indices
                .iter()
                .filter(|&&j| {
                    pieces[j].kind == "dialogue" && target_dialogue_ids.contains(&pieces[j].id)
                })
                .map(|&j| pieces[j].id)
                .collect();
            let scene_hint = scene_memory.prompt_hint();
            let prompt = build_ai_prompt(
                &ctx.title,
                &batch_pieces,
                &batch_local,
                &candidates,
                &target_dialogue_ids,
                &knowledge_context,
                scene_hint.as_deref(),
            );
            let messages = vec![
                AiChatTurn {
                    role: "system".to_string(),
                    content: SYSTEM_PROMPT.to_string(),
                },
                AiChatTurn {
                    role: "user".to_string(),
                    content: prompt,
                },
            ];

            let chat_fut = runner(
                messages,
                model.clone(),
                4096,
                temp,
                ctx.settings.ai_daily_call_limit,
                true,
                AI_ANALYZE_TIMEOUT_SECS,
            );

            let reply_result = match cancel_rx.as_mut() {
                Some(rx) => {
                    tokio::select! {
                        res = chat_fut => res,
                        changed = wait_cancel(rx) => {
                            if changed {
                                was_cancelled = true;
                                break;
                            }
                            Err("分析请求已取消".to_string())
                        }
                    }
                }
                None => chat_fut.await,
            };

            let mut batch_items: Vec<RawAssignment> = Vec::new();
            let mut batch_valid_target_ids: HashSet<usize> = HashSet::new();
            let mut batch_invalid_ids: HashSet<usize> = HashSet::new();
            let mut batch_parse_ok = false;
            if let Ok(reply) = reply_result {
                if let Ok(ai_items) = parse_ai_assignments(&reply) {
                    batch_parse_ok = true;
                    let valid_ids: HashSet<usize> =
                        batch_indices.iter().map(|&j| pieces[j].id).collect();
                    for mut item in ai_items {
                        if !valid_ids.contains(&item.id) {
                            continue;
                        }
                        let orig_piece = pieces.iter().find(|p| p.id == item.id);
                        if orig_piece.map(|p| p.kind == "narration").unwrap_or(false)
                            || item.is_narration
                        {
                            if orig_piece.map(|p| p.kind == "narration").unwrap_or(false) {
                                item.is_narration = true;
                                item.speaker = "旁白".to_string();
                                merged_by_id.insert(item.id, item);
                            }
                            continue;
                        }
                        if item.speaker.trim().is_empty() || item.confidence < 0.5 {
                            batch_invalid_ids.insert(item.id);
                            continue;
                        }
                        if item.speaker == "旁白" && item.confidence < 0.7 {
                            batch_invalid_ids.insert(item.id);
                            continue;
                        }
                        ai_returned_ids.insert(item.id);
                        if batch_target_ids.contains(&item.id) {
                            batch_valid_target_ids.insert(item.id);
                        }
                        merged_by_id.insert(item.id, item.clone());
                        batch_items.push(item);
                    }
                }
            }
            let batch_had_valid_output = batch_parse_ok && !batch_items.is_empty();
            for id in &batch_target_ids {
                if batch_valid_target_ids.contains(id) {
                    unresolved_set.remove(id);
                } else if !batch_had_valid_output
                    || batch_invalid_ids.contains(id)
                    || retry_unresolved_ids.contains(id)
                {
                    unresolved_set.insert(*id);
                }
            }
            scene_memory.observe_batch(&batch_pieces, &batch_items);
        }
        drop(cancel_guard);
        if was_cancelled {
            let _guard = book_mutex.lock().await;
            let characters = load_characters(&dir);
            let index = load_index(&dir);
            let merged: Vec<RawAssignment> = merged_by_id.values().cloned().collect();
            let mut anns = build_annotations_for_assignments(
                &merged,
                &characters,
                &index,
                ctx.chapter_index,
                &narrator,
            );
            apply_piece_kinds(&pieces, &mut anns, &narrator);
            return Ok(TtsAnalyzeChapterResponse {
                book_id: ctx.book_id.clone(),
                chapter_index: ctx.chapter_index,
                from_cache: false,
                committed: false,
                segments: anns,
                stats: compute_role_stats(&characters),
            });
        }
    }

    let fresh_for_pieces: Vec<RawAssignment> = pieces
        .iter()
        .map(|p| {
            merged_by_id.get(&p.id).cloned().unwrap_or_else(|| RawAssignment {
                id: p.id,
                speaker: "旁白".to_string(),
                is_generic: false,
                emotion: "neutral".to_string(),
                confidence: 1.0,
                gender: "unknown".to_string(),
                age_group: "unknown".to_string(),
                personality: Vec::new(),
                importance: String::new(),
                is_narration: true,
            })
        })
        .collect();

    let _guard = book_mutex.lock().await;
    // Re-read cache under the book mutex in case another request committed meanwhile.
    let disk_cache = load_chapter_cache(&dir, ctx.chapter_index)
        .filter(|c| c.content_hash == content_hash);
    let authoritative_reanalysis = ctx.force || (dirty_reanalyze_all && ai_available && !target_dialogue_ids.is_empty());
    let final_raw = match &disk_cache {
        Some(existing) if !dirty_reanalyze_all && !ctx.force => {
            merge_raw_assignments(
                fresh_for_pieces.clone(),
                &existing.raw_assignments,
                &ai_returned_ids,
            )
        }
        _ => {
            if authoritative_reanalysis {
                // Merge cached non-dialogue / extra pieces that aren't in fresh_for_pieces, with fresh winning.
                merge_raw_assignments(
                    fresh_for_pieces.clone(),
                    &existing_cache.as_ref().map(|e| e.raw_assignments.clone()).unwrap_or_default(),
                    &pieces.iter().map(|p| p.id).collect::<HashSet<usize>>(),
                )
            } else {
                // Preview or offline dirty reanalysis: keep our merged_by_id which already incorporated synced cache + local heuristics.
                merge_raw_assignments(
                    fresh_for_pieces.clone(),
                    &existing_cache.as_ref().map(|e| e.raw_assignments.clone()).unwrap_or_default(),
                    &target_dialogue_ids,
                )
            }
        }
    };
    if !ai_available {
        for id in &target_dialogue_ids {
            unresolved_set.insert(*id);
        }
    }
    let mut unresolved_ids: Vec<usize> = unresolved_set.into_iter().collect();
    unresolved_ids.retain(|id| {
        pieces.iter().any(|p| p.id == *id && p.kind == "dialogue")
    });
    unresolved_ids.sort_unstable();
    unresolved_ids.dedup();

    // Reaching here means analysis ran for this chapter. Clear dirty flags so preview and formal
    // commit share this refreshed cache (commit reuses preview without a 2nd AI call).
    // If AI was unavailable or failed for some target pieces, unresolved_ids records them and will
    // retry AI on subsequent listens via the unresolved_ids branch.
    let remaining_dirty_roles: Vec<String> = Vec::new();
    let mut committed_flag = !ctx.preview_only;
    let mut characters = load_characters(&dir);
    if ctx.preview_only && !(disk_cache.as_ref().map(|c| c.committed).unwrap_or(false)) {
        let cache = ChapterAnalysisCache {
            book_id: ctx.book_id.clone(),
            chapter_index: ctx.chapter_index,
            content_hash: content_hash.clone(),
            committed: false,
            raw_assignments: final_raw.clone(),
            analyzed_at: chrono::Local::now().to_rfc3339(),
            unresolved_ids: unresolved_ids.clone(),
            dirty_role_names: remaining_dirty_roles.clone(),
        };
        save_chapter_cache(&dir, &cache)?;
    } else {
        if !ctx.preview_only {
            if ctx.force {
                // Only reconcile against a baseline that was actually committed to voices.json.
                // Re-read under the mutex so concurrent force runs compare against the latest commit.
                let committed_baseline = load_chapter_cache(&dir, ctx.chapter_index)
                    .filter(|c| c.content_hash == content_hash && c.committed);
                match committed_baseline {
                    Some(prev) if !prev.raw_assignments.is_empty() => {
                        characters = commit_chapter_assignments_reconciled(
                            &dir,
                            ctx.chapter_index,
                            &final_raw,
                            &prev.raw_assignments,
                            &narrator,
                        )?;
                    }
                    _ => {
                        characters = commit_chapter_assignments(
                            &dir,
                            ctx.chapter_index,
                            &final_raw,
                            &narrator,
                        )?;
                    }
                }
            } else {
                let committed_baseline = disk_cache.as_ref().filter(|c| c.committed);
                match committed_baseline {
                    Some(prev) if !prev.raw_assignments.is_empty() => {
                        characters = commit_chapter_assignments_reconciled(
                            &dir,
                            ctx.chapter_index,
                            &final_raw,
                            &prev.raw_assignments,
                            &narrator,
                        )?;
                    }
                    _ => {
                        characters = commit_chapter_assignments(
                            &dir,
                            ctx.chapter_index,
                            &final_raw,
                            &narrator,
                        )?;
                    }
                }
            }
        }
        let already_committed_on_disk = load_chapter_cache(&dir, ctx.chapter_index)
            .map(|c| c.content_hash == content_hash && c.committed)
            .unwrap_or(false);
        let cache = ChapterAnalysisCache {
            book_id: ctx.book_id.clone(),
            chapter_index: ctx.chapter_index,
            content_hash: content_hash.clone(),
            committed: !ctx.preview_only || already_committed_on_disk,
            raw_assignments: final_raw.clone(),
            analyzed_at: chrono::Local::now().to_rfc3339(),
            unresolved_ids,
            dirty_role_names: remaining_dirty_roles.clone(),
        };
        save_chapter_cache(&dir, &cache)?;
        committed_flag = !ctx.preview_only;
    }

    let index = load_index(&dir);
    let mut annotations = build_annotations_for_assignments(
        &final_raw,
        &characters,
        &index,
        ctx.chapter_index,
        &narrator,
    );
    apply_piece_kinds(&pieces, &mut annotations, &narrator);
    let stats = compute_role_stats(&characters);
    Ok(TtsAnalyzeChapterResponse {
        book_id: ctx.book_id.clone(),
        chapter_index: ctx.chapter_index,
        from_cache: false,
        committed: committed_flag,
        segments: annotations,
        stats,
    })
}

fn apply_piece_kinds(
    pieces: &[TtsAnalyzeInputPiece],
    annotations: &mut Vec<TtsSegmentAnnotation>,
    narrator_voice: &str,
) {
    let kind_by_id: HashMap<usize, &str> =
        pieces.iter().map(|p| (p.id, p.kind.as_str())).collect();
    for ann in annotations.iter_mut() {
        if kind_by_id.get(&ann.id).copied() == Some("narration") && !ann.is_narration {
            ann.is_narration = true;
            ann.speaker_name = "旁白".to_string();
            ann.character_id = None;
            ann.tier = "N".to_string();
            ann.voice = narrator_voice.to_string();
            ann.pitch = 0;
            ann.rate = 0;
            ann.emotion = "neutral".to_string();
            ann.template_id = "narrator".to_string();
        }
    }
    for p in pieces {
        if !annotations.iter().any(|a| a.id == p.id) {
            annotations.push(TtsSegmentAnnotation {
                id: p.id,
                speaker_name: "旁白".to_string(),
                character_id: None,
                tier: "N".to_string(),
                is_narration: true,
                voice: narrator_voice.to_string(),
                pitch: 0,
                rate: 0,
                emotion: "neutral".to_string(),
                confidence: 0.5,
                template_id: "narrator".to_string(),
            });
        }
    }
    annotations.sort_by_key(|a| a.id);
}

fn merge_raw_assignments(
    fresh: Vec<RawAssignment>,
    cached_raw: &[RawAssignment],
    ai_resolved_ids: &HashSet<usize>,
) -> Vec<RawAssignment> {
    // Merge in a non-destructive way: cached AI-resolved speakers win over local-only
    // heuristics from a concurrent request that did not re-run AI for that piece.
    let mut by_id: HashMap<usize, RawAssignment> = cached_raw
        .iter()
        .cloned()
        .map(|a| (a.id, a))
        .collect();
    for item in fresh {
        let existing = by_id.get(&item.id);
        let existing_is_resolved_role = existing
            .map(|e| !e.is_narration && !is_generic_role_name(&e.speaker))
            .unwrap_or(false);
        let fresh_is_authoritative = ai_resolved_ids.contains(&item.id);
        if existing_is_resolved_role && !fresh_is_authoritative {
            continue;
        }
        by_id.insert(item.id, item);
    }
    let mut out: Vec<RawAssignment> = by_id.into_values().collect();
    out.sort_by_key(|a| a.id);
    out
}

async fn wait_cancel(rx: &mut tokio::sync::watch::Receiver<bool>) -> bool {
    loop {
        if *rx.borrow() {
            return true;
        }
        if rx.changed().await.is_err() {
            return true;
        }
    }
}

pub fn production_ai_runner(storage: Storage, settings: AppSettings) -> AiRunner {
    let base_url = settings.ai_base_url.clone();
    let api_key = settings.ai_api_key.clone();
    let proxy_url = settings.proxy_url.clone();
    Arc::new(
        move |messages, model, max_tokens, temperature, daily_limit, count_limit, timeout_secs| {
            let storage = storage.clone();
            let base_url = base_url.clone();
            let api_key = api_key.clone();
            let proxy_url = proxy_url.clone();
            Box::pin(async move {
                let (reply, _) = chat_completion_with_timeout(
                    &storage,
                    &base_url,
                    &api_key,
                    &proxy_url,
                    &model,
                    messages,
                    max_tokens,
                    temperature,
                    daily_limit,
                    count_limit,
                    timeout_secs,
                )
                .await?;
                Ok(reply)
            })
        },
    )
}

