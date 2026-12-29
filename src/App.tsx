import React, { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { ContextMenu } from './components/floating/ContextMenu';
import { FloatingReader } from './components/floating/FloatingReader';
import { HoverToolbar } from './components/floating/HoverToolbar';
import { ResizeHandles } from './components/floating/ResizeHandles';
import { BookSourceModal } from './components/modals/BookSourceModal';
import { LegadoModal } from './components/modals/LegadoModal';
import { OnlineSearchModal } from './components/modals/OnlineSearchModal';
import { SettingsModal } from './components/modals/SettingsModal';
import { ShelfAndTocModal } from './components/modals/ShelfAndTocModal';
import { api, isTauriRuntime } from './services/api';
import { useReaderStore } from './store/useReaderStore';

export const App: React.FC = () => {
  const {
    settings,
    activeModal,
    toast,
    init,
    setActiveModal,
    updateSettings,
    importLocalFile,
    loadChapter,
    refreshChapters,
    createBookmark,
    toggleAutoScroll,
  } = useReaderStore();

  const [ctxPos, setCtxPos] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    void init();
  }, [init]);

  // Listen to tray reset-opacity event and native file drop
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlistenReset: (() => void) | undefined;
    let unlistenDrop: (() => void) | undefined;

    void listen('reader:reset-opacity', () => {
      void useReaderStore.getState().updateSettings({ bgOpacity: 1.0, textOpacity: 0.95 });
    }).then((fn) => {
      unlistenReset = fn;
    });

    void listen<{ paths?: string[] }>('tauri://drag-drop', (event) => {
      const first = event.payload?.paths?.[0];
      if (first) {
        void useReaderStore.getState().importLocalPath(first);
      }
    }).then((fn) => {
      unlistenDrop = fn;
    });

    return () => {
      unlistenReset?.();
      unlistenDrop?.();
    };
  }, []);

  // Keyboard shortcuts & dual-opacity wheel controls (Ctrl+Wheel = bgOpacity, Alt+Wheel = textOpacity)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT');

      if (e.key === 'Escape') {
        if (ctxPos) {
          setCtxPos(null);
          return;
        }
        if (useReaderStore.getState().activeModal) {
          setActiveModal(null);
          return;
        }
        void api.windowHide();
        return;
      }

      if (inInput) return;

      const state = useReaderStore.getState();
      const activeBook = state.books.find((b) => b.id === state.activeBookId);
      const curIdx = activeBook?.currentChapter ?? 0;

      if (e.ctrlKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        void importLocalFile();
      } else if (e.ctrlKey && e.key === ',') {
        e.preventDefault();
        setActiveModal('settings');
      } else if (e.ctrlKey && e.key.toLowerCase() === 't') {
        e.preventDefault();
        void updateSettings({ alwaysOnTop: !state.settings.alwaysOnTop });
      } else if (e.ctrlKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setActiveModal('search');
      } else if (e.ctrlKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        if (activeBook) void createBookmark(activeBook.scrollRatio);
      } else if (e.ctrlKey && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        void updateSettings({ fontSize: Math.min(24, state.settings.fontSize + 0.5) });
      } else if (e.ctrlKey && e.key === '-') {
        e.preventDefault();
        void updateSettings({ fontSize: Math.max(10, state.settings.fontSize - 0.5) });
      } else if (e.key === 'F5') {
        e.preventDefault();
        if (e.ctrlKey) {
          void loadChapter(curIdx, true);
        } else {
          void refreshChapters();
        }
      } else if (e.key === 'ArrowRight' && !state.activeModal) {
        e.preventDefault();
        void loadChapter(curIdx + 1);
      } else if (e.key === 'ArrowLeft' && !state.activeModal) {
        e.preventDefault();
        void loadChapter(curIdx - 1);
      } else if (e.key === ' ' && !state.activeModal) {
        e.preventDefault();
        toggleAutoScroll();
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) {
        e.preventDefault();
        const cur = useReaderStore.getState().settings.bgOpacity;
        const delta = e.deltaY < 0 ? 0.05 : -0.05;
        const next = Math.max(0, Math.min(1, Number((cur + delta).toFixed(2))));
        void updateSettings({ bgOpacity: next });
      } else if (e.altKey) {
        e.preventDefault();
        const cur = useReaderStore.getState().settings.textOpacity;
        const delta = e.deltaY < 0 ? 0.05 : -0.05;
        const next = Math.max(0.15, Math.min(1, Number((cur + delta).toFixed(2))));
        void updateSettings({ textOpacity: next });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('wheel', onWheel);
    };
  }, [
    ctxPos,
    setActiveModal,
    updateSettings,
    importLocalFile,
    loadChapter,
    refreshChapters,
    createBookmark,
    toggleAutoScroll,
  ]);

  const handleMouseLeave = () => {
    if (settings.hideOnMouseLeave && !activeModal && !ctxPos) {
      void api.windowHide();
    }
  };

  return (
    <div
      onMouseLeave={handleMouseLeave}
      className="w-screen h-screen relative overflow-hidden"
      style={{
        border: settings.showBorder ? '1px solid var(--border-strong)' : 'none',
        boxSizing: 'border-box',
      }}
    >
      <ResizeHandles />
      {!activeModal && <HoverToolbar />}
      <FloatingReader onOpenContextMenu={setCtxPos} />
      <ContextMenu pos={ctxPos} onClose={() => setCtxPos(null)} />

      {/* On-demand modals (zero footprint during normal reading) */}
      <ShelfAndTocModal />
      <OnlineSearchModal />
      <BookSourceModal />
      <SettingsModal />
      <LegadoModal />

      {toast && (
        <div
          className="fixed bottom-2 right-2 z-50 px-2.5 py-1 rounded border shadow-lg text-[11px] max-w-xs pointer-events-none"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor:
              toast.kind === 'error'
                ? '#E06C75'
                : toast.kind === 'success'
                  ? 'var(--accent)'
                  : 'var(--border-strong)',
            color: 'var(--fg-primary)',
          }}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
};

export default App;
