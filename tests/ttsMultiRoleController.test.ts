import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import path from 'node:path';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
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

const storage = new MemoryStorage();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storage });
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  writable: true,
  value: { location: { search: '' }, localStorage: storage },
});
Object.defineProperty(globalThis, 'MediaMetadata', {
  configurable: true,
  writable: true,
  value: class MockMediaMetadata {
    title = '';
    artist = '';
    album = '';
  },
});
const mediaSession = {
  metadata: null as unknown,
  playbackState: 'none',
  setActionHandler() {},
};
Object.defineProperty(globalThis.navigator, 'mediaSession', {
  configurable: true,
  writable: true,
  value: mediaSession,
});
let urlSeq = 0;
URL.createObjectURL = () => `blob:multi-${++urlSeq}`;
URL.revokeObjectURL = () => {};

class MockAudio {
  static autoEnd = true;
  static endDelayMs = 2;
  static instances: MockAudio[] = [];
  src = '';
  paused = true;
  ended = false;
  error: unknown = null;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  listeners = new Map<string, Set<() => void>>();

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
  load() {}
  pause() {
    this.paused = true;
    for (const fn of this.listeners.get('pause') ?? []) fn();
  }
  play(): Promise<void> {
    this.paused = false;
    this.ended = false;
    if (MockAudio.autoEnd) {
      setTimeout(() => {
        this.emitEnded();
      }, MockAudio.endDelayMs);
    }
    return Promise.resolve();
  }
  emitEnded() {
    this.paused = true;
    this.ended = true;
    for (const fn of Array.from(this.listeners.get('ended') ?? [])) fn();
  }
}
Object.defineProperty(globalThis, 'Audio', { configurable: true, writable: true, value: MockAudio });

