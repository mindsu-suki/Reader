import React, { useMemo, useState } from 'react';
import { Command, Search } from 'lucide-react';
import { useReaderStore } from '../../store/useReaderStore';
import { IDE_THEMES } from '../../themes/ideThemes';
import { DisguiseMode } from '../../types/reader';

interface PaletteAction {
  id: string;
  group: string;
  label: string;
  shortcut?: string;
  run: () => void;
}

export const CommandPalette: React.FC = () => {
  const {
    activeModal,
    settings,
    setActiveModal,
    setTheme,
    setDisguiseMode,
    toggleStealthMode,
    togglePanicMode,
    toggleAutoScroll,
    updateSettings,
    importLocalFile,
    refreshChapters,
    exportActiveBook,
  } = useReaderStore();

  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);

  const actions = useMemo<PaletteAction[]>(() => {
    const themeActions: PaletteAction[] = IDE_THEMES.map((t) => ({
      id: `theme-${t.id}`,
      group: 'Theme',
      label: `切换主题: ${t.name}`,
      run: () => void setTheme(t.id),
    }));

    const disguiseActions: { id: DisguiseMode; name: string }[] = [
      { id: 'block-doc', name: '/** JSDoc / Javadoc 注释块 */' },
      { id: 'line-comment', name: '// 单行代码注释' },
      { id: 'code-wrap', name: 'function() { 语法高亮包裹 }' },
      { id: 'log-stream', name: '[INFO] 控制台服务日志流' },
      { id: 'clean', name: '纯净 IDE 配色模式' },
    ];

    return [
      {
        id: 'online',
        group: 'Online',
        label: '在线搜书 / 笔趣阁 URL 智能直连',
        run: () => setActiveModal('online'),
      },
      {
        id: 'sources',
        group: 'Online',
        label: '打开书源管理与规则调试器',
        run: () => setActiveModal('sources'),
      },
      {
        id: 'legado',
        group: 'Online',
        label: '连接局域网 Legado (开源阅读)',
        run: () => setActiveModal('legado'),
      },
      {
        id: 'open-local',
        group: 'File',
        label: '导入本地 TXT / EPUB 电子书',
        shortcut: 'Ctrl+O',
        run: () => void importLocalFile(),
      },
      {
        id: 'export-txt',
        group: 'File',
        label: '导出当前书已缓存章节为纯净 TXT',
        run: () => void exportActiveBook(),
      },
      {
        id: 'refresh-toc',
        group: 'Online',
        label: '刷新当前在线书籍目录',
        shortcut: 'F5',
        run: () => void refreshChapters(),
      },
      {
        id: 'panic',
        group: 'Stealth',
        label: '切换紧急伪代码屏 (老板凑近救命)',
        shortcut: 'Ctrl+Shift+X',
        run: () => togglePanicMode(),
      },
      {
        id: 'stealth',
        group: 'Stealth',
        label: '切换无边框极简隐身浮层',
        shortcut: 'F12',
        run: () => toggleStealthMode(),
      },
      {
        id: 'disguise-names',
        group: 'Stealth',
        label: `${settings.disguiseFilenames ? '关闭' : '开启'}书名代码化伪装`,
        run: () => void updateSettings({ disguiseFilenames: !settings.disguiseFilenames }),
      },
      {
        id: 'topmost',
        group: 'Window',
        label: `${settings.alwaysOnTop ? '取消' : '开启'}窗口置顶`,
        shortcut: 'Ctrl+T',
        run: () => void updateSettings({ alwaysOnTop: !settings.alwaysOnTop }),
      },
      {
        id: 'autoscroll',
        group: 'Read',
        label: '开始 / 暂停自动滚屏',
        shortcut: 'Space',
        run: () => toggleAutoScroll(),
      },
      {
        id: 'settings',
        group: 'System',
        label: '打开设置中心',
        shortcut: 'Ctrl+,',
        run: () => setActiveModal('settings'),
      },
      ...disguiseActions.map((d) => ({
        id: `disguise-${d.id}`,
        group: 'Disguise',
        label: `切换伪装风格: ${d.name}`,
        run: () => void setDisguiseMode(d.id),
      })),
      ...themeActions,
    ];
  }, [
    settings.disguiseFilenames,
    settings.alwaysOnTop,
    setActiveModal,
    setTheme,
    setDisguiseMode,
    toggleStealthMode,
    togglePanicMode,
    toggleAutoScroll,
    updateSettings,
    importLocalFile,
    refreshChapters,
    exportActiveBook,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      (a) =>
        a.label.toLowerCase().includes(q) || a.group.toLowerCase().includes(q),
    );
  }, [actions, query]);

  if (activeModal !== 'command') return null;

  const execute = (action?: PaletteAction) => {
    if (!action) return;
    setActiveModal(null);
    setQuery('');
    setSelectedIdx(0);
    action.run();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 flex items-start justify-center pt-14 px-4"
      onClick={() => setActiveModal(null)}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-lg border shadow-2xl overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-strong)',
          color: 'var(--fg-primary)',
        }}
      >
        <div
          className="px-3 py-2.5 border-b flex items-center gap-2"
          style={{ borderColor: 'var(--border)' }}
        >
          <Search className="w-4 h-4 opacity-70" />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIdx((i) => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIdx((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                execute(filtered[selectedIdx]);
              } else if (e.key === 'Escape') {
                setActiveModal(null);
              }
            }}
            placeholder="> 输入命令、主题名（如 IDEA / VS Code）、或操作..."
            className="w-full bg-transparent text-xs outline-none font-mono"
            style={{ color: 'var(--fg-primary)' }}
          />
          <Command className="w-3.5 h-3.5 opacity-40" />
        </div>

        <div className="max-h-80 overflow-y-auto py-1">
          {filtered.map((item, idx) => {
            const active = idx === selectedIdx;
            return (
              <button
                key={item.id}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => execute(item)}
                className="w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2"
                style={{
                  backgroundColor: active ? 'var(--accent-soft)' : undefined,
                  color: active ? 'var(--fg-primary)' : 'var(--fg-secondary)',
                }}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="text-[10px] font-mono px-1.5 py-0.5 rounded shrink-0"
                    style={{ backgroundColor: 'var(--bg-input)', color: 'var(--fg-muted)' }}
                  >
                    {item.group}
                  </span>
                  <span className="truncate">{item.label}</span>
                </div>
                {item.shortcut && (
                  <kbd
                    className="text-[10px] font-mono px-1.5 py-0.5 rounded border shrink-0"
                    style={{ borderColor: 'var(--border-strong)', color: 'var(--fg-muted)' }}
                  >
                    {item.shortcut}
                  </kbd>
                )}
              </button>
            );
          })}
          {filtered.length === 0 && (
            <div className="p-4 text-center text-xs" style={{ color: 'var(--fg-muted)' }}>
              没有匹配的命令
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
