import type { IncomingMessage } from 'node:http';
import { AUTHORED_DOMAINS, handleAuthoringEndpoint } from './authoring-endpoints.ts';
import {
  DEFAULT_COMMANDS_WAIT_MS,
  DEFAULT_WAIT_MS,
  parseWaitTimeoutMs,
  readJsonOr400,
  readRawBody,
  resolveSafeSubpath,
  sendError,
  sendJson,
  sendRawJson,
  waitWithTimeout,
  type HttpResponseWriter,
} from './http-helpers.ts';

export {
  AUTHORED_DOMAINS,
  handleAuthoringEndpoint,
  resolveSafeSubpath,
  sendJson,
  sendRawJson,
  type HttpResponseWriter,
};

const MAX_COMMAND_QUEUE = 128;
const MAX_COMMAND_RESULTS = 256;

export interface DebugCommand {
  id: number;
  type: string;
  payload?: unknown;
  createdAt: number;
}

export interface DebugCommandResult {
  id: number;
  type?: string | undefined;
  ok: boolean;
  result?: unknown;
  error?: string | undefined;
  completedAt: number;
}

export interface ScreenshotMetadata {
  width?: number | undefined;
  height?: number | undefined;
  capturedAt: number;
}

export interface DebugState {
  mode: string;
  startedAt: number;
  lastSnapshot: unknown;
  lastSnapshotAt: number | null;
  lastScreenshotPng: Buffer | null;
  lastScreenshotMeta: ScreenshotMetadata | null;
  commandQueue: DebugCommand[];
  commandResults: Map<number, DebugCommandResult>;
  commandWaiters: Set<() => void>;
  resultWaiters: Map<number, Set<(result: DebugCommandResult) => void>>;
  nextCommandId: number;
  tmpCounter: number;
}

export function createDebugState(mode = 'dev'): DebugState {
  return {
    mode,
    startedAt: Date.now(),
    lastSnapshot: null,
    lastSnapshotAt: null,
    lastScreenshotPng: null,
    lastScreenshotMeta: null,
    commandQueue: [],
    commandResults: new Map(),
    commandWaiters: new Set(),
    resultWaiters: new Map(),
    nextCommandId: 1,
    tmpCounter: 0,
  };
}

function waitForCommandResult(
  request: IncomingMessage,
  state: DebugState,
  commandId: number,
  timeoutMs: number,
): Promise<DebugCommandResult | null> {
  const existing = state.commandResults.get(commandId);
  if (existing) return Promise.resolve(existing);
  return waitWithTimeout<DebugCommandResult | null>(request, timeoutMs, null, (finish) => {
    const bucket = state.resultWaiters.get(commandId) ?? new Set();
    state.resultWaiters.set(commandId, bucket);
    bucket.add(finish);
    return () => {
      bucket.delete(finish);
      if (bucket.size === 0) state.resultWaiters.delete(commandId);
    };
  });
}

function recordCommandResult(state: DebugState, result: DebugCommandResult): void {
  state.commandResults.delete(result.id);
  state.commandResults.set(result.id, result);
  while (state.commandResults.size > MAX_COMMAND_RESULTS) {
    const oldest = state.commandResults.keys().next().value;
    if (oldest === undefined) break;
    state.commandResults.delete(oldest);
  }
  const waiters = state.resultWaiters.get(result.id);
  if (waiters) {
    state.resultWaiters.delete(result.id);
    for (const waiter of waiters) waiter(result);
  }
}

