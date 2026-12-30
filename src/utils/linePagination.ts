export interface VisualLine {
  top: number;
  bottom: number;
}

export interface PageJumpResult {
  kind: 'scroll' | 'need-next-chapter' | 'need-prev-chapter' | 'noop';
  scrollTop?: number;
}

const TOP_TOLERANCE = 0.6;
// Keep >= 1px breathing room at the bottom edge so descenders & CJK brackets never get grazed
const BOTTOM_INSET = 1.0;

/**
 * Measure all rendered visual text lines inside a single block element (`<p>` or title `<div>`),
 * returned in scroll-content Y coordinates relative to `container.scrollTop === 0`.
 */
export function measureBlockLines(
  block: HTMLElement,
  viewTop: number,
  scrollTop: number,
): VisualLine[] {
  const raw: VisualLine[] = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);

  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (!node.nodeValue || !node.nodeValue.trim()) continue;
    range.selectNodeContents(node);
    const rects = range.getClientRects();
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      if (r.width <= 0.5 || r.height <= 0.5) continue;
      raw.push({
        top: r.top - viewTop + scrollTop,
        bottom: r.bottom - viewTop + scrollTop,
      });
    }
  }
  range.detach?.();

  if (raw.length === 0) return [];
  raw.sort((a, b) => a.top - b.top);

  // Merge inline segments belonging to the same wrapped visual line (e.g. prefix span + CJK + Latin)
  const merged: VisualLine[] = [{ ...raw[0] }];
  for (let i = 1; i < raw.length; i++) {
    const item = raw[i];
    const cur = merged[merged.length - 1];
    const overlap = Math.min(cur.bottom, item.bottom) - Math.max(cur.top, item.top);
    const minH = Math.min(cur.bottom - cur.top, item.bottom - item.top);
    if (overlap > minH * 0.3) {
      cur.top = Math.min(cur.top, item.top);
      cur.bottom = Math.max(cur.bottom, item.bottom);
    } else {
      merged.push({ ...item });
    }
  }
  return merged;
}

interface CollectedLines {
  lines: VisualLine[];
  startsAtDocBeginning: boolean;
  reachesDocEnd: boolean;
}

/**
 * Collect visual lines for blocks intersecting [minY, maxY] in scroll-content coordinates.
 * Uses binary search over vertically ordered `[data-line-block="true"]` elements so it stays O(log N + visible).
 */
