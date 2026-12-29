import React, { useMemo, useState } from 'react';
import {
  Bookmark as BookmarkIcon,
  BookOpen,
  Download,
  FolderOpen,
  Globe,
  List,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';
import { TextSearchHit } from '../../types/reader';

export const ShelfAndTocModal: React.FC = () => {
  const {
    activeModal,
    books,
    activeBookId,
    chapters,
    setActiveModal,
    openBook,
    loadChapter,
    refreshChapters,
    importLocalFile,
    deleteBook,
    exportActiveBook,
    deleteBookmark,
  } = useReaderStore();

  const [tocFilter, setTocFilter] = useState('');
  const [searchKw, setSearchKw] = useState('');
  const [hits, setHits] = useState<TextSearchHit[]>([]);
  const [searching, setSearching] = useState(false);

  const activeBook = books.find((b) => b.id === activeBookId) ?? null;

  const filteredChapters = useMemo(() => {
    const q = tocFilter.trim().toLowerCase();
    if (!q) return chapters;
    return chapters.filter((c) => c.title.toLowerCase().includes(q));
  }, [chapters, tocFilter]);

  if (activeModal !== 'shelf' && activeModal !== 'toc' && activeModal !== 'search') {
    return null;
  }

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBookId || !searchKw.trim()) return;
    setSearching(true);
    try {
      const res = await api.searchInBook(activeBookId, searchKw.trim());
      setHits(res);
    } finally {
      setSearching(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-3"
      onClick={() => setActiveModal(null)}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl h-[86vh] max-h-[540px] flex flex-col rounded-lg border shadow-2xl overflow-hidden text-xs"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-strong)',
          color: 'var(--fg-primary)',
        }}
      >
        {/* Tabs Header */}
        <div
          className="px-3 pt-2 border-b flex items-center justify-between gap-2 shrink-0"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="flex items-center gap-1">
            <TabBtn
              active={activeModal === 'shelf'}
              onClick={() => setActiveModal('shelf')}
              icon={<BookOpen className="w-3.5 h-3.5" />}
              label={`书架 & 书签 (${books.length})`}
            />
            <TabBtn
              active={activeModal === 'toc'}
              onClick={() => setActiveModal('toc')}
              icon={<List className="w-3.5 h-3.5" />}
              label={`目录 (${chapters.length})`}
            />
            <TabBtn
              active={activeModal === 'search'}
              onClick={() => setActiveModal('search')}
              icon={<Search className="w-3.5 h-3.5" />}
              label="全书搜索"
            />
          </div>
          <button
            onClick={() => setActiveModal(null)}
            className="p-1 mb-1 rounded hover:bg-[var(--bg-hover)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tab 1: Bookshelf & Bookmarks */}
        {activeModal === 'shelf' && (
          <div className="flex-1 overflow-y-auto modal-scroll p-3 space-y-3">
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
                onClick={() => void importLocalFile()}
                className="px-3 py-1.5 rounded border hover:bg-[var(--bg-hover)] flex items-center gap-1.5"
                style={{ borderColor: 'var(--border-strong)' }}
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>导入本地 TXT / EPUB</span>
              </button>
              <button
                onClick={() => void exportActiveBook()}
                className="px-3 py-1.5 rounded border hover:bg-[var(--bg-hover)] flex items-center gap-1.5 ml-auto"
                style={{ borderColor: 'var(--border-strong)' }}
              >
                <Download className="w-3.5 h-3.5" />
                <span>导出当前书 TXT</span>
              </button>
            </div>

            <div className="space-y-1.5">
              {books.map((book) => {
                const isActive = book.id === activeBookId;
                const pct =
                  book.totalChapters > 0
                    ? Math.round(((book.currentChapter + 1) / book.totalChapters) * 100)
                    : 0;
                return (
                  <div
                    key={book.id}
                    onClick={() => {
                      void openBook(book.id);
                      setActiveModal(null);
                    }}
                    className="group p-2.5 rounded border cursor-pointer flex items-center justify-between gap-2 hover:bg-[var(--bg-hover)]"
                    style={{
                      borderColor: isActive ? 'var(--accent)' : 'var(--border)',
                      backgroundColor: isActive ? 'var(--accent-soft)' : undefined,
                    }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-medium truncate">{book.title}</div>
                      <div className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--fg-muted)' }}>
                        {book.author || '未知'} · {book.sourceName || book.kind} · 第{' '}
                        {book.currentChapter + 1}/{book.totalChapters} 章 ({pct}%)
                      </div>
                    </div>
                    {book.id !== 'demo-guide' && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          void deleteBook(book.id);
                        }}
                        className="opacity-0 group-hover:opacity-100 p-1.5 rounded hover:text-red-400"
                        title="移除书籍与缓存"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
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
                      setActiveModal(null);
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
                      className="opacity-0 group-hover:opacity-100 p-1 hover:text-red-400"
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
        {activeModal === 'toc' && (
          <div className="flex-1 flex flex-col overflow-hidden">
            <div className="p-2.5 border-b flex items-center gap-2" style={{ borderColor: 'var(--border)' }}>
              <input
                autoFocus
                value={tocFilter}
                onChange={(e) => setTocFilter(e.target.value)}
                placeholder="输入关键词快速定位章节..."
                className="flex-1 px-2.5 py-1.5 rounded border outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--fg-primary)',
                }}
              />
              <button
                onClick={() => void refreshChapters()}
                className="px-2.5 py-1.5 rounded border hover:bg-[var(--bg-hover)] flex items-center gap-1"
                style={{ borderColor: 'var(--border-strong)' }}
                title="刷新在线最新章节 (F5)"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>刷新</span>
              </button>
            </div>
            <div className="flex-1 overflow-y-auto modal-scroll py-1">
              {filteredChapters.map((ch) => {
                const isCur = activeBook?.currentChapter === ch.index;
                return (
                  <button
                    key={ch.index}
                    onClick={() => {
                      void loadChapter(ch.index);
                      setActiveModal(null);
                    }}
                    className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: isCur ? 'var(--accent-soft)' : undefined,
                      color: isCur ? 'var(--fg-primary)' : 'var(--fg-secondary)',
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
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Tab 3: Search in book */}
        {activeModal === 'search' && (
          <div className="flex-1 flex flex-col overflow-hidden">
            <form
              onSubmit={(e) => void handleSearch(e)}
              className="p-2.5 border-b flex gap-2"
              style={{ borderColor: 'var(--border)' }}
            >
              <input
                autoFocus
                value={searchKw}
                onChange={(e) => setSearchKw(e.target.value)}
                placeholder="输入关键字搜索当前书已缓存章节..."
                className="flex-1 px-2.5 py-1.5 rounded border outline-none"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--fg-primary)',
                }}
              />
              <button
                type="submit"
                disabled={searching}
                className="px-3 py-1.5 rounded font-medium"
                style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
              >
                {searching ? '检索中...' : '搜索'}
              </button>
            </form>
            <div className="flex-1 overflow-y-auto modal-scroll py-1">
              {hits.map((h, i) => (
                <button
                  key={`${h.chapterIndex}-${i}`}
                  onClick={() => {
                    void loadChapter(h.chapterIndex);
                    setActiveModal(null);
                  }}
                  className="w-full px-3 py-2 text-left border-b hover:bg-[var(--bg-hover)]"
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
              {hits.length === 0 && (
                <div className="p-6 text-center" style={{ color: 'var(--fg-muted)' }}>
                  输入关键词后按回车检索
                </div>
              )}
            </div>
          </div>
        )}
      </div>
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
