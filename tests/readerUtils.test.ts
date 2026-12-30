import { describe, expect, test } from 'bun:test';
import {
  eventToHotkeyString,
  formatHotkeyLabel,
  isValidGlobalHotkey,
  matchesHotkey,
  normalizeHotkeyString,
  parseHotkey,
} from '../src/utils/hotkeys';
import {
  applyBlendTheme,
  hexToRgba,
  isValidHexColor,
  normalizeHexColor,
} from '../src/themes/ideThemes';
import { DEFAULT_SETTINGS } from '../src/services/api';
import {
  computeScrollTopForLine,
  resolveBottomClipInset,
  resolvePageDown,
  resolvePageUp,
  resolveSnapToLineTop,
  VisualLine,
} from '../src/utils/linePagination';

describe('hotkeys utility', () => {
  test('matches single-key W/S/F11 with strict modifier check and Chinese IME resilience', () => {
    expect(
      matchesHotkey(
        { key: 'w', code: 'KeyW', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false },
        'W',
      ),
    ).toBe(true);
    expect(
      matchesHotkey(
        { key: 'W', code: 'KeyW', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false },
        'w',
      ),
    ).toBe(true);
    expect(
      matchesHotkey(
        { key: 'Process', code: 'KeyS', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false },
        'S',
      ),
    ).toBe(true);
    expect(
      matchesHotkey(
        { key: 'w', code: 'KeyW', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false },
        'W',
      ),
    ).toBe(false);
    expect(
      matchesHotkey(
        { key: 'S', code: 'KeyS', ctrlKey: false, altKey: false, shiftKey: true, metaKey: false },
        'S',
      ),
    ).toBe(false);
    expect(
      matchesHotkey(
        { key: 'F11', code: 'F11', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false },
        'F11',
      ),
    ).toBe(true);
    expect(
      eventToHotkeyString({
        key: 'h',
        code: 'KeyH',
        ctrlKey: false,
        altKey: true,
        shiftKey: false,
        metaKey: false,
      }),
    ).toBe('Alt+H');
  });

  test('validates global hotkey safety and formats labels', () => {
    expect(isValidGlobalHotkey('Alt+H')).toBe(true);
    expect(isValidGlobalHotkey('Ctrl+Shift+H')).toBe(true);
    expect(isValidGlobalHotkey('F9')).toBe(true);
    expect(isValidGlobalHotkey('W')).toBe(false);
    expect(isValidGlobalHotkey('Space')).toBe(false);
    expect(isValidGlobalHotkey('Alt+*')).toBe(false);
    expect(isValidGlobalHotkey('Alt+NumpadAdd')).toBe(true);

    expect(normalizeHotkeyString('ctrl + shift + t')).toBe('Ctrl+Shift+T');
    expect(formatHotkeyLabel('ArrowLeft')).toBe('←');
    expect(formatHotkeyLabel('Alt+H')).toBe('Alt+H');
    expect(formatHotkeyLabel('Ctrl+NumpadAdd')).toBe('Ctrl+Num+');
  });

  test('handles Numpad keys, trailing ++, space alias, and IME numpad digits', () => {
    expect(
      eventToHotkeyString({
        key: '+',
        code: 'NumpadAdd',
        ctrlKey: true,
        altKey: false,
        shiftKey: false,
        metaKey: false,
      }),
    ).toBe('Ctrl+NumpadAdd');
    expect(normalizeHotkeyString('Ctrl++')).toBe('Ctrl+NumpadAdd');
    expect(parseHotkey(' ')).toEqual({
      ctrl: false,
      alt: false,
      shift: false,
      meta: false,
      key: 'Space',
    });
    expect(
      matchesHotkey(
        { key: ' ', code: '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false },
        'Space',
      ),
    ).toBe(true);
    expect(
      eventToHotkeyString({
        key: 'Process',
        code: 'Numpad1',
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        metaKey: false,
      }),
    ).toBe('Numpad1');
  });
});

describe('ideThemes utility', () => {
  test('validates and normalizes HEX colors safely and guards NaN opacity', () => {
    expect(normalizeHexColor('#fff')).toBe('#FFFFFF');
    expect(normalizeHexColor('1e1f22')).toBe('#1E1F22');
    expect(isValidHexColor('#12345')).toBe(false);
    expect(isValidHexColor('red')).toBe(false);

    expect(hexToRgba('#1E1F22', Number.NaN)).toBe('rgba(30, 31, 34, 1)');
    expect(hexToRgba('red', 1)).toBe('rgba(30, 31, 34, 1)');
    expect(hexToRgba('#1234', 1)).toBe('rgba(30, 31, 34, 1)');
  });

  test('treats 3-digit white #fff as light theme for modal chrome', () => {
    const vars = new Map<string, string>();
    const prevDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      documentElement: {
        style: {
          setProperty(k: string, v: string) {
            vars.set(k, v);
          },
        },
      },
    };
    try {
      applyBlendTheme({ ...DEFAULT_SETTINGS, bgColor: '#fff', bgOpacity: 1.0 });
      expect(vars.get('--canvas-bg')).toBe('rgba(255, 255, 255, 1)');
      expect(vars.get('--bg-editor')).toBe('#FFFFFF');
    } finally {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
  });
});

describe('linePagination utility', () => {
  const lines: VisualLine[] = [
    { top: 12, bottom: 29 },
    { top: 33.5, bottom: 50.5 },
    { top: 55, bottom: 72 },
    { top: 76.5, bottom: 93.5 },
    { top: 104, bottom: 121 },
    { top: 125.5, bottom: 142.5 },
    { top: 147, bottom: 164 },
    { top: 168.5, bottom: 185.5 },
    { top: 190, bottom: 207 },
    { top: 211.5, bottom: 228.5 },
  ];
  const lineBoxH = 21.45;
  const maxScroll = 240;

  test('small 64px window clips half-sliced line 2 and pageDown lands cleanly on line 2', () => {
    const clientHeight = 64;
    const clip0 = resolveBottomClipInset(lines, 0, clientHeight);
    expect(clip0).toBeGreaterThan(0);
    const cutY0 = clientHeight - clip0;
    expect(cutY0).toBeGreaterThanOrEqual(50.5);
    expect(cutY0).toBeLessThanOrEqual(55);

    const down1 = resolvePageDown({
      lines,
      scrollTop: 0,
      clientHeight,
      maxScroll,
      lineBoxHeight: lineBoxH,
      startsAtDocBeginning: true,
      reachesDocEnd: true,
      hasMoreNext: false,
    });
    expect(down1.kind).toBe('scroll');
    const s1 = down1.scrollTop!;
    expect(s1).toBeGreaterThanOrEqual(lines[1].bottom);
    expect(s1).toBeLessThanOrEqual(lines[2].top);

    const clip1 = resolveBottomClipInset(lines, s1, clientHeight);
    const cutY1 = clientHeight - clip1;
    expect(cutY1).toBeGreaterThanOrEqual(lines[3].bottom - s1);
    expect(cutY1).toBeLessThanOrEqual(lines[4].top - s1);

    const down2 = resolvePageDown({
      lines,
      scrollTop: s1,
      clientHeight,
      maxScroll,
      lineBoxHeight: lineBoxH,
      startsAtDocBeginning: true,
      reachesDocEnd: true,
      hasMoreNext: false,
    });
    expect(down2.kind).toBe('scroll');
    const s2 = down2.scrollTop!;
    expect(s2).toBeGreaterThanOrEqual(lines[3].bottom);
    expect(s2).toBeLessThanOrEqual(lines[4].top);
    expect(lines[4].top - s2).toBeLessThanOrEqual(4);

    const up1 = resolvePageUp({
      lines,
      scrollTop: s2,
      clientHeight,
      lineBoxHeight: lineBoxH,
      startsAtDocBeginning: true,
      hasMorePrev: false,
    });
    expect(up1.kind).toBe('scroll');
    const u1 = up1.scrollTop!;
    expect(u1).toBeGreaterThanOrEqual(lines[0].bottom);
    expect(u1).toBeLessThanOrEqual(lines[1].top);
    expect(lines[3].bottom).toBeLessThanOrEqual(u1 + clientHeight);
    expect(lines[4].bottom).toBeGreaterThan(u1 + clientHeight);

    const downBack = resolvePageDown({
      lines,
      scrollTop: u1,
      clientHeight,
      maxScroll,
      lineBoxHeight: lineBoxH,
      startsAtDocBeginning: true,
      reachesDocEnd: true,
      hasMoreNext: false,
    });
    expect(downBack.scrollTop).toBe(s2);

    const up2 = resolvePageUp({
      lines,
      scrollTop: u1,
      clientHeight,
      lineBoxHeight: lineBoxH,
      startsAtDocBeginning: true,
      hasMorePrev: false,
    });
    expect(up2.kind).toBe('scroll');
    expect(up2.scrollTop).toBe(0);
  });

  test('ultra-tiny window (< 1 full line height) never skips line 0 and still advances', () => {
    const tinyLines: VisualLine[] = [
      { top: 10, bottom: 28 },
      { top: 31, bottom: 49 },
      { top: 52, bottom: 70 },
    ];
    const d0 = resolvePageDown({
      lines: tinyLines,
      scrollTop: 0,
      clientHeight: 16,
      maxScroll: 200,
      lineBoxHeight: 23.1,
      startsAtDocBeginning: true,
      reachesDocEnd: true,
      hasMoreNext: false,
    });
    expect(d0.kind).toBe('scroll');
    // Must align line 0 (top=10), NOT skip straight to line 1 (top=31)
    expect(d0.scrollTop!).toBeGreaterThan(0);
    expect(d0.scrollTop!).toBeLessThanOrEqual(tinyLines[0].top);

    const d1 = resolvePageDown({
      lines: tinyLines,
      scrollTop: d0.scrollTop!,
      clientHeight: 16,
      maxScroll: 200,
      lineBoxHeight: 23.1,
      startsAtDocBeginning: true,
      reachesDocEnd: true,
      hasMoreNext: false,
    });
    expect(d1.kind).toBe('scroll');
    expect(d1.scrollTop!).toBeGreaterThanOrEqual(tinyLines[0].bottom);
    expect(d1.scrollTop!).toBeLessThanOrEqual(tinyLines[1].top);
  });

  test('does not jump to maxScroll or 0 across large blank gaps', () => {
    const down = resolvePageDown({
      lines: [
        { top: 10, bottom: 27 },
        { top: 31, bottom: 48 },
      ],
      scrollTop: 30,
      clientHeight: 64,
      maxScroll: 5000,
      lineBoxHeight: lineBoxH,
      startsAtDocBeginning: true,
      reachesDocEnd: false,
      hasMoreNext: false,
    });
    expect(down).toEqual({ kind: 'scroll', scrollTop: 94 });

    const up = resolvePageUp({
      lines: [{ top: 2000, bottom: 2017 }],
      scrollTop: 2000,
      clientHeight: 64,
      lineBoxHeight: lineBoxH,
      startsAtDocBeginning: false,
      hasMorePrev: true,
    });
    expect(up).toEqual({ kind: 'scroll', scrollTop: 1936 });
  });

  test('triggers chapter streaming at document boundaries', () => {
    const atEnd = resolvePageDown({
      lines,
      scrollTop: 180,
      clientHeight: 64,
      maxScroll: 180,
      lineBoxHeight: lineBoxH,
      startsAtDocBeginning: true,
      reachesDocEnd: true,
      hasMoreNext: true,
    });
    expect(atEnd.kind).toBe('need-next-chapter');

    const atStart = resolvePageUp({
      lines,
      scrollTop: 0,
      clientHeight: 64,
      lineBoxHeight: lineBoxH,
      startsAtDocBeginning: true,
      hasMorePrev: true,
    });
    expect(atStart.kind).toBe('need-prev-chapter');
  });

  test('computeScrollTopForLine handles tight lineHeight safely without clipping target top', () => {
    const tight: VisualLine[] = [
      { top: 10, bottom: 27 },
      { top: 26.8, bottom: 43.8 },
    ];
    const s = computeScrollTopForLine(tight, 1, 17, 50, false);
    expect(s).toBeLessThanOrEqual(tight[1].top);
  });

  test('resolveSnapToLineTop snaps mid-line restored scroll position cleanly onto line top', () => {
    const snapped = resolveSnapToLineTop({
      lines,
      scrollTop: 62,
      clientHeight: 64,
      maxScroll,
      lineBoxHeight: lineBoxH,
      startsAtDocBeginning: true,
    });
    expect(snapped).toBeGreaterThanOrEqual(lines[1].bottom);
    expect(snapped).toBeLessThanOrEqual(lines[2].top);
  });
});
