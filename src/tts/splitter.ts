export interface TtsSegment {
  /** Text sent to the TTS engine */
  text: string;
  /** Index of the (first) paragraph this segment starts in — used for highlight/follow */
  paraIndex: number;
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
