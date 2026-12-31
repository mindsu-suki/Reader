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

/// `Sec-MS-GEC` v2 DRM token constants (matching `rany2/edge-tts` v7.3+).
const SHA256_INITIAL: [u32; 8] = [
    0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A,
    0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19,
];
const SHA256_STATE: [u32; 8] = [
    0xFD9FBEA2, 0x91243CE7, 0xBE499094, 0xCD2E1E0A,
    0x6C006F49, 0x04BD35AB, 0xFEB0A7E4, 0x03EFFBD2,
];
const SHA256_SCHEDULE: [u32; 14] = [
    0xEB24BF9E, 0x1558691F, 0xA0C09EE2, 0x0CFA32BA,
    0xA622EE8C, 0xD1DD9491, 0xC0DD25A0, 0xF9E70AB6,
    0xF0C31573, 0x7058CE4E, 0x7188E606, 0x00E5AB33,
    0xD258B060, 0x72766564,
];
const SHA256_ROUND_CONSTANTS: [u32; 64] = [
    0x428A2F98, 0x71374491, 0xB5C0FBCF, 0xE9B5DBA5,
    0x3956C25B, 0x59F111F1, 0x923F82A4, 0xAB1C5ED5,
    0xD807AA98, 0x12835B01, 0x243185BE, 0x550C7DC3,
    0x72BE5D74, 0x80DEB1FE, 0x9BDC06A7, 0xC19BF174,
    0xE49B69C1, 0xEFBE4786, 0x0FC19DC6, 0x240CA1CC,
    0x2DE92C6F, 0x4A7484AA, 0x5CB0A9DC, 0x76F988DA,
    0x983E5152, 0xA831C66D, 0xB00327C8, 0xBF597FC7,
    0xC6E00BF3, 0xD5A79147, 0x06CA6351, 0x14292967,
    0x27B70A85, 0x2E1B2138, 0x4D2C6DFC, 0x53380D13,
    0x650A7354, 0x766A0ABB, 0x81C2C92E, 0x92722C85,
    0xA2BFE8A1, 0xA81A664B, 0xC24B8B70, 0xC76C51A3,
    0xD192E819, 0xD6990624, 0xF40E3585, 0x106AA070,
    0x19A4C116, 0x1E376C08, 0x2748774C, 0x34B0BCB5,
    0x391C0CB3, 0x4ED8AA4A, 0x5B9CCA4F, 0x682E6FF3,
    0x748F82EE, 0x78A5636F, 0x84C87814, 0x8CC70208,
    0x90BEFFFA, 0xA4506CEB, 0xBEF9A3F7, 0xC67178F2,
];
const SHA256_ADJUSTMENT: u32 = 0xC9DC06A7;
const SHA256_SIGMA0_ADJUSTMENT: u32 = 0x059C0B80;
const SHA256_SIGMA1_ADJUSTMENT: u32 = 0x000B92C0;

const CS64_COEFFICIENTS: [(u32, u32); 14] = [
    (0xE82E91B1, 0xB32700D0),
    (0x44DE24C6, 0x88DFF51D),
    (0x3BEB65BC, 0x29514038),
    (0xC89C5933, 0xB328CBDF),
    (0x8D1EC211, 0xD405B4D5),
    (0x314EF5D5, 0x26E55F3C),
    (0xE92491B1, 0x607801C6),
    (0xF0A5B9D5, 0x82B2C1FB),
    (0x06064CF3, 0xFA51A3DA),
    (0xDA79FA60, 0x207CC464),
    (0xBED20560, 0x3C3C74F3),
    (0x89F9C9F8, 0xD2D14B61),
    (0x35FA38C6, 0xBB04A2C1),
    (0xCB49E3C6, 0xC5626167),
];
const CS64_FACTOR: u32 = 0x82893933;
const CS64_ADJUSTMENT0: u32 = 0xF2F90B1A;
const CS64_ADJUSTMENT1: u32 = 0x0B1A0000;

fn sigma0(v: u32) -> u32 {
    v.rotate_right(7) ^ v.rotate_right(18) ^ (v >> 3)
}

fn sigma1(v: u32) -> u32 {
    v.rotate_right(17) ^ v.rotate_right(19) ^ (v >> 10)
}

fn expand_sha256_schedule(words: &mut [u32; 64], first_word: usize) {
    for i in first_word..64 {
        words[i] = sigma1(words[i - 2])
            .wrapping_add(words[i - 7])
            .wrapping_add(sigma0(words[i - 15]))
            .wrapping_add(words[i - 16]);
    }
}

