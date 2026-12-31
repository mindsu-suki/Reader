import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, BookOpenText, MessageSquare, Users, Volume2, Wand2 } from 'lucide-react';
import { useReaderStore } from '../../store/useReaderStore';
import { isAiConfigured } from '../../utils/aiHelpers';
import { formatTokenCount } from '../../utils/aiHelpers';
import { MobileSheet } from '../components/MobileSheet';
import type { MobileReadingTheme } from '../mobileThemes';
import { VoiceLibraryPanel } from './VoiceLibrarySheet';
import { AskPanel, type AskExternalPrompt } from './ai-companion/AskPanel';
import { CharacterBookView } from './ai-companion/CharacterBookView';
import { CharacterDetailView } from './ai-companion/CharacterDetailView';
import { EventDetailView } from './ai-companion/EventDetailView';
import { EventListView } from './ai-companion/EventListView';
import { MemoryOverviewPanel } from './ai-companion/MemoryOverviewPanel';
import { RebuildModal } from './ai-companion/RebuildModal';
import { RelationshipGraphView } from './ai-companion/RelationshipGraphView';
import { ToolsPanel } from './ai-companion/ToolsPanel';
import {
  openCharacterBook,
  type OpenCharacterVoiceEditorDetail,
} from './ai-companion/companionNav';

export type AiSheetTab = 'ask' | 'characters' | 'voices' | 'memory' | 'tools';

export interface MobileAiSheetProps {
  open: boolean;
  initialTab?: AiSheetTab;
  initialCharacterId?: string | null;
  initialFocusRole?: OpenCharacterVoiceEditorDetail | null;
  navigationNonce?: number;
  desktop?: boolean;
  onClose: () => void;
  onJumpToChapter?: (chapterIndex: number) => void;
  onOpenAiSettings?: () => void;
  onOpenVoiceLibrary?: (characterId?: string, characterName?: string) => void;
  backDismissRef?: React.MutableRefObject<(() => boolean) | null>;
  theme: MobileReadingTheme;
}

type SubRoute =
  | { kind: 'character'; id: string }
  | { kind: 'event'; id: string }
  | { kind: 'graph'; centerCharacterId?: string }
  | { kind: 'events'; characterId?: string };

type DeepAnalyzeOpts = {
  focusCharacterId?: string;
  focusEventId?: string;
  focusClueId?: string;
};

const PRIMARY_TABS: { id: AiSheetTab; label: string; icon: typeof MessageSquare }[] = [
  { id: 'ask', label: '伴读问答', icon: MessageSquare },
  { id: 'characters', label: '人物志', icon: Users },
  { id: 'voices', label: '音色', icon: Volume2 },
  { id: 'memory', label: '剧情记忆', icon: BookOpen },
  { id: 'tools', label: 'AI 工具', icon: Wand2 },
];

const SHEET_TITLE: Record<AiSheetTab, string> = {
  ask: 'AI 伴读 · 伴读问答',
  characters: 'AI 伴读 · 人物志',
  voices: 'AI 伴读 · 音色',
  memory: 'AI 伴读 · 剧情记忆',
  tools: 'AI 伴读 · AI 工具',
};

export const AI_PRIMARY_TAB_ITEMS = PRIMARY_TABS;

