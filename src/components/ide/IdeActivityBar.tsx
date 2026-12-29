import React from 'react';
import {
  Bookmark,
  Database,
  Files,
  Globe,
  ListTree,
  Search,
  Settings,
  ShieldAlert,
  Wifi,
} from 'lucide-react';
import { SidebarTab, useReaderStore } from '../../store/useReaderStore';
import { getThemeById } from '../../themes/ideThemes';

export const IdeActivityBar: React.FC = () => {
  const {
    settings,
    sidebarTab,
    panicMode,
    setSidebarTab,
    setActiveModal,
    togglePanicMode,
  } = useReaderStore();

  const theme = getThemeById(settings.themeId);
  const isIdea = theme.family === 'idea';

  const navItems: { id: SidebarTab; label: string; icon: React.ReactNode }[] = [
    { id: 'books', label: '项目 / 书架 (Explorer)', icon: <Files className="w-[18px] h-[18px]" /> },
    { id: 'chapters', label: '大纲 / 目录 (Outline)', icon: <ListTree className="w-[18px] h-[18px]" /> },
    { id: 'bookmarks', label: '断点 / 书签 (Breakpoints)', icon: <Bookmark className="w-[18px] h-[18px]" /> },
    { id: 'search', label: '全书检索 (Search)', icon: <Search className="w-[18px] h-[18px]" /> },
  ];

  return (
    <aside
      className={`${isIdea ? 'w-10' : 'w-12'} shrink-0 flex flex-col justify-between items-center py-1.5 border-r select-none`}
      style={{
        backgroundColor: 'var(--bg-activity-bar)',
        borderColor: 'var(--border)',
      }}
    >
      <div className="flex flex-col items-center gap-1 w-full">
        {navItems.map((item) => {
          const active = settings.showSidebar && sidebarTab === item.id;
          return (
            <button
              key={item.id}
              onClick={() => setSidebarTab(item.id)}
              title={item.label}
              className="relative w-full h-10 flex items-center justify-center transition-colors hover:text-[var(--fg-primary)]"
              style={{
                color: active ? 'var(--fg-primary)' : 'var(--fg-muted)',
              }}
            >
              {active && !isIdea && (
                <span
                  className="absolute left-0 top-1 bottom-1 w-0.5 rounded-r"
                  style={{ backgroundColor: 'var(--accent)' }}
                />
              )}
              <span
                className={isIdea ? 'p-1.5 rounded-md' : 'p-1'}
                style={{
                  backgroundColor: active && isIdea ? 'var(--accent-soft)' : undefined,
                  color: active && isIdea ? 'var(--accent)' : undefined,
                }}
              >
                {item.icon}
              </span>
            </button>
          );
        })}

        <div className="w-5 h-px my-1.5" style={{ backgroundColor: 'var(--border-strong)' }} />

        <button
          onClick={() => setActiveModal('online')}
          title="在线搜书 / 笔趣阁 URL 直连"
          className="w-full h-10 flex items-center justify-center hover:text-[var(--fg-primary)] transition-colors"
          style={{ color: 'var(--fg-muted)' }}
        >
          <Globe className="w-[18px] h-[18px]" />
        </button>

        <button
          onClick={() => setActiveModal('sources')}
          title="书源管理与规则调试"
          className="w-full h-10 flex items-center justify-center hover:text-[var(--fg-primary)] transition-colors"
          style={{ color: 'var(--fg-muted)' }}
        >
          <Database className="w-[18px] h-[18px]" />
        </button>

        <button
          onClick={() => setActiveModal('legado')}
          title="局域网 Legado 开源阅读同步"
          className="w-full h-10 flex items-center justify-center hover:text-[var(--fg-primary)] transition-colors"
          style={{ color: 'var(--fg-muted)' }}
        >
          <Wifi className="w-[18px] h-[18px]" />
        </button>
      </div>

      <div className="flex flex-col items-center gap-1 w-full pb-1">
        <button
          onClick={() => togglePanicMode()}
          title="紧急伪代码屏 (Ctrl+Shift+X)"
          className="w-full h-9 flex items-center justify-center hover:text-[var(--fg-primary)] transition-colors"
          style={{ color: panicMode ? '#E06C75' : 'var(--fg-muted)' }}
        >
          <ShieldAlert className="w-[18px] h-[18px]" />
        </button>
        <button
          onClick={() => setActiveModal('settings')}
          title="设置与主题预设 (Ctrl+,)"
          className="w-full h-9 flex items-center justify-center hover:text-[var(--fg-primary)] transition-colors"
          style={{ color: 'var(--fg-muted)' }}
        >
          <Settings className="w-[18px] h-[18px]" />
        </button>
      </div>
    </aside>
  );
};
