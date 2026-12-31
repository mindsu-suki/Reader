import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Lock,
  Play,
  Plus,
  RotateCcw,
  Search,
  Square,
  Unlock,
  Users,
  BookUser,
  ArchiveRestore,
} from 'lucide-react';
import type { MobileReadingTheme } from '../mobileThemes';
import { api } from '../../services/api';
import { useReaderStore } from '../../store/useReaderStore';
import { ttsController } from '../../tts/ttsController';
import { ttsListVoices, type TtsVoice } from '../../tts/ttsApi';
import {
  FALLBACK_VOICE_TEMPLATES,
  ROLE_PREVIEW_TIMEOUT_MS,
  buildRoleSaveTarget,
  createDraftRoleCharacter,
  findUnlistedSpeakerName,
  filterVoiceTemplatesExcludingVoice,
  getRoleEmptyState,
  pickAutoVoiceTemplate,
  resolveAutoLock,
  resolveManualRoleTier,
  type RoleCharacter,
  type RoleFilterKey,
  type TtsRoleStats,
  type VoiceTemplateInfo,
} from '../../tts/roleProfiles';
import {
  ttsGetCharacters,
  ttsResetCharacterVoice,
  ttsUpdateCharacterVoice,
} from '../../tts/ttsRolesApi';
import { useTtsStore } from '../../tts/useTtsStore';
import {
  VOICE_PROFILES_CHANGED_EVENT,
  notifyVoiceProfilesChanged,
  type OpenCharacterVoiceEditorDetail,
  type VoiceProfilesChangedDetail,
} from './ai-companion/companionNav';

interface Props {
  bookId: string | null;
  theme: MobileReadingTheme;
  onBack: () => void;
  backLabel?: string;
  isAiConfigured?: boolean;
  onOpenAiSettings?: () => void;
  focusRole?: OpenCharacterVoiceEditorDetail | null;
  onOpenCharacterBook?: (characterId?: string, characterName?: string) => void;
  onInnerBackRef?: React.MutableRefObject<(() => boolean) | null>;
  onDetailOpenChange?: (open: boolean) => void;
}

const AGE_LABELS: Record<string, string> = {
  child: '孩童',
  youth: '少年',
  young_adult: '青年',
  middle_aged: '中年',
  elder: '年长',
  unknown: '',
};

const TIER_BADGE: Record<string, string> = {
  S: '核心',
  A: '重要',
  B: '近期',
  C: '临时',
};

const PREVIEW_SAMPLE_TEXT = '你终于来了，我一直在这里等你。';

const EMPTY_STATS: TtsRoleStats = {
  totalCharacters: 0,
  coreCount: 0,
  importantCount: 0,
  recentCount: 0,
  archivedCount: 0,
  lockedCount: 0,
  temporaryCount: 0,
};

function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(Math.round(v), min), max);
}

function formatError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  const text = String(err ?? '').trim();
  return text || '未知错误';
}

