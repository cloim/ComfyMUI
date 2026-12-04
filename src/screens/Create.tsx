import { useState } from 'react';
import { Trash2, ListOrdered } from 'lucide-react';
import { useStudio, useStudioSelector } from '../studio';
import type { Job } from '../domain';
import { selectPreviewJob } from '../preview';
import { Modal, IconButton } from '../components/ui';
import { Result } from '../components/Result';
import { WorkflowRunner } from '../components/WorkflowRunner';

// The create screen runs ComfyUI workflows saved on the server. A new kind of generation
// is made as a workflow in ComfyUI, so it can be used there and here alike.
export default function Create() {
  return (
    <div className="mx-auto flex w-full max-w-[1240px] flex-col gap-4 px-4 py-4 sm:px-5 lg:flex-row lg:gap-5 lg:px-6 lg:py-5">
      <div className="flex min-w-0 flex-1 flex-col gap-3.5">
        <WorkflowRunner />
      </div>
      <aside className="min-w-0 lg:sticky lg:top-0 lg:w-[37%] lg:self-start">
        <PreviewPanel />
      </aside>
    </div>
  );
}

// The preview starts empty on each page load: it shows what was made since then, and work
// that was still in progress, until it ends. Earlier results stay in the history.
const pageLoadedAt = Date.now();
const resumed = new Set<string>();
function thisVisit(job: Job) {
  if (['submitting', 'queued', 'running'].includes(job.status)) resumed.add(job.id);
  return job.createdAt >= pageLoadedAt || resumed.has(job.id);
}

function PreviewPanel() {
  const jobs = useStudioSelector((state) => state.jobs);
  const visit = jobs.filter(thisVisit);
  const current = selectPreviewJob(visit);
  const lastComplete = visit.find(
    (j) =>
      j.status === 'complete' &&
      (j.video ? Boolean(j.videos?.length) : j.images.length > 0 || Boolean(j.text)),
  );
  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-line bg-white p-3.5 sm:p-4">
      <Result
        key={current?.id || 'sample'}
        job={current}
        fallback={lastComplete}
        video={Boolean(current?.video)}
      />
    </div>
  );
}
// Queue management remains in the create screen top bar.
export function QueueControls() {
  const { serverQueue, removeFromQueue, clearQueue } = useStudio();
  const [showQueue, setShowQueue] = useState(false);
  return (
    <>
      <div className="flex min-w-0 items-center gap-1.5">
        {serverQueue.length > 0 && (
          <button
            className="btn-secondary relative flex shrink-0 items-center gap-1.5 px-2.5"
            onClick={() => setShowQueue(true)}
            aria-label="기기 내 대기열 보기"
          >
            <ListOrdered size={15} />
            <span className="hidden sm:inline">대기열</span>
            <span className="rounded-full bg-olive px-1.5 py-0.5 text-2xs font-bold text-white">
              {serverQueue.length}
            </span>
          </button>
        )}
      </div>

      <Modal
        title={`서버 대기열 (${serverQueue.length}개)`}
        open={showQueue}
        onClose={() => setShowQueue(false)}
        onCancel={() => setShowQueue(false)}
        footer={
          <>
            {serverQueue.length > 0 && (
              <button
                className="btn-secondary text-red-700"
                data-modal-no-cancel
                onClick={() => {
                  void clearQueue();
                  setShowQueue(false);
                }}
              >
                <Trash2 size={14} />
                대기열 모두 취소
              </button>
            )}
            <button className="btn-primary" onClick={() => setShowQueue(false)}>
              닫기
            </button>
          </>
        }
      >
        {serverQueue.length === 0 ? (
          <p className="p-4 text-center text-xs text-muted">대기 중인 작업이 없어요</p>
        ) : (
          <div className="flex flex-col gap-2.5">
            <p className="text-xs text-muted">
              ComfyUI 서버 대기열에 등록된 작업입니다. PWA 창을 최소화하거나 닫아도 서버에서 계속
              생성돼요.
            </p>
            <div className="flex max-h-[360px] flex-col gap-1.5 overflow-y-auto pr-1">
              {serverQueue.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2.5 rounded-lg border border-line bg-paper p-2.5 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-ink">
                      {item.settings.positive || '(프롬프트 없음)'}
                    </p>
                    <p className="mt-0.5 truncate text-2xs text-muted">
                      {item.settings.workflowName?.replace(/\.json$/i, '') || item.settings.model} |
                      Seed {item.settings.seed}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <IconButton
                      icon={Trash2}
                      danger
                      onClick={() => void removeFromQueue(item.id)}
                      label="대기 취소"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
