import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUpDown,
  Bookmark as BookmarkIcon,
  BookOpen,
  Crosshair,
  Download,
  FolderOpen,
  Globe,
  List,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap';
import { api, isMobileRuntime } from '../../services/api';
import { isPanelWindow, useReaderStore } from '../../store/useReaderStore';
import { TextSearchHit } from '../../types/reader';

interface Props {
  embedded?: boolean;
  embeddedTab?: 'shelf' | 'toc' | 'search';
  focusNonce?: number;
}

export const ShelfAndTocModal: React.FC<Props> = ({
  embedded = false,
  embeddedTab,
  focusNonce = 0,
}) => {
  const {
    activeModal,
    books,
    activeBookId,
    chapters,
    activeChapterIndex,
    refreshingChapters,
    exportingBook,
    setActiveModal,
    openBook,
    loadChapter,
    refreshChapters,
    importLocalFile,
    importLocalBrowserFile,
    deleteBook,
    exportActiveBook,
    deleteBookmark,
  } = useReaderStore();

  const [tocFilter, setTocFilter] = useState('');
  const [reverseOrder, setReverseOrder] = useState(false);
  const [searchKw, setSearchKw] = useState('');
  const [hits, setHits] = useState<TextSearchHit[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [searchErr, setSearchErr] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [confirmDeleteBookId, setConfirmDeleteBookId] = useState<string | null>(null);
  const [deletingBookId, setDeletingBookId] = useState<string | null>(null);

  const searchSeqRef = useRef(0);
  const activeChapterRef = useRef<HTMLButtonElement | null>(null);
  const mobileFileRef = useRef<HTMLInputElement | null>(null);
  const isMobile = isMobileRuntime();
  const currentTab = embedded ? embeddedTab : activeModal;
  const isVisible =
    currentTab === 'shelf' || currentTab === 'toc' || currentTab === 'search';
  const dialogRef = useDialogFocusTrap<HTMLDivElement>(
    !embedded && isVisible,
  );

  const activeBook = books.find((b) => b.id === activeBookId) ?? null;

  // Clear book-scoped search & filter state whenever the active book changes
  useEffect(() => {
    searchSeqRef.current += 1;
    setHits([]);
    setHasSearched(false);
    setSearchErr(null);
    setSearching(false);
    setTocFilter('');
  }, [activeBookId]);

  const filteredChapters = useMemo(() => {
    const q = tocFilter.trim().toLowerCase();
    const list = q
      ? chapters.filter((c) => c.title.toLowerCase().includes(q))
      : chapters;
    return reverseOrder ? [...list].reverse() : list;
  }, [chapters, tocFilter, reverseOrder]);

  const scrollToCurrentChapter = useCallback(() => {
    requestAnimationFrame(() => {
      activeChapterRef.current?.scrollIntoView({
        block: 'center',
        behavior: 'instant' as ScrollBehavior,
      });
    });
  }, []);

  useEffect(() => {
    if (currentTab === 'toc' && !tocFilter.trim() && chapters.length > 0) {
      const id = window.setTimeout(scrollToCurrentChapter, 45);
      return () => window.clearTimeout(id);
    }
  }, [
    currentTab,
    activeBookId,
    activeChapterIndex,
    chapters.length,
    tocFilter,
    reverseOrder,
    focusNonce,
    scrollToCurrentChapter,
  ]);

  useEffect(() => {
    if (!confirmDeleteBookId) return;
    const timer = window.setTimeout(() => setConfirmDeleteBookId(null), 10_000);
    return () => window.clearTimeout(timer);
  }, [confirmDeleteBookId]);

  if (!isVisible) return null;

  const closeIfModal = () => {
    if (!embedded && !isPanelWindow()) {
      setActiveModal(null);
    }
  };

  const handleSearchKwChange = (nextKw: string) => {
    searchSeqRef.current += 1;
    setSearchKw(nextKw);
    setSearching(false);
    setHits([]);
    setHasSearched(false);
    setSearchErr(null);
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const kw = searchKw.trim();
    if (!activeBookId || !kw) return;
    const seq = ++searchSeqRef.current;
    const targetBookId = activeBookId;
    setSearching(true);
    setSearchErr(null);
    setHasSearched(true);
    try {
      const res = await api.searchInBook(targetBookId, kw);
      if (
        seq !== searchSeqRef.current ||
        useReaderStore.getState().activeBookId !== targetBookId
      ) {
        return;
      }
      setHits(res);
    } catch (err) {
      if (seq !== searchSeqRef.current) return;
      setHits([]);
      setSearchErr(String(err));
    } finally {
      if (seq === searchSeqRef.current) {
        setSearching(false);
      }
    }
  };

  const content = (
    <div
      ref={embedded ? undefined : dialogRef}
      tabIndex={embedded ? undefined : -1}
      onClick={(e) => e.stopPropagation()}
      className={
        embedded
          ? 'w-full h-full flex flex-col overflow-hidden text-xs'
          : 'w-full max-w-xl h-full sm:h-[84vh] sm:max-h-[720px] flex flex-col sm:rounded-lg border shadow-2xl overflow-hidden text-xs'
      }
      role={embedded ? undefined : 'dialog'}
      aria-modal={embedded ? undefined : true}
      aria-label={embedded ? undefined : '书架、目录与全书搜索'}
      style={{
        backgroundColor: 'var(--bg-elevated)',
        borderColor: 'var(--border-strong)',
        color: 'var(--fg-primary)',
      }}
    >
      {!embedded && (
        <div
          className="px-3 pt-2 border-b flex items-center justify-between gap-2 shrink-0"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="flex items-center gap-1">
            <TabBtn
              active={currentTab === 'shelf'}
              onClick={() => setActiveModal('shelf')}
              icon={<BookOpen className="w-3.5 h-3.5" />}
              label={`书架 & 书签 (${books.length})`}
            />
            <TabBtn
              active={currentTab === 'toc'}
              onClick={() => setActiveModal('toc')}
              icon={<List className="w-3.5 h-3.5" />}
              label={`目录 (${chapters.length})`}
            />
            <TabBtn
              active={currentTab === 'search'}
              onClick={() => setActiveModal('search')}
              icon={<Search className="w-3.5 h-3.5" />}
              label="全书搜索"
            />
          </div>
          <button
            onClick={() => setActiveModal(null)}
            aria-label="关闭"
            title="关闭"
            className="p-1 mb-1 rounded hover:bg-[var(--bg-hover)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Tab 1: Bookshelf & Bookmarks */}
      {currentTab === 'shelf' && (
        <div className="flex-1 overflow-y-auto modal-scroll p-3.5 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setActiveModal('online')}
              className="px-3 py-1.5 rounded font-medium flex items-center gap-1.5"
              style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
            >
              <Globe className="w-3.5 h-3.5" />
              <span>笔趣阁搜书 / URL 直连</span>
            </button>
            <button
              onClick={() => {
                if (isMobile) {
                  mobileFileRef.current?.click();
                } else {
                  void importLocalFile();
                }
              }}
              className="px-3 py-1.5 rounded border hover:bg-[var(--bg-hover)] flex items-center gap-1.5"
              style={{ borderColor: 'var(--border-strong)' }}
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>导入本地 TXT / EPUB</span>
            </button>
            {isMobile && (
              <input
                ref={mobileFileRef}
                type="file"
                accept=".txt,.epub"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  if (f) {
                    void importLocalBrowserFile(f);
                    closeIfModal();
                  }
                }}
              />
            )}
            <button
              onClick={() => void exportActiveBook()}
              disabled={!activeBook || exportingBook}
              className="px-3 py-1.5 rounded border hover:bg-[var(--bg-hover)] disabled:opacity-45 flex items-center gap-1.5 ml-auto"
              style={{ borderColor: 'var(--border-strong)' }}
            >
              <Download className="w-3.5 h-3.5" />
              <span>{exportingBook ? '导出中...' : '导出当前书 TXT'}</span>
            </button>
          </div>

          <div className="space-y-1.5">
            {books.map((book) => {
              const isActive = book.id === activeBookId;
              const safeCh =
                book.totalChapters > 0
                  ? Math.min(book.currentChapter + 1, book.totalChapters)
                  : 0;
              const pct =
                book.totalChapters > 0
                  ? Math.min(100, Math.round((safeCh / book.totalChapters) * 100))
                  : 0;
              const confirmingDelete = confirmDeleteBookId === book.id;
              return (
                <div
                  key={book.id}
                  onClick={() => {
                    if (confirmingDelete) return;
                    void openBook(book.id);
                    closeIfModal();
                  }}
                  className="group p-2.5 rounded border cursor-pointer space-y-2 hover:bg-[var(--bg-hover)]"
                  style={{
                    borderColor: confirmingDelete ? '#E06C75' : isActive ? 'var(--accent)' : 'var(--border)',
                    backgroundColor: isActive ? 'var(--accent-soft)' : undefined,
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="font-medium truncate">{book.title}</div>
                      <div className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--fg-muted)' }}>
                        {book.author || '未知'} · {book.sourceName || book.kind} · 第 {safeCh}/
                        {book.totalChapters} 章 ({pct}%)
                      </div>
                    </div>
                    {book.id !== 'demo-guide' && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDeleteBookId(confirmingDelete ? null : book.id);
                        }}
                        className={`p-1.5 rounded hover:text-red-400 ${confirmingDelete ? 'text-red-400' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'}`}
                        title="移除书籍与缓存"
                        aria-label={`移除书籍 ${book.title}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                  {confirmingDelete && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="p-2 rounded border border-red-500/40 bg-red-500/10 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                    >
                      <span className="text-[var(--fg-primary)]">确认移除？会清除书签与缓存</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={deletingBookId === book.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            setDeletingBookId(book.id);
                            void Promise.resolve(deleteBook(book.id))
                              .catch(() => undefined)
                              .finally(() => {
                                setDeletingBookId(null);
                                setConfirmDeleteBookId((cur) => (cur === book.id ? null : cur));
                              });
                          }}
                          className="px-2 py-1 rounded bg-red-500/25 text-[var(--fg-primary)] hover:bg-red-500/40 disabled:opacity-50"
                        >
                          {deletingBookId === book.id ? '移除中...' : '确认'}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setConfirmDeleteBookId(null);
                          }}
                          className="px-2 py-1 rounded border hover:bg-[var(--bg-hover)]"
                          style={{ borderColor: 'var(--border-strong)' }}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {activeBook && activeBook.bookmarks.length > 0 && (
            <div className="pt-2 border-t space-y-1.5" style={{ borderColor: 'var(--border)' }}>
              <div className="text-[11px] font-semibold" style={{ color: 'var(--fg-secondary)' }}>
                当前书签 ({activeBook.bookmarks.length})
              </div>
              {activeBook.bookmarks.map((bm) => (
                <div
                  key={bm.id}
                  onClick={() => {
                    void loadChapter(bm.chapterIndex, false, bm.scrollRatio);
                    closeIfModal();
                  }}
                  className="group px-2.5 py-2 rounded border cursor-pointer flex items-center justify-between gap-2 hover:bg-[var(--bg-hover)]"
                  style={{ borderColor: 'var(--border)' }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 font-medium">
                      <BookmarkIcon className="w-3 h-3 shrink-0" style={{ color: 'var(--accent)' }} />
                      <span className="truncate">{bm.chapterTitle}</span>
                    </div>
                    <div className="text-[11px] truncate mt-0.5" style={{ color: 'var(--fg-muted)' }}>
                      {bm.snippet}
                    </div>
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      void deleteBookmark(bm.id);
                    }}
                    aria-label={`删除书签 ${bm.chapterTitle}`}
                    title="删除书签"
                    className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 p-1.5 hover:text-red-400 shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Table of Contents */}
      {currentTab === 'toc' && (
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="p-2.5 border-b flex items-center gap-2 shrink-0" style={{ borderColor: 'var(--border)' }}>
            <input
              value={tocFilter}
              onChange={(e) => setTocFilter(e.target.value)}
              placeholder={
                chapters.length > 0
                  ? `搜索目录（共 ${chapters.length} 章，当前第 ${Math.min(activeChapterIndex + 1, chapters.length)} 章）...`
                  : '暂无章节目录'
              }
              className="flex-1 min-w-0 px-2.5 py-1.5 rounded border outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-strong)',
                color: 'var(--fg-primary)',
              }}
            />
            <button
              onClick={() => {
                setTocFilter('');
                scrollToCurrentChapter();
              }}
              className="px-2.5 py-1.5 rounded border hover:bg-[var(--bg-hover)] flex items-center gap-1 shrink-0"
              style={{ borderColor: 'var(--border-strong)' }}
              title="定位到当前正在读的章节"
            >
              <Crosshair className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
              <span>定位当前</span>
            </button>
            <button
              onClick={() => setReverseOrder((v) => !v)}
              className="px-2.5 py-1.5 rounded border hover:bg-[var(--bg-hover)] flex items-center gap-1 shrink-0"
              style={{
                borderColor: reverseOrder ? 'var(--accent)' : 'var(--border-strong)',
                color: reverseOrder ? 'var(--accent)' : undefined,
              }}
              title="切换正序 / 倒序（追更看最新章）"
            >
              <ArrowUpDown className="w-3.5 h-3.5" />
              <span>{reverseOrder ? '倒序' : '正序'}</span>
            </button>
            <button
              onClick={() => void refreshChapters()}
              disabled={refreshingChapters || !activeBook}
              className="px-2.5 py-1.5 rounded border hover:bg-[var(--bg-hover)] disabled:opacity-45 flex items-center gap-1 shrink-0"
              style={{ borderColor: 'var(--border-strong)' }}
              title="刷新在线最新章节 (F5)"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshingChapters ? 'animate-spin' : ''}`} />
              <span>刷新</span>
            </button>
          </div>
          <div className="flex-1 overflow-y-auto modal-scroll py-1">
            {filteredChapters.map((ch) => {
              const isCur = activeChapterIndex === ch.index;
              return (
                <button
                  key={ch.index}
                  ref={isCur ? activeChapterRef : undefined}
                  onClick={() => {
                    void loadChapter(ch.index);
                    closeIfModal();
                  }}
                  className="w-full px-3.5 py-2 text-left flex items-center gap-2 hover:bg-[var(--bg-hover)] transition-colors"
                  style={{
                    backgroundColor: isCur ? 'var(--accent-soft)' : undefined,
                    color: isCur ? 'var(--fg-primary)' : 'var(--fg-secondary)',
                    borderLeft: isCur ? '3px solid var(--accent)' : '3px solid transparent',
                  }}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{
                      backgroundColor: isCur
                        ? 'var(--accent)'
                        : ch.cached
                          ? '#57965C'
                          : 'var(--border-strong)',
                    }}
                  />
                  <span className="truncate flex-1">{ch.title}</span>
                  {isCur && (
                    <span
                      className="text-[10px] px-1.5 py-0.5 rounded font-medium shrink-0"
                      style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
                    >
                      当前
                    </span>
                  )}
                </button>
              );
            })}
            {filteredChapters.length === 0 && (
              <div className="p-6 text-center" style={{ color: 'var(--fg-muted)' }}>
                暂无匹配章节
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 3: Search in book */}
      {currentTab === 'search' && (
        <div className="flex-1 flex flex-col overflow-hidden">
          <form
            onSubmit={(e) => void handleSearch(e)}
            className="p-2.5 border-b flex gap-2 shrink-0"
            style={{ borderColor: 'var(--border)' }}
          >
            <input
              autoFocus
              value={searchKw}
              onChange={(e) => handleSearchKwChange(e.target.value)}
              placeholder="输入关键字搜索当前书已缓存章节..."
              className="flex-1 min-w-0 px-2.5 py-1.5 rounded border outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-strong)',
                color: 'var(--fg-primary)',
              }}
            />
            {searchKw.length > 0 && (
              <button
                type="button"
                onClick={() => handleSearchKwChange('')}
                className="px-2.5 py-1.5 rounded border hover:bg-[var(--bg-hover)] shrink-0"
                style={{ borderColor: 'var(--border-strong)' }}
              >
                清空
              </button>
            )}
            <button
              type="submit"
              disabled={!activeBookId || !searchKw.trim()}
              className="px-3 py-1.5 rounded font-medium disabled:opacity-50 shrink-0"
              style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
            >
              {searching ? '检索中...' : '搜索'}
            </button>
          </form>
          <div className="flex-1 overflow-y-auto modal-scroll py-1">
            {searchErr && (
              <div className="m-3 p-2.5 rounded border border-red-500/40 bg-red-500/10 text-[var(--fg-primary)] text-[11px] flex items-start gap-2">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>搜索失败：{searchErr}</span>
              </div>
            )}
            {hits.map((h, i) => (
              <button
                key={`${h.chapterIndex}-${i}`}
                onClick={() => {
                  void loadChapter(h.chapterIndex);
                  closeIfModal();
                }}
                className="w-full px-3.5 py-2 text-left border-b hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border)' }}
              >
                <div className="font-medium truncate" style={{ color: 'var(--accent)' }}>
                  {h.chapterTitle}
                </div>
                <div className="text-[11px] mt-0.5 line-clamp-2" style={{ color: 'var(--fg-secondary)' }}>
                  {h.snippet}
                </div>
              </button>
            ))}
            {!searchErr && !searching && hits.length === 0 && (
              <div className="p-6 text-center" style={{ color: 'var(--fg-muted)' }}>
                {hasSearched
                  ? '未找到匹配内容'
                  : searchKw.trim()
                    ? '已输入新关键词，按 Enter 搜索'
                    : '输入关键词后按回车检索'}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );

  if (embedded) return content;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-0 sm:p-3"
      onClick={() => setActiveModal(null)}
    >
      {content}
    </div>
  );
};

const TabBtn: React.FC<{
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}> = ({ active, onClick, icon, label }) => (
  <button
    onClick={onClick}
    className="px-2.5 py-2 border-b-2 font-medium flex items-center gap-1.5 transition-colors"
    style={{
      borderColor: active ? 'var(--accent)' : 'transparent',
      color: active ? 'var(--fg-primary)' : 'var(--fg-secondary)',
    }}
  >
    {icon}
    <span>{label}</span>
  </button>
);
