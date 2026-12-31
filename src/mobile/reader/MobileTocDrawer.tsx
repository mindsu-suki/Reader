import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  Bookmark as BookmarkIcon,
  Crosshair,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useReaderStore } from '../../store/useReaderStore';
import { MobileReadingTheme } from '../mobileThemes';

export interface MobileTocDrawerProps {
  open: boolean;
  onClose: () => void;
  theme: MobileReadingTheme;
}

type DrawerTab = 'toc' | 'bookmarks';

function formatBookmarkTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export const MobileTocDrawer: React.FC<MobileTocDrawerProps> = ({ open, onClose, theme }) => {
  const books = useReaderStore((s) => s.books);
  const activeBookId = useReaderStore((s) => s.activeBookId);
  const chapters = useReaderStore((s) => s.chapters);
  const activeChapterIndex = useReaderStore((s) => s.activeChapterIndex);
  const refreshingChapters = useReaderStore((s) => s.refreshingChapters);
  const loadingChapter = useReaderStore((s) => s.loadingChapter);
  const chapterError = useReaderStore((s) => s.chapterError);
  const memorizedChaptersByBook = useReaderStore((s) => s.memorizedChaptersByBook);
  const memorizingChaptersByBook = useReaderStore((s) => s.memorizingChaptersByBook);
  const loadChapter = useReaderStore((s) => s.loadChapter);
  const refreshChapters = useReaderStore((s) => s.refreshChapters);
  const deleteBookmark = useReaderStore((s) => s.deleteBookmark);

  const [tab, setTab] = useState<DrawerTab>('toc');
  const [filterQuery, setFilterQuery] = useState('');
  const [reversed, setReversed] = useState(false);
  const [pendingDeleteBookmarkId, setPendingDeleteBookmarkId] = useState<string | null>(null);

  const activeRowRef = useRef<HTMLButtonElement | null>(null);
  const pendingScrollRef = useRef(false);
  const prevOpenRef = useRef(false);
  const filterQueryRef = useRef(filterQuery);
  filterQueryRef.current = filterQuery;

  useEffect(() => {
    if (!open || !pendingDeleteBookmarkId) return;
    const timer = window.setTimeout(() => setPendingDeleteBookmarkId(null), 3000);
    return () => window.clearTimeout(timer);
  }, [open, pendingDeleteBookmarkId]);

  useEffect(() => {
    if (!open) setPendingDeleteBookmarkId(null);
  }, [open]);

  const activeBook = useMemo(
    () => books.find((b) => b.id === activeBookId) ?? null,
    [books, activeBookId],
  );
  const bookmarks = activeBook?.bookmarks ?? [];

  const memorizedSet = useMemo(
    () => new Set(activeBookId ? memorizedChaptersByBook[activeBookId] ?? [] : []),
    [memorizedChaptersByBook, activeBookId],
  );
  const memorizingSet = useMemo(
    () => new Set(activeBookId ? memorizingChaptersByBook[activeBookId] ?? [] : []),
    [memorizingChaptersByBook, activeBookId],
  );

  const filteredChapters = useMemo(() => {
    const kw = filterQuery.trim().toLowerCase();
    const list = kw
      ? chapters.filter((ch) => ch.title.toLowerCase().includes(kw))
      : chapters;
    return reversed ? [...list].reverse() : list;
  }, [chapters, filterQuery, reversed]);

  // Reset transient filter state when drawer opens (false -> true) and scroll to active chapter
  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (justOpened && filterQueryRef.current) {
      pendingScrollRef.current = true;
      setFilterQuery('');
      return;
    }
    if (!open || tab !== 'toc') return;
    const raf = window.requestAnimationFrame(() => {
      activeRowRef.current?.scrollIntoView({ block: 'center' });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, tab]);

  // Handle locating active chapter when user taps Crosshair (including clearing filter if needed)
  useEffect(() => {
    if (!pendingScrollRef.current || tab !== 'toc') return;
    const raf = window.requestAnimationFrame(() => {
      activeRowRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      pendingScrollRef.current = false;
    });
    return () => window.cancelAnimationFrame(raf);
  }, [filteredChapters, tab]);

  const handleLocateCurrent = () => {
    if (filterQuery.trim()) {
      pendingScrollRef.current = true;
      setFilterQuery('');
      return;
    }
    activeRowRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };

  if (!open) return null;

  const subtleBg = theme.isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)';
  const activeRowBg = theme.isDark ? 'rgba(255, 106, 61, 0.14)' : 'rgba(250, 84, 28, 0.08)';

  return (
    <div className="fixed inset-0 z-50 flex" onClick={onClose}>
      <div className="absolute inset-0 bg-black/45 transition-opacity" />

      <aside
        role="dialog"
        aria-modal="true"
        aria-label="目录与书签"
        onClick={(e) => e.stopPropagation()}
        className="relative w-[82vw] max-w-[340px] h-full flex flex-col shadow-2xl border-r safe-pt safe-pb overflow-hidden"
        style={{
          backgroundColor: theme.surface,
          color: theme.text,
          borderColor: theme.border,
          paddingLeft: 'env(safe-area-inset-left, 0px)',
          animation: 'slideInLeft 220ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      >
        {/* Header */}
        <div className="px-4 pt-3 pb-2 shrink-0 flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="text-[16px] font-semibold truncate">
              {activeBook?.title ?? '未打开书籍'}
            </h2>
            <p
              className="text-xs mt-0.5 tabular-nums flex items-center gap-x-1 gap-y-0.5 flex-wrap leading-snug"
              style={{ color: theme.secondary }}
            >
              <span>共 {chapters.length} 章</span>
              {(memorizedSet.size > 0 || memorizingSet.size > 0) && (
                <>
                  <span>·</span>
                  <span
                    className="inline-flex items-center gap-0.5"
                    style={{ color: theme.isDark ? '#34D399' : '#047857' }}
                  >
                    <Sparkles className="w-3 h-3 shrink-0" />
                    已记忆 {memorizedSet.size} 章
                  </span>
                  {memorizingSet.size > 0 && (
                    <span style={{ color: theme.isDark ? '#FBBF24' : '#B45309' }}>
                      （记忆中 {memorizingSet.size}）
                    </span>
                  )}
                </>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭目录"
            className="w-10 h-10 -mr-2 -mt-1 shrink-0 rounded-full flex items-center justify-center opacity-75 active:opacity-100"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Segmented Tabs */}
        <div className="px-4 pb-2.5 shrink-0 border-b" style={{ borderColor: theme.border }}>
          <div
            className="grid grid-cols-2 p-1 rounded-xl gap-1"
            style={{ backgroundColor: subtleBg }}
          >
            <button
              type="button"
              onClick={() => setTab('toc')}
              className="min-h-[40px] rounded-lg text-xs font-semibold transition-all"
              style={{
                backgroundColor: tab === 'toc' ? theme.surface : 'transparent',
                color: tab === 'toc' ? theme.accent : theme.secondary,
                boxShadow: tab === 'toc' ? '0 1px 4px rgba(0,0,0,0.12)' : undefined,
              }}
            >
              目录
            </button>
            <button
              type="button"
              onClick={() => setTab('bookmarks')}
              className="min-h-[40px] rounded-lg text-xs font-semibold transition-all"
              style={{
                backgroundColor: tab === 'bookmarks' ? theme.surface : 'transparent',
                color: tab === 'bookmarks' ? theme.accent : theme.secondary,
                boxShadow: tab === 'bookmarks' ? '0 1px 4px rgba(0,0,0,0.12)' : undefined,
              }}
            >
              书签 ({bookmarks.length})
            </button>
          </div>
        </div>

        {tab === 'toc' ? (
          <>
            {/* Filter Input & Action Icons */}
            <div
              className="px-3 py-2 shrink-0 border-b space-y-2"
              style={{ borderColor: theme.border }}
            >
              <div className="relative">
                <Search
                  className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  style={{ color: theme.secondary }}
                />
                <input
                  type="text"
                  value={filterQuery}
                  onChange={(e) => setFilterQuery(e.target.value)}
                  placeholder="筛选章节标题..."
                  className="w-full h-10 pl-9 pr-9 rounded-xl text-xs outline-none border"
                  style={{
                    backgroundColor: subtleBg,
                    borderColor: theme.border,
                    color: theme.text,
                  }}
                />
                {filterQuery && (
                  <button
                    type="button"
                    onClick={() => setFilterQuery('')}
                    aria-label="清空筛选"
                    className="absolute right-0 top-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center rounded-full opacity-65 active:opacity-100"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  onClick={() => setReversed((v) => !v)}
                  className="min-h-[40px] px-2 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1 active:opacity-75 transition-opacity"
                  style={{
                    backgroundColor: subtleBg,
                    color: reversed ? theme.accent : theme.text,
                  }}
                >
                  <ArrowUpDown className="w-3.5 h-3.5 shrink-0" />
                  <span>{reversed ? '倒序' : '正序'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleLocateCurrent}
                  disabled={chapters.length === 0}
                  className="min-h-[40px] px-2 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1 active:opacity-75 disabled:opacity-40 transition-opacity"
                  style={{ backgroundColor: subtleBg }}
                >
                  <Crosshair className="w-3.5 h-3.5 shrink-0" />
                  <span>定位当前</span>
                </button>
                <button
                  type="button"
                  onClick={() => void refreshChapters()}
                  disabled={!activeBookId || refreshingChapters}
                  className="min-h-[40px] px-2 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1 active:opacity-75 disabled:opacity-40 transition-opacity"
                  style={{ backgroundColor: subtleBg }}
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 shrink-0 ${refreshingChapters ? 'animate-spin' : ''}`}
                  />
                  <span>{refreshingChapters ? '刷新中…' : '刷新目录'}</span>
                </button>
              </div>
            </div>

            {/* Chapter List */}
            <div className="flex-1 overflow-y-auto overscroll-contain no-scrollbar">
              {filteredChapters.length === 0 ? (
                <div className="py-16 px-4 flex flex-col items-center justify-center text-center">
                  <div className="text-xs" style={{ color: theme.secondary }}>
                    {chapters.length === 0
                      ? refreshingChapters || loadingChapter
                        ? '正在加载目录…'
                        : chapterError
                          ? '目录加载失败，请检查网络或书源'
                          : '暂无章节目录'
                      : '没有匹配的章节'}
                  </div>
                  <button
                    type="button"
                    disabled={chapters.length === 0 && refreshingChapters}
                    onClick={() => {
                      if (chapters.length === 0) void refreshChapters();
                      else setFilterQuery('');
                    }}
                    className="mt-3 min-h-[36px] px-4 rounded-lg border text-xs active:opacity-70 disabled:opacity-40"
                    style={{
                      borderColor: theme.border,
                      color: theme.accent,
                      backgroundColor: subtleBg,
                    }}
                  >
                    {chapters.length === 0 ? '刷新目录' : '清空筛选'}
                  </button>
                </div>
              ) : (
                filteredChapters.map((ch) => {
                  const isActive = ch.index === activeChapterIndex;
                  const isMemorizing = memorizingSet.has(ch.index);
                  const isMemorized = memorizedSet.has(ch.index);
                  return (
                    <button
                      key={ch.index}
                      ref={isActive ? activeRowRef : undefined}
                      type="button"
                      onClick={() => {
                        void loadChapter(ch.index, false, 0);
                        onClose();
                      }}
                      className="w-full min-h-[48px] px-4 py-2.5 flex items-center justify-between gap-2 text-left border-b active:opacity-70 transition-opacity"
                      style={{
                        borderColor: theme.border,
                        backgroundColor: isActive ? activeRowBg : 'transparent',
                        color: isActive ? theme.accent : theme.text,
                      }}
                    >
                      <span
                        title={ch.title}
                        className={`text-[13px] min-w-0 flex-1 ${
                          isActive ? 'font-semibold line-clamp-2 leading-snug' : 'truncate'
                        }`}
                      >
                        {ch.title}
                      </span>
                      {(isMemorizing || isMemorized || ch.cached) && (
                        <span className="shrink-0 flex items-center gap-1">
                          {isMemorizing ? (
                            <span
                              className="inline-flex items-center gap-0.5 text-[10px] leading-none px-1.5 py-0.5 rounded-full border whitespace-nowrap"
                              style={{
                                backgroundColor: theme.isDark
                                  ? 'rgba(245, 158, 11, 0.16)'
                                  : 'rgba(245, 158, 11, 0.12)',
                                borderColor: theme.isDark
                                  ? 'rgba(251, 191, 36, 0.30)'
                                  : 'rgba(217, 119, 6, 0.28)',
                                color: theme.isDark ? '#FBBF24' : '#B45309',
                              }}
                            >
                              <Loader2 className="w-2.5 h-2.5 animate-spin shrink-0" />
                              记忆中…
                            </span>
                          ) : isMemorized ? (
                            <span
                              className="inline-flex items-center gap-0.5 text-[10px] leading-none px-1.5 py-0.5 rounded-full border whitespace-nowrap"
                              style={{
                                backgroundColor: theme.isDark
                                  ? 'rgba(16, 185, 129, 0.15)'
                                  : 'rgba(16, 185, 129, 0.10)',
                                borderColor: theme.isDark
                                  ? 'rgba(52, 211, 153, 0.30)'
                                  : 'rgba(5, 150, 105, 0.24)',
                                color: theme.isDark ? '#34D399' : '#047857',
                              }}
                            >
                              <Sparkles className="w-2.5 h-2.5 shrink-0" />
                              已记忆
                            </span>
                          ) : null}
                          {ch.cached && !isMemorizing && !isMemorized && (
                            <span
                              className="inline-flex items-center gap-1 text-[10px] leading-none px-1.5 py-0.5 rounded-full whitespace-nowrap"
                              style={{
                                backgroundColor: subtleBg,
                                color: isActive ? theme.accent : theme.secondary,
                              }}
                            >
                              <span
                                className="w-1.5 h-1.5 rounded-full"
                                style={{
                                  backgroundColor: isActive ? theme.accent : '#22C55E',
                                }}
                              />
                              已缓存
                            </span>
                          )}
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </>
        ) : (
          /* Bookmarks Tab */
          <div className="flex-1 overflow-y-auto overscroll-contain no-scrollbar p-3 space-y-2.5">
            {bookmarks.length === 0 ? (
              <div
                className="py-16 px-4 flex flex-col items-center justify-center gap-2 text-center"
                style={{ color: theme.secondary }}
              >
                <BookmarkIcon className="w-8 h-8 opacity-40" />
                <div className="text-sm font-medium">暂无书签</div>
                <div className="text-[11px] leading-relaxed">
                  在阅读界面轻点屏幕呼出菜单，点击右上角书签图标即可添加
                </div>
              </div>
            ) : (
              bookmarks.map((bm) => (
                <div
                  key={bm.id}
                  onClick={() => {
                    void loadChapter(bm.chapterIndex, false, bm.scrollRatio);
                    onClose();
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      void loadChapter(bm.chapterIndex, false, bm.scrollRatio);
                      onClose();
                    }
                  }}
                  className="rounded-xl p-3 border flex items-start gap-2 active:opacity-75 transition-opacity cursor-pointer"
                  style={{
                    backgroundColor: subtleBg,
                    borderColor: theme.border,
                  }}
                >
                  <div className="min-w-0 flex-1">
                    <div
                      className="text-[13px] font-semibold truncate"
                      style={{ color: theme.accent }}
                    >
                      {bm.chapterTitle}
                    </div>
                    {bm.snippet && (
                      <p
                        className="text-xs mt-1 leading-relaxed line-clamp-2"
                        style={{ color: theme.text }}
                      >
                        {bm.snippet}
                      </p>
                    )}
                    <div
                      className="text-[10px] mt-1.5 flex items-center gap-2 tabular-nums"
                      style={{ color: theme.secondary }}
                    >
                      <span>{formatBookmarkTime(bm.createdAt)}</span>
                      <span>·</span>
                      <span>{Math.round(bm.scrollRatio * 100)}%</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={pendingDeleteBookmarkId === bm.id ? '再次点击确认删除书签' : '删除书签'}
                    title={pendingDeleteBookmarkId === bm.id ? '再次点击确认删除' : '删除书签'}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (pendingDeleteBookmarkId !== bm.id) {
                        setPendingDeleteBookmarkId(bm.id);
                        return;
                      }
                      setPendingDeleteBookmarkId(null);
                      void deleteBookmark(bm.id);
                    }}
                    className={`w-10 h-10 -mr-1.5 -mt-1 shrink-0 rounded-full flex items-center justify-center active:opacity-100 ${
                      pendingDeleteBookmarkId === bm.id ? '' : 'opacity-65'
                    }`}
                    style={
                      pendingDeleteBookmarkId === bm.id
                        ? { backgroundColor: 'rgba(239, 68, 68, 0.15)', color: '#EF4444' }
                        : { color: theme.secondary }
                    }
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))
            )}
          </div>
        )}
      </aside>
    </div>
  );
};
