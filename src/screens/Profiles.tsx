import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  Copy,
  Download,
  FileUp,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useStudioSelector } from '../studio';
import { buildWorkflow, defaults, downloadJson, parseWorkflow } from '../domain';
import { readProfileDocument } from '../automatic-profile';
import {
  catalog,
  comboOptions,
  familyProfileDefaults,
  modelProfileDefaults,
  modelProfileId,
  selectModel,
  type ModelEntry,
  type ModelFamily,
} from '../models';
import { generationProfile, generationProfiles } from '../generation-profiles';
import type { AutomaticProfile, AutomaticProfileStatus } from '../automatic-profile';
import { HeaderActions, HeaderActionButton } from '../components/HeaderActions';
import { Field, FieldError, IconButton, Modal, SelectControl, Spinner } from '../components/ui';

const roles: Record<string, string> = {
  model: '모델',
  positive: '프롬프트',
  negative: '네거티브',
  seed: 'Seed',
  width: '너비',
  height: '높이',
  steps: 'Steps',
  cfg: 'CFG',
  sampler: 'Sampler',
  scheduler: 'Scheduler',
  denoise: 'Denoise',
  photo: '사진',
  frames: '프레임 수',
  fps: 'FPS',
  clip1: '텍스트 인코더',
  clip2: '보조 인코더',
  vae: 'VAE',
  audioVae: '오디오 VAE',
};
type Row = {
  id: string;
  label: string;
  enabled: boolean;
  media: 'image' | 'video';
  kind: string;
  profile?: AutomaticProfile;
  model?: ModelEntry;
  automatic: boolean;
  modified: boolean;
  issue: string;
};
type Draft = {
  row: Row;
  label: string;
  enabled: boolean;
  defaults: AutomaticProfile['defaults'];
  profile?: AutomaticProfile;
  graphText: string;
};

