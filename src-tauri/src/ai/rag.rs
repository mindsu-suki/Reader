use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use crate::models::{ChapterContent, RagCitation};
use crate::storage::{demo_chapter_content, Storage};
use once_cell::sync::Lazy;

const CHUNK_TARGET_CHARS: usize = 700;
const CHUNK_STRIDE_CHARS: usize = 560;
const CHUNK_OVERLAP_CHARS: usize = CHUNK_TARGET_CHARS - CHUNK_STRIDE_CHARS;
const MAX_SNIPPET_CHARS: usize = 720;
const BM25_K1: f32 = 1.5;
const BM25_B: f32 = 0.75;

#[derive(Debug, Clone)]
struct TextChunk {
    chapter_index: usize,
    chapter_title: String,
    chunk_idx: usize,
    text: String,
}

#[derive(Debug)]
struct IndexedChunk {
    chunk: TextChunk,
    tokens: Arc<Vec<String>>,
}

type CachedTokenList = Arc<Vec<String>>;

#[derive(Debug)]
struct CachedChapterChunks {
    fingerprint: String,
    chunks: Vec<IndexedChunk>,
}

static BM25_CHUNK_CACHE: Lazy<Mutex<HashMap<String, HashMap<usize, CachedChapterChunks>>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

pub fn load_local_chapter(
    storage: &Storage,
    book_id: &str,
    is_demo: bool,
    chapter_index: usize,
) -> Option<ChapterContent> {
    if is_demo || book_id == "demo-guide" {
        if chapter_index < 3 {
            Some(demo_chapter_content(chapter_index))
        } else {
            None
        }
    } else {
        storage.load_cached_chapter(book_id, chapter_index)
    }
}

fn is_cjk(c: char) -> bool {
    matches!(
        c,
        '\u{3400}'..='\u{4DBF}'
            | '\u{4E00}'..='\u{9FFF}'
            | '\u{F900}'..='\u{FAFF}'
            | '\u{20000}'..='\u{2FFFF}'
    )
}

fn flush_ascii(buf: &mut String, tokens: &mut Vec<String>) {
    if !buf.is_empty() {
        tokens.push(std::mem::take(buf));
    }
}

fn flush_cjk(buf: &mut Vec<char>, tokens: &mut Vec<String>, include_unigrams: bool) {
    if buf.is_empty() {
        return;
    }
    if buf.len() == 1 {
        tokens.push(buf[0].to_string());
    } else {
        for pair in buf.windows(2) {
            let mut gram = String::with_capacity(pair[0].len_utf8() + pair[1].len_utf8());
            gram.push(pair[0]);
            gram.push(pair[1]);
            tokens.push(gram);
        }
        if include_unigrams {
            for &c in buf.iter() {
                tokens.push(c.to_string());
            }
        }
    }
    buf.clear();
}

fn tokenize_text(text: &str, include_cjk_unigrams: bool) -> (Vec<String>, bool) {
    let mut tokens = Vec::new();
    let mut ascii_buf = String::new();
    let mut cjk_buf: Vec<char> = Vec::new();
    let mut saw_single_cjk = false;

    for c in text.chars() {
        if c.is_ascii_alphanumeric() {
            if !cjk_buf.is_empty() {
                if cjk_buf.len() == 1 {
                    saw_single_cjk = true;
                }
                flush_cjk(&mut cjk_buf, &mut tokens, include_cjk_unigrams);
            }
            ascii_buf.push(c.to_ascii_lowercase());
        } else if is_cjk(c) {
            flush_ascii(&mut ascii_buf, &mut tokens);
            cjk_buf.push(c);
        } else {
            flush_ascii(&mut ascii_buf, &mut tokens);
            if !cjk_buf.is_empty() {
                if cjk_buf.len() == 1 {
                    saw_single_cjk = true;
                }
                flush_cjk(&mut cjk_buf, &mut tokens, include_cjk_unigrams);
            }
        }
    }
    flush_ascii(&mut ascii_buf, &mut tokens);
    if !cjk_buf.is_empty() {
        if cjk_buf.len() == 1 {
            saw_single_cjk = true;
        }
        flush_cjk(&mut cjk_buf, &mut tokens, include_cjk_unigrams);
    }

    (tokens, saw_single_cjk)
}

