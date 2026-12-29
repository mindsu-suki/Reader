use std::collections::HashSet;
use std::time::Instant;

use scraper::Html;

use crate::cleaner::clean_novel_text;
use crate::crawler::http::{build_client, encode_keyword, fetch_get, fetch_post_form, resolve_url};
use crate::crawler::selector::select_values;
use crate::crawler::smart_extract::{smart_extract_content, smart_extract_toc};
use crate::models::{
    BookSource, ChapterContent, ChapterMeta, CleanRule, RuleTestPreview, SearchResultItem,
    SourceHealthResult,
};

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
        let body = source.search_params.replace("%s", &encoded_kw);
        fetch_post_form(&client, &url, &body, Some(&source.host), &source.charset).await?
    } else {
        let url = source.search_url.replace("%s", &encoded_kw);
        fetch_get(&client, &url, Some(&source.host), &source.charset).await?
    };

    let doc = Html::parse_document(&resp.html);
    let names = select_values(&doc, &source.book_name_rule, false);
    let urls = select_values(&doc, &source.book_url_rule, false);
    let authors = if source.book_author_rule.trim().is_empty() {
        vec![]
    } else {
        select_values(&doc, &source.book_author_rule, false)
    };

    let count = names.len().min(urls.len()).min(30);
    let mut items = Vec::with_capacity(count);
    for i in 0..count {
        let full_url = resolve_url(&resp.final_url, &urls[i]);
        if full_url.is_empty() {
            continue;
        }
        items.push(SearchResultItem {
            source_id: source.id.clone(),
            source_name: source.name.clone(),
            title: names[i].clone(),
            author: authors
                .get(i)
                .cloned()
                .unwrap_or_else(|| "未知作者".to_string()),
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
) -> Vec<SearchResultItem> {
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

    let mut handles = Vec::with_capacity(targets.len());
    for src in targets {
        let kw = keyword.to_string();
        let proxy = proxy_url.to_string();
        handles.push(tokio::spawn(async move {
            search_single_source(&src, &kw, &proxy).await.unwrap_or_default()
        }));
    }

    let mut merged = Vec::new();
    for h in handles {
        if let Ok(mut list) = h.await {
            merged.append(&mut list);
        }
    }
    merged
}

pub async fn check_source_health(source: BookSource, proxy_url: String) -> SourceHealthResult {
    let start = Instant::now();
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
            let ok = (200..400).contains(&status);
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

pub async fn fetch_online_chapters(
    source: &BookSource,
    book_url: &str,
    proxy_url: &str,
) -> Result<Vec<ChapterMeta>, String> {
    let client = build_client(proxy_url, 15)?;
    let mut toc_url = book_url.to_string();

    // Optional intermediate detail page -> chapter list page
    if !source.chapter_page_rule.trim().is_empty() {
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

    for _page_guard in 0..30 {
        if !visited_pages.insert(toc_url.clone()) {
            break;
        }
        let resp = fetch_get(&client, &toc_url, Some(&source.host), &source.charset).await?;
        let doc = Html::parse_document(&resp.html);

        let titles = select_values(&doc, &source.chapter_title_rule, false);
        let urls = select_values(&doc, &source.chapter_url_rule, false);

        if titles.is_empty() || urls.is_empty() {
            // Automatic fallback to smart TOC extractor if site template shifted slightly
            if chapters.is_empty() {
                if let Ok(smart) = smart_extract_toc(&resp.html, &resp.final_url) {
                    return Ok(smart.chapters);
                }
            }
            break;
        }

        let n = titles.len().min(urls.len());
        for i in 0..n {
            let ch_url = resolve_url(&resp.final_url, &urls[i]);
            if ch_url.is_empty() || !seen_urls.insert(ch_url.clone()) {
                continue;
            }
            chapters.push(ChapterMeta {
                index: chapters.len(),
                title: titles[i].clone(),
                url: ch_url,
                cached: false,
            });
        }

        if source.chapter_next_url_rule.trim().is_empty() {
            break;
        }
        let next_candidates = select_values(&doc, &source.chapter_next_url_rule, false);
        let Some(next_href) = next_candidates.first() else {
            break;
        };
        let next_url = resolve_url(&resp.final_url, next_href);
        if next_url.is_empty() || next_url == toc_url {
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

    // Support up to 8 paginated sub-pages per chapter (common on Biquge mobile/web mirrors)
    for _ in 0..8 {
        if !visited.insert(page_url.clone()) {
            break;
        }
        let resp = fetch_get(&client, &page_url, referer, charset).await?;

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
            } else if !src.content_next_url_rule.trim().is_empty() {
                if let Some(href) = select_values(&doc, &src.content_next_url_rule, false).first() {
                    let resolved = resolve_url(&resp.final_url, href);
                    if !resolved.is_empty() && resolved != resp.final_url {
                        next = Some(resolved);
                    }
                }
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
            Some(next) if is_same_chapter_subpage(&chapter.url, &next) => {
                page_url = next;
            }
            _ => break,
        }
    }

    let extra_regex = source
        .map(|s| s.content_filter_regex.as_str())
        .filter(|s| !s.trim().is_empty());

    let cleaned = clean_novel_text(
        &combined_raw,
        enable_builtin_clean,
        custom_clean_rules,
        extra_regex,
    );

    // Strip redundant first paragraph if it duplicates the chapter title (common on Biquge pages)
    let mut paragraphs = cleaned.paragraphs;
    if let Some(first) = paragraphs.first() {
        let norm_first: String = first.chars().filter(|c| !c.is_whitespace()).collect();
        let norm_title: String = chapter.title.chars().filter(|c| !c.is_whitespace()).collect();
        if !norm_title.is_empty()
            && (norm_first == norm_title || norm_first.starts_with(&norm_title) && norm_first.chars().count() <= norm_title.chars().count() + 8)
        {
            paragraphs.remove(0);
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

/// Guard against accidentally concatenating the *next chapter* when looking for "下一页" pagination.
fn is_same_chapter_subpage(base_chapter_url: &str, candidate_url: &str) -> bool {
    let base_trimmed = base_chapter_url.trim_end_matches('/');
    let cand_trimmed = candidate_url.trim_end_matches('/');
    let stem_a = base_trimmed
        .rsplit('/')
        .next()
        .unwrap_or("")
        .split('.')
        .next()
        .unwrap_or("");
    let stem_b = cand_trimmed
        .rsplit('/')
        .next()
        .unwrap_or("")
        .split('.')
        .next()
        .unwrap_or("");
    if stem_a.is_empty() || stem_b.is_empty() {
        return false;
    }
    stem_b.starts_with(&format!("{stem_a}_"))
        || stem_b.starts_with(&format!("{stem_a}-"))
        || cand_trimmed.starts_with(&format!("{base_trimmed}/"))
        || candidate_url.contains("page=")
}

pub async fn test_rule_on_url(
    url: &str,
    mode: &str, // "toc" | "content"
    rule: &str,
    charset: &str,
    proxy_url: &str,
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

        let cleaned = clean_novel_text(&raw, true, &[], None);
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
