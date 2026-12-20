import fsp from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';

export const AUTHORED_DOMAINS = new Set([
  'level',
  'environment',
  'vegetation',
  'gameplay',
  'terrain_recipe',
  'terrain_material',
  'prefabs',
]);

const MAX_COMMAND_QUEUE = 128;
const MAX_COMMAND_RESULTS = 256;
const DEFAULT_WAIT_MS = 5000;
const DEFAULT_COMMANDS_WAIT_MS = 15000;
const MAX_WAIT_MS = 30000;

export interface DebugCommand {
  id: number;
  type: string;
  payload?: unknown;
  createdAt: number;
}

export interface DebugCommandResult {
  id: number;
  type?: string;
  ok: boolean;
  result?: unknown;
  error?: string;
  completedAt: number;
}

export interface DebugState {
  mode: string;
  startedAt: number;
  lastSnapshot: unknown;
  lastSnapshotAt: number | null;
  lastScreenshotPng: Buffer | null;
  lastScreenshotMeta: { width?: number; height?: number; capturedAt: number } | null;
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

export function resolveSafeSubpath(rootDir: string, urlSubpath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlSubpath);
  } catch {
    return null;
  }
  const clean = decoded.replace(/^\/+/, '');
  if (clean.includes('\0') || clean.includes('\\')) return null;
  const rootResolved = path.resolve(rootDir);
  const candidate = path.resolve(rootResolved, clean);
  return candidate === rootResolved || candidate.startsWith(rootResolved + path.sep)
    ? candidate
    : null;
}

export function sendRawJson(res: ServerResponse, raw: string, method = 'GET', status = 200): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache',
    'Content-Length': String(Buffer.byteLength(raw, 'utf8')),
  });
  res.end(method === 'HEAD' ? undefined : raw);
}

export const sendJson = (res: ServerResponse, status: number, body: unknown): void =>
  sendRawJson(res, JSON.stringify(body), 'GET', status);

const sendError = (res: ServerResponse, status: number, error: string): void =>
  sendJson(res, status, { ok: false, error });

async function readRawBody(req: IncomingMessage, maxBytes = 16 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if ((total += buf.length) > maxBytes)
      throw new Error('Request payload exceeds maximum allowed size');
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readJsonOr400(
  req: IncomingMessage,
  res: ServerResponse,
  maxBytes = 16 * 1024 * 1024,
): Promise<unknown | null> {
  try {
    const raw = (await readRawBody(req, maxBytes)).toString('utf8');
    return raw.length > 0 ? JSON.parse(raw) : {};
  } catch (err) {
    sendError(res, 400, String(err));
    return null;
  }
}

const parseWaitTimeoutMs = (params: URLSearchParams, fallbackMs: number): number => {
  const n = Number(params.get('timeoutMs'));
  return Number.isFinite(n) && n > 0
    ? Math.min(MAX_WAIT_MS, Math.max(50, Math.round(n)))
    : fallbackMs;
};

function validateDomain(res: ServerResponse, domain: unknown): domain is string {
  if (typeof domain !== 'string' || domain.length === 0 || /[/\\\0]|\.\./.test(domain)) {
    sendError(res, 403, 'Invalid or unsafe domain path');
    return false;
  }
  if (!AUTHORED_DOMAINS.has(domain)) {
    sendError(res, 400, `Invalid domain; expected one of: ${[...AUTHORED_DOMAINS].join(', ')}`);
    return false;
  }
  return true;
}

function waitWithTimeout<T>(
  req: IncomingMessage,
  timeoutMs: number,
  fallback: T,
  subscribe: (resolve: (val: T) => void) => () => void,
): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    let unsub = () => {};
    const finish = (val: T): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsub();
      req.off('close', onClose);
      resolve(val);
    };
    const onClose = (): void => finish(fallback);
    const timer = setTimeout(() => finish(fallback), timeoutMs);
    unsub = subscribe(finish);
    req.on('close', onClose);
  });
}

