import { describe, expect, it } from 'vitest';
import {
  baseModelFolder,
  cleanFolderName,
  identifierFolders,
  planOrganize,
  rootOf,
} from '../src/base-model-folders';

const folders = ['Flux1.D', 'Flux1.D/Celeb', 'Krea2', 'MiniMax H3', 'MiniMaxH3', 'Qwen 2.1'];

describe('baseModelFolder', () => {
  it('maps supported families to their folder', () => {
    expect(baseModelFolder('Flux.1 D', '', folders)).toBe('Flux1.D');
    expect(baseModelFolder('Flux1.D', '', folders)).toBe('Flux1.D');
    expect(baseModelFolder('Krea 2 Turbo', '', folders)).toBe('Krea2');
    expect(baseModelFolder('LTXV 2.5', '', folders)).toBe('LTX 2.5');
    expect(baseModelFolder('MOSS Image', '', folders)).toBe('MOSS');
    expect(baseModelFolder('Qwen 2.1', '', folders)).toBe('Qwen 2.1');
  });

  it('uses the base model name for other bases and keeps existing spelling', () => {
    expect(baseModelFolder('MiniMax H3', '', folders)).toBe('MiniMax H3');
    expect(baseModelFolder('minimax-h3', '', folders)).toBe('MiniMax H3');
    expect(baseModelFolder('SDXL 1.0', '', folders)).toBe('SDXL 1.0');
    expect(baseModelFolder('Flux.2 Klein 9B', '', folders)).toBe('Flux.2 Klein 9B');
  });

  it('falls back to the file name and otherwise reports unknown', () => {
    expect(baseModelFolder('Other', 'krea2_turbo.safetensors', folders)).toBe('Krea2');
    expect(baseModelFolder('', 'mystery.safetensors', folders)).toBeNull();
    expect(baseModelFolder('Unknown', 'mystery.safetensors', folders)).toBeNull();
  });
});

describe('folder helpers', () => {
  it('lists top folders once', () => {
    expect(identifierFolders(folders)).toEqual([
      'Flux1.D',
      'Krea2',
      'MiniMax H3',
      'MiniMaxH3',
      'Qwen 2.1',
    ]);
  });

  it('cleans unsafe characters', () => {
    expect(cleanFolderName(' SD 1.5 / LCM: v2 ')).toBe('SD 1.5 LCM v2');
  });

  it('finds the longest root', () => {
    expect(rootOf('/a/loras/Flux1.D/x.safetensors', ['/a', '/a/loras'])).toBe('/a/loras');
    expect(rootOf('/b/x.safetensors', ['/a'])).toBeNull();
  });
});

describe('planOrganize', () => {
  const roots = ['/data/loras', '/host/loras'];
  const item = (file_path: string, base_model: string) => ({
    file_path,
    file_name: file_path
      .split('/')
      .pop()!
      .replace(/\.[^.]+$/, ''),
    base_model,
  });

  it('moves files outside their identifier folder, including sub-folders', () => {
    const plan = planOrganize(
      [
        item('/data/loras/Flux1.D/ok.safetensors', 'Flux.1 D'),
        item('/data/loras/Flux1.D/Celeb/a.safetensors', 'Flux.1 D'),
        item('/host/loras/b.safetensors', 'Krea 2'),
        item('/data/loras/Krea2/c.safetensors', 'Flux.1 D'),
        item('/data/loras/d.safetensors', ''),
      ],
      roots,
      folders,
    );
    expect(plan.map((m) => [m.item.file_name, m.root, m.from, m.identifier])).toEqual([
      ['a', '/data/loras', 'Flux1.D/Celeb', 'Flux1.D'],
      ['b', '/host/loras', '', 'Krea2'],
      ['c', '/data/loras', 'Krea2', 'Flux1.D'],
      ['d', '/data/loras', '', null],
    ]);
  });
});
