import { create } from 'zustand';
import type { TtsParams } from './ttsApi';
import type { TtsReadMode } from './roleProfiles';

export type TtsStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';
export type TtsAnalysisStatus = 'idle' | 'analyzing' | 'ready' | 'fallback';

export interface TtsSettings extends TtsParams {
  /** 0 = off, otherwise minutes; -1 = stop at end of current chapter */
  sleepMinutes: number;
  /** segments to synthesize ahead of the playing one */
  prefetchAhead: number;
  /** 'normal' = single narrator voice, 'multi' = AI multi-role casting */
  readMode: TtsReadMode;
  /** Narrator voice in multi mode; empty string inherits `voice`. */
  narratorVoice: string;
  /** Apply lightweight pitch/rate/volume offsets from AI-detected emotion. */
  smartEmotion: boolean;
  /** Default prefetch depth in multi-role mode. */
  multiPrefetchAhead: number;
}

const SETTINGS_KEY = 'reader.tts.settings.v1';

export const DEFAULT_TTS_SETTINGS: TtsSettings = {
  voice: 'zh-CN-YunxiNeural',
  rate: 0,
  pitch: 0,
  volume: 0,
  sleepMinutes: 0,
  prefetchAhead: 2,
  readMode: 'normal',
  narratorVoice: '',
  smartEmotion: true,
  multiPrefetchAhead: 4,
};

const DEFAULT_SETTINGS: TtsSettings = {
  ...DEFAULT_TTS_SETTINGS,
};

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.round(value), min), max);
}

function sanitizeTtsSettings(obj: Record<string, unknown>, fallback: TtsSettings): TtsSettings {
  return {
    voice:
      typeof obj.voice === 'string' && obj.voice.trim() ? obj.voice : fallback.voice,
    rate: clampInt(obj.rate, -50, 100, fallback.rate),
    pitch: clampInt(obj.pitch, -50, 50, fallback.pitch),
    volume: clampInt(obj.volume, -50, 50, fallback.volume),
    sleepMinutes:
      typeof obj.sleepMinutes === 'number' && Number.isFinite(obj.sleepMinutes)
        ? obj.sleepMinutes
        : fallback.sleepMinutes,
    prefetchAhead: clampInt(obj.prefetchAhead, 0, 10, fallback.prefetchAhead),
    readMode: obj.readMode === 'multi' ? 'multi' : 'normal',
    narratorVoice: typeof obj.narratorVoice === 'string' ? obj.narratorVoice.trim() : fallback.narratorVoice,
    smartEmotion: typeof obj.smartEmotion === 'boolean' ? obj.smartEmotion : fallback.smartEmotion,
    multiPrefetchAhead: clampInt(
      obj.multiPrefetchAhead,
      0,
      10,
      fallback.multiPrefetchAhead,
    ),
  };
}

function loadSettings(): TtsSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        return sanitizeTtsSettings(obj, DEFAULT_SETTINGS);
      }
    }
  } catch {
    // ignore corrupted storage
  }
  return { ...DEFAULT_SETTINGS };
}

interface TtsState {
  settings: TtsSettings;
  status: TtsStatus;
  bookId: string | null;
  bookTitle: string;
  chapterIndex: number;
  totalChapters: number;
  /** paragraph currently being read (for highlight / follow) */
  paragraphIndex: number;
  segmentIndex: number;
  segmentCount: number;
  error: string | null;
  /** epoch ms when the sleep timer fires, null if none */
  sleepAt: number | null;
  /** Current speaker label in multi-role mode ('' in normal mode). */
  currentSpeaker: string;
  /** Current speaker tier ('S'|'A'|'B'|'C'|'N' or ''). */
  currentSpeakerTier: string;
  analysisStatus: TtsAnalysisStatus;
  /** Monotonic counter bumped when book role profiles may have changed. */
  roleVersion: number;

  updateSettings: (patch: Partial<TtsSettings>) => void;
  bumpRoleVersion: () => void;
  set: (
    patch: Partial<
      Omit<TtsState, 'settings' | 'updateSettings' | 'bumpRoleVersion' | 'set'>
    >,
  ) => void;
}

export const useTtsStore = create<TtsState>((set, get) => ({
  settings: loadSettings(),
  status: 'idle',
  bookId: null,
  bookTitle: '',
  chapterIndex: -1,
  totalChapters: 0,
  paragraphIndex: -1,
  segmentIndex: 0,
  segmentCount: 0,
  error: null,
  sleepAt: null,
  currentSpeaker: '',
  currentSpeakerTier: '',
  analysisStatus: 'idle',
  roleVersion: 0,

  updateSettings(patch) {
    const next = sanitizeTtsSettings({ ...get().settings, ...patch }, get().settings);
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    } catch {
      // ignore quota errors
    }
    set({ settings: next });
  },

  bumpRoleVersion() {
    set((s) => ({ roleVersion: s.roleVersion + 1 }));
  },

  set(patch) {
    set(patch);
  },
}));

export function isTtsActive(status: TtsStatus): boolean {
  return status === 'loading' || status === 'playing' || status === 'paused';
}
