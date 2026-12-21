import fs from 'node:fs';
import fsp from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Plugin, ViteDevServer } from 'vite-plus';
import {
  handleAssetCatalogEndpoint,
  type AssetCatalogCategory,
  type AssetCatalogResponse,
  type DiscoveredModelAsset,
} from './asset-catalog-endpoint.ts';
import {
  createDebugState,
  handleAuthoringEndpoint,
  handleDebugEndpoint,
  resolveSafeSubpath,
} from './debug-endpoints.ts';
import { transformTakramWebgpuCompat } from './takram-compat-plugin.ts';

export type { AssetCatalogCategory, AssetCatalogResponse, DiscoveredModelAsset };
export { handleAssetCatalogEndpoint };

const MIME_TYPES: Record<string, string> = {
  '.ktx2': 'image/ktx2',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.otf': 'font/otf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.wasm': 'application/wasm',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

const TREE_BASE =
  'assets/environment/trees/families/evergreen_broadleaf_v1/b388bf77c0d7f53d936f421c292b1bc741e01ba2069482073b43df70cacb090b';

const FOLIAGE_FAMILIES = [
  'forest_fern_broadleaf_v1/df5a4dbb943a8c7801a885ffcd7460a375d3ac0023d3b6327114dbe7db27f7b8',
  'meadow_flower_accent_v1/9d2e0a5f08f1cbe2c4a92ebc3fa0e4bca71c33da7aa452f7b577d01f2b29c509',
  'meadow_seed_grass_v1/dffd886adfd7f604e86608b3e3d377aa9fc174ad927b3b520bb1f44aae499a7f',
  'meadow_short_grass_v1/04330fd741e0a59ae1286dfd1d621ef8c48fa6b3d7a0e015aaf9d4fa232d6377',
  'woodland_low_shrub_v1/b2cae791f155480fb215d8519218699b0ad21d6eb6fde8aa4b235e926aecad6a',
] as const;

const ROCK_BASE =
  'assets/environment/vegetation/families/rock_moss_set_01_v1/d3c3767a5518d1b7c56652b49e18189d2ba5ab6f5a8ae55734a08c0b59bb77e4';

async function serveStaticRoot(
  req: IncomingMessage,
  res: ServerResponse,
  prefix: string,
  rootDir: string,
): Promise<boolean> {
  const pathname = (req.url ?? '/').split('?')[0] ?? '/';
  if (!pathname.startsWith(prefix)) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.end('Method Not Allowed');
    return true;
  }
  const targetPath = resolveSafeSubpath(rootDir, pathname.slice(prefix.length));
  if (!targetPath) {
    res.statusCode = 403;
    res.end('Forbidden');
    return true;
  }
  let stat: fs.Stats;
  try {
    stat = await fsp.stat(targetPath);
  } catch {
    res.statusCode = 404;
    res.end('Not Found');
    return true;
  }
  if (!stat.isFile()) {
    res.statusCode = 404;
    res.end('Not Found');
    return true;
  }
  const ext = path.extname(targetPath).toLowerCase();
  res.statusCode = 200;
  res.setHeader('Content-Type', MIME_TYPES[ext] ?? 'application/octet-stream');
  res.setHeader('Content-Length', String(stat.size));
  if (ext === '.json') res.setHeader('Cache-Control', 'no-cache');
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }
  fs.createReadStream(targetPath).pipe(res);
  return true;
}

