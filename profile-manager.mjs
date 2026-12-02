import { randomUUID } from 'node:crypto';
import { profileStorage } from './profile-storage.mjs';
import {
  choices,
  prepareAutomaticProfile,
  prepareGraphProfile,
  validateTemplateGraph,
} from './workflow-template.mjs';

const builtinIds = new Set(['flux', 'krea2', 'moss', 'qwen21', 'ltx2', 'minimax_h3']);
const bindingKeys = new Set([
  'model',
  'positive',
  'negative',
  'seed',
  'width',
  'height',
  'steps',
  'cfg',
  'sampler',
  'scheduler',
  'denoise',
  'photo',
  'frames',
  'fps',
  'clip1',
  'clip2',
  'vae',
  'audioVae',
]);
const numericDefaults = {
  width: [64, 4096, true],
  height: [64, 4096, true],
  steps: [1, 150, true],
  cfg: [0, 30],
  denoise: [0, 1],
  fps: [1, 120],
  seconds: [0.1, 20],
};
const validId = (id) =>
  typeof id === 'string' && (builtinIds.has(id) || /^auto:[a-zA-Z0-9_-]{1,100}$/.test(id));
const builtinMultiples = { flux: 16, krea2: 16, moss: 32, qwen21: 32, ltx2: 8, minimax_h3: 32 };
function readModelProfileId(id) {
  let parts;
  try {
    parts = JSON.parse(id.slice(6));
  } catch {
    throw new Error('모델 프로필 식별자를 확인해 주세요');
  }
  if (
    !Array.isArray(parts) ||
    parts.length !== 3 ||
    !validId(parts[0]) ||
    typeof parts[1] !== 'string' ||
    !/^[\w.-]{1,120}$/.test(parts[1]) ||
    typeof parts[2] !== 'string' ||
    !parts[2].trim() ||
    parts[2].length > 1024 ||
    parts[2].includes('\\') ||
    `model:${JSON.stringify(parts)}` !== id
  )
    throw new Error('모델 프로필 식별자를 확인해 주세요');
  return parts;
}
const label = (value) => {
  if (typeof value !== 'string' || !value.trim() || value.length > 120)
    throw new Error('프로필 이름을 1~120자로 입력해 주세요');
  return value.trim();
};
export function validateProfilePreferences(value) {
  const result = {};
  if (value.enabled !== undefined) {
    if (typeof value.enabled !== 'boolean') throw new Error('프로필 사용 여부를 확인해 주세요');
    result.enabled = value.enabled;
  }
  if (value.label !== undefined) result.label = label(value.label);
  if (value.defaults !== undefined) {
    result.defaults = {};
    for (const [key, val] of Object.entries(value.defaults)) {
      const range = numericDefaults[key];
      if (range) {
        if (
          !Number.isFinite(val) ||
          val < range[0] ||
          val > range[1] ||
          (range[2] && !Number.isInteger(val))
        )
          throw new Error(`${key}: 기본 설정 범위를 확인해 주세요`);
        result.defaults[key] = val;
      } else if (
        ['sampler', 'scheduler'].includes(key) &&
        typeof val === 'string' &&
        val.length > 0 &&
        val.length <= 100
      )
        result.defaults[key] = val;
      else throw new Error(`${key}: 지원하는 기본 설정을 선택해 주세요`);
    }
  }
  return result;
}

function validateBuiltinModelDefaults(family, defaults) {
  if (!defaults) return;
  const video = family === 'minimax_h3' || family === 'ltx2';
  for (const size of [defaults.width, defaults.height]) {
    if (size === undefined) continue;
    if (size % builtinMultiples[family] || (video && (size < 256 || size > 1920)))
      throw new Error(`해상도는 ${builtinMultiples[family]}px 단위로 입력해 주세요`);
  }
  if (
    video &&
    defaults.seconds !== undefined &&
    (defaults.seconds < 1 || defaults.seconds > (family === 'minimax_h3' ? 15 : 20))
  )
    throw new Error('프로필의 영상 길이를 확인해 주세요');
  if (
    family === 'minimax_h3' &&
    ((defaults.fps !== undefined && defaults.fps !== 24) ||
      (defaults.cfg !== undefined && defaults.cfg !== 1))
  )
    throw new Error('MiniMax H3 프로필은 24 FPS와 CFG 1을 사용해요');
  if (
    family === 'ltx2' &&
    ((defaults.fps !== undefined && ![16, 24, 25, 30].includes(defaults.fps)) ||
      (defaults.cfg !== undefined && (defaults.cfg < 1 || defaults.cfg > 10)))
  )
    throw new Error('LTX 영상 프로필의 FPS와 CFG를 확인해 주세요');
}

