import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareAutomaticProfile, validateTemplateGraph } from '../workflow-template.mjs';
import { automaticProfileService, matchingTemplates, installedModels } from '../auto-profiles.mjs';
import { registerAutomaticProfiles, generationProfiles } from '../src/generation-profiles';
import { catalog, selectModel, validateSelection } from '../src/models';
import { buildWorkflow, defaults, migrateGenerationSettings, type ObjectInfo } from '../src/domain';
import type { AutomaticProfile } from '../src/automatic-profile';

// Official nested and flat workflows, paired with installed ComfyUI node schemas.
const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/automatic-templates.json', import.meta.url), 'utf8'),
);
const revision = 'a'.repeat(40);
const zModel = {
  name: 'Z-Image-Turbo/z_image_turbo_bf16.safetensors',
  loader: 'UNETLoader',
  field: 'unet_name',
  baseModel: 'Z-Image-Turbo',
};
const template = {
  name: 'image_z_image_turbo',
  mediaType: 'image',
  models: ['Z-Image-Turbo'],
  openSource: true,
};
function setup() {
  const info = structuredClone(fixture.info);
  info.UNETLoader.input.required.unet_name[0].push(zModel.name);
  return info;
}
function prepare(info = setup()): AutomaticProfile {
  return prepareAutomaticProfile(
    fixture.templates.image_z_image_turbo,
    template,
    zModel,
    info,
    revision,
  ) as unknown as AutomaticProfile;
}
afterEach(() => {
  for (let i = generationProfiles.length - 1; i >= 0; i--)
    if (generationProfiles[i].automatic) generationProfiles.splice(i, 1);
});

