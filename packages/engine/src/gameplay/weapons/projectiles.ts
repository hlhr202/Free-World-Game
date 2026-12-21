import {
  BoxGeometry,
  Color,
  Group,
  Mesh,
  MeshStandardNodeMaterial,
  Quaternion,
  SphereGeometry,
  Vector3,
  type Object3D,
} from 'three/webgpu';
import {
  DEFAULT_COLLISION_GROUPS,
  resolveProjectileQueryMask,
  type CombatTarget,
  type PhysicsHit,
  type PhysicsQueryAdapter,
  type ProjectileKind,
  type ProjectileSpawnRequest,
  type Vec3Like,
} from './weapon-types';
import { createWaterSampleResult, type WaterQueryService } from '../water/water-query';
import type { WaterSplashSystem } from '../water/water-splash-system';

const ARROW_UNDERWATER_SPEED_RETAIN_PER_SEC = 0.15;
const ARROW_UNDERWATER_EXTRA_GRAVITY_SCALE = 0.8;
const ARROW_UNDERWATER_FALLBACK_EXTRA_GRAVITY_MPS2 = -12.0;

export interface ProjectileInstance {
  id: number;
  kind: ProjectileKind;
  ownerEntityId: number;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  radius: number;
  damage: number;
  gravity: number;
  remainingLifetime: number;
  stuck: boolean;
  stuckTimer: number;
  inWater: boolean;
  expired: boolean;
  hitMemory: number[];
  mesh: Object3D | null;
}

export interface ProjectileEnemyHitEvent {
  projectileId: number;
  kind: ProjectileKind;
  attackerEntityId: number;
  victimEntityId: number;
  victimEnemyId?: string | null | undefined;
  damage: number;
  knockbackDirX: number;
  knockbackDirZ: number;
  pointX: number;
  pointY: number;
  pointZ: number;
}

export interface ProjectileWorldImpactEvent {
  projectileId: number;
  kind: ProjectileKind;
  pointX: number;
  pointY: number;
  pointZ: number;
  normalX: number;
  normalY: number;
  normalZ: number;
  stuck: boolean;
}

export interface ProjectileDebugPrimitive {
  id: number;
  kind: ProjectileKind;
  x: number;
  y: number;
  z: number;
  radius: number;
  tipX: number;
  tipY: number;
  tipZ: number;
  stuck: boolean;
}

export interface ProjectileVisualTemplates {
  arrow_bow?: Object3D | null | undefined;
  arrow_crossbow?: Object3D | null | undefined;
}

const FORWARD_NEG_Z = new Vector3(0, 0, -1);

export function raySphereFirstHit(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  cx: number,
  cy: number,
  cz: number,
  r: number,
): number | null {
  const ocx = ox - cx;
  const ocy = oy - cy;
  const ocz = oz - cz;
  const b = ocx * dx + ocy * dy + ocz * dz;
  const c = ocx * ocx + ocy * ocy + ocz * ocz - r * r;
  const disc = b * b - c;
  if (disc < 0) return null;
  const sqrtDisc = Math.sqrt(disc);
  const tNear = -b - sqrtDisc;
  const tFar = -b + sqrtDisc;
  return tNear >= 0 ? tNear : tFar > 0 ? tFar : null;
}

export function nearestEnemyInRange(
  px: number,
  pz: number,
  targets: readonly CombatTarget[],
  range: number,
): CombatTarget | null {
  const rangeSq = range * range;
  let best: CombatTarget | null = null;
  let bestDistSq = Infinity;
  for (const t of targets) {
    if (!t.alive) continue;
    const d2 = (t.x - px) ** 2 + (t.z - pz) ** 2;
    if (d2 <= rangeSq && d2 < bestDistSq) {
      bestDistSq = d2;
      best = t;
    }
  }
  return best;
}

