import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { api, isMobileRuntime } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';
import { computeAutoPageSchedule } from '../../utils/autoRead';
import { formatHotkeyLabel } from '../../utils/hotkeys';
import { resolveDesktopPadding } from '../../mobile/mobileFonts';
import {
  computeContainerBottomClip,
  computeContainerPageDown,
  computeContainerPageUp,
  computeContainerSnapToLine,
  measureVisiblePageMetrics,
} from '../../utils/linePagination';

export type PageTurnStatus = 'scrolled' | 'loading' | 'error' | 'at-end' | 'at-start' | 'noop';

export interface FloatingReaderHandle {
  pageDown: (fromAuto?: boolean) => PageTurnStatus;
  pageUp: () => PageTurnStatus;
}

const DRAG_THRESHOLD_PX = 3;
const WHEEL_DISCRETE_THRESHOLD = 50;
const WHEEL_TRACKPAD_ACCUM_THRESHOLD = 48;
const WHEEL_DISCRETE_COOLDOWN_MS = 45;
const WHEEL_TRACKPAD_COOLDOWN_MS = 160;
const WHEEL_ACCUM_IDLE_RESET_MS = 180;

/**
 * Pure, distraction-free paginated floating text canvas (100% direct line-exact page-turning, zero pixel scrollbar).
 * - All navigation (mouse wheel, W/S, ArrowUp/ArrowDown, PageUp/PageDown, click-to-page, and Space auto-paging)
 *   uses exact DOM line measurement so every page starts on the line immediately after the previous page's last full line.
 * - Clean bottom-line clipping always hides partially sliced bottom lines in short windows.
 * - Non-selectable text + direct drag-to-move anywhere inside the reading area.
 * - Seamless cross-chapter streaming in both directions.
 */
