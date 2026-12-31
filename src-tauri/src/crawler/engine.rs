use std::collections::HashSet;
use std::sync::Arc;
use std::time::Instant;

use once_cell::sync::Lazy;
use regex::Regex;
use scraper::Html;
use tokio::sync::Semaphore;
use url::Url;

use crate::cleaner::clean_novel_text_with_options;
use crate::crawler::http::{
    build_client, encode_keyword, fetch_get, fetch_post_form, normalize_url_key, resolve_url,
    validate_public_http_url,
};
use crate::crawler::selector::{select_values, select_values_aligned};
use crate::crawler::smart_extract::{smart_extract_content, smart_extract_toc};
use crate::models::{
    BookSource, ChapterContent, ChapterMeta, CleanRule, RuleTestPreview, SearchResultItem,
    SourceHealthResult,
};

const MAX_SEARCH_CONCURRENCY: usize = 8;
const MAX_TOC_PAGES: usize = 150;
const MAX_CONTENT_SUBPAGES: usize = 20;

static TRAILING_PAGE_SUFFIX_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"[_-]\d+$").unwrap());
static TITLE_TAIL_PAGE_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"^[（(\[\s第0-9/页章回节：:.\-—_!！?？]*$").unwrap());

pub async fn search_single_source(
    source: &BookSource,
    keyword: &str,
    proxy_url: &str,
) -> Result<Vec<SearchResultItem>, String> {
    if source.search_url.trim().is_empty() {
        return Ok(vec![]);
    }
    let client = build_client(proxy_url, 12)?;
    let encoded_kw = encode_keyword(keyword.trim(), &source.charset);

    let resp = if source.search_method.eq_ignore_ascii_case("POST") {
        let url = source.search_url.replace("%s", &encoded_kw);
        validate_public_http_url(&url)?;
        let body = source.search_params.replace("%s", &encoded_kw);
        fetch_post_form(&client, &url, &body, Some(&source.host), &source.charset).await?
    } else {
        let url = source.search_url.replace("%s", &encoded_kw);
        validate_public_http_url(&url)?;
        fetch_get(&client, &url, Some(&source.host), &source.charset).await?
    };

    let doc = Html::parse_document(&resp.html);
    let names = select_values_aligned(&doc, &source.book_name_rule, false);
    let urls = select_values_aligned(&doc, &source.book_url_rule, false);
    let authors = if source.book_author_rule.trim().is_empty() {
        vec![]
    } else {
        select_values_aligned(&doc, &source.book_author_rule, false)
    };

    let count = names.len().min(urls.len()).min(30);
    let mut items = Vec::with_capacity(count);
    for i in 0..count {
        let (Some(name), Some(raw_url)) = (&names[i], &urls[i]) else {
            continue;
        };
        let full_url = resolve_url(&resp.final_url, raw_url);
        if full_url.is_empty() {
            continue;
        }
        let author = authors
            .get(i)
            .and_then(|o| o.clone())
            .unwrap_or_else(|| "未知作者".to_string());
        items.push(SearchResultItem {
            source_id: source.id.clone(),
            source_name: source.name.clone(),
            title: name.clone(),
            author,
            book_url: full_url,
        });
    }
    Ok(items)
}

pub async fn search_all_sources(
    sources: &[BookSource],
    keyword: &str,
    source_id: Option<&str>,
    proxy_url: &str,
) -> Result<Vec<SearchResultItem>, String> {
    // Fail fast on invalid proxy configuration instead of silently returning empty search results
    let _ = build_client(proxy_url, 12)?;

    let targets: Vec<BookSource> = sources
        .iter()
        .filter(|s| {
            if let Some(id) = source_id {
                !id.is_empty() && s.id == id
            } else {
                s.enabled
            }
        })
        .cloned()
        .collect();

    if targets.is_empty() {
        return Ok(vec![]);
    }

    let sem = Arc::new(Semaphore::new(MAX_SEARCH_CONCURRENCY));
    let mut handles = Vec::with_capacity(targets.len());
    for src in targets {
        let kw = keyword.to_string();
        let proxy = proxy_url.to_string();
        let permit_sem = Arc::clone(&sem);
        handles.push(tokio::spawn(async move {
            let _permit = permit_sem.acquire().await.ok();
            search_single_source(&src, &kw, &proxy).await
        }));
    }

    let mut merged = Vec::new();
    let mut first_err: Option<String> = None;
    let mut succeeded = 0usize;
    for h in handles {
        match h.await {
            Ok(Ok(mut list)) => {
                succeeded += 1;
                merged.append(&mut list);
            }
            Ok(Err(e)) => {
                if first_err.is_none() {
                    first_err = Some(e);
                }
            }
            Err(_) => {}
        }
    }

    if succeeded == 0 {
        if let Some(err) = first_err {
            return Err(err);
        }
    }
    Ok(dedup_search_results(merged))
}

