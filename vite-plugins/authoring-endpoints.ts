import fsp from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { handleAssetCatalogEndpoint } from './asset-catalog-endpoint.ts';
import {
  readJsonOr400,
  resolveSafeSubpath,
  sendError,
  sendJson,
  sendRawJson,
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

async function handleAuthoringSave(
  req: IncomingMessage,
  res: ServerResponse,
  webRoot: string,
  authoredDir: string,
  state: AuthoringTmpCounterHolder,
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
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendError(res, 405, 'Method Not Allowed');
  }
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
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendError(res, 405, 'Method Not Allowed');
  }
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

export async function handleAuthoringEndpoint(
  req: IncomingMessage,
  res: ServerResponse,
  webRoot: string,
  authoredDir: string,
  state: AuthoringTmpCounterHolder,
  modelsRoot = path.join(webRoot, 'models'),
): Promise<boolean> {
  const [pathname = '/'] = (req.url ?? '/').split('?');
  if (pathname === '/__authoring/save') {
    await handleAuthoringSave(req, res, webRoot, authoredDir, state);
  } else if (pathname === '/__authoring/manifest') {
    await handleAuthoringManifest(req, res, authoredDir);
  } else if (pathname === '/__authoring/assets') {
    await handleAssetCatalogEndpoint(req, res, modelsRoot);
  } else if (pathname.startsWith('/__authoring/load/')) {
    await handleAuthoringLoad(req, res, pathname.slice(18), authoredDir);
  } else {
    return false;
  }
  return true;
}