fn sha256_rounds(state: [u32; 8], words: &[u32; 64], first_round: usize) -> [u32; 8] {
    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = state;
    for i in first_round..64 {
        let k = if first_round == 14 && i == 14 {
            SHA256_ADJUSTMENT
        } else {
            SHA256_ROUND_CONSTANTS[i]
        };
        let big_s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = g ^ (e & (f ^ g));
        let t1 = h
            .wrapping_add(big_s1)
            .wrapping_add(ch)
            .wrapping_add(k)
            .wrapping_add(words[i]);
        let big_s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) | (c & (a | b));
        let t2 = big_s0.wrapping_add(maj);

        h = g;
        g = f;
        f = e;
        e = d.wrapping_add(t1);
        d = c;
        c = b;
        b = a;
        a = t1.wrapping_add(t2);
    }
    [a, b, c, d, e, f, g, h]
}

fn sha256_init(data: &[u8]) -> [u32; 8] {
    let mut words = [0u32; 64];
    words[14] = ((data[0] as u32) << 16) | ((data[1] as u32) << 8) | (data[2] as u32);
    words[15] = u32::from_be_bytes([data[3], data[4], data[5], data[6]]);
    for i in 16..30 {
        let mut value = SHA256_SCHEDULE[i - 16];
        if i - 2 >= 14 {
            let s1 = sigma1(words[i - 2]);
            value = value.wrapping_add(if i == 16 {
                s1 ^ SHA256_SIGMA1_ADJUSTMENT
            } else {
                s1
            });
        }
        if i - 7 >= 14 {
            value = value.wrapping_add(words[i - 7]);
        }
        if i - 15 >= 14 {
            let s0 = sigma0(words[i - 15]);
            value = value.wrapping_add(if i == 29 {
                s0 ^ SHA256_SIGMA0_ADJUSTMENT
            } else {
                s0
            });
        }
        words[i] = value;
    }
    words[30] = sigma1(words[28])
        .wrapping_add(words[23])
        .wrapping_add(sigma0(words[15]))
        .wrapping_add(words[14])
        .wrapping_add(SHA256_ADJUSTMENT)
        .wrapping_sub(SHA256_ROUND_CONSTANTS[14]);
    expand_sha256_schedule(&mut words, 31);
    let working = sha256_rounds(SHA256_STATE, &words, 14);
    let mut out = [0u32; 8];
    for i in 0..8 {
        out[i] = SHA256_INITIAL[i].wrapping_add(working[i]);
    }
    out
}

fn sha256_v2_digest(data: &[u8]) -> [u8; 32] {
    assert!(data.len() >= 7, "Token salt must contain at least seven bytes");
    let length = 57 + data.len();
    let pad_zeros = (55isize - length as isize).rem_euclid(64) as usize;
    let mut padded = Vec::with_capacity(data.len() - 7 + 1 + pad_zeros + 8);
    padded.extend_from_slice(&data[7..]);
    padded.push(0x80);
    padded.resize(padded.len() + pad_zeros, 0);
    padded.extend_from_slice(&((length as u64) * 8).to_be_bytes());

    let mut state = sha256_init(&data[..7]);
    for chunk in padded.chunks_exact(64) {
        let mut words = [0u32; 64];
        for (i, w) in chunk.chunks_exact(4).enumerate() {
            words[i] = u32::from_be_bytes([w[0], w[1], w[2], w[3]]);
        }
        expand_sha256_schedule(&mut words, 16);
        let working = sha256_rounds(state, &words, 0);
        for i in 0..8 {
            state[i] = state[i].wrapping_add(working[i]);
        }
    }
    let mut out = [0u8; 32];
    for (i, w) in state.iter().enumerate() {
        out[i * 4..(i + 1) * 4].copy_from_slice(&w.to_be_bytes());
    }
    out
}

fn words_le4_even(data: &[u8]) -> Vec<u32> {
    let rem = data.len() % 4;
    let padded_len = if rem == 0 { data.len() } else { data.len() + (4 - rem) };
    let mut padded = Vec::with_capacity(padded_len);
    padded.extend_from_slice(data);
    padded.resize(padded_len, 0);
    let mut words: Vec<u32> = padded
        .chunks_exact(4)
        .map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect();
    if words.len() % 2 == 1 {
        words.push(0);
    }
    words
}

