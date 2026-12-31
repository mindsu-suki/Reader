import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open, save } from '@tauri-apps/plugin-dialog';

export type ResizeDir =
  | 'East'
  | 'North'
  | 'NorthEast'
  | 'NorthWest'
  | 'South'
  | 'SouthEast'
  | 'SouthWest'
  | 'West';
import {
  AiAskResponse,
  AiChapterSummaryResult,
  AiChatTurn,
  AiGeneratedSourceRules,
  AiMemorySyncResult,
  AiModelInfo,
  AiRecommendResult,
  AiRefineResult,
  AiTestResult,
  AiTextResult,
  AiUsageStats,
  AppBootstrap,
  AppSettings,
  BookAiMemory,
  BookMemoryIndex,
  BookMeta,
  BookSource,
  Bookmark,
  ChapterContent,
  ChapterMemoryEntry,
  ChapterMeta,
  CustomFontMeta,
  LegadoShelfItem,
  MemoryCharacter,
  MemoryClue,
  MemoryFaction,
  RagCitation,
  RuleTestPreview,
  SearchResultItem,
  SourceHealthResult,
  TextSearchHit,
} from '../types/reader';
import type {
  CharacterListResponse,
  CharacterDetailResponse,
  EventListResponse,
  RelationshipGraphResponse,
  UpdateCharacterRequest,
  MemoryChangeListResponse,
  AiAskRequest,
  AiRecapResult,
  RebuildEstimate,
  RebuildStatus,
  KnowledgeBase,
  StoryEvent,
} from '../types/reader';
import { sanitizeAppSettings } from '../utils/settingsSanitize';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function isMobileRuntime(): boolean {
  if (typeof window !== 'undefined') {
    if (new URLSearchParams(window.location.search).get('mobile') === '1') {
      return true;
    }
  }
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
}

export const DEFAULT_SETTINGS: AppSettings = {
  themeId: 'idea-new-dark',
  bgColor: '#1E1F22',
  textColor: '#BCBEC4',
  titleColor: '#7A7E85',
  bgOpacity: 1.0,
  textOpacity: 0.95,
  fontFamily: "'JetBrains Mono', 'Consolas', 'Microsoft YaHei UI', monospace",
  fontSize: 13,
  lineHeight: 1.65,
  letterSpacing: 0,
  paragraphGap: 6,
  paddingX: 14,
  paddingY: 10,
  paddingLeft: null,
  paddingRight: null,
  textIndent: false,
  showBorder: false,
  showChapterTitle: true,
  showProgressHint: false,
  prefixStyle: 'none',
  alwaysOnTop: true,
  skipTaskbar: false,
  clickToPage: false,
  enableMouseLrHide: true,
  hideOnMouseLeave: false,
  bossHotkey: 'Alt+H',
  pageUpHotkey: 'W',
  pageDownHotkey: 'S',
  toggleToolbarHotkey: 'F11',
  prevChapterHotkey: 'ArrowLeft',
  nextChapterHotkey: 'ArrowRight',
  autoScrollHotkey: 'Space',
  toggleTopHotkey: 'Ctrl+T',
  autoScrollSpeed: 32,
  autoPageInterval: 4.0,
  autoPageMode: 'fixed',
  autoPageCharsPerMin: 450,
  autoPageSecPerLine: 1.2,
  autoPageMinInterval: 1.5,
  autoPageMaxInterval: 45.0,
  autoPageExtraPause: 0.5,
  autoPageShowCountdown: true,
  mobileThemeId: 'paper-warm',
  mobilePageTurnMode: 'slide',
  mobileFontSize: 19,
  mobileLineHeight: 1.85,
  mobileParagraphGap: 14,
  mobilePaddingX: 20,
  mobilePaddingLeft: null,
  mobilePaddingRight: null,
  mobileFontFamily: 'serif',
  mobileFontWeight: 400,
  mobileBrightness: 1.0,
  mobileKeepScreenOn: true,
  mobileSkipFirstIndent: false,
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
  enableBuiltinAdClean: true,
  customCleanRules: [],
  chapterRegex: '',
  proxyUrl: '',
  legadoServerUrl: 'http://192.168.1.100:1122',
  activeBookId: 'demo-guide',
  aiBaseUrl: '',
  aiApiKey: '',
  aiModel: '',
  aiMemoryModel: '',
  aiAutoMemoryEnabled: true,
  aiAutoMemoryBatchSize: 1,
  aiDailyCallLimit: 100,
  aiMaxContextChars: 12000,
  aiTemperature: 0.5,
};

const MOCK_DEMO_BOOK: BookMeta = {
  id: 'demo-guide',
  title: 'Reader 悬浮窗使用指南',
  author: 'Reader',
  kind: 'demo',
  pathOrUrl: '',
  sourceId: null,
  sourceName: '内置说明',
  disguiseFilename: 'Main.java',
  totalChapters: 3,
  currentChapter: 0,
  scrollRatio: 0,
  lastReadAt: new Date().toISOString(),
  bookmarks: [],
  legadoServer: null,
};

const MOCK_CHAPTERS: ChapterMeta[] = [
  { index: 0, title: '第1章 悬浮窗融入 IDE 指南', url: '', cached: true },
  { index: 1, title: '第2章 笔趣阁与无广告书源抓取', url: '', cached: true },
  { index: 2, title: '第3章 快捷键与隐身操控', url: '', cached: true },
];

const MOCK_CONTENTS: Record<number, ChapterContent> = {
  0: {
    bookId: 'demo-guide',
    chapterIndex: 0,
    title: '第1章 悬浮窗融入 IDE 指南',
    paragraphs: [
      '欢迎使用 Reader 极简悬浮窗版！整个窗口无边框、无外阴影、默认隐藏菜单栏，不遮挡一行文字，可直接自由贴合到 IntelliJ IDEA / VS Code 的编辑器空白区、底部控制台或代码旁边。',
      '聚焦本窗口时按【F11】可切换显示/隐藏顶部常驻菜单栏（拖拽移动窗口、切换配色、打开目录与设置）；按右键同样可打开快捷菜单。内置 10 套精准对齐真实 IDE 的配色、字体与字号预设。',
      '如果背景色与你正在用的 IDE 有一丁点色差，按右键 →「外观与配色设置」可以直接微调背景色 HEX、文字色 HEX、字体、字号、行高与内边距，实现肉眼零边界无缝融入。',
      '按住窗口四条边或四个角可以任意拉伸大小（最小支持缩成单行/双行极窄条）；小窗口下按【W / S】会严格按行精准翻页，绝不裁切文字，下一页永远精准落在当前最后一行的下一行。',
    ],
    rawCharCount: 342,
    cleanedAdsCount: 0,
    fromCache: true,
  },
  1: {
    bookId: 'demo-guide',
    chapterIndex: 1,
    title: '第2章 笔趣阁与无广告书源抓取',
    paragraphs: [
      '右键 →「笔趣阁搜书 / URL 直连」：支持多书源并发搜书，或者直接粘贴任意小说网站的目录页链接，Rust 后端会自动识别 GBK/UTF-8 编码、提取目录、剥离所有弹窗/水印/推广广告，统一按你当前的悬浮窗样式纯净显示。',
      '右键 →「书源管理」：内置多套笔趣阁与中文小说站模板，支持一键批量测速、一键改域名、兼容导入原版 Reader 的 bs.json，还带实时规则调试器。',
      '翻页时自动缓存已读章节并在后台静默预加载下一章；同时支持本地 TXT（自动防乱码）、EPUB 电子书直接拖入窗口打开，以及局域网 Legado 开源阅读同步。',
    ],
    rawCharCount: 256,
    cleanedAdsCount: 0,
    fromCache: true,
  },
  2: {
    bookId: 'demo-guide',
    chapterIndex: 2,
    title: '第3章 快捷键与隐身操控',
    paragraphs: [
      '【滚轮 / W / S】鼠标滚轮上下滚动，或按默认 W 上一页 / S 下一页（仅聚焦本窗口时生效，可在设置中自定义），均严格按行翻页、自动隐藏底部显示不全的半行文字，下一页正好接续当前最后一行的下一行；【← / →】切换上一章 / 下一章。',
      '【直接拖拽移动 & F11 常驻菜单栏】阅读区禁止选中文字，按住正文任意位置拖动即可直接移动悬浮窗；聚焦本窗口时按【F11】显示 / 隐藏顶部常驻菜单栏（不再因鼠标经过顶部误弹出）。',
      '【Alt + H】系统级全局老板键（任意软件焦点下秒隐/秒显）；【Ctrl + 滚轮】调背景透明度，【Alt + 滚轮】调文字透明度，【空格键】开启/暂停自动翻页，【Ctrl + T】切换置顶，所有快捷键均可在「外观与设置 → 快捷键设置」自由配置。',
    ],
    rawCharCount: 210,
    cleanedAdsCount: 0,
    fromCache: true,
  },
};