export const MobileAiSheet: React.FC<MobileAiSheetProps> = ({
  open,
  initialTab = 'ask',
  initialCharacterId,
  initialFocusRole,
  navigationNonce,
  desktop = false,
  onClose,
  onJumpToChapter,
  onOpenAiSettings,
  onOpenVoiceLibrary,
  backDismissRef,
  theme,
}) => {
  const activeBookId = useReaderStore((s) => s.activeBookId);
  const activeChapterIndex = useReaderStore((s) => s.activeChapterIndex);
  const settings = useReaderStore((s) => s.settings);
  const aiUsage = useReaderStore((s) => s.aiUsage);
  const loadChapter = useReaderStore((s) => s.loadChapter);
  const refreshAiUsage = useReaderStore((s) => s.refreshAiUsage);
  const refreshBookMemoryIndex = useReaderStore((s) => s.refreshBookMemoryIndex);

  const [tab, setTab] = useState<AiSheetTab>(initialTab);
  const [routeStack, setRouteStack] = useState<SubRoute[]>([]);
  const [rebuildOpen, setRebuildOpen] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const [externalPrompt, setExternalPrompt] = useState<AskExternalPrompt | null>(null);
  const [voiceFocusRole, setVoiceFocusRole] = useState<OpenCharacterVoiceEditorDetail | null>(null);
  const [voiceDetailOpen, setVoiceDetailOpen] = useState(false);

  const prevOpenRef = useRef(false);
  const prevInitialTabRef = useRef<AiSheetTab>(initialTab);
  const prevCharacterIdRef = useRef<string | null | undefined>(initialCharacterId);
  const prevFocusRoleSeqRef = useRef<number | undefined>(initialFocusRole?.seq);
  const prevNavigationNonceRef = useRef<number | undefined>(navigationNonce);
  const voicesInnerBackRef = useRef<(() => boolean) | null>(null);
  const routeStackRef = useRef<SubRoute[]>(routeStack);
  const rebuildOpenRef = useRef(rebuildOpen);
  const voiceViewRef = useRef({ tab, voiceDetailOpen });
  voiceViewRef.current = { tab, voiceDetailOpen };
  routeStackRef.current = routeStack;
  rebuildOpenRef.current = rebuildOpen;

  const pushCharacter = useCallback((id: string) => {
    if (!id) return;
    setRouteStack((prev) => [...prev, { kind: 'character', id }]);
  }, []);

  const pushEvent = useCallback((id: string) => {
    if (!id) return;
    setRouteStack((prev) => [...prev, { kind: 'event', id }]);
  }, []);

  const pushGraph = useCallback((centerCharacterId?: string) => {
    setRouteStack((prev) => [...prev, { kind: 'graph', centerCharacterId }]);
  }, []);

  const pushEvents = useCallback((characterId?: string) => {
    setRouteStack((prev) => [...prev, { kind: 'events', characterId }]);
  }, []);

  const popRoute = useCallback(() => {
    setRouteStack((prev) => (prev.length > 0 ? prev.slice(0, -1) : prev));
  }, []);

  // Sync initialTab when it changes, and sync tab/route when sheet opens or closes.
  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    const initialTabChanged = initialTab !== prevInitialTabRef.current;
    const initialCharacterChanged = initialCharacterId !== prevCharacterIdRef.current;
    const focusRoleChanged = initialFocusRole?.seq !== prevFocusRoleSeqRef.current;
    const navigationNonceChanged = navigationNonce !== prevNavigationNonceRef.current;
    prevOpenRef.current = open;
    prevInitialTabRef.current = initialTab;
    prevCharacterIdRef.current = initialCharacterId;
    prevFocusRoleSeqRef.current = initialFocusRole?.seq;
    prevNavigationNonceRef.current = navigationNonce;

    if (justOpened || navigationNonceChanged || (open && (initialCharacterChanged || focusRoleChanged))) {
      if (initialCharacterId) {
        setTab('characters');
        setRouteStack([{ kind: 'character', id: initialCharacterId }]);
        setVoiceFocusRole(null);
        setVoiceDetailOpen(false);
      } else if (initialTab === 'voices') {
        setTab('voices');
        setRouteStack([]);
        setVoiceFocusRole(
          initialFocusRole
            ? {
                characterId: initialFocusRole.characterId,
                characterName: initialFocusRole.characterName,
                seq: initialFocusRole.seq ?? Date.now() + Math.random(),
              }
            : null,
        );
        setVoiceDetailOpen(false);
      } else {
        setTab(initialTab);
        setRouteStack([]);
        setVoiceFocusRole(null);
        setVoiceDetailOpen(false);
      }
      setRebuildOpen(false);
      void refreshAiUsage();
      if (activeBookId) {
        void refreshBookMemoryIndex(activeBookId);
      }
    } else if (!open) {
      setRouteStack([]);
      setRebuildOpen(false);
      setExternalPrompt(null);
      setVoiceFocusRole(null);
      setVoiceDetailOpen(false);
    } else if (initialTabChanged) {
      setTab(initialTab);
      if (initialTab !== 'voices') {
        setVoiceFocusRole(null);
        setVoiceDetailOpen(false);
      }
    }
  }, [
    open,
    initialTab,
    initialCharacterId,
    initialFocusRole,
    navigationNonce,
    activeBookId,
    refreshAiUsage,
    refreshBookMemoryIndex,
  ]);

  const startDeepFromDetail = useCallback((prompt: string, opts?: DeepAnalyzeOpts) => {
    setTab('ask');
    setRouteStack([]);
    setVoiceDetailOpen(false);
    setExternalPrompt({
      text: prompt,
      focusCharacterId: opts?.focusCharacterId,
      focusEventId: opts?.focusEventId,
      focusClueId: opts?.focusClueId,
      deepMode: true,
      seq: Date.now() + Math.random(),
    });
  }, []);

  const handleInnerReturn = useCallback((): boolean => {
    if (typeof window !== 'undefined') {
      const innerEv = new CustomEvent('reader-ai-inner-back', { cancelable: true });
      if (!window.dispatchEvent(innerEv)) return true;
    }
    if (rebuildOpenRef.current) {
      setRebuildOpen(false);
      return true;
    }
    const voiceView = voiceViewRef.current;
    if (voiceView.tab === 'voices' && voicesInnerBackRef.current?.()) {
      return true;
    }
    if (routeStackRef.current.length > 0) {
      popRoute();
      return true;
    }
    return false;
  }, [popRoute]);

  useEffect(() => {
    if (!backDismissRef) return;
    if (!open) {
      backDismissRef.current = null;
      return;
    }
    backDismissRef.current = handleInnerReturn;
    return () => {
      backDismissRef.current = null;
    };
  }, [backDismissRef, open, handleInnerReturn]);

  // Capture-phase Escape handler runs before MobileSheet's bubble-phase handler so
  // inner previews, rebuild modal and sub-routes consume Escape first.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (handleInnerReturn()) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, handleInnerReturn, onClose]);

  const handleJumpToChapter = useCallback(
    (chapterIndex: number) => {
      if (chapterIndex > activeChapterIndex) return;
      if (onJumpToChapter) {
        onJumpToChapter(chapterIndex);
        return;
      }
      void loadChapter(chapterIndex, false, 0);
      onClose();
    },
    [activeChapterIndex, onJumpToChapter, loadChapter, onClose],
  );

  const topRoute = routeStack.length > 0 ? routeStack[routeStack.length - 1] : null;
  const showPrimaryTabs = !topRoute;
  const hasActiveBook = Boolean(activeBookId);
  const todayTokens = aiUsage ? aiUsage.todayPromptTokens + aiUsage.todayCompletionTokens : 0;

  const titleText = useMemo(() => {
    if (rebuildOpen) return 'AI 伴读 · 完整重建';
    if (topRoute?.kind === 'character') return '人物志 · 人物详情';
    if (topRoute?.kind === 'event') return '大事件详情';
    if (topRoute?.kind === 'graph') return '人物关系图谱';
    if (topRoute?.kind === 'events') return '大事件列表';
    if (tab === 'voices' && voiceDetailOpen) return '音色库 · 角色音色编辑';
    return SHEET_TITLE[tab] ?? 'AI 伴读';
  }, [rebuildOpen, topRoute, tab, voiceDetailOpen]);

  const switchToTab = useCallback((nextTab: AiSheetTab) => {
    setRouteStack([]);
    setTab(nextTab);
    if (nextTab !== 'voices') {
      setVoiceFocusRole(null);
      setVoiceDetailOpen(false);
    }
  }, []);

  const subtleCardBg = theme.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.035)';
  const aiReady = isAiConfigured(settings);

  const renderRoute = (route: SubRoute): React.ReactNode => {
    if (!activeBookId) return null;
    switch (route.kind) {
      case 'character':
        return (
          <CharacterDetailView
            bookId={activeBookId}
            characterId={route.id}
            currentChapter={activeChapterIndex}
            theme={theme}
            onBack={popRoute}
            onOpenCharacter={pushCharacter}
            onOpenEvent={pushEvent}
            onOpenGraph={pushGraph}
            onDeepAnalyze={startDeepFromDetail}
            onJumpToChapter={handleJumpToChapter}
          />
        );
      case 'event':
        return (
          <EventDetailView
            bookId={activeBookId}
            eventId={route.id}
            currentChapter={activeChapterIndex}
            theme={theme}
            onBack={popRoute}
            onOpenCharacter={pushCharacter}
            onDeepAnalyze={startDeepFromDetail}
            onJumpToChapter={handleJumpToChapter}
          />
        );
      case 'graph':
        return (
          <RelationshipGraphView
            bookId={activeBookId}
            currentChapter={activeChapterIndex}
            theme={theme}
            centerCharacterId={route.centerCharacterId ?? null}
            onBack={popRoute}
            onOpenCharacter={pushCharacter}
            onDeepAnalyze={(p, o) => startDeepFromDetail(p, o)}
          />
        );
      case 'events':
        return (
          <EventListView
            bookId={activeBookId}
            currentChapter={activeChapterIndex}
            theme={theme}
            initialCharacterId={route.characterId ?? null}
            onBack={popRoute}
            onOpenEvent={pushEvent}
            onOpenCharacter={pushCharacter}
          />
        );
    }
  };

  return (
    <>
      <MobileSheet
        open={open}
        onClose={onClose}
        title={titleText}
        centered={desktop}
        maxHeightClass={desktop ? 'max-h-[90dvh]' : 'h-[86dvh] max-h-[92dvh]'}
        dialogStyle={
          desktop ? { width: 'min(860px, 95vw)', height: 'min(86dvh, 900px)' } : undefined
        }
        surfaceBg={theme.surface}
        textColor={theme.text}
        borderColor={theme.border}
      >
        <div className="h-full min-h-0 flex flex-col overflow-hidden">
          {showPrimaryTabs ? (
            <div
              className="px-3 pt-2.5 pb-2 border-b shrink-0 space-y-1.5"
              style={{ borderColor: theme.border, backgroundColor: theme.surface }}
            >
              <div
                className="grid grid-cols-5 p-1 rounded-xl gap-1"
                style={{ backgroundColor: subtleCardBg }}
              >
                {PRIMARY_TABS.map((item) => {
                  const Icon = item.icon;
                  const active = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => switchToTab(item.id)}
                      className="min-h-[40px] px-1 rounded-lg text-xs font-semibold flex items-center justify-center gap-1 transition-all whitespace-nowrap"
                      style={{
                        backgroundColor: active ? theme.surface : 'transparent',
                        color: active ? theme.accent : theme.secondary,
                        boxShadow: active ? '0 1px 4px rgba(0,0,0,0.12)' : undefined,
                      }}
                    >
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
              <div
                className="flex items-center justify-between text-[10px] px-1 tabular-nums"
                style={{ color: theme.secondary }}
              >
                <span>防剧透至第 {activeChapterIndex + 1} 章</span>
                {aiUsage && <span>今日 Token {formatTokenCount(todayTokens)}</span>}
              </div>
            </div>
          ) : null}

          <div className="flex-1 min-h-0 flex flex-col overflow-hidden relative">
            {!hasActiveBook && (!activeBookId || !topRoute) && tab !== 'ask' && (
              <div
                className="flex-1 flex flex-col items-center justify-center px-6 text-center text-xs gap-2"
                style={{ color: theme.secondary }}
              >
                <BookOpenText className="w-7 h-7 opacity-40" />
                <span>请先打开一本书籍再使用 AI 伴读</span>
              </div>
            )}

            {/* AskPanel stays mounted so tab switches or detail navigation never interrupt streaming. */}
            <div
              className={
                tab === 'ask' && !topRoute
                  ? 'flex-1 min-h-0 flex flex-col'
                  : 'hidden'
              }
            >
              {activeBookId ? (
                <AskPanel
                  bookId={activeBookId}
                  currentChapter={activeChapterIndex}
                  theme={theme}
                  onOpenAiSettings={onOpenAiSettings}
                  onJumpToChapter={handleJumpToChapter}
                  externalPrompt={externalPrompt}
                  onConsumeExternalPrompt={() => setExternalPrompt(null)}
                />
              ) : (
                <div
                  className="h-full flex flex-col items-center justify-center px-6 text-center text-xs gap-2"
                  style={{ color: theme.secondary }}
                >
                  <BookOpenText className="w-7 h-7 opacity-40" />
                  <span>请先打开一本书籍再使用 AI 伴读</span>
                </div>
              )}
            </div>

            {activeBookId && topRoute && (
              <div className="flex-1 min-h-0 overflow-hidden">{renderRoute(topRoute)}</div>
            )}

            {activeBookId && !topRoute && tab === 'characters' && (
              <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain no-scrollbar">
                <CharacterBookView
                  bookId={activeBookId}
                  currentChapter={activeChapterIndex}
                  theme={theme}
                  onOpenCharacter={pushCharacter}
                  onOpenGraph={() => pushGraph()}
                  onOpenEvents={() => pushEvents()}
                  refreshToken={refreshToken}
                />
              </div>
            )}

            {activeBookId && !topRoute && tab === 'voices' && (
              <div className="flex-1 min-h-0 overflow-hidden">
                <VoiceLibraryPanel
                  bookId={activeBookId}
                  theme={theme}
                  onClose={() => switchToTab('ask')}
                  backLabel="AI 伴读"
                  focusRole={voiceFocusRole}
                  isAiConfigured={aiReady}
                  onOpenAiSettings={onOpenAiSettings}
                  showQuickNav={false}
                  onInnerBackRef={voicesInnerBackRef}
                  onDetailOpenChange={setVoiceDetailOpen}
                  onOpenCharacterBook={(characterId, characterName) => {
                    if (!characterId && !characterName) {
                      switchToTab('characters');
                      return;
                    }
                    openCharacterBook({ characterId, characterName });
                  }}
                />
              </div>
            )}

            {activeBookId && !topRoute && tab === 'memory' && (
              <div className="flex-1 min-h-0 overflow-hidden">
                <MemoryOverviewPanel
                  bookId={activeBookId}
                  currentChapter={activeChapterIndex}
                  theme={theme}
                  onOpenCharacter={pushCharacter}
                  onJumpToChapter={handleJumpToChapter}
                  onOpenEvents={() => pushEvents()}
                  onOpenRebuild={() => setRebuildOpen(true)}
                  onOpenAiSettings={onOpenAiSettings}
                />
              </div>
            )}

            {activeBookId && !topRoute && tab === 'tools' && (
              <div className="flex-1 min-h-0 overflow-hidden">
                <ToolsPanel
                  bookId={activeBookId}
                  currentChapter={activeChapterIndex}
                  theme={theme}
                  onOpenAiSettings={onOpenAiSettings}
                  onOpenRebuild={() => setRebuildOpen(true)}
                  onOpenDeepAgent={(p) => startDeepFromDetail(p)}
                />
              </div>
            )}
          </div>
        </div>
      </MobileSheet>

      {activeBookId && (
        <RebuildModal
          open={rebuildOpen}
          bookId={activeBookId}
          currentChapter={activeChapterIndex}
          theme={theme}
          onClose={() => setRebuildOpen(false)}
          onCompleted={() => {
            setRefreshToken((t) => t + 1);
            void refreshBookMemoryIndex(activeBookId);
          }}
        />
      )}
    </>
  );
};
