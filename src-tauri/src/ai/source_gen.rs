use scraper::node::Node;
use scraper::{ElementRef, Html, Selector};
use serde::Deserialize;

use crate::ai::client::{
    chat_completion, extract_json_block, normalize_ai_base_url, truncate_chars, validate_api_key,
};
use crate::crawler::http::{build_global_client, fetch_get, validate_global_http_url};
use crate::models::{AiChatTurn, AiGeneratedSourceRules, AppSettings};
use crate::storage::Storage;

const MAX_SKELETON_DEPTH: usize = 14;
const MAX_SIMILAR_SIBLINGS: usize = 3;

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct RawSourceRules {
    book_name_rule: String,
    book_url_rule: String,
    book_author_rule: String,
    chapter_title_rule: String,
    chapter_url_rule: String,
    content_rule: String,
    explanation: String,
}

fn should_skip_tag(tag: &str) -> bool {
    matches!(
        tag,
        "head" | "script" | "style" | "svg" | "noscript" | "iframe" | "template" | "meta" | "link"
            | "path" | "br" | "hr"
    )
}

fn element_classes<'a>(el: &ElementRef<'a>) -> Vec<&'a str> {
    el.value()
        .attr("class")
        .unwrap_or("")
        .split_whitespace()
        .take(3)
        .collect()
}

fn element_signature(el: &ElementRef<'_>) -> String {
    let val = el.value();
    let mut classes = element_classes(el);
    classes.sort_unstable();
    format!("{}:{}", val.name(), classes.join("."))
}

fn format_element_header(el: &ElementRef<'_>) -> String {
    let val = el.value();
    let mut header = val.name().to_string();
    if let Some(id) = val.attr("id").map(|s| s.trim()).filter(|s| !s.is_empty()) {
        header.push('#');
        header.push_str(id);
    }
    for cls in element_classes(el) {
        header.push('.');
        header.push_str(cls);
    }
    if val.name() == "a" {
        if let Some(href) = val.attr("href").map(|s| s.trim()) {
            if !href.is_empty() && !href.to_ascii_lowercase().starts_with("javascript:") {
                header.push_str(&format!(" [href=\"{}\"]", truncate_chars(href, 60)));
            }
        }
    }
    header
}

fn direct_text_preview(el: &ElementRef<'_>) -> String {
    let mut buf = String::new();
    for child in el.children() {
        if let Node::Text(txt) = child.value() {
            let s: &str = txt;
            for word in s.split_whitespace() {
                if !buf.is_empty() {
                    buf.push(' ');
                }
                buf.push_str(word);
                if buf.chars().count() >= 45 {
                    break;
                }
            }
        }
        if buf.chars().count() >= 45 {
            break;
        }
    }
    truncate_chars(&buf, 40)
}

fn push_line(out: &mut String, cur_chars: &mut usize, max_chars: usize, line: &str) -> bool {
    let line_len = line.chars().count() + 1;
    if *cur_chars + line_len > max_chars {
        return false;
    }
    out.push_str(line);
    out.push('\n');
    *cur_chars += line_len;
    true
}

