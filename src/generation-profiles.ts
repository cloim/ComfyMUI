import type { Generation } from './domain';
import type { ProfilePreference } from './automatic-profile';
import {
  buildLtxWorkflow,
  validateVideo,
  ltxSizes,
  ltxFrameRates,
  ltxFrames,
  fitVideoSize,
} from './ltx';
import { buildH3Workflow, validateH3, h3Frames, fitH3Size } from './h3';
import {
  automaticFrames,
  buildAutomaticWorkflow,
  validateAutomaticSettings,
  type AutomaticProfile,
} from './automatic-profile';

// Register model detection, required assets and a native builder together.
// A new architecture gets its own builder; file names never select an unrelated graph.
const builtinProfiles = [
  {
    id: 'flux',
    validate: null,
    negative: true,
    hasCfg: true,
    scheduler: true,
    videoControls: null,
    match: /flux/i,
    priority: 5,
    clip: /clip_l|t5xxl|t5[-_]/i,
    vae: /(^|\/)ae\.[^.]+$/i,
    audio: null,
    multiple: 16,
    build: null,
    label: 'Flux1.d',
    clipType: 'flux',
    steps: 24,
    cfg: 1,
    video: false,
    folder: 'Flux1.D',
  },
  {
    id: 'krea2',
    validate: null,
    negative: true,
    hasCfg: true,
    scheduler: true,
    videoControls: null,
    match: /krea[ ._-]?2/i,
    priority: 1,
    clip: /qwen3[._-]?vl[_ .-]?4b/i,
    vae: /qwen_image_vae|wan_2[._]1_vae/i,
    audio: null,
    multiple: 16,
    build: null,
    label: 'krea2',
    clipType: 'krea2',
    steps: 8,
    cfg: 1,
    video: false,
    folder: 'Krea2',
  },
  {
    id: 'moss',
    validate: null,
    negative: true,
    hasCfg: true,
    scheduler: true,
    videoControls: null,
    match: /moss/i,
    priority: 2,
    clip: /qwen3[._-]?5[_ .-]?9b/i,
    vae: /flux2.*vae/i,
    audio: null,
    multiple: 32,
    build: null,
    label: 'moss',
    clipType: 'moss_image',
    steps: 24,
    cfg: 4,
    video: false,
    folder: 'MOSS',
  },
  {
    id: 'qwen21',
    validate: null,
    negative: true,
    hasCfg: true,
    scheduler: true,
    videoControls: null,
    match: /qwen[_ .-]?(?:image[_ .-]?)?2[._-]?1/i,
    priority: 3,
    clip: /qwen3[._-]?vl[_ .-]?8b/i,
    vae: /qwen.*2[._-]?1.*vae|qwen.*vae.*2[._-]?1/i,
    audio: null,
    multiple: 32,
    build: null,
    label: 'qwen 2.1',
    clipType: 'qwen_image',
    steps: 28,
    cfg: 4,
    video: false,
    folder: 'Qwen 2.1',
  },
  {
    id: 'ltx2',
    validate: validateVideo,
    negative: true,
    hasCfg: true,
    scheduler: false,
    videoControls: {
      seconds: 6,
      min: 1,
      max: 20,
      rates: ltxFrameRates,
      frames: ltxFrames,
      fit: fitVideoSize,
      sizes: ltxSizes,
      frameStrength: true,
      identity: true,
    },
    match: /ltx[ ._-]?2|redgraft/i,
    priority: 0,
    clip: /gemma/i,
    vae: /ltx[ ._-]?2.*(?:video.*vae|vae.*video)/i,
    audio: /ltx[ ._-]?2.*audio.*vae/i,
    multiple: 8,
    build: buildLtxWorkflow,
    label: 'LTX 2.5',
    clipType: 'ltxv',
    steps: 8,
    cfg: 1,
    video: true,
    folder: 'LTX 2.5',
  },
  {
    id: 'minimax_h3',
    validate: validateH3,
    negative: false,
    hasCfg: false,
    scheduler: true,
    videoControls: {
      seconds: 5,
      min: 1,
      max: 15,
      rates: [24],
      frames: h3Frames,
      fit: fitH3Size,
      sizes: [
        { name: '가로', ratio: '16:9', w: 1344, h: 768 },
        { name: '세로', ratio: '9:16', w: 768, h: 1344 },
        { name: '정사각', ratio: '1:1', w: 768, h: 768 },
        { name: '빠른 확인', ratio: '16:9', w: 864, h: 480 },
      ],
      frameStrength: false,
      identity: false,
    },
    label: 'MiniMax H3',
    clipType: 'minimax',
    steps: 20,
    cfg: 1,
    video: true,
    folder: 'MiniMax H3',
    match: /^(?!.*minimax[ ._-]?h3[ ._\/-]?image).*minimax[ ._-]?h3/i,
    priority: 0,
    clip: /qwen3[._-]?vl[_ .-]?32b.*minimax[ ._-]?h3/i,
    vae: /minimax[ ._-]?h3.*video.*vae/i,
    audio: /minimax[ ._-]?h3.*audio.*vae/i,
    multiple: 32,
    build: buildH3Workflow,
  },
] as const;
export type ModelFamily = (typeof builtinProfiles)[number]['id'] | `auto:${string}`;
export type GenerationProfile = {
  enabled?: boolean;
  id: ModelFamily;
  label: string;
  folder: string;
  clipType: string;
  steps: number;
  cfg: number;
  video: boolean;
  negative: boolean;
  hasCfg: boolean;
  scheduler: boolean;
  match: RegExp;
  priority: number;
  clip: RegExp;
  vae: RegExp;
  audio: RegExp | null;
  multiple: number;
  validate: ((s: Generation) => void) | null;
  build: typeof buildLtxWorkflow | null;
  videoControls: {
    seconds: number;
    min: number;
    max: number;
    rates: readonly number[];
    frames: (seconds: number, fps: number) => number;
    fit: (width: number, height: number) => { width: number; height: number };
    sizes: readonly { name: string; ratio: string; w: number; h: number }[];
    frameStrength: boolean;
    identity: boolean;
  } | null;
  automatic?: AutomaticProfile;
};
export const generationProfiles: GenerationProfile[] = [...builtinProfiles];
export const profilePreferences: Record<string, ProfilePreference> = {};
export function generationProfile(family: ModelFamily) {
  return generationProfiles.find((profile) => profile.id === family) || generationProfiles[0];
}

