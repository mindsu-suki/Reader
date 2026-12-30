import { api } from '../services/api';
import { useReaderStore } from '../store/useReaderStore';
import {
  startAndroidTtsService,
  stopAndroidTtsService,
  updateAndroidTtsService,
} from '../utils/androidBridge';
import { buildSegments, type TtsSegment } from './splitter';
import { ttsPrefetch, ttsSynthesize, type TtsParams } from './ttsApi';
import { isTtsActive, useTtsStore } from './useTtsStore';

type TtsCommand = 'play' | 'pause' | 'toggle' | 'next' | 'prev' | 'stop' | 'forward' | 'backward';

declare global {
  interface Window {
    /** Called by the native Android notification / media buttons. */
    __READER_TTS_COMMAND__?: (cmd: TtsCommand) => void;
  }
}

interface ChapterPlan {
  chapterIndex: number;
  title: string;
  segments: TtsSegment[];
}

interface PreloadedPlan {
  bookId: string;
  chapterIndex: number;
  promise: Promise<ChapterPlan | null>;
}

const MAX_CONSECUTIVE_FAILURES = 3;
const MEDIA_ACTIONS: MediaSessionAction[] = [
  'play',
  'pause',
  'stop',
  'nexttrack',
  'previoustrack',
  'seekforward',
  'seekbackward',
];

function sig(p: TtsParams): string {
  return `${p.voice}|${p.rate}|${p.pitch}|${p.volume}`;
}

/**
 * Drives continuous chapter playback: segment → Edge TTS (Rust, disk cached) → <audio>.
 * One instance per app; all state that the UI needs lives in `useTtsStore`.
 */
class TtsController {
  private audio: HTMLAudioElement | null = null;
  private runId = 0;
  private userPaused = false;
  private jumpTo: number | null = null;
  private cancelPlay: (() => void) | null = null;
  private inflight = new Map<string, Promise<void>>();
  private preloaded: PreloadedPlan | null = null;
  private plan: ChapterPlan | null = null;
  private playingBookId: string | null = null;
  private bookTitle = '';
  private totalChapters = 0;
  private navigating = false;
  private sleepTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    if (typeof window !== 'undefined') {
      window.__READER_TTS_COMMAND__ = (cmd) => this.handleCommand(cmd);
    }

