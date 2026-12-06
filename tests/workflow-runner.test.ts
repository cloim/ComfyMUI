import { describe, expect, it } from 'vitest';
import type { ObjectInfo } from '../src/domain';
import type { CompiledWorkflow, WidgetSource } from '../src/workflow-runner';
import { gallerySettings } from '../src/gallery';
import {
  addImages,
  addLoras,
  arrangeFields,
  compileWorkflow,
  fieldChoices,
  fieldLabel,
  fieldRole,
  friendlyName,
  graphRecord,
  imageField,
  imageRef,
  imageValue,
  notInstalled,
  promptContext,
  referenceAnchor,
  referenceLoadIds,
  reorderFields,
  rerunValues,
  runOverrides,
  runSeeds,
  sizeChoice,
  sizeFor,
  sizePairs,
  suggestFields,
  switchGroups,
  workflowSettings,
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
    // The primitive the author named (Steps) is offered too.
    expect(fields).toEqual(['2#text', '3#text', '4#width', '4#height', '5#seed', '10#value']);
    const roles = fields.map((id) =>
      fieldRole(
        compiled.sources.find((s) => s.id === id)!,
        compiled.graph,
      ),
    );
    expect(roles).toEqual(['prompt', 'negative', 'size', 'size', 'seed', 'other']);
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
      reference: false,
      photo: undefined,
    });
    // Sampling from the encoded photo edits it; from an empty latent it is a reference.
    const fromPhoto = {
      ...text.graph['5'],
      inputs: { ...text.graph['5'].inputs, latent_image: ['20', 0] },
    };
    const encoded = { class_type: 'VAEEncode', inputs: { pixels: ['9', 0], vae: ['1', 2] } };
    const edit = {
      ...text,
      graph: {
        ...text.graph,
        '5': fromPhoto,
        '20': encoded,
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
      reference: false,
      photo: 'a.png',
    });
    const reference = { ...edit, graph: { ...edit.graph, '5': text.graph['5'] } };
    expect(promptContext(reference, {}).mode).toBe('reference');
    // Qwen Image 2.1 sees the photo through its image inputs and can start from its latent.
    const qwen = {
      ...edit,
      graph: {
        ...text.graph,
        '5': { ...fromPhoto, inputs: { ...fromPhoto.inputs, latent_image: ['8', 2] } },
        '8': { class_type: 'TextEncodeQwenImage21', inputs: { 'images.image_1': ['9', 0] } },
      },
    };
    expect(promptContext(qwen, {}).mode).toBe('edit');
    // Image to image redraws the photo from a plain text encoder.
    const remake = { ...edit, graph: { ...text.graph, '5': fromPhoto, '20': encoded } };
    expect(promptContext(remake, {}).mode).toBe('remake');
    const r2v = {
      ...edit,
      media: 'video' as const,
      graph: { ...text.graph, '8': { class_type: 'MiniMaxH3ReferenceToVideo', inputs: {} } },
    };
    expect(promptContext(r2v, {})).toMatchObject({ mode: 'motion', reference: true });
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

