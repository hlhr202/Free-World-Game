import fsp from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import { sendError, sendRawJson, type HttpResponseWriter } from './http-helpers.ts';

export type AssetCatalogCategory = 'medieval' | 'prototype' | 'characters' | 'skeletons';

export interface DiscoveredModelAsset {
  id: string;
  name: string;
  category: AssetCatalogCategory;
  categoryLabel: string;
  assetPath: string;
}

export interface AssetCatalogResponse {
  ok: true;
  assets: DiscoveredModelAsset[];
}

export const ASSET_CATEGORY_LABELS_CN: Record<AssetCatalogCategory, string> = {
  medieval: 'KayKit 中世纪建筑',
  prototype: 'KayKit 原型积木',
  characters: '冒险者与武器',
  skeletons: '骷髅与怪物',
};

const CATEGORY_SORT_ORDER: Record<AssetCatalogCategory, number> = {
  medieval: 0,
  prototype: 1,
  characters: 2,
  skeletons: 3,
};

export function isAnimationRigModelPath(relModelsPath: string): boolean {
  const normalized = relModelsPath.replace(/\\/g, '/');
  return /(^|\/)animations(\/|$)/i.test(normalized);
}

export function classifyModelCategory(relModelsPath: string): AssetCatalogCategory {
  const normalized = relModelsPath.replace(/\\/g, '/');
  if (/medieval/i.test(normalized)) return 'medieval';
  if (/prototype/i.test(normalized)) return 'prototype';
  if (/skeleton/i.test(normalized)) return 'skeletons';
  return 'characters';
}

async function collectModelFilesRecursive(
  directoryPath: string,
  collected: string[],
): Promise<void> {
  let entries;
  try {
    entries = await fsp.readdir(directoryPath, { withFileTypes: true });
  } catch {
    return;
  }
  const sortedEntries = entries.toSorted((left, right) => left.name.localeCompare(right.name));
  for (const entry of sortedEntries) {
    if (entry.name.startsWith('.')) continue;
    const fullPath = path.join(directoryPath, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.toLowerCase() === 'animations') continue;
      await collectModelFilesRecursive(fullPath, collected);
    } else if (entry.isFile() && /\.(glb|gltf)$/i.test(entry.name)) {
      collected.push(fullPath);
    }
  }
}

export async function scanModelAssetCatalog(modelsRoot: string): Promise<DiscoveredModelAsset[]> {
  const absoluteFiles: string[] = [];
  await collectModelFilesRecursive(modelsRoot, absoluteFiles);

  const discoveredEntries: Array<{
    relNorm: string;
    stem: string;
    category: AssetCatalogCategory;
  }> = [];

  for (const fullPath of absoluteFiles) {
    const relNorm = path.relative(modelsRoot, fullPath).split(path.sep).join('/');
    if (!relNorm || relNorm.startsWith('..') || isAnimationRigModelPath(relNorm)) continue;
    const extension = path.posix.extname(relNorm);
    const stem = path.posix.basename(relNorm, extension);
    const category = classifyModelCategory(relNorm);
    discoveredEntries.push({ relNorm, stem, category });
  }

  const sortedDiscovered = discoveredEntries.toSorted((left, right) => {
    const categoryDiff = CATEGORY_SORT_ORDER[left.category] - CATEGORY_SORT_ORDER[right.category];
    if (categoryDiff !== 0) return categoryDiff;
    const nameDiff = left.stem.localeCompare(right.stem);
    return nameDiff !== 0 ? nameDiff : left.relNorm.localeCompare(right.relNorm);
  });

  const usedIds = new Set<string>();
  return sortedDiscovered.map((entry) => {
    let candidateId = `${entry.category}/${entry.stem}`;
    if (usedIds.has(candidateId)) {
      const parentSegment = path.posix.basename(path.posix.dirname(entry.relNorm));
      candidateId = `${entry.category}/${parentSegment}_${entry.stem}`;
    }
    let suffix = 2;
    const baseId = candidateId;
    while (usedIds.has(candidateId)) {
      candidateId = `${baseId}_${suffix}`;
      suffix += 1;
    }
    usedIds.add(candidateId);

    return {
      id: candidateId,
      name: entry.stem,
      category: entry.category,
      categoryLabel: ASSET_CATEGORY_LABELS_CN[entry.category],
      assetPath: `/models/${entry.relNorm}`,
    };
  });
}

export async function handleAssetCatalogEndpoint(
  request: IncomingMessage,
  response: HttpResponseWriter,
  modelsRoot: string,
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendError(response, 405, 'Method Not Allowed');
    return;
  }
  const assets = await scanModelAssetCatalog(modelsRoot);
  const payload: AssetCatalogResponse = { ok: true, assets };
  sendRawJson(response, JSON.stringify(payload), request.method, 200);
}
