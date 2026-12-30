//! Edge "Read Aloud" TTS client (WebSocket, no API key required).
//!
//! Unofficial Microsoft endpoint — constants below may need bumping when Microsoft
//! rotates the required Chromium version (symptom: HTTP 403 on handshake that is not
//! fixed by the clock-skew correction).

use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use once_cell::sync::Lazy;
use sha2::{Digest, Sha256};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::{HeaderValue, StatusCode};
use tokio_tungstenite::tungstenite::{Error as WsError, Message};
use tokio_tungstenite::{connect_async_tls_with_config, Connector};

const TRUSTED_CLIENT_TOKEN: &str = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const WSS_BASE: &str = "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1";
const CHROMIUM_FULL_VERSION: &str = "143.0.3650.75";
const CHROMIUM_MAJOR_VERSION: &str = "143";
const OUTPUT_FORMAT: &str = "audio-24khz-48kbitrate-mono-mp3";
/// Seconds between Windows FILETIME epoch (1601) and Unix epoch (1970).
const WIN_EPOCH_OFFSET: i64 = 11_644_473_600;
/// Max XML-escaped UTF-8 body bytes per websocket request (Edge rejects SSML frames > ~4 KB).
const MAX_SSML_BODY_BYTES: usize = 3000;
/// Minimum clock difference (seconds) required before treating an HTTP 403 as a clock-skew error.
const MIN_CLOCK_SKEW_DELTA_SECS: i64 = 30;

/// Seconds to add to the local clock to match Microsoft's server clock.
static CLOCK_SKEW_SECS: AtomicI64 = AtomicI64::new(0);
static ID_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, thiserror::Error)]
pub enum EdgeTtsError {
    #[error("handshake rejected (403), clock skew corrected")]
    ClockSkew,
    #[error("websocket error: {0}")]
    Ws(String),
    #[error("timeout waiting for audio")]
    Timeout,
    #[error("no audio received")]
    NoAudio,
    #[error("invalid input: {0}")]
    Input(String),
}

#[derive(Debug, Clone)]
pub struct SynthOptions {
    pub voice: String,
    /// Percent, e.g. -50..=100 (0 = normal)
    pub rate: i32,
    /// Hz offset, e.g. -50..=50 (0 = normal)
    pub pitch: i32,
    /// Percent, e.g. -50..=50 (0 = normal)
    pub volume: i32,
}

static TLS_CONFIG: Lazy<Arc<rustls::ClientConfig>> = Lazy::new(|| {
    // Keep ring provider (instead of aws-lc-rs) so Windows & Android NDK builds never need CMake/NASM.
    #[allow(deprecated)]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let cfg = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .expect("rustls protocol versions")
        .with_root_certificates(roots)
        .with_no_client_auth();
    Arc::new(cfg)
});

fn unix_now() -> i64 {
    chrono::Utc::now()
        .timestamp()
        .saturating_add(CLOCK_SKEW_SECS.load(Ordering::Relaxed))
}

fn hex_upper(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02X}")).collect()
}

/// Random-looking 32-char hex id (no extra crates needed).
fn random_hex32() -> String {
    let n = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    let nanos = chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default();
    let mut h = Sha256::new();
    h.update(nanos.to_le_bytes());
    h.update(n.to_le_bytes());
    h.update(std::process::id().to_le_bytes());
    let digest = h.finalize();
    digest[..16].iter().map(|b| format!("{b:02x}")).collect()
}

/// `Sec-MS-GEC` DRM token: SHA256(windows-filetime-rounded-to-5min + token), upper hex.
fn sec_ms_gec() -> String {
    let base = unix_now().saturating_add(WIN_EPOCH_OFFSET).max(0);
    let rounded = base - base.rem_euclid(300);
    let ticks = (rounded as u64).saturating_mul(10_000_000);
    let digest = Sha256::digest(format!("{ticks}{TRUSTED_CLIENT_TOKEN}").as_bytes());
    hex_upper(&digest)
}