const MOCK_SOURCES: BookSource[] = [
  {
    id: 'preset-xbqg777',
    name: '新笔趣阁 (通用模板)',
    host: 'https://www.xbqg777.com',
    group: '笔趣阁系列',
    enabled: true,
    searchUrl: 'https://www.xbqg777.com/search?keyword=%s',
    searchMethod: 'GET',
    searchParams: '',
    charset: 'utf-8',
    bookNameRule: 'div.title',
    bookUrlRule: 'div.card > a::attr(href)',
    bookAuthorRule: 'div.author',
    chapterPageRule: '',
    chapterTitleRule: 'div.chapter.container ol li a',
    chapterUrlRule: 'div.chapter.container ol li a::attr(href)',
    chapterNextUrlRule: '',
    contentRule: '#article',
    contentNextUrlRule: '',
    contentNextKeyword: '',
    contentFilterRegex: '',
  },
  {
    id: 'preset-bqquge',
    name: '笔趣阁 (bqquge)',
    host: 'https://www.bqquge.org',
    group: '笔趣阁系列',
    enabled: true,
    searchUrl: 'https://www.bqquge.org/s?q=%s',
    searchMethod: 'GET',
    searchParams: '',
    charset: 'utf-8',
    bookNameRule: '.bookbox h4.bookname a',
    bookUrlRule: '.bookbox h4.bookname a::attr(href)',
    bookAuthorRule: '.bookbox .author',
    chapterPageRule: '',
    chapterTitleRule: '.listmain dl dd a',
    chapterUrlRule: '.listmain dl dd a::attr(href)',
    chapterNextUrlRule: '',
    contentRule: '#chaptercontent, #content',
    contentNextUrlRule: '',
    contentNextKeyword: '',
    contentFilterRegex: '',
  },
];

const PREVIEW_SETTINGS_KEY = 'reader-v41-preview-settings';
const PREVIEW_AI_MEMORY_KEY = 'reader-v44-preview-ai-memory';
const PREVIEW_AI_USAGE_KEY = 'reader-v44-preview-ai-usage';
const LOCAL_IMPORT_CHUNK_SIZE = 512 * 1024;

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const subChunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += subChunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + subChunkSize));
  }
  return btoa(binary);
}

async function importLocalBytesChunked<T>(
  kind: 'book' | 'font',
  filename: string,
  bytes: Uint8Array,
): Promise<T> {
  const uploadId = await invoke<string>('begin_local_import', { kind });
  try {
    for (let offset = 0; offset < bytes.length; offset += LOCAL_IMPORT_CHUNK_SIZE) {
      const chunk = bytes.subarray(offset, offset + LOCAL_IMPORT_CHUNK_SIZE);
      await invoke<number>('append_local_import_chunk', {
        uploadId,
        chunkBase64: uint8ToBase64(chunk),
      });
    }
    const finishCommand =
      kind === 'book' ? 'finish_local_book_import' : 'finish_custom_font_import';
    return await invoke<T>(finishCommand, { uploadId, filename });
  } catch (err) {
    try {
      await invoke('abort_local_import', { uploadId }).catch(() => undefined);
    } catch {
      // Ignore cleanup failure so the original import error is rethrown.
    }
    throw err;
  }
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function emptyPreviewUsage(): AiUsageStats {
  return {
    date: todayIsoDate(),
    todayCalls: 0,
    todayPromptTokens: 0,
    todayCompletionTokens: 0,
    totalCalls: 0,
    totalPromptTokens: 0,
    totalCompletionTokens: 0,
  };
}

function safeReadStorage<T>(key: string, fallback: T): T {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWriteStorage(key: string, value: unknown): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota / restricted context errors in preview mode
  }
}

