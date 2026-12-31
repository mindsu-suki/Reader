import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { toolDisplayName } from '../src/mobile/reader/ai-companion/AskPanel';
import { formatRebuildEstimateLines } from '../src/mobile/reader/ai-companion/RebuildModal';
import {
  AI_CHAT_STORAGE_KEY,
  loadPersistedChatMap,
  savePersistedChatMap,
  type ChatMessage,
} from '../src/mobile/reader/ai-companion/askStorage';
import type { RebuildEstimate } from '../src/types/reader';

const ROOT = join(import.meta.dir, '..');
const SHELL_PATH = join(ROOT, 'src/mobile/reader/MobileAiSheet.tsx');
const COMPANION_DIR = join(ROOT, 'src/mobile/reader/ai-companion');

const RESPONSIBLE_FILES = [
  SHELL_PATH,
  join(COMPANION_DIR, 'AskPanel.tsx'),
  join(COMPANION_DIR, 'ToolsPanel.tsx'),
  join(COMPANION_DIR, 'MemoryOverviewPanel.tsx'),
  join(COMPANION_DIR, 'RebuildModal.tsx'),
  join(COMPANION_DIR, 'askStorage.ts'),
];

const NATIVE_DIALOG_RE = new RegExp('\\b(confirm|alert|prompt)\\s*\\(');

afterEach(() => {
  delete (globalThis as Record<string, unknown>).localStorage;
});

describe('MobileAiSheet shell refactor', () => {
  test('renders four primary tabs with expected labels and preserves props', () => {
    const src = readFileSync(SHELL_PATH, 'utf8');
    for (const tab of ["'ask'", "'characters'", "'memory'", "'tools'"]) {
      expect(src).toContain(tab);
    }
    for (const label of ['伴读问答', '人物志', '剧情记忆', 'AI 工具']) {
      expect(src).toContain(label);
    }
    expect(src).toContain('backDismissRef');
    expect(src).toContain('initialCharacterId?: string | null');
    expect(src).toContain('reader-ai-inner-back');
  });

  test('keeps AskPanel mounted across tab switches via hidden wrapper', () => {
    const src = readFileSync(SHELL_PATH, 'utf8');
    expect(src).toContain('<AskPanel');
    expect(src).toContain("'hidden'");
    expect(src).toContain('pushCharacter');
    expect(src).toContain('popRoute');
  });

  test('responsible files never use native confirm/alert/prompt dialogs', () => {
    for (const filePath of RESPONSIBLE_FILES) {
      const src = readFileSync(filePath, 'utf8');
      expect(NATIVE_DIALOG_RE.test(src)).toBe(false);
    }
  });
});

describe('Agent tool trace display names', () => {
  test('maps all 11 built-in tools to Chinese labels', () => {
    const expected: Record<string, string> = {
      search_book: '检索原文',
      read_chapter: '阅读原章',
      get_chapter_summary: '章节摘要',
      get_recent_story: '近期剧情',
      get_character: '人物档案',
      get_character_timeline: '人物经历',
      get_relationships: '人物关系',
      get_events: '大事件检索',
      get_event_detail: '事件详情',
      get_faction: '势力设定',
      get_clues: '伏笔线索',
    };
    for (const [tool, label] of Object.entries(expected)) {
      expect(toolDisplayName(tool)).toBe(label);
    }
  });

  test('falls back gracefully for unknown tool names', () => {
    expect(toolDisplayName('custom_lookup')).toBe('custom_lookup');
    expect(toolDisplayName('')).toBe('查证工具');
  });
});

describe('Rebuild estimate formatting', () => {
  const estimate: RebuildEstimate = {
    bookId: 'book-1',
    currentChapter: 41,
    targetCount: 42,
    cachedChapters: 38,
    uncachedChapters: 4,
    alreadyMemorized: 30,
    missingIndices: [38, 39],
    estimatedBatches: 10,
    estimatedCallsMin: 45,
    estimatedCallsMax: 72,
    estimatedPromptTokens: 125000,
    todayRemainingCalls: 86,
    onlineBook: true,
  };

  test('includes progress range, calls estimate, tokens and retention guarantees', () => {
    const lines = formatRebuildEstimateLines(estimate);
    const joined = lines.join('\n');
    expect(joined).toContain('当前阅读进度：第 42 章');
    expect(joined).toContain('目标范围：第 1 章 ~ 第 42 章（共 42 章）');
    expect(joined).toContain('本地已缓存正文：38 章');
    expect(joined).toContain('需补抓正文：4 章');
    expect(joined).toContain('预计 AI 调用：45 ~ 72 次');
    expect(joined).toContain('预计输入 Token：约 125.0k');
    expect(joined).toContain('今日剩余额度：86 次');
    expect(joined).toContain('保留已设置的角色音色');
    expect(joined).toContain('保留手动调整的等级与档案');
    expect(joined).toContain('支持暂停与断点续建');
  });
});

describe('Persisted chat map compatibility', () => {
  test('loads legacy messages under the legacy key and round-trips extended fields', () => {
    const store = new Map<string, string>();
    const legacy = {
      'book-1': [
        {
          id: 'u-old',
          role: 'user',
          content: '主角是谁？',
          maxChapterIndex: 5,
        },
        {
          id: 'a-old',
          role: 'assistant',
          content: '主角是林凡。',
          maxChapterIndex: 5,
          citations: [{ chapterIndex: 2, chapterTitle: '第三章', snippet: '林凡', score: 1 }],
          usedMemoryChapters: 4,
        },
      ],
      invalid: 'not-array',
    };
    store.set(AI_CHAT_STORAGE_KEY, JSON.stringify(legacy));
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });

    expect(AI_CHAT_STORAGE_KEY).toBe('reader-v44-ai-chat-history-v1');
    const loaded = loadPersistedChatMap();
    expect(loaded['book-1']).toHaveLength(2);
    expect(loaded['book-1'][0].maxChapterIndex).toBe(5);
    expect(loaded['book-1'][1].usedMemoryChapters).toBe(4);
    expect(loaded.invalid).toBeUndefined();

    const extended: ChatMessage[] = [
      ...loaded['book-1'],
      {
        id: 'a-deep',
        role: 'assistant',
        content: '深度结论',
        maxChapterIndex: 6,
        deep: true,
        rounds: 3,
        toolTrace: [
          {
            round: 1,
            tool: 'search_book',
            query: '林凡',
            summary: '找到 3 段',
            chapterIndices: [2],
            durationMs: 120,
          },
        ],
        appliedChangeIds: ['chg-1'],
        conflictCount: 1,
      },
    ];
    savePersistedChatMap({ 'book-1': extended });
    const reloaded = loadPersistedChatMap()['book-1'];
    expect(reloaded).toHaveLength(3);
    expect(reloaded[2].deep).toBe(true);
    expect(reloaded[2].rounds).toBe(3);
    expect(reloaded[2].toolTrace?.[0].tool).toBe('search_book');
    expect(reloaded[2].appliedChangeIds).toEqual(['chg-1']);
    expect(reloaded[2].conflictCount).toBe(1);
  });
});
