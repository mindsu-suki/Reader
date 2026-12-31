import { useEffect, useRef } from 'react';
import type { RefObject } from 'react';

/**
 * Shared non-embedded modal dialog focus management:
 * 1. On open: focus first visible focusable control inside dialog (unless inner autoFocus already did).
 * 2. While open: Tab / Shift+Tab cycles strictly within dialog, never escapes to background.
 * 3. On close/unmount: restore focus to the trigger element (if still in document).
 */
export function useDialogFocusTrap<T extends HTMLElement = HTMLDivElement>(
  active: boolean,
): RefObject<T | null> {
  const dialogRef = useRef<T | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const wasActiveRef = useRef(false);

  // Capture trigger before commit-phase autoFocus moves focus into the dialog.
  if (active !== wasActiveRef.current) {
    wasActiveRef.current = active;
    if (active) {
      prevFocusRef.current = document.activeElement as HTMLElement | null;
    }
  }

  useEffect(() => {
    if (!active) return;
    const root = dialogRef.current;
    if (!root) return;

    let prevFocus = prevFocusRef.current;
    if (!prevFocus || !prevFocus.isConnected || root.contains(prevFocus)) {
      const current = document.activeElement as HTMLElement | null;
      if (current && !root.contains(current)) prevFocus = current;
    }

    const getFocusable = () =>
      Array.from(
        root.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.getClientRects().length > 0);

    if (!root.contains(document.activeElement)) {
      const first = getFocusable()[0] || root;
      if (first === root && !root.hasAttribute('tabindex')) {
        root.setAttribute('tabindex', '-1');
      }
      first.focus();
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const items = getFocusable();
      if (!items.length) {
        e.preventDefault();
        if (!root.hasAttribute('tabindex')) root.setAttribute('tabindex', '-1');
        root.focus();
        return;
      }
      const firstEl = items[0];
      const lastEl = items[items.length - 1];
      const activeEl = document.activeElement;
      const activeInside = Boolean(activeEl && root.contains(activeEl));
      if (
        e.shiftKey &&
        (activeEl === firstEl || activeEl === root || !activeInside)
      ) {
        e.preventDefault();
        lastEl.focus();
      } else if (
        !e.shiftKey &&
        (activeEl === lastEl || activeEl === root || !activeInside)
      ) {
        e.preventDefault();
        firstEl.focus();
      }
    };

    // Capture phase on document prevents inner stopPropagation handlers from breaking the trap.
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      if (prevFocus && typeof prevFocus.focus === 'function' && prevFocus.isConnected) {
        prevFocus.focus();
      }
    };
  }, [active]);

  return dialogRef;
}
