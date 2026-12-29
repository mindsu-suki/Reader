import React, { useState } from 'react';
import {
  Filter,
  Palette,
  Plus,
  Settings,
  Shield,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import { useReaderStore } from '../../store/useReaderStore';
import { IDE_THEMES } from '../../themes/ideThemes';
import { CleanRule, DisguiseMode } from '../../types/reader';

const FONT_PRESETS = [
  { label: 'JetBrains Mono + 微软雅黑 (IDEA 默认)', value: "'JetBrains Mono', 'Consolas', 'Microsoft YaHei UI', monospace" },
  { label: 'Cascadia Code + 微软雅黑 (VS Code 默认)', value: "'Cascadia Code', 'Consolas', 'Microsoft YaHei UI', monospace" },
  { label: 'Consolas 等宽经典', value: "'Consolas', 'Microsoft YaHei UI', monospace" },
  { label: '微软雅黑纯净阅读', value: "'Microsoft YaHei UI', 'PingFang SC', sans-serif" },
  { label: '霞鹜文楷 / 宋体护眼', value: "'LXGW WenKai', 'FangSong', 'SimSun', serif" },
];

const DISGUISE_OPTIONS: { id: DisguiseMode; title: string; desc: string }[] = [
  { id: 'block-doc', title: '/** JSDoc / Javadoc 注释块 */', desc: '最自然！把正文包装成标准多行文档注释' },
  { id: 'line-comment', title: '// 单行代码注释', desc: '每段前加 // 注释符，配合注释色极难察觉' },
  { id: 'code-wrap', title: 'function() { yield "..." }', desc: '将章节包裹为函数体并附带语法高亮配色' },
  { id: 'log-stream', title: '[INFO] 控制台日志流', desc: '伪装成后端微服务实时输出日志' },
  { id: 'clean', title: '纯净 IDE 配色模式', desc: '无额外符号，仅使用 IDE 配色与字体排版' },
];

export const SettingsModal: React.FC = () => {
  const {
    activeModal,
    settings,
    dataDir,
    setActiveModal,
    updateSettings,
    setTheme,
  } = useReaderStore();

  const [tab, setTab] = useState<'theme' | 'typography' | 'cleaner' | 'system'>('theme');
  const [newRuleName, setNewRuleName] = useState('');
  const [newRulePattern, setNewRulePattern] = useState('');
  const [newRuleRegex, setNewRuleRegex] = useState(false);

  if (activeModal !== 'settings') return null;

  const handleAddCleanRule = async () => {
    if (!newRulePattern.trim()) return;
    const rule: CleanRule = {
      id: `cr-${Date.now()}`,
      name: newRuleName.trim() || '自定义过滤',
      pattern: newRulePattern.trim(),
      isRegex: newRuleRegex,
      enabled: true,
    };
    await updateSettings({
      customCleanRules: [...settings.customCleanRules, rule],
    });
    setNewRuleName('');
    setNewRulePattern('');
  };

  const handleRemoveCleanRule = async (id: string) => {
    await updateSettings({
      customCleanRules: settings.customCleanRules.filter((r) => r.id !== id),
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
      onClick={() => setActiveModal(null)}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl h-[82vh] flex flex-col rounded-lg border shadow-2xl overflow-hidden text-xs"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-strong)',
          color: 'var(--fg-primary)',
        }}
      >
        {/* Header */}
        <div
          className="px-4 py-3 border-b flex items-center justify-between shrink-0"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="flex items-center gap-2">
            <Settings className="w-4 h-4" style={{ color: 'var(--accent)' }} />
            <span className="font-semibold text-sm">工作区设置与主题伪装</span>
          </div>
          <button
            onClick={() => setActiveModal(null)}
            className="p-1 rounded hover:bg-[var(--bg-hover)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 flex overflow-hidden">
          {/* Left Settings Nav */}
          <div
            className="w-44 shrink-0 border-r p-2 space-y-1"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-sidebar)' }}
          >
            {[
              { id: 'theme' as const, label: 'IDE 主题与伪装', icon: <Palette className="w-3.5 h-3.5" /> },
              { id: 'typography' as const, label: '排版与字体', icon: <Type className="w-3.5 h-3.5" /> },
              { id: 'cleaner' as const, label: '去广告净化规则', icon: <Filter className="w-3.5 h-3.5" /> },
              { id: 'system' as const, label: '老板键与网络', icon: <Shield className="w-3.5 h-3.5" /> },
            ].map((item) => (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className="w-full px-3 py-2 rounded text-left flex items-center gap-2 transition-colors hover:bg-[var(--bg-hover)]"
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

          {/* Right Settings Content */}
          <div className="flex-1 overflow-y-auto p-5 space-y-5">
            {tab === 'theme' && (
              <>
                <section className="space-y-2.5">
                  <h3 className="font-semibold text-sm">IDE 预设主题（点击即实时切换）</h3>
                  <div className="grid grid-cols-2 gap-2.5">
                    {IDE_THEMES.map((t) => {
                      const active = t.id === settings.themeId;
                      return (
                        <button
                          key={t.id}
                          onClick={() => void setTheme(t.id)}
                          className="p-3 rounded-md border text-left transition-all hover:opacity-95"
                          style={{
                            backgroundColor: t.colors.bgEditor,
                            borderColor: active ? t.colors.accent : t.colors.borderStrong,
                            boxShadow: active ? `0 0 0 1px ${t.colors.accent}` : undefined,
                          }}
                        >
                          <div className="flex items-center justify-between mb-1.5">
                            <span className="font-semibold text-xs" style={{ color: t.colors.fgPrimary }}>
                              {t.shortName}
                            </span>
                            <span
                              className="text-[10px] px-1.5 py-0.5 rounded font-mono"
                              style={{
                                backgroundColor: t.colors.bgTitlebar,
                                color: t.colors.accent,
                              }}
                            >
                              {t.badge}
                            </span>
                          </div>
                          <div className="font-mono text-[10px] space-y-0.5">
                            <div style={{ color: t.colors.fgComment }}>{'/** IDE 风格预览 */'}</div>
                            <div>
                              <span style={{ color: t.colors.fgKeyword }}>const</span>{' '}
                              <span style={{ color: t.colors.fgFunction }}>theme</span>{' '}
                              <span style={{ color: t.colors.fgPrimary }}>=</span>{' '}
                              <span style={{ color: t.colors.fgString }}>&quot;{t.languageLabel}&quot;</span>
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section className="space-y-2.5">
                  <h3 className="font-semibold text-sm">正文伪装渲染风格</h3>
                  <div className="space-y-1.5">
                    {DISGUISE_OPTIONS.map((opt) => (
                      <label
                        key={opt.id}
                        className="flex items-start gap-2.5 p-2.5 rounded border cursor-pointer hover:bg-[var(--bg-hover)]"
                        style={{
                          borderColor:
                            settings.disguiseMode === opt.id ? 'var(--accent)' : 'var(--border)',
                          backgroundColor:
                            settings.disguiseMode === opt.id ? 'var(--accent-soft)' : undefined,
                        }}
                      >
                        <input
                          type="radio"
                          name="disguiseMode"
                          checked={settings.disguiseMode === opt.id}
                          onChange={() => void updateSettings({ disguiseMode: opt.id })}
                          className="mt-0.5"
                        />
                        <div>
                          <div className="font-mono font-medium">{opt.title}</div>
                          <div className="text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                            {opt.desc}
                          </div>
                        </div>
                      </label>
                    ))}
                  </div>
                </section>

                <section className="space-y-2">
                  <h3 className="font-semibold text-sm">界面元素与伪装开关</h3>
                  <div className="grid grid-cols-2 gap-2">
                    <ToggleRow
                      label="书名代码化（显示为 .java / .ts 等源码名）"
                      checked={settings.disguiseFilenames}
                      onChange={(v) => void updateSettings({ disguiseFilenames: v })}
                    />
                    <ToggleRow
                      label="显示左侧代码行号槽 (Gutter)"
                      checked={settings.showLineNumbers}
                      onChange={(v) => void updateSettings({ showLineNumbers: v })}
                    />
                    <ToggleRow
                      label="显示顶部面包屑路径"
                      checked={settings.showBreadcrumbs}
                      onChange={(v) => void updateSettings({ showBreadcrumbs: v })}
                    />
                    <ToggleRow
                      label="显示底部 IDE 状态栏"
                      checked={settings.showStatusBar}
                      onChange={(v) => void updateSettings({ showStatusBar: v })}
                    />
                  </div>
                  <div className="pt-2 flex items-center gap-4">
                    <label className="flex items-center gap-2">
                      <span style={{ color: 'var(--fg-secondary)' }}>行号起始偏移：</span>
                      <input
                        type="number"
                        min={1}
                        max={9999}
                        value={settings.lineNumberOffset}
                        onChange={(e) =>
                          void updateSettings({
                            lineNumberOffset: Math.max(1, Number(e.target.value) || 1),
                          })
                        }
                        className="w-20 px-2 py-1 rounded border font-mono"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          borderColor: 'var(--border-strong)',
                          color: 'var(--fg-primary)',
                        }}
                      />
                    </label>
                    <label className="flex items-center gap-2 flex-1">
                      <span style={{ color: 'var(--fg-secondary)' }}>
                        窗口透明度 ({Math.round(settings.opacity * 100)}%)：
                      </span>
                      <input
                        type="range"
                        min={0.2}
                        max={1}
                        step={0.05}
                        value={settings.opacity}
                        onChange={(e) =>
                          void updateSettings({ opacity: parseFloat(e.target.value) })
                        }
                        className="flex-1 accent-[var(--accent)]"
                      />
                    </label>
                  </div>
                </section>
              </>
            )}

            {tab === 'typography' && (
              <div className="space-y-4">
                <label className="block space-y-1.5">
                  <span className="font-medium">字体方案</span>
                  <select
                    value={settings.fontFamily}
                    onChange={(e) => void updateSettings({ fontFamily: e.target.value })}
                    className="w-full px-3 py-2 rounded border outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--fg-primary)',
                    }}
                  >
                    {FONT_PRESETS.map((f) => (
                      <option key={f.value} value={f.value}>
                        {f.label}
                      </option>
                    ))}
                  </select>
                </label>

                <RangeRow
                  label="字号 (px)"
                  value={settings.fontSize}
                  min={11}
                  max={26}
                  step={1}
                  onChange={(v) => void updateSettings({ fontSize: v })}
                />
                <RangeRow
                  label="行高倍率"
                  value={settings.lineHeight}
                  min={1.2}
                  max={2.6}
                  step={0.05}
                  onChange={(v) => void updateSettings({ lineHeight: v })}
                />
                <RangeRow
                  label="字间距 (px)"
                  value={settings.letterSpacing}
                  min={0}
                  max={4}
                  step={0.2}
                  onChange={(v) => void updateSettings({ letterSpacing: v })}
                />
                <RangeRow
                  label="段落间距 (px)"
                  value={settings.paragraphGap}
                  min={2}
                  max={28}
                  step={1}
                  onChange={(v) => void updateSettings({ paragraphGap: v })}
                />
                <RangeRow
                  label="正文区最大宽度 (px)"
                  value={settings.contentMaxWidth}
                  min={480}
                  max={1400}
                  step={20}
                  onChange={(v) => void updateSettings({ contentMaxWidth: v })}
                />
                <RangeRow
                  label="自动滚屏速度 (px/s)"
                  value={settings.autoScrollSpeed}
                  min={10}
                  max={150}
                  step={5}
                  onChange={(v) => void updateSettings({ autoScrollSpeed: v })}
                />
                <ToggleRow
                  label="纯净模式下启用首行两字缩进"
                  checked={settings.textIndent}
                  onChange={(v) => void updateSettings({ textIndent: v })}
                />
              </div>
            )}

            {tab === 'cleaner' && (
              <div className="space-y-4">
                <ToggleRow
                  label="启用内置笔趣阁 / 小说站强力去广告引擎（自动清除推广词、网址水印、求票提示与零宽干扰符）"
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
                      placeholder="规则名称"
                      className="px-2.5 py-1.5 rounded border outline-none"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--fg-primary)',
                      }}
                    />
                    <input
                      value={newRulePattern}
                      onChange={(e) => setNewRulePattern(e.target.value)}
                      placeholder="关键字或正则表达式..."
                      className="col-span-2 px-2.5 py-1.5 rounded border font-mono outline-none"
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
                      <span>使用正则表达式</span>
                    </label>
                    <button
                      onClick={() => void handleAddCleanRule()}
                      className="px-3 py-1 rounded font-medium flex items-center gap-1"
                      style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>添加规则</span>
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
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
                        onClick={() => void handleRemoveCleanRule(r.id)}
                        className="p-1 hover:text-red-400"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                  {settings.customCleanRules.length === 0 && (
                    <div className="text-center py-4" style={{ color: 'var(--fg-muted)' }}>
                      暂无自定义净化规则（内置引擎已覆盖常见笔趣阁广告词）
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === 'system' && (
              <div className="space-y-4">
                <label className="block space-y-1">
                  <span className="font-medium">系统全局老板键（任何窗口下秒隐/秒显）</span>
                  <input
                    value={settings.bossHotkey}
                    onChange={(e) => void updateSettings({ bossHotkey: e.target.value })}
                    placeholder="例如 Alt+H 或 Ctrl+Alt+H"
                    className="w-full px-3 py-2 rounded border font-mono outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--fg-primary)',
                    }}
                  />
                </label>

                <ToggleRow
                  label="窗口始终置顶 (Ctrl+T)"
                  checked={settings.alwaysOnTop}
                  onChange={(v) => void updateSettings({ alwaysOnTop: v })}
                />
                <ToggleRow
                  label="鼠标移出窗口时自动切到「紧急伪代码屏」"
                  checked={settings.panicOnMouseLeave}
                  onChange={(v) => void updateSettings({ panicOnMouseLeave: v })}
                />
                <ToggleRow
                  label="鼠标移出窗口时直接隐藏至托盘"
                  checked={settings.hideOnMouseLeave}
                  onChange={(v) => void updateSettings({ hideOnMouseLeave: v })}
                />

                <label className="block space-y-1">
                  <span className="font-medium">HTTP / SOCKS 代理地址（可选，用于抓取受限站点）</span>
                  <input
                    value={settings.proxyUrl}
                    onChange={(e) => void updateSettings({ proxyUrl: e.target.value })}
                    placeholder="例如 http://127.0.0.1:7890（留空则直连）"
                    className="w-full px-3 py-2 rounded border font-mono outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--fg-primary)',
                    }}
                  />
                </label>

                <label className="block space-y-1">
                  <span className="font-medium">本地 TXT 自定义章节识别正则（留空使用智能默认规则）</span>
                  <input
                    value={settings.chapterRegex}
                    onChange={(e) => void updateSettings({ chapterRegex: e.target.value })}
                    placeholder="例如 ^第[0-9一二三四五六七八九十百千万]+[章回节].*"
                    className="w-full px-3 py-2 rounded border font-mono outline-none"
                    style={{
                      backgroundColor: 'var(--bg-input)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--fg-primary)',
                    }}
                  />
                </label>

                <div
                  className="p-3 rounded border text-[11px] font-mono break-all"
                  style={{ borderColor: 'var(--border)', color: 'var(--fg-muted)' }}
                >
                  数据与缓存目录：{dataDir}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

const ToggleRow: React.FC<{
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}> = ({ label, checked, onChange }) => (
  <label
    className="flex items-center justify-between gap-3 p-2.5 rounded border cursor-pointer hover:bg-[var(--bg-hover)]"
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
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
}> = ({ label, value, min, max, step, onChange }) => (
  <label className="block space-y-1">
    <div className="flex items-center justify-between">
      <span>{label}</span>
      <span className="font-mono" style={{ color: 'var(--accent)' }}>
        {value}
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