fn walk_children(
    el: &ElementRef<'_>,
    depth: usize,
    out: &mut String,
    cur_chars: &mut usize,
    max_chars: usize,
) -> bool {
    if depth > MAX_SKELETON_DEPTH || *cur_chars >= max_chars {
        return *cur_chars < max_chars;
    }

    let child_elems: Vec<ElementRef<'_>> = el
        .children()
        .filter_map(ElementRef::wrap)
        .filter(|c| !should_skip_tag(c.value().name()))
        .collect();

    let indent = "  ".repeat(depth);
    let mut i = 0usize;

    while i < child_elems.len() {
        let sig = element_signature(&child_elems[i]);
        let tag_name = child_elems[i].value().name();
        let mut run_end = i + 1;
        while run_end < child_elems.len() && element_signature(&child_elems[run_end]) == sig {
            run_end += 1;
        }

        let run_len = run_end - i;
        let emit_count = run_len.min(MAX_SIMILAR_SIBLINGS);

        for child in &child_elems[i..i + emit_count] {
            let has_visible_child = child
                .children()
                .filter_map(ElementRef::wrap)
                .any(|c| !should_skip_tag(c.value().name()));
            let preview = direct_text_preview(child);
            let header = format_element_header(child);
            let has_id_or_href = child
                .value()
                .attr("id")
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false)
                || (child.value().name() == "a" && child.value().attr("href").is_some());

            if !has_visible_child && preview.is_empty() && !has_id_or_href {
                continue;
            }

            let line = if preview.is_empty() {
                format!("{indent}{header}")
            } else {
                format!("{indent}{header} \"{preview}\"")
            };
            if !push_line(out, cur_chars, max_chars, &line) {
                return false;
            }

            if has_visible_child {
                if !walk_children(child, depth + 1, out, cur_chars, max_chars) {
                    return false;
                }
            }
        }

        if run_len > MAX_SIMILAR_SIBLINGS {
            let extra = run_len - MAX_SIMILAR_SIBLINGS;
            let note = format!("{indent}... (+{extra} similar <{tag_name}>)");
            if !push_line(out, cur_chars, max_chars, &note) {
                return false;
            }
        }

        i = run_end;
    }

    true
}

/// Compress raw HTML into a compact structural skeleton suitable for LLM CSS-selector inference.
/// Strips `<script>`, `<style>`, `<svg>`, `<noscript>`, `<head>` (preserving `<title>`), and collapses
/// repetitive sibling runs beyond 3 items.
pub fn compress_html_skeleton(html: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    let doc = Html::parse_document(html);
    let mut out = String::new();
    let mut cur_chars = 0usize;

    if let Ok(title_sel) = Selector::parse("title") {
        if let Some(title_el) = doc.select(&title_sel).next() {
            let title_txt: String = title_el
                .text()
                .collect::<Vec<_>>()
                .join(" ")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            if !title_txt.is_empty() {
                let line = format!("TITLE: {}", truncate_chars(&title_txt, 80));
                if !push_line(&mut out, &mut cur_chars, max_chars, &line) {
                    return out.trim_end().to_string();
                }
            }
        }
    }

    let body_el = Selector::parse("body")
        .ok()
        .and_then(|sel| doc.select(&sel).next());

    if let Some(body) = body_el {
        let _ = walk_children(&body, 0, &mut out, &mut cur_chars, max_chars);
    } else {
        let root = doc.root_element();
        let _ = walk_children(&root, 0, &mut out, &mut cur_chars, max_chars);
    }

    out.trim_end().to_string()
}

