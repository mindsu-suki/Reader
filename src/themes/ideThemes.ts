import { AppSettings, PrefixStyle } from '../types/reader';

export interface IdeBlendPreset {
  id: string;
  name: string;
  shortName: string;
  ide: 'IntelliJ IDEA' | 'VS Code' | '通用透明';
  isDark: boolean;
  description: string;
  bgColor: string;
  textColor: string;
  titleColor: string;
  bgOpacity: number;
  textOpacity: number;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  prefixStyle: PrefixStyle;
  accent: string;
}

/**
 * Exact color / font / size presets sampled from real IDE editor & comment canvases
 * so the borderless floating Reader window melts invisibly into your real IDE.
 */
export const IDE_BLEND_PRESETS: IdeBlendPreset[] = [
  {
    id: 'idea-new-dark',
    name: 'IntelliJ IDEA Dark (New UI 正文)',
    shortName: 'IDEA Dark',
    ide: 'IntelliJ IDEA',
    isDark: true,
    description: '精确匹配新版 IDEA Islands/New UI 编辑器 #1E1F22 + JetBrains Mono 13px',
    bgColor: '#1E1F22',
    textColor: '#BCBEC4',
    titleColor: '#7A7E85',
    bgOpacity: 1.0,
    textOpacity: 0.95,
    fontFamily: "'JetBrains Mono', 'Consolas', 'Microsoft YaHei UI', monospace",
    fontSize: 13,
    lineHeight: 1.65,
    prefixStyle: 'none',
    accent: '#3574F0',
  },
  {
    id: 'idea-new-comment',
    name: 'IntelliJ IDEA Dark (注释灰隐身)',
    shortName: 'IDEA 注释灰',
    ide: 'IntelliJ IDEA',
    isDark: true,
    description: '#1E1F22 背景 + #7A7E85 注释灰 + // 前缀，放代码区旁极难察觉',
    bgColor: '#1E1F22',
    textColor: '#7A7E85',
    titleColor: '#6AAB73',
    bgOpacity: 1.0,
    textOpacity: 0.95,
    fontFamily: "'JetBrains Mono', 'Consolas', 'Microsoft YaHei UI', monospace",
    fontSize: 13,
    lineHeight: 1.65,
    prefixStyle: 'slash',
    accent: '#3574F0',
  },
  {
    id: 'idea-darcula',
    name: 'IntelliJ IDEA Darcula (经典)',
    shortName: 'IDEA Darcula',
    ide: 'IntelliJ IDEA',
    isDark: true,
    description: '经典 IDEA Darcula #2B2B2B 背景 + #A9B7C6 暖灰字体',
    bgColor: '#2B2B2B',
    textColor: '#A9B7C6',
    titleColor: '#808080',
    bgOpacity: 1.0,
    textOpacity: 0.95,
    fontFamily: "'JetBrains Mono', 'Consolas', 'Microsoft YaHei UI', monospace",
    fontSize: 13,
    lineHeight: 1.65,
    prefixStyle: 'none',
    accent: '#4A88C7',
  },
  {
    id: 'idea-light',
    name: 'IntelliJ IDEA Light (浅色)',
    shortName: 'IDEA Light',
    ide: 'IntelliJ IDEA',
    isDark: false,
    description: '白天浅色 IDEA 编辑区 #FFFFFF + #080808 + JetBrains Mono 13px',
    bgColor: '#FFFFFF',
    textColor: '#1D1F23',
    titleColor: '#8C8C8C',
    bgOpacity: 1.0,
    textOpacity: 0.92,
    fontFamily: "'JetBrains Mono', 'Consolas', 'Microsoft YaHei UI', monospace",
    fontSize: 13,
    lineHeight: 1.65,
    prefixStyle: 'none',
    accent: '#3574F0',
  },
  {
    id: 'vscode-dark-modern',
    name: 'VS Code Dark Modern (#1F1F1F)',
    shortName: 'VS Code Dark',
    ide: 'VS Code',
    isDark: true,
    description: '新版 VS Code 默认 Dark Modern #1F1F1F + #CCCCCC + Consolas 14px',
    bgColor: '#1F1F1F',
    textColor: '#CCCCCC',
    titleColor: '#6E7681',
    bgOpacity: 1.0,
    textOpacity: 0.95,
    fontFamily: "'Consolas', 'Cascadia Code', 'Microsoft YaHei UI', monospace",
    fontSize: 14,
    lineHeight: 1.65,
    prefixStyle: 'none',
    accent: '#0078D4',
  },
  {
    id: 'vscode-dark-plus',
    name: 'VS Code Dark+ 经典 (#1E1E1E)',
    shortName: 'VS Code Dark+',
    ide: 'VS Code',
    isDark: true,
    description: '经典 VS Code Dark+ #1E1E1E + #D4D4D4 + Consolas 14px',
    bgColor: '#1E1E1E',
    textColor: '#D4D4D4',
    titleColor: '#6A9955',
    bgOpacity: 1.0,
    textOpacity: 0.95,
    fontFamily: "'Consolas', 'Cascadia Code', 'Microsoft YaHei UI', monospace",
    fontSize: 14,
    lineHeight: 1.65,
    prefixStyle: 'none',
    accent: '#007ACC',
  },
  {
    id: 'vscode-comment-green',
    name: 'VS Code Dark (注释绿隐身)',
    shortName: 'VS Code 注释绿',
    ide: 'VS Code',
    isDark: true,
    description: '#1F1F1F 背景 + #6A9955 经典注释绿 + // 前缀，放 VS Code 如原生注释',
    bgColor: '#1F1F1F',
    textColor: '#6A9955',
    titleColor: '#569CD6',
    bgOpacity: 1.0,
    textOpacity: 0.95,
    fontFamily: "'Consolas', 'Cascadia Code', 'Microsoft YaHei UI', monospace",
    fontSize: 14,
    lineHeight: 1.65,
    prefixStyle: 'slash',
    accent: '#0078D4',
  },
  {
    id: 'vscode-one-dark',
    name: 'VS Code One Dark Pro (#282C34)',
    shortName: 'One Dark Pro',
    ide: 'VS Code',
    isDark: true,
    description: '热门 One Dark Pro #282C34 + #ABB2BF 柔和灰蓝',
    bgColor: '#282C34',
    textColor: '#ABB2BF',
    titleColor: '#5C6370',
    bgOpacity: 1.0,
    textOpacity: 0.95,
    fontFamily: "'JetBrains Mono', 'Consolas', 'Microsoft YaHei UI', monospace",
    fontSize: 14,
    lineHeight: 1.65,
    prefixStyle: 'none',
    accent: '#61AFEF',
  },
  {
    id: 'vscode-light',
    name: 'VS Code Light+ (浅色)',
    shortName: 'VS Code Light',
    ide: 'VS Code',
    isDark: false,
    description: '白天浅色 VS Code #FFFFFF + #24292F + Consolas 14px',
    bgColor: '#FFFFFF',
    textColor: '#24292F',
    titleColor: '#008000',
    bgOpacity: 1.0,
    textOpacity: 0.92,
    fontFamily: "'Consolas', 'Cascadia Code', 'Microsoft YaHei UI', monospace",
    fontSize: 14,
    lineHeight: 1.65,
    prefixStyle: 'none',
    accent: '#005FB8',
  },
  {
    id: 'ghost-transparent',
    name: '背景全透明隐形浮层 (0% 背景)',
    shortName: '纯透明浮层',
    ide: '通用透明',
    isDark: true,
    description: '背景 0% 全透明仅留清晰柔灰文字，直接浮在任意 IDE / 终端空白区',
    bgColor: '#1E1F22',
    textColor: '#9DA5B4',
    titleColor: '#6E7681',
    bgOpacity: 0.0,
    textOpacity: 0.9,
    fontFamily: "'JetBrains Mono', 'Consolas', 'Microsoft YaHei UI', monospace",
    fontSize: 13,
    lineHeight: 1.6,
    prefixStyle: 'none',
    accent: '#3574F0',
  },
];

