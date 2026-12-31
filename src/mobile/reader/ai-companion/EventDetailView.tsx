import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Loader2, RefreshCw, Sparkles } from 'lucide-react';
import { api } from '../../../services/api';
import type { StoryEvent } from '../../../types/reader';
import type { MobileReadingTheme } from '../../mobileThemes';
import {
  eventImportanceColors,
  eventImportanceLabel,
  eventStatusLabel,
  formatChapterLabel,
  formatChapterRange,
  formatErrorMessage,
} from './characterUtils';

export interface EventDetailViewProps {
  bookId: string;
  eventId: string;
  currentChapter: number;
  theme: MobileReadingTheme;
  onBack: () => void;
  onOpenCharacter: (characterId: string) => void;
  onDeepAnalyze: (prompt: string, opts: { focusEventId?: string }) => void;
  onJumpToChapter: (chapterIndex: number) => void;
}

export const EventDetailView: React.FC<EventDetailViewProps> = ({
  bookId,
  eventId,
  currentChapter,
  theme,
  onBack,
  onOpenCharacter,
  onDeepAnalyze,
  onJumpToChapter,
}) => {
  const [loaded, setLoaded] = useState<{ events: StoryEvent[]; chapter: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const seqRef = useRef(0);
  const subtleBg = theme.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.035)';
  const cardBg = theme.isDark ? 'rgba(255,255,255,0.04)' : theme.surface;
  const accentSoft = theme.isDark ? 'rgba(250, 132, 60, 0.16)' : 'rgba(234, 88, 12, 0.11)';

  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await api.aiListEvents({ bookId, currentChapter });
      if (seq !== seqRef.current) return;
      setLoaded({
        events: Array.isArray(res.events) ? res.events : [],
        chapter: currentChapter,
      });
    } catch (err) {
      if (seq !== seqRef.current) return;
      setError(formatErrorMessage(err));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [bookId, currentChapter]);

  useEffect(() => {
    void load();
    return () => {
      seqRef.current += 1;
    };
  }, [load, retryNonce]);

  const event = useMemo(
    () =>
      loaded && loaded.chapter === currentChapter
        ? loaded.events.find((ev) => ev.id === eventId && ev.firstChapter <= currentChapter) ?? null
        : null,
    [loaded, eventId, currentChapter],
  );
  const events = loaded && loaded.chapter === currentChapter ? loaded.events : null;

  const evidence = useMemo(
    () => (event?.evidence ?? []).filter((ev) => ev.chapterIndex <= currentChapter),
    [event, currentChapter],
  );

  return (
    <div className="h-full flex flex-col min-h-0" style={{ backgroundColor: theme.bg, color: theme.text }}>
      <div
        className="shrink-0 h-12 px-3 border-b flex items-center gap-2"
        style={{ backgroundColor: theme.surface, borderColor: theme.border }}
      >
        <button
          type="button"
          onClick={onBack}
          className="h-9 pr-2 -ml-1 rounded-full text-xs font-semibold active:opacity-70 shrink-0"
          style={{ color: theme.text }}
        >
          ‹ 返回
        </button>
        <h2 className="flex-1 min-w-0 text-[15px] font-bold truncate">{event?.title || '事件详情'}</h2>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          aria-label="刷新事件详情"
          className="w-9 h-9 rounded-full flex items-center justify-center active:opacity-70 shrink-0"
          style={{ color: theme.secondary }}
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3">
        {loading && !events ? (
          <div className="py-20 flex flex-col items-center justify-center gap-2 text-xs" style={{ color: theme.secondary }}>
            <Loader2 className="w-5 h-5 animate-spin" style={{ color: theme.accent }} />
            <span>正在加载事件详情…</span>
          </div>
        ) : error && !events ? (
          <div className="py-16 px-6 text-center">
            <p className="text-sm font-semibold">事件详情加载失败</p>
            <p className="text-xs mt-2 break-words" style={{ color: theme.secondary }}>
              {error}
            </p>
            <button
              type="button"
              onClick={() => setRetryNonce((n) => n + 1)}
              className="mt-4 h-9 px-4 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 border"
              style={{ borderColor: theme.accent, color: theme.accent, backgroundColor: accentSoft }}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>重试</span>
            </button>
          </div>
        ) : !event ? (
          <div className="py-16 px-6 text-center">
            <p className="text-sm font-semibold">未找到该事件</p>
            <p className="text-xs mt-2" style={{ color: theme.secondary }}>
              该事件可能尚未在当前阅读进度内发生，或已被更新合并
            </p>
            <button
              type="button"
              onClick={() => setRetryNonce((n) => n + 1)}
              className="mt-4 h-9 px-4 rounded-full text-xs font-semibold border"
              style={{ borderColor: theme.accent, color: theme.accent }}
            >
              重新加载
            </button>
          </div>
        ) : (
          <div className="space-y-3 pb-2">
            <section className="p-3.5 rounded-2xl border" style={{ backgroundColor: cardBg, borderColor: theme.border }}>
              <div className="flex items-center gap-1.5 flex-wrap">
                <span
                  className="px-2 py-0.5 rounded text-[10px] font-semibold"
                  style={{
                    backgroundColor: eventImportanceColors(event.importance, theme.isDark).bg,
                    color: eventImportanceColors(event.importance, theme.isDark).fg,
                  }}
                >
                  {eventImportanceLabel(event.importance)}
                </span>
                <span
                  className="px-2 py-0.5 rounded text-[10px]"
                  style={{ backgroundColor: subtleBg, color: theme.secondary }}
                >
                  {eventStatusLabel(event.status)}
                </span>
                <span className="ml-auto text-[11px]" style={{ color: theme.secondary }}>
                  {formatChapterRange(event.firstChapter, Math.min(event.lastChapter, currentChapter))}
                </span>
              </div>
              <h1 className="mt-2.5 text-[18px] font-bold leading-snug">{event.title}</h1>
              {event.summary && (
                <p className="mt-2 text-[13px] leading-relaxed" style={{ color: theme.text }}>
                  {event.summary}
                </p>
              )}
            </section>

            <section className="p-3.5 rounded-2xl border" style={{ backgroundColor: cardBg, borderColor: theme.border }}>
              <h3 className="text-[13px] font-bold mb-2.5">参与人物与作用</h3>
              {(event.participants ?? []).length === 0 ? (
                <p className="text-xs" style={{ color: theme.secondary }}>
                  暂未记录参与人物
                </p>
              ) : (
                <div className="space-y-2.5">
                  {(event.participants ?? []).map((p, idx) => (
                    <div
                      key={`${p.characterId}-${idx}`}
                      className="p-3 rounded-xl border"
                      style={{ backgroundColor: subtleBg, borderColor: theme.border }}
                    >
                      <div className="flex items-center gap-2 flex-wrap">
                        <button
                          type="button"
                          onClick={() => p.characterId && onOpenCharacter(p.characterId)}
                          className="text-[14px] font-bold active:opacity-70"
                          style={{ color: theme.accent }}
                        >
                          {p.characterName}
                        </button>
                        {p.roleInEvent && (
                          <span
                            className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                            style={{ backgroundColor: accentSoft, color: theme.accent }}
                          >
                            {p.roleInEvent}
                          </span>
                        )}
                      </div>
                      <div className="mt-2 space-y-1 text-xs leading-relaxed">
                        <p>
                          <span style={{ color: theme.secondary }}>具体行动：</span>
                          <span>{p.action}</span>
                        </p>
                        <p>
                          <span style={{ color: theme.secondary }}>产生的影响：</span>
                          <span>{p.impact}</span>
                        </p>
                        {p.outcome && (
                          <p>
                            <span style={{ color: theme.secondary }}>个人结果：</span>
                            <span>{p.outcome}</span>
                          </p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {((event.factionNames ?? []).length > 0 || (event.clueTitles ?? []).length > 0) && (
              <section className="p-3.5 rounded-2xl border space-y-3" style={{ backgroundColor: cardBg, borderColor: theme.border }}>
                {(event.factionNames ?? []).length > 0 && (
                  <div>
                    <h3 className="text-[12px] font-semibold mb-2" style={{ color: theme.secondary }}>
                      涉及势力
                    </h3>
                    <div className="flex flex-wrap gap-1.5">
                      {(event.factionNames ?? []).map((name) => (
                        <span
                          key={name}
                          className="px-2.5 py-1 rounded-full text-xs border"
                          style={{ backgroundColor: subtleBg, borderColor: theme.border, color: theme.text }}
                        >
                          {name}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
                {(event.clueTitles ?? []).length > 0 && (
                  <div>
                    <h3 className="text-[12px] font-semibold mb-2" style={{ color: theme.secondary }}>
                      关联线索 / 伏笔
                    </h3>
                    <div className="flex flex-wrap gap-1.5">
                      {(event.clueTitles ?? []).map((title) => (
                        <span
                          key={title}
                          className="px-2.5 py-1 rounded-full text-xs border"
                          style={{ backgroundColor: accentSoft, borderColor: 'transparent', color: theme.accent }}
                        >
                          {title}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            )}

            <section className="p-3.5 rounded-2xl border" style={{ backgroundColor: cardBg, borderColor: theme.border }}>
              <div className="flex items-center justify-between mb-2.5">
                <h3 className="text-[13px] font-bold">原文证据</h3>
                <span className="text-[11px]" style={{ color: theme.secondary }}>
                  {evidence.length} 条
                </span>
              </div>
              {evidence.length === 0 ? (
                <p className="text-xs" style={{ color: theme.secondary }}>
                  暂无当前章内的原文证据
                </p>
              ) : (
                <div className="space-y-2">
                  {evidence.map((ev) => (
                    <div
                      key={ev.id}
                      className="p-3 rounded-xl border"
                      style={{ backgroundColor: subtleBg, borderColor: theme.border }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold truncate">
                          {ev.chapterTitle || formatChapterLabel(ev.chapterIndex)}
                        </span>
                        <button
                          type="button"
                          onClick={() => onJumpToChapter(ev.chapterIndex)}
                          className="shrink-0 text-[11px] font-semibold inline-flex items-center gap-0.5 active:opacity-70"
                          style={{ color: theme.accent }}
                        >
                          <span>跳转到第 {ev.chapterIndex + 1} 章</span>
                          <ArrowUpRight className="w-3 h-3" />
                        </button>
                      </div>
                      {ev.snippet && (
                        <p className="mt-2 text-xs leading-relaxed" style={{ color: theme.secondary }}>
                          “{ev.snippet}”
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <button
              type="button"
              onClick={() =>
                onDeepAnalyze(
                  '请结合原文深度复盘大事件「' + event.title + '」的前因后果、关键转折、各方人物动机与后续影响。',
                  { focusEventId: event.id },
                )
              }
              className="w-full h-11 rounded-2xl text-sm font-semibold inline-flex items-center justify-center gap-2 text-white shadow-sm active:opacity-85"
              style={{ backgroundColor: theme.accent }}
            >
              <Sparkles className="w-4 h-4" />
              <span>AI 深度复盘此事件</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