fn chunk_chapter(chapter: &ChapterContent) -> Vec<TextChunk> {
    let mut chunks = Vec::new();
    let mut current_paras: Vec<String> = Vec::new();
    let mut current_chars = 0usize;
    let mut chunk_idx = 0usize;

    let emit_chunk = |paras: &[String], chunks: &mut Vec<TextChunk>, idx: &mut usize| {
        let joined = paras.join("\n");
        let trimmed = joined.trim();
        if !trimmed.is_empty() {
            chunks.push(TextChunk {
                chapter_index: chapter.chapter_index,
                chapter_title: chapter.title.clone(),
                chunk_idx: *idx,
                text: trimmed.to_string(),
            });
            *idx += 1;
        }
    };

    for raw_para in &chapter.paragraphs {
        let para = raw_para.trim();
        if para.is_empty() {
            continue;
        }
        let para_len = para.chars().count();

        if para_len > CHUNK_TARGET_CHARS {
            if !current_paras.is_empty() {
                emit_chunk(&current_paras, &mut chunks, &mut chunk_idx);
                current_paras.clear();
                current_chars = 0;
            }
            let chars: Vec<char> = para.chars().collect();
            let mut start = 0usize;
            while start < chars.len() {
                let end = (start + CHUNK_TARGET_CHARS).min(chars.len());
                let slice: String = chars[start..end].iter().collect();
                let trimmed = slice.trim();
                if !trimmed.is_empty() {
                    chunks.push(TextChunk {
                        chapter_index: chapter.chapter_index,
                        chapter_title: chapter.title.clone(),
                        chunk_idx,
                        text: trimmed.to_string(),
                    });
                    chunk_idx += 1;
                }
                if end >= chars.len() {
                    break;
                }
                start += CHUNK_STRIDE_CHARS;
            }
            continue;
        }

        if current_chars > 0 && current_chars + 1 + para_len > CHUNK_TARGET_CHARS {
            emit_chunk(&current_paras, &mut chunks, &mut chunk_idx);

            let mut overlap_paras: Vec<String> = Vec::new();
            let mut overlap_len = 0usize;
            for prev in current_paras.iter().rev() {
                let plen = prev.chars().count();
                if overlap_len + plen <= CHUNK_OVERLAP_CHARS || overlap_paras.is_empty() && plen <= CHUNK_OVERLAP_CHARS * 2 {
                    overlap_paras.push(prev.clone());
                    overlap_len += plen;
                } else {
                    break;
                }
            }
            overlap_paras.reverse();
            current_paras = overlap_paras;
            current_chars = overlap_len;
        }

        current_paras.push(para.to_string());
        current_chars += para_len + usize::from(current_paras.len() > 1);
    }

    if !current_paras.is_empty() {
        emit_chunk(&current_paras, &mut chunks, &mut chunk_idx);
    }

    chunks
}

fn build_snippet(text: &str, query_terms: &[String], max_chars: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max_chars {
        return text.replace('\n', " ").trim().to_string();
    }

    let text_lower = text.to_lowercase();
    let mut best_char_pos: Option<usize> = None;
    for term in query_terms {
        if term.is_empty() {
            continue;
        }
        if let Some(byte_pos) = text_lower.find(term) {
            let char_pos = text_lower[..byte_pos].chars().count();
            if best_char_pos.map(|p| char_pos < p).unwrap_or(true) {
                best_char_pos = Some(char_pos);
            }
        }
    }

    // Reserve up to 2 chars for leading/trailing ellipsis so total stays <= max_chars
    let inner_max = max_chars.saturating_sub(2).max(1);
    let anchor = best_char_pos.unwrap_or(0).min(chars.len());
    let start = anchor.saturating_sub(inner_max / 3);
    let end = (start + inner_max).min(chars.len());
    let start = end.saturating_sub(inner_max);

    let body: String = chars[start..end]
        .iter()
        .map(|&c| if c == '\n' { ' ' } else { c })
        .collect();
    let body = body.trim();

    let mut out = String::with_capacity(body.len() + 6);
    if start > 0 {
        out.push('…');
    }
    out.push_str(body);
    if end < chars.len() {
        out.push('…');
    }
    out
}

