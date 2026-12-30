import { useEffect, type MutableRefObject, type RefObject } from 'react';
import { useReaderStore } from '../store/useReaderStore';
import { clearTtsHighlight } from './domHelpers';
import { isTtsActive, useTtsStore } from './useTtsStore';

let autoScrollingUntil = 0;

/** Returns true briefly after TTS performs programmatic scrollIntoView so burn-in idle timer isn't reset. */
export function isTtsAutoScrolling(): boolean {
  return Date.now() < autoScrollingUntil;
}

interface Options {
  isScrollMode: boolean;
  /** Current page-turn mode (re-applies highlight when cover/slide <-> none remounts DOM) */
  pageTurnMode: string;
  /** Primary multi-column container (horizontal modes) */
  contentRef: RefObject<HTMLDivElement | null>;
  stride: number;
  pageIndexRef: MutableRefObject<number>;
  /** Ref tracking in-flight horizontal turn animation so follow waits instead of colliding */
  pageTransitionRef?: MutableRefObject<unknown>;
  setPageFromTurn: (updater: (prev: number) => number) => void;
  /** Re-run when the displayed chapter / layout changes */
  displayedChapterIndex: number | undefined;
  totalPages: number;
  /** Layout signature (fontSize/lineHeight/padding/indent/title) to keep active paragraph visible on reflow */
  layoutKey?: string;
}

/**
 * Highlights the paragraph being read and keeps it on screen
 * (smooth scroll in scroll mode, page jump in horizontal modes).
 */
export function useTtsFollow(o: Options): void {
  const active = useTtsStore((s) => isTtsActive(s.status));
  const ttsBookId = useTtsStore((s) => s.bookId);
  const paragraph = useTtsStore((s) => s.paragraphIndex);
  const chapter = useTtsStore((s) => s.chapterIndex);
  const activeBookId = useReaderStore((s) => s.activeBookId);

  const {
    isScrollMode,
    pageTurnMode,
    contentRef,
    stride,
    pageIndexRef,
    pageTransitionRef,
    setPageFromTurn,
    displayedChapterIndex,
    totalPages,
    layoutKey,
  } = o;

  useEffect(() => {
    clearTtsHighlight();
    if (!active || paragraph < 0 || !ttsBookId || ttsBookId !== activeBookId) return;

    let raf = 0;
    let tries = 0;
    const apply = () => {
      const root: ParentNode = isScrollMode ? document : (contentRef.current ?? document);
      const el = root.querySelector<HTMLElement>(
        `p[data-tts-chapter="${chapter}"][data-tts-para="${paragraph}"]`,
      );
      if (!el) {
        // chapter may still be mounting after loadChapter()
        if (tries++ < 30) raf = requestAnimationFrame(apply);
        return;
      }
      clearTtsHighlight();
      el.setAttribute('data-tts-active', 'true');

      if (isScrollMode) {
        // Suppress burn-in activity reset during programmatic TTS smooth scrolling.
        autoScrollingUntil = Date.now() + 900;
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        return;
      }

      // Wait for any in-flight cover/slide turn animation so we don't teleport mid-transition.
      if (pageTransitionRef?.current) {
        if (tries++ < 30) raf = requestAnimationFrame(apply);
        return;
      }

      const container = contentRef.current;
      const first = el.getClientRects()[0];
      if (!container || !first || stride <= 0) return;
      const rel = first.left - container.getBoundingClientRect().left;
      const maxPage = Math.max(0, totalPages - 1);
      const target = Math.min(Math.max(0, Math.floor((rel + 2) / stride)), maxPage);
      if (target !== pageIndexRef.current) setPageFromTurn(() => target);
    };
    apply();
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    active,
    ttsBookId,
    activeBookId,
    paragraph,
    chapter,
    isScrollMode,
    pageTurnMode,
    stride,
    displayedChapterIndex,
    totalPages,
    layoutKey,
  ]);

  useEffect(() => clearTtsHighlight, []);
}