export function aimDirectionFromCamera(yaw: number, pitch: number): Vec3Like {
  const cosP = Math.cos(pitch);
  const x = -cosP * Math.sin(yaw);
  const y = -Math.sin(pitch);
  const z = -cosP * Math.cos(yaw);
  const len = Math.hypot(x, y, z);
  return len <= 1e-6 ? { x: 0, y: 0, z: -1 } : { x: x / len, y: y / len, z: z / len };
}

export function cameraRayTargetPoint(
  camX: number,
  camY: number,
  camZ: number,
  dx: number,
  dy: number,
  dz: number,
  maxRange: number,
  targets: readonly CombatTarget[],
): Vec3Like {
  let bestT = maxRange;
  for (const t of targets) {
    if (!t.alive) continue;
    const hitT = raySphereFirstHit(camX, camY, camZ, dx, dy, dz, t.x, t.y, t.z, t.radius);
    if (hitT !== null && hitT < bestT) bestT = hitT;
  }
  return { x: camX + dx * bestT, y: camY + dy * bestT, z: camZ + dz * bestT };
}

export interface ShotRay {
  ox: number;
  oy: number;
  oz: number;
  dx: number;
  dy: number;
  dz: number;
}

export type ProjectileConfigLike =
  | readonly [number, number, number, number, number]
  | {
      projectileSpeed: number;
      projectileDamage: number;
      projectileRadius: number;
      projectileGravity: number;
      projectileLifetime: number;
    };

export function pushProjectileRequest(
  out: { projectiles: ProjectileSpawnRequest[] },
  kind: ProjectileKind,
  ownerEntityId: number,
  r: ShotRay,
  s: ProjectileConfigLike,
): void {
  const [speed, damage, radius, gravity, lifetime] =
    'projectileSpeed' in s
      ? [
          s.projectileSpeed,
          s.projectileDamage,
          s.projectileRadius,
          s.projectileGravity,
          s.projectileLifetime,
        ]
      : s;
  out.projectiles.push({
    kind,
    ownerEntityId,
    originX: r.ox,
    originY: r.oy,
    originZ: r.oz,
    dirX: r.dx,
    dirY: r.dy,
    dirZ: r.dz,
    speed,
    damage,
    radius,
    gravity,
    lifetime,
  });
}

export function alignObjectToDirection(
  obj: Object3D,
  dx: number,
  dy: number,
  dz: number,
  scratchDir: Vector3,
  scratchQuat: Quaternion,
): void {
  const lenSq = dx * dx + dy * dy + dz * dz;
  if (lenSq <= 1e-8) return;
  const inv = 1 / Math.sqrt(lenSq);
  scratchDir.set(dx * inv, dy * inv, dz * inv);
  scratchQuat.setFromUnitVectors(FORWARD_NEG_Z, scratchDir);
  obj.quaternion.copy(scratchQuat);
}

export class ProjectileManager {
  readonly group = new Group();
  private readonly items: ProjectileInstance[] = [];
  private nextId = 1;
  private templates: ProjectileVisualTemplates = {};
  private readonly tmpDir = new Vector3();
  private readonly tmpQuat = new Quaternion();
  private readonly waterSample = createWaterSampleResult();
  private readonly fallbackArrowGeo = new BoxGeometry(0.06, 0.06, 0.65);
  private readonly fallbackArrowMat = new MeshStandardNodeMaterial({
    color: new Color(0xc8a464),
    roughness: 0.5,
  });
  private readonly magicBoltGeo = new SphereGeometry(1, 12, 10);
  private readonly magicBoltMat = new MeshStandardNodeMaterial({
    color: new Color(0x66ccff),
    emissive: new Color(0x33aaff),
    emissiveIntensity: 2.2,
    roughness: 0.25,
  });
  private readonly magicOrbMat = new MeshStandardNodeMaterial({
    color: new Color(0x9b6bff),
    emissive: new Color(0x7c4dff),
    emissiveIntensity: 2.8,
    roughness: 0.2,
  });

  constructor(templates?: ProjectileVisualTemplates) {
    this.group.name = 'ProjectileGroup';
    if (templates) this.templates = templates;
  }

