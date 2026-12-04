"""Builds the ComfyMUI workflows as flat ComfyUI editor graphs (no subgraphs).

Usage: python scripts/build-workflows.py <object_info.json> <out dir>
Widget order and defaults come from the server's object_info, so the graphs load in the
ComfyUI editor and in ComfyMUI alike. Sampling settings follow the official templates.
"""
import json
import os
import sys

INFO = json.load(open(sys.argv[1], encoding='utf-8'))
OUT = sys.argv[2]
WIDGET_TYPES = {'INT', 'FLOAT', 'STRING', 'BOOLEAN', 'COMBO', 'COMFY_DYNAMICCOMBO_V3'}


def is_widget(spec):
    kind = spec[0]
    opts = spec[1] if len(spec) > 1 and isinstance(spec[1], dict) else {}
    return (isinstance(kind, list) or kind in WIDGET_TYPES) and not opts.get('forceInput')


class Graph:
    def __init__(self):
        self.nodes, self.links = [], []

    def add(self, kind, title=None, widgets=None, inputs=None, mode=0):
        """inputs: name -> (node, slot); widgets: name -> value (others use defaults)."""
        schema = INFO[kind]
        widgets = widgets or {}
        inputs = inputs or {}
        node = {
            'id': len(self.nodes) + 1,
            'type': kind,
            'pos': [0, 0],
            'size': [320, 120],
            'flags': {},
            'order': len(self.nodes),
            'mode': mode,
            'inputs': [],
            'outputs': [],
            'properties': {'Node name for S&R': kind},
            'widgets_values': [],
        }
        if title:
            node['title'] = title
        specs = {**schema['input'].get('required', {}), **schema['input'].get('optional', {})}
        required = schema['input'].get('required', {})
        for name, spec in specs.items():
            if str(spec[0]) in ('PROMPT', 'EXTRA_PNGINFO', 'UNIQUE_ID', 'COMFY_AUTOGROW_V3'):
                continue
            opts = spec[1] if len(spec) > 1 and isinstance(spec[1], dict) else {}
            if is_widget(spec):
                value = widgets.get(name, opts.get('default'))
                if value is None:
                    choices = spec[0] if isinstance(spec[0], list) else opts.get('options') or []
                    choices = [c.get('key') if isinstance(c, dict) else c for c in choices]
                    value = choices[0] if choices else ('' if spec[0] == 'STRING' else 0)
                node['widgets_values'].append(value)
                if spec[0] == 'COMFY_DYNAMICCOMBO_V3':
                    self._options(node, name, spec, value, widgets)
                if spec[0] == 'INT' and (opts.get('control_after_generate') or name in ('seed', 'noise_seed')):
                    node['widgets_values'].append(widgets.get(name + '/control', 'fixed'))
                if name in inputs:
                    self._port(node, name, spec[0] if isinstance(spec[0], str) else 'COMBO', inputs[name], widget=True)
            elif name in inputs or name in required:
                self._port(node, name, str(spec[0]), inputs.get(name))
        for name, source in inputs.items():  # dynamic inputs such as images.image_1
            if name not in specs:
                self._port(node, name, None, source)
        names = schema.get('output_name') or schema.get('output') or []
        for slot, kind_out in enumerate(schema.get('output') or []):
            node['outputs'].append({'name': names[slot], 'type': kind_out, 'links': []})
        self.nodes.append(node)
        return node

    def _options(self, node, prefix, spec, key, widgets):
        """The sub-widgets of a dynamic combo's chosen option follow it, as `<combo>.<input>`."""
        option = next((o for o in spec[1].get('options', []) if o.get('key') == key), {})
        subs = {**option.get('inputs', {}).get('required', {}), **option.get('inputs', {}).get('optional', {})}
        for sub, sub_spec in subs.items():
            if not is_widget(sub_spec):
                continue
            name = f'{prefix}.{sub}'
            opts = sub_spec[1] if len(sub_spec) > 1 and isinstance(sub_spec[1], dict) else {}
            value = widgets.get(name, opts.get('default'))
            if value is None:
                choices = sub_spec[0] if isinstance(sub_spec[0], list) else [o.get('key', o) if isinstance(o, dict) else o for o in opts.get('options', [])]
                value = choices[0] if choices else None
            node['widgets_values'].append(value)
            if sub_spec[0] == 'INT' and (opts.get('control_after_generate') or sub in ('seed', 'noise_seed')):
                node['widgets_values'].append(widgets.get(name + '/control', 'fixed'))
            if sub_spec[0] == 'COMFY_DYNAMICCOMBO_V3':
                self._options(node, name, sub_spec, value, widgets)

    def _port(self, node, name, kind, source, widget=False):
        port = {'name': name, 'type': kind, 'link': None}
        if widget:
            port['widget'] = {'name': name}
        if source is not None:
            origin, slot = source
            out = origin['outputs'][slot]
            if port['type'] in (None, '*') or str(out['type']).startswith('COMFY_'):
                port['type'] = out['type']
            if str(out['type']).startswith('COMFY_MATCHTYPE'):
                out['type'] = port['type']
            link = len(self.links) + 1
            self.links.append([link, origin['id'], slot, node['id'], len(node['inputs']), port['type']])
            out['links'].append(link)
            port['link'] = link
        node['inputs'].append(port)

    def layout(self):
        """Columns by depth from the loaders, so the editor shows the flow left to right."""
        by_id = {n['id']: n for n in self.nodes}
        origin = {l[0]: l[1] for l in self.links}
        depth = {}

        def deep(n):
            if n['id'] not in depth:
                depth[n['id']] = 0
                ups = [origin[p['link']] for p in n['inputs'] if p['link']]
                depth[n['id']] = 1 + max((deep(by_id[u]) for u in ups), default=-1)
            return depth[n['id']]

        rows = {}
        for n in self.nodes:
            d = deep(n)
            n['pos'] = [40 + d * 360, 40 + rows.get(d, 0)]
            rows[d] = rows.get(d, 0) + 60 + 40 * max(len(n['inputs']), len(n['widgets_values']), 1)

    def document(self):
        self.layout()
        return {
            'last_node_id': len(self.nodes),
            'last_link_id': len(self.links),
            'nodes': self.nodes,
            'links': self.links,
            'groups': [],
            'config': {},
            'extra': {'ds': {'scale': 0.8, 'offset': [0, 0]}},
            'version': 0.4,
        }


