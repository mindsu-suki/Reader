export type BookKind = 'demo' | 'txt' | 'epub' | 'online' | 'smarturl' | 'legado';

export type DisguiseMode =
  | 'clean'
  | 'line-comment'
  | 'block-doc'
  | 'code-wrap'
  | 'log-stream';

export type IdeFamily = 'vscode' | 'idea' | 'terminal';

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
  contentRule: string;
  contentNextUrlRule: string;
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
  disguiseMode: DisguiseMode;
  disguiseFilenames: boolean;
  showLineNumbers: boolean;
  lineNumberOffset: number;
  showSidebar: boolean;
  showStatusBar: boolean;
  showBreadcrumbs: boolean;
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  paragraphGap: number;
  contentMaxWidth: number;
  textIndent: boolean;
  opacity: number;
  alwaysOnTop: boolean;
  bossHotkey: string;
  hideOnMouseLeave: boolean;
  panicOnMouseLeave: boolean;
  autoScrollSpeed: number;
  enableBuiltinAdClean: boolean;
  customCleanRules: CleanRule[];
  chapterRegex: string;
  proxyUrl: string;
  legadoServerUrl: string;
  openBookIds: string[];
  activeBookId?: string | null;
}

export interface AppBootstrap {
  settings: AppSettings;
  books: BookMeta[];
  sources: BookSource[];
  dataDir: string;
}
