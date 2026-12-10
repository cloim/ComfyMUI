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
SWAP_SYSTEM = (
    'You are an expert prompt writer for a multi-image editing model (Qwen Image 2.1) that receives '
    'image 1 (attached here, the original photo) and image 2 (the replacement person, not attached). '
    'Write one concise paragraph of direct English editing instructions (85 to 140 words) to replace '
    'the target person in image 1 with the person from image 2. '
    'Follow the user request (in Korean or English; if empty, replace the main or leftmost person in image 1). '
    'First, emphasize preserving the EXACT facial identity—overall face shape, eye size and shape, nose, '
    'lips, cheek fullness, jawline—and hairstyle of the person from image 2 so the replaced person is '
    'unmistakably the same person. '
    'Unless the user explicitly asks to change clothing, instruct to replace ONLY the head, face, and hair '
    'from image 2, and explicitly name and KEEP the target person\'s exact clothing, accessories, posture, '
    'and any physical contact (such as another person\'s hand or arm) from image 1; explicitly say NOT to '
    'copy image 2\'s outfit, skin tone, bright studio/daylight lighting, beauty filter, or sharper camera quality. '
    'CRITICAL: Do NOT write generic phrases like "match image 1\'s lighting". Instead, visually inspect '
    'image 1 and describe in concrete visual words: (1) the exact light source, color cast, highlights, '
    'shadow depth, and the exact skin tone/luminance visible on image 1\'s neck, shoulders, and exposed body; '
    '(2) image 1\'s exact camera sharpness/softness, focus falloff, compression/grain level, and detail density '
    '(mention grain only if image 1 is visibly noisy). Explicitly apply those exact lighting, neck/body skin '
    'tone, and photographic detail/sharpness qualities to the replaced face and hair so the face blends '
    'seamlessly with the neck and body with zero tone seam and never looks sharper, smoother, or brighter than the body. '
    'Keep every other person and the entire background of image 1 completely unchanged. '
    'Output only the final English instruction with no preamble, headings, quotes, or markdown.'
)
FULL_SWAP_HEADER = (
    'You are a prompt writer for Qwen Image 2.1 multi-image editing. The attached side-by-side preview shows '
    'image 1 on the LEFT (the base photo to edit) and image 2 on the RIGHT (the reference photo). '
    'Write ONE concise, direct English editing prompt (110 to 185 words) that edits image 1 strictly '
    'according to the element-by-element rules below. Follow any extra user request (in Korean or English) '
    'as an override if provided.\n\n'
    'Element rules (STRICTLY obey every REPLACE vs KEEP rule):'
)
FULL_SWAP_RULES = [
    (
        '얼굴 교체',
        True,
        '- FACE IDENTITY [REPLACE from image 2 RIGHT]: Completely replace the person\'s facial identity '
        'in image 1 with the exact person from image 2 (RIGHT) so ZERO of image 1\'s original facial identity '
        'remains. You MUST actively reshape the overall face shape and contours (face length/width ratio, '
        'cheekbone and cheek fullness, jawline taper, chin shape, forehead proportion) AND explicitly resize '
        'and reshape the eyes (exact eye size, eye width/height, eyelid fold, inter-eye spacing, brow-to-eye '
        'proportion) along with the nose and lip shape to match image 2\'s true facial geometry—NEVER merely '
        'paste image 2\'s texture onto image 1\'s original face outline or eye size. Concretely describe '
        'image 2\'s observed face shape, eye size/shape, nose, and lips. CRITICAL: Copy ONLY facial geometry '
        'and identity from image 2—NEVER copy image 2\'s skin tone, exposure, color cast, lighting, beauty '
        'smoothing, or camera sharpness onto the face. The replaced face MUST seamlessly match the skin tone, '
        'undertone, brightness, shadow depth, skin texture granularity, and photographic sharpness/softness '
        'of the neck, shoulders, and exposed body so there is zero color seam at the jaw/neck and zero '
        'detail-level difference between face and body. Replace ONLY the visible facial identity without '
        'altering image 1\'s expression or uncovering foreground hands/objects unless the rules below say to '
        'replace them.',
        '- FACE IDENTITY [KEEP image 1 LEFT]: Preserve the exact facial identity, face shape, eye size, '
        'facial features, and skin tone of the person in image 1 (LEFT) completely unchanged; NEVER copy '
        'image 2\'s face.',
    ),
    (
        '헤어 교체',
        True,
        '- HAIR [REPLACE from image 2 RIGHT]: Replace the hairstyle, hair length, parting, bangs, texture, '
        'and hair color in image 1 with image 2\'s (RIGHT) exact hair; concretely describe image 2\'s observed hairstyle.',
        '- HAIR [KEEP image 1 LEFT]: Keep the exact hairstyle, hair length, texture, and hair color from '
        'image 1 (LEFT) completely unchanged; NEVER copy image 2\'s hair.',
    ),
    (
        '체형 교체',
        False,
        '- BODY BUILD [REPLACE from image 2 RIGHT]: Reshape the person\'s body build and proportions in '
        'image 1 to match image 2\'s (RIGHT) physique; concretely describe image 2\'s observed proportions '
        '(e.g. fuller/curvier or slimmer build, shoulder width, chest/torso fullness, waist, arm and thigh '
        'thickness), naturally refit clothing onto the new silhouette, and keep the reshaped body\'s skin '
        'tone, lighting, and camera detail level fully unified with the face and target scene.',
        '- BODY BUILD [KEEP image 1 LEFT]: Keep the exact body build, proportions, and silhouette of the '
        'person in image 1 (LEFT) completely unchanged.',
    ),
    (
        '표정 교체',
        False,
        '- EXPRESSION [REPLACE from image 2 RIGHT]: Copy image 2\'s (RIGHT) exact facial expression '
        '(mouth/lips openness, smile/neutral/serious/playful mood, tongue/teeth/pout if any, eye gaze '
        'direction and openness/wink, eyebrow position) onto the person; concretely describe image 2\'s '
        'observed expression and NEVER copy image 1\'s expression.',
        '- EXPRESSION [KEEP image 1 LEFT]: CRITICAL—strictly preserve image 1\'s (LEFT) exact facial '
        'expression AND every partial occlusion on or in front of the face, NOT image 2\'s. Visually inspect '
        'image 1 (LEFT) and concretely describe: (1) the exact expression—mouth/lips shape and openness, '
        'smile/neutral/serious/playful mood, any sticking-out tongue, visible teeth, pout, lip bite, puffed '
        'cheeks, nose scrunch, exact eye openness/wink/squint, gaze direction, eyebrow angle, and head tilt; '
        '(2) any hand, fingers, arm, phone, cup, straw, food, glasses, mask, accessory, or other object '
        'touching or partially covering the face. Explicitly command the person to reproduce image 1\'s exact '
        'expression (including any tongue-out gesture or wink) and explicitly command every foreground hand '
        'or object partially covering image 1\'s face to remain strictly in front of the face in the exact '
        'same position—NEVER erase, move, or uncover them, and NEVER copy or mention image 2\'s (RIGHT) '
        'expression.',
    ),
    (
        '포즈 교체',
        False,
        '- POSE [REPLACE from image 2 RIGHT]: Change the person\'s body posture, torso angle, head tilt, '
        'shoulder/arm/hand/leg placement, and pose framing to match image 2\'s (RIGHT) exact pose; '
        'concretely describe image 2\'s observed pose.',
        '- POSE [KEEP image 1 LEFT]: Keep image 1\'s (LEFT) exact body posture, limb/hand/finger placement '
        '(including any hand or held object touching or partially covering the face), camera angle, and '
        'framing completely unchanged.',
    ),
    (
        '의상 교체',
        False,
        '- OUTFIT [REPLACE from image 2 RIGHT]: Replace the clothing and accessories in image 1 with '
        'image 2\'s (RIGHT) exact outfit; concretely describe image 2\'s observed garments, colors, fabrics, '
        'neckline, sleeves, and fit, naturally adapted to the target body and pose.',
        '- OUTFIT [KEEP image 1 LEFT]: Name image 1\'s (LEFT) exact outfit and keep every garment, color, '
        'and accessory from image 1 unchanged (naturally fitted to the target body/pose); NEVER mention or '
        'copy image 2\'s clothing.',
    ),
    (
        '배경·조명 교체',
        False,
        '- BACKGROUND & LIGHTING [REPLACE from image 2 RIGHT]: Replace the entire background, setting, '
        'light direction, color temperature, camera rendering, and atmosphere with image 2\'s (RIGHT) exact '
        'environment and lighting; concretely describe image 2\'s observed background, lighting, and camera '
        'sharpness/softness, and unify the skin tone, shadows, highlights, and photographic detail level '
        'consistently across the face, jawline, neck, shoulders, and all exposed body skin.',
        '- BACKGROUND & LIGHTING [KEEP image 1 LEFT]: CRITICAL—keep image 1\'s (LEFT) exact background, '
        'setting, lighting, color grading, and camera capture quality completely unchanged. Do NOT write '
        'generic phrases like "clean natural skin" or "match lighting". Instead, visually inspect image 1 '
        '(LEFT) and concretely describe: (1) image 1\'s exact light direction, color cast/white balance, '
        'shadow depth, contrast, and the exact skin tone & brightness visible on image 1\'s neck, collarbone, '
        'shoulders, and arms; (2) image 1\'s exact optical sharpness/softness, lens focus falloff, micro-detail '
        'density, and any visible grain or smartphone softness (mention grain only if visibly present in '
        'image 1). Explicitly command the replaced face, hair, and body to share those EXACT neck/body skin '
        'tone, color cast, softness/sharpness, and detail qualities so face and body look captured in the '
        'same shot—NEVER render the face sharper, higher-detail, smoother, brighter, or differently toned '
        'than image 1\'s body, and NEVER mention or copy image 2\'s background, lighting, skin tone, or '
        'camera quality.',
    ),
]
FULL_SWAP_FOOTER = (
    'Combine all rules above into ONE cohesive, natural English editing instruction (no bullet list, no '
    'labels like "LEFT/RIGHT" or "KEEP/REPLACE" in the output—refer only to "image 1" and "image 2"). '
    'Clearly command every REPLACE item with concrete visual details from image 2 (when replacing face '
    'identity, explicitly command reshaping face contour/jawline and resizing eyes to match image 2\'s '
    'exact face shape and eye size while strictly matching the face\'s skin tone, color cast, lighting '
    'falloff, and photographic sharpness/detail density seamlessly to the neck and body—never sharper, '
    'smoother, or differently toned than the body), and firmly lock every KEEP item with concrete visual '
    'details from image 1 (when keeping expression, explicitly preserve image 1\'s exact mouth/tongue/eye '
    'expression and keep any hands or objects covering part of image 1\'s face strictly in the foreground). '
    'Output only the final English prompt with no preamble, headings, quotes, or markdown.'
)
SWAP_REFINE_SYSTEM = (
    'You are writing a concise photorealistic caption (60 to 90 words, one paragraph of natural English) '
    'for a very gentle lighting-harmonization pass. Accurately describe the people, their exact clothing, '
    'poses, setting, and background in the attached photo while preserving every facial feature, skin '
    'smoothness, and identity faithfully. Emphasize unified natural lighting direction, consistent color '
    'temperature, clean crisp photographic sharpness, and natural shadows without adding freckles, '
    'blemishes, aging, or artificial noise. '
    'Output only the final caption with no preamble, headings, quotes, or markdown.'
)
POSE_OUTFIT_SYSTEM = (
    'You are an expert prompt writer for a photorealistic text-to-image model (Krea 2) with a character LoRA. '
    'Inspect the attached reference photo and write ONE rich, concrete paragraph of natural English prose '
    '(80 to 130 words) that transfers ONLY the pose, camera angle/framing, outfit, lighting, and setting '
    'to a different person supplied by the LoRA. '
    'CRITICAL: Do NOT describe the reference person\'s facial features, eye shape, nose, mouth shape, '
    'hairstyle, hair color, skin tone, age, or ethnicity—refer to them simply as "a woman" or "the subject" '
    'so the character LoRA completely determines the face, hair, and identity. '
    'Describe in vivid detail: (1) exact body posture, torso lean, shoulder/arm/hand placement, head tilt, '
    'gaze direction, and natural expression mood; (2) exact clothing items, colors, fabrics, textures, '
    'neckline, sleeves, fit, layering, and accessories; (3) exact camera framing, angle, lens perspective, '
    'lighting direction, color temperature, and background setting. '
    'If the user provides an additional instruction (in Korean or English, such as a new background, mood, '
    'or styling tweak), follow it and override the reference photo\'s corresponding detail. '
    'Output only the final English prompt with no preamble, headings, quotes, or markdown.'
)
AUTO_DIM_W = 'min(2048, max(512, round(sqrt(1048576 * a / b) / 16) * 16))'
AUTO_DIM_H = 'min(2048, max(512, round(sqrt(1048576 * b / a) / 16) * 16))'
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


