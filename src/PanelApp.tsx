import React, { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  BookOpen,
  Database,
  Globe,
  List,
  Search,
  Settings,
  Wifi,
} from 'lucide-react';
import {
  BookSourceModal,
  discardUnsavedBookSourceDraft,
  hasUnsavedBookSourceDraft,
} from './components/modals/BookSourceModal';
import { LegadoModal } from './components/modals/LegadoModal';
import { OnlineSearchModal } from './components/modals/OnlineSearchModal';
import { SettingsModal } from './components/modals/SettingsModal';
import { ShelfAndTocModal } from './components/modals/ShelfAndTocModal';
import { api, isTauriRuntime } from './services/api';
import { ModalKind, useReaderStore } from './store/useReaderStore';
import { AppSettings, BookMeta, BookSource } from './types/reader';

type PanelTab = Exclude<ModalKind, null>;

const TABS: { id: PanelTab; label: string; icon: React.ReactNode }[] = [
  { id: 'toc', label: '目录', icon: <List className="w-3.5 h-3.5" /> },
  { id: 'shelf', label: '书架/书签', icon: <BookOpen className="w-3.5 h-3.5" /> },
  { id: 'search', label: '全书搜索', icon: <Search className="w-3.5 h-3.5" /> },
  { id: 'online', label: '搜书 / URL', icon: <Globe className="w-3.5 h-3.5" /> },
  { id: 'sources', label: '书源管理', icon: <Database className="w-3.5 h-3.5" /> },
  { id: 'settings', label: '外观与设置', icon: <Settings className="w-3.5 h-3.5" /> },
  { id: 'legado', label: 'Legado', icon: <Wifi className="w-3.5 h-3.5" /> },
];

function normalizeTab(raw: string | null): PanelTab {
  const valid: PanelTab[] = ['toc', 'shelf', 'search', 'online', 'sources', 'settings', 'legado'];
  if (raw && valid.includes(raw as PanelTab)) return raw as PanelTab;
  return 'settings';
}

class PanelErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: string | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(err: Error) {
    return { error: String(err?.message || err) };
  }
  render() {
    if (this.state.error) {
      return (
        <div
          className="h-full w-full p-6 text-xs font-mono space-y-3 overflow-auto"
          style={{ backgroundColor: 'var(--bg-elevated)', color: '#E06C75' }}
        >
          <div className="font-semibold text-sm">当前面板渲染异常</div>
          <pre className="whitespace-pre-wrap">{this.state.error}</pre>
          <button
            type="button"
            onClick={() => this.setState({ error: null })}
            className="px-3 py-1.5 rounded border font-sans"
            style={{ borderColor: 'var(--border-strong)', color: 'var(--fg-primary)' }}
          >
            重试当前面板
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export const PanelApp: React.FC<{ initialTab: string | null }> = ({ initialTab }) => {
  const { init, toast, activeModal, setActiveModal } = useReaderStore();
  const [tab, setTab] = useState<PanelTab>(() => normalizeTab(initialTab));
  const [pendingTab, setPendingTab] = useState<PanelTab | null>(null);
  const [focusNonce, setFocusNonce] = useState(0);

  const applyTabChange = (next: PanelTab) => {
    setTab(next);
    if (next === 'toc') setFocusNonce((n) => n + 1);
  };

  const requestTabChange = (next: PanelTab) => {
    if (next === tab) {
      setPendingTab(null);
      return;
    }
    if (tab === 'sources' && hasUnsavedBookSourceDraft()) {
      setPendingTab(next);
      return;
    }
    setPendingTab(null);
    applyTabChange(next);
  };

  const requestTabChangeRef = useRef(requestTabChange);
  requestTabChangeRef.current = requestTabChange;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return;
      e.preventDefault();
      void api.windowHide();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    void init(false);
  }, [init]);

  useEffect(() => {
    if (activeModal) {
      requestTabChangeRef.current(activeModal);
      setActiveModal(null);
    }
  }, [activeModal, setActiveModal]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let cancelled = false;
    const unsubs: (() => void)[] = [];
    const sub = <T,>(ev: string, cb: Parameters<typeof listen<T>>[1]) => {
      void listen<T>(ev, cb).then((fn) => {
        if (cancelled) fn();
        else unsubs.push(fn);
      });
    };

    // Recover tab requested before the hidden panel WebView finished mounting
    void api.consumePendingPanelTab().then((pending) => {
      if (!cancelled && pending) {
        const next = normalizeTab(pending);
        requestTabChangeRef.current(next);
      }
    });

    sub<string>('panel:switch-tab', (e) => {
      const next = normalizeTab(e.payload);
      requestTabChangeRef.current(next);
      const st = useReaderStore.getState();
      if (!st.initialized) {
        void st.init(false).then(() => {
          if (!cancelled && next === 'toc') setFocusNonce((n) => n + 1);
        });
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

    sub<{ bookId: string; chapterIndex: number; scrollRatio: number }>(
      'sync:progress',
      (e) => {
        useReaderStore
          .getState()
          .syncExternalProgress(e.payload.bookId, e.payload.chapterIndex, e.payload.scrollRatio);
      },
    );

    return () => {
      cancelled = true;
      for (const fn of unsubs) fn();
    };
  }, []);

  const pendingTabLabel = TABS.find((t) => t.id === pendingTab)?.label ?? '';

  return (
    <div
      className="w-screen h-screen flex flex-col overflow-hidden text-xs"
      style={{
        backgroundColor: 'var(--bg-elevated)',
        color: 'var(--fg-primary)',
      }}
    >
      <nav
        className="px-2 pt-1.5 border-b flex items-center gap-0.5 overflow-x-auto shrink-0 select-none no-scrollbar"
        style={{
          backgroundColor: 'var(--bg-sidebar)',
          borderColor: 'var(--border)',
        }}
      >
        {TABS.map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => requestTabChange(t.id)}
              className="px-2.5 py-2 border-b-2 font-medium flex items-center gap-1.5 shrink-0 transition-colors hover:text-[var(--fg-primary)]"
              style={{
                borderColor: active ? 'var(--accent)' : 'transparent',
                color: active ? 'var(--fg-primary)' : 'var(--fg-secondary)',
                backgroundColor: active ? 'var(--bg-elevated)' : undefined,
              }}
            >
              {t.icon}
              <span>{t.label}</span>
            </button>
          );
        })}
      </nav>

      {pendingTab && tab === 'sources' && (
        <div className="px-3 py-2 border-b flex flex-wrap items-center justify-between gap-2 shrink-0 bg-amber-500/15 border-amber-500/40">
          <span>书源有未保存修改，切换到「{pendingTabLabel}」将放弃这些修改。</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const next = pendingTab;
                discardUnsavedBookSourceDraft();
                setPendingTab(null);
                applyTabChange(next);
              }}
              className="px-2.5 py-1 rounded bg-red-500/25 text-red-200 hover:bg-red-500/40"
            >
              放弃修改并切换
            </button>
            <button
              type="button"
              onClick={() => setPendingTab(null)}
              className="px-2.5 py-1 rounded border hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-strong)' }}
            >
              继续编辑
            </button>
          </div>
        </div>
      )}

      <PanelErrorBoundary key={tab}>
        <div className="flex-1 min-h-0 overflow-hidden h-full">
          {(tab === 'toc' || tab === 'shelf' || tab === 'search') && (
            <ShelfAndTocModal embedded embeddedTab={tab} focusNonce={focusNonce} />
          )}
          {tab === 'online' && <OnlineSearchModal embedded />}
          {tab === 'sources' && <BookSourceModal embedded />}
          {tab === 'settings' && <SettingsModal embedded />}
          {tab === 'legado' && <LegadoModal embedded />}
        </div>
      </PanelErrorBoundary>

      {toast && (
        <div
          className="fixed bottom-3 right-3 z-50 px-3 py-1.5 rounded border shadow-lg text-xs max-w-sm pointer-events-none"
          style={{
            backgroundColor: 'var(--bg-editor)',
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
