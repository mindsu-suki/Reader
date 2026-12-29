use std::time::Duration;

use chardetng::EncodingDetector;
use encoding_rs::{Encoding, GB18030, UTF_8};
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, ACCEPT_LANGUAGE, REFERER, USER_AGENT};
use reqwest::Client;
use url::Url;

const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

pub fn build_client(proxy_url: &str, timeout_secs: u64) -> Result<Client, String> {
    let mut headers = HeaderMap::new();
    headers.insert(USER_AGENT, HeaderValue::from_static(DEFAULT_UA));
    headers.insert(
        ACCEPT,
        HeaderValue::from_static("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"),
    );
    headers.insert(
        ACCEPT_LANGUAGE,
        HeaderValue::from_static("zh-CN,zh;q=0.9,en;q=0.8"),
    );

    let mut builder = Client::builder()
        .default_headers(headers)
        .cookie_store(true)
        .redirect(reqwest::redirect::Policy::limited(6))
        .timeout(Duration::from_secs(timeout_secs))
        .connect_timeout(Duration::from_secs(timeout_secs.min(10)));

    let p = proxy_url.trim();
    if !p.is_empty() {
        let proxy = reqwest::Proxy::all(p).map_err(|e| format!("代理配置无效: {e}"))?;
        builder = builder.proxy(proxy);
    }

    builder.build().map_err(|e| format!("创建 HTTP 客户端失败: {e}"))
}

/// Encode search keyword according to site charset ("utf-8", "gbk", or "auto" -> utf-8).
pub fn encode_keyword(keyword: &str, charset: &str) -> String {
    let lower = charset.trim().to_ascii_lowercase();
    if lower == "gbk" || lower == "gb2312" || lower == "gb18030" {
        let (bytes, _, _) = GB18030.encode(keyword);
        let mut out = String::with_capacity(bytes.len() * 3);
        for &b in bytes.as_ref() {
            if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
                out.push(b as char);
            } else {
                use std::fmt::Write;
                let _ = write!(&mut out, "%{:02X}", b);
            }
        }
        out
    } else {
        utf8_percent_encode(keyword, NON_ALPHANUMERIC).to_string()
    }
}

pub fn resolve_url(base_url: &str, href: &str) -> String {
    let trimmed = href.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        return trimmed.to_string();
    }
    if trimmed.starts_with("//") {
        if let Ok(base) = Url::parse(base_url) {
            return format!("{}:{trimmed}", base.scheme());
        }
        return format!("https:{trimmed}");
    }
    if let Ok(base) = Url::parse(base_url) {
        if let Ok(joined) = base.join(trimmed) {
            return joined.to_string();
        }
    }
    trimmed.to_string()
}

/// Decode HTTP response bytes using explicit charset hint -> HTTP Content-Type -> HTML <meta> -> chardetng.
pub fn decode_html_bytes(bytes: &[u8], content_type: Option<&str>, charset_hint: &str) -> String {
    let hint = charset_hint.trim().to_ascii_lowercase();
    if !hint.is_empty() && hint != "auto" {
        if let Some(enc) = Encoding::for_label(hint.as_bytes()) {
            return enc.decode(bytes).0.into_owned();
        }
    }

    if let Some(ct) = content_type {
        let lower = ct.to_ascii_lowercase();
        if let Some(idx) = lower.find("charset=") {
            let label = lower[idx + 8..]
                .split([';', ' ', '"', '\''])
                .next()
                .unwrap_or("")
                .trim();
            if let Some(enc) = Encoding::for_label(label.as_bytes()) {
                return enc.decode(bytes).0.into_owned();
            }
        }
    }

    // Inspect head bytes for <meta charset="..."> or content="...charset=..."
    let head_len = bytes.len().min(4096);
    let head_ascii = String::from_utf8_lossy(&bytes[..head_len]).to_ascii_lowercase();
    if let Ok(re) = Regex::new(r#"charset\s*=\s*["']?([a-z0-9_-]+)"#) {
        if let Some(cap) = re.captures(&head_ascii) {
            if let Some(m) = cap.get(1) {
                let label = m.as_str();
                if label.contains("gb") {
                    return GB18030.decode(bytes).0.into_owned();
                }
                if let Some(enc) = Encoding::for_label(label.as_bytes()) {
                    return enc.decode(bytes).0.into_owned();
                }
            }
        }
    }

    if let Ok(utf8) = std::str::from_utf8(bytes) {
        return utf8.to_string();
    }

    let mut detector = EncodingDetector::new();
    detector.feed(&bytes[..bytes.len().min(32 * 1024)], true);
    let enc = detector.guess(None, true);
    if enc == UTF_8 {
        UTF_8.decode(bytes).0.into_owned()
    } else if enc.name().to_ascii_lowercase().contains("gb") {
        GB18030.decode(bytes).0.into_owned()
    } else {
        enc.decode(bytes).0.into_owned()
    }
}

pub struct FetchResponse {
    pub final_url: String,
    pub status: u16,
    pub html: String,
}

pub async fn fetch_get(
    client: &Client,
    url: &str,
    referer: Option<&str>,
    charset_hint: &str,
) -> Result<FetchResponse, String> {
    let mut req = client.get(url);
    if let Some(r) = referer {
        if let Ok(val) = HeaderValue::from_str(r) {
            req = req.header(REFERER, val);
        }
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("请求失败 ({url}): {e}"))?;
    let status = resp.status().as_u16();
    let final_url = resp.url().to_string();
    let ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("读取响应体失败 ({url}): {e}"))?;
    let html = decode_html_bytes(&bytes, ct.as_deref(), charset_hint);
    Ok(FetchResponse {
        final_url,
        status,
        html,
    })
}

pub async fn fetch_post_form(
    client: &Client,
    url: &str,
    raw_form_body: &str,
    referer: Option<&str>,
    charset_hint: &str,
) -> Result<FetchResponse, String> {
    let mut req = client
        .post(url)
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/x-www-form-urlencoded",
        )
        .body(raw_form_body.to_string());

    if let Some(r) = referer {
        if let Ok(val) = HeaderValue::from_str(r) {
            req = req.header(REFERER, val);
        }
    }

    let resp = req
        .send()
        .await
        .map_err(|e| format!("POST 请求失败 ({url}): {e}"))?;
    let status = resp.status().as_u16();
    let final_url = resp.url().to_string();
    let ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("读取 POST 响应失败 ({url}): {e}"))?;
    let html = decode_html_bytes(&bytes, ct.as_deref(), charset_hint);
    Ok(FetchResponse {
        final_url,
        status,
        html,
    })
}
