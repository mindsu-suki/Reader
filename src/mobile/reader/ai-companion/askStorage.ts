import type { AgentToolTrace, RagCitation } from '../../../types/reader';
import { stripStreamingThinkTags } from '../../../utils/markdown';

export const AI_CHAT_STORAGE_KEY = 'reader-v44-ai-chat-history-v1';
export const MAX_STORED_MESSAGES_PER_BOOK = 40;
export const MAX_STORED_CHAT_BOOKS = 20;

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  maxChapterIndex: number;
  citations?: RagCitation[];
  usedMemoryChapters?: number;
  toolTrace?: AgentToolTrace[];
  rounds?: number;
  appliedChangeIds?: string[];
  conflictCount?: number;
  deep?: boolean;
}

const TOOL_NAMES: Record<string, string> = {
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

export function toolDisplayName(tool: string): string {
  return TOOL_NAMES[tool] ?? (tool || '查证工具');
}

function isAgentToolTrace(value: unknown): value is AgentToolTrace {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Partial<AgentToolTrace>;
  return (
    typeof rec.round === 'number' &&
    typeof rec.tool === 'string' &&
    typeof rec.query === 'string' &&
    typeof rec.summary === 'string'
  );
}

export function loadPersistedChatMap(): Record<string, ChatMessage[]> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(AI_CHAT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, ChatMessage[]> = {};
    for (const [bookId, list] of Object.entries(parsed as Record<string, unknown>)) {
      if (!bookId || !Array.isArray(list)) continue;
      const cleaned: ChatMessage[] = [];
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Partial<ChatMessage>;
        if (
          typeof rec.id !== 'string' ||
          (rec.role !== 'user' && rec.role !== 'assistant') ||
          typeof rec.content !== 'string' ||
          typeof rec.maxChapterIndex !== 'number' ||
          !Number.isFinite(rec.maxChapterIndex)
        ) {
          continue;
        }
        cleaned.push({
          id: rec.id,
          role: rec.role,
          content: rec.content,
          maxChapterIndex: Math.max(0, Math.floor(rec.maxChapterIndex)),
          ...(Array.isArray(rec.citations) ? { citations: rec.citations } : {}),
          ...(typeof rec.usedMemoryChapters === 'number'
            ? { usedMemoryChapters: rec.usedMemoryChapters }
            : {}),
          ...(Array.isArray(rec.toolTrace)
            ? { toolTrace: rec.toolTrace.filter(isAgentToolTrace) }
            : {}),
          ...(typeof rec.rounds === 'number' && Number.isFinite(rec.rounds)
            ? { rounds: rec.rounds }
            : {}),
          ...(Array.isArray(rec.appliedChangeIds)
            ? {
                appliedChangeIds: rec.appliedChangeIds.filter(
                  (id): id is string => typeof id === 'string',
                ),
              }
            : {}),
          ...(typeof rec.conflictCount === 'number' && Number.isFinite(rec.conflictCount)
            ? { conflictCount: rec.conflictCount }
            : {}),
          ...(typeof rec.deep === 'boolean' ? { deep: rec.deep } : {}),
        });
      }
      if (cleaned.length > 0) {
        out[bookId] = cleaned.slice(-MAX_STORED_MESSAGES_PER_BOOK);
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function savePersistedChatMap(map: Record<string, ChatMessage[]>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const entries = Object.entries(map)
      .filter(([, msgs]) => msgs.length > 0)
      .slice(-MAX_STORED_CHAT_BOOKS)
      .map(
        ([bookId, msgs]) =>
          [bookId, msgs.slice(-MAX_STORED_MESSAGES_PER_BOOK)] as const,
      );
    if (entries.length === 0) {
      localStorage.removeItem(AI_CHAT_STORAGE_KEY);
      return;
    }
    localStorage.setItem(AI_CHAT_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Ignore storage quota or restricted context errors.
  }
}

export function cleanStreamingText(raw: string): string {
  return stripStreamingThinkTags(raw);
}
