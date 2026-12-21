import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vite-plus/test';
import { InputManager } from '../core/input';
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

function createTestInputManager(): { im: InputManager; win: EventEmitter } {
  const win = new EventEmitter();
  const doc = new EventEmitter();
  const target = new EventEmitter();
  (globalThis as Record<string, unknown>).HTMLInputElement = class {};
  (globalThis as Record<string, unknown>).HTMLTextAreaElement = class {};
  (globalThis as Record<string, unknown>).HTMLSelectElement = class {};
  globalThis.window = Object.assign(win, {
    addEventListener: win.on.bind(win),
    removeEventListener: win.off.bind(win),
  }) as unknown as Window & typeof globalThis;
  globalThis.document = Object.assign(doc, {
    activeElement: null,
    pointerLockElement: null,
    addEventListener: doc.on.bind(doc),
    removeEventListener: doc.off.bind(doc),
  }) as unknown as Document;
  const canvas = Object.assign(target, {
    addEventListener: target.on.bind(target),
    removeEventListener: target.off.bind(target),
  }) as unknown as HTMLElement;
  return { im: new InputManager(canvas), win };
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
    // Inside deadzone -> zero movement
    const dead = computeFloatingStick(120, 260, 120, 260 - STICK_RADIUS * STICK_DEAD_ZONE * 0.8);
    expect(dead.forward).toBe(0);
    expect(dead.right).toBe(0);
    expect(dead.centerX).toBe(120);

    // Halfway between deadzone and rim -> partial analog speed
    const midDist = STICK_RADIUS * ((1 + STICK_DEAD_ZONE) * 0.5);
    const half = computeFloatingStick(120, 260, 120, 260 - midDist);
    expect(half.forward).toBeCloseTo(0.5, 4);
    expect(half.right).toBeCloseTo(0, 5);

    // Dragged 30px past rim to the right -> base pulls 30px right and output clamps to +1 right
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

    for (let i = 0; i < TOUCH_BUTTONS.length; i++) {
      for (let j = i + 1; j < TOUCH_BUTTONS.length; j++) {
        const a = TOUCH_BUTTONS[i]!;
        const b = TOUCH_BUTTONS[j]!;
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

    // Physical WASD overrides virtual joystick while pressed
    win.emit('keydown', { code: 'KeyW', preventDefault() {} });
    expect(im.getMoveAxes()).toEqual({ forward: 1, right: 0 });
    win.emit('keyup', { code: 'KeyW' });
    expect(im.getMoveAxes()).toEqual({ forward: 0.4, right: -0.3 });

    // Virtual button tap & hold semantics + look delta
    im.pressVirtual('Digit5');
    im.releaseVirtual('Digit5');
    expect(im.consumeWeaponSlot()).toBe(5);
    im.addLookDelta(24, -12);
    expect(im.consumePointerDelta()).toEqual({ dx: 24, dy: -12 });
    im.endFrame();

    // Analog walk speed vs full keyboard sprint speed in locomotion FSM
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

    // Diagonal keyboard (1, 1) still clamps to 1.0x speed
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

    // Blur zeroes virtual axes
    win.emit('blur');
    expect(im.getMoveAxes()).toEqual({ forward: 0, right: 0 });
    im.dispose();
  });
});
