import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

const SETTINGS_KEY = 'reader-v41-preview-settings';
const MEMORY_KEY = 'reader-v44-preview-ai-memory';
const USAGE_KEY = 'reader-v44-preview-ai-usage';
const CHUNK_SIZE = 512 * 1024;

class MemoryStorage {
  private data = new Map<string, string>();
  throwOnGet = false;
  throwOnSet = false;

  get length(): number {
    return this.data.size;
  }

  getItem(key: string): string | null {
    if (this.throwOnGet) throw new Error('storage get blocked');
    return this.data.has(key) ? this.data.get(key)! : null;
  }

  setItem(key: string, value: string): void {
    if (this.throwOnSet) throw new Error('storage quota exceeded');
    this.data.set(key, String(value));
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }

  clear(): void {
    this.data.clear();
  }

  key(index: number): string | null {
    return Array.from(this.data.keys())[index] ?? null;
  }
}

type InvokeHandler = (cmd: string, args?: unknown, options?: unknown) => Promise<unknown>;
let invokeHandler: InvokeHandler = async () => {
  throw new Error('unexpected invoke call');
};
const invokeCalls: Array<{ cmd: string; args?: unknown; options?: unknown }> = [];

const { api, DEFAULT_SETTINGS, uint8ToBase64, normalizePreviewBookMemory } = await import(
  '../src/services/api'
);

let storage: MemoryStorage;

beforeEach(() => {
  storage = new MemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    writable: true,
    configurable: true,
  });
  delete (globalThis as Record<string, unknown>).window;
  invokeCalls.length = 0;
  invokeHandler = async () => {
    throw new Error('unexpected invoke call');
  };
});

afterEach(() => {
  delete (globalThis as Record<string, unknown>).window;
});

function useTauriWindow(search: string): void {
  (globalThis as Record<string, unknown>).window = {
    __TAURI_INTERNALS__: {
      invoke: (cmd: string, args?: unknown, options?: unknown) => {
        invokeCalls.push({ cmd, args, options });
        return invokeHandler(cmd, args, options);
      },
    },
    location: { search },
  };
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function makePatternBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    bytes[i] = (i * 31 + (i >> 8) * 7) & 0xff;
  }
  return bytes;
}

describe('uint8ToBase64', () => {
  test('encodes large multi-subchunk buffers without stack overflow and handles empty input', () => {
    expect(uint8ToBase64(new Uint8Array(0))).toBe('');
    const bytes = makePatternBytes(1024 * 1024 + 137);
    const encoded = uint8ToBase64(bytes);
    const decoded = base64ToBytes(encoded);
    expect(decoded.length).toBe(bytes.length);
    expect(decoded).toEqual(bytes);
  });
});

describe('Preview settings localStorage robustness (BUG-056)', () => {
  test('falls back to defaults and demo book on corrupted JSON', async () => {
    storage.setItem(SETTINGS_KEY, '{corrupted-json');
    const boot = await api.bootstrap();
    expect(boot.settings).toEqual(DEFAULT_SETTINGS);
    expect(boot.books.length).toBe(1);
    expect(boot.books[0].id).toBe('demo-guide');
  });

  test('falls back to defaults for non-object JSON roots', async () => {
    for (const raw of ['null', '42', '"str"', 'true', '[{"fontSize":20}]']) {
      storage.setItem(SETTINGS_KEY, raw);
      const boot = await api.bootstrap();
      expect(boot.settings.fontSize).toBe(13);
      expect(Array.isArray(boot.settings.customCleanRules)).toBe(true);
    }
  });

  test('sanitizes malformed customCleanRules values into valid arrays', async () => {
    for (const badRules of [null, 'corrupted-not-array', 123, { pattern: 'x' }, [null, 'bad', {}]]) {
      storage.setItem(SETTINGS_KEY, JSON.stringify({ customCleanRules: badRules }));
      const boot = await api.bootstrap();
      expect(Array.isArray(boot.settings.customCleanRules)).toBe(true);
      expect(boot.settings.customCleanRules).toEqual([]);
    }

    storage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        customCleanRules: [
          null,
          { id: 'ok', name: 'ok', pattern: '广告', isRegex: false, enabled: true },
        ],
      }),
    );
    const boot = await api.bootstrap();
    expect(boot.settings.customCleanRules).toHaveLength(1);
    expect(boot.settings.customCleanRules[0].pattern).toBe('广告');
  });

  test('falls back and clamps fontSize according to Rust 10..28 rules', async () => {
    storage.setItem(SETTINGS_KEY, JSON.stringify({ fontSize: 'abc' }));
    expect((await api.bootstrap()).settings.fontSize).toBe(13);

    storage.setItem(SETTINGS_KEY, JSON.stringify({ fontSize: 500000 }));
    expect((await api.bootstrap()).settings.fontSize).toBe(28);

    storage.setItem(SETTINGS_KEY, JSON.stringify({ fontSize: 1 }));
    expect((await api.bootstrap()).settings.fontSize).toBe(10);
  });

  test('survives throwing localStorage get/set and persists valid settings safely', async () => {
    storage.throwOnGet = true;
    const boot = await api.bootstrap();
    expect(boot.settings.fontSize).toBe(DEFAULT_SETTINGS.fontSize);
    storage.throwOnGet = false;

    storage.throwOnSet = true;
    await expect(api.saveSettings({ ...DEFAULT_SETTINGS, fontSize: 18 })).resolves.toBeUndefined();
    storage.throwOnSet = false;

    await api.saveSettings({ ...DEFAULT_SETTINGS, fontSize: 18 });
    expect((await api.bootstrap()).settings.fontSize).toBe(18);
  });
});

