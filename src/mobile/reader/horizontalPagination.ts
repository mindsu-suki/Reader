import { countEffectiveChars } from '../../utils/linePagination';

export function stripLeadingParagraphSpaces(text: string): string {
  return text.replace(/^[\s\u00A0\u2000-\u200B\u202F\u205F\u3000\uFEFF]+/, '');
}

export interface ColumnGeometry {
  stride: number;
  columnWidth: number;
  columnGap: number;
  padLeft: number;
  padRight: number;
}

export function computeColumnGeometry(
  viewportWidth: number,
  paddingLeft: number,
  paddingRight?: number,
): ColumnGeometry {
  const safeW = Number.isFinite(viewportWidth) ? Math.floor(viewportWidth) : 360;
  const stride = Math.max(160, safeW);
  const maxTotalPad = Math.max(0, stride - 120);
  const rawLeft = Number.isFinite(paddingLeft) ? Math.max(0, Math.round(paddingLeft)) : 20;
  const rawRight =
    paddingRight !== undefined
      ? Number.isFinite(paddingRight)
        ? Math.max(0, Math.round(paddingRight))
        : rawLeft
      : rawLeft;

  let padLeft = rawLeft;
  let padRight = rawRight;
  const totalRaw = padLeft + padRight;
  if (totalRaw > maxTotalPad && totalRaw > 0) {
    const scale = maxTotalPad / totalRaw;
    padLeft = Math.floor(padLeft * scale);
    padRight = Math.max(0, maxTotalPad - padLeft);
  }

  const columnGap = padLeft + padRight;
  const columnWidth = Math.max(120, stride - columnGap);
  return { stride, columnWidth, columnGap, padLeft, padRight };
}

export function computeTotalPages(
  scrollWidth: number,
  columnGap: number,
  stride: number,
  sentinelOffsetLeft?: number,
): number {
  const safeStride = Math.max(1, stride);
  if (typeof sentinelOffsetLeft === 'number' && Number.isFinite(sentinelOffsetLeft) && sentinelOffsetLeft >= 0) {
    const bySentinel = Math.floor((sentinelOffsetLeft + 1) / safeStride) + 1;
    return Math.max(1, bySentinel);
  }
  const safeScroll = Number.isFinite(scrollWidth) ? Math.max(0, scrollWidth) : 0;
  const safeGap = Number.isFinite(columnGap) ? Math.max(0, columnGap) : 0;
  return Math.max(1, Math.round((safeScroll + safeGap) / safeStride));
}

export function ratioToPageIndex(ratio: number, totalPages: number): number {
  const total = Math.max(1, Math.floor(totalPages));
  if (total === 1) return 0;
  if (!Number.isFinite(ratio) || ratio <= 0) return 0;
  if (ratio >= 0.999) return total - 1;
  return Math.max(0, Math.min(total - 1, Math.round(ratio * (total - 1))));
}

export function pageIndexToRatio(pageIndex: number, totalPages: number): number {
  const total = Math.max(1, Math.floor(totalPages));
  if (total <= 1) return 0;
  const idx = Number.isFinite(pageIndex) ? Math.max(0, Math.min(total - 1, Math.floor(pageIndex))) : 0;
  return Number((idx / (total - 1)).toFixed(4));
}

export type SwipeCommitAction =
  | 'next-page'
  | 'prev-page'
  | 'next-chapter'
  | 'prev-chapter'
  | 'snap-back';

export function resolveSwipeCommit(params: {
  dragX: number;
  velocityX: number;
  viewportWidth: number;
  pageIndex: number;
  totalPages: number;
  hasPrevChapter: boolean;
  hasNextChapter: boolean;
}): SwipeCommitAction {
  const { dragX, velocityX, viewportWidth, pageIndex, totalPages, hasPrevChapter, hasNextChapter } = params;
  const safeW = Math.max(1, viewportWidth);
  const distThreshold = safeW * 0.18;
  const velThreshold = 0.35;
  const chapterDistThreshold = Math.max(48, safeW * 0.1);

  const goNext = dragX < -distThreshold || (velocityX < -velThreshold && dragX < -18);
  const goPrev = dragX > distThreshold || (velocityX > velThreshold && dragX > 18);

  if (goNext) {
    if (pageIndex < totalPages - 1) return 'next-page';
    return hasNextChapter && -dragX >= chapterDistThreshold ? 'next-chapter' : 'snap-back';
  }
  if (goPrev) {
    if (pageIndex > 0) return 'prev-page';
    return hasPrevChapter && dragX >= chapterDistThreshold ? 'prev-chapter' : 'snap-back';
  }
  return 'snap-back';
}

/**
 * Measure effective readable characters and distinct visual line count currently visible
 * inside a CSS multi-column horizontal reader viewport.
 */
