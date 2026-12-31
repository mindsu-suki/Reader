import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.has(k) ? this.map.get(k)! : null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, String(v));
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
  clear(): void {
    this.map.clear();
  }
}

const storage = new MemoryStorage();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  writable: true,
  value: storage,
});
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  writable: true,
  value: {
    location: { search: '' },
    localStorage: storage,
    addEventListener() {},
    removeEventListener() {},
  },
});

const { normalizeLegadoUrl } = await import('../src/components/modals/LegadoModal');
const { dedupeOnlineSearchResults, normalizeBookUrlForDedup } = await import(
  '../src/components/modals/OnlineSearchModal'
);
const { computeContextMenuPosition, CONTEXT_MENU_WIDTH } = await import(
  '../src/components/floating/ContextMenu'
);
const { bookSourceDraftsEqual, validateBookSourceImportJson } = await import(
  '../src/components/modals/BookSourceModal'
);

const baseSource = {
  id: 's1',
  name: '测试源',
  host: 'https://example.com',
  group: '默认',
  enabled: true,
  searchUrl: 'https://example.com/s?q=%s',
  searchMethod: 'GET',
  searchParams: '',
  charset: 'utf-8',
  bookNameRule: '.name',
  bookUrlRule: '.url',
  bookAuthorRule: '.author',
  chapterPageRule: '',
  chapterTitleRule: '.list a',
  chapterUrlRule: '.list a::attr(href)',
  chapterNextUrlRule: '',
  contentRule: '#content',
  contentNextUrlRule: '',
  contentNextKeyword: '下一页',
  contentFilterRegex: '',
};

describe('BUG-052 Legado URL 规范化', () => {
  test('纯协议头返回 error 而不拼伪主机', () => {
    for (const raw of ['http://', 'https://', '  http://  ', 'HTTPS://']) {
      const res = normalizeLegadoUrl(raw);
      expect(res.url).toBeUndefined();
      expect(typeof res.error).toBe('string');
      expect(res.error!.length).toBeGreaterThan(0);
    }
  });

  test('裸 IP/端口与带尾斜杠地址规范化正确', () => {
    expect(normalizeLegadoUrl('10.1.2.3:1122/').url).toBe('http://10.1.2.3:1122');
    expect(normalizeLegadoUrl('http://192.168.1.100:1122/').url).toBe(
      'http://192.168.1.100:1122',
    );
    expect(normalizeLegadoUrl(' https://192.168.1.100:1122/legado/// ').url).toBe(
      'https://192.168.1.100:1122/legado',
    );
  });

  test('非 http(s) 协议与空串被拒绝', () => {
    expect(normalizeLegadoUrl('ftp://192.168.1.1:1122').error).toBeTruthy();
    expect(normalizeLegadoUrl('   ').error).toBeTruthy();
  });
});

describe('BUG-049/050 在线搜书结果去重', () => {
  test('按 trim 去尾斜杠规范化 bookUrl', () => {
    expect(normalizeBookUrlForDedup('  https://mirror.example.com/b/1/ ')).toBe(
      'https://mirror.example.com/b/1',
    );
  });

  test('相同 URL 保留首项，不同 URL 保留', () => {
    const items = [
      { sourceId: 'a', bookUrl: 'https://mirror.example.com/novel/777/', title: 'A' },
      { sourceId: 'b', bookUrl: 'https://mirror.example.com/novel/777', title: 'B' },
      { sourceId: 'c', bookUrl: 'https://other.example.com/novel/777/', title: 'C' },
    ];
    const deduped = dedupeOnlineSearchResults(items);
    expect(deduped).toHaveLength(2);
    expect(deduped[0].sourceId).toBe('a');
    expect(deduped[1].sourceId).toBe('c');
  });
});

describe('BUG-051 ContextMenu 边缘定位', () => {
  test('右下首次打开按最终菜单宽度 clamp，right/bottom 不越界', () => {
    const pos = { x: 550, y: 290 };
    const next = computeContextMenuPosition(pos, { width: 560, height: 300 }, CONTEXT_MENU_WIDTH, 520);
    expect(next.maxW).toBe(220);
    expect(next.left + next.maxW).toBeLessThanOrEqual(560 - 4);
    expect(next.left).toBe(560 - 4 - 220);
    expect(next.top + next.maxH).toBeLessThanOrEqual(300 - 4);
    expect(next.left).toBeGreaterThanOrEqual(4);
    expect(next.top).toBeGreaterThanOrEqual(4);
  });

  test('极小窗口下坐标不超出左/上边界', () => {
    const next = computeContextMenuPosition(
      { x: 195, y: 35 },
      { width: 200, height: 40 },
      CONTEXT_MENU_WIDTH,
      520,
    );
    expect(next.left).toBe(4);
    expect(next.top).toBe(4);
    expect(next.left + next.maxW).toBeLessThanOrEqual(196);
  });
});

describe('BUG-023/025 书源导入预校验与草稿比较', () => {
  test('允许单个非空 plain object 与非空对象数组', () => {
    expect(validateBookSourceImportJson(JSON.stringify(baseSource))).toEqual({ ok: true });
    expect(validateBookSourceImportJson(JSON.stringify([baseSource]))).toEqual({ ok: true });
    expect(validateBookSourceImportJson('  {"title":"旧源","host":"https://a.com"} ')).toEqual({
      ok: true,
    });
  });

  test('拒绝空对象/空数组/null/原始值/含非对象项数组与坏 JSON，并给出原因', () => {
    for (const raw of ['{}', '[]', 'null', '"abc"', '123', '[null]', `[${JSON.stringify(baseSource)}, 1]`, '{bad']) {
      const res = validateBookSourceImportJson(raw);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.length).toBeGreaterThan(0);
    }
  });

  test('草稿与保存基准比较识别字段变化', () => {
    const a = { ...baseSource };
    const b = { ...baseSource };
    expect(bookSourceDraftsEqual(a, b)).toBe(true);
    expect(bookSourceDraftsEqual({ ...a, name: '改名' }, b)).toBe(false);
    expect(bookSourceDraftsEqual(null, b)).toBe(false);
    expect(bookSourceDraftsEqual(null, null)).toBe(true);
  });
});

describe('铁律检查：独占文件无原生 confirm/alert/prompt', () => {
  test('不含 window.confirm / window.alert / window.prompt', () => {
    const files = [
      'src/App.tsx',
      'src/PanelApp.tsx',
      'src/components/modals/BookSourceModal.tsx',
      'src/components/modals/OnlineSearchModal.tsx',
      'src/components/modals/ShelfAndTocModal.tsx',
      'src/components/modals/LegadoModal.tsx',
      'src/components/floating/ContextMenu.tsx',
      'src/components/floating/ResizeHandles.tsx',
    ];
    for (const f of files) {
      const text = fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
      expect(text).not.toMatch(/window\.(confirm|alert|prompt)\s*\(/);
    }
  });
});
