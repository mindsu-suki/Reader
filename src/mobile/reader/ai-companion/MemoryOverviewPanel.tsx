import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Flag,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Users,
  Wand2,
} from 'lucide-react';
import { api, isTauriRuntime } from '../../../services/api';
import { useReaderStore } from '../../../store/useReaderStore';
import type {
  ChapterMemoryEntry,
  KnowledgeBase,
  MemoryChange,
  MemoryConflict,
} from '../../../types/reader';
import { computeMemoryProgress, isAiConfigured } from '../../../utils/aiHelpers';
import type { MobileReadingTheme } from '../../mobileThemes';

export interface MemoryOverviewPanelProps {
  bookId: string;
  currentChapter: number;
  theme: MobileReadingTheme;
  onOpenCharacter: (characterId: string) => void;
  onJumpToChapter: (chapterIndex: number) => void;
  onOpenEvents: () => void;
  onOpenRebuild: () => void;
  onOpenAiSettings?: () => void;
}

type MemorySubTab = 'overview' | 'chapters' | 'changes' | 'backfill';
type ClueStatusFilter = '全部' | '未解' | '推进中' | '已回收';

const SUB_TABS: { id: MemorySubTab; label: string }[] = [
  { id: 'overview', label: '总览' },
  { id: 'chapters', label: '章节与伏笔' },
  { id: 'changes', label: 'AI 变更与待核对' },
  { id: 'backfill', label: '补齐记忆' },
];
const CLUE_FILTERS: ClueStatusFilter[] = ['全部', '未解', '推进中', '已回收'];
const BATCH_CHUNK_SIZE = 5;
const BATCH_CONCURRENCY = 3;

interface BatchStats {
  done: number;
  total: number;
  inFlight: number;
  completed: number;
  skipped: number;
  failed: number;
  willFetchOnline: boolean;
}

function getErrorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isResolvedStatus(status: string): boolean {
  const s = status.trim().toLowerCase();
  return s.includes('回收') || s.includes('揭晓') || s.includes('解决') || s.includes('已完') || s === 'resolved';
}

function clueMatchesFilter(status: string, filter: ClueStatusFilter): boolean {
  if (filter === '全部') return true;
  const s = status.trim();
  if (filter === '已回收') return isResolvedStatus(s);
  if (filter === '推进中') {
    return !isResolvedStatus(s) && (s.includes('推进') || s.includes('进行') || s.includes('发展'));
  }
  return (
    !isResolvedStatus(s) &&
    !(s.includes('推进') || s.includes('进行') || s.includes('发展'))
  );
}

function changeSourceLabel(source: string): string {
  if (source === 'agent') return '深度分析';
  if (source === 'manual') return '手动';
  if (source.startsWith('chapter')) return '章节分析';
  return source || '系统';
}

