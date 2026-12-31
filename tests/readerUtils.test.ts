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
  countEffectiveChars,
  resolveBottomClipInset,
  resolvePageDown,
  resolvePageUp,
  resolveSnapToLineTop,
  VisualLine,
} from '../src/utils/linePagination';
import { computeAutoPageSchedule, describeAutoReadMode } from '../src/utils/autoRead';
import {
  parseInlineMarkdown,
  parseMarkdownBlocks,
  stripStreamingThinkTags,
} from '../src/utils/markdown';
import {
  computeColumnGeometry,
  computeTotalPages,
  pageIndexToRatio,
  ratioToPageIndex,
  resolveSwipeCommit,
  stripLeadingParagraphSpaces,
} from '../src/mobile/reader/horizontalPagination';
import {
  computeBookProgressPct,
  getBookCoverStyle,
  getMobileTheme,
  MOBILE_READING_THEMES,
} from '../src/mobile/mobileThemes';
import {
  AI_PROVIDER_PRESETS,
  computeMemoryProgress,
  findCitationMatchParagraphIndices,
  formatTokenCount,
  isAiConfigured,
  isLocalAiBaseUrl,
  isScrollNearBottom,
  resolveAiMemoryModel,
  shouldTriggerAutoMemory,
} from '../src/utils/aiHelpers';
import {
  MOBILE_FONT_PRESETS,
  extractCustomFontId,
  getMobileFontDisplayName,
  resolveDesktopPadding,
  resolveMobileFontCss,
  resolveMobileFontWeight,
  resolveMobilePadding,
  toCustomFontSetting,
} from '../src/mobile/mobileFonts';
import {
  BURN_IN_PRESETS,
  computeChromeShiftOffset,
  computeContentShiftOffset,
  computeEffectiveDimOpacity,
  computeIdleHintOffset,
  describeBurnInProtection,
  getBurnInPresetPatch,
  NORMALIZED_ORBIT,
} from '../src/utils/burnInProtection';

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

  test('countEffectiveChars strips comment prefix and whitespace', () => {
    expect(countEffectiveChars('// 你好 世界 \n\t！', '// ')).toBe(5);
    expect(countEffectiveChars('* hello  world', '* ')).toBe(10);
    expect(countEffectiveChars('# 章节一', '# ')).toBe(3);
    expect(countEffectiveChars('   \n\t  ')).toBe(0);
    expect(countEffectiveChars('正文内容', '// ')).toBe(4);
  });
});

