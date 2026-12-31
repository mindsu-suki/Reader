import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
  X,
} from 'lucide-react';
import { api } from '../../../services/api';
import { useReaderStore } from '../../../store/useReaderStore';
import type { RebuildEstimate, RebuildStatus } from '../../../types/reader';
import { formatTokenCount } from '../../../utils/aiHelpers';
import type { MobileReadingTheme } from '../../mobileThemes';

export interface RebuildModalProps {
  open: boolean;
  bookId: string;
  currentChapter: number;
  theme: MobileReadingTheme;
  onClose: () => void;
  onCompleted: () => void;
}

type ConfirmAction = 'cancel' | 'rollback' | null;

export function formatRebuildEstimateLines(est: RebuildEstimate): string[] {
  return [
    `当前阅读进度：第 ${est.currentChapter + 1} 章`,
    `目标范围：第 1 章 ~ 第 ${est.currentChapter + 1} 章（共 ${est.targetCount} 章）`,
    `本地已缓存正文：${est.cachedChapters} 章`,
    `需补抓正文：${est.uncachedChapters} 章`,
    `预计 AI 调用：${est.estimatedCallsMin} ~ ${est.estimatedCallsMax} 次`,
    '说明：长章节会按完整正文自动分批读取，实际以完整覆盖为准',
    `预计输入 Token：约 ${formatTokenCount(est.estimatedPromptTokens)}`,
    `今日剩余额度：${est.todayRemainingCalls} 次`,
    '✓ 保留已设置的角色音色',
    '✓ 保留手动调整的等级与档案',
    '✓ 支持暂停与断点续建',
  ];
}

function getErrorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isActiveState(state: string | undefined): boolean {
  return state === 'running' || state === 'paused';
}

