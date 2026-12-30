use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::Duration;

use chardetng::EncodingDetector;
use encoding_rs::{Encoding, GB18030, UTF_8};
use once_cell::sync::Lazy;
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, ACCEPT_LANGUAGE, REFERER, USER_AGENT};
use reqwest::Client;
use url::Url;

const DEFAULT_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_HTML_BYTES: usize = 16 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum RedirectMode {
    Public,
    Global,
    AllowPrivate,
}

static CLIENT_CACHE: Lazy<Mutex<HashMap<(RedirectMode, String, u64), Client>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

const MAX_CLIENT_CACHE_ENTRIES: usize = 16;

static CONTENT_TYPE_CHARSET_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)(?:^|[;\s])charset\s*=\s*["']?([a-z0-9_-]+)"#).unwrap());

static HTML_META_CHARSET_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r#"(?i)<meta\b[^>]*charset\s*=\s*["']?([a-z0-9_-]+)"#).unwrap());

fn build_client_internal(
    redirect_mode: RedirectMode,
    proxy_url: &str,
    timeout_secs: u64,
) -> Result<Client, String> {
    let p = proxy_url.trim().to_string();
    let key = (redirect_mode, p.clone(), timeout_secs);
    if let Some(existing) = CLIENT_CACHE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        .cloned()
    {
        return Ok(existing);
    }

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

    let redirect_policy = match redirect_mode {
        RedirectMode::AllowPrivate => reqwest::redirect::Policy::limited(6),
        RedirectMode::Public => reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 6 {
                return attempt.error("too many redirects");
            }
            match validate_public_http_url(attempt.url().as_str()) {
                Ok(_) => attempt.follow(),
                Err(e) => attempt.error(e),
            }
        }),
        RedirectMode::Global => reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 6 {
                return attempt.error("too many redirects");
            }
            match validate_global_http_url(attempt.url().as_str()) {
                Ok(_) => attempt.follow(),
                Err(e) => attempt.error(e),
            }
        }),
    };

    let mut builder = Client::builder()
        .default_headers(headers)
        .cookie_store(true)
        .redirect(redirect_policy)
        .timeout(Duration::from_secs(timeout_secs))
        .connect_timeout(Duration::from_secs(timeout_secs.min(10)));

    if !p.is_empty() {
        let proxy = reqwest::Proxy::all(&p).map_err(|e| format!("代理配置无效: {e}"))?;
        builder = builder.proxy(proxy);
    }

    let client = builder
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {e}"))?;
    let mut cache = CLIENT_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if cache.len() >= MAX_CLIENT_CACHE_ENTRIES {
        cache.clear();
    }
    cache.insert(key, client.clone());
    Ok(client)
}

pub fn build_client(proxy_url: &str, timeout_secs: u64) -> Result<Client, String> {
    build_client_internal(RedirectMode::Public, proxy_url, timeout_secs)
}

pub fn build_global_client(proxy_url: &str, timeout_secs: u64) -> Result<Client, String> {
    build_client_internal(RedirectMode::Global, proxy_url, timeout_secs)
}

pub fn build_client_for_legado(
    proxy_url: &str,
    timeout_secs: u64,
    target_url: &str,
) -> Result<Client, String> {
    if is_private_or_loopback_url(target_url) {
        build_client_internal(RedirectMode::AllowPrivate, "", timeout_secs)
    } else {
        build_client_internal(RedirectMode::Public, proxy_url, timeout_secs)
    }
}