describe('autoRead utility', () => {
  test('fixed mode uses autoPageInterval directly with safe bounds', () => {
    const sched = computeAutoPageSchedule(
      { ...DEFAULT_SETTINGS, autoPageMode: 'fixed', autoPageInterval: 5.5 },
      { visibleChars: 200, visibleLines: 10 },
    );
    expect(sched.mode).toBe('fixed');
    expect(sched.intervalSec).toBe(5.5);
    expect(sched.intervalMs).toBe(5500);
    expect(sched.clamped).toBe(false);
    expect(describeAutoReadMode({ ...DEFAULT_SETTINGS, autoPageMode: 'fixed', autoPageInterval: 5.5 })).toContain('5.5');
  });

  test('chars mode calculates reading duration with extraPause and clamps to min/max', () => {
    const base = {
      ...DEFAULT_SETTINGS,
      autoPageMode: 'chars' as const,
      autoPageCharsPerMin: 600, // 10 chars/sec
      autoPageExtraPause: 1.0,
      autoPageMinInterval: 2.0,
      autoPageMaxInterval: 20.0,
    };
    const normal = computeAutoPageSchedule(base, { visibleChars: 100, visibleLines: 5 });
    expect(normal.intervalSec).toBe(11);
    expect(normal.intervalMs).toBe(11000);
    expect(normal.clamped).toBe(false);

    const tooShort = computeAutoPageSchedule(base, { visibleChars: 5, visibleLines: 1 });
    expect(tooShort.intervalSec).toBe(2);
    expect(tooShort.clamped).toBe(true);

    const tooLong = computeAutoPageSchedule(base, { visibleChars: 1000, visibleLines: 30 });
    expect(tooLong.intervalSec).toBe(20);
    expect(tooLong.clamped).toBe(true);

    const emptyPage = computeAutoPageSchedule(base, { visibleChars: 0, visibleLines: 0 });
    expect(emptyPage.intervalSec).toBe(2);
    expect(emptyPage.summary).toContain('空白页');
  });

  test('lines mode calculates duration from fully visible lines and guards NaN / inverted bounds', () => {
    const sched = computeAutoPageSchedule(
      {
        ...DEFAULT_SETTINGS,
        autoPageMode: 'lines',
        autoPageSecPerLine: 1.5,
        autoPageExtraPause: 0.5,
        autoPageMinInterval: 10,
        autoPageMaxInterval: 4, // inverted; safeMax clamps up to safeMin
      },
      { visibleChars: 0, visibleLines: 4 },
    );
    expect(sched.intervalSec).toBe(10);
    expect(sched.clamped).toBe(true);

    const nanGuard = computeAutoPageSchedule(
      {
        autoPageMode: 'chars',
        autoPageInterval: Number.NaN,
        autoPageCharsPerMin: Number.NaN,
        autoPageSecPerLine: Number.NaN,
        autoPageMinInterval: Number.NaN,
        autoPageMaxInterval: Number.POSITIVE_INFINITY,
        autoPageExtraPause: Number.NaN,
      },
      { visibleChars: 450, visibleLines: 10 },
    );
    // defaults: 450 cpm -> 60s + 0.5s extraPause, clamped to default max 45s
    expect(nanGuard.intervalSec).toBe(45);
    expect(Number.isFinite(nanGuard.intervalMs)).toBe(true);
    expect(describeAutoReadMode({ ...DEFAULT_SETTINGS, autoPageMode: 'lines', autoPageSecPerLine: 1.2 })).toContain('按行数');
  });
});

