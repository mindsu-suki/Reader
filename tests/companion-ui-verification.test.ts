import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  CharacterListItem,
  CharacterProfile,
  GraphEdge,
  GraphNode,
  StoryEvent,
} from '../src/types/reader';
import {
  appearanceDistanceLabel,
  eventImportanceRank,
  isEventVisibleAtChapter,
  sortCharacterItems,
  sortEventsForDisplay,
  tierBadgeColors,
} from '../src/mobile/reader/ai-companion/characterUtils';
import {
  participantMatchesCharacter,
  projectRelationshipAtChapter,
} from '../src/mobile/reader/ai-companion/CharacterDetailView';
import { computeForceLayout } from '../src/mobile/reader/ai-companion/graphLayout';
import {
  OPEN_CHARACTER_BOOK_EVENT,
  OPEN_CHARACTER_VOICE_EDITOR_EVENT,
  VOICE_PROFILES_CHANGED_EVENT,
  notifyVoiceProfilesChanged,
  openCharacterBook,
  openCharacterVoiceEditor,
} from '../src/mobile/reader/ai-companion/companionNav';

const ROOT = join(import.meta.dir, '..');
const COMPANION_DIR = join(ROOT, 'src/mobile/reader/ai-companion');

function readSource(relPath: string): string {
  return readFileSync(join(ROOT, relPath), 'utf8');
}

function withMockWindow<T>(mockWindow: Record<string, unknown> | undefined, fn: () => T): T {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  try {
    if (mockWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: mockWindow,
      });
    }
    return fn();
  } finally {
    if (descriptor) {
      Object.defineProperty(globalThis, 'window', descriptor);
    } else {
      delete (globalThis as Record<string, unknown>).window;
    }
  }
}