export function collectLinesInRange(
  container: HTMLElement,
  minY: number,
  maxY: number,
): CollectedLines {
  const blocks = container.querySelectorAll<HTMLElement>('[data-line-block="true"]');
  const total = blocks.length;
  if (total === 0) {
    return { lines: [], startsAtDocBeginning: true, reachesDocEnd: true };
  }

  const cRect = container.getBoundingClientRect();
  const viewTop = cRect.top + container.clientTop;
  const scrollTop = container.scrollTop;

  const blockBounds = (idx: number) => {
    const r = blocks[idx].getBoundingClientRect();
    return {
      top: r.top - viewTop + scrollTop,
      bottom: r.bottom - viewTop + scrollTop,
    };
  };

  // Binary search for the first block whose bottom >= minY
  let lo = 0;
  let hi = total - 1;
  let firstIdx = total;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const b = blockBounds(mid);
    if (b.bottom >= minY) {
      firstIdx = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  if (firstIdx >= total) {
    return { lines: [], startsAtDocBeginning: false, reachesDocEnd: true };
  }

  // Include one extra block above firstIdx so we know `prevLine` for safe scroll placement
  const startBlock = Math.max(0, firstIdx - 1);
  const lines: VisualLine[] = [];
  let lastBlockMeasured = startBlock;

  for (let i = startBlock; i < total; i++) {
    const b = blockBounds(i);
    if (i > firstIdx && b.top > maxY) {
      break;
    }
    const blockLines = measureBlockLines(blocks[i], viewTop, scrollTop);
    for (let k = 0; k < blockLines.length; k++) {
      lines.push(blockLines[k]);
    }
    lastBlockMeasured = i;
  }

  return {
    lines,
    startsAtDocBeginning: startBlock === 0,
    reachesDocEnd: lastBlockMeasured === total - 1,
  };
}

/**
 * Pure helper: compute ideal `scrollTop` so `lines[idx]` sits cleanly at the top of the viewport,
 * with zero bleed from `lines[idx - 1]` and zero top clipping on `lines[idx]`.
 */
export function computeScrollTopForLine(
  lines: VisualLine[],
  idx: number,
  lineBoxHeight: number,
  clientHeight: number,
  isDocFirstLine: boolean,
): number {
  const target = lines[idx];
  if (isDocFirstLine) {
    // Keep the natural top padding at scrollTop=0 unless the window is too tiny to show line 0 with padding
    if (target.bottom <= clientHeight - BOTTOM_INSET) {
      return 0;
    }
    return Math.max(0, Math.floor(target.top - 1));
  }

  const prev = idx > 0 ? lines[idx - 1] : null;
  const glyphH = Math.max(1, target.bottom - target.top);
  const halfLeading = Math.max(1, Math.min(4, (lineBoxHeight - glyphH) / 2));

  if (!prev) {
    return Math.max(0, Math.floor(target.top - halfLeading));
  }

  const gap = target.top - prev.bottom;
  if (gap <= 0) {
    return Math.max(0, Math.floor(target.top));
  }

  const rawIdeal =
    gap <= halfLeading * 2
      ? (prev.bottom + target.top) / 2
      : target.top - halfLeading;

  const rounded = Math.round(rawIdeal);
  const safeMin = Math.ceil(prev.bottom);
  const safeMax = Math.floor(target.top);

  if (safeMin <= safeMax) {
    return Math.max(0, Math.min(safeMax, Math.max(safeMin, rounded)));
  }
  // Sub-pixel gap between ceil(prev.bottom) and floor(target.top): prefer exact midpoint (no integer snap clash)
  return Math.max(0, Number(((prev.bottom + target.top) / 2).toFixed(2)));
}

/**
 * Pure pagination math for Next Page (下一页).
 * Always places the line IMMEDIATELY AFTER the last completely visible line at the top of the next page.
 */
export function resolvePageDown(params: {
  lines: VisualLine[];
  scrollTop: number;
  clientHeight: number;
  maxScroll: number;
  lineBoxHeight: number;
  startsAtDocBeginning: boolean;
  reachesDocEnd: boolean;
  hasMoreNext: boolean;
}): PageJumpResult {
  const {
    lines,
    scrollTop,
    clientHeight,
    maxScroll,
    lineBoxHeight,
    startsAtDocBeginning,
    reachesDocEnd,
    hasMoreNext,
  } = params;

  if (lines.length === 0) {
    return hasMoreNext ? { kind: 'need-next-chapter' } : { kind: 'noop' };
  }

  const viewTop = scrollTop;
  const viewBottom = scrollTop + clientHeight;

  // Find the last line that is COMPLETELY visible inside [viewTop, viewBottom]
  let lastFullIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.top >= viewTop - TOP_TOLERANCE && l.bottom <= viewBottom - BOTTOM_INSET) {
      lastFullIdx = i;
    }
  }

  let targetIdx = -1;
  if (lastFullIdx !== -1) {
    targetIdx = lastFullIdx + 1;
  } else {
    // Ultra-tiny window (< 1 full line fits) or scrolled mid-line:
    // First locate the currently visible line.
    const curIdx = lines.findIndex((l) => l.bottom > viewTop + 1);
    if (curIdx === -1) {
      targetIdx = lines.length;
    } else {
      const cur = lines[curIdx];
      // If the line is pushed down from viewTop (e.g. by paddingY), align it first so ultra-tiny
      // windows (< glyph height) never skip line 0 on the very first page down.
      if (cur.top > viewTop + 3) {
        const alignDesired = computeScrollTopForLine(
          lines,
          curIdx,
          lineBoxHeight,
          clientHeight,
          startsAtDocBeginning && curIdx === 0,
        );
        if (alignDesired > scrollTop + 0.5) {
          targetIdx = curIdx;
        } else {
          targetIdx = curIdx + 1;
        }
      } else {
        targetIdx = curIdx + 1;
      }
    }
  }

  if (targetIdx >= lines.length) {
    if (reachesDocEnd && hasMoreNext) {
      return { kind: 'need-next-chapter' };
    }
    if (!reachesDocEnd) {
      // Large blank gap beyond the current scan window: advance one viewport instead of jumping to maxScroll
      const step = Math.min(maxScroll, Math.max(scrollTop + clientHeight, scrollTop + lineBoxHeight));
      if (step > scrollTop + 0.5) {
        return { kind: 'scroll', scrollTop: step };
      }
    }
    if (scrollTop < maxScroll - 1) {
      return { kind: 'scroll', scrollTop: maxScroll };
    }
    return { kind: 'noop' };
  }

  const desired = computeScrollTopForLine(
    lines,
    targetIdx,
    lineBoxHeight,
    clientHeight,
    startsAtDocBeginning && targetIdx === 0,
  );
  const clamped = Math.min(maxScroll, Math.max(0, desired));

  if (clamped <= scrollTop + 0.5) {
    if (reachesDocEnd && hasMoreNext) {
      return { kind: 'need-next-chapter' };
    }
    if (scrollTop < maxScroll - 1) {
      return { kind: 'scroll', scrollTop: maxScroll };
    }
    return { kind: 'noop' };
  }

  return { kind: 'scroll', scrollTop: clamped };
}

