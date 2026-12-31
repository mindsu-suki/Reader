import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  filterNonNarratorVoices,
  findVoiceProfileForCharacter,
  formatVoiceDisplayName,
} from '../src/mobile/reader/ai-companion/CharacterVoiceCard';
import type { RoleCharacter } from '../src/tts/roleProfiles';

function makeRole(partial: Partial<RoleCharacter>): RoleCharacter {
  return {
    id: 'id1',
    name: '林凡',
    aliases: [],
    tier: 'S',
    gender: 'male',
    ageGroup: 'young_adult',
    personality: [],
    voiceTemplate: 'male_youth_calm',
    voice: 'zh-CN-YunxiNeural',
    pitch: -3,
    rate: -3,
    locked: true,
    archived: false,
    firstChapter: 0,
    lastChapter: 0,
    dialogueChapterCount: 1,
    totalLines: 1,
    lastSeenChapter: 0,
    dialogueChapters: [0],
    ...partial,
  } as RoleCharacter;
}

describe('CharacterVoiceCard helpers', () => {
  test('filterNonNarratorVoices removes narrator and preserves others when empty narrator', () => {
    const voices = [{ id: 'zh-CN-YunxiNeural' }, { id: 'zh-CN-XiaoxiaoNeural' }];
    expect(filterNonNarratorVoices(voices, 'zh-CN-YunxiNeural')).toEqual([
      { id: 'zh-CN-XiaoxiaoNeural' },
    ]);
    expect(filterNonNarratorVoices(voices, '')).toEqual(voices);
  });

  test('formatVoiceDisplayName prefers known voice name then maps common Chinese names', () => {
    expect(
      formatVoiceDisplayName('zh-CN-YunxiNeural', [
        { id: 'zh-CN-YunxiNeural', name: '云希（青年）' },
      ]),
    ).toBe('云希（青年）');
    expect(formatVoiceDisplayName('zh-CN-YunjianNeural', [])).toBe('云健');
    expect(formatVoiceDisplayName('zh-CN-XiaoxiaoNeural', [])).toBe('晓晓');
    expect(formatVoiceDisplayName('zh-CN-YunyangNeural', [])).toBe('云扬');
    expect(formatVoiceDisplayName('zh-CN-XiaoyiNeural', [])).toBe('晓伊');
  });

  test('findVoiceProfileForCharacter matches by id first then name/alias', () => {
    const a = makeRole({ id: 'a', name: '张三' });
    const b = makeRole({ id: 'b', name: '林凡', aliases: ['林师兄'] });
    expect(findVoiceProfileForCharacter([a, b], 'b', '张三')?.id).toBe('b');
    expect(findVoiceProfileForCharacter([a, b], null, '林师兄')?.id).toBe('b');
    expect(findVoiceProfileForCharacter([a, b], null, '李四')).toBeNull();
  });

  test('component avoids native dialogs and includes preview cleanup', () => {
    const src = readFileSync(
      join(import.meta.dir, '../src/mobile/reader/ai-companion/CharacterVoiceCard.tsx'),
      'utf8',
    );
    expect(/\b(confirm|alert|prompt)\s*\(/.test(src)).toBe(false);
    expect(src).toContain('filterNonNarratorVoices');
    expect(src).toContain('stopPreviewVoice');
  });
});
