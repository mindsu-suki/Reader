use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;

use scraper::{Html, Selector};
use zip::ZipArchive;

use crate::books::txt::{decode_bytes_auto, ParsedLocalBook};
use crate::cleaner::clean_novel_text;
use crate::models::{ChapterMeta, CleanRule};

fn resolve_zip_path(base_dir: &str, href: &str) -> String {
    let clean_href = href.split('#').next().unwrap_or(href);
    let decoded = percent_encoding::percent_decode_str(clean_href)
        .decode_utf8_lossy()
        .to_string();

    let combined = if base_dir.is_empty() {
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
    let mut file = archive.by_name(name).ok()?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf).ok()?;
    Some(buf)
}

fn extract_xhtml_text(html: &str) -> (Option<String>, String) {
    let doc = Html::parse_document(html);

    let title = Selector::parse("h1, h2, h3, title")
        .ok()
        .and_then(|sel| {
            doc.select(&sel)
                .map(|el| el.text().collect::<Vec<_>>().join("").trim().to_string())
                .find(|t| !t.is_empty() && t.chars().count() <= 80)
        });

    let mut lines = Vec::new();
    if let Ok(sel) = Selector::parse("body p, body div, body h1, body h2, body h3, body li") {
        for el in doc.select(&sel) {
            // Skip container divs that wrap child paragraphs to avoid duplicate text
            if el.value().name() == "div" {
                let has_block_child = el.children().any(|c| {
                    c.value()
                        .as_element()
                        .map(|e| matches!(e.name(), "p" | "div" | "h1" | "h2" | "h3" | "section"))
                        .unwrap_or(false)
                });
                if has_block_child {
                    continue;
                }
            }
            let txt = el.text().collect::<Vec<_>>().join("");
            let trimmed = txt.trim();
            if !trimmed.is_empty() {
                lines.push(trimmed.to_string());
            }
        }
    }

    if lines.is_empty() {
        if let Ok(body_sel) = Selector::parse("body") {
            if let Some(body) = doc.select(&body_sel).next() {
                lines.push(body.text().collect::<Vec<_>>().join("\n"));
            }
        }
    }

    (title, lines.join("\n"))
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
    let container_xml = decode_bytes_auto(&container_bytes);
    let container_doc =
        roxmltree::Document::parse(&container_xml).map_err(|e| format!("解析 container.xml 失败: {e}"))?;

    let opf_path = container_doc
        .descendants()
        .find(|n| n.has_tag_name("rootfile"))
        .and_then(|n| n.attribute("full-path"))
        .ok_or_else(|| "EPUB 未找到 OPF 路径".to_string())?
        .to_string();

    let opf_dir = opf_path
        .rsplit_once('/')
        .map(|(d, _)| d.to_string())
        .unwrap_or_default();

    let opf_bytes = read_zip_entry(&mut archive, &opf_path)
        .ok_or_else(|| format!("无法读取 OPF 文件: {opf_path}"))?;
    let opf_xml = decode_bytes_auto(&opf_bytes);
    let opf_doc =
        roxmltree::Document::parse(&opf_xml).map_err(|e| format!("解析 OPF 失败: {e}"))?;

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
        .unwrap_or_else(|| "本地 EPUB".to_string());

    // 3. Manifest & Spine
    let mut manifest: HashMap<String, (String, String)> = HashMap::new();
    let mut ncx_href: Option<String> = None;
    for node in opf_doc.descendants().filter(|n| n.tag_name().name() == "item") {
        if let (Some(id), Some(href)) = (node.attribute("id"), node.attribute("href")) {
            let media = node.attribute("media-type").unwrap_or("").to_string();
            if media == "application/x-dtbncx+xml" || href.ends_with(".ncx") {
                ncx_href = Some(resolve_zip_path(&opf_dir, href));
            }
            manifest.insert(id.to_string(), (resolve_zip_path(&opf_dir, href), media));
        }
    }

    // 4. Parse NCX labels map (zip_path -> chapter title)
    let mut toc_titles: HashMap<String, String> = HashMap::new();
    if let Some(ncx_path) = ncx_href {
        let ncx_dir = ncx_path
            .rsplit_once('/')
            .map(|(d, _)| d.to_string())
            .unwrap_or_default();
        if let Some(ncx_bytes) = read_zip_entry(&mut archive, &ncx_path) {
            let ncx_xml = decode_bytes_auto(&ncx_bytes);
            if let Ok(ncx_doc) = roxmltree::Document::parse(&ncx_xml) {
                for nav in ncx_doc
                    .descendants()
                    .filter(|n| n.tag_name().name() == "navPoint")
                {
                    let label = nav
                        .descendants()
                        .find(|n| n.tag_name().name() == "text")
                        .and_then(|n| n.text())
                        .map(|s| s.trim().to_string());
                    let src = nav
                        .descendants()
                        .find(|n| n.tag_name().name() == "content")
                        .and_then(|n| n.attribute("src"))
                        .map(|s| resolve_zip_path(&ncx_dir, s));
                    if let (Some(l), Some(s)) = (label, src) {
                        if !l.is_empty() {
                            toc_titles.entry(s).or_insert(l);
                        }
                    }
                }
            }
        }
    }

    // 5. Walk spine in reading order
    let mut chapters = Vec::new();
    for itemref in opf_doc
        .descendants()
        .filter(|n| n.tag_name().name() == "itemref")
    {
        let Some(idref) = itemref.attribute("idref") else {
            continue;
        };
        let Some((href_path, _media)) = manifest.get(idref) else {
            continue;
        };
        let Some(html_bytes) = read_zip_entry(&mut archive, href_path) else {
            continue;
        };
        let html = decode_bytes_auto(&html_bytes);
        let (detected_title, raw_text) = extract_xhtml_text(&html);
        let cleaned = clean_novel_text(&raw_text, enable_builtin_clean, custom_clean_rules, None);
        if cleaned.paragraphs.is_empty() {
            continue;
        }
        let idx = chapters.len();
        let ch_title = toc_titles
            .get(href_path)
            .cloned()
            .or(detected_title)
            .unwrap_or_else(|| format!("第 {} 章", idx + 1));
        chapters.push((
            ChapterMeta {
                index: idx,
                title: ch_title,
                url: String::new(),
                cached: true,
            },
            cleaned.paragraphs,
        ));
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
