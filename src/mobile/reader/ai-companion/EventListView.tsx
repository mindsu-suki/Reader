import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, RefreshCw, Search, Sparkles, X } from 'lucide-react';
import { api } from '../../../services/api';
import type { StoryEvent } from '../../../types/reader';
import type { MobileReadingTheme } from '../../mobileThemes';
import {
  eventImportanceColors,
  eventImportanceLabel,
  eventStatusLabel,
  formatChapterRange,
  formatErrorMessage,
  sortEventsForDisplay,
} from './characterUtils';

export interface EventListViewProps {
  bookId: string;
  currentChapter: number;
  theme: MobileReadingTheme;
  initialCharacterId?: string | null;
  onBack?: () => void;
  onOpenEvent: (eventId: string) => void;
  onOpenCharacter: (characterId: string) => void;
}

export const EventListView: React.FC<EventListViewProps> = ({
  bookId,
  currentChapter,
  theme,
  initialCharacterId,
  onBack,
  onOpenEvent,
  onOpenCharacter,
}) => {
  const [onlyRelated, setOnlyRelated] = useState(Boolean(initialCharacterId));
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [events, setEvents] = useState<StoryEvent[]>([]);
  const [loadedContextKey, setLoadedContextKey] = useState('');
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const seqRef = useRef(0);
  const contextKey = `${bookId}:${currentChapter}`;
  const isCurrentContext = loadedContextKey === contextKey;
  const subtleBg = theme.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.035)';
  const cardBg = theme.isDark ? 'rgba(255,255,255,0.04)' : theme.surface;
  const accentSoft = theme.isDark ? 'rgba(250, 132, 60, 0.16)' : 'rgba(234, 88, 12, 0.11)';

  useEffect(() => {
    setOnlyRelated(Boolean(initialCharacterId));
  }, [initialCharacterId]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 200);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    const characterId = initialCharacterId && onlyRelated ? initialCharacterId : null;
    api
      .aiListEvents({
        bookId,
        currentChapter,
        characterId,
        query: debouncedQuery || null,
      })
      .then((res) => {
        if (seq !== seqRef.current) return;
        setEvents(Array.isArray(res.events) ? res.events : []);
        setLoadedContextKey(contextKey);
        setHasLoaded(true);
      })
      .catch((err) => {
        if (seq !== seqRef.current) return;
        setError(formatErrorMessage(err));
      })
      .finally(() => {
        if (seq === seqRef.current) setLoading(false);
      });
  }, [bookId, currentChapter, initialCharacterId, onlyRelated, debouncedQuery, retryNonce]);

  const visibleEvents = useMemo(() => {
    if (!isCurrentContext) return [];
    return sortEventsForDisplay(events, currentChapter);
  }, [events, currentChapter, isCurrentContext]);

  return (
    <div className="h-full flex flex-col min-h-0" style={{ backgroundColor: theme.bg, color: theme.text }}>
      <div
        className="shrink-0 px-4 pt-3 pb-3 border-b"
        style={{ backgroundColor: theme.surface, borderColor: theme.border }}
      >
        <div className="flex items-center gap-2">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="h-8 pr-2 -ml-1 rounded-full text-xs font-semibold active:opacity-70 shrink-0"
              style={{ color: theme.text }}
            >
              ‹ 返回
            </button>
          )}
          <div className="flex-1 min-w-0">
            <h2 className="text-[17px] font-bold leading-tight">大事件</h2>
            <p className="text-[11px] mt-0.5" style={{ color: theme.secondary }}>
              截至第 {currentChapter + 1} 章 · 已记录 {visibleEvents.length} 件事件
            </p>
          </div>
        </div>

        <div
          className="mt-3 flex items-center gap-2 h-9 px-3 rounded-xl border"
          style={{ backgroundColor: theme.bg, borderColor: theme.border }}
        >
          <Search className="w-4 h-4 shrink-0" style={{ color: theme.secondary }} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索事件标题或概述…"
            aria-label="搜索事件"
            className="flex-1 min-w-0 bg-transparent outline-none text-xs placeholder:opacity-60"
            style={{ color: theme.text }}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="清空事件搜索"
              className="p-0.5 rounded-full active:opacity-60"
              style={{ color: theme.secondary }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {initialCharacterId && (
          <div className="mt-2.5 flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setOnlyRelated(true)}
              className="h-7 px-3 rounded-full text-[11px] font-medium border"
              style={{
                backgroundColor: onlyRelated ? theme.accent : subtleBg,
                borderColor: onlyRelated ? theme.accent : theme.border,
                color: onlyRelated ? '#FFFFFF' : theme.text,
              }}
            >
              仅相关人物
            </button>
            <button
              type="button"
              onClick={() => setOnlyRelated(false)}
              className="h-7 px-3 rounded-full text-[11px] font-medium border"
              style={{
                backgroundColor: !onlyRelated ? theme.accent : subtleBg,
                borderColor: !onlyRelated ? theme.accent : theme.border,
                color: !onlyRelated ? '#FFFFFF' : theme.text,
              }}
            >
              全部事件
            </button>
          </div>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3">
        {(!isCurrentContext && !error) || (loading && !hasLoaded) ? (
          <div className="py-20 flex flex-col items-center justify-center gap-2 text-xs" style={{ color: theme.secondary }}>
            <Loader2 className="w-5 h-5 animate-spin" style={{ color: theme.accent }} />
            <span>正在加载大事件…</span>
          </div>
        ) : error && (!hasLoaded || !isCurrentContext) ? (
          <div className="py-16 px-6 text-center">
            <p className="text-sm font-semibold">事件加载失败</p>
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
        ) : visibleEvents.length === 0 ? (
          <div className="py-14 px-6 text-center">
            <Sparkles className="w-8 h-8 mx-auto mb-3 opacity-40" />
            <p className="text-sm font-semibold">
              {debouncedQuery
                ? `没有找到匹配「${debouncedQuery}」的事件`
                : onlyRelated && initialCharacterId
                  ? '该人物在当前进度内暂无相关大事件'
                  : '当前进度内暂无已记录的大事件'}
            </p>
            <p className="text-xs mt-1.5" style={{ color: theme.secondary }}>
              {debouncedQuery
                ? '换个关键词试试，或清空搜索查看全部'
                : '阅读并积累剧情记忆后，关键事件会自动收录'}
            </p>
            {debouncedQuery ? (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="mt-4 h-9 px-4 rounded-full text-xs font-semibold border"
                style={{ borderColor: theme.accent, color: theme.accent }}
              >
                清空搜索
              </button>
            ) : (
              onlyRelated &&
              initialCharacterId && (
                <button
                  type="button"
                  onClick={() => setOnlyRelated(false)}
                  className="mt-4 h-9 px-4 rounded-full text-xs font-semibold border"
                  style={{ borderColor: theme.accent, color: theme.accent }}
                >
                  查看全部事件
                </button>
              )
            )}
          </div>
        ) : (
          <div className="space-y-2.5">
            {error && hasLoaded && (
              <div
                className="mb-1 px-3 py-2 rounded-xl text-xs flex items-center justify-between gap-2 border"
                style={{ borderColor: theme.border, color: theme.secondary }}
              >
                <span className="truncate">刷新失败：{error}</span>
                <button
                  type="button"
                  onClick={() => setRetryNonce((n) => n + 1)}
                  className="font-semibold shrink-0"
                  style={{ color: theme.accent }}
                >
                  重试
                </button>
              </div>
            )}
            {visibleEvents.map((ev) => {
              const imp = eventImportanceColors(ev.importance, theme.isDark);
              const participants = (ev.participants ?? []).filter((p) => p.characterName);
              return (
                <div
                  key={ev.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => onOpenEvent(ev.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onOpenEvent(ev.id);
                    }
                  }}
                  className="p-3.5 rounded-2xl border cursor-pointer active:opacity-80 transition-opacity"
                  style={{ backgroundColor: cardBg, borderColor: theme.border }}
                >
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-semibold leading-none"
                      style={{ backgroundColor: imp.bg, color: imp.fg }}
                    >
                      {eventImportanceLabel(ev.importance)}
                    </span>
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] leading-none"
                      style={{ backgroundColor: subtleBg, color: theme.secondary }}
                    >
                      {eventStatusLabel(ev.status)}
                    </span>
                    <span className="ml-auto text-[10px] shrink-0" style={{ color: theme.secondary }}>
                      {formatChapterRange(ev.firstChapter, Math.min(ev.lastChapter, currentChapter))}
                    </span>
                  </div>

                  <h3 className="mt-2 text-[14px] font-bold leading-snug">{ev.title}</h3>
                  {ev.summary && (
                    <p className="mt-1.5 text-xs leading-relaxed line-clamp-3" style={{ color: theme.secondary }}>
                      {ev.summary}
                    </p>
                  )}

                  {participants.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      {participants.map((p, idx) => (
                        <button
                          key={`${p.characterId}-${idx}`}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (p.characterId) onOpenCharacter(p.characterId);
                          }}
                          className="px-2 py-1 rounded-full text-[11px] border active:opacity-70"
                          style={{
                            backgroundColor: subtleBg,
                            borderColor: theme.border,
                            color: theme.text,
                          }}
                        >
                          {p.characterName}
                          {p.roleInEvent ? (
                            <span className="ml-1 text-[10px]" style={{ color: theme.secondary }}>
                              ·{p.roleInEvent}
                            </span>
                          ) : null}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