fn js_date() -> String {
    let dt = chrono::DateTime::<chrono::Utc>::from_timestamp(unix_now(), 0)
        .unwrap_or_else(chrono::Utc::now);
    dt.format("%a %b %d %Y %H:%M:%S GMT+0000 (Coordinated Universal Time)")
        .to_string()
}

fn muid_cookie_header() -> String {
    // RFC 6265 cookie names are case-sensitive; Bing/Edge expects uppercase `MUID=`.
    format!("MUID={};", random_hex32().to_uppercase())
}

fn escaped_xml_byte_len(c: char) -> usize {
    match c {
        '&' => 5,        // &amp;
        '<' | '>' => 4,  // &lt; / &gt;
        '"' | '\'' => 6, // &quot; / &apos;
        c if (c as u32) < 0x20 && c != '\t' && c != '\n' && c != '\r' => 1,
        c => c.len_utf8(),
    }
}

fn escape_xml(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 16);
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            // Control chars invalid in XML 1.0 (keep \t \n \r)
            c if (c as u32) < 0x20 && c != '\t' && c != '\n' && c != '\r' => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

fn signed(v: i32, unit: &str) -> String {
    format!("{}{}{}", if v < 0 { "-" } else { "+" }, v.unsigned_abs(), unit)
}

fn build_ssml(text: &str, opts: &SynthOptions) -> String {
    format!(
        "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>\
         <voice name='{voice}'><prosody pitch='{pitch}' rate='{rate}' volume='{volume}'>{text}</prosody></voice></speak>",
        voice = escape_xml(&opts.voice),
        pitch = signed(opts.pitch, "Hz"),
        rate = signed(opts.rate, "%"),
        volume = signed(opts.volume, "%"),
        text = escape_xml(text),
    )
}

/// Split long text at sentence/clause boundaries so every XML-escaped SSML body stays
/// strictly within `MAX_SSML_BODY_BYTES`.
fn split_for_request(text: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut cur = String::new();
    let mut cur_bytes = 0usize;
    for c in text.chars() {
        let cb = escaped_xml_byte_len(c);
        if cur_bytes + cb > MAX_SSML_BODY_BYTES && !cur.is_empty() {
            parts.push(std::mem::take(&mut cur));
            cur_bytes = 0;
        }
        cur.push(c);
        cur_bytes += cb;
        let is_strong_break = matches!(c, '。' | '！' | '？' | '；' | '\n' | '!' | '?' | ';' | '.' | '…');
        let is_soft_break = matches!(c, '，' | ',');
        if (is_strong_break && cur_bytes >= MAX_SSML_BODY_BYTES / 2)
            || (is_soft_break && cur_bytes >= (MAX_SSML_BODY_BYTES * 3) / 4)
        {
            parts.push(std::mem::take(&mut cur));
            cur_bytes = 0;
        }
    }
    if !cur.trim().is_empty() {
        parts.push(cur);
    }
    parts
}

fn has_speakable(text: &str) -> bool {
    text.chars().any(|c| c.is_alphanumeric())
}

/// Synthesize `text` into MP3 bytes. Long text is split and the MP3 frames concatenated.
pub async fn synthesize(text: &str, opts: &SynthOptions) -> Result<Vec<u8>, EdgeTtsError> {
    if opts.voice.trim().is_empty() {
        return Err(EdgeTtsError::Input("voice is empty".into()));
    }
    if !has_speakable(text) {
        return Err(EdgeTtsError::Input("文本没有可朗读的字符".into()));
    }
    let mut audio = Vec::new();
    for part in split_for_request(text) {
        if !has_speakable(&part) {
            continue;
        }
        audio.extend(synthesize_part(&part, opts).await?);
    }
    if audio.is_empty() {
        return Err(EdgeTtsError::NoAudio);
    }
    Ok(audio)
}

