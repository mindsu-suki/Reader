import { api } from '../services/api';
import { useReaderStore } from '../store/useReaderStore';
import {
  startAndroidTtsService,
  stopAndroidTtsService,
  updateAndroidTtsService,
} from '../utils/androidBridge';
import { buildRoleSegments, buildSegments, type TtsSegment } from './splitter';
import { ttsPrefetch, ttsSynthesize, type TtsParams } from './ttsApi';
import { isTtsActive, useTtsStore } from './useTtsStore';
import {
  FALLBACK_VOICE_TEMPLATES,
  defaultNarrationAnnotation,
  resolveSegmentTtsParams,
  type TtsReadMode,
  type TtsAnalyzeChapterResponse,
  type TtsAnalyzeInputPiece,
  type TtsSegmentAnnotation,
} from './roleProfiles';
import { ttsAnalyzeChapter, ttsCancelAnalysis } from './ttsRolesApi';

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
  fromParagraph?: number;
  paragraphs?: string[];
  /** Full-chapter role pieces (from paragraph 0) sent to analysis for complete context and cache keys. */
  analysisPieces?: TtsAnalyzeInputPiece[];
  segments: Array<TtsSegment & { annotation?: TtsSegmentAnnotation }>;
  roleRuntime?: RolePlanRuntime;
}

interface RolePlanRuntime {
  fromParagraph: number;
  requestId: string;
  previewPromise: Promise<TtsAnalyzeChapterResponse | null> | null;
  commitPromise: Promise<TtsAnalyzeChapterResponse | null> | null;
  commitChainPromise: Promise<TtsAnalyzeChapterResponse | null> | null;
  /** Segment indices already spoken or skipped (never rewritten by late AI results). */
  lockedIndices: Set<number>;
  /** Remaining per-chapter extra wait budget for AI dialogue analysis (ms). */
  waitBudgetMs: number;
  active: boolean;
  forceRequested: boolean;
}

interface PreloadedPlan {
  bookId: string;
  chapterIndex: number;
  mode: TtsReadMode;
  promise: Promise<ChapterPlan | null>;
}

const MAX_CONSECUTIVE_FAILURES = 3;
const MULTI_AI_WAIT_BUDGET_MS = 3000;
const MULTI_DEFAULT_PREFETCH = 4;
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