describe('mobile horizontalPagination & themes', () => {
  test('computeColumnGeometry and computeTotalPages calculate exact multi-column stride', () => {
    const geo = computeColumnGeometry(390, 20);
    expect(geo).toEqual({ stride: 390, columnWidth: 350, columnGap: 40, padLeft: 20, padRight: 20 });

    const asym = computeColumnGeometry(390, 8, 32);
    expect(asym).toEqual({ stride: 390, columnWidth: 350, columnGap: 40, padLeft: 8, padRight: 32 });
    expect(asym.columnWidth + asym.columnGap).toBe(asym.stride);

    const zeroLeft = computeColumnGeometry(390, 0, 24);
    expect(zeroLeft).toEqual({ stride: 390, columnWidth: 366, columnGap: 24, padLeft: 0, padRight: 24 });

    // Clamps extreme margins proportionally so columnWidth never drops below 120px
    const cramped = computeColumnGeometry(200, 60, 60);
    expect(cramped.columnWidth).toBeGreaterThanOrEqual(120);
    expect(cramped.columnWidth + cramped.columnGap).toBe(cramped.stride);

    expect(computeTotalPages(350, 40, 390)).toBe(1);
    expect(computeTotalPages(740, 40, 390)).toBe(2);
    expect(computeTotalPages(1130, 40, 390, 820)).toBe(3);
    // Sentinel takes precedence over bloated scrollWidth so trailing margin never creates a blank page
    expect(computeTotalPages(1130, 40, 390, 740)).toBe(2);
    expect(computeTotalPages(740, 40, 390, 800)).toBe(3);
    expect(computeTotalPages(0, 0, 390)).toBe(1);
  });

  test('ratioToPageIndex and pageIndexToRatio map chapter boundaries accurately', () => {
    expect(ratioToPageIndex(0, 5)).toBe(0);
    expect(ratioToPageIndex(0.5, 5)).toBe(2);
    expect(ratioToPageIndex(1, 5)).toBe(4);
    expect(ratioToPageIndex(0.9995, 5)).toBe(4);
    expect(ratioToPageIndex(Number.NaN, 5)).toBe(0);

    expect(pageIndexToRatio(0, 5)).toBe(0);
    expect(pageIndexToRatio(2, 5)).toBe(0.5);
    expect(pageIndexToRatio(4, 5)).toBe(1);
    expect(pageIndexToRatio(0, 1)).toBe(0);
  });

  test('resolveSwipeCommit handles page turns, velocity flicks, and chapter boundaries', () => {
    expect(
      resolveSwipeCommit({
        dragX: -90,
        velocityX: -0.1,
        viewportWidth: 390,
        pageIndex: 0,
        totalPages: 3,
        hasPrevChapter: true,
        hasNextChapter: true,
      }),
    ).toBe('next-page');

    expect(
      resolveSwipeCommit({
        dragX: -25,
        velocityX: -0.5,
        viewportWidth: 390,
        pageIndex: 2,
        totalPages: 3,
        hasPrevChapter: true,
        hasNextChapter: true,
      }),
    ).toBe('snap-back');

    expect(
      resolveSwipeCommit({
        dragX: -60,
        velocityX: -0.5,
        viewportWidth: 390,
        pageIndex: 2,
        totalPages: 3,
        hasPrevChapter: true,
        hasNextChapter: true,
      }),
    ).toBe('next-chapter');

    expect(
      resolveSwipeCommit({
        dragX: 20,
        velocityX: 0.5,
        viewportWidth: 390,
        pageIndex: 0,
        totalPages: 3,
        hasPrevChapter: true,
        hasNextChapter: true,
      }),
    ).toBe('snap-back');

    expect(
      resolveSwipeCommit({
        dragX: -25,
        velocityX: -0.5,
        viewportWidth: 390,
        pageIndex: 1,
        totalPages: 3,
        hasPrevChapter: true,
        hasNextChapter: true,
      }),
    ).toBe('next-page');

    expect(
      resolveSwipeCommit({
        dragX: 90,
        velocityX: 0.2,
        viewportWidth: 390,
        pageIndex: 0,
        totalPages: 3,
        hasPrevChapter: true,
        hasNextChapter: true,
      }),
    ).toBe('prev-chapter');

    expect(
      resolveSwipeCommit({
        dragX: 90,
        velocityX: 0.2,
        viewportWidth: 390,
        pageIndex: 0,
        totalPages: 3,
        hasPrevChapter: false,
        hasNextChapter: true,
      }),
    ).toBe('snap-back');

    expect(
      resolveSwipeCommit({
        dragX: -12,
        velocityX: -0.05,
        viewportWidth: 390,
        pageIndex: 1,
        totalPages: 3,
        hasPrevChapter: true,
        hasNextChapter: true,
      }),
    ).toBe('snap-back');
  });

  test('getMobileTheme and getBookCoverStyle are deterministic with safe fallback', () => {
    expect(MOBILE_READING_THEMES.length).toBe(6);
    expect(getMobileTheme('paper-green').name).toBe('豆沙护眼');
    expect(getMobileTheme('non-existent').id).toBe('paper-warm');
    expect(getBookCoverStyle('诡秘之主')).toEqual(getBookCoverStyle('诡秘之主'));
  });

  test('computeBookProgressPct keeps reader and bookshelf progress consistent', () => {
    expect(computeBookProgressPct({ totalChapters: 0, currentChapter: 0, scrollRatio: 0 })).toEqual({
      pct: 0,
      barPct: 0,
      started: false,
      safeChapter: 0,
    });
    // 1-chapter book just opened stays 0%
    expect(computeBookProgressPct({ totalChapters: 1, currentChapter: 0, scrollRatio: 0 }).pct).toBe(0);
    // BUG-014: last chapter page 1 (ratio 0) uses monotonic formula instead of jumping to 100%
    expect(computeBookProgressPct({ totalChapters: 3, currentChapter: 2, scrollRatio: 0 })).toEqual({
      pct: 67,
      barPct: 67,
      started: true,
      safeChapter: 2,
    });
    // Last chapter ratio 0 -> 0.2 is monotonically non-decreasing (67% -> 73%)
    expect(computeBookProgressPct({ totalChapters: 3, currentChapter: 2, scrollRatio: 0.1 }).pct).toBe(70);
    expect(computeBookProgressPct({ totalChapters: 3, currentChapter: 2, scrollRatio: 0.2 })).toEqual({
      pct: 73,
      barPct: 73,
      started: true,
      safeChapter: 2,
    });
    // Started long book never shows 0% bar width when started
    expect(computeBookProgressPct({ totalChapters: 1000, currentChapter: 0, scrollRatio: 0.05 })).toEqual({
      pct: 1,
      barPct: 1,
      started: true,
      safeChapter: 0,
    });
    // Negative / out-of-range chapter index clamped safely
    expect(computeBookProgressPct({ totalChapters: 3, currentChapter: 99, scrollRatio: Number.NaN }).safeChapter).toBe(2);
    expect(computeBookProgressPct({ totalChapters: 3, currentChapter: -5, scrollRatio: 0 }).safeChapter).toBe(0);
  });

  test('stripLeadingParagraphSpaces removes stray Unicode indents cleanly', () => {
    expect(stripLeadingParagraphSpaces('\u3000\u3000第一章 开头')).toBe('第一章 开头');
    expect(stripLeadingParagraphSpaces('\u00A0\u2003\u200B\uFEFF  正文内容  ')).toBe('正文内容  ');
    expect(stripLeadingParagraphSpaces('没有前导空格')).toBe('没有前导空格');
  });
});