fn cs64_digest(data: &[u8], digest: &[u8; 32]) -> (u32, u32) {
    let key_a = u32::from_le_bytes([digest[0], digest[1], digest[2], digest[3]]) | 1;
    let key_b = u32::from_le_bytes([digest[4], digest[5], digest[6], digest[7]]) | 1;
    let factors = [key_a.wrapping_mul(CS64_FACTOR), key_b.wrapping_mul(CS64_FACTOR)];

    let mut terms = Vec::with_capacity(CS64_COEFFICIENTS.len() + data.len() / 4 + 4);
    let mut offsets = Vec::with_capacity(terms.capacity());
    for (i, &(coeff, offset)) in CS64_COEFFICIENTS.iter().enumerate() {
        terms.push(coeff.wrapping_mul(factors[i % 2]));
        offsets.push(offset);
    }

    let mut prefixed = Vec::with_capacity(data.len() + 1);
    prefixed.push(0);
    prefixed.extend_from_slice(data);
    for (i, word) in words_le4_even(&prefixed).into_iter().enumerate() {
        let (key, mult) = if i % 2 == 0 {
            (key_a, 0xEF0569FB)
        } else {
            (key_b, 0xC31713DB)
        };
        let mut term = word.wrapping_mul(key);
        let mut offset = word.rotate_left(16).wrapping_mul(mult);
        if i == 0 {
            term = term.wrapping_add(CS64_ADJUSTMENT0.wrapping_mul(factors[0]));
            offset = offset.wrapping_add(CS64_ADJUSTMENT1);
        }
        terms.push(term);
        offsets.push(offset);
    }

    let mut swap_acc = 0u32;
    let mut swap_last = 0u32;
    let mut state = 0u32;
    let mut acc = 0u32;
    for i in (0..terms.len()).step_by(2) {
        let x = terms[i];
        let y = terms[i + 1];

        let t = offsets[i].wrapping_add(x).rotate_left(16);
        let q = t.wrapping_mul(0x76F50F34);
        swap_acc = swap_acc.wrapping_add(q.rotate_left(16).wrapping_mul(0xC3EFEA97).wrapping_add(q));

        let t = offsets[i + 1].wrapping_add(y).rotate_left(16);
        let q = t.wrapping_mul(0x1881CE3C);
        swap_last = q.rotate_left(16).wrapping_mul(0x35BD1EC9).wrapping_add(q);
        swap_acc = swap_acc.wrapping_add(swap_last);

        state = state.wrapping_mul(key_a).wrapping_add(x);
        state = state.rotate_left(16).wrapping_mul(0xCF98B111);
        state = state.rotate_left(16).wrapping_mul(0x87085B9F);
        state = state.rotate_left(16).wrapping_mul(0x12CEB96D);
        state = state.rotate_left(16).wrapping_mul(0x257E1D83);
        acc = acc.wrapping_add(state);

        let t = state.wrapping_mul(key_b).wrapping_add(y);
        let t = t.rotate_left(16).wrapping_mul(0xA27416F5);
        let t = t.rotate_left(16).wrapping_mul(0xD38396FF);
        state = t.rotate_left(16).wrapping_mul(0x7C932B89).rotate_left(16).wrapping_mul(0xBFA49F69);
        acc = acc.wrapping_add(state);
    }
    (swap_last ^ state, swap_acc ^ acc)
}

/// `Sec-MS-GEC` v2 DRM token: `<16 upper hex CS64>-<64 upper hex modified SHA256>`.
fn sec_ms_gec_for_timestamp(unix_ts: i64) -> String {
    let base = unix_ts.saturating_add(WIN_EPOCH_OFFSET).max(0);
    let rounded = base - base.rem_euclid(300);
    let ticks = (rounded as u64).saturating_mul(10_000_000);
    let input = format!("{ticks}{TRUSTED_CLIENT_TOKEN}");
    let digest = sha256_v2_digest(input.as_bytes());
    let (cs0, cs1) = cs64_digest(input.as_bytes(), &digest);
    let mut cs_bytes = [0u8; 8];
    cs_bytes[..4].copy_from_slice(&cs0.to_le_bytes());
    cs_bytes[4..].copy_from_slice(&cs1.to_le_bytes());
    format!("{}-{}", hex_upper(&cs_bytes), hex_upper(&digest))
}

fn sec_ms_gec() -> String {
    sec_ms_gec_for_timestamp(unix_now())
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
        "{WSS_BASE}?TrustedClientToken={TRUSTED_CLIENT_TOKEN}&Sec-MS-GEC={gec}&Sec-MS-GEC-Version=2-{CHROMIUM_FULL_VERSION}&ConnectionId={cid}",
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
    fn gec_v2_format_and_window() {
        let g = sec_ms_gec();
        assert_eq!(g.len(), 81);
        let (cs64, sha) = g.split_once('-').expect("v2 token must contain '-'");
        assert_eq!(cs64.len(), 16);
        assert_eq!(sha.len(), 64);
        assert!(cs64.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_lowercase()));
        assert!(sha.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_lowercase()));

        // Deterministic within a 5-minute window and changes across boundaries
        let base = 1_700_000_100;
        assert_eq!(sec_ms_gec_for_timestamp(base), sec_ms_gec_for_timestamp(base + 299));
        assert_ne!(sec_ms_gec_for_timestamp(base), sec_ms_gec_for_timestamp(base + 300));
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