export function getPresetById(id: string): IdeBlendPreset {
  return IDE_BLEND_PRESETS.find((p) => p.id === id) ?? IDE_BLEND_PRESETS[0];
}

export function normalizeHexColor(hex: string): string | null {
  if (typeof hex !== 'string') return null;
  const raw = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    const expanded = raw
      .split('')
      .map((c) => c + c)
      .join('')
      .toUpperCase();
    return `#${expanded}`;
  }
  if (/^[0-9a-fA-F]{6}$/.test(raw)) {
    return `#${raw.toUpperCase()}`;
  }
  return null;
}

export function isValidHexColor(hex: string): boolean {
  return normalizeHexColor(hex) !== null;
}

/**
 * Filter keystroke-level HEX drafts without expanding 3-digit colors mid-typing.
 * Returns null for disallowed characters or >6 hex digits; otherwise a draft starting
 * with `#` (empty string stays empty so clearing then typing `#` does not yield `##`).
 */
export function normalizeHexDraftInput(raw: string): string | null {
  if (typeof raw !== 'string' || !/^#?[0-9a-fA-F]{0,6}$/.test(raw)) return null;
  if (raw === '' || raw === '#') return raw;
  return `#${raw.replace(/^#/, '')}`;
}

function parseHexRgb(hex: string): [number, number, number] {
  const raw = (typeof hex === 'string' ? hex : '').trim().replace(/^#/, '');
  let full = '1E1F22';
  if (/^[0-9a-fA-F]{3}$/.test(raw)) {
    full = raw
      .split('')
      .map((c) => c + c)
      .join('');
  } else if (/^[0-9a-fA-F]{6}$/.test(raw)) {
    full = raw;
  } else if (/^[0-9a-fA-F]{8}$/.test(raw)) {
    full = raw.slice(0, 6);
  }
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

export function hexToRgba(hex: string, alpha: number): string {
  const safeAlpha = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
  const [r, g, b] = parseHexRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${safeAlpha})`;
}

function isColorDark(hex: string): boolean {
  const [r, g, b] = parseHexRgb(hex);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum < 0.55;
}

/**
 * Apply CSS variables for both the seamless floating canvas and on-demand popups/menus.
 */
export function applyBlendTheme(settings: AppSettings) {
  const root = document.documentElement;
  const preset = getPresetById(settings.themeId);
  const dark = settings.bgOpacity < 0.15 ? preset.isDark : isColorDark(settings.bgColor);

  // Canvas background & text (separate opacities!)
  root.style.setProperty('--canvas-bg', hexToRgba(settings.bgColor, settings.bgOpacity));
  root.style.setProperty('--canvas-text', hexToRgba(settings.textColor, settings.textOpacity));
  root.style.setProperty('--canvas-title', hexToRgba(settings.titleColor, settings.textOpacity));

  // On-demand modals / context menu / hover bar UI tokens
  root.style.setProperty('--bg-editor', dark ? '#1E1F22' : '#FFFFFF');
  root.style.setProperty('--bg-elevated', dark ? '#25272B' : '#F8F9FA');
  root.style.setProperty('--bg-sidebar', dark ? '#202226' : '#F1F3F5');
  root.style.setProperty('--bg-input', dark ? '#1A1B1E' : '#FFFFFF');
  root.style.setProperty('--bg-hover', dark ? '#32353B' : '#E9ECEF');
  root.style.setProperty('--border', dark ? '#34373D' : '#DEE2E6');
  root.style.setProperty('--border-strong', dark ? '#454952' : '#CED4DA');
  root.style.setProperty('--accent', preset.accent);
  root.style.setProperty(
    '--accent-soft',
    dark ? hexToRgba(preset.accent, 0.22) : hexToRgba(preset.accent, 0.14),
  );
  root.style.setProperty('--fg-primary', dark ? '#D4D6DC' : '#1E2025');
  root.style.setProperty('--fg-secondary', dark ? '#9A9EA8' : '#555A64');
  root.style.setProperty('--fg-muted', dark ? '#6E737D' : '#8A909B');
  root.style.setProperty(
    '--scrollbar-thumb',
    dark ? 'rgba(140, 145, 155, 0.22)' : 'rgba(100, 105, 115, 0.22)',
  );
}
