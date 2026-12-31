import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  ArrowDownUp,
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  ChevronRight,
  Lock,
  Loader2,
  Network,
  Pencil,
  RefreshCw,
  Sparkles,
  Volume2,
} from 'lucide-react';
import { api } from '../../../services/api';
import type {
  AiEvidence,
  CharacterDetailResponse,
  CharacterProfile,
  UpdateCharacterRequest,
} from '../../../types/reader';
import type { MobileReadingTheme } from '../../mobileThemes';
import { CharacterVoiceCard } from './CharacterVoiceCard';
import {
  notifyVoiceProfilesChanged,
  openCharacterVoiceEditor,
  openVoiceLibrary,
} from './companionNav';
import {
  TIER_LABELS,
  ageGroupLabel,
  eventImportanceColors,
  eventImportanceLabel,
  eventStatusLabel,
  formatChapterLabel,
  formatChapterRange,
  formatErrorMessage,
  genderLabel,
  polarityColor,
  polarityLabel,
  relationshipDirectionArrow,
  isEventVisibleAtChapter,
  sortEventsForDisplay,
  tierBadgeColors,
  timelineKindLabel,
} from './characterUtils';

export interface CharacterDetailViewProps {
  bookId: string;
  characterId: string;
  currentChapter: number;
  theme: MobileReadingTheme;
  onBack: () => void;
  onOpenCharacter: (characterId: string) => void;
  onOpenEvent: (eventId: string) => void;
  onOpenGraph: (centerCharacterId: string) => void;
  onDeepAnalyze: (prompt: string, opts: { focusCharacterId?: string; focusEventId?: string }) => void;
  onJumpToChapter: (chapterIndex: number) => void;
}

type CharacterUpdatePatch = Omit<UpdateCharacterRequest, 'bookId' | 'characterId'> & {
  currentChapter?: number;
};

export function buildRestoreActivePatch(
  profile: Pick<CharacterProfile, 'tier'>,
  currentChapter: number,
): CharacterUpdatePatch {
  const tier = profile.tier === 'C' ? 'B' : (profile.tier || 'B');
  return { archived: false, tier, tierLocked: true, currentChapter };
}

type DetailTab = 'profile' | 'timeline' | 'events' | 'relations' | 'voice';

const TABS: Array<{ key: DetailTab; label: string }> = [
  { key: 'profile', label: '档案' },
  { key: 'timeline', label: '脉络' },
  { key: 'events', label: '事件' },
  { key: 'relations', label: '关系' },
  { key: 'voice', label: '音色' },
];

const GENDER_OPTIONS = [
  { value: 'unknown', label: '未知' },
  { value: 'male', label: '男' },
  { value: 'female', label: '女' },
];

const AGE_GROUP_OPTIONS = [
  { value: 'unknown', label: '未知' },
  { value: 'child', label: '孩童' },
  { value: 'youth', label: '少年' },
  { value: 'young_adult', label: '青年' },
  { value: 'adult', label: '成年' },
  { value: 'middle_aged', label: '中年' },
  { value: 'elder', label: '年长' },
];

