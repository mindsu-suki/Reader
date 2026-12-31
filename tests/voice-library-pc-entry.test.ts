import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToString } from 'react-dom/server';
import React from 'react';
import {
  AI_PRIMARY_TAB_ITEMS,
  MobileAiSheet,
} from '../src/mobile/reader/MobileAiSheet';
import {
  VoiceLibraryPanel,
  VoiceLibrarySheet,
} from '../src/mobile/reader/VoiceLibrarySheet';
import {
  OPEN_AI_COMPANION_EVENT,
  OPEN_VOICE_LIBRARY_EVENT,
  VOICE_LIBRARY,
  openAiCompanion,
  openVoiceLibrary,
} from '../src/mobile/reader/ai-companion/companionNav';
import { buildRestoreActivePatch } from '../src/mobile/reader/ai-companion/CharacterDetailView';
import { MOBILE_READING_THEMES } from '../src/mobile/mobileThemes';

const ROOT = join(import.meta.dir, '..');
const NATIVE_DIALOG_RE = /(?:\bwindow\.)?\b(confirm|alert|prompt)\s*\(/;

function readSource(relPath: string): string {
  return readFileSync(join(ROOT, relPath), 'utf8');
}

function withMockWindow<T>(mockWindow: Record<string, unknown> | undefined, fn: () => T): T {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');
  try {
    if (mockWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: mockWindow,
      });
    }
    return fn();
  } finally {
    if (descriptor) {
      Object.defineProperty(globalThis, 'window', descriptor);
    } else {
      delete (globalThis as Record<string, unknown>).window;
    }
  }
}

describe('voice library & AI companion primary tabs', () => {
  test('MobileAiSheet PRIMARY_TABS includes voices (音色) alongside characters', () => {
    expect(AI_PRIMARY_TAB_ITEMS.map((t) => t.id)).toEqual([
      'ask',
      'characters',
      'voices',
      'memory',
      'tools',
    ]);
    expect(AI_PRIMARY_TAB_ITEMS.find((t) => t.id === 'voices')?.label).toBe('音色');

    const src = readSource('src/mobile/reader/MobileAiSheet.tsx');
    expect(src).toContain("{ id: 'voices', label: '音色', icon: Volume2 }");
    expect(src).toContain("voices: 'AI 伴读 · 音色'");
    expect(src).toContain('grid-cols-5');
    expect(src).toContain('desktop?: boolean');
    expect(src).toContain('centered={desktop}');
  });

  test('VoiceLibrarySheet & VoiceLibraryPanel render standalone entry reusing MobileTtsRolesView', () => {
    const src = readSource('src/mobile/reader/VoiceLibrarySheet.tsx');
    expect(src).toContain('MobileTtsRolesView');
    expect(src).toContain('export const VoiceLibraryPanel');
    expect(src).toContain('export const VoiceLibrarySheet');
    expect(src).toContain('desktop ?');

    const theme = MOBILE_READING_THEMES[0];
    const html = renderToString(
      React.createElement(VoiceLibrarySheet, {
        open: true,
        onClose: () => undefined,
        theme,
        desktop: true,
        bookId: null,
      }),
    );
    expect(html).toContain('音色库');
    expect(html).toContain('人物志');
    expect(html).toContain('请先打开一本书');

    const panelHtml = renderToString(
      React.createElement(VoiceLibraryPanel, {
        bookId: null,
        theme,
        onClose: () => undefined,
      }),
    );
    expect(panelHtml).toContain('音色库');
  });

  test('MobileAiSheet renders voices tab state without throwing when closed', () => {
    const html = renderToString(
      React.createElement(MobileAiSheet, {
        open: false,
        desktop: true,
        initialTab: 'voices',
        onClose: () => undefined,
        theme: MOBILE_READING_THEMES[4],
      }),
    );
    expect(html).toBe('');
  });
});

describe('mobile voice library entry points', () => {
  test('MobileReaderMenus exposes top-bar 音色 button and mounts VoiceLibrarySheet', () => {
    const src = readSource('src/mobile/reader/MobileReaderMenus.tsx');
    expect(src).toContain("'voices'");
    expect(src).toContain('aria-label="音色"');
    expect(src).toContain('title="音色库"');
    expect(src).toContain('<Volume2');
    expect(src).toContain('activeOverlay === \'voices\'');
    expect(src).toContain('OPEN_VOICE_LIBRARY_EVENT');
  });

  test('MobileReaderView & MobileTtsSheet handle voices overlay and cross-links', () => {
    const viewSrc = readSource('src/mobile/reader/MobileReaderView.tsx');
    expect(viewSrc).toContain("activeOverlay === 'voices'");
    expect(viewSrc).toContain('voicesBackDismissRef');
    expect(viewSrc).toContain('OPEN_AI_COMPANION_EVENT');

    const sheetSrc = readSource('src/mobile/reader/MobileTtsSheet.tsx');
    expect(sheetSrc).toContain('角色配音');
    expect(sheetSrc).toContain('人物志');
    expect(sheetSrc).toContain('openVoiceLibrary');
  });
});

