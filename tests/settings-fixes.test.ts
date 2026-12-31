import { afterEach, describe, expect, test } from 'bun:test';
import { isValidHexColor, normalizeHexColor, normalizeHexDraftInput } from '../src/themes/ideThemes';
import { eventToHotkeyString, isValidGlobalHotkey, matchesHotkey, shouldIgnoreHotkeyRecordingKey } from '../src/utils/hotkeys';
import { api } from '../src/services/api';
import { readFileSync } from 'node:fs';

describe('HEX color draft typing (BUG-027)', () => {
  test('pressSequentially("#123456") after clear yields exact intermediate steps and final color', () => {
    let draft = ''; // Playwright fill('') produces ''
    const steps: string[] = [];
    for (const ch of '#123456') {
      const next = normalizeHexDraftInput(draft + ch);
      expect(next).not.toBeNull();
      draft = next!;
      steps.push(draft);
    }
    expect(steps).toEqual(['#', '#1', '#12', '#123', '#1234', '#12345', '#123456']);
    expect(normalizeHexColor(draft)).toBe('#123456');
    expect(isValidHexColor('#')).toBe(false);
    expect(isValidHexColor('#12')).toBe(false);
  });

  test('rejects non-hex characters, ## and >6 digits; normalizes leading #', () => {
    expect(normalizeHexDraftInput('')).toBe('');
    expect(normalizeHexDraftInput('#')).toBe('#');
    expect(normalizeHexDraftInput('12')).toBe('#12');
    expect(normalizeHexDraftInput('#12345g')).toBeNull();
    expect(normalizeHexDraftInput('##1')).toBeNull();
    expect(normalizeHexDraftInput('#1234567')).toBeNull();
    expect(normalizeHexDraftInput('rgb(0,0,0)')).toBeNull();
  });

  test('3-digit expansion only happens at commit (normalizeHexColor), not in draft helper', () => {
    expect(normalizeHexDraftInput('#abc')).toBe('#abc');
    expect(normalizeHexColor('#abc')).toBe('#AABBCC');
    expect(normalizeHexColor('#123')).toBe('#112233');
  });
});

describe('Hotkey IME & empty-binding semantics (BUG-028/029)', () => {
  test('recorder ignores composing / Process / keyCode 229 while runtime shortcuts still match physical keys under IME', () => {
    // Recording layer must not capture IME composition keystrokes as new bindings.
    expect(shouldIgnoreHotkeyRecordingKey({ key: 'Process', code: 'KeyK', keyCode: 229, isComposing: true })).toBe(true);
    expect(shouldIgnoreHotkeyRecordingKey({ key: 'k', code: 'KeyK', keyCode: 75, isComposing: true })).toBe(true);
    expect(shouldIgnoreHotkeyRecordingKey({ key: 'Process', code: 'KeyK', isComposing: false })).toBe(true);
    expect(shouldIgnoreHotkeyRecordingKey({ key: 'k', code: 'KeyK', isComposing: false })).toBe(false);

    // Runtime shortcut matching intentionally uses physical e.code so S/W still page while Chinese IME is active.
    expect(
      eventToHotkeyString({ key: 'Process', code: 'KeyS', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }),
    ).toBe('S');
    expect(
      matchesHotkey({ key: 'Process', code: 'KeyS', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }, 'S'),
    ).toBe(true);
  });

  test('normal key after IME composition still maps via physical code', () => {
    expect(
      eventToHotkeyString({ key: 'k', code: 'KeyK', isComposing: false, keyCode: 75, ctrlKey: true, altKey: false, shiftKey: false, metaKey: false }),
    ).toBe('Ctrl+K');
  });

  test('empty hotkey string means disabled and never matches any event', () => {
    const backspaceEvt = { key: 'Backspace', code: 'Backspace', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false };
    expect(matchesHotkey(backspaceEvt, '')).toBe(false);
    expect(matchesHotkey(backspaceEvt, '   ')).toBe(false);
    expect(matchesHotkey(backspaceEvt, null)).toBe(false);
    expect(isValidGlobalHotkey('')).toBe(false);
  });
});

describe('Regex IPC validation integration (BUG-030)', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  afterEach(() => {
    if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = originalWindow;
  });

  test('api.validateRegexPattern delegates to Rust validate_regex_pattern IPC when in Tauri', async () => {
    const calls: Array<{ cmd: string; args: unknown }> = [];
    (globalThis as { window?: unknown }).window = {
      __TAURI_INTERNALS__: {
        invoke: async (cmd: string, args: unknown) => {
          calls.push({ cmd, args });
          const p = String((args as { pattern: string }).pattern);
          // Mock Rust regex semantics: supports (?i), rejects lookahead and empty-match regexes.
          if (/\(\?[=!]|\(\?<[=!]/.test(p)) throw '正则表达式无效: look-around not supported';
          if (p === '.*' || p === '^' || p === 'a*') throw '正则表达式不能匹配空字符串（如 .* / ^ / a*）';
          return null;
        },
      },
      location: { search: '' },
    };

    expect(await api.validateRegexPattern('(?i)广告')).toBeNull();
    expect(await api.validateRegexPattern('(?=广告)广告')).toContain('look-around');
    expect(await api.validateRegexPattern('.*')).toContain('空字符串');
    expect(calls.map((c) => c.cmd)).toEqual([
      'validate_regex_pattern',
      'validate_regex_pattern',
      'validate_regex_pattern',
    ]);
  });

  test('SettingsModal no longer uses local JS RegExp validation and uses debounce/flush', () => {
    const src = readFileSync(new URL('../src/components/modals/SettingsModal.tsx', import.meta.url), 'utf8');
    expect(src).not.toContain('new RegExp');
    expect(src).toContain('api.validateRegexPattern');
    expect(src).toContain('flushPendingSettings');
    expect(src).toContain('{ debounce: true }');
    expect(src).toContain('max={28}');
  });
});