# Installed files (server names) and defaults shared by the workflows.
FLUX = 'Flux1.D/Kreamania I.safetensors'
KONTEXT = 'Flux1.D/flux1-dev-kontext_fp8_scaled.safetensors'
FLUX_CLIP = ('Flux1.D/clip_l.safetensors', 'Flux1.D/t5xxl_fp8_e4m3fn_scaled.safetensors')
FLUX_VAE = 'Flux1.D/ae.safetensors'
FLUX_LORA = 'Flux1.D/omz_v3.safetensors'
KREA = 'Krea2/krea2_turbo_fp8.safetensors'
KREA_CLIP = 'Qwen/qwen3vl_4b_fp8_scaled.safetensors'
KREA_VAE = 'Qwen/qwen_image_vae.safetensors'
KREA_LORA = 'Krea2/omz_krea2_v2.safetensors'
KREA_STYLE = 'Krea2/krea2_style_reference.safetensors'
QWEN = 'Qwen 2.1/qwen_image_2.1_turbo_int8_convrot.safetensors'
QWEN_CLIP = 'qwen3vl_8b_int8_convrot.safetensors'
QWEN_VAE = 'qwen_image_2.1_vae_bf16.safetensors'
QWEN_LORA = ''
# The 8-step schedule of the official Qwen Image 2.1 Turbo templates.
QWEN_SIGMAS = '1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0'
H3_T2V = 'MiniMax H3/minimax_h3_fl2va_pruned_int8_convrot.safetensors'
H3_R2V = 'MiniMax H3/minimax_h3_ref2va_pruned_int8_convrot.safetensors'
H3_CLIP = 'Qwen/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors'
H3_VAE = 'MinimaxH3/minimax_h3_video_vae_fp16.safetensors'
H3_AUDIO = 'MinimaxH3/minimax_h3_audio_vae_fp32.safetensors'
# Frame count at 24 fps on the model's 17k+5 grid, as in the official templates.
H3_FRAMES = 'max(5, round(a * 24)) + (5 - (max(5, round(a * 24)) % 17)) % 17'
UPSCALE_MODEL = 'ClearRealityV1/4x-ClearRealityV1_Soft.pth'
UPSCALE_DIM = 'min(8192, max(64, round(a * b / 16) * 16))'
DESCRIBE_SYSTEM = (
    'You are an expert prompt writer for text-to-image models (Flux, Krea, Qwen Image). '
    'Describe the attached image accurately as one concise paragraph of natural English prose '
    '(60 to 120 words) suitable for recreating the image. Cover subject, appearance, expression, '
    'clothing, pose, setting, background, lighting, color palette, composition, framing, and '
    'camera/lens style. If the user provides an additional instruction (in Korean or English), '
    'follow it. Output only the final prompt text with no preamble, headings, quotes, or markdown.'
)
SIZE = {'width': 896, 'height': 1152}
PHOTO = 'example.png'
SEED = {'seed/control': 'randomize'}


