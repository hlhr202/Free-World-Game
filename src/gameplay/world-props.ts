import {
  Box3,
  BoxGeometry,
  Color,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshPhysicalMaterial,
  PlaneGeometry,
  Quaternion,
  SphereGeometry,
  Vector3,
  type BufferGeometry,
  type Object3D,
} from 'three/webgpu';
import type { z } from 'zod';
import type { AssetRegistry } from '../core/asset-registry';
import type { DocumentStore } from '../core/document-store';
import { DEFAULT_PREFABS_CATALOG } from '../data/prefabs';
import type { RockInstanceMetadata } from '../rendering/foliage/sparse-foliage';
import type { LevelDocument, LevelInstance } from '../schemas/level';
import type {
  PrefabConcreteSpecSchema,
  PrefabMaterialSpec,
  PrefabsCatalog,
  PrimitiveMeshSpec,
  TransformSpec,
} from '../schemas/prefab';
import type { BeaconMaterialLike } from './encounter/encounter-system';

export const PILLAR_MODEL_URL = '/models/KayKit_Prototype_Bits_1.1_FREE/Assets/gltf/Pillar_A.gltf';
export const BROKEN_WALL_MODEL_URL =
  '/models/KayKit_Prototype_Bits_1.1_FREE/Assets/gltf/Wall_Decorated.gltf';
export const ROCK_MODEL_URL =
  '/models/KayKit_Medieval_Hexagon_Pack_1.0_FREE/Assets/gltf/decoration/nature/rock_single_A.gltf';
export const COLLISION_GROUP_STATIC_ENV = 0x0002;

export type StaticColliderDesc =
  | {
      kind: 'cuboid';
      halfExtents: [number, number, number];
      position: [number, number, number];
      rotation?: [number, number, number, number];
    }
  | {
      kind: 'cylinder';
      radius: number;
      halfHeight: number;
      position: [number, number, number];
      rotation?: [number, number, number, number];
    }
  | {
      kind: 'ball';
      radius: number;
      position: [number, number, number];
      rotation?: [number, number, number, number];
    };

export interface WorldPropsPhysicsBridge {
  registerStaticCollider(id: string, desc: StaticColliderDesc, groups: number): number;
  unregisterCollider(handle: number): void;
}

type ConcreteSpec = z.infer<typeof PrefabConcreteSpecSchema>;

interface ResolvedPrefabNode {
  prefabId: string;
  colliderMode: 'auto' | 'none';
  spec: ConcreteSpec;
  children: Array<{ id: string; transform: TransformSpec; node: ResolvedPrefabNode }>;
}

function buildPrimitiveGeometry(mesh: PrimitiveMeshSpec): BufferGeometry {
  if (mesh.kind === 'Box') return new BoxGeometry(...mesh.size);
  if (mesh.kind === 'Cylinder')
    return new CylinderGeometry(mesh.radius, mesh.radius, mesh.height, 20);
  if (mesh.kind === 'Sphere') return new SphereGeometry(mesh.radius, 24, 16);
  const geo = new PlaneGeometry(...mesh.size);
  geo.rotateX(-Math.PI / 2);
  return geo;
}

function buildPrefabMaterial(spec: PrefabMaterialSpec): MeshPhysicalMaterial {
  const mat = new MeshPhysicalMaterial({
    color: new Color(spec.baseColorSrgba.red, spec.baseColorSrgba.green, spec.baseColorSrgba.blue),
    roughness: spec.roughness,
    metalness: spec.metallic,
    clearcoat: spec.clearcoat,
    clearcoatRoughness: spec.clearcoatRoughness,
    reflectivity: spec.reflectance,
    side: spec.baseColorSrgba.alpha < 1 ? DoubleSide : undefined,
    transparent: spec.baseColorSrgba.alpha < 1,
    opacity: spec.baseColorSrgba.alpha,
  });
  if (spec.emissiveLinearRgba) {
    mat.emissive.setRGB(
      spec.emissiveLinearRgba[0],
      spec.emissiveLinearRgba[1],
      spec.emissiveLinearRgba[2],
    );
    mat.emissiveIntensity = 1.0;
  }
  return mat;
}

function getPrimitiveExtents(mesh: PrimitiveMeshSpec): [number, number, number] {
  if (mesh.kind === 'Box') return [...mesh.size];
  if (mesh.kind === 'Cylinder') return [mesh.radius * 2, mesh.height, mesh.radius * 2];
  if (mesh.kind === 'Plane') return [mesh.size[0], 0.04, mesh.size[1]];
  return [mesh.radius * 2, mesh.radius * 2, mesh.radius * 2];
}

