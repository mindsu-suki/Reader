import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronRight,
  ClipboardPaste,
  Download,
  Eye,
  EyeOff,
  Filter,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Sparkles,
  Timer,
  Trash2,
  Type,
  Unlink2,
  X,
  XCircle,
} from 'lucide-react';
import { api } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';
import {
  AiModelInfo,
  AiProviderPreset,
  AiTestResult,
  AppSettings,
  AutoPageMode,
  CleanRule,
  MobilePageTurnMode,
} from '../../types/reader';
import {
  AI_PROVIDER_PRESETS,
  formatTokenCount,
  isAiConfigured,
  isLocalAiBaseUrl,
} from '../../utils/aiHelpers';
import { computeAutoPageSchedule, describeAutoReadMode } from '../../utils/autoRead';
import {
  BURN_IN_PRESETS,
  describeBurnInProtection,
  getBurnInPresetPatch,
} from '../../utils/burnInProtection';
import { PixelRefreshOverlay } from '../../components/common/PixelRefreshOverlay';
import { buildAiEndpointPreview, normalizeAndValidateAiBaseUrl } from '../../utils/aiBaseUrlMobile';
import {
  MOBILE_READING_THEMES,
  getAppChromeColors,
  getMobileTheme,
} from '../mobileThemes';
import { resolveMobilePadding } from '../mobileFonts';
import { MobileFontPicker } from '../components/MobileFontPicker';
import { MobileSheet } from '../components/MobileSheet';

export interface MobileProfileViewProps {
  isDark: boolean;
  focusAiSettingsNonce?: number;
  backHandlerRef?: React.MutableRefObject<(() => boolean) | null>;
}

type ProfileSubPage = 'ai' | 'reading' | 'autoread' | 'oled' | 'cleaner' | 'advanced';

const SUB_PAGE_TITLES: Record<ProfileSubPage, string> = {
  ai: 'AI 伴读与网关设置',
  reading: '阅读外观与翻页',
  autoread: '自动阅读策略',
  oled: 'OLED 防烧屏保护',
  cleaner: '正文去广告净化',
  advanced: '网络、分章正则与导出',
};

function normalizeAiBaseUrl(raw: string): string {
  const res = normalizeAndValidateAiBaseUrl(raw);
  return res.ok ? res.value : '';
}

function validateAiBaseUrl(raw: string): string | null {
  if (!raw.trim()) return null;
  const res = normalizeAndValidateAiBaseUrl(raw);
  return res.ok ? null : res.error;
}

const AI_BATCH_OPTIONS: ReadonlyArray<{ value: 1 | 3 | 5; label: string; hint: string }> = [
  { value: 1, label: '每 1 章', hint: '读完即沉淀' },
  { value: 3, label: '每 3 章', hint: '均衡推荐' },
  { value: 5, label: '每 5 章', hint: '省 Token' },
];

const AI_DAILY_LIMIT_PRESETS: ReadonlyArray<{ label: string; value: number }> = [
  { label: '50', value: 50 },
  { label: '100', value: 100 },
  { label: '300', value: 300 },
  { label: '不限', value: 0 },
];

function validateProxyUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (!['http:', 'https:', 'socks4:', 'socks5:', 'socks5h:'].includes(u.protocol)) {
      return '代理仅支持 http://、https:// 或 socks5:// 协议';
    }
    if (!u.hostname) {
      return '代理地址缺少主机名';
    }
    return null;
  } catch {
    return '代理地址格式无效，例如 http://127.0.0.1:7890';
  }
}

const PAGE_TURN_OPTIONS: ReadonlyArray<{ id: MobilePageTurnMode; label: string }> = [
  { id: 'slide', label: '左右平滑' },
  { id: 'cover', label: '覆盖仿真' },
  { id: 'scroll', label: '上下滚动' },
  { id: 'none', label: '无动画' },
];

const LINE_HEIGHT_PRESETS: ReadonlyArray<{ label: string; value: number }> = [
  { label: '紧凑 1.55', value: 1.55 },
  { label: '适中 1.85', value: 1.85 },
  { label: '舒朗 2.15', value: 2.15 },
];

const AUTO_READ_MODES: ReadonlyArray<{ id: AutoPageMode; title: string; desc: string }> = [
  { id: 'fixed', title: '固定时间', desc: '每页按固定秒数翻页' },
  { id: 'chars', title: '按字数智能', desc: '按有效字数与语速估算' },
  { id: 'lines', title: '按行数计算', desc: '按完整显示行数计算' },
];

const CHAR_SPEED_PRESETS: ReadonlyArray<{ label: string; val: number }> = [
  { label: '300', val: 300 },
  { label: '450', val: 450 },
  { label: '650', val: 650 },
  { label: '900', val: 900 },
];

