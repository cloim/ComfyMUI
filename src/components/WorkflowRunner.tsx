import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ChevronDown,
  ChevronUp,
  ListChecks,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  WandSparkles,
} from 'lucide-react';
import { useDatabaseState } from '../db-state';
import { useStudioSelector } from '../studio';
import { imageUrl, uploadImage } from '../api';
import { newId, randomSeed, type ImageRef } from '../domain';
import { assistEncoder, NO_TEXT_ENCODER, writePrompt } from '../assist';
import {
  addLoras,
  compileWorkflow,
  editable,
  fieldLabel,
  fieldRole,
  listWorkflows,
  loadWorkflow,
  loraAnchor,
  loraNodeOf,
  arrangeFields,
  fieldChoices,
  fieldPrefs,
  notInstalled,
  promptContext,
  reorderFields,
  runOverrides,
  specChoices,
  suggestFields,
  switchGroups,
  type CompiledWorkflow,
  type ExtraLora,
  type FieldPrefs,
  type FieldRole,
  type SwitchGroup,
  type WidgetSource,
  type WorkflowEntry,
} from '../workflow-runner';
import {
  Field,
  IconButton,
  Modal,
  Numeric,
  Section,
  SelectControl,
  Slider,
  SortableList,
  Spinner,
} from './ui';
import { DraftInput, DraftTextarea } from './DraftField';
import { HeaderActions } from './HeaderActions';

// What the user chose for one saved workflow: changes to the suggested fields and their
// order (see FieldPrefs), entered values and the per-seed "new seed every run" switch. A prompt field is written
// from a Korean request (`intents`) unless switched to `direct`; `converted` is the request
// the current prompt text was written from. `loras` are chained after the workflow's LoRA.
type WorkflowInputs = FieldPrefs & {
  loras?: ExtraLora[];
  values: Record<string, unknown>;
  random: Record<string, boolean>;
  intents?: Record<string, string>;
  converted?: Record<string, string>;
  direct?: Record<string, boolean>;
};
const emptyInputs: WorkflowInputs = { values: {}, random: {} };

