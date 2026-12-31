import React, { useEffect, useRef, useState } from 'react';
import { BookUser, Sparkles, Volume2 } from 'lucide-react';
import { useReaderStore } from '../../store/useReaderStore';
import { isAiConfigured } from '../../utils/aiHelpers';
import { MobileSheet } from '../components/MobileSheet';
import type { MobileReadingTheme } from '../mobileThemes';
import { MobileTtsRolesView } from './MobileTtsRolesView';
import type { AiSheetTab } from './MobileAiSheet';
import {
  openCharacterBook,
  openAiCompanion,
  type OpenCharacterVoiceEditorDetail,
} from './ai-companion/companionNav';

export interface VoiceLibraryPanelProps {
  bookId: string | null;
  theme: MobileReadingTheme;
  onClose: () => void;
  backLabel?: string;
  focusRole?: OpenCharacterVoiceEditorDetail | null;
  isAiConfigured?: boolean;
  onOpenAiSettings?: () => void;
  onOpenCharacterBook?: (characterId?: string, characterName?: string) => void;
  onOpenAiCompanion?: (tab?: AiSheetTab) => void;
  showQuickNav?: boolean;
  onInnerBackRef?: React.MutableRefObject<(() => boolean) | null>;
  onDetailOpenChange?: (open: boolean) => void;
}

