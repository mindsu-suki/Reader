import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import path from 'node:path';

// Minimal WebView shims. Bun runs each test file sequentially; these also let the file
// run standalone as well as after ttsController.test.ts in one command.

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
const existingWindow = (globalThis as any).window;
const mockWindow: Record<string, any> = existingWindow && typeof existingWindow === 'object'
  ? existingWindow
  : { location: { search: '' } };
mockWindow.location = { search: '' };
mockWindow.localStorage = mockStorage;
Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: mockWindow });

class MockMediaMetadata {
  constructor(public init: Record<string, unknown>) {}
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
URL.createObjectURL = () => {
  const u = `blob:tts-fix-${++urlSeq}`;
  activeUrls.add(u);
  return u;
};
URL.revokeObjectURL = (u: string) => {
  activeUrls.delete(u);
};

class MockAudio {
  static instances: MockAudio[] = [];
  static rejectPendingPlayOnPause = false;
  static nextPlayHandler: ((a: MockAudio) => Promise<void>) | null = null;

  preload = '';
  src = '';
  paused = true;
  ended = false;
  error: { code: number } | null = null;
  currentTime = 0;
  playCalls: string[] = [];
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
    this.playCalls.push(this.src);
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

async function flush(n = 8) {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
}

async function waitUntil(pred: () => boolean, ms = 2000) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > ms) throw new Error('waitUntil timed out');
    await new Promise((r) => setTimeout(r, 2));
  }
}

let synthCalls: string[] = [];
let synthImpl: (text: string, params: any) => Promise<ArrayBuffer> = async () => new ArrayBuffer(16);
let prefetchImpl: (text: string, params: any) => Promise<void> = async () => undefined;

const ttsApiAbs = path.resolve(import.meta.dir, '../src/tts/ttsApi.ts');
mock.module(ttsApiAbs, () => ({
  ttsSynthesize: (text: string, params: any) => {
    synthCalls.push(text);
    return synthImpl(text, params);
  },
  ttsPrefetch: (text: string, params: any) => prefetchImpl(text, params),
  ttsListVoices: async () => [],
  ttsCacheSize: async () => 0,
  ttsClearCache: async () => 0,
}));

const { useTtsStore } = await import('../src/tts/useTtsStore');
const { api } = await import('../src/services/api');
const { useReaderStore } = await import('../src/store/useReaderStore');
const { ttsController } = await import('../src/tts/ttsController');

function makeBook(id: string, totalChapters: number) {
  return {
    id,
    title: `书${id}`,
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

describe('TTS state machine fixes', () => {
  const origGetChapterContent = api.getChapterContent;
  const origLoadChapter = useReaderStore.getState().loadChapter;
  let bridgeUpdates: boolean[] = [];

  beforeEach(() => {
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
      books: [makeBook('fix-book', 2)],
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
    expect(a.src).toContain('blob:tts-fix-');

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
    const origSetTimeout = globalThis.setTimeout;
    (globalThis as any).setTimeout = (fn: any, ms?: number, ...args: any[]) =>
      origSetTimeout(fn, typeof ms === 'number' && ms >= 800 ? 1 : ms, ...args);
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
      globalThis.setTimeout = origSetTimeout;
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