export function WorkflowRunner() {
  const {
    base,
    connected,
    info,
    generate,
    busy,
    settings,
    notify,
    textEncoder,
    familyAssignments,
  } = useStudioSelector((s) => ({
    base: s.connection.base,
    connected: s.connectionState === 'connected',
    info: s.info,
    generate: s.generate,
    busy: s.busy,
    settings: s.settings,
    notify: s.notify,
    textEncoder: s.textEncoder,
    familyAssignments: s.familyAssignments,
  }));
  const [path, setPath] = useDatabaseState<string>('cm-workflow-path', '');
  const [saved, setSaved] = useDatabaseState<Record<string, WorkflowInputs>>(
    'cm-workflow-inputs',
    {},
  );
  const [list, setList] = useState<WorkflowEntry[] | null>(null);
  const [listError, setListError] = useState('');
  const [document, setDocument] = useState<{ path: string; data: unknown } | null>(null);
  const [documentError, setDocumentError] = useState('');
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState(false);
  const [countText, setCountText] = useState('1');
  const [uploading, setUploading] = useState('');
  const [running, setRunning] = useState(false);
  const [writing, setWriting] = useState('');
  const writeAbort = useRef<AbortController | null>(null);
  const encoder = assistEncoder(info, textEncoder);

  useEffect(() => {
    if (!connected) return;
    const controller = new AbortController();
    setListError('');
    listWorkflows(base, controller.signal)
      .then(setList)
      .catch((error) => {
        if (!controller.signal.aborted) setListError((error as Error).message);
      });
    return () => controller.abort();
  }, [base, connected, revision]);

  useEffect(() => {
    if (!connected || !path) return setDocument(null);
    const controller = new AbortController();
    setDocumentError('');
    loadWorkflow(base, path, controller.signal)
      .then((data) => setDocument({ path, data }))
      .catch((error) => {
        if (controller.signal.aborted) return;
        setDocument(null);
        setDocumentError((error as Error).message);
      });
    return () => controller.abort();
  }, [base, connected, path, revision]);

  const loaded = document?.path === path ? document : null;
  const inputs = saved[path] || emptyInputs;
  // Entered values decide switches, so turning a LoRA on or off changes the inputs shown.
  const result = useMemo((): { workflow?: CompiledWorkflow; error?: string } | null => {
    if (!loaded || !info) return null;
    try {
      return { workflow: compileWorkflow(loaded.data, info, inputs.values) };
    } catch (error) {
      return { error: (error as Error).message };
    }
  }, [loaded, info, inputs.values]);
  const compiled = result?.workflow;
  const sources = useMemo(
    () => new Map((compiled?.sources || []).map((s) => [s.id, s])),
    [compiled],
  );
  const fields = compiled ? arrangeFields(compiled, inputs) : [];
  const roles = new Map(
    compiled ? compiled.sources.map((s) => [s.id, fieldRole(s, compiled.graph)]) : [],
  );
  const labels = uniqueLabels(fields.map((id) => fieldLabel(sources.get(id)!, roles.get(id)!)));
  const valueOf = (s: WidgetSource) =>
    Object.hasOwn(inputs.values, s.id) ? inputs.values[s.id] : s.value;
  // Extra LoRAs need a LoRA in the workflow to follow; while it is switched off they rest.
  const anchor = compiled ? loraAnchor(compiled.graph) : undefined;
  const loraChoices =
    anchor && info
      ? specChoices(info[compiled!.graph[anchor].class_type]?.input.required?.lora_name).filter(
          (c): c is string => typeof c === 'string',
        )
      : [];
  const extraLoras = anchor ? inputs.loras || [] : [];
  const setLoras = (loras: ExtraLora[]) => update((current) => ({ ...current, loras }));
  // Each shown on/off field with the fields that show only while it is on. A field under
  // several switches belongs to the innermost one.
  const groups = useMemo(
    () =>
      compiled && loaded && info
        ? switchGroups(loaded.data, info, inputs.values, compiled, inputs)
        : new Map<string, SwitchGroup>(),
    [compiled, loaded, info, inputs],
  );
  const owner = new Map<string, string>();
  for (const id of fields) {
    let best: string | undefined;
    for (const [toggle, group] of groups)
      if (
        toggle !== id &&
        group.fields.includes(id) &&
        (!best || groups.get(best)!.fields.length > group.fields.length)
      )
        best = toggle;
    if (best) owner.set(id, best);
  }
  // The workflow's own LoRAs show as cards like the added ones: the file with the strengths
  // set on the same node.
  const loraCards = new Map<string, string[]>();
  for (const id of fields) {
    const node = compiled && loraNodeOf(compiled.graph, sources.get(id)!);
    if (!node || !/^lora_name(_\d+)?$/.test(sources.get(id)!.widget)) continue;
    loraCards.set(
      id,
      fields.filter(
        (x) =>
          /^strength_(model|clip)(_\d+)?$/.test(sources.get(x)!.widget) &&
          loraNodeOf(compiled!.graph, sources.get(x)!) === node,
      ),
    );
  }
  const inCard = new Set([...loraCards.values()].flat());
  const cardLabel = (id: string) =>
    loraCards.size > 1 ? `LoRA ${[...loraCards.keys()].indexOf(id) + 1}` : 'LoRA';
  // The added LoRAs show below the workflow's own LoRA fields, else in the group of the
  // switch that turns that LoRA on, else last.
  const loraField = anchor
    ? [...fields]
        .reverse()
        .find(
          (id) =>
            !inCard.has(id) &&
            (sources.get(id)!.targets.includes(anchor) || id.startsWith(`${anchor}#`)),
        )
    : undefined;
  const loraGroup = loraField
    ? undefined
    : [...groups]
        .filter(([, group]) => group.lora)
        .sort(([, a], [, b]) => a.fields.length - b.fields.length)[0]?.[0];
  const loraPlaced = Boolean(loraField || loraGroup);
  const loraBlock = anchor && (
    <ExtraLoras
      key="extra-loras"
      loras={extraLoras}
      choices={loraChoices}
      used={[compiled!.graph[anchor].inputs.lora_name as string]}
      onChange={setLoras}
    />
  );

  function update(change: (current: WorkflowInputs) => WorkflowInputs) {
    setSaved((all) => ({ ...all, [path]: change(all[path] || emptyInputs) }));
  }
  const setValue = (id: string, value: unknown) =>
    update((current) => ({ ...current, values: { ...current.values, [id]: value } }));
  // A field turned off loses its entries, so it runs with the workflow's value again.
  function forget(current: WorkflowInputs, gone: (id: string) => boolean): WorkflowInputs {
    const keep = <T,>(map: Record<string, T> = {}) =>
      Object.fromEntries(Object.entries(map).filter(([id]) => !gone(id)));
    return {
      ...current,
      values: keep(current.values),
      random: keep(current.random),
      intents: keep(current.intents),
      converted: keep(current.converted),
      direct: keep(current.direct),
    };
  }
  // The earlier fixed `fields` list is replaced by the equivalent changes on first edit.
  const prefsOf = ({ fields: _fields, ...current }: WorkflowInputs) => ({
    ...current,
    ...fieldPrefs(compiled!, { fields: _fields, ...current }),
  });
  function toggleField(id: string, on: boolean) {
    update((current) => {
      const prefs = prefsOf(current);
      const next = {
        ...prefs,
        added: [...prefs.added.filter((x) => x !== id), ...(on ? [id] : [])],
        hidden: [...prefs.hidden.filter((x) => x !== id), ...(on ? [] : [id])],
      };
      return on ? next : forget(next, (x) => x === id);
    });
  }
  const reorder = (shown: string[]) =>
    update((current) => ({ ...prefsOf(current), order: reorderFields(compiled!, current, shown) }));
  function resetFields() {
    const suggested = new Set(suggestFields(compiled!));
    update(({ fields: _f, order: _o, added: _a, hidden: _h, ...current }) =>
      forget(current, (id) => !suggested.has(id)),
    );
  }
  const korean = (id: string) =>
    roles.get(id) === 'prompt' && Boolean(encoder) && !inputs.direct?.[id];
  const intentOf = (id: string) => inputs.intents?.[id] ?? '';
  // Prompt fields whose Korean request changed since their prompt was written.
  const stale = (ids: string[]) =>
    ids.filter(
      (id) => korean(id) && intentOf(id).trim() && inputs.converted?.[id] !== intentOf(id),
    );

  // Writes English prompts from the Korean requests and returns them by field.
  async function writePrompts(ids: string[]) {
    if (!compiled || !encoder) throw new Error(NO_TEXT_ENCODER);
    const controller = new AbortController();
    writeAbort.current = controller;
    const written: Record<string, string> = {};
    try {
      for (const id of ids) {
        setWriting(id);
        const context = promptContext(
          { ...compiled, graph: addLoras(compiled.graph, extraLoras) },
          inputs.values,
        );
        const text = await writePrompt(
          base,
          encoder,
          {
            mode: context.mode,
            idea: intentOf(id),
            family: 'comfyui-workflow',
            video: context.video,
            ...(context.model && { model: context.model, loras: context.loras }),
          },
          context.photo ? imageRef(context.photo) : undefined,
          controller.signal,
        );
        written[id] = text;
        update((current) => ({
          ...current,
          values: { ...current.values, [id]: text },
          converted: { ...current.converted, [id]: intentOf(id) },
        }));
      }
      return written;
    } finally {
      writeAbort.current = null;
      setWriting('');
    }
  }
  async function preview(id: string) {
    try {
      await writePrompts([id]);
    } catch (error) {
      if ((error as Error).name !== 'AbortError') notify((error as Error).message);
    }
  }

  async function upload(source: WidgetSource, file: File | undefined) {
    if (!file) return;
    setUploading(source.id);
    try {
      const image = await uploadImage(base, file, 'workflow', newId());
      setValue(
        source.id,
        image.subfolder ? `${image.subfolder}/${image.filename}` : image.filename,
      );
    } catch (error) {
      notify((error as Error).message);
    } finally {
      setUploading('');
    }
  }

  async function run() {
    if (!compiled || !loaded || !info) return;
    const count = Math.min(20, Math.max(1, Math.round(Number(countText) || 1)));
    setCountText(String(count));
    const empty = fields.find((id) => {
      const value = valueOf(sources.get(id)!);
      return typeof value === 'number' && !Number.isFinite(value);
    });
    if (empty) return notify(`${labels[fields.indexOf(empty)]} 값을 입력해 주세요`);
    const missing = compiled.sources.filter((s) => notInstalled(s, valueOf(s)));
    if (missing.length)
      return notify(
        `서버에 없는 값이 있어요: ${missing
          .map((s) => fieldLabel(s, roles.get(s.id)!))
          .join(', ')}. 입력 항목 편집에서 설치된 항목으로 바꿔 주세요`,
      );
    const absent = extraLoras.filter((l) => !loraChoices.includes(l.name));
    if (absent.length)
      return notify(`서버에 없는 LoRA가 있어요: ${absent.map((l) => l.name).join(', ')}`);
    setRunning(true);
    try {
      // Requests are written once, then every run of the batch uses the same prompts.
      const values = { ...inputs.values, ...(await writePrompts(stale(fields))) };
      const prompts = fields.filter((id) => roles.get(id) === 'prompt');
      const prompt = prompts
        .map((id) => values[id] ?? sources.get(id)!.value)
        .find((value): value is string => typeof value === 'string' && Boolean(value.trim()));
      const intent = prompts
        .filter(korean)
        .map(intentOf)
        .find((text) => text.trim());
      for (let i = 0; i < count; i++) {
        const { graph } = compileWorkflow(
          loaded.data,
          info,
          runOverrides(compiled.sources, fields, values, inputs.random, randomSeed),
        );
        const ok = await generate(
          {
            ...settings,
            workflow: addLoras(graph, extraLoras),
            workflowName: path,
            positive: prompt || '',
            negative: '',
            random: false,
            batch: 1,
            loras: [],
            upscale: null,
            finish: null,
            firstFrame: null,
            identityImage: null,
            editSource: undefined,
            editSourceBase: undefined,
            editReferences: undefined,
            originalIntent: intent,
          },
          undefined,
          false,
        );
        if (!ok) break;
      }
    } catch (error) {
      if ((error as Error).name !== 'AbortError') notify((error as Error).message);
    } finally {
      setRunning(false);
    }
  }

  // An on/off field and the fields it brings show together in a bordered group.
  function renderItem(id: string): ReactNode {
    if (inCard.has(id)) return null;
    const index = fields.indexOf(id);
    const source = sources.get(id)!;
    const strengths = loraCards.get(id) || [];
    const both = strengths.length > 1;
    const field =
      loraCards.has(id) && typeof valueOf(source) === 'string' ? (
        <LoraCard
          key={id}
          label={cardLabel(id)}
          name={valueOf(source) as string}
          choices={fieldChoices(source, valueOf(source), familyAssignments)}
          onName={(name) => setValue(id, name)}
          strengths={strengths.map((x) => ({
            label: `${cardLabel(id)} ${both ? (/clip/.test(x) ? 'CLIP 강도' : '모델 강도') : '강도'}`,
            value: Number(valueOf(sources.get(x)!)),
            onChange: (value) => setValue(x, value),
          }))}
        />
      ) : roles.get(id) === 'prompt' && encoder && typeof valueOf(source) === 'string' ? (
        <PromptField
          key={id}
          label={labels[index]}
          korean={korean(id)}
          intent={intentOf(id)}
          prompt={valueOf(source) as string}
          stale={stale([id]).length > 0}
          writing={writing === id}
          disabled={Boolean(writing) || running}
          onKorean={(on) =>
            update((current) => ({
              ...current,
              direct: { ...current.direct, [id]: !on },
            }))
          }
          onIntent={(text) =>
            update((current) => ({
              ...current,
              intents: { ...current.intents, [id]: text },
            }))
          }
          // An edited prompt stands for the current request and is kept.
          onPrompt={(text) =>
            update((current) => ({
              ...current,
              values: { ...current.values, [id]: text },
              converted: { ...current.converted, [id]: current.intents?.[id] ?? '' },
            }))
          }
          onPreview={() => void preview(id)}
        />
      ) : (
        <WorkflowField
          key={id}
          source={source}
          role={roles.get(id)!}
          label={labels[index]}
          value={valueOf(source)}
          choices={fieldChoices(source, valueOf(source), familyAssignments)}
          random={inputs.random[id] ?? source.control === 'randomize'}
          base={base}
          uploading={uploading === id}
          onChange={(value) => setValue(id, value)}
          onRandom={(random) =>
            update((current) => ({
              ...current,
              random: { ...current.random, [id]: random },
            }))
          }
          onUpload={(file) => void upload(source, file)}
        />
      );
    const lora = id === loraField ? loraBlock : null;
    if (!groups.has(id)) return [field, lora];
    return (
      <div
        key={`group-${id}`}
        role="group"
        aria-label={labels[index]}
        className="flex min-w-0 flex-col gap-3.5 rounded-lg border border-line p-2.5"
      >
        {field}
        {lora}
        {fields.filter((x) => owner.get(x) === id).map(renderItem)}
        {loraGroup === id && loraBlock}
      </div>
    );
  }

  const folders = groupByFolder(list || []);
  const ready = connected && Boolean(compiled) && !busy && !running && !uploading && !writing;
  return (
    <>
      {/* The workflow list and refresh share one row; the 워크플로 tab above names it. */}
      <section className="panel">
        <div className="flex min-w-0 items-center gap-2" data-ui-audit-row>
          <div className="min-w-0 flex-1">
            <SelectControl
              aria-label="ComfyUI 워크플로"
              value={path}
              disabled={!connected || !list}
              onChange={(e) => setPath(e.target.value)}
            >
              <option value="">{list ? '워크플로를 선택해 주세요' : '목록을 불러오는 중'}</option>
              {path && list && !list.some((e) => e.path === path) && (
                <option value={path}>{path} (찾을 수 없음)</option>
              )}
              {folders.map(([folder, entries]) =>
                folder ? (
                  <optgroup key={folder} label={folder}>
                    {entries.map((e) => (
                      <option key={e.path} value={e.path}>
                        {e.path.slice(folder.length + 1).replace(/\.json$/i, '')}
                      </option>
                    ))}
                  </optgroup>
                ) : (
                  entries.map((e) => (
                    <option key={e.path} value={e.path}>
                      {e.path.replace(/\.json$/i, '')}
                    </option>
                  ))
                ),
              )}
            </SelectControl>
          </div>
          <IconButton
            icon={RefreshCw}
            label="워크플로 목록 새로고침"
            className="h-9 w-9 shrink-0"
            disabled={!connected}
            onClick={() => setRevision((r) => r + 1)}
          />
        </div>
        {list && !list.length && (
          <p className="mt-2 text-2xs text-muted">
            ComfyUI에서 워크플로를 저장하면 여기에 표시돼요
          </p>
        )}
        {!connected && (
          <p className="mt-2 text-2xs text-muted">연결 설정에서 ComfyUI 서버를 연결해 주세요</p>
        )}
        {(listError || documentError || result?.error) && (
          <p
            role="alert"
            className="mt-2.5 whitespace-pre-wrap rounded-lg bg-red-50 p-2.5 text-xs leading-relaxed text-red-800 [overflow-wrap:anywhere]"
          >
            {result?.error
              ? `이 워크플로는 실행할 수 없어요. ${result.error}`
              : listError || documentError}
          </p>
        )}
        {path && !loaded && !documentError && connected && (
          <p className="mt-2 flex items-center gap-1.5 text-2xs text-muted">
            <Spinner /> 워크플로를 불러오는 중
          </p>
        )}
      </section>
      {compiled && (
        <Section
          title="입력"
          icon={ListChecks}
          action={
            <button type="button" className="btn-secondary" onClick={() => setEditing(true)}>
              입력 항목 편집
            </button>
          }
        >
          <div className="flex flex-col gap-3.5">
            {fields.length === 0 && (
              <p className="text-xs text-muted">
                표시할 입력이 없어요. 입력 항목 편집에서 바꿀 값을 골라 주세요
              </p>
            )}
            {fields.filter((id) => !owner.has(id)).map(renderItem)}
            {!loraPlaced && loraBlock}
          </div>
          {/* Count and 만들기 sit in the top bar; what the run is doing shows here. */}
          {(writing || compiled.media === 'video') && (
            <div className="mt-4 flex items-center gap-2 border-t border-line pt-3.5">
              <p aria-live="polite" className="min-w-0 flex-1 text-2xs leading-relaxed text-muted">
                {writing ? '프롬프트를 쓰고 있어요' : '영상을 만드는 워크플로예요'}
              </p>
              {writing && (
                <button
                  type="button"
                  className="btn-secondary shrink-0"
                  onClick={() => writeAbort.current?.abort()}
                >
                  준비 취소
                </button>
              )}
            </div>
          )}
        </Section>
      )}
      {compiled && (
        <HeaderActions>
          <label className="relative w-[72px] shrink-0" title="2회 이상이면 이어서 생성">
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={20}
              step={1}
              aria-label="생성 횟수"
              value={countText}
              onChange={(e) => setCountText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && ready) void run();
              }}
              className="field pr-6 text-center font-mono [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            />
            <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-2xs text-muted">
              회
            </span>
          </label>
          <button
            type="button"
            data-testid="workflow-generate"
            className="btn-primary flex shrink-0 items-center gap-1.5"
            disabled={!ready}
            onClick={() => void run()}
          >
            {running || busy ? <Spinner /> : <Sparkles size={15} />}
            만들기
          </button>
        </HeaderActions>
      )}
      {compiled && (
        <FieldEditor
          open={editing}
          onClose={() => setEditing(false)}
          workflow={compiled}
          fields={fields}
          customized={Boolean(
            inputs.fields || inputs.order || inputs.added?.length || inputs.hidden?.length,
          )}
          onToggle={toggleField}
          onReorder={reorder}
          onReset={resetFields}
        />
      )}
    </>
  );
}

