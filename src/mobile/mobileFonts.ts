import { api, isTauriRuntime } from '../services/api';
import type { AppSettings, CustomFontMeta } from '../types/reader';

export interface MobileFontPreset {
  id: 'serif' | 'system' | 'heiti' | 'kaiti' | 'mono';
  label: string;
  desc: string;
  cssFamily: string;
}

export const MOBILE_FONT_PRESETS: readonly MobileFontPreset[] = [
  {
    id: 'serif',
    label: '雅致宋体',
    desc: '经典纸书衬线观感',
    cssFamily:
      "'Noto Serif SC', 'Source Han Serif SC', 'Songti SC', 'STSong', 'SimSun', Georgia, serif",
  },
  {
    id: 'system',
    label: '系统默认',
    desc: '跟随手机系统无衬线字体',
    cssFamily:
      "system-ui, -apple-system, 'PingFang SC', 'Noto Sans SC', 'Roboto', 'Microsoft YaHei', sans-serif",
  },
  {
    id: 'heiti',
    label: '屏显黑体',
    desc: '笔画锐利清晰耐读',
    cssFamily:
      "'HarmonyOS Sans SC', 'MiSans', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif",
  },
  {
    id: 'kaiti',
    label: '文艺楷体',
    desc: '温润书卷手写韵味',
    cssFamily:
      "'LXGW WenKai', 'Kaiti SC', 'STKaiti', 'KaiTi', 'BiauKai', 'AR PL UKai CN', 'Noto Serif SC', serif",
  },
  {
    id: 'mono',
    label: '等宽极客',
    desc: '字宽齐整节奏明快',
    cssFamily:
      "'JetBrains Mono', 'Noto Sans Mono CJK SC', 'Sarasa Mono SC', Consolas, monospace",
  },
] as const;

export const MOBILE_FONT_WEIGHT_OPTIONS: ReadonlyArray<{ value: 300 | 400 | 500; label: string }> = [
  { value: 300, label: '纤细' },
  { value: 400, label: '标准' },
  { value: 500, label: '偏粗' },
];

const DEFAULT_SERIF_CSS = MOBILE_FONT_PRESETS[0].cssFamily;
const CUSTOM_PREFIX = 'custom:';

export function isCustomFontSetting(fontSetting?: string | null): boolean {
  return typeof fontSetting === 'string' && fontSetting.startsWith(CUSTOM_PREFIX);
}