export function validateAuthoredProfile(input, info) {
  if (!info) throw new Error('ComfyUI에 연결한 뒤 프로필을 검증해 주세요');
  const p = structuredClone(input);
  if (!validId(p?.id) || !p.id.startsWith('auto:'))
    throw new Error('사용자 프로필 식별자를 확인해 주세요');
  p.label = label(p.label);
  if (!['image', 'video'].includes(p.media))
    throw new Error('이미지 또는 영상 프로필을 선택해 주세요');
  if (
    !p.graph ||
    Array.isArray(p.graph) ||
    Object.keys(p.graph).length < 1 ||
    Object.keys(p.graph).length > 500
  )
    throw new Error('워크플로에는 1~500개의 노드가 필요해요');
  const sink = p.media === 'video' ? '18' : '7';
  if (p.graph[sink]?.class_type !== (p.media === 'video' ? 'SaveVideo' : 'SaveImage'))
    throw new Error(`저장 노드 ${sink}의 연결을 확인해 주세요`);
  if (!Array.isArray(p.bindings) || p.bindings.length > 500)
    throw new Error('입력 연결 목록을 확인해 주세요');
  const occupied = new Set();
  const constraints = {};
  const assets = { clip1: [], clip2: [], vae: [], audioVae: [] };
  const graph = structuredClone(p.graph);
  const defaults = validateProfilePreferences({ defaults: p.defaults }).defaults;
  for (const key of Object.keys(numericDefaults).concat(['sampler', 'scheduler']))
    if (defaults?.[key] === undefined) throw new Error(`${key}: 기본값을 입력해 주세요`);
  if (
    ![8, 16, 32, 64, 128, 256].includes(p.multiple) ||
    defaults.width % p.multiple ||
    defaults.height % p.multiple
  )
    throw new Error('해상도와 픽셀 배수를 맞춰 주세요');
  if (
    !Number.isInteger(p.frameGrid?.step) ||
    p.frameGrid.step < 1 ||
    p.frameGrid.step > 256 ||
    !Number.isInteger(p.frameGrid.offset) ||
    p.frameGrid.offset < 0 ||
    p.frameGrid.offset >= p.frameGrid.step
  )
    throw new Error('프레임 간격과 시작값을 확인해 주세요');
  if (!Array.isArray(p.models) || !p.models.length || p.models.length > 100)
    throw new Error('연결할 설치 모델을 선택해 주세요');
  for (const key of [
    'model',
    'positive',
    'seed',
    'steps',
    'width',
    'height',
    ...(p.media === 'video' ? ['frames', 'fps'] : []),
  ])
    if (!p.bindings.some((b) => b.key === key))
      throw new Error(`${key}: 입력 연결을 지정해 주세요`);
  for (const b of p.bindings) {
    if (!bindingKeys.has(b.key) || typeof b.node !== 'string' || typeof b.input !== 'string')
      throw new Error('입력 역할과 노드를 확인해 주세요');
    const node = graph[b.node];
    const schema = info[node?.class_type];
    const spec = schema?.input?.required?.[b.input] || schema?.input?.optional?.[b.input];
    if (
      !spec ||
      !node?.inputs ||
      !Object.hasOwn(node.inputs, b.input) ||
      Array.isArray(node.inputs[b.input])
    )
      throw new Error(`${b.node}: 값을 받는 노드 입력을 선택해 주세요`);
    const pair = `${b.node}:${b.input}`;
    if (occupied.has(pair)) throw new Error('같은 노드 입력에는 하나의 역할을 연결해 주세요');
    occupied.add(pair);
    if (['positive', 'negative'].includes(b.key) && spec[0] !== 'STRING')
      throw new Error('프롬프트는 문자열 입력에 연결해 주세요');
    if (
      ['seed', 'width', 'height', 'steps', 'cfg', 'denoise', 'frames', 'fps'].includes(b.key) &&
      !['INT', 'FLOAT'].includes(spec[0])
    )
      throw new Error(`${b.key}: 숫자 입력에 연결해 주세요`);
    if (['INT', 'FLOAT'].includes(spec[0]))
      constraints[b.key] = { min: spec[1]?.min, max: spec[1]?.max, step: spec[1]?.step };
    if (b.key === 'model') {
      for (const m of p.models)
        if (m.loader !== node.class_type || !choices(spec).includes(m.name))
          throw new Error('선택한 모델과 설치된 로더를 맞춰 주세요');
      node.inputs[b.input] = p.models[0].name;
    } else if (b.key === 'photo') {
      if (node.class_type !== 'LoadImage' || b.input !== 'image')
        throw new Error('사진은 LoadImage의 image 입력에 연결해 주세요');
    } else if (Object.hasOwn(assets, b.key)) {
      if (!choices(spec).includes(node.inputs[b.input]))
        throw new Error(`${b.key}: 설치 파일을 선택해 주세요`);
      assets[b.key].push(node.inputs[b.input]);
    } else if (Object.hasOwn(defaults, b.key)) node.inputs[b.input] = defaults[b.key];
    else if (b.key === 'frames')
      node.inputs[b.input] = Math.max(
        p.frameGrid.step + p.frameGrid.offset,
        Math.round((defaults.seconds * defaults.fps - p.frameGrid.offset) / p.frameGrid.step) *
          p.frameGrid.step +
          p.frameGrid.offset,
      );
  }
  if (
    Object.values(graph).some((node) => node.class_type === 'LoadImage') !==
    p.bindings.some((b) => b.key === 'photo')
  )
    throw new Error('사진 노드와 사진 입력 역할을 함께 연결해 주세요');
  // Type and cycle checks also apply to disconnected nodes the user added in JSON.
  const visiting = new Set(),
    visited = new Set();
  const visit = (id) => {
    if (visiting.has(id)) throw new Error('워크플로의 순환 연결을 풀어 주세요');
    if (visited.has(id)) return;
    visiting.add(id);
    const node = graph[id];
    if (!node?.inputs || typeof node.class_type !== 'string')
      throw new Error(`${id}: 노드 형식을 확인해 주세요`);
    for (const value of Object.values(node.inputs)) if (Array.isArray(value)) visit(value[0]);
    visiting.delete(id);
    visited.add(id);
  };
  Object.keys(graph).forEach(visit);
  validateTemplateGraph(graph, info);
  return {
    ...p,
    label: p.label,
    origin: 'custom',
    graph,
    defaults,
    assets,
    constraints,
    requiresPhoto: p.bindings.some((b) => b.key === 'photo'),
    source: {
      template: String(p.source?.template || '직접 연결').slice(0, 150),
      revision: '',
      url: '',
    },
  };
}

