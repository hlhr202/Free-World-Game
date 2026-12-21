import { BoxGeometry, Group, Mesh, MeshBasicMaterial } from 'three/webgpu';
import {
  DEFAULT_LEVEL_DOCUMENT,
  DEFAULT_PREFABS_CATALOG,
  type LevelDocument,
  type PrefabsCatalog,
} from '@free-world/shared';
import { describe, expect, it } from 'vite-plus/test';
import type { AssetRegistry } from '../core/asset-registry';
import {
  WorldPropsSystem,
  type StaticColliderDesc,
  type WorldPropsPhysicsBridge,
} from './world-props';
import { normalizeExternalAssetUrl } from './world-props-builder';

function createMockPhysicsBridge() {
  let nextHandle = 1;
  const active = new Map<number, { id: string; desc: StaticColliderDesc; groups: number }>();
  const log: Array<{ op: 'register' | 'unregister'; id?: string; handle: number }> = [];

  const bridge: WorldPropsPhysicsBridge = {
    registerStaticCollider(id, desc, groups) {
      const handle = nextHandle++;
      active.set(handle, { id, desc, groups });
      log.push({ op: 'register', id, handle });
      return handle;
    },
    unregisterCollider(handle) {
      active.delete(handle);
      log.push({ op: 'unregister', handle });
    },
  };

  return { bridge, active, log, clearLog: () => (log.length = 0) };
}

function makeLevel(
  instances: Array<
    LevelDocument['instances'][number] & {
      visible?: boolean;
      parentId?: string | null;
    }
  >,
  groups?: Array<{ id: string; name: string; parentId?: string | null; visible?: boolean }>,
): LevelDocument {
  return {
    ...DEFAULT_LEVEL_DOCUMENT,
    instances,
    ...(groups ? { groups } : {}),
  } as LevelDocument;
}

