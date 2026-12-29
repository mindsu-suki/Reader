import React, { useEffect, useState } from 'react';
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
    chapterUrlRule: '.listmain dl dd a::attr(href) | #list dl dd a::attr(href)',
    chapterNextUrlRule: '',
    contentRule: '#content, #chaptercontent, #booktxt',
    contentNextUrlRule: '',
    contentNextKeyword: '下一页',
    contentFilterRegex: '',
  };
}

export const BookSourceModal: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  const {
    activeModal,
    sources,
    setActiveModal,
    setSources,
    resetSources,
    importSources,
    notify,
  } = useReaderStore();

  const [selectedId, setSelectedId] = useState<string | null>(sources[0]?.id ?? null);
  const [draft, setDraft] = useState<BookSource | null>(sources[0] ?? null);
  const [healthMap, setHealthMap] = useState<Record<string, SourceHealthResult>>({});
  const [checkingHealth, setCheckingHealth] = useState(false);

  const [showImport, setShowImport] = useState(false);
  const [importJson, setImportJson] = useState('');

  // Built-in rule tester
  const [testUrl, setTestUrl] = useState('');
  const [testMode, setTestMode] = useState<'toc' | 'content'>('content');
  const [testing, setTesting] = useState(false);
  const [testPreview, setTestPreview] = useState<RuleTestPreview | null>(null);

  useEffect(() => {
    if (!draft && sources.length > 0) {
      setSelectedId(sources[0].id);
      setDraft({ ...sources[0] });
    }
  }, [draft, sources]);

  if (!embedded && activeModal !== 'sources') return null;

  const selectSource = (s: BookSource) => {
    setSelectedId(s.id);
    setDraft({ ...s });
    setTestPreview(null);
  };

  const handleSaveDraft = async () => {
    if (!draft) return;
    const exists = sources.some((s) => s.id === draft.id);
    const next = exists
      ? sources.map((s) => (s.id === draft.id ? draft : s))
      : [draft, ...sources];
    await setSources(next);
    notify(`已保存书源：${draft.name}`, 'success');
  };

  const handleDelete = async (id: string) => {
    const next = sources.filter((s) => s.id !== id);
    await setSources(next);
    if (selectedId === id) {
      setSelectedId(next[0]?.id ?? null);
      setDraft(next[0] ? { ...next[0] } : null);
    }
    notify('已删除书源', 'info');
  };

  const handleNewSource = () => {
    const fresh = createEmptySource();
    setSelectedId(fresh.id);
    setDraft(fresh);
  };

  const handleDuplicate = () => {
    if (!draft) return;
    const copy: BookSource = {
      ...draft,
      id: `custom-${Date.now()}`,
      name: `${draft.name} (副本)`,
      group: '自定义',
    };
    setSelectedId(copy.id);
    setDraft(copy);
  };

  const handleHealthCheck = async () => {
    setCheckingHealth(true);
    try {
      const results = await api.checkAllSourcesHealth();
      const map: Record<string, SourceHealthResult> = {};
      for (const r of results) map[r.sourceId] = r;
      setHealthMap(map);
      const okCount = results.filter((r) => r.ok).length;
      notify(`测速完成：${okCount}/${results.length} 个书源可连通`, okCount > 0 ? 'success' : 'error');
    } catch (err) {
      notify(`测速失败: ${String(err)}`, 'error');
    } finally {
      setCheckingHealth(false);
    }
  };

  const handleImportSubmit = async () => {
    if (!importJson.trim()) return;
    try {
      await importSources(importJson);
      setShowImport(false);
      setImportJson('');
    } catch (err) {
      notify(`导入失败: ${String(err)}`, 'error');
    }
  };

  const handleExportCopy = async () => {
    await navigator.clipboard.writeText(JSON.stringify(sources, null, 2));
    notify('已复制全部书源 JSON 到剪贴板', 'success');
  };

  const handleRunTest = async () => {
    if (!testUrl.trim() || !draft) return;
    setTesting(true);
    setTestPreview(null);
    try {
      const rule = testMode === 'toc' ? draft.chapterTitleRule : draft.contentRule;
      const preview = await api.testBookSourceRule({
        url: testUrl.trim(),
        mode: testMode,
        rule,
        charset: draft.charset,
      });
      setTestPreview(preview);
    } catch (err) {
      setTestPreview({
        ok: false,
        title: '测试异常',
        itemsCount: 0,
        sampleItems: [],
        sampleText: '',
        error: String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const updateDraftField = <K extends keyof BookSource>(key: K, val: BookSource[K]) => {
    if (!draft) return;
    setDraft({ ...draft, [key]: val });
  };

  const body = (
    <div
      onClick={(e) => e.stopPropagation()}
      className={
        embedded
          ? 'w-full h-full flex flex-col overflow-hidden text-xs'
          : 'w-full max-w-5xl h-[84vh] flex flex-col rounded-lg border shadow-2xl overflow-hidden text-xs'
      }
      style={{
        backgroundColor: 'var(--bg-elevated)',
        borderColor: 'var(--border-strong)',
        color: 'var(--fg-primary)',
      }}
    >
      {/* Header toolbar */}
      <div
        className="px-4 py-2.5 border-b flex items-center justify-between gap-2 shrink-0"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="flex items-center gap-2">
          <Database className="w-4 h-4" style={{ color: 'var(--accent)' }} />
          <span className="font-semibold text-sm">书源管理 & 规则调试器</span>
          <span className="text-[11px] hidden sm:inline" style={{ color: 'var(--fg-muted)' }}>
            兼容 CSS 与原版 bs.json XPath
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => void handleHealthCheck()}
            disabled={checkingHealth}
            className="px-2.5 py-1 rounded border hover:bg-[var(--bg-hover)] flex items-center gap-1"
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
            onClick={() => void resetSources()}
            className="px-2.5 py-1 rounded border hover:bg-[var(--bg-hover)] flex items-center gap-1"
            style={{ borderColor: 'var(--border-strong)' }}
            title="恢复默认笔趣阁等预设书源"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>重置预设</span>
          </button>
          {!embedded && (
            <button
              onClick={() => setActiveModal(null)}
              className="p-1 rounded hover:bg-[var(--bg-hover)] ml-1"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

        {/* Optional Import Panel */}
        {showImport && (
          <div
            className="p-3 border-b space-y-2 shrink-0"
            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border)' }}
          >
            <div className="flex items-center justify-between">
              <span className="font-medium">
                粘贴书源 JSON（兼容原版 binbyu/Reader 的 misc/bs.json 或 v4 书源格式）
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
            <button
              onClick={() => void handleImportSubmit()}
              className="px-3 py-1.5 rounded font-medium"
              style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
            >
              解析并合并书源
            </button>
          </div>
        )}

        {/* Main Split Layout */}
        <div className="flex-1 flex overflow-hidden">
          {/* Left Source List */}
          <div
            className="w-64 shrink-0 border-r flex flex-col overflow-hidden"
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
                        void handleDelete(s.id);
                      }}
                      className="opacity-0 group-hover:opacity-100 p-1 hover:text-red-400"
                      title="删除"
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
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    <h3 className="font-semibold text-sm">{draft.name}</h3>
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={draft.enabled}
                        onChange={(e) => updateDraftField('enabled', e.target.checked)}
                      />
                      <span>启用该书源</span>
                    </label>
                  </div>
                  <button
                    onClick={() => void handleSaveDraft()}
                    className="px-3.5 py-1.5 rounded font-medium flex items-center gap-1.5"
                    style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>保存书源</span>
                  </button>
                </div>

                {/* Basic fields */}
                <div className="grid grid-cols-2 gap-3">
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
                    <div className="col-span-2">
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
                  <div className="grid grid-cols-2 gap-2.5">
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
                  <div className="flex gap-2">
                    <select
                      value={testMode}
                      onChange={(e) => setTestMode(e.target.value as 'toc' | 'content')}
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
                      className="flex-1 px-2.5 py-1.5 rounded border font-mono outline-none"
                      style={{
                        backgroundColor: 'var(--bg-editor)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--fg-primary)',
                      }}
                    />
                    <button
                      onClick={() => void handleRunTest()}
                      disabled={testing}
                      className="px-3 py-1.5 rounded font-medium flex items-center gap-1"
                      style={{ backgroundColor: 'var(--accent)', color: '#fff' }}
                    >
                      {testing && <Loader2 className="w-3 h-3 animate-spin" />}
                      <span>立即测试</span>
                    </button>
                  </div>

                  {testPreview && (
                    <div
                      className="p-2.5 rounded border font-mono text-[11px] max-h-44 overflow-y-auto whitespace-pre-wrap"
                      style={{
                        backgroundColor: 'var(--bg-editor)',
                        borderColor: testPreview.ok ? '#57965C' : '#E06C75',
                      }}
                    >
                      <div className="font-semibold mb-1" style={{ color: testPreview.ok ? '#57965C' : '#E06C75' }}>
                        {testPreview.ok ? `✓ ${testPreview.title}` : `✗ ${testPreview.error || '提取失败'}`}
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
      className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-4"
      onClick={() => setActiveModal(null)}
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
}> = ({ label, value, onChange, mono }) => (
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
        borderColor: 'var(--border-strong)',
        color: 'var(--fg-primary)',
      }}
    />
  </label>
);