pub fn is_private_or_loopback_url(raw: &str) -> bool {
    let Ok(parsed) = Url::parse(raw.trim()) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let lower_host = host.to_ascii_lowercase();
    if lower_host == "localhost"
        || lower_host.ends_with(".localhost")
        || lower_host.ends_with(".local")
    {
        return true;
    }
    let bare = lower_host.trim_matches(['[', ']']);
    if let Ok(ip) = bare.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => {
                v4.is_loopback() || v4.is_private() || v4.is_link_local() || v4.is_unspecified()
            }
            IpAddr::V6(v6) => {
                if let Some(mapped) = v6.to_ipv4_mapped() {
                    mapped.is_loopback()
                        || mapped.is_private()
                        || mapped.is_link_local()
                        || mapped.is_unspecified()
                } else {
                    v6.is_loopback()
                        || v6.is_unspecified()
                        || (v6.segments()[0] & 0xffc0) == 0xfe80
                        || (v6.segments()[0] & 0xfe00) == 0xfc00
                }
            }
        };
    }
    false
}

/// Validate external HTTP/HTTPS URLs and reject loopback / link-local / cloud metadata SSRF targets.
pub fn validate_public_http_url(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("URL 不能为空".to_string());
    }
    let parsed = Url::parse(trimmed).map_err(|e| format!("URL 格式无效: {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("仅支持 http:// 或 https:// 协议的链接".to_string());
    }
    let Some(host) = parsed.host_str() else {
        return Err("URL 缺少主机名".to_string());
    };
    let lower_host = host.to_ascii_lowercase();
    if lower_host == "localhost"
        || lower_host.ends_with(".localhost")
        || lower_host.ends_with(".local")
    {
        return Err("出于安全考虑，不允许直接访问本机地址".to_string());
    }
    let bare = lower_host.trim_matches(['[', ']']);
    if let Ok(ip) = bare.parse::<IpAddr>() {
        let blocked = match ip {
            IpAddr::V4(v4) => {
                v4.is_loopback() || v4.is_link_local() || v4.is_unspecified()
            }
            IpAddr::V6(v6) => {
                if let Some(mapped) = v6.to_ipv4_mapped() {
                    mapped.is_loopback() || mapped.is_link_local() || mapped.is_unspecified()
                } else {
                    v6.is_loopback()
                        || v6.is_unspecified()
                        || (v6.segments()[0] & 0xffc0) == 0xfe80
                }
            }
        };
        if blocked {
            return Err("出于安全考虑，不允许访问回环或链路本地地址".to_string());
        }
    }
    Ok(parsed)
}

/// Strictly validate global HTTP/HTTPS URLs, rejecting loopback, link-local, unspecified,
/// RFC 1918 private IPv4 (`10/8`, `172.16/12`, `192.168/16`), IPv4-mapped private IPv6,
/// and IPv6 ULA (`fc00::/7`) targets.
pub fn validate_global_http_url(raw: &str) -> Result<Url, String> {
    let parsed = validate_public_http_url(raw)?;
    if is_private_or_loopback_url(parsed.as_str()) {
        return Err("出于安全考虑，不允许访问内网或私有 IP 地址".to_string());
    }
    Ok(parsed)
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

pub fn normalize_url_key(url: &str) -> String {
    let no_frag = url.split('#').next().unwrap_or(url);
    no_frag.trim_end_matches('/').to_string()
}

/// Resolve `href` against `base_url`, allowing ONLY `http://` or `https://` URLs and stripping fragments.
pub fn resolve_url(base_url: &str, href: &str) -> String {
    let trimmed = href.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return String::new();
    }

    let resolved = if trimmed.starts_with("//") {
        let scheme = Url::parse(base_url)
            .ok()
            .filter(|u| matches!(u.scheme(), "http" | "https"))
            .map(|u| u.scheme().to_string())
            .unwrap_or_else(|| "https".to_string());
        Url::parse(&format!("{scheme}:{trimmed}")).ok()
    } else if let Ok(abs) = Url::parse(trimmed) {
        Some(abs)
    } else if let Ok(base) = Url::parse(base_url) {
        base.join(trimmed).ok()
    } else {
        None
    };

    let Some(mut url) = resolved else {
        return String::new();
    };
    if !matches!(url.scheme(), "http" | "https") {
        return String::new();
    }
    url.set_fragment(None);
    url.to_string()
}