describe('official template conversion and runtime registration', () => {
  it('flattens promoted widgets and nested subgraphs, and binds current user settings', () => {
    const info = setup();
    const p = prepare(info);
    expect(p.defaults).toMatchObject({ steps: 8, cfg: 1, width: 1024, sampler: 'res_multistep' });
    expect(p.assets.clip1).toEqual(['qwen_3_4b.safetensors']);
    registerAutomaticProfiles([p]);
    const entry = catalog(info).find((e) => e.name === zModel.name)!;
    expect(entry.family).toBe(p.id);
    const settings = selectModel(
      { ...defaults, finish: { model: 'up.pth', scale: 2, refine: 0.3 } },
      entry,
      info,
    );
    expect(settings.finish).toBeNull();
    expect(() => validateSelection(settings, info)).not.toThrow();
    const graph = buildWorkflow({
      ...settings,
      positive: '새로운 풍경',
      seed: 123,
      width: 512,
      height: 768,
    });
    const bound = (key: string) =>
      p.bindings.filter((b) => b.key === key).map((b) => graph[b.node].inputs[b.input]);
    expect(bound('model')).toEqual([zModel.name]);
    expect(bound('positive')).toEqual(['새로운 풍경']);
    expect(bound('seed')).toEqual([123]);
    expect(bound('width')).toEqual([512]);
    expect(graph['7'].class_type).toBe('SaveImage');
    expect(() => validateTemplateGraph(graph, info)).not.toThrow();
    // Saved job settings restore their profile without a new frontend build.
    generationProfiles.splice(
      generationProfiles.findIndex((f) => f.id === p.id),
      1,
    );
    const restored = migrateGenerationSettings(JSON.parse(JSON.stringify(settings)));
    expect(buildWorkflow({ ...restored, positive: 'restored' })['7'].class_type).toBe('SaveImage');
  });
  it('supports a checkpoint with integrated CLIP and VAE', () => {
    const info = setup();
    const name = info.CheckpointLoaderSimple.input.required.ckpt_name[0][0];
    const p = prepareAutomaticProfile(
      fixture.templates.image_sdxl_simple,
      { name: 'image_sdxl_simple', mediaType: 'image' },
      { name, loader: 'CheckpointLoaderSimple', field: 'ckpt_name', baseModel: 'SDXL' },
      info,
      revision,
    ) as unknown as AutomaticProfile;
    expect(p.assets).toEqual({ clip1: [], clip2: [], vae: [], audioVae: [] });
    registerAutomaticProfiles([p]);
    const settings = selectModel(
      defaults,
      catalog(info).find((e) => e.name === name)!,
      info,
    );
    expect(() => validateSelection(settings, info)).not.toThrow();
    expect(() =>
      validateTemplateGraph(buildWorkflow({ ...settings, positive: 'a lake' }), info),
    ).not.toThrow();
  });
  it('uses exposed subgraph widget overrides from the official document', () => {
    const document = structuredClone(fixture.templates.image_z_image_turbo);
    const instance = document.nodes.find((n: any) =>
      document.definitions.subgraphs.some((g: any) => g.id === n.type),
    );
    const definition = document.definitions.subgraphs.find((g: any) => g.id === instance.type);
    const sampler = definition.nodes.find((n: any) => n.type === 'KSampler');
    instance.properties.proxyWidgets = [[String(sampler.id), 'steps']];
    instance.widgets_values = [6];
    const p = prepareAutomaticProfile(document, template, zModel, setup(), revision);
    expect(p.defaults.steps).toBe(6);
  });
  it('chooses the correct Flux2 Klein branch and never registers it as Flux1', () => {
    const info = setup();
    const name = info.UNETLoader.input.required.unet_name[0].find(
      (s: string) => /klein.*4b/.test(s) && !/base/.test(s),
    );
    expect(name).toBeTruthy();
    const p = prepareAutomaticProfile(
      fixture.templates.image_flux2_klein_text_to_image,
      { name: 'image_flux2_klein_text_to_image', mediaType: 'image' },
      { name, loader: 'UNETLoader', field: 'unet_name', baseModel: 'FLUX.2 Klein' },
      info,
      revision,
    ) as unknown as AutomaticProfile;
    registerAutomaticProfiles([p]);
    expect(catalog(info).find((e) => e.name === name)?.family).toBe(p.id);
    expect(p.graph[p.bindings.find((b) => b.key === 'model')!.node].inputs.unet_name).toBe(name);
    expect(() => validateTemplateGraph(p.graph, info)).not.toThrow();
  });
  it('keeps missing dependencies pending and refuses unsupported photo or LoRA settings', () => {
    const info = setup();
    delete info.ModelSamplingAuraFlow;
    expect(() => prepare(info)).toThrow(/ModelSamplingAuraFlow/);
    const p = prepare();
    registerAutomaticProfiles([p]);
    const settings = selectModel(
      defaults,
      catalog(setup()).find((e) => e.name === zModel.name)!,
      setup(),
    );
    expect(() =>
      buildWorkflow({
        ...settings,
        positive: 'test',
        firstFrame: {
          base: '/comfy',
          image: { filename: 'photo.png', subfolder: '', type: 'input' },
        },
      }),
    ).toThrow(/사진을 해제/);
    expect(() =>
      buildWorkflow({ ...settings, positive: 'test', loras: [{ name: 'any', model: 1, clip: 1 }] }),
    ).toThrow(/공식 템플릿/);
  });
  it('binds a required reference photo instead of silently discarding it', () => {
    const info = setup();
    info.LoadImage = { input: { required: { image: [['guide.png']] } }, output: ['IMAGE', 'MASK'] };
    info.VAEEncode = {
      input: { required: { pixels: ['IMAGE'], vae: ['VAE'] } },
      output: ['LATENT'],
    };
    const document = structuredClone(fixture.templates.image_sdxl_simple);
    const latent = document.nodes.find((n: any) => n.type === 'EmptyLatentImage');
    const checkpoint = document.nodes.find((n: any) => n.type === 'CheckpointLoaderSimple');
    // Keep width and height controls on the image scaling stage, as real edit templates do.
    info.ScalePhoto = {
      input: {
        required: {
          image: ['IMAGE'],
          width: ['INT', { default: 1024, step: 8 }],
          height: ['INT', { default: 1024, step: 8 }],
        },
      },
      output: ['IMAGE'],
    };
    latent.type = 'VAEEncode';
    latent.widgets_values = [];
    latent.inputs = [
      { name: 'pixels', type: 'IMAGE', link: 901 },
      { name: 'vae', type: 'VAE', link: 902 },
    ];
    document.nodes.push(
      { id: 999, type: 'LoadImage', widgets_values: ['guide.png'], inputs: [] },
      {
        id: 998,
        type: 'ScalePhoto',
        widgets_values: [1024, 1024],
        inputs: [{ name: 'image', type: 'IMAGE', link: 903 }],
      },
    );
    document.links.push(
      [901, 998, 0, latent.id, 0, 'IMAGE'],
      [902, checkpoint.id, 2, latent.id, 1, 'VAE'],
      [903, 999, 0, 998, 0, 'IMAGE'],
    );
    const name = info.CheckpointLoaderSimple.input.required.ckpt_name[0][0];
    const p = prepareAutomaticProfile(
      document,
      { name: 'photo_example', mediaType: 'image' },
      { name, loader: 'CheckpointLoaderSimple', field: 'ckpt_name', baseModel: 'Photo' },
      info,
      revision,
    ) as unknown as AutomaticProfile;
    expect(p.requiresPhoto).toBe(true);
    registerAutomaticProfiles([p]);
    const settings = selectModel(
      defaults,
      catalog(info).find((e) => e.name === name)!,
      info,
    );
    expect(() => buildWorkflow({ ...settings, positive: 'a lake' })).toThrow(/참조 사진/);
    const graph = buildWorkflow({
      ...settings,
      positive: 'a lake',
      editSource: { filename: 'my.png', subfolder: 'uploads', type: 'input' },
    });
    expect(Object.values(graph).find((n) => n.class_type === 'LoadImage')?.inputs.image).toBe(
      'uploads/my.png [input]',
    );
  });
  it('registers a video profile without an audio VAE and applies its frame grid', () => {
    const info = setup();
    info.EmptyVideoLatent = {
      input: {
        required: {
          width: ['INT', { default: 512, step: 8 }],
          height: ['INT', { default: 512, step: 8 }],
          length: ['INT', { default: 25, min: 1, max: 200, step: 4 }],
          batch_size: ['INT', { default: 1 }],
        },
      },
      output: ['LATENT'],
    };
    info.CreateVideo = {
      input: { required: { images: ['IMAGE'], fps: ['FLOAT', { default: 24, min: 1, max: 60 }] } },
      output: ['VIDEO'],
    };
    info.SaveVideo = {
      input: {
        required: {
          video: ['VIDEO'],
          filename_prefix: ['STRING', { default: 'auto' }],
          format: [['mp4']],
          codec: [['h264']],
        },
      },
      output: [],
    };
    const document = structuredClone(fixture.templates.image_sdxl_simple);
    const latent = document.nodes.find((n: any) => n.type === 'EmptyLatentImage');
    latent.type = 'EmptyVideoLatent';
    latent.widgets_values = [512, 512, 25, 1];
    const saver = document.nodes.find((n: any) => n.type === 'SaveImage');
    const imageLink = saver.inputs.find((p: any) => p.name === 'images').link;
    const link = document.links.find((l: any[]) => l[0] === imageLink);
    link[3] = 998;
    saver.type = 'SaveVideo';
    saver.widgets_values = ['auto', 'mp4', 'h264'];
    saver.inputs = [{ name: 'video', type: 'VIDEO', link: 901 }];
    document.nodes.push({
      id: 998,
      type: 'CreateVideo',
      widgets_values: [24],
      inputs: [{ name: 'images', type: 'IMAGE', link: imageLink }],
    });
    document.links.push([901, 998, 0, saver.id, 0, 'VIDEO']);
    const name = info.CheckpointLoaderSimple.input.required.ckpt_name[0][0];
    const p = prepareAutomaticProfile(
      document,
      { name: 'video_example', mediaType: 'video' },
      { name, loader: 'CheckpointLoaderSimple', field: 'ckpt_name', baseModel: 'Video' },
      info,
      revision,
    ) as unknown as AutomaticProfile;
    registerAutomaticProfiles([p]);
    const settings = selectModel(
      defaults,
      catalog(info).find((e) => e.name === name)!,
      info,
    );
    expect(settings.audioVae).toBe('');
    expect(() => validateSelection(settings, info)).not.toThrow();
    const graph = buildWorkflow({ ...settings, positive: 'a moving lake', seconds: 2 });
    expect(graph['18'].class_type).toBe('SaveVideo');
    expect(
      Object.values(graph).find((n) => n.class_type === 'EmptyVideoLatent')?.inputs.length,
    ).toBe(49);
    expect(() => validateTemplateGraph(graph, info)).not.toThrow();
  });
  it('prefers exact architecture labels and excludes cloud API templates', () => {
    expect(
      installedModels({
        UNETLoader: {
          input: {
            required: {
              unet_name: [
                [
                  'flux1-dev.safetensors',
                  'flux3-example.safetensors',
                  'minimax_h3_fl2va.safetensors',
                  'minimax_h3_image.safetensors',
                ],
              ],
            },
          },
          output: ['MODEL'],
        },
      }).map((m) => m.name),
    ).toEqual(['flux3-example.safetensors', 'minimax_h3_image.safetensors']);
    const index = [
      {
        templates: [
          template,
          { ...template, name: 'generic', models: ['Z-Image'] },
          { ...template, name: 'api_paid', openSource: false },
        ],
      },
    ];
    expect(matchingTemplates(index, zModel).map((t: any) => t.name)).toEqual([template.name]);
    const broad = [
      {
        templates: [
          { ...template, name: 'flux1', models: ['FLUX'] },
          { ...template, name: 'flux2', models: ['FLUX', 'FLUX.2 Klein'] },
          { ...template, name: 'sdxl', models: ['SDXL', 'Stability'] },
        ],
      },
    ];
    expect(
      matchingTemplates(broad, {
        name: 'flux-2-klein-4b.safetensors',
        baseModel: 'FLUX.2 Klein',
      }).map((t: any) => t.name),
    ).toEqual(['flux2']);
    expect(
      matchingTemplates(broad, { name: 'renamed.safetensors', baseModel: 'SDXL 1.0' }).map(
        (t: any) => t.name,
      ),
    ).toEqual(['sdxl']);
    expect(
      matchingTemplates(broad, { name: 'unidentified.safetensors', baseModel: 'Stability' }),
    ).toEqual([]);
  });
});

