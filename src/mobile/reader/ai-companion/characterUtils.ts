import type { CharacterListItem, StoryEvent } from '../../../types/reader';

export const TIER_LABELS: Record<string, string> = { S: '核心', A: '重要', B: '阶段', C: '群演' };

const TIER_RANK: Record<string, number> = { S: 0, A: 1, B: 2, C: 3 };

function tierRank(tier: string): number {
  return TIER_RANK[tier] ?? 4;
}

function appearanceCount(item: CharacterListItem): number {
  return Array.isArray(item.profile.appearanceChapters) ? item.profile.appearanceChapters.length : 0;
}

export function sortCharacterItems(items: CharacterListItem[], sortBy: string): CharacterListItem[] {
  const recentCompare = (a: CharacterListItem, b: CharacterListItem): number => {
    const aCurrent = Boolean(a.mentionedInCurrent) ? 1 : 0;
    const bCurrent = Boolean(b.mentionedInCurrent) ? 1 : 0;
    if (aCurrent !== bCurrent) return bCurrent - aCurrent;
    if (a.lastAppearance !== b.lastAppearance) return b.lastAppearance - a.lastAppearance;
    if (tierRank(a.profile.tier) !== tierRank(b.profile.tier)) {
      return tierRank(a.profile.tier) - tierRank(b.profile.tier);
    }
    if (appearanceCount(a) !== appearanceCount(b)) return appearanceCount(b) - appearanceCount(a);
    return a.profile.name.localeCompare(b.profile.name, 'zh-CN');
  };

  return [...items].sort((a, b) => {
    if (sortBy === 'name') {
      const byName = a.profile.name.localeCompare(b.profile.name, 'zh-CN');
      return byName !== 0 ? byName : recentCompare(a, b);
    }
    if (sortBy === 'tier') {
      if (tierRank(a.profile.tier) !== tierRank(b.profile.tier)) {
        return tierRank(a.profile.tier) - tierRank(b.profile.tier);
      }
      if (a.lastAppearance !== b.lastAppearance) return b.lastAppearance - a.lastAppearance;
      if (appearanceCount(a) !== appearanceCount(b)) return appearanceCount(b) - appearanceCount(a);
      return a.profile.name.localeCompare(b.profile.name, 'zh-CN');
    }
    return recentCompare(a, b);
  });
}

export function formatChapterLabel(index: number): string {
  return `第 ${index + 1} 章`;
}

export function formatChapterRange(firstChapter: number, lastChapter: number): string {
  return `第 ${firstChapter + 1} ~ ${lastChapter + 1} 章`;
}

export function appearanceDistanceLabel(lastAppearance: number, currentChapter: number): string {
  if (lastAppearance >= currentChapter) return '本章出场';
  return `${currentChapter - lastAppearance} 章前出场`;
}

export function tierBadgeColors(tier: string, isDark: boolean): { bg: string; fg: string } {
  switch (tier) {
    case 'S':
      return isDark
        ? { bg: 'rgba(250, 132, 60, 0.2)', fg: '#FFB27A' }
        : { bg: 'rgba(234, 88, 12, 0.12)', fg: '#C2410C' };
    case 'A':
      return isDark
        ? { bg: 'rgba(129, 140, 248, 0.2)', fg: '#C7D2FE' }
        : { bg: 'rgba(79, 70, 229, 0.11)', fg: '#4338CA' };
    case 'B':
      return isDark
        ? { bg: 'rgba(52, 211, 153, 0.16)', fg: '#6EE7B7' }
        : { bg: 'rgba(5, 150, 105, 0.11)', fg: '#047857' };
    default:
      return isDark
        ? { bg: 'rgba(156, 163, 175, 0.18)', fg: '#D1D5DB' }
        : { bg: 'rgba(107, 114, 128, 0.12)', fg: '#4B5563' };
  }
}

export function tierSolidFill(tier: string, isDark: boolean): string {
  switch (tier) {
    case 'S':
      return isDark ? '#4A2A1A' : '#FFEDD5';
    case 'A':
      return isDark ? '#29294F' : '#EEF2FF';
    case 'B':
      return isDark ? '#173A30' : '#D1FAE5';
    default:
      return isDark ? '#2C3038' : '#F3F4F6';
  }
}

export function polarityKind(polarity: string): 'positive' | 'negative' | 'neutral' {
  const p = (polarity ?? '').trim().toLowerCase();
  if (p === 'positive' || p === 'friendly' || p === 'ally' || p === '正面' || p === '正向' || p === '友善') {
    return 'positive';
  }
  if (p === 'negative' || p === 'hostile' || p === 'enemy' || p === '负面' || p === '负向' || p === '敌对' || p === '冲突') {
    return 'negative';
  }
  return 'neutral';
}

export function polarityColor(polarity: string, isDark: boolean): string {
  const kind = polarityKind(polarity);
  if (kind === 'positive') return isDark ? '#34D399' : '#16A34A';
  if (kind === 'negative') return isDark ? '#F87171' : '#DC2626';
  return isDark ? '#94A3B8' : '#64748B';
}

