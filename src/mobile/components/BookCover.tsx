import React from 'react';
import { BookKind } from '../../types/reader';
import { getBookCoverStyle } from '../mobileThemes';

export interface BookCoverProps {
  title: string;
  author?: string;
  kind?: BookKind;
  size?: 'sm' | 'md' | 'lg';
  progressPct?: number;
  className?: string;
}

const KIND_LABELS: Partial<Record<BookKind, string>> = {
  demo: '指南',
  txt: 'TXT',
  epub: 'EPUB',
  online: '在线',
  smarturl: '直连',
  legado: 'Legado',
};

const SIZE_CLASSES: Record<'sm' | 'md' | 'lg', { box: string; title: string; author: string; badge: string }> = {
  sm: {
    box: 'w-14 h-[74px] rounded-md p-1.5',
    title: 'text-[10px] leading-tight line-clamp-2',
    author: 'text-[8px] truncate',
    badge: 'text-[8px] px-1 py-[1px]',
  },
  md: {
    box: 'w-full aspect-[3/4] rounded-lg p-2.5',
    title: 'text-[12px] leading-snug line-clamp-3',
    author: 'text-[10px] truncate',
    badge: 'text-[9px] px-1.5 py-[1px]',
  },
  lg: {
    box: 'w-[78px] h-[104px] rounded-lg p-2',
    title: 'text-[12px] leading-snug line-clamp-3',
    author: 'text-[9px] truncate',
    badge: 'text-[9px] px-1.5 py-[1px]',
  },
};

export const BookCover: React.FC<BookCoverProps> = ({
  title,
  author,
  kind,
  size = 'md',
  progressPct,
  className = '',
}) => {
  const palette = getBookCoverStyle(title);
  const sz = SIZE_CLASSES[size];
  const badge = kind ? KIND_LABELS[kind] : undefined;

  return (
    <div
      className={`relative overflow-hidden flex flex-col justify-between shadow-sm select-none shrink-0 ${sz.box} ${className}`}
      style={{
        background: `linear-gradient(145deg, ${palette.from} 0%, ${palette.to} 100%)`,
        color: '#F7F5F0',
      }}
    >
      {/* Subtle spine crease */}
      <div
        className="absolute left-1.5 top-0 bottom-0 w-[1px] pointer-events-none"
        style={{ backgroundColor: palette.spine }}
      />
      <div
        className="absolute inset-0 pointer-events-none opacity-20"
        style={{
          background:
            'radial-gradient(circle at 85% 15%, rgba(255,255,255,0.45) 0%, transparent 55%)',
        }}
      />

      <div className="relative flex items-start justify-between gap-1 pl-1">
        {badge ? (
          <span
            className={`rounded font-medium tracking-wide uppercase shrink-0 ${sz.badge}`}
            style={{
              backgroundColor: 'rgba(0,0,0,0.28)',
              color: palette.accent,
            }}
          >
            {badge}
          </span>
        ) : (
          <span />
        )}
      </div>

      <div className="relative pl-1 my-auto">
        <div
          className={`font-semibold tracking-wide break-words ${sz.title}`}
          style={{
            fontFamily: "'Noto Serif SC', 'Songti SC', 'STSong', Georgia, serif",
            textShadow: '0 1px 2px rgba(0,0,0,0.35)',
          }}
        >
          {title}
        </div>
      </div>

      <div className="relative pl-1 flex items-center justify-between gap-1">
        <span className={`opacity-75 ${sz.author}`}>{author || '未知'}</span>
      </div>

      {typeof progressPct === 'number' && progressPct > 0 && (
        <div className="absolute left-0 right-0 bottom-0 h-[3px] bg-black/30">
          <div
            className="h-full transition-all"
            style={{
              width: `${Math.max(0, Math.min(100, progressPct))}%`,
              backgroundColor: palette.accent,
            }}
          />
        </div>
      )}
    </div>
  );
};
