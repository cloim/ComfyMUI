import { comboOptions, type ModelFamily } from './models';
export type Workflow = Record<
  string,
  { class_type: string; inputs: Record<string, unknown>; _meta?: { title?: string } }
>;
export type InputSpec = [string | string[], Record<string, unknown>?];
export type ObjectInfo = Record<
  string,
  {
    input: { required?: Record<string, InputSpec>; optional?: Record<string, InputSpec> };
    output?: string[];
    output_node?: boolean;
  }
>;
export type Lora = { name: string; model: number; clip: number };
// LoRAs the user adds to a workflow after its own LoRA.
export type ExtraLora = { name: string; strength: number };
// `values` are the entered values by field id, `seeds` every seed the run used (including
// fresh random ones) and `intents` the Korean requests the prompts were written from.
export type WorkflowRun = {
  values: Record<string, unknown>;
  seeds?: Record<string, number>;
  loras?: ExtraLora[];
  images?: string[];
  fields?: string[];
  intents?: Record<string, string>;
};
// The record of one generation, kept with its job and in saved images. Workflow runs fill
// the model, prompt and sampling values from their graph for the history; the other values
// remain from records made with the earlier model presets.
export type Generation = {
  architecture: ModelFamily;
  modelLoader: string;
  clip1: string;
  clip2: string;
  vae: string;
  guidance: number;
  model: string;
  positive: string;
  negative: string;
  createTask?: 'image' | 'edit' | 'video';
  originalIntent?: string;
  loras: Lora[];
  width: number;
  height: number;
  batch: number;
  seed: number;
  random: boolean;
  steps: number;
  cfg: number;
  sampler: string;
  scheduler: string;
  denoise: number;
  workflow: Workflow | null;
  // Path of the ComfyUI workflow (under user workflows) a workflow job was made from.
  workflowName?: string;
  // What a workflow job ran with, so its result can open the workflow the same way again.
  workflowRun?: WorkflowRun;
  upscale?: UpscaleSpec | null;
  finish?: { model: string; scale: number; refine: number } | null;
  editSource?: ImageRef;
  editSourceBase?: string;
  // Further Qwen2.1 edit references after editSource, seen as <image2>, <image3>, ...
  editReferences?: ImageRef[];
  // Video values of the earlier model presets.
  audioVae?: string;
  seconds?: number;
  fps?: number;
  audio?: boolean;
  frameStrength?: number;
  referenceStrength?: number;
  // The first frame lives on the ComfyUI server that stored or received it.
  firstFrame?: { base: string; image: ImageRef } | null;
  // Person lock pins a reference (the first frame unless identityImage is set) to later frames.
  identityLock?: boolean;
  identityStrength?: number;
  identityImage?: { base: string; image: ImageRef } | null;
};
// An upscale job of the earlier model presets.
export type UpscaleSpec = {
  source: ImageRef;
  model: string;
  sourceWidth: number;
  sourceHeight: number;
  refine: number;
};
// LoadImage resolves "path [output]" from ComfyUI's output folder without uploading.
export function annotatedImage(ref: ImageRef) {
  const path = ref.subfolder ? `${ref.subfolder}/${ref.filename}` : ref.filename;
  return `${path} [${ref.type || 'output'}]`;
}
// v is a content version (file modified time or completion time). ComfyUI reuses file
// names after deletions, so URLs carry it to keep caches from showing an older image.
export type ImageRef = { filename: string; subfolder: string; type: string; v?: number };
export type Job = {
  id: string;
  createdAt: number;
  settings: Generation;
  base: string;
  status: 'submitting' | 'queued' | 'running' | 'complete' | 'error' | 'cancelled';
  progress: number;
  images: ImageRef[];
  video?: true;
  videos?: ImageRef[];
  text?: string;
  livePreview?: string;
  error?: string;
  favorite?: boolean;
  startedAt?: number;
  completedAt?: number;
  stage?: 'preparing' | 'sampling' | 'saving';
  requestToken?: string;
  submissionUncertain?: boolean;
  // Size of the saved file, measured when it is shown. A workflow sets its own size, so its
  // jobs have no size until then.
  size?: { width: number; height: number };
};

export function jobSize(job: Pick<Job, 'settings' | 'size'>) {
  if (job.size) return job.size;
  return job.settings.workflowName
    ? undefined
    : { width: job.settings.width, height: job.settings.height };
}

// The first saved file of a job: the MP4 of a video job, otherwise the first image.
export function jobFile(job?: Pick<Job, 'video' | 'videos' | 'images'>): ImageRef | undefined {
  return job?.video ? job.videos?.[0] : job?.images[0];
}

