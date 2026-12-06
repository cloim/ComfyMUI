import { ApiError, request, cancelPrompt, type Queue } from './api';
import {
  annotatedImage,
  newId,
  options,
  type ImageRef,
  type Lora,
  type ObjectInfo,
  type Workflow,
} from './domain';

// The prompt helpers (the create screen and the scenario AI prompt) write prompts with a
// text encoder that is already installed in ComfyUI. The GPU prompt writer frees the
// encoder before returning its text. No outside AI service is needed. Settings > AI
// picks one; automatic picks the first one installed in this order (the 4B Qwen3-VL
// answers in seconds once loaded). The LTX Gemma encoders load but write gibberish, and
// T5 or CLIP cannot write at all, so they are not offered.
const ENCODERS: { test: RegExp; type: string; label: string }[] = [
  { test: /qwen3[._-]?vl[_ .-]?4b/i, type: 'krea2', label: 'Qwen3-VL 4B' },
  { test: /qwen3[._-]?vl[_ .-]?8b/i, type: 'qwen_image', label: 'Qwen3-VL 8B' },
  { test: /qwen3[._-]?5/i, type: 'stable_diffusion', label: 'Qwen3.5' },
];
export type AssistEncoder = { clip: string; type: string };
export type TextEncoderOption = AssistEncoder & { label: string };
export const GPU_PROMPT_NODE = 'ComfyMUIGPUTextGenerate';

export function textEncoders(info: ObjectInfo | null): TextEncoderOption[] {
  if (!info?.TextGenerate || !info.PreviewAny) return [];
  const list = options(info, 'CLIPLoader', 'clip_name');
  const found: TextEncoderOption[] = [];
  for (const { test, type, label } of ENCODERS)
    for (const clip of list)
      if (test.test(clip) && !found.some((e) => e.clip === clip)) found.push({ clip, type, label });
  return found;
}

// preferred is the file chosen in Settings; '' or a file that is gone means automatic.
export function assistEncoder(info: ObjectInfo | null, preferred = ''): AssistEncoder | null {
  const list = textEncoders(info);
  const pick = list.find((e) => e.clip === preferred) || list[0];
  return pick ? { clip: pick.clip, type: pick.type } : null;
}

export const NO_TEXT_ENCODER =
  '프롬프트를 쓸 텍스트 인코더가 없어요. Qwen3-VL(Krea2용 qwen3vl 4b 또는 Qwen 2.1용 qwen3vl 8b) 같은 인코더를 설치해 주세요';

// write: an idea in words. edit: change the photo itself. reference: a new image that uses
// what the photo shows. remake: the photo drawn again (image to image) with the change.
// motion: a video from the photo, its first frame unless `reference` makes it a visual
// reference. `model` and `loras` describe the workflow, so the prompt fits it.
export type AssistMode = 'write' | 'edit' | 'reference' | 'remake' | 'motion';
export type AssistRequest = {
  mode: AssistMode;
  idea: string;
  video?: boolean;
  reference?: boolean;
  referenceCount?: number;
  model?: string;
  loras?: Lora[];
};

const RULES =
  'The request may be written in Korean or another language: understand it and write in English. Preserve every restriction, exclusion, negation, only condition, and element that must stay unchanged. Explicitly express each constraint in English, and never add a detail that contradicts it. Keep every word written in Latin letters exactly as given, with its letter case, because it may be a LoRA trigger word. Output only the final text, with no preamble, headings, quotes, markdown or notes.';
const EXCLUSIONS =
  'If the request forbids adding, showing or changing something, end the prompt with a separate literal "Do not" or "No" sentence naming each prohibited item. A sentence about what to keep unchanged does not replace an explicit prohibition.';
const IMAGE_STYLE =
  'Write one paragraph of natural English prose (60 to 120 words) for a text-to-image model. Describe the scene first: subject, appearance, action, setting and light. Then describe the composition: subject placement, framing, viewpoint and lens when applicable. Be concrete and visual.';
