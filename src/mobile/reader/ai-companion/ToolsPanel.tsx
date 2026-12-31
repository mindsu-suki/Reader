import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { SimpleMarkdown } from '../../../components/common/SimpleMarkdown';
import { api, isTauriRuntime } from '../../../services/api';
import { useReaderStore } from '../../../store/useReaderStore';
import type { AiChapterSummaryResult, AiRecapResult } from '../../../types/reader';
import { isAiConfigured } from '../../../utils/aiHelpers';
import type { MobileReadingTheme } from '../../mobileThemes';

export interface ToolsPanelProps {
  bookId: string;
  currentChapter: number;
  theme: MobileReadingTheme;
  onOpenAiSettings?: () => void;
  onOpenRebuild: () => void;
  onOpenDeepAgent?: (prompt: string) => void;
}

const RECAP_COUNT_OPTIONS = [3, 5, 10] as const;

function getErrorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export const ToolsPanel: React.FC<ToolsPanelProps> = ({
  bookId,
  currentChapter,
  theme,
  onOpenAiSettings,
  onOpenRebuild,
  onOpenDeepAgent,
}) => {
  const settings = useReaderStore((s) => s.settings);
  const chapters = useReaderStore((s) => s.chapters);
  const chaptersBookId = useReaderStore((s) => s.chaptersBookId);
  const memorizedChaptersByBook = useReaderStore((s) => s.memorizedChaptersByBook);
  const memorizingChaptersByBook = useReaderStore((s) => s.memorizingChaptersByBook);
  const refreshAiUsage = useReaderStore((s) => s.refreshAiUsage);
  const refreshBookMemoryIndex = useReaderStore((s) => s.refreshBookMemoryIndex);
  const applyRefinedChapter = useReaderStore((s) => s.applyRefinedChapter);
  const notify = useReaderStore((s) => s.notify);

  const tauriRuntime = isTauriRuntime();
  const configured = isAiConfigured(settings);
  const needsConfig = tauriRuntime && !configured;

  const memorizedSet = useMemo(
    () => new Set(memorizedChaptersByBook[bookId] ?? []),
    [memorizedChaptersByBook, bookId],
  );
  const isCurrentMemorizing = (memorizingChaptersByBook[bookId] ?? []).includes(currentChapter);
  const chapterTitle = useMemo(() => {
    if (chaptersBookId === bookId) {
      return chapters.find((c) => c.index === currentChapter)?.title ?? chapters[currentChapter]?.title;
    }
    return undefined;
  }, [chapters, chaptersBookId, bookId, currentChapter]);

  const toolKey = `${bookId}:${currentChapter}`;
  const [summary, setSummary] = useState<AiChapterSummaryResult | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);

  const [recapCount, setRecapCount] = useState<3 | 5 | 10>(5);
  const [recap, setRecap] = useState<AiRecapResult | null>(null);
  const [recapLoading, setRecapLoading] = useState(false);
  const [recapFilling, setRecapFilling] = useState(false);
  const [recapError, setRecapError] = useState<string | null>(null);

  const [refineLoading, setRefineLoading] = useState(false);
  const [refineError, setRefineError] = useState<string | null>(null);
  const [refineInfo, setRefineInfo] = useState<{
    key: string;
    chars: number;
    paragraphs: number;
  } | null>(null);

  const summarySeqRef = useRef(0);
  const recapSeqRef = useRef(0);
  const refineSeqRef = useRef(0);

  useEffect(() => {
    summarySeqRef.current += 1;
    recapSeqRef.current += 1;
    refineSeqRef.current += 1;
    setSummary(null);
    setSummaryLoading(false);
    setSummaryError(null);
    setRecap(null);
    setRecapLoading(false);
    setRecapFilling(false);
    setRecapError(null);
    setRefineLoading(false);
    setRefineError(null);
    setRefineInfo(null);
  }, [toolKey]);

  useEffect(() => {
    return () => {
      summarySeqRef.current += 1;
      recapSeqRef.current += 1;
      refineSeqRef.current += 1;
    };
  }, []);

  const subtleCardBg = theme.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.035)';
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

  const handleSummarizeChapter = async (force: boolean) => {
    if (!bookId || summaryLoading || (needsConfig && (force || !memorizedSet.has(currentChapter)))) {
      return;
    }
    const seq = ++summarySeqRef.current;
    setSummaryLoading(true);
    setSummaryError(null);
    try {
      const res = await api.aiSummarizeChapter(bookId, currentChapter, force);
      if (seq !== summarySeqRef.current) return;
      setSummary(res);
      void refreshBookMemoryIndex(bookId);
      void refreshAiUsage();
    } catch (err) {
      if (seq !== summarySeqRef.current) return;
      setSummaryError(getErrorText(err));
    } finally {
      if (seq === summarySeqRef.current) {
        setSummaryLoading(false);
      }
    }
  };

  const handleRecap = async (overrideCount?: number) => {
    const count = overrideCount ?? recapCount;
    if (!bookId || recapLoading || needsConfig) return;
    const seq = ++recapSeqRef.current;
    setRecapLoading(true);
    setRecapError(null);
    try {
      const res = await api.aiRecapRecentDetailed(bookId, currentChapter, count);
      if (seq !== recapSeqRef.current) return;
      setRecap(res);
      void refreshAiUsage();
    } catch (err) {
      if (seq !== recapSeqRef.current) return;
      setRecapError(getErrorText(err));
    } finally {
      if (seq === recapSeqRef.current) {
        setRecapLoading(false);
      }
    }
  };

  const handleFillMissingAndRecap = async () => {
    if (!recap || recapFilling || recapLoading || needsConfig) return;
    const fallbackMissing = Array.from(
      { length: Math.max(0, recap.requestedCount - recap.recapCount) },
      (_, i) =>
        Math.max(0, currentChapter - recap.requestedCount + 1 + i),
    );
    const targets = recap.missingChapters.length ? recap.missingChapters : fallbackMissing;
    const uniqueTargets = Array.from(new Set(targets)).sort((a, b) => a - b);
    const countSnapshot = recapCount;
    setRecapFilling(true);
    setRecapError(null);
    try {
      const result = await useReaderStore.getState().syncBookMemory(bookId, uniqueTargets, {
        fetchUncached: true,
      });
      if (!result) {
        setRecapError('部分章节补齐未完成，请检查网络或书源后重试');
      }
      await handleRecap(countSnapshot);
    } catch (err) {
      setRecapError(getErrorText(err));
    } finally {
      setRecapFilling(false);
    }
  };

  const handleRefineChapter = async () => {
    if (!bookId || refineLoading || needsConfig) return;
    const seq = ++refineSeqRef.current;
    setRefineLoading(true);
    setRefineError(null);
    try {
      const res = await api.aiRefineChapter(bookId, currentChapter);
      if (seq !== refineSeqRef.current) return;
      applyRefinedChapter(res.chapter);
      const chars = res.chapter.paragraphs.reduce((sum, p) => sum + p.length, 0);
      setRefineInfo({
        key: `${bookId}:${currentChapter}`,
        chars,
        paragraphs: res.chapter.paragraphs.length,
      });
      void refreshAiUsage();
      notify('本章 AI 精校已写回本地缓存', 'success');
    } catch (err) {
      if (seq !== refineSeqRef.current) return;
      setRefineError(getErrorText(err));
    } finally {
      if (seq === refineSeqRef.current) {
        setRefineLoading(false);
      }
    }
  };

  const recapIncomplete = Boolean(
    recap && (recap.recapCount < recap.requestedCount || recap.missingChapters.length > 0),
  );
  const isBusyRecap = recapLoading || recapFilling;

  return (
    <div
      className="h-full overflow-y-auto overscroll-contain no-scrollbar px-4 py-3 space-y-3"
      style={{ color: theme.text }}
    >
      <div className="flex items-center justify-between gap-2 text-[11px]" style={{ color: theme.secondary }}>
        <span className="truncate min-w-0">
          当前章节：第 {currentChapter + 1} 章{chapterTitle ? ` · ${chapterTitle}` : ''}
        </span>
        {!tauriRuntime && (
          <span className="shrink-0 px-2 py-0.5 rounded-full border" style={amberBadgeStyle}>
            预览模拟
          </span>
        )}
      </div>

      {needsConfig && (
        <div
          className="rounded-xl border px-3 py-2.5 flex items-center justify-between gap-2.5"
          style={amberBadgeStyle}
        >
          <div className="text-[11px] leading-snug">
            尚未配置 AI 网关，生成总结、前情提要与精校前请先配置。
          </div>
          {onOpenAiSettings && (
            <button
              type="button"
              onClick={onOpenAiSettings}
              className="shrink-0 min-h-[36px] px-3 rounded-lg text-[11px] font-semibold text-white"
              style={{ backgroundColor: theme.accent }}
            >
              去设置 AI
            </button>
          )}
        </div>
      )}

      {/* Card 1: 总结本章 */}
      <div
        className="rounded-2xl p-3.5 border space-y-2.5"
        style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold">总结本章</span>
          {summary?.fromCache && (
            <span className="text-[10px] px-2 py-0.5 rounded-full border font-medium whitespace-nowrap" style={emeraldBadgeStyle}>
              本地缓存 · 0 Token
            </span>
          )}
        </div>
        <p className="m-0 text-[11px] leading-relaxed" style={{ color: theme.secondary }}>
          优先读取本章完整正文并提炼核心剧情与关键事件，结果自动进入章节记忆。
        </p>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={summaryLoading || (needsConfig && !memorizedSet.has(currentChapter))}
            onClick={() => void handleSummarizeChapter(false)}
            className="min-h-[40px] px-3.5 rounded-xl text-xs font-semibold text-white inline-flex items-center gap-1.5 active:opacity-85 disabled:opacity-45 transition-opacity"
            style={{ backgroundColor: theme.accent }}
          >
            {summaryLoading || isCurrentMemorizing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            ) : (
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
            )}
            <span>{summaryLoading ? '正在总结…' : '总结本章'}</span>
          </button>

          <button
            type="button"
            disabled={summaryLoading || needsConfig}
            onClick={() => void handleSummarizeChapter(true)}
            className="min-h-[40px] px-3 rounded-xl text-xs font-medium border inline-flex items-center gap-1 active:opacity-75 disabled:opacity-45 transition-opacity"
            style={{ backgroundColor: theme.surface, borderColor: theme.border, color: theme.text }}
          >
            <RefreshCw className={`w-3 h-3 shrink-0 ${summaryLoading ? 'animate-spin' : ''}`} />
            <span>重跑本章摘要</span>
          </button>

          {onOpenDeepAgent && (
            <button
              type="button"
              onClick={() =>
                onOpenDeepAgent('请结合原文深度分析本章的核心剧情、人物动机与伏笔。')
              }
              className="min-h-[40px] px-3 rounded-xl text-xs font-medium border inline-flex items-center gap-1 active:opacity-75 transition-opacity"
              style={{ backgroundColor: theme.surface, borderColor: theme.accent, color: theme.accent }}
            >
              <Sparkles className="w-3 h-3 shrink-0" />
              <span>用深度分析细读本章</span>
            </button>
          )}
        </div>

        {summaryError && (
          <div className="rounded-xl border px-3 py-2 text-xs break-words" style={errorBoxStyle}>
            {summaryError}
          </div>
        )}

        {summary && (
          <div
            className="rounded-xl p-3 border space-y-2"
            style={{ backgroundColor: theme.surface, borderColor: theme.border }}
          >
            <SimpleMarkdown content={summary.summary} theme={theme} />
            {summary.keyEvents.length > 0 && (
              <ul
                className="pt-2 border-t space-y-1 text-xs leading-snug list-disc pl-4 m-0"
                style={{ borderColor: theme.border, color: theme.secondary }}
              >
                {summary.keyEvents.map((ev, idx) => (
                  <li key={idx}>{ev}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* Card 2: 前情提要 */}
      <div
        className="rounded-2xl p-3.5 border space-y-2.5"
        style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold">前情提要</span>
          {recap?.fromCache && (
            <span className="text-[10px] px-2 py-0.5 rounded-full border font-medium whitespace-nowrap" style={emeraldBadgeStyle}>
              本地缓存 · 0 Token
            </span>
          )}
        </div>

        <div className="grid grid-cols-3 gap-2">
          {RECAP_COUNT_OPTIONS.map((cnt) => {
            const active = recapCount === cnt;
            return (
              <button
                key={cnt}
                type="button"
                onClick={() => setRecapCount(cnt)}
                disabled={isBusyRecap}
                className="min-h-[40px] rounded-xl text-xs font-medium border transition-colors active:opacity-80 disabled:opacity-50"
                style={{
                  backgroundColor: active ? theme.accent : theme.surface,
                  borderColor: active ? theme.accent : theme.border,
                  color: active ? '#FFFFFF' : theme.text,
                }}
              >
                近 {cnt} 章
              </button>
            );
          })}
        </div>

        <button
          type="button"
          disabled={isBusyRecap || needsConfig}
          onClick={() => void handleRecap()}
          className="min-h-[40px] px-3.5 rounded-xl text-xs font-semibold text-white inline-flex items-center gap-1.5 active:opacity-85 disabled:opacity-45 transition-opacity"
          style={{ backgroundColor: theme.accent }}
        >
          {recapLoading ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
          ) : (
            <BookOpen className="w-3.5 h-3.5 shrink-0" />
          )}
          <span>{recapLoading ? '正在生成…' : '生成前情提要'}</span>
        </button>

        {recapError && (
          <div className="rounded-xl border px-3 py-2 text-xs break-words" style={errorBoxStyle}>
            {recapError}
          </div>
        )}

        {recap && recapIncomplete && (
          <div className="rounded-xl border p-3 space-y-2 text-xs" style={amberBadgeStyle}>
            <div className="flex items-start gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>
                {`本次实际覆盖 ${recap.coveredChapters.length}/${recap.requestedCount} 章${
                  recap.missingChapters.length
                    ? '，未包含第 ' + recap.missingChapters.map((c) => c + 1).join('、') + ' 章（正文未缓存）'
                    : ''
                }`}
              </span>
            </div>
            <button
              type="button"
              disabled={isBusyRecap || needsConfig}
              onClick={() => void handleFillMissingAndRecap()}
              className="min-h-[38px] px-3 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 active:opacity-80 disabled:opacity-45"
              style={{ backgroundColor: theme.surface, borderColor: theme.accent, color: theme.accent }}
            >
              {recapFilling && <Loader2 className="w-3 h-3 animate-spin" />}
              <span>{recapFilling ? '正在补齐并重新生成…' : '补齐未覆盖章节后重新生成'}</span>
            </button>
          </div>
        )}

        {recap && (
          <div
            className="rounded-xl p-3 border space-y-2"
            style={{ backgroundColor: theme.surface, borderColor: theme.border }}
          >
            <SimpleMarkdown content={recap.content} theme={theme} />
            <div className="text-[10px] tabular-nums" style={{ color: theme.secondary }}>
              已覆盖 {recap.coveredChapters.length}/{recap.requestedCount} 章
              {recap.fromFullText ? ' · 含完整正文' : ''}
            </div>
          </div>
        )}
      </div>

      {/* Card 3: AI 精校本章 */}
      <div
        className="rounded-2xl p-3.5 border space-y-2.5"
        style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
      >
        <span className="text-sm font-semibold block">AI 精校本章</span>
        <p className="text-[11px] leading-relaxed m-0" style={{ color: theme.secondary }}>
          仅在广告残留、乱码或断行异常时手动使用；精校结果直接写回本地章节缓存，重读 0 Token，可随时刷新恢复原章。
        </p>

        <button
          type="button"
          disabled={refineLoading || needsConfig}
          onClick={() => void handleRefineChapter()}
          className="min-h-[40px] px-3.5 rounded-xl text-xs font-semibold text-white inline-flex items-center gap-1.5 active:opacity-85 disabled:opacity-45 transition-opacity"
          style={{ backgroundColor: theme.accent }}
        >
          {refineLoading ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
          ) : (
            <Wand2 className="w-3.5 h-3.5 shrink-0" />
          )}
          <span>{refineLoading ? '正在精校…' : 'AI 精校本章'}</span>
        </button>

        {refineError && (
          <div className="rounded-xl border px-3 py-2 text-xs break-words" style={errorBoxStyle}>
            {refineError}
          </div>
        )}

        {refineInfo && refineInfo.key === toolKey && (
          <div
            className="rounded-xl border px-3 py-2 text-xs flex items-center gap-1.5"
            style={emeraldBadgeStyle}
          >
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>
              已精修并写入本地缓存（共 {refineInfo.paragraphs} 段、约 {refineInfo.chars} 字）
            </span>
          </div>
        )}
      </div>

      {/* Card 4: 完整重建本书 AI 记忆 */}
      <div
        className="rounded-2xl p-3.5 border space-y-2.5"
        style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
      >
        <span className="text-sm font-semibold block">完整重建本书 AI 记忆</span>
        <p className="text-[11px] leading-relaxed m-0" style={{ color: theme.secondary }}>
          从第 1 章到当前阅读进度重新完整阅读并构建人物志、事件与关系网络。保留已设置的角色音色与手动调整，支持暂停、断点续建与回滚。
        </p>
        <button
          type="button"
          onClick={onOpenRebuild}
          className="min-h-[40px] px-3.5 rounded-xl text-xs font-semibold text-white inline-flex items-center gap-1.5 active:opacity-85 transition-opacity"
          style={{ backgroundColor: theme.accent }}
        >
          <Wand2 className="w-3.5 h-3.5 shrink-0" />
          <span>预估并开始重建</span>
        </button>
      </div>
    </div>
  );
};
