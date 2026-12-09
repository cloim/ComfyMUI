import { useCallback, useEffect, useState } from 'react';

export type GooglePhotosUser = {
  email: string;
  name: string;
  picture: string;
};

export type GooglePhotosStatus = {
  connected: boolean;
  configured: boolean;
  clientId: string;
  hasSecret: boolean;
  source: 'env' | 'saved' | 'none';
  redirectUri: string;
  effectiveRedirectUri: string;
  suggestedRedirectUri: string;
  needsHttpsWarning: boolean;
  user: GooglePhotosUser | null;
  scope: string;
  connectedAt: number | null;
  expiresAt: number | null;
};

export type GooglePhotosSession = {
  id: string;
  pickerUri: string;
  pickerAutocloseUri: string;
  mediaItemsSet: boolean;
  expireTime: string;
  pollIntervalSeconds: number;
  timeoutSeconds: number;
};

export type GooglePhotosMediaItem = {
  id: string;
  type: string;
  createTime: string;
  filename: string;
  mimeType: string;
  width: number | null;
  height: number | null;
};

async function googlePhotosJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    cache: 'no-store',
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      body?.error?.message || `Google 포토 요청에 실패했어요 (HTTP ${response.status})`,
    );
  }
  return body as T;
}

let cachedStatus: GooglePhotosStatus | null = null;
const listeners = new Set<(status: GooglePhotosStatus | null) => void>();

function broadcastStatus(next: GooglePhotosStatus | null) {
  cachedStatus = next;
  for (const listener of listeners) listener(next);
}

export async function fetchGooglePhotosStatus(signal?: AbortSignal): Promise<GooglePhotosStatus> {
  const status = await googlePhotosJson<GooglePhotosStatus>('/api/google-photos/status', {
    signal,
  });
  broadcastStatus(status);
  return status;
}

export async function saveGooglePhotosConfig(input: {
  clientId?: string;
  clientSecret?: string;
  redirectUri?: string;
  clearSecret?: boolean;
}): Promise<GooglePhotosStatus> {
  const status = await googlePhotosJson<GooglePhotosStatus>('/api/google-photos/config', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  broadcastStatus(status);
  return status;
}

export async function disconnectGooglePhotos(clearConfig = false): Promise<GooglePhotosStatus> {
  const status = await googlePhotosJson<GooglePhotosStatus>('/api/google-photos/disconnect', {
    method: 'POST',
    body: JSON.stringify({ clearConfig }),
  });
  broadcastStatus(status);
  return status;
}

export async function startGooglePhotosAuth(returnTo = '/settings?tab=connection'): Promise<string> {
  const params = new URLSearchParams({ format: 'json', returnTo });
  const { authUrl } = await googlePhotosJson<{ authUrl: string }>(
    `/api/google-photos/auth?${params}`,
  );
  return authUrl;
}

export async function createGooglePhotosSession(
  maxItemCount?: number,
  signal?: AbortSignal,
): Promise<GooglePhotosSession> {
  return googlePhotosJson<GooglePhotosSession>('/api/google-photos/sessions', {
    method: 'POST',
    body: JSON.stringify(maxItemCount ? { maxItemCount } : {}),
    signal,
  });
}

export async function fetchGooglePhotosSession(
  sessionId: string,
  signal?: AbortSignal,
): Promise<GooglePhotosSession> {
  return googlePhotosJson<GooglePhotosSession>(
    `/api/google-photos/sessions/${encodeURIComponent(sessionId)}`,
    { signal },
  );
}

export async function deleteGooglePhotosSession(sessionId: string): Promise<void> {
  await fetch(`/api/google-photos/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
  }).catch(() => {});
}

export async function fetchGooglePhotosMediaItems(
  sessionId: string,
  opts: { pageSize?: number; pageToken?: string; signal?: AbortSignal } = {},
): Promise<{ items: GooglePhotosMediaItem[]; nextPageToken: string }> {
  const params = new URLSearchParams();
  if (opts.pageSize) params.set('pageSize', String(opts.pageSize));
  if (opts.pageToken) params.set('pageToken', opts.pageToken);
  const query = params.size ? `?${params}` : '';
  return googlePhotosJson(
    `/api/google-photos/sessions/${encodeURIComponent(sessionId)}/items${query}`,
    { signal: opts.signal },
  );
}

export function googlePhotosThumbUrl(sessionId: string, itemId: string): string {
  return `/api/google-photos/sessions/${encodeURIComponent(sessionId)}/items/${encodeURIComponent(itemId)}/media?thumb=1`;
}

export async function downloadGooglePhotosMediaFile(
  sessionId: string,
  itemId: string,
  signal?: AbortSignal,
): Promise<File> {
  const response = await fetch(
    `/api/google-photos/sessions/${encodeURIComponent(sessionId)}/items/${encodeURIComponent(itemId)}/media`,
    { cache: 'no-store', signal },
  );
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(
      body?.error?.message || `Google 포토 이미지를 불러오지 못했어요 (HTTP ${response.status})`,
    );
  }
  const contentType = (response.headers.get('content-type') || 'image/jpeg')
    .split(';')[0]
    .trim()
    .toLowerCase();
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[contentType];
  if (!ext) throw new Error('지원하지 않는 이미지 형식이에요 (JPG, PNG, WebP 지원)');
  const rawName = response.headers.get('x-media-filename');
  let filename = `google-photo.${ext}`;
  if (rawName) {
    try {
      const decoded = decodeURIComponent(rawName).replace(/\.[^.]+$/, '');
      if (decoded) filename = `${decoded}.${ext}`;
    } catch {
      // Keep default filename
    }
  }
  const blob = await response.blob();
  return new File([blob], filename, { type: contentType });
}

export function useGooglePhotosStatus() {
  const [status, setStatus] = useState<GooglePhotosStatus | null>(cachedStatus);
  const [loading, setLoading] = useState(!cachedStatus);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const next = await fetchGooglePhotosStatus();
      setStatus(next);
    } catch (err) {
      setError((err as Error).message || 'Google 포토 연결 상태를 확인하지 못했어요');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const onUpdate = (next: GooglePhotosStatus | null) => setStatus(next);
    listeners.add(onUpdate);
    const controller = new AbortController();
    fetchGooglePhotosStatus(controller.signal)
      .then((next) => {
        setStatus(next);
        setError('');
      })
      .catch((err) => {
        if ((err as Error).name !== 'AbortError') {
          setError((err as Error).message || 'Google 포토 연결 상태를 확인하지 못했어요');
        }
      })
      .finally(() => setLoading(false));
    return () => {
      controller.abort();
      listeners.delete(onUpdate);
    };
  }, []);

  return { status, loading, error, refresh };
}
