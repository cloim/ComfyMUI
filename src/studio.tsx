import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  newId,
  randomSeed,
  parseWorkflow,
  validateAgainstServer,
  trimJobsPreservingFavorites,
  jobSize,
  type Generation,
  type Job,
  type ObjectInfo,
} from './domain';
import {
  normalizeBase,
  request,
  submit,
  completedJobPatch,
  websocketUrl,
  imageUrl,
  ApiError,
  cancelPrompt,
  type Queue,
  type HistoryItem,
} from './api';
import { startConnection } from './connection';
import {
  addImages,
  addLoras,
  compileWorkflow,
  emptyInputs,
  fieldRole,
  graphRecord,
  imageRef,
  imageValue,
  loadWorkflow,
  promptContext,
  referenceLoadIds,
  rerunValues,
  runOverrides,
  runSeeds,
  workflowMedia,
  workflowSettings,
  type ExtraLora,
  type WorkflowInputs,
  type WorkflowValues,
} from './workflow-runner';
import { writePrompt, type AssistEncoder } from './assist';
import { parseBinaryPreview } from './preview';
import { useDownloadTracker } from './downloads';
import { deleteOutputFiles, outputKey } from './outputs';
import { backgroundKeepAlive } from './keep-alive';
import { defaultPower, previewInterval, type PowerPreferences } from './performance';
import {
  fetchGallery,
  galleryJob,
  galleryKey,
  GALLERY_BASE,
  isGalleryJob,
  batchImageId,
  type GalleryIndex,
} from './gallery';
import type { FamilyAssignments } from './models';
import { useDatabaseState } from './db-state';
import { showNotification } from './notifications';

const PENDING_RUN_KEY = 'cm-pending-workflow-run';
const PENDING_RUN_TTL = 10 * 60 * 1000;

export type WorkflowRunPlan = {
  base: string;
  path: string;
  count: number;
  fields: string[];
  staleIds: string[];
  values: WorkflowValues;
  random: Record<string, boolean>;
  intents: Record<string, string>;
  direct: Record<string, boolean>;
  loras: ExtraLora[];
  images: string[];
  encoder: AssistEncoder | null;
  assistId?: string;
  assistFieldId?: string;
  createdAt?: number;
};

