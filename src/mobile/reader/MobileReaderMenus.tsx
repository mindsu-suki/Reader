import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Database,
  Link2,
  List,
  Loader2,
  Moon,
  Pause,
  Play,
  RefreshCw,
  Search,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Sun,
  SunDim,
  Timer,
  Type,
  Unlink2,
  X,
  Users,
  Headphones,
  Volume2,
} from 'lucide-react';
import { useReaderStore } from '../../store/useReaderStore';
import { api, isTauriRuntime } from '../../services/api';
import { AutoPageMode, CustomFontMeta, MobilePageTurnMode, TextSearchHit } from '../../types/reader';
import { isAiConfigured } from '../../utils/aiHelpers';
import { computeAutoPageSchedule, describeAutoReadMode } from '../../utils/autoRead';
import { MobileTtsSheet } from './MobileTtsSheet';
import { VoiceLibrarySheet } from './VoiceLibrarySheet';
import {
  OPEN_VOICE_LIBRARY_EVENT,
  openAiCompanion,
  openCharacterBook,
} from './ai-companion/companionNav';
import type {
  OpenCharacterVoiceEditorDetail,
  OpenVoiceLibraryDetail,
} from './ai-companion/companionNav';
import { isTtsActive, useTtsStore } from '../../tts/useTtsStore';
import {
  BURN_IN_PRESETS,
  describeBurnInProtection,
  getBurnInPresetPatch,
} from '../../utils/burnInProtection';
import { MOBILE_READING_THEMES, MobileReadingTheme } from '../mobileThemes';
import {
  MOBILE_FONT_WEIGHT_OPTIONS,
  getMobileFontDisplayName,
  resolveMobileFontWeight,
  resolveMobilePadding,
} from '../mobileFonts';
import { MobileFontPicker } from '../components/MobileFontPicker';
import { MobileSheet } from '../components/MobileSheet';

export type ReaderOverlayKind =
  | null
  | 'settings'
  | 'autoread'
  | 'search'
  | 'ai'
  | 'oled'
  | 'tts'
  | 'fonts'
  | 'voices';

export interface MobileReaderMenusProps {
  visible: boolean;
  activeOverlay: ReaderOverlayKind;
  onSetOverlay: (overlay: ReaderOverlayKind) => void;
  onCloseAll: () => void;
  onBackToShelf: () => void;
  onOpenToc: () => void;
  onOpenSources: () => void;
  onOpenAiMemory?: () => void;
  ttsFocusRole?: OpenCharacterVoiceEditorDetail | null;
  ttsInnerBackRef?: React.MutableRefObject<(() => boolean) | null>;
  voicesInnerBackRef?: React.MutableRefObject<(() => boolean) | null>;
  theme: MobileReadingTheme;
  currentPageMetrics: { visibleChars: number; visibleLines: number };
  burnInShift?: { x: number; y: number };
  onStartPixelRefresh?: () => void;
}

interface LineHeightPreset {
  label: string;
  value: number;
}

const LINE_HEIGHT_PRESETS: LineHeightPreset[] = [
  { label: '紧凑', value: 1.55 },
  { label: '适中', value: 1.85 },
  { label: '宽松', value: 2.15 },
];

const PAGE_TURN_OPTIONS: { mode: MobilePageTurnMode; label: string }[] = [
  { mode: 'slide', label: '左右平滑' },
  { mode: 'cover', label: '覆盖仿真' },
  { mode: 'scroll', label: '上下滚动' },
  { mode: 'none', label: '无动画' },
];

const AUTO_MODE_OPTIONS: { mode: AutoPageMode; label: string; desc: string }[] = [
  { mode: 'fixed', label: '固定时间', desc: '固定秒数翻页' },
  { mode: 'chars', label: '按字数智能', desc: '按字数算时长' },
  { mode: 'lines', label: '按行数计算', desc: '按可见行计时' },
];

const CHAR_SPEED_PRESETS = [300, 450, 650, 900];

const SAMPLE_PAGES: { label: string; visibleChars: number; visibleLines: number }[] = [
  { label: '对话短页', visibleChars: 140, visibleLines: 7 },
  { label: '常规页', visibleChars: 360, visibleLines: 16 },
  { label: '密集长页', visibleChars: 620, visibleLines: 24 },
];

interface ToggleRowProps {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  accentColor: string;
  borderColor: string;
  textColor: string;
  secondaryColor: string;
  isDark: boolean;
}

