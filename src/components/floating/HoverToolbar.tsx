import React, { useEffect, useRef, useState } from 'react';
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
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import { api } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';
import { IDE_BLEND_PRESETS, getPresetById } from '../../themes/ideThemes';
import { formatHotkeyLabel } from '../../utils/hotkeys';
import { openAiCompanion, openVoiceLibrary } from '../../mobile/reader/ai-companion/companionNav';

/**
 * Persistent top menu bar toggled explicitly by hotkey (default F11 while focused).
 * Responsive down to 200px minWidth without button overlap, and renders its preset dropdown
 * outside header stacking limits with click-outside / Escape dismissal.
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
    setAutoScroll,
    flushPendingProgress,
  } = useReaderStore();

  const [presetOpen, setPresetOpen] = useState(false);
  const [compact, setCompact] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 340 : false,
  );
  const [tiny, setTiny] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 250 : false,
  );
  const [dropPos, setDropPos] = useState<{ top: number; right: number; width: number; maxH: number }>({
    top: 30,
    right: 6,
    width: 220,
    maxH: 260,
  });

  const paletteBtnRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onResize = () => {
      const w = window.innerWidth;
      setCompact(w < 340);
      setTiny(w < 250);
      setPresetOpen(false);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (!presetOpen) return;

    const btnRect = paletteBtnRef.current?.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(220, Math.max(120, vw - 12));
    const top = Math.min(Math.max(4, (btnRect?.bottom ?? 28) + 2), Math.max(4, vh - 36));
    const maxH = Math.max(28, vh - top - 6);
    const right = Math.max(6, Math.min(vw - (btnRect?.right ?? vw - 6), vw - width - 6));
    setDropPos({ top, right, width, maxH });

    const onMouseDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (dropdownRef.current?.contains(t) || paletteBtnRef.current?.contains(t)) return;
      setPresetOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setPresetOpen(false);
      }
    };
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [presetOpen]);

  const activeBook = books.find((b) => b.id === activeBookId);
  const curIdx = activeChapterIndex;
  const preset = getPresetById(settings.themeId);
  const toggleKey = formatHotkeyLabel(settings.toggleToolbarHotkey);
  const prevChKey = formatHotkeyLabel(settings.prevChapterHotkey);
  const nextChKey = formatHotkeyLabel(settings.nextChapterHotkey);
  const topKey = formatHotkeyLabel(settings.toggleTopHotkey);
  const bossKey = formatHotkeyLabel(settings.bossHotkey);

  return (
    <>
      <header
        className="relative z-40 h-7 px-1.5 flex items-center justify-between gap-1 shrink-0 select-none overflow-hidden"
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
        <div className="flex items-center gap-1 min-w-0 flex-1 text-[11px] overflow-hidden">
          <GripHorizontal className="w-3.5 h-3.5 opacity-60 shrink-0 cursor-move" />
          {!tiny && (
            <span className="truncate" style={{ color: 'var(--fg-primary)' }}>
              {activeBook ? activeBook.title : 'Reader'}
            </span>
          )}
          {!compact && activeBook && chapters.length > 0 && (
            <span className="text-[10px] font-mono opacity-65 shrink-0">
              {curIdx + 1}/{chapters.length}
            </span>
          )}
        </div>

        {/* Right: Responsive quick controls — essential buttons always stay reachable */}
        <div className="flex items-center gap-0.5 shrink-0" data-no-drag="true">
          <button
            onClick={() => void loadChapter(curIdx - 1)}
            disabled={curIdx <= 0}
            className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-30 shrink-0"
            title={`上一章 (${prevChKey})`}
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => void loadChapter(curIdx + 1)}
            disabled={curIdx + 1 >= chapters.length}
            className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-30 shrink-0"
            title={`下一章 (${nextChKey})`}
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>

          {!tiny && (
            <button
              ref={paletteBtnRef}
              onClick={() => setPresetOpen((v) => !v)}
              className="px-1 py-0.5 rounded hover:bg-[var(--bg-hover)] flex items-center gap-1 text-[10px] shrink-0"
              title="快速切换 IDE 配色字体融入预设"
            >
              <Palette className="w-3 h-3" style={{ color: 'var(--accent)' }} />
              {!compact && (
                <span className="hidden sm:inline" style={{ color: 'var(--fg-primary)' }}>
                  {preset.shortName}
                </span>
              )}
            </button>
          )}

          {!compact && (
            <>
              <button
                type="button"
                onClick={() => openAiCompanion({ tab: 'ask' })}
                disabled={!activeBookId}
                className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-30 shrink-0"
                title="AI 伴读"
                aria-label="AI 伴读"
              >
                <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
              </button>
              <button
                type="button"
                onClick={() => openVoiceLibrary()}
                disabled={!activeBookId}
                className="p-1 rounded hover:bg-[var(--bg-hover)] disabled:opacity-30 shrink-0"
                title="音色库"
                aria-label="音色库"
              >
                <Volume2 className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setActiveModal('online')}
                className="p-1 rounded hover:bg-[var(--bg-hover)] shrink-0"
                title="笔趣阁搜书 / URL 智能直连"
              >
                <Globe className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setActiveModal('toc')}
                className="p-1 rounded hover:bg-[var(--bg-hover)] shrink-0"
                title="章节目录"
              >
                <List className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setActiveModal('shelf')}
                className="p-1 rounded hover:bg-[var(--bg-hover)] shrink-0"
                title="书架与书签"
              >
                <BookOpen className="w-3.5 h-3.5" />
              </button>
            </>
          )}

          <button
            onClick={() => setActiveModal('settings')}
            className="p-1 rounded hover:bg-[var(--bg-hover)] shrink-0"
            title="外观配色与快捷键设置"
          >
            <Settings className="w-3.5 h-3.5" />
          </button>

          {!tiny && (
            <button
              onClick={() => void updateSettings({ alwaysOnTop: !settings.alwaysOnTop })}
              className="p-1 rounded hover:bg-[var(--bg-hover)] shrink-0"
              style={{ color: settings.alwaysOnTop ? 'var(--accent)' : undefined }}
              title={settings.alwaysOnTop ? `取消置顶 (${topKey})` : `窗口置顶 (${topKey})`}
            >
              <Pin className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            onClick={onHideToolbar}
            className="p-1.5 rounded hover:bg-[var(--bg-hover)] shrink-0"
            title={`收起菜单栏 (${toggleKey})`}
          >
            <ChevronUp className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => {
              flushPendingProgress();
              setAutoScroll(false);
              void api.windowHide();
            }}
            className="p-1.5 rounded hover:bg-[var(--bg-hover)] shrink-0"
            title={`隐藏到托盘 (${bossKey})`}
          >
            <EyeOff className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => {
              flushPendingProgress();
              setAutoScroll(false);
              void api.windowClose();
            }}
            className="ml-1 p-1.5 rounded hover:bg-[#C42B1C] hover:text-white shrink-0"
            title="退出 Reader 程序（隐藏请用左侧图标）"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {/* Fixed dropdown outside header stacking context so ResizeHandles never intercept clicks */}
      {presetOpen && (
        <div
          ref={dropdownRef}
          className="fixed overflow-y-auto modal-scroll rounded-md border shadow-2xl py-1 z-50 select-none"
          style={{
            top: dropPos.top,
            right: dropPos.right,
            width: dropPos.width,
            maxHeight: dropPos.maxH,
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
    </>
  );
};
