import { expect, it } from 'vitest';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import sharp from 'sharp';
import { defaults, buildWorkflow, validateAgainstServer, type ObjectInfo } from '../../src/domain';
import { catalog, selectModel, validateSelection } from '../../src/models';

// Read-only contract verification against the connected ComfyUI. No prompt is queued.
it('설치된 MiniMax H3 모델과 실제 서버 노드 계약으로 생성 그래프를 검증한다', async () => {
  const configured = existsSync('.env')
    ? readFileSync('.env', 'utf8')
        .split(/\r?\n/)
        .find((line) => line.startsWith('COMFY_URL='))
        ?.slice('COMFY_URL='.length)
        .trim()
        .replace(/^["']|["']$/g, '')
    : undefined;
  const base = process.env.COMFY_URL || configured || 'http://127.0.0.1:8188';
  const response = await fetch(`${base.replace(/\/$/, '')}/object_info`, {
    signal: AbortSignal.timeout(15000),
  });
  expect(response.ok).toBe(true);
  const info: ObjectInfo = await response.json();
  const installed = catalog(info).filter((entry) => entry.family === 'minimax_h3');
  expect(installed.length).toBeGreaterThanOrEqual(2);
  for (const entry of installed) {
    const s = { ...selectModel(defaults, entry, info), positive: 'A quiet harbor at dawn.' };
    validateSelection(s, info);
    validateAgainstServer(buildWorkflow(s), info);
    validateAgainstServer(
      buildWorkflow({
        ...s,
        firstFrame: {
          base,
          image: { filename: 'contract-check.png', subfolder: '', type: 'input' },
        },
      }),
      info,
    );
    console.log(`${entry.name}: 인코더, 영상 VAE, 오디오 VAE와 생성 노드 계약 확인`);
  }
});

// Opt in explicitly with H3_RENDER_SMOKE=1; a normal contract check stays read-only.
for (const reference of [false, true])
  it.runIf(process.env.H3_RENDER_SMOKE === '1')(
    `실제 GPU에서 H3 ${reference ? 'Ref2VA' : 'FL2VA'}의 최소 영상과 MP4 저장을 확인한다`,
    async () => {
      const configured = existsSync('.env')
        ? readFileSync('.env', 'utf8')
            .split(/\r?\n/)
            .find((line) => line.startsWith('COMFY_URL='))
            ?.slice('COMFY_URL='.length)
            .trim()
            .replace(/^["']|["']$/g, '')
        : undefined;
      const base = (process.env.COMFY_URL || configured || 'http://127.0.0.1:8188').replace(
        /\/$/,
        '',
      );
      const queue = await (await fetch(`${base}/queue`)).json();
      expect(
        queue.queue_running.length + queue.queue_pending.length,
        '서버가 대기 상태일 때 검사합니다',
      ).toBe(0);
      const info: ObjectInfo = await (await fetch(`${base}/object_info`)).json();
      const entry = catalog(info).find(
        (entry) =>
          entry.family === 'minimax_h3' && (reference ? /ref2va/i : /fl2va/i).test(entry.name),
      )!;
      expect(entry).toBeTruthy();
      const settings = {
        ...selectModel(defaults, entry, info),
        width: 256,
        height: 256,
        seconds: 1,
        steps: 1,
        audio: reference,
        seed: 42,
        random: false,
        positive: 'A red ceramic teapot on a wooden table.',
      };
      if (reference) {
        const png = await sharp({
          create: { width: 256, height: 256, channels: 3, background: '#a74432' },
        })
          .png()
          .toBuffer();
        const upload = new FormData();
        upload.append(
          'image',
          new Blob([new Uint8Array(png)], { type: 'image/png' }),
          `h3-smoke-${crypto.randomUUID()}.png`,
        );
        upload.append('subfolder', 'h3-smoke');
        upload.append('type', 'input');
        const uploaded = await fetch(`${base}/upload/image`, { method: 'POST', body: upload });
        expect(uploaded.ok).toBe(true);
        const photo = await uploaded.json();
        Object.assign(settings, {
          firstFrame: {
            base,
            image: { filename: photo.name, subfolder: photo.subfolder, type: photo.type },
          },
        });
      }
      const suffix = reference ? '-ref' : '';
      const graph = buildWorkflow(settings);
      const requestId = crypto.randomUUID();
      graph['18'].inputs.filename_prefix = `video/ComfyMUI_h3_smoke_${requestId}`;
      validateAgainstServer(graph, info);
      mkdirSync('docs/h3-reference', { recursive: true });
      const response = await fetch(`${base}/prompt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: graph,
          client_id: `h3-smoke-${requestId}`,
          extra_data: { extra_pnginfo: { comfymui_settings: settings } },
        }),
      });
      const submission = await response.json();
      writeFileSync(
        `docs/h3-reference/render${suffix}-submission.json`,
        JSON.stringify(submission, null, 2),
      );
      expect(response.ok, JSON.stringify(submission)).toBe(true);
      console.log(`H3 최소 생성 요청: ${submission.prompt_id}`);
      const started = Date.now();
      let item: any;
      while (Date.now() - started < 840000) {
        await new Promise((resolve) => setTimeout(resolve, 5000));
        const history = await (await fetch(`${base}/history/${submission.prompt_id}`)).json();
        item = history[submission.prompt_id];
        console.log(
          `H3 ${Math.round((Date.now() - started) / 1000)}초: ${item?.status?.status_str || '생성 중'}`,
        );
        if (item?.status?.completed || item?.status?.status_str === 'error') break;
      }
      writeFileSync(
        `docs/h3-reference/render${suffix}-history.json`,
        JSON.stringify(item || { timeout: true }, null, 2),
      );
      expect(item?.status?.status_str, JSON.stringify(item?.status?.messages)).toBe('success');
      const file = item.outputs['18'].images?.[0] || item.outputs['18'].videos?.[0];
      expect(file?.filename).toMatch(/\.mp4$/);
      const video = await fetch(`${base}/view?${new URLSearchParams(file)}`);
      expect(video.ok).toBe(true);
      const bytes = Buffer.from(await video.arrayBuffer());
      expect(bytes.length).toBeGreaterThan(1000);
      writeFileSync(`docs/h3-reference/render${suffix}-smoke.mp4`, bytes);
    },
  );