describe('aiHelpers utility', () => {
  test('presets contain zero hardcoded keys and cover standard providers', () => {
    expect(AI_PROVIDER_PRESETS.length).toBeGreaterThanOrEqual(7);
    const ollama = AI_PROVIDER_PRESETS.find((p) => p.id === 'ollama');
    expect(ollama?.requiresKey).toBe(false);
    expect(AI_PROVIDER_PRESETS.every((p) => !/sk-|ghp_|github_pat_|AIza/.test(p.baseUrl))).toBe(true);
  });

  test('isLocalAiBaseUrl detects loopback/private LAN hosts with or without scheme', () => {
    expect(isLocalAiBaseUrl('http://127.0.0.1:11434/v1')).toBe(true);
    expect(isLocalAiBaseUrl('localhost:11434/v1')).toBe(true);
    expect(isLocalAiBaseUrl('192.168.1.50:8080/v1')).toBe(true);
    expect(isLocalAiBaseUrl('http://10.0.0.5/v1')).toBe(true);
    expect(isLocalAiBaseUrl('http://172.16.0.2/v1')).toBe(true);
    expect(isLocalAiBaseUrl('http://172.32.0.2/v1')).toBe(false);
    expect(isLocalAiBaseUrl('https://api.deepseek.com/v1')).toBe(false);
    expect(isLocalAiBaseUrl('api.example.com/v1')).toBe(false);
    expect(isLocalAiBaseUrl('')).toBe(false);
  });

  test('isAiConfigured allows empty key for local Ollama and requires key for cloud', () => {
    expect(
      isAiConfigured({
        aiBaseUrl: 'http://127.0.0.1:11434/v1',
        aiApiKey: '',
        aiModel: 'qwen2.5:7b',
      }),
    ).toBe(true);
    expect(
      isAiConfigured({
        aiBaseUrl: 'https://api.deepseek.com/v1',
        aiApiKey: '',
        aiModel: 'deepseek-chat',
      }),
    ).toBe(false);
    expect(
      isAiConfigured({
        aiBaseUrl: 'https://api.deepseek.com/v1',
        aiApiKey: 'test-placeholder-only',
        aiModel: 'deepseek-chat',
      }),
    ).toBe(true);
    expect(
      isAiConfigured({
        aiBaseUrl: 'https://api.deepseek.com/v1',
        aiApiKey: 'test-placeholder-only',
        aiModel: '   ',
      }),
    ).toBe(false);
  });

  test('resolveAiMemoryModel falls back to main model when blank', () => {
    expect(resolveAiMemoryModel({ aiModel: 'main-m', aiMemoryModel: 'small-m' })).toBe('small-m');
    expect(resolveAiMemoryModel({ aiModel: 'main-m', aiMemoryModel: '   ' })).toBe('main-m');
  });

  test('shouldTriggerAutoMemory enforces direction, dwell, enabled, configured, dedup and inFlight', () => {
    const base = {
      enabled: true,
      configured: true,
      dwellMs: 10000,
      fromChapter: 2,
      toChapter: 3,
      alreadyMemorized: false,
      inFlight: false,
    };
    expect(shouldTriggerAutoMemory(base)).toBe(true);
    expect(shouldTriggerAutoMemory({ ...base, enabled: false })).toBe(false);
    expect(shouldTriggerAutoMemory({ ...base, configured: false })).toBe(false);
    expect(shouldTriggerAutoMemory({ ...base, dwellMs: 7999 })).toBe(false);
    expect(shouldTriggerAutoMemory({ ...base, dwellMs: 8000 })).toBe(true);
    expect(shouldTriggerAutoMemory({ ...base, toChapter: 1 })).toBe(false); // backward
    expect(shouldTriggerAutoMemory({ ...base, toChapter: 4 })).toBe(false); // jump skip
    expect(shouldTriggerAutoMemory({ ...base, alreadyMemorized: true })).toBe(false);
    expect(shouldTriggerAutoMemory({ ...base, inFlight: true })).toBe(false);
  });

  test('formatTokenCount formats integers, thousands, and millions cleanly', () => {
    expect(formatTokenCount(0)).toBe('0');
    expect(formatTokenCount(850)).toBe('850');
    expect(formatTokenCount(1000)).toBe('1.0k');
    expect(formatTokenCount(12400)).toBe('12.4k');
    expect(formatTokenCount(12500)).toBe('12.5k');
    expect(formatTokenCount(1500000)).toBe('1.5M');
    expect(formatTokenCount(-5)).toBe('0');
    expect(formatTokenCount(Number.NaN)).toBe('0');
  });

  test('computeMemoryProgress enforces anti-spoiler scope 0..=currentChapter', () => {
    expect(computeMemoryProgress(4, [0, 2, 4, 7, 9])).toEqual({
      totalToDate: 5,
      memorizedToDate: 3,
      missingChapters: [1, 3],
      pct: 60,
    });
    expect(computeMemoryProgress(0, [0])).toEqual({
      totalToDate: 1,
      memorizedToDate: 1,
      missingChapters: [],
      pct: 100,
    });
    expect(computeMemoryProgress(2, [])).toEqual({
      totalToDate: 3,
      memorizedToDate: 0,
      missingChapters: [0, 1, 2],
      pct: 0,
    });
  });
});

