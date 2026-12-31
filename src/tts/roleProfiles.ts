import type { TtsParams } from './ttsApi';

export type RoleTier = 'S' | 'A' | 'B' | 'C' | 'N';
export type TtsReadMode = 'normal' | 'multi';
export type RoleEmotion =
  | 'neutral'
  | 'happy'
  | 'angry'
  | 'sad'
  | 'fear'
  | 'cold'
  | 'surprised'
  | 'weak'
  | 'whisper';

export interface VoiceTemplateInfo {
  id: string;
  name: string;
  voice: string;
  pitch: number;
  rate: number;
  gender: string;
  description: string;
}

export interface RoleCharacter {
  id: string;
  name: string;
  aliases: string[];
  tier: string;
  gender: string;
  ageGroup: string;
  personality: string[];
  voiceTemplate: string;
  voice: string;
  pitch: number;
  rate: number;
  locked: boolean;
  archived: boolean;
  firstChapter: number;
  lastChapter: number;
  dialogueChapterCount: number;
  totalLines: number;
  lastSeenChapter: number;
}

export interface TtsSegmentAnnotation {
  id: number;
  speakerName: string;
  characterId: string | null;
  tier: string;
  isNarration: boolean;
  voice: string;
  pitch: number;
  rate: number;
  emotion: string;
  confidence: number;
  templateId: string;
}

export interface TtsRoleStats {
  totalCharacters: number;
  coreCount: number;
  importantCount: number;
  recentCount: number;
  archivedCount: number;
  lockedCount: number;
  temporaryCount: number;
}

export interface TtsAnalyzeInputPiece {
  id: number;
  text: string;
  paraIndex: number;
  kind: 'narration' | 'dialogue';
}

export interface TtsAnalyzeChapterResponse {
  bookId: string;
  chapterIndex: number;
  fromCache: boolean;
  committed: boolean;
  segments: TtsSegmentAnnotation[];
  stats: TtsRoleStats;
}

export interface RoleCharacterListResponse {
  characters: RoleCharacter[];
  stats: TtsRoleStats;
  templates: VoiceTemplateInfo[];
}

export const DEFAULT_NARRATOR_VOICE = 'zh-CN-YunxiNeural';

export const FALLBACK_VOICE_TEMPLATES: VoiceTemplateInfo[] = [
  { id: 'male_youth_bright', name: '阳光青年', voice: 'zh-CN-YunxiNeural', pitch: 3, rate: 5, gender: 'male', description: '开朗、热血的青年男声' },
  { id: 'male_youth_calm', name: '沉稳青年', voice: 'zh-CN-YunxiNeural', pitch: -3, rate: -3, gender: 'male', description: '沉稳理性的青年男主声线' },
  { id: 'male_teen_hot', name: '热血少年', voice: 'zh-CN-YunxiaNeural', pitch: 5, rate: 8, gender: 'male', description: '有冲劲的少年声音' },
  { id: 'male_teen_pure', name: '青涩少年', voice: 'zh-CN-YunxiaNeural', pitch: 9, rate: 4, gender: 'male', description: '清亮稚嫩的少年声音' },
  { id: 'male_mature', name: '成熟男性', voice: 'zh-CN-YunjianNeural', pitch: -3, rate: -3, gender: 'male', description: '成熟稳重的成年男性' },
  { id: 'male_authority', name: '威严男性', voice: 'zh-CN-YunjianNeural', pitch: -8, rate: -6, gender: 'male', description: '威严低沉的上位者声线' },
  { id: 'male_rough', name: '粗犷男性', voice: 'zh-CN-YunjianNeural', pitch: -6, rate: 3, gender: 'male', description: '豪爽粗犷的壮汉声线' },
  { id: 'male_elder', name: '年迈老者', voice: 'zh-CN-YunyangNeural', pitch: -12, rate: -12, gender: 'male', description: '苍老缓慢的长者声音' },
  { id: 'male_scholar', name: '儒雅男性', voice: 'zh-CN-YunyangNeural', pitch: -3, rate: -5, gender: 'male', description: '温润儒雅的书生文士' },
  { id: 'female_lively', name: '活泼少女', voice: 'zh-CN-XiaoyiNeural', pitch: 6, rate: 8, gender: 'female', description: '活泼明快的少女声音' },
  { id: 'female_innocent', name: '天真少女', voice: 'zh-CN-XiaoyiNeural', pitch: 9, rate: 4, gender: 'female', description: '纯真清亮的少女声线' },
  { id: 'female_gentle', name: '温柔女性', voice: 'zh-CN-XiaoxiaoNeural', pitch: 2, rate: -3, gender: 'female', description: '温柔柔和的女性声音' },
  { id: 'female_cold', name: '清冷女性', voice: 'zh-CN-XiaoxiaoNeural', pitch: -5, rate: -6, gender: 'female', description: '清冷疏离的女子声线' },
  { id: 'female_mature', name: '成熟女性', voice: 'zh-CN-XiaoxiaoNeural', pitch: -7, rate: -3, gender: 'female', description: '成熟知性的女性声音' },
  { id: 'female_elder', name: '年长女性', voice: 'zh-CN-XiaoxiaoNeural', pitch: -10, rate: -12, gender: 'female', description: '年迈慈祥的女性声音' },
  { id: 'female_mysterious', name: '神秘女性', voice: 'zh-CN-XiaoyiNeural', pitch: -6, rate: -8, gender: 'female', description: '神秘低柔的女性声线' },
];