async fn synthesize_part(text: &str, opts: &SynthOptions) -> Result<Vec<u8>, EdgeTtsError> {
    // At most one automatic retry when the handshake was rejected due to meaningful clock skew.
    match synthesize_once(text, opts, true).await {
        Err(EdgeTtsError::ClockSkew) => synthesize_once(text, opts, false).await,
        other => other,
    }
}

async fn synthesize_once(
    text: &str,
    opts: &SynthOptions,
    allow_skew_retry: bool,
) -> Result<Vec<u8>, EdgeTtsError> {
    let url = format!(
        "{WSS_BASE}?TrustedClientToken={TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC={gec}&Sec-MS-GEC-Version=1-{CHROMIUM_FULL_VERSION}&ConnectionId={cid}",
        gec = sec_ms_gec(),
        cid = random_hex32(),
    );
    let mut req = url
        .into_client_request()
        .map_err(|e| EdgeTtsError::Ws(e.to_string()))?;
    {
        let h = req.headers_mut();
        let ua = format!(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) \
             Chrome/{CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36 Edg/{CHROMIUM_MAJOR_VERSION}.0.0.0"
        );
        let set = |h: &mut tokio_tungstenite::tungstenite::http::HeaderMap, k: &'static str, v: &str| {
            if let Ok(val) = HeaderValue::from_str(v) {
                h.insert(k, val);
            }
        };
        set(h, "pragma", "no-cache");
        set(h, "cache-control", "no-cache");
        set(h, "origin", "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold");
        set(h, "accept-language", "en-US,en;q=0.9");
        set(h, "user-agent", &ua);
        set(h, "cookie", &muid_cookie_header());
    }

    let connector = Connector::Rustls(TLS_CONFIG.clone());
    let connect = connect_async_tls_with_config(req, None, false, Some(connector));
    let (mut ws, _resp) = match tokio::time::timeout(Duration::from_secs(15), connect).await {
        Err(_) => return Err(EdgeTtsError::Timeout),
        Ok(Ok(v)) => v,
        Ok(Err(WsError::Http(resp))) => {
            if resp.status() == StatusCode::FORBIDDEN && allow_skew_retry {
                // Only classify as clock skew when the server's Date actually shifts our clock significantly;
                // otherwise a version-rotation / IP-block 403 shouldn't trigger redundant skew retries.
                if let Some(server) = resp
                    .headers()
                    .get("date")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|s| chrono::DateTime::parse_from_rfc2822(s).ok())
                {
                    let new_skew = server.timestamp() - chrono::Utc::now().timestamp();
                    let prev_skew = CLOCK_SKEW_SECS.load(Ordering::Relaxed);
                    if (new_skew - prev_skew).abs() >= MIN_CLOCK_SKEW_DELTA_SECS {
                        CLOCK_SKEW_SECS.store(new_skew, Ordering::Relaxed);
                        return Err(EdgeTtsError::ClockSkew);
                    }
                }
            }
            return Err(EdgeTtsError::Ws(format!("handshake failed: HTTP {}", resp.status())));
        }
        Ok(Err(e)) => return Err(EdgeTtsError::Ws(e.to_string())),
    };

    let config = format!(
        "X-Timestamp:{ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n\
         {{\"context\":{{\"synthesis\":{{\"audio\":{{\"metadataoptions\":{{\"sentenceBoundaryEnabled\":\"false\",\"wordBoundaryEnabled\":\"false\"}},\"outputFormat\":\"{OUTPUT_FORMAT}\"}}}}}}}}\r\n",
        ts = js_date(),
    );
    let ssml = format!(
        "X-RequestId:{id}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:{ts}Z\r\nPath:ssml\r\n\r\n{body}",
        id = random_hex32(),
        ts = js_date(),
        body = build_ssml(text, opts),
    );
    ws.send(Message::Text(config.into()))
        .await
        .map_err(|e| EdgeTtsError::Ws(e.to_string()))?;
    ws.send(Message::Text(ssml.into()))
        .await
        .map_err(|e| EdgeTtsError::Ws(e.to_string()))?;

    let mut audio: Vec<u8> = Vec::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(45);
    loop {
        let remain = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remain.is_zero() {
            return Err(EdgeTtsError::Timeout);
        }
        let next = tokio::time::timeout(remain.min(Duration::from_secs(20)), ws.next())
            .await
            .map_err(|_| EdgeTtsError::Timeout)?;
        let msg = match next {
            None => break,
            Some(Err(e)) => return Err(EdgeTtsError::Ws(e.to_string())),
            Some(Ok(m)) => m,
        };
        match msg {
            Message::Text(t) => {
                if t.as_str().contains("Path:turn.end") {
                    break;
                }
            }
            Message::Binary(data) => {
                if data.len() < 2 {
                    continue;
                }
                let header_len = u16::from_be_bytes([data[0], data[1]]) as usize;
                if data.len() < 2 + header_len {
                    continue;
                }
                let header = String::from_utf8_lossy(&data[2..2 + header_len]);
                if header.contains("Path:audio") {
                    audio.extend_from_slice(&data[2 + header_len..]);
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }
    let _ = ws.close(None).await;

    if audio.is_empty() {
        return Err(EdgeTtsError::NoAudio);
    }
    Ok(audio)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gec_is_64_upper_hex() {
        let g = sec_ms_gec();
        assert_eq!(g.len(), 64);
        assert!(g.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_lowercase()));
    }

    #[test]
    fn ssml_escapes_and_signs() {
        let o = SynthOptions { voice: "zh-CN-YunxiNeural".into(), rate: -10, pitch: 0, volume: 5 };
        let s = build_ssml("A & <B>", &o);
        assert!(s.contains("rate='-10%'") && s.contains("pitch='+0Hz'") && s.contains("volume='+5%'"));
        assert!(s.contains("A &amp; &lt;B&gt;"));
        assert_eq!(signed(i32::MIN, "%"), format!("-{}%", (i32::MIN as i64).abs()));
    }

    #[test]
    fn muid_cookie_is_uppercase() {
        let c = muid_cookie_header();
        assert!(c.starts_with("MUID="));
        assert!(c.ends_with(';'));
        let val = &c[5..c.len() - 1];
        assert_eq!(val.len(), 32);
        assert!(val.chars().all(|ch| ch.is_ascii_hexdigit() && !ch.is_ascii_lowercase()));
    }

    #[test]
    fn split_respects_escaped_byte_limit() {
        // Test CJK, XML-escaped quotes, and 4-byte emoji
        let text = "\"你好&世界\"😀。".repeat(400);
        let parts = split_for_request(&text);
        assert!(parts.len() > 2);
        for p in parts {
            assert!(escape_xml(&p).len() <= MAX_SSML_BODY_BYTES);
        }
    }

    #[tokio::test]
    async fn unspeakable_fails_fast_as_input_error() {
        let o = SynthOptions { voice: "zh-CN-YunxiNeural".into(), rate: 0, pitch: 0, volume: 0 };
        let err = synthesize("……  ！？ ", &o).await.unwrap_err();
        assert!(matches!(err, EdgeTtsError::Input(_)));
    }

    // Run manually: cargo test --lib tts::edge::tests::live -- --ignored --nocapture
    #[tokio::test]
    #[ignore]
    async fn live() {
        let o = SynthOptions { voice: "zh-CN-YunxiNeural".into(), rate: 0, pitch: 0, volume: 0 };
        let a = synthesize("这是一个测试。听书功能正常工作。", &o).await.expect("synth");
        assert!(a.len() > 2000);
        std::fs::write(std::env::temp_dir().join("edge_tts_test.mp3"), a).unwrap();
    }
}
