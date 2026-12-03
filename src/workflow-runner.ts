import { ApiError, request } from './api';
import type { InputSpec, ObjectInfo, Workflow } from './domain';
import { assetFamily, type FamilyAssignments } from './models';

// Runs workflows saved in ComfyUI (user/default/workflows) without the ComfyUI editor.
// The saved editor graph is converted to the API prompt here, the way the ComfyUI
// frontend does when it queues, and the widgets the user fills in replace saved values.

export type WorkflowEntry = { path: string; modified?: number };
export type WorkflowValues = Record<string, unknown>;
// One editable value of the workflow: a node widget, a promoted subgraph input or a
// frontend primitive. `id` is `<api node id>#<widget>` and stays the same across saves.
export type WidgetSource = {
  id: string;
  widget: string;
  nodeType: string;
  title: string;
  customTitle?: string;
  label?: string;
  spec?: InputSpec;
  value: unknown;
  control?: string;
  promoted?: boolean;
  targets: string[];
};
export type CompiledWorkflow = {
  graph: Workflow;
  sources: WidgetSource[];
  media: 'image' | 'video';
};
export type FieldRole = 'prompt' | 'negative' | 'trigger' | 'image' | 'size' | 'seed' | 'other';

export async function listWorkflows(base: string, signal?: AbortSignal) {
  let rows: unknown;
  try {
    rows = await request<unknown>(
      base,
      '/userdata?dir=workflows&recurse=true&split=false&full_info=true',
      { signal },
    );
  } catch (error) {
    // ComfyUI answers 404 until the first workflow is saved.
    if (error instanceof ApiError && error.status === 404) return [];
    throw error;
  }
  if (!Array.isArray(rows)) throw new Error('ComfyUI 워크플로 목록을 확인해 주세요');
  return rows
    .map((row): WorkflowEntry | null => {
      if (typeof row === 'string') return { path: row };
      if (row && typeof row === 'object' && typeof (row as WorkflowEntry).path === 'string') {
        const { path, modified } = row as WorkflowEntry;
        return { path, ...(typeof modified === 'number' && { modified }) };
      }
      return null;
    })
    .filter((entry): entry is WorkflowEntry => Boolean(entry && /\.json$/i.test(entry.path)))
    .map((entry) => ({ ...entry, path: entry.path.replaceAll('\\', '/') }))
    .sort((a, b) => a.path.localeCompare(b.path, 'ko'));
}

export function loadWorkflow(base: string, path: string, signal?: AbortSignal) {
  return request<unknown>(base, `/userdata/${encodeURIComponent(`workflows/${path}`)}`, {
    signal,
  });
}

type UiLink = {
  id: number;
  origin_id: number | string;
  origin_slot: number;
  target_id: number | string;
  target_slot: number;
};
type UiPort = {
  name: string;
  type?: string;
  label?: string;
  link?: number | null;
  widget?: { name: string };
};
type UiNode = {
  id: number | string;
  type: string;
  mode?: number;
  title?: string;
  inputs?: UiPort[];
  outputs?: { type?: string }[];
  widgets_values?: unknown[] | Record<string, unknown>;
  properties?: { proxyWidgets?: unknown };
};
type UiGraph = {
  id?: string;
  name?: string;
  nodes?: UiNode[];
  links?: unknown[];
  inputNode?: { id: number | string };
  outputNode?: { id: number | string };
  inputs?: { name: string; label?: string; type?: string }[];
  definitions?: { subgraphs?: UiGraph[] };
};
type Scope = {
  graph: UiGraph;
  prefix: string;
  depth: number;
  nodes: Map<string, UiNode>;
  links: Map<number, UiLink>;
  parent?: Scope;
  instance?: UiNode;
};
type Hint = { title: string; target: string; label?: string };

const controlModes = new Set(['fixed', 'randomize', 'increment', 'decrement']);
const hiddenTypes = new Set(['PROMPT', 'EXTRA_PNGINFO', 'UNIQUE_ID']);
const widgetTypes = new Set(['INT', 'FLOAT', 'STRING', 'BOOLEAN', 'COMBO']);
const videoOutputs = new Set(['SaveVideo', 'VHS_VideoCombine']);

export const specChoices = (spec?: InputSpec): unknown[] =>
  Array.isArray(spec?.[0])
    ? spec[0]
    : spec?.[0] === 'COMBO' && Array.isArray(spec[1]?.options)
      ? (spec[1].options as unknown[])
      : [];