    // Keep TTS consistent with reader store lifecycle (book deletion, auto-read mutual exclusion, manual chapter jump).
    useReaderStore.subscribe((state, prev) => {
      const ts = useTtsStore.getState();
      if (!isTtsActive(ts.status)) return;

      // 1) Stop if the currently playing book was deleted from the shelf.
      if (
        ts.bookId &&
        prev.books.some((b) => b.id === ts.bookId) &&
        !state.books.some((b) => b.id === ts.bookId)
      ) {
        this.stop();
        return;
      }

      // 2) Turning on Auto-Read stops TTS so the two engines never fight for scroll/page turns.
      if (state.autoScroll && !prev.autoScroll) {
        this.stop();
        return;
      }

      // 3) Keep totalChapters fresh when the playing book is active and chapters refresh.
      if (state.activeBookId === ts.bookId && state.chapters.length > 0) {
        if (state.chapters.length !== this.totalChapters) {
          this.totalChapters = state.chapters.length;
          ts.set({ totalChapters: state.chapters.length });
        }
      }

      // 4) Explicit chapter jump in the SAME book (via TOC/scrubber/search/prev-next/swipe) while listening:
      // follow the user's jump instead of staying desynced and yanking them back later.
      if (
        !this.navigating &&
        state.jumpNonce !== prev.jumpNonce &&
        state.activeBookId === ts.bookId &&
        state.activeChapterIndex !== ts.chapterIndex
      ) {
        if (ts.status === 'paused') {
          this.stop();
        } else if (ts.bookId) {
          void this.start({
            bookId: ts.bookId,
            chapterIndex: state.activeChapterIndex,
            fromParagraph: 0,
          });
        }
      }
    });
  }

  // ---------- public API ----------

  /** Start (or restart) reading a book chapter. */
  async start(
    opts: { bookId?: string; chapterIndex?: number; fromParagraph?: number } = {},
  ): Promise<void> {
    const reader = useReaderStore.getState();
    const bookId = opts.bookId ?? reader.activeBookId;
    if (!bookId) return;
    const chapterIndex = opts.chapterIndex ?? reader.activeChapterIndex;

    // Mutual exclusion with Auto-Read.
    if (reader.autoScroll) {
      reader.setAutoScroll(false);
    }

    this.halt();
    this.plan = null;
    this.preloaded = null;
    const run = ++this.runId;
    this.userPaused = false;
    this.playingBookId = bookId;

    const bookMeta = reader.books.find((b) => b.id === bookId);
    this.bookTitle = bookMeta?.title ?? '';
    this.totalChapters = this.resolveTotalChapters(bookId);

    const ts = useTtsStore.getState();
    const sleepMinutes = ts.settings.sleepMinutes;
    const sleepAt = sleepMinutes > 0 ? Date.now() + sleepMinutes * 60_000 : null;
    this.armSleepTimer(sleepAt);

    ts.set({
      sleepAt,
      status: 'loading',
      bookId,
      bookTitle: this.bookTitle,
      chapterIndex,
      totalChapters: this.totalChapters,
      paragraphIndex: opts.fromParagraph ?? 0,
      segmentIndex: 0,
      segmentCount: 0,
      error: null,
    });
    this.setupMediaSession();
    startAndroidTtsService(this.notificationTitle(''));
    await this.loop(run, bookId, chapterIndex, opts.fromParagraph ?? 0);
  }

  pause(): void {
    const st = useTtsStore.getState();
    if (st.status !== 'playing' && st.status !== 'loading') return;
    this.userPaused = true;
    this.audio?.pause();
    st.set({ status: 'paused' });
    this.syncNotification();
    this.syncMediaSessionState();
  }

  resume(): void {
    const st = useTtsStore.getState();
    if (st.status !== 'paused') return;
    this.userPaused = false;
    const a = this.audio;
    const hasLoadedAudio = Boolean(a && a.src && !a.ended);
    if (a && hasLoadedAudio && a.paused) {
      void a.play().catch(() => undefined);
    }
    st.set({ status: hasLoadedAudio ? 'playing' : 'loading' });
    this.syncNotification();
    this.syncMediaSessionState();
  }

  toggle(): void {
    const { status } = useTtsStore.getState();
    if (status === 'paused') this.resume();
    else if (status === 'playing' || status === 'loading') this.pause();
  }

  stop(opts: { clearSleepMinutes?: boolean } = {}): void {
    this.halt();
    this.clearSleepTimer();
    this.runId++;
    this.userPaused = false;
    this.preloaded = null;
    this.plan = null;
    this.playingBookId = null;
    const ts = useTtsStore.getState();
    if (opts.clearSleepMinutes && ts.settings.sleepMinutes > 0) {
      ts.updateSettings({ sleepMinutes: 0 });
    }
    ts.set({
      status: 'idle',
      bookId: null,
      bookTitle: '',
      paragraphIndex: -1,
      segmentIndex: 0,
      segmentCount: 0,
      sleepAt: null,
    });
    stopAndroidTtsService();
    this.clearMediaSession();
  }

  /** Jump relative to the current segment (e.g. +1 / -1). */
  skipSegments(delta: number): void {
    const st = useTtsStore.getState();
    if (!this.plan || this.plan.segments.length === 0) return;
    const target = Math.min(Math.max(st.segmentIndex + delta, 0), this.plan.segments.length - 1);
    this.jumpTo = target;
    this.cancelPlay?.();
  }

  nextChapter(): void {
    const st = useTtsStore.getState();
    const bookId = this.playingBookId ?? st.bookId;
    if (!bookId) return;
    const total = this.resolveTotalChapters(bookId);
    if (st.chapterIndex + 1 < total) {
      void this.start({ bookId, chapterIndex: st.chapterIndex + 1 });
    }
  }

  prevChapter(): void {
    const st = useTtsStore.getState();
    const bookId = this.playingBookId ?? st.bookId;
    if (!bookId) return;
    if (st.chapterIndex > 0) {
      void this.start({ bookId, chapterIndex: st.chapterIndex - 1 });
    }
  }

  /** Re-apply voice/rate/pitch right away (re-reads the current segment with new params). */
  applySettingsChange(): void {
    const st = useTtsStore.getState();
    if (st.status === 'idle' || st.status === 'error' || !this.plan) return;
    this.jumpTo = st.segmentIndex;
    this.cancelPlay?.();
  }

  setSleepMinutes(minutes: number): void {
    const ts = useTtsStore.getState();
    ts.updateSettings({ sleepMinutes: minutes });
    const sleepAt = minutes > 0 ? Date.now() + minutes * 60_000 : null;
    ts.set({ sleepAt });
    this.armSleepTimer(isTtsActive(ts.status) ? sleepAt : null);
  }

  isNavigating(): boolean {
    return this.navigating;
  }

  // ---------- core loop ----------

  private async loop(run: number, bookId: string, firstChapter: number, firstParagraph: number) {
    const alive = () => run === this.runId;
    let chIdx = firstChapter;
    let fromPara = firstParagraph;
    let failures = 0;

    while (alive()) {
      this.plan = null;
      const plan = await this.loadPlan(bookId, chIdx, fromPara);
      if (!alive()) return;
      if (!plan || plan.segments.length === 0) {
        this.fail(run, plan ? '本章没有可朗读的文字' : '章节加载失败');
        return;
      }
      this.plan = plan;
      this.jumpTo = null;
      const totalChapters = this.resolveTotalChapters(bookId);
      this.totalChapters = totalChapters;
      const ts = useTtsStore.getState();
      ts.set({
        chapterIndex: chIdx,
        totalChapters,
        segmentCount: plan.segments.length,
        segmentIndex: 0,
        paragraphIndex: plan.segments[0].paraIndex,
      });
      await this.followReaderTo(bookId, chIdx);
      if (!alive()) return;
      this.syncMediaSessionMetadata(plan.title);
      this.syncNotification();

      let i = 0;
      while (i < plan.segments.length && alive()) {
        const seg = plan.segments[i];
        const params = this.params();
        this.prefetchAhead(plan, i, params);
        this.maybePreloadNext(bookId, plan, i, params);

        useTtsStore.getState().set({
          segmentIndex: i,
          paragraphIndex: seg.paraIndex,
          status: this.userPaused ? 'paused' : 'loading',
        });

        let audio: ArrayBuffer;
        try {
          await this.inflight.get(this.key(plan.chapterIndex, i, params));
          audio = await ttsSynthesize(seg.text, params);
        } catch (e) {
          if (!alive()) return;
          failures++;
          if (failures >= MAX_CONSECUTIVE_FAILURES) {
            this.fail(run, `语音合成失败：${String(e)}`);
            return;
          }
          await new Promise((r) => setTimeout(r, 800 * failures));
          continue; // retry same segment
        }
        if (!alive()) return;
        failures = 0;

        if (this.jumpTo !== null) {
          i = Math.min(Math.max(this.jumpTo, 0), plan.segments.length - 1);
          this.jumpTo = null;
          continue;
        }

        if (!this.userPaused) useTtsStore.getState().set({ status: 'playing' });
        await this.playBuffer(audio, run);
        if (!alive()) return;

        if (this.jumpTo !== null) {
          i = Math.min(Math.max(this.jumpTo, 0), plan.segments.length - 1);
          this.jumpTo = null;
          continue;
        }
        i++;

        const { sleepAt } = useTtsStore.getState();
        if (sleepAt !== null && Date.now() >= sleepAt) {
          this.stop({ clearSleepMinutes: true });
          return;
        }
      }
      if (!alive()) return;

      // end of chapter
      if (useTtsStore.getState().settings.sleepMinutes === -1) {
        this.stop();
        return;
      }
      const total = this.resolveTotalChapters(bookId);
      if (chIdx + 1 >= total) {
        this.stop();
        return;
      }
      chIdx += 1;
      fromPara = 0;
    }
  }

  private resolveTotalChapters(bookId: string): number {
    const reader = useReaderStore.getState();
    if (reader.activeBookId === bookId && reader.chapters.length > 0) {
      return reader.chapters.length;
    }
    const book = reader.books.find((b) => b.id === bookId);
    if (book && book.totalChapters > 0) {
      return book.totalChapters;
    }
    return this.totalChapters;
  }

  private async loadPlan(
    bookId: string,
    chapterIndex: number,
    fromParagraph: number,
  ): Promise<ChapterPlan | null> {
    if (
      this.preloaded &&
      this.preloaded.bookId === bookId &&
      this.preloaded.chapterIndex === chapterIndex &&
      fromParagraph === 0
    ) {
      const pending = this.preloaded;
      this.preloaded = null;
      return pending.promise;
    }
    return this.fetchPlan(bookId, chapterIndex, fromParagraph);
  }

  private async fetchPlan(
    bookId: string,
    chapterIndex: number,
    fromParagraph: number,
  ): Promise<ChapterPlan | null> {
    try {
      const content = await api.getChapterContent(bookId, chapterIndex);
      const reader = useReaderStore.getState();
      // Only consult reader.chapters when it belongs to the same book!
      const meta = reader.activeBookId === bookId ? reader.chapters[chapterIndex] : undefined;
      const title = content.title || meta?.title || '';
      return {
        chapterIndex,
        title,
        segments: buildSegments(content.paragraphs, { title, fromParagraph }),
      };
    } catch {
      return null;
    }
  }

  private key(chapterIndex: number, segIndex: number, p: TtsParams): string {
    return `${this.playingBookId ?? ''}:${chapterIndex}:${segIndex}:${sig(p)}`;
  }

  private params(): TtsParams {
    const { voice, rate, pitch, volume } = useTtsStore.getState().settings;
    return { voice, rate, pitch, volume };
  }

  private prefetchAhead(plan: ChapterPlan, current: number, params: TtsParams): void {
    const ahead = useTtsStore.getState().settings.prefetchAhead;
    for (let k = 1; k <= ahead; k++) {
      const idx = current + k;
      const seg = plan.segments[idx];
      if (!seg) break;
      const key = this.key(plan.chapterIndex, idx, params);
      if (this.inflight.has(key)) continue;
      const p = ttsPrefetch(seg.text, params)
        .catch(() => undefined)
        .finally(() => {
          this.inflight.delete(key);
        });
      this.inflight.set(key, p);
    }
  }

  /** When near the end of a chapter, start loading the next one and warm its first segments. */
  private maybePreloadNext(bookId: string, plan: ChapterPlan, current: number, params: TtsParams) {
    const remaining = plan.segments.length - 1 - current;
    if (remaining > 3) return;
    const nextIdx = plan.chapterIndex + 1;
    if (nextIdx >= this.resolveTotalChapters(bookId)) return;
    if (
      this.preloaded &&
      this.preloaded.bookId === bookId &&
      this.preloaded.chapterIndex === nextIdx
    ) {
      return;
    }
    const run = this.runId;
    const promise = this.fetchPlan(bookId, nextIdx, 0).then((next) => {
      if (run !== this.runId) return null;
      if (next) {
        const ahead = useTtsStore.getState().settings.prefetchAhead;
        for (let k = 0; k < ahead && k < next.segments.length; k++) {
          const key = this.key(next.chapterIndex, k, params);
          if (this.inflight.has(key)) continue;
          const p = ttsPrefetch(next.segments[k].text, params)
            .catch(() => undefined)
            .finally(() => this.inflight.delete(key));
          this.inflight.set(key, p);
        }
      }
      return next;
    });
    this.preloaded = { bookId, chapterIndex: nextIdx, promise };
  }

  // ---------- sleep timer ----------

  private clearSleepTimer(): void {
    if (this.sleepTimer !== null) {
      clearTimeout(this.sleepTimer);
      this.sleepTimer = null;
    }
  }

  private armSleepTimer(sleepAt: number | null): void {
    this.clearSleepTimer();
    if (sleepAt === null) return;
    const delay = Math.max(0, sleepAt - Date.now());
    const run = this.runId;
    this.sleepTimer = setTimeout(() => {
      this.sleepTimer = null;
      if (run !== this.runId) return;
      if (isTtsActive(useTtsStore.getState().status)) {
        this.stop({ clearSleepMinutes: true });
      }
    }, delay);
  }

  // ---------- reader view sync ----------

  private async followReaderTo(bookId: string, chapterIndex: number): Promise<void> {
    const reader = useReaderStore.getState();
    if (reader.activeBookId !== bookId) return;
    if (reader.activeChapterIndex === chapterIndex) return;
    // In scroll mode, if the next chapter is already streamed into DOM, avoid wiping loadedChapters
    // via loadChapter() — let useTtsFollow smoothly scroll directly into it.
    if (
      reader.settings.mobilePageTurnMode === 'scroll' &&
      reader.loadedChapters.some((c) => c.chapterIndex === chapterIndex)
    ) {
      return;
    }
    this.navigating = true;
    try {
      await reader.loadChapter(chapterIndex, false, 0);
    } catch {
      // reading view failing to follow must never stop audio
    } finally {
      this.navigating = false;
    }
  }

  // ---------- audio ----------

  private ensureAudio(): HTMLAudioElement {
    if (!this.audio) {
      const a = new Audio();
      a.preload = 'auto';
      this.audio = a;
    }
    return this.audio;
  }

  private playBuffer(buf: ArrayBuffer, run: number): Promise<void> {
    const audio = this.ensureAudio();
    const url = URL.createObjectURL(new Blob([buf], { type: 'audio/mpeg' }));
    return new Promise<void>((resolve) => {
      let settled = false;
      let myCancel: (() => void) | null = null;

      const onExternalPause = () => {
        // Sync UI/notification if WebView internally pauses audio (e.g. phone call / focus loss).
        if (settled || run !== this.runId || this.userPaused || audio.ended) return;
        this.userPaused = true;
        useTtsStore.getState().set({ status: 'paused' });
        this.syncNotification();
        this.syncMediaSessionState();
      };

      const done = (clearSrc = false) => {
        if (settled) return;
        settled = true;
        audio.removeEventListener('ended', onEnded);
        audio.removeEventListener('error', onError);
        audio.removeEventListener('pause', onExternalPause);
        if (this.cancelPlay === myCancel) {
          this.cancelPlay = null;
        }
        if (clearSrc) {
          audio.removeAttribute('src');
        }
        URL.revokeObjectURL(url);
        resolve();
      };

      const onEnded = () => done(false);
      const onError = () => done(true);

      myCancel = () => {
        // Mark settled before pausing so onExternalPause & AbortError from pending play() are ignored.
        audio.pause();
        done(true);
      };

      audio.addEventListener('ended', onEnded);
      audio.addEventListener('error', onError);
      audio.addEventListener('pause', onExternalPause);
      this.cancelPlay = myCancel;
      audio.src = url;

      if (!this.userPaused) {
        audio.play().catch((err: unknown) => {
          // Ignore stale rejections (e.g. AbortError from skipSegments/stop or old runId).
          if (settled || run !== this.runId) return;
          if (err instanceof DOMException && err.name === 'NotAllowedError') {
            this.userPaused = true;
            useTtsStore.getState().set({ status: 'paused' });
            this.syncNotification();
            this.syncMediaSessionState();
          } else {
            done(true);
          }
        });
      }
    });
  }

  /** Stop current audio and unblock any pending playBuffer. */
  private halt(): void {
    this.cancelPlay?.();
    this.cancelPlay = null;
    if (this.audio) {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
    }
    this.jumpTo = null;
  }

  private fail(run: number, message: string): void {
    if (run !== this.runId) return;
    this.halt();
    this.clearSleepTimer();
    this.preloaded = null;
    this.plan = null;
    useTtsStore.getState().set({ status: 'error', error: message, sleepAt: null });
    stopAndroidTtsService();
    this.clearMediaSession();
  }

  // ---------- notifications / media session ----------

  private notificationTitle(chapterTitle: string): string {
    return [this.bookTitle, chapterTitle].filter(Boolean).join(' · ') || 'Reader 听书';
  }

  private syncNotification(): void {
    const { status } = useTtsStore.getState();
    updateAndroidTtsService(
      this.notificationTitle(this.plan?.title ?? ''),
      status === 'playing' || status === 'loading',
    );
  }

  private handleCommand(cmd: TtsCommand): void {
    switch (cmd) {
      case 'play':
        this.resume();
        break;
      case 'pause':
        this.pause();
        break;
      case 'toggle':
        this.toggle();
        break;
      case 'next':
        this.nextChapter();
        break;
      case 'prev':
        this.prevChapter();
        break;
      case 'forward':
        this.skipSegments(1);
        break;
      case 'backward':
        this.skipSegments(-1);
        break;
      case 'stop':
        this.stop();
        break;
    }
  }

  private setupMediaSession(): void {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const set = (action: MediaSessionAction, fn: () => void) => {
      try {
        ms.setActionHandler(action, fn);
      } catch {
        // unsupported action on this WebView
      }
    };
    set('play', () => this.handleCommand('play'));
    set('pause', () => this.handleCommand('pause'));
    set('stop', () => this.handleCommand('stop'));
    set('nexttrack', () => this.handleCommand('next'));
    set('previoustrack', () => this.handleCommand('prev'));
    set('seekforward', () => this.handleCommand('forward'));
    set('seekbackward', () => this.handleCommand('backward'));
    this.syncMediaSessionMetadata('');
    this.syncMediaSessionState();
  }

  private syncMediaSessionMetadata(chapterTitle: string): void {
    if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: chapterTitle || this.bookTitle || 'Reader 听书',
      artist: this.bookTitle,
      album: 'Reader',
    });
  }

  private syncMediaSessionState(): void {
    if (!('mediaSession' in navigator)) return;
    const { status } = useTtsStore.getState();
    navigator.mediaSession.playbackState = status === 'paused' ? 'paused' : 'playing';
  }

  private clearMediaSession(): void {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    for (const action of MEDIA_ACTIONS) {
      try {
        ms.setActionHandler(action, null);
      } catch {
        // unsupported action on this WebView
      }
    }
    ms.metadata = null;
    ms.playbackState = 'none';
  }
}

export const ttsController = new TtsController();
