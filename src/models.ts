import type { Generation, ObjectInfo } from './domain';
import type { AutomaticProfile } from './automatic-profile';
import { fitH3ErosTurboSize, isH3ErosTurbo } from './h3';

// Generation profiles discover installed models and select their native workflow.
// `folder` is the family's folder under diffusion_models.
export { generationProfiles as families, qualityProfiles } from './generation-profiles';
import {
  generationProfiles as families,
  generationProfile,
  qualityProfiles,
  type ModelFamily,
  type QualityIssue,
  type QualityRecommendation,
  profilePreferences,
} from './generation-profiles';
export type { ModelFamily, QualityRecommendation, QualityIssue } from './generation-profiles';
// The family folder a download is saved in, keeping a spelling the server already uses.
export function familyFolder(family: ModelFamily, existing: readonly string[] = []): string {
  const folder = families.find((f) => f.id === family)!.folder;
  if (existing.includes(folder)) return folder;
  const key = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');
  return existing.find((name) => !name.includes('/') && key(name) === key(folder)) || folder;
}
// Server folders plus the family folders, which are offered before they exist.
export function withFamilyFolders(folders: readonly string[]): string[] {
  const known = new Set(folders.map((f) => f.toLowerCase()));
  return [
    ...new Set([
      ...folders,
      ...families.map((f) => f.folder).filter((f) => !known.has(f.toLowerCase())),
    ]),
  ];
}
export function isVideoFamily(family: string): boolean {
  return families.some((f) => f.id === family && f.video);
}
// Scenarios, edits and upscales produce still images, so they offer only these families.
export const imageFamilies = families.filter((f) => !f.video);
// Size presets when a generation switches between still images and video.
export const videoSize = { width: 1280, height: 720 };
export const imageSize = { width: 768, height: 1024 };

export const INCOMPATIBLE_SDE_SAMPLERS = [
  'dpmpp_2m_sde',
  'dpmpp_2m_sde_gpu',
  'dpmpp_3m_sde',
  'dpmpp_3m_sde_gpu',
  'dpmpp_sde',
  'dpmpp_sde_gpu',
  'dpm_fast',
];

export function isArtifactProneSampler(sampler: string, family = '', model = ''): boolean {
  if (!sampler) return false;
  const s = sampler.toLowerCase();
  if (s === 'er_sde' && isH3ErosTurbo(family, model)) return false;
  return (
    INCOMPATIBLE_SDE_SAMPLERS.some((bad) => s === bad || s.includes(bad)) || s.endsWith('_sde')
  );
}

// Distilled Qwen 2.1 builds use the same graph with fewer sampling steps.
export function isTurboModel(family: string, model: string) {
  return family === 'qwen21' && /turbo|lightning/i.test(model);
}
const h3ErosTurboQuality: QualityRecommendation = {
  sampler: 'euler',
  scheduler: 'simple',
  steps: 8,
  cfg: 1,
  badge: 'Eros Max 8스텝 Turbo',
  reason: '모델 배포자의 권장값인 Euler와 Simple로 8스텝을 실행해요',
};

export function qualityProfileForModel(
  family: ModelFamily,
  model = '',
  loader = 'CheckpointLoaderSimple',
) {
  const base = qualityProfiles[family] || qualityProfiles.flux;
  const recommended = isH3ErosTurbo(family, model)
    ? h3ErosTurboQuality
    : isTurboModel(family, model)
      ? { ...base, steps: 8, cfg: 1 }
      : base;
  return {
    ...recommended,
    ...profilePreferences[modelProfileId({ family, name: model, loader })]?.defaults,
  };
}