const isWidgetSpec = (spec?: InputSpec) =>
  Boolean(spec && (Array.isArray(spec[0]) || widgetTypes.has(spec[0])) && !spec[1]?.forceInput);
const specOf = (schema: ObjectInfo[string] | undefined, name: string) =>
  schema?.input?.required?.[name] || schema?.input?.optional?.[name];

// Sub-inputs of the selected option of a dynamic combo, as [name, spec, required].
function dynamicInputs(spec: InputSpec, key: unknown): [string, InputSpec, boolean][] {
  const options = Array.isArray(spec[1]?.options)
    ? (spec[1].options as {
        key?: unknown;
        inputs?: { required?: Record<string, InputSpec>; optional?: Record<string, InputSpec> };
      }[])
    : [];
  const option = options.find((o) => o && o.key === key);
  return [
    ...Object.entries(option?.inputs?.required || {}).map(
      ([name, s]) => [name, s, true] as [string, InputSpec, boolean],
    ),
    ...Object.entries(option?.inputs?.optional || {}).map(
      ([name, s]) => [name, s, false] as [string, InputSpec, boolean],
    ),
  ];
}

function isApiDocument(value: object): value is Workflow {
  const nodes = Object.values(value);
  return (
    nodes.length > 0 &&
    nodes.every((node) => node && typeof node === 'object' && typeof node.class_type === 'string')
  );
}

export function workflowMedia(graph: Workflow): 'image' | 'video' {
  return Object.values(graph).some((node) => videoOutputs.has(node.class_type)) ? 'video' : 'image';
}

