import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open, save } from '@tauri-apps/plugin-dialog';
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

const DEFAULT_SETTINGS: AppSettings = {
  themeId: 'vscode-dark',
  disguiseMode: 'block-doc',
  disguiseFilenames: true,
  showLineNumbers: true,
  lineNumberOffset: 108,
  showSidebar: true,
  showStatusBar: true,
  showBreadcrumbs: true,
  fontFamily: "'JetBrains Mono', 'Cascadia Code', 'Consolas', 'Microsoft YaHei UI', monospace",
  fontSize: 14,
  lineHeight: 1.78,
  letterSpacing: 0.2,
  paragraphGap: 10,
  contentMaxWidth: 820,
  textIndent: false,
  opacity: 1,
  alwaysOnTop: false,
  bossHotkey: 'Alt+H',
  hideOnMouseLeave: false,
  panicOnMouseLeave: false,
  autoScrollSpeed: 35,
  enableBuiltinAdClean: true,
  customCleanRules: [],
  chapterRegex: '',
  proxyUrl: '',
  legadoServerUrl: 'http://192.168.1.100:1122',
  openBookIds: ['demo-guide'],
  activeBookId: 'demo-guide',
};

const MOCK_DEMO_BOOK: BookMeta = {
  id: 'demo-guide',
  title: 'Reader v4 极客阅读指南',
  author: 'Reader IDE',
  kind: 'demo',
  pathOrUrl: '',
  sourceId: null,
  sourceName: '内置文档',
  disguiseFilename: 'WorkspaceEngine.ts',
  totalChapters: 3,
  currentChapter: 0,
  scrollRatio: 0,
  lastReadAt: new Date().toISOString(),
  bookmarks: [],
  legadoServer: null,
};

const MOCK_CHAPTERS: ChapterMeta[] = [
  { index: 0, title: '第1章 完美融入你的 IDE', url: '', cached: true },
  { index: 1, title: '第2章 笔趣阁与无广告书源抓取', url: '', cached: true },
  { index: 2, title: '第3章 快捷键与摸鱼防御体系', url: '', cached: true },
];