export function modelDefaults(family: string, model: string) {
  if (isH3ErosTurbo(family, model)) {
    const { steps, cfg } = h3ErosTurboQuality;
    return { steps, cfg };
  }
  if (isTurboModel(family, model)) return { steps: 8, cfg: 1 };
  const profile = families.find((f) => f.id === family) || families[0];
  return { steps: profile.steps, cfg: profile.cfg };
}
export function checkQualityIssues(s: Generation): QualityIssue[] {
  if (s.architecture.startsWith('auto:')) return [];
  const issues: QualityIssue[] = [];
  const prof = qualityProfileForModel(s.architecture, s.model, s.modelLoader);

  if (isArtifactProneSampler(s.sampler, s.architecture, s.model)) {
    issues.push({
      id: 'sde-artifact',
      title: '피부 비늘 아티팩트 위험',
      message: `${families.find((f) => f.id === s.architecture)?.label || '현재'} 계열은 Flow Matching 모델로, SDE 샘플러(${s.sampler}) 사용 시 피부에 비늘 모양 노이즈 파편이 발생해요.`,
      fix: { sampler: prof.sampler, scheduler: prof.scheduler },
    });
  }

  if (s.architecture === 'ltx2' && s.steps !== 8) {
    issues.push({
      id: 'ltx-steps',
      title: 'LTX 2.5 스텝 수 확인 (움직임 번짐)',
      message: `증류 모델 전용 스케줄은 8스텝에서만 쓰여요. ${s.steps}스텝은 일반 LTX 스케줄러를 사용해 움직이는 부분이 번질 수 있어요.`,
      fix: { steps: 8 },
    });
  }

  if (isTurboModel(s.architecture, s.model) && (s.steps > 12 || s.cfg > 1.5)) {
    issues.push({
      id: 'qwen-turbo',
      title: 'Qwen 2.1 터보 모델 설정 확인 (과포화)',
      message: `터보 모델은 8스텝, CFG 1에 맞춰져 있어요. ${s.steps}스텝, CFG ${s.cfg}에서는 색이 과포화되고 피부와 옷에 거친 무늬가 생길 수 있어요.`,
      fix: { steps: 8, cfg: 1 },
    });
  }

  if (s.architecture === 'krea2' && s.steps > 10) {
    issues.push({
      id: 'krea-steps',
      title: 'Krea2 스텝 수 과다 (화질 저하)',
      message: `Krea2는 8스텝 증류 가속 모델이에요. 스텝이 ${s.steps}스텝으로 너무 높으면 노이즈가 과도하게 누적되어 피부와 디테일이 얼룩지거나 왜곡될 수 있어요.`,
      fix: { steps: 8 },
    });
  }

  if (s.architecture === 'flux' && s.cfg !== 1.0) {
    issues.push({
      id: 'flux-cfg',
      title: 'Flux1.d CFG 1.0 권장',
      message: `Flux1.d 모델은 CFG 1.0 고정이 필수예요. CFG를 올리면 이미지가 타거나 채도가 깨지며, 디테일은 Guidance(3.5 권장)로 제어해야 해요.`,
      fix: { cfg: 1.0, guidance: 3.5 },
    });
  }

  if (
    ['moss', 'qwen21'].includes(s.architecture) &&
    !isTurboModel(s.architecture, s.model) &&
    (s.cfg < 2.5 || s.cfg > 6.0)
  ) {
    issues.push({
      id: 'flow-cfg',
      title: `${families.find((f) => f.id === s.architecture)?.label} CFG 수치 점검`,
      message: `${families.find((f) => f.id === s.architecture)?.label} 모델은 프롬프트 반영도와 자연스러운 대비를 위해 CFG 3.5~4.5가 가장 이상적이에요. (현재: ${s.cfg})`,
      fix: { cfg: 4.0 },
    });
  }

  return issues;
}

export function getOptimalQualitySettings(
  arch: ModelFamily,
  model = '',
  loader?: string,
): Partial<Generation> {
  const p = qualityProfileForModel(arch, model, loader);
  return {
    sampler: p.sampler,
    scheduler: p.scheduler,
    steps: p.steps,
    cfg: p.cfg,
    ...(p.guidance ? { guidance: p.guidance } : {}),
  };
}

export function isOptimalQuality(s: Generation): boolean {
  if (!qualityProfiles[s.architecture]) return false;
  const p = qualityProfileForModel(s.architecture, s.model, s.modelLoader);
  const matchSampler = s.sampler === p.sampler;
  const matchSched = s.scheduler === p.scheduler;
  const matchSteps = s.steps === p.steps;
  const matchCfg = s.cfg === p.cfg;
  const matchGuidance = s.architecture !== 'flux' || s.guidance === p.guidance;
  return matchSampler && matchSched && matchSteps && matchCfg && matchGuidance;
}
export type FamilyAssignments = Record<string, ModelFamily>;
export type ModelEntry = {
  id: string;
  name: string;
  loader: string;
  family: ModelFamily;
  format: string;
};

