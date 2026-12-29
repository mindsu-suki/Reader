export interface ParsedHotkey {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  key: string; // Canonical key name: A-Z, 0-9, F1-F24, Space, ArrowLeft, PageUp, [, ], etc.
}

const MODIFIER_KEYS = new Set([
  'Control',
  'Alt',
  'Shift',
  'Meta',
  'OS',
  'AltGraph',
]);

const CODE_TO_KEY: Record<string, string> = {
  Space: 'Space',
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  Escape: 'Escape',
  BracketLeft: '[',
  BracketRight: ']',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  Minus: '-',
  Equal: '=',
  Backquote: '`',
  Backslash: '\\',
};

const KEY_ALIASES: Record<string, string> = {
  ' ': 'Space',
  spacebar: 'Space',
  space: 'Space',
  esc: 'Escape',
  escape: 'Escape',
  del: 'Delete',
  delete: 'Delete',
  ins: 'Insert',
  insert: 'Insert',
  pgup: 'PageUp',
  pageup: 'PageUp',
  pgdn: 'PageDown',
  pagedown: 'PageDown',
  up: 'ArrowUp',
  arrowup: 'ArrowUp',
  down: 'ArrowDown',
  arrowdown: 'ArrowDown',
  left: 'ArrowLeft',
  arrowleft: 'ArrowLeft',
  right: 'ArrowRight',
  arrowright: 'ArrowRight',
  return: 'Enter',
  enter: 'Enter',
  tab: 'Tab',
  backspace: 'Backspace',
  home: 'Home',
  end: 'End',
  plus: '=',
  comma: ',',
  period: '.',
  bracketleft: '[',
  bracketright: ']',
  slash: '/',
  semicolon: ';',
  quote: "'",
  minus: '-',
  equal: '=',
  backquote: '`',
  backslash: '\\',
};

export function normalizeKeyToken(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^[a-zA-Z]$/.test(trimmed)) return trimmed.toUpperCase();
  if (/^[0-9]$/.test(trimmed)) return trimmed;
  if (/^[fF]([1-9]|1[0-9]|2[0-4])$/.test(trimmed)) return trimmed.toUpperCase();
  const alias = KEY_ALIASES[trimmed.toLowerCase()];
  if (alias) return alias;
  return trimmed;
}

export function parseHotkey(spec: string | null | undefined): ParsedHotkey | null {
  if (!spec) return null;
  const trimmed = spec.trim();
  if (!trimmed) return null;

  // Handle standalone '+' or combos ending with '+'
  const parts = trimmed
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length === 0) return null;

  let ctrl = false;
  let alt = false;
  let shift = false;
  let meta = false;
  let key = '';

  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === 'ctrl' || lower === 'control' || lower === 'cmdorctrl') {
      ctrl = true;
    } else if (lower === 'alt' || lower === 'option') {
      alt = true;
    } else if (lower === 'shift') {
      shift = true;
    } else if (lower === 'meta' || lower === 'super' || lower === 'win' || lower === 'cmd' || lower === 'command') {
      meta = true;
    } else {
      key = normalizeKeyToken(part);
    }
  }

  if (!key) return null;
  return { ctrl, alt, shift, meta, key };
}

export function formatCanonicalHotkey(parsed: ParsedHotkey): string {
  const parts: string[] = [];
  if (parsed.ctrl) parts.push('Ctrl');
  if (parsed.alt) parts.push('Alt');
  if (parsed.shift) parts.push('Shift');
  if (parsed.meta) parts.push('Super');
  parts.push(parsed.key);
  return parts.join('+');
}

export function normalizeHotkeyString(spec: string | null | undefined): string {
  const parsed = parseHotkey(spec);
  return parsed ? formatCanonicalHotkey(parsed) : '';
}

/**
 * Extract canonical main key from a KeyboardEvent.
 * Prefers physical `e.code` for letters/digits/F-keys so Chinese IME (`e.key === 'Process'`)
 * and CapsLock never break single-key shortcuts like W / S / F11.
 */
export function eventToCanonicalKey(e: Pick<KeyboardEvent, 'key' | 'code'>): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;

  const code = e.code || '';
  const letterMatch = /^Key([A-Z])$/.exec(code);
  if (letterMatch) return letterMatch[1];

  const digitMatch = /^Digit([0-9])$/.exec(code);
  if (digitMatch) return digitMatch[1];

  const fnMatch = /^F([1-9]|1[0-9]|2[0-4])$/.exec(code);
  if (fnMatch) return code;

  if (code && CODE_TO_KEY[code]) {
    return CODE_TO_KEY[code];
  }

  if (e.key === 'Process' || e.key === 'Unidentified' || e.key === 'Dead') {
    return null;
  }

  const normalized = normalizeKeyToken(e.key);
  return normalized || null;
}

/**
 * Convert a live KeyboardEvent into a canonical shortcut string (e.g. "W", "F11", "Alt+H", "Ctrl+Shift+P").
 * Returns null if only modifier keys were pressed.
 */
export function eventToHotkeyString(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>,
): string | null {
  const key = eventToCanonicalKey(e);
  if (!key) return null;
  return formatCanonicalHotkey({
    ctrl: Boolean(e.ctrlKey),
    alt: Boolean(e.altKey),
    shift: Boolean(e.shiftKey),
    meta: Boolean(e.metaKey),
    key,
  });
}

/**
 * Strict match check between a live KeyboardEvent and a saved hotkey string.
 */
export function matchesHotkey(
  e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>,
  spec: string | null | undefined,
): boolean {
  const parsed = parseHotkey(spec);
  if (!parsed) return false;
  if (
    Boolean(e.ctrlKey) !== parsed.ctrl ||
    Boolean(e.altKey) !== parsed.alt ||
    Boolean(e.shiftKey) !== parsed.shift ||
    Boolean(e.metaKey) !== parsed.meta
  ) {
    return false;
  }
  const eventKey = eventToCanonicalKey(e);
  if (!eventKey) return false;
  return eventKey.toLowerCase() === parsed.key.toLowerCase();
}

/**
 * Validate whether a shortcut string is safe to register as a system-wide global hotkey.
 * Requires at least one modifier (Ctrl/Alt/Shift/Super) OR a function key (F1-F24)
 * so normal typing in other apps (IDEA / VS Code) is never hijacked.
 */
export function isValidGlobalHotkey(spec: string): boolean {
  const parsed = parseHotkey(spec);
  if (!parsed) return false;
  const hasModifier = parsed.ctrl || parsed.alt || parsed.shift || parsed.meta;
  const isFunctionKey = /^F([1-9]|1[0-9]|2[0-4])$/i.test(parsed.key);
  return hasModifier || isFunctionKey;
}

/**
 * Friendly display label for menus & tooltips (e.g. "ArrowLeft" -> "←", "Alt+H" -> "Alt+H").
 */
export function formatHotkeyLabel(spec: string | null | undefined): string {
  const parsed = parseHotkey(spec);
  if (!parsed) return '未设置';

  const keyDisplayMap: Record<string, string> = {
    ArrowLeft: '←',
    ArrowRight: '→',
    ArrowUp: '↑',
    ArrowDown: '↓',
    PageUp: 'PgUp',
    PageDown: 'PgDn',
    Space: 'Space',
    Escape: 'Esc',
  };

  const parts: string[] = [];
  if (parsed.ctrl) parts.push('Ctrl');
  if (parsed.alt) parts.push('Alt');
  if (parsed.shift) parts.push('Shift');
  if (parsed.meta) parts.push('Win');
  parts.push(keyDisplayMap[parsed.key] ?? parsed.key);
  return parts.join('+');
}
