import React from 'react';
import type { MobileReadingTheme } from '../../mobileThemes';

export interface ToolsPanelProps {
  bookId: string;
  currentChapter: number;
  theme: MobileReadingTheme;
  onOpenAiSettings?: () => void;
  onOpenRebuild: () => void;
  onOpenDeepAgent?: (prompt: string) => void;
}

export const ToolsPanel: React.FC<ToolsPanelProps> = () => null;
