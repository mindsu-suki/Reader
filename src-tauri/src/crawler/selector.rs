use once_cell::sync::Lazy;
use regex::Regex;
use scraper::{ElementRef, Html, Node, Selector};

#[derive(Debug, Clone)]
enum PositionFilter {
    None,
    Eq(usize),  // 1-based XPath [1]
    Gt(usize),  // 1-based XPath [position()>12]
    Gte(usize), // 1-based XPath [position()>=2]
    Last,       // XPath [last()]
}

#[derive(Debug, Clone)]
struct CompiledBranch {
    css: String,
    attr: Option<String>,
    pos_filter: PositionFilter,
}

static ATTR_PRED_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"\[@([a-zA-Z0-9_-]+)=['"]([^'"]+)['"]\]"#).unwrap());
static CONTAINS_CLASS_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"\[contains\(@class\s*,\s*['"]([^'"]+)['"]\)\]"#).unwrap());
static POS_GT_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"\[position\(\)\s*>\s*(\d+)\]"#).unwrap());
static POS_GTE_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"\[position\(\)\s*>=\s*(\d+)\]"#).unwrap());
static POS_EQ_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r#"\[(\d+)\]"#).unwrap());
static CSS_ATTR_SUFFIX_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"::attr\(([a-zA-Z0-9_-]+)\)\s*$"#).unwrap());

/// Compile either a modern CSS selector (with optional `::attr(href)` / `::text`)
/// OR a legacy XPath expression (e.g. `//div[@class='listmain']/dl/dd[position()>12]/a/@href`).
fn compile_branch(raw_expr: &str) -> Option<CompiledBranch> {
    let expr = raw_expr.trim();
    if expr.is_empty() {
        return None;
    }

    // Legacy XPath detection: starts with `/`, `./`, or `(`
    if expr.starts_with('/') || expr.starts_with("./") {
        let mut s = expr.trim_start_matches('.').to_string();
        let mut attr: Option<String> = None;
        let mut pos_filter = PositionFilter::None;

        // Strip trailing `/text()` or `/@attr`
        if let Some(idx) = s.rfind("/@") {
            let candidate = &s[idx + 2..];
            if !candidate.contains('/') && !candidate.contains('[') {
                attr = Some(candidate.trim().to_string());
                s = s[..idx].to_string();
            }
        } else if s.ends_with("/text()") {
            s = s.trim_end_matches("/text()").to_string();
        }

        // Convert XPath segments separated by `//` and `/`
        // First normalize leading `//` or `/`
        let s_clean = s.trim_start_matches('/');
        // Protect `//` descendant combinator via placeholder
        let marked = s_clean.replace("//", " __DESC__ ");
        let raw_steps: Vec<&str> = marked.split('/').collect();

        let mut css_parts: Vec<String> = Vec::new();
        for (i, raw_step) in raw_steps.iter().enumerate() {
            let sub_parts: Vec<&str> = raw_step.split("__DESC__").collect();
            for (j, part) in sub_parts.iter().enumerate() {
                let mut seg = part.trim().to_string();
                if seg.is_empty() {
                    continue;
                }

                // Extract position()>N filter (commonly used on list items like dd[position()>12])
                if let Some(cap) = POS_GT_RE.captures(&seg) {
                    if let Ok(n) = cap[1].parse::<usize>() {
                        pos_filter = PositionFilter::Gt(n);
                    }
                    seg = POS_GT_RE.replace_all(&seg, "").into_owned();
                }
                if let Some(cap) = POS_GTE_RE.captures(&seg) {
                    if let Ok(n) = cap[1].parse::<usize>() {
                        pos_filter = PositionFilter::Gte(n);
                    }
                    seg = POS_GTE_RE.replace_all(&seg, "").into_owned();
                }
                if seg.contains("[last()]") {
                    pos_filter = PositionFilter::Last;
                    seg = seg.replace("[last()]", "");
                }

                // Convert contains(@class, 'foo') -> [class*="foo"]
                seg = CONTAINS_CLASS_RE
                    .replace_all(&seg, |caps: &regex::Captures| {
                        format!(r#"[class*="{}"]"#, &caps[1])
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

                // Convert numeric index [1] -> :nth-of-type(1) unless it's on the final item
                if let Some(cap) = POS_EQ_RE.captures(&seg) {
                    if let Ok(n) = cap[1].parse::<usize>() {
                        let is_last_segment =
                            i + 1 == raw_steps.len() && j + 1 == sub_parts.len();
                        if is_last_segment && matches!(pos_filter, PositionFilter::None) {
                            // Keep nth-of-type in CSS so parent grouping still works cleanly
                            seg = POS_EQ_RE
                                .replace(&seg, format!(":nth-of-type({n})"))
                                .into_owned();
                        } else {
                            seg = POS_EQ_RE
                                .replace(&seg, format!(":nth-of-type({n})"))
                                .into_owned();
                        }
                    }
                }

                // Strip remaining unsupported predicates softly
                if seg.starts_with('*') && seg.len() > 1 {
                    seg = seg[1..].to_string();
                }

                if !css_parts.is_empty() {
                    if j > 0 {
                        css_parts.push(" ".to_string());
                    } else {
                        css_parts.push(" > ".to_string());
                    }
                }
                css_parts.push(seg);
            }
        }

        let css = css_parts.join("").trim().to_string();
        if css.is_empty() {
            return None;
        }
        return Some(CompiledBranch {
            css,
            attr,
            pos_filter,
        });
    }

    // Standard CSS selector with optional `::attr(name)` or `::text` or `@attr` shorthand
    let mut css = expr.to_string();
    let mut attr: Option<String> = None;

    if let Some(cap) = CSS_ATTR_SUFFIX_RE.captures(&css) {
        attr = Some(cap[1].to_string());
        css = CSS_ATTR_SUFFIX_RE.replace(&css, "").trim().to_string();
    } else if css.ends_with("::text") {
        css = css.trim_end_matches("::text").trim().to_string();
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
        pos_filter: PositionFilter::None,
    })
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

pub fn element_formatted_text(el: ElementRef<'_>) -> String {
    let mut out = String::new();
    collect_formatted_text(el, &mut out);
    out.trim().to_string()
}

/// Extract list of strings using CSS or XPath rule (supports `|` union branches).
pub fn select_values(doc: &Html, rule: &str, preserve_newlines: bool) -> Vec<String> {
    let mut results = Vec::new();
    for part in rule.split('|') {
        let Some(branch) = compile_branch(part) else {
            continue;
        };
        let Ok(sel) = Selector::parse(&branch.css) else {
            // Fallback: relax ` > ` to descendant ` ` when HTML5 parser inserts implicit <tbody> etc.
            let relaxed = branch.css.replace(" > ", " ");
            let Ok(sel2) = Selector::parse(&relaxed) else {
                continue;
            };
            collect_branch(doc, &sel2, &branch, preserve_newlines, &mut results);
            continue;
        };

        let before = results.len();
        collect_branch(doc, &sel, &branch, preserve_newlines, &mut results);

        // If strict child combinator yielded nothing (e.g. table/tbody mismatch), retry with descendant combinator
        if results.len() == before && branch.css.contains(" > ") {
            let relaxed = branch.css.replace(" > ", " ");
            let sel2 = Selector::parse(&relaxed).ok();
            if let Some(sel2) = sel2 {
                collect_branch(doc, &sel2, &branch, preserve_newlines, &mut results);
            }
        }
    }
    results
}

fn collect_branch(
    doc: &Html,
    sel: &Selector,
    branch: &CompiledBranch,
    preserve_newlines: bool,
    results: &mut Vec<String>,
) {
    let matched: Vec<ElementRef<'_>> = doc.select(sel).collect();
    let total = matched.len();
    for (idx0, el) in matched.into_iter().enumerate() {
        let idx1 = idx0 + 1;
        let pass = match branch.pos_filter {
            PositionFilter::None => true,
            PositionFilter::Eq(n) => idx1 == n,
            PositionFilter::Gt(n) => idx1 > n,
            PositionFilter::Gte(n) => idx1 >= n,
            PositionFilter::Last => idx1 == total,
        };
        if !pass {
            continue;
        }

        let val = if let Some(attr_name) = &branch.attr {
            el.value().attr(attr_name).unwrap_or("").trim().to_string()
        } else if preserve_newlines {
            element_formatted_text(el)
        } else {
            el.text()
                .collect::<Vec<_>>()
                .join("")
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
        };

        if !val.is_empty() {
            results.push(val);
        }
    }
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
}