function readPendingRun(): WorkflowRunPlan | null {
  try {
    const raw = sessionStorage.getItem(PENDING_RUN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as WorkflowRunPlan;
    if (!parsed || typeof parsed.path !== 'string' || typeof parsed.base !== 'string') return null;
    if (!parsed.createdAt || Date.now() - parsed.createdAt > PENDING_RUN_TTL) {
      sessionStorage.removeItem(PENDING_RUN_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function savePendingRun(plan: WorkflowRunPlan | null) {
  try {
    if (!plan) sessionStorage.removeItem(PENDING_RUN_KEY);
    else sessionStorage.setItem(PENDING_RUN_KEY, JSON.stringify(plan));
  } catch {
    /* sessionStorage may be unavailable in restricted contexts */
  }
}

function waitForForegroundOnline(signal?: AbortSignal, maxMs = 30000): Promise<void> {
  if (signal?.aborted) return Promise.reject(new DOMException('cancelled', 'AbortError'));
  const ready = () =>
    (typeof navigator === 'undefined' || navigator.onLine !== false) &&
    (typeof document === 'undefined' || document.visibilityState === 'visible');
  if (ready()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      document.removeEventListener('visibilitychange', onCheck);
      window.removeEventListener('online', onCheck);
    };
    const onCheck = () => {
      if (ready()) {
        cleanup();
        resolve();
      }
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException('cancelled', 'AbortError'));
    };
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, maxMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    document.addEventListener('visibilitychange', onCheck);
    window.addEventListener('online', onCheck);
  });
}

function useStudioState() {
  // The text encoder the prompt helpers use; '' picks one automatically.
  const [textEncoder, setTextEncoder] = useDatabaseState<string>('cm-text-encoder', '');
  // The ComfyUI workflow chosen on the create screen and what was entered for each workflow.
  const [workflowPath, setWorkflowPath] = useDatabaseState<string>('cm-workflow-path', '');
  const [workflowInputs, setWorkflowInputs] = useDatabaseState<Record<string, WorkflowInputs>>(
    'cm-workflow-inputs',
    {},
  );
  // A saved result waiting to become the chosen workflow's input image.
  const [workflowImage, setWorkflowImage] = useState<{ base: string; value: string } | null>(null);
  const [familyAssignments, setFamilyAssignments] = useDatabaseState<FamilyAssignments>(
    'cm-asset-families',
    {},
  );
  // Which CivitAI example became each model's card preview, keyed by hash or path.
  // LoRA Manager keeps only the file, so this record is synced across devices.
  const [exampleDefaults, setExampleDefaults] = useDatabaseState<Record<string, string>>(
    'cm-example-defaults',
    {},
  );
  const [jobs, setJobs] = useDatabaseState<Job[]>('cm-jobs', [], {
    migrate: (list) =>
      list
        .filter((job) => !(job as Job & { preview?: boolean }).preview)
        // Workflow runs before 2026-12-04 recorded the model preset's values; their graph
        // tells which model really ran.
        .map((job) =>
          job.settings.workflowName && job.settings.workflow && !job.settings.workflowRun
            ? { ...job, settings: { ...job.settings, ...graphRecord(job.settings.workflow) } }
            : job,
        ),
  });
  const [connection, setConnection] = useDatabaseState(
    'cm-connection',
    { base: '/comfy' },
    { migrate: (c) => ({ base: c.base || '/comfy' }) },
  );
  const connectionRef = useRef(connection);
  connectionRef.current = connection;
  const [reconnectSeq, setReconnectSeq] = useState(0);
  const forceInfoRefresh = useRef(false);
  const reconnect = useCallback(() => {
    setReconnectSeq((s) => s + 1);
  }, []);
  const refreshModels = useCallback(() => {
    forceInfoRefresh.current = true;
    reconnect();
  }, [reconnect]);
  // The ComfyUI output folder is the history. null means it is not available
  // (a direct ComfyUI address) and local records are shown instead.
  const [gallery, setGallery] = useState<GalleryIndex | null>(null);
  // Bumped when a model or LoRA download lands so library screens reload.
  const [libraryRevision, setLibraryRevision] = useState(0);
  const [info, setInfo] = useState<ObjectInfo | null>(null);
  const infoRef = useRef(info);
  infoRef.current = info;
  const [connectionState, setConnectionState] = useState<'connecting' | 'connected' | 'error'>(
    'connecting',
  );
  const connectionStateRef = useRef(connectionState);
  connectionStateRef.current = connectionState;
  const [connectionError, setConnectionError] = useState('');
  const [notice, setNotice] = useState('');
  const [online, setOnline] = useState(navigator.onLine);
  const onlineRef = useRef(online);
  onlineRef.current = online;
  const [workflowWriting, setWorkflowWriting] = useState('');
  const [workflowRunning, setWorkflowRunning] = useState(false);
  const workflowAbortRef = useRef<AbortController | null>(null);
  const workflowResumedRef = useRef(false);
  const [socketState, setSocketState] = useState('폴링 대기');
  const isWsConnectedRef = useRef(false);
  const pendingHistoryRef = useRef(new Set<string>());
  const [livePreviewUrl, setLivePreviewUrl] = useState('');
  const activePreviewBlobRef = useRef<string | null>(null);
  const [notificationsEnabled, setNotificationsEnabled] = useDatabaseState(
    'cm-notifications',
    false,
  );
  const [power, setPower] = useDatabaseState<PowerPreferences>('cm-power', defaultPower);
  const powerRef = useRef(power);
  powerRef.current = power;
  const lastPreviewAt = useRef(0);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  const unreadBadgesRef = useRef<number>(0);
  const previousRunningJobsRef = useRef<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const submitLock = useRef(false);
  const [clientId] = useState(newId);
  const jobRef = useRef(jobs);
  jobRef.current = jobs;
  function notify(message: string) {
    setNotice(message);
  }
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(''), 5000);
    return () => clearTimeout(t);
  }, [notice]);
  useEffect(() => {
    const on = () => setOnline(navigator.onLine);
    window.addEventListener('online', on);
    window.addEventListener('offline', on);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', on);
    };
  }, []);
  // Returning to the window (including closing a file dialog) checks the server again.
  // A working connection to the same server stays usable meanwhile, so an upload or a
  // generate started right then is not refused as disconnected.
  useEffect(() => {
    let lastCheck = 0;
    const onResume = () => {
      const now = Date.now();
      if (document.visibilityState !== 'visible' || !navigator.onLine || now - lastCheck < 1000)
        return;
      lastCheck = now;
      reconnect();
    };
    window.addEventListener('focus', onResume);
    document.addEventListener('visibilitychange', onResume);
    return () => {
      window.removeEventListener('focus', onResume);
      document.removeEventListener('visibilitychange', onResume);
    };
  }, [reconnect]);
  const connectedBase = useRef<string | null>(null);
  useEffect(() => {
    if (connectedBase.current !== connection.base) {
      setInfo(null);
      setConnectionState('connecting');
      setConnectionError('');
    }
    const refresh = forceInfoRefresh.current;
    forceInfoRefresh.current = false;
    return startConnection(
      connection.base,
      {
        ready: (data) => {
          connectedBase.current = connection.base;
          setInfo(data);
          setConnectionState('connected');
          setConnectionError('');
        },
        error: (error) => {
          setConnectionState('error');
          setConnectionError(error.message);
        },
      },
      refresh,
    );
  }, [connection.base, online, reconnectSeq]);
  useEffect(() => {
    if (!online || connectionState !== 'error') return;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') {
        reconnect();
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [online, connectionState, reconnect]);
  function updateJob(id: string, patch: Partial<Job>) {
    setJobs((all) => {
      const next = all.map((j) => {
        if (j.id !== id) return j;
        if (Object.entries(patch).every(([key, value]) => Object.is(j[key as keyof Job], value)))
          return j;
        // A late poll response must not revive a completed or cancelled request.
        if (
          ['complete', 'error', 'cancelled'].includes(j.status) &&
          (!patch.status || ['queued', 'running'].includes(patch.status))
        )
          return j;
        const now = Date.now();
        const nextStartedAt =
          patch.status === 'running' && !j.startedAt ? now : (patch.startedAt ?? j.startedAt);
        const nextCompletedAt =
          patch.status === 'complete' && !j.completedAt
            ? now
            : (patch.completedAt ?? j.completedAt);
        return {
          ...j,
          ...patch,
          startedAt: nextStartedAt,
          completedAt: nextCompletedAt,
        };
      });
      return next.every((job, i) => job === all[i]) ? all : next;
    });
  }
  useEffect(() => {
    if (!online) return;
    let stopped = false,
      socket: WebSocket,
      timer: ReturnType<typeof setTimeout>,
      attempts = 0;
    async function fetchHistoryOnce({ id: promptId, base, video }: Job) {
      if (pendingHistoryRef.current.has(promptId)) return;
      pendingHistoryRef.current.add(promptId);
      try {
        const h = await request<Record<string, HistoryItem>>(
          base,
          `/history/${encodeURIComponent(promptId)}`,
        );
        const item = h[promptId];
        const patch = item && completedJobPatch(item, video);
        if (patch) updateJob(promptId, patch);
      } catch {
        /* Poll fallback will retry */
      } finally {
        pendingHistoryRef.current.delete(promptId);
      }
    }
    function open() {
      socket = new WebSocket(websocketUrl(connection.base, clientId));
      socket.binaryType = 'arraybuffer';
      socket.onopen = () => {
        attempts = 0;
        isWsConnectedRef.current = true;
        setSocketState('실시간 연결');
      };
      socket.onmessage = (event) => {
        if (event.data instanceof ArrayBuffer) {
          try {
            const network = (
              navigator as Navigator & {
                connection?: { saveData?: boolean; effectiveType?: string };
              }
            ).connection;
            const slow = Boolean(
              network?.saveData || /(^|-)2g$/.test(network?.effectiveType || ''),
            );
            const now = Date.now();
            if (
              now - lastPreviewAt.current <
              previewInterval(powerRef.current.saving, document.hidden, slow)
            )
              return;
            const parsed = parseBinaryPreview(event.data);
            if (parsed) {
              const onServer = (j: Job) => j.base === connection.base;
              const runningJob =
                jobRef.current.find((j) => onServer(j) && j.status === 'running') ||
                [...jobRef.current]
                  .reverse()
                  .find((j) => onServer(j) && ['queued', 'submitting'].includes(j.status));
              if (runningJob && !runningJob.video) {
                lastPreviewAt.current = now;
                const url = URL.createObjectURL(parsed.blob);
                const prevUrl = activePreviewBlobRef.current;
                if (prevUrl) setTimeout(() => URL.revokeObjectURL(prevUrl), 1000);
                activePreviewBlobRef.current = url;
                setLivePreviewUrl(url);
                updateJob(runningJob.id, { livePreview: url, status: 'running' });
              }
            }
          } catch {
            /* Binary decode error ignored */
          }
          return;
        }
        if (typeof event.data !== 'string') return;
        try {
          const { type, data } = JSON.parse(event.data);
          let j = data?.prompt_id
            ? jobRef.current.find((j) => j.id === data.prompt_id && j.base === connection.base)
            : undefined;

          // Some ComfyUI versions send executing { node: null } or status without prompt_id when done
          // An event that names another prompt belongs to another app on the same server.
          if (!j && data && !data.prompt_id && (data.node === null || type === 'executing')) {
            j = jobRef.current.find(
              (item) => item.status === 'running' && item.base === connection.base,
            );
          }

          if (!j || ['complete', 'error', 'cancelled'].includes(j.status)) return;
          if (type === 'progress')
            updateJob(j.id, {
              status: 'running',
              stage: 'sampling',
              progress: Math.min(99, Math.round((data.value / Math.max(1, data.max)) * 100)),
            });
          if (type === 'execution_start') {
            setLivePreviewUrl('');
            updateJob(j.id, { status: 'running', stage: 'preparing', livePreview: undefined });
          }
          if (type === 'executing' && data.node !== null) {
            const node = j.settings.workflow?.[String(data.node)]?.class_type || '';
            updateJob(j.id, {
              stage: /SaveImage|SaveVideo|CreateVideo|VAEDecode|ImageScale|ImageUpscale/i.test(node)
                ? 'saving'
                : /sampler/i.test(node)
                  ? 'sampling'
                  : 'preparing',
            });
          }
          if ((type === 'executing' && data.node === null) || type === 'executed') {
            void fetchHistoryOnce(j);
          }
          if (type === 'execution_error' || type === 'execution_interrupted')
            updateJob(j.id, {
              status: type === 'execution_interrupted' ? 'cancelled' : 'error',
              error: String(data.exception_message || '서버에서 생성이 중단되었습니다'),
            });
        } catch {
          /* Unrelated events have no state effect. */
        }
      };
      socket.onerror = () => socket.close();
      socket.onclose = () => {
        isWsConnectedRef.current = false;
        setSocketState('폴링으로 확인 중');
        if (!stopped) timer = setTimeout(open, Math.min(10000, 1000 * 2 ** attempts++));
      };
    }
    open();
    return () => {
      stopped = true;
      isWsConnectedRef.current = false;
      clearTimeout(timer);
      socket?.close();
    };
  }, [connection.base, clientId, online]);
  useEffect(() => {
    let stopped = false,
      polling = false,
      pollTimer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (polling || !navigator.onLine) return;
      polling = true;
      try {
        const queues = new Map<string, Queue>();
        for (const j of jobRef.current.filter((j) =>
          ['submitting', 'queued', 'running'].includes(j.status),
        )) {
          try {
            const h = await request<Record<string, HistoryItem>>(
              j.base,
              `/history/${encodeURIComponent(j.id)}`,
            );
            if (stopped) return;
            const item = h[j.id];
            if (item) {
              const patch = completedJobPatch(item, j.video);
              if (patch) updateJob(j.id, patch);
            } else {
              let q = queues.get(j.base);
              if (!q) {
                q = await request<Queue>(j.base, '/queue');
                queues.set(j.base, q);
              }
              if (stopped) return;
              if (q.queue_running.some((row) => row[1] === j.id))
                updateJob(j.id, { status: 'running', error: undefined });
              else if (q.queue_pending.some((row) => row[1] === j.id))
                updateJob(j.id, { status: 'queued', error: undefined });
              else if (Date.now() - j.createdAt > 60000)
                updateJob(j.id, {
                  status: 'error',
                  error:
                    '서버 큐와 기록에서 작업을 찾을 수 없습니다. 서버 상태를 확인하고 다시 생성해 주세요',
                });
            }
          } catch (e) {
            if (!stopped) updateJob(j.id, { error: (e as Error).message });
          }
        }
      } finally {
        polling = false;
      }
    }
    function schedulePoll() {
      if (stopped) return;
      const hasPendingJob = jobRef.current.some((j) =>
        ['submitting', 'queued', 'running'].includes(j.status),
      );
      const delay =
        document.hidden && powerRef.current.saving
          ? 30000
          : isWsConnectedRef.current
            ? 15000
            : hasPendingJob
              ? 2500
              : 10000;
      pollTimer = setTimeout(async () => {
        await poll();
        schedulePoll();
      }, delay);
    }
    void poll().then(() => schedulePoll());
    return () => {
      stopped = true;
      clearTimeout(pollTimer);
    };
  }, []);
  async function generate(input: Generation): Promise<boolean> {
    if (submitLock.current) return false;
    if (!onlineRef.current && !navigator.onLine) {
      notify('네트워크 연결 후 다시 생성해 주세요');
      return false;
    }
    if (connectionStateRef.current !== 'connected') {
      notify('연결 설정에서 서버를 확인해 주세요');
      return false;
    }
    if (!input.workflow) {
      notify('실행할 워크플로를 선택해 주세요');
      return false;
    }
    const snapshot = structuredClone(input);
    // A ComfyUI workflow that saves a video is tracked as a video job.
    const video = workflowMedia(snapshot.workflow!) === 'video';
    let workflow;
    try {
      workflow = parseWorkflow(snapshot.workflow);
      validateAgainstServer(workflow, infoRef.current!);
    } catch (e) {
      notify((e as Error).message);
      return false;
    }
    submitLock.current = true;
    setBusy(true);
    setLivePreviewUrl('');
    lastPreviewAt.current = 0;
    const tempId = newId();
    const base = connectionRef.current.base;
    const job: Job = {
      id: tempId,
      createdAt: Date.now(),
      settings: snapshot,
      base,
      status: 'submitting',
      progress: 0,
      images: [],
      requestToken: tempId,
      ...(video && { video: true }),
    };
    setJobs((all) => trimJobsPreservingFavorites([job, ...all], 500));
    try {
      const response = await submit(
        base,
        workflow,
        clientId,
        {
          comfymui: { ...snapshot, workflow: null },
          comfymui_request_id: tempId,
        },
        tempId,
        // A video is looked up by this id in the server history when its submission is uncertain.
        video ? tempId : undefined,
      );
      if (!response.prompt_id) throw new Error('서버의 작업 번호를 확인할 수 없습니다');
      updateJob(tempId, { id: response.prompt_id, status: 'queued' });
      return true;
    } catch (e) {
      const message = (e as Error).message;
      updateJob(tempId, {
        status: 'error',
        error: message + '\n서버 큐를 확인한 뒤 재시도해 주세요',
        submissionUncertain: !(e instanceof ApiError) || e.status === 0 || e.status >= 500,
      });
      notify(message);
      return false;
    } finally {
      submitLock.current = false;
      setBusy(false);
    }
  }

  function cancelWorkflowPrep() {
    workflowAbortRef.current?.abort();
  }

  // Runs prompt translation (if needed) and queues `plan.count` workflow executions.
  // Lives in StudioProvider + sessionStorage so switching mobile apps, navigating tabs,
  // or a mobile OS tab reload during prompt translation does not cancel the generation.
  async function runWorkflow(plan: WorkflowRunPlan, loadedDoc?: unknown) {
    if (workflowAbortRef.current) return;
    const currentInfo = infoRef.current;
    if (!currentInfo) return;
    const controller = new AbortController();
    workflowAbortRef.current = controller;
    setWorkflowRunning(true);
    let pending: WorkflowRunPlan = { ...plan, createdAt: plan.createdAt || Date.now() };
    savePendingRun(pending);
    try {
      const workflowDoc =
        loadedDoc ?? (await loadWorkflow(pending.base, pending.path, controller.signal));
      const values: WorkflowValues = { ...pending.values };
      let compiled = compileWorkflow(workflowDoc, currentInfo, values);
      const encoder = pending.encoder;
      if (pending.staleIds.length > 0 && encoder) {
        const remaining = [...pending.staleIds];
        while (remaining.length > 0) {
          const id = remaining[0];
          setWorkflowWriting(id);
          const context = promptContext(
            {
              ...compiled,
              graph: addImages(
                addLoras(compiled.graph, pending.loras),
                pending.images,
                pending.fields,
              ),
            },
            values,
          );
          const resumeId = pending.assistFieldId === id ? pending.assistId : undefined;
          const text = await writePrompt(
            pending.base,
            encoder,
            {
              mode: context.mode,
              idea: pending.intents[id] ?? '',
              video: context.video,
              reference: context.reference,
              ...(context.referenceCount && { referenceCount: context.referenceCount }),
              ...(context.model && { model: context.model, loras: context.loras }),
            },
            context.photo ? imageRef(context.photo) : undefined,
            controller.signal,
            {
              promptId: resumeId,
              onSubmitted: (assistId) => {
                pending = { ...pending, assistId, assistFieldId: id };
                savePendingRun(pending);
              },
            },
          );
          values[id] = text;
          remaining.shift();
          pending = {
            ...pending,
            values: { ...values },
            staleIds: [...remaining],
            assistId: undefined,
            assistFieldId: undefined,
          };
          savePendingRun(pending);
          setWorkflowInputs((all) => {
            const cur = all[pending.path] || emptyInputs;
            return {
              ...all,
              [pending.path]: {
                ...cur,
                values: { ...cur.values, [id]: text },
                converted: { ...cur.converted, [id]: pending.intents[id] ?? '' },
              },
            };
          });
          compiled = compileWorkflow(workflowDoc, currentInfo, values);
        }
        setWorkflowWriting('');
      }

      // If prompt translation finished while the mobile app was backgrounded or offline,
      // wait briefly for foreground/network if connection is not ready yet.
      if (!navigator.onLine || connectionStateRef.current !== 'connected') {
        await waitForForegroundOnline(controller.signal, 30000);
        if (connectionStateRef.current !== 'connected') reconnect();
      }

      const byId = new Map(compiled.sources.map((s) => [s.id, s]));
      const roles = new Map(compiled.sources.map((s) => [s.id, fieldRole(s, compiled.graph)]));
      const isKorean = (id: string) =>
        roles.get(id) === 'prompt' && Boolean(pending.encoder) && !pending.direct[id];
      const prompts = pending.fields.filter((id) => roles.get(id) === 'prompt' && byId.has(id));
      const prompt = prompts
        .map((id) => values[id] ?? byId.get(id)!.value)
        .find((value): value is string => typeof value === 'string' && Boolean(value.trim()));
      const intent = prompts
        .filter(isKorean)
        .map((id) => pending.intents[id] ?? '')
        .find((text) => text.trim());
      const intents = Object.fromEntries(
        prompts
          .filter(isKorean)
          .flatMap((id) => ((pending.intents[id] ?? '').trim() ? [[id, pending.intents[id]]] : [])),
      );
      for (let i = 0; i < pending.count; i++) {
        if (controller.signal.aborted) break;
        const overrides = runOverrides(
          compiled.sources,
          pending.fields,
          values,
          pending.random,
          randomSeed,
        );
        const { graph, sources } = compileWorkflow(workflowDoc, currentInfo, overrides);
        const seeds = runSeeds(sources, overrides);
        const hasHiddenRef = referenceLoadIds(graph).some(
          (loadId) => !pending.fields.includes(`${loadId}#image`),
        );
        const settings = workflowSettings(
          addImages(addLoras(graph, pending.loras), pending.images, pending.fields),
          pending.path,
          {
            values: Object.fromEntries(Object.entries(values).filter(([id]) => !(id in seeds))),
            seeds,
            ...(pending.loras.length > 0 && { loras: pending.loras }),
            ...(pending.images.length > 0 && { images: pending.images }),
            ...(hasHiddenRef && { fields: pending.fields }),
            ...(Object.keys(intents).length > 0 && { intents }),
          },
          prompt || '',
          intent,
        );
        let ok = await generate(settings);
        if (
          !ok &&
          !controller.signal.aborted &&
          (document.visibilityState === 'hidden' || !navigator.onLine)
        ) {
          // Mobile OS can drop a background fetch right when prompt writing finishes.
          // Wait until the user returns to the app and retry queuing once.
          await waitForForegroundOnline(controller.signal, 60000);
          ok = await generate(settings);
        }
        if (!ok) break;
      }
      savePendingRun(null);
    } catch (error) {
      savePendingRun(null);
      if ((error as Error).name !== 'AbortError') notify((error as Error).message);
    } finally {
      workflowAbortRef.current = null;
      setWorkflowWriting('');
      setWorkflowRunning(false);
    }
  }

  // Resumes an in-flight prompt-translation run if mobile OS discarded and reloaded the tab.
  useEffect(() => {
    if (workflowResumedRef.current || connectionState !== 'connected' || !info) return;
    const pending = readPendingRun();
    if (!pending) return;
    workflowResumedRef.current = true;
    if (pending.base !== connection.base) {
      savePendingRun(null);
      return;
    }
    notify('프롬프트 변환을 이어서 진행하고 있어요');
    void runWorkflow(pending);
  }, [connectionState, info, connection.base]);

  // Opens the workflow of a job. `all` restores everything it ran with, its seeds fixed, so
  // the same result comes again; `seed` keeps the current entries and fixes only the seeds.
  function openWorkflowRun(job: Job, restore: 'all' | 'seed' = 'all') {
    const name = job.settings.workflowName;
    if (!name) return false;
    const run = job.settings.workflowRun;
    setWorkflowPath(name);
    if (run) {
      const seeds = run.seeds || {};
      const fixed = Object.fromEntries(Object.keys(seeds).map((id) => [id, false]));
      setWorkflowInputs((all) => {
        const current = all[name] || emptyInputs;
        const pinned = {
          ...current,
          random: { ...current.random, ...fixed },
        };
        return {
          ...all,
          [name]:
            restore === 'seed'
              ? { ...pinned, values: { ...current.values, ...seeds } }
              : {
                  ...pinned,
                  values: { ...run.values, ...seeds },
                  loras: run.loras || [],
                  images: run.images || [],
                  // The prompts in the values were written from these requests.
                  intents: { ...current.intents, ...run.intents },
                  converted: { ...current.converted, ...run.intents },
                },
        };
      });
    }
    notify(
      !run
        ? '워크플로를 열었어요. 이 기록에는 입력한 값이 없어요'
        : restore === 'seed'
          ? 'Seed를 고정했어요'
          : '생성에 사용한 값으로 워크플로를 열었어요',
    );
    return true;
  }

  // Runs a job's workflow again with new seeds, or smaller sizes after running out of memory.
  // The workflow is compiled from its saved file, so a result from the history works too.
  async function rerunWorkflow(job: Job, change: 'variation' | 'smaller') {
    const name = job.settings.workflowName;
    const run = job.settings.workflowRun;
    if (!name || !run || !info) return false;
    try {
      const document = await loadWorkflow(connection.base, name);
      const saved = compileWorkflow(document, info, { ...run.values, ...run.seeds });
      const values = rerunValues(saved.sources, run, change, randomSeed);
      if (!values) {
        notify(
          change === 'smaller'
            ? '이 워크플로에는 줄일 수 있는 크기 입력이 없어요'
            : '이 워크플로에는 Seed 입력이 없어요',
        );
        return false;
      }
      const { graph, sources } = compileWorkflow(document, info, values);
      const seeds = runSeeds(sources, values);
      const next = {
        ...run,
        values: Object.fromEntries(Object.entries(values).filter(([id]) => !(id in seeds))),
        seeds,
      };
      return await generate(
        workflowSettings(
          addImages(addLoras(graph, run.loras || []), run.images || [], run.fields),
          name,
          next,
          job.settings.positive,
          job.settings.originalIntent,
        ),
      );
    } catch (error) {
      notify((error as Error).message);
      return false;
    }
  }

  // Puts a saved image into the chosen workflow's input image (see WorkflowRunner).
  function sendImageToWorkflow(job: Job) {
    const image = job.images[0];
    if (!image || job.video) return false;
    setWorkflowImage({ base: job.base, value: imageValue(image) });
    if (!workflowPath) notify('워크플로를 고르면 이 이미지를 입력으로 넣어요');
    return true;
  }

  // Adds a LoRA after the chosen workflow's own LoRA, or updates its strength.
  function addWorkflowLora(name: string, strength: number) {
    const path = workflowPath;
    if (!path) {
      notify('만들기에서 LoRA 노드가 있는 워크플로를 먼저 선택해 주세요');
      return false;
    }
    setWorkflowInputs((all) => {
      const current = all[path] || emptyInputs;
      const loras = current.loras || [];
      return {
        ...all,
        [path]: {
          ...current,
          loras: loras.some((l) => l.name === name)
            ? loras.map((l) => (l.name === name ? { ...l, strength } : l))
            : [...loras, { name, strength }],
        },
      };
    });
    notify(`${name.split(/[\\/]/).pop()} LoRA를 강도 ${strength}로 워크플로에 추가했어요`);
    return true;
  }

  function removeFromQueue(id: string) {
    const target = jobRef.current.find((j) => j.id === id);
    if (target) {
      void cancel(target);
    }
  }

  async function clearQueue() {
    const pendingJobs = jobRef.current.filter((j) => j.status === 'queued');
    if (pendingJobs.length === 0) {
      notify('대기 중인 작업이 없어요');
      return;
    }
    // Jobs may wait on more than one server address.
    for (const base of new Set(pendingJobs.map((j) => j.base))) {
      try {
        await request(base, '/queue', {
          method: 'POST',
          body: JSON.stringify({
            delete: pendingJobs.filter((j) => j.base === base).map((j) => j.id),
          }),
        });
      } catch (e) {
        notify((e as Error).message);
        return;
      }
    }

    setJobs((all) =>
      all.map((j) => (pendingJobs.some((p) => p.id === j.id) ? { ...j, status: 'cancelled' } : j)),
    );
    notify(`대기열의 ${pendingJobs.length}개 작업을 모두 취소했어요`);
  }

  async function checkSubmission(job: Job): Promise<boolean> {
    if (!job.submissionUncertain) return false;
    try {
      const queue = await request<Queue>(job.base, '/queue');
      const match = [...queue.queue_running, ...queue.queue_pending].find((row) => {
        const extra = row[3] as { comfymui_request_id?: string } | undefined;
        return extra?.comfymui_request_id === (job.requestToken || job.id);
      });
      if (match) {
        // Replace the uncertain record in place; normal terminal-state guards do not apply.
        setJobs((all) =>
          all.map((j) =>
            j.id === job.id
              ? {
                  ...j,
                  id: match[1],
                  status: queue.queue_running.some((r) => r[1] === match[1]) ? 'running' : 'queued',
                  submissionUncertain: false,
                  error: undefined,
                }
              : j,
          ),
        );
        notify('서버에서 기존 요청을 찾았어요. 새 요청 없이 추적을 이어가요');
        return true;
      }
      if (job.video) {
        const history = await request<Record<string, HistoryItem>>(
          job.base,
          `/history/${encodeURIComponent(job.id)}`,
        );
        const item = history[job.id];
        const patch = item && completedJobPatch(item, true);
        if (patch) {
          updateJob(job.id, { ...patch, submissionUncertain: false });
          notify('서버에서 기존 영상 작업을 찾았어요');
          return true;
        }
      } else if (job.base === GALLERY_BASE) {
        const index = await fetchGallery(true);
        if (index?.available) {
          setGallery(index);
          const files = index.files.filter(
            (file) => file.requestToken === (job.requestToken || job.id),
          );
          if (files.length) {
            setJobs((all) =>
              all.map((j) =>
                j.id === job.id
                  ? {
                      ...j,
                      status: 'complete',
                      submissionUncertain: false,
                      error: undefined,
                      progress: 100,
                      completedAt: Math.max(...files.map((file) => file.mtime)),
                      images: files.map((file) => ({
                        filename: file.filename,
                        subfolder: file.subfolder,
                        type: file.type,
                        v: file.mtime,
                      })),
                    }
                  : j,
              ),
            );
            notify('이미 저장된 결과를 찾았어요. 새 요청 없이 결과를 복원했어요');
            return true;
          }
        }
      }
      notify('대기열에서 요청을 찾지 못했어요. 이미 완료됐을 수 있으니 기록을 확인해 주세요');
      return false;
    } catch (error) {
      notify((error as Error).message);
      throw error;
    }
  }

  async function shareImage(job: Job) {
    if (!job.images[0]) return;
    const url = imageUrl(job.base, job.images[0]);
    try {
      const res = await fetch(url);
      const blob = await res.blob();
      const filename = job.images[0].filename || 'image.png';
      const file = new File([blob], filename, { type: blob.type || 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: 'ComfyMUI 생성 이미지',
          text: job.settings.positive,
        });
        return;
      }
    } catch (e: any) {
      if (e.name === 'AbortError') return;
    }
    const a = document.createElement('a');
    a.href = url;
    a.download = job.images[0].filename || 'image.png';
    a.target = '_blank';
    a.click();
  }

  // Keeps the measured size when it differs from what the job knew, e.g. a workflow job.
  function recordJobSize(id: string, width: number, height: number) {
    setJobs((all) => {
      const job = all.find((j) => j.id === id);
      const known = job && jobSize(job);
      if (!job || (known?.width === width && known.height === height)) return all;
      return all.map((j) => (j.id === id ? { ...j, size: { width, height } } : j));
    });
  }

  function toggleFavorite(id: string) {
    setJobs((all) =>
      all.map((j) => {
        if (j.id !== id) return j;
        const nextFav = !j.favorite;
        notify(nextFav ? '즐겨찾기에 등록했어요' : '즐겨찾기에서 해제했어요');
        return { ...j, favorite: nextFav };
      }),
    );
  }

  const { downloads, startDownload, cancelDownload } = useDownloadTracker({
    notify,
    onFinished: (_download, outcome) => {
      if (outcome === 'completed' || outcome === 'unknown') {
        refreshModels();
        setLibraryRevision((n) => n + 1);
      }
    },
  });

  // A listing requested before a delete may still contain the deleted files.
  const galleryDeletes = useRef(0);
  async function refreshGallery(force = false) {
    const deletes = galleryDeletes.current;
    const next = await fetchGallery(force);
    if (deletes !== galleryDeletes.current) return refreshGallery(force);
    if (next) setGallery(next.available ? next : null);
  }

  // Gallery items are files: deleting one deletes the file. Local records (direct
  // connections, failed jobs) are only removed from this device.
  async function deleteJobs(ids: string[]): Promise<boolean> {
    if (ids.length === 0) return true;
    const fileIds = new Set(ids.filter((id) => id.startsWith('file:')));
    const localIds = new Set(ids.filter((id) => !id.startsWith('file:')));
    let failed = 0;
    let deletedFiles = 0;
    if (fileIds.size > 0) {
      const files = (gallery?.files || []).filter((f) => fileIds.has(galleryJob(f, '').id));
      try {
        const result = await deleteOutputFiles(
          files.map((f) => ({ filename: f.filename, subfolder: f.subfolder, type: 'output' })),
        );
        failed = result.failed.length;
        const removed = new Set([...result.deleted, ...result.missing]);
        deletedFiles = result.deleted.length;
        galleryDeletes.current++;
        setGallery((prev) =>
          prev ? { ...prev, files: prev.files.filter((f) => !removed.has(galleryKey(f))) } : prev,
        );
        // Forget local records of those files so the create screen stops showing them.
        setJobs((all) =>
          all.filter(
            (j) =>
              j.base !== GALLERY_BASE ||
              ![...j.images, ...(j.videos || [])].some((file) => removed.has(outputKey(file))),
          ),
        );
      } catch (e) {
        notify((e as Error).message);
        return false;
      }
    }
    if (localIds.size > 0) {
      // History lists a batch image by image; removing one keeps the rest of the record.
      const images = new Map<string, Set<string>>();
      for (const id of localIds) {
        const part = batchImageId(id);
        if (part) images.set(part.jobId, (images.get(part.jobId) || new Set()).add(part.image));
      }
      setJobs((all) =>
        all.flatMap((j) => {
          if (localIds.has(j.id)) return [];
          const drop = images.get(j.id);
          if (!drop) return [j];
          const rest = j.images.filter((image) => !drop.has(outputKey(image)));
          return rest.length ? [{ ...j, images: rest }] : [];
        }),
      );
    }
    const done = ids.length - failed;
    notify(
      failed > 0
        ? `${done}개를 삭제했어요\n${failed}개 파일은 지우지 못했어요`
        : deletedFiles > 0
          ? `파일 ${done}개를 삭제했어요`
          : `${done}개 기록을 삭제했어요`,
    );
    return failed === 0;
  }
  async function cancel(j: Job) {
    try {
      if (!(await cancelPrompt(j.base, j.id))) {
        notify('작업 상태가 변경되었습니다. 잠시 후 기록을 확인해 주세요');
        return;
      }
      updateJob(j.id, { status: 'cancelled', error: undefined });
      notify(
        j.status === 'running' ? '진행 중인 생성을 취소했어요' : '대기 중인 요청을 취소했어요',
      );
    } catch (e) {
      notify((e as Error).message);
    }
  }
  const hasActiveJob =
    workflowRunning || jobs.some((j) => ['submitting', 'queued', 'running'].includes(j.status));
  const isRunning =
    workflowRunning || jobs.some((j) => ['submitting', 'running'].includes(j.status));
  // Server jobs continue without keeping an audio pipeline or phone screen awake.
  useEffect(() => {
    if (hasActiveJob && power.backgroundAudio && !power.saving) {
      backgroundKeepAlive.start();
    } else {
      backgroundKeepAlive.stop();
    }

    let disposed = false;
    if (isRunning && power.keepScreen && !power.saving) {
      if ('wakeLock' in navigator && !wakeLockRef.current) {
        navigator.wakeLock
          .request('screen')
          .then((wl) => {
            if (disposed) {
              void wl.release();
              return;
            }
            wakeLockRef.current = wl;
            wl.addEventListener('release', () => {
              wakeLockRef.current = null;
            });
          })
          .catch(() => {});
      }
    } else {
      if (wakeLockRef.current) {
        wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
      if (!isRunning && activePreviewBlobRef.current) {
        URL.revokeObjectURL(activePreviewBlobRef.current);
        activePreviewBlobRef.current = null;
        setLivePreviewUrl('');
      }
    }

    return () => {
      disposed = true;
    };
  }, [hasActiveJob, isRunning, power]);
  useEffect(
    () => () => {
      backgroundKeepAlive.stop();
      void wakeLockRef.current?.release();
      if (activePreviewBlobRef.current) URL.revokeObjectURL(activePreviewBlobRef.current);
    },
    [],
  );

  useEffect(() => {
    for (const j of jobs) {
      if (previousRunningJobsRef.current.has(j.id) && j.status === 'complete') {
        if (document.visibilityState === 'hidden') {
          if (
            notificationsEnabled &&
            'Notification' in window &&
            Notification.permission === 'granted'
          ) {
            void showNotification('ComfyMUI 생성 완료', {
              body: j.text
                ? `${j.text.slice(0, 50)} 프롬프트 추출이 끝났습니다`
                : `${j.settings.positive.slice(0, 50) || (j.video ? '새 영상' : '새 이미지')} 생성이 끝났습니다`,
              icon: '/icon-192.png',
              tag: j.id,
            });
          }
          if (notificationsEnabled && 'vibrate' in navigator) {
            try {
              navigator.vibrate([200, 100, 200]);
            } catch {}
          }
          unreadBadgesRef.current++;
          if ('setAppBadge' in navigator) {
            navigator.setAppBadge(unreadBadgesRef.current).catch(() => {});
          }
        }
      }
    }

    previousRunningJobsRef.current = new Set(
      jobs.filter((j) => ['submitting', 'queued', 'running'].includes(j.status)).map((j) => j.id),
    );
  }, [jobs, notificationsEnabled]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        const running = jobRef.current.some((j) => ['submitting', 'running'].includes(j.status));
        if (
          running &&
          powerRef.current.keepScreen &&
          !powerRef.current.saving &&
          'wakeLock' in navigator &&
          !wakeLockRef.current
        ) {
          navigator.wakeLock
            .request('screen')
            .then((wl) => {
              if (!powerRef.current.keepScreen || powerRef.current.saving) {
                void wl.release();
                return;
              }
              wakeLockRef.current = wl;
            })
            .catch(() => {});
        }
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  const completedJobCount = jobs.filter((j) => j.status === 'complete').length;
  useEffect(() => {
    void refreshGallery(true);
  }, [connection.base, completedJobCount]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refreshGallery();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);

  async function toggleNotifications(enable?: boolean) {
    const next = enable !== undefined ? enable : !notificationsEnabled;
    if (next) {
      if (!('Notification' in window)) {
        notify('이 브라우저는 알림을 지원하지 않아요');
        return;
      }
      try {
        const perm = await Notification.requestPermission();
        if (perm === 'granted') {
          setNotificationsEnabled(true);
          notify('생성 완료 알림을 켰어요');
        } else {
          setNotificationsEnabled(false);
          notify('브라우저 알림 권한이 허용되지 않았어요');
        }
      } catch {
        setNotificationsEnabled(false);
      }
    } else {
      setNotificationsEnabled(false);
      notify('완료 알림을 껐어요');
    }
  }

  function clearBadge() {
    unreadBadgesRef.current = 0;
    if ('clearAppBadge' in navigator) {
      navigator.clearAppBadge().catch(() => {});
    }
  }

  function connect(base: string) {
    const normalized = normalizeBase(base);
    setConnection({ base: normalized });
    reconnect();
  }
  const runningJob = jobs.find((j) => ['submitting', 'running'].includes(j.status));
  const queuedJob = jobs
    .filter((j) => j.status === 'queued')
    .sort((a, b) => a.createdAt - b.createdAt)[0];
  const active = runningJob || queuedJob || null;
  const serverQueue = jobs.filter((j) => j.status === 'queued');
  return {
    textEncoder,
    setTextEncoder,
    workflowPath,
    setWorkflowPath,
    workflowInputs,
    setWorkflowInputs,
    workflowImage,
    setWorkflowImage,
    exampleDefaults,
    setExampleDefaults,
    jobs,
    setJobs,
    connection,
    connectionState,
    connectionError,
    info,
    familyAssignments,
    setFamilyAssignments,
    reconnect,
    refreshModels,
    connect,
    notice,
    notify,
    online,
    socketState,
    generate,
    runWorkflow,
    cancelWorkflowPrep,
    workflowWriting,
    workflowRunning,
    openWorkflowRun,
    rerunWorkflow,
    sendImageToWorkflow,
    addWorkflowLora,
    checkSubmission,
    busy,
    active,
    cancel,
    serverQueue,
    removeFromQueue,
    clearQueue,
    shareImage,
    toggleFavorite,
    recordJobSize,
    deleteJobs,
    gallery,
    refreshGallery,
    galleryJob,
    isGalleryJob,
    downloads,
    startDownload,
    cancelDownload,
    libraryRevision,
    livePreviewUrl,
    notificationsEnabled,
    power,
    setPower,
    toggleNotifications,
    clearBadge,
  };
}
type Studio = ReturnType<typeof useStudioState>;
type StudioStore = { get: () => Studio; subscribe: (listener: () => void) => () => void };
const Context = createContext<StudioStore | null>(null);
export function StudioProvider({ children }: { children: ReactNode }) {
  const state = useStudioState();
  const live = useRef(state);
  live.current = state;
  const store = useRef<{
    snapshot: Studio;
    listeners: Set<() => void>;
    actions: Partial<Studio>;
    api: StudioStore;
  } | null>(null);
  if (!store.current) {
    const actions = Object.fromEntries(
      Object.entries(state)
        .filter(([, value]) => typeof value === 'function')
        .map(([key]) => [
          key,
          (...args: unknown[]) => (live.current[key as keyof Studio] as Function)(...args),
        ]),
    ) as Partial<Studio>;
    const listeners = new Set<() => void>();
    const entry = {
      snapshot: { ...state, ...actions },
      listeners,
      actions,
      api: null as unknown as StudioStore,
    };
    entry.api = {
      get: () => entry.snapshot,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
    store.current = entry;
  }
  useLayoutEffect(() => {
    store.current!.snapshot = { ...state, ...store.current!.actions };
    store.current!.listeners.forEach((listener) => listener());
  });
  return <Context.Provider value={store.current.api}>{children}</Context.Provider>;
}
function sameSelection<T>(a: T, b: T) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) =>
      Object.is((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    )
  );
}
export function useStudioSelector<T>(selector: (state: Studio) => T): T {
  const store = useContext(Context)!;
  const cached = useRef<{ value: T } | null>(null);
  return useSyncExternalStore(store.subscribe, () => {
    const next = selector(store.get());
    if (!cached.current || !sameSelection(cached.current.value, next))
      cached.current = { value: next };
    return cached.current.value;
  });
}
export function useStudio() {
  return useStudioSelector((state) => state);
}