/**
 * Pure pagination math for Previous Page (上一页).
 * Places the line immediately above the first completely visible line as the last completely visible line
 * of the new page, fitting as many complete preceding lines as possible.
 */
export function resolvePageUp(params: {
  lines: VisualLine[];
  scrollTop: number;
  clientHeight: number;
  lineBoxHeight: number;
  startsAtDocBeginning: boolean;
  hasMorePrev: boolean;
}): PageJumpResult {
  const {
    lines,
    scrollTop,
    clientHeight,
    lineBoxHeight,
    startsAtDocBeginning,
    hasMorePrev,
  } = params;

  if (scrollTop <= 1) {
    return hasMorePrev ? { kind: 'need-prev-chapter' } : { kind: 'noop' };
  }

  if (lines.length === 0) {
    return { kind: 'scroll', scrollTop: 0 };
  }

  const viewTop = scrollTop;
  const viewBottom = scrollTop + clientHeight;

  let firstFullIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.top >= viewTop - TOP_TOLERANCE && l.bottom <= viewBottom - BOTTOM_INSET) {
      firstFullIdx = i;
      break;
    }
  }

  let targetLastIdx = -1;
  if (firstFullIdx !== -1) {
    targetLastIdx = firstFullIdx - 1;
  } else {
    const firstVisIdx = lines.findIndex((l) => l.bottom > viewTop + 1);
    if (firstVisIdx === -1) {
      targetLastIdx = lines.length - 1;
    } else if (lines[firstVisIdx].top < viewTop - 1) {
      // Current top line is clipped at the top: bring it fully into view
      targetLastIdx = firstVisIdx;
    } else {
      targetLastIdx = firstVisIdx - 1;
    }
  }

  if (targetLastIdx < 0) {
    if (startsAtDocBeginning && hasMorePrev && scrollTop <= lineBoxHeight * 1.5) {
      return { kind: 'need-prev-chapter' };
    }
    if (!startsAtDocBeginning) {
      // Large blank gap above scan window: step upward one viewport instead of jumping to top (0)
      return { kind: 'scroll', scrollTop: Math.max(0, scrollTop - Math.max(clientHeight, lineBoxHeight)) };
    }
    return { kind: 'scroll', scrollTop: 0 };
  }

  // Scan backwards from targetLastIdx to find the earliest start line that still keeps targetLastIdx fully visible
  let bestStart = targetLastIdx;
  for (let j = targetLastIdx; j >= 0; j--) {
    const candS = computeScrollTopForLine(
      lines,
      j,
      lineBoxHeight,
      clientHeight,
      startsAtDocBeginning && j === 0,
    );
    if (lines[targetLastIdx].bottom <= candS + clientHeight - BOTTOM_INSET) {
      bestStart = j;
    } else {
      break;
    }
  }

  let nextScroll = computeScrollTopForLine(
    lines,
    bestStart,
    lineBoxHeight,
    clientHeight,
    startsAtDocBeginning && bestStart === 0,
  );

  // Ensure guaranteed upward progress so Page Up can never stall
  if (nextScroll >= scrollTop - 0.5) {
    if (bestStart > 0) {
      nextScroll = computeScrollTopForLine(
        lines,
        bestStart - 1,
        lineBoxHeight,
        clientHeight,
        startsAtDocBeginning && bestStart - 1 === 0,
      );
    } else {
      nextScroll = 0;
    }
  }

  return { kind: 'scroll', scrollTop: Math.max(0, nextScroll) };
}

/**
 * Compute bottom clip inset (in px) to hide any partially sliced bottom line in small windows.
 * Returns 0 if no line is clipped at the bottom or if fewer than 1 complete line fits.
 */
