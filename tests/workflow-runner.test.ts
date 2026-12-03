import { describe, expect, it } from 'vitest';
import type { ObjectInfo } from '../src/domain';
import type { CompiledWorkflow, WidgetSource } from '../src/workflow-runner';
import {
  addLoras,
  arrangeFields,
  compileWorkflow,
  fieldChoices,
  fieldLabel,
  fieldRole,
  notInstalled,
  promptContext,
  reorderFields,
  runOverrides,
  suggestFields,
  switchGroups,
} from '../src/workflow-runner';

const info = {
  CheckpointLoaderSimple: {
    input: { required: { ckpt_name: [['model.safetensors', 'other.safetensors'], {}] } },
    output: ['MODEL', 'CLIP', 'VAE'],
  },
  CLIPTextEncode: {
    input: { required: { text: ['STRING', { multiline: true }], clip: ['CLIP', {}] } },
    output: ['CONDITIONING'],
  },
  EmptyLatentImage: {
    input: {
      required: {
        width: ['INT', { default: 1024, min: 16, max: 8192 }],
        height: ['INT', { default: 1024, min: 16, max: 8192 }],
        batch_size: ['INT', { default: 1, min: 1, max: 64 }],
      },
    },
    output: ['LATENT'],
  },
  KSampler: {
    input: {
      required: {
        model: ['MODEL', {}],
        seed: ['INT', { min: 0, max: 2 ** 53, control_after_generate: true }],
        steps: ['INT', { default: 20, min: 1, max: 100 }],
        cfg: ['FLOAT', { default: 8, min: 0, max: 30 }],
        positive: ['CONDITIONING', {}],
        negative: ['CONDITIONING', {}],
        latent_image: ['LATENT', {}],
      },
    },
    output: ['LATENT'],
  },
  VAEDecode: {
    input: { required: { samples: ['LATENT', {}], vae: ['VAE', {}] } },
    output: ['IMAGE'],
  },
  ImageInvert: { input: { required: { image: ['IMAGE', {}] } }, output: ['IMAGE'] },
  LoadImage: {
    input: { required: { image: [['a.png', 'b.png'], { image_upload: true }] } },
    output: ['IMAGE', 'MASK'],
  },
  SaveImage: {
    input: {
      required: { images: ['IMAGE', {}], filename_prefix: ['STRING', { default: 'ComfyUI' }] },
    },
    output: [],
    output_node: true,
  },
  TextGenerate: {
    input: {
      required: {
        prompt: ['STRING', { multiline: true }],
        mode: [
          'COMFY_DYNAMICCOMBO_V3',
          {
            options: [
              { key: 'on', inputs: { required: { temperature: ['FLOAT', { default: 0.7 }] } } },
              { key: 'off', inputs: { required: {} } },
            ],
          },
        ],
      },
      optional: { thinking: ['BOOLEAN', { default: false }] },
    },
    output: ['STRING'],
  },
  PreviewAny: { input: { required: { source: ['*', {}] } }, output: [], output_node: true },
  SaveVideo: {
    input: {
      required: {
        video: ['IMAGE', {}],
        filename_prefix: ['STRING', {}],
        format: [
          'COMFY_DYNAMICCOMBO_V3',
          {
            options: [
              {
                key: 'auto',
                inputs: {
                  required: {
                    codec: [
                      'COMFY_DYNAMICCOMBO_V3',
                      { options: [{ key: 'auto', inputs: { required: {} } }] },
                    ],
                  },
                },
              },
            ],
          },
        ],
      },
      optional: { codec: ['COMFY_DYNAMICCOMBO_V3', { hidden: true, options: [] }] },
    },
    output: [],
    output_node: true,
  },
} as unknown as ObjectInfo;

