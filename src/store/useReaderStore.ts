import { create } from 'zustand';
import { api, DEFAULT_SETTINGS } from '../services/api';
import { applyBlendTheme, getPresetById } from '../themes/ideThemes';
import {
  AppSettings,
  BookMeta,
  BookSource,
  ChapterContent,
  ChapterMeta,
} from '../types/reader';

export type ModalKind =
  | null
  | 'shelf'
  | 'toc'
  | 'search'
  | 'online'
  | 'sources'
  | 'settings'
  | 'legado';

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
  /** Ordered continuous chapter stream rendered in the scrollable viewport */
  loadedChapters: ChapterContent[];
  /** Chapter index currently visible in the viewport */
  activeChapterIndex: number;
  /** Target scroll ratio (0..1) applied once after opening/jumping to a chapter */
  pendingScrollRatio: number | null;
  /** Incremented only on explicit book open / chapter jump so stream appends never reset scroll */
  jumpNonce: number;

  loadingChapter: boolean;
  loadingNext: boolean;
  loadingPrev: boolean;
  chapterError: string | null;
  streamNextError: string | null;

  activeModal: ModalKind;
  autoScroll: boolean;
  toast: ToastMessage | null;

  init: () => Promise<void>;
  notify: (text: string, kind?: 'info' | 'success' | 'error') => void;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  applyPreset: (presetId: string) => Promise<void>;

  setActiveModal: (modal: ModalKind) => void;
  toggleAutoScroll: () => void;

  openBook: (bookId: string, chapterIndex?: number, scrollRatio?: number) => Promise<void>;
  /** Explicit jump (TOC, bookmark, search, ←/→ shortcut, or force refresh) */
  loadChapter: (chapterIndex: number, forceRefresh?: boolean, scrollRatio?: number) => Promise<void>;
  /** Seamlessly append the next chapter into the continuous stream */
  loadNextInStream: () => Promise<boolean>;
  /** Seamlessly prepend the previous chapter into the continuous stream */
  loadPrevInStream: () => Promise<boolean>;
  clearPendingScrollRatio: () => void;
  refreshChapters: () => Promise<void>;
  /** Called as user scrolls across chapter boundaries */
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
let savedCompactSize: { width: number; height: number } | null = null;

async function expandWindowIfTooSmall(modal: ModalKind) {
  if (!modal) {
    if (savedCompactSize) {
      const prev = savedCompactSize;
      savedCompactSize = null;
      await api.windowSetLogicalSize(prev.width, prev.height);
    }
    return;
  }

  const cur = await api.windowGetLogicalSize();
  if (!cur) return;
  const minW = modal === 'sources' ? 780 : 620;
  const minH = modal === 'sources' ? 540 : 480;
  if (cur.width < minW || cur.height < minH) {
    if (!savedCompactSize) {
      savedCompactSize = cur;
    }
    await api.windowSetLogicalSize(Math.max(cur.width, minW), Math.max(cur.height, minH));
  }
}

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

  async init() {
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
      });

      if (firstBook) {
        await get().openBook(firstBook.id, firstBook.currentChapter, firstBook.scrollRatio);
      }
    } catch (err) {
      get().notify(`初始化失败: ${String(err)}`, 'error');
      set({ initialized: true });
    }
  },

  async updateSettings(patch) {
    const next = { ...get().settings, ...patch };
    set({ settings: next });
    applyBlendTheme(next);
    if (patch.alwaysOnTop !== undefined) {
      void api.windowSetAlwaysOnTop(patch.alwaysOnTop);
    }
    if (patch.skipTaskbar !== undefined) {
      void api.windowSetSkipTaskbar(patch.skipTaskbar);
    }
    try {
      await api.saveSettings(next);
    } catch (err) {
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
    set({ activeModal: modal });
    void expandWindowIfTooSmall(modal);
  },

  toggleAutoScroll() {
    const next = !get().autoScroll;
    set({ autoScroll: next });
    get().notify(next ? '自动滚屏已开启（空格暂停）' : '自动滚屏已暂停', 'info');
  },

  async openBook(bookId, chapterIndex, scrollRatio) {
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
    if (chapters.length > 0 && (chapterIndex < 0 || chapterIndex >= chapters.length)) return;

    // If force refreshing a chapter already in stream, replace it in-place without destroying neighbors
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
    if (nextIdx >= chapters.length) {
      return false;
    }
    if (loadedChapters.some((c) => c.chapterIndex === nextIdx)) {
      return false;
    }

    set({ loadingNext: true, streamNextError: null });
    try {
      const nextContent = await api.getChapterContent(activeBookId, nextIdx, false);
      // Guard against book change or jump while awaiting network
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
    if (firstIdx === 0) {
      return false;
    }
    const prevIdx = firstIdx - 1;
    if (loadedChapters.some((c) => c.chapterIndex === prevIdx)) {
      return false;
    }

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
      get().setActiveModal(null);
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
      get().setActiveModal(null);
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
