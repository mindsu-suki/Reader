import { IdeFamily } from '../types/reader';

export interface IdeTheme {
  id: string;
  name: string;
  shortName: string;
  badge: string;
  family: IdeFamily;
  isDark: boolean;
  windowTitleSuffix: string;
  languageLabel: string;
  defaultFont: string;
  tabIndicatorPos: 'top' | 'bottom';
  colors: {
    bgEditor: string;
    bgTitlebar: string;
    bgActivityBar: string;
    bgSidebar: string;
    bgTabBar: string;
    bgTabActive: string;
    bgTabInactive: string;
    bgStatusBar: string;
    fgStatusBar: string;
    bgInput: string;
    bgElevated: string;
    bgHover: string;
    bgSelection: string;
    bgLineHighlight: string;
    border: string;
    borderStrong: string;
    accent: string;
    accentSoft: string;
    fgPrimary: string;
    fgSecondary: string;
    fgMuted: string;
    fgLineNumber: string;
    fgComment: string;
    fgKeyword: string;
    fgString: string;
    fgType: string;
    fgFunction: string;
    scrollbarThumb: string;
  };
}

export const IDE_THEMES: IdeTheme[] = [
  {
    id: 'vscode-dark',
    name: 'VS Code Dark+ (Modern)',
    shortName: 'VS Code Dark+',
    badge: 'VS Code',
    family: 'vscode',
    isDark: true,
    windowTitleSuffix: 'Visual Studio Code',
    languageLabel: 'TypeScript',
    defaultFont: "'Cascadia Code', 'JetBrains Mono', 'Consolas', 'Microsoft YaHei UI', monospace",
    tabIndicatorPos: 'top',
    colors: {
      bgEditor: '#1F1F1F',
      bgTitlebar: '#181818',
      bgActivityBar: '#181818',
      bgSidebar: '#181818',
      bgTabBar: '#181818',
      bgTabActive: '#1F1F1F',
      bgTabInactive: '#181818',
      bgStatusBar: '#181818',
      fgStatusBar: '#CCCCCC',
      bgInput: '#2B2B2B',
      bgElevated: '#252526',
      bgHover: '#2A2D2E',
      bgSelection: '#264F78',
      bgLineHighlight: '#282828',
      border: '#2B2B2B',
      borderStrong: '#3C3C3C',
      accent: '#0078D4',
      accentSoft: 'rgba(0, 120, 212, 0.18)',
      fgPrimary: '#CCCCCC',
      fgSecondary: '#9D9D9D',
      fgMuted: '#6E7681',
      fgLineNumber: '#6E7681',
      fgComment: '#6A9955',
      fgKeyword: '#569CD6',
      fgString: '#CE9178',
      fgType: '#4EC9B0',
      fgFunction: '#DCDCAA',
      scrollbarThumb: 'rgba(121, 121, 121, 0.35)',
    },
  },
  {
    id: 'vscode-light',
    name: 'VS Code Light+ (Modern)',
    shortName: 'VS Code Light+',
    badge: 'VS Code',
    family: 'vscode',
    isDark: false,
    windowTitleSuffix: 'Visual Studio Code',
    languageLabel: 'TypeScript',
    defaultFont: "'Cascadia Code', 'Consolas', 'Microsoft YaHei UI', monospace",
    tabIndicatorPos: 'top',
    colors: {
      bgEditor: '#FFFFFF',
      bgTitlebar: '#F8F8F8',
      bgActivityBar: '#F8F8F8',
      bgSidebar: '#F8F8F8',
      bgTabBar: '#F8F8F8',
      bgTabActive: '#FFFFFF',
      bgTabInactive: '#F8F8F8',
      bgStatusBar: '#F8F8F8',
      fgStatusBar: '#3B3B3B',
      bgInput: '#FFFFFF',
      bgElevated: '#F3F3F3',
      bgHover: '#E8E8E8',
      bgSelection: '#ADD6FF',
      bgLineHighlight: '#F5F7FA',
      border: '#E5E5E5',
      borderStrong: '#CECECE',
      accent: '#005FB8',
      accentSoft: 'rgba(0, 95, 184, 0.12)',
      fgPrimary: '#24292F',
      fgSecondary: '#57606A',
      fgMuted: '#8C959F',
      fgLineNumber: '#8C959F',
      fgComment: '#008000',
      fgKeyword: '#0000FF',
      fgString: '#A31515',
      fgType: '#267F99',
      fgFunction: '#795E26',
      scrollbarThumb: 'rgba(100, 100, 100, 0.25)',
    },
  },
  {
    id: 'one-dark-pro',
    name: 'VS Code One Dark Pro',
    shortName: 'One Dark Pro',
    badge: 'VS Code',
    family: 'vscode',
    isDark: true,
    windowTitleSuffix: 'Visual Studio Code',
    languageLabel: 'Rust',
    defaultFont: "'JetBrains Mono', 'Fira Code', 'Consolas', 'Microsoft YaHei UI', monospace",
    tabIndicatorPos: 'top',
    colors: {
      bgEditor: '#282C34',
      bgTitlebar: '#21252B',
      bgActivityBar: '#282C34',
      bgSidebar: '#21252B',
      bgTabBar: '#21252B',
      bgTabActive: '#282C34',
      bgTabInactive: '#21252B',
      bgStatusBar: '#21252B',
      fgStatusBar: '#9DA5B4',
      bgInput: '#1D1F23',
      bgElevated: '#21252B',
      bgHover: '#2C313A',
      bgSelection: '#3E4451',
      bgLineHighlight: '#2C313C',
      border: '#181A1F',
      borderStrong: '#3B4048',
      accent: '#61AFEF',
      accentSoft: 'rgba(97, 175, 239, 0.18)',
      fgPrimary: '#ABB2BF',
      fgSecondary: '#848B98',
      fgMuted: '#5C6370',
      fgLineNumber: '#495162',
      fgComment: '#7F848E',
      fgKeyword: '#C678DD',
      fgString: '#98C379',
      fgType: '#E5C07B',
      fgFunction: '#61AFEF',
      scrollbarThumb: 'rgba(130, 137, 151, 0.3)',
    },
  },
  {
    id: 'idea-dark',
    name: 'IntelliJ IDEA Dark (New UI)',
    shortName: 'IDEA New UI Dark',
    badge: 'IntelliJ',
    family: 'idea',
    isDark: true,
    windowTitleSuffix: 'IntelliJ IDEA',
    languageLabel: 'Java 21',
    defaultFont: "'JetBrains Mono', 'Consolas', 'Microsoft YaHei UI', monospace",
    tabIndicatorPos: 'bottom',
    colors: {
      bgEditor: '#1E1F22',
      bgTitlebar: '#2B2D30',
      bgActivityBar: '#2B2D30',
      bgSidebar: '#2B2D30',
      bgTabBar: '#1E1F22',
      bgTabActive: '#1E1F22',
      bgTabInactive: '#1E1F22',
      bgStatusBar: '#2B2D30',
      fgStatusBar: '#BCBEC4',
      bgInput: '#1E1F22',
      bgElevated: '#2B2D30',
      bgHover: '#393B40',
      bgSelection: '#214283',
      bgLineHighlight: '#26282E',
      border: '#393B40',
      borderStrong: '#43454A',
      accent: '#3574F0',
      accentSoft: 'rgba(53, 116, 240, 0.2)',
      fgPrimary: '#BCBEC4',
      fgSecondary: '#868A91',
      fgMuted: '#6F737A',
      fgLineNumber: '#4B5059',
      fgComment: '#7A7E85',
      fgKeyword: '#CF8E6D',
      fgString: '#6AAB73',
      fgType: '#56A8F5',
      fgFunction: '#56A8F5',
      scrollbarThumb: 'rgba(134, 138, 145, 0.3)',
    },
  },
  {
    id: 'idea-darcula',
    name: 'IntelliJ IDEA Darcula (Classic)',
    shortName: 'IDEA Darcula',
    badge: 'IntelliJ',
    family: 'idea',
    isDark: true,
    windowTitleSuffix: 'IntelliJ IDEA',
    languageLabel: 'Kotlin',
    defaultFont: "'JetBrains Mono', 'Consolas', 'Microsoft YaHei UI', monospace",
    tabIndicatorPos: 'bottom',
    colors: {
      bgEditor: '#2B2B2B',
      bgTitlebar: '#3C3F41',
      bgActivityBar: '#3C3F41',
      bgSidebar: '#3C3F41',
      bgTabBar: '#3C3F41',
      bgTabActive: '#4E5254',
      bgTabInactive: '#3C3F41',
      bgStatusBar: '#3C3F41',
      fgStatusBar: '#BBBBBB',
      bgInput: '#45494A',
      bgElevated: '#3C3F41',
      bgHover: '#4B5052',
      bgSelection: '#214283',
      bgLineHighlight: '#323232',
      border: '#323232',
      borderStrong: '#515151',
      accent: '#4A88C7',
      accentSoft: 'rgba(74, 136, 199, 0.22)',
      fgPrimary: '#A9B7C6',
      fgSecondary: '#808080',
      fgMuted: '#626569',
      fgLineNumber: '#606366',
      fgComment: '#808080',
      fgKeyword: '#CC7832',
      fgString: '#6A8759',
      fgType: '#FFC66D',
      fgFunction: '#FFC66D',
      scrollbarThumb: 'rgba(150, 150, 150, 0.3)',
    },
  },
  {
    id: 'idea-light',
    name: 'IntelliJ IDEA Light (New UI)',
    shortName: 'IDEA Light',
    badge: 'IntelliJ',
    family: 'idea',
    isDark: false,
    windowTitleSuffix: 'IntelliJ IDEA',
    languageLabel: 'Java 21',
    defaultFont: "'JetBrains Mono', 'Consolas', 'Microsoft YaHei UI', monospace",
    tabIndicatorPos: 'bottom',
    colors: {
      bgEditor: '#FFFFFF',
      bgTitlebar: '#F7F8FA',
      bgActivityBar: '#F7F8FA',
      bgSidebar: '#F7F8FA',
      bgTabBar: '#FFFFFF',
      bgTabActive: '#FFFFFF',
      bgTabInactive: '#FFFFFF',
      bgStatusBar: '#F7F8FA',
      fgStatusBar: '#383A42',
      bgInput: '#FFFFFF',
      bgElevated: '#F7F8FA',
      bgHover: '#EBECF0',
      bgSelection: '#D4E2FF',
      bgLineHighlight: '#F5F8FE',
      border: '#EBECF0',
      borderStrong: '#D3D5DB',
      accent: '#3574F0',
      accentSoft: 'rgba(53, 116, 240, 0.12)',
      fgPrimary: '#1D1F23',
      fgSecondary: '#5A5D6B',
      fgMuted: '#818594',
      fgLineNumber: '#AEB3C2',
      fgComment: '#8C8C8C',
      fgKeyword: '#0033B3',
      fgString: '#067D17',
      fgType: '#00627A',
      fgFunction: '#00627A',
      scrollbarThumb: 'rgba(120, 125, 140, 0.25)',
    },
  },
  {
    id: 'tokyo-night',
    name: 'Tokyo Night (Fleet / Neovim)',
    shortName: 'Tokyo Night',
    badge: 'VS Code',
    family: 'vscode',
    isDark: true,
    windowTitleSuffix: 'Code — Fleet',
    languageLabel: 'Go 1.24',
    defaultFont: "'JetBrains Mono', 'Cascadia Code', 'Microsoft YaHei UI', monospace",
    tabIndicatorPos: 'top',
    colors: {
      bgEditor: '#1A1B26',
      bgTitlebar: '#16161E',
      bgActivityBar: '#16161E',
      bgSidebar: '#16161E',
      bgTabBar: '#16161E',
      bgTabActive: '#1A1B26',
      bgTabInactive: '#16161E',
      bgStatusBar: '#16161E',
      fgStatusBar: '#787C99',
      bgInput: '#1F2335',
      bgElevated: '#1F2335',
      bgHover: '#292E42',
      bgSelection: '#283457',
      bgLineHighlight: '#1F2335',
      border: '#101014',
      borderStrong: '#292E42',
      accent: '#7AA2F7',
      accentSoft: 'rgba(122, 162, 247, 0.18)',
      fgPrimary: '#C0CAF5',
      fgSecondary: '#9AA5CE',
      fgMuted: '#565F89',
      fgLineNumber: '#3B4261',
      fgComment: '#565F89',
      fgKeyword: '#BB9AF7',
      fgString: '#9ECE6A',
      fgType: '#2AC3DE',
      fgFunction: '#7AA2F7',
      scrollbarThumb: 'rgba(86, 95, 137, 0.4)',
    },
  },
  {
    id: 'terminal-ghost',
    name: 'Windows Terminal / Ghost',
    shortName: 'Terminal Ghost',
    badge: 'Terminal',
    family: 'terminal',
    isDark: true,
    windowTitleSuffix: 'pwsh — Windows Terminal',
    languageLabel: 'PowerShell',
    defaultFont: "'Cascadia Mono', 'Consolas', 'Microsoft YaHei UI', monospace",
    tabIndicatorPos: 'top',
    colors: {
      bgEditor: '#0C0C0C',
      bgTitlebar: '#1A1A1A',
      bgActivityBar: '#111111',
      bgSidebar: '#111111',
      bgTabBar: '#1A1A1A',
      bgTabActive: '#0C0C0C',
      bgTabInactive: '#1A1A1A',
      bgStatusBar: '#111111',
      fgStatusBar: '#888888',
      bgInput: '#1A1A1A',
      bgElevated: '#171717',
      bgHover: '#242424',
      bgSelection: '#264F78',
      bgLineHighlight: '#161616',
      border: '#262626',
      borderStrong: '#333333',
      accent: '#3B78FF',
      accentSoft: 'rgba(59, 120, 255, 0.2)',
      fgPrimary: '#CCCCCC',
      fgSecondary: '#8A8A8A',
      fgMuted: '#5A5A5A',
      fgLineNumber: '#525252',
      fgComment: '#6A9955',
      fgKeyword: '#3B78FF',
      fgString: '#16C60C',
      fgType: '#61D6D6',
      fgFunction: '#F9F1A5',
      scrollbarThumb: 'rgba(110, 110, 110, 0.35)',
    },
  },
];

