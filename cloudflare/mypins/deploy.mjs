import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import worker from './src/index.js';

const root = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(root, '.cloudflare/output/v1');
const workerDir = join(outDir, 'workers/default');
const assetsDir = join(workerDir, 'assets');

rmSync(resolve(root, '.cloudflare'), { recursive: true, force: true });
mkdirSync(assetsDir, { recursive: true });

writeFileSync(
  join(outDir, 'config.json'),
  JSON.stringify({ producer: { name: 'cf', version: '1.0.0-rc.1' }, buildContext: { isPreview: false } }),
  'utf8',
);
writeFileSync(
  join(workerDir, 'worker.config.json'),
  JSON.stringify({
    name: 'mypins',
    compatibilityDate: '2026-12-01',
    assets: { htmlHandling: 'drop-trailing-slash', notFoundHandling: '404-page' },
    domains: ['mypins.cloimism.com'],
  }),
  'utf8',
);

const routes = [
  ['/', 'index.html'],
  ['/privacy', 'privacy/index.html'],
  ['/terms', 'terms/index.html'],
  ['/favicon.svg', 'favicon.svg'],
  ['/robots.txt', 'robots.txt'],
  ['/404', '404.html'],
];

for (const [routePath, relFile] of routes) {
  const res = await worker.fetch(new Request(`https://mypins.cloimism.com${routePath}`));
  const body = await res.text();
  const target = join(assetsDir, relFile);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, body, 'utf8');
}

const profile = process.env.CLOUDFLARE_AUTH_PROFILE || 'cloim';
const result = spawnSync('cf', ['deploy', '--prebuilt', '--profile', profile], {
  cwd: root,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
process.exit(result.status ?? 1);
