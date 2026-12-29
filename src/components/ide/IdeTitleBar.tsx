import React, { useState } from 'react';
import {
  Bug,
  ChevronDown,
  Command,
  EyeOff,
  GitBranch,
  Globe,
  Maximize2,
  Minus,
  Palette,
  Pin,
  Play,
  Search,
  Settings,
  ShieldAlert,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import { api } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';
import { IDE_THEMES, getThemeById } from '../../themes/ideThemes';

export const IdeTitleBar: React.FC = () => {
  const {
    settings,
    books,
    activeBookId,
    autoScroll,
    panicMode,
    setTheme,
    setActiveModal,
    toggleAutoScroll,
    toggleStealthMode,
    togglePanicMode,
    updateSettings,
    importLocalFile,
  } = useReaderStore();

  const [themeDropdown, setThemeDropdown] = useState(false);
  const theme = getThemeById(settings.themeId);
  const activeBook = books.find((b) => b.id === activeBookId);
  const displayFile = activeBook
    ? settings.disguiseFilenames
      ? activeBook.disguiseFilename || 'Main.ts'
      : activeBook.title
    : 'reader-core';

  const handleDragStart = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, input, [data-no-drag="true"]')) {
      return;
    }
    if (e.detail === 2) {
      void api.windowToggleMaximize();
    } else {
      void api.windowStartDrag();
    }
  };

  return (
    <header
      onMouseDown={handleDragStart}
      className="h-9 shrink-0 flex items-center justify-between px-2 text-xs border-b relative z-30 select-none"
      style={{
        backgroundColor: 'var(--bg-titlebar)',
        borderColor: 'var(--border)',
        color: 'var(--fg-secondary)',
      }}
    >
      {/* Left section differs dramatically between IDEA / VS Code / Terminal */}
      {theme.family === 'idea' ? (
        <div className="flex items-center gap-1.5 min-w-0">
          {/* JetBrains IDEA New UI project badge */}
          <button
            data-no-drag="true"
            onClick={() => setActiveModal('command')}
            className="flex items-center gap-1.5 px-1.5 py-1 rounded hover:bg-[var(--bg-hover)] transition-colors"
            title="打开命令面板 (Ctrl+Shift+P)"
          >
            <span
              className="w-5 h-5 rounded text-[10px] font-bold flex items-center justify-center text-white shrink-0"
              style={{
                background: 'linear-gradient(135deg, #3574F0 0%, #9E5CF7 100%)',
              }}
            >
              RC
            </span>
            <span className="font-medium truncate max-w-[120px]" style={{ color: 'var(--fg-primary)' }}>
              reader-core
            </span>
            <ChevronDown className="w-3 h-3 opacity-70" />
          </button>

          <button
            data-no-drag="true"
            onClick={() => void importLocalFile()}
            className="flex items-center gap-1 px-2 py-1 rounded hover:bg-[var(--bg-hover)] transition-colors"
            title="导入本地 TXT / EPUB 文件 (Ctrl+O)"
          >
            <GitBranch className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
            <span style={{ color: 'var(--fg-primary)' }}>main</span>
            <ChevronDown className="w-3 h-3 opacity-60" />
          </button>

          <div className="h-3.5 w-px mx-1" style={{ backgroundColor: 'var(--border-strong)' }} />

          {/* Fake IDEA Run / Debug controls wired to real features */}
          <div className="hidden sm:flex items-center gap-1">
            <button
              data-no-drag="true"
              onClick={toggleAutoScroll}
              className="flex items-center gap-1 px-2 py-1 rounded hover:bg-[var(--bg-hover)] transition-colors"
              title={autoScroll ? '停止自动滚屏 (Space)' : '开始自动滚屏 (Space)'}
            >
              <span className="truncate max-w-[115px] text-[11px]" style={{ color: 'var(--fg-primary)' }}>
                {displayFile.replace(/\.[^.]+$/, '')}
              </span>
              <Play
                className="w-3.5 h-3.5 ml-1"
                style={{ color: autoScroll ? '#F7B731' : '#57965C' }}
                fill={autoScroll ? '#F7B731' : '#57965C'}
              />
            </button>
            <button
              data-no-drag="true"
              onClick={() => setActiveModal('sources')}
              className="p-1.5 rounded hover:bg-[var(--bg-hover)] transition-colors"
              title="书源管理与规则调试器"
            >
              <Bug className="w-3.5 h-3.5" style={{ color: '#57965C' }} />
            </button>
          </div>
        </div>
      ) : theme.family === 'terminal' ? (
        <div className="flex items-center gap-2 min-w-0">
          <Terminal className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
          <span className="font-mono text-[12px] truncate" style={{ color: 'var(--fg-primary)' }}>
            pwsh — {displayFile}
          </span>
          <button
            data-no-drag="true"
            onClick={() => setActiveModal('online')}
            className="px-2 py-0.5 rounded text-[11px] hover:bg-[var(--bg-hover)]"
            title="在线搜索笔趣阁 / 粘贴目录直连"
          >
            + curl
          </button>
        </div>
      ) : (
        /* VS Code Title Bar */
        <div className="flex items-center gap-1 min-w-0">
          <div
            className="w-5 h-5 rounded-sm flex items-center justify-center mr-1 shrink-0 font-mono text-[10px] font-bold"
            style={{ color: 'var(--accent)' }}
          >
            {'</>'}
          </div>
          <nav className="hidden md:flex items-center gap-0.5" data-no-drag="true">
            <button
              onClick={() => void importLocalFile()}
              className="px-2 py-1 rounded hover:bg-[var(--bg-hover)] hover:text-[var(--fg-primary)]"
              title="打开本地 TXT / EPUB"
            >
              File
            </button>
            <button
              onClick={() => setActiveModal('online')}
              className="px-2 py-1 rounded hover:bg-[var(--bg-hover)] hover:text-[var(--fg-primary)]"
              title="在线搜书 / 笔趣阁 URL 直连"
            >
              Explore
            </button>
            <button
              onClick={() => setActiveModal('sources')}
              className="px-2 py-1 rounded hover:bg-[var(--bg-hover)] hover:text-[var(--fg-primary)]"
              title="管理笔趣阁等书源规则"
            >
              Sources
            </button>
            <button
              onClick={toggleStealthMode}
              className="px-2 py-1 rounded hover:bg-[var(--bg-hover)] hover:text-[var(--fg-primary)]"
              title="切换 F12 无边框隐身模式"
            >
              View
            </button>
            <button
              onClick={toggleAutoScroll}
              className="px-2 py-1 rounded hover:bg-[var(--bg-hover)] hover:text-[var(--fg-primary)]"
              title="切换自动滚屏 (Space)"
            >
              Run
            </button>
          </nav>
        </div>
      )}

      {/* Center Command Search Box (VS Code signature) */}
      {theme.family === 'vscode' && (
        <button
          data-no-drag="true"
          onClick={() => setActiveModal('command')}
          className="hidden sm:flex items-center justify-center gap-2 h-6 px-3 rounded-md border w-[300px] lg:w-[380px] text-[11px] hover:border-[var(--accent)] transition-colors"
          style={{
            backgroundColor: 'var(--bg-input)',
            borderColor: 'var(--border-strong)',
            color: 'var(--fg-secondary)',
          }}
          title="命令面板 (Ctrl+Shift+P)"
        >
          <Search className="w-3 h-3 opacity-75 shrink-0" />
          <span className="truncate">{displayFile} — reader-core</span>
        </button>
      )}

      {/* Right actions & window controls */}
      <div className="flex items-center gap-0.5 shrink-0" data-no-drag="true">
        {/* Quick Theme Picker */}
        <div className="relative">
          <button
            onClick={() => setThemeDropdown((v) => !v)}
            className="flex items-center gap-1 px-2 py-1 rounded hover:bg-[var(--bg-hover)] transition-colors"
            title="快速切换 IDE 预设主题"
          >
            <Palette className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
            <span className="hidden lg:inline text-[11px]" style={{ color: 'var(--fg-primary)' }}>
              {theme.shortName}
            </span>
          </button>

          {themeDropdown && (
            <>
              <div
                className="fixed inset-0 z-40"
                onClick={() => setThemeDropdown(false)}
              />
              <div
                className="absolute right-0 mt-1 w-64 rounded-md border shadow-2xl py-1 z-50"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-strong)',
                }}
              >
                <div
                  className="px-3 py-1.5 text-[10px] uppercase tracking-wider font-semibold border-b"
                  style={{ color: 'var(--fg-muted)', borderColor: 'var(--border)' }}
                >
                  IDE 预设主题（一键融入编辑器）
                </div>
                {IDE_THEMES.map((t) => {
                  const active = t.id === settings.themeId;
                  return (
                    <button
                      key={t.id}
                      onClick={() => {
                        void setTheme(t.id);
                        setThemeDropdown(false);
                      }}
                      className="w-full px-3 py-1.5 flex items-center justify-between text-left hover:bg-[var(--bg-hover)] transition-colors"
                      style={{
                        backgroundColor: active ? 'var(--accent-soft)' : undefined,
                      }}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-3.5 h-3.5 rounded-sm border shrink-0 flex items-center justify-center"
                          style={{
                            backgroundColor: t.colors.bgEditor,
                            borderColor: t.colors.accent,
                          }}
                        >
                          <span
                            className="w-1.5 h-1.5 rounded-full"
                            style={{ backgroundColor: t.colors.accent }}
                          />
                        </span>
                        <span
                          className="truncate text-[12px]"
                          style={{ color: active ? 'var(--fg-primary)' : 'var(--fg-secondary)' }}
                        >
                          {t.shortName}
                        </span>
                      </div>
                      <span
                        className="text-[10px] px-1.5 py-0.5 rounded shrink-0"
                        style={{
                          backgroundColor: 'var(--bg-input)',
                          color: 'var(--fg-muted)',
                        }}
                      >
                        {t.badge}
                      </span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <button
          onClick={() => setActiveModal('online')}
          className="p-1.5 rounded hover:bg-[var(--bg-hover)]"
          title="在线搜书 / 笔趣阁 URL 直连"
        >
          <Globe className="w-3.5 h-3.5" />
        </button>

        <button
          onClick={() => togglePanicMode()}
          className="p-1.5 rounded hover:bg-[var(--bg-hover)]"
          style={{
            color: panicMode ? '#E06C75' : undefined,
            backgroundColor: panicMode ? 'rgba(224,108,117,0.16)' : undefined,
          }}
          title="紧急伪代码屏 (Ctrl+Shift+X)"
        >
          <ShieldAlert className="w-3.5 h-3.5" />
        </button>

        <button
          onClick={() => void updateSettings({ alwaysOnTop: !settings.alwaysOnTop })}
          className="p-1.5 rounded hover:bg-[var(--bg-hover)]"
          style={{ color: settings.alwaysOnTop ? 'var(--accent)' : undefined }}
          title={settings.alwaysOnTop ? '取消窗口置顶 (Ctrl+T)' : '窗口置顶 (Ctrl+T)'}
        >
          <Pin className="w-3.5 h-3.5" />
        </button>

        <button
          onClick={toggleStealthMode}
          className="p-1.5 rounded hover:bg-[var(--bg-hover)]"
          title="F12 无边框极简浮层模式"
        >
          <EyeOff className="w-3.5 h-3.5" />
        </button>

        <button
          onClick={() => setActiveModal('command')}
          className="p-1.5 rounded hover:bg-[var(--bg-hover)] sm:hidden"
          title="命令面板 (Ctrl+Shift+P)"
        >
          <Command className="w-3.5 h-3.5" />
        </button>

        <button
          onClick={() => setActiveModal('settings')}
          className="p-1.5 rounded hover:bg-[var(--bg-hover)]"
          title="设置 (Ctrl+,)"
        >
          <Settings className="w-3.5 h-3.5" />
        </button>

        <div className="h-3.5 w-px mx-1" style={{ backgroundColor: 'var(--border-strong)' }} />

        {/* Native-style Windows caption buttons */}
        <button
          onClick={() => void api.windowMinimize()}
          className="w-8 h-7 flex items-center justify-center hover:bg-[var(--bg-hover)]"
          title="最小化"
        >
          <Minus className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={() => void api.windowToggleMaximize()}
          className="w-8 h-7 flex items-center justify-center hover:bg-[var(--bg-hover)]"
          title="最大化 / 还原"
        >
          {theme.family === 'idea' ? (
            <Maximize2 className="w-3 h-3" />
          ) : (
            <Square className="w-3 h-3" />
          )}
        </button>
        <button
          onClick={() => void api.windowClose()}
          className="w-8 h-7 flex items-center justify-center hover:bg-[#C42B1C] hover:text-white transition-colors"
          title="关闭"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </header>
  );
};
