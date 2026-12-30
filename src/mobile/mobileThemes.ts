export interface MobileReadingTheme {
  id: string;
  name: string;
  shortName: string;
  isDark: boolean;
  bg: string;
  text: string;
  secondary: string;
  surface: string;
  border: string;
  accent: string;
}

export const MOBILE_READING_THEMES: MobileReadingTheme[] = [
  {
    id: 'paper-warm',
    name: '护眼米黄',
    shortName: '米黄',
    isDark: false,
    bg: '#F6EFE2',
    text: '#2C241B',
    secondary: '#7D705F',
    surface: '#EFE5D3',
    border: '#E3D7C1',
    accent: '#FA541C',
  },
  {
    id: 'paper-white',
    name: '纯净素白',
    shortName: '素白',
    isDark: false,
    bg: '#FFFFFF',
    text: '#1E1E22',
    secondary: '#7E828C',
    surface: '#F5F6F8',
    border: '#E7E8EC',
    accent: '#FA541C',
  },
  {
    id: 'paper-green',
    name: '豆沙护眼',
    shortName: '豆沙',
    isDark: false,
    bg: '#DCECD8',
    text: '#213322',
    secondary: '#5C735D',
    surface: '#CEE3C9',
    border: '#BCD4B7',
    accent: '#2F855A',
  },
  {
    id: 'paper-parchment',
    name: '复古羊皮',
    shortName: '羊皮',
    isDark: false,
    bg: '#E8DEC8',
    text: '#33291E',
    secondary: '#736451',
    surface: '#DDD1B8',
    border: '#CBBDA1',
    accent: '#C85A17',
  },
  {
    id: 'night-soft',
    name: '深夜柔灰',
    shortName: '夜灰',
    isDark: true,
    bg: '#1A1B1E',
    text: '#B2B5BC',
    secondary: '#6B6E76',
    surface: '#24262B',
    border: '#32353D',
    accent: '#FF6A3D',
  },
  {
    id: 'night-oled',
    name: '纯黑 OLED',
    shortName: '纯黑',
    isDark: true,
    bg: '#000000',
    text: '#9A9DA6',
    secondary: '#555861',
    surface: '#121316',
    border: '#22242A',
    accent: '#FF6A3D',
  },
];

export function getMobileTheme(id?: string): MobileReadingTheme {
  return MOBILE_READING_THEMES.find((t) => t.id === id) ?? MOBILE_READING_THEMES[0];
}

export interface AppChromeColors {
  bg: string;
  card: string;
  text: string;
  secondary: string;
  muted: string;
  border: string;
  input: string;
  accent: string;
  accentSoft: string;
}

export function getAppChromeColors(isDark: boolean): AppChromeColors {
  if (isDark) {
    return {
      bg: '#121316',
      card: '#1C1E23',
      text: '#E5E7EB',
      secondary: '#A1A7B3',
      muted: '#6E7480',
      border: '#2A2D35',
      input: '#23262D',
      accent: '#FF6A3D',
      accentSoft: 'rgba(255, 106, 61, 0.16)',
    };
  }
  return {
    bg: '#F7F7F8',
    card: '#FFFFFF',
    text: '#1A1A1F',
    secondary: '#5A5E66',
    muted: '#8E939E',
    border: '#E9EAEE',
    input: '#F2F3F5',
    accent: '#FA541C',
    accentSoft: 'rgba(250, 84, 28, 0.12)',
  };
}

export interface BookCoverStyle {
  from: string;
  to: string;
  accent: string;
  spine: string;
}

const COVER_PALETTES: BookCoverStyle[] = [
  { from: '#2F4858', to: '#1C2E3A', accent: '#86BBD8', spine: 'rgba(255,255,255,0.12)' },
  { from: '#6D3B47', to: '#43202A', accent: '#E8A598', spine: 'rgba(255,255,255,0.10)' },
  { from: '#3A5A40', to: '#233828', accent: '#A3B18A', spine: 'rgba(255,255,255,0.12)' },
  { from: '#4A4E69', to: '#2B2E43', accent: '#C9ADA7', spine: 'rgba(255,255,255,0.12)' },
  { from: '#8C4A27', to: '#5A2C14', accent: '#F2CC8F', spine: 'rgba(255,255,255,0.12)' },
  { from: '#1F5673', to: '#103447', accent: '#9AD4D6', spine: 'rgba(255,255,255,0.14)' },
  { from: '#5B4B8A', to: '#352A54', accent: '#D0C4F7', spine: 'rgba(255,255,255,0.12)' },
  { from: '#7F5539', to: '#4D3220', accent: '#E6CCB2', spine: 'rgba(255,255,255,0.12)' },
];

export function getBookCoverStyle(seed: string): BookCoverStyle {
  let hash = 0;
  const s = seed || 'Reader';
  for (let i = 0; i < s.length; i++) {
    hash = (hash * 31 + s.charCodeAt(i)) | 0;
  }
  const idx = Math.abs(hash) % COVER_PALETTES.length;
  return COVER_PALETTES[idx];
}

export function computeBookProgressPct(book: {
  totalChapters: number;
  currentChapter: number;
  scrollRatio: number;
}): { pct: number; barPct: number; started: boolean; safeChapter: number } {
  const total = Number.isFinite(book.totalChapters) ? Math.floor(book.totalChapters) : 0;
  if (total <= 0) {
    return { pct: 0, barPct: 0, started: false, safeChapter: 0 };
  }
  const rawChapter = Number.isFinite(book.currentChapter) ? Math.floor(book.currentChapter) : 0;
  const safeChapter = Math.max(0, Math.min(rawChapter, total - 1));
  const ratio = Number.isFinite(book.scrollRatio)
    ? Math.max(0, Math.min(1, book.scrollRatio))
    : 0;
  const started = safeChapter > 0 || ratio > 0.001;

  let pct: number;
  if (safeChapter === total - 1 && (ratio >= 0.98 || (total > 1 && ratio === 0))) {
    pct = 100;
  } else {
    pct = Math.max(0, Math.min(100, Math.round(((safeChapter + ratio) / total) * 100)));
  }

  const barPct = started ? Math.max(1, pct) : 0;
  return { pct: barPct, barPct, started, safeChapter };
}
