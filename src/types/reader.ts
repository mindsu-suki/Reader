export type BookKind = 'demo' | 'txt' | 'epub' | 'online' | 'smarturl' | 'legado';

export type PrefixStyle = 'none' | 'slash' | 'star' | 'hash';

export type AutoPageMode = 'fixed' | 'chars' | 'lines';

export type MobilePageTurnMode = 'slide' | 'cover' | 'scroll' | 'none';

export interface Bookmark {
  id: string;
  chapterIndex: number;
  chapterTitle: string;
  scrollRatio: number;
  snippet: string;
  createdAt: string;
}

export interface ChapterMeta {
  index: number;
  title: string;
  url: string;
  cached: boolean;
}

export interface ChapterContent {
  bookId: string;
  chapterIndex: number;
  title: string;
  paragraphs: string[];
  rawCharCount: number;
  cleanedAdsCount: number;
  fromCache: boolean;
}

export interface BookMeta {
  id: string;
  title: string;
  author: string;
  kind: BookKind;
  pathOrUrl: string;
  sourceId?: string | null;
  sourceName?: string | null;
  disguiseFilename: string;
  totalChapters: number;
  currentChapter: number;
  scrollRatio: number;
  lastReadAt: string;
  bookmarks: Bookmark[];
  legadoServer?: string | null;
}

export interface CleanRule {
  id: string;
  name: string;
  pattern: string;
  isRegex: boolean;
  enabled: boolean;
}

export interface BookSource {
  id: string;
  name: string;
  host: string;
  group: string;
  enabled: boolean;
  searchUrl: string;
  searchMethod: string;
  searchParams: string;
  charset: string;
  bookNameRule: string;
  bookUrlRule: string;
  bookAuthorRule: string;
  chapterPageRule: string;
  chapterTitleRule: string;
  chapterUrlRule: string;
  chapterNextUrlRule: string;
  chapterNextKeywordRule?: string;
  chapterNextKeyword?: string;
  contentRule: string;
  contentNextUrlRule: string;
  contentNextKeywordRule?: string;
  contentNextKeyword: string;
  contentFilterRegex: string;
}

export interface SearchResultItem {
  sourceId: string;
  sourceName: string;
  title: string;
  author: string;
  bookUrl: string;
}

export interface SourceHealthResult {
  sourceId: string;
  sourceName: string;
  host: string;
  ok: boolean;
  statusCode: number;
  latencyMs: number;
  message: string;
}

export interface RuleTestPreview {
  ok: boolean;
  title: string;
  itemsCount: number;
  sampleItems: string[];
  sampleText: string;
  error?: string | null;
}

export interface TextSearchHit {
  chapterIndex: number;
  chapterTitle: string;
  snippet: string;
}

export interface LegadoShelfItem {
  name: string;
  author: string;
  bookUrl: string;
  origin: string;
  durChapterTitle: string;
  latestChapterTitle: string;
  durChapterIndex: number;
  totalChapterNum: number;
}

export interface AppSettings {
  themeId: string;
  bgColor: string;
  textColor: string;
  titleColor: string;
  bgOpacity: number;
  textOpacity: number;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  paragraphGap: number;
  paddingX: number;
  paddingY: number;
  textIndent: boolean;
  showBorder: boolean;
  showChapterTitle: boolean;
  showProgressHint: boolean;
  prefixStyle: PrefixStyle;
  alwaysOnTop: boolean;
  skipTaskbar: boolean;
  clickToPage: boolean;
  enableMouseLrHide: boolean;
  hideOnMouseLeave: boolean;
  bossHotkey: string;
  pageUpHotkey: string;
  pageDownHotkey: string;
  toggleToolbarHotkey: string;
  prevChapterHotkey: string;
  nextChapterHotkey: string;
  autoScrollHotkey: string;
  toggleTopHotkey: string;
  autoScrollSpeed: number;
  autoPageInterval: number;
  autoPageMode: AutoPageMode;
  autoPageCharsPerMin: number;
  autoPageSecPerLine: number;
  autoPageMinInterval: number;
  autoPageMaxInterval: number;
  autoPageExtraPause: number;
  autoPageShowCountdown: boolean;
  mobileThemeId: string;
  mobilePageTurnMode: MobilePageTurnMode;
  mobileFontSize: number;
  mobileLineHeight: number;
  mobileParagraphGap: number;
  mobilePaddingX: number;
  mobileBrightness: number;
  mobileKeepScreenOn: boolean;
  mobileSkipFirstIndent: boolean;
  enableBuiltinAdClean: boolean;
  customCleanRules: CleanRule[];
  chapterRegex: string;
  proxyUrl: string;
  legadoServerUrl: string;
  activeBookId?: string | null;
}

export interface AppBootstrap {
  settings: AppSettings;
  books: BookMeta[];
  sources: BookSource[];
  dataDir: string;
}
