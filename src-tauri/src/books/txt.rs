use std::fs;
use std::path::Path;

use chardetng::EncodingDetector;
use encoding_rs::{Encoding, GB18030, UTF_16BE, UTF_16LE, UTF_8};
use once_cell::sync::Lazy;
use regex::Regex;

use crate::cleaner::CompiledCleaner;
use crate::models::{ChapterContent, ChapterMeta, CleanRule};

static DEFAULT_CHAPTER_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"^(?i)(?:第[零〇一二三四五六七八九十百千万两0-9]{1,9}[章回节卷集部篇话](?:[\s:：\-—·、.][^\n]{0,60}|[^\s，。！？；”’]{1,30})?|(?:Chapter|Part)\s+[0-9IVXLC]+(?:[\s:：\-—·、.][^\n]{0,60})?|(?:Prologue|Epilogue)(?:\s+[0-9IVXLC]+)?(?:[\s:：\-—·、.][^\n]{0,60})?|(?:序章|楔子|引子|尾声)(?:[\s:：\-—·、.][^\n]{0,60})?|番外(?:\s*[0-9一二三四五六七八九十]+)?(?:[\s:：\-—·、.][^\n]{0,60})?)$",
    )
    .unwrap()
});

static XML_ENCODING_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?i)<\?xml[^>]*encoding\s*=\s*["']([a-z0-9_-]+)["']"#).unwrap()
});

static HTML_META_CHARSET_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?i)<meta\b[^>]*charset\s*=\s*["']?([a-z0-9_-]+)"#).unwrap()
});

pub struct ParsedChapter {
    pub meta: ChapterMeta,
    pub paragraphs: Vec<String>,
    pub raw_char_count: usize,
    pub cleaned_ads_count: usize,
}

pub struct ParsedLocalBook {
    pub title: String,
    pub author: String,
    pub chapters: Vec<ParsedChapter>,
}

fn detect_bomless_utf16(bytes: &[u8]) -> Option<&'static Encoding> {
    if bytes.len() < 4 || bytes.len() % 2 != 0 {
        return None;
    }
    let sample_pairs = (bytes.len() / 2).min(128);
    let mut even_zeros = 0usize;
    let mut odd_zeros = 0usize;
    for i in 0..sample_pairs {
        if bytes[i * 2] == 0 {
            even_zeros += 1;
        }
        if bytes[i * 2 + 1] == 0 {
            odd_zeros += 1;
        }
    }
    if odd_zeros * 10 >= sample_pairs * 7 && even_zeros * 10 <= sample_pairs {
        Some(UTF_16LE)
    } else if even_zeros * 10 >= sample_pairs * 7 && odd_zeros * 10 <= sample_pairs {
        Some(UTF_16BE)
    } else {
        None
    }
}

fn decode_utf32_le(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() / 4);
    for chunk in bytes.chunks_exact(4) {
        let code = u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        out.push(char::from_u32(code).unwrap_or('\u{FFFD}'));
    }
    out
}

fn decode_utf32_be(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() / 4);
    for chunk in bytes.chunks_exact(4) {
        let code = u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
        out.push(char::from_u32(code).unwrap_or('\u{FFFD}'));
    }
    out
}

/// Auto-detect UTF-8 / UTF-16 / UTF-32 / GB18030 / GBK encoding and decode to UTF-8 String.
pub fn decode_bytes_auto(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return UTF_8.decode(&bytes[3..]).0.into_owned();
    }
    // Check 4-byte UTF-32 BOM before 2-byte UTF-16 BOM
    if bytes.starts_with(&[0xFF, 0xFE, 0x00, 0x00]) {
        return decode_utf32_le(&bytes[4..]);
    }
    if bytes.starts_with(&[0x00, 0x00, 0xFE, 0xFF]) {
        return decode_utf32_be(&bytes[4..]);
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        return UTF_16LE.decode(&bytes[2..]).0.into_owned();
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        return UTF_16BE.decode(&bytes[2..]).0.into_owned();
    }
    if let Some(enc) = detect_bomless_utf16(bytes) {
        return enc.decode(bytes).0.into_owned();
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }

    let sample_cap = 64 * 1024;
    let sample = if bytes.len() > sample_cap && bytes[..sample_cap].is_ascii() {
        // Advance past huge ASCII headers so chardetng actually sees non-ASCII GBK bytes
        if let Some(pos) = bytes.iter().position(|&b| b >= 0x80) {
            let start = pos.saturating_sub(1024);
            let end = (start + sample_cap).min(bytes.len());
            &bytes[start..end]
        } else {
            &bytes[..sample_cap]
        }
    } else {
        &bytes[..bytes.len().min(sample_cap)]
    };

    let mut detector = EncodingDetector::new();
    detector.feed(sample, sample.len() == bytes.len());
    let enc = detector.guess(None, true);
    // For Chinese text, GB18030 is a strict superset of GBK
    let final_enc = if enc.name().eq_ignore_ascii_case("gbk") {
        GB18030
    } else {
        enc
    };
    final_enc.decode(bytes).0.into_owned()
}

