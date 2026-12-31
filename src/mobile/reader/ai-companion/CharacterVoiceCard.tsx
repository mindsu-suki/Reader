import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Lock, Play, RotateCcw, SlidersHorizontal, Square, Unlock, Volume2 } from 'lucide-react';
import type { MobileReadingTheme } from '../../mobileThemes';
import { ttsListVoices, type TtsVoice } from '../../../tts/ttsApi';
import {
  FALLBACK_VOICE_TEMPLATES,
  ROLE_PREVIEW_TIMEOUT_MS,
  filterVoiceTemplatesExcludingVoice,
  pickAutoVoiceTemplate,
  resolveAutoLock,
  type RoleCharacter,
  type VoiceTemplateInfo,
} from '../../../tts/roleProfiles';
import {
  ttsGetCharacters,
  ttsResetCharacterVoice,
  ttsUpdateCharacterVoice,
} from '../../../tts/ttsRolesApi';
import { useTtsStore } from '../../../tts/useTtsStore';
import {
  VOICE_PROFILES_CHANGED_EVENT,
  notifyVoiceProfilesChanged,
  type VoiceProfilesChangedDetail,
} from './companionNav';

export interface CharacterVoiceCardProps {
  bookId: string;
  characterId?: string | null;
  characterName: string;
  voiceSummaryHint?: string | null;
  theme: MobileReadingTheme;
  onSaved?: () => void;
  onOpenFullEditor?: () => void;
  compact?: boolean;
}

const FALLBACK_EDGE_VOICES: TtsVoice[] = [
  { id: 'zh-CN-YunxiNeural', name: '云希（青年男声）', gender: 'Male', locale: 'zh-CN' },
  { id: 'zh-CN-YunjianNeural', name: '云健（成熟男声）', gender: 'Male', locale: 'zh-CN' },
  { id: 'zh-CN-YunyangNeural', name: '云扬（新闻男声）', gender: 'Male', locale: 'zh-CN' },
  { id: 'zh-CN-YunxiaNeural', name: '云夏（少年声）', gender: 'Male', locale: 'zh-CN' },
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓（温柔女声）', gender: 'Female', locale: 'zh-CN' },
  { id: 'zh-CN-XiaoyiNeural', name: '晓伊（活泼女声）', gender: 'Female', locale: 'zh-CN' },
  { id: 'zh-CN-XiaoxuanNeural', name: '晓萱（沉稳女声）', gender: 'Female', locale: 'zh-CN' },
  { id: 'zh-CN-XiaochenNeural', name: '晓辰（知性女声）', gender: 'Female', locale: 'zh-CN' },
];

const VOICE_NAME_ZH: Record<string, string> = {
  Xiaoxiao: '晓晓',
  Yunxi: '云希',
  Yunjian: '云健',
  Yunyang: '云扬',
  Yunxia: '云夏',
  Xiaoyi: '晓伊',
  Xiaoxuan: '晓萱',
  Xiaochen: '晓辰',
  Xiaohan: '晓涵',
  Xiaomeng: '晓梦',
  Xiaomo: '晓墨',
  Xiaoqiu: '晓秋',
  Xiaorui: '晓睿',
  Xiaoshuang: '晓双',
  Xiaotong: '晓童',
  Xiaowei: '晓薇',
  Xiaoyan: '晓颜',
  Xiaoyou: '晓悠',
  Xiaozhen: '晓甄',
  Yunsong: '云松',
  Yuntian: '云天',
  Yunye: '云野',
  Yunze: '云泽',
};

const PREVIEW_SAMPLE_TEXT = '你终于来了，我一直在这里等你。';
type TtsPreviewBridge = Pick<
  typeof import('../../../tts/ttsController').ttsController,
  'previewVoice' | 'stopPreviewVoice' | 'refreshRoleVoices'
>;

let cachedTtsController: TtsPreviewBridge | null = null;
let ttsControllerPromise: Promise<TtsPreviewBridge> | null = null;

function loadTtsController(): Promise<TtsPreviewBridge> {
  if (cachedTtsController) return Promise.resolve(cachedTtsController);
  if (!ttsControllerPromise) {
    ttsControllerPromise = import('../../../tts/ttsController')
      .then((mod) => {
        cachedTtsController = mod.ttsController;
        return mod.ttsController;
      })
      .catch((err) => {
        ttsControllerPromise = null;
        throw err;
      });
  }
  return ttsControllerPromise;
}

