import React from 'react';
import type { MobileReadingTheme } from '../../mobileThemes';

export interface RelationshipGraphViewProps {
  bookId: string;
  currentChapter: number;
  theme: MobileReadingTheme;
  centerCharacterId?: string | null;
  onBack: () => void;
  onOpenCharacter: (characterId: string) => void;
  onDeepAnalyze?: (prompt: string, opts: { focusCharacterId?: string }) => void;
}

export const RelationshipGraphView: React.FC<RelationshipGraphViewProps> = () => null;