export function modelProfileId(entry: Pick<ModelEntry, 'family' | 'loader' | 'name'>) {
  return `model:${JSON.stringify([entry.family, entry.loader, entry.name.replaceAll('\\', '/')])}`;
}

export function familyProfileDefaults(family: ModelFamily): AutomaticProfile['defaults'] {
  const profile = generationProfile(family);
  if (profile.automatic) return profile.automatic.defaults;
  const { sampler, scheduler } = qualityProfiles[family] || qualityProfiles.flux;
  return {
    ...(family === 'minimax_h3'
      ? { width: 864, height: 480 }
      : profile.video
        ? videoSize
        : imageSize),
    steps: profile.steps,
    cfg: profile.cfg,
    sampler,
    scheduler,
    denoise: 1,
    fps: 24,
    seconds: profile.videoControls?.seconds ?? 5,
    ...profilePreferences[family]?.defaults,
  };
}

export function modelProfileDefaults(entry: ModelEntry): AutomaticProfile['defaults'] {
  const base = familyProfileDefaults(entry.family);
  const { steps, cfg, sampler, scheduler } = qualityProfileForModel(
    entry.family,
    entry.name,
    entry.loader,
  );
  return {
    ...base,
    ...(isH3ErosTurbo(entry.family, entry.name)
      ? fitH3ErosTurboSize(base.width, base.height)
      : {}),
    steps,
    cfg,
    sampler,
    scheduler,
    ...profilePreferences[modelProfileId(entry)]?.defaults,
  };
}

export function inferFamily(name: string, includeAutomatic = true): ModelFamily | null {
  const n = name.replaceAll('\\', '/').toLowerCase();
  const automatic = families.find((f) =>
    f.automatic?.models.some((m) => m.name.replaceAll('\\', '/').toLowerCase() === n),
  );
  if (includeAutomatic && automatic) return automatic.id;
  const fluxVersion = /flux[ ._-]?(\d+)/.exec(n)?.[1];
  if (/klein/.test(n) || (fluxVersion && fluxVersion !== '1')) return null;
  return (
    [...families].sort((a, b) => a.priority - b.priority).find((profile) => profile.match.test(n))
      ?.id || null
  );
}
// CivitAI names LTX 2.x bases like "LTXV2" or "LTXV 2.5". Older LTX-Video is not supported.
export function ltxBaseFamily(baseModel: string): ModelFamily | null {
  return /ltxv?[ ._-]?2(?:[._]\d)?(?:$|[^b\d])/i.test(baseModel) ? 'ltx2' : null;
}
export function assetFamily(
  kind: string,
  name: string,
  assignments: FamilyAssignments = {},
): ModelFamily | null {
  if (kind === 'model') {
    const automatic = families.find((f) =>
      f.automatic?.models.some((m) => m.name.replaceAll('\\', '/') === name.replaceAll('\\', '/')),
    );
    if (automatic) return automatic.id;
  }
  const assigned = assignments[kind + ':' + name];
  return families.some((f) => f.id === assigned) ? assigned : inferFamily(name);
}
export function comboOptions(info: ObjectInfo | null, node: string, field: string): string[] {
  const spec = info?.[node]?.input?.required?.[field] || info?.[node]?.input?.optional?.[field];
  const values = Array.isArray(spec?.[0]) ? spec[0] : spec?.[0] === 'COMBO' ? spec[1]?.options : [];
  return Array.isArray(values) ? values.filter((v): v is string => typeof v === 'string') : [];
}
export const modelSources = [
  { loader: 'CheckpointLoaderSimple', field: 'ckpt_name', format: '체크포인트' },
  { loader: 'UNETLoader', field: 'unet_name', format: 'Diffusion' },
  { loader: 'UnetLoaderGGUF', field: 'unet_name', format: 'GGUF' },
  { loader: 'UnetLoaderGGUFAdvanced', field: 'unet_name', format: 'GGUF' },
  { loader: 'GGUFLoaderKJ', field: 'model_name', format: 'GGUF' },
] as const;
export function catalog(
  info: ObjectInfo | null,
  assignments: FamilyAssignments = {},
  modelOrder: string[] = [],
  includeDisabled = false,
): ModelEntry[] {
  const entries: ModelEntry[] = [];
  const seen = new Set<string>();
  const automaticSources = families.flatMap(
    (f) =>
      f.automatic?.models.map((m) => {
        const binding = f.automatic!.bindings.find((b) => b.key === 'model')!;
        return {
          loader: m.loader,
          field: binding.input,
          format: /gguf/i.test(m.loader) ? 'GGUF' : 'Diffusion',
        };
      }) || [],
  );
  for (const source of [...modelSources, ...automaticSources])
    for (const name of comboOptions(info, source.loader, source.field)) {
      const assigned = assignments['model:' + name];
      const family = families.some((f) => f.id === assigned)
        ? assigned
        : inferFamily(name, false) || assetFamily('model', name, assignments);
      if (!family || (!includeDisabled && generationProfile(family).enabled === false)) continue;
      // LTX files are diffusion-only; a shared checkpoints path must not load them as checkpoints.
      if (
        isVideoFamily(family) &&
        source.loader === 'CheckpointLoaderSimple' &&
        comboOptions(info, 'UNETLoader', 'unet_name').includes(name)
      )
        continue;
      // These models require reference-image or specialized Nunchaku workflows.
      if (
        !generationProfile(family).automatic &&
        /nunchaku|svdq|kontext|(^|[\\/])edit([\\/])/i.test(name)
      )
        continue;
      const key = name.replaceAll('\\', '/');
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({
        id: source.loader + ':' + name,
        name,
        loader: source.loader,
        family,
        format: source.format,
      });
    }
  for (const profile of families.filter((f) => f.automatic && f.enabled !== false)) {
    const p = profile.automatic!;
    const input = p.bindings.find((b) => b.key === 'model')?.input;
    if (!input) continue;
    for (const model of p.models) {
      if (
        !comboOptions(info, model.loader, input).includes(model.name) ||
        entries.some((e) => e.family === p.id && e.name === model.name && e.loader === model.loader)
      )
        continue;
      entries.push({
        id: `${p.id}:${model.loader}:${model.name}`,
        name: model.name,
        loader: model.loader,
        family: p.id,
        format: /gguf/i.test(model.loader) ? 'GGUF' : 'Diffusion',
      });
    }
  }
  return sortModelEntries(entries, modelOrder);
}
export function unrecognizedModels(
  info: ObjectInfo | null,
  assignments: FamilyAssignments = {},
): string[] {
  const found = new Set<string>();
  for (const source of modelSources)
    for (const name of comboOptions(info, source.loader, source.field))
      if (!assetFamily('model', name, assignments)) found.add(name.replaceAll('\\', '/'));
  return [...found].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}
