import { describe, expect, test } from 'bun:test';
import React from 'react';
import { renderToString } from 'react-dom/server';
import type {
  CharacterListItem,
  CharacterProfile,
  GraphEdge,
  GraphNode,
} from '../src/types/reader';
import { MOBILE_READING_THEMES } from '../src/mobile/mobileThemes';
import {
  TIER_LABELS,
  ageGroupLabel,
  appearanceDistanceLabel,
  formatChapterLabel,
  genderLabel,
  polarityColor,
  polarityLabel,
  sortCharacterItems,
  tierBadgeColors,
} from '../src/mobile/reader/ai-companion/characterUtils';
import { computeForceLayout } from '../src/mobile/reader/ai-companion/graphLayout';
import { CharacterBookView } from '../src/mobile/reader/ai-companion/CharacterBookView';
import { CharacterDetailView } from '../src/mobile/reader/ai-companion/CharacterDetailView';
import { EventListView } from '../src/mobile/reader/ai-companion/EventListView';
import { EventDetailView } from '../src/mobile/reader/ai-companion/EventDetailView';
import { RelationshipGraphView } from '../src/mobile/reader/ai-companion/RelationshipGraphView';

function makeProfile(overrides: Partial<CharacterProfile> = {}): CharacterProfile {
  return {
    id: overrides.id ?? 'char-1',
    name: overrides.name ?? '林动',
    aliases: [],
    tier: 'B',
    tierLocked: false,
    gender: 'male',
    ageGroup: 'youth',
    personality: [],
    role: '主角',
    status: '',
    affiliation: '',
    realm: '',
    attributes: {},
    firstChapter: 0,
    lastChapter: 0,
    lastSeenChapter: 0,
    appearanceChapters: [],
    dialogueChapters: [],
    totalLines: 0,
    archived: false,
    archivedReason: '',
    manualOverride: false,
    voiceId: null,
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeItem(
  id: string,
  name: string,
  lastAppearance: number,
  tier: string,
  options: { mentionedInCurrent?: boolean; appearanceCount?: number; aliases?: string[] } = {},
): CharacterListItem {
  const count = options.appearanceCount ?? 3;
  return {
    profile: makeProfile({
      id,
      name,
      tier,
      lastChapter: lastAppearance,
      lastSeenChapter: lastAppearance,
      appearanceChapters: Array.from({ length: count }, (_, i) => Math.max(0, lastAppearance - count + i + 1)),
      aliases: options.aliases ?? [],
    }),
    lastAppearance,
    appearanceDistance: 30 - lastAppearance,
    recentText: `第 ${lastAppearance + 1} 章`,
    hasVoice: false,
    voiceSummary: '',
    mentionedInCurrent: options.mentionedInCurrent ?? lastAppearance === 30,
  };
}

function makeNode(id: string, tier: string, isFocus = false): GraphNode {
  return {
    id,
    label: `人物${id}`,
    tier,
    role: '修士',
    archived: false,
    chapterCount: 10,
    isFocus,
  };
}

describe('characterUtils', () => {
  test('TIER_LABELS keeps S/A/B/C labels', () => {
    expect(TIER_LABELS).toEqual({ S: '核心', A: '重要', B: '阶段', C: '群演' });
  });

  test('sortCharacterItems recent puts current chapter > 1 chapter ago > S tier absent for 20 chapters', () => {
    const sAbsent20 = makeItem('s_old', '老祖', 10, 'S', { mentionedInCurrent: false, appearanceCount: 80 });
    const oneAgo = makeItem('b_recent', '林炎', 29, 'B', { mentionedInCurrent: false, appearanceCount: 2 });
    const inCurrent = makeItem('c_now', '小貂', 30, 'C', { mentionedInCurrent: true, appearanceCount: 1 });
    const input = [sAbsent20, oneAgo, inCurrent];
    const snapshot = input.map((i) => i.profile.id);

    const sorted = sortCharacterItems(input, 'recent');

    expect(sorted.map((i) => i.profile.id)).toEqual(['c_now', 'b_recent', 's_old']);
    expect(input.map((i) => i.profile.id)).toEqual(snapshot);
  });

  test('sortCharacterItems recent tie-breaks by tier then appearance chapter count', () => {
    const cItem = makeItem('c', '丙', 30, 'C', { mentionedInCurrent: true, appearanceCount: 40 });
    const aItem = makeItem('a', '甲', 30, 'A', { mentionedInCurrent: true, appearanceCount: 2 });
    const bFew = makeItem('b1', '乙一', 30, 'B', { mentionedInCurrent: true, appearanceCount: 3 });
    const bMany = makeItem('b2', '乙二', 30, 'B', { mentionedInCurrent: true, appearanceCount: 9 });

    expect(sortCharacterItems([cItem, bFew, aItem, bMany], 'recent').map((i) => i.profile.id)).toEqual([
      'a',
      'b2',
      'b1',
      'c',
    ]);
  });

  test('sortCharacterItems tier and name modes work', () => {
    const bLate = makeItem('b_late', '张三', 28, 'B');
    const aOld = makeItem('a_old', '李四', 12, 'A');
    const sRecent = makeItem('s_new', '王五', 29, 'S');
    const aNew = makeItem('a_new', '赵六', 25, 'A');
    const all = [bLate, aOld, sRecent, aNew];

    expect(sortCharacterItems(all, 'tier').map((i) => i.profile.id)).toEqual([
      's_new',
      'a_new',
      'a_old',
      'b_late',
    ]);

    const nameSorted = sortCharacterItems(all, 'name').map((i) => i.profile.name);
    const expectedNames = [...all.map((i) => i.profile.name)].sort((x, y) => x.localeCompare(y, 'zh-CN'));
    expect(nameSorted).toEqual(expectedNames);
  });

  test('formatChapterLabel and appearanceDistanceLabel follow chapter conventions', () => {
    expect(formatChapterLabel(0)).toBe('第 1 章');
    expect(formatChapterLabel(29)).toBe('第 30 章');
    expect(appearanceDistanceLabel(30, 30)).toBe('本章出场');
    expect(appearanceDistanceLabel(35, 30)).toBe('本章出场');
    expect(appearanceDistanceLabel(29, 30)).toBe('1 章前出场');
    expect(appearanceDistanceLabel(10, 30)).toBe('20 章前出场');
  });

  test('polarityColor, polarityLabel, tierBadgeColors and gender/age labels work in both themes', () => {
    expect(polarityColor('positive', false)).toBe('#16A34A');
    expect(polarityColor('negative', false)).toBe('#DC2626');
    expect(polarityColor('neutral', false)).toBe('#64748B');
    expect(polarityColor('neutral', true)).toBe('#94A3B8');
    expect(polarityColor('positive', true)).not.toBe(polarityColor('negative', true));

    expect(polarityLabel('positive')).toBe('友善/正向');
    expect(polarityLabel('negative')).toBe('敌对/冲突');
    expect(polarityLabel('neutral')).toBe('中立/复杂');

    expect(tierBadgeColors('S', false)).not.toEqual(tierBadgeColors('C', false));
    expect(genderLabel('male')).toBe('男');
    expect(genderLabel('female')).toBe('女');
    expect(genderLabel('unknown')).toBe('未知');
    expect(ageGroupLabel('child')).toBe('孩童');
    expect(ageGroupLabel('youth')).toBe('少年');
    expect(ageGroupLabel('young_adult')).toBe('青年');
    expect(ageGroupLabel('middle_aged')).toBe('中年');
    expect(ageGroupLabel('elder')).toBe('年长');
  });
});

describe('computeForceLayout', () => {
  test('returns empty object for no nodes and center for a single node', () => {
    expect(computeForceLayout([], [], 800, 520)).toEqual({});
    const single = computeForceLayout([makeNode('solo', 'S', true)], [], 800, 520);
    expect(single.solo).toEqual({ x: 400, y: 260 });
  });

  test('is deterministic, stays inside margins and avoids node overlap', () => {
    const nodes = [
      makeNode('n0', 'S', true),
      makeNode('n1', 'A'),
      makeNode('n2', 'A'),
      makeNode('n3', 'B'),
      makeNode('n4', 'B'),
      makeNode('n5', 'C'),
      makeNode('n6', 'C'),
      makeNode('n7', 'C'),
      makeNode('n8', 'B'),
      makeNode('n9', 'A'),
      makeNode('n10', 'C'),
      makeNode('n11', 'C'),
    ];
    const edges: GraphEdge[] = [
      { id: 'e1', source: 'n0', target: 'n1', label: '师兄弟', polarity: 'positive', directed: false, strength: 3, firstChapter: 0, lastChapter: 20 },
      { id: 'e2', source: 'n0', target: 'n2', label: '宿敌', polarity: 'negative', directed: true, strength: 3, firstChapter: 0, lastChapter: 20 },
      { id: 'e3', source: 'n1', target: 'n3', label: '好友', polarity: 'positive', directed: false, strength: 2, firstChapter: 0, lastChapter: 20 },
      { id: 'e4', source: 'n2', target: 'n4', label: '同盟', polarity: 'positive', directed: false, strength: 2, firstChapter: 0, lastChapter: 20 },
      { id: 'e5', source: 'n5', target: 'n6', label: '同门', polarity: 'neutral', directed: false, strength: 1, firstChapter: 0, lastChapter: 20 },
      { id: 'e6', source: 'n7', target: 'n8', label: '仇敌', polarity: 'negative', directed: true, strength: 1, firstChapter: 0, lastChapter: 20 },
    ];

    const first = computeForceLayout(nodes, edges, 800, 520, 120);
    const second = computeForceLayout(nodes, edges, 800, 520, 120);

    expect(first).toEqual(second);
    expect(Object.keys(first)).toHaveLength(nodes.length);
    expect(first.n0).toEqual({ x: 400, y: 260 });

    const ids = Object.keys(first);
    for (const id of ids) {
      const p = first[id];
      expect(p.x).toBeGreaterThanOrEqual(48);
      expect(p.x).toBeLessThanOrEqual(800 - 48);
      expect(p.y).toBeGreaterThanOrEqual(48);
      expect(p.y).toBeLessThanOrEqual(520 - 48);
    }

    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = first[ids[i]];
        const b = first[ids[j]];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        expect(dist).toBeGreaterThanOrEqual(40);
      }
    }
  });

  test('clamps points to bounds for small canvases and many nodes without throwing', () => {
    const nodes = Array.from({ length: 15 }, (_, i) => makeNode(`k${i}`, i % 4 === 0 ? 'S' : 'B', i === 0));
    const pos = computeForceLayout(nodes, [], 600, 360, 60);
    for (const p of Object.values(pos)) {
      expect(p.x).toBeGreaterThanOrEqual(48);
      expect(p.x).toBeLessThanOrEqual(600 - 48);
      expect(p.y).toBeGreaterThanOrEqual(48);
      expect(p.y).toBeLessThanOrEqual(360 - 48);
    }
  });
});