export const EMOTION_PRESETS: Record<RoleEmotion, { label: string; rate: number; pitch: number; volume: number }> = {
  neutral: { label: '平静', rate: 0, pitch: 0, volume: 0 },
  happy: { label: '开心', rate: 6, pitch: 4, volume: 3 },
  angry: { label: '愤怒', rate: 10, pitch: 5, volume: 8 },
  sad: { label: '悲伤', rate: -10, pitch: -4, volume: -6 },
  fear: { label: '恐惧', rate: 8, pitch: 6, volume: -3 },
  cold: { label: '冷漠', rate: -5, pitch: -3, volume: 0 },
  surprised: { label: '惊讶', rate: 6, pitch: 6, volume: 4 },
  weak: { label: '虚弱', rate: -12, pitch: -4, volume: -10 },
  whisper: { label: '低声', rate: -6, pitch: -2, volume: -12 },
};

export function normalizeRoleEmotion(value: string | undefined): RoleEmotion {
  if (!value) return 'neutral';
  const key = value.trim().toLowerCase();
  return key in EMOTION_PRESETS ? (key as RoleEmotion) : 'neutral';
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(Math.round(value), min), max);
}

export interface SegmentVoiceContext {
  annotation?: TtsSegmentAnnotation;
  narratorVoice: string;
  globalSettings: TtsParams;
  smartEmotion: boolean;
  voiceTemplates?: VoiceTemplateInfo[];
}

/** Filter voice templates so templates using the selected narrator voice are excluded. */
export function filterVoiceTemplatesExcludingVoice(
  templates: VoiceTemplateInfo[],
  narratorVoice: string,
): VoiceTemplateInfo[] {
  const source = templates.length > 0 ? templates : FALLBACK_VOICE_TEMPLATES;
  const narrator = narratorVoice.trim();
  if (!narrator) return source;
  const filtered = source.filter((t) => t.voice !== narrator);
  return filtered.length > 0 ? filtered : source;
}

function pickNonNarratorFallbackVoice(
  narratorVoice: string,
  seed: string,
  templates?: VoiceTemplateInfo[],
): string {
  const pool = filterVoiceTemplatesExcludingVoice(templates ?? [], narratorVoice);
  if (pool.length === 0) return narratorVoice;
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return pool[hash % pool.length].voice;
}

