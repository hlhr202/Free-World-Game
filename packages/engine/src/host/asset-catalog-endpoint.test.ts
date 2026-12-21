import { describe, expect, it } from 'vite-plus/test';

type AssetCatalogCategory = 'medieval' | 'prototype' | 'characters' | 'skeletons';

interface DiscoveredModelAsset {
  id: string;
  name: string;
  category: AssetCatalogCategory;
  categoryLabel: string;
  assetPath: string;
}

interface AssetCatalogResponse {
  ok: true;
  assets: DiscoveredModelAsset[];
}

interface AssetCatalogModule {
  ASSET_CATEGORY_LABELS_CN: Record<AssetCatalogCategory, string>;
  classifyModelCategory: (relPath: string) => AssetCatalogCategory;
  isAnimationRigModelPath: (relPath: string) => boolean;
  scanModelAssetCatalog: (modelsRoot: string) => Promise<DiscoveredModelAsset[]>;
}

interface DebugEndpointsModule {
  createDebugState: (mode?: string) => { tmpCounter: number };
  handleAuthoringEndpoint: (
    req: unknown,
    res: unknown,
    webRoot: string,
    authoredDir: string,
    state: { tmpCounter: number },
    modelsRoot?: string,
  ) => Promise<boolean>;
}

interface NodeFsPromisesLike {
  mkdtemp: (prefix: string) => Promise<string>;
  mkdir: (dir: string, opts?: { recursive?: boolean }) => Promise<unknown>;
  writeFile: (file: string, data: string) => Promise<void>;
  rm: (dir: string, opts?: { recursive?: boolean; force?: boolean }) => Promise<void>;
}

interface NodePathLike {
  join: (...parts: string[]) => string;
  resolve: (...parts: string[]) => string;
  dirname: (p: string) => string;
}

interface NodeOsLike {
  tmpdir: () => string;
}

interface NodeUrlLike {
  fileURLToPath: (url: string) => string;
}

interface AssetsPluginModule {
  collectAllowedRuntimeAssets: (
    repoRoot: string,
    webRoot: string,
  ) => Array<{ src: string; destRel: string }>;
}

interface NodeFsLike {
  existsSync: (filePath: string) => boolean;
}

async function loadTestDeps() {
  const catalogUrl = new URL('../../../../vite-plugins/asset-catalog-endpoint.ts', import.meta.url)
    .href;
  const debugUrl = new URL('../../../../vite-plugins/debug-endpoints.ts', import.meta.url).href;
  const pluginUrl = new URL('../../../../vite-plugins/assets-debug-plugin.ts', import.meta.url)
    .href;
  const fsSpec = 'node:fs';
  const fspSpec = 'node:fs/promises';
  const pathSpec = 'node:path';
  const osSpec = 'node:os';
  const urlSpec = 'node:url';

  const [catalog, debug, plugin, fs, fsp, path, os, nodeUrl] = await Promise.all([
    import(catalogUrl) as Promise<AssetCatalogModule>,
    import(debugUrl) as Promise<DebugEndpointsModule>,
    import(pluginUrl) as Promise<AssetsPluginModule>,
    import(fsSpec) as Promise<NodeFsLike>,
    import(fspSpec) as Promise<NodeFsPromisesLike>,
    import(pathSpec) as Promise<NodePathLike>,
    import(osSpec) as Promise<NodeOsLike>,
    import(urlSpec) as Promise<NodeUrlLike>,
  ]);
  return { catalog, debug, plugin, fs, fsp, path, os, nodeUrl };
}

function createMockHttpExchange(method: string, reqUrl: string) {
  const req = {
    method,
    url: reqUrl,
    headers: {},
    on: () => req,
    off: () => req,
    [Symbol.asyncIterator]: async function* () {},
  };

  let statusCode = 200;
  const headers = new Map<string, string>();
  let body = '';
  const res = {
    get statusCode() {
      return statusCode;
    },
    set statusCode(code: number) {
      statusCode = code;
    },
    writeHead(code: number, hdrs?: Record<string, string>) {
      statusCode = code;
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) headers.set(k.toLowerCase(), v);
      }
      return res;
    },
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
    },
    end(chunk?: string | Uint8Array) {
      if (chunk !== undefined) {
        body += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk);
      }
    },
  };

  return { req, res, readResponse: () => ({ statusCode, headers, body }) };
}