function formatCreatedAt(raw: string): string {
  if (!raw) return '';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatChapterSpan(firstChapter: number, lastChapter: number): string {
  const start = Math.max(0, firstChapter) + 1;
  const end = Math.max(start, Math.max(0, lastChapter) + 1);
  return start === end ? `第 ${start} 章` : `第 ${start}~${end} 章`;
}

export const MemoryOverviewPanel: React.FC<MemoryOverviewPanelProps> = ({
  bookId,
  currentChapter,
  theme,
  onOpenCharacter,
  onJumpToChapter,
  onOpenEvents,
  onOpenRebuild,
  onOpenAiSettings,
}) => {
  const settings = useReaderStore((s) => s.settings);
  const books = useReaderStore((s) => s.books);
  const chapters = useReaderStore((s) => s.chapters);
  const chaptersBookId = useReaderStore((s) => s.chaptersBookId);
  const memorizedChaptersByBook = useReaderStore((s) => s.memorizedChaptersByBook);
  const syncBookMemory = useReaderStore((s) => s.syncBookMemory);
  const refreshBookMemoryIndex = useReaderStore((s) => s.refreshBookMemoryIndex);
  const clearBookMemory = useReaderStore((s) => s.clearBookMemory);
  const notify = useReaderStore((s) => s.notify);

  const [subTab, setSubTab] = useState<MemorySubTab>('overview');
  const [knowledge, setKnowledge] = useState<KnowledgeBase | null>(null);
  const [bookMemoryChapters, setBookMemoryChapters] = useState<ChapterMemoryEntry[]>([]);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  const [changes, setChanges] = useState<MemoryChange[]>([]);
  const [conflicts, setConflicts] = useState<MemoryConflict[]>([]);
  const [changesLoading, setChangesLoading] = useState(false);
  const [changesError, setChangesError] = useState<string | null>(null);
  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [confirmRevertId, setConfirmRevertId] = useState<string | null>(null);

  const [clueFilter, setClueFilter] = useState<ClueStatusFilter>('全部');
  const [rerunningChapter, setRerunningChapter] = useState<number | null>(null);
  const [singleSyncing, setSingleSyncing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearingMemory, setClearingMemory] = useState(false);

  const [backfillModeLabel, setBackfillModeLabel] = useState('正在补齐');
  const [stoppingBatch, setStoppingBatch] = useState(false);
  const [batchStreamChars, setBatchStreamChars] = useState(0);
  const [batchStats, setBatchStats] = useState<BatchStats | null>(null);
  const [backfillError, setBackfillError] = useState<string | null>(null);

  const tauriRuntime = isTauriRuntime();
  const configured = isAiConfigured(settings);
  const needsConfig = tauriRuntime && !configured;

  const activeBook = useMemo(
    () => books.find((b) => b.id === bookId) ?? null,
    [books, bookId],
  );
  const isLocalBook = activeBook
    ? activeBook.kind === 'txt' || activeBook.kind === 'epub' || activeBook.kind === 'demo'
    : false;

  const chapterByIndex = useMemo(() => {
    const map = new Map<number, { index: number; cached: boolean }>();
    if (!bookId || chaptersBookId !== bookId) return map;
    for (const ch of chapters) map.set(ch.index, ch);
    return map;
  }, [chapters, chaptersBookId, bookId]);

  const memorizedChapters = useMemo(
    () => memorizedChaptersByBook[bookId] ?? [],
    [memorizedChaptersByBook, bookId],
  );
  const progress = useMemo(
    () => computeMemoryProgress(currentChapter, memorizedChapters),
    [currentChapter, memorizedChapters],
  );

  const { cachedMissingChapters, uncachedMissingChapters } = useMemo(() => {
    if (isLocalBook) {
      return { cachedMissingChapters: progress.missingChapters, uncachedMissingChapters: [] as number[] };
    }
    const cached: number[] = [];
    const uncached: number[] = [];
    for (const idx of progress.missingChapters) {
      if (chapterByIndex.get(idx)?.cached === true) cached.push(idx);
      else uncached.push(idx);
    }
    return { cachedMissingChapters: cached, uncachedMissingChapters: uncached };
  }, [isLocalBook, progress.missingChapters, chapterByIndex]);

  const mountedRef = useRef(true);
  const bookIdRef = useRef(bookId);
  const currentChapterRef = useRef(currentChapter);
  const overviewSeqRef = useRef(0);
  const changesSeqRef = useRef(0);
  const rerunSeqRef = useRef(0);
  const batchRunIdRef = useRef(0);
  const cancelBatchRef = useRef(false);
  const batchStreamMapRef = useRef<Map<string, number>>(new Map());

  bookIdRef.current = bookId;
  currentChapterRef.current = currentChapter;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      overviewSeqRef.current += 1;
      changesSeqRef.current += 1;
      rerunSeqRef.current += 1;
      batchRunIdRef.current += 1;
    };
  }, []);

  const prevBookIdRef = useRef(bookId);
  useEffect(() => {
    if (prevBookIdRef.current === bookId) return;
    prevBookIdRef.current = bookId;
    batchRunIdRef.current += 1;
    cancelBatchRef.current = false;
    setBatchStats(null);
    setBatchStreamChars(0);
    setSubTab('overview');
    setKnowledge(null);
    setBookMemoryChapters([]);
    setChanges([]);
    setConflicts([]);
    setClueFilter('全部');
    setConfirmRevertId(null);
    setConfirmClear(false);
    setOverviewError(null);
    setBackfillError(null);
  }, [bookId]);

  const fetchKnowledge = useCallback(async () => {
    if (!bookId) return;
    const targetBookId = bookId;
    const targetChapter = currentChapterRef.current;
    const seq = ++overviewSeqRef.current;
    setLoadingOverview(true);
    setOverviewError(null);
    try {
      await refreshBookMemoryIndex(targetBookId);
      const res = await api.aiGetKnowledgeOverview(targetBookId, targetChapter);
      if (!mountedRef.current || seq !== overviewSeqRef.current || bookIdRef.current !== targetBookId) return;
      setKnowledge(res);
    } catch (err) {
      if (!mountedRef.current || seq !== overviewSeqRef.current || bookIdRef.current !== targetBookId) return;
      setOverviewError(getErrorText(err));
    } finally {
      if (mountedRef.current && seq === overviewSeqRef.current) {
        setLoadingOverview(false);
      }
    }
  }, [bookId, refreshBookMemoryIndex]);

  const fetchBookMemory = useCallback(async () => {
    if (!bookId) return;
    const targetBookId = bookId;
    const targetChapter = currentChapterRef.current;
    try {
      const res = await api.aiGetBookMemory(targetBookId, targetChapter);
      if (!mountedRef.current || bookIdRef.current !== targetBookId) return;
      const entries = Object.values(res.chapters ?? {})
        .filter((e) => e.chapterIndex <= targetChapter)
        .sort((a, b) => b.chapterIndex - a.chapterIndex);
      setBookMemoryChapters(entries);
    } catch {
      // Knowledge overview chapters already serve as fallback.
    }
  }, [bookId]);

  const fetchChanges = useCallback(async () => {
    if (!bookId) return;
    const targetBookId = bookId;
    const targetChapter = currentChapterRef.current;
    const seq = ++changesSeqRef.current;
    setChangesLoading(true);
    setChangesError(null);
    try {
      const res = await api.aiGetMemoryChanges(targetBookId, targetChapter);
      if (!mountedRef.current || seq !== changesSeqRef.current || bookIdRef.current !== targetBookId) return;
      setChanges(res.changes.filter((c) => c.chapterIndex <= targetChapter));
      setConflicts(res.conflicts.filter((c) => c.chapterIndex <= targetChapter));
    } catch (err) {
      if (!mountedRef.current || seq !== changesSeqRef.current || bookIdRef.current !== targetBookId) return;
      setChangesError(getErrorText(err));
    } finally {
      if (mountedRef.current && seq === changesSeqRef.current) setChangesLoading(false);
    }
  }, [bookId]);

  useEffect(() => {
    void fetchKnowledge();
  }, [fetchKnowledge, currentChapter, subTab]);

  useEffect(() => {
    if (subTab !== 'chapters') return;
    void fetchBookMemory();
  }, [subTab, fetchBookMemory, currentChapter, memorizedChapters]);

  useEffect(() => {
    if (subTab !== 'changes') return;
    setConfirmRevertId(null);
    void fetchChanges();
  }, [subTab, fetchChanges, currentChapter]);

  const isBatchActive = batchStats !== null;
  useEffect(() => {
    if (!isBatchActive || !tauriRuntime) return;
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    listen<{ bookId?: string; batchId?: number | string; receivedChars?: number }>(
      'ai:memory-stream-progress',
      (event) => {
        if (cancelled || !mountedRef.current) return;
        const payload = event.payload;
        if (!payload || payload.bookId !== bookIdRef.current) return;
        if (typeof payload.receivedChars === 'number' && Number.isFinite(payload.receivedChars)) {
          const key = String(payload.batchId ?? 'default');
          batchStreamMapRef.current.set(key, Math.max(0, Math.floor(payload.receivedChars)));
          let total = 0;
          for (const v of batchStreamMapRef.current.values()) total += v;
          setBatchStreamChars(total);
        }
      },
    )
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, [isBatchActive, tauriRuntime]);

  const subtleCardBg = theme.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.035)';
  const emeraldBadgeStyle: React.CSSProperties = {
    backgroundColor: theme.isDark ? 'rgba(16,185,129,0.16)' : 'rgba(16,185,129,0.11)',
    borderColor: theme.isDark ? 'rgba(52,211,153,0.32)' : 'rgba(5,150,105,0.24)',
    color: theme.isDark ? '#34D399' : '#047857',
  };
  const amberBadgeStyle: React.CSSProperties = {
    backgroundColor: theme.isDark ? 'rgba(245,158,11,0.16)' : 'rgba(245,158,11,0.12)',
    borderColor: theme.isDark ? 'rgba(251,191,36,0.32)' : 'rgba(217,119,6,0.28)',
    color: theme.isDark ? '#FBBF24' : '#B45309',
  };
  const errorBoxStyle: React.CSSProperties = {
    backgroundColor: theme.isDark ? 'rgba(239,68,68,0.12)' : 'rgba(239,68,68,0.08)',
    borderColor: theme.isDark ? 'rgba(239,68,68,0.35)' : 'rgba(239,68,68,0.28)',
    color: theme.isDark ? '#FCA5A5' : '#B91C1C',
  };

  const characters = useMemo(() => {
    return (knowledge?.characters ?? [])
      .filter((c) => c.firstChapter <= currentChapter)
      .map((c) =>
        c.lastChapter > currentChapter
          ? { ...c, role: '', status: '', affiliation: '', realm: '', lastChapter: currentChapter }
          : c,
      )
      .sort((a, b) => {
        const rank = (t: string) => ({ S: 0, A: 1, B: 2, C: 3 } as Record<string, number>)[t] ?? 4;
        if (rank(a.tier) !== rank(b.tier)) return rank(a.tier) - rank(b.tier);
        return b.lastChapter - a.lastChapter;
      });
  }, [knowledge, currentChapter]);

  const events = useMemo(
    () => (knowledge?.events ?? []).filter((e) => e.firstChapter <= currentChapter),
    [knowledge, currentChapter],
  );
  const relationships = useMemo(
    () => (knowledge?.relationships ?? []).filter((r) => r.firstChapter <= currentChapter),
    [knowledge, currentChapter],
  );
  const factions = useMemo(
    () => (knowledge?.factions ?? []).filter((f) => f.firstChapter <= currentChapter).slice(0, 10),
    [knowledge, currentChapter],
  );
  const clues = useMemo(() => {
    return (knowledge?.clues ?? [])
      .filter((clue) => clue.firstChapter <= currentChapter)
      .map((clue) =>
        clue.lastChapter > currentChapter
          ? { ...clue, status: '', detail: '', lastChapter: currentChapter }
          : clue,
      )
      .filter((clue) => clueMatchesFilter(clue.status, clueFilter));
  }, [knowledge, currentChapter, clueFilter]);

  const unresolvedCluesCount = useMemo(
    () =>
      (knowledge?.clues ?? []).filter(
        (clue) => clue.firstChapter <= currentChapter && !isResolvedStatus(clue.status),
      ).length,
    [knowledge, currentChapter],
  );

  const chapterEntries = useMemo(() => {
    const fromKnowledge = Object.values(knowledge?.chapters ?? {}).filter(
      (entry) => entry.chapterIndex <= currentChapter,
    );
    const source = fromKnowledge.length > 0 ? fromKnowledge : bookMemoryChapters;
    return source
      .filter((entry) => entry.chapterIndex <= currentChapter)
      .sort((a, b) => b.chapterIndex - a.chapterIndex);
  }, [knowledge, bookMemoryChapters, currentChapter]);

  const unresolvedConflicts = useMemo(
    () => conflicts.filter((c) => !c.resolved),
    [conflicts],
  );
  const recentChanges = useMemo(() => {
    return [...changes]
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
      .slice(0, 60);
  }, [changes]);

  const isMemoryBusy =
    singleSyncing ||
    rerunningChapter !== null ||
    batchStats !== null ||
    clearingMemory;

  const handleRerunChapter = async (chapterIndex: number) => {
    if (!bookId || isMemoryBusy || needsConfig) return;
    const seq = ++rerunSeqRef.current;
    setRerunningChapter(chapterIndex);
    setOverviewError(null);
    try {
      await syncBookMemory(bookId, [chapterIndex], { force: true });
      if (!mountedRef.current || seq !== rerunSeqRef.current || bookIdRef.current !== bookId) return;
      await fetchKnowledge();
      await fetchBookMemory();
    } catch (err) {
      if (seq === rerunSeqRef.current) setOverviewError(getErrorText(err));
    } finally {
      if (mountedRef.current && seq === rerunSeqRef.current) setRerunningChapter(null);
    }
  };

  const handleMemorizeCurrent = async () => {
    if (!bookId || isMemoryBusy || needsConfig) return;
    setSingleSyncing(true);
    setBackfillError(null);
    try {
      await syncBookMemory(bookId, [currentChapter], {
        force: memorizedChapters.includes(currentChapter),
      });
      if (mountedRef.current) await fetchKnowledge();
    } finally {
      if (mountedRef.current) setSingleSyncing(false);
    }
  };

  const handleResolveConflict = async (conflictId: string, accept: boolean) => {
    if (!bookId || actionBusyId) return;
    setActionBusyId(conflictId);
    setChangesError(null);
    try {
      const ok = await api.aiResolveMemoryConflict(bookId, conflictId, accept);
      if (!mountedRef.current || !ok) {
        setChangesError('该冲突可能已被处理，请刷新后查看');
      } else {
        notify(accept ? '已采纳该结论并写入档案' : '已忽略该冲突项', 'success');
      }
      await fetchChanges();
      await fetchKnowledge();
    } catch (err) {
      if (mountedRef.current) setChangesError(getErrorText(err));
    } finally {
      if (mountedRef.current) setActionBusyId(null);
    }
  };

  const handleRevertChange = async (changeId: string) => {
    if (!bookId || actionBusyId) return;
    setActionBusyId(changeId);
    setChangesError(null);
    try {
      const ok = await api.aiRevertMemoryChange(bookId, changeId);
      if (!mountedRef.current) return;
      setConfirmRevertId(null);
      if (!ok) {
        setChangesError('撤销失败，该记录可能已被撤销或不再适用');
      } else {
        notify('已撤销该条记忆变更', 'success');
      }
      await fetchChanges();
      await fetchKnowledge();
    } catch (err) {
      if (mountedRef.current) setChangesError(getErrorText(err));
    } finally {
      if (mountedRef.current) setActionBusyId(null);
    }
  };

  const handleConfirmClearMemory = async () => {
    if (!bookId || isMemoryBusy) return;
    setClearingMemory(true);
    try {
      const ok = await clearBookMemory(bookId);
      if (!mountedRef.current) return;
      if (ok) {
        setConfirmClear(false);
        setKnowledge(null);
        setBookMemoryChapters([]);
        setChanges([]);
        setConflicts([]);
        void fetchKnowledge();
      } else {
        setBackfillError('清空记忆失败，原记忆已保留，请稍后重试');
      }
    } finally {
      if (mountedRef.current) setClearingMemory(false);
    }
  };

  const handleStopBatch = () => {
    if (!batchStats || cancelBatchRef.current) return;
    cancelBatchRef.current = true;
    setStoppingBatch(true);
    notify('正在等待当前批次完成后停止…', 'info');
  };

  const runBatchFill = async (targets: number[], fetchUncached: boolean) => {
    const targetBookId = bookIdRef.current;
    if (!targetBookId || isMemoryBusy || needsConfig || targets.length === 0) return;

    const uniqueTargets = Array.from(
      new Set(targets.filter((idx) => Number.isInteger(idx) && idx >= 0)),
    ).sort((a, b) => a - b);
    if (uniqueTargets.length === 0) return;

    const runId = ++batchRunIdRef.current;
    const chunks: number[][] = [];
    for (let i = 0; i < uniqueTargets.length; i += BATCH_CHUNK_SIZE) {
      chunks.push(uniqueTargets.slice(i, i + BATCH_CHUNK_SIZE));
    }

    setConfirmClear(false);
    setBackfillError(null);
    cancelBatchRef.current = false;
    setStoppingBatch(false);
    batchStreamMapRef.current.clear();
    setBatchStreamChars(0);
    setBackfillModeLabel(fetchUncached ? '抓取并记忆' : '正在补齐');

    let nextChunkIdx = 0;
    let done = 0;
    let inFlight = 0;
    let completed = 0;
    let skipped = 0;
    let failed = 0;
    let lastBatchError: string | null = null;
    let abortNewDispatch = false;

    const isStillActive = () =>
      mountedRef.current &&
      batchRunIdRef.current === runId &&
      bookIdRef.current === targetBookId;

    const syncStats = () => {
      if (!isStillActive()) return;
      setBatchStats({
        done,
        total: chunks.length,
        inFlight,
        completed,
        skipped,
        failed,
        willFetchOnline: fetchUncached,
      });
    };

    const isFatalError = (msg: string | null) =>
      Boolean(msg && /401|403|上限|API Key|模型|鉴权/.test(msg));

    syncStats();

    try {
      const workerCount = Math.min(BATCH_CONCURRENCY, chunks.length);
      const workers = Array.from({ length: workerCount }, async () => {
        while (true) {
          if (!isStillActive() || cancelBatchRef.current || abortNewDispatch) return;
          const idx = nextChunkIdx++;
          if (idx >= chunks.length) return;
          inFlight += 1;
          syncStats();

          let workerError: string | null = null;
          const res = await syncBookMemory(targetBookId, chunks[idx], {
            silent: true,
            fetchUncached,
            onError: (msg) => {
              workerError = msg;
            },
          });

          inFlight -= 1;
          done += 1;
          if (!isStillActive()) return;
          if (!res) {
            failed += 1;
            if (workerError) lastBatchError = workerError;
            if (failed >= 3 || isFatalError(workerError)) {
              abortNewDispatch = true;
            }
          } else {
            completed += res.syncedChapters.length;
            skipped += res.skippedUncachedChapters?.length ?? 0;
          }
          syncStats();
        }
      });

      await Promise.all(workers);

      if (isStillActive()) {
        await refreshBookMemoryIndex(targetBookId);
        if (!isStillActive()) return;
        if (cancelBatchRef.current) {
          notify(`已停止补齐，本次已保存 ${completed} 章记忆`, 'info');
        } else if (failed > 0) {
          setBackfillError(
            completed > 0
              ? `已完成 ${completed} 章，但有 ${failed} 批失败：${lastBatchError || '请检查 AI 网关或网络后重试'}`
              : `批量补齐中断：${lastBatchError || '请检查 AI 网关或网络后重试'}`,
          );
        } else if (completed === 0 && skipped > 0) {
          setBackfillError(
            `所选 ${skipped} 章未缓存到本地或抓取失败，未能生成记忆，请检查书源或网络`,
          );
        } else if (completed > 0 && skipped > 0) {
          notify(`已补齐 ${completed} 章记忆（跳过 ${skipped} 章抓取失败）`, 'info');
        } else if (completed > 0) {
          notify(`已补齐 ${completed} 章记忆`, 'success');
        } else {
          notify('所选章节均已记忆或无待处理内容', 'info');
        }
        await fetchKnowledge();
      }
    } finally {
      if (isStillActive()) {
        cancelBatchRef.current = false;
        setStoppingBatch(false);
        batchStreamMapRef.current.clear();
        setBatchStreamChars(0);
        setBackfillModeLabel('正在补齐');
        setBatchStats(null);
      }
    }
  };

  const recent20 = useMemo(() => {
    const missing = progress.missingChapters;
    const windowStart = Math.max(0, currentChapter - 19);
    return missing.filter((idx) => idx >= windowStart);
  }, [progress.missingChapters, currentChapter]);
  const recent50 = useMemo(() => {
    const missing = progress.missingChapters;
    const windowStart = Math.max(0, currentChapter - 49);
    return missing.filter((idx) => idx >= windowStart);
  }, [progress.missingChapters, currentChapter]);
  const hasUncachedIn = (list: number[]) =>
    !isLocalBook && list.some((idx) => chapterByIndex.get(idx)?.cached !== true);

  const missingCount = progress.missingChapters.length;
  const memorizedCount = progress.memorizedToDate;

  return (
    <div className="h-full min-h-0 flex flex-col" style={{ color: theme.text }}>
      <div
        className="px-3 pt-2.5 pb-2 border-b shrink-0"
        style={{ borderColor: theme.border, backgroundColor: theme.surface }}
      >
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
          {SUB_TABS.map((item) => {
            const active = subTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSubTab(item.id);
                  setConfirmClear(false);
                  setConfirmRevertId(null);
                }}
                className="shrink-0 min-h-[34px] px-2.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors"
                style={{
                  backgroundColor: active ? subtleCardBg : 'transparent',
                  color: active ? theme.accent : theme.secondary,
                }}
              >
                {item.label}
                {item.id === 'changes' && unresolvedConflicts.length > 0 && (
                  <span
                    className="ml-1 px-1.5 py-0.5 rounded-full text-[10px] leading-none text-white"
                    style={{ backgroundColor: '#D97706' }}
                  >
                    {unresolvedConflicts.length}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain no-scrollbar px-4 py-3 space-y-3">
        {needsConfig && subTab !== 'changes' && (
          <div
            className="rounded-xl border px-3 py-2.5 flex items-center justify-between gap-2.5"
            style={amberBadgeStyle}
          >
            <div className="text-[11px] leading-snug">
              尚未配置 AI 网关，浏览已有记忆不受影响，生成与补齐需先配置。
            </div>
            {onOpenAiSettings && (
              <button
                type="button"
                onClick={onOpenAiSettings}
                className="shrink-0 min-h-[36px] px-3 rounded-lg text-[11px] font-semibold text-white"
                style={{ backgroundColor: theme.accent }}
              >
                去设置 AI
              </button>
            )}
          </div>
        )}

        {subTab === 'overview' && (
          <>
            {/* Progress card */}
            <div
              className="rounded-2xl p-3.5 border space-y-2.5"
              style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold inline-flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4" style={{ color: theme.accent }} />
                  剧情记忆进度
                </span>
                <span className="text-xs font-semibold tabular-nums" style={{ color: theme.accent }}>
                  已记忆 {memorizedCount}/{progress.totalToDate} 章 · {progress.pct}%
                </span>
              </div>
              <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: theme.border }}>
                <div
                  className="h-full rounded-full transition-all"
                  style={{ width: `${progress.pct}%`, backgroundColor: theme.accent }}
                />
              </div>
              <div className="text-[11px] flex items-center justify-between" style={{ color: theme.secondary }}>
                <span>防剧透范围：第 1~{currentChapter + 1} 章</span>
                {missingCount > 0 && <span className="tabular-nums">漏章 {missingCount} 章</span>}
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => setSubTab('backfill')}
                  className="min-h-[38px] px-3 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5"
                  style={{
                    backgroundColor: theme.surface,
                    borderColor: missingCount > 0 ? theme.accent : theme.border,
                    color: missingCount > 0 ? theme.accent : theme.text,
                  }}
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>补齐漏章{missingCount > 0 ? ` (${missingCount})` : ''}</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenRebuild}
                  className="min-h-[38px] px-3 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5"
                  style={{ backgroundColor: theme.surface, borderColor: theme.border, color: theme.text }}
                >
                  <Wand2 className="w-3 h-3" />
                  <span>完整重建</span>
                </button>
              </div>
            </div>

            {overviewError && (
              <div className="rounded-xl border px-3 py-2 text-xs flex items-center justify-between gap-2" style={errorBoxStyle}>
                <span className="flex-1 break-words">{overviewError}</span>
                <button
                  type="button"
                  onClick={() => void fetchKnowledge()}
                  className="shrink-0 min-h-[32px] px-2.5 rounded-lg text-xs font-semibold border"
                  style={{ borderColor: theme.border, color: theme.text }}
                >
                  重试
                </button>
              </div>
            )}

            {loadingOverview && !knowledge && (
              <div className="py-8 flex flex-col items-center gap-2 text-xs" style={{ color: theme.secondary }}>
                <Loader2 className="w-5 h-5 animate-spin" style={{ color: theme.accent }} />
                <span>正在加载剧情记忆总览…</span>
              </div>
            )}

            {knowledge && (
              <>
                {knowledge.mainQuest && (
                  <div
                    className="rounded-2xl border p-3.5 space-y-1.5"
                    style={{ backgroundColor: theme.surface, borderColor: theme.accent }}
                  >
                    <div className="text-xs font-semibold" style={{ color: theme.accent }}>
                      当前主线目标
                    </div>
                    <p className="m-0 text-xs leading-relaxed">{knowledge.mainQuest}</p>
                  </div>
                )}

                {knowledge.stageSummary && (
                  <div
                    className="rounded-2xl border p-3.5 space-y-1.5"
                    style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
                  >
                    <div className="text-xs font-semibold">阶段剧情小结</div>
                    <p className="m-0 text-xs leading-relaxed" style={{ color: theme.secondary }}>
                      {knowledge.stageSummary}
                    </p>
                  </div>
                )}

                <div className="grid grid-cols-5 gap-1.5">
                  {[
                    { label: '人物', value: characters.length },
                    { label: '大事件', value: events.length },
                    { label: '关系', value: relationships.length },
                    { label: '势力', value: (knowledge.factions ?? []).filter((f) => f.firstChapter <= currentChapter).length },
                    { label: '未解伏笔', value: unresolvedCluesCount },
                  ].map((item) => (
                    <div
                      key={item.label}
                      className="rounded-xl border py-2 text-center"
                      style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
                    >
                      <div className="text-sm font-bold tabular-nums" style={{ color: theme.accent }}>
                        {item.value}
                      </div>
                      <div className="text-[10px]" style={{ color: theme.secondary }}>
                        {item.label}
                      </div>
                    </div>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={onOpenEvents}
                  className="w-full min-h-[42px] rounded-xl border px-3 flex items-center justify-between text-xs font-semibold active:opacity-80"
                  style={{ backgroundColor: subtleCardBg, borderColor: theme.border, color: theme.accent }}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>浏览大事件（{events.length}）</span>
                  </span>
                  <span>进入列表 →</span>
                </button>

                {characters.length > 0 && (
                  <section className="space-y-2">
                    <div className="text-xs font-semibold flex items-center gap-1.5" style={{ color: theme.secondary }}>
                      <Users className="w-3.5 h-3.5" />
                      <span>核心人物速览</span>
                    </div>
                    <div className="flex gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                      {characters.slice(0, 12).map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => onOpenCharacter(c.id)}
                          className="shrink-0 min-h-[34px] px-3 rounded-full border text-xs font-medium active:opacity-75"
                          style={{ backgroundColor: subtleCardBg, borderColor: theme.border, color: theme.text }}
                        >
                          {c.name}
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                <section className="space-y-2">
                  <div className="text-xs font-semibold flex items-center gap-1.5" style={{ color: theme.secondary }}>
                    <Flag className="w-3.5 h-3.5" />
                    <span>势力 ({Math.min(10, (knowledge.factions ?? []).length)})</span>
                  </div>
                  {factions.length === 0 ? (
                    <div className="py-3 text-xs text-center" style={{ color: theme.secondary }}>
                      暂无已收录势力（随章节记忆自动抽取）
                    </div>
                  ) : (
                    factions.map((f) => (
                      <div
                        key={f.id}
                        className="rounded-xl p-3 border space-y-1"
                        style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[13px] font-semibold truncate min-w-0">{f.name}</span>
                          <span className="text-[10px] shrink-0 tabular-nums" style={{ color: theme.secondary }}>
                            最近：第 {Math.min(f.lastChapter, currentChapter) + 1} 章
                          </span>
                        </div>
                        {f.description && (
                          <p className="m-0 text-xs leading-relaxed break-words" style={{ color: theme.secondary }}>
                            {f.description}
                          </p>
                        )}
                      </div>
                    ))
                  )}
                </section>

                <section className="space-y-2">
                  <div className="text-xs font-semibold flex items-center gap-1.5" style={{ color: theme.secondary }}>
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>伏笔线索</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {CLUE_FILTERS.map((filter) => {
                      const active = clueFilter === filter;
                      return (
                        <button
                          key={filter}
                          type="button"
                          onClick={() => setClueFilter(filter)}
                          className="min-h-[32px] px-3 rounded-full text-xs font-medium border"
                          style={{
                            backgroundColor: active ? theme.accent : theme.surface,
                            borderColor: active ? theme.accent : theme.border,
                            color: active ? '#FFFFFF' : theme.text,
                          }}
                        >
                          {filter}
                        </button>
                      );
                    })}
                  </div>
                  {clues.length === 0 ? (
                    <div className="py-3 text-xs text-center" style={{ color: theme.secondary }}>
                      当前筛选下暂无伏笔记录
                    </div>
                  ) : (
                    clues.map((clue, idx) => (
                      <div
                        key={`${clue.id}-${idx}`}
                        className="rounded-xl p-3 border space-y-1.5"
                        style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1 flex flex-wrap items-center gap-1.5">
                            <span className="text-[13px] font-semibold break-words">{clue.title}</span>
                            {clue.status && (
                              <span
                                className="text-[10px] px-1.5 py-0.5 rounded-full border leading-none whitespace-nowrap"
                                style={isResolvedStatus(clue.status) ? emeraldBadgeStyle : amberBadgeStyle}
                              >
                                {clue.status}
                              </span>
                            )}
                          </div>
                          <span className="text-[10px] shrink-0 tabular-nums" style={{ color: theme.secondary }}>
                            {formatChapterSpan(clue.firstChapter, clue.lastChapter)}
                          </span>
                        </div>
                        {clue.detail && (
                          <p className="m-0 text-xs leading-relaxed break-words" style={{ color: theme.secondary }}>
                            {clue.detail}
                          </p>
                        )}
                      </div>
                    ))
                  )}
                </section>
              </>
            )}
          </>
        )}

        {subTab === 'chapters' && (
          <div className="space-y-2.5">
            <div className="flex items-center justify-between text-[11px]" style={{ color: theme.secondary }}>
              <span>按章节倒序展示已记忆内容（共 {chapterEntries.length} 章）</span>
              <button
                type="button"
                onClick={() => {
                  void fetchKnowledge();
                  void fetchBookMemory();
                }}
                className="min-h-[30px] px-2 rounded-lg inline-flex items-center gap-1"
                style={{ color: theme.accent }}
              >
                <RefreshCw className={`w-3 h-3 ${loadingOverview ? 'animate-spin' : ''}`} />
                <span>刷新</span>
              </button>
            </div>
            {chapterEntries.length === 0 ? (
              <div className="py-10 text-center text-xs" style={{ color: theme.secondary }}>
                当前范围（第 1~{currentChapter + 1} 章）暂无已记忆章节，可前往「补齐记忆」构建。
              </div>
            ) : (
              chapterEntries.map((entry) => {
                const isRerunning = rerunningChapter === entry.chapterIndex;
                return (
                  <div
                    key={entry.chapterIndex}
                    className="rounded-xl p-3 border space-y-2"
                    style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-[13px] font-semibold truncate min-w-0 flex-1">
                        {entry.chapterTitle || `第 ${entry.chapterIndex + 1} 章`}
                      </span>
                      <span
                        className="text-[10px] shrink-0 tabular-nums px-1.5 py-0.5 rounded-full"
                        style={{ backgroundColor: theme.surface, color: theme.secondary }}
                      >
                        第 {entry.chapterIndex + 1} 章
                      </span>
                    </div>
                    <p className="m-0 text-xs leading-relaxed break-words" style={{ color: theme.secondary }}>
                      {entry.summary}
                    </p>
                    {entry.keyEvents.length > 0 && (
                      <ul
                        className="m-0 pl-4 space-y-0.5 text-[11px] list-disc"
                        style={{ color: theme.secondary }}
                      >
                        {entry.keyEvents.slice(0, 5).map((ev, idx) => (
                          <li key={idx}>{ev}</li>
                        ))}
                      </ul>
                    )}
                    <div className="flex items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        onClick={() => onJumpToChapter(entry.chapterIndex)}
                        className="min-h-[38px] px-3 rounded-lg text-xs font-medium border active:opacity-75"
                        style={{ backgroundColor: theme.surface, borderColor: theme.border, color: theme.accent }}
                      >
                        跳回此章
                      </button>
                      <button
                        type="button"
                        disabled={isMemoryBusy || needsConfig}
                        onClick={() => void handleRerunChapter(entry.chapterIndex)}
                        className="min-h-[38px] px-3 rounded-lg text-xs font-medium border inline-flex items-center gap-1 active:opacity-75 disabled:opacity-45"
                        style={{ backgroundColor: theme.surface, borderColor: theme.border, color: theme.text }}
                      >
                        <RefreshCw className={`w-3 h-3 shrink-0 ${isRerunning ? 'animate-spin' : ''}`} />
                        <span>{isRerunning ? '重跑中…' : '重跑本章记忆'}</span>
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {subTab === 'changes' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-[11px]" style={{ color: theme.secondary }}>
              <span>
                待核对 {unresolvedConflicts.length} 条 · 变更记录 {changes.length} 条
              </span>
              <button
                type="button"
                onClick={() => void fetchChanges()}
                className="min-h-[30px] px-2 rounded-lg inline-flex items-center gap-1"
                style={{ color: theme.accent }}
              >
                <RefreshCw className={`w-3 h-3 ${changesLoading ? 'animate-spin' : ''}`} />
                <span>刷新</span>
              </button>
            </div>

            {changesError && (
              <div className="rounded-xl border px-3 py-2 text-xs break-words" style={errorBoxStyle}>
                {changesError}
              </div>
            )}

            {changesLoading && changes.length === 0 && conflicts.length === 0 && (
              <div className="py-8 flex items-center justify-center gap-2 text-xs" style={{ color: theme.secondary }}>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>正在加载变更与待核对记录…</span>
              </div>
            )}

            <section className="space-y-2">
              <div className="text-xs font-semibold">待核对冲突 ({unresolvedConflicts.length})</div>
              {unresolvedConflicts.length === 0 ? (
                <div
                  className="rounded-xl border px-3 py-2.5 text-xs flex items-center gap-1.5"
                  style={emeraldBadgeStyle}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>暂无待核对的记忆冲突</span>
                </div>
              ) : (
                unresolvedConflicts.map((c) => {
                  const busy = actionBusyId === c.id;
                  return (
                    <div
                      key={c.id}
                      className="rounded-xl border p-3 space-y-2"
                      style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold" style={{ color: theme.accent }}>
                          {c.entityLabel || '相关实体'}
                        </span>
                        <span className="text-[10px] tabular-nums" style={{ color: theme.secondary }}>
                          第 {c.chapterIndex + 1} 章
                        </span>
                      </div>
                      <p className="m-0 text-xs leading-relaxed break-words">{c.description}</p>
                      {c.evidence.length > 0 && (
                        <div className="space-y-1">
                          {c.evidence.slice(0, 2).map((ev, idx) => (
                            <div
                              key={`${ev.id}-${idx}`}
                              className="rounded-lg p-2 text-[11px] leading-snug break-words"
                              style={{ backgroundColor: theme.surface, color: theme.secondary }}
                            >
                              第 {ev.chapterIndex + 1} 章：{ev.quote || ev.snippet}
                            </div>
                          ))}
                        </div>
                      )}
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busy || Boolean(actionBusyId)}
                          onClick={() => void handleResolveConflict(c.id, true)}
                          className="min-h-[36px] px-3 rounded-lg text-xs font-semibold text-white disabled:opacity-45"
                          style={{ backgroundColor: theme.accent }}
                        >
                          采纳
                        </button>
                        <button
                          type="button"
                          disabled={busy || Boolean(actionBusyId)}
                          onClick={() => void handleResolveConflict(c.id, false)}
                          className="min-h-[36px] px-3 rounded-lg text-xs font-medium border disabled:opacity-45"
                          style={{ backgroundColor: theme.surface, borderColor: theme.border, color: theme.text }}
                        >
                          忽略
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </section>

            <section className="space-y-2">
              <div className="text-xs font-semibold">变更记录（最近 {recentChanges.length} 条）</div>
              {recentChanges.length === 0 ? (
                <div className="py-4 text-center text-xs" style={{ color: theme.secondary }}>
                  暂无记忆变更记录
                </div>
              ) : (
                recentChanges.map((c) => (
                  <div
                    key={c.id}
                    className="rounded-xl border p-3 space-y-1.5"
                    style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-semibold break-words min-w-0">
                        {c.entityLabel || c.entityType || '记忆项'}
                      </span>
                      <span
                        className="text-[10px] shrink-0 px-2 py-0.5 rounded-full border"
                        style={
                          c.status === 'reverted'
                            ? { borderColor: theme.border, color: theme.secondary }
                            : emeraldBadgeStyle
                        }
                      >
                        {c.status === 'reverted' ? '已撤销' : changeSourceLabel(c.source)}
                      </span>
                    </div>
                    <p className="m-0 text-xs leading-relaxed break-words" style={{ color: theme.secondary }}>
                      {c.summary}
                    </p>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]" style={{ color: theme.secondary }}>
                      <span className="tabular-nums">
                        {changeSourceLabel(c.source)} · 第 {c.chapterIndex + 1} 章 · {formatCreatedAt(c.createdAt)}
                      </span>
                      {c.status === 'applied' && c.source !== 'manual' && (
                        <button
                          type="button"
                          disabled={Boolean(actionBusyId)}
                          onClick={() =>
                            setConfirmRevertId(confirmRevertId === c.id ? null : c.id)
                          }
                          className="min-h-[30px] px-2.5 rounded-lg border inline-flex items-center gap-1 font-medium disabled:opacity-45"
                          style={{ backgroundColor: theme.surface, borderColor: theme.border, color: theme.text }}
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>撤销</span>
                        </button>
                      )}
                    </div>
                    {confirmRevertId === c.id && (
                      <div
                        className="rounded-lg border px-2.5 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                        style={{ backgroundColor: theme.surface, borderColor: theme.accent }}
                      >
                        <span>确认撤销这条自动修改？</span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={actionBusyId === c.id}
                            onClick={() => void handleRevertChange(c.id)}
                            className="min-h-[30px] px-2.5 rounded-md font-semibold text-white disabled:opacity-50"
                            style={{ backgroundColor: theme.accent }}
                          >
                            {actionBusyId === c.id ? '处理中…' : '确认'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRevertId(null)}
                            className="min-h-[30px] px-2.5 rounded-md border"
                            style={{ borderColor: theme.border, color: theme.text }}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ))
              )}
            </section>
          </div>
        )}

        {subTab === 'backfill' && (
          <div className="space-y-3">
            <div
              className="rounded-2xl p-3.5 border space-y-2.5"
              style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold">记忆覆盖情况</span>
                <span className="tabular-nums" style={{ color: theme.accent }}>
                  {progress.pct}%
                </span>
              </div>
              <div className="text-[11px] flex flex-wrap items-center justify-between gap-2" style={{ color: theme.secondary }}>
                <span>
                  已记忆 {memorizedCount} / {progress.totalToDate} 章
                </span>
                <span className="tabular-nums">
                  已缓存待补 {cachedMissingChapters.length} · 未缓存 {uncachedMissingChapters.length}
                </span>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={isMemoryBusy || needsConfig}
                  onClick={() => void handleMemorizeCurrent()}
                  className="min-h-[40px] px-3 rounded-xl text-xs font-semibold text-white inline-flex items-center gap-1.5 disabled:opacity-45"
                  style={{ backgroundColor: theme.accent }}
                >
                  {singleSyncing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  <span>记忆当前章</span>
                </button>

                <button
                  type="button"
                  disabled={isMemoryBusy || memorizedCount === 0}
                  onClick={() => setConfirmClear((v) => !v)}
                  className="min-h-[40px] px-3 rounded-xl text-xs font-medium border inline-flex items-center gap-1 disabled:opacity-40"
                  style={{
                    backgroundColor: theme.surface,
                    borderColor: theme.border,
                    color: theme.isDark ? '#FCA5A5' : '#DC2626',
                  }}
                >
                  <Trash2 className="w-3 h-3" />
                  <span>清空本书记忆</span>
                </button>
              </div>

              {confirmClear && (
                <div className="rounded-xl border p-2.5 flex flex-wrap items-center justify-between gap-2" style={errorBoxStyle}>
                  <span className="text-[11px]">确定清空本书全部 AI 记忆？此操作不可撤销。</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={clearingMemory}
                      onClick={() => void handleConfirmClearMemory()}
                      className="min-h-[34px] px-3 rounded-lg text-xs font-semibold text-white"
                      style={{ backgroundColor: '#DC2626' }}
                    >
                      {clearingMemory ? '清空中…' : '确认清空'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClear(false)}
                      className="min-h-[34px] px-3 rounded-lg text-xs border"
                      style={{ borderColor: theme.border, color: theme.text }}
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}
            </div>

            {backfillError && (
              <div className="rounded-xl border px-3 py-2 text-xs flex items-start gap-1.5" style={errorBoxStyle}>
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span className="flex-1 break-words">{backfillError}</span>
              </div>
            )}

            {batchStats && (
              <div
                className="rounded-xl border p-3 space-y-2"
                style={{ backgroundColor: theme.surface, borderColor: theme.accent }}
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: theme.accent }}>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>
                      {stoppingBatch
                        ? '正在停止…'
                        : `${backfillModeLabel} ${batchStats.done}/${batchStats.total} 批`}
                    </span>
                  </span>
                  <span className="text-[11px] tabular-nums" style={{ color: theme.secondary }}>
                    并发 {batchStats.inFlight}/{BATCH_CONCURRENCY}
                  </span>
                </div>
                <div className="text-[11px] leading-snug tabular-nums" style={{ color: theme.secondary }}>
                  已新增 {batchStats.completed} 章
                  {batchStats.skipped > 0 ? ` · 跳过 ${batchStats.skipped} 章` : ''}
                  {batchStats.failed > 0 ? ` · 失败 ${batchStats.failed} 批` : ''}
                  {batchStreamChars > 0 ? ` · 流式接收 ${batchStreamChars} 字` : ''}
                </div>
                <button
                  type="button"
                  disabled={stoppingBatch}
                  onClick={handleStopBatch}
                  className="w-full min-h-[40px] rounded-xl text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 disabled:opacity-55"
                  style={{ backgroundColor: '#DC2626' }}
                >
                  <Square className="w-3 h-3 fill-current" />
                  <span>{stoppingBatch ? '正在停止…' : '停止补齐'}</span>
                </button>
              </div>
            )}

            <section className="space-y-2">
              <div className="text-xs font-semibold">选择补齐范围（每批 {BATCH_CHUNK_SIZE} 章，最多 {BATCH_CONCURRENCY} 批并发）</div>
              {[
                {
                  label: '补齐已缓存漏章',
                  desc: `${cachedMissingChapters.length} 章 · 仅使用本地正文缓存，不抓取网络`,
                  targets: cachedMissingChapters,
                  fetchUncached: false,
                  accent: false,
                },
                {
                  label: '补齐最近 20 章',
                  desc: `近 20 章内漏 ${recent20.length} 章${hasUncachedIn(recent20) ? ' · 含自动抓取在线正文' : ''}`,
                  targets: recent20,
                  fetchUncached: hasUncachedIn(recent20),
                  accent: false,
                },
                {
                  label: '补齐最近 50 章',
                  desc: `近 50 章内漏 ${recent50.length} 章${hasUncachedIn(recent50) ? ' · 含自动抓取在线正文' : ''}`,
                  targets: recent50,
                  fetchUncached: hasUncachedIn(recent50),
                  accent: false,
                },
                {
                  label: '补齐全部漏章',
                  desc: `全部 ${missingCount} 个漏章${uncachedMissingChapters.length > 0 ? ' · 自动补抓在线正文' : ''}，支持随时停止`,
                  targets: progress.missingChapters,
                  fetchUncached: uncachedMissingChapters.length > 0,
                  accent: true,
                },
              ].map((item) => (
                <button
                  key={item.label}
                  type="button"
                  disabled={isMemoryBusy || needsConfig || item.targets.length === 0}
                  onClick={() => void runBatchFill(item.targets, item.fetchUncached)}
                  className="w-full min-h-[48px] px-3 py-2.5 rounded-xl border text-left active:opacity-75 disabled:opacity-45 transition-opacity"
                  style={{
                    backgroundColor: item.accent ? theme.surface : subtleCardBg,
                    borderColor: item.accent ? theme.accent : theme.border,
                  }}
                >
                  <div
                    className="text-xs font-semibold break-words"
                    style={{ color: item.accent ? theme.accent : theme.text }}
                  >
                    {item.label}
                  </div>
                  <div className="text-[10px] leading-snug mt-0.5 break-words tabular-nums" style={{ color: theme.secondary }}>
                    {item.desc} · 约 {Math.ceil(item.targets.length / BATCH_CHUNK_SIZE)} 批调用
                  </div>
                </button>
              ))}
            </section>
          </div>
        )}
      </div>
    </div>
  );
};
