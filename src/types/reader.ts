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
  mode?: string;
  toolTrace?: AgentToolTrace[];
  rounds?: number;
  appliedChangeIds?: string[];
  conflictCount?: number;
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

export interface AiEvidence {
  id: string;
  chapterIndex: number;
  chapterTitle: string;
  paragraphIndex?: number | null;
  snippet: string;
  contentHash: string;
  quote: string;
}

export interface CharacterStateSnapshot {
  chapterIndex: number;
  role: string;
  status: string;
  affiliation: string;
  realm: string;
  personality: string[];
  summary: string;
}

export interface CharacterHistoryItem {
  id: string;
  chapterIndex: number;
  effectiveChapter?: number | null;
  kind: string;
  title: string;
  detail: string;
  eventId?: string | null;
  evidence: AiEvidence[];
  source: string;
  createdAt: string;
}

export interface CharacterProfile {
  id: string;
  name: string;
  aliases: string[];
  tier: 'S' | 'A' | 'B' | 'C' | string;
  tierLocked: boolean;
  gender: string;
  ageGroup: string;
  personality: string[];
  role: string;
  status: string;
  affiliation: string;
  realm: string;
  attributes: Record<string, string>;
  firstChapter: number;
  lastChapter: number;
  lastSeenChapter: number;
  appearanceChapters: number[];
  dialogueChapters: number[];
  totalLines: number;
  archived: boolean;
  archivedReason: string;
  manualOverride: boolean;
  voiceId?: string | null;
  updatedAt: string;
}

export interface CharacterEventRole {
  characterId: string;
  characterName: string;
  roleInEvent: string;
  action: string;
  impact: string;
  outcome: string;
}

export interface StoryEvent {
  id: string;
  title: string;
  summary: string;
  importance: string;
  status: string;
  firstChapter: number;
  lastChapter: number;
  participants: CharacterEventRole[];
  factionNames: string[];
  clueTitles: string[];
  evidence: AiEvidence[];
  updatedAt: string;
}

export interface RelationshipChange {
  chapterIndex: number;
  relationType: string;
  description: string;
  polarity: string;
  evidence: AiEvidence[];
}

export interface RelationshipRecord {
  id: string;
  fromCharacterId: string;
  toCharacterId: string;
  relationType: string;
  description: string;
  polarity: string;
  directed: boolean;
  firstChapter: number;
  lastChapter: number;
  history: RelationshipChange[];
  evidence: AiEvidence[];
  updatedAt: string;
}

export interface FactionRecord {
  id: string;
  name: string;
  description: string;
  aliases: string[];
  members: string[];
  firstChapter: number;
  lastChapter: number;
  evidence: AiEvidence[];
  updatedAt: string;
}

export interface ClueProgress {
  chapterIndex: number;
  status: string;
  detail: string;
  evidence: AiEvidence[];
}

export interface ClueRecord {
  id: string;
  title: string;
  detail: string;
  status: string;
  firstChapter: number;
  lastChapter: number;
  history: ClueProgress[];
  evidence: AiEvidence[];
  updatedAt: string;
}

export interface MemoryChange {
  id: string;
  bookId: string;
  kind: string;
  entityType: string;
  entityId: string;
  entityLabel: string;
  summary: string;
  chapterIndex: number;
  source: string;
  evidence: AiEvidence[];
  status: string;
  beforeJson: string;
  afterJson: string;
  createdAt: string;
  revertedAt: string;
}

export interface MemoryConflict {
  id: string;
  entityType: string;
  entityId: string;
  entityLabel: string;
  description: string;
  chapterIndex: number;
  changeId: string;
  evidence: AiEvidence[];
  createdAt: string;
  resolved: boolean;
}

export interface KnowledgeBase {
  version: number;
  bookId: string;
  revision: number;
  updatedAt: string;
  stageSummary: string;
  mainQuest: string;
  chapters: Record<string, ChapterMemoryEntry>;
  characters: CharacterProfile[];
  events: StoryEvent[];
  relationships: RelationshipRecord[];
  factions: FactionRecord[];
  clues: ClueRecord[];
  changes: MemoryChange[];
  conflicts: MemoryConflict[];
  histories?: Record<string, CharacterHistoryItem[]>;
}

export interface CharacterTierCounts {
  active: number;
  s: number;
  a: number;
  b: number;
  c: number;
  archived: number;
}

