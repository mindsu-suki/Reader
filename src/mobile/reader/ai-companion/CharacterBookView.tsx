import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Archive, ArchiveRestore, GitFork, Loader2, Lock, Network, RefreshCw, Search, Sparkles, Volume2, X } from 'lucide-react';
import { api } from '../../../services/api';
import type { CharacterListItem, CharacterTierCounts } from '../../../types/reader';
import type { MobileReadingTheme } from '../../mobileThemes';
import {
  TIER_LABELS,
  appearanceDistanceLabel,
  formatErrorMessage,
  sortCharacterItems,
  tierBadgeColors,
} from './characterUtils';

export interface CharacterBookViewProps {
  bookId: string;
  currentChapter: number;
  theme: MobileReadingTheme;
  onOpenCharacter: (characterId: string) => void;
  onOpenGraph: () => void;
  onOpenEvents: () => void;
  refreshToken?: number;
}

type FilterKey = 'active' | 'S' | 'A' | 'B' | 'C' | 'archived';
type SortKey = 'recent' | 'tier' | 'name';

const FILTERS: Array<{ key: FilterKey; label: string; countKey: keyof CharacterTierCounts }> = [
  { key: 'active', label: '全部活跃', countKey: 'active' },
  { key: 'S', label: 'S 核心', countKey: 's' },
  { key: 'A', label: 'A 重要', countKey: 'a' },
  { key: 'B', label: 'B 阶段', countKey: 'b' },
  { key: 'C', label: 'C 群演', countKey: 'c' },
  { key: 'archived', label: '已归档', countKey: 'archived' },
];

const SORT_OPTIONS: Array<{ key: SortKey; label: string }> = [
  { key: 'recent', label: '最近出场' },
  { key: 'tier', label: '等级优先' },
  { key: 'name', label: '姓名' },
];

const EMPTY_COUNTS: CharacterTierCounts = { active: 0, s: 0, a: 0, b: 0, c: 0, archived: 0 };

