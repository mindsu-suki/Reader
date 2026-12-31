import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  BookmarkPlus,
  BookOpen,
  ChevronRight,
  Database,
  Download,
  EyeOff,
  FolderOpen,
  Globe,
  List,
  Palette,
  PanelTop,
  Pause,
  Pin,
  Play,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Users,
  Volume2,
  Wifi,
  X,
} from 'lucide-react';
import { api } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';
import { IDE_BLEND_PRESETS } from '../../themes/ideThemes';
import { formatHotkeyLabel } from '../../utils/hotkeys';
import {
  openAiCompanion,
  openCharacterBook,
  openVoiceLibrary,
} from '../../mobile/reader/ai-companion/companionNav';

export const CONTEXT_MENU_WIDTH = 220;

export function computeContextMenuPosition(
  pos: { x: number; y: number },
  viewport: { width: number; height: number },
  menuWidth = CONTEXT_MENU_WIDTH,
  menuHeight = 520,
): { left: number; top: number; maxW: number; maxH: number } {
  const pad = 4;
  const maxW = Math.min(menuWidth, Math.max(40, viewport.width - pad * 2));
  const maxH = Math.max(28, viewport.height - pad * 2);
  const realW = Math.min(maxW, Math.max(1, menuWidth));
  const realH = Math.min(maxH, Math.max(28, menuHeight));
  const left = Math.max(pad, Math.min(pos.x, viewport.width - realW - pad));
  const top = Math.max(pad, Math.min(pos.y, viewport.height - realH - pad));
  return { left, top, maxW, maxH };
}

interface ContextMenuProps {
  pos: { x: number; y: number } | null;
  toolbarVisible: boolean;
  onToggleToolbar: () => void;
  onClose: () => void;
}