export function registerAutomaticProfiles(profiles: AutomaticProfile[]) {
  for (const p of profiles) {
    if (!p.id?.startsWith('auto:') || !p.graph || !Array.isArray(p.bindings) || !p.models?.length)
      continue;
    const has = (key: string) => p.bindings.some((b) => b.key === key);
    const fit = (width: number, height: number) => ({
      width: Math.max(64, Math.round(width / p.multiple) * p.multiple),
      height: Math.max(64, Math.round(height / p.multiple) * p.multiple),
    });
    const profile: GenerationProfile = {
      id: p.id,
      label: p.label,
      folder: p.label,
      clipType: '',
      steps: p.defaults.steps,
      cfg: p.defaults.cfg,
      video: p.media === 'video',
      negative: has('negative'),
      hasCfg: has('cfg'),
      scheduler: has('scheduler'),
      match: /$a/,
      priority: -1,
      clip: /$a/,
      vae: /$a/,
      audio: p.assets.audioVae.length ? /./ : null,
      multiple: p.multiple,
      validate: (s) => validateAutomaticSettings(p, s),
      build: (s, _model, photo) => buildAutomaticWorkflow(p, s, photo),
      automatic: p,
      videoControls:
        p.media === 'video'
          ? {
              seconds: p.defaults.seconds,
              min: 1,
              max: 20,
              rates: [p.defaults.fps],
              frames: (seconds, fps) => automaticFrames(p, seconds, fps),
              fit,
              sizes: [
                {
                  name: '기본',
                  ratio: `${p.defaults.width}:${p.defaults.height}`,
                  w: p.defaults.width,
                  h: p.defaults.height,
                },
              ],
              frameStrength: false,
              identity: false,
            }
          : null,
    };
    const index = generationProfiles.findIndex((f) => f.id === p.id);
    if (index >= 0) generationProfiles[index] = profile;
    else generationProfiles.push(profile);
    qualityProfiles[p.id] = {
      ...p.defaults,
      badge: p.origin === 'custom' ? '사용자 프로필' : '공식 템플릿 자동 등록',
      reason:
        p.origin === 'custom'
          ? '프로필에 저장한 기본 설정을 사용해요'
          : '설치된 모델과 공식 템플릿의 기본 설정을 연결했어요',
    };
  }
}
export function replaceAutomaticProfiles(
  profiles: AutomaticProfile[],
  preferences: Record<string, ProfilePreference> = {},
) {
  for (let i = generationProfiles.length - 1; i >= 0; i--)
    if (generationProfiles[i].automatic) generationProfiles.splice(i, 1);
  for (const key of Object.keys(profilePreferences)) delete profilePreferences[key];
  Object.assign(profilePreferences, preferences);
  for (const original of builtinProfiles) {
    const pref = preferences[original.id] || {};
    const index = generationProfiles.findIndex((f) => f.id === original.id);
    generationProfiles[index] = {
      ...original,
      enabled: pref.enabled !== false,
      label: pref.label || original.label,
      steps: pref.defaults?.steps ?? original.steps,
      cfg: pref.defaults?.cfg ?? original.cfg,
    };
    qualityProfiles[original.id] = { ...builtinQuality[original.id], ...pref.defaults };
  }
  registerAutomaticProfiles(profiles);
}