def lora_switch(g, model, lora, strength):
    """A LoRA that the 'LoRA 사용' switch turns on, so added LoRAs follow it."""
    on = g.add('PrimitiveBoolean', 'LoRA 사용', {'value': False})
    loaded = g.add('LoraLoaderModelOnly', None, {'lora_name': lora, 'strength_model': strength}, {'model': (model, 0)})
    return g.add('ComfySwitchNode', None, {'switch': False},
                 {'on_false': (model, 0), 'on_true': (loaded, 0), 'switch': (on, 0)})


def save_image(g, image, prefix):
    g.add('SaveImage', None, {'filename_prefix': prefix}, {'images': (image, 0)})


def flux(kind):
    g = Graph()
    unet = g.add('UNETLoader', None, {'unet_name': FLUX if kind == 'generate' else KONTEXT})
    clip = g.add('DualCLIPLoader', None, {'clip_name1': FLUX_CLIP[0], 'clip_name2': FLUX_CLIP[1], 'type': 'flux'})
    vae = g.add('VAELoader', None, {'vae_name': FLUX_VAE})
    model = lora_switch(g, unet, FLUX_LORA, 1.0)
    text = g.add('CLIPTextEncode', '프롬프트', {'text': ''}, {'clip': (clip, 0)})
    positive = text
    if kind == 'edit':
        photo = g.add('LoadImage', '편집할 이미지', {'image': PHOTO})
        scaled = g.add('FluxKontextImageScale', None, {}, {'image': (photo, 0)})
        latent = g.add('VAEEncode', None, {}, {'pixels': (scaled, 0), 'vae': (vae, 0)})
        positive = g.add('ReferenceLatent', None, {}, {'conditioning': (text, 0), 'latent': (latent, 0)})
    elif kind == 'reference':
        first = g.add('LoadImage', '참조 이미지', {'image': PHOTO})
        # The official Kontext template joins several references side by side.
        joined = g.add('ImageStitch', None, {'direction': 'right', 'match_image_size': True},
                       {'image1': (first, 0)})
        scaled = g.add('FluxKontextImageScale', None, {}, {'image': (joined, 0)})
        encoded = g.add('VAEEncode', None, {}, {'pixels': (scaled, 0), 'vae': (vae, 0)})
        positive = g.add('ReferenceLatent', None, {}, {'conditioning': (text, 0), 'latent': (encoded, 0)})
        latent = g.add('EmptySD3LatentImage', None, SIZE)
    else:
        latent = g.add('EmptySD3LatentImage', None, SIZE)
    guided = g.add('FluxGuidance', None, {'guidance': 3.5 if kind == 'generate' else 2.5}, {'conditioning': (positive, 0)})
    negative = g.add('ConditioningZeroOut', None, {}, {'conditioning': (text, 0)})
    sampled = g.add('KSampler', None, {**SEED, 'steps': 24 if kind == 'generate' else 20, 'cfg': 1,
                                       'sampler_name': 'euler', 'scheduler': 'simple', 'denoise': 1},
                    {'model': (model, 0), 'positive': (guided, 0), 'negative': (negative, 0), 'latent_image': (latent, 0)})
    image = g.add('VAEDecode', None, {}, {'samples': (sampled, 0), 'vae': (vae, 0)})
    save_image(g, image, f'Flux1.D/{kind}')
    return g