// One LoRA: the file and its strengths. Added LoRAs can be removed.
function LoraCard({
  label,
  name,
  choices,
  onName,
  strengths,
  onRemove,
}: {
  label: string;
  name: string;
  choices: string[];
  onName: (name: string) => void;
  strengths: { label: string; value: number; onChange: (value: number) => void }[];
  onRemove?: () => void;
}) {
  const missing = !choices.includes(name);
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-line p-2.5">
      <div className="flex min-h-4 items-center justify-between gap-2">
        <span className="text-xs font-semibold text-ink/80">{label}</span>
        {onRemove && (
          <IconButton
            icon={Trash2}
            danger
            className="-my-1.5 -mr-1"
            label={`${label} 제거`}
            onClick={onRemove}
          />
        )}
      </div>
      <SelectControl
        aria-label={label}
        value={name}
        className={missing ? 'border-red-300 bg-red-50' : ''}
        onChange={(e) => onName(e.target.value)}
      >
        {missing && (
          <option value={name} disabled>
            {name} (서버에 없음)
          </option>
        )}
        {choices.map((choice) => (
          <option key={choice} value={choice}>
            {choice}
          </option>
        ))}
      </SelectControl>
      {missing && (
        <p className="text-2xs text-red-700">서버에 없는 값이에요. 설치된 항목을 골라 주세요</p>
      )}
      {strengths.map((strength) => (
        <Slider
          key={strength.label}
          label={strength.label}
          value={strength.value}
          onChange={strength.onChange}
        />
      ))}
    </div>
  );
}