/// Decode XML/XHTML bytes respecting `<?xml encoding="..."?>` or `<meta charset="...">` before auto-detect.
pub fn decode_xml_or_html_bytes(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF])
        || bytes.starts_with(&[0xFF, 0xFE])
        || bytes.starts_with(&[0xFE, 0xFF])
        || bytes.starts_with(&[0x00, 0x00, 0xFE, 0xFF])
    {
        return decode_bytes_auto(bytes);
    }

    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(2048)]);
    let declared = XML_ENCODING_RE
        .captures(&head)
        .or_else(|| HTML_META_CHARSET_RE.captures(&head))
        .and_then(|c| c.get(1).map(|m| m.as_str().to_ascii_lowercase()));

    if let Some(label) = declared {
        if matches!(label.as_str(), "gbk" | "gb2312" | "gb18030" | "gb_2312-80") {
            return GB18030.decode(bytes).0.into_owned();
        }
        if let Some(enc) = Encoding::for_label(label.as_bytes()) {
            return enc.decode(bytes).0.into_owned();
        }
    }

    decode_bytes_auto(bytes)
}

pub fn parse_txt_file(
    path: &Path,
    custom_chapter_regex: &str,
    enable_builtin_clean: bool,
    custom_clean_rules: &[CleanRule],
) -> Result<ParsedLocalBook, String> {
    parse_txt_file_with_title(
        path,
        None,
        custom_chapter_regex,
        enable_builtin_clean,
        custom_clean_rules,
    )
}

pub fn parse_txt_file_with_title(
    path: &Path,
    title_override: Option<&str>,
    custom_chapter_regex: &str,
    enable_builtin_clean: bool,
    custom_clean_rules: &[CleanRule],
) -> Result<ParsedLocalBook, String> {
    let bytes = fs::read(path).map_err(|e| format!("读取 TXT 失败: {e}"))?;
    if bytes.is_empty() {
        return Err("TXT 文件为空".to_string());
    }

    let text = decode_bytes_auto(&bytes)
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    if text.trim_matches(|c: char| c.is_whitespace() || c == '\u{FEFF}').is_empty() {
        return Err("TXT 文件为空".to_string());
    }

    let title = title_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            path.file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "未命名书籍".to_string())
        });

    let custom_re = if !custom_chapter_regex.trim().is_empty() {
        let re = Regex::new(custom_chapter_regex.trim())
            .map_err(|e| format!("自定义章节正则无效: {e}"))?;
        if re.is_match("") {
            return Err("自定义章节正则不能匹配空字符串（如 .* / ^ / a*）".to_string());
        }
        Some(re)
    } else {
        None
    };
    let is_custom = custom_re.is_some();
    let chapter_re = custom_re.as_ref().unwrap_or(&DEFAULT_CHAPTER_RE);

    let mut raw_chapters: Vec<(String, String)> = Vec::new();
    let mut current_title = "序言 / 正文".to_string();
    let mut current_buf = String::new();
    let mut matched_any_heading = false;
    let mut pending_heading = false;

    for line in text.lines() {
        let trimmed = line.trim();
        let is_heading = if is_custom {
            !trimmed.is_empty() && chapter_re.is_match(line)
        } else {
            !trimmed.is_empty() && trimmed.chars().count() <= 72 && chapter_re.is_match(trimmed)
        };

        if is_heading {
            if !current_buf.trim().is_empty() {
                raw_chapters.push((current_title, std::mem::take(&mut current_buf)));
                current_title = trimmed.to_string();
            } else if pending_heading {
                // Combine consecutive volume + chapter headings instead of silently dropping the first
                current_title = format!("{current_title} · {trimmed}");
            } else {
                current_title = trimmed.to_string();
            }
            matched_any_heading = true;
            pending_heading = true;
        } else {
            current_buf.push_str(line);
            current_buf.push('\n');
            if !trimmed.is_empty() {
                pending_heading = false;
            }
        }
    }

    if !current_buf.trim().is_empty() || pending_heading || raw_chapters.is_empty() {
        raw_chapters.push((current_title, current_buf));
    }

    // Only chunk into virtual chapters when NO heading matched and file is large
    if !matched_any_heading && raw_chapters.len() == 1 && raw_chapters[0].1.chars().count() > 8000 {
        let whole = std::mem::take(&mut raw_chapters[0].1);
        raw_chapters.clear();
        let mut chunk = String::new();
        let mut chunk_chars = 0usize;
        let mut idx = 1usize;
        for line in whole.lines() {
            chunk.push_str(line);
            chunk.push('\n');
            chunk_chars += line.chars().count() + 1;
            if chunk_chars >= 6000 {
                raw_chapters.push((format!("第 {idx} 节"), std::mem::take(&mut chunk)));
                chunk_chars = 0;
                idx += 1;
            }
        }
        if !chunk.trim().is_empty() {
            raw_chapters.push((format!("第 {idx} 节"), chunk));
        }
    }

    let cleaner = CompiledCleaner::new(enable_builtin_clean, custom_clean_rules, None, false);
    let mut chapters = Vec::with_capacity(raw_chapters.len());
    for (ch_title, ch_body) in raw_chapters {
        let cleaned = cleaner.clean(&ch_body);
        if cleaned.paragraphs.is_empty() {
            continue;
        }
        let idx = chapters.len();
        chapters.push(ParsedChapter {
            meta: ChapterMeta {
                index: idx,
                title: ch_title,
                url: String::new(),
                cached: true,
                remote_index: None,
            },
            paragraphs: cleaned.paragraphs,
            raw_char_count: cleaned.raw_char_count,
            cleaned_ads_count: cleaned.cleaned_ads_count,
        });
    }

    if chapters.is_empty() {
        return Err("TXT 文件净化后无有效正文内容".to_string());
    }

    Ok(ParsedLocalBook {
        title,
        author: "本地 TXT".to_string(),
        chapters,
    })
}

