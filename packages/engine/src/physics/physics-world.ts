import type RAPIER_NAMESPACE from '@dimforge/rapier3d-compat';
import { DEFAULT_VEGETATION_CATALOG } from '@free-world/shared';

type RapierRuntime = typeof RAPIER_NAMESPACE;

let rapierModulePromise: Promise<RapierRuntime> | null = null;

function loadRapierRuntime(): Promise<RapierRuntime> {
  if (!rapierModulePromise) {
    rapierModulePromise = import('@dimforge/rapier3d-compat').then((mod) => mod.default);
  }
  return rapierModulePromise;
}

export const COLLISION_GROUPS = {
  TERRAIN: 0x0001,
  STATIC_ENV: 0x0002,
  TREE_TRUNK: 0x0004,
  PLAYER: 0x0008,
  ENEMY: 0x0010,
  TRIGGER: 0x0020,
  PROJECTILE_QUERY: 0x0001 | 0x0002 | 0x0004 | 0x0010,
  CAMERA_QUERY: 0x0001 | 0x0002 | 0x0004,
} as const;

export function makeInteractionGroups(membership: number, filter: number): number {
  return (((membership & 0xffff) << 16) | (filter & 0xffff)) >>> 0;
}

const normalizeFilter = (g: number): number =>
  g === 0 ? 0 : g >>> 16 === 0 ? makeInteractionGroups(0xffff, g) : g >>> 0;

export interface Vec3Obj {
  x: number;
  y: number;
  z: number;
}
export type Vec3Tuple = [number, number, number];
export type QuatTuple = [number, number, number, number];

type StaticBase = { position: Vec3Tuple; rotation?: QuatTuple; isSensor?: boolean };
export type StaticColliderSpec = StaticBase &
  (
    | { kind: 'cuboid'; halfExtents: Vec3Tuple }
    | { kind: 'cylinder'; radius: number; halfHeight: number }
    | { kind: 'ball'; radius: number }
  );

export interface RayCastHit {
  handle: number;
  distance: number;
  point: Vec3Obj;
  normal: Vec3Obj;
  enemyId: string | null;
  staticId: string | null;
}
export type ShapeCastHit = RayCastHit;

export interface CharacterControllerHandle {
  id: string;
  bodyHandle: number;
  colliderHandle: number;
  controllerIndex: number;
}

export interface CharacterMoveResult {
  appliedDelta: Vec3Obj;
  grounded: boolean;
  position: Vec3Obj;
}

export interface TrunkPoolDiffResult {
  removeIndices: number[];
  addIndices: number[];
  desiredIndices: number[];
  pendingRemoveCount: number;
  pendingAddCount: number;
}

export interface WorldBoundaryAirWallConfig {
  enabled: boolean;
  airWallHalfExtentM?: number | undefined;
}

export interface WorldBoundaryAirWallState {
  enabled: boolean;
  halfExtentM: number;
  colliderCount: number;
}

export const WORLD_BOUNDARY_AIR_WALL_DEFAULT_HALF_EXTENT_M = 784.0;
export const WORLD_BOUNDARY_AIR_WALL_MIN_HALF_EXTENT_M = 16.0;
export const WORLD_BOUNDARY_AIR_WALL_MAX_HALF_EXTENT_M = 792.0;
export const WORLD_BOUNDARY_AIR_WALL_THICKNESS_M = 8.0;
export const WORLD_BOUNDARY_AIR_WALL_MIN_Y_M = -150.0;
export const WORLD_BOUNDARY_AIR_WALL_MAX_Y_M = 400.0;

export function clampWorldBoundaryHalfExtentM(
  requestedHalfExtentM: number,
  domainHalfExtentM?: number,
): number {
  const finiteRequested = Number.isFinite(requestedHalfExtentM)
    ? requestedHalfExtentM
    : WORLD_BOUNDARY_AIR_WALL_DEFAULT_HALF_EXTENT_M;
  const maxByDomain =
    domainHalfExtentM !== undefined && Number.isFinite(domainHalfExtentM) && domainHalfExtentM > 0
      ? Math.max(
          WORLD_BOUNDARY_AIR_WALL_MIN_HALF_EXTENT_M,
          domainHalfExtentM - WORLD_BOUNDARY_AIR_WALL_THICKNESS_M,
        )
      : WORLD_BOUNDARY_AIR_WALL_MAX_HALF_EXTENT_M;
  const upperBound = Math.min(WORLD_BOUNDARY_AIR_WALL_MAX_HALF_EXTENT_M, maxByDomain);
  return Math.max(WORLD_BOUNDARY_AIR_WALL_MIN_HALF_EXTENT_M, Math.min(upperBound, finiteRequested));
}

