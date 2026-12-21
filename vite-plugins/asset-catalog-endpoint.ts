import fsp from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { sendError, sendRawJson } from './http-helpers.ts';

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
  const norm = relModelsPath.replace(/\\/g, '/');
  return /(^|\/)animations(\/|$)/i.test(norm);
}

export function classifyModelCategory(relModelsPath: string): AssetCatalogCategory {
  const norm = relModelsPath.replace(/\\/g, '/');
  if (/medieval/i.test(norm)) return 'medieval';
  if (/prototype/i.test(norm)) return 'prototype';
  if (/skeleton/i.test(norm)) return 'skeletons';
  return 'characters';
}

async function collectModelFilesRecursive(dir: string, out: string[]): Promise<void> {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.toLowerCase() === 'animations') continue;
      await collectModelFilesRecursive(full, out);
    } else if (entry.isFile() && /\.(glb|gltf)$/i.test(entry.name)) {
      out.push(full);
    }
  }
}

export async function scanModelAssetCatalog(modelsRoot: string): Promise<DiscoveredModelAsset[]> {
  const absFiles: string[] = [];
  await collectModelFilesRecursive(modelsRoot, absFiles);

  const rawItems: Array<{
    relNorm: string;
    stem: string;
    category: AssetCatalogCategory;
  }> = [];

  for (const fullPath of absFiles) {
    const relNorm = path.relative(modelsRoot, fullPath).split(path.sep).join('/');
    if (!relNorm || relNorm.startsWith('..') || isAnimationRigModelPath(relNorm)) continue;
    const ext = path.posix.extname(relNorm);
    const stem = path.posix.basename(relNorm, ext);
    const category = classifyModelCategory(relNorm);
    rawItems.push({ relNorm, stem, category });
  }

  rawItems.sort((a, b) => {
    const catDiff = CATEGORY_SORT_ORDER[a.category] - CATEGORY_SORT_ORDER[b.category];
    if (catDiff !== 0) return catDiff;
    const nameDiff = a.stem.localeCompare(b.stem);
    return nameDiff !== 0 ? nameDiff : a.relNorm.localeCompare(b.relNorm);
  });

  const usedIds = new Set<string>();
  return rawItems.map((item) => {
    let candidateId = `${item.category}/${item.stem}`;
    if (usedIds.has(candidateId)) {
      const parentSeg = path.posix.basename(path.posix.dirname(item.relNorm));
      candidateId = `${item.category}/${parentSeg}_${item.stem}`;
    }
    let suffix = 2;
    const baseId = candidateId;
    while (usedIds.has(candidateId)) {
      candidateId = `${baseId}_${suffix++}`;
    }
    usedIds.add(candidateId);

    return {
      id: candidateId,
      name: item.stem,
      category: item.category,
      categoryLabel: ASSET_CATEGORY_LABELS_CN[item.category],
      assetPath: `/models/${item.relNorm}`,
    };
  });
}

export async function handleAssetCatalogEndpoint(
  req: IncomingMessage,
  res: ServerResponse,
  modelsRoot: string,
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendError(res, 405, 'Method Not Allowed');
    return;
  }
  const assets = await scanModelAssetCatalog(modelsRoot);
  const payload: AssetCatalogResponse = { ok: true, assets };
  sendRawJson(res, JSON.stringify(payload), req.method, 200);
}
