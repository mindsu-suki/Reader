import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Copy,
  Database,
  Download,
  FlaskConical,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  Search,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { api } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';
import { BookSource, RuleTestPreview, SourceHealthResult } from '../../types/reader';
import { MobileSheet } from '../components/MobileSheet';
import { getAppChromeColors } from '../mobileThemes';

export interface MobileSourcesViewProps {
  isDark: boolean;
}

type SourceFilter = 'all' | 'enabled' | 'healthy';

interface SourceValidationResult {
  name?: string;
  host?: string;
  searchUrl?: string;
  contentFilterRegex?: string;
}

function createEmptySource(): BookSource {
  return {
    id: `custom-${Date.now()}`,
    name: '',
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

function validateSourceFields(d: BookSource): SourceValidationResult {
  const errors: SourceValidationResult = {};

  if (!d.name.trim()) {
    errors.name = '书源名称不能为空';
  }

  const hostRaw = d.host.trim();
  if (!hostRaw) {
    errors.host = '站点域名不能为空';
  } else {
    try {
      const h = new URL(hostRaw);
      if (h.protocol !== 'http:' && h.protocol !== 'https:') {
        errors.host = '域名必须以 http:// 或 https:// 开头';
      }
    } catch {
      errors.host = '域名格式无效，例如 https://www.example.com';
    }
  }

  const searchRaw = d.searchUrl.trim();
  if (!searchRaw) {
    errors.searchUrl = '搜索地址不能为空';
  } else {
    try {
      const su = new URL(searchRaw.replace('%s', 'test'));
      if (su.protocol !== 'http:' && su.protocol !== 'https:') {
        errors.searchUrl = '搜索地址必须以 http:// 或 https:// 开头';
      }
    } catch {
      errors.searchUrl = '搜索地址格式无效（支持 %s 占位关键词）';
    }
  }

  const filterRaw = d.contentFilterRegex.trim();
  if (filterRaw) {
    try {
      const re = new RegExp(filterRaw);
      if (re.test('')) {
        errors.contentFilterRegex = '过滤正则不能匹配空字符串（如 .* / ^ / a*）';
      }
    } catch (e) {
      errors.contentFilterRegex = `正则语法无效: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  return errors;
}

function normalizeCharsetValue(raw: string): 'auto' | 'utf-8' | 'gbk' {
  const lower = raw.trim().toLowerCase();
  if (lower === 'auto') return 'auto';
  if (lower === 'gbk' || lower === 'gb18030' || lower === 'gb2312') return 'gbk';
  return 'utf-8';
}

export const MobileSourcesView: React.FC<MobileSourcesViewProps> = ({ isDark }) => {
  const c = getAppChromeColors(isDark);
  const { sources, setSources, resetSources, importSources, notify } = useReaderStore();

  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SourceFilter>('all');
  const [healthMap, setHealthMap] = useState<Record<string, SourceHealthResult>>({});
  const [checkingHealth, setCheckingHealth] = useState(false);

  // Full-screen slide-over editor state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorEntered, setEditorEntered] = useState(false);
  const [isNewDraft, setIsNewDraft] = useState(false);
  const [draft, setDraft] = useState<BookSource | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  // Built-in rule tester
  const [testMode, setTestMode] = useState<'content' | 'toc'>('content');
  const [testUrl, setTestUrl] = useState('');
  const [testing, setTesting] = useState(false);
  const [testPreview, setTestPreview] = useState<RuleTestPreview | null>(null);

  // Sheets
  const [showImportSheet, setShowImportSheet] = useState(false);
  const [importJson, setImportJson] = useState('');
  const [importErr, setImportErr] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<BookSource | null>(null);
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);

  const mountedRef = useRef(true);
  const testSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!editorOpen) {
      setEditorEntered(false);
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      if (mountedRef.current) setEditorEntered(true);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [editorOpen]);

  const counts = useMemo(() => {
    const enabled = sources.filter((s) => s.enabled).length;
    const healthy = sources.filter((s) => healthMap[s.id]?.ok === true).length;
    const tested = Object.keys(healthMap).length;
    return { all: sources.length, enabled, healthy, tested };
  }, [sources, healthMap]);

  const filteredSources = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sources.filter((s) => {
      if (filter === 'enabled' && !s.enabled) return false;
      if (filter === 'healthy' && healthMap[s.id]?.ok !== true) return false;
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.host.toLowerCase().includes(q) ||
        s.group.toLowerCase().includes(q)
      );
    });
  }, [sources, filter, query, healthMap]);

  const validationErrors = useMemo(
    () => (draft ? validateSourceFields(draft) : {}),
    [draft],
  );
  const validationList = useMemo(
    () =>
      [
        validationErrors.name,
        validationErrors.host,
        validationErrors.searchUrl,
        validationErrors.contentFilterRegex,
      ].filter((v): v is string => Boolean(v)),
    [validationErrors],
  );
  const hasValidationError = validationList.length > 0;

  const openEditorWith = (source: BookSource, isNew: boolean, markDirty: boolean) => {
    testSeqRef.current += 1;
    setTesting(false);
    setTestPreview(null);
    setDraft({ ...source });
    setIsNewDraft(isNew);
    setDirty(markDirty);
    setEditorOpen(true);
  };

  const closeEditorImmediately = () => {
    testSeqRef.current += 1;
    setTesting(false);
    setTestPreview(null);
    setEditorOpen(false);
    setDraft(null);
    setDirty(false);
    setIsNewDraft(false);
    setShowDiscardConfirm(false);
  };

  const handleRequestCloseEditor = () => {
    if (dirty) {
      setShowDiscardConfirm(true);
      return;
    }
    closeEditorImmediately();
  };

  const handleToggleSourceEnabled = async (sourceId: string) => {
    const next = sources.map((s) => (s.id === sourceId ? { ...s, enabled: !s.enabled } : s));
    await setSources(next);
  };

  const handleHealthCheck = async () => {
    if (checkingHealth) return;
    setCheckingHealth(true);
    try {
      const results = await api.checkAllSourcesHealth();
      if (!mountedRef.current) return;
      const map: Record<string, SourceHealthResult> = {};
      for (const r of results) {
        map[r.sourceId] = r;
      }
      setHealthMap(map);
      const okCount = results.filter((r) => r.ok).length;
      notify(`测速完成：${okCount}/${results.length} 个书源可用`, okCount > 0 ? 'success' : 'error');
    } catch (err) {
      if (!mountedRef.current) return;
      notify(`测速失败: ${String(err)}`, 'error');
    } finally {
      if (mountedRef.current) setCheckingHealth(false);
    }
  };

  const handleConfirmReset = async () => {
    setShowResetConfirm(false);
    await resetSources();
    setHealthMap({});
    setFilter('all');
    if (editorOpen) {
      closeEditorImmediately();
    }
  };

  const handleImportSubmit = async () => {
    const raw = importJson.trim();
    if (!raw) {
      setImportErr('请先粘贴书源 JSON 内容');
      return;
    }
    setImportErr(null);
    setImporting(true);
    try {
      await importSources(raw);
      if (!mountedRef.current) return;
      setImportJson('');
      setShowImportSheet(false);
    } catch (err) {
      if (!mountedRef.current) return;
      const msg = err instanceof Error ? err.message : String(err);
      setImportErr(`导入失败：${msg}`);
      notify(`导入失败：${msg}`, 'error');
    } finally {
      if (mountedRef.current) setImporting(false);
    }
  };

  const handleCopyAllJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(sources, null, 2));
      notify('已复制全部书源 JSON 到剪贴板', 'success');
    } catch (err) {
      notify(`复制失败: ${String(err)}`, 'error');
    }
  };

  const updateDraftField = <K extends keyof BookSource>(key: K, value: BookSource[K]) => {
    setDraft((prev) => (prev ? { ...prev, [key]: value } : prev));
    setDirty(true);
  };

  const handleSaveDraft = async () => {
    if (!draft || saving) return;
    if (hasValidationError) {
      notify(validationList[0], 'error');
      return;
    }
    const cleaned: BookSource = {
      ...draft,
      name: draft.name.trim(),
      group: draft.group.trim() || '自定义',
      host: draft.host.trim().replace(/\/+$/, ''),
      searchUrl: draft.searchUrl.trim(),
      searchMethod: draft.searchMethod.toUpperCase() === 'POST' ? 'POST' : 'GET',
      charset: normalizeCharsetValue(draft.charset),
      contentFilterRegex: draft.contentFilterRegex.trim(),
    };
    const exists = sources.some((s) => s.id === cleaned.id);
    const next = exists
      ? sources.map((s) => (s.id === cleaned.id ? cleaned : s))
      : [cleaned, ...sources];

    setSaving(true);
    const ok = await setSources(next);
    if (!mountedRef.current) return;
    setSaving(false);
    if (ok) {
      setDraft(cleaned);
      setIsNewDraft(false);
      setDirty(false);
      notify(`已保存书源：${cleaned.name}`, 'success');
    }
  };

  const handleDuplicateDraft = () => {
    if (!draft) return;
    const baseName = draft.name.trim() || '自定义书源';
    const copy: BookSource = {
      ...draft,
      id: `custom-${Date.now()}`,
      name: `${baseName} (副本)`,
      group: '自定义',
    };
    openEditorWith(copy, true, true);
    notify('已复制模板，修改域名后点击保存即可', 'info');
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const targetId = deleteTarget.id;
    const targetName = deleteTarget.name || '该书源';
    setDeleteTarget(null);

    const exists = sources.some((s) => s.id === targetId);
    if (!exists) {
      closeEditorImmediately();
      return;
    }
    const ok = await setSources(sources.filter((s) => s.id !== targetId));
    if (!mountedRef.current) return;
    if (ok) {
      notify(`已删除书源：${targetName}`, 'info');
      closeEditorImmediately();
    }
  };

  const handleRunRuleTest = async () => {
    if (!draft || testing) return;
    const rawUrl = testUrl.trim();
    if (!rawUrl) {
      setTestPreview({
        ok: false,
        title: '参数缺失',
        itemsCount: 0,
        sampleItems: [],
        sampleText: '',
        error: '请输入目标网页 URL（http:// 或 https://）',
      });
      return;
    }
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('仅支持 http:// 或 https:// 协议');
      }
    } catch {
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
    try {
      const rule = testMode === 'toc' ? draft.chapterTitleRule : draft.contentRule;
      const preview = await api.testBookSourceRule({
        url: rawUrl,
        mode: testMode,
        rule,
        charset: draft.charset,
      });
      if (!mountedRef.current || seq !== testSeqRef.current) return;
      setTestPreview(preview);
    } catch (err) {
      if (!mountedRef.current || seq !== testSeqRef.current) return;
      setTestPreview({
        ok: false,
        title: '测试异常',
        itemsCount: 0,
        sampleItems: [],
        sampleText: '',
        error: String(err),
      });
    } finally {
      if (mountedRef.current && seq === testSeqRef.current) {
        setTesting(false);
      }
    }
  };

  const draftExistsInStore = draft ? sources.some((s) => s.id === draft.id) : false;

  return (
    <div
      className="h-full w-full flex flex-col overflow-hidden"
      style={{ backgroundColor: c.bg, color: c.text }}
    >
      {/* Sticky Top Header */}
      <header
        className="shrink-0 safe-pt border-b px-3.5 pb-2.5 space-y-2.5"
        style={{ backgroundColor: c.bg, borderColor: c.border }}
      >
        <div className="pt-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <h1 className="text-[19px] font-bold tracking-tight truncate">书源管理</h1>
            <span
              className="text-[12px] font-medium px-2 py-0.5 rounded-full shrink-0 whitespace-nowrap"
              style={{ backgroundColor: c.input, color: c.secondary }}
            >
              {sources.length} 个
            </span>
          </div>
          <button
            type="button"
            onClick={() => openEditorWith(createEmptySource(), true, true)}
            className="min-h-[40px] px-3.5 rounded-xl text-[13px] font-semibold flex items-center gap-1 shrink-0 active:opacity-85 transition-opacity"
            style={{ backgroundColor: c.accent, color: '#FFFFFF' }}
          >
            <Plus className="w-4 h-4" />
            <span>新建</span>
          </button>
        </div>

        {/* Action Button Row */}
        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() => void handleHealthCheck()}
            disabled={checkingHealth || sources.length === 0}
            className="min-h-[40px] px-2 rounded-xl border text-[13px] font-medium flex items-center justify-center gap-1.5 disabled:opacity-50 active:opacity-80"
            style={{ backgroundColor: c.card, borderColor: c.border, color: c.text }}
          >
            {checkingHealth ? (
              <Loader2 className="w-4 h-4 animate-spin shrink-0" style={{ color: c.accent }} />
            ) : (
              <Activity className="w-4 h-4 shrink-0 text-emerald-500" />
            )}
            <span className="truncate">{checkingHealth ? '测速中' : '测速'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setImportErr(null);
              setShowImportSheet(true);
            }}
            className="min-h-[40px] px-2 rounded-xl border text-[13px] font-medium flex items-center justify-center gap-1.5 active:opacity-80"
            style={{ backgroundColor: c.card, borderColor: c.border, color: c.text }}
          >
            <Upload className="w-4 h-4 shrink-0" style={{ color: c.secondary }} />
            <span className="truncate">导入</span>
          </button>

          <button
            type="button"
            onClick={() => setShowResetConfirm(true)}
            className="min-h-[40px] px-2 rounded-xl border text-[13px] font-medium flex items-center justify-center gap-1.5 active:opacity-80"
            style={{ backgroundColor: c.card, borderColor: c.border, color: c.text }}
          >
            <RotateCcw className="w-4 h-4 shrink-0" style={{ color: c.secondary }} />
            <span className="truncate">重置</span>
          </button>
        </div>

        {/* Search Input */}
        <div
          className="flex items-center gap-2 px-3 rounded-xl border min-h-[42px]"
          style={{ backgroundColor: c.input, borderColor: c.border }}
        >
          <Search className="w-4 h-4 shrink-0" style={{ color: c.muted }} />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索书源名称或域名…"
            className="flex-1 min-w-0 bg-transparent text-[14px] outline-none placeholder:opacity-60"
            style={{ color: c.text }}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="w-8 h-8 -mr-1.5 flex items-center justify-center rounded-full"
              style={{ color: c.muted }}
              aria-label="清空搜索"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Filter Pills */}
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
          {(
            [
              { id: 'all' as SourceFilter, label: '全部', count: counts.all },
              { id: 'enabled' as SourceFilter, label: '已启用', count: counts.enabled },
              { id: 'healthy' as SourceFilter, label: '测速通过', count: counts.healthy },
            ] as const
          ).map((pill) => {
            const active = filter === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => setFilter(pill.id)}
                className="min-h-[40px] px-3.5 rounded-full text-[13px] font-medium flex items-center gap-1.5 shrink-0 whitespace-nowrap border transition-colors"
                style={{
                  backgroundColor: active ? c.accentSoft : c.card,
                  borderColor: active ? c.accent : c.border,
                  color: active ? c.accent : c.secondary,
                }}
              >
                <span>{pill.label}</span>
                <span className="text-[11px] opacity-80">{pill.count}</span>
              </button>
            );
          })}
        </div>
      </header>

      {/* Main Scrollable Source List */}
      <main className="flex-1 overflow-y-auto no-scrollbar px-3.5 pt-3 pb-20 space-y-2.5">
        {counts.tested > 0 && (
          <div
            className="text-[12px] px-3 py-2 rounded-xl flex items-center justify-between gap-2"
            style={{ backgroundColor: c.card, color: c.secondary }}
          >
            <span>
              最近测速：<strong className="text-emerald-500">{counts.healthy}</strong> 通过 /{' '}
              <strong className="text-red-500">{counts.tested - counts.healthy}</strong> 异常
            </span>
            <button
              type="button"
              onClick={() => setHealthMap({})}
              className="text-[12px] font-medium shrink-0 px-1.5 py-0.5"
              style={{ color: c.muted }}
            >
              清除结果
            </button>
          </div>
        )}

        {filteredSources.length === 0 ? (
          <div
            className="rounded-2xl border p-8 flex flex-col items-center text-center gap-3 mt-4"
            style={{ backgroundColor: c.card, borderColor: c.border }}
          >
            <div
              className="w-12 h-12 rounded-2xl flex items-center justify-center"
              style={{ backgroundColor: c.input, color: c.muted }}
            >
              <Database className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <p className="text-[15px] font-semibold">
                {sources.length === 0 ? '暂无可用书源' : '未找到匹配的书源'}
              </p>
              <p className="text-[12px]" style={{ color: c.muted }}>
                {sources.length === 0
                  ? '你可以点击新建、导入 JSON，或重置恢复预设书源。'
                  : filter === 'healthy' && counts.tested === 0
                    ? '请先点击上方「测速」检测书源连通性。'
                    : '试试清空筛选条件或更换搜索关键词。'}
              </p>
            </div>
            <div className="flex items-center gap-2 pt-1">
              {(query || filter !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setFilter('all');
                  }}
                  className="min-h-[40px] px-4 rounded-xl border text-[13px] font-medium"
                  style={{ borderColor: c.border, color: c.text }}
                >
                  显示全部
                </button>
              )}
              <button
                type="button"
                onClick={() => openEditorWith(createEmptySource(), true, true)}
                className="min-h-[40px] px-4 rounded-xl text-[13px] font-semibold"
                style={{ backgroundColor: c.accent, color: '#FFFFFF' }}
              >
                新建书源
              </button>
            </div>
          </div>
        ) : (
          filteredSources.map((src) => {
            const health = healthMap[src.id];
            const methodLabel = src.searchMethod.toUpperCase() === 'POST' ? 'POST' : 'GET';
            return (
              <div
                key={src.id}
                className="rounded-2xl border flex items-center gap-2 pr-2 transition-opacity"
                style={{
                  backgroundColor: c.card,
                  borderColor: c.border,
                  opacity: src.enabled ? 1 : 0.72,
                }}
              >
                <button
                  type="button"
                  onClick={() => openEditorWith(src, false, false)}
                  className="flex-1 min-w-0 text-left px-3.5 py-3 active:opacity-75"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        src.enabled ? 'bg-emerald-500' : isDark ? 'bg-zinc-600' : 'bg-zinc-400'
                      }`}
                    />
                    <span className="text-[15px] font-semibold truncate">{src.name}</span>
                  </div>
                  <div
                    className="text-[12px] font-mono truncate mt-1 pl-4"
                    style={{ color: c.muted }}
                  >
                    {src.host}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 mt-2 pl-4">
                    <span
                      className="text-[11px] font-mono px-1.5 py-0.5 rounded"
                      style={{ backgroundColor: c.input, color: c.secondary }}
                    >
                      {methodLabel}
                    </span>
                    <span
                      className="text-[11px] font-mono px-1.5 py-0.5 rounded"
                      style={{ backgroundColor: c.input, color: c.secondary }}
                    >
                      {src.charset.toUpperCase()}
                    </span>
                    {health && (
                      <span
                        className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full max-w-full"
                        style={{
                          backgroundColor: health.ok
                            ? 'rgba(16, 185, 129, 0.14)'
                            : 'rgba(239, 68, 68, 0.14)',
                          color: health.ok ? '#10B981' : '#EF4444',
                        }}
                      >
                        {health.ok ? (
                          <>
                            <CheckCircle2 className="w-3 h-3 shrink-0" />
                            <span className="font-mono whitespace-nowrap">
                              {health.latencyMs}ms
                            </span>
                          </>
                        ) : (
                          <>
                            <XCircle className="w-3 h-3 shrink-0" />
                            <span className="truncate max-w-[140px]">
                              {health.message || `HTTP ${health.statusCode}`}
                            </span>
                          </>
                        )}
                      </span>
                    )}
                  </div>
                </button>

                {/* Instant enable/disable switch */}
                <button
                  type="button"
                  role="switch"
                  aria-checked={src.enabled}
                  aria-label={`${src.enabled ? '禁用' : '启用'} ${src.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleToggleSourceEnabled(src.id);
                  }}
                  className="min-w-[52px] min-h-[44px] flex items-center justify-center shrink-0"
                >
                  <span
                    className="relative inline-flex w-11 h-6 rounded-full transition-colors duration-200"
                    style={{
                      backgroundColor: src.enabled
                        ? '#10B981'
                        : isDark
                          ? '#3A3D47'
                          : '#D1D5DB',
                    }}
                  >
                    <span
                      className={`inline-block w-5 h-5 rounded-full bg-white shadow transform transition-transform duration-200 mt-0.5 ${
                        src.enabled ? 'translate-x-[22px]' : 'translate-x-0.5'
                      }`}
                    />
                  </span>
                </button>
              </div>
            );
          })
        )}
      </main>

      {/* Full-Screen Slide-Over Editor + Live Rule Tester */}
      {editorOpen && draft && (
        <div
          className={`fixed inset-0 z-50 flex flex-col safe-pt safe-pb transition-transform duration-200 ease-out ${
            editorEntered ? 'translate-x-0' : 'translate-x-full'
          }`}
          style={{ backgroundColor: c.bg, color: c.text }}
        >
          {/* Editor Header */}
          <div
            className="shrink-0 border-b px-2 py-2 flex items-center gap-1.5 min-h-[54px]"
            style={{ backgroundColor: c.card, borderColor: c.border }}
          >
            <button
              type="button"
              onClick={handleRequestCloseEditor}
              className="w-11 h-11 flex items-center justify-center rounded-xl shrink-0 active:opacity-70"
              aria-label="返回"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>

            <div className="flex-1 min-w-0 flex items-center gap-2">
              <h2 className="text-[16px] font-bold truncate">
                {isNewDraft ? '新建书源' : draft.name || '编辑书源'}
              </h2>
              {dirty && (
                <span
                  className="text-[11px] font-medium px-1.5 py-0.5 rounded shrink-0 whitespace-nowrap"
                  style={{
                    backgroundColor: 'rgba(245, 158, 11, 0.16)',
                    color: '#F59E0B',
                  }}
                >
                  未保存
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={() => void handleSaveDraft()}
              disabled={saving || hasValidationError}
              className="min-h-[40px] px-3.5 rounded-xl text-[13px] font-semibold flex items-center gap-1 shrink-0 disabled:opacity-45 mr-1"
              style={{ backgroundColor: c.accent, color: '#FFFFFF' }}
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Save className="w-4 h-4" />
              )}
              <span>保存</span>
            </button>
          </div>

          {/* Editor Scroll Body */}
          <div className="flex-1 overflow-y-auto no-scrollbar px-3.5 py-3.5 space-y-4">
            {hasValidationError && (
              <div
                className="rounded-xl border px-3 py-2.5 flex items-start gap-2 text-[12px]"
                style={{
                  backgroundColor: 'rgba(239, 68, 68, 0.1)',
                  borderColor: 'rgba(239, 68, 68, 0.3)',
                  color: '#EF4444',
                }}
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <div className="font-semibold">
                    有 {validationList.length} 项校验未通过，修正后即可保存
                  </div>
                  <div className="opacity-90">{validationList[0]}</div>
                </div>
              </div>
            )}

            {/* Section 1: Basic Info */}
            <section
              className="rounded-2xl border p-3.5 space-y-3"
              style={{ backgroundColor: c.card, borderColor: c.border }}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[14px] font-bold">基础信息</h3>
                <button
                  type="button"
                  onClick={() => updateDraftField('enabled', !draft.enabled)}
                  className="min-h-[40px] flex items-center gap-2 text-[13px]"
                  style={{ color: c.secondary }}
                >
                  <span>{draft.enabled ? '已启用' : '已停用'}</span>
                  <span
                    className="relative inline-flex w-10 h-5.5 rounded-full transition-colors duration-200"
                    style={{
                      backgroundColor: draft.enabled
                        ? '#10B981'
                        : isDark
                          ? '#3A3D47'
                          : '#D1D5DB',
                    }}
                  >
                    <span
                      className={`inline-block w-4.5 h-4.5 rounded-full bg-white shadow transform transition-transform duration-200 mt-0.5 ${
                        draft.enabled ? 'translate-x-[20px]' : 'translate-x-0.5'
                      }`}
                    />
                  </span>
                </button>
              </div>

              <EditorField
                label="书源名称 *"
                value={draft.name}
                placeholder="例如：新笔趣阁"
                error={validationErrors.name}
                onChange={(v) => updateDraftField('name', v)}
                bg={c.input}
                border={c.border}
                text={c.text}
                muted={c.muted}
              />

              <EditorField
                label="站点主域名 (Host) *"
                value={draft.host}
                placeholder="https://www.example.com"
                error={validationErrors.host}
                mono
                onChange={(v) => updateDraftField('host', v)}
                bg={c.input}
                border={c.border}
                text={c.text}
                muted={c.muted}
              />

              <EditorField
                label="搜索地址 (searchUrl，%s 代表关键词) *"
                value={draft.searchUrl}
                placeholder="https://www.example.com/s?q=%s"
                error={validationErrors.searchUrl}
                mono
                onChange={(v) => updateDraftField('searchUrl', v)}
                bg={c.input}
                border={c.border}
                text={c.text}
                muted={c.muted}
              />

              <div className="grid grid-cols-1 gap-3">
                <div className="space-y-1.5">
                  <span className="text-[12px] font-medium block" style={{ color: c.secondary }}>
                    请求方式
                  </span>
                  <div className="grid grid-cols-2 gap-2">
                    {(['GET', 'POST'] as const).map((method) => {
                      const active =
                        (draft.searchMethod.toUpperCase() === 'POST' ? 'POST' : 'GET') === method;
                      return (
                        <button
                          key={method}
                          type="button"
                          onClick={() => updateDraftField('searchMethod', method)}
                          className="min-h-[40px] rounded-xl border text-[13px] font-semibold font-mono"
                          style={{
                            backgroundColor: active ? c.accentSoft : c.input,
                            borderColor: active ? c.accent : c.border,
                            color: active ? c.accent : c.secondary,
                          }}
                        >
                          {method}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <span className="text-[12px] font-medium block" style={{ color: c.secondary }}>
                    网页编码
                  </span>
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        { id: 'auto', label: '自动' },
                        { id: 'utf-8', label: 'UTF-8' },
                        { id: 'gbk', label: 'GBK' },
                      ] as const
                    ).map((cs) => {
                      const active = normalizeCharsetValue(draft.charset) === cs.id;
                      return (
                        <button
                          key={cs.id}
                          type="button"
                          onClick={() => updateDraftField('charset', cs.id)}
                          className="min-h-[40px] rounded-xl border text-[13px] font-medium"
                          style={{
                            backgroundColor: active ? c.accentSoft : c.input,
                            borderColor: active ? c.accent : c.border,
                            color: active ? c.accent : c.secondary,
                          }}
                        >
                          {cs.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {draft.searchMethod.toUpperCase() === 'POST' && (
                <EditorField
                  label="POST 表单参数 (%s 代表关键词)"
                  value={draft.searchParams}
                  placeholder="searchkey=%s&submit=搜索"
                  mono
                  onChange={(v) => updateDraftField('searchParams', v)}
                  bg={c.input}
                  border={c.border}
                  text={c.text}
                  muted={c.muted}
                />
              )}
            </section>

            {/* Section 2: Extraction Rules */}
            <section
              className="rounded-2xl border p-3.5 space-y-3"
              style={{ backgroundColor: c.card, borderColor: c.border }}
            >
              <div className="space-y-0.5">
                <h3 className="text-[14px] font-bold">提取规则</h3>
                <p className="text-[11px]" style={{ color: c.muted }}>
                  支持 CSS 选择器（如 .list a::attr(href)）及 XPath（如 //div[@id=&apos;content&apos;]）
                </p>
              </div>

              <EditorField
                label="书名规则 (bookNameRule)"
                value={draft.bookNameRule}
                mono
                onChange={(v) => updateDraftField('bookNameRule', v)}
                bg={c.input}
                border={c.border}
                text={c.text}
                muted={c.muted}
              />
              <EditorField
                label="书籍链接规则 (bookUrlRule)"
                value={draft.bookUrlRule}
                mono
                onChange={(v) => updateDraftField('bookUrlRule', v)}
                bg={c.input}
                border={c.border}
                text={c.text}
                muted={c.muted}
              />
              <EditorField
                label="作者规则 (bookAuthorRule)"
                value={draft.bookAuthorRule}
                mono
                onChange={(v) => updateDraftField('bookAuthorRule', v)}
                bg={c.input}
                border={c.border}
                text={c.text}
                muted={c.muted}
              />
              <EditorField
                label="详情页 → 目录页规则 (chapterPageRule，可选)"
                value={draft.chapterPageRule}
                mono
                onChange={(v) => updateDraftField('chapterPageRule', v)}
                bg={c.input}
                border={c.border}
                text={c.text}
                muted={c.muted}
              />
              <EditorField
                label="章节标题规则 (chapterTitleRule)"
                value={draft.chapterTitleRule}
                mono
                onChange={(v) => updateDraftField('chapterTitleRule', v)}
                bg={c.input}
                border={c.border}
                text={c.text}
                muted={c.muted}
              />
              <EditorField
                label="章节链接规则 (chapterUrlRule)"
                value={draft.chapterUrlRule}
                mono
                onChange={(v) => updateDraftField('chapterUrlRule', v)}
                bg={c.input}
                border={c.border}
                text={c.text}
                muted={c.muted}
              />
              <EditorField
                label="正文规则 (contentRule)"
                value={draft.contentRule}
                mono
                onChange={(v) => updateDraftField('contentRule', v)}
                bg={c.input}
                border={c.border}
                text={c.text}
                muted={c.muted}
              />
              <EditorField
                label="正文过滤正则 (contentFilterRegex，可选)"
                value={draft.contentFilterRegex}
                placeholder="例如：请记住本书首发域名.*$"
                error={validationErrors.contentFilterRegex}
                mono
                onChange={(v) => updateDraftField('contentFilterRegex', v)}
                bg={c.input}
                border={c.border}
                text={c.text}
                muted={c.muted}
              />
            </section>

            {/* Section 3: Built-in Rule Tester */}
            <section
              className="rounded-2xl border p-3.5 space-y-3"
              style={{ backgroundColor: c.card, borderColor: c.border }}
            >
              <div className="flex items-center gap-2">
                <FlaskConical className="w-4 h-4 shrink-0" style={{ color: c.accent }} />
                <h3 className="text-[14px] font-bold">实时规则测试</h3>
              </div>

              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    { id: 'content', label: '测试正文' },
                    { id: 'toc', label: '测试目录' },
                  ] as const
                ).map((m) => {
                  const active = testMode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setTestMode(m.id)}
                      className="min-h-[40px] rounded-xl border text-[13px] font-medium"
                      style={{
                        backgroundColor: active ? c.accentSoft : c.input,
                        borderColor: active ? c.accent : c.border,
                        color: active ? c.accent : c.secondary,
                      }}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>

              <p className="text-[11px] font-mono truncate" style={{ color: c.muted }}>
                规则：{(testMode === 'toc' ? draft.chapterTitleRule : draft.contentRule) || '（未填写）'}
              </p>

              <input
                type="url"
                value={testUrl}
                onChange={(e) => setTestUrl(e.target.value)}
                placeholder="输入待测试网页 URL（https://...）"
                className="w-full min-h-[42px] px-3 rounded-xl border font-mono text-[13px] outline-none"
                style={{ backgroundColor: c.input, borderColor: c.border, color: c.text }}
              />

              <button
                type="button"
                onClick={() => void handleRunRuleTest()}
                disabled={testing}
                className="w-full min-h-[44px] rounded-xl text-[14px] font-semibold flex items-center justify-center gap-2 disabled:opacity-55"
                style={{ backgroundColor: c.accent, color: '#FFFFFF' }}
              >
                {testing && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{testing ? '抓取测试中…' : '立即测试'}</span>
              </button>

              {testPreview && (
                <div
                  className="rounded-xl border p-3 font-mono text-[12px] max-h-56 overflow-y-auto no-scrollbar whitespace-pre-wrap break-words space-y-1.5"
                  style={{
                    backgroundColor: c.input,
                    borderColor: testPreview.ok
                      ? 'rgba(16, 185, 129, 0.5)'
                      : 'rgba(239, 68, 68, 0.5)',
                  }}
                >
                  <div
                    className="font-semibold flex items-center gap-1.5"
                    style={{ color: testPreview.ok ? '#10B981' : '#EF4444' }}
                  >
                    {testPreview.ok ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        <span>
                          {testPreview.title || '提取成功'}
                          {testPreview.itemsCount > 0 ? `（共 ${testPreview.itemsCount} 项）` : ''}
                        </span>
                      </>
                    ) : (
                      <>
                        <XCircle className="w-3.5 h-3.5 shrink-0" />
                        <span>{testPreview.error || testPreview.title || '提取失败'}</span>
                      </>
                    )}
                  </div>
                  {testPreview.sampleItems.length > 0 && (
                    <div className="leading-relaxed" style={{ color: c.text }}>
                      {testPreview.sampleItems.join('\n')}
                    </div>
                  )}
                  {testPreview.sampleText && (
                    <div className="leading-relaxed" style={{ color: c.text }}>
                      {testPreview.sampleText}
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Footer actions */}
            <div className="grid grid-cols-2 gap-2.5 pt-1 pb-6">
              <button
                type="button"
                onClick={handleDuplicateDraft}
                className="min-h-[44px] rounded-xl border text-[13px] font-medium flex items-center justify-center gap-1.5 active:opacity-80"
                style={{ backgroundColor: c.card, borderColor: c.border, color: c.text }}
              >
                <Copy className="w-4 h-4" />
                <span>复制模板</span>
              </button>
              <button
                type="button"
                onClick={() => setDeleteTarget(draft)}
                disabled={!draftExistsInStore}
                className="min-h-[44px] rounded-xl border text-[13px] font-medium flex items-center justify-center gap-1.5 disabled:opacity-40 active:opacity-80"
                style={{
                  backgroundColor: 'rgba(239, 68, 68, 0.1)',
                  borderColor: 'rgba(239, 68, 68, 0.35)',
                  color: '#EF4444',
                }}
              >
                <Trash2 className="w-4 h-4" />
                <span>删除书源</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Import / Export Sheet */}
      <MobileSheet
        open={showImportSheet}
        onClose={() => setShowImportSheet(false)}
        title="导入 / 导出书源 JSON"
        surfaceBg={c.card}
        textColor={c.text}
        borderColor={c.border}
      >
        <div className="p-4 space-y-3">
          <p className="text-[12px] leading-relaxed" style={{ color: c.secondary }}>
            粘贴原版 <span className="font-mono">bs.json</span> 或 Reader v4 书源 JSON 数组，点击解析后自动合并到现有书源。
          </p>

          <textarea
            rows={7}
            value={importJson}
            onChange={(e) => {
              setImportJson(e.target.value);
              if (importErr) setImportErr(null);
            }}
            placeholder='[{"title": "新笔趣阁", "host": "https://...", ...}]'
            className="w-full p-3 rounded-xl border font-mono text-[12px] outline-none resize-none"
            style={{ backgroundColor: c.input, borderColor: c.border, color: c.text }}
          />

          {importErr && (
            <p className="text-[12px] text-red-500 leading-snug">{importErr}</p>
          )}

          <button
            type="button"
            onClick={() => void handleImportSubmit()}
            disabled={importing}
            className="w-full min-h-[44px] rounded-xl text-[14px] font-semibold flex items-center justify-center gap-2 disabled:opacity-55"
            style={{ backgroundColor: c.accent, color: '#FFFFFF' }}
          >
            {importing ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Upload className="w-4 h-4" />
            )}
            <span>{importing ? '正在解析导入…' : '解析并合并书源'}</span>
          </button>

          <div className="pt-2 border-t" style={{ borderColor: c.border }}>
            <button
              type="button"
              onClick={() => void handleCopyAllJson()}
              disabled={sources.length === 0}
              className="w-full min-h-[44px] rounded-xl border text-[14px] font-medium flex items-center justify-center gap-2 disabled:opacity-45"
              style={{ backgroundColor: c.input, borderColor: c.border, color: c.text }}
            >
              <Download className="w-4 h-4" />
              <span>复制全部书源 JSON</span>
            </button>
          </div>
        </div>
      </MobileSheet>

      {/* Reset Confirm Sheet */}
      <MobileSheet
        open={showResetConfirm}
        onClose={() => setShowResetConfirm(false)}
        title="重置为默认书源"
        surfaceBg={c.card}
        textColor={c.text}
        borderColor={c.border}
      >
        <div className="p-4 space-y-4">
          <p className="text-[14px] leading-relaxed" style={{ color: c.secondary }}>
            重置将恢复系统默认预设书源，并清除所有自定义新增或修改的书源，确定继续吗？
          </p>
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => setShowResetConfirm(false)}
              className="min-h-[44px] rounded-xl border text-[14px] font-medium"
              style={{ borderColor: c.border, color: c.text }}
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmReset()}
              className="min-h-[44px] rounded-xl text-[14px] font-semibold"
              style={{ backgroundColor: '#EF4444', color: '#FFFFFF' }}
            >
              确认重置
            </button>
          </div>
        </div>
      </MobileSheet>

      {/* Delete Confirm Sheet */}
      <MobileSheet
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        title="删除书源"
        surfaceBg={c.card}
        textColor={c.text}
        borderColor={c.border}
      >
        <div className="p-4 space-y-4">
          <p className="text-[14px] leading-relaxed" style={{ color: c.secondary }}>
            确定要删除书源「{deleteTarget?.name || '未命名书源'}」吗？此操作无法撤销。
          </p>
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => setDeleteTarget(null)}
              className="min-h-[44px] rounded-xl border text-[14px] font-medium"
              style={{ borderColor: c.border, color: c.text }}
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmDelete()}
              className="min-h-[44px] rounded-xl text-[14px] font-semibold"
              style={{ backgroundColor: '#EF4444', color: '#FFFFFF' }}
            >
              确认删除
            </button>
          </div>
        </div>
      </MobileSheet>

      {/* Discard Changes Confirm Sheet */}
      <MobileSheet
        open={showDiscardConfirm}
        onClose={() => setShowDiscardConfirm(false)}
        title="放弃未保存修改"
        surfaceBg={c.card}
        textColor={c.text}
        borderColor={c.border}
      >
        <div className="p-4 space-y-4">
          <p className="text-[14px] leading-relaxed" style={{ color: c.secondary }}>
            当前书源有未保存的编辑内容，返回后将丢失这些修改。
          </p>
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => setShowDiscardConfirm(false)}
              className="min-h-[44px] rounded-xl border text-[14px] font-medium"
              style={{ borderColor: c.border, color: c.text }}
            >
              继续编辑
            </button>
            <button
              type="button"
              onClick={closeEditorImmediately}
              className="min-h-[44px] rounded-xl text-[14px] font-semibold"
              style={{ backgroundColor: '#EF4444', color: '#FFFFFF' }}
            >
              放弃并退出
            </button>
          </div>
        </div>
      </MobileSheet>
    </div>
  );
};

interface EditorFieldProps {
  label: string;
  value: string;
  placeholder?: string;
  error?: string;
  mono?: boolean;
  onChange: (value: string) => void;
  bg: string;
  border: string;
  text: string;
  muted: string;
}

const EditorField: React.FC<EditorFieldProps> = ({
  label,
  value,
  placeholder,
  error,
  mono,
  onChange,
  bg,
  border,
  text,
  muted,
}) => (
  <label className="block space-y-1">
    <span className="text-[12px] font-medium block" style={{ color: muted }}>
      {label}
    </span>
    <input
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className={`w-full min-h-[42px] px-3 rounded-xl border text-[13px] outline-none ${
        mono ? 'font-mono' : ''
      }`}
      style={{
        backgroundColor: bg,
        borderColor: error ? '#EF4444' : border,
        color: text,
      }}
    />
    {error && <span className="block text-[11px] text-red-500">{error}</span>}
  </label>
);
