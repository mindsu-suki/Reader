use std::borrow::Cow;

use once_cell::sync::Lazy;
use regex::{Captures, Regex};

use crate::models::CleanRule;

static BUILTIN_AD_PATTERNS: Lazy<Vec<Regex>> = Lazy::new(|| {
    let patterns = [
        // Common Biquge / novel site watermarks and promo lines (tightened to avoid deleting dialogue)
        r"(?i)请记住本书首发域名[：:]*[^\n]*",
        r"(?i)天才一秒记住[^\n]*",
        r"(?i)一秒记住【[^】\n]{1,30}】[^\n]*",
        r"(?i)笔趣阁[^\n]{0,40}(手机版|最快更新|无弹窗|首发|阅读网址|免费阅读)[^\n]*",
        r"(?i)(手机版|wap|最新)阅读网址[：:]*[^\n]*",
        r"(?im)^\s*本书由[^\n]{0,30}(首发|整理|提供)[^\n]*$",
        r"(?i)本章未完[，,]?\s*(请点击下一页|点击下一[页节])[^\n]*",
        r"(?i)请(大家)?收藏(本站|本书)[^\n]{0,30}",
        r"(?im)^\s*(如果)?(喜欢|觉得)[^\n]{0,20}(请收藏|推荐给朋友|加入书签)[^\n]*$",
        r"(?i)章节错误[，,、]?\s*点此举报[^\n]*",
        r"(?i)温馨提示[：:][^\n]*(浏览器|阅读模式|缓存|转码)[^\n]*",
        r"(?i)如果您发现本小说最新章节[^\n]*",
        r"(?i)https?://[a-zA-Z0-9._~:/?#\[\]@!$&'()*+,;=%-]+",
        r"(?i)\b(?:www|m)\.(?:[a-zA-Z0-9-]+\.)+(?:com|cn|net|org|cc|top|vip|la|tw|info|xyz|me)\b(?::\d+)?(?:/[a-zA-Z0-9._~:/?#\[\]@!$&'()*+,;=%-]*)?",
        r"(?i)[（(](求推荐票|求月票|求订阅|求打赏|求收藏|求鲜花|求评价票)[^）)\n]{0,20}[）)]",
        r"(?im)^\s*(求推荐票|求月票|求订阅|求打赏|求收藏|求鲜花|求评价票)[！!。,.，\s]{0,10}$",
        r"(?i)(上一章|下一章|返回目录|加入书签|投推荐票)(\s*[|｜/]\s*(上一章|下一章|返回目录|加入书签|投推荐票))+",
        r"(?i)网页版章节内容慢[，,]?请下载[^\n]*",
        r"(?i)为防止内容获取不全[^\n]*",
        r"[（(]\s*第\s*\d+\s*/\s*\d+\s*页\s*[)）]",
        r"(?im)^\s*本章未完[！!。，,\s]*$",
    ];
    patterns
        .iter()
        .filter_map(|p| Regex::new(p).ok())
        .collect()
});

// Preserve U+200C (ZWNJ) and U+200D (ZWJ) so emoji ZWJ sequences & complex scripts stay intact
static ZERO_WIDTH_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"[\u{200B}\u{200E}\u{200F}\u{FEFF}\u{00AD}\u{2060}]").unwrap());

static MULTI_SPACE_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"[ \t\u{00A0}\u{2000}-\u{200A}\u{202F}\u{205F}\u{3000}]+").unwrap());

pub struct CleanOutput {
    pub paragraphs: Vec<String>,
    pub cleaned_ads_count: usize,
    pub raw_char_count: usize,
}

enum CompiledRule {
    Regex(Regex),
    Literal(String),
}

/// Precompiled cleaner to avoid recompiling custom/source regexes once per chapter during bulk import.
pub struct CompiledCleaner {
    enable_builtin: bool,
    decode_entities: bool,
    extra_regex: Option<Regex>,
    custom_rules: Vec<CompiledRule>,
}

fn compile_non_empty_regex(pattern: &str) -> Option<Regex> {
    let trimmed = pattern.trim();
    if trimmed.is_empty() {
        return None;
    }
    let re = Regex::new(trimmed).ok()?;
    // Reject zero-width / match-everything patterns that inflate counts or corrupt text
    if re.is_match("") {
        return None;
    }
    Some(re)
}

fn apply_regex_count(re: &Regex, text: &mut String) -> usize {
    let mut count = 0usize;
    let replaced = re.replace_all(text, |caps: &Captures| {
        if !caps[0].is_empty() {
            count += 1;
        }
        ""
    });
    if let Cow::Owned(owned) = replaced {
        *text = owned;
    }
    count
}

impl CompiledCleaner {
    pub fn new(
        enable_builtin: bool,
        custom_rules: &[CleanRule],
        extra_source_regex: Option<&str>,
        decode_entities: bool,
    ) -> Self {
        let extra_regex = extra_source_regex.and_then(compile_non_empty_regex);
        let mut compiled = Vec::new();
        for rule in custom_rules {
            if !rule.enabled || rule.pattern.trim().is_empty() {
                continue;
            }
            if rule.is_regex {
                if let Some(re) = compile_non_empty_regex(&rule.pattern) {
                    compiled.push(CompiledRule::Regex(re));
                }
            } else {
                compiled.push(CompiledRule::Literal(rule.pattern.clone()));
            }
        }
        Self {
            enable_builtin,
            decode_entities,
            extra_regex,
            custom_rules: compiled,
        }
    }

