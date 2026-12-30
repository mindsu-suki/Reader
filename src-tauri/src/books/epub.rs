use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;

use once_cell::sync::Lazy;
use regex::{Captures, Regex};
use scraper::{ElementRef, Html, Node, Selector};
use zip::ZipArchive;

use crate::books::txt::{decode_xml_or_html_bytes, ParsedChapter, ParsedLocalBook};
use crate::cleaner::CompiledCleaner;
use crate::models::{ChapterMeta, CleanRule};

const MAX_ZIP_ENTRY_BYTES: u64 = 16 * 1024 * 1024;

static SELF_CLOSING_NON_VOID_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?i)<(title|script|style|textarea|iframe|div|p|span|h[1-6]|a|li|blockquote|pre)(\s[^>]*)?/>"#)
        .unwrap()
});

fn resolve_zip_path(base_dir: &str, href: &str) -> String {
    let normalized_href = href.replace('\\', "/");
    let no_frag = normalized_href
        .split('#')
        .next()
        .unwrap_or(&normalized_href);
    let clean_href = no_frag.split('?').next().unwrap_or(no_frag);
    let decoded = percent_encoding::percent_decode_str(clean_href)
        .decode_utf8_lossy()
        .to_string();

    let combined = if decoded.starts_with('/') || base_dir.is_empty() {
        decoded
    } else {
        format!("{base_dir}/{decoded}")
    };

    let mut parts: Vec<&str> = Vec::new();
    for seg in combined.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    parts.join("/")
}

fn read_zip_entry(archive: &mut ZipArchive<File>, name: &str) -> Option<Vec<u8>> {
    let file = archive.by_name(name).ok()?;
    let mut buf = Vec::new();
    file.take(MAX_ZIP_ENTRY_BYTES).read_to_end(&mut buf).ok()?;
    Some(buf)
}

fn parse_xml_tolerant<'a>(raw: &'a str, fallback_buf: &'a mut String) -> Result<roxmltree::Document<'a>, roxmltree::Error> {
    if let Ok(doc) = roxmltree::Document::parse(raw) {
        return Ok(doc);
    }
    *fallback_buf = raw
        .replace("&nbsp;", "&#160;")
        .replace("&mdash;", "&#8212;")
        .replace("&ndash;", "&#8211;")
        .replace("&copy;", "&#169;")
        .replace("&hellip;", "&#8230;")
        .replace("&ldquo;", "&#8220;")
        .replace("&rdquo;", "&#8221;")
        .replace("&lsquo;", "&#8216;")
        .replace("&rsquo;", "&#8217;");
    roxmltree::Document::parse(fallback_buf.as_str())
}

fn normalize_inline_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn flush_paragraph(buf: &mut String, out: &mut Vec<String>) {
    let cleaned = normalize_inline_ws(buf);
    if !cleaned.is_empty() {
        out.push(cleaned);
    }
    buf.clear();
}

fn is_block_tag(tag: &str) -> bool {
    matches!(
        tag,
        "p" | "div"
            | "section"
            | "article"
            | "blockquote"
            | "h1"
            | "h2"
            | "h3"
            | "h4"
            | "h5"
            | "h6"
            | "li"
            | "ul"
            | "ol"
            | "tr"
            | "pre"
            | "dd"
            | "dt"
            | "dl"
            | "table"
            | "header"
            | "footer"
            | "figcaption"
    )
}

