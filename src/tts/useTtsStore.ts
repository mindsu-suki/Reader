import { create } from 'zustand';
import type { TtsParams } from './ttsApi';

export type TtsStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

export interface TtsSettings extends TtsParams {
  /** 0 = off, otherwise minutes; -1 = stop at end of current chapter */
  sleepMinutes: number;
  /** segments to synthesize ahead of the playing one */
  prefetchAhead: number;
}

const SETTINGS_KEY = 'reader.tts.settings.v1';

const DEFAULT_SETTINGS: TtsSettings = {
  voice: 'zh-CN-YunxiNeural',
  rate: 0,
  pitch: 0,
  volume: 0,
  sleepMinutes: 0,
  prefetchAhead: 2,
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

  updateSettings: (patch: Partial<TtsSettings>) => void;
  set: (patch: Partial<Omit<TtsState, 'settings' | 'updateSettings' | 'set'>>) => void;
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

  updateSettings(patch) {
    const next = sanitizeTtsSettings({ ...get().settings, ...patch }, get().settings);
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    } catch {
      // ignore quota errors
    }
    set({ settings: next });
  },

  set(patch) {
    set(patch);
  },
}));

export function isTtsActive(status: TtsStatus): boolean {
  return status === 'loading' || status === 'playing' || status === 'paused';
}
