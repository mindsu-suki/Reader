import React from 'react';
import type { MobileReadingTheme } from '../../mobileThemes';

export interface EventDetailViewProps {
  bookId: string;
  eventId: string;
  currentChapter: number;
  theme: MobileReadingTheme;
  onBack: () => void;
  onOpenCharacter: (characterId: string) => void;
  onDeepAnalyze: (prompt: string, opts: { focusEventId?: string }) => void;
  onJumpToChapter: (chapterIndex: number) => void;
}

export const EventDetailView: React.FC<EventDetailViewProps> = () => null;
