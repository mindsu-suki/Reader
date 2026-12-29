import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { api } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';
import {
  computeContainerBottomClip,
  computeContainerPageDown,
  computeContainerPageUp,
} from '../../utils/linePagination';

export interface FloatingReaderHandle {
  pageDown: () => void;
  pageUp: () => void;
}

/**
 * Pure, distraction-free continuous-scroll floating text canvas.
 * - Line-exact pagination (`pageUp` / `pageDown`): measures real rendered DOM visual lines so
 *   turning a page ALWAYS lands cleanly on the line immediately after the last fully visible line.
 * - Clean bottom-line clipping: hides partially sliced bottom lines in short windows (disabled
 *   during smooth auto-scroll or when the window is shorter than 1 single line).
 * - Seamless cross-chapter streaming in both directions.
 */
export const FloatingReader: React.FC<{
  onOpenContextMenu: (pos: { x: number; y: number }) => void;
  actionsRef?: React.MutableRefObject<FloatingReaderHandle | null>;
}> = ({ onOpenContextMenu, actionsRef }) => {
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
    autoScroll,
    loadChapter,
    loadNextInStream,
    loadPrevInStream,
    clearPendingScrollRatio,
    refreshChapters,
    reportVisibleProgress,
    setActiveModal,
  } = useReaderStore();

  const scrollRef = useRef<HTMLDivElement>(null);
  const buttonsHeld = useRef<number>(0);
  const prependAnchorRef = useRef<{ prevHeight: number; prevTop: number } | null>(null);
  const pendingPageAfterLoadRef = useRef<'up' | 'down' | null>(null);
  const clipRafRef = useRef<number>(0);
  const [bottomClip, setBottomClip] = useState<number>(0);

  const activeBook = books.find((b) => b.id === activeBookId) ?? null;

  const firstLoadedIdx = loadedChapters[0]?.chapterIndex ?? 0;
  const lastLoadedIdx = loadedChapters[loadedChapters.length - 1]?.chapterIndex ?? 0;
  const hasMoreNext = chapters.length > 0 && lastLoadedIdx + 1 < chapters.length;
  const hasMorePrev = loadedChapters.length > 0 && firstLoadedIdx > 0;
  const lineBoxHeight = Math.max(12, settings.fontSize * settings.lineHeight);

  const updateBottomClipNow = useCallback(() => {
    const el = scrollRef.current;
    if (!el || autoScroll || loadedChapters.length === 0) {
      setBottomClip((prev) => (prev === 0 ? prev : 0));
      return;
    }
    const nextClip = computeContainerBottomClip(el, lineBoxHeight);
    setBottomClip((prev) => (prev === nextClip ? prev : nextClip));
  }, [autoScroll, loadedChapters.length, lineBoxHeight]);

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

  const triggerLoadPrev = useCallback(() => {
    const el = scrollRef.current;
    if (!el || loadingPrev || loadingChapter || !hasMorePrev) return;
    prependAnchorRef.current = {
      prevHeight: el.scrollHeight,
      prevTop: el.scrollTop,
    };
    void loadPrevInStream();
  }, [loadingPrev, loadingChapter, hasMorePrev, loadPrevInStream]);

  const pageDown = useCallback(() => {
    const el = scrollRef.current;
    if (!el || loadedChapters.length === 0) return;

    const result = computeContainerPageDown(el, lineBoxHeight, hasMoreNext);
    if (result.kind === 'scroll' && result.scrollTop !== undefined) {
      el.scrollTop = result.scrollTop;
      updateBottomClipNow();
      // Eagerly prefetch next chapter if getting close to bottom
      const remaining = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (remaining < 420 && hasMoreNext && !loadingNext && !streamNextError) {
        void loadNextInStream();
      }
    } else if (result.kind === 'need-next-chapter') {
      if (!loadingNext && !streamNextError) {
        pendingPageAfterLoadRef.current = 'down';
        void loadNextInStream();
      }
    }
  }, [
    loadedChapters.length,
    lineBoxHeight,
    hasMoreNext,
    loadingNext,
    streamNextError,
    loadNextInStream,
    updateBottomClipNow,
  ]);

  const pageUp = useCallback(() => {
    const el = scrollRef.current;
    if (!el || loadedChapters.length === 0) return;

    const result = computeContainerPageUp(el, lineBoxHeight, hasMorePrev);
    if (result.kind === 'scroll' && result.scrollTop !== undefined) {
      el.scrollTop = result.scrollTop;
      updateBottomClipNow();
    } else if (result.kind === 'need-prev-chapter') {
      if (!loadingPrev && !loadingChapter && hasMorePrev) {
        pendingPageAfterLoadRef.current = 'up';
        triggerLoadPrev();
      }
    }
  }, [
    loadedChapters.length,
    lineBoxHeight,
    hasMorePrev,
    loadingPrev,
    loadingChapter,
    triggerLoadPrev,
    updateBottomClipNow,
  ]);

  useEffect(() => {
    if (!actionsRef) return;
    actionsRef.current = { pageDown, pageUp };
    return () => {
      if (actionsRef.current) actionsRef.current = null;
    };
  }, [actionsRef, pageDown, pageUp]);

  // Apply scroll position when user explicitly opens a book or jumps to a chapter
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || loadedChapters.length === 0) return;
    pendingPageAfterLoadRef.current = null;
    if (pendingScrollRatio !== null) {
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      el.scrollTop = Math.round(maxScroll * pendingScrollRatio);
      clearPendingScrollRatio();
    } else {
      el.scrollTop = 0;
    }
    updateBottomClipNow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpNonce]);

  // Preserve exact viewport scroll position when a previous chapter is prepended above,
  // and complete any deferred cross-chapter page turn.
  useLayoutEffect(() => {
    const anchor = prependAnchorRef.current;
    const el = scrollRef.current;
    if (anchor && el) {
      const delta = el.scrollHeight - anchor.prevHeight;
      if (delta > 0) {
        el.scrollTop = anchor.prevTop + delta;
      }
      prependAnchorRef.current = null;
    }

    if (pendingPageAfterLoadRef.current === 'up' && !loadingPrev) {
      pendingPageAfterLoadRef.current = null;
      pageUp();
      return;
    }
    if (pendingPageAfterLoadRef.current === 'down' && !loadingNext) {
      pendingPageAfterLoadRef.current = null;
      pageDown();
      return;
    }
    updateBottomClipNow();
  }, [firstLoadedIdx, lastLoadedIdx, loadedChapters.length, loadingPrev, loadingNext, pageUp, pageDown, updateBottomClipNow]);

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
    autoScroll,
    loadedChapters.length,
    scheduleBottomClipUpdate,
  ]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      scheduleBottomClipUpdate();
    });
    ro.observe(el);
    return () => ro.disconnect();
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

  // Continuous smooth auto-scroll across chapters without stopping
  useEffect(() => {
    if (!autoScroll) return;
    setBottomClip(0);
    let raf = 0;
    let prev = performance.now();
    const tick = (now: number) => {
      const dt = (now - prev) / 1000;
      prev = now;
      const el = scrollRef.current;
      if (el) {
        el.scrollTop += Math.max(8, settings.autoScrollSpeed) * dt;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [autoScroll, settings.autoScrollSpeed]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el || loadedChapters.length === 0) return;

    if (!autoScroll) {
      scheduleBottomClipUpdate();
    }

    // 1. Trigger seamless next-chapter append well before reaching bottom
    const remaining = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (remaining < 420 && hasMoreNext && !loadingNext && !streamNextError) {
      void loadNextInStream();
    }

    // 2. Detect which chapter section currently owns the top reading line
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
  };

  // Detect deliberate upward wheel at the very top to seamlessly prepend previous chapter
  const handleWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.altKey) return;
    const el = scrollRef.current;
    if (!el) return;
    if (e.deltaY < 0 && el.scrollTop <= 20 && hasMorePrev && !loadingPrev) {
      triggerLoadPrev();
    } else if (
      e.deltaY > 0 &&
      el.scrollHeight - el.scrollTop - el.clientHeight < 420 &&
      hasMoreNext &&
      !loadingNext &&
      !streamNextError
    ) {
      void loadNextInStream();
    }
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    buttonsHeld.current = e.buttons;
    if (settings.enableMouseLrHide && (e.buttons & 3) === 3) {
      e.preventDefault();
      void api.windowHide();
      return;
    }
    // Alt + Left-click drag moves the frameless window even when the menu bar is hidden
    if (e.button === 0 && e.altKey) {
      e.preventDefault();
      void api.windowStartDrag();
    }
  };

  const handleClick = (e: React.MouseEvent) => {
    if (!settings.clickToPage || !scrollRef.current) return;
    if ((e.target as HTMLElement).closest('button')) return;
    const selection = window.getSelection();
    if (selection && selection.toString().length > 0) return;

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
    if (settings.enableMouseLrHide && (buttonsHeld.current & 3) === 3) {
      return;
    }
    onOpenContextMenu({ x: e.clientX, y: e.clientY });
  };

  const prefix =
    settings.prefixStyle === 'slash'
      ? '// '
      : settings.prefixStyle === 'star'
        ? '* '
        : settings.prefixStyle === 'hash'
          ? '# '
          : '';

  return (
    <div
      className="w-full h-full relative overflow-hidden"
      style={{ backgroundColor: 'var(--canvas-bg)' }}
    >
      <main
        ref={scrollRef}
        onScroll={handleScroll}
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onClick={handleClick}
        onContextMenu={handleContextMenu}
        className="w-full h-full overflow-y-auto stealth-scroll select-text relative"
        style={{
          backgroundColor: 'transparent',
          color: 'var(--canvas-text)',
          fontFamily: settings.fontFamily,
          fontSize: `${settings.fontSize}px`,
          lineHeight: settings.lineHeight,
          letterSpacing: `${settings.letterSpacing}px`,
          padding: `${settings.paddingY}px ${settings.paddingX}px`,
          boxSizing: 'border-box',
          clipPath: bottomClip > 0 ? `inset(0px 0px ${bottomClip}px 0px)` : undefined,
        }}
      >
        {loadingPrev && (
          <div
            className="flex items-center gap-1.5 text-[0.85em] mb-2 opacity-60 select-none"
            style={{ color: 'var(--canvas-title)' }}
          >
            <Loader2 className="w-3 h-3 animate-spin" />
            <span>正在衔接上一章...</span>
          </div>
        )}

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
              聚焦本窗口按 F11 可显示/隐藏常驻菜单栏 · W/S 上下翻页
            </div>
          </div>
        ) : chapterError && loadedChapters.length === 0 && !loadingChapter ? (
          <div className="space-y-2 text-xs">
            <div className="text-red-400">章节抓取失败：{chapterError}</div>
            <div className="flex gap-2">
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
                    className="font-medium select-text"
                    style={{
                      color: 'var(--canvas-title)',
                      marginBottom: `${Math.max(6, settings.paragraphGap)}px`,
                    }}
                  >
                    {prefix}
                    {ch.title}
                  </div>
                )}

                {ch.paragraphs.map((para, i) => (
                  <p
                    key={i}
                    data-line-block="true"
                    className="m-0 break-words"
                    style={{
                      marginBottom: `${settings.paragraphGap}px`,
                      textIndent: settings.textIndent && !prefix ? '2em' : undefined,
                    }}
                  >
                    {prefix && <span className="opacity-70 select-none">{prefix}</span>}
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