def krea(kind):
    g = Graph()
    unet = g.add('UNETLoader', None, {'unet_name': KREA})
    clip = g.add('CLIPLoader', None, {'clip_name': KREA_CLIP, 'type': 'krea2'})
    vae = g.add('VAELoader', None, {'vae_name': KREA_VAE})
    if kind == 'reference':
        # Official "Krea-2: Image Style Reference": the style LoRA reads the reference latent.
        lora = g.add('LoraLoaderModelOnly', '스타일 LoRA', {'lora_name': KREA_STYLE, 'strength_model': 1}, {'model': (unet, 0)})
        shifted = g.add('ModelSamplingFlux', None, {'max_shift': 1.15, 'base_shift': 0.5, **SIZE}, {'model': (lora, 0)})
        photo = g.add('LoadImage', '스타일 참조 이미지', {'image': PHOTO})
        text = g.add('TextEncodeQwenImageEditPlus', '프롬프트', {'prompt': ''},
                     {'clip': (clip, 0), 'vae': (vae, 0), 'image1': (photo, 0)})
        method = g.add('FluxKontextMultiReferenceLatentMethod', None,
                       {'reference_latents_method': 'index_timestep_zero'}, {'conditioning': (text, 0)})
        negative = g.add('ConditioningZeroOut', None, {}, {'conditioning': (method, 0)})
        guider = g.add('CFGGuider', None, {'cfg': 1},
                       {'model': (shifted, 0), 'positive': (method, 0), 'negative': (negative, 0)})
        sampler = g.add('KSamplerSelect', None, {'sampler_name': 'euler'})
        sigmas = g.add('BasicScheduler', None, {'scheduler': 'simple', 'steps': 8, 'denoise': 1}, {'model': (shifted, 0)})
        noise = g.add('RandomNoise', None, {'noise_seed/control': 'randomize'})
        latent = g.add('EmptyLatentImage', None, SIZE)
        sampled = g.add('SamplerCustomAdvanced', None, {}, {'noise': (noise, 0), 'guider': (guider, 0),
                        'sampler': (sampler, 0), 'sigmas': (sigmas, 0), 'latent_image': (latent, 0)})
    else:
        model = lora_switch(g, unet, KREA_LORA, 0.8)
        text = g.add('CLIPTextEncode', '프롬프트', {'text': ''}, {'clip': (clip, 0)})
        negative = g.add('ConditioningZeroOut', None, {}, {'conditioning': (text, 0)})
        denoise = 1
        if kind == 'edit':
            # Image to image: the photo is encoded and drawn again from the prompt.
            photo = g.add('LoadImage', '편집할 이미지', {'image': PHOTO})
            scaled = g.add('ImageScaleToTotalPixels', None,
                           {'upscale_method': 'lanczos', 'megapixels': 1.0, 'resolution_steps': 16}, {'image': (photo, 0)})
            latent = g.add('VAEEncode', None, {}, {'pixels': (scaled, 0), 'vae': (vae, 0)})
            strength = g.add('PrimitiveFloat', '변경 강도', {'value': 0.6})
            denoise = None
        else:
            latent = g.add('EmptyLatentImage', None, SIZE)
        inputs = {'model': (model, 0), 'positive': (text, 0), 'negative': (negative, 0), 'latent_image': (latent, 0)}
        if denoise is None:
            inputs['denoise'] = (strength, 0)
        sampled = g.add('KSampler', None, {**SEED, 'steps': 8, 'cfg': 1, 'sampler_name': 'euler',
                                           'scheduler': 'simple', 'denoise': 0.6 if denoise is None else 1}, inputs)
    image = g.add('VAEDecode', None, {}, {'samples': (sampled, 0), 'vae': (vae, 0)})
    save_image(g, image, f'Krea2/{kind}')
    return g


