import { beforeEach, describe, expect, mock, test } from 'bun:test';
import path from 'node:path';
import type {
  AppSettings,
  AppBootstrap,
  BookMeta,
  ChapterContent,
  ChapterMeta,
} from '../src/types/reader';

// ---- Minimal DOM / window shims (before importing store) ----

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.has(k) ? this.map.get(k)! : null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, String(v));
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
  clear(): void {
    this.map.clear();
  }
}

const mockStorage = new MemoryStorage();
const mockWindow: Record<string, any> = {
  location: { search: '' },
  localStorage: mockStorage,
  __READER_PANEL_TAB__: undefined,
};
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  writable: true,
  value: mockWindow,
});
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  writable: true,
  value: mockStorage,
});
Object.defineProperty(globalThis, 'document', {
  configurable: true,
  writable: true,
  value: {
    documentElement: {
      style: { setProperty() {} },
      classList: { toggle() {}, add() {}, remove() {} },
    },
  },
});

mock.module('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ label: 'main' }),
}));

// Read DEFAULT_SETTINGS from the real api module before replacing it with a controllable mock.
const realApiModule = await import('../src/services/api');
const DEFAULT_SETTINGS = realApiModule.DEFAULT_SETTINGS;

const apiAbs = path.resolve(import.meta.dir, '../src/services/api.ts');
const ideThemesAbs = path.resolve(import.meta.dir, '../src/themes/ideThemes.ts');

let mockTauri = true;
let mockMobile = false;

function makeBook(id: string, currentChapter = 0, scrollRatio = 0): BookMeta {
  return {
    id,
    title: `书籍 ${id}`,
    author: '作者',
    kind: 'online' as BookMeta['kind'],
    pathOrUrl: `https://example.com/${id}`,
    sourceId: 'src-1',
    sourceName: '测试源',
    disguiseFilename: '',
    totalChapters: 3,
    currentChapter,
    scrollRatio,
    lastReadAt: '',
    bookmarks: [],
    legadoServer: null,
  };
}

function makeToc(bookId: string): ChapterMeta[] {
  void bookId;
  return [0, 1, 2].map((i) => ({
    index: i,
    title: `第${i + 1}章`,
    url: `https://example.com/c${i}`,
    cached: false,
  }));
}

function makeContent(bookId: string, chapterIndex: number): ChapterContent {
  return {
    bookId,
    chapterIndex,
    title: `第${chapterIndex + 1}章`,
    paragraphs: [`${bookId} 正文 ${chapterIndex}`],
    rawCharCount: 10,
    cleanedAdsCount: 0,
    fromCache: false,
  };
}

type SaveSettingsFn = (settings: AppSettings) => Promise<void>;
const defaultSaveSettings: SaveSettingsFn = async () => {};

let saveSettingsCalls: AppSettings[] = [];
let saveSettingsImpl: SaveSettingsFn = defaultSaveSettings;
let openPanelWindowImpl: (tab: string) => Promise<void> = async () => {};
let navigateMainWindowImpl: (
  bookId: string,
  chapterIndex?: number,
  scrollRatio?: number,
) => Promise<void> = async () => {};
let getBookChaptersImpl: (bookId: string) => Promise<ChapterMeta[]> = async () => makeToc('');
let getChapterContentImpl: (
  bookId: string,
  chapterIndex: number,
  forceRefresh?: boolean,
) => Promise<ChapterContent> = async (bookId, chapterIndex) =>
  makeContent(bookId, chapterIndex);
let removeBookImpl: (bookId: string) => Promise<void> = async () => {};
let aiClearBookMemoryImpl: (bookId: string) => Promise<void> = async () => {};
let bootstrapImpl: () => Promise<AppBootstrap> = async () => ({
  settings: DEFAULT_SETTINGS,
  books: [],
  sources: [],
  dataDir: '(test)',
});

let navigateCalls: Array<{ bookId: string; chapterIndex?: number; scrollRatio?: number }> = [];
let chapterContentCalls: Array<{ bookId: string; chapterIndex: number }> = [];
let aiClearMemoryCalls: string[] = [];