fn chapter_cache_path_in_dir(
    cache_root: &Path,
    book_id: &str,
    chapter_index: usize,
) -> Option<PathBuf> {
    if crate::storage::validate_book_id(book_id).is_err() {
        return None;
    }
    Some(cache_root.join(book_id).join(format!("ch_{chapter_index:05}.json")))
}

fn file_stamp(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    let len = meta.len();
    let modified_ns = meta
        .modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_nanos();
    Some(format!("file:{len}:{modified_ns}"))
}

fn chapter_cache_fingerprint(
    cache_root: &Path,
    book_id: &str,
    is_demo: bool,
    chapter_index: usize,
) -> Option<String> {
    if is_demo || book_id == "demo-guide" {
        if chapter_index >= 3 {
            return None;
        }
        let chapter = demo_chapter_content(chapter_index);
        let joined = format!("{}:{}", chapter.title, chapter.paragraphs.join("\n"));
        return Some(format!("demo:{}", crate::storage::stable_id(&joined)));
    }
    let path = chapter_cache_path_in_dir(cache_root, book_id, chapter_index)?;
    file_stamp(&path)
}

fn build_indexed_chunks(chapter: &ChapterContent) -> Vec<IndexedChunk> {
    chunk_chapter(chapter)
        .into_iter()
        .map(|chunk| {
            let (base_tokens, _) = tokenize_text(&chunk.text, false);
            IndexedChunk {
                chunk,
                tokens: Arc::new(base_tokens),
            }
        })
        .collect()
}

fn collect_indexed_chunks(
    storage: &Storage,
    book_id: &str,
    is_demo: bool,
    min_chapter_index: usize,
    max_chapter_index: usize,
) -> Vec<(TextChunk, CachedTokenList)> {
    let cache_root = PathBuf::from(storage.data_dir_string()).join("cache");
    let cache_key = format!("{}:{}", storage.data_dir_string(), book_id);
    let mut cache_guard = BM25_CHUNK_CACHE
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let book_cache = cache_guard.entry(cache_key).or_default();
    let is_demo_chapter_set = is_demo || book_id == "demo-guide";

    let mut range_fingerprints: Vec<(usize, String)> = Vec::new();
    for ch_idx in min_chapter_index..=max_chapter_index {
        let exists = if is_demo_chapter_set {
            ch_idx < 3
        } else {
            chapter_cache_path_in_dir(&cache_root, book_id, ch_idx)
                .is_some_and(|p| p.exists())
        };
        if !exists {
            continue;
        }
        if let Some(fp) = chapter_cache_fingerprint(&cache_root, book_id, is_demo, ch_idx) {
            range_fingerprints.push((ch_idx, fp));
        }
    }

    let expected_fingerprints: HashMap<usize, String> = range_fingerprints
        .iter()
        .cloned()
        .collect();
    book_cache.retain(|idx, entry| {
        let still_exists = if is_demo_chapter_set {
            *idx < 3
        } else {
            chapter_cache_path_in_dir(&cache_root, book_id, *idx).is_some_and(|p| p.exists())
        };
        if !still_exists {
            return false;
        }
        if *idx < min_chapter_index || *idx > max_chapter_index {
            return true;
        }
        expected_fingerprints
            .get(idx)
            .is_some_and(|fp| fp == &entry.fingerprint)
    });

    for (ch_idx, fp) in &range_fingerprints {
        let current_fp = if is_demo_chapter_set {
            fp.clone()
        } else {
            chapter_cache_fingerprint(&cache_root, book_id, false, *ch_idx)
                .unwrap_or_else(|| fp.clone())
        };
        let needs_rebuild = match book_cache.get(ch_idx) {
            Some(entry) => entry.fingerprint != current_fp,
            None => true,
        };
        if needs_rebuild {
            let Some(chapter) = load_local_chapter(storage, book_id, is_demo, *ch_idx) else {
                book_cache.remove(ch_idx);
                continue;
            };
            let built = build_indexed_chunks(&chapter);
            book_cache.insert(
                *ch_idx,
                CachedChapterChunks {
                    fingerprint: current_fp,
                    chunks: built,
                },
            );
        }
    }

    let mut out = Vec::new();
    for ch_idx in min_chapter_index..=max_chapter_index {
        if let Some(entry) = book_cache.get(&ch_idx) {
            for indexed in &entry.chunks {
                out.push((indexed.chunk.clone(), Arc::clone(&indexed.tokens)));
            }
        }
    }
    out
}