export function compileWorkflow(
  document: unknown,
  info: ObjectInfo,
  overrides: WorkflowValues = {},
): CompiledWorkflow {
  if (!document || typeof document !== 'object' || Array.isArray(document))
    throw new Error('ComfyUI 워크플로 JSON을 확인해 주세요');
  if (isApiDocument(document)) return compileApi(document, info, overrides);
  const root = document as UiGraph;
  if (!Array.isArray(root.nodes)) throw new Error('ComfyUI 워크플로 JSON을 확인해 주세요');
  const definitions = new Map(
    (root.definitions?.subgraphs || []).map((graph) => [String(graph.id), graph]),
  );
  const graph: Workflow = {};
  const building = new Set<string>();
  const sources = new Map<string, WidgetSource>();
  const widgetCache = new Map<string, ReturnType<typeof readWidgets>>();

  const display = (type: string) =>
    String((info[type] as { display_name?: string } | undefined)?.display_name || type);
  const keyOf = (scope: Scope, node: UiNode) =>
    scope.prefix ? `${scope.prefix}:${node.id}` : String(node.id);
  const pick = (id: string, value: unknown) =>
    Object.hasOwn(overrides, id) ? overrides[id] : value;

  function scope(data: UiGraph, parent?: Scope, instance?: UiNode): Scope {
    const links = new Map<number, UiLink>();
    for (const raw of data.links || []) {
      const link = Array.isArray(raw)
        ? {
            id: raw[0],
            origin_id: raw[1],
            origin_slot: raw[2],
            target_id: raw[3],
            target_slot: raw[4],
          }
        : (raw as UiLink);
      if (link && link.id != null) links.set(Number(link.id), link);
    }
    return {
      graph: data,
      prefix: parent && instance ? keyOf(parent, instance) : '',
      depth: parent ? parent.depth + 1 : 0,
      nodes: new Map((data.nodes || []).map((node) => [String(node.id), node])),
      links,
      parent,
      instance,
    };
  }
  function child(context: Scope, node: UiNode) {
    if (context.depth >= 8) throw new Error('서브그래프 중첩은 8단계까지 실행할 수 있어요');
    return scope(definitions.get(node.type)!, context, node);
  }

  function readWidgets(node: UiNode) {
    const values: Record<string, unknown> = {};
    const controls: Record<string, string> = {};
    const raw = node.widgets_values;
    if (raw && !Array.isArray(raw)) return { values: { ...raw }, controls };
    const list = raw || [];
    const schema = info[node.type];
    const declared = Object.entries({
      ...schema?.input?.required,
      ...schema?.input?.optional,
    })
      .filter(([, spec]) => isWidgetSpec(spec) || spec?.[0] === 'COMFY_DYNAMICCOMBO_V3')
      .map(([name]) => name);
    // A subgraph instance keeps one value per widget-typed subgraph input, in definition
    // order. The current frontend lists every other widget as an input slot in widget
    // order, including dynamic sub-widgets; older saves only list converted widgets.
    const definition = definitions.get(node.type);
    const ported = (node.inputs || []).flatMap((port) => (port.widget ? [port.widget.name] : []));
    const names = definition
      ? (definition.inputs || []).filter((i) => widgetTypes.has(String(i.type))).map((i) => i.name)
      : ported.length && ported.length >= declared.length
        ? ported
        : declared;
    let index = 0;
    const take = (name: string, spec?: InputSpec) => {
      values[name] = list[index++];
      if (
        typeof values[name] === 'number' &&
        typeof list[index] === 'string' &&
        controlModes.has(list[index] as string) &&
        (spec?.[1]?.control_after_generate || /seed/i.test(name))
      )
        controls[name] = list[index++] as string;
    };
    const takeOptions = (prefix: string, combo: InputSpec) => {
      for (const [sub, subSpec] of dynamicInputs(combo, values[prefix])) {
        const dynamic = subSpec[0] === 'COMFY_DYNAMICCOMBO_V3';
        if (index >= list.length || !(dynamic || isWidgetSpec(subSpec))) continue;
        take(`${prefix}.${sub}`, subSpec);
        if (dynamic) takeOptions(`${prefix}.${sub}`, subSpec);
      }
    };
    for (const name of names) {
      if (index >= list.length) break;
      const spec = specOf(schema, name);
      take(name, spec);
      // Values of the chosen option's sub-widgets follow a dynamic combo.
      if (names === declared && spec?.[0] === 'COMFY_DYNAMICCOMBO_V3') takeOptions(name, spec);
    }
    return { values, controls };
  }

  function register(source: Omit<WidgetSource, 'targets'>, target: string) {
    const known = sources.get(source.id);
    if (known) {
      if (!known.targets.includes(target)) known.targets.push(target);
      return;
    }
    sources.set(source.id, { ...source, targets: [target] });
  }

  function widget(
    context: Scope,
    node: UiNode,
    name: string,
    spec: InputSpec | undefined,
    hint: Hint,
    promoted = false,
  ) {
    const key = keyOf(context, node);
    let cached = widgetCache.get(key);
    if (!cached) widgetCache.set(key, (cached = readWidgets(node)));
    const own = specOf(info[node.type], name) || spec;
    let value = cached.values[name];
    // Earlier saves name a dynamic sub-widget without its combo prefix.
    const bare = name.split('.').pop()!;
    if (value === undefined && bare !== name) value = cached.values[bare];
    if (value === undefined && own?.[1] && Object.hasOwn(own[1], 'default')) value = own[1].default;
    if (value === undefined) return undefined;
    const title = node.title || (definitions.get(node.type)?.name ?? display(node.type));
    register(
      {
        id: `${key}#${name}`,
        widget: name,
        nodeType: node.type,
        title,
        ...(node.title && { customTitle: node.title }),
        ...(hint.label && { label: hint.label }),
        ...(own && { spec: own }),
        value,
        ...(cached.controls[name] && { control: cached.controls[name] }),
        ...(promoted && { promoted }),
      },
      hint.target,
    );
    return pick(`${key}#${name}`, value);
  }

  function input(
    context: Scope,
    node: UiNode,
    name: string,
    spec: InputSpec | undefined,
    hint: Hint,
  ) {
    const port = node.inputs?.find((p) => p.name === name);
    if (port?.link == null) return undefined;
    const link = context.links.get(Number(port.link));
    if (!link) return undefined;
    return output(context, link.origin_id, link.origin_slot, spec, hint);
  }

  function output(
    context: Scope,
    nodeId: number | string,
    slot: number,
    spec: InputSpec | undefined,
    hint: Hint,
  ): unknown {
    // A link from the subgraph input sentinel continues at the instance in the parent.
    if (context.parent && String(nodeId) === String(context.graph.inputNode?.id ?? -10)) {
      const definition = context.graph.inputs?.[slot];
      const instance = context.instance!;
      if (!definition) return undefined;
      const port = instance.inputs?.find((p) => p.name === definition.name);
      if (port?.link != null) return input(context.parent, instance, definition.name, spec, hint);
      const label = definition.label || port?.label || hint.label;
      return widget(
        context.parent,
        instance,
        definition.name,
        spec,
        { ...hint, ...(label && { label }) },
        true,
      );
    }
    const node = context.nodes.get(String(nodeId));
    if (!node) throw new Error(`연결된 노드 ${nodeId}를 찾을 수 없어요`);
    if (node.mode === 2) return undefined;
    if (node.mode === 4) {
      // Bypass passes an input of the output's type through, preferring the same slot.
      const type = node.outputs?.[slot]?.type;
      const ports = (node.inputs || []).filter(
        (p) => p.link != null && (!type || !p.type || p.type === type || p.type === '*'),
      );
      const port = ports.find((p) => node.inputs!.indexOf(p) === slot) || ports[0];
      return port ? input(context, node, port.name, spec, hint) : undefined;
    }
    if (node.type === 'Reroute' || node.type === 'SetNode') {
      const port = node.inputs?.find((p) => p.link != null);
      return port ? input(context, node, port.name, spec, hint) : undefined;
    }
    if (node.type === 'GetNode') {
      const name = Array.isArray(node.widgets_values) ? node.widgets_values[0] : undefined;
      for (let at: Scope | undefined = context; at; at = at.parent) {
        const setter = [...at.nodes.values()].find(
          (n) =>
            n.type === 'SetNode' &&
            n.mode !== 2 &&
            Array.isArray(n.widgets_values) &&
            n.widgets_values[0] === name,
        );
        if (setter) return output(at, setter.id, 0, spec, hint);
      }
      throw new Error(`Get 노드 "${String(name)}"와 짝이 되는 Set 노드를 찾을 수 없어요`);
    }
    if (node.type === 'PrimitiveNode') {
      const raw = Array.isArray(node.widgets_values) ? node.widgets_values : [];
      const key = keyOf(context, node);
      register(
        {
          id: `${key}#value`,
          widget: 'value',
          nodeType: node.type,
          title: node.title || hint.title,
          ...(node.title && { customTitle: node.title }),
          ...(spec && { spec }),
          value: raw[0],
          ...(controlModes.has(raw[1] as string) && { control: raw[1] as string }),
        },
        hint.target,
      );
      return pick(`${key}#value`, raw[0]);
    }
    if (definitions.has(node.type)) {
      const inner = child(context, node);
      const outputId = String(inner.graph.outputNode?.id ?? -20);
      const link = [...inner.links.values()].find(
        (l) => String(l.target_id) === outputId && l.target_slot === slot,
      );
      if (!link) throw new Error(`${node.title || '서브그래프'}: 출력 연결을 확인해 주세요`);
      return output(inner, link.origin_id, link.origin_slot, spec, hint);
    }
    // A switch set by a checkbox or a primitive is decided here, so the branch it turns
    // off (e.g. a LoRA that is disabled) is not sent and its values are not inputs.
    if (node.type === 'ComfySwitchNode') {
      const own = { title: node.title || display(node.type), target: hint.target };
      const linked = input(context, node, 'switch', ['BOOLEAN', {}], own);
      let toggle = linked ?? widget(context, node, 'switch', ['BOOLEAN', {}], own);
      if (Array.isArray(toggle) && /^Primitive/.test(graph[String(toggle[0])]?.class_type ?? ''))
        toggle = graph[String(toggle[0])].inputs.value;
      if (typeof toggle === 'boolean')
        return input(context, node, toggle ? 'on_true' : 'on_false', spec, hint);
    }
    return [compile(context, node), slot];
  }

  function compile(context: Scope, node: UiNode) {
    const id = keyOf(context, node);
    if (graph[id]) return id;
    if (building.has(id)) throw new Error('워크플로에 순환 연결이 있어요');
    const schema = info[node.type];
    const title = node.title || display(node.type);
    if (!schema) throw new Error(`${title}: 설치되지 않은 노드예요 (${node.type})`);
    if (Object.keys(graph).length >= 1000)
      throw new Error('1000개 이하의 실행 노드로 된 워크플로를 사용해 주세요');
    building.add(id);
    const hint = { title, target: id };
    const inputs: Record<string, unknown> = {};
    // Widgets promoted from inside a subgraph by the newer frontend.
    const proxies = Array.isArray(context.instance?.properties?.proxyWidgets)
      ? (context.instance!.properties!.proxyWidgets as unknown[])
      : [];
    for (const [index, proxy] of proxies.entries()) {
      const values = context.instance!.widgets_values;
      if (Array.isArray(proxy) && String(proxy[0]) === String(node.id) && Array.isArray(values)) {
        let cached = widgetCache.get(id);
        if (!cached) widgetCache.set(id, (cached = readWidgets(node)));
        if (values[index] !== undefined) cached.values[String(proxy[1])] = values[index];
      }
    }
    for (const [name, spec] of Object.entries({
      ...schema.input?.required,
      ...schema.input?.optional,
    })) {
      // Growing inputs arrive as `values.a`, `values.b`, ... in the loop below.
      if (hiddenTypes.has(String(spec[0])) || spec[0] === 'COMFY_AUTOGROW_V3') continue;
      const linked = input(context, node, name, spec, hint);
      const value =
        linked !== undefined
          ? linked
          : isWidgetSpec(spec) || spec[0] === 'COMFY_DYNAMICCOMBO_V3'
            ? widget(context, node, name, spec, hint)
            : undefined;
      if (value !== undefined) inputs[name] = value;
      else if (Object.hasOwn(schema.input?.required || {}, name))
        throw new Error(`${title}: ${name} 입력을 연결해 주세요`);
      // The chosen option of a dynamic combo adds its own inputs as `<combo>.<input>`.
      const expand = (prefix: string, combo: InputSpec, key: unknown) => {
        for (const [sub, subSpec, required] of dynamicInputs(combo, key)) {
          const dotted = `${prefix}.${sub}`;
          const subValue =
            input(context, node, dotted, subSpec, hint) ??
            widget(context, node, dotted, subSpec, hint);
          if (subValue !== undefined) inputs[dotted] = subValue;
          else if (required) throw new Error(`${title}: ${dotted} 입력을 연결해 주세요`);
          if (subSpec[0] === 'COMFY_DYNAMICCOMBO_V3') expand(dotted, subSpec, subValue);
        }
      };
      if (spec[0] === 'COMFY_DYNAMICCOMBO_V3') expand(name, spec, value);
    }
    // Dynamic inputs (growing image lists, sub-options of dynamic combos) are not in
    // the schema and use dotted or numbered names.
    for (const port of node.inputs || []) {
      if (
        Object.hasOwn(inputs, port.name) ||
        specOf(schema, port.name) ||
        Object.keys(inputs).some((key) => key.endsWith(`.${port.name}`))
      )
        continue;
      const linked = input(context, node, port.name, undefined, hint);
      const value =
        linked !== undefined
          ? linked
          : port.widget
            ? widget(context, node, port.widget.name, undefined, hint)
            : undefined;
      if (value !== undefined) inputs[port.name] = value;
    }
    graph[id] = { class_type: node.type, inputs, _meta: { title } };
    building.delete(id);
    return id;
  }

  function collect(context: Scope) {
    for (const node of context.nodes.values()) {
      if (node.mode === 2 || node.mode === 4) continue;
      if (definitions.has(node.type)) collect(child(context, node));
      else if (info[node.type]?.output_node) compile(context, node);
    }
  }
  collect(scope(root));
  if (!Object.keys(graph).length)
    throw new Error('이미지나 영상을 저장하는 출력 노드가 있는 워크플로를 선택해 주세요');
  // Sources feeding nodes that never run (e.g. a muted branch) are not inputs.
  const live = [...sources.values()].filter((s) => s.targets.some((t) => graph[t]));
  return { graph, sources: live, media: workflowMedia(graph) };
}

