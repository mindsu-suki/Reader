import React from 'react';
import type { MobileReadingTheme } from '../../mobileThemes';

export interface CharacterVoiceCardProps {
  bookId: string;
  characterId?: string | null;
  characterName: string;
  voiceSummaryHint?: string | null;
  theme: MobileReadingTheme;
  onSaved?: () => void;
  onOpenFullEditor?: () => void;
  compact?: boolean;
}

export const CharacterVoiceCard: React.FC<CharacterVoiceCardProps> = () => null;