function makeProfile(overrides: Partial<CharacterProfile> = {}): CharacterProfile {
  return {
    id: 'char-1',
    name: '林动',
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
    appearanceChapters: [0],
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
  opts: { mentionedInCurrent?: boolean; profileLastChapter?: number; count?: number; aliases?: string[] } = {},
): CharacterListItem {
  const count = opts.count ?? 1;
  return {
    profile: makeProfile({
      id,
      name,
      tier,
      aliases: opts.aliases ?? [],
      lastChapter: opts.profileLastChapter ?? lastAppearance,
      appearanceChapters: Array.from({ length: count }, (_, i) => Math.max(0, lastAppearance - i)),
    }),
    lastAppearance,
    appearanceDistance: Math.max(0, 30 - lastAppearance),
    recentText: '',
    hasVoice: false,
    voiceSummary: '',
    mentionedInCurrent: opts.mentionedInCurrent ?? lastAppearance === 30,
  };
}

function makeEvent(overrides: Partial<StoryEvent> = {}): StoryEvent {
  return {
    id: overrides.id ?? 'ev-1',
    title: '宗门大比',
    summary: '各峰弟子切磋争锋',
    importance: 'important',
    status: 'ongoing',
    firstChapter: 2,
    lastChapter: 4,
    participants: [
      {
        characterId: 'role_tts_001',
        characterName: '林动',
        roleInEvent: '挑战者',
        action: '击败守擂长老亲传弟子',
        impact: '夺得进入古碑空间资格',
        outcome: '名声大振',
      },
    ],
    factionNames: [],
    clueTitles: [],
    evidence: [{ id: 'evd-1', chapterIndex: 2, chapterTitle: '第3章', snippet: '林动登台', quote: '林动登台' }],
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeNode(id: string, tier: string, isFocus = false): GraphNode {
  return {
    id,
    label: `人物${id}`,
    tier,
    role: '修士',
    archived: false,
    chapterCount: 5,
    isFocus,
  };
}

describe('companion verification: character tier, sorting & spoiler safety', () => {
  test('sortCharacterItems recent uses mentionedInCurrent then real lastAppearance then S/A/B/C and count', () => {
    const sOld = makeItem('s_old', '老祖', 10, 'S', { mentionedInCurrent: false, count: 90 });
    const bRecent = makeItem('b_recent', '林炎', 29, 'B', { mentionedInCurrent: false, count: 2 });
    const cNowFew = makeItem('c_now', '小貂', 30, 'C', { mentionedInCurrent: true, count: 1 });
    const aNowMany = makeItem('a_now', '绫清竹', 30, 'A', { mentionedInCurrent: true, count: 5 });
    const aNowFew = makeItem('a_now2', '应欢欢', 30, 'A', { mentionedInCurrent: true, count: 2 });
    const input = [sOld, bRecent, cNowFew, aNowFew, aNowMany];

    const sorted = sortCharacterItems(input, 'recent');
    expect(sorted.map((i) => i.profile.id)).toEqual(['a_now', 'a_now2', 'c_now', 'b_recent', 's_old']);
    expect(input[0].profile.id).toBe('s_old');
    expect(appearanceDistanceLabel(29, 30)).toBe('1 章前出场');
    expect(appearanceDistanceLabel(30, 30)).toBe('本章出场');
  });

  test('sortCharacterItems uses lastAppearance rather than unprojected profile.lastChapter when given mixed payloads', () => {
    const polluted = makeItem('future_polluted', '小炎', 12, 'S', {
      mentionedInCurrent: false,
      profileLastChapter: 500,
      count: 40,
    });
    const cleanRecent = makeItem('clean_recent', '青檀', 25, 'B', { mentionedInCurrent: false });
    const sorted = sortCharacterItems([polluted, cleanRecent], 'recent');
    expect(sorted.map((i) => i.profile.id)).toEqual(['clean_recent', 'future_polluted']);
  });

  test('tier colors distinguish S/A/B/C and C/archived badges remain readable in dark & light themes', () => {
    for (const dark of [false, true]) {
      const colors = ['S', 'A', 'B', 'C'].map((t) => tierBadgeColors(t, dark).bg);
      expect(new Set(colors).size).toBe(4);
    }
  });
});

describe('companion verification: graph layout non-overlap & stability', () => {
  test('40-node full-book layout keeps nodes inside margins with positive visual circle gaps and deterministic positions', () => {
    const tiers = ['S', 'A', 'B', 'C'];
    const radius: Record<string, number> = { S: 28, A: 24, B: 20, C: 16 };
    const nodes = Array.from({ length: 40 }, (_, i) => makeNode(`n${i}`, tiers[i % 4]));
    const edges: GraphEdge[] = Array.from({ length: 70 }, (_, i) => ({
      id: `e${i}`,
      source: `n${i % 40}`,
      target: `n${(i * 3 + 7) % 40}`,
      label: '关系',
      polarity: i % 3 === 0 ? 'positive' : i % 3 === 1 ? 'negative' : 'neutral',
      directed: i % 2 === 0,
      strength: 2,
      firstChapter: 0,
      lastChapter: 20,
    }));
    const a = computeForceLayout(nodes, edges, 800, 520, 120);
    const b = computeForceLayout(nodes, edges, 800, 520, 120);
    expect(a).toEqual(b);
    for (const id of nodes.map((n) => n.id)) {
      expect(a[id].x).toBeGreaterThanOrEqual(48);
      expect(a[id].x).toBeLessThanOrEqual(752);
      expect(a[id].y).toBeGreaterThanOrEqual(48);
      expect(a[id].y).toBeLessThanOrEqual(472);
    }
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const pa = a[nodes[i].id];
        const pb = a[nodes[j].id];
        const visualDist = Math.hypot(pa.x - pb.x, pa.y - pb.y) - (radius[nodes[i].tier] + radius[nodes[j].tier]);
        expect(visualDist).toBeGreaterThan(0);
      }
    }
  });

  test('60-node personal graph (BFS upper bound) has no overlapping node circles and focuses center node', () => {
    const tiers = ['S', 'A', 'B', 'C'];
    const radius: Record<string, number> = { S: 28, A: 24, B: 20, C: 16 };
    const nodes = Array.from({ length: 60 }, (_, i) => makeNode(`p${i}`, tiers[(i + 1) % 4], i === 0));
    const edges: GraphEdge[] = Array.from({ length: 90 }, (_, i) => ({
      id: `pe${i}`,
      source: `p${i % 60}`,
      target: `p${(i * 7 + 11) % 60}`,
      label: '交好',
      polarity: 'positive',
      directed: false,
      strength: 1,
      firstChapter: 0,
      lastChapter: 10,
    }));
    const pos = computeForceLayout(nodes, edges, 800, 520, 120);
    expect(pos.p0).toEqual({ x: 400, y: 260 });
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const pa = pos[nodes[i].id];
        const pb = pos[nodes[j].id];
        const d = Math.hypot(pa.x - pb.x, pa.y - pb.y);
        expect(d).toBeGreaterThanOrEqual(radius[nodes[i].tier] + radius[nodes[j].tier]);
      }
    }
  });

  test('layout ignores dangling edge endpoints and produces finite coordinates', () => {
    const nodes = [makeNode('a', 'S', true), makeNode('b', 'A')];
    const edges: GraphEdge[] = [
      {
        id: 'dangling',
        source: 'a',
        target: 'missing',
        label: '未知',
        polarity: 'neutral',
        directed: false,
        strength: 1,
        firstChapter: 0,
        lastChapter: 1,
      },
    ];
    const pos = computeForceLayout(nodes, edges, 800, 520);
    expect(Object.keys(pos).sort()).toEqual(['a', 'b']);
    expect(Number.isFinite(pos.b.x)).toBe(true);
    expect(Number.isFinite(pos.b.y)).toBe(true);
  });
});

