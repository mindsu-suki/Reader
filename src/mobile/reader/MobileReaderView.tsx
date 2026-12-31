import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ChevronsRight,
  Globe,
  Headphones,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Square,
} from 'lucide-react';
import { useReaderStore } from '../../store/useReaderStore';
import { hexToRgba } from '../../themes/ideThemes';
import { ttsController } from '../../tts/ttsController';
import { isTtsActive, useTtsStore } from '../../tts/useTtsStore';
import { ChapterContent } from '../../types/reader';
import { computeAutoPageSchedule } from '../../utils/autoRead';
import { measureVisiblePageMetrics } from '../../utils/linePagination';
import { computeBookProgressPct, getMobileTheme } from '../mobileThemes';
import {
  ensureCustomFontLoaded,
  getCustomFontLoadVersion,
  resolveMobileFontCss,
  resolveMobileFontWeight,
  resolveMobilePadding,
  subscribeCustomFontReady,
} from '../mobileFonts';
import { PixelRefreshOverlay } from '../../components/common/PixelRefreshOverlay';
import { useBurnInProtection } from '../../hooks/useBurnInProtection';
import { setAndroidImmersiveMode } from '../../utils/androidBridge';
import { isTtsAutoScrolling, useTtsFollow } from '../../tts/useTtsFollow';
import { computeEffectiveDimOpacity } from '../../utils/burnInProtection';
import {
  computeColumnGeometry,
  computeTotalPages,
  measureCurrentColumnMetrics,
  pageIndexToRatio,
  ratioToPageIndex,
  resolveSwipeCommit,
  shouldPrefetchNextChapter,
  stripLeadingParagraphSpaces,
} from './horizontalPagination';
import { MobileReaderMenus, type ReaderOverlayKind } from './MobileReaderMenus';
import { MobileTocDrawer } from './MobileTocDrawer';
import { MobileAiSheet, type AiSheetTab } from './MobileAiSheet';
import {
  OPEN_AI_COMPANION_EVENT,
  OPEN_CHARACTER_BOOK_EVENT,
  OPEN_CHARACTER_VOICE_EDITOR_EVENT,
  type OpenAiCompanionDetail,
  type OpenCharacterBookDetail,
  type OpenCharacterVoiceEditorDetail,
} from './ai-companion/companionNav';

export interface MobileReaderViewProps {
  onBackToShelf: () => void;
  onOpenSources: () => void;
  onOpenAiSettings?: () => void;
  backHandlerRef?: React.MutableRefObject<(() => boolean) | null>;
}

