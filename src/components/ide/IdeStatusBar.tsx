import React, { useState } from 'react';
import {
  AlertTriangle,
  Code2,
  GitBranch,
  Palette,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import { useReaderStore } from '../../store/useReaderStore';
import { IDE_THEMES, getThemeById } from '../../themes/ideThemes';
import { DisguiseMode } from '../../types/reader';

const DISGUISE_LABELS: { id: DisguiseMode; label: string; short: string }[] = [
  { id: 'block-doc', label: '/** JSDoc / Javadoc 注释块 */', short: 'DocBlock' },
  { id: 'line-comment', label: '// 单行代码注释', short: 'Comment' },
  { id: 'code-wrap', label: 'function() { 语法高亮代码包裹 }', short: 'CodeWrap' },
  { id: 'log-stream', label: '[INFO] 控制台服务日志流', short: 'LogStream' },
  { id: 'clean', label: '纯净 IDE 配色阅读', short: 'PlainText' },
];

export const IdeStatusBar: React.FC = () => {
  const {
    settings,
    books,
    activeBookId,
    chapters,
    currentContent,
    panicMode,
    autoScroll,
    setTheme,
    setDisguiseMode,
    togglePanicMode,
    setActiveModal,
  } = useReaderStore();

  const [menuOpen, setMenuOpen] = useState<'theme' | 'disguise' | null>(null);

  if (!settings.showStatusBar) return null;

  const theme = getThemeById(settings.themeId);
  const activeBook = books.find((b) => b.id === activeBookId);
  const curIdx = activeBook ? activeBook.currentChapter + 1 : 0;
  const total = chapters.length || activeBook?.totalChapters || 0;
  const pct = total > 0 ? Math.min(100, Math.round((curIdx / total) * 100)) : 0;
  const fakeLn = settings.lineNumberOffset + (currentContent?.paragraphs.length ?? 0);
  const curDisguise = DISGUISE_LABELS.find((d) => d.id === settings.disguiseMode) ?? DISGUISE_LABELS[0];

  return (
    <footer
      className="h-6 shrink-0 px-2.5 flex items-center justify-between text-[11px] border-t relative z-30 select-none font-mono"
      style={{
        backgroundColor: 'var(--bg-status-bar)',
        borderColor: 'var(--border)',
        color: 'var(--fg-status-bar)',
      }}
    >
      {/* Left IDE indicators */}
      <div className="flex items-center gap-3 min-w-0">
        <span className="flex items-center gap-1 opacity-90">
          <GitBranch className="w-3 h-3" style={{ color: 'var(--accent)' }} />
          <span>main*</span>
        </span>

        <span
          className="hidden sm:flex items-center gap-1.5 opacity-80"
          title={`已自动净化 ${currentContent?.cleanedAdsCount ?? 0} 处网页广告`}
        >
          <span className="flex items-center gap-0.5">
            <XCircle className="w-3 h-3" />0
          </span>
          <span className="flex items-center gap-0.5">
            <AlertTriangle className="w-3 h-3" />
            {currentContent?.cleanedAdsCount ?? 0}
          </span>
        </span>

        {autoScroll && (
          <span className="text-[10px] px-1.5 rounded" style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}>
            AUTO-SCROLL
          </span>
        )}
      </div>

      {/* Right disguised reading telemetry & quick switches */}
      <div className="flex items-center gap-3 shrink-0">
        {/* Stealth progress disguised as Ln / Col */}
        <button
          onClick={() => setActiveModal('command')}
          className="hover:underline"
          title={
            panicMode
              ? 'Ln 137, Col 24 (紧急伪代码屏生效中，按 Ctrl+Shift+X 或 Esc 恢复)'
              : activeBook
                ? `当前进度：第 ${curIdx} / ${total} 章（${pct}%）\n字符数：${currentContent?.rawCharCount ?? 0}`
                : '未打开书籍'
          }
        >
          {panicMode ? `Ln ${settings.lineNumberOffset + 29}, Col 24` : `Ln ${fakeLn}, Col ${curIdx}/${total} (${pct}%)`}
        </button>

        <span className="hidden md:inline opacity-80">UTF-8</span>

        {/* Disguise mode switcher */}
        <div className="relative">
          <button
            onClick={() => setMenuOpen((m) => (m === 'disguise' ? null : 'disguise'))}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)]"
            title="切换代码伪装渲染风格"
          >
            <Code2 className="w-3 h-3" style={{ color: 'var(--accent)' }} />
            <span>{curDisguise.short}</span>
          </button>

          {menuOpen === 'disguise' && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(null)} />
              <div
                className="absolute right-0 bottom-7 w-64 rounded-md border shadow-2xl py-1 z-50 font-sans"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-strong)' }}
              >
                <div className="px-3 py-1 text-[10px] uppercase font-semibold border-b" style={{ color: 'var(--fg-muted)', borderColor: 'var(--border)' }}>
                  内容伪装渲染风格
                </div>
                {DISGUISE_LABELS.map((d) => (
                  <button
                    key={d.id}
                    onClick={() => {
                      void setDisguiseMode(d.id);
                      setMenuOpen(null);
                    }}
                    className="w-full px-3 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)] flex items-center justify-between"
                    style={{
                      backgroundColor: d.id === settings.disguiseMode ? 'var(--accent-soft)' : undefined,
                      color: 'var(--fg-primary)',
                    }}
                  >
                    <span>{d.label}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>

        {/* Theme switcher */}
        <div className="relative">
          <button
            onClick={() => setMenuOpen((m) => (m === 'theme' ? null : 'theme'))}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)]"
            title="切换 IDE 主题"
          >
            <Palette className="w-3 h-3" style={{ color: 'var(--accent)' }} />
            <span className="hidden sm:inline">{theme.languageLabel}</span>
          </button>

          {menuOpen === 'theme' && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(null)} />
              <div
                className="absolute right-0 bottom-7 w-56 rounded-md border shadow-2xl py-1 z-50 font-sans"
                style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-strong)' }}
              >
                {IDE_THEMES.map((t) => (
                  <button
                    key={t.id}
                    onClick={() => {
                      void setTheme(t.id);
                      setMenuOpen(null);
                    }}
                    className="w-full px-3 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)] flex items-center justify-between"
                    style={{
                      backgroundColor: t.id === settings.themeId ? 'var(--accent-soft)' : undefined,
                      color: 'var(--fg-primary)',
                    }}
                  >
                    <span>{t.shortName}</span>
                    <span className="text-[10px]" style={{ color: 'var(--fg-muted)' }}>
                      {t.badge}
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>

        <span className="hidden lg:inline opacity-75" title="Ctrl + 滚轮调节窗口透明度">
          {Math.round(settings.opacity * 100)}%
        </span>

        <button
          onClick={() => togglePanicMode()}
          className="flex items-center gap-1 px-1 rounded hover:bg-[var(--bg-hover)]"
          style={{ color: panicMode ? '#E06C75' : undefined }}
          title="紧急伪代码屏 (Ctrl+Shift+X)"
        >
          <ShieldAlert className="w-3 h-3" />
          <span className="hidden sm:inline">{panicMode ? 'SAFE' : settings.bossHotkey}</span>
        </button>
      </div>
    </footer>
  );
};