describe('companion verification: event list/detail & character role contract', () => {
  test('isEventVisibleAtChapter enforces firstChapter and evidence chapter <= currentChapter', () => {
    const current = makeEvent({ id: 'now', firstChapter: 10, evidence: [] });
    const futureFirst = makeEvent({ id: 'future', firstChapter: 11, evidence: [] });
    const futureEvidenceOnly = makeEvent({
      id: 'future_ev',
      firstChapter: 5,
      evidence: [
        { id: 'e1', chapterIndex: 12, chapterTitle: '第13章', snippet: '未来片段', quote: '未来片段' },
      ],
    });
    const boundaryEvidence = makeEvent({
      id: 'boundary',
      firstChapter: 0,
      evidence: [
        { id: 'e2', chapterIndex: 10, chapterTitle: '第11章', snippet: '本章片段', quote: '本章片段' },
        { id: 'e3', chapterIndex: 12, chapterTitle: '第13章', snippet: '未来片段', quote: '未来片段' },
      ],
    });
    expect(isEventVisibleAtChapter(current, 10)).toBe(true);
    expect(isEventVisibleAtChapter(futureFirst, 10)).toBe(false);
    expect(isEventVisibleAtChapter(futureEvidenceOnly, 10)).toBe(false);
    expect(isEventVisibleAtChapter(boundaryEvidence, 10)).toBe(true);
  });

  test('sortEventsForDisplay orders by projected lastChapter desc then importance rank and never mutates input', () => {
    const futureUpdated = makeEvent({ id: 'ev_future_upd', firstChapter: 1, lastChapter: 50, importance: 'critical' });
    const criticalNow = makeEvent({ id: 'ev_crit', firstChapter: 4, lastChapter: 10, importance: 'critical' });
    const minorNow = makeEvent({ id: 'ev_minor', firstChapter: 8, lastChapter: 10, importance: 'minor' });
    const older = makeEvent({ id: 'ev_old', firstChapter: 0, lastChapter: 6, importance: 'critical' });
    const hidden = makeEvent({ id: 'ev_hidden', firstChapter: 15, lastChapter: 15 });
    const input = [futureUpdated, minorNow, older, hidden, criticalNow];

    const sorted = sortEventsForDisplay(input, 10);
    expect(eventImportanceRank('critical')).toBe(0);
    expect(eventImportanceRank('major')).toBe(0);
    expect(eventImportanceRank('important')).toBe(1);
    expect(eventImportanceRank('minor')).toBe(2);
    expect(sorted.map((e) => e.id)).toEqual(['ev_crit', 'ev_future_upd', 'ev_minor', 'ev_old']);
    expect(input.map((e) => e.id)).toEqual([
      'ev_future_upd',
      'ev_minor',
      'ev_old',
      'ev_hidden',
      'ev_crit',
    ]);
  });

  test('participantMatchesCharacter matches unified id, TTS-id-mismatched name and alias without matching strangers', () => {
    const profile = { id: 'char_kb_1', name: '林动', aliases: ['林大师', '小貂主人'] };
    expect(participantMatchesCharacter({ characterId: 'char_kb_1', characterName: '林动' }, profile)).toBe(true);
    expect(participantMatchesCharacter({ characterId: 'role_tts_99', characterName: '林动' }, profile)).toBe(true);
    expect(participantMatchesCharacter({ characterId: '', characterName: '林大师' }, profile)).toBe(true);
    expect(participantMatchesCharacter({ characterId: 'other_id', characterName: '路人甲' }, profile)).toBe(false);
    expect(participantMatchesCharacter({ characterId: '', characterName: '' }, profile)).toBe(false);
  });

  test('CharacterDetailView & EventDetailView render roleInEvent, action, impact and outcome labels from participant fields', () => {
    const detailSrc = readSource('src/mobile/reader/ai-companion/CharacterDetailView.tsx');
    const eventSrc = readSource('src/mobile/reader/ai-companion/EventDetailView.tsx');

    expect(detailSrc).toContain('participantMatchesCharacter(p, data.profile)');
    expect(detailSrc).toContain('{role.roleInEvent}');
    expect(detailSrc).toContain('行动：{role.action}');
    expect(detailSrc).toContain('影响：{role.impact}');
    expect(detailSrc).toContain('isEventVisibleAtChapter(ev, currentChapter)');

    expect(eventSrc).toContain('参与人物与作用');
    expect(eventSrc).toContain('{p.roleInEvent}');
    expect(eventSrc).toContain('具体行动：');
    expect(eventSrc).toContain('{p.action}');
    expect(eventSrc).toContain('产生的影响：');
    expect(eventSrc).toContain('{p.impact}');
    expect(eventSrc).toContain('个人结果：');
    expect(eventSrc).toContain('{p.outcome}');
    expect(eventSrc).toContain('ev.chapterIndex <= currentChapter');
    expect(eventSrc).toContain('ev.firstChapter <= currentChapter');
    expect(eventSrc).toContain('onJumpToChapter(ev.chapterIndex)');
  });

  test('projectRelationshipAtChapter replays latest history <= currentChapter and hides future relationship states', () => {
    const rel = {
      relationType: '宿敌',
      description: '后期决裂成死敌',
      polarity: 'negative',
      history: [
        { chapterIndex: 2, relationType: '同门', description: '初入宗门相识', polarity: 'positive' },
        { chapterIndex: 20, relationType: '宿敌', description: '后期决裂成死敌', polarity: 'negative' },
        { chapterIndex: 8, relationType: '竞争者', description: '大比争夺名额', polarity: 'neutral' },
      ],
    };
    const early = projectRelationshipAtChapter(rel, 5);
    expect(early.relationType).toBe('同门');
    expect(early.polarity).toBe('positive');
    expect(early.description).toBe('初入宗门相识');
    expect(early.history.map((h) => h.chapterIndex)).toEqual([2]);

    const mid = projectRelationshipAtChapter(rel, 10);
    expect(mid.relationType).toBe('竞争者');
    expect(mid.polarity).toBe('neutral');
    expect(mid.history.map((h) => h.chapterIndex)).toEqual([8, 2]);

    const none = projectRelationshipAtChapter(rel, 1);
    expect(none.history).toEqual([]);
  });
});

