const CACHE = '__CACHE_VERSION__';
const SHELL = __PRECACHE__;
// The Korean font is split into over a hundred files and a page uses a few of them, so each
// is kept the first time it is needed instead of downloading all of them on install.
const ON_DEMAND = __ON_DEMAND__;
const THUMB_CACHE = 'comfymui-thumbs-v2';
const MAX_THUMBS = 150;

async function trimCache(name, max) {
  try {
    const c = await caches.open(name);
    const keys = await c.keys();
    if (keys.length > max) {
      await Promise.all(keys.slice(0, keys.length - max).map((k) => c.delete(k)));
    }
  } catch {
    /* Ignore cache trimming failures in restricted environments */
  }
}

self.addEventListener('install', event => {
  self.skipWaiting();
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)));
});

self.addEventListener('activate', event => event.waitUntil(
  caches.keys().then(keys => Promise.all(
    keys
      .filter(key => key.startsWith('comfymui-') && key !== CACHE && key !== THUMB_CACHE)
      .map(key => caches.delete(key))
  )).then(() => self.clients.claim())
));

self.addEventListener('message', event => { if (event.data?.type === 'SKIP_WAITING') self.skipWaiting(); });

async function handleShareTarget(request) {
  try {
    const formData = await request.formData();
    const files = formData
      .getAll('images')
      .filter((entry) => entry && typeof entry === 'object' && 'arrayBuffer' in entry && entry.size > 0);
    const title = String(formData.get('title') || '').trim();
    const sharedUrl = String(formData.get('url') || '').trim();
    const sharedText = String(formData.get('text') || '').trim();
    let saved = 0;
    let skipped = 0;
    let failed = 0;
    let reason = '';

    if (files.length > 0) {
      for (const file of files) {
        const params = new URLSearchParams({ collection: '모바일 공유' });
        const name = (file.name || title || '').replace(/\.[^.]+$/, '').trim();
        if (name) params.set('title', name);
        const res = await fetch(`/api/references?${params}`, {
          method: 'POST',
          headers: { 'Content-Type': file.type || 'application/octet-stream' },
          body: file,
        });
        if (res.ok) {
          const body = await res.json().catch(() => ({}));
          if (body.deduplicated) skipped += 1;
          else saved += 1;
        } else {
          failed += 1;
          const err = await res.json().catch(() => ({}));
          reason = err?.error?.message || reason;
        }
      }
      if (!saved && !skipped) {
        const msg = encodeURIComponent(reason || '공유된 이미지를 보관함에 저장하지 못했어요');
        return Response.redirect(`/create?shared=error&message=${msg}`, 303);
      }
      return Response.redirect(
        `/create?shared=ok&saved=${saved}&skipped=${skipped}&failed=${failed}`,
        303,
      );
    }

    const linkSource = sharedUrl || sharedText;
    if (linkSource) {
      const res = await fetch('/api/references', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: linkSource, title, collection: '모바일 공유' }),
      });
      if (res.ok) {
        const body = await res.json().catch(() => ({}));
        return Response.redirect(
          `/create?shared=ok&saved=${body.deduplicated ? 0 : 1}&skipped=${body.deduplicated ? 1 : 0}`,
          303,
        );
      }
      const err = await res.json().catch(() => ({}));
      const msg = encodeURIComponent(err?.error?.message || '공유된 링크에서 이미지를 가져오지 못했어요');
      return Response.redirect(`/create?shared=error&message=${msg}`, 303);
    }

    return Response.redirect(
      `/create?shared=error&message=${encodeURIComponent('공유된 이미지나 링크를 찾지 못했어요')}`,
      303,
    );
  } catch {
    return Response.redirect(
      `/create?shared=error&message=${encodeURIComponent('공유 이미지를 저장하는 중 오류가 발생했어요')}`,
      303,
    );
  }
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (
    event.request.method === 'POST' &&
    url.origin === self.location.origin &&
    url.pathname === '/share-target'
  ) {
    event.respondWith(handleShareTarget(event.request));
    return;
  }

  const isThumb = url.pathname === '/comfy/thumb' || url.pathname === '/comfy-thumb';

  // Only bundled app resources and thumbnails enter the cache. API traffic and raw generated images never do.
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/comfy') && !isThumb) return;

  if (isThumb) {
    event.respondWith(
      caches.open(THUMB_CACHE).then(async (cache) => {
        const hit = await cache.match(event.request);
        if (hit) return hit;
        try {
          const res = await fetch(event.request);
          if (res.ok) {
            await cache.put(event.request, res.clone());
            void trimCache(THUMB_CACHE, MAX_THUMBS);
          }
          return res;
        } catch (e) {
          if (hit) return hit;
          throw e;
        }
      })
    );
    return;
  }

  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() => caches.match('/index.html')));
  } else if (SHELL.includes(url.pathname)) {
    event.respondWith(caches.match(event.request).then(hit => hit || fetch(event.request)));
  } else if (ON_DEMAND.includes(url.pathname)) {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const hit = await cache.match(event.request);
        if (hit) return hit;
        const res = await fetch(event.request);
        if (res.ok) event.waitUntil(cache.put(event.request, res.clone()).catch(() => {}));
        return res;
      })
    );
  }
});