/// Deduplicate merged search results by normalized `book_url`, keeping the first item and order.
pub fn dedup_search_results(items: Vec<SearchResultItem>) -> Vec<SearchResultItem> {
    let mut seen = HashSet::with_capacity(items.len());
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let key = item.book_url.trim().trim_end_matches('/').to_string();
        if seen.insert(key) {
            out.push(item);
        }
    }
    out
}

pub async fn check_source_health(source: BookSource, proxy_url: String) -> SourceHealthResult {
    let start = Instant::now();
    if let Err(e) = validate_public_http_url(&source.host) {
        return SourceHealthResult {
            source_id: source.id,
            source_name: source.name,
            host: source.host,
            ok: false,
            status_code: 0,
            latency_ms: start.elapsed().as_millis() as u64,
            message: e,
        };
    }
    let client = match build_client(&proxy_url, 8) {
        Ok(c) => c,
        Err(e) => {
            return SourceHealthResult {
                source_id: source.id,
                source_name: source.name,
                host: source.host,
                ok: false,
                status_code: 0,
                latency_ms: start.elapsed().as_millis() as u64,
                message: e,
            };
        }
    };

    match client.get(&source.host).send().await {
        Ok(resp) => {
            let status = resp.status().as_u16();
            let ok = (200..300).contains(&status);
            SourceHealthResult {
                source_id: source.id,
                source_name: source.name,
                host: source.host,
                ok,
                status_code: status,
                latency_ms: start.elapsed().as_millis() as u64,
                message: if ok {
                    "可正常访问".into()
                } else {
                    format!("HTTP {status}")
                },
            }
        }
        Err(e) => SourceHealthResult {
            source_id: source.id,
            source_name: source.name,
            host: source.host,
            ok: false,
            status_code: 0,
            latency_ms: start.elapsed().as_millis() as u64,
            message: format!("连接失败: {e}"),
        },
    }
}

fn pick_next_url_with_keyword(
    doc: &Html,
    final_url: &str,
    url_rule: &str,
    keyword_rule: &str,
    keyword: &str,
) -> Option<String> {
    if url_rule.trim().is_empty() {
        return None;
    }
    let url_candidates = select_values_aligned(doc, url_rule, false);
    if url_candidates.is_empty() {
        return None;
    }

    let kw = keyword.trim();
    if !kw.is_empty() && !keyword_rule.trim().is_empty() {
        let kw_candidates = select_values_aligned(doc, keyword_rule, false);
        for (idx, maybe_txt) in kw_candidates.iter().enumerate() {
            if let Some(txt) = maybe_txt {
                if txt.contains(kw) {
                    if let Some(Some(href)) = url_candidates.get(idx) {
                        let resolved = resolve_url(final_url, href);
                        if !resolved.is_empty() {
                            return Some(resolved);
                        }
                    }
                }
            }
        }
        return None;
    }

    url_candidates
        .into_iter()
        .flatten()
        .find_map(|href| {
            let resolved = resolve_url(final_url, &href);
            if resolved.is_empty() {
                None
            } else {
                Some(resolved)
            }
        })
}