function safeRemoveStorage(key: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function readPreviewUsage(): AiUsageStats {
  const saved = safeReadStorage<unknown>(PREVIEW_AI_USAGE_KEY, null);
  if (!isPlainObject(saved)) return emptyPreviewUsage();
  const today = todayIsoDate();
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  const sameDay = saved.date === today;
  return {
    date: today,
    todayCalls: sameDay ? num(saved.todayCalls) : 0,
    todayPromptTokens: sameDay ? num(saved.todayPromptTokens) : 0,
    todayCompletionTokens: sameDay ? num(saved.todayCompletionTokens) : 0,
    totalCalls: num(saved.totalCalls),
    totalPromptTokens: num(saved.totalPromptTokens),
    totalCompletionTokens: num(saved.totalCompletionTokens),
  };
}

function recordPreviewUsage(
  promptTokens: number,
  completionTokens: number,
  countCall = true,
): AiUsageStats {
  const cur = readPreviewUsage();
  const next: AiUsageStats = {
    date: cur.date,
    todayCalls: cur.todayCalls + (countCall ? 1 : 0),
    todayPromptTokens: cur.todayPromptTokens + promptTokens,
    todayCompletionTokens: cur.todayCompletionTokens + completionTokens,
    totalCalls: cur.totalCalls + (countCall ? 1 : 0),
    totalPromptTokens: cur.totalPromptTokens + promptTokens,
    totalCompletionTokens: cur.totalCompletionTokens + completionTokens,
  };
  safeWriteStorage(PREVIEW_AI_USAGE_KEY, next);
  return next;
}

function readPreviewMemoryMap(): Record<string, BookAiMemory> {
  const raw = safeReadStorage<unknown>(PREVIEW_AI_MEMORY_KEY, {});
  if (!isPlainObject(raw)) return {};
  const map: Record<string, BookAiMemory> = {};
  for (const [bookId, rawMem] of Object.entries(raw)) {
    map[bookId] = normalizePreviewBookMemory(rawMem, bookId);
  }
  return map;
}

function toFiniteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function toStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

export function normalizePreviewBookMemory(raw: unknown, bookId: string): BookAiMemory {
  const rec = isPlainObject(raw) ? raw : {};
  const chapters: Record<string, ChapterMemoryEntry> = {};
  if (isPlainObject(rec.chapters)) {
    for (const [key, entry] of Object.entries(rec.chapters)) {
      if (!isPlainObject(entry)) continue;
      if (typeof entry.chapterIndex !== 'number' || !Number.isFinite(entry.chapterIndex)) continue;
      chapters[key] = {
        chapterIndex: entry.chapterIndex,
        chapterTitle: typeof entry.chapterTitle === 'string' ? entry.chapterTitle : '',
        summary: typeof entry.summary === 'string' ? entry.summary : '',
        keyEvents: toStringArray(entry.keyEvents),
        charactersMentioned: toStringArray(entry.charactersMentioned),
        updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : '',
      };
    }
  }
  const characters: MemoryCharacter[] = Array.isArray(rec.characters)
    ? rec.characters.filter(isPlainObject).map((c) => ({
        name: typeof c.name === 'string' ? c.name : '',
        aliases: toStringArray(c.aliases),
        role: typeof c.role === 'string' ? c.role : '',
        status: typeof c.status === 'string' ? c.status : '',
        firstChapter: toFiniteNumber(c.firstChapter),
        lastChapter: toFiniteNumber(c.lastChapter),
      }))
    : [];
  const factions: MemoryFaction[] = Array.isArray(rec.factions)
    ? rec.factions.filter(isPlainObject).map((f) => ({
        name: typeof f.name === 'string' ? f.name : '',
        description: typeof f.description === 'string' ? f.description : '',
        lastChapter: toFiniteNumber(f.lastChapter),
      }))
    : [];
  const clues: MemoryClue[] = Array.isArray(rec.clues)
    ? rec.clues.filter(isPlainObject).map((c) => ({
        title: typeof c.title === 'string' ? c.title : '',
        detail: typeof c.detail === 'string' ? c.detail : '',
        status: typeof c.status === 'string' ? c.status : '',
        firstChapter: toFiniteNumber(c.firstChapter),
        lastChapter: toFiniteNumber(c.lastChapter),
      }))
    : [];
  return {
    bookId,
    updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : '',
    chapters,
    characters,
    factions,
    clues,
  };
}

function writePreviewMemoryMap(map: Record<string, BookAiMemory>): void {
  safeWriteStorage(PREVIEW_AI_MEMORY_KEY, map);
}

function emptyPreviewBookMemory(bookId: string): BookAiMemory {
  return {
    bookId,
    updatedAt: '',
    chapters: {},
    characters: [],
    factions: [],
    clues: [],
  };
}

function buildPreviewMemoryIndex(bookId: string, mem: BookAiMemory): BookMemoryIndex {
  const memorizedChapters = Object.values(mem.chapters)
    .map((entry) => entry.chapterIndex)
    .filter((idx) => Number.isInteger(idx) && idx >= 0)
    .sort((a, b) => a - b);
  return {
    bookId,
    memorizedChapters: Array.from(new Set(memorizedChapters)),
    totalMemorized: new Set(memorizedChapters).size,
    charactersCount: mem.characters.length,
    cluesCount: mem.clues.length,
    updatedAt: mem.updatedAt,
  };
}

function filterPreviewMemoryByChapter(
  mem: BookAiMemory,
  maxChapterIndex?: number,
): BookAiMemory {
  if (maxChapterIndex === undefined || !Number.isFinite(maxChapterIndex)) {
    return {
      ...mem,
      chapters: { ...mem.chapters },
      characters: mem.characters.map((c) => ({ ...c, aliases: [...c.aliases] })),
      factions: mem.factions.map((f) => ({ ...f })),
      clues: mem.clues.map((c) => ({ ...c })),
    };
  }
  const cap = Math.max(0, Math.floor(maxChapterIndex));
  const chapters: Record<string, ChapterMemoryEntry> = {};
  for (const [key, entry] of Object.entries(mem.chapters)) {
    if (entry.chapterIndex <= cap) {
      chapters[key] = entry;
    }
  }
  return {
    bookId: mem.bookId,
    updatedAt: mem.updatedAt,
    chapters,
    characters: mem.characters
      .filter((c) => c.firstChapter <= cap)
      .map((c) => ({ ...c, aliases: [...c.aliases], lastChapter: Math.min(c.lastChapter, cap) })),
    factions: mem.factions
      .filter((f) => f.lastChapter <= cap)
      .map((f) => ({ ...f })),
    clues: mem.clues
      .filter((c) => c.firstChapter <= cap)
      .map((c) => ({ ...c, lastChapter: Math.min(c.lastChapter, cap) })),
  };
}

function buildPreviewChapterEntry(chapterIndex: number, now: string): ChapterMemoryEntry {
  const mock = MOCK_CONTENTS[chapterIndex];
  const chapterTitle =
    mock?.title ?? MOCK_CHAPTERS[chapterIndex]?.title ?? `第${chapterIndex + 1}章`;
  const lead = mock?.paragraphs[0] ?? `本节记录了《${chapterTitle}》的关键情节与信息脉络。`;
  const summary =
    chapterIndex === 0
      ? '介绍 Reader 无边框悬浮窗融入 IntelliJ IDEA / VS Code 的核心方式，以及 F11 菜单栏、配色微调和按行精准翻页能力。'
      : chapterIndex === 1
        ? '说明多书源并发搜书、URL 智能直连抓取、GBK/UTF-8 编码识别与广告净化机制，以及本地 TXT/EPUB 与 Legado 同步。'
        : chapterIndex === 2
          ? '梳理阅读区拖拽移动、W/S 按行翻页、←/→ 切章、Alt+H 全局老板键、Ctrl/Alt 滚轮调透明度与自动阅读快捷键。'
          : `${lead.slice(0, 72)}（预览模拟摘要）`;
  const keyEvents =
    chapterIndex === 0
      ? ['极客读者启用悬浮窗引擎贴合 IDE 空白区', '确认 F11 切换常驻菜单栏与外观微调入口', '了解按行精准翻页算法']
      : chapterIndex === 1
        ? ['配置多书源并测试 URL 智能直连抓取', '启用广告过滤与编码自动识别', '支持本地电子书与 Legado 同步']
        : chapterIndex === 2
          ? ['掌握 W/S 按行翻页与 ←/→ 切章', '绑定 Alt+H 老板键与 Ctrl+T 置顶', '开启自动阅读并按需调整透明度']
          : [`梳理「${chapterTitle}」主要事件`, '更新角色与设定关联线索'];
  return {
    chapterIndex,
    chapterTitle,
    summary,
    keyEvents,
    charactersMentioned: ['极客读者', '悬浮窗引擎'],
    updatedAt: now,
  };
}

function rebuildPreviewEntities(mem: BookAiMemory): void {
  const indices = Object.values(mem.chapters)
    .map((c) => c.chapterIndex)
    .filter((i) => Number.isInteger(i) && i >= 0)
    .sort((a, b) => a - b);
  if (indices.length === 0) {
    mem.characters = [];
    mem.factions = [];
    mem.clues = [];
    return;
  }
  const minCh = indices[0];
  const maxCh = indices[indices.length - 1];
  mem.characters = [
    {
      name: '极客读者',
      aliases: ['开发者', '隐身读者'],
      role: '核心使用者',
      status: '活跃',
      firstChapter: minCh,
      lastChapter: maxCh,
    },
    {
      name: '悬浮窗引擎',
      aliases: ['无边框窗口', '阅读内核'],
      role: '核心模块',
      status: '运行中',
      firstChapter: minCh,
      lastChapter: maxCh,
    },
  ];
  mem.factions = [
    {
      name: 'IDE 隐身阵营',
      description: '融合 IntelliJ IDEA / VS Code 主题色、字体与热键操控的纯净阅读体系。',
      lastChapter: maxCh,
    },
  ];
  mem.clues = [
    {
      title: '按行精准翻页算法',
      detail: '依据当前窗口高度与行高只展示完整整数行，下一页严格接续当前末行之后。',
      status: maxCh >= 2 ? '已验证' : '初步揭示',
      firstChapter: minCh,
      lastChapter: maxCh,
    },
  ];
}

export const api = {
  async bootstrap(): Promise<AppBootstrap> {
    if (!isTauriRuntime()) {
      const saved = safeReadStorage<unknown>(PREVIEW_SETTINGS_KEY, null);
      const settings = sanitizeAppSettings(saved, DEFAULT_SETTINGS);
      return {
        settings,
        books: [MOCK_DEMO_BOOK],
        sources: MOCK_SOURCES,
        dataDir: '(Browser Preview Mode)',
      };
    }
    return invoke<AppBootstrap>('bootstrap_app');
  },

  async saveSettings(settings: AppSettings): Promise<void> {
    if (!isTauriRuntime()) {
      safeWriteStorage(PREVIEW_SETTINGS_KEY, settings);
      return;
    }
    return invoke('save_settings', { settings });
  },

  async pickLocalBookFile(): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    const selected = await open({
      multiple: false,
      filters: [{ name: '电子书 (TXT / EPUB)', extensions: ['txt', 'epub'] }],
    });
    return typeof selected === 'string' ? selected : null;
  },

  async pickSaveTxtFile(defaultName: string): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    const safeName = defaultName.replace(/[/\\:*?"<>|]/g, '').trim() || 'export';
    return save({
      defaultPath: `${safeName}.txt`,
      ...(isMobileRuntime()
        ? {}
        : { filters: [{ name: '纯文本文件', extensions: ['txt'] }] }),
    });
  },

  async importLocalBook(path: string): Promise<BookMeta> {
    if (!isTauriRuntime()) {
      throw new Error('浏览器预览模式不支持导入本地文件，请在桌面端使用。');
    }
    return invoke<BookMeta>('import_local_book', { path });
  },

  async importLocalBookBytes(filename: string, bytes: Uint8Array): Promise<BookMeta> {
    if (!isTauriRuntime()) {
      throw new Error('浏览器预览模式不支持导入本地文件，请在客户端使用。');
    }
    if (isMobileRuntime()) {
      return importLocalBytesChunked<BookMeta>('book', filename, bytes);
    }
    return invoke<BookMeta>('import_local_book_bytes', bytes, {
      headers: { 'x-file-name': encodeURIComponent(filename) },
    });
  },

  async importCustomFontBytes(filename: string, bytes: Uint8Array): Promise<CustomFontMeta> {
    if (!isTauriRuntime()) {
      throw new Error('浏览器预览模式不支持导入本地字体，请在客户端使用。');
    }
    if (isMobileRuntime()) {
      return importLocalBytesChunked<CustomFontMeta>('font', filename, bytes);
    }
    return invoke<CustomFontMeta>('import_custom_font_bytes', bytes, {
      headers: { 'x-file-name': encodeURIComponent(filename) },
    });
  },

  async listCustomFonts(): Promise<CustomFontMeta[]> {
    if (!isTauriRuntime()) return [];
    return invoke<CustomFontMeta[]>('list_custom_fonts');
  },

  async readCustomFontBytes(fontId: string): Promise<ArrayBuffer> {
    if (!isTauriRuntime()) {
      throw new Error('浏览器预览模式不支持读取自定义字体');
    }
    return invoke<ArrayBuffer>('read_custom_font_bytes', { fontId });
  },

  async deleteCustomFont(fontId: string): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke<void>('delete_custom_font', { fontId });
  },

  async addOnlineBook(payload: {
    sourceId: string;
    title: string;
    author: string;
    bookUrl: string;
  }): Promise<BookMeta> {
    if (!isTauriRuntime()) {
      throw new Error('浏览器预览模式不支持抓取在线书籍，请在桌面端使用。');
    }
    return invoke<BookMeta>('add_online_book', payload);
  },

  async addSmartUrlBook(tocUrl: string): Promise<BookMeta> {
    if (!isTauriRuntime()) {
      throw new Error('浏览器预览模式不支持 URL 智能直连抓取，请在桌面端使用。');
    }
    return invoke<BookMeta>('add_smart_url_book', { tocUrl });
  },

  async getBookChapters(bookId: string): Promise<ChapterMeta[]> {
    if (!isTauriRuntime()) return MOCK_CHAPTERS;
    return invoke<ChapterMeta[]>('get_book_chapters', { bookId });
  },

  async refreshBookChapters(bookId: string): Promise<ChapterMeta[]> {
    if (!isTauriRuntime()) return MOCK_CHAPTERS;
    return invoke<ChapterMeta[]>('refresh_book_chapters', { bookId });
  },

  async getChapterContent(
    bookId: string,
    chapterIndex: number,
    forceRefresh = false,
  ): Promise<ChapterContent> {
    if (!isTauriRuntime()) {
      return MOCK_CONTENTS[chapterIndex] ?? MOCK_CONTENTS[0];
    }
    return invoke<ChapterContent>('get_chapter_content', {
      bookId,
      chapterIndex,
      forceRefresh,
    });
  },

  async updateBookProgress(
    bookId: string,
    chapterIndex: number,
    scrollRatio: number,
    chapterTitle?: string,
  ): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke('update_book_progress', {
      bookId,
      chapterIndex,
      scrollRatio,
      chapterTitle,
    });
  },

  async addBookmark(payload: {
    bookId: string;
    chapterIndex: number;
    chapterTitle: string;
    scrollRatio: number;
    snippet: string;
  }): Promise<Bookmark> {
    if (!isTauriRuntime()) {
      return { id: String(Date.now()), ...payload, createdAt: new Date().toISOString() };
    }
    return invoke<Bookmark>('add_bookmark', payload);
  },

  async removeBookmark(bookId: string, bookmarkId: string): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke('remove_bookmark', { bookId, bookmarkId });
  },

  async removeBook(bookId: string): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke('remove_book', { bookId });
  },

  async exportBookTxt(bookId: string, targetPath: string): Promise<number> {
    if (!isTauriRuntime()) {
      throw new Error('浏览器预览模式不支持导出 TXT，请在桌面端使用。');
    }
    return invoke<number>('export_book_txt', { bookId, targetPath });
  },

  async exportBookTxtMobile(
    bookId: string,
  ): Promise<{ path: string; filename: string; chapterCount: number; content?: string | null }> {
    if (!isTauriRuntime()) {
      throw new Error('浏览器预览模式不支持导出 TXT，请在客户端使用。');
    }
    return invoke<{
      path: string;
      filename: string;
      chapterCount: number;
      content?: string | null;
    }>('export_book_txt_mobile', { bookId });
  },

  async validateRegexPattern(pattern: string): Promise<string | null> {
    const trimmed = pattern.trim();
    if (!trimmed) return null;
    if (isTauriRuntime()) {
      try {
        await invoke<void>('validate_regex_pattern', { pattern: trimmed });
        return null;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    }
    try {
      const previewPat = trimmed.replace(/^\(\?[imsxU-]+\)/, '');
      const re = new RegExp(previewPat);
      if (re.test('')) {
        return '正则不能匹配空字符串';
      }
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  },

  async searchInBook(bookId: string, keyword: string): Promise<TextSearchHit[]> {
    if (!isTauriRuntime()) {
      return MOCK_CHAPTERS.flatMap((ch) => {
        const found = MOCK_CONTENTS[ch.index]?.paragraphs.find((p) => p.includes(keyword));
        return found ? [{ chapterIndex: ch.index, chapterTitle: ch.title, snippet: found.slice(0, 70) }] : [];
      });
    }
    return invoke<TextSearchHit[]>('search_in_book', { bookId, keyword });
  },

  async searchOnlineBooks(keyword: string, sourceId?: string): Promise<SearchResultItem[]> {
    if (!isTauriRuntime()) {
      return [
        {
          sourceId: 'preset-xbqg777',
          sourceName: '新笔趣阁 (预览模拟)',
          title: `${keyword}（示例结果）`,
          author: '演示作者',
          bookUrl: 'https://www.xbqg777.com/book/demo/',
        },
      ];
    }
    return invoke<SearchResultItem[]>('search_online_books', { keyword, sourceId });
  },

  async saveBookSources(sources: BookSource[]): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke('save_book_sources', { sources });
  },

  async resetPresetSources(): Promise<BookSource[]> {
    if (!isTauriRuntime()) return MOCK_SOURCES;
    return invoke<BookSource[]>('reset_preset_sources');
  },

  async importSourcesJson(jsonContent: string): Promise<BookSource[]> {
    if (!isTauriRuntime()) {
      const trimmed = jsonContent.trim();
      if (!trimmed) {
        throw new Error('书源 JSON 内容不能为空');
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch (err) {
        throw new Error(
          `书源 JSON 格式无效：${err instanceof Error ? err.message : String(err)}`,
        );
      }
      const list = Array.isArray(parsed)
        ? parsed
        : parsed !== null && typeof parsed === 'object'
          ? [parsed]
          : null;
      if (!list || list.length === 0) {
        throw new Error('书源 JSON 必须为非空数组或有效的书源对象');
      }
      const str = (v: unknown) => (typeof v === 'string' ? v : '');
      return list.map((item, idx): BookSource => {
        if (item === null || typeof item !== 'object' || Array.isArray(item)) {
          throw new Error(`第 ${idx + 1} 条书源必须是对象`);
        }
        const rec = item as Record<string, unknown>;
        const name = str(rec.name).trim() || str(rec.bookSourceName).trim();
        const host = str(rec.host).trim() || str(rec.bookSourceUrl).trim() || str(rec.url).trim();
        if (!name && !host) {
          throw new Error(`第 ${idx + 1} 条书源缺少 name/host 字段`);
        }
        return {
          id: str(rec.id).trim() || `preview-import-${Date.now()}-${idx}`,
          name: name || host,
          host,
          group: str(rec.group) || '导入书源',
          enabled: typeof rec.enabled === 'boolean' ? rec.enabled : true,
          searchUrl: str(rec.searchUrl),
          searchMethod: str(rec.searchMethod) || 'GET',
          searchParams: str(rec.searchParams),
          charset: str(rec.charset) || 'utf-8',
          bookNameRule: str(rec.bookNameRule),
          bookUrlRule: str(rec.bookUrlRule),
          bookAuthorRule: str(rec.bookAuthorRule),
          chapterPageRule: str(rec.chapterPageRule),
          chapterTitleRule: str(rec.chapterTitleRule),
          chapterUrlRule: str(rec.chapterUrlRule),
          chapterNextUrlRule: str(rec.chapterNextUrlRule),
          chapterNextKeywordRule:
            typeof rec.chapterNextKeywordRule === 'string' ? rec.chapterNextKeywordRule : undefined,
          chapterNextKeyword:
            typeof rec.chapterNextKeyword === 'string' ? rec.chapterNextKeyword : undefined,
          contentRule: str(rec.contentRule),
          contentNextUrlRule: str(rec.contentNextUrlRule),
          contentNextKeywordRule:
            typeof rec.contentNextKeywordRule === 'string' ? rec.contentNextKeywordRule : undefined,
          contentNextKeyword: str(rec.contentNextKeyword),
          contentFilterRegex: str(rec.contentFilterRegex),
        };
      });
    }
    return invoke<BookSource[]>('import_sources_json', { jsonContent });
  },

  async checkAllSourcesHealth(): Promise<SourceHealthResult[]> {
    if (!isTauriRuntime()) {
      return MOCK_SOURCES.map((s) => ({
        sourceId: s.id,
        sourceName: s.name,
        host: s.host,
        ok: true,
        statusCode: 200,
        latencyMs: 120,
        message: '预览模拟',
      }));
    }
    return invoke<SourceHealthResult[]>('check_all_sources_health');
  },

  async testBookSourceRule(payload: {
    url: string;
    mode: 'toc' | 'content';
    rule: string;
    charset: string;
    contentFilterRegex?: string;
  }): Promise<RuleTestPreview> {
    if (!isTauriRuntime()) {
      return {
        ok: false,
        title: '预览模式不支持实网调试',
        itemsCount: 0,
        sampleItems: [],
        sampleText: '',
        error: '浏览器预览模式不支持发起爬虫请求，请在桌面端使用。',
      };
    }
    return invoke<RuleTestPreview>('test_book_source_rule', {
      url: payload.url,
      mode: payload.mode,
      rule: payload.rule,
      charset: payload.charset,
      contentFilterRegex: payload.contentFilterRegex ?? null,
    });
  },

  async legadoListShelf(serverUrl: string): Promise<LegadoShelfItem[]> {
    if (!isTauriRuntime()) {
      throw new Error('浏览器预览模式不支持连接局域网 Legado，请在桌面端使用。');
    }
    return invoke<LegadoShelfItem[]>('legado_list_shelf', { serverUrl });
  },

  async legadoAddBook(serverUrl: string, item: LegadoShelfItem): Promise<BookMeta> {
    if (!isTauriRuntime()) {
      throw new Error('浏览器预览模式不支持同步 Legado 书籍，请在桌面端使用。');
    }
    return invoke<BookMeta>('legado_add_book', { serverUrl, item });
  },

  async openPanelWindow(tab: string): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke('open_panel_window', { tab });
  },

  async consumePendingPanelTab(): Promise<string | null> {
    if (!isTauriRuntime()) return null;
    return invoke<string | null>('consume_pending_panel_tab');
  },

  async navigateMainWindow(
    bookId: string,
    chapterIndex?: number,
    scrollRatio?: number,
  ): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke('navigate_main_window', { bookId, chapterIndex, scrollRatio });
  },

  async setBossShortcutPaused(paused: boolean): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke('set_boss_shortcut_paused', { paused });
  },

  async aiListModels(baseUrl: string, apiKey: string): Promise<AiModelInfo[]> {
    if (!isTauriRuntime()) {
      return [
        { id: 'demo-chat', displayName: 'Demo Chat (预览)', ownedBy: 'preview' },
        { id: 'demo-flash', displayName: 'Demo Flash (轻量记忆)', ownedBy: 'preview' },
        { id: 'deepseek-chat', displayName: 'DeepSeek Chat', ownedBy: 'deepseek' },
        { id: 'qwen-turbo', displayName: 'Qwen Turbo', ownedBy: 'alibaba' },
      ];
    }
    return invoke<AiModelInfo[]>('ai_list_models', { baseUrl, apiKey });
  },

  async aiTestConnection(
    baseUrl: string,
    apiKey: string,
    model: string,
  ): Promise<AiTestResult> {
    if (!isTauriRuntime()) {
      return {
        ok: true,
        latencyMs: 86,
        model: model.trim() || 'demo-chat',
        reply: '连接成功（预览模拟）',
        usage: recordPreviewUsage(0, 0, false),
      };
    }
    return invoke<AiTestResult>('ai_test_connection', { baseUrl, apiKey, model });
  },

  async aiGetUsage(): Promise<AiUsageStats> {
    if (!isTauriRuntime()) {
      return readPreviewUsage();
    }
    return invoke<AiUsageStats>('ai_get_usage');
  },

  async aiGetBookMemoryIndex(bookId: string): Promise<BookMemoryIndex> {
    if (!isTauriRuntime()) {
      const map = readPreviewMemoryMap();
      const mem = map[bookId] ?? emptyPreviewBookMemory(bookId);
      return buildPreviewMemoryIndex(bookId, mem);
    }
    return invoke<BookMemoryIndex>('ai_get_book_memory_index', { bookId });
  },

  async aiGetAllMemoryCounts(): Promise<Record<string, number>> {
    if (!isTauriRuntime()) {
      const map = readPreviewMemoryMap();
      const counts: Record<string, number> = {};
      for (const [bookId, mem] of Object.entries(map)) {
        const count = buildPreviewMemoryIndex(bookId, mem).totalMemorized;
        if (count > 0) counts[bookId] = count;
      }
      return counts;
    }
    return invoke<Record<string, number>>('ai_get_all_memory_counts');
  },

  async aiGetBookMemory(bookId: string, maxChapterIndex?: number): Promise<BookAiMemory> {
    if (!isTauriRuntime()) {
      const map = readPreviewMemoryMap();
      const mem = map[bookId] ?? emptyPreviewBookMemory(bookId);
      return filterPreviewMemoryByChapter(mem, maxChapterIndex);
    }
    return invoke<BookAiMemory>(
      'ai_get_book_memory',
      maxChapterIndex !== undefined ? { bookId, maxChapterIndex } : { bookId },
    );
  },

  async aiSyncBookMemory(
    bookId: string,
    chapterIndices: number[],
    force = false,
    fetchUncached = false,
  ): Promise<AiMemorySyncResult> {
    if (!isTauriRuntime()) {
      const map = readPreviewMemoryMap();
      const mem = map[bookId] ?? emptyPreviewBookMemory(bookId);
      const validIndices = Array.from(
        new Set(chapterIndices.filter((i) => Number.isInteger(i) && i >= 0)),
      ).sort((a, b) => a - b);
      const now = new Date().toISOString();
      const syncedChapters: number[] = [];

      for (const idx of validIndices) {
        const key = String(idx);
        if (!force && mem.chapters[key]) continue;
        mem.chapters[key] = buildPreviewChapterEntry(idx, now);
        syncedChapters.push(idx);
      }

      if (syncedChapters.length > 0) {
        mem.updatedAt = now;
        rebuildPreviewEntities(mem);
        map[bookId] = mem;
        writePreviewMemoryMap(map);
      }

      const usage =
        syncedChapters.length > 0
          ? recordPreviewUsage(420 * syncedChapters.length, 180 * syncedChapters.length, true)
          : readPreviewUsage();
      return {
        syncedChapters,
        skippedUncachedChapters: [],
        index: buildPreviewMemoryIndex(bookId, mem),
        memory: filterPreviewMemoryByChapter(mem),
        usage,
      };
    }
    return invoke<AiMemorySyncResult>('ai_sync_book_memory', {
      bookId,
      chapterIndices,
      force,
      fetchUncached,
    });
  },

  async aiClearBookMemory(bookId: string): Promise<void> {
    if (!isTauriRuntime()) {
      const map = readPreviewMemoryMap();
      if (bookId in map) {
        delete map[bookId];
        writePreviewMemoryMap(map);
      }
      return;
    }
    return invoke('ai_clear_book_memory', { bookId });
  },

  async aiClearAllCache(): Promise<void> {
    if (!isTauriRuntime()) {
      safeRemoveStorage(PREVIEW_AI_MEMORY_KEY);
      safeWriteStorage(PREVIEW_AI_USAGE_KEY, emptyPreviewUsage());
      return;
    }
    return invoke('ai_clear_all_cache');
  },

  async aiAskBook(
    bookId: string,
    currentChapter: number,
    question: string,
    history: AiChatTurn[],
    streamId?: string,
  ): Promise<AiAskResponse> {
    if (!isTauriRuntime()) {
      const cap = Math.max(0, Math.floor(Number.isFinite(currentChapter) ? currentChapter : 0));
      const map = readPreviewMemoryMap();
      const mem = map[bookId] ?? emptyPreviewBookMemory(bookId);
      const usedMemoryChapters = Object.values(mem.chapters).filter(
        (entry) => entry.chapterIndex <= cap,
      ).length;

      const citations: RagCitation[] = [];
      if (cap >= 1) {
        const primaryIdx = cap;
        const secondaryIdx = cap - 1;
        const primary = MOCK_CONTENTS[primaryIdx] ?? MOCK_CONTENTS[0];
        const secondary = MOCK_CONTENTS[secondaryIdx] ?? MOCK_CONTENTS[0];
        citations.push({
          chapterIndex: primaryIdx,
          chapterTitle: primary.title,
          snippet: primary.paragraphs[0]?.slice(0, 72) ?? primary.title,
          score: 0.94,
        });
        citations.push({
          chapterIndex: secondaryIdx,
          chapterTitle: secondary.title,
          snippet: secondary.paragraphs[0]?.slice(0, 72) ?? secondary.title,
          score: 0.87,
        });
      } else {
        const ch0 = MOCK_CONTENTS[0];
        citations.push({
          chapterIndex: 0,
          chapterTitle: ch0.title,
          snippet: ch0.paragraphs[0]?.slice(0, 72) ?? ch0.title,
          score: 0.93,
        });
        citations.push({
          chapterIndex: 0,
          chapterTitle: ch0.title,
          snippet: (ch0.paragraphs[1] ?? ch0.paragraphs[0])?.slice(0, 72) ?? ch0.title,
          score: 0.85,
        });
      }

      const trimmedQ = question.trim() || '目前章节有哪些重点？';
      const historyNote = history.length > 0 ? `结合前 ${history.length} 轮追问，` : '';
      const answer =
        `（预览模拟 · 严格防剧透至第 ${cap + 1} 章）${historyNote}针对「${trimmedQ}」：` +
        `目前已知「极客读者」通过「悬浮窗引擎」实现了无边框融入 IDE、按行精准翻页与快捷键操控。` +
        `所有引用均严格限定在当前阅读进度内，不会提前剧透后续章节。`;

      return {
        answer,
        citations,
        usedMemoryChapters,
        usage: recordPreviewUsage(640, 220, true),
      };
    }
    return invoke<AiAskResponse>('ai_ask_book', {
      bookId,
      currentChapter,
      question,
      history,
      ...(streamId ? { streamId } : {}),
    });
  },

  async aiCancelAskStream(streamId: string): Promise<boolean> {
    if (!isTauriRuntime() || !streamId.trim()) return false;
    return invoke<boolean>('ai_cancel_ask_stream', { streamId });
  },

  async aiSummarizeChapter(
    bookId: string,
    chapterIndex: number,
    force = false,
  ): Promise<AiChapterSummaryResult> {
    if (!isTauriRuntime()) {
      const idx = Math.max(0, Math.floor(Number.isFinite(chapterIndex) ? chapterIndex : 0));
      const map = readPreviewMemoryMap();
      const mem = map[bookId] ?? emptyPreviewBookMemory(bookId);
      const cached = mem.chapters[String(idx)];
      if (cached && !force) {
        return {
          chapterIndex: cached.chapterIndex,
          chapterTitle: cached.chapterTitle,
          summary: cached.summary,
          keyEvents: [...cached.keyEvents],
          fromCache: true,
          usage: readPreviewUsage(),
        };
      }
      const now = new Date().toISOString();
      const entry = buildPreviewChapterEntry(idx, now);
      mem.chapters[String(idx)] = entry;
      mem.updatedAt = now;
      rebuildPreviewEntities(mem);
      map[bookId] = mem;
      writePreviewMemoryMap(map);
      return {
        chapterIndex: entry.chapterIndex,
        chapterTitle: entry.chapterTitle,
        summary: entry.summary,
        keyEvents: [...entry.keyEvents],
        fromCache: false,
        usage: recordPreviewUsage(380, 150, true),
      };
    }
    return invoke<AiChapterSummaryResult>('ai_summarize_chapter', {
      bookId,
      chapterIndex,
      force,
    });
  },

  async aiRecapRecent(
    bookId: string,
    currentChapter: number,
    count: number,
  ): Promise<AiTextResult> {
    if (!isTauriRuntime()) {
      const cap = Math.max(0, Math.floor(Number.isFinite(currentChapter) ? currentChapter : 0));
      const span = Math.max(1, Math.floor(Number.isFinite(count) ? count : 3));
      const start = Math.max(0, cap - span + 1);
      const map = readPreviewMemoryMap();
      const mem = map[bookId] ?? emptyPreviewBookMemory(bookId);
      const lines: string[] = [];
      for (let i = start; i <= cap; i++) {
        const entry = mem.chapters[String(i)] ?? buildPreviewChapterEntry(i, '');
        lines.push(`• ${entry.chapterTitle}：${entry.summary}`);
      }
      const content =
        `前情提要（预览模拟 · 第 ${start + 1}～${cap + 1} 章）：\n` +
        lines.join('\n') +
        `\n\n脉络小结：截至目前阅读进度，核心设定围绕「IDE 隐身阵营」与「按行精准翻页算法」展开，可放心继续往后读。`;
      return {
        content,
        fromCache: false,
        usage: recordPreviewUsage(520, 210, true),
      };
    }
    return invoke<AiTextResult>('ai_recap_recent', { bookId, currentChapter, count });
  },

  async aiRecapRecentDetailed(
    bookId: string,
    currentChapter: number,
    count: number,
  ): Promise<AiRecapResult> {
    if (!isTauriRuntime()) {
      const legacy = await this.aiRecapRecent(bookId, currentChapter, count);
      const cap = Math.max(0, Math.floor(currentChapter));
      const start = Math.max(0, cap - Math.max(1, count) + 1);
      const coveredChapters = Array.from({ length: cap - start + 1 }, (_, i) => start + i);
      return {
        content: legacy.content,
        fromCache: legacy.fromCache,
        usage: legacy.usage,
        coveredChapters,
        requestedCount: count,
        fromFullText: false,
        missingChapters: [],
        recapCount: coveredChapters.length,
      };
    }
    return invoke<AiRecapResult>('ai_recap_recent_v2', { bookId, currentChapter, count });
  },

  async aiAskBookV2(req: AiAskRequest): Promise<AiAskResponse> {
    if (!isTauriRuntime()) {
      return this.aiAskBook(req.bookId, req.currentChapter, req.question, req.history, req.streamId ?? undefined);
    }
    return invoke<AiAskResponse>('ai_ask_book_v2', { req });
  },

  async aiCancelDeepAgent(runId: string): Promise<boolean> {
    if (!isTauriRuntime()) return false;
    return invoke<boolean>('ai_cancel_deep_agent', { runId });
  },

  async aiListCharacters(args: {
    bookId: string;
    currentChapter: number;
    filter?: string | null;
    query?: string | null;
    sortBy?: string | null;
  }): Promise<CharacterListResponse> {
    if (!isTauriRuntime()) {
      return previewListCharacters(args.bookId, args.currentChapter, args.filter, args.query);
    }
    return invoke<CharacterListResponse>('ai_list_characters', {
      bookId: args.bookId,
      currentChapter: args.currentChapter,
      filter: args.filter ?? null,
      query: args.query ?? null,
      sortBy: args.sortBy ?? null,
    });
  },

  async aiGetCharacterDetail(
    bookId: string,
    characterId: string,
    currentChapter: number,
  ): Promise<CharacterDetailResponse> {
    if (!isTauriRuntime()) {
      return previewCharacterDetail(bookId, characterId, currentChapter);
    }
    return invoke<CharacterDetailResponse>('ai_get_character_detail', { bookId, characterId, currentChapter });
  },

  async aiUpdateCharacter(req: UpdateCharacterRequest): Promise<CharacterDetailResponse> {
    if (!isTauriRuntime()) {
      return previewUpdateCharacter(req);
    }
    return invoke<CharacterDetailResponse>('ai_update_character', { req });
  },

  async aiMergeCharacters(
    bookId: string,
    sourceCharacterId: string,
    targetCharacterId: string,
  ): Promise<CharacterDetailResponse> {
    if (!isTauriRuntime()) {
      return previewCharacterDetail(bookId, targetCharacterId, 0);
    }
    return invoke<CharacterDetailResponse>('ai_merge_characters', {
      req: { bookId, sourceCharacterId, targetCharacterId },
    });
  },

  async aiListEvents(args: {
    bookId: string;
    currentChapter: number;
    characterId?: string | null;
    query?: string | null;
  }): Promise<EventListResponse> {
    if (!isTauriRuntime()) {
      const kb = readPreviewKnowledge(args.bookId, args.currentChapter);
      const events = kb.events.filter((e) =>
        (!args.characterId || e.participants.some((p) => p.characterId === args.characterId)) &&
        (!args.query || e.title.includes(args.query!) || e.summary.includes(args.query!)),
      );
      return { events, total: events.length, chaptersCovered: [...new Set(events.map((e) => e.lastChapter))] };
    }
    return invoke<EventListResponse>('ai_list_events', {
      bookId: args.bookId,
      currentChapter: args.currentChapter,
      characterId: args.characterId ?? null,
      query: args.query ?? null,
    });
  },

  async aiGetRelationshipGraph(args: {
    bookId: string;
    currentChapter: number;
    centerCharacterId?: string | null;
    depth?: number | null;
    includeArchived?: boolean | null;
  }): Promise<RelationshipGraphResponse> {
    if (!isTauriRuntime()) {
      return previewRelationshipGraph(args.bookId, args.currentChapter, args.centerCharacterId ?? null);
    }
    return invoke<RelationshipGraphResponse>('ai_get_relationship_graph', {
      bookId: args.bookId,
      currentChapter: args.currentChapter,
      centerCharacterId: args.centerCharacterId ?? null,
      depth: args.depth ?? 1,
      includeArchived: args.includeArchived ?? false,
    });
  },

  async aiGetMemoryChanges(bookId: string, currentChapter: number): Promise<MemoryChangeListResponse> {
    if (!isTauriRuntime()) return { changes: [], conflicts: [] };
    return invoke<MemoryChangeListResponse>('ai_get_memory_changes', { bookId, currentChapter });
  },

  async aiRevertMemoryChange(bookId: string, changeId: string): Promise<boolean> {
    if (!isTauriRuntime()) return true;
    return invoke<boolean>('ai_revert_memory_change', { bookId, changeId });
  },

  async aiResolveMemoryConflict(bookId: string, conflictId: string, accept: boolean): Promise<boolean> {
    if (!isTauriRuntime()) return true;
    return invoke<boolean>('ai_resolve_memory_conflict', { bookId, conflictId, accept });
  },

  async aiGetKnowledgeOverview(bookId: string, currentChapter: number): Promise<KnowledgeBase> {
    if (!isTauriRuntime()) return readPreviewKnowledge(bookId, currentChapter);
    return invoke<KnowledgeBase>('ai_get_knowledge_overview', { bookId, currentChapter });
  },

  async aiEstimateRebuild(bookId: string, currentChapter: number): Promise<RebuildEstimate> {
    if (!isTauriRuntime()) {
      const targetCount = Math.max(1, Math.floor(currentChapter) + 1);
      return {
        bookId,
        currentChapter,
        targetCount,
        cachedChapters: Math.min(targetCount, 3),
        uncachedChapters: Math.max(0, targetCount - 3),
        alreadyMemorized: Math.min(targetCount, 1),
        missingIndices: [],
        estimatedBatches: Math.ceil(targetCount / 3),
        estimatedCallsMin: Math.ceil(targetCount / 5),
        estimatedCallsMax: targetCount,
        estimatedPromptTokens: targetCount * 3500,
        todayRemainingCalls: 100,
        onlineBook: true,
      };
    }
    return invoke<RebuildEstimate>('ai_estimate_rebuild', { bookId, currentChapter });
  },

  async aiStartRebuild(bookId: string, currentChapter: number): Promise<RebuildStatus> {
    if (!isTauriRuntime()) return previewSimulateRebuild(bookId, currentChapter, 'running');
    return invoke<RebuildStatus>('ai_start_rebuild', { bookId, currentChapter });
  },

  async aiControlRebuild(
    bookId: string,
    action: 'pause' | 'resume' | 'cancel' | 'rollback',
  ): Promise<RebuildStatus> {
    if (!isTauriRuntime()) return previewSimulateRebuild(bookId, 0, action === 'resume' ? 'running' : action === 'cancel' ? 'cancelled' : 'paused');
    return invoke<RebuildStatus>('ai_control_rebuild', { bookId, action });
  },

  async aiGetRebuildStatus(bookId: string): Promise<RebuildStatus> {
    if (!isTauriRuntime()) return previewSimulateRebuild(bookId, 0, 'idle');
    return invoke<RebuildStatus>('ai_get_rebuild_status', { bookId });
  },
  async aiRefineChapter(bookId: string, chapterIndex: number): Promise<AiRefineResult> {
    if (!isTauriRuntime()) {
      const idx = Math.max(0, Math.floor(Number.isFinite(chapterIndex) ? chapterIndex : 0));
      const base = MOCK_CONTENTS[idx] ?? MOCK_CONTENTS[0];
      const paragraphs = base.paragraphs.map((p) =>
        p
          .replace(/[ \t\u3000]{2,}/g, ' ')
          .replace(/([，。！？；：])\s+/g, '$1')
          .trim(),
      );
      const polished = [
        '【AI 精校预览】已规范全角标点间距与多余空白字符。',
        ...paragraphs,
      ];
      const rawCharCount = polished.reduce((sum, p) => sum + p.length, 0);
      return {
        chapter: {
          ...base,
          bookId,
          chapterIndex: idx,
          paragraphs: polished,
          rawCharCount,
          cleanedAdsCount: base.cleanedAdsCount + 1,
          fromCache: true,
        },
        usage: recordPreviewUsage(460, 260, true),
      };
    }
    return invoke<AiRefineResult>('ai_refine_chapter', { bookId, chapterIndex });
  },

  async aiGenerateSourceRules(
    url: string,
    mode: 'toc' | 'content' | 'search',
    charset: string,
  ): Promise<AiGeneratedSourceRules> {
    if (!isTauriRuntime()) {
      const safeCharset = charset.trim() || 'utf-8';
      const explanation =
        mode === 'toc'
          ? `（预览模拟）已针对目录页 ${url}（编码 ${safeCharset}）生成章节标题与链接 CSS 选择器，可在实网客户端中点击「测试规则」校验。`
          : mode === 'content'
            ? `（预览模拟）已针对正文页 ${url}（编码 ${safeCharset}）优先匹配常见正文容器 #chaptercontent / #content / article。`
            : `（预览模拟）已针对搜索页 ${url}（编码 ${safeCharset}）生成书名、详情链接与作者选择器模板。`;
      return {
        bookNameRule: mode === 'search' ? '.bookbox h4.bookname a' : 'div.info h1, .book h2',
        bookUrlRule:
          mode === 'search'
            ? '.bookbox h4.bookname a::attr(href)'
            : '.bookbox a::attr(href)',
        bookAuthorRule: mode === 'search' ? '.bookbox .author' : '.info .author, span.author',
        chapterTitleRule: '.listmain dl dd a, div.chapter ol li a',
        chapterUrlRule: '.listmain dl dd a::attr(href), div.chapter ol li a::attr(href)',
        contentRule: '#chaptercontent, #content, article',
        explanation,
        usage: recordPreviewUsage(450, 180, true),
      };
    }
    return invoke<AiGeneratedSourceRules>('ai_generate_source_rules', { url, mode, charset });
  },

  async aiRecommendBooks(): Promise<AiRecommendResult> {
    if (!isTauriRuntime()) {
      return {
        recommendations: [
          {
            title: '诡秘之主',
            author: '爱潜水的乌贼',
            reason: '设定严密、伏笔回收克制，非常适合配合防剧透剧情记忆和人物档案阅读。',
            tags: ['克苏鲁', '奇幻', '群像'],
          },
          {
            title: '道诡异仙',
            author: '狐尾的笔',
            reason: '双线叙事与认知反转密集，利用章节摘要与前情提要更容易理清时间线。',
            tags: ['悬疑', '东方玄幻', '反转'],
          },
          {
            title: '间客',
            author: '猫腻',
            reason: '人物弧光扎实、对话张力强，适合在 IDE 空白区碎片化沉浸阅读。',
            tags: ['科幻', '机甲', '群像'],
          },
          {
            title: '凡人修仙传',
            author: '忘语',
            reason: '长线升级与势力关系庞大，配合记忆库追踪宗门和角色状态体验尤佳。',
            tags: ['仙侠', '经典', '长篇'],
          },
          {
            title: '三体',
            author: '刘慈欣',
            reason: '硬核构想层层推进，随时用防剧透问答回顾前文理论设定非常顺手。',
            tags: ['科幻', '硬核', '经典'],
          },
        ],
        usage: recordPreviewUsage(360, 280, true),
      };
    }
    return invoke<AiRecommendResult>('ai_recommend_books');
  },

  // Window helpers (defensive against transient Tauri window rejections)
  async windowStartDrag() {
    if (!isTauriRuntime()) return;
    try {
      await getCurrentWindow().startDragging();
    } catch {
      // ignore if drag cancelled
    }
  },
  async windowStartResize(direction: ResizeDir) {
    if (!isTauriRuntime()) return;
    try {
      await getCurrentWindow().startResizeDragging(direction);
    } catch {
      // ignore if resize cancelled
    }
  },
  async windowHide() {
    if (!isTauriRuntime()) return;
    try {
      await getCurrentWindow().hide();
    } catch {
      // ignore
    }
  },
  async windowClose() {
    if (!isTauriRuntime()) return;
    try {
      await getCurrentWindow().close();
    } catch {
      // ignore
    }
  },
  async windowSetAlwaysOnTop(val: boolean) {
    if (!isTauriRuntime()) return;
    try {
      await getCurrentWindow().setAlwaysOnTop(val);
    } catch {
      // ignore
    }
  },
  async windowSetSkipTaskbar(val: boolean) {
    if (!isTauriRuntime()) return;
    try {
      await getCurrentWindow().setSkipTaskbar(val);
    } catch {
      // ignore
    }
  },
};