const mockApi = {
  bootstrap: () => bootstrapImpl(),
  saveSettings: (settings: AppSettings) => {
    saveSettingsCalls.push({ ...settings });
    return saveSettingsImpl(settings);
  },
  windowSetAlwaysOnTop: async () => {},
  windowSetSkipTaskbar: async () => {},
  openPanelWindow: (tab: string) => openPanelWindowImpl(tab),
  navigateMainWindow: (bookId: string, chapterIndex?: number, scrollRatio?: number) => {
    navigateCalls.push({ bookId, chapterIndex, scrollRatio });
    return navigateMainWindowImpl(bookId, chapterIndex, scrollRatio);
  },
  getBookChapters: (bookId: string) => getBookChaptersImpl(bookId),
  getChapterContent: (bookId: string, chapterIndex: number, forceRefresh?: boolean) => {
    chapterContentCalls.push({ bookId, chapterIndex });
    return getChapterContentImpl(bookId, chapterIndex, forceRefresh);
  },
  updateBookProgress: async () => {},
  aiGetBookMemoryIndex: async () => ({
    bookId: '',
    totalChapters: 0,
    memorizedChapters: [],
    totalMemorized: 0,
  }),
  aiGetAllMemoryCounts: async () => ({}),
  aiGetUsage: async () => null,
  removeBook: (bookId: string) => removeBookImpl(bookId),
  aiClearBookMemory: (bookId: string) => {
    aiClearMemoryCalls.push(bookId);
    return aiClearBookMemoryImpl(bookId);
  },
};

mock.module(apiAbs, () => ({
  api: mockApi,
  DEFAULT_SETTINGS,
  isTauriRuntime: () => mockTauri,
  isMobileRuntime: () => mockMobile,
}));

mock.module(ideThemesAbs, () => ({
  applyBlendTheme: () => {},
  getPresetById: (id: string) => ({
    id,
    bgColor: DEFAULT_SETTINGS.bgColor,
    textColor: DEFAULT_SETTINGS.textColor,
    titleColor: DEFAULT_SETTINGS.titleColor,
    bgOpacity: 1,
    textOpacity: 0.95,
    fontFamily: DEFAULT_SETTINGS.fontFamily,
    fontSize: 13,
    lineHeight: 1.65,
    prefixStyle: 'none',
    shortName: id,
  }),
}));

const { useReaderStore } = await import('../src/store/useReaderStore');

