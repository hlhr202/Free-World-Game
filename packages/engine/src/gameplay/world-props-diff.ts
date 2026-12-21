import type { Quaternion, Vector3, Object3D } from 'three/webgpu';
import type {
  LevelDocument,
  LevelInstance,
  PrefabConcreteSpec,
  PrefabsCatalog,
  PrimitiveMeshSpec,
  TransformSpec,
} from '@free-world/shared';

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

export interface ResolvedPrefabNode {
  prefabId: string;
  colliderMode: 'auto' | 'none';
  spec: PrefabConcreteSpec;
  children: Array<{ id: string; transform: TransformSpec; node: ResolvedPrefabNode }>;
}

export interface ColliderBlueprint {
  nodeId: string;
  relPos: Vector3;
  relQuat: Quaternion;
  relScale: Vector3;
  shape:
    | { kind: 'primitive'; mesh: PrimitiveMeshSpec }
    | { kind: 'localBox'; center: [number, number, number]; halfExtents: [number, number, number] };
}

export interface ExternalGltfEntry {
  scene: Object3D;
  scenes?: readonly Object3D[];
}

interface LevelGroupLike {
  id: string;
  parentId?: string | null;
  visible?: boolean;
}

export function normalizeExternalAssetUrl(assetPath: string): string {
  const trimmed = assetPath.trim().replace(/\\/g, '/');
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `/${trimmed.replace(/^\/+/, '')}`;
}

export function isInstanceEffectivelyVisible(inst: LevelInstance, level: LevelDocument): boolean {
  const meta = inst as { visible?: boolean; parentId?: string | null };
  if (meta.visible === false) return false;
  const groups = (level as { groups?: readonly LevelGroupLike[] }).groups;
  if (!meta.parentId || !Array.isArray(groups) || groups.length === 0) return true;

  const byId = new Map<string, LevelGroupLike>();
  for (const g of groups) byId.set(g.id, g);

  const visited = new Set<string>();
  let currId: string | null | undefined = meta.parentId;
  while (currId && !visited.has(currId)) {
    visited.add(currId);
    const grp = byId.get(currId);
    if (!grp) break;
    if (grp.visible === false) return false;
    currId = grp.parentId;
  }
  return true;
}

export function resolvePrefabTree(
  prefabId: string,
  catalog: PrefabsCatalog,
  visited = new Set<string>(),
): ResolvedPrefabNode | null {
  if (visited.has(prefabId)) return null;
  visited.add(prefabId);
  const def = catalog.prefabs[prefabId];
  if (!def) return null;

  let baseDef: ResolvedPrefabNode | null = null;
  let spec: PrefabConcreteSpec | null = null;
  if (def.source.kind === 'Concrete') {
    spec = def.source.spec;
  } else {
    baseDef = resolvePrefabTree(def.source.basePrefab, catalog, visited);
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
    const node = resolvePrefabTree(ch.prefab, catalog, new Set(visited));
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

export function collectExternalSceneUrls(
  node: ResolvedPrefabNode,
  out = new Set<string>(),
): Set<string> {
  if (node.spec.body.kind === 'ExternalScene') {
    out.add(normalizeExternalAssetUrl(node.spec.body.assetPath));
  }
  for (const ch of node.children) collectExternalSceneUrls(ch.node, out);
  return out;
}

export function computePrefabStructureSignature(
  node: ResolvedPrefabNode,
  usePrimitiveFallback: boolean,
  hasBuiltinModel: (prefabId: string) => boolean,
  hasExternalScene: (url: string) => boolean,
): string {
  const serializeNode = (n: ResolvedPrefabNode): unknown => {
    const body = n.spec.body;
    const assetState =
      body.kind === 'Primitive'
        ? !usePrimitiveFallback && hasBuiltinModel(n.prefabId)
        : body.kind === 'ExternalScene'
          ? !usePrimitiveFallback && hasExternalScene(normalizeExternalAssetUrl(body.assetPath))
          : false;
    return {
      id: n.prefabId,
      cm: n.colliderMode,
      spec: n.spec,
      as: assetState,
      ch: n.children.map((c) => ({ id: c.id, tr: c.transform, n: serializeNode(c.node) })),
    };
  };
  return JSON.stringify(serializeNode(node));
}

export function cloneTransformSpec(tr: TransformSpec): TransformSpec {
  return {
    translation: [tr.translation[0], tr.translation[1], tr.translation[2]],
    rotation: { x: tr.rotation.x, y: tr.rotation.y, z: tr.rotation.z, w: tr.rotation.w },
    scale: [tr.scale[0], tr.scale[1], tr.scale[2]],
  };
}

export function transformsNearlyEqual(
  a: TransformSpec,
  b: TransformSpec,
  posA: readonly [number, number, number],
  posB: readonly [number, number, number],
  eps = 1e-6,
): boolean {
  return (
    Math.abs(posA[0] - posB[0]) <= eps &&
    Math.abs(posA[1] - posB[1]) <= eps &&
    Math.abs(posA[2] - posB[2]) <= eps &&
    Math.abs(a.translation[0] - b.translation[0]) <= eps &&
    Math.abs(a.translation[1] - b.translation[1]) <= eps &&
    Math.abs(a.translation[2] - b.translation[2]) <= eps &&
    Math.abs(a.rotation.x - b.rotation.x) <= eps &&
    Math.abs(a.rotation.y - b.rotation.y) <= eps &&
    Math.abs(a.rotation.z - b.rotation.z) <= eps &&
    Math.abs(a.rotation.w - b.rotation.w) <= eps &&
    Math.abs(a.scale[0] - b.scale[0]) <= eps &&
    Math.abs(a.scale[1] - b.scale[1]) <= eps &&
    Math.abs(a.scale[2] - b.scale[2]) <= eps
  );
}
