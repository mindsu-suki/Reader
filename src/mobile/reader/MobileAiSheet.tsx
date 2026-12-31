import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  AlertCircle,
  ArrowDown,
  BookOpen,
  CheckCircle2,
  Flag,
  Loader2,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Users,
  Wand2,
  X,
} from 'lucide-react';
import { api, isTauriRuntime } from '../../services/api';
import { SimpleMarkdown } from '../../components/common/SimpleMarkdown';
import { stripStreamingThinkTags } from '../../utils/markdown';
import { useReaderStore } from '../../store/useReaderStore';
import {
  AiChapterSummaryResult,
  AiChatTurn,
  AiTextResult,
  BookAiMemory,
  RagCitation,
} from '../../types/reader';
import {
  computeMemoryProgress,
  formatTokenCount,
  isAiConfigured,
  isScrollNearBottom,
  resolveAiMemoryModel,
} from '../../utils/aiHelpers';
import { MobileReadingTheme } from '../mobileThemes';
import { AiCitationViewer } from './AiCitationViewer';

export type AiSheetTab = 'ask' | 'memory' | 'tools';

export interface MobileAiSheetProps {
  open: boolean;
  initialTab?: AiSheetTab;
  onClose: () => void;
  onJumpToChapter?: (chapterIndex: number) => void;
  onOpenAiSettings?: () => void;
  backDismissRef?: React.MutableRefObject<(() => boolean) | null>;
  theme: MobileReadingTheme;
}

type MemorySubTab = 'chapters' | 'characters' | 'factions';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  maxChapterIndex: number;
  citations?: RagCitation[];
  usedMemoryChapters?: number;
}

function omitKeysWithPrefix<T>(record: Record<string, T>, prefix: string): Record<string, T> {
  let changed = false;
  const next: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key.startsWith(prefix)) {
      changed = true;
    } else {
      next[key] = value;
    }
  }
  return changed ? next : record;
}

const QUICK_PROMPTS = ['总结本章', '前情提要', '梳理人物关系', '目前有哪些伏笔？'] as const;
const RECAP_COUNT_OPTIONS = [3, 5, 10] as const;
const BATCH_CHUNK_SIZE = 5;
const BATCH_CONCURRENCY = 10;
const AI_CHAT_STORAGE_KEY = 'reader-v44-ai-chat-history-v1';
const MAX_STORED_MESSAGES_PER_BOOK = 40;
const MAX_STORED_CHAT_BOOKS = 20;
const CHAT_BOTTOM_PIN_THRESHOLD_PX = 48;

function loadPersistedChatMap(): Record<string, ChatMessage[]> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(AI_CHAT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, ChatMessage[]> = {};
    for (const [bookId, list] of Object.entries(parsed as Record<string, unknown>)) {
      if (!bookId || !Array.isArray(list)) continue;
      const cleaned: ChatMessage[] = [];
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Partial<ChatMessage>;
        if (
          typeof rec.id === 'string' &&
          (rec.role === 'user' || rec.role === 'assistant') &&
          typeof rec.content === 'string' &&
          typeof rec.maxChapterIndex === 'number' &&
          Number.isFinite(rec.maxChapterIndex)
        ) {
          cleaned.push({
            id: rec.id,
            role: rec.role,
            content: rec.content,
            maxChapterIndex: Math.max(0, Math.floor(rec.maxChapterIndex)),
            ...(Array.isArray(rec.citations) ? { citations: rec.citations } : {}),
            ...(typeof rec.usedMemoryChapters === 'number'
              ? { usedMemoryChapters: rec.usedMemoryChapters }
              : {}),
          });
        }
      }
      if (cleaned.length > 0) {
        out[bookId] = cleaned.slice(-MAX_STORED_MESSAGES_PER_BOOK);
      }
    }
    return out;
  } catch {
    return {};
  }
}

function savePersistedChatMap(map: Record<string, ChatMessage[]>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const entries = Object.entries(map)
      .filter(([, msgs]) => msgs.length > 0)
      .slice(-MAX_STORED_CHAT_BOOKS)
      .map(([bookId, msgs]) => [bookId, msgs.slice(-MAX_STORED_MESSAGES_PER_BOOK)] as const);
    if (entries.length === 0) {
      localStorage.removeItem(AI_CHAT_STORAGE_KEY);
      return;
    }
    localStorage.setItem(AI_CHAT_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Ignore storage quota or restricted context errors
  }
}

function formatChapterSpan(firstChapter: number, lastChapter: number): string {
  const start = Math.max(0, firstChapter) + 1;
  const end = Math.max(start, Math.max(0, lastChapter) + 1);
  return start === end ? `第 ${start} 章` : `第 ${start}~${end} 章`;
}

function getErrorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isResolvedStatus(status: string): boolean {
  const s = status.trim().toLowerCase();
  return s.includes('回收') || s.includes('揭晓') || s.includes('解决') || s.includes('已完') || s === 'resolved';
}

