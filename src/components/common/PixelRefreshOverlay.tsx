import React, { useEffect, useMemo, useRef, useState } from 'react';
import { computeIdleHintOffset } from '../../utils/burnInProtection';

export interface PixelRefreshOverlayProps {
  open: boolean;
  durationSec?: number;
  onClose: (completed?: boolean) => void;
}

export const PixelRefreshOverlay: React.FC<PixelRefreshOverlayProps> = ({
  open,
  durationSec = 30,
  onClose,
}) => {
  const safeDuration = Math.max(5, Math.min(180, Math.round(durationSec)));
  const [remainingSec, setRemainingSec] = useState(safeDuration);
  const [hintTick, setHintTick] = useState(0);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    setRemainingSec(safeDuration);
    setHintTick(0);

    const endAt = Date.now() + safeDuration * 1000;
    const tickTimer = setInterval(() => {
      const left = Math.max(0, Math.ceil((endAt - Date.now()) / 1000));
      setRemainingSec(left);
      if (left <= 0) {
        clearInterval(tickTimer);
        onCloseRef.current(true);
      }
    }, 250);

    const driftTimer = setInterval(() => {
      setHintTick((prev) => prev + 1);
    }, 4000);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      clearInterval(tickTimer);
      clearInterval(driftTimer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, safeDuration]);

  const hintShift = useMemo(() => computeIdleHintOffset(hintTick, 20, 32), [hintTick]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="OLED 像素养护"
      onPointerDown={(e) => {
        e.stopPropagation();
      }}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current(false);
      }}
      className="fixed inset-0 z-[80] flex items-center justify-center select-none cursor-pointer"
      style={{
        backgroundColor: '#050506',
        backgroundImage:
          'linear-gradient(125deg, #050506 0%, #1d1012 18%, #101d15 36%, #0f1522 54%, #1f1b12 72%, #17171c 88%, #050506 100%)',
        backgroundSize: '320% 320%',
        animation: 'oledSweep 9s linear infinite',
      }}
    >
      <div
        className="pointer-events-none px-4 py-2 rounded-full border text-[12px] tracking-wide"
        style={{
          color: 'rgba(210, 214, 222, 0.72)',
          backgroundColor: 'rgba(0, 0, 0, 0.42)',
          borderColor: 'rgba(255, 255, 255, 0.12)',
          transform: `translate3d(${hintShift.x}px, ${hintShift.y}px, 0)`,
          transition: 'transform 1600ms ease-in-out',
        }}
      >
        OLED 像素养护中 · {remainingSec}s · 轻触退出
      </div>
    </div>
  );
};
