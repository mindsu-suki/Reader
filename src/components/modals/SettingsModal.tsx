import React, { useEffect, useRef, useState } from 'react';
import {
  Filter,
  Keyboard,
  Palette,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Settings,
  Shield,
  Timer,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import { api, DEFAULT_SETTINGS } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';
import {
  IDE_BLEND_PRESETS,
  hexToRgba,
  normalizeHexColor,
  normalizeHexDraftInput,
} from '../../themes/ideThemes';
import { AppSettings, AutoPageMode, CleanRule, PrefixStyle } from '../../types/reader';
import { computeAutoPageSchedule, describeAutoReadMode } from '../../utils/autoRead';
import { resolveDesktopPadding } from '../../mobile/mobileFonts';
import {
  eventToHotkeyString,
  formatHotkeyLabel,
  isValidGlobalHotkey,
  normalizeHotkeyString,
  shouldIgnoreHotkeyRecordingKey,
} from '../../utils/hotkeys';

const FONT_PRESETS = [
  { label: 'JetBrains Mono (IDEA 默认)', value: "'JetBrains Mono', 'Consolas', 'Microsoft YaHei UI', monospace" },
  { label: 'Consolas (VS Code 默认)', value: "'Consolas', 'Cascadia Code', 'Microsoft YaHei UI', monospace" },
  { label: 'Cascadia Code / Mono', value: "'Cascadia Code', 'Cascadia Mono', 'Microsoft YaHei UI', monospace" },
  { label: 'Fira Code 等宽编程字体', value: "'Fira Code', 'Consolas', 'Microsoft YaHei UI', monospace" },
  { label: '微软雅黑 UI', value: "'Microsoft YaHei UI', 'PingFang SC', sans-serif" },
];

type HotkeyField =
  | 'bossHotkey'
  | 'pageUpHotkey'
  | 'pageDownHotkey'
  | 'toggleToolbarHotkey'
  | 'prevChapterHotkey'
  | 'nextChapterHotkey'
  | 'autoScrollHotkey'
  | 'toggleTopHotkey';

interface HotkeyMeta {
  field: HotkeyField;
  label: string;
  desc: string;
  defaultVal: string;
  isGlobal?: boolean;
}

const GLOBAL_HOTKEYS: HotkeyMeta[] = [
  {
    field: 'bossHotkey',
    label: '系统老板键（显示 / 隐藏悬浮窗）',
    desc: '系统级全局生效，无论焦点在 IDEA、VS Code 或任意其他窗口均可秒隐/秒显',
    defaultVal: DEFAULT_SETTINGS.bossHotkey,
    isGlobal: true,
  },
];

const LOCAL_HOTKEYS: HotkeyMeta[] = [
  {
    field: 'pageUpHotkey',
    label: '上一页（按行精准上翻）',
    desc: '小窗口防裁切，精准回翻至上一整页完整文本',
    defaultVal: DEFAULT_SETTINGS.pageUpHotkey,
  },
  {
    field: 'pageDownHotkey',
    label: '下一页（按行精准下翻）',
    desc: '翻页正好落在当前完整显示的最后一行的下一行',
    defaultVal: DEFAULT_SETTINGS.pageDownHotkey,
  },
  {
    field: 'toggleToolbarHotkey',
    label: '显示 / 隐藏顶部常驻菜单栏',
    desc: '按一次展示常驻菜单栏（用于拖拽/切换设置），再按一次隐藏',
    defaultVal: DEFAULT_SETTINGS.toggleToolbarHotkey,
  },
  {
    field: 'prevChapterHotkey',
    label: '上一章',
    desc: '快速跳转到上一章节开头',
    defaultVal: DEFAULT_SETTINGS.prevChapterHotkey,
  },
  {
    field: 'nextChapterHotkey',
    label: '下一章',
    desc: '快速跳转到下一章节开头',
    defaultVal: DEFAULT_SETTINGS.nextChapterHotkey,
  },
  {
    field: 'autoScrollHotkey',
    label: '开始 / 暂停自动翻页',
    desc: '按设定时间间隔定时按行精准翻页（支持自动跨章衔接）',
    defaultVal: DEFAULT_SETTINGS.autoScrollHotkey,
  },
  {
    field: 'toggleTopHotkey',
    label: '切换窗口置顶',
    desc: '切换悬浮窗是否始终位于其他窗口最前',
    defaultVal: DEFAULT_SETTINGS.toggleTopHotkey,
  },
];

const ALL_HOTKEYS: HotkeyMeta[] = [...GLOBAL_HOTKEYS, ...LOCAL_HOTKEYS];

const RESERVED_SHORTCUTS = new Set([
  'Escape',
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'F5',
  'Ctrl+F5',
  'Ctrl+O',
  'Ctrl+,',
  'Ctrl+F',
  'Ctrl+M',
  'Ctrl+=',
  'Ctrl+-',
]);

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

export const SettingsModal: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const {
    activeModal,
    settings,
    dataDir,
    autoScroll,
    setActiveModal,
    updateSettings,
    applyPreset,
    toggleAutoScroll,
    notify,
  } = useReaderStore();

  const [tab, setTab] = useState<'blend' | 'font' | 'autoread' | 'hotkeys' | 'cleaner' | 'window'>('blend');
  const desktopPadding = resolveDesktopPadding(settings);
  const [syncDesktopPadding, setSyncDesktopPadding] = useState(
    () => desktopPadding.left === desktopPadding.right,
  );
  const [newRuleName, setNewRuleName] = useState('');
  const [newRulePattern, setNewRulePattern] = useState('');
  const [newRuleRegex, setNewRuleRegex] = useState(false);
  const [newRuleErr, setNewRuleErr] = useState<string | null>(null);

  const [proxyDraft, setProxyDraft] = useState(settings.proxyUrl);
  const [proxyErr, setProxyErr] = useState<string | null>(null);
  const [chapterRegexDraft, setChapterRegexDraft] = useState(settings.chapterRegex);
  const [chapterRegexErr, setChapterRegexErr] = useState<string | null>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  const newRuleRegexSeqRef = useRef(0);
  const chapterRegexLiveSeqRef = useRef(0);
  const chapterRegexCommitSeqRef = useRef(0);

  // Defensive against malformed Preview customCleanRules (null / non-array / null items).
  const cleanRules: CleanRule[] = Array.isArray(settings.customCleanRules)
    ? settings.customCleanRules.filter(
        (r): r is CleanRule => Boolean(r && typeof r === 'object' && typeof r.id === 'string'),
      )
    : [];
  const safeFontSize = Number.isFinite(settings.fontSize)
    ? Math.min(28, Math.max(10, settings.fontSize))
    : DEFAULT_SETTINGS.fontSize;

  useEffect(() => {
    setSyncDesktopPadding(desktopPadding.left === desktopPadding.right);
  }, [desktopPadding.left, desktopPadding.right]);

  useEffect(() => {
    setProxyDraft(settings.proxyUrl);
    setProxyErr(null);
  }, [settings.proxyUrl]);

  useEffect(() => {
    setChapterRegexDraft(settings.chapterRegex);
    setChapterRegexErr(null);
  }, [settings.chapterRegex]);

  // Flush pending debounced slider/color edits on internal tab switch or unmount.
  useEffect(() => {
    return () => {
      void useReaderStore.getState().flushPendingSettings();
    };
  }, [tab]);

  useEffect(() => {
    if (!embedded && activeModal !== 'settings') {
      void useReaderStore.getState().flushPendingSettings();
    }
  }, [embedded, activeModal]);

  // Live Rust regex validation (200ms debounce + seq guard against out-of-order IPC replies).
  useEffect(() => {
    if (!newRuleRegex || !newRulePattern.trim()) return;
    const pat = newRulePattern.trim();
    const seq = ++newRuleRegexSeqRef.current;
    const timer = window.setTimeout(() => {
      void api.validateRegexPattern(pat).then((err) => {
        if (seq !== newRuleRegexSeqRef.current) return;
        setNewRuleErr(err);
      });
    }, 200);
    return () => clearTimeout(timer);
  }, [newRuleRegex, newRulePattern]);

  useEffect(() => {
    const trimmed = chapterRegexDraft.trim();
    if (!trimmed) {
      setChapterRegexErr(null);
      return;
    }
    const seq = ++chapterRegexLiveSeqRef.current;
    const timer = window.setTimeout(() => {
      void api.validateRegexPattern(trimmed).then((err) => {
        if (seq !== chapterRegexLiveSeqRef.current) return;
        setChapterRegexErr(err);
      });
    }, 200);
    return () => clearTimeout(timer);
  }, [chapterRegexDraft]);

  // Initial focus + Tab/Shift+Tab focus trap + restore focus on close (non-embedded dialog).
  useEffect(() => {
    if (embedded || activeModal !== 'settings') return;
    const prevFocus = document.activeElement as HTMLElement | null;
    const root = dialogRef.current;
    if (!root) return;
    const getFocusable = () =>
      Array.from(
        root.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.getClientRects().length > 0);
    const first = getFocusable()[0] || root;
    first.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const items = getFocusable();
      if (!items.length) return;
      const firstEl = items[0];
      const lastEl = items[items.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === firstEl || !root.contains(active))) {
        e.preventDefault();
        lastEl.focus();
      } else if (!e.shiftKey && (active === lastEl || !root.contains(active))) {
        e.preventDefault();
        firstEl.focus();
      }
    };
    root.addEventListener('keydown', onKeyDown);
    return () => {
      root.removeEventListener('keydown', onKeyDown);
      prevFocus?.focus?.();
    };
  }, [embedded, activeModal]);

  if (!embedded && activeModal !== 'settings') return null;

  const handleAddCleanRule = async () => {
    const pat = newRulePattern.trim();
    if (!pat) {
      setNewRuleErr('请输入关键字或正则表达式');
      return;
    }
    if (newRuleRegex) {
      const seq = ++newRuleRegexSeqRef.current;
      const err = await api.validateRegexPattern(pat);
      if (seq !== newRuleRegexSeqRef.current || pat !== newRulePattern.trim()) return;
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
      pattern: pat,
      isRegex: newRuleRegex,
      enabled: true,
    };
    const ok = await updateSettings({ customCleanRules: [...cleanRules, rule] });
    if (ok) {
      setNewRuleName('');
      setNewRulePattern('');
      notify('已添加净化规则', 'success');
    }
  };

  const commitProxyUrl = async () => {
    const trimmed = proxyDraft.trim();
    const err = validateProxyUrl(trimmed);
    setProxyErr(err);
    if (err) {
      notify(err, 'error');
      return;
    }
    if (trimmed !== settings.proxyUrl) {
      const ok = await updateSettings({ proxyUrl: trimmed });
      if (ok) notify(trimmed ? '代理地址已保存' : '已清除代理地址', 'success');
    }
  };

  const commitChapterRegex = async () => {
    const trimmed = chapterRegexDraft.trim();
    const seq = ++chapterRegexCommitSeqRef.current;
    const err = trimmed ? await api.validateRegexPattern(trimmed) : null;
    if (seq !== chapterRegexCommitSeqRef.current) return;
    setChapterRegexErr(err);
    if (err) {
      notify(err, 'error');
      return;
    }
    if (trimmed !== settings.chapterRegex) {
      const ok = await updateSettings({ chapterRegex: trimmed });
      if (ok) notify(trimmed ? '自定义章节正则已保存' : '已恢复默认章节识别', 'success');
    }
  };

  const handleAssignHotkey = async (meta: HotkeyMeta, value: string) => {
    if (value && !normalizeHotkeyString(value)) {
      notify(`无法识别按键组合：${value}`, 'error');
      return;
    }
    const normalized = value ? normalizeHotkeyString(value) : '';
    if (meta.isGlobal && !normalized) {
      notify('全局老板键不能为空，可按 Esc 取消或使用恢复默认', 'info');
      return;
    }
    if (normalized) {
      if (meta.isGlobal && !isValidGlobalHotkey(normalized)) {
        notify('全局老板键需包含修饰键（如 Alt+H / Ctrl+Shift+H）或 F1-F12，且仅支持常见按键', 'error');
        return;
      }
      if (!meta.isGlobal && RESERVED_SHORTCUTS.has(normalized)) {
        notify(`快捷键 ${formatHotkeyLabel(normalized)} 已被内置操作占用，请换一个按键`, 'error');
        return;
      }
      const conflict = ALL_HOTKEYS.find(
        (other) =>
          other.field !== meta.field &&
          normalizeHotkeyString(settings[other.field]) === normalized,
      );
      if (conflict) {
        notify(`快捷键 ${formatHotkeyLabel(normalized)} 已被「${conflict.label}」占用`, 'error');
        return;
      }
    }
    const ok = await updateSettings({ [meta.field]: normalized } as Partial<AppSettings>);
    if (!ok) return;
    notify(
      normalized
        ? `已将「${meta.label}」设为 ${formatHotkeyLabel(normalized)}`
        : `已清空「${meta.label}」快捷键`,
      'success',
    );
  };

  const handleResetHotkeys = async () => {
    const ok = await updateSettings({
      bossHotkey: DEFAULT_SETTINGS.bossHotkey,
      pageUpHotkey: DEFAULT_SETTINGS.pageUpHotkey,
      pageDownHotkey: DEFAULT_SETTINGS.pageDownHotkey,
      toggleToolbarHotkey: DEFAULT_SETTINGS.toggleToolbarHotkey,
      prevChapterHotkey: DEFAULT_SETTINGS.prevChapterHotkey,
      nextChapterHotkey: DEFAULT_SETTINGS.nextChapterHotkey,
      autoScrollHotkey: DEFAULT_SETTINGS.autoScrollHotkey,
      toggleTopHotkey: DEFAULT_SETTINGS.toggleTopHotkey,
    });
    if (!ok) return;
    notify('已恢复全部默认快捷键（W/S 翻页 · F11 菜单栏 · Alt+H 全局老板键）', 'success');
  };

  const body = (
    <div
      ref={dialogRef}
      role={embedded ? undefined : 'dialog'}
      aria-modal={embedded ? undefined : true}
      aria-labelledby={embedded ? undefined : 'settings-modal-title'}
      tabIndex={embedded ? undefined : -1}
      onClick={(e) => e.stopPropagation()}
      className={
        embedded
          ? 'w-full h-full flex flex-col overflow-hidden text-xs'
          : 'w-full max-w-2xl h-full sm:h-[84vh] sm:max-h-[800px] flex flex-col sm:rounded-lg border shadow-2xl overflow-hidden text-xs'
      }
      style={{
        backgroundColor: 'var(--bg-elevated)',
        borderColor: 'var(--border-strong)',
        color: 'var(--fg-primary)',
      }}
    >
      {!embedded && (
        <div
          className="px-4 py-2.5 border-b flex items-center justify-between shrink-0"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="flex items-center gap-2">
            <Settings className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            <span id="settings-modal-title" className="font-semibold text-sm">
              悬浮窗外观、快捷键与净化设置
            </span>
          </div>
          <button
            type="button"
            onClick={() => setActiveModal(null)}
            aria-label="关闭"
            title="关闭"
            className="p-1 rounded hover:bg-[var(--bg-hover)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="flex-1 flex flex-col sm:flex-row overflow-hidden">
        {/* Nav (horizontal scroll strip on mobile, left sidebar on desktop) */}
        <div
          className="w-full sm:w-36 shrink-0 border-b sm:border-b-0 sm:border-r p-1.5 sm:p-2 flex sm:flex-col gap-1 overflow-x-auto sm:overflow-x-visible"
          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-sidebar)' }}
        >
          {[
            { id: 'blend' as const, label: 'IDE 融入预设', icon: <Palette className="w-3.5 h-3.5 shrink-0" /> },
            { id: 'font' as const, label: '字体与排版', icon: <Type className="w-3.5 h-3.5 shrink-0" /> },
            { id: 'autoread' as const, label: '自动阅读', icon: <Timer className="w-3.5 h-3.5 shrink-0" /> },
            { id: 'hotkeys' as const, label: '快捷键设置', icon: <Keyboard className="w-3.5 h-3.5 shrink-0" /> },
            { id: 'cleaner' as const, label: '去广告净化', icon: <Filter className="w-3.5 h-3.5 shrink-0" /> },
            { id: 'window' as const, label: '窗口与网络', icon: <Shield className="w-3.5 h-3.5 shrink-0" /> },
          ].map((item) => (
            <button
              key={item.id}
              onClick={() => setTab(item.id)}
              className="shrink-0 sm:w-full px-2.5 py-2 rounded text-left flex items-center gap-2 whitespace-nowrap hover:bg-[var(--bg-hover)]"
              style={{
                backgroundColor: tab === item.id ? 'var(--accent-soft)' : undefined,
                color: tab === item.id ? 'var(--fg-primary)' : 'var(--fg-secondary)',
              }}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto modal-scroll p-4 space-y-4">
          {tab === 'blend' && (
            <>
              {/* Live swatch preview */}
              <div
                className="rounded-md p-3 border"
                style={{
                  backgroundColor: hexToRgba(settings.bgColor, settings.bgOpacity),
                  borderColor: 'var(--border-strong)',
                  fontFamily: settings.fontFamily,
                  fontSize: `${settings.fontSize}px`,
                  lineHeight: settings.lineHeight,
                }}
              >
                <div style={{ color: hexToRgba(settings.titleColor, settings.textOpacity) }}>
                  {settings.prefixStyle === 'slash' ? '// ' : settings.prefixStyle === 'star' ? '* ' : settings.prefixStyle === 'hash' ? '# ' : ''}
                  第 42 章 实时悬浮窗融入效果预览
                </div>
                <div style={{ color: hexToRgba(settings.textColor, settings.textOpacity) }}>
                  {settings.prefixStyle === 'slash' ? '// ' : settings.prefixStyle === 'star' ? '* ' : settings.prefixStyle === 'hash' ? '# ' : ''}
                  背景 {settings.bgColor} ({Math.round(settings.bgOpacity * 100)}%) · 字色 {settings.textColor} ({Math.round(settings.textOpacity * 100)}%) · {settings.fontSize}px
                </div>
              </div>

              {/* 10 Exact IDE Presets */}
              <div className="space-y-2">
                <div className="font-semibold">一键对齐目标 IDE（同时同步背景色、字色、字体与字号）</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {IDE_BLEND_PRESETS.map((p) => {
                    const active = p.id === settings.themeId;
                    return (
                      <button
                        key={p.id}
                        onClick={() => void applyPreset(p.id)}
                        className="p-2.5 rounded border text-left transition-all hover:opacity-95"
                        style={{
                          backgroundColor: p.bgOpacity === 0 ? 'var(--bg-input)' : p.bgColor,
                          borderColor: active ? p.accent : 'var(--border-strong)',
                          boxShadow: active ? `0 0 0 1px ${p.accent}` : undefined,
                        }}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span
                            className="font-medium truncate text-[12px]"
                            style={{ color: p.bgOpacity === 0 ? 'var(--fg-primary)' : p.textColor }}
                          >
                            {p.shortName}
                          </span>
                          <span
                            className="text-[10px] font-mono px-1 rounded shrink-0"
                            style={{
                              backgroundColor: 'rgba(128,128,128,0.18)',
                              color: p.bgOpacity === 0 ? 'var(--fg-secondary)' : p.titleColor,
                            }}
                          >
                            {p.fontSize}px
                          </span>
                        </div>
                        <div
                          className="text-[10px] mt-1 font-mono truncate opacity-80"
                          style={{ color: p.bgOpacity === 0 ? 'var(--fg-muted)' : p.titleColor }}
                        >
                          {p.bgOpacity === 0 ? '透明 0%' : p.bgColor} · {p.textColor}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Fine-grained color & dual opacity tuning */}
              <div className="space-y-3 pt-2 border-t" style={{ borderColor: 'var(--border)' }}>
                <div className="font-semibold">精细色值 & 独立透明度微调（严丝合缝无色差）</div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <ColorField
                    label="背景颜色"
                    value={settings.bgColor}
                    onChange={(v, immediate) =>
                      void updateSettings({ bgColor: v }, immediate ? undefined : { debounce: true })
                    }
                  />
                  <ColorField
                    label="正文颜色"
                    value={settings.textColor}
                    onChange={(v, immediate) =>
                      void updateSettings({ textColor: v }, immediate ? undefined : { debounce: true })
                    }
                  />
                  <ColorField
                    label="标题颜色"
                    value={settings.titleColor}
                    onChange={(v, immediate) =>
                      void updateSettings(
                        { titleColor: v },
                        immediate ? undefined : { debounce: true },
                      )
                    }
                  />
                </div>

                <RangeRow
                  label="背景透明度（Ctrl+滚轮，0% 即纯透明文字浮层）"
                  value={Math.round(settings.bgOpacity * 100)}
                  suffix="%"
                  min={0}
                  max={100}
                  step={1}
                  onChange={(v) => void updateSettings({ bgOpacity: v / 100 }, { debounce: true })}
                />
                <RangeRow
                  label="文字透明度（Alt+滚轮）"
                  value={Math.round(settings.textOpacity * 100)}
                  suffix="%"
                  min={15}
                  max={100}
                  step={5}
                  onChange={(v) => void updateSettings({ textOpacity: v / 100 }, { debounce: true })}
                />

                <div className="grid grid-cols-2 gap-2">
                  <label className="block space-y-1">
                    <span style={{ color: 'var(--fg-secondary)' }}>轻量注释行前缀（可选）</span>
                    <select
                      value={settings.prefixStyle}
                      onChange={(e) =>
                        void updateSettings({ prefixStyle: e.target.value as PrefixStyle })
                      }
                      className="w-full px-2.5 py-1.5 rounded border outline-none font-mono"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--fg-primary)',
                      }}
                    >
                      <option value="none">无前缀（纯净文字）</option>
                      <option value="slash">// 单行注释前缀</option>
                      <option value="star">* Javadoc 块注释前缀</option>
                      <option value="hash"># Python / Shell 注释前缀</option>
                    </select>
                  </label>
                  <div className="flex items-end">
                    <ToggleRow
                      label="显示 1px 辅助边框线"
                      checked={settings.showBorder}
                      onChange={(v) => void updateSettings({ showBorder: v })}
                    />
                  </div>
                </div>
              </div>
            </>
          )}

          {tab === 'font' && (
            <div className="space-y-3.5">
              <label className="block space-y-1">
                <span className="font-medium">预设编程字体</span>
                <select
                  value={
                    FONT_PRESETS.some((f) => f.value === settings.fontFamily)
                      ? settings.fontFamily
                      : ''
                  }
                  onChange={(e) => {
                    if (e.target.value) void updateSettings({ fontFamily: e.target.value });
                  }}
                  className="w-full px-2.5 py-1.5 rounded border outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--fg-primary)',
                  }}
                >
                  <option value="">-- 选择常用 IDE 字体或下方自定义 --</option>
                  {FONT_PRESETS.map((f) => (
                    <option key={f.value} value={f.value}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="font-medium">自定义字体族 CSS（可填任意系统已装字体名）</span>
                <input
                  value={settings.fontFamily}
                  onChange={(e) =>
                    void updateSettings({ fontFamily: e.target.value }, { debounce: true })
                  }
                  className="w-full px-2.5 py-1.5 rounded border font-mono outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--fg-primary)',
                  }}
                />
              </label>

              <RangeRow
                label="字体大小（0.5px 精细步进，对齐 IDE 字号）"
                value={safeFontSize}
                suffix="px"
                min={10}
                max={28}
                step={0.5}
                onChange={(v) => void updateSettings({ fontSize: v }, { debounce: true })}
              />
              <RangeRow
                label="行高倍率"
                value={settings.lineHeight}
                min={1.15}
                max={2.4}
                step={0.05}
                onChange={(v) => void updateSettings({ lineHeight: v }, { debounce: true })}
              />
              <RangeRow
                label="字间距"
                value={settings.letterSpacing}
                suffix="px"
                min={0}
                max={3}
                step={0.2}
                onChange={(v) => void updateSettings({ letterSpacing: v }, { debounce: true })}
              />
              <RangeRow
                label="段落间距"
                value={settings.paragraphGap}
                suffix="px"
                min={0}
                max={20}
                step={1}
                onChange={(v) => void updateSettings({ paragraphGap: v }, { debounce: true })}
              />
              <div className="space-y-2.5 p-2.5 rounded border" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-editor)' }}>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">左右边距（支持独立控制）</span>
                  <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer select-none" style={{ color: 'var(--fg-secondary)' }}>
                    <input
                      type="checkbox"
                      checked={syncDesktopPadding}
                      className="accent-[var(--accent)]"
                      onChange={(e) => {
                        const next = e.target.checked;
                        setSyncDesktopPadding(next);
                        if (next && desktopPadding.left !== desktopPadding.right) {
                          const avg = Math.round((desktopPadding.left + desktopPadding.right) / 2);
                          void updateSettings({
                            paddingX: avg,
                            paddingLeft: avg,
                            paddingRight: avg,
                          });
                        }
                      }}
                    />
                    <span>左右同步</span>
                  </label>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <RangeRow
                    label="左边距"
                    value={desktopPadding.left}
                    suffix="px"
                    min={0}
                    max={64}
                    step={1}
                    onChange={(v) => {
                      if (syncDesktopPadding) {
                        void updateSettings(
                          { paddingX: v, paddingLeft: v, paddingRight: v },
                          { debounce: true },
                        );
                      } else {
                        void updateSettings(
                          {
                            paddingX: Math.round((v + desktopPadding.right) / 2),
                            paddingLeft: v,
                            paddingRight: desktopPadding.right,
                          },
                          { debounce: true },
                        );
                      }
                    }}
                  />
                  <RangeRow
                    label="右边距"
                    value={desktopPadding.right}
                    suffix="px"
                    min={0}
                    max={64}
                    step={1}
                    onChange={(v) => {
                      if (syncDesktopPadding) {
                        void updateSettings(
                          { paddingX: v, paddingLeft: v, paddingRight: v },
                          { debounce: true },
                        );
                      } else {
                        void updateSettings(
                          {
                            paddingX: Math.round((desktopPadding.left + v) / 2),
                            paddingLeft: desktopPadding.left,
                            paddingRight: v,
                          },
                          { debounce: true },
                        );
                      }
                    }}
                  />
                </div>
              </div>
              <RangeRow
                label="上下边距"
                value={settings.paddingY}
                suffix="px"
                min={2}
                max={28}
                step={2}
                onChange={(v) => void updateSettings({ paddingY: v }, { debounce: true })}
              />

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <ToggleRow
                  label="显示章节标题"
                  checked={settings.showChapterTitle}
                  onChange={(v) => void updateSettings({ showChapterTitle: v })}
                />
                <ToggleRow
                  label="首行缩进两字符"
                  checked={settings.textIndent}
                  onChange={(v) => void updateSettings({ textIndent: v })}
                />
                <ToggleRow
                  label="右下角微弱进度提示"
                  checked={settings.showProgressHint}
                  onChange={(v) => void updateSettings({ showProgressHint: v })}
                />
              </div>
            </div>
          )}

          {tab === 'autoread' && (
            <div className="space-y-4">
              {/* Status & Quick Toggle */}
              <div
                className="p-3 rounded border flex flex-wrap items-center justify-between gap-2"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-editor)' }}
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-2 font-semibold">
                    <span>自动阅读状态</span>
                    <span
                      className="px-1.5 py-0.5 rounded text-[10px] font-medium"
                      style={{
                        backgroundColor: autoScroll ? 'var(--accent-soft)' : 'rgba(128,128,128,0.18)',
                        color: autoScroll ? 'var(--accent)' : 'var(--fg-secondary)',
                      }}
                    >
                      {autoScroll ? '运行中' : '已暂停'}
                    </span>
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                    当前策略：{describeAutoReadMode(settings)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={toggleAutoScroll}
                  className="px-3 py-1.5 rounded font-medium flex items-center gap-1.5 shrink-0"
                  style={{
                    backgroundColor: autoScroll ? 'var(--bg-input)' : 'var(--accent)',
                    color: autoScroll ? 'var(--fg-primary)' : '#fff',
                    border: autoScroll ? '1px solid var(--border-strong)' : 'none',
                  }}
                >
                  {autoScroll ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  <span>{autoScroll ? '暂停自动阅读' : '立即开启'}</span>
                </button>
              </div>

              {/* Mode Selector */}
              <div className="space-y-2">
                <div className="font-semibold">翻页时机逻辑</div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {(
                    [
                      {
                        id: 'fixed' as AutoPageMode,
                        title: '固定时间',
                        desc: '每页严格按固定秒数翻页',
                      },
                      {
                        id: 'chars' as AutoPageMode,
                        title: '按字数智能',
                        desc: '统计当前页可见有效字数，按阅读速度自动计算',
                      },
                      {
                        id: 'lines' as AutoPageMode,
                        title: '按行数计算',
                        desc: '统计当前页完整显示行数，按秒/行自动计算',
                      },
                    ] as const
                  ).map((item) => {
                    const active = (settings.autoPageMode || 'fixed') === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => void updateSettings({ autoPageMode: item.id })}
                        className="p-2.5 rounded border text-left transition-colors hover:bg-[var(--bg-hover)]"
                        style={{
                          borderColor: active ? 'var(--accent)' : 'var(--border)',
                          backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-editor)',
                        }}
                      >
                        <div className="font-semibold text-[12px]">{item.title}</div>
                        <div className="text-[10px] mt-1 leading-snug" style={{ color: 'var(--fg-muted)' }}>
                          {item.desc}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Mode-specific sliders */}
              <div
                className="p-3 rounded border space-y-3"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-editor)' }}
              >
                {(settings.autoPageMode || 'fixed') === 'fixed' && (
                  <RangeRow
                    label="固定翻页间隔"
                    value={settings.autoPageInterval}
                    suffix=" 秒/页"
                    min={0.5}
                    max={60}
                    step={0.5}
                    onChange={(v) => void updateSettings({ autoPageInterval: v }, { debounce: true })}
                  />
                )}

                {settings.autoPageMode === 'chars' && (
                  <div className="space-y-3">
                    <RangeRow
                      label="目标阅读速度（可见有效字数，自动排除空白与注释前缀）"
                      value={settings.autoPageCharsPerMin}
                      suffix=" 字/分钟"
                      min={100}
                      max={1500}
                      step={25}
                      onChange={(v) =>
                        void updateSettings({ autoPageCharsPerMin: v }, { debounce: true })
                      }
                    />
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] mr-1" style={{ color: 'var(--fg-muted)' }}>
                        快捷语速：
                      </span>
                      {[
                        { label: '慢读 300', val: 300 },
                        { label: '适中 450', val: 450 },
                        { label: '快速 650', val: 650 },
                        { label: '速览 900', val: 900 },
                      ].map((preset) => (
                        <button
                          key={preset.val}
                          type="button"
                          onClick={() => void updateSettings({ autoPageCharsPerMin: preset.val })}
                          className="px-2 py-1 rounded border text-[11px] hover:bg-[var(--bg-hover)]"
                          style={{
                            borderColor:
                              settings.autoPageCharsPerMin === preset.val
                                ? 'var(--accent)'
                                : 'var(--border-strong)',
                            color:
                              settings.autoPageCharsPerMin === preset.val
                                ? 'var(--accent)'
                                : 'var(--fg-secondary)',
                          }}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {settings.autoPageMode === 'lines' && (
                  <RangeRow
                    label="每行停留时间（仅统计当前视口完整显示的行）"
                    value={settings.autoPageSecPerLine}
                    suffix=" 秒/行"
                    min={0.3}
                    max={6}
                    step={0.1}
                    onChange={(v) =>
                      void updateSettings(
                        { autoPageSecPerLine: Number(v.toFixed(1)) },
                        { debounce: true },
                      )
                    }
                  />
                )}

                {settings.autoPageMode !== 'fixed' && (
                  <div className="space-y-3 pt-2 border-t" style={{ borderColor: 'var(--border)' }}>
                    <RangeRow
                      label="每页额外停顿（留给眼神换行过渡）"
                      value={settings.autoPageExtraPause}
                      suffix=" 秒"
                      min={0}
                      max={10}
                      step={0.5}
                      onChange={(v) =>
                        void updateSettings({ autoPageExtraPause: v }, { debounce: true })
                      }
                    />
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <RangeRow
                        label="单页最短停留（下限）"
                        value={settings.autoPageMinInterval}
                        suffix=" 秒"
                        min={0.5}
                        max={15}
                        step={0.5}
                        onChange={(v) =>
                          void updateSettings(
                            {
                              autoPageMinInterval: v,
                              ...(v > settings.autoPageMaxInterval
                                ? { autoPageMaxInterval: v }
                                : {}),
                            },
                            { debounce: true },
                          )
                        }
                      />
                      <RangeRow
                        label="单页最长停留（上限）"
                        value={settings.autoPageMaxInterval}
                        suffix=" 秒"
                        min={5}
                        max={120}
                        step={1}
                        onChange={(v) =>
                          void updateSettings(
                            {
                              autoPageMaxInterval: v,
                              ...(v < settings.autoPageMinInterval
                                ? { autoPageMinInterval: v }
                                : {}),
                            },
                            { debounce: true },
                          )
                        }
                      />
                    </div>
                  </div>
                )}
              </div>

              <ToggleRow
                label="自动阅读时在左下角显示倒计时与本页字数 / 行数"
                checked={settings.autoPageShowCountdown}
                onChange={(v) => void updateSettings({ autoPageShowCountdown: v })}
              />

              {/* Live Formula Preview */}
              <div
                className="p-3 rounded border space-y-2"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-editor)' }}
              >
                <div className="font-semibold">实时翻页时长估算预览</div>
                {settings.autoPageMode === 'chars' ? (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {[80, 180, 350].map((chars) => {
                      const sched = computeAutoPageSchedule(settings, {
                        visibleChars: chars,
                        visibleLines: 0,
                      });
                      return (
                        <div
                          key={chars}
                          className="p-2 rounded border text-center"
                          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-input)' }}
                        >
                          <div className="text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                            当前页 {chars} 字
                          </div>
                          <div className="font-mono font-semibold text-sm mt-0.5" style={{ color: 'var(--accent)' }}>
                            {sched.intervalSec}s
                          </div>
                          {sched.clamped && (
                            <div className="text-[10px] text-amber-400">已按上下限截断</div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : settings.autoPageMode === 'lines' ? (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {[3, 8, 15].map((lines) => {
                      const sched = computeAutoPageSchedule(settings, {
                        visibleChars: 0,
                        visibleLines: lines,
                      });
                      return (
                        <div
                          key={lines}
                          className="p-2 rounded border text-center"
                          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-input)' }}
                        >
                          <div className="text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                            当前页 {lines} 行
                          </div>
                          <div className="font-mono font-semibold text-sm mt-0.5" style={{ color: 'var(--accent)' }}>
                            {sched.intervalSec}s
                          </div>
                          {sched.clamped && (
                            <div className="text-[10px] text-amber-400">已按上下限截断</div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="text-[11px] leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
                    当前为固定时间模式：每页固定停留{' '}
                    <strong className="font-mono" style={{ color: 'var(--accent)' }}>
                      {settings.autoPageInterval}s
                    </strong>
                    。若改为「按字数智能」，系统会在每次翻页和窗口缩放后实时统计当前页可见字符数（不含空白和代码注释前缀），并自动计算更符合阅读节奏的停留时长。
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'hotkeys' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="font-semibold">快捷键自定义配置</div>
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--fg-muted)' }}>
                    点击右侧按键框后按键录入，Esc 取消，Backspace/Delete 清空窗口快捷键（中文输入法组合中不录入）
                  </div>
                </div>
                <button
                  onClick={() => void handleResetHotkeys()}
                  className="px-2.5 py-1 rounded border flex items-center gap-1.5 hover:bg-[var(--bg-hover)] shrink-0"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--fg-primary)' }}
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>恢复默认</span>
                </button>
              </div>

              {/* Section 1: Global Hotkey */}
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <span className="font-semibold">系统全局快捷键</span>
                  <span
                    className="px-1.5 py-0.5 rounded text-[10px] font-medium"
                    style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                  >
                    全局生效 · 任意软件可用
                  </span>
                </div>
                <div className="space-y-1.5">
                  {GLOBAL_HOTKEYS.map((meta) => (
                    <HotkeyRow
                      key={meta.field}
                      meta={meta}
                      value={settings[meta.field]}
                      onChange={(val) => void handleAssignHotkey(meta, val)}
                    />
                  ))}
                </div>
              </div>

              {/* Section 2: Focused-Window Hotkeys */}
              <div className="space-y-2 pt-2 border-t" style={{ borderColor: 'var(--border)' }}>
                <div className="flex items-center gap-2">
                  <span className="font-semibold">阅读窗口快捷键</span>
                  <span
                    className="px-1.5 py-0.5 rounded text-[10px] font-medium border"
                    style={{
                      borderColor: 'var(--border-strong)',
                      color: 'var(--fg-secondary)',
                      backgroundColor: 'var(--bg-editor)',
                    }}
                  >
                    仅聚焦本窗口生效 · 不干扰 IDEA / VS Code 打字
                  </span>
                </div>
                <div className="space-y-1.5">
                  {LOCAL_HOTKEYS.map((meta) => (
                    <HotkeyRow
                      key={meta.field}
                      meta={meta}
                      value={settings[meta.field]}
                      onChange={(val) => void handleAssignHotkey(meta, val)}
                    />
                  ))}
                </div>
              </div>

              <div
                className="p-2.5 rounded border text-[11px] space-y-1"
                style={{
                  borderColor: 'var(--border)',
                  backgroundColor: 'var(--bg-editor)',
                  color: 'var(--fg-secondary)',
                }}
              >
                <div>• 翻页说明：鼠标滚轮、按下「上一页 / 下一页」（默认 W / S，兼容中文输入法状态与大小写）或 PageUp / PageDown，都会严格按真实渲染行精准翻页，自动裁切底部半行，下一页正好落在当前完整显示的最后一行的下一行。</div>
                <div>• 拖动与菜单栏：阅读区已禁止选中文字，按住正文任意位置拖拽即可直接移动悬浮窗；鼠标移到窗口顶部不再误弹出菜单栏，聚焦阅读窗口后按「{formatHotkeyLabel(settings.toggleToolbarHotkey)}」可常驻展示/隐藏菜单栏。</div>
                <div>• 辅助快捷：Ctrl+滚轮 调背景透明度 · Alt+滚轮 调文字透明度 · Ctrl+=/- 调字号。</div>
              </div>
            </div>
          )}

          {tab === 'cleaner' && (
            <div className="space-y-3">
              <ToggleRow
                label="启用内置笔趣阁 / 小说站强力去广告引擎"
                checked={settings.enableBuiltinAdClean}
                onChange={(v) => void updateSettings({ enableBuiltinAdClean: v })}
              />
              <div
                className="p-3 rounded border space-y-2"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-editor)' }}
              >
                <div className="font-medium">添加自定义正文净化规则</div>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    value={newRuleName}
                    onChange={(e) => setNewRuleName(e.target.value)}
                    placeholder="名称"
                    className="px-2 py-1.5 rounded border outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--fg-primary)',
                    }}
                  />
                  <input
                    value={newRulePattern}
                    onChange={(e) => {
                      setNewRulePattern(e.target.value);
                      if (newRuleErr) setNewRuleErr(null);
                    }}
                    placeholder="要过滤的关键字或正则表达式..."
                    className="col-span-2 px-2 py-1.5 rounded border font-mono outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: newRuleErr ? '#E06C75' : 'var(--border-strong)',
                      color: 'var(--fg-primary)',
                    }}
                  />
                </div>
                {newRuleErr && (
                  <div className="text-[11px] text-[var(--fg-primary)]">{newRuleErr}</div>
                )}
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newRuleRegex}
                      className="accent-[var(--accent)]"
                      onChange={(e) => {
                        setNewRuleRegex(e.target.checked);
                        if (newRuleErr) setNewRuleErr(null);
                      }}
                    />
                    <span>正则表达式</span>
                  </label>
                  <button
                    onClick={() => void handleAddCleanRule()}
                    className="px-3 py-1 rounded font-medium flex items-center gap-1"
                    style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>添加</span>
                  </button>
                </div>
              </div>

              {cleanRules.map((r) => {
                const enabled = r.enabled !== false;
                return (
                  <div
                    key={r.id}
                    className="px-3 py-2 rounded border flex items-center justify-between gap-2"
                    style={{ borderColor: 'var(--border)', opacity: enabled ? 1 : 0.6 }}
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <label
                        className="inline-flex items-center gap-1 shrink-0 cursor-pointer text-[11px]"
                        style={{ color: 'var(--fg-secondary)' }}
                      >
                        <input
                          type="checkbox"
                          checked={enabled}
                          aria-label={`启用规则 ${r.name || r.pattern}`}
                          onChange={(e) => {
                            const nextEnabled = e.target.checked;
                            void updateSettings({
                              customCleanRules: cleanRules.map((x) =>
                                x.id === r.id ? { ...x, enabled: nextEnabled } : x,
                              ),
                            });
                          }}
                          className="accent-[var(--accent)]"
                        />
                        <span>{enabled ? '启用' : '停用'}</span>
                      </label>
                      <div className="min-w-0 truncate">
                        <span className="font-medium mr-2">{r.name}</span>
                        <code className="font-mono text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                          {r.isRegex ? `/${r.pattern}/` : r.pattern}
                        </code>
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-label={`删除规则 ${r.name || r.pattern}`}
                      title="删除规则"
                      onClick={() =>
                        void updateSettings({
                          customCleanRules: cleanRules.filter((x) => x.id !== r.id),
                        })
                      }
                      className="p-1 hover:text-red-400 shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {tab === 'window' && (
            <div className="space-y-3">
              <div
                className="px-3 py-2.5 rounded border flex items-center justify-between gap-2"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-editor)' }}
              >
                <div className="space-y-0.5">
                  <div className="font-medium">
                    当前快捷键：老板键 <code className="font-mono">{formatHotkeyLabel(settings.bossHotkey)}</code>（全局） · 翻页{' '}
                    <code className="font-mono">{formatHotkeyLabel(settings.pageUpHotkey)}</code> /{' '}
                    <code className="font-mono">{formatHotkeyLabel(settings.pageDownHotkey)}</code> · 菜单栏{' '}
                    <code className="font-mono">{formatHotkeyLabel(settings.toggleToolbarHotkey)}</code>
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                    支持按键录制自定义全部全局与窗口内快捷键
                  </div>
                </div>
                <button
                  onClick={() => setTab('hotkeys')}
                  className="px-2.5 py-1 rounded border shrink-0 hover:bg-[var(--bg-hover)]"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--accent)' }}
                >
                  配置快捷键
                </button>
              </div>

              <div className="grid grid-cols-1 gap-2">
                <ToggleRow
                  label={`悬浮窗始终置顶 (${formatHotkeyLabel(settings.toggleTopHotkey)})`}
                  checked={settings.alwaysOnTop}
                  onChange={(v) => void updateSettings({ alwaysOnTop: v })}
                />
                <ToggleRow
                  label="隐藏任务栏图标（仅留在托盘，彻底隐身）"
                  checked={settings.skipTaskbar}
                  onChange={(v) => void updateSettings({ skipTaskbar: v })}
                />
                <ToggleRow
                  label="鼠标左右键同时按下快速隐藏窗口（经典老板手势）"
                  checked={settings.enableMouseLrHide}
                  onChange={(v) => void updateSettings({ enableMouseLrHide: v })}
                />
                <ToggleRow
                  label="鼠标移出悬浮窗自动隐藏到托盘"
                  checked={settings.hideOnMouseLeave}
                  onChange={(v) => void updateSettings({ hideOnMouseLeave: v })}
                />
                <ToggleRow
                  label="点击悬浮窗左侧/右侧区域按行上下翻页"
                  checked={settings.clickToPage}
                  onChange={(v) => void updateSettings({ clickToPage: v })}
                />
              </div>

              <div
                className="px-3 py-2.5 rounded border flex items-center justify-between gap-2"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-editor)' }}
              >
                <div className="space-y-0.5">
                  <div className="font-medium">
                    自动阅读策略：{describeAutoReadMode(settings)}
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                    支持固定时间、按本页字数估算、按本页行数估算与倒计时提示
                  </div>
                </div>
                <button
                  onClick={() => setTab('autoread')}
                  className="px-2.5 py-1 rounded border shrink-0 hover:bg-[var(--bg-hover)]"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--accent)' }}
                >
                  配置自动阅读
                </button>
              </div>

              <label className="block space-y-1">
                <span className="font-medium">HTTP / SOCKS5 代理地址（可选，失焦或按回车保存）</span>
                <input
                  value={proxyDraft}
                  onChange={(e) => {
                    setProxyDraft(e.target.value);
                    if (proxyErr) setProxyErr(validateProxyUrl(e.target.value));
                  }}
                  onBlur={() => void commitProxyUrl()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void commitProxyUrl();
                  }}
                  placeholder="例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080"
                  className="w-full px-2.5 py-1.5 rounded border font-mono outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: proxyErr ? '#E06C75' : 'var(--border-strong)',
                    color: 'var(--fg-primary)',
                  }}
                />
                {proxyErr && <div className="text-[11px] text-[var(--fg-primary)]">{proxyErr}</div>}
              </label>

              <label className="block space-y-1">
                <span className="font-medium">本地 TXT 自定义章节正则（留空用智能默认，失焦或按回车保存）</span>
                <input
                  value={chapterRegexDraft}
                  onChange={(e) => {
                    setChapterRegexDraft(e.target.value);
                    if (!e.target.value.trim()) setChapterRegexErr(null);
                  }}
                  onBlur={() => void commitChapterRegex()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void commitChapterRegex();
                  }}
                  placeholder="^第[0-9一二三四五六七八九十百千万]+[章回节].*"
                  className="w-full px-2.5 py-1.5 rounded border font-mono outline-none"
                  style={{
                    backgroundColor: 'var(--bg-input)',
                    borderColor: chapterRegexErr ? '#E06C75' : 'var(--border-strong)',
                    color: 'var(--fg-primary)',
                  }}
                />
                {chapterRegexErr && (
                  <div className="text-[11px] text-[var(--fg-primary)]">{chapterRegexErr}</div>
                )}
              </label>

              <div className="text-[11px] font-mono break-all" style={{ color: 'var(--fg-muted)' }}>
                数据目录：{dataDir}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  if (embedded) return body;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-0 sm:p-3"
      onClick={() => setActiveModal(null)}
    >
      {body}
    </div>
  );
};

const HotkeyRow: React.FC<{
  meta: HotkeyMeta;
  value: string;
  onChange: (next: string) => void;
}> = ({ meta, value, onChange }) => {
  const [recording, setRecording] = useState(false);
  const [previewMods, setPreviewMods] = useState('');
  const btnRef = useRef<HTMLButtonElement>(null);

  const notify = useReaderStore((s) => s.notify);

  useEffect(() => {
    if (!recording) return;
    if (meta.isGlobal) {
      void api.setBossShortcutPaused(true).catch(() => {});
    }
    const cancelOnBlur = () => {
      setRecording(false);
      setPreviewMods('');
    };
    const cancelOnHidden = () => {
      if (document.hidden) {
        setRecording(false);
        setPreviewMods('');
      }
    };
    window.addEventListener('blur', cancelOnBlur);
    document.addEventListener('visibilitychange', cancelOnHidden);
    return () => {
      window.removeEventListener('blur', cancelOnBlur);
      document.removeEventListener('visibilitychange', cancelOnHidden);
      if (meta.isGlobal) {
        void api.setBossShortcutPaused(false).catch((err) => {
          notify(`恢复全局老板键失败: ${String(err)}`, 'error');
        });
      }
    };
  }, [recording, meta.isGlobal, notify]);

  const stopRecording = () => {
    setRecording(false);
    setPreviewMods('');
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!recording) return;
    if (shouldIgnoreHotkeyRecordingKey({ isComposing: e.nativeEvent.isComposing, key: e.key, keyCode: e.keyCode })) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();

    if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
      stopRecording();
      return;
    }

    if (e.key === 'Backspace' || e.key === 'Delete') {
      stopRecording();
      if (meta.isGlobal) {
        notify('全局老板键不能为空，可按 Esc 取消或使用恢复默认', 'info');
      } else {
        onChange('');
      }
      return;
    }

    const combo = eventToHotkeyString(e.nativeEvent);
    if (!combo) {
      const mods: string[] = [];
      if (e.ctrlKey) mods.push('Ctrl');
      if (e.altKey) mods.push('Alt');
      if (e.shiftKey) mods.push('Shift');
      if (e.metaKey) mods.push('Win');
      setPreviewMods(mods.length ? `${mods.join('+')}+...` : '');
      return;
    }

    stopRecording();
    onChange(combo);
  };

  return (
    <div
      className="px-3 py-2 rounded border flex items-center justify-between gap-3"
      style={{
        borderColor: recording ? 'var(--accent)' : 'var(--border)',
        backgroundColor: recording ? 'var(--accent-soft)' : 'var(--bg-editor)',
      }}
    >
      <div className="min-w-0">
        <div className="font-medium truncate">{meta.label}</div>
        <div className="text-[11px] truncate" style={{ color: 'var(--fg-muted)' }}>
          {meta.desc}
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        <button
          ref={btnRef}
          type="button"
          onClick={() => {
            if (recording) {
              stopRecording();
            } else {
              setPreviewMods('');
              setRecording(true);
              btnRef.current?.focus();
            }
          }}
          onBlur={stopRecording}
          onKeyDown={handleKeyDown}
          aria-label={`录制 ${meta.label}`}
          className="min-w-[104px] px-2.5 py-1 rounded border font-mono text-[11px] text-center outline-none transition-colors"
          style={{
            backgroundColor: recording ? 'var(--bg-elevated)' : 'var(--bg-input)',
            borderColor: recording ? 'var(--accent)' : 'var(--border-strong)',
            color: recording ? 'var(--accent)' : value ? 'var(--fg-primary)' : 'var(--fg-muted)',
          }}
          title={recording ? '请按下快捷键（Esc 取消）' : '点击后按下键盘录制新快捷键'}
        >
          {recording ? previewMods || '请按键… (Esc取消)' : formatHotkeyLabel(value)}
        </button>

        {value && (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label={`清空 ${meta.label} 快捷键`}
            className="p-1 rounded hover:bg-[var(--bg-hover)] opacity-65 hover:opacity-100"
            title="清空此快捷键"
          >
            <X className="w-3 h-3" />
          </button>
        )}
      </div>
    </div>
  );
};

const ColorField: React.FC<{
  label: string;
  value: string;
  onChange: (v: string, immediate?: boolean) => void;
}> = ({ label, value, onChange }) => {
  const [draft, setDraft] = useState(value);
  const [invalid, setInvalid] = useState(false);
  const [focused, setFocused] = useState(false);

  // While focused the user owns the draft: never overwrite mid-typing (e.g. 3-digit -> 6-digit).
  useEffect(() => {
    if (!focused) {
      setDraft(value);
      setInvalid(false);
    }
  }, [value, focused]);

  const handleTextChange = (raw: string) => {
    const next = normalizeHexDraftInput(raw);
    if (next === null) {
      setInvalid(true);
      return;
    }
    setDraft(next);
    setInvalid(false);
    // Only commit complete 6-digit colors during typing; 3-digit expansion happens on blur.
    if (/^#[0-9a-fA-F]{6}$/.test(next) && next.toUpperCase() !== value.toUpperCase()) {
      onChange(next, false);
    }
  };

  const handleBlur = () => {
    setFocused(false);
    const norm = normalizeHexColor(draft);
    if (norm) {
      setDraft(norm);
      setInvalid(false);
      if (norm.toUpperCase() !== value.toUpperCase()) onChange(norm, true);
    } else {
      // Revert incomplete drafts (e.g. bare `#` or `#12`) back to the last saved color.
      setDraft(value);
      setInvalid(false);
    }
  };

  const pickerVal = normalizeHexColor(value) ?? '#1E1F22';

  return (
    <label className="block space-y-1">
      <span style={{ color: 'var(--fg-secondary)' }}>{label}</span>
      <div
        className="flex items-center gap-1.5 px-1.5 py-1 rounded border"
        style={{
          backgroundColor: 'var(--bg-input)',
          borderColor: invalid ? '#E06C75' : 'var(--border-strong)',
        }}
      >
        <input
          type="color"
          aria-label={`${label}取色器`}
          value={pickerVal}
          onChange={(e) => onChange(e.target.value.toUpperCase(), false)}
          className="w-5 h-5 border-0 bg-transparent cursor-pointer shrink-0 p-0"
        />
        <input
          value={draft}
          aria-label={`${label} HEX`}
          onFocus={() => setFocused(true)}
          onChange={(e) => handleTextChange(e.target.value)}
          onBlur={handleBlur}
          placeholder="#1E1F22"
          className="w-full bg-transparent font-mono text-[11px] outline-none"
          style={{ color: 'var(--fg-primary)' }}
        />
      </div>
      {invalid && <div className="text-[10px] text-[var(--fg-primary)]">仅支持 # 开头 3 或 6 位 HEX 色值</div>}
    </label>
  );
};

const ToggleRow: React.FC<{
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}> = ({ label, checked, onChange }) => (
  <label
    className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded border cursor-pointer hover:bg-[var(--bg-hover)]"
    style={{ borderColor: 'var(--border)' }}
  >
    <span>{label}</span>
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      className="accent-[var(--accent)] shrink-0"
    />
  </label>
);

const RangeRow: React.FC<{
  label: string;
  value: number;
  suffix?: string;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
}> = ({ label, value, suffix = '', min, max, step, onChange }) => (
  <label className="block space-y-1">
    <div className="flex items-start justify-between gap-2">
      <span className="min-w-0 leading-snug">{label}</span>
      <span className="font-mono shrink-0 whitespace-nowrap" style={{ color: 'var(--accent)' }}>
        {value}
        {suffix}
      </span>
    </div>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(parseFloat(e.target.value))}
      className="w-full accent-[var(--accent)]"
    />
  </label>
);
