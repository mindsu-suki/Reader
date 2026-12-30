export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; text: string }
  | { type: 'code'; lang: string; code: string }
  | { type: 'hr' }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'paragraph'; text: string };

export type InlineNode =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'bold'; children: InlineNode[] }
  | { type: 'italic'; children: InlineNode[] }
  | { type: 'strike'; children: InlineNode[] }
  | { type: 'link'; text: string; url: string };

/**
 * Strip `<think>...</think>` blocks (case-insensitive, nested-safe) and any unclosed
 * trailing `<think>...` block so reasoning tokens do not flash raw tags while streaming.
 */
export function stripStreamingThinkTags(raw: string): string {
  if (!raw) return '';
  const lower = raw.toLowerCase();
  const openTag = '<think>';
  const closeTag = '</think>';
  let out = '';
  let i = 0;
  let depth = 0;
  let copyStart = 0;

  while (i < lower.length) {
    if (lower.startsWith(openTag, i)) {
      if (depth === 0) {
        out += raw.slice(copyStart, i);
      }
      depth += 1;
      i += openTag.length;
      continue;
    }
    if (depth > 0 && lower.startsWith(closeTag, i)) {
      depth -= 1;
      i += closeTag.length;
      if (depth === 0) {
        copyStart = i;
      }
      continue;
    }
    i += 1;
  }

  if (depth === 0) {
    out += raw.slice(copyStart);
  }
  return out.trim();
}

