import React from 'react';
import type { MobileReadingTheme } from '../../mobileThemes';

export interface EventListViewProps {
  bookId: string;
  currentChapter: number;
  theme: MobileReadingTheme;
  initialCharacterId?: string | null;
  onBack?: () => void;
  onOpenEvent: (eventId: string) => void;
  onOpenCharacter: (characterId: string) => void;
}

export const EventListView: React.FC<EventListViewProps> = () => null;