export function polarityLabel(polarity: string): string {
  const kind = polarityKind(polarity);
  if (kind === 'positive') return '友善/正向';
  if (kind === 'negative') return '敌对/冲突';
  return '中立/复杂';
}

export function genderLabel(g: string): string {
  const raw = (g ?? '').trim();
  const key = raw.toLowerCase();
  if (key === 'male' || raw === '男' || raw === '男性') return '男';
  if (key === 'female' || raw === '女' || raw === '女性') return '女';
  if (!raw || key === 'unknown' || raw === '未知') return '未知';
  return raw;
}

export function ageGroupLabel(a: string): string {
  const raw = (a ?? '').trim();
  const map: Record<string, string> = {
    child: '孩童',
    youth: '少年',
    teen: '少年',
    teenager: '少年',
    young_adult: '青年',
    adult: '成年',
    middle_aged: '中年',
    elder: '年长',
    elderly: '年长',
    old: '年长',
    unknown: '未知',
  };
  return map[raw.toLowerCase()] ?? (raw || '未知');
}

export function relationshipDirectionArrow(direction: string): string {
  if (direction === 'out') return '→';
  if (direction === 'in') return '←';
  return '↔';
}

export function eventImportanceLabel(importance: string): string {
  const raw = (importance ?? '').trim();
  const key = raw.toLowerCase();
  const map: Record<string, string> = {
    critical: '核心',
    major: '重大',
    high: '重大',
    s: '重大',
    important: '重要',
    medium: '重要',
    normal: '重要',
    a: '重要',
    minor: '一般',
    low: '一般',
    b: '一般',
    c: '一般',
  };
  return map[key] ?? (raw || '重要');
}

export function eventImportanceRank(importance: string): number {
  const key = (importance ?? '').trim().toLowerCase();
  if (key === 'critical' || key === 'major' || key === 'high' || key === 's') return 0;
  if (key === 'important' || key === 'medium' || key === 'normal' || key === 'a') return 1;
  if (key === 'minor' || key === 'low' || key === 'b' || key === 'c') return 2;
  return 3;
}

export function isEventVisibleAtChapter(
  ev: Pick<StoryEvent, 'firstChapter' | 'evidence'>,
  currentChapter: number,
): boolean {
  if (ev.firstChapter > currentChapter) return false;
  const evidence = ev.evidence ?? [];
  return evidence.length === 0 || evidence.some((item) => item.chapterIndex <= currentChapter);
}

export function sortEventsForDisplay(events: StoryEvent[], currentChapter: number): StoryEvent[] {
  return (Array.isArray(events) ? events : [])
    .filter((ev) => isEventVisibleAtChapter(ev, currentChapter))
    .slice()
    .sort((a, b) => {
      const lastA = Math.min(a.lastChapter, currentChapter);
      const lastB = Math.min(b.lastChapter, currentChapter);
      return (
        lastB - lastA ||
        eventImportanceRank(a.importance) - eventImportanceRank(b.importance) ||
        b.firstChapter - a.firstChapter
      );
    });
}

export function eventImportanceColors(importance: string, isDark: boolean): { bg: string; fg: string } {
  const label = eventImportanceLabel(importance);
  if (label === '重大' || label === '核心' || label === '高') {
    return isDark
      ? { bg: 'rgba(248, 113, 113, 0.18)', fg: '#FCA5A5' }
      : { bg: 'rgba(220, 38, 38, 0.11)', fg: '#B91C1C' };
  }
  if (label === '一般' || label === '低') {
    return isDark
      ? { bg: 'rgba(156, 163, 175, 0.18)', fg: '#D1D5DB' }
      : { bg: 'rgba(107, 114, 128, 0.12)', fg: '#4B5563' };
  }
  return tierBadgeColors('A', isDark);
}

export function eventStatusLabel(status: string): string {
  const raw = (status ?? '').trim();
  const map: Record<string, string> = {
    ongoing: '进行中',
    active: '进行中',
    in_progress: '进行中',
    brewing: '酝酿中',
    pending: '酝酿中',
    completed: '已落幕',
    finished: '已落幕',
    resolved: '已落幕',
    closed: '已落幕',
  };
  return map[raw.toLowerCase()] ?? (raw || '进行中');
}

export function timelineKindLabel(kind: string): string {
  const map: Record<string, string> = {
    appearance: '出场',
    first_appearance: '首次出场',
    action: '行动',
    event: '事件',
    identity: '身份',
    role: '身份',
    status: '状态',
    realm: '境界',
    relationship: '关系',
    faction: '势力',
    personality: '性格',
  };
  return map[(kind ?? '').toLowerCase()] ?? ((kind ?? '').trim() || '经历');
}

export function formatErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  const text = String(err ?? '').trim();
  return text || '加载失败，请稍后重试';
}

