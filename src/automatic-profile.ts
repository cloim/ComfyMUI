import type { Generation, Workflow } from './domain';

export type AutomaticProfile = {
  origin?: 'custom';
  id: `auto:${string}`;
  label: string;
  models: { name: string; loader: string }[];
  source: { template: string; revision: string; url: string };
  graph: Workflow;
  bindings: { node: string; input: string; key: string }[];
  assets: Record<'clip1' | 'clip2' | 'vae' | 'audioVae', string[]>;
  defaults: Pick<
    Generation,
    'width' | 'height' | 'steps' | 'cfg' | 'sampler' | 'scheduler' | 'denoise'
  > & { fps: number; seconds: number };
  constraints: Record<string, { min?: number; max?: number; step?: number }>;
  multiple: number;
  frameGrid: { step: number; offset: number };
  media: 'image' | 'video';
  requiresPhoto: boolean;
};
export type AutomaticProfileStatus = {
  entries?: {
    profile: AutomaticProfile;
    enabled: boolean;
    available: boolean;
    issue: string;
    automatic: boolean;
    modified: boolean;
  }[];
  preferences?: Record<string, ProfilePreference>;
  managementError?: string;
  profiles: AutomaticProfile[];
  pending: { name: string; reason: string }[];
  scanning: boolean;
  error: string;
  ready?: boolean;
};
export type ProfilePreference = {
  enabled?: boolean;
  label?: string;
  defaults?: Partial<AutomaticProfile['defaults']>;
};
export const automaticFrames = (p: AutomaticProfile, seconds: number, fps: number) =>
  Math.max(
    p.frameGrid.step + p.frameGrid.offset,
    Math.round((seconds * fps - p.frameGrid.offset) / p.frameGrid.step) * p.frameGrid.step +
      p.frameGrid.offset,
  );
export function readProfileDocument(value: unknown): AutomaticProfile {
  const p = value as AutomaticProfile;
  if (
    !p ||
    typeof p.label !== 'string' ||
    !['image', 'video'].includes(p.media) ||
    !p.defaults ||
    !Array.isArray(p.models) ||
    !p.models.length ||
    !p.models.every((m) => m && typeof m.name === 'string' && typeof m.loader === 'string') ||
    !Array.isArray(p.bindings) ||
    !p.bindings.every(
      (b) =>
        b && ['key', 'node', 'input'].every((key) => typeof b[key as keyof typeof b] === 'string'),
    ) ||
    !p.graph ||
    typeof p.graph !== 'object' ||
    Array.isArray(p.graph) ||
    !p.frameGrid ||
    !Number.isFinite(p.multiple)
  )
    throw new Error('내보낸 생성 프로필의 기본 정보와 입력 연결을 확인해 주세요');
  if (
    !['clip1', 'clip2', 'vae', 'audioVae'].every((key) =>
      Array.isArray(p.assets?.[key as keyof typeof p.assets]),
    ) ||
    !['width', 'height', 'steps', 'cfg', 'denoise', 'fps', 'seconds'].every((key) =>
      Number.isFinite(p.defaults[key as keyof typeof p.defaults]),
    ) ||
    !['sampler', 'scheduler'].every(
      (key) => typeof p.defaults[key as keyof typeof p.defaults] === 'string',
    )
  )
    throw new Error('생성 프로필의 기본값과 설치 파일 목록을 확인해 주세요');
  return structuredClone(p);
}

export function validateAutomaticSettings(p: AutomaticProfile, s: Generation) {
  if (
    p.media === 'video' &&
    ![s.seconds ?? p.defaults.seconds, s.fps ?? p.defaults.fps].every(
      (value) => Number.isFinite(value) && value > 0,
    )
  )
    throw new Error('영상 길이와 FPS를 확인해 주세요');
  if (!p.models.some((m) => m.name === s.model && m.loader === s.modelLoader))
    throw new Error('자동 등록된 모델과 로더를 다시 선택해 주세요');
  const photo = s.firstFrame || s.editSource;
  if (p.requiresPhoto && !photo) throw new Error('이 모델은 참조 사진을 첨부하면 만들 수 있어요');
  if (photo && !p.bindings.some((b) => b.key === 'photo'))
    throw new Error('이 모델의 공식 템플릿은 사진을 해제하면 만들 수 있어요');
  if (s.loras.length || s.finish || s.upscale)
    throw new Error('자동 프로필은 공식 템플릿의 생성 설정을 사용해요');
  for (const key of ['clip1', 'clip2', 'vae', 'audioVae'] as const)
    if (p.assets[key].length && !p.assets[key].includes(s[key] || ''))
      throw new Error('공식 템플릿에 연결된 인코더와 VAE를 선택해 주세요');
  for (const [key, limits] of Object.entries(p.constraints)) {
    const value =
      key === 'frames'
        ? automaticFrames(p, s.seconds || p.defaults.seconds, s.fps || p.defaults.fps)
        : s[key as keyof Generation];
    if (
      typeof value === 'number' &&
      (!Number.isFinite(value) ||
        (limits.min !== undefined && value < limits.min) ||
        (limits.max !== undefined && value > limits.max))
    )
      throw new Error(
        `${key}: 공식 템플릿의 ${limits.min ?? 0}~${limits.max ?? '최대'} 범위로 입력해 주세요`,
      );
  }
}

export function buildAutomaticWorkflow(
  p: AutomaticProfile,
  s: Generation,
  photo?: string,
): Workflow {
  validateAutomaticSettings(p, s);
  const graph = structuredClone(p.graph);
  const values: Record<string, unknown> = {
    ...s,
    ...(photo && s.referenceStrength !== undefined ? { denoise: 1 - s.referenceStrength } : {}),
    photo,
    frames: automaticFrames(p, s.seconds || p.defaults.seconds, s.fps || p.defaults.fps),
  };
  for (const binding of p.bindings) {
    const value = values[binding.key];
    if (value !== undefined) graph[binding.node].inputs[binding.input] = value;
  }
  return graph;
}