function compileApi(document: Workflow, info: ObjectInfo, overrides: WorkflowValues) {
  const graph = structuredClone(document);
  const sources: WidgetSource[] = [];
  for (const [id, node] of Object.entries(graph)) {
    const schema = info[node.class_type];
    const title =
      node._meta?.title ||
      String((schema as { display_name?: string } | undefined)?.display_name || node.class_type);
    for (const [name, value] of Object.entries(node.inputs || {})) {
      if (Array.isArray(value)) continue;
      const spec = specOf(schema, name);
      const sourceId = `${id}#${name}`;
      sources.push({
        id: sourceId,
        widget: name,
        nodeType: node.class_type,
        title,
        ...(node._meta?.title && { customTitle: node._meta.title }),
        ...(spec && { spec }),
        value,
        ...(/seed/i.test(name) && { control: 'randomize' }),
        targets: [id],
      });
      if (Object.hasOwn(overrides, sourceId)) node.inputs[name] = overrides[sourceId];
    }
  }
  return { graph, sources, media: workflowMedia(graph) };
}

const isSeed = (s: WidgetSource) =>
  !s.widget.includes('.') &&
  /(^|_)seed(_\d+)?$/i.test(s.widget) &&
  (typeof s.value === 'number' || s.spec?.[0] === 'INT');
