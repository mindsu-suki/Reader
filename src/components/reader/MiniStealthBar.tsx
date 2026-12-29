import React from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  Move,
  ShieldAlert,
  X,
} from 'lucide-react';
import { api } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';

/**
 * F12 Ultra-minimal borderless floating hover bar.
 * Invisible until mouse hovers the top 28px strip so it blends seamlessly over IDEA / VS Code!
 */
export const MiniStealthBar: React.FC = () => {
  const {
    books,
    activeBookId,
    chapters,
    settings,
    loadChapter,
    toggleStealthMode,
    togglePanicMode,
    updateSettings,
  } = useReaderStore();

  const activeBook = books.find((b) => b.id === activeBookId);
  const idx = activeBook?.currentChapter ?? 0;

  return (
    <div
      onMouseDown={(e) => {
        if (!(e.target as HTMLElement).closest('button, input')) {
          void api.windowStartDrag();
        }
      }}
      className="h-7 shrink-0 px-2 flex items-center justify-between text-[11px] opacity-0 hover:opacity-100 transition-opacity duration-150 select-none border-b"
      style={{
        backgroundColor: 'var(--bg-titlebar)',
        borderColor: 'var(--border)',
        color: 'var(--fg-secondary)',
      }}
    >
      <div className="flex items-center gap-1.5 min-w-0">
        <Move className="w-3 h-3 opacity-60 shrink-0" />
        <span className="truncate font-mono max-w-[180px]">
          {activeBook ? `${idx + 1}/${chapters.length}` : 'Stealth'}
        </span>
      </div>

      <div className="flex items-center gap-1">
        <button
          onClick={() => void loadChapter(idx - 1)}
          disabled={idx <= 0}
          className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-30"
          title="上一章"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={() => void loadChapter(idx + 1)}
          disabled={idx + 1 >= chapters.length}
          className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-30"
          title="下一章"
        >
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
        <input
          type="range"
          min={0.2}
          max={1}
          step={0.05}
          value={settings.opacity}
          onChange={(e) => void updateSettings({ opacity: parseFloat(e.target.value) })}
          className="w-16 accent-[var(--accent)]"
          title={`透明度 ${Math.round(settings.opacity * 100)}%`}
        />
        <button
          onClick={() => togglePanicMode()}
          className="p-1 rounded hover:bg-[var(--bg-hover)]"
          title="紧急伪代码屏 (Ctrl+Shift+X)"
        >
          <ShieldAlert className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={toggleStealthMode}
          className="p-1 rounded hover:bg-[var(--bg-hover)]"
          title="退出无边框模式 (F12)"
        >
          <Eye className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={() => void api.windowHide()}
          className="p-1 rounded hover:bg-[var(--bg-hover)]"
          title="隐藏到托盘 (Alt+H)"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