export interface CharacterListItem {
  profile: CharacterProfile;
  lastAppearance: number;
  appearanceDistance: number;
  recentText: string;
  hasVoice: boolean;
  voiceSummary: string;
  mentionedInCurrent: boolean;
}

export interface CharacterListResponse {
  characters: CharacterListItem[];
  total: number;
  counts: CharacterTierCounts;
  currentChapter: number;
}

export interface VoiceProfileView {
  characterId: string;
  voice: string;
  voiceTemplate: string;
  pitch: number;
  rate: number;
  locked: boolean;
  templateName: string;
}

export interface RelationshipEdgeView {
  relationship: RelationshipRecord;
  otherCharacterId: string;
  otherCharacterName: string;
  otherTier: string;
  direction: string;
}

export interface CharacterDetailResponse {
  profile: CharacterProfile;
  timeline: CharacterHistoryItem[];
  events: StoryEvent[];
  relationships: RelationshipEdgeView[];
  stateAtChapter: CharacterStateSnapshot;
  voice?: VoiceProfileView | null;
  relatedCharacters: { id: string; name: string; tier: string; role: string }[];
}

export interface EventListResponse {
  events: StoryEvent[];
  total: number;
  chaptersCovered: number[];
}

export interface GraphNode {
  id: string;
  label: string;
  tier: string;
  role: string;
  archived: boolean;
  chapterCount: number;
  isFocus: boolean;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  label: string;
  polarity: string;
  directed: boolean;
  strength: number;
  firstChapter: number;
  lastChapter: number;
  eventId?: string | null;
}

export interface RelationshipGraphResponse {
  nodes: GraphNode[];
  edges: GraphEdge[];
  currentChapter: number;
}

export interface UpdateCharacterRequest {
  bookId: string;
  characterId: string;
  currentChapter?: number | null;
  name?: string | null;
  aliases?: string[] | null;
  tier?: string | null;
  tierLocked?: boolean | null;
  archived?: boolean | null;
  role?: string | null;
  status?: string | null;
  gender?: string | null;
  ageGroup?: string | null;
  personality?: string[] | null;
  attributes?: Record<string, string> | null;
}

export interface MemoryChangeListResponse {
  changes: MemoryChange[];
  conflicts: MemoryConflict[];
}

export interface AgentToolTrace {
  round: number;
  tool: string;
  query: string;
  summary: string;
  chapterIndices: number[];
  durationMs: number;
}

export interface AgentProgressEvent {
  runId: string;
  bookId: string;
  phase: 'start' | 'thinking' | 'tool' | 'writing' | 'committing' | 'done' | 'cancelled' | 'error' | string;
  round: number;
  maxRounds: number;
  message: string;
  tool?: string | null;
  citations: RagCitation[];
  delta?: string | null;
  toolTrace: AgentToolTrace[];
}

export interface AiAskRequest {
  bookId: string;
  currentChapter: number;
  question: string;
  history: AiChatTurn[];
  streamId?: string | null;
  deepMode?: boolean | null;
  focusCharacterId?: string | null;
  focusEventId?: string | null;
  focusClueId?: string | null;
}

export interface AiRecapResult {
  content: string;
  fromCache: boolean;
  usage: AiUsageStats;
  coveredChapters: number[];
  requestedCount: number;
  fromFullText: boolean;
  missingChapters: number[];
  recapCount: number;
}

export interface RebuildEstimate {
  bookId: string;
  currentChapter: number;
  targetCount: number;
  cachedChapters: number;
  uncachedChapters: number;
  alreadyMemorized: number;
  missingIndices: number[];
  estimatedBatches: number;
  estimatedCallsMin: number;
  estimatedCallsMax: number;
  estimatedPromptTokens: number;
  todayRemainingCalls: number;
  onlineBook: boolean;
}

export interface RebuildStatus {
  bookId: string;
  runId: string;
  state: 'running' | 'paused' | 'completed' | 'cancelled' | 'error' | 'idle' | string;
  totalChapters: number;
  completedChapters: number;
  currentChapter?: number | null;
  cachedChapters: number;
  fetchedChapters: number;
  failedChapters: number[];
  message: string;
  usage: AiUsageStats;
  startedAt: string;
  updatedAt: string;
  canRollback: boolean;
}