fn walk_body_node(el: ElementRef<'_>, inline_buf: &mut String, paragraphs: &mut Vec<String>) {
    let tag = el.value().name().to_ascii_lowercase();
    if matches!(tag.as_str(), "script" | "style" | "noscript" | "svg") {
        return;
    }
    if tag == "br" || tag == "hr" {
        flush_paragraph(inline_buf, paragraphs);
        return;
    }

    let block = is_block_tag(&tag);
    if block {
        flush_paragraph(inline_buf, paragraphs);
    }

    let is_pre = tag == "pre";
    for child in el.children() {
        match child.value() {
            Node::Text(t) => {
                if is_pre {
                    for (i, line) in t.split('\n').enumerate() {
                        if i > 0 {
                            flush_paragraph(inline_buf, paragraphs);
                        }
                        inline_buf.push_str(line);
                    }
                } else {
                    // Collapse source pretty-print line breaks without splitting sentences
                    for piece in t.split(['\r', '\n']) {
                        let trimmed = piece.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        if !inline_buf.is_empty() {
                            let prev_ascii = inline_buf
                                .chars()
                                .last()
                                .map(|c| c.is_ascii_alphanumeric())
                                .unwrap_or(false);
                            let next_ascii = trimmed
                                .chars()
                                .next()
                                .map(|c| c.is_ascii_alphanumeric())
                                .unwrap_or(false);
                            if prev_ascii && next_ascii {
                                inline_buf.push(' ');
                            }
                        }
                        inline_buf.push_str(trimmed);
                    }
                }
            }
            Node::Element(_) => {
                if let Some(child_el) = ElementRef::wrap(child) {
                    walk_body_node(child_el, inline_buf, paragraphs);
                }
            }
            _ => {}
        }
    }

    if block {
        flush_paragraph(inline_buf, paragraphs);
    }
}

fn expand_self_closing_non_void_tags(html: &str) -> String {
    SELF_CLOSING_NON_VOID_RE
        .replace_all(html, |caps: &Captures| {
            let tag = &caps[1];
            let attrs = caps.get(2).map(|m| m.as_str()).unwrap_or("");
            format!("<{tag}{attrs}></{tag}>")
        })
        .into_owned()
}

fn extract_xhtml_text(html: &str) -> (Option<String>, String) {
    let normalized = expand_self_closing_non_void_tags(html);
    let doc = Html::parse_document(&normalized);

    // Priority order: body h1 -> body h2 -> body h3 -> head title
    let mut title = None;
    for sel_str in ["body h1", "body h2", "body h3", "head title"] {
        if let Ok(sel) = Selector::parse(sel_str) {
            if let Some(found) = doc
                .select(&sel)
                .map(|el| normalize_inline_ws(&el.text().collect::<Vec<_>>().join("")))
                .find(|t| !t.is_empty() && t.chars().count() <= 80)
            {
                title = Some(found);
                break;
            }
        }
    }

    let mut paragraphs = Vec::new();
    let mut inline_buf = String::new();
    if let Ok(body_sel) = Selector::parse("body") {
        if let Some(body) = doc.select(&body_sel).next() {
            walk_body_node(body, &mut inline_buf, &mut paragraphs);
            flush_paragraph(&mut inline_buf, &mut paragraphs);
        }
    }

    (title, paragraphs.join("\n"))
}

fn is_html_media_type(media: &str, path: &str) -> bool {
    if !media.trim().is_empty() {
        let lower = media.to_ascii_lowercase();
        return matches!(lower.as_str(), "application/xhtml+xml" | "text/html");
    }
    let lower_path = path.to_ascii_lowercase();
    lower_path.ends_with(".xhtml") || lower_path.ends_with(".html") || lower_path.ends_with(".htm")
}

fn parse_ncx_titles(archive: &mut ZipArchive<File>, ncx_path: &str) -> HashMap<String, String> {
    let mut toc_titles = HashMap::new();
    let ncx_dir = ncx_path
        .rsplit_once('/')
        .map(|(d, _)| d.to_string())
        .unwrap_or_default();
    let Some(ncx_bytes) = read_zip_entry(archive, ncx_path) else {
        return toc_titles;
    };
    let ncx_xml = decode_xml_or_html_bytes(&ncx_bytes);
    let mut fallback = String::new();
    let Ok(ncx_doc) = parse_xml_tolerant(&ncx_xml, &mut fallback) else {
        return toc_titles;
    };

    for nav in ncx_doc
        .descendants()
        .filter(|n| n.tag_name().name() == "navPoint")
    {
        // Only inspect direct child navLabel/content so parent volume labels never steal child src
        let label = nav
            .children()
            .find(|n| n.tag_name().name() == "navLabel")
            .and_then(|nl| nl.descendants().find(|n| n.tag_name().name() == "text"))
            .and_then(|n| n.text())
            .map(normalize_inline_ws);
        let src = nav
            .children()
            .find(|n| n.tag_name().name() == "content")
            .and_then(|n| n.attribute("src"))
            .map(|s| resolve_zip_path(&ncx_dir, s));
        if let (Some(l), Some(s)) = (label, src) {
            if !l.is_empty() && !s.is_empty() {
                toc_titles.entry(s).or_insert(l);
            }
        }
    }
    toc_titles
}