/** Merge global settings, per-character offsets and (optionally) emotion offsets. */
export function resolveSegmentTtsParams(ctx: SegmentVoiceContext): TtsParams {
  const { annotation, narratorVoice, globalSettings, smartEmotion } = ctx;
  const narrator = narratorVoice.trim() || globalSettings.voice;
  if (!annotation || annotation.isNarration) {
    return {
      voice: narrator,
      rate: clamp(globalSettings.rate, -90, 200),
      pitch: clamp(globalSettings.pitch, -100, 100),
      volume: clamp(globalSettings.volume, -90, 100),
    };
  }
  const emo = smartEmotion ? EMOTION_PRESETS[normalizeRoleEmotion(annotation.emotion)] : EMOTION_PRESETS.neutral;
  const rawVoice = annotation.voice.trim();
  const voice =
    rawVoice && rawVoice !== narrator
      ? rawVoice
      : pickNonNarratorFallbackVoice(
          narrator,
          `${annotation.characterId || annotation.speakerName}:${annotation.id}`,
          ctx.voiceTemplates,
        );
  return {
    voice,
    rate: clamp(globalSettings.rate + annotation.rate + emo.rate, -90, 200),
    pitch: clamp(globalSettings.pitch + annotation.pitch + emo.pitch, -100, 100),
    volume: clamp(globalSettings.volume + emo.volume, -90, 100),
  };
}

export function defaultNarrationAnnotation(id: number, narratorVoice: string): TtsSegmentAnnotation {
  return {
    id,
    speakerName: '旁白',
    characterId: null,
    tier: 'N',
    isNarration: true,
    voice: narratorVoice,
    pitch: 0,
    rate: 0,
    emotion: 'neutral',
    confidence: 1,
    templateId: 'narrator',
  };
}

export type RoleFilterKey = 'active' | 'S' | 'A' | 'B' | 'C' | 'archived' | 'locked';

/** Fallback timer that stops preview audio and restores the button label if playback overruns. */
export const ROLE_PREVIEW_TIMEOUT_MS = 10_000;

export function resolveAutoLock(currentLocked: boolean, lockTouched: boolean): boolean {
  return lockTouched ? currentLocked : true;
}

export function buildRoleSaveTarget(
  character: Pick<RoleCharacter, 'id' | 'name'>,
  isDraft: boolean,
): { characterId: string | null; characterName: string } {
  const id = character.id.trim();
  const useId = !isDraft && id !== '' && !id.startsWith('draft_') && !id.startsWith('tmp_');
  return {
    characterId: useId ? id : null,
    characterName: character.name.trim(),
  };
}

export function resolveManualRoleTier(currentSpeakerTier: string | null | undefined): 'S' | 'A' | 'B' {
  return currentSpeakerTier === 'S' || currentSpeakerTier === 'A' ? currentSpeakerTier : 'B';
}

export function findUnlistedSpeakerName(
  currentSpeaker: string,
  characters: ReadonlyArray<Pick<RoleCharacter, 'name' | 'aliases'>>,
): string | null {
  const name = currentSpeaker.trim();
  if (!name || name === '旁白') return null;
  const found = characters.some(
    (c) => c.name.trim() === name || c.aliases.some((alias) => alias.trim() === name),
  );
  return found ? null : name;
}

export function pickAutoVoiceTemplate(
  templates: VoiceTemplateInfo[],
  profile: { gender: string; ageGroup: string; personality: string[]; name: string },
  excludedVoice?: string,
): VoiceTemplateInfo {
  const excluded = (excludedVoice ?? '').trim();
  const base = templates.length > 0 ? templates : FALLBACK_VOICE_TEMPLATES;
  const nonNarrator = excluded ? base.filter((t) => t.voice !== excluded) : base;
  const pool = nonNarrator.length > 0 ? nonNarrator : base;
  const name = profile.name || '';
  let gender =
    profile.gender === 'male' || profile.gender === 'female' ? profile.gender : '';
  if (!gender) {
    if (/[女娘姑姐妹姨婆婶嫂妇妃姬]/.test(name)) gender = 'female';
    else if (/[爷叔伯父爹兄哥王皇帝]/.test(name)) gender = 'male';
  }
  const traits = profile.personality.join(' ');
  const keywords: Array<[string, number]> = [
    ['威严', 15],
    ['霸气', 15],
    ['粗犷', 15],
    ['儒雅', 15],
    ['冷酷', 12],
    ['活泼', 10],
    ['温柔', 10],
    ['冷', 8],
    ['热血', 10],
    ['阳光', 8],
    ['神秘', 10],
    ['天真', 10],
    ['成熟', 8],
    ['沉稳', 8],
    ['开朗', 8],
  ];

  const scoreTemplate = (t: VoiceTemplateInfo): number => {
    let score = 0;
    if (gender) score += t.gender === gender ? 8 : -100;
    const text = `${t.name} ${t.description}`;
    if (profile.ageGroup === 'elder' || (!profile.ageGroup && /[老妇婆爷叔伯]/.test(name))) {
      if (t.id.endsWith('_elder')) score += 10;
    } else if (profile.ageGroup === 'middle_aged') {
      if (t.id === 'male_mature' || t.id === 'female_mature') score += 10;
    } else if (profile.ageGroup === 'child' || profile.ageGroup === 'youth') {
      if (t.id.includes('teen') || t.id.includes('lively')) score += 6;
    }
    for (const [kw, weight] of keywords) {
      if ((traits.includes(kw) || name.includes(kw)) && text.includes(kw)) score += weight;
    }
    return score;
  };

  let best = pool[0];
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const t of pool) {
    const score = scoreTemplate(t);
    if (score > bestScore) {
      best = t;
      bestScore = score;
    }
  }
  return best;
}

