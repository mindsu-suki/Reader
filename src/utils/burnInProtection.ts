import { AppSettings, BurnInPreset } from '../types/reader';

export interface PixelShiftOffset {
  x: number;
  y: number;
}

export interface BurnInPresetDefinition {
  id: Exclude<BurnInPreset, 'custom'>;
  label: string;
  desc: string;
  patch: Partial<AppSettings>;
}

/**
 * 16 distinct normalized orbit offsets with exact zero mean (sumX === 0, sumY === 0)
 * and smooth adjacent steps so OLED subpixel wear is distributed evenly over time.
 */
export const NORMALIZED_ORBIT: ReadonlyArray<readonly [number, number]> = [
  [0.5, 0],
  [1, 0],
  [1, 0.5],
  [0.5, 1],
  [0, 1],
  [0, 0.5],
  [-0.5, 1],
  [-1, 0.5],
  [-1, 0],
  [-0.5, 0],
  [-1, -0.5],
  [-0.5, -1],
  [0, -1],
  [0, -0.5],
  [0.5, -1],
  [1, -0.5],
];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function noNegZero(value: number): number {
  return value === 0 ? 0 : value;
}

function pickOrbitPoint(step: number): readonly [number, number] {
  const len = NORMALIZED_ORBIT.length;
  const idx = (((Math.floor(step) - 1) % len) + len) % len;
  return NORMALIZED_ORBIT[idx];
}

export function computeContentShiftOffset(
  step: number,
  amplitudePx: number,
  maxPadX: number,
  maxPadY: number,
): PixelShiftOffset {
  if (!Number.isFinite(step) || step <= 0 || !Number.isFinite(amplitudePx) || amplitudePx <= 0) {
    return { x: 0, y: 0 };
  }
  const amp = clamp(amplitudePx, 1, 8);
  const safeMaxX = Number.isFinite(maxPadX) ? Math.max(0, Math.floor(maxPadX)) : 0;
  const safeMaxY = Number.isFinite(maxPadY) ? Math.max(0, Math.floor(maxPadY)) : 0;
  const [nx, ny] = pickOrbitPoint(step);
  return {
    x: noNegZero(clamp(Math.round(nx * amp), -safeMaxX, safeMaxX)),
    y: noNegZero(clamp(Math.round(ny * amp), -safeMaxY, safeMaxY)),
  };
}

export function computeChromeShiftOffset(
  step: number,
  amplitudePx: number,
  maxX = 6,
  maxY = 2,
): PixelShiftOffset {
  if (!Number.isFinite(step) || step <= 0 || !Number.isFinite(amplitudePx) || amplitudePx <= 0) {
    return { x: 0, y: 0 };
  }
  const clampedAmp = clamp(amplitudePx, 1, 8);
  const safeMaxX = Number.isFinite(maxX) ? Math.max(0, Math.floor(maxX)) : 0;
  const safeMaxY = Number.isFinite(maxY) ? Math.max(0, Math.floor(maxY)) : 0;
  const phaseStep = Math.floor(step) + 5;
  const [nx, ny] = pickOrbitPoint(phaseStep);
  const scaleX = Math.max(clampedAmp, 3);
  const scaleY = Math.min(clampedAmp, safeMaxY);
  return {
    x: noNegZero(clamp(Math.round(nx * scaleX), -safeMaxX, safeMaxX)),
    y: noNegZero(clamp(Math.round(ny * scaleY), -safeMaxY, safeMaxY)),
  };
}

export function computeIdleHintOffset(
  tick: number,
  rangeX = 24,
  rangeY = 48,
): PixelShiftOffset {
  if (!Number.isFinite(tick) || tick <= 0) {
    return { x: 0, y: 0 };
  }
  const safeX = Number.isFinite(rangeX) ? Math.max(0, Math.floor(rangeX)) : 0;
  const safeY = Number.isFinite(rangeY) ? Math.max(0, Math.floor(rangeY)) : 0;
  const [nx, ny] = pickOrbitPoint(tick);
  return {
    x: noNegZero(clamp(Math.round(nx * safeX), -safeX, safeX)),
    y: noNegZero(clamp(Math.round(ny * safeY), -safeY, safeY)),
  };
}

