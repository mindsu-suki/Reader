import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, BookPlus, Loader2, RefreshCw, Wifi, X } from 'lucide-react';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap';
import { api } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';
import { LegadoShelfItem } from '../../types/reader';

export function normalizeLegadoUrl(raw: string): { url?: string; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { error: '请输入 Legado Web 服务地址' };
  const candidate = trimmed.includes('://') ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { error: `不支持的协议 ${parsed.protocol}，仅支持 http:// 或 https://` };
    }
    if (!parsed.hostname) return { error: '服务地址缺少主机名' };
    const normalizedPath = parsed.pathname.replace(/\/+$/, '');
    return { url: `${parsed.origin}${normalizedPath}` };
  } catch {
    return { error: '服务地址缺少主机名或格式无效，例如 http://192.168.1.100:1122' };
  }
}

export const LegadoModal: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const {
    activeModal,
    settings,
    setActiveModal,
    updateSettings,
    upsertBookFromExternal,
    notify,
  } = useReaderStore();

  const [serverUrl, setServerUrl] = useState(settings.legadoServerUrl);
  const [fetchedServerUrl, setFetchedServerUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [addingUrls, setAddingUrls] = useState<Set<string>>(() => new Set());
  const [items, setItems] = useState<LegadoShelfItem[]>([]);
  const [err, setErr] = useState<string | null>(null);

  const fetchSeqRef = useRef(0);
  const addingRef = useRef<Set<string>>(new Set());

  const dialogRef = useDialogFocusTrap<HTMLDivElement>(
    !embedded && activeModal === 'legado',
  );

  useEffect(() => {
    setServerUrl(settings.legadoServerUrl);
  }, [settings.legadoServerUrl]);

  if (!embedded && activeModal !== 'legado') return null;

  const handleFetch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    const { url, error } = normalizeLegadoUrl(serverUrl);
    if (error || !url) {
      setErr(error ?? '服务地址无效');
      setItems([]);
      setFetchedServerUrl(null);
      return;
    }

    const seq = ++fetchSeqRef.current;
    setLoading(true);
    setErr(null);
    try {
      const shelf = await api.legadoListShelf(url);
      if (seq !== fetchSeqRef.current) return;
      setItems(shelf);
      setFetchedServerUrl(url);
      setServerUrl(url);
      // Persist only AFTER verification succeeds
      if (url !== settings.legadoServerUrl) {
        void updateSettings({ legadoServerUrl: url });
      }
    } catch (fetchErr) {
      if (seq !== fetchSeqRef.current) return;
      setErr(String(fetchErr));
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  };

  const handleImport = async (item: LegadoShelfItem) => {
    if (!fetchedServerUrl || addingRef.current.has(item.bookUrl)) return;
    addingRef.current.add(item.bookUrl);
    setAddingUrls(new Set(addingRef.current));
    setErr(null);
    try {
      const book = await api.legadoAddBook(fetchedServerUrl, item);
      await upsertBookFromExternal(book);
      if (!embedded) setActiveModal(null);
      notify(`已同步 Legado 书籍：《${book.title}》`, 'success');
    } catch (error) {
      setErr(String(error));
    } finally {
      addingRef.current.delete(item.bookUrl);
      setAddingUrls(new Set(addingRef.current));
    }
  };

  const body = (
    <div
      ref={embedded ? undefined : dialogRef}
      tabIndex={embedded ? undefined : -1}
      onClick={(e) => e.stopPropagation()}
      className={
        embedded
          ? 'w-full h-full flex flex-col overflow-hidden text-xs'
          : 'w-full max-w-xl h-full sm:h-auto sm:max-h-[80vh] flex flex-col sm:rounded-lg border shadow-2xl overflow-hidden text-xs'
      }
      role={embedded ? undefined : 'dialog'}
      aria-modal={embedded ? undefined : true}
      aria-label={embedded ? undefined : '局域网 Legado 同步'}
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
            <Wifi className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            <span className="font-semibold text-sm">局域网 Legado (开源阅读) 同步</span>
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

      <div className="p-4 flex-1 overflow-y-auto space-y-3">
        <form onSubmit={(e) => void handleFetch(e)} className="flex flex-col sm:flex-row gap-2">
          <input
            disabled={loading}
            value={serverUrl}
            onChange={(e) => setServerUrl(e.target.value)}
            placeholder="手机 Legado Web 服务地址，如 http://192.168.1.100:1122"
            className="flex-1 min-w-0 px-3 py-2 rounded border font-mono outline-none disabled:opacity-60"
            style={{
              backgroundColor: 'var(--bg-input)',
              borderColor: 'var(--border-strong)',
              color: 'var(--fg-primary)',
            }}
          />
          <button
            type="submit"
            disabled={loading}
            className="px-4 py-2 rounded font-medium flex items-center gap-1.5 shrink-0 disabled:opacity-60"
            style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
          >
            {loading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            <span>拉取书架</span>
          </button>
        </form>

        {err && (
          <div
            className="p-3 rounded border border-red-500/40 bg-red-500/10 text-[11px] flex items-start gap-2"
            style={{ color: 'var(--fg-primary)' }}
          >
            <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0 text-red-500" />
            <span className="min-w-0 flex-1 break-words">{err}</span>
          </div>
        )}

        <div className="space-y-1.5">
          {loading && items.length === 0 && (
            <div
              className="flex items-center justify-center gap-2 py-6 text-[11px]"
              style={{ color: 'var(--fg-secondary)' }}
            >
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              <span>正在拉取书架...</span>
            </div>
          )}

          {fetchedServerUrl && !loading && items.length === 0 && !err && (
            <div
              className="p-4 rounded border text-[11px] text-center"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border)',
                color: 'var(--fg-secondary)',
              }}
            >
              已连接成功，但手机书架为空
            </div>
          )}

          {!fetchedServerUrl && !loading && !err && items.length === 0 && (
            <div
              className="p-4 rounded border text-[11px] text-center"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border)',
                color: 'var(--fg-secondary)',
              }}
            >
              输入服务地址后回车或点击「拉取书架」同步阅读书架
            </div>
          )}

          {items.map((item, i) => {
            const isAdding = addingUrls.has(item.bookUrl);
            return (
              <div
                key={`${item.bookUrl}-${i}`}
                className="p-2.5 rounded border flex items-center justify-between gap-2 hover:bg-[var(--bg-hover)]"
                style={{ borderColor: 'var(--border)' }}
              >
                <div className="min-w-0 flex-1">
                  <div className="font-medium truncate">{item.name}</div>
                  <div className="text-[11px] truncate" style={{ color: 'var(--fg-muted)' }}>
                    {item.author} · 进度：{item.durChapterTitle || `第 ${item.durChapterIndex + 1} 章`}
                  </div>
                </div>
                <button
                  onClick={() => void handleImport(item)}
                  disabled={isAdding || !fetchedServerUrl}
                  className="px-3 py-1.5 rounded font-medium flex items-center gap-1 shrink-0 disabled:opacity-60"
                  style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
                >
                  {isAdding ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <BookPlus className="w-3 h-3" />
                  )}
                  <span>同步阅读</span>
                </button>
              </div>
            );
          })}
        </div>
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