/// Local 0-Token Okapi BM25 retriever strictly restricted to chapters `0..=max_chapter_index`.
/// Never performs network requests; reads only locally cached chapters (or built-in demo chapters).
pub fn search_book_bm25(
    storage: &Storage,
    book_id: &str,
    is_demo: bool,
    max_chapter_index: usize,
    query: &str,
    top_k: usize,
) -> Vec<RagCitation> {
    search_book_bm25_scoped(storage, book_id, is_demo, 0, max_chapter_index, query, top_k)
}

/// Local Okapi BM25 restricted to chapters in `[min_chapter_index, max_chapter_index]`.
pub fn search_book_bm25_scoped(
    storage: &Storage,
    book_id: &str,
    is_demo: bool,
    min_chapter_index: usize,
    max_chapter_index: usize,
    query: &str,
    top_k: usize,
) -> Vec<RagCitation> {
    if min_chapter_index > max_chapter_index || top_k == 0 {
        return Vec::new();
    }
    let trimmed_query = query.trim();
    if trimmed_query.is_empty() {
        return Vec::new();
    }

    let (query_tokens, needs_cjk_unigrams) = tokenize_text(trimmed_query, false);
    if query_tokens.is_empty() {
        return Vec::new();
    }
    let query_unique: Vec<String> = {
        let mut seen = HashSet::new();
        let mut out = Vec::new();
        for tok in query_tokens {
            if seen.insert(tok.clone()) {
                out.push(tok);
            }
        }
        out
    };
    let mut query_unigrams: Vec<String> = Vec::new();
    if needs_cjk_unigrams {
        for c in trimmed_query.chars().filter(|&c| is_cjk(c)) {
            let s = c.to_string();
            if !query_unigrams.contains(&s) {
                query_unigrams.push(s);
            }
        }
    }
    let mut scoring_terms = query_unique.clone();
    for u in &query_unigrams {
        if !scoring_terms.contains(u) {
            scoring_terms.push(u.clone());
        }
    }
    let query_set: HashSet<&str> = scoring_terms.iter().map(|s| s.as_str()).collect();

    let raw_chunks = collect_indexed_chunks(
        storage,
        book_id,
        is_demo,
        min_chapter_index,
        max_chapter_index,
    );
    if raw_chunks.is_empty() {
        return Vec::new();
    }

    let n_docs = raw_chunks.len() as f32;
    let mut doc_lens: Vec<usize> = Vec::with_capacity(raw_chunks.len());
    let mut doc_tfs: Vec<HashMap<String, usize>> = Vec::with_capacity(raw_chunks.len());
    let mut df_map: HashMap<String, usize> = HashMap::new();
    let mut total_len = 0usize;

    for (chunk, tokens) in &raw_chunks {
        let mut tf: HashMap<String, usize> = HashMap::new();
        for tok in tokens.iter() {
            if query_set.contains(tok.as_str()) {
                *tf.entry(tok.clone()).or_insert(0) += 1;
            }
        }
        for u in &query_unigrams {
            let count = chunk.text.matches(u.as_str()).count();
            if count > 0 {
                tf.insert(u.clone(), count);
            }
        }
        total_len += tokens.len();
        doc_lens.push(tokens.len());
        for term in tf.keys() {
            *df_map.entry(term.clone()).or_insert(0) += 1;
        }
        doc_tfs.push(tf);
    }

    let avgdl = (total_len as f32 / n_docs).max(1.0);
    let mut scored: Vec<(f32, usize)> = Vec::new();

    for (idx, tf_map) in doc_tfs.iter().enumerate() {
        if tf_map.is_empty() {
            continue;
        }
        let dl = doc_lens[idx] as f32;
        let len_norm = BM25_K1 * (1.0 - BM25_B + BM25_B * dl / avgdl);
        let mut score = 0.0_f32;

        for term in &scoring_terms {
            let Some(&tf_raw) = tf_map.get(term) else {
                continue;
            };
            let df = *df_map.get(term).unwrap_or(&0) as f32;
            let idf = (((n_docs - df + 0.5) / (df + 0.5)) + 1.0).ln().max(0.0);
            let tf = tf_raw as f32;
            score += idf * (tf * (BM25_K1 + 1.0)) / (tf + len_norm);
        }

        if score > 0.0 {
            scored.push((score, idx));
        }
    }

    scored.sort_by(|a, b| {
        b.0.total_cmp(&a.0)
            .then_with(|| raw_chunks[b.1].0.chapter_index.cmp(&raw_chunks[a.1].0.chapter_index))
            .then_with(|| raw_chunks[b.1].0.chunk_idx.cmp(&raw_chunks[a.1].0.chunk_idx))
    });

    let mut results: Vec<RagCitation> = Vec::new();
    let mut chosen_regions: Vec<(usize, usize)> = Vec::new();

    for (score, idx) in scored {
        let ch = &raw_chunks[idx].0;
        let overlaps_chosen = chosen_regions
            .iter()
            .any(|&(c_idx, chunk_idx)| c_idx == ch.chapter_index && chunk_idx.abs_diff(ch.chunk_idx) <= 1);
        if overlaps_chosen {
            continue;
        }
        chosen_regions.push((ch.chapter_index, ch.chunk_idx));
        results.push(RagCitation {
            chapter_index: ch.chapter_index,
            chapter_title: ch.chapter_title.clone(),
            snippet: build_snippet(&ch.text, &query_unique, MAX_SNIPPET_CHARS),
            score: (score * 1000.0).round() / 1000.0,
        });
        if results.len() >= top_k {
            break;
        }
    }

    results
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    fn make_temp_storage(name: &str) -> (std::path::PathBuf, Storage) {
        let id = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "reader_rag_test_{}_{}_{}",
            name,
            std::process::id(),
            id
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("cache")).unwrap();
        let storage = Storage::new_for_test(root.clone());
        (root, storage)
    }

    #[test]
    fn search_book_bm25_enforces_anti_spoiler_boundary() {
        let (root, storage) = make_temp_storage("spoiler");
        let ch0 = ChapterContent {
            book_id: "test-book".to_string(),
            chapter_index: 0,
            title: "第1章 初入山门".to_string(),
            paragraphs: vec!["林凡带着普通铁剑拜入青云宗外门，每天挑水劈柴。".to_string()],
            raw_char_count: 25,
            cleaned_ads_count: 0,
            from_cache: true,
        };
        let ch1 = ChapterContent {
            book_id: "test-book".to_string(),
            chapter_index: 1,
            title: "第2章 藏经阁".to_string(),
            paragraphs: vec!["他在藏经阁角落发现了一枚布满灰尘的青铜戒指。".to_string()],
            raw_char_count: 24,
            cleaned_ads_count: 0,
            from_cache: true,
        };
        let ch2 = ChapterContent {
            book_id: "test-book".to_string(),
            chapter_index: 2,
            title: "第3章 惊天秘密".to_string(),
            paragraphs: vec!["绝密剧透：师兄居然是魔教卧底，并且偷走了镇派玉玺！".to_string()],
            raw_char_count: 26,
            cleaned_ads_count: 0,
            from_cache: true,
        };
        storage.save_cached_chapter(&ch0).unwrap();
        storage.save_cached_chapter(&ch1).unwrap();
        storage.save_cached_chapter(&ch2).unwrap();

        let blocked = search_book_bm25(&storage, "test-book", false, 1, "魔教卧底 玉玺", 4);
        assert!(blocked.is_empty());

        let allowed = search_book_bm25(&storage, "test-book", false, 2, "魔教卧底 玉玺", 4);
        assert_eq!(allowed.len(), 1);
        assert_eq!(allowed[0].chapter_index, 2);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn search_book_bm25_matches_cjk_bigrams_and_short_queries() {
        let (root, storage) = make_temp_storage("cjk");
        let ch0 = ChapterContent {
            book_id: "book2".to_string(),
            chapter_index: 0,
            title: "第1章".to_string(),
            paragraphs: vec![
                "青铜古镜在月光下缓缓泛起淡淡的微光，韩立小心翼翼地收好古镜。".to_string(),
            ],
            raw_char_count: 30,
            cleaned_ads_count: 0,
            from_cache: true,
        };
        let ch1 = ChapterContent {
            book_id: "book2".to_string(),
            chapter_index: 1,
            title: "第2章".to_string(),
            paragraphs: vec!["集市里十分热闹，众人正在议论剑宗比武。".to_string()],
            raw_char_count: 20,
            cleaned_ads_count: 0,
            from_cache: true,
        };
        storage.save_cached_chapter(&ch0).unwrap();
        storage.save_cached_chapter(&ch1).unwrap();

        let hits = search_book_bm25(&storage, "book2", false, 1, "青铜古镜", 4);
        assert!(!hits.is_empty());
        assert_eq!(hits[0].chapter_index, 0);

        // Single CJK char query
        let single = search_book_bm25(&storage, "book2", false, 1, "剑", 4);
        assert_eq!(single.len(), 1);
        assert_eq!(single[0].chapter_index, 1);

        // Empty query returns empty
        assert!(search_book_bm25(&storage, "book2", false, 1, "   ", 4).is_empty());

        let _ = fs::remove_dir_all(&root);
    }

    fn chapter_fixture(book_id: &str, chapter_index: usize, title: &str, text: &str) -> ChapterContent {
        ChapterContent {
            book_id: book_id.to_string(),
            chapter_index,
            title: title.to_string(),
            paragraphs: vec![text.to_string()],
            raw_char_count: text.chars().count(),
            cleaned_ads_count: 0,
            from_cache: true,
        }
    }

    #[test]
    fn search_book_bm25_scoped_enforces_both_bounds_and_ignores_outside_matches() {
        let (root, storage) = make_temp_storage("scoped_bounds");
        let book_id = "book-scoped-bounds";
        for (idx, text) in [
            (0usize, "紫霄雷符只在第一章出现，威力惊人。"),
            (1, " ordinary 普通集市买卖丹药与符纸，没有特殊暗号。"),
            (2, "第二章再次出现紫霄雷符的线索与碎片。"),
            (3, "第三章隐藏紫霄雷符的终极炼制秘方剧透。"),
        ] {
            storage
                .save_cached_chapter(&chapter_fixture(book_id, idx, &format!("第{}章", idx + 1), text))
                .unwrap();
        }

        let scoped = search_book_bm25_scoped(&storage, book_id, false, 1, 2, "紫霄雷符", 10);
        assert_eq!(scoped.len(), 1);
        assert_eq!(scoped[0].chapter_index, 2);
        assert!(scoped.iter().all(|c| c.chapter_index >= 1 && c.chapter_index <= 2));
        assert!(!scoped[0].snippet.contains("秘方剧透"));

        let no_match_in_range =
            search_book_bm25_scoped(&storage, book_id, false, 1, 1, "秘方剧透", 4);
        assert!(no_match_in_range.is_empty());

        assert!(search_book_bm25_scoped(&storage, book_id, false, 3, 2, "紫霄雷符", 4).is_empty());
        assert!(search_book_bm25_scoped(&storage, book_id, false, 1, 2, "紫霄雷符", 0).is_empty());

        let first = search_book_bm25_scoped(&storage, book_id, false, 0, 3, "紫霄雷符", 4);
        let second = search_book_bm25_scoped(&storage, book_id, false, 0, 3, "紫霄雷符", 4);
        assert_eq!(first.len(), second.len());
        assert_eq!(first[0].chapter_index, second[0].chapter_index);

        std::thread::sleep(std::time::Duration::from_millis(20));
        storage
            .save_cached_chapter(&chapter_fixture(
                book_id,
                1,
                "第2章",
                "此处出现了独一无二的幽冥紫霄雷符真传口诀。",
            ))
            .unwrap();
        let refreshed = search_book_bm25_scoped(&storage, book_id, false, 1, 1, "幽冥口诀", 4);
        assert_eq!(refreshed.len(), 1);
        assert_eq!(refreshed[0].chapter_index, 1);

        let _ = fs::remove_dir_all(&root);
    }
}