pub fn build_chapter_content(book_id: &str, ch: ParsedChapter) -> ChapterContent {
    ChapterContent {
        book_id: book_id.to_string(),
        chapter_index: ch.meta.index,
        title: ch.meta.title,
        paragraphs: ch.paragraphs,
        raw_char_count: ch.raw_char_count,
        cleaned_ads_count: ch.cleaned_ads_count,
        from_cache: true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_gbk_chinese_text() {
        let (encoded, _, _) = GB18030.encode("第一章 初入江湖\r\n这是一个测试段落。");
        let decoded = decode_bytes_auto(&encoded);
        assert!(decoded.contains("第一章 初入江湖"));
        assert!(decoded.contains("这是一个测试段落。"));
    }

    #[test]
    fn decodes_utf32_le_and_bomless_utf16_le() {
        let mut utf32 = vec![0xFF, 0xFE, 0x00, 0x00];
        for c in "你好".chars() {
            utf32.extend_from_slice(&(c as u32).to_le_bytes());
        }
        assert_eq!(decode_bytes_auto(&utf32), "你好");

        let mut utf16 = Vec::new();
        for u in "Chapter 1 Hello World".encode_utf16() {
            utf16.extend_from_slice(&u.to_le_bytes());
        }
        assert_eq!(decode_bytes_auto(&utf16), "Chapter 1 Hello World");
    }

    #[test]
    fn matches_standard_and_extended_chapters() {
        assert!(DEFAULT_CHAPTER_RE.is_match("第一章 风起云涌"));
        assert!(DEFAULT_CHAPTER_RE.is_match("第一章初入江湖"));
        assert!(DEFAULT_CHAPTER_RE.is_match("第1024章：终局之战"));
        assert!(DEFAULT_CHAPTER_RE.is_match("Chapter 12 - The Storm"));
        assert!(DEFAULT_CHAPTER_RE.is_match("chapter 3"));
        assert!(DEFAULT_CHAPTER_RE.is_match("Prologue"));
        assert!(DEFAULT_CHAPTER_RE.is_match("番外1 某人的故事"));
        assert!(!DEFAULT_CHAPTER_RE.is_match("这是一段普通正文，提到了第一章但是不是标题。"));
    }
}
