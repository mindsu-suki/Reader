import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

export interface MobileSheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  maxHeightClass?: string;
  surfaceBg: string;
  textColor: string;
  borderColor: string;
  children: React.ReactNode;
}

export const MobileSheet: React.FC<MobileSheetProps> = ({
  open,
  onClose,
  title,
  maxHeightClass = 'max-h-[82vh]',
  surfaceBg,
  textColor,
  borderColor,
  children,
}) => {
  const backdropPointerDownRef = useRef(false);

  useEffect(() => {
    if (!open) return;
    backdropPointerDownRef.current = false;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end">
      <div
        className="absolute inset-0 bg-black/45 transition-opacity"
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
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onPointerDown={() => {
          backdropPointerDownRef.current = false;
        }}
        className={`relative w-full rounded-t-2xl border-t shadow-2xl flex flex-col overflow-hidden safe-pb ${maxHeightClass}`}
        style={{
          backgroundColor: surfaceBg,
          color: textColor,
          borderColor,
          animation: 'slideUpSheet 220ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      >
        {/* Drag handle indicator */}
        <div className="flex justify-center pt-2.5 pb-1 shrink-0">
          <div
            className="w-9 h-1 rounded-full opacity-35"
            style={{ backgroundColor: textColor }}
          />
        </div>

        {title && (
          <div
            className="px-4 pb-2.5 pt-1 border-b flex items-center justify-between shrink-0"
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

        <div className="flex-1 overflow-y-auto overscroll-contain no-scrollbar">{children}</div>
      </div>
    </div>
  );
};