    pub fn clean(&self, raw: &str) -> CleanOutput {
        let raw_char_count = raw.chars().count();
        let mut text = raw.replace("\r\n", "\n").replace('\r', "\n");
        if self.decode_entities {
            text = text
                .replace("&nbsp;", " ")
                .replace("&emsp;", " ")
                .replace("&ensp;", " ")
                .replace("&quot;", "\"")
                .replace("&amp;", "&")
                .replace("&lt;", "<")
                .replace("&gt;", ">");
        }

        // Strip invisible anti-scraper zero-width chars
        if let Cow::Owned(stripped) = ZERO_WIDTH_RE.replace_all(&text, "") {
            text = stripped;
        }

        let mut cleaned_ads_count: usize = 0;

        if self.enable_builtin {
            for re in BUILTIN_AD_PATTERNS.iter() {
                cleaned_ads_count += apply_regex_count(re, &mut text);
            }
        }

        if let Some(re) = &self.extra_regex {
            cleaned_ads_count += apply_regex_count(re, &mut text);
        }

        for rule in &self.custom_rules {
            match rule {
                CompiledRule::Regex(re) => {
                    cleaned_ads_count += apply_regex_count(re, &mut text);
                }
                CompiledRule::Literal(pat) => {
                    let count = text.matches(pat.as_str()).count();
                    if count > 0 {
                        cleaned_ads_count += count;
                        text = text.replace(pat.as_str(), "");
                    }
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
            // Drop stray bracket/pipe-only ad remnants when built-in cleaning is enabled,
            // while preserving novel scene-break dividers like "***", "---", "===", "___".
            if self.enable_builtin
                && trimmed.chars().all(|c| {
                    matches!(
                        c,
                        '(' | ')' | '（' | '）' | '[' | ']' | '【' | '】' | '|' | '｜' | ' '
                    )
                })
            {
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
}

/// Normalize, optionally decode residual entities, strip site ads, and split into clean paragraphs.
pub fn clean_novel_text_with_options(
    raw: &str,
    enable_builtin: bool,
    custom_rules: &[CleanRule],
    extra_source_regex: Option<&str>,
    decode_entities: bool,
) -> CleanOutput {
    CompiledCleaner::new(
        enable_builtin,
        custom_rules,
        extra_source_regex,
        decode_entities,
    )
    .clean(raw)
}

/// Convenience wrapper preserving backward compatibility (decodes residual HTML entities).
pub fn clean_novel_text(
    raw: &str,
    enable_builtin: bool,
    custom_rules: &[CleanRule],
    extra_source_regex: Option<&str>,
) -> CleanOutput {
    clean_novel_text_with_options(raw, enable_builtin, custom_rules, extra_source_regex, true)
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
        assert_eq!(
            out.paragraphs[0],
            "清晨的薄雾笼罩着黑铁城，钟楼敲响了第七下。"
        );
        assert_eq!(
            out.paragraphs[1],
            "“准备出发吧。”他合上手里的笔记，推开木门。"
        );
        assert!(out.cleaned_ads_count >= 4);
    }

    #[test]
    fn does_not_delete_legitimate_dialogue_or_stats() {
        let sample = [
            "生命值（120/200）骤然下降！",
            "掌柜笑着对他说：“公子，这幅古画极为难得，请收藏好，切莫让旁人瞧见了。”",
            "老先生抚须道：“本书由先师亲手整理，后来不知为何流落至此。”",
            "过目不忘的他只用一秒记住了地图上的路线，随即纵身跃下悬崖。",
            "他觉得这本书不错，“你如果喜欢，请收藏起来吧。”说着便转身离开。",
            "他叹了口气，心想就算求收藏也未必有人肯看，转身走出了书肆。",
            "他翻开古书，看到页脚写着“本章未完”四个字，心中不由得一凛。",
            "***",
            "---",
        ]
        .join("\n");

        let out = clean_novel_text_with_options(&sample, true, &[], None, false);
        assert_eq!(out.paragraphs.len(), 9);
        assert_eq!(out.cleaned_ads_count, 0);
    }

    #[test]
    fn skips_zero_width_and_invalid_custom_regex() {
        let rules = vec![
            CleanRule {
                id: "1".into(),
                name: "zero".into(),
                pattern: "a*".into(),
                is_regex: true,
                enabled: true,
            },
            CleanRule {
                id: "2".into(),
                name: "bad".into(),
                pattern: "[unclosed".into(),
                is_regex: true,
                enabled: true,
            },
        ];
        let out = clean_novel_text_with_options("你好世界", true, &rules, Some("^"), false);
        assert_eq!(out.paragraphs, vec!["你好世界"]);
        assert_eq!(out.cleaned_ads_count, 0);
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
        let out = clean_novel_text(
            "正文第一段广告站\nPS：明天三更\n正文第二段",
            true,
            &rules,
            None,
        );
        assert_eq!(out.paragraphs, vec!["正文第一段", "正文第二段"]);
        assert_eq!(out.cleaned_ads_count, 2);
    }
}
