import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow, LogicalSize } from '@tauri-apps/api/window';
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
  AppBootstrap,
  AppSettings,
  BookMeta,
  BookSource,
  Bookmark,
  ChapterContent,
  ChapterMeta,
  LegadoShelfItem,
  RuleTestPreview,
  SearchResultItem,
  SourceHealthResult,
  TextSearchHit,
} from '../types/reader';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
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
  autoScrollSpeed: 32,
  enableBuiltinAdClean: true,
  customCleanRules: [],
  chapterRegex: '',
  proxyUrl: '',
  legadoServerUrl: 'http://192.168.1.100:1122',
  activeBookId: 'demo-guide',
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
      '欢迎使用 Reader 极简悬浮窗版！整个窗口无边框、无外阴影、无任何多余工具栏，默认即可自由拖拽贴合到 IntelliJ IDEA / VS Code 的编辑器空白区、底部控制台或代码旁边。',
      '右键点击窗口任意位置（或将鼠标移到窗口最顶部边缘），即可一键切换 10 套精准对齐真实 IDE 的配色、字体与字号预设：IntelliJ IDEA New UI Dark（正文/注释灰）、IDEA Darcula、IDEA Light、VS Code Dark Modern / Dark+ / 注释绿 / One Dark Pro / Light+，以及背景 0% 的纯透明文字浮层。',
      '如果背景色与你正在用的 IDE 有一丁点色差，按右键 →「外观与配色设置」可以直接微调背景色 HEX、文字色 HEX、字体、字号、行高与内边距，实现肉眼零边界无缝融入。',
      '按住窗口四条边或四个角可以任意拉伸大小（最小支持缩成单行/双行极窄条），按住顶部热区即可随意拖动位置。',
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
      '【Ctrl + 滚轮】实时调节背景透明度（支持 0% 背景全透明、文字保持不透明！）；【Alt + 滚轮】独立调节文字透明度；【Ctrl + = / -】缩放字号。',
      '【Alt + H】系统级全局老板键，随时一键秒隐/秒显至托盘；也可以【鼠标左右键同时按下】或按【Esc】快速隐藏窗口。',
      '【Ctrl + T】切换窗口置顶；【← / →】切换上一章 / 下一章；【空格键】开始或暂停平滑自动滚屏；【右键菜单】随时切换主题、打开目录、搜书或设置。',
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

export const api = {
  async bootstrap(): Promise<AppBootstrap> {
    if (!isTauriRuntime()) {
      const saved = localStorage.getItem('reader-v41-preview-settings');
      const settings = saved ? { ...DEFAULT_SETTINGS, ...JSON.parse(saved) } : DEFAULT_SETTINGS;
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
      localStorage.setItem('reader-v41-preview-settings', JSON.stringify(settings));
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
    return save({
      defaultPath: `${defaultName}.txt`,
      filters: [{ name: '纯文本文件', extensions: ['txt'] }],
    });
  },

  async importLocalBook(path: string): Promise<BookMeta> {
    return invoke<BookMeta>('import_local_book', { path });
  },

  async addOnlineBook(payload: {
    sourceId: string;
    title: string;
    author: string;
    bookUrl: string;
  }): Promise<BookMeta> {
    return invoke<BookMeta>('add_online_book', payload);
  },

  async addSmartUrlBook(tocUrl: string): Promise<BookMeta> {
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
    return invoke<number>('export_book_txt', { bookId, targetPath });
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
    if (!isTauriRuntime()) return MOCK_SOURCES;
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
  }): Promise<RuleTestPreview> {
    return invoke<RuleTestPreview>('test_book_source_rule', payload);
  },

  async legadoListShelf(serverUrl: string): Promise<LegadoShelfItem[]> {
    return invoke<LegadoShelfItem[]>('legado_list_shelf', { serverUrl });
  },

  async legadoAddBook(serverUrl: string, item: LegadoShelfItem): Promise<BookMeta> {
    return invoke<BookMeta>('legado_add_book', { serverUrl, item });
  },

  // Window helpers
  async windowStartDrag() {
    if (isTauriRuntime()) await getCurrentWindow().startDragging();
  },
  async windowStartResize(direction: ResizeDir) {
    if (isTauriRuntime()) await getCurrentWindow().startResizeDragging(direction);
  },
  async windowHide() {
    if (isTauriRuntime()) await getCurrentWindow().hide();
  },
  async windowClose() {
    if (isTauriRuntime()) await getCurrentWindow().close();
  },
  async windowSetAlwaysOnTop(val: boolean) {
    if (isTauriRuntime()) await getCurrentWindow().setAlwaysOnTop(val);
  },
  async windowSetSkipTaskbar(val: boolean) {
    if (isTauriRuntime()) await getCurrentWindow().setSkipTaskbar(val);
  },
  async windowGetLogicalSize(): Promise<{ width: number; height: number } | null> {
    if (!isTauriRuntime()) return null;
    const win = getCurrentWindow();
    const [size, scale] = await Promise.all([win.innerSize(), win.scaleFactor()]);
    return {
      width: Math.round(size.width / scale),
      height: Math.round(size.height / scale),
    };
  },
  async windowSetLogicalSize(width: number, height: number) {
    if (!isTauriRuntime()) return;
    await getCurrentWindow().setSize(new LogicalSize(width, height));
  },
};
