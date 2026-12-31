import { isLocalAiBaseUrl } from './aiHelpers';

export type AiBaseUrlValidationResult =
  | { ok: true; value: string }
  | { ok: false; error: string };

/**
 * Mirrors Rust `normalize_ai_base_url` (src-tauri/src/ai/client.rs):
 * - Prepends `http://` for localhost / private / local hosts and `https://` for remote hosts when scheme is omitted.
 * - Only accepts http/https schemes; never prepends https:// onto `ftp://` or `file://` strings.
 * - Clears query/fragment and strips trailing `/chat/completions` or `/models` suffixes in a loop.
 */
export function normalizeAndValidateAiBaseUrl(raw: string): AiBaseUrlValidationResult {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) {
    return { ok: false, error: '接口地址不能为空' };
  }

  if (trimmed.includes('://')) {
    if (!/^https?:\/\//i.test(trimmed)) {
      return { ok: false, error: '仅支持 http:// 或 https:// 协议' };
    }
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:(?![0-9])/.test(trimmed)) {
    // Rejects scheme-without-slashes like `data:...` / `mailto:...` while allowing `localhost:11434`.
    return { ok: false, error: '仅支持 http:// 或 https:// 协议' };
  }

  const candidate = trimmed.includes('://')
    ? trimmed
    : `${isLocalAiBaseUrl(trimmed) ? 'http' : 'https'}://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return { ok: false, error: '接口地址格式无效，例如 https://api.openai.com/v1' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: '仅支持 http:// 或 https:// 协议' };
  }
  if (!parsed.hostname || /\s/.test(parsed.hostname) || !parsed.host) {
    return { ok: false, error: '接口地址缺少有效主机名' };
  }

  parsed.search = '';
  parsed.hash = '';

  let base = parsed.toString();
  for (;;) {
    while (base.endsWith('/')) {
      base = base.slice(0, -1);
    }
    const lower = base.toLowerCase();
    if (lower.endsWith('/chat/completions')) {
      base = base.slice(0, base.length - '/chat/completions'.length);
    } else if (lower.endsWith('/models')) {
      base = base.slice(0, base.length - '/models'.length);
    } else {
      break;
    }
  }
  while (base.endsWith('/')) {
    base = base.slice(0, -1);
  }

  try {
    const finalUrl = new URL(base);
    if ((finalUrl.protocol !== 'http:' && finalUrl.protocol !== 'https:') || !finalUrl.hostname) {
      return { ok: false, error: '接口地址格式无效，例如 https://api.openai.com/v1' };
    }
  } catch {
    return { ok: false, error: '接口地址格式无效，例如 https://api.openai.com/v1' };
  }

  return { ok: true, value: base };
}

/** Returns the real chat/completions request endpoint preview for a raw Base URL, or '' when invalid. */
export function buildAiEndpointPreview(raw: string): string {
  const res = normalizeAndValidateAiBaseUrl(raw);
  return res.ok ? `${res.value}/chat/completions` : '';
}