export function transposeHeightsRowMajorToRapierColMajor(
  heights513: Float32Array,
  samplesX: number,
  samplesZ: number,
): Float32Array {
  if (heights513.length < samplesX * samplesZ) {
    throw new Error(`Heightfield length ${heights513.length} < ${samplesX}x${samplesZ}`);
  }
  const out = new Float32Array(samplesX * samplesZ);
  for (let z = 0; z < samplesZ; z++) {
    const row = z * samplesX;
    for (let x = 0; x < samplesX; x++) out[z + x * samplesZ] = heights513[row + x] ?? 0;
  }
  return out;
}

const TREE_STRIDE = 8;

export function computeTrunkPoolDiff(
  playerPos: Vec3Obj,
  trees: Float32Array,
  treeCount: number,
  activeSlots: ReadonlySet<number> | ReadonlyMap<number, unknown> | readonly number[],
  enterDist = 20,
  exitDist = 28,
  cap = 64,
  maxMutations = 8,
): TrunkPoolDiffResult {
  const activeSet: ReadonlySet<number> =
    activeSlots instanceof Set
      ? activeSlots
      : new Set(
          activeSlots instanceof Map ? activeSlots.keys() : (activeSlots as Iterable<number>),
        );
  const count = Math.min(Math.max(0, treeCount), Math.floor(trees.length / TREE_STRIDE));
  const candidates: Array<{ index: number; dist: number }> = [];
  for (let i = 0; i < count; i++) {
    const b = i * TREE_STRIDE;
    const treeX = trees[b] ?? 0;
    const treeY = trees[b + 1] ?? 0;
    const treeZ = trees[b + 2] ?? 0;
    const dist = Math.hypot(treeX - playerPos.x, treeY - playerPos.y, treeZ - playerPos.z);
    if (dist <= (activeSet.has(i) ? exitDist : enterDist)) candidates.push({ index: i, dist });
  }
  candidates.sort((a, b) => a.dist - b.dist || a.index - b.index);
  const desiredIndices = candidates.slice(0, Math.max(0, cap)).map((c) => c.index);
  const desiredSet = new Set(desiredIndices);
  const pendingRemovals = [...activeSet]
    .filter((i) => !desiredSet.has(i))
    .toSorted((a, b) => a - b);
  const pendingAdditions = desiredIndices.filter((i) => !activeSet.has(i));
  const budget = Math.max(0, maxMutations);
  const removeIndices = pendingRemovals.slice(0, budget);
  const addIndices = pendingAdditions.slice(0, Math.max(0, budget - removeIndices.length));
  return {
    removeIndices,
    addIndices,
    desiredIndices,
    pendingRemoveCount: pendingRemovals.length,
    pendingAddCount: pendingAdditions.length,
  };
}

const IDENTITY_ROT = { x: 0, y: 0, z: 0, w: 1 };
const PLAYER_OBSTACLE_MASK =
  COLLISION_GROUPS.TERRAIN |
  COLLISION_GROUPS.STATIC_ENV |
  COLLISION_GROUPS.TREE_TRUNK |
  COLLISION_GROUPS.ENEMY;
const toVec = (v: Vec3Tuple): Vec3Obj => ({ x: v[0], y: v[1], z: v[2] });
const copyVec = (v: Vec3Obj): Vec3Obj => ({ x: v.x, y: v.y, z: v.z });
const normalizeDir = (dir: Vec3Tuple, maxDist: number): Vec3Tuple | null => {
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  return len <= 1e-8 || maxDist <= 0 ? null : [dir[0] / len, dir[1] / len, dir[2] / len];
};

export class PhysicsWorld {
  readonly world: RAPIER_NAMESPACE.World;
  private readonly rapier: RapierRuntime;
  private terrainColliderHandle: number | null = null;
  private terrainHalfExtentM: number | null = null;
  private readonly airWallHandles: number[] = [];
  private airWallEnabled = false;
  private airWallHalfExtentM = WORLD_BOUNDARY_AIR_WALL_DEFAULT_HALF_EXTENT_M;
  private readonly staticIdsByHandle = new Map<number, string>();
  private readonly enemyIdsByHandle = new Map<number, string>();
  private readonly bodyByColliderHandle = new Map<number, number>();
  private readonly activeTreeHandles = new Map<number, number>();
  private readonly characters = new Map<number, RAPIER_NAMESPACE.KinematicCharacterController>();
  private nextControllerIndex = 1;
  private broadPhaseDirty = false;
  private disposed = false;

