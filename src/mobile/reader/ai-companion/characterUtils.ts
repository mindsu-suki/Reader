import type { CharacterListItem } from '../../../types/reader';

export const TIER_LABELS: Record<string, string> = { S: '核心', A: '重要', B: '阶段', C: '群演' };

export function sortCharacterItems(items: CharacterListItem[], sortBy: string): CharacterListItem[] {
  const rank = (t: string) => ({ S: 0, A: 1, B: 2, C: 3 } as Record<string, number>)[t] ?? 4;
  return [...items].sort((a, b) => {
    if (sortBy === 'name') return a.profile.name.localeCompare(b.profile.name, 'zh-CN');
    if (sortBy === 'tier' && rank(a.profile.tier) !== rank(b.profile.tier)) return rank(a.profile.tier) - rank(b.profile.tier);
    if (b.mentionedInCurrent !== a.mentionedInCurrent) return b.mentionedInCurrent ? 1 : -1;
    if (b.lastAppearance !== a.lastAppearance) return b.lastAppearance - a.lastAppearance;
    if (rank(a.profile.tier) !== rank(b.profile.tier)) return rank(a.profile.tier) - rank(b.profile.tier);
    return b.profile.appearanceChapters.length - a.profile.appearanceChapters.length;
  });
}

