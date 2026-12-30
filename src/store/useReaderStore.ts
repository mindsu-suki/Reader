import { create } from 'zustand';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { api, DEFAULT_SETTINGS, isTauriRuntime } from '../services/api';
import { applyBlendTheme, getPresetById } from '../themes/ideThemes';
import { formatHotkeyLabel } from '../utils/hotkeys';
import {
  AppSettings,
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

interface ReaderStore {
  initialized: boolean;
  dataDir: string;
  settings: AppSettings;
  books: BookMeta[];
  sources: BookSource[];

  activeBookId: string | null;
  chapters: ChapterMeta[];
  loadedChapters: ChapterContent[];
  activeChapterIndex: number;
  pendingScrollRatio: number | null;
  jumpNonce: number;

  loadingChapter: boolean;
  loadingNext: boolean;
  loadingPrev: boolean;
  chapterError: string | null;
  streamNextError: string | null;

  activeModal: ModalKind;
  autoScroll: boolean;
  toast: ToastMessage | null;

  init: (loadContent?: boolean) => Promise<void>;
  notify: (text: string, kind?: 'info' | 'success' | 'error') => void;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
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
  loadNextInStream: () => Promise<boolean>;
  loadPrevInStream: () => Promise<boolean>;
  clearPendingScrollRatio: () => void;
  refreshChapters: () => Promise<void>;
  reportVisibleProgress: (chapterIndex: number, scrollRatio: number) => void;

  importLocalFile: () => Promise<void>;
  importLocalPath: (path: string) => Promise<void>;
  addOnlineBookToShelf: (payload: {
    sourceId: string;
    title: string;
    author: string;
    bookUrl: string;
  }) => Promise<void>;
  addSmartUrlBookToShelf: (tocUrl: string) => Promise<void>;
  upsertBookFromExternal: (book: BookMeta) => Promise<void>;
  deleteBook: (bookId: string) => Promise<void>;
  exportActiveBook: () => Promise<void>;

  createBookmark: (scrollRatio: number) => Promise<void>;
  deleteBookmark: (bookmarkId: string) => Promise<void>;

  setSources: (sources: BookSource[]) => Promise<void>;
  resetSources: () => Promise<void>;
  importSources: (json: string) => Promise<number>;
}

let progressTimer: ReturnType<typeof setTimeout> | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;

export const useReaderStore = create<ReaderStore>((set, get) => ({
  initialized: false,
  dataDir: '',
  settings: DEFAULT_SETTINGS,
  books: [],
  sources: [],

  activeBookId: null,
  chapters: [],
  loadedChapters: [],
  activeChapterIndex: 0,
  pendingScrollRatio: null,
  jumpNonce: 0,

  loadingChapter: false,
  loadingNext: false,
  loadingPrev: false,
  chapterError: null,
  streamNextError: null,

  activeModal: null,
  autoScroll: false,
  toast: null,

  notify(text, kind = 'info') {
    if (toastTimer) clearTimeout(toastTimer);
    const id = Date.now();
    set({ toast: { id, text, kind } });
    toastTimer = setTimeout(() => {
      if (get().toast?.id === id) set({ toast: null });
    }, 2600);
  },

  async init(loadContent = true) {
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const boot = await api.bootstrap();
        const merged: AppSettings = { ...DEFAULT_SETTINGS, ...boot.settings };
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
  },

  syncExternalSettings(incoming) {
    const merged: AppSettings = { ...DEFAULT_SETTINGS, ...incoming };
    set({ settings: merged });
    applyBlendTheme(merged);
    if (!isPanelWindow()) {
      void api.windowSetAlwaysOnTop(merged.alwaysOnTop);
      void api.windowSetSkipTaskbar(merged.skipTaskbar);
    }
  },

  syncExternalBooks(books) {
    const prevActive = get().activeBookId;
    const stillExists = books.some((b) => b.id === prevActive);
    const nextActive = stillExists ? prevActive : (books[0]?.id ?? null);
    const activeBook = books.find((b) => b.id === nextActive);
    set({
      books,
      activeBookId: nextActive,
      activeChapterIndex: activeBook ? activeBook.currentChapter : get().activeChapterIndex,
    });
  },

  syncExternalSources(sources) {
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

  async updateSettings(patch) {
    const prev = get().settings;
    const next = { ...prev, ...patch };
    set({ settings: next });
    applyBlendTheme(next);
    if (!isPanelWindow()) {
      if (patch.alwaysOnTop !== undefined) {
        void api.windowSetAlwaysOnTop(patch.alwaysOnTop);
      }
      if (patch.skipTaskbar !== undefined) {
        void api.windowSetSkipTaskbar(patch.skipTaskbar);
      }
    }
    try {
      await api.saveSettings(next);
    } catch (err) {
      set({ settings: prev });
      applyBlendTheme(prev);
      get().notify(`保存设置失败: ${String(err)}`, 'error');
    }
  },

  async applyPreset(presetId) {
    const preset = getPresetById(presetId);
    await get().updateSettings({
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
    get().notify(`已切换融入预设：${preset.shortName}`, 'success');
  },

  setActiveModal(modal) {
    // In Tauri desktop runtime, NEVER resize or cover the main floating reader!
    // Open a dedicated native secondary window ("panel") instead.
    if (modal && isTauriRuntime() && !isPanelWindow()) {
      void api.openPanelWindow(modal);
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
    const interval = Number((s.autoPageInterval || 4).toFixed(1));
    const key = formatHotkeyLabel(s.autoScrollHotkey);
    get().notify(
      next ? `自动翻页已开启（每 ${interval} 秒/页，按 ${key} 暂停）` : '自动翻页已暂停',
      'info',
    );
  },

  async loadBookChaptersOnly(bookId) {
    const book = get().books.find((b) => b.id === bookId);
    set({
      activeBookId: bookId,
      activeChapterIndex: book?.currentChapter ?? 0,
    });
    try {
      const chapters = await api.getBookChapters(bookId);
      set({ chapters });
    } catch {
      set({ chapters: [] });
    }
  },

  async openBook(bookId, chapterIndex, scrollRatio) {
    if (isPanelWindow() && isTauriRuntime()) {
      await get().loadBookChaptersOnly(bookId);
      void api.navigateMainWindow(bookId, chapterIndex, scrollRatio);
      return;
    }

    const book = get().books.find((b) => b.id === bookId);
    if (!book) return;
    set({
      activeBookId: bookId,
      chapterError: null,
      streamNextError: null,
      loadingChapter: true,
      loadedChapters: [],
    });
    await get().updateSettings({ activeBookId: bookId });

    try {
      const chapters = await api.getBookChapters(bookId);
      set({ chapters });
      const targetIdx = Math.min(
        Math.max(0, chapterIndex ?? book.currentChapter),
        Math.max(0, chapters.length - 1),
      );
      const ratio = scrollRatio ?? (chapterIndex === undefined ? book.scrollRatio : 0);
      await get().loadChapter(targetIdx, false, ratio);
    } catch (err) {
      set({
        loadingChapter: false,
        chapterError: String(err),
        chapters: [],
        loadedChapters: [],
      });
    }
  },

  async loadChapter(chapterIndex, forceRefresh = false, scrollRatio = 0) {
    const { activeBookId, chapters } = get();
    if (!activeBookId) return;

    if (isPanelWindow() && isTauriRuntime()) {
      set({ activeChapterIndex: chapterIndex });
      void api.navigateMainWindow(activeBookId, chapterIndex, scrollRatio);
      return;
    }

    if (chapters.length > 0 && (chapterIndex < 0 || chapterIndex >= chapters.length)) return;

    if (forceRefresh && get().loadedChapters.some((c) => c.chapterIndex === chapterIndex)) {
      set({ loadingChapter: true, chapterError: null, streamNextError: null });
      try {
        const refreshed = await api.getChapterContent(activeBookId, chapterIndex, true);
        if (get().activeBookId !== activeBookId) return;
        set({
          loadedChapters: get().loadedChapters.map((c) =>
            c.chapterIndex === chapterIndex ? refreshed : c,
          ),
          loadingChapter: false,
        });
        get().notify(`已重新抓取并净化：${refreshed.title}`, 'success');
      } catch (err) {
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
      streamNextError: null,
    });

    try {
      const content = await api.getChapterContent(activeBookId, chapterIndex, forceRefresh);
      if (get().activeBookId !== activeBookId) return;

      set({
        loadedChapters: [content],
        activeChapterIndex: chapterIndex,
        pendingScrollRatio: Math.max(0, Math.min(1, scrollRatio)),
        jumpNonce: get().jumpNonce + 1,
        books: get().books.map((b) =>
          b.id === activeBookId
            ? {
                ...b,
                currentChapter: chapterIndex,
                scrollRatio: Math.max(0, Math.min(1, scrollRatio)),
                lastReadAt: new Date().toISOString(),
              }
            : b,
        ),
        chapters: get().chapters.map((c) =>
          c.index === chapterIndex ? { ...c, cached: true } : c,
        ),
        loadingChapter: false,
      });
      void api.updateBookProgress(activeBookId, chapterIndex, scrollRatio, content.title);
    } catch (err) {
      set({ loadingChapter: false, chapterError: String(err) });
      get().notify(`加载失败: ${String(err)}`, 'error');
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

    set({ loadingNext: true, streamNextError: null });
    try {
      const nextContent = await api.getChapterContent(activeBookId, nextIdx, false);
      const latest = get();
      if (
        latest.activeBookId !== activeBookId ||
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

    set({ loadingPrev: true });
    try {
      const prevContent = await api.getChapterContent(activeBookId, prevIdx, false);
      const latest = get();
      if (
        latest.activeBookId !== activeBookId ||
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
      set({ loadingPrev: false });
      get().notify(`加载上一章失败: ${String(err)}`, 'error');
      return false;
    }
  },

  clearPendingScrollRatio() {
    set({ pendingScrollRatio: null });
  },

  async refreshChapters() {
    const { activeBookId } = get();
    if (!activeBookId) return;
    try {
      get().notify('正在刷新目录...', 'info');
      const chapters = await api.refreshBookChapters(activeBookId);
      set({
        chapters,
        streamNextError: null,
        books: get().books.map((b) =>
          b.id === activeBookId ? { ...b, totalChapters: chapters.length } : b,
        ),
      });
      get().notify(`目录已更新（共 ${chapters.length} 章）`, 'success');
    } catch (err) {
      get().notify(`刷新失败: ${String(err)}`, 'error');
    }
  },

  reportVisibleProgress(chapterIndex, scrollRatio) {
    const { activeBookId, loadedChapters, activeChapterIndex } = get();
    if (!activeBookId) return;
    const clamped = Math.max(0, Math.min(1, scrollRatio));
    const chObj = loadedChapters.find((c) => c.chapterIndex === chapterIndex);

    if (chapterIndex !== activeChapterIndex) {
      set({ activeChapterIndex: chapterIndex });
    }

    set({
      books: get().books.map((b) =>
        b.id === activeBookId
          ? { ...b, currentChapter: chapterIndex, scrollRatio: clamped }
          : b,
      ),
    });

    if (progressTimer) clearTimeout(progressTimer);
    progressTimer = setTimeout(() => {
      void api.updateBookProgress(activeBookId, chapterIndex, clamped, chObj?.title);
    }, 600);
  },

  async importLocalFile() {
    const path = await api.pickLocalBookFile();
    if (!path) return;
    await get().importLocalPath(path);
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

  async addOnlineBookToShelf(payload) {
    try {
      get().notify(`正在抓取《${payload.title}》目录...`, 'info');
      const book = await api.addOnlineBook(payload);
      await get().upsertBookFromExternal(book);
      if (!isPanelWindow()) get().setActiveModal(null);
      get().notify(`已加入阅读：《${book.title}》（${book.totalChapters} 章）`, 'success');
    } catch (err) {
      get().notify(`拉取失败: ${String(err)}`, 'error');
      throw err;
    }
  },

  async addSmartUrlBookToShelf(tocUrl) {
    try {
      get().notify('正在智能提取目录与编码...', 'info');
      const book = await api.addSmartUrlBook(tocUrl);
      await get().upsertBookFromExternal(book);
      if (!isPanelWindow()) get().setActiveModal(null);
      get().notify(`直连成功：《${book.title}》（${book.totalChapters} 章）`, 'success');
    } catch (err) {
      get().notify(`智能提取失败: ${String(err)}`, 'error');
      throw err;
    }
  },

  async upsertBookFromExternal(book) {
    const exists = get().books.some((b) => b.id === book.id);
    const books = exists
      ? get().books.map((b) => (b.id === book.id ? book : b))
      : [book, ...get().books];
    set({ books });
    await get().openBook(book.id, book.currentChapter, book.scrollRatio);
  },

  async deleteBook(bookId) {
    await api.removeBook(bookId);
    const books = get().books.filter((b) => b.id !== bookId);
    const nextActive =
      get().activeBookId === bookId ? (books[0]?.id ?? null) : get().activeBookId;
    set({ books });
    await get().updateSettings({ activeBookId: nextActive });
    if (nextActive) {
      await get().openBook(nextActive);
    } else {
      set({ activeBookId: null, chapters: [], loadedChapters: [] });
    }
    get().notify('已移除书籍及缓存', 'info');
  },

  async exportActiveBook() {
    const book = get().books.find((b) => b.id === get().activeBookId);
    if (!book) return;
    const target = await api.pickSaveTxtFile(book.title);
    if (!target) return;
    try {
      const count = await api.exportBookTxt(book.id, target);
      get().notify(`已导出 ${count} 章为纯净 TXT`, 'success');
    } catch (err) {
      get().notify(`导出失败: ${String(err)}`, 'error');
    }
  },

  async createBookmark(scrollRatio) {
    const { activeBookId, loadedChapters, activeChapterIndex } = get();
    const cur =
      loadedChapters.find((c) => c.chapterIndex === activeChapterIndex) ?? loadedChapters[0];
    if (!activeBookId || !cur) return;
    const snippet = (cur.paragraphs[0] ?? '').slice(0, 40);
    const bm = await api.addBookmark({
      bookId: activeBookId,
      chapterIndex: cur.chapterIndex,
      chapterTitle: cur.title,
      scrollRatio,
      snippet,
    });
    set({
      books: get().books.map((b) =>
        b.id === activeBookId ? { ...b, bookmarks: [bm, ...b.bookmarks] } : b,
      ),
    });
    get().notify(`已添加书签：${cur.title}`, 'success');
  },

  async deleteBookmark(bookmarkId) {
    const { activeBookId } = get();
    if (!activeBookId) return;
    await api.removeBookmark(activeBookId, bookmarkId);
    set({
      books: get().books.map((b) =>
        b.id === activeBookId
          ? { ...b, bookmarks: b.bookmarks.filter((m) => m.id !== bookmarkId) }
          : b,
      ),
    });
  },

  async setSources(sources) {
    set({ sources });
    await api.saveBookSources(sources);
  },

  async resetSources() {
    const sources = await api.resetPresetSources();
    set({ sources });
    get().notify(`已恢复 ${sources.length} 套预设书源`, 'success');
  },

  async importSources(json) {
    const sources = await api.importSourcesJson(json);
    set({ sources });
    get().notify(`已导入书源，当前共 ${sources.length} 个`, 'success');
    return sources.length;
  },
}));
