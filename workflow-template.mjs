import { createHash } from 'node:crypto';

const scalarTypes = new Set(['INT', 'FLOAT', 'STRING', 'BOOLEAN', 'COMBO']);
const controlModes = new Set(['fixed', 'randomize', 'increment', 'decrement']);
const basename = (name) => String(name).replaceAll('\\', '/').split('/').pop();
const normalized = (name) =>
  String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
export const choices = (spec) =>
  Array.isArray(spec?.[0]) ? spec[0] : spec?.[0] === 'COMBO' ? spec[1]?.options || [] : [];

function widgetValues(node, schema) {
  if (node.widgets_values && !Array.isArray(node.widgets_values)) return node.widgets_values;
  const values = node.widgets_values || [];
  const result = {};
  let index = 0;
  for (const [field, spec] of Object.entries({
    ...schema.input?.required,
    ...schema.input?.optional,
  })) {
    if (!(scalarTypes.has(spec[0]) || Array.isArray(spec[0])) || spec[1]?.forceInput) continue;
    if (index < values.length) {
      result[field] = values[index++];
      if (spec[1]?.control_after_generate && controlModes.has(values[index])) index++;
    } else if (Object.hasOwn(spec[1] || {}, 'default')) result[field] = spec[1].default;
    else if (choices(spec).length && !/name|image|file/i.test(field))
      result[field] = choices(spec)[0];
  }
  return result;
}