pub async fn fetch_online_chapters(
    source: &BookSource,
    book_url: &str,
    proxy_url: &str,
) -> Result<Vec<ChapterMeta>, String> {
    let client = build_client(proxy_url, 15)?;
    let mut toc_url = resolve_url(&source.host, book_url);
    if toc_url.is_empty() {
        toc_url = book_url.to_string();
    }

    // Optional intermediate detail page -> chapter list page
    if !source.chapter_page_rule.trim().is_empty() {
        validate_public_http_url(&toc_url)?;
        let detail = fetch_get(&client, &toc_url, Some(&source.host), &source.charset).await?;
        let doc = Html::parse_document(&detail.html);
        if let Some(next_href) = select_values(&doc, &source.chapter_page_rule, false).first() {
            let resolved = resolve_url(&detail.final_url, next_href);
            if !resolved.is_empty() {
                toc_url = resolved;
            }
        }
    }

    let mut chapters = Vec::new();
    let mut seen_urls = HashSet::new();
    let mut visited_pages = HashSet::new();

    for _page_guard in 0..MAX_TOC_PAGES {
        let req_key = normalize_url_key(&toc_url);
        if req_key.is_empty() || !visited_pages.insert(req_key) {
            break;
        }
        if let Err(e) = validate_public_http_url(&toc_url) {
            if chapters.is_empty() {
                return Err(e);
            }
            break;
        }
        let resp = match fetch_get(&client, &toc_url, Some(&source.host), &source.charset).await {
            Ok(r) => r,
            Err(e) => {
                // Never discard chapters already collected from earlier pages
                if chapters.is_empty() {
                    return Err(e);
                }
                break;
            }
        };
        visited_pages.insert(normalize_url_key(&resp.final_url));

        let doc = Html::parse_document(&resp.html);
        let titles = select_values_aligned(&doc, &source.chapter_title_rule, false);
        let urls = select_values_aligned(&doc, &source.chapter_url_rule, false);

        if titles.is_empty() || urls.is_empty() {
            if chapters.is_empty() {
                if let Ok(smart) = smart_extract_toc(&resp.html, &resp.final_url) {
                    return Ok(smart.chapters);
                }
            }
            break;
        }

        let n = titles.len().min(urls.len());
        for i in 0..n {
            let (Some(title), Some(raw_url)) = (&titles[i], &urls[i]) else {
                continue;
            };
            let ch_url = resolve_url(&resp.final_url, raw_url);
            let ch_key = normalize_url_key(&ch_url);
            if ch_url.is_empty() || !seen_urls.insert(ch_key) {
                continue;
            }
            chapters.push(ChapterMeta {
                index: chapters.len(),
                title: title.clone(),
                url: ch_url,
                cached: false,
                remote_index: None,
            });
        }

        let next_opt = pick_next_url_with_keyword(
            &doc,
            &resp.final_url,
            &source.chapter_next_url_rule,
            &source.chapter_next_keyword_rule,
            &source.chapter_next_keyword,
        );
        let Some(next_url) = next_opt else {
            break;
        };
        if visited_pages.contains(&normalize_url_key(&next_url)) {
            break;
        }
        toc_url = next_url;
    }

    if chapters.is_empty() {
        return Err("未能抓取到章节目录，建议检查书源规则或改用 URL 智能直连。".into());
    }
    Ok(chapters)
}

pub async fn fetch_online_chapter_content(
    book_id: &str,
    chapter: &ChapterMeta,
    source: Option<&BookSource>,
    proxy_url: &str,
    enable_builtin_clean: bool,
    custom_clean_rules: &[CleanRule],
) -> Result<ChapterContent, String> {
    let client = build_client(proxy_url, 15)?;
    let charset = source.map(|s| s.charset.as_str()).unwrap_or("auto");
    let referer = source.map(|s| s.host.as_str());

    let mut page_url = chapter.url.clone();
    let mut visited = HashSet::new();
    let mut combined_raw = String::new();

    for _ in 0..MAX_CONTENT_SUBPAGES {
        let req_key = normalize_url_key(&page_url);
        if req_key.is_empty() || !visited.insert(req_key) {
            break;
        }
        if let Err(e) = validate_public_http_url(&page_url) {
            if combined_raw.is_empty() {
                return Err(e);
            }
            break;
        }
        let resp = match fetch_get(&client, &page_url, referer, charset).await {
            Ok(r) => r,
            Err(e) => {
                if combined_raw.is_empty() {
                    return Err(e);
                }
                break;
            }
        };
        visited.insert(normalize_url_key(&resp.final_url));

        let (part_text, next_url) = if let Some(src) = source {
            let doc = Html::parse_document(&resp.html);
            let mut text = if !src.content_rule.trim().is_empty() {
                select_values(&doc, &src.content_rule, true).join("\n")
            } else {
                String::new()
            };

            let mut next: Option<String> = None;
            if text.trim().is_empty() {
                if let Ok(smart) = smart_extract_content(&resp.html, &resp.final_url) {
                    text = smart.raw_text;
                    next = smart.next_page_url;
                }
            } else {
                next = pick_next_url_with_keyword(
                    &doc,
                    &resp.final_url,
                    &src.content_next_url_rule,
                    &src.content_next_keyword_rule,
                    &src.content_next_keyword,
                );
            }
            (text, next)
        } else {
            let smart = smart_extract_content(&resp.html, &resp.final_url)?;
            (smart.raw_text, smart.next_page_url)
        };

        if !part_text.trim().is_empty() {
            if !combined_raw.is_empty() {
                combined_raw.push('\n');
            }
            combined_raw.push_str(&part_text);
        }

        match next_url {
            Some(next)
                if !visited.contains(&normalize_url_key(&next))
                    && is_same_chapter_subpage(&chapter.url, &next) =>
            {
                page_url = next;
            }
            _ => break,
        }
    }

    let extra_regex = source
        .map(|s| s.content_filter_regex.as_str())
        .filter(|s| !s.trim().is_empty());

    // `scraper` already decoded HTML entities, so avoid double-decoding.
    let cleaned = clean_novel_text_with_options(
        &combined_raw,
        enable_builtin_clean,
        custom_clean_rules,
        extra_regex,
        false,
    );

    // Strip redundant first paragraph only on exact match or pure page-marker suffix
    let mut paragraphs = cleaned.paragraphs;
    if let Some(first) = paragraphs.first() {
        let norm_first: String = first.chars().filter(|c| !c.is_whitespace()).collect();
        let norm_title: String = chapter
            .title
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect();
        if !norm_title.is_empty() {
            let is_dup = norm_first == norm_title
                || norm_first
                    .strip_prefix(&norm_title)
                    .map(|tail| {
                        tail.chars().count() <= 8
                            && TITLE_TAIL_PAGE_RE.is_match(tail)
                    })
                    .unwrap_or(false);
            if is_dup {
                paragraphs.remove(0);
            }
        }
    }

    if paragraphs.is_empty() {
        return Err("抓取到页面但正文为空，可能是网站改版或触发反爬验证。".into());
    }

    Ok(ChapterContent {
        book_id: book_id.to_string(),
        chapter_index: chapter.index,
        title: chapter.title.clone(),
        paragraphs,
        raw_char_count: cleaned.raw_char_count,
        cleaned_ads_count: cleaned.cleaned_ads_count,
        from_cache: false,
    })
}

