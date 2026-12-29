import React, { useMemo, useState } from 'react';
import {
  Bookmark as BookmarkIcon,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  Edit3,
  FileCode2,
  FolderOpen,
  Globe,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { api } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';
import { TextSearchHit } from '../../types/reader';

function fileBadgeColor(filename: string): { label: string; color: string } {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  switch (ext) {
    case 'ts':
    case 'tsx':
      return { label: 'TS', color: '#3178C6' };
    case 'java':
      return { label: 'J', color: '#E76F00' };
    case 'rs':
      return { label: 'RS', color: '#DEA584' };
    case 'go':
      return { label: 'GO', color: '#00ADD8' };
    case 'kt':
      return { label: 'KT', color: '#A97BFF' };
    case 'py':
      return { label: 'PY', color: '#3572A5' };
    case 'cpp':
      return { label: 'C+', color: '#F34B7D' };
    default:
      return { label: 'MD', color: '#8A8A8A' };
  }
}

export const IdeSidebar: React.FC = () => {
  const {
    settings,
    books,
    activeBookId,
    chapters,
    sidebarTab,
    openBook,
    loadChapter,
    refreshChapters,
    importLocalFile,
    deleteBook,
    exportActiveBook,
    renameDisguiseFile,
    deleteBookmark,
    setActiveModal,
  } = useReaderStore();

  const [tocQuery, setTocQuery] = useState('');
  const [treeExpanded, setTreeExpanded] = useState(true);
  const [editingBookId, setEditingBookId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');

  const [searchKeyword, setSearchKeyword] = useState('');
  const [searchHits, setSearchHits] = useState<TextSearchHit[]>([]);
  const [searching, setSearching] = useState(false);

  const activeBook = books.find((b) => b.id === activeBookId) ?? null;

  const filteredChapters = useMemo(() => {
    const q = tocQuery.trim().toLowerCase();
    if (!q) return chapters;
    return chapters.filter((c) => c.title.toLowerCase().includes(q));
  }, [chapters, tocQuery]);

  if (!settings.showSidebar) return null;

  const handleBookSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBookId || !searchKeyword.trim()) return;
    setSearching(true);
    try {
      const hits = await api.searchInBook(activeBookId, searchKeyword.trim());
      setSearchHits(hits);
    } finally {
      setSearching(false);
    }
  };

  return (
    <aside
      className="w-60 shrink-0 flex flex-col border-r select-none overflow-hidden"
      style={{
        backgroundColor: 'var(--bg-sidebar)',
        borderColor: 'var(--border)',
      }}
    >
      {/* Header */}
      <div
        className="h-8 px-3 flex items-center justify-between text-[11px] uppercase tracking-wider font-semibold shrink-0 border-b"
        style={{ color: 'var(--fg-secondary)', borderColor: 'var(--border)' }}
      >
        <span>
          {sidebarTab === 'books' && 'EXPLORER: READER-CORE'}
          {sidebarTab === 'chapters' && `OUTLINE (${chapters.length})`}
          {sidebarTab === 'bookmarks' && `BREAKPOINTS (${activeBook?.bookmarks.length ?? 0})`}
          {sidebarTab === 'search' && 'SEARCH IN FILE'}
        </span>
        {sidebarTab === 'books' && (
          <div className="flex items-center gap-1">
            <button
              onClick={() => void importLocalFile()}
              className="p-1 rounded hover:bg-[var(--bg-hover)]"
              title="导入本地 TXT / EPUB"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => setActiveModal('online')}
              className="p-1 rounded hover:bg-[var(--bg-hover)]"
              title="在线搜书 / 笔趣阁 URL 直连"
            >
              <Globe className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        {sidebarTab === 'chapters' && (
          <button
            onClick={() => void refreshChapters()}
            className="p-1 rounded hover:bg-[var(--bg-hover)]"
            title="刷新在线目录 (F5)"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Panel 1: Explorer / Bookshelf */}
      {sidebarTab === 'books' && (
        <div className="flex-1 overflow-y-auto py-1 text-xs">
          <button
            onClick={() => setTreeExpanded((v) => !v)}
            className="w-full px-2 py-1 flex items-center gap-1 text-[11px] font-semibold hover:bg-[var(--bg-hover)]"
            style={{ color: 'var(--fg-primary)' }}
          >
            {treeExpanded ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
            <FolderOpen className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
            <span>src/modules</span>
            <span className="ml-auto text-[10px]" style={{ color: 'var(--fg-muted)' }}>
              {books.length}
            </span>
          </button>

          {treeExpanded && (
            <div className="mt-0.5">
              {books.map((book) => {
                const isActive = book.id === activeBookId;
                const displayName = settings.disguiseFilenames
                  ? book.disguiseFilename || 'Main.ts'
                  : book.title;
                const badge = fileBadgeColor(book.disguiseFilename || 'Main.ts');
                const pct =
                  book.totalChapters > 0
                    ? Math.round(((book.currentChapter + 1) / book.totalChapters) * 100)
                    : 0;

                return (
                  <div
                    key={book.id}
                    onClick={() => void openBook(book.id)}
                    title={`${book.title} · ${book.author || '未知'} (${book.sourceName || book.kind})\n进度：第 ${book.currentChapter + 1}/${book.totalChapters} 章 (${pct}%)`}
                    className="group pl-6 pr-2 py-1.5 flex items-center gap-2 cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: isActive ? 'var(--accent-soft)' : undefined,
                      color: isActive ? 'var(--fg-primary)' : 'var(--fg-secondary)',
                    }}
                  >
                    <span
                      className="text-[9px] font-mono font-bold w-4 text-center shrink-0"
                      style={{ color: badge.color }}
                    >
                      {settings.disguiseFilenames ? badge.label : <FileCode2 className="w-3.5 h-3.5" />}
                    </span>

                    {editingBookId === book.id ? (
                      <div
                        className="flex items-center gap-1 flex-1 min-w-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          autoFocus
                          value={editingName}
                          onChange={(e) => setEditingName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              void renameDisguiseFile(book.id, editingName);
                              setEditingBookId(null);
                            } else if (e.key === 'Escape') {
                              setEditingBookId(null);
                            }
                          }}
                          className="w-full px-1 py-0.5 text-[11px] rounded border outline-none font-mono"
                          style={{
                            backgroundColor: 'var(--bg-input)',
                            borderColor: 'var(--accent)',
                            color: 'var(--fg-primary)',
                          }}
                        />
                        <button
                          onClick={() => {
                            void renameDisguiseFile(book.id, editingName);
                            setEditingBookId(null);
                          }}
                          className="p-0.5 hover:text-[var(--accent)]"
                        >
                          <Check className="w-3 h-3" />
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="flex-1 min-w-0">
                          <div className="truncate font-mono text-[12px]">{displayName}</div>
                          {!settings.disguiseFilenames && (
                            <div className="text-[10px] truncate" style={{ color: 'var(--fg-muted)' }}>
                              {book.sourceName || book.kind} · {pct}%
                            </div>
                          )}
                        </div>
                        <span
                          className="text-[10px] font-mono shrink-0 group-hover:hidden"
                          style={{ color: 'var(--fg-muted)' }}
                        >
                          {pct}%
                        </span>
                        <div
                          className="hidden group-hover:flex items-center gap-0.5 shrink-0"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            onClick={() => {
                              setEditingBookId(book.id);
                              setEditingName(book.disguiseFilename || 'Main.ts');
                            }}
                            className="p-1 rounded hover:bg-[var(--bg-input)]"
                            title="自定义伪装代码文件名"
                          >
                            <Edit3 className="w-3 h-3" />
                          </button>
                          {book.id !== 'demo-guide' && (
                            <button
                              onClick={() => void deleteBook(book.id)}
                              className="p-1 rounded hover:text-red-400"
                              title="移除书籍与缓存"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Quick action footer inside explorer */}
          <div className="mt-4 px-3 pt-3 border-t space-y-1.5" style={{ borderColor: 'var(--border)' }}>
            <button
              onClick={() => setActiveModal('online')}
              className="w-full py-1.5 px-2.5 rounded border text-[11px] flex items-center justify-center gap-1.5 font-medium transition-colors hover:bg-[var(--accent)] hover:text-white hover:border-transparent"
              style={{
                borderColor: 'var(--border-strong)',
                backgroundColor: 'var(--bg-input)',
                color: 'var(--fg-primary)',
              }}
              title="多书源在线搜索笔趣阁 / 粘贴目录 URL 智能直连"
            >
              <Globe className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
              <span>{settings.disguiseFilenames ? 'Fetch Remote / URL' : '笔趣阁搜书 / URL 直连'}</span>
            </button>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                onClick={() => void importLocalFile()}
                className="py-1.5 px-2 rounded border text-[11px] hover:bg-[var(--bg-hover)] flex items-center justify-center gap-1"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--fg-secondary)' }}
              >
                <Plus className="w-3 h-3" />
                <span>导入本地</span>
              </button>
              <button
                onClick={() => void exportActiveBook()}
                className="py-1.5 px-2 rounded border text-[11px] hover:bg-[var(--bg-hover)] flex items-center justify-center gap-1"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--fg-secondary)' }}
                title="将当前书已缓存章节导出为纯净 TXT"
              >
                <Download className="w-3 h-3" />
                <span>导出TXT</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Panel 2: Outline / Chapters */}
      {sidebarTab === 'chapters' && (
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="p-2 border-b" style={{ borderColor: 'var(--border)' }}>
            <div
              className="flex items-center gap-1.5 px-2 py-1 rounded border"
              style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-strong)' }}
            >
              <Search className="w-3 h-3 opacity-60 shrink-0" />
              <input
                value={tocQuery}
                onChange={(e) => setTocQuery(e.target.value)}
                placeholder="过滤章节名称..."
                className="w-full bg-transparent text-xs outline-none"
                style={{ color: 'var(--fg-primary)' }}
              />
            </div>
          </div>
          <div className="flex-1 overflow-y-auto py-1">
            {filteredChapters.map((ch) => {
              const isCurrent = activeBook?.currentChapter === ch.index;
              return (
                <button
                  key={ch.index}
                  onClick={() => void loadChapter(ch.index)}
                  className="w-full px-3 py-1.5 text-left text-xs flex items-center gap-2 hover:bg-[var(--bg-hover)] transition-colors"
                  style={{
                    backgroundColor: isCurrent ? 'var(--accent-soft)' : undefined,
                    color: isCurrent ? 'var(--fg-primary)' : 'var(--fg-secondary)',
                  }}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{
                      backgroundColor: isCurrent
                        ? 'var(--accent)'
                        : ch.cached
                          ? '#57965C'
                          : 'var(--border-strong)',
                    }}
                    title={ch.cached ? '已本地缓存' : '在线未缓存'}
                  />
                  <span className="truncate flex-1">{ch.title}</span>
                </button>
              );
            })}
            {filteredChapters.length === 0 && (
              <div className="p-4 text-center text-xs" style={{ color: 'var(--fg-muted)' }}>
                暂无匹配章节
              </div>
            )}
          </div>
        </div>
      )}

      {/* Panel 3: Breakpoints / Bookmarks */}
      {sidebarTab === 'bookmarks' && (
        <div className="flex-1 overflow-y-auto py-1">
          {activeBook && activeBook.bookmarks.length > 0 ? (
            activeBook.bookmarks.map((bm) => (
              <div
                key={bm.id}
                onClick={() => void loadChapter(bm.chapterIndex)}
                className="group px-3 py-2 border-b cursor-pointer hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <BookmarkIcon className="w-3 h-3 shrink-0" style={{ color: '#E06C75' }} />
                    <span className="text-xs font-medium truncate" style={{ color: 'var(--fg-primary)' }}>
                      {bm.chapterTitle}
                    </span>
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      void deleteBookmark(bm.id);
                    }}
                    className="opacity-0 group-hover:opacity-100 p-0.5 hover:text-red-400"
                    title="移除书签"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
                <div className="text-[11px] mt-1 line-clamp-2" style={{ color: 'var(--fg-muted)' }}>
                  {bm.snippet}
                </div>
              </div>
            ))
          ) : (
            <div className="p-4 text-center text-xs space-y-1" style={{ color: 'var(--fg-muted)' }}>
              <div>当前书暂无书签</div>
              <div>阅读时按 Ctrl+M 快速添加</div>
            </div>
          )}
        </div>
      )}

      {/* Panel 4: Search in Book */}
      {sidebarTab === 'search' && (
        <div className="flex-1 flex flex-col overflow-hidden">
          <form onSubmit={(e) => void handleBookSearch(e)} className="p-2 border-b space-y-1.5" style={{ borderColor: 'var(--border)' }}>
            <input
              value={searchKeyword}
              onChange={(e) => setSearchKeyword(e.target.value)}
              placeholder="输入关键字回车检索已缓存章节..."
              className="w-full px-2 py-1 text-xs rounded border outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-strong)',
                color: 'var(--fg-primary)',
              }}
            />
            <button
              type="submit"
              disabled={searching}
              className="w-full py-1 rounded text-[11px] font-medium"
              style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
            >
              {searching ? '检索中...' : '全书检索'}
            </button>
          </form>
          <div className="flex-1 overflow-y-auto py-1">
            {searchHits.map((hit, idx) => (
              <button
                key={`${hit.chapterIndex}-${idx}`}
                onClick={() => void loadChapter(hit.chapterIndex)}
                className="w-full px-3 py-2 text-left border-b hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border)' }}
              >
                <div className="text-xs font-medium truncate" style={{ color: 'var(--accent)' }}>
                  {hit.chapterTitle}
                </div>
                <div className="text-[11px] mt-0.5 line-clamp-2" style={{ color: 'var(--fg-secondary)' }}>
                  {hit.snippet}
                </div>
              </button>
            ))}
            {searchHits.length === 0 && (
              <div className="p-4 text-center text-xs" style={{ color: 'var(--fg-muted)' }}>
                输入关键词搜索当前书籍内容
              </div>
            )}
          </div>
        </div>
      )}
    </aside>
  );
};