describe('burnInProtection utility', () => {
  test('NORMALIZED_ORBIT has 16 distinct points with exact zero mean', () => {
    expect(NORMALIZED_ORBIT.length).toBe(16);
    const unique = new Set(NORMALIZED_ORBIT.map(([x, y]) => `${x},${y}`));
    expect(unique.size).toBe(16);

    const sumX = NORMALIZED_ORBIT.reduce((acc, [x]) => acc + x, 0);
    const sumY = NORMALIZED_ORBIT.reduce((acc, [, y]) => acc + y, 0);
    expect(sumX).toBe(0);
    expect(sumY).toBe(0);
  });

  test('DEFAULT_SETTINGS enables mobile burn-in protection with balanced preset', () => {
    expect(DEFAULT_SETTINGS.mobileBurnInEnabled).toBe(true);
    expect(DEFAULT_SETTINGS.mobileBurnInPreset).toBe('balanced');
    expect(DEFAULT_SETTINGS.mobileBurnInImmersive).toBe(true);
    expect(DEFAULT_SETTINGS.mobileBurnInPixelShift).toBe(true);
    expect(DEFAULT_SETTINGS.mobileBurnInIdleDimEnabled).toBe(true);
  });

  test('computeContentShiftOffset clamps strictly, avoids -0, and cycles cleanly over 16 steps', () => {
    expect(computeContentShiftOffset(0, 4, 16, 6)).toEqual({ x: 0, y: 0 });
    expect(computeContentShiftOffset(-3, 4, 16, 6)).toEqual({ x: 0, y: 0 });
    expect(computeContentShiftOffset(Number.NaN, 4, 16, 6)).toEqual({ x: 0, y: 0 });
    expect(computeContentShiftOffset(1, 0, 16, 6)).toEqual({ x: 0, y: 0 });

    for (let step = 1; step <= 16; step++) {
      const off = computeContentShiftOffset(step, 8, 5, 3);
      expect(Math.abs(off.x)).toBeLessThanOrEqual(5);
      expect(Math.abs(off.y)).toBeLessThanOrEqual(3);
      expect(Object.is(off.x, -0)).toBe(false);
      expect(Object.is(off.y, -0)).toBe(false);
      expect(computeContentShiftOffset(step + 16, 8, 5, 3)).toEqual(off);
    }
  });

  test('computeChromeShiftOffset uses independent phase and respects maxX/maxY', () => {
    expect(computeChromeShiftOffset(0, 4)).toEqual({ x: 0, y: 0 });

    let differed = false;
    for (let step = 1; step <= 16; step++) {
      const chrome = computeChromeShiftOffset(step, 4, 6, 2);
      const content = computeContentShiftOffset(step, 4, 16, 6);
      expect(Math.abs(chrome.x)).toBeLessThanOrEqual(6);
      expect(Math.abs(chrome.y)).toBeLessThanOrEqual(2);
      expect(Object.is(chrome.x, -0)).toBe(false);
      expect(Object.is(chrome.y, -0)).toBe(false);
      if (chrome.x !== content.x || chrome.y !== content.y) {
        differed = true;
      }
    }
    expect(differed).toBe(true);
    expect(computeIdleHintOffset(0)).toEqual({ x: 0, y: 0 });
    expect(Math.abs(computeIdleHintOffset(2, 20, 40).x)).toBeLessThanOrEqual(20);
    expect(Math.abs(computeIdleHintOffset(4, 20, 40).y)).toBeLessThanOrEqual(40);
  });

  test('getBurnInPresetPatch returns expected configs for gentle, balanced, and strong', () => {
    expect(BURN_IN_PRESETS.map((p) => p.id)).toEqual(['gentle', 'balanced', 'strong']);

    const gentle = getBurnInPresetPatch('gentle');
    expect(gentle.mobileBurnInPreset).toBe('gentle');
    expect(gentle.mobileBurnInShiftAmplitudePx).toBe(2);
    expect(gentle.mobileBurnInImmersive).toBe(false);
    expect(gentle.mobileBurnInIdleMinutes).toBe(5);

    const balanced = getBurnInPresetPatch('balanced');
    expect(balanced.mobileBurnInPreset).toBe('balanced');
    expect(balanced.mobileBurnInShiftAmplitudePx).toBe(4);
    expect(balanced.mobileBurnInImmersive).toBe(true);
    expect(balanced.mobileBurnInDimChrome).toBe(true);
    expect(balanced.mobileBurnInHideStatusBar).toBe(false);

    const strong = getBurnInPresetPatch('strong');
    expect(strong.mobileBurnInPreset).toBe('strong');
    expect(strong.mobileBurnInShiftAmplitudePx).toBe(6);
    expect(strong.mobileBurnInHideStatusBar).toBe(true);
    expect(strong.mobileBurnInOledSoftContrast).toBe(true);
    expect(strong.mobileBurnInIdleMinutes).toBe(2);
  });

  test('computeEffectiveDimOpacity preserves base brightness formula and clamps safely', () => {
    expect(
      computeEffectiveDimOpacity({ brightness: 1, softContrast: false, isDarkTheme: true }),
    ).toBe(0);
    expect(
      computeEffectiveDimOpacity({ brightness: 0.5, softContrast: false, isDarkTheme: false }),
    ).toBeCloseTo(0.36, 6);
    expect(
      computeEffectiveDimOpacity({ brightness: 0.1, softContrast: false, isDarkTheme: false }),
    ).toBeCloseTo(0.65 * 0.72, 6);
    expect(
      computeEffectiveDimOpacity({ brightness: 1, softContrast: true, isDarkTheme: true }),
    ).toBeCloseTo(0.1, 6);
    expect(
      computeEffectiveDimOpacity({ brightness: 1, softContrast: true, isDarkTheme: false }),
    ).toBeCloseTo(0.14, 6);
    expect(
      computeEffectiveDimOpacity({ brightness: 0.35, softContrast: true, isDarkTheme: false }),
    ).toBeLessThanOrEqual(0.86);
    expect(
      computeEffectiveDimOpacity({ brightness: Number.NaN, softContrast: false, isDarkTheme: true }),
    ).toBe(0);
  });

  test('describeBurnInProtection summarizes disabled, presets, and custom modes accurately', () => {
    expect(
      describeBurnInProtection({ ...DEFAULT_SETTINGS, mobileBurnInEnabled: false }),
    ).toBe('已关闭');
    expect(describeBurnInProtection(DEFAULT_SETTINGS)).toBe('标准 · ±4px 微移 · 3 分钟降亮');
    expect(
      describeBurnInProtection({
        ...DEFAULT_SETTINGS,
        mobileBurnInPreset: 'custom',
        mobileBurnInPixelShift: false,
        mobileBurnInIdleDimEnabled: false,
        mobileBurnInHideStatusBar: true,
      }),
    ).toBe('自定义 · 隐藏状态栏');
  });
});

