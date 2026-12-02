import { afterEach, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importProfile, profileManager, validateAuthoredProfile } from '../profile-manager.mjs';
import { prepareAutomaticProfile } from '../workflow-template.mjs';
import {
  catalog,
  modelProfileDefaults,
  modelProfileId,
  selectModel,
  selectedEntry,
} from '../src/models';
import { generationProfiles, replaceAutomaticProfiles } from '../src/generation-profiles';
import { buildWorkflow, defaults, migrateGenerationSettings } from '../src/domain';
import type { AutomaticProfile } from '../src/automatic-profile';

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/automatic-templates.json', import.meta.url), 'utf8'),
);
const model = {
  name: 'z_image_turbo_bf16.safetensors',
  loader: 'UNETLoader',
  field: 'unet_name',
  baseModel: 'Z-Image-Turbo',
};
const info = structuredClone(fixture.info);
const profile = () =>
  prepareAutomaticProfile(
    fixture.templates.image_z_image_turbo,
    { name: 'image_z_image_turbo', mediaType: 'image' },
    model,
    info,
    'a'.repeat(40),
  ) as unknown as AutomaticProfile;
afterEach(() => replaceAutomaticProfiles([]));

it('persists edits, use state and reset independently of automatic rescans', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'profile-manager-'));
  try {
    const file = join(dir, 'profiles.json');
    const manager = profileManager(file, () => info);
    const p = profile();
    await manager.ingest([p]);
    await manager.apply('save', {
      profile: { ...p, label: '내 Z 모델', defaults: { ...p.defaults, steps: 6 } },
      enabled: true,
    });
    await manager.ingest([p]);
    expect((await manager.snapshot()).profiles[0]).toMatchObject({
      label: '내 Z 모델',
      defaults: { steps: 6 },
      origin: 'custom',
    });
    await Promise.all([
      manager.apply('preferences', { id: p.id, preferences: { enabled: false } }),
      manager.apply('preferences', {
        id: 'flux',
        preferences: { label: '기본 이미지', defaults: { steps: 20 } },
      }),
    ]);
    const restarted = profileManager(file, () => info);
    expect((await restarted.snapshot()).profiles).toHaveLength(0);
    expect((await restarted.snapshot()).entries[0]).toMatchObject({
      enabled: false,
      modified: true,
    });
    expect(
      ((await restarted.snapshot()).preferences as Record<string, { label: string }>).flux.label,
    ).toBe('기본 이미지');
    await restarted.apply('reset', { id: p.id });
    expect((await restarted.snapshot()).profiles[0].label).toBe(p.label);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('keeps unavailable profiles visible without activating their graph', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'profile-manager-'));
  const changed = structuredClone(info);
  try {
    const manager = profileManager(join(dir, 'profiles.json'), () => changed);
    await manager.ingest([profile()]);
    changed.CLIPLoader.input.required.clip_name[0] = [];
    const status = await manager.snapshot();
    expect(status.profiles).toHaveLength(0);
    expect(status.entries[0].available).toBe(false);
    expect(status.entries[0].issue).toMatch(/clip1/);
    await manager.apply('preferences', { id: profile().id, preferences: { enabled: false } });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('imports GUI and API workflows, and creates independently selectable copies', () => {
  const p = importProfile(
    fixture.templates.image_z_image_turbo,
    model,
    'image',
    info,
  ) as unknown as AutomaticProfile;
  const copy = importProfile(p.graph, model, 'image', info) as unknown as AutomaticProfile;
  expect(copy.id).not.toBe(p.id);
  replaceAutomaticProfiles([p, copy]);
  const entries = catalog(info).filter((entry) => entry.name === model.name);
  expect(entries).toHaveLength(2);
  expect(new Set(entries.map((e) => e.id)).size).toBe(2);
  for (const entry of entries) {
    const selected = selectModel(defaults, entry, info);
    expect(selectedEntry(selected, info)?.family).toBe(entry.family);
    expect(buildWorkflow({ ...selected, positive: 'a forest' })['7'].class_type).toBe('SaveImage');
  }
});

it('validates roles, defaults, missing files and circular node links before saving', () => {
  const p = profile();
  expect(() =>
    validateAuthoredProfile({ ...p, defaults: { ...p.defaults, steps: -1 } }, info),
  ).toThrow(/steps/);
  expect(() =>
    validateAuthoredProfile(
      { ...p, bindings: p.bindings.filter((b) => b.key !== 'positive') },
      info,
    ),
  ).toThrow(/positive/);
  expect(() =>
    validateAuthoredProfile({ ...p, bindings: [...p.bindings, p.bindings[0]] }, info),
  ).toThrow(/하나의 역할/);
  const cyclic = structuredClone(p);
  const decode = Object.entries(cyclic.graph).find(([, n]) => n.class_type === 'VAEDecode')!;
  decode[1].inputs.samples = [decode[0], 0];
  expect(() => validateAuthoredProfile(cyclic, info)).toThrow(/순환/);
});

it('disables built-in profiles while allowing them to be restored', () => {
  replaceAutomaticProfiles([], {
    flux: { enabled: false, label: '내 이미지', defaults: { steps: 12 } },
  });
  expect(generationProfiles.find((p) => p.id === 'flux')).toMatchObject({
    enabled: false,
    label: '내 이미지',
    steps: 12,
  });
  replaceAutomaticProfiles([]);
  expect(generationProfiles.find((p) => p.id === 'flux')).toMatchObject({
    enabled: true,
    label: 'Flux1.d',
    steps: 24,
  });
});

it('stores, applies and resets independent defaults for checkpoints of the same family', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'model-profile-'));
  const schema = structuredClone(info);
  const names = ['Flux1.D/first.safetensors', 'Flux1.D/second.safetensors'];
  schema.CheckpointLoaderSimple = { input: { required: { ckpt_name: [names] } } };
  const [first, second] = catalog(schema).filter((entry) => entry.family === 'flux');
  const id = modelProfileId(first);
  const file = join(dir, 'profiles.json');
  try {
    const manager = profileManager(file, () => schema);
    await manager.apply('preferences', { id: 'flux', preferences: { defaults: { steps: 18 } } });
    await manager.apply('preferences', {
      id,
      preferences: {
        label: '첫 모델 설정',
        defaults: { steps: 12, width: 640, sampler: 'dpmpp_2m_sde' },
      },
    });
    await expect(
      manager.apply('preferences', {
        id,
        preferences: { defaults: { width: 650 } },
      }),
    ).rejects.toThrow('16px');
    await expect(
      manager.apply('preferences', {
        id: modelProfileId({ ...first, name: 'missing.safetensors' }),
        preferences: { defaults: { steps: 4 } },
      }),
    ).rejects.toThrow('설치된 모델');

    const restarted = profileManager(file, () => schema);
    const saved = await restarted.snapshot();
    replaceAutomaticProfiles([], saved.preferences);
    expect(modelProfileDefaults(first)).toMatchObject({ steps: 12, width: 640 });
    const selected = selectModel(defaults, first, schema);
    expect(selected).toMatchObject({ steps: 12, width: 640, sampler: 'dpmpp_2m_sde' });
    const manual = { ...selected, steps: 31 };
    expect(selectModel(migrateGenerationSettings(manual), first, schema)).toEqual(manual);
    const switched = selectModel(manual, second, schema);
    expect(switched).toMatchObject({ steps: 18, width: 768, sampler: 'euler' });
    expect(selectModel(switched, first, schema)).toMatchObject({ steps: 12, width: 640 });

    await restarted.apply('reset', { id });
    replaceAutomaticProfiles([], (await restarted.snapshot()).preferences);
    expect(modelProfileDefaults(first)).toMatchObject({ steps: 18, width: 768 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('reapplies the effective defaults when models share one automatic workflow', () => {
  const p = profile();
  const schema = structuredClone(info);
  const names = schema.UNETLoader.input.required.unet_name[0];
  const sibling = `${model.name.replace('.safetensors', '')}_sibling.safetensors`;
  names.push(sibling);
  p.models.push({ name: sibling, loader: model.loader });
  const target = { family: p.id, loader: model.loader, name: sibling };
  replaceAutomaticProfiles([p], { [modelProfileId(target)]: { defaults: { steps: 9 } } });
  const entries = catalog(schema).filter((entry) => entry.family === p.id);
  const first = entries.find((entry) => entry.name === model.name)!;
  const second = entries.find((entry) => entry.name === sibling)!;
  const selected = selectModel(defaults, first, schema);
  const switched = selectModel({ ...selected, steps: 21 }, second, schema);
  expect(switched).toMatchObject({ steps: 9, model: sibling });
  expect(selectModel(switched, first, schema).steps).toBe(p.defaults.steps);
});
