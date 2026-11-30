import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { choices, prepareAutomaticProfile, validateTemplateGraph } from './workflow-template.mjs';
import { profileManager } from './profile-manager.mjs';

const repository = 'https://raw.githubusercontent.com/Comfy-Org/workflow_templates';
const normalize = (value) =>
  String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
const fileName = (value) => String(value).replaceAll('\\', '/').split('/').pop();
const builtin = (name) => {
  const n = name.replaceAll('\\', '/');
  const fluxVersion = /flux[ ._-]?(\d+)/i.exec(n)?.[1];
  if (/klein/i.test(n) || (fluxVersion && fluxVersion !== '1')) return false;
  return (
    /flux|krea[ ._-]?2|moss|qwen[_ .-]?(?:image[_ .-]?)?2[._-]?1|ltx[ ._-]?2|redgraft/i.test(n) ||
    /^(?!.*minimax[ ._-]?h3[ ._\/-]?image).*minimax[ ._-]?h3/i.test(n)
  );
};

export function installedModels(info) {
  const models = new Map();
  for (const [loader, node] of Object.entries(info)) {
    if (node.api_node || !node.output?.includes('MODEL')) continue;
    for (const [field, spec] of Object.entries(node.input?.required || {})) {
      if (!['unet_name', 'ckpt_name', 'model_name'].includes(field)) continue;
      for (const name of choices(spec)) {
        if (
          typeof name !== 'string' ||
          !/\.(safetensors|gguf|ckpt|pth|bin)$/i.test(name) ||
          builtin(name)
        )
          continue;
        if (!models.has(name)) models.set(name, { name, loader, field });
      }
    }
  }
  return [...models.values()];
}

export function matchingTemplates(index, model) {
  const key = normalize(model.baseModel);
  const name = normalize(model.name);
  const scored = index
    .flatMap((group) => group.templates || [])
    .map((template) => ({
      ...template,
      models: (template.models || []).filter((base, _index, models) => {
        const key = normalize(base);
        if (['none', 'stability', 'comfyorg', 'blackforestlabs', 'lightricks'].includes(key))
          return false;
        return !models.some(
          (other) => normalize(other) !== key && normalize(other).startsWith(key),
        );
      }),
    }))
    .filter(
      (template) =>
        template.openSource === true &&
        ['image', 'video'].includes(template.mediaType) &&
        /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/i.test(template.name) &&
        !template.name.startsWith('api_') &&
        (template.models || []).some((base) => {
          const token = normalize(base);
          return (
            token.length >= 4 && (token === key || key.includes(token) || name.includes(token))
          );
        }),
    )
    .map((template) => ({
      template,
      score: Math.max(
        ...template.models.map((base) => {
          const token = normalize(base);
          return token === key
            ? 1000 + token.length
            : token.length >= 4 && key.includes(token)
              ? 500 + token.length
              : token.length >= 4 && name.includes(token)
                ? token.length
                : 0;
        }),
      ),
    }));
  const strongest = Math.max(0, ...scored.map((entry) => entry.score));
  return scored
    .filter((entry) => entry.score === strongest)
    .map((entry) => entry.template)
    .sort((a, b) => {
      const score = (t) =>
        (t.io?.inputs?.length || 0) * 10 + (/text_to|t2[iv]|simple|turbo/.test(t.name) ? -2 : 0);
      return score(a) - score(b) || a.name.localeCompare(b.name);
    })
    .slice(0, 8);
}

