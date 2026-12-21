import { Group, Quaternion, Vector3, type Object3D } from 'three/webgpu';
import {
  DEFAULT_PREFABS_CATALOG,
  type DocumentStore,
  type LevelDocument,
  type LevelInstance,
  type PrefabsCatalog,
  type TransformSpec,
} from '@free-world/shared';
import type { GltfAssetLoader } from '../core/asset-registry';
import type { RockInstanceMetadata } from '../rendering/foliage/sparse-foliage';
import type { BeaconMaterialLike } from './encounter/encounter-system';
import {
  BROKEN_WALL_MODEL_URL,
  COLLISION_GROUP_STATIC_ENV,
  PILLAR_MODEL_URL,
  ROCK_MODEL_URL,
  buildPropNodeHierarchy,
  cloneTransformSpec,
  collectExternalSceneUrls,
  computePrefabStructureSignature,
  disposeProceduralSubtree,
  evaluateColliderBlueprint,
  isInstanceEffectivelyVisible,
  registerRockStaticColliders,
  resolvePrefabTree,
  transformsNearlyEqual,
  type ColliderBlueprint,
  type ExternalGltfEntry,
  type ResolvedPrefabNode,
  type StaticColliderDesc,
  type WorldPropsPhysicsBridge,
} from './world-props-builder';

export {
  BROKEN_WALL_MODEL_URL,
  COLLISION_GROUP_STATIC_ENV,
  PILLAR_MODEL_URL,
  ROCK_MODEL_URL,
  type StaticColliderDesc,
  type WorldPropsPhysicsBridge,
};

interface PropRecord {
  id: string;
  prefabId: string;
  structuralSig: string;
  transform: TransformSpec;
  worldPos: [number, number, number];
  visible: boolean;
  root: Group;
  colliderBlueprints: ColliderBlueprint[];
  colliderHandles: number[];
  beaconMaterials: BeaconMaterialLike[];
}

export interface WorldPropsSystemOptions {
  physics?: WorldPropsPhysicsBridge | null | undefined;
  sampleTerrainHeight?: ((x: number, z: number) => number) | undefined;
  usePrimitiveFallback?: boolean | undefined;
  prefabs?: PrefabsCatalog | undefined;
  assets?: GltfAssetLoader | null | undefined;
}

export class WorldPropsSystem {
  readonly group = new Group();
  private readonly props = new Map<string, PropRecord>();
  private readonly rockColliders: number[] = [];
  private readonly beaconMaterials: BeaconMaterialLike[] = [];
  private readonly modelScenes = new Map<string, Object3D>();
  private readonly externalScenes = new Map<string, ExternalGltfEntry>();
  private readonly pendingExternalLoads = new Map<string, Promise<void>>();
  private readonly failedExternalUrls = new Set<string>();

  private physics: WorldPropsPhysicsBridge | null;
  private sampleTerrainHeight: ((x: number, z: number) => number) | null;
  private usePrimitiveFallback: boolean;
  private prefabsCatalog: PrefabsCatalog;
  private assets: GltfAssetLoader | null;
  private lastLevel: LevelDocument | null = null;
  private lastRockMetadata: readonly RockInstanceMetadata[] = [];
  private storeUnsubscribe: (() => void) | null = null;
  private disposed = false;

  constructor(options: WorldPropsSystemOptions = {}) {
    this.group.name = 'WorldPropsSystem';
    this.physics = options.physics ?? null;
    this.sampleTerrainHeight = options.sampleTerrainHeight ?? null;
    this.usePrimitiveFallback = options.usePrimitiveFallback ?? false;
    this.prefabsCatalog = options.prefabs ?? DEFAULT_PREFABS_CATALOG;
    this.assets = options.assets ?? null;
  }

  setAssetRegistry(assets: GltfAssetLoader | null): void {
    this.assets = assets;
    if (assets && this.lastLevel && !this.disposed) {
      this.syncFromLevel(this.lastLevel, this.prefabsCatalog);
    }
  }

