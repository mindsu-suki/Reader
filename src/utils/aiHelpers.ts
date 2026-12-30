import type { AiProviderPreset, AppSettings } from '../types/reader';

export const AI_PROVIDER_PRESETS: AiProviderPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    defaultMemoryModel: 'deepseek-chat',
    note: '性价比高，适合长篇剧情记忆、摘要与问答。',
    requiresKey: true,
  },
  {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    defaultMemoryModel: 'Qwen/Qwen2.5-7B-Instruct',
    note: '主问答用 DeepSeek-V3，后台记忆默认走轻量 Qwen2.5-7B。',
    requiresKey: true,
  },
  {
    id: 'qwen',
    label: '通义千问 Qwen',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    defaultMemoryModel: 'qwen-turbo',
    note: '阿里云百炼 OpenAI 兼容接口，中文阅读理解稳定。',
    requiresKey: true,
  },
  {
    id: 'doubao',
    label: '火山豆包 Doubao',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModel: '',
    defaultMemoryModel: '',
    note: '填入推理接入点 ID（ep-xxx）或拉取可用模型后选择。',
    requiresKey: true,
  },
  {
    id: 'gemini',
    label: 'Gemini OpenAI兼容',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    defaultMemoryModel: 'gemini-2.5-flash',
    note: '响应快、上下文长，需要网络可达 Google 接口。',
    requiresKey: true,
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    defaultMemoryModel: 'gpt-4o-mini',
    note: '官方 OpenAI 接口，可按需搭配代理使用。',
    requiresKey: true,
  },
  {
    id: 'ollama',
    label: '本地 Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:7b',
    defaultMemoryModel: 'qwen2.5:7b',
    note: '本机离线运行，无需填写 API Key。',
    requiresKey: false,
  },
  {
    id: 'custom',
    label: '自定义网关',
    baseUrl: '',
    defaultModel: '',
    defaultMemoryModel: '',
    note: '兼容任何 OpenAI /v1 接口，填完后点「拉取模型列表」',
    requiresKey: true,
  },
];

function isValidOctet(part: string): boolean {
  if (!/^\d{1,3}$/.test(part)) return false;
  const n = Number(part);
  return n >= 0 && n <= 255;
}

function isPrivateIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4 || !parts.every(isValidOctet)) return false;
  const a = Number(parts[0]);
  const b = Number(parts[1]);
  const c = Number(parts[2]);
  const d = Number(parts[3]);
  if (a === 127) return true;
  if (a === 0 && b === 0 && c === 0 && d === 0) return true;
  if (a === 10) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function isPrivateIpv6(host: string): boolean {
  if (!host.includes(':')) return false;
  let working = host;
  const lastColon = working.lastIndexOf(':');
  const tail = working.slice(lastColon + 1);
  if (tail.includes('.')) {
    const octets = tail.split('.');
    if (octets.length !== 4 || !octets.every(isValidOctet)) return false;
    const hi = ((Number(octets[0]) << 8) | Number(octets[1])).toString(16);
    const lo = ((Number(octets[2]) << 8) | Number(octets[3])).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = working.split('::');
  if (halves.length > 2) return false;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 ? missing !== 0 : missing < 0) return false;

  const full =
    halves.length === 2
      ? [...left, ...Array<string>(missing).fill('0'), ...right]
      : left;
  if (full.length !== 8) return false;

  const segs: number[] = [];
  for (const part of full) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return false;
    segs.push(parseInt(part, 16));
  }

  const first7Zero =
    segs[0] === 0 &&
    segs[1] === 0 &&
    segs[2] === 0 &&
    segs[3] === 0 &&
    segs[4] === 0 &&
    segs[5] === 0 &&
    segs[6] === 0;
  if (first7Zero && (segs[7] === 0 || segs[7] === 1)) return true;

  if (
    segs[0] === 0 &&
    segs[1] === 0 &&
    segs[2] === 0 &&
    segs[3] === 0 &&
    segs[4] === 0 &&
    segs[5] === 0xffff
  ) {
    const a = (segs[6] >> 8) & 0xff;
    const b = segs[6] & 0xff;
    const c = (segs[7] >> 8) & 0xff;
    const d = segs[7] & 0xff;
    return isPrivateIpv4(`${a}.${b}.${c}.${d}`);
  }

  if ((segs[0] & 0xfe00) === 0xfc00) return true;
  if ((segs[0] & 0xffc0) === 0xfe80) return true;
  return false;
}