describe('PC desktop AI companion & voice library entry points', () => {
  test('HoverToolbar has compact AI companion and voice library buttons', () => {
    const src = readSource('src/components/floating/HoverToolbar.tsx');
    expect(src).toContain('openAiCompanion');
    expect(src).toContain('openVoiceLibrary');
    expect(src).toContain('Sparkles');
    expect(src).toContain('Volume2');
    expect(src).toContain('title="AI 伴读"');
    expect(src).toContain('title="音色库"');
    expect(src).toContain('disabled={!activeBookId}');
  });

  test('ContextMenu has AI 伴读, 人物志, 音色库 items wired to companionNav events', () => {
    const src = readSource('src/components/floating/ContextMenu.tsx');
    expect(src).toContain('label="AI 伴读"');
    expect(src).toContain('label="人物志"');
    expect(src).toContain('label="音色库"');
    expect(src).toContain('openAiCompanion');
    expect(src).toContain('openCharacterBook');
    expect(src).toContain('openVoiceLibrary');
  });

  test('App.tsx mounts desktop MobileAiSheet and VoiceLibrarySheet and guards Escape from hiding window', () => {
    const src = readSource('src/App.tsx');
    expect(src).toContain('aiPanelOpen');
    expect(src).toContain('aiInitialTab');
    expect(src).toContain('aiInitialCharacterId');
    expect(src).toContain('voicePanelOpen');
    expect(src).toContain('voiceFocusRole');
    expect(src).toContain('<MobileAiSheet');
    expect(src).toContain('<VoiceLibrarySheet');
    expect(src).toContain('desktop={true}');
    expect(src).toContain('OPEN_CHARACTER_BOOK_EVENT');
    expect(src).toContain('OPEN_VOICE_LIBRARY_EVENT');
    expect(src).toContain('OPEN_AI_COMPANION_EVENT');
    expect(src).toContain('loadChapter(idx, false, 0)');
    expect(src).toMatch(/if \(voicePanelOpen \|\| aiPanelOpen\) \{[\s\S]*?return;\s*\}/);
  });
});

describe('companionNav voice library & AI events + archived restore patch', () => {
  test('openVoiceLibrary dispatches normalized CustomEvent on OPEN_VOICE_LIBRARY_EVENT', () => {
    const events: Event[] = [];
    withMockWindow({ dispatchEvent: (ev: Event) => { events.push(ev); return true; } }, () => {
      openVoiceLibrary({ characterId: '  char-9 ', characterName: ' 柳如烟 ' });
      openVoiceLibrary();
      expect(events).toHaveLength(2);
      expect(events[0].type).toBe(OPEN_VOICE_LIBRARY_EVENT);
      expect(OPEN_VOICE_LIBRARY_EVENT).toBe('reader-open-voice-library');
      expect(VOICE_LIBRARY).toBe('voice-library');
      const d0 = (events[0] as CustomEvent<{ characterId?: string; characterName?: string; seq?: number }>).detail;
      expect(d0.characterId).toBe('char-9');
      expect(d0.characterName).toBe('柳如烟');
      expect(typeof d0.seq).toBe('number');
      const d1 = (events[1] as CustomEvent<{ characterId?: string; seq?: number }>).detail;
      expect(d1.characterId).toBeUndefined();
      expect(typeof d1.seq).toBe('number');
      expect(d1.seq).not.toBe(d0.seq);
    });
  });

  test('openAiCompanion dispatches requested tab on OPEN_AI_COMPANION_EVENT and handles missing window', () => {
    const events: Event[] = [];
    withMockWindow({ dispatchEvent: (ev: Event) => { events.push(ev); return true; } }, () => {
      openAiCompanion({ tab: 'voices' });
      expect(events[0].type).toBe(OPEN_AI_COMPANION_EVENT);
      expect((events[0] as CustomEvent<{ tab?: string }>).detail.tab).toBe('voices');
      openAiCompanion();
      expect((events[1] as CustomEvent<{ tab?: string }>).detail.tab).toBeUndefined();
    });
    withMockWindow(undefined, () => {
      expect(() => openVoiceLibrary()).not.toThrow();
      expect(() => openAiCompanion()).not.toThrow();
    });
  });

  test('buildRestoreActivePatch promotes C-tier to B and locks tier with currentChapter', () => {
    expect(buildRestoreActivePatch({ tier: 'C' }, 42)).toEqual({
      archived: false,
      tier: 'B',
      tierLocked: true,
      currentChapter: 42,
    });
    expect(buildRestoreActivePatch({ tier: 'A' }, 12)).toEqual({
      archived: false,
      tier: 'A',
      tierLocked: true,
      currentChapter: 12,
    });

    const bookSrc = readSource('src/mobile/reader/ai-companion/CharacterBookView.tsx');
    expect(bookSrc).toContain("debouncedQuery ? 'all' : filter");
    expect(bookSrc).toContain('已归档 {countsView.archived} 位角色');
  });

  test('all touched UI files never use native confirm/alert/prompt', () => {
    const files = [
      'src/App.tsx',
      'src/components/floating/HoverToolbar.tsx',
      'src/components/floating/ContextMenu.tsx',
      'src/mobile/components/MobileSheet.tsx',
      'src/mobile/reader/VoiceLibrarySheet.tsx',
      'src/mobile/reader/MobileAiSheet.tsx',
      'src/mobile/reader/MobileReaderMenus.tsx',
      'src/mobile/reader/MobileReaderView.tsx',
      'src/mobile/reader/MobileTtsSheet.tsx',
      'src/mobile/reader/MobileTtsRolesView.tsx',
      'src/mobile/reader/ai-companion/CharacterBookView.tsx',
      'src/mobile/reader/ai-companion/CharacterDetailView.tsx',
      'src/mobile/reader/ai-companion/companionNav.ts',
    ];
    for (const rel of files) {
      expect(NATIVE_DIALOG_RE.test(readSource(rel))).toBe(false);
    }
  });
});