export const MobileTtsRolesView: React.FC<Props> = ({
  bookId,
  theme,
  onBack,
  backLabel = '听书设置',
  isAiConfigured,
  onOpenAiSettings,
  focusRole,
  onOpenCharacterBook,
  onInnerBackRef,
  onDetailOpenChange,
}) => {
  const roleVersion = useTtsStore((s) => s.roleVersion);
  const currentChapter = useReaderStore((s) => s.activeChapterIndex);
  const globalSettings = useTtsStore((s) => s.settings);
  const currentSpeaker = useTtsStore((s) => s.currentSpeaker);
  const currentSpeakerTier = useTtsStore((s) => s.currentSpeakerTier);
  const readMode = useTtsStore((s) => s.settings.readMode);
  const ttsStatus = useTtsStore((s) => s.status);
  const effectiveNarratorVoice = globalSettings.narratorVoice || globalSettings.voice;

  const [characters, setCharacters] = useState<RoleCharacter[]>([]);
  const [stats, setStats] = useState<TtsRoleStats>(EMPTY_STATS);
  const [templates, setTemplates] = useState<VoiceTemplateInfo[]>(FALLBACK_VOICE_TEMPLATES);
  const [voices, setVoices] = useState<TtsVoice[]>([]);
  const [filter, setFilter] = useState<RoleFilterKey>('active');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<RoleCharacter | null>(null);
  const [isDraft, setIsDraft] = useState(false);
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [hasLoadedList, setHasLoadedList] = useState(false);
  const [draftTierHint, setDraftTierHint] = useState<string | null>(null);

  const [draftVoice, setDraftVoice] = useState('');
  const [draftTemplate, setDraftTemplate] = useState('');
  const [draftPitch, setDraftPitch] = useState(0);
  const [draftRate, setDraftRate] = useState(0);
  const [draftLocked, setDraftLocked] = useState(true);
  const [saving, setSaving] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [previewStarting, setPreviewStarting] = useState(false);

  const lockTouchedRef = useRef(false);
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewGenRef = useRef(0);
  const listSeqRef = useRef(0);
  const inDetailRef = useRef(false);
  const templatesRef = useRef(templates);
  templatesRef.current = templates;

  const subtleBg = theme.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)';
  const borderColor = theme.border;
  const cardStyle = { backgroundColor: subtleBg, borderColor };

  const clearPreviewTimer = useCallback(() => {
    if (previewTimer.current !== null) {
      clearTimeout(previewTimer.current);
      previewTimer.current = null;
    }
  }, []);

  const stopPreview = useCallback(() => {
    previewGenRef.current += 1;
    clearPreviewTimer();
    ttsController.stopPreviewVoice();
    setPreviewing(false);
    setPreviewStarting(false);
  }, [clearPreviewTimer]);

  useEffect(() => {
    let cancelled = false;
    void ttsListVoices()
      .then((list) => {
        if (!cancelled && list.length > 0) setVoices(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const loadCharacters = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!bookId) return;
      const seq = ++listSeqRef.current;
      if (!opts?.silent) setLoading(true);
      try {
        const trimmedQuery = query.trim();
        const isSearching = Boolean(trimmedQuery);
        const res = await ttsGetCharacters({
          bookId,
          tier:
            filter === 'archived'
              ? 'archived'
              : isSearching
                ? null
                : filter === 'locked' || filter === 'active'
                  ? null
                  : filter,
          includeArchived: filter === 'archived' || isSearching,
          query: trimmedQuery || null,
          limit: filter === 'active' && !isSearching ? 100 : 200,
          narratorVoice: effectiveNarratorVoice,
        });
        if (seq !== listSeqRef.current) return;
        let list = res.characters;
        if (filter === 'locked' && !isSearching) {
          list = list.filter((c) => c.locked);
        }
        if (filter === 'active' && !isSearching) {
          list = list.filter((c) => !c.archived);
        }
        if (isSearching) {
          list = [...list].sort((a, b) => Number(a.archived) - Number(b.archived));
        }
        setCharacters(list);
        setStats(res.stats);
        // Keep full template pool in state and derive non-narrator templates when rendering / picking.
        setTemplates((prev) => {
          const merged = [...FALLBACK_VOICE_TEMPLATES];
          for (const t of [...res.templates, ...prev]) {
            if (!merged.some((m) => m.id === t.id)) merged.push(t);
          }
          return merged;
        });
        setListError(null);
        setHasLoadedList(true);
      } catch (err) {
        if (seq !== listSeqRef.current) return;
        setListError(`读取角色档案失败：${formatError(err)}`);
      } finally {
        if (seq === listSeqRef.current && !opts?.silent) setLoading(false);
      }
    },
    [bookId, effectiveNarratorVoice, filter, query],
  );

  useEffect(() => {
    if (selected !== null) return;
    const t = setTimeout(() => void loadCharacters(), 180);
    return () => clearTimeout(t);
  }, [loadCharacters, roleVersion, selected]);

  // Only roleVersion changes while in detail drive background refreshes, avoiding duplicate requests.
  useEffect(() => {
    if (!inDetailRef.current) return;
    const t = setTimeout(() => void loadCharacters({ silent: true }), 120);
    return () => clearTimeout(t);
  }, [loadCharacters, roleVersion]);

  // Stop preview when returning to list; unmount cleanup covers sheet close / subview switch.
  useEffect(() => {
    inDetailRef.current = selected !== null;
    if (!selected) stopPreview();
  }, [selected, stopPreview]);

  const syncSnapshotRef = useRef({ selected, isDraft, saving, draftVoice, draftTemplate, draftPitch, draftRate, draftLocked });
  syncSnapshotRef.current = { selected, isDraft, saving, draftVoice, draftTemplate, draftPitch, draftRate, draftLocked };

  useEffect(() => {
    if (!bookId || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const onVoiceProfilesChanged = (ev: Event) => {
      const snap = syncSnapshotRef.current;
      if (!snap.selected || snap.isDraft || snap.saving) return;
      const detail = (ev as CustomEvent<VoiceProfilesChangedDetail>).detail;
      if (detail?.bookId && detail.bookId !== bookId) return;
      const roleId = snap.selected.id;
      const roleName = snap.selected.name;
      void ttsGetCharacters({
        bookId,
        query: null,
        includeArchived: true,
        limit: 300,
        narratorVoice: effectiveNarratorVoice,
      })
        .then((res) => {
          const latest = syncSnapshotRef.current;
          if (!latest.selected || latest.selected.id !== roleId || latest.saving) return;
          const fresh =
            res.characters.find((c) => c.id === roleId) ??
            res.characters.find((c) => c.name === roleName || c.aliases.includes(roleName));
          if (!fresh) return;
          const prev = latest.selected;
          if (latest.draftVoice === prev.voice) {
            setDraftVoice(fresh.voice === effectiveNarratorVoice ? prev.voice : fresh.voice);
          }
          if (latest.draftTemplate === (prev.voiceTemplate || '')) {
            setDraftTemplate(fresh.voiceTemplate || '');
          }
          if (latest.draftPitch === prev.pitch) setDraftPitch(fresh.pitch);
          if (latest.draftRate === prev.rate) setDraftRate(fresh.rate);
          if (latest.draftLocked === prev.locked) setDraftLocked(fresh.locked);
          lockTouchedRef.current = false;
          setSelected(fresh);
        })
        .catch(() => undefined);
    };
    window.addEventListener(VOICE_PROFILES_CHANGED_EVENT, onVoiceProfilesChanged);
    return () => window.removeEventListener(VOICE_PROFILES_CHANGED_EVENT, onVoiceProfilesChanged);
  }, [bookId, effectiveNarratorVoice]);

  useEffect(() => {
    return () => {
      previewGenRef.current += 1;
      if (previewTimer.current !== null) clearTimeout(previewTimer.current);
      previewTimer.current = null;
      ttsController.stopPreviewVoice();
    };
  }, []);

  const applyProfileToDraft = (c: RoleCharacter, nextIsDraft: boolean, tierHint: string | null = null) => {
    stopPreview();
    lockTouchedRef.current = false;
    setIsDraft(nextIsDraft);
    setDraftTierHint(tierHint);
    setSelected(c);
    if (c.voice === effectiveNarratorVoice) {
      const tpl = pickAutoVoiceTemplate(
        templatesRef.current,
        { gender: c.gender, ageGroup: c.ageGroup, personality: c.personality, name: c.name },
        effectiveNarratorVoice,
      );
      setDraftVoice(tpl.voice);
      setDraftTemplate(tpl.id);
      setDraftPitch(tpl.pitch);
      setDraftRate(tpl.rate);
    } else {
      setDraftVoice(c.voice);
      setDraftTemplate(c.voiceTemplate || '');
      setDraftPitch(c.pitch);
      setDraftRate(c.rate);
    }
    setDraftLocked(c.locked);
    setNotice(null);
    setDetailError(null);
  };

  const closeDetail = () => {
    stopPreview();
    setSaving(false);
    setIsDraft(false);
    setDraftTierHint(null);
    setSelected(null);
    setNotice(null);
    setDetailError(null);
    lockTouchedRef.current = false;
  };

  useEffect(() => {
    if (!onInnerBackRef) return;
    onInnerBackRef.current = () => {
      if (!selected) return false;
      closeDetail();
      return true;
    };
    return () => {
      onInnerBackRef.current = null;
    };
  });

  useEffect(() => {
    onDetailOpenChange?.(selected !== null);
  }, [selected, onDetailOpenChange]);


  useEffect(() => {
    if (!bookId || !focusRole || (!focusRole.characterId && !focusRole.characterName)) return;
    const seq = ++listSeqRef.current;
    const targetName = (focusRole.characterName ?? '').trim();
    const targetId = (focusRole.characterId ?? '').trim();
    void ttsGetCharacters({
      bookId,
      query: targetName || null,
      includeArchived: true,
      limit: 200,
      narratorVoice: effectiveNarratorVoice,
    })
      .then((res) => {
        if (seq !== listSeqRef.current) return;
        const found =
          (targetId ? res.characters.find((c) => c.id === targetId) : undefined) ??
          (targetName
            ? res.characters.find((c) => c.name === targetName || c.aliases.includes(targetName))
            : undefined);
        if (found) {
          applyProfileToDraft(found, false);
        } else if (targetName) {
          const draft = createDraftRoleCharacter(
            targetName,
            filterVoiceTemplatesExcludingVoice(templatesRef.current, effectiveNarratorVoice),
            { tier: 'B', locked: true },
          );
          applyProfileToDraft(draft, true, null);
        }
      })
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, focusRole?.seq, effectiveNarratorVoice]);  const voiceName = useMemo(() => {
    const map = new Map<string, string>();
    for (const v of voices) map.set(v.id, v.name);
    return (id: string) => {
      const known = map.get(id);
      if (known) return known;
      const short = id.replace('zh-CN-', '').replace('Neural', '');
      return short || id;
    };
  }, [voices]);

  // Rebind draft voice when narrator voice changes and the current draft voice now collides.
  const lastNarratorRef = useRef(effectiveNarratorVoice);
  useEffect(() => {
    const prevNarrator = lastNarratorRef.current;
    lastNarratorRef.current = effectiveNarratorVoice;
    if (prevNarrator === effectiveNarratorVoice) return;
    setDraftVoice((curVoice) => {
      if (curVoice !== effectiveNarratorVoice) return curVoice;
      const tpl = pickAutoVoiceTemplate(
        templatesRef.current,
        {
          gender: selected?.gender ?? '',
          ageGroup: selected?.ageGroup ?? '',
          personality: selected?.personality ?? [],
          name: selected?.name ?? '',
        },
        effectiveNarratorVoice,
      );
      setDraftTemplate(tpl.id);
      setDraftPitch(tpl.pitch);
      setDraftRate(tpl.rate);
      setNotice('原音色已用作旁白，已自动为该角色更换其他音色（保存后生效）');
      return tpl.voice;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveNarratorVoice]);

  const autoLockIfUntouched = () => {
    setDraftLocked((cur) => resolveAutoLock(cur, lockTouchedRef.current));
  };

  const handleSelectTemplate = (templateId: string) => {
    setDraftTemplate(templateId);
    autoLockIfUntouched();
    const tpl = templates.find((t) => t.id === templateId);
    if (tpl) {
      setDraftVoice(tpl.voice);
      setDraftPitch(tpl.pitch);
      setDraftRate(tpl.rate);
    }
  };

  const handlePreview = async () => {
    if (previewing || previewStarting) {
      stopPreview();
      return;
    }
    const gen = ++previewGenRef.current;
    clearPreviewTimer();
    setDetailError(null);
    setPreviewing(true);
    setPreviewStarting(true);
    try {
      await ttsController.previewVoice(
        {
          voice: draftVoice || globalSettings.voice,
          rate: clamp(globalSettings.rate + draftRate, -90, 200),
          pitch: clamp(globalSettings.pitch + draftPitch, -100, 100),
          volume: globalSettings.volume,
        },
        PREVIEW_SAMPLE_TEXT,
      );
      // Stop / close during synthesis or play() startup invalidates this run.
      if (previewGenRef.current !== gen) return;
      setPreviewStarting(false);
      previewTimer.current = setTimeout(() => {
        previewTimer.current = null;
        if (previewGenRef.current !== gen) return;
        previewGenRef.current += 1;
        ttsController.stopPreviewVoice();
        setPreviewing(false);
        setPreviewStarting(false);
      }, ROLE_PREVIEW_TIMEOUT_MS);
    } catch (err) {
      if (previewGenRef.current !== gen) return;
      setDetailError(`试听失败：${formatError(err)}`);
      setPreviewing(false);
      setPreviewStarting(false);
    }
  };

  const handleSave = async () => {
    if (!bookId || !selected || saving) return;
    const target = buildRoleSaveTarget(selected, isDraft);
    if (!target.characterName) {
      setDetailError('角色姓名不能为空');
      return;
    }
    const voice = draftVoice || selected.voice || globalSettings.voice;
    if (voice === effectiveNarratorVoice) {
      setDetailError('该音色当前已设为旁白音色，不能分配给角色，请另选一个音色。');
      return;
    }
    stopPreview();
    setSaving(true);
    setDetailError(null);
    try {
      const updated = await ttsUpdateCharacterVoice({
        bookId,
        characterId: target.characterId,
        characterName: target.characterName,
        voice,
        pitch: draftPitch,
        rate: draftRate,
        voiceTemplate: draftTemplate || null,
        locked: draftLocked,
        tier: isDraft ? draftTierHint : null,
        narratorVoice: effectiveNarratorVoice,
      });
      setIsDraft(false);
      setDraftTierHint(null);
      setSelected(updated);
      setDraftVoice(updated.voice);
      setDraftTemplate(updated.voiceTemplate || '');
      setDraftPitch(updated.pitch);
      setDraftRate(updated.rate);
      setDraftLocked(updated.locked);
      lockTouchedRef.current = false;
      useTtsStore.getState().bumpRoleVersion();
      void ttsController.refreshRoleVoices();
      notifyVoiceProfilesChanged({
        bookId,
        characterId: updated.id,
        characterName: updated.name || target.characterName,
      });
      setNotice(draftLocked ? '已保存并锁定该角色音色' : '已保存角色音色（未锁定，后续分析可能调整）');
    } catch (err) {
      setDetailError(`保存失败：${formatError(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    if (!bookId || !selected || saving) return;
    stopPreview();
    setDetailError(null);
    const tpl = pickAutoVoiceTemplate(templatesRef.current, {
      gender: selected.gender,
      ageGroup: selected.ageGroup,
      personality: selected.personality,
      name: selected.name,
    }, effectiveNarratorVoice);
    if (isDraft) {
      setDraftTemplate(tpl.id);
      setDraftVoice(tpl.voice);
      setDraftPitch(tpl.pitch);
      setDraftRate(tpl.rate);
      setDraftLocked(false);
      lockTouchedRef.current = false;
      setNotice('已恢复默认音色参数（未锁定），点击「保存」后生效');
      return;
    }
    const target = buildRoleSaveTarget(selected, false);
    setSaving(true);
    try {
      let updated: RoleCharacter;
      if (!target.characterId) {
        updated = await ttsUpdateCharacterVoice({
          bookId,
          characterId: null,
          characterName: target.characterName,
          voice: tpl.voice,
          pitch: tpl.pitch,
          rate: tpl.rate,
          voiceTemplate: tpl.id,
          locked: false,
          tier: null,
          narratorVoice: effectiveNarratorVoice,
        });
      } else {
        try {
          updated = await ttsResetCharacterVoice({
            bookId,
            characterId: target.characterId,
            characterName: target.characterName,
            narratorVoice: effectiveNarratorVoice,
          });
        } catch (err) {
          // Index-only C-tier entries expose ch_* display ids that are absent from voices.json.
          if (!formatError(err).includes('未找到该角色档案')) throw err;
          updated = await ttsUpdateCharacterVoice({
            bookId,
            characterId: null,
            characterName: target.characterName,
            voice: tpl.voice,
            pitch: tpl.pitch,
            rate: tpl.rate,
            voiceTemplate: tpl.id,
            locked: false,
            tier: null,
            narratorVoice: effectiveNarratorVoice,
          });
        }
      }
      setIsDraft(false);
      setDraftTierHint(null);
      setSelected(updated);
      setDraftVoice(updated.voice);
      setDraftTemplate(updated.voiceTemplate || '');
      setDraftPitch(updated.pitch);
      setDraftRate(updated.rate);
      setDraftLocked(updated.locked);
      lockTouchedRef.current = false;
      useTtsStore.getState().bumpRoleVersion();
      void ttsController.refreshRoleVoices();
      notifyVoiceProfilesChanged({
        bookId,
        characterId: updated.id,
        characterName: updated.name || target.characterName,
      });
      setNotice('已恢复自动分配音色（已解除锁定）');
    } catch (err) {
      setDetailError(`恢复失败：${formatError(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleRestoreFromArchive = async () => {
    if (!bookId || !selected || saving || isDraft) return;
    stopPreview();
    setSaving(true);
    setDetailError(null);
    const nextTier = selected.tier === 'C' ? 'B' : selected.tier;
    const voice =
      draftVoice && draftVoice !== effectiveNarratorVoice
        ? draftVoice
        : selected.voice !== effectiveNarratorVoice
          ? selected.voice
          : pickAutoVoiceTemplate(
              templatesRef.current,
              {
                gender: selected.gender,
                ageGroup: selected.ageGroup,
                personality: selected.personality,
                name: selected.name,
              },
              effectiveNarratorVoice,
            ).voice;
    try {
      const updated = await ttsUpdateCharacterVoice({
        bookId,
        characterId: buildRoleSaveTarget(selected, false).characterId,
        characterName: selected.name,
        voice,
        pitch: draftPitch,
        rate: draftRate,
        voiceTemplate: draftTemplate || null,
        locked: true,
        tier: nextTier,
        narratorVoice: effectiveNarratorVoice,
      });
      await api
        .aiUpdateCharacter({
          bookId,
          characterId: updated.id || selected.id,
          archived: false,
          tier: nextTier,
          tierLocked: true,
          currentChapter,
        })
        .catch(() => undefined);
      setSelected(updated);
      setDraftVoice(updated.voice);
      setDraftLocked(true);
      lockTouchedRef.current = true;
      useTtsStore.getState().bumpRoleVersion();
      void ttsController.refreshRoleVoices();
      notifyVoiceProfilesChanged({
        bookId,
        characterId: updated.id,
        characterName: updated.name || selected.name,
      });
      setNotice(`已调出来（恢复为 ${nextTier} 级活跃角色并锁定），已听章节配音档案已同步`);
    } catch (err) {
      setDetailError(`调出来失败：${formatError(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const unlistedSpeaker = useMemo(() => {
    if (readMode !== 'multi' || !bookId) return null;
    if (ttsStatus === 'idle' || ttsStatus === 'error') return null;
    if (!hasLoadedList || loading || filter !== 'active' || query.trim()) return null;
    return findUnlistedSpeakerName(currentSpeaker, characters);
  }, [characters, currentSpeaker, filter, hasLoadedList, loading, query, readMode, ttsStatus, bookId]);

  const openCurrentSpeakerDraft = () => {
    if (!unlistedSpeaker) return;
    const tier = resolveManualRoleTier(currentSpeakerTier);
    const draft = createDraftRoleCharacter(
      unlistedSpeaker,
      filterVoiceTemplatesExcludingVoice(templates, effectiveNarratorVoice),
      { tier, locked: true },
    );
    applyProfileToDraft(draft, true, tier);
  };

  const openManualAdd = () => {
    const draft = createDraftRoleCharacter(
      '',
      filterVoiceTemplatesExcludingVoice(templates, effectiveNarratorVoice),
      { tier: 'B', locked: true },
    );
    applyProfileToDraft(draft, true, null);
  };

  const updateDraftName = (name: string) => {
    setSelected((prev) =>
      prev ? { ...prev, name, tier: prev.tier === 'S' || prev.tier === 'A' ? prev.tier : 'B' } : prev,
    );
    setNotice(null);
  };

  if (!bookId) {
    return (
      <div className="px-4 py-6 text-[13px]" style={{ color: theme.secondary }}>
        请先打开一本书，再管理本书角色配音。
      </div>
    );
  }

  if (selected) {
    const allVoiceOptions =
      voices.length > 0
        ? voices
        : templates
            .filter((t, i, arr) => arr.findIndex((x) => x.voice === t.voice) === i)
            .map((t) => ({ id: t.voice, name: voiceName(t.voice), gender: t.gender, locale: '' }));
    const nonNarratorVoiceOptions = allVoiceOptions.filter((v) => v.id !== effectiveNarratorVoice);
    const hasDraftVoice =
      draftVoice !== effectiveNarratorVoice && nonNarratorVoiceOptions.some((v) => v.id === draftVoice);
    const voiceOptions = hasDraftVoice
      ? nonNarratorVoiceOptions
      : nonNarratorVoiceOptions.length > 0
        ? nonNarratorVoiceOptions
        : allVoiceOptions;
    const inputStyle: React.CSSProperties = {
      colorScheme: theme.isDark ? 'dark' : 'light',
      backgroundColor: theme.surface,
      color: theme.text,
      border: `1px solid ${theme.border}`,
    };
    const shownTier = isDraft
      ? selected.tier === 'S' || selected.tier === 'A'
        ? selected.tier
        : 'B'
      : selected.tier;

    return (
      <div className="px-4 py-3 space-y-4">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={closeDetail}
            className="h-9 px-2.5 rounded-xl flex items-center gap-1 text-[13px] shrink-0 active:opacity-70"
            style={cardStyle}
          >
            <ArrowLeft className="w-4 h-4" /> 角色列表
          </button>
          <div className="text-sm font-semibold truncate flex-1">{selected.name || '未命名角色'}</div>
          {onOpenCharacterBook ? (
            <button
              type="button"
              onClick={() => {
                stopPreview();
                onOpenCharacterBook(isDraft ? undefined : selected.id, selected.name || undefined);
              }}
              className="h-9 px-2.5 rounded-xl flex items-center gap-1 text-[12px] shrink-0 active:opacity-70"
              style={cardStyle}
            >
              <BookUser className="w-3.5 h-3.5" style={{ color: theme.accent }} /> 人物志
            </button>
          ) : null}
        </div>

        {isDraft && (
          <div className="space-y-2">
            <div className="text-[13px]">角色姓名</div>
            <input
              type="text"
              value={selected.name}
              onChange={(e) => updateDraftName(e.target.value)}
              placeholder="输入角色姓名或称呼，如：柳如烟"
              className="w-full h-11 rounded-xl px-3 text-[14px] outline-none"
              style={inputStyle}
            />
            <div className="text-[11px] leading-relaxed" style={{ color: theme.secondary }}>
              保存后会为该名字创建角色音色档案并加入本书列表。名字需与 AI 识别出的说话人称呼一致（或为其别名）才会匹配。
            </div>
          </div>
        )}

        <div className="rounded-2xl p-3.5 border space-y-2" style={cardStyle}>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span
              className="px-2 py-0.5 rounded-full"
              style={{ backgroundColor: theme.accent, color: '#fff' }}
            >
              {TIER_BADGE[shownTier] ?? shownTier}角色
            </span>
            {isDraft && (
              <span className="px-2 py-0.5 rounded-full border" style={{ borderColor }}>
                未保存
              </span>
            )}
            {selected.locked && !isDraft && (
              <span className="px-2 py-0.5 rounded-full border" style={{ borderColor }}>
                已锁定
              </span>
            )}
            {selected.archived && (
              <span className="px-2 py-0.5 rounded-full border" style={{ borderColor }}>
                已归档
              </span>
            )}
            {AGE_LABELS[selected.ageGroup] && (
              <span style={{ color: theme.secondary }}>{AGE_LABELS[selected.ageGroup]}</span>
            )}
            {selected.personality.slice(0, 3).map((p) => (
              <span key={p} className="px-1.5 py-0.5 rounded" style={cardStyle}>
                {p}
              </span>
            ))}
          </div>
          {isDraft ? (
            <div className="text-[11px]" style={{ color: theme.secondary }}>
              当前正在说话的角色，保存后将按所选音色与参数参与配音。
            </div>
          ) : (
            <div className="text-[11px]" style={{ color: theme.secondary }}>
              在第 {selected.firstChapter + 1}–{selected.lastChapter + 1} 章出现 · 覆盖{' '}
              {selected.dialogueChapterCount} 个章节 · {selected.totalLines} 句对白
            </div>
          )}
          {selected.aliases.length > 0 && (
            <div className="text-[11px]" style={{ color: theme.secondary }}>
              别名：{selected.aliases.join('、')}
            </div>
          )}
        </div>

        {selected.archived && !isDraft && (
          <div
            className="rounded-2xl p-3 border space-y-2"
            style={{ backgroundColor: theme.isDark ? 'rgba(250,132,60,0.12)' : 'rgba(234,88,12,0.08)', borderColor: theme.accent }}
          >
            <div className="text-[12px] leading-relaxed" style={{ color: theme.text }}>
              该角色当前已归档，默认配音不会使用专属音色档案。调出来后将提升/保留等级、锁定等级与音色，避免再次被自动归档。
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleRestoreFromArchive()}
              className="w-full h-10 rounded-xl flex items-center justify-center gap-1.5 text-[13px] font-semibold text-white active:opacity-85 disabled:opacity-50"
              style={{ backgroundColor: theme.accent }}
            >
              <ArchiveRestore className="w-4 h-4" />
              <span>{saving ? '正在调出来…' : '调出来（恢复活跃）'}</span>
            </button>
            <p className="m-0 text-[11px]" style={{ color: theme.secondary }}>
              恢复后锁定当前等级，已听章节将同步更新角色配音
            </p>
          </div>
        )}

        <div className="space-y-3">
          <div>
            <div className="text-[13px] mb-1.5">声音模板</div>
            <select
              value={draftTemplate}
              onChange={(e) => handleSelectTemplate(e.target.value)}
              className="w-full h-11 rounded-xl px-3 text-[14px] outline-none"
              style={inputStyle}
            >
              <option value="">自定义音色</option>
              {templates
                .filter((t) => t.voice !== effectiveNarratorVoice)
                .map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}（{t.description}）
                  </option>
                ))}
            </select>
          </div>
          <div>
            <div className="text-[13px] mb-1.5">基础音色</div>
            <select
              value={draftVoice}
              onChange={(e) => {
                setDraftVoice(e.target.value);
                setDraftTemplate('');
                autoLockIfUntouched();
              }}
              className="w-full h-11 rounded-xl px-3 text-[14px] outline-none"
              style={inputStyle}
            >
              {voiceOptions.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="flex justify-between text-[13px] mb-1">
              <span>语速偏移</span>
              <span style={{ color: theme.secondary }}>
                {draftRate > 0 ? '+' : ''}
                {draftRate}%
              </span>
            </div>
            <input
              type="range"
              aria-label="语速偏移"
              min={-50}
              max={50}
              step={1}
              value={draftRate}
              onChange={(e) => {
                setDraftRate(Number(e.target.value));
                autoLockIfUntouched();
              }}
              className="w-full"
              style={{ accentColor: theme.accent }}
            />
          </div>
          <div>
            <div className="flex justify-between text-[13px] mb-1">
              <span>音调偏移</span>
              <span style={{ color: theme.secondary }}>
                {draftPitch > 0 ? '+' : ''}
                {draftPitch} Hz
              </span>
            </div>
            <input
              type="range"
              aria-label="音调偏移"
              min={-50}
              max={50}
              step={1}
              value={draftPitch}
              onChange={(e) => {
                setDraftPitch(Number(e.target.value));
                autoLockIfUntouched();
              }}
              className="w-full"
              style={{ accentColor: theme.accent }}
            />
          </div>

          <button
            type="button"
            onClick={() => void handlePreview()}
            className="w-full h-11 rounded-xl flex items-center justify-center gap-2 text-[14px] font-medium active:opacity-80"
            style={cardStyle}
          >
            {previewing ? (
              <>
                <Square className="w-4 h-4" />
                {previewStarting ? '准备试听…（点击取消）' : '停止试听'}
              </>
            ) : (
              <>
                <Play className="w-4 h-4" /> 试听声音
              </>
            )}
          </button>

          <div
            className="flex items-center justify-between gap-3 rounded-xl px-3 min-h-11 py-2"
            style={cardStyle}
          >
            <div className="min-w-0">
              <span className="flex items-center gap-1.5 text-[13px]">
                {draftLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                锁定角色音色
              </span>
              <div className="text-[10px] mt-0.5" style={{ color: theme.secondary }}>
                {lockTouchedRef.current
                  ? '已手动指定锁定状态，修改音色参数不会自动改变'
                  : '防止后续 AI 分析覆盖；手动调参会自动开启锁定'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                lockTouchedRef.current = true;
                setDraftLocked((v) => !v);
              }}
              className="h-7 px-3 rounded-full text-[12px] font-medium shrink-0"
              style={{
                backgroundColor: draftLocked ? theme.accent : theme.surface,
                color: draftLocked ? '#fff' : theme.text,
              }}
            >
              {draftLocked ? '已锁定' : '未锁定'}
            </button>
          </div>
        </div>

        {detailError && <div className="text-[12px] text-red-500 break-words">{detailError}</div>}
        {notice && (
          <div className="text-[12px]" style={{ color: theme.accent }}>
            {notice}
          </div>
        )}

        <div className="grid grid-cols-2 gap-2 pb-2">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleReset()}
            className="h-11 rounded-xl flex items-center justify-center gap-1.5 text-[13px] font-medium active:opacity-80 disabled:opacity-40"
            style={cardStyle}
          >
            <RotateCcw className="w-3.5 h-3.5" /> {isDraft ? '恢复默认音色' : '恢复自动分配'}
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="h-11 rounded-xl flex items-center justify-center text-[14px] font-semibold active:opacity-80 disabled:opacity-40"
            style={{ backgroundColor: theme.accent, color: '#fff' }}
          >
            {saving ? '保存中…' : '保存'}
          </button>
        </div>
      </div>
    );
  }

  const filterChips: Array<{ key: RoleFilterKey; label: string; count?: number }> = [
    { key: 'active', label: '全部活跃' },
    { key: 'S', label: '核心', count: stats.coreCount },
    { key: 'A', label: '重要', count: stats.importantCount },
    { key: 'B', label: '近期', count: stats.recentCount },
    { key: 'C', label: '临时' },
    { key: 'locked', label: '已锁定', count: stats.lockedCount },
    { key: 'archived', label: '已归档', count: stats.archivedCount },
  ];
  const emptyState = getRoleEmptyState(filter, query);
  const activeQuery = query.trim();

  return (
    <div className="px-4 py-3 space-y-3">
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={() => {
            stopPreview();
            onBack();
          }}
          className="h-9 px-2.5 rounded-xl flex items-center gap-1 text-[13px] active:opacity-70"
          style={cardStyle}
        >
          <ArrowLeft className="w-4 h-4" /> {backLabel}
        </button>
        <div className="flex items-center gap-2">
          <span className="text-[12px]" style={{ color: theme.secondary }}>
            已收录 {stats.totalCharacters} 个角色
          </span>
          {onOpenCharacterBook ? (
            <button
              type="button"
              onClick={() => onOpenCharacterBook()}
              className="h-8 px-2.5 rounded-xl flex items-center gap-1 text-[12px] active:opacity-70"
              style={cardStyle}
            >
              <BookUser className="w-3.5 h-3.5" style={{ color: theme.accent }} /> 人物志
            </button>
          ) : null}
        </div>
      </div>

      <div className="flex items-center gap-2">
        <div className="flex-1 flex items-center gap-2 rounded-xl px-3 h-10 border" style={cardStyle}>
          <Search className="w-4 h-4 shrink-0" style={{ color: theme.secondary }} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索角色姓名或别名…"
            aria-label="搜索角色姓名或别名"
            className="w-full bg-transparent outline-none text-[13px]"
            style={{ color: theme.text }}
          />
        </div>
        <button
          type="button"
          onClick={openManualAdd}
          className="h-10 px-3 rounded-xl flex items-center gap-1 text-[12px] font-medium shrink-0 active:opacity-75"
          style={{ backgroundColor: subtleBg, color: theme.accent, border: `1px solid ${borderColor}` }}
        >
          <Plus className="w-3.5 h-3.5" /> 添加角色
        </button>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {filterChips.map((f) => {
          const activeFilter = filter === f.key;
          return (
            <button
              key={f.key}
              type="button"
              onClick={() => setFilter(f.key)}
              className="h-8 px-2.5 rounded-full text-[12px] active:opacity-75"
              style={{
                backgroundColor: activeFilter ? theme.accent : subtleBg,
                color: activeFilter ? '#fff' : theme.text,
              }}
            >
              {f.label}
              {f.count !== undefined ? ` ${f.count}` : ''}
            </button>
          );
        })}
      </div>

      {activeQuery && (
        <div className="text-[11px] flex items-center justify-between gap-2" style={{ color: theme.secondary }}>
          <span>搜索已包含已归档角色（结果展示含归档匹配，可进入详情调出来）</span>
        </div>
      )}

      {unlistedSpeaker && (
        <button
          type="button"
          onClick={openCurrentSpeakerDraft}
          className="w-full rounded-xl p-3 border text-left flex items-center justify-between gap-2 active:opacity-80"
          style={{
            backgroundColor: theme.isDark
              ? 'rgba(255,255,255,0.07)'
              : 'rgba(0,0,0,0.03)',
            borderColor: theme.accent,
          }}
        >
          <span className="flex items-center gap-2 min-w-0 text-[13px]">
            <Users className="w-4 h-4 shrink-0" style={{ color: theme.accent }} />
            <span className="truncate">
              当前说话：{unlistedSpeaker}
              <span style={{ color: theme.secondary }}>（未收录）</span>
            </span>
          </span>
          <span className="text-[12px] font-medium shrink-0" style={{ color: theme.accent }}>
            立即设置音色 →
          </span>
        </button>
      )}

      {listError && <div className="text-[12px] text-red-500 break-words">{listError}</div>}
      {loading && (
        <div className="text-[12px] py-2" style={{ color: theme.secondary }}>
          正在读取角色档案…
        </div>
      )}
      {!loading && characters.length === 0 && (
        <div
          className="rounded-2xl p-4 text-[12px] leading-relaxed space-y-2.5"
          style={{ color: theme.secondary, ...cardStyle }}
        >
          <div className="text-[13px] font-medium" style={{ color: theme.text }}>
            {emptyState.title}
          </div>
          <div>{emptyState.description}</div>
          <div className="flex flex-wrap gap-2 pt-1">
            {activeQuery && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="h-8 px-3 rounded-full text-[12px] font-medium active:opacity-75"
                style={{ backgroundColor: theme.surface, color: theme.accent, border: `1px solid ${theme.border}` }}
              >
                清空搜索
              </button>
            )}
            {activeQuery && filter !== 'C' && (
              <button
                type="button"
                onClick={() => setFilter('C')}
                className="h-8 px-3 rounded-full text-[12px] font-medium active:opacity-75"
                style={{ backgroundColor: theme.surface, color: theme.text, border: `1px solid ${theme.border}` }}
              >
                到「临时」中查找
              </button>
            )}
            {!activeQuery && filter !== 'active' && (
              <button
                type="button"
                onClick={() => setFilter('active')}
                className="h-8 px-3 rounded-full text-[12px] font-medium active:opacity-75"
                style={{ backgroundColor: theme.surface, color: theme.accent, border: `1px solid ${theme.border}` }}
              >
                查看全部活跃
              </button>
            )}
            <button
              type="button"
              onClick={openManualAdd}
              className="h-8 px-3 rounded-full text-[12px] font-medium active:opacity-75"
              style={{ backgroundColor: theme.surface, color: theme.accent, border: `1px solid ${theme.border}` }}
            >
              手动添加角色
            </button>
          </div>
          {readMode !== 'multi' && (
            <div className="pt-1">
              <span>当前为普通朗读模式，需开启「AI 多人配音」后才会自动识别角色。</span>
            </div>
          )}
          {isAiConfigured === false && onOpenAiSettings ? (
            <div className="pt-1">
              <button
                type="button"
                onClick={() => {
                  stopPreview();
                  onOpenAiSettings();
                }}
                className="underline font-medium"
                style={{ color: theme.accent }}
              >
                前往配置 AI 网关
              </button>
            </div>
          ) : null}
        </div>
      )}

      <div className="space-y-2 pb-3">
        {characters.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => applyProfileToDraft(c, false)}
            className="w-full rounded-xl p-3 border text-left active:opacity-75"
            style={cardStyle}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[14px] font-medium truncate">{c.name}</span>
                <span
                  className="text-[10px] px-1.5 py-0.5 rounded shrink-0"
                  style={{
                    backgroundColor: theme.isDark
                      ? 'rgba(255,255,255,0.09)'
                      : 'rgba(0,0,0,0.06)',
                    color: theme.secondary,
                  }}
                >
                  {TIER_BADGE[c.tier] ?? c.tier}
                </span>
                {c.locked && (
                  <Lock
                    className="w-3 h-3 shrink-0"
                    aria-label="已锁定"
                    style={{ color: theme.accent }}
                  />
                )}
                {c.archived && (
                  <span
                    className="text-[10px] px-1.5 py-0.5 rounded shrink-0 font-medium"
                    style={{
                      backgroundColor: theme.isDark
                        ? 'rgba(250, 132, 60, 0.22)'
                        : 'rgba(234, 88, 12, 0.14)',
                      color: theme.accent,
                    }}
                  >
                    已归档
                  </span>
                )}
              </div>
              <span className="text-[12px] shrink-0 truncate max-w-[45%]" style={{ color: theme.accent }}>
                {voiceName(c.voice)}
              </span>
            </div>
            <div className="text-[11px] mt-1 truncate" style={{ color: theme.secondary }}>
              {[
                c.archived ? '已归档' : '',
                AGE_LABELS[c.ageGroup] ?? '',
                ...c.personality.slice(0, 3),
              ]
                .filter(Boolean)
                .join(' · ') || '待积累人物特征'}
              {' · '}
              {c.dialogueChapterCount} 章有对白
            </div>
          </button>
        ))}
      </div>
    </div>
  );
};
