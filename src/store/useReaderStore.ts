import { create } from 'zustand';
import { api } from '../services/api';
import { applyThemeCssVars, getThemeById } from '../themes/ideThemes';
import {
  AppSettings,
  BookMeta,
  BookSource,
  ChapterContent,
  ChapterMeta,
  DisguiseMode,
} from '../types/reader';

export type SidebarTab = 'books' | 'chapters' | 'bookmarks' | 'search';
export type ModalKind =
  | null
  | 'online'
  | 'sources'
  | 'settings'
  | 'legado'
  | 'command';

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
  currentContent: ChapterContent | null;
  loadingChapter: boolean;
  chapterError: string | null;

  sidebarTab: SidebarTab;
  activeModal: ModalKind;
  stealthMode: boolean; // F12 borderless ghost mode
  panicMode: boolean; // Ctrl+Shift+X emergency fake code screen
  autoScroll: boolean;
  toast: ToastMessage | null;

  init: () => Promise<void>;
  notify: (text: string, kind?: 'info' | 'success' | 'error') => void;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  setTheme: (themeId: string) => Promise<void>;
  setDisguiseMode: (mode: DisguiseMode) => Promise<void>;

  setSidebarTab: (tab: SidebarTab) => void;
  setActiveModal: (modal: ModalKind) => void;
  toggleStealthMode: () => void;
  togglePanicMode: (force?: boolean) => void;
  toggleAutoScroll: () => void;

  openBook: (bookId: string, chapterIndex?: number) => Promise<void>;
  closeTab: (bookId: string) => Promise<void>;
  loadChapter: (chapterIndex: number, forceRefresh?: boolean) => Promise<void>;
  refreshChapters: () => Promise<void>;
  saveProgress: (chapterIndex: number, scrollRatio: number) => void;

  importLocalFile: () => Promise<void>;
  importLocalPath: (path: string) => Promise<void>;
  addOnlineBookToShelf: (payload: {
    sourceId: string;
    title: string;
    author: string;
    bookUrl: string;
  }) => Promise<void>;
  addSmartUrlBookToShelf: (tocUrl: string) => Promise<void>;
  deleteBook: (bookId: string) => Promise<void>;
  exportActiveBook: () => Promise<void>;
  renameDisguiseFile: (bookId: string, name: string) => Promise<void>;

  createBookmark: (scrollRatio: number) => Promise<void>;
  deleteBookmark: (bookmarkId: string) => Promise<void>;

  setSources: (sources: BookSource[]) => Promise<void>;
  resetSources: () => Promise<void>;
  importSources: (json: string) => Promise<number>;
  upsertBookFromExternal: (book: BookMeta) => Promise<void>;
}

let progressTimer: ReturnType<typeof setTimeout> | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;

function syncDocumentTitle(
  settings: AppSettings,
  books: BookMeta[],
  activeBookId: string | null,
) {
  const theme = getThemeById(settings.themeId);
  const book = books.find((b) => b.id === activeBookId);
  const fileLabel = book
    ? settings.disguiseFilenames
      ? book.disguiseFilename || 'Main.ts'
      : book.title
    : 'workspace';
  const title =
    theme.family === 'idea'
      ? `reader-core – ${fileLabel}`
      : theme.family === 'terminal'
        ? `pwsh — ${fileLabel}`
        : `${fileLabel} — reader-core — ${theme.windowTitleSuffix}`;
  void api.windowSetTitle(title);
}

const FALLBACK_SETTINGS: AppSettings = {
  themeId: 'vscode-dark',
  disguiseMode: 'block-doc',
  disguiseFilenames: true,
  showLineNumbers: true,
  lineNumberOffset: 108,
  showSidebar: true,
  showStatusBar: true,
  showBreadcrumbs: true,
  fontFamily: "'JetBrains Mono', 'Cascadia Code', 'Consolas', 'Microsoft YaHei UI', monospace",
  fontSize: 14,
  lineHeight: 1.78,
  letterSpacing: 0.2,
  paragraphGap: 10,
  contentMaxWidth: 820,
  textIndent: false,
  opacity: 1,
  alwaysOnTop: false,
  bossHotkey: 'Alt+H',
  hideOnMouseLeave: false,
  panicOnMouseLeave: false,
  autoScrollSpeed: 35,
  enableBuiltinAdClean: true,
  customCleanRules: [],
  chapterRegex: '',
  proxyUrl: '',
  legadoServerUrl: 'http://192.168.1.100:1122',
  openBookIds: ['demo-guide'],
  activeBookId: 'demo-guide',
};

