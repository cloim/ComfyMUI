import { useState, useEffect, useRef, type ComponentProps, type RefObject } from 'react';
import {
  SlidersHorizontal,
  Plus,
  Trash2,
  WandSparkles,
  ChevronDown,
  ArrowLeftRight,
  Upload,
  ListOrdered,
  X,
  Film,
} from 'lucide-react';
import { useStudio, useStudioSelector } from '../studio';
import {
  options,
  FINISH_SCALES,
  finishDefaults,
  preferredUpscaleModel,
  type Generation,
  type Job,
} from '../domain';
import {
  Field,
  Section,
  Numeric,
  Slider,
  Modal,
  SelectControl,
  IconButton,
  Spinner,
  HelpTip,
  modifiedField,
} from '../components/ui';
import { Result } from '../components/Result';
import { PromptHelper } from '../components/PromptHelper';
import { DraftTextarea } from '../components/DraftField';
import ModelPanel from '../components/ModelPanel';
import { StartPanel } from '../components/StartPanel';
import { LoraPicker } from '../components/LoraPicker';
import { compatibleAssets, isVideoFamily, families, qualityProfiles } from '../models';
import { imageUrl } from '../api';
import { videoOptions } from '../ltx';
import { generationProfile } from '../generation-profiles';

const POSITIVE_HEIGHT_KEY = 'cm-prompt-height';
const NEGATIVE_HEIGHT_KEY = 'cm-negative-prompt-height';

function loadTextareaHeight(key: string, min: number, max: number): number | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < min) return null;
    return Math.min(Math.round(parsed), max);
  } catch {
    return null;
  }
}

function saveTextareaHeight(key: string, height: number) {
  try {
    localStorage.setItem(key, String(height));
  } catch {
    /* ignore storage failures */
  }
}