function fitModelToExtents(model: Object3D, targetSize: [number, number, number]): Object3D {
  const wrapper = new Group();
  const clone = model.clone(true);
  clone.traverse((obj) => {
    const m = obj as Mesh;
    if (m.isMesh) {
      m.castShadow = true;
      m.receiveShadow = true;
    }
  });
  const box = new Box3().setFromObject(clone);
  const size = box.getSize(new Vector3());
  const center = box.getCenter(new Vector3());
  const sx = size.x > 1e-4 ? targetSize[0] / size.x : 1;
  const sy = size.y > 1e-4 ? targetSize[1] / size.y : 1;
  const sz = size.z > 1e-4 ? targetSize[2] / size.z : 1;
  clone.scale.set(sx, sy, sz);
  clone.position.set(-center.x * sx, -center.y * sy, -center.z * sz);
  wrapper.add(clone);
  return wrapper;
}

export class WorldPropsSystem {
  readonly group = new Group();
  private readonly props = new Map<string, { root: Group; colliderHandles: number[] }>();
  private readonly rockColliders: number[] = [];
  private readonly beaconMaterials: BeaconMaterialLike[] = [];
  private readonly modelScenes = new Map<string, Object3D>();

  private physics: WorldPropsPhysicsBridge | null;
  private sampleTerrainHeight: ((x: number, z: number) => number) | null;
  private usePrimitiveFallback: boolean;
  private prefabsCatalog: PrefabsCatalog;
  private lastLevel: LevelDocument | null = null;
  private lastRockMetadata: readonly RockInstanceMetadata[] = [];
  private storeUnsubscribe: (() => void) | null = null;
  private disposed = false;

  constructor(
    options: {
      physics?: WorldPropsPhysicsBridge | null;
      sampleTerrainHeight?: (x: number, z: number) => number;
      usePrimitiveFallback?: boolean;
      prefabs?: PrefabsCatalog;
    } = {},
  ) {
    this.group.name = 'WorldPropsSystem';
    this.physics = options.physics ?? null;
    this.sampleTerrainHeight = options.sampleTerrainHeight ?? null;
    this.usePrimitiveFallback = options.usePrimitiveFallback ?? false;
    this.prefabsCatalog = options.prefabs ?? DEFAULT_PREFABS_CATALOG;
  }

  setPhysicsBridge(physics: WorldPropsPhysicsBridge | null): void {
    this.physics = physics;
    if (this.lastLevel) this.syncFromLevel(this.lastLevel, this.prefabsCatalog);
    if (this.lastRockMetadata.length > 0) this.syncRockMetadata(this.lastRockMetadata);
  }

  setTerrainSampler(sampler: ((x: number, z: number) => number) | null): void {
    this.sampleTerrainHeight = sampler;
    if (this.lastLevel) this.syncFromLevel(this.lastLevel, this.prefabsCatalog);
  }

  setUsePrimitiveFallback(enabled: boolean): void {
    if (this.usePrimitiveFallback === enabled) return;
    this.usePrimitiveFallback = enabled;
    if (this.lastLevel) this.syncFromLevel(this.lastLevel, this.prefabsCatalog);
  }

  async loadAssets(assets: AssetRegistry): Promise<void> {
    if (this.disposed) return;
    const entries: Array<[string, string]> = [
      ['scene/pillar', PILLAR_MODEL_URL],
      ['scene/broken_wall', BROKEN_WALL_MODEL_URL],
      ['scene/rock', ROCK_MODEL_URL],
    ];
    await Promise.all(
      entries.map(async ([prefabId, url]) => {
        try {
          const gltf = await assets.loadGltf(url);
          if (!this.disposed) this.modelScenes.set(prefabId, gltf.scene);
        } catch {
          // Primitive fallback remains active if external model fails to load.
        }
      }),
    );
    if (!this.disposed && !this.usePrimitiveFallback && this.lastLevel) {
      this.syncFromLevel(this.lastLevel, this.prefabsCatalog);
    }
  }

  syncFromLevel(level: LevelDocument, prefabs: PrefabsCatalog = this.prefabsCatalog): void {
    if (this.disposed) return;
    this.lastLevel = level;
    this.prefabsCatalog = prefabs;
    this.clearProps();
    for (const inst of level.instances) this.instantiateLevelProp(inst);
  }

