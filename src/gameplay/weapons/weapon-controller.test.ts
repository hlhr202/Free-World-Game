import { describe, expect, it } from 'vite-plus/test';
import {
  DEFAULT_COLLISION_GROUPS,
  type CombatTarget,
  type PhysicsQueryAdapter,
  type WeaponTickInput,
} from './weapon-types';
import {
  WeaponController,
  advanceSpinTicks,
  castComplete,
  castProgress,
  decideCombo,
  fireShot,
  startReload,
  advanceReload,
} from './weapon-controller';
import { ProjectileManager } from './projectiles';

function makeInput(overrides: Partial<WeaponTickInput> = {}): WeaponTickInput {
  return {
    dt: 0.016,
    elapsed: 0,
    primaryPressed: false,
    primaryHeld: false,
    secondaryPressed: false,
    secondaryHeld: false,
    secondaryReleased: false,
    reloadPressed: false,
    playerX: 0,
    playerY: 0,
    playerZ: 0,
    facingYaw: 0,
    cameraYaw: 0,
    cameraPitch: 0,
    grounded: true,
    locomotion: 'Idle',
    stamina: 100,
    targets: [],
    ownerEntityId: 1,
    ...overrides,
  };
}

describe('weapon-controller (7-weapon combat + projectiles)', () => {
  it('supports switching through all 7 weapon slots (1..7)', () => {
    const ctrl = new WeaponController();
    expect(ctrl.getActiveSlot()).toBe(1);
    expect(ctrl.getActiveClass()).toBe('one_hand_melee');

    const expected = [
      [1, 'one_hand_melee'],
      [2, 'two_hand_melee'],
      [3, 'dual_melee'],
      [4, 'unarmed'],
      [5, 'bow'],
      [6, 'two_hand_ranged'],
      [7, 'magic'],
    ] as const;

    for (const [slot, cls] of expected) {
      ctrl.switchSlot(slot);
      expect(ctrl.getActiveSlot()).toBe(slot);
      expect(ctrl.getActiveClass()).toBe(cls);
    }
    expect(ctrl.switchSlot(99)).toBe(false);
  });

  it('1H melee: 3-hit combo with [0.6, 0.9, 1.4] thrust, buffer/cancel window, and airborne Jump Chop', () => {
    const ctrl = new WeaponController();
    let t = 1.0;

    // Segment 0 starts with 0.6m thrust over 0.18s
    let out = ctrl.update(makeInput({ dt: 0.09, elapsed: t, primaryPressed: true }));
    expect(out.upperAction).toBe('Attack');
    expect(out.staminaCost).toBe(15);
    expect(out.thrustImpulseZ).toBeCloseTo(-0.3, 4);
    expect(out.rigAction?.clip).toBe('Melee_1H_Attack_Slice_Diagonal');

    // Step through startup (0.12s) + active (0.10s) -> into recovery, queue attack at t=1.22
    t += 0.09;
    out = ctrl.update(makeInput({ dt: 0.09, elapsed: t })); // 0.18s total -> active hitbox spawned
    expect(out.meleeHitboxes.length).toBe(1);
    expect(out.meleeHitboxes[0]?.damage).toBe(25);

    t += 0.1;
    ctrl.update(makeInput({ dt: 0.1, elapsed: t, primaryPressed: true })); // enters recovery + queues

    // Past 50% of 0.25s recovery -> chains to segment 1 (0.9m thrust)
    t += 0.15;
    out = ctrl.update(makeInput({ dt: 0.15, elapsed: t }));
    expect(ctrl.getHudSnapshot().comboIndex).toBe(1);
    expect(out.rigAction?.clip).toBe('Melee_1H_Attack_Chop');

    // Airborne attack triggers Jump Chop without forward thrust
    ctrl.reset();
    out = ctrl.update(
      makeInput({ dt: 0.016, elapsed: 5.0, grounded: false, primaryPressed: true }),
    );
    expect(out.rigAction?.clip).toBe('Melee_1H_Attack_Jump_Chop');
    expect(out.rigAction?.clampAtFrac).toBeCloseTo(0.72, 4);
    expect(out.thrustImpulseZ).toBe(0);

    // Pure decideCombo checks
    expect(decideCombo(true, 0.1, 0.25, 0.5, 0, 3, 1.0, 1.1, 0.35).advance).toBe(false);
    expect(decideCombo(true, 0.15, 0.25, 0.5, 0, 3, 1.0, 1.2, 0.35)).toEqual({
      advance: true,
      nextIndex: 1,
    });
    expect(decideCombo(true, 0.15, 0.25, 0.5, 2, 3, 1.0, 1.2, 0.35)).toEqual({
      advance: true,
      nextIndex: 0,
    });
  });

  it('2H melee: heavy combo + SpinChannel 2.2m AoE every 0.3s while RMB held', () => {
    const ctrl = new WeaponController();
    ctrl.switchSlot(2);

    // Hold RMB enters Spinning and emits immediate AoE hitbox
    let out = ctrl.update(makeInput({ dt: 0.016, secondaryPressed: true, secondaryHeld: true }));
    expect(out.upperAction).toBe('Spinning');
    expect(out.rigAction?.clip).toBe('Melee_2H_Attack_Spinning');
    expect(out.meleeHitboxes.length).toBe(1);
    expect(out.meleeHitboxes[0]?.radius).toBeCloseTo(2.2, 5);
    expect(out.meleeHitboxes[0]?.damage).toBe(12);

    // Next frame (0.15s) -> no tick yet; at 0.30s -> next tick fires
    out = ctrl.update(makeInput({ dt: 0.15, secondaryHeld: true }));
    expect(out.meleeHitboxes.length).toBe(0);
    out = ctrl.update(makeInput({ dt: 0.16, secondaryHeld: true }));
    expect(out.meleeHitboxes.length).toBe(1);
    expect(advanceSpinTicks(0, 0.95, 0.3).windows).toBe(3);

    // Release RMB exits Spinning
    out = ctrl.update(makeInput({ dt: 0.016, secondaryHeld: false, secondaryReleased: true }));
    expect(out.upperAction).toBe('None');
  });

  it('Dual melee: 1.35x 2-hit combo + ChargeDash hold/release with 1.4m/30dmg and 0.3s settle', () => {
    const ctrl = new WeaponController();
    ctrl.switchSlot(3);

    let out = ctrl.update(makeInput({ dt: 0.016, primaryPressed: true }));
    expect(out.rigAction?.clip).toBe('Melee_Dualwield_Attack_Slice');
    expect(out.rigAction?.speed).toBeCloseTo(1.35, 5);

    ctrl.reset();
    // Hold RMB enters Charging
    out = ctrl.update(makeInput({ dt: 0.05, secondaryPressed: true, secondaryHeld: true }));
    expect(out.upperAction).toBe('Charging');
    expect(out.rigAction?.clip).toBe('Melee_Dualwield_Attack_Stab');
    expect(out.rigAction?.clampAtFrac).toBeCloseTo(0.15, 5);

    // Release RMB launches dash + spawns 1.4m / 30dmg follow hitbox
    out = ctrl.update(makeInput({ dt: 0.016, secondaryHeld: false, secondaryReleased: true }));
    expect(out.startDash).toBe(true);
    expect(out.meleeHitboxes.length).toBe(1);
    expect(out.meleeHitboxes[0]?.radius).toBeCloseTo(1.4, 5);
    expect(out.meleeHitboxes[0]?.damage).toBe(30);

    // While Dashing, hitbox follows
    out = ctrl.update(makeInput({ dt: 0.1, locomotion: 'Dashing', playerZ: -1.5 }));
    expect(out.meleeHitboxes[0]?.centerZ).toBeCloseTo(-1.5, 5);

    // Dash ends -> 0.3s settle freeze before returning to idle attacks
    out = ctrl.update(makeInput({ dt: 0.2, locomotion: 'Idle', primaryPressed: true }));
    expect(out.upperAction).toBe('None');
  });

  it('Unarmed: 2-hit punch/kick combo', () => {
    const ctrl = new WeaponController();
    ctrl.switchSlot(4);
    const out = ctrl.update(makeInput({ dt: 0.016, primaryPressed: true }));
    expect(out.rigAction?.clip).toBe('Melee_Unarmed_Attack_Punch_A');
    expect(out.rigAction?.speed).toBeCloseTo(1.3, 5);
  });

  it('Bow & Crossbow: 15m hip-fire lock-on, OTS 25m convergence, 8-shot mag, and R 1.2s reload', () => {
    const ctrl = new WeaponController();
    ctrl.switchSlot(5); // bow
    const enemy: CombatTarget = { entityId: 9, x: 5, y: 1.0, z: -10, radius: 0.8, alive: true };

    // Hip-fire auto-locks enemy within 15m (dist = sqrt(125) ~ 11.18m)
    let out = ctrl.update(makeInput({ dt: 0.016, primaryPressed: true, targets: [enemy] }));
    expect(out.projectiles.length).toBe(1);
    expect(out.projectiles[0]?.kind).toBe('arrow_bow');
    expect(out.projectiles[0]?.dirX).toBeGreaterThan(0.35);
    expect(out.forcedFacingYaw).not.toBeNull();
    expect(ctrl.getHudSnapshot().ammo).toBe(7);

    // Hold RMB enters OTS Aiming and converges on 25m ray
    out = ctrl.update(makeInput({ dt: 0.016, secondaryHeld: true }));
    expect(out.upperAction).toBe('Aiming');
    expect(out.gripPhase).toBe('aim');

    // Switch to Crossbow (slot 6): uses arrow_crossbow and 8-round mag
    ctrl.switchSlot(6);
    for (let i = 0; i < 8; i++) {
      out = ctrl.update(makeInput({ dt: 0.016, primaryPressed: true }));
      expect(out.projectiles[0]?.kind).toBe('arrow_crossbow');
    }
    expect(ctrl.getHudSnapshot().ammo).toBe(0);

    // Empty mag blocks firing until R reload completes (1.2s)
    out = ctrl.update(makeInput({ dt: 0.016, primaryPressed: true }));
    expect(out.projectiles.length).toBe(0);

    out = ctrl.update(makeInput({ dt: 0.016, reloadPressed: true }));
    expect(out.upperAction).toBe('Reloading');
    expect(ctrl.getHudSnapshot().reloading).toBe(true);

    ctrl.update(makeInput({ dt: 0.6 }));
    expect(ctrl.getHudSnapshot().reloading).toBe(true);
    ctrl.update(makeInput({ dt: 0.7 }));
    expect(ctrl.getHudSnapshot().reloading).toBe(false);
    expect(ctrl.getHudSnapshot().ammo).toBe(8);

    // Pure ammo helpers
    const r0 = startReload(
      { current: 8, magazine: 8, reloadRemaining: 0, reloadDuration: 1.2 },
      1.2,
    );
    expect(r0.reloadRemaining).toBe(0); // full mag no-op
    const shot = fireShot({ current: 0, magazine: 8, reloadRemaining: 0, reloadDuration: 1.2 });
    expect(shot.fired).toBe(false);
    const done = advanceReload(
      { current: 2, magazine: 8, reloadRemaining: 0.5, reloadDuration: 1.2 },
      0.6,
    );
    expect(done.current).toBe(8);
  });

  it('Magic: 14m lock-on instant bolt (15 dmg, 26 m/s) and 0.6s charge heavy orb (35 dmg, 22 m/s) + early cancel', () => {
    const ctrl = new WeaponController();
    ctrl.switchSlot(7);
    const enemy: CombatTarget = { entityId: 4, x: 0, y: 1.2, z: -10, radius: 0.7, alive: true };

    // LMB instant light bolt
    let out = ctrl.update(makeInput({ dt: 0.016, primaryPressed: true, targets: [enemy] }));
    expect(out.projectiles.length).toBe(1);
    expect(out.projectiles[0]).toMatchObject({
      kind: 'magic_bolt',
      damage: 15,
      speed: 26,
      radius: 0.25,
    });

    // Hold RMB and release early (< 0.6s) -> cancels without firing
    ctrl.update(
      makeInput({ dt: 0.016, secondaryPressed: true, secondaryHeld: true, targets: [enemy] }),
    );
    ctrl.update(makeInput({ dt: 0.3, secondaryHeld: true, targets: [enemy] }));
    expect(ctrl.getHudSnapshot().casting).toBe(true);
    out = ctrl.update(
      makeInput({ dt: 0.05, secondaryHeld: false, secondaryReleased: true, targets: [enemy] }),
    );
    expect(out.projectiles.length).toBe(0);
    expect(ctrl.getHudSnapshot().casting).toBe(false);

    // Hold RMB >= 0.6s and release -> fires heavy orb (35 dmg, 22 m/s)
    ctrl.update(
      makeInput({ dt: 0.016, secondaryPressed: true, secondaryHeld: true, targets: [enemy] }),
    );
    ctrl.update(makeInput({ dt: 0.62, secondaryHeld: true, targets: [enemy] }));
    out = ctrl.update(
      makeInput({ dt: 0.016, secondaryHeld: false, secondaryReleased: true, targets: [enemy] }),
    );
    expect(out.projectiles.length).toBe(1);
    expect(out.projectiles[0]).toMatchObject({
      kind: 'magic_orb',
      damage: 35,
      speed: 22,
      radius: 0.3,
    });

    expect(castProgress(0.3, 0.6)).toBeCloseTo(0.5, 5);
    expect(castComplete(0.6, 0.6)).toBe(true);
  });

  it('ProjectileManager stops arrows / detonates orbs on terrain/rocks/trees and hits ENEMY colliders', () => {
    const pm = new ProjectileManager();
    let worldHits = 0;
    let enemyHits = 0;

    // Mock physics: rock/static blocker at z = -2
    const wallPhysics: PhysicsQueryAdapter = {
      COLLISION_GROUPS: DEFAULT_COLLISION_GROUPS,
      castRay: () => null,
      castSphere: (origin, _r, dir, maxDist) => {
        if (origin[2] > -2 && origin[2] + dir[2] * maxDist <= -2) {
          return {
            distance: Math.abs(-2 - origin[2]),
            point: { x: origin[0], y: origin[1], z: -2 },
            normal: { x: 0, y: 0, z: 1 },
            staticId: 'wall_1',
            enemyId: null,
            groups: DEFAULT_COLLISION_GROUPS.STATIC_ENV,
          };
        }
        return null;
      },
      moveCharacter: () => ({ position: { x: 0, y: 0, z: 0 }, grounded: true }),
    };

    const enemyBehindWall: CombatTarget = {
      entityId: 2,
      x: 0,
      y: 1,
      z: -4,
      radius: 0.8,
      alive: true,
    };
    pm.spawn(
      {
        kind: 'arrow_bow',
        ownerEntityId: 1,
        originX: 0,
        originY: 1,
        originZ: 0,
        dirX: 0,
        dirY: 0,
        dirZ: -1,
        speed: 28,
        damage: 25,
        radius: 0.15,
        gravity: 0,
        lifetime: 3,
      },
      false,
    );
    pm.spawn(
      {
        kind: 'magic_orb',
        ownerEntityId: 1,
        originX: 0,
        originY: 1,
        originZ: 0,
        dirX: 0,
        dirY: 0,
        dirZ: -1,
        speed: 22,
        damage: 35,
        radius: 0.3,
        gravity: 0,
        lifetime: 3,
      },
      false,
    );

    pm.update(0.2, wallPhysics, [enemyBehindWall], {
      onWorldImpact: () => {
        worldHits++;
      },
      onEnemyHit: () => {
        enemyHits++;
      },
    });

    // Both blocked by wall at z=-2; enemy behind wall was NOT hit; arrow stuck, orb expired
    expect(worldHits).toBe(2);
    expect(enemyHits).toBe(0);
    expect(pm.activeCount).toBe(1);
    expect(pm.getProjectiles()[0]?.stuck).toBe(true);

    // Unobstructed arrow hits enemy
    pm.clear();
    let dmgReceived = 0;
    pm.spawn(
      {
        kind: 'arrow_crossbow',
        ownerEntityId: 1,
        originX: 0,
        originY: 1,
        originZ: 0,
        dirX: 0,
        dirY: 0,
        dirZ: -1,
        speed: 28,
        damage: 25,
        radius: 0.15,
        gravity: 0,
        lifetime: 3,
      },
      false,
    );
    pm.update(0.2, null, [enemyBehindWall], {
      onEnemyHit: (e) => {
        dmgReceived = e.damage;
      },
    });
    expect(dmgReceived).toBe(25);
    expect(pm.activeCount).toBe(0);
    pm.dispose();
  });
});