describe('asset-catalog-endpoint (GET /__authoring/assets)', () => {
  it('classifies model paths and filters out /Animations/ rig files', async () => {
    const { catalog } = await loadTestDeps();
    expect(
      catalog.isAnimationRigModelPath('KayKit_Character_Animations_1.1/Animations/gltf/Rig.glb'),
    ).toBe(true);
    expect(
      catalog.isAnimationRigModelPath('KayKit_Adventurers_2.0_FREE/Characters/gltf/Knight.glb'),
    ).toBe(false);
    expect(
      catalog.classifyModelCategory(
        'KayKit_Medieval_Hexagon_Pack_1.0_FREE/Assets/gltf/castle.gltf',
      ),
    ).toBe('medieval');
    expect(
      catalog.classifyModelCategory('KayKit_Prototype_Bits_1.1_FREE/Assets/gltf/Pillar_A.gltf'),
    ).toBe('prototype');
    expect(
      catalog.classifyModelCategory('KayKit_Skeletons_1.1_FREE/characters/gltf/Skeleton.glb'),
    ).toBe('skeletons');
    expect(
      catalog.classifyModelCategory('KayKit_Adventurers_2.0_FREE/Characters/gltf/Knight.glb'),
    ).toBe('characters');
  });

  it('scans real models/ directory across all 4 categories with Chinese labels and unique IDs', async () => {
    const { catalog, path, nodeUrl } = await loadTestDeps();
    const here = path.dirname(nodeUrl.fileURLToPath(import.meta.url));
    const repoRoot = path.resolve(here, '../../../..');
    const modelsRoot = path.join(repoRoot, 'models');
    const assets = await catalog.scanModelAssetCatalog(modelsRoot);

    expect(assets.length).toBeGreaterThan(200);
    const categories = new Set(assets.map((a) => a.category));
    expect(categories).toEqual(new Set(['medieval', 'prototype', 'characters', 'skeletons']));

    const ids = new Set<string>();
    for (const asset of assets) {
      expect(asset.assetPath.startsWith('/models/')).toBe(true);
      expect(/\.(glb|gltf)$/i.test(asset.assetPath)).toBe(true);
      expect(/\/animations\//i.test(asset.assetPath)).toBe(false);
      expect(asset.categoryLabel).toBe(catalog.ASSET_CATEGORY_LABELS_CN[asset.category]);
      expect(ids.has(asset.id)).toBe(false);
      ids.add(asset.id);
    }
  });

  it('serves GET, HEAD, and 405 Method Not Allowed on /__authoring/assets', async () => {
    const { debug, fsp, path, os } = await loadTestDeps();
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'fw-asset-cat-'));
    try {
      const modelsDir = path.join(tmpDir, 'models');
      await fsp.mkdir(path.join(modelsDir, 'KayKit_Prototype_Bits/Assets/gltf'), {
        recursive: true,
      });
      await fsp.mkdir(path.join(modelsDir, 'KayKit_Adventurers/Animations/gltf'), {
        recursive: true,
      });
      await fsp.mkdir(path.join(modelsDir, 'KayKit_Skeletons/characters'), { recursive: true });

      await fsp.writeFile(
        path.join(modelsDir, 'KayKit_Prototype_Bits/Assets/gltf/Wall_A.gltf'),
        '{}',
      );
      await fsp.writeFile(
        path.join(modelsDir, 'KayKit_Adventurers/Animations/gltf/Rig_Medium.glb'),
        '',
      );
      await fsp.writeFile(
        path.join(modelsDir, 'KayKit_Skeletons/characters/Skeleton_Rogue.glb'),
        '',
      );

      const state = debug.createDebugState('test');
      const getEx = createMockHttpExchange('GET', '/__authoring/assets');
      const handled = await debug.handleAuthoringEndpoint(
        getEx.req,
        getEx.res,
        tmpDir,
        path.join(tmpDir, 'authored'),
        state,
        modelsDir,
      );
      expect(handled).toBe(true);
      const getOut = getEx.readResponse();
      expect(getOut.statusCode).toBe(200);
      const parsed = JSON.parse(getOut.body) as AssetCatalogResponse;
      expect(parsed.ok).toBe(true);
      expect(parsed.assets).toEqual([
        {
          id: 'prototype/Wall_A',
          name: 'Wall_A',
          category: 'prototype',
          categoryLabel: 'KayKit 原型积木',
          assetPath: '/models/KayKit_Prototype_Bits/Assets/gltf/Wall_A.gltf',
        },
        {
          id: 'skeletons/Skeleton_Rogue',
          name: 'Skeleton_Rogue',
          category: 'skeletons',
          categoryLabel: '骷髅与怪物',
          assetPath: '/models/KayKit_Skeletons/characters/Skeleton_Rogue.glb',
        },
      ]);

      const headEx = createMockHttpExchange('HEAD', '/__authoring/assets');
      await debug.handleAuthoringEndpoint(
        headEx.req,
        headEx.res,
        tmpDir,
        path.join(tmpDir, 'authored'),
        state,
        modelsDir,
      );
      expect(headEx.readResponse().statusCode).toBe(200);
      expect(headEx.readResponse().body).toBe('');

      const postEx = createMockHttpExchange('POST', '/__authoring/assets');
      await debug.handleAuthoringEndpoint(
        postEx.req,
        postEx.res,
        tmpDir,
        path.join(tmpDir, 'authored'),
        state,
        modelsDir,
      );
      expect(postEx.readResponse().statusCode).toBe(405);
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('verifies every allowlisted runtime asset exists on disk and excludes obsolete cloud PNGs and dead grass assets', async () => {
    const { plugin, fs, path, nodeUrl } = await loadTestDeps();
    const here = path.dirname(nodeUrl.fileURLToPath(import.meta.url));
    const repoRoot = path.resolve(here, '../../../..');
    const entries = plugin.collectAllowedRuntimeAssets(repoRoot, repoRoot);
    expect(entries.length).toBeGreaterThan(100);
    for (const entry of entries) {
      expect(fs.existsSync(entry.src)).toBe(true);
      expect(entry.destRel.startsWith('assets/textures/clouds/')).toBe(false);
      expect(entry.destRel.includes('meadow_short_grass_v1')).toBe(false);
      expect(entry.destRel).not.toBe('assets/textures/grass/cards_alpha.png');
    }
  });
});