const VIDEO_STYLE =
  'Write one paragraph of present-tense English (80 to 150 words) for a text-to-video model. Describe subject motion and gestures in chronological order. In a separate sentence describe camera movement or a locked camera, as requested. Keep movement physically plausible and continuous unless a cut is requested.';

export function assistInstruction(r: AssistRequest): string {
  const idea = r.idea.trim();
  const context = r.model
    ? ` Target model and input context: ${JSON.stringify({ model: r.model, loras: r.loras || [] })}. Use this information to fit the prompt to the model and input, without mentioning technical settings in the result.`
    : '';
  const rules = `${context} ${RULES} ${EXCLUSIONS}`;
  if (r.mode === 'edit')
    return `Look at the photo as the original to edit. Write concise English instructions for an image-editing model. State exactly what changes in one sentence, then explicitly state what must stay the same in a separate sentence. Preserve identity, pose, framing, background and light where applicable unless requested otherwise.${rules}\nRequested change: ${idea}`;
  if (r.mode === 'reference') {
    const multi =
      (r.referenceCount ?? 1) > 1
        ? ` The target model receives ${r.referenceCount} reference images (image 1 through image ${r.referenceCount}); only image 1 is attached here. Keep explicit references such as "image 1" and "image 2" from the request intact so the model knows which image provides each person, object, pose, or background.`
        : '';
    return `Look at the photo: it is a reference for a new image.${multi} ${IMAGE_STYLE} Take from the reference only what the request asks for (such as the person, outfit, object or style) and describe it concretely in words; describe the rest of the scene from the request.${rules} Request: ${idea}`;
  }
  if (r.mode === 'remake')
    return `Look at the photo: it will be redrawn from your prompt. ${IMAGE_STYLE} Describe the photo's subject, pose, composition, setting, lighting and mood as they should stay, with the requested change applied.${rules} Requested change: ${idea || 'none'}`;
  if (r.mode === 'motion') {
    const refHint = r.reference
      ? (r.referenceCount ?? 1) > 1
        ? `the first visual reference <Picture 1> of ${r.referenceCount} references (<Picture 1> through <Picture ${r.referenceCount}>) for a video; keep explicit references intact`
        : 'the visual reference <Picture 1> for a video; refer to it as <Picture 1>'
      : 'the first frame of a video';
    return `Look at the photo: it is ${refHint}. ${VIDEO_STYLE} Use the photo to anchor the appearance and setting. Keep appearance and framing where the request calls for it. Requested motion: ${idea || 'natural, subtle motion that suits the scene'}.${rules}`;
  }
  if (r.video)
    return `${VIDEO_STYLE} Describe the subject's appearance and the setting once, briefly. Request: ${idea}.${rules}`;
  return `${IMAGE_STYLE} Keep every detail of the request and fill in what it leaves open. Request: ${idea}.${rules}`;
}

// The model can paraphrase a prohibition, but an affirmative draft alone can drop it.
export function keepsExplicitExclusions(idea: string, prompt: string) {
  const forbids = /(?:지\s*(?:마(?:세요|십시오|요|라)|말(?:고|아|기))|금지)/u.test(idea);
  const forbidsText =
    /(?:글자|텍스트|자막|문구)(?:를|은|는)?\s*(?:(?:절대\s*)?(?:넣|추가하|쓰|표시하)지\s*(?:마|말|않)|없이|금지)/u.test(
      idea,
    );
  const exclusion = /\b(?:no|not|without|never|avoid|exclude|omit|free of|[a-z]+-free)\b/i;
  const text = /\b(?:text|lettering|letters?|typography|captions?|subtitles?|words?|writing)\b/i;
  if (
    forbidsText &&
    !prompt.split(/[.!?;\n]+/).some((part) => text.test(part) && exclusion.test(part))
  )
    return false;
  return (
    !forbids || exclusion.test(prompt) || /\b(?:unchanged|intact|fixed|stationary)\b/i.test(prompt)
  );
}

