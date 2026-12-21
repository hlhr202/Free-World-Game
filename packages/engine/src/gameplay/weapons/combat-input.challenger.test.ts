import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { InputManager } from '../../core/input';
import { EncounterSystem, shouldResetEncounterFromInput } from '../encounter/encounter-system';
import {
  createInitialPlayerFsmState,
  startChargeDash,
  tickPlayerFsm,
} from '../player/locomotion-fsm';
import { WeaponController } from './weapon-controller';
import { resolveMeleeTargets, type CombatTarget, type WeaponTickInput } from './weapon-types';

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

describe('combat & input isolation challenger probes', () => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevInput = (globalThis as Record<string, unknown>).HTMLInputElement;
  const prevTextarea = (globalThis as Record<string, unknown>).HTMLTextAreaElement;
  const prevSelect = (globalThis as Record<string, unknown>).HTMLSelectElement;

  afterEach(() => {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    (globalThis as Record<string, unknown>).HTMLInputElement = prevInput;
    (globalThis as Record<string, unknown>).HTMLTextAreaElement = prevTextarea;
    (globalThis as Record<string, unknown>).HTMLSelectElement = prevSelect;
  });

  it('rapidly switches weapons 1..7 mid-combo and mid-cast without leaking action states', () => {
    const wc = new WeaponController();
    const out1 = wc.update(makeInput({ primaryPressed: true }));
    expect(out1.upperAction).toBe('Attack');

    wc.switchSlot(7);
    const out7 = wc.update(makeInput({ secondaryPressed: true, secondaryHeld: true }));
    expect(out7.upperAction).toBe('Casting');
    expect(wc.getHudSnapshot().casting).toBe(true);

    for (const s of [1, 2, 3, 4, 5, 6, 7, 1]) {
      wc.switchSlot(s);
      const snap = wc.getHudSnapshot();
      expect(snap.casting).toBe(false);
      expect(snap.reloading).toBe(false);
      expect(snap.charging).toBe(false);
      expect(snap.spinning).toBe(false);
      expect(snap.aiming).toBe(false);
      expect(snap.comboIndex).toBe(0);
    }
  });

  it('isolates KeyR reload from encounter reset in all states and checks Backspace 0.79s vs 0.81s', () => {
    const winEmitter = new EventEmitter();
    const docEmitter = new EventEmitter();
    const targetEmitter = new EventEmitter();
    (globalThis as Record<string, unknown>).HTMLInputElement = class {};
    (globalThis as Record<string, unknown>).HTMLTextAreaElement = class {};
    (globalThis as Record<string, unknown>).HTMLSelectElement = class {};
    globalThis.window = Object.assign(winEmitter, {
      addEventListener: winEmitter.on.bind(winEmitter),
      removeEventListener: winEmitter.off.bind(winEmitter),
    }) as unknown as Window & typeof globalThis;
    globalThis.document = Object.assign(docEmitter, {
      activeElement: null,
      pointerLockElement: null,
      addEventListener: docEmitter.on.bind(docEmitter),
      removeEventListener: docEmitter.off.bind(docEmitter),
    }) as unknown as Document;
    const canvas = Object.assign(targetEmitter, {
      addEventListener: targetEmitter.on.bind(targetEmitter),
      removeEventListener: targetEmitter.off.bind(targetEmitter),
    }) as unknown as HTMLElement;

    const im = new InputManager(canvas);
    const enc = new EncounterSystem();

    for (const phase of ['Pending', 'Active', 'Completed', 'Failed'] as const) {
      enc.setPhaseForTest(phase);
      winEmitter.emit('keydown', { code: 'KeyR', preventDefault() {} });
      expect(im.consumeReloadPressed()).toBe(true);
      const reset = im.consumeResetHold(0.016);
      expect(reset).toBe(false);
      expect(
        shouldResetEncounterFromInput({
          f8Pressed: false,
          backspaceHoldSeconds: 0.79,
          rPressed: true,
        }),
      ).toBe(false);
      const res = enc.update({
        playerPosition: { x: 0, y: 0, z: -14 },
        enemyDefeatedObserved: false,
        playerDeadObserved: false,
        resetRequested: reset,
      });
      expect(res.phase).toBe(phase);
      im.endFrame();
      winEmitter.emit('keyup', { code: 'KeyR' });
      im.endFrame();
    }

    winEmitter.emit('keydown', { code: 'Backspace', preventDefault() {} });
    expect(im.consumeResetHold(0.79)).toBe(false);
    expect(im.getResetHoldProgress()).toBeCloseTo(0.79 / 0.8, 4);
    expect(im.consumeResetHold(0.02)).toBe(true);
    expect(im.consumeResetHold(0.01)).toBe(false);
    winEmitter.emit('keyup', { code: 'Backspace' });
    im.endFrame();

    winEmitter.emit('keydown', { code: 'Backspace', preventDefault() {} });
    expect(im.consumeResetHold(0.02)).toBe(false);

    im.dispose();
    enc.dispose();
  });

  it('enforces Magic 0.6s boundary, Bow/Crossbow 8-shot exhaustion + reload, and DualMelee ChargeDash deduplication', () => {
    const wc = new WeaponController();
    wc.switchSlot(7);

    // 0.599s early cancel
    wc.update(makeInput({ secondaryPressed: true, secondaryHeld: true }));
    wc.update(makeInput({ dt: 0.59, secondaryHeld: true }));
    const early = wc.update(
      makeInput({ dt: 0.009, secondaryHeld: false, secondaryReleased: true }),
    );
    expect(early.projectiles).toHaveLength(0);

    // 0.600s full charge
    wc.update(makeInput({ secondaryPressed: true, secondaryHeld: true }));
    wc.update(makeInput({ dt: 0.584, secondaryHeld: true }));
    const ready = wc.update(
      makeInput({ dt: 0.016, secondaryHeld: false, secondaryReleased: true }),
    );
    expect(ready.projectiles).toHaveLength(1);
    expect(ready.projectiles[0]?.kind).toBe('magic_orb');

    // Bow & Crossbow 8-shot exhaustion + reload rejection mid-reload
    for (const slot of [5, 6]) {
      wc.switchSlot(slot);
      let fired = 0;
      for (let i = 0; i < 10; i++) {
        fired += wc.update(makeInput({ primaryPressed: true })).projectiles.length;
      }
      expect(fired).toBe(8);
      expect(wc.getHudSnapshot().ammo).toBe(0);

      wc.update(makeInput({ reloadPressed: true }));
      const mid = wc.update(makeInput({ dt: 0.5, reloadPressed: true, primaryPressed: true }));
      expect(mid.projectiles).toHaveLength(0);
      expect(wc.getHudSnapshot().reloading).toBe(true);

      wc.update(makeInput({ dt: 0.7 }));
      expect(wc.getHudSnapshot().reloading).toBe(false);
      expect(wc.getHudSnapshot().ammo).toBe(8);
    }

    // DualMelee ChargeDash singleFollowKey deduplicates across dash frames
    wc.switchSlot(3);
    const fsm = createInitialPlayerFsmState();
    const enemy: CombatTarget = {
      entityId: 99,
      enemyId: 'skel_1',
      x: 0,
      y: 0.9,
      z: -1.5,
      radius: 0.55,
      alive: true,
    };
    const followKeys = new Map<string, Set<number>>();
    let totalDamage = 0;
    let hits = 0;

    wc.update(makeInput({ secondaryPressed: true, secondaryHeld: true }));
    const dashOut = wc.update(
      makeInput({ secondaryHeld: false, secondaryReleased: true, targets: [enemy] }),
    );
    if (dashOut.startDash) startChargeDash(fsm, dashOut.dashDirX, dashOut.dashDirZ);
    resolveMeleeTargets(1, dashOut.meleeHitboxes, [enemy], followKeys, (e) => {
      totalDamage += e.damage;
      hits++;
    });

    let pz = 0;
    for (let f = 0; f < 20; f++) {
      const step = tickPlayerFsm(
        fsm,
        {
          moveForward: 0,
          moveRight: 0,
          cameraYaw: 0,
          jumpPressed: false,
          jumpReleased: false,
          dodgePressed: false,
        },
        0.016,
      );
      pz += step.desiredDeltaZ;
      const out = wc.update(
        makeInput({
          dt: 0.016,
          elapsed: 0.032 + f * 0.016,
          playerZ: pz,
          locomotion: fsm.locomotion,
          targets: [enemy],
        }),
      );
      resolveMeleeTargets(1, out.meleeHitboxes, [enemy], followKeys, (e) => {
        totalDamage += e.damage;
        hits++;
      });
    }
    expect(hits).toBe(1);
    expect(totalDamage).toBe(30);
    expect(fsm.locomotion).toBe('Idle');
  });
});
