import { DEFAULT_GAMEPLAY_CATALOG } from '@free-world/shared';
import type { GameplayProfile, WeaponArchetype } from '@free-world/shared';
import {
  computeYawFromDirection,
  DEFAULT_LOCOMOTION_CONFIG,
  DEFAULT_PLAYER_COMBAT_CORE,
} from '../player/locomotion-fsm';
import { nearestEnemyInRange, pushProjectileRequest } from './projectiles';
import * as wt from './weapon-types';

export * from './weapon-types';
export { aimDirectionFromCamera, cameraRayTargetPoint, nearestEnemyInRange } from './projectiles';
export { DEFAULT_LOCOMOTION_CONFIG, DEFAULT_PLAYER_COMBAT_CORE };

export const HIP_FIRE_FACING_SECONDS = 0.45;
export const AIM_CONVERGENCE_DISTANCE = 25.0;
const JUMP_CHOP_CLIP = 'Melee_1H_Attack_Jump_Chop';

type MeleeMod = Extract<WeaponArchetype['module'], { kind: 'MeleeCombo' }>;

const initMelee = () => ({
  phase: 'none' as 'none' | 'startup' | 'active' | 'recovery',
  pt: 0,
  pd: 0,
  idx: 0,
  idle: 0,
  qAt: null as number | null,
  mid: false,
  tt: 0,
  tvx: 0,
  tvz: 0,
  ch: 'none' as 'none' | 'spin' | 'charge',
  st: 0,
  dt: 0,
  set: 0,
});

export class WeaponController {
  private profile: GameplayProfile;
  private activeSlot: wt.WeaponSlot = 1;
  private activeClass: wt.WeaponClassId = 'one_hand_melee';
  private melee = initMelee();
  private ammo: wt.RangedAmmoState = {
    current: 8,
    magazine: 8,
    reloadRemaining: 0,
    reloadDuration: 1.2,
  };
  private aiming = false;
  private casting = false;
  private castElapsed = 0;
  private hipTimer = 0;
  private hipYaw = 0;
  private releaseTimer = 0;

  constructor(profile?: GameplayProfile) {
    this.profile = profile ?? DEFAULT_GAMEPLAY_CATALOG.profiles.default;
    this.reset(true);
  }

  setProfile(profile: GameplayProfile): void {
    this.profile = profile;
  }
  getActiveSlot(): wt.WeaponSlot {
    return this.activeSlot;
  }
  getActiveClass(): wt.WeaponClassId {
    return this.activeClass;
  }
  getActiveArchetype(): WeaponArchetype {
    return this.profile.weaponArchetypes[this.activeClass];
  }

  switchSlot(slot: number): boolean {
    const nextClass = wt.slotToWeaponClass(slot);
    if (!nextClass || nextClass === this.activeClass) return false;
    this.activeClass = nextClass;
    this.activeSlot = wt.weaponClassToSlot(nextClass);
    this.reset(true);
    return true;
  }

  reset(refillAmmo = true): void {
    this.melee = initMelee();
    this.aiming = false;
    this.casting = false;
    this.castElapsed = 0;
    this.hipTimer = 0;
    this.releaseTimer = 0;
    if (refillAmmo) {
      const r = this.profile.playerCombat.ranged;
      this.ammo = {
        current: r.magazine,
        magazine: r.magazine,
        reloadRemaining: 0,
        reloadDuration: r.reloadDuration,
      };
    }
  }

  update(i: wt.WeaponTickInput): wt.WeaponTickOutput {
    const out = wt.createEmptyWeaponOutput();
    const arch = this.getActiveArchetype();
    if (
      i.locomotion === 'Dead' ||
      i.locomotion === 'HitStagger' ||
      i.locomotion === 'Dodging' ||
      i.locomotion === 'Swimming' ||
      i.waterCombatDisabled
    ) {
      this.reset(false);
      return out;
    }
    const dt = Math.max(0, i.dt);
    this.hipTimer = Math.max(0, this.hipTimer - dt);
    this.releaseTimer = Math.max(0, this.releaseTimer - dt);
    if (arch.module.kind === 'MeleeCombo') return this.tickMelee(i, arch.module, dt, out);
    if (arch.module.kind === 'RangedAim') return this.tickRanged(i, arch.module, dt, out);
    return this.tickMagic(i, arch.module, dt, out);
  }

