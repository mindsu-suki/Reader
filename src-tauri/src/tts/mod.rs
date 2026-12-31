//! Text-to-speech (Edge online voices) for background novel listening.

pub mod cache;
pub mod edge;
pub mod roles;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use once_cell::sync::Lazy;
use serde::Serialize;
use tauri::ipc::Response;
use tauri::{AppHandle, Manager};
use tokio::sync::{watch, Mutex, Semaphore};

use edge::{EdgeTtsError, SynthOptions};

/// Separate concurrency pools so slow prefetches never starve the active foreground segment.
static FG_PERMITS: Lazy<Semaphore> = Lazy::new(|| Semaphore::new(2));
static BG_PERMITS: Lazy<Semaphore> = Lazy::new(|| Semaphore::new(1));
/// Deduplicate concurrent synthesis requests for the same cache key (watch avoids lost wakeups).
static INFLIGHT: Lazy<Mutex<HashMap<String, Arc<watch::Sender<bool>>>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));
/// Run cache pruning every N writes instead of stat()'ing the whole directory on every segment.
static CACHE_WRITES: AtomicU64 = AtomicU64::new(0);

const MAX_ATTEMPTS: u32 = 3;
const PRUNE_EVERY_WRITES: u64 = 16;

#[derive(Serialize, Clone)]
pub struct VoiceInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub gender: &'static str,
    pub locale: &'static str,
}

const VOICES: &[VoiceInfo] = &[
    VoiceInfo { id: "zh-CN-YunxiNeural", name: "云希（男·年轻）", gender: "Male", locale: "zh-CN" },
    VoiceInfo { id: "zh-CN-YunjianNeural", name: "云健（男·说书）", gender: "Male", locale: "zh-CN" },
    VoiceInfo { id: "zh-CN-YunyangNeural", name: "云扬（男·新闻）", gender: "Male", locale: "zh-CN" },
    VoiceInfo { id: "zh-CN-YunxiaNeural", name: "云夏（男·少年）", gender: "Male", locale: "zh-CN" },
    VoiceInfo { id: "zh-CN-XiaoxiaoNeural", name: "晓晓（女·温柔）", gender: "Female", locale: "zh-CN" },
    VoiceInfo { id: "zh-CN-XiaoyiNeural", name: "晓伊（女·活泼）", gender: "Female", locale: "zh-CN" },
    VoiceInfo { id: "zh-CN-liaoning-XiaobeiNeural", name: "晓北（女·东北话）", gender: "Female", locale: "zh-CN-liaoning" },
    VoiceInfo { id: "zh-CN-shaanxi-XiaoniNeural", name: "晓妮（女·陕西话）", gender: "Female", locale: "zh-CN-shaanxi" },
    VoiceInfo { id: "zh-TW-HsiaoChenNeural", name: "曉臻（女·台湾）", gender: "Female", locale: "zh-TW" },
    VoiceInfo { id: "zh-TW-YunJheNeural", name: "雲哲（男·台湾）", gender: "Male", locale: "zh-TW" },
    VoiceInfo { id: "zh-HK-HiuGaaiNeural", name: "曉佳（女·粤语）", gender: "Female", locale: "zh-HK" },
    VoiceInfo { id: "zh-HK-WanLungNeural", name: "雲龍（男·粤语）", gender: "Male", locale: "zh-HK" },
];

fn cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .or_else(|_| app.path().app_local_data_dir())
        .map(|p| p.join("tts"))
        .map_err(|e| format!("无法获取缓存目录: {e}"))
}

fn clamp_opts(voice: String, rate: i32, pitch: i32, volume: i32) -> SynthOptions {
    SynthOptions {
        voice,
        rate: rate.clamp(-90, 200),
        pitch: pitch.clamp(-100, 100),
        volume: volume.clamp(-90, 100),
    }
}

async fn cache_get_async(dir: PathBuf, key: String) -> Option<Vec<u8>> {
    tokio::task::spawn_blocking(move || cache::get(&dir, &key))
        .await
        .ok()
        .flatten()
}

async fn cache_contains_async(dir: PathBuf, key: String) -> bool {
    tokio::task::spawn_blocking(move || cache::contains(&dir, &key))
        .await
        .unwrap_or(false)
}

async fn cache_put_async(dir: PathBuf, key: String, bytes: Vec<u8>) {
    let should_prune = CACHE_WRITES.fetch_add(1, Ordering::Relaxed) % PRUNE_EVERY_WRITES == 0;
    let _ = tokio::task::spawn_blocking(move || {
        if cache::put(&dir, &key, &bytes).is_ok() && should_prune {
            cache::prune(&dir, cache::MAX_CACHE_BYTES);
        }
    })
    .await;
}