export function createDraftRoleCharacter(
  name: string,
  templates: VoiceTemplateInfo[],
  opts?: { tier?: string; locked?: boolean; gender?: string; ageGroup?: string },
): RoleCharacter {
  const cleanName = name.trim();
  const tpl = pickAutoVoiceTemplate(templates, {
    gender: opts?.gender ?? '',
    ageGroup: opts?.ageGroup ?? '',
    personality: [],
    name: cleanName,
  });
  return {
    id: `draft_${cleanName}`,
    name: cleanName,
    aliases: [],
    tier: opts?.tier ?? 'B',
    gender: opts?.gender ?? '',
    ageGroup: opts?.ageGroup ?? '',
    personality: [],
    voiceTemplate: tpl.id,
    voice: tpl.voice,
    pitch: tpl.pitch,
    rate: tpl.rate,
    locked: opts?.locked ?? true,
    archived: false,
    firstChapter: 0,
    lastChapter: 0,
    dialogueChapterCount: 0,
    totalLines: 0,
    lastSeenChapter: 0,
  };
}

export function getRoleEmptyState(
  filter: RoleFilterKey,
  query: string,
): { title: string; description: string } {
  const q = query.trim();
  if (q) {
    return {
      title: `没有找到与「${q}」匹配的角色`,
      description: '可以检查名字是否有错别字，尝试搜索别名，或清空搜索词并切换上方筛选（如「临时」分组）。',
    };
  }
  switch (filter) {
    case 'locked':
      return {
        title: '暂无已锁定音色的角色',
        description: '进入角色详情开启「锁定角色音色」并保存后，后续 AI 分析不会覆盖你指定的声音。',
      };
    case 'archived':
      return {
        title: '暂无已归档角色',
        description: '超过约 50 章未再出场的「近期（B 级）」角色会自动归档；归档不会删除已设定的音色档案。',
      };
    case 'C':
      return {
        title: '暂无临时（C 级）说话人记录',
        description: '临时说话人来自尚未晋升的角色索引。有名字的配角在 3 个章节有对白或被识别为重要角色后会晋升；清理分析缓存也会清空未晋升的临时记录。',
      };
    case 'S':
      return {
        title: '暂无核心（S 级）角色',
        description: '主角或 AI 判定为最核心的角色会归入这里。开启「AI 多人配音」多听几章后会自动识别收录。',
      };
    case 'A':
      return {
        title: '暂无重要（A 级）角色',
        description: 'AI 判定为重要配角或频繁出场的角色会归入这里。也可以点击「手动添加角色」提前指定音色。',
      };
    case 'B':
      return {
        title: '暂无近期（B 级）角色',
        description: '近期出场过的配角会归入「近期」。开启「AI 多人配音」继续听书即可自动积累。',
      };
    default:
      return {
        title: '本书还没有已收录的角色',
        description: '开启「AI 多人配音」听书后，核心、重要与近期角色会自动收录到这里；也可以点击「手动添加角色」提前指定音色。',
      };
  }
}
