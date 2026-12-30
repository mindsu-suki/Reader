import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Download,
  Filter,
  Loader2,
  Plus,
  Shield,
  Timer,
  Trash2,
} from 'lucide-react';
import { api } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';
import { AutoPageMode, CleanRule, MobilePageTurnMode } from '../../types/reader';
import { computeAutoPageSchedule, describeAutoReadMode } from '../../utils/autoRead';
import {
  MOBILE_READING_THEMES,
  getAppChromeColors,
  getMobileTheme,
} from '../mobileThemes';

export interface MobileProfileViewProps {
  isDark: boolean;
}

function validateProxyUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (!['http:', 'https:', 'socks4:', 'socks5:', 'socks5h:'].includes(u.protocol)) {
      return '代理仅支持 http://、https:// 或 socks5:// 协议';
    }
    if (!u.hostname) {
      return '代理地址缺少主机名';
    }
    return null;
  } catch {
    return '代理地址格式无效，例如 http://127.0.0.1:7890';
  }
}

const PAGE_TURN_OPTIONS: ReadonlyArray<{ id: MobilePageTurnMode; label: string }> = [
  { id: 'slide', label: '左右平滑' },
  { id: 'cover', label: '覆盖仿真' },
  { id: 'scroll', label: '上下滚动' },
  { id: 'none', label: '无动画' },
];

const LINE_HEIGHT_PRESETS: ReadonlyArray<{ label: string; value: number }> = [
  { label: '紧凑 1.55', value: 1.55 },
  { label: '适中 1.85', value: 1.85 },
  { label: '舒朗 2.15', value: 2.15 },
];

const AUTO_READ_MODES: ReadonlyArray<{ id: AutoPageMode; title: string; desc: string }> = [
  { id: 'fixed', title: '固定时间', desc: '每页按固定秒数翻页' },
  { id: 'chars', title: '按字数智能', desc: '按有效字数与语速估算' },
  { id: 'lines', title: '按行数计算', desc: '按完整显示行数计算' },
];

const CHAR_SPEED_PRESETS: ReadonlyArray<{ label: string; val: number }> = [
  { label: '300', val: 300 },
  { label: '450', val: 450 },
  { label: '650', val: 650 },
  { label: '900', val: 900 },
];

