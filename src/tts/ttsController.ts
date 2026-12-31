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

export type TtsCommand = 'play' | 'pause' | 'toggle' | 'next' | 'prev' | 'stop' | 'forward' | 'backward';
type PlayResult = { type: 'ended' } | { type: 'cancelled' } | { type: 'error'; message: string };

declare global {
  interface Window {
    /** Called by the native Android notification / media buttons. */
    __READER_TTS_COMMAND__?: (cmd: TtsCommand, seq?: number) => void;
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
  /** Explicit pause requested by the user; only resume()/start() clears it. */
  private userPaused = false;
  /** Pause caused by system focus/interruption or autoplay policy rejection. */
  private externalPaused = false;
  private pauseWaiter: (() => void) | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryResolve: (() => void) | null = null;
  private jumpTo: number | null = null;
  private cancelPlay: (() => void) | null = null;
  private resumePlayback: (() => void) | null = null;
  private lastNativeCmdSeq = 0;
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
      window.__READER_TTS_COMMAND__ = (cmd, seq) => this.handleCommand(cmd, seq);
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
    this.externalPaused = false;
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
    this.syncNotification(); // immediately mark native lastPlaying=false while still loading
    await this.loop(run, bookId, chapterIndex, opts.fromParagraph ?? 0);
  }

  pause(): void {
    const st = useTtsStore.getState();
    if (st.status !== 'playing' && st.status !== 'loading') return;
    this.userPaused = true;
    this.externalPaused = false;
    this.audio?.pause();
    st.set({ status: 'paused' });
    this.syncNotification();
    this.syncMediaSessionState();
  }

  resume(): void {
    const st = useTtsStore.getState();
    if (st.status !== 'paused') return;
    this.userPaused = false;
    this.externalPaused = false;
    const a = this.audio;
    const hasLoadedAudio = Boolean(a && a.src && !a.ended && !a.error);
    st.set({ status: 'loading' });
    this.syncNotification();
    this.syncMediaSessionState();

    if (hasLoadedAudio && this.resumePlayback && this.cancelPlay) {
      // Reuse the live playBuffer/src (preserves position); startPlay handles rejections.
      this.resumePlayback();
      return;
    }
    // Either the loop is waiting/synthesizing for the current segment (wake it below),
    // or the current playBuffer lost its src and must restart the same segment.
    if (this.cancelPlay) this.cancelPlay();
    this.wakePauseWaiter();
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
    this.externalPaused = false;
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
    const base = this.jumpTo !== null ? this.jumpTo : st.segmentIndex;
    const target = Math.min(Math.max(base + delta, 0), this.plan.segments.length - 1);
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
        if (this.jumpTo !== null) {
          i = this.clampSegmentIndex(this.jumpTo, plan.segments.length);
          this.jumpTo = null;
        }
        const seg = plan.segments[i];
        const params = this.params();
        this.prefetchAhead(plan, i, params);
        this.maybePreloadNext(bookId, plan, i, params);

        const paused = this.userPaused || this.externalPaused;
        useTtsStore.getState().set({
          segmentIndex: i,
          paragraphIndex: seg.paraIndex,
          status: paused ? 'paused' : 'loading',
        });
        this.syncNotification();
        this.syncMediaSessionState();

        if (!(await this.waitWhilePaused(run))) return;
        if (this.jumpTo !== null) continue;

        let audio: ArrayBuffer;
        try {
          // Do NOT await this.inflight here: background prefetch promises must not
          // serialize foreground playback (Rust dedups by key with separate FG/BG pools).
          audio = await ttsSynthesize(seg.text, params);
        } catch (e) {
          if (!alive()) return;
          failures++;
          if (failures >= MAX_CONSECUTIVE_FAILURES) {
            this.fail(run, `语音合成失败：${String(e)}`);
            return;
          }
          await this.waitRetry(800 * failures);
          continue; // retry same segment
        }
        if (!alive()) return;

        if (this.jumpTo !== null) continue;
        if (!(await this.waitWhilePaused(run))) return;
        if (this.jumpTo !== null) continue;

        const result = await this.playBuffer(audio, run);
        if (!alive()) return;

        if (this.jumpTo !== null) {
          i = this.clampSegmentIndex(this.jumpTo, plan.segments.length);
          this.jumpTo = null;
          continue;
        }
        // Only a real ended event may advance to the next segment.
        if (result.type === 'ended') {
          failures = 0;
          i++;
          const { sleepAt } = useTtsStore.getState();
          if (sleepAt !== null && Date.now() >= sleepAt) {
            this.stop({ clearSleepMinutes: true });
            return;
          }
          continue;
        }
        if (result.type === 'cancelled') {
          // Pause/skip/settings/halt cancellation: stay on segment i unless jumpTo handled above.
          continue;
        }

        // Audio decode/play error: retry the SAME segment and fail explicitly at the threshold.
        failures++;
        if (failures >= MAX_CONSECUTIVE_FAILURES) {
          this.fail(run, result.message || '音频解码/播放失败');
          return;
        }
        await this.waitRetry(800 * failures);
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

  private clampSegmentIndex(index: number, count: number): number {
    return Math.min(Math.max(index, 0), Math.max(0, count - 1));
  }

  private wakePauseWaiter(): void {
    const wake = this.pauseWaiter;
    if (wake) wake();
  }

  private async waitWhilePaused(run: number): Promise<boolean> {
    while ((this.userPaused || this.externalPaused) && run === this.runId) {
      if (useTtsStore.getState().status !== 'paused') {
        useTtsStore.getState().set({ status: 'paused' });
        this.syncNotification();
        this.syncMediaSessionState();
      }
      await new Promise<void>((resolve) => {
        const done = () => {
          if (this.pauseWaiter === done) this.pauseWaiter = null;
          resolve();
        };
        this.pauseWaiter = done;
      });
    }
    return run === this.runId;
  }

  private waitRetry(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const done = () => {
        if (this.retryTimer !== null) {
          clearTimeout(this.retryTimer);
          this.retryTimer = null;
        }
        if (this.retryResolve === done) this.retryResolve = null;
        resolve();
      };
      this.retryResolve = done;
      this.retryTimer = setTimeout(done, ms);
    });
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

  private playBuffer(buf: ArrayBuffer, run: number): Promise<PlayResult> {
    const audio = this.ensureAudio();
    const url = URL.createObjectURL(new Blob([buf], { type: 'audio/mpeg' }));
    return new Promise<PlayResult>((resolve) => {
      let settled = false;
      let playAttempt = 0;
      let myCancel: (() => void) | null = null;

      const setPlaybackStatus = (status: 'playing' | 'paused') => {
        if (useTtsStore.getState().status === status) return;
        useTtsStore.getState().set({ status });
        this.syncNotification();
        this.syncMediaSessionState();
      };

      const onExternalPause = () => {
        // Ignore internal/user pauses, ended pauses, and stale queued pause events that
        // arrive AFTER resume() when audio.paused is already false again (BUG-004).
        if (settled || run !== this.runId || this.userPaused || audio.ended || !audio.paused) return;
        this.externalPaused = true;
        setPlaybackStatus('paused');
      };

      const onPlayEvent = () => {
        // System focus regain may auto-resume <audio> while UI is externally paused.
        if (settled || run !== this.runId || audio.ended) return;
        if (this.userPaused) {
          if (!audio.paused) audio.pause();
          return;
        }
        this.externalPaused = false;
        setPlaybackStatus('playing');
      };

      const finish = (result: PlayResult, clearSrc = false) => {
        if (settled) return;
        settled = true;
        audio.removeEventListener('ended', onEnded);
        audio.removeEventListener('error', onError);
        audio.removeEventListener('pause', onExternalPause);
        audio.removeEventListener('play', onPlayEvent);
        audio.removeEventListener('playing', onPlayEvent);
        if (this.cancelPlay === myCancel) this.cancelPlay = null;
        if (this.resumePlayback === startPlay) this.resumePlayback = null;
        if (clearSrc) audio.removeAttribute('src');
        URL.revokeObjectURL(url);
        resolve(result);
      };

      const onEnded = () => finish({ type: 'ended' }, false);
      const onError = () => {
        const code = audio.error?.code;
        finish(
          {
            type: 'error',
            message: code ? `音频解码/播放失败（MediaError ${code}）` : '音频解码/播放失败',
          },
          true,
        );
      };

      const handlePlayError = (err: unknown) => {
        if (settled || run !== this.runId) return;
        const name = (err as { name?: unknown } | null)?.name;
        if (name === 'NotAllowedError') {
          // Autoplay policy / missing gesture: stay on current segment, wait for user resume.
          this.externalPaused = true;
          setPlaybackStatus('paused');
          return;
        }
        if (name === 'AbortError') {
          // Pause or internal interruption, NEVER a completed segment.
          if (!this.userPaused && audio.paused) this.externalPaused = true;
          if (this.userPaused || this.externalPaused || audio.paused) setPlaybackStatus('paused');
          return;
        }
        finish(
          {
            type: 'error',
            message: `音频播放失败：${String((err as Error | null)?.message || err)}`,
          },
          true,
        );
      };

      const startPlay = () => {
        if (settled || run !== this.runId || this.userPaused) return;
        const attempt = ++playAttempt;
        let p: Promise<void>;
        try {
          p = audio.play();
        } catch (err) {
          handlePlayError(err);
          return;
        }
        // Mark playback attempt as playing once audio.paused flips (or when play() resolves),
        // but always roll back on rejection and keep playBuffer open for user resume.
        if (!audio.paused) setPlaybackStatus('playing');
        Promise.resolve(p).then(
          () => {
            if (settled || attempt !== playAttempt || run !== this.runId || this.userPaused) return;
            this.externalPaused = false;
            setPlaybackStatus('playing');
          },
          (err: unknown) => {
            if (attempt !== playAttempt) return;
            handlePlayError(err);
          },
        );
      };

      myCancel = () => {
        // Mark settled and remove listeners BEFORE pause() so internal pause/AbortError never leak.
        finish({ type: 'cancelled' }, true);
        audio.pause();
      };

      audio.addEventListener('ended', onEnded);
      audio.addEventListener('error', onError);
      audio.addEventListener('pause', onExternalPause);
      audio.addEventListener('play', onPlayEvent);
      audio.addEventListener('playing', onPlayEvent);
      this.cancelPlay = myCancel;
      this.resumePlayback = startPlay;
      audio.src = url;

      if (!this.userPaused && !this.externalPaused) startPlay();
    });
  }

  /** Stop current audio and unblock any pending playBuffer / pause wait. */
  private halt(): void {
    this.cancelPlay?.();
    this.cancelPlay = null;
    this.resumePlayback = null;
    this.wakePauseWaiter();
    if (this.retryResolve) this.retryResolve();
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.retryResolve = null;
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
    this.userPaused = false;
    this.externalPaused = false;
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
      status === 'playing',
    );
  }

  handleCommand(cmd: TtsCommand, seq?: number): void {
    if (typeof seq === 'number') {
      if (seq <= this.lastNativeCmdSeq) return;
      this.lastNativeCmdSeq = seq;
    }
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
    navigator.mediaSession.playbackState = status === 'playing' ? 'playing' : 'paused';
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