function defer<T = void>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushTicks(n = 6) {
  for (let i = 0; i < n; i++) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

async function waitUntil(pred: () => boolean, ms = 1000) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error('waitUntil timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
}

beforeEach(async () => {
  mockTauri = true;
  mockMobile = false;
  mockWindow.__READER_PANEL_TAB__ = undefined;
  mockWindow.location.search = '';

  saveSettingsCalls = [];
  navigateCalls = [];
  chapterContentCalls = [];
  aiClearMemoryCalls = [];
  saveSettingsImpl = defaultSaveSettings;
  openPanelWindowImpl = async () => {};
  navigateMainWindowImpl = async () => {};
  getBookChaptersImpl = async (bookId) => makeToc(bookId);
  getChapterContentImpl = async (bookId, chapterIndex) => makeContent(bookId, chapterIndex);
  removeBookImpl = async () => {};
  aiClearBookMemoryImpl = async () => {};

  // Drain any pending debounced settings from a prior test before resetting store fields.
  await useReaderStore.getState().flushPendingSettings();
  saveSettingsCalls = [];

  useReaderStore.setState({
    initialized: true,
    settings: { ...DEFAULT_SETTINGS },
    books: [],
    sources: [],
    activeBookId: null,
    chaptersBookId: null,
    chapters: [],
    loadedChapters: [],
    activeChapterIndex: 0,
    loadingChapter: false,
    loadingNext: false,
    loadingPrev: false,
    chapterError: null,
    chapterErrorChapterIndex: null,
    streamNextError: null,
    activeModal: null,
    toast: null,
    memoryCountsByBook: {},
    memorizedChaptersByBook: {},
    memorizingChaptersByBook: {},
  });
});

describe('S1-store fixes', () => {
  test('upsertBookFromExternal with autoOpen:false only updates books, not activeBookId (BUG-006)', async () => {
    const bookA = makeBook('book-a');
    useReaderStore.setState({
      books: [bookA],
      activeBookId: 'book-a',
      loadedChapters: [makeContent('book-a', 0)],
    });

    const bookB = makeBook('book-b');
    await useReaderStore.getState().upsertBookFromExternal(bookB, { autoOpen: false });

    const st = useReaderStore.getState();
    expect(st.books.map((b) => b.id)).toEqual(['book-b', 'book-a']);
    expect(st.activeBookId).toBe('book-a');
    expect(st.loadedChapters[0]?.bookId).toBe('book-a');
    expect(chapterContentCalls).toEqual([]);

    // autoOpen default true still opens the book.
    await useReaderStore.getState().upsertBookFromExternal(bookB);
    expect(useReaderStore.getState().activeBookId).toBe('book-b');
    expect(useReaderStore.getState().chaptersBookId).toBe('book-b');
  });

  test('syncExternalBooks removing active book triggers successor openBook in main window (BUG-007)', async () => {
    const bookA = makeBook('book-a');
    const bookB = makeBook('book-b', 1, 0.25);
    useReaderStore.setState({
      books: [bookA, bookB],
      activeBookId: 'book-a',
      chaptersBookId: 'book-a',
      chapters: makeToc('book-a'),
      loadedChapters: [makeContent('book-a', 0)],
      activeChapterIndex: 0,
    });

    useReaderStore.getState().syncExternalBooks([bookB]);

    expect(useReaderStore.getState().activeBookId).toBe('book-b');
    await waitUntil(
      () =>
        useReaderStore.getState().chaptersBookId === 'book-b' &&
        useReaderStore.getState().loadedChapters.some(
          (c) => c.bookId === 'book-b' && c.chapterIndex === 1,
        ),
    );

    const st = useReaderStore.getState();
    expect(st.chapters.length).toBe(3);
    expect(st.activeChapterIndex).toBe(1);
    expect(st.loadingChapter).toBe(false);
    expect(st.chapterError).toBeNull();
    expect(chapterContentCalls.some((c) => c.bookId === 'book-b' && c.chapterIndex === 1)).toBe(
      true,
    );
  });

  test('deleteBook self-heals when sync:books arrives before removeBook resolves (BUG-007 race)', async () => {
    const bookA = makeBook('book-a');
    const bookB = makeBook('book-b', 1, 0.5);
    useReaderStore.setState({
      books: [bookA, bookB],
      activeBookId: 'book-a',
      chaptersBookId: 'book-a',
      chapters: makeToc('book-a'),
      loadedChapters: [makeContent('book-a', 0)],
      activeChapterIndex: 0,
    });

    // Rust emits sync:books before remove_book IPC resolves.
    removeBookImpl = async (id: string) => {
      useReaderStore.getState().syncExternalBooks([bookB].filter((b) => b.id !== id));
    };

    await useReaderStore.getState().deleteBook('book-a');
    await waitUntil(
      () =>
        useReaderStore.getState().chaptersBookId === 'book-b' &&
        useReaderStore.getState().loadedChapters.some((c) => c.bookId === 'book-b') &&
        useReaderStore.getState().chapters.length > 0,
    );

    const st = useReaderStore.getState();
    expect(st.activeBookId).toBe('book-b');
    expect(st.chapters.length).toBe(3);
    expect(st.chaptersBookId).toBe('book-b');
  });

  test('syncExternalBooks in Panel loads TOC only and never calls navigateMainWindow', async () => {
    mockWindow.__READER_PANEL_TAB__ = 'settings';
    const bookA = makeBook('book-a');
    const bookB = makeBook('book-b', 1, 0);
    useReaderStore.setState({
      books: [bookA, bookB],
      activeBookId: 'book-a',
      chaptersBookId: 'book-a',
      chapters: makeToc('book-a'),
    });

    useReaderStore.getState().syncExternalBooks([bookB]);
    await waitUntil(() => useReaderStore.getState().chaptersBookId === 'book-b');

    expect(useReaderStore.getState().activeBookId).toBe('book-b');
    expect(useReaderStore.getState().chapters.length).toBe(3);
    expect(navigateCalls).toEqual([]);
    expect(chapterContentCalls).toEqual([]);
  });

  test('non-debounce updateSettings flushes pending debounce first without losing slider value (BUG-048)', async () => {
    const ok1 = await useReaderStore.getState().updateSettings({ fontSize: 18 }, { debounce: true });
    expect(ok1).toBe(true);
    expect(saveSettingsCalls.length).toBe(0);

    const ok2 = await useReaderStore.getState().updateSettings({ alwaysOnTop: true });
    expect(ok2).toBe(true);

    // One immediate flush for the debounced snapshot, one for the non-debounce save.
    expect(saveSettingsCalls.length).toBe(2);
    expect(saveSettingsCalls[0].fontSize).toBe(18);
    expect(saveSettingsCalls[1].fontSize).toBe(18);
    expect(saveSettingsCalls[1].alwaysOnTop).toBe(true);

    // Original 220ms timer must have been cancelled (no delayed extra write).
    await new Promise((r) => setTimeout(r, 260));
    expect(saveSettingsCalls.length).toBe(2);
    expect(useReaderStore.getState().settings.fontSize).toBe(18);
    expect(useReaderStore.getState().settings.alwaysOnTop).toBe(true);
  });

  test('flushPendingSettings directly persists pending snapshot and cleans up timer', async () => {
    await useReaderStore.getState().updateSettings({ fontSize: 20 }, { debounce: true });
    await useReaderStore.getState().flushPendingSettings();
    expect(saveSettingsCalls.length).toBe(1);
    expect(saveSettingsCalls[0].fontSize).toBe(20);

    // Second flush with nothing pending is a no-op.
    await useReaderStore.getState().flushPendingSettings();
    expect(saveSettingsCalls.length).toBe(1);
    await new Promise((r) => setTimeout(r, 250));
    expect(saveSettingsCalls.length).toBe(1);
  });

  test('flushPendingSettings rollback failure does not clobber external sync (seq guard)', async () => {
    const gate = defer<void>();
    let rejectSave!: (e: unknown) => void;
    const savePromise = new Promise<void>((_res, rej) => {
      rejectSave = rej;
    });
    saveSettingsImpl = () => savePromise;

    await useReaderStore.getState().updateSettings({ fontSize: 19 }, { debounce: true });
    const flushPromise = useReaderStore.getState().flushPendingSettings();
    await flushTicks(2);
    expect(saveSettingsCalls.length).toBe(1);

    // External sync lands while flush save is still in flight.
    useReaderStore.getState().syncExternalSettings({
      ...useReaderStore.getState().settings,
      fontSize: 24,
      bgColor: '#222333',
    });

    rejectSave(new Error('磁盘写入失败'));
    gate.resolve();
    await gate.promise;
    await flushPromise;

    expect(useReaderStore.getState().settings.fontSize).toBe(24);
    expect(useReaderStore.getState().settings.bgColor).toBe('#222333');
  });

  test('syncExternalSettings invalidates in-flight old save failure rollback (BUG-019)', async () => {
    const gate = defer<void>();
    const savePromise = new Promise<void>((_res, rej) => {
      (async () => {
        try {
          await gate.promise;
        } catch (e) {
          rej(e);
        }
      })();
    });
    saveSettingsImpl = () => savePromise;

    const updatePromise = useReaderStore.getState().updateSettings({ fontSize: 14 });
    await flushTicks(2);
    expect(saveSettingsCalls.length).toBe(1);

    useReaderStore.getState().syncExternalSettings({
      ...useReaderStore.getState().settings,
      fontSize: 22,
      bgColor: '#222333',
    });
    expect(useReaderStore.getState().settings.fontSize).toBe(22);

    gate.reject(new Error('模拟 save_settings 延迟失败'));
    const ok = await updatePromise;
    expect(ok).toBe(false);
    expect(useReaderStore.getState().settings.fontSize).toBe(22);
    expect(useReaderStore.getState().settings.bgColor).toBe('#222333');
  });

  test('syncExternalSettings and store.init sanitize malformed settings fields (BUG-056 support)', async () => {
    useReaderStore.getState().syncExternalSettings({
      ...DEFAULT_SETTINGS,
      fontSize: 500000,
      customCleanRules: [null, { id: 'r1', pattern: '广告', name: '广告' }],
    } as unknown as AppSettings);

    let st = useReaderStore.getState();
    expect(st.settings.fontSize).toBe(28);
    expect(st.settings.customCleanRules.length).toBe(1);
    expect(st.settings.customCleanRules[0].pattern).toBe('广告');

    bootstrapImpl = async () => ({
      settings: {
        ...DEFAULT_SETTINGS,
        fontSize: 'abc',
        customCleanRules: [null],
      } as unknown as AppSettings,
      books: [],
      sources: [],
      dataDir: '(test)',
    });
    await useReaderStore.getState().init(false);
    st = useReaderStore.getState();
    expect(st.settings.fontSize).toBe(DEFAULT_SETTINGS.fontSize);
    expect(st.settings.customCleanRules).toEqual([]);
  });

  test('loadChapter rejects negative / non-integer / out-of-range index before Panel branch (BUG-041)', async () => {
    mockWindow.__READER_PANEL_TAB__ = 'settings';
    useReaderStore.setState({
      activeBookId: 'book-a',
      chapters: [],
      chaptersBookId: 'book-a',
      chapterError: '目录拉取网络超时',
    });

    await useReaderStore.getState().loadChapter(-1);
    await useReaderStore.getState().loadChapter(NaN);
    await useReaderStore.getState().loadChapter(1.5);

    expect(navigateCalls).toEqual([]);
    expect(chapterContentCalls).toEqual([]);
    expect(useReaderStore.getState().chapterError).toBe('目录拉取网络超时');

    useReaderStore.setState({ chapters: makeToc('book-a') });
    await useReaderStore.getState().loadChapter(3);
    expect(navigateCalls).toEqual([]);

    await useReaderStore.getState().loadChapter(2);
    expect(navigateCalls.length).toBe(1);
    expect(navigateCalls[0].chapterIndex).toBe(2);
  });

  test('loadChapter failure records chapterErrorChapterIndex and retryFailedChapter retries it (BUG-015)', async () => {
    useReaderStore.setState({
      books: [makeBook('book-a')],
      activeBookId: 'book-a',
      chaptersBookId: 'book-a',
      chapters: makeToc('book-a'),
      loadedChapters: [makeContent('book-a', 0)],
      activeChapterIndex: 0,
    });

    let failNext = true;
    getChapterContentImpl = async (bookId, idx) => {
      if (idx === 1 && failNext) {
        throw new Error('模拟第2章网络超时');
      }
      return makeContent(bookId, idx);
    };

    await useReaderStore.getState().loadChapter(1, false, 0);
    let st = useReaderStore.getState();
    expect(st.chapterError).toContain('模拟第2章网络超时');
    expect(st.chapterErrorChapterIndex).toBe(1);
    expect(st.activeChapterIndex).toBe(0);

    chapterContentCalls = [];
    failNext = false;
    await useReaderStore.getState().retryFailedChapter();

    st = useReaderStore.getState();
    expect(chapterContentCalls).toEqual([{ bookId: 'book-a', chapterIndex: 1 }]);
    expect(st.activeChapterIndex).toBe(1);
    expect(st.loadedChapters[0].chapterIndex).toBe(1);
    expect(st.chapterError).toBeNull();
    expect(st.chapterErrorChapterIndex).toBeNull();

    // Fallback to activeChapterIndex when no chapter error target recorded.
    useReaderStore.setState({ chapterErrorChapterIndex: null, activeChapterIndex: 2 });
    chapterContentCalls = [];
    await useReaderStore.getState().retryFailedChapter();
    expect(chapterContentCalls).toEqual([{ bookId: 'book-a', chapterIndex: 2 }]);
  });

  test('setActiveModal catches openPanelWindow IPC rejection with toast and no pageerror (BUG-020)', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      openPanelWindowImpl = async () => {
        throw new Error('打开独立管理窗口失败: 模拟 WebView 创建失败');
      };
      useReaderStore.getState().setActiveModal('sources');
      await flushTicks(8);

      const toast = useReaderStore.getState().toast;
      expect(toast).not.toBeNull();
      expect(toast?.kind).toBe('error');
      expect(toast?.text).toContain('打开管理面板失败');
      expect(toast?.text).toContain('模拟 WebView 创建失败');
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  test('Panel navigateMainWindow rejection is caught without unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      mockWindow.__READER_PANEL_TAB__ = 'settings';
      navigateMainWindowImpl = async () => {
        throw new Error('navigate IPC failed');
      };
      useReaderStore.setState({
        activeBookId: 'book-a',
        chapters: makeToc('book-a'),
        chaptersBookId: 'book-a',
      });
      await useReaderStore.getState().loadChapter(1);
      await flushTicks(6);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  test('clearBookMemory returns boolean, keeps counts on failure, clears on success (BUG-033)', async () => {
    useReaderStore.setState({
      memoryCountsByBook: { 'book-a': 2 },
      memorizedChaptersByBook: { 'book-a': [0, 1] },
    });

    expect(await useReaderStore.getState().clearBookMemory('')).toBe(false);
    expect(aiClearMemoryCalls).toEqual([]);

    aiClearBookMemoryImpl = async () => {
      throw new Error('模拟磁盘 EBUSY');
    };
    const failedOk = await useReaderStore.getState().clearBookMemory('book-a');
    expect(failedOk).toBe(false);
    expect(useReaderStore.getState().memoryCountsByBook['book-a']).toBe(2);
    expect(useReaderStore.getState().memorizedChaptersByBook['book-a']).toEqual([0, 1]);
    expect(useReaderStore.getState().toast?.kind).toBe('error');

    aiClearBookMemoryImpl = async () => {};
    const ok = await useReaderStore.getState().clearBookMemory('book-a');
    expect(ok).toBe(true);
    expect(useReaderStore.getState().memoryCountsByBook['book-a']).toBeUndefined();
    expect(useReaderStore.getState().memorizedChaptersByBook['book-a']).toBeUndefined();
    expect(useReaderStore.getState().toast?.kind).toBe('success');
  });
});
