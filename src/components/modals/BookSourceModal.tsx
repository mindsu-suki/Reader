import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Copy,
  Database,
  Download,
  FlaskConical,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap';
import { api } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';
import { BookSource, RuleTestPreview, SourceHealthResult } from '../../types/reader';

function createEmptySource(): BookSource {
  return {
    id: `custom-${Date.now()}`,
    name: '自定义笔趣阁书源',
    host: 'https://www.example.com',
    group: '自定义',
    enabled: true,
    searchUrl: 'https://www.example.com/s?q=%s',
    searchMethod: 'GET',
    searchParams: '',
    charset: 'utf-8',
    bookNameRule: '.bookbox h4 a',
    bookUrlRule: '.bookbox h4 a::attr(href)',
    bookAuthorRule: '.bookbox .author',
    chapterPageRule: '',
    chapterTitleRule: '.listmain dl dd a, #list dl dd a',
    chapterUrlRule: '.listmain dl dd a::attr(href), #list dl dd a::attr(href)',
    chapterNextUrlRule: '',
    contentRule: '#content, #chaptercontent, #booktxt',
    contentNextUrlRule: '',
    contentNextKeyword: '下一页',
    contentFilterRegex: '',
  };
}

const BOOK_SOURCE_COMPARE_KEYS: (keyof BookSource)[] = [
  'id',
  'name',
  'host',
  'group',
  'enabled',
  'searchUrl',
  'searchMethod',
  'searchParams',
  'charset',
  'bookNameRule',
  'bookUrlRule',
  'bookAuthorRule',
  'chapterPageRule',
  'chapterTitleRule',
  'chapterUrlRule',
  'chapterNextUrlRule',
  'chapterNextKeywordRule',
  'chapterNextKeyword',
  'contentRule',
  'contentNextUrlRule',
  'contentNextKeywordRule',
  'contentNextKeyword',
  'contentFilterRegex',
];

export function bookSourceDraftsEqual(a: BookSource | null, b: BookSource | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return BOOK_SOURCE_COMPARE_KEYS.every((key) => a[key] === b[key]);
}

function isNonEmptyPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  return Object.keys(value).length > 0;
}