export const FloatingReader: React.FC<{
  onOpenContextMenu: (pos: { x: number; y: number }) => void;
  actionsRef?: React.MutableRefObject<FloatingReaderHandle | null>;
  onToggleMobileHud?: () => void;
}> = ({ onOpenContextMenu, actionsRef, onToggleMobileHud }) => {
  const {
    settings,
    books,
    activeBookId,
    chapters,
    loadedChapters,
    activeChapterIndex,
    pendingScrollRatio,
    jumpNonce,
    loadingChapter,
    loadingNext,
    loadingPrev,
    chapterError,
    streamNextError,
    activeModal,
    autoScroll,
    setAutoScroll,
    notify,
    loadChapter,
    loadNextInStream,
    loadPrevInStream,
    clearPendingScrollRatio,
    refreshChapters,
    reportVisibleProgress,
    flushPendingProgress,
    setActiveModal,
    importLocalFile,
  } = useReaderStore();

  const wrapperRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const buttonsHeld = useRef<number>(0);
  const dragOriginRef = useRef<{ x: number; y: number } | null>(null);
  const didDragRef = useRef<boolean>(false);
  const wheelAccumRef = useRef<number>(0);
  const wheelLastTimeRef = useRef<number>(0);
  const wheelCooldownUntilRef = useRef<number>(0);
  const prependAnchorRef = useRef<{
    prevHeight: number;
    prevTop: number;
    prevFirstIdx: number;
  } | null>(null);
  const pendingPageAfterLoadRef = useRef<'up' | 'down' | null>(null);
  const clipRafRef = useRef<number>(0);
  const pageDownRef = useRef<(fromAuto?: boolean) => PageTurnStatus>(() => 'noop');
  const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const touchHandledRef = useRef<boolean>(false);
  const autoResizeTimerRef = useRef<number | null>(null);
  const [bottomClip, setBottomClip] = useState<number>(0);
  const [autoPageResetNonce, setAutoPageResetNonce] = useState<number>(0);
  const [layoutNonce, setLayoutNonce] = useState<number>(0);
  const [autoCountdownSec, setAutoCountdownSec] = useState<number | null>(null);
  const [autoPageSummary, setAutoPageSummary] = useState<string>('');
  const [docHidden, setDocHidden] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.hidden : false,
  );
  const isMobile = isMobileRuntime();

  const prefix =
    settings.prefixStyle === 'slash'
      ? '// '
      : settings.prefixStyle === 'star'
        ? '* '
        : settings.prefixStyle === 'hash'
          ? '# '
          : '';

  const activeBook = books.find((b) => b.id === activeBookId) ?? null;

  const desktopPadding = resolveDesktopPadding(settings);
  const firstLoadedIdx = loadedChapters[0]?.chapterIndex ?? 0;
  const lastLoadedIdx = loadedChapters[loadedChapters.length - 1]?.chapterIndex ?? 0;
  const hasMoreNext = chapters.length > 0 && lastLoadedIdx + 1 < chapters.length;
  const hasMorePrev = loadedChapters.length > 0 && firstLoadedIdx > 0;
  const lineBoxHeight = Math.max(12, settings.fontSize * settings.lineHeight);

  const updateBottomClipNow = useCallback(() => {
    const el = scrollRef.current;
    if (!el || loadedChapters.length === 0) {
      setBottomClip((prev) => (prev === 0 ? prev : 0));
      return;
    }
    const nextClip = computeContainerBottomClip(el, lineBoxHeight);
    setBottomClip((prev) => (prev === nextClip ? prev : nextClip));
  }, [loadedChapters.length, lineBoxHeight]);

  const scheduleBottomClipUpdate = useCallback(() => {
    if (clipRafRef.current) cancelAnimationFrame(clipRafRef.current);
    clipRafRef.current = requestAnimationFrame(() => {
      clipRafRef.current = 0;
      updateBottomClipNow();
    });
  }, [updateBottomClipNow]);

  useEffect(() => {
    return () => {
      if (clipRafRef.current) cancelAnimationFrame(clipRafRef.current);
    };
  }, []);

  const syncVisibleProgress = useCallback(() => {
    const el = scrollRef.current;
    if (!el || loadedChapters.length === 0) return;

    const sections = el.querySelectorAll<HTMLElement>('section[data-chapter-index]');
    let visibleSec: HTMLElement | null = null;
    const probeY = el.scrollTop + Math.max(24, settings.paddingY + settings.fontSize);

    for (let i = 0; i < sections.length; i++) {
      const sec = sections[i];
      if (sec.offsetTop <= probeY) {
        visibleSec = sec;
      } else {
        break;
      }
    }
    if (!visibleSec && sections.length > 0) {
      visibleSec = sections[0];
    }

    if (visibleSec) {
      const chIdx = Number(visibleSec.dataset.chapterIndex);
      if (!Number.isNaN(chIdx)) {
        const secHeight = Math.max(1, visibleSec.offsetHeight);
        const offsetInSec = Math.max(0, el.scrollTop - visibleSec.offsetTop);
        const ratio = Math.max(0, Math.min(1, offsetInSec / secHeight));
        reportVisibleProgress(chIdx, ratio);
      }
    }
  }, [loadedChapters.length, settings.paddingY, settings.fontSize, reportVisibleProgress]);

  const triggerLoadPrev = useCallback(() => {
    const el = scrollRef.current;
    if (!el || loadingPrev || loadingChapter || !hasMorePrev) return;
    prependAnchorRef.current = {
      prevHeight: el.scrollHeight,
      prevTop: el.scrollTop,
      prevFirstIdx: firstLoadedIdx,
    };
    void loadPrevInStream();
  }, [loadingPrev, loadingChapter, hasMorePrev, firstLoadedIdx, loadPrevInStream]);

  const pageDown = useCallback(
    (fromAuto = false): PageTurnStatus => {
      const el = scrollRef.current;
      if (!el || loadedChapters.length === 0) return 'noop';

      if (!fromAuto) {
        pendingPageAfterLoadRef.current = null;
        if (autoScroll) {
          setAutoPageResetNonce((n) => n + 1);
        }
      }

      const result = computeContainerPageDown(el, lineBoxHeight, hasMoreNext);
      if (result.kind === 'scroll' && result.scrollTop !== undefined) {
        el.scrollTop = result.scrollTop;
        updateBottomClipNow();
        syncVisibleProgress();
        // Eagerly prefetch next chapter when approaching bottom
        const remaining = el.scrollHeight - el.scrollTop - el.clientHeight;
        if (remaining < 420 && hasMoreNext && !loadingNext && !streamNextError) {
          void loadNextInStream();
        }
        return 'scrolled';
      }
      if (result.kind === 'need-next-chapter') {
        if (streamNextError) {
          return 'error';
        }
        if (!loadingNext) {
          pendingPageAfterLoadRef.current = 'down';
          void loadNextInStream();
        }
        return 'loading';
      }
      return hasMoreNext ? (streamNextError ? 'error' : 'loading') : 'at-end';
    },
    [
      loadedChapters.length,
      autoScroll,
      lineBoxHeight,
      hasMoreNext,
      loadingNext,
      streamNextError,
      loadNextInStream,
      updateBottomClipNow,
      syncVisibleProgress,
    ],
  );

  const pageUp = useCallback((): PageTurnStatus => {
    const el = scrollRef.current;
    if (!el || loadedChapters.length === 0) return 'noop';

    if (autoScroll) {
      setAutoPageResetNonce((n) => n + 1);
    }

    const result = computeContainerPageUp(el, lineBoxHeight, hasMorePrev);
    if (result.kind === 'scroll' && result.scrollTop !== undefined) {
      el.scrollTop = result.scrollTop;
      updateBottomClipNow();
      syncVisibleProgress();
      return 'scrolled';
    }
    if (result.kind === 'need-prev-chapter') {
      if (!loadingPrev && !loadingChapter && hasMorePrev) {
        pendingPageAfterLoadRef.current = 'up';
        triggerLoadPrev();
      }
      return 'loading';
    }
    return 'at-start';
  }, [
    loadedChapters.length,
    autoScroll,
    lineBoxHeight,
    hasMorePrev,
    loadingPrev,
    loadingChapter,
    triggerLoadPrev,
    updateBottomClipNow,
    syncVisibleProgress,
  ]);

  useEffect(() => {
    pageDownRef.current = pageDown;
  }, [pageDown]);

  useEffect(() => {
    if (!actionsRef) return;
    actionsRef.current = { pageDown, pageUp };
    return () => {
      if (actionsRef.current) actionsRef.current = null;
    };
  }, [actionsRef, pageDown, pageUp]);

  // Non-passive native wheel listener on the full reader area: every wheel notch turns 1 exact page
  // (Ctrl+Wheel / Alt+Wheel are left for App.tsx opacity controls).
  useEffect(() => {
    const target = wrapperRef.current;
    if (!target) return;

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.deltaY === 0) return;
      if ((e.target as HTMLElement | null)?.closest('[data-reader-error-overlay]')) return;

      e.preventDefault();

      const now = performance.now();
      if (now < wheelCooldownUntilRef.current) return;

      const isDiscreteWheel =
        e.deltaMode !== 0 || Math.abs(e.deltaY) >= WHEEL_DISCRETE_THRESHOLD;

      if (isDiscreteWheel) {
        wheelAccumRef.current = 0;
        wheelCooldownUntilRef.current = now + WHEEL_DISCRETE_COOLDOWN_MS;
        if (e.deltaY > 0) {
          pageDown();
        } else {
          pageUp();
        }
        return;
      }

      // Smooth trackpad micro-deltas: accumulate until threshold, reset on idle or direction flip
      if (
        now - wheelLastTimeRef.current > WHEEL_ACCUM_IDLE_RESET_MS ||
        (wheelAccumRef.current !== 0 &&
          Math.sign(wheelAccumRef.current) !== Math.sign(e.deltaY))
      ) {
        wheelAccumRef.current = 0;
      }
      wheelLastTimeRef.current = now;
      wheelAccumRef.current += e.deltaY;

      if (Math.abs(wheelAccumRef.current) >= WHEEL_TRACKPAD_ACCUM_THRESHOLD) {
        const dir = wheelAccumRef.current > 0 ? 1 : -1;
        wheelAccumRef.current = 0;
        wheelCooldownUntilRef.current = now + WHEEL_TRACKPAD_COOLDOWN_MS;
        if (dir > 0) {
          pageDown();
        } else {
          pageUp();
        }
      }
    };

    target.addEventListener('wheel', onWheel, { passive: false });
    return () => target.removeEventListener('wheel', onWheel);
  }, [pageDown, pageUp]);

  // Clear pending drag / button hold flags on global mouseup / window blur
  useEffect(() => {
    const clearInteraction = () => {
      dragOriginRef.current = null;
      buttonsHeld.current = 0;
    };
    window.addEventListener('mouseup', clearInteraction);
    window.addEventListener('blur', clearInteraction);
    return () => {
      window.removeEventListener('mouseup', clearInteraction);
      window.removeEventListener('blur', clearInteraction);
    };
  }, []);

  // Apply scroll position when user opens a book or jumps to a chapter, snapping cleanly to a whole line
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || loadedChapters.length === 0) return;
    pendingPageAfterLoadRef.current = null;
    prependAnchorRef.current = null;
    if (pendingScrollRatio !== null) {
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      const targetSec = el.querySelector<HTMLElement>(
        `section[data-chapter-index="${activeChapterIndex}"]`,
      );
      // Match save formula: offsetInSec / secHeight
      const rawTop = targetSec
        ? Math.min(maxScroll, Math.round(targetSec.offsetTop + targetSec.offsetHeight * pendingScrollRatio))
        : Math.round(maxScroll * pendingScrollRatio);
      el.scrollTop = rawTop;
      if (rawTop > 1) {
        el.scrollTop = computeContainerSnapToLine(el, lineBoxHeight);
      }
      clearPendingScrollRatio();
    } else {
      el.scrollTop = 0;
    }
    updateBottomClipNow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpNonce]);

  // Preserve exact viewport scroll position when a previous chapter is actually prepended above,
  // and complete any deferred cross-chapter page turn without retrying infinitely on failure.
  useLayoutEffect(() => {
    const anchor = prependAnchorRef.current;
    const el = scrollRef.current;
    if (anchor && el) {
      if (firstLoadedIdx < anchor.prevFirstIdx) {
        const delta = el.scrollHeight - anchor.prevHeight;
        if (delta > 0) {
          el.scrollTop = anchor.prevTop + delta;
        }
        prependAnchorRef.current = null;
        if (pendingPageAfterLoadRef.current === 'up') {
          pendingPageAfterLoadRef.current = null;
          pageUp();
          return;
        }
      } else if (!loadingPrev && firstLoadedIdx === anchor.prevFirstIdx) {
        // Fetch failed or was cancelled — discard anchor and stop deferred pageUp
        prependAnchorRef.current = null;
        if (pendingPageAfterLoadRef.current === 'up') {
          pendingPageAfterLoadRef.current = null;
        }
      }
    }

    if (pendingPageAfterLoadRef.current === 'down' && !loadingNext) {
      pendingPageAfterLoadRef.current = null;
      if (!streamNextError) {
        pageDown(true);
        return;
      }
    }
    updateBottomClipNow();
  }, [
    firstLoadedIdx,
    lastLoadedIdx,
    loadedChapters.length,
    loadingPrev,
    loadingNext,
    streamNextError,
    pageUp,
    pageDown,
    updateBottomClipNow,
  ]);

  // Recompute clean bottom clip whenever layout / typography / viewport size changes
  useEffect(() => {
    scheduleBottomClipUpdate();
  }, [
    settings.fontSize,
    settings.lineHeight,
    settings.letterSpacing,
    settings.paragraphGap,
    settings.paddingX,
    settings.paddingY,
    settings.fontFamily,
    settings.prefixStyle,
    settings.showChapterTitle,
    settings.textIndent,
    loadedChapters.length,
    scheduleBottomClipUpdate,
  ]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        scheduleBottomClipUpdate();
        if (autoResizeTimerRef.current !== null) window.clearTimeout(autoResizeTimerRef.current);
        autoResizeTimerRef.current = window.setTimeout(() => {
          autoResizeTimerRef.current = null;
          setLayoutNonce((n) => n + 1);
        }, 120);
      });
      ro.observe(el);
    }
    let alive = true;
    const onFonts = () => {
      if (alive) scheduleBottomClipUpdate();
    };
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
    fonts?.addEventListener('loadingdone', onFonts);
    void fonts?.ready.then(onFonts);
    return () => {
      alive = false;
      if (autoResizeTimerRef.current !== null) {
        window.clearTimeout(autoResizeTimerRef.current);
        autoResizeTimerRef.current = null;
      }
      ro?.disconnect();
      fonts?.removeEventListener('loadingdone', onFonts);
    };
  }, [scheduleBottomClipUpdate]);

  // Automatically pre-fill next chapter whenever remaining scrollable space is short
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || loadingChapter || loadingNext || !hasMoreNext || streamNextError) return;
    const remaining = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (remaining < 420) {
      void loadNextInStream();
    }
  }, [
    loadedChapters.length,
    loadingChapter,
    loadingNext,
    hasMoreNext,
    streamNextError,
    settings.fontSize,
    settings.lineHeight,
    loadNextInStream,
  ]);

  // Track page visibility so dynamic auto-read pauses cleanly when app/window is hidden
  useEffect(() => {
    const onVis = () => setDocHidden(document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // Dynamic line-exact auto page-turn (fixed / by visible chars / by visible lines)
  // Uses recursive setTimeout + 250ms countdown ticker so every page measures freshly.
  useEffect(() => {
    if (!autoScroll) {
      setAutoCountdownSec(null);
      setAutoPageSummary('');
      return;
    }
    if (docHidden || activeModal !== null) {
      return;
    }

    let cancelled = false;
    let turnTimer: number | null = null;
    let rafId = 0;
    let deadline = 0;

    const clearTurn = () => {
      if (turnTimer !== null) {
        window.clearTimeout(turnTimer);
        turnTimer = null;
      }
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const scheduleNext = () => {
      if (cancelled) return;
      clearTurn();
      const el = scrollRef.current;
      const metrics =
        el && loadedChapters.length > 0
          ? measureVisiblePageMetrics(el, lineBoxHeight, prefix)
          : { visibleChars: 0, visibleLines: 0 };
      const sched = computeAutoPageSchedule(settings, metrics);
      const pillMeta =
        sched.mode === 'chars'
          ? sched.visibleChars > 0
            ? `${sched.visibleChars} 字`
            : '空白页'
          : sched.mode === 'lines'
            ? sched.visibleLines > 0
              ? `${sched.visibleLines} 行`
              : '空白页'
            : '固定';
      setAutoPageSummary(`${pillMeta} · 共 ${Number(sched.intervalSec.toFixed(1))}s`);
      setAutoCountdownSec(sched.intervalSec);
      deadline = performance.now() + sched.intervalMs;

      turnTimer = window.setTimeout(() => {
        if (cancelled || document.hidden || useReaderStore.getState().activeModal !== null) return;
        const status = pageDownRef.current(true);
        if (status === 'at-end') {
          setAutoScroll(false);
          notify('已读至最后一页，自动阅读已停止', 'info');
          return;
        }
        if (status === 'error') {
          setAutoScroll(false);
          notify('下一章加载失败，自动阅读已暂停', 'error');
          return;
        }
        if (status === 'loading') {
          // Soft retry while next chapter streams in
          deadline = performance.now() + 700;
          setAutoCountdownSec(0.7);
          turnTimer = window.setTimeout(() => {
            if (!cancelled) scheduleNext();
          }, 700);
          return;
        }
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          if (!cancelled) scheduleNext();
        });
      }, sched.intervalMs);
    };

    rafId = requestAnimationFrame(() => {
      rafId = 0;
      scheduleNext();
    });

    const ticker = window.setInterval(() => {
      if (cancelled || deadline <= 0) return;
      const rem = Math.max(0, (deadline - performance.now()) / 1000);
      setAutoCountdownSec(Number(rem.toFixed(1)));
    }, 250);

    return () => {
      cancelled = true;
      clearTurn();
      window.clearInterval(ticker);
    };
  }, [
    autoScroll,
    docHidden,
    activeModal,
    loadedChapters.length,
    lineBoxHeight,
    prefix,
    jumpNonce,
    autoPageResetNonce,
    layoutNonce,
    settings.autoPageMode,
    settings.autoPageInterval,
    settings.autoPageCharsPerMin,
    settings.autoPageSecPerLine,
    settings.autoPageMinInterval,
    settings.autoPageMaxInterval,
    settings.autoPageExtraPause,
    settings.fontSize,
    settings.lineHeight,
    settings.letterSpacing,
    settings.paragraphGap,
    settings.paddingX,
    settings.paddingY,
    settings.fontFamily,
    settings.prefixStyle,
    settings.showChapterTitle,
    settings.textIndent,
    setAutoScroll,
    notify,
  ]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el || loadedChapters.length === 0) return;

    scheduleBottomClipUpdate();

    const remaining = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (remaining < 420 && hasMoreNext && !loadingNext && !streamNextError) {
      void loadNextInStream();
    }
    syncVisibleProgress();
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    buttonsHeld.current = e.buttons;
    // Block Chromium's middle-click pixel autoscroll circle
    if (e.button === 1) {
      e.preventDefault();
      return;
    }
    if (settings.enableMouseLrHide && (e.buttons & 3) === 3) {
      dragOriginRef.current = null;
      buttonsHeld.current = 0;
      e.preventDefault();
      flushPendingProgress();
      setAutoScroll(false);
      void api.windowHide();
      return;
    }

    if (e.button === 0) {
      if ((e.target as HTMLElement).closest('button, a, input')) {
        dragOriginRef.current = null;
        return;
      }
      didDragRef.current = false;
      dragOriginRef.current = { x: e.clientX, y: e.clientY };
    }
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (isMobile) return;
    const origin = dragOriginRef.current;
    if (!origin) return;
    if ((e.buttons & 1) !== 1 || (e.buttons & 2) !== 0) {
      dragOriginRef.current = null;
      return;
    }
    const dx = e.clientX - origin.x;
    const dy = e.clientY - origin.y;
    if (Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX) {
      dragOriginRef.current = null;
      didDragRef.current = true;
      void api.windowStartDrag();
    }
  };

  const handleMouseUp = (e: React.MouseEvent) => {
    buttonsHeld.current = e.buttons;
    dragOriginRef.current = null;
  };

  const handleMouseLeave = (e: React.MouseEvent) => {
    if (isMobile) return;
    if (dragOriginRef.current && (e.buttons & 1) === 1 && (e.buttons & 2) === 0) {
      dragOriginRef.current = null;
      didDragRef.current = true;
      void api.windowStartDrag();
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (!isMobile || e.touches.length !== 1) {
      touchStartRef.current = null;
      return;
    }
    if ((e.target as HTMLElement).closest('button, a, input')) {
      touchStartRef.current = null;
      return;
    }
    const t = e.touches[0];
    touchStartRef.current = { x: t.clientX, y: t.clientY, time: performance.now() };
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (!isMobile) return;
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start || e.changedTouches.length !== 1) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    const elapsed = performance.now() - start.time;

    if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.3) {
      touchHandledRef.current = true;
      if (dx < 0) {
        pageDown();
      } else {
        pageUp();
      }
      return;
    }

    if (Math.abs(dx) < 12 && Math.abs(dy) < 12 && elapsed < 350 && scrollRef.current) {
      touchHandledRef.current = true;
      const rect = scrollRef.current.getBoundingClientRect();
      const relX = (t.clientX - rect.left) / rect.width;
      if (relX < 0.3) {
        pageUp();
      } else if (relX > 0.7) {
        pageDown();
      } else {
        onToggleMobileHud?.();
      }
    }
  };

  const handleClick = (e: React.MouseEvent) => {
    if (touchHandledRef.current) {
      touchHandledRef.current = false;
      return;
    }
    if (didDragRef.current) {
      didDragRef.current = false;
      return;
    }
    if (!settings.clickToPage || !scrollRef.current) return;
    if ((e.target as HTMLElement).closest('button')) return;

    const rect = scrollRef.current.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / rect.width;
    if (relX < 0.35) {
      pageUp();
    } else if (relX > 0.65) {
      pageDown();
    }
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    dragOriginRef.current = null;
    if (settings.enableMouseLrHide && (buttonsHeld.current & 3) === 3) {
      buttonsHeld.current = 0;
      return;
    }
    onOpenContextMenu({ x: e.clientX, y: e.clientY });
  };

  return (
    <div
      ref={wrapperRef}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseLeave}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
      onDragStart={(e) => e.preventDefault()}
      className="w-full h-full relative overflow-hidden select-none cursor-default"
      style={{ backgroundColor: 'var(--canvas-bg)', userSelect: 'none', WebkitUserSelect: 'none' }}
    >
      {loadingPrev && (
        <div
          className="absolute top-2 left-2 z-20 flex items-center gap-1.5 text-[11px] px-1.5 py-0.5 rounded pointer-events-none select-none"
          style={{ backgroundColor: 'var(--bg-elevated)', color: 'var(--canvas-title)' }}
        >
          <Loader2 className="w-3 h-3 animate-spin" />
          <span>正在衔接上一章...</span>
        </div>
      )}

      <main
        ref={scrollRef}
        onScroll={handleScroll}
        className="w-full h-full overflow-y-hidden overflow-x-hidden select-none relative cursor-default"
        style={{
          backgroundColor: 'transparent',
          color: 'var(--canvas-text)',
          fontFamily: settings.fontFamily,
          fontSize: `${settings.fontSize}px`,
          lineHeight: settings.lineHeight,
          letterSpacing: `${settings.letterSpacing}px`,
          padding: `${settings.paddingY}px ${desktopPadding.right}px ${settings.paddingY}px ${desktopPadding.left}px`,
          boxSizing: 'border-box',
          userSelect: 'none',
          WebkitUserSelect: 'none',
          clipPath: bottomClip > 0 ? `inset(0px 0px ${bottomClip}px 0px)` : undefined,
        }}
      >

        {loadingChapter && loadedChapters.length === 0 && (
          <div
            className="flex items-center gap-1.5 text-xs mb-2 opacity-70 select-none"
            style={{ color: 'var(--canvas-title)' }}
          >
            <Loader2 className="w-3 h-3 animate-spin" />
            <span>正在无广告拉取章节...</span>
          </div>
        )}

        {!activeBook ? (
          <div
            className="h-full flex flex-col items-center justify-center text-center gap-2 opacity-75 select-none"
            style={{ color: 'var(--canvas-title)' }}
          >
            <div>右键此处打开本地 TXT/EPUB 或搜索笔趣阁小说</div>
            <div className="text-[0.88em] opacity-75">
              拖动窗口内文字即可移动位置 · 滚轮 / {formatHotkeyLabel(settings.pageUpHotkey)} / {formatHotkeyLabel(settings.pageDownHotkey)} 按行翻页 · {formatHotkeyLabel(settings.autoScrollHotkey)} 自动翻页 · {formatHotkeyLabel(settings.toggleToolbarHotkey)} 菜单栏
            </div>
            <div className="flex items-center justify-center gap-2 flex-wrap opacity-100">
              <button
                onClick={() => void importLocalFile()}
                className="px-2.5 py-1 rounded border hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--fg-primary)' }}
              >
                导入本地书籍
              </button>
              <button
                onClick={() => setActiveModal('online')}
                className="px-2.5 py-1 rounded border hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--fg-primary)' }}
              >
                在线搜书
              </button>
            </div>
          </div>
        ) : chapterError && loadedChapters.length === 0 && !loadingChapter ? (
          <div
            data-reader-error-overlay
            className="h-full max-h-full overflow-y-auto px-4 text-xs"
          >
            <div className="min-h-full flex flex-col items-center justify-center gap-3 py-2 text-center">
              <div className="max-w-full max-h-[50vh] overflow-y-auto break-words text-red-400">
                章节抓取失败：{chapterError}
              </div>
              <div className="flex flex-wrap justify-center gap-2 shrink-0">
              <button
                onClick={() => void loadChapter(activeChapterIndex, true)}
                className="px-2.5 py-1 rounded border flex items-center gap-1 hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--fg-primary)' }}
              >
                <RefreshCw className="w-3 h-3" />
                <span>重试</span>
              </button>
              <button
                onClick={() => setActiveModal('sources')}
                className="px-2.5 py-1 rounded border hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--fg-primary)' }}
              >
                检查书源
              </button>
              </div>
            </div>
          </div>
        ) : (
          <div>
            {loadedChapters.map((ch, seqIdx) => (
              <section
                key={`${ch.bookId}-${ch.chapterIndex}`}
                data-chapter-index={ch.chapterIndex}
                style={{
                  marginTop: seqIdx > 0 ? `${Math.max(14, settings.paragraphGap * 2.2)}px` : 0,
                }}
              >
                {settings.showChapterTitle && (
                  <div
                    data-line-block="true"
                    className="font-medium select-none"
                    style={{
                      color: 'var(--canvas-title)',
                      marginBottom: `${Math.max(6, settings.paragraphGap)}px`,
                    }}
                  >
                    {prefix && <span data-line-prefix="true">{prefix}</span>}
                    {ch.title}
                  </div>
                )}

                {ch.paragraphs.map((para, i) => (
                  <p
                    key={i}
                    data-line-block="true"
                    className="m-0 break-words select-none"
                    style={{
                      marginBottom: `${settings.paragraphGap}px`,
                      textIndent: settings.textIndent && !prefix ? '2em' : undefined,
                    }}
                  >
                    {prefix && (
                      <span data-line-prefix="true" className="opacity-70 select-none">
                        {prefix}
                      </span>
                    )}
                    {para}
                  </p>
                ))}
              </section>
            ))}

            {/* Quiet auto-append footer states */}
            {loadingNext && (
              <div
                className="py-3 flex items-center gap-1.5 text-[0.85em] opacity-55 select-none"
                style={{ color: 'var(--canvas-title)' }}
              >
                <Loader2 className="w-3 h-3 animate-spin" />
                <span>正在自动衔接下一章...</span>
              </div>
            )}

            {streamNextError && (
              <div className="py-3 flex items-center gap-2 text-xs opacity-80 select-none">
                <span className="text-red-400">自动加载下一章失败：{streamNextError}</span>
                <button
                  onClick={() => void loadNextInStream()}
                  className="px-2 py-0.5 rounded border hover:bg-[var(--bg-hover)]"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--fg-primary)' }}
                >
                  重试
                </button>
              </div>
            )}

            {!hasMoreNext && loadedChapters.length > 0 && !loadingNext && (
              <div
                className="py-4 text-center text-[0.82em] opacity-40 hover:opacity-85 transition-opacity select-none"
                style={{ color: 'var(--canvas-title)' }}
              >
                <span>— 已读至最新章节 —</span>
                {activeBook.kind !== 'demo' &&
                  activeBook.kind !== 'txt' &&
                  activeBook.kind !== 'epub' && (
                    <button
                      onClick={() => void refreshChapters()}
                      className="ml-2 underline cursor-pointer"
                    >
                      刷新目录
                    </button>
                  )}
              </div>
            )}
          </div>
        )}
      </main>

      {autoScroll && settings.autoPageShowCountdown && autoCountdownSec !== null && (
        <div
          className="absolute bottom-2 left-2 text-[10px] font-mono px-1.5 py-0.5 rounded border pointer-events-none select-none"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border)',
            color: 'var(--canvas-title)',
          }}
        >
          {docHidden || activeModal !== null
            ? '自动已暂停'
            : `${autoCountdownSec.toFixed(1)}s${autoPageSummary ? ` · ${autoPageSummary}` : ''}`}
        </div>
      )}

      {settings.showProgressHint && activeBook && chapters.length > 0 && (
        <div
          className="absolute bottom-1 right-2 text-[10px] font-mono pointer-events-none select-none opacity-45"
          style={{ color: 'var(--canvas-title)' }}
        >
          {activeChapterIndex + 1}/{chapters.length}
        </div>
      )}
    </div>
  );
};