  setVisualTemplates(templates: ProjectileVisualTemplates): void {
    this.templates = templates;
  }
  get activeCount(): number {
    return this.items.length;
  }
  getProjectiles(): readonly ProjectileInstance[] {
    return this.items;
  }

  spawn(req: ProjectileSpawnRequest, createVisual = true): ProjectileInstance {
    const dirLen = Math.hypot(req.dirX, req.dirY, req.dirZ);
    const nx = dirLen > 1e-6 ? req.dirX / dirLen : 0;
    const ny = dirLen > 1e-6 ? req.dirY / dirLen : 0;
    const nz = dirLen > 1e-6 ? req.dirZ / dirLen : -1;
    const mesh = createVisual ? this.createVisualForKind(req.kind, req.radius) : null;
    if (mesh) {
      mesh.position.set(req.originX, req.originY, req.originZ);
      alignObjectToDirection(mesh, nx, ny, nz, this.tmpDir, this.tmpQuat);
      this.group.add(mesh);
    }
    const inst: ProjectileInstance = {
      id: this.nextId++,
      kind: req.kind,
      ownerEntityId: req.ownerEntityId,
      x: req.originX,
      y: req.originY,
      z: req.originZ,
      vx: nx * req.speed,
      vy: ny * req.speed,
      vz: nz * req.speed,
      radius: req.radius,
      damage: req.damage,
      gravity: req.gravity,
      remainingLifetime: req.lifetime,
      stuck: false,
      stuckTimer: 0,
      inWater: false,
      expired: false,
      hitMemory: [],
      mesh,
    };
    this.items.push(inst);
    return inst;
  }

