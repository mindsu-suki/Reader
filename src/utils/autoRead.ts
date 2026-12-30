import { AppSettings, AutoPageMode } from '../types/reader';

export interface VisiblePageMetrics {
  visibleChars: number;
  visibleLines: number;
}

export interface AutoPageSchedule {
  mode: AutoPageMode;
  intervalMs: number;
  intervalSec: number;
  visibleChars: number;
  visibleLines: number;
  clamped: boolean;
  summary: string;
}

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function formatSec(sec: number): string {
  return Number(sec.toFixed(1)).toString();
}

export function normalizeAutoPageMode(mode: unknown): AutoPageMode {
  if (mode === 'chars' || mode === 'lines' || mode === 'fixed') return mode;
  return 'fixed';
}

export function computeAutoPageSchedule(
  settings: Pick<
    AppSettings,
    | 'autoPageMode'
    | 'autoPageInterval'
    | 'autoPageCharsPerMin'
    | 'autoPageSecPerLine'
    | 'autoPageMinInterval'
    | 'autoPageMaxInterval'
    | 'autoPageExtraPause'
  >,
  metrics: VisiblePageMetrics,
): AutoPageSchedule {
  const mode = normalizeAutoPageMode(settings.autoPageMode);
  const visibleChars = Math.max(0, Math.floor(finiteOr(metrics.visibleChars, 0)));
  const visibleLines = Math.max(0, Math.floor(finiteOr(metrics.visibleLines, 0)));

  const safeMin = clamp(finiteOr(settings.autoPageMinInterval, 1.5), 0.5, 120);
  const safeMax = Math.max(safeMin, clamp(finiteOr(settings.autoPageMaxInterval, 45), 0.5, 300));
  const extraPause = clamp(finiteOr(settings.autoPageExtraPause, 0.5), 0, 30);

  if (mode === 'fixed') {
    const fixedSec = clamp(finiteOr(settings.autoPageInterval, 4.0), 0.5, 120);
    const intervalSec = Number(fixedSec.toFixed(2));
    return {
      mode,
      intervalMs: Math.max(500, Math.round(intervalSec * 1000)),
      intervalSec,
      visibleChars,
      visibleLines,
      clamped: false,
      summary: `固定 ${formatSec(intervalSec)}s/页`,
    };
  }

  if (mode === 'chars') {
    const cpm = clamp(finiteOr(settings.autoPageCharsPerMin, 450), 60, 3000);
    const rawSec = visibleChars > 0 ? (visibleChars / cpm) * 60 + extraPause : safeMin;
    const bounded = clamp(rawSec, safeMin, safeMax);
    const intervalSec = Number(bounded.toFixed(2));
    const clamped = visibleChars > 0 && Math.abs(bounded - rawSec) > 0.001;
    const summary =
      visibleChars > 0
        ? `${visibleChars} 字 · ${formatSec(intervalSec)}s`
        : `空白页 · ${formatSec(intervalSec)}s`;
    return {
      mode,
      intervalMs: Math.max(500, Math.round(intervalSec * 1000)),
      intervalSec,
      visibleChars,
      visibleLines,
      clamped,
      summary,
    };
  }

  // mode === 'lines'
  const secPerLine = clamp(finiteOr(settings.autoPageSecPerLine, 1.2), 0.2, 10);
  const rawSec = visibleLines > 0 ? visibleLines * secPerLine + extraPause : safeMin;
  const bounded = clamp(rawSec, safeMin, safeMax);
  const intervalSec = Number(bounded.toFixed(2));
  const clamped = visibleLines > 0 && Math.abs(bounded - rawSec) > 0.001;
  const summary =
    visibleLines > 0
      ? `${visibleLines} 行 · ${formatSec(intervalSec)}s`
      : `空白页 · ${formatSec(intervalSec)}s`;
  return {
    mode,
    intervalMs: Math.max(500, Math.round(intervalSec * 1000)),
    intervalSec,
    visibleChars,
    visibleLines,
    clamped,
    summary,
  };
}

export function describeAutoReadMode(
  settings: Pick<
    AppSettings,
    | 'autoPageMode'
    | 'autoPageInterval'
    | 'autoPageCharsPerMin'
    | 'autoPageSecPerLine'
    | 'autoPageExtraPause'
  >,
): string {
  const mode = normalizeAutoPageMode(settings.autoPageMode);
  const extraPause = clamp(finiteOr(settings.autoPageExtraPause, 0.5), 0, 30);
  const pauseSuffix = extraPause > 0 ? ` + ${formatSec(extraPause)}s 停顿` : '';

  if (mode === 'fixed') {
    const fixedSec = clamp(finiteOr(settings.autoPageInterval, 4.0), 0.5, 120);
    return `固定 ${formatSec(fixedSec)} 秒/页`;
  }
  if (mode === 'chars') {
    const cpm = Math.round(clamp(finiteOr(settings.autoPageCharsPerMin, 450), 60, 3000));
    return `按字数（${cpm} 字/分${pauseSuffix}）`;
  }
  const secPerLine = clamp(finiteOr(settings.autoPageSecPerLine, 1.2), 0.2, 10);
  return `按行数（${formatSec(secPerLine)} 秒/行${pauseSuffix}）`;
}