/// Ensures the in-flight key entry is always removed and waiters wake up even on error/cancel.
struct InflightGuard {
    key: String,
    tx: Arc<watch::Sender<bool>>,
}

impl Drop for InflightGuard {
    fn drop(&mut self) {
        let _ = self.tx.send(true);
        let key = self.key.clone();
        if let Ok(mut map) = INFLIGHT.try_lock() {
            map.remove(&key);
        } else {
            tokio::spawn(async move {
                INFLIGHT.lock().await.remove(&key);
            });
        }
    }
}

/// Fetch audio bytes: cache hit, wait for an identical in-flight synthesis, or synthesize with retry.
async fn fetch_audio(
    dir: &PathBuf,
    text: &str,
    opts: &SynthOptions,
    foreground: bool,
) -> Result<Vec<u8>, String> {
    let key = cache::cache_key(text, opts);
    let mut waited_once = false;

    loop {
        if let Some(hit) = cache_get_async(dir.clone(), key.clone()).await {
            return Ok(hit);
        }

        // Deduplicate concurrent requests for the same key (wait at most once if already in-flight).
        let (waiter, guard) = {
            let mut map = INFLIGHT.lock().await;
            if let Some(existing) = map.get(&key) {
                if !waited_once {
                    (Some(existing.subscribe()), None)
                } else {
                    (None, None)
                }
            } else {
                let (tx, _rx) = watch::channel(false);
                let tx = Arc::new(tx);
                map.insert(key.clone(), tx.clone());
                (
                    None,
                    Some(InflightGuard {
                        key: key.clone(),
                        tx,
                    }),
                )
            }
        };

        if let Some(mut rx) = waiter {
            waited_once = true;
            if !*rx.borrow() {
                let _ = rx.changed().await;
            }
            continue;
        }
        let _guard = guard;

        let pool = if foreground { &*FG_PERMITS } else { &*BG_PERMITS };
        let _permit = pool
            .acquire()
            .await
            .map_err(|_| "TTS 调度器已关闭".to_string())?;

        if let Some(hit) = cache_get_async(dir.clone(), key.clone()).await {
            return Ok(hit);
        }

        let mut last_err: Option<EdgeTtsError> = None;
        for attempt in 0..MAX_ATTEMPTS {
            if attempt > 0 {
                tokio::time::sleep(Duration::from_millis(600 * (1 << (attempt - 1)))).await;
            }
            match edge::synthesize(text, opts).await {
                Ok(bytes) => {
                    cache_put_async(dir.clone(), key.clone(), bytes.clone()).await;
                    return Ok(bytes);
                }
                // Input errors will never succeed on retry.
                Err(e @ EdgeTtsError::Input(_)) => return Err(e.to_string()),
                Err(e) => last_err = Some(e),
            }
        }
        return Err(format!(
            "Edge TTS 合成失败: {}",
            last_err
                .map(|e| e.to_string())
                .unwrap_or_else(|| "未知错误".into())
        ));
    }
}

/// Synthesize `text` and return raw MP3 bytes (binary IPC, no JSON overhead).
#[tauri::command]
pub async fn tts_synthesize(
    app: AppHandle,
    text: String,
    voice: String,
    rate: i32,
    pitch: i32,
    volume: i32,
) -> Result<Response, String> {
    let dir = cache_dir(&app)?;
    let opts = clamp_opts(voice, rate, pitch, volume);
    let bytes = fetch_audio(&dir, &text, &opts, true).await?;
    Ok(Response::new(bytes))
}

/// Warm the cache for upcoming segments without transferring audio to the WebView.
#[tauri::command]
pub async fn tts_prefetch(
    app: AppHandle,
    text: String,
    voice: String,
    rate: i32,
    pitch: i32,
    volume: i32,
) -> Result<bool, String> {
    let dir = cache_dir(&app)?;
    let opts = clamp_opts(voice, rate, pitch, volume);
    let key = cache::cache_key(&text, &opts);
    if cache_contains_async(dir.clone(), key).await {
        return Ok(true);
    }
    fetch_audio(&dir, &text, &opts, false).await.map(|_| true)
}

#[tauri::command]
pub fn tts_list_voices() -> Vec<VoiceInfo> {
    VOICES.to_vec()
}

#[tauri::command]
pub async fn tts_cache_size(app: AppHandle) -> Result<u64, String> {
    let dir = cache_dir(&app)?;
    tokio::task::spawn_blocking(move || cache::size(&dir))
        .await
        .map_err(|e| format!("读取缓存大小失败: {e}"))
}

#[tauri::command]
pub async fn tts_clear_cache(app: AppHandle) -> Result<u64, String> {
    let dir = cache_dir(&app)?;
    tokio::task::spawn_blocking(move || cache::clear(&dir))
        .await
        .map_err(|e| format!("清理缓存失败: {e}"))
}