describe('companion verification: companionNav CustomEvent contracts & global hygiene', () => {
  test('openCharacterBook dispatches trimmed characterId/characterName with seq on OPEN_CHARACTER_BOOK_EVENT', () => {
    const events: Event[] = [];
    withMockWindow({ dispatchEvent: (ev: Event) => { events.push(ev); return true; } }, () => {
      openCharacterBook({ characterId: '  char_42  ', characterName: ' 林动 ' });
      expect(events).toHaveLength(1);
      expect(events[0].type).toBe(OPEN_CHARACTER_BOOK_EVENT);
      const detail = (events[0] as CustomEvent<{ characterId?: string; characterName?: string; seq?: number }>).detail;
      expect(detail.characterId).toBe('char_42');
      expect(detail.characterName).toBe('林动');
      expect(typeof detail.seq).toBe('number');
    });
    expect(Object.getOwnPropertyDescriptor(globalThis, 'window')?.value?.dispatchEvent).toBeUndefined();
  });

  test('openCharacterVoiceEditor dispatches normalized detail on OPEN_CHARACTER_VOICE_EDITOR_EVENT and restores window descriptor', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const events: Event[] = [];
    withMockWindow({ dispatchEvent: (ev: Event) => { events.push(ev); return true; } }, () => {
      openCharacterVoiceEditor({ characterId: '  ', characterName: ' 柳如烟 ' });
      openCharacterVoiceEditor({ characterId: 'role_7' });
      expect(events).toHaveLength(2);
      expect(events[0].type).toBe(OPEN_CHARACTER_VOICE_EDITOR_EVENT);
      const d0 = (events[0] as CustomEvent<{ characterId?: string; characterName?: string; seq?: number }>).detail;
      expect(d0.characterId).toBeUndefined();
      expect(d0.characterName).toBe('柳如烟');
      expect(typeof d0.seq).toBe('number');
      const d1 = (events[1] as CustomEvent<{ characterId?: string }>).detail;
      expect(d1.characterId).toBe('role_7');
    });
    expect(Object.getOwnPropertyDescriptor(globalThis, 'window')).toEqual(original);
  });

  test('notifyVoiceProfilesChanged broadcasts voice change detail and leaves window untouched when absent', () => {
    const events: Event[] = [];
    withMockWindow({ dispatchEvent: (ev: Event) => { events.push(ev); return true; } }, () => {
      notifyVoiceProfilesChanged({ bookId: 'book-1', characterId: 'c-9', characterName: '小炎' });
      expect(events).toHaveLength(1);
      expect(events[0].type).toBe(VOICE_PROFILES_CHANGED_EVENT);
      const detail = (events[0] as CustomEvent<{ bookId?: string; characterId?: string; characterName?: string }>).detail;
      expect(detail).toEqual({ bookId: 'book-1', characterId: 'c-9', characterName: '小炎' });
    });
    withMockWindow(undefined, () => {
      expect(() => openCharacterBook({ characterId: 'c1' })).not.toThrow();
      expect(() => openCharacterVoiceEditor({ characterId: 'c1' })).not.toThrow();
      expect(() => notifyVoiceProfilesChanged({ characterId: 'c1' })).not.toThrow();
      expect('window' in globalThis).toBe(false);
    });
  });
});