describe('WorldPropsSystem incremental diffing & ExternalScene loading', () => {
  it('updates ONLY the moved instance transform & collider without tearing down untouched props', () => {
    const phys = createMockPhysicsBridge();
    const system = new WorldPropsSystem({
      physics: phys.bridge,
      usePrimitiveFallback: true,
      prefabs: DEFAULT_PREFABS_CATALOG,
      sampleTerrainHeight: () => 2.0,
    });

    const level1 = makeLevel([
      {
        id: 'pillar-1',
        prefab: 'scene/pillar',
        transform: {
          translation: [4, 0, -6],
          rotation: { x: 0, y: 0, z: 0, w: 1 },
          scale: [1, 1, 1],
        },
      },
      {
        id: 'wall-1',
        prefab: 'scene/broken_wall',
        transform: {
          translation: [-5, 0, -8],
          rotation: { x: 0, y: 0, z: 0, w: 1 },
          scale: [1, 1, 1],
        },
      },
    ]);

    system.syncFromLevel(level1);
    const pillarGroup1 = system.getPropObject('pillar-1');
    const wallGroup1 = system.getPropObject('wall-1');
    expect(pillarGroup1).not.toBeNull();
    expect(wallGroup1).not.toBeNull();
    expect(phys.active.size).toBe(2);

    // Identical re-sync performs zero collider churn and keeps exact Group references
    phys.clearLog();
    system.syncFromLevel(level1);
    expect(phys.log).toHaveLength(0);
    expect(system.getPropObject('pillar-1')).toBe(pillarGroup1);
    expect(system.getPropObject('wall-1')).toBe(wallGroup1);

    // Move only pillar-1: wall-1 must stay completely untouched
    const level2 = makeLevel([
      {
        id: 'pillar-1',
        prefab: 'scene/pillar',
        transform: {
          translation: [12, 0, 9],
          rotation: { x: 0, y: 0.7071068, z: 0, w: 0.7071068 },
          scale: [2, 1.5, 2],
        },
      },
      level1.instances[1]!,
    ]);

    phys.clearLog();
    system.syncFromLevel(level2);
    expect(system.getPropObject('pillar-1')).toBe(pillarGroup1);
    expect(system.getPropObject('wall-1')).toBe(wallGroup1);
    expect(pillarGroup1!.position.x).toBeCloseTo(12, 5);
    expect(pillarGroup1!.position.z).toBeCloseTo(9, 5);
    expect(pillarGroup1!.scale.x).toBeCloseTo(2, 5);

    expect(phys.log.filter((e) => e.op === 'unregister')).toHaveLength(1);
    expect(phys.log.filter((e) => e.op === 'register')).toHaveLength(1);
    expect(phys.log.find((e) => e.op === 'register')?.id).toBe('pillar-1');
    expect(phys.active.size).toBe(2);

    // Delete wall-1: only wall-1 is removed
    phys.clearLog();
    system.syncFromLevel(makeLevel([level2.instances[0]!]));
    expect(system.getPropObject('pillar-1')).toBe(pillarGroup1);
    expect(system.getPropObject('wall-1')).toBeNull();
    expect(phys.log).toHaveLength(1);
    expect(phys.log[0]?.op).toBe('unregister');
    expect(phys.active.size).toBe(1);

    system.dispose();
  });

  it('honors instance visible === false and hidden parent groups by hiding mesh and unregistering colliders', () => {
    const phys = createMockPhysicsBridge();
    const system = new WorldPropsSystem({
      physics: phys.bridge,
      usePrimitiveFallback: true,
      prefabs: DEFAULT_PREFABS_CATALOG,
    });

    system.syncFromLevel(
      makeLevel(
        [
          {
            id: 'p-direct-hide',
            prefab: 'scene/pillar',
            visible: false,
            transform: {
              translation: [0, 1, 0],
              rotation: { x: 0, y: 0, z: 0, w: 1 },
              scale: [1, 1, 1],
            },
          },
          {
            id: 'p-group-child',
            prefab: 'scene/pillar',
            parentId: 'grp-ruins',
            transform: {
              translation: [3, 1, 0],
              rotation: { x: 0, y: 0, z: 0, w: 1 },
              scale: [1, 1, 1],
            },
          },
        ],
        [{ id: 'grp-ruins', name: '遗迹分组', visible: true }],
      ),
    );

    expect(system.getPropObject('p-direct-hide')?.visible).toBe(false);
    expect(system.getPropObject('p-group-child')?.visible).toBe(true);
    expect(phys.active.size).toBe(1);

    // Hide parent folder -> child hides and its collider unregisters
    system.syncFromLevel(
      makeLevel(
        [
          {
            id: 'p-direct-hide',
            prefab: 'scene/pillar',
            visible: true,
            transform: {
              translation: [0, 1, 0],
              rotation: { x: 0, y: 0, z: 0, w: 1 },
              scale: [1, 1, 1],
            },
          },
          {
            id: 'p-group-child',
            prefab: 'scene/pillar',
            parentId: 'grp-ruins',
            transform: {
              translation: [3, 1, 0],
              rotation: { x: 0, y: 0, z: 0, w: 1 },
              scale: [1, 1, 1],
            },
          },
        ],
        [{ id: 'grp-ruins', name: '遗迹分组', visible: false }],
      ),
    );

    expect(system.getPropObject('p-direct-hide')?.visible).toBe(true);
    expect(system.getPropObject('p-group-child')?.visible).toBe(false);
    expect(phys.active.size).toBe(1);
    expect(Array.from(phys.active.values())[0]?.id).toBe('p-direct-hide');

    system.dispose();
  });

  it('loads PrefabBody.ExternalScene (with or without leading /), enables shadows, tags instanceId, and fits Box3 cuboid collider', async () => {
    expect(normalizeExternalAssetUrl('models/KayKit/Tower.gltf')).toBe('/models/KayKit/Tower.gltf');
    expect(normalizeExternalAssetUrl('/models/KayKit/Tower.gltf')).toBe(
      '/models/KayKit/Tower.gltf',
    );

    const requestedUrls: string[] = [];
    const mockAssets = {
      loadGltf: async (url: string) => {
        requestedUrls.push(url);
        const scene = new Group();
        // Bottom-pivoted 2m x 4m x 3m building mesh (y spans 0..4, center = (0, 2, 0))
        const geo = new BoxGeometry(2, 4, 3);
        geo.translate(0, 2, 0);
        const mesh = new Mesh(geo, new MeshBasicMaterial());
        scene.add(mesh);
        return { scene, animations: [] };
      },
    } as unknown as AssetRegistry;

    const customPrefabs: PrefabsCatalog = {
      ...DEFAULT_PREFABS_CATALOG,
      prefabs: {
        ...DEFAULT_PREFABS_CATALOG.prefabs,
        'custom/watchtower': {
          schemaEpoch: 1,
          id: 'custom/watchtower',
          displayName: '瞭望塔',
          colliderMode: 'auto',
          source: {
            kind: 'Concrete',
            spec: {
              body: {
                kind: 'ExternalScene',
                assetPath: 'models/KayKit_Medieval_Hexagon_Pack_1.0_FREE/tower.gltf',
                sceneIndex: 0,
              },
            },
          },
        },
        'custom/banner_nocollide': {
          schemaEpoch: 1,
          id: 'custom/banner_nocollide',
          displayName: '旗帜',
          colliderMode: 'none',
          source: {
            kind: 'Concrete',
            spec: {
              body: {
                kind: 'ExternalScene',
                assetPath: '/models/KayKit_Medieval_Hexagon_Pack_1.0_FREE/banner.gltf',
                sceneIndex: 0,
              },
            },
          },
        },
      },
    };

    const phys = createMockPhysicsBridge();
    const system = new WorldPropsSystem({
      physics: phys.bridge,
      prefabs: customPrefabs,
      assets: mockAssets,
    });

    system.syncFromLevel(
      makeLevel([
        {
          id: 'tower-01',
          prefab: 'custom/watchtower',
          transform: {
            translation: [10, 5, -20],
            rotation: { x: 0, y: 0, z: 0, w: 1 },
            scale: [1, 2, 1],
          },
        },
        {
          id: 'banner-01',
          prefab: 'custom/banner_nocollide',
          transform: {
            translation: [0, 0, 0],
            rotation: { x: 0, y: 0, z: 0, w: 1 },
            scale: [1, 1, 1],
          },
        },
      ]),
      customPrefabs,
    );

    // Wait microtasks for async loadGltf resolution and incremental upgrade
    await new Promise((r) => setTimeout(r, 10));

    expect(requestedUrls).toEqual([
      '/models/KayKit_Medieval_Hexagon_Pack_1.0_FREE/tower.gltf',
      '/models/KayKit_Medieval_Hexagon_Pack_1.0_FREE/banner.gltf',
    ]);

    const towerObj = system.getPropObject('tower-01');
    expect(towerObj).not.toBeNull();
    let meshFound = false;
    towerObj!.traverse((obj) => {
      const m = obj as Mesh;
      if (m.isMesh) {
        meshFound = true;
        expect(m.castShadow).toBe(true);
        expect(m.receiveShadow).toBe(true);
        expect(m.userData.instanceId).toBe('tower-01');
      }
    });
    expect(meshFound).toBe(true);

    // Only tower-01 has colliderMode !== 'none'; banner-01 has colliderMode === 'none'
    expect(phys.active.size).toBe(1);
    const towerCol = Array.from(phys.active.values())[0]!;
    expect(towerCol.id).toBe('tower-01');
    expect(towerCol.desc.kind).toBe('cuboid');
    if (towerCol.desc.kind === 'cuboid') {
      // Base box halfExtents [1, 2, 1.5] scaled by [1, 2, 1] -> [1, 4, 1.5]
      expect(towerCol.desc.halfExtents[0]).toBeCloseTo(1, 4);
      expect(towerCol.desc.halfExtents[1]).toBeCloseTo(4, 4);
      expect(towerCol.desc.halfExtents[2]).toBeCloseTo(1.5, 4);
      // Base center (0, 2, 0) * scaleY(2) + rootY(5) -> y = 9
      expect(towerCol.desc.position[0]).toBeCloseTo(10, 4);
      expect(towerCol.desc.position[1]).toBeCloseTo(9, 4);
      expect(towerCol.desc.position[2]).toBeCloseTo(-20, 4);
    }

    system.dispose();
  });
});