async function handleScreenshotEndpoint(
  request: IncomingMessage,
  response: HttpResponseWriter,
  params: URLSearchParams,
  state: DebugState,
): Promise<void> {
  if (request.method === 'GET') {
    if (!state.lastScreenshotPng) {
      sendError(response, 404, 'No screenshot captured yet');
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'image/png',
      'Content-Length': String(state.lastScreenshotPng.length),
      'Cache-Control': 'no-cache',
    });
    response.end(state.lastScreenshotPng);
    return;
  }
  if (request.method !== 'POST') {
    sendError(response, 405, 'Method Not Allowed');
    return;
  }
  const contentType = (request.headers['content-type'] ?? '').toLowerCase();
  let decoded: Buffer;
  let width: number | undefined;
  let height: number | undefined;
  if (contentType.startsWith('image/png') || contentType.startsWith('application/octet-stream')) {
    try {
      decoded = await readRawBody(request, 32 * 1024 * 1024);
    } catch (error) {
      sendError(response, 400, String(error));
      return;
    }
    const [parsedWidth, parsedHeight] = [Number(params.get('width')), Number(params.get('height'))];
    if (Number.isFinite(parsedWidth) && parsedWidth > 0) width = parsedWidth;
    if (Number.isFinite(parsedHeight) && parsedHeight > 0) height = parsedHeight;
  } else {
    const body = await readJsonOr400(request, response, 32 * 1024 * 1024);
    if (body === null) return;
    if (typeof body !== 'object') {
      sendError(response, 400, 'Expected JSON screenshot object');
      return;
    }
    const record = body as Record<string, unknown>;
    const base64Field = record['base64'];
    const dataUrlField = record['dataUrl'];
    const rawBase64 =
      typeof base64Field === 'string'
        ? base64Field
        : typeof dataUrlField === 'string'
          ? dataUrlField.replace(/^data:image\/png;base64,/, '')
          : null;
    if (!rawBase64) {
      sendError(response, 400, 'Expected base64 or dataUrl PNG payload');
      return;
    }
    decoded = Buffer.from(rawBase64, 'base64');
    if (typeof record['width'] === 'number') width = record['width'];
    if (typeof record['height'] === 'number') height = record['height'];
  }
  if (decoded.length === 0) {
    sendError(response, 400, 'Empty PNG payload');
    return;
  }
  state.lastScreenshotPng = decoded;
  state.lastScreenshotMeta = { width, height, capturedAt: Date.now() };
  sendJson(response, 200, { ok: true, bytes: decoded.length, ...state.lastScreenshotMeta });
}