// Resolve only the selected output's ancestors. Subgraph input/output sentinels,
// promoted widgets, bypasses and primitive controls are evaluated as data, never code.
export function flattenTemplate(document, info, sinkId, photo = false) {
  const definitions = new Map((document.definitions?.subgraphs || []).map((g) => [g.id, g]));
  const graph = {};
  const ids = new Map();
  const building = new Set();
  let nextId = 1000;
  let photoCount = 0;
  const origins = {};
  const root = scope(document, 'root');
  function scope(data, path, parent, instance) {
    const nodes = new Map((data.nodes || []).map((node) => [String(node.id), node]));
    const links = new Map(
      (data.links || []).map((link) => {
        const l = Array.isArray(link)
          ? {
              id: link[0],
              origin_id: link[1],
              origin_slot: link[2],
              target_id: link[3],
              target_slot: link[4],
              type: link[5],
            }
          : link;
        return [l.id, l];
      }),
    );
    return { data, path, nodes, links, parent, instance };
  }
  function input(context, node, name) {
    const port = node.inputs?.find((p) => p.name === name);
    if (port?.link == null) return undefined;
    const link = context.links.get(port.link);
    if (!link) throw new Error(`${node.type}: 연결 정보를 확인해 주세요`);
    return output(context, link.origin_id, link.origin_slot);
  }
  function output(context, nodeId, slot) {
    if (String(nodeId) === String(context.data.inputNode?.id ?? -10) && context.parent) {
      const definition = context.data.inputs?.[slot];
      return definition ? input(context.parent, context.instance, definition.name) : undefined;
    }
    const node = context.nodes.get(String(nodeId));
    if (!node) throw new Error(`연결된 노드 ${nodeId}를 찾을 수 없어요`);
    if (node.mode === 2) return undefined;
    if ((node.mode === 4 && !definitions.has(node.type)) || node.type === 'Reroute') {
      const type = node.outputs?.[slot]?.type;
      const ports = (node.inputs || []).filter((p) => p.link != null && (p.type === type || !type));
      if (ports.length !== 1)
        throw new Error(`${node.type}: 우회 연결을 자동으로 결정할 수 없어요`);
      return input(context, node, ports[0].name);
    }
    if (definitions.has(node.type)) {
      if (context.path.split('/').length > 8)
        throw new Error('서브그래프 중첩은 8단계까지 연결할 수 있어요');
      const child = scope(definitions.get(node.type), `${context.path}/${node.id}`, context, node);
      const outputId = child.data.outputNode?.id ?? -20;
      const link = [...child.links.values()].find(
        (l) => String(l.target_id) === String(outputId) && l.target_slot === slot,
      );
      if (!link) throw new Error('서브그래프 출력 연결을 확인해 주세요');
      return output(child, link.origin_id, link.origin_slot);
    }
    if (/^Primitive(?:Node|Int|Float|Boolean|String|StringMultiline)$/.test(node.type)) {
      const value = input(context, node, 'value');
      return value === undefined ? node.widgets_values?.[0] : value;
    }
    if (node.type === 'ComfySwitchNode') {
      const toggle = input(context, node, 'switch') ?? node.widgets_values?.[0];
      if (typeof toggle !== 'boolean')
        throw new Error('동적인 분기 조건은 자동 연결 대기 상태로 둡니다');
      return input(context, node, toggle ? 'on_true' : 'on_false');
    }
    if (node.type === 'LoadImage' && !photo) return undefined;
    return [compile(context, node), slot];
  }
  function compile(context, node) {
    const key = `${context.path}/${node.id}`;
    if (building.has(key)) throw new Error('워크플로에 순환 연결이 있어요');
    if (ids.has(key)) return ids.get(key);
    const schema = info[node.type];
    if (!schema) throw new Error(`${node.type} 노드를 설치하면 연결할 수 있어요`);
    if (schema.api_node) throw new Error('로컬 모델용 워크플로만 자동 등록해요');
    if (ids.size >= 500) throw new Error('자동 연결은 500개 이하의 실행 노드를 지원해요');
    const id =
      context === root && String(node.id) === String(sinkId)
        ? node.type === 'SaveVideo'
          ? '18'
          : '7'
        : String(nextId++);
    ids.set(key, id);
    building.add(key);
    const values = widgetValues(node, schema);
    for (const [index, proxy] of (context.instance?.properties?.proxyWidgets || []).entries()) {
      if (
        Array.isArray(proxy) &&
        String(proxy[0]) === String(node.id) &&
        context.instance.widgets_values?.[index] !== undefined
      )
        values[proxy[1]] = context.instance.widgets_values[index];
    }
    const inputs = {};
    for (const [name, spec] of Object.entries({
      ...schema.input?.required,
      ...schema.input?.optional,
    })) {
      if (['PROMPT', 'EXTRA_PNGINFO', 'UNIQUE_ID'].includes(spec[0])) continue;
      const connected = input(context, node, name);
      const value = connected === undefined ? values[name] : connected;
      if (value !== undefined) inputs[name] = value;
      else if (Object.hasOwn(schema.input?.required || {}, name))
        throw new Error(`${node.type}: ${name} 입력이 필요해요`);
    }
    for (const port of node.inputs || []) {
      if (port.link != null && port.name.includes('.'))
        inputs[port.name] = input(context, node, port.name);
    }
    if (node.type === 'LoadImage') {
      if (++photoCount > 1)
        throw new Error('여러 입력 사진이 필요한 템플릿은 연결 대기 상태로 둡니다');
      inputs.image = 'automatic-profile-input.png';
      delete inputs.upload;
    }
    if (/^(LoadVideo|LoadAudio|VHS_Load|AudioLoader)/.test(node.type))
      throw new Error('별도 영상이나 오디오 입력이 필요한 템플릿이에요');
    graph[id] = { class_type: node.type, inputs };
    origins[id] = {
      type: node.type,
      models: node.properties?.models || [],
      title: node.title || '',
    };
    building.delete(key);
    return id;
  }
  const sink = root.nodes.get(String(sinkId));
  if (!sink || !['SaveImage', 'SaveVideo'].includes(sink.type))
    throw new Error('이미지 또는 MP4 저장 노드가 필요해요');
  compile(root, sink);
  return { graph, origins };
}

function installedFile(wanted, list) {
  const exact = list.filter((name) => name.replaceAll('\\', '/') === wanted.replaceAll('\\', '/'));
  if (exact.length === 1) return exact[0];
  const byName = list.filter(
    (name) => basename(name).toLowerCase() === basename(wanted).toLowerCase(),
  );
  if (byName.length === 1) return byName[0];
  const stem = (value) =>
    normalized(
      basename(value)
        .replace(/\.(safetensors|gguf|ckpt|pth|bin)$/i, '')
        .replace(
          /(?:[_ .-](?:fp8|fp16|fp32|bf16|int8|int4|convrot|scaled|pruned|e4m3fn|e5m2|q[2-8](?:_k_m|_0)?))+/gi,
          '',
        ),
    );
  const matches = list.filter((name) => stem(name) === stem(wanted));
  return matches.length === 1 ? matches[0] : null;
}