export const MobileProfileView: React.FC<MobileProfileViewProps> = ({ isDark }) => {
  const c = getAppChromeColors(isDark);
  const {
    dataDir,
    settings,
    books,
    sources,
    activeBookId,
    exportingBook,
    updateSettings,
    exportActiveBook,
    notify,
  } = useReaderStore();

  // Custom ad clean rule form
  const [newRuleName, setNewRuleName] = useState('');
  const [newRulePattern, setNewRulePattern] = useState('');
  const [newRuleRegex, setNewRuleRegex] = useState(false);
  const [newRuleErr, setNewRuleErr] = useState<string | null>(null);

  // Network & chapter regex drafts
  const [proxyDraft, setProxyDraft] = useState(settings.proxyUrl);
  const [proxyDirty, setProxyDirty] = useState(false);
  const [proxyErr, setProxyErr] = useState<string | null>(null);
  const [chapterRegexDraft, setChapterRegexDraft] = useState(settings.chapterRegex);
  const [chapterRegexDirty, setChapterRegexDirty] = useState(false);
  const [chapterRegexErr, setChapterRegexErr] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const proxyFlushRef = useRef({ draft: proxyDraft, dirty: proxyDirty });
  proxyFlushRef.current = { draft: proxyDraft, dirty: proxyDirty };
  const chapterRegexFlushRef = useRef({ draft: chapterRegexDraft, dirty: chapterRegexDirty });
  chapterRegexFlushRef.current = { draft: chapterRegexDraft, dirty: chapterRegexDirty };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const storeState = useReaderStore.getState();

      const proxySnap = proxyFlushRef.current;
      if (proxySnap.dirty) {
        const trimmedProxy = proxySnap.draft.trim();
        if (!validateProxyUrl(trimmedProxy) && trimmedProxy !== storeState.settings.proxyUrl) {
          void storeState.updateSettings({ proxyUrl: trimmedProxy });
        }
      }

      const chapterSnap = chapterRegexFlushRef.current;
      if (chapterSnap.dirty) {
        const trimmedRegex = chapterSnap.draft.trim();
        if (!trimmedRegex) {
          if (storeState.settings.chapterRegex !== '') {
            void storeState.updateSettings({ chapterRegex: '' });
          }
        } else {
          void api.validateRegexPattern(trimmedRegex).then((err) => {
            if (!err) {
              const latest = useReaderStore.getState();
              if (trimmedRegex !== latest.settings.chapterRegex) {
                void latest.updateSettings({ chapterRegex: trimmedRegex });
              }
            }
          });
        }
      }
    };
  }, []);

  useEffect(() => {
    if (!proxyDirty) {
      setProxyDraft(settings.proxyUrl);
      setProxyErr(null);
    }
  }, [settings.proxyUrl, proxyDirty]);

  useEffect(() => {
    if (!chapterRegexDirty) {
      setChapterRegexDraft(settings.chapterRegex);
      setChapterRegexErr(null);
    }
  }, [settings.chapterRegex, chapterRegexDirty]);

  const currentTheme = getMobileTheme(settings.mobileThemeId);
  const enabledSourcesCount = useMemo(
    () => sources.filter((s) => s.enabled).length,
    [sources],
  );
  const activeBook = useMemo(
    () => books.find((b) => b.id === activeBookId) ?? null,
    [books, activeBookId],
  );
  const autoPageMode: AutoPageMode =
    settings.autoPageMode === 'chars' || settings.autoPageMode === 'lines'
      ? settings.autoPageMode
      : 'fixed';

  const handleAddCleanRule = async () => {
    const pattern = newRulePattern.trim();
    if (!pattern) {
      setNewRuleErr('请输入关键字或正则表达式');
      return;
    }
    if (newRuleRegex) {
      const err = await api.validateRegexPattern(pattern);
      if (!mountedRef.current) return;
      if (err) {
        setNewRuleErr(err);
        notify(err, 'error');
        return;
      }
    }
    setNewRuleErr(null);
    const rule: CleanRule = {
      id: `cr-${Date.now()}`,
      name: newRuleName.trim() || '自定义过滤',
      pattern,
      isRegex: newRuleRegex,
      enabled: true,
    };
    const latestRules = useReaderStore.getState().settings.customCleanRules;
    const ok = await updateSettings({
      customCleanRules: [...latestRules, rule],
    });
    if (ok && mountedRef.current) {
      setNewRuleName('');
      setNewRulePattern('');
      setNewRuleRegex(false);
      notify('已添加净化规则', 'success');
    }
  };

  const handleToggleCleanRule = async (id: string) => {
    const next = settings.customCleanRules.map((r) =>
      r.id === id ? { ...r, enabled: !r.enabled } : r,
    );
    await updateSettings({ customCleanRules: next });
  };

  const handleDeleteCleanRule = async (id: string) => {
    const next = settings.customCleanRules.filter((r) => r.id !== id);
    const ok = await updateSettings({ customCleanRules: next });
    if (ok) notify('已删除净化规则', 'info');
  };

  const commitProxyUrl = async () => {
    const trimmed = proxyDraft.trim();
    const err = validateProxyUrl(trimmed);
    setProxyErr(err);
    if (err) {
      notify(err, 'error');
      return;
    }
    if (trimmed === useReaderStore.getState().settings.proxyUrl) {
      setProxyDraft(trimmed);
      setProxyDirty(false);
      return;
    }
    const ok = await updateSettings({ proxyUrl: trimmed });
    if (ok && mountedRef.current) {
      setProxyDraft(trimmed);
      setProxyDirty(false);
      notify(trimmed ? '代理地址已保存' : '已清除代理地址', 'success');
    }
  };

  const commitChapterRegex = async () => {
    const trimmed = chapterRegexDraft.trim();
    const err = trimmed ? await api.validateRegexPattern(trimmed) : null;
    if (!mountedRef.current) return;
    setChapterRegexErr(err);
    if (err) {
      notify(err, 'error');
      return;
    }
    if (trimmed === useReaderStore.getState().settings.chapterRegex) {
      setChapterRegexDraft(trimmed);
      setChapterRegexDirty(false);
      return;
    }
    const ok = await updateSettings({ chapterRegex: trimmed });
    if (ok && mountedRef.current) {
      setChapterRegexDraft(trimmed);
      setChapterRegexDirty(false);
      notify(trimmed ? '自定义章节正则已保存' : '已恢复默认章节识别', 'success');
    }
  };

  return (
    <div
      className="h-full w-full overflow-y-auto no-scrollbar safe-pt"
      style={{ backgroundColor: c.bg, color: c.text }}
    >
      <div
        className="px-3.5 pt-3 space-y-3.5"
        style={{ paddingBottom: 'calc(5.25rem + env(safe-area-inset-bottom, 0px))' }}
      >
        {/* Summary Header Card */}
        <section
          className="rounded-2xl border p-4 space-y-3.5"
          style={{ backgroundColor: c.card, borderColor: c.border }}
        >
          <div className="flex items-center gap-3">
            <div
              className="w-11 h-11 rounded-2xl flex items-center justify-center shrink-0"
              style={{ backgroundColor: c.accentSoft, color: c.accent }}
            >
              <BookOpen className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-[19px] font-bold tracking-tight truncate">Reader 移动阅读</h1>
              <p className="text-[12px] mt-0.5 truncate" style={{ color: c.muted }}>
                番茄风格纯净阅读与本地/在线书源同步
              </p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <StatTile label="书架书籍" value={`${books.length}`} bg={c.input} text={c.text} muted={c.muted} />
            <StatTile
              label="已启用书源"
              value={`${enabledSourcesCount}`}
              bg={c.input}
              text={c.text}
              muted={c.muted}
            />
            <StatTile
              label="当前阅读主题"
              value={currentTheme.shortName}
              bg={c.input}
              text={c.accent}
              muted={c.muted}
            />
          </div>

          {dataDir && (
            <div
              className="text-[11px] font-mono truncate pt-2 border-t"
              style={{ borderColor: c.border, color: c.muted }}
              title={dataDir}
            >
              数据目录：{dataDir}
            </div>
          )}
        </section>

        {/* Grouped Card 1: 阅读默认外观与翻页 */}
        <section
          className="rounded-2xl border p-4 space-y-4"
          style={{ backgroundColor: c.card, borderColor: c.border }}
        >
          <div className="flex items-center gap-2">
            <BookOpen className="w-4 h-4 shrink-0" style={{ color: c.accent }} />
            <h2 className="text-[15px] font-bold">阅读默认外观与翻页</h2>
          </div>

          {/* 6 Reading Theme Swatches */}
          <div className="space-y-2">
            <span className="text-[12px] font-medium block" style={{ color: c.secondary }}>
              阅读主题背景
            </span>
            <div className="grid grid-cols-3 gap-2">
              {MOBILE_READING_THEMES.map((theme) => {
                const active = settings.mobileThemeId === theme.id;
                return (
                  <button
                    key={theme.id}
                    type="button"
                    onClick={() => void updateSettings({ mobileThemeId: theme.id })}
                    className="min-h-[48px] px-2 py-2 rounded-xl border flex flex-col items-center justify-center gap-0.5 transition-all"
                    style={{
                      backgroundColor: theme.bg,
                      borderColor: active ? c.accent : theme.border,
                      boxShadow: active ? `0 0 0 1.5px ${c.accent}` : undefined,
                    }}
                  >
                    <span
                      className="text-[13px] font-semibold whitespace-nowrap"
                      style={{ color: theme.text }}
                    >
                      {theme.shortName}
                    </span>
                    <span className="text-[10px] opacity-75" style={{ color: theme.secondary }}>
                      {theme.isDark ? '夜间' : '日间'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 4 Page-turn Mode Pills */}
          <div className="space-y-2">
            <span className="text-[12px] font-medium block" style={{ color: c.secondary }}>
              默认翻页方式
            </span>
            <div className="grid grid-cols-2 gap-2">
              {PAGE_TURN_OPTIONS.map((opt) => {
                const active = (settings.mobilePageTurnMode || 'slide') === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => void updateSettings({ mobilePageTurnMode: opt.id })}
                    className="min-h-[40px] rounded-xl border text-[13px] font-medium transition-colors"
                    style={{
                      backgroundColor: active ? c.accentSoft : c.input,
                      borderColor: active ? c.accent : c.border,
                      color: active ? c.accent : c.secondary,
                    }}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Typography Sliders */}
          <div className="space-y-3.5 pt-1 border-t" style={{ borderColor: c.border }}>
            <MobileRangeRow
              label="正文字号"
              value={settings.mobileFontSize}
              suffix="px"
              min={14}
              max={30}
              step={1}
              accent={c.accent}
              labelColor={c.secondary}
              valueColor={c.text}
              onChange={(v) => void updateSettings({ mobileFontSize: v }, { debounce: true })}
            />

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px]" style={{ color: c.secondary }}>
                  行高预设
                </span>
                <span
                  className="text-[13px] font-mono font-semibold shrink-0 whitespace-nowrap"
                  style={{ color: c.text }}
                >
                  {settings.mobileLineHeight.toFixed(2)}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {LINE_HEIGHT_PRESETS.map((preset) => {
                  const active = Math.abs(settings.mobileLineHeight - preset.value) < 0.02;
                  return (
                    <button
                      key={preset.value}
                      type="button"
                      onClick={() => void updateSettings({ mobileLineHeight: preset.value })}
                      className="min-h-[40px] rounded-xl border text-[12px] font-medium whitespace-nowrap"
                      style={{
                        backgroundColor: active ? c.accentSoft : c.input,
                        borderColor: active ? c.accent : c.border,
                        color: active ? c.accent : c.secondary,
                      }}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-2">
              <span className="text-[13px] block" style={{ color: c.secondary }}>
                段首缩进
              </span>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { label: '不缩进', indent: false, skipFirst: false },
                    { label: '全段空两格', indent: true, skipFirst: false },
                    { label: '首段不空', indent: true, skipFirst: true },
                  ] as const
                ).map((opt) => {
                  const active =
                    settings.textIndent === opt.indent &&
                    (opt.indent ? settings.mobileSkipFirstIndent === opt.skipFirst : true);
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        void updateSettings({
                          textIndent: opt.indent,
                          mobileSkipFirstIndent: opt.skipFirst,
                        })
                      }
                      className="min-h-[40px] rounded-xl border text-[12px] font-medium whitespace-nowrap"
                      style={{
                        backgroundColor: active ? c.accentSoft : c.input,
                        borderColor: active ? c.accent : c.border,
                        color: active ? c.accent : c.secondary,
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <MobileRangeRow
              label="段落间距"
              value={settings.mobileParagraphGap}
              suffix="px"
              min={6}
              max={26}
              step={2}
              accent={c.accent}
              labelColor={c.secondary}
              valueColor={c.text}
              onChange={(v) => void updateSettings({ mobileParagraphGap: v }, { debounce: true })}
            />

            <MobileRangeRow
              label="左右页边距"
              value={settings.mobilePaddingX}
              suffix="px"
              min={12}
              max={32}
              step={2}
              accent={c.accent}
              labelColor={c.secondary}
              valueColor={c.text}
              onChange={(v) => void updateSettings({ mobilePaddingX: v }, { debounce: true })}
            />
          </div>

          {/* Appearance Toggles */}
          <div className="divide-y border-t" style={{ borderColor: c.border }}>
            <MobileToggleRow
              label="显示章节标题"
              checked={settings.showChapterTitle}
              isDark={isDark}
              accent={c.accent}
              borderColor={c.border}
              textColor={c.text}
              onChange={(v) => void updateSettings({ showChapterTitle: v })}
            />
            <MobileToggleRow
              label="阅读时屏幕常亮"
              checked={settings.mobileKeepScreenOn}
              isDark={isDark}
              accent={c.accent}
              borderColor={c.border}
              textColor={c.text}
              onChange={(v) => void updateSettings({ mobileKeepScreenOn: v })}
            />
          </div>
        </section>

        {/* Grouped Card 2: 自动阅读策略 */}
        <section
          className="rounded-2xl border p-4 space-y-4"
          style={{ backgroundColor: c.card, borderColor: c.border }}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Timer className="w-4 h-4 shrink-0" style={{ color: c.accent }} />
              <h2 className="text-[15px] font-bold truncate">自动阅读策略</h2>
            </div>
          </div>

          {/* Live Summary */}
          <div
            className="rounded-xl px-3 py-2.5 text-[12px] leading-relaxed"
            style={{ backgroundColor: c.input, color: c.secondary }}
          >
            当前策略：<strong style={{ color: c.text }}>{describeAutoReadMode(settings)}</strong>
          </div>

          {/* Mode Cards */}
          <div className="grid grid-cols-1 gap-2">
            {AUTO_READ_MODES.map((m) => {
              const active = autoPageMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => void updateSettings({ autoPageMode: m.id })}
                  className="min-h-[48px] px-3.5 py-2.5 rounded-xl border text-left flex items-center justify-between gap-2 transition-colors"
                  style={{
                    backgroundColor: active ? c.accentSoft : c.input,
                    borderColor: active ? c.accent : c.border,
                  }}
                >
                  <div className="min-w-0">
                    <div
                      className="text-[14px] font-semibold"
                      style={{ color: active ? c.accent : c.text }}
                    >
                      {m.title}
                    </div>
                    <div className="text-[11px] mt-0.5" style={{ color: c.muted }}>
                      {m.desc}
                    </div>
                  </div>
                  <span
                    className="w-4 h-4 rounded-full border-2 shrink-0 flex items-center justify-center"
                    style={{ borderColor: active ? c.accent : c.muted }}
                  >
                    {active && (
                      <span
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: c.accent }}
                      />
                    )}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Mode-Specific Controls */}
          <div className="space-y-3.5 pt-1 border-t" style={{ borderColor: c.border }}>
            {autoPageMode === 'fixed' && (
              <MobileRangeRow
                label="固定翻页间隔"
                value={settings.autoPageInterval}
                suffix=" 秒/页"
                min={0.5}
                max={60}
                step={0.5}
                accent={c.accent}
                labelColor={c.secondary}
                valueColor={c.text}
                onChange={(v) => void updateSettings({ autoPageInterval: v }, { debounce: true })}
              />
            )}

            {autoPageMode === 'chars' && (
              <div className="space-y-3">
                <MobileRangeRow
                  label="目标阅读速度"
                  value={settings.autoPageCharsPerMin}
                  suffix=" 字/分"
                  min={100}
                  max={1500}
                  step={25}
                  accent={c.accent}
                  labelColor={c.secondary}
                  valueColor={c.text}
                  onChange={(v) =>
                    void updateSettings({ autoPageCharsPerMin: v }, { debounce: true })
                  }
                />
                <div className="grid grid-cols-4 gap-2">
                  {CHAR_SPEED_PRESETS.map((preset) => {
                    const active = settings.autoPageCharsPerMin === preset.val;
                    return (
                      <button
                        key={preset.val}
                        type="button"
                        onClick={() => void updateSettings({ autoPageCharsPerMin: preset.val })}
                        className="min-h-[40px] rounded-xl border text-[12px] font-mono font-medium"
                        style={{
                          backgroundColor: active ? c.accentSoft : c.input,
                          borderColor: active ? c.accent : c.border,
                          color: active ? c.accent : c.secondary,
                        }}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {autoPageMode === 'lines' && (
              <MobileRangeRow
                label="每行停留时间"
                value={Number(settings.autoPageSecPerLine.toFixed(1))}
                suffix=" 秒/行"
                min={0.3}
                max={6}
                step={0.1}
                accent={c.accent}
                labelColor={c.secondary}
                valueColor={c.text}
                onChange={(v) =>
                  void updateSettings(
                    { autoPageSecPerLine: Number(v.toFixed(1)) },
                    { debounce: true },
                  )
                }
              />
            )}

            {autoPageMode !== 'fixed' && (
              <div className="space-y-3 pt-2 border-t" style={{ borderColor: c.border }}>
                <MobileRangeRow
                  label="每页额外停顿"
                  value={settings.autoPageExtraPause}
                  suffix=" 秒"
                  min={0}
                  max={10}
                  step={0.5}
                  accent={c.accent}
                  labelColor={c.secondary}
                  valueColor={c.text}
                  onChange={(v) =>
                    void updateSettings({ autoPageExtraPause: v }, { debounce: true })
                  }
                />
                <MobileRangeRow
                  label="单页最短停留（下限）"
                  value={settings.autoPageMinInterval}
                  suffix=" 秒"
                  min={0.5}
                  max={15}
                  step={0.5}
                  accent={c.accent}
                  labelColor={c.secondary}
                  valueColor={c.text}
                  onChange={(v) =>
                    void updateSettings(
                      {
                        autoPageMinInterval: v,
                        ...(v > settings.autoPageMaxInterval ? { autoPageMaxInterval: v } : {}),
                      },
                      { debounce: true },
                    )
                  }
                />
                <MobileRangeRow
                  label="单页最长停留（上限）"
                  value={settings.autoPageMaxInterval}
                  suffix=" 秒"
                  min={5}
                  max={120}
                  step={1}
                  accent={c.accent}
                  labelColor={c.secondary}
                  valueColor={c.text}
                  onChange={(v) =>
                    void updateSettings(
                      {
                        autoPageMaxInterval: v,
                        ...(v < settings.autoPageMinInterval ? { autoPageMinInterval: v } : {}),
                      },
                      { debounce: true },
                    )
                  }
                />
              </div>
            )}
          </div>

          <div className="border-t" style={{ borderColor: c.border }}>
            <MobileToggleRow
              label="自动阅读显示倒计时与统计"
              checked={settings.autoPageShowCountdown}
              isDark={isDark}
              accent={c.accent}
              borderColor={c.border}
              textColor={c.text}
              onChange={(v) => void updateSettings({ autoPageShowCountdown: v })}
            />
          </div>

          {/* 3 Sample Duration Preview Cards */}
          <div className="space-y-2">
            <span className="text-[12px] font-medium block" style={{ color: c.secondary }}>
              翻页时长估算预览
            </span>
            {autoPageMode === 'chars' ? (
              <div className="grid grid-cols-3 gap-2">
                {[80, 180, 350].map((chars) => {
                  const sched = computeAutoPageSchedule(settings, {
                    visibleChars: chars,
                    visibleLines: 0,
                  });
                  return (
                    <div
                      key={chars}
                      className="rounded-xl border p-2.5 text-center"
                      style={{ backgroundColor: c.input, borderColor: c.border }}
                    >
                      <div className="text-[11px]" style={{ color: c.muted }}>
                        {chars} 字
                      </div>
                      <div
                        className="text-[15px] font-mono font-bold mt-0.5"
                        style={{ color: c.accent }}
                      >
                        {sched.intervalSec}s
                      </div>
                      {sched.clamped && (
                        <div className="text-[10px] text-amber-500 mt-0.5">已截断</div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : autoPageMode === 'lines' ? (
              <div className="grid grid-cols-3 gap-2">
                {[3, 8, 15].map((lines) => {
                  const sched = computeAutoPageSchedule(settings, {
                    visibleChars: 0,
                    visibleLines: lines,
                  });
                  return (
                    <div
                      key={lines}
                      className="rounded-xl border p-2.5 text-center"
                      style={{ backgroundColor: c.input, borderColor: c.border }}
                    >
                      <div className="text-[11px]" style={{ color: c.muted }}>
                        {lines} 行
                      </div>
                      <div
                        className="text-[15px] font-mono font-bold mt-0.5"
                        style={{ color: c.accent }}
                      >
                        {sched.intervalSec}s
                      </div>
                      {sched.clamped && (
                        <div className="text-[10px] text-amber-500 mt-0.5">已截断</div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div
                className="rounded-xl border p-3 text-[12px] leading-relaxed"
                style={{ backgroundColor: c.input, borderColor: c.border, color: c.secondary }}
              >
                当前每页固定停留{' '}
                <strong className="font-mono" style={{ color: c.accent }}>
                  {settings.autoPageInterval}s
                </strong>
                ；切换为「按字数智能」或「按行数计算」后，将根据当前屏内容自动调节停留时间。
              </div>
            )}
          </div>
        </section>

        {/* Grouped Card 3: 正文去广告净化 */}
        <section
          className="rounded-2xl border p-4 space-y-3.5"
          style={{ backgroundColor: c.card, borderColor: c.border }}
        >
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Filter className="w-4 h-4 shrink-0" style={{ color: c.accent }} />
              <h2 className="text-[15px] font-bold">正文去广告净化</h2>
            </div>
            <p className="text-[11px] leading-relaxed" style={{ color: c.muted }}>
              规则变更仅对新抓取或刷新的在线章节，以及新导入的本地书籍生效。
            </p>
          </div>

          <MobileToggleRow
            label="启用内置广告与水印过滤"
            checked={settings.enableBuiltinAdClean}
            isDark={isDark}
            accent={c.accent}
            borderColor={c.border}
            textColor={c.text}
            onChange={(v) => void updateSettings({ enableBuiltinAdClean: v })}
          />

          {/* Add Custom Clean Rule Form */}
          <div
            className="rounded-xl border p-3 space-y-2.5"
            style={{ backgroundColor: c.input, borderColor: c.border }}
          >
            <div className="text-[12px] font-semibold" style={{ color: c.secondary }}>
              添加自定义净化规则
            </div>
            <input
              value={newRuleName}
              onChange={(e) => setNewRuleName(e.target.value)}
              placeholder="规则名称（可选，如：去求票提示）"
              className="w-full min-h-[40px] px-3 rounded-xl border text-[13px] outline-none"
              style={{ backgroundColor: c.card, borderColor: c.border, color: c.text }}
            />
            <input
              value={newRulePattern}
              onChange={(e) => {
                setNewRulePattern(e.target.value);
                if (newRuleErr) setNewRuleErr(null);
              }}
              placeholder={newRuleRegex ? '输入正则表达式（不可匹配空串）' : '输入要屏蔽的文本关键字'}
              className={`w-full min-h-[40px] px-3 rounded-xl border text-[13px] outline-none ${
                newRuleRegex ? 'font-mono' : ''
              }`}
              style={{
                backgroundColor: c.card,
                borderColor: newRuleErr ? '#EF4444' : c.border,
                color: c.text,
              }}
            />
            {newRuleErr && <p className="text-[11px] text-red-500">{newRuleErr}</p>}

            <div className="flex items-center justify-between gap-2 pt-0.5">
              <label
                className="min-h-[40px] flex items-center gap-2 text-[13px] cursor-pointer"
                style={{ color: c.secondary }}
              >
                <input
                  type="checkbox"
                  checked={newRuleRegex}
                  onChange={(e) => {
                    setNewRuleRegex(e.target.checked);
                    if (newRuleErr) setNewRuleErr(null);
                  }}
                  className="w-4 h-4 rounded"
                  style={{ accentColor: c.accent }}
                />
                <span>使用正则</span>
              </label>

              <button
                type="button"
                onClick={() => void handleAddCleanRule()}
                className="min-h-[40px] px-4 rounded-xl text-[13px] font-semibold flex items-center gap-1 shrink-0"
                style={{ backgroundColor: c.accent, color: '#FFFFFF' }}
              >
                <Plus className="w-4 h-4" />
                <span>添加规则</span>
              </button>
            </div>
          </div>

          {/* Existing Rule List */}
          <div className="space-y-2">
            {settings.customCleanRules.length === 0 ? (
              <p className="text-[12px] text-center py-2" style={{ color: c.muted }}>
                暂无自定义净化规则
              </p>
            ) : (
              settings.customCleanRules.map((rule) => (
                <div
                  key={rule.id}
                  className="rounded-xl border px-3 py-2 flex items-center gap-2"
                  style={{ backgroundColor: c.input, borderColor: c.border }}
                >
                  <button
                    type="button"
                    onClick={() => void handleToggleCleanRule(rule.id)}
                    className="flex-1 min-w-0 text-left py-1"
                    style={{ opacity: rule.enabled ? 1 : 0.55 }}
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[13px] font-medium truncate">{rule.name}</span>
                      {rule.isRegex && (
                        <span
                          className="text-[10px] font-mono px-1.5 py-0.5 rounded shrink-0"
                          style={{ backgroundColor: c.accentSoft, color: c.accent }}
                        >
                          REGEX
                        </span>
                      )}
                    </div>
                    <div
                      className="text-[11px] font-mono truncate mt-0.5"
                      style={{ color: c.muted }}
                    >
                      {rule.pattern}
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleDeleteCleanRule(rule.id)}
                    className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 text-red-500 active:opacity-70"
                    aria-label={`删除规则 ${rule.name}`}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Grouped Card 4: 网络与高级设置 */}
        <section
          className="rounded-2xl border p-4 space-y-4"
          style={{ backgroundColor: c.card, borderColor: c.border }}
        >
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 shrink-0" style={{ color: c.accent }} />
            <h2 className="text-[15px] font-bold">网络与高级设置</h2>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="mobile-proxy-input"
              className="text-[12px] font-medium block"
              style={{ color: c.secondary }}
            >
              HTTP / SOCKS5 代理地址
            </label>
            <div className="flex items-center gap-2">
              <input
                id="mobile-proxy-input"
                value={proxyDraft}
                onChange={(e) => {
                  const val = e.target.value;
                  setProxyDraft(val);
                  setProxyDirty(val.trim() !== settings.proxyUrl);
                  if (proxyErr) setProxyErr(null);
                }}
                onBlur={() => void commitProxyUrl()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur();
                  }
                }}
                placeholder="留空直连，如 http://127.0.0.1:7890"
                className="flex-1 min-w-0 min-h-[42px] px-3 rounded-xl border font-mono text-[13px] outline-none"
                style={{
                  backgroundColor: c.input,
                  borderColor: proxyErr ? '#EF4444' : c.border,
                  color: c.text,
                }}
              />
              <button
                type="button"
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => void commitProxyUrl()}
                disabled={!proxyDirty}
                className="min-h-[42px] px-3.5 rounded-xl text-[13px] font-semibold shrink-0 whitespace-nowrap disabled:opacity-45"
                style={{
                  backgroundColor: proxyDirty ? c.accent : c.input,
                  color: proxyDirty ? '#FFFFFF' : c.secondary,
                }}
              >
                保存
              </button>
            </div>
            {proxyErr ? (
              <span className="block text-[11px] text-red-500">{proxyErr}</span>
            ) : (
              <span className="block text-[11px]" style={{ color: c.muted }}>
                支持 http / https / socks4 / socks5 / socks5h，可点击保存或失焦保存
              </span>
            )}
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="mobile-chapter-regex-input"
              className="text-[12px] font-medium block"
              style={{ color: c.secondary }}
            >
              本地 TXT 自定义分章正则
            </label>
            <div className="flex items-center gap-2">
              <input
                id="mobile-chapter-regex-input"
                value={chapterRegexDraft}
                onChange={(e) => {
                  const val = e.target.value;
                  setChapterRegexDraft(val);
                  setChapterRegexDirty(val.trim() !== settings.chapterRegex);
                  if (chapterRegexErr) setChapterRegexErr(null);
                }}
                onBlur={() => void commitChapterRegex()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur();
                  }
                }}
                placeholder="留空使用默认识别规则"
                className="flex-1 min-w-0 min-h-[42px] px-3 rounded-xl border font-mono text-[13px] outline-none"
                style={{
                  backgroundColor: c.input,
                  borderColor: chapterRegexErr ? '#EF4444' : c.border,
                  color: c.text,
                }}
              />
              <button
                type="button"
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => void commitChapterRegex()}
                disabled={!chapterRegexDirty}
                className="min-h-[42px] px-3.5 rounded-xl text-[13px] font-semibold shrink-0 whitespace-nowrap disabled:opacity-45"
                style={{
                  backgroundColor: chapterRegexDirty ? c.accent : c.input,
                  color: chapterRegexDirty ? '#FFFFFF' : c.secondary,
                }}
              >
                保存
              </button>
            </div>
            {chapterRegexErr ? (
              <span className="block text-[11px] text-red-500">{chapterRegexErr}</span>
            ) : (
              <span className="block text-[11px]" style={{ color: c.muted }}>
                导入本地 TXT 时生效，支持 (?i) 等标志，可点击保存或失焦保存
              </span>
            )}
          </div>

          <div className="pt-2 border-t space-y-2" style={{ borderColor: c.border }}>
            <button
              type="button"
              onClick={() => void exportActiveBook()}
              disabled={!activeBook || exportingBook}
              className="w-full min-h-[44px] rounded-xl text-[14px] font-semibold flex items-center justify-center gap-2 disabled:opacity-45"
              style={{ backgroundColor: c.accent, color: '#FFFFFF' }}
            >
              {exportingBook ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Download className="w-4 h-4" />
              )}
              <span>{exportingBook ? '正在导出…' : '导出当前书籍 TXT'}</span>
            </button>
            <p className="text-[11px] text-center truncate" style={{ color: c.muted }}>
              {activeBook ? `当前书籍：《${activeBook.title}》` : '请先在书架打开一本书籍'}
            </p>
          </div>
        </section>
      </div>
    </div>
  );
};

interface StatTileProps {
  label: string;
  value: string;
  bg: string;
  text: string;
  muted: string;
}

const StatTile: React.FC<StatTileProps> = ({ label, value, bg, text, muted }) => (
  <div className="rounded-xl px-2 py-2.5 text-center min-w-0" style={{ backgroundColor: bg }}>
    <div className="text-[16px] font-bold truncate" style={{ color: text }}>
      {value}
    </div>
    <div className="text-[11px] mt-0.5 truncate" style={{ color: muted }}>
      {label}
    </div>
  </div>
);

interface MobileRangeRowProps {
  label: string;
  value: number;
  suffix?: string;
  min: number;
  max: number;
  step: number;
  accent: string;
  labelColor: string;
  valueColor: string;
  onChange: (value: number) => void;
}

const MobileRangeRow: React.FC<MobileRangeRowProps> = ({
  label,
  value,
  suffix = '',
  min,
  max,
  step,
  accent,
  labelColor,
  valueColor,
  onChange,
}) => (
  <label className="block space-y-1.5">
    <div className="flex items-center justify-between gap-3">
      <span className="text-[13px] min-w-0 truncate" style={{ color: labelColor }}>
        {label}
      </span>
      <span
        className="text-[13px] font-mono font-semibold shrink-0 whitespace-nowrap"
        style={{ color: valueColor }}
      >
        {value}
        {suffix}
      </span>
    </div>
    <div className="min-h-[32px] flex items-center">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full h-2 cursor-pointer"
        style={{ accentColor: accent }}
      />
    </div>
  </label>
);

interface MobileToggleRowProps {
  label: string;
  checked: boolean;
  isDark: boolean;
  accent: string;
  borderColor: string;
  textColor: string;
  onChange: (checked: boolean) => void;
}

const MobileToggleRow: React.FC<MobileToggleRowProps> = ({
  label,
  checked,
  isDark,
  accent,
  borderColor,
  textColor,
  onChange,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    onClick={() => onChange(!checked)}
    className="w-full min-h-[48px] flex items-center justify-between gap-3 text-left"
    style={{ borderColor, color: textColor }}
  >
    <span className="text-[14px] min-w-0 truncate">{label}</span>
    <span
      className="relative inline-flex w-11 h-6 rounded-full shrink-0 transition-colors duration-200"
      style={{
        backgroundColor: checked ? accent : isDark ? '#3A3D47' : '#D1D5DB',
      }}
    >
      <span
        className={`inline-block w-5 h-5 rounded-full bg-white shadow transform transition-transform duration-200 mt-0.5 ${
          checked ? 'translate-x-[22px]' : 'translate-x-0.5'
        }`}
      />
    </span>
  </button>
);