function parseAliases(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(/[、,，;；\s]+/)) {
    const trimmed = part.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

export function participantMatchesCharacter(
  participant: { characterId?: string | null; characterName?: string | null },
  profile: { id: string; name: string; aliases?: string[] | null },
): boolean {
  const participantName = (participant.characterName ?? '').trim();
  return (
    (participant.characterId ?? '').trim() === profile.id ||
    (participantName !== '' &&
      (participantName === profile.name || (profile.aliases ?? []).includes(participantName)))
  );
}

export function projectRelationshipAtChapter(
  rel: { relationType: string; description: string; polarity: string; history?: Array<{ chapterIndex: number; relationType: string; description: string; polarity: string }> },
  currentChapter: number,
): { relationType: string; description: string; polarity: string; history: NonNullable<typeof rel.history> } {
  const history = (rel.history ?? [])
    .filter((h) => h.chapterIndex <= currentChapter)
    .slice()
    .sort((a, b) => b.chapterIndex - a.chapterIndex);
  const latest = history[0];
  return {
    relationType: latest?.relationType || rel.relationType || '关联',
    description: latest?.description || rel.description,
    polarity: latest?.polarity || rel.polarity,
    history,
  };
}

export const CharacterDetailView: React.FC<CharacterDetailViewProps> = ({
  bookId,
  characterId,
  currentChapter,
  theme,
  onBack,
  onOpenCharacter,
  onOpenEvent,
  onOpenGraph,
  onDeepAnalyze,
  onJumpToChapter,
}) => {
  const [detailBundle, setDetailBundle] = useState<{ data: CharacterDetailResponse; chapter: number } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [activeTab, setActiveTab] = useState<DetailTab>('profile');

  const [tierEditing, setTierEditing] = useState(false);
  const [editingProfile, setEditingProfile] = useState(false);
  const [formRole, setFormRole] = useState('');
  const [formStatus, setFormStatus] = useState('');
  const [formGender, setFormGender] = useState('unknown');
  const [formAgeGroup, setFormAgeGroup] = useState('unknown');
  const [formAliases, setFormAliases] = useState('');

  const [archiveConfirm, setArchiveConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [timelineDesc, setTimelineDesc] = useState(false);
  const [openEvidence, setOpenEvidence] = useState<Record<string, boolean>>({});
  const [openHistory, setOpenHistory] = useState<Record<string, boolean>>({});

  const seqRef = useRef(0);
  const detailRef = useRef<{ data: CharacterDetailResponse; chapter: number } | null>(null);
  detailRef.current = detailBundle;
  const detail =
    detailBundle && detailBundle.chapter === currentChapter ? detailBundle.data : null;

  const subtleBg = theme.isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.035)';
  const cardBg = theme.isDark ? 'rgba(255,255,255,0.04)' : theme.surface;
  const accentSoft = theme.isDark ? 'rgba(250, 132, 60, 0.16)' : 'rgba(234, 88, 12, 0.11)';

  const loadDetail = useCallback(
    async (silent = false) => {
      const seq = ++seqRef.current;
      if (!silent || !detailRef.current || detailRef.current.chapter !== currentChapter) setLoading(true);
      setError(null);
      try {
        const res = await api.aiGetCharacterDetail(bookId, characterId, currentChapter);
        if (seq !== seqRef.current) return;
        setDetailBundle({ data: res, chapter: currentChapter });
      } catch (err) {
        if (seq !== seqRef.current) return;
        setError(formatErrorMessage(err));
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    },
    [bookId, characterId, currentChapter],
  );

  useEffect(() => {
    setDetailBundle(null);
    setActiveTab('profile');
    setTierEditing(false);
    setEditingProfile(false);
    setArchiveConfirm(false);
    setActionError(null);
    setOpenEvidence({});
    setOpenHistory({});
  }, [bookId, characterId]);

  useEffect(() => {
    void loadDetail(false);
    return () => {
      seqRef.current += 1;
    };
  }, [bookId, characterId, currentChapter, retryNonce, loadDetail]);

  const runUpdate = useCallback(
    async (patch: CharacterUpdatePatch, onDone?: () => void) => {
      const currentDetail = detailRef.current;
      if (
        !currentDetail ||
        (currentDetail.data.profile.id !== characterId &&
          currentDetail.data.profile.name !== characterId)
      ) {
        return;
      }
      const profileId = currentDetail.data.profile.id;
      setSaving(true);
      setActionError(null);
      const payload = { bookId, characterId: profileId, ...patch };
      try {
        const res = await api.aiUpdateCharacter(payload);
        setDetailBundle((prev) => {
          if (!prev) return prev;
          const nextProfile: CharacterProfile = {
            ...prev.data.profile,
            tier: patch.tier !== undefined && patch.tier !== null ? res.profile.tier : prev.data.profile.tier,
            tierLocked: patch.tierLocked ?? prev.data.profile.tierLocked,
            archived: patch.archived ?? prev.data.profile.archived,
            role: patch.role ?? prev.data.profile.role,
            status: patch.status ?? prev.data.profile.status,
            gender: patch.gender ?? prev.data.profile.gender,
            ageGroup: patch.ageGroup ?? prev.data.profile.ageGroup,
            aliases: patch.aliases ?? prev.data.profile.aliases,
          };
          return { ...prev, data: { ...prev.data, profile: nextProfile } };
        });
        onDone?.();
        void loadDetail(true);
      } catch (err) {
        setActionError(formatErrorMessage(err));
      } finally {
        setSaving(false);
      }
    },
    [bookId, characterId, loadDetail],
  );

  const startEditProfile = (profile: CharacterProfile) => {
    setFormRole(profile.role ?? '');
    setFormStatus(profile.status ?? '');
    setFormGender(profile.gender || 'unknown');
    setFormAgeGroup(profile.ageGroup || 'unknown');
    setFormAliases((profile.aliases ?? []).join('、'));
    setEditingProfile(true);
    setActionError(null);
  };

  const handleSaveProfile = (profile: CharacterProfile) => {
    const normalizedGender = GENDER_OPTIONS.some((o) => o.value === formGender)
      ? formGender
      : profile.gender || 'unknown';
    void runUpdate(
      {
        role: formRole.trim(),
        status: formStatus.trim(),
        gender: normalizedGender,
        ageGroup: formAgeGroup,
        aliases: parseAliases(formAliases),
      },
      () => setEditingProfile(false),
    );
  };

  const notifyCharacterProfileChanged = useCallback(
    (targetId: string, name: string) => {
      notifyVoiceProfilesChanged({ bookId, characterId: targetId, characterName: name });
      void import('../../../tts/ttsController')
        .then((mod) => mod.ttsController.refreshRoleVoices())
        .catch(() => undefined);
    },
    [bookId],
  );

  const handleRestoreActive = (profile: CharacterProfile) => {
    void runUpdate(buildRestoreActivePatch(profile, currentChapter), () =>
      notifyCharacterProfileChanged(profile.id, profile.name),
    );
  };

  const handleTierChange = (tier: string) => {
    const profile = detailRef.current?.data.profile;
    if (!profile) return;
    if (tier === 'C') {
      void runUpdate(
        { tier: 'C', tierLocked: true, currentChapter },
        () => {
          setTierEditing(false);
          notifyCharacterProfileChanged(profile.id, profile.name);
        },
      );
      return;
    }
    const targetTier = tier || (profile.tier === 'C' ? 'B' : profile.tier);
    void runUpdate(
      { archived: false, tier: targetTier, tierLocked: true, currentChapter },
      () => {
        setTierEditing(false);
        notifyCharacterProfileChanged(profile.id, profile.name);
      },
    );
  };

  const handleAutoTier = () => {
    void runUpdate({ tier: null, tierLocked: false, currentChapter }, () => setTierEditing(false));
  };

  const visibleTimeline = useMemo(() => {
    if (!detail) return [];
    const items = detail.timeline.filter((t) => t.chapterIndex <= currentChapter);
    return [...items].sort((a, b) =>
      timelineDesc ? b.chapterIndex - a.chapterIndex : a.chapterIndex - b.chapterIndex,
    );
  }, [detail, currentChapter, timelineDesc]);

  const visibleEvents = useMemo(() => {
    if (!detail) return [];
    return sortEventsForDisplay(detail.events, currentChapter);
  }, [detail, currentChapter]);

  const visibleRelationships = useMemo(() => {
    if (!detail) return [];
    return detail.relationships.filter(
      (r) =>
        r.relationship.firstChapter <= currentChapter &&
        ((r.relationship.evidence ?? []).length === 0 ||
          (r.relationship.evidence ?? []).some((ev) => ev.chapterIndex <= currentChapter)),
    );
  }, [detail, currentChapter]);

  const filterEvidence = (evidence: AiEvidence[] | undefined) =>
    (evidence ?? []).filter((ev) => ev.chapterIndex <= currentChapter);

  const cardSection = (title: string, extra?: React.ReactNode) => (
    <div className="flex items-center justify-between gap-2 mb-2.5">
      <h3 className="text-[13px] font-bold">{title}</h3>
      {extra}
    </div>
  );

  const renderInfoRow = (label: string, value: React.ReactNode) => (
    <div className="flex items-start justify-between gap-3 py-1.5 text-xs">
      <span className="shrink-0" style={{ color: theme.secondary }}>
        {label}
      </span>
      <span className="text-right min-w-0 break-words">{value}</span>
    </div>
  );

  const renderEvidenceList = (evidence: AiEvidence[]) => (
    <div className="mt-2 space-y-2">
      {evidence.map((ev) => (
        <div
          key={ev.id}
          className="p-2.5 rounded-xl border text-xs"
          style={{ backgroundColor: subtleBg, borderColor: theme.border }}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold truncate">
              {ev.chapterTitle || formatChapterLabel(ev.chapterIndex)}
            </span>
            <button
              type="button"
              onClick={() => onJumpToChapter(ev.chapterIndex)}
              className="shrink-0 inline-flex items-center gap-0.5 text-[11px] font-semibold active:opacity-70"
              style={{ color: theme.accent }}
            >
              <span>跳到此章</span>
              <ArrowUpRight className="w-3 h-3" />
            </button>
          </div>
          {ev.snippet && (
            <p className="mt-1.5 leading-relaxed line-clamp-4" style={{ color: theme.secondary }}>
              “{ev.snippet}”
            </p>
          )}
        </div>
      ))}
    </div>
  );

  const renderProfileTab = (data: CharacterDetailResponse) => {
    const profile = data.profile;
    const stateAtChapter = data.stateAtChapter ?? {
      chapterIndex: currentChapter,
      role: '',
      status: '',
      affiliation: '',
      realm: '',
      personality: [],
      summary: '',
    };
    const attrs = Object.entries(profile.attributes ?? {});
    const related = data.relatedCharacters ?? [];
    const readAppearances = (profile.appearanceChapters ?? []).filter((c) => c <= currentChapter);
    const readDialogueChapters = (profile.dialogueChapters ?? []).filter((c) => c <= currentChapter);
    const lastReadChapter = readAppearances.length > 0 ? Math.max(...readAppearances) : profile.firstChapter;
    const firstReadChapter = readAppearances.length > 0 ? Math.min(...readAppearances) : profile.firstChapter;
    return (
      <div className="space-y-3">
        <section className="p-3.5 rounded-2xl border" style={{ backgroundColor: cardBg, borderColor: theme.border }}>
          {cardSection(`当前状态 · ${formatChapterLabel(currentChapter)}`)}
          <div className="text-xs space-y-1.5">
            {stateAtChapter.summary && (
              <p className="leading-relaxed mb-2" style={{ color: theme.text }}>
                {stateAtChapter.summary}
              </p>
            )}
            {stateAtChapter.role && renderInfoRow('身份定位', stateAtChapter.role)}
            {stateAtChapter.realm && renderInfoRow('境界实力', stateAtChapter.realm)}
            {stateAtChapter.status && renderInfoRow('当前状态', stateAtChapter.status)}
            {stateAtChapter.affiliation && renderInfoRow('所属势力', stateAtChapter.affiliation)}
            {stateAtChapter.personality?.length > 0 &&
              renderInfoRow('性格特征', stateAtChapter.personality.join('、'))}
            {!stateAtChapter.summary &&
              !stateAtChapter.role &&
              !stateAtChapter.realm &&
              !stateAtChapter.status &&
              !stateAtChapter.affiliation &&
              (stateAtChapter.personality?.length ?? 0) === 0 && (
                <p style={{ color: theme.secondary }}>暂无当前章状态摘要</p>
              )}
          </div>
        </section>

        <section className="p-3.5 rounded-2xl border" style={{ backgroundColor: cardBg, borderColor: theme.border }}>
          {cardSection('基本资料')}
          <div className="divide-y" style={{ borderColor: theme.border }}>
            {renderInfoRow('性别', genderLabel(profile.gender))}
            {renderInfoRow('年龄段', ageGroupLabel(profile.ageGroup))}
            {renderInfoRow('首次出场', formatChapterLabel(Math.min(firstReadChapter, currentChapter)))}
            {renderInfoRow('最近出场', formatChapterLabel(Math.min(lastReadChapter, currentChapter)))}
            {renderInfoRow('出场章节数', `${readAppearances.length} 章`)}
            {renderInfoRow('对白章数', `${readDialogueChapters.length} 章`)}
            {renderInfoRow('总台词数', `${profile.totalLines ?? 0} 句`)}
            {profile.affiliation && renderInfoRow('所属势力', profile.affiliation)}
          </div>
          {attrs.length > 0 && (
            <div className="mt-2 pt-2 border-t space-y-1" style={{ borderColor: theme.border }}>
              <p className="text-[11px] font-semibold" style={{ color: theme.secondary }}>
                扩展属性
              </p>
              {attrs.map(([k, v]) => (
                <div key={k} className="flex items-start justify-between gap-3 py-0.5 text-xs">
                  <span className="shrink-0" style={{ color: theme.secondary }}>
                    {k}
                  </span>
                  <span className="text-right break-words min-w-0">{v}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="p-3.5 rounded-2xl border" style={{ backgroundColor: cardBg, borderColor: theme.border }}>
          {cardSection('相关人物速览')}
          {related.length === 0 ? (
            <p className="text-xs" style={{ color: theme.secondary }}>
              暂无相关人物记录
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {related.map((item) => {
                const badge = tierBadgeColors(item.tier, theme.isDark);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onOpenCharacter(item.id)}
                    className="px-2.5 py-1.5 rounded-xl border text-xs text-left active:opacity-70"
                    style={{ backgroundColor: subtleBg, borderColor: theme.border }}
                  >
                    <span className="font-semibold">{item.name}</span>
                    <span
                      className="ml-1.5 px-1 rounded text-[10px]"
                      style={{ backgroundColor: badge.bg, color: badge.fg }}
                    >
                      {item.tier}
                    </span>
                    {item.role && (
                      <span className="ml-1.5 text-[11px]" style={{ color: theme.secondary }}>
                        {item.role}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </section>

        <button
          type="button"
          onClick={() =>
            onDeepAnalyze(
              '请结合原文深入分析人物「' + profile.name + '」的身份背景、性格动机、成长脉络与关键人际关系。',
              { focusCharacterId: profile.id },
            )
          }
          className="w-full h-11 rounded-2xl text-sm font-semibold inline-flex items-center justify-center gap-2 text-white shadow-sm active:opacity-85"
          style={{ backgroundColor: theme.accent }}
        >
          <Sparkles className="w-4 h-4" />
          <span>深度分析此人</span>
        </button>
      </div>
    );
  };

  const renderTimelineTab = () => (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs" style={{ color: theme.secondary }}>
          共 {visibleTimeline.length} 条经历 · 仅展示已读进度内内容
        </span>
        <button
          type="button"
          onClick={() => setTimelineDesc((v) => !v)}
          className="h-7 px-2.5 rounded-full text-[11px] font-medium border inline-flex items-center gap-1 active:opacity-70"
          style={{ borderColor: theme.border, backgroundColor: subtleBg, color: theme.text }}
        >
          <ArrowDownUp className="w-3 h-3" />
          <span>{timelineDesc ? '倒序（新→旧）' : '正序（旧→新）'}</span>
        </button>
      </div>

      {visibleTimeline.length === 0 ? (
        <p className="py-10 text-center text-xs" style={{ color: theme.secondary }}>
          当前进度内暂无经历脉络
        </p>
      ) : (
        <div className="relative pl-4 space-y-3">
          <div
            className="absolute left-[5px] top-2 bottom-2 w-[2px] rounded-full"
            style={{ backgroundColor: theme.border }}
          />
          {visibleTimeline.map((item) => {
            const evidence = filterEvidence(item.evidence);
            const expanded = Boolean(openEvidence[item.id]);
            return (
              <div key={item.id} className="relative">
                <span
                  className="absolute -left-[15px] top-3 w-2.5 h-2.5 rounded-full border-2"
                  style={{ backgroundColor: theme.bg, borderColor: theme.accent }}
                />
                <div
                  className="p-3 rounded-2xl border"
                  style={{ backgroundColor: cardBg, borderColor: theme.border }}
                >
                  <div className="flex items-center justify-between gap-2 text-[11px]" style={{ color: theme.secondary }}>
                    <span>
                      {formatChapterLabel(item.chapterIndex)} · {timelineKindLabel(item.kind)}
                    </span>
                  </div>
                  <p className="mt-1 text-[13px] font-semibold">{item.title}</p>
                  {item.detail && (
                    <p className="mt-1 text-xs leading-relaxed" style={{ color: theme.secondary }}>
                      {item.detail}
                    </p>
                  )}
                  {item.eventId && (
                    <button
                      type="button"
                      onClick={() => onOpenEvent(item.eventId!)}
                      className="mt-2 text-[11px] font-semibold inline-flex items-center gap-0.5 active:opacity-70"
                      style={{ color: theme.accent }}
                    >
                      <span>查看相关事件</span>
                      <ChevronRight className="w-3 h-3" />
                    </button>
                  )}
                  {evidence.length > 0 && (
                    <div className="mt-2 pt-2 border-t" style={{ borderColor: theme.border }}>
                      <button
                        type="button"
                        onClick={() => setOpenEvidence((prev) => ({ ...prev, [item.id]: !prev[item.id] }))}
                        className="text-[11px] font-medium inline-flex items-center gap-1 active:opacity-70"
                        style={{ color: theme.secondary }}
                      >
                        <BookOpen className="w-3 h-3" />
                        <span>{expanded ? '收起原文证据' : `展开原文证据 (${evidence.length})`}</span>
                        <ChevronDown
                          className="w-3 h-3 transition-transform"
                          style={{ transform: expanded ? 'rotate(180deg)' : undefined }}
                        />
                      </button>
                      {expanded && renderEvidenceList(evidence)}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  const renderEventsTab = (data: CharacterDetailResponse) => (
    <div className="space-y-2.5">
      {visibleEvents.length === 0 ? (
        <p className="py-10 text-center text-xs" style={{ color: theme.secondary }}>
          当前进度内暂未参与已记录的事件
        </p>
      ) : (
        visibleEvents.map((ev) => {
          const imp = eventImportanceColors(ev.importance, theme.isDark);
          const myRoles = (ev.participants ?? []).filter(
            (p) => participantMatchesCharacter(p, data.profile),
          );
          if (!isEventVisibleAtChapter(ev, currentChapter)) return null;
          return (
            <div
              key={ev.id}
              role="button"
              tabIndex={0}
              onClick={() => onOpenEvent(ev.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onOpenEvent(ev.id);
                }
              }}
              className="p-3.5 rounded-2xl border cursor-pointer active:opacity-80"
              style={{ backgroundColor: cardBg, borderColor: theme.border }}
            >
              <div className="flex items-center gap-1.5 flex-wrap">
                <span
                  className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                  style={{ backgroundColor: imp.bg, color: imp.fg }}
                >
                  {eventImportanceLabel(ev.importance)}
                </span>
                <span className="text-[10px]" style={{ color: theme.secondary }}>
                  {eventStatusLabel(ev.status)}
                </span>
                <span className="ml-auto text-[10px]" style={{ color: theme.secondary }}>
                  {formatChapterRange(ev.firstChapter, Math.min(ev.lastChapter, currentChapter))}
                </span>
              </div>
              <p className="mt-2 text-[14px] font-bold">{ev.title}</p>
              {ev.summary && (
                <p className="mt-1 text-xs leading-relaxed line-clamp-2" style={{ color: theme.secondary }}>
                  {ev.summary}
                </p>
              )}
              {myRoles.length > 0 && (
                <div
                  className="mt-2.5 p-2.5 rounded-xl space-y-1 text-xs border"
                  style={{ backgroundColor: accentSoft, borderColor: theme.accent }}
                >
                  {myRoles.map((role, idx) => (
                    <div key={`${role.characterId}-${idx}`} className="space-y-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-bold" style={{ color: theme.accent }}>
                          {data.profile.name}
                        </span>
                        {role.roleInEvent && (
                          <span
                            className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                            style={{ backgroundColor: theme.bg, color: theme.text }}
                          >
                            {role.roleInEvent}
                          </span>
                        )}
                      </div>
                      {role.action && <p style={{ color: theme.text }}>行动：{role.action}</p>}
                      {role.impact && <p style={{ color: theme.secondary }}>影响：{role.impact}</p>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })
      )}
    </div>
  );

  const renderRelationsTab = (data: CharacterDetailResponse) => (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => onOpenGraph(data.profile.id)}
          className="flex-1 h-10 rounded-xl text-xs font-semibold border inline-flex items-center justify-center gap-1.5 active:opacity-80"
          style={{ borderColor: theme.accent, color: theme.accent, backgroundColor: accentSoft }}
        >
          <Network className="w-4 h-4" />
          <span>个人关系拓扑图</span>
        </button>
        <button
          type="button"
          onClick={() => onOpenGraph('')}
          className="flex-1 h-10 rounded-xl text-xs font-semibold border inline-flex items-center justify-center gap-1.5 active:opacity-80"
          style={{ borderColor: theme.border, color: theme.text, backgroundColor: subtleBg }}
        >
          <Network className="w-4 h-4" style={{ color: theme.accent }} />
          <span>全书关系图</span>
        </button>
      </div>

      {visibleRelationships.length === 0 ? (
        <p className="py-10 text-center text-xs" style={{ color: theme.secondary }}>
          当前进度内暂无人物关系记录
        </p>
      ) : (
        visibleRelationships.map((edge) => {
          const rel = edge.relationship;
          const projected = projectRelationshipAtChapter(rel, currentChapter);
          const history = projected.history;
          const canExpand = rel.history.length > 1 || history.length > 1;
          const expanded = Boolean(openHistory[rel.id]);
          const { relationType, description, polarity } = projected;
          const dotFill = polarityColor(polarity, theme.isDark);
          return (
            <div
              key={rel.id}
              className="p-3.5 rounded-2xl border"
              style={{ backgroundColor: cardBg, borderColor: theme.border }}
            >
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-bold" style={{ color: theme.secondary }}>
                  {relationshipDirectionArrow(edge.direction)}
                </span>
                <button
                  type="button"
                  onClick={() => edge.otherCharacterId && onOpenCharacter(edge.otherCharacterId)}
                  className="text-[14px] font-bold active:opacity-70"
                  style={{ color: theme.accent }}
                >
                  {edge.otherCharacterName}
                </button>
                <span
                  className="px-1.5 py-0.5 rounded text-[10px] font-semibold"
                  style={{ backgroundColor: subtleBg, color: theme.text }}
                >
                    {relationType}
                </span>
                <span
                  className="inline-flex items-center gap-1 text-[10px]"
                  style={{ color: theme.secondary }}
                  title={polarityLabel(polarity)}
                >
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: dotFill }} />
                  {polarityLabel(polarity)}
                </span>
              </div>
              {description && (
                <p className="mt-2 text-xs leading-relaxed" style={{ color: theme.text }}>
                  {description}
                </p>
              )}
              <div className="mt-2 text-[10px]" style={{ color: theme.secondary }}>
                {formatChapterRange(rel.firstChapter, Math.min(rel.lastChapter, currentChapter))}
              </div>
              {canExpand && (
                <div className="mt-2 pt-2 border-t" style={{ borderColor: theme.border }}>
                  <button
                    type="button"
                    onClick={() => setOpenHistory((prev) => ({ ...prev, [rel.id]: !prev[rel.id] }))}
                    className="text-[11px] font-medium inline-flex items-center gap-1 active:opacity-70"
                    style={{ color: theme.secondary }}
                  >
                    <span>{expanded ? '收起历次变化' : `展开历次变化 (${history.length})`}</span>
                    <ChevronDown
                      className="w-3 h-3 transition-transform"
                      style={{ transform: expanded ? 'rotate(180deg)' : undefined }}
                    />
                  </button>
                  {expanded && (
                    <div className="mt-2 space-y-2">
                      {history.map((h, idx) => (
                        <div
                          key={`${rel.id}-${h.chapterIndex}-${idx}`}
                          className="p-2 rounded-lg text-xs"
                          style={{ backgroundColor: subtleBg }}
                        >
                          <div className="flex items-center justify-between gap-2 text-[10px]" style={{ color: theme.secondary }}>
                            <span>{formatChapterLabel(h.chapterIndex)}</span>
                            <span className="inline-flex items-center gap-1">
                              <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: polarityColor(h.polarity, theme.isDark) }} />
                              {h.relationType}
                            </span>
                          </div>
                          {h.description && <p className="mt-1 leading-relaxed">{h.description}</p>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })
      )}
    </div>
  );

  const profile = detail?.profile;
  const headerBadge = profile ? tierBadgeColors(profile.tier, theme.isDark) : null;
  const currentGender = formGender || 'unknown';
  const currentAgeGroup = formAgeGroup || 'unknown';
  const genderOptions = GENDER_OPTIONS.some((o) => o.value === currentGender)
    ? GENDER_OPTIONS
    : [...GENDER_OPTIONS, { value: currentGender, label: genderLabel(currentGender) }];
  const ageOptions = AGE_GROUP_OPTIONS.some((o) => o.value === currentAgeGroup)
    ? AGE_GROUP_OPTIONS
    : [...AGE_GROUP_OPTIONS, { value: currentAgeGroup, label: ageGroupLabel(currentAgeGroup) }];

  return (
    <div className="h-full flex flex-col min-h-0" style={{ backgroundColor: theme.bg, color: theme.text }}>
      <div
        className="shrink-0 h-12 px-3 border-b flex items-center justify-between gap-2"
        style={{ backgroundColor: theme.surface, borderColor: theme.border }}
      >
        <button
          type="button"
          onClick={onBack}
          className="h-9 px-2 -ml-1 rounded-full text-xs font-semibold active:opacity-70 shrink-0"
          style={{ color: theme.text }}
        >
          ‹ 返回
        </button>
        <h2 className="flex-1 min-w-0 text-center text-[15px] font-bold truncate">
          {profile?.name ?? '人物详情'}
        </h2>
        <button
          type="button"
          onClick={() => void loadDetail(false)}
          disabled={loading}
          aria-label="刷新人物详情"
          className="w-9 h-9 rounded-full flex items-center justify-center active:opacity-70 shrink-0"
          style={{ color: theme.secondary }}
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {detail && (
        <div className="shrink-0 flex border-b px-2" style={{ backgroundColor: theme.surface, borderColor: theme.border }}>
          {TABS.map((tab) => {
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className="flex-1 h-10 text-xs font-semibold border-b-2 transition-colors"
                style={{
                  borderColor: active ? theme.accent : 'transparent',
                  color: active ? theme.accent : theme.secondary,
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3">
        {loading && !detail ? (
          <div className="py-20 flex flex-col items-center justify-center gap-2 text-xs" style={{ color: theme.secondary }}>
            <Loader2 className="w-5 h-5 animate-spin" style={{ color: theme.accent }} />
            <span>正在加载人物档案…</span>
          </div>
        ) : error && !detail ? (
          <div className="py-16 px-6 text-center">
            <p className="text-sm font-semibold">人物详情加载失败</p>
            <p className="text-xs mt-2 break-words" style={{ color: theme.secondary }}>
              {error}
            </p>
            <button
              type="button"
              onClick={() => setRetryNonce((n) => n + 1)}
              className="mt-4 h-9 px-4 rounded-full text-xs font-semibold inline-flex items-center gap-1.5 border"
              style={{ borderColor: theme.accent, color: theme.accent, backgroundColor: accentSoft }}
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>重试</span>
            </button>
          </div>
        ) : detail && (detail.profile.id === characterId || detail.profile.name === characterId) && profile && headerBadge ? (
          <div className="space-y-3">
            <section className="p-3.5 rounded-2xl border" style={{ backgroundColor: cardBg, borderColor: theme.border }}>
              <div className="flex items-start gap-3">
                <div
                  className="w-12 h-12 rounded-full shrink-0 flex items-center justify-center text-lg font-bold"
                  style={{ backgroundColor: headerBadge.bg, color: headerBadge.fg }}
                >
                  {profile.name.slice(0, 1)}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <h3 className="text-[17px] font-bold">{profile.name}</h3>
                    <button
                      type="button"
                      onClick={() => {
                        setTierEditing((v) => !v);
                        setActionError(null);
                      }}
                      className="px-2 py-0.5 rounded-md text-[11px] font-semibold inline-flex items-center gap-1 active:opacity-75"
                      style={{ backgroundColor: headerBadge.bg, color: headerBadge.fg }}
                      title="点击调整人物等级"
                    >
                      <span>
                        {profile.tier}·{TIER_LABELS[profile.tier] ?? profile.tier}
                      </span>
                      <ChevronDown className="w-3 h-3" />
                    </button>
                    {profile.tierLocked && (
                      <span title="等级已手动锁定" style={{ color: theme.secondary }}>
                        <Lock className="w-3.5 h-3.5" />
                      </span>
                    )}
                    {profile.archived && (
                      <span
                        className="px-1.5 py-0.5 rounded text-[10px]"
                        style={{ backgroundColor: subtleBg, color: theme.secondary }}
                      >
                        已归档
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs" style={{ color: theme.secondary }}>
                    {[profile.role, profile.realm].filter(Boolean).join(' · ') || '身份待补充'}
                  </p>
                </div>
              </div>

              {profile.aliases?.length > 0 && (
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px]" style={{ color: theme.secondary }}>
                    别名
                  </span>
                  {profile.aliases.map((alias) => (
                    <span
                      key={alias}
                      className="px-2 py-0.5 rounded-full text-[11px]"
                      style={{ backgroundColor: subtleBg, color: theme.text }}
                    >
                      {alias}
                    </span>
                  ))}
                </div>
              )}

              {tierEditing && (
                <div className="mt-3 p-2.5 rounded-xl border space-y-2" style={{ backgroundColor: subtleBg, borderColor: theme.border }}>
                  <div className="flex items-center gap-1.5">
                    {['S', 'A', 'B', 'C'].map((t) => {
                      const c = tierBadgeColors(t, theme.isDark);
                      return (
                        <button
                          key={t}
                          type="button"
                          disabled={saving}
                          onClick={() => handleTierChange(t)}
                          className="flex-1 h-8 rounded-lg text-xs font-bold disabled:opacity-50"
                          style={{ backgroundColor: c.bg, color: c.fg }}
                        >
                          {t} {TIER_LABELS[t]}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={handleAutoTier}
                      className="text-[11px] font-semibold disabled:opacity-50"
                      style={{ color: theme.accent }}
                    >
                      恢复自动评级
                    </button>
                    <button
                      type="button"
                      onClick={() => setTierEditing(false)}
                      className="text-[11px]"
                      style={{ color: theme.secondary }}
                    >
                      收起
                    </button>
                  </div>
                </div>
              )}

              <div className="mt-3 pt-2.5 border-t flex items-center justify-between gap-2 flex-wrap" style={{ borderColor: theme.border }}>
                {!editingProfile ? (
                  <button
                    type="button"
                    onClick={() => startEditProfile(profile)}
                    className="h-8 px-3 rounded-full text-xs font-medium inline-flex items-center gap-1 border active:opacity-70"
                    style={{ borderColor: theme.border, color: theme.text }}
                  >
                    <Pencil className="w-3 h-3" />
                    <span>编辑资料</span>
                  </button>
                ) : (
                  <span className="text-xs font-semibold" style={{ color: theme.accent }}>
                    正在编辑基本资料
                  </span>
                )}

                {!profile.archived ? (
                  <button
                    type="button"
                    onClick={() => setArchiveConfirm(true)}
                    className="h-8 px-3 rounded-full text-xs font-medium inline-flex items-center gap-1 active:opacity-70"
                    style={{ color: theme.secondary, backgroundColor: subtleBg }}
                  >
                    <Archive className="w-3 h-3" />
                    <span>归档</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleRestoreActive(profile)}
                    className="h-8 px-3 rounded-full text-xs font-medium inline-flex items-center gap-1 active:opacity-70 disabled:opacity-50"
                    style={{ color: theme.accent, backgroundColor: accentSoft }}
                    title="恢复活跃并锁定等级，防止被自动归档"
                  >
                    <ArchiveRestore className="w-3 h-3" />
                    <span>{saving ? '正在调出来…' : '调出来（恢复活跃）'}</span>
                  </button>
                )}

                {profile.archived && (
                  <p className="w-full m-0 text-[11px] leading-relaxed" style={{ color: theme.secondary }}>
                    恢复后锁定当前等级，已同步已听章节配音档案，重听对应章节将重新调整 AI 角色归属。
                  </p>
                )}
              </div>

              {archiveConfirm && !profile.archived && (
                <div
                  className="mt-2.5 p-2.5 rounded-xl border flex items-center justify-between gap-2 text-xs"
                  style={{ backgroundColor: subtleBg, borderColor: theme.border }}
                >
                  <span style={{ color: theme.secondary }}>确认归档该人物？归档后不参与默认活跃筛选。</span>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void runUpdate({ archived: true }, () => setArchiveConfirm(false))}
                      className="px-2.5 py-1 rounded-lg font-semibold disabled:opacity-50"
                      style={{ backgroundColor: theme.accent, color: '#FFFFFF' }}
                    >
                      确认
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => setArchiveConfirm(false)}
                      className="px-2.5 py-1 rounded-lg"
                      style={{ backgroundColor: theme.bg, color: theme.text }}
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}

              {editingProfile && (
                <div className="mt-3 p-3 rounded-xl border space-y-2.5" style={{ backgroundColor: subtleBg, borderColor: theme.border }}>
                  <label className="block text-xs">
                    <span className="block mb-1" style={{ color: theme.secondary }}>
                      身份/定位
                    </span>
                    <input
                      type="text"
                      value={formRole}
                      onChange={(e) => setFormRole(e.target.value)}
                      placeholder="如：主角、宗门长老…"
                      className="w-full h-8 px-2.5 rounded-lg border bg-transparent outline-none text-xs"
                      style={{ borderColor: theme.border, backgroundColor: theme.bg, color: theme.text }}
                    />
                  </label>
                  <label className="block text-xs">
                    <span className="block mb-1" style={{ color: theme.secondary }}>
                      状态/备注
                    </span>
                    <input
                      type="text"
                      value={formStatus}
                      onChange={(e) => setFormStatus(e.target.value)}
                      placeholder="当前状态描述"
                      className="w-full h-8 px-2.5 rounded-lg border bg-transparent outline-none text-xs"
                      style={{ borderColor: theme.border, backgroundColor: theme.bg, color: theme.text }}
                    />
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block text-xs">
                      <span className="block mb-1" style={{ color: theme.secondary }}>
                        性别
                      </span>
                      <select
                        value={formGender}
                        onChange={(e) => setFormGender(e.target.value)}
                        className="w-full h-8 px-2 rounded-lg border outline-none text-xs"
                        style={{ borderColor: theme.border, backgroundColor: theme.bg, color: theme.text }}
                      >
                        {genderOptions.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block text-xs">
                      <span className="block mb-1" style={{ color: theme.secondary }}>
                        年龄段
                      </span>
                      <select
                        value={formAgeGroup}
                        onChange={(e) => setFormAgeGroup(e.target.value)}
                        className="w-full h-8 px-2 rounded-lg border outline-none text-xs"
                        style={{ borderColor: theme.border, backgroundColor: theme.bg, color: theme.text }}
                      >
                        {ageOptions.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <label className="block text-xs">
                    <span className="block mb-1" style={{ color: theme.secondary }}>
                      别名（用顿号或逗号分隔）
                    </span>
                    <input
                      type="text"
                      value={formAliases}
                      onChange={(e) => setFormAliases(e.target.value)}
                      placeholder="如：小石头、石破天"
                      className="w-full h-8 px-2.5 rounded-lg border bg-transparent outline-none text-xs"
                      style={{ borderColor: theme.border, backgroundColor: theme.bg, color: theme.text }}
                    />
                  </label>
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => setEditingProfile(false)}
                      className="h-8 px-3 rounded-lg text-xs"
                      style={{ color: theme.secondary }}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleSaveProfile(profile)}
                      className="h-8 px-3.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1 disabled:opacity-50"
                      style={{ backgroundColor: theme.accent, color: '#FFFFFF' }}
                    >
                      {saving && <Loader2 className="w-3 h-3 animate-spin" />}
                      <span>保存</span>
                    </button>
                  </div>
                </div>
              )}

              {actionError && (
                <p className="mt-2.5 text-xs" style={{ color: theme.isDark ? '#F87171' : '#DC2626' }}>
                  {actionError}
                </p>
              )}
              {error && (
                <p className="mt-2 text-[11px]" style={{ color: theme.secondary }}>
                  同步最新详情失败：{error}
                </p>
              )}
            </section>

            {activeTab === 'profile' && renderProfileTab(detail)}
            {activeTab === 'timeline' && renderTimelineTab()}
            {activeTab === 'events' && renderEventsTab(detail)}
            {activeTab === 'relations' && renderRelationsTab(detail)}
            {activeTab === 'voice' && (
              <div className="space-y-2.5">
                <CharacterVoiceCard
                  bookId={bookId}
                  characterId={profile.id}
                  characterName={profile.name}
                  voiceSummaryHint={detail.voice?.templateName || null}
                  theme={theme}
                  onSaved={() => {
                    void loadDetail(true);
                  }}
                  onOpenFullEditor={() =>
                    openCharacterVoiceEditor({ characterId: profile.id, characterName: profile.name })
                  }
                />
                <button
                  type="button"
                  onClick={() =>
                    openVoiceLibrary({ characterId: profile.id, characterName: profile.name })
                  }
                  className="w-full h-10 rounded-2xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 active:opacity-80"
                  style={{ borderColor: theme.border, backgroundColor: subtleBg, color: theme.text }}
                >
                  <Volume2 className="w-3.5 h-3.5" style={{ color: theme.accent }} />
                  <span>在音色面板中打开</span>
                </button>
                <p className="text-center text-[11px]" style={{ color: theme.secondary }}>
                  与听书角色配音共用同一份音色档案
                </p>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
};