function stopPreviewVoiceNow(): void {
  if (cachedTtsController) {
    cachedTtsController.stopPreviewVoice();
    return;
  }
  if (ttsControllerPromise) {
    void ttsControllerPromise.then((ctrl) => ctrl.stopPreviewVoice()).catch(() => undefined);
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(Math.round(v), min), max);
}

function formatError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  const text = String(err ?? '').trim();
  return text || '未知错误';
}

export function filterNonNarratorVoices<T extends { id: string }>(
  voices: T[],
  narratorVoice: string,
): T[] {
  const narrator = narratorVoice.trim();
  if (!narrator) return voices;
  return voices.filter((v) => v.id !== narrator);
}

export function formatVoiceDisplayName(
  voiceId: string,
  knownVoices: Array<{ id: string; name?: string }>,
): string {
  const trimmed = voiceId.trim();
  const known = knownVoices.find((v) => v.id === trimmed);
  if (known?.name && known.name.trim()) return known.name;
  const short = trimmed.replace(/^zh-CN-/, '').replace(/Neural$/, '');
  if (!short) return trimmed || '默认音色';
  return VOICE_NAME_ZH[short] ?? short;
}

export function findVoiceProfileForCharacter(
  characters: RoleCharacter[],
  characterId: string | null | undefined,
  characterName: string,
): RoleCharacter | null {
  const cid = (characterId ?? '').trim();
  if (cid) {
    const byId = characters.find((c) => c.id === cid);
    if (byId) return byId;
  }
  const name = characterName.trim();
  if (!name) return null;
  return characters.find((c) => c.name === name || c.aliases.includes(name)) ?? null;
}

