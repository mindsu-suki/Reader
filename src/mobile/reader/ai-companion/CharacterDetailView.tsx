import React from 'react';
import type { MobileReadingTheme } from '../../mobileThemes';

export interface CharacterDetailViewProps {
  bookId: string;
  characterId: string;
  currentChapter: number;
  theme: MobileReadingTheme;
  onBack: () => void;
  onOpenCharacter: (characterId: string) => void;
  onOpenEvent: (eventId: string) => void;
  onOpenGraph: (centerCharacterId: string) => void;
  onDeepAnalyze: (prompt: string, opts: { focusCharacterId?: string; focusEventId?: string }) => void;
  onJumpToChapter: (chapterIndex: number) => void;
}

export const CharacterDetailView: React.FC<CharacterDetailViewProps> = () => null;
