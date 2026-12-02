import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  buildWorkflow,
  defaults,
  migrateGenerationSettings,
  validateAgainstServer,
  type ObjectInfo,
} from '../src/domain';
import {
  catalog,
  compatibleAssets,
  inferFamily,
  selectModel,
  unrecognizedModels,
  validateSelection,
} from '../src/models';
import { h3Frames, fitH3Size, fitH3ErosTurboSize } from '../src/h3';
import { inferFamilyFromModelItem } from '../src/model-manager';
import { inferFamilyFromLoraItem } from '../src/lora-manager';

const info = JSON.parse(
  readFileSync(new URL('./fixtures/h3-object-info.json', import.meta.url), 'utf8'),
) as ObjectInfo;
const selected = (reference = false) =>
  selectModel(
    defaults,
    catalog(info).find((e) => e.name.includes(reference ? 'ref2va' : 'fl2va'))!,
    info,
  );

describe('registered MiniMax H3 generation profile', () => {
  it('discovers both installed variants and reports unregistered models without guessing a workflow', () => {
    expect(catalog(info).map((e) => e.family)).toEqual(['minimax_h3', 'minimax_h3']);
    expect(unrecognizedModels(info)).toEqual(['Future/model.safetensors']);
    expect(inferFamily('MiniMax H3/minimax_h3_image.safetensors')).toBeNull();
    expect(inferFamily('MiniMax H3/renamed.safetensors')).toBe('minimax_h3');
    const metadata = { base_model: 'MiniMax H3', folder: '', file_name: 'renamed', file_path: '' };
    expect(inferFamilyFromModelItem(metadata)).toBe('minimax_h3');
    expect(inferFamilyFromLoraItem(metadata)).toBe('minimax_h3');
  });

  it('selects the H3 encoder, separate VAEs and native sampling settings', () => {
    const s = selected();
    expect(s).toMatchObject({
      architecture: 'minimax_h3',
      width: 864,
      height: 480,
      fps: 24,
      seconds: 5,
      cfg: 1,
      steps: 20,
      sampler: 'res_multistep',
    });
    expect(s.clip1).toContain('qwen3vl_32b_minimax_h3');
    expect(s.vae).toContain('video_vae');
    expect(s.audioVae).toContain('audio_vae');
    expect(compatibleAssets(info, 'vae', 'minimax_h3')).not.toContain(s.audioVae);
    expect(() => validateSelection(s, info)).not.toThrow();
    expect(() => validateSelection({ ...s, audioVae: s.vae }, info)).toThrow('VAE');
  });

  it('applies the Eros Max Turbo profile on a model change and fits a legacy Turbo canvas', () => {
    const ref = catalog(info).find((entry) => entry.name.includes('ref2va'))!;
    const name = 'MiniMax H3/10Eros_Max_8stepTurbo_v1.0_ref2va_w3_Micro.safetensors';
    const turbo = { ...ref, name, id: `${ref.loader}:${name}` };
    const oldSettings = { ...selected(true), width: 896, height: 1152, seconds: 10 };
    const next = selectModel(oldSettings, turbo, info);
    expect(next).toMatchObject({
      width: 864,
      height: 480,
      seconds: 5,
      steps: 8,
      sampler: 'euler',
      scheduler: 'simple',
      cfg: 1,
    });
    const migrated = selectModel(
      { ...oldSettings, model: name, modelDefaultsVersion: undefined },
      turbo,
      info,
    );
    expect(migrated).toMatchObject({ width: 672, height: 864, seconds: 10, steps: 8 });
    const graph = buildWorkflow(migrated);
    expect(graph['5'].inputs).toMatchObject({ width: 672, height: 864, length: 243 });
    expect(graph['8'].inputs).toMatchObject({ sampler_name: 'euler' });
    expect(graph['9'].inputs).toMatchObject({ steps: 8, scheduler: 'simple' });
    expect(selectModel(next, ref, info)).toMatchObject({ steps: 20, sampler: 'res_multistep' });

    const custom = {
      ...next,
      width: 896,
      height: 1152,
      steps: 6,
      sampler: 'er_sde',
      scheduler: 'sgm_uniform',
    };
    expect(selectModel(custom, turbo, info)).toEqual(custom);
    expect(migrateGenerationSettings(custom)).toEqual(custom);
    const manual = { ...custom, steps: 20, sampler: 'res_multistep', scheduler: 'simple' };
    expect(selectModel(manual, turbo, info)).toEqual(manual);
  });

  it('keeps standard Eros Max Turbo sizes within the pixel budget after rounding', () => {
    expect(fitH3ErosTurboSize(1344, 768)).toEqual({ width: 1024, height: 576 });
    expect(fitH3ErosTurboSize(768, 1344)).toEqual({ width: 576, height: 1024 });
    const fitted = fitH3ErosTurboSize(960, 1200);
    expect(fitted.width * fitted.height).toBeLessThanOrEqual(768 * 768);
    expect(fitted.width % 32).toBe(0);
    expect(fitted.height % 32).toBe(0);
  });

  it.each([false, true])(
    'builds schema-valid native text and optional photo graphs (reference=%s)',
    (reference) => {
      const s = { ...selected(reference), positive: 'A quiet harbor at dawn.' };
      const text = buildWorkflow(s);
      expect(text['5'].class_type).toBe(
        reference ? 'MiniMaxH3ReferenceToVideo' : 'MiniMaxH3ImageToVideo',
      );
      expect(text['5'].inputs.length).toBe(124);
      expect(text['13'].class_type).toBe('SamplerCustomAdvanced');
      expect(text['7'].class_type).toBe('BasicGuider');
      expect(text['15'].inputs.samples).toEqual(text['16'].inputs.samples);
      expect(text['19']).toBeUndefined();
      expect(() => validateAgainstServer(text, info)).not.toThrow();
      const image = buildWorkflow({
        ...s,
        firstFrame: {
          base: '/comfy',
          image: { filename: 'photo.png', subfolder: 'assist', type: 'input' },
        },
      });
      expect(image['5'].inputs[reference ? 'ref_images.ref_image_0' : 'first_frame']).toEqual([
        '19',
        0,
      ]);
      expect(() => validateAgainstServer(image, info)).not.toThrow();
    },
  );

  it('keeps video saving when audio is muted and chains LoRAs into both the guider and scheduler', () => {
    const s = {
      ...selected(),
      audio: false,
      loras: [{ name: compatibleAssets(info, 'lora', 'minimax_h3')[0], model: 0.8, clip: 1 }],
    };
    const w = buildWorkflow(s);
    expect(w['16']).toBeUndefined();
    expect(w['17'].inputs.audio).toBeUndefined();
    expect(w['18'].class_type).toBe('SaveVideo');
    expect(w['7'].inputs.model).toEqual(['100', 0]);
    expect(w['9'].inputs.model).toEqual(['100', 0]);
    expect(() => buildWorkflow({ ...s, model: selected(true).model })).toThrow('LoRA');
  });

  it('aligns durations to the 17k+5 grid and rejects unsupported FPS and canvas sizes', () => {
    expect(h3Frames(5)).toBe(124);
    expect(h3Frames(15)).toBe(362);
    expect(fitH3Size(4096, 256)).toEqual({ width: 1920, height: 256 });
    const s = selected();
    expect(() => buildWorkflow({ ...s, fps: 30 })).toThrow('24 FPS');
    expect(() => buildWorkflow({ ...s, width: 720 })).toThrow('32');
    expect(() => buildWorkflow({ ...s, seconds: 16 })).toThrow('15');
  });
});
