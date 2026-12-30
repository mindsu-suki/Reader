import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Globe, Loader2, RefreshCw } from 'lucide-react';
import { useReaderStore } from '../../store/useReaderStore';
import { ChapterContent } from '../../types/reader';
import { computeAutoPageSchedule } from '../../utils/autoRead';
import { measureVisiblePageMetrics } from '../../utils/linePagination';
import { getMobileTheme } from '../mobileThemes';
import {
  computeColumnGeometry,
  computeTotalPages,
  measureCurrentColumnMetrics,
  pageIndexToRatio,
  ratioToPageIndex,
  resolveSwipeCommit,
} from './horizontalPagination';
import { MobileReaderMenus, type ReaderOverlayKind } from './MobileReaderMenus';
import { MobileTocDrawer } from './MobileTocDrawer';

export interface MobileReaderViewProps {
  onBackToShelf: () => void;
  onOpenSources: () => void;
}

interface CoverTransition {
  direction: 'next' | 'prev';
  targetX: number;
  animate: boolean;
  commit: boolean;
}

interface GestureState {
  active: boolean;
  pointerId: number;
  startX: number;
  startY: number;
  startTime: number;
  lastX: number;
  lastTime: number;
  velocityX: number;
  lockedAxis: 'none' | 'x' | 'y';
  captured: boolean;
}

const LITERARY_FONT_FAMILY =
  "'Noto Serif SC', 'Source Han Serif SC', 'Songti SC', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', Georgia, serif";
const VERTICAL_COL_PAD = 8;
const SLIDE_TRANSITION_MS = 240;
const SLIDE_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
const TAP_MAX_DIST = 10;
const TAP_MAX_DURATION_MS = 350;
const BOUNDARY_RESISTANCE = 0.34;
const COVER_SHADOW = '6px 0 24px rgba(0, 0, 0, 0.28)';

