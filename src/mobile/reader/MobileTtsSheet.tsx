import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Square,
  Loader2,
  ChevronsLeft,
  ChevronsRight,
  Trash2,
  Users,
  ChevronRight,
  BookUser,
  Volume2,
} from 'lucide-react';
import { MobileSheet } from '../components/MobileSheet';
import type { MobileReadingTheme } from '../mobileThemes';
import { useReaderStore } from '../../store/useReaderStore';
import { isTauriRuntime } from '../../services/api';
import { getFirstVisibleParagraph } from '../../tts/domHelpers';
import { ttsController } from '../../tts/ttsController';
import { ttsCacheSize, ttsClearCache, ttsListVoices, type TtsVoice } from '../../tts/ttsApi';
import { isTtsActive, useTtsStore } from '../../tts/useTtsStore';
import { isAiConfigured } from '../../utils/aiHelpers';
import { ttsClearAnalysisCache } from '../../tts/ttsRolesApi';
import { MobileTtsRolesView } from './MobileTtsRolesView';
import { openCharacterBook, openVoiceLibrary } from './ai-companion/companionNav';
import type { OpenCharacterVoiceEditorDetail } from './ai-companion/companionNav';

interface Props {
  open: boolean;
  onClose: () => void;
  /** Closes both the sheet and the parent reader menus (restores immersive reading). */
  onCloseAll?: () => void;
  theme: MobileReadingTheme;
  /** Navigate to the existing AI settings sheet when AI gateway is not configured. */
  onOpenAiSettings?: () => void;
  focusRole?: OpenCharacterVoiceEditorDetail | null;
  onOpenCharacterBook?: (characterId?: string, characterName?: string) => void;
  onInnerBackRef?: React.MutableRefObject<(() => boolean) | null>;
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

export const MobileTtsSheet: React.FC<Props> = ({
  open,
  onClose,
  onCloseAll,
  theme,
  onOpenAiSettings,
  focusRole,
  onOpenCharacterBook,
  onInnerBackRef,
}) => {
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
  const currentSpeaker = useTtsStore((s) => s.currentSpeaker);
  const currentSpeakerTier = useTtsStore((s) => s.currentSpeakerTier);
  const analysisStatus = useTtsStore((s) => s.analysisStatus);
  const updateSettings = useTtsStore((s) => s.updateSettings);
  const activeBookId = useReaderStore((s) => s.activeBookId);
  const appSettings = useReaderStore((s) => s.settings);
  const notify = useReaderStore((s) => s.notify);

  const [voices, setVoices] = useState<TtsVoice[]>([]);
  const [cacheBytes, setCacheBytes] = useState<number | null>(null);
  const [clearingCache, setClearingCache] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [subView, setSubView] = useState<'main' | 'roles'>('main');
  const [clearingRolesCache, setClearingRolesCache] = useState(false);

  const multiMode = settings.readMode === 'multi';
  const effectiveNarratorVoice = settings.narratorVoice || settings.voice;
  const aiConfigured = isAiConfigured(appSettings);
  const openRef = useRef(open);
  openRef.current = open;

  const active = isTtsActive(status);
  const playingOtherBook = Boolean(active && ttsBookId && activeBookId && ttsBookId !== activeBookId);
  const subtleBg = theme.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)';

