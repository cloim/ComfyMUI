import { describe, it, expect } from 'vitest';
import {
  defaults,
  parseWorkflow,
  validateAgainstServer,
  trimJobsPreservingFavorites,
  type ObjectInfo,
} from '../src/domain';

describe('API workflows and server schema', () => {
  it('rejects editor JSON and dangling graph links', () => {
    expect(() => parseWorkflow({ nodes: [] })).toThrow();
    expect(() =>
      parseWorkflow({ '1': { class_type: 'Test', inputs: { model: ['99', 0] } } }),
    ).toThrow();
  });
  it('validates installed options, required fields and numeric ranges', () => {
    const schema: ObjectInfo = {
      Test: { input: { required: { model: [['installed']], steps: ['INT', { min: 1, max: 5 }] } } },
    };
    expect(() =>
      validateAgainstServer(
        { '1': { class_type: 'Test', inputs: { model: 'missing', steps: 10 } } },
        schema,
      ),
    ).toThrow('설치값');
    expect(() =>
      validateAgainstServer(
        { '1': { class_type: 'Test', inputs: { model: 'installed' } } },
        schema,
      ),
    ).toThrow('입력이 필요');
    expect(() =>
      validateAgainstServer({ '1': { class_type: 'Missing', inputs: {} } }, schema),
    ).toThrow('서버에 없습니다');
    expect(() =>
      validateAgainstServer(
        { '1': { class_type: 'Test', inputs: { model: 'installed', steps: 4 } } },
        schema,
      ),
    ).not.toThrow();
  });
  it('accepts a growing input sent as its items or left empty', () => {
    const schema: ObjectInfo = {
      Encode: { input: { required: { images: ['COMFY_AUTOGROW_V3', {}] } } },
    };
    expect(() =>
      validateAgainstServer({ '1': { class_type: 'Encode', inputs: {} } }, schema),
    ).not.toThrow();
    expect(() =>
      validateAgainstServer(
        { '1': { class_type: 'Encode', inputs: { 'images.image_1': ['2', 0] } } },
        schema,
      ),
    ).not.toThrow();
  });
  it('lets image loaders read a saved result from the output folder', () => {
    const schema: ObjectInfo = {
      LoadImage: { input: { required: { image: [['upload.png'], { image_upload: true }] } } },
      LoadImageCustom: { input: { required: { image: [['upload.png'], { image_upload: true }] } } },
    };
    for (const class_type of ['LoadImage', 'LoadImageCustom'])
      expect(() =>
        validateAgainstServer(
          { '1': { class_type, inputs: { image: 'ComfyMUI_00001_.png [output]' } } },
          schema,
        ),
      ).not.toThrow();
    expect(() =>
      validateAgainstServer(
        { '1': { class_type: 'LoadImageCustom', inputs: { image: 'missing.png' } } },
        schema,
      ),
    ).toThrow('설치값');
  });
});
describe('stored jobs', () => {
  it('protects favorite jobs during job trimming when limit is reached', () => {
    const jobs = Array.from({ length: 10 }, (_, i) => ({
      id: `job-${i}`,
      createdAt: i * 1000,
      base: 'http://localhost:8188',
      status: 'complete' as const,
      progress: 100,
      images: [],
      settings: defaults,
      favorite: i === 0 || i === 2, // 가장 오래된 0번과 2번이 즐겨찾기
    }));

    // limit을 5개로 줄였을 때
    const trimmed = trimJobsPreservingFavorites(jobs, 5);
    expect(trimmed.length).toBe(5);
    // 즐겨찾기 2건은 반드시 보존되어야 함
    expect(trimmed.some((j) => j.id === 'job-0')).toBe(true);
    expect(trimmed.some((j) => j.id === 'job-2')).toBe(true);
  });
});