export default function Profiles({ tabs }: { tabs?: ReactNode }) {
  const {
    info,
    connection,
    familyAssignments,
    automaticProfiles: status,
    applyProfileStatus,
    notify,
  } = useStudioSelector((s) => ({
    info: s.info,
    connection: s.connection,
    familyAssignments: s.familyAssignments,
    automaticProfiles: s.automaticProfiles,
    applyProfileStatus: s.applyProfileStatus,
    notify: s.notify,
  }));
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState<'delete' | 'reset' | 'discard' | null>(null);
  const [dirty, setDirty] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importText, setImportText] = useState('');
  const [importMedia, setImportMedia] = useState<'image' | 'video'>('image');
  const [importModel, setImportModel] = useState('');
  const nameInput = useRef<HTMLInputElement>(null);
  const importInput = useRef<HTMLTextAreaElement>(null);
  const errorAnchor = useRef<HTMLElement | null>(null);
  const canManage = connection.base === '/comfy';
  const [loaded, setLoaded] = useState(false);
  const [useOverrides, setUseOverrides] = useState<Record<string, boolean>>({});

  const models = useMemo(
    () =>
      Object.entries(info || {}).flatMap(([loader, schema]) =>
        !schema.output?.includes('MODEL')
          ? []
          : Object.keys(schema.input.required || {})
              .filter((field) => ['unet_name', 'ckpt_name', 'model_name'].includes(field))
              .flatMap((field) =>
                comboOptions(info, loader, field)
                  .filter((name) => /\.(safetensors|gguf|ckpt|bin)$/i.test(name))
                  .map((name) => ({ name, loader, field, value: `${loader}:${field}:${name}` })),
              ),
      ),
    [info],
  );
  const rows: Row[] = [
    ...generationProfiles
      .filter((p) => !p.automatic)
      .map((p): Row => ({
        id: p.id,
        label: p.label,
        enabled: p.enabled !== false,
        media: p.video ? 'video' : 'image',
        kind: '기본 제공',
        automatic: false,
        modified: Boolean(
          status.preferences?.[p.id] && Object.keys(status.preferences[p.id]).length,
        ),
        issue: '',
      })),
    ...(
      status.entries ||
      status.profiles.map((profile) => ({
        profile,
        enabled: true,
        available: true,
        issue: '',
        automatic: true,
        modified: false,
      }))
    ).map((entry): Row => ({
      id: entry.profile.id,
      label: entry.profile.label,
      enabled: entry.enabled,
      media: entry.profile.media,
      profile: entry.profile,
      kind: entry.profile.origin === 'custom' ? '사용자' : '자동 등록',
      automatic: entry.automatic,
      modified: entry.modified,
      issue: entry.issue,
    })),
    ...catalog(info, familyAssignments, [], true).map((model): Row => {
      const id = modelProfileId(model);
      const p = generationProfile(model.family);
      const pref = status.preferences?.[id];
      const file = model.name.replaceAll('\\', '/').split('/').at(-1) || model.name;
      return {
        id,
        model,
        label: pref?.label || file.slice(0, 120),
        enabled: p.enabled !== false,
        media: p.video ? 'video' : 'image',
        kind: '모델별',
        automatic: false,
        modified: Boolean(pref),
        issue: '',
      };
    }),
  ];
  const visible = rows.filter(
    (row) =>
      `${row.label} ${row.model?.name || row.profile?.models.map((m) => m.name).join(' ') || ''}`
        .toLowerCase()
        .includes(query.toLowerCase()) &&
      (filter === 'all' ||
        (filter === 'model' && Boolean(row.model)) ||
        filter === row.media ||
        (filter === 'disabled' && !row.enabled) ||
        (filter === 'pending' && Boolean(row.issue))),
  );

  async function action(action: string, body: Record<string, unknown> = {}) {
    const response = await fetch('/api/generation-profiles/manage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...body }),
    });
    const result = await response.json();
    if (!response.ok)
      throw new Error(result.error?.message || '프로필 관리 요청을 다시 시도해 주세요');
    applyProfileStatus(result);
    return result as AutomaticProfileStatus & { result?: AutomaticProfile };
  }
  useEffect(() => {
    if (!canManage) return;
    const controller = new AbortController();
    void fetch('/api/generation-profiles', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('프로필 관리 목록을 다시 불러와 주세요');
        const result = await response.json();
        if (!controller.signal.aborted) {
          applyProfileStatus(result);
          setLoaded(true);
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          notify(e.message);
          setLoaded(true);
        }
      });
    return () => controller.abort();
  }, [canManage, applyProfileStatus]);

  function open(row: Row) {
    setDraft({
      row,
      label: row.label,
      enabled: row.enabled,
      defaults: structuredClone(
        row.model
          ? modelProfileDefaults(row.model)
          : row.profile?.defaults || familyProfileDefaults(row.id as ModelFamily),
      ),
      profile: row.profile ? structuredClone(row.profile) : undefined,
      graphText: row.profile ? JSON.stringify(row.profile.graph, null, 2) : '',
    });
    setDirty(false);
    setError('');
  }
  function change(next: Partial<Draft>) {
    setDraft((prev) => (prev ? { ...prev, ...next } : prev));
    setDirty(true);
    setError('');
  }
  function currentProfile(): AutomaticProfile {
    if (!draft?.profile) throw new Error('워크플로를 가져오거나 프로필을 복제해 주세요');
    return {
      ...draft.profile,
      label: draft.label.trim(),
      defaults: draft.defaults,
      graph: parseWorkflow(JSON.parse(draft.graphText)),
    };
  }
  async function perform(operation: string, task: () => Promise<void>) {
    if (busy) return;
    setBusy(operation);
    setError('');
    try {
      await task();
    } catch (e) {
      setError((e as Error).message);
      if (!errorAnchor.current) errorAnchor.current = nameInput.current;
      errorAnchor.current?.focus();
    } finally {
      setBusy('');
    }
  }
  async function save(validateOnly = false) {
    if (!draft) return;
    errorAnchor.current = nameInput.current;
    await perform(validateOnly ? 'validate' : 'save', async () => {
      if (draft.profile) {
        const p = currentProfile();
        const response = await action(validateOnly ? 'validate' : 'save', {
          profile: p,
          enabled: draft.enabled,
        });
        if (!validateOnly && response.result)
          open({
            ...draft.row,
            label: response.result.label,
            enabled: draft.enabled,
            profile: response.result,
            kind: '사용자',
            modified: true,
          });
      } else if (!validateOnly) {
        await action('preferences', {
          id: draft.row.id,
          preferences: {
            label: draft.label,
            ...(!draft.row.model ? { enabled: draft.enabled } : {}),
            defaults: draft.defaults,
          },
        });
        setDirty(false);
        setDraft((current) =>
          current
            ? {
                ...current,
                row: {
                  ...current.row,
                  label: current.label,
                  enabled: current.enabled,
                  modified: true,
                },
              }
            : current,
        );
      }
      notify(validateOnly ? '프로필의 노드와 입력 연결을 확인했어요' : '프로필을 저장했어요');
    });
  }
  async function duplicate() {
    if (!draft) return;
    await perform('duplicate', async () => {
      let p: AutomaticProfile;
      if (draft.profile)
        p = { ...currentProfile(), id: `auto:custom_${crypto.randomUUID()}`, origin: 'custom' };
      else {
        const entry = catalog(info, familyAssignments, [], true).find(
          (e) => e.family === draft.row.id,
        );
        if (!entry) throw new Error('이 계열의 모델을 설치한 뒤 복제해 주세요');
        const selected = selectModel(defaults, entry, info, familyAssignments);
        const graph = buildWorkflow({
          ...selected,
          ...draft.defaults,
          finish: null,
          upscale: null,
          loras: [],
          positive: 'A calm landscape',
        });
        const model = models.find((m) => m.name === entry.name && m.loader === entry.loader);
        p = (await action('import', { workflow: graph, model, media: draft.row.media })).result!;
      }
      p.label = `${draft.label} 복사`;
      open({
        id: p.id,
        label: p.label,
        enabled: true,
        media: p.media,
        kind: '사용자',
        automatic: false,
        modified: false,
        issue: '',
        profile: p,
      });
      setDirty(true);
    });
  }
  function bind(index: number, next: Partial<AutomaticProfile['bindings'][number]>) {
    if (!draft?.profile) return;
    change({
      profile: {
        ...draft.profile,
        bindings: draft.profile.bindings.map((binding, i) =>
          i === index ? { ...binding, ...next } : binding,
        ),
      },
    });
  }
  const scalarInputs = (node: string) =>
    Object.keys(draft?.profile?.graph[node]?.inputs || {}).filter(
      (key) => !Array.isArray(draft!.profile!.graph[node].inputs[key]),
    );
  async function importWorkflow() {
    errorAnchor.current = importInput.current;
    await perform('import', async () => {
      const document = JSON.parse(importText);
      let p: AutomaticProfile;
      if (
        document.format === 'comfymui-generation-profile' &&
        document.version === 1 &&
        document.profile
      )
        p = {
          ...readProfileDocument(document.profile),
          id: `auto:custom_${crypto.randomUUID()}`,
          origin: 'custom',
        };
      else
        p = (
          await action('import', {
            workflow: document,
            media: importMedia,
            model: models.find((m) => m.value === (importModel || models[0]?.value)),
          })
        ).result!;
      open({
        id: p.id,
        label: p.label,
        enabled: true,
        media: p.media,
        kind: '사용자',
        automatic: false,
        modified: false,
        issue: '',
        profile: p,
      });
      setDirty(true);
      setImporting(false);
      setImportText('');
    });
  }

  return (
    <>
      <HeaderActions>
        <HeaderActionButton
          icon={RefreshCw}
          label="프로필 다시 검색"
          busy={Boolean(busy) || status.scanning}
          onClick={() =>
            void perform('refresh', async () => {
              await action('refresh');
              notify('설치 모델의 프로필을 다시 검색하고 있어요');
            })
          }
        />
        <HeaderActionButton
          icon={FileUp}
          label="워크플로 가져오기"
          onClick={() => {
            setImporting(true);
            setError('');
          }}
        />
      </HeaderActions>
      <div className="flex flex-wrap gap-3 border-b border-line px-4 py-3 sm:px-5 lg:px-6">
        {tabs}
        <search className="flex min-w-0 flex-1 gap-2">
          <input
            className="field min-w-0 flex-1"
            type="search"
            aria-label="프로필 검색"
            placeholder="이름과 모델 검색"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="w-28 shrink-0">
            <SelectControl
              aria-label="프로필 필터"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="all">전체</option>
              <option value="model">모델별</option>
              <option value="image">이미지</option>
              <option value="video">영상</option>
              <option value="disabled">사용 안 함</option>
              <option value="pending">확인 필요</option>
            </SelectControl>
          </div>
        </search>
      </div>
      {!canManage ? (
        <p className="p-8 text-center text-sm text-muted">
          연결 설정에서 /comfy로 연결하면 프로필을 관리할 수 있어요
        </p>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5 lg:p-6">
          {status.managementError && (
            <p role="alert" className="mb-3 text-xs text-red-700">
              {status.managementError}
            </p>
          )}
          {draft ? (
            <form
              aria-label="프로필 편집"
              action="/api/generation-profiles/manage"
              method="post"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault();
              }}
              className="mx-auto flex max-w-4xl flex-col gap-4"
            >
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => (dirty ? setConfirm('discard') : setDraft(null))}
                >
                  <ArrowLeft size={14} />
                  목록
                </button>
                <span className="mr-auto text-xs text-muted">
                  {draft.row.kind} | {draft.row.media === 'video' ? '영상' : '이미지'}
                </span>
                {!draft.row.model && (
                  <IconButton
                    icon={Copy}
                    label="프로필 복제"
                    busy={busy === 'duplicate'}
                    disabled={Boolean(busy)}
                    onClick={() => void duplicate()}
                  />
                )}
                {draft.profile && (
                  <IconButton
                    icon={Download}
                    label="프로필 내보내기"
                    onClick={() => {
                      try {
                        downloadJson('generation-profile.json', {
                          format: 'comfymui-generation-profile',
                          version: 1,
                          profile: currentProfile(),
                        });
                      } catch {
                        setError('워크플로 JSON을 확인해 주세요');
                      }
                    }}
                  />
                )}
              </div>
              <fieldset disabled={Boolean(busy)} className="panel flex flex-col gap-4">
                <legend className="sr-only">프로필 기본 정보</legend>
                <label className="flex flex-col gap-1.5 text-xs font-semibold">
                  프로필 이름
                  <input
                    name="label"
                    ref={nameInput}
                    required
                    maxLength={120}
                    className="field"
                    aria-invalid={Boolean(error)}
                    aria-describedby={error ? 'profile-error' : undefined}
                    value={draft.label}
                    onChange={(e) => change({ label: e.target.value })}
                  />
                </label>
                {draft.row.model ? (
                  <p className="break-all text-xs text-muted">
                    {draft.row.model.name} | {draft.row.model.loader}
                  </p>
                ) : (
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      name="enabled"
                      type="checkbox"
                      className="accent-olive"
                      checked={draft.enabled}
                      onChange={(e) => change({ enabled: e.target.checked })}
                    />
                    만들기에서 사용
                  </label>
                )}
                {draft.profile && (
                  <Field label="연결 모델">
                    <SelectControl
                      aria-label="연결 모델"
                      value={draft.profile.models[0]?.name || ''}
                      onChange={(e) =>
                        change({
                          profile: {
                            ...draft.profile!,
                            models: [{ ...draft.profile!.models[0], name: e.target.value }],
                          },
                        })
                      }
                    >
                      {[
                        ...new Set([
                          draft.profile.models[0]?.name,
                          ...models
                            .filter((m) => m.loader === draft.profile!.models[0]?.loader)
                            .map((m) => m.name),
                        ]),
                      ]
                        .filter(Boolean)
                        .map((name) => (
                          <option key={name}>{name}</option>
                        ))}
                    </SelectControl>
                  </Field>
                )}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {(
                    [
                      'width',
                      'height',
                      'steps',
                      'cfg',
                      'denoise',
                      ...(draft.row.media === 'video' ? ['fps', 'seconds'] : []),
                    ] as const
                  ).map((key) => (
                    <label
                      key={key}
                      className="flex min-w-0 flex-col gap-1.5 text-xs font-semibold"
                    >
                      {
                        (
                          {
                            width: '기본 너비',
                            height: '기본 높이',
                            steps: '기본 Steps',
                            cfg: '기본 CFG',
                            denoise: '기본 Denoise',
                            fps: '기본 FPS',
                            seconds: '기본 길이 (초)',
                          } as Record<string, string>
                        )[key]
                      }
                      <input
                        className="field"
                        type="number"
                        name={key}
                        required
                        min={
                          ['width', 'height'].includes(key)
                            ? 64
                            : key === 'cfg' || key === 'denoise'
                              ? 0
                              : key === 'seconds'
                                ? 0.1
                                : 1
                        }
                        max={
                          ['width', 'height'].includes(key)
                            ? 4096
                            : key === 'denoise'
                              ? 1
                              : key === 'cfg'
                                ? 30
                                : key === 'seconds'
                                  ? 20
                                  : key === 'fps'
                                    ? 120
                                    : 150
                        }
                        step={
                          ['width', 'height'].includes(key)
                            ? draft.profile?.multiple ||
                              generationProfiles.find(
                                (p) => p.id === (draft.row.model?.family || draft.row.id),
                              )?.multiple ||
                              8
                            : key === 'steps'
                              ? 1
                              : 0.05
                        }
                        value={draft.defaults[key as keyof typeof draft.defaults]}
                        onChange={(e) =>
                          change({ defaults: { ...draft.defaults, [key]: Number(e.target.value) } })
                        }
                      />
                    </label>
                  ))}
                </div>
                <div className="grid grid-cols-2 gap-3">
                  {(['sampler', 'scheduler'] as const).map((key) => (
                    <Field key={key} label={`기본 ${key === 'sampler' ? 'Sampler' : 'Scheduler'}`}>
                      <SelectControl
                        aria-label={`기본 ${key}`}
                        value={draft.defaults[key]}
                        onChange={(e) =>
                          change({ defaults: { ...draft.defaults, [key]: e.target.value } })
                        }
                      >
                        {[
                          ...new Set([
                            draft.defaults[key],
                            ...comboOptions(
                              info,
                              'KSampler',
                              key === 'sampler' ? 'sampler_name' : 'scheduler',
                            ),
                          ]),
                        ].map((v) => (
                          <option key={v}>{v}</option>
                        ))}
                      </SelectControl>
                    </Field>
                  ))}
                </div>
              </fieldset>
              {draft.profile ? (
                <>
                  <section className="panel flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-bold">입력 연결</h2>
                      <IconButton
                        icon={Plus}
                        label="입력 연결 추가"
                        onClick={() => {
                          const node = Object.keys(draft.profile!.graph).find(
                            (id) => scalarInputs(id).length,
                          )!;
                          change({
                            profile: {
                              ...draft.profile!,
                              bindings: [
                                ...draft.profile!.bindings,
                                { key: 'negative', node, input: scalarInputs(node)[0] || '' },
                              ],
                            },
                          });
                        }}
                      />
                    </div>
                    {draft.profile.bindings.map((b, index) => (
                      <div
                        key={index}
                        className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_auto] gap-2 rounded-lg bg-paper p-3"
                      >
                        <SelectControl
                          aria-label={`연결 ${index + 1} 역할`}
                          value={b.key}
                          onChange={(e) => bind(index, { key: e.target.value })}
                        >
                          {Object.entries(roles).map(([key, value]) => (
                            <option key={key} value={key}>
                              {value}
                            </option>
                          ))}
                        </SelectControl>
                        <SelectControl
                          aria-label={`연결 ${index + 1} 노드`}
                          value={b.node}
                          onChange={(e) =>
                            bind(index, {
                              node: e.target.value,
                              input: scalarInputs(e.target.value)[0] || '',
                            })
                          }
                        >
                          {Object.entries(draft.profile!.graph)
                            .filter(([id]) => scalarInputs(id).length)
                            .map(([id, node]) => (
                              <option key={id} value={id}>
                                {id} | {node.class_type}
                              </option>
                            ))}
                        </SelectControl>
                        <IconButton
                          icon={Trash2}
                          label={`연결 ${index + 1} 제거`}
                          danger
                          onClick={() =>
                            change({
                              profile: {
                                ...draft.profile!,
                                bindings: draft.profile!.bindings.filter((_, i) => i !== index),
                              },
                            })
                          }
                        />
                        <div className="col-span-2">
                          <SelectControl
                            aria-label={`연결 ${index + 1} 입력`}
                            value={b.input}
                            onChange={(e) => bind(index, { input: e.target.value })}
                          >
                            {scalarInputs(b.node).map((key) => (
                              <option key={key}>{key}</option>
                            ))}
                          </SelectControl>
                        </div>
                      </div>
                    ))}
                  </section>
                  <details className="panel">
                    <summary className="cursor-pointer text-xs font-semibold">
                      워크플로와 파일 연결 직접 편집
                    </summary>
                    <p className="mt-3 text-2xs leading-relaxed text-muted">
                      노드 값과 노드 사이 연결을 JSON으로 수정하고 적용한 뒤 입력 역할을 맞춰 주세요
                    </p>
                    <label className="mt-3 flex flex-col gap-1.5 text-xs font-semibold">
                      실행 워크플로 JSON
                      <textarea
                        name="graph"
                        className="field min-h-64 resize-y font-mono text-xs"
                        spellCheck={false}
                        value={draft.graphText}
                        onChange={(e) => change({ graphText: e.target.value })}
                      />
                    </label>
                    <button
                      type="button"
                      className="btn-secondary mt-3"
                      onClick={() => {
                        try {
                          change({ profile: currentProfile() });
                          notify('워크플로를 입력 연결 편집기에 적용했어요');
                        } catch {
                          errorAnchor.current = nameInput.current;
                          setError('워크플로 JSON의 노드 형식을 확인해 주세요');
                        }
                      }}
                    >
                      워크플로 적용
                    </button>
                  </details>
                </>
              ) : (
                !draft.row.model && (
                  <div className="panel text-xs leading-relaxed text-muted">
                    기본 제공 프로필의 노드와 파일 연결은 복제한 사용자 프로필에서 편집할 수 있어요
                  </div>
                )
              )}
              <div className="sticky bottom-0 flex flex-wrap justify-end gap-2 rounded-xl border border-line bg-white p-3 shadow-sm">
                <span className="mr-auto flex items-center">
                  {draft.row.automatic || !draft.profile ? (
                    draft.row.modified && (
                      <IconButton
                        icon={RotateCcw}
                        label="프로필 원래대로"
                        onClick={() => setConfirm('reset')}
                      />
                    )
                  ) : (
                    <IconButton
                      icon={Trash2}
                      danger
                      label="프로필 삭제"
                      onClick={() => setConfirm('delete')}
                    />
                  )}
                </span>
                {draft.profile && (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={Boolean(busy)}
                    onClick={() => void save(true)}
                  >
                    {busy === 'validate' ? <Spinner /> : <ShieldCheck size={14} />}검증
                  </button>
                )}
                <button type="submit" className="btn-primary" disabled={Boolean(busy)}>
                  {busy === 'save' ? <Spinner /> : <Save size={14} />}저장
                </button>
              </div>
            </form>
          ) : (
            <>
              <div className="mb-3 flex items-center justify-between gap-2 text-xs text-muted">
                <span>생성 프로필 {visible.length}개</span>
                <span role="status">
                  {status.scanning ? '자동 연결 확인 중' : '프로필을 선택해 편집해 주세요'}
                </span>
              </div>
              {!loaded && !status.entries ? (
                <div
                  className="h-28 animate-pulse rounded-2xl bg-stone"
                  aria-label="프로필 불러오는 중"
                />
              ) : visible.length ? (
                <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2 xl:grid-cols-3">
                  {visible.map((row) => (
                    <li
                      key={row.id}
                      className="flex flex-col gap-3 rounded-2xl border border-line bg-white p-4"
                    >
                      <button
                        className="flex min-w-0 flex-1 flex-col gap-2 text-left"
                        type="button"
                        onClick={() => open(row)}
                      >
                        <span className="break-all text-sm font-bold">{row.label}</span>
                        <span className="text-2xs text-muted">
                          {row.kind} | {row.media === 'video' ? '영상' : '이미지'} |{' '}
                          {row.model
                            ? row.modified
                              ? '저장한 권장값'
                              : '기본 권장값'
                            : row.enabled
                              ? '사용 중'
                              : '사용 안 함'}
                        </span>
                        {row.model && (
                          <span className="break-all text-2xs text-muted">{row.model.name}</span>
                        )}
                        {row.profile && (
                          <span className="break-all text-2xs text-muted">
                            {row.profile.models.map((m) => m.name).join(', ')}
                          </span>
                        )}
                        {row.issue && (
                          <span className="break-keep text-2xs text-amber-800">
                            확인 필요: {row.issue}
                          </span>
                        )}
                      </button>
                      <div className="flex items-center justify-between gap-2">
                        <button type="button" className="btn-secondary" onClick={() => open(row)}>
                          편집
                        </button>
                        {!row.model && (
                          <label className="flex items-center gap-2 text-xs">
                            {busy === row.id && <Spinner />}
                            <input
                              type="checkbox"
                              aria-label={`${row.label} 사용`}
                              checked={useOverrides[row.id] ?? row.enabled}
                              disabled={Boolean(busy)}
                              className="accent-olive"
                              onChange={(e) => {
                                const enabled = e.target.checked;
                                setUseOverrides((prev) => ({ ...prev, [row.id]: enabled }));
                                void perform(row.id, async () => {
                                  try {
                                    await action('preferences', {
                                      id: row.id,
                                      preferences: { enabled },
                                    });
                                  } finally {
                                    setUseOverrides((prev) => {
                                      const next = { ...prev };
                                      delete next[row.id];
                                      return next;
                                    });
                                  }
                                });
                              }}
                            />
                            사용
                          </label>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="p-10 text-center text-sm text-muted">조건에 맞는 프로필이 없어요</p>
              )}
              {status.pending.length > 0 && (
                <section className="panel mt-4">
                  <h2 className="text-sm font-bold">연결 대기</h2>
                  <ul className="mt-3 flex flex-col gap-3">
                    {status.pending.map((p) => (
                      <li key={p.name} className="break-all text-xs">
                        {p.name}
                        <span className="mt-1 block break-keep text-2xs text-muted">
                          {p.reason}
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
        </div>
      )}
      <FieldError id="profile-error" anchor={errorAnchor} message={error} />
      <Modal
        title="워크플로 가져오기"
        open={importing}
        onClose={() => {
          if (!busy) {
            setImporting(false);
            setError('');
          }
        }}
        confirmOnEnter={false}
        size="lg"
        footer={
          <>
            <button
              type="button"
              className="btn-secondary"
              disabled={Boolean(busy)}
              onClick={() => setImporting(false)}
            >
              취소
            </button>
            <button
              type="submit"
              form="profile-import-form"
              className="btn-primary"
              disabled={Boolean(busy)}
            >
              {busy === 'import' ? <Spinner /> : <FileUp size={14} />}가져오기
            </button>
          </>
        }
      >
        <form
          id="profile-import-form"
          action="/api/generation-profiles/manage"
          method="post"
          onSubmit={(e) => {
            e.preventDefault();
            void importWorkflow();
          }}
          className="flex flex-col gap-3"
        >
          <p className="text-xs leading-relaxed text-muted">
            ComfyUI 워크플로, API 형식 JSON 또는 내보낸 생성 프로필을 가져올 수 있어요
          </p>
          <label className="flex flex-col gap-1.5 text-xs font-semibold">
            JSON 파일
            <input
              name="file"
              className="field"
              type="file"
              accept=".json,application/json"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                if (file.size > 2_000_000) {
                  errorAnchor.current = importInput.current;
                  setError('2MB 이하의 JSON 파일을 가져와 주세요');
                  return;
                }
                setImportText(await file.text());
                setError('');
              }}
            />
          </label>
          <fieldset className="flex gap-4">
            <legend className="mb-2 text-xs font-semibold">생성 종류</legend>
            {(['image', 'video'] as const).map((media) => (
              <label key={media} className="flex items-center gap-2 text-xs">
                <input
                  type="radio"
                  name="media"
                  value={media}
                  checked={importMedia === media}
                  onChange={() => setImportMedia(media)}
                />
                {media === 'image' ? '이미지' : '영상'}
              </label>
            ))}
          </fieldset>
          <Field label="연결할 설치 모델">
            <SelectControl
              aria-label="가져올 프로필 모델"
              value={importModel || models[0]?.value || ''}
              onChange={(e) => setImportModel(e.target.value)}
            >
              {models.map((model) => (
                <option key={model.value} value={model.value}>
                  {model.name} | {model.loader}
                </option>
              ))}
            </SelectControl>
          </Field>
          <label className="flex flex-col gap-1.5 text-xs font-semibold">
            워크플로 JSON
            <textarea
              name="workflow"
              ref={importInput}
              required
              className="field min-h-52 resize-y font-mono text-xs"
              spellCheck={false}
              value={importText}
              onChange={(e) => {
                setImportText(e.target.value);
                setError('');
              }}
            />
          </label>
        </form>
      </Modal>
      <Modal
        title={
          confirm === 'delete'
            ? '프로필 삭제'
            : confirm === 'reset'
              ? '프로필 원래대로'
              : '편집 취소'
        }
        open={Boolean(confirm)}
        onClose={() => !busy && setConfirm(null)}
        footer={
          <>
            <button
              type="button"
              className="btn-secondary"
              disabled={Boolean(busy)}
              onClick={() => setConfirm(null)}
            >
              취소
            </button>
            <button
              type="button"
              className="btn-primary"
              disabled={Boolean(busy)}
              onClick={() => {
                if (confirm === 'discard') {
                  setDraft(null);
                  setDirty(false);
                  setConfirm(null);
                  return;
                }
                void perform('confirm', async () => {
                  await action(confirm!, { id: draft?.row.id });
                  setDraft(null);
                  setConfirm(null);
                  setDirty(false);
                  notify('프로필 관리 내용을 반영했어요');
                });
              }}
            >
              {busy === 'confirm' && <Spinner />}확인
            </button>
          </>
        }
      >
        <p className="text-sm leading-relaxed">
          {confirm === 'delete'
            ? '이 사용자 프로필을 삭제할까요? 연결된 모델 파일은 유지합니다'
            : confirm === 'reset'
              ? draft?.row.model
                ? '저장한 모델 권장값을 기본값으로 되돌릴까요?'
                : '이 프로필의 수정 내용과 사용 여부를 원래 설정으로 되돌릴까요?'
              : '저장하지 않은 편집 내용을 닫을까요?'}
        </p>
      </Modal>
    </>
  );
}