const isImage = (s: WidgetSource) =>
  Boolean(s.spec?.[1]?.image_upload) || (s.nodeType === 'LoadImage' && s.widget === 'image');
const isText = (s: WidgetSource) =>
  !/filename|expression|code|script|json|template/i.test(s.widget) &&
  !/Math|Expression|Python|Script/i.test(s.nodeType) &&
  (Boolean(s.spec?.[1]?.multiline) ||
    (/^CLIPTextEncode/.test(s.nodeType) && s.widget === 'text')) &&
  typeof s.value === 'string';

export function fieldRole(source: WidgetSource, graph: Workflow): FieldRole {
  if (isImage(source)) return 'image';
  if (isSeed(source)) return 'seed';
  if (isText(source)) {
    const name = `${source.label || ''} ${source.customTitle || ''}`;
    if (/negative|네거티브|부정/i.test(name)) return 'negative';
    // A LoRA trigger word is a few words joined to the prompt, typed as is.
    if (/trigger|트리거/i.test(`${name} ${source.widget}`)) return 'trigger';
    const negative = Object.values(graph).some(
      (node) =>
        Array.isArray(node.inputs.negative) &&
        source.targets.includes(String(node.inputs.negative[0])),
    );
    return negative ? 'negative' : 'prompt';
  }
  if (
    !source.widget.includes('.') &&
    /^(width|height|length|aspect_ratio|megapixels)(_\d+)?$/.test(source.widget) &&
    (source.promoted || /Empty|Latent|Resolution/i.test(source.nodeType))
  )
    return 'size';
  return 'other';
}