describe('markdown utility', () => {
  test('stripStreamingThinkTags removes closed and unclosed think blocks safely', () => {
    expect(stripStreamingThinkTags('<think>思考中</think>\n**结论**')).toBe('**结论**');
    expect(stripStreamingThinkTags('前缀<THINK>a<think>b</think>c</think>后缀')).toBe('前缀后缀');
    expect(stripStreamingThinkTags('已输出内容<think>正在推理未闭合')).toBe('已输出内容');
    expect(stripStreamingThinkTags('<think>仍在思考')).toBe('');
  });

  test('parseMarkdownBlocks handles headings, lists, blockquotes, tables, hr, and unclosed code fences', () => {
    const md = [
      '# 标题一',
      '普通第一行',
      '普通第二行',
      '---',
      '- 项目 A',
      '- 项目 B',
      '1. 第一步',
      '2. 第二步',
      '> 引用内容',
      '| 人物 | 状态 |',
      '| --- | --- |',
      '| 林凡 | 筑基 |',
      '```ts',
      'const x = 1;',
    ].join('\n');

    const blocks = parseMarkdownBlocks(md);
    expect(blocks[0]).toEqual({ type: 'heading', level: 1, text: '标题一' });
    expect(blocks[1]).toEqual({ type: 'paragraph', text: '普通第一行\n普通第二行' });
    expect(blocks[2]).toEqual({ type: 'hr' });
    expect(blocks[3]).toEqual({ type: 'list', ordered: false, items: ['项目 A', '项目 B'] });
    expect(blocks[4]).toEqual({ type: 'list', ordered: true, items: ['第一步', '第二步'] });
    expect(blocks[5]).toEqual({ type: 'blockquote', lines: ['引用内容'] });
    expect(blocks[6]).toEqual({
      type: 'table',
      headers: ['人物', '状态'],
      rows: [['林凡', '筑基']],
    });
    expect(blocks[7]).toEqual({ type: 'code', lang: 'ts', code: 'const x = 1;' });
  });

  test('parseInlineMarkdown supports emphasis, code, strike, and blocks unsafe link schemes', () => {
    const nodes = parseInlineMarkdown(
      '**加粗** *斜体* ~~删除~~ `code` [官网](https://example.com) [恶意](javascript:alert(1))',
    );
    expect(nodes).toContainEqual({ type: 'bold', children: [{ type: 'text', text: '加粗' }] });
    expect(nodes).toContainEqual({ type: 'italic', children: [{ type: 'text', text: '斜体' }] });
    expect(nodes).toContainEqual({ type: 'strike', children: [{ type: 'text', text: '删除' }] });
    expect(nodes).toContainEqual({ type: 'code', text: 'code' });
    expect(nodes).toContainEqual({
      type: 'link',
      text: '官网',
      url: 'https://example.com',
    });
    expect(nodes).toContainEqual({ type: 'text', text: '[恶意](javascript:alert(1))' });
  });
});

