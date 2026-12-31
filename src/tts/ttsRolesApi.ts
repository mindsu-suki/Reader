import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '../services/api';
import type {
  RoleCharacter,
  RoleCharacterListResponse,
  TtsAnalyzeChapterResponse,
  TtsAnalyzeInputPiece,
} from './roleProfiles';

export interface AnalyzeChapterArgs {
  bookId: string;
  chapterIndex: number;
  title: string;
  paragraphs: string[];
  pieces: TtsAnalyzeInputPiece[];
  narratorVoice: string;
  previewOnly?: boolean;
  force?: boolean;
  requestId?: string;
}

export async function ttsAnalyzeChapter(args: AnalyzeChapterArgs): Promise<TtsAnalyzeChapterResponse> {
  if (!isTauriRuntime()) throw new Error('听书仅在 App 内可用');
  return invoke<TtsAnalyzeChapterResponse>('tts_analyze_chapter', {
    bookId: args.bookId,
    chapterIndex: args.chapterIndex,
    title: args.title,
    paragraphs: args.paragraphs,
    pieces: args.pieces,
    narratorVoice: args.narratorVoice,
    previewOnly: args.previewOnly ?? false,
    force: args.force ?? false,
    requestId: args.requestId ?? null,
  });
}

export async function ttsGetCharacters(args: {
  bookId: string;
  tier?: string | null;
  includeArchived?: boolean;
  query?: string | null;
  limit?: number;
  narratorVoice?: string | null;
}): Promise<RoleCharacterListResponse> {
  if (!isTauriRuntime()) {
    return {
      characters: [],
      stats: {
        totalCharacters: 0,
        coreCount: 0,
        importantCount: 0,
        recentCount: 0,
        archivedCount: 0,
        lockedCount: 0,
        temporaryCount: 0,
      },
      templates: [],
    };
  }
  return invoke<RoleCharacterListResponse>('tts_get_characters', {
    bookId: args.bookId,
    tier: args.tier ?? null,
    includeArchived: args.includeArchived ?? false,
    query: args.query ?? null,
    limit: args.limit ?? 50,
    narratorVoice: args.narratorVoice ?? null,
  });
}

export async function ttsUpdateCharacterVoice(args: {
  bookId: string;
  characterId?: string | null;
  characterName?: string | null;
  voice: string;
  pitch: number;
  rate: number;
  voiceTemplate?: string | null;
  locked?: boolean;
  tier?: string | null;
  narratorVoice?: string | null;
}): Promise<RoleCharacter> {
  if (!isTauriRuntime()) throw new Error('听书仅在 App 内可用');
  return invoke<RoleCharacter>('tts_update_character_voice', {
    bookId: args.bookId,
    characterId: args.characterId ?? null,
    characterName: args.characterName ?? null,
    voice: args.voice,
    pitch: args.pitch,
    rate: args.rate,
    voiceTemplate: args.voiceTemplate ?? null,
    locked: args.locked ?? true,
    tier: args.tier ?? null,
    narratorVoice: args.narratorVoice ?? null,
  });
}

export async function ttsResetCharacterVoice(args: {
  bookId: string;
  characterId?: string | null;
  characterName?: string | null;
  narratorVoice?: string | null;
}): Promise<RoleCharacter> {
  if (!isTauriRuntime()) throw new Error('听书仅在 App 内可用');
  return invoke<RoleCharacter>('tts_reset_character_voice', {
    bookId: args.bookId,
    characterId: args.characterId ?? null,
    characterName: args.characterName ?? null,
    narratorVoice: args.narratorVoice ?? null,
  });
}

export async function ttsCancelAnalysis(args: {
  requestId?: string | null;
  bookId?: string | null;
}): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    return await invoke<boolean>('tts_cancel_analysis', {
      requestId: args.requestId ?? null,
      bookId: args.bookId ?? null,
    });
  } catch {
    return false;
  }
}

export async function ttsClearAnalysisCache(bookId?: string | null): Promise<boolean> {
  if (!isTauriRuntime()) return true;
  return invoke<boolean>('tts_clear_analysis_cache', {
    bookId: bookId ?? null,
    includeLocked: false,
  });
}
