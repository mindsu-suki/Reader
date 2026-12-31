/**
 * 伴读中心（人物志）与听书角色配音面板之间的跨面板导航事件。
 * 两个面板可能分别挂在 MobileReaderView 与 MobileReaderMenus 下，
 * 通过 window CustomEvent 解耦，同时支持直接传可选回调。
 */

import type { AiSheetTab } from '../MobileAiSheet';

export const OPEN_CHARACTER_BOOK_EVENT = 'reader:open-character-book';
export const OPEN_CHARACTER_VOICE_EDITOR_EVENT = 'reader:open-character-voice-editor';
export const VOICE_PROFILES_CHANGED_EVENT = 'reader:voice-profiles-changed';
export const OPEN_VOICE_LIBRARY_EVENT = 'reader-open-voice-library';
export const OPEN_AI_COMPANION_EVENT = 'reader:open-ai-companion';

export const VOICE_LIBRARY = 'voice-library';
export type VOICE_LIBRARY = typeof VOICE_LIBRARY;

export interface VoiceProfilesChangedDetail {
  bookId?: string;
  characterId?: string;
  characterName?: string;
}

export interface OpenCharacterBookDetail {
  characterId?: string;
  characterName?: string;
  seq?: number;
}

export interface OpenCharacterVoiceEditorDetail {
  characterId?: string;
  characterName?: string;
  seq?: number;
}

export interface OpenVoiceLibraryDetail {
  characterId?: string;
  characterName?: string;
  seq?: number;
}

export interface OpenAiCompanionDetail {
  tab?: AiSheetTab;
  characterId?: string;
  characterName?: string;
  seq?: number;
}

let fallbackSeqCounter = 0;

function nextNavSeq(): number {
  fallbackSeqCounter = (fallbackSeqCounter + 1) % 1000;
  return Date.now() * 1000 + fallbackSeqCounter;
}

export function openCharacterBook(detail?: OpenCharacterBookDetail): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  const payload: OpenCharacterBookDetail = {
    characterId: detail?.characterId?.trim() || undefined,
    characterName: detail?.characterName?.trim() || undefined,
    seq: Date.now() + Math.floor(Math.random() * 1000),
  };
  window.dispatchEvent(new CustomEvent<OpenCharacterBookDetail>(OPEN_CHARACTER_BOOK_EVENT, { detail: payload }));
}

export function openCharacterVoiceEditor(detail?: OpenCharacterVoiceEditorDetail): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  const payload: OpenCharacterVoiceEditorDetail = {
    characterId: detail?.characterId?.trim() || undefined,
    characterName: detail?.characterName?.trim() || undefined,
    seq: Date.now() + Math.floor(Math.random() * 1000),
  };
  window.dispatchEvent(
    new CustomEvent<OpenCharacterVoiceEditorDetail>(OPEN_CHARACTER_VOICE_EDITOR_EVENT, { detail: payload }),
  );
}

export function openVoiceLibrary(detail?: OpenVoiceLibraryDetail): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  const payload: OpenVoiceLibraryDetail = {
    characterId: detail?.characterId?.trim() || undefined,
    characterName: detail?.characterName?.trim() || undefined,
    seq: nextNavSeq(),
  };
  window.dispatchEvent(new CustomEvent<OpenVoiceLibraryDetail>(OPEN_VOICE_LIBRARY_EVENT, { detail: payload }));
}

export function openAiCompanion(detail?: OpenAiCompanionDetail): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  const payload: OpenAiCompanionDetail = {
    tab: detail?.tab,
    characterId: detail?.characterId?.trim() || undefined,
    characterName: detail?.characterName?.trim() || undefined,
    seq: nextNavSeq(),
  };
  window.dispatchEvent(new CustomEvent<OpenAiCompanionDetail>(OPEN_AI_COMPANION_EVENT, { detail: payload }));
}

export function notifyVoiceProfilesChanged(detail?: VoiceProfilesChangedDetail): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  window.dispatchEvent(
    new CustomEvent<VoiceProfilesChangedDetail>(VOICE_PROFILES_CHANGED_EVENT, { detail: detail ?? {} }),
  );
}