export function collectAllowedRuntimeAssets(
  repoRoot: string,
  webRoot: string,
): Array<{ src: string; destRel: string }> {
  const entries: Array<{ src: string; destRel: string }> = [];
  const add = (repoRel: string): void => {
    entries.push({ src: path.join(repoRoot, repoRel), destRel: repoRel });
  };

  add('assets/textures/terrain/terrain_albedo_array.ktx2');
  add('assets/textures/terrain/terrain_normal_roughness_array.ktx2');
  for (const f of [
    'weather_base_512_rgba8.png',
    'shape_noise_atlas_128_rgba8.png',
    'detail_noise_atlas_64_rgba8.png',
    'curl_noise_128_rg8.png',
    'blue_noise_128_r8.png',
  ]) {
    add(`assets/textures/clouds/${f}`);
  }
  add('assets/textures/grass/cards_alpha.png');

  add(`${TREE_BASE}/tree-family-manifest.json`);
  for (const t of [
    'bark_albedo',
    'bark_normal_roughness',
    'leaf_albedo',
    'leaf_normal_roughness',
  ]) {
    add(`${TREE_BASE}/textures/${t}.ktx2`);
  }
  for (let i = 1; i <= 6; i++) {
    const v = `variant_0${i}`;
    add(`${TREE_BASE}/textures/impostors/${v}/impostor_albedo.ktx2`);
    add(`${TREE_BASE}/textures/impostors/${v}/impostor_normal_roughness.ktx2`);
    for (const lod of ['lod0', 'lod1', 'lod2', 'impostor']) {
      add(`${TREE_BASE}/variants/${v}/${lod}.glb`);
    }
  }

  for (const family of FOLIAGE_FAMILIES) {
    const base = `assets/environment/vegetation/families/${family}`;
    add(`${base}/textures/atlas_albedo.ktx2`);
    add(`${base}/textures/atlas_normal_roughness.ktx2`);
    for (let i = 1; i <= 6; i++) {
      add(`${base}/prototypes/variant_0${i}-near.glb`);
      add(`${base}/prototypes/variant_0${i}-mid.glb`);
    }
  }

  for (let i = 1; i <= 6; i++) {
    add(`${ROCK_BASE}/prototypes/rock_0${i}-near.glb`);
    add(`${ROCK_BASE}/prototypes/rock_0${i}-mid.glb`);
  }
  for (const suffix of ['diff', 'nor_gl', 'rough']) {
    add(`${ROCK_BASE}/source/textures/rock_moss_set_01_${suffix}_1k.jpg`);
  }

  add('models/KayKit_Adventurers_2.0_FREE/Characters/gltf/Knight.glb');
  add('models/KayKit_Adventurers_2.0_FREE/Characters/gltf/knight_texture.png');
  for (const w of [
    'bow_withString',
    'crossbow_2handed',
    'dagger',
    'staff',
    'sword_1handed',
    'sword_2handed',
    'arrow_bow',
    'arrow_crossbow',
  ]) {
    add(`models/KayKit_Adventurers_2.0_FREE/Assets/gltf/${w}.gltf`);
    add(`models/KayKit_Adventurers_2.0_FREE/Assets/gltf/${w}.bin`);
  }
  for (const tex of ['knight_texture', 'mage_texture', 'ranger_texture', 'rogue_texture']) {
    add(`models/KayKit_Adventurers_2.0_FREE/Assets/gltf/${tex}.png`);
  }
  for (const anim of [
    'Rig_Medium_General',
    'Rig_Medium_MovementBasic',
    'Rig_Medium_MovementAdvanced',
    'Rig_Medium_CombatMelee',
    'Rig_Medium_CombatRanged',
  ]) {
    add(`models/KayKit_Character_Animations_1.1/Animations/gltf/Rig_Medium/${anim}.glb`);
  }

  add('models/KayKit_Skeletons_1.1_FREE/characters/gltf/Skeleton_Warrior.glb');
  add('models/KayKit_Skeletons_1.1_FREE/characters/gltf/skeleton_texture.png');
  for (const s of ['Skeleton_Blade', 'Skeleton_Shield_Small_A']) {
    add(`models/KayKit_Skeletons_1.1_FREE/assets/gltf/${s}.gltf`);
    add(`models/KayKit_Skeletons_1.1_FREE/assets/gltf/${s}.bin`);
  }
  add('models/KayKit_Skeletons_1.1_FREE/assets/gltf/skeleton_texture.png');

  for (const bit of [
    'Pillar_A',
    'Pillar_B',
    'Wall',
    'Wall_Half',
    'Wall_Decorated',
    'Floor',
    'Floor_Dirt',
    'Primitive_Pillar',
  ]) {
    add(`models/KayKit_Prototype_Bits_1.1_FREE/Assets/gltf/${bit}.gltf`);
    add(`models/KayKit_Prototype_Bits_1.1_FREE/Assets/gltf/${bit}.bin`);
  }
  add('models/KayKit_Prototype_Bits_1.1_FREE/Assets/gltf/prototypebits_texture.png');

  const decoDir = path.join(
    repoRoot,
    'models/KayKit_Medieval_Hexagon_Pack_1.0_FREE/Assets/gltf/decoration',
  );
  if (fs.existsSync(decoDir)) {
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile() && /\.(gltf|bin|png)$/i.test(entry.name)) {
          entries.push({
            src: full,
            destRel: path.relative(repoRoot, full).split(path.sep).join('/'),
          });
        }
      }
    };
    walk(decoDir);
  }

  const basisRoot = resolveBasisRoot(webRoot);
  entries.push(
    { src: path.join(basisRoot, 'basis_transcoder.js'), destRel: 'basis/basis_transcoder.js' },
    { src: path.join(basisRoot, 'basis_transcoder.wasm'), destRel: 'basis/basis_transcoder.wasm' },
  );
  return entries;
}

function tryResolveModulePath(resolver: NodeJS.Require, specifier: string): string | null {
  try {
    return resolver.resolve(specifier);
  } catch {
    return null;
  }
}

