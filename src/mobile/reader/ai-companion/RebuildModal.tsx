import React from 'react';
import type { MobileReadingTheme } from '../../mobileThemes';

export interface RebuildModalProps {
  open: boolean;
  bookId: string;
  currentChapter: number;
  theme: MobileReadingTheme;
  onClose: () => void;
  onCompleted: () => void;
}

export const RebuildModal: React.FC<RebuildModalProps> = () => null;