describe('AI chat scroll pin, citation matching & mobile fonts/margins', () => {
  test('isScrollNearBottom distinguishes bottom-pinned vs scrolled-up states', () => {
    expect(isScrollNearBottom({ scrollTop: 500, clientHeight: 500, scrollHeight: 1000 })).toBe(true);
    expect(isScrollNearBottom({ scrollTop: 452, clientHeight: 500, scrollHeight: 1000 })).toBe(true);
    expect(isScrollNearBottom({ scrollTop: 451, clientHeight: 500, scrollHeight: 1000 })).toBe(false);
    expect(isScrollNearBottom({ scrollTop: 0, clientHeight: 600, scrollHeight: 400 })).toBe(true);
    expect(isScrollNearBottom({ scrollTop: Number.NaN, clientHeight: 500, scrollHeight: 1000 })).toBe(true);
  });

  test('findCitationMatchParagraphIndices locates exact, multi-paragraph, truncated, and fuzzy passages', () => {
    const paras = [
      '清晨的薄雾笼罩着青云山脉，石阶上落满松针。',
      '林凡握紧袖中那枚温热的古玉，耳畔再次响起师尊临终前的嘱托。',
      '“切记，在突破筑基之前，绝不可在众人面前显露玉佩异象。”',
      '他深吸一口气，推开演武场沉重的木门，径直走向测试石碑。',
    ];

    expect(findCitationMatchParagraphIndices(paras, '林凡握紧袖中那枚温热的古玉')).toEqual([1]);
    expect(
      findCitationMatchParagraphIndices(
        paras,
        '…握紧袖中那枚温热的古玉，耳畔再次响起师尊临终前的嘱托。\n“切记，在突破筑基之前，绝不可在众人面前显露玉佩异象。”…',
      ),
    ).toEqual([1, 2]);
    expect(findCitationMatchParagraphIndices(paras, '完全不存在的一段文字')).toEqual([]);
    expect(findCitationMatchParagraphIndices([], '林凡')).toEqual([]);
  });

  test('resolveMobilePadding and resolveDesktopPadding preserve legacy fallback and support asymmetric margins', () => {
    expect(
      resolveMobilePadding({
        mobilePaddingX: 28,
        mobilePaddingLeft: null,
        mobilePaddingRight: null,
      }),
    ).toEqual({ left: 28, right: 28 });

    expect(
      resolveMobilePadding({
        mobilePaddingX: 20,
        mobilePaddingLeft: 6,
        mobilePaddingRight: 36,
      }),
    ).toEqual({ left: 6, right: 36 });

    expect(
      resolveMobilePadding({
        mobilePaddingX: 20,
        mobilePaddingLeft: -5,
        mobilePaddingRight: 99,
      }),
    ).toEqual({ left: 0, right: 48 });

    expect(
      resolveDesktopPadding({
        paddingX: 18,
        paddingLeft: undefined,
        paddingRight: 4,
      }),
    ).toEqual({ left: 18, right: 4 });
  });

  test('mobile font presets, custom font identifiers, and font weight resolve safely', () => {
    expect(MOBILE_FONT_PRESETS.length).toBeGreaterThanOrEqual(5);
    expect(resolveMobileFontCss('serif')).toContain('Noto Serif SC');
    expect(resolveMobileFontCss('kaiti')).toContain('LXGW WenKai');
    expect(resolveMobileFontCss('unknown-id')).toBe(resolveMobileFontCss('serif'));

    const customKey = toCustomFontSetting('font-1a2b3c4d');
    expect(extractCustomFontId(customKey)).toBe('font-1a2b3c4d');
    expect(extractCustomFontId('custom:../evil')).toBeNull();
    expect(resolveMobileFontCss(customKey)).toContain('ReaderCustom_font-1a2b3c4d');

    expect(
      getMobileFontDisplayName(customKey, [
        {
          id: 'font-1a2b3c4d',
          name: '霞鹜文楷',
          filename: 'font-1a2b3c4d.ttf',
          sizeBytes: 123456,
          addedAt: '2026-12-30T00:00:00Z',
        },
      ]),
    ).toBe('霞鹜文楷');

    expect(resolveMobileFontWeight(300)).toBe(300);
    expect(resolveMobileFontWeight(500)).toBe(500);
    expect(resolveMobileFontWeight(700)).toBe(400);
  });
});