export const VoiceLibraryPanel: React.FC<VoiceLibraryPanelProps> = ({
  bookId,
  theme,
  onClose,
  backLabel = '返回',
  focusRole,
  isAiConfigured: isAiConfiguredProp,
  onOpenAiSettings,
  onOpenCharacterBook,
  onOpenAiCompanion,
  showQuickNav = true,
  onInnerBackRef,
  onDetailOpenChange,
}) => {
  const appSettings = useReaderStore((s) => s.settings);
  const [resolvedFocusRole, setResolvedFocusRole] = useState<OpenCharacterVoiceEditorDetail | null>(null);
  const rolesInnerBackRef = useRef<(() => boolean) | null>(null);
  const aiReady = isAiConfiguredProp ?? isAiConfigured(appSettings);

  useEffect(() => {
    if (!focusRole || (!focusRole.characterId && !focusRole.characterName)) {
      setResolvedFocusRole(null);
      return;
    }
    setResolvedFocusRole({
      characterId: focusRole.characterId,
      characterName: focusRole.characterName,
      seq: focusRole.seq ?? Date.now() + Math.random(),
    });
  }, [focusRole?.characterId, focusRole?.characterName, focusRole?.seq]);

  useEffect(() => {
    if (!onInnerBackRef) return;
    onInnerBackRef.current = () => {
      if (rolesInnerBackRef.current?.()) return true;
      return false;
    };
    return () => {
      onInnerBackRef.current = null;
    };
  }, [onInnerBackRef]);

  const handleOpenCharacterBook =
    onOpenCharacterBook ??
    ((characterId?: string, characterName?: string) => {
      openCharacterBook({ characterId, characterName });
    });

  return (
    <div className="h-full min-h-0 flex flex-col overflow-hidden" style={{ backgroundColor: theme.bg, color: theme.text }}>
      {showQuickNav && (
        <div
          className="shrink-0 px-3 py-2 border-b flex items-center gap-1.5 overflow-x-auto no-scrollbar"
          style={{ backgroundColor: theme.surface, borderColor: theme.border }}
        >
          <span
            className="h-8 px-3 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 text-white"
            style={{ backgroundColor: theme.accent }}
          >
            <Volume2 className="w-3.5 h-3.5" />
            <span>音色库</span>
          </span>
          <button
            type="button"
            onClick={() => handleOpenCharacterBook()}
            className="h-8 px-3 rounded-full text-xs font-medium inline-flex items-center gap-1.5 border shrink-0 active:opacity-75"
            style={{ borderColor: theme.border, color: theme.text, backgroundColor: theme.bg }}
          >
            <BookUser className="w-3.5 h-3.5" style={{ color: theme.accent }} />
            <span>人物志</span>
          </button>
          {onOpenAiCompanion ? (
            <button
              type="button"
              onClick={() => onOpenAiCompanion('ask')}
              className="h-8 px-3 rounded-full text-xs font-medium inline-flex items-center gap-1.5 border shrink-0 active:opacity-75"
              style={{ borderColor: theme.border, color: theme.text, backgroundColor: theme.bg }}
            >
              <Sparkles className="w-3.5 h-3.5" style={{ color: theme.accent }} />
              <span>AI 伴读</span>
            </button>
          ) : null}
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain no-scrollbar">
        <MobileTtsRolesView
          bookId={bookId}
          theme={theme}
          onBack={onClose}
          backLabel={backLabel}
          isAiConfigured={aiReady}
          onOpenAiSettings={onOpenAiSettings}
          focusRole={resolvedFocusRole}
          onOpenCharacterBook={handleOpenCharacterBook}
          onInnerBackRef={rolesInnerBackRef}
          onDetailOpenChange={onDetailOpenChange}
        />
      </div>
    </div>
  );
};

export interface VoiceLibrarySheetProps {
  open: boolean;
  onClose: () => void;
  theme: MobileReadingTheme;
  desktop?: boolean;
  bookId?: string | null;
  focusRole?: OpenCharacterVoiceEditorDetail | null;
  onOpenCharacterBook?: (characterId?: string, characterName?: string) => void;
  onOpenAiCompanion?: (tab?: AiSheetTab, characterId?: string) => void;
  onOpenAiSettings?: () => void;
  innerBackRef?: React.MutableRefObject<(() => boolean) | null>;
}

export const VoiceLibrarySheet: React.FC<VoiceLibrarySheetProps> = ({
  open,
  onClose,
  theme,
  desktop = false,
  bookId,
  focusRole,
  onOpenCharacterBook,
  onOpenAiCompanion,
  onOpenAiSettings,
  innerBackRef,
}) => {
  const activeBookIdFromStore = useReaderStore((s) => s.activeBookId);
  const activeBookId = bookId !== undefined ? bookId : activeBookIdFromStore;
  const detailBackRef = useRef<(() => boolean) | null>(null);

  useEffect(() => {
    if (!innerBackRef) return;
    innerBackRef.current = open ? () => detailBackRef.current?.() ?? false : null;
    return () => {
      innerBackRef.current = null;
    };
  }, [innerBackRef, open]);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (detailBackRef.current?.()) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open]);

  const handleOpenCharacterBook =
    onOpenCharacterBook ??
    ((characterId?: string, characterName?: string) => {
      openCharacterBook({ characterId, characterName });
    });

  const handleOpenAiCompanion =
    onOpenAiCompanion ??
    ((tab?: AiSheetTab) => {
      openAiCompanion({ tab: tab ?? 'ask' });
    });

  return (
    <MobileSheet
      open={open}
      onClose={onClose}
      title={desktop ? '音色库 · 角色配音' : undefined}
      centered={desktop}
      maxHeightClass={desktop ? 'max-h-[90dvh]' : 'max-h-[82dvh]'}
      dialogStyle={
        desktop ? { width: 'min(760px, 94vw)', height: 'min(86dvh, 900px)' } : undefined
      }
      surfaceBg={theme.surface}
      textColor={theme.text}
      borderColor={theme.border}
    >
      <div className={desktop ? 'h-full min-h-0' : 'h-[72dvh] max-h-[72dvh]'}>
        <VoiceLibraryPanel
          bookId={activeBookId}
          theme={theme}
          onClose={onClose}
          backLabel="关闭"
          focusRole={focusRole ?? null}
          onOpenAiSettings={onOpenAiSettings}
          onOpenCharacterBook={handleOpenCharacterBook}
          onOpenAiCompanion={handleOpenAiCompanion}
          showQuickNav
          onInnerBackRef={detailBackRef}
        />
      </div>
    </MobileSheet>
  );
};
