import React, { useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { IdeActivityBar } from './components/ide/IdeActivityBar';
import { IdeSidebar } from './components/ide/IdeSidebar';
import { IdeStatusBar } from './components/ide/IdeStatusBar';
import { IdeTabBar } from './components/ide/IdeTabBar';
import { IdeTitleBar } from './components/ide/IdeTitleBar';
import { BookSourceModal } from './components/modals/BookSourceModal';
import { CommandPalette } from './components/modals/CommandPalette';
import { LegadoModal } from './components/modals/LegadoModal';
import { OnlineSearchModal } from './components/modals/OnlineSearchModal';
import { SettingsModal } from './components/modals/SettingsModal';
import { MiniStealthBar } from './components/reader/MiniStealthBar';
import { ReaderCanvas } from './components/reader/ReaderCanvas';
import { api, isTauriRuntime } from './services/api';
import { useReaderStore } from './store/useReaderStore';

export const App: React.FC = () => {
  const {
    settings,
    stealthMode,
    panicMode,
    toast,
    init,
    toggleStealthMode,
    togglePanicMode,
    toggleAutoScroll,
    setActiveModal,
    setSidebarTab,
    updateSettings,
    importLocalFile,
    loadChapter,
    refreshChapters,
    createBookmark,
  } = useReaderStore();

  useEffect(() => {
    void init();
  }, [init]);

  // Listen for Rust tray events & Tauri native file drop
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let unlistenPanic: (() => void) | undefined;
    let unlistenDrop: (() => void) | undefined;

    void listen('reader:toggle-panic', () => {
      useReaderStore.getState().togglePanicMode();
    }).then((fn) => {
      unlistenPanic = fn;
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
      unlistenPanic?.();
      unlistenDrop?.();
    };
  }, []);

  // Global keyboard shortcuts & Ctrl+Wheel opacity adjustment
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT');

      // Always allow emergency panic code toggle & Escape
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'x') {
        e.preventDefault();
        togglePanicMode();
        return;
      }
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        setActiveModal('command');
        return;
      }
      if (e.key === 'F12') {
        e.preventDefault();
        toggleStealthMode();
        return;
      }
      if (e.key === 'Escape') {
        const state = useReaderStore.getState();
        if (state.activeModal) {
          setActiveModal(null);
          return;
        }
        if (state.panicMode) {
          togglePanicMode(false);
          return;
        }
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
        setSidebarTab('search');
      } else if (e.ctrlKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        if (activeBook) void createBookmark(activeBook.scrollRatio);
      } else if (e.ctrlKey && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        void updateSettings({ fontSize: Math.min(26, state.settings.fontSize + 1) });
      } else if (e.ctrlKey && e.key === '-') {
        e.preventDefault();
        void updateSettings({ fontSize: Math.max(11, state.settings.fontSize - 1) });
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
        const cur = useReaderStore.getState().settings.opacity;
        const delta = e.deltaY < 0 ? 0.05 : -0.05;
        const next = Math.max(0.18, Math.min(1, Number((cur + delta).toFixed(2))));
        void updateSettings({ opacity: next });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('wheel', onWheel);
    };
  }, [
    toggleStealthMode,
    togglePanicMode,
    toggleAutoScroll,
    setActiveModal,
    setSidebarTab,
    updateSettings,
    importLocalFile,
    loadChapter,
    refreshChapters,
    createBookmark,
  ]);

  const handleMouseLeave = () => {
    if (settings.hideOnMouseLeave) {
      void api.windowHide();
    } else if (settings.panicOnMouseLeave && !panicMode) {
      togglePanicMode(true);
    }
  };

  return (
    <div
      onMouseLeave={handleMouseLeave}
      className="w-screen h-screen flex flex-col overflow-hidden border"
      style={{
        opacity: settings.opacity,
        backgroundColor: stealthMode ? 'var(--bg-editor)' : 'var(--bg-editor)',
        borderColor: stealthMode ? 'transparent' : 'var(--border-strong)',
        color: 'var(--fg-primary)',
      }}
    >
      {stealthMode ? (
        <>
          <MiniStealthBar />
          <ReaderCanvas />
        </>
      ) : (
        <>
          <IdeTitleBar />
          <div className="flex-1 flex min-h-0 overflow-hidden">
            <IdeActivityBar />
            <IdeSidebar />
            <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
              <IdeTabBar />
              <ReaderCanvas />
            </div>
          </div>
          <IdeStatusBar />
        </>
      )}

      {/* Modals */}
      <OnlineSearchModal />
      <BookSourceModal />
      <SettingsModal />
      <LegadoModal />
      <CommandPalette />

      {/* Subtle IDE-style notification toast */}
      {toast && (
        <div
          className="fixed bottom-8 right-4 z-50 px-3 py-2 rounded border shadow-xl text-xs max-w-sm animate-fade-in"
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
