import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  Crosshair,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { api } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';
import type { ChapterContent, RagCitation } from '../../types/reader';
import { findCitationMatchParagraphIndices } from '../../utils/aiHelpers';
import {
  ensureCustomFontLoaded,
  resolveMobileFontCss,
  resolveMobileFontWeight,
  resolveMobilePadding,
} from '../mobileFonts';
import type { MobileReadingTheme } from '../mobileThemes';
import { stripLeadingParagraphSpaces } from './horizontalPagination';

export interface AiCitationViewerProps {
  open: boolean;
  bookId: string;
  citations: RagCitation[];
  initialIndex: number;
  currentReadingChapter: number;
  theme: MobileReadingTheme;
  onBack: () => void;
  onJumpToChapter?: (chapterIndex: number) => void;
}

export const AiCitationViewer: React.FC<AiCitationViewerProps> = ({
  open,
  bookId,
  citations,
  initialIndex,
  currentReadingChapter,
  theme,
  onBack,
  onJumpToChapter,
}) => {
  const settings = useReaderStore((s) => s.settings);
  const [selectedIdx, setSelectedIdx] = useState(initialIndex);
  const [chapter, setChapter] = useState<ChapterContent | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chapterCacheRef = useRef<Map<string, ChapterContent>>(new Map());
  const loadSeqRef = useRef(0);
  const firstMatchRef = useRef<HTMLParagraphElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const clamped = Math.max(0, Math.min(Math.max(0, citations.length - 1), initialIndex));
    setSelectedIdx(clamped);
  }, [open, initialIndex, citations]);

  const activeCitation = citations[selectedIdx] ?? citations[0] ?? null;
  const activeChapterIdx = activeCitation?.chapterIndex ?? null;

  const mobilePadding = useMemo(
    () => resolveMobilePadding(settings),
    [settings.mobilePaddingX, settings.mobilePaddingLeft, settings.mobilePaddingRight],
  );
  const resolvedFontFamily = useMemo(
    () => resolveMobileFontCss(settings.mobileFontFamily),
    [settings.mobileFontFamily],
  );
  const resolvedFontWeight = useMemo(
    () => resolveMobileFontWeight(settings.mobileFontWeight),
    [settings.mobileFontWeight],
  );

  useEffect(() => {
    if (open) {
      void ensureCustomFontLoaded(settings.mobileFontFamily);
    }
  }, [open, settings.mobileFontFamily]);

  const fetchChapter = useCallback(
    async (targetBookId: string, targetChapterIdx: number, bypassCache = false) => {
      const cacheKey = `${targetBookId}:${targetChapterIdx}`;
      if (!bypassCache) {
        const cached = chapterCacheRef.current.get(cacheKey);
        if (cached) {
          setChapter(cached);
          setError(null);
          setLoading(false);
          return;
        }
      }
      const seq = ++loadSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const data = await api.getChapterContent(targetBookId, targetChapterIdx, false);
        if (seq !== loadSeqRef.current) return;
        chapterCacheRef.current.set(cacheKey, data);
        setChapter(data);
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        setChapter(null);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    if (!open || !bookId || activeChapterIdx === null) return;
    void fetchChapter(bookId, activeChapterIdx);
    return () => {
      loadSeqRef.current += 1;
    };
  }, [open, bookId, activeChapterIdx, fetchChapter]);

  const matchedIndices = useMemo(() => {
    if (!chapter || !activeCitation?.snippet) return [];
    return findCitationMatchParagraphIndices(chapter.paragraphs, activeCitation.snippet);
  }, [chapter, activeCitation]);

  const matchedSet = useMemo(() => new Set(matchedIndices), [matchedIndices]);
  const firstMatchIdx = matchedIndices.length > 0 ? matchedIndices[0] : -1;

  const scrollToMatch = useCallback((smooth: boolean) => {
    if (firstMatchRef.current) {
      firstMatchRef.current.scrollIntoView({
        behavior: smooth ? 'smooth' : 'auto',
        block: 'center',
      });
    } else if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTop = 0;
    }
  }, []);

  useEffect(() => {
    if (!open || loading || !chapter) return;
    const raf = requestAnimationFrame(() => {
      scrollToMatch(false);
    });
    return () => cancelAnimationFrame(raf);
  }, [open, loading, chapter, selectedIdx, firstMatchIdx, scrollToMatch]);

  if (!open || !activeCitation) return null;

  const isSameAsCurrent = activeCitation.chapterIndex === currentReadingChapter;
  const subtleBg = theme.isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)';
  const highlightBg = theme.isDark
    ? 'rgba(255, 106, 61, 0.16)'
    : 'rgba(250, 84, 28, 0.11)';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="引用原文查看"
      className="fixed inset-0 z-[60] flex flex-col overflow-hidden"
      style={{
        backgroundColor: theme.bg,
        color: theme.text,
      }}
    >
      {/* Top Bar */}
      <header
        className="shrink-0 safe-pt border-b shadow-sm"
        style={{
          backgroundColor: theme.surface,
          borderColor: theme.border,
          color: theme.text,
        }}
      >
        <div className="h-[52px] px-2 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onBack}
            className="min-h-[40px] pl-1.5 pr-3 rounded-full inline-flex items-center gap-1 text-[13px] font-semibold active:opacity-70 transition-opacity shrink-0"
            style={{ color: theme.text }}
          >
            <ArrowLeft className="w-4 h-4 shrink-0" />
            <span>返回 AI 对话</span>
          </button>

          <div className="flex items-center gap-1.5 shrink-0">
            {firstMatchIdx >= 0 && (
              <button
                type="button"
                onClick={() => scrollToMatch(true)}
                aria-label="定位引用片段"
                className="min-h-[36px] px-2.5 rounded-full text-[11px] font-medium border inline-flex items-center gap-1 active:opacity-75"
                style={{
                  backgroundColor: subtleBg,
                  borderColor: theme.border,
                  color: theme.text,
                }}
              >
                <Crosshair className="w-3.5 h-3.5 shrink-0" style={{ color: theme.accent }} />
                <span>定位引用</span>
              </button>
            )}
            {onJumpToChapter && !isSameAsCurrent && (
              <button
                type="button"
                onClick={() => onJumpToChapter(activeCitation.chapterIndex)}
                className="min-h-[36px] px-2.5 rounded-full text-[11px] font-semibold border inline-flex items-center gap-0.5 active:opacity-75"
                style={{
                  backgroundColor: subtleBg,
                  borderColor: theme.accent,
                  color: theme.accent,
                }}
              >
                <span>跳到此章</span>
                <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
              </button>
            )}
          </div>
        </div>

        {/* Multi-citation quick switcher */}
        {citations.length > 1 && (
          <div
            className="px-3 pb-2.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar"
          >
            {citations.map((c, idx) => {
              const active = idx === selectedIdx;
              return (
                <button
                  key={`${c.chapterIndex}-${idx}`}
                  type="button"
                  onClick={() => setSelectedIdx(idx)}
                  className="shrink-0 h-7 px-2.5 rounded-full text-[11px] font-medium border inline-flex items-center gap-1 active:opacity-75 transition-colors whitespace-nowrap"
                  style={{
                    backgroundColor: active ? theme.accent : subtleBg,
                    borderColor: active ? theme.accent : theme.border,
                    color: active ? '#FFFFFF' : theme.secondary,
                  }}
                >
                  <span className="tabular-nums">第 {c.chapterIndex + 1} 章</span>
                  <span className="max-w-[110px] truncate">{c.chapterTitle}</span>
                </button>
              );
            })}
          </div>
        )}
      </header>

      {/* Main Read-Only Chapter Canvas */}
      <div
        ref={scrollContainerRef}
        className="flex-1 min-h-0 overflow-y-auto overscroll-contain no-scrollbar"
        style={{
          paddingLeft: `${mobilePadding.left}px`,
          paddingRight: `${mobilePadding.right}px`,
          fontFamily: resolvedFontFamily,
          fontWeight: resolvedFontWeight,
          fontSize: `${settings.mobileFontSize}px`,
          lineHeight: settings.mobileLineHeight,
          color: theme.text,
        }}
      >
        <div className="py-5 space-y-4">
          {/* Chapter Title & Citation Info */}
          <div className="space-y-1.5">
            <div
              className="text-[11px] font-sans inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border"
              style={{
                backgroundColor: subtleBg,
                borderColor: theme.border,
                color: theme.secondary,
              }}
            >
              <BookOpen className="w-3 h-3 shrink-0" style={{ color: theme.accent }} />
              <span>
                第 {activeCitation.chapterIndex + 1} 章 · 引用原文预览
                {firstMatchIdx >= 0 ? '（已高亮定位）' : ''}
              </span>
            </div>
            <h2
              style={{
                fontSize: `${Math.round(settings.mobileFontSize * 1.28)}px`,
                lineHeight: 1.4,
                fontWeight: 700,
                color: theme.text,
                margin: 0,
              }}
            >
              {chapter?.title ?? activeCitation.chapterTitle}
            </h2>
          </div>

          {loading ? (
            <div
              className="py-12 flex flex-col items-center justify-center gap-2 text-xs font-sans"
              style={{ color: theme.secondary }}
            >
              <Loader2 className="w-5 h-5 animate-spin" style={{ color: theme.accent }} />
              <span>正在加载引用章节原文…</span>
            </div>
          ) : error ? (
            <div className="space-y-3 font-sans">
              <div
                className="rounded-xl border p-3 text-xs flex items-start gap-2"
                style={{
                  backgroundColor: theme.isDark ? 'rgba(239,68,68,0.12)' : 'rgba(239,68,68,0.08)',
                  borderColor: theme.isDark ? 'rgba(239,68,68,0.35)' : 'rgba(239,68,68,0.28)',
                  color: theme.isDark ? '#FCA5A5' : '#B91C1C',
                }}
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0 space-y-2">
                  <div className="break-words">加载整章失败：{error}</div>
                  <button
                    type="button"
                    onClick={() => void fetchChapter(bookId, activeCitation.chapterIndex, true)}
                    className="min-h-[34px] px-3 rounded-lg text-xs font-semibold text-white inline-flex items-center gap-1"
                    style={{ backgroundColor: theme.accent }}
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>重试加载整章</span>
                  </button>
                </div>
              </div>

              {activeCitation.snippet && (
                <div
                  className="rounded-xl border p-3.5 space-y-1.5"
                  style={{
                    backgroundColor: highlightBg,
                    borderColor: theme.accent,
                    fontFamily: resolvedFontFamily,
                    fontWeight: resolvedFontWeight,
                    fontSize: `${settings.mobileFontSize}px`,
                    lineHeight: settings.mobileLineHeight,
                  }}
                >
                  <div className="text-[11px] font-sans font-semibold" style={{ color: theme.accent }}>
                    引用原文片段
                  </div>
                  <p className="m-0 whitespace-pre-wrap break-words">{activeCitation.snippet}</p>
                </div>
              )}
            </div>
          ) : chapter && chapter.paragraphs.length > 0 ? (
            <div>
              {firstMatchIdx < 0 && activeCitation.snippet && (
                <div
                  className="rounded-xl border p-3 mb-4 space-y-1"
                  style={{ backgroundColor: highlightBg, borderColor: theme.border }}
                >
                  <div className="text-xs font-semibold" style={{ color: theme.text }}>
                    未在正文中精确匹配，引用片段如下
                  </div>
                  <p
                    className="m-0 text-xs leading-relaxed whitespace-pre-wrap break-words"
                    style={{ color: theme.secondary }}
                  >
                    {activeCitation.snippet}
                  </p>
                </div>
              )}
              {chapter.paragraphs.map((rawText, idx) => {
                const text = stripLeadingParagraphSpaces(rawText);
                const shouldIndent =
                  settings.textIndent && !(settings.mobileSkipFirstIndent && idx === 0);
                const isHit = matchedSet.has(idx);
                return (
                  <p
                    key={idx}
                    ref={idx === firstMatchIdx ? firstMatchRef : undefined}
                    data-citation-hit={isHit ? 'true' : undefined}
                    style={{
                      marginTop: 0,
                      marginBottom: `${settings.mobileParagraphGap}px`,
                      textIndent: shouldIndent ? '2em' : '0',
                      textAlign: 'justify',
                      wordBreak: 'break-word',
                      overflowWrap: 'anywhere',
                      ...(isHit
                        ? {
                            backgroundColor: highlightBg,
                            borderLeft: `3px solid ${theme.accent}`,
                            padding: '6px 10px',
                            marginLeft: '-10px',
                            marginRight: '-10px',
                            borderRadius: '8px',
                          }
                        : undefined),
                    }}
                  >
                    {text}
                  </p>
                );
              })}
            </div>
          ) : (
            <div className="py-10 text-center text-xs font-sans" style={{ color: theme.secondary }}>
              {activeCitation.snippet || '（本章暂无正文内容）'}
            </div>
          )}
        </div>
      </div>

      {/* Subtle footer reminder */}
      <footer
        className="shrink-0 safe-pb border-t px-4 py-2 text-[11px] text-center"
        style={{
          backgroundColor: theme.surface,
          borderColor: theme.border,
          color: theme.secondary,
        }}
      >
        预览模式 · 不会更改当前阅读进度（第 {currentReadingChapter + 1} 章）
      </footer>
    </div>
  );
};