function modeFromStore(): TtsReadMode {
  return useTtsStore.getState().settings.readMode;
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
  private activeSegIndex = 0;
  private activeMode: TtsReadMode = 'normal';
  private forceNextAnalysis = false;
  private previewAudio: HTMLAudioElement | null = null;
  private previewObjectUrl: string | null = null;
  private previewSeq = 0;
  private previewResumeMain = false;
  private previewRunId = 0;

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
    opts: {
      bookId?: string;
      chapterIndex?: number;
      fromParagraph?: number;
      forceAnalysis?: boolean;
    } = {},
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
    this.cancelAllRoleAnalysis();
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
    this.activeMode = ts.settings.readMode;
    this.forceNextAnalysis = Boolean(opts.forceAnalysis);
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
    this.stopPreviewVoice();
    this.halt();
    this.cancelAllRoleAnalysis();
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
      currentSpeaker: '',
      currentSpeakerTier: '',
      analysisStatus: 'idle',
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
    if (st.settings.readMode !== this.activeMode) {
      const bookId = this.playingBookId ?? st.bookId;
      if (bookId) {
        const seg = this.plan.segments[st.segmentIndex];
        void this.start({
          bookId,
          chapterIndex: this.plan.chapterIndex,
          fromParagraph: seg?.paraIndex ?? st.paragraphIndex ?? 0,
        });
      }
      return;
    }
    this.jumpTo = st.segmentIndex;
    this.cancelPlay?.();
  }

  setReadMode(readMode: TtsReadMode): void {
    const st = useTtsStore.getState();
    if (st.settings.readMode === readMode) return;
    st.updateSettings({ readMode });
    if (st.status === 'idle' || st.status === 'error') {
      this.activeMode = readMode;
      if (readMode !== 'multi') {
        st.set({ currentSpeaker: '', currentSpeakerTier: '', analysisStatus: 'idle' });
      }
      return;
    }
    const bookId = this.playingBookId ?? st.bookId;
    const seg = this.plan?.segments[st.segmentIndex];
    this.stopPreviewVoice();
    if (bookId) {
      void this.start({
        bookId,
        chapterIndex: this.plan?.chapterIndex ?? st.chapterIndex,
        fromParagraph: seg?.paraIndex ?? Math.max(0, st.paragraphIndex),
      });
    }
  }

  setSmartEmotion(smartEmotion: boolean): void {
    useTtsStore.getState().updateSettings({ smartEmotion });
    if (this.activeMode === 'multi') this.applySettingsChange();
  }

  /**
   * Re-resolve segment voices from persisted role profiles using the cached chapter
   * annotation (previewOnly=false, force=false -> backend cache hit, 0 AI calls).
   * Only future/unspoken segments are updated so the current line plays undisturbed.
   */
  async refreshRoleVoices(): Promise<void> {
    const st = useTtsStore.getState();
    if (st.settings.readMode !== 'multi' || !this.plan) return;
    const plan = this.plan;
    const rt = plan.roleRuntime;
    if (!rt) return;
    const bookId = this.playingBookId ?? st.bookId;
    if (!bookId) return;
    for (let k = 0; k <= this.activeSegIndex; k++) {
      rt.lockedIndices.add(k);
    }
    try {
      const res = await ttsAnalyzeChapter({
        bookId,
        chapterIndex: plan.chapterIndex,
        title: plan.title,
        paragraphs: plan.paragraphs ?? [],
        pieces: plan.analysisPieces ?? [],
        narratorVoice: st.settings.narratorVoice || st.settings.voice,
        previewOnly: false,
        force: false,
        requestId: `${rt.requestId}-voices-${Date.now().toString(36)}`,
      });
      if (rt.active && this.plan === plan) {
        this.mergeAnnotationsIntoPlan(plan, res.segments, true);
        this.refreshPrefetchForPlan(plan, this.activeSegIndex);
      }
    } catch {
      // Non-fatal: next chapter or natural cache refresh will pick up new voices.
    }
  }

  /** Re-run AI role analysis for the current chapter and restart playback from here. */
  async reanalyzeCurrentChapter(): Promise<void> {
    const st = useTtsStore.getState();
    const bookId = this.playingBookId ?? st.bookId;
    if (!bookId || st.settings.readMode !== 'multi') return;
    const plan = this.plan;
    const chapterIndex = plan?.chapterIndex ?? st.chapterIndex;
    const fromParagraph =
      plan?.segments[st.segmentIndex]?.paraIndex ?? Math.max(0, st.paragraphIndex);
    void ttsCancelAnalysis({ bookId });
    if (plan?.roleRuntime) plan.roleRuntime.active = false;
    await this.start({ bookId, chapterIndex, fromParagraph, forceAnalysis: true });
  }

  /**
   * Audition a voice (e.g. in character detail) without disturbing the main audio element.
   * Pauses main playback while auditioning and resumes it afterwards if it was playing.
   */
  async previewVoice(params: TtsParams, text?: string): Promise<void> {
    const seq = ++this.previewSeq;
    this.stopPreviewAudio();
    this.previewResumeMain = false;
    const wasPlaying = useTtsStore.getState().status === 'playing';
    if (wasPlaying) this.pause();

    const previewRun = this.runId;
    this.previewRunId = previewRun;
    this.previewResumeMain = wasPlaying;
    const finishPreview = () => {
      if (seq !== this.previewSeq) return;
      const resumeMain =
        this.previewResumeMain &&
        this.runId === previewRun &&
        this.plan !== null &&
        useTtsStore.getState().status === 'paused';
      this.previewResumeMain = false;
      this.stopPreviewAudio();
      if (resumeMain) this.resume();
    };
    try {
      const buf = await ttsSynthesize(text ?? '你终于来了，我一直在这里等你。', params);
      if (seq !== this.previewSeq) return;
      const audio = new Audio();
      const url = URL.createObjectURL(new Blob([buf], { type: 'audio/mpeg' }));
      this.previewAudio = audio;
      this.previewObjectUrl = url;
      audio.src = url;
      audio.onended = finishPreview;
      audio.onerror = finishPreview;
      await audio.play();
    } catch (err) {
      finishPreview();
      throw err;
    }
  }

  stopPreviewVoice(): void {
    this.previewSeq++;
    this.stopPreviewAudio();
    const shouldResume =
      this.previewResumeMain &&
      this.runId === this.previewRunId &&
      this.plan !== null &&
      useTtsStore.getState().status === 'paused';
    this.previewResumeMain = false;
    if (shouldResume) this.resume();
  }

  private stopPreviewAudio(): void {
    if (this.previewAudio) {
      this.previewAudio.pause();
      this.previewAudio.onended = null;
      this.previewAudio.onerror = null;
      this.previewAudio.removeAttribute('src');
      this.previewAudio = null;
    }
    if (this.previewObjectUrl) {
      URL.revokeObjectURL(this.previewObjectUrl);
      this.previewObjectUrl = null;
    }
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
    this.activeMode = useTtsStore.getState().settings.readMode;
    const forceChapterAnalysis = this.forceNextAnalysis;
    this.forceNextAnalysis = false;

    while (alive()) {
      this.plan = null;
      const plan = await this.loadPlan(bookId, chIdx, fromPara);
      if (!alive()) return;
      if (!plan || plan.segments.length === 0) {
        this.fail(run, plan ? '本章没有可朗读的文字' : '章节加载失败');
        return;
      }
      this.plan = plan;
      if (modeFromStore() === 'multi' && plan.roleRuntime) {
        plan.roleRuntime.active = true;
      }
      this.jumpTo = null;
      const totalChapters = this.resolveTotalChapters(bookId);
      this.totalChapters = totalChapters;
      const mode = modeFromStore();
      this.activeMode = mode;
      const ts = useTtsStore.getState();
      ts.set({
        chapterIndex: chIdx,
        totalChapters,
        segmentCount: plan.segments.length,
        segmentIndex: 0,
        paragraphIndex: plan.segments[0].paraIndex,
        currentSpeaker: mode === 'multi' ? '旁白' : '',
        currentSpeakerTier: mode === 'multi' ? 'N' : '',
        analysisStatus: mode === 'multi' ? 'analyzing' : 'idle',
      });
      await this.followReaderTo(bookId, chIdx);
      if (!alive()) return;
      this.syncMediaSessionMetadata(plan.title);
      this.syncNotification();
      if (mode === 'multi') {
        this.kickMultiAnalysisChain(bookId, plan, run, forceChapterAnalysis);
      }

      let i = 0;
      while (i < plan.segments.length && alive()) {
        if (this.jumpTo !== null) {
          const nextIdx = this.clampSegmentIndex(this.jumpTo, plan.segments.length);
          // Skipping past segments: mark skipped ones as locked so late annotations never
          // trigger stale audio work for them.
          if (nextIdx > i) {
            for (let s = i; s < nextIdx; s++) {
              plan.roleRuntime?.lockedIndices.add(s);
            }
          }
          i = nextIdx;
          this.jumpTo = null;
        }
        const seg = plan.segments[i];
        this.activeSegIndex = i;
        const settings = useTtsStore.getState().settings;

        const paused = this.userPaused || this.externalPaused;
        useTtsStore.getState().set({
          segmentIndex: i,
          paragraphIndex: seg.paraIndex,
          status: paused ? 'paused' : 'loading',
          ...(mode === 'multi'
            ? {
                currentSpeaker: seg.annotation?.speakerName || '旁白',
                currentSpeakerTier: seg.annotation?.tier || 'N',
              }
            : {}),
        });
        this.syncNotification();
        this.syncMediaSessionState();

        if (!(await this.waitWhilePaused(run))) return;
        if (this.jumpTo !== null) continue;

        let playParams = this.paramsForSegment(plan.segments[i], settings);
        if (mode === 'multi' && plan.roleRuntime && seg.kind === 'dialogue') {
          const outcome = await this.ensureSegmentReadyForMulti(plan, i, bookId, run);
          if (!alive()) return;
          if (this.jumpTo !== null) continue;
          const currentSeg = plan.segments[i];
          void outcome;
          const resolvedRoleAnn =
            currentSeg.annotation && !currentSeg.annotation.isNarration
              ? currentSeg.annotation
              : null;
          if (resolvedRoleAnn && !resolvedRoleAnn.isNarration) {
            currentSeg.annotation = { ...resolvedRoleAnn };
            playParams = this.paramsForSegment(currentSeg, useTtsStore.getState().settings);
            useTtsStore.getState().set({
              currentSpeaker: resolvedRoleAnn.speakerName || '旁白',
              currentSpeakerTier: resolvedRoleAnn.tier || 'B',
            });
          } else {
            currentSeg.annotation = defaultNarrationAnnotation(
              currentSeg.id ?? 0,
              useTtsStore.getState().settings.narratorVoice || settings.voice,
            );
            playParams = this.paramsForSegment(currentSeg, useTtsStore.getState().settings);
            useTtsStore.getState().set({
              currentSpeaker: '旁白',
              currentSpeakerTier: 'N',
            });
          }
        }
        // Lock once we commit to synthesis for this index; late previews never rewrite this line.
        plan.roleRuntime?.lockedIndices.add(i);

        // Prefetch only after current segment's voice is decided so we don't waste requests
        // on unannotated dialogue that will soon switch to a character voice.
        this.prefetchAhead(plan, i, useTtsStore.getState().settings, mode === 'multi');
        if (mode === 'normal' || useTtsStore.getState().settings.sleepMinutes !== -1) {
          this.maybePreloadNext(
            bookId,
            plan,
            i,
            playParams,
            mode === 'multi',
          );
        }

        let audio: ArrayBuffer;
        try {
          // Do NOT await this.inflight here: background prefetch promises must not
          // serialize foreground playback (Rust dedups by key with separate FG/BG pools).
          audio = await ttsSynthesize(seg.text, playParams);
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
      if (plan.roleRuntime) plan.roleRuntime.active = false;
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
    const mode = useTtsStore.getState().settings.readMode;
    if (
      this.preloaded &&
      this.preloaded.bookId === bookId &&
      this.preloaded.chapterIndex === chapterIndex &&
      fromParagraph === 0 &&
      Boolean(this.preloaded.promise) &&
      this.preloaded.mode === mode
    ) {
      const pending = this.preloaded;
      this.preloaded = null;
      return this.reusePreloadedPlan(pending.promise);
    }
    return this.fetchPlan(bookId, chapterIndex, fromParagraph);
  }

  private async reusePreloadedPlan(
    promise: Promise<ChapterPlan | null>,
  ): Promise<ChapterPlan | null> {
    const plan = await promise;
    if (!plan) return null;
    return this.adoptPlanForPlayback(plan);
  }

  /** Attach live playback runtime and a chapter preview pass to a multi-role plan. */
  private adoptPlanForPlayback(plan: ChapterPlan): ChapterPlan {
    const mode = useTtsStore.getState().settings.readMode;
    if (mode !== 'multi') return { ...plan, roleRuntime: undefined };
    if (!plan.roleRuntime) {
      plan.roleRuntime = this.createRoleRuntime(plan.fromParagraph ?? 0);
    }
    plan.roleRuntime.active = true;
    return plan;
  }

  private createRoleRuntime(fromParagraph: number): RolePlanRuntime {
    return {
      fromParagraph,
      requestId: `tts-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`,
      previewPromise: null,
      commitPromise: null,
      commitChainPromise: null,
      lockedIndices: new Set<number>(),
      waitBudgetMs: MULTI_AI_WAIT_BUDGET_MS,
      active: true,
      forceRequested: false,
    };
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
      const mode = useTtsStore.getState().settings.readMode;
      const isMulti = mode === 'multi';
      const fullRoleSegments = isMulti
        ? buildRoleSegments(content.paragraphs, { title, fromParagraph: 0 })
        : [];
      const segments: ChapterPlan['segments'] = isMulti
        ? buildRoleSegments(content.paragraphs, { title, fromParagraph }).map((seg) => ({
            ...seg,
            annotation: defaultNarrationAnnotation(
              seg.id ?? 0,
              useTtsStore.getState().settings.narratorVoice ||
                useTtsStore.getState().settings.voice,
            ),
          }))
        : buildSegments(content.paragraphs, { title, fromParagraph });
      const analysisPieces: TtsAnalyzeInputPiece[] = fullRoleSegments
        .filter((s) => (s.id ?? 0) !== 0)
        .map((s) => ({
          id: s.id ?? 0,
          text: s.text,
          paraIndex: s.paraIndex,
          kind: (s.kind === 'dialogue' ? 'dialogue' : 'narration') as 'dialogue' | 'narration',
        }));
      return {
        chapterIndex,
        title,
        fromParagraph,
        paragraphs: content.paragraphs,
        analysisPieces,
        segments,
        roleRuntime: isMulti ? this.createRoleRuntime(fromParagraph) : undefined,
      };
    } catch {
      return null;
    }
  }

  // ---------- multi-role analysis orchestration ----------

  private startPreviewAnalysis(
    bookId: string,
    plan: ChapterPlan,
    run: number,
    force = false,
  ): Promise<TtsAnalyzeChapterResponse | null> {
    const rt = plan.roleRuntime;
    if (!rt) return Promise.resolve(null);
    if (rt.previewPromise) return rt.previewPromise;
    const reqId = `${rt.requestId}-preview`;
    if (this.plan === plan) useTtsStore.getState().set({ analysisStatus: 'analyzing' });
    rt.previewPromise = ttsAnalyzeChapter({
      bookId,
      chapterIndex: plan.chapterIndex,
      title: plan.title,
      paragraphs: plan.paragraphs ?? [],
      pieces: plan.analysisPieces ?? [],
      narratorVoice:
        useTtsStore.getState().settings.narratorVoice || useTtsStore.getState().settings.voice,
      previewOnly: true,
      force,
      requestId: reqId,
    })
      .then((res) => {
        if (rt.active) {
          this.mergeAnnotationsIntoPlan(plan, res.segments, true);
          if (this.plan === plan) {
            this.refreshPrefetchForPlan(plan, this.activeSegIndex);
          }
        }
        return res;
      })
      .catch(() => {
        void run;
        return null;
      });
    return rt.previewPromise;
  }

  private kickMultiAnalysisChain(
    bookId: string,
    plan: ChapterPlan,
    run: number,
    force = false,
  ): void {
    const rt = plan.roleRuntime;
    if (!rt || !rt.active) return;
    if (rt.commitChainPromise && !force) return;
    if (force) {
      rt.commitPromise = null;
      rt.previewPromise = null;
      rt.forceRequested = true;
      if (this.plan === plan) {
        for (const seg of plan.segments) {
          if (seg.id !== 0 && seg.kind === 'dialogue') {
            seg.annotation = defaultNarrationAnnotation(
              seg.id ?? 0,
              useTtsStore.getState().settings.narratorVoice ||
                useTtsStore.getState().settings.voice,
            );
          }
        }
      }
    }
    rt.forceRequested = rt.forceRequested || force;
    const useForce = rt.forceRequested;
    if (useForce) rt.forceRequested = false;
    const chain = this.startPreviewAnalysis(bookId, plan, run, useForce)
      .then((previewRes) =>
        this.runChapterAnalysis(bookId, plan, useForce).then((commitRes) => ({
          ok: Boolean(previewRes || commitRes),
          commitRes,
        })),
      )
      .then(({ ok, commitRes }) => {
        if (rt.commitChainPromise === chain) rt.commitChainPromise = null;
        if (rt.active && this.plan === plan) {
          useTtsStore.getState().set({
            analysisStatus: ok ? (commitRes ? 'ready' : 'fallback') : 'fallback',
          });
        }
        if (commitRes) useTtsStore.getState().bumpRoleVersion();
        return commitRes;
      })
      .catch(() => {
        if (rt.commitChainPromise === chain) rt.commitChainPromise = null;
        if (rt.active && this.plan === plan) {
          useTtsStore.getState().set({ analysisStatus: 'fallback' });
        }
        return null;
      });
    rt.commitChainPromise = chain;
  }

  private runChapterAnalysis(
    bookId: string,
    plan: ChapterPlan,
    force: boolean,
  ): Promise<TtsAnalyzeChapterResponse | null> {
    const rt = plan.roleRuntime;
    if (!rt) return Promise.resolve(null);
    if (!force && rt.commitPromise) return rt.commitPromise;
    const reqId = `${rt.requestId}-commit-${Date.now().toString(36)}`;
    if (this.plan === plan) useTtsStore.getState().set({ analysisStatus: 'analyzing' });
    rt.commitPromise = ttsAnalyzeChapter({
      bookId,
      chapterIndex: plan.chapterIndex,
      title: plan.title,
      paragraphs: plan.paragraphs ?? [],
      pieces: plan.analysisPieces ?? [],
      narratorVoice:
        useTtsStore.getState().settings.narratorVoice || useTtsStore.getState().settings.voice,
      previewOnly: false,
      force,
      requestId: reqId,
    })
      .then((res) => {
        if (rt.active) {
          this.mergeAnnotationsIntoPlan(plan, res.segments, true);
        }
        return res;
      })
      .catch(() => {
        return null;
      });
    return rt.commitPromise;
  }

  private paramsForSegment(
    seg: TtsSegment & { annotation?: TtsSegmentAnnotation },
    settings: ReturnType<typeof useTtsStore.getState>['settings'],
  ): TtsParams {
    if (settings.readMode === 'multi') {
      const narratorVoice = settings.narratorVoice || settings.voice;
      const ann =
        seg.kind === 'dialogue' && seg.annotation && !seg.annotation.isNarration
          ? seg.annotation
          : defaultNarrationAnnotation(seg.id ?? 0, narratorVoice);
      return resolveSegmentTtsParams({
        annotation: ann,
        narratorVoice,
        globalSettings: settings,
        smartEmotion: settings.smartEmotion,
        voiceTemplates: FALLBACK_VOICE_TEMPLATES,
      });
    }
    return this.params();
  }

  private mergeAnnotationsIntoPlan(
    plan: ChapterPlan,
    annotations: TtsSegmentAnnotation[],
    onlyUnlocked: boolean,
  ): void {
    const rt = plan.roleRuntime;
    if (!rt || annotations.length === 0) return;
    const byId = new Map(annotations.map((a) => [a.id, a]));
    plan.segments.forEach((seg, idx) => {
      const segId = seg.id ?? 0;
      if (segId === 0 || (onlyUnlocked && rt.lockedIndices.has(idx))) return;
      const ann = byId.get(segId);
      if (!ann) return;
      if (seg.kind === 'dialogue' && ann.isNarration) {
        // Analysis explicitly marked this quoted text as non-dialogue or unknown narrator fallback;
        // keep narrator voice but do not treat it as a resolved character line.
        seg.annotation = defaultNarrationAnnotation(segId, ann.voice);
        return;
      }
      seg.annotation = { ...ann };
    });
  }

  private refreshPrefetchForPlan(plan: ChapterPlan, fromIdx: number): void {
    if (useTtsStore.getState().settings.readMode !== 'multi') return;
    this.prefetchAhead(plan, fromIdx, useTtsStore.getState().settings, true);
  }

  /**
   * Before speaking segment `index` in multi mode:
   * - Already annotated dialogue: return immediately.
   * - Unannotated dialogue: race the chapter analysis against the remaining per-chapter
   *   budget (3s max total per chapter). On timeout, only THIS segment speaks with the
   *   narrator voice; later segments can still switch when AI finishes.
   */
  private async ensureSegmentReadyForMulti(
    plan: ChapterPlan,
    index: number,
    bookId: string,
    run: number,
  ): Promise<'ready' | 'fallback'> {
    const rt = plan.roleRuntime;
    const seg = plan.segments[index];
    if (!rt || !seg || seg.id === 0 || seg.kind !== 'dialogue') return 'ready';

    this.kickMultiAnalysisChain(bookId, plan, run, rt.forceRequested);

    const hasRole = () =>
      Boolean(
        seg.annotation &&
          !seg.annotation.isNarration &&
          seg.annotation.speakerName !== '旁白',
      );
    if (hasRole()) return 'ready';

    if (rt.waitBudgetMs <= 0) {
      if (this.plan === plan) useTtsStore.getState().set({ analysisStatus: 'fallback' });
      return 'fallback';
    }

    const waitMs = Math.min(rt.waitBudgetMs, 3000);
    let remaining = waitMs;
    let waited = 0;
    while (remaining > 0) {
      if (run !== this.runId || !rt.active || this.jumpTo !== null) return 'fallback';
      if (hasRole()) break;
      // Stop burning the AI budget once preview itself has failed (e.g. no AI configured).
      const step = Math.min(100, remaining);
      await new Promise<void>((resolve) => setTimeout(resolve, step));
      if (!this.userPaused && !this.externalPaused) {
        remaining -= step;
        waited += step;
      }
    }
    rt.waitBudgetMs = Math.max(0, rt.waitBudgetMs - waited);

    if (hasRole()) {
      return 'ready';
    }
    if (rt.waitBudgetMs <= 0 && this.plan === plan) {
      useTtsStore.getState().set({ analysisStatus: 'fallback' });
    }
    return 'fallback';
  }

  private cancelAllRoleAnalysis(): void {
    const rt = this.plan?.roleRuntime;
    if (rt) rt.active = false;
    if (this.preloaded) {
      // Best-effort cancellation for preloaded chapter requests on the same book.
      void ttsCancelAnalysis({ bookId: this.preloaded.bookId });
    }
    const bookId = this.playingBookId ?? useTtsStore.getState().bookId;
    if (bookId) void ttsCancelAnalysis({ bookId });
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

  private prefetchAhead(
    plan: ChapterPlan,
    current: number,
    settings: ReturnType<typeof useTtsStore.getState>['settings'],
    multi: boolean,
  ): void {
    const ahead = multi
      ? settings.multiPrefetchAhead ?? MULTI_DEFAULT_PREFETCH
      : settings.prefetchAhead;
    let queued = 0;
    for (let k = 1; k <= ahead; k++) {
      const idx = current + k;
      const seg = plan.segments[idx];
      if (!seg) break;
      // In multi mode, only prefetch segments whose voice is already resolved.
      if (multi && !plan.roleRuntime?.lockedIndices.has(idx)) {
        if (
          seg.kind === 'dialogue' &&
          (!seg.annotation || seg.annotation.isNarration || seg.annotation.speakerName === '旁白')
        ) {
          continue;
        }
      }
      if (multi && queued >= ahead) break;
      const segParams = multi
        ? this.paramsForSegment(seg, settings)
        : { voice: settings.voice, rate: settings.rate, pitch: settings.pitch, volume: settings.volume };
      const key = this.key(plan.chapterIndex, idx, segParams);
      if (this.inflight.has(key)) continue;
      queued++;
      const p = ttsPrefetch(seg.text, segParams)
        .catch(() => undefined)
        .finally(() => {
          this.inflight.delete(key);
        });
      this.inflight.set(key, p);
    }
  }

  /** When near the end of a chapter, start loading the next one and warm its first segments. */
  private maybePreloadNext(bookId: string, plan: ChapterPlan, current: number, params: TtsParams, multi: boolean) {
    const remaining = plan.segments.length - 1 - current;
    if (remaining > 3) return;
    void params;
    if (useTtsStore.getState().settings.sleepMinutes === -1) return;
    const nextIdx = plan.chapterIndex + 1;
    if (nextIdx >= this.resolveTotalChapters(bookId)) return;
    if (
      this.preloaded &&
      this.preloaded.bookId === bookId &&
      this.preloaded.chapterIndex === nextIdx &&
      this.preloaded.mode === modeFromStore()
    ) {
      return;
    }
    const mode = modeFromStore();
    const run = this.runId;
    const promise = this.fetchPlan(bookId, nextIdx, 0).then((next) => {
      if (run !== this.runId) return null;
      if (next) {
        const settings = useTtsStore.getState().settings;
        if (mode === 'multi' && next.roleRuntime) {
          // Resolve next chapter's roles via preview before warming audio so character
          // dialogue is prefetched with its actual voice, never the narrator voice.
          return this.startPreviewAnalysis(bookId, next, run, false).then(() => {
            if (run !== this.runId) return next;
            this.prefetchNextChapterHead(next, settings);
            return next;
          });
        }
        this.prefetchNextChapterHead(next, settings);
      }
      return next;
    });
    this.preloaded = { bookId, chapterIndex: nextIdx, mode, promise };
  }

  private prefetchNextChapterHead(
    next: ChapterPlan,
    settings: ReturnType<typeof useTtsStore.getState>['settings'],
  ): void {
    const mode = settings.readMode;
    const ahead = mode === 'multi' ? settings.multiPrefetchAhead : settings.prefetchAhead;
    let warmed = 0;
    for (let k = 0; k < next.segments.length && warmed < ahead; k++) {
      const seg = next.segments[k];
      if (
        mode === 'multi' &&
        seg.kind === 'dialogue' &&
        (!seg.annotation || seg.annotation.isNarration || seg.annotation.speakerName === '旁白')
      ) {
        continue;
      }
      const segParams =
        mode === 'multi'
          ? this.paramsForSegment(seg, settings)
          : { voice: settings.voice, rate: settings.rate, pitch: settings.pitch, volume: settings.volume };
      const key = this.key(next.chapterIndex, k, segParams);
      if (this.inflight.has(key)) continue;
      warmed++;
      const p = ttsPrefetch(seg.text, segParams)
        .catch(() => undefined)
        .finally(() => this.inflight.delete(key));
      this.inflight.set(key, p);
    }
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
    this.stopPreviewVoice();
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
    this.cancelAllRoleAnalysis();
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