export const useReaderStore = create<ReaderStore>((set, get) => ({
  initialized: false,
  dataDir: '',
  settings: FALLBACK_SETTINGS,
  books: [],
  sources: [],

  activeBookId: null,
  chapters: [],
  currentContent: null,
  loadingChapter: false,
  chapterError: null,

  sidebarTab: 'books',
  activeModal: null,
  stealthMode: false,
  panicMode: false,
  autoScroll: false,
  toast: null,

  notify(text, kind = 'info') {
    if (toastTimer) clearTimeout(toastTimer);
    const id = Date.now();
    set({ toast: { id, text, kind } });
    toastTimer = setTimeout(() => {
      if (get().toast?.id === id) set({ toast: null });
    }, 3200);
  },

  async init() {
    try {
      const boot = await api.bootstrap();
      const theme = getThemeById(boot.settings.themeId);
      applyThemeCssVars(theme, boot.settings.opacity);

      const firstBook =
        boot.books.find((b) => b.id === boot.settings.activeBookId) ?? boot.books[0] ?? null;

      const openIds = boot.settings.openBookIds.filter((id) =>
        boot.books.some((b) => b.id === id),
      );
      if (firstBook && !openIds.includes(firstBook.id)) {
        openIds.unshift(firstBook.id);
      }

      const nextSettings = {
        ...boot.settings,
        openBookIds: openIds,
        activeBookId: firstBook?.id ?? null,
      };

      set({
        initialized: true,
        dataDir: boot.dataDir,
        settings: nextSettings,
        books: boot.books,
        sources: boot.sources,
        activeBookId: firstBook?.id ?? null,
      });

      syncDocumentTitle(nextSettings, boot.books, firstBook?.id ?? null);

      if (firstBook) {
        await get().openBook(firstBook.id, firstBook.currentChapter);
      }
    } catch (err) {
      get().notify(`初始化失败: ${String(err)}`, 'error');
      set({ initialized: true });
    }
  },

  async updateSettings(patch) {
    const next = { ...get().settings, ...patch };
    set({ settings: next });
    const theme = getThemeById(next.themeId);
    applyThemeCssVars(theme, next.opacity);
    if (patch.alwaysOnTop !== undefined) {
      void api.windowSetAlwaysOnTop(patch.alwaysOnTop);
    }
    syncDocumentTitle(next, get().books, get().activeBookId);
    try {
      await api.saveSettings(next);
    } catch (err) {
      get().notify(`保存设置失败: ${String(err)}`, 'error');
    }
  },

  async setTheme(themeId) {
    const theme = getThemeById(themeId);
    await get().updateSettings({
      themeId: theme.id,
      fontFamily: theme.defaultFont,
    });
    get().notify(`已切换主题：${theme.shortName}`, 'success');
  },

  async setDisguiseMode(mode) {
    await get().updateSettings({ disguiseMode: mode });
  },

  setSidebarTab(tab) {
    const { sidebarTab, settings } = get();
    if (sidebarTab === tab && settings.showSidebar) {
      void get().updateSettings({ showSidebar: false });
    } else {
      set({ sidebarTab: tab });
      if (!settings.showSidebar) {
        void get().updateSettings({ showSidebar: true });
      }
    }
  },

  setActiveModal(modal) {
    set({ activeModal: modal });
  },

  toggleStealthMode() {
    const next = !get().stealthMode;
    set({ stealthMode: next });
    get().notify(next ? '已进入 F12 无边框隐身模式（按 F12 恢复）' : '已退出无边框模式', 'info');
  },

  togglePanicMode(force) {
    const next = force !== undefined ? force : !get().panicMode;
    set({ panicMode: next, autoScroll: false });
  },

  toggleAutoScroll() {
    const next = !get().autoScroll;
    set({ autoScroll: next });
    get().notify(next ? '已开启自动滚屏（空格键暂停）' : '已暂停自动滚屏', 'info');
  },

  async openBook(bookId, chapterIndex) {
    const book = get().books.find((b) => b.id === bookId);
    if (!book) return;

    const openIds = [...get().settings.openBookIds];
    if (!openIds.includes(bookId)) openIds.push(bookId);

    set({
      activeBookId: bookId,
      chapterError: null,
      loadingChapter: true,
    });

    await get().updateSettings({ openBookIds: openIds, activeBookId: bookId });

    try {
      const chapters = await api.getBookChapters(bookId);
      set({ chapters });
      const targetIdx = Math.min(
        Math.max(0, chapterIndex ?? book.currentChapter),
        Math.max(0, chapters.length - 1),
      );
      await get().loadChapter(targetIdx);
    } catch (err) {
      set({
        loadingChapter: false,
        chapterError: String(err),
        chapters: [],
        currentContent: null,
      });
    }
  },

  async closeTab(bookId) {
    const openIds = get().settings.openBookIds.filter((id) => id !== bookId);
    const nextActive =
      get().activeBookId === bookId ? (openIds[openIds.length - 1] ?? null) : get().activeBookId;
    await get().updateSettings({ openBookIds: openIds, activeBookId: nextActive });
    if (nextActive) {
      await get().openBook(nextActive);
    } else {
      set({ activeBookId: null, chapters: [], currentContent: null });
    }
  },

  async loadChapter(chapterIndex, forceRefresh = false) {
    const { activeBookId, chapters } = get();
    if (!activeBookId) return;
    if (chapters.length > 0 && (chapterIndex < 0 || chapterIndex >= chapters.length)) return;

    set({ loadingChapter: true, chapterError: null });
    try {
      const content = await api.getChapterContent(activeBookId, chapterIndex, forceRefresh);
      const updatedBooks = get().books.map((b) =>
        b.id === activeBookId
          ? { ...b, currentChapter: chapterIndex, lastReadAt: new Date().toISOString() }
          : b,
      );
      const updatedChapters = get().chapters.map((c) =>
        c.index === chapterIndex ? { ...c, cached: true } : c,
      );
      set({
        currentContent: content,
        books: updatedBooks,
        chapters: updatedChapters,
        loadingChapter: false,
      });
      void api.updateBookProgress(activeBookId, chapterIndex, 0, content.title);
    } catch (err) {
      set({ loadingChapter: false, chapterError: String(err) });
      get().notify(`加载章节失败: ${String(err)}`, 'error');
    }
  },

  async refreshChapters() {
    const { activeBookId } = get();
    if (!activeBookId) return;
    try {
      get().notify('正在刷新目录...', 'info');
      const chapters = await api.refreshBookChapters(activeBookId);
      const books = get().books.map((b) =>
        b.id === activeBookId ? { ...b, totalChapters: chapters.length } : b,
      );
      set({ chapters, books });
      get().notify(`目录已更新，共 ${chapters.length} 章`, 'success');
    } catch (err) {
      get().notify(`刷新目录失败: ${String(err)}`, 'error');
    }
  },

  saveProgress(chapterIndex, scrollRatio) {
    const { activeBookId, currentContent } = get();
    if (!activeBookId) return;
    const clamped = Math.max(0, Math.min(1, scrollRatio));
    set({
      books: get().books.map((b) =>
        b.id === activeBookId ? { ...b, currentChapter: chapterIndex, scrollRatio: clamped } : b,
      ),
    });
    if (progressTimer) clearTimeout(progressTimer);
    progressTimer = setTimeout(() => {
      void api.updateBookProgress(activeBookId, chapterIndex, clamped, currentContent?.title);
    }, 600);
  },

  async importLocalFile() {
    const path = await api.pickLocalBookFile();
    if (!path) return;
    await get().importLocalPath(path);
  },

  async importLocalPath(path) {
    try {
      get().notify('正在解析并净化本地电子书...', 'info');
      const book = await api.importLocalBook(path);
      await get().upsertBookFromExternal(book);
      get().notify(`导入成功：《${book.title}》（${book.totalChapters} 章）`, 'success');
    } catch (err) {
      get().notify(`导入失败: ${String(err)}`, 'error');
    }
  },

  async addOnlineBookToShelf(payload) {
    try {
      get().notify(`正在抓取《${payload.title}》目录...`, 'info');
      const book = await api.addOnlineBook(payload);
      await get().upsertBookFromExternal(book);
      set({ activeModal: null });
      get().notify(`已加入书架：《${book.title}》（${book.totalChapters} 章）`, 'success');
    } catch (err) {
      get().notify(`拉取失败: ${String(err)}`, 'error');
      throw err;
    }
  },

  async addSmartUrlBookToShelf(tocUrl) {
    try {
      get().notify('正在智能嗅探网页目录与编码...', 'info');
      const book = await api.addSmartUrlBook(tocUrl);
      await get().upsertBookFromExternal(book);
      set({ activeModal: null });
      get().notify(`智能直连成功：《${book.title}》（${book.totalChapters} 章）`, 'success');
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
    await get().openBook(book.id, book.currentChapter);
  },

  async deleteBook(bookId) {
    try {
      await api.removeBook(bookId);
      const books = get().books.filter((b) => b.id !== bookId);
      const openIds = get().settings.openBookIds.filter((id) => id !== bookId);
      const nextActive =
        get().activeBookId === bookId ? (openIds[0] ?? books[0]?.id ?? null) : get().activeBookId;
      set({ books });
      await get().updateSettings({ openBookIds: openIds, activeBookId: nextActive });
      if (nextActive) {
        await get().openBook(nextActive);
      } else {
        set({ activeBookId: null, chapters: [], currentContent: null });
      }
      get().notify('已从书架移除并清理本地缓存', 'info');
    } catch (err) {
      get().notify(`移除失败: ${String(err)}`, 'error');
    }
  },

  async exportActiveBook() {
    const book = get().books.find((b) => b.id === get().activeBookId);
    if (!book) return;
    const target = await api.pickSaveTxtFile(book.title);
    if (!target) return;
    try {
      const count = await api.exportBookTxt(book.id, target);
      get().notify(`已导出 ${count} 个已缓存章节为纯净 TXT`, 'success');
    } catch (err) {
      get().notify(`导出失败: ${String(err)}`, 'error');
    }
  },

  async renameDisguiseFile(bookId, name) {
    const trimmed = name.trim();
    if (!trimmed) return;
    await api.updateBookDisguiseName(bookId, trimmed);
    const books = get().books.map((b) =>
      b.id === bookId ? { ...b, disguiseFilename: trimmed } : b,
    );
    set({ books });
    syncDocumentTitle(get().settings, books, get().activeBookId);
    get().notify(`伪装文件名已更新为 ${trimmed}`, 'success');
  },

  async createBookmark(scrollRatio) {
    const { activeBookId, currentContent } = get();
    if (!activeBookId || !currentContent) return;
    const snippet = (currentContent.paragraphs[0] ?? '').slice(0, 42);
    try {
      const bm = await api.addBookmark({
        bookId: activeBookId,
        chapterIndex: currentContent.chapterIndex,
        chapterTitle: currentContent.title,
        scrollRatio,
        snippet,
      });
      set({
        books: get().books.map((b) =>
          b.id === activeBookId ? { ...b, bookmarks: [bm, ...b.bookmarks] } : b,
        ),
      });
      get().notify(`已添加书签：${currentContent.title}`, 'success');
    } catch (err) {
      get().notify(`添加书签失败: ${String(err)}`, 'error');
    }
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
    get().notify(`已恢复 ${sources.length} 套内置预设书源`, 'success');
  },

  async importSources(json) {
    const sources = await api.importSourcesJson(json);
    set({ sources });
    get().notify(`书源导入成功，当前共 ${sources.length} 个书源`, 'success');
    return sources.length;
  },
}));
