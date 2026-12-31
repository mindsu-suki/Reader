import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, Compass, Database, Headphones, Loader2, Pause, Play, Square, User } from 'lucide-react';
import { useReaderStore } from '../store/useReaderStore';
import { ttsController } from '../tts/ttsController';
import { isTtsActive, useTtsStore } from '../tts/useTtsStore';
import { getAppChromeColors, getMobileTheme } from './mobileThemes';
import { MobileReaderView } from './reader/MobileReaderView';
import { MobileBookshelfView } from './views/MobileBookshelfView';
import { MobileDiscoverView, type DiscoverSubTab } from './views/MobileDiscoverView';
import { MobileProfileView } from './views/MobileProfileView';
import { MobileSourcesView } from './views/MobileSourcesView';

declare global {
  interface Window {
    __READER_HANDLE_BACK__?: () => boolean;
  }
}

type HomeTab = 'shelf' | 'discover' | 'sources' | 'profile';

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
  const readerExitPendingRef = useRef(false);
  const historyInitRef = useRef(false);
  const lastBackExitAtRef = useRef<number>(0);
  const screenRef = useRef<'home' | 'reader'>(screen);
  const homeTabRef = useRef<HomeTab>(homeTab);
  const returnTabAfterSourcesRef = useRef<HomeTab>('shelf');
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

  // BUG-017: stack layout (bottom -> top) starts as [appRoot, appGuard, guardReserve]
  // with the pointer resting on appGuard below one reserved forward slot. enterReader's
  // pushState fills that forward slot in place, so history.length never grows across
  // enter/exit cycles and a UI exit via history.back() leaves a forward {reader:true}
  // entry that goForward can revisit. appRoot and appGuard are never replaced.
  useEffect(() => {
    if (historyInitRef.current) return;
    historyInitRef.current = true;
    try {
      window.history.replaceState({ ...(window.history.state || {}), reader: false, appRoot: true }, '');
      window.history.pushState({ reader: false, appGuard: true }, '');
      window.history.pushState({ reader: false, appGuard: true, guardReserve: true }, '');
      suppressNextPopStateRef.current += 1;
      window.history.back();
    } catch {
      suppressNextPopStateRef.current = 0;
      // ignore history API failures in restricted webviews
    }
  }, []);

  // Shared reader exit for UI "返回书架" and hardware __READER_HANDLE_BACK__.
  // Stepping back to the underlying guard keeps a forward reader entry for goForward
  // and leaves the pointer on appGuard rather than on the bottom appRoot slot.
  const exitReaderToHome = useCallback((targetTab?: HomeTab) => {
    const st = useReaderStore.getState();
    st.flushPendingProgress();
    st.pauseAutoMemoryDwell();
    st.setAutoScroll(false);
    if (targetTab) setHomeTab(targetTab);
    setScreen('home');
    pushedReaderStateRef.current = false;
    try {
      if (window.history.state?.reader) {
        if (readerExitPendingRef.current) return;
        readerExitPendingRef.current = true;
        suppressNextPopStateRef.current += 1;
        window.history.back();
        window.setTimeout(() => {
          readerExitPendingRef.current = false;
        }, 1000);
      } else if (!window.history.state?.appGuard) {
        window.history.pushState({ reader: false, appGuard: true }, '');
      }
    } catch {
      suppressNextPopStateRef.current = Math.max(0, suppressNextPopStateRef.current - 1);
      readerExitPendingRef.current = false;
      // ignore history API failures in restricted webviews
    }
  }, []);

  // Unified Android native back button handler (called by MainActivity.kt via evaluateJavascript)
  const handleHardwareBack = useCallback((): boolean => {
    const st = useReaderStore.getState();
    if (screenRef.current === 'reader') {
      if (readerBackHandlerRef.current?.()) {
        lastBackExitAtRef.current = 0;
        return true;
      }
      lastBackExitAtRef.current = 0;
      exitReaderToHome();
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
      const targetTab = returnTabAfterSourcesRef.current;
      returnTabAfterSourcesRef.current = 'shelf';
      setHomeTab(targetTab);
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
  }, [exitReaderToHome]);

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
    const onPopState = (e: PopStateEvent) => {
      if (suppressNextPopStateRef.current > 0) {
        suppressNextPopStateRef.current -= 1;
        readerExitPendingRef.current = false;
        return;
      }
      const st = useReaderStore.getState();
      const targetIsReader = Boolean(e.state?.reader);

      if (screenRef.current === 'reader') {
        if (targetIsReader) {
          pushedReaderStateRef.current = true;
          return;
        }
        if (readerBackHandlerRef.current?.()) {
          try {
            window.history.pushState({ reader: true, bookId: st.activeBookId }, '');
          } catch {
            // ignore history API failures in restricted webviews
          }
          pushedReaderStateRef.current = true;
          return;
        }
        // Browser back already moved the pointer onto a non-reader entry: sync UI only.
        exitReaderToHome();
        return;
      }

      if (targetIsReader) {
        if (st.activeBookId) {
          pushedReaderStateRef.current = true;
          setScreen('reader');
        } else {
          try {
            window.history.replaceState({ reader: false, appGuard: true }, '');
          } catch {
            // ignore history API failures in restricted webviews
          }
          pushedReaderStateRef.current = false;
        }
        return;
      }

      readerExitPendingRef.current = false;
      const homeBackHandler =
        homeTabRef.current === 'shelf'
          ? shelfBackHandlerRef.current
          : homeTabRef.current === 'sources'
            ? sourcesBackHandlerRef.current
            : homeTabRef.current === 'profile'
              ? profileBackHandlerRef.current
              : null;
      const consumed = homeBackHandler?.() ?? false;
      if (!consumed && homeTabRef.current !== 'shelf') {
        setHomeTab('shelf');
      }
      // If a sheet closed on landing on appRoot (or any non-guard entry), push a fresh
      // guard above it so the next goBack is still absorbed by popstate inside the app.
      if (consumed || !window.history.state?.appGuard) {
        try {
          window.history.pushState({ reader: false, appGuard: true }, '');
        } catch {
          // ignore history API failures in restricted webviews
        }
      }
      pushedReaderStateRef.current = false;
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [exitReaderToHome]);

  const enterReader = useCallback((bookId: string) => {
    const st = useReaderStore.getState();
    const alreadyLoaded =
      st.activeBookId === bookId &&
      st.chaptersBookId === bookId &&
      st.loadedChapters.length > 0 &&
      st.loadedChapters.every((c) => c.bookId === bookId) &&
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
    try {
      if (window.history.state?.reader) {
        window.history.replaceState({ reader: true, bookId }, '');
      } else {
        // Never replace appGuard/appRoot: push onto the reserved forward slot (or above top).
        window.history.pushState({ reader: true, bookId }, '');
      }
      pushedReaderStateRef.current = true;
    } catch {
      // ignore history API failures in restricted webviews
    }
    setScreen('reader');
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
          <div
            className="flex-1 min-h-0 overflow-hidden"
            style={
              ttsActive
                ? { paddingBottom: 'calc(7.5rem + env(safe-area-inset-bottom, 0px))' }
                : undefined
            }
          >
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
                onSubTabChange={setDiscoverSubTab}
                onOpenBook={enterReader}
                onGoSources={() => {
                  returnTabAfterSourcesRef.current = 'discover';
                  setHomeTab('sources');
                }}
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
                className="min-h-[48px] pl-3 pr-1.5 py-0.5 rounded-full border shadow-lg flex items-center gap-2"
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
                      {ttsStatus === 'paused' ? '已暂停 · ' : ''}
                      {ttsSegmentIndex + 1}/{ttsSegmentCount}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => ttsController.toggle()}
                  aria-label={
                    ttsStatus === 'loading'
                      ? '准备中，点击暂停'
                      : ttsStatus === 'paused'
                        ? '继续朗读'
                        : '暂停朗读'
                  }
                  className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 active:opacity-75"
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
                  className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 active:opacity-70"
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
                  onClick={() => {
                    returnTabAfterSourcesRef.current = 'shelf';
                    setHomeTab(item.id);
                  }}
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
              : { top: 'calc(env(safe-area-inset-top, 0px) + 76px)' }),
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
