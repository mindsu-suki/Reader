import { invoke } from '@tauri-apps/api/core';
import { isTauriRuntime } from '../services/api';

export interface TtsVoice {
  id: string;
  name: string;
  gender: string;
  locale: string;
}

export interface TtsParams {
  voice: string;
  /** percent, -50..100 (0 = normal) */
  rate: number;
  /** Hz offset, -50..50 (0 = normal) */
  pitch: number;
  /** percent, -50..50 (0 = normal) */
  volume: number;
}

/** Synthesize text via Rust (Edge TTS, disk-cached). Returns MP3 bytes. */
export async function ttsSynthesize(text: string, p: TtsParams): Promise<ArrayBuffer> {
  if (!isTauriRuntime()) throw new Error('听书仅在 App 内可用');
  const data = await invoke<unknown>('tts_synthesize', {
    text,
    voice: p.voice,
    rate: p.rate,
    pitch: p.pitch,
    volume: p.volume,
  });
  return normalizeTtsAudioData(data);
}

/** Normalize IPC bytes (ArrayBuffer, Uint8Array or number[] fallback) to a binary ArrayBuffer. */
export function normalizeTtsAudioData(data: unknown): ArrayBuffer {
  if (data instanceof ArrayBuffer) return data;
  if (data instanceof Uint8Array) return data.slice().buffer;
  if (Array.isArray(data)) return Uint8Array.from(data).buffer;
  throw new Error('语音合成返回了无效的音频数据');
}

/** Warm the Rust-side disk cache without moving audio over IPC. */
export async function ttsPrefetch(text: string, p: TtsParams): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke<boolean>('tts_prefetch', {
    text,
    voice: p.voice,
    rate: p.rate,
    pitch: p.pitch,
    volume: p.volume,
  });
}

export async function ttsListVoices(): Promise<TtsVoice[]> {
  if (!isTauriRuntime()) return [];
  return invoke<TtsVoice[]>('tts_list_voices');
}

export async function ttsCacheSize(): Promise<number> {
  if (!isTauriRuntime()) return 0;
  return invoke<number>('tts_cache_size');
}

export async function ttsClearCache(): Promise<number> {
  if (!isTauriRuntime()) return 0;
  return invoke<number>('tts_clear_cache');
}
