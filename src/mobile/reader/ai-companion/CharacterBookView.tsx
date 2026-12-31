import React from 'react';
import type { MobileReadingTheme } from '../../mobileThemes';

export interface CharacterBookViewProps {
  bookId: string;
  currentChapter: number;
  theme: MobileReadingTheme;
  onOpenCharacter: (characterId: string) => void;
  onOpenGraph: () => void;
  onOpenEvents: () => void;
  refreshToken?: number;
}

export const CharacterBookView: React.FC<CharacterBookViewProps> = () => null;