export const ContextMenu: React.FC<ContextMenuProps> = ({
  pos,
  toolbarVisible,
  onToggleToolbar,
  onClose,
}) => {
  const {
    settings,
    books,
    activeBookId,
    autoScroll,
    applyPreset,
    setActiveModal,
    importLocalFile,
    exportActiveBook,
    refreshChapters,
    createBookmark,
    toggleAutoScroll,
    updateSettings,
    setAutoScroll,
    flushPendingProgress,
  } = useReaderStore();

  const menuRef = useRef<HTMLDivElement>(null);
  const presetTriggerRef = useRef<HTMLButtonElement>(null);
  const subCloseTimerRef = useRef<number | null>(null);

  const [showPresets, setShowPresets] = useState(false);
  const [coords, setCoords] = useState<{ left: number; top: number; maxW: number; maxH: number }>({
    left: 6,
    top: 6,
    maxW: CONTEXT_MENU_WIDTH,
    maxH: 520,
  });
  const [subCoords, setSubCoords] = useState<{ left: number; top: number; width: number; maxH: number } | null>(null);

  useEffect(() => {
    setShowPresets(false);
    setSubCoords(null);
  }, [pos]);

  useEffect(() => {
    if (!pos) return;
    const dismiss = () => onClose();
    window.addEventListener('resize', dismiss);
    window.addEventListener('blur', dismiss);
    return () => {
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('blur', dismiss);
      if (subCloseTimerRef.current !== null) {
        window.clearTimeout(subCloseTimerRef.current);
        subCloseTimerRef.current = null;
      }
    };
  }, [pos, onClose]);

  // Measure real rendered menu size so bottom/right edge clamping never clips items
  useLayoutEffect(() => {
    if (!pos) return;
    const el = menuRef.current;
    const next = computeContextMenuPosition(
      pos,
      { width: window.innerWidth, height: window.innerHeight },
      CONTEXT_MENU_WIDTH,
      el ? el.scrollHeight + 2 : 520,
    );
    setCoords((prev) =>
      prev.left === next.left && prev.top === next.top && prev.maxW === next.maxW && prev.maxH === next.maxH
        ? prev
        : next,
    );
  }, [pos, toolbarVisible, autoScroll, settings.alwaysOnTop]);

  // Position preset submenu as a fixed sibling outside overflow-y-auto so it is NEVER clipped
  useLayoutEffect(() => {
    if (!showPresets || !presetTriggerRef.current) {
      setSubCoords(null);
      return;
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 4;
    const r = presetTriggerRef.current.getBoundingClientRect();
    const width = Math.min(196, Math.max(120, vw - pad * 2));
    const maxH = Math.max(28, Math.min(300, vh - pad * 2));
    const preferRight = r.right + width + pad <= vw;
    const left = preferRight
      ? r.right - 1
      : Math.max(pad, r.left - width + 1);
    const top = Math.max(pad, Math.min(r.top, vh - maxH - pad));
    setSubCoords({ left, top, width, maxH });
  }, [showPresets, coords]);

  if (!pos) return null;

  const activeBook = books.find((b) => b.id === activeBookId);
  const run = (fn: () => void) => {
    onClose();
    fn();
  };

  const cancelSubClose = () => {
    if (subCloseTimerRef.current !== null) {
      window.clearTimeout(subCloseTimerRef.current);
      subCloseTimerRef.current = null;
    }
  };
  const scheduleSubClose = () => {
    cancelSubClose();
    subCloseTimerRef.current = window.setTimeout(() => setShowPresets(false), 120);
  };

  return (
    <div
      className="fixed inset-0 z-50"
      onClick={onClose}
      onContextMenu={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div
        ref={menuRef}
        onClick={(e) => e.stopPropagation()}
        className="fixed rounded-md border shadow-2xl py-1 text-xs select-none overflow-y-auto modal-scroll"
        style={{
          left: coords.left,
          top: coords.top,
          width: coords.maxW,
          maxHeight: coords.maxH,
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-strong)',
          color: 'var(--fg-primary)',
        }}
      >
        <MenuItem
          icon={<Globe className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />}
          label="笔趣阁搜书 / URL 直连"
          onClick={() => run(() => setActiveModal('online'))}
        />
        <MenuItem
          icon={<FolderOpen className="w-3.5 h-3.5" />}
          label="打开本地 TXT / EPUB"
          shortcut="Ctrl+O"
          onClick={() => run(() => void importLocalFile())}
        />
        <MenuItem
          icon={<BookOpen className="w-3.5 h-3.5" />}
          label="书架与书签"
          onClick={() => run(() => setActiveModal('shelf'))}
        />
        <MenuItem
          icon={<List className="w-3.5 h-3.5" />}
          label="章节目录"
          onClick={() => run(() => setActiveModal('toc'))}
        />
        <MenuItem
          icon={<Search className="w-3.5 h-3.5" />}
          label="全书搜索"
          shortcut="Ctrl+F"
          onClick={() => run(() => setActiveModal('search'))}
        />

        <Divider />

        <MenuItem
          icon={<Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />}
          label="AI 伴读"
          disabled={!activeBook}
          onClick={() => run(() => openAiCompanion({ tab: 'ask' }))}
        />
        <MenuItem
          icon={<Users className="w-3.5 h-3.5" />}
          label="人物志"
          disabled={!activeBook}
          onClick={() => run(() => openCharacterBook())}
        />
        <MenuItem
          icon={<Volume2 className="w-3.5 h-3.5" />}
          label="音色库"
          disabled={!activeBook}
          onClick={() => run(() => openVoiceLibrary())}
        />

        <Divider />

        <button
          ref={presetTriggerRef}
          onMouseEnter={() => {
            cancelSubClose();
            setShowPresets(true);
          }}
          onMouseLeave={scheduleSubClose}
          onClick={() => setShowPresets(true)}
          className="w-full px-3 py-1.5 flex items-center justify-between hover:bg-[var(--bg-hover)]"
        >
          <span className="flex items-center gap-2 min-w-0">
            <Palette className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--accent)' }} />
            <span className="truncate">IDE 融入配色预设</span>
          </span>
          <ChevronRight className="w-3.5 h-3.5 opacity-60 shrink-0" />
        </button>

        <MenuItem
          icon={<Settings className="w-3.5 h-3.5" />}
          label="外观 / 快捷键 / 净化设置"
          shortcut="Ctrl+,"
          onClick={() => run(() => setActiveModal('settings'))}
        />
        <MenuItem
          icon={<PanelTop className="w-3.5 h-3.5" />}
          label={toolbarVisible ? '隐藏顶部常驻菜单栏' : '显示顶部常驻菜单栏'}
          shortcut={formatHotkeyLabel(settings.toggleToolbarHotkey)}
          onClick={() => run(onToggleToolbar)}
        />
        <MenuItem
          icon={<Database className="w-3.5 h-3.5" />}
          label="书源管理与调试"
          onClick={() => run(() => setActiveModal('sources'))}
        />
        <MenuItem
          icon={<Wifi className="w-3.5 h-3.5" />}
          label="Legado 局域网同步"
          onClick={() => run(() => setActiveModal('legado'))}
        />

        <Divider />

        <MenuItem
          icon={<BookmarkPlus className="w-3.5 h-3.5" />}
          label="添加当前书签"
          shortcut="Ctrl+M"
          disabled={!activeBook}
          onClick={() =>
            run(() => {
              if (activeBook) void createBookmark(activeBook.scrollRatio);
            })
          }
        />
        <MenuItem
          icon={<RefreshCw className="w-3.5 h-3.5" />}
          label="刷新在线目录"
          shortcut="F5"
          disabled={!activeBook}
          onClick={() => run(() => void refreshChapters())}
        />
        <MenuItem
          icon={<Download className="w-3.5 h-3.5" />}
          label="导出纯净 TXT"
          disabled={!activeBook}
          onClick={() => run(() => void exportActiveBook())}
        />
        <MenuItem
          icon={autoScroll ? <Pause className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} /> : <Play className="w-3.5 h-3.5" />}
          label={autoScroll ? '暂停自动翻页' : '开启自动翻页'}
          shortcut={formatHotkeyLabel(settings.autoScrollHotkey)}
          onClick={() => run(toggleAutoScroll)}
        />
        <MenuItem
          icon={<Pin className="w-3.5 h-3.5" style={{ color: settings.alwaysOnTop ? 'var(--accent)' : undefined }} />}
          label={settings.alwaysOnTop ? '✓ 窗口置顶中' : '开启窗口置顶'}
          shortcut={formatHotkeyLabel(settings.toggleTopHotkey)}
          onClick={() => run(() => void updateSettings({ alwaysOnTop: !settings.alwaysOnTop }))}
        />

        <Divider />

        <MenuItem
          icon={<EyeOff className="w-3.5 h-3.5" />}
          label="隐藏到托盘"
          shortcut={formatHotkeyLabel(settings.bossHotkey)}
          onClick={() =>
            run(() => {
              flushPendingProgress();
              setAutoScroll(false);
              void api.windowHide();
            })
          }
        />
        <MenuItem
          icon={<X className="w-3.5 h-3.5 text-red-400" />}
          label="退出 Reader"
          onClick={() =>
            run(() => {
              flushPendingProgress();
              setAutoScroll(false);
              void api.windowClose();
            })
          }
        />
      </div>

      {/* Sibling fixed submenu — never clipped by main menu's overflow-y-auto */}
      {showPresets && subCoords && (
        <div
          onClick={(e) => e.stopPropagation()}
          onMouseEnter={cancelSubClose}
          onMouseLeave={scheduleSubClose}
          className="fixed overflow-y-auto modal-scroll rounded-md border shadow-2xl py-1 select-none"
          style={{
            left: subCoords.left,
            top: subCoords.top,
            width: subCoords.width,
            maxHeight: subCoords.maxH,
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-strong)',
            color: 'var(--fg-primary)',
          }}
        >
          {IDE_BLEND_PRESETS.map((p) => (
            <button
              key={p.id}
              onClick={() => run(() => void applyPreset(p.id))}
              className="w-full px-2.5 py-1.5 text-left text-[11px] flex items-center justify-between gap-2 hover:bg-[var(--bg-hover)]"
              style={{
                backgroundColor: p.id === settings.themeId ? 'var(--accent-soft)' : undefined,
              }}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span
                  className="w-3 h-3 rounded-xs border shrink-0"
                  style={{
                    backgroundColor: p.bgOpacity === 0 ? 'transparent' : p.bgColor,
                    borderColor: 'var(--border-strong)',
                  }}
                />
                <span className="truncate">{p.shortName}</span>
              </span>
              <span className="text-[10px] font-mono opacity-60 shrink-0">{p.fontSize}px</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

const MenuItem: React.FC<{
  icon: React.ReactNode;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  onClick: () => void;
}> = ({ icon, label, shortcut, disabled, onClick }) => (
  <button
    onClick={onClick}
    disabled={disabled}
    className="w-full px-3 py-1.5 flex items-center justify-between gap-2 hover:bg-[var(--bg-hover)] disabled:opacity-40 disabled:pointer-events-none text-left"
  >
    <span className="flex items-center gap-2 min-w-0">
      <span className="shrink-0 opacity-85">{icon}</span>
      <span className="truncate">{label}</span>
    </span>
    {shortcut && (
      <span className="text-[10px] font-mono opacity-55 shrink-0">{shortcut}</span>
    )}
  </button>
);

const Divider = () => (
  <div className="my-1 h-px" style={{ backgroundColor: 'var(--border)' }} />
);