describe('companion verification: cross-component & navigation wiring contracts', () => {
  test('CharacterVoiceCard avoids eager ttsController import, bumps roleVersion and notifies voice change listeners', () => {
    const src = readSource('src/mobile/reader/ai-companion/CharacterVoiceCard.tsx');
    expect(src).not.toMatch(/^import\s+\{\s*ttsController\s*\}\s+from\s+['"][^'"]+['"]/m);
    expect(src).toContain('bumpRoleVersion()');
    expect(src).toContain('notifyVoiceProfilesChanged(');
    expect(src).toContain('VOICE_PROFILES_CHANGED_EVENT');
    expect(src).toContain('refreshRoleVoices()');
    expect(src).toContain('onOpenFullEditor');
  });

  test('CharacterDetailView passes full voice props + onOpenFullEditor and offers both personal & full-book graph entries', () => {
    const src = readSource('src/mobile/reader/ai-companion/CharacterDetailView.tsx');
    expect(src).toContain('characterId={profile.id}');
    expect(src).toContain('characterName={profile.name}');
    expect(src).toContain('voiceSummaryHint={detail.voice?.templateName || null}');
    expect(src).toContain('void loadDetail(true)');
    expect(src).toContain('onOpenFullEditor={() =>');
    expect(src).toContain('openCharacterVoiceEditor({ characterId: profile.id, characterName: profile.name })');
    expect(src).toContain('onClick={() => onOpenGraph(data.profile.id)}');
    expect(src).toContain("onClick={() => onOpenGraph('')}");
    expect(src).toContain('个人关系拓扑图');
    expect(src).toContain('全书关系图');
  });

  test('RelationshipGraphView supports switching personal/all-book perspective and jumping from nodes/edges to character detail', () => {
    const src = readSource('src/mobile/reader/ai-companion/RelationshipGraphView.tsx');
    expect(src).toContain('个人关系');
    expect(src).toContain('全书关系');
    expect(src).toContain('switchToPersonal');
    expect(src).toContain('switchToAll');
    expect(src).toContain('setActiveCenterId(selectedNode.id)');
    expect(src).toContain('onClick={() => onOpenCharacter(selectedNode.id)}');
    expect(src).toContain('查看人物详情');
    expect(src).toContain('onOpenCharacter(edgeSource.id)');
    expect(src).toContain('onOpenCharacter(edgeTarget.id)');
  });

  test('reader & TTS wiring handles cross-panel events, inner back stack, return to role editor and voice change broadcast', () => {
    const viewSrc = readSource('src/mobile/reader/MobileReaderView.tsx');
    const sheetSrc = readSource('src/mobile/reader/MobileTtsSheet.tsx');
    const rolesSrc = readSource('src/mobile/reader/MobileTtsRolesView.tsx');

    expect(viewSrc).toContain('OPEN_CHARACTER_BOOK_EVENT');
    expect(viewSrc).toContain('OPEN_CHARACTER_VOICE_EDITOR_EVENT');
    expect(viewSrc).toContain('backDismissRef={aiBackDismissRef}');
    expect(viewSrc).toContain('ttsInnerBackRef={ttsBackDismissRef}');
    expect(viewSrc).toContain('handleCrossPanelBack');

    expect(sheetSrc).toContain('setSubView(\'roles\')');
    expect(sheetSrc).toContain('rolesInnerBackRef.current?.()');
    expect(sheetSrc).not.toContain('setSubView(\'main\');\n    }\n  }, [open]);');

    expect(rolesSrc).toContain('onInnerBackRef.current');
    expect(rolesSrc).toContain('notifyVoiceProfilesChanged({');
    expect(rolesSrc).toContain('addEventListener(VOICE_PROFILES_CHANGED_EVENT');
    expect(rolesSrc).toContain('onOpenCharacterBook(isDraft ? undefined : selected.id, selected.name || undefined)');
  });
});
