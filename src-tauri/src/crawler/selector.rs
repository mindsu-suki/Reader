use std::collections::{HashMap, HashSet};

use once_cell::sync::Lazy;
use regex::Regex;
use scraper::{ElementRef, Html, Node, Selector};

#[derive(Debug, Clone)]
enum ElementPredicate {
    TextEquals(String),
    TextContains(String),
    NoAttrs,
}

#[derive(Debug, Clone)]
struct CompiledBranch {
    css: String,
    attr: Option<String>,
    direct_text_only: bool,
    from_xpath: bool,
    /// `(steps_up_from_leaf, predicate)` so non-leaf predicates like `dd[not(@*)]/a` work accurately
    predicates: Vec<(usize, ElementPredicate)>,
}

static ATTR_PRED_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"\[@([a-zA-Z0-9_-]+)=['"]([^'"]+)['"]\]"#).unwrap());
static CONTAINS_ATTR_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"\[contains\(@([a-zA-Z0-9_-]+)\s*,\s*['"]([^'"]+)['"]\)\]"#).unwrap());
static TEXT_EQ_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"\[text\(\)\s*=\s*['"]([^'"]+)['"]\]"#).unwrap());
static CONTAINS_TEXT_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"\[contains\(text\(\)\s*,\s*['"]([^'"]+)['"]\)\]"#).unwrap());
static POS_GT_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"\[position\(\)\s*>\s*(\d+)\]"#).unwrap());
static POS_GTE_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"\[position\(\)\s*>=\s*(\d+)\]"#).unwrap());
static POS_EQ_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r#"\[(\d+)\]"#).unwrap());
static CSS_ATTR_SUFFIX_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"::attr\(([a-zA-Z0-9_-]+)\)\s*$"#).unwrap());

/// Split `input` by a single ASCII delimiter, ignoring occurrences inside quotes `'...'`/`"..."` or `[...]`.
fn split_top_level(input: &str, delim: char) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut start = 0usize;
    let mut bracket_depth = 0usize;
    let mut in_quote: Option<char> = None;

    let chars: Vec<(usize, char)> = input.char_indices().collect();
    for i in 0..chars.len() {
        let (byte_idx, ch) = chars[i];
        if let Some(q) = in_quote {
            if ch == q {
                in_quote = None;
            }
            continue;
        }
        match ch {
            '\'' | '"' => in_quote = Some(ch),
            '[' => bracket_depth += 1,
            ']' => bracket_depth = bracket_depth.saturating_sub(1),
            c if c == delim && bracket_depth == 0 => {
                // Do not split CSS attribute prefix match `[lang|="en"]` (already bracket-guarded) or `|=`
                let next_ch = chars.get(i + 1).map(|(_, nc)| *nc);
                if delim == '|' && next_ch == Some('=') {
                    continue;
                }
                parts.push(&input[start..byte_idx]);
                start = byte_idx + ch.len_utf8();
            }
            _ => {}
        }
    }
    parts.push(&input[start..]);
    parts
}

/// Split an XPath expression into `(is_descendant, segment)` pairs while respecting quotes and brackets.
fn split_xpath_steps(xpath: &str) -> Vec<(bool, String)> {
    let bytes = xpath.as_bytes();
    let mut steps = Vec::new();
    let mut i = 0usize;
    let mut in_quote: Option<u8> = None;
    let mut bracket_depth = 0usize;
    let mut is_desc = false;
    let mut seg_start = 0usize;

    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = in_quote {
            if b == q {
                in_quote = None;
            }
            i += 1;
            continue;
        }
        match b {
            b'\'' | b'"' => {
                in_quote = Some(b);
                i += 1;
            }
            b'[' => {
                bracket_depth += 1;
                i += 1;
            }
            b']' => {
                bracket_depth = bracket_depth.saturating_sub(1);
                i += 1;
            }
            b'/' if bracket_depth == 0 => {
                let seg = xpath[seg_start..i].trim();
                if !seg.is_empty() {
                    steps.push((is_desc, seg.to_string()));
                }
                if i + 1 < bytes.len() && bytes[i + 1] == b'/' {
                    is_desc = true;
                    i += 2;
                } else {
                    is_desc = false;
                    i += 1;
                }
                seg_start = i;
            }
            _ => i += 1,
        }
    }
    let tail = xpath[seg_start..].trim();
    if !tail.is_empty() {
        steps.push((is_desc, tail.to_string()));
    }
    steps
}

/// Compile either a modern CSS selector (with optional `::attr(href)` / `::text`)
/// OR a legacy XPath expression (e.g. `//div[@class='listmain']/dl/dd[position()>12]/a/@href`).
fn compile_single_branch(raw_expr: &str) -> Option<CompiledBranch> {
    let expr = raw_expr.trim();
    if expr.is_empty() {
        return None;
    }

    // Legacy XPath detection
    if expr.starts_with('/') || expr.starts_with("./") {
        let mut s = expr.strip_prefix('.').unwrap_or(expr).to_string();
        let mut attr: Option<String> = None;
        let mut direct_text_only = false;
        let mut predicates: Vec<(usize, ElementPredicate)> = Vec::new();

        // Strip trailing `/@attr` or `/text()`
        if let Some(idx) = s.rfind("/@") {
            let candidate = &s[idx + 2..];
            if !candidate.contains('/') && !candidate.contains('[') {
                attr = Some(candidate.trim().to_string());
                s = s[..idx].to_string();
            }
        } else if let Some(stripped) = s.strip_suffix("/text()") {
            direct_text_only = true;
            s = stripped.to_string();
        }

        let steps = split_xpath_steps(&s);
        let total_steps = steps.len();
        let mut css_parts: Vec<String> = Vec::new();

        for (step_idx, (is_desc, raw_seg)) in steps.iter().enumerate() {
            let is_desc = *is_desc;
            let steps_up = total_steps.saturating_sub(1 + step_idx);
            let mut seg = raw_seg.clone();

            // Segment-level positional filters mapped directly onto CSS when possible
            if let Some(cap) = POS_GT_RE.captures(&seg) {
                if let Ok(n) = cap[1].parse::<usize>() {
                    let nth = n.saturating_add(1);
                    seg = POS_GT_RE
                        .replace_all(&seg, format!(":nth-of-type(n+{nth})"))
                        .into_owned();
                } else {
                    seg = POS_GT_RE.replace_all(&seg, "").into_owned();
                }
            }
            if let Some(cap) = POS_GTE_RE.captures(&seg) {
                if let Ok(n) = cap[1].parse::<usize>() {
                    let nth = n.max(1);
                    seg = POS_GTE_RE
                        .replace_all(&seg, format!(":nth-of-type(n+{nth})"))
                        .into_owned();
                } else {
                    seg = POS_GTE_RE.replace_all(&seg, "").into_owned();
                }
            }
            if seg.contains("[last()]") {
                seg = seg.replace("[last()]", ":last-of-type");
            }

            // Record supported predicates with exact ancestor distance from leaf
            let direct_chain = steps[step_idx + 1..].iter().all(|(d, _)| !*d);
            if steps_up == 0 || direct_chain {
                for cap in TEXT_EQ_RE.captures_iter(&seg) {
                    predicates.push((steps_up, ElementPredicate::TextEquals(cap[1].to_string())));
                }
                for cap in CONTAINS_TEXT_RE.captures_iter(&seg) {
                    predicates.push((steps_up, ElementPredicate::TextContains(cap[1].to_string())));
                }
                if seg.contains("[not(@*)]") {
                    predicates.push((steps_up, ElementPredicate::NoAttrs));
                }
            }
            seg = TEXT_EQ_RE.replace_all(&seg, "").into_owned();
            seg = CONTAINS_TEXT_RE.replace_all(&seg, "").into_owned();
            seg = seg.replace("[not(@*)]", "");

            // Convert contains(@class, 'foo') or general contains(@attr, 'foo')
            seg = CONTAINS_ATTR_RE
                .replace_all(&seg, |caps: &regex::Captures| {
                    let name = &caps[1];
                    let val = &caps[2];
                    format!(r#"[{name}*="{val}"]"#)
                })
                .into_owned();

            // Convert [@id="x"] / [@class='a b'] / [@itemprop="headline"]
            seg = ATTR_PRED_RE
                .replace_all(&seg, |caps: &regex::Captures| {
                    let attr_name = &caps[1];
                    let attr_val = &caps[2];
                    if attr_name == "id" {
                        format!(r#"[id="{attr_val}"]"#)
                    } else if attr_name == "class" {
                        let classes: Vec<String> = attr_val
                            .split_whitespace()
                            .map(|c| format!(".{c}"))
                            .collect();
                        if classes.is_empty() {
                            format!(r#"[class="{attr_val}"]"#)
                        } else {
                            classes.join("")
                        }
                    } else {
                        format!(r#"[{attr_name}="{attr_val}"]"#)
                    }
                })
                .into_owned();

            // Convert numeric index [n] -> :nth-of-type(n)
            if let Some(cap) = POS_EQ_RE.captures(&seg) {
                if let Ok(n) = cap[1].parse::<usize>() {
                    seg = POS_EQ_RE
                        .replace(&seg, format!(":nth-of-type({n})"))
                        .into_owned();
                }
            }

            if seg.starts_with('*') && seg.len() > 1 {
                seg = seg[1..].to_string();
            }

            if seg.is_empty() {
                continue;
            }
            if !css_parts.is_empty() {
                css_parts.push(if is_desc {
                    " ".to_string()
                } else {
                    " > ".to_string()
                });
            }
            css_parts.push(seg);
        }

        let css = css_parts.join("").trim().to_string();
        if css.is_empty() {
            return None;
        }
        return Some(CompiledBranch {
            css,
            attr,
            direct_text_only,
            from_xpath: true,
            predicates,
        });
    }

    // Standard CSS selector with optional `::attr(name)` or `::text` or `@attr` shorthand
    let mut css = expr.to_string();
    let mut attr: Option<String> = None;

    if let Some(cap) = CSS_ATTR_SUFFIX_RE.captures(&css) {
        attr = Some(cap[1].to_string());
        css = CSS_ATTR_SUFFIX_RE.replace(&css, "").trim().to_string();
    } else if let Some(stripped) = css.strip_suffix("::text") {
        css = stripped.trim().to_string();
    } else if let Some((left, right)) = css.rsplit_once('@') {
        if !left.trim().is_empty()
            && !right.contains([' ', ']', '"', '\'', ')'])
            && !left.ends_with('[')
        {
            let new_css = left.trim().to_string();
            let new_attr = right.trim().to_string();
            css = new_css;
            attr = Some(new_attr);
        }
    }

    Some(CompiledBranch {
        css,
        attr,
        direct_text_only: false,
        from_xpath: false,
        predicates: vec![],
    })
}

fn compile_branches(rule: &str) -> Vec<CompiledBranch> {
    let mut branches = Vec::new();
    for part in split_top_level(rule, '|') {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with('/') || trimmed.starts_with("./") {
            if let Some(b) = compile_single_branch(trimmed) {
                branches.push(b);
            }
        } else {
            // Support comma-separated CSS selectors where each segment may carry `::attr(...)`
            for comma_seg in split_top_level(trimmed, ',') {
                if let Some(b) = compile_single_branch(comma_seg) {
                    branches.push(b);
                }
            }
        }
    }
    branches
}

fn collect_formatted_text(el: ElementRef<'_>, out: &mut String) {
    let tag = el.value().name().to_ascii_lowercase();
    if matches!(
        tag.as_str(),
        "script" | "style" | "noscript" | "iframe" | "svg" | "button" | "input"
    ) {
        return;
    }
    if tag == "br" {
        out.push('\n');
        return;
    }
    let is_block = matches!(
        tag.as_str(),
        "p" | "div" | "li" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "section" | "article" | "tr"
    );
    if is_block && !out.ends_with('\n') && !out.is_empty() {
        out.push('\n');
    }
    for child in el.children() {
        match child.value() {
            Node::Text(t) => out.push_str(t),
            Node::Element(_) => {
                if let Some(child_el) = ElementRef::wrap(child) {
                    collect_formatted_text(child_el, out);
                }
            }
            _ => {}
        }
    }
    if is_block && !out.ends_with('\n') {
        out.push('\n');
    }
}

fn collect_plain_text(el: ElementRef<'_>, direct_only: bool, out: &mut String) {
    let tag = el.value().name().to_ascii_lowercase();
    if matches!(
        tag.as_str(),
        "script" | "style" | "noscript" | "iframe" | "svg"
    ) {
        return;
    }
    for child in el.children() {
        match child.value() {
            Node::Text(t) => out.push_str(t),
            Node::Element(_) if !direct_only => {
                if let Some(child_el) = ElementRef::wrap(child) {
                    collect_plain_text(child_el, false, out);
                }
            }
            _ => {}
        }
    }
}

pub fn element_formatted_text(el: ElementRef<'_>) -> String {
    let mut out = String::new();
    collect_formatted_text(el, &mut out);
    out.trim().to_string()
}

pub fn element_plain_text(el: ElementRef<'_>) -> String {
    let mut out = String::new();
    collect_plain_text(el, false, &mut out);
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn matches_predicates(el: ElementRef<'_>, preds: &[(usize, ElementPredicate)]) -> bool {
    if preds.is_empty() {
        return true;
    }
    for (steps_up, pred) in preds {
        let mut target = el;
        for _ in 0..*steps_up {
            let Some(parent_node) = target.parent() else {
                return false;
            };
            let Some(parent_el) = ElementRef::wrap(parent_node) else {
                return false;
            };
            target = parent_el;
        }
        match pred {
            ElementPredicate::TextEquals(expected) => {
                if element_plain_text(target) != expected.trim() {
                    return false;
                }
            }
            ElementPredicate::TextContains(needle) => {
                if !element_plain_text(target).contains(needle.trim()) {
                    return false;
                }
            }
            ElementPredicate::NoAttrs => {
                if target.value().attrs().next().is_some() {
                    return false;
                }
            }
        }
    }
    true
}

/// Extract list of optional strings in **DOM document order**, preserving empty slots for paired zipping.
pub fn select_values_aligned(
    doc: &Html,
    rule: &str,
    preserve_newlines: bool,
) -> Vec<Option<String>> {
    let branches = compile_branches(rule);
    if branches.is_empty() {
        return vec![];
    }

    // Build stable document-order rank for every node in the tree
    let mut order_map = HashMap::new();
    for (rank, node) in doc.tree.nodes().enumerate() {
        order_map.insert(node.id(), rank);
    }

    let mut entries: Vec<(usize, Option<String>)> = Vec::new();
    let mut seen_node_attr: HashSet<(usize, Option<String>)> = HashSet::new();
    let mut seen_node_value: HashSet<usize> = HashSet::new();

    for branch in &branches {
        let should_relax = branch.from_xpath || branch.css.contains("table > tr");
        let matched: Vec<ElementRef<'_>> = match Selector::parse(&branch.css) {
            Ok(sel) => {
                let first: Vec<ElementRef<'_>> = doc.select(&sel).collect();
                if first.is_empty() && should_relax && branch.css.contains(" > ") {
                    let relaxed = branch.css.replace(" > ", " ");
                    Selector::parse(&relaxed)
                        .map(|s2| doc.select(&s2).collect())
                        .unwrap_or(first)
                } else {
                    first
                }
            }
            Err(_) => {
                if !should_relax || !branch.css.contains(" > ") {
                    continue;
                }
                let relaxed = branch.css.replace(" > ", " ");
                let Ok(sel2) = Selector::parse(&relaxed) else {
                    continue;
                };
                doc.select(&sel2).collect()
            }
        };

        for el in matched {
            if !matches_predicates(el, &branch.predicates) {
                continue;
            }

            let rank = order_map.get(&el.id()).copied().unwrap_or(usize::MAX);
            let val = if let Some(attr_name) = &branch.attr {
                el.value().attr(attr_name).unwrap_or("").trim().to_string()
            } else if preserve_newlines {
                element_formatted_text(el)
            } else {
                let mut raw = String::new();
                collect_plain_text(el, branch.direct_text_only, &mut raw);
                raw.split_whitespace().collect::<Vec<_>>().join(" ")
            };

            let opt_val = if val.is_empty() { None } else { Some(val) };

            if !seen_node_attr.insert((rank, branch.attr.clone())) {
                continue;
            }
            // For multi-attr fallback on the same node (e.g. `@href | @rel`), keep only first non-empty
            if branch.attr.is_some() {
                if opt_val.is_none() && seen_node_value.contains(&rank) {
                    continue;
                }
                if opt_val.is_some() && !seen_node_value.insert(rank) {
                    continue;
                }
            }
            entries.push((rank, opt_val));
        }
    }

    entries.sort_by_key(|(rank, _)| *rank);

    // If multi-branch attr fallback yielded `[Some(url), None]` for the same rank, drop the redundant None
    let mut final_out = Vec::with_capacity(entries.len());
    let mut i = 0;
    while i < entries.len() {
        let (rank, val) = &entries[i];
        if val.is_none() && seen_node_value.contains(rank) {
            i += 1;
            continue;
        }
        final_out.push(val.clone());
        i += 1;
    }
    final_out
}

/// Extract non-empty list of strings using CSS or XPath rule (preserves DOM document order across `|`).
pub fn select_values(doc: &Html, rule: &str, preserve_newlines: bool) -> Vec<String> {
    select_values_aligned(doc, rule, preserve_newlines)
        .into_iter()
        .flatten()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supports_css_and_legacy_xpath() {
        let html = r#"
        <html><body>
          <div class="listmain">
            <dl>
              <dd><a href="/new1.html">最新1</a></dd>
              <dd><a href="/ch1.html">第一章 开端</a></dd>
              <dd><a href="/ch2.html">第二章 进阶</a></dd>
            </dl>
          </div>
          <div id="content">第一段<br><br>第二段<script>ad();</script><p>第三段</p></div>
        </body></html>
        "#;
        let doc = Html::parse_document(html);

        // Legacy XPath with position()>1
        let titles = select_values(&doc, "//div[@class='listmain']/dl/dd[position()>1]/a", false);
        assert_eq!(titles, vec!["第一章 开端", "第二章 进阶"]);

        let urls = select_values(&doc, "//div[@class='listmain']/dl/dd[position()>1]/a/@href", false);
        assert_eq!(urls, vec!["/ch1.html", "/ch2.html"]);

        // CSS with ::attr()
        let css_urls = select_values(&doc, ".listmain dd a::attr(href)", false);
        assert_eq!(css_urls.len(), 3);

        // Content extraction strips <script> and keeps <br>/<p> breaks
        let body = select_values(&doc, "//*[@id=\"content\"]", true).join("\n");
        assert!(body.contains("第一段"));
        assert!(body.contains("第二段"));
        assert!(body.contains("第三段"));
        assert!(!body.contains("ad()"));
    }

    #[test]
    fn preserves_document_order_across_union_and_attr_fallback() {
        let html = r#"
        <html><body>
          <span itemprop="headline"><div><a href="/free1">免费1</a></div></span>
          <span itemprop="headline"><div><a rel="/vip1">VIP1</a></div></span>
          <span itemprop="headline"><div><a href="/free2" rel="/dup">免费2</a></div></span>
        </body></html>
        "#;
        let doc = Html::parse_document(html);
        let urls = select_values(
            &doc,
            r#"//span[@itemprop="headline"]/div[1]/a[1]/@href | //span[@itemprop="headline"]/div[1]/a[1]/@rel"#,
            false,
        );
        assert_eq!(urls, vec!["/free1", "/vip1", "/free2"]);
    }

    #[test]
    fn supports_text_equals_and_not_attrs_predicates() {
        let html = r#"
        <html><body>
          <a href="/wrong">目录</a>
          <a href="/ok">在线阅读</a>
          <dl>
            <dd class="hdr"><a href="/h">表头</a></dd>
            <dd><a href="/c1">正文1</a></dd>
          </dl>
        </body></html>
        "#;
        let doc = Html::parse_document(html);
        assert_eq!(
            select_values(&doc, "//a[text()='在线阅读']/@href", false),
            vec!["/ok"]
        );
        assert_eq!(
            select_values(&doc, "//dl/dd[not(@*)]/a/@href", false),
            vec!["/c1"]
        );
    }

    #[test]
    fn applies_segment_position_filter_per_parent() {
        let html = r#"
        <html><body>
          <div class="novelslist2">
            <ul><li><a>表头1</a></li><li><a>书A</a></li></ul>
            <ul><li><a>表头2</a></li><li><a>书B</a></li></ul>
          </div>
        </body></html>
        "#;
        let doc = Html::parse_document(html);
        let books = select_values(
            &doc,
            "//*[@class='novelslist2']/ul/li[position()>1]/a",
            false,
        );
        assert_eq!(books, vec!["书A", "书B"]);
    }
}