export const BURN_IN_PRESETS: ReadonlyArray<BurnInPresetDefinition> = [
  {
    id: 'gentle',
    label: '轻柔',
    desc: '±2px / 90s · 5分钟降亮',
    patch: {
      mobileBurnInEnabled: true,
      mobileBurnInPreset: 'gentle',
      mobileBurnInPixelShift: true,
      mobileBurnInShiftIntervalSec: 90,
      mobileBurnInShiftAmplitudePx: 2,
      mobileBurnInHideStatusBar: false,
      mobileBurnInDimChrome: false,
      mobileBurnInImmersive: false,
      mobileBurnInIdleDimEnabled: true,
      mobileBurnInIdleMinutes: 5,
      mobileBurnInIdleDimOpacity: 0.65,
      mobileBurnInOledSoftContrast: false,
    },
  },
  {
    id: 'balanced',
    label: '标准',
    desc: '±4px / 60s · 沉浸全屏',
    patch: {
      mobileBurnInEnabled: true,
      mobileBurnInPreset: 'balanced',
      mobileBurnInPixelShift: true,
      mobileBurnInShiftIntervalSec: 60,
      mobileBurnInShiftAmplitudePx: 4,
      mobileBurnInHideStatusBar: false,
      mobileBurnInDimChrome: true,
      mobileBurnInImmersive: true,
      mobileBurnInIdleDimEnabled: true,
      mobileBurnInIdleMinutes: 3,
      mobileBurnInIdleDimOpacity: 0.72,
      mobileBurnInOledSoftContrast: false,
    },
  },
  {
    id: 'strong',
    label: '强力 OLED',
    desc: '±6px / 45s · 隐藏状态栏',
    patch: {
      mobileBurnInEnabled: true,
      mobileBurnInPreset: 'strong',
      mobileBurnInPixelShift: true,
      mobileBurnInShiftIntervalSec: 45,
      mobileBurnInShiftAmplitudePx: 6,
      mobileBurnInHideStatusBar: true,
      mobileBurnInDimChrome: true,
      mobileBurnInImmersive: true,
      mobileBurnInIdleDimEnabled: true,
      mobileBurnInIdleMinutes: 2,
      mobileBurnInIdleDimOpacity: 0.82,
      mobileBurnInOledSoftContrast: true,
    },
  },
];

export function getBurnInPresetPatch(preset: Exclude<BurnInPreset, 'custom'>): Partial<AppSettings> {
  const found = BURN_IN_PRESETS.find((item) => item.id === preset) ?? BURN_IN_PRESETS[1];
  return { ...found.patch };
}

export function computeEffectiveDimOpacity(params: {
  brightness: number;
  softContrast: boolean;
  isDarkTheme: boolean;
}): number {
  const rawBrightness = Number.isFinite(params.brightness) ? params.brightness : 1;
  const clampedBrightness = clamp(rawBrightness, 0.35, 1);
  const base = (1 - clampedBrightness) * 0.72;
  if (!params.softContrast) {
    return base;
  }
  const extra = params.isDarkTheme ? 0.1 : 0.14;
  return clamp(1 - (1 - base) * (1 - extra), 0, 0.86);
}

const PRESET_LABEL_MAP: Record<BurnInPreset, string> = {
  gentle: '轻柔',
  balanced: '标准',
  strong: '强力 OLED',
  custom: '自定义',
};

export function describeBurnInProtection(
  settings: Pick<
    AppSettings,
    | 'mobileBurnInEnabled'
    | 'mobileBurnInPreset'
    | 'mobileBurnInPixelShift'
    | 'mobileBurnInShiftAmplitudePx'
    | 'mobileBurnInIdleDimEnabled'
    | 'mobileBurnInIdleMinutes'
    | 'mobileBurnInImmersive'
    | 'mobileBurnInHideStatusBar'
  >,
): string {
  if (!settings.mobileBurnInEnabled) {
    return '已关闭';
  }
  const parts: string[] = [PRESET_LABEL_MAP[settings.mobileBurnInPreset] ?? '标准'];
  if (settings.mobileBurnInPixelShift) {
    const amp = Number.isFinite(settings.mobileBurnInShiftAmplitudePx)
      ? clamp(Math.round(settings.mobileBurnInShiftAmplitudePx), 1, 8)
      : 4;
    parts.push(`±${amp}px 微移`);
  }
  if (settings.mobileBurnInIdleDimEnabled) {
    const mins = Number.isFinite(settings.mobileBurnInIdleMinutes)
      ? clamp(Math.round(settings.mobileBurnInIdleMinutes), 1, 30)
      : 3;
    parts.push(`${mins} 分钟降亮`);
  }
  if (!settings.mobileBurnInPixelShift && !settings.mobileBurnInIdleDimEnabled) {
    if (settings.mobileBurnInHideStatusBar) {
      parts.push('隐藏状态栏');
    } else if (settings.mobileBurnInImmersive) {
      parts.push('沉浸全屏');
    } else {
      parts.push('基础防护');
    }
  }
  return parts.join(' · ');
}