const FENCE_OPEN_RE = /^\s*```([^\s`]*)\s*$/;
const FENCE_CLOSE_RE = /^\s*```\s*$/;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*$/;
const HR_RE = /^\s*(?:---+|___+|\*\*\*+)\s*$/;
const BLOCKQUOTE_RE = /^\s*>\s?(.*)$/;
const UL_RE = /^\s*[-*+]\s+(.*)$/;
const OL_RE = /^\s*\d+[.)]\s+(.*)$/;
const TABLE_SEP_RE = /^\s*\|?(?:\s*:?-+:?\s*\|)+\s*(?::?-+:?\s*\|?)?\s*$/;

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableStart(lines: string[], idx: number): boolean {
  if (idx + 1 >= lines.length) return false;
  const header = lines[idx];
  const sep = lines[idx + 1];
  if (!header.includes('|')) return false;
  if (!TABLE_SEP_RE.test(sep)) return false;
  return splitTableRow(header).length >= 2;
}

function isBlockBoundary(lines: string[], idx: number): boolean {
  const line = lines[idx];
  if (line.trim() === '') return true;
  if (FENCE_OPEN_RE.test(line)) return true;
  if (HEADING_RE.test(line)) return true;
  if (HR_RE.test(line)) return true;
  if (BLOCKQUOTE_RE.test(line)) return true;
  if (UL_RE.test(line)) return true;
  if (OL_RE.test(line)) return true;
  if (isTableStart(lines, idx)) return true;
  return false;
}

export function parseMarkdownBlocks(src: string): MarkdownBlock[] {
  if (!src) return [];
  const lines = src.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim() === '') {
      i += 1;
      continue;
    }

    const fenceMatch = line.match(FENCE_OPEN_RE);
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !FENCE_CLOSE_RE.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length && FENCE_CLOSE_RE.test(lines[i])) {
        i += 1;
      }
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    const headingMatch = line.match(HEADING_RE);
    if (headingMatch) {
      const rawLevel = headingMatch[1].length;
      const level = Math.min(4, Math.max(1, rawLevel)) as 1 | 2 | 3 | 4;
      blocks.push({ type: 'heading', level, text: headingMatch[2] });
      i += 1;
      continue;
    }

    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' });
      i += 1;
      continue;
    }

    if (isTableStart(lines, i)) {
      const headers = splitTableRow(lines[i]);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
        const cells = splitTableRow(lines[i]);
        while (cells.length < headers.length) cells.push('');
        rows.push(cells.slice(0, headers.length));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    const quoteMatch = line.match(BLOCKQUOTE_RE);
    if (quoteMatch) {
      const qLines: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(BLOCKQUOTE_RE);
        if (!m) break;
        qLines.push(m[1]);
        i += 1;
      }
      blocks.push({ type: 'blockquote', lines: qLines });
      continue;
    }

    const ulMatch = line.match(UL_RE);
    if (ulMatch) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(UL_RE);
        if (!m) break;
        items.push(m[1]);
        i += 1;
      }
      blocks.push({ type: 'list', ordered: false, items });
      continue;
    }

    const olMatch = line.match(OL_RE);
    if (olMatch) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(OL_RE);
        if (!m) break;
        items.push(m[1]);
        i += 1;
      }
      blocks.push({ type: 'list', ordered: true, items });
      continue;
    }

    const paraLines: string[] = [line];
    i += 1;
    while (i < lines.length && !isBlockBoundary(lines, i)) {
      paraLines.push(lines[i]);
      i += 1;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

const SAFE_URL_RE = /^https?:\/\/\S+$/i;

function isSafeHttpUrl(raw: string): boolean {
  return SAFE_URL_RE.test(raw.trim());
}

function parseInlineInternal(text: string, depth: number): InlineNode[] {
  if (!text) return [];
  if (depth > 4) return [{ type: 'text', text }];

  const nodes: InlineNode[] = [];
  let buf = '';
  let i = 0;

  const flushText = () => {
    if (buf) {
      nodes.push({ type: 'text', text: buf });
      buf = '';
    }
  };

  while (i < text.length) {
    // Inline code: `code`
    if (text[i] === '`') {
      const close = text.indexOf('`', i + 1);
      if (close > i + 1) {
        flushText();
        nodes.push({ type: 'code', text: text.slice(i + 1, close) });
        i = close + 1;
        continue;
      }
    }

    // Link: [label](url) with balanced parenthesis support for URLs like alert(1) or wiki/Foo_(bar)
    if (text[i] === '[') {
      const closeBracket = text.indexOf(']', i + 1);
      if (closeBracket > i + 1 && text[closeBracket + 1] === '(') {
        let pDepth = 1;
        let p = closeBracket + 2;
        while (p < text.length && pDepth > 0) {
          if (text[p] === '(') pDepth += 1;
          else if (text[p] === ')') pDepth -= 1;
          if (pDepth > 0) p += 1;
        }
        if (pDepth === 0 && p > closeBracket + 2) {
          const label = text.slice(i + 1, closeBracket);
          const url = text.slice(closeBracket + 2, p).trim();
          flushText();
          if (isSafeHttpUrl(url)) {
            nodes.push({ type: 'link', text: label, url });
          } else {
            nodes.push({ type: 'text', text: text.slice(i, p + 1) });
          }
          i = p + 1;
          continue;
        }
      }
    }

    // Bold: **text** or __text__
    if (
      (text[i] === '*' && text[i + 1] === '*') ||
      (text[i] === '_' && text[i + 1] === '_')
    ) {
      const delim = text.slice(i, i + 2);
      const close = text.indexOf(delim, i + 2);
      if (close > i + 2) {
        flushText();
        nodes.push({
          type: 'bold',
          children: parseInlineInternal(text.slice(i + 2, close), depth + 1),
        });
        i = close + 2;
        continue;
      }
    }

    // Strikethrough: ~~text~~
    if (text[i] === '~' && text[i + 1] === '~') {
      const close = text.indexOf('~~', i + 2);
      if (close > i + 2) {
        flushText();
        nodes.push({
          type: 'strike',
          children: parseInlineInternal(text.slice(i + 2, close), depth + 1),
        });
        i = close + 2;
        continue;
      }
    }

    // Italic: *text* (avoid matching stray spaces or **)
    if (text[i] === '*' && text[i + 1] !== '*' && text[i + 1] !== ' ' && text[i + 1] !== undefined) {
      const close = text.indexOf('*', i + 1);
      if (close > i + 1 && text[close - 1] !== ' ') {
        flushText();
        nodes.push({
          type: 'italic',
          children: parseInlineInternal(text.slice(i + 1, close), depth + 1),
        });
        i = close + 1;
        continue;
      }
    }

    buf += text[i];
    i += 1;
  }

  flushText();
  return nodes;
}

export function parseInlineMarkdown(text: string): InlineNode[] {
  return parseInlineInternal(text, 0);
}