  private tickMelee(
    i: wt.WeaponTickInput,
    mod: MeleeMod,
    dt: number,
    out: wt.WeaponTickOutput,
  ): wt.WeaponTickOutput {
    const c = this.profile.playerCombat.core;
    const s = this.melee;
    const fx = -Math.sin(i.facingYaw);
    const fz = -Math.cos(i.facingYaw);
    const py = i.playerY + 0.9;

    if (s.set > 0) {
      s.set = Math.max(0, s.set - dt);
      return out;
    }
    if (s.dt > 0 && mod.special.kind === 'ChargeDash') {
      s.dt -= dt;
      if (i.locomotion === 'Dashing' && s.dt > 0) {
        wt.pushMeleeHitbox(
          out,
          [i.playerX, py, i.playerZ],
          c.dashHitboxRadius,
          c.dashHitboxDamage,
          [fx, fz],
          'dash',
          'charge_dash',
        );
        return out;
      }
      s.dt = 0;
      s.set = mod.special.settleSeconds;
      return out;
    }

    const sp = mod.special;
    const bodyPos: [number, number, number] = [i.playerX, py, i.playerZ];
    const fwd: [number, number] = [fx, fz];
    if (sp.kind === 'SpinChannel') {
      if (s.phase === 'none' && i.grounded && i.secondaryHeld) {
        if (s.ch !== 'spin') {
          s.ch = 'spin';
          s.st = sp.tickInterval;
          out.rigAction = {
            clip: sp.animation.clip,
            speed: sp.playbackSpeed,
            loop: true,
            fadeIn: 0.1,
          };
        }
        const { windows, residual } = wt.advanceSpinTicks(s.st, dt, sp.tickInterval);
        s.st = residual;
        out.upperAction = 'Spinning';
        wt.pushMeleeHitbox(
          out,
          bodyPos,
          c.spinHitboxRadius,
          windows > 0 ? c.spinHitboxDamage * windows : 0,
          fwd,
          'spin',
        );
        return out;
      }
      if (s.ch === 'spin') s.ch = 'none';
    } else if (sp.kind === 'ChargeDash') {
      if (s.phase === 'none' && s.ch !== 'charge' && i.grounded && i.secondaryHeld) {
        s.ch = 'charge';
        out.upperAction = 'Charging';
        out.rigAction = {
          clip: sp.animation.clip,
          clampAtFrac: sp.chargeCoilFraction,
          loop: false,
          fadeIn: 0.08,
        };
        return out;
      }
      if (s.ch === 'charge') {
        if (i.secondaryHeld && !i.secondaryReleased) {
          out.upperAction = 'Charging';
          return out;
        }
        s.ch = 'none';
        s.dt = this.profile.locomotion.dodgeDuration;
        out.startDash = true;
        out.dashDirX = fx;
        out.dashDirZ = fz;
        const spd = Math.max(1, sp.thrustFreezeFraction / Math.max(1e-3, sp.thrustInSeconds));
        out.rigAction = {
          clip: sp.animation.clip,
          startFrac: sp.chargeCoilFraction,
          clampAtFrac: sp.thrustFreezeFraction,
          speed: spd,
          loop: false,
          fadeIn: 0.04,
        };
        wt.pushMeleeHitbox(
          out,
          bodyPos,
          c.dashHitboxRadius,
          c.dashHitboxDamage,
          fwd,
          'dash',
          'charge_dash',
        );
        return out;
      }
    }

    if (i.primaryPressed) {
      if (s.phase !== 'none') s.qAt = i.elapsed;
      else if (i.stamina >= c.attackStaminaCost) {
        const seg =
          !s.mid || wt.comboShouldReset(s.idle, mod.combo.comboResetTime)
            ? 0
            : wt.nextSegmentIndex(s.idx, mod.combo.segmentClips.length);
        this.startMeleeSeg(seg, !i.grounded, fx, fz, mod.combo, out);
      }
    }
    if (s.tt > 0) {
      const step = Math.min(s.tt, dt);
      out.thrustImpulseX = s.tvx * step;
      out.thrustImpulseZ = s.tvz * step;
      s.tt = Math.max(0, s.tt - step);
    }
    if (s.phase === 'none') {
      s.idle += dt;
      if (s.mid && wt.comboShouldReset(s.idle, mod.combo.comboResetTime)) {
        s.mid = false;
        s.idx = 0;
      }
      return out;
    }

    s.idle = 0;
    s.pt -= dt;
    const hPos: [number, number, number] = [
      i.playerX + fx * c.attackHitboxOffset,
      py,
      i.playerZ + fz * c.attackHitboxOffset,
    ];
    if (s.phase === 'startup' && s.pt <= 0) {
      s.phase = 'active';
      s.pd = c.attackActiveDuration;
      s.pt += c.attackActiveDuration;
      wt.pushMeleeHitbox(out, hPos, c.attackHitboxRadius, c.attackHitboxDamage, fwd, 'melee');
    } else if (s.phase === 'active') {
      wt.pushMeleeHitbox(out, hPos, c.attackHitboxRadius, 0, fwd, 'melee');
      if (s.pt <= 0) {
        s.phase = 'recovery';
        s.pd = c.attackRecoveryDuration;
        s.pt += c.attackRecoveryDuration;
      }
    } else if (s.phase === 'recovery') {
      const rec = Math.max(0, s.pd - s.pt);
      const canChain =
        wt.recoveryCancelOpen(rec, s.pd, mod.combo.cancelFraction) &&
        wt.bufferIsFresh(s.qAt, i.elapsed, mod.combo.bufferWindow);
      if (canChain && i.stamina >= c.attackStaminaCost) {
        s.qAt = null;
        const nextSeg = wt.nextSegmentIndex(s.idx, mod.combo.segmentClips.length);
        this.startMeleeSeg(nextSeg, !i.grounded, fx, fz, mod.combo, out);
      } else if (s.pt <= 0) s.phase = 'none';
    }
    if (s.phase !== 'none') out.upperAction = 'Attack';
    return out;
  }

