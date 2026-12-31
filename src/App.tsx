import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Database,
  FolderOpen,
  Globe,
  List,
  Menu,
  Pause,
  Play,
  Settings,
} from 'lucide-react';
import { ContextMenu } from './components/floating/ContextMenu';
import { FloatingReader, FloatingReaderHandle } from './components/floating/FloatingReader';
import { HoverToolbar } from './components/floating/HoverToolbar';
import { ResizeHandles } from './components/floating/ResizeHandles';
import { BookSourceModal } from './components/modals/BookSourceModal';
import { LegadoModal } from './components/modals/LegadoModal';
import { OnlineSearchModal } from './components/modals/OnlineSearchModal';
import { SettingsModal } from './components/modals/SettingsModal';
import { ShelfAndTocModal } from './components/modals/ShelfAndTocModal';
import { api, isMobileRuntime, isTauriRuntime } from './services/api';
import { useReaderStore } from './store/useReaderStore';
import { getPresetById } from './themes/ideThemes';
import { MobileAiSheet, type AiSheetTab } from './mobile/reader/MobileAiSheet';
import { VoiceLibrarySheet } from './mobile/reader/VoiceLibrarySheet';
import type { MobileReadingTheme } from './mobile/mobileThemes';
import {
  OPEN_AI_COMPANION_EVENT,
  OPEN_CHARACTER_BOOK_EVENT,
  OPEN_CHARACTER_VOICE_EDITOR_EVENT,
  OPEN_VOICE_LIBRARY_EVENT,
  openCharacterBook,
  type OpenAiCompanionDetail,
  type OpenCharacterBookDetail,
  type OpenCharacterVoiceEditorDetail,
  type OpenVoiceLibraryDetail,
} from './mobile/reader/ai-companion/companionNav';
import { AppSettings, BookMeta, BookSource } from './types/reader';
import { matchesHotkey } from './utils/hotkeys';

export class ReaderErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: string | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(err: Error) {
    return { error: err instanceof Error ? err.message : String(err) };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="h-full w-full flex flex-col items-center justify-center gap-3 p-4 text-xs text-center">
          <div className="font-semibold text-sm">阅读器渲染异常</div>
          <div className="max-w-md break-words" style={{ color: 'var(--fg-secondary)' }}>
            {this.state.error}
          </div>
          <button
            type="button"
            onClick={() => this.setState({ error: null })}
            className="px-3 py-1.5 rounded font-medium"
            style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
          >
            重试
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export const App: React.FC = () => {
  const {
    settings,
    books,
    activeBookId,
    chapters,
    activeChapterIndex,
    activeModal,
    autoScroll,
    toast,
    init,
    setActiveModal,
    updateSettings,
    importLocalFile,
    importLocalBrowserFile,
    loadChapter,
    refreshChapters,
    createBookmark,
    toggleAutoScroll,
  } = useReaderStore();

  const [ctxPos, setCtxPos] = useState<{ x: number; y: number } | null>(null);
  const [toolbarVisible, setToolbarVisible] = useState(false);
  const [mobileHudVisible, setMobileHudVisible] = useState(false);
  const [aiPanelOpen, setAiPanelOpen] = useState(false);
  const [aiInitialTab, setAiInitialTab] = useState<AiSheetTab>('ask');
  const [aiInitialCharacterId, setAiInitialCharacterId] = useState<string | null>(null);
  const [aiFocusRole, setAiFocusRole] = useState<OpenCharacterVoiceEditorDetail | null>(null);
  const [aiNavNonce, setAiNavNonce] = useState(0);
  const [voicePanelOpen, setVoicePanelOpen] = useState(false);
  const [voiceFocusRole, setVoiceFocusRole] = useState<OpenCharacterVoiceEditorDetail | null>(null);
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);
  const [aiBaseUrlDraft, setAiBaseUrlDraft] = useState('');
  const [aiApiKeyDraft, setAiApiKeyDraft] = useState('');
  const [aiModelDraft, setAiModelDraft] = useState('');
  const readerActionsRef = useRef<FloatingReaderHandle | null>(null);
  const mobileFileInputRef = useRef<HTMLInputElement | null>(null);
  const isMobile = isMobileRuntime();
  const activeBook = books.find((b) => b.id === activeBookId) ?? null;