describe('workflow jobs', () => {
  it('records every seed of a run so the result can pin or vary it', () => {
    const { sources } = compileWorkflow(textToImage(), info);
    const overrides = runOverrides(sources, ['5#seed'], { '2#text': 'a dog' }, {}, () => 99);
    expect(runSeeds(sources, overrides)).toEqual({ '5#seed': 99 });
    expect(runSeeds(sources, {})).toEqual({ '5#seed': 42 });
  });

  it('runs a job again with new seeds or about 3/4 of its size', () => {
    const { sources } = compileWorkflow(textToImage(), info);
    const run = { values: { '2#text': 'a dog', '4#width': 1000 }, seeds: { '5#seed': 7 } };
    expect(rerunValues(sources, run, 'variation', () => 123)).toEqual({
      '2#text': 'a dog',
      '4#width': 1000,
      '5#seed': 123,
    });
    // Sizes shrink on a 16 pixel grid and the seed stays, so only the memory use changes.
    expect(rerunValues(sources, run, 'smaller', () => 123)).toEqual({
      '2#text': 'a dog',
      '4#width': 736,
      '4#height': 384,
      '5#seed': 7,
    });
    const small = { values: { '4#width': 256, '4#height': 256 } };
    expect(rerunValues(sources, small, 'smaller', () => 1)).toBeNull();
  });

  it('sets a width and height pair by aspect ratio and megapixels', () => {
    const { sources } = compileWorkflow(textToImage(), info);
    expect(sizePairs(sources)).toEqual(new Map([['4#width', '4#height']]));
    const width = sources.find((s) => s.id === '4#width')!;
    const height = sources.find((s) => s.id === '4#height')!;
    // One megapixel is 1024 × 1024, and sizes land on a 16 pixel grid.
    expect(sizeFor({ ratio: '1:1', megapixels: 1 }, width, height)).toEqual({
      width: 1024,
      height: 1024,
    });
    expect(sizeFor({ ratio: '16:9', megapixels: 1 }, width, height)).toEqual({
      width: 1360,
      height: 768,
    });
    expect(sizeFor({ ratio: '2:3', megapixels: 0.5 }, width, height)).toEqual({
      width: 592,
      height: 880,
    });
    // The node's limits hold.
    const narrow = { ...width, spec: ['INT', { min: 16, max: 1024 }] } as WidgetSource;
    expect(sizeFor({ ratio: '21:9', megapixels: 4 }, narrow, height).width).toBe(1024);
    // A saved size reads as the nearest ratio, and as a listed pixel count when close to one.
    expect(sizeChoice(832, 1216)).toEqual({ ratio: '2:3', megapixels: 1 });
    expect(sizeChoice(512, 768)).toEqual({ ratio: '2:3', megapixels: 0.38 });
    expect(sizeChoice(1360, 768)).toEqual({ ratio: '16:9', megapixels: 1 });

    // An aspect_ratio and megapixels pair on the same node also pairs as one size.
    const ratioSources: WidgetSource[] = [
      {
        id: '9#aspect_ratio',
        widget: 'aspect_ratio',
        nodeType: 'FluxResolutionNode',
        title: 'Resolution',
        value: '3:4',
        targets: ['9'],
      },
      {
        id: '9#megapixels',
        widget: 'megapixels',
        nodeType: 'FluxResolutionNode',
        title: 'Resolution',
        value: 1,
        targets: ['9'],
      },
    ];
    expect(sizePairs(ratioSources)).toEqual(new Map([['9#aspect_ratio', '9#megapixels']]));
    expect(sizeFor({ ratio: '3:4', megapixels: 1 })).toEqual({ width: 880, height: 1184 });
    expect(sizeFor({ ratio: 'auto', megapixels: 1 }).width).toBeNaN();
  });

  it('describes a run for the history from its graph', () => {
    const { graph } = compileWorkflow(textToImage(), info, { '5#seed': 5 });
    const run = { values: { '2#text': 'a dog' }, seeds: { '5#seed': 5 } };
    const settings = workflowSettings(graph, 'folder/t2i.json', run, 'a dog', '개');
    expect(settings).toMatchObject({
      model: 'model.safetensors',
      positive: 'a dog',
      originalIntent: '개',
      seed: 5,
      steps: 12,
      cfg: 7,
      loras: [],
      workflow: graph,
      workflowName: 'folder/t2i.json',
      workflowRun: run,
    });
    expect(workflowSettings(graph, 'x.json', run).originalIntent).toBeUndefined();
  });

  it('puts a saved result into the first image input', () => {
    const ref = { filename: 'ComfyMUI_00001_.png', subfolder: 'video', type: 'output' };
    expect(imageValue(ref)).toBe('video/ComfyMUI_00001_.png [output]');
    expect(imageValue({ filename: 'a.png', subfolder: 'workflow', type: 'input' })).toBe(
      'workflow/a.png',
    );
    expect(imageRef('video/ComfyMUI_00001_.png [output]')).toEqual(ref);
    expect(imageRef('a.png')).toEqual({ filename: 'a.png', subfolder: '', type: 'input' });
    const compiled = compileWorkflow(textToImage(), info);
    expect(imageField(compiled, [])).toBeUndefined();
    const withImage = {
      ...compiled,
      sources: [
        ...compiled.sources,
        ...['8', '9'].map((node) => ({
          id: `${node}#image`,
          widget: 'image',
          nodeType: 'LoadImage',
          title: 'Load Image',
          value: 'a.png',
          targets: [node],
        })),
      ],
    };
    expect(imageField(withImage, [])).toBe('8#image');
    expect(imageField(withImage, ['9#image'])).toBe('9#image');
  });
});

