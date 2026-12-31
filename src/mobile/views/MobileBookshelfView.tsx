import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  ChevronRight,
  Globe,
  Link2,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Wifi,
} from 'lucide-react';
import { useReaderStore } from '../../store/useReaderStore';
import { BookMeta } from '../../types/reader';
import { BookCover } from '../components/BookCover';
import { MobileSheet } from '../components/MobileSheet';
import { computeBookProgressPct, getAppChromeColors } from '../mobileThemes';

export interface MobileBookshelfViewProps {
  isDark: boolean;
  onOpenBook: (bookId: string) => void;
  onGoDiscover: (subTab?: 'search' | 'smart-url' | 'legado') => void;
  backHandlerRef?: React.MutableRefObject<(() => boolean) | null>;
}

const DEMO_BOOK_ID = 'demo-guide';

function getSourceBadge(book: BookMeta): string {
  if (book.sourceName && book.sourceName.trim()) return book.sourceName.trim();
  switch (book.kind) {
    case 'demo':
      return '内置指南';
    case 'txt':
      return '本地 TXT';
    case 'epub':
      return '本地 EPUB';
    case 'online':
      return '在线书源';
    case 'smarturl':
      return 'URL 直连';
    case 'legado':
      return 'Legado';
  }
}

export const MobileBookshelfView: React.FC<MobileBookshelfViewProps> = ({
  isDark,
  onOpenBook,
  onGoDiscover,
  backHandlerRef,
}) => {
  const c = getAppChromeColors(isDark);

  const books = useReaderStore((s) => s.books);
  const activeBookId = useReaderStore((s) => s.activeBookId);
  const memoryCountsByBook = useReaderStore((s) => s.memoryCountsByBook);
  const importLocalBrowserFile = useReaderStore((s) => s.importLocalBrowserFile);
  const deleteBooks = useReaderStore((s) => s.deleteBooks);

  const [managing, setManaging] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [deleting, setDeleting] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [addSheetOpen, setAddSheetOpen] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!backHandlerRef) return;
    backHandlerRef.current = () => {
      if (confirmDeleteOpen) {
        setConfirmDeleteOpen(false);
        return true;
      }
      if (addSheetOpen) {
        setAddSheetOpen(false);
        return true;
      }
      if (managing) {
        setManaging(false);
        setSelectedIds(new Set());
        return true;
      }
      return false;
    };
    return () => {
      backHandlerRef.current = null;
    };
  }, [backHandlerRef, confirmDeleteOpen, addSheetOpen, managing]);

  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const validIds = new Set(books.filter((b) => b.id !== DEMO_BOOK_ID).map((b) => b.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [books]);

  const heroBook = useMemo(() => {
    if (books.length === 0) return null;
    return books.find((b) => b.id === activeBookId) ?? books[0];
  }, [books, activeBookId]);

  const deletableBooks = useMemo(
    () => books.filter((b) => b.id !== DEMO_BOOK_ID),
    [books],
  );

  const allDeletableSelected =
    deletableBooks.length > 0 && deletableBooks.every((b) => selectedIds.has(b.id));

  const triggerFilePicker = () => {
    if (importing) return;
    fileInputRef.current?.click();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImporting(true);
    try {
      const imported = await importLocalBrowserFile(file, { autoOpen: false });
      if (imported && mountedRef.current) {
        onOpenBook(imported.id);
      }
    } finally {
      if (mountedRef.current) {
        setImporting(false);
      }
    }
  };

  const toggleManaging = () => {
    if (deleting) return;
    setConfirmDeleteOpen(false);
    setManaging((prev) => {
      if (prev) {
        setSelectedIds(new Set());
      }
      return !prev;
    });
  };

  const toggleSelect = (bookId: string) => {
    if (bookId === DEMO_BOOK_ID || deleting) return;
    setConfirmDeleteOpen(false);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(bookId)) {
        next.delete(bookId);
      } else {
        next.add(bookId);
      }
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (deleting || deletableBooks.length === 0) return;
    setConfirmDeleteOpen(false);
    if (allDeletableSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(deletableBooks.map((b) => b.id)));
    }
  };

  const handleRequestDeleteSelected = () => {
    if (deleting || selectedIds.size === 0) return;
    setConfirmDeleteOpen(true);
  };

  const handleConfirmDeleteSelected = async () => {
    if (deleting) return;
    const ids = Array.from(selectedIds).filter((id) => id !== DEMO_BOOK_ID);
    setConfirmDeleteOpen(false);
    if (ids.length === 0) return;
    setDeleting(true);
    try {
      const failed = await deleteBooks(ids);
      if (!mountedRef.current) return;
      if (failed.length === 0) {
        setSelectedIds(new Set());
        setManaging(false);
      } else {
        setSelectedIds(new Set(failed));
      }
    } finally {
      if (mountedRef.current) {
        setDeleting(false);
      }
    }
  };

  const handleBookTap = (book: BookMeta) => {
    if (managing) {
      toggleSelect(book.id);
    } else {
      onOpenBook(book.id);
    }
  };

  const heroProgress = heroBook ? computeBookProgressPct(heroBook) : null;
  const heroMemoryCount = heroBook ? (memoryCountsByBook[heroBook.id] ?? 0) : 0;
  const heroChapterDisplay =
    heroBook && heroProgress
      ? heroBook.totalChapters > 0
        ? `第 ${heroProgress.safeChapter + 1} / ${heroBook.totalChapters} 章`
        : '暂无章节'
      : '';

  return (
    <div
      className="h-full w-full overflow-y-auto overflow-x-hidden no-scrollbar"
      style={{ backgroundColor: c.bg, color: c.text }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept=".txt,.epub,text/plain,application/epub+zip"
        className="hidden"
        onChange={handleFileChange}
      />

      {/* Sticky Top Header */}
      <header
        className="sticky top-0 z-20 safe-pt border-b backdrop-blur-md"
        style={{
          backgroundColor: isDark ? 'rgba(18, 19, 22, 0.94)' : 'rgba(247, 247, 248, 0.94)',
          borderColor: c.border,
        }}
      >
        <div className="h-[52px] px-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <h1 className="text-[20px] font-bold tracking-tight shrink-0">书架</h1>
            <span
              className="text-[11px] font-medium px-2 py-0.5 rounded-full shrink-0"
              style={{
                backgroundColor: c.input,
                color: c.secondary,
              }}
            >
              {books.length} 本
            </span>
          </div>

          <div className="flex items-center gap-0.5 shrink-0">
            {!managing && (
              <>
                <button
                  type="button"
                  onClick={() => onGoDiscover('search')}
                  className="min-w-[40px] min-h-[40px] rounded-full flex items-center justify-center active:scale-95 transition-transform"
                  style={{ color: c.text }}
                  aria-label="搜索小说"
                >
                  <Search className="w-[19px] h-[19px]" />
                </button>
                <button
                  type="button"
                  onClick={triggerFilePicker}
                  disabled={importing}
                  className="min-w-[40px] min-h-[40px] rounded-full flex items-center justify-center active:scale-95 transition-transform disabled:opacity-50"
                  style={{ color: c.text }}
                  aria-label="导入本地 TXT 或 EPUB"
                >
                  {importing ? (
                    <Loader2 className="w-[19px] h-[19px] animate-spin" style={{ color: c.accent }} />
                  ) : (
                    <Upload className="w-[19px] h-[19px]" />
                  )}
                </button>
              </>
            )}

            <button
              type="button"
              onClick={toggleManaging}
              disabled={books.length === 0 || deleting}
              className="min-h-[40px] px-2.5 rounded-full text-[14px] font-medium flex items-center justify-center active:opacity-70 transition-opacity disabled:opacity-40"
              style={{ color: managing ? c.accent : c.secondary }}
            >
              {managing ? '完成' : '管理'}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <div
        className="px-4 pt-4"
        style={{
          paddingBottom: managing
            ? 'calc(9.5rem + env(safe-area-inset-bottom, 0px))'
            : 'calc(5.25rem + env(safe-area-inset-bottom, 0px))',
        }}
      >
        {/* Continue Reading Hero Card */}
        {heroBook && heroProgress && !managing && (
          <section className="mb-5">
            <button
              type="button"
              onClick={() => onOpenBook(heroBook.id)}
              className="w-full text-left rounded-2xl border p-3.5 shadow-sm active:scale-[0.99] transition-transform"
              style={{
                backgroundColor: c.card,
                borderColor: c.border,
              }}
            >
              <div className="flex items-center justify-between mb-2.5">
                <span
                  className="inline-flex items-center gap-1 text-[11px] font-semibold"
                  style={{ color: c.accent }}
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  继续阅读
                </span>
                <span className="text-[11px]" style={{ color: c.muted }}>
                  {heroProgress.started ? `已读 ${heroProgress.pct}%` : '未开始'}
                </span>
              </div>

              <div className="flex items-stretch gap-3.5 min-w-0">
                <BookCover
                  size="lg"
                  title={heroBook.title}
                  author={heroBook.author}
                  kind={heroBook.kind}
                  progressPct={heroProgress.barPct}
                />

                <div className="flex-1 min-w-0 flex flex-col justify-between py-0.5">
                  <div className="min-w-0">
                    <h2
                      className="text-[15px] font-semibold leading-snug line-clamp-2"
                      style={{ color: c.text }}
                    >
                      {heroBook.title}
                    </h2>
                    <div className="mt-1.5 flex items-center gap-1.5 min-w-0 flex-wrap">
                      <span
                        className="text-[12px] truncate max-w-[120px]"
                        style={{ color: c.secondary }}
                      >
                        {heroBook.author || '未知作者'}
                      </span>
                      <span
                        className="text-[10px] px-1.5 py-0.5 rounded font-medium truncate max-w-[120px]"
                        style={{
                          backgroundColor: c.accentSoft,
                          color: c.accent,
                        }}
                      >
                        {getSourceBadge(heroBook)}
                      </span>
                    </div>
                  </div>

                  <div className="mt-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2 min-w-0">
                      <span className="text-[11px] truncate min-w-0" style={{ color: c.muted }}>
                        {heroChapterDisplay}
                      </span>
                      {heroMemoryCount > 0 && (
                        <span
                          className="inline-flex items-center gap-0.5 text-[10px] font-medium px-1.5 py-0.5 rounded-full shrink-0 whitespace-nowrap"
                          style={{
                            backgroundColor: c.accentSoft,
                            color: c.accent,
                          }}
                          title={`已沉淀 ${heroMemoryCount} 章 AI 记忆`}
                        >
                          <Sparkles className="w-2.5 h-2.5 shrink-0" />
                          <span>已记忆 {heroMemoryCount} 章</span>
                        </span>
                      )}
                    </div>
                    <div
                      className="w-full h-1.5 rounded-full overflow-hidden"
                      style={{ backgroundColor: c.input }}
                    >
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${heroProgress.barPct}%`,
                          backgroundColor: c.accent,
                        }}
                      />
                    </div>
                    <div className="flex justify-end pt-0.5">
                      <span
                        className="inline-flex items-center justify-center min-h-[34px] px-4 rounded-full text-[12px] font-semibold text-white shadow-sm"
                        style={{ backgroundColor: c.accent }}
                      >
                        继续阅读
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </button>
          </section>
        )}

        {/* Section Title */}
        {(books.length > 0 || managing) && (
          <div className="flex items-center justify-between mb-3">
            <span className="text-[13px] font-semibold" style={{ color: c.secondary }}>
              {managing ? `选择要移除的书籍（已选 ${selectedIds.size}）` : '全部藏书'}
            </span>
            {managing && deletableBooks.length === 0 && (
              <span className="text-[11px]" style={{ color: c.muted }}>
                内置书籍不可删除
              </span>
            )}
          </div>
        )}

        {/* 3-Column Book Grid */}
        <div className="grid grid-cols-3 gap-x-3 gap-y-4">
          {books.map((book) => {
            const progress = computeBookProgressPct(book);
            const memoryCount = memoryCountsByBook[book.id] ?? 0;
            const isDemo = book.id === DEMO_BOOK_ID;
            const isSelected = selectedIds.has(book.id);

            return (
              <button
                key={book.id}
                type="button"
                onClick={() => handleBookTap(book)}
                disabled={managing && isDemo}
                className={`w-full min-w-0 text-left flex flex-col focus:outline-none active:scale-[0.97] transition-transform ${
                  managing && isDemo ? 'opacity-70 active:scale-100' : ''
                }`}
              >
                <div className="relative w-full">
                  <BookCover
                    size="md"
                    title={book.title}
                    author={book.author}
                    kind={book.kind}
                    progressPct={progress.barPct}
                  />

                  {managing && (
                    <div
                      className="absolute inset-0 rounded-lg transition-colors pointer-events-none"
                      style={{
                        backgroundColor: isSelected
                          ? 'rgba(0, 0, 0, 0.22)'
                          : 'transparent',
                        boxShadow: isSelected ? `0 0 0 2px ${c.accent}` : 'none',
                      }}
                    >
                      {isDemo ? (
                        <span
                          className="absolute top-1.5 right-1.5 text-[10px] font-medium px-1.5 py-0.5 rounded-full text-white"
                          style={{ backgroundColor: 'rgba(0,0,0,0.58)' }}
                        >
                          内置
                        </span>
                      ) : (
                        <span
                          className="absolute top-1.5 right-1.5 w-6 h-6 rounded-full flex items-center justify-center border-2 transition-colors shadow-sm"
                          style={{
                            backgroundColor: isSelected ? c.accent : 'rgba(0,0,0,0.38)',
                            borderColor: isSelected ? c.accent : 'rgba(255,255,255,0.88)',
                          }}
                        >
                          {isSelected && <Check className="w-3.5 h-3.5 text-white stroke-[3]" />}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                <div
                  className="mt-1.5 text-[12.5px] font-medium leading-[1.35] line-clamp-2 min-h-[2.7em]"
                  style={{ color: c.text }}
                >
                  {book.title}
                </div>
                <div className="mt-0.5 flex items-center justify-between gap-1 min-w-0">
                  <span className="text-[11px] truncate min-w-0" style={{ color: c.muted }}>
                    {progress.started ? `已读 ${progress.pct}%` : '未开始'}
                  </span>
                  {memoryCount > 0 && (
                    <span
                      className="inline-flex items-center gap-0.5 text-[10px] font-medium shrink-0 whitespace-nowrap"
                      style={{ color: c.accent }}
                      title={`已沉淀 ${memoryCount} 章 AI 记忆`}
                    >
                      <Sparkles className="w-2.5 h-2.5 shrink-0" />
                      <span>{memoryCount}</span>
                    </span>
                  )}
                </div>
              </button>
            );
          })}

          {/* Trailing Add Book Dashed Card */}
          {!managing && (
            <button
              type="button"
              onClick={() => setAddSheetOpen(true)}
              className="w-full min-w-0 flex flex-col text-left active:scale-[0.97] transition-transform"
              aria-label="添加书籍"
            >
              <div
                className="w-full aspect-[3/4] rounded-lg border-2 border-dashed flex flex-col items-center justify-center gap-1.5"
                style={{
                  borderColor: c.border,
                  backgroundColor: isDark ? 'rgba(255,255,255,0.02)' : 'rgba(0,0,0,0.015)',
                  color: c.muted,
                }}
              >
                <div
                  className="w-9 h-9 rounded-full flex items-center justify-center"
                  style={{ backgroundColor: c.input, color: c.secondary }}
                >
                  <Plus className="w-5 h-5" />
                </div>
                <span className="text-[11px] font-medium" style={{ color: c.secondary }}>
                  添加书籍
                </span>
              </div>
              <div className="mt-1.5 text-[12.5px] leading-[1.35] opacity-0 select-none">
                添加
              </div>
            </button>
          )}
        </div>

        {/* Empty shelf hint when no books exist */}
        {books.length === 0 && (
          <div
            className="mt-4 rounded-2xl border p-5 text-center"
            style={{ backgroundColor: c.card, borderColor: c.border }}
          >
            <p className="text-[14px] font-medium" style={{ color: c.text }}>
              书架还是空的
            </p>
            <p className="text-[12px] mt-1" style={{ color: c.muted }}>
              点击上方“添加书籍”，通过书源搜书、URL 直连或本地导入开始阅读
            </p>
          </div>
        )}
      </div>

      {/* Inline Batch Delete Confirmation Banner */}
      {managing && confirmDeleteOpen && (
        <div
          role="alertdialog"
          aria-label="确认删除所选书籍"
          className="fixed left-3 right-3 z-40 rounded-2xl border p-3.5 shadow-xl space-y-2.5"
          style={{
            bottom: 'calc(7.5rem + env(safe-area-inset-bottom, 0px))',
            backgroundColor: c.card,
            borderColor: '#E53935',
            color: c.text,
          }}
        >
          <p className="text-[13px] font-medium leading-snug">
            确认删除所选 {selectedIds.size} 本书？将同时清除阅读缓存、书签与进度（无其他引用时本地导入副本也会被移除）。
          </p>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmDeleteOpen(false)}
              disabled={deleting}
              className="min-h-[36px] px-3.5 rounded-full text-[13px] font-medium active:opacity-70"
              style={{ backgroundColor: c.input, color: c.text }}
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmDeleteSelected()}
              disabled={deleting || selectedIds.size === 0}
              className="min-h-[36px] px-4 rounded-full text-[13px] font-semibold text-white active:opacity-85 disabled:opacity-40"
              style={{ backgroundColor: '#E53935' }}
            >
              确认删除
            </button>
          </div>
        </div>
      )}

      {/* Manage Mode Sticky Bottom Action Bar */}
      {managing && (
        <div
          className="fixed left-0 right-0 z-30 border-t px-4 py-2.5 flex items-center justify-between gap-3 backdrop-blur-md"
          style={{
            bottom: 'calc(3.5rem + env(safe-area-inset-bottom, 0px))',
            backgroundColor: isDark ? 'rgba(28, 30, 35, 0.96)' : 'rgba(255, 255, 255, 0.96)',
            borderColor: c.border,
          }}
        >
          <button
            type="button"
            onClick={toggleSelectAll}
            disabled={deletableBooks.length === 0 || deleting}
            className="min-h-[40px] px-3 rounded-full text-[13px] font-medium flex items-center gap-1.5 active:opacity-70 disabled:opacity-40"
            style={{
              backgroundColor: c.input,
              color: c.text,
            }}
          >
            {allDeletableSelected ? '取消全选' : '全选'}
          </button>

          <button
            type="button"
            onClick={handleRequestDeleteSelected}
            disabled={selectedIds.size === 0 || deleting}
            className="min-h-[40px] px-5 rounded-full text-[13px] font-semibold text-white flex items-center gap-1.5 active:scale-[0.98] transition-transform disabled:opacity-40"
            style={{
              backgroundColor: selectedIds.size > 0 ? '#E53935' : c.muted,
            }}
          >
            {deleting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Trash2 className="w-4 h-4" />
            )}
            删除所选 ({selectedIds.size})
          </button>
        </div>
      )}

      {/* Quick Add Book Bottom Sheet */}
      <MobileSheet
        open={addSheetOpen}
        onClose={() => setAddSheetOpen(false)}
        title="添加书籍"
        surfaceBg={c.card}
        textColor={c.text}
        borderColor={c.border}
      >
        <div className="p-3 space-y-1.5 pb-5">
          {[
            {
              key: 'search',
              icon: <Globe className="w-5 h-5" />,
              title: '书源搜索小说',
              desc: '多书源并发搜索，一键加入并开始阅读',
              iconBg: c.accentSoft,
              iconColor: c.accent,
              action: () => {
                setAddSheetOpen(false);
                onGoDiscover('search');
              },
            },
            {
              key: 'smart-url',
              icon: <Link2 className="w-5 h-5" />,
              title: 'URL 智能直连',
              desc: '粘贴任意小说目录页链接，自动提取净化',
              iconBg: isDark ? 'rgba(56, 189, 248, 0.16)' : 'rgba(14, 165, 233, 0.12)',
              iconColor: isDark ? '#38BDF8' : '#0284C7',
              action: () => {
                setAddSheetOpen(false);
                onGoDiscover('smart-url');
              },
            },
            {
              key: 'import',
              icon: <Upload className="w-5 h-5" />,
              title: '导入本地 TXT / EPUB',
              desc: '从手机存储导入电子书，自动防乱码分章',
              iconBg: isDark ? 'rgba(52, 211, 153, 0.16)' : 'rgba(16, 185, 129, 0.12)',
              iconColor: isDark ? '#34D399' : '#059669',
              action: () => {
                triggerFilePicker();
                setAddSheetOpen(false);
              },
            },
            {
              key: 'legado',
              icon: <Wifi className="w-5 h-5" />,
              title: 'Legado 局域网同步',
              desc: '连接开源阅读 App，一键拉取书架进度',
              iconBg: isDark ? 'rgba(167, 139, 250, 0.16)' : 'rgba(139, 92, 246, 0.12)',
              iconColor: isDark ? '#A78BFA' : '#7C3AED',
              action: () => {
                setAddSheetOpen(false);
                onGoDiscover('legado');
              },
            },
          ].map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={item.action}
              className="w-full min-h-[60px] px-3 py-2.5 rounded-xl flex items-center gap-3 text-left transition-colors active:opacity-75"
              style={{
                backgroundColor: isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.02)',
              }}
            >
              <span
                className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                style={{ backgroundColor: item.iconBg, color: item.iconColor }}
              >
                {item.icon}
              </span>
              <div className="flex-1 min-w-0">
                <div className="text-[14px] font-semibold" style={{ color: c.text }}>
                  {item.title}
                </div>
                <div className="text-[12px] truncate mt-0.5" style={{ color: c.muted }}>
                  {item.desc}
                </div>
              </div>
              <ChevronRight className="w-4 h-4 shrink-0" style={{ color: c.muted }} />
            </button>
          ))}
        </div>
      </MobileSheet>
    </div>
  );
};
