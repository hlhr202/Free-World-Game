import fsp from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import { handleAssetCatalogEndpoint } from './asset-catalog-endpoint.ts';
import {
  readJsonOr400,
  resolveSafeSubpath,
  sendError,
  sendJson,
  sendRawJson,
  type HttpResponseWriter,
} from './http-helpers.ts';

export const AUTHORED_DOMAINS = new Set([
  'level',
  'environment',
  'vegetation',
  'gameplay',
  'terrain_recipe',
  'terrain_material',
  'prefabs',
]);

export interface AuthoringTmpCounterHolder {
  tmpCounter: number;
}

function validateDomain(response: HttpResponseWriter, domain: unknown): domain is string {
  if (typeof domain !== 'string' || domain.length === 0 || /[/\\\0]|\.\./.test(domain)) {
    sendError(response, 403, 'Invalid or unsafe domain path');
    return false;
  }
  if (!AUTHORED_DOMAINS.has(domain)) {
    sendError(
      response,
      400,
      `Invalid domain; expected one of: ${[...AUTHORED_DOMAINS].join(', ')}`,
    );
    return false;
  }
  return true;
}

async function tryReadJsonFile(filePath: string): Promise<unknown> {
  try {
    return JSON.parse(await fsp.readFile(filePath, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
}

async function handleAuthoringSave(
  request: IncomingMessage,
  response: HttpResponseWriter,
  webRoot: string,
  authoredDir: string,
  state: AuthoringTmpCounterHolder,
): Promise<void> {
  if (request.method !== 'POST') {
    sendError(response, 405, 'Method Not Allowed');
    return;
  }
  const body = await readJsonOr400(request, response);
  if (body === null) return;
  if (!body || typeof body !== 'object') {
    sendError(response, 400, 'Body must be a JSON object');
    return;
  }
  const payloadRecord = body as Record<string, unknown>;
  const domain = payloadRecord['domain'];
  const payloadData = payloadRecord['data'];
  if (!validateDomain(response, domain)) return;
  if (payloadData === undefined) {
    sendError(response, 400, 'Missing data field');
    return;
  }

  const targetPath = resolveSafeSubpath(authoredDir, `${domain}.json`);
  if (!targetPath) {
    sendError(response, 403, 'Forbidden target path');
    return;
  }

  await fsp.mkdir(authoredDir, { recursive: true });
  const tempFilePath = `${targetPath}.${process.pid}.${state.tmpCounter}.tmp`;
  state.tmpCounter += 1;
  try {
    await fsp.writeFile(tempFilePath, `${JSON.stringify(payloadData, null, 2)}\n`, 'utf8');
    await fsp.rename(tempFilePath, targetPath);
  } catch (error) {
    await fsp.rm(tempFilePath, { force: true }).catch(() => undefined);
    throw error;
  }
  sendJson(response, 200, {
    ok: true,
    domain,
    path: path.relative(webRoot, targetPath).split(path.sep).join('/'),
  });
}

async function handleAuthoringLoad(
  request: IncomingMessage,
  response: HttpResponseWriter,
  rawDomainSegment: string,
  authoredDir: string,
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendError(response, 405, 'Method Not Allowed');
    return;
  }
  let domain: string;
  try {
    domain = decodeURIComponent(rawDomainSegment);
  } catch {
    sendError(response, 403, 'Malformed domain segment');
    return;
  }
  if (!validateDomain(response, domain)) return;
  const targetPath = resolveSafeSubpath(authoredDir, `${domain}.json`);
  if (!targetPath) {
    sendError(response, 403, 'Forbidden target path');
    return;
  }
  try {
    const stat = await fsp.stat(targetPath);
    if (!stat.isFile()) {
      sendError(response, 404, `No authored override for domain '${domain}'`);
      return;
    }
    sendRawJson(response, await fsp.readFile(targetPath, 'utf8'), request.method);
  } catch {
    sendError(response, 404, `No authored override for domain '${domain}'`);
  }
}

async function handleAuthoringManifest(
  request: IncomingMessage,
  response: HttpResponseWriter,
  authoredDir: string,
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendError(response, 405, 'Method Not Allowed');
    return;
  }
  const domains: Record<string, unknown> = {};
  for (const domain of AUTHORED_DOMAINS) {
    const targetPath = resolveSafeSubpath(authoredDir, `${domain}.json`);
    if (!targetPath) continue;
    const parsed = await tryReadJsonFile(targetPath);
    if (parsed !== undefined) {
      domains[domain] = parsed;
    }
  }
  sendRawJson(response, JSON.stringify({ ok: true, domains }), request.method);
}

export async function handleAuthoringEndpoint(
  request: IncomingMessage,
  response: HttpResponseWriter,
  webRoot: string,
  authoredDir: string,
  state: AuthoringTmpCounterHolder,
  modelsRoot = path.join(webRoot, 'models'),
): Promise<boolean> {
  const [pathname = '/'] = (request.url ?? '/').split('?');
  if (pathname === '/__authoring/save') {
    await handleAuthoringSave(request, response, webRoot, authoredDir, state);
  } else if (pathname === '/__authoring/manifest') {
    await handleAuthoringManifest(request, response, authoredDir);
  } else if (pathname === '/__authoring/assets') {
    await handleAssetCatalogEndpoint(request, response, modelsRoot);
  } else if (pathname.startsWith('/__authoring/load/')) {
    await handleAuthoringLoad(request, response, pathname.slice(18), authoredDir);
  } else {
    return false;
  }
  return true;
}