  private startMeleeSeg(
    seg: number,
    air: boolean,
    fx: number,
    fz: number,
    combo: MeleeMod['combo'],
    out: wt.WeaponTickOutput,
  ): void {
    const c = this.profile.playerCombat.core;
    const s = this.melee;
    s.idx = seg;
    s.mid = true;
    s.idle = 0;
    s.qAt = null;
    s.phase = 'startup';
    s.pd = c.attackStartupDuration;
    s.pt = c.attackStartupDuration;
    out.staminaCost += c.attackStaminaCost;
    out.upperAction = 'Attack';
    if (!air) {
      const dist = combo.segmentThrust[seg] ?? 0;
      s.tt = combo.thrustDuration;
      s.tvx = (fx * dist) / combo.thrustDuration;
      s.tvz = (fz * dist) / combo.thrustDuration;
      const clipRef = combo.segmentClips[seg];
      if (clipRef)
        out.rigAction = {
          clip: clipRef.clip,
          startFrac: combo.segmentStartFraction[seg] ?? 0,
          speed: combo.attackSpeedScale * (combo.segmentSpeedScale[seg] ?? 1),
          reverse: combo.segmentReverse[seg] ?? false,
          loop: false,
          fadeIn: 0.06,
        };
    } else {
      s.tt = 0;
      out.rigAction = {
        clip: JUMP_CHOP_CLIP,
        startFrac: 0.4,
        clampAtFrac: 0.72,
        speed: combo.attackSpeedScale,
        loop: false,
        fadeIn: 0.05,
      };
    }
  }

  private tickRanged(
    i: wt.WeaponTickInput,
    mod: Extract<WeaponArchetype['module'], { kind: 'RangedAim' }>,
    dt: number,
    out: wt.WeaponTickOutput,
  ): wt.WeaponTickOutput {
    const r = this.profile.playerCombat.ranged;
    const anim = mod.animations;
    if (i.reloadPressed) {
      const prev = this.ammo.reloadRemaining;
      this.ammo = wt.startReload(this.ammo, r.reloadDuration);
      if (prev <= 0 && this.ammo.reloadRemaining > 0) {
        this.aiming = false;
        out.rigAction = { clip: anim.reload.clip, loop: false, fadeIn: 0.08 };
      }
    }
    this.ammo = wt.advanceReload(this.ammo, dt);

    const canAim =
      !i.aimBlocked &&
      this.ammo.reloadRemaining <= 0 &&
      i.grounded &&
      i.secondaryHeld &&
      !i.secondaryReleased;
    if (canAim && !this.aiming) {
      this.aiming = true;
      out.rigAction = {
        clip: anim.kind === 'Bow' ? anim.aimingIdle.clip : anim.aiming.clip,
        loop: true,
        fadeIn: 0.08,
      };
    } else if (!canAim && this.aiming) this.aiming = false;

    if (i.primaryPressed && this.ammo.reloadRemaining <= 0) {
      const shot = wt.fireShot(this.ammo);
      this.ammo = shot.next;
      if (shot.fired) {
        const ray = wt.resolveRangedShotRay(i, this.aiming, this.profile);
        if (!this.aiming) this.setHipFacing(ray.dx, ray.dz);
        this.releaseTimer = mod.releaseHoldSeconds;
        const kind = this.activeClass === 'bow' ? 'arrow_bow' : 'arrow_crossbow';
        pushProjectileRequest(out, kind, i.ownerEntityId, ray, r);
        out.rigAction = {
          clip: anim.kind === 'Bow' ? anim.release.clip : anim.shoot.clip,
          loop: false,
          fadeIn: 0.05,
        };
      }
    }
    if (this.ammo.reloadRemaining > 0) out.upperAction = 'Reloading';
    else if (this.aiming) {
      out.upperAction = 'Aiming';
      out.forcedFacingYaw = i.cameraYaw;
    } else if (this.hipTimer > 0) out.forcedFacingYaw = this.hipYaw;
    out.gripPhase = this.aiming ? 'aim' : this.releaseTimer > 0 ? 'fire' : 'idle';
    return out;
  }

