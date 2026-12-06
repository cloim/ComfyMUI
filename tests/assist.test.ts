import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assistEncoder,
  textEncoders,
  assistInstruction,
  buildAssistWorkflow,
  cleanAssistText,
  keepsExplicitExclusions,
  runAssist,
} from '../src/assist';
import type { ObjectInfo } from '../src/domain';

const clips = (names: string[]): ObjectInfo => ({
  CLIPLoader: { input: { required: { clip_name: [names] } } },
  TextGenerate: { input: { required: {} } },
  PreviewAny: { input: { required: {} } },
});

describe('prompt helper encoder', () => {
  it('prefers the fast 4B Qwen3-VL and falls back to 8B', () => {
    expect(
      assistEncoder(
        clips(['qwen3vl_8b_int8_convrot.safetensors', 'Qwen/qwen3vl_4b_fp8_scaled.safetensors']),
      ),
    ).toEqual({ clip: 'Qwen/qwen3vl_4b_fp8_scaled.safetensors', type: 'krea2' });
    expect(assistEncoder(clips(['qwen3vl_8b_int8_convrot.safetensors']))).toEqual({
      clip: 'qwen3vl_8b_int8_convrot.safetensors',
      type: 'qwen_image',
    });
  });
  it('lists the encoders that can write and keeps the chosen one', () => {
    const info = clips([
      'Qwen/qwen3vl_4b_fp8_scaled.safetensors',
      'qwen3.5_9b_w4a8_gptq.safetensors',
      'LTX 2.5/gemma4-12b-with-proj-ltx-2.5.safetensors',
      'qwen3vl_8b_int8_convrot.safetensors',
    ]);
    expect(textEncoders(info).map((e) => e.label)).toEqual([
      'Qwen3-VL 4B',
      'Qwen3-VL 8B',
      'Qwen3.5',
    ]);
    expect(assistEncoder(info, 'qwen3.5_9b_w4a8_gptq.safetensors')).toEqual({
      clip: 'qwen3.5_9b_w4a8_gptq.safetensors',
      type: 'stable_diffusion',
    });
    // A chosen encoder that is no longer installed falls back to automatic.
    expect(assistEncoder(info, 'removed.safetensors')?.clip).toBe(
      'Qwen/qwen3vl_4b_fp8_scaled.safetensors',
    );
  });
  it('needs a text encoder that can write and the text nodes', () => {
    // The LTX Gemma encoder cannot generate text, and T5 is not a language model.
    expect(
      assistEncoder(clips(['gemma4-12b-with-proj-ltx-2.5.safetensors', 't5xxl.safetensors'])),
    ).toBeNull();
    const { TextGenerate: _, ...old } = clips(['qwen3vl_4b_fp8_scaled.safetensors']);
    expect(assistEncoder(old)).toBeNull();
    expect(assistEncoder(null)).toBeNull();
  });
});

describe('prompt helper instructions', () => {
  it('writes an image prompt that fits the workflow model and keeps Latin words', () => {
    const text = assistInstruction({
      mode: 'write',
      idea: '비 오는 밤 네온 omz',
      model: 'Krea2/krea2.safetensors',
      loras: [{ name: 'omz.safetensors', model: 1, clip: 0 }],
    });
    expect(text).toContain('Request: 비 오는 밤 네온 omz');
    expect(text).toContain('text-to-image');
    expect(text).toContain('Latin letters exactly');
    expect(text).toContain('"model":"Krea2/krea2.safetensors"');
    expect(text).toContain('omz.safetensors');
    expect(assistInstruction({ mode: 'write', idea: 'x' })).not.toContain('Target model');
  });
  it('writes a motion prompt for a video workflow', () => {
    expect(assistInstruction({ mode: 'write', idea: '고양이', video: true })).toContain(
      'text-to-video',
    );
    expect(assistInstruction({ mode: 'write', idea: '고양이' })).not.toContain('text-to-video');
  });
  it('describes the photo for each photo mode', () => {
    const edit = assistInstruction({ mode: 'edit', idea: '금발로' });
    expect(edit).toContain('image-editing model');
    expect(edit).toContain('stay the same');
    expect(edit).toContain('\nRequested change: 금발로');
    const motion = assistInstruction({ mode: 'motion', idea: '' });
    expect(motion).toContain('first frame of a video');
    expect(motion).toContain('natural, subtle motion');
    expect(assistInstruction({ mode: 'motion', idea: '', reference: true })).toContain(
      '<Picture 1>',
    );
    expect(assistInstruction({ mode: 'reference', idea: '이 옷을 입은 사람' })).toContain(
      'reference for a new image',
    );
    const multiRef = assistInstruction({
      mode: 'reference',
      idea: '이미지1의 인물을 이미지2의 인물로 변경',
      referenceCount: 2,
    });
    expect(multiRef).toContain('2 reference images');
    expect(multiRef).toContain('"image 1" and "image 2"');
    expect(assistInstruction({ mode: 'remake', idea: '밤으로' })).toContain(
      'Requested change: 밤으로',
    );
  });
});