export const CharacterBookView: React.FC<CharacterBookViewProps> = ({
  bookId,
  currentChapter,
  theme,
  onOpenCharacter,
  onOpenGraph,
  onOpenEvents,
  refreshToken = 0,
}) => {
  const [filter, setFilter] = useState<FilterKey>('active');
  const [sortBy, setSortBy] = useState<SortKey>('recent');
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [items, setItems] = useState<CharacterListItem[]>([]);
  const [loadedContextKey, setLoadedContextKey] = useState('');
  const [counts, setCounts] = useState<CharacterTierCounts>(EMPTY_COUNTS);
  const [hasEverLoaded, setHasEverLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const seqRef = useRef(0);
  const contextKey = `${bookId}:${currentChapter}`;
  const isCurrentContext = loadedContextKey === contextKey;
  const subtleBg = theme.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.035)';
  const cardBg = theme.isDark ? 'rgba(255,255,255,0.035)' : theme.surface;
  const accentSoft = theme.isDark ? 'rgba(250, 132, 60, 0.16)' : 'rgba(234, 88, 12, 0.11)';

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
    const requestFilter = debouncedQuery ? 'all' : filter;
    api
      .aiListCharacters({
        bookId,
        currentChapter,
        filter: requestFilter,
        query: debouncedQuery || null,
        sortBy,
      })
      .then((res) => {
        if (seq !== seqRef.current) return;
        setItems(
          (Array.isArray(res.characters) ? res.characters : []).filter(
            (item) => item.profile.firstChapter <= currentChapter && item.lastAppearance <= currentChapter,
          ),
        );
        setLoadedContextKey(contextKey);
        setCounts(res.counts ?? EMPTY_COUNTS);
        setHasEverLoaded(true);
      })
      .catch((err) => {
        if (seq !== seqRef.current) return;
        setError(formatErrorMessage(err));
      })
      .finally(() => {
        if (seq === seqRef.current) setLoading(false);
      });
  }, [bookId, currentChapter, filter, debouncedQuery, sortBy, refreshToken, retryNonce]);

  const sortedItems = useMemo(
    () => {
      const source = isCurrentContext ? items : [];
      if (!debouncedQuery) return sortCharacterItems(source, sortBy);
      const active = sortCharacterItems(source.filter((item) => !item.profile.archived), sortBy);
      const archived = sortCharacterItems(source.filter((item) => item.profile.archived), sortBy);
      return [...active, ...archived];
    },
    [items, sortBy, isCurrentContext, debouncedQuery],
  );

  const handleRetry = useCallback(() => {
    setRetryNonce((n) => n + 1);
  }, []);

  const totalAll = isCurrentContext ? counts.active + counts.archived : 0;
  const countsView = isCurrentContext ? counts : EMPTY_COUNTS;
  const renderEmpty = () => {
    if (debouncedQuery) {
      return (
        <div className="py-14 px-6 text-center">
          <Search className="w-8 h-8 mx-auto mb-3 opacity-40" />
          <p className="text-sm font-semibold">没有找到匹配「{debouncedQuery}」的人物</p>
          <p className="text-xs mt-1.5" style={{ color: theme.secondary }}>
            试试姓名或别名，或切换到其他筛选范围
          </p>
          <button
            type="button"
            onClick={() => setQuery('')}
            className="mt-4 h-9 px-4 rounded-full text-xs font-semibold border"
            style={{ borderColor: theme.accent, color: theme.accent }}
          >
            清空搜索
          </button>
        </div>
      );
    }
    if (totalAll > 0) {
      return (
        <div className="py-14 px-6 text-center">
          {filter === 'archived' ? (
            <ArchiveRestore className="w-8 h-8 mx-auto mb-3 opacity-40" />
          ) : (
            <Sparkles className="w-8 h-8 mx-auto mb-3 opacity-40" />
          )}
          <p className="text-sm font-semibold">
            {filter === 'archived' ? '暂无已归档人物' : '当前筛选下暂无人物'}
          </p>
          <p className="text-xs mt-1.5" style={{ color: theme.secondary }}>
            {filter === 'archived'
              ? '不重要的群演或久未出场人物会自动归档到这里，归档不会删除角色详情与音色档案'
              : '换个等级或查看全部活跃人物'}
          </p>
          {filter !== 'active' && (
            <button
              type="button"
              onClick={() => setFilter('active')}
              className="mt-4 h-9 px-4 rounded-full text-xs font-semibold border"
              style={{ borderColor: theme.accent, color: theme.accent }}
            >
              查看全部活跃
            </button>
          )}
        </div>
      );
    }
    return (
      <div className="py-14 px-6 text-center">
        <Sparkles className="w-8 h-8 mx-auto mb-3 opacity-40" />
        <p className="text-sm font-semibold">还没有记住的人物</p>
        <p className="text-xs mt-1.5 leading-relaxed" style={{ color: theme.secondary }}>
          阅读并生成章节记忆后，人物档案会自动沉淀在这里
        </p>
      </div>
    );
  };

  return (
    <div className="h-full flex flex-col min-h-0" style={{ backgroundColor: theme.bg, color: theme.text }}>
      <div
        className="shrink-0 px-4 pt-3 pb-2.5 border-b"
        style={{ backgroundColor: theme.surface, borderColor: theme.border }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-[17px] font-bold leading-tight">人物志</h2>
            <p className="text-[11px] mt-1 truncate" style={{ color: theme.secondary }}>
              随阅读进度更新 · 默认最近出场优先
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onOpenEvents}
              className="h-8 px-2.5 rounded-full text-xs font-medium border inline-flex items-center gap-1 active:opacity-70"
              style={{ borderColor: theme.border, backgroundColor: subtleBg, color: theme.text }}
            >
              <GitFork className="w-3.5 h-3.5" style={{ color: theme.accent }} />
              <span>大事件</span>
            </button>
            <button
              type="button"
              onClick={onOpenGraph}
              className="h-8 px-2.5 rounded-full text-xs font-medium border inline-flex items-center gap-1 active:opacity-70"
              style={{ borderColor: theme.border, backgroundColor: subtleBg, color: theme.text }}
            >
              <Network className="w-3.5 h-3.5" style={{ color: theme.accent }} />
              <span>关系图</span>
            </button>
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
            placeholder="搜索姓名、别名、身份…"
            aria-label="搜索人物"
            className="flex-1 min-w-0 bg-transparent outline-none text-xs placeholder:opacity-60"
            style={{ color: theme.text }}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="清空搜索"
              className="p-0.5 rounded-full active:opacity-60"
              style={{ color: theme.secondary }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="mt-2.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {FILTERS.map((f) => {
            const active = filter === f.key;
            return (
              <button
                key={f.key}
                type="button"
                onClick={() => setFilter(f.key)}
                className="shrink-0 h-7 px-2.5 rounded-full text-[11px] font-medium border whitespace-nowrap active:opacity-75"
                style={{
                  backgroundColor: active ? theme.accent : subtleBg,
                  borderColor: active ? theme.accent : theme.border,
                  color: active ? '#FFFFFF' : theme.text,
                }}
              >
                {f.label} {countsView[f.countKey]}
              </button>
            );
          })}
        </div>

        <div className="mt-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            {SORT_OPTIONS.map((opt) => {
              const active = sortBy === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setSortBy(opt.key)}
                  className="h-6 px-2 rounded-md text-[11px] font-medium"
                  style={{
                    backgroundColor: active ? accentSoft : 'transparent',
                    color: active ? theme.accent : theme.secondary,
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          {loading && hasEverLoaded && (
            <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: theme.secondary }} />
          )}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3">
        {isCurrentContext && !debouncedQuery && filter !== 'archived' && countsView.archived > 0 && (
          <button
            type="button"
            onClick={() => setFilter('archived')}
            className="mb-2.5 w-full px-3 py-2 rounded-xl border flex items-center justify-between gap-2 text-left text-xs active:opacity-80"
            style={{
              backgroundColor: subtleBg,
              borderColor: theme.border,
              color: theme.secondary,
            }}
          >
            <span className="flex items-center gap-1.5 min-w-0">
              <Archive className="w-3.5 h-3.5 shrink-0" style={{ color: theme.accent }} />
              <span className="truncate">
                已归档 {countsView.archived} 位角色（含群演与久未出场人物），点这里查看
              </span>
            </span>
            <span className="font-semibold shrink-0" style={{ color: theme.accent }}>
              查看 ›
            </span>
          </button>
        )}
        {!isCurrentContext && (!loading || !error) ? (
          <div className="py-20 flex flex-col items-center justify-center gap-2 text-xs" style={{ color: theme.secondary }}>
            <Loader2 className="w-5 h-5 animate-spin" style={{ color: theme.accent }} />
            <span>正在整理人物档案…</span>
          </div>
        ) : loading && !hasEverLoaded ? (
          <div className="py-20 flex flex-col items-center justify-center gap-2 text-xs" style={{ color: theme.secondary }}>
            <Loader2 className="w-5 h-5 animate-spin" style={{ color: theme.accent }} />
            <span>正在整理人物档案…</span>
          </div>
        ) : error && (!isCurrentContext || sortedItems.length === 0) ? (
          <div className="py-16 px-6 text-center">
            <p className="text-sm font-semibold" style={{ color: theme.text }}>
              人物列表加载失败
            </p>
            <p className="text-xs mt-2 break-words" style={{ color: theme.secondary }}>
              {error}
            </p>
            <button
              type="button"
              onClick={handleRetry}
              className="mt-4 h-9 px-4 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 border"
              style={{ borderColor: theme.accent, color: theme.accent, backgroundColor: accentSoft }}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>重试</span>
            </button>
          </div>
        ) : sortedItems.length === 0 ? (
          renderEmpty()
        ) : (
          <div className="space-y-2">
            {error && hasEverLoaded && (
              <div
                className="mb-2 px-3 py-2 rounded-xl text-xs flex items-center justify-between gap-2 border"
                style={{ borderColor: theme.border, color: theme.secondary }}
              >
                <span className="truncate">刷新失败：{error}</span>
                <button type="button" onClick={handleRetry} className="font-semibold shrink-0" style={{ color: theme.accent }}>
                  重试
                </button>
              </div>
            )}
            {sortedItems.map((item) => {
              const { profile } = item;
              const badge = tierBadgeColors(profile.tier, theme.isDark);
              const roleRealm = [profile.role, profile.realm].map((s) => (s ?? '').trim()).filter(Boolean).join(' · ');
              const aliases = (profile.aliases ?? []).filter(Boolean).slice(0, 2);
              const voiceText = item.voiceSummary?.trim() || '已配置音色';
              return (
                <button
                  key={profile.id}
                  type="button"
                  onClick={() => onOpenCharacter(profile.id)}
                  className="w-full text-left p-3 rounded-2xl border flex items-start gap-3 active:scale-[0.995] transition-transform"
                  style={{
                    backgroundColor: cardBg,
                    borderColor: item.mentionedInCurrent ? theme.accent : theme.border,
                    opacity: profile.archived ? 0.72 : 1,
                  }}
                >
                  <div
                    className="w-11 h-11 rounded-full shrink-0 flex items-center justify-center text-[17px] font-bold border"
                    style={{
                      backgroundColor: badge.bg,
                      color: badge.fg,
                      borderColor: 'transparent',
                    }}
                  >
                    {(profile.name || '?').trim().slice(0, 1)}
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[14px] font-bold truncate">{profile.name}</span>
                      <span
                        className="px-1.5 py-0.5 rounded text-[10px] font-semibold leading-none"
                        style={{ backgroundColor: badge.bg, color: badge.fg }}
                      >
                        {profile.tier}·{TIER_LABELS[profile.tier] ?? profile.tier}
                      </span>
                      {profile.tierLocked && (
                        <span title="等级已手动锁定" aria-label="等级已锁定" style={{ color: theme.secondary }}>
                          <Lock className="w-3 h-3" />
                        </span>
                      )}
                      {item.mentionedInCurrent && (
                        <span
                          className="px-1.5 py-0.5 rounded text-[10px] font-semibold leading-none"
                          style={{ backgroundColor: accentSoft, color: theme.accent }}
                        >
                          本章出场
                        </span>
                      )}
                      {profile.archived && (
                        <span
                          className="px-1.5 py-0.5 rounded text-[10px] font-semibold leading-none"
                          style={{
                            backgroundColor: theme.isDark
                              ? 'rgba(250, 132, 60, 0.22)'
                              : 'rgba(234, 88, 12, 0.14)',
                            color: theme.accent,
                          }}
                        >
                          已归档
                        </span>
                      )}
                    </div>

                    {(roleRealm || aliases.length > 0) && (
                      <div className="mt-1 text-xs truncate" style={{ color: theme.secondary }}>
                        {roleRealm}
                        {roleRealm && aliases.length > 0 ? ' · ' : ''}
                        {aliases.length > 0 ? `别名：${aliases.join('、')}` : ''}
                      </div>
                    )}

                    <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px]" style={{ color: theme.secondary }}>
                      <span>{appearanceDistanceLabel(item.lastAppearance, currentChapter)}</span>
                      {(item.hasVoice || Boolean(item.voiceSummary?.trim())) && (
                        <span className="inline-flex items-center gap-1 min-w-0 max-w-[62%]" style={{ color: theme.text }}>
                          <Volume2 className="w-3.5 h-3.5 shrink-0" style={{ color: theme.accent }} />
                          <span className="truncate">{voiceText}</span>
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