// LoRAs added after the workflow's own LoRA, each with a strength for the model.
function ExtraLoras({
  loras,
  choices,
  used,
  onChange,
}: {
  loras: ExtraLora[];
  choices: string[];
  used: string[];
  onChange: (loras: ExtraLora[]) => void;
}) {
  const change = (index: number, lora: Partial<ExtraLora>) =>
    onChange(loras.map((item, i) => (i === index ? { ...item, ...lora } : item)));
  function add() {
    const taken = [...used, ...loras.map((l) => l.name)];
    const name = choices.find((c) => !taken.includes(c)) ?? choices[0];
    onChange([...loras, { name, strength: 1 }]);
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {loras.map((lora, index) => {
        const label = `추가 LoRA ${index + 1}`;
        return (
          <LoraCard
            key={index}
            label={label}
            name={lora.name}
            choices={choices}
            onName={(name) => change(index, { name })}
            strengths={[
              {
                label: `${label} 강도`,
                value: lora.strength,
                onChange: (strength) => change(index, { strength }),
              },
            ]}
            onRemove={() => onChange(loras.filter((_, i) => i !== index))}
          />
        );
      })}
      <button
        type="button"
        className="btn-secondary flex items-center gap-1.5 self-start"
        disabled={!choices.length || loras.length >= 20}
        onClick={add}
      >
        <Plus size={14} aria-hidden="true" />
        LoRA 추가
      </button>
    </div>
  );
}

