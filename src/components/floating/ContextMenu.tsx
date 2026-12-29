import React, { useEffect, useState } from 'react';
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
  Pin,
  Play,
  RefreshCw,
  Search,
  Settings,
  Wifi,
  X,
} from 'lucide-react';
import { api } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';
import { IDE_BLEND_PRESETS } from '../../themes/ideThemes';
import { formatHotkeyLabel } from '../../utils/hotkeys';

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
  } = useReaderStore();

  const [showPresets, setShowPresets] = useState(false);

  useEffect(() => {
    setShowPresets(false);
  }, [pos]);

  if (!pos) return null;

  const activeBook = books.find((b) => b.id === activeBookId);
  // Clamp menu within viewport (supports very short floating windows via vertical scroll)
  const menuW = 212;
  const maxMenuH = Math.max(80, window.innerHeight - 12);
  const estMenuH = Math.min(410, maxMenuH);
  const left = Math.max(6, Math.min(pos.x, window.innerWidth - menuW - 6));
  const top = Math.max(6, Math.min(pos.y, window.innerHeight - estMenuH - 6));
  const subLeft = left + menuW + 195 > window.innerWidth ? -196 : menuW - 2;

  const run = (fn: () => void) => {
    onClose();
    fn();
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
        onClick={(e) => e.stopPropagation()}
        className="fixed rounded-md border shadow-2xl py-1 text-xs select-none overflow-y-auto modal-scroll"
        style={{
          left,
          top,
          width: menuW,
          maxHeight: maxMenuH,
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

        {/* Submenu: IDE Blend Presets */}
        <div
          className="relative"
          onMouseEnter={() => setShowPresets(true)}
          onMouseLeave={() => setShowPresets(false)}
        >
          <button
            onClick={() => setShowPresets((v) => !v)}
            className="w-full px-3 py-1.5 flex items-center justify-between hover:bg-[var(--bg-hover)]"
          >
            <span className="flex items-center gap-2">
              <Palette className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
              <span>IDE 融入配色预设</span>
            </span>
            <ChevronRight className="w-3.5 h-3.5 opacity-60" />
          </button>

          {showPresets && (
            <div
              className="absolute top-0 w-48 max-h-72 overflow-y-auto modal-scroll rounded-md border shadow-2xl py-1"
              style={{
                left: subLeft,
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-strong)',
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
                  <span className="text-[10px] font-mono opacity-60">{p.fontSize}px</span>
                </button>
              ))}
            </div>
          )}
        </div>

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
          onClick={() => run(() => void refreshChapters())}
        />
        <MenuItem
          icon={<Download className="w-3.5 h-3.5" />}
          label="导出纯净 TXT"
          onClick={() => run(() => void exportActiveBook())}
        />
        <MenuItem
          icon={<Play className="w-3.5 h-3.5" />}
          label={autoScroll ? '暂停自动滚屏' : '开启自动滚屏'}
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
          onClick={() => run(() => void api.windowHide())}
        />
        <MenuItem
          icon={<X className="w-3.5 h-3.5 text-red-400" />}
          label="退出 Reader"
          onClick={() => run(() => void api.windowClose())}
        />
      </div>
    </div>
  );
};

const MenuItem: React.FC<{
  icon: React.ReactNode;
  label: string;
  shortcut?: string;
  onClick: () => void;
}> = ({ icon, label, shortcut, onClick }) => (
  <button
    onClick={onClick}
    className="w-full px-3 py-1.5 flex items-center justify-between gap-2 hover:bg-[var(--bg-hover)] text-left"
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