  subscribeDocumentStore(store: DocumentStore): () => void {
    this.storeUnsubscribe?.();
    let prevRev = store.getState().domains.level.revision;
    let prevPrefabsRev = store.getState().domains.prefabs.revision;
    const unsubscribe = store.subscribe((state) => {
      const rev = state.domains.level.revision;
      const pRev = state.domains.prefabs.revision;
      if (rev !== prevRev || pRev !== prevPrefabsRev) {
        prevRev = rev;
        prevPrefabsRev = pRev;
        this.syncFromLevel(state.getEffectiveState('level'), state.getEffectiveState('prefabs'));
      }
    });
    this.storeUnsubscribe = unsubscribe;
    return unsubscribe;
  }

  syncRockMetadata(rocks: readonly RockInstanceMetadata[]): void {
    this.lastRockMetadata = rocks;
    this.clearRockColliders();
    if (!this.physics) return;
    const quat = new Quaternion();
    const up = new Vector3(0, 1, 0);
    for (const rock of rocks) {
      quat.setFromAxisAngle(up, rock.yawRadians);
      this.rockColliders.push(
        this.physics.registerStaticCollider(
          rock.id,
          {
            kind: 'cuboid',
            halfExtents: [...rock.halfExtents],
            position: [
              rock.position[0],
              rock.position[1] + rock.halfExtents[1] * 0.5,
              rock.position[2],
            ],
            rotation: [quat.x, quat.y, quat.z, quat.w],
          },
          COLLISION_GROUP_STATIC_ENV,
        ),
      );
    }
  }

  getBeaconMaterials(): readonly BeaconMaterialLike[] {
    return this.beaconMaterials;
  }

  getPropObject(instanceId: string): Group | null {
    return this.props.get(instanceId)?.root ?? null;
  }

  getInstantiatedIds(): string[] {
    return Array.from(this.props.keys());
  }

  private resolvePrefab(prefabId: string, visited = new Set<string>()): ResolvedPrefabNode | null {
    if (visited.has(prefabId)) return null;
    visited.add(prefabId);
    const def = this.prefabsCatalog.prefabs[prefabId];
    if (!def) return null;

    let baseDef: ResolvedPrefabNode | null = null;
    let spec: ConcreteSpec | null = null;
    if (def.source.kind === 'Concrete') {
      spec = def.source.spec;
    } else {
      baseDef = this.resolvePrefab(def.source.basePrefab, visited);
      if (!baseDef) return null;
      spec = baseDef.spec;
    }

    const removed = new Set(def.removedChildren ?? []);
    const childMap = new Map<
      string,
      { id: string; transform: TransformSpec; node: ResolvedPrefabNode }
    >();
    for (const ch of baseDef?.children ?? []) {
      if (!removed.has(ch.id)) childMap.set(ch.id, { ...ch });
    }
    for (const ch of def.children ?? []) {
      if (removed.has(ch.id)) continue;
      const node = this.resolvePrefab(ch.prefab, new Set(visited));
      if (node) childMap.set(ch.id, { id: ch.id, transform: ch.transform, node });
    }
    for (const ov of def.childOverrides ?? []) {
      const existing = childMap.get(ov.target);
      if (existing && ov.transform) existing.transform = ov.transform;
    }
    return {
      prefabId,
      colliderMode: def.colliderMode,
      spec,
      children: Array.from(childMap.values()),
    };
  }

  private instantiateLevelProp(inst: LevelInstance): void {
    const resolved = this.resolvePrefab(inst.prefab);
    if (!resolved) return;
    const root = new Group();
    root.name = inst.id;
    root.userData.instanceId = inst.id;
    root.userData.prefabId = inst.prefab;

    const [tx, ty, tz] = inst.transform.translation;
    const worldY =
      resolved.spec.placement?.kind === 'TerrainGrounded' && this.sampleTerrainHeight
        ? this.sampleTerrainHeight(tx, tz) + resolved.spec.placement.yOffset
        : ty;
    root.position.set(tx, worldY, tz);
    root.quaternion.set(
      inst.transform.rotation.x,
      inst.transform.rotation.y,
      inst.transform.rotation.z,
      inst.transform.rotation.w,
    );
    root.scale.set(...inst.transform.scale);

    const colliderHandles: number[] = [];
    this.buildNodeRecursive(
      inst.id,
      resolved,
      root,
      new Vector3(tx, worldY, tz),
      root.quaternion,
      root.scale,
      colliderHandles,
    );
    this.group.add(root);
    this.props.set(inst.id, { root, colliderHandles });
  }

