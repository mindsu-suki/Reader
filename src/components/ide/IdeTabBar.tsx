import React from 'react';
import {
  BookmarkPlus,
  ChevronLeft,
  ChevronRight,
  FileCode2,
  RefreshCw,
  X,
} from 'lucide-react';
import { useReaderStore } from '../../store/useReaderStore';
import { getThemeById } from '../../themes/ideThemes';

export const IdeTabBar: React.FC = () => {
  const {
    settings,
    books,
    activeBookId,
    chapters,
    currentContent,
    panicMode,
    openBook,
    closeTab,
    loadChapter,
    createBookmark,
  } = useReaderStore();

  const theme = getThemeById(settings.themeId);
  const openBooks = settings.openBookIds
    .map((id) => books.find((b) => b.id === id))
    .filter((b): b is NonNullable<typeof b> => Boolean(b));

  const activeBook = books.find((b) => b.id === activeBookId);
  const activeIdx = activeBook?.currentChapter ?? 0;

  return (
    <div className="shrink-0 select-none">
      {/* Tabs strip */}
      <div
        className="h-9 flex items-center overflow-x-auto border-b"
        style={{
          backgroundColor: 'var(--bg-tab-bar)',
          borderColor: 'var(--border)',
        }}
      >
        {openBooks.map((book) => {
          const active = book.id === activeBookId;
          const label = settings.disguiseFilenames
            ? book.disguiseFilename || 'Main.ts'
            : book.title;
          return (
            <div
              key={book.id}
              onClick={() => void openBook(book.id)}
              title={`${book.title} (${book.sourceName || book.kind})`}
              className="group relative h-full px-3 flex items-center gap-2 text-xs cursor-pointer border-r shrink-0 max-w-[210px] transition-colors"
              style={{
                backgroundColor: active ? 'var(--bg-tab-active)' : 'var(--bg-tab-inactive)',
                borderColor: 'var(--border)',
                color: active ? 'var(--fg-primary)' : 'var(--fg-secondary)',
              }}
            >
              {/* Authentic IDE active tab accent line (top for VS Code, bottom for IntelliJ IDEA) */}
              {active && (
                <span
                  className={`absolute left-0 right-0 h-[2px] ${
                    theme.tabIndicatorPos === 'top' ? 'top-0' : 'bottom-0'
                  }`}
                  style={{ backgroundColor: 'var(--accent)' }}
                />
              )}
              <FileCode2
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: active ? 'var(--accent)' : 'var(--fg-muted)' }}
              />
              <span className="truncate font-mono text-[12px]">{label}</span>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  void closeTab(book.id);
                }}
                className="p-0.5 rounded opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-hover)]"
                title="关闭标签"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          );
        })}

        {/* Right quick chapter nav on tab bar */}
        {activeBook && (
          <div className="ml-auto px-2 flex items-center gap-0.5 shrink-0">
            <button
              onClick={() => void loadChapter(activeIdx - 1)}
              disabled={activeIdx <= 0}
              className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-30"
              title="上一章 (←)"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => void loadChapter(activeIdx + 1)}
              disabled={activeIdx + 1 >= chapters.length}
              className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-30"
              title="下一章 (→)"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => void loadChapter(activeIdx, true)}
              className="p-1 rounded hover:bg-[var(--bg-hover)]"
              title="强制重新拉取并净化当前章 (Ctrl+F5)"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => void createBookmark(activeBook.scrollRatio)}
              className="p-1 rounded hover:bg-[var(--bg-hover)]"
              title="添加书签 (Ctrl+M)"
            >
              <BookmarkPlus className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Authentic IDE Breadcrumb Bar */}
      {settings.showBreadcrumbs && activeBook && (
        <div
          className="h-6 px-3 flex items-center justify-between text-[11px] border-b font-mono"
          style={{
            backgroundColor: 'var(--bg-editor)',
            borderColor: 'var(--border)',
            color: 'var(--fg-muted)',
          }}
        >
          <div className="flex items-center gap-1 min-w-0 truncate">
            <span>src</span>
            <ChevronRight className="w-3 h-3 opacity-60 shrink-0" />
            <span>modules</span>
            <ChevronRight className="w-3 h-3 opacity-60 shrink-0" />
            <span style={{ color: 'var(--fg-secondary)' }}>
              {panicMode
                ? theme.family === 'idea'
                  ? 'PartitionLeaseCoordinator.java'
                  : 'SlidingWindowLimiter.ts'
                : settings.disguiseFilenames
                  ? activeBook.disguiseFilename
                  : activeBook.title}
            </span>
            {(panicMode || currentContent) && (
              <>
                <ChevronRight className="w-3 h-3 opacity-60 shrink-0" />
                <span className="truncate" style={{ color: 'var(--fg-function)' }}>
                  {panicMode
                    ? theme.family === 'idea'
                      ? 'tryAcquire(String, String)'
                      : 'acquirePermit(tenantId, weight)'
                    : settings.disguiseMode === 'code-wrap' || settings.disguiseMode === 'log-stream'
                      ? `renderSection_${String((currentContent?.chapterIndex ?? 0) + 1).padStart(3, '0')}()`
                      : currentContent?.title}
                </span>
              </>
            )}
          </div>
          {currentContent && currentContent.cleanedAdsCount > 0 && (
            <span
              className="text-[10px] px-1.5 rounded shrink-0 ml-2"
              style={{
                backgroundColor: 'var(--accent-soft)',
                color: 'var(--accent)',
              }}
              title="Rust 净化引擎已自动剥离该章节的网页广告与推广词"
            >
              cleaned {currentContent.cleanedAdsCount} ads
            </span>
          )}
        </div>
      )}
    </div>
  );
};