// Small models sometimes wrap the answer in quotes or a label; the prompt field gets the
// bare text on one line.
export function cleanAssistText(text: string) {
  const unquote = (v: string) => v.replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, '').trim();
  const label = /^(?:\*\*)?(?:prompt|instruction|edit instruction|final prompt)\s*:(?:\*\*)?\s*/i;
  const flat = text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return unquote(unquote(flat).replace(label, ''));
}

export function buildAssistWorkflow(
  encoder: AssistEncoder,
  instruction: string,
  mode: AssistMode,
  image?: ImageRef,
  seed = Math.floor(Math.random() * 2 ** 32),
): Workflow {
  const w: Workflow = {
    '3': {
      class_type: GPU_PROMPT_NODE,
      inputs: {
        clip_name: encoder.clip,
        type: encoder.type,
        prompt: instruction,
        max_length: mode === 'edit' ? 160 : 420,
        // An edit should follow the request closely; prompts may vary from run to run.
        sampling_mode: 'on',
        'sampling_mode.temperature': mode === 'edit' ? 0.3 : 0.7,
        'sampling_mode.top_k': 64,
        'sampling_mode.top_p': 0.95,
        'sampling_mode.min_p': 0.05,
        'sampling_mode.repetition_penalty': 1.05,
        'sampling_mode.seed': seed,
        thinking: false,
      },
    },
    '4': { class_type: 'PreviewAny', inputs: { source: ['3', 0] } },
  };
  if (image) {
    w['2'] = { class_type: 'LoadImage', inputs: { image: annotatedImage(image) } };
    w['3'].inputs.image = ['2', 0];
  }
  return w;
}

type AssistHistory = Record<
  string,
  {
    outputs?: Record<string, { text?: string[] }>;
    status?: { completed?: boolean; status_str?: string; messages?: [string, any][] };
  }
>;

// Waits up to `ms`, waking right away when a backgrounded mobile tab returns or
// comes back online, or rejecting immediately when explicitly cancelled.
function waitPoll(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new DOMException('cancelled', 'AbortError'));
  return new Promise((resolve, reject) => {
    const hasDoc = typeof document !== 'undefined';
    const hasWin = typeof window !== 'undefined';
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (hasDoc) document.removeEventListener('visibilitychange', onWake);
      if (hasWin) window.removeEventListener('online', onWake);
    };
    const done = () => {
      cleanup();
      resolve();
    };
    const onWake = () => {
      if (!hasDoc || document.visibilityState === 'visible') done();
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException('cancelled', 'AbortError'));
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (hasDoc) document.addEventListener('visibilitychange', onWake);
    if (hasWin) window.addEventListener('online', onWake);
  });
}

// Waits briefly for network/foreground resume on mobile before giving up on a request.
function waitForResume(signal?: AbortSignal, maxMs = 15000): Promise<void> {
  if (signal?.aborted) return Promise.reject(new DOMException('cancelled', 'AbortError'));
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  if (!offline && !hidden) return Promise.resolve();
  return waitPoll(maxMs, signal);
}