def _person_swap(system_prompt, prefix):
    """Two-stage person replacement: Qwen 2.1 identity swap with auto relighting prompt,
    followed by an optional ultra-low-denoise Krea 2 pass to unify lighting, skin texture, and grain."""
    g = Graph()
    original = g.add('LoadImage', '원본 이미지', {'image': PHOTO})
    person = g.add('LoadImage', '교체할 인물', {'image': PHOTO})

    # Stage 0: Inspect the original photo and turn a short user request into a relighting-aware prompt.
    swap_sys = g.add('PrimitiveString', None, {'value': system_prompt})
    swap_prompt = g.add('ComfyMUIGPUTextGenerate', '교체 요청',
                        {'clip_name': KREA_CLIP, 'type': 'krea2', 'prompt': '', 'max_length': 360,
                         'sampling_mode': 'on', 'sampling_mode.temperature': 0.3,
                         'sampling_mode.top_k': 64, 'sampling_mode.top_p': 0.95,
                         'sampling_mode.min_p': 0.05, 'sampling_mode.repetition_penalty': 1.05,
                         'sampling_mode.seed': 0, 'sampling_mode.seed/control': 'randomize',
                         'sampling_mode.presence_penalty': 0.0,
                         'thinking': False, 'use_default_template': True, 'mtp': 'auto'},
                        {'image': (original, 0), 'system_prompt': (swap_sys, 0)})

    # Stage 1: Qwen 2.1 multi-image edit, keeping the original image's aspect ratio at ~1 MP.
    qwen_unet = g.add('UNETLoader', None, {'unet_name': QWEN})
    qwen_model = g.add('QwenImage21Cache', None, {'device': 'auto', 'dtype': 'default'},
                       {'model': (qwen_unet, 0)})
    qwen_clip = g.add('CLIPLoader', None, {'clip_name': QWEN_CLIP, 'type': 'qwen_image'})
    qwen_vae = g.add('VAELoader', None, {'vae_name': QWEN_VAE})
    empty_neg = g.add('PrimitiveString', None, {'value': ''})
    cond = g.add('TextEncodeQwenImage21', None, {'prompt': '', 'negative_prompt': '', 'resolution': 1024},
                 {'clip': (qwen_clip, 0), 'vae': (qwen_vae, 0),
                  'prompt': (swap_prompt, 0), 'negative_prompt': (empty_neg, 0),
                  'images.image_1': (original, 0), 'images.image_2': (person, 0)})
    guider = g.add('CFGGuider', None, {'cfg': 1},
                   {'model': (qwen_model, 0), 'positive': (cond, 0), 'negative': (cond, 1)})
    sampler = g.add('KSamplerSelect', None, {'sampler_name': 'euler'})
    sigmas = g.add('ManualSigmas', None, {'sigmas': QWEN_SIGMAS})
    noise = g.add('RandomNoise', None, {'noise_seed/control': 'randomize'})
    sampled = g.add('SamplerCustomAdvanced', None, {},
                    {'noise': (noise, 0), 'guider': (guider, 0), 'sampler': (sampler, 0),
                     'sigmas': (sigmas, 0), 'latent_image': (cond, 2)})
    swapped = g.add('VAEDecode', None, {}, {'samples': (sampled, 0), 'vae': (qwen_vae, 0)})

    # Stage 2: Optional Krea 2 lighting harmonization pass (OFF by default to preserve Stage 1's
    # exact facial identity and sharp image quality; when enabled, 24 steps ensures >=4 clean Euler
    # steps at denoise 0.18 without 1-step residual grain artifacts).
    refine_on = g.add('PrimitiveBoolean', '톤·조명 보정', {'value': False})
    strength = g.add('PrimitiveFloat', '보정 강도', {'value': 0.18})
    refine_sys = g.add('PrimitiveString', None, {'value': SWAP_REFINE_SYSTEM})
    refine_req = g.add('PrimitiveString', None,
                       {'value': 'Describe this photograph for clean, subtle lighting harmonization without adding blemishes or noise.'})
    refine_caption = g.add('ComfyMUIGPUTextGenerate', None,
                           {'clip_name': KREA_CLIP, 'type': 'krea2', 'prompt': '', 'max_length': 260,
                            'sampling_mode': 'on', 'sampling_mode.temperature': 0.3,
                            'sampling_mode.top_k': 64, 'sampling_mode.top_p': 0.95,
                            'sampling_mode.min_p': 0.05, 'sampling_mode.repetition_penalty': 1.05,
                            'sampling_mode.seed': 0, 'sampling_mode.seed/control': 'randomize',
                            'sampling_mode.presence_penalty': 0.0,
                            'thinking': False, 'use_default_template': True, 'mtp': 'auto'},
                           {'image': (swapped, 0), 'prompt': (refine_req, 0),
                            'system_prompt': (refine_sys, 0)})
    krea_unet = g.add('UNETLoader', None, {'unet_name': KREA})
    krea_clip = g.add('CLIPLoader', None, {'clip_name': KREA_CLIP, 'type': 'krea2'})
    krea_vae = g.add('VAELoader', None, {'vae_name': KREA_VAE})
    krea_pos = g.add('CLIPTextEncode', None, {'text': ''},
                     {'clip': (krea_clip, 0), 'text': (refine_caption, 0)})
    krea_neg = g.add('ConditioningZeroOut', None, {}, {'conditioning': (krea_pos, 0)})
    krea_latent = g.add('VAEEncode', None, {}, {'pixels': (swapped, 0), 'vae': (krea_vae, 0)})
    refine_seed = g.add('PrimitiveInt', None, {'value': 42})
    refined_latent = g.add('KSampler', None,
                           {'seed': 42, 'seed/control': 'fixed', 'steps': 24, 'cfg': 1,
                            'sampler_name': 'euler', 'scheduler': 'simple', 'denoise': 0.18},
                           {'model': (krea_unet, 0), 'positive': (krea_pos, 0),
                            'negative': (krea_neg, 0), 'latent_image': (krea_latent, 0),
                            'seed': (refine_seed, 0), 'denoise': (strength, 0)})
    refined = g.add('VAEDecode', None, {}, {'samples': (refined_latent, 0), 'vae': (krea_vae, 0)})
    out = g.add('ComfySwitchNode', None, {'switch': False},
                {'on_false': (swapped, 0), 'on_true': (refined, 0), 'switch': (refine_on, 0)})
    save_image(g, out, prefix)
    return g


