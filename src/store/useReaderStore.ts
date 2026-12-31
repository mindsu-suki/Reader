import { create } from 'zustand';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { api, DEFAULT_SETTINGS, isMobileRuntime, isTauriRuntime } from '../services/api';
import { applyBlendTheme, getPresetById } from '../themes/ideThemes';
import { describeAutoReadMode } from '../utils/autoRead';
import { formatHotkeyLabel } from '../utils/hotkeys';
import { isAiConfigured, shouldTriggerAutoMemory } from '../utils/aiHelpers';
import { sanitizeAppSettings } from '../utils/settingsSanitize';
import {
  AiMemorySyncResult,
  AiUsageStats,
  AppSettings,
  BookMemoryIndex,
  BookMeta,
  BookSource,
  ChapterContent,
  ChapterMeta,
} from '../types/reader';

declare global {
  interface Window {
    __READER_PANEL_TAB__?: string;
  }
}

export type ModalKind =
  | null
  | 'shelf'
  | 'toc'
  | 'search'
  | 'online'
  | 'sources'
  | 'settings'
  | 'legado';

export function getInitialPanelTab(): string | null {
  if (typeof window === 'undefined') return null;
  if (window.__READER_PANEL_TAB__) return window.__READER_PANEL_TAB__;
  const q = new URLSearchParams(window.location.search).get('panel');
  if (q) return q;
  if (isTauriRuntime()) {
    try {
      if (getCurrentWindow().label === 'panel') return 'settings';
    } catch {
      // ignore
    }
  }
  return null;
}

export function isPanelWindow(): boolean {
  return getInitialPanelTab() !== null;
}

interface ToastMessage {
  id: number;
  text: string;
  kind: 'info' | 'success' | 'error';
}

interface PendingProgressPayload {
  bookId: string;
  chapterIndex: number;
  scrollRatio: number;
  chapterTitle?: string;
}

interface ReaderStore {
  initialized: boolean;
  dataDir: string;
  settings: AppSettings;
  books: BookMeta[];
  sources: BookSource[];

  activeBookId: string | null;
  chaptersBookId: string | null;
  chapters: ChapterMeta[];
  loadedChapters: ChapterContent[];
  activeChapterIndex: number;
  pendingScrollRatio: number | null;
  jumpNonce: number;

  loadingChapter: boolean;
  loadingNext: boolean;
  loadingPrev: boolean;
  refreshingChapters: boolean;
  exportingBook: boolean;
  chapterError: string | null;
  chapterErrorChapterIndex: number | null;
  streamNextError: string | null;

  activeModal: ModalKind;
  autoScroll: boolean;
  toast: ToastMessage | null;

  aiUsage: AiUsageStats | null;
  memoryCountsByBook: Record<string, number>;
  memorizedChaptersByBook: Record<string, number[]>;
  memorizingChaptersByBook: Record<string, number[]>;

  init: (loadContent?: boolean) => Promise<void>;
  notify: (text: string, kind?: 'info' | 'success' | 'error') => void;
  updateSettings: (
    patch: Partial<AppSettings>,
    options?: { debounce?: boolean },
  ) => Promise<boolean>;
  flushPendingSettings: () => Promise<void>;
  applyPreset: (presetId: string) => Promise<void>;

  // Dual-window silent sync handlers (from Rust events)
  syncExternalSettings: (settings: AppSettings) => void;
  syncExternalBooks: (books: BookMeta[]) => void;
  syncExternalSources: (sources: BookSource[]) => void;
  syncExternalProgress: (bookId: string, chapterIndex: number, scrollRatio: number) => void;

  setActiveModal: (modal: ModalKind) => void;
  setAutoScroll: (val: boolean) => void;
  toggleAutoScroll: () => void;

  openBook: (bookId: string, chapterIndex?: number, scrollRatio?: number) => Promise<void>;
  loadBookChaptersOnly: (bookId: string) => Promise<void>;
  loadChapter: (chapterIndex: number, forceRefresh?: boolean, scrollRatio?: number) => Promise<void>;
  retryFailedChapter: () => Promise<void>;
  loadNextInStream: () => Promise<boolean>;
  loadPrevInStream: () => Promise<boolean>;
  clearPendingScrollRatio: () => void;
  refreshChapters: () => Promise<void>;
  reportVisibleProgress: (chapterIndex: number, scrollRatio: number) => void;
  flushPendingProgress: () => void;

  importLocalFile: () => Promise<void>;
  importLocalPath: (path: string) => Promise<void>;
  importLocalBrowserFile: (
    file: File,
    options?: { autoOpen?: boolean },
  ) => Promise<BookMeta | null>;
  addOnlineBookToShelf: (
    payload: {
      sourceId: string;
      title: string;
      author: string;
      bookUrl: string;
    },
    options?: { autoOpen?: boolean },
  ) => Promise<BookMeta>;
  addSmartUrlBookToShelf: (
    tocUrl: string,
    options?: { autoOpen?: boolean },
  ) => Promise<BookMeta>;
  upsertBookFromExternal: (
    book: BookMeta,
    options?: { autoOpen?: boolean },
  ) => Promise<void>;
  deleteBook: (bookId: string) => Promise<void>;
  deleteBooks: (bookIds: string[]) => Promise<string[]>;
  exportActiveBook: () => Promise<void>;

  createBookmark: (scrollRatio: number) => Promise<void>;
  deleteBookmark: (bookmarkId: string) => Promise<void>;

  setSources: (sources: BookSource[]) => Promise<boolean>;
  resetSources: () => Promise<void>;
  importSources: (json: string) => Promise<number>;

  refreshAiUsage: () => Promise<void>;
  refreshAllMemoryCounts: () => Promise<void>;
  refreshBookMemoryIndex: (bookId: string) => Promise<BookMemoryIndex | null>;
  syncBookMemory: (
    bookId: string,
    chapterIndices: number[],
    options?: {
      force?: boolean;
      silent?: boolean;
      fetchUncached?: boolean;
      onError?: (message: string) => void;
    },
  ) => Promise<AiMemorySyncResult | null>;
  clearBookMemory: (bookId: string) => Promise<boolean>;
  clearAllAiCache: () => Promise<void>;
  applyRefinedChapter: (chapter: ChapterContent) => void;
  pauseAutoMemoryDwell: () => void;
  armAutoMemoryDwell: (bookId: string, chapterIndex: number) => void;
  recordChapterTransitionForAutoMemory: (
    bookId: string,
    prevChapter: number,
    nextChapter: number,
    capturedDwellMs?: number,
  ) => void;
}

let progressTimer: ReturnType<typeof setTimeout> | null = null;
let pendingProgress: PendingProgressPayload | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let initInFlight: Promise<void> | null = null;

// Monotonic request sequence guards to eliminate cross-book / cross-chapter async races
let bookOpenSeq = 0;
let chapterLoadSeq = 0;
let chaptersRefreshSeq = 0;
let streamNextSeq = 0;
let streamPrevSeq = 0;
let settingsSaveSeq = 0;
let sourcesSaveSeq = 0;