/// Strictly verify `candidate_url` is a continuation sub-page of `base_chapter_url` (never the next chapter).
pub fn is_same_chapter_subpage(base_chapter_url: &str, candidate_url: &str) -> bool {
    let Ok(base) = Url::parse(base_chapter_url) else {
        return false;
    };
    let Ok(cand) = Url::parse(candidate_url) else {
        return false;
    };
    if !matches!(cand.scheme(), "http" | "https") {
        return false;
    }
    if base.scheme() != cand.scheme()
        || base.host_str() != cand.host_str()
        || base.port_or_known_default() != cand.port_or_known_default()
    {
        return false;
    }

    // Query-string pagination: require identical path and identical non-`page` query parameters
    let mut base_params: Vec<(String, String)> = base
        .query_pairs()
        .filter(|(k, _)| !k.eq_ignore_ascii_case("page"))
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    let mut cand_params: Vec<(String, String)> = cand
        .query_pairs()
        .filter(|(k, _)| !k.eq_ignore_ascii_case("page"))
        .map(|(k, v)| (k.into_owned(), v.into_owned()))
        .collect();
    let cand_has_page = cand
        .query_pairs()
        .any(|(k, _)| k.eq_ignore_ascii_case("page"));
    if cand_has_page {
        base_params.sort();
        cand_params.sort();
        return base.path() == cand.path() && base_params == cand_params;
    }

    let base_path = base.path().trim_end_matches('/');
    let cand_path = cand.path().trim_end_matches('/');
    let (base_dir, base_file) = base_path.rsplit_once('/').unwrap_or(("", base_path));
    let (cand_dir, cand_file) = cand_path.rsplit_once('/').unwrap_or(("", cand_path));

    let raw_stem_a = base_file.split('.').next().unwrap_or("");
    let raw_stem_b = cand_file.split('.').next().unwrap_or("");
    if raw_stem_a.is_empty() || raw_stem_b.is_empty() {
        return false;
    }

    // Support `100.html` -> `100/2.html`
    if cand_path.starts_with(&format!("{base_dir}/{raw_stem_a}/")) {
        return true;
    }

    if base_dir != cand_dir {
        return false;
    }

    // Normalize trailing `_1` / `-1` on page 1 so `100-1.html` -> `100-2.html` matches
    let norm_a = TRAILING_PAGE_SUFFIX_RE.replace(raw_stem_a, "");
    let norm_b = TRAILING_PAGE_SUFFIX_RE.replace(raw_stem_b, "");
    if raw_stem_a != norm_a.as_ref() && norm_a == norm_b && raw_stem_b != raw_stem_a {
        return true;
    }

    raw_stem_b.starts_with(&format!("{raw_stem_a}_"))
        || raw_stem_b.starts_with(&format!("{raw_stem_a}-"))
}

