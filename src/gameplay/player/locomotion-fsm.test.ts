import { describe, expect, it } from 'vite-plus/test';
import {
  DEFAULT_LOCOMOTION_CONFIG,
  DEFAULT_PLAYER_COMBAT_CORE,
  applyHitToPlayer,
  applyJumpCut,
  computeCameraRelativeMoveDir,
  createInitialPlayerFsmState,
  notifyGroundContact,
  resetPlayerFsm,
  selectDodgeClip,
  tickPlayerFsm,
  tryStartDodge,
  tryStartJump,
} from './locomotion-fsm';

const baseInput = () => ({
  moveForward: 0,
  moveRight: 0,
  cameraYaw: 0,
  jumpPressed: false,
  jumpReleased: false,
  dodgePressed: false,
});

describe('locomotion-fsm', () => {
  it('applies variable jump launch and release velocity cut', () => {
    const state = createInitialPlayerFsmState();
    const jumped = tryStartJump(state, DEFAULT_LOCOMOTION_CONFIG);
    expect(jumped).toBe(true);
    expect(state.locomotion).toBe('Airborne');
    expect(state.grounded).toBe(false);
    expect(state.vy).toBeCloseTo(8.5, 5);

    // Releasing Space while ascending multiplies upward velocity by 0.45
    const cutVy = applyJumpCut(state.vy, true, DEFAULT_LOCOMOTION_CONFIG.jumpCutMultiplier);
    expect(cutVy).toBeCloseTo(8.5 * 0.45, 5);

    // Releasing while descending does not alter velocity
    expect(applyJumpCut(-4.0, true, 0.45)).toBeCloseTo(-4.0, 5);

    // Tick with jumpReleased cuts vy before applying gravity
    tickPlayerFsm(state, { ...baseInput(), jumpReleased: true }, 0.05);
    expect(state.vy).toBeCloseTo(8.5 * 0.45 + -20.0 * 0.05, 5);

    // Step until descending, then land
    tickPlayerFsm(state, baseInput(), 0.25);
    expect(state.vy).toBeLessThan(0);
    const landed = notifyGroundContact(state, true);
    expect(landed).toBe(true);
    expect(state.locomotion).toBe('Idle');
    expect(state.vy).toBe(0);
  });

  it('enforces dodge stamina, cooldown, distance, i-frames, and directional clips', () => {
    const state = createInitialPlayerFsmState();
    state.facingYaw = 0; // facing -Z

    // Rightward dodge relative to facing (0)
    const started = tryStartDodge(state, 1, 0);
    expect(started).toBe(true);
    expect(state.locomotion).toBe('Dodging');
    expect(state.stamina).toBeCloseTo(80, 5);
    expect(state.dodgeCooldown).toBeCloseTo(1.2, 5);
    expect(state.iframeTimer).toBeCloseTo(0.25, 5);
    expect(state.dodgeClip).toBe('Dodge_Right');
    expect(selectDodgeClip(0, -1, 0)).toBe('Dodge_Forward');
    expect(selectDodgeClip(0, 1, 0)).toBe('Dodge_Backward');
    expect(selectDodgeClip(-1, 0, 0)).toBe('Dodge_Left');

    // Damage during i-frames is ignored
    const hitDuringIframe = applyHitToPlayer(state, 25, 0, 1);
    expect(hitDuringIframe.applied).toBe(false);
    expect(state.hp).toBe(100);

    // Advance full dodge duration (0.25s) in 5 steps -> 3.5m traveled
    let totalX = 0;
    for (let i = 0; i < 5; i++) {
      const out = tickPlayerFsm(state, baseInput(), 0.05);
      totalX += out.desiredDeltaX;
    }
    expect(totalX).toBeCloseTo(3.5, 4);
    expect(state.locomotion).toBe('Idle');
    expect(state.iframeTimer).toBe(0);

    // Cannot dodge again during cooldown
    expect(tryStartDodge(state, 0, -1)).toBe(false);

    // Wait out remaining cooldown (1.2 - 0.25 = 0.95s)
    for (let i = 0; i < 10; i++) {
      tickPlayerFsm(state, baseInput(), 0.1);
    }
    expect(state.dodgeCooldown).toBe(0);

    // Cannot dodge without enough stamina (< 20)
    state.stamina = 19.9;
    expect(tryStartDodge(state, 0, -1)).toBe(false);
  });

  it('allows dodge to cancel melee attack recovery and orthogonal upperAction', () => {
    const state = createInitialPlayerFsmState();
    state.upperAction = 'Attack';
    state.locomotion = 'Idle';

    const out = tickPlayerFsm(state, { ...baseInput(), moveForward: 1, dodgePressed: true }, 0.016);
    expect(out.dodgeStarted).toBe(true);
    expect(state.locomotion).toBe('Dodging');
    expect(state.upperAction).toBe('None');
  });

  it('handles HitStagger knockback, hit flash, stamina regen, and Dead -> reset', () => {
    const state = createInitialPlayerFsmState();
    state.stamina = 40;
    state.upperAction = 'Spinning';

    // Non-lethal hit interrupts upperAction and applies knockback + flash
    const hit = applyHitToPlayer(state, 30, 0, 1);
    expect(hit).toEqual({ applied: true, lethal: false });
    expect(state.hp).toBe(70);
    expect(state.locomotion).toBe('HitStagger');
    expect(state.upperAction).toBe('None');
    expect(state.staggerTimer).toBeCloseTo(DEFAULT_PLAYER_COMBAT_CORE.hitReactionDuration, 5);
    expect(state.hitFlashTimer).toBeCloseTo(DEFAULT_PLAYER_COMBAT_CORE.hitFlashDuration, 5);

    let kbZ = 0;
    for (let i = 0; i < 6; i++) {
      const out = tickPlayerFsm(state, baseInput(), 0.05);
      kbZ += out.desiredDeltaZ;
    }
    // 1.5m knockback over 0.18s completes within 0.3s stagger
    expect(kbZ).toBeCloseTo(1.5, 4);
    expect(state.locomotion).toBe('Idle');

    // Stamina regenerates at 20/s
    const stamBefore = state.stamina;
    tickPlayerFsm(state, baseInput(), 0.5);
    expect(state.stamina).toBeCloseTo(stamBefore + 10, 4);

    // Lethal hit transitions to Dead and blocks further transitions
    const lethal = applyHitToPlayer(state, 100, 0, 1);
    expect(lethal).toEqual({ applied: true, lethal: true });
    expect(state.hp).toBe(0);
    expect(state.locomotion).toBe('Dead');
    expect(tryStartJump(state)).toBe(false);
    expect(tryStartDodge(state, 0, -1)).toBe(false);
    expect(applyHitToPlayer(state, 10, 0, 1).applied).toBe(false);

    // Reset restores full health, stamina, and Idle/None state
    resetPlayerFsm(state);
    expect(state.locomotion).toBe('Idle');
    expect(state.upperAction).toBe('None');
    expect(state.hp).toBe(100);
    expect(state.stamina).toBe(100);
  });

  it('computes camera-relative movement direction accurately', () => {
    const fwd = computeCameraRelativeMoveDir(1, 0, 0);
    expect(fwd.x).toBeCloseTo(0, 5);
    expect(fwd.z).toBeCloseTo(-1, 5);

    const turned = computeCameraRelativeMoveDir(1, 0, Math.PI / 2);
    expect(turned.x).toBeCloseTo(-1, 5);
    expect(turned.z).toBeCloseTo(0, 5);
  });
});