  update(
    dt: number,
    physics: PhysicsQueryAdapter | null,
    targets: readonly CombatTarget[],
    callbacks?: {
      onEnemyHit?: ((event: ProjectileEnemyHitEvent) => void) | undefined;
      onWorldImpact?: ((event: ProjectileWorldImpactEvent) => void) | undefined;
      waterQuery?: WaterQueryService | null | undefined;
      waterSplash?: WaterSplashSystem | null | undefined;
      elapsedSec?: number | undefined;
    },
  ): void {
    const clampedDt = Math.max(0, dt);
    const queryMask = resolveProjectileQueryMask(physics);
    const enemyGroup = physics?.COLLISION_GROUPS?.['ENEMY'] ?? DEFAULT_COLLISION_GROUPS.ENEMY;
    const waterQuery = callbacks?.waterQuery ?? null;
    const waterSplash = callbacks?.waterSplash ?? null;
    const elapsedSec = callbacks?.elapsedSec ?? 0;

    for (let i = this.items.length - 1; i >= 0; i--) {
      const p = this.items[i];
      if (!p) continue;
      if (p.stuck) {
        p.stuckTimer -= clampedDt;
        if (p.stuckTimer <= 0) this.removeAt(i);
        continue;
      }
      p.remainingLifetime -= clampedDt;
      if (p.remainingLifetime <= 0) {
        this.removeAt(i);
        continue;
      }

      const isArrow = p.kind === 'arrow_bow' || p.kind === 'arrow_crossbow';
      p.vy += p.gravity * clampedDt;
      if (p.inWater && isArrow) {
        const extraGravity =
          p.gravity < 0
            ? p.gravity * ARROW_UNDERWATER_EXTRA_GRAVITY_SCALE
            : ARROW_UNDERWATER_FALLBACK_EXTRA_GRAVITY_MPS2;
        p.vy += extraGravity * clampedDt;
        const dragFactor = Math.pow(ARROW_UNDERWATER_SPEED_RETAIN_PER_SEC, clampedDt);
        p.vx *= dragFactor;
        p.vy *= dragFactor;
        p.vz *= dragFactor;
      }

      const sx = p.vx * clampedDt;
      const sy = p.vy * clampedDt;
      const sz = p.vz * clampedDt;
      const stepDist = Math.hypot(sx, sy, sz);
      if (stepDist <= 1e-6) continue;

      const dx = sx / stepDist;
      const dy = sy / stepDist;
      const dz = sz / stepDist;
      const physHit: PhysicsHit | null = physics
        ? physics.castSphere([p.x, p.y, p.z], p.radius, [dx, dy, dz], stepDist, queryMask)
        : null;
      const physIsEnemy =
        physHit !== null &&
        ((typeof physHit.enemyId === 'string' && physHit.enemyId.length > 0) ||
          (typeof physHit.groups === 'number' && (physHit.groups & enemyGroup) !== 0) ||
          (typeof physHit.entityId === 'number' &&
            targets.some((t) => t.entityId === physHit.entityId && t.alive)));

      let bestEnemy: { target: CombatTarget; dist: number } | null = null;
      for (const t of targets) {
        if (!t.alive || t.entityId === p.ownerEntityId || p.hitMemory.includes(t.entityId))
          continue;
        const hitT = raySphereFirstHit(
          p.x,
          p.y,
          p.z,
          dx,
          dy,
          dz,
          t.x,
          t.y,
          t.z,
          t.radius + p.radius,
        );
        if (hitT !== null && hitT <= stepDist && (!bestEnemy || hitT < bestEnemy.dist))
          bestEnemy = { target: t, dist: hitT };
      }

      const worldDist = physHit && !physIsEnemy ? physHit.distance : Infinity;
      const enemyDist = bestEnemy?.dist ?? (physIsEnemy && physHit ? physHit.distance : Infinity);

      if (worldDist <= enemyDist && physHit && !physIsEnemy) {
        p.x = physHit.point.x;
        p.y = physHit.point.y;
        p.z = physHit.point.z;
        callbacks?.onWorldImpact?.({
          projectileId: p.id,
          kind: p.kind,
          pointX: p.x,
          pointY: p.y,
          pointZ: p.z,
          normalX: physHit.normal.x,
          normalY: physHit.normal.y,
          normalZ: physHit.normal.z,
          stuck: isArrow,
        });
        if (isArrow) {
          p.stuck = true;
          p.stuckTimer = 3.5;
          p.vx = 0;
          p.vy = 0;
          p.vz = 0;
          p.mesh?.position.set(p.x, p.y, p.z);
        } else this.removeAt(i);
        continue;
      }

      if (enemyDist < Infinity) {
        const matched =
          bestEnemy?.target ??
          (physHit?.enemyId ? targets.find((t) => t.enemyId === physHit.enemyId) : undefined);
        const victimId = matched?.entityId ?? physHit?.entityId ?? -1;
        const victimEnemyId = matched?.enemyId ?? physHit?.enemyId ?? null;
        if (victimId >= 0 || (victimEnemyId !== null && victimEnemyId.length > 0)) {
          if (victimId >= 0) p.hitMemory.push(victimId);
          const kbLen = Math.hypot(dx, dz);
          callbacks?.onEnemyHit?.({
            projectileId: p.id,
            kind: p.kind,
            attackerEntityId: p.ownerEntityId,
            victimEntityId: victimId,
            victimEnemyId,
            damage: p.damage,
            knockbackDirX: kbLen > 1e-6 ? dx / kbLen : 0,
            knockbackDirZ: kbLen > 1e-6 ? dz / kbLen : 0,
            pointX: p.x + dx * enemyDist,
            pointY: p.y + dy * enemyDist,
            pointZ: p.z + dz * enemyDist,
          });
        }
        this.removeAt(i);
        continue;
      }

      const prevX = p.x;
      const prevY = p.y;
      const prevZ = p.z;
      const nextX = prevX + sx;
      const nextY = prevY + sy;
      const nextZ = prevZ + sz;

      if (waterQuery && waterQuery.hasFieldData()) {
        const midX = (prevX + nextX) * 0.5;
        const midZ = (prevZ + nextZ) * 0.5;
        const water = waterQuery.sampleWaterAt(midX, midZ, elapsedSec, this.waterSample);
        if (water.hasWater) {
          const crossedSurface = !p.inWater && prevY >= water.surfaceY && nextY < water.surfaceY;
          const startedInWater = !p.inWater && prevY < water.surfaceY && nextY < water.surfaceY;
          if (crossedSurface || startedInWater) {
            const frac =
              crossedSurface && prevY - nextY > 1e-5
                ? Math.max(0, Math.min(1, (prevY - water.surfaceY) / (prevY - nextY)))
                : 0;
            const impactX = prevX + sx * frac;
            const impactZ = prevZ + sz * frac;
            const impactY = water.surfaceY;
            if (!isArrow) {
              const isOrb = p.kind === 'magic_orb';
              waterSplash?.emitProjectileWaterHit(impactX, impactY, impactZ, 'magic');
              waterQuery.emitRippleImpulse({
                worldX: impactX,
                worldZ: impactZ,
                radiusM: isOrb ? 1.35 : 0.65,
                strength: isOrb ? 0.95 : 0.45,
                velocityX: 0,
                velocityZ: 0,
              });
              callbacks?.onWorldImpact?.({
                projectileId: p.id,
                kind: p.kind,
                pointX: impactX,
                pointY: impactY,
                pointZ: impactZ,
                normalX: 0,
                normalY: 1,
                normalZ: 0,
                stuck: false,
              });
              this.removeAt(i);
              continue;
            }
            p.inWater = true;
            waterSplash?.emitProjectileWaterHit(impactX, impactY, impactZ, 'arrow');
            waterQuery.emitRippleImpulse({
              worldX: impactX,
              worldZ: impactZ,
              radiusM: 0.45,
              strength: 0.35,
              velocityX: p.vx * 0.08,
              velocityZ: p.vz * 0.08,
            });
          } else if (p.inWater && nextY > water.surfaceY) {
            p.inWater = false;
          }
        } else if (p.inWater) {
          p.inWater = false;
        }
      }

      p.x = nextX;
      p.y = nextY;
      p.z = nextZ;
      if (p.mesh) {
        p.mesh.position.set(p.x, p.y, p.z);
        alignObjectToDirection(p.mesh, p.vx, p.vy, p.vz, this.tmpDir, this.tmpQuat);
      }
    }
  }

