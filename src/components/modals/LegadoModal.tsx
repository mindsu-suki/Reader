import React, { useState } from 'react';
import { BookPlus, Loader2, RefreshCw, Wifi, X } from 'lucide-react';
import { api } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';
import { LegadoShelfItem } from '../../types/reader';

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
  const [loading, setLoading] = useState(false);
  const [addingUrl, setAddingUrl] = useState<string | null>(null);
  const [items, setItems] = useState<LegadoShelfItem[]>([]);
  const [err, setErr] = useState<string | null>(null);

  if (!embedded && activeModal !== 'legado') return null;

  const handleFetch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!serverUrl.trim()) return;
    setLoading(true);
    setErr(null);
    await updateSettings({ legadoServerUrl: serverUrl.trim() });
    try {
      const shelf = await api.legadoListShelf(serverUrl.trim());
      setItems(shelf);
      if (shelf.length === 0) setErr('已连接成功，但手机书架为空。');
    } catch (error) {
      setErr(String(error));
    } finally {
      setLoading(false);
    }
  };

  const handleImport = async (item: LegadoShelfItem) => {
    setAddingUrl(item.bookUrl);
    try {
      const book = await api.legadoAddBook(serverUrl.trim(), item);
      await upsertBookFromExternal(book);
      setActiveModal(null);
      notify(`已同步 Legado 书籍：《${book.title}》`, 'success');
    } catch (error) {
      setErr(String(error));
    } finally {
      setAddingUrl(null);
    }
  };

  const body = (
    <div
      onClick={(e) => e.stopPropagation()}
      className={
        embedded
          ? 'w-full h-full flex flex-col overflow-hidden text-xs'
          : 'w-full max-w-xl max-h-[80vh] flex flex-col rounded-lg border shadow-2xl overflow-hidden text-xs'
      }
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
            className="p-1 rounded hover:bg-[var(--bg-hover)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

        <div className="p-4 flex-1 overflow-y-auto space-y-3">
          <form onSubmit={(e) => void handleFetch(e)} className="flex gap-2">
            <input
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
              placeholder="手机 Legado Web 服务地址，如 http://192.168.1.100:1122"
              className="flex-1 px-3 py-2 rounded border font-mono outline-none"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-strong)',
                color: 'var(--fg-primary)',
              }}
            />
            <button
              type="submit"
              disabled={loading}
              className="px-4 py-2 rounded font-medium flex items-center gap-1.5"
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
            <div className="p-3 rounded border border-red-500/40 bg-red-500/10 text-red-300 text-[11px]">
              {err}
            </div>
          )}

          <div className="space-y-1.5">
            {items.map((item, i) => (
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
                  disabled={addingUrl === item.bookUrl}
                  className="px-3 py-1.5 rounded font-medium flex items-center gap-1 shrink-0"
                  style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
                >
                  {addingUrl === item.bookUrl ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <BookPlus className="w-3 h-3" />
                  )}
                  <span>同步阅读</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
  );

  if (embedded) return body;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
      onClick={() => setActiveModal(null)}
    >
      {body}
    </div>
  );
};
