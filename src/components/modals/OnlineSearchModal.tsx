import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookPlus,
  Globe,
  Link2,
  Loader2,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap';
import { api } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';
import { SearchResultItem } from '../../types/reader';

function validateHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return '请输入小说目录页 URL';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '仅支持 http:// 或 https:// 协议的链接';
    }
    if (!parsed.hostname) return '链接缺少主机名';
    return null;
  } catch {
    return 'URL 格式无效，请输入完整链接（如 https://www.example.com/book/123/）';
  }
}

export function normalizeBookUrlForDedup(bookUrl: string): string {
  return bookUrl.trim().replace(/\/+$/, '');
}

export function dedupeOnlineSearchResults<T extends { bookUrl: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    const key = normalizeBookUrlForDedup(item.bookUrl);
    if (!key) {
      out.push(item);
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export const OnlineSearchModal: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const {
    activeModal,
    sources,
    setActiveModal,
    addOnlineBookToShelf,
    addSmartUrlBookToShelf,
  } = useReaderStore();

  const [tab, setTab] = useState<'search' | 'smart-url'>('search');
  const [keyword, setKeyword] = useState('');
  const [selectedSourceId, setSelectedSourceId] = useState<string>('');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [addingUrls, setAddingUrls] = useState<Set<string>>(() => new Set());
  const [searchErr, setSearchErr] = useState<string | null>(null);
  const [emptyMsg, setEmptyMsg] = useState<string | null>(null);

  const [tocUrl, setTocUrl] = useState('');
  const [smartLoading, setSmartLoading] = useState(false);
  const [smartErr, setSmartErr] = useState<string | null>(null);

  const searchSeqRef = useRef(0);
  const smartSeqRef = useRef(0);
  const addingRef = useRef<Set<string>>(new Set());

  const dialogRef = useDialogFocusTrap<HTMLDivElement>(
    !embedded && activeModal === 'online',
  );
  const enabledSources = sources.filter((s) => s.enabled);

  // Reset stale selectedSourceId when that source is disabled or deleted
  useEffect(() => {
    if (selectedSourceId && !enabledSources.some((s) => s.id === selectedSourceId)) {
      setSelectedSourceId('');
    }
  }, [enabledSources, selectedSourceId]);

  if (!embedded && activeModal !== 'online') return null;

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const kw = keyword.trim();
    if (!kw || searching) return;
    const seq = ++searchSeqRef.current;
    setSearching(true);
    setSearchErr(null);
    setEmptyMsg(null);
    try {
      const list = await api.searchOnlineBooks(kw, selectedSourceId || undefined);
      if (seq !== searchSeqRef.current) return;
      setResults(list);
      if (list.length === 0) {
        setEmptyMsg(
          '未在已启用书源中检索到结果（部分笔趣阁镜像域名可能已更换）。建议：1) 打开“书源管理”测速并更新域名；2) 切换到右侧「URL 智能直连」直接粘贴目录页链接。',
        );
      }
    } catch (err) {
      if (seq !== searchSeqRef.current) return;
      setSearchErr(String(err));
    } finally {
      if (seq === searchSeqRef.current) {
        setSearching(false);
      }
    }
  };

  const handleAddOnline = async (item: SearchResultItem) => {
    if (addingRef.current.has(item.bookUrl)) return;
    addingRef.current.add(item.bookUrl);
    setAddingUrls(new Set(addingRef.current));
    setSearchErr(null);
    try {
      await addOnlineBookToShelf({
        sourceId: item.sourceId,
        title: item.title,
        author: item.author,
        bookUrl: item.bookUrl,
      });
    } catch (err) {
      setSearchErr(String(err));
    } finally {
      addingRef.current.delete(item.bookUrl);
      setAddingUrls(new Set(addingRef.current));
    }
  };

  const handleSmartAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (smartLoading) return;
    const err = validateHttpUrl(tocUrl);
    if (err) {
      setSmartErr(err);
      return;
    }
    const seq = ++smartSeqRef.current;
    setSmartLoading(true);
    setSmartErr(null);
    try {
      await addSmartUrlBookToShelf(tocUrl.trim());
    } catch (error) {
      if (seq !== smartSeqRef.current) return;
      setSmartErr(String(error));
    } finally {
      if (seq === smartSeqRef.current) {
        setSmartLoading(false);
      }
    }
  };

  const body = (
    <div
      ref={embedded ? undefined : dialogRef}
      tabIndex={embedded ? undefined : -1}
      onClick={(e) => e.stopPropagation()}
      className={
        embedded
          ? 'w-full h-full flex flex-col overflow-hidden'
          : 'w-full max-w-2xl h-full sm:h-auto sm:max-h-[82vh] flex flex-col sm:rounded-lg border shadow-2xl overflow-hidden'
      }
      role={embedded ? undefined : 'dialog'}
      aria-modal={embedded ? undefined : true}
      aria-label={embedded ? undefined : '在线抓书'}
      style={{
        backgroundColor: 'var(--bg-elevated)',
        borderColor: 'var(--border-strong)',
        color: 'var(--fg-primary)',
      }}
    >
      {!embedded && (
        <div
          className="px-4 py-3 border-b flex items-center justify-between"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="flex items-center gap-2">
            <Globe className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            <span className="font-semibold text-sm">在线抓书 · 纯净无广告阅读</span>
          </div>
          <button
            onClick={() => setActiveModal(null)}
            aria-label="关闭"
            title="关闭"
            className="p-1 rounded hover:bg-[var(--bg-hover)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Mode Tabs */}
      <div
        className="px-3 sm:px-4 pt-2 flex flex-wrap items-center gap-1.5 sm:gap-2 border-b text-xs"
        style={{ borderColor: 'var(--border)' }}
      >
        <button
          onClick={() => setTab('search')}
          className="px-3 py-2 border-b-2 font-medium flex items-center gap-1.5 transition-colors"
          style={{
            borderColor: tab === 'search' ? 'var(--accent)' : 'transparent',
            color: tab === 'search' ? 'var(--fg-primary)' : 'var(--fg-secondary)',
          }}
        >
          <Search className="w-3.5 h-3.5" />
          <span>书源并发搜书 ({enabledSources.length})</span>
        </button>
        <button
          onClick={() => setTab('smart-url')}
          className="px-3 py-2 border-b-2 font-medium flex items-center gap-1.5 transition-colors"
          style={{
            borderColor: tab === 'smart-url' ? 'var(--accent)' : 'transparent',
            color: tab === 'smart-url' ? 'var(--fg-primary)' : 'var(--fg-secondary)',
          }}
        >
          <Sparkles className="w-3.5 h-3.5" />
          <span>URL 智能嗅探直连（免写规则）</span>
        </button>
        <button
          onClick={() => setActiveModal('sources')}
          className="ml-auto mb-1 px-2.5 py-1 rounded border text-[11px] hover:bg-[var(--bg-hover)]"
          style={{ borderColor: 'var(--border-strong)', color: 'var(--fg-secondary)' }}
        >
          管理 / 测速书源
        </button>
      </div>

      {/* Body */}
      <div className="p-4 flex-1 flex flex-col overflow-hidden text-xs">
        {tab === 'search' ? (
          <div className="flex-1 min-h-0 flex flex-col space-y-3">
            <form
              onSubmit={(e) => void handleSearch(e)}
              className="shrink-0 flex flex-col sm:flex-row gap-2"
            >
              <select
                value={selectedSourceId}
                onChange={(e) => setSelectedSourceId(e.target.value)}
                className="px-2.5 py-2 rounded border outline-none sm:max-w-[165px]"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--fg-primary)',
                }}
              >
                <option value="">全部启用书源 ({enabledSources.length})</option>
                {enabledSources.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>

              <input
                autoFocus
                disabled={searching}
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                placeholder="输入书名或作者，例如：诡秘之主、凡人修仙传..."
                className="flex-1 min-w-0 px-3 py-2 rounded border outline-none disabled:opacity-60"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--fg-primary)',
                }}
              />

              <button
                type="submit"
                disabled={searching || !keyword.trim()}
                className="px-4 py-2 rounded font-medium flex items-center gap-1.5 shrink-0 disabled:opacity-60"
                style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
              >
                {searching ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Search className="w-3.5 h-3.5" />
                )}
                <span>搜索</span>
              </button>
            </form>

            {searchErr && (
              <div
                className="shrink-0 p-3 rounded border border-red-500/40 bg-red-500/10 text-[11px] leading-relaxed flex items-start gap-2"
                style={{ color: 'var(--fg-primary)' }}
              >
                <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-red-500" />
                <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{searchErr}</span>
              </div>
            )}

            {emptyMsg && (
              <div
                className="shrink-0 p-3 rounded border text-[11px] leading-relaxed"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--fg-secondary)',
                }}
              >
                {emptyMsg}
              </div>
            )}

            <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5 pr-0.5">
              {results.length === 0 && searching && (
                <div
                  className="flex items-center gap-2 py-6 justify-center"
                  style={{ color: 'var(--fg-secondary)' }}
                >
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>正在搜索...</span>
                </div>
              )}
              {dedupeOnlineSearchResults(results).map((item, idx) => {
                const isAdding = addingUrls.has(item.bookUrl);
                return (
                  <div
                    key={`${item.sourceId}-${item.bookUrl}-${idx}`}
                    className="p-2.5 rounded border flex items-center justify-between gap-3 hover:bg-[var(--bg-hover)]"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-medium truncate" style={{ color: 'var(--fg-primary)' }}>
                          {item.title}
                        </span>
                        <span
                          className="text-[10px] px-1.5 py-0.5 rounded shrink-0"
                          style={{
                            backgroundColor: 'var(--accent-soft)',
                            color: 'var(--accent)',
                          }}
                        >
                          {item.sourceName}
                        </span>
                      </div>
                      <div className="text-[11px] mt-0.5 truncate" style={{ color: 'var(--fg-muted)' }}>
                        {item.author} · {item.bookUrl}
                      </div>
                    </div>

                    <button
                      onClick={() => void handleAddOnline(item)}
                      disabled={isAdding}
                      className="px-3 py-1.5 rounded text-[11px] font-medium flex items-center gap-1 shrink-0 disabled:opacity-60"
                      style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
                    >
                      {isAdding ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <BookPlus className="w-3 h-3" />
                      )}
                      <span>加入阅读</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <form
            onSubmit={(e) => void handleSmartAdd(e)}
            className="flex-1 min-h-0 overflow-y-auto space-y-3"
          >
            <div
              className="p-3 rounded border leading-relaxed"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border)',
                color: 'var(--fg-secondary)',
              }}
            >
              <div className="font-medium mb-1" style={{ color: 'var(--fg-primary)' }}>
                什么是「URL 智能嗅探直连」？
              </div>
              笔趣阁等小说站域名经常变更。只要从浏览器复制任意小说的<strong>目录页链接</strong>（例如{' '}
              <code className="font-mono">https://任意笔趣阁域名/book/12345/</code>），粘贴到这里，Rust
              后端会自动识别 GBK/UTF-8 编码、提取完整章节列表并在阅读时自动剥离广告与水印，全部以当前 IDE
              主题无广告展示。
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative flex-1 min-w-0">
                <Link2 className="w-3.5 h-3.5 absolute left-3 top-2.5 opacity-60" />
                <input
                  autoFocus
                  disabled={smartLoading}
                  value={tocUrl}
                  onChange={(e) => {
                    setTocUrl(e.target.value);
                    if (smartErr) setSmartErr(null);
                  }}
                  placeholder="粘贴任意小说目录页 URL，例如 https://www.xxx.com/book/12345/"
                  className="w-full pl-8 pr-3 py-2 rounded border outline-none font-mono disabled:opacity-60"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--fg-primary)',
                  }}
                />
              </div>
              <button
                type="submit"
                disabled={smartLoading}
                className="px-4 py-2 rounded font-medium flex items-center gap-1.5 shrink-0 disabled:opacity-60"
                style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
              >
                {smartLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                <span>智能解析并打开</span>
              </button>
            </div>

            {smartErr && (
              <div
                className="p-3 rounded border border-red-500/40 bg-red-500/10 text-[11px]"
                style={{ color: 'var(--fg-primary)' }}
              >
                {smartErr}
              </div>
            )}
          </form>
        )}
      </div>
    </div>
  );

  if (embedded) return body;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-0 sm:p-4"
      onClick={() => setActiveModal(null)}
    >
      {body}
    </div>
  );
};
