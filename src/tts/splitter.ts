export interface TtsSegment {
  /** Text sent to the TTS engine */
  text: string;
  /** Index of the (first) paragraph this segment starts in — used for highlight/follow */
  paraIndex: number;
  /** Stable per-plan segment id for role annotations (multi-role plans only). */
  id?: number;
  /** Multi-role segments classify themselves as narration or quoted dialogue. */
  kind?: 'narration' | 'dialogue';
  /** Last paragraph this segment covers when adjacent narration is merged. */
  endParaIndex?: number;
}

const SENTENCE_END = /[。！？!?；;…]+["”’』」）)]*/g;
const TRAILING_PUNCT = /[。！？!?；;…：:.]$/;

function clean(raw: string): string {
  return raw
    .replace(/[\u00a0\u3000\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Split one long paragraph at sentence boundaries into chunks <= max chars. */
function splitLong(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const sentences: string[] = [];
  let last = 0;
  for (const m of text.matchAll(SENTENCE_END)) {
    const end = (m.index ?? 0) + m[0].length;
    sentences.push(text.slice(last, end));
    last = end;
  }
  if (last < text.length) sentences.push(text.slice(last));

  const out: string[] = [];
  let cur = '';
  for (let s of sentences) {
    // A single "sentence" can still be huge (no punctuation) — hard-cut it.
    while (s.length > max) {
      if (cur) {
        out.push(cur);
        cur = '';
      }
      out.push(s.slice(0, max));
      s = s.slice(max);
    }
    if (cur.length + s.length > max) {
      if (cur) out.push(cur);
      cur = s;
    } else {
      cur += s;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Turn chapter paragraphs into TTS segments (~minChars..maxChars each).
 * Short paragraphs (e.g. dialogue lines) are merged to avoid many tiny requests.
 * `fromParagraph` lets playback start in the middle of a chapter.
 */
export function buildSegments(
  paragraphs: string[],
  opts: { title?: string; fromParagraph?: number; minChars?: number; maxChars?: number } = {},
): TtsSegment[] {
  const minChars = opts.minChars ?? 140;
  const maxChars = opts.maxChars ?? 280;
  const from = Math.max(0, opts.fromParagraph ?? 0);
  const bodySegments: TtsSegment[] = [];

  let buf = '';
  let bufPara = from;
  const flush = () => {
    if (buf.trim()) bodySegments.push({ text: buf.trim(), paraIndex: bufPara });
    buf = '';
  };

  for (let i = from; i < paragraphs.length; i++) {
    const text = clean(paragraphs[i] ?? '');
    if (!text || !/[\p{L}\p{N}]/u.test(text)) continue;
    for (const piece of splitLong(text, maxChars)) {
      if (!buf) bufPara = i;
      // Account for the single separating space so merged length never exceeds maxChars.
      if (buf && buf.length + 1 + piece.length > maxChars) flush();
      if (!buf) bufPara = i;
      buf += (buf ? ' ' : '') + piece;
      if (buf.length >= minChars) flush();
    }
  }
  flush();

  // Do not emit an orphan title segment when the chapter has no speakable body paragraphs.
  if (bodySegments.length === 0) return [];

  const title = opts.title ? clean(opts.title) : '';
  if (title && from === 0) {
    const titleText = TRAILING_PUNCT.test(title) ? title : `${title}。`;
    return [{ text: titleText, paraIndex: 0 }, ...bodySegments];
  }

  return bodySegments;
}

const QUOTE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['“', '”'],
  ['「', '」'],
  ['『', '』'],
  ['"', '"'],
];
const OPEN_TO_CLOSE = new Map<string, string>(QUOTE_PAIRS.map(([open, close]) => [open, close]));
const CLOSE_TO_OPEN = new Map<string, string>(QUOTE_PAIRS.map(([open, close]) => [close, open]));

interface RawRolePiece {
  text: string;
  paraIndex: number;
  kind: 'narration' | 'dialogue';
}

/**
 * Turn a chapter into role-ready segments without ever merging different speakers.
 *
 * - Dialogue inside “…” / 「…」 / 『…』 / "…" stays in its own segment(s).
 * - Multi-paragraph quotes keep the open-quote state across paragraph boundaries.
 * - Adjacent non-quoted narration runs are merged up to `maxChars` to limit requests.
 */
export function buildRoleSegments(
  paragraphs: string[],
  opts: { title?: string; fromParagraph?: number; maxChars?: number } = {},
): TtsSegment[] {
  const maxChars = opts.maxChars ?? 180;
  const from = Math.max(0, opts.fromParagraph ?? 0);
  const rawPieces: RawRolePiece[] = [];
  let openQuoteClose: string | null = null;

  const pushRaw = (text: string, paraIndex: number, kind: 'narration' | 'dialogue') => {
    const cleaned = clean(text);
    if (!cleaned || !/[\p{L}\p{N}]/u.test(cleaned)) return;
    for (const part of splitLong(cleaned, maxChars)) {
      if (part) rawPieces.push({ text: part, paraIndex, kind });
    }
  };

  // Always scan from paragraph 0 so segment ids are stable for the whole chapter
  // regardless of `fromParagraph` (lets per-chapter annotation caches key by id).
  for (let i = 0; i < paragraphs.length; i++) {
    const raw = paragraphs[i] ?? '';
    if (!raw.trim()) continue;

    let buf = '';
    let curKind: 'narration' | 'dialogue' = openQuoteClose ? 'dialogue' : 'narration';
    let curStart = i;
    const flushBuf = () => {
      if (buf.trim()) pushRaw(buf, curStart, curKind);
      buf = '';
    };

    let k = 0;
    while (k < raw.length) {
      const ch = raw[k];
      if (openQuoteClose) {
        if (ch === openQuoteClose) {
          buf += ch;
          k++;
          flushBuf();
          openQuoteClose = null;
          curKind = 'narration';
          curStart = i;
          continue;
        }
        buf += ch;
        k++;
        continue;
      }

      const close = OPEN_TO_CLOSE.get(ch);
      if (close) {
        flushBuf();
        curKind = 'dialogue';
        curStart = i;
        buf = ch;
        openQuoteClose = close;
        k++;
        continue;
      }

      if (CLOSE_TO_OPEN.has(ch)) {
        flushBuf();
        curKind = 'narration';
        curStart = i;
        buf = ch;
        k++;
        continue;
      }

      if (!buf) curStart = i;
      buf += ch;
      k++;
    }
    flushBuf();
  }

  const bodySegments: TtsSegment[] = [];
  let nextId = 1;
  const flushMerged = (buf: string, paraIndex: number, endParaIndex: number) => {
    if (!buf.trim()) return;
    bodySegments.push({
      id: nextId++,
      text: buf.trim(),
      paraIndex,
      endParaIndex,
      kind: 'narration',
    });
  };

  let narrationBuf = '';
  let narrationStart = from;
  let narrationEnd = from;
  for (const piece of rawPieces) {
    if (piece.kind === 'narration') {
      if (!narrationBuf) narrationStart = piece.paraIndex;
      if (
        narrationBuf &&
        narrationBuf.length + 1 + piece.text.length > maxChars
      ) {
        flushMerged(narrationBuf, narrationStart, narrationEnd);
        narrationBuf = '';
        narrationStart = piece.paraIndex;
      }
      narrationEnd = piece.paraIndex;
      narrationBuf += (narrationBuf ? ' ' : '') + piece.text;
      if (narrationBuf.length >= maxChars) {
        flushMerged(narrationBuf, narrationStart, narrationEnd);
        narrationBuf = '';
      }
      continue;
    }

    if (narrationBuf) {
      flushMerged(narrationBuf, narrationStart, narrationEnd);
      narrationBuf = '';
    }
    bodySegments.push({
      id: nextId++,
      text: piece.text,
      paraIndex: piece.paraIndex,
      endParaIndex: piece.paraIndex,
      kind: 'dialogue',
    });
  }
  if (narrationBuf) flushMerged(narrationBuf, narrationStart, narrationEnd);

  const visibleBody =
    from === 0
      ? bodySegments
      : bodySegments
          .filter((s) => (s.endParaIndex ?? s.paraIndex) >= from)
          .map((s) => ({
            ...s,
            paraIndex: Math.max(s.paraIndex, from),
          }));
  if (visibleBody.length === 0) return [];

  const title = opts.title ? clean(opts.title) : '';
  if (title && from === 0) {
    const titleText = TRAILING_PUNCT.test(title) ? title : `${title}。`;
    return [
      { id: 0, text: titleText, paraIndex: 0, endParaIndex: 0, kind: 'narration' },
      ...visibleBody,
    ];
  }

  return visibleBody;
}