describe('workflow records in the history', () => {
  const krea = {
    '30:10': {
      class_type: 'UNETLoader',
      inputs: { unet_name: 'Krea2/kroma-turbo.safetensors', weight_dtype: 'default' },
    },
    '30:11': {
      class_type: 'CLIPLoader',
      inputs: { clip_name: 'qwen3vl_4b.safetensors', type: 'krea2' },
    },
    '30:15': {
      class_type: 'LoraLoaderModelOnly',
      inputs: { model: ['30:10', 0], lora_name: 'Krea2/omz.safetensors', strength_model: 0.8 },
    },
    '40': { class_type: 'UpscaleModelLoader', inputs: { model_name: '4x-UltraSharp.pth' } },
    '5': {
      class_type: 'KSampler',
      inputs: { seed: 9, steps: 8, cfg: 1, sampler_name: 'euler', scheduler: 'simple' },
    },
  };
  it('reads the model that ran from its loader and the family from the text encoder', () => {
    expect(graphRecord(krea)).toMatchObject({
      architecture: 'krea2',
      model: 'Krea2/kroma-turbo.safetensors',
      loras: [{ name: 'Krea2/omz.safetensors', model: 0.8, clip: 0 }],
      seed: 9,
      steps: 8,
    });
    const { '30:11': _encoder, ...noEncoder } = krea;
    expect(
      graphRecord({
        ...noEncoder,
        '30:10': { class_type: 'UNETLoader', inputs: { unet_name: 'other.safetensors' } },
      }).model,
    ).toBe('other.safetensors');
    expect(graphRecord(noEncoder).architecture).toBe('krea2');
  });
  it('corrects saved files of earlier workflow runs from their graph', () => {
    const file = {
      filename: 'a.png',
      subfolder: '',
      type: 'output' as const,
      mtime: 1,
      size: 1,
      settings: {
        architecture: 'flux' as const,
        model: 'Flux1.D/Kreamania I.safetensors',
        workflowName: 'Krea2.json',
        positive: 'a harbor',
      },
      summary: {
        model: 'Krea2/kroma-turbo.safetensors',
        clipType: 'krea2',
        loras: [{ name: 'Krea2/omz.safetensors', model: 1, clip: 1 }],
        seed: 9,
      },
    };
    expect(gallerySettings(file, '')).toMatchObject({
      architecture: 'krea2',
      model: 'Krea2/kroma-turbo.safetensors',
      loras: [{ name: 'Krea2/omz.safetensors', model: 1, clip: 1 }],
      seed: 9,
      positive: 'a harbor',
    });
    // Records of the model presets keep what they saved.
    const { workflowName: _name, ...preset } = file.settings;
    expect(gallerySettings({ ...file, settings: preset }, '').model).toBe(
      'Flux1.D/Kreamania I.safetensors',
    );
  });
});