// Runs the helper ahead of queued generations. Its own client id keeps its progress
// events away from the app's socket, so it never shows up as a generation.
export async function runAssist(
  base: string,
  workflow: Workflow,
  {
    signal,
    timeout = 240000,
    promptId,
    onSubmitted,
  }: {
    signal?: AbortSignal;
    timeout?: number;
    promptId?: string;
    onSubmitted?: (id: string) => void;
  } = {},
): Promise<string> {
  const id = promptId || newId();
  let submitted = Boolean(promptId);
  let completed = false;
  let timedOut = false;

  const submitAssist = async () => {
    await request(base, '/prompt', {
      method: 'POST',
      signal,
      body: JSON.stringify({
        prompt: workflow,
        prompt_id: id,
        client_id: `comfymui-assist-${id}`,
        front: true,
      }),
    });
    submitted = true;
    onSubmitted?.(id);
  };

  const checkHistory = async (): Promise<string | null> => {
    const history = await request<AssistHistory>(base, `/history/${encodeURIComponent(id)}`, {
      signal,
    }).catch(() => ({}) as AssistHistory);
    const item = history[id];
    if (!item) return null;
    if (item.status?.status_str === 'error') {
      completed = true;
      const error = item.status.messages?.find(([type]) => type === 'execution_error')?.[1];
      throw new Error(
        `프롬프트를 쓰지 못했어요${error?.exception_message ? `: ${String(error.exception_message).trim()}` : ''}`,
      );
    }
    if (item.status?.completed) {
      const text = cleanAssistText(item.outputs?.['4']?.text?.[0] || '');
      completed = true;
      if (!text) throw new Error('프롬프트를 쓰지 못했어요. 다시 시도해 주세요');
      return text;
    }
    return null;
  };

  const isQueuedOrRunning = async (): Promise<boolean | null> => {
    try {
      const queue = await request<Queue>(base, '/queue', { signal });
      return (
        queue.queue_running.some((row) => row[1] === id) ||
        queue.queue_pending.some((row) => row[1] === id)
      );
    } catch {
      return null;
    }
  };

  try {
    if (!submitted) {
      try {
        await submitAssist();
      } catch (error) {
        if (signal?.aborted || !(error instanceof ApiError) || error.status !== 0) throw error;
        // Mobile browsers often drop an in-flight fetch right as the user switches apps.
        // Wait for resume/network, check if the server already received it, else retry once.
        await waitForResume(signal);
        const alreadyDone = await checkHistory();
        if (alreadyDone !== null) return alreadyDone;
        if (await isQueuedOrRunning()) {
          submitted = true;
          onSubmitted?.(id);
        } else {
          await submitAssist();
        }
      }
    } else {
      const alreadyDone = await checkHistory();
      if (alreadyDone !== null) return alreadyDone;
      if ((await isQueuedOrRunning()) === false) {
        await submitAssist();
      }
    }
    const started = Date.now();
    while (true) {
      await waitPoll(800, signal);
      if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
      const text = await checkHistory();
      if (text !== null) return text;
      if (Date.now() - started >= timeout) {
        // After mobile background suspension, check history once more after resume
        // so a finished prompt on the server is never discarded as timed out.
        await waitForResume(signal, 5000);
        const finalText = await checkHistory();
        if (finalText !== null) return finalText;
        timedOut = true;
        throw new Error('프롬프트 작성이 너무 오래 걸려요. 서버 대기열을 확인해 주세요');
      }
    }
  } finally {
    if (!completed && submitted && (signal?.aborted || timedOut)) {
      try {
        await cancelPrompt(base, id);
      } catch (error) {
        if (signal?.aborted) throw error;
      }
    }
  }
}

// Writes the prompt for a request. A draft that drops a prohibition of the request is
// written again once with a reminder, then refused.
export async function writePrompt(
  base: string,
  encoder: AssistEncoder,
  request: AssistRequest,
  image?: ImageRef,
  signal?: AbortSignal,
  options?: { promptId?: string; onSubmitted?: (id: string) => void },
) {
  const instruction = assistInstruction(request);
  const write = (prompt: string, promptId?: string) =>
    runAssist(base, buildAssistWorkflow(encoder, prompt, request.mode, image), {
      signal,
      promptId,
      onSubmitted: options?.onSubmitted,
    });
  let text = await write(instruction, options?.promptId);
  if (!keepsExplicitExclusions(request.idea, text)) {
    text = await write(
      instruction +
        '\nThe prior draft omitted a prohibition. Read the request again and spell out every excluded item in a separate sentence.',
    );
    if (!keepsExplicitExclusions(request.idea, text))
      throw new Error(
        'AI가 제외 조건을 반영하지 못했어요. 다시 시도하거나 변환문을 직접 작성해 주세요.',
      );
  }
  return text;
}