export const CharacterVoiceCard: React.FC<CharacterVoiceCardProps> = ({
  bookId,
  characterId,
  characterName,
  voiceSummaryHint,
  theme,
  onSaved,
  onOpenFullEditor,
  compact = false,
}) => {
  const globalSettings = useTtsStore((s) => s.settings);
  const roleVersion = useTtsStore((s) => s.roleVersion);
  const effectiveNarratorVoice = globalSettings.narratorVoice || globalSettings.voice;

  const [templates, setTemplates] = useState<VoiceTemplateInfo[]>(FALLBACK_VOICE_TEMPLATES);
  const [voices, setVoices] = useState<TtsVoice[]>(FALLBACK_EDGE_VOICES);
  const [existing, setExisting] = useState<RoleCharacter | null>(null);
  const [savedCharacterId, setSavedCharacterId] = useState<string | null>(null);
  const [existingTier, setExistingTier] = useState<string | null>(null);
  const [profileGender, setProfileGender] = useState('');
  const [profileAgeGroup, setProfileAgeGroup] = useState('');
  const [profilePersonality, setProfilePersonality] = useState<string[]>([]);

  const [draftVoice, setDraftVoice] = useState('');
  const [draftTemplate, setDraftTemplate] = useState('');
  const [draftPitch, setDraftPitch] = useState(0);
  const [draftRate, setDraftRate] = useState(0);
  const [draftLocked, setDraftLocked] = useState(true);

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [previewStarting, setPreviewStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const lockTouchedRef = useRef(false);
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const previewGenRef = useRef(0);
  const loadSeqRef = useRef(0);
  const draftDirtyRef = useRef(false);
  const templatesRef = useRef(templates);
  templatesRef.current = templates;

  const subtleBg = theme.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.04)';
  const cardStyle = { backgroundColor: subtleBg, borderColor: theme.border };

  const clearPreviewTimer = useCallback(() => {
    if (previewTimer.current !== null) {
      clearTimeout(previewTimer.current);
      previewTimer.current = null;
    }
  }, []);

  const stopPreview = useCallback(() => {
    previewGenRef.current += 1;
    clearPreviewTimer();
    stopPreviewVoiceNow();
    setPreviewing(false);
    setPreviewStarting(false);
  }, [clearPreviewTimer]);

  useEffect(() => {
    return () => {
      previewGenRef.current += 1;
      clearPreviewTimer();
      stopPreviewVoiceNow();
    };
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

  const applyProfile = useCallback(
    (found: RoleCharacter | null) => {
      setExisting(found);
      lockTouchedRef.current = false;
      if (found) {
        setSavedCharacterId(found.id);
        setExistingTier(found.tier || null);
        setProfileGender(found.gender || '');
        setProfileAgeGroup(found.ageGroup || '');
        setProfilePersonality(found.personality || []);
        if (found.voice && found.voice !== effectiveNarratorVoice) {
          setDraftVoice(found.voice);
          setDraftTemplate(found.voiceTemplate || '');
          setDraftPitch(found.pitch);
          setDraftRate(found.rate);
        } else {
          const tpl = pickAutoVoiceTemplate(
            templatesRef.current,
            {
              gender: found.gender,
              ageGroup: found.ageGroup,
              personality: found.personality,
              name: found.name,
            },
            effectiveNarratorVoice,
          );
          setDraftVoice(tpl.voice);
          setDraftTemplate(tpl.id);
          setDraftPitch(tpl.pitch);
          setDraftRate(tpl.rate);
        }
        setDraftLocked(found.locked);
      } else {
        setSavedCharacterId(null);
        setExistingTier(null);
        const tpl = pickAutoVoiceTemplate(
          templatesRef.current,
          {
            gender: profileGender,
            ageGroup: profileAgeGroup,
            personality: profilePersonality,
            name: characterName,
          },
          effectiveNarratorVoice,
        );
        setDraftVoice(tpl.voice);
        setDraftTemplate(tpl.id);
        setDraftPitch(tpl.pitch);
        setDraftRate(tpl.rate);
        setDraftLocked(true);
      }
    },
    [characterName, effectiveNarratorVoice, profileAgeGroup, profileGender, profilePersonality],
  );

  const loadProfile = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!bookId || !characterName.trim()) return;
      const seq = ++loadSeqRef.current;
      if (!opts?.silent) setLoading(true);
      try {
        const res = await ttsGetCharacters({
          bookId,
          query: characterName.trim(),
          limit: 200,
          includeArchived: true,
          narratorVoice: effectiveNarratorVoice,
        });
        if (seq !== loadSeqRef.current) return;
        setTemplates((prev) => {
          const merged = [...FALLBACK_VOICE_TEMPLATES];
          for (const t of [...res.templates, ...prev]) {
            if (!merged.some((m) => m.id === t.id)) merged.push(t);
          }
          return merged;
        });
        const found = findVoiceProfileForCharacter(res.characters, characterId, characterName);
        applyProfile(found);
        setError(null);
      } catch (err) {
        if (seq !== loadSeqRef.current) return;
        setError(`读取音色档案失败：${formatError(err)}`);
      } finally {
        if (seq === loadSeqRef.current && !opts?.silent) setLoading(false);
      }
    },
    [bookId, characterId, characterName, effectiveNarratorVoice, applyProfile],
  );

  useEffect(() => {
    void loadProfile();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId, characterId, characterName]);

  useEffect(() => {
    draftDirtyRef.current = false;
  }, [bookId, characterId, characterName]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    const handleExternalChange = (ev: Event) => {
      if (saving || draftDirtyRef.current) return;
      const detail = (ev as CustomEvent<VoiceProfilesChangedDetail>).detail;
      if (detail?.bookId && detail.bookId !== bookId) return;
      if (
        detail?.characterId &&
        savedCharacterId &&
        detail.characterId !== savedCharacterId &&
        detail.characterId !== characterId
      ) {
        return;
      }
      void loadProfile({ silent: true });
    };
    window.addEventListener(VOICE_PROFILES_CHANGED_EVENT, handleExternalChange);
    return () => window.removeEventListener(VOICE_PROFILES_CHANGED_EVENT, handleExternalChange);
  }, [bookId, characterId, loadProfile, savedCharacterId, saving]);

  const markDraftDirty = useCallback(() => {
    draftDirtyRef.current = true;
  }, []);

  const lastNarratorRef = useRef(effectiveNarratorVoice);
  useEffect(() => {
    const prev = lastNarratorRef.current;
    lastNarratorRef.current = effectiveNarratorVoice;
    if (prev === effectiveNarratorVoice) return;
    setDraftVoice((cur) => {
      if (cur && cur !== effectiveNarratorVoice) return cur;
      const tpl = pickAutoVoiceTemplate(
        templatesRef.current,
        {
          gender: profileGender,
          ageGroup: profileAgeGroup,
          personality: profilePersonality,
          name: characterName,
        },
        effectiveNarratorVoice,
      );
      setDraftTemplate(tpl.id);
      setDraftPitch(tpl.pitch);
      setDraftRate(tpl.rate);
      setNotice('原音色已用作旁白，已自动更换为非旁白音色（保存后生效）');
      return tpl.voice;
    });
  }, [characterName, effectiveNarratorVoice, profileAgeGroup, profileGender, profilePersonality]);

  const nonNarratorTemplates = useMemo(
    () => filterVoiceTemplatesExcludingVoice(templates, effectiveNarratorVoice),
    [effectiveNarratorVoice, templates],
  );
  const nonNarratorVoices = useMemo(
    () => filterNonNarratorVoices(voices, effectiveNarratorVoice),
    [effectiveNarratorVoice, voices],
  );

  const autoLockIfUntouched = () => {
    setDraftLocked((cur) => resolveAutoLock(cur, lockTouchedRef.current));
  };

  const handleSelectTemplate = (templateId: string) => {
    markDraftDirty();
    setDraftTemplate(templateId);
    autoLockIfUntouched();
    const tpl = nonNarratorTemplates.find((t) => t.id === templateId);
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
    if (!draftVoice || draftVoice === effectiveNarratorVoice) {
      setError('请选择一个非旁白音色再试听');
      return;
    }
    const gen = ++previewGenRef.current;
    clearPreviewTimer();
    setError(null);
    setPreviewing(true);
    setPreviewStarting(true);
    try {
      const ctrl = await loadTtsController();
      if (previewGenRef.current !== gen) return;
      await ctrl.previewVoice(
        {
          voice: draftVoice,
          rate: clamp(globalSettings.rate + draftRate, -90, 200),
          pitch: clamp(globalSettings.pitch + draftPitch, -100, 100),
          volume: globalSettings.volume,
        },
        PREVIEW_SAMPLE_TEXT,
      );
      if (previewGenRef.current !== gen) return;
      setPreviewStarting(false);
      previewTimer.current = setTimeout(() => {
        previewTimer.current = null;
        if (previewGenRef.current !== gen) return;
        previewGenRef.current += 1;
        stopPreviewVoiceNow();
        setPreviewing(false);
        setPreviewStarting(false);
      }, ROLE_PREVIEW_TIMEOUT_MS);
    } catch (err) {
      if (previewGenRef.current !== gen) return;
      setError(`试听失败：${formatError(err)}`);
      setPreviewing(false);
      setPreviewStarting(false);
    }
  };

  const handleSave = async () => {
    if (!bookId || saving) return;
    const name = characterName.trim();
    if (!name) {
      setError('角色姓名不能为空');
      return;
    }
    const voice = draftVoice || '';
    if (!voice || voice === effectiveNarratorVoice) {
      setError('该音色当前已设为旁白音色，不能分配给角色，请另选一个音色。');
      return;
    }
    stopPreview();
    setSaving(true);
    setError(null);
    try {
      const updated = await ttsUpdateCharacterVoice({
        bookId,
        characterId: savedCharacterId,
        characterName: name,
        voice,
        pitch: draftPitch,
        rate: draftRate,
        voiceTemplate: draftTemplate || null,
        locked: draftLocked,
        tier: existingTier,
        narratorVoice: effectiveNarratorVoice,
      });
      setExisting(updated);
      setSavedCharacterId(updated.id);
      setExistingTier(updated.tier || existingTier);
      setDraftVoice(updated.voice);
      setDraftTemplate(updated.voiceTemplate || '');
      setDraftPitch(updated.pitch);
      setDraftRate(updated.rate);
      setDraftLocked(updated.locked);
      lockTouchedRef.current = false;
      draftDirtyRef.current = false;
      void loadTtsController()
        .then((ctrl) => ctrl.refreshRoleVoices())
        .catch(() => undefined);
      useTtsStore.getState().bumpRoleVersion();
      notifyVoiceProfilesChanged({
        bookId,
        characterId: updated.id,
        characterName: updated.name || name,
      });
      setNotice(draftLocked ? '已保存并锁定该角色音色' : '已保存角色音色（未锁定）');
      onSaved?.();
    } catch (err) {
      setError(`保存失败：${formatError(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    if (!bookId || saving) return;
    stopPreview();
    setError(null);
    const tpl = pickAutoVoiceTemplate(nonNarratorTemplates, {
      gender: profileGender,
      ageGroup: profileAgeGroup,
      personality: profilePersonality,
      name: characterName,
    }, effectiveNarratorVoice);
    if (!savedCharacterId) {
      markDraftDirty();
      setDraftTemplate(tpl.id);
      setDraftVoice(tpl.voice);
      setDraftPitch(tpl.pitch);
      setDraftRate(tpl.rate);
      setDraftLocked(false);
      lockTouchedRef.current = false;
      setNotice('已恢复默认音色参数（未锁定），点击「保存音色」后生效');
      return;
    }
    setSaving(true);
    try {
      const updated = await ttsResetCharacterVoice({
        bookId,
        characterId: savedCharacterId,
        characterName: characterName.trim(),
        narratorVoice: effectiveNarratorVoice,
      });
      setExisting(updated);
      setSavedCharacterId(updated.id);
      setDraftVoice(updated.voice);
      setDraftTemplate(updated.voiceTemplate || tpl.id);
      setDraftPitch(updated.pitch);
      setDraftRate(updated.rate);
      setDraftLocked(updated.locked);
      lockTouchedRef.current = false;
      draftDirtyRef.current = false;
      void loadTtsController()
        .then((ctrl) => ctrl.refreshRoleVoices())
        .catch(() => undefined);
      useTtsStore.getState().bumpRoleVersion();
      notifyVoiceProfilesChanged({
        bookId,
        characterId: updated.id,
        characterName: updated.name || characterName.trim(),
      });
      setNotice('已恢复自动分配音色');
      onSaved?.();
    } catch (err) {
      setError(`恢复自动分配失败：${formatError(err)}`);
    } finally {
      setSaving(false);
    }
  };

  const activeTemplateName =
    templates.find((t) => t.id === draftTemplate)?.name ?? '自定义音色';
  const offsetText = `音调 ${draftPitch >= 0 ? '+' : ''}${draftPitch} · 语速 ${draftRate >= 0 ? '+' : ''}${draftRate}`;
  const selectStyle: React.CSSProperties = {
    backgroundColor: theme.surface,
    color: theme.text,
    borderColor: theme.border,
  };

  return (
    <div className="rounded-2xl border p-3.5 flex flex-col gap-3" style={cardStyle}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Volume2 className="w-4 h-4 shrink-0" style={{ color: theme.accent }} />
          <span className="text-[14px] font-semibold truncate" style={{ color: theme.text }}>
            角色音色 · {characterName}
          </span>
        </div>
        <span
          className="text-[11px] px-2 py-0.5 rounded-full flex items-center gap-1 shrink-0"
          style={{
            backgroundColor: draftLocked ? 'rgba(16,185,129,0.14)' : subtleBg,
            color: draftLocked ? '#10b981' : theme.secondary,
          }}
        >
          {draftLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
          {draftLocked ? '已锁定' : '自动'}
        </span>
      </div>

      <div className="text-[12px] leading-relaxed" style={{ color: theme.secondary }}>
        当前：<span style={{ color: theme.text }}>{formatVoiceDisplayName(draftVoice, voices)}</span>
        <span> · {activeTemplateName}</span>
        {!compact && <div className="mt-0.5">{offsetText}</div>}
        {voiceSummaryHint ? <div className="mt-0.5">{voiceSummaryHint}</div> : null}
      </div>

      {loading ? <div className="text-[12px]" style={{ color: theme.secondary }}>正在加载音色档案…</div> : null}

      <label className="flex flex-col gap-1 text-[12px]" style={{ color: theme.secondary }}>
        声音模板
        <select
          value={draftTemplate}
          onChange={(e) => handleSelectTemplate(e.target.value)}
          className="h-10 px-3 rounded-xl border text-[13px] outline-none"
          style={selectStyle}
        >
          <option value="">自定义（不使用模板）</option>
          {nonNarratorTemplates.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}（{formatVoiceDisplayName(t.voice, voices)}）
            </option>
          ))}
        </select>
      </label>

      <label className="flex flex-col gap-1 text-[12px]" style={{ color: theme.secondary }}>
        基础音色（已排除旁白音色）
        <select
          value={draftVoice}
          onChange={(e) => {
            markDraftDirty();
            setDraftVoice(e.target.value);
            setDraftTemplate('');
            autoLockIfUntouched();
          }}
          className="h-10 px-3 rounded-xl border text-[13px] outline-none"
          style={selectStyle}
        >
          {draftVoice && !nonNarratorVoices.some((v) => v.id === draftVoice) ? (
            <option value={draftVoice}>{formatVoiceDisplayName(draftVoice, voices)}</option>
          ) : null}
          {nonNarratorVoices.map((v) => (
            <option key={v.id} value={v.id}>
              {formatVoiceDisplayName(v.id, voices)}
            </option>
          ))}
        </select>
      </label>

      <label className="flex flex-col gap-1 text-[12px]" style={{ color: theme.secondary }}>
        <span className="flex items-center justify-between">
          <span className="flex items-center gap-1"><SlidersHorizontal className="w-3.5 h-3.5" />音调偏移</span>
          <span style={{ color: theme.text }}>{draftPitch > 0 ? `+${draftPitch}` : draftPitch}</span>
        </span>
        <input
          type="range"
          min={-50}
          max={50}
          value={draftPitch}
          onChange={(e) => {
            markDraftDirty();
            setDraftPitch(clamp(Number(e.target.value), -50, 50));
            autoLockIfUntouched();
          }}
          className="w-full accent-orange-500"
        />
      </label>

      <label className="flex flex-col gap-1 text-[12px]" style={{ color: theme.secondary }}>
        <span className="flex items-center justify-between">
          <span>语速偏移</span>
          <span style={{ color: theme.text }}>{draftRate > 0 ? `+${draftRate}` : draftRate}</span>
        </span>
        <input
          type="range"
          min={-50}
          max={100}
          value={draftRate}
          onChange={(e) => {
            markDraftDirty();
            setDraftRate(clamp(Number(e.target.value), -50, 100));
            autoLockIfUntouched();
          }}
          className="w-full accent-orange-500"
        />
      </label>

      <button
        type="button"
        onClick={() => {
          markDraftDirty();
          lockTouchedRef.current = true;
          setDraftLocked((v) => !v);
        }}
        className="h-10 px-3 rounded-xl flex items-center justify-between text-[13px] active:opacity-80"
        style={cardStyle}
      >
        <span className="flex items-center gap-2" style={{ color: theme.text }}>
          {draftLocked ? <Lock className="w-4 h-4" /> : <Unlock className="w-4 h-4" />}
          锁定角色音色
        </span>
        <span style={{ color: draftLocked ? theme.accent : theme.secondary }}>
          {draftLocked ? '已开启' : '已关闭'}
        </span>
      </button>

      {error ? (
        <div className="text-[12px] rounded-xl px-3 py-2" style={{ backgroundColor: 'rgba(239,68,68,0.12)', color: '#ef4444' }}>
          {error}
        </div>
      ) : null}
      {notice ? (
        <div className="text-[12px] rounded-xl px-3 py-2" style={{ backgroundColor: 'rgba(16,185,129,0.12)', color: '#10b981' }}>
          {notice}
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => void handlePreview()}
          className="h-10 rounded-xl flex items-center justify-center gap-1.5 text-[13px] font-medium active:opacity-80"
          style={cardStyle}
        >
          {previewing ? <Square className="w-4 h-4" /> : <Play className="w-4 h-4" />}
          {previewing ? (previewStarting ? '取消试听' : '停止') : '试听'}
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleSave()}
          className="h-10 rounded-xl flex items-center justify-center text-[13px] font-semibold active:opacity-80 disabled:opacity-40"
          style={{ backgroundColor: theme.accent, color: '#fff' }}
        >
          {saving ? '保存中…' : '保存音色'}
        </button>
      </div>

      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          disabled={saving}
          onClick={() => void handleReset()}
          className="h-9 px-3 rounded-xl flex items-center gap-1.5 text-[12px] active:opacity-70 disabled:opacity-40"
          style={{ color: theme.secondary, backgroundColor: subtleBg }}
        >
          <RotateCcw className="w-3.5 h-3.5" /> 恢复自动分配
        </button>
        {onOpenFullEditor ? (
          <button
            type="button"
            onClick={onOpenFullEditor}
            className="h-9 px-2 text-[12px] underline active:opacity-70"
            style={{ color: theme.accent }}
          >
            打开听书角色面板
          </button>
        ) : null}
      </div>
      {existing && !compact ? (
        <div className="text-[11px]" style={{ color: theme.secondary }}>
          已同步到角色音色档案{roleVersion > 0 ? `（版本 ${roleVersion}）` : ''}
        </div>
      ) : null}
    </div>
  );
};