describe('input names', () => {
  const source = (widget: string, extra: Partial<WidgetSource> = {}): WidgetSource => ({
    id: `1#${widget}`,
    widget,
    nodeType: 'Node',
    title: 'Node Title',
    value: 1,
    targets: ['1'],
    ...extra,
  });
  it('shows ComfyUI input names as readable names', () => {
    expect(friendlyName('unet_name')).toBe('모델');
    expect(friendlyName('enable_lora')).toBe('LoRA 사용');
    expect(friendlyName('use_face_detail')).toBe('얼굴 디테일 사용');
    expect(friendlyName('lora_strength')).toBe('LoRA 강도');
    expect(friendlyName('clip_name2')).toBe('텍스트 인코더 2');
    expect(friendlyName('krea2_model')).toBe('krea2 모델');
    expect(friendlyName('lora_name_2')).toBe('LoRA 2');
    expect(friendlyName('sampling_mode.temperature')).toBe('temperature');
    expect(friendlyName('add_noise')).toBe('add noise');
  });
  it('names a field by its input, keeping names the author wrote', () => {
    expect(fieldLabel(source('unet_name'), 'other')).toBe('모델');
    expect(fieldLabel(source('steps', { customTitle: 'Refiner' }), 'other')).toBe(
      'Refiner · 스텝 수',
    );
    // Unknown inputs keep their node for context.
    expect(fieldLabel(source('add_noise'), 'other')).toBe('Node Title · add noise');
    // Subgraph inputs and primitives are named for what they set.
    expect(fieldLabel(source('enable_lora', { promoted: true }), 'other')).toBe('LoRA 사용');
    expect(fieldLabel(source('enable_lora', { promoted: true, label: 'use_lora' }), 'other')).toBe(
      'LoRA 사용',
    );
    expect(fieldLabel(source('x', { label: '얼굴 보정' }), 'other')).toBe('얼굴 보정');
    expect(fieldLabel(source('value', { customTitle: 'Enable LoRA' }), 'other')).toBe(
      'Enable LoRA',
    );
    // One encoder node holds both prompts; its name belongs to the prompt.
    expect(fieldLabel(source('prompt', { customTitle: '프롬프트' }), 'prompt')).toBe('프롬프트');
    expect(fieldLabel(source('negative_prompt', { customTitle: '프롬프트' }), 'negative')).toBe(
      '네거티브 프롬프트',
    );
    expect(
      fieldRole(
        source('negative_prompt', {
          targets: ['1'],
          value: '',
          spec: ['STRING', { multiline: true }],
        }),
        {
          '1': { class_type: 'Encode', inputs: {} },
          '2': { class_type: 'Guider', inputs: { positive: ['1', 0], negative: ['1', 1] } },
        },
      ),
    ).toBe('negative');
    expect(
      fieldRole(
        source('prompt', { targets: ['1'], value: '', spec: ['STRING', { multiline: true }] }),
        {
          '1': { class_type: 'Encode', inputs: {} },
          '2': { class_type: 'Guider', inputs: { positive: ['1', 0], negative: ['1', 1] } },
        },
      ),
    ).toBe('prompt');
  });

  it('filters LoRA choices to the workflow family', () => {
    const loraSource: WidgetSource = {
      id: '8#lora_name',
      widget: 'lora_name',
      nodeType: 'LoraLoaderModelOnly',
      title: 'Load LoRA',
      value: 'Flux1.D/soft.safetensors',
      spec: [
        ['Flux1.D/soft.safetensors', 'Flux1.D/film.safetensors', 'Krea2/style.safetensors'],
        {},
      ],
      targets: ['8'],
    };
    const fluxGraph = {
      '1': { class_type: 'UNETLoader', inputs: { unet_name: 'Flux1.D/flux1-dev.safetensors' } },
      '8': { class_type: 'LoraLoaderModelOnly', inputs: { lora_name: 'Flux1.D/soft.safetensors' } },
    };
    expect(fieldChoices(loraSource, 'Flux1.D/soft.safetensors', {}, fluxGraph)).toEqual([
      'Flux1.D/soft.safetensors',
      'Flux1.D/film.safetensors',
    ]);
    // Keeps a user-selected LoRA even if it belongs to another family.
    expect(fieldChoices(loraSource, 'Krea2/style.safetensors', {}, fluxGraph)).toEqual([
      'Flux1.D/soft.safetensors',
      'Flux1.D/film.safetensors',
      'Krea2/style.safetensors',
    ]);
  });

  it('adds extra reference images to Qwen, MiniMax H3, and Flux ImageStitch graphs', () => {
    const qwenGraph = {
      '1': { class_type: 'LoadImage', inputs: { image: 'a.png' } },
      '2': {
        class_type: 'TextEncodeQwenImage21',
        inputs: { resolution: 1024, 'images.image_1': ['1', 0] },
      },
    };
    expect(referenceAnchor(qwenGraph)).toEqual({ targetId: '2', loadId: '1', mode: 'qwen' });
    const qwenWithExtra = addImages(qwenGraph, ['b.png', '']);
    expect(qwenWithExtra['cm-image-1']).toMatchObject({
      class_type: 'LoadImage',
      inputs: { image: 'b.png' },
    });
    expect(qwenWithExtra['2'].inputs['images.image_2']).toEqual(['cm-image-1', 0]);

    const h3Graph = {
      '1': { class_type: 'LoadImage', inputs: { image: 'a.png' } },
      '2': {
        class_type: 'MiniMaxH3ReferenceToVideo',
        inputs: { 'ref_images.ref_image_0': ['1', 0] },
      },
    };
    const h3WithExtra = addImages(h3Graph, ['b.png']);
    expect(h3WithExtra['2'].inputs['ref_images.ref_image_1']).toEqual(['cm-image-1', 0]);

    const stitchGraph = {
      '1': { class_type: 'LoadImage', inputs: { image: 'a.png' } },
      '2': { class_type: 'ImageStitch', inputs: { image1: ['1', 0] } },
      '3': { class_type: 'FluxKontextImageScale', inputs: { image: ['2', 0] } },
    };
    const stitchWithExtra = addImages(stitchGraph, ['b.png', 'c.png']);
    expect(stitchWithExtra['2'].inputs.image2).toEqual(['cm-image-1', 0]);
    expect(stitchWithExtra['cm-stitch-2'].inputs).toMatchObject({
      image1: ['2', 0],
      image2: ['cm-image-2', 0],
    });
    expect(stitchWithExtra['3'].inputs.image).toEqual(['cm-stitch-2', 0]);

    // Edit workflows with resolution 0 do not accept extra reference images.
    const qwenEdit = {
      '1': { class_type: 'LoadImage', inputs: { image: 'a.png' } },
      '2': {
        class_type: 'TextEncodeQwenImage21',
        inputs: { resolution: 0, 'images.image_1': ['1', 0] },
      },
    };
    expect(referenceAnchor(qwenEdit)).toBeUndefined();
  });

  it('drops hidden secondary reference images and compacts slots contiguously', () => {
    const twoRefQwen = {
      '5': { class_type: 'LoadImage', inputs: { image: 'couple.jpg' } },
      '6': { class_type: 'LoadImage', inputs: { image: 'dog.jpg' } },
      '7': {
        class_type: 'TextEncodeQwenImage21',
        inputs: {
          resolution: 1024,
          'images.image_1': ['5', 0],
          'images.image_2': ['6', 0],
        },
      },
    };
    expect(referenceLoadIds(twoRefQwen)).toEqual(['5', '6']);

    // Hiding 6#image removes dog.jpg and maps the added image directly to images.image_2.
    const compacted = addImages(twoRefQwen, ['woman.png'], ['5#image', '7#prompt']);
    expect(compacted['6']).toBeUndefined();
    expect(compacted['7'].inputs['images.image_1']).toEqual(['5', 0]);
    expect(compacted['7'].inputs['images.image_2']).toEqual(['cm-image-1', 0]);
    expect(compacted['7'].inputs['images.image_3']).toBeUndefined();
    expect(compacted['cm-image-1']).toMatchObject({
      inputs: { image: 'woman.png' },
      _meta: { title: '참조 이미지 2' },
    });

    // Hiding 6#image with no extra images still disconnects dog.jpg.
    const singleOnly = addImages(twoRefQwen, [], ['5#image', '7#prompt']);
    expect(singleOnly['6']).toBeUndefined();
    expect(singleOnly['7'].inputs['images.image_1']).toEqual(['5', 0]);
    expect(singleOnly['7'].inputs['images.image_2']).toBeUndefined();

    // When both are visible, the added image becomes slot 3 with title '참조 이미지 3'.
    const threeRefs = addImages(twoRefQwen, ['woman.png'], ['5#image', '6#image', '7#prompt']);
    expect(threeRefs['7'].inputs['images.image_1']).toEqual(['5', 0]);
    expect(threeRefs['7'].inputs['images.image_2']).toEqual(['6', 0]);
    expect(threeRefs['7'].inputs['images.image_3']).toEqual(['cm-image-1', 0]);
    expect(threeRefs['cm-image-1']._meta?.title).toBe('참조 이미지 3');

    // Flux ImageStitch also drops a hidden second reference image cleanly.
    const twoRefStitch = {
      '8': { class_type: 'LoadImage', inputs: { image: 'a.png' } },
      '9': { class_type: 'LoadImage', inputs: { image: 'dog.jpg' } },
      '10': { class_type: 'ImageStitch', inputs: { image1: ['8', 0], image2: ['9', 0] } },
    };
    expect(referenceLoadIds(twoRefStitch)).toEqual(['8', '9']);
    const stitchSingle = addImages(twoRefStitch, [], ['8#image']);
    expect(stitchSingle['9']).toBeUndefined();
    expect(stitchSingle['10'].inputs.image1).toEqual(['8', 0]);
    expect(stitchSingle['10'].inputs.image2).toBeUndefined();
    const stitchReplaced = addImages(twoRefStitch, ['b.png'], ['8#image']);
    expect(stitchReplaced['9']).toBeUndefined();
    expect(stitchReplaced['10'].inputs.image1).toEqual(['8', 0]);
    expect(stitchReplaced['10'].inputs.image2).toEqual(['cm-image-1', 0]);

    // MiniMax H3 uses 0-based ref_images.ref_image_N slots.
    const twoRefH3 = {
      '8': { class_type: 'LoadImage', inputs: { image: 'a.png' } },
      '9': { class_type: 'LoadImage', inputs: { image: 'dog.jpg' } },
      '10': {
        class_type: 'MiniMaxH3ReferenceToVideo',
        inputs: { 'ref_images.ref_image_0': ['8', 0], 'ref_images.ref_image_1': ['9', 0] },
      },
    };
    const h3Compacted = addImages(twoRefH3, ['b.png'], ['8#image']);
    expect(h3Compacted['9']).toBeUndefined();
    expect(h3Compacted['10'].inputs['ref_images.ref_image_0']).toEqual(['8', 0]);
    expect(h3Compacted['10'].inputs['ref_images.ref_image_1']).toEqual(['cm-image-1', 0]);
    expect(h3Compacted['10'].inputs['ref_images.ref_image_2']).toBeUndefined();

    // A helper ImageStitch placed earlier in the graph must not hijack TextEncodeQwenImage21.
    const qwenWithHelperStitch = {
      '1': { class_type: 'LoadImage', inputs: { image: 'orig.jpg' } },
      '2': { class_type: 'LoadImage', inputs: { image: 'person.png' } },
      '3': { class_type: 'ImageStitch', inputs: { image1: ['1', 0], image2: ['2', 0] } },
      '10': {
        class_type: 'TextEncodeQwenImage21',
        inputs: { resolution: 1024, 'images.image_1': ['1', 0], 'images.image_2': ['2', 0] },
      },
    };
    expect(referenceAnchor(qwenWithHelperStitch)).toEqual({
      targetId: '10',
      loadId: '1',
      mode: 'qwen',
    });
  });

  it('suggests, labels, filters, and records upscale models and detects UltimateSDUpscale remake mode', () => {
    const upscaleSource: WidgetSource = {
      id: '2#model_name',
      widget: 'model_name',
      nodeType: 'UpscaleModelLoader',
      title: 'Load Upscale Model',
      value: 'ClearRealityV1/4x-ClearRealityV1_Soft.pth',
      spec: [
        'COMBO',
        {
          options: [
            '4x-UltraSharp.pth',
            'ClearRealityV1/4x-ClearRealityV1_Soft.pth',
            'ClearRealityV1/BROKEN_NCNN/4x-ClearRealityV1-fp16.bin',
          ],
        },
      ],
      targets: ['2'],
    };
    const toggleSource: WidgetSource = {
      id: '9#value',
      widget: 'value',
      nodeType: 'PrimitiveBoolean',
      title: '디테일 보정',
      customTitle: '디테일 보정',
      value: false,
      spec: ['BOOLEAN', {}],
      targets: ['9'],
    };
    const pureUpscale: CompiledWorkflow = {
      graph: {
        '1': { class_type: 'LoadImage', inputs: { image: 'a.png' } },
        '2': {
          class_type: 'UpscaleModelLoader',
          inputs: { model_name: 'ClearRealityV1/4x-ClearRealityV1_Soft.pth' },
        },
        '3': {
          class_type: 'ImageUpscaleWithModel',
          inputs: { upscale_model: ['2', 0], image: ['1', 0] },
        },
        '9': { class_type: 'PrimitiveBoolean', inputs: { value: false } },
      },
      sources: [toggleSource, upscaleSource],
      media: 'image',
    };
    expect(suggestFields(pureUpscale)).toEqual(['2#model_name', '9#value']);
    expect(fieldLabel(upscaleSource, 'other')).toBe('업스케일 모델');
    expect(fieldChoices(upscaleSource, 'ClearRealityV1/4x-ClearRealityV1_Soft.pth')).toEqual([
      '4x-UltraSharp.pth',
      'ClearRealityV1/4x-ClearRealityV1_Soft.pth',
    ]);
    expect(graphRecord(pureUpscale.graph).model).toBe('ClearRealityV1/4x-ClearRealityV1_Soft.pth');

    const refinedUpscale: CompiledWorkflow = {
      graph: {
        '1': { class_type: 'LoadImage', inputs: { image: 'a.png' } },
        '2': {
          class_type: 'UNETLoader',
          inputs: { unet_name: 'Krea2/krea2_turbo_fp8.safetensors' },
        },
        '3': {
          class_type: 'UltimateSDUpscaleNoUpscale',
          inputs: { upscaled_image: ['1', 0], model: ['2', 0] },
        },
      },
      sources: [
        {
          id: '1#image',
          widget: 'image',
          nodeType: 'LoadImage',
          title: 'Load Image',
          value: 'a.png',
          spec: [['a.png'], { image_upload: true }],
          targets: ['1'],
        },
      ],
      media: 'image',
    };
    expect(promptContext(refinedUpscale, {})).toMatchObject({
      mode: 'remake',
      photo: 'a.png',
      model: 'Krea2/krea2_turbo_fp8.safetensors',
    });
  });

  it('offers ComfyMUIGPUTextGenerate instruction below image without treating it as a Korean prompt', () => {
    const imgSource: WidgetSource = {
      id: '1#image',
      widget: 'image',
      nodeType: 'LoadImage',
      title: '묘사할 이미지',
      customTitle: '묘사할 이미지',
      value: 'a.png',
      spec: [['a.png'], { image_upload: true }],
      targets: ['1'],
    };
    const genSource: WidgetSource = {
      id: '3#prompt',
      widget: 'prompt',
      nodeType: 'ComfyMUIGPUTextGenerate',
      title: '추가 요청',
      customTitle: '추가 요청',
      value: '',
      spec: ['STRING', { multiline: true }],
      targets: ['3'],
    };
    const describe: CompiledWorkflow = {
      graph: {
        '1': { class_type: 'LoadImage', inputs: { image: 'a.png' } },
        '3': {
          class_type: 'ComfyMUIGPUTextGenerate',
          inputs: { clip_name: 'Qwen/qwen3vl_4b_fp8_scaled.safetensors', prompt: '' },
        },
        '4': { class_type: 'PreviewAny', inputs: { source: ['3', 0] } },
      },
      sources: [genSource, imgSource],
      media: 'image',
    };
    expect(fieldRole(genSource, describe.graph)).toBe('other');
    expect(suggestFields(describe)).toEqual(['1#image', '3#prompt']);
    expect(fieldLabel(genSource, 'other')).toBe('추가 요청');
    expect(graphRecord(describe.graph).model).toBe('Qwen/qwen3vl_4b_fp8_scaled.safetensors');
  });
});