pub async fn test_rule_on_url(
    url: &str,
    mode: &str, // "toc" | "content"
    rule: &str,
    charset: &str,
    proxy_url: &str,
    enable_builtin: bool,
    custom_rules: &[CleanRule],
    extra_source_regex: Option<&str>,
) -> RuleTestPreview {
    let client = match build_client(proxy_url, 12) {
        Ok(c) => c,
        Err(e) => {
            return RuleTestPreview {
                ok: false,
                title: String::new(),
                items_count: 0,
                sample_items: vec![],
                sample_text: String::new(),
                error: Some(e),
            }
        }
    };

    let resp = match fetch_get(&client, url, None, charset).await {
        Ok(r) => r,
        Err(e) => {
            return RuleTestPreview {
                ok: false,
                title: String::new(),
                items_count: 0,
                sample_items: vec![],
                sample_text: String::new(),
                error: Some(e),
            }
        }
    };

    if mode == "toc" {
        if rule.trim().is_empty() {
            match smart_extract_toc(&resp.html, &resp.final_url) {
                Ok(smart) => RuleTestPreview {
                    ok: true,
                    title: smart.title,
                    items_count: smart.chapters.len(),
                    sample_items: smart
                        .chapters
                        .iter()
                        .take(10)
                        .map(|c| format!("{} -> {}", c.title, c.url))
                        .collect(),
                    sample_text: String::new(),
                    error: None,
                },
                Err(e) => RuleTestPreview {
                    ok: false,
                    title: String::new(),
                    items_count: 0,
                    sample_items: vec![],
                    sample_text: String::new(),
                    error: Some(e),
                },
            }
        } else {
            let doc = Html::parse_document(&resp.html);
            let vals = select_values(&doc, rule, false);
            RuleTestPreview {
                ok: !vals.is_empty(),
                title: format!("匹配到 {} 项", vals.len()),
                items_count: vals.len(),
                sample_items: vals.into_iter().take(12).collect(),
                sample_text: String::new(),
                error: None,
            }
        }
    } else {
        let raw = if rule.trim().is_empty() {
            match smart_extract_content(&resp.html, &resp.final_url) {
                Ok(s) => s.raw_text,
                Err(e) => {
                    return RuleTestPreview {
                        ok: false,
                        title: String::new(),
                        items_count: 0,
                        sample_items: vec![],
                        sample_text: String::new(),
                        error: Some(e),
                    }
                }
            }
        } else {
            let doc = Html::parse_document(&resp.html);
            select_values(&doc, rule, true).join("\n")
        };

        let extra_regex = extra_source_regex.map(str::trim).filter(|s| !s.is_empty());
        let cleaned = clean_novel_text_with_options(
            &raw,
            enable_builtin,
            custom_rules,
            extra_regex,
            false,
        );
        let preview = cleaned
            .paragraphs
            .iter()
            .take(8)
            .cloned()
            .collect::<Vec<_>>()
            .join("\n\n");
        RuleTestPreview {
            ok: !cleaned.paragraphs.is_empty(),
            title: format!(
                "净化后 {} 段（清除 {} 处广告）",
                cleaned.paragraphs.len(),
                cleaned.cleaned_ads_count
            ),
            items_count: cleaned.paragraphs.len(),
            sample_items: vec![],
            sample_text: preview,
            error: if cleaned.paragraphs.is_empty() {
                Some("规则未提取到正文".into())
            } else {
                None
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subpage_check_blocks_next_chapter_and_allows_dash_series() {
        assert!(is_same_chapter_subpage(
            "https://site.com/book/100.html",
            "https://site.com/book/100_2.html"
        ));
        assert!(is_same_chapter_subpage(
            "https://site.com/book/100-1.html",
            "https://site.com/book/100-2.html"
        ));
        assert!(is_same_chapter_subpage(
            "https://site.com/read.php?id=100&page=1",
            "https://site.com/read.php?id=100&page=2"
        ));
        assert!(!is_same_chapter_subpage(
            "https://site.com/read.php?id=100&page=1",
            "https://site.com/read.php?id=101&page=1"
        ));
        assert!(!is_same_chapter_subpage(
            "https://site.com/book1/100.html",
            "https://other.com/book2/100_2.html"
        ));
    }

    #[test]
    fn dedup_search_results_keeps_first_normalized_url_in_order() {
        let item = |src: &str, url: &str| SearchResultItem {
            source_id: src.to_string(),
            source_name: src.to_string(),
            title: format!("title-{src}"),
            author: "author".to_string(),
            book_url: url.to_string(),
        };
        let merged = vec![
            item("s1", "https://mirror.example.com/novel/777/"),
            item("s2", " https://mirror.example.com/novel/777 "),
            item("s3", "https://other.example.com/novel/888"),
        ];
        let out = dedup_search_results(merged);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].source_id, "s1");
        assert_eq!(out[1].source_id, "s3");
    }
}
