import type { QualityTier } from '../rendering/quality';
import type { WebGPUDeviceLossReport } from '../rendering/render-pipeline';
import type { RenderProfileSnapshot } from '../rendering/render-stage-profiler';
import type { PlayerWaterMode } from '../gameplay/player/locomotion-fsm';

export interface LiveDebugWaterSnapshot {
  oceanEnabled: boolean;
  seaLevelM: number;
  waterBodyCount: number;
  activeWaterPatches: number;
  playerSubmergedDepthM: number;
  playerWaterFlowSpeedMps: number;
  playerWaterMode: PlayerWaterMode;
  activeRippleImpulses: number;
}

export type StandardDebugCommandType =
  | 'setQuality'
  | 'setTimeOfDay'
  | 'setCloudProfile'
  | 'toggleEditor'
  | 'togglePlayMode'
  | 'captureScreenshot'
  | 'resetEncounter';

export type DebugCommandType = StandardDebugCommandType | (string & {});

export interface SetTimeOfDayPayload {
  normalizedTime?: number | undefined;
  anchor?: string | undefined;
  durationSeconds?: number | undefined;
}

export interface SetCloudProfilePayload {
  profile: string;
  durationSeconds?: number | undefined;
}

export interface LiveDebugSnapshot {
  fps: number;
  frameMs: number;
  quality: QualityTier;
  tod: {
    normalizedTime: number;
    activeAnchor: string | null;
    sunElevationDeg: number;
    horizonVisibility?: number;
  };
  clouds: {
    preset: string;
    coverage: number;
    ready: boolean;
  };
  cdlod: {
    terrainReady: boolean;
    activePatches: number;
    coverageHoles: number;
    maxNeighborDelta: number;
    buildTimeMs?: number | null;
  };
  grass: Record<string, unknown>;
  trees: Record<string, unknown>;
  player: Record<string, unknown>;
  enemies: ReadonlyArray<Record<string, unknown>>;
  encounter: {
    phase: string;
    physicsReady?: boolean;
    activeTreeColliders?: number;
    activeProjectiles?: number;
  };
  water: LiveDebugWaterSnapshot;
  renderProfile?: RenderProfileSnapshot | undefined;
  deviceLost?: WebGPUDeviceLossReport | null | undefined;
  editorMode: {
    editorOpen: boolean;
    playMode: boolean;
  };
  [key: string]: unknown;
}

export interface QueuedDebugCommand {
  id: number;
  type: DebugCommandType;
  payload?: unknown;
  createdAt: number;
}

export type DebugCommandHandler = (payload: unknown) => unknown;

export interface ScreenshotUploadResult {
  ok: boolean;
  bytes?: number | undefined;
  width?: number | undefined;
  height?: number | undefined;
  capturedAt?: number | undefined;
  error?: string | undefined;
}

export interface LiveDebugHooks {
  enabled?: boolean | undefined;
  baseUrl?: string | undefined;
  snapshotIntervalMs?: number | undefined;
  pollIntervalMs?: number | undefined;
  commandLongPoll?: boolean | undefined;
  longPollTimeoutMs?: number | undefined;
  fetchImpl?: typeof fetch | undefined;
  canvas?: HTMLCanvasElement | (() => HTMLCanvasElement | null) | null | undefined;
  captureCanvasDataUrl?: (() => string | null | Promise<string | null>) | undefined;
  onBeforeScreenshot?: (() => void | Promise<void>) | undefined;
  getSnapshot: () => Partial<LiveDebugSnapshot> | Record<string, unknown> | null;
  setQuality?: ((tier: QualityTier) => unknown) | undefined;
  setTimeOfDay?: ((payload: SetTimeOfDayPayload) => unknown) | undefined;
  setCloudProfile?: ((payload: SetCloudProfilePayload) => unknown) | undefined;
  toggleEditor?: ((open?: boolean) => unknown) | undefined;
  togglePlayMode?: ((playing?: boolean) => unknown) | undefined;
  resetEncounter?: (() => unknown) | undefined;
  handlers?: Record<string, DebugCommandHandler> | undefined;
}

export interface LiveDebugBridge {
  readonly enabled: boolean;
  isRunning: () => boolean;
  start: () => void;
  stop: () => void;
  pushSnapshotNow: () => Promise<boolean>;
  captureAndUploadScreenshot: () => Promise<ScreenshotUploadResult>;
  registerHandler: (type: string, handler: DebugCommandHandler) => void;
}

const VALID_QUALITY_TIERS = new Set<QualityTier>(['low', 'balanced', 'high']);

function parseQualityTier(payload: unknown): QualityTier {
  const candidate =
    typeof payload === 'string'
      ? payload
      : payload && typeof payload === 'object'
        ? ((payload as { tier?: unknown; quality?: unknown }).tier ??
          (payload as { quality?: unknown }).quality)
        : undefined;
  if (typeof candidate === 'string' && VALID_QUALITY_TIERS.has(candidate as QualityTier)) {
    return candidate as QualityTier;
  }
  throw new Error(`Invalid quality tier: ${String(candidate)}`);
}