export type QualityRecommendation = {
  sampler: string;
  scheduler: string;
  steps: number;
  cfg: number;
  guidance?: number;
  badge: string;
  reason: string;
};

export const qualityProfiles: Record<ModelFamily, QualityRecommendation> = {
  minimax_h3: {
    sampler: 'res_multistep',
    scheduler: 'simple',
    steps: 20,
    cfg: 1,
    badge: 'MiniMax H3 영상',
    reason: '기본 모델은 20스텝과 res_multistep 샘플러로 생성해요',
  },
  flux: {
    sampler: 'euler',
    scheduler: 'simple',
    steps: 24,
    cfg: 1.0,
    guidance: 3.5,
    badge: '정밀 12B Flow Matching',
    reason:
      'Flow Matching 아키텍처 특성상 euler 샘플러와 CFG 1.0, Guidance 3.5에서 피부 질감과 섬세한 조명 디테일이 가장 깨끗하게 표현돼요.',
  },
  krea2: {
    sampler: 'euler',
    scheduler: 'simple',
    steps: 8,
    cfg: 1.0,
    badge: '8스텝 증류 가속 모델',
    reason:
      'Krea2는 8스텝 증류 모델로, SDE 샘플러를 피하고 euler 8스텝을 사용할 때 피부 비늘 결함 없이 가장 맑고 사실적인 인물이 완성돼요.',
  },
  moss: {
    sampler: 'euler',
    scheduler: 'simple',
    steps: 24,
    cfg: 4.0,
    badge: 'MOSS Image Flow',
    reason: '프롬프트 충실도와 부드러운 피부 톤, 사실적인 심도 표현을 위한 공식 최적 균형값이에요.',
  },
  qwen21: {
    sampler: 'euler',
    scheduler: 'simple',
    steps: 28,
    cfg: 4.0,
    badge: 'Qwen VL 멀티모달 DiT',
    reason:
      'Qwen VL 인코더의 정밀한 묘사력을 극대화하여 미세 질감과 이목구비 선명도를 완벽하게 살려줘요.',
  },
  // Lightricks' distilled pipeline samples LTX 2.5 and later with ancestral Euler.
  ltx2: {
    sampler: 'euler_ancestral',
    scheduler: 'simple',
    steps: 8,
    cfg: 1.0,
    badge: 'LTX 2.5 증류 영상 모델',
    reason:
      '증류 모델은 euler_ancestral 8스텝과 CFG 1, 전용 시그마 스케줄로 가장 안정적인 움직임을 만들어요.',
  },
};

const builtinQuality = structuredClone(qualityProfiles);
export type QualityIssue = {
  id: string;
  title: string;
  message: string;
  fix: Partial<Generation>;
};