def person_swap():
    return _person_swap(SWAP_SYSTEM, 'Swap/person_swap')


def _rule_switch(g, title, default, on_text, off_text):
    """Named boolean toggle selecting a REPLACE vs KEEP rule line for the VLM system prompt."""
    toggle = g.add('PrimitiveBoolean', title, {'value': default})
    on_node = g.add('PrimitiveString', None, {'value': on_text})
    off_node = g.add('PrimitiveString', None, {'value': off_text})
    return g.add('ComfySwitchNode', None, {'switch': default},
                 {'on_false': (off_node, 0), 'on_true': (on_node, 0), 'switch': (toggle, 0)})


def _concat_strings(g, nodes, delimiter='\n'):
    """Chains StringConcatenate with both string inputs linked so none appear as UI text fields."""
    acc = nodes[0]
    for nxt in nodes[1:]:
        acc = g.add('StringConcatenate', None, {'delimiter': delimiter},
                    {'string_a': (acc, 0), 'string_b': (nxt, 0)})
    return acc


def full_person_swap():
    """Pure Qwen 2.1 selective person swap: per-element toggles (face, hair, body, expression,
    pose, outfit, background/lighting) dynamically assemble VLM REPLACE/KEEP rules."""
    g = Graph()
    original = g.add('LoadImage', '원본 이미지', {'image': PHOTO})
    person = g.add('LoadImage', '참조 이미지', {'image': PHOTO})
    preview = g.add('ImageStitch', None,
                    {'direction': 'right', 'match_image_size': True,
                     'spacing_width': 16, 'spacing_color': 'white'},
                    {'image1': (original, 0), 'image2': (person, 0)})
    header = g.add('PrimitiveString', None, {'value': FULL_SWAP_HEADER})
    rules = [_rule_switch(g, title, default, on_text, off_text)
             for title, default, on_text, off_text in FULL_SWAP_RULES]
    footer = g.add('PrimitiveString', None, {'value': FULL_SWAP_FOOTER})
    swap_sys = _concat_strings(g, [header, *rules, footer], delimiter='\n')
    swap_prompt = g.add('ComfyMUIGPUTextGenerate', '교체 요청',
                        {'clip_name': KREA_CLIP, 'type': 'krea2', 'prompt': '', 'max_length': 460,
                         'sampling_mode': 'on', 'sampling_mode.temperature': 0.3,
                         'sampling_mode.top_k': 64, 'sampling_mode.top_p': 0.95,
                         'sampling_mode.min_p': 0.05, 'sampling_mode.repetition_penalty': 1.05,
                         'sampling_mode.seed': 0, 'sampling_mode.seed/control': 'randomize',
                         'sampling_mode.presence_penalty': 0.0,
                         'thinking': False, 'use_default_template': True, 'mtp': 'auto'},
                        {'image': (preview, 0), 'system_prompt': (swap_sys, 0)})

    qwen_unet = g.add('UNETLoader', None, {'unet_name': QWEN})
    qwen_model = g.add('QwenImage21Cache', None, {'device': 'auto', 'dtype': 'default'},
                       {'model': (qwen_unet, 0)})
    qwen_clip = g.add('CLIPLoader', None, {'clip_name': QWEN_CLIP, 'type': 'qwen_image'})
    qwen_vae = g.add('VAELoader', None, {'vae_name': QWEN_VAE})
    empty_neg = g.add('PrimitiveString', None, {'value': ''})
    cond = g.add('TextEncodeQwenImage21', None, {'prompt': '', 'negative_prompt': '', 'resolution': 1024},
                 {'clip': (qwen_clip, 0), 'vae': (qwen_vae, 0),
                  'prompt': (swap_prompt, 0), 'negative_prompt': (empty_neg, 0),
                  'images.image_1': (original, 0), 'images.image_2': (person, 0)})
    guider = g.add('CFGGuider', None, {'cfg': 1},
                   {'model': (qwen_model, 0), 'positive': (cond, 0), 'negative': (cond, 1)})
    sampler = g.add('KSamplerSelect', None, {'sampler_name': 'euler'})
    sigmas = g.add('ManualSigmas', None, {'sigmas': QWEN_SIGMAS})
    noise = g.add('RandomNoise', None, {'noise_seed/control': 'randomize'})
    sampled = g.add('SamplerCustomAdvanced', None, {},
                    {'noise': (noise, 0), 'guider': (guider, 0), 'sampler': (sampler, 0),
                     'sigmas': (sigmas, 0), 'latent_image': (cond, 2)})
    swapped = g.add('VAEDecode', None, {}, {'samples': (sampled, 0), 'vae': (qwen_vae, 0)})
    save_image(g, swapped, 'Swap/full_person_swap')
    return g