// Fields shown before the user picks their own: prompts, input photos, size and seed,
// plus every widget the workflow author promoted to a subgraph input.
export function suggestFields({ sources, graph }: CompiledWorkflow) {
  const order: FieldRole[] = ['prompt', 'trigger', 'negative', 'image', 'size', 'seed', 'other'];
  return sources
    .filter((s) => editable(s))
    .map((s, index) => ({ s, index, role: fieldRole(s, graph) }))
    .filter(
      ({ s, role }) =>
        (role !== 'other' || s.promoted || notInstalled(s, s.value)) &&
        !(role === 'prompt' && /system/i.test(`${s.label || ''} ${s.customTitle || ''}`)),
    )
    .sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role) || a.index - b.index)
    .map(({ s }) => s.id);
}

// The choices to offer. A model list keeps the models of the same family as the model the
// workflow was saved with (Krea 2, Flux, ...), else those in its folder, else everything.
// The current value always stays listed.
export function fieldChoices(
  source: WidgetSource,
  value: unknown,
  assignments: FamilyAssignments = {},
) {
  const all = specChoices(source.spec).filter((c): c is string => typeof c === 'string');
  const saved = source.value;
  if (!/^(ckpt|unet)_name(_\d+)?$/.test(source.widget) || typeof saved !== 'string') return all;
  const family = assetFamily('model', saved, assignments);
  const path = (name: string) => name.replaceAll('\\', '/');
  const folder = path(saved).includes('/') ? path(saved).split('/')[0] + '/' : '';
  const fits = (name: string) =>
    family
      ? assetFamily('model', name, assignments) === family
      : Boolean(folder) && path(name).startsWith(folder);
  const same = all.filter((c) => c === value || fits(c));
  return same.some((c) => c !== value) ? same : all;
}

// A saved choice this server does not have, such as a model file from another machine.
// Input photos are checked by ComfyUI itself, since a fresh upload is not listed yet.
export function notInstalled(source: WidgetSource, value: unknown) {
  if (isImage(source)) return false;
  const options = specChoices(source.spec);
  return (
    options.length > 0 &&
    options.every((o) => typeof o === 'string') &&
    !options.includes(value as string)
  );
}

// Dynamic combos change the node's own inputs, so they stay as saved.
export const editable = (s: WidgetSource) =>
  s.spec?.[0] !== 'COMFY_DYNAMICCOMBO_V3' &&
  ['string', 'number', 'boolean'].includes(typeof s.value);