function groupByFolder(list: WorkflowEntry[]) {
  const groups = new Map<string, WorkflowEntry[]>();
  for (const entry of list) {
    const folder = entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : '';
    groups.set(folder, [...(groups.get(folder) || []), entry]);
  }
  // Files at the top level come first, then folders by name.
  return [...groups].sort(([a], [b]) => (!a ? -1 : !b ? 1 : a.localeCompare(b, 'ko')));
}

function uniqueLabels(labels: string[]) {
  return labels.map((label, index) => {
    const same = labels.filter((l) => l === label).length;
    if (same < 2) return label;
    return `${label} ${labels.slice(0, index + 1).filter((l) => l === label).length}`;
  });
}

function imageRef(value: string): ImageRef {
  const at = value.lastIndexOf('/');
  return at < 0
    ? { filename: value, subfolder: '', type: 'input' }
    : { filename: value.slice(at + 1), subfolder: value.slice(0, at), type: 'input' };
}

function WorkflowField({
  source,
  role,
  label,
  value,
  choices,
  random,
  base,
  uploading,
  onChange,
  onRandom,
  onUpload,
}: {
  source: WidgetSource;
  role: FieldRole;
  label: string;
  value: unknown;
  choices: string[];
  random: boolean;
  base: string;
  uploading: boolean;
  onChange: (value: unknown) => void;
  onRandom: (random: boolean) => void;
  onUpload: (file: File | undefined) => void;
}) {
  const spec = source.spec;
  if (role === 'image' && typeof value === 'string')
    return (
      <Field label={label}>
        <div className="flex min-w-0 items-center gap-2.5 rounded-lg bg-paper p-2.5">
          {value ? (
            <img
              src={imageUrl(base, imageRef(value))}
              alt={label}
              className="h-14 w-14 shrink-0 rounded-md bg-stone object-cover"
            />
          ) : (
            <span className="h-14 w-14 shrink-0 rounded-md bg-stone" />
          )}
          <span className="min-w-0 flex-1 truncate text-xs" title={value}>
            {value || '선택한 사진이 없어요'}
          </span>
          <label
            className={`btn-secondary flex shrink-0 cursor-pointer items-center gap-1.5 ${uploading ? 'opacity-60' : ''}`}
          >
            {uploading ? <Spinner /> : <Upload size={14} />}
            사진 바꾸기
            <input
              type="file"
              aria-label={`${label} 선택`}
              accept="image/jpeg,image/png,image/webp"
              className="sr-only"
              disabled={uploading}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                onUpload(file);
              }}
            />
          </label>
        </div>
      </Field>
    );
  if (typeof value === 'boolean')
    return (
      <label className="flex min-h-7 items-center justify-between gap-2.5 text-xs font-semibold text-ink/80">
        {label}
        <input
          type="checkbox"
          role="switch"
          className="toggle"
          checked={value}
          onChange={(e) => onChange(e.target.checked)}
        />
      </label>
    );
  if (choices.length) {
    const missing = notInstalled(source, value);
    return (
      <Field
        label={label}
        hint={missing ? '서버에 없는 값이에요. 설치된 항목을 골라 주세요' : undefined}
      >
        <SelectControl
          aria-label={label}
          value={String(value)}
          className={missing ? 'border-red-300 bg-red-50' : ''}
          onChange={(e) => onChange(e.target.value)}
        >
          {missing && (
            <option value={String(value)} disabled>
              {String(value)} (서버에 없음)
            </option>
          )}
          {choices.map((choice) => (
            <option key={choice} value={choice}>
              {choice}
            </option>
          ))}
        </SelectControl>
      </Field>
    );
  }
  if (typeof value === 'number') {
    const integer = spec?.[0] === 'INT' || (spec?.[0] !== 'FLOAT' && Number.isInteger(value));
    const limit = (key: 'min' | 'max', fallback: number) =>
      typeof spec?.[1]?.[key] === 'number' ? (spec[1][key] as number) : fallback;
    const step =
      typeof spec?.[1]?.step === 'number' ? (spec[1].step as number) : integer ? 1 : 0.01;
    return (
      <div className="flex flex-col gap-2">
        {role === 'seed' && (
          <label className="flex min-h-7 items-center justify-between gap-2.5 text-xs font-medium">
            매번 새로운 Seed
            <input
              type="checkbox"
              role="switch"
              aria-label={`${label} 매번 새로 만들기`}
              className="toggle"
              checked={random}
              onChange={(e) => onRandom(e.target.checked)}
            />
          </label>
        )}
        <Numeric
          label={label}
          value={value}
          onChange={onChange}
          min={limit('min', -Number.MAX_SAFE_INTEGER)}
          max={limit('max', Number.MAX_SAFE_INTEGER)}
          step={step}
        />
      </div>
    );
  }
  if (typeof value !== 'string') return null;
  return (
    <Field label={label}>
      {role === 'prompt' || role === 'negative' || (spec?.[1]?.multiline && role !== 'trigger') ? (
        <DraftTextarea
          aria-label={label}
          className={`field resize-y leading-relaxed ${role === 'prompt' ? 'min-h-24' : 'min-h-16 text-xs'}`}
          value={value}
          onValueChange={onChange}
        />
      ) : (
        <DraftInput aria-label={label} className="field" value={value} onValueChange={onChange} />
      )}
    </Field>
  );
}