describe('Preview AI localStorage robustness (BUG-057)', () => {
  test('aiGetUsage returns numeric structure for null, scalar, array and bad JSON roots', async () => {
    for (const raw of ['null', '42', '[]', '"text"', '{broken']) {
      storage.setItem(USAGE_KEY, raw);
      const usage = await api.aiGetUsage();
      expect(typeof usage.date).toBe('string');
      for (const key of [
        'todayCalls',
        'todayPromptTokens',
        'todayCompletionTokens',
        'totalCalls',
        'totalPromptTokens',
        'totalCompletionTokens',
      ] as const) {
        expect(typeof usage[key]).toBe('number');
        expect(Number.isFinite(usage[key])).toBe(true);
      }
    }
  });

  test('aiAskBook resolves and records usage even when usage storage holds "null"', async () => {
    storage.setItem(USAGE_KEY, 'null');
    const res = await api.aiAskBook('demo-guide', 1, '讲了什么？', []);
    expect(typeof res.answer).toBe('string');
    expect(res.usage.todayCalls).toBe(1);
    expect(res.usage.totalCalls).toBe(1);
  });

  test('single book chapters:null and bad collections do not break memory/AI APIs', async () => {
    storage.setItem(
      MEMORY_KEY,
      JSON.stringify({
        'demo-guide': {
          chapters: null,
          characters: 'bad',
          factions: null,
          clues: [],
        },
      }),
    );

    await expect(api.aiGetAllMemoryCounts()).resolves.toEqual({});
    const index = await api.aiGetBookMemoryIndex('demo-guide');
    expect(index.totalMemorized).toBe(0);
    expect(index.memorizedChapters).toEqual([]);

    const mem = await api.aiGetBookMemory('demo-guide');
    expect(mem.chapters).toEqual({});
    expect(mem.characters).toEqual([]);
    expect(mem.factions).toEqual([]);
    expect(mem.clues).toEqual([]);
    await expect(api.aiGetBookMemory('demo-guide', 2)).resolves.toBeDefined();

    const ask = await api.aiAskBook('demo-guide', 1, '问题', []);
    expect(ask.usedMemoryChapters).toBe(0);

    const sync = await api.aiSyncBookMemory('demo-guide', [0, 1]);
    expect(sync.syncedChapters).toEqual([0, 1]);
    expect(sync.index.totalMemorized).toBe(2);
  });

  test('isolates broken book entries so healthy books still contribute counts', async () => {
    storage.setItem(
      MEMORY_KEY,
      JSON.stringify({
        broken: null,
        alsoBroken: { chapters: null, characters: [null, 3], factions: 'x', clues: [null] },
        healthy: {
          chapters: {
            '0': { chapterIndex: 0, chapterTitle: '第1章', summary: 's', keyEvents: [] },
          },
          characters: [{ name: '甲', aliases: null, firstChapter: 0, lastChapter: 0 }],
        },
      }),
    );
    const counts = await api.aiGetAllMemoryCounts();
    expect(counts).toEqual({ healthy: 1 });

    const mem = await api.aiGetBookMemory('healthy', 5);
    expect(mem.characters[0].aliases).toEqual([]);
    expect(mem.chapters['0'].keyEvents).toEqual([]);
    expect(mem.chapters['0'].charactersMentioned).toEqual([]);
  });

  test('normalizes malformed cached chapter fields so summarize and recap do not throw', async () => {
    storage.setItem(
      MEMORY_KEY,
      JSON.stringify({
        'demo-guide': {
          chapters: {
            '0': { chapterIndex: 0, chapterTitle: 123, summary: null, keyEvents: null },
            '1': null,
            '2': { chapterTitle: '缺索引' },
          },
        },
      }),
    );
    const cached = await api.aiSummarizeChapter('demo-guide', 0);
    expect(cached.fromCache).toBe(true);
    expect(cached.keyEvents).toEqual([]);
    await expect(api.aiRecapRecent('demo-guide', 2, 3)).resolves.toBeDefined();
  });

  test('normalizePreviewBookMemory handles arbitrary roots and aliases normalization', () => {
    for (const raw of [null, 42, 'str', [], undefined]) {
      const mem = normalizePreviewBookMemory(raw, 'b1');
      expect(mem).toEqual({
        bookId: 'b1',
        updatedAt: '',
        chapters: {},
        characters: [],
        factions: [],
        clues: [],
      });
    }
    const normalized = normalizePreviewBookMemory(
      { characters: [{ name: 'A', aliases: ['x', 1, null, 'y'] }] },
      'b2',
    );
    expect(normalized.characters[0].aliases).toEqual(['x', 'y']);
  });

  test('non-plain memory roots safely return empty map results', async () => {
    for (const raw of ['null', '[]', '7', '"bad"']) {
      storage.setItem(MEMORY_KEY, raw);
      await expect(api.aiGetAllMemoryCounts()).resolves.toEqual({});
      await expect(api.aiGetBookMemory('demo-guide')).resolves.toBeDefined();
    }
  });
});