interface SynthCall {
  text: string;
  params: { voice: string; rate: number; pitch: number; volume: number };
}
let synthCalls: SynthCall[] = [];
let prefetchCalls: Array<{ text: string; voice: string }> = [];
let analyzeCalls: Array<{
  previewOnly: boolean;
  chapterIndex: number;
  force?: boolean;
  pieces?: Array<{ id: number }>;
}> = [];
let analyzeImpl: (args: {
  previewOnly?: boolean;
  chapterIndex: number;
}) => Promise<unknown>;
const defaultAnalyzeImpl: typeof analyzeImpl = async (args) => ({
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
analyzeImpl = defaultAnalyzeImpl;

function defer<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const ttsApiAbs = path.resolve(import.meta.dir, '../src/tts/ttsApi.ts');
mock.module(ttsApiAbs, () => ({
  ttsSynthesize: async (text: string, params: SynthCall['params']) => {
    synthCalls.push({ text, params: { ...params } });
    return new ArrayBuffer(16);
  },
  ttsPrefetch: async (text: string, params: { voice: string }) => {
    prefetchCalls.push({ text, voice: params.voice });
  },
  ttsListVoices: async () => [],
  ttsCacheSize: async () => 0,
  ttsClearCache: async () => 0,
}));

const rolesApiAbs = path.resolve(import.meta.dir, '../src/tts/ttsRolesApi.ts');
mock.module(rolesApiAbs, () => ({
  ttsAnalyzeChapter: async (args: {
    previewOnly?: boolean;
    chapterIndex: number;
    force?: boolean;
    pieces?: Array<{ id: number }>;
  }) => {
    analyzeCalls.push({
      previewOnly: Boolean(args.previewOnly),
      chapterIndex: args.chapterIndex,
      force: Boolean(args.force),
      pieces: args.pieces,
    });
    return analyzeImpl(args);
  },
  ttsCancelAnalysis: async () => true,
  ttsGetCharacters: async () => ({ characters: [], stats: {}, templates: [] }),
  ttsUpdateCharacterVoice: async () => ({}),
  ttsResetCharacterVoice: async () => ({}),
  ttsClearAnalysisCache: async () => true,
}));

const { useTtsStore, DEFAULT_TTS_SETTINGS } = await import('../src/tts/useTtsStore');
const { useReaderStore } = await import('../src/store/useReaderStore');
const { api } = await import('../src/services/api');
const { ttsController } = await import('../src/tts/ttsController');

const origGetChapterContent = api.getChapterContent;
const origLoadChapter = useReaderStore.getState().loadChapter;

async function waitFor(pred: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

beforeEach(() => {
  ttsController.stop();
  const ctrl = ttsController as unknown as {
    audio: HTMLAudioElement | null;
    inflight: Map<string, Promise<void>>;
  };
  ctrl.audio = null;
  ctrl.inflight.clear();
  MockAudio.instances = [];
  synthCalls = [];
  prefetchCalls = [];
  analyzeCalls = [];
  analyzeImpl = defaultAnalyzeImpl;
  MockAudio.autoEnd = true;
  MockAudio.endDelayMs = 2;
  storage.clear();
  useTtsStore.setState({
    settings: {
      ...DEFAULT_TTS_SETTINGS,
      readMode: 'multi',
      narratorVoice: 'zh-CN-YunjianNeural',
      smartEmotion: true,
    },
    status: 'idle',
    bookId: null,
    paragraphIndex: -1,
    segmentIndex: 0,
    segmentCount: 0,
    currentSpeaker: '',
    currentSpeakerTier: '',
    analysisStatus: 'idle',
  });
  useReaderStore.setState({
    activeBookId: 'book-x',
    activeChapterIndex: 0,
    autoScroll: false,
    jumpNonce: 0,
    books: [
      {
        id: 'book-x',
        title: '测试书',
        author: '作者',
        kind: 'txt',
        pathOrUrl: '',
        sourceId: null,
        sourceName: '',
        disguiseFilename: '',
        totalChapters: 3,
        currentChapter: 0,
        scrollRatio: 0,
        lastReadAt: '',
        bookmarks: [],
        legadoServer: null,
      },
    ],
    chapters: [
      { index: 0, title: '第1章 重逢', url: '', cached: true },
      { index: 1, title: '第2章 同行', url: '', cached: true },
    ],
    loadedChapters: [],
    loadChapter: async () => {},
  });
  api.getChapterContent = async (bookId, idx) => ({
    bookId,
    chapterIndex: idx,
    title: `第${idx + 1}章 重逢`,
    paragraphs: ['林凡推门而入，柳如烟正坐在窗前。“你终于来了。”柳如烟冷冷地说道。'],
    rawCharCount: 30,
    cleanedAdsCount: 0,
    fromCache: true,
  });
});

afterEach(() => {
  ttsController.stop();
  api.getChapterContent = origGetChapterContent;
  useReaderStore.setState({ loadChapter: origLoadChapter });
});

describe('ttsController multi-role playback', () => {
  test('switches narration and character voices with emotion offsets and commits once', async () => {
    await ttsController.start({ bookId: 'book-x', chapterIndex: 0 });
    await waitFor(() => ttsController.playingBookId === null, 5000);

    const voicesUsed = new Set(synthCalls.map((c) => c.params.voice));
    expect(voicesUsed.has('zh-CN-YunjianNeural')).toBe(true);
    expect(voicesUsed.has('zh-CN-XiaoxiaoNeural')).toBe(true);

    const femaleCall = synthCalls.find((c) => c.params.voice === 'zh-CN-XiaoxiaoNeural');
    expect(femaleCall).toBeDefined();
    expect(femaleCall!.params.pitch).toBe(-5 + -3); // char pitch (-5) + cold pitch (-3)
    expect(femaleCall!.params.rate).toBe(-6 + -5); // char rate (-6) + cold rate (-5)

    expect(analyzeCalls.filter((c) => c.previewOnly).length).toBeGreaterThanOrEqual(1);
    expect(analyzeCalls.some((c) => !c.previewOnly)).toBe(true);
  });

  test('falls back to narrator voice when AI analysis never resolves (bounded wait budget)', async () => {
    analyzeImpl = () => new Promise(() => {});
    useTtsStore.getState().updateSettings({ sleepMinutes: -1 });
    await ttsController.start({ bookId: 'book-x', chapterIndex: 0 });
    const startedAt = Date.now();
    // Chapter has multiple pieces (title + narration + dialogue); total extra AI wait for
    // the chapter must not exceed the 3s chapter budget (not 3s per line).
    await waitFor(() => ttsController.playingBookId === null, 4000);
    const elapsed = Date.now() - startedAt;
    expect(elapsed).toBeLessThan(3800);
    expect(synthCalls.length).toBeGreaterThanOrEqual(2);
    expect(synthCalls.every((c) => c.params.voice === 'zh-CN-YunjianNeural')).toBe(true);
  }, 6000);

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
    analyzeImpl = (args) =>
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
    await waitFor(() => ttsController.playingBookId === null, 8000);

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
    await waitFor(() => ttsController.playingBookId === null, 5000);

    const previewCall = analyzeCalls.find((c) => c.previewOnly);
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
    analyzeImpl = async (args) => {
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
    await waitFor(
      () =>
        useTtsStore.getState().status === 'playing' &&
        useTtsStore.getState().segmentIndex === 0 &&
        useTtsStore.getState().analysisStatus === 'ready',
      3000,
    );
    expect(MockAudio.instances.length).toBe(1);
    expect(synthCalls.some((c) => c.text.includes('第二句'))).toBe(false);

    const beforeRefresh = analyzeCalls.length;
    const previewCallsBefore = analyzeCalls.filter((c) => c.previewOnly).length;
    cacheUpdated = true;
    await ttsController.refreshRoleVoices();

    const refreshCalls = analyzeCalls.slice(beforeRefresh);
    expect(refreshCalls.length).toBeGreaterThanOrEqual(1);
    expect(refreshCalls.every((c) => !c.previewOnly && !c.force)).toBe(true);
    expect(analyzeCalls.filter((c) => c.previewOnly).length).toBe(previewCallsBefore);

    const audio = MockAudio.instances[0];
    audio.emitEnded();
    await waitFor(
      () => useTtsStore.getState().segmentIndex === 1 && useTtsStore.getState().status === 'playing',
      3000,
    );
    expect(synthCalls.find((c) => c.text.includes('第一句'))?.params.voice).toBe('zh-CN-YunxiNeural');

    audio.emitEnded();
    await waitFor(
      () => useTtsStore.getState().segmentIndex === 2 && useTtsStore.getState().status === 'playing',
      3000,
    );
    expect(synthCalls.find((c) => c.text.includes('柳如烟看着他'))?.params.voice).toBe(
      'zh-CN-YunjianNeural',
    );

    audio.emitEnded();
    await waitFor(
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
    analyzeImpl = async (args) => {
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
      await waitFor(() => nextPreviewRequested, 3000);
      await waitFor(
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

      await waitFor(() => prefetchCalls.some((c) => c.text.includes('下一章第一句')), 3000);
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