  private constructor(rapier: RapierRuntime, world: RAPIER_NAMESPACE.World) {
    this.rapier = rapier;
    this.world = world;
  }

  static async create(): Promise<PhysicsWorld> {
    const rapier = await loadRapierRuntime();
    await rapier.init();
    return new PhysicsWorld(rapier, new rapier.World({ x: 0, y: -20, z: 0 }));
  }

  setTerrainHeightfield(
    heights513: Float32Array,
    samplesX: number,
    samplesZ: number,
    extentX: number,
    extentZ: number,
  ): void {
    if (this.terrainColliderHandle !== null) this.unregisterCollider(this.terrainColliderHandle);
    for (const h of this.activeTreeHandles.values()) this.unregisterCollider(h);
    this.activeTreeHandles.clear();
    const colMajor = transposeHeightsRowMajorToRapierColMajor(heights513, samplesX, samplesZ);
    const desc = this.rapier.ColliderDesc.heightfield(
      samplesZ - 1,
      samplesX - 1,
      colMajor,
      { x: extentX, y: 1, z: extentZ },
      this.rapier.HeightFieldFlags.FIX_INTERNAL_EDGES,
    );
    const collider = this.createGroupedCollider(
      desc,
      makeInteractionGroups(COLLISION_GROUPS.TERRAIN, 0xffff),
    );
    this.terrainColliderHandle = collider.handle;
    this.terrainHalfExtentM = Math.min(extentX, extentZ) * 0.5;
    this.staticIdsByHandle.set(collider.handle, 'terrain');
    if (this.airWallEnabled) {
      this.rebuildWorldBoundaryAirWall(this.airWallHalfExtentM);
    }
  }

  syncWorldBoundaryAirWall(config: WorldBoundaryAirWallConfig): void {
    if (this.disposed) return;
    if (!config.enabled) {
      this.clearWorldBoundaryAirWall();
      this.airWallEnabled = false;
      return;
    }
    const requestedHalfExtent =
      config.airWallHalfExtentM ?? WORLD_BOUNDARY_AIR_WALL_DEFAULT_HALF_EXTENT_M;
    const clampedHalfExtent = clampWorldBoundaryHalfExtentM(
      requestedHalfExtent,
      this.terrainHalfExtentM ?? undefined,
    );
    if (
      this.airWallEnabled &&
      this.airWallHandles.length === 4 &&
      Math.abs(this.airWallHalfExtentM - clampedHalfExtent) <= 1e-4
    ) {
      return;
    }
    this.airWallEnabled = true;
    this.rebuildWorldBoundaryAirWall(clampedHalfExtent);
  }

  getWorldBoundaryAirWallState(): WorldBoundaryAirWallState {
    return {
      enabled: this.airWallEnabled,
      halfExtentM: this.airWallHalfExtentM,
      colliderCount: this.airWallHandles.length,
    };
  }

  getWorldBoundaryAirWallHandles(): readonly number[] {
    return this.airWallHandles;
  }

  private clearWorldBoundaryAirWall(): void {
    while (this.airWallHandles.length > 0) {
      const handle = this.airWallHandles.pop();
      if (handle !== undefined) this.unregisterCollider(handle);
    }
  }