fn is_gb_label(label: &str) -> bool {
    matches!(label, "gbk" | "gb2312" | "gb18030" | "gb_2312-80" | "cp936")
}

/// Decode HTTP response bytes using explicit charset hint -> BOM -> HTTP Content-Type -> HTML <meta> -> chardetng.
pub fn decode_html_bytes(bytes: &[u8], content_type: Option<&str>, charset_hint: &str) -> String {
    let hint = charset_hint.trim().to_ascii_lowercase();
    if !hint.is_empty() && hint != "auto" {
        if is_gb_label(&hint) {
            return GB18030.decode(bytes).0.into_owned();
        }
        if let Some(enc) = Encoding::for_label(hint.as_bytes()) {
            return enc.decode(bytes).0.into_owned();
        }
    }

    if let Some((enc, bom_len)) = Encoding::for_bom(bytes) {
        return enc.decode(&bytes[bom_len..]).0.into_owned();
    }

    if let Some(ct) = content_type {
        if let Some(cap) = CONTENT_TYPE_CHARSET_RE.captures(ct) {
            if let Some(m) = cap.get(1) {
                let label = m.as_str().to_ascii_lowercase();
                if is_gb_label(&label) {
                    return GB18030.decode(bytes).0.into_owned();
                }
                if let Some(enc) = Encoding::for_label(label.as_bytes()) {
                    return enc.decode(bytes).0.into_owned();
                }
            }
        }
    }

    // Inspect anchored <meta ... charset=...> tags in the first 8KB
    let head_len = bytes.len().min(8192);
    let head_ascii = String::from_utf8_lossy(&bytes[..head_len]);
    if let Some(cap) = HTML_META_CHARSET_RE.captures(&head_ascii) {
        if let Some(m) = cap.get(1) {
            let label = m.as_str().to_ascii_lowercase();
            if is_gb_label(&label) {
                return GB18030.decode(bytes).0.into_owned();
            }
            if let Some(enc) = Encoding::for_label(label.as_bytes()) {
                return enc.decode(bytes).0.into_owned();
            }
        }
    }

    if let Ok(utf8) = std::str::from_utf8(bytes) {
        return utf8.to_string();
    }

    let mut detector = EncodingDetector::new();
    let sample_len = bytes.len().min(32 * 1024);
    detector.feed(&bytes[..sample_len], bytes.len() <= sample_len);
    let enc = detector.guess(None, true);
    if enc == UTF_8 {
        UTF_8.decode(bytes).0.into_owned()
    } else if enc.name().eq_ignore_ascii_case("gbk") {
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

async fn read_response_capped(
    mut resp: reqwest::Response,
    url: &str,
    charset_hint: &str,
    label: &str,
) -> Result<FetchResponse, String> {
    let status = resp.status().as_u16();
    let final_url = resp.url().to_string();
    if !(200..300).contains(&status) {
        return Err(format!("HTTP {status} ({final_url})"));
    }
    if let Some(len) = resp.content_length() {
        if len as usize > MAX_HTML_BYTES {
            return Err(format!("{label}响应体过大 ({len} bytes): {final_url}"));
        }
    }
    let ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let mut buf = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("读取{label}响应失败 ({url}): {e}"))?
    {
        if buf.len() + chunk.len() > MAX_HTML_BYTES {
            return Err(format!(
                "{label}响应体超过上限 ({MAX_HTML_BYTES} bytes): {final_url}"
            ));
        }
        buf.extend_from_slice(&chunk);
    }

    let html = decode_html_bytes(&buf, ct.as_deref(), charset_hint);
    Ok(FetchResponse {
        final_url,
        status,
        html,
    })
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
    read_response_capped(resp, url, charset_hint, "").await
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
    read_response_capped(resp, url, charset_hint, "POST ").await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_url_blocks_non_http_and_strips_fragment() {
        assert_eq!(
            resolve_url("https://example.com/book/1/", "javascript:void(0)"),
            ""
        );
        assert_eq!(
            resolve_url("https://example.com/book/1/", "JAVASCRIPT:alert(1)"),
            ""
        );
        assert_eq!(
            resolve_url("https://example.com/book/1/", "mailto:a@b.com"),
            ""
        );
        assert_eq!(resolve_url("https://example.com/book/1/", "#top"), "");
        assert_eq!(
            resolve_url("https://example.com/book/1/", "ch2.html#list"),
            "https://example.com/book/1/ch2.html"
        );
    }

    #[test]
    fn decode_html_bytes_parses_quoted_and_spaced_charset() {
        let (gbk_bytes, _, _) = GB18030.encode("<html><body>你好世界</body></html>");
        assert!(decode_html_bytes(&gbk_bytes, Some("text/html; charset = \"gbk\""), "auto")
            .contains("你好世界"));
    }

    #[test]
    fn validate_public_http_url_blocks_loopback_and_schemes() {
        assert!(validate_public_http_url("https://example.com/book/1").is_ok());
        assert!(validate_public_http_url("http://127.0.0.1:8080/a").is_err());
        assert!(validate_public_http_url("http://169.254.169.254/latest").is_err());
        assert!(validate_public_http_url("javascript:alert(1)").is_err());
    }

    #[test]
    fn validate_public_http_url_blocks_ipv4_mapped_ipv6() {
        assert!(validate_public_http_url("http://[::ffff:127.0.0.1]:8080/").is_err());
        assert!(validate_public_http_url("http://[::ffff:169.254.169.254]/latest").is_err());
        assert!(validate_public_http_url("http://[::ffff:0.0.0.0]/").is_err());
        assert!(validate_public_http_url("http://[::1]:1122/").is_err());
        assert!(validate_public_http_url("http://[fe80::1]/").is_err());
    }

    #[test]
    fn validate_global_http_url_blocks_private_and_ula_ranges() {
        assert!(validate_global_http_url("https://example.com/book/1").is_ok());
        assert!(validate_global_http_url("http://8.8.8.8/").is_ok());
        assert!(validate_global_http_url("http://10.0.0.1/").is_err());
        assert!(validate_global_http_url("http://172.16.0.1/").is_err());
        assert!(validate_global_http_url("http://172.31.255.254/").is_err());
        assert!(validate_global_http_url("http://192.168.1.10/").is_err());
        assert!(validate_global_http_url("http://[::ffff:10.0.0.1]/").is_err());
        assert!(validate_global_http_url("http://[::ffff:172.16.5.4]/").is_err());
        assert!(validate_global_http_url("http://[::ffff:192.168.1.10]/").is_err());
        assert!(validate_global_http_url("http://[fc00::1]/").is_err());
        assert!(validate_global_http_url("http://[fd00::1]/").is_err());
        assert!(validate_global_http_url("http://127.0.0.1:8080/").is_err());
        assert!(validate_global_http_url("http://169.254.169.254/latest").is_err());
    }

    #[test]
    fn is_private_or_loopback_url_detects_lan() {
        assert!(is_private_or_loopback_url("http://192.168.1.100:1122/getBookshelf"));
        assert!(is_private_or_loopback_url("http://10.0.0.5:1122/"));
        assert!(is_private_or_loopback_url("http://172.16.0.12:1122/"));
        assert!(is_private_or_loopback_url("http://127.0.0.1:1122/"));
        assert!(is_private_or_loopback_url("http://localhost:1122/"));
        assert!(is_private_or_loopback_url("http://phone.local:1122/"));
        assert!(is_private_or_loopback_url("http://[fd00::1]:1122/"));
        assert!(is_private_or_loopback_url("http://[::ffff:192.168.1.10]:1122/"));
        assert!(!is_private_or_loopback_url("https://example.com/books"));
        assert!(!is_private_or_loopback_url("https://8.8.8.8/"));
    }
}