let settingsSaveTimer: ReturnType<typeof setTimeout> | null = null;
let retryChapterInFlight = false;
let pendingSettingsSnapshot: AppSettings | null = null;
let pendingSettingsSeq = 0;
let pendingSettingsRollback: AppSettings | null = null;

interface DwellTracker {
  bookId: string;
  chapterIndex: number;
  enteredAt: number;
}

let dwellTracker: DwellTracker | null = null;
const pendingAutoQueues = new Map<string, number[]>();
const serialQueueRunning = new Set<string>();
let globalMemoryClearSeq = 0;
let usageFetchSeq = 0;
const bookMemoryClearSeq = new Map<string, number>();
const memorizingRefCounts = new Map<string, Map<number, number>>();

function getActiveMemorizingChapters(bookId: string): number[] {
  const counts = memorizingRefCounts.get(bookId);
  if (!counts || counts.size === 0) return [];
  const active: number[] = [];
  for (const [idx, count] of counts.entries()) {
    if (count > 0) active.push(idx);
  }
  return active.sort((a, b) => a - b);
}

function incrementMemorizingRefCounts(bookId: string, indices: number[]): number[] {
  let counts = memorizingRefCounts.get(bookId);
  if (!counts) {
    counts = new Map<number, number>();
    memorizingRefCounts.set(bookId, counts);
  }
  for (const idx of indices) {
    counts.set(idx, (counts.get(idx) ?? 0) + 1);
  }
  return getActiveMemorizingChapters(bookId);
}

function decrementMemorizingRefCounts(bookId: string, indices: number[]): number[] {
  const counts = memorizingRefCounts.get(bookId);
  if (!counts) return [];
  for (const idx of indices) {
    const next = (counts.get(idx) ?? 0) - 1;
    if (next <= 0) {
      counts.delete(idx);
    } else {
      counts.set(idx, next);
    }
  }
  if (counts.size === 0) {
    memorizingRefCounts.delete(bookId);
    return [];
  }
  return getActiveMemorizingChapters(bookId);
}

function getBookClearSeq(bookId: string): number {
  return bookMemoryClearSeq.get(bookId) ?? 0;
}

function bumpBookClearSeq(bookId: string): void {
  bookMemoryClearSeq.set(bookId, getBookClearSeq(bookId) + 1);
}

function normalizeAutoMemoryBatchSize(size: number): 1 | 3 | 5 {
  if (size >= 5) return 5;
  if (size >= 3) return 3;
  return 1;
}

function ensureDwell(bookId: string, chapterIndex: number): void {
  if (!dwellTracker || dwellTracker.bookId !== bookId || dwellTracker.chapterIndex !== chapterIndex) {
    dwellTracker = { bookId, chapterIndex, enteredAt: Date.now() };
  }
}

function clearPendingAutoQueue(bookId?: string): void {
  if (!bookId) {
    pendingAutoQueues.clear();
    dwellTracker = null;
    return;
  }
  pendingAutoQueues.delete(bookId);
  if (dwellTracker?.bookId === bookId) {
    dwellTracker = null;
  }
}

function omitRecordKeys<T>(record: Record<string, T>, keys: string[]): Record<string, T> {
  let changed = false;
  const next = { ...record };
  for (const key of keys) {
    if (key in next) {
      delete next[key];
      changed = true;
    }
  }
  return changed ? next : record;
}

async function runSerialAutoQueue(bookId: string, get: () => ReaderStore): Promise<void> {
  if (serialQueueRunning.has(bookId)) return;
  serialQueueRunning.add(bookId);
  try {
    while (true) {
      const settings = get().settings;
      if (!settings.aiAutoMemoryEnabled || !isAiConfigured(settings)) break;

      const batchSize = normalizeAutoMemoryBatchSize(settings.aiAutoMemoryBatchSize);
      const rawQueue = pendingAutoQueues.get(bookId);
      if (!rawQueue || rawQueue.length === 0) break;

      const memorized = new Set(get().memorizedChaptersByBook[bookId] ?? []);
      const memorizing = new Set(get().memorizingChaptersByBook[bookId] ?? []);
      const filtered = rawQueue.filter((idx) => !memorized.has(idx) && !memorizing.has(idx));
      if (filtered.length === 0) {
        pendingAutoQueues.delete(bookId);
        break;
      }
      pendingAutoQueues.set(bookId, filtered);
      if (filtered.length < batchSize) break;

      const batch = filtered.splice(0, batchSize);
      if (filtered.length === 0) {
        pendingAutoQueues.delete(bookId);
      } else {
        pendingAutoQueues.set(bookId, filtered);
      }
      await get().syncBookMemory(bookId, batch, { force: false, silent: true });
    }
  } finally {
    serialQueueRunning.delete(bookId);
  }
}

function cancelPendingProgress(bookId?: string) {
  if (!pendingProgress) return;
  if (!bookId || pendingProgress.bookId === bookId) {
    if (progressTimer) {
      clearTimeout(progressTimer);
      progressTimer = null;
    }
    pendingProgress = null;
  }
}

function flushProgressInternal() {
  if (progressTimer) {
    clearTimeout(progressTimer);
    progressTimer = null;
  }
  if (!pendingProgress) return;
  const p = pendingProgress;
  pendingProgress = null;
  void api.updateBookProgress(p.bookId, p.chapterIndex, p.scrollRatio, p.chapterTitle).catch(() => undefined);
}

function ensureActiveBookLoadedAfterDelete(get: () => ReaderStore, activeAtStart: string | null): void {
  const st = get();
  const curActive = st.activeBookId;
  if (!curActive || !st.books.some((b) => b.id === curActive)) return;
  if (isPanelWindow()) {
    if (st.chaptersBookId !== curActive && st.chapters.length === 0) {
      void st.loadBookChaptersOnly(curActive).catch(() => undefined);
    }
    return;
  }
  // If chapters already loaded or an openBook/loadChapter is in-flight, avoid duplicate openBook.
  if (st.chapters.length > 0 || st.loadingChapter || st.chaptersBookId === curActive) return;
  const book = st.books.find((b) => b.id === curActive);
  const keepLocalProgress = activeAtStart !== null && activeAtStart === curActive;
  void st
    .openBook(
      curActive,
      keepLocalProgress ? st.activeChapterIndex : (book?.currentChapter ?? 0),
      keepLocalProgress ? undefined : (book?.scrollRatio ?? 0),
    )
    .catch(() => undefined);
}