  useEffect(() => {
    if (!open) return;
    setNowMs(Date.now());
    let cancelled = false;
    void ttsListVoices()
      .then((list) => {
        if (!cancelled && list.length > 0) setVoices(list);
      })
      .catch(() => undefined);
    void ttsCacheSize()
      .then((size) => {
        if (!cancelled) setCacheBytes(size);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (!open || !active || sleepAt === null) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 15_000);
    return () => clearInterval(id);
  }, [open, active, sleepAt]);

  useEffect(() => {
    if (!open) {
      ttsController.stopPreviewVoice();
    }
  }, [open]);

  useEffect(() => {
    if (open && focusRole && (focusRole.characterId || focusRole.characterName)) {
      setSubView('roles');
    }
  }, [open, focusRole]);

  const rolesInnerBackRef = useRef<(() => boolean) | null>(null);
  const handleInnerBack = useCallback((): boolean => {
    if (subView !== 'roles') return false;
    if (rolesInnerBackRef.current?.()) return true;
    ttsController.stopPreviewVoice();
    setSubView('main');
    return true;
  }, [subView]);

  useEffect(() => {
    if (!onInnerBackRef) return;
    onInnerBackRef.current = open ? handleInnerBack : null;
    return () => {
      onInnerBackRef.current = null;
    };
  }, [onInnerBackRef, open, handleInnerBack]);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (handleInnerBack()) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, handleInnerBack]);

  const handleSheetClose = useCallback(() => {
    setSubView('main');
    onClose();
  }, [onClose]);

  const handleModeChange = useCallback(
    (nextMode: 'normal' | 'multi') => {
      if (nextMode === settings.readMode) return;
      if (nextMode === 'multi') {
        if (!aiConfigured) {
          notify('多人配音需要通过 AI 识别说话人，正在打开 AI 设置', 'info');
          ttsController.setReadMode('multi');
          onOpenAiSettings?.();
          return;
        }
        notify('AI 多人配音已开启：角色识别将消耗 AI 额度，未识别对白带 3 秒超时后按旁白朗读', 'info');
      }
      ttsController.setReadMode(nextMode);
    },
    [aiConfigured, notify, onOpenAiSettings, settings.readMode],
  );

  const handleVoiceSelectChange = useCallback(
    (nextVoice: string) => {
      if (multiMode) {
        updateSettings({ narratorVoice: nextVoice });
        // Rebind any future character lines that used this voice via cached role annotations.
        void ttsController.refreshRoleVoices();
      } else {
        updateSettings({ voice: nextVoice });
      }
    },
    [multiMode, updateSettings],
  );

  const handleClearAnalysisCache = useCallback(async () => {
    const targetBook = activeBookId ?? ttsBookId;
    if (!targetBook || clearingRolesCache) return;
    setClearingRolesCache(true);
    try {
      await ttsClearAnalysisCache(targetBook);
      if (!openRef.current) return;
      notify('已清理本书的配音标注缓存（保留角色音色与锁定设置），重听时将重新分析', 'success');
      if (useTtsStore.getState().bookId === targetBook) {
        await ttsController.reanalyzeCurrentChapter();
      }
    } catch (err) {
      if (openRef.current) notify('清理配音分析缓存失败: ' + String(err), 'error');
    } finally {
      if (openRef.current) setClearingRolesCache(false);
    }
  }, [activeBookId, clearingRolesCache, notify, ttsBookId]);

  // Apply voice / speed / pitch changes shortly after the user stops adjusting.
  // Skip while TTS is idle so the first setting tweak after opening the sheet never restarts playback.
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    if (!isTtsActive(useTtsStore.getState().status)) return;
    const t = setTimeout(() => ttsController.applySettingsChange(), 500);
    return () => clearTimeout(t);
  }, [settings.voice, settings.narratorVoice, settings.rate, settings.pitch, settings.volume]);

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
  const narratorVoiceOptions = useMemo(() => {
    const hasNarrator = voiceOptions.some((v) => v.id === effectiveNarratorVoice);
    return hasNarrator
      ? voiceOptions
      : [
          { id: effectiveNarratorVoice, name: effectiveNarratorVoice, gender: '', locale: '' },
          ...voiceOptions,
        ];
  }, [effectiveNarratorVoice, voiceOptions]);

  const slider = (
    label: string,
    value: number,
    min: number,
    max: number,
    step: number,
    unit: string,
    onChange: (v: number) => void,
    formatValue?: (v: number) => string,
  ) => (
    <div>
      <div className="flex items-center justify-between text-[13px] mb-1.5">
        <span>{label}</span>
        <span className="tabular-nums" style={{ color: theme.secondary }}>
          {formatValue ? formatValue(value) : `${value > 0 ? '+' : ''}${value}${unit}`}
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
      onClose={handleSheetClose}
      title={subView === 'roles' ? '音色 · 角色配音' : '听书'}
      surfaceBg={theme.surface}
      textColor={theme.text}
      borderColor={theme.border}
    >
      {subView === 'roles' ? (
        <MobileTtsRolesView
          bookId={activeBookId ?? ttsBookId}
          theme={theme}
          onBack={() => setSubView('main')}
          isAiConfigured={aiConfigured}
          onOpenAiSettings={onOpenAiSettings}
          focusRole={focusRole ?? null}
          onOpenCharacterBook={(characterId, characterName) => {
            if (onOpenCharacterBook) onOpenCharacterBook(characterId, characterName);
            else openCharacterBook({ characterId, characterName });
          }}
          onInnerBackRef={rolesInnerBackRef}
        />
      ) : (
      <div className="px-4 py-3 space-y-5">
        {/* status + main action */}
        <div
          className="rounded-2xl p-3.5 border space-y-3"
          style={{ backgroundColor: subtleBg, borderColor: theme.border }}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-sm font-semibold">
                {status === 'loading' ? (
                  <Loader2
                    className="w-3.5 h-3.5 animate-spin shrink-0"
                    style={{ color: theme.accent }}
                  />
                ) : (
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{
                      backgroundColor: status === 'playing' ? theme.accent : theme.secondary,
                    }}
                  />
                )}
                <span className="truncate">
                  {STATUS_TEXT[status] ?? status}
                  {playingOtherBook && ttsBookTitle ? ` · 《${ttsBookTitle}》` : ''}
                </span>
              </div>
              <div className="text-[11px] mt-1" style={{ color: theme.secondary }}>
                {active && segmentCount > 0
                  ? `第 ${chapterIndex + 1} 章 · 第 ${segmentIndex + 1} / ${segmentCount} 段`
                  : '从当前屏幕第一段开始朗读，自动连播下一章'}
              </div>
              {active && multiMode && currentSpeaker && (
                <div className="text-[11px] mt-1 flex items-center gap-1.5" style={{ color: theme.accent }}>
                  <Users className="w-3 h-3 shrink-0" />
                  <span className="truncate">
                    当前配音：{currentSpeaker}
                    {currentSpeakerTier && currentSpeakerTier !== 'N'
                      ? `（${currentSpeakerTier} 级）`
                      : ''}
                  </span>
                </div>
              )}
              {multiMode && active && analysisStatus === 'analyzing' && (
                <div className="text-[11px] mt-0.5" style={{ color: theme.secondary }}>
                  AI 正在后台识别本章角色，已就绪的对白自动切换音色…
                </div>
              )}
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
              <div className="grid grid-cols-4 gap-2">
                <button
                  type="button"
                  disabled={!canPrevChapter}
                  className="h-14 rounded-xl px-1 flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium whitespace-nowrap active:opacity-70 transition-opacity disabled:opacity-35"
                  style={{ backgroundColor: subtleBg }}
                  onClick={() => ttsController.prevChapter()}
                >
                  <SkipBack className="w-4 h-4 shrink-0" />
                  <span>上一章</span>
                </button>
                <button
                  type="button"
                  disabled={!canPrevSegment}
                  className="h-14 rounded-xl px-1 flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium whitespace-nowrap active:opacity-70 transition-opacity disabled:opacity-35"
                  style={{ backgroundColor: subtleBg }}
                  onClick={() => ttsController.skipSegments(-1)}
                >
                  <ChevronsLeft className="w-4 h-4 shrink-0" />
                  <span>上一段</span>
                </button>
                <button
                  type="button"
                  disabled={!canNextSegment}
                  className="h-14 rounded-xl px-1 flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium whitespace-nowrap active:opacity-70 transition-opacity disabled:opacity-35"
                  style={{ backgroundColor: subtleBg }}
                  onClick={() => ttsController.skipSegments(1)}
                >
                  <ChevronsRight className="w-4 h-4 shrink-0" />
                  <span>下一段</span>
                </button>
                <button
                  type="button"
                  disabled={!canNextChapter}
                  className="h-14 rounded-xl px-1 flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium whitespace-nowrap active:opacity-70 transition-opacity disabled:opacity-35"
                  style={{ backgroundColor: subtleBg }}
                  onClick={() => ttsController.nextChapter()}
                >
                  <SkipForward className="w-4 h-4 shrink-0" />
                  <span>下一章</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* read mode */}
        <div>
          <div className="flex items-center justify-between text-[13px] mb-1.5">
            <span>朗读模式</span>
            {multiMode && (
              <span className="text-[11px]" style={{ color: theme.secondary }}>
                角色自动换声
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => handleModeChange('normal')}
              className="h-10 rounded-xl text-[13px] font-medium active:opacity-75"
              style={{
                backgroundColor: !multiMode ? theme.accent : subtleBg,
                color: !multiMode ? '#fff' : theme.text,
              }}
            >
              普通朗读
            </button>
            <button
              type="button"
              onClick={() => handleModeChange('multi')}
              className="h-10 rounded-xl text-[13px] font-medium active:opacity-75 flex items-center justify-center gap-1.5"
              style={{
                backgroundColor: multiMode ? theme.accent : subtleBg,
                color: multiMode ? '#fff' : theme.text,
              }}
            >
              <Users className="w-3.5 h-3.5" /> AI 多人配音
            </button>
          </div>
          {multiMode && (
            <div className="text-[11px] mt-2 leading-relaxed" style={{ color: theme.secondary }}>
              {aiConfigured
                ? '使用已配置的 AI 网关分批识别说话人并记忆角色音色。一次性路人使用公共音色池；首次开启或重算章节会消耗 AI 额度。'
                : '尚未配置 AI 网关，当前对白将以旁白朗读。点击「前往 AI 设置」完成模型配置后即可自动分角色。'}
            </div>
          )}
          {multiMode && !aiConfigured && onOpenAiSettings && (
            <button
              type="button"
              onClick={onOpenAiSettings}
              className="mt-2 h-9 px-3 rounded-xl text-[12px] font-medium active:opacity-75"
              style={{ backgroundColor: subtleBg, color: theme.accent, border: `1px solid ${theme.accent}` }}
            >
              前往 AI 设置
            </button>
          )}
        </div>

        {/* voice */}
        <div>
          <div className="text-[13px] mb-1.5">
            {multiMode ? '旁白音色' : '音色'}
          </div>
          <select
            value={multiMode ? effectiveNarratorVoice : settings.voice}
            onChange={(e) => handleVoiceSelectChange(e.target.value)}
            className="w-full h-11 rounded-xl px-3 text-[14px] outline-none"
            style={{
              colorScheme: theme.isDark ? 'dark' : 'light',
              backgroundColor: theme.surface,
              color: theme.text,
              border: `1px solid ${theme.border}`,
            }}
          >
            {(multiMode
              ? narratorVoiceOptions
              : renderedVoices
            ).map((v) => (
              <option
                key={v.id}
                value={v.id}
                style={{ backgroundColor: theme.surface, color: theme.text }}
              >
                {v.name}
              </option>
            ))}
          </select>
          {multiMode && (
            <div className="text-[11px] mt-1.5" style={{ color: theme.secondary }}>
              已设为旁白的音色不会分配给任何角色，切换旁白后原使用该音色的角色会自动改用其他音色
            </div>
          )}
        </div>

        {multiMode && (
          <div className="space-y-2">
            <div
              className="flex items-center justify-between rounded-xl px-3 h-11 text-[13px]"
              style={cardRowStyle(theme)}
            >
              <div>
                <div>智能语气</div>
                <div className="text-[10px]" style={{ color: theme.secondary }}>
                  根据剧情微调语速与音调（Edge 参数模拟）
                </div>
              </div>
              <button
                type="button"
                onClick={() => ttsController.setSmartEmotion(!settings.smartEmotion)}
                className="h-7 px-3 rounded-full text-[12px] font-medium"
                style={{
                  backgroundColor: settings.smartEmotion ? theme.accent : theme.surface,
                  color: settings.smartEmotion ? '#fff' : theme.text,
                }}
              >
                {settings.smartEmotion ? '开启' : '关闭'}
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setSubView('roles')}
                className="flex items-center justify-between rounded-xl px-3 h-11 text-[13px] active:opacity-75"
                style={cardRowStyle(theme)}
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <Users className="w-4 h-4 shrink-0" style={{ color: theme.accent }} />
                  <span className="truncate">角色音色</span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: theme.secondary }} />
              </button>
              <button
                type="button"
                onClick={() => {
                  if (onOpenCharacterBook) onOpenCharacterBook();
                  else openCharacterBook();
                }}
                className="flex items-center justify-between rounded-xl px-3 h-11 text-[13px] active:opacity-75"
                style={cardRowStyle(theme)}
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <BookUser className="w-4 h-4 shrink-0" style={{ color: theme.accent }} />
                  <span className="truncate">人物志</span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: theme.secondary }} />
              </button>
              <button
                type="button"
                onClick={() => {
                  handleSheetClose();
                  openVoiceLibrary();
                }}
                className="col-span-2 flex items-center justify-between rounded-xl px-3 h-10 text-[12px] active:opacity-75"
                style={cardRowStyle(theme)}
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <Volume2 className="w-4 h-4 shrink-0" style={{ color: theme.accent }} />
                  <span className="truncate">打开独立音色库</span>
                </span>
                <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: theme.secondary }} />
              </button>
            </div>

            {active && (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => void ttsController.reanalyzeCurrentChapter()}
                  className="h-9 rounded-xl text-[12px] active:opacity-75"
                  style={{ backgroundColor: subtleBg, color: theme.text }}
                >
                  重新分析本章
                </button>
                <button
                  type="button"
                  disabled={clearingRolesCache}
                  onClick={() => void handleClearAnalysisCache()}
                  className="h-9 rounded-xl text-[12px] active:opacity-75 disabled:opacity-40"
                  style={{ backgroundColor: subtleBg, color: theme.text }}
                >
                  {clearingRolesCache ? '清理中…' : '清理分析缓存'}
                </button>
              </div>
            )}
          </div>
        )}

        {slider(
          '语速',
          settings.rate,
          -50,
          100,
          5,
          '%',
          (v) => updateSettings({ rate: v }),
          (v) => `${(1 + v / 100).toFixed(2)}x`,
        )}
        {slider('音调', settings.pitch, -30, 30, 2, 'Hz', (v) => updateSettings({ pitch: v }))}
        {slider('音量', settings.volume, -50, 50, 5, '%', (v) => updateSettings({ volume: v }))}
        {active && (
          <div className="text-[11px] -mt-3" style={{ color: theme.secondary }}>
            {multiMode
              ? '语速、音调会叠加到所有角色声音上；调整后将重读当前句生效'
              : '调整音色、语速或音调后，将重读当前句生效'}
          </div>
        )}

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
      )}
    </MobileSheet>
  );
};

function cardRowStyle(theme: MobileReadingTheme): React.CSSProperties {
  return {
    backgroundColor: theme.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)',
  };
}