  private rebuildWorldBoundaryAirWall(requestedHalfExtentM: number): void {
    this.clearWorldBoundaryAirWall();
    const halfExtentM = clampWorldBoundaryHalfExtentM(
      requestedHalfExtentM,
      this.terrainHalfExtentM ?? undefined,
    );
    this.airWallHalfExtentM = halfExtentM;
    const halfThicknessM = WORLD_BOUNDARY_AIR_WALL_THICKNESS_M * 0.5;
    const wallCenterYM = (WORLD_BOUNDARY_AIR_WALL_MIN_Y_M + WORLD_BOUNDARY_AIR_WALL_MAX_Y_M) * 0.5;
    const wallHalfHeightM =
      (WORLD_BOUNDARY_AIR_WALL_MAX_Y_M - WORLD_BOUNDARY_AIR_WALL_MIN_Y_M) * 0.5;
    const wallSpanHalfM = halfExtentM + WORLD_BOUNDARY_AIR_WALL_THICKNESS_M;
    const wallCenterOffsetM = halfExtentM + halfThicknessM;

    const wallDefs: ReadonlyArray<{ id: string; spec: StaticColliderSpec }> = [
      {
        id: 'world_boundary_air_wall_east',
        spec: {
          kind: 'cuboid',
          halfExtents: [halfThicknessM, wallHalfHeightM, wallSpanHalfM],
          position: [wallCenterOffsetM, wallCenterYM, 0],
        },
      },
      {
        id: 'world_boundary_air_wall_west',
        spec: {
          kind: 'cuboid',
          halfExtents: [halfThicknessM, wallHalfHeightM, wallSpanHalfM],
          position: [-wallCenterOffsetM, wallCenterYM, 0],
        },
      },
      {
        id: 'world_boundary_air_wall_south',
        spec: {
          kind: 'cuboid',
          halfExtents: [wallSpanHalfM, wallHalfHeightM, halfThicknessM],
          position: [0, wallCenterYM, wallCenterOffsetM],
        },
      },
      {
        id: 'world_boundary_air_wall_north',
        spec: {
          kind: 'cuboid',
          halfExtents: [wallSpanHalfM, wallHalfHeightM, halfThicknessM],
          position: [0, wallCenterYM, -wallCenterOffsetM],
        },
      },
    ];

    for (const wall of wallDefs) {
      this.airWallHandles.push(
        this.registerStaticCollider(wall.id, wall.spec, COLLISION_GROUPS.STATIC_ENV),
      );
    }
  }

  registerStaticCollider(
    id: string,
    spec: StaticColliderSpec,
    groupBit: number = COLLISION_GROUPS.STATIC_ENV,
  ): number {
    const desc =
      spec.kind === 'cuboid'
        ? this.rapier.ColliderDesc.cuboid(...spec.halfExtents)
        : spec.kind === 'cylinder'
          ? this.rapier.ColliderDesc.cylinder(spec.halfHeight, spec.radius)
          : this.rapier.ColliderDesc.ball(spec.radius);
    desc.setTranslation(...spec.position);
    if (spec.rotation) {
      const [x, y, z, w] = spec.rotation;
      desc.setRotation({ x, y, z, w });
    }
    if (spec.isSensor) desc.setSensor(true);
    const collider = this.createGroupedCollider(desc, makeInteractionGroups(groupBit, 0xffff));
    this.staticIdsByHandle.set(collider.handle, id);
    return collider.handle;
  }

  registerEnemyCollider(
    enemyId: string,
    pos: Vec3Tuple,
    radius: number,
    halfHeight: number,
  ): number {
    const { collider } = this.createKinematicCapsule(
      pos,
      radius,
      halfHeight,
      makeInteractionGroups(COLLISION_GROUPS.ENEMY, 0xffff),
    );
    this.enemyIdsByHandle.set(collider.handle, enemyId);
    return collider.handle;
  }

  updateKinematicCollider(handle: number, position: Vec3Tuple): void {
    const nextPos = toVec(position);
    const bodyHandle = this.bodyByColliderHandle.get(handle);
    const body = bodyHandle !== undefined ? this.world.getRigidBody(bodyHandle) : undefined;
    if (body?.isValid()) {
      this.syncBodyTranslation(body, nextPos);
      return;
    }
    const col = this.world.getCollider(handle);
    if (col?.isValid()) {
      col.setTranslation(nextPos);
      this.broadPhaseDirty = true;
    }
  }

  unregisterCollider(handle: number): void {
    this.staticIdsByHandle.delete(handle);
    this.enemyIdsByHandle.delete(handle);
    const bodyHandle = this.bodyByColliderHandle.get(handle);
    this.bodyByColliderHandle.delete(handle);
    if (this.terrainColliderHandle === handle) this.terrainColliderHandle = null;
    const body = bodyHandle !== undefined ? this.world.getRigidBody(bodyHandle) : undefined;
    if (body?.isValid()) this.world.removeRigidBody(body);
    else {
      const col = this.world.getCollider(handle);
      if (col?.isValid()) this.world.removeCollider(col, true);
    }
    this.broadPhaseDirty = true;
  }

  getEnemyIdForCollider(handle: number): string | null {
    return this.enemyIdsByHandle.get(handle) ?? null;
  }

  getActiveTreeColliderCount(): number {
    return this.activeTreeHandles.size;
  }

