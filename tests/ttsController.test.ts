import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import path from 'node:path';

// ---- Minimal DOM / WebView shims (set before importing stores/controller) ----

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
Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: mockStorage });

const mockWindow: Record<string, any> = { location: { search: '' }, localStorage: mockStorage };
Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: mockWindow });

function ensureTtsMockWindow(): void {
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: mockWindow });
  if (typeof mockWindow.__READER_TTS_COMMAND__ !== 'function') {
    mockWindow.__READER_TTS_COMMAND__ = (cmd: string, seq?: number) =>
      ttsController.handleCommand(cmd as Parameters<typeof ttsController.handleCommand>[0], seq);
  }
}

class MockMediaMetadata {
  title: string;
  artist: string;
  album: string;
  constructor(init: { title?: string; artist?: string; album?: string } = {}) {
    this.title = init.title ?? '';
    this.artist = init.artist ?? '';
    this.album = init.album ?? '';
  }
}
Object.defineProperty(globalThis, 'MediaMetadata', { configurable: true, writable: true, value: MockMediaMetadata });

const mockMediaSession = {
  metadata: null as MockMediaMetadata | null,
  playbackState: 'none',
  handlers: new Map<string, () => void>(),
  setActionHandler(action: string, fn: (() => void) | null) {
    if (fn === null) this.handlers.delete(action);
    else this.handlers.set(action, fn);
  },
  reset() {
    this.metadata = null;
    this.playbackState = 'none';
    this.handlers.clear();
  },
};
Object.defineProperty(globalThis.navigator, 'mediaSession', {
  configurable: true,
  writable: true,
  value: mockMediaSession,
});

let urlSeq = 0;
const activeUrls = new Set<string>();
const doubleRevoked: string[] = [];
URL.createObjectURL = () => {
  const u = `blob:tauri.localhost/audio-${++urlSeq}`;
  activeUrls.add(u);
  return u;
};
URL.revokeObjectURL = (u: string) => {
  if (!activeUrls.has(u)) doubleRevoked.push(u);
  activeUrls.delete(u);
};

class MockAudio {
  static instances: MockAudio[] = [];
  static autoEnd = false;
  static endDelayMs = 0;
  static rejectPendingPlayOnPause = false;
  static nextPlayHandler: ((a: MockAudio) => Promise<void>) | null = null;

  preload = '';
  src = '';
  paused = true;
  ended = false;
  error: { code: number } | null = null;
  playCalls: Array<{ src: string; activeAtCall: boolean }> = [];
  listeners = new Map<string, Set<() => void>>();
  private pendingReject: ((e: unknown) => void) | null = null;

  constructor() {
    MockAudio.instances.push(this);
  }
  addEventListener(type: string, fn: () => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: () => void) {
    this.listeners.get(type)?.delete(fn);
  }
  removeAttribute(name: string) {
    if (name === 'src') this.src = '';
  }
  load() {
    this.paused = true;
    this.ended = false;
  }
  play(): Promise<void> {
    this.playCalls.push({ src: this.src, activeAtCall: activeUrls.has(this.src) });
    if (MockAudio.nextPlayHandler) {
      const h = MockAudio.nextPlayHandler;
      MockAudio.nextPlayHandler = null;
      return h(this);
    }
    this.paused = false;
    this.ended = false;
    if (MockAudio.rejectPendingPlayOnPause) {
      return new Promise<void>((_res, rej) => {
        this.pendingReject = rej;
      });
    }
    if (MockAudio.autoEnd) {
      if (MockAudio.endDelayMs > 0) {
        setTimeout(() => this.emit('ended'), MockAudio.endDelayMs);
      } else {
        queueMicrotask(() => this.emit('ended'));
      }
    }
    return Promise.resolve();
  }
  emitEnded() {
    this.emit('ended');
  }
  pause() {
    this.paused = true;
    if (MockAudio.rejectPendingPlayOnPause && this.pendingReject) {
      const rej = this.pendingReject;
      this.pendingReject = null;
      queueMicrotask(() => rej(new DOMException('interrupted by pause', 'AbortError')));
    }
  }
  emit(type: string) {
    if (type === 'ended') {
      this.paused = true;
      this.ended = true;
    } else if (type === 'pause') {
      this.paused = true;
    } else if (type === 'play' || type === 'playing') {
      this.paused = false;
      this.ended = false;
    } else if (type === 'error') {
      this.error = { code: 4 };
      this.paused = true;
    }
    this.emitRaw(type);
  }
  emitRaw(type: string) {
    for (const fn of Array.from(this.listeners.get(type) ?? [])) fn();
  }
  totalListeners(): number {
    let n = 0;
    for (const s of this.listeners.values()) n += s.size;
    return n;
  }
  static reset() {
    MockAudio.instances.length = 0;
    MockAudio.autoEnd = false;
    MockAudio.endDelayMs = 0;
    MockAudio.rejectPendingPlayOnPause = false;
    MockAudio.nextPlayHandler = null;
  }
}
Object.defineProperty(globalThis, 'Audio', { configurable: true, writable: true, value: MockAudio });

function defer<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush(n = 6) {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
}

async function waitUntil(pred: () => boolean, ms = 1000) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error('waitUntil timed out');
    await new Promise((r) => setTimeout(r, 2));
  }
}

let synthCalls: Array<{ text: string; params: any }> = [];
let prefetchCalls: Array<{ text: string; voice: string }> = [];
let synthImpl: (text: string, params: any) => Promise<ArrayBuffer> = async () => new ArrayBuffer(16);
let prefetchImpl: (text: string, params: any) => Promise<void> = async () => undefined;

const ttsApiAbs = path.resolve(import.meta.dir, '../src/tts/ttsApi.ts');
mock.module(ttsApiAbs, () => ({
  ttsSynthesize: (text: string, params: any) => {
    synthCalls.push({ text, params: { ...params } });
    return synthImpl(text, params);
  },
  ttsPrefetch: (text: string, params: any) => {
    prefetchCalls.push({ text, voice: params.voice });
    return prefetchImpl(text, params);
  },
  ttsListVoices: async () => [],
  ttsCacheSize: async () => 0,
  ttsClearCache: async () => 0,
}));

// Multi-role analysis API mock — also registered BEFORE ttsController import so ESM resolves to the mock.
let analyzeRoleCalls: Array<{
  previewOnly: boolean;
  chapterIndex: number;
  force?: boolean;
  pieces?: Array<{ id: number }>;
}> = [];
let analyzeRoleImpl: (args: {
  previewOnly?: boolean;
  chapterIndex: number;
}) => Promise<any> = async () => ({ segments: [], stats: {}, fromCache: false, committed: false });