const roleNames: Partial<Record<FieldRole, string>> = {
  prompt: '프롬프트',
  negative: '네거티브 프롬프트',
  image: '입력 이미지',
  seed: 'Seed',
};
const sizeNames: Record<string, string> = {
  width: '너비',
  height: '높이',
  length: '길이',
  aspect_ratio: '비율',
  megapixels: '메가픽셀',
};
export function fieldLabel(source: WidgetSource, role: FieldRole) {
  if (role === 'trigger') return 'LoRA 트리거 단어';
  if (source.label) return source.label;
  const named = source.customTitle;
  if (role === 'prompt' || role === 'negative' || role === 'image')
    return named || roleNames[role]!;
  if (role === 'seed') return named ? `${named} · Seed` : 'Seed';
  if (role === 'size') {
    const name = sizeNames[source.widget.replace(/_\d+$/, '')] || source.widget;
    return named ? `${named} · ${name}` : name;
  }
  return `${named || source.title} · ${source.widget}`;
}

// The value to send for each run: the user's entry, or a fresh seed for seeds left on
// "randomize" (fields switched to a fixed seed keep their value).
export function runOverrides(
  sources: WidgetSource[],
  fields: string[],
  values: WorkflowValues,
  random: Record<string, boolean>,
  seed: () => number,
) {
  const overrides: WorkflowValues = { ...values };
  for (const s of sources) {
    const shown = fields.includes(s.id);
    const randomize = shown
      ? (random[s.id] ?? s.control === 'randomize')
      : s.control === 'randomize';
    if (randomize && (typeof s.value === 'number' || s.spec?.[0] === 'INT')) {
      const max = typeof s.spec?.[1]?.max === 'number' ? s.spec[1].max : 2 ** 48;
      overrides[s.id] = Math.min(seed(), max);
    }
  }
  return overrides;
}

// What the prompt writer should know about a workflow: its main model and LoRAs, whether it
// makes a video, and the photo it starts from. An edit encoder edits the photo, a video
// moves it; any other photo (a style or face reference) is left to the workflow.
export function promptContext(c: CompiledWorkflow, values: WorkflowValues) {
  const nodes = Object.values(c.graph);
  const model = nodes
    .map((n) => n.inputs.unet_name ?? n.inputs.ckpt_name)
    .find((v): v is string => typeof v === 'string');
  const loras = nodes
    .filter((n) => typeof n.inputs.lora_name === 'string')
    .map((n) => ({
      name: n.inputs.lora_name as string,
      model: Number(n.inputs.strength_model ?? 1),
      clip: Number(n.inputs.strength_clip ?? 0),
    }));
  const photo = c.sources
    .filter(isImage)
    .map((s) => (Object.hasOwn(values, s.id) ? values[s.id] : s.value))
    .find((v): v is string => typeof v === 'string' && Boolean(v));
  const video = c.media === 'video';
  const edit = nodes.some((n) => /TextEncode.*Edit/i.test(n.class_type));
  const mode = photo && video ? 'motion' : photo && edit ? 'edit' : 'write';
  return { model, loras, video, mode, photo: mode === 'write' ? undefined : photo } as const;
}

// LoRAs the user adds to a workflow. They are chained right after the workflow's own LoRA
// with the same node type, so a switch that turns that LoRA off turns them off too.
export type ExtraLora = { name: string; strength: number };
const loraTypes = ['LoraLoaderModelOnly', 'LoraLoader'];

// The LoRA node a field sets, if any.
export function loraNodeOf(graph: Workflow, source: WidgetSource) {
  return source.targets.find((t) => loraTypes.includes(graph[t]?.class_type));
}

// The node extra LoRAs follow: the end of the workflow's first LoRA chain, if it runs.
export function loraAnchor(graph: Workflow) {
  const isLora = (id: string) =>
    loraTypes.includes(graph[id]?.class_type) && typeof graph[id].inputs.lora_name === 'string';
  const ids = Object.keys(graph).filter(isLora);
  return ids.find(
    (id) =>
      !ids.some((other) => {
        const model = graph[other].inputs.model;
        return Array.isArray(model) && String(model[0]) === id;
      }),
  );
}

