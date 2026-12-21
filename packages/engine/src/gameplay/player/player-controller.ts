import type { Entity } from 'koota';
import {
  CapsuleGeometry,
  Color,
  Group,
  Mesh,
  MeshStandardNodeMaterial,
  Vector3,
} from 'three/webgpu';
import type { GltfAssetLoader } from '../../core/asset-registry';
import type { InputManager } from '../../core/input';
import {
  CombatActionTrait,
  HealthTrait,
  LocomotionStateTrait,
  Object3DRef,
  PlayerTag,
  StaminaTrait,
  TransformTrait,
  WeaponLoadoutTrait,
  world,
} from '../../core/world';
import { DEFAULT_GAMEPLAY_CATALOG } from '@free-world/shared';
import type { ActorContactProvider } from '../../rendering/foliage/grass-material';
import type { GameplayProfile } from '@free-world/shared';
import {
  ProjectileManager,
  type ProjectileEnemyHitEvent,
  type ProjectileWorldImpactEvent,
} from '../weapons/projectiles';
import { WeaponController } from '../weapons/weapon-controller';
import {
  resolveMeleeTargets,
  type ActiveMeleeHitboxGizmo,
  type CameraImpulseEvent,
  type CombatTarget,
  type MeleeHitTargetEvent,
  type PhysicsQueryAdapter,
  type Vec3Like,
  type WeaponHudSnapshot,
} from '../weapons/weapon-types';
import { KayKitRig } from './kaykit-rig';
import {
  applyHitToPlayer,
  createInitialPlayerFsmState,
  notifyGroundContact,
  resetPlayerFsm,
  startChargeDash,
  tickPlayerFsm,
  type PlayerFsmState,
} from './locomotion-fsm';

export interface PlayerHudState {
  hp: number;
  maxHp: number;
  stamina: number;
  maxStamina: number;
  dead: boolean;
  locomotion: PlayerFsmState['locomotion'];
  weapon: WeaponHudSnapshot;
}

export type PlayerMeleeHitTargetEvent = MeleeHitTargetEvent;

export interface PlayerUpdateParams {
  dt: number;
  elapsed: number;
  input: InputManager;
  cameraYaw: number;
  cameraPitch: number;
  aimCameraPos?: Vec3Like | undefined;
  targets: readonly CombatTarget[];
  fallbackGroundY?: number | undefined;
  onMeleeHit?: ((event: PlayerMeleeHitTargetEvent) => void) | undefined;
  onProjectileEnemyHit?: ((event: ProjectileEnemyHitEvent) => void) | undefined;
  onProjectileWorldImpact?: ((event: ProjectileWorldImpactEvent) => void) | undefined;
}

export interface PlayerControllerOptions {
  profile?: GameplayProfile | undefined;
  physics?: PhysicsQueryAdapter | null | undefined;
  characterHandle?: unknown;
  spawnPosition?: Vec3Like | undefined;
  capsuleCenterOffsetY?: number | undefined;
}

const KAYKIT_GLTF_FORWARD_TO_GAMEPLAY_YAW_RAD = Math.PI;