function formatClockHHMM(date: Date): string {
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export const MobileReaderView: React.FC<MobileReaderViewProps> = ({
  onBackToShelf,
  onOpenSources,
}) => {
  const settings = useReaderStore((s) => s.settings);
  const books = useReaderStore((s) => s.books);
  const activeBookId = useReaderStore((s) => s.activeBookId);
  const chapters = useReaderStore((s) => s.chapters);
  const loadedChapters = useReaderStore((s) => s.loadedChapters);
  const activeChapterIndex = useReaderStore((s) => s.activeChapterIndex);
  const pendingScrollRatio = useReaderStore((s) => s.pendingScrollRatio);
  const jumpNonce = useReaderStore((s) => s.jumpNonce);
  const loadingChapter = useReaderStore((s) => s.loadingChapter);
  const loadingNext = useReaderStore((s) => s.loadingNext);
  const loadingPrev = useReaderStore((s) => s.loadingPrev);
  const chapterError = useReaderStore((s) => s.chapterError);
  const streamNextError = useReaderStore((s) => s.streamNextError);
  const autoScroll = useReaderStore((s) => s.autoScroll);
  const setAutoScroll = useReaderStore((s) => s.setAutoScroll);
  const notify = useReaderStore((s) => s.notify);
  const loadChapter = useReaderStore((s) => s.loadChapter);
  const loadNextInStream = useReaderStore((s) => s.loadNextInStream);
  const clearPendingScrollRatio = useReaderStore((s) => s.clearPendingScrollRatio);
  const reportVisibleProgress = useReaderStore((s) => s.reportVisibleProgress);
  const openBook = useReaderStore((s) => s.openBook);

  const theme = useMemo(() => getMobileTheme(settings.mobileThemeId), [settings.mobileThemeId]);
  const mode = settings.mobilePageTurnMode;
  const isScrollMode = mode === 'scroll';

  const currentChapter: ChapterContent | null = useMemo(() => {
    if (loadedChapters.length === 0) return null;
    return loadedChapters.find((c) => c.chapterIndex === activeChapterIndex) ?? loadedChapters[0];
  }, [loadedChapters, activeChapterIndex]);

  const activeBook = useMemo(
    () => books.find((b) => b.id === activeBookId) ?? null,
    [books, activeBookId],
  );

  const hasPrevChapter = activeChapterIndex > 0;
  const hasNextChapter = chapters.length > 0 && activeChapterIndex < chapters.length - 1;
  const hasMoreAfterStream = useMemo(() => {
    if (loadedChapters.length === 0 || chapters.length === 0) return false;
    const lastIdx = loadedChapters[loadedChapters.length - 1].chapterIndex;
    return lastIdx < chapters.length - 1;
  }, [loadedChapters, chapters.length]);

  // Menu & overlay state
  const [menuVisible, setMenuVisible] = useState(false);
  const [activeOverlay, setActiveOverlay] = useState<ReaderOverlayKind>(null);
  const [tocOpen, setTocOpen] = useState(false);

  // Viewport & pagination state
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const sentinelRef = useRef<HTMLSpanElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: typeof window !== 'undefined' ? Math.floor(window.innerWidth) : 390,
    height: typeof window !== 'undefined' ? Math.max(200, Math.floor(window.innerHeight - 60)) : 700,
  });
  const [pageIndex, setPageIndex] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [scrollLocalRatio, setScrollLocalRatio] = useState(0);

  // Gesture & animation state
  const [isDragging, setIsDragging] = useState(false);
  const [dragX, setDragX] = useState(0);
  const [rawDragX, setRawDragX] = useState(0);
  const [slideAnimate, setSlideAnimate] = useState(false);
  const [coverTransition, setCoverTransition] = useState<CoverTransition | null>(null);

  const gestureRef = useRef<GestureState>({
    active: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
    startTime: 0,
    lastX: 0,
    lastTime: 0,
    velocityX: 0,
    lockedAxis: 'none',
    captured: false,
  });
  const coverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const coverRafRef = useRef<number | null>(null);
  const coverRaf2Ref = useRef<number | null>(null);
  const lastProgressRatioRef = useRef<number>(0);
  const skipNextProgressReportRef = useRef(false);
  const lastRestoredKeyRef = useRef<string>('');
  const prevChapterIndexRef = useRef<number>(activeChapterIndex);
  const scrollTapRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const scrollMetricsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoScrollNextAttemptRef = useRef(false);

  // Live clock & auto-read metrics/countdown
  const [clockText, setClockText] = useState(() => formatClockHHMM(new Date()));
  const [docHidden, setDocHidden] = useState(
    () => typeof document !== 'undefined' && document.visibilityState !== 'visible',
  );
  const [currentPageMetrics, setCurrentPageMetrics] = useState<{
    visibleChars: number;
    visibleLines: number;
  }>({ visibleChars: 0, visibleLines: 0 });
  const [autoCountdownSec, setAutoCountdownSec] = useState<number | null>(null);
  const [autoDisplayMetrics, setAutoDisplayMetrics] = useState<{
    visibleChars: number;
    visibleLines: number;
  }>({ visibleChars: 0, visibleLines: 0 });

  const autoPaused = menuVisible || activeOverlay !== null || tocOpen || docHidden;

  // Derived horizontal column geometry
  const { stride, columnWidth, columnGap } = useMemo(
    () => computeColumnGeometry(viewportSize.width, settings.mobilePaddingX),
    [viewportSize.width, settings.mobilePaddingX],
  );
  const padX = columnGap / 2;
  const colHeight = Math.max(100, viewportSize.height - VERTICAL_COL_PAD * 2);

  // Clear animation timers helper
  const clearCoverTimers = useCallback(() => {
    if (coverTimerRef.current !== null) {
      clearTimeout(coverTimerRef.current);
      coverTimerRef.current = null;
    }
    if (coverRafRef.current !== null) {
      cancelAnimationFrame(coverRafRef.current);
      coverRafRef.current = null;
    }
    if (coverRaf2Ref.current !== null) {
      cancelAnimationFrame(coverRaf2Ref.current);
      coverRaf2Ref.current = null;
    }
  }, []);

  useEffect(() => clearCoverTimers, [clearCoverTimers]);

  // Reset cover transition when switching modes or chapters
  useEffect(() => {
    clearCoverTimers();
    setCoverTransition(null);
    setIsDragging(false);
    setDragX(0);
    setRawDragX(0);
    setSlideAnimate(false);
  }, [mode, activeChapterIndex, clearCoverTimers]);

  // Live clock HH:MM updater
  useEffect(() => {
    const updateClock = () => setClockText(formatClockHHMM(new Date()));
    updateClock();
    const id = setInterval(updateClock, 15000);
    return () => clearInterval(id);
  }, []);

  // Document visibility listener
  useEffect(() => {
    const onVisibility = () => {
      setDocHidden(document.visibilityState !== 'visible');
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // Screen Wake Lock API
  useEffect(() => {
    if (!settings.mobileKeepScreenOn) return;
    let active = true;
    let wakeLock: WakeLockSentinel | null = null;

    const acquire = async () => {
      if (!active || document.visibilityState !== 'visible') return;
      const wl = (navigator as Navigator & { wakeLock?: WakeLock }).wakeLock;
      if (!wl) return;
      try {
        const nextLock = await wl.request('screen');
        if (!active) {
          void nextLock.release().catch(() => {});
          return;
        }
        wakeLock = nextLock;
        nextLock.addEventListener('release', () => {
          if (wakeLock === nextLock) wakeLock = null;
        });
      } catch {
        // Ignore unsupported or rejected wake lock requests
      }
    };

    void acquire();
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        void acquire();
      }
    };
    document.addEventListener('visibilitychange', onVis);

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVis);
      if (wakeLock) {
        void wakeLock.release().catch(() => {});
        wakeLock = null;
      }
    };
  }, [settings.mobileKeepScreenOn]);

  // Observe viewport size using ResizeObserver (horizontal modes)
  useLayoutEffect(() => {
    if (isScrollMode) return;
    const el = viewportRef.current;
    if (!el) return;

    const measure = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.floor(rect.width);
      const h = Math.floor(rect.height);
      if (w > 0 && h > 0) {
        setViewportSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      }
    };

    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isScrollMode]);

  // Measure current page metrics helper
  const measureMetricsNow = useCallback((): { visibleChars: number; visibleLines: number } => {
    if (isScrollMode) {
      const el = scrollContainerRef.current;
      if (!el) return { visibleChars: 0, visibleLines: 0 };
      const lineBoxH = Math.max(12, settings.mobileFontSize * settings.mobileLineHeight);
      return measureVisiblePageMetrics(el, lineBoxH);
    }
    const vpEl = viewportRef.current;
    const cEl = contentRef.current;
    if (!vpEl || !cEl) return { visibleChars: 0, visibleLines: 0 };
    return measureCurrentColumnMetrics(cEl, vpEl.getBoundingClientRect());
  }, [isScrollMode, settings.mobileFontSize, settings.mobileLineHeight]);

  // Measure total pages & handle restoration (chapter jump, prev-chapter last page, font/resize reflow)
  useLayoutEffect(() => {
    if (isScrollMode) return;
    const cEl = contentRef.current;
    if (!cEl || !currentChapter || loadingChapter) return;
    if (viewportSize.width <= 0 || viewportSize.height <= 0) return;

    const sentinelLeft = sentinelRef.current?.offsetLeft;
    const computedTotal = computeTotalPages(cEl.scrollWidth, columnGap, stride, sentinelLeft);
    setTotalPages(computedTotal);

    const chapterChanged = prevChapterIndexRef.current !== currentChapter.chapterIndex;
    prevChapterIndexRef.current = currentChapter.chapterIndex;

    const restoreKey = `${jumpNonce}:${currentChapter.chapterIndex}`;
    const hasPendingRestore =
      pendingScrollRatio !== null && currentChapter.chapterIndex === activeChapterIndex;

    if (hasPendingRestore && lastRestoredKeyRef.current !== restoreKey) {
      lastRestoredKeyRef.current = restoreKey;
      const targetIdx = ratioToPageIndex(pendingScrollRatio, computedTotal);
      lastProgressRatioRef.current = pageIndexToRatio(targetIdx, computedTotal);
      skipNextProgressReportRef.current = true;
      setSlideAnimate(false);
      setPageIndex(targetIdx);
      clearPendingScrollRatio();
      return;
    }

    if (chapterChanged) {
      lastProgressRatioRef.current = 0;
      setSlideAnimate(false);
      setPageIndex(0);
      return;
    }

    // Reflow (resize, font size, line height, paragraph gap, padding, indent, title visibility)
    const reflowIdx = ratioToPageIndex(lastProgressRatioRef.current, computedTotal);
    setSlideAnimate(false);
    setPageIndex((prev) => {
      if (prev >= computedTotal) return Math.max(0, computedTotal - 1);
      if (reflowIdx !== prev) return reflowIdx;
      return prev;
    });
  }, [
    isScrollMode,
    currentChapter,
    loadingChapter,
    viewportSize.width,
    viewportSize.height,
    columnGap,
    stride,
    settings.mobileFontSize,
    settings.mobileLineHeight,
    settings.mobileParagraphGap,
    settings.mobilePaddingX,
    settings.showChapterTitle,
    settings.textIndent,
    mode,
    jumpNonce,
    pendingScrollRatio,
    activeChapterIndex,
    clearPendingScrollRatio,
  ]);

  // Re-measure totalPages once fonts finish settling in case webfont changed column count
  useEffect(() => {
    if (isScrollMode || !currentChapter || loadingChapter) return;
    let cancelled = false;
    const recheck = () => {
      if (cancelled) return;
      const cEl = contentRef.current;
      if (!cEl) return;
      const nextTotal = computeTotalPages(cEl.scrollWidth, columnGap, stride, sentinelRef.current?.offsetLeft);
      setTotalPages((prev) => (prev === nextTotal ? prev : nextTotal));
      setPageIndex((prev) => Math.min(prev, Math.max(0, nextTotal - 1)));
    };
    const raf = requestAnimationFrame(recheck);
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
    if (fonts?.ready) {
      void fonts.ready.then(recheck);
    }
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [
    isScrollMode,
    currentChapter,
    loadingChapter,
    columnGap,
    stride,
    settings.mobileFontSize,
    settings.mobileLineHeight,
    settings.mobileParagraphGap,
    settings.textIndent,
    settings.showChapterTitle,
  ]);

  // Restore scroll position in vertical 'scroll' mode on chapter jump
  useLayoutEffect(() => {
    if (!isScrollMode || loadingChapter) return;
    const container = scrollContainerRef.current;
    if (!container || loadedChapters.length === 0) return;

    const restoreKey = `scroll:${jumpNonce}:${activeChapterIndex}`;
    if (pendingScrollRatio === null || lastRestoredKeyRef.current === restoreKey) return;

    const article = container.querySelector<HTMLElement>(
      `[data-chapter-index="${activeChapterIndex}"]`,
    );
    if (!article) return;

    lastRestoredKeyRef.current = restoreKey;
    const maxLocal = Math.max(0, article.offsetHeight - container.clientHeight);
    const prevTop = container.scrollTop;
    const targetTop = Math.max(0, article.offsetTop + maxLocal * clamp(pendingScrollRatio, 0, 1));
    container.scrollTop = targetTop;
    setScrollLocalRatio(clamp(pendingScrollRatio, 0, 1));
    lastProgressRatioRef.current = clamp(pendingScrollRatio, 0, 1);
    if (Math.abs(container.scrollTop - prevTop) >= 0.5) {
      skipNextProgressReportRef.current = true;
    }
    clearPendingScrollRatio();
  }, [
    isScrollMode,
    loadingChapter,
    loadedChapters,
    activeChapterIndex,
    jumpNonce,
    pendingScrollRatio,
    clearPendingScrollRatio,
  ]);

  // Persist reading progress whenever horizontal pageIndex changes
  useEffect(() => {
    if (isScrollMode || loadingChapter || !currentChapter) return;
    if (currentChapter.chapterIndex !== activeChapterIndex) return;
    if (pendingScrollRatio !== null) return;

    const ratio = pageIndexToRatio(pageIndex, totalPages);
    lastProgressRatioRef.current = ratio;

    if (skipNextProgressReportRef.current) {
      skipNextProgressReportRef.current = false;
      return;
    }

    reportVisibleProgress(activeChapterIndex, ratio);
  }, [
    isScrollMode,
    loadingChapter,
    currentChapter,
    activeChapterIndex,
    pendingScrollRatio,
    pageIndex,
    totalPages,
    reportVisibleProgress,
  ]);

  // Prefetch next chapter silently when reaching last 2 pages in horizontal modes
  useEffect(() => {
    if (isScrollMode || loadingChapter || loadingNext || chapterError) return;
    if (!hasNextChapter || totalPages <= 0) return;
    if (pageIndex < totalPages - 2) return;
    const alreadyHasNext = loadedChapters.some((c) => c.chapterIndex === activeChapterIndex + 1);
    if (alreadyHasNext || streamNextError) return;
    void loadNextInStream();
  }, [
    isScrollMode,
    loadingChapter,
    loadingNext,
    chapterError,
    streamNextError,
    hasNextChapter,
    totalPages,
    pageIndex,
    loadedChapters,
    activeChapterIndex,
    loadNextInStream,
  ]);

  // Keep currentPageMetrics updated when page/layout changes
  useEffect(() => {
    if (loadingChapter || !currentChapter) return;
    const delay = mode === 'slide' ? SLIDE_TRANSITION_MS + 40 : 40;
    const timer = setTimeout(() => {
      setCurrentPageMetrics(measureMetricsNow());
    }, delay);
    return () => clearTimeout(timer);
  }, [
    loadingChapter,
    currentChapter,
    pageIndex,
    totalPages,
    viewportSize.width,
    viewportSize.height,
    settings.mobileFontSize,
    settings.mobileLineHeight,
    settings.mobileParagraphGap,
    settings.mobilePaddingX,
    settings.showChapterTitle,
    settings.textIndent,
    mode,
    measureMetricsNow,
  ]);

  // Cover animation kickoff helper
  const runCoverTransition = useCallback(
    (direction: 'next' | 'prev', commit: boolean, fromTap: boolean) => {
      clearCoverTimers();
      const vpW = Math.max(1, viewportSize.width);
      const startX = direction === 'next' ? 0 : -vpW;
      const endX = direction === 'next' ? -vpW : 0;
      const targetX = commit ? endX : startX;

      if (fromTap) {
        setCoverTransition({ direction, targetX: startX, animate: false, commit });
        coverRafRef.current = requestAnimationFrame(() => {
          coverRaf2Ref.current = requestAnimationFrame(() => {
            setCoverTransition({ direction, targetX, animate: true, commit });
          });
        });
      } else {
        setCoverTransition({ direction, targetX, animate: true, commit });
      }

      coverTimerRef.current = setTimeout(() => {
        coverTimerRef.current = null;
        if (commit) {
          setPageIndex((prev) =>
            direction === 'next'
              ? Math.min(Math.max(0, totalPages - 1), prev + 1)
              : Math.max(0, prev - 1),
          );
        }
        setCoverTransition(null);
        setDragX(0);
        setRawDragX(0);
      }, SLIDE_TRANSITION_MS + 24);
    },
    [clearCoverTimers, viewportSize.width, totalPages],
  );

  // Page navigation actions
  const goNextPage = useCallback((): boolean => {
    if (loadingChapter || !currentChapter || coverTransition) return false;
    if (pageIndex < totalPages - 1) {
      if (mode === 'cover') {
        runCoverTransition('next', true, true);
      } else if (mode === 'slide') {
        setSlideAnimate(true);
        setPageIndex((prev) => Math.min(totalPages - 1, prev + 1));
      } else {
        setSlideAnimate(false);
        setPageIndex((prev) => Math.min(totalPages - 1, prev + 1));
      }
      return true;
    }
    if (hasNextChapter) {
      void loadChapter(activeChapterIndex + 1, false, 0);
      return true;
    }
    notify('已经是最后一页', 'info');
    return false;
  }, [
    loadingChapter,
    currentChapter,
    coverTransition,
    pageIndex,
    totalPages,
    mode,
    runCoverTransition,
    hasNextChapter,
    loadChapter,
    activeChapterIndex,
    notify,
  ]);

  const goPrevPage = useCallback((): boolean => {
    if (loadingChapter || !currentChapter || coverTransition) return false;
    if (pageIndex > 0) {
      if (mode === 'cover') {
        runCoverTransition('prev', true, true);
      } else if (mode === 'slide') {
        setSlideAnimate(true);
        setPageIndex((prev) => Math.max(0, prev - 1));
      } else {
        setSlideAnimate(false);
        setPageIndex((prev) => Math.max(0, prev - 1));
      }
      return true;
    }
    if (hasPrevChapter) {
      void loadChapter(activeChapterIndex - 1, false, 1);
      return true;
    }
    notify('已经是第一章', 'info');
    return false;
  }, [
    loadingChapter,
    currentChapter,
    coverTransition,
    pageIndex,
    mode,
    runCoverTransition,
    hasPrevChapter,
    loadChapter,
    activeChapterIndex,
    notify,
  ]);

  // Menu handlers
  const handleCloseAllMenus = useCallback(() => {
    setMenuVisible(false);
    setActiveOverlay(null);
    setTocOpen(false);
  }, []);

  const handleOpenMenus = useCallback(() => {
    setCurrentPageMetrics(measureMetricsNow());
    setMenuVisible(true);
  }, [measureMetricsNow]);

  const handleOpenToc = useCallback(() => {
    setActiveOverlay(null);
    setMenuVisible(false);
    setTocOpen(true);
  }, []);

  const handleSetOverlay = useCallback(
    (overlay: ReaderOverlayKind) => {
      if (overlay === 'autoread') {
        setCurrentPageMetrics(measureMetricsNow());
      }
      setActiveOverlay(overlay);
    },
    [measureMetricsNow],
  );

  // Stop auto-read on chapter load error
  useEffect(() => {
    if (autoScroll && chapterError) {
      setAutoScroll(false);
      notify('章节加载失败，已停止自动阅读', 'error');
    }
  }, [autoScroll, chapterError, setAutoScroll, notify]);

  // Dynamic auto-read scheduler (fixed / chars / lines)
  useEffect(() => {
    if (!autoScroll || autoPaused || loadingChapter || chapterError || !currentChapter) {
      if (!autoScroll) setAutoCountdownSec(null);
      return;
    }

    let cancelled = false;
    let measureTimer: ReturnType<typeof setTimeout> | null = null;
    let advanceTimer: ReturnType<typeof setTimeout> | null = null;
    let tickTimer: ReturnType<typeof setInterval> | null = null;

    const clearTimers = () => {
      if (measureTimer !== null) clearTimeout(measureTimer);
      if (advanceTimer !== null) clearTimeout(advanceTimer);
      if (tickTimer !== null) clearInterval(tickTimer);
      measureTimer = null;
      advanceTimer = null;
      tickTimer = null;
    };

    const scheduleStep = () => {
      if (cancelled) return;
      const metrics = measureMetricsNow();
      setCurrentPageMetrics(metrics);
      setAutoDisplayMetrics(metrics);

      const schedule = computeAutoPageSchedule(settings, metrics);
      const deadline = Date.now() + schedule.intervalMs;
      setAutoCountdownSec(schedule.intervalSec);

      tickTimer = setInterval(() => {
        if (cancelled) return;
        const leftSec = Math.max(0, (deadline - Date.now()) / 1000);
        setAutoCountdownSec(leftSec);
      }, 250);

      advanceTimer = setTimeout(() => {
        clearTimers();
        if (cancelled) return;

        if (isScrollMode) {
          const container = scrollContainerRef.current;
          if (!container) return;
          const lineBoxH = Math.max(12, settings.mobileFontSize * settings.mobileLineHeight);
          const atBottom =
            container.scrollTop + container.clientHeight >= container.scrollHeight - 8;

          if (!atBottom) {
            const step = Math.max(lineBoxH * 2, container.clientHeight - lineBoxH * 1.2);
            container.scrollBy({ top: step, behavior: 'smooth' });
            measureTimer = setTimeout(scheduleStep, 360);
            return;
          }

          if (hasMoreAfterStream) {
            if (autoScrollNextAttemptRef.current) return;
            autoScrollNextAttemptRef.current = true;
            void loadNextInStream().then((ok) => {
              autoScrollNextAttemptRef.current = false;
              if (cancelled) return;
              if (ok) {
                measureTimer = setTimeout(scheduleStep, 160);
              } else {
                setAutoScroll(false);
                notify('下一章加载失败，已停止自动阅读', 'error');
              }
            });
            return;
          }

          setAutoScroll(false);
          notify('已自动阅读至本书末尾', 'info');
          return;
        }

        // Horizontal modes
        if (pageIndex < totalPages - 1) {
          goNextPage();
        } else if (hasNextChapter) {
          void loadChapter(activeChapterIndex + 1, false, 0);
        } else {
          setAutoScroll(false);
          notify('已自动阅读至本书末尾', 'info');
        }
      }, schedule.intervalMs);
    };

    const initialDelay = mode === 'slide' ? SLIDE_TRANSITION_MS + 70 : 60;
    measureTimer = setTimeout(scheduleStep, initialDelay);

    return () => {
      cancelled = true;
      clearTimers();
    };
  }, [
    autoScroll,
    autoPaused,
    loadingChapter,
    chapterError,
    currentChapter,
    isScrollMode,
    mode,
    pageIndex,
    totalPages,
    hasNextChapter,
    hasMoreAfterStream,
    activeChapterIndex,
    settings,
    measureMetricsNow,
    goNextPage,
    loadChapter,
    loadNextInStream,
    setAutoScroll,
    notify,
  ]);

  // Subtle keyboard arrow navigation when previewing on desktop (?mobile=1)
  useEffect(() => {
    if (isScrollMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (menuVisible || activeOverlay !== null || tocOpen) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
        e.preventDefault();
        goNextPage();
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        goPrevPage();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isScrollMode, menuVisible, activeOverlay, tocOpen, goNextPage, goPrevPage]);

  // Unified pointer/touch handlers for horizontal modes
  const handleHorizontalPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (coverTransition) return;

    const now = performance.now();
    gestureRef.current = {
      active: true,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startTime: now,
      lastX: e.clientX,
      lastTime: now,
      velocityX: 0,
      lockedAxis: 'none',
      captured: false,
    };
  };

  const handleHorizontalPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g.active || g.pointerId !== e.pointerId) return;
    if (menuVisible || activeOverlay !== null || tocOpen || loadingChapter || !currentChapter) {
      return;
    }

    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;

    if (g.lockedAxis === 'none') {
      if (Math.abs(dx) <= 6 && Math.abs(dy) <= 6) return;
      if (Math.abs(dx) >= Math.abs(dy)) {
        g.lockedAxis = 'x';
        try {
          e.currentTarget.setPointerCapture?.(e.pointerId);
          g.captured = true;
        } catch {
          // Ignore environments that reject pointer capture
        }
        setSlideAnimate(false);
        setIsDragging(true);
      } else {
        g.lockedAxis = 'y';
        return;
      }
    }

    if (g.lockedAxis !== 'x') return;

    const now = performance.now();
    const dt = now - g.lastTime;
    if (dt >= 4) {
      const instV = (e.clientX - g.lastX) / dt;
      g.velocityX = g.velocityX * 0.4 + instV * 0.6;
      g.lastX = e.clientX;
      g.lastTime = now;
    }

    const vpW = Math.max(1, viewportSize.width);
    const clampedRaw = clamp(dx, -vpW, vpW);
    setRawDragX(clampedRaw);

    if (mode === 'none') {
      setDragX(0);
      return;
    }

    const atLeftBoundary = pageIndex === 0 && clampedRaw > 0;
    const atRightBoundary = pageIndex >= totalPages - 1 && clampedRaw < 0;
    const visualDx =
      atLeftBoundary || atRightBoundary ? clampedRaw * BOUNDARY_RESISTANCE : clampedRaw;
    setDragX(visualDx);
  };

  const resetGesture = (el: HTMLDivElement, pointerId: number) => {
    const g = gestureRef.current;
    if (g.captured) {
      try {
        el.releasePointerCapture?.(pointerId);
      } catch {
        // ignore
      }
    }
    g.active = false;
    g.captured = false;
    g.lockedAxis = 'none';
  };

  const handleHorizontalPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g.active || g.pointerId !== e.pointerId) return;

    const el = e.currentTarget;
    const now = performance.now();
    const elapsed = now - g.startTime;
    const rawDx = e.clientX - g.startX;
    const rawDy = e.clientY - g.startY;
    const totalDist = Math.hypot(rawDx, rawDy);
    const effectiveVel = now - g.lastTime > 80 ? 0 : g.velocityX;
    const wasHorizontal = g.lockedAxis === 'x';

    resetGesture(el, e.pointerId);

    // Tap detection
    if (totalDist < TAP_MAX_DIST && elapsed < TAP_MAX_DURATION_MS) {
      setIsDragging(false);
      setDragX(0);
      setRawDragX(0);

      if (menuVisible || activeOverlay !== null || tocOpen) {
        handleCloseAllMenus();
        return;
      }
      if (loadingChapter || !currentChapter) return;

      const rect = el.getBoundingClientRect();
      const relX = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;
      if (relX < 0.3) {
        goPrevPage();
      } else if (relX > 0.7) {
        goNextPage();
      } else {
        handleOpenMenus();
      }
      return;
    }

    if (!wasHorizontal || menuVisible || activeOverlay !== null || tocOpen || loadingChapter || !currentChapter) {
      setIsDragging(false);
      setDragX(0);
      setRawDragX(0);
      return;
    }

    const action = resolveSwipeCommit({
      dragX: rawDx,
      velocityX: effectiveVel,
      viewportWidth: viewportSize.width,
      pageIndex,
      totalPages,
      hasPrevChapter,
      hasNextChapter,
    });

    setIsDragging(false);

    if (mode === 'cover') {
      const canNextInCh = rawDx < 0 && pageIndex < totalPages - 1;
      const canPrevInCh = rawDx > 0 && pageIndex > 0;

      if (action === 'next-page' && canNextInCh) {
        runCoverTransition('next', true, false);
        return;
      }
      if (action === 'prev-page' && canPrevInCh) {
        runCoverTransition('prev', true, false);
        return;
      }
      if (action === 'next-chapter') {
        setDragX(0);
        setRawDragX(0);
        void loadChapter(activeChapterIndex + 1, false, 0);
        return;
      }
      if (action === 'prev-chapter') {
        setDragX(0);
        setRawDragX(0);
        void loadChapter(activeChapterIndex - 1, false, 1);
        return;
      }
      if (canNextInCh) {
        runCoverTransition('next', false, false);
        return;
      }
      if (canPrevInCh) {
        runCoverTransition('prev', false, false);
        return;
      }
      setSlideAnimate(true);
      setDragX(0);
      setRawDragX(0);
      return;
    }

    // 'slide' & 'none'
    setDragX(0);
    setRawDragX(0);
    if (action === 'next-page') {
      setSlideAnimate(mode === 'slide');
      setPageIndex((prev) => Math.min(totalPages - 1, prev + 1));
    } else if (action === 'prev-page') {
      setSlideAnimate(mode === 'slide');
      setPageIndex((prev) => Math.max(0, prev - 1));
    } else if (action === 'next-chapter') {
      setSlideAnimate(false);
      void loadChapter(activeChapterIndex + 1, false, 0);
    } else if (action === 'prev-chapter') {
      setSlideAnimate(false);
      void loadChapter(activeChapterIndex - 1, false, 1);
    } else if (mode === 'slide') {
      setSlideAnimate(true);
    }
  };

  const handleHorizontalPointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g.active || g.pointerId !== e.pointerId) return;
    resetGesture(e.currentTarget, e.pointerId);
    setIsDragging(false);
    setDragX(0);
    setRawDragX(0);
    if (mode === 'slide') setSlideAnimate(true);
  };

  // Vertical 'scroll' mode handlers
  const handleVerticalScroll = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container || loadedChapters.length === 0) return;

    const cRect = container.getBoundingClientRect();
    const probeY = cRect.top + Math.min(80, cRect.height * 0.25);
    const articles = container.querySelectorAll<HTMLElement>('[data-chapter-index]');
    let visibleArticle: HTMLElement | null = null;
    for (let i = 0; i < articles.length; i++) {
      const aRect = articles[i].getBoundingClientRect();
      if (aRect.top <= probeY && aRect.bottom >= probeY) {
        visibleArticle = articles[i];
        break;
      }
      if (!visibleArticle && aRect.bottom > cRect.top) {
        visibleArticle = articles[i];
      }
    }

    if (visibleArticle) {
      const chIdx = Number(visibleArticle.dataset.chapterIndex);
      if (Number.isFinite(chIdx)) {
        const aRect = visibleArticle.getBoundingClientRect();
        const maxLocal = Math.max(0, aRect.height - cRect.height);
        const localRatio =
          maxLocal <= 1
            ? aRect.bottom <= cRect.bottom + 2
              ? 1
              : 0
            : clamp((cRect.top - aRect.top) / maxLocal, 0, 1);
        setScrollLocalRatio(localRatio);
        lastProgressRatioRef.current = localRatio;
        if (skipNextProgressReportRef.current) {
          skipNextProgressReportRef.current = false;
        } else {
          reportVisibleProgress(chIdx, localRatio);
        }
      }
    }

    // Stream next chapter when approaching bottom
    const remaining = container.scrollHeight - (container.scrollTop + container.clientHeight);
    if (
      remaining < Math.max(400, container.clientHeight * 0.9) &&
      hasMoreAfterStream &&
      !loadingNext &&
      !loadingChapter &&
      !streamNextError
    ) {
      void loadNextInStream();
    }

    // Refresh auto-read metrics after scroll settles
    if (scrollMetricsTimerRef.current) clearTimeout(scrollMetricsTimerRef.current);
    scrollMetricsTimerRef.current = setTimeout(() => {
      setCurrentPageMetrics(measureMetricsNow());
    }, 160);
  }, [
    loadedChapters.length,
    reportVisibleProgress,
    hasMoreAfterStream,
    loadingNext,
    loadingChapter,
    streamNextError,
    loadNextInStream,
    measureMetricsNow,
  ]);

  useEffect(() => {
    return () => {
      if (scrollMetricsTimerRef.current) clearTimeout(scrollMetricsTimerRef.current);
    };
  }, []);

  const handleScrollPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    scrollTapRef.current = { x: e.clientX, y: e.clientY, t: performance.now() };
  };

  const handleScrollPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = scrollTapRef.current;
    scrollTapRef.current = null;
    if (!start) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, textarea')) return;

    const dist = Math.hypot(e.clientX - start.x, e.clientY - start.y);
    const elapsed = performance.now() - start.t;
    if (dist >= TAP_MAX_DIST || elapsed >= TAP_MAX_DURATION_MS) return;

    if (menuVisible || activeOverlay !== null || tocOpen) {
      handleCloseAllMenus();
      return;
    }
    handleOpenMenus();
  };

  // Brightness overlay opacity
  const clampedBrightness = clamp(
    Number.isFinite(settings.mobileBrightness) ? settings.mobileBrightness : 1,
    0.35,
    1,
  );
  const brightnessDimOpacity = (1 - clampedBrightness) * 0.72;

  // Progress % for bottom bar
  const chapterPctRatio = isScrollMode
    ? scrollLocalRatio
    : totalPages <= 1
      ? activeChapterIndex === Math.max(0, chapters.length - 1)
        ? 1
        : 0
      : pageIndex / (totalPages - 1);
  const overallRatio =
    chapters.length === 0
      ? 0
      : chapters.length === 1
        ? chapterPctRatio
        : (activeChapterIndex + chapterPctRatio) / chapters.length;
  const progressPct = clamp(Math.round(overallRatio * 100), 0, 100);

  // Auto-read countdown pill label
  const countdownPillText = useMemo(() => {
    if (!autoScroll || !settings.autoPageShowCountdown) return null;
    if (autoPaused) return '自动已暂停';
    if (autoCountdownSec === null) return null;
    const secStr = `${autoCountdownSec.toFixed(1)}s`;
    if (settings.autoPageMode === 'chars' && autoDisplayMetrics.visibleChars > 0) {
      return `${secStr} · ${autoDisplayMetrics.visibleChars} 字`;
    }
    if (settings.autoPageMode === 'lines' && autoDisplayMetrics.visibleLines > 0) {
      return `${secStr} · ${autoDisplayMetrics.visibleLines} 行`;
    }
    return secStr;
  }, [
    autoScroll,
    settings.autoPageShowCountdown,
    settings.autoPageMode,
    autoPaused,
    autoCountdownSec,
    autoDisplayMetrics.visibleChars,
    autoDisplayMetrics.visibleLines,
  ]);

  // Boundary edge pill during drag
  const boundaryHint = useMemo(() => {
    if (isScrollMode || !isDragging) return null;
    const ready = Math.abs(rawDragX) > viewportSize.width * 0.18;
    if (pageIndex >= totalPages - 1 && rawDragX < -16) {
      return {
        side: 'right' as const,
        label: hasNextChapter ? '松手进入下一章' : '已经是最后一页',
        active: ready && hasNextChapter,
      };
    }
    if (pageIndex === 0 && rawDragX > 16) {
      return {
        side: 'left' as const,
        label: hasPrevChapter ? '松手进入上一章' : '已经是第一章',
        active: ready && hasPrevChapter,
      };
    }
    return null;
  }, [isScrollMode, isDragging, rawDragX, viewportSize.width, pageIndex, totalPages, hasNextChapter, hasPrevChapter]);

  // Multi-column chapter renderer (shared between primary layer and temporary cover underlay)
  const renderMultiColumnChapter = (
    chapter: ChapterContent,
    targetPageIndex: number,
    options: {
      isPrimary: boolean;
      extraOffsetX?: number;
      animateSlide?: boolean;
    },
  ) => {
    const paragraphs = chapter.paragraphs;
    const translateX = -targetPageIndex * stride + (options.extraOffsetX ?? 0);
    return (
      <div
        ref={options.isPrimary ? contentRef : undefined}
        style={{
          position: 'absolute',
          top: VERTICAL_COL_PAD,
          left: padX,
          width: `${columnWidth}px`,
          height: `${colHeight}px`,
          columnWidth: `${columnWidth}px`,
          columnGap: `${columnGap}px`,
          columnFill: 'auto',
          overflow: 'visible',
          fontFamily: LITERARY_FONT_FAMILY,
          fontSize: `${settings.mobileFontSize}px`,
          lineHeight: settings.mobileLineHeight,
          color: theme.text,
          transform: `translate3d(${translateX}px, 0, 0)`,
          transition: options.animateSlide
            ? `transform ${SLIDE_TRANSITION_MS}ms ${SLIDE_EASING}`
            : 'none',
          willChange: 'transform',
        }}
      >
        {settings.showChapterTitle && (
          <div
            data-line-block="true"
            style={{
              fontSize: `${Math.round(settings.mobileFontSize * 1.32)}px`,
              lineHeight: 1.4,
              fontWeight: 700,
              color: theme.text,
              marginBottom: `${Math.max(16, Math.round(settings.mobileParagraphGap * 1.35))}px`,
              textAlign: 'left',
              breakAfter: 'avoid',
            }}
          >
            {chapter.title}
            {options.isPrimary && paragraphs.length === 0 && (
              <span
                ref={sentinelRef}
                aria-hidden="true"
                style={{
                  display: 'inline-block',
                  width: 0,
                  height: 0,
                  overflow: 'hidden',
                  verticalAlign: 'baseline',
                }}
              />
            )}
          </div>
        )}
        {paragraphs.length > 0 ? (
          paragraphs.map((text, idx) => (
            <p
              key={idx}
              data-line-block="true"
              style={{
                marginTop: 0,
                marginBottom: `${settings.mobileParagraphGap}px`,
                textIndent: settings.textIndent ? '2em' : '0',
                textAlign: 'justify',
                wordBreak: 'break-word',
                overflowWrap: 'anywhere',
                orphans: 1,
                widows: 1,
              }}
            >
              {text}
              {options.isPrimary && idx === paragraphs.length - 1 && (
                <span
                  ref={sentinelRef}
                  aria-hidden="true"
                  style={{
                    display: 'inline-block',
                    width: 0,
                    height: 0,
                    overflow: 'hidden',
                    verticalAlign: 'baseline',
                  }}
                />
              )}
            </p>
          ))
        ) : (
          <p
            data-line-block="true"
            style={{
              marginTop: 0,
              color: theme.secondary,
            }}
          >
            （本章暂无正文内容）
            {options.isPrimary && !settings.showChapterTitle && (
              <span
                ref={sentinelRef}
                aria-hidden="true"
                style={{
                  display: 'inline-block',
                  width: 0,
                  height: 0,
                  overflow: 'hidden',
                  verticalAlign: 'baseline',
                }}
              />
            )}
          </p>
        )}
      </div>
    );
  };

  // Determine cover mode dual-layer geometry
  const coverLayerState = useMemo(() => {
    if (mode !== 'cover' || !currentChapter) return null;
    const vpW = Math.max(1, viewportSize.width);

    if (coverTransition) {
      const { direction, targetX, animate, commit } = coverTransition;
      const topPageIdx = direction === 'next' ? pageIndex : Math.max(0, pageIndex - 1);
      const underPageIdx =
        direction === 'next' ? Math.min(totalPages - 1, pageIndex + 1) : pageIndex;
      return {
        topPageIdx,
        underPageIdx,
        topTranslateX: targetX,
        animateTop: animate,
        primaryIsTop: direction === 'next',
        showUnder: direction === 'next' ? pageIndex + 1 < totalPages : pageIndex > 0,
        commit,
      };
    }

    if (isDragging) {
      if (dragX < 0 && pageIndex < totalPages - 1) {
        return {
          topPageIdx: pageIndex,
          underPageIdx: pageIndex + 1,
          topTranslateX: Math.max(-vpW, dragX),
          animateTop: false,
          primaryIsTop: true,
          showUnder: true,
          commit: false,
        };
      }
      if (dragX > 0 && pageIndex > 0) {
        return {
          topPageIdx: pageIndex - 1,
          underPageIdx: pageIndex,
          topTranslateX: Math.min(0, -vpW + dragX),
          animateTop: false,
          primaryIsTop: false,
          showUnder: true,
          commit: false,
        };
      }
    }

    return null;
  }, [mode, currentChapter, viewportSize.width, coverTransition, isDragging, dragX, pageIndex, totalPages]);

  const handleRetry = () => {
    if (chapters.length === 0 && activeBookId) {
      void openBook(activeBookId);
      return;
    }
    void loadChapter(activeChapterIndex, false, 0);
  };

  const displayChapterTitle =
    currentChapter?.title ?? chapters[activeChapterIndex]?.title ?? activeBook?.title ?? '阅读';

  return (
    <div
      className="w-screen h-screen relative overflow-hidden select-none flex flex-col"
      style={{ backgroundColor: theme.bg, color: theme.text }}
    >
      {/* Brightness overlay */}
      <div
        className="pointer-events-none fixed inset-0 z-30"
        style={{
          backgroundColor: '#000000',
          opacity: brightnessDimOpacity,
        }}
      />

      {/* Minimal top status bar */}
      <header className="shrink-0 safe-pt z-10">
        <div
          className="h-7 px-4 flex items-center justify-between gap-2 text-[11px]"
          style={{ color: theme.secondary }}
        >
          <span className="min-w-0 truncate">{displayChapterTitle}</span>
          {countdownPillText && (
            <span
              className="shrink-0 rounded-full px-2 py-0.5 text-[10px] leading-none font-mono tabular-nums"
              style={{
                backgroundColor: theme.surface,
                border: `1px solid ${theme.border}`,
                color: autoPaused ? theme.secondary : theme.accent,
              }}
            >
              {countdownPillText}
            </span>
          )}
        </div>
      </header>

      {/* Main reading canvas */}
      {chapterError && !loadingChapter ? (
        <div className="flex-1 min-h-0 flex flex-col items-center justify-center px-6 text-center gap-4">
          <div
            className="w-14 h-14 rounded-2xl flex items-center justify-center"
            style={{ backgroundColor: theme.surface, border: `1px solid ${theme.border}` }}
          >
            <AlertCircle size={26} style={{ color: theme.accent }} />
          </div>
          <div className="space-y-1.5 max-w-[300px]">
            <div className="text-[15px] font-semibold" style={{ color: theme.text }}>
              章节加载失败
            </div>
            <div className="text-[12px] leading-relaxed break-words" style={{ color: theme.secondary }}>
              {chapterError}
            </div>
          </div>
          <div className="flex items-center gap-3 pt-1">
            <button
              type="button"
              onClick={handleRetry}
              className="min-h-[40px] px-5 rounded-full text-[13px] font-medium flex items-center gap-1.5 active:scale-95 transition-transform"
              style={{ backgroundColor: theme.accent, color: '#FFFFFF' }}
            >
              <RefreshCw size={14} />
              重试
            </button>
            <button
              type="button"
              onClick={onOpenSources}
              className="min-h-[40px] px-5 rounded-full text-[13px] font-medium flex items-center gap-1.5 active:scale-95 transition-transform"
              style={{
                backgroundColor: theme.surface,
                color: theme.text,
                border: `1px solid ${theme.border}`,
              }}
            >
              <Globe size={14} />
              检查书源
            </button>
          </div>
        </div>
      ) : isScrollMode ? (
        <div
          ref={scrollContainerRef}
          onScroll={handleVerticalScroll}
          onPointerDown={handleScrollPointerDown}
          onPointerUp={handleScrollPointerUp}
          className="flex-1 min-h-0 overflow-y-auto no-scrollbar relative"
          style={{
            paddingLeft: `${padX}px`,
            paddingRight: `${padX}px`,
            fontFamily: LITERARY_FONT_FAMILY,
            fontSize: `${settings.mobileFontSize}px`,
            lineHeight: settings.mobileLineHeight,
            color: theme.text,
          }}
        >
          {loadedChapters.length === 0 && loadingChapter ? (
            <div className="h-full flex flex-col items-center justify-center gap-2.5">
              <Loader2 size={24} className="animate-spin" style={{ color: theme.accent }} />
              <span className="text-[12px]" style={{ color: theme.secondary }}>
                正在加载章节...
              </span>
            </div>
          ) : (
            <>
              {loadingPrev && (
                <div
                  className="py-4 flex items-center justify-center gap-2 text-[12px]"
                  style={{ color: theme.secondary }}
                >
                  <Loader2 size={14} className="animate-spin" />
                  加载上一章中...
                </div>
              )}

              {loadedChapters.map((ch) => (
                <article
                  key={ch.chapterIndex}
                  data-chapter-index={ch.chapterIndex}
                  className="pt-4 pb-8"
                >
                  {settings.showChapterTitle && (
                    <div
                      data-line-block="true"
                      style={{
                        fontSize: `${Math.round(settings.mobileFontSize * 1.32)}px`,
                        lineHeight: 1.4,
                        fontWeight: 700,
                        color: theme.text,
                        marginBottom: `${Math.max(16, Math.round(settings.mobileParagraphGap * 1.35))}px`,
                      }}
                    >
                      {ch.title}
                    </div>
                  )}
                  {ch.paragraphs.length > 0 ? (
                    ch.paragraphs.map((text, idx) => (
                      <p
                        key={idx}
                        data-line-block="true"
                        style={{
                          marginTop: 0,
                          marginBottom: `${settings.mobileParagraphGap}px`,
                          textIndent: settings.textIndent ? '2em' : '0',
                          textAlign: 'justify',
                          wordBreak: 'break-word',
                          overflowWrap: 'anywhere',
                        }}
                      >
                        {text}
                      </p>
                    ))
                  ) : (
                    <p data-line-block="true" style={{ color: theme.secondary }}>
                      （本章暂无正文内容）
                    </p>
                  )}
                </article>
              ))}

              {/* Cross-chapter footer */}
              <div
                className="py-8 flex flex-col items-center justify-center gap-3 text-[12px]"
                style={{ color: theme.secondary }}
              >
                {loadingNext ? (
                  <div className="flex items-center gap-2">
                    <Loader2 size={14} className="animate-spin" style={{ color: theme.accent }} />
                    正在加载下一章...
                  </div>
                ) : streamNextError ? (
                  <>
                    <div className="text-center px-4">{streamNextError}</div>
                    <button
                      type="button"
                      onClick={() => void loadNextInStream()}
                      className="min-h-[40px] px-5 rounded-full text-[13px] font-medium flex items-center gap-1.5"
                      style={{ backgroundColor: theme.accent, color: '#FFFFFF' }}
                    >
                      <RefreshCw size={13} />
                      重新加载下一章
                    </button>
                  </>
                ) : hasMoreAfterStream ? (
                  <button
                    type="button"
                    onClick={() => void loadNextInStream()}
                    className="min-h-[40px] px-5 rounded-full text-[12px]"
                    style={{
                      backgroundColor: theme.surface,
                      border: `1px solid ${theme.border}`,
                      color: theme.text,
                    }}
                  >
                    加载下一章
                  </button>
                ) : loadedChapters.length > 0 ? (
                  <span>全书完</span>
                ) : null}
              </div>
            </>
          )}
        </div>
      ) : (
        <div
          ref={viewportRef}
          onPointerDown={handleHorizontalPointerDown}
          onPointerMove={handleHorizontalPointerMove}
          onPointerUp={handleHorizontalPointerUp}
          onPointerCancel={handleHorizontalPointerCancel}
          className="flex-1 min-h-0 relative overflow-hidden"
          style={{ touchAction: 'none' }}
        >
          {currentChapter ? (
            mode === 'cover' ? (
              <>
                {/* Underlying adjacent page (only mounted during drag/turn animation) */}
                {coverLayerState && coverLayerState.showUnder && (
                  <div
                    key={coverLayerState.primaryIsTop ? 'cover-under-dup' : 'cover-under-primary'}
                    className="absolute inset-0 overflow-hidden z-0 pointer-events-none"
                    style={{ backgroundColor: theme.bg }}
                    aria-hidden={coverLayerState.primaryIsTop}
                  >
                    {renderMultiColumnChapter(currentChapter, coverLayerState.underPageIdx, {
                      isPrimary: !coverLayerState.primaryIsTop,
                    })}
                  </div>
                )}

                {/* Top sliding page with right-edge shadow (stays mounted across idle + forward turns) */}
                <div
                  key={coverLayerState && !coverLayerState.primaryIsTop ? 'cover-top-dup' : 'cover-top-primary'}
                  className="absolute inset-0 overflow-hidden z-10 pointer-events-none"
                  style={{
                    backgroundColor: theme.bg,
                    boxShadow:
                      coverLayerState || (isDragging && Math.abs(dragX) > 0.5)
                        ? COVER_SHADOW
                        : 'none',
                    transform: `translate3d(${coverLayerState ? coverLayerState.topTranslateX : dragX}px, 0, 0)`,
                    transition: coverLayerState
                      ? coverLayerState.animateTop
                        ? `transform ${SLIDE_TRANSITION_MS}ms ${SLIDE_EASING}`
                        : 'none'
                      : slideAnimate && !isDragging
                        ? `transform ${SLIDE_TRANSITION_MS}ms ${SLIDE_EASING}`
                        : 'none',
                    willChange: 'transform',
                  }}
                  aria-hidden={coverLayerState ? !coverLayerState.primaryIsTop : false}
                >
                  {renderMultiColumnChapter(
                    currentChapter,
                    coverLayerState ? coverLayerState.topPageIdx : pageIndex,
                    {
                      isPrimary: coverLayerState ? coverLayerState.primaryIsTop : true,
                    },
                  )}
                </div>
              </>
            ) : (
              renderMultiColumnChapter(currentChapter, pageIndex, {
                isPrimary: true,
                extraOffsetX: mode === 'slide' ? dragX : 0,
                animateSlide: mode === 'slide' && slideAnimate && !isDragging,
              })
            )
          ) : null}

          {/* Initial empty loading state */}
          {!currentChapter && loadingChapter && (
            <div
              className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 z-20"
              style={{ backgroundColor: theme.bg }}
            >
              <Loader2 size={24} className="animate-spin" style={{ color: theme.accent }} />
              <span className="text-[12px]" style={{ color: theme.secondary }}>
                正在加载章节...
              </span>
            </div>
          )}

          {/* Non-empty chapter switch floating loading badge */}
          {currentChapter && loadingChapter && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center z-20">
              <div
                className="flex items-center gap-2 px-4 py-2 rounded-full text-[12px] shadow-lg"
                style={{
                  backgroundColor: theme.surface,
                  border: `1px solid ${theme.border}`,
                  color: theme.text,
                }}
              >
                <Loader2 size={14} className="animate-spin" style={{ color: theme.accent }} />
                正在切换章节...
              </div>
            </div>
          )}

          {/* Floating boundary drag pill */}
          {boundaryHint && (
            <div
              className={`pointer-events-none absolute top-1/2 -translate-y-1/2 z-20 px-3 py-2 rounded-full text-[11px] font-medium shadow-md transition-colors ${
                boundaryHint.side === 'right' ? 'right-3' : 'left-3'
              }`}
              style={{
                backgroundColor: boundaryHint.active ? theme.accent : theme.surface,
                color: boundaryHint.active ? '#FFFFFF' : theme.secondary,
                border: `1px solid ${boundaryHint.active ? theme.accent : theme.border}`,
              }}
            >
              {boundaryHint.label}
            </div>
          )}
        </div>
      )}

      {/* Minimal bottom status bar */}
      <footer className="shrink-0 safe-pb z-10">
        <div
          className="h-[26px] px-4 flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums"
          style={{ color: theme.secondary }}
        >
          <span className="min-w-0 truncate">
            {chapters.length > 0
              ? `第 ${activeChapterIndex + 1}/${chapters.length} 章 · ${progressPct}%`
              : `${progressPct}%`}
          </span>
          <div className="shrink-0 flex items-center gap-2.5">
            <span>{clockText}</span>
            <span>{isScrollMode ? '滚动' : `${pageIndex + 1}/${totalPages}`}</span>
          </div>
        </div>
      </footer>

      {/* Reading menus & bottom sheet overlays */}
      <MobileReaderMenus
        visible={menuVisible}
        activeOverlay={activeOverlay}
        onSetOverlay={handleSetOverlay}
        onCloseAll={handleCloseAllMenus}
        onBackToShelf={onBackToShelf}
        onOpenToc={handleOpenToc}
        onOpenSources={onOpenSources}
        theme={theme}
        currentPageMetrics={currentPageMetrics}
      />

      {/* Slide-in Table of Contents drawer */}
      <MobileTocDrawer
        open={tocOpen}
        onClose={() => setTocOpen(false)}
        theme={theme}
      />
    </div>
  );
};