describe('Task 5 components safety & smoke', () => {
  const componentFiles = [
    '../src/mobile/reader/ai-companion/CharacterBookView.tsx',
    '../src/mobile/reader/ai-companion/CharacterDetailView.tsx',
    '../src/mobile/reader/ai-companion/EventListView.tsx',
    '../src/mobile/reader/ai-companion/EventDetailView.tsx',
    '../src/mobile/reader/ai-companion/RelationshipGraphView.tsx',
  ];

  test('5 component sources do not call confirm/alert/prompt', async () => {
    for (const rel of componentFiles) {
      const url = new URL(rel, import.meta.url);
      const source = await Bun.file(url).text();
      expect(source).not.toMatch(/\b(confirm|alert|prompt)\s*\(/);
    }
  });

  test('5 components render initial loading state without throwing across themes', () => {
    const noop = () => undefined;
    for (const theme of [MOBILE_READING_THEMES[0], MOBILE_READING_THEMES[4]]) {
      expect(
        renderToString(
          React.createElement(CharacterBookView, {
            bookId: 'book-1',
            currentChapter: 10,
            theme,
            onOpenCharacter: noop,
            onOpenGraph: noop,
            onOpenEvents: noop,
          }),
        ),
      ).toContain('人物志');

      expect(
        renderToString(
          React.createElement(CharacterDetailView, {
            bookId: 'book-1',
            characterId: 'char-1',
            currentChapter: 10,
            theme,
            onBack: noop,
            onOpenCharacter: noop,
            onOpenEvent: noop,
            onOpenGraph: noop,
            onDeepAnalyze: noop,
            onJumpToChapter: noop,
          }),
        ),
      ).toContain('人物详情');

      expect(
        renderToString(
          React.createElement(EventListView, {
            bookId: 'book-1',
            currentChapter: 10,
            theme,
            onOpenEvent: noop,
            onOpenCharacter: noop,
          }),
        ),
      ).toContain('大事件');

      expect(
        renderToString(
          React.createElement(EventDetailView, {
            bookId: 'book-1',
            eventId: 'ev-1',
            currentChapter: 10,
            theme,
            onBack: noop,
            onOpenCharacter: noop,
            onDeepAnalyze: noop,
            onJumpToChapter: noop,
          }),
        ),
      ).toContain('事件详情');

      expect(
        renderToString(
          React.createElement(RelationshipGraphView, {
            bookId: 'book-1',
            currentChapter: 10,
            theme,
            centerCharacterId: 'char-1',
            onBack: noop,
            onOpenCharacter: noop,
          }),
        ),
      ).toContain('人物关系图');
    }
  });
});
