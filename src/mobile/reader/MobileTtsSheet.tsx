import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Square,
  ChevronsLeft,
  ChevronsRight,
  Trash2,
} from 'lucide-react';
import { MobileSheet } from '../components/MobileSheet';
import type { MobileReadingTheme } from '../mobileThemes';
import { useReaderStore } from '../../store/useReaderStore';
import { isTauriRuntime } from '../../services/api';
import { getFirstVisibleParagraph } from '../../tts/domHelpers';
import { ttsController } from '../../tts/ttsController';
import { ttsCacheSize, ttsClearCache, ttsListVoices, type TtsVoice } from '../../tts/ttsApi';
import { isTtsActive, useTtsStore } from '../../tts/useTtsStore';

interface Props {
  open: boolean;
  onClose: () => void;
  /** Closes both the sheet and the parent reader menus (restores immersive reading). */
  onCloseAll?: () => void;
  theme: MobileReadingTheme;
}

const SLEEP_OPTIONS: Array<{ label: string; value: number }> = [
  { label: '关闭', value: 0 },
  { label: '15 分钟', value: 15 },
  { label: '30 分钟', value: 30 },
  { label: '60 分钟', value: 60 },
  { label: '90 分钟', value: 90 },
  { label: '本章结束', value: -1 },
];

const FALLBACK_VOICES: TtsVoice[] = [
  { id: 'zh-CN-YunxiNeural', name: '云希（男·年轻）', gender: 'Male', locale: 'zh-CN' },
  { id: 'zh-CN-YunjianNeural', name: '云健（男·说书）', gender: 'Male', locale: 'zh-CN' },
  { id: 'zh-CN-YunyangNeural', name: '云扬（男·新闻）', gender: 'Male', locale: 'zh-CN' },
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓（女·温柔）', gender: 'Female', locale: 'zh-CN' },
  { id: 'zh-CN-XiaoyiNeural', name: '晓伊（女·活泼）', gender: 'Female', locale: 'zh-CN' },
];

const STATUS_TEXT: Record<string, string> = {
  idle: '未开始',
  loading: '正在合成语音…',
  playing: '正在朗读',
  paused: '已暂停',
  error: '朗读出错',
};