export const RebuildModal: React.FC<RebuildModalProps> = ({
  open,
  bookId,
  currentChapter,
  theme,
  onClose,
  onCompleted,
}) => {
  const notify = useReaderStore((s) => s.notify);
  const refreshBookMemoryIndex = useReaderStore((s) => s.refreshBookMemoryIndex);
  const [estimate, setEstimate] = useState<RebuildEstimate | null>(null);
  const [status, setStatus] = useState<RebuildStatus | null>(null);
  const [loadingEstimate, setLoadingEstimate] = useState(false);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [busy, setBusy] = useState(false);
  const [retryingFailed, setRetryingFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmStart, setConfirmStart] = useState(false);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const [forceEstimateView, setForceEstimateView] = useState(false);

  const confirmTimerRef = useRef<number | null>(null);
  const seqRef = useRef(0);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const clearConfirmTimer = useCallback(() => {
    if (confirmTimerRef.current !== null) {
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = null;
    }
  }, []);

  const loadEstimate = useCallback(async () => {
    if (!bookId) return;
    const seq = seqRef.current;
    setLoadingEstimate(true);
    try {
      const est = await api.aiEstimateRebuild(bookId, currentChapter);
      if (seq !== seqRef.current) return;
      setEstimate(est);
      setError(null);
    } catch (err) {
      if (seq !== seqRef.current) return;
      setError(`获取预估失败：${getErrorText(err)}`);
    } finally {
      if (seq === seqRef.current) setLoadingEstimate(false);
    }
  }, [bookId, currentChapter]);

  const loadStatus = useCallback(async (initial = false) => {
    if (!bookId) return;
    const seq = seqRef.current;
    if (initial) setLoadingStatus(true);
    try {
      const st = await api.aiGetRebuildStatus(bookId);
      if (seq !== seqRef.current) return;
      setStatus(st);
    } catch (err) {
      if (seq !== seqRef.current || !initial) return;
      setError(`获取重建状态失败：${getErrorText(err)}`);
    } finally {
      if (initial && seq === seqRef.current) setLoadingStatus(false);
    }
  }, [bookId]);

  useEffect(() => {
    if (!open || !bookId) return;
    seqRef.current += 1;
    clearConfirmTimer();
    setConfirmStart(false);
    setConfirmAction(null);
    setForceEstimateView(false);
    setError(null);
    setStatus(null);
    setEstimate(null);
    void loadEstimate();
    void loadStatus(true);
    return () => {
      seqRef.current += 1;
      clearConfirmTimer();
    };
  }, [open, bookId, loadEstimate, loadStatus, clearConfirmTimer]);

  const isRunningOrPaused = isActiveState(status?.state);

  useEffect(() => {
    if (!open || !bookId || !isRunningOrPaused) return;
    const timer = window.setInterval(() => {
      void loadStatus(false);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [open, bookId, isRunningOrPaused, loadStatus]);

  useEffect(() => {
    if (!open) return;
    const handleInnerBack = (event: Event) => {
      if (confirmStart || confirmAction) {
        event.preventDefault();
        clearConfirmTimer();
        setConfirmStart(false);
        setConfirmAction(null);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      clearConfirmTimer();
      setConfirmStart(false);
      setConfirmAction(null);
      onCloseRef.current();
    };
    window.addEventListener('reader-ai-inner-back', handleInnerBack);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('reader-ai-inner-back', handleInnerBack);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open, confirmStart, confirmAction, clearConfirmTimer]);

  if (!open) return null;

  const subtleCardBg = theme.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.035)';
  const emeraldBadgeStyle: React.CSSProperties = {
    backgroundColor: theme.isDark ? 'rgba(16,185,129,0.16)' : 'rgba(16,185,129,0.11)',
    borderColor: theme.isDark ? 'rgba(52,211,153,0.32)' : 'rgba(5,150,105,0.24)',
    color: theme.isDark ? '#34D399' : '#047857',
  };
  const amberBadgeStyle: React.CSSProperties = {
    backgroundColor: theme.isDark ? 'rgba(245,158,11,0.16)' : 'rgba(245,158,11,0.12)',
    borderColor: theme.isDark ? 'rgba(251,191,36,0.32)' : 'rgba(217,119,6,0.28)',
    color: theme.isDark ? '#FBBF24' : '#B45309',
  };
  const errorBoxStyle: React.CSSProperties = {
    backgroundColor: theme.isDark ? 'rgba(239,68,68,0.12)' : 'rgba(239,68,68,0.08)',
    borderColor: theme.isDark ? 'rgba(239,68,68,0.35)' : 'rgba(239,68,68,0.28)',
    color: theme.isDark ? '#FCA5A5' : '#B91C1C',
  };

  const handleStartClick = async () => {
    if (busy || !bookId) return;
    if (!confirmStart) {
      setConfirmStart(true);
      clearConfirmTimer();
      confirmTimerRef.current = window.setTimeout(() => {
        setConfirmStart(false);
        confirmTimerRef.current = null;
      }, 6000);
      return;
    }
    clearConfirmTimer();
    setConfirmStart(false);
    setBusy(true);
    setError(null);
    try {
      const st = await api.aiStartRebuild(bookId, currentChapter);
      setStatus(st);
      setForceEstimateView(false);
      notify('已开始完整重建 AI 记忆', 'success');
    } catch (err) {
      setError(getErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleControl = async (action: 'pause' | 'resume' | 'cancel' | 'rollback') => {
    if (busy || !bookId) return;
    setBusy(true);
    setConfirmAction(null);
    try {
      const st = await api.aiControlRebuild(bookId, action);
      setStatus(st);
      if (action === 'pause') notify('已暂停重建任务', 'info');
      else if (action === 'resume') notify('已继续重建任务', 'info');
      else if (action === 'cancel') notify('已取消重建任务', 'info');
      else if (action === 'rollback') {
        notify('已回滚到重建前的档案', 'success');
        void refreshBookMemoryIndex(bookId);
      }
    } catch (err) {
      setError(getErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRetryFailed = async () => {
    if (!status || status.failedChapters.length === 0 || retryingFailed) return;
    setRetryingFailed(true);
    try {
      await useReaderStore.getState().syncBookMemory(bookId, status.failedChapters, {
        force: true,
        fetchUncached: true,
      });
      notify('失败章节重试已完成', 'info');
      await loadStatus(false);
      void loadEstimate();
    } catch (err) {
      setError(getErrorText(err));
    } finally {
      setRetryingFailed(false);
    }
  };

  const handleRestartFromTerminal = () => {
    setConfirmAction(null);
    setConfirmStart(false);
    setForceEstimateView(true);
    void loadEstimate();
  };

  const pct =
    status && status.totalChapters > 0
      ? Math.min(100, Math.max(0, Math.round((status.completedChapters / status.totalChapters) * 100)))
      : 0;

  const showRunningView = isRunningOrPaused || (status?.state === 'running' || status?.state === 'paused');
  const showCompletedView = !showRunningView && status?.state === 'completed' && !forceEstimateView;
  const showTerminalErrorView =
    !showRunningView &&
    !showCompletedView &&
    (status?.state === 'cancelled' || status?.state === 'error') &&
    !forceEstimateView;

  const modalContent = (
    <div className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-black/55" onClick={() => { if (!busy) onClose(); }} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="完整重建本书 AI 记忆"
        className="relative w-full sm:max-w-md max-h-[92dvh] rounded-t-2xl sm:rounded-2xl border shadow-2xl flex flex-col overflow-hidden safe-pb"
        style={{
          backgroundColor: theme.surface,
          color: theme.text,
          borderColor: theme.border,
          animation: 'slideUpSheet 220ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      >
        <div
          className="px-4 py-3 border-b flex items-center justify-between gap-2 shrink-0"
          style={{ borderColor: theme.border }}
        >
          <span className="font-semibold text-sm">完整重建本书 AI 记忆</span>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭重建窗口"
            className="min-w-[36px] min-h-[36px] -mr-2 rounded-full flex items-center justify-center opacity-75 active:opacity-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain no-scrollbar p-4 space-y-3">
          {error && (
            <div className="rounded-xl border px-3 py-2 text-xs flex items-start gap-2" style={errorBoxStyle}>
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span className="flex-1 break-words">{error}</span>
            </div>
          )}

          {showRunningView && status ? (
            <div className="space-y-3">
              <div
                className="rounded-2xl border p-3.5 space-y-3"
                style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold inline-flex items-center gap-1.5">
                    {status.state === 'running' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: theme.accent }} />
                    ) : (
                      <Pause className="w-3.5 h-3.5" style={{ color: theme.accent }} />
                    )}
                    <span>{status.state === 'paused' ? '任务已暂停' : '正在完整重建'}</span>
                  </span>
                  <span className="text-sm font-bold tabular-nums" style={{ color: theme.accent }}>
                    {pct}%
                  </span>
                </div>
                <div className="h-2 rounded-full overflow-hidden" style={{ backgroundColor: theme.border }}>
                  <div
                    className="h-full rounded-full transition-all"
                    style={{ width: `${pct}%`, backgroundColor: theme.accent }}
                  />
                </div>
                <div className="text-xs space-y-1 tabular-nums">
                  <div>已完成 {status.completedChapters}/{status.totalChapters} 章</div>
                  {status.currentChapter != null && status.state === 'running' && (
                    <div style={{ color: theme.secondary }}>当前章：第 {status.currentChapter + 1} 章</div>
                  )}
                  <div style={{ color: theme.secondary }}>已补抓正文 {status.fetchedChapters} 章</div>
                </div>
                {status.message && (
                  <div className="text-[11px] leading-relaxed break-words" style={{ color: theme.secondary }}>
                    {status.message}
                  </div>
                )}
              </div>

              {status.failedChapters.length > 0 && (
                <div className="rounded-xl border p-3 space-y-2" style={amberBadgeStyle}>
                  <div className="text-xs font-semibold">失败章节（{status.failedChapters.length} 章）</div>
                  <div className="flex flex-wrap gap-1.5">
                    {status.failedChapters.map((idx) => (
                      <span
                        key={idx}
                        className="text-[11px] px-2 py-0.5 rounded-md border tabular-nums"
                        style={{ backgroundColor: theme.surface, borderColor: theme.border }}
                      >
                        第 {idx + 1} 章
                      </span>
                    ))}
                  </div>
                  <button
                    type="button"
                    disabled={retryingFailed}
                    onClick={() => void handleRetryFailed()}
                    className="min-h-[38px] px-3 rounded-xl text-xs font-semibold border inline-flex items-center gap-1.5 disabled:opacity-50"
                    style={{ backgroundColor: theme.surface, borderColor: theme.accent, color: theme.accent }}
                  >
                    <RefreshCw className={`w-3 h-3 ${retryingFailed ? 'animate-spin' : ''}`} />
                    <span>{retryingFailed ? '正在重试…' : '重试失败章节'}</span>
                  </button>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                {status.state === 'running' ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleControl('pause')}
                    className="flex-1 min-h-[42px] px-3 rounded-xl text-xs font-semibold border inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                    style={{ backgroundColor: theme.surface, borderColor: theme.border, color: theme.text }}
                  >
                    <Pause className="w-3.5 h-3.5" />
                    <span>暂停</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleControl('resume')}
                    className="flex-1 min-h-[42px] px-3 rounded-xl text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                    style={{ backgroundColor: theme.accent }}
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>继续重建</span>
                  </button>
                )}
                {confirmAction === 'cancel' ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleControl('cancel')}
                      className="min-h-[42px] px-3 rounded-xl text-xs font-semibold text-white disabled:opacity-50"
                      style={{ backgroundColor: '#DC2626' }}
                    >
                      确认取消
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmAction(null)}
                      className="min-h-[42px] px-3 rounded-xl text-xs border"
                      style={{ borderColor: theme.border, color: theme.text }}
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmAction('cancel')}
                    className="min-h-[42px] px-3 rounded-xl text-xs font-medium border inline-flex items-center gap-1 disabled:opacity-50"
                    style={{
                      backgroundColor: theme.surface,
                      borderColor: theme.border,
                      color: theme.isDark ? '#FCA5A5' : '#DC2626',
                    }}
                  >
                    <Square className="w-3 h-3" />
                    <span>取消任务</span>
                  </button>
                )}
              </div>
              {confirmAction === 'cancel' && (
                <div className="text-[11px]" style={{ color: theme.secondary }}>
                  确认取消当前重建任务？已完成的章节记忆会保留，可稍后重新发起。
                </div>
              )}

              <button
                type="button"
                onClick={onClose}
                className="w-full min-h-[44px] rounded-xl text-xs font-semibold border"
                style={{ backgroundColor: subtleCardBg, borderColor: theme.border, color: theme.text }}
              >
                后台继续 / 关闭窗口
              </button>
            </div>
          ) : showCompletedView && status ? (
            <div className="space-y-3">
              <div
                className="rounded-2xl border p-4 space-y-2.5"
                style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
              >
                <div className="flex items-center gap-2 text-sm font-semibold" style={emeraldBadgeStyle}>
                  <CheckCircle2 className="w-4 h-4" />
                  <span>完整重建已完成</span>
                </div>
                <div className="text-xs tabular-nums">
                  已完成 {status.completedChapters}/{status.totalChapters} 章
                  {status.fetchedChapters > 0 ? ` · 本次补抓正文 ${status.fetchedChapters} 章` : ''}
                </div>
                {status.message && (
                  <p className="m-0 text-xs leading-relaxed" style={{ color: theme.secondary }}>
                    {status.message}
                  </p>
                )}
              </div>

              {status.failedChapters.length > 0 && (
                <div className="rounded-xl border p-3 space-y-2 text-xs" style={amberBadgeStyle}>
                  <div className="font-semibold">以下 {status.failedChapters.length} 章未成功处理：</div>
                  <div className="flex flex-wrap gap-1.5">
                    {status.failedChapters.map((idx) => (
                      <span key={idx} className="px-2 py-0.5 rounded-md border" style={{ backgroundColor: theme.surface, borderColor: theme.border }}>
                        第 {idx + 1} 章
                      </span>
                    ))}
                  </div>
                  <button
                    type="button"
                    disabled={retryingFailed}
                    onClick={() => void handleRetryFailed()}
                    className="min-h-[38px] px-3 rounded-xl font-semibold border inline-flex items-center gap-1.5 disabled:opacity-50"
                    style={{ backgroundColor: theme.surface, borderColor: theme.accent, color: theme.accent }}
                  >
                    {retryingFailed && <Loader2 className="w-3 h-3 animate-spin" />}
                    <span>重试失败章节</span>
                  </button>
                </div>
              )}

              {status.canRollback && (
                <div className="space-y-2">
                  {confirmAction === 'rollback' ? (
                    <div className="rounded-xl border p-2.5 space-y-2" style={amberBadgeStyle}>
                      <div className="text-xs">确认回滚到重建前的档案？本次重建产生的档案改动将被还原。</div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleControl('rollback')}
                          className="min-h-[36px] px-3 rounded-lg text-xs font-semibold text-white disabled:opacity-50"
                          style={{ backgroundColor: '#DC2626' }}
                        >
                          确认回滚
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmAction(null)}
                          className="min-h-[36px] px-3 rounded-lg text-xs border"
                          style={{ borderColor: theme.border, color: theme.text }}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmAction('rollback')}
                      className="w-full min-h-[42px] rounded-xl text-xs font-medium border inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
                      style={{ backgroundColor: theme.surface, borderColor: theme.border, color: theme.text }}
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>回滚到重建前档案</span>
                    </button>
                  )}
                </div>
              )}

              <button
                type="button"
                onClick={() => {
                  onCompleted();
                  onClose();
                }}
                className="w-full min-h-[44px] rounded-xl text-xs font-semibold text-white"
                style={{ backgroundColor: theme.accent }}
              >
                完成
              </button>
              <button
                type="button"
                onClick={handleRestartFromTerminal}
                className="w-full min-h-[40px] rounded-xl text-xs font-medium border"
                style={{ backgroundColor: theme.surface, borderColor: theme.border, color: theme.secondary }}
              >
                重新预估并开始新一轮重建
              </button>
            </div>
          ) : showTerminalErrorView && status ? (
            <div className="space-y-3">
              <div className="rounded-2xl border p-4 space-y-2" style={errorBoxStyle}>
                <div className="text-sm font-semibold">
                  {status.state === 'cancelled' ? '重建任务已取消' : '重建任务中断'}
                </div>
                <p className="m-0 text-xs leading-relaxed">
                  {status.message || (status.state === 'cancelled' ? '用户取消了本次重建任务' : '任务执行过程中发生错误')}
                </p>
              </div>
              <button
                type="button"
                onClick={handleRestartFromTerminal}
                className="w-full min-h-[44px] rounded-xl text-xs font-semibold text-white"
                style={{ backgroundColor: theme.accent }}
              >
                重新开始
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {(loadingEstimate || loadingStatus) && !estimate && (
                <div className="py-6 flex flex-col items-center gap-2 text-xs" style={{ color: theme.secondary }}>
                  <Loader2 className="w-5 h-5 animate-spin" style={{ color: theme.accent }} />
                  <span>正在统计章节与预估资源消耗…</span>
                </div>
              )}

              {estimate && (
                <div
                  className="rounded-2xl border p-3.5 space-y-2 text-xs"
                  style={{ backgroundColor: subtleCardBg, borderColor: theme.border }}
                >
                  {formatRebuildEstimateLines(estimate).map((line) => (
                    <div
                      key={line}
                      className={line.startsWith('✓') ? 'font-medium' : ''}
                      style={{
                        color: line.startsWith('✓')
                          ? theme.isDark
                            ? '#34D399'
                            : '#047857'
                          : line.startsWith('说明')
                            ? theme.secondary
                            : theme.text,
                      }}
                    >
                      {line}
                    </div>
                  ))}
                </div>
              )}

              {estimate && estimate.uncachedChapters > 0 && (
                <div className="rounded-xl border p-3 text-xs leading-relaxed" style={amberBadgeStyle}>
                  {estimate.onlineBook
                    ? '将从当前书源自动补抓未缓存章节，失败章节可单独重试'
                    : '本地书籍有未缓存正文，未缓存章节将跳过'}
                </div>
              )}

              <div className="text-[11px] leading-relaxed" style={{ color: theme.secondary }}>
                完整重建会从第 1 章开始重新整理人物、关系、势力、伏笔与大事件，过程中可关闭窗口在后台继续。
              </div>

              <button
                type="button"
                disabled={!estimate || busy || loadingEstimate}
                onClick={() => void handleStartClick()}
                className="w-full min-h-[46px] px-3 rounded-xl text-xs font-semibold text-white transition-all disabled:opacity-45"
                style={{ backgroundColor: confirmStart ? '#DC2626' : theme.accent }}
              >
                {busy
                  ? '正在启动重建…'
                  : confirmStart && estimate
                    ? `再次点击确认（预计 ${estimate.estimatedCallsMin}~${estimate.estimatedCallsMax} 次调用）`
                    : '开始完整重建'}
              </button>
              {confirmStart && (
                <div className="text-center text-[11px]" style={{ color: theme.secondary }}>
                  6 秒内再次点击将正式开始重建任务
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
};
