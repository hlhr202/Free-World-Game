import type { IncomingMessage } from 'node:http';
import path from 'node:path';

export const DEFAULT_WAIT_MS = 5000;
export const DEFAULT_COMMANDS_WAIT_MS = 15000;
export const MAX_WAIT_MS = 30000;

export interface HttpResponseWriter {
  statusCode: number;
  setHeader(name: string, value: number | string | readonly string[]): unknown;
  writeHead(statusCode: number, headers?: Record<string, string>): unknown;
  end(chunk?: string | Uint8Array): unknown;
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

export function sendRawJson(
  response: HttpResponseWriter,
  rawJson: string,
  method = 'GET',
  status = 200,
): void {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache',
    'Content-Length': String(Buffer.byteLength(rawJson, 'utf8')),
  });
  if (method === 'HEAD') {
    response.end();
    return;
  }
  response.end(rawJson);
}

export const sendJson = (response: HttpResponseWriter, status: number, body: unknown): void =>
  sendRawJson(response, JSON.stringify(body), 'GET', status);

export const sendError = (
  response: HttpResponseWriter,
  status: number,
  errorMessage: string,
): void => sendJson(response, status, { ok: false, error: errorMessage });

export async function readRawBody(
  request: IncomingMessage,
  maxBytes = 16 * 1024 * 1024,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of request) {
    const bufferChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    totalBytes += bufferChunk.length;
    if (totalBytes > maxBytes) {
      throw new Error('Request payload exceeds maximum allowed size');
    }
    chunks.push(bufferChunk);
  }
  return Buffer.concat(chunks);
}

export async function readJsonOr400(
  request: IncomingMessage,
  response: HttpResponseWriter,
  maxBytes = 16 * 1024 * 1024,
): Promise<unknown> {
  try {
    const raw = (await readRawBody(request, maxBytes)).toString('utf8');
    return raw.length > 0 ? (JSON.parse(raw) as unknown) : {};
  } catch (error) {
    sendError(response, 400, String(error));
    return null;
  }
}

export const parseWaitTimeoutMs = (params: URLSearchParams, fallbackMs: number): number => {
  const parsed = Number(params.get('timeoutMs'));
  return Number.isFinite(parsed) && parsed > 0
    ? Math.min(MAX_WAIT_MS, Math.max(50, Math.round(parsed)))
    : fallbackMs;
};

function noopUnsubscribe(): void {
  return;
}

export function waitWithTimeout<T>(
  request: IncomingMessage,
  timeoutMs: number,
  fallbackValue: T,
  subscribe: (resolve: (resolvedValue: T) => void) => () => void,
): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    let unsubscribe: () => void = noopUnsubscribe;
    const finish = (resolvedValue: T): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      request.off('close', onClose);
      resolve(resolvedValue);
    };
    const onClose = (): void => finish(fallbackValue);
    const timer = setTimeout(() => finish(fallbackValue), timeoutMs);
    unsubscribe = subscribe(finish);
    request.on('close', onClose);
  });
}