interface PageTransition {
  direction: 'next' | 'prev';
  phase: 'init' | 'animating';
  commit: boolean;
  fromDragX: number;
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
  maxDist: number;
}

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
  onOpenAiSettings,
  backHandlerRef,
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
  const loadPrevInStream = useReaderStore((s) => s.loadPrevInStream);
  const clearPendingScrollRatio = useReaderStore((s) => s.clearPendingScrollRatio);
  const reportVisibleProgress = useReaderStore((s) => s.reportVisibleProgress);
  const openBook = useReaderStore((s) => s.openBook);

  const theme = useMemo(() => getMobileTheme(settings.mobileThemeId), [settings.mobileThemeId]);
  const ttsHighlightBg = useMemo(
    () => hexToRgba(theme.accent, theme.isDark ? 0.22 : 0.14),
    [theme.accent, theme.isDark],
  );
  const ttsStatus = useTtsStore((s) => s.status);
  const ttsSegmentIndex = useTtsStore((s) => s.segmentIndex);
  const ttsSegmentCount = useTtsStore((s) => s.segmentCount);
  const ttsActive = isTtsActive(ttsStatus);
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
  const hasPrevBeforeStream = loadedChapters.length > 0 && loadedChapters[0].chapterIndex > 0;
  const hasCurrentChapter = currentChapter !== null;

  // Menu & overlay state
  const [menuVisible, setMenuVisible] = useState(false);
  const [activeOverlay, setActiveOverlay] = useState<ReaderOverlayKind>(null);
  const [aiInitialTab, setAiInitialTab] = useState<AiSheetTab>('ask');
  const [aiInitialCharacterId, setAiInitialCharacterId] = useState<string | null>(null);
  const [aiNavNonce, setAiNavNonce] = useState(0);
  const [ttsFocusRole, setTtsFocusRole] = useState<OpenCharacterVoiceEditorDetail | null>(null);
  const [aiReturnToTts, setAiReturnToTts] = useState(false);
  const [tocOpen, setTocOpen] = useState(false);
  const [pixelRefreshOpen, setPixelRefreshOpen] = useState(false);
  const aiBackDismissRef = useRef<(() => boolean) | null>(null);
  const ttsBackDismissRef = useRef<(() => boolean) | null>(null);
  const voicesBackDismissRef = useRef<(() => boolean) | null>(null);
  const [aiReturnCharacterId, setAiReturnCharacterId] = useState<string | null>(null);
  const handleCrossPanelBackRef = useRef<() => boolean>(() => false);
  const bumpShiftRef = useRef<(() => void) | null>(null);

  // Viewport & pagination state
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const sentinelRef = useRef<HTMLSpanElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: typeof window !== 'undefined' ? Math.floor(window.innerWidth) : 390,
    height: typeof window !== 'undefined' ? Math.max(200, Math.floor(window.innerHeight - 60)) : 700,
  });
  const [viewportReady, setViewportReady] = useState(false);
  const [pageIndex, setPageIndex] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [measuredChapterIndex, setMeasuredChapterIndex] = useState(-1);
  const [scrollLocalRatio, setScrollLocalRatio] = useState(0);

  // Gesture & animation state
  const [isDragging, setIsDragging] = useState(false);
  const [dragX, setDragX] = useState(0);
  const [rawDragX, setRawDragX] = useState(0);
  const [pageTransition, setPageTransition] = useState<PageTransition | null>(null);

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
    maxDist: 0,
  });
  const transitionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transitionRafRef = useRef<number | null>(null);
  const transitionRaf2Ref = useRef<number | null>(null);
  const pageTransitionRef = useRef<PageTransition | null>(null);
  pageTransitionRef.current = pageTransition;
  const totalPagesRef = useRef<number>(totalPages);
  totalPagesRef.current = totalPages;
  const pageIndexRef = useRef<number>(pageIndex);
  pageIndexRef.current = pageIndex;
  const hasMoreAfterStreamRef = useRef(hasMoreAfterStream);
  hasMoreAfterStreamRef.current = hasMoreAfterStream;
  const lastProgressRatioRef = useRef<number>(0);
  const anchorRatioRef = useRef<number>(0);
  const pinToLastPageRef = useRef<boolean>(false);
  const isUserTurnRef = useRef<boolean>(false);
  const skipNextProgressReportRef = useRef(false);
  const lastRestoredKeyRef = useRef<string>('');
  const prevChapterIndexRef = useRef<number>(activeChapterIndex);
  const prevIsScrollModeRef = useRef<boolean>(isScrollMode);
  const scrollModeRestorePendingRef = useRef<boolean>(false);
  const prevScrollAnchorRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
  const scrollTapRef = useRef<{ pointerId: number; x: number; y: number; t: number } | null>(null);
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

  const autoMenuPaused =
    menuVisible || activeOverlay !== null || tocOpen || pixelRefreshOpen || docHidden;
  const autoPaused = autoMenuPaused || isDragging || pageTransition !== null;

  // Derived horizontal column geometry (independent left & right margins)
  const mobilePadding = useMemo(
    () => resolveMobilePadding(settings),
    [settings.mobilePaddingX, settings.mobilePaddingLeft, settings.mobilePaddingRight],
  );
  const { stride, columnWidth, columnGap, padLeft, padRight } = useMemo(
    () => computeColumnGeometry(viewportSize.width, mobilePadding.left, mobilePadding.right),
    [viewportSize.width, mobilePadding.left, mobilePadding.right],
  );
  const colHeight = Math.max(100, viewportSize.height - VERTICAL_COL_PAD * 2);

  // Mobile font family, weight & async custom font loading
  const [customFontVersion, setCustomFontVersion] = useState(() => getCustomFontLoadVersion());
  useEffect(() => {
    const unsub = subscribeCustomFontReady(() => {
      setCustomFontVersion(getCustomFontLoadVersion());
    });
    return unsub;
  }, []);
  useEffect(() => {
    void ensureCustomFontLoaded(settings.mobileFontFamily);
  }, [settings.mobileFontFamily]);
  const resolvedFontFamily = useMemo(
    () => resolveMobileFontCss(settings.mobileFontFamily),
    [settings.mobileFontFamily],
  );
  const resolvedFontWeight = useMemo(
    () => resolveMobileFontWeight(settings.mobileFontWeight),
    [settings.mobileFontWeight],
  );

  // OLED burn-in protection (pixel shift orbit, idle dim + wake lock release)
  const burnIn = useBurnInProtection({
    enabled: settings.mobileBurnInEnabled,
    pixelShiftEnabled: settings.mobileBurnInPixelShift,
    shiftIntervalSec: settings.mobileBurnInShiftIntervalSec,
    shiftAmplitudePx: settings.mobileBurnInShiftAmplitudePx,
    maxContentPadX: Math.max(0, Math.min(padLeft, padRight) - 2),
    maxContentPadY: Math.max(1, VERTICAL_COL_PAD - 2),
    idleDimEnabled: settings.mobileBurnInIdleDimEnabled,
    idleMinutes: settings.mobileBurnInIdleMinutes,
    paused: docHidden || menuVisible || activeOverlay !== null || tocOpen || pixelRefreshOpen,
    autoReadActive: autoScroll && !autoPaused,
    keepScreenOn: settings.mobileKeepScreenOn,
  });
  bumpShiftRef.current = burnIn.bumpShiftOnPageTurn;

  // Register Android Back button handler (pixel refresh -> idle veil -> AI confirm -> overlay -> TOC -> menus -> exit)
  useEffect(() => {
    if (!backHandlerRef) return;
    backHandlerRef.current = () => {
      if (pixelRefreshOpen) {
        setPixelRefreshOpen(false);
        return true;
      }
      if (burnIn.isIdleDimmed) {
        burnIn.recordActivity();
        return true;
      }
      if ((activeOverlay === 'ai' || activeOverlay === 'tts') && handleCrossPanelBackRef.current()) {
        return true;
      }
      if (activeOverlay === 'fonts' || activeOverlay === 'oled') {
        setActiveOverlay('settings');
        return true;
      }
      if (activeOverlay === 'voices') {
        if (voicesBackDismissRef.current?.()) return true;
        setActiveOverlay(null);
        return true;
      }
      if (activeOverlay !== null) {
        setActiveOverlay(null);
        return true;
      }
      if (tocOpen) {
        setTocOpen(false);
        return true;
      }
      if (menuVisible) {
        setMenuVisible(false);
        return true;
      }
      return false;
    };
    return () => {
      backHandlerRef.current = null;
    };
  }, [
    backHandlerRef,
    pixelRefreshOpen,
    burnIn.isIdleDimmed,
    burnIn.recordActivity,
    activeOverlay,
    tocOpen,
    menuVisible,
  ]);

  const setPageFromTurn = useCallback((updater: (prev: number) => number) => {
    pinToLastPageRef.current = false;
    isUserTurnRef.current = true;
    bumpShiftRef.current?.();
    setPageIndex(updater);
  }, []);

  // TTS: highlight the paragraph being read and keep it on screen
  const ttsLayoutKey = `${settings.mobileFontSize}:${settings.mobileLineHeight}:${settings.mobileParagraphGap}:${settings.mobilePaddingX}:${settings.showChapterTitle ? 1 : 0}:${settings.textIndent ? 1 : 0}:${settings.mobileSkipFirstIndent ? 1 : 0}:${settings.mobileFontFamily}:${settings.mobileFontWeight}:${customFontVersion}`;
  useTtsFollow({
    isScrollMode,
    pageTurnMode: mode,
    contentRef,
    stride,
    pageIndexRef,
    pageTransitionRef,
    setPageFromTurn,
    displayedChapterIndex: currentChapter?.chapterIndex,
    totalPages,
    layoutKey: ttsLayoutKey,
  });

  // Clear animation timers helper
  const clearTransitionTimers = useCallback(() => {
    if (transitionTimerRef.current !== null) {
      clearTimeout(transitionTimerRef.current);
      transitionTimerRef.current = null;
    }
    if (transitionRafRef.current !== null) {
      cancelAnimationFrame(transitionRafRef.current);
      transitionRafRef.current = null;
    }
    if (transitionRaf2Ref.current !== null) {
      cancelAnimationFrame(transitionRaf2Ref.current);
      transitionRaf2Ref.current = null;
    }
  }, []);

  useEffect(() => clearTransitionTimers, [clearTransitionTimers]);

  // Reset page transition & drag state when resizing, switching modes, or changing chapters
  useEffect(() => {
    clearTransitionTimers();
    pageTransitionRef.current = null;
    setPageTransition(null);
    setIsDragging(false);
    setDragX(0);
    setRawDragX(0);
    gestureRef.current.active = false;
    gestureRef.current.captured = false;
    gestureRef.current.lockedAxis = 'none';
    gestureRef.current.maxDist = 0;
  }, [viewportSize.width, viewportSize.height, mode, activeChapterIndex, clearTransitionTimers]);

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

  // Screen Wake Lock API (auto-releases when idle burn-in dim triggers, re-acquires on wake)
  useEffect(() => {
    if (!burnIn.shouldHoldWakeLock) return;
    let active = true;
    let inFlight = false;
    let wakeLock: WakeLockSentinel | null = null;

    const acquire = async () => {
      if (!active || inFlight || document.visibilityState !== 'visible') return;
      if (wakeLock && !wakeLock.released) return;
      const wl = (navigator as Navigator & { wakeLock?: WakeLock }).wakeLock;
      if (!wl) return;
      inFlight = true;
      try {
        const nextLock = await wl.request('screen');
        if (!active) {
          void nextLock.release().catch(() => {});
          return;
        }
        if (wakeLock && wakeLock !== nextLock) {
          void wakeLock.release().catch(() => {});
        }
        wakeLock = nextLock;
        nextLock.addEventListener('release', () => {
          if (wakeLock === nextLock) wakeLock = null;
        });
      } catch {
        // Ignore unsupported or rejected wake lock requests
      } finally {
        inFlight = false;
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
  }, [burnIn.shouldHoldWakeLock]);

  // Android native immersive fullscreen (hides system status/nav bars while reading)
  const shouldImmersive =
    settings.mobileBurnInEnabled &&
    settings.mobileBurnInImmersive &&
    !menuVisible &&
    activeOverlay === null &&
    !tocOpen &&
    !pixelRefreshOpen &&
    !docHidden;

  useEffect(() => {
    setAndroidImmersiveMode(shouldImmersive);
  }, [shouldImmersive]);

  useEffect(() => {
    return () => {
      setAndroidImmersiveMode(false);
    };
  }, []);

  // Track transitions into/out of vertical scroll mode
  useLayoutEffect(() => {
    if (isScrollMode && !prevIsScrollModeRef.current) {
      scrollModeRestorePendingRef.current = true;
    } else if (!isScrollMode) {
      scrollModeRestorePendingRef.current = false;
      prevScrollAnchorRef.current = null;
    }
    prevIsScrollModeRef.current = isScrollMode;
  }, [isScrollMode]);

  // Clear pending prev-chapter scroll anchor on book/jump changes
  useEffect(() => {
    prevScrollAnchorRef.current = null;
  }, [activeBookId, jumpNonce]);

  // Observe viewport size using ResizeObserver (horizontal modes)
  useLayoutEffect(() => {
    if (isScrollMode) {
      setViewportReady(false);
      return;
    }
    const el = viewportRef.current;
    if (!el) return;

    const measure = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.floor(rect.width);
      const h = Math.floor(rect.height);
      if (w > 0 && h > 0) {
        setViewportSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
        setViewportReady(true);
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

  const getSentinelOffsetLeft = useCallback((): number | undefined => {
    const sEl = sentinelRef.current;
    const cEl = contentRef.current;
    if (!sEl || !cEl) return undefined;
    const cRect = cEl.getBoundingClientRect();
    const sRect = sEl.getBoundingClientRect();
    if (cRect.width <= 0 && sRect.width <= 0 && sRect.height <= 0) {
      return sEl.offsetLeft;
    }
    return Math.max(0, sRect.left - cRect.left);
  }, []);

  // Measure total pages & handle restoration (chapter jump, prev-chapter last page, font/resize reflow)
  useLayoutEffect(() => {
    if (isScrollMode || !viewportReady) return;
    const cEl = contentRef.current;
    if (!cEl || !currentChapter || loadingChapter) return;
    if (viewportSize.width <= 0 || viewportSize.height <= 0) return;

    const sentinelLeft = getSentinelOffsetLeft();
    const computedTotal = computeTotalPages(cEl.scrollWidth, columnGap, stride, sentinelLeft);
    const totalChanged = computedTotal !== totalPagesRef.current;
    totalPagesRef.current = computedTotal;
    setTotalPages(computedTotal);
    setMeasuredChapterIndex(currentChapter.chapterIndex);

    const chapterChanged = prevChapterIndexRef.current !== currentChapter.chapterIndex;
    prevChapterIndexRef.current = currentChapter.chapterIndex;

    const restoreKey = `${jumpNonce}:${currentChapter.chapterIndex}`;
    const hasPendingRestore =
      pendingScrollRatio !== null && currentChapter.chapterIndex === activeChapterIndex;

    if (hasPendingRestore && lastRestoredKeyRef.current !== restoreKey) {
      lastRestoredKeyRef.current = restoreKey;
      const isPinnedLast = pendingScrollRatio >= 0.999;
      pinToLastPageRef.current = isPinnedLast;
      const targetIdx = isPinnedLast
        ? Math.max(0, computedTotal - 1)
        : ratioToPageIndex(pendingScrollRatio, computedTotal);
      anchorRatioRef.current = isPinnedLast ? 1 : clamp(pendingScrollRatio, 0, 1);
      lastProgressRatioRef.current = pageIndexToRatio(targetIdx, computedTotal);
      isUserTurnRef.current = false;
      skipNextProgressReportRef.current = true;
      setPageIndex(targetIdx);
      clearPendingScrollRatio();
      return;
    }

    if (chapterChanged) {
      pinToLastPageRef.current = false;
      anchorRatioRef.current = 0;
      lastProgressRatioRef.current = 0;
      isUserTurnRef.current = false;
      setPageIndex(0);
      return;
    }

    // Reflow (resize, font size, line height, paragraph gap, padding, indent, title visibility)
    // Preserve anchorRatioRef across consecutive reflows to prevent quantization drift
    const reflowIdx = pinToLastPageRef.current
      ? Math.max(0, computedTotal - 1)
      : ratioToPageIndex(anchorRatioRef.current, computedTotal);
    const nextIdx =
      pageIndexRef.current >= computedTotal ? Math.max(0, computedTotal - 1) : reflowIdx;
    if (nextIdx !== pageIndexRef.current) {
      skipNextProgressReportRef.current = true;
      setPageIndex(nextIdx);
    } else if (totalChanged) {
      skipNextProgressReportRef.current = true;
    }
  }, [
    isScrollMode,
    viewportReady,
    currentChapter,
    loadingChapter,
    viewportSize.width,
    viewportSize.height,
    columnGap,
    stride,
    padLeft,
    padRight,
    settings.mobileFontSize,
    settings.mobileLineHeight,
    settings.mobileParagraphGap,
    settings.mobilePaddingX,
    resolvedFontFamily,
    resolvedFontWeight,
    customFontVersion,
    settings.showChapterTitle,
    settings.textIndent,
    settings.mobileSkipFirstIndent,
    mode,
    jumpNonce,
    pendingScrollRatio,
    activeChapterIndex,
    clearPendingScrollRatio,
    getSentinelOffsetLeft,
  ]);

  // Re-measure totalPages once fonts finish settling in case webfont changed column count
  useEffect(() => {
    if (isScrollMode || !viewportReady || !currentChapter || loadingChapter) return;
    let cancelled = false;
    const recheck = () => {
      if (cancelled) return;
      const cEl = contentRef.current;
      if (!cEl) return;
      const nextTotal = computeTotalPages(
        cEl.scrollWidth,
        columnGap,
        stride,
        getSentinelOffsetLeft(),
      );
      if (nextTotal !== totalPagesRef.current) {
        totalPagesRef.current = nextTotal;
        const targetIdx = pinToLastPageRef.current
          ? Math.max(0, nextTotal - 1)
          : ratioToPageIndex(anchorRatioRef.current, nextTotal);
        skipNextProgressReportRef.current = true;
        setTotalPages(nextTotal);
        setPageIndex(targetIdx);
      }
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
    viewportReady,
    currentChapter,
    loadingChapter,
    columnGap,
    stride,
    padLeft,
    padRight,
    settings.mobileFontSize,
    settings.mobileLineHeight,
    settings.mobileParagraphGap,
    resolvedFontFamily,
    resolvedFontWeight,
    customFontVersion,
    settings.textIndent,
    settings.mobileSkipFirstIndent,
    settings.showChapterTitle,
    getSentinelOffsetLeft,
  ]);

  // Preserve scroll position when a previous chapter is prepended in scroll mode
  useLayoutEffect(() => {
    if (!isScrollMode) return;
    const anchor = prevScrollAnchorRef.current;
    if (!anchor) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    const delta = container.scrollHeight - anchor.scrollHeight;
    if (delta > 0) {
      const prevTop = container.scrollTop;
      container.scrollTop = anchor.scrollTop + delta;
      if (Math.abs(container.scrollTop - prevTop) >= 0.5) {
        skipNextProgressReportRef.current = true;
      }
      prevScrollAnchorRef.current = null;
    }
  }, [isScrollMode, loadedChapters]);

  // Restore scroll position in vertical 'scroll' mode on chapter jump or mode switch
  useLayoutEffect(() => {
    if (!isScrollMode) return;
    prevChapterIndexRef.current = activeChapterIndex;
    if (loadingChapter) return;
    const container = scrollContainerRef.current;
    if (!container || loadedChapters.length === 0) return;

    const restoreKey = `scroll:${jumpNonce}:${activeChapterIndex}`;
    let targetRatio: number | null = null;
    let fromPending = false;

    if (pendingScrollRatio !== null && lastRestoredKeyRef.current !== restoreKey) {
      lastRestoredKeyRef.current = restoreKey;
      targetRatio = clamp(pendingScrollRatio, 0, 1);
      fromPending = true;
      scrollModeRestorePendingRef.current = false;
    } else if (scrollModeRestorePendingRef.current && pendingScrollRatio === null) {
      targetRatio = clamp(anchorRatioRef.current, 0, 1);
      scrollModeRestorePendingRef.current = false;
    } else {
      return;
    }

    const article = container.querySelector<HTMLElement>(
      `[data-chapter-index="${activeChapterIndex}"]`,
    );
    if (!article) return;

    const maxLocal = Math.max(0, article.offsetHeight - container.clientHeight);
    const prevTop = container.scrollTop;
    const targetTop = Math.max(0, article.offsetTop + maxLocal * targetRatio);
    container.scrollTop = targetTop;
    setScrollLocalRatio(targetRatio);
    lastProgressRatioRef.current = targetRatio;
    if (fromPending) {
      anchorRatioRef.current = targetRatio;
      clearPendingScrollRatio();
    }
    if (Math.abs(container.scrollTop - prevTop) >= 0.5) {
      skipNextProgressReportRef.current = true;
    }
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
    if (isUserTurnRef.current) {
      isUserTurnRef.current = false;
      anchorRatioRef.current = ratio;
    }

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
    const alreadyHasNext = loadedChapters.some((c) => c.chapterIndex === activeChapterIndex + 1);
    if (
      !shouldPrefetchNextChapter({
        isScrollMode,
        loadingChapter,
        loadingNext,
        chapterError,
        streamNextError,
        hasNextChapter,
        alreadyHasNext,
        measuredChapterIndex,
        activeChapterIndex,
        renderedChapterIndex: currentChapter?.chapterIndex ?? null,
        totalPages,
        pageIndex,
      })
    ) {
      return;
    }
    void loadNextInStream();
  }, [
    isScrollMode,
    loadingChapter,
    loadingNext,
    chapterError,
    streamNextError,
    hasNextChapter,
    totalPages,
    measuredChapterIndex,
    pageIndex,
    loadedChapters,
    activeChapterIndex,
    currentChapter,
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
    padLeft,
    padRight,
    resolvedFontFamily,
    resolvedFontWeight,
    customFontVersion,
    settings.showChapterTitle,
    settings.textIndent,
    settings.mobileSkipFirstIndent,
    mode,
    measureMetricsNow,
  ]);

  // Unified dual-frame page transition helper for BOTH 'slide' (ViewPager) and 'cover' modes
  const runPageTransition = useCallback(
    (direction: 'next' | 'prev', commit: boolean, fromDragX: number | null) => {
      clearTransitionTimers();
      const startDrag = fromDragX ?? 0;

      if (fromDragX === null) {
        const initState: PageTransition = { direction, phase: 'init', commit, fromDragX: 0 };
        pageTransitionRef.current = initState;
        setPageTransition(initState);
        transitionRafRef.current = requestAnimationFrame(() => {
          transitionRaf2Ref.current = requestAnimationFrame(() => {
            const animState: PageTransition = {
              direction,
              phase: 'animating',
              commit,
              fromDragX: 0,
            };
            pageTransitionRef.current = animState;
            setPageTransition(animState);
          });
        });
      } else {
        const animState: PageTransition = {
          direction,
          phase: 'animating',
          commit,
          fromDragX: startDrag,
        };
        pageTransitionRef.current = animState;
        setPageTransition(animState);
      }

      transitionTimerRef.current = setTimeout(() => {
        transitionTimerRef.current = null;
        if (commit) {
          setPageFromTurn((prev) =>
            direction === 'next'
              ? Math.min(Math.max(0, totalPagesRef.current - 1), prev + 1)
              : Math.max(0, prev - 1),
          );
        }
        pageTransitionRef.current = null;
        setPageTransition(null);
        setDragX(0);
        setRawDragX(0);
      }, SLIDE_TRANSITION_MS + 24);
    },
    [clearTransitionTimers, setPageFromTurn],
  );

  // Page navigation actions (read pageTransition via ref to keep auto-read stable)
  const goNextPage = useCallback((): boolean => {
    if (loadingChapter || !currentChapter || pageTransitionRef.current) return false;
    if (pageIndex < totalPages - 1) {
      if (mode === 'cover' || mode === 'slide') {
        runPageTransition('next', true, null);
      } else {
        setPageFromTurn((prev) => Math.min(totalPages - 1, prev + 1));
      }
      return true;
    }
    if (hasNextChapter) {
      bumpShiftRef.current?.();
      void loadChapter(activeChapterIndex + 1, false, 0);
      return true;
    }
    notify('已经是最后一页', 'info');
    return false;
  }, [
    loadingChapter,
    currentChapter,
    pageIndex,
    totalPages,
    mode,
    runPageTransition,
    setPageFromTurn,
    hasNextChapter,
    loadChapter,
    activeChapterIndex,
    notify,
  ]);

  const goPrevPage = useCallback((): boolean => {
    if (loadingChapter || !currentChapter || pageTransitionRef.current) return false;
    if (pageIndex > 0) {
      if (mode === 'cover' || mode === 'slide') {
        runPageTransition('prev', true, null);
      } else {
        setPageFromTurn((prev) => Math.max(0, prev - 1));
      }
      return true;
    }
    if (hasPrevChapter) {
      bumpShiftRef.current?.();
      void loadChapter(activeChapterIndex - 1, false, 1);
      return true;
    }
    notify('已经是第一章', 'info');
    return false;
  }, [
    loadingChapter,
    currentChapter,
    pageIndex,
    mode,
    runPageTransition,
    setPageFromTurn,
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
      setAiReturnCharacterId(null);
      setAiReturnToTts(false);
      if (overlay === 'autoread') {
        setCurrentPageMetrics(measureMetricsNow());
      } else if (overlay === 'ai') {
        setAiInitialCharacterId(null);
        setAiInitialTab('ask');
      }
      setActiveOverlay(overlay);
    },
    [measureMetricsNow],
  );

  const handleOpenAiMemory = useCallback(() => {
    setAiReturnCharacterId(null);
    setAiReturnToTts(false);
    setAiInitialCharacterId(null);
    setAiInitialTab('memory');
    setActiveOverlay('ai');
  }, []);

  useEffect(() => {
    const onOpenBook = (ev: Event) => {
      const detail = (ev as CustomEvent<OpenCharacterBookDetail>).detail;
      const fromTts = activeOverlay === 'tts';
      setAiReturnCharacterId(null);
      setAiReturnToTts(fromTts);
      setAiInitialCharacterId(detail?.characterId ?? null);
      setAiInitialTab('characters');
      setMenuVisible(fromTts);
      setActiveOverlay('ai');
    };
    const onOpenVoiceEditor = (ev: Event) => {
      const detail = (ev as CustomEvent<OpenCharacterVoiceEditorDetail>).detail;
      setAiReturnCharacterId(
        activeOverlay === 'ai'
          ? detail?.characterId ?? aiInitialCharacterId
          : null,
      );
      setAiReturnToTts(false);
      setTtsFocusRole(detail ?? null);
      setMenuVisible(true);
      setActiveOverlay('tts');
    };
    const onOpenAiCompanion = (ev: Event) => {
      const detail = (ev as CustomEvent<OpenAiCompanionDetail>).detail;
      const nextTab: AiSheetTab = detail?.tab ?? 'ask';
      setAiReturnCharacterId(null);
      setAiReturnToTts(false);
      setAiInitialCharacterId(detail?.characterId ?? null);
      setAiInitialTab(nextTab);
      setAiNavNonce((n) => n + 1);
      setMenuVisible(nextTab !== 'voices');
      setActiveOverlay('ai');
    };
    window.addEventListener(OPEN_CHARACTER_BOOK_EVENT, onOpenBook);
    window.addEventListener(OPEN_CHARACTER_VOICE_EDITOR_EVENT, onOpenVoiceEditor);
    window.addEventListener(OPEN_AI_COMPANION_EVENT, onOpenAiCompanion);
    return () => {
      window.removeEventListener(OPEN_CHARACTER_BOOK_EVENT, onOpenBook);
      window.removeEventListener(OPEN_CHARACTER_VOICE_EDITOR_EVENT, onOpenVoiceEditor);
      window.removeEventListener(OPEN_AI_COMPANION_EVENT, onOpenAiCompanion);
    };
  }, [activeOverlay, aiInitialCharacterId]);

  const handleCrossPanelBack = useCallback((): boolean => {
    if (activeOverlay === 'ai') {
      if (aiReturnToTts) {
        setAiReturnToTts(false);
        setAiInitialCharacterId(null);
        setActiveOverlay('tts');
        setMenuVisible(true);
        return true;
      }
      if (aiBackDismissRef.current?.()) return true;
      return false;
    }
    if (activeOverlay === 'tts') {
      if (ttsBackDismissRef.current?.()) return true;
      if (aiReturnCharacterId) {
        setAiReturnCharacterId(null);
        setAiInitialCharacterId(aiReturnCharacterId);
        setAiInitialTab('characters');
        setActiveOverlay('ai');
        setMenuVisible(false);
        return true;
      }
      setActiveOverlay(null);
      setMenuVisible(true);
      return true;
    }
    return false;
  }, [activeOverlay, aiReturnCharacterId, aiReturnToTts]);
  handleCrossPanelBackRef.current = handleCrossPanelBack;

  const handleOpenAiSettingsFromSheet = useCallback(() => {
    setActiveOverlay(null);
    onOpenAiSettings?.();
  }, [onOpenAiSettings]);

  // Stop auto-read on chapter load error
  useEffect(() => {
    if (autoScroll && chapterError) {
      setAutoScroll(false);
      notify('章节加载失败，已停止自动阅读', 'error');
    }
  }, [autoScroll, chapterError, setAutoScroll, notify]);

  // Dynamic auto-read scheduler (fixed / chars / lines)
  // Keep scroll-mode scheduling decoupled from activeChapterIndex/currentChapter churn during smooth scroll
  const goNextPageRef = useRef(goNextPage);
  goNextPageRef.current = goNextPage;
  const autoScrollPageKey = isScrollMode ? 0 : pageIndex;
  const autoScrollTotalKey = isScrollMode ? 0 : totalPages;
  const autoScrollChapterKey = isScrollMode ? 0 : activeChapterIndex;
  const autoScrollHasNextKey = isScrollMode ? false : hasNextChapter;

  useEffect(() => {
    if (!autoScroll || autoPaused || loadingChapter || chapterError || !hasCurrentChapter) {
      if (!autoScroll) {
        setAutoCountdownSec(null);
        autoScrollNextAttemptRef.current = false;
      }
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

          if (hasMoreAfterStreamRef.current) {
            const st = useReaderStore.getState();
            if (st.loadingNext || autoScrollNextAttemptRef.current) {
              // Wait cleanly while prefetch/stream request is in flight instead of aborting
              measureTimer = setTimeout(scheduleStep, 300);
              return;
            }
            autoScrollNextAttemptRef.current = true;
            void loadNextInStream()
              .then((ok) => {
                if (cancelled) return;
                if (ok) {
                  measureTimer = setTimeout(scheduleStep, 160);
                  return;
                }
                const latest = useReaderStore.getState();
                if (latest.loadingNext) {
                  measureTimer = setTimeout(scheduleStep, 300);
                  return;
                }
                const lastLoaded =
                  latest.loadedChapters[latest.loadedChapters.length - 1]?.chapterIndex ?? -1;
                if (!latest.streamNextError && lastLoaded >= latest.chapters.length - 1) {
                  setAutoScroll(false);
                  notify('已自动阅读至本书末尾', 'info');
                  return;
                }
                if (!latest.streamNextError) {
                  measureTimer = setTimeout(scheduleStep, 260);
                  return;
                }
                setAutoScroll(false);
                notify('下一章加载失败，已停止自动阅读', 'error');
              })
              .finally(() => {
                autoScrollNextAttemptRef.current = false;
              });
            return;
          }

          setAutoScroll(false);
          notify('已自动阅读至本书末尾', 'info');
          return;
        }

        // Horizontal modes
        if (autoScrollPageKey < autoScrollTotalKey - 1) {
          goNextPageRef.current();
        } else if (autoScrollHasNextKey) {
          void loadChapter(autoScrollChapterKey + 1, false, 0);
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
    hasCurrentChapter,
    isScrollMode,
    mode,
    autoScrollPageKey,
    autoScrollTotalKey,
    autoScrollChapterKey,
    autoScrollHasNextKey,
    settings,
    measureMetricsNow,
    loadChapter,
    loadNextInStream,
    setAutoScroll,
    notify,
  ]);

  // Subtle keyboard arrow navigation when previewing on desktop (?mobile=1)
  useEffect(() => {
    if (isScrollMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (menuVisible || activeOverlay !== null || tocOpen || pixelRefreshOpen) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }
      if (burnIn.isIdleDimmed) {
        e.preventDefault();
        burnIn.recordActivity();
        return;
      }
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
        e.preventDefault();
        burnIn.recordActivity();
        goNextPage();
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        burnIn.recordActivity();
        goPrevPage();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isScrollMode,
    menuVisible,
    activeOverlay,
    tocOpen,
    pixelRefreshOpen,
    burnIn.isIdleDimmed,
    burnIn.recordActivity,
    goNextPage,
    goPrevPage,
  ]);

  // Unified pointer/touch handlers for horizontal modes
  const handleHorizontalPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    burnIn.recordActivity();
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (pageTransitionRef.current) return;
    if (gestureRef.current.active) return;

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
      maxDist: 0,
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
    const dist = Math.hypot(dx, dy);
    if (dist > g.maxDist) g.maxDist = dist;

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
    g.maxDist = 0;
  };

  const handleHorizontalPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g.active || g.pointerId !== e.pointerId) return;
    burnIn.recordActivity();

    const el = e.currentTarget;
    const now = performance.now();
    const elapsed = now - g.startTime;
    const rawDx = e.clientX - g.startX;
    const rawDy = e.clientY - g.startY;
    const totalDist = Math.hypot(rawDx, rawDy);
    const maxDist = Math.max(g.maxDist, totalDist);
    const effectiveVel = now - g.lastTime > 80 ? 0 : g.velocityX;
    const wasHorizontal = g.lockedAxis === 'x';
    const wasAxisNone = g.lockedAxis === 'none';

    resetGesture(el, e.pointerId);

    // Tap detection (reject taps after cancelled/drifted swipes)
    if (wasAxisNone && maxDist < TAP_MAX_DIST && elapsed < TAP_MAX_DURATION_MS) {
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

    if (mode === 'cover' || mode === 'slide') {
      const canNextInCh = rawDx < 0 && pageIndex < totalPages - 1;
      const canPrevInCh = rawDx > 0 && pageIndex > 0;

      if (action === 'next-page' && canNextInCh) {
        runPageTransition('next', true, rawDx);
        return;
      }
      if (action === 'prev-page' && canPrevInCh) {
        runPageTransition('prev', true, rawDx);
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
        runPageTransition('next', false, rawDx);
        return;
      }
      if (canPrevInCh) {
        runPageTransition('prev', false, rawDx);
        return;
      }
      setDragX(0);
      setRawDragX(0);
      return;
    }

    // 'none'
    setDragX(0);
    setRawDragX(0);
    if (action === 'next-page') {
      setPageFromTurn((prev) => Math.min(totalPages - 1, prev + 1));
    } else if (action === 'prev-page') {
      setPageFromTurn((prev) => Math.max(0, prev - 1));
    } else if (action === 'next-chapter') {
      void loadChapter(activeChapterIndex + 1, false, 0);
    } else if (action === 'prev-chapter') {
      void loadChapter(activeChapterIndex - 1, false, 1);
    }
  };

  const handleHorizontalPointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g.active || g.pointerId !== e.pointerId) return;
    resetGesture(e.currentTarget, e.pointerId);
    setIsDragging(false);
    setDragX(0);
    setRawDragX(0);
  };

  // Vertical 'scroll' mode handlers
  const handleVerticalScroll = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container || loadedChapters.length === 0) return;
    if (!isTtsAutoScrolling()) {
      burnIn.recordActivity();
    }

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
        anchorRatioRef.current = localRatio;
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
    burnIn.recordActivity,
  ]);

  useEffect(() => {
    return () => {
      if (scrollMetricsTimerRef.current) clearTimeout(scrollMetricsTimerRef.current);
    };
  }, []);

  const handleLoadPrevInStream = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container || loadingPrev || loadingChapter) return;
    prevScrollAnchorRef.current = {
      scrollHeight: container.scrollHeight,
      scrollTop: container.scrollTop,
    };
    void loadPrevInStream().then((ok) => {
      if (!ok) {
        prevScrollAnchorRef.current = null;
      }
    });
  }, [loadingPrev, loadingChapter, loadPrevInStream]);

  const handleScrollPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    burnIn.recordActivity();
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (scrollTapRef.current !== null) return;
    scrollTapRef.current = {
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      t: performance.now(),
    };
  };

  const handleScrollPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = scrollTapRef.current;
    if (!start || start.pointerId !== e.pointerId) return;
    scrollTapRef.current = null;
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

  const handleScrollPointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (scrollTapRef.current?.pointerId === e.pointerId) {
      scrollTapRef.current = null;
    }
  };

  // Brightness + OLED soft contrast veil opacity (no CSS filter on fixed ancestors)
  const brightnessDimOpacity = computeEffectiveDimOpacity({
    brightness: settings.mobileBrightness,
    softContrast: settings.mobileBurnInEnabled && settings.mobileBurnInOledSoftContrast,
    isDarkTheme: theme.isDark,
  });
  const idleOverlayOpacity = clamp(
    Number.isFinite(settings.mobileBurnInIdleDimOpacity)
      ? settings.mobileBurnInIdleDimOpacity
      : 0.72,
    0.3,
    0.92,
  );
  const hideChrome = settings.mobileBurnInEnabled && settings.mobileBurnInHideStatusBar;
  const dimChrome = settings.mobileBurnInEnabled && settings.mobileBurnInDimChrome;
  const chromeShiftTransform =
    burnIn.chromeShift.x || burnIn.chromeShift.y
      ? `translate3d(${burnIn.chromeShift.x}px, ${burnIn.chromeShift.y}px, 0)`
      : undefined;

  // Progress % for bottom bar (shared formula with Bookshelf)
  const currentRatioForProgress = isScrollMode
    ? scrollLocalRatio
    : pageIndexToRatio(pageIndex, totalPages);
  const { pct: progressPct } = computeBookProgressPct({
    totalChapters: chapters.length,
    currentChapter: activeChapterIndex,
    scrollRatio: currentRatioForProgress,
  });

  // Auto-read countdown pill label
  const countdownPillText = useMemo(() => {
    if (!autoScroll || !settings.autoPageShowCountdown) return null;
    if (autoMenuPaused) return '自动已暂停';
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
    autoMenuPaused,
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

  // Multi-column chapter renderer positioned via plain `left` (NO GPU transform/willChange on the
  // multi-column node itself — avoids Chromium / Android WebView multi-column compositing bugs).
  const renderMultiColumnChapter = (
    chapter: ChapterContent,
    targetPageIndex: number,
    options: { isPrimary: boolean },
  ) => {
    const paragraphs = chapter.paragraphs;
    return (
      <div
        ref={options.isPrimary ? contentRef : undefined}
        style={{
          position: 'absolute',
          top: VERTICAL_COL_PAD + burnIn.contentShift.y,
          left: padLeft - targetPageIndex * stride + burnIn.contentShift.x,
          width: `${columnWidth}px`,
          height: `${colHeight}px`,
          columnWidth: `${columnWidth}px`,
          columnGap: `${columnGap}px`,
          columnFill: 'auto',
          overflow: 'visible',
          fontFamily: resolvedFontFamily,
          fontWeight: resolvedFontWeight,
          fontSize: `${settings.mobileFontSize}px`,
          lineHeight: settings.mobileLineHeight,
          color: theme.text,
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
          paragraphs.map((rawText, idx) => {
            const text = stripLeadingParagraphSpaces(rawText);
            const shouldIndent =
              settings.textIndent && !(settings.mobileSkipFirstIndent && idx === 0);
            return (
              <p
                key={idx}
                data-line-block="true"
                data-tts-chapter={options.isPrimary ? chapter.chapterIndex : undefined}
                data-tts-para={options.isPrimary ? idx : undefined}
                style={{
                  marginTop: 0,
                  marginBottom:
                    idx === paragraphs.length - 1 ? 0 : `${settings.mobileParagraphGap}px`,
                  textIndent: shouldIndent ? '2em' : '0',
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
            );
          })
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

  // Unified dual-frame geometry for BOTH 'slide' (ViewPager) and 'cover' modes
  const frameState = useMemo(() => {
    if ((mode !== 'cover' && mode !== 'slide') || !currentChapter) return null;
    const vpW = Math.max(1, viewportSize.width);

    if (pageTransition) {
      const { direction, phase, commit } = pageTransition;
      const isNext = direction === 'next';
      const hasAdj = isNext ? pageIndex + 1 < totalPages : pageIndex > 0;
      const animate = phase === 'animating';

      if (mode === 'slide') {
        const primaryX =
          phase === 'init'
            ? 0
            : commit
              ? isNext
                ? -vpW
                : vpW
              : 0;
        const dupX = isNext ? vpW + primaryX : -vpW + primaryX;
        return {
          showDup: hasAdj,
          primaryPageIdx: pageIndex,
          dupPageIdx: isNext ? Math.min(totalPages - 1, pageIndex + 1) : Math.max(0, pageIndex - 1),
          primaryZ: 10,
          dupZ: 5,
          primaryX,
          dupX,
          animatePrimary: animate,
          animateDup: animate,
          primaryShadow: false,
          dupShadow: false,
          primaryHidden: false,
          dupHidden: false,
        };
      }

      // mode === 'cover'
      const primaryIsTop = isNext;
      const topTargetX = isNext
        ? phase === 'init'
          ? 0
          : commit
            ? -vpW
            : 0
        : phase === 'init'
          ? -vpW
          : commit
            ? 0
            : -vpW;
      return {
        showDup: hasAdj,
        primaryPageIdx: pageIndex,
        dupPageIdx: isNext ? Math.min(totalPages - 1, pageIndex + 1) : Math.max(0, pageIndex - 1),
        primaryZ: primaryIsTop ? 10 : 0,
        dupZ: primaryIsTop ? 0 : 10,
        primaryX: primaryIsTop ? topTargetX : 0,
        dupX: primaryIsTop ? 0 : topTargetX,
        animatePrimary: primaryIsTop && animate,
        animateDup: !primaryIsTop && animate,
        primaryShadow: primaryIsTop,
        dupShadow: !primaryIsTop,
        primaryHidden: !primaryIsTop,
        dupHidden: primaryIsTop,
      };
    }

    if (isDragging && Math.abs(dragX) > 0.5) {
      if (mode === 'slide') {
        const isNext = dragX < 0;
        const hasAdj = isNext ? pageIndex + 1 < totalPages : pageIndex > 0;
        return {
          showDup: hasAdj,
          primaryPageIdx: pageIndex,
          dupPageIdx: isNext ? pageIndex + 1 : pageIndex - 1,
          primaryZ: 10,
          dupZ: 5,
          primaryX: dragX,
          dupX: isNext ? vpW + dragX : -vpW + dragX,
          animatePrimary: false,
          animateDup: false,
          primaryShadow: false,
          dupShadow: false,
          primaryHidden: false,
          dupHidden: false,
        };
      }

      // mode === 'cover'
      if (dragX < 0 && pageIndex < totalPages - 1) {
        return {
          showDup: true,
          primaryPageIdx: pageIndex,
          dupPageIdx: pageIndex + 1,
          primaryZ: 10,
          dupZ: 0,
          primaryX: Math.max(-vpW, dragX),
          dupX: 0,
          animatePrimary: false,
          animateDup: false,
          primaryShadow: true,
          dupShadow: false,
          primaryHidden: false,
          dupHidden: true,
        };
      }
      if (dragX > 0 && pageIndex > 0) {
        return {
          showDup: true,
          primaryPageIdx: pageIndex,
          dupPageIdx: pageIndex - 1,
          primaryZ: 0,
          dupZ: 10,
          primaryX: 0,
          dupX: Math.min(0, -vpW + dragX),
          animatePrimary: false,
          animateDup: false,
          primaryShadow: false,
          dupShadow: true,
          primaryHidden: true,
          dupHidden: false,
        };
      }
    }

    return null;
  }, [mode, currentChapter, viewportSize.width, pageTransition, isDragging, dragX, pageIndex, totalPages]);

  const handleRetry = () => {
    if (chapters.length === 0 && activeBookId) {
      void openBook(activeBookId);
      return;
    }
    void useReaderStore.getState().retryFailedChapter();
  };

  const handleErrorOverlayClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement | null)?.closest('button')) return;
    if (menuVisible || activeOverlay !== null || tocOpen) {
      handleCloseAllMenus();
    } else {
      handleOpenMenus();
    }
  };

  const renderErrorOverlay = () => (
    <div
      onClick={handleErrorOverlayClick}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onPointerCancel={(e) => e.stopPropagation()}
      className="absolute inset-0 z-20 flex flex-col items-center justify-center px-6 text-center gap-4"
      style={{ backgroundColor: theme.bg }}
    >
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
      <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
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
        <button
          type="button"
          onClick={() => void loadChapter(activeChapterIndex - 1, false, 0)}
          disabled={!hasPrevChapter || loadingChapter}
          className="min-h-[40px] px-5 rounded-full text-[13px] font-medium flex items-center gap-1.5 active:scale-95 transition-transform disabled:opacity-40"
          style={{
            backgroundColor: theme.surface,
            color: theme.text,
            border: `1px solid ${theme.border}`,
          }}
        >
          上一章
        </button>
        <button
          type="button"
          onClick={() => void loadChapter(activeChapterIndex + 1, false, 0)}
          disabled={!hasNextChapter || loadingChapter}
          className="min-h-[40px] px-5 rounded-full text-[13px] font-medium flex items-center gap-1.5 active:scale-95 transition-transform disabled:opacity-40"
          style={{
            backgroundColor: theme.surface,
            color: theme.text,
            border: `1px solid ${theme.border}`,
          }}
        >
          下一章
        </button>
        <button
          type="button"
          onClick={onBackToShelf}
          className="min-h-[40px] px-5 rounded-full text-[13px] font-medium flex items-center gap-1.5 active:scale-95 transition-transform"
          style={{
            backgroundColor: theme.surface,
            color: theme.text,
            border: `1px solid ${theme.border}`,
          }}
        >
          返回书架
        </button>
      </div>
    </div>
  );

  const displayChapterTitle =
    currentChapter?.title ?? chapters[activeChapterIndex]?.title ?? activeBook?.title ?? '阅读';

  return (
    <div
      className="w-full h-full relative overflow-hidden select-none flex flex-col"
      style={
        {
          backgroundColor: theme.bg,
          color: theme.text,
          '--tts-highlight-bg': ttsHighlightBg,
        } as React.CSSProperties
      }
    >
      {/* Brightness overlay (above menus/sheets/TOC so entire UI dims consistently) */}
      <div
        className="pointer-events-none fixed inset-0 z-[70]"
        style={{
          backgroundColor: '#000000',
          opacity: brightnessDimOpacity,
        }}
      />

      {/* Idle burn-in protection veil (swallows first waking tap so no accidental page turn) */}
      <div
        role="button"
        aria-label="唤醒屏幕"
        aria-hidden={!burnIn.isIdleDimmed}
        onPointerDown={(e) => {
          if (!burnIn.isIdleDimmed) return;
          e.preventDefault();
          e.stopPropagation();
          burnIn.recordActivity();
        }}
        onClick={(e) => {
          if (!burnIn.isIdleDimmed) return;
          e.preventDefault();
          e.stopPropagation();
          burnIn.recordActivity();
        }}
        className={`fixed inset-0 z-[65] flex items-center justify-center transition-opacity duration-500 ${
          burnIn.isIdleDimmed ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'
        }`}
        style={{
          backgroundColor: `rgba(0, 0, 0, ${idleOverlayOpacity})`,
          touchAction: 'none',
        }}
      >
        {burnIn.isIdleDimmed && (
          <div
            className="pointer-events-none px-4 py-2 rounded-full border text-[12px] tracking-wide"
            style={{
              color: 'rgba(180, 184, 192, 0.48)',
              backgroundColor: 'rgba(0, 0, 0, 0.35)',
              borderColor: 'rgba(255, 255, 255, 0.1)',
              transform: `translate3d(${burnIn.idleHintShift.x}px, ${burnIn.idleHintShift.y}px, 0)`,
              transition: 'transform 1600ms ease-in-out',
            }}
          >
            OLED 防烧屏保护中 · 轻触恢复
          </div>
        )}
      </div>

      {/* Minimal top status bar (safe-pt wrapper stays mounted to protect notch cutout) */}
      <header className="shrink-0 safe-pt z-10">
        {hideChrome ? (
          countdownPillText && (
            <div className="h-6 px-4 flex items-center justify-end">
              <span
                className="shrink-0 rounded-full px-2 py-0.5 text-[10px] leading-none font-mono tabular-nums"
                style={{
                  backgroundColor: theme.surface,
                  border: `1px solid ${theme.border}`,
                  color: autoMenuPaused ? theme.secondary : theme.accent,
                  opacity: 0.55,
                  transform: chromeShiftTransform,
                  transition: 'transform 650ms ease-in-out, opacity 300ms ease',
                }}
              >
                {countdownPillText}
              </span>
            </div>
          )
        ) : (
          <div
            className="h-7 px-4 flex items-center justify-between gap-2 text-[11px]"
            style={{
              color: theme.secondary,
              opacity: dimChrome ? 0.48 : 1,
              transform: chromeShiftTransform,
              transition: 'transform 650ms ease-in-out, opacity 300ms ease',
            }}
          >
            <span className="min-w-0 truncate">{displayChapterTitle}</span>
            {countdownPillText && (
              <span
                className="shrink-0 rounded-full px-2 py-0.5 text-[10px] leading-none font-mono tabular-nums"
                style={{
                  backgroundColor: theme.surface,
                  border: `1px solid ${theme.border}`,
                  color: autoMenuPaused ? theme.secondary : theme.accent,
                }}
              >
                {countdownPillText}
              </span>
            )}
          </div>
        )}
      </header>

      {/* Main reading canvas */}
      {isScrollMode ? (
        <div className="flex-1 min-h-0 relative overflow-hidden">
          <div
            ref={scrollContainerRef}
            data-tts-viewport="true"
            onScroll={handleVerticalScroll}
            onPointerDown={handleScrollPointerDown}
            onPointerUp={handleScrollPointerUp}
            onPointerCancel={handleScrollPointerCancel}
            className="w-full h-full overflow-y-auto no-scrollbar relative"
            style={{
              paddingLeft: `${padLeft}px`,
              paddingRight: `${padRight}px`,
              fontFamily: resolvedFontFamily,
              fontWeight: resolvedFontWeight,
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
              <div
                style={{
                  transform:
                    burnIn.contentShift.x || burnIn.contentShift.y
                      ? `translate3d(${burnIn.contentShift.x}px, ${burnIn.contentShift.y}px, 0)`
                      : undefined,
                  transition: 'transform 650ms ease-in-out',
                }}
              >
                {loadingPrev ? (
                  <div
                    className="py-4 flex items-center justify-center gap-2 text-[12px]"
                    style={{ color: theme.secondary }}
                  >
                    <Loader2 size={14} className="animate-spin" style={{ color: theme.accent }} />
                    加载上一章中...
                  </div>
                ) : hasPrevBeforeStream ? (
                  <div className="pt-4 pb-2 flex justify-center">
                    <button
                      type="button"
                      onClick={handleLoadPrevInStream}
                      className="min-h-[40px] px-5 rounded-full text-[12px] active:opacity-80 transition-opacity"
                      style={{
                        backgroundColor: theme.surface,
                        border: `1px solid ${theme.border}`,
                        color: theme.text,
                      }}
                    >
                      加载上一章
                    </button>
                  </div>
                ) : null}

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
                      ch.paragraphs.map((rawText, idx) => {
                        const text = stripLeadingParagraphSpaces(rawText);
                        const shouldIndent =
                          settings.textIndent && !(settings.mobileSkipFirstIndent && idx === 0);
                        return (
                          <p
                            key={idx}
                            data-line-block="true"
                            data-tts-chapter={ch.chapterIndex}
                            data-tts-para={idx}
                            style={{
                              marginTop: 0,
                              marginBottom: `${settings.mobileParagraphGap}px`,
                              textIndent: shouldIndent ? '2em' : '0',
                              textAlign: 'justify',
                              wordBreak: 'break-word',
                              overflowWrap: 'anywhere',
                            }}
                          >
                            {text}
                          </p>
                        );
                      })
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
              </div>
            )}
          </div>
          {chapterError && !loadingChapter && renderErrorOverlay()}

          {/* Non-empty chapter switch floating loading badge (scroll mode) */}
          {loadedChapters.length > 0 && loadingChapter && (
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
        </div>
      ) : (
        <div
          ref={viewportRef}
          data-tts-viewport="true"
          onPointerDown={handleHorizontalPointerDown}
          onPointerMove={handleHorizontalPointerMove}
          onPointerUp={handleHorizontalPointerUp}
          onPointerCancel={handleHorizontalPointerCancel}
          onLostPointerCapture={handleHorizontalPointerCancel}
          className="flex-1 min-h-0 relative overflow-hidden"
          style={{ touchAction: 'none' }}
        >
          {currentChapter ? (
            mode === 'cover' || mode === 'slide' ? (
              <>
                {/* Secondary adjacent full-viewport page frame (only mounted during drag/turn animation) */}
                {frameState && frameState.showDup && (
                  <div
                    key="page-dup"
                    data-tts-dup="true"
                    className="absolute inset-0 overflow-hidden pointer-events-none"
                    style={{
                      zIndex: frameState.dupZ,
                      backgroundColor: theme.bg,
                      boxShadow: frameState.dupShadow ? COVER_SHADOW : 'none',
                      transform: `translate3d(${frameState.dupX}px, 0, 0)`,
                      transition: frameState.animateDup
                        ? `transform ${SLIDE_TRANSITION_MS}ms ${SLIDE_EASING}`
                        : 'none',
                    }}
                    aria-hidden={frameState.dupHidden}
                  >
                    {renderMultiColumnChapter(currentChapter, frameState.dupPageIdx, {
                      isPrimary: false,
                    })}
                  </div>
                )}

                {/* Permanently mounted full-viewport primary page frame (zero transform on multi-column child) */}
                <div
                  key="page-primary"
                  className="absolute inset-0 overflow-hidden pointer-events-none"
                  style={{
                    zIndex: frameState ? frameState.primaryZ : 10,
                    backgroundColor: theme.bg,
                    boxShadow: frameState?.primaryShadow ? COVER_SHADOW : 'none',
                    transform: `translate3d(${frameState ? frameState.primaryX : 0}px, 0, 0)`,
                    transition: frameState?.animatePrimary
                      ? `transform ${SLIDE_TRANSITION_MS}ms ${SLIDE_EASING}`
                      : 'none',
                  }}
                  aria-hidden={frameState ? frameState.primaryHidden : false}
                >
                  {renderMultiColumnChapter(
                    currentChapter,
                    frameState ? frameState.primaryPageIdx : pageIndex,
                    { isPrimary: true },
                  )}
                </div>
              </>
            ) : (
              <div
                key="page-primary"
                className="absolute inset-0 overflow-hidden pointer-events-none"
                style={{ backgroundColor: theme.bg }}
              >
                {renderMultiColumnChapter(currentChapter, pageIndex, { isPrimary: true })}
              </div>
            )
          ) : null}

          {/* Chapter load error overlay (keeps viewportRef & ResizeObserver mounted) */}
          {chapterError && !loadingChapter && renderErrorOverlay()}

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

      {/* Floating Mini TTS Control Bar while listening */}
      {ttsActive && !menuVisible && activeOverlay === null && !tocOpen && !pixelRefreshOpen && (
        <div
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          className="fixed right-3 bottom-[34px] z-30 safe-pb"
        >
          <div
            className="min-h-[44px] pl-2.5 pr-1.5 rounded-full border shadow-lg flex items-center gap-1"
            style={{
              backgroundColor: theme.surface,
              borderColor: theme.border,
              color: theme.text,
            }}
          >
            <button
              type="button"
              onClick={() => setActiveOverlay('tts')}
              aria-label="打开听书控制面板"
              className="h-10 px-1.5 rounded-full inline-flex items-center gap-1.5 text-[11px] font-medium active:opacity-70"
            >
              {ttsStatus === 'loading' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" style={{ color: theme.accent }} />
              ) : (
                <Headphones className="w-3.5 h-3.5 shrink-0" style={{ color: theme.accent }} />
              )}
              <span className="tabular-nums">
                {ttsStatus === 'paused'
                  ? '已暂停'
                  : ttsStatus === 'loading'
                    ? '准备中…'
                    : ttsSegmentCount > 0
                      ? `${ttsSegmentIndex + 1}/${ttsSegmentCount}`
                      : '听书'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => ttsController.toggle()}
              aria-label={ttsStatus === 'paused' ? '继续朗读' : '暂停朗读'}
              className="w-10 h-10 rounded-full flex items-center justify-center active:opacity-75"
              style={{ backgroundColor: theme.accent, color: '#FFFFFF' }}
            >
              {ttsStatus === 'paused' ? (
                <Play className="w-3.5 h-3.5 fill-current" />
              ) : (
                <Pause className="w-3.5 h-3.5 fill-current" />
              )}
            </button>

            <button
              type="button"
              disabled={ttsSegmentCount > 0 && ttsSegmentIndex + 1 >= ttsSegmentCount}
              onClick={() => ttsController.skipSegments(1)}
              aria-label="下一段"
              className="w-10 h-10 rounded-full flex items-center justify-center active:opacity-70 disabled:opacity-35"
              style={{ color: theme.text }}
            >
              <ChevronsRight className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => ttsController.stop()}
              aria-label="停止听书"
              className="w-10 h-10 rounded-full flex items-center justify-center active:opacity-70"
              style={{ color: theme.secondary }}
            >
              <Square className="w-3 h-3 fill-current" />
            </button>
          </div>
        </div>
      )}

      {/* Minimal bottom status bar (safe-pb wrapper stays mounted to protect home indicator) */}
      <footer className="shrink-0 safe-pb z-10">
        {!hideChrome && (
          <div
            className="h-[26px] px-4 flex items-center justify-between gap-2 text-[11px] font-mono tabular-nums"
            style={{
              color: theme.secondary,
              opacity: dimChrome ? 0.48 : 1,
              transform: chromeShiftTransform,
              transition: 'transform 650ms ease-in-out, opacity 300ms ease',
            }}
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
        )}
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
        onOpenAiMemory={handleOpenAiMemory}
        ttsFocusRole={ttsFocusRole}
        ttsInnerBackRef={ttsBackDismissRef}
        voicesInnerBackRef={voicesBackDismissRef}
        theme={theme}
        currentPageMetrics={currentPageMetrics}
        burnInShift={burnIn.contentShift}
        onStartPixelRefresh={() => {
          handleCloseAllMenus();
          setPixelRefreshOpen(true);
        }}
      />

      {/* Manual OLED pixel refresh sweep overlay */}
      <PixelRefreshOverlay
        open={pixelRefreshOpen}
        onClose={(done) => {
          setPixelRefreshOpen(false);
          if (done) notify('OLED 像素养护已完成', 'success');
        }}
      />

      {/* AI Companion Bottom Sheet */}
      <MobileAiSheet
        open={activeOverlay === 'ai'}
        initialTab={aiInitialTab}
        initialCharacterId={aiInitialCharacterId}
        navigationNonce={aiNavNonce}
        onClose={() => setActiveOverlay(null)}
        onJumpToChapter={(idx) => {
          void loadChapter(idx, false, 0);
          handleCloseAllMenus();
        }}
        onOpenAiSettings={handleOpenAiSettingsFromSheet}

        backDismissRef={aiBackDismissRef}
        theme={theme}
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