export const useReaderStore = create<ReaderStore>((set, get) => ({
  initialized: false,
  dataDir: '',
  settings: DEFAULT_SETTINGS,
  books: [],
  sources: [],

  activeBookId: null,
  chaptersBookId: null,
  chapters: [],
  loadedChapters: [],
  activeChapterIndex: 0,
  pendingScrollRatio: null,
  jumpNonce: 0,

  loadingChapter: false,
  loadingNext: false,
  loadingPrev: false,
  refreshingChapters: false,
  exportingBook: false,
  chapterError: null,
  chapterErrorChapterIndex: null,
  streamNextError: null,

  activeModal: null,
  autoScroll: false,
  toast: null,

  aiUsage: null,
  memoryCountsByBook: {},
  memorizedChaptersByBook: {},
  memorizingChaptersByBook: {},

  notify(text, kind = 'info') {
    if (toastTimer) clearTimeout(toastTimer);
    const id = Date.now();
    set({ toast: { id, text, kind } });
    toastTimer = setTimeout(() => {
      if (get().toast?.id === id) set({ toast: null });
    }, 2600);
  },

  async init(loadContent = true) {
    if (initInFlight) return initInFlight;
    initInFlight = (async () => {
      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const boot = await api.bootstrap();
          const merged: AppSettings = sanitizeAppSettings(boot.settings, DEFAULT_SETTINGS);
          applyBlendTheme(merged);

          const firstBook =
            boot.books.find((b) => b.id === merged.activeBookId) ?? boot.books[0] ?? null;

          set({
            initialized: true,
            dataDir: boot.dataDir,
            settings: { ...merged, activeBookId: firstBook?.id ?? null },
            books: boot.books,
            sources: boot.sources,
            activeBookId: firstBook?.id ?? null,
            activeChapterIndex: firstBook?.currentChapter ?? 0,
          });

          void get().refreshAllMemoryCounts();
          void get().refreshAiUsage();

          if (firstBook) {
            if (loadContent) {
              await get().openBook(firstBook.id, firstBook.currentChapter, firstBook.scrollRatio);
            } else {
              await get().loadBookChaptersOnly(firstBook.id);
            }
          }
          return;
        } catch (err) {
          lastErr = err;
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 120 * (attempt + 1)));
          }
        }
      }
      get().notify(`初始化失败: ${String(lastErr)}`, 'error');
      set({ initialized: true });
    })().finally(() => {
      initInFlight = null;
    });
    return initInFlight;
  },

  syncExternalSettings(incoming) {
    // External sync supersedes in-flight local saves and pending debounce snapshots.
    settingsSaveSeq++;
    if (settingsSaveTimer) {
      clearTimeout(settingsSaveTimer);
      settingsSaveTimer = null;
    }
    pendingSettingsSnapshot = null;
    pendingSettingsRollback = null;
    const merged: AppSettings = sanitizeAppSettings(incoming, get().settings);
    set({ settings: merged });
    applyBlendTheme(merged);
    if (!isPanelWindow()) {
      void api.windowSetAlwaysOnTop(merged.alwaysOnTop).catch(() => undefined);
      void api.windowSetSkipTaskbar(merged.skipTaskbar).catch(() => undefined);
    }
  },

  syncExternalBooks(books) {
    const prevActive = get().activeBookId;
    const stillExists = prevActive !== null && books.some((b) => b.id === prevActive);
    const nextActive = stillExists ? prevActive : (books[0]?.id ?? null);
    const activeBook = books.find((b) => b.id === nextActive);

    if (!stillExists) {
      cancelPendingProgress(prevActive ?? undefined);
      set({
        books,
        activeBookId: nextActive,
        chaptersBookId: null,
        chapters: [],
        loadedChapters: [],
        activeChapterIndex: activeBook ? activeBook.currentChapter : 0,
        loadingChapter: false,
        loadingNext: false,
        loadingPrev: false,
        chapterError: null,
        chapterErrorChapterIndex: null,
        streamNextError: null,
      });
      if (nextActive) {
        if (isPanelWindow()) {
          void get().loadBookChaptersOnly(nextActive).catch(() => undefined);
        } else {
          void get()
            .openBook(nextActive, activeBook?.currentChapter ?? 0, activeBook?.scrollRatio ?? 0)
            .catch(() => undefined);
        }
      }
      return;
    }

    // Preserve local live chapter/scroll when main window has an unflushed progress save
    const hasPendingForActive =
      !isPanelWindow() && pendingProgress !== null && pendingProgress.bookId === prevActive;
    const patchedBooks = hasPendingForActive
      ? books.map((b) =>
          b.id === prevActive
            ? {
                ...b,
                currentChapter: pendingProgress!.chapterIndex,
                scrollRatio: pendingProgress!.scrollRatio,
              }
            : b,
        )
      : books;

    set({
      books: patchedBooks,
      activeChapterIndex:
        !isPanelWindow() && (hasPendingForActive || get().loadedChapters.length > 0)
          ? get().activeChapterIndex
          : (activeBook?.currentChapter ?? get().activeChapterIndex),
    });
  },

  syncExternalSources(sources) {
    sourcesSaveSeq++;
    set({ sources });
  },

  syncExternalProgress(bookId, chapterIndex, scrollRatio) {
    set({
      books: get().books.map((b) =>
        b.id === bookId ? { ...b, currentChapter: chapterIndex, scrollRatio } : b,
      ),
      activeChapterIndex: get().activeBookId === bookId ? chapterIndex : get().activeChapterIndex,
    });
  },

  async updateSettings(patch, options) {
    if (!options?.debounce) {
      // Persist any pending debounced slider/input values before applying an immediate save.
      await get().flushPendingSettings();
    }
    const prev = get().settings;
    const next = { ...prev, ...patch };
    const mySeq = ++settingsSaveSeq;

    set({ settings: next });
    applyBlendTheme(next);
    if (!isPanelWindow()) {
      if (patch.alwaysOnTop !== undefined) {
        void api.windowSetAlwaysOnTop(patch.alwaysOnTop).catch(() => undefined);
      }
      if (patch.skipTaskbar !== undefined) {
        void api.windowSetSkipTaskbar(patch.skipTaskbar).catch(() => undefined);
      }
    }

    if (options?.debounce) {
      if (!pendingSettingsRollback) {
        pendingSettingsRollback = prev;
      }
      pendingSettingsSnapshot = next;
      pendingSettingsSeq = mySeq;
      if (settingsSaveTimer) clearTimeout(settingsSaveTimer);
      settingsSaveTimer = setTimeout(() => {
        settingsSaveTimer = null;
        void get().flushPendingSettings();
      }, 220);
      return true;
    }

    try {
      await api.saveSettings(next);
      return true;
    } catch (err) {
      if (mySeq === settingsSaveSeq) {
        set({ settings: prev });
        applyBlendTheme(prev);
        if (!isPanelWindow()) {
          if (patch.alwaysOnTop !== undefined) {
            void api.windowSetAlwaysOnTop(prev.alwaysOnTop).catch(() => undefined);
          }
          if (patch.skipTaskbar !== undefined) {
            void api.windowSetSkipTaskbar(prev.skipTaskbar).catch(() => undefined);
          }
        }
        get().notify(`保存设置失败: ${String(err)}`, 'error');
      }
      return false;
    }
  },

  async flushPendingSettings() {
    if (settingsSaveTimer) {
      clearTimeout(settingsSaveTimer);
      settingsSaveTimer = null;
    }
    const snap = pendingSettingsSnapshot;
    const seq = pendingSettingsSeq;
    const rb = pendingSettingsRollback;
    pendingSettingsSnapshot = null;
    pendingSettingsRollback = null;
    if (!snap) return;
    try {
      await api.saveSettings(snap);
    } catch (err) {
      // Only roll back if no newer settings change or external sync happened meanwhile.
      if (seq === settingsSaveSeq && rb) {
        set({ settings: rb });
        applyBlendTheme(rb);
        if (!isPanelWindow()) {
          void api.windowSetAlwaysOnTop(rb.alwaysOnTop).catch(() => undefined);
          void api.windowSetSkipTaskbar(rb.skipTaskbar).catch(() => undefined);
        }
        get().notify(`保存设置失败: ${String(err)}`, 'error');
      }
    }
  },

  async applyPreset(presetId) {
    const preset = getPresetById(presetId);
    const ok = await get().updateSettings({
      themeId: preset.id,
      bgColor: preset.bgColor,
      textColor: preset.textColor,
      titleColor: preset.titleColor,
      bgOpacity: preset.bgOpacity,
      textOpacity: preset.textOpacity,
      fontFamily: preset.fontFamily,
      fontSize: preset.fontSize,
      lineHeight: preset.lineHeight,
      prefixStyle: preset.prefixStyle,
    });
    if (ok) {
      get().notify(`已切换融入预设：${preset.shortName}`, 'success');
    }
  },

  setActiveModal(modal) {
    if (modal && isTauriRuntime() && !isPanelWindow() && !isMobileRuntime()) {
      void api.openPanelWindow(modal).catch((err) => {
        get().notify('打开管理面板失败: ' + String(err), 'error');
      });
      return;
    }
    set({ activeModal: modal });
  },

  setAutoScroll(val) {
    if (get().autoScroll !== val) {
      set({ autoScroll: val });
    }
  },

  toggleAutoScroll() {
    const next = !get().autoScroll;
    set({ autoScroll: next });
    const s = get().settings;
    const modeDesc = describeAutoReadMode(s);
    const key = formatHotkeyLabel(s.autoScrollHotkey);
    get().notify(
      next
        ? `自动阅读已开启（${modeDesc}${isMobileRuntime() ? '' : `，按 ${key} 暂停`}）`
        : '自动阅读已暂停',
      'info',
    );
  },

  flushPendingProgress() {
    flushProgressInternal();
    void get().flushPendingSettings();
  },

  async loadBookChaptersOnly(bookId) {
    const seq = ++bookOpenSeq;
    const book = get().books.find((b) => b.id === bookId);
    set({
      activeBookId: bookId,
      activeChapterIndex: book?.currentChapter ?? 0,
    });
    try {
      const chapters = await api.getBookChapters(bookId);
      if (seq !== bookOpenSeq || get().activeBookId !== bookId) return;
      set({ chapters, chaptersBookId: bookId });
    } catch {
      if (seq !== bookOpenSeq || get().activeBookId !== bookId) return;
      set({ chapters: [], chaptersBookId: bookId });
    }
  },

  async openBook(bookId, chapterIndex, scrollRatio) {
    if (isPanelWindow() && isTauriRuntime()) {
      await get().loadBookChaptersOnly(bookId);
      void api.navigateMainWindow(bookId, chapterIndex, scrollRatio).catch((err) => {
        get().notify(`主窗口跳转书籍失败: ${String(err)}`, 'error');
      });
      return;
    }

    const book = get().books.find((b) => b.id === bookId);
    if (!book) return;

    // Flush any unflushed reading progress for the previous book before switching
    if (pendingProgress && pendingProgress.bookId !== bookId) {
      flushProgressInternal();
    }

    const seq = ++bookOpenSeq;
    ++chapterLoadSeq;
    ++streamNextSeq;
    ++streamPrevSeq;
    const initialChapterIndex = Math.max(0, chapterIndex ?? book.currentChapter);

    set({
      activeBookId: bookId,
      activeChapterIndex: initialChapterIndex,
      chaptersBookId: null,
      chapters: [],
      chapterError: null,
      chapterErrorChapterIndex: null,
      streamNextError: null,
      loadingChapter: true,
      loadingNext: false,
      loadingPrev: false,
      loadedChapters: [],
    });
    void get().updateSettings({ activeBookId: bookId }).catch(() => undefined);
    void get().refreshBookMemoryIndex(bookId);
    dwellTracker = {
      bookId,
      chapterIndex: initialChapterIndex,
      enteredAt: Date.now(),
    };

    try {
      const chapters = await api.getBookChapters(bookId);
      if (seq !== bookOpenSeq || get().activeBookId !== bookId) return;
      set({ chapters, chaptersBookId: bookId });
      const targetIdx = Math.min(
        Math.max(0, chapterIndex ?? book.currentChapter),
        Math.max(0, chapters.length - 1),
      );
      ensureDwell(bookId, targetIdx);
      const ratio = scrollRatio ?? (chapterIndex === undefined ? book.scrollRatio : 0);
      await get().loadChapter(targetIdx, false, ratio);
    } catch (err) {
      if (seq !== bookOpenSeq || get().activeBookId !== bookId) return;
      set({
        loadingChapter: false,
        chapterError: String(err),
        chapters: [],
        chaptersBookId: null,
        loadedChapters: [],
      });
    }
  },

  async loadChapter(chapterIndex, forceRefresh = false, scrollRatio = 0) {
    const { activeBookId, chapters } = get();
    if (
      !Number.isInteger(chapterIndex) ||
      chapterIndex < 0 ||
      (chapters.length > 0 && chapterIndex >= chapters.length)
    ) {
      return;
    }
    if (!activeBookId) return;

    if (isPanelWindow() && isTauriRuntime()) {
      set({ activeChapterIndex: chapterIndex });
      void api.navigateMainWindow(activeBookId, chapterIndex, scrollRatio).catch((err) => {
        get().notify(`主窗口切换章节失败: ${String(err)}`, 'error');
      });
      return;
    }

    // Jumping explicitly supersedes any pending debounced progress save for this book
    cancelPendingProgress(activeBookId);
    const prevChapter = get().activeChapterIndex;
    const capturedDwellMs =
      dwellTracker &&
      dwellTracker.bookId === activeBookId &&
      dwellTracker.chapterIndex === prevChapter
        ? Math.max(0, Date.now() - dwellTracker.enteredAt)
        : 0;
    const seq = ++chapterLoadSeq;
    ++streamNextSeq;
    ++streamPrevSeq;

    if (forceRefresh && get().loadedChapters.some((c) => c.chapterIndex === chapterIndex)) {
      set({ loadingChapter: true, chapterError: null, streamNextError: null });
      try {
        const refreshed = await api.getChapterContent(activeBookId, chapterIndex, true);
        if (seq !== chapterLoadSeq || get().activeBookId !== activeBookId) return;
        set({
          loadedChapters: get().loadedChapters.map((c) =>
            c.chapterIndex === chapterIndex ? refreshed : c,
          ),
          loadingChapter: false,
        });
        get().notify(`已重新抓取并净化：${refreshed.title}`, 'success');
      } catch (err) {
        if (seq !== chapterLoadSeq || get().activeBookId !== activeBookId) return;
        set({ loadingChapter: false });
        get().notify(`重新抓取失败: ${String(err)}`, 'error');
      }
      return;
    }

    set({
      loadingChapter: true,
      loadingNext: false,
      loadingPrev: false,
      chapterError: null,
      chapterErrorChapterIndex: null,
      streamNextError: null,
    });

    try {
      const content = await api.getChapterContent(activeBookId, chapterIndex, forceRefresh);
      if (seq !== chapterLoadSeq || get().activeBookId !== activeBookId) return;

      const clampedRatio = Number.isFinite(scrollRatio)
        ? Math.max(0, Math.min(1, scrollRatio))
        : 0;

      set({
        loadedChapters: [content],
        activeChapterIndex: chapterIndex,
        pendingScrollRatio: clampedRatio,
        jumpNonce: get().jumpNonce + 1,
        books: get().books.map((b) =>
          b.id === activeBookId
            ? {
                ...b,
                currentChapter: chapterIndex,
                scrollRatio: clampedRatio,
                lastReadAt: new Date().toISOString(),
              }
            : b,
        ),
        chapters: get().chapters.map((c) =>
          c.index === chapterIndex ? { ...c, cached: true } : c,
        ),
        loadingChapter: false,
        chapterErrorChapterIndex: null,
      });
      if (!forceRefresh && prevChapter !== chapterIndex) {
        get().recordChapterTransitionForAutoMemory(
          activeBookId,
          prevChapter,
          chapterIndex,
          capturedDwellMs,
        );
      } else {
        ensureDwell(activeBookId, chapterIndex);
      }
      void api.updateBookProgress(activeBookId, chapterIndex, clampedRatio, content.title).catch(() => undefined);
    } catch (err) {
      if (seq !== chapterLoadSeq || get().activeBookId !== activeBookId) return;
      set({
        loadingChapter: false,
        chapterError: String(err),
        chapterErrorChapterIndex: chapterIndex,
      });
      get().notify(`加载失败: ${String(err)}`, 'error');
    }
  },

  async retryFailedChapter() {
    if (retryChapterInFlight) return;
    retryChapterInFlight = true;
    try {
      const target = get().chapterErrorChapterIndex ?? get().activeChapterIndex;
      await get().loadChapter(target, false, 0);
    } finally {
      retryChapterInFlight = false;
    }
  },

  async loadNextInStream() {
    const { activeBookId, chapters, loadedChapters, loadingNext, loadingChapter } = get();
    if (!activeBookId || loadingNext || loadingChapter || loadedChapters.length === 0) {
      return false;
    }

    const lastIdx = loadedChapters[loadedChapters.length - 1].chapterIndex;
    const nextIdx = lastIdx + 1;
    if (nextIdx >= chapters.length || loadedChapters.some((c) => c.chapterIndex === nextIdx)) {
      return false;
    }

    const seq = ++streamNextSeq;
    set({ loadingNext: true, streamNextError: null });
    try {
      const nextContent = await api.getChapterContent(activeBookId, nextIdx, false);
      const latest = get();
      if (seq !== streamNextSeq || latest.activeBookId !== activeBookId) return false;
      if (
        latest.loadedChapters.length === 0 ||
        latest.loadedChapters[latest.loadedChapters.length - 1].chapterIndex !== lastIdx
      ) {
        set({ loadingNext: false });
        return false;
      }

      set({
        loadedChapters: [...latest.loadedChapters, nextContent],
        chapters: latest.chapters.map((c) =>
          c.index === nextIdx ? { ...c, cached: true } : c,
        ),
        loadingNext: false,
      });
      return true;
    } catch (err) {
      if (seq !== streamNextSeq || get().activeBookId !== activeBookId) return false;
      set({ loadingNext: false, streamNextError: String(err) });
      return false;
    }
  },

  async loadPrevInStream() {
    const { activeBookId, loadedChapters, loadingPrev, loadingChapter } = get();
    if (!activeBookId || loadingPrev || loadingChapter || loadedChapters.length === 0) {
      return false;
    }

    const firstIdx = loadedChapters[0].chapterIndex;
    if (firstIdx === 0) return false;
    const prevIdx = firstIdx - 1;
    if (loadedChapters.some((c) => c.chapterIndex === prevIdx)) return false;

    const seq = ++streamPrevSeq;
    set({ loadingPrev: true });
    try {
      const prevContent = await api.getChapterContent(activeBookId, prevIdx, false);
      const latest = get();
      if (seq !== streamPrevSeq || latest.activeBookId !== activeBookId) return false;
      if (
        latest.loadedChapters.length === 0 ||
        latest.loadedChapters[0].chapterIndex !== firstIdx
      ) {
        set({ loadingPrev: false });
        return false;
      }

      set({
        loadedChapters: [prevContent, ...latest.loadedChapters],
        chapters: latest.chapters.map((c) =>
          c.index === prevIdx ? { ...c, cached: true } : c,
        ),
        loadingPrev: false,
      });
      return true;
    } catch (err) {
      if (seq !== streamPrevSeq || get().activeBookId !== activeBookId) return false;
      set({ loadingPrev: false });
      get().notify(`加载上一章失败: ${String(err)}`, 'error');
      return false;
    }
  },

  clearPendingScrollRatio() {
    set({ pendingScrollRatio: null });
  },

  async refreshChapters() {
    const { activeBookId, refreshingChapters } = get();
    if (!activeBookId || refreshingChapters) return;
    const seq = ++chaptersRefreshSeq;
    set({ refreshingChapters: true });
    try {
      get().notify('正在刷新目录...', 'info');
      const chapters = await api.refreshBookChapters(activeBookId);
      if (seq !== chaptersRefreshSeq) return;
      set({
        books: get().books.map((b) =>
          b.id === activeBookId
            ? {
                ...b,
                totalChapters: chapters.length,
                currentChapter: Math.min(b.currentChapter, Math.max(0, chapters.length - 1)),
              }
            : b,
        ),
        ...(get().activeBookId === activeBookId
          ? {
              chapters,
              chaptersBookId: activeBookId,
              streamNextError: null,
            }
          : {}),
      });
      get().notify(`目录已更新（共 ${chapters.length} 章）`, 'success');
    } catch (err) {
      if (seq !== chaptersRefreshSeq) return;
      get().notify(`刷新失败: ${String(err)}`, 'error');
    } finally {
      if (seq === chaptersRefreshSeq) {
        set({ refreshingChapters: false });
      }
    }
  },

  reportVisibleProgress(chapterIndex, scrollRatio) {
    const { activeBookId, loadedChapters, activeChapterIndex } = get();
    if (!activeBookId) return;
    const clamped = Number.isFinite(scrollRatio) ? Math.max(0, Math.min(1, scrollRatio)) : 0;
    const chObj = loadedChapters.find((c) => c.chapterIndex === chapterIndex);

    if (chapterIndex !== activeChapterIndex) {
      get().recordChapterTransitionForAutoMemory(activeBookId, activeChapterIndex, chapterIndex);
      set({ activeChapterIndex: chapterIndex });
    } else {
      ensureDwell(activeBookId, chapterIndex);
    }

    set({
      books: get().books.map((b) =>
        b.id === activeBookId
          ? { ...b, currentChapter: chapterIndex, scrollRatio: clamped }
          : b,
      ),
    });

    if (pendingProgress && pendingProgress.bookId !== activeBookId) {
      flushProgressInternal();
    }
    pendingProgress = {
      bookId: activeBookId,
      chapterIndex,
      scrollRatio: clamped,
      chapterTitle: chObj?.title,
    };
    if (progressTimer) clearTimeout(progressTimer);
    progressTimer = setTimeout(() => {
      flushProgressInternal();
    }, 600);
  },

  async importLocalFile() {
    if (!isTauriRuntime()) {
      get().notify('浏览器预览模式不支持导入本地文件，请在桌面端使用。', 'info');
      return;
    }
    try {
      const path = await api.pickLocalBookFile();
      if (!path) return;
      await get().importLocalPath(path);
    } catch (err) {
      get().notify(`打开文件选择框失败: ${String(err)}`, 'error');
    }
  },

  async importLocalPath(path) {
    try {
      get().notify('正在解析本地电子书...', 'info');
      const book = await api.importLocalBook(path);
      await get().upsertBookFromExternal(book);
      get().notify(`已导入《${book.title}》（${book.totalChapters} 章）`, 'success');
    } catch (err) {
      get().notify(`导入失败: ${String(err)}`, 'error');
    }
  },

  async importLocalBrowserFile(file, options) {
    if (!isTauriRuntime()) {
      get().notify('浏览器预览模式不支持导入本地文件，请在客户端使用。', 'info');
      return null;
    }
    const maxBytes = 64 * 1024 * 1024;
    if (file.size <= 0) {
      get().notify('所选文件为空', 'error');
      return null;
    }
    if (file.size > maxBytes) {
      get().notify('文件超过 64 MB 大小上限', 'error');
      return null;
    }
    try {
      get().notify(`正在导入《${file.name}》...`, 'info');
      const buf = new Uint8Array(await file.arrayBuffer());
      const book = await api.importLocalBookBytes(file.name, buf);
      await get().upsertBookFromExternal(book, { autoOpen: options?.autoOpen ?? false });
      get().notify(`已导入《${book.title}》（${book.totalChapters} 章）`, 'success');
      return book;
    } catch (err) {
      get().notify(`导入失败: ${String(err)}`, 'error');
      return null;
    }
  },

  async addOnlineBookToShelf(payload, options) {
    try {
      const autoOpen = options?.autoOpen ?? true;
      get().notify(`正在抓取《${payload.title}》目录...`, 'info');
      const book = await api.addOnlineBook(payload);
      await get().upsertBookFromExternal(book, { autoOpen });
      if (!isPanelWindow() && autoOpen) get().setActiveModal(null);
      get().notify(`已加入阅读：《${book.title}》（${book.totalChapters} 章）`, 'success');
      return book;
    } catch (err) {
      get().notify(`拉取失败: ${String(err)}`, 'error');
      throw err;
    }
  },

  async addSmartUrlBookToShelf(tocUrl, options) {
    try {
      const autoOpen = options?.autoOpen ?? true;
      get().notify('正在智能提取目录与编码...', 'info');
      const book = await api.addSmartUrlBook(tocUrl);
      await get().upsertBookFromExternal(book, { autoOpen });
      if (!isPanelWindow() && autoOpen) get().setActiveModal(null);
      get().notify(`直连成功：《${book.title}》（${book.totalChapters} 章）`, 'success');
      return book;
    } catch (err) {
      get().notify(`智能提取失败: ${String(err)}`, 'error');
      throw err;
    }
  },

  async upsertBookFromExternal(book, options) {
    const exists = get().books.some((b) => b.id === book.id);
    const books = exists
      ? get().books.map((b) => (b.id === book.id ? book : b))
      : [book, ...get().books];
    const autoOpen = options?.autoOpen ?? true;
    if (!autoOpen) {
      set({ books });
      return;
    }
    set({ books });
    await get().openBook(book.id, book.currentChapter, book.scrollRatio);
  },

  async deleteBook(bookId) {
    const activeAtStart = get().activeBookId;
    try {
      cancelPendingProgress(bookId);
      clearPendingAutoQueue(bookId);
      bumpBookClearSeq(bookId);
      memorizingRefCounts.delete(bookId);
      await api.removeBook(bookId);
      const deletedWasActive = get().activeBookId === bookId;
      const books = get().books.filter((b) => b.id !== bookId);
      set({
        books,
        memoryCountsByBook: omitRecordKeys(get().memoryCountsByBook, [bookId]),
        memorizedChaptersByBook: omitRecordKeys(get().memorizedChaptersByBook, [bookId]),
        memorizingChaptersByBook: omitRecordKeys(get().memorizingChaptersByBook, [bookId]),
      });

      if (deletedWasActive) {
        const nextActive = books[0]?.id ?? null;
        await get().updateSettings({ activeBookId: nextActive });
        if (nextActive) {
          await get().openBook(nextActive);
        } else {
          set({
            activeBookId: null,
            chaptersBookId: null,
            chapters: [],
            loadedChapters: [],
            loadingChapter: false,
            loadingNext: false,
            loadingPrev: false,
            chapterError: null,
            chapterErrorChapterIndex: null,
            streamNextError: null,
          });
        }
      }
      ensureActiveBookLoadedAfterDelete(get, activeAtStart);
      get().notify('已移除书籍及缓存', 'info');
    } catch (err) {
      get().notify(`移除书籍失败: ${String(err)}`, 'error');
    }
  },

  async deleteBooks(bookIds) {
    const targets = Array.from(new Set(bookIds)).filter((id) => id && id !== 'demo-guide');
    if (targets.length === 0) return [];

    const activeAtStart = get().activeBookId;
    const deletedIds: string[] = [];
    const failedIds: string[] = [];
    for (const id of targets) {
      try {
        await api.removeBook(id);
        deletedIds.push(id);
      } catch {
        failedIds.push(id);
      }
    }

    if (deletedIds.length > 0) {
      const deletedSet = new Set(deletedIds);
      for (const id of deletedIds) {
        cancelPendingProgress(id);
        clearPendingAutoQueue(id);
        bumpBookClearSeq(id);
        memorizingRefCounts.delete(id);
      }
      const prevActive = get().activeBookId;
      const deletedWasActive = prevActive !== null && deletedSet.has(prevActive);
      const books = get().books.filter((b) => !deletedSet.has(b.id));
      set({
        books,
        memoryCountsByBook: omitRecordKeys(get().memoryCountsByBook, deletedIds),
        memorizedChaptersByBook: omitRecordKeys(get().memorizedChaptersByBook, deletedIds),
        memorizingChaptersByBook: omitRecordKeys(get().memorizingChaptersByBook, deletedIds),
      });

      if (deletedWasActive) {
        const nextActive = books[0]?.id ?? null;
        await get().updateSettings({ activeBookId: nextActive });
        if (nextActive) {
          if (isMobileRuntime()) {
            set({
              chaptersBookId: null,
              chapters: [],
              loadedChapters: [],
              loadingChapter: false,
              loadingNext: false,
              loadingPrev: false,
              chapterError: null,
              chapterErrorChapterIndex: null,
              streamNextError: null,
            });
            await get().loadBookChaptersOnly(nextActive);
          } else {
            await get().openBook(nextActive);
          }
        } else {
          set({
            activeBookId: null,
            chaptersBookId: null,
            chapters: [],
            loadedChapters: [],
            loadingChapter: false,
            loadingNext: false,
            loadingPrev: false,
            chapterError: null,
            chapterErrorChapterIndex: null,
            streamNextError: null,
          });
        }
      }
      ensureActiveBookLoadedAfterDelete(get, activeAtStart);
    }

    if (failedIds.length > 0 && deletedIds.length > 0) {
      get().notify(`已移除 ${deletedIds.length} 本书，${failedIds.length} 本移除失败`, 'error');
    } else if (failedIds.length > 0) {
      get().notify(`移除失败（共 ${failedIds.length} 本）`, 'error');
    } else {
      get().notify(`已移除 ${deletedIds.length} 本书`, 'info');
    }

    return failedIds;
  },

  async exportActiveBook() {
    if (get().exportingBook) return;
    if (!isTauriRuntime()) {
      get().notify('浏览器预览模式不支持导出 TXT，请在客户端使用。', 'info');
      return;
    }
    const book = get().books.find((b) => b.id === get().activeBookId);
    if (!book) {
      get().notify('请先打开一本书后再导出', 'info');
      return;
    }
    set({ exportingBook: true });
    try {
      if (isMobileRuntime()) {
        const res = await api.exportBookTxtMobile(book.id);
        if (res.content && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
          try {
            const file = new File([res.content], res.filename, {
              type: 'text/plain;charset=utf-8',
            });
            if (navigator.canShare?.({ files: [file] })) {
              await navigator.share({ files: [file], title: res.filename });
            }
          } catch (shareErr) {
            const errName = shareErr instanceof Error ? shareErr.name : '';
            if (errName !== 'AbortError') {
              // File is already exported to res.path; ignore Web Share failures
            }
          }
        }
        get().notify(`已导出 ${res.chapterCount} 章（${res.filename}）`, 'success');
        return;
      }
      const target = await api.pickSaveTxtFile(book.title);
      if (!target) return;
      const count = await api.exportBookTxt(book.id, target);
      get().notify(`已导出 ${count} 章为纯净 TXT`, 'success');
    } catch (err) {
      get().notify(`导出失败: ${String(err)}`, 'error');
    } finally {
      set({ exportingBook: false });
    }
  },

  async createBookmark(scrollRatio) {
    const { activeBookId, loadedChapters, activeChapterIndex } = get();
    const cur =
      loadedChapters.find((c) => c.chapterIndex === activeChapterIndex) ?? loadedChapters[0];
    if (!activeBookId || !cur) return;
    const safeRatio = Number.isFinite(scrollRatio) ? Math.max(0, Math.min(1, scrollRatio)) : 0;
    const snippet = (cur.paragraphs[0] ?? '').slice(0, 40);
    try {
      const bm = await api.addBookmark({
        bookId: activeBookId,
        chapterIndex: cur.chapterIndex,
        chapterTitle: cur.title,
        scrollRatio: safeRatio,
        snippet,
      });
      set({
        books: get().books.map((b) =>
          b.id === activeBookId ? { ...b, bookmarks: [bm, ...b.bookmarks] } : b,
        ),
      });
      get().notify(`已添加书签：${cur.title}`, 'success');
    } catch (err) {
      get().notify(`添加书签失败: ${String(err)}`, 'error');
    }
  },

  async deleteBookmark(bookmarkId) {
    const { activeBookId } = get();
    if (!activeBookId) return;
    try {
      await api.removeBookmark(activeBookId, bookmarkId);
      set({
        books: get().books.map((b) =>
          b.id === activeBookId
            ? { ...b, bookmarks: b.bookmarks.filter((m) => m.id !== bookmarkId) }
            : b,
        ),
      });
    } catch (err) {
      get().notify(`删除书签失败: ${String(err)}`, 'error');
    }
  },

  async setSources(sources) {
    const prev = get().sources;
    const mySeq = ++sourcesSaveSeq;
    set({ sources });
    try {
      await api.saveBookSources(sources);
      return true;
    } catch (err) {
      if (mySeq === sourcesSaveSeq) {
        set({ sources: prev });
        get().notify(`保存书源失败: ${String(err)}`, 'error');
      }
      return false;
    }
  },

  async resetSources() {
    const mySeq = ++sourcesSaveSeq;
    try {
      const sources = await api.resetPresetSources();
      if (mySeq === sourcesSaveSeq) {
        set({ sources });
      }
      get().notify(`已恢复 ${sources.length} 套预设书源`, 'success');
    } catch (err) {
      get().notify(`重置书源失败: ${String(err)}`, 'error');
    }
  },

  async importSources(json) {
    const mySeq = ++sourcesSaveSeq;
    const sources = await api.importSourcesJson(json);
    if (mySeq === sourcesSaveSeq) {
      set({ sources });
    }
    get().notify(`已导入书源，当前共 ${sources.length} 个`, 'success');
    return sources.length;
  },

  async refreshAiUsage() {
    const seq = ++usageFetchSeq;
    try {
      const aiUsage = await api.aiGetUsage();
      if (seq !== usageFetchSeq) return;
      set({ aiUsage });
    } catch (err) {
      console.debug('[ai] refreshAiUsage failed:', err);
    }
  },

  async refreshAllMemoryCounts() {
    const startGlobalSeq = globalMemoryClearSeq;
    try {
      const counts = await api.aiGetAllMemoryCounts();
      if (startGlobalSeq !== globalMemoryClearSeq) return;
      set({ memoryCountsByBook: counts });
    } catch (err) {
      console.debug('[ai] refreshAllMemoryCounts failed:', err);
    }
  },

  async refreshBookMemoryIndex(bookId) {
    if (!bookId) return null;
    const startGlobalSeq = globalMemoryClearSeq;
    const startBookSeq = getBookClearSeq(bookId);
    try {
      const index = await api.aiGetBookMemoryIndex(bookId);
      if (startGlobalSeq !== globalMemoryClearSeq || startBookSeq !== getBookClearSeq(bookId)) {
        return null;
      }
      const nextCounts = { ...get().memoryCountsByBook };
      if (index.totalMemorized > 0) {
        nextCounts[bookId] = index.totalMemorized;
      } else {
        delete nextCounts[bookId];
      }
      set({
        memoryCountsByBook: nextCounts,
        memorizedChaptersByBook: {
          ...get().memorizedChaptersByBook,
          [bookId]: index.memorizedChapters,
        },
      });
      return index;
    } catch (err) {
      console.debug('[ai] refreshBookMemoryIndex failed:', err);
      return null;
    }
  },

  async syncBookMemory(bookId, chapterIndices, options) {
    const validIndices = Array.from(
      new Set(chapterIndices.filter((i) => Number.isInteger(i) && i >= 0)),
    ).sort((a, b) => a - b);
    if (!bookId || validIndices.length === 0) return null;

    const startGlobalSeq = globalMemoryClearSeq;
    const startBookSeq = getBookClearSeq(bookId);
    const activeAfterStart = incrementMemorizingRefCounts(bookId, validIndices);
    set({
      memorizingChaptersByBook: {
        ...get().memorizingChaptersByBook,
        [bookId]: activeAfterStart,
      },
    });

    try {
      const res = await api.aiSyncBookMemory(
        bookId,
        validIndices,
        options?.force ?? false,
        Boolean(options?.fetchUncached),
      );
      if (startGlobalSeq !== globalMemoryClearSeq || startBookSeq !== getBookClearSeq(bookId)) {
        return null;
      }
      usageFetchSeq++;
      const existingMemorized = get().memorizedChaptersByBook[bookId] ?? [];
      const mergedChapters = Array.from(
        new Set([...existingMemorized, ...res.index.memorizedChapters]),
      ).sort((a, b) => a - b);
      const nextCounts = { ...get().memoryCountsByBook };
      if (mergedChapters.length > 0) {
        nextCounts[bookId] = mergedChapters.length;
      } else {
        delete nextCounts[bookId];
      }
      const latestChapters = get().chapters;
      let nextChapters = latestChapters;
      if (
        res.syncedChapters.length > 0 &&
        get().activeBookId === bookId &&
        get().chaptersBookId === bookId
      ) {
        const syncedSet = new Set(res.syncedChapters);
        if (latestChapters.some((c) => syncedSet.has(c.index) && !c.cached)) {
          nextChapters = latestChapters.map((c) =>
            syncedSet.has(c.index) && !c.cached ? { ...c, cached: true } : c,
          );
        }
      }
      set({
        aiUsage: res.usage,
        memoryCountsByBook: nextCounts,
        memorizedChaptersByBook: {
          ...get().memorizedChaptersByBook,
          [bookId]: mergedChapters,
        },
        ...(nextChapters !== latestChapters ? { chapters: nextChapters } : {}),
      });
      if (!options?.silent) {
        const skippedCount = res.skippedUncachedChapters?.length ?? 0;
        if (res.syncedChapters.length === 0 && skippedCount > 0) {
          get().notify(`跳过 ${skippedCount} 章未缓存正文，暂未生成新记忆`, 'info');
        } else if (res.syncedChapters.length > 0) {
          get().notify(
            skippedCount > 0
              ? `已记住 ${res.syncedChapters.length} 章剧情（跳过 ${skippedCount} 章未缓存）`
              : `已记住 ${res.syncedChapters.length} 章剧情`,
            'success',
          );
        } else {
          get().notify('所选章节均已记忆或无待处理内容', 'info');
        }
      }
      return res;
    } catch (err) {
      const msg = String(err);
      options?.onError?.(msg);
      if (!options?.silent) {
        get().notify(`记忆同步失败: ${msg}`, 'error');
      } else {
        console.debug('[ai] silent syncBookMemory failed:', err);
      }
      return null;
    } finally {
      const remaining = decrementMemorizingRefCounts(bookId, validIndices);
      const nextMap = { ...get().memorizingChaptersByBook };
      if (remaining.length > 0) {
        nextMap[bookId] = remaining;
      } else {
        delete nextMap[bookId];
      }
      set({ memorizingChaptersByBook: nextMap });
    }
  },

  async clearBookMemory(bookId) {
    if (!bookId) return false;
    clearPendingAutoQueue(bookId);
    bumpBookClearSeq(bookId);
    try {
      await api.aiClearBookMemory(bookId);
      set({
        memoryCountsByBook: omitRecordKeys(get().memoryCountsByBook, [bookId]),
        memorizedChaptersByBook: omitRecordKeys(get().memorizedChaptersByBook, [bookId]),
      });
      get().notify('已清空本书 AI 记忆', 'success');
      return true;
    } catch (err) {
      get().notify(`清空记忆失败: ${String(err)}`, 'error');
      return false;
    }
  },

  async clearAllAiCache() {
    clearPendingAutoQueue();
    globalMemoryClearSeq++;
    try {
      await api.aiClearAllCache();
      set({
        memoryCountsByBook: {},
        memorizedChaptersByBook: {},
      });
      void get().refreshAiUsage();
      get().notify('已清空所有 AI 记忆与缓存', 'info');
    } catch (err) {
      get().notify(`清空 AI 缓存失败: ${String(err)}`, 'error');
    }
  },

  applyRefinedChapter(chapter) {
    if (get().activeBookId !== chapter.bookId) return;
    set({
      loadedChapters: get().loadedChapters.map((c) =>
        c.chapterIndex === chapter.chapterIndex ? chapter : c,
      ),
    });
  },

  pauseAutoMemoryDwell() {
    dwellTracker = null;
  },

  armAutoMemoryDwell(bookId, chapterIndex) {
    if (!bookId || !Number.isInteger(chapterIndex) || chapterIndex < 0) {
      dwellTracker = null;
      return;
    }
    dwellTracker = { bookId, chapterIndex, enteredAt: Date.now() };
  },

  recordChapterTransitionForAutoMemory(bookId, prevChapter, nextChapter, capturedDwellMs) {
    if (!bookId) return;
    if (prevChapter === nextChapter) {
      ensureDwell(bookId, nextChapter);
      return;
    }
    const dwellMs =
      capturedDwellMs !== undefined
        ? Math.max(0, capturedDwellMs)
        : dwellTracker &&
            dwellTracker.bookId === bookId &&
            dwellTracker.chapterIndex === prevChapter
          ? Math.max(0, Date.now() - dwellTracker.enteredAt)
          : 0;
    dwellTracker = { bookId, chapterIndex: nextChapter, enteredAt: Date.now() };

    const state = get();
    const alreadyMemorized = (state.memorizedChaptersByBook[bookId] ?? []).includes(prevChapter);
    const existingQueue = pendingAutoQueues.get(bookId) ?? [];
    const inFlight =
      (state.memorizingChaptersByBook[bookId] ?? []).includes(prevChapter) ||
      existingQueue.includes(prevChapter);

    const shouldEnqueue = shouldTriggerAutoMemory({
      enabled: state.settings.aiAutoMemoryEnabled,
      configured: isAiConfigured(state.settings),
      dwellMs,
      fromChapter: prevChapter,
      toChapter: nextChapter,
      alreadyMemorized,
      inFlight,
    });
    if (!shouldEnqueue) return;

    pendingAutoQueues.set(bookId, [...existingQueue, prevChapter]);
    void runSerialAutoQueue(bookId, get);
  },
}));
