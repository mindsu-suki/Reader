import { describe, expect, test } from 'bun:test';
import { buildSegments } from '../src/tts/splitter';

describe('tts splitter', () => {
  test('prepends the chapter title as the first segment without double punctuation', () => {
    const segs = buildSegments(['第一段内容。'], { title: '第一章 开始' });
    expect(segs[0].text).toBe('第一章 开始。');
    expect(segs[0].paraIndex).toBe(0);

    expect(buildSegments(['第一段内容。'], { title: '第一章 开始。' })[0].text).toBe('第一章 开始。');
    expect(buildSegments(['第一段内容。'], { title: '第一章 开始！' })[0].text).toBe('第一章 开始！');
  });

  test('merges short dialogue paragraphs while strictly respecting maxChars (including space)', () => {
    const paras = ['“好。”', '“走吧。”', '他转身离开了房间。'];
    const segs = buildSegments(paras);
    expect(segs.length).toBe(1);
    expect(segs[0].paraIndex).toBe(0);
    expect(segs[0].text).toContain('走吧');

    // Boundary off-by-one: 100 + 1(' ') + 180 = 281 > 280 must split into 2 segments
    const tight = buildSegments(['甲'.repeat(100), '乙'.repeat(180)], { minChars: 140, maxChars: 280 });
    expect(tight.length).toBe(2);
    for (const s of tight) expect(s.text.length).toBeLessThanOrEqual(280);
  });

  test('splits very long paragraphs at sentence boundaries within maxChars', () => {
    const para = '这是一句话。'.repeat(200);
    const segs = buildSegments([para], { maxChars: 280 });
    expect(segs.length).toBeGreaterThan(3);
    for (const s of segs) expect(s.text.length).toBeLessThanOrEqual(280);
  });

  test('hard-cuts text without any punctuation', () => {
    const segs = buildSegments(['啊'.repeat(1000)], { maxChars: 280 });
    for (const s of segs) expect(s.text.length).toBeLessThanOrEqual(280);
    expect(segs.map((s) => s.text).join('')).toBe('啊'.repeat(1000));
  });

  test('skips empty / punctuation-only / emoji-only chapters without emitting orphan title', () => {
    expect(buildSegments(['', '……', '   ', '😀🔥'], { title: '第一章 空章' })).toEqual([]);
    const segs = buildSegments(['', '……', '真正的内容。', '后面的内容。'], {
      title: '标题',
      fromParagraph: 2,
    });
    expect(segs[0].paraIndex).toBe(2);
    expect(segs.map((s) => s.text).join('')).not.toContain('标题');
  });
});