const PREVIEW_KB_KEY = 'reader-preview-knowledge-v2';

function readPreviewKnowledgeMap(): Record<string, KnowledgeBase> {
  try {
    const raw = localStorage.getItem(PREVIEW_KB_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writePreviewKnowledge(kb: KnowledgeBase): void {
  try {
    const map = readPreviewKnowledgeMap();
    map[kb.bookId] = kb;
    localStorage.setItem(PREVIEW_KB_KEY, JSON.stringify(map));
  } catch {
    // ignore quota errors
  }
}

function readPreviewKnowledge(bookId: string, currentChapter: number): KnowledgeBase {
  const cap = Math.max(0, Math.floor(currentChapter));
  const existing = readPreviewKnowledgeMap()[bookId];
  if (existing) {
    return {
      ...existing,
      characters: existing.characters.filter((c) => c.firstChapter <= cap),
      events: existing.events.filter((e) => e.firstChapter <= cap),
      relationships: existing.relationships.filter((r) => r.firstChapter <= cap),
    };
  }
  const legacy = readPreviewMemoryMap()[bookId] ?? emptyPreviewBookMemory(bookId);
  const now = new Date().toISOString();
  const kb: KnowledgeBase = {
    version: 2,
    bookId,
    revision: 1,
    updatedAt: now,
    stageSummary: '',
    mainQuest: '',
    chapters: {},
    characters: [],
    events: [],
    relationships: [],
    factions: [],
    clues: [],
    changes: [],
    conflicts: [],
  };
  for (const [k, entry] of Object.entries(legacy.chapters)) {
    if (entry.chapterIndex <= cap) kb.chapters[k] = entry;
  }
  kb.characters = legacy.characters
    .filter((c) => c.firstChapter <= cap)
    .map((c, idx) => ({
      id: `char_${bookId}_${idx}`,
      name: c.name,
      aliases: [...c.aliases],
      tier: idx === 0 ? 'S' : 'A',
      tierLocked: false,
      gender: 'unknown',
      ageGroup: 'unknown',
      personality: [],
      role: c.role,
      status: c.status,
      affiliation: '',
      realm: '',
      attributes: {},
      firstChapter: c.firstChapter,
      lastChapter: Math.min(c.lastChapter, cap),
      lastSeenChapter: Math.min(c.lastChapter, cap),
      appearanceChapters: [c.firstChapter],
      dialogueChapters: [c.firstChapter],
      totalLines: 0,
      archived: false,
      archivedReason: '',
      manualOverride: false,
      voiceId: null,
      updatedAt: now,
    }));
  return kb;
}

function previewListCharacters(
  bookId: string,
  currentChapter: number,
  filter?: string | null,
  query?: string | null,
): CharacterListResponse {
  const kb = readPreviewKnowledge(bookId, currentChapter);
  const q = (query ?? '').trim();
  const f = filter || 'active';
  const items = kb.characters
    .map((profile) => {
      const lastAppearance = profile.appearanceChapters.filter((c) => c <= currentChapter).pop() ?? profile.lastChapter;
      return {
        profile,
        lastAppearance,
        appearanceDistance: Math.max(0, currentChapter - lastAppearance),
        recentText: `第 ${lastAppearance + 1} 章`,
        hasVoice: Boolean(profile.voiceId),
        voiceSummary: profile.voiceId ? '已配置音色' : '',
        mentionedInCurrent: lastAppearance === currentChapter,
      };
    })
    .filter((item) => {
      const p = item.profile;
      if (q && !p.name.includes(q) && !p.aliases.some((a) => a.includes(q))) return false;
      if (f === 'active') return !p.archived;
      if (f === 'archived') return p.archived;
      if (['S', 'A', 'B', 'C'].includes(f)) return !p.archived && p.tier === f;
      return true;
    });
  const active = items.filter((i) => !i.profile.archived);
  const counts = {
    active: kb.characters.filter((p) => !p.archived).length,
    s: kb.characters.filter((p) => !p.archived && p.tier === 'S').length,
    a: kb.characters.filter((p) => !p.archived && p.tier === 'A').length,
    b: kb.characters.filter((p) => !p.archived && p.tier === 'B').length,
    c: kb.characters.filter((p) => !p.archived && p.tier === 'C').length,
    archived: kb.characters.filter((p) => p.archived).length,
  };
  void active;
  return { characters: items, total: items.length, counts, currentChapter };
}

function previewCharacterDetail(bookId: string, characterId: string, currentChapter: number): CharacterDetailResponse {
  const kb = readPreviewKnowledge(bookId, currentChapter);
  const profile = kb.characters.find((c) => c.id === characterId) ?? kb.characters[0];
  if (!profile) throw new Error('未找到该人物');
  return {
    profile,
    timeline: [
      {
        id: `tl_${profile.id}`,
        chapterIndex: profile.firstChapter,
        kind: 'appearance',
        title: `首次出场`,
        detail: profile.role || profile.status,
        evidence: [],
        source: 'preview',
        createdAt: profile.updatedAt,
      },
    ],
    events: kb.events.filter((e) => e.participants.some((p) => p.characterId === profile.id)),
    relationships: kb.relationships
      .filter((r) => r.fromCharacterId === profile.id || r.toCharacterId === profile.id)
      .map((relationship) => {
        const isFrom = relationship.fromCharacterId === profile.id;
        const other = kb.characters.find((c) => c.id === (isFrom ? relationship.toCharacterId : relationship.fromCharacterId));
        return {
          relationship,
          otherCharacterId: other?.id ?? '',
          otherCharacterName: other?.name ?? '未知',
          otherTier: other?.tier ?? 'B',
          direction: isFrom ? 'out' : 'in',
        };
      }),
    stateAtChapter: {
      chapterIndex: currentChapter,
      role: profile.role,
      status: profile.status,
      affiliation: profile.affiliation,
      realm: profile.realm,
      personality: profile.personality,
      summary: '',
    },
    voice: null,
    relatedCharacters: kb.characters.filter((c) => c.id !== profile.id).slice(0, 5).map((c) => ({ id: c.id, name: c.name, tier: c.tier, role: c.role })),
  };
}

function previewUpdateCharacter(req: UpdateCharacterRequest): CharacterDetailResponse {
  const map = readPreviewKnowledgeMap();
  const kb = map[req.bookId] ?? readPreviewKnowledge(req.bookId, 999999);
  const pos = kb.characters.findIndex((c) => c.id === req.characterId);
  if (pos >= 0) {
    const p = kb.characters[pos];
    if (req.tier) { p.tier = req.tier; p.tierLocked = true; }
    if (req.tierLocked !== undefined && req.tierLocked !== null) p.tierLocked = req.tierLocked;
    if (req.archived !== undefined && req.archived !== null) p.archived = req.archived;
    if (req.role) p.role = req.role;
    if (req.status) p.status = req.status;
    if (req.aliases) p.aliases = req.aliases;
    map[req.bookId] = kb;
    writePreviewKnowledge(kb);
  }
  return previewCharacterDetail(req.bookId, req.characterId, 0);
}

function previewRelationshipGraph(bookId: string, currentChapter: number, centerId: string | null): RelationshipGraphResponse {
  const kb = readPreviewKnowledge(bookId, currentChapter);
  return {
    nodes: kb.characters.filter((c) => !c.archived).slice(0, 40).map((c) => ({
      id: c.id, label: c.name, tier: c.tier, role: c.role, archived: c.archived,
      chapterCount: c.appearanceChapters.length, isFocus: c.id === centerId,
    })),
    edges: kb.relationships.map((r) => ({
      id: r.id, source: r.fromCharacterId, target: r.toCharacterId, label: r.relationType,
      polarity: r.polarity, directed: r.directed, strength: 1, firstChapter: r.firstChapter, lastChapter: r.lastChapter,
    })),
    currentChapter,
  };
}

function previewSimulateRebuild(bookId: string, currentChapter: number, state: string): RebuildStatus {
  return {
    bookId,
    runId: `preview-${bookId}`,
    state,
    totalChapters: Math.max(1, currentChapter + 1),
    completedChapters: state === 'running' ? Math.max(1, Math.floor((currentChapter + 1) * 0.4)) : 0,
    currentChapter,
    cachedChapters: Math.max(1, currentChapter + 1),
    fetchedChapters: 0,
    failedChapters: [],
    message: state === 'idle' ? '未开始重建' : '预览模式模拟状态',
    usage: readPreviewUsage(),
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    canRollback: false,
  };
}