function ancestors(graph, start) {
  const visited = new Set();
  function visit(value) {
    if (!Array.isArray(value) || visited.has(value[0]) || !graph[value[0]]) return;
    visited.add(value[0]);
    Object.values(graph[value[0]].inputs).forEach(visit);
  }
  visit(start);
  return visited;
}

// Validate the serialized graph against installed schemas before it becomes selectable.
export function validateTemplateGraph(graph, info) {
  for (const [id, node] of Object.entries(graph)) {
    const schema = info[node.class_type];
    if (!schema || schema.api_node)
      throw new Error(`${node.class_type}: 설치된 로컬 노드가 필요해요`);
    for (const [field, spec] of Object.entries(schema.input?.required || {})) {
      if (
        !Object.hasOwn(node.inputs, field) &&
        !['PROMPT', 'EXTRA_PNGINFO', 'UNIQUE_ID'].includes(spec[0])
      )
        throw new Error(`${node.class_type}: ${field} 입력이 필요해요`);
    }
    for (const [field, value] of Object.entries(node.inputs)) {
      const spec = schema.input?.required?.[field] || schema.input?.optional?.[field];
      if (Array.isArray(value)) {
        const source = graph[value[0]];
        if (!source || value.length !== 2 || !Number.isInteger(value[1]))
          throw new Error(`${id}: 노드 연결을 확인해 주세요`);
        const type = info[source.class_type]?.output?.[value[1]];
        if (!type) throw new Error(`${node.class_type}: 출력 슬롯을 확인해 주세요`);
        if (
          type &&
          typeof spec?.[0] === 'string' &&
          !['*', 'COMFY_MATCHTYPE_V3', 'COMFY_AUTOGROW_V3'].includes(spec[0]) &&
          type !== '*' &&
          spec[0] !== type
        )
          throw new Error(`${node.class_type}: ${field}의 연결 형식이 달라요`);
        continue;
      }
      if (!spec || (node.class_type === 'LoadImage' && field === 'image')) continue;
      const options = choices(spec);
      if ((Array.isArray(spec[0]) || spec[0] === 'COMBO') && !options.includes(value))
        throw new Error(`${node.class_type}: ${field}의 설치 값을 확인해 주세요`);
      if (
        ['INT', 'FLOAT'].includes(spec[0]) &&
        (typeof value !== 'number' ||
          !Number.isFinite(value) ||
          (spec[0] === 'INT' && !Number.isInteger(value)) ||
          (typeof spec[1]?.min === 'number' && value < spec[1].min) ||
          (typeof spec[1]?.max === 'number' && value > spec[1].max))
      )
        throw new Error(`${node.class_type}: ${field} 숫자 범위를 확인해 주세요`);
    }
  }
}