function parseTimeOfDayPayload(payload: unknown): SetTimeOfDayPayload {
  if (typeof payload === 'number' && Number.isFinite(payload)) {
    return { normalizedTime: payload };
  }
  if (typeof payload === 'string' && payload.length > 0) {
    return { anchor: payload };
  }
  if (payload && typeof payload === 'object') {
    const obj = payload as {
      normalizedTime?: unknown;
      anchor?: unknown;
      durationSeconds?: unknown;
    };
    const out: SetTimeOfDayPayload = {};
    if (typeof obj.normalizedTime === 'number' && Number.isFinite(obj.normalizedTime)) {
      out.normalizedTime = obj.normalizedTime;
    }
    if (typeof obj.anchor === 'string' && obj.anchor.length > 0) {
      out.anchor = obj.anchor;
    }
    if (typeof obj.durationSeconds === 'number' && Number.isFinite(obj.durationSeconds)) {
      out.durationSeconds = obj.durationSeconds;
    }
    if (out.normalizedTime !== undefined || out.anchor !== undefined) return out;
  }
  throw new Error('setTimeOfDay requires normalizedTime or anchor');
}

function parseCloudProfilePayload(payload: unknown): SetCloudProfilePayload {
  if (typeof payload === 'string' && payload.length > 0) {
    return { profile: payload };
  }
  if (payload && typeof payload === 'object') {
    const obj = payload as { profile?: unknown; name?: unknown; durationSeconds?: unknown };
    const profile =
      typeof obj.profile === 'string' ? obj.profile : typeof obj.name === 'string' ? obj.name : '';
    if (profile.length > 0) {
      return {
        profile,
        durationSeconds:
          typeof obj.durationSeconds === 'number' && Number.isFinite(obj.durationSeconds)
            ? obj.durationSeconds
            : undefined,
      };
    }
  }
  throw new Error('setCloudProfile requires non-empty profile name');
}

function parseOptionalBoolean(payload: unknown, key: string): boolean | undefined {
  if (typeof payload === 'boolean') return payload;
  if (payload && typeof payload === 'object') {
    const val = (payload as Record<string, unknown>)[key];
    if (typeof val === 'boolean') return val;
  }
  return undefined;
}

