import { describe, expect, test } from 'bun:test';
import {
  eventToHotkeyString,
  formatHotkeyLabel,
  isValidGlobalHotkey,
  matchesHotkey,
  normalizeHotkeyString,
} from '../src/utils/hotkeys';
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
    // Plain 'w' and CapsLock 'W'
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

    // Chinese IME active -> e.key === 'Process', e.code === 'KeyS'
    expect(
      matchesHotkey(
        { key: 'Process', code: 'KeyS', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false },
        'S',
      ),
    ).toBe(true);

    // Modifiers must NOT falsely trigger bare W or S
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

    // F11 toggle toolbar
    expect(
      matchesHotkey(
        { key: 'F11', code: 'F11', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false },
        'F11',
      ),
    ).toBe(true);

    // Alt+H global shortcut formatting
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

    expect(normalizeHotkeyString('ctrl + shift + t')).toBe('Ctrl+Shift+T');
    expect(formatHotkeyLabel('ArrowLeft')).toBe('←');
    expect(formatHotkeyLabel('Alt+H')).toBe('Alt+H');
  });
});

describe('linePagination utility', () => {
  // Simulate 10 lines with 13px fontSize, 1.65 lineHeight (~21.45px line box, ~17px glyph height)
  // Top padding = 10px, paragraph gap of 6px after line 3
  const lines: VisualLine[] = [
    { top: 12, bottom: 29 },   // line 0
    { top: 33.5, bottom: 50.5 }, // line 1
    { top: 55, bottom: 72 },   // line 2
    { top: 76.5, bottom: 93.5 }, // line 3 (end of para 1)
    { top: 104, bottom: 121 }, // line 4 (start of para 2, +6px gap)
    { top: 125.5, bottom: 142.5 }, // line 5
    { top: 147, bottom: 164 }, // line 6
    { top: 168.5, bottom: 185.5 }, // line 7
    { top: 190, bottom: 207 }, // line 8
    { top: 211.5, bottom: 228.5 }, // line 9
  ];
  const lineBoxH = 21.45;
  const maxScroll = 240;

  test('small 64px window clips half-sliced line 2 and pageDown lands cleanly on line 2', () => {
    const clientHeight = 64;
    // At scrollTop = 0: line 0 (12..29) & line 1 (33.5..50.5) are fully visible; line 2 (55..72) is clipped!
    const clip0 = resolveBottomClipInset(lines, 0, clientHeight);
    expect(clip0).toBeGreaterThan(0);
    // Cut point (clientHeight - clip0) must lie strictly between line 1 bottom (50.5) and line 2 top (55)
    const cutY0 = clientHeight - clip0;
    expect(cutY0).toBeGreaterThanOrEqual(50.5);
    expect(cutY0).toBeLessThanOrEqual(55);

    // Press S (pageDown): must land on line 2 (the exact line after last fully visible line 1!)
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
    // Line 1 completely above viewport; Line 2 completely inside viewport from top!
    expect(s1).toBeGreaterThanOrEqual(lines[1].bottom);
    expect(s1).toBeLessThanOrEqual(lines[2].top);

    // At s1 (~53): line 2 (55..72), line 3 (76.5..93.5) fit (93.5 <= 53+64=117),
    // line 4 (104..121) is clipped at bottom (121 > 117)!
    const clip1 = resolveBottomClipInset(lines, s1, clientHeight);
    const cutY1 = clientHeight - clip1;
    expect(cutY1).toBeGreaterThanOrEqual(lines[3].bottom - s1);
    expect(cutY1).toBeLessThanOrEqual(lines[4].top - s1);

    // Press S again: must land cleanly on line 4 (start of para 2) without wasting paragraph gap!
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
    // Breathing room above line 4 should be compact (<= 4px), not 10px of paragraph gap
    expect(lines[4].top - s2).toBeLessThanOrEqual(4);

    // Now press W (pageUp) from s2: line 3 MUST be the exact last fully visible line,
    // fitting as many complete preceding lines as possible (lines 1, 2, 3 all fit cleanly in 64px!)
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

    // Pressing S again from u1 returns directly to line 4 (s2)!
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

    // Press W again from u1: returns cleanly to scrollTop = 0!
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

  test('ultra-tiny window (< 1 full line height) never blanks screen and still advances', () => {
    const tinyHeight = 20;
    // Line 0 is 12..29 (height 17 <= 20, pushed down by 12px padding)
    expect(resolveBottomClipInset(lines, 0, tinyHeight)).toBe(0);

    // First pageDown aligns line 0 cleanly so it is readable instead of skipping it
    const d1 = resolvePageDown({
      lines,
      scrollTop: 0,
      clientHeight: tinyHeight,
      maxScroll,
      lineBoxHeight: lineBoxH,
      startsAtDocBeginning: true,
      reachesDocEnd: true,
      hasMoreNext: false,
    });
    expect(d1.kind).toBe('scroll');
    expect(d1.scrollTop!).toBeGreaterThan(0);
    expect(d1.scrollTop!).toBeLessThanOrEqual(lines[0].top);

    // Next pageDown advances cleanly to line 1
    const d2 = resolvePageDown({
      lines,
      scrollTop: d1.scrollTop!,
      clientHeight: tinyHeight,
      maxScroll,
      lineBoxHeight: lineBoxH,
      startsAtDocBeginning: true,
      reachesDocEnd: true,
      hasMoreNext: false,
    });
    expect(d2.kind).toBe('scroll');
    expect(d2.scrollTop!).toBeGreaterThanOrEqual(lines[0].bottom);
    expect(d2.scrollTop!).toBeLessThanOrEqual(lines[1].top);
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
    // Mid-line scrollTop = 62 slices line 2 (55..72) in half; snap must align cleanly to line 2 top!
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