export const MobileAiSheet: React.FC<MobileAiSheetProps> = ({
  open,
  initialTab = 'ask',
  onClose,
  onJumpToChapter,
  onOpenAiSettings,
  backDismissRef,
  theme,
}) => {
  const settings = useReaderStore((s) => s.settings);
  const books = useReaderStore((s) => s.books);
  const activeBookId = useReaderStore((s) => s.activeBookId);
  const chaptersBookId = useReaderStore((s) => s.chaptersBookId);
  const chapters = useReaderStore((s) => s.chapters);
  const activeChapterIndex = useReaderStore((s) => s.activeChapterIndex);
  const aiUsage = useReaderStore((s) => s.aiUsage);
  const memoryCountsByBook = useReaderStore((s) => s.memoryCountsByBook);
  const memorizedChaptersByBook = useReaderStore((s) => s.memorizedChaptersByBook);
  const memorizingChaptersByBook = useReaderStore((s) => s.memorizingChaptersByBook);
  const loadChapter = useReaderStore((s) => s.loadChapter);
  const refreshAiUsage = useReaderStore((s) => s.refreshAiUsage);
  const refreshBookMemoryIndex = useReaderStore((s) => s.refreshBookMemoryIndex);
  const syncBookMemory = useReaderStore((s) => s.syncBookMemory);
  const clearBookMemory = useReaderStore((s) => s.clearBookMemory);
  const applyRefinedChapter = useReaderStore((s) => s.applyRefinedChapter);
  const notify = useReaderStore((s) => s.notify);

  const [tab, setTab] = useState<AiSheetTab>(initialTab);
  const [memorySubTab, setMemorySubTab] = useState<MemorySubTab>('chapters');

  // Ask tab state (messages isolated per bookId and persisted across sessions)
  const [messagesByBook, setMessagesByBook] = useState<Record<string, ChatMessage[]>>(() =>
    loadPersistedChatMap(),
  );
  const [askInput, setAskInput] = useState('');
  const [askLoading, setAskLoading] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [confirmClearChat, setConfirmClearChat] = useState(false);
  const [streamingAnswer, setStreamingAnswer] = useState('');
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [citationPreview, setCitationPreview] = useState<{
    citations: RagCitation[];
    index: number;
  } | null>(null);

  // Memory tab state
  const [memory, setMemory] = useState<BookAiMemory | null>(null);
  const [memoryLoading, setMemoryLoading] = useState(false);
  const [memoryError, setMemoryError] = useState<string | null>(null);
  const [singleSyncing, setSingleSyncing] = useState(false);
  const [rerunningChapter, setRerunningChapter] = useState<number | null>(null);
  const [backfillPickerOpen, setBackfillPickerOpen] = useState(false);
  const [backfillModeLabel, setBackfillModeLabel] = useState('正在补齐');
  const [stoppingBatch, setStoppingBatch] = useState(false);
  const [batchStreamChars, setBatchStreamChars] = useState(0);
  const [batchStats, setBatchStats] = useState<{
    done: number;
    total: number;
    inFlight: number;
    completed: number;
    skipped: number;
    failed: number;
    willFetchOnline: boolean;
  } | null>(null);
  const [clearingMemory, setClearingMemory] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  // Tools tab state (keyed by `${bookId}:${chapterIndex}`)
  const [summaryByKey, setSummaryByKey] = useState<Record<string, AiChapterSummaryResult>>({});
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);

  const [recapCount, setRecapCount] = useState<3 | 5 | 10>(5);
  const [recapByKey, setRecapByKey] = useState<Record<string, AiTextResult>>({});
  const [recapLoading, setRecapLoading] = useState(false);
  const [recapError, setRecapError] = useState<string | null>(null);

  const [refineNoteByKey, setRefineNoteByKey] = useState<Record<string, string>>({});
  const [refineLoading, setRefineLoading] = useState(false);
  const [refineError, setRefineError] = useState<string | null>(null);

  // Refs for race/unmount/backdrop guards
  const mountedRef = useRef(true);
  const prevOpenRef = useRef(false);
  const backdropPointerDownRef = useRef(false);
  const activeBookIdRef = useRef<string | null>(activeBookId);
  const activeChapterIndexRef = useRef(activeChapterIndex);
  activeBookIdRef.current = activeBookId;
  activeChapterIndexRef.current = activeChapterIndex;

  const askSeqRef = useRef(0);
  const activeAskStreamIdRef = useRef<string | null>(null);
  const streamingAnswerRef = useRef('');
  streamingAnswerRef.current = streamingAnswer;
  const memorySeqRef = useRef(0);
  const memorizeOneSeqRef = useRef(0);
  const rerunSeqRef = useRef(0);
  const clearSeqRef = useRef(0);
  const batchRunIdRef = useRef(0);
  const cancelBatchRef = useRef(false);
  const batchStreamMapRef = useRef<Map<string, number>>(new Map());
  const summarySeqRef = useRef(0);
  const recapSeqRef = useRef(0);
  const refineSeqRef = useRef(0);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const isPinnedToBottomRef = useRef(true);
  const isUserTouchingRef = useRef(false);
  const isProgrammaticScrollRef = useRef(false);
  const lastScrollTopRef = useRef(0);
  const msgCounterRef = useRef(0);

  useEffect(() => {
    savePersistedChatMap(messagesByBook);
  }, [messagesByBook]);

  const scrollChatToBottom = useCallback((smooth = false) => {
    const el = chatScrollRef.current;
    if (!el) return;
    isProgrammaticScrollRef.current = true;
    if (smooth) {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    } else {
      el.scrollTop = el.scrollHeight;
    }
    lastScrollTopRef.current = el.scrollTop;
    requestAnimationFrame(() => {
      isProgrammaticScrollRef.current = false;
      if (chatScrollRef.current) {
        lastScrollTopRef.current = chatScrollRef.current.scrollTop;
      }
    });
  }, []);

  const handleChatScroll = useCallback(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    const nearBottom = isScrollNearBottom(
      {
        scrollTop: el.scrollTop,
        clientHeight: el.clientHeight,
        scrollHeight: el.scrollHeight,
      },
      CHAT_BOTTOM_PIN_THRESHOLD_PX,
    );
    const scrolledUp = el.scrollTop < lastScrollTopRef.current - 2;
    lastScrollTopRef.current = el.scrollTop;

    if (nearBottom) {
      isPinnedToBottomRef.current = true;
      setShowScrollToBottom(false);
    } else if (scrolledUp || !isProgrammaticScrollRef.current) {
      isPinnedToBottomRef.current = false;
      setShowScrollToBottom(true);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      askSeqRef.current += 1;
      activeAskStreamIdRef.current = null;
      memorySeqRef.current += 1;
      memorizeOneSeqRef.current += 1;
      rerunSeqRef.current += 1;
      clearSeqRef.current += 1;
      batchRunIdRef.current += 1;
      summarySeqRef.current += 1;
      recapSeqRef.current += 1;
      refineSeqRef.current += 1;
    };
  }, []);

  // Derived runtime & store values
  const tauriRuntime = isTauriRuntime();
  const configured = isAiConfigured(settings);
  const needsConfig = tauriRuntime && !configured;
  const memoryModelLabel = useMemo(() => resolveAiMemoryModel(settings), [settings]);

  const activeBook = useMemo(
    () => books.find((b) => b.id === activeBookId) ?? null,
    [books, activeBookId],
  );
  const isLocalBook = activeBook
    ? activeBook.kind === 'txt' || activeBook.kind === 'epub' || activeBook.kind === 'demo'
    : false;
  const currentChapterTitle =
    chapters[activeChapterIndex]?.title ?? `第 ${activeChapterIndex + 1} 章`;
  const chapterByIndex = useMemo(() => {
    const map = new Map<number, (typeof chapters)[number]>();
    if (!activeBookId || chaptersBookId !== activeBookId) return map;
    for (const ch of chapters) {
      map.set(ch.index, ch);
    }
    return map;
  }, [chapters, chaptersBookId, activeBookId]);

  const memorizedChapters = useMemo(
    () => (activeBookId ? memorizedChaptersByBook[activeBookId] ?? [] : []),
    [memorizedChaptersByBook, activeBookId],
  );
  const memorizedKey = useMemo(() => memorizedChapters.join(','), [memorizedChapters]);
  const memorizedSet = useMemo(() => new Set(memorizedChapters), [memorizedChapters]);

  const memorizingChapters = useMemo(
    () => (activeBookId ? memorizingChaptersByBook[activeBookId] ?? [] : []),
    [memorizingChaptersByBook, activeBookId],
  );
  const isCurrentMemorizing = useMemo(
    () => memorizingChapters.includes(activeChapterIndex),
    [memorizingChapters, activeChapterIndex],
  );
  const isCurrentMemorized = memorizedSet.has(activeChapterIndex);

  const memoryCount = activeBookId
    ? memoryCountsByBook[activeBookId] ?? memorizedChapters.length
    : 0;

  const progress = useMemo(
    () => computeMemoryProgress(activeChapterIndex, memorizedChapters),
    [activeChapterIndex, memorizedChapters],
  );
  const { cachedMissingChapters, uncachedMissingChapters } = useMemo(() => {
    if (isLocalBook) {
      return {
        cachedMissingChapters: progress.missingChapters,
        uncachedMissingChapters: [] as number[],
      };
    }
    const cached: number[] = [];
    const uncached: number[] = [];
    for (const idx of progress.missingChapters) {
      if (chapterByIndex.get(idx)?.cached === true) {
        cached.push(idx);
      } else {
        uncached.push(idx);
      }
    }
    return {
      cachedMissingChapters: cached,
      uncachedMissingChapters: uncached,
    };
  }, [isLocalBook, progress.missingChapters, chapterByIndex]);

  const allBookMessages = useMemo(
    () => (activeBookId ? messagesByBook[activeBookId] ?? [] : []),
    [messagesByBook, activeBookId],
  );
  const currentMessages = useMemo(
    () => allBookMessages.filter((m) => m.maxChapterIndex <= activeChapterIndex),
    [allBookMessages, activeChapterIndex],
  );
  const lastUserMessage = useMemo(() => {
    for (let i = currentMessages.length - 1; i >= 0; i -= 1) {
      if (currentMessages[i].role === 'user') return currentMessages[i];
    }
    return null;
  }, [currentMessages]);
  const hiddenSpoilerMessagesCount = allBookMessages.length - currentMessages.length;

  const toolKey = `${activeBookId ?? ''}:${activeChapterIndex}`;
  const currentSummary = summaryByKey[toolKey] ?? null;
  const currentRecap = recapByKey[toolKey] ?? null;
  const currentRefineNote = refineNoteByKey[toolKey] ?? null;

  const chapterEntries = useMemo(() => {
    if (!memory?.chapters) return [];
    return Object.values(memory.chapters)
      .filter((entry) => entry.chapterIndex <= activeChapterIndex)
      .sort((a, b) => b.chapterIndex - a.chapterIndex);
  }, [memory, activeChapterIndex]);

  const characters = useMemo(() => {
    if (!memory?.characters) return [];
    return memory.characters
      .filter((ch) => ch.firstChapter <= activeChapterIndex)
      .map((ch) =>
        ch.lastChapter > activeChapterIndex
          ? { ...ch, role: '', status: '', aliases: [], lastChapter: activeChapterIndex }
          : ch,
      );
  }, [memory, activeChapterIndex]);

  const factions = useMemo(() => {
    if (!memory?.factions) return [];
    return memory.factions.filter((f) => f.lastChapter <= activeChapterIndex);
  }, [memory, activeChapterIndex]);

  const clues = useMemo(() => {
    if (!memory?.clues) return [];
    return memory.clues
      .filter((clue) => clue.firstChapter <= activeChapterIndex)
      .map((clue) =>
        clue.lastChapter > activeChapterIndex
          ? { ...clue, status: '', detail: '', lastChapter: activeChapterIndex }
          : clue,
      );
  }, [memory, activeChapterIndex]);

  const isMemoryBusy =
    singleSyncing || rerunningChapter !== null || batchStats !== null || clearingMemory;
  const isBackfillPickerVisible =
    tab === 'memory' &&
    backfillPickerOpen &&
    batchStats === null &&
    progress.missingChapters.length > 0;

  // Sync internal tab when sheet transitions closed -> open
  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (justOpened) {
      setTab(initialTab);
      setConfirmClear(false);
      setBackfillPickerOpen(false);
      setCitationPreview(null);
      isPinnedToBottomRef.current = true;
      setShowScrollToBottom(false);
      backdropPointerDownRef.current = false;
      void refreshAiUsage();
      if (activeBookId) {
        void refreshBookMemoryIndex(activeBookId);
      }
    } else if (!open) {
      setBackfillPickerOpen(false);
      setCitationPreview(null);
    }
  }, [open, initialTab, activeBookId, refreshAiUsage, refreshBookMemoryIndex]);

  // Hardware back hook: dismiss citation preview / confirmClear / backfillPicker before closing the sheet
  useEffect(() => {
    if (!backDismissRef) return;
    if (!open) {
      backDismissRef.current = null;
      return;
    }
    backDismissRef.current = () => {
      if (citationPreview !== null) {
        setCitationPreview(null);
        return true;
      }
      if (confirmClear) {
        setConfirmClear(false);
        return true;
      }
      if (isBackfillPickerVisible) {
        setBackfillPickerOpen(false);
        return true;
      }
      return false;
    };
    return () => {
      backDismissRef.current = null;
    };
  }, [backDismissRef, open, citationPreview, confirmClear, isBackfillPickerVisible]);

  // Escape key dismisses citation preview / confirmClear / backfillPicker first, then closes sheet
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (citationPreview !== null) {
          setCitationPreview(null);
          return;
        }
        if (confirmClear) {
          setConfirmClear(false);
          return;
        }
        if (isBackfillPickerVisible) {
          setBackfillPickerOpen(false);
          return;
        }
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, citationPreview, confirmClear, isBackfillPickerVisible, onClose]);

  // Reset transient per-book states & cancel guards on book switch
  useEffect(() => {
    askSeqRef.current += 1;
    memorySeqRef.current += 1;
    memorizeOneSeqRef.current += 1;
    rerunSeqRef.current += 1;
    clearSeqRef.current += 1;
    batchRunIdRef.current += 1;
    summarySeqRef.current += 1;
    recapSeqRef.current += 1;
    refineSeqRef.current += 1;

    setAskInput('');
    setAskLoading(false);
    setAskError(null);
    activeAskStreamIdRef.current = null;
    streamingAnswerRef.current = '';
    setStreamingAnswer('');
    setCitationPreview(null);
    isPinnedToBottomRef.current = true;
    setShowScrollToBottom(false);

    setMemory(null);
    setMemoryLoading(false);
    setMemoryError(null);
    setSingleSyncing(false);
    setRerunningChapter(null);
    cancelBatchRef.current = false;
    setStoppingBatch(false);
    batchStreamMapRef.current.clear();
    setBatchStreamChars(0);
    setBackfillModeLabel('正在补齐');
    setBackfillPickerOpen(false);
    setBatchStats(null);
    setClearingMemory(false);
    setConfirmClear(false);
    setConfirmClearChat(false);
    setMemorySubTab('chapters');

    setSummaryLoading(false);
    setSummaryError(null);
    setRecapLoading(false);
    setRecapError(null);
    setRefineLoading(false);
    setRefineError(null);
  }, [activeBookId]);

  // Reset transient memory/tool states on chapter change to prevent stale spoiler flash
  useEffect(() => {
    memorySeqRef.current += 1;
    summarySeqRef.current += 1;
    recapSeqRef.current += 1;
    refineSeqRef.current += 1;
    setMemory(null);
    setMemoryLoading(false);
    setMemoryError(null);
    setSummaryLoading(false);
    setSummaryError(null);
    setRecapLoading(false);
    setRecapError(null);
    setRefineLoading(false);
    setRefineError(null);
  }, [activeChapterIndex]);

  useEffect(() => {
    if (!confirmClearChat) return;
    const timer = window.setTimeout(() => setConfirmClearChat(false), 3000);
    return () => window.clearTimeout(timer);
  }, [confirmClearChat]);

  // Auto-scroll chat thread ONLY when the user is pinned at the bottom and not actively touching
  useEffect(() => {
    if (!open || tab !== 'ask') return;
    if (!isPinnedToBottomRef.current || isUserTouchingRef.current) return;
    const raf = requestAnimationFrame(() => {
      if (!isPinnedToBottomRef.current || isUserTouchingRef.current) return;
      scrollChatToBottom(false);
    });
    return () => cancelAnimationFrame(raf);
  }, [open, tab, currentMessages.length, askLoading, streamingAnswer.length, scrollChatToBottom]);

  // Subscribe to SSE ask-stream delta events only while an AI Q&A request is in flight
  useEffect(() => {
    if (!askLoading || !tauriRuntime) return;
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    listen<{ streamId?: string; bookId?: string; delta?: string }>(
      'ai:ask-stream-delta',
      (event) => {
        if (cancelled || !mountedRef.current) return;
        const payload = event.payload;
        if (
          !payload ||
          !activeAskStreamIdRef.current ||
          payload.streamId !== activeAskStreamIdRef.current ||
          payload.bookId !== activeBookIdRef.current
        ) {
          return;
        }
        if (typeof payload.delta === 'string' && payload.delta.length > 0) {
          setStreamingAnswer((prev) => prev + payload.delta);
        }
      },
    )
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        // Ignore event subscription errors in non-standard hosts
      });
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, [askLoading, tauriRuntime]);

  // Subscribe to throttled SSE stream progress events only while a batch backfill is active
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
        if (!payload || payload.bookId !== activeBookIdRef.current) return;
        if (typeof payload.receivedChars === 'number' && Number.isFinite(payload.receivedChars)) {
          const key = String(payload.batchId ?? 'default');
          batchStreamMapRef.current.set(key, Math.max(0, Math.floor(payload.receivedChars)));
          let total = 0;
          for (const v of batchStreamMapRef.current.values()) {
            total += v;
          }
          setBatchStreamChars(total);
        }
      },
    )
      .then((fn) => {
        if (cancelled) {
          fn();
        } else {
          unlisten = fn;
        }
      })
      .catch(() => {
        // Ignore event subscription errors in non-standard hosts
      });
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, [isBatchActive, tauriRuntime]);

  // Fetch book memory when opened on 'memory' tab or when memorized chapters change (monotonic seq guard)
  const fetchMemory = useCallback(
    async (bookId: string, maxChapter: number) => {
      const seq = ++memorySeqRef.current;
      setMemoryLoading(true);
      setMemoryError(null);
      try {
        const res = await api.aiGetBookMemory(bookId, maxChapter);
        if (
          !mountedRef.current ||
          seq !== memorySeqRef.current ||
          activeBookIdRef.current !== bookId ||
          activeChapterIndexRef.current !== maxChapter
        ) {
          return;
        }
        setMemory(res);
      } catch (err) {
        if (
          !mountedRef.current ||
          seq !== memorySeqRef.current ||
          activeBookIdRef.current !== bookId ||
          activeChapterIndexRef.current !== maxChapter
        ) {
          return;
        }
        setMemoryError(getErrorText(err));
      } finally {
        if (
          mountedRef.current &&
          seq === memorySeqRef.current &&
          activeBookIdRef.current === bookId &&
          activeChapterIndexRef.current === maxChapter
        ) {
          setMemoryLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (!open || tab !== 'memory' || !activeBookId) return;
    void fetchMemory(activeBookId, activeChapterIndex);
    return () => {
      memorySeqRef.current += 1;
    };
  }, [open, tab, activeBookId, activeChapterIndex, memorizedKey, fetchMemory]);

  // --- Ask handlers ---
  const handleSendQuestion = useCallback(
    async (rawText: string) => {
      const question = rawText.trim();
      const targetBookId = activeBookIdRef.current;
      const targetChapter = activeChapterIndexRef.current;
      if (!targetBookId || !question || askLoading || needsConfig) return;

      const seq = ++askSeqRef.current;
      const history: AiChatTurn[] = (messagesByBook[targetBookId] ?? [])
        .filter((m) => m.maxChapterIndex <= targetChapter)
        .slice(-8)
        .map((m) => ({ role: m.role, content: m.content }));

      const userMsg: ChatMessage = {
        id: `u-${Date.now()}-${++msgCounterRef.current}`,
        role: 'user',
        content: question,
        maxChapterIndex: targetChapter,
      };

      const streamId = `ask-${Date.now()}-${++msgCounterRef.current}`;
      activeAskStreamIdRef.current = streamId;
      streamingAnswerRef.current = '';
      isPinnedToBottomRef.current = true;
      setShowScrollToBottom(false);
      setAskInput('');
      setAskError(null);
      setStreamingAnswer('');
      setAskLoading(true);
      setMessagesByBook((prev) => ({
        ...prev,
        [targetBookId]: [...(prev[targetBookId] ?? []), userMsg],
      }));
      requestAnimationFrame(() => {
        scrollChatToBottom(false);
      });

      try {
        const res = await api.aiAskBook(targetBookId, targetChapter, question, history, streamId);
        if (
          !mountedRef.current ||
          seq !== askSeqRef.current ||
          activeBookIdRef.current !== targetBookId
        ) {
          return;
        }
        const assistantMsg: ChatMessage = {
          id: `a-${Date.now()}-${++msgCounterRef.current}`,
          role: 'assistant',
          content: res.answer,
          maxChapterIndex: targetChapter,
          citations: res.citations,
          usedMemoryChapters: res.usedMemoryChapters,
        };
        setMessagesByBook((prev) => ({
          ...prev,
          [targetBookId]: [...(prev[targetBookId] ?? []), assistantMsg],
        }));
        void refreshAiUsage();
      } catch (err) {
        if (
          !mountedRef.current ||
          seq !== askSeqRef.current ||
          activeBookIdRef.current !== targetBookId
        ) {
          return;
        }
        setAskError(getErrorText(err));
      } finally {
        if (
          mountedRef.current &&
          seq === askSeqRef.current &&
          activeBookIdRef.current === targetBookId
        ) {
          activeAskStreamIdRef.current = null;
          streamingAnswerRef.current = '';
          setStreamingAnswer('');
          setAskLoading(false);
        }
      }
    },
    [askLoading, needsConfig, messagesByBook, refreshAiUsage, scrollChatToBottom],
  );

  const handleStopAsk = useCallback(() => {
    if (!askLoading) return;
    const sid = activeAskStreamIdRef.current;
    const targetBookId = activeBookIdRef.current;
    const targetChapter = activeChapterIndexRef.current;
    const partial = stripStreamingThinkTags(streamingAnswerRef.current);

    askSeqRef.current += 1;
    activeAskStreamIdRef.current = null;
    streamingAnswerRef.current = '';
    setStreamingAnswer('');
    setAskLoading(false);
    setAskError(null);

    if (sid) {
      void api.aiCancelAskStream(sid).catch(() => undefined);
    }

    if (targetBookId && partial.length > 0) {
      const partialMsg: ChatMessage = {
        id: `a-${Date.now()}-${++msgCounterRef.current}`,
        role: 'assistant',
        content: `${partial}\n\n*（已手动停止生成）*`,
        maxChapterIndex: targetChapter,
      };
      setMessagesByBook((prev) => ({
        ...prev,
        [targetBookId]: [...(prev[targetBookId] ?? []), partialMsg],
      }));
    } else {
      notify('已停止本次 AI 回复', 'info');
    }
  }, [askLoading, notify]);

  const handleClearChat = () => {
    if (!activeBookId || askLoading) return;
    askSeqRef.current += 1;
    activeAskStreamIdRef.current = null;
    streamingAnswerRef.current = '';
    setStreamingAnswer('');
    setAskError(null);
    isPinnedToBottomRef.current = true;
    setShowScrollToBottom(false);
    setMessagesByBook((prev) => ({
      ...prev,
      [activeBookId]: [],
    }));
  };

  const handleClearChatClick = () => {
    if (!confirmClearChat) {
      setConfirmClearChat(true);
      return;
    }
    setConfirmClearChat(false);
    handleClearChat();
  };

  // --- Memory handlers ---
  const handleMemorizeCurrent = async () => {
    const targetBookId = activeBookIdRef.current;
    const targetChapter = activeChapterIndexRef.current;
    if (!targetBookId || isMemoryBusy || needsConfig) return;
    const seq = ++memorizeOneSeqRef.current;
    const wasAlreadyMemorized = memorizedSet.has(targetChapter);
    setSingleSyncing(true);
    setMemoryError(null);
    try {
      const res = await syncBookMemory(targetBookId, [targetChapter], {
        force: wasAlreadyMemorized,
      });
      if (
        !mountedRef.current ||
        seq !== memorizeOneSeqRef.current ||
        activeBookIdRef.current !== targetBookId
      ) {
        return;
      }
      // For newly memorized chapters, store updates memorizedChaptersByBook which triggers reactive fetchMemory.
      // Only refetch explicitly when forcing a rerun on an already-memorized chapter (index key unchanged).
      if (res && wasAlreadyMemorized) {
        void fetchMemory(targetBookId, activeChapterIndexRef.current);
      }
    } finally {
      if (
        mountedRef.current &&
        seq === memorizeOneSeqRef.current &&
        activeBookIdRef.current === targetBookId
      ) {
        setSingleSyncing(false);
      }
    }
  };

  const handleRerunChapter = async (chapterIndex: number) => {
    const targetBookId = activeBookIdRef.current;
    if (!targetBookId || isMemoryBusy || needsConfig) return;
    const seq = ++rerunSeqRef.current;
    setRerunningChapter(chapterIndex);
    setMemoryError(null);
    try {
      const res = await syncBookMemory(targetBookId, [chapterIndex], { force: true });
      if (
        !mountedRef.current ||
        seq !== rerunSeqRef.current ||
        activeBookIdRef.current !== targetBookId
      ) {
        return;
      }
      if (res) {
        void fetchMemory(targetBookId, activeChapterIndexRef.current);
      }
    } finally {
      if (
        mountedRef.current &&
        seq === rerunSeqRef.current &&
        activeBookIdRef.current === targetBookId
      ) {
        setRerunningChapter(null);
      }
    }
  };

  const handleStopBatch = () => {
    if (!batchStats || cancelBatchRef.current) return;
    cancelBatchRef.current = true;
    setStoppingBatch(true);
    notify('正在等待当前并发批次完成后停止…', 'info');
  };

  const runBatchFill = async (targets: number[], fetchUncached: boolean) => {
    const targetBookId = activeBookIdRef.current;
    if (!targetBookId || isMemoryBusy || needsConfig || targets.length === 0) {
      return;
    }

    const uniqueTargets = Array.from(
      new Set(targets.filter((idx) => Number.isInteger(idx) && idx >= 0)),
    ).sort((a, b) => a - b);
    if (uniqueTargets.length === 0) return;

    const runId = ++batchRunIdRef.current;
    const chunks: number[][] = [];
    for (let i = 0; i < uniqueTargets.length; i += BATCH_CHUNK_SIZE) {
      chunks.push(uniqueTargets.slice(i, i + BATCH_CHUNK_SIZE));
    }

    setBackfillPickerOpen(false);
    setConfirmClear(false);
    setMemoryError(null);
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
      activeBookIdRef.current === targetBookId;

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
          if (!isStillActive() || cancelBatchRef.current || abortNewDispatch) {
            return;
          }
          const idx = nextChunkIdx++;
          if (idx >= chunks.length) {
            return;
          }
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
          if (!isStillActive()) {
            return;
          }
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
        if (cancelBatchRef.current) {
          notify(`已停止补齐，本次已保存 ${completed} 章记忆`, 'info');
        } else if (failed > 0) {
          if (completed > 0) {
            setMemoryError(
              `已完成 ${completed} 章，但有 ${failed} 批失败：${lastBatchError || '请检查 AI 网关或网络后重试'}`,
            );
          } else {
            setMemoryError(
              `批量补齐中断：${lastBatchError || '请检查 AI 网关或网络后重试'}`,
            );
          }
        } else if (completed === 0 && skipped > 0) {
          setMemoryError(
            `所选 ${skipped} 章未缓存到本地或抓取失败，未能生成记忆，请检查书源或网络`,
          );
        } else if (completed > 0 && skipped > 0) {
          notify(`已补齐 ${completed} 章记忆（跳过 ${skipped} 章抓取失败）`, 'info');
        } else if (completed > 0) {
          notify(`已补齐 ${completed} 章记忆`, 'success');
        } else {
          notify('所选章节均已记忆或无待处理内容', 'info');
        }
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

  const handleConfirmClearMemory = async () => {
    const targetBookId = activeBookIdRef.current;
    if (!targetBookId || isMemoryBusy) return;
    const seq = ++clearSeqRef.current;
    setClearingMemory(true);
    setMemoryError(null);
    try {
      const ok = await clearBookMemory(targetBookId);
      if (
        !mountedRef.current ||
        seq !== clearSeqRef.current ||
        activeBookIdRef.current !== targetBookId
      ) {
        return;
      }
      if (!ok) {
        setMemoryError('清空记忆失败，原记忆已保留，请稍后重试');
        return;
      }
      const prefix = `${targetBookId}:`;
      setSummaryByKey((prev) => omitKeysWithPrefix(prev, prefix));
      setRecapByKey((prev) => omitKeysWithPrefix(prev, prefix));
      setRefineNoteByKey((prev) => omitKeysWithPrefix(prev, prefix));
      setConfirmClear(false);
      setMemory(null);
    } catch (err) {
      if (
        !mountedRef.current ||
        seq !== clearSeqRef.current ||
        activeBookIdRef.current !== targetBookId
      ) {
        return;
      }
      setMemoryError(getErrorText(err));
    } finally {
      if (
        mountedRef.current &&
        seq === clearSeqRef.current &&
        activeBookIdRef.current === targetBookId
      ) {
        setClearingMemory(false);
      }
    }
  };

  // --- Tools handlers ---
  const handleSummarizeChapter = async (force: boolean) => {
    const targetBookId = activeBookIdRef.current;
    const targetChapter = activeChapterIndexRef.current;
    if (!targetBookId || summaryLoading) return;
    if (needsConfig && (force || !memorizedSet.has(targetChapter))) return;

    const seq = ++summarySeqRef.current;
    const key = `${targetBookId}:${targetChapter}`;
    setSummaryLoading(true);
    setSummaryError(null);
    try {
      const res = await api.aiSummarizeChapter(targetBookId, targetChapter, force);
      if (
        !mountedRef.current ||
        seq !== summarySeqRef.current ||
        activeBookIdRef.current !== targetBookId ||
        activeChapterIndexRef.current !== targetChapter
      ) {
        return;
      }
      setSummaryByKey((prev) => ({ ...prev, [key]: res }));
      void refreshBookMemoryIndex(targetBookId);
      void refreshAiUsage();
    } catch (err) {
      if (
        !mountedRef.current ||
        seq !== summarySeqRef.current ||
        activeBookIdRef.current !== targetBookId ||
        activeChapterIndexRef.current !== targetChapter
      ) {
        return;
      }
      setSummaryError(getErrorText(err));
    } finally {
      if (
        mountedRef.current &&
        seq === summarySeqRef.current &&
        activeBookIdRef.current === targetBookId &&
        activeChapterIndexRef.current === targetChapter
      ) {
        setSummaryLoading(false);
      }
    }
  };

  const handleRecapRecent = async () => {
    const targetBookId = activeBookIdRef.current;
    const targetChapter = activeChapterIndexRef.current;
    if (!targetBookId || recapLoading || needsConfig) return;

    const seq = ++recapSeqRef.current;
    const key = `${targetBookId}:${targetChapter}`;
    setRecapLoading(true);
    setRecapError(null);
    try {
      const res = await api.aiRecapRecent(targetBookId, targetChapter, recapCount);
      if (
        !mountedRef.current ||
        seq !== recapSeqRef.current ||
        activeBookIdRef.current !== targetBookId ||
        activeChapterIndexRef.current !== targetChapter
      ) {
        return;
      }
      setRecapByKey((prev) => ({ ...prev, [key]: res }));
      void refreshAiUsage();
    } catch (err) {
      if (
        !mountedRef.current ||
        seq !== recapSeqRef.current ||
        activeBookIdRef.current !== targetBookId ||
        activeChapterIndexRef.current !== targetChapter
      ) {
        return;
      }
      setRecapError(getErrorText(err));
    } finally {
      if (
        mountedRef.current &&
        seq === recapSeqRef.current &&
        activeBookIdRef.current === targetBookId &&
        activeChapterIndexRef.current === targetChapter
      ) {
        setRecapLoading(false);
      }
    }
  };

  const handleRefineChapter = async () => {
    const targetBookId = activeBookIdRef.current;
    const targetChapter = activeChapterIndexRef.current;
    if (!targetBookId || refineLoading || needsConfig) return;

    const seq = ++refineSeqRef.current;
    const key = `${targetBookId}:${targetChapter}`;
    setRefineLoading(true);
    setRefineError(null);
    try {
      const res = await api.aiRefineChapter(targetBookId, targetChapter);
      if (
        !mountedRef.current ||
        seq !== refineSeqRef.current ||
        activeBookIdRef.current !== targetBookId ||
        activeChapterIndexRef.current !== targetChapter
      ) {
        return;
      }
      applyRefinedChapter(res.chapter);
      setRefineNoteByKey((prev) => ({
        ...prev,
        [key]: `已精修并写入本地缓存（共 ${res.chapter.paragraphs.length} 段）`,
      }));
      void refreshAiUsage();
      notify('本章 AI 精修已写回本地缓存', 'success');
    } catch (err) {
      if (
        !mountedRef.current ||
        seq !== refineSeqRef.current ||
        activeBookIdRef.current !== targetBookId ||
        activeChapterIndexRef.current !== targetChapter
      ) {
        return;
      }
      setRefineError(getErrorText(err));
    } finally {
      if (
        mountedRef.current &&
        seq === refineSeqRef.current &&
        activeBookIdRef.current === targetBookId &&
        activeChapterIndexRef.current === targetChapter
      ) {
        setRefineLoading(false);
      }
    }
  };

  const handleJumpToChapter = (chapterIndex: number) => {
    if (onJumpToChapter) {
      onJumpToChapter(chapterIndex);
      return;
    }
    void loadChapter(chapterIndex, false, 0);
    onClose();
  };

  if (!open) return null;

  const subtleCardBg = theme.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.035)';
  const subtleBtnBg = theme.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.055)';
  const errorBoxStyle: React.CSSProperties = {
    backgroundColor: theme.isDark ? 'rgba(239,68,68,0.12)' : 'rgba(239,68,68,0.08)',
    borderColor: theme.isDark ? 'rgba(239,68,68,0.35)' : 'rgba(239,68,68,0.28)',
    color: theme.isDark ? '#FCA5A5' : '#B91C1C',
  };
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
  const todayTokens = aiUsage ? aiUsage.todayPromptTokens + aiUsage.todayCompletionTokens : 0;

  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/45 transition-opacity"
        onPointerDown={() => {
          backdropPointerDownRef.current = true;
        }}
        onClick={() => {
          if (backdropPointerDownRef.current) {
            backdropPointerDownRef.current = false;
            onClose();
          }
        }}
      />

      {/* Sheet */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label="AI 伴读"
        onPointerDown={() => {
          backdropPointerDownRef.current = false;
        }}
        className="relative w-full h-[80dvh] max-h-[86dvh] rounded-t-2xl border-t shadow-2xl flex flex-col overflow-hidden safe-pb"
        style={{
          backgroundColor: theme.surface,
          color: theme.text,
          borderColor: theme.border,
          animation: 'slideUpSheet 220ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      >
        {/* Drag Handle */}
        <div className="flex justify-center pt-2.5 pb-1 shrink-0">
          <div className="w-9 h-1 rounded-full opacity-35" style={{ backgroundColor: theme.text }} />
        </div>

        {/* Header */}
        <div
          className="px-4 pb-2 pt-0.5 flex items-center justify-between gap-2 shrink-0"
        >
          <div className="min-w-0 flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1.5 font-semibold text-sm shrink-0">
              <Sparkles className="w-4 h-4 shrink-0" style={{ color: theme.accent }} />
              <span>AI 伴读</span>
            </span>
            {!tauriRuntime && (
              <span
                className="text-[10px] leading-none px-1.5 py-1 rounded-full border font-medium whitespace-nowrap"
                style={amberBadgeStyle}
              >
                预览模拟模式
              </span>
            )}
            {aiUsage && (
              <span
                className="text-[10px] leading-none tabular-nums whitespace-nowrap"
                style={{ color: theme.secondary }}
              >
                今日 {formatTokenCount(todayTokens)}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭 AI 伴读"
            className="min-w-[40px] min-h-[40px] -mr-2 rounded-full flex items-center justify-center opacity-75 active:opacity-100 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Unconfigured Gateway Banner (Tauri only) */}
        {needsConfig && (
          <div className="px-4 pb-2.5 shrink-0">
            <div
              className="rounded-xl border px-3 py-2.5 flex items-center justify-between gap-2.5"
              style={amberBadgeStyle}
            >
              <div className="min-w-0 flex-1 text-[11px] leading-snug">
                尚未配置 AI 网关，配置 API 地址与密钥后即可启用问答、记忆与精修功能。
              </div>
              <button
                type="button"
                onClick={() => onOpenAiSettings?.()}
                className="shrink-0 min-h-[40px] px-3 rounded-xl text-[11px] font-semibold text-white whitespace-nowrap active:opacity-85 transition-opacity"
                style={{ backgroundColor: theme.accent }}
              >
                前往 AI 网关设置
              </button>
            </div>
          </div>
        )}

        {/* Segmented Tabs */}
        <div className="px-4 pb-2.5 border-b shrink-0" style={{ borderColor: theme.border }}>
          <div
            className="grid grid-cols-3 p-1 rounded-xl gap-1"
            style={{ backgroundColor: subtleCardBg }}
          >
            {(
              [
                { id: 'ask', label: '伴读问答', icon: MessageSquare },
                { id: 'memory', label: '记忆库', icon: BookOpen },
                { id: 'tools', label: '本章工具', icon: Wand2 },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className="min-h-[40px] px-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1 transition-all whitespace-nowrap"
                  style={{
                    backgroundColor: active ? theme.surface : 'transparent',
                    color: active ? theme.accent : theme.secondary,
                    boxShadow: active ? '0 1px 4px rgba(0,0,0,0.12)' : undefined,
                  }}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* No active book fallback */}
        {!activeBookId ? (
          <div
            className="flex-1 flex flex-col items-center justify-center px-6 text-center text-xs gap-2"
            style={{ color: theme.secondary }}
          >
            <BookOpen className="w-7 h-7 opacity-40" />
            <span>请先打开一本书籍再使用 AI 伴读</span>
          </div>
        ) : tab === 'ask' ? (
          /* ================= ASK TAB ================= */
          <div className="flex-1 min-h-0 flex flex-col relative">
            {/* Scrollable thread */}
            <div
              ref={chatScrollRef}
              onScroll={handleChatScroll}
              onTouchStart={() => {
                isUserTouchingRef.current = true;
              }}
              onTouchEnd={() => {
                isUserTouchingRef.current = false;
              }}
              onTouchCancel={() => {
                isUserTouchingRef.current = false;
              }}
              onPointerDown={() => {
                isUserTouchingRef.current = true;
              }}
              onPointerUp={() => {
                isUserTouchingRef.current = false;
              }}
              onPointerCancel={() => {
                isUserTouchingRef.current = false;
              }}
              className="flex-1 min-h-0 overflow-y-auto overscroll-contain no-scrollbar px-4 py-3 space-y-3"
            >
              {/* Anti-spoiler & Memory count badges */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-full border text-[11px] leading-none font-medium"
                  style={emeraldBadgeStyle}
                >
                  <ShieldCheck className="w-3 h-3 shrink-0" />
                  防剧透 · 仅检索第 1~{activeChapterIndex + 1} 章
                </span>
                <span
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-full border text-[11px] leading-none tabular-nums"
                  style={{
                    backgroundColor: subtleCardBg,
                    borderColor: theme.border,
                    color: theme.secondary,
                  }}
                >
                  <Sparkles className="w-3 h-3 shrink-0" />
                  已记忆 {progress.memorizedToDate} 章
                </span>
              </div>

              {hiddenSpoilerMessagesCount > 0 && (
                <div
                  className="rounded-lg px-2.5 py-1.5 text-[11px] flex items-center gap-1.5 border"
                  style={{
                    backgroundColor: subtleCardBg,
                    borderColor: theme.border,
                    color: theme.secondary,
                  }}
                >
                  <ShieldCheck className="w-3.5 h-3.5 shrink-0" style={{ color: theme.accent }} />
                  <span>已隐藏高于当前阅读进度的历史问答，防止剧透</span>
                </div>
              )}

              {/* Quick prompt pills */}
              <div className="flex flex-wrap gap-1.5">
                {QUICK_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={askLoading || needsConfig}
                    onClick={() => void handleSendQuestion(prompt)}
                    className="min-h-[40px] px-3 rounded-full border text-xs font-medium active:opacity-75 disabled:opacity-45 transition-opacity"
                    style={{
                      backgroundColor: subtleCardBg,
                      borderColor: theme.border,
                      color: theme.text,
                    }}
                  >
                    {prompt}
                  </button>
                ))}
              </div>

              {/* Empty state */}
              {currentMessages.length === 0 && !askLoading && (
                <div
                  className="py-8 px-2 text-center text-xs leading-relaxed space-y-1"
                  style={{ color: theme.secondary }}
                >
                  <div className="font-medium" style={{ color: theme.text }}>
                    《{activeBook?.title ?? '当前书籍'}》伴读助手
                  </div>
                  <div>只读取第 1~{activeChapterIndex + 1} 章与已记忆内容，绝不提前剧透。</div>
                </div>
              )}

              {/* Messages */}
              {currentMessages.map((msg) => (
                <div
                  key={msg.id}
                  className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed break-words border ${
                      msg.role === 'user' ? 'whitespace-pre-wrap' : ''
                    }`}
                    style={
                      msg.role === 'user'
                        ? {
                            backgroundColor: theme.accent,
                            borderColor: theme.accent,
                            color: '#FFFFFF',
                          }
                        : {
                            backgroundColor: subtleCardBg,
                            borderColor: theme.border,
                            color: theme.text,
                          }
                    }
                  >
                    {msg.role === 'assistant' ? (
                      <SimpleMarkdown content={msg.content} theme={theme} />
                    ) : (
                      msg.content
                    )}
                    {msg.role === 'assistant' &&
                      typeof msg.usedMemoryChapters === 'number' &&
                      msg.usedMemoryChapters > 0 && (
                        <div
                          className="mt-2 pt-1.5 border-t text-[10px] tabular-nums"
                          style={{ borderColor: theme.border, color: theme.secondary }}
                        >
                          已结合 {msg.usedMemoryChapters} 章剧情记忆
                        </div>
                      )}
                  </div>

                  {/* Compact horizontal citation chips (opens standalone read-only preview page) */}
                  {(() => {
                    const visibleCitations =
                      msg.role === 'assistant' && msg.citations
                        ? msg.citations.filter((c) => c.chapterIndex <= activeChapterIndex)
                        : [];
                    if (visibleCitations.length === 0) return null;
                    return (
                      <div className="mt-1.5 w-full max-w-[96%] flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
                        <span
                          className="shrink-0 text-[10px] font-medium whitespace-nowrap"
                          style={{ color: theme.secondary }}
                        >
                          引用({visibleCitations.length})
                        </span>
                        {visibleCitations.map((c, idx) => (
                          <button
                            key={`${msg.id}-c-${c.chapterIndex}-${idx}`}
                            type="button"
                            onClick={() =>
                              setCitationPreview({ citations: visibleCitations, index: idx })
                            }
                            className="shrink-0 h-7 px-2.5 rounded-full border inline-flex items-center gap-1 text-[11px] active:opacity-75 transition-opacity whitespace-nowrap"
                            style={{
                              backgroundColor: theme.isDark
                                ? 'rgba(255,255,255,0.04)'
                                : 'rgba(0,0,0,0.03)',
                              borderColor: theme.border,
                              color: theme.text,
                            }}
                          >
                            <span
                              className="font-semibold tabular-nums shrink-0"
                              style={{ color: theme.accent }}
                            >
                              第{c.chapterIndex + 1}章
                            </span>
                            <span
                              className="max-w-[120px] truncate"
                              style={{ color: theme.secondary }}
                            >
                              {c.chapterTitle}
                            </span>
                          </button>
                        ))}
                      </div>
                    );
                  })()}
                </div>
              ))}

              {/* Streaming assistant bubble or initial thinking spinner */}
              {askLoading && (() => {
                const visibleStreaming = stripStreamingThinkTags(streamingAnswer);
                if (visibleStreaming.length > 0) {
                  return (
                    <div className="flex items-start">
                      <div
                        className="max-w-[90%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed break-words border"
                        style={{
                          backgroundColor: subtleCardBg,
                          borderColor: theme.border,
                          color: theme.text,
                        }}
                      >
                        <SimpleMarkdown content={visibleStreaming} theme={theme} streaming />
                      </div>
                    </div>
                  );
                }
                return (
                  <div className="flex items-start">
                    <div
                      className="rounded-2xl px-3.5 py-2.5 border flex items-center gap-2 text-xs"
                      style={{
                        backgroundColor: subtleCardBg,
                        borderColor: theme.border,
                        color: theme.secondary,
                      }}
                    >
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" style={{ color: theme.accent }} />
                      <span>正在结合已读章节思考…</span>
                    </div>
                  </div>
                );
              })()}

              <div ref={chatEndRef} />
            </div>

            {/* Floating scroll-to-bottom pill when user scrolled up */}
            {showScrollToBottom && (
              <div className="pointer-events-none absolute right-4 bottom-[68px] z-10">
                <button
                  type="button"
                  onClick={() => {
                    isPinnedToBottomRef.current = true;
                    setShowScrollToBottom(false);
                    scrollChatToBottom(true);
                  }}
                  className="pointer-events-auto h-8 px-3 rounded-full border shadow-md inline-flex items-center gap-1 text-[11px] font-semibold active:scale-95 transition-transform"
                  style={{
                    backgroundColor: theme.surface,
                    borderColor: askLoading ? theme.accent : theme.border,
                    color: askLoading ? theme.accent : theme.text,
                  }}
                >
                  <ArrowDown className="w-3.5 h-3.5 shrink-0" />
                  <span>{askLoading ? '有新回复' : '回到底部'}</span>
                </button>
              </div>
            )}

            {/* Inline error above input */}
            {askError && (
              <div className="px-4 pb-2 shrink-0">
                <div
                  className="rounded-xl border px-3 py-2 text-xs flex items-start gap-2"
                  style={errorBoxStyle}
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span className="flex-1 min-w-0 break-words">{askError}</span>
                  {lastUserMessage && (
                    <button
                      type="button"
                      onClick={() => void handleSendQuestion(lastUserMessage.content)}
                      disabled={askLoading}
                      className="shrink-0 self-center min-h-[32px] px-2.5 rounded-lg text-xs font-semibold border active:opacity-80 disabled:opacity-40"
                      style={{ borderColor: theme.border, backgroundColor: theme.surface, color: theme.text }}
                    >
                      重试
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setAskError(null)}
                    aria-label="关闭错误提示"
                    className="shrink-0 -my-1.5 -mr-1.5 min-w-[32px] min-h-[32px] inline-flex items-center justify-center rounded-full opacity-75 active:opacity-100"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* Sticky bottom input bar */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSendQuestion(askInput);
              }}
              className="px-3 py-2.5 border-t flex items-center gap-1.5 shrink-0"
              style={{ borderColor: theme.border, backgroundColor: theme.surface }}
            >
              <button
                type="button"
                onClick={handleClearChatClick}
                disabled={currentMessages.length === 0 || askLoading}
                aria-label={confirmClearChat ? '再次点击确认清空对话' : '清空对话'}
                title={confirmClearChat ? '再次点击确认清空对话' : undefined}
                className="min-w-[40px] min-h-[40px] rounded-xl flex items-center justify-center shrink-0 active:opacity-75 disabled:opacity-35 transition-opacity"
                style={
                  confirmClearChat
                    ? { backgroundColor: '#DC2626', color: '#FFFFFF' }
                    : { backgroundColor: subtleBtnBg, color: theme.secondary }
                }
              >
                <Trash2 className="w-4 h-4" />
              </button>
              <input
                type="text"
                value={askInput}
                onChange={(e) => setAskInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void handleSendQuestion(askInput);
                  }
                }}
                disabled={needsConfig}
                placeholder={needsConfig ? '请先配置 AI 网关' : '问剧情、人物、伏笔…'}
                enterKeyHint="send"
                className="flex-1 min-w-0 min-h-[40px] px-3 rounded-xl border text-sm outline-none disabled:opacity-50"
                style={{
                  backgroundColor: subtleCardBg,
                  borderColor: theme.border,
                  color: theme.text,
                }}
              />
              {askLoading ? (
                <button
                  type="button"
                  onClick={handleStopAsk}
                  aria-label="停止生成"
                  className="min-w-[44px] min-h-[40px] px-3 rounded-xl text-white flex items-center justify-center gap-1 shrink-0 active:opacity-85 transition-opacity"
                  style={{ backgroundColor: '#DC2626' }}
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!askInput.trim() || needsConfig}
                  aria-label="发送问题"
                  className="min-w-[44px] min-h-[40px] px-3 rounded-xl text-white flex items-center justify-center shrink-0 active:opacity-85 disabled:opacity-40 transition-opacity"
                  style={{ backgroundColor: theme.accent }}
                >
                  <Send className="w-4 h-4" />
                </button>
              )}
            </form>
          </div>
        ) : tab === 'memory' ? (
          /* ================= MEMORY TAB ================= */
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain no-scrollbar px-4 py-3 space-y-3">
            {/* Progress Card */}
            <div
              className="rounded-2xl p-3.5 border space-y-2.5"
              style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold tabular-nums">
                  已记忆 {progress.memorizedToDate} / {progress.totalToDate} 章
                </span>
                <span
                  className="text-[11px] font-medium px-2 py-0.5 rounded-full border whitespace-nowrap"
                  style={
                    progress.missingChapters.length === 0
                      ? emeraldBadgeStyle
                      : amberBadgeStyle
                  }
                >
                  {progress.missingChapters.length === 0
                    ? '已全部覆盖'
                    : `缺 ${progress.missingChapters.length} 章`}
                </span>
              </div>

              <div
                className="w-full h-2 rounded-full overflow-hidden"
                style={{
                  backgroundColor: theme.isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.08)',
                }}
              >
                <div
                  className="h-full rounded-full transition-[width] duration-300"
                  style={{
                    width: `${progress.pct}%`,
                    backgroundColor:
                      progress.missingChapters.length === 0 ? '#10B981' : theme.accent,
                  }}
                />
              </div>

              <div
                className="flex items-center justify-between gap-2 text-[10px]"
                style={{ color: theme.secondary }}
              >
                <span className="truncate min-w-0">
                  记忆模型：{memoryModelLabel || '默认'}
                </span>
                <span className="shrink-0 tabular-nums">{progress.pct}%</span>
              </div>

              {progress.missingChapters.length > 0 && uncachedMissingChapters.length > 0 && (
                <div
                  className="text-[10px] leading-snug tabular-nums"
                  style={{ color: theme.secondary }}
                >
                  已缓存待补 {cachedMissingChapters.length} 章 · 未缓存{' '}
                  {uncachedMissingChapters.length} 章
                </div>
              )}

              {/* Action buttons */}
              <div className="flex flex-wrap gap-2 pt-0.5">
                <button
                  type="button"
                  disabled={isMemoryBusy || needsConfig}
                  onClick={() => {
                    setBackfillPickerOpen(false);
                    void handleMemorizeCurrent();
                  }}
                  className="min-h-[40px] px-3 rounded-xl text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 active:opacity-85 disabled:opacity-45 transition-opacity"
                  style={{ backgroundColor: theme.accent }}
                >
                  {singleSyncing || isCurrentMemorizing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>记忆当前章</span>
                </button>

                {batchStats ? (
                  <button
                    type="button"
                    disabled={stoppingBatch}
                    onClick={handleStopBatch}
                    className="min-h-[40px] px-3 rounded-xl text-xs font-semibold border text-white inline-flex items-center justify-center gap-1.5 active:opacity-85 disabled:opacity-55 transition-opacity"
                    style={{
                      backgroundColor: '#DC2626',
                      borderColor: '#DC2626',
                    }}
                  >
                    {stoppingBatch ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    ) : (
                      <Square className="w-3 h-3 shrink-0 fill-current" />
                    )}
                    <span>{stoppingBatch ? '正在停止…' : '停止补齐'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={progress.missingChapters.length === 0 || isMemoryBusy || needsConfig}
                    onClick={() => {
                      setConfirmClear(false);
                      setBackfillPickerOpen((v) => !v);
                    }}
                    className="min-h-[40px] px-3 rounded-xl text-xs font-semibold border inline-flex items-center justify-center gap-1.5 active:opacity-75 disabled:opacity-45 transition-opacity"
                    style={{
                      backgroundColor: isBackfillPickerVisible ? subtleBtnBg : theme.surface,
                      borderColor: isBackfillPickerVisible ? theme.accent : theme.border,
                      color: isBackfillPickerVisible ? theme.accent : theme.text,
                    }}
                  >
                    <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                    <span>一键补齐漏章</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={isMemoryBusy || (memoryCount === 0 && chapterEntries.length === 0)}
                  onClick={() => {
                    setBackfillPickerOpen(false);
                    setConfirmClear((v) => !v);
                  }}
                  className="min-h-[40px] px-3 rounded-xl text-xs font-medium border inline-flex items-center justify-center gap-1 active:opacity-75 disabled:opacity-40 transition-opacity"
                  style={{
                    backgroundColor: theme.surface,
                    borderColor: theme.border,
                    color: theme.isDark ? '#FCA5A5' : '#DC2626',
                  }}
                >
                  <Trash2 className="w-3.5 h-3.5 shrink-0" />
                  <span>清空记忆</span>
                </button>
              </div>

              {/* Active batch progress banner */}
              {batchStats && (
                <div
                  className="rounded-xl border px-3 py-2 flex items-center justify-between gap-2"
                  style={{
                    backgroundColor: theme.surface,
                    borderColor: theme.border,
                  }}
                >
                  <div className="min-w-0 flex-1 flex items-center gap-2 text-[11px] leading-snug tabular-nums">
                    <Loader2
                      className="w-3.5 h-3.5 animate-spin shrink-0"
                      style={{ color: theme.accent }}
                    />
                    <span className="min-w-0 break-words">
                      {stoppingBatch
                        ? '正在等待当前并发批次完成后停止…'
                        : `${backfillModeLabel || (batchStats.willFetchOnline ? '抓取并记忆' : '正在补齐')} ${batchStats.done}/${batchStats.total} 批（并发 ${batchStats.inFlight} 路）· 已新增 ${batchStats.completed} 章${batchStreamChars > 0 ? ` · 流式接收 ${batchStreamChars} 字` : ''}`}
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={stoppingBatch}
                    onClick={handleStopBatch}
                    className="shrink-0 min-h-[40px] px-3 rounded-lg text-xs font-semibold text-white active:opacity-85 disabled:opacity-55 transition-opacity"
                    style={{ backgroundColor: '#DC2626' }}
                  >
                    {stoppingBatch ? '停止中' : '停止'}
                  </button>
                </div>
              )}

              {/* Inline backfill strategy picker */}
              {isBackfillPickerVisible && (() => {
                const missing = progress.missingChapters;
                const recent20 = missing.length > 20 ? missing.slice(-20) : [];
                const recent20HasUncached =
                  !isLocalBook &&
                  recent20.some((idx) => chapterByIndex.get(idx)?.cached !== true);
                const recent50 = missing.length > 50 ? missing.slice(-50) : [];
                const recent50HasUncached =
                  !isLocalBook &&
                  recent50.some((idx) => chapterByIndex.get(idx)?.cached !== true);
                const allHasUncached = !isLocalBook && uncachedMissingChapters.length > 0;

                return (
                  <div
                    className="rounded-xl border p-2.5 space-y-2"
                    style={{
                      backgroundColor: theme.surface,
                      borderColor: theme.border,
                    }}
                  >
                    <div className="flex items-center justify-between gap-2 px-0.5">
                      <span className="text-[11px] font-semibold">选择补齐范围</span>
                      <button
                        type="button"
                        onClick={() => setBackfillPickerOpen(false)}
                        className="min-h-[36px] px-2 -my-1.5 -mr-1.5 rounded-lg text-[11px] font-medium active:opacity-70"
                        style={{ color: theme.secondary }}
                      >
                        收起
                      </button>
                    </div>

                    <div className="space-y-1.5">
                      {cachedMissingChapters.length > 0 && (
                        <button
                          type="button"
                          disabled={isMemoryBusy || needsConfig}
                          onClick={() => void runBatchFill(cachedMissingChapters, false)}
                          className="w-full min-h-[44px] px-3 py-2 rounded-xl border text-left active:opacity-75 disabled:opacity-45 transition-opacity"
                          style={{
                            backgroundColor: subtleCardBg,
                            borderColor: theme.border,
                          }}
                        >
                          <div className="text-xs font-semibold break-words">
                            仅补已缓存（{cachedMissingChapters.length} 章 · 0 爬网）
                          </div>
                          <div
                            className="text-[10px] leading-snug mt-0.5 break-words tabular-nums"
                            style={{ color: theme.secondary }}
                          >
                            约 {Math.ceil(cachedMissingChapters.length / BATCH_CHUNK_SIZE)} 批 AI 调用（最多 {BATCH_CONCURRENCY} 路并行），仅使用本地正文缓存
                          </div>
                        </button>
                      )}

                      {recent20.length > 0 && (
                        <button
                          type="button"
                          disabled={isMemoryBusy || needsConfig}
                          onClick={() => void runBatchFill(recent20, recent20HasUncached)}
                          className="w-full min-h-[44px] px-3 py-2 rounded-xl border text-left active:opacity-75 disabled:opacity-45 transition-opacity"
                          style={{
                            backgroundColor: subtleCardBg,
                            borderColor: theme.border,
                          }}
                        >
                          <div className="text-xs font-semibold break-words">补齐最近 20 章</div>
                          <div
                            className="text-[10px] leading-snug mt-0.5 break-words tabular-nums"
                            style={{ color: theme.secondary }}
                          >
                            约 {Math.ceil(recent20.length / BATCH_CHUNK_SIZE)} 批 AI 调用（最多 {BATCH_CONCURRENCY} 路并行）
                            {recent20HasUncached ? ' · 含自动抓取在线正文' : ''}
                          </div>
                        </button>
                      )}

                      {recent50.length > 0 && (
                        <button
                          type="button"
                          disabled={isMemoryBusy || needsConfig}
                          onClick={() => void runBatchFill(recent50, recent50HasUncached)}
                          className="w-full min-h-[44px] px-3 py-2 rounded-xl border text-left active:opacity-75 disabled:opacity-45 transition-opacity"
                          style={{
                            backgroundColor: subtleCardBg,
                            borderColor: theme.border,
                          }}
                        >
                          <div className="text-xs font-semibold break-words">补齐最近 50 章</div>
                          <div
                            className="text-[10px] leading-snug mt-0.5 break-words tabular-nums"
                            style={{ color: theme.secondary }}
                          >
                            约 {Math.ceil(recent50.length / BATCH_CHUNK_SIZE)} 批 AI 调用（最多 {BATCH_CONCURRENCY} 路并行）
                            {recent50HasUncached ? ' · 含自动抓取在线正文' : ''}
                          </div>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={isMemoryBusy || needsConfig}
                        onClick={() => void runBatchFill(missing, allHasUncached)}
                        className="w-full min-h-[44px] px-3 py-2 rounded-xl border text-left active:opacity-75 disabled:opacity-45 transition-opacity"
                        style={{
                          backgroundColor: subtleCardBg,
                          borderColor: theme.accent,
                        }}
                      >
                        <div
                          className="text-xs font-semibold break-words"
                          style={{ color: theme.accent }}
                        >
                          补齐全部漏章（{missing.length} 章）
                        </div>
                        <div
                          className="text-[10px] leading-snug mt-0.5 break-words tabular-nums"
                          style={{ color: theme.secondary }}
                        >
                          约 {Math.ceil(missing.length / BATCH_CHUNK_SIZE)} 批 AI 调用（最多 {BATCH_CONCURRENCY} 路并行）
                          {allHasUncached ? ' · 自动限速缓存正文' : ''}，支持随时停止
                        </div>
                      </button>
                    </div>
                  </div>
                );
              })()}

              {/* Inline confirm clear step */}
              {confirmClear && (
                <div
                  className="rounded-xl border p-2.5 flex flex-wrap items-center justify-between gap-2"
                  style={errorBoxStyle}
                >
                  <span className="text-[11px] leading-snug">
                    确定清空本书全部 AI 记忆？可随时重新生成。
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={clearingMemory}
                      onClick={() => setConfirmClear(false)}
                      className="min-h-[40px] px-3 rounded-lg text-xs font-medium border"
                      style={{
                        backgroundColor: theme.surface,
                        borderColor: theme.border,
                        color: theme.text,
                      }}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={clearingMemory}
                      onClick={() => void handleConfirmClearMemory()}
                      className="min-h-[40px] px-3 rounded-lg text-xs font-semibold text-white inline-flex items-center gap-1"
                      style={{ backgroundColor: '#DC2626' }}
                    >
                      {clearingMemory && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      确认清空
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Inline error */}
            {memoryError && (
              <div
                className="rounded-xl border px-3 py-2 text-xs flex items-start gap-2"
                style={errorBoxStyle}
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="flex-1 min-w-0 break-words">{memoryError}</span>
                <button
                  type="button"
                  onClick={() => setMemoryError(null)}
                  aria-label="关闭错误提示"
                  className="shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Memory sub-tabs */}
            <div
              className="grid grid-cols-3 p-1 rounded-xl gap-1"
              style={{ backgroundColor: subtleCardBg }}
            >
              {(
                [
                  { id: 'chapters', label: `已记忆章节 (${chapterEntries.length})` },
                  { id: 'characters', label: `人物志 (${characters.length})` },
                  { id: 'factions', label: `势力与伏笔 (${factions.length + clues.length})` },
                ] as const
              ).map((st) => {
                const active = memorySubTab === st.id;
                return (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => setMemorySubTab(st.id)}
                    className="min-h-[40px] px-1 rounded-lg text-[11px] font-medium whitespace-nowrap truncate transition-all"
                    style={{
                      backgroundColor: active ? theme.surface : 'transparent',
                      color: active ? theme.accent : theme.secondary,
                      boxShadow: active ? '0 1px 3px rgba(0,0,0,0.1)' : undefined,
                    }}
                  >
                    {st.label}
                  </button>
                );
              })}
            </div>

            {/* Sub-tab content */}
            {memoryLoading && !memory ? (
              <div
                className="py-10 flex flex-col items-center justify-center gap-2 text-xs"
                style={{ color: theme.secondary }}
              >
                <Loader2 className="w-5 h-5 animate-spin" style={{ color: theme.accent }} />
                <span>正在加载剧情记忆…</span>
              </div>
            ) : memorySubTab === 'chapters' ? (
              chapterEntries.length === 0 ? (
                <div
                  className="py-10 text-center text-xs leading-relaxed"
                  style={{ color: theme.secondary }}
                >
                  当前范围（第 1~{activeChapterIndex + 1} 章）暂无已记忆章节，点击「记忆当前章」开始构建。
                </div>
              ) : (
                <div className="space-y-2">
                  {chapterEntries.map((entry) => {
                    const isRerunning = rerunningChapter === entry.chapterIndex;
                    return (
                      <div
                        key={entry.chapterIndex}
                        className="rounded-xl p-3 border space-y-2"
                        style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-[13px] font-semibold truncate min-w-0 flex-1">
                            {entry.chapterTitle}
                          </span>
                          <span
                            className="text-[10px] shrink-0 tabular-nums px-1.5 py-0.5 rounded-full"
                            style={{ backgroundColor: subtleBtnBg, color: theme.secondary }}
                          >
                            第 {entry.chapterIndex + 1} 章
                          </span>
                        </div>
                        <p
                          className="text-xs leading-relaxed break-words"
                          style={{ color: theme.secondary }}
                        >
                          {entry.summary}
                        </p>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleJumpToChapter(entry.chapterIndex)}
                            className="min-h-[40px] px-3 rounded-lg text-xs font-medium border active:opacity-75 transition-opacity"
                            style={{
                              backgroundColor: theme.surface,
                              borderColor: theme.border,
                              color: theme.accent,
                            }}
                          >
                            跳回此章
                          </button>
                          <button
                            type="button"
                            disabled={isMemoryBusy || needsConfig}
                            onClick={() => void handleRerunChapter(entry.chapterIndex)}
                            className="min-h-[40px] px-3 rounded-lg text-xs font-medium border inline-flex items-center gap-1 active:opacity-75 disabled:opacity-45 transition-opacity"
                            style={{
                              backgroundColor: theme.surface,
                              borderColor: theme.border,
                              color: theme.text,
                            }}
                          >
                            <RefreshCw
                              className={`w-3 h-3 shrink-0 ${isRerunning ? 'animate-spin' : ''}`}
                            />
                            <span>重跑</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )
            ) : memorySubTab === 'characters' ? (
              characters.length === 0 ? (
                <div
                  className="py-10 text-center text-xs"
                  style={{ color: theme.secondary }}
                >
                  暂无已收录人物（随章节记忆自动抽取）
                </div>
              ) : (
                <div className="space-y-2">
                  {characters.map((ch, idx) => (
                    <div
                      key={`${ch.name}-${idx}`}
                      className="rounded-xl p-3 border space-y-1.5"
                      style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 text-[13px] font-semibold">
                            <Users className="w-3.5 h-3.5 shrink-0" style={{ color: theme.accent }} />
                            {ch.name}
                          </span>
                          {ch.status && (
                            <span
                              className="text-[10px] px-1.5 py-0.5 rounded-full border leading-none"
                              style={emeraldBadgeStyle}
                            >
                              {ch.status}
                            </span>
                          )}
                        </div>
                        <span
                          className="text-[10px] shrink-0 tabular-nums"
                          style={{ color: theme.secondary }}
                        >
                          {formatChapterSpan(ch.firstChapter, ch.lastChapter)}
                        </span>
                      </div>
                      {ch.aliases.length > 0 && (
                        <div className="text-[11px] break-words" style={{ color: theme.secondary }}>
                          别名：{ch.aliases.join('、')}
                        </div>
                      )}
                      {ch.role && (
                        <div className="text-xs leading-relaxed break-words" style={{ color: theme.text }}>
                          {ch.role}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )
            ) : factions.length === 0 && clues.length === 0 ? (
              <div
                className="py-10 text-center text-xs"
                style={{ color: theme.secondary }}
              >
                暂无已收录势力或伏笔（随章节记忆自动抽取）
              </div>
            ) : (
              <div className="space-y-4">
                {factions.length > 0 && (
                  <section className="space-y-2">
                    <div
                      className="text-xs font-semibold flex items-center gap-1.5"
                      style={{ color: theme.secondary }}
                    >
                      <Flag className="w-3.5 h-3.5 shrink-0" />
                      <span>势力 ({factions.length})</span>
                    </div>
                    {factions.map((f, idx) => (
                      <div
                        key={`${f.name}-${idx}`}
                        className="rounded-xl p-3 border space-y-1"
                        style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[13px] font-semibold truncate min-w-0">
                            {f.name}
                          </span>
                          <span
                            className="text-[10px] shrink-0 tabular-nums"
                            style={{ color: theme.secondary }}
                          >
                            最近：第 {f.lastChapter + 1} 章
                          </span>
                        </div>
                        {f.description && (
                          <p
                            className="text-xs leading-relaxed break-words"
                            style={{ color: theme.secondary }}
                          >
                            {f.description}
                          </p>
                        )}
                      </div>
                    ))}
                  </section>
                )}

                {clues.length > 0 && (
                  <section className="space-y-2">
                    <div
                      className="text-xs font-semibold flex items-center gap-1.5"
                      style={{ color: theme.secondary }}
                    >
                      <Sparkles className="w-3.5 h-3.5 shrink-0" />
                      <span>伏笔 ({clues.length})</span>
                    </div>
                    {clues.map((clue, idx) => (
                      <div
                        key={`${clue.title}-${idx}`}
                        className="rounded-xl p-3 border space-y-1.5"
                        style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1 flex flex-wrap items-center gap-1.5">
                            <span className="text-[13px] font-semibold break-words">
                              {clue.title}
                            </span>
                            {clue.status && (
                              <span
                                className="text-[10px] px-1.5 py-0.5 rounded-full border leading-none whitespace-nowrap"
                                style={
                                  isResolvedStatus(clue.status)
                                    ? emeraldBadgeStyle
                                    : amberBadgeStyle
                                }
                              >
                                {clue.status}
                              </span>
                            )}
                          </div>
                          <span
                            className="text-[10px] shrink-0 tabular-nums"
                            style={{ color: theme.secondary }}
                          >
                            {formatChapterSpan(clue.firstChapter, clue.lastChapter)}
                          </span>
                        </div>
                        {clue.detail && (
                          <p
                            className="text-xs leading-relaxed break-words"
                            style={{ color: theme.secondary }}
                          >
                            {clue.detail}
                          </p>
                        )}
                      </div>
                    ))}
                  </section>
                )}
              </div>
            )}
          </div>
        ) : (
          /* ================= TOOLS TAB ================= */
          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain no-scrollbar px-4 py-3 space-y-3">
            <div className="text-[11px] truncate" style={{ color: theme.secondary }}>
              当前章节：{currentChapterTitle}
            </div>

            {/* Card 1: 总结本章 */}
            <div
              className="rounded-2xl p-3.5 border space-y-2.5"
              style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold">总结本章</span>
                {currentSummary?.fromCache && (
                  <span
                    className="text-[10px] px-2 py-0.5 rounded-full border font-medium whitespace-nowrap"
                    style={emeraldBadgeStyle}
                  >
                    本地缓存 · 0 Token
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={summaryLoading || (needsConfig && !isCurrentMemorized)}
                  onClick={() => void handleSummarizeChapter(false)}
                  className="min-h-[40px] px-3.5 rounded-xl text-xs font-semibold text-white inline-flex items-center gap-1.5 active:opacity-85 disabled:opacity-45 transition-opacity"
                  style={{ backgroundColor: theme.accent }}
                >
                  {summaryLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>{summaryLoading ? '正在总结…' : '总结本章'}</span>
                </button>

                {currentSummary && (
                  <button
                    type="button"
                    disabled={summaryLoading || needsConfig}
                    onClick={() => void handleSummarizeChapter(true)}
                    className="min-h-[40px] px-3 rounded-xl text-xs font-medium border inline-flex items-center gap-1 active:opacity-75 disabled:opacity-45 transition-opacity"
                    style={{
                      backgroundColor: theme.surface,
                      borderColor: theme.border,
                      color: theme.text,
                    }}
                  >
                    <RefreshCw className="w-3 h-3 shrink-0" />
                    <span>重新生成</span>
                  </button>
                )}
              </div>

              {summaryError && (
                <div
                  className="rounded-xl border px-3 py-2 text-xs break-words"
                  style={errorBoxStyle}
                >
                  {summaryError}
                </div>
              )}

              {currentSummary && (
                <div
                  className="rounded-xl p-3 border space-y-2"
                  style={{ backgroundColor: theme.surface, borderColor: theme.border }}
                >
                  <SimpleMarkdown content={currentSummary.summary} theme={theme} />
                  {currentSummary.keyEvents.length > 0 && (
                    <ul
                      className="pt-2 border-t space-y-1 text-xs leading-snug list-disc pl-4"
                      style={{ borderColor: theme.border, color: theme.secondary }}
                    >
                      {currentSummary.keyEvents.map((ev, idx) => (
                        <li key={idx}>{ev}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>

            {/* Card 2: 前情提要 */}
            <div
              className="rounded-2xl p-3.5 border space-y-2.5"
              style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold">前情提要</span>
                {currentRecap?.fromCache && (
                  <span
                    className="text-[10px] px-2 py-0.5 rounded-full border font-medium whitespace-nowrap"
                    style={emeraldBadgeStyle}
                  >
                    本地缓存 · 0 Token
                  </span>
                )}
              </div>

              <div className="grid grid-cols-3 gap-2">
                {RECAP_COUNT_OPTIONS.map((cnt) => {
                  const active = recapCount === cnt;
                  return (
                    <button
                      key={cnt}
                      type="button"
                      onClick={() => setRecapCount(cnt)}
                      disabled={recapLoading || needsConfig}
                      className="min-h-[40px] rounded-xl text-xs font-medium border transition-colors active:opacity-80 disabled:opacity-50"
                      style={{
                        backgroundColor: active ? theme.accent : theme.surface,
                        borderColor: active ? theme.accent : theme.border,
                        color: active ? '#FFFFFF' : theme.text,
                      }}
                    >
                      近 {cnt} 章
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={recapLoading || needsConfig}
                onClick={() => void handleRecapRecent()}
                className="min-h-[40px] px-3.5 rounded-xl text-xs font-semibold text-white inline-flex items-center gap-1.5 active:opacity-85 disabled:opacity-45 transition-opacity"
                style={{ backgroundColor: theme.accent }}
              >
                {recapLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <BookOpen className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{recapLoading ? '正在生成…' : '生成前情提要'}</span>
              </button>

              {recapError && (
                <div
                  className="rounded-xl border px-3 py-2 text-xs break-words"
                  style={errorBoxStyle}
                >
                  {recapError}
                </div>
              )}

              {currentRecap && (
                <div
                  className="rounded-xl p-3 border"
                  style={{ backgroundColor: theme.surface, borderColor: theme.border }}
                >
                  <SimpleMarkdown content={currentRecap.content} theme={theme} />
                </div>
              )}
            </div>

            {/* Card 3: AI 精修本章 */}
            <div
              className="rounded-2xl p-3.5 border space-y-2.5"
              style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
            >
              <span className="text-sm font-semibold block">AI 精修本章</span>
              <p className="text-[11px] leading-relaxed" style={{ color: theme.secondary }}>
                仅在广告残留、乱码或断行异常时手动使用；精修结果直接写回本地章节缓存，重读 0
                Token，可随时点顶部刷新恢复原章
              </p>

              <button
                type="button"
                disabled={refineLoading || needsConfig}
                onClick={() => void handleRefineChapter()}
                className="min-h-[40px] px-3.5 rounded-xl text-xs font-semibold text-white inline-flex items-center gap-1.5 active:opacity-85 disabled:opacity-45 transition-opacity"
                style={{ backgroundColor: theme.accent }}
              >
                {refineLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <Wand2 className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{refineLoading ? '正在精修…' : 'AI 精修本章'}</span>
              </button>

              {refineError && (
                <div
                  className="rounded-xl border px-3 py-2 text-xs break-words"
                  style={errorBoxStyle}
                >
                  {refineError}
                </div>
              )}

              {currentRefineNote && (
                <div
                  className="rounded-xl border px-3 py-2 text-xs flex items-center gap-1.5"
                  style={emeraldBadgeStyle}
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{currentRefineNote}</span>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Standalone read-only citation viewer page (preserves reading progress & AI chat state) */}
      {activeBookId && citationPreview && (
        <AiCitationViewer
          open
          bookId={activeBookId}
          citations={citationPreview.citations}
          initialIndex={citationPreview.index}
          currentReadingChapter={activeChapterIndex}
          theme={theme}
          onBack={() => setCitationPreview(null)}
          onJumpToChapter={(idx) => {
            setCitationPreview(null);
            handleJumpToChapter(idx);
          }}
        />
      )}
    </div>
  );
};
