import React, { useState } from 'react';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  EyeOff,
  Globe,
  GripHorizontal,
  List,
  Palette,
  Pin,
  Settings,
  X,
} from 'lucide-react';
import { api } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';
import { IDE_BLEND_PRESETS, getPresetById } from '../../themes/ideThemes';
import { formatHotkeyLabel } from '../../utils/hotkeys';

/**
 * Persistent top menu bar toggled explicitly by hotkey (default F11 while focused).
 * Never pops up accidentally on mouse hover, and flows above the reader canvas so it never covers text.
 */
export const HoverToolbar: React.FC<{ onHideToolbar: () => void }> = ({ onHideToolbar }) => {
  const {
    settings,
    books,
    activeBookId,
    chapters,
    activeChapterIndex,
    applyPreset,
    loadChapter,
    setActiveModal,
    updateSettings,
  } = useReaderStore();

  const [presetOpen, setPresetOpen] = useState(false);

  const activeBook = books.find((b) => b.id === activeBookId);
  const curIdx = activeChapterIndex;
  const preset = getPresetById(settings.themeId);
  const toggleKey = formatHotkeyLabel(settings.toggleToolbarHotkey);
  const prevChKey = formatHotkeyLabel(settings.prevChapterHotkey);
  const nextChKey = formatHotkeyLabel(settings.nextChapterHotkey);
  const topKey = formatHotkeyLabel(settings.toggleTopHotkey);
  const bossKey = formatHotkeyLabel(settings.bossHotkey);

  return (
    <header
      className="relative z-30 h-7 px-2 flex items-center justify-between shrink-0 select-none"
      style={{
        backgroundColor: 'var(--bg-elevated)',
        borderBottom: '1px solid var(--border)',
        color: 'var(--fg-secondary)',
      }}
      onMouseDown={(e) => {
        if (
          e.button === 0 &&
          !(e.target as HTMLElement).closest('button, [data-no-drag="true"]')
        ) {
          void api.windowStartDrag();
        }
      }}
    >
      {/* Left: Drag handle + compact book / progress */}
      <div className="flex items-center gap-1.5 min-w-0 text-[11px]">
        <GripHorizontal className="w-3.5 h-3.5 opacity-60 shrink-0 cursor-move" />
        <span className="truncate max-w-[140px]" style={{ color: 'var(--fg-primary)' }}>
          {activeBook ? activeBook.title : 'Reader'}
        </span>
        {activeBook && chapters.length > 0 && (
          <span className="text-[10px] font-mono opacity-65 shrink-0">
            {curIdx + 1}/{chapters.length}
          </span>
        )}
      </div>

      {/* Right: Quick controls */}
      <div className="flex items-center gap-0.5 shrink-0" data-no-drag="true">
        <button
          onClick={() => void loadChapter(curIdx - 1)}
          disabled={curIdx <= 0}
          className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-30"
          title={`上一章 (${prevChKey})`}
        >
          <ChevronLeft className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={() => void loadChapter(curIdx + 1)}
          disabled={curIdx + 1 >= chapters.length}
          className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-30"
          title={`下一章 (${nextChKey})`}
        >
          <ChevronRight className="w-3.5 h-3.5" />
        </button>

        {/* Quick IDE Blend Preset Picker */}
        <div className="relative">
          <button
            onClick={() => setPresetOpen((v) => !v)}
            className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] flex items-center gap-1 text-[10px]"
            title="快速切换 IDE 配色字体融入预设"
          >
            <Palette className="w-3 h-3" style={{ color: 'var(--accent)' }} />
            <span className="hidden sm:inline" style={{ color: 'var(--fg-primary)' }}>
              {preset.shortName}
            </span>
          </button>

          {presetOpen && (
            <div
              className="absolute right-0 mt-1 w-60 max-h-[calc(100vh-36px)] overflow-y-auto modal-scroll rounded-md border shadow-2xl py-1 z-50"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-strong)',
              }}
            >
              {IDE_BLEND_PRESETS.map((p) => {
                const active = p.id === settings.themeId;
                return (
                  <button
                    key={p.id}
                    onClick={() => {
                      void applyPreset(p.id);
                      setPresetOpen(false);
                    }}
                    className="w-full px-2.5 py-1.5 text-left text-[11px] flex items-center justify-between gap-2 hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: active ? 'var(--accent-soft)' : undefined,
                      color: 'var(--fg-primary)',
                    }}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-3.5 h-3.5 rounded-sm border shrink-0 flex items-center justify-center text-[8px] font-mono font-bold"
                        style={{
                          backgroundColor: p.bgOpacity === 0 ? 'transparent' : p.bgColor,
                          borderColor: 'var(--border-strong)',
                          color: p.textColor,
                        }}
                      >
                        A
                      </span>
                      <span className="truncate">{p.shortName}</span>
                    </div>
                    <span className="text-[10px] font-mono shrink-0" style={{ color: 'var(--fg-muted)' }}>
                      {p.fontSize}px
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <button
          onClick={() => setActiveModal('online')}
          className="p-1 rounded hover:bg-[var(--bg-hover)]"
          title="笔趣阁搜书 / URL 智能直连"
        >
          <Globe className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={() => setActiveModal('toc')}
          className="p-1 rounded hover:bg-[var(--bg-hover)]"
          title="章节目录"
        >
          <List className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={() => setActiveModal('shelf')}
          className="p-1 rounded hover:bg-[var(--bg-hover)]"
          title="书架与书签"
        >
          <BookOpen className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={() => setActiveModal('settings')}
          className="p-1 rounded hover:bg-[var(--bg-hover)]"
          title="外观配色与快捷键设置"
        >
          <Settings className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={() => void updateSettings({ alwaysOnTop: !settings.alwaysOnTop })}
          className="p-1 rounded hover:bg-[var(--bg-hover)]"
          style={{ color: settings.alwaysOnTop ? 'var(--accent)' : undefined }}
          title={settings.alwaysOnTop ? `取消置顶 (${topKey})` : `窗口置顶 (${topKey})`}
        >
          <Pin className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={onHideToolbar}
          className="p-1 rounded hover:bg-[var(--bg-hover)]"
          title={`收起菜单栏 (${toggleKey})`}
        >
          <ChevronUp className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={() => void api.windowHide()}
          className="p-1 rounded hover:bg-[var(--bg-hover)]"
          title={`隐藏到托盘 (${bossKey})`}
        >
          <EyeOff className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={() => void api.windowClose()}
          className="p-1 rounded hover:bg-[#C42B1C] hover:text-white"
          title="退出"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </header>
  );
};