export function resolveBottomClipInset(
  lines: VisualLine[],
  scrollTop: number,
  clientHeight: number,
): number {
  if (lines.length === 0 || clientHeight <= 0) return 0;

  const viewTop = scrollTop;
  const viewBottom = scrollTop + clientHeight;

  let lastFull: VisualLine | null = null;
  let clippedBottom: VisualLine | null = null;

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.top >= viewTop - TOP_TOLERANCE && l.bottom <= viewBottom - BOTTOM_INSET) {
      lastFull = l;
    } else if (l.top < viewBottom - TOP_TOLERANCE && l.bottom > viewBottom - BOTTOM_INSET) {
      if (!clippedBottom) clippedBottom = l;
    }
  }

  if (!lastFull || !clippedBottom) return 0;

  const lastBottomInView = lastFull.bottom - scrollTop;
  const clippedTopInView = clippedBottom.top - scrollTop;

  const cutY =
    clippedTopInView >= lastBottomInView
      ? Math.floor((lastBottomInView + clippedTopInView) / 2)
      : Math.floor(clippedTopInView);

  const inset = Math.ceil(clientHeight - cutY);
  if (inset <= 0 || inset >= clientHeight) return 0;
  return inset;
}

/**
 * DOM entry point: calculate Next Page target for `container`.
 */
export function computeContainerPageDown(
  container: HTMLElement,
  lineBoxHeight: number,
  hasMoreNext: boolean,
): PageJumpResult {
  const scrollTop = container.scrollTop;
  const clientHeight = container.clientHeight;
  const maxScroll = Math.max(0, container.scrollHeight - clientHeight);
  const { lines, startsAtDocBeginning, reachesDocEnd } = collectLinesInRange(
    container,
    Math.max(0, scrollTop - lineBoxHeight * 3),
    scrollTop + clientHeight + lineBoxHeight * 6,
  );
  return resolvePageDown({
    lines,
    scrollTop,
    clientHeight,
    maxScroll,
    lineBoxHeight,
    startsAtDocBeginning,
    reachesDocEnd,
    hasMoreNext,
  });
}

/**
 * DOM entry point: calculate Previous Page target for `container`.
 */
export function computeContainerPageUp(
  container: HTMLElement,
  lineBoxHeight: number,
  hasMorePrev: boolean,
): PageJumpResult {
  const scrollTop = container.scrollTop;
  const clientHeight = container.clientHeight;
  const { lines, startsAtDocBeginning } = collectLinesInRange(
    container,
    Math.max(0, scrollTop - clientHeight - lineBoxHeight * 6),
    scrollTop + clientHeight + lineBoxHeight * 2,
  );
  return resolvePageUp({
    lines,
    scrollTop,
    clientHeight,
    lineBoxHeight,
    startsAtDocBeginning,
    hasMorePrev,
  });
}

/**
 * DOM entry point: compute clean bottom clip inset for `container` so half-sliced lines never show.
 */
export function computeContainerBottomClip(
  container: HTMLElement,
  lineBoxHeight: number,
): number {
  const scrollTop = container.scrollTop;
  const clientHeight = container.clientHeight;
  if (clientHeight <= 0) return 0;
  const { lines } = collectLinesInRange(
    container,
    Math.max(0, scrollTop - lineBoxHeight),
    scrollTop + clientHeight + lineBoxHeight * 2,
  );
  return resolveBottomClipInset(lines, scrollTop, clientHeight);
}

/**
 * Pure helper: snap an arbitrary restored `scrollTop` (e.g. from saved `scrollRatio`) to the nearest
 * clean visual line top so the top line is never sliced in half after reopening or jumping to a bookmark.
 */
export function resolveSnapToLineTop(params: {
  lines: VisualLine[];
  scrollTop: number;
  clientHeight: number;
  maxScroll: number;
  lineBoxHeight: number;
  startsAtDocBeginning: boolean;
}): number {
  const { lines, scrollTop, clientHeight, maxScroll, lineBoxHeight, startsAtDocBeginning } = params;
  if (lines.length === 0 || scrollTop <= 1) return 0;

  const idx = lines.findIndex((l) => l.bottom > scrollTop + 1);
  if (idx === -1) return Math.min(maxScroll, scrollTop);

  // If the line is already cleanly inside viewport from the top, keep it aligned neatly
  const snapped = computeScrollTopForLine(
    lines,
    idx,
    lineBoxHeight,
    clientHeight,
    startsAtDocBeginning && idx === 0,
  );
  return Math.min(maxScroll, Math.max(0, snapped));
}

/**
 * DOM entry point: snap restored scroll position to a clean whole-line boundary.
 */
