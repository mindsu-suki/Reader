import React from 'react';
import type { MobileReadingTheme } from '../../mobileThemes';

export interface MemoryOverviewPanelProps {
  bookId: string;
  currentChapter: number;
  theme: MobileReadingTheme;
  onOpenCharacter: (characterId: string) => void;
  onJumpToChapter: (chapterIndex: number) => void;
  onOpenEvents: () => void;
  onOpenRebuild: () => void;
  onOpenAiSettings?: () => void;
}

export const MemoryOverviewPanel: React.FC<MemoryOverviewPanelProps> = () => null;
