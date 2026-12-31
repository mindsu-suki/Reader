import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookPlus,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Compass,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  Server,
  SlidersHorizontal,
  Sparkles,
  Wifi,
  X,
} from 'lucide-react';
import { api, isTauriRuntime } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';
import { AiBookRecommendation, LegadoShelfItem, SearchResultItem } from '../../types/reader';
import { isAiConfigured } from '../../utils/aiHelpers';
import { BookCover } from '../components/BookCover';
import { getAppChromeColors } from '../mobileThemes';

export type DiscoverSubTab = 'search' | 'smart-url' | 'legado';

export interface MobileDiscoverViewProps {
  isDark: boolean;
  initialSubTab?: DiscoverSubTab;
  onSubTabChange?: (tab: DiscoverSubTab) => void;
  onOpenBook: (bookId: string) => void;
  onGoSources: () => void;
}

const SUB_TABS: { id: DiscoverSubTab; label: string }[] = [
  { id: 'search', label: '书源搜书' },
  { id: 'smart-url', label: 'URL 直连' },
  { id: 'legado', label: 'Legado 同步' },
];

const HOT_SEARCHES = ['诡秘之主', '凡人修仙传', '大奉打更人', '道诡异仙', '剑来', '深空彼岸'];

function validateHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function normalizeLegadoUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed);
  const candidate = hasScheme ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    const normalizedPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${normalizedPath}`;
  } catch {
    return null;
  }
}

export const MobileDiscoverView: React.FC<MobileDiscoverViewProps> = ({
  isDark,
  initialSubTab,
  onSubTabChange,
  onOpenBook,
  onGoSources,
}) => {
  const c = getAppChromeColors(isDark);

  const sources = useReaderStore((s) => s.sources);
  const settings = useReaderStore((s) => s.settings);
  const updateSettings = useReaderStore((s) => s.updateSettings);
  const addOnlineBookToShelf = useReaderStore((s) => s.addOnlineBookToShelf);
  const addSmartUrlBookToShelf = useReaderStore((s) => s.addSmartUrlBookToShelf);
  const upsertBookFromExternal = useReaderStore((s) => s.upsertBookFromExternal);
  const notify = useReaderStore((s) => s.notify);

  const [activeTab, setActiveTab] = useState<DiscoverSubTab>(initialSubTab ?? 'search');
  const mountedRef = useRef(true);
  const searchSeqRef = useRef(0);
  const aiRecSeqRef = useRef(0);
  const legadoSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      searchSeqRef.current += 1;
      aiRecSeqRef.current += 1;
      legadoSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (initialSubTab) {
      setActiveTab(initialSubTab);
    }
  }, [initialSubTab]);

  const switchSubTab = (next: DiscoverSubTab) => {
    setActiveTab(next);
    onSubTabChange?.(next);
  };

  // --- Search tab state ---
  const enabledSources = useMemo(() => sources.filter((s) => s.enabled), [sources]);
  const [keyword, setKeyword] = useState('');
  const [selectedSourceId, setSelectedSourceId] = useState('');
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [addingUrls, setAddingUrls] = useState<Set<string>>(() => new Set());

  const effectiveSourceId = useMemo(() => {
    if (!selectedSourceId) return '';
    return enabledSources.some((s) => s.id === selectedSourceId) ? selectedSourceId : '';
  }, [enabledSources, selectedSourceId]);

  const runSearch = async (rawQuery: string, sourceId?: string) => {
    const q = rawQuery.trim();
    if (!q) {
      notify('请输入书名或作者关键词', 'info');
      return;
    }
    if (enabledSources.length === 0) {
      notify('请先启用至少一个书源', 'info');
      return;
    }
    const seq = ++searchSeqRef.current;
    setSearching(true);
    setHasSearched(true);
    setSearchError(null);
    try {
      const items = await api.searchOnlineBooks(q, sourceId ? sourceId : undefined);
      if (!mountedRef.current || seq !== searchSeqRef.current) return;
      setResults(items);
    } catch (err) {
      if (!mountedRef.current || seq !== searchSeqRef.current) return;
      setResults([]);
      setSearchError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current && seq === searchSeqRef.current) {
        setSearching(false);
      }
    }
  };

  // --- AI Recommendations state ---
  const [aiRecs, setAiRecs] = useState<AiBookRecommendation[]>([]);
  const [aiRecLoading, setAiRecLoading] = useState(false);
  const [aiRecError, setAiRecError] = useState<string | null>(null);
  const [aiRecExpandedWithResults, setAiRecExpandedWithResults] = useState(false);
  const aiReady = useMemo(() => isAiConfigured(settings), [settings]);

  const handleFetchAiRecs = async () => {
    if (aiRecLoading) return;
    if (isTauriRuntime() && !aiReady) {
      setAiRecError('尚未配置 AI 网关，请先前往「我的 → AI 伴读与网关设置」完成配置。');
      return;
    }
    const seq = ++aiRecSeqRef.current;
    setAiRecLoading(true);
    setAiRecError(null);
    setAiRecExpandedWithResults(true);
    try {
      const res = await api.aiRecommendBooks();
      if (!mountedRef.current || seq !== aiRecSeqRef.current) return;
      setAiRecs(res.recommendations);
      void useReaderStore.getState().refreshAiUsage();
      if (res.recommendations.length === 0) {
        setAiRecError('暂时没有生成合适的推荐，请稍后再试。');
      }
    } catch (err) {
      if (!mountedRef.current || seq !== aiRecSeqRef.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      setAiRecError(msg);
    } finally {
      if (mountedRef.current && seq === aiRecSeqRef.current) {
        setAiRecLoading(false);
      }
    }
  };

  const handleTapRecommendation = (rec: AiBookRecommendation) => {
    if (searching) return;
    const title = rec.title.trim();
    if (!title) return;
    setKeyword(title);
    setAiRecExpandedWithResults(false);
    void runSearch(title, effectiveSourceId);
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    void runSearch(keyword, effectiveSourceId);
  };

  const handleHotSearch = (term: string) => {
    setKeyword(term);
    void runSearch(term, effectiveSourceId);
  };

  const handleAddOnlineBook = async (item: SearchResultItem) => {
    if (addingUrls.has(item.bookUrl)) return;
    setAddingUrls((prev) => new Set(prev).add(item.bookUrl));
    try {
      const book = await addOnlineBookToShelf(
        {
          sourceId: item.sourceId,
          title: item.title,
          author: item.author,
          bookUrl: item.bookUrl,
        },
        { autoOpen: false },
      );
      if (mountedRef.current) {
        onOpenBook(book.id);
      }
    } catch {
      // Store already surfaces error toast
    } finally {
      if (mountedRef.current) {
        setAddingUrls((prev) => {
          const next = new Set(prev);
          next.delete(item.bookUrl);
          return next;
        });
      }
    }
  };

  // --- Smart URL tab state ---
  const [smartUrl, setSmartUrl] = useState('');
  const [smartError, setSmartError] = useState<string | null>(null);
  const [smartLoading, setSmartLoading] = useState(false);

  const handleSmartUrlSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (smartLoading) return;
    const valid = validateHttpUrl(smartUrl);
    if (!valid) {
      setSmartError('请输入以 http:// 或 https:// 开头的有效小说目录页链接');
      return;
    }
    setSmartError(null);
    setSmartLoading(true);
    try {
      const book = await addSmartUrlBookToShelf(valid, { autoOpen: false });
      if (mountedRef.current) {
        onOpenBook(book.id);
      }
    } catch (err) {
      if (mountedRef.current) {
        setSmartError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current) {
        setSmartLoading(false);
      }
    }
  };

  // --- Legado sync tab state ---
  const [legadoUrlInput, setLegadoUrlInput] = useState(settings.legadoServerUrl || '');
  const legadoDirtyRef = useRef(false);
  const [fetchedServerUrl, setFetchedServerUrl] = useState('');
  const [legadoItems, setLegadoItems] = useState<LegadoShelfItem[]>([]);
  const [legadoLoading, setLegadoLoading] = useState(false);
  const [legadoFetched, setLegadoFetched] = useState(false);
  const [legadoError, setLegadoError] = useState<string | null>(null);
  const [syncingUrls, setSyncingUrls] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!legadoDirtyRef.current && settings.legadoServerUrl) {
      setLegadoUrlInput(settings.legadoServerUrl);
    }
  }, [settings.legadoServerUrl]);

  const handleLegadoFetch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (legadoLoading) return;
    const normalized = normalizeLegadoUrl(legadoUrlInput);
    if (!normalized) {
      setLegadoError('请输入有效的局域网地址（例如 192.168.1.100:1122）');
      return;
    }
    const seq = ++legadoSeqRef.current;
    setLegadoError(null);
    setLegadoLoading(true);
    try {
      const items = await api.legadoListShelf(normalized);
      if (!mountedRef.current || seq !== legadoSeqRef.current) return;
      setLegadoItems(items);
      setFetchedServerUrl(normalized);
      if (!legadoDirtyRef.current) {
        setLegadoUrlInput(normalized);
        legadoDirtyRef.current = false;
      }
      setLegadoFetched(true);
      void updateSettings({ legadoServerUrl: normalized });
      notify(`已拉取 ${items.length} 本 Legado 书架书籍`, 'success');
    } catch (err) {
      if (!mountedRef.current || seq !== legadoSeqRef.current) return;
      setLegadoFetched(false);
      setLegadoItems([]);
      setLegadoError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current && seq === legadoSeqRef.current) {
        setLegadoLoading(false);
      }
    }
  };

  const handleLegadoSyncBook = async (item: LegadoShelfItem) => {
    if (!fetchedServerUrl || syncingUrls.has(item.bookUrl)) return;
    setSyncingUrls((prev) => new Set(prev).add(item.bookUrl));
    try {
      const book = await api.legadoAddBook(fetchedServerUrl, item);
      await upsertBookFromExternal(book, { autoOpen: false });
      if (mountedRef.current) {
        notify(`已同步《${book.title}》`, 'success');
        onOpenBook(book.id);
      }
    } catch (err) {
      if (mountedRef.current) {
        notify(`同步失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
      }
    } finally {
      if (mountedRef.current) {
        setSyncingUrls((prev) => {
          const next = new Set(prev);
          next.delete(item.bookUrl);
          return next;
        });
      }
    }
  };

  return (
    <div
      className="h-full w-full overflow-y-auto overflow-x-hidden no-scrollbar"
      style={{ backgroundColor: c.bg, color: c.text }}
    >
      {/* Sticky Top Segmented Header */}
      <header
        className="sticky top-0 z-20 safe-pt border-b backdrop-blur-md"
        style={{
          backgroundColor: isDark ? 'rgba(18, 19, 22, 0.94)' : 'rgba(247, 247, 248, 0.94)',
          borderColor: c.border,
        }}
      >
        <div className="px-4 py-2.5">
          <div
            className="grid grid-cols-3 p-1 rounded-full gap-1"
            style={{ backgroundColor: c.input }}
            role="tablist"
            aria-label="发现功能切换"
          >
            {SUB_TABS.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => switchSubTab(tab.id)}
                  className="min-h-[40px] rounded-full text-[13px] font-semibold transition-all whitespace-nowrap px-1"
                  style={{
                    backgroundColor: active ? c.card : 'transparent',
                    color: active ? c.accent : c.secondary,
                    boxShadow: active
                      ? isDark
                        ? '0 1px 4px rgba(0,0,0,0.35)'
                        : '0 1px 4px rgba(0,0,0,0.08)'
                      : 'none',
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <div
        className="px-4 pt-4"
        style={{ paddingBottom: 'calc(5.25rem + env(safe-area-inset-bottom, 0px))' }}
      >
        {/* ================= 书源搜书 ================= */}
        {activeTab === 'search' && (
          <div className="space-y-4">
            {/* Search Form */}
            <form onSubmit={handleSearchSubmit} className="space-y-2.5">
              <div
                className="flex items-center gap-2 pl-3.5 pr-1.5 py-1.5 rounded-full border"
                style={{
                  backgroundColor: c.card,
                  borderColor: c.border,
                }}
              >
                <Search className="w-[18px] h-[18px] shrink-0" style={{ color: c.muted }} />
                <input
                  type="search"
                  enterKeyHint="search"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="搜索书名或作者..."
                  className="flex-1 min-w-0 bg-transparent text-[14px] outline-none py-1.5 [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-decoration]:hidden"
                  style={{ color: c.text }}
                />
                {keyword.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setKeyword('');
                      if (searching) {
                        searchSeqRef.current += 1;
                        setSearching(false);
                      }
                    }}
                    className="min-w-[36px] min-h-[36px] rounded-full flex items-center justify-center shrink-0 active:opacity-70"
                    style={{ color: c.muted }}
                    aria-label="清空搜索"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
                <button
                  type="submit"
                  disabled={!keyword.trim()}
                  className="min-h-[36px] px-4 rounded-full text-[13px] font-semibold text-white shrink-0 flex items-center justify-center gap-1 active:scale-95 transition-transform disabled:opacity-60"
                  style={{ backgroundColor: c.accent }}
                >
                  {searching ? <Loader2 className="w-4 h-4 animate-spin" /> : '搜索'}
                </button>
              </div>

              {/* Compact Source Filter Row */}
              <div className="flex items-center gap-2 min-w-0">
                <select
                  value={effectiveSourceId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSelectedSourceId(nextId);
                    if (hasSearched && keyword.trim()) void runSearch(keyword, nextId);
                  }}
                  className="flex-1 min-w-0 min-h-[40px] px-3 rounded-xl border text-[12.5px] font-medium outline-none truncate"
                  style={{
                    backgroundColor: c.card,
                    borderColor: c.border,
                    color: c.text,
                  }}
                  aria-label="选择搜索书源"
                >
                  <option value="">全部启用书源 ({enabledSources.length})</option>
                  {enabledSources.map((src) => (
                    <option key={src.id} value={src.id}>
                      {src.name}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={onGoSources}
                  className="min-h-[40px] px-3 rounded-xl border text-[12.5px] font-medium inline-flex items-center gap-1 shrink-0 active:opacity-75"
                  style={{
                    backgroundColor: c.accentSoft,
                    borderColor: 'transparent',
                    color: c.accent,
                  }}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  管理书源
                </button>
              </div>
            </form>

            {/* No Enabled Sources Banner */}
            {enabledSources.length === 0 && (
              <div
                className="rounded-xl border p-3.5 flex items-center gap-3"
                style={{ backgroundColor: c.card, borderColor: c.border }}
              >
                <AlertCircle className="w-5 h-5 shrink-0" style={{ color: c.accent }} />
                <div className="flex-1 min-w-0 text-[12.5px]" style={{ color: c.secondary }}>
                  当前没有启用的书源，搜索可能无结果。
                </div>
                <button
                  type="button"
                  onClick={onGoSources}
                  className="min-h-[36px] px-3 rounded-full text-[12px] font-semibold text-white shrink-0"
                  style={{ backgroundColor: c.accent }}
                >
                  去启用
                </button>
              </div>
            )}

            {/* AI 猜我喜欢 */}
            {(() => {
              const showCompact = results.length > 0 || searching;
              const isExpanded = !showCompact || aiRecExpandedWithResults;
              return (
                <section
                  className="rounded-2xl border p-3.5 space-y-3 min-w-0"
                  style={{ backgroundColor: c.card, borderColor: c.border }}
                >
                  <div className="flex items-start justify-between gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() => {
                        if (showCompact) setAiRecExpandedWithResults((v) => !v);
                      }}
                      className={`min-w-0 flex-1 text-left ${showCompact ? 'cursor-pointer' : 'cursor-default'}`}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Sparkles className="w-4 h-4 shrink-0" style={{ color: c.accent }} />
                        <h2
                          className="text-[13.5px] font-semibold truncate"
                          style={{ color: c.text }}
                        >
                          AI 猜我喜欢
                        </h2>
                        {showCompact &&
                          (aiRecExpandedWithResults ? (
                            <ChevronUp className="w-3.5 h-3.5 shrink-0" style={{ color: c.muted }} />
                          ) : (
                            <ChevronDown
                              className="w-3.5 h-3.5 shrink-0"
                              style={{ color: c.muted }}
                            />
                          ))}
                      </div>
                      <p className="text-[11px] mt-0.5 truncate" style={{ color: c.muted }}>
                        仅基于书架书名偏好推荐（&lt; 500 Token）
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleFetchAiRecs()}
                      disabled={aiRecLoading}
                      className="min-h-[34px] px-3 rounded-full text-[12px] font-semibold shrink-0 whitespace-nowrap inline-flex items-center gap-1 active:scale-95 transition-transform disabled:opacity-55"
                      style={{
                        backgroundColor: c.accentSoft,
                        color: c.accent,
                      }}
                    >
                      {aiRecLoading ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span>{aiRecs.length > 0 ? '换一批' : '猜我喜欢'}</span>
                    </button>
                  </div>

                  {isExpanded && (
                    <>
                      {aiRecError && (
                        <div
                          className="rounded-xl px-3 py-2 text-[12px] flex items-start gap-1.5 break-words"
                          style={{
                            backgroundColor: 'rgba(239, 68, 68, 0.1)',
                            color: '#EF4444',
                          }}
                        >
                          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                          <span className="min-w-0 flex-1">{aiRecError}</span>
                        </div>
                      )}

                      {aiRecLoading && aiRecs.length === 0 && (
                        <div
                          className="rounded-xl py-5 px-3 flex items-center justify-center gap-2 text-[12.5px]"
                          style={{ backgroundColor: c.input, color: c.secondary }}
                        >
                          <Loader2
                            className="w-4 h-4 animate-spin shrink-0"
                            style={{ color: c.accent }}
                          />
                          <span>正在结合你的书架偏好精选书单…</span>
                        </div>
                      )}

                      {aiRecs.length > 0 && (
                        <div className="space-y-2">
                          {aiRecs.map((rec, idx) => (
                            <button
                              key={`${rec.title}-${rec.author}-${idx}`}
                              type="button"
                              onClick={() => handleTapRecommendation(rec)}
                              className="w-full text-left rounded-xl border p-3 space-y-1.5 min-w-0 active:scale-[0.99] transition-transform"
                              style={{ backgroundColor: c.input, borderColor: c.border }}
                            >
                              <div className="flex items-center justify-between gap-2 min-w-0">
                                <span
                                  className="text-[13.5px] font-semibold truncate min-w-0"
                                  style={{ color: c.text }}
                                >
                                  {rec.title}
                                </span>
                                {rec.author && (
                                  <span
                                    className="text-[11.5px] truncate max-w-[96px] shrink-0"
                                    style={{ color: c.secondary }}
                                  >
                                    {rec.author}
                                  </span>
                                )}
                              </div>

                              {rec.tags.length > 0 && (
                                <div className="flex flex-wrap gap-1">
                                  {rec.tags.slice(0, 4).map((tag, tagIdx) => (
                                    <span
                                      key={`${tag}-${tagIdx}`}
                                      className="text-[10px] font-medium px-1.5 py-0.5 rounded"
                                      style={{
                                        backgroundColor: c.accentSoft,
                                        color: c.accent,
                                      }}
                                    >
                                      {tag}
                                    </span>
                                  ))}
                                </div>
                              )}

                              {rec.reason && (
                                <p
                                  className="text-[11.5px] leading-snug line-clamp-2 break-words"
                                  style={{ color: c.secondary }}
                                >
                                  {rec.reason}
                                </p>
                              )}
                            </button>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </section>
              );
            })()}

            {/* Hot Searches (when results empty) */}
            {results.length === 0 && !searching && (
              <section
                className="rounded-2xl border p-4"
                style={{ backgroundColor: c.card, borderColor: c.border }}
              >
                <div className="flex items-center gap-1.5 mb-3">
                  <Sparkles className="w-4 h-4" style={{ color: c.accent }} />
                  <h2 className="text-[13px] font-semibold" style={{ color: c.text }}>
                    热门搜索
                  </h2>
                </div>
                <div className="flex flex-wrap gap-2">
                  {HOT_SEARCHES.map((term) => (
                    <button
                      key={term}
                      type="button"
                      onClick={() => handleHotSearch(term)}
                      className="min-h-[40px] px-3.5 rounded-full text-[13px] font-medium active:scale-95 transition-transform"
                      style={{
                        backgroundColor: c.input,
                        color: c.text,
                      }}
                    >
                      {term}
                    </button>
                  ))}
                </div>
              </section>
            )}

            {/* Loading State */}
            {searching && (
              <div
                className="rounded-2xl border py-12 px-4 flex flex-col items-center justify-center gap-2.5"
                style={{ backgroundColor: c.card, borderColor: c.border }}
              >
                <Loader2 className="w-6 h-6 animate-spin" style={{ color: c.accent }} />
                <p className="text-[13px]" style={{ color: c.secondary }}>
                  正在并发检索书源...
                </p>
              </div>
            )}

            {/* Error State */}
            {!searching && searchError && (
              <div
                className="rounded-2xl border p-4 space-y-3"
                style={{ backgroundColor: c.card, borderColor: c.border }}
              >
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-red-500" />
                  <div className="min-w-0 flex-1">
                    <p className="text-[14px] font-semibold" style={{ color: c.text }}>
                      搜索失败
                    </p>
                    <p
                      className="text-[12px] mt-1 break-words leading-relaxed"
                      style={{ color: c.secondary }}
                    >
                      {searchError}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={searching}
                    onClick={() => void runSearch(keyword, effectiveSourceId)}
                    className="min-h-[40px] px-4 rounded-full text-[12.5px] font-semibold text-white disabled:opacity-60"
                    style={{ backgroundColor: c.accent }}
                  >
                    重试
                  </button>
                  <button
                    type="button"
                    onClick={onGoSources}
                    className="min-h-[40px] px-4 rounded-full text-[12.5px] font-medium"
                    style={{ backgroundColor: c.input, color: c.text }}
                  >
                    检查 / 管理书源
                  </button>
                  <button
                    type="button"
                    onClick={() => switchSubTab('smart-url')}
                    className="min-h-[40px] px-4 rounded-full text-[12.5px] font-semibold text-white"
                    style={{ backgroundColor: c.accent }}
                  >
                    改用 URL 直连
                  </button>
                </div>
              </div>
            )}

            {/* Empty After Search State */}
            {!searching && !searchError && hasSearched && results.length === 0 && (
              <div
                className="rounded-2xl border p-5 text-center space-y-3"
                style={{ backgroundColor: c.card, borderColor: c.border }}
              >
                <Compass className="w-8 h-8 mx-auto opacity-60" style={{ color: c.muted }} />
                <div>
                  <p className="text-[14px] font-semibold" style={{ color: c.text }}>
                    未找到匹配书籍
                  </p>
                  <p className="text-[12px] mt-1" style={{ color: c.muted }}>
                    可尝试更换关键词、启用更多书源，或直接粘贴小说目录页链接
                  </p>
                </div>
                <div className="flex justify-center flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={onGoSources}
                    className="min-h-[40px] px-4 rounded-full text-[12.5px] font-medium"
                    style={{ backgroundColor: c.input, color: c.text }}
                  >
                    管理书源
                  </button>
                  <button
                    type="button"
                    onClick={() => switchSubTab('smart-url')}
                    className="min-h-[40px] px-4 rounded-full text-[12.5px] font-semibold text-white"
                    style={{ backgroundColor: c.accent }}
                  >
                    URL 直连
                  </button>
                </div>
              </div>
            )}

            {/* Search Result Cards */}
            {!searching && results.length > 0 && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[12px]" style={{ color: c.muted }}>
                    共找到 {results.length} 条结果
                  </span>
                </div>
                {results.map((item, idx) => {
                  const isAdding = addingUrls.has(item.bookUrl);
                  return (
                    <div
                      key={`${item.sourceId}-${item.bookUrl}-${idx}`}
                      className="rounded-2xl border p-3 flex items-center gap-2.5 min-w-0 shadow-sm"
                      style={{
                        backgroundColor: c.card,
                        borderColor: c.border,
                      }}
                    >
                      <BookCover
                        size="sm"
                        title={item.title}
                        author={item.author}
                        kind="online"
                      />

                      <div className="flex-1 min-w-0">
                        <h3
                          className="text-[14px] font-semibold line-clamp-1"
                          style={{ color: c.text }}
                        >
                          {item.title}
                        </h3>
                        <div className="mt-1 flex items-center gap-1.5 min-w-0 flex-wrap">
                          <span
                            className="text-[12px] truncate max-w-[100px]"
                            style={{ color: c.secondary }}
                          >
                            {item.author || '未知作者'}
                          </span>
                          <span
                            className="text-[10px] px-1.5 py-0.5 rounded font-medium truncate max-w-[120px]"
                            style={{
                              backgroundColor: c.accentSoft,
                              color: c.accent,
                            }}
                          >
                            {item.sourceName}
                          </span>
                        </div>
                        <p
                          className="mt-1 text-[11px] truncate font-mono opacity-80"
                          style={{ color: c.muted }}
                        >
                          {item.bookUrl}
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleAddOnlineBook(item)}
                        disabled={isAdding}
                        className="shrink-0 min-h-[40px] px-2.5 rounded-full text-[11.5px] font-semibold text-white whitespace-nowrap inline-flex items-center justify-center gap-1 active:scale-95 transition-transform disabled:opacity-65"
                        style={{ backgroundColor: c.accent }}
                      >
                        {isAdding ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <BookPlus className="w-3.5 h-3.5" />
                        )}
                        <span>{isAdding ? '抓取中' : '加入并阅读'}</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ================= URL 直连 ================= */}
        {activeTab === 'smart-url' && (
          <div className="space-y-4">
            <section
              className="rounded-2xl border p-4"
              style={{ backgroundColor: c.card, borderColor: c.border }}
            >
              <div className="flex items-start gap-3">
                <span
                  className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                  style={{
                    backgroundColor: c.accentSoft,
                    color: c.accent,
                  }}
                >
                  <Link2 className="w-5 h-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <h2 className="text-[15px] font-semibold" style={{ color: c.text }}>
                    URL 智能直连
                  </h2>
                  <p className="text-[12.5px] mt-1 leading-relaxed" style={{ color: c.secondary }}>
                    无需配置书源规则，粘贴任意小说网站的目录页链接，自动识别 GBK / UTF-8
                    编码、提取章节列表并净化广告内容。
                  </p>
                </div>
              </div>
            </section>

            <form
              noValidate
              onSubmit={handleSmartUrlSubmit}
              className="rounded-2xl border p-4 space-y-3"
              style={{ backgroundColor: c.card, borderColor: c.border }}
            >
              <label className="block text-[13px] font-semibold" style={{ color: c.text }}>
                小说目录页链接
              </label>

              <div
                className="flex items-center gap-1.5 pl-3.5 pr-1.5 rounded-xl border"
                style={{
                  backgroundColor: c.input,
                  borderColor: smartError ? '#E53935' : c.border,
                }}
              >
                <input
                  type="url"
                  inputMode="url"
                  autoCapitalize="none"
                  autoCorrect="off"
                  value={smartUrl}
                  onChange={(e) => {
                    setSmartUrl(e.target.value);
                    if (smartError) setSmartError(null);
                  }}
                  placeholder="https://example.com/book/12345/"
                  className="flex-1 min-w-0 min-h-[44px] bg-transparent text-[13.5px] outline-none font-mono"
                  style={{ color: c.text }}
                />
                {smartUrl.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSmartUrl('');
                      setSmartError(null);
                    }}
                    className="min-w-[36px] min-h-[36px] rounded-full flex items-center justify-center shrink-0"
                    style={{ color: c.muted }}
                    aria-label="清空链接"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              {smartError && (
                <p className="text-[12px] text-red-500 flex items-start gap-1.5 break-words">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{smartError}</span>
                </p>
              )}

              <button
                type="submit"
                disabled={smartLoading}
                className="w-full min-h-[44px] rounded-full text-[14px] font-semibold text-white flex items-center justify-center gap-2 active:scale-[0.98] transition-transform disabled:opacity-65"
                style={{ backgroundColor: c.accent }}
              >
                {smartLoading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    正在解析目录...
                  </>
                ) : (
                  '智能解析并阅读'
                )}
              </button>
            </form>

            <section
              className="rounded-2xl border p-4 space-y-2"
              style={{ backgroundColor: c.card, borderColor: c.border }}
            >
              <h3 className="text-[13px] font-semibold" style={{ color: c.text }}>
                使用小贴士
              </h3>
              <ul className="space-y-1.5 text-[12px] leading-relaxed" style={{ color: c.secondary }}>
                <li>• 请粘贴包含完整章节列表的“目录页”，而非单个正文阅读页。</li>
                <li>• 链接须以 http:// 或 https:// 开头。</li>
                <li>• 若解析结果不符合预期，可前往书源管理配置专用规则。</li>
              </ul>
              <button
                type="button"
                onClick={onGoSources}
                className="mt-1 min-h-[40px] inline-flex items-center gap-1 text-[12.5px] font-medium"
                style={{ color: c.accent }}
              >
                前往管理书源
                <ChevronRight className="w-4 h-4" />
              </button>
            </section>
          </div>
        )}

        {/* ================= Legado 同步 ================= */}
        {activeTab === 'legado' && (
          <div className="space-y-4">
            <section
              className="rounded-2xl border p-4"
              style={{ backgroundColor: c.card, borderColor: c.border }}
            >
              <div className="flex items-start gap-3">
                <span
                  className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                  style={{
                    backgroundColor: isDark ? 'rgba(167, 139, 250, 0.16)' : 'rgba(139, 92, 246, 0.12)',
                    color: isDark ? '#A78BFA' : '#7C3AED',
                  }}
                >
                  <Wifi className="w-5 h-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <h2 className="text-[15px] font-semibold" style={{ color: c.text }}>
                    Legado 局域网同步
                  </h2>
                  <p className="text-[12.5px] mt-1 leading-relaxed" style={{ color: c.secondary }}>
                    在开源阅读（Legado）App 中开启“Web 服务”，确保处于同一 Wi-Fi 网络后输入服务地址即可拉取书架。
                  </p>
                </div>
              </div>
            </section>

            <form
              noValidate
              onSubmit={handleLegadoFetch}
              className="rounded-2xl border p-4 space-y-3"
              style={{ backgroundColor: c.card, borderColor: c.border }}
            >
              <label className="block text-[13px] font-semibold" style={{ color: c.text }}>
                Legado Web 服务地址
              </label>

              <div
                className="flex items-center gap-2 pl-3 pr-1.5 rounded-xl border"
                style={{
                  backgroundColor: c.input,
                  borderColor: legadoError ? '#E53935' : c.border,
                }}
              >
                <Server className="w-4 h-4 shrink-0" style={{ color: c.muted }} />
                <input
                  type="text"
                  inputMode="url"
                  autoCapitalize="none"
                  autoCorrect="off"
                  value={legadoUrlInput}
                  disabled={legadoLoading}
                  onChange={(e) => {
                    legadoDirtyRef.current = true;
                    setLegadoUrlInput(e.target.value);
                    if (legadoError) setLegadoError(null);
                  }}
                  placeholder="http://192.168.1.100:1122"
                  className="flex-1 min-w-0 min-h-[44px] bg-transparent text-[13.5px] outline-none font-mono disabled:opacity-60"
                  style={{ color: c.text }}
                />
                {legadoUrlInput.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      legadoDirtyRef.current = true;
                      setLegadoUrlInput('');
                      setLegadoError(null);
                    }}
                    className="min-w-[36px] min-h-[36px] rounded-full flex items-center justify-center shrink-0"
                    style={{ color: c.muted }}
                    aria-label="清空地址"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              {legadoError && (
                <p className="text-[12px] text-red-500 flex items-start gap-1.5 break-words">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{legadoError}</span>
                </p>
              )}

              <button
                type="submit"
                disabled={legadoLoading}
                className="w-full min-h-[44px] rounded-full text-[14px] font-semibold text-white flex items-center justify-center gap-2 active:scale-[0.98] transition-transform disabled:opacity-65"
                style={{ backgroundColor: c.accent }}
              >
                {legadoLoading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    正在连接拉取...
                  </>
                ) : (
                  <>
                    <RefreshCw className="w-4 h-4" />
                    连接并拉取书架
                  </>
                )}
              </button>
            </form>

            {/* Fetched Legado Shelf List */}
            {legadoFetched && legadoItems.length === 0 && (
              <div
                className="rounded-2xl border p-5 text-center"
                style={{ backgroundColor: c.card, borderColor: c.border }}
              >
                <p className="text-[14px] font-semibold" style={{ color: c.text }}>
                  已连接，但书架为空
                </p>
                <p className="text-[12px] mt-1" style={{ color: c.muted }}>
                  请先在 Legado App 中添加书籍后重试
                </p>
              </div>
            )}

            {legadoItems.length > 0 && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[12px]" style={{ color: c.muted }}>
                    Legado 书架（{legadoItems.length} 本）
                  </span>
                  <span className="text-[11px] font-mono truncate max-w-[180px]" style={{ color: c.muted }}>
                    {fetchedServerUrl}
                  </span>
                </div>

                {legadoItems.map((item, idx) => {
                  const isSyncing = syncingUrls.has(item.bookUrl);
                  const totalNum = item.totalChapterNum > 0 ? item.totalChapterNum : 0;
                  const clampedIndex =
                    totalNum > 0
                      ? Math.max(0, Math.min(item.durChapterIndex, totalNum - 1))
                      : 0;
                  const hasChapterTitle = Boolean(item.durChapterTitle && item.durChapterTitle.trim());
                  const started = totalNum > 0 && (clampedIndex > 0 || hasChapterTitle);
                  const progressPct = started
                    ? Math.max(1, Math.min(100, Math.round(((clampedIndex + 1) / totalNum) * 100)))
                    : 0;
                  const progressLabel = hasChapterTitle
                    ? `读至：${item.durChapterTitle.trim()}`
                    : started
                      ? `第 ${clampedIndex + 1} / ${totalNum} 章`
                      : totalNum > 0
                        ? `共 ${totalNum} 章 · 未开始`
                        : '未开始';

                  return (
                    <div
                      key={`${item.bookUrl}-${idx}`}
                      className="rounded-2xl border p-3 flex items-center gap-3 min-w-0 shadow-sm"
                      style={{ backgroundColor: c.card, borderColor: c.border }}
                    >
                      <BookCover
                        size="sm"
                        title={item.name}
                        author={item.author}
                        kind="legado"
                        progressPct={progressPct}
                      />

                      <div className="flex-1 min-w-0">
                        <h3
                          className="text-[14px] font-semibold line-clamp-1"
                          style={{ color: c.text }}
                        >
                          {item.name}
                        </h3>
                        <p className="text-[12px] mt-0.5 truncate" style={{ color: c.secondary }}>
                          {item.author || '未知作者'}
                        </p>
                        <p className="text-[11px] mt-1 truncate" style={{ color: c.muted }}>
                          {progressLabel}
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleLegadoSyncBook(item)}
                        disabled={isSyncing}
                        className="shrink-0 min-h-[40px] px-3.5 rounded-full text-[12px] font-semibold text-white whitespace-nowrap inline-flex items-center justify-center gap-1 active:scale-95 transition-transform disabled:opacity-65"
                        style={{ backgroundColor: c.accent }}
                      >
                        {isSyncing ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          '同步阅读'
                        )}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
