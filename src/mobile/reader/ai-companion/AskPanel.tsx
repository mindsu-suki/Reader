import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { listen } from '@tauri-apps/api/event';
import {
  AlertCircle,
  ArrowDown,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Loader2,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { SimpleMarkdown } from '../../../components/common/SimpleMarkdown';
import { api, isTauriRuntime } from '../../../services/api';
import { useReaderStore } from '../../../store/useReaderStore';
import type {
  AgentProgressEvent,
  AgentToolTrace,
  AiChatTurn,
  RagCitation,
} from '../../../types/reader';
import { isAiConfigured, isScrollNearBottom } from '../../../utils/aiHelpers';
import type { MobileReadingTheme } from '../../mobileThemes';
import { AiCitationViewer } from '../AiCitationViewer';
import {
  type ChatMessage,
  cleanStreamingText,
  loadPersistedChatMap,
  savePersistedChatMap,
  toolDisplayName,
} from './askStorage';

export { toolDisplayName } from './askStorage';

export interface AskExternalPrompt {
  text: string;
  focusCharacterId?: string;
  focusEventId?: string;
  focusClueId?: string;
  deepMode?: boolean;
  seq: number;
}

export interface AskPanelProps {
  bookId: string;
  currentChapter: number;
  theme: MobileReadingTheme;
  onOpenAiSettings?: () => void;
  onJumpToChapter: (chapterIndex: number) => void;
  externalPrompt?: AskExternalPrompt | null;
  onConsumeExternalPrompt?: () => void;
}

const NORMAL_QUICK_PROMPTS = ['总结本章', '前情提要', '梳理人物关系', '目前有哪些伏笔？'] as const;
const DEEP_QUICK_PROMPTS = [
  '分析当前主角的成长脉络与动机',
  '梳理本章核心冲突与未回收伏笔',
  '复盘最近大事件的来龙去脉',
] as const;
const CHAT_BOTTOM_PIN_THRESHOLD_PX = 48;

function getErrorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function makeMessageId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function phaseLabel(phase: string): string {
  switch (phase) {
    case 'start':
      return '准备查证';
    case 'thinking':
      return '分析思考';
    case 'tool':
      return '检索原书资料';
    case 'writing':
      return '撰写结论';
    case 'committing':
      return '核对并整理入档';
    case 'done':
      return '完成';
    default:
      return '深度查证中';
  }
}

export const AskPanel: React.FC<AskPanelProps> = ({
  bookId,
  currentChapter,
  theme,
  onOpenAiSettings,
  onJumpToChapter,
  externalPrompt,
  onConsumeExternalPrompt,
}) => {
  const settings = useReaderStore((s) => s.settings);
  const refreshAiUsage = useReaderStore((s) => s.refreshAiUsage);
  const notify = useReaderStore((s) => s.notify);

  const [deepMode, setDeepMode] = useState(false);
  const [messagesByBook, setMessagesByBook] = useState<Record<string, ChatMessage[]>>(() =>
    loadPersistedChatMap(),
  );
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [streamingText, setStreamingText] = useState('');
  const [agentProgress, setAgentProgress] = useState<AgentProgressEvent | null>(null);
  const [expandedTraceIds, setExpandedTraceIds] = useState<Record<string, boolean>>({});
  const [confirmClear, setConfirmClear] = useState(false);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [citationPreview, setCitationPreview] = useState<{
    citations: RagCitation[];
    index: number;
  } | null>(null);

  const tauriRuntime = isTauriRuntime();
  const configured = isAiConfigured(settings);
  const needsConfig = !configured;

  const mountedRef = useRef(true);
  const bookIdRef = useRef(bookId);
  const currentChapterRef = useRef(currentChapter);
  const messagesByBookRef = useRef(messagesByBook);
  const loadingRef = useRef(false);
  const seqRef = useRef(0);
  const activeStreamIdRef = useRef<string | null>(null);
  const activeDeepRequestRef = useRef(false);
  const stoppedByUserRef = useRef(false);
  const streamingTextRef = useRef('');
  const clearTimerRef = useRef<number | null>(null);
  const lastHandledExternalSeqRef = useRef<number | null>(null);
  const lastHandledExternalObjectRef = useRef<AskExternalPrompt | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const isPinnedToBottomRef = useRef(true);
  const isUserTouchingRef = useRef(false);
  const isProgrammaticScrollRef = useRef(false);
  const lastScrollTopRef = useRef(0);

  bookIdRef.current = bookId;
  currentChapterRef.current = currentChapter;
  messagesByBookRef.current = messagesByBook;

  const subtleCardBg = theme.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.035)';
  const subtleBtnBg = theme.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.055)';
  const emeraldBadgeStyle: React.CSSProperties = {
    backgroundColor: theme.isDark ? 'rgba(16,185,129,0.16)' : 'rgba(16,185,129,0.11)',
    borderColor: theme.isDark ? 'rgba(52,211,153,0.32)' : 'rgba(5,150,105,0.24)',
    color: theme.isDark ? '#34D399' : '#047857',
  };
  const amberBadgeStyle: React.CSSProperties = {
    backgroundColor: theme.isDark ? 'rgba(245,158,11,0.16)' : 'rgba(245,158,11,0.12)',
    borderColor: theme.isDark ? 'rgba(251,191,36,0.32)' : 'rgba(217,119,6,0.28)',
    color: theme.isDark ? '#FBBF24' : '#B45309',
  };
  const errorBoxStyle: React.CSSProperties = {
    backgroundColor: theme.isDark ? 'rgba(239,68,68,0.12)' : 'rgba(239,68,68,0.08)',
    borderColor: theme.isDark ? 'rgba(239,68,68,0.35)' : 'rgba(239,68,68,0.28)',
    color: theme.isDark ? '#FCA5A5' : '#B91C1C',
  };

  useEffect(() => {
    savePersistedChatMap(messagesByBook);
  }, [messagesByBook]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
      const sid = activeStreamIdRef.current;
      if (sid) {
        void api.aiCancelAskStream(sid).catch(() => undefined);
        void api.aiCancelDeepAgent(sid).catch(() => undefined);
      }
      activeStreamIdRef.current = null;
      activeDeepRequestRef.current = false;
      loadingRef.current = false;
      if (clearTimerRef.current !== null) {
        window.clearTimeout(clearTimerRef.current);
      }
    };
  }, []);

  const prevBookIdRef = useRef(bookId);
  useEffect(() => {
    if (prevBookIdRef.current === bookId) return;
    prevBookIdRef.current = bookId;
    seqRef.current += 1;
    activeStreamIdRef.current = null;
    activeDeepRequestRef.current = false;
    loadingRef.current = false;
    streamingTextRef.current = '';
    setLoading(false);
    setStreamingText('');
    setAgentProgress(null);
    setError(null);
    setInput('');
    setCitationPreview(null);
    setConfirmClear(false);
    setExpandedTraceIds({});
    isPinnedToBottomRef.current = true;
    setShowScrollToBottom(false);
  }, [bookId]);

  useEffect(() => {
    if (!confirmClear) return;
    clearTimerRef.current = window.setTimeout(() => {
      setConfirmClear(false);
      clearTimerRef.current = null;
    }, 3000);
    return () => {
      if (clearTimerRef.current !== null) {
        window.clearTimeout(clearTimerRef.current);
        clearTimerRef.current = null;
      }
    };
  }, [confirmClear]);

  useEffect(() => {
    if (!citationPreview) return;
    const handleInnerBack = (event: Event) => {
      event.preventDefault();
      setCitationPreview(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setCitationPreview(null);
    };
    window.addEventListener('reader-ai-inner-back', handleInnerBack);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('reader-ai-inner-back', handleInnerBack);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [citationPreview]);

  const scrollChatToBottom = useCallback((smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    isProgrammaticScrollRef.current = true;
    if (smooth && typeof el.scrollTo === 'function') {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    } else {
      el.scrollTop = el.scrollHeight;
    }
    lastScrollTopRef.current = el.scrollTop;
    requestAnimationFrame(() => {
      isProgrammaticScrollRef.current = false;
      if (scrollRef.current) {
        lastScrollTopRef.current = scrollRef.current.scrollTop;
      }
    });
  }, []);

  const handleChatScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = isScrollNearBottom(
      {
        scrollTop: el.scrollTop,
        clientHeight: el.clientHeight,
        scrollHeight: el.scrollHeight,
      },
      CHAT_BOTTOM_PIN_THRESHOLD_PX,
    );
    const scrolledUp = el.scrollTop < lastScrollTopRef.current - 2;
    lastScrollTopRef.current = el.scrollTop;
    if (nearBottom) {
      isPinnedToBottomRef.current = true;
      setShowScrollToBottom(false);
    } else if (scrolledUp || !isProgrammaticScrollRef.current) {
      isPinnedToBottomRef.current = false;
      setShowScrollToBottom(true);
    }
  }, []);

  const allBookMessages = useMemo(
    () => messagesByBook[bookId] ?? [],
    [messagesByBook, bookId],
  );
  const currentMessages = useMemo(
    () => allBookMessages.filter((m) => m.maxChapterIndex <= currentChapter),
    [allBookMessages, currentChapter],
  );
  const hiddenSpoilerCount = allBookMessages.length - currentMessages.length;
  const lastUserMessage = useMemo(() => {
    for (let i = currentMessages.length - 1; i >= 0; i -= 1) {
      if (currentMessages[i].role === 'user') return currentMessages[i];
    }
    return null;
  }, [currentMessages]);

  useEffect(() => {
    if (!isPinnedToBottomRef.current || isUserTouchingRef.current) return;
    const raf = requestAnimationFrame(() => {
      if (!isPinnedToBottomRef.current || isUserTouchingRef.current) return;
      scrollChatToBottom(false);
    });
    return () => cancelAnimationFrame(raf);
  }, [currentMessages.length, loading, streamingText.length, agentProgress, scrollChatToBottom]);

  useEffect(() => {
    if (!loading || !tauriRuntime) return;
    let cancelled = false;
    let unlistenDelta: (() => void) | null = null;
    let unlistenProgress: (() => void) | null = null;

    listen<{ streamId?: string; bookId?: string; delta?: string }>(
      'ai:ask-stream-delta',
      (event) => {
        if (cancelled || !mountedRef.current) return;
        const payload = event.payload;
        if (
          !payload ||
          payload.bookId !== bookIdRef.current ||
          !activeStreamIdRef.current ||
          payload.streamId !== activeStreamIdRef.current
        ) {
          return;
        }
        if (typeof payload.delta === 'string' && payload.delta.length > 0) {
          streamingTextRef.current += payload.delta;
          setStreamingText(streamingTextRef.current);
        }
      },
    )
      .then((fn) => {
        if (cancelled) fn();
        else unlistenDelta = fn;
      })
      .catch(() => undefined);

    listen<AgentProgressEvent>('ai:deep-agent-progress', (event) => {
      if (cancelled || !mountedRef.current) return;
      const payload = event.payload;
      if (!payload || payload.bookId !== bookIdRef.current || !activeStreamIdRef.current) {
        return;
      }
      if (payload.runId === activeStreamIdRef.current || activeDeepRequestRef.current) {
        setAgentProgress((prev) =>
          payload.toolTrace.length === 0 && prev && prev.toolTrace.length > 0
            ? { ...payload, toolTrace: prev.toolTrace }
            : payload,
        );
      }
    })
      .then((fn) => {
        if (cancelled) fn();
        else unlistenProgress = fn;
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      if (unlistenDelta) unlistenDelta();
      if (unlistenProgress) unlistenProgress();
    };
  }, [loading, tauriRuntime]);

  const handleSend = useCallback(
    async (
      rawText: string,
      overrideDeepMode?: boolean,
      extPrompt?: AskExternalPrompt | null,
    ) => {
      const question = rawText.trim();
      const targetBookId = bookIdRef.current;
      const targetChapter = Math.max(0, Math.floor(currentChapterRef.current));
      const isDeep = overrideDeepMode ?? deepMode;
      if (!targetBookId || !question || loadingRef.current || needsConfig) return;

      const seq = ++seqRef.current;
      const streamId =
        'ask-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
      activeStreamIdRef.current = streamId;
      activeDeepRequestRef.current = isDeep;
      stoppedByUserRef.current = false;
      loadingRef.current = true;
      streamingTextRef.current = '';

      const last8Turns: AiChatTurn[] = (messagesByBookRef.current[targetBookId] ?? [])
        .filter((m) => m.maxChapterIndex <= targetChapter)
        .slice(-8)
        .map((m) => ({ role: m.role, content: m.content }));

      const userMsg: ChatMessage = {
        id: makeMessageId('u'),
        role: 'user',
        content: question,
        maxChapterIndex: targetChapter,
      };

      isPinnedToBottomRef.current = true;
      setShowScrollToBottom(false);
      setInput('');
      setError(null);
      setStreamingText('');
      setAgentProgress(null);
      setConfirmClear(false);
      setLoading(true);
      setMessagesByBook((prev) => ({
        ...prev,
        [targetBookId]: [...(prev[targetBookId] ?? []), userMsg],
      }));

      const isCurrentRequest = () =>
        mountedRef.current &&
        seq === seqRef.current &&
        bookIdRef.current === targetBookId &&
        activeStreamIdRef.current === streamId;

      try {
        const res = isDeep
          ? await api.aiAskBookV2({
              bookId: targetBookId,
              currentChapter: targetChapter,
              question,
              history: last8Turns,
              streamId,
              deepMode: true,
              focusCharacterId: extPrompt?.focusCharacterId ?? null,
              focusEventId: extPrompt?.focusEventId ?? null,
              focusClueId: extPrompt?.focusClueId ?? null,
            })
          : await api.aiAskBookV2({
              bookId: targetBookId,
              currentChapter: targetChapter,
              question,
              history: last8Turns,
              streamId,
              deepMode: false,
            });

        if (!isCurrentRequest() || stoppedByUserRef.current) return;
        const assistantMsg: ChatMessage = {
          id: makeMessageId('a'),
          role: 'assistant',
          content: res.answer,
          maxChapterIndex: targetChapter,
          citations: res.citations ?? [],
          usedMemoryChapters: res.usedMemoryChapters,
          toolTrace: res.toolTrace ?? [],
          rounds: res.rounds,
          appliedChangeIds: res.appliedChangeIds ?? [],
          conflictCount: res.conflictCount ?? 0,
          deep: res.mode === 'deep' || isDeep,
        };
        setMessagesByBook((prev) => ({
          ...prev,
          [targetBookId]: [...(prev[targetBookId] ?? []), assistantMsg],
        }));
        void refreshAiUsage();
      } catch (err) {
        if (!isCurrentRequest()) return;
        const errText = getErrorText(err);
        const partial = cleanStreamingText(streamingTextRef.current).trim();
        const stopped =
          stoppedByUserRef.current ||
          errText.includes('已停止生成') ||
          errText.toLowerCase().includes('cancelled') ||
          errText.includes('已取消');
        if (stopped) {
          if (partial.length > 0) {
            const stoppedMsg: ChatMessage = {
              id: makeMessageId('a'),
              role: 'assistant',
              content: `${partial}\n\n*（已停止生成）*`,
              maxChapterIndex: targetChapter,
              deep: isDeep,
            };
            setMessagesByBook((prev) => ({
              ...prev,
              [targetBookId]: [...(prev[targetBookId] ?? []), stoppedMsg],
            }));
          } else {
            notify('已停止生成', 'info');
          }
        } else {
          setError(errText || '问答请求失败，请稍后重试');
          setInput((current) => current || question);
        }
      } finally {
        if (isCurrentRequest()) {
          activeStreamIdRef.current = null;
          activeDeepRequestRef.current = false;
          loadingRef.current = false;
          streamingTextRef.current = '';
          setStreamingText('');
          setAgentProgress(null);
          setLoading(false);
        }
      }
    },
    [deepMode, needsConfig, notify, refreshAiUsage],
  );

  const handleStop = useCallback(() => {
    if (!loadingRef.current) return;
    const sid = activeStreamIdRef.current;
    const targetBookId = bookIdRef.current;
    const targetChapter = Math.max(0, Math.floor(currentChapterRef.current));
    const partial = cleanStreamingText(streamingTextRef.current).trim();
    const wasDeep = activeDeepRequestRef.current;

    stoppedByUserRef.current = true;
    seqRef.current += 1;
    activeStreamIdRef.current = null;
    activeDeepRequestRef.current = false;
    loadingRef.current = false;
    streamingTextRef.current = '';
    setStreamingText('');
    setAgentProgress(null);
    setLoading(false);
    setError(null);

    if (sid) {
      void api.aiCancelAskStream(sid).catch(() => undefined);
      void api.aiCancelDeepAgent(sid).catch(() => undefined);
    }

    if (targetBookId && partial.length > 0) {
      const partialMsg: ChatMessage = {
        id: makeMessageId('a'),
        role: 'assistant',
        content: `${partial}\n\n*（已停止生成）*`,
        maxChapterIndex: targetChapter,
        deep: wasDeep,
      };
      setMessagesByBook((prev) => ({
        ...prev,
        [targetBookId]: [...(prev[targetBookId] ?? []), partialMsg],
      }));
    } else {
      notify('已停止生成', 'info');
    }
  }, [notify]);

  useEffect(() => {
    if (!externalPrompt) {
      lastHandledExternalObjectRef.current = null;
      return;
    }
    if (loading) return;
    if (
      lastHandledExternalObjectRef.current === externalPrompt ||
      lastHandledExternalSeqRef.current === externalPrompt.seq
    ) {
      return;
    }
    lastHandledExternalObjectRef.current = externalPrompt;
    lastHandledExternalSeqRef.current = externalPrompt.seq;
    onConsumeExternalPrompt?.();
    const useDeep = externalPrompt.deepMode ?? true;
    if (useDeep) setDeepMode(true);
    void handleSend(externalPrompt.text, useDeep, externalPrompt);
  }, [externalPrompt, loading, handleSend, onConsumeExternalPrompt]);

  const handleClearChat = () => {
    if (loading) return;
    setConfirmClear(false);
    setError(null);
    setMessagesByBook((prev) => ({ ...prev, [bookId]: [] }));
    isPinnedToBottomRef.current = true;
    setShowScrollToBottom(false);
  };

  const visibleStreaming = cleanStreamingText(streamingText);
  const quickPrompts = deepMode ? DEEP_QUICK_PROMPTS : NORMAL_QUICK_PROMPTS;
  const progressTrace: AgentToolTrace[] = agentProgress?.toolTrace ?? [];
  const citationViewerNode =
    bookId && citationPreview ? (
      <div className="fixed inset-0 z-[70]">
        <AiCitationViewer
          open
          bookId={bookId}
          citations={citationPreview.citations}
          initialIndex={citationPreview.index}
          currentReadingChapter={currentChapter}
          theme={theme}
          onBack={() => setCitationPreview(null)}
          onJumpToChapter={(idx) => {
            if (idx > currentChapter) return;
            setCitationPreview(null);
            onJumpToChapter(idx);
          }}
        />
      </div>
    ) : null;

  return (
    <div className="h-full min-h-0 flex flex-col relative">
      <div
        className="px-3 pt-2.5 pb-2 border-b shrink-0 space-y-2"
        style={{ borderColor: theme.border, backgroundColor: theme.surface }}
      >
        <div className="flex items-center justify-between gap-2">
          <div
            className="grid grid-cols-2 p-0.5 rounded-xl gap-0.5 flex-1 max-w-[240px]"
            style={{ backgroundColor: subtleCardBg }}
          >
            <button
              type="button"
              onClick={() => setDeepMode(false)}
              className="min-h-[34px] px-2.5 rounded-lg text-xs font-semibold transition-colors"
              style={{
                backgroundColor: !deepMode ? theme.surface : 'transparent',
                color: !deepMode ? theme.accent : theme.secondary,
              }}
            >
              普通问答
            </button>
            <button
              type="button"
              onClick={() => setDeepMode(true)}
              className="min-h-[34px] px-2 rounded-lg text-xs font-semibold inline-flex items-center justify-center gap-1 transition-colors"
              style={{
                backgroundColor: deepMode ? theme.surface : 'transparent',
                color: deepMode ? theme.accent : theme.secondary,
              }}
            >
              <Sparkles className="w-3 h-3 shrink-0" />
              <span>深度分析</span>
            </button>
          </div>
          <span className="text-[11px] shrink-0 tabular-nums" style={{ color: theme.secondary }}>
            防剧透至第 {currentChapter + 1} 章
          </span>
        </div>
        {deepMode && (
          <div className="flex items-center gap-1 text-[11px]" style={{ color: theme.secondary }}>
            <Sparkles className="w-3 h-3 shrink-0" style={{ color: theme.accent }} />
            <span>深度分析将主动检索原文与档案，最多 10 轮查证</span>
          </div>
        )}
      </div>

      {needsConfig ? (
        <div className="flex-1 min-h-0 flex items-center justify-center p-6">
          <div
            className="rounded-2xl border p-5 max-w-sm w-full space-y-3 text-center"
            style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
          >
            <Sparkles className="w-7 h-7 mx-auto" style={{ color: theme.accent }} />
            <div className="text-sm font-semibold">尚未配置 AI 网关</div>
            <p className="text-xs leading-relaxed m-0" style={{ color: theme.secondary }}>
              配置 API 地址、密钥与模型后，即可使用伴读问答、深度分析和剧情记忆功能。
            </p>
            {onOpenAiSettings && (
              <button
                type="button"
                onClick={onOpenAiSettings}
                className="min-h-[40px] px-4 rounded-xl text-xs font-semibold text-white active:opacity-85"
                style={{ backgroundColor: theme.accent }}
              >
                去设置 AI
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          <div
            ref={scrollRef}
            onScroll={handleChatScroll}
            onTouchStart={() => {
              isUserTouchingRef.current = true;
            }}
            onTouchEnd={() => {
              isUserTouchingRef.current = false;
            }}
            onTouchCancel={() => {
              isUserTouchingRef.current = false;
            }}
            onPointerDown={() => {
              isUserTouchingRef.current = true;
            }}
            onPointerUp={() => {
              isUserTouchingRef.current = false;
            }}
            onPointerCancel={() => {
              isUserTouchingRef.current = false;
            }}
            className="flex-1 min-h-0 overflow-y-auto overscroll-contain no-scrollbar px-4 py-3 space-y-3"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className="inline-flex items-center gap-1 px-2 py-1 rounded-full border text-[11px] leading-none font-medium"
                style={emeraldBadgeStyle}
              >
                <ShieldCheck className="w-3 h-3 shrink-0" />
                仅检索第 1~{currentChapter + 1} 章
              </span>
            </div>

            {hiddenSpoilerCount > 0 && (
              <div
                className="rounded-lg px-2.5 py-1.5 text-[11px] flex items-center gap-1.5 border"
                style={{
                  backgroundColor: subtleCardBg,
                  borderColor: theme.border,
                  color: theme.secondary,
                }}
              >
                <ShieldCheck className="w-3.5 h-3.5 shrink-0" style={{ color: theme.accent }} />
                <span>已隐藏高于当前阅读进度的历史问答，防止剧透</span>
              </div>
            )}

            <div className="flex flex-wrap gap-1.5">
              {quickPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  disabled={loading}
                  onClick={() => void handleSend(prompt, deepMode)}
                  className="min-h-[38px] px-3 rounded-full border text-xs font-medium active:opacity-75 disabled:opacity-45 transition-opacity"
                  style={{
                    backgroundColor: subtleCardBg,
                    borderColor: deepMode ? theme.accent : theme.border,
                    color: deepMode ? theme.accent : theme.text,
                  }}
                >
                  {prompt}
                </button>
              ))}
            </div>

            {currentMessages.length === 0 && !loading && (
              <div
                className="py-8 px-2 text-center text-xs leading-relaxed space-y-1.5"
                style={{ color: theme.secondary }}
              >
                <div className="font-medium" style={{ color: theme.text }}>
                  {deepMode ? '深度分析模式' : '伴读问答助手'}
                </div>
                <div>
                  {deepMode
                    ? 'Agent 会多轮查证原文、人物经历与事件脉络，只读取当前进度之前的内容。'
                    : `只读取第 1~${currentChapter + 1} 章与已记忆内容，绝不提前剧透。`}
                </div>
              </div>
            )}

            {currentMessages.map((msg) => {
              const visibleCitations =
                msg.role === 'assistant' && msg.citations
                  ? msg.citations.filter((c) => c.chapterIndex <= currentChapter)
                  : [];
              const trace = msg.toolTrace ?? [];
              const traceOpen = Boolean(expandedTraceIds[msg.id]);
              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed break-words border ${
                      msg.role === 'user' ? 'whitespace-pre-wrap' : ''
                    }`}
                    style={
                      msg.role === 'user'
                        ? {
                            backgroundColor: theme.accent,
                            borderColor: theme.accent,
                            color: '#FFFFFF',
                          }
                        : {
                            backgroundColor: subtleCardBg,
                            borderColor: theme.border,
                            color: theme.text,
                          }
                    }
                  >
                    {msg.role === 'assistant' ? (
                      <SimpleMarkdown content={msg.content} theme={theme} />
                    ) : (
                      msg.content
                    )}
                    {msg.role === 'assistant' && msg.deep && (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <span
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-medium"
                          style={{
                            backgroundColor: theme.surface,
                            borderColor: theme.accent,
                            color: theme.accent,
                          }}
                        >
                          <Sparkles className="w-2.5 h-2.5" />
                          Agent 深度分析 · {msg.rounds ?? 1} 轮
                        </span>
                      </div>
                    )}
                    {msg.role === 'assistant' &&
                      typeof msg.usedMemoryChapters === 'number' &&
                      msg.usedMemoryChapters > 0 &&
                      !msg.deep && (
                        <div
                          className="mt-2 pt-1.5 border-t text-[10px] tabular-nums"
                          style={{ borderColor: theme.border, color: theme.secondary }}
                        >
                          已结合 {msg.usedMemoryChapters} 章剧情记忆
                        </div>
                      )}
                    {msg.role === 'assistant' &&
                      Boolean(msg.appliedChangeIds && msg.appliedChangeIds.length > 0) && (
                        <div
                          className="mt-2 rounded-xl border px-2.5 py-1.5 text-[11px]"
                          style={emeraldBadgeStyle}
                        >
                          已自动入档 {msg.appliedChangeIds?.length ?? 0} 条有原文依据的事实
                        </div>
                      )}
                    {msg.role === 'assistant' && Boolean(msg.conflictCount && msg.conflictCount > 0) && (
                      <div
                        className="mt-2 rounded-xl border px-2.5 py-1.5 text-[11px] space-y-0.5"
                        style={amberBadgeStyle}
                      >
                        <div>
                          {msg.conflictCount} 条结论与旧记忆存在出入，已进入待核对
                        </div>
                        <div className="text-[10px] opacity-85">
                          可在「剧情记忆 → AI 变更与待核对」中查看
                        </div>
                      </div>
                    )}
                  </div>

                  {trace.length > 0 && (
                    <div className="mt-1.5 w-full max-w-[90%]">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedTraceIds((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                        }
                        className="min-h-[32px] px-2 rounded-lg text-[11px] inline-flex items-center gap-1 active:opacity-75"
                        style={{ color: theme.secondary }}
                      >
                        {traceOpen ? (
                          <ChevronDown className="w-3 h-3" />
                        ) : (
                          <ChevronRight className="w-3 h-3" />
                        )}
                        <Wrench className="w-3 h-3" />
                        <span>查证过程 ({trace.length})</span>
                      </button>
                      {traceOpen && (
                        <div
                          className="rounded-xl border p-2.5 space-y-2 text-[11px]"
                          style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
                        >
                          {trace.map((t, idx) => (
                            <div key={`${t.round}-${t.tool}-${idx}`} className="space-y-0.5">
                              <div className="font-medium flex flex-wrap items-center gap-1.5">
                                <span style={{ color: theme.accent }}>第{t.round}轮</span>
                                <span>{toolDisplayName(t.tool)}</span>
                                {t.durationMs > 0 && (
                                  <span className="font-normal text-[10px]" style={{ color: theme.secondary }}>
                                    {(t.durationMs / 1000).toFixed(1)}s
                                  </span>
                                )}
                              </div>
                              {t.query && (
                                <div className="leading-relaxed break-words" style={{ color: theme.secondary }}>
                                  查询：{t.query}
                                </div>
                              )}
                              {t.summary && (
                                <div className="leading-relaxed break-words" style={{ color: theme.secondary }}>
                                  {t.summary}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {visibleCitations.length > 0 && (
                    <div className="mt-1.5 w-full max-w-[96%] flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
                      <span
                        className="shrink-0 text-[10px] font-medium whitespace-nowrap"
                        style={{ color: theme.secondary }}
                      >
                        引用({visibleCitations.length})
                      </span>
                      {visibleCitations.map((c, idx) => (
                        <button
                          key={`${msg.id}-c-${c.chapterIndex}-${idx}`}
                          type="button"
                          onClick={() => setCitationPreview({ citations: visibleCitations, index: idx })}
                          className="shrink-0 h-7 px-2.5 rounded-full border inline-flex items-center gap-1 text-[11px] active:opacity-75 transition-opacity whitespace-nowrap"
                          style={{
                            backgroundColor: theme.isDark
                              ? 'rgba(255,255,255,0.04)'
                              : 'rgba(0,0,0,0.03)',
                            borderColor: theme.border,
                            color: theme.text,
                          }}
                        >
                          <span className="font-semibold tabular-nums shrink-0" style={{ color: theme.accent }}>
                            第{c.chapterIndex + 1}章
                          </span>
                          <span className="max-w-[120px] truncate" style={{ color: theme.secondary }}>
                            {c.chapterTitle}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}

            {loading && (
              <div className="space-y-2">
                {(agentProgress || deepMode) && (
                  <div
                    className="max-w-[94%] rounded-2xl border px-3 py-2.5 space-y-2 text-xs"
                    style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
                  >
                    <div className="flex items-center gap-1.5 font-medium" style={{ color: theme.accent }}>
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                      <span>
                        {agentProgress
                          ? `第 ${Math.max(1, agentProgress.round)}/${agentProgress.maxRounds || 10} 轮 · ${phaseLabel(agentProgress.phase)}`
                          : 'Agent 正在启动查证…'}
                      </span>
                    </div>
                    {agentProgress?.message && (
                      <div className="text-[11px] leading-snug break-words" style={{ color: theme.secondary }}>
                        {agentProgress.message}
                      </div>
                    )}
                    {progressTrace.length > 0 && (
                      <div className="space-y-1 pt-1 border-t" style={{ borderColor: theme.border }}>
                        {progressTrace.slice(-4).map((t, idx) => (
                          <div
                            key={`live-${t.round}-${idx}`}
                            className="text-[11px] flex items-start gap-1.5"
                            style={{ color: theme.secondary }}
                          >
                            <BookOpen className="w-3 h-3 shrink-0 mt-0.5" />
                            <span className="break-words">
                              第{t.round}轮 · {toolDisplayName(t.tool)}
                              {t.query ? `：${t.query}` : ''}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {visibleStreaming.length > 0 ? (
                  <div className="flex items-start">
                    <div
                      className="max-w-[90%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed break-words border"
                      style={{
                        backgroundColor: subtleCardBg,
                        borderColor: theme.border,
                        color: theme.text,
                      }}
                    >
                      <SimpleMarkdown content={visibleStreaming} theme={theme} streaming />
                    </div>
                  </div>
                ) : (
                  !agentProgress && (
                    <div className="flex items-start">
                      <div
                        className="rounded-2xl px-3.5 py-2.5 border flex items-center gap-2 text-xs"
                        style={{
                          backgroundColor: subtleCardBg,
                          borderColor: theme.border,
                          color: theme.secondary,
                        }}
                      >
                        <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" style={{ color: theme.accent }} />
                        <span>{deepMode ? '正在规划查证步骤…' : '正在结合已读章节思考…'}</span>
                      </div>
                    </div>
                  )
                )}
              </div>
            )}

            <div />
          </div>

          {showScrollToBottom && (
            <div className="pointer-events-none absolute right-4 bottom-[96px] z-10">
              <button
                type="button"
                onClick={() => {
                  isPinnedToBottomRef.current = true;
                  setShowScrollToBottom(false);
                  scrollChatToBottom(true);
                }}
                className="pointer-events-auto h-8 px-3 rounded-full border shadow-md inline-flex items-center gap-1 text-[11px] font-semibold"
                style={{
                  backgroundColor: theme.surface,
                  borderColor: loading ? theme.accent : theme.border,
                  color: loading ? theme.accent : theme.text,
                }}
              >
                <ArrowDown className="w-3.5 h-3.5 shrink-0" />
                <span>{loading ? '有新回复' : '回到底部'}</span>
              </button>
            </div>
          )}

          {error && (
            <div className="px-3 pt-2 shrink-0">
              <div
                className="rounded-xl border px-3 py-2 text-xs flex items-start gap-2"
                style={errorBoxStyle}
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span className="flex-1 min-w-0 break-words">{error}</span>
                {lastUserMessage && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => {
                      setError(null);
                      void handleSend(lastUserMessage.content, deepMode);
                    }}
                    className="shrink-0 self-center min-h-[32px] px-2.5 rounded-lg text-xs font-semibold border active:opacity-80 disabled:opacity-40"
                    style={{ borderColor: theme.border, backgroundColor: theme.surface, color: theme.text }}
                  >
                    重试
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setError(null)}
                  aria-label="关闭错误提示"
                  className="shrink-0 -my-1.5 -mr-1.5 min-w-[32px] min-h-[32px] inline-flex items-center justify-center rounded-full opacity-75"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {confirmClear && (
            <div className="px-3 pt-2 shrink-0">
              <div
                className="rounded-xl border px-3 py-2 flex items-center justify-between gap-2 text-xs"
                style={{
                  backgroundColor: subtleCardBg,
                  borderColor: theme.border,
                }}
              >
                <span>清空当前进度以上的全部聊天记录？</span>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleClearChat}
                    className="min-h-[32px] px-3 rounded-lg text-xs font-semibold text-white"
                    style={{ backgroundColor: '#DC2626' }}
                  >
                    确认
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="min-h-[32px] px-2.5 rounded-lg text-xs border"
                    style={{ borderColor: theme.border, color: theme.text }}
                  >
                    取消
                  </button>
                </div>
              </div>
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (loading) return;
              void handleSend(input, deepMode);
            }}
            className="px-3 pt-2 pb-2.5 border-t flex items-end gap-1.5 shrink-0"
            style={{ borderColor: theme.border, backgroundColor: theme.surface }}
          >
            <button
              type="button"
              onClick={() => (confirmClear ? handleClearChat() : setConfirmClear(true))}
              disabled={currentMessages.length === 0 || loading}
              aria-label={confirmClear ? '再次点击确认清空对话' : '清空对话'}
              className="min-w-[40px] min-h-[40px] rounded-xl flex items-center justify-center shrink-0 active:opacity-75 disabled:opacity-35 transition-opacity"
              style={
                confirmClear
                  ? { backgroundColor: '#DC2626', color: '#FFFFFF' }
                  : { backgroundColor: subtleBtnBg, color: theme.secondary }
              }
            >
              <Trash2 className="w-4 h-4" />
            </button>
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (!loading) void handleSend(input, deepMode);
                }
              }}
              rows={2}
              placeholder={deepMode ? '提出想深挖的剧情问题…' : '问一个关于剧情或人物的问题…'}
              className="flex-1 min-w-0 resize-none rounded-xl border px-3 py-2 text-[13px] leading-snug outline-none"
              style={{
                backgroundColor: subtleCardBg,
                borderColor: theme.border,
                color: theme.text,
              }}
            />
            {loading ? (
              <button
                type="button"
                onClick={handleStop}
                aria-label="停止生成"
                className="min-w-[40px] min-h-[40px] rounded-xl flex items-center justify-center shrink-0 text-white active:opacity-85"
                style={{ backgroundColor: '#DC2626' }}
              >
                <Square className="w-3.5 h-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="submit"
                disabled={!input.trim()}
                className="min-h-[40px] px-3.5 rounded-xl inline-flex items-center justify-center gap-1.5 shrink-0 text-xs font-semibold text-white active:opacity-85 disabled:opacity-40"
                style={{ backgroundColor: theme.accent }}
              >
                <Send className="w-3.5 h-3.5 shrink-0" />
                <span>发送</span>
              </button>
            )}
          </form>
        </>
      )}

      {citationViewerNode &&
        (typeof document !== 'undefined'
          ? createPortal(citationViewerNode, document.body)
          : citationViewerNode)}
    </div>
  );
};