describe('Mobile chunked import and desktop raw path (BUG-008)', () => {
  test('mobile Tauri book import uses 512KB base64 chunks and finish_local_book_import', async () => {
    useTauriWindow('?mobile=1');
    const bytes = makePatternBytes(CHUNK_SIZE * 2 + 12345);
    const appended: Uint8Array[] = [];

    invokeHandler = async (cmd, args) => {
      if (cmd === 'begin_local_import') return 'u1234567890abcdef';
      if (cmd === 'append_local_import_chunk') {
        const a = args as { uploadId: string; chunkBase64: string };
        expect(a.uploadId).toBe('u1234567890abcdef');
        const decoded = base64ToBytes(a.chunkBase64);
        expect(decoded.length).toBeLessThanOrEqual(CHUNK_SIZE);
        appended.push(decoded);
        return appended.reduce((sum, part) => sum + part.length, 0);
      }
      if (cmd === 'finish_local_book_import') {
        expect(args).toEqual({ uploadId: 'u1234567890abcdef', filename: '测试 书.txt' });
        return { id: 'book-1', title: '测试 书' };
      }
      throw new Error(`unexpected cmd ${cmd}`);
    };

    const book = await api.importLocalBookBytes('测试 书.txt', bytes);
    expect(book.id).toBe('book-1');
    expect(invokeCalls.map((c) => c.cmd)).toEqual([
      'begin_local_import',
      'append_local_import_chunk',
      'append_local_import_chunk',
      'append_local_import_chunk',
      'finish_local_book_import',
    ]);
    expect(invokeCalls[0].args).toEqual({ kind: 'book' });
    expect(appended.length).toBe(3);
    const totalLen = appended.reduce((sum, part) => sum + part.length, 0);
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const part of appended) {
      merged.set(part, offset);
      offset += part.length;
    }
    expect(merged).toEqual(bytes);
  });

  test('mobile Tauri font import uses kind font and finish_custom_font_import', async () => {
    useTauriWindow('?mobile=1');
    const bytes = makePatternBytes(700000);
    let appendedBytes = 0;

    invokeHandler = async (cmd, args) => {
      if (cmd === 'begin_local_import') {
        expect(args).toEqual({ kind: 'font' });
        return 'ufont1234567890';
      }
      if (cmd === 'append_local_import_chunk') {
        const a = args as { uploadId: string; chunkBase64: string };
        expect(a.uploadId).toBe('ufont1234567890');
        appendedBytes += base64ToBytes(a.chunkBase64).length;
        return appendedBytes;
      }
      if (cmd === 'finish_custom_font_import') {
        expect(appendedBytes).toBe(bytes.length);
        expect(args).toEqual({ uploadId: 'ufont1234567890', filename: 'my font.woff2' });
        return { id: 'font-1', filename: 'my font.woff2' };
      }
      throw new Error(`unexpected cmd ${cmd}`);
    };

    const font = await api.importCustomFontBytes('my font.woff2', bytes);
    expect(font.id).toBe('font-1');
  });

  test('non-mobile Tauri keeps raw invoke path with x-file-name header', async () => {
    useTauriWindow('');
    const bytes = makePatternBytes(1024);
    invokeHandler = async (cmd, args, options) => {
      if (cmd === 'import_local_book_bytes') {
        expect(args).toBe(bytes);
        expect(options).toEqual({ headers: { 'x-file-name': encodeURIComponent('a b.txt') } });
        return { id: 'raw-book' };
      }
      if (cmd === 'import_custom_font_bytes') {
        expect(args).toBe(bytes);
        expect(options).toEqual({ headers: { 'x-file-name': encodeURIComponent('a b.ttf') } });
        return { id: 'raw-font' };
      }
      throw new Error(`unexpected cmd ${cmd}`);
    };

    const book = await api.importLocalBookBytes('a b.txt', bytes);
    const font = await api.importCustomFontBytes('a b.ttf', bytes);
    expect(book.id).toBe('raw-book');
    expect(font.id).toBe('raw-font');
  });

  test('preview non-Tauri import preserves original Chinese error messages', async () => {
    await expect(api.importLocalBookBytes('a.txt', new Uint8Array(1))).rejects.toThrow(
      '浏览器预览模式不支持导入本地文件，请在客户端使用。',
    );
    await expect(api.importCustomFontBytes('a.ttf', new Uint8Array(1))).rejects.toThrow(
      '浏览器预览模式不支持导入本地字体，请在客户端使用。',
    );
  });

  test('chunk append failure aborts upload and rethrows original error even if abort fails', async () => {
    useTauriWindow('?mobile=1');
    const bytes = makePatternBytes(CHUNK_SIZE + 10);
    let appendCount = 0;
    const aborted: unknown[] = [];

    invokeHandler = async (cmd, args) => {
      if (cmd === 'begin_local_import') return 'uabort123456789';
      if (cmd === 'append_local_import_chunk') {
        appendCount++;
        if (appendCount === 2) throw new Error('chunk 2 disk full');
        return CHUNK_SIZE;
      }
      if (cmd === 'abort_local_import') {
        aborted.push(args);
        throw new Error('abort itself failed');
      }
      throw new Error(`unexpected cmd ${cmd}`);
    };

    await expect(api.importLocalBookBytes('big.txt', bytes)).rejects.toThrow('chunk 2 disk full');
    expect(aborted).toEqual([{ uploadId: 'uabort123456789' }]);
    expect(invokeCalls.some((c) => c.cmd === 'finish_local_book_import')).toBe(false);
  });

  test('finish failure also triggers abort with original error preserved', async () => {
    useTauriWindow('?mobile=1');
    invokeHandler = async (cmd) => {
      if (cmd === 'begin_local_import') return 'ufinish12345678';
      if (cmd === 'append_local_import_chunk') return 4;
      if (cmd === 'finish_custom_font_import') throw new Error('bad font magic');
      if (cmd === 'abort_local_import') return undefined;
      throw new Error(`unexpected cmd ${cmd}`);
    };
    await expect(api.importCustomFontBytes('bad.ttf', new Uint8Array(4))).rejects.toThrow(
      'bad font magic',
    );
    const cmds = invokeCalls.map((c) => c.cmd);
    expect(cmds[cmds.length - 1]).toBe('abort_local_import');
    expect(invokeCalls[cmds.length - 1].args).toEqual({ uploadId: 'ufinish12345678' });
  });
});

describe('testBookSourceRule contentFilterRegex forwarding (BUG-024)', () => {
  test('passes camelCase contentFilterRegex string or null to Tauri invoke', async () => {
    useTauriWindow('');
    invokeHandler = async (cmd, args) => {
      expect(cmd).toBe('test_book_source_rule');
      return { ok: true, title: 't', itemsCount: 1, sampleItems: [], sampleText: '', args };
    };

    await api.testBookSourceRule({
      url: 'https://example.com/1.html',
      mode: 'content',
      rule: '#content',
      charset: 'utf-8',
      contentFilterRegex: '自定义推广XYZ',
    });
    expect(invokeCalls[0].args).toEqual({
      url: 'https://example.com/1.html',
      mode: 'content',
      rule: '#content',
      charset: 'utf-8',
      contentFilterRegex: '自定义推广XYZ',
    });

    await api.testBookSourceRule({
      url: 'https://example.com/1.html',
      mode: 'toc',
      rule: 'ol li a',
      charset: 'utf-8',
    });
    expect(invokeCalls[1].args).toEqual({
      url: 'https://example.com/1.html',
      mode: 'toc',
      rule: 'ol li a',
      charset: 'utf-8',
      contentFilterRegex: null,
    });
  });
});