def qwen(kind):
    g = Graph()
    unet = g.add('UNETLoader', None, {'unet_name': QWEN})
    if kind == 'edit':
        unet = lora_switch(g, unet, QWEN_LORA, 1.0)
    model = g.add('QwenImage21Cache', None, {'device': 'auto', 'dtype': 'default'}, {'model': (unet, 0)})
    clip = g.add('CLIPLoader', None, {'clip_name': QWEN_CLIP, 'type': 'qwen_image'})
    vae = g.add('VAELoader', None, {'vae_name': QWEN_VAE})
    inputs = {'clip': (clip, 0)}
    if kind == 'edit':
        inputs['images.image_1'] = (g.add('LoadImage', '편집할 이미지', {'image': PHOTO}), 0)
    if kind == 'reference':
        inputs['images.image_1'] = (g.add('LoadImage', '참조 이미지', {'image': PHOTO}), 0)
    if kind != 'generate':
        inputs['vae'] = (vae, 0)
    # resolution 0 keeps an edited photo at its own size; references are read at about 1 MP.
    text = g.add('TextEncodeQwenImage21', '프롬프트', {'prompt': '', 'negative_prompt': '',
                 'resolution': 0 if kind == 'edit' else 1024}, inputs)
    guider = g.add('CFGGuider', None, {'cfg': 1}, {'model': (model, 0), 'positive': (text, 0), 'negative': (text, 1)})
    sampler = g.add('KSamplerSelect', None, {'sampler_name': 'euler'})
    sigmas = g.add('ManualSigmas', None, {'sigmas': QWEN_SIGMAS})
    noise = g.add('RandomNoise', None, {'noise_seed/control': 'randomize'})
    latent = (text, 2) if kind == 'edit' else (g.add('EmptyLatentImage', None, SIZE), 0)
    sampled = g.add('SamplerCustomAdvanced', None, {}, {'noise': (noise, 0), 'guider': (guider, 0),
                    'sampler': (sampler, 0), 'sigmas': (sigmas, 0), 'latent_image': latent})
    image = g.add('VAEDecode', None, {}, {'samples': (sampled, 0), 'vae': (vae, 0)})
    save_image(g, image, f'Qwen2.1/{kind}')
    return g


def h3(kind):
    g = Graph()
    unet = g.add('UNETLoader', None, {'unet_name': H3_R2V if kind == 'reference' else H3_T2V})
    clip = g.add('CLIPLoader', None, {'clip_name': H3_CLIP, 'type': 'minimax'})
    vae = g.add('VAELoader', None, {'vae_name': H3_VAE})
    audio_vae = g.add('VAELoader', None, {'vae_name': H3_AUDIO})
    size = g.add('ResolutionSelector', None, {'aspect_ratio': '16:9 (Widescreen)', 'megapixels': 0.4, 'multiple': 32})
    seconds = g.add('PrimitiveFloat', '길이(초)', {'value': 5})
    frames = g.add('ComfyMathExpression', None, {'expression': H3_FRAMES}, {'values.a': (seconds, 0)})
    common = {'clip': (clip, 0), 'vae': (vae, 0), 'width': (size, 0), 'height': (size, 1), 'length': (frames, 1)}
    if kind == 'reference':
        first = g.add('LoadImage', '참조 이미지', {'image': PHOTO})
        cond = g.add('MiniMaxH3ReferenceToVideo', '프롬프트', {'prompt': '', 'ref_image_size': 'match'},
                     {**common, 'audio_vae': (audio_vae, 0), 'ref_images.ref_image_0': (first, 0)})
    else:
        cond = g.add('MiniMaxH3ImageToVideo', '프롬프트', {'prompt': ''}, common)
    guider = g.add('BasicGuider', None, {}, {'model': (unet, 0), 'conditioning': (cond, 0)})
    sampler = g.add('KSamplerSelect', None, {'sampler_name': 'res_multistep'})
    sigmas = g.add('BasicScheduler', None, {'scheduler': 'simple', 'steps': 20, 'denoise': 1}, {'model': (unet, 0)})
    noise = g.add('RandomNoise', None, {'noise_seed/control': 'randomize'})
    sampled = g.add('SamplerCustomAdvanced', None, {}, {'noise': (noise, 0), 'guider': (guider, 0),
                    'sampler': (sampler, 0), 'sigmas': (sigmas, 0), 'latent_image': (cond, 1)})
    frames_out = g.add('VAEDecode', None, {}, {'samples': (sampled, 0), 'vae': (vae, 0)})
    audio = g.add('VAEDecodeAudio', None, {}, {'samples': (sampled, 0), 'vae': (audio_vae, 0)})
    video = g.add('CreateVideo', None, {'fps': 24}, {'images': (frames_out, 0), 'audio': (audio, 0)})
    g.add('SaveVideo', None, {'filename_prefix': f'video/MiniMax H3/{kind}', 'format': 'auto', 'codec': 'auto'},
          {'video': (video, 0)})
    return g