export const MobileProfileView: React.FC<MobileProfileViewProps> = ({
  isDark,
  focusAiSettingsNonce,
  backHandlerRef,
}) => {
  const c = getAppChromeColors(isDark);
  const {
    dataDir,
    settings,
    books,
    sources,
    activeBookId,
    exportingBook,
    aiUsage,
    memoryCountsByBook,
    updateSettings,
    exportActiveBook,
    refreshAiUsage,
    clearAllAiCache,
    notify,
  } = useReaderStore();

  // Navigation state: null = root hub; otherwise dedicated full-screen slide-over sub-page
  const [activeSubPage, setActiveSubPage] = useState<ProfileSubPage | null>(null);
  const [subPageEntered, setSubPageEntered] = useState(false);
  const [pixelRefreshOpen, setPixelRefreshOpen] = useState(false);
  const profileMobilePadding = useMemo(
    () => resolveMobilePadding(settings),
    [settings.mobilePaddingX, settings.mobilePaddingLeft, settings.mobilePaddingRight],
  );
  const [syncProfilePadding, setSyncProfilePadding] = useState(
    () => profileMobilePadding.left === profileMobilePadding.right,
  );

  // AI settings drafts
  const [aiBaseUrlDraft, setAiBaseUrlDraft] = useState(settings.aiBaseUrl);
  const [aiApiKeyDraft, setAiApiKeyDraft] = useState(settings.aiApiKey);
  const [aiModelDraft, setAiModelDraft] = useState(settings.aiModel);
  const [aiMemoryModelDraft, setAiMemoryModelDraft] = useState(settings.aiMemoryModel);
  const [aiDraftsDirty, setAiDraftsDirty] = useState(false);
  const [aiBaseUrlErr, setAiBaseUrlErr] = useState<string | null>(null);
  const [showApiKey, setShowApiKey] = useState(false);

  const [aiDailyLimitDraft, setAiDailyLimitDraft] = useState(String(settings.aiDailyCallLimit));
  const [aiDailyLimitDirty, setAiDailyLimitDirty] = useState(false);
  const [customDailyLimitOpen, setCustomDailyLimitOpen] = useState(false);

  // AI picker sheets state
  const [presetPickerOpen, setPresetPickerOpen] = useState(false);
  const [modelPickerTarget, setModelPickerTarget] = useState<'main' | 'memory' | null>(null);
  const [modelSearchQuery, setModelSearchQuery] = useState('');
  const [customModelDraft, setCustomModelDraft] = useState('');

  // AI gateway actions state
  const [fetchedModels, setFetchedModels] = useState<AiModelInfo[]>([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsErr, setModelsErr] = useState<string | null>(null);

  const [testingAi, setTestingAi] = useState(false);
  const [aiTestResult, setAiTestResult] = useState<AiTestResult | null>(null);
  const [aiTestErr, setAiTestErr] = useState<string | null>(null);

  const [refreshingUsage, setRefreshingUsage] = useState(false);
  const [confirmClearCache, setConfirmClearCache] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);

  // Custom ad clean rule form
  const [newRuleName, setNewRuleName] = useState('');
  const [newRulePattern, setNewRulePattern] = useState('');
  const [newRuleRegex, setNewRuleRegex] = useState(false);
  const [newRuleErr, setNewRuleErr] = useState<string | null>(null);

  // Network & chapter regex drafts
  const [proxyDraft, setProxyDraft] = useState(settings.proxyUrl);
  const [proxyDirty, setProxyDirty] = useState(false);
  const [proxyErr, setProxyErr] = useState<string | null>(null);
  const [chapterRegexDraft, setChapterRegexDraft] = useState(settings.chapterRegex);
  const [chapterRegexDirty, setChapterRegexDirty] = useState(false);
  const [chapterRegexErr, setChapterRegexErr] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const aiModelsSeqRef = useRef(0);
  const aiTestSeqRef = useRef(0);
  const aiUsageSeqRef = useRef(0);
  const aiClearSeqRef = useRef(0);
  const lastFocusNonceRef = useRef<number>(0);

  const aiFlushRef = useRef({
    baseUrl: aiBaseUrlDraft,
    apiKey: aiApiKeyDraft,
    model: aiModelDraft,
    memoryModel: aiMemoryModelDraft,
    dirty: aiDraftsDirty,
    dailyLimit: aiDailyLimitDraft,
    dailyLimitDirty: aiDailyLimitDirty,
  });
  aiFlushRef.current = {
    baseUrl: aiBaseUrlDraft,
    apiKey: aiApiKeyDraft,
    model: aiModelDraft,
    memoryModel: aiMemoryModelDraft,
    dirty: aiDraftsDirty,
    dailyLimit: aiDailyLimitDraft,
    dailyLimitDirty: aiDailyLimitDirty,
  };
  const proxyFlushRef = useRef({ draft: proxyDraft, dirty: proxyDirty });
  proxyFlushRef.current = { draft: proxyDraft, dirty: proxyDirty };
  const chapterRegexFlushRef = useRef({ draft: chapterRegexDraft, dirty: chapterRegexDirty });
  chapterRegexFlushRef.current = { draft: chapterRegexDraft, dirty: chapterRegexDirty };

  const flushDirtyDrafts = useCallback(() => {
    const storeState = useReaderStore.getState();

    const aiSnap = aiFlushRef.current;
    if (aiSnap.dirty && !validateAiBaseUrl(aiSnap.baseUrl)) {
      const nextBaseUrl = normalizeAiBaseUrl(aiSnap.baseUrl);
      const nextApiKey = aiSnap.apiKey.trim();
      const nextModel = aiSnap.model.trim();
      const nextMemoryModel = aiSnap.memoryModel.trim();
      const patch: Partial<AppSettings> = {};
      if (nextBaseUrl !== storeState.settings.aiBaseUrl) patch.aiBaseUrl = nextBaseUrl;
      if (nextApiKey !== storeState.settings.aiApiKey) patch.aiApiKey = nextApiKey;
      if (nextModel !== storeState.settings.aiModel) patch.aiModel = nextModel;
      if (nextMemoryModel !== storeState.settings.aiMemoryModel) {
        patch.aiMemoryModel = nextMemoryModel;
      }
      aiFlushRef.current.dirty = false;
      if (Object.keys(patch).length === 0) {
        if (mountedRef.current) setAiDraftsDirty(false);
      } else {
        void storeState.updateSettings(patch).then((ok) => {
          if (!ok) {
            aiFlushRef.current.dirty = true;
            return;
          }
          if (mountedRef.current) {
            setAiBaseUrlDraft(nextBaseUrl);
            setAiApiKeyDraft(nextApiKey);
            setAiModelDraft(nextModel);
            setAiMemoryModelDraft(nextMemoryModel);
            setAiDraftsDirty(false);
          }
        });
      }
    }

    if (aiSnap.dailyLimitDirty) {
      const parsed = Math.floor(Number(aiSnap.dailyLimit.trim()));
      aiFlushRef.current.dailyLimitDirty = false;
      if (Number.isFinite(parsed)) {
        const clamped = Math.max(0, Math.min(10000, parsed));
        if (clamped !== storeState.settings.aiDailyCallLimit) {
          void storeState.updateSettings({ aiDailyCallLimit: clamped }).then((ok) => {
            if (!ok) {
              aiFlushRef.current.dailyLimitDirty = true;
              return;
            }
            if (mountedRef.current) {
              setAiDailyLimitDraft(String(clamped));
              setAiDailyLimitDirty(false);
            }
          });
        } else if (mountedRef.current) {
          setAiDailyLimitDirty(false);
        }
      }
    }

    const proxySnap = proxyFlushRef.current;
    if (proxySnap.dirty) {
      const trimmedProxy = proxySnap.draft.trim();
      if (!validateProxyUrl(trimmedProxy) && trimmedProxy !== storeState.settings.proxyUrl) {
        void storeState.updateSettings({ proxyUrl: trimmedProxy });
      }
    }

    const chapterSnap = chapterRegexFlushRef.current;
    if (chapterSnap.dirty) {
      const trimmedRegex = chapterSnap.draft.trim();
      if (!trimmedRegex) {
        if (storeState.settings.chapterRegex !== '') {
          void storeState.updateSettings({ chapterRegex: '' });
        }
      } else {
        void api.validateRegexPattern(trimmedRegex).then((err) => {
          if (!err) {
            const latest = useReaderStore.getState();
            if (trimmedRegex !== latest.settings.chapterRegex) {
              void latest.updateSettings({ chapterRegex: trimmedRegex });
            }
          }
        });
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void refreshAiUsage();
    return () => {
      mountedRef.current = false;
      aiModelsSeqRef.current += 1;
      aiTestSeqRef.current += 1;
      aiUsageSeqRef.current += 1;
      aiClearSeqRef.current += 1;
      flushDirtyDrafts();
    };
  }, [flushDirtyDrafts, refreshAiUsage]);

  useEffect(() => {
    if (!proxyDirty) {
      setProxyDraft(settings.proxyUrl);
      setProxyErr(null);
    }
  }, [settings.proxyUrl, proxyDirty]);

  useEffect(() => {
    if (!chapterRegexDirty) {
      setChapterRegexDraft(settings.chapterRegex);
      setChapterRegexErr(null);
    }
  }, [settings.chapterRegex, chapterRegexDirty]);

  useEffect(() => {
    if (!aiDraftsDirty) {
      setAiBaseUrlDraft(settings.aiBaseUrl);
      setAiApiKeyDraft(settings.aiApiKey);
      setAiModelDraft(settings.aiModel);
      setAiMemoryModelDraft(settings.aiMemoryModel);
      setAiBaseUrlErr(null);
    }
  }, [
    settings.aiBaseUrl,
    settings.aiApiKey,
    settings.aiModel,
    settings.aiMemoryModel,
    aiDraftsDirty,
  ]);

  useEffect(() => {
    if (!aiDailyLimitDirty) {
      setAiDailyLimitDraft(String(settings.aiDailyCallLimit));
    }
  }, [settings.aiDailyCallLimit, aiDailyLimitDirty]);

  useEffect(() => {
    if (!activeSubPage) {
      setSubPageEntered(false);
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      if (mountedRef.current) setSubPageEntered(true);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [activeSubPage]);

  // Direct jump from Reader AI Sheet -> 「前往 AI 网关设置」
  useEffect(() => {
    if (
      focusAiSettingsNonce &&
      focusAiSettingsNonce > 0 &&
      focusAiSettingsNonce !== lastFocusNonceRef.current
    ) {
      lastFocusNonceRef.current = focusAiSettingsNonce;
      setActiveSubPage('ai');
      void refreshAiUsage();
    }
  }, [focusAiSettingsNonce, refreshAiUsage]);

  const closeSubPage = useCallback(() => {
    flushDirtyDrafts();
    setModelPickerTarget(null);
    setPresetPickerOpen(false);
    setConfirmClearCache(false);
    setActiveSubPage(null);
  }, [flushDirtyDrafts]);

  const openSubPage = useCallback(
    (page: ProfileSubPage) => {
      setModelPickerTarget(null);
      setPresetPickerOpen(false);
      setConfirmClearCache(false);
      if (page === 'ai') {
        void refreshAiUsage();
      }
      setActiveSubPage(page);
    },
    [refreshAiUsage],
  );

  // Android hardware Back handler for pixel refresh / layered sheets / inline confirm / active sub-page
  useEffect(() => {
    if (!backHandlerRef) return;
    if (!activeSubPage && !pixelRefreshOpen) {
      backHandlerRef.current = null;
      return;
    }
    backHandlerRef.current = () => {
      if (pixelRefreshOpen) {
        setPixelRefreshOpen(false);
        return true;
      }
      if (modelPickerTarget !== null) {
        setModelPickerTarget(null);
        return true;
      }
      if (presetPickerOpen) {
        setPresetPickerOpen(false);
        return true;
      }
      if (activeSubPage === 'ai' && confirmClearCache) {
        setConfirmClearCache(false);
        return true;
      }
      if (activeSubPage) {
        closeSubPage();
        return true;
      }
      return false;
    };
    return () => {
      backHandlerRef.current = null;
    };
  }, [
    backHandlerRef,
    activeSubPage,
    pixelRefreshOpen,
    modelPickerTarget,
    presetPickerOpen,
    confirmClearCache,
    closeSubPage,
  ]);

  // Derived summaries for clean hub rows
  const customCleanRules = useMemo(
    () => (Array.isArray(settings.customCleanRules) ? settings.customCleanRules : []),
    [settings.customCleanRules],
  );
  const currentTheme = getMobileTheme(settings.mobileThemeId);
  const aiReady = useMemo(() => isAiConfigured(settings), [settings]);
  const aiDraftIsLocal = useMemo(() => isLocalAiBaseUrl(aiBaseUrlDraft), [aiBaseUrlDraft]);
  const aiBaseUrlPreview = useMemo(() => {
    const trimmed = aiBaseUrlDraft.trim();
    if (!trimmed) return null;
    return buildAiEndpointPreview(trimmed) || null;
  }, [aiBaseUrlDraft]);
  const activePreset = useMemo(() => {
    const normalized = normalizeAiBaseUrl(aiBaseUrlDraft).toLowerCase();
    if (!normalized) return null;
    return (
      AI_PROVIDER_PRESETS.find(
        (p) => p.baseUrl && normalizeAiBaseUrl(p.baseUrl).toLowerCase() === normalized,
      ) ?? null
    );
  }, [aiBaseUrlDraft]);
  const filteredModels = useMemo(() => {
    const q = modelSearchQuery.trim().toLowerCase();
    if (!q) return fetchedModels;
    return fetchedModels.filter(
      (m) =>
        m.id.toLowerCase().includes(q) ||
        (m.displayName || '').toLowerCase().includes(q) ||
        (m.ownedBy || '').toLowerCase().includes(q),
    );
  }, [fetchedModels, modelSearchQuery]);
  const isCustomDailyLimit = ![0, 50, 100, 300].includes(settings.aiDailyCallLimit);
  const showCustomDailyLimitInput = customDailyLimitOpen || isCustomDailyLimit;

  const todayCalls = aiUsage?.todayCalls ?? 0;
  const todayTokens = (aiUsage?.todayPromptTokens ?? 0) + (aiUsage?.todayCompletionTokens ?? 0);
  const totalCalls = aiUsage?.totalCalls ?? 0;
  const totalTokens = (aiUsage?.totalPromptTokens ?? 0) + (aiUsage?.totalCompletionTokens ?? 0);
  const enabledSourcesCount = useMemo(
    () => sources.filter((s) => s.enabled).length,
    [sources],
  );
  const totalMemorizedChapters = useMemo(
    () => Object.values(memoryCountsByBook).reduce((sum, n) => sum + (Number.isFinite(n) ? n : 0), 0),
    [memoryCountsByBook],
  );
  const activeBook = useMemo(
    () => books.find((b) => b.id === activeBookId) ?? null,
    [books, activeBookId],
  );
  const autoPageMode: AutoPageMode =
    settings.autoPageMode === 'chars' || settings.autoPageMode === 'lines'
      ? settings.autoPageMode
      : 'fixed';

  const pageTurnLabel =
    PAGE_TURN_OPTIONS.find((o) => o.id === (settings.mobilePageTurnMode || 'slide'))?.label ??
    '左右平滑';
  const indentLabel = !settings.textIndent
    ? '不缩进'
    : settings.mobileSkipFirstIndent
      ? '首段不空'
      : '全段空两格';

  const aiRowSubtitle = aiReady
    ? `${settings.aiModel || '已配置'} · ${
        settings.aiAutoMemoryEnabled
          ? `自动每${settings.aiAutoMemoryBatchSize}章`
          : '手动沉淀'
      } · 今日 ${formatTokenCount(todayTokens)} Token`
    : '配置 OpenAI 兼容网关、双模型与防剧透 RAG';

  const readingRowSubtitle = `${currentTheme.shortName} · ${pageTurnLabel} · ${settings.mobileFontSize}px · ${indentLabel}`;
  const autoReadRowSubtitle = describeAutoReadMode(settings);
  const oledRowSubtitle = describeBurnInProtection(settings);
  const cleanerRowSubtitle = `${settings.enableBuiltinAdClean ? '内置净化已开' : '内置净化已关'} · ${customCleanRules.length} 条自定义规则`;
  const advancedRowSubtitle = `${settings.proxyUrl ? '已配置代理' : '网络直连'}${
    activeBook ? ` · 可导出《${activeBook.title}》` : ''
  }`;

  // Handlers
  const handleSelectAiPreset = (preset: AiProviderPreset) => {
    setPresetPickerOpen(false);
    if (!preset.baseUrl) {
      return;
    }

    const nextBaseUrl = preset.baseUrl;
    const nextModel = preset.defaultModel || aiModelDraft;
    const nextMemoryModel = preset.defaultMemoryModel || aiMemoryModelDraft;

    const changed =
      normalizeAiBaseUrl(nextBaseUrl) !== normalizeAiBaseUrl(aiBaseUrlDraft) ||
      nextModel !== aiModelDraft ||
      nextMemoryModel !== aiMemoryModelDraft;

    if (!changed) {
      return;
    }

    aiModelsSeqRef.current += 1;
    aiTestSeqRef.current += 1;
    setLoadingModels(false);
    setTestingAi(false);
    setFetchedModels([]);
    setModelsErr(null);
    setAiTestResult(null);
    setAiTestErr(null);
    setAiBaseUrlErr(null);

    setAiBaseUrlDraft(nextBaseUrl);
    setAiModelDraft(nextModel);
    setAiMemoryModelDraft(nextMemoryModel);
    setAiDraftsDirty(true);
    notify(`已填入 ${preset.label} 模板`, 'info');
  };

  const handlePasteApiKey = async () => {
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
        notify('请长按输入框手动粘贴', 'info');
        return;
      }
      const raw = await navigator.clipboard.readText();
      if (!mountedRef.current) return;
      const trimmed = raw.trim();
      if (!trimmed) {
        notify('请长按输入框手动粘贴', 'info');
        return;
      }
      aiModelsSeqRef.current += 1;
      aiTestSeqRef.current += 1;
      setLoadingModels(false);
      setTestingAi(false);
      setFetchedModels([]);
      setModelsErr(null);
      setAiTestResult(null);
      setAiTestErr(null);
      setAiApiKeyDraft(trimmed);
      setAiDraftsDirty(true);
      notify('已粘贴 API Key', 'success');
    } catch {
      if (mountedRef.current) {
        notify('请长按输入框手动粘贴', 'info');
      }
    }
  };

  const applyModelSelection = (target: 'main' | 'memory', rawValue: string) => {
    const chosen = rawValue.trim();
    if (target === 'main') {
      if (!chosen) return;
      if (chosen !== aiModelDraft) {
        aiTestSeqRef.current += 1;
        setTestingAi(false);
        setAiTestResult(null);
        setAiTestErr(null);
      }
      setAiModelDraft(chosen);
      setAiDraftsDirty(true);
    } else {
      setAiMemoryModelDraft(chosen);
      setAiDraftsDirty(true);
    }
    setModelPickerTarget(null);
  };

  const commitAiSettings = async (options?: {
    silentIfUnchanged?: boolean;
    overrides?: Partial<{
      baseUrl: string;
      apiKey: string;
      model: string;
      memoryModel: string;
    }>;
  }) => {
    const rawBase = options?.overrides?.baseUrl ?? aiBaseUrlDraft;
    const rawKey = options?.overrides?.apiKey ?? aiApiKeyDraft;
    const rawModel = options?.overrides?.model ?? aiModelDraft;
    const rawMemoryModel = options?.overrides?.memoryModel ?? aiMemoryModelDraft;

    const err = validateAiBaseUrl(rawBase);
    setAiBaseUrlErr(err);
    if (err) {
      notify(err, 'error');
      return;
    }

    const nextBaseUrl = normalizeAiBaseUrl(rawBase);
    const nextApiKey = rawKey.trim();
    const nextModel = rawModel.trim();
    const nextMemoryModel = rawMemoryModel.trim();
    const current = useReaderStore.getState().settings;
    const unchanged =
      nextBaseUrl === current.aiBaseUrl &&
      nextApiKey === current.aiApiKey &&
      nextModel === current.aiModel &&
      nextMemoryModel === current.aiMemoryModel;

    if (unchanged) {
      setAiBaseUrlDraft(nextBaseUrl);
      setAiApiKeyDraft(nextApiKey);
      setAiModelDraft(nextModel);
      setAiMemoryModelDraft(nextMemoryModel);
      setAiDraftsDirty(false);
      if (!options?.silentIfUnchanged) {
        notify('AI 配置已是最新', 'info');
      }
      return;
    }

    const ok = await updateSettings({
      aiBaseUrl: nextBaseUrl,
      aiApiKey: nextApiKey,
      aiModel: nextModel,
      aiMemoryModel: nextMemoryModel,
    });
    if (ok && mountedRef.current) {
      setAiBaseUrlDraft(nextBaseUrl);
      setAiApiKeyDraft(nextApiKey);
      setAiModelDraft(nextModel);
      setAiMemoryModelDraft(nextMemoryModel);
      setAiDraftsDirty(false);
      notify(nextBaseUrl ? 'AI 配置已保存' : '已清空 AI 接口地址', 'success');
    }
  };

  const handleFetchAiModels = async (options?: { silent?: boolean }) => {
    if (loadingModels) return;
    const err = validateAiBaseUrl(aiBaseUrlDraft);
    setAiBaseUrlErr(err);
    if (err) {
      if (!options?.silent) notify(err, 'error');
      return;
    }
    const baseUrl = normalizeAiBaseUrl(aiBaseUrlDraft);
    if (!baseUrl) {
      setAiBaseUrlErr('请先填写 API Base URL');
      if (!options?.silent) notify('请先填写 API Base URL', 'error');
      return;
    }
    const seq = ++aiModelsSeqRef.current;
    setLoadingModels(true);
    setModelsErr(null);
    try {
      const list = await api.aiListModels(baseUrl, aiApiKeyDraft.trim());
      if (!mountedRef.current || seq !== aiModelsSeqRef.current) return;
      setFetchedModels(list);
      if (list.length === 0) {
        setModelsErr('接口未返回可用模型，请手动输入模型 ID');
      } else if (!options?.silent) {
        notify(`已拉取 ${list.length} 个可用模型`, 'success');
      }
    } catch (e) {
      if (!mountedRef.current || seq !== aiModelsSeqRef.current) return;
      const msg = e instanceof Error ? e.message : String(e);
      setModelsErr(msg);
      if (!options?.silent) {
        notify(`拉取模型失败：${msg}`, 'error');
      }
    } finally {
      if (mountedRef.current && seq === aiModelsSeqRef.current) {
        setLoadingModels(false);
      }
    }
  };

  const openModelPicker = (target: 'main' | 'memory') => {
    setModelSearchQuery('');
    setCustomModelDraft(target === 'main' ? aiModelDraft : aiMemoryModelDraft);
    setModelPickerTarget(target);
    if (
      fetchedModels.length === 0 &&
      aiBaseUrlDraft.trim() &&
      !validateAiBaseUrl(aiBaseUrlDraft) &&
      !loadingModels
    ) {
      void handleFetchAiModels({ silent: true });
    }
  };

  const handleTestAiConnection = async () => {
    if (testingAi) return;
    const err = validateAiBaseUrl(aiBaseUrlDraft);
    setAiBaseUrlErr(err);
    if (err) {
      notify(err, 'error');
      return;
    }
    const baseUrl = normalizeAiBaseUrl(aiBaseUrlDraft);
    const apiKey = aiApiKeyDraft.trim();
    const model = aiModelDraft.trim();
    if (!baseUrl) {
      setAiBaseUrlErr('请先填写 API Base URL');
      notify('请先填写 API Base URL', 'error');
      return;
    }
    if (!model) {
      setAiTestErr('请先填写或选择主模型');
      notify('请先填写或选择主模型', 'error');
      return;
    }
    const seq = ++aiTestSeqRef.current;
    setTestingAi(true);
    setAiTestResult(null);
    setAiTestErr(null);
    try {
      const res = await api.aiTestConnection(baseUrl, apiKey, model);
      if (!mountedRef.current || seq !== aiTestSeqRef.current) return;
      setAiTestResult(res);
      void refreshAiUsage();
      if (res.ok) {
        const latestSnap = aiFlushRef.current;
        const currentSettings = useReaderStore.getState().settings;
        const nextMemoryModel = latestSnap.memoryModel.trim();
        const patch: Partial<AppSettings> = {};
        if (baseUrl !== currentSettings.aiBaseUrl) patch.aiBaseUrl = baseUrl;
        if (apiKey !== currentSettings.aiApiKey) patch.aiApiKey = apiKey;
        if (model !== currentSettings.aiModel) patch.aiModel = model;
        if (nextMemoryModel !== currentSettings.aiMemoryModel) {
          patch.aiMemoryModel = nextMemoryModel;
        }
        const hasDiff = Object.keys(patch).length > 0;
        if (latestSnap.dirty && hasDiff) {
          const saved = await updateSettings(patch);
          if (!mountedRef.current || seq !== aiTestSeqRef.current) return;
          if (saved) {
            setAiBaseUrlDraft(baseUrl);
            setAiApiKeyDraft(apiKey);
            setAiModelDraft(model);
            if (aiFlushRef.current.memoryModel.trim() === nextMemoryModel) {
              setAiMemoryModelDraft(nextMemoryModel);
              setAiDraftsDirty(false);
            }
            notify(`连接成功并已保存 (${res.latencyMs}ms)`, 'success');
          } else {
            notify(`连接成功 (${res.latencyMs}ms)`, 'success');
          }
        } else {
          if (latestSnap.dirty && !hasDiff) {
            setAiBaseUrlDraft(baseUrl);
            setAiApiKeyDraft(apiKey);
            setAiModelDraft(model);
            setAiMemoryModelDraft(nextMemoryModel);
            setAiDraftsDirty(false);
          }
          notify(`连接成功 (${res.latencyMs}ms)`, 'success');
        }
      } else {
        notify('连接测试未通过', 'error');
      }
    } catch (e) {
      if (!mountedRef.current || seq !== aiTestSeqRef.current) return;
      const msg = e instanceof Error ? e.message : String(e);
      setAiTestErr(msg);
      notify(`测试失败：${msg}`, 'error');
    } finally {
      if (mountedRef.current && seq === aiTestSeqRef.current) {
        setTestingAi(false);
      }
    }
  };

  const commitAiDailyLimit = async (rawOverride?: string) => {
    const raw = (rawOverride ?? aiDailyLimitDraft).trim();
    const parsed = raw === '' ? 0 : Math.floor(Number(raw));
    if (!Number.isFinite(parsed)) {
      setAiDailyLimitDraft(String(settings.aiDailyCallLimit));
      setAiDailyLimitDirty(false);
      return;
    }
    const clamped = Math.max(0, Math.min(10000, parsed));
    setAiDailyLimitDraft(String(clamped));
    setAiDailyLimitDirty(false);
    if (clamped === useReaderStore.getState().settings.aiDailyCallLimit) return;
    const ok = await updateSettings({ aiDailyCallLimit: clamped });
    if (ok && mountedRef.current) {
      notify(clamped === 0 ? '已设为不限每日调用次数' : `每日调用上限已设为 ${clamped} 次`, 'success');
    }
  };

  const handleRefreshAiUsage = async () => {
    if (refreshingUsage) return;
    const seq = ++aiUsageSeqRef.current;
    setRefreshingUsage(true);
    try {
      await refreshAiUsage();
    } finally {
      if (mountedRef.current && seq === aiUsageSeqRef.current) {
        setRefreshingUsage(false);
      }
    }
  };

  const handleClearAllAiCache = async () => {
    if (clearingCache) return;
    const seq = ++aiClearSeqRef.current;
    setClearingCache(true);
    try {
      await clearAllAiCache();
      if (!mountedRef.current || seq !== aiClearSeqRef.current) return;
      setConfirmClearCache(false);
      void refreshAiUsage();
    } finally {
      if (mountedRef.current && seq === aiClearSeqRef.current) {
        setClearingCache(false);
      }
    }
  };

  const handleAddCleanRule = async () => {
    const pattern = newRulePattern.trim();
    if (!pattern) {
      setNewRuleErr('请输入关键字或正则表达式');
      return;
    }
    if (newRuleRegex) {
      const err = await api.validateRegexPattern(pattern);
      if (!mountedRef.current) return;
      if (err) {
        setNewRuleErr(err);
        notify(err, 'error');
        return;
      }
    }
    setNewRuleErr(null);
    const rule: CleanRule = {
      id: `cr-${Date.now()}`,
      name: newRuleName.trim() || '自定义过滤',
      pattern,
      isRegex: newRuleRegex,
      enabled: true,
    };
    const rawRules = useReaderStore.getState().settings.customCleanRules;
    const latestRules = Array.isArray(rawRules) ? rawRules : [];
    const ok = await updateSettings({
      customCleanRules: [...latestRules, rule],
    });
    if (ok && mountedRef.current) {
      setNewRuleName('');
      setNewRulePattern('');
      setNewRuleRegex(false);
      notify('已添加净化规则', 'success');
    }
  };

  const handleToggleCleanRule = async (id: string) => {
    const next = customCleanRules.map((r) =>
      r.id === id ? { ...r, enabled: !r.enabled } : r,
    );
    await updateSettings({ customCleanRules: next });
  };

  const handleDeleteCleanRule = async (id: string) => {
    const next = customCleanRules.filter((r) => r.id !== id);
    const ok = await updateSettings({ customCleanRules: next });
    if (ok) notify('已删除净化规则', 'info');
  };

  const commitProxyUrl = async () => {
    const trimmed = proxyDraft.trim();
    const err = validateProxyUrl(trimmed);
    setProxyErr(err);
    if (err) {
      notify(err, 'error');
      return;
    }
    if (trimmed === useReaderStore.getState().settings.proxyUrl) {
      setProxyDraft(trimmed);
      setProxyDirty(false);
      return;
    }
    const ok = await updateSettings({ proxyUrl: trimmed });
    if (ok && mountedRef.current) {
      setProxyDraft(trimmed);
      setProxyDirty(false);
      notify(trimmed ? '代理地址已保存' : '已清除代理地址', 'success');
    }
  };

  const commitChapterRegex = async () => {
    const trimmed = chapterRegexDraft.trim();
    const err = trimmed ? await api.validateRegexPattern(trimmed) : null;
    if (!mountedRef.current) return;
    setChapterRegexErr(err);
    if (err) {
      notify(err, 'error');
      return;
    }
    if (trimmed === useReaderStore.getState().settings.chapterRegex) {
      setChapterRegexDraft(trimmed);
      setChapterRegexDirty(false);
      return;
    }
    const ok = await updateSettings({ chapterRegex: trimmed });
    if (ok && mountedRef.current) {
      setChapterRegexDraft(trimmed);
      setChapterRegexDirty(false);
      notify(trimmed ? '自定义章节正则已保存' : '已恢复默认章节识别', 'success');
    }
  };

  return (
    <div
      className="h-full w-full overflow-y-auto no-scrollbar safe-pt"
      style={{ backgroundColor: c.bg, color: c.text }}
    >
      {/* Clean Root「我的」Hub — Zero inline forms */}
      <div
        className="px-3.5 pt-3 space-y-3.5"
        style={{ paddingBottom: 'calc(5.25rem + env(safe-area-inset-bottom, 0px))' }}
      >
        {/* Summary Card */}
        <section
          className="rounded-2xl border p-4 space-y-3.5"
          style={{ backgroundColor: c.card, borderColor: c.border }}
        >
          <div className="flex items-center justify-between gap-2 min-w-0">
            <div className="flex items-center gap-3 min-w-0">
              <div
                className="w-11 h-11 rounded-2xl flex items-center justify-center shrink-0"
                style={{ backgroundColor: c.accentSoft, color: c.accent }}
              >
                <BookOpen className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 min-w-0">
                  <h1 className="text-[18px] font-bold tracking-tight truncate">
                    Reader 移动阅读
                  </h1>
                  <span
                    className="text-[10.5px] font-mono font-semibold px-1.5 py-0.5 rounded-full shrink-0"
                    style={{ backgroundColor: c.input, color: c.secondary }}
                  >
                    v4.5.1
                  </span>
                </div>
                <p className="text-[12px] mt-0.5 truncate" style={{ color: c.muted }}>
                  纯净阅读 · 防剧透 AI 伴读 · 书源同步
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <StatTile
              label="书架书籍"
              value={`${books.length}`}
              bg={c.input}
              text={c.text}
              muted={c.muted}
            />
            <StatTile
              label="已启用书源"
              value={`${enabledSourcesCount}`}
              bg={c.input}
              text={c.text}
              muted={c.muted}
            />
            <StatTile
              label="已记忆章节"
              value={`${totalMemorizedChapters}`}
              bg={c.input}
              text={totalMemorizedChapters > 0 ? c.accent : c.text}
              muted={c.muted}
            />
          </div>
        </section>

        {/* Group 1: 智能伴读 */}
        <section className="space-y-1.5">
          <div className="px-1.5 text-[11.5px] font-semibold" style={{ color: c.muted }}>
            智能伴读
          </div>
          <div
            className="rounded-2xl border overflow-hidden"
            style={{ backgroundColor: c.card, borderColor: c.border }}
          >
            <ProfileNavRow
              icon={<Sparkles className="w-[18px] h-[18px]" />}
              iconBg={c.accentSoft}
              iconColor={c.accent}
              title="AI 伴读与网关设置"
              subtitle={aiRowSubtitle}
              badgeText={aiReady ? '已就绪' : '未配置'}
              badgeTone={aiReady ? 'ok' : 'muted'}
              borderColor={c.border}
              textColor={c.text}
              mutedColor={c.muted}
              inputBg={c.input}
              onClick={() => openSubPage('ai')}
            />
          </div>
        </section>

        {/* Group 2: 阅读体验 */}
        <section className="space-y-1.5">
          <div className="px-1.5 text-[11.5px] font-semibold" style={{ color: c.muted }}>
            阅读体验
          </div>
          <div
            className="rounded-2xl border overflow-hidden"
            style={{ backgroundColor: c.card, borderColor: c.border }}
          >
            <ProfileNavRow
              icon={<BookOpen className="w-[18px] h-[18px]" />}
              iconBg={isDark ? 'rgba(56, 189, 248, 0.16)' : 'rgba(14, 165, 233, 0.12)'}
              iconColor={isDark ? '#38BDF8' : '#0284C7'}
              title="阅读外观与翻页"
              subtitle={readingRowSubtitle}
              borderColor={c.border}
              textColor={c.text}
              mutedColor={c.muted}
              inputBg={c.input}
              onClick={() => openSubPage('reading')}
            />
            <ProfileNavRow
              icon={<Timer className="w-[18px] h-[18px]" />}
              iconBg={isDark ? 'rgba(167, 139, 250, 0.16)' : 'rgba(139, 92, 246, 0.12)'}
              iconColor={isDark ? '#A78BFA' : '#7C3AED'}
              title="自动阅读策略"
              subtitle={autoReadRowSubtitle}
              borderColor={c.border}
              textColor={c.text}
              mutedColor={c.muted}
              inputBg={c.input}
              onClick={() => openSubPage('autoread')}
            />
            <ProfileNavRow
              icon={<Shield className="w-[18px] h-[18px]" />}
              iconBg={isDark ? 'rgba(244, 114, 182, 0.16)' : 'rgba(236, 72, 153, 0.12)'}
              iconColor={isDark ? '#F472B6' : '#DB2777'}
              title="OLED 防烧屏保护"
              subtitle={oledRowSubtitle}
              badgeText={settings.mobileBurnInEnabled ? '已开启' : '已关闭'}
              badgeTone={settings.mobileBurnInEnabled ? 'ok' : 'muted'}
              borderColor={c.border}
              textColor={c.text}
              mutedColor={c.muted}
              inputBg={c.input}
              onClick={() => openSubPage('oled')}
            />
            <ProfileNavRow
              icon={<Filter className="w-[18px] h-[18px]" />}
              iconBg={isDark ? 'rgba(52, 211, 153, 0.16)' : 'rgba(16, 185, 129, 0.12)'}
              iconColor={isDark ? '#34D399' : '#059669'}
              title="正文去广告净化"
              subtitle={cleanerRowSubtitle}
              borderColor={c.border}
              textColor={c.text}
              mutedColor={c.muted}
              inputBg={c.input}
              onClick={() => openSubPage('cleaner')}
            />
          </div>
        </section>

        {/* Group 3: 工具与数据 */}
        <section className="space-y-1.5">
          <div className="px-1.5 text-[11.5px] font-semibold" style={{ color: c.muted }}>
            工具与数据
          </div>
          <div
            className="rounded-2xl border overflow-hidden"
            style={{ backgroundColor: c.card, borderColor: c.border }}
          >
            <ProfileNavRow
              icon={<Shield className="w-[18px] h-[18px]" />}
              iconBg={isDark ? 'rgba(251, 191, 36, 0.16)' : 'rgba(245, 158, 11, 0.12)'}
              iconColor={isDark ? '#FBBF24' : '#D97706'}
              title="网络、分章正则与导出"
              subtitle={advancedRowSubtitle}
              borderColor={c.border}
              textColor={c.text}
              mutedColor={c.muted}
              inputBg={c.input}
              onClick={() => openSubPage('advanced')}
            />
          </div>
        </section>

        {/* Footer Version & Data Directory */}
        <footer
          className="px-2 pt-1 flex items-center justify-between gap-2 text-[11px]"
          style={{ color: c.muted }}
        >
          <span className="truncate font-mono min-w-0" title={dataDir}>
            {dataDir ? `数据目录：${dataDir}` : '本地存储已就绪'}
          </span>
          <span className="shrink-0 font-mono whitespace-nowrap">v4.5.1</span>
        </footer>
      </div>

      {/* Dedicated Full-Screen Slide-Over Sub-Pages */}
      {activeSubPage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={SUB_PAGE_TITLES[activeSubPage]}
          className={`fixed inset-0 z-50 flex flex-col transition-transform duration-200 ease-out ${
            subPageEntered ? 'translate-x-0' : 'translate-x-full'
          }`}
          style={{ backgroundColor: c.bg, color: c.text }}
        >
          <header
            className="shrink-0 safe-pt border-b px-2 flex items-center gap-1"
            style={{ backgroundColor: c.card, borderColor: c.border }}
          >
            <div className="h-[52px] w-full flex items-center gap-1 min-w-0">
              <button
                type="button"
                onClick={closeSubPage}
                aria-label="返回我的"
                className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 active:opacity-70"
                style={{ color: c.text }}
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              <h2 className="text-[16px] font-bold truncate min-w-0 flex-1">
                {SUB_PAGE_TITLES[activeSubPage]}
              </h2>
              {activeSubPage === 'ai' && (
                <div className="flex items-center gap-1.5 shrink-0 mr-2">
                  {aiDraftsDirty && (
                    <span
                      className="text-[11px] font-medium px-2 py-0.5 rounded-full shrink-0 whitespace-nowrap"
                      style={{
                        backgroundColor: isDark
                          ? 'rgba(245, 158, 11, 0.16)'
                          : 'rgba(245, 158, 11, 0.14)',
                        color: isDark ? '#FBBF24' : '#D97706',
                      }}
                    >
                      未保存
                    </span>
                  )}
                  <span
                    className="text-[11px] font-medium px-2 py-0.5 rounded-full shrink-0 whitespace-nowrap"
                    style={{
                      backgroundColor: aiReady ? 'rgba(16, 185, 129, 0.14)' : c.input,
                      color: aiReady ? '#10B981' : c.muted,
                    }}
                  >
                    {aiReady ? '已就绪' : '未配置'}
                  </span>
                </div>
              )}
            </div>
          </header>

          <div
            className="flex-1 overflow-y-auto no-scrollbar px-3.5 pt-3.5 space-y-3.5 safe-pb"
            style={{ paddingBottom: 'calc(1.75rem + env(safe-area-inset-bottom, 0px))' }}
          >
            {/* ================= Sub-Page 1: AI 伴读与网关设置 ================= */}
            {activeSubPage === 'ai' && (
              <>
                {/* Card 1: 网关与模型配置 */}
                <section
                  id="ai-settings-card"
                  className="rounded-2xl border p-4 space-y-4"
                  style={{ backgroundColor: c.card, borderColor: c.border }}
                >
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 shrink-0" style={{ color: c.accent }} />
                    <h3 className="text-[15px] font-bold">网关与模型配置</h3>
                  </div>

                  {/* Single-line Provider Template Picker */}
                  <button
                    type="button"
                    onClick={() => setPresetPickerOpen(true)}
                    className="w-full min-h-[46px] px-3 rounded-xl border flex items-center justify-between gap-2 text-left active:opacity-80"
                    style={{ backgroundColor: c.input, borderColor: c.border }}
                  >
                    <span className="text-[13px] font-medium shrink-0" style={{ color: c.secondary }}>
                      服务商模板
                    </span>
                    <span className="flex items-center gap-1 min-w-0">
                      <span className="text-[13px] font-semibold truncate" style={{ color: c.text }}>
                        {activePreset?.label ?? '自定义网关'}
                      </span>
                      <span className="text-[11.5px] shrink-0" style={{ color: c.accent }}>
                        切换
                      </span>
                      <ChevronRight
                        className="w-4 h-4 shrink-0 opacity-65"
                        style={{ color: c.muted }}
                      />
                    </span>
                  </button>

                  {/* Credentials */}
                  <div className="space-y-3 pt-2 border-t" style={{ borderColor: c.border }}>
                    <div className="space-y-1.5">
                      <label
                        htmlFor="mobile-ai-baseurl-input"
                        className="text-[12px] font-medium block"
                        style={{ color: c.secondary }}
                      >
                        API Base URL
                      </label>
                      <div
                        className="flex items-center gap-1 pr-1 rounded-xl border min-w-0"
                        style={{
                          backgroundColor: c.input,
                          borderColor: aiBaseUrlErr ? '#EF4444' : c.border,
                        }}
                      >
                        <input
                          id="mobile-ai-baseurl-input"
                          type="url"
                          inputMode="url"
                          autoCapitalize="none"
                          autoCorrect="off"
                          autoComplete="off"
                          spellCheck={false}
                          value={aiBaseUrlDraft}
                          onChange={(e) => {
                            aiModelsSeqRef.current += 1;
                            aiTestSeqRef.current += 1;
                            setLoadingModels(false);
                            setTestingAi(false);
                            setFetchedModels([]);
                            setModelsErr(null);
                            setAiBaseUrlDraft(e.target.value);
                            setAiDraftsDirty(true);
                            if (aiBaseUrlErr) setAiBaseUrlErr(null);
                            setAiTestResult(null);
                            setAiTestErr(null);
                          }}
                          placeholder="https://api.openai.com/v1 或 https://your-gateway.example/v1"
                          className="flex-1 min-w-0 min-h-[42px] px-3 bg-transparent font-mono text-[12.5px] outline-none"
                          style={{ color: c.text }}
                        />
                        {aiBaseUrlDraft.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              aiModelsSeqRef.current += 1;
                              aiTestSeqRef.current += 1;
                              setLoadingModels(false);
                              setTestingAi(false);
                              setFetchedModels([]);
                              setModelsErr(null);
                              setAiBaseUrlDraft('');
                              setAiDraftsDirty(true);
                              setAiBaseUrlErr(null);
                              setAiTestResult(null);
                              setAiTestErr(null);
                            }}
                            className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 active:opacity-70"
                            style={{ color: c.muted }}
                            aria-label="清空 API Base URL"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                      {aiBaseUrlErr ? (
                        <span className="block text-[11px] text-red-500">{aiBaseUrlErr}</span>
                      ) : (
                        aiBaseUrlPreview && (
                          <p
                            className="font-mono text-[10.5px] break-all leading-snug"
                            style={{ color: c.muted }}
                          >
                            实际请求：{aiBaseUrlPreview}
                          </p>
                        )
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor="mobile-ai-apikey-input"
                          className="text-[12px] font-medium"
                          style={{ color: c.secondary }}
                        >
                          API Key
                        </label>
                        {aiDraftIsLocal && (
                          <span className="text-[11px]" style={{ color: c.muted }}>
                            本地服务可留空
                          </span>
                        )}
                      </div>
                      <div
                        className="flex items-center gap-0.5 pr-1 rounded-xl border min-w-0"
                        style={{ backgroundColor: c.input, borderColor: c.border }}
                      >
                        <input
                          id="mobile-ai-apikey-input"
                          type={showApiKey ? 'text' : 'password'}
                          autoCapitalize="none"
                          autoCorrect="off"
                          autoComplete="off"
                          spellCheck={false}
                          value={aiApiKeyDraft}
                          onChange={(e) => {
                            aiModelsSeqRef.current += 1;
                            aiTestSeqRef.current += 1;
                            setLoadingModels(false);
                            setTestingAi(false);
                            setFetchedModels([]);
                            setModelsErr(null);
                            setAiApiKeyDraft(e.target.value);
                            setAiDraftsDirty(true);
                            setAiTestResult(null);
                            setAiTestErr(null);
                          }}
                          placeholder={
                            aiDraftIsLocal ? '本地 Ollama 通常无需填写' : '输入 sk-... 或网关密钥'
                          }
                          className="flex-1 min-w-0 min-h-[42px] pl-3 pr-1 bg-transparent font-mono text-[12.5px] outline-none"
                          style={{ color: c.text }}
                        />
                        <button
                          type="button"
                          onClick={() => void handlePasteApiKey()}
                          className="h-8 px-2 rounded-lg text-[11px] font-semibold flex items-center gap-0.5 shrink-0 whitespace-nowrap active:opacity-70"
                          style={{ backgroundColor: c.card, color: c.accent }}
                          aria-label="粘贴 API Key"
                        >
                          <ClipboardPaste className="w-3 h-3 shrink-0" />
                          <span>粘贴</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowApiKey((v) => !v)}
                          className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 active:opacity-70"
                          style={{ color: c.muted }}
                          aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                        >
                          {showApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                        {aiApiKeyDraft.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              aiModelsSeqRef.current += 1;
                              aiTestSeqRef.current += 1;
                              setLoadingModels(false);
                              setTestingAi(false);
                              setFetchedModels([]);
                              setModelsErr(null);
                              setAiApiKeyDraft('');
                              setAiDraftsDirty(true);
                              setAiTestResult(null);
                              setAiTestErr(null);
                            }}
                            className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 active:opacity-70"
                            style={{ color: c.muted }}
                            aria-label="清空 API Key"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Model Selection Rows */}
                  <div className="space-y-2 pt-2 border-t" style={{ borderColor: c.border }}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12px] font-medium" style={{ color: c.secondary }}>
                        模型选择
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleFetchAiModels()}
                        disabled={loadingModels}
                        className="min-h-[28px] px-2.5 rounded-full border text-[11px] font-semibold flex items-center gap-1 shrink-0 whitespace-nowrap disabled:opacity-55 active:opacity-80"
                        style={{
                          backgroundColor:
                            fetchedModels.length > 0 && !loadingModels ? c.accentSoft : c.input,
                          borderColor:
                            fetchedModels.length > 0 && !loadingModels ? c.accent : c.border,
                          color:
                            fetchedModels.length > 0 && !loadingModels ? c.accent : c.secondary,
                        }}
                      >
                        {loadingModels ? (
                          <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                        ) : (
                          <RefreshCw className="w-3 h-3 shrink-0" />
                        )}
                        <span>
                          {loadingModels
                            ? '拉取中…'
                            : fetchedModels.length > 0
                              ? `已拉取 ${fetchedModels.length} 个`
                              : '拉取模型'}
                        </span>
                      </button>
                    </div>

                    <div
                      className="rounded-xl border overflow-hidden divide-y"
                      style={{
                        backgroundColor: c.input,
                        borderColor: c.border,
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => openModelPicker('main')}
                        className="w-full min-h-[54px] px-3 py-2 flex items-center justify-between gap-2 text-left active:opacity-75"
                        style={{ borderColor: c.border }}
                      >
                        <div className="min-w-0 shrink-0">
                          <div className="text-[13px] font-semibold" style={{ color: c.text }}>
                            主模型
                          </div>
                          <div className="text-[10.5px] mt-0.5" style={{ color: c.muted }}>
                            问答 / 精修 / 书源规则
                          </div>
                        </div>
                        <div className="flex items-center gap-1 min-w-0 max-w-[54%] justify-end">
                          <span
                            className={`text-[12px] truncate ${aiModelDraft ? 'font-mono' : ''}`}
                            style={{ color: aiModelDraft ? c.text : c.muted }}
                          >
                            {aiModelDraft || '点击选择'}
                          </span>
                          <ChevronRight
                            className="w-4 h-4 shrink-0 opacity-65"
                            style={{ color: c.muted }}
                          />
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={() => openModelPicker('memory')}
                        className="w-full min-h-[54px] px-3 py-2 flex items-center justify-between gap-2 text-left active:opacity-75"
                        style={{ borderColor: c.border }}
                      >
                        <div className="min-w-0 shrink-0">
                          <div className="text-[13px] font-semibold" style={{ color: c.text }}>
                            记忆小模型
                          </div>
                          <div className="text-[10.5px] mt-0.5" style={{ color: c.muted }}>
                            摘要与人物沉淀，可选
                          </div>
                        </div>
                        <div className="flex items-center gap-1 min-w-0 max-w-[54%] justify-end">
                          <span
                            className={`text-[12px] truncate ${aiMemoryModelDraft ? 'font-mono' : ''}`}
                            style={{ color: aiMemoryModelDraft ? c.text : c.muted }}
                          >
                            {aiMemoryModelDraft || '跟随主模型'}
                          </span>
                          <ChevronRight
                            className="w-4 h-4 shrink-0 opacity-65"
                            style={{ color: c.muted }}
                          />
                        </div>
                      </button>
                    </div>

                    {modelsErr && (
                      <div
                        className="rounded-xl px-3 py-2 text-[11.5px] flex items-start gap-1.5 break-words"
                        style={{ backgroundColor: 'rgba(239, 68, 68, 0.1)', color: '#EF4444' }}
                      >
                        <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>{modelsErr}</span>
                      </div>
                    )}
                  </div>

                  {(aiTestResult || aiTestErr) && (
                    <div
                      className="rounded-xl border px-3 py-2 text-[11.5px] space-y-1 break-words"
                      style={{
                        backgroundColor: aiTestResult?.ok
                          ? 'rgba(16, 185, 129, 0.1)'
                          : 'rgba(239, 68, 68, 0.1)',
                        borderColor: aiTestResult?.ok
                          ? 'rgba(16, 185, 129, 0.35)'
                          : 'rgba(239, 68, 68, 0.35)',
                        color: aiTestResult?.ok ? '#10B981' : '#EF4444',
                      }}
                    >
                      <div className="flex items-center gap-1.5 font-semibold min-w-0">
                        {aiTestResult?.ok ? (
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5 shrink-0" />
                        )}
                        <span className="truncate">
                          {aiTestResult
                            ? aiTestResult.ok
                              ? `连接成功 · ${aiTestResult.latencyMs}ms · ${aiTestResult.model}`
                              : `连接失败 · ${aiTestResult.latencyMs}ms`
                            : aiTestErr}
                        </span>
                      </div>
                      {aiTestResult?.reply && (
                        <p className="text-[11px] opacity-90 line-clamp-2" style={{ color: c.text }}>
                          回复：{aiTestResult.reply}
                        </p>
                      )}
                    </div>
                  )}

                  {/* Bottom 2-Button Action Bar */}
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => void handleTestAiConnection()}
                      disabled={testingAi}
                      className="min-w-0 min-h-[42px] px-3 rounded-xl border text-[13px] font-semibold whitespace-nowrap flex items-center justify-center gap-1.5 disabled:opacity-55 active:opacity-80"
                      style={{ backgroundColor: c.input, borderColor: c.border, color: c.text }}
                    >
                      {testingAi && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />}
                      <span>{testingAi ? '测试中…' : '测试连接'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void commitAiSettings()}
                      className="min-w-0 min-h-[42px] px-3 rounded-xl text-[13px] font-semibold whitespace-nowrap active:opacity-85"
                      style={{
                        backgroundColor: aiDraftsDirty ? c.accent : c.accentSoft,
                        color: aiDraftsDirty ? '#FFFFFF' : c.accent,
                      }}
                    >
                      保存配置
                    </button>
                  </div>
                </section>

                {/* Card 2: 自动 RAG 记忆与省钱护栏 */}
                <section
                  className="rounded-2xl border p-4 space-y-3.5"
                  style={{ backgroundColor: c.card, borderColor: c.border }}
                >
                  <div className="flex items-center gap-2">
                    <Timer className="w-4 h-4 shrink-0" style={{ color: c.accent }} />
                    <h3 className="text-[15px] font-bold">自动 RAG 记忆与省钱护栏</h3>
                  </div>

                  <MobileToggleRow
                    label="读完章节自动沉淀 RAG 记忆"
                    subtitle="在当前章停留≥8秒翻到下一章时后台静默沉淀"
                    checked={settings.aiAutoMemoryEnabled}
                    isDark={isDark}
                    accent={c.accent}
                    borderColor={c.border}
                    textColor={c.text}
                    subtitleColor={c.muted}
                    onChange={(v) => void updateSettings({ aiAutoMemoryEnabled: v })}
                  />

                  <div className="space-y-2 pt-2 border-t" style={{ borderColor: c.border }}>
                    <span className="text-[12px] font-medium block" style={{ color: c.secondary }}>
                      自动沉淀频率
                    </span>
                    <div className="grid grid-cols-3 gap-2">
                      {AI_BATCH_OPTIONS.map((opt) => {
                        const active = settings.aiAutoMemoryBatchSize === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => void updateSettings({ aiAutoMemoryBatchSize: opt.value })}
                            className="min-h-[48px] px-1.5 py-1.5 rounded-xl border flex flex-col items-center justify-center gap-0.5 transition-colors"
                            style={{
                              backgroundColor: active ? c.accentSoft : c.input,
                              borderColor: active ? c.accent : c.border,
                              color: active ? c.accent : c.secondary,
                            }}
                          >
                            <span className="text-[12.5px] font-semibold whitespace-nowrap">
                              {opt.label}
                            </span>
                            <span className="text-[10px] opacity-80 whitespace-nowrap">
                              {opt.hint}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-2 pt-2 border-t" style={{ borderColor: c.border }}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12px] font-medium" style={{ color: c.secondary }}>
                        每日调用上限
                      </span>
                      <span className="text-[11px] font-mono" style={{ color: c.muted }}>
                        {settings.aiDailyCallLimit === 0
                          ? '不限次数'
                          : `${settings.aiDailyCallLimit} 次/天`}
                      </span>
                    </div>
                    <div className="grid grid-cols-5 gap-1.5">
                      {AI_DAILY_LIMIT_PRESETS.map((preset) => {
                        const active =
                          !customDailyLimitOpen && settings.aiDailyCallLimit === preset.value;
                        return (
                          <button
                            key={preset.value}
                            type="button"
                            onClick={() => {
                              setCustomDailyLimitOpen(false);
                              void commitAiDailyLimit(String(preset.value));
                            }}
                            className="min-h-[38px] px-1 rounded-xl border text-[11.5px] font-medium font-mono whitespace-nowrap"
                            style={{
                              backgroundColor: active ? c.accentSoft : c.input,
                              borderColor: active ? c.accent : c.border,
                              color: active ? c.accent : c.secondary,
                            }}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        onClick={() => {
                          setAiDailyLimitDraft(String(settings.aiDailyCallLimit));
                          setAiDailyLimitDirty(false);
                          setCustomDailyLimitOpen(true);
                        }}
                        className="min-h-[38px] px-1 rounded-xl border text-[11.5px] font-medium whitespace-nowrap"
                        style={{
                          backgroundColor: showCustomDailyLimitInput ? c.accentSoft : c.input,
                          borderColor: showCustomDailyLimitInput ? c.accent : c.border,
                          color: showCustomDailyLimitInput ? c.accent : c.secondary,
                        }}
                      >
                        自定义
                      </button>
                    </div>
                    {showCustomDailyLimitInput && (
                      <div className="flex items-center gap-2">
                        <input
                          type="number"
                          inputMode="numeric"
                          min={0}
                          max={10000}
                          value={aiDailyLimitDraft}
                          onChange={(e) => {
                            setAiDailyLimitDraft(e.target.value);
                            setAiDailyLimitDirty(true);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void commitAiDailyLimit();
                            }
                          }}
                          placeholder="0..10000（0 表示不限）"
                          className="flex-1 min-w-0 min-h-[40px] px-3 rounded-xl border font-mono text-[13px] outline-none"
                          style={{ backgroundColor: c.input, borderColor: c.border, color: c.text }}
                          aria-label="自定义每日调用上限"
                        />
                        <button
                          type="button"
                          onClick={() => void commitAiDailyLimit()}
                          disabled={!aiDailyLimitDirty}
                          className="min-h-[40px] px-3.5 rounded-xl text-[12.5px] font-semibold shrink-0 whitespace-nowrap disabled:opacity-45"
                          style={{
                            backgroundColor: aiDailyLimitDirty ? c.accent : c.input,
                            color: aiDailyLimitDirty ? '#FFFFFF' : c.secondary,
                          }}
                        >
                          应用
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="pt-2 border-t" style={{ borderColor: c.border }}>
                    <MobileRangeRow
                      label="单次上下文上限"
                      value={settings.aiMaxContextChars}
                      suffix=" 字"
                      min={4000}
                      max={24000}
                      step={1000}
                      accent={c.accent}
                      labelColor={c.secondary}
                      valueColor={c.text}
                      onChange={(v) =>
                        void updateSettings({ aiMaxContextChars: v }, { debounce: true })
                      }
                    />
                  </div>
                </section>

                {/* Card 3: Token 消耗仪表盘与缓存 */}
                <section
                  className="rounded-2xl border p-4 space-y-3"
                  style={{ backgroundColor: c.card, borderColor: c.border }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-[15px] font-bold">Token 消耗仪表盘</h3>
                    <button
                      type="button"
                      onClick={() => void handleRefreshAiUsage()}
                      disabled={refreshingUsage}
                      className="min-h-[32px] px-2 rounded-lg text-[11px] flex items-center gap-1 active:opacity-70"
                      style={{ color: c.muted }}
                      aria-label="刷新 Token 用量统计"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${refreshingUsage ? 'animate-spin' : ''}`}
                      />
                      <span>刷新</span>
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <StatTile
                      label="今日调用"
                      value={`${todayCalls} 次`}
                      bg={c.input}
                      text={c.text}
                      muted={c.muted}
                    />
                    <StatTile
                      label="今日 Token"
                      value={formatTokenCount(todayTokens)}
                      bg={c.input}
                      text={c.accent}
                      muted={c.muted}
                    />
                    <StatTile
                      label="累计调用"
                      value={`${totalCalls} 次`}
                      bg={c.input}
                      text={c.text}
                      muted={c.muted}
                    />
                    <StatTile
                      label="累计 Token"
                      value={formatTokenCount(totalTokens)}
                      bg={c.input}
                      text={c.text}
                      muted={c.muted}
                    />
                  </div>

                  {!confirmClearCache ? (
                    <button
                      type="button"
                      onClick={() => setConfirmClearCache(true)}
                      className="w-full min-h-[42px] rounded-xl border text-[13px] font-medium flex items-center justify-center gap-1.5 active:opacity-80"
                      style={{
                        backgroundColor: 'rgba(239, 68, 68, 0.08)',
                        borderColor: 'rgba(239, 68, 68, 0.3)',
                        color: '#EF4444',
                      }}
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>清空全部 AI 缓存</span>
                    </button>
                  ) : (
                    <div
                      className="rounded-xl border p-2.5 space-y-2"
                      style={{
                        backgroundColor: 'rgba(239, 68, 68, 0.08)',
                        borderColor: 'rgba(239, 68, 68, 0.35)',
                      }}
                    >
                      <p className="text-[12px] text-center" style={{ color: c.text }}>
                        确定清空全部书籍的 AI 记忆与对话缓存吗？
                      </p>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          disabled={clearingCache}
                          onClick={() => setConfirmClearCache(false)}
                          className="min-h-[38px] rounded-xl border text-[12.5px] font-medium"
                          style={{ backgroundColor: c.card, borderColor: c.border, color: c.text }}
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={clearingCache}
                          onClick={() => void handleClearAllAiCache()}
                          className="min-h-[38px] rounded-xl text-[12.5px] font-semibold text-white flex items-center justify-center gap-1 disabled:opacity-55"
                          style={{ backgroundColor: '#EF4444' }}
                        >
                          {clearingCache && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          <span>确认清空</span>
                        </button>
                      </div>
                    </div>
                  )}
                </section>
              </>
            )}

            {/* ================= Sub-Page 2: 阅读外观与翻页 ================= */}
            {activeSubPage === 'reading' && (
              <>
                <section
                  className="rounded-2xl border p-4 space-y-4"
                  style={{ backgroundColor: c.card, borderColor: c.border }}
                >
                  <div className="space-y-2">
                    <span className="text-[12px] font-medium block" style={{ color: c.secondary }}>
                      阅读主题背景
                    </span>
                    <div className="grid grid-cols-3 gap-2">
                      {MOBILE_READING_THEMES.map((theme) => {
                        const active = settings.mobileThemeId === theme.id;
                        return (
                          <button
                            key={theme.id}
                            type="button"
                            onClick={() => void updateSettings({ mobileThemeId: theme.id })}
                            className="min-h-[48px] px-2 py-2 rounded-xl border flex flex-col items-center justify-center gap-0.5 transition-all"
                            style={{
                              backgroundColor: theme.bg,
                              borderColor: active ? c.accent : theme.border,
                              boxShadow: active ? `0 0 0 1.5px ${c.accent}` : undefined,
                            }}
                          >
                            <span
                              className="text-[13px] font-semibold whitespace-nowrap"
                              style={{ color: theme.text }}
                            >
                              {theme.shortName}
                            </span>
                            <span
                              className="text-[10px]"
                              style={{ color: theme.isDark ? 'rgba(255,255,255,0.68)' : theme.secondary }}
                            >
                              {theme.isDark ? '夜间' : '日间'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-2 pt-2 border-t" style={{ borderColor: c.border }}>
                    <span className="text-[12px] font-medium block" style={{ color: c.secondary }}>
                      默认翻页方式
                    </span>
                    <div className="grid grid-cols-2 gap-2">
                      {PAGE_TURN_OPTIONS.map((opt) => {
                        const active = (settings.mobilePageTurnMode || 'slide') === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => void updateSettings({ mobilePageTurnMode: opt.id })}
                            className="min-h-[40px] rounded-xl border text-[13px] font-medium transition-colors"
                            style={{
                              backgroundColor: active ? c.accentSoft : c.input,
                              borderColor: active ? c.accent : c.border,
                              color: active ? c.accent : c.secondary,
                            }}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </section>

                <section
                  className="rounded-2xl border p-4 space-y-3.5"
                  style={{ backgroundColor: c.card, borderColor: c.border }}
                >
                  <MobileRangeRow
                    label="正文字号"
                    value={settings.mobileFontSize}
                    suffix="px"
                    min={14}
                    max={30}
                    step={1}
                    accent={c.accent}
                    labelColor={c.secondary}
                    valueColor={c.text}
                    onChange={(v) => void updateSettings({ mobileFontSize: v }, { debounce: true })}
                  />

                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px]" style={{ color: c.secondary }}>
                        行高预设
                      </span>
                      <span
                        className="text-[13px] font-mono font-semibold shrink-0 whitespace-nowrap"
                        style={{ color: c.text }}
                      >
                        {settings.mobileLineHeight.toFixed(2)}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {LINE_HEIGHT_PRESETS.map((preset) => {
                        const active = Math.abs(settings.mobileLineHeight - preset.value) < 0.02;
                        return (
                          <button
                            key={preset.value}
                            type="button"
                            onClick={() => void updateSettings({ mobileLineHeight: preset.value })}
                            className="min-h-[40px] rounded-xl border text-[12px] font-medium whitespace-nowrap"
                            style={{
                              backgroundColor: active ? c.accentSoft : c.input,
                              borderColor: active ? c.accent : c.border,
                              color: active ? c.accent : c.secondary,
                            }}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <span className="text-[13px] block" style={{ color: c.secondary }}>
                      段首缩进
                    </span>
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          { label: '不缩进', indent: false, skipFirst: false },
                          { label: '全段空两格', indent: true, skipFirst: false },
                          { label: '首段不空', indent: true, skipFirst: true },
                        ] as const
                      ).map((opt) => {
                        const active =
                          settings.textIndent === opt.indent &&
                          (opt.indent ? settings.mobileSkipFirstIndent === opt.skipFirst : true);
                        return (
                          <button
                            key={opt.label}
                            type="button"
                            aria-pressed={active}
                            onClick={() =>
                              void updateSettings({
                                textIndent: opt.indent,
                                mobileSkipFirstIndent: opt.skipFirst,
                              })
                            }
                            className="min-h-[40px] rounded-xl border text-[12px] font-medium whitespace-nowrap"
                            style={{
                              backgroundColor: active ? c.accentSoft : c.input,
                              borderColor: active ? c.accent : c.border,
                              color: active ? c.accent : c.secondary,
                            }}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <MobileRangeRow
                    label="段落间距"
                    value={settings.mobileParagraphGap}
                    suffix="px"
                    min={6}
                    max={26}
                    step={2}
                    accent={c.accent}
                    labelColor={c.secondary}
                    valueColor={c.text}
                    onChange={(v) =>
                      void updateSettings({ mobileParagraphGap: v }, { debounce: true })
                    }
                  />

                  <div
                    className="rounded-xl border p-3 space-y-3"
                    style={{ backgroundColor: c.input, borderColor: c.border }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px] font-medium" style={{ color: c.secondary }}>
                        左右屏幕边距
                      </span>
                      <button
                        type="button"
                        aria-pressed={syncProfilePadding}
                        onClick={() => {
                          const next = !syncProfilePadding;
                          setSyncProfilePadding(next);
                          if (next && profileMobilePadding.left !== profileMobilePadding.right) {
                            const avg = Math.round(
                              (profileMobilePadding.left + profileMobilePadding.right) / 2,
                            );
                            void updateSettings({
                              mobilePaddingX: avg,
                              mobilePaddingLeft: avg,
                              mobilePaddingRight: avg,
                            });
                          }
                        }}
                        className="min-h-[30px] px-2.5 rounded-full text-[11px] font-medium border inline-flex items-center gap-1 active:opacity-75"
                        style={{
                          backgroundColor: syncProfilePadding ? c.accent : c.card,
                          borderColor: syncProfilePadding ? c.accent : c.border,
                          color: syncProfilePadding ? '#FFFFFF' : c.secondary,
                        }}
                      >
                        {syncProfilePadding ? (
                          <Link2 className="w-3 h-3 shrink-0" />
                        ) : (
                          <Unlink2 className="w-3 h-3 shrink-0" />
                        )}
                        <span>{syncProfilePadding ? '左右同步' : '独立调节'}</span>
                      </button>
                    </div>

                    <MobileRangeRow
                      label="左边距"
                      value={profileMobilePadding.left}
                      suffix="px"
                      min={0}
                      max={48}
                      step={1}
                      accent={c.accent}
                      labelColor={c.secondary}
                      valueColor={c.text}
                      onChange={(v) => {
                        if (syncProfilePadding) {
                          void updateSettings(
                            { mobilePaddingX: v, mobilePaddingLeft: v, mobilePaddingRight: v },
                            { debounce: true },
                          );
                        } else {
                          void updateSettings(
                            {
                              mobilePaddingX: Math.round((v + profileMobilePadding.right) / 2),
                              mobilePaddingLeft: v,
                              mobilePaddingRight: profileMobilePadding.right,
                            },
                            { debounce: true },
                          );
                        }
                      }}
                    />

                    <MobileRangeRow
                      label="右边距"
                      value={profileMobilePadding.right}
                      suffix="px"
                      min={0}
                      max={48}
                      step={1}
                      accent={c.accent}
                      labelColor={c.secondary}
                      valueColor={c.text}
                      onChange={(v) => {
                        if (syncProfilePadding) {
                          void updateSettings(
                            { mobilePaddingX: v, mobilePaddingLeft: v, mobilePaddingRight: v },
                            { debounce: true },
                          );
                        } else {
                          void updateSettings(
                            {
                              mobilePaddingX: Math.round((profileMobilePadding.left + v) / 2),
                              mobilePaddingLeft: profileMobilePadding.left,
                              mobilePaddingRight: v,
                            },
                            { debounce: true },
                          );
                        }
                      }}
                    />
                  </div>

                  <div className="divide-y border-t" style={{ borderColor: c.border }}>
                    <MobileToggleRow
                      label="显示章节标题"
                      checked={settings.showChapterTitle}
                      isDark={isDark}
                      accent={c.accent}
                      borderColor={c.border}
                      textColor={c.text}
                      onChange={(v) => void updateSettings({ showChapterTitle: v })}
                    />
                    <MobileToggleRow
                      label="阅读时屏幕常亮"
                      checked={settings.mobileKeepScreenOn}
                      isDark={isDark}
                      accent={c.accent}
                      borderColor={c.border}
                      textColor={c.text}
                      onChange={(v) => void updateSettings({ mobileKeepScreenOn: v })}
                    />
                  </div>
                </section>

                <section
                  className="rounded-2xl border p-4 space-y-3"
                  style={{ backgroundColor: c.card, borderColor: c.border }}
                >
                  <div className="flex items-center gap-2">
                    <Type className="w-4 h-4 shrink-0" style={{ color: c.accent }} />
                    <h3 className="text-[15px] font-bold">阅读字体与字重</h3>
                  </div>
                  <MobileFontPicker
                    accentColor={c.accent}
                    surfaceBg={c.card}
                    subtleCardBg={c.input}
                    subtleBtnBg={c.input}
                    borderColor={c.border}
                    textColor={c.text}
                    secondaryColor={c.secondary}
                  />
                </section>
              </>
            )}

            {/* ================= Sub-Page 3: 自动阅读策略 ================= */}
            {activeSubPage === 'autoread' && (
              <section
                className="rounded-2xl border p-4 space-y-4"
                style={{ backgroundColor: c.card, borderColor: c.border }}
              >
                <div
                  className="rounded-xl px-3 py-2.5 text-[12px] leading-relaxed"
                  style={{ backgroundColor: c.input, color: c.secondary }}
                >
                  当前策略：<strong style={{ color: c.text }}>{describeAutoReadMode(settings)}</strong>
                </div>

                <div className="grid grid-cols-1 gap-2">
                  {AUTO_READ_MODES.map((m) => {
                    const active = autoPageMode === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => void updateSettings({ autoPageMode: m.id })}
                        className="min-h-[48px] px-3.5 py-2.5 rounded-xl border text-left flex items-center justify-between gap-2 transition-colors"
                        style={{
                          backgroundColor: active ? c.accentSoft : c.input,
                          borderColor: active ? c.accent : c.border,
                        }}
                      >
                        <div className="min-w-0">
                          <div
                            className="text-[14px] font-semibold"
                            style={{ color: active ? c.accent : c.text }}
                          >
                            {m.title}
                          </div>
                          <div className="text-[11px] mt-0.5" style={{ color: c.muted }}>
                            {m.desc}
                          </div>
                        </div>
                        <span
                          className="w-4 h-4 rounded-full border-2 shrink-0 flex items-center justify-center"
                          style={{ borderColor: active ? c.accent : c.muted }}
                        >
                          {active && (
                            <span
                              className="w-2 h-2 rounded-full"
                              style={{ backgroundColor: c.accent }}
                            />
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="space-y-3.5 pt-1 border-t" style={{ borderColor: c.border }}>
                  {autoPageMode === 'fixed' && (
                    <MobileRangeRow
                      label="固定翻页间隔"
                      value={settings.autoPageInterval}
                      suffix=" 秒/页"
                      min={0.5}
                      max={60}
                      step={0.5}
                      accent={c.accent}
                      labelColor={c.secondary}
                      valueColor={c.text}
                      onChange={(v) =>
                        void updateSettings({ autoPageInterval: v }, { debounce: true })
                      }
                    />
                  )}

                  {autoPageMode === 'chars' && (
                    <div className="space-y-3">
                      <MobileRangeRow
                        label="目标阅读速度"
                        value={settings.autoPageCharsPerMin}
                        suffix=" 字/分"
                        min={100}
                        max={1500}
                        step={25}
                        accent={c.accent}
                        labelColor={c.secondary}
                        valueColor={c.text}
                        onChange={(v) =>
                          void updateSettings({ autoPageCharsPerMin: v }, { debounce: true })
                        }
                      />
                      <div className="grid grid-cols-4 gap-2">
                        {CHAR_SPEED_PRESETS.map((preset) => {
                          const active = settings.autoPageCharsPerMin === preset.val;
                          return (
                            <button
                              key={preset.val}
                              type="button"
                              onClick={() => void updateSettings({ autoPageCharsPerMin: preset.val })}
                              className="min-h-[40px] rounded-xl border text-[12px] font-mono font-medium"
                              style={{
                                backgroundColor: active ? c.accentSoft : c.input,
                                borderColor: active ? c.accent : c.border,
                                color: active ? c.accent : c.secondary,
                              }}
                            >
                              {preset.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {autoPageMode === 'lines' && (
                    <MobileRangeRow
                      label="每行停留时间"
                      value={Number(settings.autoPageSecPerLine.toFixed(1))}
                      suffix=" 秒/行"
                      min={0.3}
                      max={6}
                      step={0.1}
                      accent={c.accent}
                      labelColor={c.secondary}
                      valueColor={c.text}
                      onChange={(v) =>
                        void updateSettings(
                          { autoPageSecPerLine: Number(v.toFixed(1)) },
                          { debounce: true },
                        )
                      }
                    />
                  )}

                  {autoPageMode !== 'fixed' && (
                    <div className="space-y-3 pt-2 border-t" style={{ borderColor: c.border }}>
                      <MobileRangeRow
                        label="每页额外停顿"
                        value={settings.autoPageExtraPause}
                        suffix=" 秒"
                        min={0}
                        max={10}
                        step={0.5}
                        accent={c.accent}
                        labelColor={c.secondary}
                        valueColor={c.text}
                        onChange={(v) =>
                          void updateSettings({ autoPageExtraPause: v }, { debounce: true })
                        }
                      />
                      <MobileRangeRow
                        label="单页最短停留（下限）"
                        value={settings.autoPageMinInterval}
                        suffix=" 秒"
                        min={0.5}
                        max={15}
                        step={0.5}
                        accent={c.accent}
                        labelColor={c.secondary}
                        valueColor={c.text}
                        onChange={(v) =>
                          void updateSettings(
                            {
                              autoPageMinInterval: v,
                              ...(v > settings.autoPageMaxInterval ? { autoPageMaxInterval: v } : {}),
                            },
                            { debounce: true },
                          )
                        }
                      />
                      <MobileRangeRow
                        label="单页最长停留（上限）"
                        value={settings.autoPageMaxInterval}
                        suffix=" 秒"
                        min={5}
                        max={120}
                        step={1}
                        accent={c.accent}
                        labelColor={c.secondary}
                        valueColor={c.text}
                        onChange={(v) =>
                          void updateSettings(
                            {
                              autoPageMaxInterval: v,
                              ...(v < settings.autoPageMinInterval ? { autoPageMinInterval: v } : {}),
                            },
                            { debounce: true },
                          )
                        }
                      />
                    </div>
                  )}
                </div>

                <div className="border-t" style={{ borderColor: c.border }}>
                  <MobileToggleRow
                    label="自动阅读显示倒计时与统计"
                    checked={settings.autoPageShowCountdown}
                    isDark={isDark}
                    accent={c.accent}
                    borderColor={c.border}
                    textColor={c.text}
                    onChange={(v) => void updateSettings({ autoPageShowCountdown: v })}
                  />
                </div>

                <div className="space-y-2">
                  <span className="text-[12px] font-medium block" style={{ color: c.secondary }}>
                    翻页时长估算预览
                  </span>
                  {autoPageMode === 'chars' ? (
                    <div className="grid grid-cols-3 gap-2">
                      {[80, 180, 350].map((chars) => {
                        const sched = computeAutoPageSchedule(settings, {
                          visibleChars: chars,
                          visibleLines: 0,
                        });
                        return (
                          <div
                            key={chars}
                            className="rounded-xl border p-2.5 text-center"
                            style={{ backgroundColor: c.input, borderColor: c.border }}
                          >
                            <div className="text-[11px]" style={{ color: c.muted }}>
                              {chars} 字
                            </div>
                            <div
                              className="text-[15px] font-mono font-bold mt-0.5"
                              style={{ color: c.accent }}
                            >
                              {sched.intervalSec}s
                            </div>
                            {sched.clamped && (
                              <div className="text-[10px] text-amber-500 mt-0.5">已截断</div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : autoPageMode === 'lines' ? (
                    <div className="grid grid-cols-3 gap-2">
                      {[3, 8, 15].map((lines) => {
                        const sched = computeAutoPageSchedule(settings, {
                          visibleChars: 0,
                          visibleLines: lines,
                        });
                        return (
                          <div
                            key={lines}
                            className="rounded-xl border p-2.5 text-center"
                            style={{ backgroundColor: c.input, borderColor: c.border }}
                          >
                            <div className="text-[11px]" style={{ color: c.muted }}>
                              {lines} 行
                            </div>
                            <div
                              className="text-[15px] font-mono font-bold mt-0.5"
                              style={{ color: c.accent }}
                            >
                              {sched.intervalSec}s
                            </div>
                            {sched.clamped && (
                              <div className="text-[10px] text-amber-500 mt-0.5">已截断</div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div
                      className="rounded-xl border p-3 text-[12px] leading-relaxed"
                      style={{ backgroundColor: c.input, borderColor: c.border, color: c.secondary }}
                    >
                      当前每页固定停留{' '}
                      <strong className="font-mono" style={{ color: c.accent }}>
                        {settings.autoPageInterval}s
                      </strong>
                      ；切换为「按字数智能」或「按行数计算」后，将根据当前屏内容自动调节停留时间。
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* ================= Sub-Page 4: 正文去广告净化 ================= */}
            {activeSubPage === 'cleaner' && (
              <section
                className="rounded-2xl border p-4 space-y-3.5"
                style={{ backgroundColor: c.card, borderColor: c.border }}
              >
                <p className="text-[11.5px] leading-relaxed" style={{ color: c.muted }}>
                  规则变更仅对新抓取或刷新的在线章节，以及新导入的本地书籍生效。
                </p>

                <MobileToggleRow
                  label="启用内置广告与水印过滤"
                  checked={settings.enableBuiltinAdClean}
                  isDark={isDark}
                  accent={c.accent}
                  borderColor={c.border}
                  textColor={c.text}
                  onChange={(v) => void updateSettings({ enableBuiltinAdClean: v })}
                />

                <div
                  className="rounded-xl border p-3 space-y-2.5"
                  style={{ backgroundColor: c.input, borderColor: c.border }}
                >
                  <div className="text-[12px] font-semibold" style={{ color: c.secondary }}>
                    添加自定义净化规则
                  </div>
                  <input
                    value={newRuleName}
                    onChange={(e) => setNewRuleName(e.target.value)}
                    placeholder="规则名称（可选，如：去求票提示）"
                    className="w-full min-h-[40px] px-3 rounded-xl border text-[13px] outline-none"
                    style={{ backgroundColor: c.card, borderColor: c.border, color: c.text }}
                  />
                  <input
                    value={newRulePattern}
                    onChange={(e) => {
                      setNewRulePattern(e.target.value);
                      if (newRuleErr) setNewRuleErr(null);
                    }}
                    placeholder={
                      newRuleRegex ? '输入正则表达式（不可匹配空串）' : '输入要屏蔽的文本关键字'
                    }
                    className={`w-full min-h-[40px] px-3 rounded-xl border text-[13px] outline-none ${
                      newRuleRegex ? 'font-mono' : ''
                    }`}
                    style={{
                      backgroundColor: c.card,
                      borderColor: newRuleErr ? '#EF4444' : c.border,
                      color: c.text,
                    }}
                  />
                  {newRuleErr && <p className="text-[11px] text-red-500">{newRuleErr}</p>}

                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <label
                      className="min-h-[40px] flex items-center gap-2 text-[13px] cursor-pointer"
                      style={{ color: c.secondary }}
                    >
                      <input
                        type="checkbox"
                        checked={newRuleRegex}
                        onChange={(e) => {
                          setNewRuleRegex(e.target.checked);
                          if (newRuleErr) setNewRuleErr(null);
                        }}
                        className="w-4 h-4 rounded"
                        style={{ accentColor: c.accent }}
                      />
                      <span>使用正则</span>
                    </label>

                    <button
                      type="button"
                      onClick={() => void handleAddCleanRule()}
                      className="min-h-[40px] px-4 rounded-xl text-[13px] font-semibold flex items-center gap-1 shrink-0"
                      style={{ backgroundColor: c.accent, color: '#FFFFFF' }}
                    >
                      <Plus className="w-4 h-4" />
                      <span>添加规则</span>
                    </button>
                  </div>
                </div>

                <div className="space-y-2">
                  {customCleanRules.length === 0 ? (
                    <p className="text-[12px] text-center py-2" style={{ color: c.muted }}>
                      暂无自定义净化规则
                    </p>
                  ) : (
                    customCleanRules.map((rule) => (
                      <div
                        key={rule.id}
                        className="rounded-xl border px-3 py-2 flex items-center gap-2"
                        style={{ backgroundColor: c.input, borderColor: c.border }}
                      >
                        <button
                          type="button"
                          onClick={() => void handleToggleCleanRule(rule.id)}
                          className="flex-1 min-w-0 text-left py-1"
                          style={{ opacity: rule.enabled ? 1 : 0.55 }}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-[13px] font-medium truncate">{rule.name}</span>
                            {rule.isRegex && (
                              <span
                                className="text-[10px] font-mono px-1.5 py-0.5 rounded shrink-0"
                                style={{ backgroundColor: c.accentSoft, color: c.accent }}
                              >
                                REGEX
                              </span>
                            )}
                          </div>
                          <div
                            className="text-[11px] font-mono truncate mt-0.5"
                            style={{ color: c.muted }}
                          >
                            {rule.pattern}
                          </div>
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleDeleteCleanRule(rule.id)}
                          className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 text-red-500 active:opacity-70"
                          aria-label={`删除规则 ${rule.name}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </section>
            )}

            {/* ================= Sub-Page: OLED 防烧屏保护 ================= */}
            {activeSubPage === 'oled' && (
              <>
                <section
                  className="rounded-2xl border px-4 py-1"
                  style={{ backgroundColor: c.card, borderColor: c.border }}
                >
                  <MobileToggleRow
                    label="启用 OLED 防烧屏保护"
                    subtitle={oledRowSubtitle}
                    checked={settings.mobileBurnInEnabled}
                    isDark={isDark}
                    accent={c.accent}
                    borderColor={c.border}
                    textColor={c.text}
                    subtitleColor={c.muted}
                    onChange={(v) => void updateSettings({ mobileBurnInEnabled: v })}
                  />
                </section>

                <section
                  className="rounded-2xl border p-4 space-y-3"
                  style={{ backgroundColor: c.card, borderColor: c.border }}
                >
                  <div className="text-[13.5px] font-semibold" style={{ color: c.text }}>
                    保护档位预设
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {BURN_IN_PRESETS.map((preset) => {
                      const active =
                        settings.mobileBurnInEnabled && settings.mobileBurnInPreset === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => void updateSettings(getBurnInPresetPatch(preset.id))}
                          className="min-h-[60px] px-2 py-2.5 rounded-xl border text-center flex flex-col items-center justify-center gap-1 transition-colors"
                          style={{
                            backgroundColor: active ? c.accentSoft : c.input,
                            borderColor: active ? c.accent : c.border,
                            color: active ? c.accent : c.text,
                          }}
                        >
                          <span className="text-[12.5px] font-semibold leading-tight">
                            {preset.label}
                          </span>
                          <span
                            className="text-[10px] leading-tight"
                            style={{ color: active ? c.accent : c.muted }}
                          >
                            {preset.desc}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>

                <section
                  className="rounded-2xl border p-4 space-y-3"
                  style={{ backgroundColor: c.card, borderColor: c.border }}
                >
                  <MobileToggleRow
                    label="像素微偏移"
                    subtitle="按 16 点零均值轨道缓慢微移正文与状态栏，均衡子像素发光"
                    checked={settings.mobileBurnInPixelShift}
                    isDark={isDark}
                    accent={c.accent}
                    borderColor={c.border}
                    textColor={c.text}
                    subtitleColor={c.muted}
                    onChange={(v) =>
                      void updateSettings({
                        mobileBurnInPixelShift: v,
                        mobileBurnInPreset: 'custom',
                      })
                    }
                  />
                  {settings.mobileBurnInPixelShift && (
                    <div className="pt-2 border-t space-y-3" style={{ borderColor: c.border }}>
                      <MobileRangeRow
                        label="偏移幅度"
                        value={settings.mobileBurnInShiftAmplitudePx}
                        suffix="px"
                        min={1}
                        max={8}
                        step={1}
                        accent={c.accent}
                        labelColor={c.secondary}
                        valueColor={c.text}
                        onChange={(v) =>
                          void updateSettings(
                            {
                              mobileBurnInShiftAmplitudePx: v,
                              mobileBurnInPreset: 'custom',
                            },
                            { debounce: true },
                          )
                        }
                      />
                      <MobileRangeRow
                        label="移动周期"
                        value={Math.min(180, settings.mobileBurnInShiftIntervalSec)}
                        suffix="s"
                        min={15}
                        max={180}
                        step={15}
                        accent={c.accent}
                        labelColor={c.secondary}
                        valueColor={c.text}
                        onChange={(v) =>
                          void updateSettings(
                            {
                              mobileBurnInShiftIntervalSec: v,
                              mobileBurnInPreset: 'custom',
                            },
                            { debounce: true },
                          )
                        }
                      />
                    </div>
                  )}
                </section>

                <section
                  className="rounded-2xl border p-4 space-y-3"
                  style={{ backgroundColor: c.card, borderColor: c.border }}
                >
                  <MobileToggleRow
                    label="沉浸全屏"
                    subtitle="阅读时隐藏 Android 系统状态栏与底部导航条（边缘滑动可呼出）"
                    checked={settings.mobileBurnInImmersive}
                    isDark={isDark}
                    accent={c.accent}
                    borderColor={c.border}
                    textColor={c.text}
                    subtitleColor={c.muted}
                    onChange={(v) =>
                      void updateSettings({
                        mobileBurnInImmersive: v,
                        mobileBurnInPreset: 'custom',
                      })
                    }
                  />
                  <div className="pt-2 border-t space-y-2" style={{ borderColor: c.border }}>
                    <div className="text-[12.5px]" style={{ color: c.secondary }}>
                      阅读页眉 / 页脚状态栏
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          { label: '常规显示', hide: false, dim: false },
                          { label: '自动淡化', hide: false, dim: true },
                          { label: '完全隐藏', hide: true, dim: true },
                        ] as const
                      ).map((opt) => {
                        const active = settings.mobileBurnInHideStatusBar
                          ? opt.hide
                          : !opt.hide && settings.mobileBurnInDimChrome === opt.dim;
                        return (
                          <button
                            key={opt.label}
                            type="button"
                            aria-pressed={active}
                            onClick={() =>
                              void updateSettings({
                                mobileBurnInHideStatusBar: opt.hide,
                                mobileBurnInDimChrome: opt.dim,
                                mobileBurnInPreset: 'custom',
                              })
                            }
                            className="min-h-[40px] rounded-xl text-[12px] font-medium border transition-colors"
                            style={{
                              backgroundColor: active ? c.accentSoft : c.input,
                              borderColor: active ? c.accent : c.border,
                              color: active ? c.accent : c.text,
                            }}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </section>

                <section
                  className="rounded-2xl border p-4 space-y-3"
                  style={{ backgroundColor: c.card, borderColor: c.border }}
                >
                  <MobileToggleRow
                    label="静止自动降亮与释放常亮锁"
                    subtitle="阅读无操作超时后自动压暗屏幕并释放常亮锁，防止睡着整晚常亮"
                    checked={settings.mobileBurnInIdleDimEnabled}
                    isDark={isDark}
                    accent={c.accent}
                    borderColor={c.border}
                    textColor={c.text}
                    subtitleColor={c.muted}
                    onChange={(v) =>
                      void updateSettings({
                        mobileBurnInIdleDimEnabled: v,
                        mobileBurnInPreset: 'custom',
                      })
                    }
                  />
                  {settings.mobileBurnInIdleDimEnabled && (
                    <div className="pt-2 border-t space-y-3" style={{ borderColor: c.border }}>
                      <MobileRangeRow
                        label="静止超时"
                        value={Math.min(15, settings.mobileBurnInIdleMinutes)}
                        suffix=" 分钟"
                        min={1}
                        max={15}
                        step={1}
                        accent={c.accent}
                        labelColor={c.secondary}
                        valueColor={c.text}
                        onChange={(v) =>
                          void updateSettings(
                            {
                              mobileBurnInIdleMinutes: v,
                              mobileBurnInPreset: 'custom',
                            },
                            { debounce: true },
                          )
                        }
                      />
                      <MobileRangeRow
                        label="遮罩深度"
                        value={Math.round(
                          Math.max(0.4, Math.min(0.9, settings.mobileBurnInIdleDimOpacity)) * 100,
                        )}
                        suffix="%"
                        min={40}
                        max={90}
                        step={5}
                        accent={c.accent}
                        labelColor={c.secondary}
                        valueColor={c.text}
                        onChange={(v) =>
                          void updateSettings(
                            {
                              mobileBurnInIdleDimOpacity: Number((v / 100).toFixed(2)),
                              mobileBurnInPreset: 'custom',
                            },
                            { debounce: true },
                          )
                        }
                      />
                    </div>
                  )}
                  <div className="pt-2 border-t" style={{ borderColor: c.border }}>
                    <MobileToggleRow
                      label="OLED 柔和峰值对比度"
                      subtitle="轻度柔化高对比高光文字，减缓长期阅读子像素衰减"
                      checked={settings.mobileBurnInOledSoftContrast}
                      isDark={isDark}
                      accent={c.accent}
                      borderColor={c.border}
                      textColor={c.text}
                      subtitleColor={c.muted}
                      onChange={(v) =>
                        void updateSettings({
                          mobileBurnInOledSoftContrast: v,
                          mobileBurnInPreset: 'custom',
                        })
                      }
                    />
                  </div>
                </section>

                <button
                  type="button"
                  onClick={() => setPixelRefreshOpen(true)}
                  className="w-full min-h-[48px] px-4 rounded-2xl text-[14px] font-semibold text-white flex items-center justify-center gap-2 active:opacity-85 transition-opacity"
                  style={{ backgroundColor: c.accent }}
                >
                  <Shield className="w-4 h-4" />
                  <span>启动像素养护 / 残影舒缓（30s）</span>
                </button>
              </>
            )}

            {/* ================= Sub-Page 5: 网络、分章正则与导出 ================= */}
            {activeSubPage === 'advanced' && (
              <>
                <section
                  className="rounded-2xl border p-4 space-y-4"
                  style={{ backgroundColor: c.card, borderColor: c.border }}
                >
                  <div className="space-y-1.5">
                    <label
                      htmlFor="mobile-proxy-input"
                      className="text-[12px] font-medium block"
                      style={{ color: c.secondary }}
                    >
                      HTTP / SOCKS5 代理地址
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id="mobile-proxy-input"
                        value={proxyDraft}
                        onChange={(e) => {
                          const val = e.target.value;
                          setProxyDraft(val);
                          setProxyDirty(val.trim() !== settings.proxyUrl);
                          if (proxyErr) setProxyErr(null);
                        }}
                        onBlur={() => void commitProxyUrl()}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') e.currentTarget.blur();
                        }}
                        placeholder="留空直连，如 http://127.0.0.1:7890"
                        className="flex-1 min-w-0 min-h-[42px] px-3 rounded-xl border font-mono text-[13px] outline-none"
                        style={{
                          backgroundColor: c.input,
                          borderColor: proxyErr ? '#EF4444' : c.border,
                          color: c.text,
                        }}
                      />
                      <button
                        type="button"
                        onPointerDown={(e) => e.preventDefault()}
                        onClick={() => void commitProxyUrl()}
                        disabled={!proxyDirty}
                        className="min-h-[42px] px-3.5 rounded-xl text-[13px] font-semibold shrink-0 whitespace-nowrap disabled:opacity-45"
                        style={{
                          backgroundColor: proxyDirty ? c.accent : c.input,
                          color: proxyDirty ? '#FFFFFF' : c.secondary,
                        }}
                      >
                        保存
                      </button>
                    </div>
                    {proxyErr ? (
                      <span className="block text-[11px] text-red-500">{proxyErr}</span>
                    ) : (
                      <span className="block text-[11px]" style={{ color: c.muted }}>
                        支持 http / https / socks4 / socks5 / socks5h，可点击保存或失焦保存
                      </span>
                    )}
                  </div>

                  <div className="space-y-1.5 pt-2 border-t" style={{ borderColor: c.border }}>
                    <label
                      htmlFor="mobile-chapter-regex-input"
                      className="text-[12px] font-medium block"
                      style={{ color: c.secondary }}
                    >
                      本地 TXT 自定义分章正则
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id="mobile-chapter-regex-input"
                        value={chapterRegexDraft}
                        onChange={(e) => {
                          const val = e.target.value;
                          setChapterRegexDraft(val);
                          setChapterRegexDirty(val.trim() !== settings.chapterRegex);
                          if (chapterRegexErr) setChapterRegexErr(null);
                        }}
                        onBlur={() => void commitChapterRegex()}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') e.currentTarget.blur();
                        }}
                        placeholder="留空使用默认识别规则"
                        className="flex-1 min-w-0 min-h-[42px] px-3 rounded-xl border font-mono text-[13px] outline-none"
                        style={{
                          backgroundColor: c.input,
                          borderColor: chapterRegexErr ? '#EF4444' : c.border,
                          color: c.text,
                        }}
                      />
                      <button
                        type="button"
                        onPointerDown={(e) => e.preventDefault()}
                        onClick={() => void commitChapterRegex()}
                        disabled={!chapterRegexDirty}
                        className="min-h-[42px] px-3.5 rounded-xl text-[13px] font-semibold shrink-0 whitespace-nowrap disabled:opacity-45"
                        style={{
                          backgroundColor: chapterRegexDirty ? c.accent : c.input,
                          color: chapterRegexDirty ? '#FFFFFF' : c.secondary,
                        }}
                      >
                        保存
                      </button>
                    </div>
                    {chapterRegexErr ? (
                      <span className="block text-[11px] text-red-500">{chapterRegexErr}</span>
                    ) : (
                      <span className="block text-[11px]" style={{ color: c.muted }}>
                        导入本地 TXT 时生效，支持 (?i) 等标志，可点击保存或失焦保存
                      </span>
                    )}
                  </div>
                </section>

                <section
                  className="rounded-2xl border p-4 space-y-2.5"
                  style={{ backgroundColor: c.card, borderColor: c.border }}
                >
                  <button
                    type="button"
                    onClick={() => void exportActiveBook()}
                    disabled={!activeBook || exportingBook}
                    className="w-full min-h-[44px] rounded-xl text-[14px] font-semibold flex items-center justify-center gap-2 disabled:opacity-45"
                    style={{ backgroundColor: c.accent, color: '#FFFFFF' }}
                  >
                    {exportingBook ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Download className="w-4 h-4" />
                    )}
                    <span>{exportingBook ? '正在导出…' : '导出当前书籍 TXT'}</span>
                  </button>
                  <p className="text-[11px] text-center truncate" style={{ color: c.muted }}>
                    {activeBook ? `当前书籍：《${activeBook.title}》` : '请先在书架打开一本书籍'}
                  </p>
                </section>

                {dataDir && (
                  <section
                    className="rounded-2xl border p-3.5 text-[11px] font-mono break-all"
                    style={{ backgroundColor: c.card, borderColor: c.border, color: c.muted }}
                  >
                    数据目录：{dataDir}
                  </section>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* Provider Template Picker Sheet */}
      <MobileSheet
        open={presetPickerOpen}
        onClose={() => setPresetPickerOpen(false)}
        title="选择服务商模板"
        surfaceBg={c.card}
        textColor={c.text}
        borderColor={c.border}
      >
        <div className="px-3.5 py-2.5 space-y-2">
          {AI_PROVIDER_PRESETS.map((preset) => {
            const active = (activePreset?.id ?? 'custom') === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleSelectAiPreset(preset)}
                className="w-full px-3.5 py-3 rounded-xl border text-left flex items-start justify-between gap-3 active:opacity-80"
                style={{
                  backgroundColor: active ? c.accentSoft : c.input,
                  borderColor: active ? c.accent : c.border,
                }}
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div
                    className="text-[13.5px] font-semibold truncate"
                    style={{ color: active ? c.accent : c.text }}
                  >
                    {preset.label}
                  </div>
                  <div
                    className="font-mono text-[11px] break-all"
                    style={{ color: active ? c.accent : c.secondary }}
                  >
                    {preset.baseUrl || '自定义填写'}
                  </div>
                  <div className="text-[11.5px] leading-snug" style={{ color: c.muted }}>
                    {preset.note}
                  </div>
                </div>
                {active && (
                  <Check
                    className="w-4 h-4 shrink-0 mt-1"
                    style={{ color: c.accent }}
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })}
        </div>
      </MobileSheet>

      {/* Searchable Model Picker Sheet */}
      <MobileSheet
        open={modelPickerTarget !== null}
        onClose={() => setModelPickerTarget(null)}
        title={modelPickerTarget === 'memory' ? '选择记忆小模型' : '选择主模型'}
        maxHeightClass="max-h-[85dvh]"
        surfaceBg={c.card}
        textColor={c.text}
        borderColor={c.border}
      >
        <div className="flex flex-col">
          {/* Pinned Search & Refresh Bar */}
          <div
            className="sticky top-0 z-10 px-3.5 py-2.5 border-b flex items-center gap-2"
            style={{ backgroundColor: c.card, borderColor: c.border }}
          >
            <div
              className="flex-1 min-w-0 flex items-center gap-1.5 pl-2.5 pr-1 rounded-xl border"
              style={{ backgroundColor: c.input, borderColor: c.border }}
            >
              <Search className="w-3.5 h-3.5 shrink-0" style={{ color: c.muted }} />
              <input
                type="search"
                autoCapitalize="none"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                value={modelSearchQuery}
                onChange={(e) => setModelSearchQuery(e.target.value)}
                placeholder="搜索模型名称或 ID…"
                className="flex-1 min-w-0 min-h-[38px] bg-transparent text-[12.5px] outline-none"
                style={{ color: c.text }}
              />
              {modelSearchQuery.length > 0 && (
                <button
                  type="button"
                  onClick={() => setModelSearchQuery('')}
                  className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 active:opacity-70"
                  style={{ color: c.muted }}
                  aria-label="清空搜索"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => void handleFetchAiModels()}
              disabled={loadingModels}
              className="min-h-[38px] px-2.5 rounded-xl border text-[12px] font-semibold flex items-center gap-1 shrink-0 whitespace-nowrap disabled:opacity-55 active:opacity-80"
              style={{ backgroundColor: c.input, borderColor: c.border, color: c.text }}
            >
              <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${loadingModels ? 'animate-spin' : ''}`} />
              <span>刷新列表</span>
            </button>
          </div>

          {/* Model List Body */}
          <div className="px-3.5 py-2.5 space-y-2 min-h-[160px]">
            {modelPickerTarget === 'memory' && (
              <button
                type="button"
                onClick={() => applyModelSelection('memory', '')}
                className="w-full px-3 py-2.5 rounded-xl border flex items-center justify-between gap-2 text-left active:opacity-80"
                style={{
                  backgroundColor: !aiMemoryModelDraft.trim() ? c.accentSoft : c.input,
                  borderColor: !aiMemoryModelDraft.trim() ? c.accent : c.border,
                }}
              >
                <div className="min-w-0">
                  <div
                    className="text-[13px] font-semibold"
                    style={{ color: !aiMemoryModelDraft.trim() ? c.accent : c.text }}
                  >
                    跟随主模型（省心）
                  </div>
                  <div className="text-[11px] font-mono truncate mt-0.5" style={{ color: c.muted }}>
                    {aiModelDraft ? `当前复用：${aiModelDraft}` : '未指定主模型'}
                  </div>
                </div>
                {!aiMemoryModelDraft.trim() && (
                  <Check className="w-4 h-4 shrink-0" style={{ color: c.accent }} />
                )}
              </button>
            )}

            {loadingModels && (
              <div
                className="py-6 flex items-center justify-center gap-2 text-[12.5px]"
                style={{ color: c.muted }}
              >
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span>正在拉取可用模型…</span>
              </div>
            )}

            {modelsErr && (
              <div
                className="rounded-xl px-3 py-2 text-[11.5px] flex items-start gap-1.5 break-words"
                style={{ backgroundColor: 'rgba(239, 68, 68, 0.1)', color: '#EF4444' }}
              >
                <XCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{modelsErr}</span>
              </div>
            )}

            {!loadingModels && filteredModels.length > 0 && (
              <div className="space-y-1.5">
                {filteredModels.map((m) => {
                  const currentModelValue =
                    modelPickerTarget === 'memory' ? aiMemoryModelDraft : aiModelDraft;
                  const active = currentModelValue === m.id;
                  const hasDistinctName = Boolean(m.displayName && m.displayName !== m.id);
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        if (modelPickerTarget) applyModelSelection(modelPickerTarget, m.id);
                      }}
                      className="w-full px-3 py-2.5 rounded-xl border flex items-center justify-between gap-2 text-left active:opacity-80"
                      style={{
                        backgroundColor: active ? c.accentSoft : c.input,
                        borderColor: active ? c.accent : c.border,
                      }}
                    >
                      <div className="min-w-0 flex-1">
                        <div
                          className={`text-[13px] font-semibold truncate ${
                            hasDistinctName ? '' : 'font-mono'
                          }`}
                          style={{ color: active ? c.accent : c.text }}
                        >
                          {m.displayName || m.id}
                        </div>
                        <div
                          className="font-mono text-[11px] truncate mt-0.5"
                          style={{ color: c.muted }}
                        >
                          {m.id}
                        </div>
                      </div>
                      {active && (
                        <Check className="w-4 h-4 shrink-0" style={{ color: c.accent }} />
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {!loadingModels && fetchedModels.length === 0 && !modelsErr && (
              <div className="py-5 text-center text-[12px]" style={{ color: c.muted }}>
                {aiBaseUrlDraft.trim()
                  ? '暂无已拉取模型，可点「刷新列表」或在下方手动输入'
                  : '请先填写 API Base URL，或直接在下方手动输入模型 ID'}
              </div>
            )}

            {!loadingModels && fetchedModels.length > 0 && filteredModels.length === 0 && (
              <div className="py-5 text-center text-[12px]" style={{ color: c.muted }}>
                未找到匹配 “{modelSearchQuery.trim()}” 的模型
              </div>
            )}
          </div>

          {/* Pinned Manual Custom Model ID Input */}
          <div
            className="sticky bottom-0 z-10 px-3.5 py-2.5 border-t space-y-1.5"
            style={{ backgroundColor: c.card, borderColor: c.border }}
          >
            <label
              htmlFor="mobile-custom-model-input"
              className="text-[11.5px] font-medium block"
              style={{ color: c.secondary }}
            >
              手动输入自定义模型 ID
            </label>
            <div className="flex items-center gap-2">
              <input
                id="mobile-custom-model-input"
                type="text"
                autoCapitalize="none"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                value={customModelDraft}
                onChange={(e) => setCustomModelDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && modelPickerTarget) {
                    e.preventDefault();
                    if (modelPickerTarget === 'memory' || customModelDraft.trim()) {
                      applyModelSelection(modelPickerTarget, customModelDraft);
                    }
                  }
                }}
                placeholder={
                  modelPickerTarget === 'memory'
                    ? '输入模型 ID，留空则跟随主模型'
                    : '如 gpt-4o-mini / deepseek-chat'
                }
                className="flex-1 min-w-0 min-h-[40px] px-3 rounded-xl border font-mono text-[12.5px] outline-none"
                style={{ backgroundColor: c.input, borderColor: c.border, color: c.text }}
              />
              <button
                type="button"
                disabled={modelPickerTarget === 'main' && !customModelDraft.trim()}
                onClick={() => {
                  if (modelPickerTarget) {
                    applyModelSelection(modelPickerTarget, customModelDraft);
                  }
                }}
                className="min-h-[40px] px-3.5 rounded-xl text-[12.5px] font-semibold shrink-0 whitespace-nowrap disabled:opacity-45 active:opacity-85"
                style={{ backgroundColor: c.accent, color: '#FFFFFF' }}
              >
                确定
              </button>
            </div>
          </div>
        </div>
      </MobileSheet>

      <PixelRefreshOverlay
        open={pixelRefreshOpen}
        onClose={(done) => {
          setPixelRefreshOpen(false);
          if (done) notify('OLED 像素养护已完成', 'success');
        }}
      />
    </div>
  );
};

interface ProfileNavRowProps {
  icon: React.ReactNode;
  iconBg: string;
  iconColor: string;
  title: string;
  subtitle: string;
  badgeText?: string;
  badgeTone?: 'ok' | 'muted';
  borderColor: string;
  textColor: string;
  mutedColor: string;
  inputBg: string;
  onClick: () => void;
}

const ProfileNavRow: React.FC<ProfileNavRowProps> = ({
  icon,
  iconBg,
  iconColor,
  title,
  subtitle,
  badgeText,
  badgeTone = 'muted',
  borderColor,
  textColor,
  mutedColor,
  inputBg,
  onClick,
}) => (
  <button
    type="button"
    onClick={onClick}
    className="w-full min-h-[60px] px-3.5 py-2.5 flex items-center gap-3 text-left border-b last:border-b-0 transition-opacity active:opacity-70"
    style={{ borderColor }}
  >
    <span
      className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0"
      style={{ backgroundColor: iconBg, color: iconColor }}
    >
      {icon}
    </span>
    <div className="flex-1 min-w-0">
      <div className="text-[14.5px] font-semibold leading-snug truncate" style={{ color: textColor }}>
        {title}
      </div>
      <div className="text-[11.5px] mt-0.5 truncate" style={{ color: mutedColor }}>
        {subtitle}
      </div>
    </div>
    {badgeText && (
      <span
        className="text-[10.5px] font-medium px-2 py-0.5 rounded-full shrink-0 whitespace-nowrap"
        style={{
          backgroundColor: badgeTone === 'ok' ? 'rgba(16, 185, 129, 0.14)' : inputBg,
          color: badgeTone === 'ok' ? '#10B981' : mutedColor,
        }}
      >
        {badgeText}
      </span>
    )}
    <ChevronRight className="w-4 h-4 shrink-0 opacity-60" style={{ color: mutedColor }} />
  </button>
);

interface StatTileProps {
  label: string;
  value: string;
  bg: string;
  text: string;
  muted: string;
}

const StatTile: React.FC<StatTileProps> = ({ label, value, bg, text, muted }) => (
  <div className="rounded-xl px-2 py-2.5 text-center min-w-0" style={{ backgroundColor: bg }}>
    <div className="text-[16px] font-bold truncate" style={{ color: text }}>
      {value}
    </div>
    <div className="text-[11px] mt-0.5 truncate" style={{ color: muted }}>
      {label}
    </div>
  </div>
);

interface MobileRangeRowProps {
  label: string;
  value: number;
  suffix?: string;
  min: number;
  max: number;
  step: number;
  accent: string;
  labelColor: string;
  valueColor: string;
  onChange: (value: number) => void;
}

const MobileRangeRow: React.FC<MobileRangeRowProps> = ({
  label,
  value,
  suffix = '',
  min,
  max,
  step,
  accent,
  labelColor,
  valueColor,
  onChange,
}) => (
  <label className="block space-y-1.5">
    <div className="flex items-center justify-between gap-3">
      <span className="text-[13px] min-w-0 flex-1 leading-snug" style={{ color: labelColor }}>
        {label}
      </span>
      <span
        className="text-[13px] font-mono font-semibold shrink-0 whitespace-nowrap"
        style={{ color: valueColor }}
      >
        {value}
        {suffix}
      </span>
    </div>
    <div className="min-h-[40px] flex items-center">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full h-6 cursor-pointer"
        style={{ accentColor: accent }}
      />
    </div>
  </label>
);

interface MobileToggleRowProps {
  label: string;
  subtitle?: string;
  checked: boolean;
  isDark: boolean;
  accent: string;
  borderColor: string;
  textColor: string;
  subtitleColor?: string;
  onChange: (checked: boolean) => void;
}

const MobileToggleRow: React.FC<MobileToggleRowProps> = ({
  label,
  subtitle,
  checked,
  isDark,
  accent,
  borderColor,
  textColor,
  subtitleColor,
  onChange,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    onClick={() => onChange(!checked)}
    className={`w-full min-h-[48px] flex items-center justify-between gap-3 text-left ${
      subtitle ? 'py-2' : ''
    }`}
    style={{ borderColor, color: textColor }}
  >
    <div className="min-w-0 flex-1">
      <span className={`text-[14px] block ${subtitle ? 'leading-snug' : 'truncate'}`}>
        {label}
      </span>
      {subtitle && (
        <span
          className="text-[11px] block mt-0.5 leading-snug"
          style={{ color: subtitleColor }}
        >
          {subtitle}
        </span>
      )}
    </div>
    <span
      className="relative inline-flex w-11 h-6 rounded-full shrink-0 transition-colors duration-200"
      style={{
        backgroundColor: checked ? accent : isDark ? '#3A3D47' : '#D1D5DB',
      }}
    >
      <span
        className={`inline-block w-5 h-5 rounded-full bg-white shadow transform transition-transform duration-200 mt-0.5 ${
          checked ? 'translate-x-[22px]' : 'translate-x-0.5'
        }`}
      />
    </span>
  </button>
);