// Link rows are [id, origin, origin slot, target, target slot, type].
const textToImage = () => ({
  nodes: [
    { id: 1, type: 'CheckpointLoaderSimple', widgets_values: ['model.safetensors'] },
    {
      id: 2,
      type: 'CLIPTextEncode',
      title: 'Positive',
      inputs: [{ name: 'clip', link: 1 }],
      widgets_values: ['a cat'],
    },
    {
      id: 3,
      type: 'CLIPTextEncode',
      inputs: [{ name: 'clip', link: 2 }],
      widgets_values: ['blurry'],
    },
    { id: 4, type: 'EmptyLatentImage', widgets_values: [768, 512, 1] },
    {
      id: 5,
      type: 'KSampler',
      inputs: [
        { name: 'model', link: 3 },
        { name: 'positive', link: 4 },
        { name: 'negative', link: 5 },
        { name: 'latent_image', link: 6 },
        { name: 'steps', link: 12, widget: { name: 'steps' } },
      ],
      widgets_values: [42, 'randomize', 20, 7],
    },
    {
      id: 6,
      type: 'VAEDecode',
      inputs: [
        { name: 'samples', link: 7 },
        { name: 'vae', link: 8 },
      ],
    },
    { id: 7, type: 'Reroute', inputs: [{ name: '', link: 9 }], outputs: [{ type: 'IMAGE' }] },
    {
      id: 8,
      type: 'ImageInvert',
      mode: 4,
      inputs: [{ name: 'image', type: 'IMAGE', link: 10 }],
      outputs: [{ type: 'IMAGE' }],
    },
    { id: 9, type: 'SaveImage', inputs: [{ name: 'images', link: 11 }], widgets_values: ['out'] },
    { id: 10, type: 'PrimitiveNode', title: 'Steps', widgets_values: [12, 'fixed'] },
    { id: 11, type: 'Note', widgets_values: ['just a note'] },
    { id: 12, type: 'SaveImage', mode: 2, widgets_values: ['muted'] },
  ],
  links: [
    [1, 1, 1, 2, 0, 'CLIP'],
    [2, 1, 1, 3, 0, 'CLIP'],
    [3, 1, 0, 5, 0, 'MODEL'],
    [4, 2, 0, 5, 1, 'CONDITIONING'],
    [5, 3, 0, 5, 2, 'CONDITIONING'],
    [6, 4, 0, 5, 3, 'LATENT'],
    [7, 5, 0, 6, 0, 'LATENT'],
    [8, 1, 2, 6, 1, 'VAE'],
    [9, 6, 0, 7, 0, 'IMAGE'],
    [10, 7, 0, 8, 0, 'IMAGE'],
    [11, 8, 0, 9, 0, 'IMAGE'],
    [12, 10, 0, 5, 4, 'INT'],
  ],
});