export function sortModelEntries(entries: ModelEntry[], modelOrder: string[] = []): ModelEntry[] {
  const compareDefault = (a: ModelEntry, b: ModelEntry) => {
    const familyCompare = a.family.localeCompare(b.family, undefined, {
      numeric: true,
      sensitivity: 'base',
    });
    if (familyCompare !== 0) return familyCompare;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  };
  if (!modelOrder.length) return [...entries].sort(compareDefault);
  const orderMap = new Map<string, number>();
  modelOrder.forEach((id, index) => {
    if (!orderMap.has(id)) orderMap.set(id, index);
  });
  return [...entries].sort((a, b) => {
    const idxA = orderMap.get(a.id);
    const idxB = orderMap.get(b.id);
    if (idxA !== undefined && idxB !== undefined) return idxA - idxB;
    if (idxA !== undefined) return -1;
    if (idxB !== undefined) return 1;
    return compareDefault(a, b);
  });
}
export function applyModelReorder(
  currentOrder: string[],
  currentGroupIds: string[],
  reorderedGroupIds: string[],
): string[] {
  const groupSet = new Set(currentGroupIds);
  const base = currentOrder.filter((id) => !groupSet.has(id));
  return [...reorderedGroupIds, ...base];
}
export function compatibleAssets(
  info: ObjectInfo | null,
  kind: 'lora' | 'clip' | 'vae' | 'audio',
  family: ModelFamily,
  assignments: FamilyAssignments = {},
): string[] {
  const automatic = generationProfile(family).automatic;
  if (automatic) {
    if (kind === 'lora') return [];
    return [
      ...new Set(
        automatic.assets[kind === 'clip' ? 'clip1' : kind === 'audio' ? 'audioVae' : 'vae'].concat(
          kind === 'clip' ? automatic.assets.clip2 : [],
        ),
      ),
    ];
  }
  const names =
    kind === 'lora'
      ? comboOptions(info, 'LoraLoaderModelOnly', 'lora_name').concat(
          comboOptions(info, 'LoraLoader', 'lora_name'),
        )
      : kind === 'vae' || kind === 'audio'
        ? comboOptions(info, 'VAELoader', 'vae_name')
        : ['CLIPLoader', 'CLIPLoaderGGUF', 'DualCLIPLoader', 'DualCLIPLoaderGGUF'].flatMap(
            (node) =>
              node.startsWith('Dual')
                ? [
                    ...comboOptions(info, node, 'clip_name1'),
                    ...comboOptions(info, node, 'clip_name2'),
                  ]
                : comboOptions(info, node, 'clip_name'),
          );
  return [...new Set(names)].filter((name) => {
    const n = name.replaceAll('\\', '/').toLowerCase();
    const profile = generationProfile(family);
    if (kind === 'audio' && !profile.audio) return false;
    const assigned = assignments[(kind === 'audio' ? 'vae' : kind) + ':' + name];
    if (families.some((f) => f.id === assigned)) {
      if (
        profile.video &&
        (kind === 'audio' || kind === 'vae') &&
        /audio/.test(n) !== (kind === 'audio')
      )
        return false;
      return assigned === family;
    }
    if (kind === 'lora') return inferFamily(name) === family;
    if (kind === 'clip')
      return profile.clip.test(n) && (family !== 'flux' || !/(wan|qwen|krea2|moss)/.test(n));
    if (kind === 'audio') return profile.audio?.test(n) || false;
    return profile.vae.test(n);
  });
}
export function encoderLoader(s: Generation) {
  const gguf = /\.gguf$/i.test(s.clip1) || (s.architecture === 'flux' && /\.gguf$/i.test(s.clip2));
  return s.architecture === 'flux'
    ? gguf
      ? 'DualCLIPLoaderGGUF'
      : 'DualCLIPLoader'
    : gguf
      ? 'CLIPLoaderGGUF'
      : 'CLIPLoader';
}
export function selectModel(
  s: Generation,
  entry: ModelEntry,
  info: ObjectInfo | null,
  assignments: FamilyAssignments = {},
): Generation {
  const automatic = generationProfile(entry.family).automatic;
  const same = s.architecture === entry.family;
  const changedModel =
    !same || s.model !== entry.name || (s.modelLoader || 'CheckpointLoaderSimple') !== entry.loader;
  if (automatic)
    return {
      ...s,
      ...(changedModel ? modelProfileDefaults(entry) : {}),
      modelDefaultsVersion: 1,
      architecture: entry.family,
      model: entry.name,
      modelLoader: entry.loader,
      batch: 1,
      automaticProfile: automatic,
      workflow: null,
      upscale: null,
      finish: null,
      loras: [],
      clip1: automatic.assets.clip1[0] || '',
      clip2: automatic.assets.clip2[0] || '',
      vae: automatic.assets.vae[0] || '',
      audioVae: automatic.assets.audioVae[0] || '',
      firstFrame: same ? s.firstFrame : null,
      editSource: same ? s.editSource : undefined,
      identityImage: null,
      identityLock: false,
    };
  const profile = families.find((f) => f.id === entry.family)!;
  const clips = compatibleAssets(info, 'clip', entry.family, assignments),
    vaes = compatibleAssets(info, 'vae', entry.family, assignments),
    audios = compatibleAssets(info, 'audio', entry.family, assignments);
  const h3Turbo = isH3ErosTurbo(entry.family, entry.name);
  const legacyH3Turbo =
    h3Turbo &&
    !changedModel &&
    !s.modelDefaultsVersion &&
    !s.h3ErosTurboPreset &&
    s.steps === 20 &&
    s.sampler === 'res_multistep' &&
    s.scheduler === 'simple';
  const modelPref = profilePreferences[modelProfileId(entry)]?.defaults;
  const prof = modelProfileDefaults(entry);
  const familyPref = profilePreferences[entry.family]?.defaults;
  const savedSize = [modelPref, familyPref].some(
    (p) => p?.width !== undefined || p?.height !== undefined,
  );
  // Orient the stock canvas when crossing media. Saved profile sizes are exact.
  if (
    changedModel &&
    !savedSize &&
    entry.family !== 'minimax_h3' &&
    profile.video !== isVideoFamily(s.architecture) &&
    (profile.video ? s.height > s.width : s.width > s.height)
  ) {
    [prof.width, prof.height] = [prof.height, prof.width];
  }
  if (legacyH3Turbo) {
    const { width, height } = fitH3ErosTurboSize(s.width, s.height);
    if (modelPref?.width === undefined) prof.width = width;
    if (modelPref?.height === undefined) prof.height = height;
    if (modelPref?.seconds === undefined) prof.seconds = s.seconds ?? prof.seconds;
  }
  return {
    ...s,
    automaticProfile: undefined,
    ...(changedModel || legacyH3Turbo ? prof : {}),
    modelDefaultsVersion: 1,
    ...(!same && entry.family === 'minimax_h3'
      ? {
          identityLock: false,
          identityImage: null,
          firstFrame: null,
        }
      : {}),
    architecture: entry.family,
    model: entry.name,
    modelLoader: entry.loader,
    h3ErosTurboPreset: h3Turbo ? 1 : undefined,
    loras: same
      ? s.loras.filter((l) =>
          compatibleAssets(info, 'lora', entry.family, assignments).includes(l.name),
        )
      : [],
    clip1:
      same && clips.includes(s.clip1)
        ? s.clip1
        : entry.family === 'flux'
          ? clips.find((v) => /clip_l/i.test(v)) || ''
          : clips[0] || '',
    clip2:
      entry.family === 'flux'
        ? same && clips.includes(s.clip2)
          ? s.clip2
          : clips.find((v) => /t5.*fp8/i.test(v)) || clips.find((v) => /t5/i.test(v)) || ''
        : '',
    vae:
      same && vaes.includes(s.vae)
        ? s.vae
        : entry.family === 'krea2'
          ? vaes.find((v) => /qwen_image_vae/i.test(v)) || vaes[0] || ''
          : vaes[0] || '',
    audioVae: isVideoFamily(entry.family)
      ? same && s.audioVae && audios.includes(s.audioVae)
        ? s.audioVae
        : audios[0] || ''
      : '',
    ...(!s.modelDefaultsVersion &&
    !changedModel &&
    !legacyH3Turbo &&
    isArtifactProneSampler(s.sampler, entry.family, entry.name)
      ? {
          steps: prof.steps,
          cfg: prof.cfg,
          sampler: prof.sampler,
          scheduler: prof.scheduler,
          denoise: 1,
        }
      : {}),
  };
}
export function selectedEntry(
  s: Generation,
  info: ObjectInfo | null,
  assignments: FamilyAssignments = {},
): ModelEntry | undefined {
  return catalog(info, assignments).find(
    (e) =>
      e.name === s.model &&
      e.loader === (s.modelLoader || 'CheckpointLoaderSimple') &&
      e.family === s.architecture,
  );
}
export function validateSelection(
  s: Generation,
  info: ObjectInfo,
  assignments: FamilyAssignments = {},
) {
  if (s.workflow) return;
  const entry = selectedEntry(s, info, assignments);
  if (!entry) throw new Error('지원하는 계열에서 모델을 선택해 주세요');
  if (entry.family !== s.architecture)
    throw new Error('모델 계열을 확인하고 모델을 다시 선택해 주세요');
  if (generationProfile(s.architecture).automatic) {
    generationProfile(s.architecture).validate?.(s);
    return;
  }
  for (const l of s.loras)
    if (!compatibleAssets(info, 'lora', s.architecture, assignments).includes(l.name))
      throw new Error('선택한 계열에 맞는 LoRA를 다시 선택해 주세요');
  const clips = compatibleAssets(info, 'clip', s.architecture, assignments),
    vaes = compatibleAssets(info, 'vae', s.architecture, assignments);
  if (
    !clips.includes(s.clip1) ||
    (s.architecture === 'flux' && !clips.includes(s.clip2)) ||
    !vaes.includes(s.vae) ||
    (isVideoFamily(s.architecture) &&
      !compatibleAssets(info, 'audio', s.architecture, assignments).includes(s.audioVae || ''))
  )
    throw new Error('선택한 계열의 텍스트 인코더와 VAE 설치를 확인해 주세요');
}