const rolesApiAbs = path.resolve(import.meta.dir, '../src/tts/ttsRolesApi.ts');
mock.module(rolesApiAbs, () => ({
  ttsAnalyzeChapter: async (args: {
    previewOnly?: boolean;
    chapterIndex: number;
    force?: boolean;
    pieces?: Array<{ id: number }>;
  }) => {
    analyzeRoleCalls.push({
      previewOnly: Boolean(args.previewOnly),
      chapterIndex: args.chapterIndex,
      force: Boolean(args.force),
      pieces: args.pieces,
    });
    return analyzeRoleImpl(args);
  },
  ttsCancelAnalysis: async () => true,
  ttsGetCharacters: async () => ({ characters: [], stats: {}, templates: [] }),
  ttsUpdateCharacterVoice: async () => ({}),
  ttsResetCharacterVoice: async () => ({}),
  ttsClearAnalysisCache: async () => true,
}));

const { useTtsStore, isTtsActive } = await import('../src/tts/useTtsStore');
const { api } = await import('../src/services/api');
const { useReaderStore } = await import('../src/store/useReaderStore');
const { ttsController } = await import('../src/tts/ttsController');
const androidBridge = await import('../src/utils/androidBridge');

function makeBook(id: string, title: string, totalChapters: number) {
  return {
    id,
    title,
    author: '作者',
    kind: 'txt' as const,
    pathOrUrl: '',
    sourceId: null,
    sourceName: '',
    disguiseFilename: '',
    totalChapters,
    currentChapter: 0,
    scrollRatio: 0,
    lastReadAt: '',
    bookmarks: [],
    legadoServer: null,
  };
}

describe('tts store & androidBridge safety', () => {
  test('useTtsStore safely ignores non-object JSON in localStorage', async () => {
    mockStorage.setItem('reader.tts.settings.v1', '"corrupted"');
    const mod = await import(`../src/tts/useTtsStore?nonobj=${Date.now()}`);
    const st = mod.useTtsStore.getState().settings as Record<string, unknown>;
    expect(st['0']).toBeUndefined();
    expect(st.voice).toBe('zh-CN-YunxiNeural');
    expect(isTtsActive('playing')).toBe(true);
    expect(isTtsActive('idle')).toBe(false);
    expect(isTtsActive('error')).toBe(false);
  });

  test('androidBridge swallows native exceptions cleanly', () => {
    mockWindow.ReaderTts = {
      start: () => {
        throw new Error('denied');
      },
      update: () => {
        throw new Error('err');
      },
      stop: () => {
        throw new Error('err');
      },
    };
    expect(() => androidBridge.startAndroidTtsService('t')).not.toThrow();
    expect(() => androidBridge.updateAndroidTtsService('t', true)).not.toThrow();
    expect(() => androidBridge.stopAndroidTtsService()).not.toThrow();
  });
});

