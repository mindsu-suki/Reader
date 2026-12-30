use std::collections::{HashMap, HashSet};

use once_cell::sync::Lazy;
use regex::Regex;
use scraper::{ElementRef, Html, Selector};

use crate::crawler::engine::is_same_chapter_subpage;
use crate::crawler::http::{normalize_url_key, resolve_url};
use crate::crawler::selector::{element_formatted_text, element_plain_text};
use crate::models::ChapterMeta;

static CHAPTER_HINT_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(第[零〇一二三四五六七八九十百千万两0-9]+[章回节卷篇话]|Chapter\s*\d+|\d+[\.、\s]+\S+|^[序楔终]$)").unwrap()
});

static COMMON_CONTENT_SELECTORS: &[&str] = &[
    "#content",
    "#chaptercontent",
    "#booktxt",
    "#BookText",
    "#article",
    "#htmlContent",
    "#nr1",
    "#txtContent",
    "#chapterContent",
    ".read-content",
    ".txtnav",
    ".showtxt",
    ".content_detail",
    ".book_content",
    "article .content",
    "div.content",
];

pub struct SmartTocResult {
    pub title: String,
    pub author: String,
    pub chapters: Vec<ChapterMeta>,
}

fn is_noise_container(el: ElementRef<'_>) -> bool {
    let tag = el.value().name();
    if matches!(tag, "header" | "footer" | "nav" | "aside") {
        return true;
    }
    let id_cls = format!(
        "{} {}",
        el.value().attr("id").unwrap_or(""),
        el.value().attr("class").unwrap_or("")
    )
    .to_ascii_lowercase();
    id_cls.contains("comment")
        || id_cls.contains("footer")
        || id_cls.contains("copyright")
        || id_cls.contains("recommend")
        || id_cls.contains("sidebar")
}