describe('automatic discovery service', () => {
  it('coalesces scans, persists definitions, and reuses them offline after restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'comfymui-profiles-'));
    try {
      const info = setup();
      // Only the newly installed model is scanned in this fixture.
      info.UNETLoader.input.required.unet_name[0] = [zModel.name];
      info.CheckpointLoaderSimple.input.required.ckpt_name[0] = [];
      const calls: string[] = [];
      const fetcher = vi.fn(async (url: string) => {
        calls.push(url);
        if (url.includes('/checkpoints/list'))
          return new Response(
            JSON.stringify({
              items: [{ file_name: 'z_image_turbo_bf16.safetensors', base_model: 'Z-Image-Turbo' }],
              total_pages: 1,
            }),
          );
        if (url.endsWith('/commits/main')) return new Response(JSON.stringify({ sha: revision }));
        if (url.endsWith('/index.json'))
          return new Response(JSON.stringify([{ templates: [template] }]));
        if (url.endsWith('/image_z_image_turbo.json'))
          return new Response(JSON.stringify(fixture.templates.image_z_image_turbo));
        throw new Error('unexpected URL');
      });
      const service = automaticProfileService('http://fixture', {
        fetcher: fetcher as typeof fetch,
        cacheDir: dir,
      });
      service.observe(info);
      service.observe(info);
      const status = await service.refresh();
      expect(status.profiles).toHaveLength(1);
      expect(status.pending).toEqual([]);
      expect(status.scanning).toBe(false);
      expect(calls.filter((u) => u.endsWith('/index.json'))).toHaveLength(1);
      const offline = vi.fn(async () => {
        throw new Error('offline');
      });
      const restarted = automaticProfileService('http://fixture', {
        fetcher: offline,
        cacheDir: dir,
      });
      restarted.observe(info);
      expect((await restarted.refresh()).profiles).toHaveLength(1);
      expect(offline).not.toHaveBeenCalled();
      // Removing a required installed file makes the cached profile unavailable.
      info.CLIPLoader.input.required.clip_name[0] = [];
      restarted.observe(info);
      const missing = await restarted.refresh();
      expect(missing.profiles).toEqual([]);
      expect(missing.pending).toHaveLength(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
