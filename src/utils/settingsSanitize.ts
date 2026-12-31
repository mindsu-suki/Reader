import type { AppSettings, CleanRule } from '../types/reader';

/**
 * Pure JS mirror of the Rust AppSettings field validation / sanitize rules,
 * safe to run on untrusted objects (e.g. localStorage Preview JSON or external IPC payloads).
 * Zero runtime imports from services/store to avoid circular dependencies.
 */
export function sanitizeAppSettings(raw: unknown, defaults: AppSettings): AppSettings {
  const base: AppSettings = {
    ...defaults,
    customCleanRules: Array.isArray(defaults.customCleanRules)
      ? defaults.customCleanRules.map((r) => ({ ...r }))
      : [],
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return base;
  }

  const rec = raw as Record<string, unknown>;
  const out: Record<string, unknown> = { ...base };

  // Fill valid primitive fields only.
  for (const key of Object.keys(base) as (keyof AppSettings)[]) {
    if (!(key in rec)) continue;
    const val = rec[key];
    const def = base[key];
    if (typeof def === 'string' && typeof val === 'string') {
      (out as Record<string, unknown>)[key] = val;
    } else if (typeof def === 'boolean' && typeof val === 'boolean') {
      (out as Record<string, unknown>)[key] = val;
    } else if (typeof def === 'number' && typeof val === 'number' && Number.isFinite(val)) {
      (out as Record<string, unknown>)[key] = val;
    } else if ((key === 'paddingLeft' || key === 'paddingRight') && val === null) {
      (out as Record<string, unknown>)[key] = null;
    } else if ((key === 'paddingLeft' || key === 'paddingRight') && typeof val === 'number' && Number.isFinite(val)) {
      (out as Record<string, unknown>)[key] = val;
    } else if (key === 'activeBookId' && (val === null || typeof val === 'string')) {
      (out as Record<string, unknown>)[key] = val;
    }
  }

  const num = (k: keyof AppSettings): number => out[k] as number;
  const clamp = (v: number, min: number, max: number, fallback: number) =>
    Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
  const clampInt = (v: number, min: number, max: number, fallback: number) =>
    Math.round(clamp(v, min, max, fallback));

  out.bgOpacity = clamp(num('bgOpacity'), 0, 1, base.bgOpacity);
  out.textOpacity = clamp(num('textOpacity'), 0.15, 1, base.textOpacity);
  out.fontSize = clamp(num('fontSize'), 10, 28, base.fontSize);
  out.lineHeight = clamp(num('lineHeight'), 1.1, 3.0, base.lineHeight);
  out.letterSpacing = clamp(num('letterSpacing'), -1.0, 6.0, base.letterSpacing);
  out.paragraphGap = clamp(num('paragraphGap'), 0, 40, base.paragraphGap);
  out.paddingX = clampInt(num('paddingX'), 0, 64, base.paddingX);
  out.paddingY = clampInt(num('paddingY'), 0, 64, base.paddingY);
  out.paddingLeft = out.paddingLeft == null ? null : clampInt(out.paddingLeft as number, 0, 64, 0);
  out.paddingRight = out.paddingRight == null ? null : clampInt(out.paddingRight as number, 0, 64, 0);

  out.autoScrollSpeed = clampInt(num('autoScrollSpeed'), 1, 200, base.autoScrollSpeed);
  out.autoPageInterval = clamp(num('autoPageInterval'), 0.5, 120, base.autoPageInterval);
  out.autoPageCharsPerMin = clampInt(num('autoPageCharsPerMin'), 60, 3000, base.autoPageCharsPerMin);
  out.autoPageSecPerLine = clamp(num('autoPageSecPerLine'), 0.2, 10.0, base.autoPageSecPerLine);
  out.autoPageMinInterval = clamp(num('autoPageMinInterval'), 0.5, 120, base.autoPageMinInterval);
  out.autoPageMaxInterval = clamp(
    num('autoPageMaxInterval'),
    out.autoPageMinInterval as number,
    300,
    base.autoPageMaxInterval,
  );
  out.autoPageExtraPause = clamp(num('autoPageExtraPause'), 0, 30, base.autoPageExtraPause);

  out.mobileFontSize = clamp(num('mobileFontSize'), 12, 36, base.mobileFontSize);
  out.mobileLineHeight = clamp(num('mobileLineHeight'), 1.2, 3.0, base.mobileLineHeight);
  out.mobileParagraphGap = clamp(num('mobileParagraphGap'), 0, 40, base.mobileParagraphGap);
  out.mobilePaddingX = clampInt(num('mobilePaddingX'), 0, 48, base.mobilePaddingX);
  out.mobilePaddingLeft =
    out.mobilePaddingLeft == null ? null : clampInt(out.mobilePaddingLeft as number, 0, 48, 0);
  out.mobilePaddingRight =
    out.mobilePaddingRight == null ? null : clampInt(out.mobilePaddingRight as number, 0, 48, 0);
  if (typeof out.mobileFontFamily !== 'string' || !out.mobileFontFamily.trim()) {
    out.mobileFontFamily = base.mobileFontFamily;
  }
  out.mobileBrightness = clamp(num('mobileBrightness'), 0.1, 1, base.mobileBrightness);
  out.aiTemperature = clamp(num('aiTemperature'), 0, 2, base.aiTemperature);

  const rawRules = rec.customCleanRules;
  const cleanRules: CleanRule[] = [];
  if (Array.isArray(rawRules)) {
    rawRules.forEach((r, idx) => {
      if (!r || typeof r !== 'object' || Array.isArray(r)) return;
      const rr = r as Record<string, unknown>;
      if (typeof rr.pattern !== 'string' || !rr.pattern.trim()) return;
      cleanRules.push({
        id: typeof rr.id === 'string' && rr.id ? rr.id : `preview-rule-${idx}`,
        name: typeof rr.name === 'string' ? rr.name : '过滤规则',
        pattern: rr.pattern,
        isRegex: typeof rr.isRegex === 'boolean' ? rr.isRegex : false,
        enabled: typeof rr.enabled === 'boolean' ? rr.enabled : true,
      });
    });
    out.customCleanRules = cleanRules;
  } else if ('customCleanRules' in rec) {
    // Explicitly malformed non-array field: fall back to safe default array, never crash UI.
    out.customCleanRules = base.customCleanRules.map((r) => ({ ...r }));
  }

  return out as unknown as AppSettings;
}