function waitForCommandResult(
  req: IncomingMessage,
  state: DebugState,
  commandId: number,
  timeoutMs: number,
): Promise<DebugCommandResult | null> {
  const existing = state.commandResults.get(commandId);
  if (existing) return Promise.resolve(existing);
  return waitWithTimeout<DebugCommandResult | null>(req, timeoutMs, null, (finish) => {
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
    for (const w of waiters) w(result);
  }
}

async function handleAuthoringSave(
  req: IncomingMessage,
  res: ServerResponse,
  webRoot: string,
  authoredDir: string,
  state: DebugState,
): Promise<void> {
  if (req.method !== 'POST') return sendError(res, 405, 'Method Not Allowed');
  const body = await readJsonOr400(req, res);
  if (body === null) return;
  if (!body || typeof body !== 'object') return sendError(res, 400, 'Body must be a JSON object');
  const { domain, data } = body as { domain?: unknown; data?: unknown };
  if (!validateDomain(res, domain)) return;
  if (data === undefined) return sendError(res, 400, 'Missing data field');

  const targetPath = resolveSafeSubpath(authoredDir, `${domain}.json`);
  if (!targetPath) return sendError(res, 403, 'Forbidden target path');

  await fsp.mkdir(authoredDir, { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${state.tmpCounter++}.tmp`;
  try {
    await fsp.writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await fsp.rename(tmpPath, targetPath);
  } catch (err) {
    await fsp.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
  sendJson(res, 200, {
    ok: true,
    domain,
    path: path.relative(webRoot, targetPath).split(path.sep).join('/'),
  });
}

async function handleAuthoringLoad(
  req: IncomingMessage,
  res: ServerResponse,
  rawDomainSeg: string,
  authoredDir: string,
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD')
    return sendError(res, 405, 'Method Not Allowed');
  let domain: string;
  try {
    domain = decodeURIComponent(rawDomainSeg);
  } catch {
    return sendError(res, 403, 'Malformed domain segment');
  }
  if (!validateDomain(res, domain)) return;
  const targetPath = resolveSafeSubpath(authoredDir, `${domain}.json`);
  if (!targetPath) return sendError(res, 403, 'Forbidden target path');
  try {
    const stat = await fsp.stat(targetPath);
    if (!stat.isFile()) return sendError(res, 404, `No authored override for domain '${domain}'`);
    sendRawJson(res, await fsp.readFile(targetPath, 'utf8'), req.method);
  } catch {
    sendError(res, 404, `No authored override for domain '${domain}'`);
  }
}

async function handleAuthoringManifest(
  req: IncomingMessage,
  res: ServerResponse,
  authoredDir: string,
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD')
    return sendError(res, 405, 'Method Not Allowed');
  const domains: Record<string, unknown> = {};
  for (const domain of AUTHORED_DOMAINS) {
    const targetPath = resolveSafeSubpath(authoredDir, `${domain}.json`);
    if (!targetPath) continue;
    try {
      domains[domain] = JSON.parse(await fsp.readFile(targetPath, 'utf8'));
    } catch {
      // Skip absent or malformed authored JSON
    }
  }
  sendRawJson(res, JSON.stringify({ ok: true, domains }), req.method);
}

async function handleScreenshotEndpoint(
  req: IncomingMessage,
  res: ServerResponse,
  params: URLSearchParams,
  state: DebugState,
): Promise<void> {
  if (req.method === 'GET') {
    if (!state.lastScreenshotPng) return sendError(res, 404, 'No screenshot captured yet');
    res.writeHead(200, {
      'Content-Type': 'image/png',
      'Content-Length': String(state.lastScreenshotPng.length),
      'Cache-Control': 'no-cache',
    });
    return void res.end(state.lastScreenshotPng);
  }
  if (req.method !== 'POST') return sendError(res, 405, 'Method Not Allowed');
  const ct = String(req.headers['content-type'] ?? '').toLowerCase();
  let decoded: Buffer;
  let width: number | undefined;
  let height: number | undefined;
  if (ct.startsWith('image/png') || ct.startsWith('application/octet-stream')) {
    try {
      decoded = await readRawBody(req, 32 * 1024 * 1024);
    } catch (err) {
      return sendError(res, 400, String(err));
    }
    const [w, h] = [Number(params.get('width')), Number(params.get('height'))];
    if (Number.isFinite(w) && w > 0) width = w;
    if (Number.isFinite(h) && h > 0) height = h;
  } else {
    const body = (await readJsonOr400(req, res, 32 * 1024 * 1024)) as Record<
      string,
      unknown
    > | null;
    if (body === null) return;
    const rawB64 =
      typeof body.base64 === 'string'
        ? body.base64
        : typeof body.dataUrl === 'string'
          ? body.dataUrl.replace(/^data:image\/png;base64,/, '')
          : null;
    if (!rawB64) return sendError(res, 400, 'Expected base64 or dataUrl PNG payload');
    decoded = Buffer.from(rawB64, 'base64');
    if (typeof body.width === 'number') width = body.width;
    if (typeof body.height === 'number') height = body.height;
  }
  if (decoded.length === 0) return sendError(res, 400, 'Empty PNG payload');
  state.lastScreenshotPng = decoded;
  state.lastScreenshotMeta = { width, height, capturedAt: Date.now() };
  sendJson(res, 200, { ok: true, bytes: decoded.length, ...state.lastScreenshotMeta });
}

export async function handleAuthoringEndpoint(
  req: IncomingMessage,
  res: ServerResponse,
  webRoot: string,
  authoredDir: string,
  state: DebugState,
): Promise<boolean> {
  const [pathname = '/'] = (req.url ?? '/').split('?');
  if (pathname === '/__authoring/save')
    await handleAuthoringSave(req, res, webRoot, authoredDir, state);
  else if (pathname === '/__authoring/manifest')
    await handleAuthoringManifest(req, res, authoredDir);
  else if (pathname.startsWith('/__authoring/load/')) {
    await handleAuthoringLoad(req, res, pathname.slice(18), authoredDir);
  } else return false;
  return true;
}

export async function handleDebugEndpoint(
  req: IncomingMessage,
  res: ServerResponse,
  state: DebugState,
): Promise<boolean> {
  const [pathname = '/', query = ''] = (req.url ?? '/').split('?');
  const params = new URLSearchParams(query);
  if (pathname === '/__debug/health') {
    sendJson(res, 200, {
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
    if (req.method === 'POST') {
      const body = await readJsonOr400(req, res);
      if (body !== null) {
        state.lastSnapshot = body;
        state.lastSnapshotAt = Date.now();
        sendJson(res, 200, { ok: true, recordedAt: state.lastSnapshotAt });
      }
    } else if (req.method === 'GET') {
      sendJson(res, 200, {
        ok: true,
        snapshot: state.lastSnapshot,
        recordedAt: state.lastSnapshotAt,
      });
    } else sendError(res, 405, 'Method Not Allowed');
    return true;
  }
  if (pathname === '/__debug/screenshot') {
    await handleScreenshotEndpoint(req, res, params, state);
    return true;
  }
  if (pathname === '/__debug/command' && req.method === 'POST') {
    const body = (await readJsonOr400(req, res)) as { type?: unknown; payload?: unknown } | null;
    if (body === null) return true;
    if (!body || typeof body.type !== 'string' || body.type.length === 0) {
      sendError(res, 400, 'Command requires non-empty string type');
      return true;
    }
    const command: DebugCommand = {
      id: state.nextCommandId++,
      type: body.type,
      payload: body.payload,
      createdAt: Date.now(),
    };
    state.commandQueue.push(command);
    while (state.commandQueue.length > MAX_COMMAND_QUEUE) state.commandQueue.shift();
    for (const w of Array.from(state.commandWaiters)) w();
    state.commandWaiters.clear();
    if (params.get('wait') !== 'true') {
      sendJson(res, 200, { ok: true, command });
      return true;
    }
    const resWait = await waitForCommandResult(
      req,
      state,
      command.id,
      parseWaitTimeoutMs(params, DEFAULT_WAIT_MS),
    );
    if (!resWait) sendJson(res, 408, { ok: false, timedOut: true, command });
    else sendJson(res, 200, { ok: resWait.ok, command, result: resWait });
    return true;
  }
  if (
    (pathname === '/__debug/commands' || pathname === '/__debug/command') &&
    req.method === 'GET'
  ) {
    if (state.commandQueue.length === 0 && params.get('wait') === 'true') {
      await waitWithTimeout<void>(
        req,
        parseWaitTimeoutMs(params, DEFAULT_COMMANDS_WAIT_MS),
        undefined,
        (f) => {
          const cb = () => f(undefined);
          state.commandWaiters.add(cb);
          return () => state.commandWaiters.delete(cb);
        },
      );
    }
    sendJson(res, 200, { ok: true, commands: state.commandQueue.splice(0) });
    return true;
  }
  if (pathname === '/__debug/command-result' && req.method === 'POST') {
    const body = (await readJsonOr400(req, res)) as Partial<DebugCommandResult> | null;
    if (body === null) return true;
    if (typeof body.id !== 'number' || !Number.isInteger(body.id) || body.id <= 0) {
      sendError(res, 400, 'Command result requires positive integer id');
      return true;
    }
    const entry: DebugCommandResult = {
      id: body.id,
      type: typeof body.type === 'string' ? body.type : undefined,
      ok: typeof body.ok === 'boolean' ? body.ok : body.error === undefined,
      result: body.result,
      error: typeof body.error === 'string' ? body.error : undefined,
      completedAt: typeof body.completedAt === 'number' ? body.completedAt : Date.now(),
    };
    recordCommandResult(state, entry);
    sendJson(res, 200, { ok: true, id: entry.id });
    return true;
  }
  if (
    (pathname === '/__debug/command-result' || pathname.startsWith('/__debug/command-result/')) &&
    req.method === 'GET'
  ) {
    const rawId = pathname.startsWith('/__debug/command-result/')
      ? pathname.slice(23)
      : params.get('id');
    const commandId = rawId ? Number(rawId) : NaN;
    if (!Number.isInteger(commandId) || commandId <= 0) {
      sendError(res, 400, 'Valid positive integer command id required');
      return true;
    }
    const found =
      state.commandResults.get(commandId) ??
      (params.get('wait') === 'true'
        ? await waitForCommandResult(
            req,
            state,
            commandId,
            parseWaitTimeoutMs(params, DEFAULT_WAIT_MS),
          )
        : null);
    if (!found)
      sendJson(res, 404, {
        ok: false,
        found: false,
        pending: state.commandQueue.some((c) => c.id === commandId),
        id: commandId,
      });
    else sendJson(res, 200, { ok: true, found: true, result: found });
    return true;
  }
  return false;
}
