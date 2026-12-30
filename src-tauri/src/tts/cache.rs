//! On-disk MP3 cache for synthesized TTS segments (key = sha256 of voice/params/text).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::SystemTime;

use sha2::{Digest, Sha256};

use super::edge::SynthOptions;

pub const MAX_CACHE_BYTES: u64 = 200 * 1024 * 1024;
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

pub fn cache_key(text: &str, opts: &SynthOptions) -> String {
    let mut h = Sha256::new();
    h.update(opts.voice.as_bytes());
    h.update(b"|");
    h.update(opts.rate.to_le_bytes());
    h.update(opts.pitch.to_le_bytes());
    h.update(opts.volume.to_le_bytes());
    h.update(b"|");
    h.update(text.as_bytes());
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

fn file_path(dir: &Path, key: &str) -> PathBuf {
    dir.join(format!("{key}.mp3"))
}

pub fn get(dir: &Path, key: &str) -> Option<Vec<u8>> {
    let p = file_path(dir, key);
    let data = fs::read(&p).ok()?;
    if data.is_empty() {
        let _ = fs::remove_file(&p);
        return None;
    }
    // Touch mtime so prune() evicts least-recently-used segments instead of strict FIFO.
    let _ = fs::OpenOptions::new()
        .write(true)
        .open(&p)
        .and_then(|f| f.set_modified(SystemTime::now()));
    Some(data)
}

pub fn contains(dir: &Path, key: &str) -> bool {
    fs::metadata(file_path(dir, key))
        .map(|m| m.len() > 0)
        .unwrap_or(false)
}

pub fn put(dir: &Path, key: &str, data: &[u8]) -> std::io::Result<()> {
    if data.is_empty() {
        return Ok(());
    }
    fs::create_dir_all(dir)?;
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = dir.join(format!("{key}.{}.{seq}.tmp", std::process::id()));
    let dest = file_path(dir, key);
    if let Err(e) = fs::write(&tmp, data) {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    if let Err(e) = fs::rename(&tmp, &dest) {
        let _ = fs::remove_file(&tmp);
        // On Windows a concurrent writer/reader can cause rename collision when dest already exists.
        if contains(dir, key) {
            return Ok(());
        }
        return Err(e);
    }
    Ok(())
}

pub fn size(dir: &Path) -> u64 {
    entries(dir).iter().map(|(_, len, _)| *len).sum()
}

pub fn clear(dir: &Path) -> u64 {
    let mut freed = 0;
    for (p, len, _) in entries(dir) {
        if fs::remove_file(&p).is_ok() {
            freed += len;
        }
    }
    freed
}

/// Delete oldest (least-recently-used) `.mp3` files until total size <= `limit`.
pub fn prune(dir: &Path, limit: u64) {
    let mut list = entries(dir);
    let mut total: u64 = list.iter().map(|(_, l, _)| *l).sum();
    if total <= limit {
        return;
    }
    list.sort_by_key(|(_, _, t)| *t);
    for (p, len, _) in list {
        if total <= limit {
            break;
        }
        if fs::remove_file(&p).is_ok() {
            total = total.saturating_sub(len);
        }
    }
}

/// Only enumerate finalized `.mp3` cache files so in-flight `.tmp` writes are never disturbed.
fn entries(dir: &Path) -> Vec<(PathBuf, u64, SystemTime)> {
    let Ok(rd) = fs::read_dir(dir) else {
        return Vec::new();
    };
    rd.filter_map(|e| e.ok())
        .filter_map(|e| {
            let p = e.path();
            if p.extension().and_then(|s| s.to_str()) != Some("mp3") {
                return None;
            }
            let m = e.metadata().ok()?;
            if !m.is_file() {
                return None;
            }
            Some((p, m.len(), m.modified().unwrap_or(SystemTime::UNIX_EPOCH)))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_cache_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "reader_tts_cache_test_{}_{}_{}",
            tag,
            std::process::id(),
            TMP_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn put_get_and_ignore_tmp_files() {
        let dir = temp_cache_dir("basic");
        let tmp_file = dir.join("inflight.tmp");
        fs::write(&tmp_file, b"partial").unwrap();

        put(&dir, "abc", b"mp3-bytes").unwrap();
        assert_eq!(get(&dir, "abc").as_deref(), Some(b"mp3-bytes".as_slice()));
        // size() and prune() must ignore .tmp files
        assert_eq!(size(&dir), 9);
        prune(&dir, 0);
        assert!(tmp_file.exists());
        assert!(!contains(&dir, "abc"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn concurrent_writes_same_key_never_corrupt() {
        let dir = temp_cache_dir("concurrent");
        let payload = vec![0xABu8; 4096];
        let handles: Vec<_> = (0..6)
            .map(|_| {
                let d = dir.clone();
                let p = payload.clone();
                std::thread::spawn(move || put(&d, "same_key", &p))
            })
            .collect();
        for h in handles {
            h.join().unwrap().unwrap();
        }
        assert_eq!(get(&dir, "same_key"), Some(payload));
        // No orphaned .tmp files left behind
        let leftover_tmp = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .any(|e| e.path().extension().and_then(|s| s.to_str()) == Some("tmp"));
        assert!(!leftover_tmp);

        let _ = fs::remove_dir_all(&dir);
    }
}
