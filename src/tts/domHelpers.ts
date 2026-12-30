/**
 * Find the first paragraph visibly starting (or prominently visible) inside the reader viewport.
 * Uses the actual `[data-tts-viewport]` container bounds rather than hardcoded pixel insets so
 * notched screens, hide-chrome OLED mode, and multi-column pagination all match accurately.
 */
export function getFirstVisibleParagraph(): { chapterIndex: number; paragraphIndex: number } | null {
  const viewport = document.querySelector<HTMLElement>('[data-tts-viewport="true"]');
  const bounds = viewport
    ? viewport.getBoundingClientRect()
    : {
        left: 0,
        top: 0,
        right: window.innerWidth,
        bottom: window.innerHeight,
      };
  const root: ParentNode = viewport ?? document;
  const nodes = root.querySelectorAll<HTMLElement>('p[data-tts-para]');

  let fallback: { chapterIndex: number; paragraphIndex: number } | null = null;
  for (const el of Array.from(nodes)) {
    if (el.closest('[data-tts-dup="true"]')) continue;
    const rects = Array.from(el.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
    if (rects.length === 0) continue;

    const first = rects[0];
    const chapterIndex = Number(el.dataset.ttsChapter);
    const paragraphIndex = Number(el.dataset.ttsPara);
    if (!Number.isFinite(chapterIndex) || !Number.isFinite(paragraphIndex)) continue;

    // Prefer a paragraph whose FIRST line is inside the visible viewport so we don't jump backward
    // to a paragraph that started on the previous page/above the top fold.
    const firstInView =
      first.right > bounds.left + 2 &&
      first.left < bounds.right - 2 &&
      first.bottom > bounds.top + 2 &&
      first.top < bounds.bottom - 2;
    if (firstInView) {
      return { chapterIndex, paragraphIndex };
    }

    if (!fallback) {
      const anyInView = rects.some(
        (r) =>
          r.right > bounds.left + 2 &&
          r.left < bounds.right - 2 &&
          r.bottom > bounds.top + 2 &&
          r.top < bounds.bottom - 2,
      );
      if (anyInView) {
        fallback = { chapterIndex, paragraphIndex };
      }
    }
  }
  return fallback;
}

export function clearTtsHighlight(): void {
  document
    .querySelectorAll<HTMLElement>('[data-tts-active]')
    .forEach((el) => el.removeAttribute('data-tts-active'));
}
