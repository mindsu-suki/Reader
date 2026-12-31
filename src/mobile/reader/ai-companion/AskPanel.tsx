import React from 'react';
import type { MobileReadingTheme } from '../../mobileThemes';

export interface AskExternalPrompt {
  text: string;
  focusCharacterId?: string;
  focusEventId?: string;
  focusClueId?: string;
  deepMode?: boolean;
  seq: number;
}

export interface AskPanelProps {
  bookId: string;
  currentChapter: number;
  theme: MobileReadingTheme;
  onOpenAiSettings?: () => void;
  onJumpToChapter: (chapterIndex: number) => void;
  externalPrompt?: AskExternalPrompt | null;
  onConsumeExternalPrompt?: () => void;
}

export const AskPanel: React.FC<AskPanelProps> = () => null;
