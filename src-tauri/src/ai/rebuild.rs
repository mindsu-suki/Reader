//! 全书 AI 记忆完整重建（V2）：预估、自动补抓缺章、暂停/继续/取消、磁盘断点续建与回滚。

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};

use crate::ai::knowledge;
use crate::ai::memory::{extract_and_store_chapters_v2, MemoryClearGuard};
use crate::ai::rag::load_local_chapter;
use crate::models::*;
use crate::storage::{stable_id, validate_book_id, Storage};

const BACKUP_DIR_NAME: &str = "rebuild_backup";
const CHECKPOINT_FILE_NAME: &str = "rebuild_checkpoint.json";
const MAX_BACKUP_FILE_BYTES: u64 = 64 * 1024 * 1024;

pub struct RebuildControl {
    pub run_id: String,
    pub paused: AtomicBool,
    pub cancelled: AtomicBool,
    pub running: AtomicBool,
    pub status: Mutex<RebuildStatus>,
}

static REBUILDS: Lazy<Mutex<HashMap<String, Arc<RebuildControl>>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RebuildCheckpoint {
    pub book_id: String,
    pub run_id: String,
    pub current_chapter: usize,
    pub target_count: usize,
    pub next_index: usize,
    pub completed_indices: Vec<usize>,
    pub failed_indices: Vec<usize>,
    pub fetched_count: usize,
    pub cached_count: usize,
    pub updated_at: String,
}

pub fn is_online_kind(kind: BookKind) -> bool {
    matches!(kind, BookKind::Online | BookKind::SmartUrl | BookKind::Legado)
}

/// 估算完整重建的批次数与调用区间（纯函数，便于单测）。
/// 每批按约 2.2 章完整正文预算保守估计，另加单章分段合并与失败重试的余量。
pub fn estimate_batches_for_chapters(
    total_chars: usize,
    target_count: usize,
    max_context_chars: usize,
) -> (usize, usize, usize) {
    let text_budget = ((max_context_chars.clamp(2000, 50000) * 60) / 100).max(2500);
    let by_char = (total_chars / text_budget.max(1)) + usize::from(total_chars % text_budget.max(1) > 0);
    let by_count = (target_count + 2) / 3;
    let estimated_batches = by_char.max(by_count).max(usize::from(target_count > 0));
    let min_calls = estimated_batches.max(usize::from(target_count > 0));
    // 超长单章分段合并与重试上限：最多约每 3 章多 1 次合并请求 + 批次主请求
    let extra_merge = (target_count + 2) / 3;
    let max_calls = (estimated_batches + extra_merge).max(target_count).max(min_calls);
    (estimated_batches, min_calls, max_calls)
}

pub fn merge_preserving_locked_and_manual(
    backup: &KnowledgeBase,
    rebuilt: &KnowledgeBase,
) -> KnowledgeBase {
    let mut out = rebuilt.clone();
    for old_char in &backup.characters {
        if !(old_char.tier_locked || old_char.manual_override || old_char.archived) {
            continue;
        }
        if let Some(slot) = out.characters.iter_mut().find(|c| c.id == old_char.id) {
            if old_char.tier_locked {
                slot.tier = old_char.tier.clone();
                slot.tier_locked = true;
            }
            if old_char.manual_override {
                slot.manual_override = true;
                if !old_char.name.trim().is_empty() {
                    slot.name = old_char.name.clone();
                }
                if !old_char.role.trim().is_empty() {
                    slot.role = old_char.role.clone();
                }
                if !old_char.status.trim().is_empty() {
                    slot.status = old_char.status.clone();
                }
                if !old_char.aliases.is_empty() {
                    slot.aliases = old_char.aliases.clone();
                }
            }
            if old_char.archived && old_char.archived_reason.contains("手动") {
                slot.archived = true;
                slot.archived_reason = old_char.archived_reason.clone();
            }
            slot.voice_id = old_char.voice_id.clone().or(slot.voice_id.clone());
        } else {
            out.characters.push(old_char.clone());
        }
    }
    out
}

fn checkpoint_path(storage: &Storage, book_id: &str) -> Result<PathBuf, String> {
    Ok(storage.book_ai_dir(book_id)?.join(CHECKPOINT_FILE_NAME))
}

fn backup_dir(storage: &Storage, book_id: &str) -> Result<PathBuf, String> {
    Ok(storage.book_ai_dir(book_id)?.join(BACKUP_DIR_NAME))
}