const ToggleRow: React.FC<ToggleRowProps> = ({
  label,
  description,
  checked,
  onChange,
  accentColor,
  borderColor,
  textColor,
  secondaryColor,
  isDark,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    onClick={() => onChange(!checked)}
    className="w-full min-h-[48px] px-3.5 py-2.5 flex items-center justify-between gap-3 border-b last:border-b-0 text-left active:opacity-80 transition-opacity"
    style={{ borderColor }}
  >
    <div className="min-w-0">
      <div className="text-sm font-medium leading-tight" style={{ color: textColor }}>
        {label}
      </div>
      {description && (
        <div className="text-[11px] mt-0.5 leading-snug" style={{ color: secondaryColor }}>
          {description}
        </div>
      )}
    </div>
    <span
      className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors duration-200"
      style={{
        backgroundColor: checked
          ? accentColor
          : isDark
            ? 'rgba(255,255,255,0.16)'
            : 'rgba(0,0,0,0.15)',
      }}
    >
      <span
        className="inline-block h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform duration-200"
        style={{
          transform: checked ? 'translateX(23px)' : 'translateX(3px)',
        }}
      />
    </span>
  </button>
);

function formatSecShort(sec: number): string {
  return Number(sec.toFixed(1)).toString();
}

function renderHighlightedSnippet(snippet: string, keyword: string, accent: string): React.ReactNode {
  const kw = keyword.trim();
  if (!kw) return snippet;
  const idx = snippet.toLowerCase().indexOf(kw.toLowerCase());
  if (idx < 0) return snippet;
  return (
    <>
      {snippet.slice(0, idx)}
      <span className="font-semibold rounded px-0.5" style={{ color: accent }}>
        {snippet.slice(idx, idx + kw.length)}
      </span>
      {snippet.slice(idx + kw.length)}
    </>
  );
}

export const MobileReaderMenus: React.FC<MobileReaderMenusProps> = ({
  visible,
  activeOverlay,
  onSetOverlay,
  onCloseAll,
  onBackToShelf,
  onOpenToc,
  onOpenSources,
  onOpenAiMemory,
  ttsFocusRole,
  ttsInnerBackRef,
  voicesInnerBackRef: voicesInnerBackProp,
  theme,
  currentPageMetrics,
  burnInShift,
  onStartPixelRefresh,
}) => {
  const settings = useReaderStore((s) => s.settings);
  const books = useReaderStore((s) => s.books);
  const activeBookId = useReaderStore((s) => s.activeBookId);
  const chapters = useReaderStore((s) => s.chapters);
  const activeChapterIndex = useReaderStore((s) => s.activeChapterIndex);
  const loadingChapter = useReaderStore((s) => s.loadingChapter);
  const chapterError = useReaderStore((s) => s.chapterError);
  const autoScroll = useReaderStore((s) => s.autoScroll);
  const memorizedChaptersByBook = useReaderStore((s) => s.memorizedChaptersByBook);
  const memorizingChaptersByBook = useReaderStore((s) => s.memorizingChaptersByBook);
  const loadChapter = useReaderStore((s) => s.loadChapter);
  const createBookmark = useReaderStore((s) => s.createBookmark);
  const updateSettings = useReaderStore((s) => s.updateSettings);
  const toggleAutoScroll = useReaderStore((s) => s.toggleAutoScroll);

  const activeBook = useMemo(
    () => books.find((b) => b.id === activeBookId) ?? null,
    [books, activeBookId],
  );

  const memorizedChapters = useMemo(
    () => (activeBookId ? memorizedChaptersByBook[activeBookId] ?? [] : []),
    [memorizedChaptersByBook, activeBookId],
  );
  const memorizingChapters = useMemo(
    () => (activeBookId ? memorizingChaptersByBook[activeBookId] ?? [] : []),
    [memorizingChaptersByBook, activeBookId],
  );
  const isCurrentMemorizing = useMemo(
    () => memorizingChapters.includes(activeChapterIndex),
    [memorizingChapters, activeChapterIndex],
  );
  const isCurrentMemorized = useMemo(
    () => memorizedChapters.includes(activeChapterIndex),
    [memorizedChapters, activeChapterIndex],
  );
  const isAnyMemorizing = memorizingChapters.length > 0;
  const aiReadyOrPreview = isAiConfigured(settings) || !isTauriRuntime();

  const hasBookmarkInCurrent = useMemo(
    () => Boolean(activeBook?.bookmarks.some((bm) => bm.chapterIndex === activeChapterIndex)),
    [activeBook, activeChapterIndex],
  );

  // Remember last light theme for one-tap day/night toggle
  const lastLightThemeRef = useRef<string>(theme.isDark ? 'paper-warm' : theme.id);
  useEffect(() => {
    if (!theme.isDark) {
      lastLightThemeRef.current = theme.id;
    }
  }, [theme.id, theme.isDark]);

  // Chapter scrubber drag state
  const [scrubberIdx, setScrubberIdx] = useState<number | null>(null);
  const scrubberRef = useRef<number | null>(null);
  const isPointerDraggingRef = useRef(false);
  const [pendingScrubTarget, setPendingScrubTarget] = useState<number | null>(null);
  const [voiceFocusRole, setVoiceFocusRole] = useState<OpenCharacterVoiceEditorDetail | null>(null);
  const localVoicesInnerBackRef = useRef<(() => boolean) | null>(null);
  const voicesInnerBackRef = voicesInnerBackProp ?? localVoicesInnerBackRef;
  const pendingScrubTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => {
    const onOpenVoiceLibrary = (ev: Event) => {
      const detail = (ev as CustomEvent<OpenVoiceLibraryDetail>).detail;
      const hasTarget = Boolean(detail?.characterId || detail?.characterName);
      setVoiceFocusRole(
        hasTarget
          ? {
              characterId: detail?.characterId,
              characterName: detail?.characterName,
              seq: detail?.seq ?? Date.now() + Math.random(),
            }
          : null,
      );
      onSetOverlay('voices');
    };
    window.addEventListener(OPEN_VOICE_LIBRARY_EVENT, onOpenVoiceLibrary);
    return () => window.removeEventListener(OPEN_VOICE_LIBRARY_EVENT, onOpenVoiceLibrary);
  }, [onSetOverlay]);

  useEffect(() => {
    if (activeOverlay !== 'voices' || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (voicesInnerBackRef.current?.()) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [activeOverlay]);

  const maxChapterIdx = Math.max(0, chapters.length - 1);
  const displayIdx = Math.max(
    0,
    Math.min(maxChapterIdx, scrubberIdx !== null ? scrubberIdx : activeChapterIndex),
  );
  const scrubberChapter = chapters[displayIdx] ?? null;

  const clearPendingScrub = useCallback(() => {
    for (const id of pendingScrubTimersRef.current) clearTimeout(id);
    pendingScrubTimersRef.current = [];
    setPendingScrubTarget(null);
    setScrubberIdx(null);
  }, []);

  useEffect(() => {
    return () => {
      for (const id of pendingScrubTimersRef.current) clearTimeout(id);
      pendingScrubTimersRef.current = [];
    };
  }, []);

  useEffect(() => {
    // Reset local scrubber when switching books or chapter count shrinks
    scrubberRef.current = null;
    isPointerDraggingRef.current = false;
    clearPendingScrub();
  }, [activeBookId, clearPendingScrub]);

  useEffect(() => {
    if (pendingScrubTarget === null) return;
    if (
      (activeChapterIndex === pendingScrubTarget && !loadingChapter) ||
      (!loadingChapter && chapterError)
    ) {
      clearPendingScrub();
    }
  }, [pendingScrubTarget, activeChapterIndex, loadingChapter, chapterError, clearPendingScrub]);

  const cancelScrubber = () => {
    scrubberRef.current = null;
    isPointerDraggingRef.current = false;
    clearPendingScrub();
  };

  const commitScrubber = (idxOverride?: number) => {
    const target = idxOverride !== undefined ? idxOverride : scrubberRef.current;
    scrubberRef.current = null;
    isPointerDraggingRef.current = false;
    if (target === null || chapters.length === 0) {
      clearPendingScrub();
      return;
    }
    const clamped = Math.max(0, Math.min(maxChapterIdx, target));
    if (clamped !== activeChapterIndex) {
      clearPendingScrub();
      setScrubberIdx(clamped);
      setPendingScrubTarget(clamped);
      pendingScrubTimersRef.current.push(
        setTimeout(() => {
          if (!useReaderStore.getState().loadingChapter) clearPendingScrub();
        }, 600),
      );
      pendingScrubTimersRef.current.push(setTimeout(clearPendingScrub, 5000));
      void loadChapter(clamped, false, 0);
    } else {
      clearPendingScrub();
    }
  };

  const commitScrubberRef = useRef(commitScrubber);
  commitScrubberRef.current = commitScrubber;

  const isScrubbing = scrubberIdx !== null;

  useEffect(() => {
    if (!visible) {
      cancelScrubber();
    }
  }, [visible]);

  useEffect(() => {
    if (!isScrubbing) return;
    const onWindowUp = () => {
      if (scrubberRef.current !== null) {
        commitScrubberRef.current();
      }
    };
    const onWindowCancel = () => {
      cancelScrubber();
    };
    window.addEventListener('pointerup', onWindowUp);
    window.addEventListener('pointercancel', onWindowCancel);
    return () => {
      window.removeEventListener('pointerup', onWindowUp);
      window.removeEventListener('pointercancel', onWindowCancel);
    };
  }, [isScrubbing]);

  const ttsActive = useTtsStore((st) => isTtsActive(st.status));
  const mobilePadding = useMemo(
    () => resolveMobilePadding(settings),
    [settings.mobilePaddingX, settings.mobilePaddingLeft, settings.mobilePaddingRight],
  );
  const [syncSidePadding, setSyncSidePadding] = useState(
    () => mobilePadding.left === mobilePadding.right,
  );
  const [customFontsList, setCustomFontsList] = useState<CustomFontMeta[]>([]);

  useEffect(() => {
    if (activeOverlay !== 'settings' && activeOverlay !== 'fonts') return;
    if (!isTauriRuntime()) return;
    let alive = true;
    void api
      .listCustomFonts()
      .then((list) => {
        if (alive) setCustomFontsList(list);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [activeOverlay]);

  const currentFontLabel = useMemo(
    () => getMobileFontDisplayName(settings.mobileFontFamily, customFontsList),
    [settings.mobileFontFamily, customFontsList],
  );
  const currentWeightLabel = useMemo(() => {
    const w = resolveMobileFontWeight(settings.mobileFontWeight);
    return MOBILE_FONT_WEIGHT_OPTIONS.find((o) => o.value === w)?.label ?? '标准';
  }, [settings.mobileFontWeight]);

  const handleMobileLeftPaddingChange = (nextLeft: number) => {
    if (syncSidePadding) {
      void updateSettings(
        {
          mobilePaddingX: nextLeft,
          mobilePaddingLeft: nextLeft,
          mobilePaddingRight: nextLeft,
        },
        { debounce: true },
      );
    } else {
      void updateSettings(
        {
          mobilePaddingX: Math.round((nextLeft + mobilePadding.right) / 2),
          mobilePaddingLeft: nextLeft,
          mobilePaddingRight: mobilePadding.right,
        },
        { debounce: true },
      );
    }
  };

  const handleMobileRightPaddingChange = (nextRight: number) => {
    if (syncSidePadding) {
      void updateSettings(
        {
          mobilePaddingX: nextRight,
          mobilePaddingLeft: nextRight,
          mobilePaddingRight: nextRight,
        },
        { debounce: true },
      );
    } else {
      void updateSettings(
        {
          mobilePaddingX: Math.round((mobilePadding.left + nextRight) / 2),
          mobilePaddingLeft: mobilePadding.left,
          mobilePaddingRight: nextRight,
        },
        { debounce: true },
      );
    }
  };

  const handleToggleDayNight = () => {
    if (theme.isDark) {
      const target = lastLightThemeRef.current || 'paper-warm';
      void updateSettings({ mobileThemeId: target });
    } else {
      lastLightThemeRef.current = theme.id;
      void updateSettings({ mobileThemeId: 'night-soft' });
    }
  };

  // In-book search state
  const [searchInput, setSearchInput] = useState('');
  const [committedQuery, setCommittedQuery] = useState('');
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<TextSearchHit[]>([]);
  const searchSeqRef = useRef(0);

  useEffect(() => {
    searchSeqRef.current += 1;
    setSearchInput('');
    setCommittedQuery('');
    setSearchLoading(false);
    setSearchError(null);
    setSearchResults([]);
  }, [activeBookId]);

  const handleSearchSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const kw = searchInput.trim();
    if (!activeBookId || !kw) return;
    const seq = ++searchSeqRef.current;
    setCommittedQuery(kw);
    setSearchLoading(true);
    setSearchError(null);
    try {
      const hits = await api.searchInBook(activeBookId, kw);
      if (seq !== searchSeqRef.current) return;
      setSearchResults(hits);
    } catch (err) {
      if (seq !== searchSeqRef.current) return;
      setSearchResults([]);
      setSearchError(err instanceof Error ? err.message : String(err));
    } finally {
      if (seq === searchSeqRef.current) {
        setSearchLoading(false);
      }
    }
  };

  const showBars = visible && activeOverlay === null;
  const subtleCardBg = theme.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.035)';
  const subtleBtnBg = theme.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.05)';

  // Auto-read schedule estimates
  const currentSchedule = useMemo(
    () => computeAutoPageSchedule(settings, currentPageMetrics),
    [settings, currentPageMetrics],
  );
  const sampleSchedules = useMemo(
    () =>
      SAMPLE_PAGES.map((sample) => ({
        ...sample,
        schedule: computeAutoPageSchedule(settings, sample),
      })),
    [settings],
  );

  const canGoPrev = activeChapterIndex > 0 && chapters.length > 0 && !loadingChapter;
  const canGoNext =
    chapters.length > 0 && activeChapterIndex < chapters.length - 1 && !loadingChapter;
  const scrubberProgressPct =
    maxChapterIdx > 0 ? Math.min(100, Math.max(0, (displayIdx / maxChapterIdx) * 100)) : 0;

  return (
    <>
      {/* Top Overlay Bar */}
      <header
        aria-hidden={!showBars}
        className={`fixed top-0 inset-x-0 z-40 safe-pt border-b shadow-md transition-all duration-200 ease-out ${
          showBars
            ? 'translate-y-0 opacity-100 pointer-events-auto'
            : '-translate-y-full opacity-0 pointer-events-none'
        }`}
        style={{
          backgroundColor: theme.surface,
          borderColor: theme.border,
          color: theme.text,
        }}
      >
        <div className="h-[54px] px-1.5 flex items-center justify-between gap-1">
          <div className="flex items-center min-w-0 flex-1 gap-0.5">
            <button
              type="button"
              onClick={onBackToShelf}
              aria-label="返回书架"
              className="w-9 h-10 shrink-0 rounded-full flex items-center justify-center active:opacity-70 transition-opacity"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div className="min-w-0 flex-1 flex flex-col justify-center">
              <h1 className="text-[14px] font-semibold leading-tight truncate min-w-0">
                {activeBook?.title ?? '未打开书籍'}
              </h1>
              {activeBookId &&
                (isCurrentMemorizing || isCurrentMemorized || aiReadyOrPreview) && (
                  <button
                    type="button"
                    onClick={() => (onOpenAiMemory ? onOpenAiMemory() : onSetOverlay('ai'))}
                    className="mt-0.5 self-start max-w-full inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[10px] leading-none font-medium border active:opacity-70 transition-opacity whitespace-nowrap"
                    style={
                      isCurrentMemorizing
                        ? {
                            backgroundColor: theme.isDark
                              ? 'rgba(245, 158, 11, 0.18)'
                              : 'rgba(245, 158, 11, 0.12)',
                            borderColor: theme.isDark
                              ? 'rgba(251, 191, 36, 0.35)'
                              : 'rgba(217, 119, 6, 0.28)',
                            color: theme.isDark ? '#FBBF24' : '#B45309',
                          }
                        : isCurrentMemorized
                          ? {
                              backgroundColor: theme.isDark
                                ? 'rgba(16, 185, 129, 0.16)'
                                : 'rgba(16, 185, 129, 0.11)',
                              borderColor: theme.isDark
                                ? 'rgba(52, 211, 153, 0.32)'
                                : 'rgba(5, 150, 105, 0.24)',
                              color: theme.isDark ? '#34D399' : '#047857',
                            }
                          : {
                              backgroundColor: subtleBtnBg,
                              borderColor: theme.border,
                              color: theme.secondary,
                            }
                    }
                  >
                    {isCurrentMemorizing ? (
                      <>
                        <Loader2 className="w-2.5 h-2.5 animate-spin shrink-0" />
                        <span>记忆中…</span>
                      </>
                    ) : isCurrentMemorized ? (
                      <>
                        <Sparkles className="w-2.5 h-2.5 shrink-0" />
                        <span>已记忆</span>
                      </>
                    ) : (
                      <span>未记忆</span>
                    )}
                  </button>
                )}
            </div>
          </div>

          <div className="flex items-center shrink-0 gap-0.5">
            <button
              type="button"
              onClick={() => onSetOverlay('ai')}
              disabled={!activeBookId}
              aria-label="AI 伴读"
              className="relative w-9 h-10 rounded-full flex items-center justify-center active:opacity-70 disabled:opacity-40 transition-opacity"
              style={isCurrentMemorized || isAnyMemorizing ? { color: theme.accent } : undefined}
            >
              <Sparkles className="w-[18px] h-[18px]" />
              {isAnyMemorizing ? (
                <span
                  className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full animate-pulse"
                  style={{
                    backgroundColor: '#F59E0B',
                    boxShadow: `0 0 0 1.5px ${theme.surface}`,
                  }}
                />
              ) : isCurrentMemorized ? (
                <span
                  className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full"
                  style={{
                    backgroundColor: '#10B981',
                    boxShadow: `0 0 0 1.5px ${theme.surface}`,
                  }}
                />
              ) : null}
            </button>

            <button
              type="button"
              onClick={() => openCharacterBook()}
              disabled={!activeBookId}
              aria-label="人物志"
              title="人物志"
              className="relative w-9 h-10 rounded-full flex items-center justify-center active:opacity-70 disabled:opacity-40 transition-opacity"
            >
              <Users className="w-[18px] h-[18px]" />
            </button>
            <button
              type="button"
              onClick={() => {
                setVoiceFocusRole(null);
                onSetOverlay('voices');
              }}
              disabled={!activeBookId}
              aria-label="音色"
              title="音色库"
              className="relative w-9 h-10 rounded-full flex items-center justify-center active:opacity-70 disabled:opacity-40 transition-opacity"
            >
              <Volume2 className="w-[18px] h-[18px]" />
            </button>
            <button
              type="button"
              onClick={() => void loadChapter(activeChapterIndex, true)}
              disabled={!activeBookId || loadingChapter}
              aria-label="刷新当前章"
              className="w-9 h-10 rounded-full flex items-center justify-center active:opacity-70 disabled:opacity-40 transition-opacity"
            >
              <RefreshCw className={`w-[18px] h-[18px] ${loadingChapter ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => void createBookmark(activeBook?.scrollRatio ?? 0)}
              disabled={!activeBookId}
              aria-label="添加书签"
              className="w-9 h-10 rounded-full flex items-center justify-center active:opacity-70 disabled:opacity-40 transition-opacity"
              style={hasBookmarkInCurrent ? { color: theme.accent } : undefined}
            >
              <Bookmark
                className="w-[18px] h-[18px]"
                fill={hasBookmarkInCurrent ? theme.accent : 'none'}
              />
            </button>
            <button
              type="button"
              onClick={() => onSetOverlay('search')}
              disabled={!activeBookId}
              aria-label="全书搜索"
              className="w-9 h-10 rounded-full flex items-center justify-center active:opacity-70 disabled:opacity-40 transition-opacity"
            >
              <Search className="w-[18px] h-[18px]" />
            </button>
          </div>
        </div>
      </header>

      {/* Bottom Tomato-style Dock */}
      <footer
        aria-hidden={!showBars}
        className={`fixed bottom-0 inset-x-0 z-40 safe-pb border-t shadow-[0_-6px_24px_rgba(0,0,0,0.12)] transition-all duration-200 ease-out ${
          showBars
            ? 'translate-y-0 opacity-100 pointer-events-auto'
            : 'translate-y-full opacity-0 pointer-events-none'
        }`}
        style={{
          backgroundColor: theme.surface,
          borderColor: theme.border,
          color: theme.text,
        }}
      >
        {/* Floating chapter preview pill while dragging scrubber */}
        {showBars && scrubberIdx !== null && (
          <div className="pointer-events-none absolute -top-14 inset-x-0 flex justify-center px-6">
            <div
              className="max-w-full rounded-full px-4 py-2 shadow-lg border text-xs flex items-center gap-2"
              style={{
                backgroundColor: theme.surface,
                borderColor: theme.border,
                color: theme.text,
              }}
            >
              <span className="font-semibold truncate max-w-[62vw]">
                {scrubberChapter?.title ?? `第 ${displayIdx + 1} 章`}
              </span>
              {chapters.length > 0 && (
                <span className="shrink-0 tabular-nums" style={{ color: theme.secondary }}>
                  {displayIdx + 1}/{chapters.length}
                </span>
              )}
            </div>
          </div>
        )}

        {/* Chapter Scrubber Row */}
        <div className="px-2 pt-2 pb-1 flex items-center gap-1">
          <button
            type="button"
            disabled={!canGoPrev}
            onClick={() => void loadChapter(activeChapterIndex - 1, false, 0)}
            className="h-10 px-2.5 shrink-0 rounded-lg text-[13px] font-medium flex items-center gap-0.5 active:opacity-70 disabled:opacity-35 transition-opacity"
          >
            <ChevronLeft className="w-4 h-4 -ml-0.5" />
            <span>上一章</span>
          </button>

          <div className="relative flex-1 min-w-0 h-10 flex items-center px-1">
            <div
              className="w-full h-1 rounded-full overflow-hidden pointer-events-none"
              style={{
                backgroundColor: theme.isDark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.12)',
              }}
            >
              <div
                className="h-full rounded-full transition-[width] duration-75"
                style={{ width: `${scrubberProgressPct}%`, backgroundColor: theme.accent }}
              />
            </div>
            <input
              type="range"
              aria-label="章节进度"
              min={0}
              max={maxChapterIdx}
              step={1}
              value={displayIdx}
              disabled={chapters.length <= 1 || loadingChapter}
              onPointerDown={() => {
                isPointerDraggingRef.current = true;
              }}
              onTouchStart={() => {
                isPointerDraggingRef.current = true;
              }}
              onMouseDown={() => {
                isPointerDraggingRef.current = true;
              }}
              onChange={(e) => {
                const next = Number(e.target.value);
                scrubberRef.current = next;
                setScrubberIdx(next);
                if (!isPointerDraggingRef.current) {
                  commitScrubber(next);
                }
              }}
              onPointerUp={() => commitScrubber()}
              onPointerCancel={() => cancelScrubber()}
              onTouchEnd={() => commitScrubber()}
              onTouchCancel={() => cancelScrubber()}
              onMouseUp={() => commitScrubber()}
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer disabled:cursor-default"
            />
            <div
              className="pointer-events-none absolute top-1/2 w-4 h-4 rounded-full shadow-md border-2 border-white -translate-y-1/2 -translate-x-1/2 transition-[left] duration-75"
              style={{
                left: `calc(4px + (100% - 8px) * ${scrubberProgressPct / 100})`,
                backgroundColor: theme.accent,
                opacity: chapters.length > 0 ? 1 : 0.35,
              }}
            />
          </div>

          <button
            type="button"
            disabled={!canGoNext}
            onClick={() => void loadChapter(activeChapterIndex + 1, false, 0)}
            className="h-10 px-2.5 shrink-0 rounded-lg text-[13px] font-medium flex items-center gap-0.5 active:opacity-70 disabled:opacity-35 transition-opacity"
          >
            <span>下一章</span>
            <ChevronRight className="w-4 h-4 -mr-0.5" />
          </button>
        </div>

        {/* 6-Button Navigation Dock */}
        <nav className="grid grid-cols-6 px-1 pb-1">
          <button
            type="button"
            onClick={onOpenToc}
            className="min-h-[52px] flex flex-col items-center justify-center gap-1 rounded-xl active:opacity-65 transition-opacity"
          >
            <List className="w-5 h-5" />
            <span className="text-[11px] leading-none whitespace-nowrap">目录</span>
          </button>

          <button
            type="button"
            onClick={() => onSetOverlay('autoread')}
            className="relative min-h-[52px] flex flex-col items-center justify-center gap-1 rounded-xl active:opacity-65 transition-opacity"
            style={autoScroll ? { color: theme.accent } : undefined}
          >
            <span className="relative flex items-center justify-center">
              <Timer className="w-5 h-5" />
              {autoScroll && (
                <span
                  className="absolute -top-0.5 -right-1 w-2 h-2 rounded-full"
                  style={{
                    backgroundColor: theme.accent,
                    boxShadow: `0 0 0 2px ${theme.surface}`,
                  }}
                />
              )}
            </span>
            <span className="text-[11px] leading-none whitespace-nowrap">自动阅读</span>
          </button>

          <button
            type="button"
            onClick={() => onSetOverlay('tts')}
            className="relative min-h-[52px] flex flex-col items-center justify-center gap-1 rounded-xl active:opacity-65 transition-opacity"
            style={ttsActive ? { color: theme.accent } : undefined}
          >
            <span className="relative flex items-center justify-center">
              <Headphones className="w-5 h-5" />
              {ttsActive && (
                <span
                  className="absolute -top-0.5 -right-1 w-2 h-2 rounded-full"
                  style={{
                    backgroundColor: theme.accent,
                    boxShadow: `0 0 0 2px ${theme.surface}`,
                  }}
                />
              )}
            </span>
            <span className="text-[11px] leading-none whitespace-nowrap">听书</span>
          </button>

          <button
            type="button"
            onClick={handleToggleDayNight}
            className="min-h-[52px] flex flex-col items-center justify-center gap-1 rounded-xl active:opacity-65 transition-opacity"
          >
            {theme.isDark ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
            <span className="text-[11px] leading-none whitespace-nowrap">{theme.isDark ? '日间' : '夜间'}</span>
          </button>

          <button
            type="button"
            onClick={() => onSetOverlay('settings')}
            className="min-h-[52px] flex flex-col items-center justify-center gap-1 rounded-xl active:opacity-65 transition-opacity"
          >
            <SlidersHorizontal className="w-5 h-5" />
            <span className="text-[11px] leading-none whitespace-nowrap">设置</span>
          </button>

          <button
            type="button"
            onClick={onOpenSources}
            className="min-h-[52px] flex flex-col items-center justify-center gap-1 rounded-xl active:opacity-65 transition-opacity"
          >
            <Database className="w-5 h-5" />
            <span className="text-[11px] leading-none whitespace-nowrap">书源</span>
          </button>
        </nav>
      </footer>

      {/* Reading Settings Bottom Sheet */}
      <MobileSheet
        open={activeOverlay === 'settings'}
        onClose={() => onSetOverlay(null)}
        title="阅读设置"
        surfaceBg={theme.surface}
        textColor={theme.text}
        borderColor={theme.border}
      >
        <div className="px-4 py-3 space-y-5">
          {/* Brightness */}
          <div className="flex items-center gap-3">
            <SunDim className="w-4 h-4 shrink-0" style={{ color: theme.secondary }} />
            <input
              type="range"
              aria-label="屏幕亮度"
              min={0.35}
              max={1.0}
              step={0.05}
              value={settings.mobileBrightness}
              onChange={(e) => void updateSettings({ mobileBrightness: Number(e.target.value) })}
              className="flex-1 min-w-0 h-8 cursor-pointer"
              style={{ accentColor: theme.accent }}
            />
            <Sun className="w-4 h-4 shrink-0" style={{ color: theme.secondary }} />
            <span
              className="w-10 text-right text-xs tabular-nums shrink-0"
              style={{ color: theme.secondary }}
            >
              {Math.round(settings.mobileBrightness * 100)}%
            </span>
          </div>

          {/* Font Size */}
          <div className="flex items-center gap-3">
            <span className="text-xs w-10 shrink-0" style={{ color: theme.secondary }}>
              字号
            </span>
            <div className="flex-1 flex items-center gap-2 min-w-0">
              <button
                type="button"
                disabled={settings.mobileFontSize <= 14}
                onClick={() =>
                  void updateSettings({
                    mobileFontSize: Math.max(14, settings.mobileFontSize - 1),
                  })
                }
                className="flex-1 min-h-[42px] rounded-xl text-sm font-semibold active:opacity-75 disabled:opacity-35 transition-opacity"
                style={{ backgroundColor: subtleBtnBg }}
              >
                A-
              </button>
              <span
                className="min-w-[54px] h-[42px] px-2 rounded-xl flex items-center justify-center text-sm font-semibold tabular-nums"
                style={{ backgroundColor: subtleCardBg, color: theme.text }}
              >
                {settings.mobileFontSize}px
              </span>
              <button
                type="button"
                disabled={settings.mobileFontSize >= 30}
                onClick={() =>
                  void updateSettings({
                    mobileFontSize: Math.min(30, settings.mobileFontSize + 1),
                  })
                }
                className="flex-1 min-h-[42px] rounded-xl text-sm font-semibold active:opacity-75 disabled:opacity-35 transition-opacity"
                style={{ backgroundColor: subtleBtnBg }}
              >
                A+
              </button>
            </div>
          </div>

          {/* Line Height Presets */}
          <div className="flex items-center gap-3">
            <span className="text-xs w-10 shrink-0" style={{ color: theme.secondary }}>
              行距
            </span>
            <div className="flex-1 grid grid-cols-3 gap-2 min-w-0">
              {LINE_HEIGHT_PRESETS.map((preset) => {
                const active = Math.abs(settings.mobileLineHeight - preset.value) < 0.05;
                return (
                  <button
                    key={preset.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => void updateSettings({ mobileLineHeight: preset.value })}
                    className="min-h-[40px] rounded-xl text-xs font-medium border transition-colors active:opacity-80"
                    style={{
                      backgroundColor: active ? theme.accent : subtleBtnBg,
                      borderColor: active ? theme.accent : 'transparent',
                      color: active ? '#FFFFFF' : theme.text,
                    }}
                  >
                    {preset.label} {preset.value}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Paragraph Indent 3-way Switch */}
          <div className="flex items-center gap-3">
            <span className="text-xs w-10 shrink-0" style={{ color: theme.secondary }}>
              缩进
            </span>
            <div className="flex-1 grid grid-cols-3 gap-2 min-w-0">
              {(
                [
                  { label: '不缩进', indent: false, skipFirst: false },
                  { label: '全段空两格', indent: true, skipFirst: false },
                  { label: '首段不空', indent: true, skipFirst: true },
                ] as const
              ).map((opt) => {
                const active =
                  settings.textIndent === opt.indent &&
                  (opt.indent ? settings.mobileSkipFirstIndent === opt.skipFirst : true);
                return (
                  <button
                    key={opt.label}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      void updateSettings({
                        textIndent: opt.indent,
                        mobileSkipFirstIndent: opt.skipFirst,
                      })
                    }
                    className="min-h-[40px] rounded-xl text-xs font-medium border transition-colors active:opacity-80 whitespace-nowrap"
                    style={{
                      backgroundColor: active ? theme.accent : subtleBtnBg,
                      borderColor: active ? theme.accent : 'transparent',
                      color: active ? '#FFFFFF' : theme.text,
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Font & Weight Entry */}
          <div className="flex items-center gap-3">
            <span className="text-xs w-10 shrink-0" style={{ color: theme.secondary }}>
              字体
            </span>
            <button
              type="button"
              onClick={() => onSetOverlay('fonts')}
              className="flex-1 min-w-0 min-h-[42px] px-3 rounded-xl border flex items-center justify-between gap-2 text-left active:opacity-75 transition-opacity"
              style={{
                backgroundColor: subtleCardBg,
                borderColor: theme.border,
                color: theme.text,
              }}
            >
              <span className="flex items-center gap-1.5 min-w-0">
                <Type className="w-3.5 h-3.5 shrink-0" style={{ color: theme.accent }} />
                <span className="text-xs font-medium truncate">{currentFontLabel}</span>
                <span
                  className="text-[10px] px-1.5 py-0.5 rounded-md shrink-0"
                  style={{ backgroundColor: subtleBtnBg, color: theme.secondary }}
                >
                  {currentWeightLabel}
                </span>
              </span>
              <ChevronRight className="w-4 h-4 shrink-0 opacity-60" />
            </button>
          </div>

          {/* Paragraph Gap & Independent Left/Right Margins */}
          <div className="space-y-3">
            <div className="flex items-center gap-3">
              <span className="text-xs w-10 shrink-0" style={{ color: theme.secondary }}>
                段距
              </span>
              <input
                type="range"
                aria-label="段落间距"
                min={6}
                max={26}
                step={2}
                value={settings.mobileParagraphGap}
                onChange={(e) =>
                  void updateSettings({ mobileParagraphGap: Number(e.target.value) })
                }
                className="flex-1 min-w-0 h-8 cursor-pointer"
                style={{ accentColor: theme.accent }}
              />
              <span
                className="w-10 text-right text-xs tabular-nums shrink-0"
                style={{ color: theme.secondary }}
              >
                {settings.mobileParagraphGap}px
              </span>
            </div>

            <div
              className="rounded-2xl border p-3 space-y-2.5"
              style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium" style={{ color: theme.secondary }}>
                  左右屏幕边距
                </span>
                <button
                  type="button"
                  aria-pressed={syncSidePadding}
                  onClick={() => {
                    const next = !syncSidePadding;
                    setSyncSidePadding(next);
                    if (next && mobilePadding.left !== mobilePadding.right) {
                      const avg = Math.round((mobilePadding.left + mobilePadding.right) / 2);
                      void updateSettings({
                        mobilePaddingX: avg,
                        mobilePaddingLeft: avg,
                        mobilePaddingRight: avg,
                      });
                    }
                  }}
                  className="min-h-[30px] px-2.5 rounded-full text-[11px] font-medium border inline-flex items-center gap-1 active:opacity-75 transition-opacity"
                  style={{
                    backgroundColor: syncSidePadding ? theme.accent : theme.surface,
                    borderColor: syncSidePadding ? theme.accent : theme.border,
                    color: syncSidePadding ? '#FFFFFF' : theme.secondary,
                  }}
                >
                  {syncSidePadding ? (
                    <Link2 className="w-3 h-3 shrink-0" />
                  ) : (
                    <Unlink2 className="w-3 h-3 shrink-0" />
                  )}
                  <span>{syncSidePadding ? '左右同步' : '独立调节'}</span>
                </button>
              </div>

              <div className="flex items-center gap-3">
                <span className="text-xs w-12 shrink-0" style={{ color: theme.secondary }}>
                  左边距
                </span>
                <input
                  type="range"
                  aria-label="左边距"
                  min={0}
                  max={48}
                  step={1}
                  value={mobilePadding.left}
                  onChange={(e) => handleMobileLeftPaddingChange(Number(e.target.value))}
                  className="flex-1 min-w-0 h-8 cursor-pointer"
                  style={{ accentColor: theme.accent }}
                />
                <span
                  className="w-10 text-right text-xs tabular-nums shrink-0"
                  style={{ color: theme.secondary }}
                >
                  {mobilePadding.left}px
                </span>
              </div>

              <div className="flex items-center gap-3">
                <span className="text-xs w-12 shrink-0" style={{ color: theme.secondary }}>
                  右边距
                </span>
                <input
                  type="range"
                  aria-label="右边距"
                  min={0}
                  max={48}
                  step={1}
                  value={mobilePadding.right}
                  onChange={(e) => handleMobileRightPaddingChange(Number(e.target.value))}
                  className="flex-1 min-w-0 h-8 cursor-pointer"
                  style={{ accentColor: theme.accent }}
                />
                <span
                  className="w-10 text-right text-xs tabular-nums shrink-0"
                  style={{ color: theme.secondary }}
                >
                  {mobilePadding.right}px
                </span>
              </div>
            </div>
          </div>

          {/* 6 Theme Swatches */}
          <div className="space-y-2">
            <div className="text-xs" style={{ color: theme.secondary }}>
              阅读背景
            </div>
            <div className="grid grid-cols-6 gap-2">
              {MOBILE_READING_THEMES.map((t) => {
                const active = t.id === settings.mobileThemeId;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => void updateSettings({ mobileThemeId: t.id })}
                    className="min-h-[48px] rounded-xl flex flex-col items-center justify-center gap-0.5 border transition-transform active:scale-95"
                    style={{
                      backgroundColor: t.bg,
                      color: t.text,
                      borderColor: active ? theme.accent : t.border,
                      boxShadow: active ? `0 0 0 2px ${theme.accent}` : undefined,
                    }}
                    aria-label={t.name}
                    aria-pressed={active}
                  >
                    <span className="text-[11px] font-semibold leading-none">{t.shortName}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 4 Page-Turn Mode Pills */}
          <div className="space-y-2">
            <div className="text-xs" style={{ color: theme.secondary }}>
              翻页模式
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {PAGE_TURN_OPTIONS.map((opt) => {
                const active = settings.mobilePageTurnMode === opt.mode;
                return (
                  <button
                    key={opt.mode}
                    type="button"
                    onClick={() => void updateSettings({ mobilePageTurnMode: opt.mode })}
                    className="min-h-[40px] px-1 rounded-xl text-xs font-medium border transition-colors active:opacity-80"
                    style={{
                      backgroundColor: active ? theme.accent : subtleBtnBg,
                      borderColor: active ? theme.accent : 'transparent',
                      color: active ? '#FFFFFF' : theme.text,
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Toggles */}
          <div
            className="rounded-2xl overflow-hidden border"
            style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
          >
            <ToggleRow
              label="显示章节标题"
              checked={settings.showChapterTitle}
              onChange={(val) => void updateSettings({ showChapterTitle: val })}
              accentColor={theme.accent}
              borderColor={theme.border}
              textColor={theme.text}
              secondaryColor={theme.secondary}
              isDark={theme.isDark}
            />
            <ToggleRow
              label="阅读时屏幕常亮"
              checked={settings.mobileKeepScreenOn}
              onChange={(val) => void updateSettings({ mobileKeepScreenOn: val })}
              accentColor={theme.accent}
              borderColor={theme.border}
              textColor={theme.text}
              secondaryColor={theme.secondary}
              isDark={theme.isDark}
            />
          </div>

          {/* OLED Burn-in Protection Quick Card */}
          <div
            className="rounded-2xl overflow-hidden border"
            style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
          >
            <ToggleRow
              label="OLED 防烧屏保护"
              description={describeBurnInProtection(settings)}
              checked={settings.mobileBurnInEnabled}
              onChange={(val) => void updateSettings({ mobileBurnInEnabled: val })}
              accentColor={theme.accent}
              borderColor={theme.border}
              textColor={theme.text}
              secondaryColor={theme.secondary}
              isDark={theme.isDark}
            />
            {settings.mobileBurnInEnabled && (
              <div className="px-3.5 py-3 space-y-2.5">
                <div className="grid grid-cols-3 gap-2">
                  {BURN_IN_PRESETS.map((preset) => {
                    const active = settings.mobileBurnInPreset === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => void updateSettings(getBurnInPresetPatch(preset.id))}
                        className="min-h-[38px] px-2 rounded-xl text-xs font-medium border transition-colors active:opacity-80"
                        style={{
                          backgroundColor: active ? theme.accent : subtleBtnBg,
                          borderColor: active ? theme.accent : 'transparent',
                          color: active ? '#FFFFFF' : theme.text,
                        }}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  onClick={() => onSetOverlay('oled')}
                  className="w-full min-h-[40px] px-3 rounded-xl text-xs font-medium flex items-center justify-between border active:opacity-75 transition-opacity"
                  style={{
                    backgroundColor: theme.surface,
                    borderColor: theme.border,
                    color: theme.text,
                  }}
                >
                  <span className="flex items-center gap-1.5">
                    <Shield className="w-3.5 h-3.5" style={{ color: theme.accent }} />
                    <span>详细设置与像素养护</span>
                  </span>
                  <ChevronRight className="w-4 h-4 opacity-60" />
                </button>
              </div>
            )}
          </div>
        </div>
      </MobileSheet>

      {/* OLED Burn-in Protection Detail Bottom Sheet */}
      <MobileSheet
        open={activeOverlay === 'oled'}
        onClose={() => onSetOverlay('settings')}
        title="OLED 防烧屏保护"
        maxHeightClass="max-h-[85dvh]"
        surfaceBg={theme.surface}
        textColor={theme.text}
        borderColor={theme.border}
      >
        <div className="px-4 py-3 space-y-4">
          <div
            className="rounded-2xl overflow-hidden border"
            style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
          >
            <ToggleRow
              label="启用 OLED 防烧屏保护"
              description={describeBurnInProtection(settings)}
              checked={settings.mobileBurnInEnabled}
              onChange={(val) => void updateSettings({ mobileBurnInEnabled: val })}
              accentColor={theme.accent}
              borderColor={theme.border}
              textColor={theme.text}
              secondaryColor={theme.secondary}
              isDark={theme.isDark}
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs" style={{ color: theme.secondary }}>
              <span>保护档位预设</span>
              {settings.mobileBurnInEnabled && settings.mobileBurnInPixelShift && (
                <span className="font-mono tabular-nums text-[11px]" style={{ color: theme.accent }}>
                  当前偏移 ({burnInShift?.x ?? 0}px, {burnInShift?.y ?? 0}px)
                </span>
              )}
            </div>
            <div className="grid grid-cols-3 gap-2">
              {BURN_IN_PRESETS.map((preset) => {
                const active =
                  settings.mobileBurnInEnabled && settings.mobileBurnInPreset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => void updateSettings(getBurnInPresetPatch(preset.id))}
                    className="min-h-[58px] px-2 py-2 rounded-xl border text-center flex flex-col items-center justify-center gap-1 transition-colors active:opacity-80"
                    style={{
                      backgroundColor: active ? theme.accent : subtleCardBg,
                      borderColor: active ? theme.accent : theme.border,
                      color: active ? '#FFFFFF' : theme.text,
                    }}
                  >
                    <span className="text-xs font-semibold leading-tight">{preset.label}</span>
                    <span
                      className="text-[10px] leading-tight"
                      style={{ color: active ? 'rgba(255,255,255,0.85)' : theme.secondary }}
                    >
                      {preset.desc}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Pixel Shift */}
          <div
            className="rounded-2xl overflow-hidden border"
            style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
          >
            <ToggleRow
              label="像素微偏移"
              description="按 16 点零均值轨道缓慢微移正文与状态栏"
              checked={settings.mobileBurnInPixelShift}
              onChange={(val) =>
                void updateSettings({
                  mobileBurnInPixelShift: val,
                  mobileBurnInPreset: 'custom',
                })
              }
              accentColor={theme.accent}
              borderColor={theme.border}
              textColor={theme.text}
              secondaryColor={theme.secondary}
              isDark={theme.isDark}
            />
            {settings.mobileBurnInPixelShift && (
              <div className="px-3.5 py-3 space-y-3" style={{ borderColor: theme.border }}>
                <div className="flex items-center gap-3">
                  <span className="text-xs w-16 shrink-0" style={{ color: theme.secondary }}>
                    偏移幅度
                  </span>
                  <input
                    type="range"
                    aria-label="偏移幅度"
                    min={1}
                    max={8}
                    step={1}
                    value={settings.mobileBurnInShiftAmplitudePx}
                    onChange={(e) =>
                      void updateSettings(
                        {
                          mobileBurnInShiftAmplitudePx: Number(e.target.value),
                          mobileBurnInPreset: 'custom',
                        },
                        { debounce: true },
                      )
                    }
                    className="flex-1 min-w-0 h-8 cursor-pointer"
                    style={{ accentColor: theme.accent }}
                  />
                  <span
                    className="w-11 text-right text-xs tabular-nums shrink-0"
                    style={{ color: theme.secondary }}
                  >
                    ±{settings.mobileBurnInShiftAmplitudePx}px
                  </span>
                </div>

                <div className="flex items-center gap-3">
                  <span className="text-xs w-16 shrink-0" style={{ color: theme.secondary }}>
                    移动周期
                  </span>
                  <input
                    type="range"
                    aria-label="移动周期"
                    min={15}
                    max={180}
                    step={15}
                    value={Math.min(180, settings.mobileBurnInShiftIntervalSec)}
                    onChange={(e) =>
                      void updateSettings(
                        {
                          mobileBurnInShiftIntervalSec: Number(e.target.value),
                          mobileBurnInPreset: 'custom',
                        },
                        { debounce: true },
                      )
                    }
                    className="flex-1 min-w-0 h-8 cursor-pointer"
                    style={{ accentColor: theme.accent }}
                  />
                  <span
                    className="w-11 text-right text-xs tabular-nums shrink-0"
                    style={{ color: theme.secondary }}
                  >
                    {settings.mobileBurnInShiftIntervalSec}s
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Immersive & Reading Status Bar */}
          <div
            className="rounded-2xl overflow-hidden border"
            style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
          >
            <ToggleRow
              label="沉浸全屏"
              description="阅读时隐藏 Android 系统状态栏与导航条（边缘滑动可呼出）"
              checked={settings.mobileBurnInImmersive}
              onChange={(val) =>
                void updateSettings({
                  mobileBurnInImmersive: val,
                  mobileBurnInPreset: 'custom',
                })
              }
              accentColor={theme.accent}
              borderColor={theme.border}
              textColor={theme.text}
              secondaryColor={theme.secondary}
              isDark={theme.isDark}
            />
            <div className="px-3.5 py-3 space-y-2" style={{ borderColor: theme.border }}>
              <div className="text-xs" style={{ color: theme.secondary }}>
                阅读页眉 / 页脚状态栏
              </div>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { label: '常规显示', hide: false, dim: false },
                    { label: '自动淡化', hide: false, dim: true },
                    { label: '完全隐藏', hide: true, dim: true },
                  ] as const
                ).map((opt) => {
                  const active = settings.mobileBurnInHideStatusBar
                    ? opt.hide
                    : !opt.hide && settings.mobileBurnInDimChrome === opt.dim;
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        void updateSettings({
                          mobileBurnInHideStatusBar: opt.hide,
                          mobileBurnInDimChrome: opt.dim,
                          mobileBurnInPreset: 'custom',
                        })
                      }
                      className="min-h-[38px] rounded-xl text-xs font-medium border transition-colors active:opacity-80"
                      style={{
                        backgroundColor: active ? theme.accent : subtleBtnBg,
                        borderColor: active ? theme.accent : 'transparent',
                        color: active ? '#FFFFFF' : theme.text,
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Idle Dim & OLED Soft Contrast */}
          <div
            className="rounded-2xl overflow-hidden border"
            style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
          >
            <ToggleRow
              label="静止自动降亮与释放常亮锁"
              description="无操作超时后自动压暗屏幕并允许系统正常息屏"
              checked={settings.mobileBurnInIdleDimEnabled}
              onChange={(val) =>
                void updateSettings({
                  mobileBurnInIdleDimEnabled: val,
                  mobileBurnInPreset: 'custom',
                })
              }
              accentColor={theme.accent}
              borderColor={theme.border}
              textColor={theme.text}
              secondaryColor={theme.secondary}
              isDark={theme.isDark}
            />
            {settings.mobileBurnInIdleDimEnabled && (
              <div className="px-3.5 py-3 space-y-3" style={{ borderColor: theme.border }}>
                <div className="flex items-center gap-3">
                  <span className="text-xs w-16 shrink-0" style={{ color: theme.secondary }}>
                    静止阈值
                  </span>
                  <input
                    type="range"
                    aria-label="静止阈值"
                    min={1}
                    max={15}
                    step={1}
                    value={Math.min(15, settings.mobileBurnInIdleMinutes)}
                    onChange={(e) =>
                      void updateSettings(
                        {
                          mobileBurnInIdleMinutes: Number(e.target.value),
                          mobileBurnInPreset: 'custom',
                        },
                        { debounce: true },
                      )
                    }
                    className="flex-1 min-w-0 h-8 cursor-pointer"
                    style={{ accentColor: theme.accent }}
                  />
                  <span
                    className="w-14 text-right text-xs tabular-nums shrink-0"
                    style={{ color: theme.secondary }}
                  >
                    {settings.mobileBurnInIdleMinutes} 分钟
                  </span>
                </div>

                <div className="flex items-center gap-3">
                  <span className="text-xs w-16 shrink-0" style={{ color: theme.secondary }}>
                    遮罩深度
                  </span>
                  <input
                    type="range"
                    aria-label="遮罩深度"
                    min={0.4}
                    max={0.9}
                    step={0.05}
                    value={Math.max(0.4, Math.min(0.9, settings.mobileBurnInIdleDimOpacity))}
                    onChange={(e) =>
                      void updateSettings(
                        {
                          mobileBurnInIdleDimOpacity: Number(e.target.value),
                          mobileBurnInPreset: 'custom',
                        },
                        { debounce: true },
                      )
                    }
                    className="flex-1 min-w-0 h-8 cursor-pointer"
                    style={{ accentColor: theme.accent }}
                  />
                  <span
                    className="w-14 text-right text-xs tabular-nums shrink-0"
                    style={{ color: theme.secondary }}
                  >
                    {Math.round(settings.mobileBurnInIdleDimOpacity * 100)}%
                  </span>
                </div>
              </div>
            )}
            <div className="border-t [&>button]:border-b-0" style={{ borderColor: theme.border }}>
              <ToggleRow
                label="OLED 柔和峰值对比度"
                description="轻度柔化高对比高光文字，减缓长期阅读子像素衰减"
                checked={settings.mobileBurnInOledSoftContrast}
                onChange={(val) =>
                  void updateSettings({
                    mobileBurnInOledSoftContrast: val,
                    mobileBurnInPreset: 'custom',
                  })
                }
                accentColor={theme.accent}
                borderColor={theme.border}
                textColor={theme.text}
                secondaryColor={theme.secondary}
                isDark={theme.isDark}
              />
            </div>
          </div>

          {onStartPixelRefresh && (
            <button
              type="button"
              onClick={onStartPixelRefresh}
              className="w-full min-h-[46px] px-4 rounded-2xl text-sm font-semibold text-white flex items-center justify-center gap-2 active:opacity-85 transition-opacity"
              style={{ backgroundColor: theme.accent }}
            >
              <Shield className="w-4 h-4" />
              <span>启动像素养护 / 残影舒缓（30s）</span>
            </button>
          )}
        </div>
      </MobileSheet>

      {/* Text-to-speech (listen in background) */}
      <MobileTtsSheet
        open={activeOverlay === 'tts'}
        onClose={() => onSetOverlay(null)}
        onCloseAll={onCloseAll}
        onOpenAiSettings={() => onSetOverlay('ai')}
        theme={theme}
        focusRole={ttsFocusRole ?? null}
        onInnerBackRef={ttsInnerBackRef}
        onOpenCharacterBook={(characterId, characterName) => openCharacterBook({ characterId, characterName })}
      />

      <VoiceLibrarySheet
        open={activeOverlay === 'voices'}
        onClose={() => onSetOverlay(null)}
        theme={theme}
        focusRole={voiceFocusRole}
        innerBackRef={voicesInnerBackRef}
        onOpenCharacterBook={(characterId, characterName) => {
          onSetOverlay(null);
          openCharacterBook({ characterId, characterName });
        }}
        onOpenAiCompanion={(tab) => {
          setVoiceFocusRole(null);
          openAiCompanion({ tab: tab ?? 'ask' });
        }}
      />

      {/* Reading Font & Weight Bottom Sheet */}
      <MobileSheet
        open={activeOverlay === 'fonts'}
        onClose={() => onSetOverlay('settings')}
        title="阅读字体与字重"
        maxHeightClass="max-h-[85dvh]"
        surfaceBg={theme.surface}
        textColor={theme.text}
        borderColor={theme.border}
      >
        <div className="px-4 py-3">
          <MobileFontPicker
            accentColor={theme.accent}
            surfaceBg={theme.surface}
            subtleCardBg={subtleCardBg}
            subtleBtnBg={subtleBtnBg}
            borderColor={theme.border}
            textColor={theme.text}
            secondaryColor={theme.secondary}
            onCustomFontsChange={setCustomFontsList}
          />
        </div>
      </MobileSheet>

      {/* Auto-Read Bottom Sheet */}
      <MobileSheet
        open={activeOverlay === 'autoread'}
        onClose={() => onSetOverlay(null)}
        title="自动阅读设置"
        surfaceBg={theme.surface}
        textColor={theme.text}
        borderColor={theme.border}
      >
        <div className="px-4 py-3 space-y-4">
          {/* Status & Primary CTA */}
          <div
            className="rounded-2xl p-3.5 border flex items-center justify-between gap-3"
            style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{
                    backgroundColor: autoScroll ? theme.accent : theme.secondary,
                  }}
                />
                <span className="text-sm font-semibold">
                  {autoScroll ? '正在自动阅读' : '已暂停'}
                </span>
              </div>
              <div className="text-[11px] mt-1 leading-snug" style={{ color: theme.secondary }}>
                {autoScroll
                  ? '已开启 · 关闭菜单后自动继续翻页'
                  : describeAutoReadMode(settings)}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                const starting = !autoScroll;
                toggleAutoScroll();
                if (starting) onCloseAll();
              }}
              className="shrink-0 min-h-[42px] px-4 rounded-xl text-xs font-semibold text-white flex items-center gap-1.5 shadow-sm active:opacity-85 transition-opacity"
              style={{ backgroundColor: theme.accent }}
            >
              {autoScroll ? (
                <>
                  <Pause className="w-3.5 h-3.5" />
                  <span>暂停自动阅读</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" />
                  <span>开始自动阅读</span>
                </>
              )}
            </button>
          </div>

          {/* 3 Mode Cards */}
          <div className="grid grid-cols-3 gap-2">
            {AUTO_MODE_OPTIONS.map((opt) => {
              const active = settings.autoPageMode === opt.mode;
              return (
                <button
                  key={opt.mode}
                  type="button"
                  onClick={() => void updateSettings({ autoPageMode: opt.mode })}
                  className="min-h-[60px] px-2 py-2.5 rounded-xl border text-center flex flex-col items-center justify-center gap-1 transition-colors active:opacity-80"
                  style={{
                    backgroundColor: active
                      ? theme.isDark
                        ? 'rgba(255, 106, 61, 0.16)'
                        : 'rgba(250, 84, 28, 0.10)'
                      : subtleCardBg,
                    borderColor: active ? theme.accent : theme.border,
                    color: active ? theme.accent : theme.text,
                  }}
                >
                  <span className="text-xs font-semibold leading-tight">{opt.label}</span>
                  <span
                    className="text-[10px] leading-tight"
                    style={{ color: active ? theme.accent : theme.secondary }}
                  >
                    {opt.desc}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Mode-Specific Controls */}
          <div
            className="rounded-2xl p-3.5 border space-y-3.5"
            style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
          >
            {settings.autoPageMode === 'fixed' && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span style={{ color: theme.secondary }}>每页停留时间</span>
                  <span className="font-semibold tabular-nums" style={{ color: theme.accent }}>
                    {formatSecShort(settings.autoPageInterval)} 秒/页
                  </span>
                </div>
                <input
                  type="range"
                  aria-label="每页停留时间"
                  min={0.5}
                  max={60}
                  step={0.5}
                  value={settings.autoPageInterval}
                  onChange={(e) =>
                    void updateSettings({ autoPageInterval: Number(e.target.value) })
                  }
                  className="w-full h-8 cursor-pointer"
                  style={{ accentColor: theme.accent }}
                />
                <div className="flex justify-between text-[10px]" style={{ color: theme.secondary }}>
                  <span>0.5s</span>
                  <span>60s</span>
                </div>
              </div>
            )}

            {settings.autoPageMode === 'chars' && (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span style={{ color: theme.secondary }}>阅读速度</span>
                    <span className="font-semibold tabular-nums" style={{ color: theme.accent }}>
                      {settings.autoPageCharsPerMin} 字/分
                    </span>
                  </div>
                  <input
                    type="range"
                    aria-label="阅读速度"
                    min={100}
                    max={1500}
                    step={25}
                    value={settings.autoPageCharsPerMin}
                    onChange={(e) =>
                      void updateSettings({ autoPageCharsPerMin: Number(e.target.value) })
                    }
                    className="w-full h-8 cursor-pointer"
                    style={{ accentColor: theme.accent }}
                  />
                </div>

                <div className="grid grid-cols-4 gap-2">
                  {CHAR_SPEED_PRESETS.map((speed) => {
                    const active = settings.autoPageCharsPerMin === speed;
                    return (
                      <button
                        key={speed}
                        type="button"
                        onClick={() => void updateSettings({ autoPageCharsPerMin: speed })}
                        className="min-h-[40px] rounded-xl text-xs font-medium tabular-nums border active:opacity-80"
                        style={{
                          backgroundColor: active
                            ? theme.isDark
                              ? 'rgba(255, 106, 61, 0.16)'
                              : 'rgba(250, 84, 28, 0.10)'
                            : subtleBtnBg,
                          borderColor: active ? theme.accent : 'transparent',
                          color: active ? theme.accent : theme.text,
                        }}
                      >
                        {speed}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {settings.autoPageMode === 'lines' && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span style={{ color: theme.secondary }}>每行阅读时长</span>
                  <span className="font-semibold tabular-nums" style={{ color: theme.accent }}>
                    {formatSecShort(settings.autoPageSecPerLine)} 秒/行
                  </span>
                </div>
                <input
                  type="range"
                  aria-label="每行阅读时长"
                  min={0.3}
                  max={6.0}
                  step={0.1}
                  value={settings.autoPageSecPerLine}
                  onChange={(e) =>
                    void updateSettings({ autoPageSecPerLine: Number(e.target.value) })
                  }
                  className="w-full h-8 cursor-pointer"
                  style={{ accentColor: theme.accent }}
                />
                <div className="flex justify-between text-[10px]" style={{ color: theme.secondary }}>
                  <span>0.3s/行</span>
                  <span>6.0s/行</span>
                </div>
              </div>
            )}

            {(settings.autoPageMode === 'chars' || settings.autoPageMode === 'lines') && (
              <div
                className="pt-3 border-t space-y-3"
                style={{ borderColor: theme.border }}
              >
                <div className="flex items-center gap-3">
                  <span className="text-xs w-16 shrink-0" style={{ color: theme.secondary }}>
                    翻页停顿
                  </span>
                  <input
                    type="range"
                    aria-label="翻页停顿"
                    min={0}
                    max={10}
                    step={0.5}
                    value={settings.autoPageExtraPause}
                    onChange={(e) =>
                      void updateSettings({ autoPageExtraPause: Number(e.target.value) })
                    }
                    className="flex-1 min-w-0 h-8 cursor-pointer"
                    style={{ accentColor: theme.accent }}
                  />
                  <span
                    className="w-10 text-right text-xs tabular-nums shrink-0"
                    style={{ color: theme.secondary }}
                  >
                    {formatSecShort(settings.autoPageExtraPause)}s
                  </span>
                </div>

                <div className="flex items-center gap-3">
                  <span className="text-xs w-16 shrink-0" style={{ color: theme.secondary }}>
                    最短间隔
                  </span>
                  <input
                    type="range"
                    aria-label="最短间隔"
                    min={0.5}
                    max={15}
                    step={0.5}
                    value={settings.autoPageMinInterval}
                    onChange={(e) => {
                      const nextMin = Number(e.target.value);
                      void updateSettings({
                        autoPageMinInterval: nextMin,
                        autoPageMaxInterval: Math.max(nextMin, settings.autoPageMaxInterval),
                      });
                    }}
                    className="flex-1 min-w-0 h-8 cursor-pointer"
                    style={{ accentColor: theme.accent }}
                  />
                  <span
                    className="w-10 text-right text-xs tabular-nums shrink-0"
                    style={{ color: theme.secondary }}
                  >
                    {formatSecShort(settings.autoPageMinInterval)}s
                  </span>
                </div>

                <div className="flex items-center gap-3">
                  <span className="text-xs w-16 shrink-0" style={{ color: theme.secondary }}>
                    最长间隔
                  </span>
                  <input
                    type="range"
                    aria-label="最长间隔"
                    min={5}
                    max={120}
                    step={1}
                    value={settings.autoPageMaxInterval}
                    onChange={(e) => {
                      const nextMax = Number(e.target.value);
                      void updateSettings({
                        autoPageMaxInterval: nextMax,
                        autoPageMinInterval: Math.min(nextMax, settings.autoPageMinInterval),
                      });
                    }}
                    className="flex-1 min-w-0 h-8 cursor-pointer"
                    style={{ accentColor: theme.accent }}
                  />
                  <span
                    className="w-10 text-right text-xs tabular-nums shrink-0"
                    style={{ color: theme.secondary }}
                  >
                    {formatSecShort(settings.autoPageMaxInterval)}s
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Countdown Toggle */}
          <div
            className="rounded-2xl overflow-hidden border"
            style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
          >
            <ToggleRow
              label="顶部显示倒计时与本页字数/行数"
              checked={settings.autoPageShowCountdown}
              onChange={(val) => void updateSettings({ autoPageShowCountdown: val })}
              accentColor={theme.accent}
              borderColor={theme.border}
              textColor={theme.text}
              secondaryColor={theme.secondary}
              isDark={theme.isDark}
            />
          </div>

          {/* Live Current Page Estimate & 3-Column Sample Preview */}
          <div
            className="rounded-2xl p-3.5 border space-y-3"
            style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
          >
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium" style={{ color: theme.secondary }}>
                  本页预估翻页节奏
                </span>
                {currentSchedule.clamped && (
                  <span
                    className="text-[10px] px-1.5 py-0.5 rounded-full"
                    style={{
                      backgroundColor: subtleBtnBg,
                      color: theme.accent,
                    }}
                  >
                    已按上下限保护
                  </span>
                )}
              </div>
              <div className="text-[13px] font-semibold tabular-nums leading-snug">
                当前页 {currentSchedule.visibleChars} 字 · {currentSchedule.visibleLines} 行 → 预计{' '}
                <span style={{ color: theme.accent }}>
                  {formatSecShort(currentSchedule.intervalSec)}s
                </span>{' '}
                后翻页
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 pt-1">
              {sampleSchedules.map((item) => (
                <div
                  key={item.label}
                  className="rounded-xl p-2 text-center border"
                  style={{
                    backgroundColor: theme.surface,
                    borderColor: theme.border,
                  }}
                >
                  <div className="text-[10px]" style={{ color: theme.secondary }}>
                    {item.label}
                  </div>
                  <div
                    className="text-xs font-semibold tabular-nums mt-0.5"
                    style={{ color: theme.accent }}
                  >
                    {formatSecShort(item.schedule.intervalSec)}s
                  </div>
                  <div
                    className="text-[10px] tabular-nums mt-0.5"
                    style={{ color: theme.secondary }}
                  >
                    {item.visibleChars}字/{item.visibleLines}行
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </MobileSheet>

      {/* In-Book Search Bottom Sheet */}
      <MobileSheet
        open={activeOverlay === 'search'}
        onClose={() => onSetOverlay(null)}
        title="全书搜索"
        maxHeightClass="max-h-[85dvh]"
        surfaceBg={theme.surface}
        textColor={theme.text}
        borderColor={theme.border}
      >
        <div className="flex flex-col">
          <form
            onSubmit={handleSearchSubmit}
            className="px-4 py-3 flex items-center gap-2 border-b sticky top-0 z-10"
            style={{ backgroundColor: theme.surface, borderColor: theme.border }}
          >
            <div className="relative flex-1 min-w-0">
              <Search
                className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                style={{ color: theme.secondary }}
              />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => {
                  searchSeqRef.current += 1;
                  setSearchInput(e.target.value);
                  setSearchLoading(false);
                  setSearchError(null);
                  setSearchResults([]);
                }}
                placeholder="输入关键词搜索全书..."
                enterKeyHint="search"
                className="w-full h-10 pl-9 pr-10 rounded-xl text-sm outline-none border"
                style={{
                  backgroundColor: subtleCardBg,
                  borderColor: theme.border,
                  color: theme.text,
                }}
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => {
                    searchSeqRef.current += 1;
                    setSearchInput('');
                    setSearchLoading(false);
                    setSearchError(null);
                    setSearchResults([]);
                  }}
                  aria-label="清空关键词"
                  className="absolute right-0 top-1/2 -translate-y-1/2 w-10 h-10 flex items-center justify-center rounded-full opacity-60 active:opacity-100"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <button
              type="submit"
              disabled={!activeBookId || !searchInput.trim()}
              className="h-10 px-4 shrink-0 rounded-xl text-xs font-semibold text-white active:opacity-85 disabled:opacity-45 transition-opacity"
              style={{ backgroundColor: theme.accent }}
            >
              搜索
            </button>
          </form>

          <div className="px-4 py-3 min-h-[180px]">
            {searchLoading && (
              <div
                className="py-10 flex flex-col items-center justify-center gap-2 text-xs"
                style={{ color: theme.secondary }}
              >
                <Loader2 className="w-5 h-5 animate-spin" style={{ color: theme.accent }} />
                <span>正在检索「{committedQuery}」...</span>
              </div>
            )}

            {!searchLoading && searchError && (
              <div
                className="p-3 rounded-xl text-xs border"
                style={{
                  backgroundColor: theme.isDark
                    ? 'rgba(239,68,68,0.12)'
                    : 'rgba(239,68,68,0.08)',
                  borderColor: theme.isDark
                    ? 'rgba(239,68,68,0.35)'
                    : 'rgba(239,68,68,0.28)',
                  color: theme.isDark ? '#FCA5A5' : '#B91C1C',
                }}
              >
                搜索失败：{searchError}
              </div>
            )}

            {!searchLoading && !searchError && !committedQuery && (
              <div
                className="py-12 text-center text-xs"
                style={{ color: theme.secondary }}
              >
                输入关键词后点击搜索，结果将在当前书籍的全部已缓存/本地章节中检索
              </div>
            )}

            {!searchLoading && !searchError && committedQuery && searchResults.length === 0 && (
              <div
                className="py-12 text-center text-xs"
                style={{ color: theme.secondary }}
              >
                未找到与「{committedQuery}」相关的内容
              </div>
            )}

            {!searchLoading && !searchError && searchResults.length > 0 && (
              <div className="space-y-2">
                <div className="text-[11px] pb-1" style={{ color: theme.secondary }}>
                  找到 {searchResults.length} 条结果
                </div>
                {searchResults.map((hit, idx) => (
                  <button
                    key={`${hit.chapterIndex}-${idx}`}
                    type="button"
                    onClick={() => {
                      void loadChapter(hit.chapterIndex, false, 0);
                      onCloseAll();
                    }}
                    className="w-full text-left p-3 rounded-xl border active:opacity-75 transition-opacity"
                    style={{
                      backgroundColor: subtleCardBg,
                      borderColor: theme.border,
                    }}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1">
                      <span
                        className="text-xs font-semibold truncate"
                        style={{ color: theme.accent }}
                      >
                        {hit.chapterTitle}
                      </span>
                      <span
                        className="text-[10px] shrink-0 tabular-nums"
                        style={{ color: theme.secondary }}
                      >
                        第 {hit.chapterIndex + 1} 章
                      </span>
                    </div>
                    <p
                      className="text-xs leading-relaxed line-clamp-3"
                      style={{ color: theme.text }}
                    >
                      {renderHighlightedSnippet(hit.snippet, committedQuery, theme.accent)}
                    </p>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </MobileSheet>
    </>
  );
};
