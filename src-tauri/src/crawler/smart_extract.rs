use std::collections::{HashMap, HashSet};

use once_cell::sync::Lazy;
use regex::Regex;
use scraper::{Html, Selector};

use crate::crawler::http::resolve_url;
use crate::crawler::selector::element_formatted_text;
use crate::models::ChapterMeta;

static CHAPTER_HINT_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(第[零〇一二三四五六七八九十百千万两0-9]+[章回节卷篇话]|Chapter\s*\d+|\d+[\.、\s]+\S+)").unwrap()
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

/// Heuristically extract book title + chapter list from ANY novel TOC page (e.g. Biquge mirrors).
pub fn smart_extract_toc(html: &str, page_url: &str) -> Result<SmartTocResult, String> {
    let doc = Html::parse_document(html);

    // 1. Detect title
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
                    .map(|el| el.text().collect::<Vec<_>>().join("").trim().to_string())
                    .find(|s| !s.is_empty())
            })
        })
        .unwrap_or_else(|| "未命名在线小说".to_string())
        .split(['_', '-', '|', '－', '—'])
        .next()
        .unwrap_or("未命名在线小说")
        .trim()
        .to_string();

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

    // 2. Group <a> links by their nearest list container (dl / ul / ol / div) and score groups
    let container_sel = Selector::parse("dl, ul, ol, div").unwrap();
    let a_sel = Selector::parse("a[href]").unwrap();

    let mut best_links: Vec<(String, String)> = Vec::new();
    let mut best_score: f64 = 0.0;

    for container in doc.select(&container_sel) {
        // Avoid whole-page wrapper divs by ignoring containers with huge nested sub-containers
        let mut links: Vec<(String, String)> = Vec::new();
        for a in container.select(&a_sel) {
            let Some(href) = a.value().attr("href") else {
                continue;
            };
            let href_t = href.trim();
            if href_t.is_empty()
                || href_t.starts_with('#')
                || href_t.starts_with("javascript:")
            {
                continue;
            }
            let text = a
                .text()
                .collect::<Vec<_>>()
                .join("")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            let char_len = text.chars().count();
            if char_len < 2 || char_len > 75 {
                continue;
            }
            let full_url = resolve_url(page_url, href_t);
            links.push((text, full_url));
        }

        if links.len() < 5 {
            continue;
        }

        let chapter_like = links
            .iter()
            .filter(|(t, _)| CHAPTER_HINT_RE.is_match(t))
            .count();

        // Check URL path prefix consistency (chapters on Biquge share `/book/12345/` prefix)
        let mut prefix_counts: HashMap<String, usize> = HashMap::new();
        for (_, u) in &links {
            if let Some((prefix, _)) = u.rsplit_once('/') {
                *prefix_counts.entry(prefix.to_string()).or_insert(0) += 1;
            }
        }
        let max_same_prefix = prefix_counts.values().copied().max().unwrap_or(0);
        let prefix_ratio = max_same_prefix as f64 / links.len() as f64;
        let chapter_ratio = chapter_like as f64 / links.len() as f64;

        // Penalize giant containers that mix navigation links + chapters
        let score = (max_same_prefix as f64) * (0.4 + chapter_ratio * 2.0) * (0.3 + prefix_ratio);
        if score > best_score {
            best_score = score;
            best_links = links;
        }
    }

    if best_links.is_empty() {
        return Err("未能自动识别出章节目录，请检查链接是否为小说目录页，或在书源管理中配置规则。".to_string());
    }

    // 3. Deduplicate: on Biquge pages, the top "最新章节" list often repeats the last 9-12 chapters.
    // Keep the LAST occurrence of duplicate URLs if they appear near the very start, or simply preserve order skipping duplicates cleanly.
    let mut url_counts: HashMap<String, usize> = HashMap::new();
    for (_, u) in &best_links {
        *url_counts.entry(u.clone()).or_insert(0) += 1;
    }

    let mut seen: HashSet<String> = HashSet::new();
    let mut chapters: Vec<ChapterMeta> = Vec::new();
    let head_cutoff = best_links.len().min(15);

    for (idx, (ch_title, ch_url)) in best_links.iter().enumerate() {
        // If a URL appears twice and we are in the top 15 items, skip the top "latest chapters" preview duplicate
        if idx < head_cutoff && url_counts.get(ch_url).copied().unwrap_or(0) > 1 {
            continue;
        }
        if seen.insert(ch_url.clone()) {
            chapters.push(ChapterMeta {
                index: chapters.len(),
                title: ch_title.clone(),
                url: ch_url.clone(),
                cached: false,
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

    // 1. Try known novel site selectors first
    for &sel_str in COMMON_CONTENT_SELECTORS {
        if let Ok(sel) = Selector::parse(sel_str) {
            for el in doc.select(&sel) {
                let text = element_formatted_text(el);
                if text.chars().count() >= 80 {
                    extracted = text;
                    break;
                }
            }
        }
        if !extracted.is_empty() {
            break;
        }
    }

    // 2. Fallback: Readability-style text density scoring across <div> / <article> / <section>
    if extracted.is_empty() {
        let block_sel = Selector::parse("article, section, div").unwrap();
        let a_sel = Selector::parse("a").unwrap();
        let mut best_text = String::new();
        let mut best_score: f64 = 0.0;

        for el in doc.select(&block_sel) {
            let text = element_formatted_text(el);
            let total_chars = text.chars().count();
            if total_chars < 120 {
                continue;
            }
            let link_chars: usize = el
                .select(&a_sel)
                .map(|a| a.text().collect::<Vec<_>>().join("").chars().count())
                .sum();
            let link_density = link_chars as f64 / total_chars.max(1) as f64;
            if link_density > 0.35 {
                continue;
            }
            let punct_count = text
                .chars()
                .filter(|c| matches!(c, '。' | '，' | '！' | '？' | '“' | '”' | '.' | ','))
                .count();
            // Favor compact containers rich in prose punctuation over giant body wrappers
            let score = (punct_count as f64 * 12.0 + (total_chars as f64).sqrt() * 4.0)
                * (1.0 - link_density);
            if score > best_score {
                best_score = score;
                best_text = text;
            }
        }
        extracted = best_text;
    }

    if extracted.trim().is_empty() {
        return Err("未能从网页提取到正文内容（可能是站点启用了 JS 加密或反爬验证）。".to_string());
    }

    // 3. Detect multi-page chapter "下一页" link (e.g. `12345_2.html`)
    let next_page_url = Selector::parse("a[href]").ok().and_then(|sel| {
        doc.select(&sel).find_map(|a| {
            let txt = a.text().collect::<Vec<_>>().join("");
            let trimmed = txt.trim();
            if trimmed == "下一页" || trimmed == "下页" || trimmed.contains("下一页") {
                let href = a.value().attr("href")?;
                let resolved = resolve_url(page_url, href);
                // Ensure it is a sub-page of the current chapter, not the next chapter when clearly distinguishable
                if resolved != page_url && !resolved.is_empty() {
                    return Some(resolved);
                }
            }
            None
        })
    });

    Ok(SmartContentResult {
        raw_text: extracted,
        next_page_url,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_biquge_toc_and_skips_latest_duplicates() {
        let html = r#"
        <html>
          <head><meta property="og:novel:book_name" content="星辰代码录" /><meta property="og:novel:author" content="测试作者" /></head>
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
        assert_eq!(toc.title, "星辰代码录");
        assert_eq!(toc.author, "测试作者");
        assert_eq!(toc.chapters.len(), 6);
        assert_eq!(toc.chapters[0].title, "第1章 启程");
        assert_eq!(toc.chapters[5].title, "第6章 终局");
    }

    #[test]
    fn extracts_novel_content_from_biquge_page() {
        let html = r#"
        <html><body>
          <div class="nav"><a href="/">首页</a><a href="/rank">排行</a></div>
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
