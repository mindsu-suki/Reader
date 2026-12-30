export type BookKind = 'demo' | 'txt' | 'epub' | 'online' | 'smarturl' | 'legado';

export type PrefixStyle = 'none' | 'slash' | 'star' | 'hash';

export type AutoPageMode = 'fixed' | 'chars' | 'lines';

export type MobilePageTurnMode = 'slide' | 'cover' | 'scroll' | 'none';

export type BurnInPreset = 'gentle' | 'balanced' | 'strong' | 'custom';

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

export interface CustomFontMeta {
  id: string;
  name: string;
  filename: string;
  sizeBytes: number;
  addedAt: string;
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
  paddingLeft?: number | null;
  paddingRight?: number | null;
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
  mobilePaddingLeft?: number | null;
  mobilePaddingRight?: number | null;
  mobileFontFamily: string;
  mobileFontWeight: number;
  mobileBrightness: number;
  mobileKeepScreenOn: boolean;
  mobileSkipFirstIndent: boolean;
  mobileBurnInEnabled: boolean;
  mobileBurnInPreset: BurnInPreset;
  mobileBurnInPixelShift: boolean;
  mobileBurnInShiftIntervalSec: number;
  mobileBurnInShiftAmplitudePx: number;
  mobileBurnInHideStatusBar: boolean;
  mobileBurnInDimChrome: boolean;
  mobileBurnInImmersive: boolean;
  mobileBurnInIdleDimEnabled: boolean;
  mobileBurnInIdleMinutes: number;
  mobileBurnInIdleDimOpacity: number;
  mobileBurnInOledSoftContrast: boolean;
  enableBuiltinAdClean: boolean;
  customCleanRules: CleanRule[];
  chapterRegex: string;
  proxyUrl: string;
  legadoServerUrl: string;
  activeBookId?: string | null;
  aiBaseUrl: string;
  aiApiKey: string;
  aiModel: string;
  aiMemoryModel: string;
  aiAutoMemoryEnabled: boolean;
  aiAutoMemoryBatchSize: number;
  aiDailyCallLimit: number;
  aiMaxContextChars: number;
  aiTemperature: number;
}

export interface AppBootstrap {
  settings: AppSettings;
  books: BookMeta[];
  sources: BookSource[];
  dataDir: string;
}

export interface AiProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
  defaultMemoryModel: string;
  note: string;
  requiresKey: boolean;
}

export interface AiUsageStats {
  date: string;
  todayCalls: number;
  todayPromptTokens: number;
  todayCompletionTokens: number;
  totalCalls: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
}

export interface AiModelInfo {
  id: string;
  displayName: string;
  ownedBy: string;
}

export interface AiTestResult {
  ok: boolean;
  latencyMs: number;
  model: string;
  reply: string;
  usage: AiUsageStats;
}

export interface RagCitation {
  chapterIndex: number;
  chapterTitle: string;
  snippet: string;
  score: number;
}

export interface ChapterMemoryEntry {
  chapterIndex: number;
  chapterTitle: string;
  summary: string;
  keyEvents: string[];
  charactersMentioned: string[];
  updatedAt: string;
}

export interface MemoryCharacter {
  name: string;
  aliases: string[];
  role: string;
  status: string;
  firstChapter: number;
  lastChapter: number;
}

export interface MemoryFaction {
  name: string;
  description: string;
  lastChapter: number;
}

export interface MemoryClue {
  title: string;
  detail: string;
  status: string;
  firstChapter: number;
  lastChapter: number;
}

export interface BookAiMemory {
  bookId: string;
  updatedAt: string;
  chapters: Record<string, ChapterMemoryEntry>;
  characters: MemoryCharacter[];
  factions: MemoryFaction[];
  clues: MemoryClue[];
}

export interface BookMemoryIndex {
  bookId: string;
  memorizedChapters: number[];
  totalMemorized: number;
  charactersCount: number;
  cluesCount: number;
  updatedAt: string;
}

export interface AiMemorySyncResult {
  syncedChapters: number[];
  skippedUncachedChapters?: number[];
  index: BookMemoryIndex;
  memory: BookAiMemory;
  usage: AiUsageStats;
}

export interface AiChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiAskResponse {
  answer: string;
  citations: RagCitation[];
  usedMemoryChapters: number;
  usage: AiUsageStats;
}

export interface AiChapterSummaryResult {
  chapterIndex: number;
  chapterTitle: string;
  summary: string;
  keyEvents: string[];
  fromCache: boolean;
  usage: AiUsageStats;
}

export interface AiTextResult {
  content: string;
  fromCache: boolean;
  usage: AiUsageStats;
}

export interface AiRefineResult {
  chapter: ChapterContent;
  usage: AiUsageStats;
}

export interface AiGeneratedSourceRules {
  bookNameRule: string;
  bookUrlRule: string;
  bookAuthorRule: string;
  chapterTitleRule: string;
  chapterUrlRule: string;
  contentRule: string;
  explanation: string;
  usage: AiUsageStats;
}

export interface AiBookRecommendation {
  title: string;
  author: string;
  reason: string;
  tags: string[];
}

export interface AiRecommendResult {
  recommendations: AiBookRecommendation[];
  usage: AiUsageStats;
}
