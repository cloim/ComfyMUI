import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { openStateDb } from './state-db.mjs';
import { stateApi, sameStateOrigin, stateApiMiddleware, SHARED_API_PATH } from './state-api.mjs';
import { objectInfoMiddleware } from './object-info.mjs';
import { imageUrlImportMiddleware } from './image-url-import.mjs';
import { createThumbnails } from './thumbnails.mjs';
// With STATE_URL the dev server uses the Docker app server (see server.mjs) instead of
// its own database, so it shows the same state and history as the Docker app.
const stateUrl = process.env.STATE_URL?.replace(/\/+$/, '') || '';
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'dev-thumbnail-proxy',
      async configureServer(server) {
        const upstream = process.env.COMFY_URL || 'http://127.0.0.1:8188';
        server.middlewares.use(imageUrlImportMiddleware({ sameOrigin: sameStateOrigin }));
        if (stateUrl) {
          server.middlewares.use(objectInfoMiddleware(upstream, { prewarm: true }));
          return;
        }
        if (process.env.STATE_TEST_SOURCE !== '1') {
          const db = await openStateDb(
            process.env.DATABASE_URL || process.env.STATE_DB || resolve('data/pglite'),
          );
          const api = stateApi(db, { upstream, sameOrigin: sameStateOrigin });
          server.middlewares.use(stateApiMiddleware(api));
          server.httpServer?.once('close', () => {
            api.close();
            db.close();
          });
        }
        server.middlewares.use(objectInfoMiddleware(upstream, { prewarm: true }));
        const thumbnails = createThumbnails({
          dir: resolve(process.env.THUMB_CACHE_DIR || '.cache/thumbnails'),
          upstream,
          sameOrigin: sameStateOrigin,
        });
        server.middlewares.use((req, res, next) => {
          if (!/^\/(?:comfy\/thumb|comfy-thumb)(?:\?|$)/.test(req.url || '')) return next();
          void thumbnails.handler(req, res);
        });
      },
    },
    {
      name: 'offline-app-shell',
      writeBundle(_options, bundle) {
        const files = [
          '/index.html',
          '/icon.svg',
          '/icon-192.png',
          '/icon-512.png',
          '/manifest.webmanifest',
          ...Object.keys(bundle)
            .filter((p) => p.startsWith('assets/'))
            .map((p) => '/' + p),
        ];
        const isFont = (path: string) => /\.woff2?$/.test(path);
        const hash = createHash('sha256').update(readFileSync('public/sw.js'));
        for (const path of files) hash.update(path).update(readFileSync('dist' + path));
        const version = hash.digest('hex').slice(0, 12);
        const sw = readFileSync('public/sw.js', 'utf8')
          .replace('__CACHE_VERSION__', `comfymui-${version}`)
          .replace('__PRECACHE__', JSON.stringify(files.filter((path) => !isFont(path))))
          .replace('__ON_DEMAND__', JSON.stringify(files.filter(isFont)));
        writeFileSync('dist/sw.js', sw);
      },
    },
  ],
  server: {
    proxy: {
      // Listed first: Vite uses the first matching entry, and /comfy/thumb is shared.
      ...(stateUrl
        ? { [SHARED_API_PATH.source]: { target: stateUrl, changeOrigin: true, xfwd: true } }
        : {}),
      '/comfy': {
        target: process.env.COMFY_URL || 'http://127.0.0.1:8188',
        changeOrigin: true,
        ws: true,
        rewrite: (p) => p.replace(/^\/comfy/, ''),
        configure(proxy) {
          const rewriteOrigin = (
            outgoing: { setHeader: (key: string, value: string) => void },
            req: { headers: { origin?: string; host?: string } },
          ) => {
            if (!req.headers.origin) return;
            try {
              if (new URL(req.headers.origin).host === req.headers.host)
                outgoing.setHeader(
                  'Origin',
                  new URL(process.env.COMFY_URL || 'http://127.0.0.1:8188').origin,
                );
            } catch {
              /* Keep an invalid origin for the backend to reject. */
            }
          };
          proxy.on('proxyReq', rewriteOrigin);
          proxy.on('proxyReqWs', rewriteOrigin);
        },
      },
    },
  },
});