/// Fetch a public web page (with strict SSRF protection) and ask the AI model to infer CSS book-source rules.
pub async fn generate_source_rules(
    storage: &Storage,
    settings: &AppSettings,
    url: &str,
    mode: &str,
    charset: &str,
) -> Result<AiGeneratedSourceRules, String> {
    let normalized_base = normalize_ai_base_url(&settings.ai_base_url)?;
    validate_api_key(&normalized_base, &settings.ai_api_key)?;
    if settings.ai_model.trim().is_empty() {
        return Err("请先在「我的 → AI 助手设置」中选择或填写模型名称".to_string());
    }
    let parsed_url = validate_global_http_url(url)?;
    let client = build_global_client(&settings.proxy_url, 15)?;
    let resp = fetch_get(&client, parsed_url.as_str(), None, charset).await?;
    let skeleton = compress_html_skeleton(&resp.html, 6000);
    if skeleton.trim().is_empty() {
        return Err("目标页面 HTML 骨架为空，无法推导规则".to_string());
    }

    let mode_label = match mode.trim().to_ascii_lowercase().as_str() {
        "search" => "搜索结果页（重点推导 bookNameRule、bookUrlRule、bookAuthorRule）",
        "toc" => "章节目录页（重点推导 chapterTitleRule、chapterUrlRule）",
        "content" => "章节正文页（重点推导 contentRule）",
        _ => "自动识别页面类型并推导对应字段规则",
    };

    let system_prompt = concat!(
        "你是中文小说书源 CSS 选择器专家。请根据网页 DOM 骨架推导精准的 CSS 选择器规则。",
        "规则语法约定：",
        "1) 提取文本或正文容器使用标准 CSS 选择器，例如 `.listmain dl dd a` 或 `#chaptercontent, #content`；",
        "2) 提取链接 URL 时在选择器末尾附加 `::attr(href)`，例如 `.bookbox h4.bookname a::attr(href)`；",
        "3) 无法从当前页面确认的字段请留空字符串 `\"\"`；",
        "4) 只输出一个合法 JSON 对象，不要包含 Markdown 代码块或多余文字。"
    );

    let user_prompt = format!(
        "目标 URL: {}\n模式: {}\n\nHTML 结构骨架:\n{}\n\n请返回如下 JSON：\n{{\"bookNameRule\":\"\",\"bookUrlRule\":\"\",\"bookAuthorRule\":\"\",\"chapterTitleRule\":\"\",\"chapterUrlRule\":\"\",\"contentRule\":\"\",\"explanation\":\"简短说明推导依据\"}}",
        resp.final_url, mode_label, skeleton
    );

    let messages = vec![
        AiChatTurn {
            role: "system".to_string(),
            content: system_prompt.to_string(),
        },
        AiChatTurn {
            role: "user".to_string(),
            content: user_prompt,
        },
    ];

    let temp = if settings.ai_temperature.is_finite() {
        settings.ai_temperature.clamp(0.0, 0.3)
    } else {
        0.2
    };
    let (reply, usage) = chat_completion(
        storage,
        &settings.ai_base_url,
        &settings.ai_api_key,
        &settings.proxy_url,
        &settings.ai_model,
        messages,
        900,
        temp,
        settings.ai_daily_call_limit,
        true,
    )
    .await?;

    let json_slice = extract_json_block(&reply);
    let parsed: RawSourceRules = serde_json::from_str(&json_slice)
        .map_err(|e| format!("AI 返回的书源规则 JSON 无法解析: {e}"))?;

    Ok(AiGeneratedSourceRules {
        book_name_rule: parsed.book_name_rule.trim().to_string(),
        book_url_rule: parsed.book_url_rule.trim().to_string(),
        book_author_rule: parsed.book_author_rule.trim().to_string(),
        chapter_title_rule: parsed.chapter_title_rule.trim().to_string(),
        chapter_url_rule: parsed.chapter_url_rule.trim().to_string(),
        content_rule: parsed.content_rule.trim().to_string(),
        explanation: parsed.explanation.trim().to_string(),
        usage,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compress_html_skeleton_strips_noise_and_collapses_siblings() {
        let html = r#"
        <html>
          <head>
            <title>测试小说目录页</title>
            <style>.x{color:red}</style>
            <script>alert('secret')</script>
          </head>
          <body>
            <noscript>no js</noscript>
            <svg><path d="M0 0"></path></svg>
            <div id="list" class="chapter-list">
              <ul>
                <li class="item"><a href="/ch/1.html">第1章</a></li>
                <li class="item"><a href="/ch/2.html">第2章</a></li>
                <li class="item"><a href="/ch/3.html">第3章</a></li>
                <li class="item"><a href="/ch/4.html">第4章</a></li>
                <li class="item"><a href="/ch/5.html">第5章</a></li>
              </ul>
            </div>
          </body>
        </html>
        "#;

        let out = compress_html_skeleton(html, 6000);
        assert!(out.contains("TITLE: 测试小说目录页"));
        assert!(!out.contains("alert("));
        assert!(!out.contains("color:red"));
        assert!(!out.contains("<svg"));
        assert!(!out.contains("no js"));
        assert!(out.contains("div#list.chapter-list"));
        assert!(out.contains("第1章"));
        assert!(out.contains("第3章"));
        assert!(!out.contains("第4章"));
        assert!(out.contains("... (+2 similar <li>)"));
    }
}
