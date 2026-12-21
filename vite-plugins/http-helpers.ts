import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';

export const DEFAULT_WAIT_MS = 5000;
export const DEFAULT_COMMANDS_WAIT_MS = 15000;
export const MAX_WAIT_MS = 30000;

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

export const sendError = (res: ServerResponse, status: number, error: string): void =>
  sendJson(res, status, { ok: false, error });

export async function readRawBody(
  req: IncomingMessage,
  maxBytes = 16 * 1024 * 1024,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if ((total += buf.length) > maxBytes) {
      throw new Error('Request payload exceeds maximum allowed size');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

export async function readJsonOr400(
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

export const parseWaitTimeoutMs = (params: URLSearchParams, fallbackMs: number): number => {
  const n = Number(params.get('timeoutMs'));
  return Number.isFinite(n) && n > 0
    ? Math.min(MAX_WAIT_MS, Math.max(50, Math.round(n)))
    : fallbackMs;
};

export function waitWithTimeout<T>(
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