  setPhysicsBridge(physics: WorldPropsPhysicsBridge | null): void {
    if (this.physics === physics) return;
    if (this.physics) {
      for (const rec of this.props.values()) this.unregisterRecordColliders(rec, this.physics);
      this.clearRockColliders();
    }
    this.physics = physics;
    if (this.physics) {
      for (const rec of this.props.values()) {
        if (rec.visible) this.registerRecordColliders(rec);
      }
      if (this.lastRockMetadata.length > 0) this.syncRockMetadata(this.lastRockMetadata);
    }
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

  async loadAssets(assets: GltfAssetLoader): Promise<void> {
    if (this.disposed) return;
    this.assets = assets;
    const builtins: Array<[string, string]> = [
      ['scene/pillar', PILLAR_MODEL_URL],
      ['scene/broken_wall', BROKEN_WALL_MODEL_URL],
      ['scene/rock', ROCK_MODEL_URL],
    ];
    await Promise.all(
      builtins.map(async ([prefabId, url]) => {
        const gltf = await assets.loadGltf(url).catch(() => null);
        if (gltf && !this.disposed) this.modelScenes.set(prefabId, gltf.scene);
      }),
    );
    if (!this.disposed && this.lastLevel) {
      this.syncFromLevel(this.lastLevel, this.prefabsCatalog);
      if (this.pendingExternalLoads.size > 0) await Promise.all(this.pendingExternalLoads.values());
    }
  }

  syncFromLevel(level: LevelDocument, prefabs: PrefabsCatalog = this.prefabsCatalog): void {
    if (this.disposed) return;
    this.lastLevel = level;
    this.prefabsCatalog = prefabs;

    const incomingIds = new Set<string>();
    for (const inst of level.instances) incomingIds.add(inst.id);

    for (const existingId of Array.from(this.props.keys())) {
      if (!incomingIds.has(existingId)) this.removePropRecord(existingId);
    }

    const neededExternalUrls = new Set<string>();
    for (const inst of level.instances) {
      const resolved = resolvePrefabTree(inst.prefab, this.prefabsCatalog);
      if (!resolved) {
        if (this.props.has(inst.id)) this.removePropRecord(inst.id);
        continue;
      }

      collectExternalSceneUrls(resolved, neededExternalUrls);

      const effectiveVisible = isInstanceEffectivelyVisible(inst, level);
      const structuralSig = computePrefabStructureSignature(
        resolved,
        this.usePrimitiveFallback,
        (id) => this.modelScenes.has(id),
        (url) => this.externalScenes.has(url),
      );
      const worldPos = this.computeWorldPosition(inst, resolved);
      const existing = this.props.get(inst.id);

      if (!existing || existing.structuralSig !== structuralSig) {
        if (existing) this.removePropRecord(inst.id);
        this.instantiatePropRecord(inst, resolved, structuralSig, worldPos, effectiveVisible);
        continue;
      }

      const trChanged = !transformsNearlyEqual(
        existing.transform,
        inst.transform,
        existing.worldPos,
        worldPos,
      );
      const visChanged = existing.visible !== effectiveVisible;
      if (!trChanged && !visChanged) continue;

      existing.transform = cloneTransformSpec(inst.transform);
      existing.worldPos = worldPos;
      existing.visible = effectiveVisible;
      existing.root.visible = effectiveVisible;

      if (trChanged) {
        this.applyRootTransform(existing.root, inst.transform, worldPos);
      }

      if (this.physics) {
        this.unregisterRecordColliders(existing, this.physics);
        if (effectiveVisible) this.registerRecordColliders(existing);
      }
    }

    this.refreshBeaconMaterials();
    if (!this.usePrimitiveFallback && this.assets) {
      for (const url of neededExternalUrls) this.ensureExternalSceneLoaded(url);
    }
  }

  subscribeDocumentStore(store: DocumentStore): () => void {
    this.storeUnsubscribe?.();
    let prevRev = store.getState().domains.level.revision;
    let prevPRev = store.getState().domains.prefabs.revision;
    const unsub = store.subscribe((s) => {
      if (s.domains.level.revision !== prevRev || s.domains.prefabs.revision !== prevPRev) {
        prevRev = s.domains.level.revision;
        prevPRev = s.domains.prefabs.revision;
        this.syncFromLevel(s.getEffectiveState('level'), s.getEffectiveState('prefabs'));
      }
    });
    return (this.storeUnsubscribe = unsub);
  }

  syncRockMetadata(rocks: readonly RockInstanceMetadata[]): void {
    this.lastRockMetadata = rocks;
    this.clearRockColliders();
    if (this.physics) registerRockStaticColliders(rocks, this.physics, this.rockColliders);
  }

  getBeaconMaterials = (): readonly BeaconMaterialLike[] => this.beaconMaterials;
  getPropObject = (instanceId: string): Group | null => this.props.get(instanceId)?.root ?? null;
  getInstantiatedIds = (): string[] => Array.from(this.props.keys());

  private computeWorldPosition(
    inst: LevelInstance,
    resolved: ResolvedPrefabNode,
  ): [number, number, number] {
    const [tx, ty, tz] = inst.transform.translation;
    const y =
      resolved.spec.placement?.kind === 'TerrainGrounded' && this.sampleTerrainHeight
        ? this.sampleTerrainHeight(tx, tz) + resolved.spec.placement.yOffset
        : ty;
    return [tx, y, tz];
  }

  private applyRootTransform(r: Group, tr: TransformSpec, pos: readonly [number, number, number]) {
    r.position.set(pos[0], pos[1], pos[2]);
    r.quaternion.set(tr.rotation.x, tr.rotation.y, tr.rotation.z, tr.rotation.w);
    r.scale.set(tr.scale[0], tr.scale[1], tr.scale[2]);
    r.updateMatrixWorld(true);
  }

  private instantiatePropRecord(
    inst: LevelInstance,
    resolved: ResolvedPrefabNode,
    structuralSig: string,
    worldPos: [number, number, number],
    visible: boolean,
  ): void {
    const root = new Group();
    root.name = inst.id;
    root.visible = visible;
    root.userData['instanceId'] = inst.id;
    root.userData['levelInstanceId'] = inst.id;
    root.userData['prefabId'] = inst.prefab;

    const colliderBlueprints: ColliderBlueprint[] = [];
    const beaconMaterials: BeaconMaterialLike[] = [];
    buildPropNodeHierarchy(
      inst.id,
      resolved,
      root,
      new Vector3(0, 0, 0),
      new Quaternion(0, 0, 0, 1),
      new Vector3(1, 1, 1),
      {
        rootInstanceId: inst.id,
        usePrimitiveFallback: this.usePrimitiveFallback,
        getBuiltinModel: (id) => this.modelScenes.get(id),
        getExternalScene: (url, sceneIdx) => {
          const entry = this.externalScenes.get(url);
          if (!entry) return undefined;
          return (sceneIdx !== undefined ? entry.scenes?.[sceneIdx] : undefined) ?? entry.scene;
        },
        blueprints: colliderBlueprints,
        beaconMaterials,
      },
    );
    this.applyRootTransform(root, inst.transform, worldPos);
    this.group.add(root);

    const rec: PropRecord = {
      id: inst.id,
      prefabId: inst.prefab,
      structuralSig,
      transform: cloneTransformSpec(inst.transform),
      worldPos,
      visible,
      root,
      colliderBlueprints,
      colliderHandles: [],
      beaconMaterials,
    };
    if (visible && this.physics) this.registerRecordColliders(rec);
    this.props.set(inst.id, rec);
  }

  private registerRecordColliders(rec: PropRecord): void {
    if (!this.physics) return;
    const rootPos = new Vector3(...rec.worldPos);
    for (const bp of rec.colliderBlueprints) {
      const desc = evaluateColliderBlueprint(bp, rootPos, rec.root.quaternion, rec.root.scale);
      rec.colliderHandles.push(
        this.physics.registerStaticCollider(bp.nodeId, desc, COLLISION_GROUP_STATIC_ENV),
      );
    }
  }

  private unregisterRecordColliders(rec: PropRecord, physics: WorldPropsPhysicsBridge): void {
    for (const h of rec.colliderHandles) physics.unregisterCollider(h);
    rec.colliderHandles.length = 0;
  }

  private removePropRecord(instanceId: string): void {
    const rec = this.props.get(instanceId);
    if (!rec) return;
    this.group.remove(rec.root);
    disposeProceduralSubtree(rec.root);
    if (this.physics) this.unregisterRecordColliders(rec, this.physics);
    this.props.delete(instanceId);
  }

  private refreshBeaconMaterials(): void {
    this.beaconMaterials.length = 0;
    for (const rec of this.props.values()) {
      if (rec.visible) this.beaconMaterials.push(...rec.beaconMaterials);
    }
  }

  private clearRockColliders(): void {
    if (this.physics) {
      for (const h of this.rockColliders) this.physics.unregisterCollider(h);
    }
    this.rockColliders.length = 0;
  }

  private ensureExternalSceneLoaded(normalizedUrl: string): void {
    if (
      this.disposed ||
      !this.assets ||
      this.externalScenes.has(normalizedUrl) ||
      this.pendingExternalLoads.has(normalizedUrl) ||
      this.failedExternalUrls.has(normalizedUrl)
    ) {
      return;
    }
    const assets = this.assets;
    const task = assets
      .loadGltf(normalizedUrl)
      .then((gltf) => {
        this.pendingExternalLoads.delete(normalizedUrl);
        if (this.disposed) return;
        this.externalScenes.set(normalizedUrl, { scene: gltf.scene, scenes: gltf.scenes });
        if (this.lastLevel) this.syncFromLevel(this.lastLevel, this.prefabsCatalog);
      })
      .catch((err) => {
        this.pendingExternalLoads.delete(normalizedUrl);
        this.failedExternalUrls.add(normalizedUrl);
        console.warn(`[WorldPropsSystem] Failed to load ExternalScene "${normalizedUrl}":`, err);
      });
    this.pendingExternalLoads.set(normalizedUrl, task);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.storeUnsubscribe?.();
    this.storeUnsubscribe = null;
    for (const id of Array.from(this.props.keys())) this.removePropRecord(id);
    this.beaconMaterials.length = 0;
    this.clearRockColliders();
    this.modelScenes.clear();
    this.externalScenes.clear();
    this.pendingExternalLoads.clear();
    this.failedExternalUrls.clear();
    this.assets = null;
  }
}