function shortestAngleDiff(from: number, to: number): number {
  let diff = (to - from) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

export class PlayerController implements ActorContactProvider {
  readonly group = new Group();
  readonly entity: Entity;
  readonly fsm: PlayerFsmState;
  readonly weapons: WeaponController;
  readonly projectiles: ProjectileManager;

  private profile: GameplayProfile;
  private physics: PhysicsQueryAdapter | null;
  private characterHandle: unknown;
  private readonly capsuleCenterOffsetY: number;
  private readonly spawnPosition: Vec3Like;
  private readonly position: Vec3Like;
  private rig: KayKitRig | null = null;
  private readonly fallbackMesh: Mesh;
  private readonly muzzleScratch = new Vector3();
  private activeFollowKeys = new Map<string, Set<number>>();
  private lastDebugHitboxes: ActiveMeleeHitboxGizmo[] = [];
  private disposed = false;

  constructor(options: PlayerControllerOptions = {}) {
    this.profile = options.profile ?? DEFAULT_GAMEPLAY_CATALOG.profiles.default;
    this.physics = options.physics ?? null;
    this.characterHandle = options.characterHandle ?? null;
    this.capsuleCenterOffsetY = options.capsuleCenterOffsetY ?? 1.0;
    this.spawnPosition = options.spawnPosition
      ? { ...options.spawnPosition }
      : { x: 0, y: 0, z: -14 };
    this.position = { ...this.spawnPosition };

    this.group.name = 'PlayerRoot';
    this.group.position.set(this.position.x, this.position.y, this.position.z);

    this.fallbackMesh = new Mesh(
      new CapsuleGeometry(0.4, 1.2, 6, 12),
      new MeshStandardNodeMaterial({ color: new Color(0xd94c40), roughness: 0.65 }),
    );
    this.fallbackMesh.position.y = this.capsuleCenterOffsetY;
    this.fallbackMesh.castShadow = true;
    this.fallbackMesh.receiveShadow = true;
    this.group.add(this.fallbackMesh);

    this.fsm = createInitialPlayerFsmState(this.profile.playerCombat.core);
    if (Math.hypot(this.position.x, this.position.z) > 0.5) {
      this.fsm.facingYaw = Math.atan2(this.position.x, this.position.z);
      this.group.rotation.y = this.fsm.facingYaw;
    }
    this.weapons = new WeaponController(this.profile);
    this.projectiles = new ProjectileManager();

    this.entity = world.spawn(
      PlayerTag,
      TransformTrait(),
      Object3DRef(this.group),
      LocomotionStateTrait(),
      CombatActionTrait(),
      HealthTrait(),
      StaminaTrait(),
      WeaponLoadoutTrait(),
    );
    this.syncEcsTraits();
  }

  async loadRig(assets: GltfAssetLoader): Promise<void> {
    const { rig, weaponBank } = await KayKitRig.loadPlayerRig(assets);
    if (this.disposed) {
      rig.dispose();
      return;
    }
    this.attachRig(rig);
    this.projectiles.setVisualTemplates({
      arrow_bow: weaponBank.arrowBow,
      arrow_crossbow: weaponBank.arrowCrossbow,
    });
  }

  attachRig(rig: KayKitRig): void {
    if (this.rig) {
      this.group.remove(this.rig.root);
      this.rig.dispose();
    }
    this.rig = rig;
    rig.root.rotation.y = KAYKIT_GLTF_FORWARD_TO_GAMEPLAY_YAW_RAD;
    this.group.add(rig.root);
    this.fallbackMesh.visible = false;
    rig.equipWeapon(this.weapons.getActiveArchetype());
  }

  setPhysics(physics: PhysicsQueryAdapter | null, characterHandle: unknown): void {
    this.physics = physics;
    this.characterHandle = characterHandle;
  }

  setProfile(profile: GameplayProfile): void {
    this.profile = profile;
    this.weapons.setProfile(profile);
  }

  writeContacts(out: Float32Array): number {
    if (out.length < 4) return 0;
    out[0] = this.position.x;
    out[1] = this.position.y;
    out[2] = this.position.z;
    out[3] = 0.55;
    return 1;
  }

  getPosition(): Vec3Like {
    return { ...this.position };
  }

  getFacingYaw(): number {
    return this.fsm.facingYaw;
  }

  isAiming(): boolean {
    return this.fsm.upperAction === 'Aiming';
  }

  isDead(): boolean {
    return this.fsm.locomotion === 'Dead';
  }

  getDebugHitboxes(): readonly ActiveMeleeHitboxGizmo[] {
    return this.lastDebugHitboxes;
  }

  getHudState(): PlayerHudState {
    return {
      hp: this.fsm.hp,
      maxHp: this.fsm.maxHp,
      stamina: this.fsm.stamina,
      maxStamina: this.fsm.maxStamina,
      dead: this.fsm.locomotion === 'Dead',
      locomotion: this.fsm.locomotion,
      weapon: this.weapons.getHudSnapshot(),
    };
  }

  takeDamage(
    damage: number,
    knockbackDirX: number,
    knockbackDirZ: number,
  ): CameraImpulseEvent | null {
    const res = applyHitToPlayer(
      this.fsm,
      damage,
      knockbackDirX,
      knockbackDirZ,
      this.profile.playerCombat.core,
    );
    if (!res.applied) return null;
    this.rig?.playAction(res.lethal ? 'Death_A' : 'Hit_A', {
      loop: false,
      fadeIn: 0.05,
      restart: true,
    });
    return {
      magnitude: this.profile.playerCombat.core.cameraImpulseMagnitude,
      duration: this.profile.playerCombat.core.cameraImpulseDuration,
    };
  }

  reset(spawnPosition?: Vec3Like): void {
    if (spawnPosition) Object.assign(this.spawnPosition, spawnPosition);
    Object.assign(this.position, this.spawnPosition);
    resetPlayerFsm(this.fsm, this.profile.playerCombat.core);
    if (Math.hypot(this.position.x, this.position.z) > 0.5) {
      this.fsm.facingYaw = Math.atan2(this.position.x, this.position.z);
    }
    this.weapons.reset();
    this.projectiles.clear();
    this.activeFollowKeys.clear();
    this.lastDebugHitboxes = [];

    if (this.physics?.setCharacterPosition && this.characterHandle) {
      this.physics.setCharacterPosition(this.characterHandle, [
        this.position.x,
        this.position.y + this.capsuleCenterOffsetY,
        this.position.z,
      ]);
    }
    this.group.position.set(this.position.x, this.position.y, this.position.z);
    this.group.rotation.y = this.fsm.facingYaw;
    if (this.rig) {
      this.rig.setHitFlash(false);
      this.rig.playAction('Idle_A', { loop: true, fadeIn: 0.05, restart: true });
      this.rig.updateGripPose('idle');
    }
    this.syncEcsTraits();
  }

  update(params: PlayerUpdateParams): void {
    const dt = Math.max(0, params.dt);
    const { input } = params;
    const slot = input.consumeWeaponSlot();
    if (slot !== null && this.fsm.locomotion !== 'Dead' && this.weapons.switchSlot(slot)) {
      this.rig?.equipWeapon(this.weapons.getActiveArchetype());
    }

    const reloadPressed = input.consumeReloadPressed();
    const muzzleOk = this.rig ? this.rig.getMuzzleWorldPosition(this.muzzleScratch) : false;
    const weaponOut = this.weapons.update({
      dt,
      elapsed: params.elapsed,
      primaryPressed: input.wasPressed('Mouse0') || input.wasPressed('KeyJ'),
      primaryHeld: input.isDown('Mouse0') || input.isDown('KeyJ'),
      secondaryPressed: input.wasPressed('Mouse2'),
      secondaryHeld: input.isDown('Mouse2'),
      secondaryReleased: input.wasReleased('Mouse2'),
      reloadPressed,
      playerX: this.position.x,
      playerY: this.position.y,
      playerZ: this.position.z,
      facingYaw: this.fsm.facingYaw,
      cameraYaw: params.cameraYaw,
      cameraPitch: params.cameraPitch,
      aimCameraPos: params.aimCameraPos,
      muzzleWorldPos: muzzleOk ? this.muzzleScratch : null,
      grounded: this.fsm.grounded,
      locomotion: this.fsm.locomotion,
      stamina: this.fsm.stamina,
      targets: params.targets,
      ownerEntityId: this.entity.id(),
    });

    if (weaponOut.staminaCost > 0) {
      this.fsm.stamina = Math.max(0, this.fsm.stamina - weaponOut.staminaCost);
      this.fsm.staminaRegenDelay = 0.25;
    }
    if (weaponOut.startDash) {
      startChargeDash(this.fsm, weaponOut.dashDirX, weaponOut.dashDirZ, this.profile.locomotion);
    }
    if (this.fsm.locomotion !== 'Dead' && this.fsm.locomotion !== 'HitStagger') {
      this.fsm.upperAction = weaponOut.upperAction;
    }

    const moveAxes = input.getMoveAxes();
    const fsmOut = tickPlayerFsm(
      this.fsm,
      {
        moveForward: moveAxes.forward,
        moveRight: moveAxes.right,
        cameraYaw: params.cameraYaw,
        jumpPressed: input.wasPressed('Space'),
        jumpReleased: input.wasReleased('Space'),
        dodgePressed: input.wasPressed('ShiftLeft'),
        impulseX: weaponOut.thrustImpulseX,
        impulseZ: weaponOut.thrustImpulseZ,
        forcedFacingYaw: weaponOut.forcedFacingYaw,
      },
      dt,
      this.profile.locomotion,
      this.profile.playerCombat.core,
    );

    if (this.physics && this.characterHandle) {
      const moveRes = this.physics.moveCharacter(
        this.characterHandle,
        { x: fsmOut.desiredDeltaX, y: fsmOut.desiredDeltaY, z: fsmOut.desiredDeltaZ },
        dt,
      );
      this.position.x = moveRes.position.x;
      this.position.y = moveRes.position.y - this.capsuleCenterOffsetY;
      this.position.z = moveRes.position.z;
      notifyGroundContact(this.fsm, moveRes.grounded);
    } else {
      const groundY = params.fallbackGroundY ?? 0;
      this.position.x += fsmOut.desiredDeltaX;
      this.position.y += fsmOut.desiredDeltaY;
      this.position.z += fsmOut.desiredDeltaZ;
      if (this.position.y <= groundY) {
        this.position.y = groundY;
        notifyGroundContact(this.fsm, true);
      } else notifyGroundContact(this.fsm, false);
    }

    if (weaponOut.forcedFacingYaw !== null) {
      this.fsm.facingYaw = weaponOut.forcedFacingYaw;
    } else {
      const alpha = 1 - Math.exp(-this.profile.locomotion.rotationLerpSpeed * dt);
      this.fsm.facingYaw += shortestAngleDiff(this.fsm.facingYaw, fsmOut.targetYaw) * alpha;
    }

    this.group.position.set(this.position.x, this.position.y, this.position.z);
    this.group.rotation.y = this.fsm.facingYaw;

    resolveMeleeTargets(
      this.entity.id(),
      weaponOut.meleeHitboxes,
      params.targets,
      this.activeFollowKeys,
      params.onMeleeHit,
    );
    this.lastDebugHitboxes = weaponOut.debugHitboxes;
    for (const req of weaponOut.projectiles) this.projectiles.spawn(req);
    this.projectiles.update(dt, this.physics, params.targets, {
      onEnemyHit: params.onProjectileEnemyHit,
      onWorldImpact: params.onProjectileWorldImpact,
    });
    this.syncRigAnimation(
      dt,
      fsmOut.dodgeStarted,
      fsmOut.dodgeClip,
      weaponOut.rigAction,
      weaponOut.gripPhase,
    );
    this.syncEcsTraits();
  }

  private syncRigAnimation(
    dt: number,
    dodgeStarted: boolean,
    dodgeClip: string,
    rigAction: ReturnType<WeaponController['update']>['rigAction'],
    gripPhase: ReturnType<WeaponController['update']>['gripPhase'],
  ): void {
    if (!this.rig) return;
    if (dodgeStarted) {
      this.rig.playAction(dodgeClip, { loop: false, fadeIn: 0.05, restart: true });
    } else if (rigAction) {
      this.rig.playAction(rigAction.clip, { ...rigAction, restart: rigAction.loop === false });
    } else if (this.fsm.locomotion === 'Dead') {
      this.rig.playAction('Death_A', { loop: false, fadeIn: 0.08 });
    } else if (this.fsm.locomotion === 'HitStagger') {
      this.rig.playAction('Hit_A', { loop: false, fadeIn: 0.05 });
    } else if (this.fsm.upperAction === 'None') {
      const clip =
        this.fsm.locomotion === 'Airborne'
          ? 'Jump_Idle'
          : this.fsm.locomotion === 'Move'
            ? 'Walking_A'
            : 'Idle_A';
      this.rig.playAction(clip, { loop: true, fadeIn: 0.12 });
    }
    this.rig.updateGripPose(gripPhase);
    this.rig.setHitFlash(this.fsm.hitFlashTimer > 0);
    this.rig.update(dt);
  }

  private syncEcsTraits(): void {
    if (!this.entity.isAlive()) return;
    const hud = this.weapons.getHudSnapshot();
    const { x: qx, y: qy, z: qz, w: qw } = this.group.quaternion;
    this.entity.set(TransformTrait, {
      px: this.position.x,
      py: this.position.y,
      pz: this.position.z,
      qx,
      qy,
      qz,
      qw,
      sx: 1,
      sy: 1,
      sz: 1,
    });
    this.entity.set(LocomotionStateTrait, {
      state: this.fsm.locomotion,
      vx: this.fsm.vx,
      vy: this.fsm.vy,
      vz: this.fsm.vz,
      grounded: this.fsm.grounded,
      dodgeTimer: this.fsm.dodgeTimer,
      dodgeCooldownTimer: this.fsm.dodgeCooldown,
      staggerTimer: this.fsm.staggerTimer,
    });
    this.entity.set(CombatActionTrait, {
      upperAction: this.fsm.upperAction,
      comboIndex: hud.comboIndex,
      phaseTimer: 0,
      comboWindowTimer: 0,
      queuedAttack: false,
      iframeTimer: this.fsm.iframeTimer,
      hitFlashTimer: this.fsm.hitFlashTimer,
    });
    this.entity.set(HealthTrait, {
      current: this.fsm.hp,
      max: this.fsm.maxHp,
      dead: this.fsm.locomotion === 'Dead',
    });
    this.entity.set(StaminaTrait, {
      current: this.fsm.stamina,
      max: this.fsm.maxStamina,
      regenDelayTimer: this.fsm.staminaRegenDelay,
    });
    this.entity.set(WeaponLoadoutTrait, {
      activeSlot: hud.slot,
      weaponKey: hud.weaponClass,
      ammo: hud.ammo,
      magazine: hud.magazine,
      reloadTimer: 0,
      reloading: hud.reloading,
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.rig?.dispose();
    this.projectiles.dispose();
    this.fallbackMesh.geometry.dispose();
    if (!Array.isArray(this.fallbackMesh.material)) this.fallbackMesh.material.dispose();
    if (this.entity.isAlive()) this.entity.destroy();
  }
}
