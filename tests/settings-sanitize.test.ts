import { describe, expect, test } from 'bun:test';
import { sanitizeAppSettings } from '../src/utils/settingsSanitize';
import { DEFAULT_SETTINGS } from '../src/services/api';

describe('sanitizeAppSettings shared defensive settings sanitizer', () => {
  test('falls back to defaults for non-object or malformed roots', () => {
    for (const raw of [null, undefined, 'bad-json', 42, true, []]) {
      const s = sanitizeAppSettings(raw, DEFAULT_SETTINGS);
      expect(s.fontSize).toBe(DEFAULT_SETTINGS.fontSize);
      expect(s.bgColor).toBe(DEFAULT_SETTINGS.bgColor);
      expect(Array.isArray(s.customCleanRules)).toBe(true);
    }
  });

  test('keeps valid overrides while sanitizing wrong field types and extreme numbers', () => {
    const s = sanitizeAppSettings(
      {
        bgColor: '#111222',
        fontSize: 'abc',
        lineHeight: 999,
        bgOpacity: -5,
        textOpacity: 999,
        mobileFontSize: 500,
      },
      DEFAULT_SETTINGS,
    );
    expect(s.bgColor).toBe('#111222');
    expect(s.fontSize).toBe(DEFAULT_SETTINGS.fontSize);
    expect(s.lineHeight).toBe(3.0);
    expect(s.bgOpacity).toBe(0);
    expect(s.textOpacity).toBe(1);
    expect(s.mobileFontSize).toBe(36);
  });

  test('filters malformed customCleanRules entries safely and rejects non-array field', () => {
    const s1 = sanitizeAppSettings(
      {
        customCleanRules: [
          null,
          'bad',
          { id: 'r1', name: '广告', pattern: '广告词', isRegex: false, enabled: false },
          { pattern: '' },
          { pattern: 'rule2' },
        ],
      },
      DEFAULT_SETTINGS,
    );
    expect(s1.customCleanRules).toHaveLength(2);
    expect(s1.customCleanRules[0]).toEqual({
      id: 'r1',
      name: '广告',
      pattern: '广告词',
      isRegex: false,
      enabled: false,
    });
    expect(s1.customCleanRules[1].pattern).toBe('rule2');
    expect(s1.customCleanRules[1].enabled).toBe(true);

    for (const badRules of [null, 'x', {}, 123]) {
      expect(sanitizeAppSettings({ customCleanRules: badRules }, DEFAULT_SETTINGS).customCleanRules).toEqual([]);
    }
  });

  test('clamps desktop fontSize into Rust 10..28 range and handles asymmetric padding nulls', () => {
    expect(sanitizeAppSettings({ fontSize: 500000 }, DEFAULT_SETTINGS).fontSize).toBe(28);
    expect(sanitizeAppSettings({ fontSize: 1 }, DEFAULT_SETTINGS).fontSize).toBe(10);
    const s = sanitizeAppSettings({ paddingLeft: 12, paddingRight: 22 }, DEFAULT_SETTINGS);
    expect(s.paddingLeft).toBe(12);
    expect(s.paddingRight).toBe(22);
  });
});