export function getThemeById(id: string): IdeTheme {
  return IDE_THEMES.find((t) => t.id === id) ?? IDE_THEMES[0];
}

export function applyThemeCssVars(theme: IdeTheme, opacity: number) {
  const root = document.documentElement;
  const c = theme.colors;
  root.style.setProperty('--bg-editor', c.bgEditor);
  root.style.setProperty('--bg-titlebar', c.bgTitlebar);
  root.style.setProperty('--bg-activity-bar', c.bgActivityBar);
  root.style.setProperty('--bg-sidebar', c.bgSidebar);
  root.style.setProperty('--bg-tab-bar', c.bgTabBar);
  root.style.setProperty('--bg-tab-active', c.bgTabActive);
  root.style.setProperty('--bg-tab-inactive', c.bgTabInactive);
  root.style.setProperty('--bg-status-bar', c.bgStatusBar);
  root.style.setProperty('--fg-status-bar', c.fgStatusBar);
  root.style.setProperty('--bg-input', c.bgInput);
  root.style.setProperty('--bg-elevated', c.bgElevated);
  root.style.setProperty('--bg-hover', c.bgHover);
  root.style.setProperty('--bg-selection', c.bgSelection);
  root.style.setProperty('--bg-line-highlight', c.bgLineHighlight);
  root.style.setProperty('--border', c.border);
  root.style.setProperty('--border-strong', c.borderStrong);
  root.style.setProperty('--accent', c.accent);
  root.style.setProperty('--accent-soft', c.accentSoft);
  root.style.setProperty('--fg-primary', c.fgPrimary);
  root.style.setProperty('--fg-secondary', c.fgSecondary);
  root.style.setProperty('--fg-muted', c.fgMuted);
  root.style.setProperty('--fg-line-number', c.fgLineNumber);
  root.style.setProperty('--fg-comment', c.fgComment);
  root.style.setProperty('--fg-keyword', c.fgKeyword);
  root.style.setProperty('--fg-string', c.fgString);
  root.style.setProperty('--fg-type', c.fgType);
  root.style.setProperty('--fg-function', c.fgFunction);
  root.style.setProperty('--scrollbar-thumb', c.scrollbarThumb);
  root.style.setProperty('--app-opacity', String(opacity));
  root.dataset.themeDark = theme.isDark ? 'true' : 'false';
}