  private tickMagic(
    i: wt.WeaponTickInput,
    mod: Extract<WeaponArchetype['module'], { kind: 'Cast' }>,
    dt: number,
    out: wt.WeaponTickOutput,
  ): wt.WeaponTickOutput {
    const cfg = this.profile.playerCombat.cast;
    const locked = nearestEnemyInRange(i.playerX, i.playerZ, i.targets, cfg.lockRange);
    const getRay = () =>
      wt.resolveLockedMuzzleRay(
        i.playerX,
        i.playerY,
        i.playerZ,
        i.facingYaw,
        cfg.spawnForward,
        cfg.spawnHeight,
        locked,
      );
    if (!this.casting && i.grounded && i.secondaryPressed) {
      this.casting = true;
      this.castElapsed = 0;
      out.upperAction = 'Casting';
      out.rigAction = { clip: mod.animation.clip, loop: true, fadeIn: 0.08 };
      return out;
    }
    if (this.casting) {
      this.castElapsed += dt;
      if (i.secondaryHeld && !i.secondaryReleased) {
        out.upperAction = 'Casting';
        out.gripPhase = 'aim';
        if (locked) {
          this.setHipFacing(locked.x - i.playerX, locked.z - i.playerZ);
          out.forcedFacingYaw = this.hipYaw;
        }
        return out;
      }
      const ready = wt.castComplete(this.castElapsed, cfg.castTime);
      this.casting = false;
      this.castElapsed = 0;
      if (ready) {
        const a = getRay();
        pushProjectileRequest(out, 'magic_orb', i.ownerEntityId, a, cfg);
        this.setHipFacing(a.dx, a.dz);
        out.forcedFacingYaw = this.hipYaw;
      }
      return out;
    }
    if (i.primaryPressed) {
      const a = getRay();
      pushProjectileRequest(out, 'magic_bolt', i.ownerEntityId, a, [
        cfg.boltSpeed,
        cfg.boltDamage,
        cfg.boltRadius,
        0,
        cfg.projectileLifetime,
      ]);
      this.setHipFacing(a.dx, a.dz);
      out.rigAction = { clip: mod.animation.clip, loop: false, fadeIn: 0.05 };
    }
    if (this.hipTimer > 0) out.forcedFacingYaw = this.hipYaw;
    return out;
  }

  private setHipFacing(dx: number, dz: number): void {
    const yaw = computeYawFromDirection(dx, dz);
    if (yaw !== null) {
      this.hipYaw = yaw;
      this.hipTimer = HIP_FIRE_FACING_SECONDS;
    }
  }

  getHudSnapshot(): wt.WeaponHudSnapshot {
    const isRanged = this.activeClass === 'bow' || this.activeClass === 'two_hand_ranged';
    const isMagic = this.activeClass === 'magic';
    const reloading = isRanged && this.ammo.reloadRemaining > 0;
    let upperAction: wt.WeaponHudSnapshot['upperAction'] = 'None';
    if (isRanged) upperAction = reloading ? 'Reloading' : this.aiming ? 'Aiming' : 'None';
    else if (isMagic) upperAction = this.casting ? 'Casting' : 'None';
    else if (this.melee.ch === 'spin') upperAction = 'Spinning';
    else if (this.melee.ch === 'charge') upperAction = 'Charging';
    else if (this.melee.phase !== 'none') upperAction = 'Attack';
    const reloadProgress =
      reloading && this.ammo.reloadDuration > 0
        ? 1 - this.ammo.reloadRemaining / this.ammo.reloadDuration
        : 0;
    const castProgress = this.casting
      ? wt.castProgress(this.castElapsed, this.profile.playerCombat.cast.castTime)
      : 0;
    return {
      slot: this.activeSlot,
      weaponClass: this.activeClass,
      displayName: wt.WEAPON_DISPLAY_NAMES[this.activeClass],
      upperAction,
      isRanged,
      isMagic,
      aiming: this.aiming,
      ammo: isRanged ? this.ammo.current : 0,
      magazine: isRanged ? this.ammo.magazine : 0,
      reloading,
      reloadProgress,
      casting: this.casting,
      castProgress,
      charging: this.melee.ch === 'charge',
      spinning: this.melee.ch === 'spin',
      comboIndex: this.melee.idx,
    };
  }
}
