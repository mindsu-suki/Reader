import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { api } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';

/**
 * Pure, distraction-free continuous-scroll floating text canvas.
 * Scrolling down automatically fetches & appends the next chapter seamlessly.
 * Scrolling up at the top automatically fetches & prepends the previous chapter without scroll jump.
 */
export const FloatingReader: React.FC<{
  onOpenContextMenu: (pos: { x: number; y: number }) => void;
}> = ({ onOpenContextMenu }) => {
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
  const activeBook = books.find((b) => b.id === activeBookId) ?? null;

  const firstLoadedIdx = loadedChapters[0]?.chapterIndex ?? 0;
  const lastLoadedIdx = loadedChapters[loadedChapters.length - 1]?.chapterIndex ?? 0;
  const hasMoreNext = chapters.length > 0 && lastLoadedIdx + 1 < chapters.length;
  const hasMorePrev = loadedChapters.length > 0 && firstLoadedIdx > 0;

  // Apply scroll position when user explicitly opens a book or jumps to a chapter
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || loadedChapters.length === 0) return;
    if (pendingScrollRatio !== null) {
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      el.scrollTop = Math.round(maxScroll * pendingScrollRatio);
      clearPendingScrollRatio();
    } else {
      el.scrollTop = 0;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpNonce]);

  // Preserve exact viewport scroll position when a previous chapter is prepended above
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
  }, [firstLoadedIdx, loadedChapters.length]);

  const triggerLoadPrev = useCallback(() => {
    const el = scrollRef.current;
    if (!el || loadingPrev || loadingChapter || !hasMorePrev) return;
    prependAnchorRef.current = {
      prevHeight: el.scrollHeight,
      prevTop: el.scrollTop,
    };
    void loadPrevInStream();
  }, [loadingPrev, loadingChapter, hasMorePrev, loadPrevInStream]);

  // Automatically pre-fill next chapter whenever remaining scrollable space is short (e.g. short chapter or tall window)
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
    }
  };

  const handleClick = (e: React.MouseEvent) => {
    if (!settings.clickToPage || !scrollRef.current) return;
    if ((e.target as HTMLElement).closest('button')) return;
    const rect = scrollRef.current.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / rect.width;
    const pageStep = Math.max(40, rect.height - settings.fontSize * settings.lineHeight);
    if (relX < 0.35) {
      if (scrollRef.current.scrollTop <= 16 && hasMorePrev) {
        triggerLoadPrev();
      } else {
        scrollRef.current.scrollBy({ top: -pageStep, behavior: 'smooth' });
      }
    } else if (relX > 0.65) {
      scrollRef.current.scrollBy({ top: pageStep, behavior: 'smooth' });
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
    <main
      ref={scrollRef}
      onScroll={handleScroll}
      onWheel={handleWheel}
      onMouseDown={handleMouseDown}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
      className="w-full h-full overflow-y-auto stealth-scroll select-text relative"
      style={{
        backgroundColor: 'var(--canvas-bg)',
        color: 'var(--canvas-text)',
        fontFamily: settings.fontFamily,
        fontSize: `${settings.fontSize}px`,
        lineHeight: settings.lineHeight,
        letterSpacing: `${settings.letterSpacing}px`,
        padding: `${settings.paddingY}px ${settings.paddingX}px`,
        boxSizing: 'border-box',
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
            鼠标移至窗口顶部可拖拽与切换 IDEA / VS Code 配色预设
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

          {/* Quiet auto-append footer states (zero manual "next chapter" buttons!) */}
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
              {activeBook.kind !== 'demo' && activeBook.kind !== 'txt' && activeBook.kind !== 'epub' && (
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

      {settings.showProgressHint && activeBook && chapters.length > 0 && (
        <div
          className="fixed bottom-1 right-2 text-[10px] font-mono pointer-events-none select-none opacity-45"
          style={{ color: 'var(--canvas-title)' }}
        >
          {activeChapterIndex + 1}/{chapters.length}
        </div>
      )}
    </main>
  );
};
