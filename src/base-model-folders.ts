import { familyFolder, inferFamily, ltxBaseFamily, type ModelFamily } from './models';

// Models are stored as `{ComfyUI model root}/{base model identifier}/{file}`.
// The identifier is the family folder for supported families (Flux1.D, Krea2, ...)
// and the CivitAI base model name for everything else (MiniMax H3, SDXL 1.0, ...).

const UNKNOWN_BASES = /^(?:unknown|other|others|none|n\/a|-)?$/i;

const folderKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

// A base model name made safe as one folder name.
export function cleanFolderName(name: string): string {
  return name
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '')
    .trim();
}

// The top folder of every folder, which is the identifier under the rule.
export function identifierFolders(folders: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const folder of folders) {
    const top = folder.replaceAll('\\', '/').split('/')[0]?.trim();
    if (top && !seen.has(top.toLowerCase())) seen.set(top.toLowerCase(), top);
  }
  return [...seen.values()].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }),
  );
}

function familyFromBase(baseModel: string): ModelFamily | null {
  return ltxBaseFamily(baseModel) || inferFamily(baseModel);
}

// The identifier folder for a base model, or null when the base model is unknown.
// `existing` keeps a spelling the server already uses (e.g. "MiniMax H3" over "MiniMaxH3").
export function baseModelFolder(
  baseModel: string | undefined,
  fileName = '',
  existing: readonly string[] = [],
): string | null {
  const base = (baseModel || '').trim();
  const known = !UNKNOWN_BASES.test(base);
  const family = (known ? familyFromBase(base) : null) || (known ? null : inferFamily(fileName));
  if (family) return familyFolder(family, identifierFolders(existing));
  if (!known) return null;
  const clean = cleanFolderName(base);
  if (!clean) return null;
  const tops = identifierFolders(existing);
  return (
    tops.find((f) => f === clean) ||
    tops.find((f) => f.toLowerCase() === clean.toLowerCase()) ||
    tops.find((f) => folderKey(f) === folderKey(clean)) ||
    clean
  );
}

// The version file a download saves, used when the base model name gives no hint.
export function versionFileName(
  version?: { files?: { id?: number; name?: string; primary?: boolean }[] },
  fileId?: number,
): string {
  const files = version?.files || [];
  return (
    files.find((f) => f.id === fileId)?.name ||
    files.find((f) => f.primary)?.name ||
    files[0]?.name ||
    ''
  );
}

const norm = (p: string) => p.replaceAll('\\', '/').replace(/\/+$/, '');

// The longest library root that holds the file.
export function rootOf(filePath: string, roots: readonly string[]): string | null {
  const path = norm(filePath).toLowerCase();
  let best: string | null = null;
  for (const root of roots) {
    const r = norm(root);
    if (path.startsWith(`${r.toLowerCase()}/`) && (!best || r.length > best.length)) best = r;
  }
  return best;
}

export type OrganizeItem = {
  file_path: string;
  file_name: string;
  base_model: string;
  model_name?: string;
};

export type OrganizeMove = {
  item: OrganizeItem;
  from: string;
  // null when the base model is unknown and the user has to pick the identifier.
  identifier: string | null;
  root: string;
};

// Files that are not directly in `{root}/{identifier}/`.
export function planOrganize(
  items: readonly OrganizeItem[],
  roots: readonly string[],
  folders: readonly string[],
): OrganizeMove[] {
  const moves: OrganizeMove[] = [];
  for (const item of items) {
    const root = rootOf(item.file_path, roots);
    if (!root) continue;
    const ext = item.file_path.match(/\.[^./\\]+$/)?.[0] || '';
    const identifier = baseModelFolder(item.base_model, item.file_name + ext, folders);
    const dir = norm(item.file_path).split('/').slice(0, -1).join('/');
    const from = dir.slice(root.length + 1);
    if (identifier && from === identifier) continue;
    moves.push({ item, from, identifier, root });
  }
  return moves;
}

export function targetDir(root: string, identifier: string): string {
  return `${norm(root)}/${identifier}`;
}