export function addLoras(graph: Workflow, loras: ExtraLora[]): Workflow {
  const anchor = loraAnchor(graph);
  if (!anchor || !loras.length) return graph;
  const type = graph[anchor].class_type;
  const last = `cm-lora-${loras.length}`;
  // Whatever used the workflow's LoRA now uses the last added one.
  const result: Workflow = Object.fromEntries(
    Object.entries(graph).map(([id, node]) => [
      id,
      {
        ...node,
        inputs: Object.fromEntries(
          Object.entries(node.inputs).map(([key, value]) => [
            key,
            Array.isArray(value) && String(value[0]) === anchor ? [last, value[1]] : value,
          ]),
        ),
      },
    ]),
  );
  loras.forEach((lora, index) => {
    const before = index ? `cm-lora-${index}` : anchor;
    result[`cm-lora-${index + 1}`] = {
      class_type: type,
      inputs: {
        model: [before, 0],
        ...(type === 'LoraLoader' && { clip: [before, 1] }),
        lora_name: lora.name,
        strength_model: lora.strength,
        ...(type === 'LoraLoader' && { strength_clip: lora.strength }),
      },
      _meta: { title: `LoRA ${index + 2}` },
    };
  });
  return result;
}

// What each shown on/off field brings with it: the fields that show only while it is on and
// whether the LoRA that extra LoRAs follow runs only then. Found by compiling once more with
// the value flipped, since switches decide which nodes run.
export type SwitchGroup = { fields: string[]; lora: boolean };
export function switchGroups(
  document: unknown,
  info: ObjectInfo,
  values: WorkflowValues,
  c: CompiledWorkflow,
  prefs: FieldPrefs,
) {
  const groups = new Map<string, SwitchGroup>();
  const shown = arrangeFields(c, prefs);
  for (const s of c.sources) {
    const value = Object.hasOwn(values, s.id) ? values[s.id] : s.value;
    if (typeof value !== 'boolean' || !shown.includes(s.id)) continue;
    let flipped: CompiledWorkflow;
    try {
      flipped = compileWorkflow(document, info, { ...values, [s.id]: !value });
    } catch {
      continue;
    }
    const [on, off] = value ? [c, flipped] : [flipped, c];
    const offIds = new Set(off.sources.map((x) => x.id));
    const fields = arrangeFields(on, prefs).filter((id) => id !== s.id && !offIds.has(id));
    const lora = Boolean(loraAnchor(on.graph)) && !loraAnchor(off.graph);
    if (fields.length || lora) groups.set(s.id, { fields, lora });
  }
  return groups;
}

// Which fields show and in what order. The choice is stored as changes to the suggestion
// (`added`, `hidden`) and an `order` of every field seen, so a field that appears later,
// such as a LoRA turned on by a switch, still shows in its usual place. `fields` is the
// earlier fixed list, read as an order and added fields.
export type FieldPrefs = {
  fields?: string[];
  order?: string[];
  added?: string[];
  hidden?: string[];
};

const naturalOrder = (c: CompiledWorkflow) => [
  ...new Set([...suggestFields(c), ...c.sources.filter(editable).map((s) => s.id)]),
];

// Ids missing from `order` go right after the id before them in `natural`.
function placeMissing(order: string[], natural: string[]) {
  const result = [...new Set(order)];
  natural.forEach((id, index) => {
    if (result.includes(id)) return;
    let at = 0;
    for (let j = index - 1; j >= 0; j--) {
      const found = result.indexOf(natural[j]);
      if (found >= 0) {
        at = found + 1;
        break;
      }
    }
    result.splice(at, 0, id);
  });
  return result;
}

export function fieldPrefs(c: CompiledWorkflow, prefs: FieldPrefs) {
  if (prefs.order || !prefs.fields)
    return { order: prefs.order, added: prefs.added ?? [], hidden: prefs.hidden ?? [] };
  // A fixed list cannot tell a field the user turned off from one that did not exist yet
  // (a LoRA that was off), so nothing suggested is hidden.
  const suggested = suggestFields(c);
  return {
    order: prefs.fields,
    added: prefs.fields.filter((id) => !suggested.includes(id)),
    hidden: [] as string[],
  };
}

export function arrangeFields(c: CompiledWorkflow, prefs: FieldPrefs) {
  const { order, added, hidden } = fieldPrefs(c, prefs);
  const live = new Set(c.sources.filter(editable).map((s) => s.id));
  const shown = new Set(
    [...suggestFields(c), ...added].filter((id) => live.has(id) && !hidden.includes(id)),
  );
  return placeMissing(order ?? [], naturalOrder(c)).filter((id) => shown.has(id));
}

// The new `order` after the shown fields were rearranged; fields not shown keep their place.
export function reorderFields(c: CompiledWorkflow, prefs: FieldPrefs, shown: string[]) {
  const full = placeMissing(fieldPrefs(c, prefs).order ?? [], naturalOrder(c));
  const moved = new Set(shown);
  let next = 0;
  return full.map((id) => (moved.has(id) ? shown[next++] : id));
}
