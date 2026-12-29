import React, { useState } from 'react';
import { Filter, Palette, Plus, Settings, Shield, Trash2, Type, X } from 'lucide-react';
import { useReaderStore } from '../../store/useReaderStore';
import { IDE_BLEND_PRESETS, hexToRgba } from '../../themes/ideThemes';
import { CleanRule, PrefixStyle } from '../../types/reader';

const FONT_PRESETS = [
  { label: 'JetBrains Mono (IDEA 默认)', value: "'JetBrains Mono', 'Consolas', 'Microsoft YaHei UI', monospace" },
  { label: 'Consolas (VS Code 默认)', value: "'Consolas', 'Cascadia Code', 'Microsoft YaHei UI', monospace" },
  { label: 'Cascadia Code / Mono', value: "'Cascadia Code', 'Cascadia Mono', 'Microsoft YaHei UI', monospace" },
  { label: 'Fira Code 等宽编程字体', value: "'Fira Code', 'Consolas', 'Microsoft YaHei UI', monospace" },
  { label: '微软雅黑 UI', value: "'Microsoft YaHei UI', 'PingFang SC', sans-serif" },
];

export const SettingsModal: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const {
    activeModal,
    settings,
    dataDir,
    setActiveModal,
    updateSettings,
    applyPreset,
  } = useReaderStore();

  const [tab, setTab] = useState<'blend' | 'font' | 'cleaner' | 'window'>('blend');
  const [newRuleName, setNewRuleName] = useState('');
  const [newRulePattern, setNewRulePattern] = useState('');
  const [newRuleRegex, setNewRuleRegex] = useState(false);

  if (!embedded && activeModal !== 'settings') return null;

  const handleAddCleanRule = async () => {
    if (!newRulePattern.trim()) return;
    const rule: CleanRule = {
      id: `cr-${Date.now()}`,
      name: newRuleName.trim() || '自定义过滤',
      pattern: newRulePattern.trim(),
      isRegex: newRuleRegex,
      enabled: true,
    };
    await updateSettings({ customCleanRules: [...settings.customCleanRules, rule] });
    setNewRuleName('');
    setNewRulePattern('');
  };

  const body = (
    <div
      onClick={(e) => e.stopPropagation()}
      className={
        embedded
          ? 'w-full h-full flex flex-col overflow-hidden text-xs'
          : 'w-full max-w-2xl h-[88vh] max-h-[560px] flex flex-col rounded-lg border shadow-2xl overflow-hidden text-xs'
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
            <span className="font-semibold text-sm">悬浮窗外观与 IDE 融入设置</span>
          </div>
          <button
            onClick={() => setActiveModal(null)}
            className="p-1 rounded hover:bg-[var(--bg-hover)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

        <div className="flex-1 flex overflow-hidden">
          {/* Left nav */}
          <div
            className="w-36 shrink-0 border-r p-2 space-y-1"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-sidebar)' }}
          >
            {[
              { id: 'blend' as const, label: 'IDE 融入预设', icon: <Palette className="w-3.5 h-3.5" /> },
              { id: 'font' as const, label: '字体与排版', icon: <Type className="w-3.5 h-3.5" /> },
              { id: 'cleaner' as const, label: '去广告净化', icon: <Filter className="w-3.5 h-3.5" /> },
              { id: 'window' as const, label: '老板键与网络', icon: <Shield className="w-3.5 h-3.5" /> },
            ].map((item) => (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className="w-full px-2.5 py-2 rounded text-left flex items-center gap-2 hover:bg-[var(--bg-hover)]"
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
                  <div className="grid grid-cols-2 gap-2">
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
                  <div className="grid grid-cols-3 gap-2.5">
                    <ColorField
                      label="背景颜色"
                      value={settings.bgColor}
                      onChange={(v) => void updateSettings({ bgColor: v })}
                    />
                    <ColorField
                      label="正文颜色"
                      value={settings.textColor}
                      onChange={(v) => void updateSettings({ textColor: v })}
                    />
                    <ColorField
                      label="标题颜色"
                      value={settings.titleColor}
                      onChange={(v) => void updateSettings({ titleColor: v })}
                    />
                  </div>

                  <RangeRow
                    label="背景透明度（Ctrl+滚轮，0% 即纯透明文字浮层）"
                    value={Math.round(settings.bgOpacity * 100)}
                    suffix="%"
                    min={0}
                    max={100}
                    step={2}
                    onChange={(v) => void updateSettings({ bgOpacity: v / 100 })}
                  />
                  <RangeRow
                    label="文字透明度（Alt+滚轮）"
                    value={Math.round(settings.textOpacity * 100)}
                    suffix="%"
                    min={15}
                    max={100}
                    step={5}
                    onChange={(v) => void updateSettings({ textOpacity: v / 100 })}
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
                    onChange={(e) => void updateSettings({ fontFamily: e.target.value })}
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
                  value={settings.fontSize}
                  suffix="px"
                  min={10}
                  max={24}
                  step={0.5}
                  onChange={(v) => void updateSettings({ fontSize: v })}
                />
                <RangeRow
                  label="行高倍率"
                  value={settings.lineHeight}
                  min={1.15}
                  max={2.4}
                  step={0.05}
                  onChange={(v) => void updateSettings({ lineHeight: v })}
                />
                <RangeRow
                  label="字间距"
                  value={settings.letterSpacing}
                  suffix="px"
                  min={0}
                  max={3}
                  step={0.2}
                  onChange={(v) => void updateSettings({ letterSpacing: v })}
                />
                <RangeRow
                  label="段落间距"
                  value={settings.paragraphGap}
                  suffix="px"
                  min={0}
                  max={20}
                  step={1}
                  onChange={(v) => void updateSettings({ paragraphGap: v })}
                />
                <div className="grid grid-cols-2 gap-3">
                  <RangeRow
                    label="左右边距"
                    value={settings.paddingX}
                    suffix="px"
                    min={4}
                    max={36}
                    step={2}
                    onChange={(v) => void updateSettings({ paddingX: v })}
                  />
                  <RangeRow
                    label="上下边距"
                    value={settings.paddingY}
                    suffix="px"
                    min={2}
                    max={28}
                    step={2}
                    onChange={(v) => void updateSettings({ paddingY: v })}
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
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
                      onChange={(e) => setNewRulePattern(e.target.value)}
                      placeholder="要过滤的关键字或正则表达式..."
                      className="col-span-2 px-2 py-1.5 rounded border font-mono outline-none"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--fg-primary)',
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newRuleRegex}
                        onChange={(e) => setNewRuleRegex(e.target.checked)}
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

                {settings.customCleanRules.map((r) => (
                  <div
                    key={r.id}
                    className="px-3 py-2 rounded border flex items-center justify-between"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    <div>
                      <span className="font-medium mr-2">{r.name}</span>
                      <code className="font-mono text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                        {r.isRegex ? `/${r.pattern}/` : r.pattern}
                      </code>
                    </div>
                    <button
                      onClick={() =>
                        void updateSettings({
                          customCleanRules: settings.customCleanRules.filter((x) => x.id !== r.id),
                        })
                      }
                      className="p-1 hover:text-red-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {tab === 'window' && (
              <div className="space-y-3">
                <label className="block space-y-1">
                  <span className="font-medium">系统全局老板键（任意软件焦点下秒隐/秒显）</span>
                  <input
                    value={settings.bossHotkey}
                    onChange={(e) => void updateSettings({ bossHotkey: e.target.value })}
                    placeholder="Alt+H"
                    className="w-full px-2.5 py-1.5 rounded border font-mono outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--fg-primary)',
                    }}
                  />
                </label>
                <div className="grid grid-cols-1 gap-2">
                  <ToggleRow
                    label="悬浮窗始终置顶 (Ctrl+T)"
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
                    label="点击悬浮窗左侧/右侧区域上下翻页"
                    checked={settings.clickToPage}
                    onChange={(v) => void updateSettings({ clickToPage: v })}
                  />
                </div>

                <RangeRow
                  label="自动滚屏速度"
                  value={settings.autoScrollSpeed}
                  suffix="px/s"
                  min={10}
                  max={140}
                  step={4}
                  onChange={(v) => void updateSettings({ autoScrollSpeed: v })}
                />

                <label className="block space-y-1">
                  <span className="font-medium">HTTP 代理地址（可选）</span>
                  <input
                    value={settings.proxyUrl}
                    onChange={(e) => void updateSettings({ proxyUrl: e.target.value })}
                    placeholder="例如 http://127.0.0.1:7890"
                    className="w-full px-2.5 py-1.5 rounded border font-mono outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--fg-primary)',
                    }}
                  />
                </label>

                <label className="block space-y-1">
                  <span className="font-medium">本地 TXT 自定义章节正则（留空用智能默认）</span>
                  <input
                    value={settings.chapterRegex}
                    onChange={(e) => void updateSettings({ chapterRegex: e.target.value })}
                    placeholder="^第[0-9一二三四五六七八九十百千万]+[章回节].*"
                    className="w-full px-2.5 py-1.5 rounded border font-mono outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--fg-primary)',
                    }}
                  />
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
      className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-3"
      onClick={() => setActiveModal(null)}
    >
      {body}
    </div>
  );
};

const ColorField: React.FC<{
  label: string;
  value: string;
  onChange: (v: string) => void;
}> = ({ label, value, onChange }) => (
  <label className="block space-y-1">
    <span style={{ color: 'var(--fg-secondary)' }}>{label}</span>
    <div
      className="flex items-center gap-1.5 px-1.5 py-1 rounded border"
      style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-strong)' }}
    >
      <input
        type="color"
        value={/^#[0-9a-fA-F]{6}$/.test(value) ? value : '#1E1F22'}
        onChange={(e) => onChange(e.target.value.toUpperCase())}
        className="w-5 h-5 border-0 bg-transparent cursor-pointer shrink-0 p-0"
      />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full bg-transparent font-mono text-[11px] outline-none"
        style={{ color: 'var(--fg-primary)' }}
      />
    </div>
  </label>
);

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
      className="accent-[var(--accent)]"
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
    <div className="flex items-center justify-between">
      <span>{label}</span>
      <span className="font-mono" style={{ color: 'var(--accent)' }}>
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