  private buildNodeRecursive(
    nodeId: string,
    node: ResolvedPrefabNode,
    parentGroup: Group,
    worldPos: Vector3,
    worldQuat: Quaternion,
    worldScale: Vector3,
    colliderHandles: number[],
  ): void {
    const body = node.spec.body;
    if (body.kind === 'Primitive') {
      const modelScene = !this.usePrimitiveFallback
        ? this.modelScenes.get(node.prefabId)
        : undefined;
      if (modelScene) {
        parentGroup.add(fitModelToExtents(modelScene, getPrimitiveExtents(body.mesh)));
      } else {
        const mat = buildPrefabMaterial(body.material);
        const mesh = new Mesh(buildPrimitiveGeometry(body.mesh), mat);
        mesh.castShadow = body.mesh.kind !== 'Plane';
        mesh.receiveShadow = true;
        parentGroup.add(mesh);
        if (
          node.spec.semantic?.kind === 'SceneElement' &&
          node.spec.semantic.role === 'EmissiveBeacon'
        ) {
          this.beaconMaterials.push(mat);
        }
      }
      if (node.colliderMode !== 'none' && this.physics) {
        const desc = this.createColliderDesc(body.mesh, worldPos, worldQuat, worldScale);
        colliderHandles.push(
          this.physics.registerStaticCollider(nodeId, desc, COLLISION_GROUP_STATIC_ENV),
        );
      }
    }

    for (const child of node.children) {
      const childGroup = new Group();
      childGroup.name = `${nodeId}/${child.id}`;
      childGroup.position.set(...child.transform.translation);
      childGroup.quaternion.set(
        child.transform.rotation.x,
        child.transform.rotation.y,
        child.transform.rotation.z,
        child.transform.rotation.w,
      );
      childGroup.scale.set(...child.transform.scale);
      parentGroup.add(childGroup);
      const cPos = childGroup.position
        .clone()
        .multiply(worldScale)
        .applyQuaternion(worldQuat)
        .add(worldPos);
      const cQuat = worldQuat.clone().multiply(childGroup.quaternion);
      const cScale = worldScale.clone().multiply(childGroup.scale);
      this.buildNodeRecursive(
        `${nodeId}/${child.id}`,
        child.node,
        childGroup,
        cPos,
        cQuat,
        cScale,
        colliderHandles,
      );
    }
  }

  private createColliderDesc(
    mesh: PrimitiveMeshSpec,
    pos: Vector3,
    quat: Quaternion,
    scale: Vector3,
  ): StaticColliderDesc {
    const position: [number, number, number] = [pos.x, pos.y, pos.z];
    const rotation: [number, number, number, number] = [quat.x, quat.y, quat.z, quat.w];
    const sx = Math.abs(scale.x);
    const sy = Math.abs(scale.y);
    const sz = Math.abs(scale.z);
    if (mesh.kind === 'Box') {
      return {
        kind: 'cuboid',
        halfExtents: [mesh.size[0] * 0.5 * sx, mesh.size[1] * 0.5 * sy, mesh.size[2] * 0.5 * sz],
        position,
        rotation,
      };
    }
    if (mesh.kind === 'Cylinder') {
      return {
        kind: 'cylinder',
        radius: mesh.radius * Math.max(sx, sz),
        halfHeight: mesh.height * 0.5 * sy,
        position,
        rotation,
      };
    }
    if (mesh.kind === 'Sphere') {
      return { kind: 'ball', radius: mesh.radius * Math.max(sx, sy, sz), position };
    }
    return {
      kind: 'cuboid',
      halfExtents: [mesh.size[0] * 0.5 * sx, 0.02 * sy, mesh.size[1] * 0.5 * sz],
      position,
      rotation,
    };
  }

  private clearProps(): void {
    for (const entry of this.props.values()) {
      this.group.remove(entry.root);
      if (this.physics) {
        for (const h of entry.colliderHandles) this.physics.unregisterCollider(h);
      }
    }
    this.props.clear();
    this.beaconMaterials.length = 0;
  }

  private clearRockColliders(): void {
    if (this.physics) {
      for (const h of this.rockColliders) this.physics.unregisterCollider(h);
    }
    this.rockColliders.length = 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.storeUnsubscribe?.();
    this.storeUnsubscribe = null;
    this.clearProps();
    this.clearRockColliders();
    this.modelScenes.clear();
  }
}
