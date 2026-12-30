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
  mobileBrightness: 1.0,
  mobileKeepScreenOn: true,
  mobileSkipFirstIndent: false,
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
    return invoke<BookMeta>('import_local_book_bytes', bytes, {
      headers: { 'x-file-name': encodeURIComponent(filename) },
    });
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
    return invoke<RuleTestPreview>('test_book_source_rule', payload);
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
