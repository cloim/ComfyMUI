export type ReferenceCollection = {
  name: string;
  count: number;
};

export type ReferenceItem = {
  id: string;
  title: string;
  collection: string;
  sourceUrl: string;
  sourceSite: string;
  mime: string;
  width: number;
  height: number;
  createdAt: number;
};

export type ReferenceTokenInfo = {
  token: string;
  serverUrl: string;
  total: number;
  collections: ReferenceCollection[];
};

async function refJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    cache: 'no-store',
    headers: {
      ...(init?.body && !(init.body instanceof Blob) ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      body?.error?.message || `레퍼런스 보관함 요청에 실패했어요 (HTTP ${response.status})`,
    );
  }
  return body as T;
}

export function referenceThumbUrl(id: string): string {
  return `/api/references/${encodeURIComponent(id)}/thumb`;
}

export function referenceImageUrl(id: string): string {
  return `/api/references/${encodeURIComponent(id)}/image`;
}

export async function fetchReferenceToken(signal?: AbortSignal): Promise<ReferenceTokenInfo> {
  return refJson<ReferenceTokenInfo>('/api/references/token', { signal });
}

export async function rotateReferenceToken(): Promise<ReferenceTokenInfo> {
  return refJson<ReferenceTokenInfo>('/api/references/token/rotate', { method: 'POST' });
}

export async function fetchReferences(
  opts: {
    collection?: string;
    query?: string;
    limit?: number;
    offset?: number;
    signal?: AbortSignal;
  } = {},
): Promise<{
  items: ReferenceItem[];
  total: number;
  collections: ReferenceCollection[];
}> {
  const params = new URLSearchParams();
  if (opts.collection) params.set('collection', opts.collection);
  if (opts.query) params.set('q', opts.query);
  if (opts.limit) params.set('limit', String(opts.limit));
  if (opts.offset) params.set('offset', String(opts.offset));
  const query = params.size ? `?${params}` : '';
  return refJson(`/api/references${query}`, { signal: opts.signal });
}

export async function saveReferenceFile(
  file: File,
  opts: { title?: string; collection?: string; sourceUrl?: string; sourceSite?: string } = {},
): Promise<{ item: ReferenceItem; deduplicated: boolean }> {
  const params = new URLSearchParams();
  const title = (opts.title ?? file.name.replace(/\.[^.]+$/, '')).trim();
  if (title) params.set('title', title);
  if (opts.collection?.trim()) params.set('collection', opts.collection.trim());
  if (opts.sourceUrl?.trim()) params.set('sourceUrl', opts.sourceUrl.trim());
  if (opts.sourceSite?.trim()) params.set('sourceSite', opts.sourceSite.trim());
  const query = params.size ? `?${params}` : '';
  return refJson(`/api/references${query}`, {
    method: 'POST',
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  });
}

export async function saveReferenceUrl(input: {
  url: string;
  title?: string;
  collection?: string;
  sourceSite?: string;
}): Promise<{ item: ReferenceItem; deduplicated: boolean }> {
  return refJson('/api/references', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateReference(
  id: string,
  patch: { title?: string; collection?: string },
): Promise<{ item: ReferenceItem }> {
  return refJson(`/api/references/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deleteReference(id: string): Promise<void> {
  await refJson(`/api/references/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function deleteReferences(ids: string[]): Promise<{ deleted: number }> {
  return refJson('/api/references/bulk-delete', {
    method: 'POST',
    body: JSON.stringify({ ids }),
  });
}

export async function downloadReferenceFile(
  item: Pick<ReferenceItem, 'id' | 'title' | 'mime'>,
  signal?: AbortSignal,
): Promise<File> {
  const response = await fetch(referenceImageUrl(item.id), { signal });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(
      body?.error?.message || `보관함 이미지를 불러오지 못했어요 (HTTP ${response.status})`,
    );
  }
  const contentType = (response.headers.get('content-type') || item.mime || 'image/png')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[contentType];
  if (!ext) throw new Error('지원하지 않는 이미지 형식이에요 (JPG, PNG, WebP 지원)');
  const baseName = (item.title || `reference-${item.id.slice(0, 8)}`)
    .replace(/[\\/:*?"<>|]+/g, '_')
    .slice(0, 80);
  const blob = await response.blob();
  return new File([blob], `${baseName}.${ext}`, { type: contentType });
}
