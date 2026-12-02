import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type ReactNode,
} from 'react';
import { ImagePlus, Sparkles, X } from 'lucide-react';
import { useStudioSelector } from '../studio';
import { assistEncoder } from '../assist';
import { selectedEntry } from '../models';
import { imageUrl, thumbnailUrl } from '../api';
import { IconButton, Modal, Section, Spinner } from './ui';
import { flushServerWrites } from '../storage';
import { useDatabaseState } from '../db-state';
import { DraftTextarea } from './DraftField';
import { createPromptKey, createSource, createTask, createTasks } from '../create-task';
import { GALLERY_BASE, galleryJob } from '../gallery';
import { outputKey } from '../outputs';

type Photo = { id: string; file: File; url: string };
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

async function photoSize(file: File) {
  const bitmap = await createImageBitmap(file);
  const { width, height } = bitmap;
  bitmap.close();
  return { width, height };
}

export function StartPanel({ children }: { children?: ReactNode }) {
  const {
    info,
    familyAssignments,
    settings,
    setSettings,
    base,
    attachment,
    setAttachment,
    setReferenceAttached,
    idea,
    setIdea,
    candidate,
    setCandidate,
    focus,
    setFocus,
    online,
    busy,
    startCreate,
    working,
    error,
    cancelPreparing,
    notify,
    textEncoder,
    sourceSize,
  } = useStudioSelector((s) => ({
    info: s.info,
    familyAssignments: s.familyAssignments,
    settings: s.settings,
    setSettings: s.setSettings,
    base: s.connection.base,
    attachment: s.createAttachment,
    setAttachment: s.setCreateAttachment,
    setReferenceAttached: s.setReferenceAttached,
    idea: s.createIdea,
    setIdea: s.setCreateIdea,
    candidate: s.createPrompt,
    setCandidate: s.setCreatePrompt,
    focus: s.createFocus,
    setFocus: s.setCreateFocus,
    online: s.online,
    busy: s.busy,
    startCreate: s.startCreate,
    working: s.preparing,
    error: s.prepareError,
    cancelPreparing: s.cancelPreparing,
    notify: s.notify,
    textEncoder: s.textEncoder,
    sourceSize: s.sourceSize,
  }));
  const task = createTask(settings);
  const intentRef = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [savingPhoto, setSavingPhoto] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const [previewPhoto, setPreviewPhoto] = useState(false);
  const [chooseRecent, setChooseRecent] = useState(false);
  const [dragging, setDragging] = useState(false);
  const photoUpload = useRef<AbortController | null>(null);
  const [countText, setCountText] = useDatabaseState('cm-create-count', '1');
  const countValue = Number(countText);
  const count = Number.isFinite(countValue) ? Math.max(1, Math.round(countValue)) : 1;
  const source = attachment ? undefined : createSource(settings, base);
  const localPhoto = photo?.id === attachment?.id ? photo : null;
  const photoSrc = localPhoto?.url ?? (source && imageUrl(source.base, source.image));
  const sourceLabel =
    task === 'edit'
      ? '편집 원본'
      : task === 'video' &&
          !(settings.architecture === 'minimax_h3' && /ref2v/i.test(settings.model))
        ? '첫 프레임'
        : '참조 이미지';
  const promptKey = createPromptKey(settings, idea, base, attachment?.id);
  const converted = candidate?.key === promptKey ? candidate : undefined;

  useLayoutEffect(() => {
    if (!focus) return;
    intentRef.current?.focus();
    setFocus(false);
  }, [focus, setFocus]);
  useEffect(() => {
    setReferenceAttached(Boolean(localPhoto));
    return () => setReferenceAttached(false);
  }, [localPhoto, setReferenceAttached]);
  useEffect(() => {
    if (!attachment && photo) {
      setPhoto(null);
      return;
    }
    if (!attachment || localPhoto) return;
    const controller = new AbortController();
    void fetch(`/api/attachments/${encodeURIComponent(attachment.id)}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error('DB에 보관한 사진을 불러오지 못했어요');
        const file = new File([await response.blob()], attachment.name, {
          type: attachment.type,
          lastModified: attachment.lastModified,
        });
        if (!controller.signal.aborted)
          setPhoto({ id: attachment.id, file, url: URL.createObjectURL(file) });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setPhotoError(error.message);
      });
    return () => controller.abort();
  }, [attachment, localPhoto, photo]);
  useEffect(() => () => void (photo && URL.revokeObjectURL(photo.url)), [photo]);
  useEffect(() => {
    setPhotoError('');
    setSavingPhoto(false);
    return () => photoUpload.current?.abort();
  }, [settings.createTask]);
  useEffect(() => () => photoUpload.current?.abort(), [source?.image]);

  const encoder = assistEncoder(info, textEncoder);
  const modelReady = Boolean(selectedEntry(settings, info, familyAssignments));
  const sourceReady =
    (!attachment || Boolean(localPhoto)) &&
    (!(task === 'edit' || settings.createTask === 'video') || Boolean(photoSrc));
  const ready = online && !busy && !working && modelReady && sourceReady && !savingPhoto;
  const canGenerate =
    ready &&
    Boolean(
      (converted ? converted.text.trim() : idea.trim() || settings.positive.trim()) ||
      (!converted && localPhoto),
    );

  async function addPhoto(file: File | undefined) {
    if (!file) return;
    photoUpload.current?.abort();
    const controller = new AbortController();
    photoUpload.current = controller;
    setSavingPhoto(true);
    setPhotoError('');
    try {
      if (!PHOTO_TYPES.includes(file.type) || file.size > 20 * 1024 * 1024)
        throw new Error('20MB 이하의 JPG, PNG 또는 WebP 사진을 넣어 주세요');
      const size = await photoSize(file);
      controller.signal.throwIfAborted();
      const params = new URLSearchParams({
        name: file.name,
        lastModified: String(file.lastModified),
      });
      const response = await fetch(`/api/attachments?${params}`, {
        method: 'POST',
        headers: { 'Content-Type': file.type },
        body: file,
        signal: controller.signal,
      });
      if (!response.ok) throw new Error('사진을 DB에 보관하지 못했어요');
      const saved = await response.json();
      controller.signal.throwIfAborted();
      setPhoto({ id: saved.id, file, url: URL.createObjectURL(file) });
      setAttachment(saved);
      setSettings((prev) => ({
        ...prev,
        ...sourceSize(prev, size.width, size.height),
        editSource: undefined,
        editSourceBase: undefined,
        editReferences: undefined,
        firstFrame: null,
        referenceStrength: prev.referenceStrength ?? 0.65,
      }));
      await flushServerWrites();
    } catch (error) {
      if (!controller.signal.aborted) setPhotoError((error as Error).message);
    } finally {
      if (photoUpload.current === controller) {
        photoUpload.current = null;
        setSavingPhoto(false);
      }
    }
  }

  function removePhoto() {
    photoUpload.current?.abort();
    setPhoto(null);
    setPhotoError('');
    setPreviewPhoto(false);
    setAttachment(null);
    setSettings((prev) => ({
      ...prev,
      firstFrame: null,
      editSource: undefined,
      editSourceBase: undefined,
      editReferences: undefined,
      identityImage: null,
      identityLock: false,
    }));
    void flushServerWrites();
  }

  function run(preview = false) {
    if (composing.current || !(preview ? ready : canGenerate)) return;
    void startCreate({
      idea: intentRef.current?.value ?? idea,
      photo: localPhoto?.file,
      attachmentId: attachment?.id,
      count,
      preview,
    });
  }

  function onPaste(event: ClipboardEvent) {
    const file = Array.from(event.clipboardData.files).find((f) => PHOTO_TYPES.includes(f.type));
    if (!file) return;
    event.preventDefault();
    void addPhoto(file);
  }
  function onDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    void addPhoto(event.dataTransfer.files[0]);
  }

  return (
    <Section title="무엇을 만들까요?" icon={Sparkles}>
      <div
        onDragOver={(event) => {
          if (!Array.from(event.dataTransfer.types).includes('Files')) return;
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`flex flex-col gap-3 rounded-lg ${dragging ? 'outline-dashed outline-2 outline-offset-4 outline-olive' : ''}`}
      >
        <div className="flex flex-col gap-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            {(photoSrc || attachment) && (
              <div className="relative shrink-0">
                {photoSrc ? (
                  <button
                    type="button"
                    aria-label="첨부한 사진 크게 보기"
                    onClick={() => setPreviewPhoto(true)}
                    className="block rounded-lg focus-visible:outline-2 focus-visible:outline-olive"
                  >
                    <img
                      src={photoSrc}
                      alt="넣은 사진"
                      className="h-[72px] w-[72px] rounded-lg bg-stone object-cover"
                    />
                  </button>
                ) : (
                  <span className="grid h-[72px] w-[72px] place-items-center rounded-lg bg-stone">
                    {photoError ? <ImagePlus size={18} /> : <Spinner />}
                  </span>
                )}
                <IconButton
                  icon={X}
                  label="사진 빼기"
                  className="absolute -right-2 -top-2 h-7 w-7 rounded-full border border-line bg-white shadow-sm"
                  onClick={removePhoto}
                />
              </div>
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              {task !== 'image' && <span className="text-xs font-semibold">{sourceLabel}</span>}
              <div className="flex flex-wrap items-center gap-1.5">
                {task !== 'image' && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => setChooseRecent(true)}
                  >
                    최근 생성 이미지
                  </button>
                )}
                <label className="btn-secondary cursor-pointer focus-within:outline-2 focus-within:outline-olive">
                  {savingPhoto ? <Spinner /> : <ImagePlus size={15} aria-hidden="true" />}
                  파일 첨부
                  <input
                    type="file"
                    aria-label="시작할 사진 선택"
                    accept={PHOTO_TYPES.join(',')}
                    className="sr-only"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      event.target.value = '';
                      void addPhoto(file);
                    }}
                  />
                </label>
              </div>
            </div>
          </div>
          {photoError && (
            <p role="alert" className="text-xs text-red-700">
              {photoError}
            </p>
          )}
          <label className="flex min-w-0 flex-col gap-1.5">
            <span className="text-xs font-semibold">만들고 싶은 것</span>
            <DraftTextarea
              ref={intentRef}
              id="create-intent"
              lang="ko"
              value={idea}
              onValueChange={setIdea}
              onPaste={onPaste}
              onCompositionStart={() => {
                composing.current = true;
              }}
              onCompositionEnd={() => {
                composing.current = false;
              }}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter' &&
                  (event.ctrlKey || event.metaKey) &&
                  !event.nativeEvent.isComposing &&
                  event.keyCode !== 229
                ) {
                  event.preventDefault();
                  run();
                }
              }}
              placeholder={createTasks.find(({ id }) => id === task)?.hint}
              rows={3}
              className="field min-h-[84px] resize-y leading-relaxed"
            />
          </label>
        </div>

        {children}

        <details className="rounded-lg border border-line bg-paper px-3 py-2">
          <summary className="cursor-pointer text-xs font-semibold">
            변환문 미리보기 및 편집
          </summary>
          <div className="mt-2 flex flex-col items-start gap-2">
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                className="btn-secondary"
                disabled={!ready || !(idea.trim() || photoSrc)}
                onClick={() => run(true)}
              >
                {converted ? '다시 변환' : '미리 변환하기'}
              </button>
              {!converted && (
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={working}
                  onClick={() => setCandidate({ key: promptKey, text: settings.positive })}
                >
                  직접 작성
                </button>
              )}
            </div>
            {converted && (
              <DraftTextarea
                aria-label="실행할 변환문"
                value={converted.text}
                onValueChange={(text) => setCandidate({ ...converted, text })}
                rows={4}
                className="field w-full resize-y"
              />
            )}
          </div>
        </details>
        {!encoder && info && (
          <p className="text-2xs leading-relaxed text-muted">
            AI 변환에는 설정에서 선택할 수 있는 Qwen 텍스트 인코더가 필요해요
          </p>
        )}
        {error && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-red-50 p-2.5 text-xs text-red-800"
          >
            <p className="min-w-0 break-words">{error.message}</p>
            <button
              type="button"
              className="btn-secondary"
              disabled={!ready}
              onClick={() => run(error.preview)}
            >
              다시 시도
            </button>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {working && !busy && (
            <button type="button" className="btn-secondary" onClick={cancelPreparing}>
              준비 취소
            </button>
          )}
          <p aria-live="polite" className="min-w-0 flex-1 text-2xs leading-relaxed text-muted">
            {working && '프롬프트를 준비하고 있어요'}
          </p>
          <div className="flex shrink-0 items-center gap-2" data-ui-audit-row>
            <label
              className="relative w-[72px] shrink-0"
              title="2회 이상이면 Seed를 바꿔 이어서 생성"
            >
              <input
                type="number"
                inputMode="numeric"
                min={1}
                step={1}
                aria-label="생성 횟수"
                value={countText}
                onChange={(e) => setCountText(e.target.value)}
                onBlur={() => setCountText(String(count))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) run();
                }}
                className="field pr-6 text-center font-mono [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              />
              <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-2xs text-muted">
                회
              </span>
            </label>
            <button
              type="button"
              data-testid="generate"
              className="btn-primary flex items-center gap-1.5"
              disabled={!canGenerate}
              onClick={() => run()}
            >
              {working || busy ? <Spinner /> : <Sparkles size={15} />}
              만들기
            </button>
          </div>
        </div>
      </div>
      <Modal
        title="첨부한 사진"
        open={previewPhoto && Boolean(photoSrc)}
        onClose={() => setPreviewPhoto(false)}
        size="xl"
        confirmOnEnter={false}
      >
        {photoSrc && (
          <img
            src={photoSrc}
            alt="첨부한 사진 확대"
            className="mx-auto max-h-[75dvh] w-full object-contain"
          />
        )}
      </Modal>
      {task !== 'image' && chooseRecent && (
        <RecentSources task={task} close={() => setChooseRecent(false)} />
      )}
    </Section>
  );
}

function RecentSources({ task, close }: { task: 'edit' | 'video'; close: () => void }) {
  const { jobs, gallery, base, pick } = useStudioSelector((s) => ({
    jobs: s.jobs,
    gallery: s.gallery,
    base: s.connection.base,
    pick: s.startFromImage,
  }));
  const recent = useMemo(() => {
    const items = jobs.filter(
      (job) => job.base === base && job.status === 'complete' && !job.video && job.images[0],
    );
    if (base === GALLERY_BASE && gallery?.available)
      items.push(
        ...gallery.files
          .filter((file) => !file.video && !file.external)
          .slice(0, 24)
          .map((file) => galleryJob(file, '')),
      );
    items.sort((a, b) => (b.completedAt ?? b.createdAt) - (a.completedAt ?? a.createdAt));
    const keys = new Set<string>();
    return items
      .filter((job) => {
        const key = outputKey(job.images[0]);
        if (keys.has(key)) return false;
        keys.add(key);
        return true;
      })
      .slice(0, 24);
  }, [jobs, gallery, base]);
  return (
    <Modal title="최근 생성 이미지" open onClose={close} size="lg" confirmOnEnter={false}>
      {recent.length ? (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {recent.map((job) => (
            <button
              type="button"
              key={job.id}
              className="min-w-0 overflow-hidden rounded-lg border border-line bg-paper text-left hover:border-olive"
              aria-label={`${job.images[0].filename} 선택`}
              onClick={() => {
                if (pick(job, task, false)) close();
              }}
            >
              <img
                src={thumbnailUrl(job.base, job.images[0])}
                alt=""
                loading="lazy"
                className="aspect-square w-full bg-stone object-cover"
              />
              <span className="block truncate px-2 py-1 text-2xs">{job.images[0].filename}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted">
          이 서버에서 생성한 이미지가 없어요. 파일을 첨부할 수 있어요.
        </p>
      )}
    </Modal>
  );
}