export function measureCurrentColumnMetrics(
  contentEl: HTMLElement,
  viewportRect: DOMRect,
  prefix?: string,
): { visibleChars: number; visibleLines: number } {
  const blocks = contentEl.querySelectorAll<HTMLElement>('[data-line-block="true"]');
  if (blocks.length === 0 || viewportRect.width <= 0 || viewportRect.height <= 0) {
    return { visibleChars: 0, visibleLines: 0 };
  }

  const colLeft = viewportRect.left - 2;
  const colRight = viewportRect.right + 2;
  const colTop = viewportRect.top - 2;
  const colBottom = viewportRect.bottom + 2;

  const range = document.createRange();
  let visibleChars = 0;
  const lineBands: { top: number; bottom: number }[] = [];

  const mergeBand = (top: number, bottom: number) => {
    for (let i = 0; i < lineBands.length; i++) {
      const b = lineBands[i];
      const overlap = Math.min(b.bottom, bottom) - Math.max(b.top, top);
      const minH = Math.min(b.bottom - b.top, bottom - top);
      if (minH > 0 && overlap > minH * 0.35) {
        b.top = Math.min(b.top, top);
        b.bottom = Math.max(b.bottom, bottom);
        return;
      }
    }
    lineBands.push({ top, bottom });
  };

  const getCharPosition = (textNode: Text, idx: number): -1 | 0 | 1 | null => {
    range.setStart(textNode, idx);
    range.setEnd(textNode, idx + 1);
    const r = range.getBoundingClientRect();
    if (r.width <= 0.2 && r.height <= 0.2) return null;
    const cx = (r.left + r.right) / 2;
    const cy = (r.top + r.bottom) / 2;
    if (cx < colLeft) return -1;
    if (cx > colRight) return 1;
    if (cy < colTop) return -1;
    if (cy > colBottom) return 1;
    return 0;
  };

  // Return -1 if char lies before current column viewport, 0 if inside, 1 if after
  const classifyChar = (textNode: Text, idx: number): -1 | 0 | 1 => {
    const direct = getCharPosition(textNode, idx);
    if (direct !== null) return direct;
    const len = textNode.nodeValue?.length ?? 0;
    const maxOffset = Math.max(idx, len - 1 - idx);
    for (let offset = 1; offset <= maxOffset; offset++) {
      if (idx + offset < len) {
        const right = getCharPosition(textNode, idx + offset);
        if (right !== null) return right;
      }
      if (idx - offset >= 0) {
        const left = getCharPosition(textNode, idx - offset);
        if (left !== null) return left;
      }
    }
    return 0;
  };

  for (let bIdx = 0; bIdx < blocks.length; bIdx++) {
    const block = blocks[bIdx];
    const bRect = block.getBoundingClientRect();
    // Skip blocks wholly left or right of the active column
    if (bRect.right < colLeft || bRect.left > colRight) continue;

    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let firstTextSeen = false;
    let node: Node | null;
    while ((node = walker.nextNode())) {
      if (node.parentElement?.closest('[data-line-prefix="true"]')) continue;
      const textNode = node as Text;
      const raw = textNode.nodeValue ?? '';
      if (!raw) continue;

      let startOffset = 0;
      if (!firstTextSeen) {
        firstTextSeen = true;
        if (prefix && raw.startsWith(prefix)) {
          startOffset = prefix.length;
        }
      }
      if (startOffset >= raw.length) continue;
      const sliceText = raw.slice(startOffset);
      if (!sliceText.trim()) continue;

      range.setStart(textNode, startOffset);
      range.setEnd(textNode, raw.length);
      const rects = range.getClientRects();
      if (rects.length === 0) continue;

      let allInside = true;
      let anyInside = false;
      for (let rIdx = 0; rIdx < rects.length; rIdx++) {
        const r = rects[rIdx];
        if (r.width <= 0.5 || r.height <= 0.5) continue;
        const cx = (r.left + r.right) / 2;
        const cy = (r.top + r.bottom) / 2;
        const inside = cx >= colLeft && cx <= colRight && cy >= colTop && cy <= colBottom;
        if (inside) {
          anyInside = true;
          mergeBand(r.top, r.bottom);
        } else {
          allInside = false;
        }
      }

      if (!anyInside) continue;
      if (allInside) {
        visibleChars += countEffectiveChars(sliceText);
        continue;
      }

      // Binary search start index >= 0
      let sLo = startOffset;
      let sHi = raw.length;
      while (sLo < sHi) {
        const mid = (sLo + sHi) >> 1;
        if (classifyChar(textNode, mid) < 0) {
          sLo = mid + 1;
        } else {
          sHi = mid;
        }
      }

      // Binary search end index (exclusive) > 0
      let eLo = sLo;
      let eHi = raw.length;
      while (eLo < eHi) {
        const mid = (eLo + eHi) >> 1;
        if (classifyChar(textNode, mid) <= 0) {
          eLo = mid + 1;
        } else {
          eHi = mid;
        }
      }

      if (eLo > sLo) {
        visibleChars += countEffectiveChars(raw.slice(sLo, eLo));
      }
    }
  }

  range.detach?.();
  return { visibleChars, visibleLines: lineBands.length };
}

export interface NextChapterPrefetchGate {
  isScrollMode: boolean;
  loadingChapter: boolean;
  loadingNext: boolean;
  chapterError: string | null;
  streamNextError: string | null;
  hasNextChapter: boolean;
  alreadyHasNext: boolean;
  /** Chapter index whose layout produced totalPages; -1 before first measurement. */
  measuredChapterIndex: number;
  activeChapterIndex: number;
  /** Chapter index of the currently rendered content, if known. */
  renderedChapterIndex?: number | null;
  totalPages: number;
  pageIndex: number;
}

/**
 * Prefetch only after layout measurement belongs to activeChapterIndex and the
 * reader has reached the last 2 pages. Prevents page 1 of a new chapter from
 * prefetching with the previous chapter's stale totalPages.
 */
export function shouldPrefetchNextChapter(gate: NextChapterPrefetchGate): boolean {
  if (
    gate.isScrollMode ||
    gate.loadingChapter ||
    gate.loadingNext ||
    gate.chapterError
  ) {
    return false;
  }
  if (gate.measuredChapterIndex !== gate.activeChapterIndex) return false;
  if (
    gate.renderedChapterIndex !== undefined &&
    gate.renderedChapterIndex !== null &&
    gate.renderedChapterIndex !== gate.activeChapterIndex
  ) {
    return false;
  }
  if (!gate.hasNextChapter || gate.totalPages <= 0) return false;
  if (gate.pageIndex < gate.totalPages - 2) return false;
  if (gate.alreadyHasNext || gate.streamNextError) return false;
  return true;
}
