import { describe, expect, test } from 'bun:test';
import {
  shouldPrefetchNextChapter,
  type NextChapterPrefetchGate,
} from '../src/mobile/reader/horizontalPagination';

function baseGate(overrides: Partial<NextChapterPrefetchGate> = {}): NextChapterPrefetchGate {
  return {
    isScrollMode: false,
    loadingChapter: false,
    loadingNext: false,
    chapterError: null,
    streamNextError: null,
    hasNextChapter: true,
    alreadyHasNext: false,
    measuredChapterIndex: 0,
    activeChapterIndex: 0,
    renderedChapterIndex: 0,
    totalPages: 6,
    pageIndex: 4,
    ...overrides,
  };
}

describe('shouldPrefetchNextChapter (READER-PAGE1-PREMATURE-PREFETCH)', () => {
  test('page 1 of a long chapter never prefetches next chapter even when measured', () => {
    expect(
      shouldPrefetchNextChapter(baseGate({ pageIndex: 0, totalPages: 6 })),
    ).toBe(false);
  });

  test('stale totalPages from previous chapter is ignored until measuredChapterIndex catches up', () => {
    // Switching from a 1-2 page chapter to a long chapter: activeChapterIndex became 1
    // while measuredChapterIndex is still 0 (or -1 before first measurement).
    expect(
      shouldPrefetchNextChapter(
        baseGate({
          activeChapterIndex: 1,
          renderedChapterIndex: 0,
          measuredChapterIndex: 0,
          totalPages: 1,
          pageIndex: 0,
        }),
      ),
    ).toBe(false);
    expect(
      shouldPrefetchNextChapter(
        baseGate({
          activeChapterIndex: 1,
          renderedChapterIndex: 1,
          measuredChapterIndex: -1,
          totalPages: 1,
          pageIndex: 0,
        }),
      ),
    ).toBe(false);
  });

  test('prefetches only in last two pages once measured chapter matches active chapter', () => {
    // totalPages = 6 => last two pages are index 4 (page 5) and 5 (page 6)
    expect(shouldPrefetchNextChapter(baseGate({ pageIndex: 3, totalPages: 6 }))).toBe(false);
    expect(shouldPrefetchNextChapter(baseGate({ pageIndex: 4, totalPages: 6 }))).toBe(true);
    expect(shouldPrefetchNextChapter(baseGate({ pageIndex: 5, totalPages: 6 }))).toBe(true);
  });

  test('single-page chapter prefetches at its only page (last page)', () => {
    expect(
      shouldPrefetchNextChapter(baseGate({ totalPages: 1, pageIndex: 0 })),
    ).toBe(true);
  });

  test('does not prefetch when rendered content chapter differs from activeChapterIndex', () => {
    expect(
      shouldPrefetchNextChapter(
        baseGate({ measuredChapterIndex: 1, activeChapterIndex: 1, renderedChapterIndex: 0, pageIndex: 0, totalPages: 1 }),
      ),
    ).toBe(false);
  });

  test('respects loading, error, scroll mode and duplicate guards', () => {
    expect(shouldPrefetchNextChapter(baseGate({ isScrollMode: true }))).toBe(false);
    expect(shouldPrefetchNextChapter(baseGate({ loadingChapter: true }))).toBe(false);
    expect(shouldPrefetchNextChapter(baseGate({ loadingNext: true }))).toBe(false);
    expect(shouldPrefetchNextChapter(baseGate({ chapterError: '网络超时' }))).toBe(false);
    expect(shouldPrefetchNextChapter(baseGate({ streamNextError: '预取失败' }))).toBe(false);
    expect(shouldPrefetchNextChapter(baseGate({ alreadyHasNext: true }))).toBe(false);
    expect(shouldPrefetchNextChapter(baseGate({ hasNextChapter: false }))).toBe(false);
  });
});