export function importProfile(workflow, model, media, info) {
  if (!info || !model?.name || !model.loader || !model.field)
    throw new Error('연결할 설치 모델을 선택해 주세요');
  if (!['image', 'video'].includes(media)) throw new Error('생성 종류를 선택해 주세요');
  let profile;
  if (Array.isArray(workflow?.nodes))
    profile = prepareAutomaticProfile(
      workflow,
      { name: '직접 가져온 워크플로', mediaType: media },
      { ...model, baseModel: '새 프로필' },
      info,
      '',
    );
  else {
    const nodes = Object.entries(workflow || {});
    const saver = nodes.find(
      ([, node]) => node?.class_type === (media === 'video' ? 'SaveVideo' : 'SaveImage'),
    );
    if (!saver) throw new Error('이미지 또는 영상 저장 노드가 있는 워크플로를 가져와 주세요');
    const map = new Map(
      nodes.map(([id], index) => [
        id,
        id === saver[0] ? (media === 'video' ? '18' : '7') : String(1000 + index),
      ]),
    );
    const graph = Object.fromEntries(
      nodes.map(([id, node]) => [
        map.get(id),
        {
          ...node,
          inputs: Object.fromEntries(
            Object.entries(node.inputs || {}).map(([key, value]) => [
              key,
              Array.isArray(value) ? [map.get(String(value[0])), value[1]] : value,
            ]),
          ),
        },
      ]),
    );
    profile = prepareGraphProfile(
      graph,
      { name: '직접 가져온 워크플로', mediaType: media },
      { ...model, baseModel: '새 프로필' },
      info,
      '',
    );
  }
  return validateAuthoredProfile({ ...profile, id: `auto:custom_${randomUUID()}` }, info);
}