export function trimJobsPreservingFavorites(jobs: Job[], limit = 500): Job[] {
  if (jobs.length <= limit) return jobs;
  const favorites = jobs.filter((j) => j.favorite);
  const nonFavorites = jobs.filter((j) => !j.favorite);
  const allowedNonFavorites = Math.max(0, limit - favorites.length);
  const trimmedNonFavorites = nonFavorites.slice(0, allowedNonFavorites);
  const combined = [...favorites, ...trimmedNonFavorites];
  return combined.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}
export const defaults: Generation = {
  modelLoader: 'CheckpointLoaderSimple',
  architecture: 'flux',
  clip1: '',
  clip2: '',
  vae: '',
  guidance: 3.5,
  model: '',
  positive: '',
  negative: '',
  loras: [],
  width: 768,
  height: 1024,
  batch: 1,
  seed: 0,
  random: false,
  steps: 24,
  cfg: 1,
  sampler: 'euler',
  scheduler: 'simple',
  denoise: 1,
  workflow: null,
};

export function options(info: ObjectInfo | null, node: string, field: string): string[] {
  return comboOptions(info, node, field);
}
export function newId() {
  return (
    globalThis.crypto?.randomUUID?.() ||
    'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = Math.floor(Math.random() * 16);
      return (c === 'x' ? r : (r & 3) | 8).toString(16);
    })
  );
}
export function randomSeed() {
  return Math.floor(Math.random() * 2 ** 48);
}
export function parseWorkflow(value: unknown): Workflow {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('ComfyUI의 API 형식 JSON을 가져와 주세요');
  const entries = Object.entries(value);
  if (!entries.length || entries.length > 1000)
    throw new Error('워크플로에는 1~1000개 노드가 필요합니다');
  for (const [id, node] of entries) {
    if (
      !node ||
      typeof node !== 'object' ||
      typeof node.class_type !== 'string' ||
      !node.inputs ||
      typeof node.inputs !== 'object' ||
      Array.isArray(node.inputs)
    )
      throw new Error(
        `${id}: API 노드 형식을 확인해 주세요. ComfyUI에서 API 형식으로 내보내기를 사용하세요`,
      );
    for (const v of Object.values(node.inputs)) {
      if (
        Array.isArray(v) &&
        (v.length !== 2 ||
          typeof v[0] !== 'string' ||
          !Number.isInteger(v[1]) ||
          v[1] < 0 ||
          !Object.hasOwn(value, v[0]))
      )
        throw new Error(`${id}: 노드 연결이 올바르지 않습니다`);
      if (typeof v === 'number' && !Number.isFinite(v))
        throw new Error(`${id}: 숫자 입력을 확인해 주세요`);
    }
  }
  return structuredClone(value) as Workflow;
}
export function validateAgainstServer(w: Workflow, info: ObjectInfo) {
  const errors: string[] = [];
  for (const [id, node] of Object.entries(w)) {
    const schema = info[node.class_type];
    if (!schema) {
      errors.push(`${id}: ${node.class_type} 노드가 서버에 없습니다`);
      continue;
    }
    // A growing input (`images`) is sent as its items (`images.image_1`), and may be empty.
    for (const [key, spec] of Object.entries(schema.input.required || {}))
      if (
        !Object.hasOwn(node.inputs, key) &&
        !['PROMPT', 'EXTRA_PNGINFO', 'UNIQUE_ID', 'COMFY_AUTOGROW_V3'].includes(String(spec[0]))
      )
        errors.push(`${id}: ${key} 입력이 필요합니다`);
    for (const [key, value] of Object.entries(node.inputs)) {
      if (Array.isArray(value)) continue;
      const spec = schema.input.required?.[key] || schema.input.optional?.[key];
      if (!spec) continue;
      // An image loader reads "path [output]" from the output folder, which its list of
      // uploaded inputs does not include; the loader checks it itself.
      if (
        (node.class_type === 'LoadImage' && key === 'image') ||
        (spec[1]?.image_upload && /\[(input|output|temp)\]$/.test(String(value)))
      )
        continue;
      const choices = Array.isArray(spec[0])
        ? spec[0]
        : spec[0] === 'COMBO' && Array.isArray(spec[1]?.options)
          ? spec[1].options
          : null;
      if (choices && !choices.includes(String(value)))
        errors.push(`${id}: ${key}의 설치값을 다시 선택해 주세요`);
      if (
        ['INT', 'FLOAT'].includes(String(spec[0])) &&
        (typeof value !== 'number' ||
          !Number.isFinite(value) ||
          (spec[0] === 'INT' && !Number.isInteger(value)) ||
          (typeof spec[1]?.min === 'number' && value < spec[1].min) ||
          (typeof spec[1]?.max === 'number' && value > spec[1].max))
      )
        errors.push(`${id}: ${key} 숫자 범위를 확인해 주세요`);
    }
  }
  if (errors.length) throw new Error(errors.join('\n'));
}