// One service per fixed ComfyUI server. Template files are inert JSON and all nodes
// and dependencies must already be installed. This never installs code or weights.
export function automaticProfileService(
  upstream,
  {
    fetcher = fetch,
    cacheDir = resolve('data/generation-profiles'),
    enabled = true,
    now = Date.now,
  } = {},
) {
  const cacheFile = join(
    cacheDir,
    createHash('sha256').update(upstream).digest('hex').slice(0, 20) + '.json',
  );
  let state = { profiles: [], pending: [], scanning: false, error: '', revision: '' };
  let info,
    signature = '',
    completedSignature = '',
    checkedAt = 0,
    pending,
    indexCache,
    observedAt = 0,
    schemaPending;
  const management = profileManager(cacheFile.replace(/\.json$/, '.managed.json'), () => info);
  async function managedStatus() {
    await loaded;
    await management.ingest(state.profiles);
    return {
      ...state,
      ...(await management.snapshot()),
      ready: Boolean(info),
    };
  }
  const loaded = readFile(cacheFile, 'utf8')
    .then((raw) => {
      const saved = JSON.parse(raw);
      if (saved.version === 1 && Array.isArray(saved.profiles)) {
        state.profiles = saved.profiles;
        state.revision = saved.revision || '';
      }
    })
    .catch(() => {});
  async function json(url) {
    const response = await fetcher(url, {
      signal: AbortSignal.timeout(20000),
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`자동 프로필 조회 실패 (${response.status})`);
    const raw = await response.text();
    if (raw.length > 8_000_000) throw new Error('템플릿 크기를 확인해 주세요');
    return JSON.parse(raw);
  }
  async function scan() {
    await loaded;
    const currentInfo = info;
    const currentSignature = signature;
    const models = installedModels(currentInfo);
    const profiles = [];
    const waiting = [];
    // Revalidate cached definitions even when official templates are unreachable.
    for (const profile of state.profiles) {
      if (!models.some((m) => profile.models?.some((p) => p.name === m.name))) continue;
      try {
        validateTemplateGraph(profile.graph, currentInfo);
        profiles.push(profile);
      } catch {
        /* Rebuild below. */
      }
    }
    state = { ...state, profiles, pending: [], scanning: true, error: '' };
    try {
      const unresolved = models.filter(
        (m) => !profiles.some((p) => p.models.some((entry) => entry.name === m.name)),
      );
      if (unresolved.length) {
        const metadata = [];
        try {
          for (let page = 1; page <= 25; page++) {
            const result = await json(
              `${upstream}/api/lm/checkpoints/list?page=${page}&page_size=200&sort_by=name`,
            );
            metadata.push(...(result.items || []));
            if (!result.items?.length || page >= (result.total_pages || 1)) break;
          }
        } catch {
          /* Filename and base folder remain available without the manager. */
        }
        if (!indexCache || now() - indexCache.at > 6 * 3600_000) {
          const commit = await json(
            'https://api.github.com/repos/Comfy-Org/workflow_templates/commits/main',
          );
          if (!/^[a-f0-9]{40}$/.test(commit.sha))
            throw new Error('공식 템플릿 버전을 확인해 주세요');
          indexCache = {
            revision: commit.sha,
            index: await json(`${repository}/${commit.sha}/templates/index.json`),
            at: now(),
            documents: new Map(),
          };
        }
        state.revision = indexCache.revision;
        for (const model of unresolved) {
          const matches = metadata.filter(
            (item) => fileName(item.file_name) === fileName(model.name),
          );
          model.baseModel =
            matches.length === 1 && matches[0].base_model
              ? matches[0].base_model
              : model.name.replaceAll('\\', '/').split('/').slice(0, -1).pop() ||
                fileName(model.name).replace(/\.[^.]+$/, '');
          const templates = matchingTemplates(indexCache.index, model);
          let reason = '이 모델에 맞는 공식 로컬 템플릿을 기다리고 있어요';
          for (const template of templates) {
            try {
              if (!indexCache.documents.has(template.name))
                indexCache.documents.set(
                  template.name,
                  await json(
                    `${repository}/${indexCache.revision}/templates/${template.name}.json`,
                  ),
                );
              const profile = prepareAutomaticProfile(
                indexCache.documents.get(template.name),
                template,
                model,
                currentInfo,
                indexCache.revision,
              );
              profiles.push(profile);
              reason = '';
              break;
            } catch (error) {
              reason = error.message;
            }
          }
          if (reason) waiting.push({ name: model.name, reason });
        }
      }
      await mkdir(cacheDir, { recursive: true });
      await writeFile(
        cacheFile + '.tmp',
        JSON.stringify({ version: 1, revision: state.revision, profiles }),
      );
      await rename(cacheFile + '.tmp', cacheFile);
    } catch (error) {
      state.error = error.message;
      for (const model of models)
        if (!profiles.some((p) => p.models.some((m) => m.name === model.name)))
          waiting.push({ name: model.name, reason: '공식 템플릿 연결을 다시 확인할 예정이에요' });
    } finally {
      state = { ...state, profiles, pending: waiting, scanning: false };
      completedSignature = currentSignature;
      checkedAt = now();
    }
  }
  function schedule(force = false) {
    if (
      !enabled ||
      !info ||
      pending ||
      (!force && completedSignature === signature && now() - checkedAt < 6 * 3600_000)
    )
      return pending;
    state.scanning = true;
    pending = scan().finally(() => {
      pending = undefined;
      if (signature !== completedSignature) schedule();
    });
    return pending;
  }
  function observe(data) {
    if (!data || !Object.values(data).some((node) => node?.input)) return;
    info = data;
    observedAt = now();
    signature = createHash('sha256').update(JSON.stringify(data)).digest('hex');
    schedule();
  }
  return {
    observe,
    async refresh() {
      await schedule(true);
      return state;
    },
    async status() {
      await loaded;
      schedule();
      return state;
    },
    middleware: async (req, res, next) => {
      const url = new URL(req.url || '/', 'http://localhost');
      if (!['/api/generation-profiles', '/api/generation-profiles/manage'].includes(url.pathname))
        return next();
      if (req.method !== 'GET' && req.method !== 'POST') return next();
      const send = (status, body) => {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify(body));
      };
      try {
        if (req.method === 'POST') {
          if (url.pathname !== '/api/generation-profiles/manage') return next();
          const origin = req.headers.origin;
          const host = req.headers.host;
          if (
            origin &&
            new URL(origin).host !== host &&
            new URL(origin).host !==
              String(req.headers['x-forwarded-host'] || '')
                .split(',')[0]
                .trim()
          )
            return send(403, { error: { message: '같은 앱에서 프로필을 관리해 주세요' } });
          if (!/^application\/json\b/i.test(req.headers['content-type'] || ''))
            return send(415, { error: { message: 'JSON 형식으로 요청해 주세요' } });
          let body = req.body;
          if (!body) {
            let length = 0;
            const chunks = [];
            for await (const chunk of req) {
              length += chunk.length;
              if (length > 2_000_000)
                return send(413, { error: { message: '2MB 이하의 프로필을 가져와 주세요' } });
              chunks.push(chunk);
            }
            body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          }
          if (!body || typeof body.action !== 'string')
            throw new Error('프로필 관리 작업을 선택해 주세요');
          if (body.action === 'refresh') {
            const fresh = await json(`${upstream}/object_info`);
            observe(fresh);
            indexCache = undefined;
            schedule(true);
            return send(200, await managedStatus());
          }
          await loaded;
          if (!info) observe(await json(`${upstream}/object_info`));
          await management.ingest(state.profiles);
          const result = await management.apply(body.action, body);
          return send(200, { ...(await managedStatus()), result });
        }
        if (url.pathname !== '/api/generation-profiles') return next();
        await loaded;
        if (enabled && (!info || now() - observedAt >= 60000) && !schemaPending) {
          schemaPending = json(`${upstream}/object_info`)
            .then(observe)
            .catch(() => {})
            .finally(() => {
              schemaPending = undefined;
            });
        }
        // The object-info middleware is the single source of installed schemas.
        schedule(url.searchParams.get('refresh') === '1');
        send(200, await managedStatus());
      } catch (error) {
        send(400, { error: { message: error.message } });
      }
    },
  };
}