/// Heuristically extract book title + chapter list from ANY novel TOC page (e.g. Biquge mirrors).
pub fn smart_extract_toc(html: &str, page_url: &str) -> Result<SmartTocResult, String> {
    let doc = Html::parse_document(html);

    // 1. Detect title — do NOT truncate structured og:novel:book_name on hyphens/underscores
    let title = Selector::parse("meta[property='og:novel:book_name'], meta[property='og:title']")
        .ok()
        .and_then(|sel| {
            doc.select(&sel)
                .next()
                .and_then(|el| el.value().attr("content"))
                .map(|s| s.trim().to_string())
        })
        .filter(|s| !s.is_empty())
        .or_else(|| {
            Selector::parse("h1, title").ok().and_then(|sel| {
                doc.select(&sel)
                    .map(|el| element_plain_text(el))
                    .find(|s| !s.is_empty())
                    .map(|s| {
                        s.split(['_', '-', '|', '－', '—'])
                            .next()
                            .unwrap_or(&s)
                            .trim()
                            .to_string()
                    })
            })
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "未命名在线小说".to_string());

    let author = Selector::parse("meta[property='og:novel:author'], meta[name='author']")
        .ok()
        .and_then(|sel| {
            doc.select(&sel)
                .next()
                .and_then(|el| el.value().attr("content"))
                .map(|s| s.trim().to_string())
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "网页直连".to_string());

    // 2. Group <a> links by container and score groups (favor compact high-purity chapter lists)
    let container_sel = Selector::parse("dl, ul, ol, div").unwrap();
    let a_sel = Selector::parse("a[href]").unwrap();

    let mut best_links: Vec<(String, String)> = Vec::new();
    let mut best_score: f64 = 0.0;

    for container in doc.select(&container_sel) {
        if is_noise_container(container) {
            continue;
        }
        let mut links: Vec<(String, String)> = Vec::new();
        for a in container.select(&a_sel) {
            let Some(href) = a.value().attr("href") else {
                continue;
            };
            let full_url = resolve_url(page_url, href);
            if full_url.is_empty() {
                continue;
            }
            let text = element_plain_text(a);
            let char_len = text.chars().count();
            if char_len == 0 || char_len > 75 {
                continue;
            }
            if char_len == 1 && !CHAPTER_HINT_RE.is_match(&text) {
                continue;
            }
            links.push((text, full_url));
        }

        if links.len() < 2 {
            continue;
        }

        let chapter_like = links
            .iter()
            .filter(|(t, _)| CHAPTER_HINT_RE.is_match(t))
            .count();
        let chapter_ratio = chapter_like as f64 / links.len() as f64;
        if links.len() < 5 && chapter_ratio < 0.7 {
            continue;
        }

        // Check URL path prefix consistency (chapters on Biquge share `/book/12345/` prefix)
        let mut prefix_counts: HashMap<String, usize> = HashMap::new();
        for (_, u) in &links {
            if let Some((prefix, _)) = u.rsplit_once('/') {
                *prefix_counts.entry(prefix.to_string()).or_insert(0) += 1;
            }
        }
        let max_same_prefix = prefix_counts.values().copied().max().unwrap_or(0);
        let prefix_ratio = max_same_prefix as f64 / links.len() as f64;

        // Slightly penalize giant outer wrappers so inner chapter lists win ties
        let child_div_penalty = 1.0
            / (1.0
                + (container
                    .children()
                    .filter(|c| c.value().as_element().map(|e| e.name() == "div").unwrap_or(false))
                    .count() as f64)
                    * 0.08);
        let score = (max_same_prefix as f64)
            * (0.4 + chapter_ratio * 2.0)
            * (0.3 + prefix_ratio)
            * child_div_penalty;
        if score > best_score {
            best_score = score;
            best_links = links;
        }
    }

    if best_links.is_empty() {
        return Err(
            "未能自动识别出章节目录，请检查链接是否为小说目录页，或在书源管理中配置规则。"
                .to_string(),
        );
    }

    // 3. Deduplicate: drop Biquge top "最新章节" preview duplicates while preserving chapter 1
    // even if a late footer link like "开始阅读" points back to chapter 1.
    let mut url_indices: HashMap<String, Vec<usize>> = HashMap::new();
    for (idx, (_, u)) in best_links.iter().enumerate() {
        url_indices
            .entry(normalize_url_key(u))
            .or_default()
            .push(idx);
    }

    let preview_cutoff = (best_links.len() / 3).min(30);
    let mut drop_indices: HashSet<usize> = HashSet::new();
    for positions in url_indices.values() {
        if positions.len() >= 2 {
            // If an earlier occurrence is inside the top preview window AND the later copy is also a
            // real chapter heading (not a footer "开始阅读" CTA button), drop the preview copy.
            let first = positions[0];
            let last = *positions.last().unwrap();
            let last_title = &best_links[last].0;
            if first < preview_cutoff && last >= preview_cutoff {
                for &p in &positions[..positions.len() - 1] {
                    let is_chapter_copy =
                        best_links[p].0 == *last_title || CHAPTER_HINT_RE.is_match(last_title);
                    if p < preview_cutoff && is_chapter_copy {
                        drop_indices.insert(p);
                    }
                }
            }
        }
    }

    let mut seen: HashSet<String> = HashSet::new();
    let mut chapters: Vec<ChapterMeta> = Vec::new();
    for (idx, (ch_title, ch_url)) in best_links.iter().enumerate() {
        if drop_indices.contains(&idx) {
            continue;
        }
        let key = normalize_url_key(ch_url);
        if seen.insert(key) {
            chapters.push(ChapterMeta {
                index: chapters.len(),
                title: ch_title.clone(),
                url: ch_url.clone(),
                cached: false,
                remote_index: None,
            });
        }
    }

    if chapters.is_empty() {
        return Err("目录去重后为空，请换一个目录链接试试。".to_string());
    }

    Ok(SmartTocResult {
        title,
        author,
        chapters,
    })
}

pub struct SmartContentResult {
    pub raw_text: String,
    pub next_page_url: Option<String>,
}

/// Heuristically extract chapter text & optional "next page" (章节分页) link from any novel page.
pub fn smart_extract_content(html: &str, page_url: &str) -> Result<SmartContentResult, String> {
    let doc = Html::parse_document(html);

    let mut extracted = String::new();
    let mut short_id_candidate = String::new();

    // 1. Try known novel site selectors first — pick the longest match
    for &sel_str in COMMON_CONTENT_SELECTORS {
        if let Ok(sel) = Selector::parse(sel_str) {
            let mut best_local = String::new();
            let mut best_local_len = 0usize;
            for el in doc.select(&sel) {
                let text = element_formatted_text(el);
                let len = text.chars().count();
                if len > best_local_len {
                    best_local_len = len;
                    best_local = text;
                }
            }
            if best_local_len >= 80 {
                extracted = best_local;
                break;
            }
            if sel_str.starts_with('#')
                && best_local_len >= 10
                && best_local_len > short_id_candidate.chars().count()
            {
                short_id_candidate = best_local;
            }
        }
    }

    // 2. Fallback: Readability-style scoring that favors compact prose blocks over outer wrappers
    if extracted.is_empty() {
        let block_sel = Selector::parse("article, section, div").unwrap();
        let a_sel = Selector::parse("a").unwrap();
        let mut best_text = String::new();
        let mut best_score: f64 = 0.0;

        for el in doc.select(&block_sel) {
            if is_noise_container(el) {
                continue;
            }
            let text = element_formatted_text(el);
            let total_chars = text.chars().count();
            if total_chars < 120 {
                continue;
            }
            let link_chars: usize = el
                .select(&a_sel)
                .map(|a| element_plain_text(a).chars().count())
                .sum();
            let link_density = link_chars as f64 / total_chars.max(1) as f64;
            if link_density > 0.35 {
                continue;
            }
            let punct_count = text
                .chars()
                .filter(|c| matches!(c, '。' | '，' | '！' | '？' | '“' | '”' | '.' | ','))
                .count();
            // Penalize wrapper divs with many nested block children
            let nested_blocks = el
                .children()
                .filter(|c| {
                    c.value()
                        .as_element()
                        .map(|e| matches!(e.name(), "div" | "section" | "article" | "header" | "footer"))
                        .unwrap_or(false)
                })
                .count();
            let wrapper_penalty = 1.0 / (1.0 + nested_blocks as f64 * 0.25);
            let score = (punct_count as f64 * 12.0 + (total_chars as f64).sqrt() * 4.0)
                * (1.0 - link_density)
                * wrapper_penalty;
            if score > best_score {
                best_score = score;
                best_text = text;
            }
        }
        extracted = if best_text.is_empty() {
            short_id_candidate
        } else {
            best_text
        };
    }

    if extracted.trim().is_empty() {
        return Err("未能从网页提取到正文内容（可能是站点启用了 JS 加密或反爬验证）。".to_string());
    }

    // 3. Detect multi-page chapter "下一页" link (exact match preferred, http(s) only, same-chapter preferred)
    let page_key = normalize_url_key(page_url);
    let mut exact_subpage: Option<String> = None;
    let mut exact_any: Option<String> = None;
    let mut fuzzy_subpage: Option<String> = None;

    if let Ok(sel) = Selector::parse("a[href]") {
        for a in doc.select(&sel) {
            let trimmed = element_plain_text(a);
            if trimmed.is_empty() {
                continue;
            }
            let Some(href) = a.value().attr("href") else {
                continue;
            };
            let resolved = resolve_url(page_url, href);
            if resolved.is_empty() || normalize_url_key(&resolved) == page_key {
                continue;
            }
            let is_exact = trimmed == "下一页" || trimmed == "下页";
            let is_fuzzy = trimmed.contains("下一页");
            let is_sub = is_same_chapter_subpage(page_url, &resolved);

            if is_exact && is_sub {
                exact_subpage = Some(resolved);
                break;
            } else if is_exact && exact_any.is_none() {
                exact_any = Some(resolved);
            } else if is_fuzzy && is_sub && fuzzy_subpage.is_none() {
                fuzzy_subpage = Some(resolved);
            }
        }
    }

    Ok(SmartContentResult {
        raw_text: extracted,
        next_page_url: exact_subpage.or(fuzzy_subpage).or(exact_any),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_biquge_toc_and_skips_latest_duplicates() {
        let html = r#"
        <html>
          <head><meta property="og:novel:book_name" content="Re:Zero-从零开始" /><meta property="og:novel:author" content="测试作者" /></head>
          <body>
            <div class="listmain"><dl>
              <dt>最新章节</dt>
              <dd><a href="/book/1/6.html">第6章 终局</a></dd>
              <dd><a href="/book/1/5.html">第5章 破晓</a></dd>
              <dt>正文目录</dt>
              <dd><a href="/book/1/1.html">第1章 启程</a></dd>
              <dd><a href="/book/1/2.html">第2章 暗潮</a></dd>
              <dd><a href="/book/1/3.html">第3章 迷雾</a></dd>
              <dd><a href="/book/1/4.html">第4章 觉醒</a></dd>
              <dd><a href="/book/1/5.html">第5章 破晓</a></dd>
              <dd><a href="/book/1/6.html">第6章 终局</a></dd>
            </dl></div>
          </body>
        </html>
        "#;
        let toc = smart_extract_toc(html, "https://example.com/book/1/").unwrap();
        assert_eq!(toc.title, "Re:Zero-从零开始");
        assert_eq!(toc.author, "测试作者");
        assert_eq!(toc.chapters.len(), 6);
        assert_eq!(toc.chapters[0].title, "第1章 启程");
        assert_eq!(toc.chapters[5].title, "第6章 终局");
    }

    #[test]
    fn keeps_chapter_one_when_footer_links_start_reading() {
        let html = r#"
        <html><body>
          <div class="listmain"><dl>
            <dd><a href="/book/1/1.html">第1章 启程</a></dd>
            <dd><a href="/book/1/2.html">第2章 暗潮</a></dd>
            <dd><a href="/book/1/3.html">第3章 迷雾</a></dd>
            <dd><a href="/book/1/4.html">第4章 觉醒</a></dd>
            <dd><a href="/book/1/5.html">第5章 破晓</a></dd>
            <dd><a href="/book/1/6.html">第6章 终局</a></dd>
            <dd><a href="/book/1/1.html">开始阅读</a></dd>
          </dl></div>
        </body></html>
        "#;
        let toc = smart_extract_toc(html, "https://example.com/book/1/").unwrap();
        assert_eq!(toc.chapters[0].title, "第1章 启程");
        assert_eq!(toc.chapters.len(), 6);
    }

    #[test]
    fn extracts_novel_content_from_biquge_page() {
        let html = r#"
        <html><body>
          <div class="nav"><a href="/">首页</a><a href="/rank">排行</a></div>
          <a href="javascript:void(0)">下一页</a>
          <div id="content">
            <p>夜雨敲打着玻璃窗，服务器机房的指示灯有节奏地闪烁着，如同静默的星辰。</p>
            <p>他轻轻合上笔记本，听见远处传来一阵脚步声，随即按下了快捷键，屏幕瞬间恢复成一行行严谨的源码。</p>
          </div>
          <a href="/book/1/1_2.html">下一页</a>
        </body></html>
        "#;
        let res = smart_extract_content(html, "https://example.com/book/1/1.html").unwrap();
        assert!(res.raw_text.contains("夜雨敲打着玻璃窗"));
        assert_eq!(
            res.next_page_url.as_deref(),
            Some("https://example.com/book/1/1_2.html")
        );
    }
}
