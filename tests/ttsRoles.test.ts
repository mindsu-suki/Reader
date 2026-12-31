import { describe, expect, test } from 'bun:test';
import { buildRoleSegments } from '../src/tts/splitter';
import {
  EMOTION_PRESETS,
  FALLBACK_VOICE_TEMPLATES,
  defaultNarrationAnnotation,
  filterVoiceTemplatesExcludingVoice,
  normalizeRoleEmotion,
  resolveSegmentTtsParams,
  type TtsSegmentAnnotation,
} from '../src/tts/roleProfiles';

describe('buildRoleSegments', () => {
  test('splits mixed narration and dialogue inside a single paragraph without losing text', () => {
    const paras = [
      '林凡推开房门，只见一名白衣少女坐在窗前。“你终于来了。”少女冷冷地说道。“你一直在等我？”林凡有些惊讶。',
    ];
    const segs = buildRoleSegments(paras, { title: '第一章 重逢' });
    expect(segs[0].text).toBe('第一章 重逢。');
    expect(segs[0].kind).toBe('narration');

    const kinds = segs.slice(1).map((s) => s.kind);
    expect(kinds).toEqual(['narration', 'dialogue', 'narration', 'dialogue', 'narration']);
    expect(segs[2].text).toContain('你终于来了');
    expect(segs[4].text).toContain('你一直在等我');
    for (const s of segs) expect(s.paraIndex).toBe(0);
  });

  test('merges adjacent narration pieces but never merges separate dialogue quotes', () => {
    const segs = buildRoleSegments(['“第一句。”他说。', '“第二句。”她又问。']);
    expect(segs.filter((s) => s.kind === 'dialogue')).toHaveLength(2);
    const firstDialogueIdx = segs.findIndex((s) => s.kind === 'dialogue');
    expect(segs[firstDialogueIdx].text).toBe('“第一句。”');
    const tailNarration = segs.filter((s) => s.kind === 'narration');
    expect(tailNarration.map((s) => s.text).join(' ')).toContain('他说');
    expect(tailNarration.map((s) => s.text).join(' ')).toContain('她又问');
  });

  test('handles multi-paragraph open quotes and 「」 brackets', () => {
    const segs = buildRoleSegments([
      '「第一天，我们翻过那座山。」',
      '「第二天，我们渡过了大河。」老者缓缓说道。',
    ]);
    const dialogues = segs.filter((s) => s.kind === 'dialogue');
    expect(dialogues).toHaveLength(2);
    expect(dialogues[1].text).toContain('第二天');
    const narrationText = segs
      .filter((s) => s.kind === 'narration')
      .map((s) => s.text)
      .join(' ');
    expect(narrationText).toContain('老者缓缓说道');
  });

  test('respects fromParagraph and skips empty / emoji-only paragraphs', () => {
    const segs = buildRoleSegments(['前言。“第一句。”', '“第二句。”', '', '😀', '尾声。'], {
      title: '标题',
      fromParagraph: 1,
    });
    expect(segs.every((s) => s.paraIndex >= 1)).toBe(true);
    expect(segs.some((s) => s.text.includes('标题'))).toBe(false);
    expect(segs.some((s) => s.text.includes('第二句'))).toBe(true);
    expect(segs.some((s) => s.text.includes('尾声'))).toBe(true);
  });

  test('keeps dialogue segment ids stable regardless of fromParagraph (cache key safety)', () => {
    const paras = ['开场白。', '“第一句。”林凡说。', '中间旁白。', '“第二句。”柳如烟答。'];
    const full = buildRoleSegments(paras, { title: '章节' });
    const partial = buildRoleSegments(paras, { title: '章节', fromParagraph: 3 });
    const fullIds = full.filter((s) => s.text.includes('第二句')).map((s) => s.id);
    const partialIds = partial.filter((s) => s.text.includes('第二句')).map((s) => s.id);
    expect(fullIds).toHaveLength(1);
    expect(partialIds).toEqual(fullIds);
    expect(partial.some((s) => s.text.includes('第一句'))).toBe(false);
  });

  test('splits very long quotes at sentence boundaries within maxChars', () => {
    const longQuote = `“${'这是一句很长的话。'.repeat(80)}”`;
    const segs = buildRoleSegments([longQuote], { maxChars: 120 });
    expect(segs.length).toBeGreaterThan(5);
    expect(segs.every((s) => s.kind === 'dialogue')).toBe(true);
    for (const s of segs) expect(s.text.length).toBeLessThanOrEqual(120);
  });
});