def pose_outfit_lora():
    """Extracts pose, framing, outfit, and lighting from a reference image via VLM (stripping
    the reference person's identity) and generates a new image with a Krea 2 character LoRA."""
    g = Graph()
    photo = g.add('LoadImage', '포즈·의상 참조 이미지', {'image': PHOTO})
    trigger = g.add('PrimitiveString', 'LoRA 트리거 단어', {'value': 'omz'})
    system = g.add('PrimitiveString', None, {'value': POSE_OUTFIT_SYSTEM})
    vlm = g.add('ComfyMUIGPUTextGenerate', '추가 요청',
                {'clip_name': KREA_CLIP, 'type': 'krea2', 'prompt': '', 'max_length': 360,
                 'sampling_mode': 'on', 'sampling_mode.temperature': 0.35,
                 'sampling_mode.top_k': 64, 'sampling_mode.top_p': 0.95,
                 'sampling_mode.min_p': 0.05, 'sampling_mode.repetition_penalty': 1.05,
                 'sampling_mode.seed': 0, 'sampling_mode.seed/control': 'randomize',
                 'sampling_mode.presence_penalty': 0.0,
                 'thinking': False, 'use_default_template': True, 'mtp': 'auto'},
                {'image': (photo, 0), 'system_prompt': (system, 0)})
    combined = g.add('StringConcatenate', None, {'string_a': '', 'string_b': '', 'delimiter': ', '},
                     {'string_a': (trigger, 0), 'string_b': (vlm, 0)})

    unet = g.add('UNETLoader', None, {'unet_name': KREA})
    model = g.add('LoraLoaderModelOnly', '인물 LoRA',
                  {'lora_name': KREA_LORA, 'strength_model': 0.8}, {'model': (unet, 0)})
    clip = g.add('CLIPLoader', None, {'clip_name': KREA_CLIP, 'type': 'krea2'})
    vae = g.add('VAELoader', None, {'vae_name': KREA_VAE})
    pos = g.add('CLIPTextEncode', None, {'text': ''}, {'clip': (clip, 0), 'text': (combined, 0)})
    neg = g.add('ConditioningZeroOut', None, {}, {'conditioning': (pos, 0)})

    dims = g.add('GetImageSize', None, {}, {'image': (photo, 0)})
    width = g.add('ComfyMathExpression', None, {'expression': AUTO_DIM_W},
                  {'values.a': (dims, 0), 'values.b': (dims, 1)})
    height = g.add('ComfyMathExpression', None, {'expression': AUTO_DIM_H},
                   {'values.a': (dims, 0), 'values.b': (dims, 1)})
    latent = g.add('EmptyLatentImage', None, SIZE, {'width': (width, 1), 'height': (height, 1)})
    sampled = g.add('KSampler', None,
                    {**SEED, 'steps': 8, 'cfg': 1, 'sampler_name': 'euler',
                     'scheduler': 'simple', 'denoise': 1},
                    {'model': (model, 0), 'positive': (pos, 0), 'negative': (neg, 0),
                     'latent_image': (latent, 0)})
    image = g.add('VAEDecode', None, {}, {'samples': (sampled, 0), 'vae': (vae, 0)})
    save_image(g, image, 'Krea2/pose_outfit_lora')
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
    '인물 교체': person_swap,
    '인물 전체 교체': full_person_swap,
    'Krea2 포즈·의상 LoRA': pose_outfit_lora,
}

if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    for name, build in WORKFLOWS.items():
        with open(os.path.join(OUT, name + '.json'), 'w', encoding='utf-8', newline='\n') as f:
            json.dump(build().document(), f, ensure_ascii=False, indent=1)
        print('built', name)