const MOCK_CONTENTS: Record<number, ChapterContent> = {
  0: {
    bookId: 'demo-guide',
    chapterIndex: 0,
    title: '第1章 完美融入你的 IDE',
    paragraphs: [
      '欢迎来到 Reader v4（Rust + Tauri v2 全新重构版）。你现在看到的每一处配色、字体、行号槽、顶部标签栏和底部状态栏，都按照主流 IDE 的视觉规范逐像素还原。',
      '点击顶部主题切换器或按下 Ctrl+Shift+P 打开命令面板，即可在 8 套高还原度主题之间瞬切：VS Code Dark+、VS Code Light+、One Dark Pro、IntelliJ IDEA New UI Dark、IDEA Darcula、IDEA Light、Tokyo Night 以及 Terminal Ghost。',
      '切换 VS Code 主题时，窗口会自动呈现经典的左侧 Activity Bar、标签栏和面包屑导航；切换 IntelliJ IDEA 主题时，顶部会切换为 IDEA New UI 风格工具栏（包含分支名与 Run/Debug 伪装图标）以及左右 Tool Window 窄条。',
      '更进一步，你可以在底部状态栏或设置中切换 5 种内容伪装渲染风格：纯净阅读、// 单行注释、/** JSDoc 注释块 */、Code Wrap 语法包裹，以及 [INFO] 实时运行日志流。',
      '开启“书名代码化”后，你导入的小说在标签栏和文件树里会自动显示为 SessionManager.java、StreamTokenizer.rs 等逼真源码文件名，鼠标悬停才会浮现真实书名。',
    ],
    rawCharCount: 412,
    cleanedAdsCount: 0,
    fromCache: true,
  },
  1: {
    bookId: 'demo-guide',
    chapterIndex: 1,
    title: '第2章 笔趣阁与无广告书源抓取',
    paragraphs: [
      'Reader v4 内置纯 Rust 高性能网络抓取与净化引擎，专门把笔趣阁等在线小说站点的章节正文抽离出来，剥离所有弹窗、推广水印、防盗乱码与分页碎片，全部统一按照你配置的 IDE 主题样式无广告渲染。',
      '引擎支持两种阅读在线小说的方式：第一，在“在线搜书”面板中直接通过书源搜索书名并一键加入书架，支持批量测试各书源连通性与耗时；第二，如果某个站点更换了域名，你无需手写规则，直接把任意小说的目录页链接粘贴进“直连 URL 智能嗅探”，Rust 后端会自动识别 GBK/UTF-8 编码、聚类提取完整目录并智能抽取正文。',
      '书源引擎同时支持简洁的 CSS 选择器以及原版 binbyu/Reader 的 XPath 语法，你可以在“书源管理”中一键导入原版 misc/bs.json 书源，也可以随时新增、编辑或在线测试规则提取效果。',
      '阅读时，引擎会自动将读过的章节缓存到本地，并在后台静默预加载下一章，翻页几乎零等待。同时保留了本地 TXT（自动防乱码）、EPUB 电子书导入与局域网 Legado 开源阅读同步。',
    ],
    rawCharCount: 428,
    cleanedAdsCount: 0,
    fromCache: true,
  },
  2: {
    bookId: 'demo-guide',
    chapterIndex: 2,
    title: '第3章 快捷键与摸鱼防御体系',
    paragraphs: [
      '【全局老板键】默认 Alt + H：无论当前焦点在哪个软件，一键瞬间隐藏整个窗口至系统托盘，再按一次原位恢复（可在设置中自定义热键）。',
      '【紧急伪代码屏】按下 Ctrl + Shift + X（或点击状态栏盾牌图标）：瞬间把阅读区替换为一段逼真的分布式缓存引擎源码，连正在翻页的手势都看不出破绽，适合有人直接走到工位背后时使用。',
      '【无边框极简隐身】按下 F12：隐藏全部侧边栏、标题栏和状态栏，仅保留半透明极简文本浮层，按住顶部隐形条可拖拽叠放到真实 IDE 的终端面板或空白区域，搭配 Ctrl + 滚轮调节窗口透明度与 Ctrl + T 置顶。',
      '【阅读操作】← / → 切换上一章 / 下一章，PageUp / PageDown 或 Space 翻页，Ctrl + F 全书关键词检索，Ctrl + M 添加书签，Ctrl + Shift + P 打开仿 IDE 命令面板快速执行任何指令。',
    ],
    rawCharCount: 365,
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
  {
    id: 'preset-biquge-classic',
    name: '经典笔趣阁结构 (listmain / #content)',
    host: 'https://www.biquge.co',
    group: '笔趣阁系列',
    enabled: true,
    searchUrl: 'https://www.biquge.co/search.php?q=%s',
    searchMethod: 'GET',
    searchParams: '',
    charset: 'utf-8',
    bookNameRule: '.result-game-item-title-link, .bookname a',
    bookUrlRule: '.result-game-item-title-link::attr(href) | .bookname a::attr(href)',
    bookAuthorRule: '.author',
    chapterPageRule: '',
    chapterTitleRule: '#list dl dd a, .listmain dl dd a',
    chapterUrlRule: '#list dl dd a::attr(href) | .listmain dl dd a::attr(href)',
    chapterNextUrlRule: '',
    contentRule: '#content, #chaptercontent, #booktxt',
    contentNextUrlRule: '',
    contentNextKeyword: '下一页',
    contentFilterRegex: '',
  },
];

export const api = {
  async bootstrap(): Promise<AppBootstrap> {
    if (!isTauriRuntime()) {
      const saved = localStorage.getItem('reader-v4-preview-settings');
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
      localStorage.setItem('reader-v4-preview-settings', JSON.stringify(settings));
      return;
    }
    return invoke('save_settings', { settings });
  },

  async toggleWindowVisibility(): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke('toggle_window_visibility');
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

  async updateBookDisguiseName(bookId: string, disguiseFilename: string): Promise<void> {
    if (!isTauriRuntime()) return;
    return invoke('update_book_disguise_name', { bookId, disguiseFilename });
  },

  async addBookmark(payload: {
    bookId: string;
    chapterIndex: number;
    chapterTitle: string;
    scrollRatio: number;
    snippet: string;
  }): Promise<Bookmark> {
    if (!isTauriRuntime()) {
      return {
        id: String(Date.now()),
        ...payload,
        createdAt: new Date().toISOString(),
      };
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
      const hits: TextSearchHit[] = [];
      for (const ch of MOCK_CHAPTERS) {
        const c = MOCK_CONTENTS[ch.index];
        const found = c.paragraphs.find((p) => p.includes(keyword));
        if (found) {
          hits.push({
            chapterIndex: ch.index,
            chapterTitle: ch.title,
            snippet: found.slice(0, 70),
          });
        }
      }
      return hits;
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
        latencyMs: 142,
        message: '浏览器预览模式模拟',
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

  // Window control wrappers
  async windowMinimize() {
    if (isTauriRuntime()) await getCurrentWindow().minimize();
  },
  async windowToggleMaximize() {
    if (isTauriRuntime()) await getCurrentWindow().toggleMaximize();
  },
  async windowClose() {
    if (isTauriRuntime()) await getCurrentWindow().close();
  },
  async windowHide() {
    if (isTauriRuntime()) await getCurrentWindow().hide();
  },
  async windowStartDrag() {
    if (isTauriRuntime()) await getCurrentWindow().startDragging();
  },
  async windowSetAlwaysOnTop(val: boolean) {
    if (isTauriRuntime()) await getCurrentWindow().setAlwaysOnTop(val);
  },
  async windowSetTitle(title: string) {
    if (isTauriRuntime()) await getCurrentWindow().setTitle(title);
    document.title = title;
  },
};