  syncTreeTrunkPool(
    playerPos: Vec3Obj,
    trees: Float32Array,
    treeCount: number,
    trunkRadiusScale = 0.82,
    trunkHeightScale = 0.55,
  ): void {
    const variants = DEFAULT_VEGETATION_CATALOG.treeSpecies[0]?.variantSeeds ?? [];
    const diff = computeTrunkPoolDiff(playerPos, trees, treeCount, this.activeTreeHandles);
    for (const idx of diff.removeIndices) {
      const handle = this.activeTreeHandles.get(idx);
      if (handle !== undefined) {
        this.unregisterCollider(handle);
        this.activeTreeHandles.delete(idx);
      }
    }
    for (const idx of diff.addIndices) {
      const b = idx * TREE_STRIDE;
      const p = variants[Math.max(0, Math.round(trees[b + 6] ?? 0))]?.collisionProxy ?? {
        centerYM: 3.5,
        heightM: 7.0,
        radiusM: 0.65,
      };
      const [sXZ, sY] = [trees[b + 4] ?? 1.0, trees[b + 5] ?? 1.0];
      const treeX = trees[b] ?? 0;
      const treeY = trees[b + 1] ?? 0;
      const treeZ = trees[b + 2] ?? 0;
      const spec: StaticColliderSpec = {
        kind: 'cylinder',
        radius: Math.max(0.1, p.radiusM * trunkRadiusScale * sXZ),
        halfHeight: Math.max(0.25, p.heightM * trunkHeightScale * sY * 0.5),
        position: [treeX, treeY + p.centerYM * trunkHeightScale * sY, treeZ],
      };
      this.activeTreeHandles.set(
        idx,
        this.registerStaticCollider(`tree_trunk_${idx}`, spec, COLLISION_GROUPS.TREE_TRUNK),
      );
    }
  }

  createCharacterController(
    id: string,
    position: Vec3Tuple,
    radius: number,
    halfHeight: number,
  ): CharacterControllerHandle {
    const { body, collider } = this.createKinematicCapsule(
      position,
      radius,
      halfHeight,
      makeInteractionGroups(COLLISION_GROUPS.PLAYER, PLAYER_OBSTACLE_MASK),
    );
    const controller = this.world.createCharacterController(0.02);
    controller.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
    controller.enableAutostep(0.45, 0.25, true);
    controller.enableSnapToGround(0.35);
    controller.setSlideEnabled(true);
    const controllerIndex = this.nextControllerIndex++;
    this.characters.set(controllerIndex, controller);
    return { id, bodyHandle: body.handle, colliderHandle: collider.handle, controllerIndex };
  }

  moveCharacter(
    handle: CharacterControllerHandle,
    desiredDelta: Vec3Obj,
    _dt: number,
  ): CharacterMoveResult {
    const controller = this.characters.get(handle.controllerIndex);
    const body = this.world.getRigidBody(handle.bodyHandle);
    const collider = this.world.getCollider(handle.colliderHandle);
    if (!controller || !body?.isValid() || !collider?.isValid()) {
      throw new Error(`Invalid CharacterControllerHandle: ${handle.id}`);
    }
    this.ensureBroadPhase();
    controller.computeColliderMovement(
      collider,
      desiredDelta,
      this.rapier.QueryFilterFlags.EXCLUDE_SENSORS,
      makeInteractionGroups(COLLISION_GROUPS.PLAYER, PLAYER_OBSTACLE_MASK),
    );
    const applied = controller.computedMovement();
    const cur = body.translation();
    const position: Vec3Obj = { x: cur.x + applied.x, y: cur.y + applied.y, z: cur.z + applied.z };
    this.syncBodyTranslation(body, position);
    return { appliedDelta: copyVec(applied), grounded: controller.computedGrounded(), position };
  }

  setCharacterPosition(handle: CharacterControllerHandle, position: Vec3Tuple): void {
    const body = this.world.getRigidBody(handle.bodyHandle);
    if (body?.isValid()) this.syncBodyTranslation(body, toVec(position));
  }

  setCharacterSnapToGround(handle: CharacterControllerHandle, snapDistanceM: number | null): void {
    const controller = this.characters.get(handle.controllerIndex);
    if (!controller) return;
    if (snapDistanceM !== null && snapDistanceM > 0) {
      controller.enableSnapToGround(snapDistanceM);
    } else {
      controller.disableSnapToGround();
    }
  }

