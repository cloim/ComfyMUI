import { useState, type ReactNode } from 'react';
import {
  Download,
  RotateCcw,
  Image,
  ArrowUpRight,
  Clock3,
  Pin,
  Sparkles,
  Share2,
  Trash2,
  ImageDown,
  Copy,
  Check,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { type Job, jobFile as resultFile, jobSize } from '../domain';
import { classifyJobError, jobStageLabel } from '../job-recovery';
import { imageUrl } from '../api';
import { useStudio } from '../studio';
import { calculateRemainingEstimate, jobsAhead } from '../estimate';
import { IconButton, Spinner, Modal } from './ui';
import { ImageViewer } from './ImageViewer';
import { SetPreviewModal } from './SetPreviewModal';
import { copyText } from '../clipboard';
// `fallback` is the latest completed job, shown while `job` has no image yet (running, failed or cancelled).
// `video` sets the empty state copy before the first job.
export function Result({
  job,
  fallback,
  compact = false,
  heading,
  onDelete,
  video = false,
}: {
  job?: Job;
  fallback?: Job;
  compact?: boolean;
  heading?: ReactNode;
  onDelete?: () => void;
  video?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const [imageRetry, setImageRetry] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [previewModalOpen, setPreviewModalOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const {
    notify,
    cancel,
    generate,
    busy,
    openWorkflowRun,
    rerunWorkflow,
    sendImageToWorkflow,
    shareImage,
    jobs,
    reconnect,
    checkSubmission,
    recordJobSize,
  } = useStudio();
  // The size of the shown file as loaded, which a workflow job only knows this way.
  const [measured, setMeasured] = useState<{ src: string; width: number; height: number } | null>(
    null,
  );
  // A run that needs a confirmation first: a retry that may duplicate a request, or a
  // smaller retry after running out of memory.
  const [plan, setPlan] = useState<{
    title: string;
    warning: string;
    uncertain?: boolean;
    run: () => Promise<unknown>;
  } | null>(null);
  const active = job && ['submitting', 'queued', 'running'].includes(job.status);
  const queuedCount = job ? jobsAhead(jobs, job).length : 0;
  const estimate = active && job ? calculateRemainingEstimate(jobs, job, queuedCount) : null;
  const recovery = classifyJobError(job?.error || '');
  async function retry() {
    if (!job || busy || regenerating) return;
    setRegenerating(true);
    try {
      if (job.submissionUncertain) {
        if (!(await checkSubmission(job)))
          setPlan({
            title: '새 요청으로 다시 생성',
            run: () => generate(job.settings),
            warning:
              '기존 요청이 이미 완료됐거나 서버에 남아 있을 수 있어요. 기록을 확인한 뒤 새 요청을 보내세요. 중복 생성될 수 있어요',
            uncertain: true,
          });
      } else await generate(job.settings);
    } catch (error) {
      notify((error as Error).message);
    } finally {
      setRegenerating(false);
    }
  }
  const previewImg = job?.status === 'running' ? job.livePreview || null : null;
  const hasFile = (j?: Job): j is Job => j?.status === 'complete' && Boolean(resultFile(j));
  const hasText = Boolean(job?.status === 'complete' && job.text && !resultFile(job));
  const shown = hasText ? undefined : hasFile(job) ? job : hasFile(fallback) ? fallback : undefined;
  const showingFallback = Boolean(shown && shown !== job);
  const shownFile = resultFile(shown);
  const source = shown && shownFile ? imageUrl(shown.base, shownFile) : '';
  const shownVideo = Boolean(shown?.video);
  const isVideo = job ? Boolean(job.video) : video;
  const generatedImage = Boolean(shown) && !shownVideo;
  const canExpand = !active && !imageFailed && generatedImage;
  async function copyText(text: string) {
    try {
      await copyText(text);
      setCopied(true);
      notify('프롬프트를 복사했어요');
      setTimeout(() => setCopied(false), 1800);
    } catch {
      notify('클립보드 복사에 실패했어요. 텍스트를 직접 선택해 복사해 주세요');
    }
  }
  const fromWorkflow = Boolean(job?.settings.workflowName);
  // Records made before workflows replaced the model presets keep their length and steps.
  const clip =
    job?.video && !fromWorkflow && job.settings.seconds
      ? { seconds: job.settings.seconds, fps: job.settings.fps ?? 24 }
      : null;
  // A job can run again only from its graph; records of the model presets have none.
  const rerunnable = Boolean(job?.settings.workflow);
  const run = job?.settings.workflowRun;
  const seeds = Object.values(run?.seeds || {});
  const shownSize = shown ? (measured?.src === source ? measured : jobSize(shown)) : undefined;
  const size = job && job === shown ? shownSize : job && jobSize(job);
  function measure(width: number, height: number) {
    if (!shown || !width || !height) return;
    setMeasured({ src: source, width, height });
    recordJobSize(shown.id, width, height);
  }
  const frameRatio = shownSize
    ? `${shownSize.width} / ${shownSize.height}`
    : compact
      ? '4 / 3'
      : '3 / 4';
  // A saved image goes into the chosen workflow's input image, e.g. an upscale workflow.
  const imageActions = (imageJob: Job) => (
    <Link
      to="/create"
      onClick={(event) => {
        if (!sendImageToWorkflow(imageJob)) event.preventDefault();
      }}
      className="btn-secondary min-w-[112px] flex-1"
    >
      <ImageDown size={14} aria-hidden="true" />
      워크플로에 넣기
    </Link>
  );
  const labels = {
    submitting: '요청을 보내고 있어요',
    queued: '서버에서 순서를 기다려요',
    running: isVideo ? '영상을 만들고 있어요' : '이미지를 만들고 있어요',
    complete: '생성 완료',
    error: '생성을 다시 확인해 주세요',
    cancelled: '생성 취소됨',
  };
  return (
    <div className={`flex min-w-0 flex-col ${compact ? '' : 'gap-3.5'}`}>
      {!compact && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          {heading ?? <h2 className="text-sm font-bold">{job ? '최근 생성' : '생성 결과'}</h2>}
          {job && (
            <span className="flex items-center gap-1.5 text-xs text-muted">
              <Clock3 size={13} />
              {new Date(job.createdAt).toLocaleTimeString('ko-KR', {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
          )}
        </div>
      )}
      {hasText && !active ? (
        <div className="relative rounded-xl border border-line bg-paper p-4">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-ink/80">추출된 프롬프트</span>
            {onDelete && (
              <button
                type="button"
                aria-label="기록 삭제"
                title="기록 삭제"
                onClick={() => onDelete()}
                className="flex h-7 w-7 items-center justify-center rounded-full text-muted transition-colors hover:bg-red-50 hover:text-red-600"
              >
                <Trash2 size={14} aria-hidden="true" />
              </button>
            )}
          </div>
          <p className="max-h-[420px] select-text overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-ink [overflow-wrap:anywhere]">
            {job!.text}
          </p>
        </div>
      ) : (
        <div
          style={{ aspectRatio: frameRatio }}
          className={`group relative overflow-hidden rounded-xl bg-[#d9dfd3] ${compact ? '' : 'max-h-[480px]'}`}
        >
        {!active && !previewImg && !source && (
          <div className="absolute inset-0 flex items-center justify-center p-4 text-center text-xs text-muted">
            {isVideo ? '아직 생성한 영상이 없어요' : '아직 생성한 이미지가 없어요'}
          </div>
        )}
        {!previewImg && source && shownVideo && (
          <video
            key={`${source}-${imageRetry}`}
            aria-label={showingFallback ? '직전에 생성한 영상' : '생성한 영상'}
            src={source}
            width={shownSize?.width}
            height={shownSize?.height}
            controls={!active}
            playsInline
            preload="metadata"
            onError={() => setImageFailed(true)}
            onLoadedData={() => setImageFailed(false)}
            onLoadedMetadata={(e) =>
              measure(e.currentTarget.videoWidth, e.currentTarget.videoHeight)
            }
            className={`h-full w-full bg-black object-contain ${active ? 'opacity-35 blur-sm' : ''}`}
          />
        )}
        {(previewImg || (source && !shownVideo)) &&
          (canExpand ? (
            <button
              type="button"
              aria-label="이미지 크게 보기"
              className="block h-full w-full cursor-zoom-in text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink"
              onClick={() => setExpanded(true)}
            >
              <img
                key={previewImg ? 'live-preview' : `${source}-${imageRetry}`}
                src={
                  previewImg ||
                  source +
                    (imageRetry ? `${source.includes('?') ? '&' : '?'}retry=${imageRetry}` : '')
                }
                alt={
                  previewImg
                    ? '실시간 생성 미리보기'
                    : showingFallback
                      ? '직전에 생성한 이미지'
                      : '생성한 이미지'
                }
                onError={() => {
                  if (!previewImg) setImageFailed(true);
                }}
                onLoad={(e) => {
                  setImageFailed(false);
                  if (!previewImg)
                    measure(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight);
                }}
                className={`h-full w-full object-contain transition-opacity duration-700 ${
                  previewImg ? 'opacity-95' : active ? 'opacity-35 blur-sm' : ''
                }`}
              />
            </button>
          ) : (
            <img
              key={previewImg ? 'live-preview' : `${source}-${imageRetry}`}
              src={
                previewImg ||
                source +
                  (imageRetry ? `${source.includes('?') ? '&' : '?'}retry=${imageRetry}` : '')
              }
              alt={
                previewImg
                  ? '실시간 생성 미리보기'
                  : showingFallback
                    ? '직전에 생성한 이미지'
                    : '생성한 이미지'
              }
              onError={() => {
                if (!previewImg) setImageFailed(true);
              }}
              onLoad={(e) => {
                setImageFailed(false);
                if (!previewImg)
                  measure(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight);
              }}
              className={`h-full w-full object-contain transition-opacity duration-700 ${
                previewImg ? 'opacity-95' : active ? 'opacity-35 blur-sm' : ''
              }`}
            />
          ))}
        {previewImg && (
          <span className="absolute left-3 top-3 z-10 rounded-full bg-olive px-2.5 py-1 text-2xs font-semibold text-white shadow-sm animate-pulse">
            실시간 생성 중
          </span>
        )}
        {!previewImg && !active && showingFallback && (
          <span className="absolute left-3 top-3 rounded-full bg-white/90 px-2.5 py-1 text-2xs font-semibold text-ink shadow-sm">
            {shownVideo ? '직전 생성 영상' : '직전 생성 이미지'}
          </span>
        )}
        {onDelete && (
          <button
            type="button"
            aria-label="기록 삭제"
            title="기록 삭제"
            disabled={active}
            onClick={() => onDelete()}
            className="absolute right-3 top-3 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-black/45 text-white/90 shadow-sm backdrop-blur-sm transition-all hover:bg-red-600 hover:text-white disabled:pointer-events-none disabled:opacity-40"
          >
            <Trash2 size={16} aria-hidden="true" />
          </button>
        )}
        {active && (
          <div
            className={`absolute inset-0 flex flex-col items-center justify-center gap-3 p-4 ${previewImg ? 'bg-black/30 backdrop-blur-[2px]' : ''}`}
            onClick={(e) => e.stopPropagation()}
          >
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-white/90 shadow-md">
              <Spinner />
            </span>
            <div
              className={`flex flex-col items-center gap-1.5 ${previewImg ? 'rounded-xl bg-white/85 px-4 py-2.5 shadow-lg backdrop-blur-md' : ''}`}
            >
              <p className="text-center text-xs font-semibold">{jobStageLabel(job!)}</p>
              <p className="font-mono text-base font-bold">{job!.progress}%</p>
              <div className="h-1.5 w-32 overflow-hidden rounded-full bg-ink/15">
                <div
                  className="h-full rounded-full bg-olive transition-all"
                  style={{ width: `${job!.progress}%` }}
                />
              </div>
              {estimate && (
                <div className="flex flex-col items-center gap-0.5 text-xs text-ink/80 font-medium">
                  <span>
                    {job!.status === 'queued' ? '생성 예상' : '약'} {estimate.minSeconds}~
                    {estimate.maxSeconds}초
                    {job!.status === 'queued' ? ' (대기 시간 제외)' : ' 남음'}
                  </span>
                  <span className="text-2xs text-muted">
                    최근 {estimate.sampleCount}건 기준
                    {estimate.confidence === 'low'
                      ? ' · 표본이 적어요'
                      : ' · 모델 준비에 따라 달라져요'}
                  </span>
                </div>
              )}
              {!estimate && (
                <span className="text-2xs text-muted">
                  {fromWorkflow
                    ? '같은 워크플로의 완료 기록이 쌓이면 예상 시간을 알려 드려요'
                    : '이 작업은 예상 시간을 제공하지 않아요'}
                </span>
              )}
              {queuedCount > 0 && (
                <span className="text-2xs text-muted">
                  앞에 이 앱의 작업 {queuedCount}개 · 다른 작업도 있을 수 있어요
                </span>
              )}
            </div>
            {['queued', 'running'].includes(job!.status) && (
              <button
                disabled={cancelling}
                className="btn-secondary mt-1"
                onClick={async () => {
                  setCancelling(true);
                  try {
                    await cancel(job!);
                  } finally {
                    setCancelling(false);
                  }
                }}
              >
                {cancelling && <Spinner />}
                {job!.status === 'running' ? '생성 취소' : '대기 취소'}
              </button>
            )}
            {job!.error && (
              <p role="status" className="rounded-lg bg-white p-2 text-center text-xs text-red-700">
                연결 복구를 기다리고 있어요
              </p>
            )}
          </div>
        )}
        {imageFailed && !active && (
          <div
            className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-paper p-4 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <Image size={22} />
            <p className="text-xs">
              {shownVideo ? '영상을' : '이미지를'} 불러오려면 서버 연결을 확인해 주세요
            </p>
            <button
              className="btn-secondary"
              onClick={() => {
                setImageFailed(false);
                setImageRetry((n) => n + 1);
              }}
            >
              {shownVideo ? '영상 다시 불러오기' : '이미지 다시 불러오기'}
            </button>
          </div>
        )}
      </div>
      )}
      {job && !compact && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className={`text-xs font-semibold ${job.status === 'error' ? 'text-red-700' : ''}`}>
              {labels[job.status]}
            </p>
            <span className="font-mono text-xs text-muted">
              {job.settings.upscale
                ? `업스케일 ${job.settings.upscale.sourceWidth} × ${job.settings.upscale.sourceHeight} → `
                : ''}
              {size && `${size.width} × ${size.height}`}
              {clip && ` | ${clip.seconds}초 ${clip.fps}fps`}
              {!job.settings.upscale && !fromWorkflow && ` | ${job.settings.steps} steps`}
            </span>
          </div>
          {job.error && (
            <p className="whitespace-pre-wrap rounded-lg bg-red-50 p-2.5 text-xs leading-relaxed text-red-800 [overflow-wrap:anywhere]">
              {job.error}
            </p>
          )}
          {job.status === 'error' && recovery === 'memory' && run && (
            <button
              className="btn-secondary"
              disabled={busy || regenerating}
              onClick={() =>
                setPlan({
                  title: '크기 줄여 재시도',
                  run: () => rerunWorkflow(job, 'smaller'),
                  warning:
                    '워크플로의 너비와 높이 입력을 약 3/4로 줄여 메모리 사용을 줄여요. Seed와 프롬프트는 유지해요',
                })
              }
            >
              크기 줄여 재시도
            </button>
          )}
          {job.status === 'error' && recovery === 'model' && fromWorkflow && (
            <Link
              className="btn-secondary"
              to="/create"
              onClick={() => {
                openWorkflowRun(job);
                reconnect();
              }}
            >
              워크플로와 설치 목록 다시 확인
            </Link>
          )}
          {job.status === 'error' && recovery === 'connection' && !job.submissionUncertain && (
            <Link className="btn-secondary" to="/settings" onClick={reconnect}>
              연결 설정 확인
            </Link>
          )}
          {job.submissionUncertain && (
            <button
              className="btn-secondary"
              disabled={busy || regenerating}
              onClick={async () => {
                setRegenerating(true);
                try {
                  await checkSubmission(job);
                } catch {
                  /* The connection error is shown by the store. */
                } finally {
                  setRegenerating(false);
                }
              }}
            >
              {regenerating && <Spinner />}서버 작업 확인
            </button>
          )}
          {['error', 'cancelled'].includes(job.status) && rerunnable && (
            <button
              disabled={regenerating || busy}
              className="btn-secondary"
              onClick={() => void retry()}
            >
              {regenerating ? <Spinner /> : null}이 설정으로 다시 생성
            </button>
          )}
          {job.status === 'complete' && (
            <>
              <div className="flex flex-wrap gap-1.5">
                {hasText && job.text && (
                  <button
                    type="button"
                    className="btn-primary flex-1 min-w-[112px]"
                    onClick={() => void copyText(job.text!)}
                  >
                    {copied ? <Check size={14} /> : <Copy size={14} />}
                    {copied ? '복사됨' : '프롬프트 복사'}
                  </button>
                )}
                {!job.video && job.images[0] && imageActions(job)}
                {fromWorkflow && (
                  <Link
                    to="/create"
                    onClick={() => openWorkflowRun(job)}
                    className="btn-secondary flex-1 min-w-[112px]"
                  >
                    <RotateCcw size={14} />
                    설정 재사용
                  </Link>
                )}
                {seeds.length > 0 && (
                  <Link
                    to="/create"
                    onClick={() => openWorkflowRun(job, 'seed')}
                    className="btn-secondary flex-1 min-w-[112px]"
                  >
                    <Pin size={14} />이 Seed 고정
                  </Link>
                )}
                {seeds.length > 0 && (
                  <button
                    className="btn-secondary flex-1 min-w-[112px]"
                    disabled={busy || regenerating}
                    onClick={async () => {
                      setRegenerating(true);
                      try {
                        await rerunWorkflow(job, 'variation');
                      } finally {
                        setRegenerating(false);
                      }
                    }}
                  >
                    <Sparkles size={14} />
                    변형 생성
                  </button>
                )}
                {!job.video && job.images[0] && (
                  <>
                    <button
                      className="btn-secondary flex-1 min-w-[112px]"
                      onClick={() => setPreviewModalOpen(true)}
                    >
                      <Sparkles size={14} />
                      대표 이미지 설정
                    </button>
                    <button
                      className="btn-secondary flex-1 min-w-[112px]"
                      onClick={() => void shareImage(job)}
                    >
                      <Share2 size={14} />
                      공유
                    </button>
                  </>
                )}
                {resultFile(job) && (
                  <a
                    className="btn-secondary flex-1 min-w-[112px]"
                    href={source}
                    download={resultFile(job)?.filename}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Download size={14} />
                    {job.video ? 'MP4 저장' : '이미지 저장'}
                  </a>
                )}
              </div>
              {job.images.length > 1 && (
                <div className="flex flex-wrap gap-1.5">
                  {job.images.map((im, i) => (
                    <a
                      key={`${im.filename}-${i}`}
                      href={imageUrl(job.base, im)}
                      target="_blank"
                      rel="noreferrer"
                      className="btn-secondary text-xs"
                    >
                      <ArrowUpRight size={14} />
                      이미지 {i + 1}
                    </a>
                  ))}
                </div>
              )}
              <details
                open={!job.settings.originalIntent || undefined}
                className="rounded-lg bg-stone p-3"
              >
                <summary className="cursor-pointer text-xs font-semibold">
                  생성에 사용한 내용
                </summary>
                <dl className="mt-2 flex min-w-0 flex-col gap-2 text-xs leading-relaxed">
                  {job.settings.originalIntent && (
                    <div>
                      <dt className="font-semibold">한국어 원문</dt>
                      <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                        {job.settings.originalIntent}
                      </dd>
                    </div>
                  )}
                  {job.settings.workflowName && (
                    <div>
                      <dt className="font-semibold">워크플로</dt>
                      <dd className="[overflow-wrap:anywhere]">
                        {job.settings.workflowName.replace(/\.json$/i, '')}
                      </dd>
                    </div>
                  )}
                  {job.settings.positive && (
                    <div>
                      <dt className="font-semibold">실제 프롬프트</dt>
                      <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                        {job.settings.positive}
                      </dd>
                    </div>
                  )}
                  {!!job.settings.loras.length && (
                    <div>
                      <dt className="font-semibold">LoRA 강도</dt>
                      <dd>
                        <ul className="flex flex-col gap-1">
                          {job.settings.loras.map((lora, index) => (
                            <li key={`${lora.name}-${index}`} className="[overflow-wrap:anywhere]">
                              {lora.name} · 모델 {lora.model}
                              {lora.clip ? ` · CLIP ${lora.clip}` : ''}
                            </li>
                          ))}
                        </ul>
                      </dd>
                    </div>
                  )}
                </dl>
                <p className="mt-1.5 font-mono text-2xs text-muted [overflow-wrap:anywhere]">
                  Seed {seeds.length ? seeds.join(', ') : job.settings.seed}
                </p>
              </details>
            </>
          )}
        </div>
      )}
      {showingFallback && !active && generatedImage && shown && (
        <div className="flex flex-wrap gap-1.5">{imageActions(shown)}</div>
      )}
      <Modal
        title={plan?.title || '생성 설정 확인'}
        open={Boolean(plan)}
        onClose={() => {
          if (!regenerating) setPlan(null);
        }}
        footer={
          <>
            <button className="btn-secondary" disabled={regenerating} onClick={() => setPlan(null)}>
              취소
            </button>
            <button
              className="btn-primary"
              disabled={regenerating || busy}
              onClick={async () => {
                if (!plan || regenerating || busy) return;
                setRegenerating(true);
                try {
                  if (plan.uncertain && job && (await checkSubmission(job))) {
                    setPlan(null);
                    return;
                  }
                  await plan.run();
                  setPlan(null);
                } catch (error) {
                  notify((error as Error).message);
                } finally {
                  setRegenerating(false);
                }
              }}
            >
              {regenerating && <Spinner />}확인하고 생성
            </button>
          </>
        }
      >
        {plan && <p className="text-xs leading-relaxed">{plan.warning}</p>}
      </Modal>
      <ImageViewer
        src={source}
        alt="생성한 이미지"
        open={expanded}
        onClose={() => setExpanded(false)}
      />
      <SetPreviewModal
        open={previewModalOpen}
        onClose={() => setPreviewModalOpen(false)}
        job={job ?? null}
      />
    </div>
  );
}