  getDebugPrimitives(): ProjectileDebugPrimitive[] {
    return this.items.map((p) => {
      const speed = Math.hypot(p.vx, p.vy, p.vz);
      const scale = speed > 1e-4 ? 0.5 / speed : 0;
      return {
        id: p.id,
        kind: p.kind,
        x: p.x,
        y: p.y,
        z: p.z,
        radius: p.radius,
        tipX: p.x + p.vx * scale,
        tipY: p.y + p.vy * scale,
        tipZ: p.z + p.vz * scale,
        stuck: p.stuck,
      };
    });
  }

  clear(): void {
    for (let i = this.items.length - 1; i >= 0; i--) this.removeAt(i);
  }

  dispose(): void {
    this.clear();
    this.fallbackArrowGeo.dispose();
    this.fallbackArrowMat.dispose();
    this.magicBoltGeo.dispose();
    this.magicBoltMat.dispose();
    this.magicOrbMat.dispose();
  }

  private removeAt(index: number): void {
    const item = this.items[index];
    if (item?.mesh) this.group.remove(item.mesh);
    this.items.splice(index, 1);
  }

  private createVisualForKind(kind: ProjectileKind, radius: number): Object3D {
    if (kind === 'arrow_bow' || kind === 'arrow_crossbow') {
      const tpl = kind === 'arrow_bow' ? this.templates.arrow_bow : this.templates.arrow_crossbow;
      return tpl ? tpl.clone(true) : new Mesh(this.fallbackArrowGeo, this.fallbackArrowMat);
    }
    const mesh = new Mesh(
      this.magicBoltGeo,
      kind === 'magic_orb' ? this.magicOrbMat : this.magicBoltMat,
    );
    mesh.scale.setScalar(Math.max(0.12, radius));
    return mesh;
  }
}