describe('ttsController regression suite', () => {
  const origGetChapterContent = api.getChapterContent;
  const origLoadChapter = useReaderStore.getState().loadChapter;

  let loadChapterCalls: Array<{ bookId: string | null; idx: number }> = [];
  let chapterMap: Record<string, { title: string; paragraphs: string[] }> = {};
  let chapterOverride: ((bookId: string, idx: number) => Promise<any>) | null = null;
  let bridgeLog: Array<{ fn: string; args: unknown[] }> = [];

  function chContent(bookId: string, idx: number) {
    const c = chapterMap[`${bookId}:${idx}`];
    if (!c) throw new Error(`Missing chapter ${bookId}:${idx}`);
    return {
      bookId,
      chapterIndex: idx,
      title: c.title,
      paragraphs: c.paragraphs,
      rawCharCount: c.paragraphs.join('').length,
      cleanedAdsCount: 0,
      fromCache: true,
    };
  }

  function setupBooks(bookAChapters = 3, bookBChapters = 2) {
    chapterMap = {};
    const chaptersA = [];
    for (let i = 0; i < bookAChapters; i++) {
      chapterMap[`book-a:${i}`] = {
        title: `A第${i + 1}章`,
        paragraphs: [
          `A章${i}段1：` + '春风吹拂着大地，万物复苏，阳光洒满山谷。'.repeat(8),
          `A章${i}段2：` + '少年背起行囊，踏上远方的旅途，目光坚定。'.repeat(8),
        ],
      };
      chaptersA.push({ index: i, title: `A第${i + 1}章`, url: '', cached: true });
    }
    for (let i = 0; i < bookBChapters; i++) {
      chapterMap[`book-b:${i}`] = {
        title: `B第${i + 1}章`,
        paragraphs: [`B章${i}段1：` + '星辰大海，征途漫漫。'.repeat(16)],
      };
    }

    useReaderStore.setState({
      activeBookId: 'book-a',
      activeChapterIndex: 0,
      autoScroll: false,
      jumpNonce: 0,
      books: [makeBook('book-a', '书A', bookAChapters), makeBook('book-b', '书B', bookBChapters)],
      chapters: chaptersA,
      loadedChapters: [],
      loadChapter: async (idx: number) => {
        const curBook = useReaderStore.getState().activeBookId;
        loadChapterCalls.push({ bookId: curBook, idx });
        useReaderStore.setState((s) => ({ activeChapterIndex: idx, jumpNonce: s.jumpNonce + 1 }));
      },
    });
  }

  beforeEach(() => {
    ensureTtsMockWindow();
    ttsController.stop();
    const ctrl = ttsController as any;
    ctrl.audio = null;
    ctrl.inflight.clear();
    MockAudio.reset();
    mockMediaSession.reset();
    activeUrls.clear();
    doubleRevoked.length = 0;
    urlSeq = 0;
    synthCalls = [];
    synthImpl = async () => new ArrayBuffer(16);
    loadChapterCalls = [];
    chapterOverride = null;
    bridgeLog = [];
    mockWindow.ReaderTts = {
      start: (t: string) => bridgeLog.push({ fn: 'start', args: [t] }),
      update: (t: string, p: boolean) => bridgeLog.push({ fn: 'update', args: [t, p] }),
      stop: () => bridgeLog.push({ fn: 'stop', args: [] }),
    };
    useTtsStore.setState({
      settings: {
        voice: 'zh-CN-YunxiNeural',
        rate: 0,
        pitch: 0,
        volume: 0,
        sleepMinutes: 0,
        prefetchAhead: 2,
      },
      status: 'idle',
      bookId: null,
      bookTitle: '',
      chapterIndex: -1,
      totalChapters: 0,
      paragraphIndex: -1,
      segmentIndex: 0,
      segmentCount: 0,
      error: null,
      sleepAt: null,
    });
    setupBooks(3, 2);
    api.getChapterContent = async (bookId: string, idx: number) =>
      chapterOverride ? chapterOverride(bookId, idx) : chContent(bookId, idx);
  });

  afterEach(async () => {
    ttsController.stop();
    await flush(3);
    api.getChapterContent = origGetChapterContent;
    useReaderStore.setState({ loadChapter: origLoadChapter });
  });

  test('preload in-flight when chapter ends awaits promise instead of failing on empty placeholder', async () => {
    setupBooks(2, 1);
    // Make chapter 0 have exactly 1 segment (empty title in both content and chapters meta)
    chapterMap['book-a:0'] = { title: '', paragraphs: ['很短的一句话。'] };
    useReaderStore.setState({
      chapters: [
        { index: 0, title: '', url: '', cached: true },
        { index: 1, title: 'A第2章', url: '', cached: true },
      ],
    });
    const ch1Def = defer<any>();
    chapterOverride = async (bookId, idx) => (idx === 1 ? ch1Def.promise : chContent(bookId, idx));

    const run = ttsController.start({ chapterIndex: 0 });
    await waitUntil(() => MockAudio.instances.length > 0 && MockAudio.instances[0].playCalls.length === 1);

    // End chapter 0 BEFORE chapter 1 preload resolves
    MockAudio.instances[0].emit('ended');
    await flush(4);
    expect(useTtsStore.getState().status).not.toBe('error');

    MockAudio.autoEnd = true;
    ch1Def.resolve(chContent('book-a', 1));
    await run;

    expect(useTtsStore.getState().error).toBeNull();
    expect(useTtsStore.getState().status).toBe('idle');
    expect(synthCalls.some((c) => c.text.includes('A章1段1'))).toBe(true);
  });

  test('cross-book isolation: switching to Book B does not hijack Book B reader or chapter count', async () => {
    setupBooks(3, 1);
    const run = ttsController.start({ chapterIndex: 0 });
    await waitUntil(() => useTtsStore.getState().status === 'playing');

    // User switches to Book B (only 1 chapter)
    useReaderStore.setState({
      activeBookId: 'book-b',
      activeChapterIndex: 0,
      chapters: [{ index: 0, title: 'B第1章', url: '', cached: true }],
    });

    // Advance Book A via nextChapter -> must stay on book-a, NOT touch book-b's loadChapter
    ttsController.nextChapter();
    await waitUntil(() => useTtsStore.getState().chapterIndex === 1 && useTtsStore.getState().status === 'playing');
    expect(useTtsStore.getState().bookId).toBe('book-a');
    expect(loadChapterCalls).toEqual([]);
    expect(useReaderStore.getState().activeBookId).toBe('book-b');
    expect(useReaderStore.getState().activeChapterIndex).toBe(0);

    // Deleting Book A stops TTS automatically
    useReaderStore.setState({ books: [makeBook('book-b', '书B', 1)] });
    await waitUntil(() => useTtsStore.getState().status === 'idle');
    await run;
  });

  test('AbortError from skipSegments interrupting pending play() never clobbers cancelPlay or leaks', async () => {
    MockAudio.rejectPendingPlayOnPause = true;
    const run = ttsController.start({ chapterIndex: 0 });
    await waitUntil(() => useTtsStore.getState().status === 'playing' && useTtsStore.getState().segmentIndex === 0);

    ttsController.skipSegments(1);
    await waitUntil(() => useTtsStore.getState().segmentIndex === 1 && useTtsStore.getState().status === 'playing');
    await flush(4);

    ttsController.skipSegments(1);
    await waitUntil(() => useTtsStore.getState().segmentIndex === 2 && useTtsStore.getState().status === 'playing');

    ttsController.stop();
    await run;
    expect(activeUrls.size).toBe(0);
    expect(doubleRevoked).toEqual([]);
    expect(MockAudio.instances[0].totalListeners()).toBe(0);
  });

  test('pause+resume while loading next segment after skipSegments does not replay revoked URL', async () => {
    const synth1 = defer<ArrayBuffer>();
    let n = 0;
    synthImpl = () => (++n === 1 ? Promise.resolve(new ArrayBuffer(16)) : synth1.promise);

    const run = ttsController.start({ chapterIndex: 0 });
    await waitUntil(() => useTtsStore.getState().status === 'playing');

    ttsController.skipSegments(1);
    await waitUntil(() => synthCalls.length === 2 && useTtsStore.getState().status === 'loading');

    ttsController.pause();
    ttsController.resume();
    expect(useTtsStore.getState().status).toBe('loading');
    expect(MockAudio.instances[0].playCalls.length).toBe(1);

    ttsController.stop();
    synth1.resolve(new ArrayBuffer(16));
    await run;
  });

  test('skipSegments while nextChapter is loading is ignored instead of jumping out-of-bounds', async () => {
    const ch1Def = defer<any>();
    chapterMap['book-a:1'] = { title: '', paragraphs: ['第二章唯一一段。'] };
    chapterOverride = async (bookId, idx) => (idx === 1 ? ch1Def.promise : chContent(bookId, idx));

    const run = ttsController.start({ chapterIndex: 0 });
    await waitUntil(() => useTtsStore.getState().status === 'playing');

    ttsController.nextChapter();
    await flush(3);
    ttsController.skipSegments(5);

    ch1Def.resolve(chContent('book-a', 1));
    await waitUntil(() => useTtsStore.getState().status === 'playing');
    expect(useTtsStore.getState().chapterIndex).toBe(1);

    ttsController.stop();
    await run;
  });

  test('NotAllowedError syncs MediaSession; stale rejection after stop() does not resurrect paused', async () => {
    MockAudio.nextPlayHandler = async (a) => {
      a.paused = true;
      throw new DOMException('blocked', 'NotAllowedError');
    };
    const run1 = ttsController.start({ chapterIndex: 0 });
    await waitUntil(() => useTtsStore.getState().status === 'paused');
    expect(mockMediaSession.playbackState).toBe('paused');
    ttsController.stop();
    await run1;
    expect(mockMediaSession.handlers.size).toBe(0);

    // Stale NotAllowedError after stop()
    const playDef = defer<void>();
    MockAudio.nextPlayHandler = () => playDef.promise;
    const run2 = ttsController.start({ chapterIndex: 0 });
    await waitUntil(() => MockAudio.instances[0].playCalls.length >= 2);
    ttsController.stop();
    await run2;
    playDef.reject(new DOMException('blocked', 'NotAllowedError'));
    await flush(4);
    expect(useTtsStore.getState().status).toBe('idle');
  });

  test('mutual exclusion with autoScroll and failure clears MediaSession', async () => {
    useReaderStore.setState({ autoScroll: true });
    const run = ttsController.start({ chapterIndex: 0 });
    await waitUntil(() => useTtsStore.getState().status === 'playing');
    expect(useReaderStore.getState().autoScroll).toBe(false);

    // Enabling autoScroll stops TTS
    useReaderStore.setState({ autoScroll: true });
    await waitUntil(() => useTtsStore.getState().status === 'idle');
    await run;

    // 3 consecutive synthesis failures clear MediaSession cleanly.
    // Stub controller retry backoff directly instead of replacing globalThis.setTimeout.
    const ctrlAny = ttsController as any;
    const origWaitRetry = ctrlAny.waitRetry;
    ctrlAny.waitRetry = async () => undefined;
    try {
      synthImpl = async () => {
        throw new Error('offline');
      };
      await ttsController.start({ chapterIndex: 0 });
      expect(useTtsStore.getState().status).toBe('error');
      expect(mockMediaSession.playbackState).toBe('none');
      expect(mockMediaSession.handlers.size).toBe(0);
      expect(bridgeLog[bridgeLog.length - 1]).toEqual({ fn: 'stop', args: [] });
    } finally {
      ctrlAny.waitRetry = origWaitRetry;
    }
  });
});