export function prepareAutomaticProfile(document, template, model, info, revision) {
  // The create screen exports PNGs. Advanced image-export widgets belong to the
  // editor, so connect their IMAGE input to the standard local PNG saver.
  if (document.nodes?.some((n) => n.type === 'SaveImageAdvanced')) {
    document = structuredClone(document);
    for (const node of document.nodes)
      if (node.type === 'SaveImageAdvanced') {
        node.type = 'SaveImage';
        node.widgets_values = ['ComfyMUI/automatic'];
      }
  }
  const sinks = (document.nodes || []).filter(
    (n) => n.type === (template.mediaType === 'video' ? 'SaveVideo' : 'SaveImage') && n.mode !== 2,
  );
  let lastError = '자동 연결할 저장 노드가 없어요';
  for (const sink of sinks) {
    try {
      let requiresPhoto = false;
      let base;
      try {
        base = flattenTemplate(document, info, sink.id);
      } catch {
        base = flattenTemplate(document, info, sink.id, true);
        requiresPhoto = true;
      }
      const graph = base.graph;
      const mainNodes = Object.entries(graph).filter(
        ([, n]) =>
          (info[n.class_type]?.output || []).includes('MODEL') &&
          Object.keys(n.inputs).some((field) =>
            ['unet_name', 'ckpt_name', 'model_name'].includes(field),
          ),
      );
      const exactMain = mainNodes.filter(([, n]) =>
        Object.values(n.inputs).some(
          (value) =>
            typeof value === 'string' &&
            basename(value).toLowerCase() === basename(model.name).toLowerCase(),
        ),
      );
      if (mainNodes.length !== 1 && exactMain.length !== 1)
        throw new Error('주 모델이 여러 개인 템플릿은 설치 파일을 정확히 확인해야 해요');
      const [mainId, main] = exactMain[0] || mainNodes[0] || [];
      if (!main) throw new Error('선택한 모델을 읽는 노드가 없어요');
      const mainField = Object.keys(main.inputs).find((field) =>
        ['unet_name', 'ckpt_name', 'model_name'].includes(field),
      );
      const variant = (name) =>
        String(name)
          .toLowerCase()
          .match(/(?:^|[ _/.-])(\d+b|fl2va|ref2va|high_noise|low_noise)(?=$|[ _/.-])/g)
          ?.map((v) => v.replace(/^[ _/.-]/, '')) || [];
      const wantedVariant = variant(main.inputs[mainField]);
      const actualVariant = variant(model.name);
      if (
        wantedVariant.length &&
        actualVariant.length &&
        !wantedVariant.every((v) => actualVariant.includes(v))
      )
        throw new Error('모델의 크기나 생성 변형에 맞는 템플릿이 필요해요');
      if (
        /klein/i.test(model.name) &&
        /(?:^|[_.-])base(?:[_.-]|$)/i.test(main.inputs[mainField]) !==
          /(?:^|[_.-])base(?:[_.-]|$)/i.test(basename(model.name))
      )
        throw new Error('기본 모델과 증류 모델을 구분하는 템플릿이 필요해요');
      // Keep the template's loader when it lists this model; GGUF needs its own loader.
      let loader = main.class_type;
      let field = mainField;
      if (!choices(info[loader]?.input?.required?.[field]).includes(model.name)) {
        loader = model.loader;
        field = model.field;
        if (
          Object.values(graph).some((node) =>
            Object.values(node.inputs).some(
              (value) => Array.isArray(value) && value[0] === mainId && value[1] > 0,
            ),
          )
        )
          throw new Error('텍스트 인코더와 VAE가 포함된 체크포인트가 필요해요');
        main.class_type = loader;
        main.inputs = { [field]: model.name };
        for (const [key, spec] of Object.entries(info[loader]?.input?.required || {})) {
          if (key !== field && spec[1]?.default !== undefined) main.inputs[key] = spec[1].default;
          else if (key !== field && choices(spec).length) main.inputs[key] = choices(spec)[0];
        }
      }
      main.inputs[field] = model.name;
      const bindings = [{ node: mainId, input: field, key: 'model' }];
      const assets = { clip1: [], clip2: [], vae: [], audioVae: [] };
      const defaults = {
        width: 1024,
        height: 1024,
        steps: 20,
        cfg: 1,
        sampler: 'euler',
        scheduler: 'simple',
        denoise: 1,
        fps: 24,
        seconds: 5,
      };
      const constraints = {};
      const positive = new Set(),
        negative = new Set();
      for (const node of Object.values(graph)) {
        for (const [key, value] of Object.entries(node.inputs)) {
          if (key === 'positive' || key === 'conditioning')
            ancestors(graph, value).forEach((id) => positive.add(id));
          if (key === 'negative') ancestors(graph, value).forEach((id) => negative.add(id));
        }
      }
      let clipSlot = 0;
      let multiple = 8;
      let frameGrid = { step: 1, offset: 0 };
      for (const [id, node] of Object.entries(graph)) {
        const schema = info[node.class_type];
        for (const [input, original] of Object.entries(node.inputs)) {
          const spec = schema.input?.required?.[input] || schema.input?.optional?.[input];
          if (Array.isArray(original)) continue;
          if (node.class_type === 'LoadImage' && input === 'image') {
            bindings.push({ node: id, input, key: 'photo' });
            continue;
          }
          if (
            !(id === mainId && input === field) &&
            typeof original === 'string' &&
            /\.(safetensors|ckpt|gguf|pth|bin)$/i.test(original)
          ) {
            const resolved = installedFile(original, choices(spec));
            if (!resolved) throw new Error(`필요한 파일: ${basename(original)}`);
            node.inputs[input] = resolved;
            let key;
            if (/^clip_name/.test(input)) key = ++clipSlot === 1 ? 'clip1' : 'clip2';
            if (input === 'vae_name') key = /audio/i.test(resolved) ? 'audioVae' : 'vae';
            if (key) {
              assets[key].push(resolved);
              bindings.push({ node: id, input, key });
            }
          }
          let key = {
            seed: 'seed',
            noise_seed: 'seed',
            width: 'width',
            height: 'height',
            steps: 'steps',
            cfg: 'cfg',
            sampler_name: 'sampler',
            scheduler: 'scheduler',
            denoise: 'denoise',
            fps: 'fps',
            frame_rate: 'fps',
          }[input];
          if (
            typeof original === 'string' &&
            ['text', 'prompt'].includes(input) &&
            (schema.output || []).includes('CONDITIONING')
          ) {
            if (positive.has(id) && !negative.has(id)) key = 'positive';
            else if (negative.has(id) && !positive.has(id)) key = 'negative';
            // A zeroed positive conditioning is also an ancestor of negative, so inspect its immediate consumer.
            else if (
              positive.has(id) &&
              Object.values(graph).some(
                (n) =>
                  ['ConditioningZeroOut', 'ConditioningZeroOutAndKeep'].includes(n.class_type) &&
                  Object.values(n.inputs).some((v) => Array.isArray(v) && v[0] === id),
              )
            )
              key = 'positive';
          }
          if (
            template.mediaType === 'video' &&
            ['length', 'num_frames', 'frames_number'].includes(input) &&
            typeof original === 'number'
          ) {
            key = 'frames';
            frameGrid = {
              step: Math.max(1, spec?.[1]?.step || 1),
              offset: original % Math.max(1, spec?.[1]?.step || 1),
            };
            defaults.seconds = original / defaults.fps;
          }
          if (key) {
            bindings.push({ node: id, input, key });
            if (Object.hasOwn(defaults, key)) defaults[key] = original;
            if (['INT', 'FLOAT'].includes(spec?.[0]))
              constraints[key] = { min: spec[1]?.min, max: spec[1]?.max, step: spec[1]?.step };
            if (['width', 'height'].includes(key) && spec?.[1]?.step)
              multiple = Math.max(multiple, spec[1].step);
          }
          if (input === 'batch_size') node.inputs[input] = 1;
        }
      }
      if (!bindings.some((b) => b.key === 'positive'))
        throw new Error('사용자 프롬프트를 연결할 입력을 확인해야 해요');
      for (const key of [
        'seed',
        'steps',
        'width',
        'height',
        ...(template.mediaType === 'video' ? ['frames', 'fps'] : []),
      ])
        if (!bindings.some((b) => b.key === key))
          throw new Error(`${key}: 생성 설정을 연결할 입력을 확인해야 해요`);
      for (const key of [
        'steps',
        'cfg',
        'width',
        'height',
        'sampler',
        'scheduler',
        'fps',
        'frames',
        'denoise',
      ]) {
        const values = new Set(
          bindings.filter((b) => b.key === key).map((b) => graph[b.node].inputs[b.input]),
        );
        if (values.size > 1)
          throw new Error(`${key}: 단계별 설정이 다른 템플릿은 연결 확인이 필요해요`);
      }
      const frames = bindings.find((b) => b.key === 'frames');
      if (frames) defaults.seconds = graph[frames.node].inputs[frames.input] / defaults.fps;
      if (clipSlot > 2)
        throw new Error('여러 텍스트 모델이 필요한 템플릿은 연결 대기 상태로 둡니다');
      for (const key of Object.keys(assets)) assets[key] = [...new Set(assets[key])];
      validateTemplateGraph(graph, info);
      const structural = structuredClone(graph);
      structural[mainId].inputs[field] = '';
      const digest = createHash('sha256')
        .update(JSON.stringify([model.name, template.name, structural]))
        .digest('hex')
        .slice(0, 20);
      const source = {
        template: template.name,
        revision,
        url: `https://github.com/Comfy-Org/workflow_templates/blob/${revision}/templates/${template.name}.json`,
      };
      return {
        id: `auto:${digest}`,
        label: model.baseModel,
        models: [{ name: model.name, loader }],
        source,
        graph,
        bindings,
        assets,
        defaults,
        constraints,
        multiple,
        frameGrid,
        media: template.mediaType,
        requiresPhoto,
      };
    } catch (error) {
      lastError = error.message;
    }
  }
  throw new Error(lastError);
}
