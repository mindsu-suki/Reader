import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, Compass, Database, Headphones, Loader2, Pause, Play, Square, User } from 'lucide-react';
import { useReaderStore } from '../store/useReaderStore';
import { ttsController } from '../tts/ttsController';
import { isTtsActive, useTtsStore } from '../tts/useTtsStore';
import { getAppChromeColors, getMobileTheme } from './mobileThemes';
import { MobileReaderView } from './reader/MobileReaderView';
import { MobileBookshelfView } from './views/MobileBookshelfView';
import { MobileDiscoverView } from './views/MobileDiscoverView';
import { MobileProfileView } from './views/MobileProfileView';
import { MobileSourcesView } from './views/MobileSourcesView';

declare global {
  interface Window {
    __READER_HANDLE_BACK__?: () => boolean;
  }
}

type HomeTab = 'shelf' | 'discover' | 'sources' | 'profile';
type DiscoverSubTab = 'search' | 'smart-url' | 'legado';

export const MobileApp: React.FC = () => {
  const { settings, toast, init } = useReaderStore();
  const [screen, setScreen] = useState<'home' | 'reader'>('home');
  const [homeTab, setHomeTab] = useState<HomeTab>('shelf');
  const [discoverSubTab, setDiscoverSubTab] = useState<DiscoverSubTab>('search');
  const [focusAiSettingsNonce, setFocusAiSettingsNonce] = useState(0);
  const pushedReaderStateRef = useRef(false);
  const readerBackHandlerRef = useRef<(() => boolean) | null>(null);
  const shelfBackHandlerRef = useRef<(() => boolean) | null>(null);
  const sourcesBackHandlerRef = useRef<(() => boolean) | null>(null);
  const profileBackHandlerRef = useRef<(() => boolean) | null>(null);
  const suppressNextPopStateRef = useRef<number>(0);
  const lastBackExitAtRef = useRef<number>(0);
  const screenRef = useRef<'home' | 'reader'>(screen);
  const homeTabRef = useRef<HomeTab>(homeTab);
  screenRef.current = screen;
  homeTabRef.current = homeTab;

  const theme = getMobileTheme(settings.mobileThemeId);
  const chrome = getAppChromeColors(theme.isDark);
  const ttsStatus = useTtsStore((s) => s.status);
  const ttsBookId = useTtsStore((s) => s.bookId);
  const ttsBookTitle = useTtsStore((s) => s.bookTitle);
  const ttsSegmentIndex = useTtsStore((s) => s.segmentIndex);
  const ttsSegmentCount = useTtsStore((s) => s.segmentCount);
  const ttsActive = isTtsActive(ttsStatus);

  useEffect(() => {
    void init(false);
  }, [init]);

  // Flush reading progress on app background/unload
  useEffect(() => {
    const onUnload = () => {
      useReaderStore.getState().flushPendingProgress();
    };
    const onVis = () => {
      const st = useReaderStore.getState();
      if (document.hidden) {
        st.flushPendingProgress();
        st.pauseAutoMemoryDwell();
      } else if (screenRef.current === 'reader' && st.activeBookId) {
        st.armAutoMemoryDwell(st.activeBookId, st.activeChapterIndex);
      }
    };
    window.addEventListener('beforeunload', onUnload);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  // Unified Android native back button handler (called by MainActivity.kt via evaluateJavascript)
  const handleHardwareBack = useCallback((): boolean => {
    const st = useReaderStore.getState();
    if (screenRef.current === 'reader') {
      if (readerBackHandlerRef.current?.()) {
        lastBackExitAtRef.current = 0;
        return true;
      }
      pushedReaderStateRef.current = false;
      lastBackExitAtRef.current = 0;
      st.flushPendingProgress();
      st.pauseAutoMemoryDwell();
      st.setAutoScroll(false);
      setScreen('home');
      return true;
    }

    if (homeTabRef.current === 'shelf' && shelfBackHandlerRef.current?.()) {
      lastBackExitAtRef.current = 0;
      return true;
    }
    if (homeTabRef.current === 'sources' && sourcesBackHandlerRef.current?.()) {
      lastBackExitAtRef.current = 0;
      return true;
    }
    if (homeTabRef.current === 'profile' && profileBackHandlerRef.current?.()) {
      lastBackExitAtRef.current = 0;
      return true;
    }
    if (homeTabRef.current !== 'shelf') {
      lastBackExitAtRef.current = 0;
      setHomeTab('shelf');
      return true;
    }

    const now = Date.now();
    if (now - lastBackExitAtRef.current < 2000) {
      lastBackExitAtRef.current = 0;
      st.flushPendingProgress();
      ttsController.stop();
      return false;
    }
    lastBackExitAtRef.current = now;
    st.notify('再按一次返回键退出 Reader', 'info');
    return true;
  }, []);

  useEffect(() => {
    window.__READER_HANDLE_BACK__ = handleHardwareBack;
    return () => {
      if (window.__READER_HANDLE_BACK__ === handleHardwareBack) {
        delete window.__READER_HANDLE_BACK__;
      }
    };
  }, [handleHardwareBack]);

  // Support browser popstate (?mobile=1 web preview) without conflicting with native __READER_HANDLE_BACK__
  useEffect(() => {
    const onPopState = () => {
      if (suppressNextPopStateRef.current > 0) {
        suppressNextPopStateRef.current -= 1;
        return;
      }
      if (screenRef.current === 'reader') {
        if (readerBackHandlerRef.current?.()) {
          try {
            window.history.pushState({ reader: true }, '');
            pushedReaderStateRef.current = true;
          } catch {
            // ignore history API failures in restricted webviews
          }
          return;
        }
        pushedReaderStateRef.current = false;
        const st = useReaderStore.getState();
        st.flushPendingProgress();
        st.pauseAutoMemoryDwell();
        st.setAutoScroll(false);
        setScreen('home');
        return;
      }
      if (homeTabRef.current === 'shelf') {
        shelfBackHandlerRef.current?.();
      } else if (homeTabRef.current === 'sources') {
        sourcesBackHandlerRef.current?.();
      } else if (homeTabRef.current === 'profile') {
        profileBackHandlerRef.current?.();
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const enterReader = useCallback((bookId: string) => {
    const st = useReaderStore.getState();
    const alreadyLoaded =
      st.activeBookId === bookId &&
      st.loadedChapters.length > 0 &&
      !st.loadingChapter &&
      !st.chapterError;
    if (alreadyLoaded) {
      const savedBook = st.books.find((b) => b.id === bookId);
      const chapterIdx = savedBook?.currentChapter ?? st.activeChapterIndex;
      useReaderStore.setState({
        pendingScrollRatio: savedBook?.scrollRatio ?? 0,
        jumpNonce: st.jumpNonce + 1,
      });
      st.armAutoMemoryDwell(bookId, chapterIdx);
    } else {
      void st.openBook(bookId);
    }
    if (!pushedReaderStateRef.current) {
      try {
        window.history.pushState({ reader: true, bookId }, '');
        pushedReaderStateRef.current = true;
      } catch {
        // ignore history API failures in restricted webviews
      }
    }
    setScreen('reader');
  }, []);

  const exitReaderToHome = useCallback((targetTab: HomeTab = 'shelf') => {
    const st = useReaderStore.getState();
    st.flushPendingProgress();
    st.pauseAutoMemoryDwell();
    st.setAutoScroll(false);
    setHomeTab(targetTab);
    setScreen('home');
    if (pushedReaderStateRef.current) {
      pushedReaderStateRef.current = false;
      suppressNextPopStateRef.current += 1;
      try {
        window.history.back();
      } catch {
        suppressNextPopStateRef.current = Math.max(0, suppressNextPopStateRef.current - 1);
      }
    }
  }, []);

  const handleGoDiscover = useCallback((subTab: DiscoverSubTab = 'search') => {
    setDiscoverSubTab(subTab);
    setHomeTab('discover');
    setScreen('home');
  }, []);

  const navItems: { id: HomeTab; label: string; icon: React.ReactNode }[] = [
    { id: 'shelf', label: '书架', icon: <BookOpen className="w-5 h-5" /> },
    { id: 'discover', label: '找书', icon: <Compass className="w-5 h-5" /> },
    { id: 'sources', label: '书源', icon: <Database className="w-5 h-5" /> },
    { id: 'profile', label: '我的', icon: <User className="w-5 h-5" /> },
  ];

  return (
    <div
      className="w-full h-full relative overflow-hidden flex flex-col"
      style={{ backgroundColor: screen === 'reader' ? theme.bg : chrome.bg, color: chrome.text }}
    >
      {screen === 'reader' ? (
        <MobileReaderView
          onBackToShelf={() => exitReaderToHome('shelf')}
          onOpenSources={() => exitReaderToHome('sources')}
          onOpenAiSettings={() => {
            setFocusAiSettingsNonce((n) => n + 1);
            exitReaderToHome('profile');
          }}
          backHandlerRef={readerBackHandlerRef}
        />
      ) : (
        <>
          <div className="flex-1 min-h-0 overflow-hidden">
            {homeTab === 'shelf' && (
              <MobileBookshelfView
                isDark={theme.isDark}
                onOpenBook={enterReader}
                onGoDiscover={handleGoDiscover}
                backHandlerRef={shelfBackHandlerRef}
              />
            )}
            {homeTab === 'discover' && (
              <MobileDiscoverView
                isDark={theme.isDark}
                initialSubTab={discoverSubTab}
                onOpenBook={enterReader}
                onGoSources={() => setHomeTab('sources')}
              />
            )}
            {homeTab === 'sources' && (
              <MobileSourcesView isDark={theme.isDark} backHandlerRef={sourcesBackHandlerRef} />
            )}
            {homeTab === 'profile' && (
              <MobileProfileView
                isDark={theme.isDark}
                focusAiSettingsNonce={focusAiSettingsNonce}
                backHandlerRef={profileBackHandlerRef}
              />
            )}
          </div>

          {ttsActive && (
            <div
              className="fixed inset-x-3 z-40"
              style={{ bottom: 'calc(4.1rem + env(safe-area-inset-bottom, 0px))' }}
            >
              <div
                className="h-11 pl-3 pr-1.5 rounded-full border shadow-lg flex items-center gap-2"
                style={{
                  backgroundColor: chrome.card,
                  borderColor: chrome.border,
                  color: chrome.text,
                }}
              >
                <button
                  type="button"
                  onClick={() => {
                    const targetBookId = ttsBookId ?? useReaderStore.getState().activeBookId;
                    if (targetBookId) {
                      enterReader(targetBookId);
                    }
                  }}
                  className="flex-1 min-w-0 flex items-center gap-2 text-left active:opacity-75"
                >
                  {ttsStatus === 'loading' ? (
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" style={{ color: chrome.accent }} />
                  ) : (
                    <Headphones className="w-4 h-4 shrink-0" style={{ color: chrome.accent }} />
                  )}
                  <span className="truncate text-xs font-medium">
                    {ttsBookTitle || '正在听书'}
                  </span>
                  {ttsSegmentCount > 0 && (
                    <span className="text-[11px] tabular-nums shrink-0" style={{ color: chrome.secondary }}>
                      {ttsSegmentIndex + 1}/{ttsSegmentCount}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => ttsController.toggle()}
                  aria-label={ttsStatus === 'paused' ? '继续朗读' : '暂停朗读'}
                  className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 active:opacity-75"
                  style={{ backgroundColor: chrome.accent, color: '#FFFFFF' }}
                >
                  {ttsStatus === 'paused' ? (
                    <Play className="w-3.5 h-3.5 fill-current" />
                  ) : (
                    <Pause className="w-3.5 h-3.5 fill-current" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => ttsController.stop()}
                  aria-label="停止听书"
                  className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 active:opacity-70"
                  style={{ color: chrome.secondary }}
                >
                  <Square className="w-3 h-3 fill-current" />
                </button>
              </div>
            </div>
          )}

          <nav
            className="fixed bottom-0 inset-x-0 z-40 border-t grid grid-cols-4 safe-pb shadow-sm"
            style={{
              backgroundColor: chrome.card,
              borderColor: chrome.border,
            }}
          >
            {navItems.map((item) => {
              const active = homeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setHomeTab(item.id)}
                  className="h-14 flex flex-col items-center justify-center gap-0.5 active:scale-95 transition-transform"
                  style={{ color: active ? chrome.accent : chrome.secondary }}
                >
                  {item.icon}
                  <span className={`text-[10px] ${active ? 'font-semibold' : 'font-normal'}`}>
                    {item.label}
                  </span>
                </button>
              );
            })}
          </nav>
        </>
      )}

      {toast && (
        <div
          className="fixed left-1/2 -translate-x-1/2 z-[60] px-3.5 py-2 rounded-full shadow-lg text-xs max-w-[88vw] text-center pointer-events-none border"
          style={{
            ...(screen === 'reader'
              ? { top: 'calc(env(safe-area-inset-top, 0px) + 56px)' }
              : { bottom: 'calc(4.5rem + env(safe-area-inset-bottom, 0px))' }),
            backgroundColor: toast.kind === 'error' ? '#DC2626' : theme.isDark ? '#2B2E35' : '#1F2329',
            borderColor: toast.kind === 'error' ? '#EF4444' : 'rgba(255,255,255,0.12)',
            color: '#FFFFFF',
          }}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
};

export default MobileApp;
