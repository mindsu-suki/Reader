use std::fs;
use std::path::Path;

use chardetng::EncodingDetector;
use encoding_rs::{GB18030, UTF_16BE, UTF_16LE, UTF_8};
use once_cell::sync::Lazy;
use regex::Regex;

use crate::cleaner::clean_novel_text;
use crate::models::{CleanRule, ChapterContent, ChapterMeta};

static DEFAULT_CHAPTER_RE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"^(?:第[零〇一二三四五六七八九十百千万两0-9]{1,9}[章回节卷集部篇话]|(?:Chapter|CHAPTER|Prologue|Epilogue)\s+[0-9IVXLC]+|序章|楔子|引子|尾声|番外)(?:[\s:：\-—·、.][^\n]{0,60})?$",
    )
    .unwrap()
});

pub struct ParsedLocalBook {
    pub title: String,
    pub author: String,
    pub chapters: Vec<(ChapterMeta, Vec<String>)>,
}

/// Auto-detect UTF-8 / UTF-16 / GB18030 / GBK encoding and decode to UTF-8 String.
pub fn decode_bytes_auto(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return UTF_8.decode(&bytes[3..]).0.into_owned();
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        return UTF_16LE.decode(&bytes[2..]).0.into_owned();
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        return UTF_16BE.decode(&bytes[2..]).0.into_owned();
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }

    let mut detector = EncodingDetector::new();
    let sample_len = bytes.len().min(64 * 1024);
    detector.feed(&bytes[..sample_len], bytes.len() <= sample_len);
    let enc = detector.guess(None, true);
    // For Chinese text, GB18030 is a strict superset of GBK
    let final_enc = if enc.name().eq_ignore_ascii_case("gbk") {
        GB18030
    } else {
        enc
    };
    final_enc.decode(bytes).0.into_owned()
}

pub fn parse_txt_file(
    path: &Path,
    custom_chapter_regex: &str,
    enable_builtin_clean: bool,
    custom_clean_rules: &[CleanRule],
) -> Result<ParsedLocalBook, String> {
    let bytes = fs::read(path).map_err(|e| format!("读取 TXT 失败: {e}"))?;
    if bytes.is_empty() {
        return Err("TXT 文件为空".to_string());
    }

    let text = decode_bytes_auto(&bytes).replace("\r\n", "\n").replace('\r', "\n");
    let title = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "未命名书籍".to_string());

    let custom_re = if !custom_chapter_regex.trim().is_empty() {
        Regex::new(custom_chapter_regex.trim()).ok()
    } else {
        None
    };
    let chapter_re = custom_re.as_ref().unwrap_or(&DEFAULT_CHAPTER_RE);

    let mut raw_chapters: Vec<(String, String)> = Vec::new();
    let mut current_title = "序言 / 正文".to_string();
    let mut current_buf = String::new();

    for line in text.lines() {
        let trimmed = line.trim();
        if !trimmed.is_empty() && trimmed.chars().count() <= 72 && chapter_re.is_match(trimmed) {
            if !current_buf.trim().is_empty() {
                raw_chapters.push((current_title, std::mem::take(&mut current_buf)));
            }
            current_title = trimmed.to_string();
        } else {
            current_buf.push_str(line);
            current_buf.push('\n');
        }
    }
    if !current_buf.trim().is_empty() || raw_chapters.is_empty() {
        raw_chapters.push((current_title, current_buf));
    }

    // If no chapter headings matched and file is large, chunk into ~6000-char virtual chapters
    if raw_chapters.len() == 1 && raw_chapters[0].1.chars().count() > 8000 {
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

    let mut chapters = Vec::with_capacity(raw_chapters.len());
    for (idx, (ch_title, ch_body)) in raw_chapters.into_iter().enumerate() {
        let cleaned = clean_novel_text(&ch_body, enable_builtin_clean, custom_clean_rules, None);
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

    Ok(ParsedLocalBook {
        title,
        author: "本地 TXT".to_string(),
        chapters,
    })
}

pub fn build_chapter_content(book_id: &str, meta: &ChapterMeta, paragraphs: Vec<String>) -> ChapterContent {
    let raw_char_count = paragraphs.iter().map(|p| p.chars().count()).sum();
    ChapterContent {
        book_id: book_id.to_string(),
        chapter_index: meta.index,
        title: meta.title.clone(),
        paragraphs,
        raw_char_count,
        cleaned_ads_count: 0,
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
    fn matches_standard_chinese_chapters() {
        assert!(DEFAULT_CHAPTER_RE.is_match("第一章 风起云涌"));
        assert!(DEFAULT_CHAPTER_RE.is_match("第1024章：终局之战"));
        assert!(DEFAULT_CHAPTER_RE.is_match("Chapter 12 - The Storm"));
        assert!(!DEFAULT_CHAPTER_RE.is_match("这是一段普通正文，提到了第一章但是不是标题。"));
    }
}
