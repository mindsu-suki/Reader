use once_cell::sync::Lazy;
use regex::Regex;

use crate::models::CleanRule;

static BUILTIN_AD_PATTERNS: Lazy<Vec<Regex>> = Lazy::new(|| {
    let patterns = [
        // Common Biquge / novel site watermarks and promo lines
        r"(?i)请记住本书首发域名[：:]*[^\n]*",
        r"(?i)天才一秒记住[^\n]*",
        r"(?i)一秒记住【?[^】\n]{1,30}】?[^\n]*",
        r"(?i)笔趣阁[^\n]{0,40}(手机版|最快更新|无弹窗|首发|阅读网址|免费阅读)[^\n]*",
        r"(?i)(手机版|wap|最新)阅读网址[：:]*[^\n]*",
        r"(?i)本书由[^\n]{0,30}(首发|整理|提供)[^\n]*",
        r"(?i)本章未完[，,]?\s*(请点击下一页|点击下一[页节])[^\n]*",
        r"(?i)请(大家)?收藏(本站|本书)?[^\n]{0,30}",
        r"(?i)(喜欢|觉得).{0,20}(请收藏|推荐给朋友|加入书签)[^\n]*",
        r"(?i)章节错误[，,、]?\s*点此举报[^\n]*",
        r"(?i)温馨提示[：:][^\n]*(浏览器|阅读模式|缓存|转码)[^\n]*",
        r"(?i)如果您发现本小说最新章节[^\n]*",
        r"(?i)https?://[a-zA-Z0-9._/-]+",
        r"(?i)\b(?:www|m)\.[a-zA-Z0-9-]+\.(?:com|cn|net|org|cc|top|vip|la|tw|info|xyz|me)\b[^\s\n]*",
        r"(?i)（?(求推荐票|求月票|求订阅|求打赏|求收藏|求鲜花|求评价票)[^）\n]{0,20}）?",
        r"(?i)(上一章|下一章|返回目录|加入书签|投推荐票)(\s*[|｜/]\s*(上一章|下一章|返回目录|加入书签|投推荐票))+",
        r"(?i)网页版章节内容慢[，,]?请下载[^\n]*",
        r"(?i)为防止内容获取不全[^\n]*",
        r"[（(]\s*第?\s*\d+\s*/\s*\d+\s*页?\s*[)）]",
        r"(?i)本章未完[^\n]*",
    ];
    patterns
        .iter()
        .filter_map(|p| Regex::new(p).ok())
        .collect()
});

static ZERO_WIDTH_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"[\u{200B}-\u{200F}\u{FEFF}\u{00AD}\u{2060}]").unwrap());

static MULTI_SPACE_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"[ \t\u{00A0}\u{3000}]+").unwrap());

pub struct CleanOutput {
    pub paragraphs: Vec<String>,
    pub cleaned_ads_count: usize,
    pub raw_char_count: usize,
}

/// Normalize, decode residual entities, strip Biquge/novel site ads, and split into clean paragraphs.
pub fn clean_novel_text(
    raw: &str,
    enable_builtin: bool,
    custom_rules: &[CleanRule],
    extra_source_regex: Option<&str>,
) -> CleanOutput {
    let raw_char_count = raw.chars().count();
    let mut text = raw
        .replace("\r\n", "\n")
        .replace('\r', "\n")
        .replace("&nbsp;", " ")
        .replace("&emsp;", " ")
        .replace("&ensp;", " ")
        .replace("&quot;", "\"")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">");

    // Strip invisible anti-scraper zero-width chars
    text = ZERO_WIDTH_RE.replace_all(&text, "").into_owned();

    let mut cleaned_ads_count: usize = 0;

    if enable_builtin {
        for re in BUILTIN_AD_PATTERNS.iter() {
            let matches = re.find_iter(&text).count();
            if matches > 0 {
                cleaned_ads_count += matches;
                text = re.replace_all(&text, "").into_owned();
            }
        }
    }

    if let Some(pattern) = extra_source_regex {
        let trimmed = pattern.trim();
        if !trimmed.is_empty() {
            if let Ok(re) = Regex::new(trimmed) {
                let matches = re.find_iter(&text).count();
                if matches > 0 {
                    cleaned_ads_count += matches;
                    text = re.replace_all(&text, "").into_owned();
                }
            }
        }
    }

    for rule in custom_rules {
        if !rule.enabled || rule.pattern.trim().is_empty() {
            continue;
        }
        if rule.is_regex {
            if let Ok(re) = Regex::new(&rule.pattern) {
                let matches = re.find_iter(&text).count();
                if matches > 0 {
                    cleaned_ads_count += matches;
                    text = re.replace_all(&text, "").into_owned();
                }
            }
        } else {
            let count = text.matches(&rule.pattern).count();
            if count > 0 {
                cleaned_ads_count += count;
                text = text.replace(&rule.pattern, "");
            }
        }
    }

    let mut paragraphs = Vec::new();
    for raw_line in text.lines() {
        let collapsed = MULTI_SPACE_RE.replace_all(raw_line.trim(), " ");
        let trimmed = collapsed.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Drop stray punctuation-only ad remnants like "()", "【】", "..."
        if trimmed.chars().all(|c| {
            matches!(
                c,
                '(' | ')' | '（' | '）' | '[' | ']' | '【' | '】' | '|' | '｜' | '-' | '=' | '*' | '_' | ' '
            )
        }) {
            cleaned_ads_count += 1;
            continue;
        }
        paragraphs.push(trimmed.to_string());
    }

    CleanOutput {
        paragraphs,
        cleaned_ads_count,
        raw_char_count,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_biquge_ads_and_preserves_story() {
        let sample = r#"
            天才一秒记住【笔趣阁】，精彩小说无弹窗免费阅读！
            　　清晨的薄雾笼罩着黑铁城，钟楼敲响了第七下。
            请记住本书首发域名：www.xbqg777.com。笔趣阁手机版阅读网址：m.xbqg777.com
            　　“准备出发吧。”他合上手里的笔记，推开木门。
            本章未完，请点击下一页继续阅读！
            上一章 | 返回目录 | 下一章
        "#;

        let out = clean_novel_text(sample, true, &[], None);
        assert_eq!(out.paragraphs.len(), 2);
        assert_eq!(out.paragraphs[0], "清晨的薄雾笼罩着黑铁城，钟楼敲响了第七下。");
        assert_eq!(out.paragraphs[1], "“准备出发吧。”他合上手里的笔记，推开木门。");
        assert!(out.cleaned_ads_count >= 4);
    }

    #[test]
    fn applies_custom_keyword_and_regex_rules() {
        let rules = vec![
            CleanRule {
                id: "1".into(),
                name: "site".into(),
                pattern: "广告站".into(),
                is_regex: false,
                enabled: true,
            },
            CleanRule {
                id: "2".into(),
                name: "ps".into(),
                pattern: r"PS[：:].*".into(),
                is_regex: true,
                enabled: true,
            },
        ];
        let out = clean_novel_text("正文第一段广告站\nPS：明天三更\n正文第二段", true, &rules, None);
        assert_eq!(out.paragraphs, vec!["正文第一段", "正文第二段"]);
        assert_eq!(out.cleaned_ads_count, 2);
    }
}