export function extractCustomFontId(fontSetting?: string | null): string | null {
  if (!isCustomFontSetting(fontSetting)) return null;
  const id = fontSetting!.slice(CUSTOM_PREFIX.length).trim();
  if (!id || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
  return id;
}

export function toCustomFontSetting(fontId: string): string {
  return `${CUSTOM_PREFIX}${fontId}`;
}

export function customFontCssFamilyName(fontId: string): string {
  return `ReaderCustom_${fontId.replace(/[^A-Za-z0-9_-]/g, '_')}`;
}

export function resolveMobileFontCss(fontSetting?: string | null): string {
  const customId = extractCustomFontId(fontSetting);
  if (customId) {
    return `'${customFontCssFamilyName(customId)}', ${DEFAULT_SERIF_CSS}`;
  }
  const preset = MOBILE_FONT_PRESETS.find((p) => p.id === fontSetting);
  return preset ? preset.cssFamily : DEFAULT_SERIF_CSS;
}

export function resolveMobileFontWeight(weight?: number | null): 300 | 400 | 500 {
  if (weight === 300 || weight === 400 || weight === 500) return weight;
  return 400;
}

export function getMobileFontDisplayName(
  fontSetting?: string | null,
  customFonts: readonly CustomFontMeta[] = [],
): string {
  const customId = extractCustomFontId(fontSetting);
  if (customId) {
    const hit = customFonts.find((f) => f.id === customId);
    return hit ? hit.name : '自定义字体';
  }
  const preset = MOBILE_FONT_PRESETS.find((p) => p.id === fontSetting);
  return preset ? preset.label : MOBILE_FONT_PRESETS[0].label;
}

export function resolveMobilePadding(
  settings: Pick<AppSettings, 'mobilePaddingX' | 'mobilePaddingLeft' | 'mobilePaddingRight'>,
): { left: number; right: number } {
  const fallback = Number.isFinite(settings.mobilePaddingX)
    ? Math.max(0, Math.min(48, Math.round(settings.mobilePaddingX)))
    : 20;
  const rawLeft = settings.mobilePaddingLeft;
  const rawRight = settings.mobilePaddingRight;
  const left =
    typeof rawLeft === 'number' && Number.isFinite(rawLeft)
      ? Math.max(0, Math.min(48, Math.round(rawLeft)))
      : fallback;
  const right =
    typeof rawRight === 'number' && Number.isFinite(rawRight)
      ? Math.max(0, Math.min(48, Math.round(rawRight)))
      : fallback;
  return { left, right };
}

export function resolveDesktopPadding(
  settings: Pick<AppSettings, 'paddingX' | 'paddingLeft' | 'paddingRight'>,
): { left: number; right: number } {
  const fallback = Number.isFinite(settings.paddingX)
    ? Math.max(0, Math.min(64, Math.round(settings.paddingX)))
    : 14;
  const rawLeft = settings.paddingLeft;
  const rawRight = settings.paddingRight;
  const left =
    typeof rawLeft === 'number' && Number.isFinite(rawLeft)
      ? Math.max(0, Math.min(64, Math.round(rawLeft)))
      : fallback;
  const right =
    typeof rawRight === 'number' && Number.isFinite(rawRight)
      ? Math.max(0, Math.min(64, Math.round(rawRight)))
      : fallback;
  return { left, right };
}

// Runtime FontFace loader & subscriber bus so switching/importing custom fonts triggers reflow
const loadedFontIds = new Set<string>();
const inflightFontLoads = new Map<string, Promise<boolean>>();
const fontReadyListeners = new Set<() => void>();
let fontLoadVersion = 0;

function notifyFontReady(): void {
  fontLoadVersion += 1;
  fontReadyListeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  });
}

export function getCustomFontLoadVersion(): number {
  return fontLoadVersion;
}

export function subscribeCustomFontReady(listener: () => void): () => void {
  fontReadyListeners.add(listener);
  return () => {
    fontReadyListeners.delete(listener);
  };
}

export async function ensureCustomFontLoaded(fontSetting?: string | null): Promise<boolean> {
  const fontId = extractCustomFontId(fontSetting);
  if (!fontId) return true;
  if (loadedFontIds.has(fontId)) return true;
  if (!isTauriRuntime() || typeof document === 'undefined' || typeof FontFace === 'undefined') {
    return false;
  }

  const existing = inflightFontLoads.get(fontId);
  if (existing) return existing;

  const task = (async () => {
    try {
      const bytes = await api.readCustomFontBytes(fontId);
      const familyName = customFontCssFamilyName(fontId);
      const face = new FontFace(familyName, bytes);
      const loaded = await face.load();
      document.fonts.add(loaded);
      loadedFontIds.add(fontId);
      notifyFontReady();
      return true;
    } catch {
      return false;
    } finally {
      inflightFontLoads.delete(fontId);
    }
  })();

  inflightFontLoads.set(fontId, task);
  return task;
}

export function evictCustomFontCache(fontId: string): void {
  loadedFontIds.delete(fontId);
  if (typeof document !== 'undefined' && document.fonts) {
    const familyName = customFontCssFamilyName(fontId);
    for (const face of Array.from(document.fonts)) {
      if (face.family === familyName || face.family === `'${familyName}'` || face.family === `"${familyName}"`) {
        document.fonts.delete(face);
      }
    }
  }
  notifyFontReady();
}
