import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

export interface MobileSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  maxHeightClass?: string;
  centered?: boolean;
  dialogClassName?: string;
  dialogStyle?: React.CSSProperties;
  surfaceBg: string;
  textColor: string;
  borderColor: string;
  children: React.ReactNode;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function getFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.getClientRects().length > 0,
  );
}

export const MobileSheet: React.FC<MobileSheetProps> = ({
  open,
  onClose,
  title,
  maxHeightClass = 'max-h-[82dvh]',
  centered = false,
  dialogClassName,
  dialogStyle,
  surfaceBg,
  textColor,
  borderColor,
  children,
}) => {
  const backdropPointerDownRef = useRef(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    backdropPointerDownRef.current = false;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusFirst = () => {
      const dialog = dialogRef.current;
      if (!dialog || dialog.contains(document.activeElement)) return;
      const focusables = getFocusableElements(dialog);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        dialog.focus();
      }
    };
    focusFirst();
    const raf = window.requestAnimationFrame(focusFirst);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKeyDown);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus();
      }
    };
  }, [open]);

  const handleDialogKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab') return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusables = getFocusableElements(dialog);
    if (focusables.length === 0) {
      e.preventDefault();
      dialog.focus();
      return;
    }
    const active = document.activeElement as HTMLElement | null;
    const idx = active ? focusables.indexOf(active) : -1;
    if (idx === -1) {
      e.preventDefault();
      focusables[e.shiftKey ? focusables.length - 1 : 0].focus();
      return;
    }
    if (e.shiftKey && idx === 0) {
      e.preventDefault();
      focusables[focusables.length - 1].focus();
    } else if (!e.shiftKey && idx === focusables.length - 1) {
      e.preventDefault();
      focusables[0].focus();
    }
  };

  if (!open) return null;

  return (
    <div
      className={
        centered
          ? 'fixed inset-0 z-50 flex items-center justify-center p-3'
          : 'fixed inset-0 z-50 flex flex-col justify-end'
      }
    >
      <div
        className="absolute inset-0 bg-black/45 transition-opacity touch-none"
        onPointerDown={() => {
          backdropPointerDownRef.current = true;
        }}
        onClick={() => {
          if (backdropPointerDownRef.current) {
            backdropPointerDownRef.current = false;
            onClose();
          }
        }}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
        onPointerDown={() => {
          backdropPointerDownRef.current = false;
        }}
        className={`relative w-full flex flex-col overflow-hidden outline-none ${
          centered
            ? `rounded-xl border shadow-2xl ${maxHeightClass}`
            : `rounded-t-2xl border-t shadow-2xl safe-pb ${maxHeightClass}`
        } ${dialogClassName ?? ''}`}
        style={{
          backgroundColor: surfaceBg,
          color: textColor,
          borderColor,
          animation: centered ? undefined : 'slideUpSheet 220ms cubic-bezier(0.22, 1, 0.36, 1)',
          ...dialogStyle,
        }}
      >
        {!centered && (
          <div className="flex justify-center pt-2.5 pb-1 shrink-0">
            <div
              className="w-9 h-1 rounded-full opacity-35"
              style={{ backgroundColor: textColor }}
            />
          </div>
        )}

        {title && (
          <div
            className={`px-4 border-b flex items-center justify-between shrink-0 ${
              centered ? 'py-2.5' : 'pb-2.5 pt-1'
            }`}
            style={{ borderColor }}
          >
            <span className="font-semibold text-sm">{title}</span>
            <button
              type="button"
              onClick={onClose}
              className="min-w-[40px] min-h-[40px] -mr-2 rounded-full flex items-center justify-center opacity-70 active:opacity-100"
              aria-label="关闭"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain no-scrollbar">{children}</div>
      </div>
    </div>
  );
};