  castRay(
    origin: Vec3Tuple,
    dir: Vec3Tuple,
    maxDist: number,
    filterGroups: number,
    excludeHandle?: number,
  ): RayCastHit | null {
    const unit = normalizeDir(dir, maxDist);
    if (!unit) return null;
    this.ensureBroadPhase();
    const hit = this.world.castRayAndGetNormal(
      new this.rapier.Ray(toVec(origin), toVec(unit)),
      maxDist,
      true,
      this.rapier.QueryFilterFlags.EXCLUDE_SENSORS,
      normalizeFilter(filterGroups),
      this.excludeCol(excludeHandle),
    );
    if (!hit) return null;
    const d = hit.timeOfImpact;
    const pt = {
      x: origin[0] + unit[0] * d,
      y: origin[1] + unit[1] * d,
      z: origin[2] + unit[2] * d,
    };
    return this.buildHit(hit.collider.handle, d, pt, copyVec(hit.normal));
  }

  castSphere(
    origin: Vec3Tuple,
    radius: number,
    dir: Vec3Tuple,
    maxDist: number,
    filterGroups: number,
    excludeHandle?: number,
  ): ShapeCastHit | null {
    const unit = radius > 0 ? normalizeDir(dir, maxDist) : null;
    if (!unit) return null;
    this.ensureBroadPhase();
    const hit = this.world.castShape(
      toVec(origin),
      IDENTITY_ROT,
      toVec(unit),
      new this.rapier.Ball(radius),
      0,
      maxDist,
      true,
      this.rapier.QueryFilterFlags.EXCLUDE_SENSORS,
      normalizeFilter(filterGroups),
      this.excludeCol(excludeHandle),
    );
    return hit
      ? this.buildHit(
          hit.collider.handle,
          hit.time_of_impact,
          copyVec(hit.witness1),
          copyVec(hit.normal1),
        )
      : null;
  }

  step(dt: number): void {
    if (this.disposed || dt <= 0) return;
    this.world.timestep = dt;
    this.world.step();
    this.broadPhaseDirty = false;
  }

  getDebugWireframes(): { vertices: Float32Array; colors: Float32Array } {
    return this.world.debugRender();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const c of this.characters.values()) this.world.removeCharacterController(c);
    this.characters.clear();
    this.activeTreeHandles.clear();
    this.airWallHandles.length = 0;
    this.airWallEnabled = false;
    this.terrainHalfExtentM = null;
    this.staticIdsByHandle.clear();
    this.enemyIdsByHandle.clear();
    this.bodyByColliderHandle.clear();
    this.terrainColliderHandle = null;
    this.world.free();
  }

  private excludeCol(h?: number): RAPIER_NAMESPACE.Collider | undefined {
    const c = h !== undefined ? this.world.getCollider(h) : undefined;
    return c?.isValid() ? c : undefined;
  }

  private createKinematicCapsule(
    pos: Vec3Tuple,
    radius: number,
    halfHeight: number,
    groups: number,
  ) {
    const body = this.world.createRigidBody(
      this.rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(...pos),
    );
    const collider = this.createGroupedCollider(
      this.rapier.ColliderDesc.capsule(halfHeight, radius),
      groups,
      body,
    );
    this.bodyByColliderHandle.set(collider.handle, body.handle);
    return { body, collider };
  }

  private createGroupedCollider(
    desc: RAPIER_NAMESPACE.ColliderDesc,
    groups: number,
    body?: RAPIER_NAMESPACE.RigidBody,
  ): RAPIER_NAMESPACE.Collider {
    desc.setCollisionGroups(groups).setSolverGroups(groups);
    this.broadPhaseDirty = true;
    return this.world.createCollider(desc, body);
  }

  private syncBodyTranslation(body: RAPIER_NAMESPACE.RigidBody, pos: Vec3Obj): void {
    body.setTranslation(pos, true);
    body.setNextKinematicTranslation(pos);
    this.world.propagateModifiedBodyPositionsToColliders();
    this.broadPhaseDirty = true;
  }

  private buildHit(handle: number, distance: number, point: Vec3Obj, normal: Vec3Obj): RayCastHit {
    return {
      handle,
      distance,
      point,
      normal,
      enemyId: this.enemyIdsByHandle.get(handle) ?? null,
      staticId: this.staticIdsByHandle.get(handle) ?? null,
    };
  }

  private ensureBroadPhase(): void {
    if (!this.broadPhaseDirty || this.disposed) return;
    const prev = this.world.timestep;
    this.world.timestep = 1e-6;
    this.world.step();
    this.world.timestep = prev;
    this.broadPhaseDirty = false;
  }
}
