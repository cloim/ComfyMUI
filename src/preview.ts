import type { Job } from './domain';

export function parseBinaryPreview(buffer: ArrayBuffer): { mime: string; blob: Blob } | null {
  if (buffer.byteLength <= 8) return null;
  const view = new DataView(buffer);
  const eventType = view.getUint32(0, false);
  if (eventType !== 1) return null; // 1 is PREVIEW_IMAGE in ComfyUI BinaryEventTypes
  const imageFormat = view.getUint32(4, false);
  const mime = imageFormat === 2 ? 'image/png' : 'image/jpeg';
  const imageBytes = buffer.slice(8);
  const blob = new Blob([imageBytes], { type: mime });
  return { mime, blob };
}

// During multi-run batches, show the job currently running on the server; if none has
// started running yet, show the oldest queued/submitting job (next in ComfyUI's FIFO queue);
// otherwise show the newest job.
export function selectPreviewJob(visit: Job[]): Job | undefined {
  const running = visit.find((j) => j.status === 'running');
  if (running) return running;
  for (let i = visit.length - 1; i >= 0; i--) {
    if (visit[i].status === 'queued' || visit[i].status === 'submitting') return visit[i];
  }
  return visit[0];
}
