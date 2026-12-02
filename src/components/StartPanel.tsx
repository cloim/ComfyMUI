import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { ImagePlus, Sparkles, X } from 'lucide-react';
import { useStudioSelector } from '../studio';
import { assistEncoder, limitPhotoSize } from '../assist';
import { isVideoFamily, selectedEntry } from '../models';
import { imageUrl } from '../api';
import { IconButton, Modal, Section, Spinner } from './ui';
import { flushServerWrites } from '../storage';
import { useDatabaseState } from '../db-state';

type Photo = { file: File; url: string; width: number; height: number };
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
async function readPhoto(file: File): Promise<Photo> {
  if (!PHOTO_TYPES.includes(file.type) || file.size > 20 * 1024 * 1024)
    throw new Error('20MB 이하의 JPG, PNG 또는 WebP 사진을 넣어 주세요');
  const bitmap = await createImageBitmap(file);
  const photo = {
    file,
    url: URL.createObjectURL(file),
    width: bitmap.width,
    height: bitmap.height,
  };
  bitmap.close();
  return photo;
}

// One place to start: write an idea in any language, or add a photo and say what to do
// with it. The helper writes the prompt in the prompt field below, so it stays editable.
export function StartPanel() {
  const {
    info,
    familyAssignments,
    settings,
    setSettings,
    createAttachment: attachment,
    setCreateAttachment: setAttachment,
    setReferenceAttached,
    online,
    busy,
    generate,
    enqueueBatch,
    writeWithAssist,
    notify,
    textEncoder,
  } = useStudioSelector((s) => ({
    info: s.info,
    familyAssignments: s.familyAssignments,
    settings: s.settings,
    setSettings: s.setSettings,
    createAttachment: s.createAttachment,
    setCreateAttachment: s.setCreateAttachment,
    setReferenceAttached: s.setReferenceAttached,
    online: s.online,
    busy: s.busy,
    generate: s.generate,
    enqueueBatch: s.enqueueBatch,
    writeWithAssist: s.writeWithAssist,
    notify: s.notify,
    textEncoder: s.textEncoder,
  }));
  const [idea, setIdea] = useDatabaseState('cm-create-idea', '');
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [working, setWorking] = useState(false);
  const [preview, setPreview] = useState(false);
  const [countText, setCountText] = useDatabaseState('cm-create-count', '1');
  const countValue = Number(countText);
  const count = Number.isFinite(countValue) ? Math.max(1, Math.round(countValue)) : 1;
  const architecture = settings.architecture;
  const resultFrame =
    isVideoFamily(architecture) && settings.firstFrame?.image.type === 'output'
      ? settings.firstFrame
      : undefined;
  const photoSrc = resultFrame ? imageUrl(resultFrame.base, resultFrame.image) : photo?.url;
  useEffect(() => {
    setReferenceAttached(Boolean(photo));
    return () => setReferenceAttached(false);
  }, [photo, setReferenceAttached]);
  const [dragging, setDragging] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const photoRevision = useRef(0);
  useEffect(() => {
    if (photo && !resultFrame)
      setSettings((prev) => ({ ...prev, ...limitPhotoSize(photo.width, photo.height) }));
  }, [architecture]);
  useEffect(() => {
    if (resultFrame) {
      photoRevision.current++;
      setPhoto(null);
    }
  }, [resultFrame]);
  useEffect(() => {
    const revision = ++photoRevision.current;
    const controller = new AbortController();
    if (!attachment) {
      setPhoto(null);
      return;
    }
    void fetch(`/api/attachments/${encodeURIComponent(attachment.id)}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error('DB에 보관한 사진을 불러오지 못했습니다');
        const file = new File([await response.blob()], attachment.name, {
          type: attachment.type,
          lastModified: attachment.lastModified,
        });
        const restored = await readPhoto(file);
        if (revision !== photoRevision.current || controller.signal.aborted)
          URL.revokeObjectURL(restored.url);
        else setPhoto(restored);
      })
      .catch((error) => {
        if (!controller.signal.aborted) notify(error.message);
      });
    return () => controller.abort();
  }, [attachment]);
  useEffect(
    () => () => {
      photoRevision.current++;
      abort.current?.abort();
    },
    [],
  );
  useEffect(() => () => void (photo && URL.revokeObjectURL(photo.url)), [photo]);

  const encoder = assistEncoder(info, textEncoder);
  const assist = Boolean(idea.trim() || (resultFrame ? !settings.positive.trim() : photo));
  const entry = selectedEntry(settings, info, familyAssignments);
  const modelReady = Boolean(entry && entry.family === architecture);
  const ready =
    online &&
    !busy &&
    modelReady &&
    (!assist || Boolean(encoder) || architecture.startsWith('auto:'));

  async function addPhoto(file: File | undefined) {
    if (!file) return;
    const revision = ++photoRevision.current;
    try {
      const next = await readPhoto(file);
      if (revision !== photoRevision.current) {
        URL.revokeObjectURL(next.url);
        return;
      }
      setPhoto(next);
      setSettings((prev) => ({
        ...prev,
        ...(prev.firstFrame?.image.type === 'output' && { firstFrame: null }),
        ...limitPhotoSize(next.width, next.height),
        referenceStrength: prev.referenceStrength ?? 0.65,
      }));
      const params = new URLSearchParams({
        name: next.file.name,
        lastModified: String(next.file.lastModified),
      });
      const response = await fetch(`/api/attachments?${params}`, {
        method: 'POST',
        headers: { 'Content-Type': next.file.type },
        body: next.file,
      });
      if (!response.ok) throw new Error('사진을 DB에 보관하지 못했습니다');
      const saved = await response.json();
      if (revision !== photoRevision.current) return;
      setAttachment(saved);
      await flushServerWrites();
    } catch (e) {
      notify((e as Error).message);
    }
  }
  function removePhoto() {
    photoRevision.current++;
    setPhoto(null);
    setPreview(false);
    setSettings((prev) => ({ ...prev, firstFrame: null, editSource: undefined }));
    setAttachment(null);
    void flushServerWrites();
  }
  async function run() {
    if (!ready || working) return;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setWorking(true);
    try {
      if (!assist) {
        if (count > 1) await enqueueBatch(count);
        else await generate();
        return;
      }
      await writeWithAssist({
        idea: idea.trim(),
        photo: photo && !resultFrame ? photo : undefined,
        count,
        signal: controller.signal,
      });
    } finally {
      if (abort.current === controller) abort.current = null;
      setWorking(false);
    }
  }
  function onPaste(e: ClipboardEvent) {
    const file = Array.from(e.clipboardData.files).find((f) => PHOTO_TYPES.includes(f.type));
    if (!file) return;
    e.preventDefault();
    void addPhoto(file);
  }
  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    void addPhoto(Array.from(e.dataTransfer.files)[0]);
  }

  return (
    <Section title="무엇을 만들까요?" icon={Sparkles}>
      <div
        onDragOver={(e) => {
          if (!Array.from(e.dataTransfer.types).includes('Files')) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`flex flex-col gap-2.5 rounded-lg ${dragging ? 'outline-dashed outline-2 outline-offset-4 outline-olive' : ''}`}
      >
        <div className="flex items-start gap-2.5">
          {photoSrc ? (
            <div className="relative shrink-0">
              <button
                type="button"
                aria-label="첨부한 사진 크게 보기"
                onClick={() => setPreview(true)}
                className="block rounded-lg focus-visible:outline-2 focus-visible:outline-olive"
              >
                <img
                  src={photoSrc}
                  alt="넣은 사진"
                  className="h-[84px] w-[84px] rounded-lg bg-stone object-cover"
                />
              </button>
              <IconButton
                icon={X}
                label="사진 빼기"
                className="absolute -right-2 -top-2 h-7 w-7 rounded-full border border-line bg-white shadow-sm"
                onClick={removePhoto}
              />
            </div>
          ) : (
            <label className="flex h-[84px] w-[84px] shrink-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-line text-center text-2xs font-semibold text-muted hover:bg-paper">
              <ImagePlus size={18} />
              사진 첨부
              <span className="font-normal">선택</span>
              <input
                type="file"
                aria-label="시작할 사진 선택"
                accept={PHOTO_TYPES.join(',')}
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  void addPhoto(file);
                }}
              />
            </label>
          )}
          <label className="min-w-0 flex-1">
            <span className="sr-only">만들고 싶은 것</span>
            <textarea
              value={idea}
              onChange={(e) => setIdea(e.currentTarget.value)}
              onPaste={onPaste}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void run();
                }
              }}
              placeholder="만들고 싶은 내용을 적어 주세요"
              rows={3}
              className="field h-[84px] min-h-[84px] resize-y leading-relaxed"
            />
          </label>
        </div>
        {!encoder && info && !architecture.startsWith('auto:') && (
          <p className="text-2xs leading-relaxed text-muted">
            프롬프트를 대신 쓰려면 Qwen3-VL(Krea2용 qwen3vl 4b 또는 Qwen 2.1용 qwen3vl 8b) 같은
            텍스트 인코더가 필요해요
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {working && !busy && (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                abort.current?.abort();
                notify('생성 준비를 취소하고 있어요');
              }}
            >
              준비 취소
            </button>
          )}
          <p aria-live="polite" className="min-w-0 flex-1 text-2xs leading-relaxed text-muted">
            {working &&
              (assist ? '프롬프트를 쓰고 생성 요청을 보내고 있어요' : '생성 요청을 보내고 있어요')}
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
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) void run();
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
              disabled={!ready || working}
              onClick={() => void run()}
            >
              {working || busy ? <Spinner /> : <Sparkles size={15} />}
              만들기
            </button>
          </div>
        </div>
      </div>
      <Modal
        title="첨부한 사진"
        open={preview && Boolean(photoSrc)}
        onClose={() => setPreview(false)}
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
    </Section>
  );
}
