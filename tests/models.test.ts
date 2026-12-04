import { describe, it, expect } from 'vitest';
import type { ObjectInfo } from '../src/domain';
import {
  assetFamily,
  comboOptions,
  families,
  familyFolder,
  inferFamily,
  isVideoFamily,
  withFamilyFolders,
} from '../src/models';

describe('model families', () => {
  it('classifies the supported image and video families by file name', () => {
    expect(families.filter((f) => !f.video).map((f) => f.id)).toEqual([
      'flux',
      'krea2',
      'moss',
      'qwen21',
    ]);
    expect(families.filter((f) => f.video).map((f) => f.id)).toEqual(['ltx2', 'minimax_h3']);
    expect(inferFamily('Flux1.D\\krea\\flux1-krea.safetensors')).toBe('flux');
    expect(inferFamily('flux2-klein.gguf')).toBeNull();
    expect(inferFamily('qwen_image_2.1_int8.safetensors')).toBe('qwen21');
    expect(inferFamily('Krea2/krea2-turbo.safetensors')).toBe('krea2');
    expect(inferFamily('LTX 2.5/ltx-2.3-22b-distilled.safetensors')).toBe('ltx2');
    expect(inferFamily('minimax_h3_image.safetensors')).toBeNull();
    expect(isVideoFamily('ltx2')).toBe(true);
    expect(isVideoFamily('flux')).toBe(false);
  });
  it('prefers a manual classification over the file name', () => {
    expect(assetFamily('lora', 'unknown.safetensors')).toBeNull();
    expect(assetFamily('lora', 'unknown.safetensors', { 'lora:unknown.safetensors': 'moss' })).toBe(
      'moss',
    );
    expect(assetFamily('model', 'Flux1.D/model.safetensors', { 'lora:other': 'krea2' })).toBe(
      'flux',
    );
  });
  it('keeps the folder spelling the server already uses', () => {
    expect(familyFolder('qwen21')).toBe('Qwen 2.1');
    expect(familyFolder('qwen21', ['qwen21'])).toBe('qwen21');
    expect(familyFolder('ltx2', ['LTX 2.5/old'])).toBe('LTX 2.5');
    expect(withFamilyFolders(['flux1.d', 'custom'])).toEqual([
      'flux1.d',
      'custom',
      'Krea2',
      'MOSS',
      'Qwen 2.1',
      'LTX 2.5',
      'MiniMax H3',
    ]);
  });
  it('reads legacy and modern COMBO options', () => {
    const info: ObjectInfo = {
      UNETLoader: { input: { required: { unet_name: [['a.safetensors', 'b.safetensors']] } } },
      GGUFLoaderKJ: {
        input: { required: { model_name: ['COMBO', { options: ['a.gguf', 'b.gguf'] }] } },
      },
    };
    expect(comboOptions(info, 'UNETLoader', 'unet_name')).toHaveLength(2);
    expect(comboOptions(info, 'GGUFLoaderKJ', 'model_name')).toEqual(['a.gguf', 'b.gguf']);
    expect(comboOptions(info, 'Missing', 'model_name')).toEqual([]);
  });
});
