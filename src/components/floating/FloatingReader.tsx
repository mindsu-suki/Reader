import React, { useEffect, useRef } from 'react';
import { Loader2, RefreshCw } from 'lucide-react';
import { api } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';

/**
 * Pure, distraction-free floating text surface designed to blend seamlessly
 * on top of IntelliJ IDEA / VS Code with zero visible chrome.
 */
export const FloatingReader: React.FC<{
  onOpenContextMenu: (pos: { x: number; y: number }) => void;
}> = ({ onOpenContextMenu }) => {
  const {
    settings,
    books,
    activeBookId,
    chapters,
    currentContent,
    loadingChapter,
    chapterError,
    autoScroll,
    loadChapter,
    saveProgress,
    setActiveModal,
  } = useReaderStore();

  const scrollRef = useRef<HTMLDivElement>(null);
  const buttonsHeld = useRef<number>(0);
  const activeBook = books.find((b) => b.id === activeBookId) ?? null;

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !currentContent) return;
    el.scrollTop = 0;
  }, [currentContent?.bookId, currentContent?.chapterIndex]);

  useEffect(() => {
    if (!autoScroll) return;
    let raf = 0;
    let prev = performance.now();
    const tick = (now: number) => {
      const dt = (now - prev) / 1000;
      prev = now;
      if (scrollRef.current) {
        scrollRef.current.scrollTop += Math.max(8, settings.autoScrollSpeed) * dt;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [autoScroll, settings.autoScrollSpeed]);

  const handleMouseDown = (e: React.MouseEvent) => {
    buttonsHeld.current = e.buttons;
    // Classic Reader boss gesture: press Left + Right mouse buttons simultaneously to instant-hide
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
      scrollRef.current.scrollBy({ top: -pageStep, behavior: 'smooth' });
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

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el || !currentContent) return;
    const max = Math.max(1, el.scrollHeight - el.clientHeight);
    saveProgress(currentContent.chapterIndex, el.scrollTop / max);
  };

  const prefix =
    settings.prefixStyle === 'slash'
      ? '// '
      : settings.prefixStyle === 'star'
        ? '* '
        : settings.prefixStyle === 'hash'
          ? '# '
          : '';

  const curIdx = currentContent?.chapterIndex ?? activeBook?.currentChapter ?? 0;
  const hasPrev = curIdx > 0;
  const hasNext = chapters.length > 0 && curIdx + 1 < chapters.length;

  return (
    <main
      ref={scrollRef}
      onScroll={handleScroll}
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
      {loadingChapter && (
        <div
          className="flex items-center gap-1.5 text-xs mb-2 opacity-70"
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
      ) : chapterError && !loadingChapter ? (
        <div className="space-y-2 text-xs">
          <div className="text-red-400">章节抓取失败：{chapterError}</div>
          <div className="flex gap-2">
            <button
              onClick={() => void loadChapter(curIdx, true)}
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
      ) : currentContent ? (
        <div>
          {settings.showChapterTitle && (
            <div
              className="font-medium mb-2 select-text"
              style={{ color: 'var(--canvas-title)' }}
            >
              {prefix}
              {currentContent.title}
            </div>
          )}

          {currentContent.paragraphs.map((para, i) => (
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

          {/* Ultra-discreet chapter switch at very bottom of chapter */}
          <div
            className="mt-5 pt-2 flex items-center justify-between text-[0.85em] opacity-45 hover:opacity-95 transition-opacity select-none"
            style={{ color: 'var(--canvas-title)' }}
          >
            <button
              onClick={() => void loadChapter(curIdx - 1)}
              disabled={!hasPrev}
              className="hover:underline disabled:opacity-25 cursor-pointer"
            >
              ← 上一章
            </button>
            <span className="text-[0.85em]">
              {curIdx + 1}/{chapters.length || activeBook.totalChapters}
            </span>
            <button
              onClick={() => void loadChapter(curIdx + 1)}
              disabled={!hasNext}
              className="hover:underline disabled:opacity-25 cursor-pointer"
            >
              下一章 →
            </button>
          </div>
        </div>
      ) : null}

      {/* Optional ultra-faint corner progress indicator */}
      {settings.showProgressHint && activeBook && chapters.length > 0 && (
        <div
          className="fixed bottom-1 right-2 text-[10px] font-mono pointer-events-none select-none opacity-45"
          style={{ color: 'var(--canvas-title)' }}
        >
          {curIdx + 1}/{chapters.length}
        </div>
      )}
    </main>
  );
};