describe('prompt helper output', () => {
  it('checks for omitted explicit prohibitions before accepting a converted draft', () => {
    const idea = '주전자 색만 파란색으로 바꾸세요. 위치는 유지하고 글자를 추가하지 마세요.';
    const partial = 'Change only the kettle color to blue. Keep the position unchanged.';
    expect(keepsExplicitExclusions(idea, partial)).toBe(false);
    expect(
      keepsExplicitExclusions(idea, 'No camera movement. Add the text in the background.'),
    ).toBe(false);
    expect(keepsExplicitExclusions(idea, partial + ' Do not add text.')).toBe(true);
    expect(keepsExplicitExclusions('배는 넣지 마세요', 'A quiet harbor.')).toBe(false);
    expect(keepsExplicitExclusions('배는 넣지 마세요', 'A quiet harbor without boats.')).toBe(true);
    expect(keepsExplicitExclusions('배경을 바꾸지 마세요', 'Keep the background unchanged.')).toBe(
      true,
    );
    expect(keepsExplicitExclusions('한적한 항구', 'A quiet harbor.')).toBe(true);
  });
  it('strips labels, quotes, thinking and line breaks', () => {
    expect(cleanAssistText('<think>hmm</think>\n"Prompt: A cat\nsits."')).toBe('A cat sits.');
    expect(cleanAssistText('**Instruction:** Change the hair.')).toBe('Change the hair.');
  });
  it('builds a text generation graph that can look at a photo', () => {
    const encoder = { clip: 'qwen3vl_4b.safetensors', type: 'krea2' };
    const w = buildAssistWorkflow(
      encoder,
      'do it',
      'edit',
      {
        filename: 'a.png',
        subfolder: 'assist',
        type: 'input',
      },
      5,
    );
    expect(w['1']).toBeUndefined();
    expect(w['2'].inputs.image).toBe('assist/a.png [input]');
    expect(w['3'].class_type).toBe('ComfyMUIGPUTextGenerate');
    expect(w['3'].inputs).toMatchObject({
      clip_name: 'qwen3vl_4b.safetensors',
      type: 'krea2',
      prompt: 'do it',
      image: ['2', 0],
      max_length: 160,
      'sampling_mode.temperature': 0.3,
      'sampling_mode.seed': 5,
    });
    expect(w['4']).toEqual({ class_type: 'PreviewAny', inputs: { source: ['3', 0] } });
    const text = buildAssistWorkflow(encoder, 'x', 'write');
    expect(text['2']).toBeUndefined();
    expect(text['3'].inputs.image).toBeUndefined();
    expect(text['3'].inputs['sampling_mode.temperature']).toBe(0.7);
  });
});

describe('running the prompt helper', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('queues ahead with its own client and returns the cleaned text', async () => {
    vi.useFakeTimers();
    const calls: { url: string; body?: any }[] = [];
    let polls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        if (url.endsWith('/prompt')) return Response.json({ prompt_id: 'x' });
        const id = calls[0].body.prompt_id;
        if (++polls < 2) return Response.json({});
        return Response.json({
          [id]: { status: { completed: true }, outputs: { 4: { text: ['"A quiet harbor."'] } } },
        });
      }),
    );
    const done = runAssist('/comfy', { '1': { class_type: 'X', inputs: {} } });
    await vi.advanceTimersByTimeAsync(2000);
    expect(await done).toBe('A quiet harbor.');
    expect(calls[0].body.front).toBe(true);
    expect(calls[0].body.client_id).toMatch(/^comfymui-assist-/);
    vi.useRealTimers();
  });
  it('reports the ComfyUI error', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith('/prompt')) return Response.json({});
        const id = JSON.parse(String((fetch as any).mock.calls[0][1].body)).prompt_id;
        return Response.json({
          [id]: {
            status: {
              status_str: 'error',
              messages: [['execution_error', { exception_message: 'out of memory' }]],
            },
          },
        });
      }),
    );
    const done = runAssist('/comfy', {}).catch((e) => e.message);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await done).toBe('프롬프트를 쓰지 못했어요: out of memory');
    vi.useRealTimers();
  });

  it('resumes an existing promptId from history without re-submitting', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(url);
        return Response.json({
          'saved-id': {
            status: { completed: true },
            outputs: { 4: { text: ['Resumed English prompt.'] } },
          },
        });
      }),
    );
    const text = await runAssist('/comfy', {}, { promptId: 'saved-id' });
    expect(text).toBe('Resumed English prompt.');
    expect(urls).toEqual(['/comfy/history/saved-id']);
  });

  it('cancels the server prompt on explicit abort', async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push(`${init?.method || 'GET'} ${url}`);
        if (url.endsWith('/prompt')) return Response.json({ prompt_id: 'x' });
        if (url.endsWith('/cancel')) return Response.json({ cancelled: true });
        return Response.json({});
      }),
    );
    const controller = new AbortController();
    const submittedIds: string[] = [];
    const pending = runAssist(
      '/comfy',
      {},
      {
        signal: controller.signal,
        onSubmitted: (id) => submittedIds.push(id),
      },
    ).catch((e) => e.name);
    await vi.advanceTimersByTimeAsync(100);
    expect(submittedIds).toHaveLength(1);
    controller.abort();
    await vi.advanceTimersByTimeAsync(100);
    expect(await pending).toBe('AbortError');
    expect(calls.some((c) => c.includes('/cancel'))).toBe(true);
    vi.useRealTimers();
  });
});