function usePersistedTextareaHeight(
  ref: RefObject<HTMLTextAreaElement | null>,
  key: string,
  min: number,
  max: number,
  active = true,
) {
  const [height, setHeight] = useState<number | null>(() => loadTextareaHeight(key, min, max));
  const lastSaved = useRef<number | null>(height);

  useEffect(() => {
    if (!active) return;
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (!el.style.height || el.offsetHeight === 0) return;
      const raw = Number.parseFloat(el.style.height);
      if (!Number.isFinite(raw)) return;
      const clamped = Math.min(Math.max(Math.round(raw), min), max);
      if (clamped !== lastSaved.current) {
        lastSaved.current = clamped;
        saveTextareaHeight(key, clamped);
        setHeight(clamped);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, key, min, max, active]);

  return height ? { height: `${height}px` } : undefined;
}

export default function Create() {
  const {
    settings: s,
    setSettings,
    info,
    familyAssignments,
    referenceAttached,
  } = useStudioSelector((state) => ({
    settings: state.settings,
    setSettings: state.setSettings,
    info: state.info,
    familyAssignments: state.familyAssignments,
    referenceAttached: state.referenceAttached,
  }));
  const promptTextareaRef = useRef<HTMLTextAreaElement>(null);
  const negativeTextareaRef = useRef<HTMLTextAreaElement>(null);
  function editPositive(next: string) {
    patch({ positive: next });
  }

  const [addLora, setAddLora] = useState(false);
  const [negative, setNegative] = useState(false);
  const positiveStyle = usePersistedTextareaHeight(promptTextareaRef, POSITIVE_HEIGHT_KEY, 96, 800);
  const negativeStyle = usePersistedTextareaHeight(
    negativeTextareaRef,
    NEGATIVE_HEIGHT_KEY,
    64,
    600,
    negative,
  );
  const patch = (v: Partial<Generation>) => setSettings((s) => ({ ...s, ...v }));
  // The batch size control was removed; multiple images come from the 연속 queue instead.
  useEffect(() => {
    if (s.batch !== 1 || s.workflow) patch({ batch: 1, workflow: null });
  }, [s.batch, s.workflow]);
  const video = isVideoFamily(s.architecture);
  const profile = generationProfile(s.architecture);
  const referenceStrengthSupported = !profile.automatic
    ? !video || Boolean(profile.videoControls?.frameStrength)
    : !video &&
      profile.automatic.bindings.some((b) => b.key === 'photo') &&
      profile.automatic.bindings.some((b) => b.key === 'denoise');
  const ratios = video
    ? profile.videoControls!.sizes
    : [
        { name: '정사각', ratio: '1:1', w: 1024, h: 1024 },
        { name: '세로', ratio: '3:4', w: 768, h: 1024 },
        { name: '가로', ratio: '4:3', w: 1024, h: 768 },
        { name: '와이드', ratio: '16:9', w: 1024, h: 576 },
      ];
  const sizeRange = video ? { min: 256, max: 1920 } : { min: 64, max: 4096 };
  const currentRatio = ratios.find((r) => r.w === s.width && r.h === s.height);
  const ratioValue = currentRatio ? `${currentRatio.w}x${currentRatio.h}` : 'custom';
  const loras = compatibleAssets(info, 'lora', s.architecture, familyAssignments);
  return (
    <div className="mx-auto flex w-full max-w-[1240px] flex-col gap-4 px-4 py-4 sm:px-5 lg:flex-row lg:gap-5 lg:px-6 lg:py-5">
      <div className="flex min-w-0 flex-1 flex-col gap-3.5">
        <fieldset className="flex min-w-0 flex-col gap-3.5 disabled:opacity-45">
          <ModelPanel>
            <details className="rounded-lg bg-paper p-3">
              <summary className="cursor-pointer text-xs font-semibold">
                LoRA <span className="ml-1 font-normal text-muted">{s.loras.length}개 적용</span>
              </summary>
              <div className="mt-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <HelpTip label="LoRA 강도">
                    <div className="flex flex-col gap-2 break-keep">
                      <p>
                        <b>모델 강도</b>
                        <br />
                        이미지를 만드는 모델에 LoRA의 스타일과 특징을 반영하는 정도예요
                      </p>
                      <p>
                        <b>CLIP 강도</b>
                        <br />
                        프롬프트를 해석하는 텍스트 인코더에 LoRA를 반영하는 정도예요
                      </p>
                      <p>
                        0은 적용하지 않고, 1은 기본 배율로 적용해요. 값을 높일수록 효과가 강해지며
                        이미지가 왜곡될 수 있어요
                      </p>
                      <p>
                        CLIP 강도는 Flux 계열에서 조절하며, 텍스트 인코더 가중치가 포함된 LoRA에
                        적용돼요
                      </p>
                    </div>
                  </HelpTip>
                  <button
                    className="flex min-h-8 items-center gap-1 text-xs font-semibold text-olive"
                    onClick={() => setAddLora(true)}
                  >
                    <Plus size={14} /> 추가
                  </button>
                </div>
                {s.loras.length ? (
                  <div className="flex flex-col gap-2.5">
                    {s.loras.map((l, i) => (
                      <div key={i} className="rounded-lg bg-paper p-3">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <p className="min-w-0 truncate text-xs font-semibold">{l.name}</p>
                          <IconButton
                            icon={Trash2}
                            danger
                            className="-my-1.5 -mr-1"
                            label={`LoRA ${i + 1} 제거`}
                            onClick={() => patch({ loras: s.loras.filter((_, idx) => idx !== i) })}
                          />
                        </div>
                        {!loras.includes(l.name) && (
                          <p role="status" className="mb-2 text-xs text-red-700">
                            현재 계열과 다른 LoRA예요 | 이 계열에 맞는 LoRA를 선택해 주세요
                          </p>
                        )}
                        <div
                          className={`grid gap-3 ${s.architecture === 'flux' ? 'grid-cols-2' : 'grid-cols-1'}`}
                        >
                          <Slider
                            label={`LoRA ${i + 1} 모델 강도`}
                            value={l.model}
                            onChange={(model) =>
                              patch({
                                loras: s.loras.map((v, idx) => (idx === i ? { ...v, model } : v)),
                              })
                            }
                          />
                          {s.architecture === 'flux' && (
                            <Slider
                              label={`LoRA ${i + 1} CLIP 강도`}
                              value={l.clip}
                              onChange={(clip) =>
                                patch({
                                  loras: s.loras.map((v, idx) => (idx === i ? { ...v, clip } : v)),
                                })
                              }
                            />
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <button
                    className="flex min-h-12 w-full items-center gap-3 rounded-lg border border-dashed border-line p-3 text-left"
                    onClick={() => setAddLora(true)}
                  >
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-stone">
                      <Plus size={16} className="text-muted" />
                    </span>
                    <span>
                      <span className="block text-xs font-medium">원하는 스타일을 더해 보세요</span>
                      <span className="mt-0.5 block text-2xs text-muted">
                        여러 LoRA와 강도를 자유롭게 조합해요
                      </span>
                    </span>
                  </button>
                )}
              </div>
            </details>
          </ModelPanel>
        </fieldset>
        <StartPanel />
        <fieldset className="flex min-w-0 flex-col gap-3.5 disabled:opacity-45">
          <Section
            title="프롬프트"
            icon={WandSparkles}
            collapsible
            action={<span className="font-mono text-2xs text-muted">{s.positive.length}자</span>}
          >
            <label htmlFor="positive" className="sr-only">
              그리고 싶은 장면
            </label>
            <DraftTextarea
              ref={promptTextareaRef}
              id="positive"
              className="field min-h-24 resize-y leading-relaxed"
              style={positiveStyle}
              value={s.positive}
              onValueChange={editPositive}
              placeholder={
                video ? '장면과 카메라의 움직임을 묘사해 주세요' : '어떤 장면을 만들고 싶으세요?'
              }
            />
            <RecentPromptHelper
              value={s.positive}
              onChange={editPositive}
              textareaRef={promptTextareaRef}
            />
            {profile.negative && (
              <>
                <button
                  onClick={() => setNegative(!negative)}
                  aria-expanded={negative}
                  className="mt-3 flex min-h-8 w-full items-center justify-between gap-2 text-xs font-semibold text-muted"
                >
                  네거티브 프롬프트
                  <ChevronDown size={15} className={negative ? 'rotate-180' : ''} />
                </button>
                {negative && (
                  <>
                    <label htmlFor="negative" className="sr-only">
                      네거티브 프롬프트
                    </label>
                    <DraftTextarea
                      ref={negativeTextareaRef}
                      id="negative"
                      className="field mt-1.5 min-h-16 resize-y text-xs leading-relaxed"
                      style={negativeStyle}
                      value={s.negative}
                      onValueChange={(v) => patch({ negative: v })}
                      placeholder={video ? '영상에서 제외할 요소' : '이미지에서 제외할 요소'}
                    />
                    {video && s.cfg <= 1 && (
                      <p className="mt-1.5 text-2xs text-muted">
                        영상은 상세 설정의 CFG가 1보다 클 때 네거티브 프롬프트를 적용해요
                      </p>
                    )}
                  </>
                )}
              </>
            )}
          </Section>
          <Section title="상세 설정" icon={video ? Film : SlidersHorizontal}>
            <div className="grid grid-cols-1 items-end gap-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
              <Field label="비율">
                <SelectControl
                  aria-label="비율"
                  value={ratioValue}
                  onChange={(e) => {
                    const found = ratios.find((r) => `${r.w}x${r.h}` === e.target.value);
                    if (found) patch({ width: found.w, height: found.h });
                  }}
                >
                  {ratios.map((r) => (
                    <option key={r.ratio} value={`${r.w}x${r.h}`}>
                      {r.name} ({r.ratio})
                    </option>
                  ))}
                  {!currentRatio && (
                    <option value="custom" disabled>
                      직접 설정
                    </option>
                  )}
                </SelectControl>
              </Field>
              <div
                data-ui-audit-row
                className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-1.5"
              >
                <Numeric
                  label="너비"
                  value={s.width}
                  onChange={(width) => patch({ width })}
                  {...sizeRange}
                  step={profile.multiple}
                />
                <IconButton
                  icon={ArrowLeftRight}
                  label="가로와 세로 바꾸기"
                  className="h-9 w-9"
                  onClick={() => patch({ width: s.height, height: s.width })}
                />
                <Numeric
                  label="높이"
                  value={s.height}
                  onChange={(height) => patch({ height })}
                  {...sizeRange}
                  step={profile.multiple}
                />
              </div>
            </div>
            {(referenceAttached || s.editSource) &&
              (!video || !s.firstFrame) &&
              (referenceStrengthSupported ? (
                <div className="mt-3">
                  <Numeric
                    label="참조 이미지 강도"
                    value={video ? (s.frameStrength ?? 1) : (s.referenceStrength ?? 0.65)}
                    onChange={(value) =>
                      patch(video ? { frameStrength: value } : { referenceStrength: value })
                    }
                    min={0}
                    max={1}
                    step={0.05}
                    help="값이 높을수록 첨부한 사진의 형태와 구성을 더 유지해요"
                  />
                </div>
              ) : (
                <p className="mt-3 text-2xs text-muted">
                  {profile.automatic && !profile.automatic.bindings.some((b) => b.key === 'photo')
                    ? '이 프로필은 사진 입력 연결이 필요해요'
                    : '이 모델의 참조 이미지 강도는 고정돼 있어요'}
                </p>
              ))}
            {video ? <VideoSettings /> : !profile.automatic && <ImageExtras />}
            <GenerationSettings />
          </Section>
        </fieldset>
      </div>
      <aside className="min-w-0 lg:sticky lg:top-0 lg:w-[37%] lg:self-start">
        <PreviewPanel />
      </aside>
      <LoraPicker open={addLora} onClose={() => setAddLora(false)} />
    </div>
  );
}
const FINISH_REFINES = [
  { value: 0.2, label: '약하게', hint: '얼굴과 형태를 거의 그대로 두고 질감만 다듬어요' },
  { value: 0.35, label: '보통', hint: '피부결, 머리카락, 눈동자 같은 디테일을 새로 그려요' },
];
// Image families: the photo being edited, and the high-quality finish.
function ImageExtras() {
  const {
    settings: s,
    setSettings,
    info,
    connection,
  } = useStudioSelector((state) => ({
    settings: state.settings,
    setSettings: state.setSettings,
    info: state.info,
    connection: state.connection,
  }));
  const patch = (v: Partial<Generation>) => setSettings((prev) => ({ ...prev, ...v }));
  const models = options(info, 'UpscaleModelLoader', 'model_name');
  const model = preferredUpscaleModel(models);
  const finish = s.finish;
  const editing = s.architecture === 'qwen21' && s.editSource;
  return (
    <div className="mt-3 flex flex-col gap-2.5">
      {editing && s.editSource && (
        <div className="flex min-w-0 items-center gap-2.5 rounded-lg bg-paper p-2">
          <img
            src={imageUrl(connection.base, s.editSource)}
            alt="고칠 사진"
            className="h-12 w-12 shrink-0 rounded-md bg-stone object-cover"
          />
          <span className="min-w-0 flex-1 text-xs">
            <span className="block font-semibold">사진 고치기</span>
            <span className="block truncate text-2xs text-muted">
              프롬프트대로 이 사진을 바꿔요
            </span>
          </span>
          <IconButton
            icon={X}
            label="사진 고치기 해제"
            className="shrink-0"
            onClick={() => patch({ editSource: undefined })}
          />
        </div>
      )}
      <div className="flex flex-col gap-2.5 rounded-lg border border-line p-2.5">
        <label className="flex min-h-7 items-center justify-between gap-2.5 text-xs font-medium">
          <span>고화질 마무리</span>
          <input
            type="checkbox"
            className="h-4 w-4 shrink-0 accent-olive"
            disabled={!model}
            checked={Boolean(finish && model)}
            onChange={(e) =>
              patch({
                finish: e.target.checked
                  ? { model, ...finishDefaults, ...(finish && { scale: finish.scale }) }
                  : null,
              })
            }
          />
        </label>
        {finish && model && (
          <div className="grid grid-cols-2 gap-2">
            <Field label="배율">
              <SelectControl
                aria-label="고화질 마무리 배율"
                value={finish.scale}
                onChange={(e) => patch({ finish: { ...finish, scale: Number(e.target.value) } })}
              >
                {FINISH_SCALES.map((scale) => (
                  <option key={scale} value={scale}>
                    {scale}배
                  </option>
                ))}
              </SelectControl>
            </Field>
            <Field label="디테일">
              <SelectControl
                aria-label="고화질 마무리 디테일"
                value={finish.refine}
                title={FINISH_REFINES.find((r) => r.value === finish.refine)?.hint}
                onChange={(e) => patch({ finish: { ...finish, refine: Number(e.target.value) } })}
              >
                {FINISH_REFINES.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </SelectControl>
            </Field>
          </div>
        )}
      </div>
    </div>
  );
}
// Length, frame rate, audio and first frame of a video family, below its size.
function VideoSettings() {
  const {
    settings: s,
    setSettings,
    uploadFirstFrame,
  } = useStudioSelector((state) => ({
    settings: state.settings,
    setSettings: state.setSettings,
    uploadFirstFrame: state.uploadFirstFrame,
  }));
  const [uploading, setUploading] = useState(false);
  const patch = (v: Partial<Generation>) => setSettings((prev) => ({ ...prev, ...v }));
  const { seconds, fps, audio, frameStrength, identityLock, identityStrength } = videoOptions(s);
  async function upload(file: File | undefined, target: 'firstFrame' | 'identityImage') {
    if (!file) return;
    setUploading(true);
    try {
      await uploadFirstFrame(file, target);
    } finally {
      setUploading(false);
    }
  }
  const controls = generationProfile(s.architecture).videoControls!;
  const reference = s.architecture === 'minimax_h3' && /ref2v/i.test(s.model);
  const frames = controls.frames(seconds, fps);
  const heavy = s.width * s.height * frames > 1280 * 720 * 145;
  const distilledSteps = qualityProfiles[s.architecture].steps;
  return (
    <div className="mt-3.5 flex flex-col gap-3 border-t border-line pt-3.5">
      <div className="flex flex-col gap-1.5">
        <div
          data-ui-audit-row
          className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-end gap-2.5"
        >
          <Numeric
            label="길이 (초)"
            value={seconds}
            onChange={(seconds) => patch({ seconds })}
            min={controls.min}
            max={controls.max}
            step={0.5}
          />
          <Field label="FPS">
            <SelectControl
              aria-label="FPS"
              value={fps}
              onChange={(e) => patch({ fps: Number(e.target.value) })}
            >
              {controls.rates.map((rate) => (
                <option key={rate} value={rate}>
                  {rate} FPS
                </option>
              ))}
            </SelectControl>
          </Field>
        </div>
        {Number.isFinite(frames / fps) && (
          <p className="text-2xs text-muted">
            {frames}프레임, 약 {(frames / fps).toFixed(2)}초
          </p>
        )}
        {heavy && (
          <p className="text-2xs leading-relaxed text-muted">
            HD 6초보다 메모리를 많이 사용해요. 서버에서 메모리 오류가 나면 해상도나 길이를 줄여
            주세요
          </p>
        )}
      </div>
      {s.architecture === 'ltx2' && s.steps !== distilledSteps && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#ece4c9] px-3 py-2 text-xs text-[#69521e]"
        >
          <span className="min-w-0 flex-1 leading-relaxed">
            Steps {s.steps}은 증류 모델 전용 스케줄을 쓰지 않아 움직일 때 번질 수 있어요
          </span>
          <button
            type="button"
            className="btn-secondary shrink-0"
            onClick={() => patch({ steps: distilledSteps })}
          >
            {distilledSteps}스텝으로 되돌리기
          </button>
        </div>
      )}
      {(!generationProfile(s.architecture).automatic ||
        generationProfile(s.architecture).automatic!.assets.audioVae.length > 0) && (
        <label className="flex min-h-7 items-center justify-between gap-2.5 text-xs font-medium">
          MP4에 오디오 포함
          <input
            type="checkbox"
            className="h-4 w-4 accent-olive"
            checked={audio}
            onChange={(e) => patch({ audio: e.target.checked })}
          />
        </label>
      )}
      <Field label={reference ? '참조 이미지 (선택)' : '첫 프레임 (선택)'}>
        {s.firstFrame ? (
          <div className="flex min-w-0 flex-col gap-2.5 rounded-lg bg-paper p-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <img
                src={imageUrl(s.firstFrame.base, s.firstFrame.image)}
                alt={reference ? '참조 이미지' : '첫 프레임 이미지'}
                className="h-14 w-14 shrink-0 rounded-md bg-stone object-cover"
              />
              <span className="min-w-0 flex-1 truncate text-xs" title={s.firstFrame.image.filename}>
                {s.firstFrame.image.filename}
              </span>
              <IconButton
                icon={X}
                label={reference ? '참조 이미지 해제' : '첫 프레임 해제'}
                className="shrink-0"
                onClick={() => patch({ firstFrame: null })}
              />
            </div>
            {controls.frameStrength && (
              <Numeric
                label="첫 프레임 강도"
                value={frameStrength}
                onChange={(frameStrength) => patch({ frameStrength })}
                min={0}
                max={1}
                step={0.05}
                help="1이면 첫 프레임을 그대로 유지하고, 낮출수록 프롬프트에 맞게 다시 그려요."
              />
            )}
          </div>
        ) : (
          <label
            className={`flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-lg border border-dashed border-line p-3 text-left ${uploading ? 'opacity-60' : ''}`}
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-stone">
              {uploading ? <Spinner /> : <Upload size={16} className="text-muted" />}
            </span>
            <span>
              <span className="block text-xs font-medium">
                {reference ? '영상에 사용할 참조 이미지' : '이미지에서 영상 시작하기'}
              </span>
              <span className="mt-0.5 block text-2xs text-muted">
                JPG, PNG, WebP 최대 20MB | 설정한 비율로 가운데를 잘라요
              </span>
            </span>
            <input
              type="file"
              aria-label={reference ? '참조 이미지 선택' : '첫 프레임 이미지 선택'}
              accept="image/jpeg,image/png,image/webp"
              className="sr-only"
              disabled={uploading}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                void upload(file, 'firstFrame');
              }}
            />
          </label>
        )}
      </Field>
      {s.firstFrame && controls.identity && (
        <div className="flex flex-col gap-2.5 rounded-lg border border-line p-2.5">
          <label className="flex min-h-7 items-center justify-between gap-2.5 text-xs font-medium">
            <span>
              인물 고정
              <span className="mt-0.5 block text-2xs font-normal leading-relaxed text-muted">
                기준 이미지를 영상 중간과 끝에도 걸어 얼굴이 바뀌지 않게 해요
              </span>
            </span>
            <input
              type="checkbox"
              className="h-4 w-4 shrink-0 accent-olive"
              checked={identityLock}
              onChange={(e) => patch({ identityLock: e.target.checked })}
            />
          </label>
          {identityLock && (
            <>
              <Numeric
                label="인물 고정 강도"
                value={identityStrength}
                onChange={(identityStrength) => patch({ identityStrength })}
                min={0.1}
                max={1}
                step={0.05}
                help="0.3은 움직임을 살리지만 뒤로 갈수록 얼굴이 바뀔 수 있고, 0.45는 균형, 0.6 이상은 얼굴을 지키는 대신 움직임이 줄고 중간과 끝에서 기준 이미지의 자세로 돌아가요. 1에 가까우면 거의 멈춘 영상이 돼요."
              />
              {s.identityImage ? (
                <div className="flex min-w-0 items-center gap-2.5 rounded-lg bg-paper p-2">
                  <img
                    src={imageUrl(s.identityImage.base, s.identityImage.image)}
                    alt="인물 기준 이미지"
                    className="h-12 w-12 shrink-0 rounded-md bg-stone object-cover"
                  />
                  <span
                    className="min-w-0 flex-1 truncate text-xs"
                    title={s.identityImage.image.filename}
                  >
                    {s.identityImage.image.filename}
                  </span>
                  <IconButton
                    icon={X}
                    label="인물 기준 이미지 해제"
                    className="shrink-0"
                    onClick={() => patch({ identityImage: null })}
                  />
                </div>
              ) : (
                <label
                  className={`flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-lg border border-dashed border-line px-3 py-2 text-left ${uploading ? 'opacity-60' : ''}`}
                >
                  {uploading ? <Spinner /> : <Upload size={15} className="shrink-0 text-muted" />}
                  <span>
                    <span className="block text-xs font-medium">다른 각도 기준 이미지 (선택)</span>
                    <span className="mt-0.5 block text-2xs text-muted">
                      비우면 첫 프레임을 기준으로 써요. 같은 인물의 다른 각도 사진이 자연스러워요
                    </span>
                  </span>
                  <input
                    type="file"
                    aria-label="인물 기준 이미지 선택"
                    accept="image/jpeg,image/png,image/webp"
                    className="sr-only"
                    disabled={uploading}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      void upload(file, 'identityImage');
                    }}
                  />
                </label>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
function RecentPromptHelper(props: Omit<ComponentProps<typeof PromptHelper>, 'jobs'>) {
  const recent = useRef<Job[]>([]);
  const jobs = useStudioSelector((state) => {
    const next = state.jobs.filter((job) => !job.video).slice(0, 50);
    // Autocomplete depends only on recent prompt text, never on image progress.
    if (
      recent.current.length !== next.length ||
      next.some(
        (job, index) => job.settings?.positive !== recent.current[index]?.settings?.positive,
      )
    )
      recent.current = next;
    return recent.current;
  });
  return <PromptHelper {...props} jobs={jobs} />;
}

function PreviewPanel() {
  const { jobs, video } = useStudioSelector((state) => ({
    jobs: state.jobs,
    video: isVideoFamily(state.settings.architecture),
  }));
  const [pickedId, setPickedId] = useState('');
  const sameKind = jobs.filter((job) => Boolean(job.video) === video);
  // A new generation replaces the picked earlier video.
  const newestId = sameKind[0]?.id;
  useEffect(() => setPickedId(''), [newestId]);
  const latest = sameKind.find((job) => job.id === pickedId) || sameKind[0];
  const lastComplete = sameKind.find(
    (j) => j.status === 'complete' && (j.video ? Boolean(j.videos?.length) : j.images.length > 0),
  );
  const recent = video ? sameKind.slice(0, 20) : [];
  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-line bg-white p-3.5 sm:p-4">
      {recent.length > 1 && (
        <SelectControl
          aria-label="최근 생성 영상"
          value={latest?.id || ''}
          onChange={(e) => setPickedId(e.target.value)}
        >
          {recent.map((job) => (
            <option key={job.id} value={job.id}>
              {new Date(job.createdAt).toLocaleString('ko-KR', {
                month: 'numeric',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              })}{' '}
              | {job.settings.positive.slice(0, 40) || '(프롬프트 없음)'}
            </option>
          ))}
        </SelectControl>
      )}
      <Result
        key={latest?.id || (video ? 'video-sample' : 'sample')}
        job={latest}
        fallback={latest?.id === sameKind[0]?.id ? lastComplete : undefined}
        video={video}
      />
    </div>
  );
}
// Queue management remains in the create screen top bar.
export function QueueControls() {
  const { clientQueue, removeFromQueue, clearQueue } = useStudio();
  const [showQueue, setShowQueue] = useState(false);
  return (
    <>
      <div className="flex min-w-0 items-center gap-1.5">
        {clientQueue.length > 0 && (
          <button
            className="btn-secondary relative flex shrink-0 items-center gap-1.5 px-2.5"
            onClick={() => setShowQueue(true)}
            aria-label="기기 내 대기열 보기"
          >
            <ListOrdered size={15} />
            <span className="hidden sm:inline">대기열</span>
            <span className="rounded-full bg-olive px-1.5 py-0.5 text-2xs font-bold text-white">
              {clientQueue.length}
            </span>
          </button>
        )}
      </div>

      <Modal
        title={`서버 대기열 (${clientQueue.length}개)`}
        open={showQueue}
        onClose={() => setShowQueue(false)}
        onCancel={() => setShowQueue(false)}
        footer={
          <>
            {clientQueue.length > 0 && (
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
        {clientQueue.length === 0 ? (
          <p className="p-4 text-center text-xs text-muted">대기 중인 작업이 없어요</p>
        ) : (
          <div className="flex flex-col gap-2.5">
            <p className="text-xs text-muted">
              ComfyUI 서버 대기열에 등록된 작업입니다. PWA 창을 최소화하거나 닫아도 서버에서 계속
              생성돼요.
            </p>
            <div className="flex max-h-[360px] flex-col gap-1.5 overflow-y-auto pr-1">
              {clientQueue.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2.5 rounded-lg border border-line bg-paper p-2.5 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold text-ink">
                      {item.settings.positive || '(프롬프트 없음)'}
                    </p>
                    <p className="mt-0.5 text-2xs text-muted">
                      {item.settings.model} | Seed {item.settings.seed}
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
function GenerationSettings() {
  const {
    settings: s,
    setSettings,
    info,
    referenceAttached,
  } = useStudioSelector((state) => ({
    settings: state.settings,
    setSettings: state.setSettings,
    info: state.info,
    referenceAttached: state.referenceAttached,
  }));
  const patch = (v: Partial<Generation>) => setSettings((prev) => ({ ...prev, ...v }));
  const prof = qualityProfiles[s.architecture] || qualityProfiles.flux;
  const archLabel = families.find((f) => f.id === s.architecture)?.label || s.architecture;
  const video = isVideoFamily(s.architecture);
  const profile = generationProfile(s.architecture);
  const settingOptions = (key: string, node: string, input: string) => {
    const binding = profile.automatic?.bindings.find((b) => b.key === key);
    return binding
      ? options(info, profile.automatic!.graph[binding.node].class_type, binding.input)
      : options(info, node, input);
  };
  return (
    <div className="mt-3 flex flex-col gap-3.5 border-t border-line pt-3.5">
      <div className={`grid gap-2.5 ${profile.hasCfg ? 'grid-cols-2' : 'grid-cols-1'}`}>
        <Numeric
          label="Steps"
          value={s.steps}
          onChange={(steps) => patch({ steps })}
          min={1}
          max={150}
          help={
            <>
              이미지의 노이즈를 걷어내는 반복 횟수예요. 높일수록 디테일이 늘지만 생성 시간도
              비례해서 길어져요.
              {s.architecture === 'krea2' &&
                ' 증류 모델이라 스텝을 높이면 오히려 얼룩이 생길 수 있어요.'}
              {s.architecture === 'ltx2' &&
                ' 8스텝은 증류 모델 전용 스케줄을, 다른 값은 LTX 스케줄러를 사용해요.'}
              <br />
              <b>{archLabel} 권장</b> {prof.steps}
            </>
          }
          recommend={{
            modified: s.steps !== prof.steps,
            value: String(prof.steps),
            onReset: () => patch({ steps: prof.steps }),
          }}
        />
        {profile.hasCfg && (
          <Numeric
            label="CFG"
            value={s.cfg}
            onChange={(cfg) => patch({ cfg })}
            min={video ? 1 : 0}
            max={video ? 10 : 30}
            step={0.1}
            help={
              <>
                프롬프트를 얼마나 강하게 따를지 정해요. 너무 높으면 색이 타거나 대비가 과해져요.
                {s.architecture === 'flux' &&
                  ' Flux1.d는 1.0으로 두고 디테일은 Flux Guidance로 조절해요.'}
                {video && ' 1보다 크면 네거티브 프롬프트를 적용해요.'}
                <br />
                <b>{archLabel} 권장</b> {prof.cfg}
              </>
            }
            recommend={{
              modified: s.cfg !== prof.cfg,
              value: String(prof.cfg),
              onReset: () => patch({ cfg: prof.cfg }),
            }}
          />
        )}
      </div>
      {s.architecture === 'flux' && (
        <Numeric
          label="Flux Guidance"
          value={s.guidance}
          onChange={(guidance) => patch({ guidance })}
          min={0}
          max={100}
          step={0.1}
          help={
            <>
              Flux 전용 가이던스로, CFG 대신 프롬프트 반영 강도를 조절해요. 높이면 대비와 채도가
              강해지고 낮추면 부드럽고 자연스러워져요.
              <br />
              <b>{archLabel} 권장</b> {prof.guidance}
            </>
          }
          recommend={
            prof.guidance === undefined
              ? undefined
              : {
                  modified: s.guidance !== prof.guidance,
                  value: String(prof.guidance),
                  onReset: () => patch({ guidance: prof.guidance }),
                }
          }
        />
      )}
      <div className={`grid gap-2.5 ${profile.scheduler ? 'grid-cols-2' : 'grid-cols-1'}`}>
        {(!profile.automatic || profile.automatic.bindings.some((b) => b.key === 'sampler')) && (
          <Field
            label="Sampler"
            help={
              <>
                노이즈를 걷어내는 계산 방식이에요. 같은 Seed라도 Sampler에 따라 질감과 선명도가
                달라져요. SDE 계열은 Flow Matching 모델에서 피부에 비늘 모양 노이즈를 만들 수
                있어요.
                <br />
                <b>{archLabel} 권장</b> {prof.sampler}
              </>
            }
            recommend={{
              modified: s.sampler !== prof.sampler,
              value: prof.sampler,
              onReset: () => patch({ sampler: prof.sampler }),
            }}
          >
            <SelectControl
              aria-label="Sampler"
              value={s.sampler}
              className={s.sampler !== prof.sampler ? modifiedField : ''}
              onChange={(e) => patch({ sampler: e.target.value })}
            >
              {settingOptions('sampler', video ? 'KSamplerSelect' : 'KSampler', 'sampler_name').map(
                (v) => (
                  <option key={v}>{v}</option>
                ),
              )}
            </SelectControl>
          </Field>
        )}
        {profile.scheduler && (
          <Field
            label="Scheduler"
            help={
              <>
                스텝마다 노이즈를 얼마나 줄일지 정하는 곡선이에요. 초반 구도와 후반 디테일에 쓰는
                비중이 달라져요.
                <br />
                <b>{archLabel} 권장</b> {prof.scheduler}
              </>
            }
            recommend={{
              modified: s.scheduler !== prof.scheduler,
              value: prof.scheduler,
              onReset: () => patch({ scheduler: prof.scheduler }),
            }}
          >
            <SelectControl
              aria-label="Scheduler"
              value={s.scheduler}
              className={s.scheduler !== prof.scheduler ? modifiedField : ''}
              onChange={(e) => patch({ scheduler: e.target.value })}
            >
              {settingOptions('scheduler', 'KSampler', 'scheduler').map((v) => (
                <option key={v}>{v}</option>
              ))}
            </SelectControl>
          </Field>
        )}
      </div>
      {!video &&
        !referenceAttached &&
        !s.editSource &&
        (!profile.automatic || profile.automatic.bindings.some((b) => b.key === 'denoise')) && (
          <Numeric
            label="Denoise"
            value={s.denoise}
            onChange={(denoise) => patch({ denoise })}
            min={0}
            max={1}
            step={0.05}
            help={
              <>
                시작 노이즈를 얼마나 지울지 정해요. 빈 화면에서 새로 그리는 이 화면에서는 1.0을
                유지하고, 낮추면 덜 그려진 흐릿한 이미지가 나와요.
              </>
            }
          />
        )}
      <div className="border-t border-line pt-3.5">
        <label className="mb-3 flex min-h-7 items-center justify-between gap-2.5 text-xs font-medium">
          매번 새로운 Seed
          <input
            type="checkbox"
            className="h-4 w-4 accent-olive"
            checked={s.random}
            onChange={(e) => patch({ random: e.target.checked })}
          />
        </label>
        <Numeric
          label="Seed"
          value={s.seed}
          onChange={(seed) => patch({ seed })}
          min={0}
          max={Number.MAX_SAFE_INTEGER}
          help={
            <>
              시작 노이즈를 만드는 번호예요. 같은 Seed와 같은 설정이면 같은 이미지가 나와서, 마음에
              든 결과를 다시 만들거나 일부 설정만 바꿔 비교할 때 써요.
            </>
          }
        />
      </div>
    </div>
  );
}