export function isLocalAiBaseUrl(raw: string): boolean {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return false;

  let candidate: string;
  if (trimmed.includes('://')) {
    candidate = trimmed;
  } else if (trimmed.startsWith('[')) {
    candidate = `http://${trimmed}`;
  } else {
    const pathIdx = trimmed.search(/[/?#]/);
    const authority = pathIdx === -1 ? trimmed : trimmed.slice(0, pathIdx);
    const rest = pathIdx === -1 ? '' : trimmed.slice(pathIdx);
    const atIdx = authority.lastIndexOf('@');
    const userInfo = atIdx === -1 ? '' : authority.slice(0, atIdx + 1);
    const hostPort = atIdx === -1 ? authority : authority.slice(atIdx + 1);
    const colonCount = (hostPort.match(/:/g) ?? []).length;
    candidate =
      !hostPort.startsWith('[') && colonCount >= 2
        ? `http://${userInfo}[${hostPort}]${rest}`
        : `http://${trimmed}`;
  }

  let hostname = '';
  try {
    hostname = new URL(candidate).hostname.toLowerCase();
  } catch {
    return false;
  }

  const normalized = hostname.replace(/^\[|\]$/g, '');
  if (!normalized) return false;
  if (normalized === 'localhost') return true;
  if (normalized.endsWith('.localhost') && normalized.length > 10) return true;
  if (normalized.endsWith('.local') && normalized.length > 6) return true;
  return isPrivateIpv4(normalized) || isPrivateIpv6(normalized);
}

export function isAiConfigured(
  settings: Pick<AppSettings, 'aiBaseUrl' | 'aiApiKey' | 'aiModel'>,
): boolean {
  const baseUrl = settings.aiBaseUrl.trim();
  const model = settings.aiModel.trim();
  if (!baseUrl || !model) return false;
  if (isLocalAiBaseUrl(baseUrl)) return true;
  return settings.aiApiKey.trim().length > 0;
}

export function resolveAiMemoryModel(
  settings: Pick<AppSettings, 'aiModel' | 'aiMemoryModel'>,
): string {
  return settings.aiMemoryModel.trim() || settings.aiModel.trim();
}

export function shouldTriggerAutoMemory(input: {
  enabled: boolean;
  configured: boolean;
  dwellMs: number;
  fromChapter: number;
  toChapter: number;
  alreadyMemorized: boolean;
  inFlight: boolean;
  minDwellMs?: number;
}): boolean {
  const minDwellMs = input.minDwellMs ?? 8000;
  return (
    input.enabled &&
    input.configured &&
    input.fromChapter >= 0 &&
    input.toChapter === input.fromChapter + 1 &&
    input.dwellMs >= minDwellMs &&
    !input.alreadyMemorized &&
    !input.inFlight
  );
}

export function formatTokenCount(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  const value = Math.floor(n);
  if (value < 1000) return String(value);
  if (value < 1_000_000) return `${(value / 1000).toFixed(1)}k`;
  return `${(value / 1_000_000).toFixed(1)}M`;
}

export function computeMemoryProgress(
  currentChapter: number,
  memorizedChapters: number[],
): {
  totalToDate: number;
  memorizedToDate: number;
  missingChapters: number[];
  pct: number;
} {
  if (!Number.isFinite(currentChapter) || currentChapter < 0) {
    return { totalToDate: 0, memorizedToDate: 0, missingChapters: [], pct: 0 };
  }
  const maxIdx = Math.floor(currentChapter);
  const totalToDate = maxIdx + 1;
  const memorizedSet = new Set(
    memorizedChapters.filter((i) => Number.isInteger(i) && i >= 0 && i <= maxIdx),
  );
  const missingChapters: number[] = [];
  for (let i = 0; i <= maxIdx; i++) {
    if (!memorizedSet.has(i)) missingChapters.push(i);
  }
  const memorizedToDate = memorizedSet.size;
  const pct = Math.round((memorizedToDate / totalToDate) * 100);
  return { totalToDate, memorizedToDate, missingChapters, pct };
}

export function isScrollNearBottom(
  metrics: { scrollTop: number; clientHeight: number; scrollHeight: number },
  thresholdPx = 48,
): boolean {
  const { scrollTop, clientHeight, scrollHeight } = metrics;
  if (
    !Number.isFinite(scrollTop) ||
    !Number.isFinite(clientHeight) ||
    !Number.isFinite(scrollHeight)
  ) {
    return true;
  }
  const distance = scrollHeight - scrollTop - clientHeight;
  return distance <= Math.max(0, thresholdPx);
}

function normalizeForCitationMatch(raw: string): string {
  return raw
    .replace(/^[….\s]+|[….\s]+$/g, '')
    .replace(/[\s\u00A0\u2000-\u200B\u3000\uFEFF]+/g, '')
    .toLowerCase();
}

/**
 * Locate paragraph indices in a chapter that best match an AI RAG citation snippet.
 * Handles multi-paragraph snippets, truncated `…` excerpts, and minor whitespace changes.
 */
export function findCitationMatchParagraphIndices(
  paragraphs: readonly string[],
  snippet: string,
): number[] {
  if (!paragraphs.length || !snippet.trim()) return [];

  const normParas = paragraphs.map((p) => normalizeForCitationMatch(p));
  const rawLines = snippet
    .split(/\r?\n+/)
    .map((line) => normalizeForCitationMatch(line))
    .filter((line) => line.length >= 4);

  const matched = new Set<number>();

  // Pass 1: Direct line containment between snippet lines and chapter paragraphs
  if (rawLines.length > 0) {
    for (let i = 0; i < normParas.length; i++) {
      const p = normParas[i];
      if (!p) continue;
      for (const line of rawLines) {
        if (line.length >= 6 && p.includes(line)) {
          matched.add(i);
          break;
        }
        if (p.length >= 8 && line.includes(p)) {
          matched.add(i);
          break;
        }
        // Handle truncated edge line (start or end of snippet sliced mid-sentence)
        if (line.length >= 16) {
          const head = line.slice(0, 14);
          const tail = line.slice(-14);
          if (p.includes(head) || p.includes(tail)) {
            matched.add(i);
            break;
          }
        }
      }
    }
  }
  if (matched.size > 0) {
    return Array.from(matched).sort((a, b) => a - b);
  }

  // Pass 2: Full normalized anchor probes
  const fullNorm = normalizeForCitationMatch(snippet);
  if (fullNorm.length < 4) return [];

  const anchors: string[] = [];
  if (fullNorm.length <= 24) {
    anchors.push(fullNorm);
  } else {
    const mid = Math.floor(fullNorm.length / 2) - 10;
    anchors.push(fullNorm.slice(0, 20));
    anchors.push(fullNorm.slice(Math.max(0, mid), Math.max(0, mid) + 20));
    anchors.push(fullNorm.slice(-20));
  }
  for (let i = 0; i < normParas.length; i++) {
    const p = normParas[i];
    if (!p) continue;
    if (anchors.some((a) => a.length >= 4 && p.includes(a))) {
      matched.add(i);
    }
  }
  if (matched.size > 0) {
    return Array.from(matched).sort((a, b) => a - b);
  }

  // Pass 3: 4-gram overlap best-paragraph fallback
  if (fullNorm.length >= 4) {
    const grams = new Set<string>();
    const step = fullNorm.length > 200 ? 4 : 2;
    for (let i = 0; i + 4 <= fullNorm.length; i += step) {
      grams.add(fullNorm.slice(i, i + 4));
    }
    let bestIdx = -1;
    let bestScore = 0;
    for (let i = 0; i < normParas.length; i++) {
      const p = normParas[i];
      if (p.length < 4) continue;
      let score = 0;
      for (const g of grams) {
        if (p.includes(g)) score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0 && bestScore >= 2) {
      return [bestIdx];
    }
  }

  return [];
}
