import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Bookmark,
  ChevronDown,
  ChevronUp,
  Link2,
  ListChecks,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  WandSparkles,
  X,
} from 'lucide-react';
import { useStudioSelector } from '../studio';
import { imageUrl, importImageFromUrl, uploadImage } from '../api';
import { newId } from '../domain';
import { assistEncoder, NO_TEXT_ENCODER, writePrompt } from '../assist';
import { assetFamily } from '../models';
import {
  addImages,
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
  emptyInputs,
  fieldChoices,
  fieldPrefs,
  imageField,
  imageRef,
  notInstalled,
  promptContext,
  referenceAnchor,
  referenceLoadIds,
  reorderFields,
  megapixelSteps,
  sizeChoice,
  sizeFor,
  sizePairs,
  sizeRatios,
  specChoices,
  suggestFields,
  switchGroups,
  workflowFamily,
  type CompiledWorkflow,
  type ExtraLora,
  type FieldRole,
  type SizeChoice,
  type SwitchGroup,
  type WidgetSource,
  type WorkflowEntry,
  type WorkflowInputs,
} from '../workflow-runner';
import {
  Field,
  GoogleLogoIcon,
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
import { ImageViewer } from './ImageViewer';
import { ReferencePickerModal } from './ReferencePickerModal';
import { GooglePhotosPickerModal } from './GooglePhotosPickerModal';

export function WorkflowRunner() {
  const {
    base,
    connected,
    info,
    runWorkflow,
    cancelWorkflowPrep,
    workflowWriting,
    workflowRunning,
    busy,
    notify,
    textEncoder,
    familyAssignments,
    path,
    setPath,
    saved,
    setSaved,
    pendingImage,
    setPendingImage,
  } = useStudioSelector((s) => ({
    base: s.connection.base,
    connected: s.connectionState === 'connected',
    info: s.info,
    runWorkflow: s.runWorkflow,
    cancelWorkflowPrep: s.cancelWorkflowPrep,
    workflowWriting: s.workflowWriting,
    workflowRunning: s.workflowRunning,
    busy: s.busy,
    notify: s.notify,
    textEncoder: s.textEncoder,
    familyAssignments: s.familyAssignments,
    path: s.workflowPath,
    setPath: s.setWorkflowPath,
    saved: s.workflowInputs,
    setSaved: s.setWorkflowInputs,
    pendingImage: s.workflowImage,
    setPendingImage: s.setWorkflowImage,
  }));
  // Tracks the workflow list along with whether it is fresh for the current `path`.
  // Another tab/device can select a newly added workflow via shared DB state before this
  // tab refreshes its list; re-fetching once before clearing prevents stale tabs from
  // wiping out the shared selection.
  const [list, setList] = useState<WorkflowEntry[] | null>(null);
  const [verifiedMissing, setVerifiedMissing] = useState('');
  const [listError, setListError] = useState('');
  const [document, setDocument] = useState<{ path: string; data: unknown } | null>(null);
  const [documentError, setDocumentError] = useState('');
  const [revision, setRevision] = useState(0);
  const [editing, setEditing] = useState(false);
  const [countText, setCountText] = useState('1');
  const [uploading, setUploading] = useState('');
  const [previewWriting, setPreviewWriting] = useState('');
  const writeAbort = useRef<AbortController | null>(null);
  const writing = previewWriting || workflowWriting;
  const running = workflowRunning;
  const encoder = assistEncoder(info, textEncoder);
  const pathRef = useRef(path);
  pathRef.current = path;

  useEffect(() => {
    if (!connected) return;
    const controller = new AbortController();
    setListError('');
    const seenAtStart = pathRef.current;
    listWorkflows(base, controller.signal)
      .then((entries) => {
        setList(entries);
        if (seenAtStart && !entries.some((e) => e.path === seenAtStart)) {
          setVerifiedMissing(seenAtStart);
        } else {
          setVerifiedMissing('');
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) setListError((error as Error).message);
      });
    return () => controller.abort();
  }, [base, connected, revision]);

  // A workflow is read only once the list shows it, so a deleted or renamed one is not
  // requested. If a newly selected path is not in our cached list, refresh the list once
  // from ComfyUI before deciding it is missing (another tab may have picked a new file).
  const listed = Boolean(path && list?.some((e) => e.path === path));
  useEffect(() => {
    if (!connected || !list || !path || listed) return;
    if (verifiedMissing === path) {
      setVerifiedMissing('');
      setPath('');
      notify(`서버에 없는 워크플로라 선택을 해제했어요: ${path.replace(/\.json$/i, '')}`);
      return;
    }
    const controller = new AbortController();
    listWorkflows(base, controller.signal)
      .then((entries) => {
        setList(entries);
        if (!entries.some((e) => e.path === path)) setVerifiedMissing(path);
      })
      .catch(() => {
        /* Keep the current selection on transient list refresh errors. */
      });
    return () => controller.abort();
  }, [base, connected, list, path, listed, verifiedMissing]);

  useEffect(() => {
    if (!connected || !listed) return setDocument(null);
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
  }, [base, connected, path, listed, revision]);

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
  const rawLoraChoices =
    anchor && info
      ? specChoices(info[compiled!.graph[anchor].class_type]?.input.required?.lora_name).filter(
          (c): c is string => typeof c === 'string',
        )
      : [];
  const family = compiled ? workflowFamily(compiled.graph, familyAssignments) : null;
  const loraChoices = (() => {
    if (!family) return rawLoraChoices;
    const matching = rawLoraChoices.filter(
      (c) => assetFamily('lora', c, familyAssignments) === family,
    );
    return matching.length > 0 ? matching : rawLoraChoices;
  })();
  const extraLoras = anchor ? inputs.loras || [] : [];
  const setLoras = (loras: ExtraLora[]) => update((current) => ({ ...current, loras }));
  const refAnchor = compiled ? referenceAnchor(compiled.graph) : undefined;
  const extraImages = refAnchor ? inputs.images || [] : [];
  const setImages = (images: string[]) => update((current) => ({ ...current, images }));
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
  // Un-owned negative prompts tuck inside the prompt card, collapsed by default.
  const promptId = fields.find((id) => roles.get(id) === 'prompt' && !owner.has(id));
  const negativeIds = promptId
    ? fields.filter((id) => roles.get(id) === 'negative' && !owner.has(id))
    : [];
  for (const id of negativeIds) inCard.add(id);
  // A width and height pair shows as one size, set by ratio and pixel count, at the place of
  // whichever of the two comes first.
  const pairs = useMemo(() => sizePairs(compiled?.sources || []), [compiled]);
  const sizeCards = new Map<string, [string, string]>();
  for (const [width, height] of pairs) {
    const first = fields.find((id) => id === width || id === height);
    if (!first) continue;
    sizeCards.set(first, [width, height]);
    inCard.add(first === width ? height : width);
  }
  const sizeLabel = (primary: string) =>
    (fields.includes(primary)
      ? labels[fields.indexOf(primary)]
      : fieldLabel(sources.get(primary)!, 'size')
    ).replace(/너비|비율/, '크기');
  const isRatioPair = (firstId: string) =>
    /^aspect_ratio(_\d+)?$/.test(sources.get(firstId)!.widget);
  const ratioValueOf = (id: string) => {
    const raw = valueOf(sources.get(id)!);
    return typeof raw === 'string' ? raw : String(sources.get(id)!.value ?? '');
  };
  const ratioOptionsOf = (id: string) => {
    const choices = specChoices(sources.get(id)!.spec).filter(
      (c): c is string => typeof c === 'string',
    );
    return choices.length > 0 ? choices : sizeRatios;
  };
  const megapixelOptionsOf = (id: string) => {
    const source = sources.get(id)!;
    const choices = specChoices(source.spec)
      .map((c) => Number(c))
      .filter((n) => Number.isFinite(n) && n > 0);
    if (choices.length > 0) return choices;
    const opts = source.spec?.[1];
    const min = typeof opts?.min === 'number' ? opts.min : 0;
    const max = typeof opts?.max === 'number' ? opts.max : Infinity;
    return megapixelSteps.filter((step) => step >= min && step <= max);
  };
  const previewSize = (choice: SizeChoice) => {
    if (!(choice.megapixels > 0)) return undefined;
    const made = sizeFor(choice);
    return Number.isFinite(made.width) && Number.isFinite(made.height) ? made : undefined;
  };
  const pixels = (id: string) => {
    const value = Number(valueOf(sources.get(id)!));
    return Number.isFinite(value) && value > 0 ? value : Number(sources.get(id)!.value);
  };
  // The picked ratio and pixel count while the size still matches them, else what it reads as.
  function choiceOf(width: string, height: string): SizeChoice {
    const kept = inputs.sizes?.[width];
    const size = { width: pixels(width), height: pixels(height) };
    if (kept) {
      const made = sizeFor(kept, sources.get(width)!, sources.get(height)!);
      if (made.width === size.width && made.height === size.height) return kept;
    }
    return sizeChoice(size.width, size.height);
  }
  function setSize(width: string, height: string, choice: SizeChoice) {
    const size = sizeFor(choice, sources.get(width)!, sources.get(height)!);
    update((current) => ({
      ...current,
      values: { ...current.values, [width]: size.width, [height]: size.height },
      sizes: { ...current.sizes, [width]: choice },
    }));
  }
  // A LoRA node the author named (such as a style LoRA) keeps its name.
  const cardLabel = (id: string) =>
    sources.get(id)!.customTitle ||
    (loraCards.size > 1 ? `LoRA ${[...loraCards.keys()].indexOf(id) + 1}` : 'LoRA');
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
  const refLoadIds = useMemo(
    () => (compiled && refAnchor ? referenceLoadIds(compiled.graph, refAnchor) : []),
    [compiled, refAnchor],
  );
  const visibleRefFields = refLoadIds
    .map((loadId) => `${loadId}#image`)
    .filter((id) => fields.includes(id) && !inCard.has(id));
  const refSlot = new Map<string, number>();
  visibleRefFields.forEach((id, index) => refSlot.set(id, index + 1));
  const totalRefImages = visibleRefFields.length + extraImages.length;
  // Place added reference images after the last visible reference image, not between slots.
  const refImageField = visibleRefFields.length
    ? fields.reduce<string | undefined>(
        (last, id) => (visibleRefFields.includes(id) ? id : last),
        undefined,
      )
    : undefined;
  const imageBlock = refAnchor && (
    <ExtraImages
      key="extra-images"
      base={base}
      startIndex={visibleRefFields.length + 1}
      showBadge={totalRefImages >= 2}
      images={extraImages}
      uploading={uploading}
      onChange={setImages}
      onUpload={(index, file) => void uploadExtraImage(index, file)}
      onImportUrl={(index, url) => importExtraImageUrl(index, url)}
      onAddFromUrl={(url) => addExtraImageFromUrl(url)}
      onAddFromFiles={(files) => addExtraImagesFromFiles(files)}
    />
  );

  function update(change: (current: WorkflowInputs) => WorkflowInputs) {
    setSaved((all) => ({ ...all, [path]: change(all[path] || emptyInputs) }));
  }
  const setValue = (id: string, value: unknown) =>
    update((current) => ({ ...current, values: { ...current.values, [id]: value } }));
  // A saved result sent from the result view becomes this workflow's input image. It waits
  // while the chosen workflow has no image input, so another workflow can be picked.
  const waitingImage = useRef<unknown>(null);
  useEffect(() => {
    if (!pendingImage || !compiled) return;
    if (pendingImage.base !== base) {
      setPendingImage(null);
      return notify('이미지가 저장된 ComfyUI 서버에 연결한 뒤 다시 넣어 주세요');
    }
    const id = imageField(compiled, fields);
    if (!id) {
      if (waitingImage.current !== pendingImage)
        notify('입력 이미지가 있는 워크플로를 고르면 결과 이미지를 넣어요');
      waitingImage.current = pendingImage;
      return;
    }
    setPendingImage(null);
    if (!fields.includes(id)) toggleField(id, true);
    setValue(id, pendingImage.value);
    notify('결과 이미지를 워크플로 입력 이미지로 넣었어요');
  }, [pendingImage, compiled]);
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
      sizes: keep(current.sizes),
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
        setPreviewWriting(id);
        const context = promptContext(
          {
            ...compiled,
            graph: addImages(addLoras(compiled.graph, extraLoras), extraImages, fields),
          },
          inputs.values,
        );
        const text = await writePrompt(
          base,
          encoder,
          {
            mode: context.mode,
            idea: intentOf(id),
            video: context.video,
            reference: context.reference,
            ...(context.referenceCount && { referenceCount: context.referenceCount }),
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
      setPreviewWriting('');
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
  async function importFieldUrl(source: WidgetSource, url: string) {
    setUploading(source.id);
    try {
      const file = await importImageFromUrl(url);
      const image = await uploadImage(base, file, 'workflow', newId());
      setValue(
        source.id,
        image.subfolder ? `${image.subfolder}/${image.filename}` : image.filename,
      );
      return true;
    } catch (error) {
      notify((error as Error).message);
      return false;
    } finally {
      setUploading('');
    }
  }
  async function uploadExtraImage(index: number, file: File | undefined) {
    if (!file) return;
    const key = `extra-image-${index}`;
    setUploading(key);
    try {
      const image = await uploadImage(base, file, 'workflow', newId());
      const name = image.subfolder ? `${image.subfolder}/${image.filename}` : image.filename;
      update((current) => ({
        ...current,
        images: (current.images || []).map((item, i) => (i === index ? name : item)),
      }));
    } catch (error) {
      notify((error as Error).message);
    } finally {
      setUploading('');
    }
  }
  async function importExtraImageUrl(index: number, url: string) {
    const key = `extra-image-${index}`;
    setUploading(key);
    try {
      const file = await importImageFromUrl(url);
      const image = await uploadImage(base, file, 'workflow', newId());
      const name = image.subfolder ? `${image.subfolder}/${image.filename}` : image.filename;
      update((current) => ({
        ...current,
        images: (current.images || []).map((item, i) => (i === index ? name : item)),
      }));
      return true;
    } catch (error) {
      notify((error as Error).message);
      return false;
    } finally {
      setUploading('');
    }
  }
  async function addExtraImageFromUrl(url: string) {
    setUploading('extra-image-add');
    try {
      const file = await importImageFromUrl(url);
      const image = await uploadImage(base, file, 'workflow', newId());
      const name = image.subfolder ? `${image.subfolder}/${image.filename}` : image.filename;
      update((current) => ({
        ...current,
        images: [...(current.images || []), name],
      }));
      return true;
    } catch (error) {
      notify((error as Error).message);
      return false;
    } finally {
      setUploading('');
    }
  }
  async function addExtraImagesFromFiles(files: File[]) {
    if (!files.length) return false;
    setUploading('extra-image-add');
    try {
      const uploadedNames: string[] = [];
      for (const file of files) {
        const image = await uploadImage(base, file, 'workflow', newId());
        uploadedNames.push(image.subfolder ? `${image.subfolder}/${image.filename}` : image.filename);
      }
      if (uploadedNames.length) {
        update((current) => ({
          ...current,
          images: [...(current.images || []), ...uploadedNames].slice(0, 10),
        }));
      }
      return uploadedNames.length > 0;
    } catch (error) {
      notify((error as Error).message);
      return false;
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
    const absent = extraLoras.filter((l) => !rawLoraChoices.includes(l.name));
    if (absent.length)
      return notify(`서버에 없는 LoRA가 있어요: ${absent.map((l) => l.name).join(', ')}`);
    const emptyImage = fields.find(
      (id) => roles.get(id) === 'image' && !String(valueOf(sources.get(id)!) ?? '').trim(),
    );
    if (emptyImage) return notify(`${labels[fields.indexOf(emptyImage)]}를 선택해 주세요`);
    if (extraImages.some((img) => !img)) return notify('추가한 참조 이미지를 선택해 주세요');
    await runWorkflow(
      {
        base,
        path,
        count,
        fields,
        staleIds: stale(fields),
        values: { ...inputs.values },
        random: { ...inputs.random },
        intents: { ...(inputs.intents || {}) },
        direct: { ...(inputs.direct || {}) },
        loras: extraLoras,
        images: extraImages,
        encoder,
      },
      loaded.data,
    );
  }

  // Each input sits on its own card. An on/off field and the fields it brings share one card;
  // the fields inside it (`nested`) get no card of their own.
  function renderItem(id: string, nested = false): ReactNode {
    if (inCard.has(id)) return null;
    const index = fields.indexOf(id);
    const source = sources.get(id)!;
    const strengths = loraCards.get(id) || [];
    const both = strengths.length > 1;
    const isLoraCard = loraCards.has(id) && typeof valueOf(source) === 'string';
    const pair = sizeCards.get(id);
    const ratioPair = pair ? isRatioPair(pair[0]) : false;
    const ratioChoice: SizeChoice | undefined =
      pair && ratioPair ? { ratio: ratioValueOf(pair[0]), megapixels: pixels(pair[1]) } : undefined;
    const field = pair ? (
      <SizeField
        key={id}
        label={sizeLabel(pair[0])}
        choice={ratioChoice ?? choiceOf(...pair)}
        size={
          ratioChoice
            ? previewSize(ratioChoice)
            : { width: pixels(pair[0]), height: pixels(pair[1]) }
        }
        ratios={ratioPair ? ratioOptionsOf(pair[0]) : sizeRatios}
        steps={ratioPair ? megapixelOptionsOf(pair[1]) : megapixelSteps}
        onChange={(choice) =>
          ratioPair
            ? update((current) => ({
                ...current,
                values: {
                  ...current.values,
                  [pair[0]]: choice.ratio,
                  [pair[1]]: choice.megapixels,
                },
              }))
            : setSize(...pair, choice)
        }
      />
    ) : isLoraCard ? (
      <LoraCard
        key={id}
        label={cardLabel(id)}
        name={valueOf(source) as string}
        choices={fieldChoices(source, valueOf(source), familyAssignments, compiled?.graph)}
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
        badge={totalRefImages >= 2 && refSlot.has(id) ? `이미지 ${refSlot.get(id)}` : undefined}
        value={valueOf(source)}
        choices={fieldChoices(source, valueOf(source), familyAssignments, compiled?.graph)}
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
        onImportUrl={(url) => importFieldUrl(source, url)}
      />
    );
    const lora = id === loraField ? loraBlock : null;
    const extraRef = id === refImageField ? imageBlock : null;
    const negatives =
      id === promptId
        ? negativeIds.map((negId) => (
            <NegativeField
              key={negId}
              label={labels[fields.indexOf(negId)]}
              value={String(valueOf(sources.get(negId)!) ?? '')}
              onChange={(text) => setValue(negId, text)}
            />
          ))
        : null;
    if (!groups.has(id)) {
      if (nested || isLoraCard) return [field, negatives, lora, extraRef];
      return [
        <div key={`card-${id}`} className="input-card">
          {field}
          {negatives}
        </div>,
        lora,
        extraRef,
      ];
    }
    return (
      <div
        key={`group-${id}`}
        role="group"
        aria-label={labels[index]}
        className="input-card gap-3.5"
      >
        {field}
        {negatives}
        {lora}
        {fields.filter((x) => owner.get(x) === id).map((x) => renderItem(x, true))}
        {loraGroup === id && loraBlock}
        {extraRef}
      </div>
    );
  }

  const folders = groupByFolder(list || []);
  const ready = connected && Boolean(compiled) && !busy && !running && !uploading && !writing;
  return (
    <>
      {/* The workflow list and refresh share one row above the inputs, outside a panel. */}
      <section>
        <div className="flex min-w-0 items-center gap-2" data-ui-audit-row>
          <div className="min-w-0 flex-1">
            <SelectControl
              aria-label="ComfyUI 워크플로"
              value={path}
              disabled={!connected || !list}
              onChange={(e) => setPath(e.target.value)}
            >
              <option value="">{list ? '워크플로를 선택해 주세요' : '목록을 불러오는 중'}</option>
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
          plain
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
            {fields.filter((id) => !owner.has(id)).map((id) => renderItem(id))}
            {!loraPlaced && loraBlock}
            {!refImageField && imageBlock}
            {!anchor && Boolean(inputs.loras?.length) && (
              <p role="status" className="px-1 text-2xs leading-relaxed text-muted">
                추가한 LoRA {inputs.loras!.length}개는 워크플로의 LoRA 노드가 실행될 때만 이어서
                써요
              </p>
            )}
          </div>
          {/* Count and 만들기 sit in the top bar; what the run is doing shows here. */}
          {writing && (
            <div className="mt-3 flex items-center gap-2 px-1">
              <p aria-live="polite" className="min-w-0 flex-1 text-2xs leading-relaxed text-muted">
                프롬프트를 쓰고 있어요
              </p>
              <button
                type="button"
                className="btn-secondary shrink-0"
                onClick={() => {
                  writeAbort.current?.abort();
                  cancelWorkflowPrep();
                }}
              >
                준비 취소
              </button>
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
          pairs={pairs}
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
    <div className="input-card">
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

// A size pair set by aspect ratio and pixel count, with the pixel size it makes.
function SizeField({
  label,
  choice,
  size,
  ratios = sizeRatios,
  steps = megapixelSteps,
  onChange,
}: {
  label: string;
  choice: SizeChoice;
  size?: { width: number; height: number };
  ratios?: string[];
  steps?: number[];
  onChange: (choice: SizeChoice) => void;
}) {
  const ratioOptions = ratios.includes(choice.ratio) ? ratios : [choice.ratio, ...ratios];
  const stepOptions = steps.includes(choice.megapixels)
    ? steps
    : [...steps, choice.megapixels].sort((a, b) => a - b);
  const shape = (ratio: string) => {
    if (!/^\d+(?:\.\d+)?:\d+(?:\.\d+)?$/.test(ratio)) return '';
    const [a, b] = ratio.split(':').map(Number);
    return a > b ? ' 가로' : a < b ? ' 세로' : ' 정사각';
  };
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-h-4 items-center justify-between gap-2">
        <span className="text-xs font-semibold text-ink/80">{label}</span>
        {size && (
          <span className="font-mono text-2xs text-muted" aria-label={`${label} 픽셀`}>
            {size.width} × {size.height}
          </span>
        )}
      </div>
      <div className="grid min-w-0 grid-cols-2 gap-2">
        <SelectControl
          aria-label={`${label} 비율`}
          value={choice.ratio}
          onChange={(e) => onChange({ ...choice, ratio: e.target.value })}
        >
          {ratioOptions.map((ratio) => (
            <option key={ratio} value={ratio}>
              {ratio}
              {shape(ratio)}
            </option>
          ))}
        </SelectControl>
        <SelectControl
          aria-label={`${label} 메가픽셀`}
          value={String(choice.megapixels)}
          onChange={(e) => onChange({ ...choice, megapixels: Number(e.target.value) })}
        >
          {stepOptions.map((step) => (
            <option key={step} value={String(step)}>
              {step} MP
            </option>
          ))}
        </SelectControl>
      </div>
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
        const options = choices.includes(lora.name) ? choices : [lora.name, ...choices];
        return (
          <LoraCard
            key={index}
            label={label}
            name={lora.name}
            choices={options}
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

// Reference images added after the workflow's visible reference images.
function ExtraImages({
  base,
  startIndex,
  showBadge,
  images,
  uploading,
  onChange,
  onUpload,
  onImportUrl,
  onAddFromUrl,
  onAddFromFiles,
}: {
  base: string;
  startIndex: number;
  showBadge: boolean;
  images: string[];
  uploading: string;
  onChange: (images: string[]) => void;
  onUpload: (index: number, file: File | undefined) => void;
  onImportUrl: (index: number, url: string) => Promise<boolean>;
  onAddFromUrl: (url: string) => Promise<boolean>;
  onAddFromFiles: (files: File[]) => Promise<boolean>;
}) {
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkText, setLinkText] = useState('');
  const [referenceOpen, setReferenceOpen] = useState(false);
  const [googlePhotosOpen, setGooglePhotosOpen] = useState(false);
  const adding = uploading === 'extra-image-add';
  async function submitLink(e: React.FormEvent) {
    e.preventDefault();
    const text = linkText.trim();
    if (!text || adding) return;
    const ok = await onAddFromUrl(text);
    if (ok) {
      setLinkText('');
      setLinkOpen(false);
    }
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {images.map((image, index) => {
        const slot = startIndex + index;
        const label = `참조 이미지 ${slot}`;
        return (
          <div key={index} className="input-card gap-2.5">
            <div className="flex min-h-4 items-center justify-between gap-2">
              <span className="text-xs font-semibold text-ink/80">{label}</span>
              <span className="flex items-center gap-1.5">
                {showBadge && (
                  <span className="font-mono text-2xs font-medium text-muted">이미지 {slot}</span>
                )}
                <IconButton
                  icon={Trash2}
                  label={`${label} 제거`}
                  onClick={() => onChange(images.filter((_, i) => i !== index))}
                />
              </span>
            </div>
            <ImagePicker
              base={base}
              label={label}
              value={image}
              uploading={uploading === `extra-image-${index}`}
              onUpload={(file) => onUpload(index, file)}
              onImportUrl={(url) => onImportUrl(index, url)}
              onClear={() => onChange(images.map((item, i) => (i === index ? '' : item)))}
            />
          </div>
        );
      })}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn-secondary flex items-center gap-1.5"
          disabled={images.length >= 10 || adding}
          onClick={() => onChange([...images, ''])}
        >
          <Plus size={14} aria-hidden="true" />
          참조 이미지 추가
        </button>
        <button
          type="button"
          className="btn-secondary flex items-center gap-1.5"
          aria-expanded={linkOpen}
          disabled={images.length >= 10 || adding}
          onClick={() => setLinkOpen((v) => !v)}
        >
          <Link2 size={14} aria-hidden="true" />
          링크로 추가
        </button>
        <button
          type="button"
          className="btn-secondary flex items-center gap-1.5"
          disabled={images.length >= 10 || adding}
          onClick={() => setReferenceOpen(true)}
        >
          <Bookmark size={14} aria-hidden="true" />
          보관함에서 추가
        </button>
        <button
          type="button"
          className="btn-secondary flex items-center gap-1.5"
          disabled={images.length >= 10 || adding}
          onClick={() => setGooglePhotosOpen(true)}
        >
          <GoogleLogoIcon size={14} aria-hidden="true" />
          Google 포토에서 추가
        </button>
      </div>
      {linkOpen && (
        <form
          onSubmit={(e) => void submitLink(e)}
          className="input-card flex-row items-center gap-2 p-2.5"
        >
          <input
            type="text"
            inputMode="url"
            aria-label="참조 이미지 링크 주소"
            placeholder="핀터레스트 공유 링크 또는 이미지 주소"
            className="field min-w-0 flex-1 text-xs"
            value={linkText}
            onChange={(e) => setLinkText(e.target.value)}
            disabled={adding}
            autoFocus
          />
          <button
            type="submit"
            className="btn-primary flex shrink-0 items-center gap-1.5"
            disabled={adding || !linkText.trim()}
          >
            {adding ? <Spinner /> : '가져오기'}
          </button>
        </form>
      )}
      <ReferencePickerModal
        open={referenceOpen}
        onClose={() => setReferenceOpen(false)}
        multiAdd
        remainingSlots={Math.max(0, 10 - images.length)}
        title="레퍼런스 보관함에서 추가"
        onSelectFile={(file) => onAddFromFiles([file])}
      />
      <GooglePhotosPickerModal
        open={googlePhotosOpen}
        onClose={() => setGooglePhotosOpen(false)}
        maxItems={Math.max(1, 10 - images.length)}
        title="Google 포토에서 참조 이미지 추가"
        onSelectFiles={(files) => onAddFromFiles(files)}
      />
    </div>
  );
}

function extractDroppedImageUrl(transfer: DataTransfer): string {
  // Prefer direct image src from dragged browser <img> (e.g. Pinterest secret/public board tiles).
  const html = transfer.getData('text/html') || '';
  const imgSrc = /<img[^>]+src=["'](https?:\/\/[^"']+)["']/i.exec(html)?.[1];
  if (imgSrc) return imgSrc.replaceAll('&amp;', '&');
  const uriList = (transfer.getData('text/uri-list') || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => /^https?:\/\//i.test(line));
  if (uriList) return uriList;
  const plain = (transfer.getData('text/plain') || '').trim();
  if (/^https?:\/\//i.test(plain)) return plain;
  return '';
}

function ImagePicker({
  base,
  label,
  value,
  uploading,
  onUpload,
  onImportUrl,
  onClear,
}: {
  base: string;
  label: string;
  value: string;
  uploading: boolean;
  onUpload: (file: File | undefined) => void;
  onImportUrl?: (url: string) => Promise<boolean>;
  onClear?: () => void;
}) {
  const [viewerOpen, setViewerOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkText, setLinkText] = useState('');
  const [referenceOpen, setReferenceOpen] = useState(false);
  const [googlePhotosOpen, setGooglePhotosOpen] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const src = value ? imageUrl(base, imageRef(value)) : '';
  async function submitLink(e: React.FormEvent) {
    e.preventDefault();
    const text = linkText.trim();
    if (!text || !onImportUrl || uploading) return;
    const ok = await onImportUrl(text);
    if (ok) {
      setLinkText('');
      setLinkOpen(false);
    }
  }
  function handlePaste(e: React.ClipboardEvent) {
    if (uploading) return;
    const items = Array.from(e.clipboardData?.items || []);
    const imageItem = items.find((item) => item.kind === 'file' && item.type.startsWith('image/'));
    if (imageItem) {
      const file = imageItem.getAsFile();
      if (file) {
        e.preventDefault();
        setLinkOpen(false);
        setLinkText('');
        onUpload(file);
        return;
      }
    }
    const html = e.clipboardData?.getData('text/html') || '';
    const imgSrc = /<img[^>]+src=["'](https?:\/\/[^"']+)["']/i.exec(html)?.[1];
    if (imgSrc && onImportUrl && e.target === e.currentTarget) {
      e.preventDefault();
      void onImportUrl(imgSrc.replaceAll('&amp;', '&'));
    }
  }
  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragOver(false);
    if (uploading) return;
    const file = Array.from(e.dataTransfer.files || []).find((f) => f.type.startsWith('image/'));
    if (file) {
      onUpload(file);
      return;
    }
    const droppedUrl = extractDroppedImageUrl(e.dataTransfer);
    if (droppedUrl && onImportUrl) {
      void onImportUrl(droppedUrl);
    }
  }
  return (
    <div
      tabIndex={0}
      onPaste={handlePaste}
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
      }}
      onDrop={handleDrop}
      className={`flex min-w-0 flex-col gap-2 rounded-lg p-2.5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-olive/50 ${
        dragOver ? 'bg-olive/10 ring-2 ring-olive/60' : 'bg-paper'
      }`}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {value ? (
          <div className="relative h-14 w-14 shrink-0">
            <button
              type="button"
              aria-label={`${label} 크게 보기`}
              onClick={() => setViewerOpen(true)}
              className="block h-14 w-14 cursor-zoom-in overflow-hidden rounded-md bg-stone focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink"
            >
              <img src={src} alt={label} className="h-14 w-14 object-cover" />
            </button>
            {onClear && (
              <button
                type="button"
                aria-label={`${label} 사진 제거`}
                title="이미지 제거"
                disabled={uploading}
                onClick={() => {
                  setViewerOpen(false);
                  onClear();
                }}
                className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-white bg-ink text-white shadow-sm transition-colors hover:bg-red-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink disabled:opacity-50"
              >
                <X size={11} strokeWidth={2.5} aria-hidden="true" />
              </button>
            )}
          </div>
        ) : (
          <span className="h-14 w-14 shrink-0 rounded-md bg-stone" />
        )}
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <span className="min-w-0 truncate text-xs" title={value}>
            {value || '사진 선택·드래그·붙여넣기(Ctrl+V)'}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              ref={fileInputRef}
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
            <IconButton
              icon={Upload}
              label={value ? `${label} 사진 바꾸기` : `${label} 사진 고르기`}
              busy={uploading}
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="border border-line bg-white hover:bg-white/80"
            />
            {onImportUrl && (
              <>
                <IconButton
                  icon={Link2}
                  label={`${label} 링크로 불러오기`}
                  pressed={linkOpen}
                  expanded={linkOpen}
                  disabled={uploading}
                  onClick={() => setLinkOpen((v) => !v)}
                  className={linkOpen ? '' : 'border border-line bg-white hover:bg-white/80'}
                />
                <IconButton
                  icon={Bookmark}
                  label={`${label} 보관함에서 선택`}
                  disabled={uploading}
                  onClick={() => setReferenceOpen(true)}
                  className="border border-line bg-white hover:bg-white/80"
                />
                <IconButton
                  icon={GoogleLogoIcon}
                  label={`${label} Google 포토에서 선택`}
                  disabled={uploading}
                  onClick={() => setGooglePhotosOpen(true)}
                  className="border border-line bg-white hover:bg-white/80"
                />
              </>
            )}
          </div>
        </div>
      </div>
      {linkOpen && onImportUrl && (
        <form onSubmit={(e) => void submitLink(e)} className="flex min-w-0 items-center gap-1.5">
          <input
            type="text"
            inputMode="url"
            aria-label={`${label} 링크 주소`}
            placeholder="핀터레스트 링크·이미지 주소 또는 이미지 Ctrl+V"
            className="field min-w-0 flex-1 text-xs"
            value={linkText}
            onChange={(e) => setLinkText(e.target.value)}
            disabled={uploading}
            autoFocus
          />
          <button
            type="submit"
            className="btn-primary flex shrink-0 items-center gap-1.5"
            disabled={uploading || !linkText.trim()}
          >
            {uploading ? <Spinner /> : '가져오기'}
          </button>
        </form>
      )}
      {src && (
        <ImageViewer src={src} alt={label} open={viewerOpen} onClose={() => setViewerOpen(false)} />
      )}
      {onImportUrl && (
        <>
          <ReferencePickerModal
            open={referenceOpen}
            onClose={() => setReferenceOpen(false)}
            title={`${label} — 레퍼런스 보관함에서 선택`}
            onSelectFile={async (file) => {
              onUpload(file);
              return true;
            }}
          />
          <GooglePhotosPickerModal
            open={googlePhotosOpen}
            onClose={() => setGooglePhotosOpen(false)}
            maxItems={1}
            title={`${label} — Google 포토에서 선택`}
            onSelectFiles={async (files) => {
              if (!files[0]) return false;
              onUpload(files[0]);
              return true;
            }}
          />
        </>
      )}
    </div>
  );
}

// Negative prompt tucked inside the prompt card, collapsed by default.
function NegativeField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className="rounded-lg bg-paper px-2.5 py-2 text-xs"
    >
      <summary className="flex min-h-7 cursor-pointer list-none items-center justify-between gap-2 font-medium">
        {label}
        <ChevronDown size={14} className={open ? 'rotate-180' : ''} aria-hidden="true" />
      </summary>
      <DraftTextarea
        aria-label={label}
        className="field mt-1.5 min-h-16 resize-y text-xs leading-relaxed"
        value={value}
        onValueChange={onChange}
      />
    </details>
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

function WorkflowField({
  source,
  role,
  label,
  badge,
  value,
  choices,
  random,
  base,
  uploading,
  onChange,
  onRandom,
  onUpload,
  onImportUrl,
}: {
  source: WidgetSource;
  role: FieldRole;
  label: string;
  badge?: string;
  value: unknown;
  choices: string[];
  random: boolean;
  base: string;
  uploading: boolean;
  onChange: (value: unknown) => void;
  onRandom: (random: boolean) => void;
  onUpload: (file: File | undefined) => void;
  onImportUrl: (url: string) => Promise<boolean>;
}) {
  const spec = source.spec;
  if (role === 'image' && typeof value === 'string')
    return (
      <Field label={label} badge={badge}>
        <ImagePicker
          base={base}
          label={label}
          value={value}
          uploading={uploading}
          onUpload={onUpload}
          onImportUrl={onImportUrl}
          onClear={() => onChange('')}
        />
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
  pairs,
  customized,
  onToggle,
  onReorder,
  onReset,
}: {
  open: boolean;
  onClose: () => void;
  workflow: CompiledWorkflow;
  fields: string[];
  pairs: Map<string, string>;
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
  // A width and height pair is one size item: listed once, moved and shown together.
  const partner = new Map<string, string>();
  for (const [width, height] of pairs) partner.set(width, height).set(height, width);
  const items = fields.filter(
    (id) => !partner.has(id) || fields.find((x) => x === id || x === partner.get(id)) === id,
  );
  const expand = (list: string[]) =>
    list.flatMap((id) =>
      partner.has(id) && fields.includes(partner.get(id)!) ? [id, partner.get(id)!] : [id],
    );
  const reorder = (list: string[]) => onReorder(expand(list));
  const labelOf = (id: string) => {
    const label = labels[fields.indexOf(id)] || id;
    return partner.has(id) ? label.replace(/너비|높이|비율|메가픽셀/, '크기') : label;
  };
  const detailOf = (id: string) => {
    const source = byId.get(id)!;
    const other = partner.has(id) && byId.get(partner.get(id)!);
    return other
      ? `${source.title} · ${(pairs.has(id) ? [source.widget, other.widget] : [other.widget, source.widget]).join(' · ')}`
      : `${source.title} · ${source.widget}`;
  };
  const move = (index: number, by: number) => {
    const next = [...items];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    reorder(next);
  };
  const heights = new Set(pairs.values());
  const refFieldIds = new Set(referenceLoadIds(workflow.graph).map((id) => `${id}#image`));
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
      {items.length > 0 && (
        <section className="mb-4">
          <h3 className="mb-1 text-xs font-semibold">표시 순서</h3>
          <p className="mb-2 text-2xs leading-relaxed text-muted">
            손잡이를 끌거나 화살표로 만들기 화면에 보일 순서를 바꿔요
          </p>
          <SortableList
            label="표시 순서"
            className="flex flex-col gap-1"
            items={items}
            getItemLabel={labelOf}
            onReorder={reorder}
            renderItem={(id, handle) => {
              const index = items.indexOf(id);
              return (
                <div className="flex min-h-11 min-w-0 items-center gap-1 rounded-lg border border-line bg-white pr-1">
                  {handle}
                  <span className="min-w-0 flex-1 py-1.5">
                    <span className="block truncate text-xs font-medium">{labelOf(id)}</span>
                    <span className="block truncate text-2xs text-muted">{detailOf(id)}</span>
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
                    disabled={index === items.length - 1}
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
                if (heights.has(source.id)) return null;
                const role = fieldRole(source, workflow.graph);
                const height = pairs.get(source.id);
                const ids = height ? [source.id, height] : [source.id];
                const checked = ids.some((id) => fields.includes(id));
                return (
                  <label
                    key={source.id}
                    className="flex min-h-10 min-w-0 cursor-pointer items-center gap-2.5 py-1 text-xs"
                  >
                    <input
                      type="checkbox"
                      className="h-4 w-4 shrink-0 accent-olive"
                      checked={checked}
                      onChange={(e) => ids.forEach((id) => onToggle(id, e.target.checked))}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">
                        {height
                          ? fieldLabel(source, role).replace(/너비|비율/, '크기')
                          : fieldLabel(source, role)}
                      </span>
                      <span className="block truncate text-2xs text-muted">
                        {height
                          ? `${source.widget} · ${byId.get(height)!.widget} · ${
                              /^aspect_ratio(_\d+)?$/.test(source.widget)
                                ? `${source.value} · ${byId.get(height)!.value} MP`
                                : `${source.value} × ${byId.get(height)!.value}`
                            }`
                          : !checked && refFieldIds.has(source.id)
                            ? `${source.widget} · 꺼두면 참조에서 제외돼요`
                            : `${source.widget} · ${String(source.value).slice(0, 60) || '(비어 있음)'}`}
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
