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
  static rejectPendingPlayOnPause = false;
  static nextPlayHandler: ((a: MockAudio) => Promise<void>) | null = null;

  preload = '';
  src = '';
  paused = true;
  ended = false;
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
    if (MockAudio.autoEnd) queueMicrotask(() => this.emit('ended'));
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
    if (MockAudio.rejectPendingPlayOnPause && this.pendingReject) {
      const rej = this.pendingReject;
      this.pendingReject = null;
      queueMicrotask(() => rej(new DOMException('interrupted by pause', 'AbortError')));
    }
  }
  emit(type: 'ended' | 'error' | 'pause') {
    if (type === 'ended') {
      this.paused = true;
      this.ended = true;
    } else if (type === 'pause') {
      this.paused = true;
    }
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
let synthImpl: (text: string, params: any) => Promise<ArrayBuffer> = async () => new ArrayBuffer(16);

const ttsApiAbs = path.resolve(import.meta.dir, '../src/tts/ttsApi.ts');
mock.module(ttsApiAbs, () => ({
  ttsSynthesize: (text: string, params: any) => {
    synthCalls.push({ text, params: { ...params } });
    return synthImpl(text, params);
  },
  ttsPrefetch: async () => undefined,
  ttsListVoices: async () => [],
  ttsCacheSize: async () => 0,
  ttsClearCache: async () => 0,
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

    // 3 consecutive synthesis failures clear MediaSession cleanly
    const origSetTimeout = globalThis.setTimeout;
    (globalThis as any).setTimeout = (fn: any, ms?: number, ...args: any[]) =>
      origSetTimeout(fn, typeof ms === 'number' && ms >= 800 ? 1 : ms, ...args);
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
      globalThis.setTimeout = origSetTimeout;
    }
  });
});