// A prompt written from a Korean request, or typed directly.
function PromptField({
  label,
  korean,
  intent,
  prompt,
  stale,
  writing,
  disabled,
  onKorean,
  onIntent,
  onPrompt,
  onPreview,
}: {
  label: string;
  korean: boolean;
  intent: string;
  prompt: string;
  stale: boolean;
  writing: boolean;
  disabled: boolean;
  onKorean: (korean: boolean) => void;
  onIntent: (text: string) => void;
  onPrompt: (text: string) => void;
  onPreview: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-h-4 items-center justify-between gap-2">
        <span data-ui-audit-contrast className="text-xs font-semibold text-ink/80">
          {label}
        </span>
        <button
          type="button"
          className="text-2xs font-semibold text-olive underline-offset-2 hover:underline"
          onClick={() => onKorean(!korean)}
        >
          {korean ? '프롬프트 직접 쓰기' : '한국어로 쓰기'}
        </button>
      </div>
      {korean ? (
        <>
          <DraftTextarea
            aria-label={`${label} 만들고 싶은 것`}
            className="field min-h-24 resize-y leading-relaxed"
            placeholder="만들고 싶은 내용을 한국어로 적어 주세요. 만들기를 누르면 프롬프트로 바꿔요"
            value={intent}
            onValueChange={onIntent}
          />
          <details
            open={open}
            onToggle={(e) => setOpen(e.currentTarget.open)}
            className="rounded-lg bg-paper px-2.5 py-2 text-xs"
          >
            <summary className="flex min-h-7 cursor-pointer list-none items-center justify-between gap-2 font-medium">
              변환된 프롬프트
              <span className="flex items-center gap-1.5 text-2xs font-normal text-muted">
                {writing ? '쓰는 중' : stale ? '만들기 때 새로 바꿔요' : ''}
                <ChevronDown size={14} className={open ? 'rotate-180' : ''} aria-hidden="true" />
              </span>
            </summary>
            <DraftTextarea
              aria-label={`${label} 변환된 프롬프트`}
              className="field mt-1.5 min-h-20 resize-y text-xs leading-relaxed"
              value={prompt}
              onValueChange={onPrompt}
            />
            <div className="mt-2 flex justify-end">
              <button
                type="button"
                className="btn-secondary flex items-center gap-1.5"
                disabled={disabled || !intent.trim()}
                onClick={() => {
                  setOpen(true);
                  onPreview();
                }}
              >
                {writing ? <Spinner /> : <WandSparkles size={14} />}
                {stale ? '지금 바꿔 보기' : '다시 바꾸기'}
              </button>
            </div>
          </details>
        </>
      ) : (
        <DraftTextarea
          aria-label={label}
          className="field min-h-24 resize-y leading-relaxed"
          value={prompt}
          onValueChange={onPrompt}
        />
      )}
    </div>
  );
}

