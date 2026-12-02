import { newId, type CreateTask, type Generation, type ImageRef, type Lora } from './domain';
import { generationProfile } from './generation-profiles';
import { isVideoFamily, type ModelFamily } from './models';
import { videoOptions } from './ltx';

export const createTasks = [
  { id: 'image', label: '새 이미지', hint: '장면과 구도, 원하는 분위기를 적어 주세요' },
  { id: 'edit', label: '이미지 편집', hint: '바꿀 요소와 그대로 유지할 요소를 적어 주세요' },
  { id: 'video', label: '이미지로 영상', hint: '피사체의 움직임과 카메라의 움직임을 적어 주세요' },
] as const;

export function createTask(s: Generation): CreateTask {
  if (isVideoFamily(s.architecture)) return 'video';
  return s.createTask === 'edit' || (!s.createTask && s.architecture === 'qwen21' && s.editSource)
    ? 'edit'
    : 'image';
}

export function acceptsCreateTask(family: ModelFamily, task: CreateTask) {
  const profile = generationProfile(family);
  if (profile.video !== (task === 'video')) return false;
  return (
    task === 'image' ||
    !profile.automatic ||
    profile.automatic.bindings.some((b) => b.key === 'photo')
  );
}

export type CreateAttachment = { id: string; name: string; type: string; lastModified: number };
export type CreatePrompt = { key: string; text: string; uploaded?: ImageRef };
export type LoraCombination = { id: string; name: string; family: ModelFamily; loras: Lora[] };

export function createSource(s: Generation, base: string) {
  if (createTask(s) === 'video') return s.firstFrame || undefined;
  return s.editSource && { base: s.editSourceBase ?? base, image: s.editSource };
}

export function createPromptKey(s: Generation, idea: string, base: string, attachmentId?: string) {
  const task = createTask(s);
  const source = createSource(s, base);
  const { seconds, audio } = videoOptions(s);
  return JSON.stringify([
    task,
    idea,
    base,
    s.architecture,
    s.model,
    s.modelLoader,
    s.loras.map(({ name, model, clip }) => [name, model, clip]),
    s.width,
    s.height,
    task === 'video' ? [seconds, audio] : null,
    attachmentId ||
      (source && [
        source.base,
        source.image.filename,
        source.image.subfolder,
        source.image.type,
        source.image.v,
      ]),
  ]);
}

export function saveLoraCombination(list: LoraCombination[], name: string, s: Generation) {
  const normalized = name.trim();
  const existing = list.find((item) => item.name === normalized && item.family === s.architecture);
  const combination = {
    id: existing?.id ?? newId(),
    name: normalized,
    family: s.architecture,
    loras: s.loras.map((lora) => ({ ...lora })),
  };
  return [combination, ...list.filter((item) => item.id !== combination.id)];
}