function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const MobileTtsSheet: React.FC<Props> = ({ open, onClose, onCloseAll, theme }) => {
  const status = useTtsStore((s) => s.status);
  const settings = useTtsStore((s) => s.settings);
  const ttsBookId = useTtsStore((s) => s.bookId);
  const ttsBookTitle = useTtsStore((s) => s.bookTitle);
  const chapterIndex = useTtsStore((s) => s.chapterIndex);
  const totalChapters = useTtsStore((s) => s.totalChapters);
  const segmentIndex = useTtsStore((s) => s.segmentIndex);
  const segmentCount = useTtsStore((s) => s.segmentCount);
  const sleepAt = useTtsStore((s) => s.sleepAt);
  const error = useTtsStore((s) => s.error);
  const updateSettings = useTtsStore((s) => s.updateSettings);
  const activeBookId = useReaderStore((s) => s.activeBookId);

  const [voices, setVoices] = useState<TtsVoice[]>([]);
  const [cacheBytes, setCacheBytes] = useState<number | null>(null);
  const [clearingCache, setClearingCache] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const active = isTtsActive(status);
  const playingOtherBook = Boolean(active && ttsBookId && activeBookId && ttsBookId !== activeBookId);
  const subtleBg = theme.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)';

  useEffect(() => {
    if (!open) return;
    setNowMs(Date.now());
    void ttsListVoices()
      .then((list) => {
        if (list.length > 0) setVoices(list);
      })
      .catch(() => undefined);
    void ttsCacheSize().then(setCacheBytes).catch(() => undefined);
  }, [open]);

  useEffect(() => {
    if (!open || !active || sleepAt === null) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 15_000);
    return () => clearInterval(id);
  }, [open, active, sleepAt]);

  // Apply voice / speed / pitch changes shortly after the user stops adjusting.
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    const t = setTimeout(() => ttsController.applySettingsChange(), 500);
    return () => clearTimeout(t);
  }, [settings.voice, settings.rate, settings.pitch, settings.volume]);

  const handleStartCurrent = useCallback(() => {
    if (!activeBookId) return;
    const pos = getFirstVisibleParagraph();
    void ttsController.start(
      pos
        ? { bookId: activeBookId, chapterIndex: pos.chapterIndex, fromParagraph: pos.paragraphIndex }
        : { bookId: activeBookId },
    );
    if (onCloseAll) onCloseAll();
    else onClose();
  }, [activeBookId, onClose, onCloseAll]);

  const handleClearCache = useCallback(async () => {
    if (clearingCache) return;
    setClearingCache(true);
    try {
      await ttsClearCache();
      setCacheBytes(await ttsCacheSize());
    } catch (err) {
      if (isTauriRuntime()) {
        useReaderStore.getState().notify('清理语音缓存失败: ' + String(err), 'error');
      }
    } finally {
      setClearingCache(false);
    }
  }, [clearingCache]);

  const btn =
    'h-11 rounded-xl px-2 flex items-center justify-center gap-1.5 text-[13px] font-medium whitespace-nowrap active:opacity-70 transition-opacity disabled:opacity-35';
  const sleepRemaining =
    active && sleepAt !== null ? Math.max(0, Math.ceil((sleepAt - nowMs) / 60000)) : null;

  const canPrevChapter = chapterIndex > 0;
  const canNextChapter = totalChapters > 0 ? chapterIndex + 1 < totalChapters : false;
  const canPrevSegment = segmentIndex > 0;
  const canNextSegment = segmentCount > 0 && segmentIndex + 1 < segmentCount;

  const voiceOptions = voices.length > 0 ? voices : FALLBACK_VOICES;
  const hasSelectedVoice = voiceOptions.some((v) => v.id === settings.voice);
  const renderedVoices = hasSelectedVoice
    ? voiceOptions
    : [{ id: settings.voice, name: settings.voice, gender: '', locale: '' }, ...voiceOptions];

  const slider = (
    label: string,
    value: number,
    min: number,
    max: number,
    step: number,
    unit: string,
    onChange: (v: number) => void,
  ) => (
    <div>
      <div className="flex items-center justify-between text-[13px] mb-1.5">
        <span>{label}</span>
        <span style={{ color: theme.secondary }}>
          {value > 0 ? '+' : ''}
          {value}
          {unit}
        </span>
      </div>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full"
        style={{ accentColor: theme.accent }}
      />
    </div>
  );

  return (
    <MobileSheet
      open={open}
      onClose={onClose}
      title="听书"
      surfaceBg={theme.surface}
      textColor={theme.text}
      borderColor={theme.border}
    >
      <div className="px-4 py-3 space-y-5">
        {/* status + main action */}
        <div
          className="rounded-2xl p-3.5 border space-y-3"
          style={{ backgroundColor: subtleBg, borderColor: theme.border }}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{
                    backgroundColor: status === 'playing' ? theme.accent : theme.secondary,
                  }}
                />
                <span className="truncate">
                  {STATUS_TEXT[status] ?? status}
                  {playingOtherBook && ttsBookTitle ? ` · 《${ttsBookTitle}》` : ''}
                </span>
              </div>
              <div className="text-[11px] mt-1" style={{ color: theme.secondary }}>
                {active && segmentCount > 0
                  ? `本章第 ${segmentIndex + 1} / ${segmentCount} 段`
                  : '从当前屏幕第一段开始朗读，自动连播下一章'}
              </div>
              {status === 'error' && error && (
                <div className="text-[11px] mt-1 text-red-500 break-words">{error}</div>
              )}
            </div>
          </div>

          {!active ? (
            <button
              type="button"
              disabled={!activeBookId}
              onClick={handleStartCurrent}
              className="w-full h-11 rounded-xl flex items-center justify-center gap-2 text-sm font-semibold active:opacity-80 disabled:opacity-35"
              style={{ backgroundColor: theme.accent, color: '#fff' }}
            >
              <Play className="w-4 h-4" />
              {status === 'error' ? '重试' : '开始听书'}
            </button>
          ) : (
            <div className="space-y-2">
              {playingOtherBook && (
                <button
                  type="button"
                  onClick={handleStartCurrent}
                  className="w-full h-10 rounded-xl flex items-center justify-center gap-1.5 text-[13px] font-semibold active:opacity-80 border"
                  style={{
                    backgroundColor: subtleBg,
                    borderColor: theme.accent,
                    color: theme.accent,
                  }}
                >
                  <Play className="w-3.5 h-3.5" /> 改听当前书籍
                </button>
              )}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  className={btn}
                  style={{ backgroundColor: theme.accent, color: '#fff' }}
                  onClick={() => ttsController.toggle()}
                >
                  {status === 'paused' ? (
                    <>
                      <Play className="w-4 h-4 shrink-0" /> 继续
                    </>
                  ) : (
                    <>
                      <Pause className="w-4 h-4 shrink-0" /> 暂停
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className={btn}
                  style={{ backgroundColor: subtleBg, border: `1px solid ${theme.border}` }}
                  onClick={() => ttsController.stop()}
                >
                  <Square className="w-4 h-4 shrink-0" /> 停止
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <button
                  type="button"
                  disabled={!canPrevChapter}
                  className={btn}
                  style={{ backgroundColor: subtleBg }}
                  onClick={() => ttsController.prevChapter()}
                >
                  <SkipBack className="w-4 h-4 shrink-0" /> 上一章
                </button>
                <button
                  type="button"
                  disabled={!canPrevSegment}
                  className={btn}
                  style={{ backgroundColor: subtleBg }}
                  onClick={() => ttsController.skipSegments(-1)}
                >
                  <ChevronsLeft className="w-4 h-4 shrink-0" /> 上一段
                </button>
                <button
                  type="button"
                  disabled={!canNextSegment}
                  className={btn}
                  style={{ backgroundColor: subtleBg }}
                  onClick={() => ttsController.skipSegments(1)}
                >
                  下一段 <ChevronsRight className="w-4 h-4 shrink-0" />
                </button>
                <button
                  type="button"
                  disabled={!canNextChapter}
                  className={btn}
                  style={{ backgroundColor: subtleBg }}
                  onClick={() => ttsController.nextChapter()}
                >
                  下一章 <SkipForward className="w-4 h-4 shrink-0" />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* voice */}
        <div>
          <div className="text-[13px] mb-1.5">音色</div>
          <select
            value={settings.voice}
            onChange={(e) => updateSettings({ voice: e.target.value })}
            className="w-full h-11 rounded-xl px-3 text-[14px] outline-none"
            style={{
              colorScheme: theme.isDark ? 'dark' : 'light',
              backgroundColor: theme.surface,
              color: theme.text,
              border: `1px solid ${theme.border}`,
            }}
          >
            {renderedVoices.map((v) => (
              <option
                key={v.id}
                value={v.id}
                style={{ backgroundColor: theme.surface, color: theme.text }}
              >
                {v.name}
              </option>
            ))}
          </select>
        </div>

        {slider('语速', settings.rate, -50, 100, 5, '%', (v) => updateSettings({ rate: v }))}
        {slider('音调', settings.pitch, -30, 30, 2, 'Hz', (v) => updateSettings({ pitch: v }))}
        {slider('音量', settings.volume, -50, 50, 5, '%', (v) => updateSettings({ volume: v }))}

        {/* sleep timer */}
        <div>
          <div className="flex items-center justify-between text-[13px] mb-1.5">
            <span>定时关闭</span>
            {sleepRemaining !== null && (
              <span style={{ color: theme.secondary }}>剩余约 {sleepRemaining} 分钟</span>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {SLEEP_OPTIONS.map((o) => {
              const selected = settings.sleepMinutes === o.value;
              return (
                <button
                  key={o.value}
                  type="button"
                  onClick={() => ttsController.setSleepMinutes(o.value)}
                  className="h-9 px-3 rounded-full text-[12px] whitespace-nowrap active:opacity-70"
                  style={{
                    backgroundColor: selected ? theme.accent : subtleBg,
                    color: selected ? '#fff' : theme.text,
                  }}
                >
                  {o.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* cache */}
        <div
          className="flex items-center justify-between rounded-xl px-3 h-11 text-[13px]"
          style={{ backgroundColor: subtleBg }}
        >
          <span>
            语音缓存{' '}
            <span style={{ color: theme.secondary }}>
              {cacheBytes === null ? '' : formatBytes(cacheBytes)}
            </span>
          </span>
          <button
            type="button"
            disabled={clearingCache}
            onClick={() => void handleClearCache()}
            className="flex items-center gap-1 active:opacity-70 disabled:opacity-40"
            style={{ color: theme.accent }}
          >
            <Trash2 className="w-4 h-4" /> {clearingCache ? '清理中…' : '清理'}
          </button>
        </div>
      </div>
    </MobileSheet>
  );
};