fn parse_epub3_nav_titles(archive: &mut ZipArchive<File>, nav_path: &str) -> HashMap<String, String> {
    let mut toc_titles = HashMap::new();
    let nav_dir = nav_path
        .rsplit_once('/')
        .map(|(d, _)| d.to_string())
        .unwrap_or_default();
    let Some(nav_bytes) = read_zip_entry(archive, nav_path) else {
        return toc_titles;
    };
    let nav_html = expand_self_closing_non_void_tags(&decode_xml_or_html_bytes(&nav_bytes));
    let doc = Html::parse_document(&nav_html);
    let Ok(a_sel) = Selector::parse("nav a[href]") else {
        return toc_titles;
    };
    for a in doc.select(&a_sel) {
        let Some(href) = a.value().attr("href") else {
            continue;
        };
        let label = normalize_inline_ws(&a.text().collect::<Vec<_>>().join(""));
        let resolved = resolve_zip_path(&nav_dir, href);
        if !label.is_empty() && !resolved.is_empty() {
            toc_titles.entry(resolved).or_insert(label);
        }
    }
    toc_titles
}

pub fn parse_epub_file(
    path: &Path,
    enable_builtin_clean: bool,
    custom_clean_rules: &[CleanRule],
) -> Result<ParsedLocalBook, String> {
    let file = File::open(path).map_err(|e| format!("打开 EPUB 失败: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("EPUB ZIP 结构无效: {e}"))?;

    // 1. Locate OPF via META-INF/container.xml
    let container_bytes = read_zip_entry(&mut archive, "META-INF/container.xml")
        .ok_or_else(|| "EPUB 缺少 META-INF/container.xml".to_string())?;
    let container_xml = decode_xml_or_html_bytes(&container_bytes);
    let mut container_fallback = String::new();
    let container_doc = parse_xml_tolerant(&container_xml, &mut container_fallback)
        .map_err(|e| format!("解析 container.xml 失败: {e}"))?;

    let raw_opf_path = container_doc
        .descendants()
        .find(|n| n.has_tag_name("rootfile"))
        .and_then(|n| n.attribute("full-path"))
        .ok_or_else(|| "EPUB 未找到 OPF 路径".to_string())?;
    let opf_path = resolve_zip_path("", raw_opf_path);

    let opf_dir = opf_path
        .rsplit_once('/')
        .map(|(d, _)| d.to_string())
        .unwrap_or_default();

    let opf_bytes = read_zip_entry(&mut archive, &opf_path)
        .ok_or_else(|| format!("无法读取 OPF 文件: {opf_path}"))?;
    let opf_xml = decode_xml_or_html_bytes(&opf_bytes);
    let mut opf_fallback = String::new();
    let opf_doc =
        parse_xml_tolerant(&opf_xml, &mut opf_fallback).map_err(|e| format!("解析 OPF 失败: {e}"))?;

    // 2. Metadata
    let title = opf_doc
        .descendants()
        .find(|n| n.tag_name().name() == "title")
        .and_then(|n| n.text())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            path.file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "未命名 EPUB".to_string())
        });

    let author = opf_doc
        .descendants()
        .find(|n| n.tag_name().name() == "creator")
        .and_then(|n| n.text())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "本地 EPUB".to_string());

    // 3. Manifest & Navigation pointers
    let mut manifest: HashMap<String, (String, String)> = HashMap::new();
    let mut ncx_href: Option<String> = None;
    let mut nav_href: Option<String> = None;
    for node in opf_doc.descendants().filter(|n| n.tag_name().name() == "item") {
        if let (Some(id), Some(href)) = (node.attribute("id"), node.attribute("href")) {
            let media = node.attribute("media-type").unwrap_or("").to_string();
            let resolved = resolve_zip_path(&opf_dir, href);
            if media == "application/x-dtbncx+xml" || href.to_ascii_lowercase().ends_with(".ncx") {
                ncx_href = Some(resolved.clone());
            }
            if node
                .attribute("properties")
                .map(|p| p.split_whitespace().any(|tok| tok == "nav"))
                .unwrap_or(false)
            {
                nav_href = Some(resolved.clone());
            }
            manifest.insert(id.to_string(), (resolved, media));
        }
    }

    // 4. Parse NCX or EPUB 3 NAV titles
    let mut toc_titles = ncx_href
        .as_deref()
        .map(|p| parse_ncx_titles(&mut archive, p))
        .unwrap_or_default();
    if toc_titles.is_empty() {
        if let Some(nav_path) = nav_href.as_deref() {
            toc_titles = parse_epub3_nav_titles(&mut archive, nav_path);
        }
    }

    // 5. Walk spine in reading order
    let cleaner = CompiledCleaner::new(enable_builtin_clean, custom_clean_rules, None, false);
    let mut chapters = Vec::new();
    for itemref in opf_doc
        .descendants()
        .filter(|n| n.tag_name().name() == "itemref")
    {
        if itemref
            .attribute("linear")
            .map(|v| v.eq_ignore_ascii_case("no"))
            .unwrap_or(false)
        {
            continue;
        }
        let Some(idref) = itemref.attribute("idref") else {
            continue;
        };
        let Some((href_path, media)) = manifest.get(idref) else {
            continue;
        };
        if !is_html_media_type(media, href_path) {
            continue;
        }
        let Some(html_bytes) = read_zip_entry(&mut archive, href_path) else {
            continue;
        };
        let html = decode_xml_or_html_bytes(&html_bytes);
        let (detected_title, raw_text) = extract_xhtml_text(&html);
        let cleaned = cleaner.clean(&raw_text);
        let mut paragraphs = cleaned.paragraphs;
        if paragraphs.is_empty() {
            continue;
        }

        let idx = chapters.len();
        let ch_title = toc_titles
            .get(href_path)
            .cloned()
            .or(detected_title)
            .unwrap_or_else(|| format!("第 {} 章", idx + 1));

        // Deduplicate heading repeated as the first paragraph
        if let Some(first) = paragraphs.first() {
            let norm_first: String = first.chars().filter(|c| !c.is_whitespace()).collect();
            let norm_title: String = ch_title.chars().filter(|c| !c.is_whitespace()).collect();
            if !norm_title.is_empty() && norm_first == norm_title {
                paragraphs.remove(0);
            }
        }
        if paragraphs.is_empty() {
            continue;
        }

        chapters.push(ParsedChapter {
            meta: ChapterMeta {
                index: idx,
                title: ch_title,
                url: String::new(),
                cached: true,
                remote_index: None,
            },
            paragraphs,
            raw_char_count: cleaned.raw_char_count,
            cleaned_ads_count: cleaned.cleaned_ads_count,
        });
    }

    if chapters.is_empty() {
        return Err("未能从 EPUB 提取到有效章节正文".to_string());
    }

    Ok(ParsedLocalBook {
        title,
        author,
        chapters,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_zip_path_with_query_slash_and_backslash() {
        assert_eq!(
            resolve_zip_path("OEBPS", "chapter1.xhtml?p=1#sec2"),
            "OEBPS/chapter1.xhtml"
        );
        assert_eq!(
            resolve_zip_path("OEBPS", "/Text/ch1.xhtml"),
            "Text/ch1.xhtml"
        );
        assert_eq!(
            resolve_zip_path("OEBPS", r"Text\My%20Ch1.xhtml"),
            "OEBPS/Text/My Ch1.xhtml"
        );
    }

    #[test]
    fn extracts_direct_body_text_and_handles_self_closing_title() {
        let html = r#"<html><head><title/></head><body><h1>第一章 初遇</h1>第一段正文<br/>第二段正文<blockquote>引用内容</blockquote></body></html>"#;
        let (title, body) = extract_xhtml_text(html);
        assert_eq!(title.as_deref(), Some("第一章 初遇"));
        assert!(body.contains("第一段正文"));
        assert!(body.contains("第二段正文"));
        assert!(body.contains("引用内容"));
    }
}