export function createLiveDebugBridge(hooks: LiveDebugHooks): LiveDebugBridge {
  const enabled = hooks.enabled ?? import.meta.env.DEV;
  const baseUrl = (hooks.baseUrl ?? '').replace(/\/+$/, '');
  const snapshotIntervalMs = Math.max(100, hooks.snapshotIntervalMs ?? 500);
  const pollIntervalMs = Math.max(50, hooks.pollIntervalMs ?? 250);
  const commandLongPoll = hooks.commandLongPoll ?? false;
  const longPollTimeoutMs = Math.max(500, hooks.longPollTimeoutMs ?? 15000);
  const fetchFn: typeof fetch = hooks.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));

  const customHandlers = new Map<string, DebugCommandHandler>(Object.entries(hooks.handlers ?? {}));

  let running = false;
  let snapshotTimer: ReturnType<typeof setInterval> | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let abortController: AbortController | null = null;
  let snapshotInFlight = false;
  let pollInFlight = false;

  const url = (path: string): string => `${baseUrl}${path}`;

  const postJson = async (path: string, body: unknown, signal?: AbortSignal): Promise<Response> =>
    fetchFn(url(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal ?? null,
    });

  const pushSnapshotNow = async (): Promise<boolean> => {
    if (!enabled) return false;
    const snap = hooks.getSnapshot();
    if (!snap) return false;
    snapshotInFlight = true;
    try {
      const res = await postJson(
        '/__debug/snapshot',
        { ...snap, timestampMs: Date.now() },
        abortController?.signal,
      );
      return res.ok;
    } catch {
      return false;
    } finally {
      snapshotInFlight = false;
    }
  };

  const resolveCanvas = (): HTMLCanvasElement | null => {
    if (!hooks.canvas) return null;
    return typeof hooks.canvas === 'function' ? hooks.canvas() : hooks.canvas;
  };

  const captureAndUploadScreenshot = async (): Promise<ScreenshotUploadResult> => {
    if (!enabled) {
      return { ok: false, error: 'Live debug bridge is disabled outside dev mode' };
    }
    try {
      await hooks.onBeforeScreenshot?.();
      const canvas = resolveCanvas();
      const dataUrl = hooks.captureCanvasDataUrl
        ? await hooks.captureCanvasDataUrl()
        : (canvas?.toDataURL('image/png') ?? null);
      if (!dataUrl || typeof dataUrl !== 'string') {
        return { ok: false, error: 'No canvas or PNG dataUrl available for screenshot' };
      }
      const res = await postJson(
        '/__debug/screenshot',
        {
          dataUrl,
          width: canvas?.width,
          height: canvas?.height,
        },
        abortController?.signal,
      );
      const parsed = (await res.json().catch(() => ({}))) as ScreenshotUploadResult;
      if (!res.ok) {
        return { ok: false, error: parsed.error ?? `HTTP ${res.status}` };
      }
      return {
        ok: true,
        bytes: parsed.bytes,
        width: parsed.width,
        height: parsed.height,
        capturedAt: parsed.capturedAt,
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };

  const dispatchCommand = async (cmd: QueuedDebugCommand): Promise<unknown> => {
    const custom = customHandlers.get(cmd.type);
    if (custom) return await custom(cmd.payload);

    switch (cmd.type) {
      case 'setQuality': {
        if (!hooks.setQuality) throw new Error('setQuality handler not registered');
        const tier = parseQualityTier(cmd.payload);
        return await hooks.setQuality(tier);
      }
      case 'setTimeOfDay': {
        if (!hooks.setTimeOfDay) throw new Error('setTimeOfDay handler not registered');
        return await hooks.setTimeOfDay(parseTimeOfDayPayload(cmd.payload));
      }
      case 'setCloudProfile': {
        if (!hooks.setCloudProfile) throw new Error('setCloudProfile handler not registered');
        return await hooks.setCloudProfile(parseCloudProfilePayload(cmd.payload));
      }
      case 'toggleEditor': {
        if (!hooks.toggleEditor) throw new Error('toggleEditor handler not registered');
        return await hooks.toggleEditor(parseOptionalBoolean(cmd.payload, 'open'));
      }
      case 'togglePlayMode': {
        if (!hooks.togglePlayMode) throw new Error('togglePlayMode handler not registered');
        return await hooks.togglePlayMode(parseOptionalBoolean(cmd.payload, 'playing'));
      }
      case 'captureScreenshot': {
        const res = await captureAndUploadScreenshot();
        if (!res.ok) throw new Error(res.error ?? 'captureScreenshot failed');
        return res;
      }
      case 'resetEncounter': {
        if (!hooks.resetEncounter) throw new Error('resetEncounter handler not registered');
        return await hooks.resetEncounter();
      }
      default:
        throw new Error(`Unknown debug command: ${cmd.type}`);
    }
  };

  const reportCommandResult = async (
    cmd: QueuedDebugCommand,
    ok: boolean,
    result: unknown,
    error?: string,
  ): Promise<void> => {
    await postJson(
      '/__debug/command-result',
      {
        id: cmd.id,
        type: cmd.type,
        ok,
        result,
        error,
        completedAt: Date.now(),
      },
      abortController?.signal,
    ).catch(() => null);
  };

  const pollCommandsOnce = async (): Promise<void> => {
    if (!running || !enabled || pollInFlight) return;
    pollInFlight = true;
    try {
      const endpoint = commandLongPoll
        ? `/__debug/commands?wait=true&timeoutMs=${longPollTimeoutMs}`
        : '/__debug/commands';
      const res = await fetchFn(url(endpoint), {
        method: 'GET',
        signal: abortController?.signal ?? null,
      }).catch(() => null);
      if (res?.ok) {
        const parsedPayload = (await res.json().catch(() => null)) as {
          commands?: QueuedDebugCommand[];
        } | null;
        const commands = Array.isArray(parsedPayload?.commands) ? parsedPayload.commands : [];
        for (const cmd of commands) {
          if (!running) break;
          try {
            const result = await dispatchCommand(cmd);
            await reportCommandResult(cmd, true, result);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            await reportCommandResult(cmd, false, undefined, msg);
          }
        }
      }
    } finally {
      pollInFlight = false;
      if (running) scheduleNextPoll();
    }
  };

  const scheduleNextPoll = (): void => {
    if (!running) return;
    if (pollTimer !== null) clearTimeout(pollTimer);
    const delay = commandLongPoll ? 0 : pollIntervalMs;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      void pollCommandsOnce();
    }, delay);
  };

  const start = (): void => {
    if (!enabled || running) return;
    running = true;
    abortController = new AbortController();
    void pushSnapshotNow();
    snapshotTimer = setInterval(() => {
      if (!snapshotInFlight) void pushSnapshotNow();
    }, snapshotIntervalMs);
    void pollCommandsOnce();
  };

  const stop = (): void => {
    if (!running) return;
    running = false;
    if (snapshotTimer !== null) {
      clearInterval(snapshotTimer);
      snapshotTimer = null;
    }
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    abortController?.abort();
    abortController = null;
  };

  return {
    enabled,
    isRunning: () => running,
    start,
    stop,
    pushSnapshotNow,
    captureAndUploadScreenshot,
    registerHandler: (type, handler) => {
      customHandlers.set(type, handler);
    },
  };
}