export function profileManager(file, getInfo, database) {
  let data = { version: 1, automatic: {}, custom: {}, preferences: {} };
  let loadError = '';
  let serial = Promise.resolve();
  const store = profileStorage(file, database);
  const loaded = store
    .load()
    .then((saved) => {
      if (!saved) return;
      if (saved.version !== 1 || !saved.automatic || !saved.custom || !saved.preferences)
        throw new Error('프로필 관리 파일 형식을 확인해 주세요');
      data = saved;
    })
    .catch((error) => {
      if (error.code !== 'ENOENT') loadError = error.message;
    });
  async function write(next) {
    if (loadError) throw new Error(loadError);
    await store.save(next);
    data = next;
  }
  function mutate(change) {
    const task = serial.then(async () => {
      await loaded;
      const next = structuredClone(data);
      const value = await change(next);
      await write(next);
      return value;
    });
    serial = task.catch(() => {});
    return task;
  }
  return {
    async ingest(profiles) {
      await loaded;
      if (profiles.every((p) => JSON.stringify(data.automatic[p.id]) === JSON.stringify(p))) return;
      await mutate((next) => {
        for (const p of profiles) next.automatic[p.id] = p;
      });
    },
    async snapshot() {
      await loaded;
      await serial;
      const entries = Object.entries({ ...data.automatic, ...data.custom }).map(([id, base]) => {
        const pref = data.preferences[id] || {};
        const profile = {
          ...base,
          ...(pref.label ? { label: pref.label } : {}),
          defaults: { ...base.defaults, ...pref.defaults },
        };
        let issue = '';
        try {
          validateAuthoredProfile(profile, getInfo());
        } catch (error) {
          issue = error.message;
        }
        return {
          profile,
          enabled: pref.enabled !== false,
          available: !issue,
          issue,
          automatic: Object.hasOwn(data.automatic, id),
          modified: Boolean(data.custom[id]) || Boolean(Object.keys(pref).length),
        };
      });
      return {
        entries,
        profiles: entries.filter((e) => e.enabled && e.available).map((e) => e.profile),
        preferences: data.preferences,
        managementError: loadError,
      };
    },
    async apply(action, body) {
      if (action === 'import')
        return importProfile(body.workflow, body.model, body.media, getInfo());
      if (action === 'validate') return validateAuthoredProfile(body.profile, getInfo());
      return mutate((next) => {
        const id = body.id || body.profile?.id;
        if (typeof id === 'string' && id.startsWith('model:')) {
          const [family, loader, name] = readModelProfileId(id);
          if (action === 'reset') {
            delete next.preferences[id];
            return;
          }
          if (action !== 'preferences') throw new Error('모델 기본값을 저장하거나 복원해 주세요');
          const info = getInfo();
          const matches = (m) => m.replaceAll('\\', '/') === name;
          const profile = next.custom[family] || next.automatic[family];
          if (builtinIds.has(family)) {
            const inputs = info?.[loader]?.input?.required;
            if (
              !['unet_name', 'ckpt_name', 'model_name'].some((field) =>
                choices(inputs?.[field]).some(
                  (value) => typeof value === 'string' && matches(value),
                ),
              )
            )
              throw new Error('설치된 모델과 로더를 다시 선택해 주세요');
          } else if (!profile?.models.some((m) => m.loader === loader && matches(m.name))) {
            throw new Error('워크플로에 연결된 모델을 다시 선택해 주세요');
          }
          const pref = validateProfilePreferences(body.preferences || {});
          const stored = { ...next.preferences[id], ...pref };
          if (pref.enabled !== undefined) throw new Error('모델 프로필에는 기본값만 설정해 주세요');
          if (profile) {
            validateAuthoredProfile(
              {
                ...profile,
                defaults: {
                  ...profile.defaults,
                  ...next.preferences[family]?.defaults,
                  ...stored.defaults,
                },
              },
              info,
            );
          } else validateBuiltinModelDefaults(family, stored.defaults);
          next.preferences[id] = stored;
          return;
        }
        if (!validId(id)) throw new Error('프로필 식별자를 확인해 주세요');
        if (action === 'save') {
          next.custom[id] = validateAuthoredProfile(body.profile, getInfo());
          next.preferences[id] = {
            enabled:
              typeof body.enabled === 'boolean'
                ? body.enabled
                : next.preferences[id]?.enabled !== false,
          };
          return next.custom[id];
        }
        if (!builtinIds.has(id) && !next.automatic[id] && !next.custom[id])
          throw new Error('관리할 프로필을 다시 선택해 주세요');
        if (action === 'preferences') {
          const pref = validateProfilePreferences(body.preferences || {});
          next.preferences[id] = { ...next.preferences[id], ...pref };
          const p = next.custom[id] || next.automatic[id];
          if (p && pref.enabled !== false)
            validateAuthoredProfile(
              { ...p, defaults: { ...p.defaults, ...next.preferences[id].defaults } },
              getInfo(),
            );
        } else if (action === 'reset') {
          delete next.custom[id];
          delete next.preferences[id];
        } else if (action === 'delete') {
          if (next.automatic[id] || builtinIds.has(id))
            throw new Error(
              '기본 제공과 자동 프로필은 사용을 끄거나 원래 설정으로 되돌릴 수 있어요',
            );
          delete next.custom[id];
          delete next.preferences[id];
        } else throw new Error('지원하는 프로필 관리 작업을 선택해 주세요');
      });
    },
  };
}
