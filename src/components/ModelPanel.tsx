import { useMemo } from 'react';
import { Box, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useStudioSelector } from '../studio';
import {
  catalog,
  compatibleAssets,
  families,
  selectModel,
  selectedEntry,
  unrecognizedModels,
  type ModelFamily,
} from '../models';
import { Section, Picker, Field, IconButton, SelectControl } from './ui';
import { generationProfile } from '../generation-profiles';
import { acceptsCreateTask } from '../create-task';

export default function ModelPanel() {
  const navigate = useNavigate();
  const {
    settings: s,
    setSettings,
    info,
    connectionState,
    familyAssignments,
    modelOrder,
    refreshModels,
    notify,
    automaticProfiles,
    attachment,
    sourceSize,
  } = useStudioSelector((s) => ({
    settings: s.settings,
    setSettings: s.setSettings,
    info: s.info,
    connectionState: s.connectionState,
    familyAssignments: s.familyAssignments,
    modelOrder: s.modelOrder,
    refreshModels: s.refreshModels,
    notify: s.notify,
    automaticProfiles: s.automaticProfiles,
    attachment: s.createAttachment,
    sourceSize: s.sourceSize,
  }));
  const entries = useMemo(
    () => catalog(info, familyAssignments, modelOrder),
    [info, familyAssignments, modelOrder],
  );
  const unrecognized = [
    ...new Set([
      ...unrecognizedModels(info, familyAssignments),
      ...automaticProfiles.pending
        .filter(
          (p) =>
            !entries.some(
              (entry) => entry.name.replaceAll('\\', '/') === p.name.replaceAll('\\', '/'),
            ),
        )
        .map((p) => p.name.replaceAll('\\', '/')),
    ]),
  ];
  const familyModels = entries.filter((e) => e.family === s.architecture);
  const visible = familyModels;
  const selected = selectedEntry(s, info, familyAssignments);
  const clips = compatibleAssets(info, 'clip', s.architecture, familyAssignments);
  const vaes = compatibleAssets(info, 'vae', s.architecture, familyAssignments);
  const audios = compatibleAssets(info, 'audio', s.architecture, familyAssignments);
  const video = families.some((f) => f.id === s.architecture && f.video);
  const automatic = generationProfile(s.architecture).automatic;
  const encodersReady = automatic
    ? true
    : Boolean(s.clip1) &&
      Boolean(s.vae) &&
      (s.architecture !== 'flux' || Boolean(s.clip2)) &&
      (!video || Boolean(s.audioVae));
  const familyOption = (f: (typeof families)[number]) => (
    <option key={f.id} value={f.id}>
      {f.label} ({entries.filter((e) => e.family === f.id).length})
      {f.automatic && families.some((other) => other.id !== f.id && other.label === f.label)
        ? ` | ${f.automatic.models[0].name.replaceAll('\\', '/').split('/').pop()}`
        : ''}
    </option>
  );
  function chooseFamily(family: ModelFamily) {
    if (family === s.architecture) return;
    const list = entries.filter((e) => e.family === family);
    const first = list[0];
    setSettings((prev) => {
      const next = first
        ? selectModel(prev, first, info, familyAssignments)
        : {
            ...prev,
            architecture: family,
            model: '',
            modelLoader: 'CheckpointLoaderSimple',
            loras: [],
            clip1: '',
            clip2: '',
            vae: '',
            audioVae: '',
          };
      if (!prev.createTask || acceptsCreateTask(family, prev.createTask)) {
        if (!(attachment || (prev.createTask && (prev.editSource || prev.firstFrame)))) return next;
        return {
          ...next,
          ...sourceSize(next, prev.width, prev.height),
          ...(prev.createTask === 'edit' && {
            editSource: prev.editSource,
            editSourceBase: prev.editSourceBase,
          }),
          ...(prev.createTask === 'video' && { firstFrame: prev.firstFrame }),
        };
      }
      return {
        ...next,
        createTask: undefined,
        originalIntent: undefined,
        editSource: undefined,
        editSourceBase: undefined,
        editReferences: undefined,
        firstFrame: null,
        identityImage: null,
        identityLock: false,
      };
    });
    if (s.loras.length) notify('계열을 바꾸며 LoRA와 인코더를 해당 계열에 맞게 초기화했어요');
  }
  return (
    <>
      <Section
        title="모델"
        icon={Box}
        action={
          <div className="-my-1.5 -mr-1 flex items-center">
            <IconButton
              icon={SlidersHorizontal}
              label="생성 프로필 관리"
              onClick={() => navigate('/models?tab=profiles')}
            />
            <IconButton
              icon={RefreshCw}
              label="설치 목록 새로고침"
              disabled={connectionState === 'connecting'}
              onClick={refreshModels}
            />
          </div>
        }
      >
        <div className="flex min-w-0 flex-col gap-3">
          <div
            data-ui-audit-row
            className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-2"
          >
            <SelectControl
              aria-label="모델 계열"
              value={s.architecture}
              onChange={(e) => chooseFamily(e.target.value as ModelFamily)}
            >
              <optgroup label="이미지">
                {families.filter((f) => !f.video && f.enabled !== false).map(familyOption)}
              </optgroup>
              <optgroup label="영상">
                {families.filter((f) => f.video && f.enabled !== false).map(familyOption)}
              </optgroup>
            </SelectControl>
            {connectionState === 'connecting' ? (
              <div
                className="h-9 animate-pulse rounded-lg bg-stone"
                aria-label="모델 목록을 불러오는 중"
              />
            ) : (
              <SelectControl
                aria-label="모델"
                value={selected?.family === s.architecture ? selected.id : ''}
                disabled={!visible.length}
                onChange={(e) => {
                  const entry = entries.find((x) => x.id === e.target.value);
                  if (entry)
                    setSettings((prev) => selectModel(prev, entry, info, familyAssignments));
                }}
              >
                {(!selected || selected.family !== s.architecture) && (
                  <option value="" disabled>
                    {visible.length ? '모델 선택' : '모델 없음'}
                  </option>
                )}
                {visible.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                    {e.format === '체크포인트' ? '' : ` (${e.format})`}
                  </option>
                ))}
              </SelectControl>
            )}
          </div>
          {connectionState !== 'connecting' && !visible.length && (
            <p className="text-2xs leading-relaxed text-muted">
              이 계열의 모델이 없어요 | 다른 계열을 선택해 주세요
            </p>
          )}
          {s.model && (!selected || selected.family !== s.architecture) && (
            <p role="status" className="text-xs text-red-700">
              현재 계열에서 모델을 다시 선택해 주세요
            </p>
          )}
          {automatic && (
            <p className="text-2xs leading-relaxed text-muted">
              {automatic.origin === 'custom'
                ? '사용자 프로필로 연결됐어요'
                : '공식 템플릿으로 자동 등록됐어요'}{' '}
              {automatic.source.url && (
                <>
                  |{' '}
                  <a
                    className="underline"
                    href={automatic.source.url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    연결된 템플릿
                  </a>
                </>
              )}
            </p>
          )}
          <details className="rounded-lg bg-paper p-3" open={!encodersReady || undefined}>
            <summary className="cursor-pointer text-xs font-semibold">
              텍스트 인코더와 VAE{' '}
              <span className="ml-1 font-normal text-muted">
                {encodersReady ? '자동 선택됨' : '설치 확인 필요'}
              </span>
            </summary>
            <div className="mt-3 flex flex-col gap-2.5">
              {automatic && !automatic.assets.clip1.length && !automatic.assets.vae.length && (
                <p className="text-2xs text-muted">모델에 포함된 텍스트 인코더와 VAE를 사용해요</p>
              )}
              {(!automatic || automatic.assets.clip1.length > 0) && (
                <Field label={s.architecture === 'flux' ? 'CLIP L' : '텍스트 인코더'}>
                  <Picker
                    label={s.architecture === 'flux' ? 'CLIP L' : '텍스트 인코더'}
                    value={s.clip1}
                    items={
                      automatic
                        ? automatic.assets.clip1
                        : s.architecture === 'flux'
                          ? clips.filter((v) => /clip_l/i.test(v))
                          : clips
                    }
                    onChange={(clip1) => setSettings((prev) => ({ ...prev, clip1 }))}
                  />
                </Field>
              )}
              {(s.architecture === 'flux' || Boolean(automatic?.assets.clip2.length)) && (
                <Field label={automatic ? '보조 텍스트 인코더' : 'T5 텍스트 인코더'}>
                  <Picker
                    label={automatic ? '보조 텍스트 인코더' : 'T5'}
                    value={s.clip2}
                    items={automatic ? automatic.assets.clip2 : clips.filter((v) => /t5/i.test(v))}
                    onChange={(clip2) => setSettings((prev) => ({ ...prev, clip2 }))}
                  />
                </Field>
              )}
              {(!automatic || automatic.assets.vae.length > 0) && (
                <Field label={video ? '영상 VAE' : 'VAE'}>
                  <Picker
                    label={video ? '영상 VAE' : 'VAE'}
                    value={s.vae}
                    items={vaes}
                    onChange={(vae) => setSettings((prev) => ({ ...prev, vae }))}
                  />
                </Field>
              )}
              {video && (!automatic || automatic.assets.audioVae.length > 0) && (
                <Field label="오디오 VAE">
                  <Picker
                    label="오디오 VAE"
                    value={s.audioVae || ''}
                    items={audios}
                    onChange={(audioVae) => setSettings((prev) => ({ ...prev, audioVae }))}
                  />
                </Field>
              )}
            </div>
          </details>
          <p
            role="status"
            aria-live="polite"
            className={
              automaticProfiles.scanning ||
              automaticProfiles.error ||
              automaticProfiles.profiles.length
                ? 'text-2xs text-muted'
                : 'sr-only'
            }
          >
            {automaticProfiles.scanning
              ? '새 모델의 공식 프로필을 자동으로 연결하고 있어요'
              : automaticProfiles.error
                ? `자동 연결 확인: ${automaticProfiles.error}`
                : automaticProfiles.profiles.length
                  ? `자동 등록된 프로필 ${automaticProfiles.profiles.length}개`
                  : ''}
          </p>
          {unrecognized.length > 0 && (
            <details className="rounded-lg bg-paper p-3">
              <summary className="cursor-pointer text-xs font-semibold">
                연결할 새 모델 {unrecognized.length}개
              </summary>
              <p className="mt-2 text-2xs leading-relaxed text-muted">
                공식 템플릿과 설치 파일을 확인해 자동으로 연결해요
              </p>
              <ul className="mt-2 flex max-h-32 flex-col gap-1 overflow-y-auto text-xs">
                {unrecognized.map((name) => (
                  <li key={name} className="break-all">
                    {name}
                    <p className="mt-0.5 text-2xs text-muted">
                      {automaticProfiles.pending.find((p) => p.name.replaceAll('\\', '/') === name)
                        ?.reason || '공식 프로필 확인 대기'}
                    </p>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      </Section>
    </>
  );
}