def upscale():
    g = Graph()
    photo = g.add('LoadImage', '업스케일할 이미지', {'image': PHOTO})
    upscaler = g.add('UpscaleModelLoader', None, {'model_name': UPSCALE_MODEL})
    scale = g.add('PrimitiveFloat', '배율', {'value': 2.0})
    enlarged = g.add('ImageUpscaleWithModel', None, {},
                     {'upscale_model': (upscaler, 0), 'image': (photo, 0)})
    dims = g.add('GetImageSize', None, {}, {'image': (photo, 0)})
    width = g.add('ComfyMathExpression', None, {'expression': UPSCALE_DIM},
                  {'values.a': (dims, 0), 'values.b': (scale, 0)})
    height = g.add('ComfyMathExpression', None, {'expression': UPSCALE_DIM},
                   {'values.a': (dims, 1), 'values.b': (scale, 0)})
    resized = g.add('ImageScale', None, {'upscale_method': 'lanczos', 'crop': 'disabled'},
                    {'image': (enlarged, 0), 'width': (width, 1), 'height': (height, 1)})
    refine_on = g.add('PrimitiveBoolean', '디테일 보정', {'value': False})
    unet = g.add('UNETLoader', None, {'unet_name': KREA})
    clip = g.add('CLIPLoader', None, {'clip_name': KREA_CLIP, 'type': 'krea2'})
    vae = g.add('VAELoader', None, {'vae_name': KREA_VAE})
    text = g.add('CLIPTextEncode', '프롬프트', {'text': ''}, {'clip': (clip, 0)})
    negative = g.add('ConditioningZeroOut', None, {}, {'conditioning': (text, 0)})
    strength = g.add('PrimitiveFloat', '보정 강도', {'value': 0.2})
    refined = g.add('UltimateSDUpscaleNoUpscale', None,
                    {**SEED, 'steps': 8, 'cfg': 1, 'sampler_name': 'euler', 'scheduler': 'simple',
                     'denoise': 0.2, 'mode_type': 'Linear', 'tile_width': 1024, 'tile_height': 1024,
                     'mask_blur': 16, 'tile_padding': 64, 'seam_fix_mode': 'None',
                     'force_uniform_tiles': True, 'tiled_decode': True, 'batch_size': 1},
                    {'upscaled_image': (resized, 0), 'model': (unet, 0), 'positive': (text, 0),
                     'negative': (negative, 0), 'vae': (vae, 0), 'denoise': (strength, 0)})
    out = g.add('ComfySwitchNode', None, {'switch': False},
                {'on_false': (resized, 0), 'on_true': (refined, 0), 'switch': (refine_on, 0)})
    save_image(g, out, 'Upscale/upscale')
    return g


def describe():
    g = Graph()
    photo = g.add('LoadImage', '묘사할 이미지', {'image': PHOTO})
    system = g.add('PrimitiveString', None, {'value': DESCRIBE_SYSTEM})
    gen = g.add('ComfyMUIGPUTextGenerate', '추가 요청',
                {'clip_name': KREA_CLIP, 'type': 'krea2', 'prompt': '', 'max_length': 420,
                 'sampling_mode': 'on', 'sampling_mode.temperature': 0.4,
                 'sampling_mode.top_k': 64, 'sampling_mode.top_p': 0.95,
                 'sampling_mode.min_p': 0.05, 'sampling_mode.repetition_penalty': 1.05,
                 'sampling_mode.seed': 0, 'sampling_mode.seed/control': 'randomize',
                 'sampling_mode.presence_penalty': 0.0,
                 'thinking': False, 'use_default_template': True, 'mtp': 'auto'},
                {'image': (photo, 0), 'system_prompt': (system, 0)})
    g.add('PreviewAny', None, {}, {'source': (gen, 0)})
    return g


WORKFLOWS = {
    'Flux1.D 생성': lambda: flux('generate'),
    'Flux1.D 편집': lambda: flux('edit'),
    'Flux1.D 참조': lambda: flux('reference'),
    'Krea2 생성': lambda: krea('generate'),
    'Krea2 편집': lambda: krea('edit'),
    'Krea2 참조': lambda: krea('reference'),
    'Qwen2.1 생성': lambda: qwen('generate'),
    'Qwen2.1 편집': lambda: qwen('edit'),
    'Qwen2.1 참조': lambda: qwen('reference'),
    'MiniMax H3 생성': lambda: h3('generate'),
    'MiniMax H3 참조': lambda: h3('reference'),
    '업스케일': upscale,
    '이미지 묘사': describe,
}

if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    for name, build in WORKFLOWS.items():
        with open(os.path.join(OUT, name + '.json'), 'w', encoding='utf-8', newline='\n') as f:
            json.dump(build().document(), f, ensure_ascii=False, indent=1)
        print('built', name)