  const desktopTheme = useMemo<MobileReadingTheme>(() => {
    const preset = getPresetById(settings.themeId);
    const hex = (settings.bgColor || preset.bgColor || '#1E1F22').replace('#', '');
    const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex.padEnd(6, '0');
    const r = parseInt(full.slice(0, 2), 16) || 0;
    const g = parseInt(full.slice(2, 4), 16) || 0;
    const b = parseInt(full.slice(4, 6), 16) || 0;
    const dark = (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.55;
    return {
      id: settings.themeId || preset.id,
      name: preset.name,
      shortName: preset.shortName,
      isDark: dark,
      bg: dark ? '#1E1F22' : '#FFFFFF',
      surface: dark ? '#25272B' : '#F8F9FA',
      text: dark ? '#D4D6DC' : '#1E2025',
      secondary: dark ? '#9A9EA8' : '#555A64',
      border: dark ? '#34373D' : '#DEE2E6',
      accent: preset.accent || '#3574F0',
    };
  }, [settings.themeId, settings.bgColor]);

  useEffect(() => {
    if (isMobile) return;
    const onOpenAiCompanion = (ev: Event) => {
      const detail = (ev as CustomEvent<OpenAiCompanionDetail>).detail;
      const tab: AiSheetTab = detail?.tab ?? 'ask';
      setVoicePanelOpen(false);
      setAiInitialTab(tab);
      setAiInitialCharacterId(detail?.characterId ?? null);
      setAiFocusRole(
        tab === 'voices' && (detail?.characterId || detail?.characterName)
          ? {
              characterId: detail.characterId,
              characterName: detail.characterName,
              seq: detail.seq ?? Date.now() + Math.random(),
            }
          : null,
      );
      setAiNavNonce((n) => n + 1);
      setCtxPos(null);
      setAiPanelOpen(true);
    };
    const onOpenCharacterBook = (ev: Event) => {
      const detail = (ev as CustomEvent<OpenCharacterBookDetail>).detail;
      setVoicePanelOpen(false);
      setAiInitialTab('characters');
      setAiInitialCharacterId(detail?.characterId ?? null);
      setAiFocusRole(null);
      setAiNavNonce((n) => n + 1);
      setCtxPos(null);
      setAiPanelOpen(true);
    };
    const onOpenVoiceLibrary = (ev: Event) => {
      const detail = (ev as CustomEvent<OpenVoiceLibraryDetail>).detail;
      setVoiceFocusRole(
        detail?.characterId || detail?.characterName
          ? {
              characterId: detail.characterId,
              characterName: detail.characterName,
              seq: detail.seq ?? Date.now() + Math.random(),
            }
          : null,
      );
      setCtxPos(null);
      setVoicePanelOpen(true);
      setAiPanelOpen(false);
    };
    window.addEventListener(OPEN_AI_COMPANION_EVENT, onOpenAiCompanion);
    window.addEventListener(OPEN_CHARACTER_BOOK_EVENT, onOpenCharacterBook);
    window.addEventListener(OPEN_VOICE_LIBRARY_EVENT, onOpenVoiceLibrary);
    window.addEventListener(OPEN_CHARACTER_VOICE_EDITOR_EVENT, onOpenVoiceLibrary);
    return () => {
      window.removeEventListener(OPEN_AI_COMPANION_EVENT, onOpenAiCompanion);
      window.removeEventListener(OPEN_CHARACTER_BOOK_EVENT, onOpenCharacterBook);
      window.removeEventListener(OPEN_VOICE_LIBRARY_EVENT, onOpenVoiceLibrary);
      window.removeEventListener(OPEN_CHARACTER_VOICE_EDITOR_EVENT, onOpenVoiceLibrary);
    };
  }, [isMobile]);

  const openDesktopAiSettings = useCallback(() => {
    const cur = useReaderStore.getState().settings;
    setAiBaseUrlDraft(cur.aiBaseUrl);
    setAiApiKeyDraft(cur.aiApiKey);
    setAiModelDraft(cur.aiModel);
    setAiPanelOpen(false);
    setVoicePanelOpen(false);
    setAiSettingsOpen(true);
  }, []);

  const saveDesktopAiSettings = useCallback(async () => {
    const ok = await updateSettings({
      aiBaseUrl: aiBaseUrlDraft.trim(),
      aiApiKey: aiApiKeyDraft.trim(),
      aiModel: aiModelDraft.trim(),
    });
    if (ok) setAiSettingsOpen(false);
  }, [aiBaseUrlDraft, aiApiKeyDraft, aiModelDraft, updateSettings]);

  useEffect(() => {
    void init();
  }, [init]);

  // Listen to tray events, native file drop, and real-time sync from independent Panel window
  useEffect(() => {
    const onBeforeUnload = () => {
      useReaderStore.getState().flushPendingProgress();
    };
    window.addEventListener('beforeunload', onBeforeUnload);

    if (!isTauriRuntime()) {
      return () => {
        window.removeEventListener('beforeunload', onBeforeUnload);
      };
    }

    let cancelled = false;
    const unsubs: (() => void)[] = [];
    const sub = <T,>(ev: string, cb: Parameters<typeof listen<T>>[1]) => {
      void listen<T>(ev, cb).then((fn) => {
        if (cancelled) fn();
        else unsubs.push(fn);
      });
    };

    sub('reader:reset-opacity', () => {
      void useReaderStore.getState().updateSettings({ bgOpacity: 1.0, textOpacity: 0.95 });
    });

    sub('reader:hidden', () => {
      useReaderStore.getState().setAutoScroll(false);
    });

    sub<{ paths?: string[] }>('tauri://drag-drop', (event) => {
      const first = event.payload?.paths?.[0];
      if (first) {
        void useReaderStore.getState().importLocalPath(first);
      }
    });

    sub<AppSettings>('sync:settings', (e) => {
      useReaderStore.getState().syncExternalSettings(e.payload);
    });

    sub<BookMeta[]>('sync:books', (e) => {
      useReaderStore.getState().syncExternalBooks(e.payload);
    });

    sub<BookSource[]>('sync:sources', (e) => {
      useReaderStore.getState().syncExternalSources(e.payload);
    });

    sub<{
      bookId: string;
      chapterIndex?: number | null;
      scrollRatio?: number | null;
    }>('sync:navigate', (e) => {
      const { bookId, chapterIndex, scrollRatio } = e.payload;
      const st = useReaderStore.getState();
      if (
        bookId === st.activeBookId &&
        bookId === st.chaptersBookId &&
        chapterIndex !== undefined &&
        chapterIndex !== null
      ) {
        void st.loadChapter(chapterIndex, false, scrollRatio ?? 0);
      } else {
        void st.openBook(bookId, chapterIndex ?? undefined, scrollRatio ?? undefined);
      }
    });

    return () => {
      cancelled = true;
      window.removeEventListener('beforeunload', onBeforeUnload);
      for (const fn of unsubs) fn();
    };
  }, []);

  // Focused-window keyboard shortcuts & dual-opacity wheel controls
  // Note: Only fires when this main reader window has OS focus. Global boss key (Alt+H) is handled in Rust.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.isComposing) return;

      if (e.key === 'Escape') {
        if (e.defaultPrevented) return;
        if (aiSettingsOpen) {
          setAiSettingsOpen(false);
          return;
        }
        if (voicePanelOpen || aiPanelOpen) {
          if (voicePanelOpen) setVoicePanelOpen(false);
          if (aiPanelOpen) setAiPanelOpen(false);
          return;
        }
        if (ctxPos) {
          setCtxPos(null);
          return;
        }
        if (useReaderStore.getState().activeModal) {
          setActiveModal(null);
          return;
        }
        if (inInput) {
          return;
        }
        useReaderStore.getState().flushPendingProgress();
        useReaderStore.getState().setAutoScroll(false);
        void api.windowHide();
        return;
      }

      if (inInput) return;

      const state = useReaderStore.getState();
      const s = state.settings;
      const activeBook = state.books.find((b) => b.id === state.activeBookId);
      const curIdx = state.activeChapterIndex;

      // Toggle persistent top menu bar (default F11, only while focused on this window)
      if (!state.activeModal && !e.repeat && matchesHotkey(e, s.toggleToolbarHotkey)) {
        e.preventDefault();
        if (ctxPos) setCtxPos(null);
        setToolbarVisible((v) => !v);
        return;
      }

      // Configurable focused-window reading shortcuts
      if (!state.activeModal && !ctxPos) {
        if (matchesHotkey(e, s.pageUpHotkey)) {
          e.preventDefault();
          readerActionsRef.current?.pageUp();
          return;
        }
        if (matchesHotkey(e, s.pageDownHotkey)) {
          e.preventDefault();
          readerActionsRef.current?.pageDown();
          return;
        }
        if (!e.repeat && matchesHotkey(e, s.prevChapterHotkey)) {
          e.preventDefault();
          if (state.chapters.length > 0 && curIdx > 0) {
            void loadChapter(curIdx - 1);
          }
          return;
        }
        if (!e.repeat && matchesHotkey(e, s.nextChapterHotkey)) {
          e.preventDefault();
          void loadChapter(curIdx + 1);
          return;
        }
        if (!e.repeat && matchesHotkey(e, s.autoScrollHotkey)) {
          e.preventDefault();
          toggleAutoScroll();
          return;
        }
      }

      if (!e.repeat && matchesHotkey(e, s.toggleTopHotkey)) {
        e.preventDefault();
        void updateSettings({ alwaysOnTop: !s.alwaysOnTop });
        return;
      }

      // Hardware PageUp / PageDown / ArrowUp / ArrowDown also use pure line-exact pagination
      if (!state.activeModal && !ctxPos && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
        if (e.key === 'PageUp' || e.key === 'ArrowUp') {
          e.preventDefault();
          readerActionsRef.current?.pageUp();
          return;
        }
        if (e.key === 'PageDown' || e.key === 'ArrowDown') {
          e.preventDefault();
          readerActionsRef.current?.pageDown();
          return;
        }
      }

      // Standard utility shortcuts
      if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        void importLocalFile();
      } else if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key === ',') {
        e.preventDefault();
        setActiveModal('settings');
      } else if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setActiveModal('search');
      } else if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        if (activeBook) void createBookmark(activeBook.scrollRatio);
      } else if (e.ctrlKey && !e.altKey && (e.key === '=' || e.key === '+')) {
        e.preventDefault();
        void updateSettings({ fontSize: Math.min(28, s.fontSize + 0.5) });
      } else if (e.ctrlKey && !e.altKey && e.key === '-') {
        e.preventDefault();
        void updateSettings({ fontSize: Math.max(10, s.fontSize - 0.5) });
      } else if (e.key === 'F5' && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        if (e.ctrlKey) {
          void loadChapter(curIdx, true);
        } else {
          void refreshChapters();
        }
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
    aiPanelOpen,
    voicePanelOpen,
    aiSettingsOpen,
    setActiveModal,
    updateSettings,
    importLocalFile,
    loadChapter,
    refreshChapters,
    createBookmark,
    toggleAutoScroll,
  ]);

  const handleMouseLeave = (e: React.MouseEvent) => {
    if (isMobile) return;
    if ((e.buttons & 3) !== 0) return;
    if (settings.hideOnMouseLeave && !activeModal && !ctxPos && !aiPanelOpen && !voicePanelOpen && !aiSettingsOpen) {
      useReaderStore.getState().flushPendingProgress();
      useReaderStore.getState().setAutoScroll(false);
      void api.windowHide();
    }
  };

  return (
    <div
      onMouseLeave={handleMouseLeave}
      className="w-screen h-screen relative overflow-hidden flex flex-col"
      style={{
        border: settings.showBorder ? '1px solid var(--border-strong)' : 'none',
        boxSizing: 'border-box',
        backgroundColor: isMobile && settings.bgOpacity < 0.1 ? settings.bgColor : undefined,
      }}
    >
      {!isMobile && <ResizeHandles onOpenContextMenu={(pos) => setCtxPos(pos)} />}
      {!isMobile && toolbarVisible && !activeModal && (
        <HoverToolbar onHideToolbar={() => setToolbarVisible(false)} />
      )}

      {isMobile && (
        <input
          ref={mobileFileInputRef}
          type="file"
          accept=".txt,.epub"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) {
              setMobileHudVisible(false);
              void importLocalBrowserFile(file);
            }
          }}
        />
      )}

      {isMobile && !mobileHudVisible && !activeModal && (
        <button
          type="button"
          onClick={() => setMobileHudVisible(true)}
          className="fixed top-2 right-2 z-30 p-2 rounded-full border shadow-md opacity-55 active:opacity-100"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-strong)',
            color: 'var(--fg-primary)',
          }}
          title="显示阅读菜单"
        >
          <Menu className="w-4 h-4" />
        </button>
      )}

      <div className="flex-1 min-h-0 relative overflow-hidden">
        <ReaderErrorBoundary>
          <FloatingReader
            onOpenContextMenu={setCtxPos}
            actionsRef={readerActionsRef}
            onToggleMobileHud={() => setMobileHudVisible((v) => !v)}
          />
        </ReaderErrorBoundary>
      </div>

      {isMobile && mobileHudVisible && !activeModal && (
        <>
          <div
            className="fixed top-0 inset-x-0 z-40 px-3 py-2 border-b shadow-lg flex items-center justify-between gap-2 text-xs"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-strong)',
              color: 'var(--fg-primary)',
            }}
          >
            <div className="min-w-0 flex-1">
              <div className="font-medium truncate">{activeBook?.title ?? 'Reader'}</div>
              <div className="text-[10px]" style={{ color: 'var(--fg-muted)' }}>
                {chapters.length > 0
                  ? `第 ${activeChapterIndex + 1} / ${chapters.length} 章`
                  : '轻点屏幕中央隐藏菜单'}
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setMobileHudVisible(false);
                  setActiveModal('shelf');
                }}
                className="p-2 rounded hover:bg-[var(--bg-hover)]"
                title="书架"
              >
                <BookOpen className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileHudVisible(false);
                  setActiveModal('sources');
                }}
                className="p-2 rounded hover:bg-[var(--bg-hover)]"
                title="书源"
              >
                <Database className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setMobileHudVisible(false);
                  setActiveModal('settings');
                }}
                className="p-2 rounded hover:bg-[var(--bg-hover)]"
                title="设置"
              >
                <Settings className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div
            className="fixed bottom-0 inset-x-0 z-40 px-2 py-2 border-t shadow-lg grid grid-cols-6 gap-1 text-[10px]"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-strong)',
              color: 'var(--fg-primary)',
            }}
          >
            <button
              type="button"
              onClick={() => void loadChapter(activeChapterIndex - 1)}
              className="py-1.5 rounded flex flex-col items-center gap-0.5 hover:bg-[var(--bg-hover)]"
            >
              <ChevronLeft className="w-4 h-4" />
              <span>上一章</span>
            </button>
            <button
              type="button"
              onClick={toggleAutoScroll}
              className="py-1.5 rounded flex flex-col items-center gap-0.5 hover:bg-[var(--bg-hover)]"
              style={{ color: autoScroll ? 'var(--accent)' : undefined }}
            >
              {autoScroll ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              <span>{autoScroll ? '暂停' : '自动'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileHudVisible(false);
                setActiveModal('toc');
              }}
              className="py-1.5 rounded flex flex-col items-center gap-0.5 hover:bg-[var(--bg-hover)]"
            >
              <List className="w-4 h-4" />
              <span>目录</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileHudVisible(false);
                setActiveModal('online');
              }}
              className="py-1.5 rounded flex flex-col items-center gap-0.5 hover:bg-[var(--bg-hover)]"
            >
              <Globe className="w-4 h-4" />
              <span>搜书</span>
            </button>
            <button
              type="button"
              onClick={() => mobileFileInputRef.current?.click()}
              className="py-1.5 rounded flex flex-col items-center gap-0.5 hover:bg-[var(--bg-hover)]"
            >
              <FolderOpen className="w-4 h-4" />
              <span>导入</span>
            </button>
            <button
              type="button"
              onClick={() => void loadChapter(activeChapterIndex + 1)}
              className="py-1.5 rounded flex flex-col items-center gap-0.5 hover:bg-[var(--bg-hover)]"
            >
              <ChevronRight className="w-4 h-4" />
              <span>下一章</span>
            </button>
          </div>
        </>
      )}

      {!isMobile && (
        <ContextMenu
          pos={ctxPos}
          toolbarVisible={toolbarVisible}
          onToggleToolbar={() => setToolbarVisible((v) => !v)}
          onClose={() => setCtxPos(null)}
        />
      )}

      {/* On-demand modals (zero footprint during normal reading) */}
      <ShelfAndTocModal />
      <OnlineSearchModal />
      <BookSourceModal />
      <SettingsModal />
      <LegadoModal />

      {!isMobile && (
        <>
          <MobileAiSheet
            open={aiPanelOpen}
            desktop={true}
            initialTab={aiInitialTab}
            initialCharacterId={aiInitialCharacterId}
            initialFocusRole={aiFocusRole}
            navigationNonce={aiNavNonce}
            onClose={() => setAiPanelOpen(false)}
            onJumpToChapter={(idx) => {
              void loadChapter(idx, false, 0);
              setAiPanelOpen(false);
            }}
            onOpenAiSettings={openDesktopAiSettings}
            theme={desktopTheme}
          />
          <VoiceLibrarySheet
            open={voicePanelOpen}
            desktop={true}
            theme={desktopTheme}
            focusRole={voiceFocusRole}
            onClose={() => setVoicePanelOpen(false)}
            onOpenCharacterBook={(characterId, characterName) => {
              setVoicePanelOpen(false);
              openCharacterBook({ characterId, characterName });
            }}
            onOpenAiCompanion={(tab, characterId) => {
              setVoicePanelOpen(false);
              setAiInitialTab(tab ?? 'ask');
              setAiInitialCharacterId(characterId ?? null);
              setAiFocusRole(null);
              setAiNavNonce((n) => n + 1);
              setAiPanelOpen(true);
            }}
            onOpenAiSettings={openDesktopAiSettings}
          />
          {aiSettingsOpen && (
            <div
              className="fixed inset-0 z-[90] flex items-center justify-center p-3 bg-black/45"
              onClick={() => setAiSettingsOpen(false)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label="AI 网关设置"
                className="w-full max-w-md rounded-xl border shadow-2xl p-4 space-y-3 text-xs"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--fg-primary)',
                }}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-sm">AI 网关设置</span>
                  <button
                    type="button"
                    onClick={() => setAiSettingsOpen(false)}
                    className="px-2 py-1 rounded hover:bg-[var(--bg-hover)]"
                  >
                    关闭
                  </button>
                </div>
                <label className="block space-y-1">
                  <span style={{ color: 'var(--fg-secondary)' }}>API 地址（Base URL）</span>
                  <input
                    type="text"
                    value={aiBaseUrlDraft}
                    onChange={(e) => setAiBaseUrlDraft(e.target.value)}
                    placeholder="https://api.deepseek.com/v1"
                    className="w-full h-9 px-2.5 rounded-lg border bg-transparent outline-none"
                    style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-input)' }}
                  />
                </label>
                <label className="block space-y-1">
                  <span style={{ color: 'var(--fg-secondary)' }}>API Key</span>
                  <input
                    type="password"
                    value={aiApiKeyDraft}
                    onChange={(e) => setAiApiKeyDraft(e.target.value)}
                    placeholder="sk-..."
                    className="w-full h-9 px-2.5 rounded-lg border bg-transparent outline-none"
                    style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-input)' }}
                  />
                </label>
                <label className="block space-y-1">
                  <span style={{ color: 'var(--fg-secondary)' }}>模型名称</span>
                  <input
                    type="text"
                    value={aiModelDraft}
                    onChange={(e) => setAiModelDraft(e.target.value)}
                    placeholder="deepseek-chat"
                    className="w-full h-9 px-2.5 rounded-lg border bg-transparent outline-none"
                    style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-input)' }}
                  />
                </label>
                <div className="flex justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setAiSettingsOpen(false)}
                    className="h-9 px-3 rounded-lg hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--fg-secondary)' }}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={() => void saveDesktopAiSettings()}
                    className="h-9 px-4 rounded-lg text-white font-semibold"
                    style={{ backgroundColor: 'var(--accent)' }}
                  >
                    保存
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {toast && (
        <div
          className={`fixed right-2 z-50 px-2.5 py-1 rounded border shadow-lg text-[11px] max-w-xs pointer-events-none ${
            isMobile && mobileHudVisible ? 'bottom-16' : 'bottom-2'
          }`}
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