describe('compileWorkflow', () => {
  it('converts an editor graph into the API prompt', () => {
    const { graph, media } = compileWorkflow(textToImage(), info);
    expect(media).toBe('image');
    // Bypassed and reroute nodes are skipped, notes and muted outputs never run.
    expect(Object.keys(graph).sort()).toEqual(['1', '2', '3', '4', '5', '6', '9']);
    expect(graph['9'].inputs).toEqual({ images: ['6', 0], filename_prefix: 'out' });
    expect(graph['5'].inputs).toMatchObject({
      model: ['1', 0],
      seed: 42,
      steps: 12,
      cfg: 7,
      positive: ['2', 0],
      negative: ['3', 0],
      latent_image: ['4', 0],
    });
    expect(graph['2']._meta?.title).toBe('Positive');
  });

  it('suggests prompts, size and seed and fills in entered values', () => {
    const compiled = compileWorkflow(textToImage(), info);
    const fields = suggestFields(compiled);
    expect(fields).toEqual(['2#text', '3#text', '4#width', '4#height', '5#seed']);
    const roles = fields.map((id) =>
      fieldRole(
        compiled.sources.find((s) => s.id === id)!,
        compiled.graph,
      ),
    );
    expect(roles).toEqual(['prompt', 'negative', 'size', 'size', 'seed']);
    const seed = compiled.sources.find((s) => s.id === '5#seed')!;
    expect(seed.control).toBe('randomize');
    expect(
      fieldLabel(
        compiled.sources.find((s) => s.id === '2#text')!,
        'prompt',
      ),
    ).toBe('Positive');

    const steps = compiled.sources.find((s) => s.id === '10#value')!;
    expect(steps).toMatchObject({ value: 12, control: 'fixed', targets: ['5'] });
    const { graph } = compileWorkflow(textToImage(), info, {
      '2#text': 'a dog',
      '10#value': 30,
      '5#seed': 7,
    });
    expect(graph['2'].inputs.text).toBe('a dog');
    expect(graph['5'].inputs).toMatchObject({ steps: 30, seed: 7 });
  });

  it('draws a new seed only for seeds left on randomize', () => {
    const { sources } = compileWorkflow(textToImage(), info);
    const fields = ['5#seed'];
    expect(runOverrides(sources, fields, {}, {}, () => 99)).toEqual({ '5#seed': 99 });
    expect(runOverrides(sources, fields, { '5#seed': 5 }, { '5#seed': false }, () => 99)).toEqual({
      '5#seed': 5,
    });
    // A hidden seed still follows the workflow's randomize setting.
    expect(runOverrides(sources, [], {}, {}, () => 99)).toEqual({ '5#seed': 99 });
  });

  it('runs subgraphs with promoted widgets and Set/Get nodes', () => {
    const document = {
      nodes: [
        { id: 1, type: 'LoadImage', widgets_values: ['a.png', 'image'] },
        { id: 2, type: 'SetNode', inputs: [{ name: 'IMAGE', link: 1 }], widgets_values: ['pic'] },
        { id: 3, type: 'GetNode', widgets_values: ['pic'], outputs: [{ type: 'IMAGE' }] },
        {
          id: 30,
          type: 'sub-1',
          // Values follow the widget-typed subgraph inputs, not the instance slots.
          inputs: [{ name: 'image', link: 2 }],
          widgets_values: ['describe it', true],
        },
        { id: 31, type: 'SaveImage', inputs: [{ name: 'images', link: 3 }], widgets_values: ['x'] },
      ],
      links: [
        [1, 1, 0, 2, 0, 'IMAGE'],
        [2, 3, 0, 30, 0, 'IMAGE'],
        [3, 30, 0, 31, 0, 'IMAGE'],
      ],
      definitions: {
        subgraphs: [
          {
            id: 'sub-1',
            name: 'Describe',
            inputNode: { id: -10 },
            outputNode: { id: -20 },
            inputs: [
              { name: 'image', type: 'IMAGE' },
              { name: 'text', type: 'STRING', label: 'Question' },
              { name: 'think', type: 'BOOLEAN' },
            ],
            nodes: [
              {
                id: 5,
                type: 'TextGenerate',
                inputs: [
                  { name: 'prompt', link: 20, widget: { name: 'prompt' } },
                  { name: 'thinking', link: 21, widget: { name: 'thinking' } },
                ],
                // An earlier save: the dynamic combo's sub-value follows it in the list.
                widgets_values: ['stale', 'on', 0.5, false],
              },
              { id: 6, type: 'ImageInvert', inputs: [{ name: 'image', link: 22 }] },
              { id: 7, type: 'PreviewAny', inputs: [{ name: 'source', link: 23 }] },
            ],
            links: [
              { id: 20, origin_id: -10, origin_slot: 1, target_id: 5, target_slot: 0 },
              { id: 21, origin_id: -10, origin_slot: 2, target_id: 5, target_slot: 1 },
              { id: 22, origin_id: -10, origin_slot: 0, target_id: 6, target_slot: 0 },
              { id: 23, origin_id: 5, origin_slot: 0, target_id: 7, target_slot: 0 },
              { id: 24, origin_id: 6, origin_slot: 0, target_id: -20, target_slot: 0 },
            ],
          },
        ],
      },
    };
    const compiled = compileWorkflow(document, info);
    expect(compiled.graph['30:5'].inputs).toEqual({
      prompt: 'describe it',
      mode: 'on',
      'mode.temperature': 0.5,
      thinking: true,
    });
    expect(compiled.graph['30:6'].inputs.image).toEqual(['1', 0]);
    expect(compiled.graph['31'].inputs.images).toEqual(['30:6', 0]);
    expect(compiled.graph['30:7'].inputs.source).toEqual(['30:5', 0]);
    const promoted = compiled.sources.find((s) => s.id === '30#text')!;
    expect(promoted).toMatchObject({ promoted: true, label: 'Question', title: 'Describe' });
    expect(suggestFields(compiled)).toEqual(['30#text', '1#image', '30#think']);
    expect(compileWorkflow(document, info, { '30#text': 'new' }).graph['30:5'].inputs.prompt).toBe(
      'new',
    );
  });

  it('leaves out the branch a fixed switch turns off', () => {
    const switched = {
      ...info,
      PrimitiveBoolean: { input: { required: { value: ['BOOLEAN', {}] } }, output: ['BOOLEAN'] },
      ComfySwitchNode: {
        input: {
          required: { switch: ['BOOLEAN', {}] },
          optional: { on_false: ['*', { lazy: true }], on_true: ['*', { lazy: true }] },
        },
        output: ['*'],
      },
    } as unknown as ObjectInfo;
    const document = {
      nodes: [
        { id: 1, type: 'LoadImage', widgets_values: ['a.png'] },
        { id: 3, type: 'ImageInvert', inputs: [{ name: 'image', link: 1 }] },
        { id: 4, type: 'PrimitiveBoolean', title: 'Enable', widgets_values: [false] },
        {
          id: 5,
          type: 'ComfySwitchNode',
          inputs: [
            { name: 'on_false', link: 2 },
            { name: 'on_true', link: 3 },
            { name: 'switch', link: 4, widget: { name: 'switch' } },
          ],
          widgets_values: [false],
        },
        { id: 6, type: 'SaveImage', inputs: [{ name: 'images', link: 5 }], widgets_values: ['x'] },
      ],
      links: [
        [1, 1, 0, 3, 0, 'IMAGE'],
        [2, 1, 0, 5, 0, 'IMAGE'],
        [3, 3, 0, 5, 1, 'IMAGE'],
        [4, 4, 0, 5, 2, 'BOOLEAN'],
        [5, 5, 0, 6, 0, 'IMAGE'],
      ],
    };
    const off = compileWorkflow(document, switched);
    expect(off.graph['6'].inputs.images).toEqual(['1', 0]);
    expect(off.graph['3']).toBeUndefined();
    expect(off.graph['5']).toBeUndefined();
    expect(off.sources.map((s) => s.id)).toContain('4#value');
    const on = compileWorkflow(document, switched, { '4#value': true });
    expect(on.graph['6'].inputs.images).toEqual(['3', 0]);
  });

  it('expands dynamic sub-inputs and detects video output', () => {
    const document = {
      nodes: [
        { id: 1, type: 'LoadImage', widgets_values: ['a.png'] },
        {
          id: 2,
          type: 'SaveVideo',
          inputs: [
            { name: 'video', link: 1 },
            { name: 'filename_prefix', widget: { name: 'filename_prefix' } },
            { name: 'format', widget: { name: 'format' } },
            { name: 'codec', widget: { name: 'codec' } },
          ],
          widgets_values: ['video/test', 'auto', 'auto'],
        },
      ],
      links: [[1, 1, 0, 2, 0, 'IMAGE']],
    };
    const { graph, media } = compileWorkflow(document, info);
    expect(media).toBe('video');
    expect(graph['2'].inputs).toMatchObject({
      filename_prefix: 'video/test',
      format: 'auto',
      'format.codec': 'auto',
    });
  });

  it('reports what a workflow is missing', () => {
    const unknown = {
      nodes: [
        { id: 1, type: 'MysteryLoader', title: 'Loader' },
        { id: 2, type: 'SaveImage', inputs: [{ name: 'images', link: 1 }] },
      ],
      links: [[1, 1, 0, 2, 0, 'IMAGE']],
    };
    expect(() => compileWorkflow(unknown, info)).toThrow('Loader: 설치되지 않은 노드예요');
    expect(() =>
      compileWorkflow({ nodes: [{ id: 1, type: 'SaveImage', widgets_values: ['x'] }] }, info),
    ).toThrow('images 입력을 연결해 주세요');
    expect(() => compileWorkflow({ nodes: [] }, info)).toThrow('출력 노드');

    const compiled = compileWorkflow(textToImage(), info);
    const checkpoint = compiled.sources.find((s) => s.id === '1#ckpt_name')!;
    expect(notInstalled(checkpoint, 'model.safetensors')).toBe(false);
    expect(notInstalled(checkpoint, 'elsewhere.safetensors')).toBe(true);
  });

  it('accepts API format exports', () => {
    const api = {
      '3': { class_type: 'CLIPTextEncode', inputs: { text: 'a cat', clip: ['4', 1] } },
      '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'model.safetensors' } },
    };
    const compiled = compileWorkflow(api, info, { '3#text': 'a dog' });
    expect(compiled.graph['3'].inputs.text).toBe('a dog');
    expect(api['3'].inputs.text).toBe('a cat');
    expect(compiled.sources.map((s) => s.id)).toEqual(['3#text', '4#ckpt_name']);
  });

  it('tells the prompt writer the model, media and the photo to follow', () => {
    const text = compileWorkflow(textToImage(), info);
    expect(promptContext(text, {})).toEqual({
      model: 'model.safetensors',
      loras: [],
      video: false,
      mode: 'write',
      photo: undefined,
    });
    const edit = {
      ...text,
      graph: {
        ...text.graph,
        '8': { class_type: 'TextEncodeQwenImageEditPlus', inputs: {} },
      },
      sources: [
        ...text.sources,
        {
          id: '9#image',
          widget: 'image',
          nodeType: 'LoadImage',
          title: 'Load Image',
          value: 'a.png',
          targets: ['9'],
        },
      ],
    };
    expect(promptContext(edit, { '9#image': 'workflow/b.png' })).toMatchObject({
      mode: 'edit',
      photo: 'workflow/b.png',
    });
    expect(promptContext({ ...edit, media: 'video' }, {})).toMatchObject({
      mode: 'motion',
      video: true,
      photo: 'a.png',
    });
  });

  it('keeps the chosen order when a switch adds fields later', () => {
    const source = (id: string, value: unknown, extra = {}): WidgetSource => ({
      id,
      widget: id.split('#')[1],
      nodeType: 'sub',
      title: 'Text to Image',
      value,
      promoted: true,
      targets: ['1'],
      ...extra,
    });
    const prompt = source('30#value', 'a cat', { spec: ['STRING', { multiline: true }] });
    const seed = source('30#seed_1', 1);
    const enable = source('30#value_3', false);
    const off: CompiledWorkflow = { graph: {}, media: 'image', sources: [prompt, seed, enable] };
    const lora = source('30#lora_name_1', 'style.safetensors');
    const on: CompiledWorkflow = { ...off, sources: [prompt, seed, enable, lora] };

    expect(arrangeFields(off, {})).toEqual(['30#value', '30#seed_1', '30#value_3']);
    const order = reorderFields(off, {}, ['30#value_3', '30#value', '30#seed_1']);
    // The LoRA field appears with the switch, after the field before it in the suggestion.
    expect(arrangeFields(on, { order })).toEqual([
      '30#value_3',
      '30#lora_name_1',
      '30#value',
      '30#seed_1',
    ]);
    // Moving fields while the LoRA is on keeps it placed when it is off again.
    const next = reorderFields(on, { order }, [
      '30#value',
      '30#value_3',
      '30#lora_name_1',
      '30#seed_1',
    ]);
    expect(arrangeFields(off, { order: next })).toEqual(['30#value', '30#value_3', '30#seed_1']);
    expect(arrangeFields(on, { order: next, hidden: ['30#lora_name_1'] })).toEqual([
      '30#value',
      '30#value_3',
      '30#seed_1',
    ]);
    // A fixed list saved before hides nothing that is suggested now; the rest follow the
    // field before them in the suggestion.
    expect(arrangeFields(on, { fields: ['30#seed_1', '30#value'] })).toEqual([
      '30#seed_1',
      '30#value_3',
      '30#lora_name_1',
      '30#value',
    ]);
  });

  it('chains added LoRAs after the workflow LoRA and groups what its switch turns on', () => {
    const loraInfo = {
      ...info,
      PrimitiveBoolean: { input: { required: { value: ['BOOLEAN', {}] } }, output: ['BOOLEAN'] },
      ComfySwitchNode: {
        input: {
          required: { switch: ['BOOLEAN', {}] },
          optional: { on_false: ['*', { lazy: true }], on_true: ['*', { lazy: true }] },
        },
        output: ['*'],
      },
      LoraLoaderModelOnly: {
        input: {
          required: {
            model: ['MODEL', {}],
            lora_name: [['a.safetensors', 'b.safetensors'], {}],
            strength_model: ['FLOAT', { default: 1 }],
          },
        },
        output: ['MODEL'],
      },
    } as unknown as ObjectInfo;
    const document = {
      nodes: [
        { id: 1, type: 'CheckpointLoaderSimple', widgets_values: ['model.safetensors'] },
        {
          id: 2,
          type: 'LoraLoaderModelOnly',
          inputs: [{ name: 'model', link: 1 }],
          widgets_values: ['a.safetensors', 0.8],
        },
        { id: 3, type: 'PrimitiveBoolean', title: 'Enable LoRA', widgets_values: [false] },
        {
          id: 4,
          type: 'ComfySwitchNode',
          inputs: [
            { name: 'on_false', link: 2 },
            { name: 'on_true', link: 3 },
            { name: 'switch', link: 4, widget: { name: 'switch' } },
          ],
          widgets_values: [false],
        },
        { id: 5, type: 'PreviewAny', inputs: [{ name: 'source', link: 5 }] },
      ],
      links: [
        [1, 1, 0, 2, 0, 'MODEL'],
        [2, 1, 0, 4, 0, 'MODEL'],
        [3, 2, 0, 4, 1, 'MODEL'],
        [4, 3, 0, 4, 2, 'BOOLEAN'],
        [5, 4, 0, 5, 0, 'MODEL'],
      ],
    };
    const prefs = { added: ['3#value', '2#lora_name', '2#strength_model'] };
    const off = compileWorkflow(document, loraInfo);
    // Off, the LoRA does not run, so nothing is added to it.
    expect(addLoras(off.graph, [{ name: 'b.safetensors', strength: 0.5 }])).toBe(off.graph);
    const groups = switchGroups(document, loraInfo, {}, off, prefs);
    expect(groups.get('3#value')).toEqual({
      fields: ['2#lora_name', '2#strength_model'],
      lora: true,
    });

    const values = { '3#value': true };
    const on = compileWorkflow(document, loraInfo, values);
    expect(switchGroups(document, loraInfo, values, on, prefs)).toEqual(groups);
    const graph = addLoras(on.graph, [
      { name: 'b.safetensors', strength: 0.5 },
      { name: 'a.safetensors', strength: -1 },
    ]);
    expect(graph['cm-lora-1'].inputs).toEqual({
      model: ['2', 0],
      lora_name: 'b.safetensors',
      strength_model: 0.5,
    });
    expect(graph['cm-lora-2'].inputs.model).toEqual(['cm-lora-1', 0]);
    expect(graph['5'].inputs.source).toEqual(['cm-lora-2', 0]);
    expect(graph['2'].inputs.model).toEqual(['1', 0]);
    expect(on.graph['5'].inputs.source).toEqual(['2', 0]);
  });

  it('keeps a LoRA trigger word apart from the prompt', () => {
    const text = (extra: Partial<WidgetSource>): WidgetSource => ({
      id: '30#string_b_1',
      widget: 'string_b_1',
      nodeType: 'sub',
      title: 'Text to Image',
      spec: ['STRING', { multiline: true }],
      value: 'ink style',
      promoted: true,
      targets: ['30:27'],
      ...extra,
    });
    const trigger = text({ label: 'lora_trigger_word' });
    expect(fieldRole(trigger, {})).toBe('trigger');
    expect(fieldLabel(trigger, 'trigger')).toBe('LoRA 트리거 단어');
    expect(fieldRole(text({ customTitle: 'Concatenate Text (LoRA Trigger Word)' }), {})).toBe(
      'trigger',
    );
    expect(fieldRole(text({ label: 'prompt' }), {})).toBe('prompt');
    const c: CompiledWorkflow = { graph: {}, media: 'image', sources: [trigger] };
    expect(suggestFields(c)).toEqual(['30#string_b_1']);
  });

  it('offers the models of the family the workflow was saved with', () => {
    const models = [
      'Flux1.D/flux1-dev.safetensors',
      'Krea2/krea2_turbo_fp8.safetensors',
      'Krea2/other-mix.safetensors',
      'Qwen/qwen_image.safetensors',
      'misc.safetensors',
    ];
    const model = (value: string, widget = 'unet_name_1'): WidgetSource => ({
      id: `30#${widget}`,
      widget,
      nodeType: 'sub',
      title: 'Text to Image',
      spec: [models, {}],
      value,
      targets: ['30:1'],
    });
    // The saved model need not be installed to tell the family.
    const krea = model('Krea2/krea2_turbo_int8.safetensors');
    expect(fieldChoices(krea, krea.value)).toEqual([
      'Krea2/krea2_turbo_fp8.safetensors',
      'Krea2/other-mix.safetensors',
    ]);
    // A model picked from elsewhere stays listed, and a model the user assigned joins.
    expect(fieldChoices(krea, 'misc.safetensors', { 'model:misc.safetensors': 'krea2' })).toContain(
      'misc.safetensors',
    );
    // Unknown family: same folder, else everything.
    expect(fieldChoices(model('Qwen/edit.safetensors'), '')).toEqual([
      'Qwen/qwen_image.safetensors',
    ]);
    expect(fieldChoices(model('Elsewhere/x.safetensors'), '')).toEqual(models);
    // Other lists are left alone.
    expect(fieldChoices(model('Krea2/a.safetensors', 'vae_name'), '')).toEqual(models);
  });
});