function FieldEditor({
  open,
  onClose,
  workflow,
  fields,
  customized,
  onToggle,
  onReorder,
  onReset,
}: {
  open: boolean;
  onClose: () => void;
  workflow: CompiledWorkflow;
  fields: string[];
  customized: boolean;
  onToggle: (id: string, on: boolean) => void;
  onReorder: (shown: string[]) => void;
  onReset: () => void;
}) {
  const groups = new Map<string, WidgetSource[]>();
  for (const source of workflow.sources.filter(editable)) {
    groups.set(source.title, [...(groups.get(source.title) || []), source]);
  }
  const byId = new Map(workflow.sources.map((s) => [s.id, s]));
  const labels = uniqueLabels(
    fields.map((id) => fieldLabel(byId.get(id)!, fieldRole(byId.get(id)!, workflow.graph))),
  );
  const labelOf = (id: string) => labels[fields.indexOf(id)] || id;
  const move = (index: number, by: number) => {
    const next = [...fields];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    onReorder(next);
  };
  return (
    <Modal
      title="입력 항목 편집"
      open={open}
      onClose={onClose}
      size="lg"
      confirmOnEnter={false}
      footer={
        <>
          <button
            type="button"
            className="btn-secondary"
            disabled={!customized}
            data-modal-no-cancel
            onClick={onReset}
          >
            추천 항목으로 되돌리기
          </button>
          <button type="button" className="btn-primary" onClick={onClose}>
            완료
          </button>
        </>
      }
    >
      {fields.length > 0 && (
        <section className="mb-4">
          <h3 className="mb-1 text-xs font-semibold">표시 순서</h3>
          <p className="mb-2 text-2xs leading-relaxed text-muted">
            손잡이를 끌거나 화살표로 만들기 화면에 보일 순서를 바꿔요
          </p>
          <SortableList
            label="표시 순서"
            className="flex flex-col gap-1"
            items={fields}
            getItemLabel={labelOf}
            onReorder={onReorder}
            renderItem={(id, handle) => {
              const index = fields.indexOf(id);
              return (
                <div className="flex min-h-11 min-w-0 items-center gap-1 rounded-lg border border-line bg-white pr-1">
                  {handle}
                  <span className="min-w-0 flex-1 py-1.5">
                    <span className="block truncate text-xs font-medium">{labelOf(id)}</span>
                    <span className="block truncate text-2xs text-muted">
                      {byId.get(id)?.title} · {byId.get(id)?.widget}
                    </span>
                  </span>
                  <IconButton
                    icon={ChevronUp}
                    label={`${labelOf(id)} 위로`}
                    disabled={index === 0}
                    onClick={() => move(index, -1)}
                  />
                  <IconButton
                    icon={ChevronDown}
                    label={`${labelOf(id)} 아래로`}
                    disabled={index === fields.length - 1}
                    onClick={() => move(index, 1)}
                  />
                </div>
              );
            }}
          />
        </section>
      )}
      <h3 className="mb-1 text-xs font-semibold">표시할 항목</h3>
      <p className="mb-3 text-xs leading-relaxed text-muted">
        만들기 화면에 표시할 값을 골라 주세요. 고르지 않은 값은 워크플로에 저장된 값으로 실행해요.
      </p>
      <div className="flex flex-col gap-3">
        {[...groups].map(([title, sources]) => (
          <fieldset key={title} className="min-w-0 rounded-lg border border-line p-2.5">
            <legend className="px-1 text-xs font-semibold">{title}</legend>
            <div className="flex flex-col">
              {sources.map((source) => {
                const role = fieldRole(source, workflow.graph);
                const checked = fields.includes(source.id);
                return (
                  <label
                    key={source.id}
                    className="flex min-h-10 min-w-0 cursor-pointer items-center gap-2.5 py-1 text-xs"
                  >
                    <input
                      type="checkbox"
                      className="h-4 w-4 shrink-0 accent-olive"
                      checked={checked}
                      onChange={(e) => onToggle(source.id, e.target.checked)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{fieldLabel(source, role)}</span>
                      <span className="block truncate text-2xs text-muted">
                        {source.widget} · {String(source.value).slice(0, 60) || '(비어 있음)'}
                      </span>
                    </span>
                    {notInstalled(source, source.value) && (
                      <span className="shrink-0 rounded bg-red-50 px-1.5 py-0.5 text-2xs text-red-800">
                        서버에 없음
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
          </fieldset>
        ))}
      </div>
    </Modal>
  );
}