export function validateBookSourceImportJson(
  raw: string,
): { ok: true } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: '请先粘贴书源 JSON 内容' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return {
      ok: false,
      error: `书源 JSON 格式无效：${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (Array.isArray(parsed)) {
    if (parsed.length === 0) return { ok: false, error: '书源 JSON 数组不能为空' };
    for (let i = 0; i < parsed.length; i++) {
      if (!isNonEmptyPlainObject(parsed[i])) {
        return { ok: false, error: `第 ${i + 1} 项不是有效的非空书源对象` };
      }
    }
    return { ok: true };
  }
  if (isNonEmptyPlainObject(parsed)) return { ok: true };
  return {
    ok: false,
    error: '书源 JSON 必须是非空书源对象（单个对象）或非空书源对象数组',
  };
}

function validateSourceDraft(d: BookSource): string | null {
  if (!d.name.trim()) return '书源名称不能为空';
  try {
    const h = new URL(d.host.trim());
    if (h.protocol !== 'http:' && h.protocol !== 'https:') {
      return '站点主域名 (Host) 必须以 http:// 或 https:// 开头';
    }
  } catch {
    return '站点主域名 (Host) 格式无效';
  }
  if (!d.searchUrl.trim()) return '搜索 URL 不能为空';
  try {
    const su = new URL(d.searchUrl.trim().replace('%s', 'test'));
    if (su.protocol !== 'http:' && su.protocol !== 'https:') {
      return '搜索 URL 必须以 http:// 或 https:// 开头';
    }
  } catch {
    return '搜索 URL 格式无效';
  }
  return null;
}

let activeDraftGuard: { isDirty: () => boolean; discard: () => void } | null = null;

export function hasUnsavedBookSourceDraft(): boolean {
  return activeDraftGuard?.isDirty() ?? false;
}

export function discardUnsavedBookSourceDraft(): void {
  activeDraftGuard?.discard();
}

export const BookSourceModal: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const {
    activeModal,
    sources,
    setActiveModal,
    setSources,
    importSources,
    notify,
  } = useReaderStore();

  const [selectedId, setSelectedId] = useState<string | null>(sources[0]?.id ?? null);
  const [draft, setDraft] = useState<BookSource | null>(sources[0] ? { ...sources[0] } : null);
  const [baseline, setBaseline] = useState<BookSource | null>(
    sources[0] ? { ...sources[0] } : null,
  );
  const dirty = !bookSourceDraftsEqual(draft, baseline);

  const [healthMap, setHealthMap] = useState<Record<string, SourceHealthResult>>({});
  const [checkingHealth, setCheckingHealth] = useState(false);

  const [showImport, setShowImport] = useState(false);
  const [importJson, setImportJson] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const [confirmResetPresets, setConfirmResetPresets] = useState(false);
  const [resettingPresets, setResettingPresets] = useState(false);
  const [pendingDiscard, setPendingDiscard] = useState<{
    label: string;
    action: () => void;
  } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(null);

  const [saving, setSaving] = useState(false);
  const [regexError, setRegexError] = useState<string | null>(null);
  const [regexChecking, setRegexChecking] = useState(false);

  // Built-in rule tester
  const [testUrl, setTestUrl] = useState('');
  const [testMode, setTestMode] = useState<'toc' | 'content'>('content');
  const [testing, setTesting] = useState(false);
  const [testPreview, setTestPreview] = useState<RuleTestPreview | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const testSeqRef = useRef(0);
  const regexSeqRef = useRef(0);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const discardDraftRef = useRef<() => void>(() => {});
  const lastTestDraftIdRef = useRef<string | null>(draft?.id ?? null);

  const dialogRef = useDialogFocusTrap<HTMLDivElement>(
    !embedded && activeModal === 'sources',
  );
  const contentFilterRegex = draft?.contentFilterRegex ?? '';

  const resetRuleTestState = () => {
    testSeqRef.current += 1;
    setTesting(false);
    setTestPreview(null);
    setTestError(null);
  };

  const applyCleanDraft = (next: BookSource | null) => {
    setSelectedId(next?.id ?? null);
    setDraft(next ? { ...next } : null);
    setBaseline(next ? { ...next } : null);
    dirtyRef.current = false;
  };

  const discardDraftEdits = () => {
    const currentSources = useReaderStore.getState().sources;
    const matched = selectedId
      ? currentSources.find((s) => s.id === selectedId)
      : undefined;
    applyCleanDraft(matched ?? currentSources[0] ?? null);
    resetRuleTestState();
  };
  discardDraftRef.current = discardDraftEdits;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      testSeqRef.current += 1;
      regexSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    const guard = {
      isDirty: () => dirtyRef.current,
      discard: () => discardDraftRef.current(),
    };
    activeDraftGuard = guard;
    return () => {
      if (activeDraftGuard === guard) activeDraftGuard = null;
    };
  }, []);

  // Keep clean draft aligned with external updates (reset/import/sync)
  useEffect(() => {
    if (dirty) return;
    if (sources.length === 0) {
      if (draft !== null || baseline !== null) applyCleanDraft(null);
      return;
    }
    const matched = selectedId ? sources.find((s) => s.id === selectedId) : undefined;
    const next = matched ?? sources[0];
    if (
      selectedId !== next.id ||
      !bookSourceDraftsEqual(draft, next) ||
      !bookSourceDraftsEqual(baseline, next)
    ) {
      applyCleanDraft(next);
    }
  }, [sources, selectedId, dirty]);

  // Switching the edited source id (including external sync) invalidates rule test results
  useEffect(() => {
    const id = draft?.id ?? null;
    if (lastTestDraftIdRef.current !== id) {
      lastTestDraftIdRef.current = id;
      resetRuleTestState();
    }
  }, [draft?.id]);

  // Rust regex engine validation via IPC, debounced and sequence-guarded
  useEffect(() => {
    const seq = ++regexSeqRef.current;
    if (!contentFilterRegex.trim()) {
      setRegexError(null);
      setRegexChecking(false);
      return;
    }
    setRegexChecking(true);
    const timer = setTimeout(() => {
      void api
        .validateRegexPattern(contentFilterRegex)
        .then((err) => {
          if (!mountedRef.current || seq !== regexSeqRef.current) return;
          setRegexError(err);
          setRegexChecking(false);
        })
        .catch((err) => {
          if (!mountedRef.current || seq !== regexSeqRef.current) return;
          setRegexError(String(err));
          setRegexChecking(false);
        });
    }, 200);
    return () => clearTimeout(timer);
  }, [contentFilterRegex]);

  if (!embedded && activeModal !== 'sources') return null;

  const requestDiscardIfDirty = (label: string, action: () => void) => {
    if (!dirtyRef.current) {
      action();
      return;
    }
    setConfirmResetPresets(false);
    setPendingDelete(null);
    setPendingDiscard({ label, action });
  };

  const handleRequestClose = () => {
    requestDiscardIfDirty('关闭书源管理', () => setActiveModal(null));
  };

  const selectSource = (s: BookSource) => {
    if (s.id === selectedId) return;
    requestDiscardIfDirty('切换书源', () => {
      applyCleanDraft(s);
      resetRuleTestState();
    });
  };

  const handleSaveDraft = async () => {
    if (!draft || saving) return;
    const err = validateSourceDraft(draft);
    if (err) {
      notify(err, 'error');
      return;
    }
    setSaving(true);
    try {
      const regexErr = await api.validateRegexPattern(draft.contentFilterRegex);
      if (!mountedRef.current) return;
      if (regexErr) {
        setRegexError(regexErr);
        notify(`正文广告过滤正则无效: ${regexErr}`, 'error');
        return;
      }
      setRegexError(null);
      const cleanedDraft: BookSource = {
        ...draft,
        name: draft.name.trim(),
        host: draft.host.trim().replace(/\/+$/, ''),
        searchUrl: draft.searchUrl.trim(),
        contentFilterRegex: draft.contentFilterRegex.trim(),
      };
      const exists = sources.some((s) => s.id === cleanedDraft.id);
      const next = exists
        ? sources.map((s) => (s.id === cleanedDraft.id ? cleanedDraft : s))
        : [cleanedDraft, ...sources];
      const ok = await setSources(next);
      if (!mountedRef.current) return;
      if (ok) {
        applyCleanDraft(cleanedDraft);
        notify(`已保存书源：${cleanedDraft.name}`, 'success');
      }
    } catch (saveErr) {
      if (mountedRef.current) notify(`保存书源失败: ${String(saveErr)}`, 'error');
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    const next = sources.filter((s) => s.id !== id);
    const ok = await setSources(next);
    if (!mountedRef.current || !ok) return;
    if (selectedId === id) {
      applyCleanDraft(next[0] ?? null);
      resetRuleTestState();
    }
    notify('已删除书源', 'info');
  };

  const handleRequestDelete = (s: BookSource) => {
    if (dirtyRef.current && s.id === selectedId) {
      requestDiscardIfDirty('删除书源', () => {
        void handleDelete(s.id);
      });
      return;
    }
    setConfirmResetPresets(false);
    setPendingDiscard(null);
    setPendingDelete({ id: s.id, name: s.name });
  };

  const handleNewSource = () => {
    requestDiscardIfDirty('新建书源', () => {
      applyCleanDraft(createEmptySource());
      resetRuleTestState();
    });
  };

  const handleDuplicate = () => {
    if (!draft) return;
    requestDiscardIfDirty('复制书源', () => {
      const copy: BookSource = {
        ...draft,
        id: `custom-${Date.now()}`,
        name: `${draft.name} (副本)`,
        group: '自定义',
      };
      applyCleanDraft(copy);
      resetRuleTestState();
    });
  };

  const performResetPresets = async () => {
    if (resettingPresets) return;
    setResettingPresets(true);
    try {
      // Call IPC directly: store.resetSources swallows failures. Only touch draft after success.
      const fresh = await api.resetPresetSources();
      if (!mountedRef.current) return;
      useReaderStore.setState({ sources: fresh });
      applyCleanDraft(fresh[0] ?? null);
      resetRuleTestState();
      setConfirmResetPresets(false);
      notify(`已恢复 ${fresh.length} 套预设书源`, 'success');
    } catch (err) {
      if (!mountedRef.current) return;
      // Keep original draft and dirty flag untouched on failure
      notify(`重置书源失败: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      if (mountedRef.current) setResettingPresets(false);
    }
  };

  const handleHealthCheck = async () => {
    if (dirty) {
      notify('检测到未保存修改，测速将针对已保存的书源配置执行', 'info');
    }
    setCheckingHealth(true);
    try {
      const results = await api.checkAllSourcesHealth();
      if (!mountedRef.current) return;
      const map: Record<string, SourceHealthResult> = {};
      for (const r of results) map[r.sourceId] = r;
      setHealthMap(map);
      const okCount = results.filter((r) => r.ok).length;
      notify(`测速完成：${okCount}/${results.length} 个书源可连通`, okCount > 0 ? 'success' : 'error');
    } catch (err) {
      if (!mountedRef.current) return;
      notify(`测速失败: ${String(err)}`, 'error');
    } finally {
      if (mountedRef.current) setCheckingHealth(false);
    }
  };

  const runImport = async () => {
    if (importing) return;
    const check = validateBookSourceImportJson(importJson);
    if (!check.ok) {
      setImportError(check.error);
      notify(check.error, 'error');
      return;
    }
    setImporting(true);
    setImportError(null);
    try {
      await importSources(importJson);
      if (!mountedRef.current) return;
      const latest = useReaderStore.getState().sources;
      setShowImport(false);
      setImportJson('');
      setImportError(null);
      applyCleanDraft(latest[0] ?? null);
      resetRuleTestState();
    } catch (err) {
      if (!mountedRef.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      setImportError(msg);
      notify(`导入失败: ${msg}`, 'error');
    } finally {
      if (mountedRef.current) setImporting(false);
    }
  };

  const handleImportSubmit = () => {
    const check = validateBookSourceImportJson(importJson);
    if (!check.ok) {
      setImportError(check.error);
      notify(check.error, 'error');
      return;
    }
    if (dirtyRef.current) {
      requestDiscardIfDirty('导入并覆盖当前书源草稿', () => {
        void runImport();
      });
      return;
    }
    void runImport();
  };

  const handleExportCopy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(sources, null, 2));
      notify('已复制全部书源 JSON 到剪贴板', 'success');
    } catch (err) {
      notify(`复制失败: ${String(err)}`, 'error');
    }
  };

  const handleRunTest = async () => {
    if (!draft || testing) return;
    const rawUrl = testUrl.trim();
    if (!rawUrl) {
      setTestError(null);
      setTestPreview({
        ok: false,
        title: '参数缺失',
        itemsCount: 0,
        sampleItems: [],
        sampleText: '',
        error: '请输入待测试的目标网页 URL（http:// 或 https://）',
      });
      return;
    }
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('仅支持 http:// 或 https:// 链接');
      }
    } catch {
      setTestError(null);
      setTestPreview({
        ok: false,
        title: 'URL 格式无效',
        itemsCount: 0,
        sampleItems: [],
        sampleText: '',
        error: '请输入合法的 http:// 或 https:// 目标网页 URL',
      });
      return;
    }

    const seq = ++testSeqRef.current;
    setTesting(true);
    setTestPreview(null);
    setTestError(null);
    try {
      const rule = testMode === 'toc' ? draft.chapterTitleRule : draft.contentRule;
      const preview = await api.testBookSourceRule({
        url: rawUrl,
        mode: testMode,
        rule,
        charset: draft.charset,
        contentFilterRegex: draft.contentFilterRegex,
      });
      if (!mountedRef.current || seq !== testSeqRef.current) return;
      setTestPreview(preview);
    } catch (err) {
      if (!mountedRef.current || seq !== testSeqRef.current) return;
      setTestError(String(err instanceof Error ? err.message : err));
    } finally {
      if (mountedRef.current && seq === testSeqRef.current) {
        setTesting(false);
      }
    }
  };

  const updateDraftField = <K extends keyof BookSource>(key: K, val: BookSource[K]) => {
    if (!draft) return;
    setDraft({ ...draft, [key]: val });
  };

  const body = (
    <div
      ref={embedded ? undefined : dialogRef}
      tabIndex={embedded ? undefined : -1}
      onClick={(e) => e.stopPropagation()}
      className={
        embedded
          ? 'w-full h-full flex flex-col overflow-hidden text-xs'
          : 'w-full max-w-5xl h-full sm:h-[84vh] flex flex-col sm:rounded-lg border shadow-2xl overflow-hidden text-xs'
      }
      role={embedded ? undefined : 'dialog'}
      aria-modal={embedded ? undefined : true}
      aria-label={embedded ? undefined : '书源管理'}
      style={{
        backgroundColor: 'var(--bg-elevated)',
        borderColor: 'var(--border-strong)',
        color: 'var(--fg-primary)',
      }}
    >
      {/* Header toolbar */}
      <div
        className="px-3 sm:px-4 py-2.5 border-b flex flex-wrap items-center justify-between gap-2 shrink-0"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <Database className="w-4 h-4 shrink-0" style={{ color: 'var(--accent)' }} />
          <span className="font-semibold text-sm truncate">书源管理 & 规则调试器</span>
          <span className="text-[11px] hidden sm:inline" style={{ color: 'var(--fg-muted)' }}>
            兼容 CSS 与原版 bs.json XPath
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            onClick={() => void handleHealthCheck()}
            disabled={checkingHealth}
            className="px-2.5 py-1 rounded border hover:bg-[var(--bg-hover)] disabled:opacity-50 flex items-center gap-1"
            style={{ borderColor: 'var(--border-strong)' }}
          >
            {checkingHealth ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Activity className="w-3.5 h-3.5" style={{ color: '#57965C' }} />
            )}
            <span>批量测速</span>
          </button>
          <button
            onClick={() => setShowImport((v) => !v)}
            className="px-2.5 py-1 rounded border hover:bg-[var(--bg-hover)] flex items-center gap-1"
            style={{ borderColor: 'var(--border-strong)' }}
          >
            <Upload className="w-3.5 h-3.5" />
            <span>导入 JSON</span>
          </button>
          <button
            onClick={() => void handleExportCopy()}
            className="px-2.5 py-1 rounded border hover:bg-[var(--bg-hover)] flex items-center gap-1"
            style={{ borderColor: 'var(--border-strong)' }}
          >
            <Download className="w-3.5 h-3.5" />
            <span>复制导出</span>
          </button>
          <button
            onClick={() => {
              setPendingDiscard(null);
              setConfirmResetPresets(true);
            }}
            className="px-2.5 py-1 rounded border hover:bg-[var(--bg-hover)] flex items-center gap-1"
            style={{ borderColor: 'var(--border-strong)' }}
            title="恢复默认笔趣阁等预设书源"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>重置预设</span>
          </button>
          {!embedded && (
            <button
              onClick={handleRequestClose}
              aria-label="关闭"
              title="关闭"
              className="p-1 rounded hover:bg-[var(--bg-hover)] ml-1"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {pendingDiscard && (
        <div className="px-3 py-2 border-b flex flex-wrap items-center justify-between gap-2 shrink-0 bg-amber-500/15 border-amber-500/40">
          <span>当前书源有未保存修改，{pendingDiscard.label}将放弃这些修改。</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const action = pendingDiscard.action;
                setPendingDiscard(null);
                discardDraftEdits();
                action();
              }}
              className="px-2.5 py-1 rounded bg-red-500/20 text-[var(--fg-primary)] hover:bg-red-500/40"
            >
              放弃修改并继续
            </button>
            <button
              type="button"
              onClick={() => setPendingDiscard(null)}
              className="px-2.5 py-1 rounded border hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-strong)' }}
            >
              继续编辑
            </button>
          </div>
        </div>
      )}

      {pendingDelete && (
        <div className="px-3 py-2 border-b flex flex-wrap items-center justify-between gap-2 shrink-0 bg-amber-500/15 border-amber-500/40">
          <span>确定删除书源「{pendingDelete.name}」吗？此操作不可撤销。</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const target = pendingDelete;
                setPendingDelete(null);
                void handleDelete(target.id);
              }}
              className="px-2.5 py-1 rounded bg-red-500/20 text-[var(--fg-primary)] hover:bg-red-500/40"
            >
              确认删除
            </button>
            <button
              type="button"
              onClick={() => setPendingDelete(null)}
              className="px-2.5 py-1 rounded border hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-strong)' }}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {confirmResetPresets && (
        <div className="px-3 py-2 border-b flex flex-wrap items-center justify-between gap-2 shrink-0 bg-amber-500/15 border-amber-500/40">
          <span>
            重置将恢复默认预设书源并清除所有自定义书源
            {dirty ? '，并放弃当前未保存修改' : ''}。确定继续吗？
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={resettingPresets}
              onClick={() => void performResetPresets()}
              className="px-2.5 py-1 rounded bg-red-500/20 text-[var(--fg-primary)] hover:bg-red-500/40 disabled:opacity-50"
            >
              {resettingPresets ? '重置中...' : '确认重置预设'}
            </button>
            <button
              type="button"
              onClick={() => setConfirmResetPresets(false)}
              className="px-2.5 py-1 rounded border hover:bg-[var(--bg-hover)]"
              style={{ borderColor: 'var(--border-strong)' }}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* Optional Import Panel */}
      {showImport && (
        <div
          className="p-3 border-b space-y-2 shrink-0"
          style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center justify-between">
            <span className="font-medium">
              粘贴书源 JSON（支持原版 bs.json、Reader v4 书源 JSON 数组或单个书源对象，单个对象无需 []）
            </span>
            <button
              onClick={() => setShowImport(false)}
              className="text-[11px] hover:underline"
              style={{ color: 'var(--fg-muted)' }}
            >
              取消
            </button>
          </div>
          <textarea
            rows={4}
            value={importJson}
            onChange={(e) => setImportJson(e.target.value)}
            placeholder='[{"title": "新笔趣阁", "host": "https://...", ...}]'
            className="w-full p-2 rounded border font-mono text-[11px] outline-none"
            style={{
              backgroundColor: 'var(--bg-editor)',
              borderColor: 'var(--border-strong)',
              color: 'var(--fg-primary)',
            }}
          />
          {importError && (
            <div
              className="p-2 rounded border border-red-500/40 bg-red-500/10 text-[11px] whitespace-pre-wrap break-all"
              style={{ color: 'var(--fg-primary)' }}
            >
              {importError}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleImportSubmit}
              disabled={importing}
              className="px-3 py-1.5 rounded font-medium disabled:opacity-60"
              style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
            >
              {importing ? '导入中...' : '解析并合并书源'}
            </button>
            {dirty && (
              <span className="text-[11px]" style={{ color: 'var(--fg-primary)' }}>
                当前有未保存修改，导入覆盖前会请求确认。
              </span>
            )}
          </div>
        </div>
      )}

      {/* Main Split Layout */}
      <div className="flex-1 flex flex-col sm:flex-row overflow-hidden">
        {/* Source List (top strip on mobile, left sidebar on desktop) */}
        <div
          className="w-full sm:w-64 max-h-44 sm:max-h-none shrink-0 border-b sm:border-b-0 sm:border-r flex flex-col overflow-hidden"
          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-sidebar)' }}
        >
          <div className="p-2 border-b flex items-center gap-1.5" style={{ borderColor: 'var(--border)' }}>
            <button
              onClick={handleNewSource}
              className="flex-1 py-1.5 px-2 rounded font-medium flex items-center justify-center gap-1"
              style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>新建书源</span>
            </button>
            <button
              onClick={handleDuplicate}
              disabled={!draft}
              className="p-1.5 rounded border hover:bg-[var(--bg-hover)] disabled:opacity-40"
              style={{ borderColor: 'var(--border-strong)' }}
              title="复制当前模板（方便直接改新域名）"
            >
              <Copy className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto py-1">
            {sources.map((s) => {
              const active = s.id === selectedId;
              const health = healthMap[s.id];
              return (
                <div
                  key={s.id}
                  onClick={() => selectSource(s)}
                  className="group px-3 py-2 cursor-pointer border-b flex items-start justify-between gap-2 hover:bg-[var(--bg-hover)]"
                  style={{
                    borderColor: 'var(--border)',
                    backgroundColor: active ? 'var(--accent-soft)' : undefined,
                  }}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${s.enabled ? 'bg-emerald-500' : 'bg-zinc-500'}`}
                      />
                      <span className="font-medium truncate">{s.name}</span>
                    </div>
                    <div className="text-[10px] truncate mt-0.5 font-mono" style={{ color: 'var(--fg-muted)' }}>
                      {s.host}
                    </div>
                    {health && (
                      <div className="flex items-center gap-1 mt-1 text-[10px]">
                        {health.ok ? (
                          <>
                            <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                            <span className="text-emerald-400">{health.latencyMs}ms</span>
                          </>
                        ) : (
                          <>
                            <XCircle className="w-3 h-3 text-red-400" />
                            <span className="text-red-400 truncate">{health.message}</span>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRequestDelete(s);
                    }}
                    className="opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 p-1.5 hover:text-red-400 shrink-0"
                    title="删除"
                    aria-label={`删除书源 ${s.name}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right Editor + Rule Tester */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {draft ? (
            <>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-3 min-w-0">
                  <h3 className="font-semibold text-sm truncate">{draft.name}</h3>
                  {dirty && (
                    <span
                      className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/20 shrink-0"
                      style={{ color: 'var(--fg-primary)' }}
                    >
                      未保存
                    </span>
                  )}
                  <label className="flex items-center gap-1.5 cursor-pointer shrink-0">
                    <input
                      type="checkbox"
                      className="accent-[var(--accent)]"
                      checked={draft.enabled}
                      onChange={(e) => updateDraftField('enabled', e.target.checked)}
                    />
                    <span>启用该书源</span>
                  </label>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {dirty && (
                    <button
                      type="button"
                      onClick={discardDraftEdits}
                      className="px-3 py-1.5 rounded border hover:bg-[var(--bg-hover)]"
                      style={{ borderColor: 'var(--border-strong)' }}
                    >
                      放弃未保存修改
                    </button>
                  )}
                  <button
                    onClick={() => void handleSaveDraft()}
                    disabled={saving}
                    className="px-3.5 py-1.5 rounded font-medium flex items-center gap-1.5 disabled:opacity-60"
                    style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{saving ? '保存中...' : '保存书源'}</span>
                  </button>
                </div>
              </div>

              {/* Basic fields */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field
                  label="书源名称"
                  value={draft.name}
                  onChange={(v) => updateDraftField('name', v)}
                />
                <Field
                  label="站点主域名 (Host，换新域名直接改这里)"
                  value={draft.host}
                  onChange={(v) => updateDraftField('host', v)}
                  mono
                />
                <Field
                  label="搜索 URL（用 %s 占位关键字）"
                  value={draft.searchUrl}
                  onChange={(v) => updateDraftField('searchUrl', v)}
                  mono
                />
                <div className="grid grid-cols-2 gap-2">
                  <label className="block space-y-1">
                    <span style={{ color: 'var(--fg-secondary)' }}>请求方式</span>
                    <select
                      value={draft.searchMethod}
                      onChange={(e) => updateDraftField('searchMethod', e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded border outline-none"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--fg-primary)',
                      }}
                    >
                      <option value="GET">GET</option>
                      <option value="POST">POST</option>
                    </select>
                  </label>
                  <label className="block space-y-1">
                    <span style={{ color: 'var(--fg-secondary)' }}>编码</span>
                    <select
                      value={draft.charset}
                      onChange={(e) => updateDraftField('charset', e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded border outline-none"
                      style={{
                        backgroundColor: 'var(--bg-input)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--fg-primary)',
                      }}
                    >
                      <option value="auto">自动检测</option>
                      <option value="utf-8">UTF-8</option>
                      <option value="gbk">GBK / GB18030</option>
                    </select>
                  </label>
                </div>
                {draft.searchMethod === 'POST' && (
                  <div className="sm:col-span-2">
                    <Field
                      label="POST 表单参数（用 %s 占位关键字）"
                      value={draft.searchParams}
                      onChange={(v) => updateDraftField('searchParams', v)}
                      mono
                    />
                  </div>
                )}
              </div>

              {/* Extraction rules */}
              <div
                className="p-3 rounded border space-y-2.5"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-editor)' }}
              >
                <div className="font-semibold text-[11px] uppercase tracking-wider" style={{ color: 'var(--fg-secondary)' }}>
                  提取规则（支持 CSS 选择器如 <code className="font-mono">.list a::attr(href)</code> 或 XPath 如{' '}
                  <code className="font-mono">//div[@id=&apos;content&apos;]</code>）
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <Field
                    label="搜索结果 · 书名规则"
                    value={draft.bookNameRule}
                    onChange={(v) => updateDraftField('bookNameRule', v)}
                    mono
                  />
                  <Field
                    label="搜索结果 · 书籍链接规则"
                    value={draft.bookUrlRule}
                    onChange={(v) => updateDraftField('bookUrlRule', v)}
                    mono
                  />
                  <Field
                    label="搜索结果 · 作者规则"
                    value={draft.bookAuthorRule}
                    onChange={(v) => updateDraftField('bookAuthorRule', v)}
                    mono
                  />
                  <Field
                    label="详情页 → 目录页链接（可选）"
                    value={draft.chapterPageRule}
                    onChange={(v) => updateDraftField('chapterPageRule', v)}
                    mono
                  />
                  <Field
                    label="目录页 · 章节标题规则"
                    value={draft.chapterTitleRule}
                    onChange={(v) => updateDraftField('chapterTitleRule', v)}
                    mono
                  />
                  <Field
                    label="目录页 · 章节链接规则"
                    value={draft.chapterUrlRule}
                    onChange={(v) => updateDraftField('chapterUrlRule', v)}
                    mono
                  />
                  <Field
                    label="正文页 · 正文容器规则"
                    value={draft.contentRule}
                    onChange={(v) => updateDraftField('contentRule', v)}
                    mono
                  />
                  <Field
                    label="正文专属广告过滤正则（可选）"
                    value={draft.contentFilterRegex}
                    onChange={(v) => updateDraftField('contentFilterRegex', v)}
                    mono
                    error={regexError}
                    hint={regexChecking ? '正在用后端引擎校验正则...' : undefined}
                  />
                </div>
              </div>

              {/* Live Rule Debugger */}
              <div
                className="p-3 rounded border space-y-2.5"
                style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--bg-input)' }}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  <FlaskConical className="w-3.5 h-3.5" style={{ color: 'var(--accent)' }} />
                  <span>在线规则实时调试</span>
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleRunTest();
                  }}
                  className="flex flex-wrap sm:flex-nowrap gap-2"
                >
                  <select
                    value={testMode}
                    onChange={(e) => {
                      setTestMode(e.target.value as 'toc' | 'content');
                      setTestPreview(null);
                      setTestError(null);
                    }}
                    className="px-2 py-1.5 rounded border outline-none"
                    style={{
                      backgroundColor: 'var(--bg-editor)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--fg-primary)',
                    }}
                  >
                    <option value="content">测试正文提取</option>
                    <option value="toc">测试目录提取</option>
                  </select>
                  <input
                    value={testUrl}
                    onChange={(e) => setTestUrl(e.target.value)}
                    placeholder="输入目标网页 URL 验证提取与去广告效果..."
                    className="flex-1 min-w-0 px-2.5 py-1.5 rounded border font-mono outline-none"
                    style={{
                      backgroundColor: 'var(--bg-editor)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--fg-primary)',
                    }}
                  />
                  <button
                    type="submit"
                    disabled={testing}
                    className="px-3 py-1.5 rounded font-medium flex items-center gap-1 shrink-0 disabled:opacity-50"
                    style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
                  >
                    {testing && <Loader2 className="w-3 h-3 animate-spin" />}
                    <span>立即测试</span>
                  </button>
                </form>

                {testError && (
                  <div
                    className="p-2.5 rounded border border-red-500/40 bg-red-500/10 font-mono text-[11px] whitespace-pre-wrap break-all"
                    style={{ color: 'var(--fg-primary)' }}
                  >
                    {testError}
                  </div>
                )}
                {testPreview && (
                  <div
                    className="p-2.5 rounded border font-mono text-[11px] max-h-44 overflow-y-auto whitespace-pre-wrap"
                    style={{
                      backgroundColor: 'var(--bg-editor)',
                      borderColor: testPreview.ok ? '#57965C' : '#E06C75',
                    }}
                  >
                    <div className="font-semibold mb-1" style={{ color: testPreview.ok ? '#57965C' : '#E06C75' }}>
                      {testPreview.ok
                        ? `✓ ${testPreview.title}`
                        : `✗ ${testPreview.error || testPreview.title || '提取失败'}`}
                    </div>
                    {testPreview.sampleItems.length > 0 && (
                      <div>{testPreview.sampleItems.join('\n')}</div>
                    )}
                    {testPreview.sampleText && <div>{testPreview.sampleText}</div>}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="h-full flex items-center justify-center" style={{ color: 'var(--fg-muted)' }}>
              请选择或新建一个书源
            </div>
          )}
        </div>
      </div>
    </div>
  );

  if (embedded) return body;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-0 sm:p-4"
      onClick={handleRequestClose}
    >
      {body}
    </div>
  );
};

const Field: React.FC<{
  label: string;
  value: string;
  onChange: (v: string) => void;
  mono?: boolean;
  error?: string | null;
  hint?: string;
}> = ({ label, value, onChange, mono, error, hint }) => (
  <label className="block space-y-1">
    <span className="text-[11px]" style={{ color: 'var(--fg-secondary)' }}>
      {label}
    </span>
    <input
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={`w-full px-2.5 py-1.5 rounded border outline-none ${mono ? 'font-mono' : ''}`}
      style={{
        backgroundColor: 'var(--bg-input)',
        borderColor: error ? '#E06C75' : 'var(--border-strong)',
        color: 'var(--fg-primary)',
      }}
    />
    {hint && (
      <div className="text-[10px]" style={{ color: 'var(--fg-muted)' }}>
        {hint}
      </div>
    )}
    {error && <div className="text-[10px] text-red-400">{error}</div>}
  </label>
);
