import { describe, expect, it } from 'vite-plus/test';
import {
  InputManager,
  type InputDocumentLike,
  type InputTargetLike,
  type InputWindowLike,
} from '../core/input';
import {
  DEFAULT_LOCOMOTION_CONFIG,
  createInitialPlayerFsmState,
  tickPlayerFsm,
} from '../gameplay/player/locomotion-fsm';
import {
  STICK_DEAD_ZONE,
  STICK_RADIUS,
  computeFloatingStick,
  shouldEnableTouchControls,
} from './touch-controls';
import { TOUCH_BUTTONS, TOUCH_SKILL_META, TOUCH_WEAPONS } from './touch-icons';

class FakeEventTarget implements InputWindowLike, InputTargetLike {
  private readonly listeners = new Map<string, Set<(payload: unknown) => void>>();

  addEventListener(event: string, listener: (payload: never) => void): void {
    const bucket = this.listeners.get(event) ?? new Set();
    bucket.add(listener as (payload: unknown) => void);
    this.listeners.set(event, bucket);
  }

  removeEventListener(event: string, listener: (payload: never) => void): void {
    this.listeners.get(event)?.delete(listener as (payload: unknown) => void);
  }

  emit(event: string, payload?: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) {
      listener(payload);
    }
  }
}

class FakeDocument extends FakeEventTarget implements InputDocumentLike {
  activeElement: unknown = null;
  pointerLockElement: unknown = null;
}

function createTestInputManager(): { im: InputManager; win: FakeEventTarget } {
  const win = new FakeEventTarget();
  const doc = new FakeDocument();
  const canvas = new FakeEventTarget();
  return { im: new InputManager(canvas, { win, doc }), win };
}

describe('mobile landscape touch controls', () => {
  it('detects touch devices and honors ?touch=1 / ?touch=0 URL overrides', () => {
    expect(shouldEnableTouchControls('?touch=1', { coarsePointer: false, maxTouchPoints: 0 })).toBe(
      true,
    );
    expect(shouldEnableTouchControls('?touch=0', { coarsePointer: true, maxTouchPoints: 5 })).toBe(
      false,
    );
    expect(shouldEnableTouchControls('', { coarsePointer: true, maxTouchPoints: 5 })).toBe(true);
    expect(shouldEnableTouchControls('', { coarsePointer: false, maxTouchPoints: 0 })).toBe(false);
    expect(shouldEnableTouchControls('', { coarsePointer: true, maxTouchPoints: 0 })).toBe(false);
  });

  it('solves floating analog joystick deadzone, ramp, and base follow beyond radius', () => {
    const dead = computeFloatingStick(120, 260, 120, 260 - STICK_RADIUS * STICK_DEAD_ZONE * 0.8);
    expect(dead.forward).toBe(0);
    expect(dead.right).toBe(0);
    expect(dead.centerX).toBe(120);

    const midDist = STICK_RADIUS * ((1 + STICK_DEAD_ZONE) * 0.5);
    const half = computeFloatingStick(120, 260, 120, 260 - midDist);
    expect(half.forward).toBeCloseTo(0.5, 4);
    expect(half.right).toBeCloseTo(0, 5);

    const pulled = computeFloatingStick(120, 260, 120 + STICK_RADIUS + 30, 260);
    expect(pulled.centerX).toBeCloseTo(150, 5);
    expect(pulled.knobX).toBeCloseTo(STICK_RADIUS, 5);
    expect(pulled.right).toBeCloseTo(1, 5);
    expect(pulled.forward).toBeCloseTo(0, 5);
  });

  it('lays out the right-thumb fan buttons without any overlapping hit circles', () => {
    expect(TOUCH_WEAPONS).toHaveLength(7);
    expect(TOUCH_SKILL_META[5]?.toggle).toBe(true);
    expect(TOUCH_SKILL_META[6]?.toggle).toBe(true);
    expect(TOUCH_SKILL_META[1]).toBeUndefined();

    for (const [index, a] of TOUCH_BUTTONS.entries()) {
      for (const b of TOUCH_BUTTONS.slice(index + 1)) {
        const ax = a.right + a.size * 0.5;
        const ay = a.bottom + a.size * 0.5;
        const bx = b.right + b.size * 0.5;
        const by = b.bottom + b.size * 0.5;
        const centerDist = Math.hypot(ax - bx, ay - by);
        const minClearance = (a.size + b.size) * 0.5 + 10;
        expect(centerDist).toBeGreaterThanOrEqual(minClearance);
      }
    }
  });

  it('routes virtual buttons, look deltas, and analog stick speeds through InputManager & locomotion FSM', () => {
    const { im, win } = createTestInputManager();
    im.setVirtualMoveAxes(0.4, -0.3);
    expect(im.getMoveAxes()).toEqual({ forward: 0.4, right: -0.3 });

    win.emit('keydown', { code: 'KeyW', preventDefault() {} });
    expect(im.getMoveAxes()).toEqual({ forward: 1, right: 0 });
    win.emit('keyup', { code: 'KeyW' });
    expect(im.getMoveAxes()).toEqual({ forward: 0.4, right: -0.3 });

    im.pressVirtual('Digit5');
    im.releaseVirtual('Digit5');
    expect(im.consumeWeaponSlot()).toBe(5);
    im.addLookDelta(24, -12);
    expect(im.consumePointerDelta()).toEqual({ dx: 24, dy: -12 });
    im.endFrame();

    const walkState = createInitialPlayerFsmState();
    const walkOut = tickPlayerFsm(
      walkState,
      {
        moveForward: 0.4,
        moveRight: 0,
        cameraYaw: 0,
        jumpPressed: false,
        jumpReleased: false,
        dodgePressed: false,
      },
      0.1,
    );
    expect(walkOut.desiredDeltaZ).toBeCloseTo(-DEFAULT_LOCOMOTION_CONFIG.speed * 0.4 * 0.1, 4);

    const diagState = createInitialPlayerFsmState();
    const diagOut = tickPlayerFsm(
      diagState,
      {
        moveForward: 1,
        moveRight: 1,
        cameraYaw: 0,
        jumpPressed: false,
        jumpReleased: false,
        dodgePressed: false,
      },
      0.1,
    );
    const diagDist = Math.hypot(diagOut.desiredDeltaX, diagOut.desiredDeltaZ);
    expect(diagDist).toBeCloseTo(DEFAULT_LOCOMOTION_CONFIG.speed * 0.1, 4);

    win.emit('blur');
    expect(im.getMoveAxes()).toEqual({ forward: 0, right: 0 });
    im.dispose();
  });
});