export function computeContainerSnapToLine(
  container: HTMLElement,
  lineBoxHeight: number,
): number {
  const scrollTop = container.scrollTop;
  const clientHeight = container.clientHeight;
  const maxScroll = Math.max(0, container.scrollHeight - clientHeight);
  if (scrollTop <= 1) return 0;
  const { lines, startsAtDocBeginning } = collectLinesInRange(
    container,
    Math.max(0, scrollTop - lineBoxHeight * 3),
    scrollTop + clientHeight + lineBoxHeight * 2,
  );
  return resolveSnapToLineTop({
    lines,
    scrollTop,
    clientHeight,
    maxScroll,
    lineBoxHeight,
    startsAtDocBeginning,
  });
}

/**
 * Pure helper: count effective readable characters in text, stripping optional comment prefix and whitespace.
 */
export function countEffectiveChars(text: string, prefix?: string): number {
  let body = text;
  if (prefix && body.startsWith(prefix)) {
    body = body.slice(prefix.length);
  }
  return body.replace(/\s+/g, '').length;
}

/**
 * Measure exact visible character count & fully visible line count inside the current viewport.
 * Excludes partially clipped lines and comment prefix spans (`data-line-prefix="true"`).
 */
export function measureVisiblePageMetrics(
  container: HTMLElement,
  lineBoxHeight: number,
  prefix?: string,
): { visibleChars: number; visibleLines: number } {
  const blocks = container.querySelectorAll<HTMLElement>('[data-line-block="true"]');
  const total = blocks.length;
  const clientHeight = container.clientHeight;
  if (total === 0 || clientHeight <= 0) {
    return { visibleChars: 0, visibleLines: 0 };
  }

  const scrollTop = container.scrollTop;
  const viewTop = container.getBoundingClientRect().top + container.clientTop;
  const visMin = scrollTop - TOP_TOLERANCE;
  const visMax = scrollTop + clientHeight - BOTTOM_INSET;

  // Binary search for the first block whose bottom >= scrollTop
  const getBlockBounds = (idx: number) => {
    const r = blocks[idx].getBoundingClientRect();
    return {
      top: r.top - viewTop + scrollTop,
      bottom: r.bottom - viewTop + scrollTop,
    };
  };

  let lo = 0;
  let hi = total - 1;
  let firstIdx = total;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (getBlockBounds(mid).bottom >= scrollTop - lineBoxHeight) {
      firstIdx = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  if (firstIdx >= total) {
    return { visibleChars: 0, visibleLines: 0 };
  }

  let visibleLines = 0;
  let visibleChars = 0;
  const range = document.createRange();

  const charCenterY = (node: Text, index: number): number => {
    range.setStart(node, index);
    range.setEnd(node, index + 1);
    const rect = range.getBoundingClientRect();
    return (rect.top + rect.bottom) / 2 - viewTop + scrollTop;
  };

  for (let i = firstIdx; i < total; i++) {
    const block = blocks[i];
    const bounds = getBlockBounds(i);
    if (bounds.top > scrollTop + clientHeight + lineBoxHeight) {
      break;
    }

    const blockLines = measureBlockLines(block, viewTop, scrollTop);
    const fullLines = blockLines.filter((l) => l.top >= visMin && l.bottom <= visMax);
    if (fullLines.length === 0) {
      continue;
    }

    visibleLines += fullLines.length;
    const bandTop = fullLines[0].top - TOP_TOLERANCE;
    const bandBottom = fullLines[fullLines.length - 1].bottom + TOP_TOLERANCE;

    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    let firstTextSeen = false;
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const parentEl = node.parentElement;
      if (parentEl?.closest('[data-line-prefix="true"]')) {
        continue;
      }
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
        const rTop = r.top - viewTop + scrollTop;
        const rBot = r.bottom - viewTop + scrollTop;
        if (rTop >= bandTop && rBot <= bandBottom) {
          anyInside = true;
        } else {
          allInside = false;
        }
      }

      if (!anyInside) continue;
      if (allInside) {
        visibleChars += countEffectiveChars(sliceText);
        continue;
      }

      // Binary search start index whose char center Y >= bandTop
      let sLo = startOffset;
      let sHi = raw.length;
      while (sLo < sHi) {
        const mid = (sLo + sHi) >> 1;
        if (charCenterY(textNode, mid) < bandTop) {
          sLo = mid + 1;
        } else {
          sHi = mid;
        }
      }

      // Binary search end index (exclusive) whose char center Y > bandBottom
      let eLo = sLo;
      let eHi = raw.length;
      while (eLo < eHi) {
        const mid = (eLo + eHi) >> 1;
        if (charCenterY(textNode, mid) <= bandBottom) {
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
  return { visibleChars, visibleLines };
}
