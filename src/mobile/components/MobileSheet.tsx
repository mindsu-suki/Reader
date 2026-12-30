import React from 'react';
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
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col justify-end"
      onClick={onClose}
    >
      <div className="absolute inset-0 bg-black/45 transition-opacity" />
      <div
        onClick={(e) => e.stopPropagation()}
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
              className="p-1.5 -mr-1.5 rounded-full opacity-70 active:opacity-100"
              aria-label="关闭"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <div className="flex-1 overflow-y-auto no-scrollbar">{children}</div>
      </div>
    </div>
  );
};