export function resolveBasisRoot(projectRoot: string): string {
  const anchors = [
    path.join(projectRoot, 'packages/engine/package.json'),
    path.join(projectRoot, 'package.json'),
  ];
  for (const anchor of anchors) {
    if (!fs.existsSync(anchor)) continue;
    const resolver = createRequire(anchor);
    const directTranscoder = tryResolveModulePath(
      resolver,
      'three/examples/jsm/libs/basis/basis_transcoder.js',
    );
    if (directTranscoder) {
      return path.dirname(directTranscoder);
    }
    const threePackageJson = tryResolveModulePath(resolver, 'three/package.json');
    if (threePackageJson) {
      return path.join(path.dirname(threePackageJson), 'examples/jsm/libs/basis');
    }
    const threeEntry = tryResolveModulePath(resolver, 'three');
    if (threeEntry) {
      return path.resolve(path.dirname(threeEntry), '..', 'examples/jsm/libs/basis');
    }
  }
  const engineDirect = path.join(
    projectRoot,
    'packages/engine/node_modules/three/examples/jsm/libs/basis',
  );
  if (fs.existsSync(engineDirect)) return engineDirect;
  return path.join(projectRoot, 'node_modules/three/examples/jsm/libs/basis');
}

export function freeWorldAssetsAndDebugPlugin(): Plugin {
  const projectRoot = path.resolve(import.meta.dirname, '..');
  const assetsRoot = path.join(projectRoot, 'assets');
  const modelsRoot = path.join(projectRoot, 'models');
  const authoredDir = path.join(projectRoot, 'packages/shared/src/data/authored');

  const debugState = createDebugState('dev');
  let outDir = path.join(projectRoot, 'dist');

  return {
    name: 'free-world-assets-and-debug',
    enforce: 'pre',
    transform(code, id) {
      return transformTakramWebgpuCompat(code, id);
    },
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
      debugState.mode = config.mode || 'dev';
    },
    configureServer(server: ViteDevServer) {
      server.middlewares.use((req, res, next) => {
        void (async () => {
          if (
            await handleAuthoringEndpoint(
              req,
              res,
              projectRoot,
              authoredDir,
              debugState,
              modelsRoot,
            )
          )
            return;
          if (await handleDebugEndpoint(req, res, debugState)) return;
          if (await serveStaticRoot(req, res, '/assets/', assetsRoot)) return;
          if (await serveStaticRoot(req, res, '/models/', modelsRoot)) return;
          if (await serveStaticRoot(req, res, '/basis/', resolveBasisRoot(projectRoot))) return;
          next();
        })().catch(next);
      });
    },
    async writeBundle() {
      const assets = collectAllowedRuntimeAssets(projectRoot, projectRoot);
      const missing = assets.filter((item) => !fs.existsSync(item.src)).map((i) => i.destRel);
      if (missing.length > 0) {
        throw new Error(
          `[free-world-assets] Missing ${missing.length} allowlisted runtime assets:\n${missing.join('\n')}`,
        );
      }
      for (const item of assets) {
        const dest = path.join(outDir, item.destRel);
        await fsp.mkdir(path.dirname(dest), { recursive: true });
        await fsp.copyFile(item.src, dest);
      }
      const headersContent = [
        '/*.ktx2',
        '  Content-Type: image/ktx2',
        '  Cache-Control: public, max-age=86400',
        '',
        '/*.glb',
        '  Content-Type: model/gltf-binary',
        '  Cache-Control: public, max-age=86400',
        '',
        '/*.gltf',
        '  Content-Type: model/gltf+json',
        '  Cache-Control: public, max-age=86400',
        '',
        '/*.wasm',
        '  Content-Type: application/wasm',
        '  Cache-Control: public, max-age=86400',
        '',
        '/assets/index-*.js',
        '  Cache-Control: public, max-age=31536000, immutable',
        '',
        '/assets/studio-*.js',
        '  Cache-Control: public, max-age=31536000, immutable',
        '',
        '/assets/bootstrap-*.js',
        '  Cache-Control: public, max-age=31536000, immutable',
        '',
        '/assets/bootstrap-*.css',
        '  Cache-Control: public, max-age=31536000, immutable',
        '',
        '/assets/index-*.css',
        '  Cache-Control: public, max-age=31536000, immutable',
        '',
        '/assets/editor-shell-*.js',
        '  Cache-Control: public, max-age=31536000, immutable',
        '',
        '/assets/terrain.worker-*.js',
        '  Cache-Control: public, max-age=31536000, immutable',
        '',
        '/assets/basis_transcoder-*',
        '  Cache-Control: public, max-age=31536000, immutable',
        '',
        '/*.json',
        '  Cache-Control: no-cache',
        '',
      ].join('\n');
      await fsp.writeFile(path.join(outDir, '_headers'), headersContent, 'utf8');
    },
  };
}
