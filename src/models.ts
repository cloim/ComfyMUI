import type { ObjectInfo } from './domain';
import { families, type ModelFamily } from './model-families';

export { families, type ModelFamily } from './model-families';
// The family folder a download is saved in, keeping a spelling the server already uses.
export function familyFolder(family: ModelFamily, existing: readonly string[] = []): string {
  const folder = families.find((f) => f.id === family)!.folder;
  if (existing.includes(folder)) return folder;
  const key = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');
  return existing.find((name) => !name.includes('/') && key(name) === key(folder)) || folder;
}
// Server folders plus the family folders, which are offered before they exist.
export function withFamilyFolders(folders: readonly string[]): string[] {
  const known = new Set(folders.map((f) => f.toLowerCase()));
  return [
    ...new Set([
      ...folders,
      ...families.map((f) => f.folder).filter((f) => !known.has(f.toLowerCase())),
    ]),
  ];
}
export function isVideoFamily(family: string): boolean {
  return families.some((f) => f.id === family && f.video);
}
export type FamilyAssignments = Record<string, ModelFamily>;

export function inferFamily(name: string): ModelFamily | null {
  const n = name.replaceAll('\\', '/').toLowerCase();
  const fluxVersion = /flux[ ._-]?(\d+)/.exec(n)?.[1];
  if (/klein/.test(n) || (fluxVersion && fluxVersion !== '1')) return null;
  return (
    [...families].sort((a, b) => a.priority - b.priority).find((profile) => profile.match.test(n))
      ?.id || null
  );
}
// CivitAI names LTX 2.x bases like "LTXV2" or "LTXV 2.5". Older LTX-Video is not supported.
export function ltxBaseFamily(baseModel: string): ModelFamily | null {
  return /ltxv?[ ._-]?2(?:[._]\d)?(?:$|[^b\d])/i.test(baseModel) ? 'ltx2' : null;
}
// The family the user assigned to a model or LoRA file, else the one its name shows.
export function assetFamily(
  kind: string,
  name: string,
  assignments: FamilyAssignments = {},
): ModelFamily | null {
  const assigned = assignments[kind + ':' + name];
  return families.some((f) => f.id === assigned) ? assigned : inferFamily(name);
}
export function comboOptions(info: ObjectInfo | null, node: string, field: string): string[] {
  const spec = info?.[node]?.input?.required?.[field] || info?.[node]?.input?.optional?.[field];
  const values = Array.isArray(spec?.[0]) ? spec[0] : spec?.[0] === 'COMBO' ? spec[1]?.options : [];
  return Array.isArray(values) ? values.filter((v): v is string => typeof v === 'string') : [];
}
// The loader nodes whose model lists the server's installed models come from.
export const modelSources = [
  { loader: 'CheckpointLoaderSimple', field: 'ckpt_name', format: '체크포인트' },
  { loader: 'UNETLoader', field: 'unet_name', format: 'Diffusion' },
  { loader: 'UnetLoaderGGUF', field: 'unet_name', format: 'GGUF' },
  { loader: 'UnetLoaderGGUFAdvanced', field: 'unet_name', format: 'GGUF' },
  { loader: 'GGUFLoaderKJ', field: 'model_name', format: 'GGUF' },
] as const;
