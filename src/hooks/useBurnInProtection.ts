import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  computeChromeShiftOffset,
  computeContentShiftOffset,
  computeIdleHintOffset,
  PixelShiftOffset,
} from '../utils/burnInProtection';

export interface UseBurnInProtectionOptions {
  enabled: boolean;
  pixelShiftEnabled: boolean;
  shiftIntervalSec: number;
  shiftAmplitudePx: number;
  maxContentPadX: number;
  maxContentPadY: number;
  idleDimEnabled: boolean;
  idleMinutes: number;
  paused: boolean;
  autoReadActive: boolean;
  keepScreenOn: boolean;
}

export interface BurnInProtectionState {
  shiftStep: number;
  contentShift: PixelShiftOffset;
  chromeShift: PixelShiftOffset;
  isIdleDimmed: boolean;
  idleHintShift: PixelShiftOffset;
  shouldHoldWakeLock: boolean;
  recordActivity: () => void;
  bumpShiftOnPageTurn: () => void;
}

const PAGE_TURN_SHIFT_THROTTLE_MS = 15_000;
const IDLE_HINT_DRIFT_INTERVAL_MS = 20_000;

function clampNum(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

export function useBurnInProtection(options: UseBurnInProtectionOptions): BurnInProtectionState {
  const {
    enabled,
    pixelShiftEnabled,
    shiftIntervalSec,
    shiftAmplitudePx,
    maxContentPadX,
    maxContentPadY,
    idleDimEnabled,
    idleMinutes,
    paused,
    autoReadActive,
    keepScreenOn,
  } = options;

  const [shiftStep, setShiftStep] = useState(0);
  const [isIdleDimmed, setIsIdleDimmed] = useState(false);
  const [idleHintTick, setIdleHintTick] = useState(0);

  const lastActivityRef = useRef<number>(Date.now());
  const lastPageTurnShiftAtRef = useRef<number>(0);
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const shiftActive = enabled && pixelShiftEnabled;
  const idleActive = enabled && idleDimEnabled;
  const safeIntervalMs = Math.round(clampNum(shiftIntervalSec, 15, 300, 60) * 1000);
  const safeIdleMs = Math.round(clampNum(idleMinutes, 1, 30, 3) * 60_000);
  const safeAmp = clampNum(shiftAmplitudePx, 1, 8, 4);

  const clearIdleTimer = useCallback(() => {
    if (idleTimerRef.current !== null) {
      clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
  }, []);

  const scheduleIdleTimer = useCallback(() => {
    clearIdleTimer();
    if (!idleActive || paused || autoReadActive || isIdleDimmed) return;
    const elapsed = Date.now() - lastActivityRef.current;
    const remaining = Math.max(100, safeIdleMs - elapsed);
    idleTimerRef.current = setTimeout(() => {
      idleTimerRef.current = null;
      setIsIdleDimmed(true);
    }, remaining);
  }, [clearIdleTimer, idleActive, paused, autoReadActive, isIdleDimmed, safeIdleMs]);

  // Reset shift step cleanly when disabled
  useEffect(() => {
    if (!shiftActive) {
      setShiftStep(0);
      lastPageTurnShiftAtRef.current = 0;
    }
  }, [shiftActive]);

  // Periodic pixel shift orbit advance
  useEffect(() => {
    if (!shiftActive || paused) return;
    const timer = setInterval(() => {
      setShiftStep((prev) => prev + 1);
    }, safeIntervalMs);
    return () => clearInterval(timer);
  }, [shiftActive, paused, safeIntervalMs]);

  // Clear idle dim immediately when disabled
  useEffect(() => {
    if (!idleActive) {
      clearIdleTimer();
      setIsIdleDimmed(false);
    }
  }, [idleActive, clearIdleTimer]);

  // Reset activity timestamp whenever idle tracking becomes active again
  // (e.g., closing menus, returning from background, or pausing/ending auto-read)
  const prevIdleSuspendedRef = useRef<boolean>(paused || autoReadActive);
  useEffect(() => {
    const suspended = paused || autoReadActive;
    if (prevIdleSuspendedRef.current && !suspended) {
      lastActivityRef.current = Date.now();
    }
    prevIdleSuspendedRef.current = suspended;
  }, [paused, autoReadActive]);

  // Maintain idle timeout
  useEffect(() => {
    if (!idleActive || paused || autoReadActive) {
      clearIdleTimer();
      return;
    }
    if (isIdleDimmed) {
      clearIdleTimer();
      return;
    }
    scheduleIdleTimer();
    return clearIdleTimer;
  }, [idleActive, paused, autoReadActive, isIdleDimmed, scheduleIdleTimer, clearIdleTimer]);

  // Gently drift the idle protection wake-up hint while dimmed
  useEffect(() => {
    if (!isIdleDimmed) {
      setIdleHintTick(0);
      return;
    }
    const timer = setInterval(() => {
      setIdleHintTick((prev) => prev + 1);
    }, IDLE_HINT_DRIFT_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [isIdleDimmed]);

  const recordActivity = useCallback(() => {
    lastActivityRef.current = Date.now();
    setIsIdleDimmed((prev) => (prev ? false : prev));
    if (idleActive && !paused && !autoReadActive) {
      clearIdleTimer();
      idleTimerRef.current = setTimeout(() => {
        idleTimerRef.current = null;
        setIsIdleDimmed(true);
      }, safeIdleMs);
    }
  }, [idleActive, paused, autoReadActive, clearIdleTimer, safeIdleMs]);

  const bumpShiftOnPageTurn = useCallback(() => {
    if (!shiftActive || paused) return;
    const now = Date.now();
    if (now - lastPageTurnShiftAtRef.current < PAGE_TURN_SHIFT_THROTTLE_MS) return;
    lastPageTurnShiftAtRef.current = now;
    setShiftStep((prev) => prev + 1);
  }, [shiftActive, paused]);

  const contentShift = useMemo(
    () =>
      shiftActive
        ? computeContentShiftOffset(shiftStep, safeAmp, maxContentPadX, maxContentPadY)
        : { x: 0, y: 0 },
    [shiftActive, shiftStep, safeAmp, maxContentPadX, maxContentPadY],
  );

  const chromeShift = useMemo(
    () => (shiftActive ? computeChromeShiftOffset(shiftStep, safeAmp) : { x: 0, y: 0 }),
    [shiftActive, shiftStep, safeAmp],
  );

  const idleHintShift = useMemo(
    () => (isIdleDimmed ? computeIdleHintOffset(idleHintTick) : { x: 0, y: 0 }),
    [isIdleDimmed, idleHintTick],
  );

  return {
    shiftStep,
    contentShift,
    chromeShift,
    isIdleDimmed,
    idleHintShift,
    shouldHoldWakeLock: keepScreenOn && !isIdleDimmed,
    recordActivity,
    bumpShiftOnPageTurn,
  };
}
