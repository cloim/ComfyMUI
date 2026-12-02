import type { Generation, Workflow } from './domain';

// Native ComfyUI H3 templates use a joint video/audio latent, a BasicGuider and
// the same sampled latent for VAEDecode and VAEDecodeAudio.
// https://github.com/Comfy-Org/workflow_templates/blob/main/templates/video_minimax_h3_t2v.json
export function h3Frames(seconds: number) {
  const frames = Math.max(5, Math.round(seconds * 24));
  return frames + ((5 - (frames % 17) + 17) % 17);
}

export function fitH3Size(width: number, height: number, pixels = 1344 * 768) {
  const scale = Math.min(
    1,
    1920 / Math.max(width, height),
    Math.sqrt(pixels / (width * height)),
  );
  const fit = (size: number) => Math.max(256, Math.round((size * scale) / 32) * 32);
  return { width: fit(width), height: fit(height) };
}

export function isH3ErosTurbo(family: string, model: string) {
  return family === 'minimax_h3' && /(?:^|[\\/])10eros_max_8stepturbo_v1\.0[_-]/i.test(model);
}

export function fitH3ErosTurboSize(width: number, height: number) {
  const pixels = 768 * 768;
  const { width: w, height: h } = fitH3Size(width, height, pixels);
  if (w * h <= pixels) return { width: w, height: h };
  return w >= h
    ? { width: Math.floor(pixels / (h * 32)) * 32, height: h }
    : { width: w, height: Math.floor(pixels / (w * 32)) * 32 };
}

export function validateH3(s: Generation) {
  if (![s.width, s.height].every((n) => n >= 256 && n <= 1920 && n % 32 === 0))
    throw new Error('MiniMax H3의 너비와 높이는 256~1920px 범위의 32 배수로 입력해 주세요');
  if (!Number.isFinite(s.seconds ?? 5) || (s.seconds ?? 5) < 1 || (s.seconds ?? 5) > 15)
    throw new Error('MiniMax H3 영상 길이는 1~15초로 입력해 주세요');
  if ((s.fps ?? 24) !== 24 || s.cfg !== 1)
    throw new Error('MiniMax H3는 24 FPS와 CFG 1을 사용해요');
  if (s.identityLock) throw new Error('MiniMax H3에서는 인물 고정 대신 참조 모델을 선택해 주세요');
  const reference = /ref2v/i.test(s.model);
  for (const lora of s.loras) {
    if ((reference && /fl2v/i.test(lora.name)) || (!reference && /ref2v/i.test(lora.name)))
      throw new Error('MiniMax H3 모델과 같은 FL2VA 또는 Ref2VA용 LoRA를 선택해 주세요');
  }
}

export function buildH3Workflow(
  s: Generation,
  modelNode: Workflow[string],
  source?: string,
): Workflow {
  validateH3(s);
  const reference = /ref2v/i.test(s.model);
  const audio = s.audio ?? true;
  const w: Workflow = {
    '1': modelNode,
    '2': {
      class_type: /\.gguf$/i.test(s.clip1) ? 'CLIPLoaderGGUF' : 'CLIPLoader',
      inputs: { clip_name: s.clip1, type: 'minimax' },
    },
    '3': { class_type: 'VAELoader', inputs: { vae_name: s.vae } },
    '4': { class_type: 'VAELoader', inputs: { vae_name: s.audioVae } },
    '5': {
      class_type: reference ? 'MiniMaxH3ReferenceToVideo' : 'MiniMaxH3ImageToVideo',
      inputs: {
        clip: ['2', 0],
        vae: ['3', 0],
        prompt: s.positive,
        width: s.width,
        height: s.height,
        length: h3Frames(s.seconds ?? 5),
        ...(reference ? { ref_image_size: 'match', audio_vae: ['4', 0] } : {}),
        ...(source ? { [reference ? 'ref_images.ref_image_0' : 'first_frame']: ['19', 0] } : {}),
      },
    },
    '6': { class_type: 'RandomNoise', inputs: { noise_seed: s.seed } },
    '7': { class_type: 'BasicGuider', inputs: { model: ['1', 0], conditioning: ['5', 0] } },
    '8': { class_type: 'KSamplerSelect', inputs: { sampler_name: s.sampler } },
    '9': {
      class_type: 'BasicScheduler',
      inputs: { model: ['1', 0], scheduler: s.scheduler, steps: s.steps, denoise: s.denoise },
    },
    '13': {
      class_type: 'SamplerCustomAdvanced',
      inputs: {
        noise: ['6', 0],
        guider: ['7', 0],
        sampler: ['8', 0],
        sigmas: ['9', 0],
        latent_image: ['5', 1],
      },
    },
    '15': { class_type: 'VAEDecode', inputs: { samples: ['13', 0], vae: ['3', 0] } },
    ...(audio
      ? { '16': { class_type: 'VAEDecodeAudio', inputs: { samples: ['13', 0], vae: ['4', 0] } } }
      : {}),
    '17': {
      class_type: 'CreateVideo',
      inputs: { images: ['15', 0], fps: 24, ...(audio ? { audio: ['16', 0] } : {}) },
    },
    '18': {
      class_type: 'SaveVideo',
      inputs: { video: ['17', 0], filename_prefix: 'video/ComfyMUI', format: 'mp4', codec: 'h264' },
    },
    ...(source ? { '19': { class_type: 'LoadImage', inputs: { image: source } } } : {}),
  };
  let model = '1';
  s.loras.forEach((lora, i) => {
    const id = String(100 + i);
    w[id] = {
      class_type: 'LoraLoaderModelOnly',
      inputs: { model: [model, 0], lora_name: lora.name, strength_model: lora.model },
    };
    model = id;
  });
  w['7'].inputs.model = [model, 0];
  w['9'].inputs.model = [model, 0];
  return w;
}