describe('roleProfiles emotion & params', () => {
  test('mirrors 16 voice templates with unique ids and Edge Neural voices', () => {
    expect(FALLBACK_VOICE_TEMPLATES).toHaveLength(16);
    expect(new Set(FALLBACK_VOICE_TEMPLATES.map((t) => t.id)).size).toBe(16);
    for (const t of FALLBACK_VOICE_TEMPLATES) {
      expect(t.voice.startsWith('zh-CN-')).toBe(true);
      expect(t.voice.endsWith('Neural')).toBe(true);
    }
  });

  test('applies emotion offsets on top of character offsets and clamps range', () => {
    const annotation: TtsSegmentAnnotation = {
      id: 2,
      speakerName: '柳如烟',
      characterId: 'c1',
      tier: 'S',
      isNarration: false,
      voice: 'zh-CN-XiaoxiaoNeural',
      pitch: -5,
      rate: -6,
      emotion: 'angry',
      confidence: 0.95,
      templateId: 'female_cold',
    };
    const global = { voice: 'zh-CN-YunxiNeural', rate: 10, pitch: 2, volume: 0 };
    const p = resolveSegmentTtsParams({
      annotation,
      narratorVoice: global.voice,
      globalSettings: global,
      smartEmotion: true,
    });
    expect(p.voice).toBe('zh-CN-XiaoxiaoNeural');
    expect(p.rate).toBe(10 + -6 + EMOTION_PRESETS.angry.rate);
    expect(p.pitch).toBe(2 + -5 + EMOTION_PRESETS.angry.pitch);
    expect(p.volume).toBe(EMOTION_PRESETS.angry.volume);

    const fixed = resolveSegmentTtsParams({
      annotation,
      narratorVoice: global.voice,
      globalSettings: global,
      smartEmotion: false,
    });
    expect(fixed.pitch).toBe(-3);
    expect(fixed.volume).toBe(0);
  });

  test('narration always uses narrator voice and ignores character emotion offsets', () => {
    const p = resolveSegmentTtsParams({
      annotation: defaultNarrationAnnotation(1, 'zh-CN-YunjianNeural'),
      narratorVoice: 'zh-CN-YunjianNeural',
      globalSettings: { voice: 'zh-CN-YunxiNeural', rate: 5, pitch: 3, volume: 10 },
      smartEmotion: true,
    });
    expect(p).toEqual({ voice: 'zh-CN-YunjianNeural', rate: 5, pitch: 3, volume: 10 });
  });

  test('filterVoiceTemplatesExcludingVoice removes every template using narrator voice', () => {
    const filtered = filterVoiceTemplatesExcludingVoice(FALLBACK_VOICE_TEMPLATES, 'zh-CN-YunxiNeural');
    expect(filtered.length).toBeGreaterThan(0);
    expect(filtered.every((t) => t.voice !== 'zh-CN-YunxiNeural')).toBe(true);
    expect(filtered.some((t) => t.id === 'male_youth_bright')).toBe(false);
  });

  test('character segments never use narrator base voice even when annotation or empty voice collides', () => {
    const narratorCandidates = [
      'zh-CN-YunxiNeural',
      'zh-CN-YunjianNeural',
      'zh-CN-YunyangNeural',
      'zh-CN-YunxiaNeural',
      'zh-CN-XiaoxiaoNeural',
      'zh-CN-XiaoyiNeural',
    ];
    for (const narrator of narratorCandidates) {
      const global = { voice: narrator, rate: 0, pitch: 0, volume: 0 };
      for (const roleVoice of [narrator, '']) {
        const annotation: TtsSegmentAnnotation = {
          id: 7,
          speakerName: '某角色',
          characterId: 'c-test',
          tier: 'B',
          isNarration: false,
          voice: roleVoice,
          pitch: 0,
          rate: 0,
          emotion: 'neutral',
          confidence: 0.9,
          templateId: 'male_youth_bright',
        };
        const p = resolveSegmentTtsParams({
          annotation,
          narratorVoice: narrator,
          globalSettings: global,
          smartEmotion: false,
          voiceTemplates: FALLBACK_VOICE_TEMPLATES,
        });
        expect(p.voice).not.toBe(narrator);
        // Deterministic for the same speaker so repeated reads stay consistent.
        const again = resolveSegmentTtsParams({
          annotation,
          narratorVoice: narrator,
          globalSettings: global,
          smartEmotion: false,
          voiceTemplates: FALLBACK_VOICE_TEMPLATES,
        });
        expect(again.voice).toBe(p.voice);
      }
    }
  });

  test('normalizes unknown emotion strings to neutral', () => {
    expect(normalizeRoleEmotion('angry')).toBe('angry');
    expect(normalizeRoleEmotion('rage')).toBe('neutral');
    expect(normalizeRoleEmotion('')).toBe('neutral');
    expect(normalizeRoleEmotion(undefined)).toBe('neutral');
  });
});