fn load_checkpoint(storage: &Storage, book_id: &str) -> Option<RebuildCheckpoint> {
    let path = checkpoint_path(storage, book_id).ok()?;
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

fn save_checkpoint(storage: &Storage, cp: &RebuildCheckpoint) -> Result<(), String> {
    let path = checkpoint_path(storage, &cp.book_id)?;
    storage.write_json_atomic_public(&path, cp)
}

fn clear_checkpoint(storage: &Storage, book_id: &str) {
    if let Ok(path) = checkpoint_path(storage, book_id) {
        let _ = fs::remove_file(path);
    }
}

fn copy_file_if_reasonable(src: &std::path::Path, dst: &std::path::Path) {
    if let Ok(meta) = fs::metadata(src) {
        if meta.is_file() && meta.len() <= MAX_BACKUP_FILE_BYTES {
            if let Some(parent) = dst.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let _ = fs::copy(src, dst);
        }
    }
}

fn has_existing_backup(storage: &Storage, book_id: &str) -> bool {
    backup_dir(storage, book_id)
        .map(|d| d.join("memory.json").exists() || d.join("knowledge_v2.json").exists())
        .unwrap_or(false)
}

fn backup_book_memory(storage: &Storage, book_id: &str, preserve_existing: bool) -> Result<(), String> {
    let dst_dir = backup_dir(storage, book_id)?;
    if preserve_existing && has_existing_backup(storage, book_id) {
        return Ok(());
    }
    fs::create_dir_all(&dst_dir).map_err(|e| format!("创建重建备份目录失败: {e}"))?;
    let ai_dir = storage.book_ai_dir(book_id)?;
    for name in ["memory.json", "knowledge_v2.json"] {
        copy_file_if_reasonable(&ai_dir.join(name), &dst_dir.join(name));
    }
    if let Ok(tts_dir) = storage.book_tts_roles_dir(book_id) {
        for name in ["voices.json", "character-index.json"] {
            copy_file_if_reasonable(&tts_dir.join(name), &dst_dir.join(name));
        }
    }
    Ok(())
}

fn restore_book_memory(storage: &Storage, book_id: &str) -> Result<(), String> {
    let src_dir = backup_dir(storage, book_id)?;
    if !src_dir.exists() {
        return Err("没有找到可回滚的重建前备份".to_string());
    }
    let ai_dir = storage.book_ai_dir(book_id)?;
    fs::create_dir_all(&ai_dir).map_err(|e| format!("创建 AI 目录失败: {e}"))?;
    for name in ["memory.json", "knowledge_v2.json"] {
        let src = src_dir.join(name);
        let dst = ai_dir.join(name);
        if src.exists() {
            fs::copy(&src, &dst).map_err(|e| format!("恢复 {name} 失败: {e}"))?;
        } else if dst.exists() && name == "knowledge_v2.json" {
            let _ = fs::remove_file(&dst);
        }
    }
    if let Ok(tts_dir) = storage.book_tts_roles_dir(book_id) {
        fs::create_dir_all(&tts_dir).map_err(|e| format!("创建配音目录失败: {e}"))?;
        for name in ["voices.json", "character-index.json"] {
            let src = src_dir.join(name);
            if src.exists() {
                let _ = fs::copy(&src, tts_dir.join(name));
            }
        }
    }
    Ok(())
}

fn idle_status(book_id: &str) -> RebuildStatus {
    RebuildStatus {
        book_id: book_id.to_string(),
        state: "idle".to_string(),
        updated_at: chrono::Local::now().to_rfc3339(),
        ..RebuildStatus::default()
    }
}

fn status_from_checkpoint(cp: &RebuildCheckpoint, state: &str, message: &str) -> RebuildStatus {
    RebuildStatus {
        book_id: cp.book_id.clone(),
        run_id: cp.run_id.clone(),
        state: state.to_string(),
        total_chapters: cp.target_count,
        completed_chapters: cp.completed_indices.len().min(cp.target_count),
        current_chapter: if cp.next_index < cp.target_count {
            Some(cp.next_index)
        } else {
            None
        },
        cached_chapters: cp.cached_count,
        fetched_chapters: cp.fetched_count,
        failed_chapters: cp.failed_indices.clone(),
        message: message.to_string(),
        started_at: cp.updated_at.clone(),
        updated_at: chrono::Local::now().to_rfc3339(),
        can_rollback: state == "completed",
        usage: AiUsageStats::default(),
    }
}

pub fn get_rebuild_status(storage: &Storage, book_id: &str) -> RebuildStatus {
    if validate_book_id(book_id).is_err() {
        return idle_status(book_id);
    }
    if let Ok(map) = REBUILDS.lock() {
        if let Some(ctrl) = map.get(book_id) {
            if let Ok(st) = ctrl.status.lock() {
                return st.clone();
            }
        }
    }
    if let Some(cp) = load_checkpoint(storage, book_id) {
        if cp.next_index < cp.target_count {
            return status_from_checkpoint(&cp, "paused", "检测到上次未完成的重建进度，可点击继续重建");
        }
    }
    idle_status(book_id)
}

pub fn estimate_rebuild(
    storage: &Storage,
    settings: &AppSettings,
    book_id: &str,
    current_chapter: usize,
    book_kind: BookKind,
    chapter_metas_len: usize,
) -> Result<RebuildEstimate, String> {
    validate_book_id(book_id)?;
    let is_demo = book_id == "demo-guide" || book_kind == BookKind::Demo;
    let total_available = if chapter_metas_len > 0 {
        chapter_metas_len
    } else if is_demo {
        3
    } else {
        current_chapter.saturating_add(1)
    };
    let cap = current_chapter.min(total_available.saturating_sub(1));
    let target_count = cap.saturating_add(1);
    let mut cached_chapters = 0usize;
    let mut already_memorized = 0usize;
    let mut missing_indices = Vec::new();
    let mut total_chars = 0usize;

    let memory = storage.load_book_ai_memory(book_id);
    let kb = knowledge::load_knowledge(storage, book_id);

    for idx in 0..target_count {
        if memory.chapters.contains_key(&idx) {
            already_memorized += 1;
        }
        if is_demo || storage.has_cached_chapter(book_id, idx) {
            cached_chapters += 1;
            if let Some(ch) = load_local_chapter(storage, book_id, is_demo, idx) {
                total_chars += ch.paragraphs.iter().map(|p| p.chars().count()).sum::<usize>();
            } else if let Some(entry) = kb.chapters.get(&idx) {
                total_chars += entry.summary.chars().count().max(1500);
            }
        } else {
            missing_indices.push(idx);
            total_chars += 2200;
        }
    }

    let uncached_chapters = target_count.saturating_sub(cached_chapters);
    let max_ctx = settings.ai_max_context_chars as usize;
    let (estimated_batches, estimated_calls_min, estimated_calls_max) =
        estimate_batches_for_chapters(total_chars, target_count, max_ctx);
    let estimated_prompt_tokens = ((total_chars as u64) * 2 / 3)
        + (estimated_batches as u64) * 650;
    let daily_limit = settings.ai_daily_call_limit as u64;
    let today_remaining_calls = if daily_limit == 0 {
        100_000
    } else {
        daily_limit.saturating_sub(storage.load_ai_usage().today_calls as u64)
    };

    Ok(RebuildEstimate {
        book_id: book_id.to_string(),
        current_chapter: cap,
        target_count,
        cached_chapters,
        uncached_chapters,
        already_memorized,
        missing_indices,
        estimated_batches,
        estimated_calls_min,
        estimated_calls_max,
        estimated_prompt_tokens,
        today_remaining_calls,
        online_book: is_online_kind(book_kind),
    })
}

pub fn prepare_new_rebuild(
    storage: &Storage,
    book_id: &str,
    current_chapter: usize,
    resume_existing: bool,
) -> Result<(Arc<RebuildControl>, bool), String> {
    validate_book_id(book_id)?;
    {
        let map = REBUILDS.lock().map_err(|e| e.to_string())?;
        if let Some(existing) = map.get(book_id) {
            if existing.running.load(Ordering::SeqCst) {
                return Ok((existing.clone(), false));
            }
        }
    }

    // 若是续建（或目标范围一致的断点继续），保留最初那次重建前的干净备份，绝不覆盖。
    let existing_cp = load_checkpoint(storage, book_id);
    let target_count = current_chapter.saturating_add(1);
    let same_target_existing = existing_cp
        .as_ref()
        .map(|cp| cp.target_count == target_count && cp.next_index > 0)
        .unwrap_or(false);
    let keep_original_backup = resume_existing || same_target_existing;
    backup_book_memory(storage, book_id, keep_original_backup)?;

    let cp = match existing_cp {
        Some(cp) if (resume_existing || cp.target_count == target_count) && cp.next_index > 0 => cp,
        _ => RebuildCheckpoint {
            book_id: book_id.to_string(),
            run_id: format!(
                "rebuild-{}",
                stable_id(&format!("{}:{}:{}", book_id, target_count, chrono::Local::now().to_rfc3339()))
            ),
            current_chapter,
            target_count,
            next_index: 0,
            completed_indices: Vec::new(),
            failed_indices: Vec::new(),
            fetched_count: 0,
            cached_count: 0,
            updated_at: chrono::Local::now().to_rfc3339(),
        },
    };
    save_checkpoint(storage, &cp)?;

    let now = chrono::Local::now().to_rfc3339();
    let status = RebuildStatus {
        book_id: book_id.to_string(),
        run_id: cp.run_id.clone(),
        state: "running".to_string(),
        total_chapters: cp.target_count,
        completed_chapters: cp.completed_indices.len(),
        current_chapter: Some(cp.next_index.min(cp.target_count.saturating_sub(1))),
        cached_chapters: cp.cached_count,
        fetched_chapters: cp.fetched_count,
        failed_chapters: cp.failed_indices.clone(),
        message: "准备开始完整重建…".to_string(),
        usage: storage.load_ai_usage(),
        started_at: now.clone(),
        updated_at: now,
        can_rollback: true,
    };

    let ctrl = Arc::new(RebuildControl {
        run_id: cp.run_id.clone(),
        paused: AtomicBool::new(false),
        cancelled: AtomicBool::new(false),
        running: AtomicBool::new(true),
        status: Mutex::new(status),
    });
    let mut map = REBUILDS.lock().map_err(|e| e.to_string())?;
    map.insert(book_id.to_string(), ctrl.clone());
    Ok((ctrl, true))
}

pub fn control_rebuild(
    storage: &Storage,
    book_id: &str,
    action: &str,
) -> Result<RebuildStatus, String> {
    validate_book_id(book_id)?;
    match action {
        "pause" => {
            let ctrl = {
                let map = REBUILDS.lock().map_err(|e| e.to_string())?;
                map.get(book_id).cloned()
            };
            if let Some(ctrl) = ctrl {
                if ctrl.running.load(Ordering::SeqCst) {
                    ctrl.paused.store(true, Ordering::SeqCst);
                    let mut st = ctrl.status.lock().map_err(|e| e.to_string())?;
                    st.state = "paused".to_string();
                    st.message = "已暂停（进度已保存，可随时继续）".to_string();
                    st.updated_at = chrono::Local::now().to_rfc3339();
                    return Ok(st.clone());
                }
            }
            Ok(get_rebuild_status(storage, book_id))
        }
        "resume" => {
            let ctrl = {
                let map = REBUILDS.lock().map_err(|e| e.to_string())?;
                map.get(book_id).cloned()
            };
            if let Some(ctrl) = ctrl {
                if ctrl.running.load(Ordering::SeqCst) {
                    ctrl.paused.store(false, Ordering::SeqCst);
                    let mut st = ctrl.status.lock().map_err(|e| e.to_string())?;
                    st.state = "running".to_string();
                    st.message = "继续重建中…".to_string();
                    st.updated_at = chrono::Local::now().to_rfc3339();
                    return Ok(st.clone());
                }
            }
            // 跨进程恢复：把 checkpoint 标回 running 由上层启动后台任务
            let mut cp = load_checkpoint(storage, book_id)
                .ok_or_else(|| "没有可继续的重建任务，请重新开始".to_string())?;
            if cp.target_count == 0 {
                return Err("没有可继续的重建任务，请重新开始".to_string());
            }
            cp.updated_at = chrono::Local::now().to_rfc3339();
            save_checkpoint(storage, &cp)?;
            let status = status_from_checkpoint(&cp, "running", "断点续建启动中…");
            Ok(status)
        }
        "cancel" => {
            let ctrl = {
                let map = REBUILDS.lock().map_err(|e| e.to_string())?;
                map.get(book_id).cloned()
            };
            if let Some(ctrl) = ctrl {
                ctrl.cancelled.store(true, Ordering::SeqCst);
                ctrl.paused.store(false, Ordering::SeqCst);
            }
            let mut st = get_rebuild_status(storage, book_id);
            if st.state == "running" || st.state == "paused" {
                st.state = "cancelled".to_string();
                st.message = "已取消重建，已完成章节的进度已保留".to_string();
                st.updated_at = chrono::Local::now().to_rfc3339();
            }
            Ok(st)
        }
        "rollback" => {
            let ctrl = {
                let map = REBUILDS.lock().map_err(|e| e.to_string())?;
                map.get(book_id).cloned()
            };
            if let Some(ctrl) = ctrl {
                if ctrl.running.load(Ordering::SeqCst) {
                    return Err("重建正在进行中，请先取消或等待完成后再回滚".to_string());
                }
            }
            restore_book_memory(storage, book_id)?;
            if let Ok(bdir) = backup_dir(storage, book_id) {
                let _ = fs::remove_dir_all(bdir);
            }
            clear_checkpoint(storage, book_id);
            let mut map = REBUILDS.lock().map_err(|e| e.to_string())?;
            let mut st = idle_status(book_id);
            st.message = "已回滚到重建前的档案".to_string();
            if let Some(ctrl) = map.get(book_id) {
                if let Ok(mut cur) = ctrl.status.lock() {
                    *cur = st.clone();
                }
            }
            map.remove(book_id);
            Ok(st)
        }
        _ => Err(format!("不支持的重建控制操作: {action}")),
    }
}

/// 判断给定章节在重建前是否已被非本章来源的人工锁定修改保护。
/// 备份保留在磁盘，rebuild 开始时备份 memory 与 voices；每批完成后写 checkpoint。
pub async fn run_rebuild_task<F>(
    storage: Storage,
    settings: AppSettings,
    book_id: String,
    is_demo: bool,
    online_book: bool,
    ctrl: Arc<RebuildControl>,
    global_clear_seq: Arc<AtomicU64>,
    book_clear_seq: Arc<AtomicU64>,
    fetch_one: F,
    on_batch_done: Option<Arc<dyn Fn() + Send + Sync>>,
) where
    F: Fn(usize) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<bool, String>> + Send>>
        + Send
        + Sync
        + 'static,
{
    let started_ms = std::time::Instant::now();
    let target_count = {
        let st = ctrl.status.lock().unwrap_or_else(|e| e.into_inner());
        st.total_chapters
    };

    let mut cp = load_checkpoint(&storage, &book_id).unwrap_or_else(|| RebuildCheckpoint {
        book_id: book_id.clone(),
        run_id: ctrl.run_id.clone(),
        current_chapter: target_count.saturating_sub(1),
        target_count,
        next_index: 0,
        completed_indices: Vec::new(),
        failed_indices: Vec::new(),
        fetched_count: 0,
        cached_count: 0,
        updated_at: chrono::Local::now().to_rfc3339(),
    });
    cp.target_count = target_count;
    let mut next_index = cp.next_index.min(target_count);
    let mut completed_set: HashSet<usize> = cp.completed_indices.iter().copied().collect();
    let mut failed_set: HashSet<usize> = cp.failed_indices.iter().copied().collect();
    let mut fetched_count = cp.fetched_count;
    let mut cached_count = cp.cached_count;

    let batch_size = 4usize;

    macro_rules! update_status {
        ($state:expr, $msg:expr, $cur:expr) => {{
            if let Ok(mut st) = ctrl.status.lock() {
                st.state = $state.to_string();
                st.message = $msg;
                st.current_chapter = $cur;
                st.total_chapters = target_count;
                st.completed_chapters = completed_set.len().min(target_count);
                st.cached_chapters = cached_count;
                st.fetched_chapters = fetched_count;
                st.failed_chapters = {
                    let mut f: Vec<usize> = failed_set.iter().copied().collect();
                    f.sort_unstable();
                    f
                };
                st.usage = storage.load_ai_usage();
                st.updated_at = chrono::Local::now().to_rfc3339();
                st.can_rollback = true;
            }
        }};
    }

    while next_index < target_count {
        if ctrl.cancelled.load(Ordering::SeqCst) {
            update_status!("cancelled", "已取消重建，已完成章节的进度已保留".to_string(), None);
            ctrl.running.store(false, Ordering::SeqCst);
            cp.next_index = next_index;
            cp.completed_indices = completed_set.iter().copied().collect();
            cp.failed_indices = failed_set.iter().copied().collect();
            cp.fetched_count = fetched_count;
            cp.cached_count = cached_count;
            cp.updated_at = chrono::Local::now().to_rfc3339();
            let _ = save_checkpoint(&storage, &cp);
            return;
        }

        while ctrl.paused.load(Ordering::SeqCst) && !ctrl.cancelled.load(Ordering::SeqCst) {
            update_status!("paused", "已暂停（点击继续重建恢复）".to_string(), Some(next_index));
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        }
        if ctrl.cancelled.load(Ordering::SeqCst) {
            continue;
        }

        let batch_end = (next_index + batch_size).min(target_count);
        let batch_indices: Vec<usize> = (next_index..batch_end).collect();
        update_status!(
            "running",
            format!("正在分析第 {}~{} 章…", next_index + 1, batch_end),
            Some(next_index)
        );

        // 1. 补抓未缓存的在线章节正文
        if online_book && !is_demo {
            for &idx in &batch_indices {
                if ctrl.cancelled.load(Ordering::SeqCst) {
                    break;
                }
                if storage.has_cached_chapter(&book_id, idx) {
                    cached_count += 1;
                    continue;
                }
                match fetch_one(idx).await {
                    Ok(true) => {
                        fetched_count += 1;
                        cached_count += 1;
                        failed_set.remove(&idx);
                    }
                    Ok(false) => {}
                    Err(_) => {
                        failed_set.insert(idx);
                    }
                }
                if matches!(
                    storage.load_chapters_meta_raw(&book_id),
                    Some(_)
                ) && idx % 5 == 4
                {
                    tokio::time::sleep(std::time::Duration::from_millis(80)).await;
                }
            }
        }

        if ctrl.cancelled.load(Ordering::SeqCst) {
            continue;
        }

        let clear_guard = MemoryClearGuard {
            global_seq: global_clear_seq.clone(),
            global_snapshot: global_clear_seq.load(Ordering::SeqCst),
            book_seq: book_clear_seq.clone(),
            book_snapshot: book_clear_seq.load(Ordering::SeqCst),
        };

        // 2. 对已缓存章节执行完整正文结构化提取
        let to_extract: Vec<usize> = batch_indices
            .iter()
            .copied()
            .filter(|idx| is_demo || storage.has_cached_chapter(&book_id, *idx))
            .collect();
        if !to_extract.is_empty() {
            let before_updated: std::collections::HashMap<usize, String> =
                knowledge::load_knowledge(&storage, &book_id)
                    .chapters
                    .iter()
                    .map(|(k, v)| (*k, v.updated_at.clone()))
                    .collect();
            let res = extract_and_store_chapters_v2(
                &storage,
                &settings,
                &book_id,
                is_demo,
                &to_extract,
                true,
                Some(clear_guard.clone()),
                None,
            )
            .await;
            let after_kb = knowledge::load_knowledge(&storage, &book_id);
            if let Err(ref err) = res {
                if err.contains(crate::ai::client::AI_STREAM_CANCELLED_ERR)
                    || clear_guard.is_cleared()
                {
                    update_status!(
                        "cancelled",
                        "记忆已清空或任务被取消，重建停止".to_string(),
                        None
                    );
                    ctrl.running.store(false, Ordering::SeqCst);
                    return;
                }
            }
            let mut any_refreshed = false;
            for idx in &to_extract {
                let refreshed = after_kb
                    .chapters
                    .get(idx)
                    .map(|e| {
                        !e.summary.trim().is_empty()
                            && before_updated.get(idx) != Some(&e.updated_at)
                    })
                    .unwrap_or(false);
                if refreshed {
                    completed_set.insert(*idx);
                    failed_set.remove(idx);
                    any_refreshed = true;
                } else {
                    failed_set.insert(*idx);
                }
            }
            if let Err(err) = res {
                if !any_refreshed {
                    update_status!(
                        "running",
                        format!(
                            "第 {}~{} 章提取失败（{}），已记录到失败列表可重试",
                            next_index + 1,
                            batch_end,
                            err
                        ),
                        Some(batch_end.min(target_count.saturating_sub(1)))
                    );
                }
            }
        } else {
            for idx in &batch_indices {
                failed_set.insert(*idx);
            }
        }

        next_index = batch_end;
        cp.next_index = next_index;
        cp.completed_indices = completed_set.iter().copied().collect();
        cp.failed_indices = failed_set.iter().copied().collect();
        cp.fetched_count = fetched_count;
        cp.cached_count = cached_count;
        cp.updated_at = chrono::Local::now().to_rfc3339();
        let _ = save_checkpoint(&storage, &cp);

        if let Some(cb) = &on_batch_done {
            cb();
        }
        update_status!(
            "running",
            format!(
                "已完成 {} / {} 章（用时 {} 秒）",
                completed_set.len().min(target_count),
                target_count,
                started_ms.elapsed().as_secs()
            ),
            if next_index < target_count { Some(next_index) } else { None }
        );
    }

    clear_checkpoint(&storage, &book_id);
    if let Ok(mut st) = ctrl.status.lock() {
        st.state = "completed".to_string();
        st.completed_chapters = completed_set.len().min(target_count);
        st.current_chapter = None;
        st.failed_chapters = {
            let mut f: Vec<usize> = failed_set.iter().copied().collect();
            f.sort_unstable();
            f
        };
        st.fetched_chapters = fetched_count;
        st.cached_chapters = cached_count;
        st.usage = storage.load_ai_usage();
        st.message = if st.failed_chapters.is_empty() {
            format!("完整重建完成！共整理 {} 章", target_count)
        } else {
            format!(
                "重建完成，其中 {} 章未完成（可在列表中点击重试）",
                st.failed_chapters.len()
            )
        };
        st.can_rollback = true;
        st.updated_at = chrono::Local::now().to_rfc3339();
    }
    ctrl.running.store(false, Ordering::SeqCst);
}

pub fn has_resumable_checkpoint(storage: &Storage, book_id: &str) -> bool {
    load_checkpoint(storage, book_id)
        .map(|cp| cp.next_index < cp.target_count)
        .unwrap_or(false)
}

pub fn is_task_running(book_id: &str) -> bool {
    REBUILDS
        .lock()
        .ok()
        .and_then(|m| m.get(book_id).cloned())
        .map(|ctrl| ctrl.running.load(Ordering::SeqCst))
        .unwrap_or(false)
}

pub fn resumable_target_chapter(storage: &Storage, book_id: &str) -> Option<usize> {
    load_checkpoint(storage, book_id)
        .filter(|cp| cp.next_index < cp.target_count)
        .map(|cp| cp.current_chapter)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn estimate_batches_scales_with_characters_and_count() {
        let (b1, min1, max1) = estimate_batches_for_chapters(2200 * 10, 10, 12000);
        assert!(b1 >= 3);
        assert!(min1 >= 1 && max1 >= min1);
        let (b2, _, _) = estimate_batches_for_chapters(2200 * 100, 100, 12000);
        assert!(b2 > b1);
        let (b0, min0, _) = estimate_batches_for_chapters(0, 0, 12000);
        assert_eq!((b0, min0), (0, 0));
    }

    #[test]
    fn merge_preserves_manual_tier_lock() {
        let mut backup = KnowledgeBase::empty("b1");
        backup.characters.push(CharacterProfile {
            id: "c1".into(),
            name: "林凡".into(),
            tier: "S".into(),
            tier_locked: true,
            manual_override: true,
            voice_id: Some("c1".into()),
            ..CharacterProfile::default()
        });
        let mut rebuilt = KnowledgeBase::empty("b1");
        rebuilt.characters.push(CharacterProfile {
            id: "c1".into(),
            name: "林凡".into(),
            tier: "B".into(),
            tier_locked: false,
            manual_override: false,
            ..CharacterProfile::default()
        });
        let merged = merge_preserving_locked_and_manual(&backup, &rebuilt);
        assert_eq!(merged.characters.len(), 1);
        assert_eq!(merged.characters[0].tier, "S");
        assert!(merged.characters[0].tier_locked);
        assert_eq!(merged.characters[0].voice_id.as_deref(), Some("c1"));
    }

    #[test]
    fn online_kind_detection() {
        assert!(is_online_kind(BookKind::Online));
        assert!(is_online_kind(BookKind::SmartUrl));
        assert!(is_online_kind(BookKind::Legado));
        assert!(!is_online_kind(BookKind::Txt));
        assert!(!is_online_kind(BookKind::Epub));
        assert!(!is_online_kind(BookKind::Demo));
    }
}
