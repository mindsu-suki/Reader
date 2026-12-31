import { describe, expect, test } from 'bun:test';
import {
  buildAiEndpointPreview,
  normalizeAndValidateAiBaseUrl,
} from '../src/utils/aiBaseUrlMobile';
import { computeBookProgressPct } from '../src/mobile/mobileThemes';

describe('aiBaseUrlMobile normalizeAndValidateAiBaseUrl', () => {
  test('normalizes https URLs, trailing slashes, query/hash and endpoint suffixes like Rust', () => {
    expect(normalizeAndValidateAiBaseUrl('  https://api.openai.com/v1/  ')).toEqual({
      ok: true,
      value: 'https://api.openai.com/v1',
    });
    expect(normalizeAndValidateAiBaseUrl('https://api.example.com/v1/chat/completions/')).toEqual({
      ok: true,
      value: 'https://api.example.com/v1',
    });
    expect(normalizeAndValidateAiBaseUrl('https://api.example.com/v1/models')).toEqual({
      ok: true,
      value: 'https://api.example.com/v1',
    });
    expect(normalizeAndValidateAiBaseUrl('https://api.example.com/v1/chat/completions/models/')).toEqual({
      ok: true,
      value: 'https://api.example.com/v1',
    });
    expect(normalizeAndValidateAiBaseUrl('https://api.openai.com/v1?foo=1#frag')).toEqual({
      ok: true,
      value: 'https://api.openai.com/v1',
    });
    expect(normalizeAndValidateAiBaseUrl('HTTP://EXAMPLE.COM/V1/')).toEqual({
      ok: true,
      value: 'http://example.com/V1',
    });
  });

  test('adds scheme for bare hosts, preferring http for localhost/private/LAN like Rust', () => {
    expect(normalizeAndValidateAiBaseUrl('api.example.com/v1/models')).toEqual({
      ok: true,
      value: 'https://api.example.com/v1',
    });
    expect(normalizeAndValidateAiBaseUrl('localhost:11434/v1/')).toEqual({
      ok: true,
      value: 'http://localhost:11434/v1',
    });
    expect(normalizeAndValidateAiBaseUrl('127.0.0.1:1234/v1/chat/completions')).toEqual({
      ok: true,
      value: 'http://127.0.0.1:1234/v1',
    });
    expect(normalizeAndValidateAiBaseUrl('192.168.1.20:8000/v1')).toEqual({
      ok: true,
      value: 'http://192.168.1.20:8000/v1',
    });
    expect(normalizeAndValidateAiBaseUrl('[::1]:11434/v1')).toEqual({
      ok: true,
      value: 'http://[::1]:11434/v1',
    });
    expect(normalizeAndValidateAiBaseUrl('mybox.local:8080/v1')).toEqual({
      ok: true,
      value: 'http://mybox.local:8080/v1',
    });
  });

  test('rejects non-http schemes, bare protocol headers, malformed URLs and blanks locally', () => {
    for (const bad of [
      '',
      '   ',
      'ftp://example.com/v1',
      'FTP://example.com/v1',
      'file:///etc/passwd',
      'http://',
      'https://',
      'http://?foo=1',
      'data:text/plain,hello',
      'mailto:a@b.com',
      'javascript:alert(1)',
      'http://exa mple.com/v1',
    ]) {
      const res = normalizeAndValidateAiBaseUrl(bad);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.length).toBeGreaterThan(0);
      }
    }
  });
});

describe('aiBaseUrlMobile buildAiEndpointPreview', () => {
  test('shows real /chat/completions endpoint without duplicate suffix or query pollution', () => {
    expect(buildAiEndpointPreview('https://api.deepseek.com/v1/chat/completions')).toBe(
      'https://api.deepseek.com/v1/chat/completions',
    );
    expect(buildAiEndpointPreview('https://api.deepseek.com/v1/models')).toBe(
      'https://api.deepseek.com/v1/chat/completions',
    );
    expect(buildAiEndpointPreview('https://api.openai.com/v1?foo=1')).toBe(
      'https://api.openai.com/v1/chat/completions',
    );
    expect(buildAiEndpointPreview('localhost:11434/v1/')).toBe(
      'http://localhost:11434/v1/chat/completions',
    );
    expect(buildAiEndpointPreview('ftp://example.com/v1')).toBe('');
    expect(buildAiEndpointPreview('http://')).toBe('');
  });
});

describe('BUG-014 computeBookProgressPct last chapter monotonicity', () => {
  test('last chapter page ratio increases monotonically without dropping from fake 100%', () => {
    let prev = 0;
    for (let i = 0; i <= 96; i += 1) {
      const ratio = i / 100; // 0..0.96 before near-end >=0.98 rounding
      const pct = computeBookProgressPct({ totalChapters: 3, currentChapter: 2, scrollRatio: ratio }).pct;
      expect(pct).toBeGreaterThanOrEqual(prev);
      prev = pct;
    }
    expect(computeBookProgressPct({ totalChapters: 3, currentChapter: 2, scrollRatio: 0 }).pct).toBe(67);
    expect(computeBookProgressPct({ totalChapters: 3, currentChapter: 2, scrollRatio: 0.2 }).pct).toBe(73);
  });
});