export async function handleDebugEndpoint(
  request: IncomingMessage,
  response: HttpResponseWriter,
  state: DebugState,
): Promise<boolean> {
  const [pathname = '/', query = ''] = (request.url ?? '/').split('?');
  const params = new URLSearchParams(query);
  if (pathname === '/__debug/health') {
    sendJson(response, 200, {
      ok: true,
      status: 'ready',
      mode: state.mode,
      uptimeMs: Date.now() - state.startedAt,
      hasSnapshot: state.lastSnapshot !== null,
      hasScreenshot: state.lastScreenshotPng !== null,
      lastSnapshotAt: state.lastSnapshotAt,
      lastScreenshotAt: state.lastScreenshotMeta?.capturedAt ?? null,
      pendingCommands: state.commandQueue.length,
      completedResults: state.commandResults.size,
    });
    return true;
  }
  if (pathname === '/__debug/snapshot') {
    if (request.method === 'POST') {
      const body = await readJsonOr400(request, response);
      if (body !== null) {
        state.lastSnapshot = body;
        state.lastSnapshotAt = Date.now();
        sendJson(response, 200, { ok: true, recordedAt: state.lastSnapshotAt });
      }
    } else if (request.method === 'GET') {
      sendJson(response, 200, {
        ok: true,
        snapshot: state.lastSnapshot,
        recordedAt: state.lastSnapshotAt,
      });
    } else {
      sendError(response, 405, 'Method Not Allowed');
    }
    return true;
  }
  if (pathname === '/__debug/screenshot') {
    await handleScreenshotEndpoint(request, response, params, state);
    return true;
  }
  if (pathname === '/__debug/command' && request.method === 'POST') {
    const body = await readJsonOr400(request, response);
    if (body === null) return true;
    const record = typeof body === 'object' ? (body as Record<string, unknown>) : null;
    const commandType = record?.['type'];
    if (typeof commandType !== 'string' || commandType.length === 0) {
      sendError(response, 400, 'Command requires non-empty string type');
      return true;
    }
    const commandId = state.nextCommandId;
    state.nextCommandId += 1;
    const command: DebugCommand = {
      id: commandId,
      type: commandType,
      payload: record?.['payload'],
      createdAt: Date.now(),
    };
    state.commandQueue.push(command);
    while (state.commandQueue.length > MAX_COMMAND_QUEUE) state.commandQueue.shift();
    for (const waiter of Array.from(state.commandWaiters)) waiter();
    state.commandWaiters.clear();
    if (params.get('wait') !== 'true') {
      sendJson(response, 200, { ok: true, command });
      return true;
    }
    const resultWait = await waitForCommandResult(
      request,
      state,
      command.id,
      parseWaitTimeoutMs(params, DEFAULT_WAIT_MS),
    );
    if (!resultWait) sendJson(response, 408, { ok: false, timedOut: true, command });
    else sendJson(response, 200, { ok: resultWait.ok, command, result: resultWait });
    return true;
  }
  if (
    (pathname === '/__debug/commands' || pathname === '/__debug/command') &&
    request.method === 'GET'
  ) {
    if (state.commandQueue.length === 0 && params.get('wait') === 'true') {
      await waitWithTimeout<undefined>(
        request,
        parseWaitTimeoutMs(params, DEFAULT_COMMANDS_WAIT_MS),
        undefined,
        (finish) => {
          const callback = () => finish(undefined);
          state.commandWaiters.add(callback);
          return () => state.commandWaiters.delete(callback);
        },
      );
    }
    sendJson(response, 200, { ok: true, commands: state.commandQueue.splice(0) });
    return true;
  }
  if (pathname === '/__debug/command-result' && request.method === 'POST') {
    const body = await readJsonOr400(request, response);
    if (body === null) return true;
    const record = typeof body === 'object' ? (body as Record<string, unknown>) : null;
    const rawId = record?.['id'];
    if (typeof rawId !== 'number' || !Number.isInteger(rawId) || rawId <= 0) {
      sendError(response, 400, 'Command result requires positive integer id');
      return true;
    }
    const entry: DebugCommandResult = {
      id: rawId,
      type: typeof record?.['type'] === 'string' ? record['type'] : undefined,
      ok: typeof record?.['ok'] === 'boolean' ? record['ok'] : record?.['error'] === undefined,
      result: record?.['result'],
      error: typeof record?.['error'] === 'string' ? record['error'] : undefined,
      completedAt: typeof record?.['completedAt'] === 'number' ? record['completedAt'] : Date.now(),
    };
    recordCommandResult(state, entry);
    sendJson(response, 200, { ok: true, id: entry.id });
    return true;
  }
  if (
    (pathname === '/__debug/command-result' || pathname.startsWith('/__debug/command-result/')) &&
    request.method === 'GET'
  ) {
    const rawId = pathname.startsWith('/__debug/command-result/')
      ? pathname.slice(23)
      : params.get('id');
    const commandId = rawId ? Number(rawId) : Number.NaN;
    if (!Number.isInteger(commandId) || commandId <= 0) {
      sendError(response, 400, 'Valid positive integer command id required');
      return true;
    }
    const found =
      state.commandResults.get(commandId) ??
      (params.get('wait') === 'true'
        ? await waitForCommandResult(
            request,
            state,
            commandId,
            parseWaitTimeoutMs(params, DEFAULT_WAIT_MS),
          )
        : null);
    if (!found) {
      sendJson(response, 404, {
        ok: false,
        found: false,
        pending: state.commandQueue.some((queued) => queued.id === commandId),
        id: commandId,
      });
    } else {
      sendJson(response, 200, { ok: true, found: true, result: found });
    }
    return true;
  }
  return false;
}