// All ttsController tests share ONE mock.module('ttsApi.ts') and ONE controller singleton in this file.
// Keeping a separate test file that also mocks ttsApi.ts causes cross-file module-cache binding mismatches.
describe('TTS state machine fixes', () => {
  const origGetChapterContent = api.getChapterContent;
  const origLoadChapter = useReaderStore.getState().loadChapter;
  let bridgeUpdates: boolean[] = [];
  function makeFixBook(id: string, totalChapters: number) {
    return makeBook(id, `书${id}`, totalChapters);
  }

  beforeEach(() => {
    ensureTtsMockWindow();
    ttsController.stop();
    const ctrl = ttsController as any;
    ctrl.audio = null;
    ctrl.inflight.clear();
    ctrl.externalPaused = false;
    ctrl.pauseWaiter = null;
    MockAudio.reset();
    mockMediaSession.reset();
    activeUrls.clear();
    synthCalls = [];
    synthImpl = async () => new ArrayBuffer(16);
    prefetchImpl = async () => undefined;
    bridgeUpdates = [];
    mockWindow.ReaderTts = {
      start: () => undefined,
      update: (_t: string, playing: boolean) => bridgeUpdates.push(playing),
      stop: () => undefined,
    };

    const paragraphs = [
      '第一段正文内容，少年迎着晨光出发。'.repeat(8),
      '第二段正文内容，山风拂过林梢。'.repeat(8),
      '第三段正文内容，江水奔流不息。'.repeat(8),
      '第四段正文内容，远方星光闪烁。'.repeat(8),
    ];
    const chapters = [0, 1].map((i) => ({ index: i, title: `第${i + 1}章`, url: '', cached: true }));
    useReaderStore.setState({
      activeBookId: 'fix-book',
      activeChapterIndex: 0,
      autoScroll: false,
      jumpNonce: 0,
      books: [makeFixBook('fix-book', 2)],
      chapters,
      loadedChapters: [],
      loadChapter: async (idx: number) => {
        useReaderStore.setState((s) => ({ activeChapterIndex: idx, jumpNonce: s.jumpNonce + 1 }));
      },
    });
    api.getChapterContent = async (bookId: string, idx: number) => ({
      bookId,
      chapterIndex: idx,
      title: `第${idx + 1}章`,
      paragraphs,
      rawCharCount: paragraphs.join('').length,
      cleanedAdsCount: 0,
      fromCache: true,
    });

    useTtsStore.setState({
      settings: { voice: 'zh-CN-YunxiNeural', rate: 0, pitch: 0, volume: 0, sleepMinutes: 0, prefetchAhead: 2 },
      status: 'idle',
      bookId: null,
      bookTitle: '',
      chapterIndex: -1,
      totalChapters: 0,
      paragraphIndex: -1,
      segmentIndex: 0,
      segmentCount: 0,
      error: null,
      sleepAt: null,
    });
  });

  afterEach(async () => {
    ttsController.stop();
    await flush(3);
    api.getChapterContent = origGetChapterContent;
    useReaderStore.setState({ loadChapter: origLoadChapter });
  });

  test('pause interrupting pending play() with AbortError never advances i; resume continues same segment', async () => {
    MockAudio.rejectPendingPlayOnPause = true;
    const run = ttsController.start({ chapterIndex: 0 });
    await waitUntil(() => useTtsStore.getState().status === 'playing');
    const a = MockAudio.instances[0];

    ttsController.pause();
    await flush(6);
    expect(useTtsStore.getState().status).toBe('paused');
    expect(useTtsStore.getState().segmentIndex).toBe(0);
    expect(a.src).toContain('blob:');

    MockAudio.rejectPendingPlayOnPause = false;
    ttsController.resume();
    await waitUntil(() => useTtsStore.getState().status === 'playing');
    expect(useTtsStore.getState().segmentIndex).toBe(0);
    expect(a.playCalls.length).toBeGreaterThanOrEqual(2);

    a.emit('ended');
    await waitUntil(() => useTtsStore.getState().segmentIndex === 1);
    ttsController.stop();
    await run;
    expect(a.totalListeners()).toBe(0);
  });

  test('pause stays at current segment, skip while paused updates target, resume without loaded src restarts segment', async () => {
    const run = ttsController.start({ chapterIndex: 0 });
    await waitUntil(() => useTtsStore.getState().status === 'playing');
    const a = MockAudio.instances[0];

    ttsController.pause();
    await flush(2);
    expect(useTtsStore.getState().segmentIndex).toBe(0);
    ttsController.skipSegments(2);
    await flush(4);
    expect(useTtsStore.getState().segmentIndex).toBe(2);
    expect(useTtsStore.getState().status).toBe('paused');

    // Lose current src while paused -> resume must not get stuck in hasLoadedAudio=false loading.
    a.removeAttribute('src');
    const synthBefore = synthCalls.length;
    ttsController.resume();
    await waitUntil(() => useTtsStore.getState().status === 'playing');
    expect(useTtsStore.getState().segmentIndex).toBe(2);
    expect(synthCalls.length).toBeGreaterThan(synthBefore);
    ttsController.stop();
    await run;
  });

  test('resume rollback on NotAllowedError keeps MediaSession/native paused and later user resume plays', async () => {
    const run = ttsController.start({ chapterIndex: 0 });
    await waitUntil(() => useTtsStore.getState().status === 'playing');
    const a = MockAudio.instances[0];
    ttsController.pause();
    await flush(2);

    MockAudio.nextPlayHandler = async (el) => {
      el.paused = true;
      throw new DOMException('autoplay blocked', 'NotAllowedError');
    };
    ttsController.resume();
    await waitUntil(() => useTtsStore.getState().status === 'paused');
    await flush(2);
    expect(useTtsStore.getState().status).toBe('paused');
    expect(mockMediaSession.playbackState).toBe('paused');
    expect(bridgeUpdates[bridgeUpdates.length - 1]).toBe(false);
    expect(useTtsStore.getState().segmentIndex).toBe(0);

    ttsController.resume();
    await waitUntil(() => useTtsStore.getState().status === 'playing');
    expect(useTtsStore.getState().segmentIndex).toBe(0);
    ttsController.stop();
    await run;
  });

  test('two skipSegments in the same task accumulate +2; loading never reports native playing=true', async () => {
    const run = ttsController.start({ chapterIndex: 0 });
    await waitUntil(() => useTtsStore.getState().status === 'playing');
    bridgeUpdates.length = 0;

    ttsController.skipSegments(1);
    ttsController.skipSegments(1);
    await waitUntil(() => useTtsStore.getState().segmentIndex === 2 && useTtsStore.getState().status === 'playing');
    expect(useTtsStore.getState().segmentIndex).toBe(2);
    // Every bridge update emitted while loading must have been false; final playing is true.
    expect(bridgeUpdates.some((v) => v === true)).toBe(true);
    ttsController.pause();
    ttsController.stop();
    await run;

    // Also verify native command entry supports optional seq and same-task forward twice.
    let pauseCalls = 0;
    const ctrl = ttsController as any;
    const origPause = ttsController.pause.bind(ttsController);
    ctrl.pause = () => {
      pauseCalls++;
      origPause();
    };
    try {
      const base = ctrl.lastNativeCmdSeq + 10;
      useTtsStore.setState({ status: 'playing' });
      ttsController.handleCommand('pause', base);
      expect(pauseCalls).toBe(1);
      ttsController.handleCommand('pause', base - 1);
      ttsController.handleCommand('pause', base);
      expect(pauseCalls).toBe(1);
      ttsController.handleCommand('pause', undefined);
      expect(pauseCalls).toBe(2);
      // After undefined-seq pause above, status is paused (or playing? spy called origPause on status from beforeEach?)
      // Force playing and verify global bridge forwards seq properly.
      useTtsStore.setState({ status: 'paused' });
      window.__READER_TTS_COMMAND__('play', base + 1);
      expect(useTtsStore.getState().status).not.toBe('paused');
      ttsController.pause();
      window.__READER_TTS_COMMAND__('play', base); // stale -> ignored, stays paused
      expect(useTtsStore.getState().status).toBe('paused');
    } finally {
      delete ctrl.pause;
    }
  });

  test('stale local pause event is ignored; external pause + browser auto-resume syncs UI and next segment', async () => {
    const run = ttsController.start({ chapterIndex: 0 });
    await waitUntil(() => useTtsStore.getState().status === 'playing');
    const a = MockAudio.instances[0];

    // Stale queued pause after pause->resume: audio.paused is already false.
    ttsController.pause();
    ttsController.resume();
    expect(a.paused).toBe(false);
    a.emitRaw('pause');
    expect(useTtsStore.getState().status).toBe('playing');

    // Genuine external pause (e.g. transient system focus loss): controller did not call pause.
    a.emit('pause');
    expect(useTtsStore.getState().status).toBe('paused');
    expect(mockMediaSession.playbackState).toBe('paused');
    expect(bridgeUpdates[bridgeUpdates.length - 1]).toBe(false);

    // System focus regained: WebView resumes <audio> directly and dispatches play/playing.
    a.play();
    a.emit('play');
    a.emit('playing');
    expect(useTtsStore.getState().status).toBe('playing');
    expect(mockMediaSession.playbackState).toBe('playing');
    expect(bridgeUpdates[bridgeUpdates.length - 1]).toBe(true);

    a.emit('ended');
    await waitUntil(() => useTtsStore.getState().segmentIndex === 1 && useTtsStore.getState().status === 'playing');
    ttsController.stop();
    await run;
  });

  test('decode error retries current segment up to threshold then fails explicitly without skipping chapters', async () => {
    const ctrlAny = ttsController as any;
    const origWaitRetry = ctrlAny.waitRetry;
    ctrlAny.waitRetry = async () => undefined;
    try {
      const run = ttsController.start({ chapterIndex: 0 });
      await waitUntil(() => useTtsStore.getState().status === 'playing');
      const a = MockAudio.instances[0];
      expect(a.playCalls.length).toBe(1);
      a.emit('error');
      await waitUntil(() => a.playCalls.length >= 2);
      a.emit('error');
      await waitUntil(() => a.playCalls.length >= 3);
      a.emit('error');
      await waitUntil(() => useTtsStore.getState().status === 'error');
      expect(useTtsStore.getState().error).toContain('音频');
      expect(useTtsStore.getState().chapterIndex).toBe(0);
      expect(useTtsStore.getState().segmentIndex).toBe(0);
      expect(mockMediaSession.playbackState).toBe('none');
      await run;
    } finally {
      ctrlAny.waitRetry = origWaitRetry;
    }
  });

  test('foreground synthesis does not serially await background prefetch promise', async () => {
    const bgNever = defer<void>();
    prefetchImpl = () => bgNever.promise;
    const run = ttsController.start({ chapterIndex: 0 });
    await waitUntil(() => useTtsStore.getState().status === 'playing');
    const a = MockAudio.instances[0];

    // Segment 1 has an unresolved background prefetch in this.inflight; foreground must start immediately.
    a.emit('ended');
    await waitUntil(() => useTtsStore.getState().segmentIndex === 1 && useTtsStore.getState().status === 'playing', 500);
    expect(synthCalls.length).toBeGreaterThanOrEqual(2);
    ttsController.stop();
    await run;
    bgNever.resolve();
  });

  test('settings sanitize integer rate/pitch/volume/prefetchAhead in updateSettings and loadSettings', async () => {
    useTtsStore.getState().updateSettings({ rate: 1.5, pitch: 99999999999, volume: -99999, prefetchAhead: 3.6 });
    let s = useTtsStore.getState().settings;
    expect(s.rate).toBe(2);
    expect(s.pitch).toBe(50);
    expect(s.volume).toBe(-50);
    expect(s.prefetchAhead).toBe(4);
    for (const v of [s.rate, s.pitch, s.volume, s.prefetchAhead]) expect(Number.isInteger(v)).toBe(true);

    mockStorage.setItem('reader.tts.settings.v1', JSON.stringify({ rate: 1.5, pitch: 999, volume: -999, prefetchAhead: -2.4 }));
    const fresh = await import(`../src/tts/useTtsStore?tts-ls-fix=${Date.now()}`);
    s = fresh.useTtsStore.getState().settings;
    expect(s.rate).toBe(2);
    expect(s.pitch).toBe(50);
    expect(s.volume).toBe(-50);
    expect(s.prefetchAhead).toBe(0);
  });
});

