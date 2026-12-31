import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  FALLBACK_VOICE_TEMPLATES,
  ROLE_PREVIEW_TIMEOUT_MS,
  buildRoleSaveTarget,
  createDraftRoleCharacter,
  filterVoiceTemplatesExcludingVoice,
  findUnlistedSpeakerName,
  getRoleEmptyState,
  pickAutoVoiceTemplate,
  resolveAutoLock,
  resolveManualRoleTier,
} from '../src/tts/roleProfiles';

describe('role detail lock & save helpers', () => {
  test('resolveAutoLock auto-locks only when user has not touched lock toggle', () => {
    expect(resolveAutoLock(false, false)).toBe(true);
    expect(resolveAutoLock(true, false)).toBe(true);
    expect(resolveAutoLock(false, true)).toBe(false);
    expect(resolveAutoLock(true, true)).toBe(true);
  });

  test('buildRoleSaveTarget sends characterId for saved roles and null + name for drafts/tmp_ entries', () => {
    expect(buildRoleSaveTarget({ id: 'ch_abc123', name: '林凡' }, false)).toEqual({
      characterId: 'ch_abc123',
      characterName: '林凡',
    });
    expect(buildRoleSaveTarget({ id: 'tmp_deadbeef', name: '路人甲' }, false)).toEqual({
      characterId: null,
      characterName: '路人甲',
    });
    expect(buildRoleSaveTarget({ id: 'ch_abc123', name: '林凡' }, true)).toEqual({
      characterId: null,
      characterName: '林凡',
    });
    expect(buildRoleSaveTarget({ id: 'draft_林凡', name: ' 柳如烟 ' }, true)).toEqual({
      characterId: null,
      characterName: '柳如烟',
    });
  });

  test('resolveManualRoleTier preserves S/A and normalizes C/N/empty to B', () => {
    expect(resolveManualRoleTier('S')).toBe('S');
    expect(resolveManualRoleTier('A')).toBe('A');
    for (const tier of ['B', 'C', 'N', '', undefined, null]) {
      expect(resolveManualRoleTier(tier)).toBe('B');
    }
  });
});

describe('current speaker & draft role helpers', () => {
  test('findUnlistedSpeakerName skips narrator/empty and matches names or aliases', () => {
    const list = [{ name: '林凡', aliases: ['林公子', '阿凡'] }];
    expect(findUnlistedSpeakerName('旁白', list)).toBeNull();
    expect(findUnlistedSpeakerName('  ', list)).toBeNull();
    expect(findUnlistedSpeakerName('林凡', list)).toBeNull();
    expect(findUnlistedSpeakerName('林公子', list)).toBeNull();
    expect(findUnlistedSpeakerName(' 柳如烟 ', list)).toBe('柳如烟');
  });

  test('pickAutoVoiceTemplate respects gender, age and traits', () => {
    expect(pickAutoVoiceTemplate(FALLBACK_VOICE_TEMPLATES, {
      gender: 'female',
      ageGroup: 'elder',
      personality: [],
      name: '王婆婆',
    }).id).toBe('female_elder');
    expect(pickAutoVoiceTemplate(FALLBACK_VOICE_TEMPLATES, {
      gender: 'male',
      ageGroup: 'elder',
      personality: ['威严'],
      name: '宗主',
    }).id).toBe('male_authority');
    expect(pickAutoVoiceTemplate(FALLBACK_VOICE_TEMPLATES, {
      gender: 'female',
      ageGroup: 'youth',
      personality: ['活泼'],
      name: '小师妹',
    }).id).toBe('female_lively');
    expect(pickAutoVoiceTemplate([], { gender: '', ageGroup: '', personality: [], name: '' })).toBeDefined();
  });

  test('createDraftRoleCharacter produces a clean unlocked-or-locked draft template', () => {
    const draft = createDraftRoleCharacter(' 柳如烟 ', FALLBACK_VOICE_TEMPLATES, { tier: 'B', locked: true });
    expect(draft.id).toBe('draft_柳如烟');
    expect(draft.name).toBe('柳如烟');
    expect(draft.tier).toBe('B');
    expect(draft.locked).toBe(true);
    expect(draft.archived).toBe(false);
    expect(draft.voice.endsWith('Neural')).toBe(true);
    expect(FALLBACK_VOICE_TEMPLATES.some((t) => t.id === draft.voiceTemplate)).toBe(true);
  });

  test('draft creation and pickAutoVoiceTemplate never assign narrator voice', () => {
    for (const narrator of ['zh-CN-YunxiNeural', 'zh-CN-XiaoxiaoNeural', 'zh-CN-YunjianNeural']) {
      const pool = filterVoiceTemplatesExcludingVoice(FALLBACK_VOICE_TEMPLATES, narrator);
      const draft = createDraftRoleCharacter('测试角色', pool, { gender: 'male', tier: 'B' });
      expect(draft.voice).not.toBe(narrator);
      const tpl = pickAutoVoiceTemplate(FALLBACK_VOICE_TEMPLATES, {
        gender: 'female',
        ageGroup: 'youth',
        personality: [],
        name: '小红',
      }, narrator);
      expect(tpl.voice).not.toBe(narrator);
    }
  });

  test('preview fallback timeout covers longer sample lines without hanging forever', () => {
    expect(ROLE_PREVIEW_TIMEOUT_MS).toBeGreaterThanOrEqual(6_500);
    expect(ROLE_PREVIEW_TIMEOUT_MS).toBeLessThanOrEqual(12_000);
  });
});

describe('role list empty states & UI safety rules', () => {
  test('empty state copy distinguishes search from each filter tab', () => {
    expect(getRoleEmptyState('active', '韩立').title).toContain('韩立');
    const locked = getRoleEmptyState('locked', '');
    const archived = getRoleEmptyState('archived', '');
    const temp = getRoleEmptyState('C', '');
    const active = getRoleEmptyState('active', '');
    expect(locked.title).toContain('锁定');
    expect(archived.title).toContain('归档');
    expect(temp.title).toContain('临时');
    expect(new Set([locked.title, archived.title, temp.title, active.title]).size).toBe(4);
  });

  test('Mobile TTS UI files never use native confirm/alert/prompt', () => {
    for (const f of [
      'src/mobile/reader/MobileTtsSheet.tsx',
      'src/mobile/reader/MobileTtsRolesView.tsx',
    ]) {
      const text = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
      expect(text).not.toMatch(/(window\.)?(confirm|alert|prompt)\s*\(/);
    }
  });
});