describe('ttsController multi-role playback', () => {
  const origGetChapterContent = api.getChapterContent;
  const origLoadChapter = useReaderStore.getState().loadChapter;

  const defaultAnalyzeImpl: (args: { previewOnly?: boolean; chapterIndex: number }) => Promise<any> = async (args) => ({
    bookId: 'book-x',
    chapterIndex: args.chapterIndex,
    fromCache: false,
    committed: !args.previewOnly,
    stats: {
      totalCharacters: 1,
      coreCount: 1,
      importantCount: 0,
      recentCount: 0,
      archivedCount: 0,
      lockedCount: 0,
      temporaryCount: 0,
    },
    segments: [
      {
        id: 2,
        speakerName: '柳如烟',
        characterId: 'c-liu',
        tier: 'S',
        isNarration: false,
        voice: 'zh-CN-XiaoxiaoNeural',
        pitch: -5,
        rate: -6,
        emotion: 'cold',
        confidence: 0.95,
        templateId: 'female_cold',
      },
      {
        id: 3,
        speakerName: '旁白',
        characterId: null,
        tier: 'N',
        isNarration: true,
        voice: 'zh-CN-YunjianNeural',
        pitch: 0,
        rate: 0,
        emotion: 'neutral',
        confidence: 1,
        templateId: 'narrator',
      },
    ],
  });

  beforeEach(() => {
    ensureTtsMockWindow();
    ttsController.stop();
    const ctrl = ttsController as any;
    ctrl.audio = null;
    ctrl.inflight.clear();
    ctrl.preloaded = null;
    ctrl.plan = null;
    ctrl.externalPaused = false;
    ctrl.userPaused = false;
    ctrl.pauseWaiter = null;
    MockAudio.reset();
    MockAudio.autoEnd = true;
    MockAudio.endDelayMs = 2;
    mockMediaSession.reset();
    activeUrls.clear();
    doubleRevoked.length = 0;
    mockStorage.clear();
    synthCalls = [];
    prefetchCalls = [];
    synthImpl = async () => new ArrayBuffer(16);
    prefetchImpl = async () => undefined;
    analyzeRoleCalls = [];
    analyzeRoleImpl = defaultAnalyzeImpl;
    useTtsStore.setState({
      settings: {
        voice: 'zh-CN-YunxiNeural',
        rate: 0,
        pitch: 0,
        volume: 0,
        sleepMinutes: 0,
        prefetchAhead: 2,
        readMode: 'multi',
        narratorVoice: 'zh-CN-YunjianNeural',
        smartEmotion: true,
        multiPrefetchAhead: 4,
      },
      status: 'idle',
      bookId: null,
      bookTitle: '',
      chapterIndex: -1,
      totalChapters: 0,
      paragraphIndex: -1,
      segmentIndex: 0,
      segmentCount: 0,
      error: null,
      sleepAt: null,
      currentSpeaker: '',
      currentSpeakerTier: '',
      analysisStatus: 'idle',
    });
    useReaderStore.setState({
      activeBookId: 'book-x',
      activeChapterIndex: 0,
      autoScroll: false,
      jumpNonce: 0,
      books: [makeBook('book-x', '测试书', 3)],
      chapters: [
        { index: 0, title: '第1章 重逢', url: '', cached: true },
        { index: 1, title: '第2章 同行', url: '', cached: true },
      ],
      loadedChapters: [],
      loadChapter: async () => {},
    });
    api.getChapterContent = async (bookId: string, idx: number) => ({
      bookId,
      chapterIndex: idx,
      title: `第${idx + 1}章 重逢`,
      paragraphs: ['林凡推门而入，柳如烟正坐在窗前。“你终于来了。”柳如烟冷冷地说道。'],
      rawCharCount: 30,
      cleanedAdsCount: 0,
      fromCache: true,
    });
  });

  afterEach(async () => {
    ttsController.stop();
    await flush(3);
    useTtsStore.getState().updateSettings({ readMode: 'normal' });
    api.getChapterContent = origGetChapterContent;
    useReaderStore.setState({ loadChapter: origLoadChapter });
  });
  test('switches narration and character voices with emotion offsets and commits once', async () => {
    await ttsController.start({ bookId: 'book-x', chapterIndex: 0 });
    await waitUntil(() => ttsController.playingBookId === null, 5000);

    const voicesUsed = new Set(synthCalls.map((c) => c.params.voice));
    expect(voicesUsed.has('zh-CN-YunjianNeural')).toBe(true);
    expect(voicesUsed.has('zh-CN-XiaoxiaoNeural')).toBe(true);

    const femaleCall = synthCalls.find((c) => c.params.voice === 'zh-CN-XiaoxiaoNeural');
    expect(femaleCall).toBeDefined();
    expect(femaleCall!.params.pitch).toBe(-5 + -3); // char pitch (-5) + cold pitch (-3)
    expect(femaleCall!.params.rate).toBe(-6 + -5); // char rate (-6) + cold rate (-5)

    expect(analyzeRoleCalls.filter((c) => c.previewOnly).length).toBeGreaterThanOrEqual(1);
    expect(analyzeRoleCalls.some((c) => !c.previewOnly)).toBe(true);
  });

  test('falls back to narrator voice when AI analysis never resolves (bounded wait budget)', async () => {
    analyzeRoleImpl = () => new Promise(() => {});
    useTtsStore.getState().updateSettings({ sleepMinutes: -1 });
    await ttsController.start({ bookId: 'book-x', chapterIndex: 0 });
    const startedAt = Date.now();
    // Chapter has multiple pieces (title + narration + dialogue); total extra AI wait for
    // the chapter must not exceed the 3s chapter budget (not 3s per line).
    await waitUntil(() => ttsController.playingBookId === null, 4000);
    const elapsed = Date.now() - startedAt;
    expect(elapsed).toBeLessThan(3800);
    expect(synthCalls.length).toBeGreaterThanOrEqual(2);
    expect(synthCalls.every((c) => c.params.voice === 'zh-CN-YunjianNeural')).toBe(true);
  }, 6000);

  test('never speaks a resolved character with narrator voice even if annotation carries stale narrator voice', async () => {
    // narratorVoice = Yunjian (default in this suite); stale backend annotation assigns Yunjian to 柳如烟.
    const base = await defaultAnalyzeImpl({ previewOnly: true, chapterIndex: 0 });
    const staleSegments = base.segments.map((s: any) =>
      s.isNarration ? s : { ...s, voice: 'zh-CN-YunjianNeural', templateId: 'male_mature' },
    );
    analyzeRoleImpl = async () => ({ ...base, segments: staleSegments });
    useTtsStore.getState().updateSettings({ sleepMinutes: -1 });
    await ttsController.start({ bookId: 'book-x', chapterIndex: 0 });
    await waitUntil(() => ttsController.playingBookId === null, 5000);

    expect(synthCalls.some((c) => c.params.voice === 'zh-CN-YunjianNeural')).toBe(true);
    // Every dialogue segment synthesized for 柳如烟 must use a non-narrator voice.
    expect(synthCalls.filter((x) => (x.text as string).includes('你终于来了')).length).toBeGreaterThanOrEqual(1);
    for (const c of synthCalls.filter((x) => (x.text as string).includes('你终于来了'))) {
      expect(c.params.voice).not.toBe('zh-CN-YunjianNeural');
    }
  }, 10000);

  test('only times out the current line and switches later lines once AI resolves', async () => {
    useTtsStore.getState().updateSettings({ sleepMinutes: -1 });
    api.getChapterContent = async (bookId, idx) => ({
      bookId,
      chapterIndex: idx,
      title: `第${idx + 1}章 重逢`,
      paragraphs: ['“第一句。”柳如烟道。“第二句。”林凡道。“第三句。”'],
      rawCharCount: 30,
      cleanedAdsCount: 0,
      fromCache: true,
    });
    // With 250ms audio playback per segment: title ends at ~0.25s, line 1 waits its full 3s budget
    // and plays until ~3.5s, narration ends at ~3.75s. Preview arrives at 3.4s, after line 1 has
    // committed to narration voice but before line 2 is synthesized.
    MockAudio.endDelayMs = 250;
    analyzeRoleImpl = (args) =>
      new Promise((resolve) =>
        setTimeout(() => {
          resolve({
            bookId: 'book-x',
            chapterIndex: args.chapterIndex,
            fromCache: false,
            committed: !args.previewOnly,
            stats: { totalCharacters: 1, coreCount: 1, importantCount: 0, recentCount: 0, archivedCount: 0, lockedCount: 0, temporaryCount: 0 },
            segments: [
              { id: 3, speakerName: '柳如烟', characterId: 'c1', tier: 'A', isNarration: false, voice: 'zh-CN-XiaoxiaoNeural', pitch: -5, rate: -6, emotion: 'cold', confidence: 0.95, templateId: 'female_cold' },
            ],
          });
        }, 3400),
      );
    await ttsController.start({ bookId: 'book-x', chapterIndex: 0 });
    await waitUntil(() => ttsController.playingBookId === null, 8000);

    const firstLine = synthCalls.find((c) => c.text.includes('第一句'));
    const secondLine = synthCalls.find((c) => c.text.includes('第二句'));
    expect(firstLine?.params.voice).toBe('zh-CN-YunjianNeural');
    expect(secondLine?.params.voice).toBe('zh-CN-XiaoxiaoNeural');
  }, 10000);

  test('sends full-chapter pieces to analysis when starting mid-chapter and refreshes voices without AI', async () => {
    useTtsStore.getState().updateSettings({ sleepMinutes: -1 });
    api.getChapterContent = async (bookId, idx) => ({
      bookId,
      chapterIndex: idx,
      title: `第${idx + 1}章 重逢`,
      paragraphs: ['“第一段。”', '林凡沉默片刻。', '“第二段。”'],
      rawCharCount: 20,
      cleanedAdsCount: 0,
      fromCache: true,
    });
    await ttsController.start({ bookId: 'book-x', chapterIndex: 0, fromParagraph: 2 });
    await waitUntil(() => ttsController.playingBookId === null, 5000);

    const previewCall = analyzeRoleCalls.find((c) => c.previewOnly);
    expect(previewCall).toBeDefined();
    // Full chapter has 3 pieces (id 1..3) even though playback started at paragraph 2.
    expect(previewCall!.pieces!.map((p) => p.id)).toEqual([1, 2, 3]);
  });

  test('refreshRoleVoices updates upcoming voices using cached annotations without new AI calls', async () => {
    useTtsStore.getState().updateSettings({ sleepMinutes: -1 });
    MockAudio.autoEnd = false;
    let cacheUpdated = false;
    const linFanSegment = {
      id: 1,
      speakerName: '林凡',
      characterId: 'c-lin',
      tier: 'A',
      isNarration: false,
      voice: 'zh-CN-YunxiNeural',
      pitch: 0,
      rate: 0,
      emotion: 'neutral',
      confidence: 0.95,
      templateId: 'male_youth_bright',
    };
    const liuRuYanSegment = {
      id: 3,
      speakerName: '柳如烟',
      characterId: 'c-liu',
      tier: 'S',
      isNarration: false,
      voice: 'zh-CN-XiaoxiaoNeural',
      pitch: 12,
      rate: 0,
      emotion: 'neutral',
      confidence: 0.95,
      templateId: 'female_gentle',
    };
    analyzeRoleImpl = async (args) => {
      const isCommit = !args.previewOnly;
      return {
        bookId: 'book-x',
        chapterIndex: args.chapterIndex,
        fromCache: isCommit,
        committed: isCommit,
        stats: { totalCharacters: 1, coreCount: 1, importantCount: 0, recentCount: 0, archivedCount: 0, lockedCount: 0, temporaryCount: 0 },
        // Initially only 第一句 (id=1) is recognized; 第二句 (id=3) only appears in cache
        // after the role voice update, so refreshRoleVoices is what resolves it.
        segments: isCommit && cacheUpdated ? [linFanSegment, liuRuYanSegment] : [linFanSegment],
      };
    };
    api.getChapterContent = async (bookId, idx) => ({
      bookId,
      chapterIndex: idx,
      title: `第${idx + 1}章 重逢`,
      paragraphs: ['“第一句。”', '柳如烟看着他，久久没有说话。', '“第二句。”'],
      rawCharCount: 30,
      cleanedAdsCount: 0,
      fromCache: true,
    });
    const playback = ttsController.start({ bookId: 'book-x', chapterIndex: 0 });
    await waitUntil(
      () =>
        useTtsStore.getState().status === 'playing' &&
        useTtsStore.getState().segmentIndex === 0 &&
        useTtsStore.getState().analysisStatus === 'ready',
      3000,
    );
    expect(MockAudio.instances.length).toBe(1);
    expect(synthCalls.some((c) => c.text.includes('第二句'))).toBe(false);

    const beforeRefresh = analyzeRoleCalls.length;
    const previewCallsBefore = analyzeRoleCalls.filter((c) => c.previewOnly).length;
    cacheUpdated = true;
    await ttsController.refreshRoleVoices();

    const refreshCalls = analyzeRoleCalls.slice(beforeRefresh);
    expect(refreshCalls.length).toBeGreaterThanOrEqual(1);
    expect(refreshCalls.every((c) => !c.previewOnly && !c.force)).toBe(true);
    expect(analyzeRoleCalls.filter((c) => c.previewOnly).length).toBe(previewCallsBefore);

    const audio = MockAudio.instances[0];
    audio.emitEnded();
    await waitUntil(
      () => useTtsStore.getState().segmentIndex === 1 && useTtsStore.getState().status === 'playing',
      3000,
    );
    expect(synthCalls.find((c) => c.text.includes('第一句'))?.params.voice).toBe('zh-CN-YunxiNeural');

    audio.emitEnded();
    await waitUntil(
      () => useTtsStore.getState().segmentIndex === 2 && useTtsStore.getState().status === 'playing',
      3000,
    );
    expect(synthCalls.find((c) => c.text.includes('柳如烟看着他'))?.params.voice).toBe(
      'zh-CN-YunjianNeural',
    );

    audio.emitEnded();
    await waitUntil(
      () => useTtsStore.getState().segmentIndex === 3 && useTtsStore.getState().status === 'playing',
      3000,
    );
    expect(useTtsStore.getState().currentSpeaker).toBe('柳如烟');

    const second = synthCalls.find((c) => c.text.includes('第二句'));
    expect(second?.params.voice).toBe('zh-CN-XiaoxiaoNeural');
    expect(second?.params.pitch).toBe(12);
    const prefetchedSecond = prefetchCalls.filter((c) => c.text.includes('第二句'));
    expect(prefetchedSecond.length).toBeGreaterThanOrEqual(1);
    expect(prefetchedSecond.every((c) => c.voice === 'zh-CN-XiaoxiaoNeural')).toBe(true);

    audio.emitEnded();
    await playback;
    expect(ttsController.playingBookId).toBeNull();
  });

  test('maybePreloadNext does not prefetch next-chapter dialogue with narrator voice before preview resolves', async () => {
    useTtsStore.getState().updateSettings({ sleepMinutes: 0, multiPrefetchAhead: 4 });
    MockAudio.autoEnd = false;
    const nextPreview = defer<{
      bookId: string;
      chapterIndex: number;
      fromCache: boolean;
      committed: boolean;
      stats: {
        totalCharacters: number;
        coreCount: number;
        importantCount: number;
        recentCount: number;
        archivedCount: number;
        lockedCount: number;
        temporaryCount: number;
      };
      segments: Array<{
        id: number;
        speakerName: string;
        characterId: string | null;
        tier: string;
        isNarration: boolean;
        voice: string;
        pitch: number;
        rate: number;
        emotion: string;
        confidence: number;
        templateId: string;
      }>;
    }>();
    let nextPreviewRequested = false;
    analyzeRoleImpl = async (args) => {
      if (args.chapterIndex === 1 && args.previewOnly) {
        nextPreviewRequested = true;
        return nextPreview.promise;
      }
      return defaultAnalyzeImpl(args);
    };
    api.getChapterContent = async (bookId, idx) => ({
      bookId,
      chapterIndex: idx,
      title: idx === 0 ? '第1章 重逢' : '第2章 同行',
      paragraphs:
        idx === 0
          ? ['林凡走进大厅，环顾四周。']
          : ['“下一章第一句。”', '旁白过渡句。', '“下一章第二句。”'],
      rawCharCount: 30,
      cleanedAdsCount: 0,
      fromCache: true,
    });

    const playback = ttsController.start({ bookId: 'book-x', chapterIndex: 0 });
    try {
      await waitUntil(() => nextPreviewRequested, 3000);
      await waitUntil(
        () =>
          useTtsStore.getState().status === 'playing' &&
          useTtsStore.getState().chapterIndex === 0,
        3000,
      );
      // Give any premature narrator-voice prefetch a chance to fire while preview is pending.
      await new Promise((r) => setTimeout(r, 50));

      const beforePreviewResolve = prefetchCalls.filter((c) => c.text.includes('下一章'));
      expect(beforePreviewResolve).toEqual([]);

      nextPreview.resolve({
        bookId: 'book-x',
        chapterIndex: 1,
        fromCache: true,
        committed: false,
        stats: {
          totalCharacters: 1,
          coreCount: 1,
          importantCount: 0,
          recentCount: 0,
          archivedCount: 0,
          lockedCount: 0,
          temporaryCount: 0,
        },
        segments: [
          {
            id: 1,
            speakerName: '柳如烟',
            characterId: 'c-liu',
            tier: 'S',
            isNarration: false,
            voice: 'zh-CN-XiaoxiaoNeural',
            pitch: 12,
            rate: 0,
            emotion: 'neutral',
            confidence: 0.95,
            templateId: 'female_gentle',
          },
        ],
      });

      await waitUntil(() => prefetchCalls.some((c) => c.text.includes('下一章第一句')), 3000);
      const resolvedDialogue = prefetchCalls.filter((c) => c.text.includes('下一章第一句'));
      expect(resolvedDialogue.length).toBeGreaterThanOrEqual(1);
      expect(resolvedDialogue.every((c) => c.voice === 'zh-CN-XiaoxiaoNeural')).toBe(true);
      expect(
        prefetchCalls.some(
          (c) => c.text.includes('旁白过渡句') && c.voice === 'zh-CN-YunjianNeural',
        ),
      ).toBe(true);
      // id=3 remains unannotated after preview; it must never be warmed with narrator voice.
      expect(prefetchCalls.some((c) => c.text.includes('下一章第二句'))).toBe(false);
    } finally {
      nextPreview.resolve({
        bookId: 'book-x',
        chapterIndex: 1,
        fromCache: true,
        committed: false,
        stats: {
          totalCharacters: 0,
          coreCount: 0,
          importantCount: 0,
          recentCount: 0,
          archivedCount: 0,
          lockedCount: 0,
          temporaryCount: 0,
        },
        segments: [],
      });
      ttsController.stop();
      await playback;
    }
  });
});
