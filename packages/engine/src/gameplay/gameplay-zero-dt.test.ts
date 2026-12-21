import { EventEmitter } from 'node:events';
import { PerspectiveCamera, Scene } from 'three/webgpu';
import { createDocumentStore } from '@free-world/shared';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import type { AssetRegistry } from '../core/asset-registry';
import { InputManager } from '../core/input';
import {
  computeFrameSimulationTiming,
  MIN_ACTIVE_RAW_DT_SECONDS,
} from '../host/world-systems-assembly';
import { createPhysicsQueryAdapter, PLAYER_CAPSULE } from './gameplay-session-views';
import { GameplaySession, type GameplayTickMetrics } from './gameplay-session';
import { COLLISION_GROUPS, PhysicsWorld } from '../physics/physics-world';
import { PlayerController } from './player/player-controller';

class MockDomNode extends EventEmitter {
  readonly tagName: string;
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly children: MockDomNode[] = [];
  parentElement: MockDomNode | null = null;
  textContent = '';
  clientWidth = 1280;
  clientHeight = 720;
  private classSet = new Set<string>();

  readonly classList = {
    add: (...tokens: string[]) => tokens.forEach((t) => t && this.classSet.add(t)),
    remove: (...tokens: string[]) => tokens.forEach((t) => this.classSet.delete(t)),
    toggle: (token: string, force?: boolean) => {
      const next = force ?? !this.classSet.has(token);
      if (next) this.classSet.add(token);
      else this.classSet.delete(token);
      return next;
    },
    contains: (token: string) => this.classSet.has(token),
  };

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
  }

  get className(): string {
    return [...this.classSet].join(' ');
  }

  set className(value: string) {
    this.classSet = new Set(value.split(/\s+/).filter(Boolean));
  }

  append(...nodes: MockDomNode[]): void {
    for (const node of nodes) {
      node.parentElement = this;
      if (!this.children.includes(node)) this.children.push(node);
    }
  }

  remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }

  addEventListener(event: string, fn: (...args: unknown[]) => void): void {
    this.on(event, fn);
  }

  removeEventListener(event: string, fn: (...args: unknown[]) => void): void {
    this.off(event, fn);
  }
}

const origWindow = globalThis.window;
const origDocument = globalThis.document;

afterEach(() => {
  globalThis.window = origWindow;
  globalThis.document = origDocument;
});

async function createSessionHarness() {
  const win = new EventEmitter();
  const doc = new EventEmitter();
  (globalThis as Record<string, unknown>).HTMLInputElement = class {};
  (globalThis as Record<string, unknown>).HTMLTextAreaElement = class {};
  (globalThis as Record<string, unknown>).HTMLSelectElement = class {};
  globalThis.window = Object.assign(win, {
    innerWidth: 1280,
    innerHeight: 720,
    performance: globalThis.performance,
    addEventListener: win.on.bind(win),
    removeEventListener: win.off.bind(win),
    setTimeout: (() => 1) as unknown as typeof window.setTimeout,
    clearTimeout: (() => {}) as typeof window.clearTimeout,
  }) as unknown as Window & typeof globalThis;
  globalThis.document = Object.assign(doc, {
    activeElement: null,
    pointerLockElement: null,
    createElement: (tag: string) => new MockDomNode(tag),
    addEventListener: doc.on.bind(doc),
    removeEventListener: doc.off.bind(doc),
  }) as unknown as Document;

  const container = new MockDomNode('div') as unknown as HTMLElement;
  const canvas = new MockDomNode('canvas') as unknown as HTMLCanvasElement;
  const scene = new Scene();
  const camera = new PerspectiveCamera(55, 1280 / 720, 0.2, 6000);
  const store = createDocumentStore();
  const assets = {
    loadGltf: async () => {
      throw new Error('stubbed asset');
    },
  } as unknown as AssetRegistry;

  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const input = new InputManager(canvas);
  const session = new GameplaySession({ container, canvas, scene, camera, store, assets });
  await session.readyPromise;
  warnSpy.mockRestore();

  const baseMetrics: GameplayTickMetrics = {
    drawCalls: 10,
    activePatches: 16,
    grassCount: 1024,
    treeCount: 0,
    qualityTier: 'balanced',
    viewportWidth: 1280,
    viewportHeight: 720,
  };

  return { win, input, session, baseMetrics };
}

describe('Zero-delta RAF tick vs explicit timeScale <= 0 pause handling', () => {
  it('distinguishes quantized nowMs <= lastTimeMs RAF ticks in active Play mode from explicit 0x pause and Edit mode', () => {
    // Quantized identical timestamp (nowMs === lastTimeMs) in Play mode with timeScale = 1
    const zeroTick = computeFrameSimulationTiming({
      nowMs: 1000,
      lastTimeMs: 1000,
      playMode: true,
      timeScale: 1,
    });
    expect(zeroTick.rawDt).toBe(0);
    expect(zeroTick.dt).toBe(0);
    expect(zeroTick.simulationPaused).toBe(false);
    expect(zeroTick.simDt).toBeCloseTo(MIN_ACTIVE_RAW_DT_SECONDS, 8);

    // Vsync timestamp slightly earlier than performance.now() baseline in slow-mo (0.25x)
    const earlyVsync = computeFrameSimulationTiming({
      nowMs: 998.4,
      lastTimeMs: 1000,
      playMode: true,
      timeScale: 0.25,
    });
    expect(earlyVsync.rawDt).toBe(0);
    expect(earlyVsync.simulationPaused).toBe(false);
    expect(earlyVsync.simDt).toBeCloseTo(MIN_ACTIVE_RAW_DT_SECONDS * 0.25, 8);

    // Explicit 0x timeScale pause in Play mode freezes simulation even when nowMs advances
    const pausedZeroScale = computeFrameSimulationTiming({
      nowMs: 1016.67,
      lastTimeMs: 1000,
      playMode: true,
      timeScale: 0,
    });
    expect(pausedZeroScale.rawDt).toBeCloseTo(0.01667, 5);
    expect(pausedZeroScale.simulationPaused).toBe(true);
    expect(pausedZeroScale.simDt).toBe(0);

    // Studio Edit mode freezes simulation regardless of timeScale
    const editMode = computeFrameSimulationTiming({
      nowMs: 1016.67,
      lastTimeMs: 1000,
      playMode: false,
      timeScale: 1,
    });
    expect(editMode.simulationPaused).toBe(true);
    expect(editMode.simDt).toBe(0);
  });

  it('consumes Digit1..Digit7, KeyR, Space, and F8 on quantized rawDt === 0 frames before input.endFrame()', async () => {
    const { win, input, session, baseMetrics } = await createSessionHarness();
    let simElapsed = 0;

    // Cycle all 7 weapon slots solely on quantized nowMs === lastTimeMs RAF frames!
    for (const slot of [2, 3, 4, 5, 6, 7, 1, 5] as const) {
      win.emit('keydown', { code: `Digit${slot}`, preventDefault() {} });
      win.emit('keyup', { code: `Digit${slot}`, preventDefault() {} });

      const timing = computeFrameSimulationTiming({
        nowMs: 2500,
        lastTimeMs: 2500,
        playMode: true,
        timeScale: 1,
      });
      simElapsed += timing.simDt;
      const snap = session.update(timing.simDt, simElapsed, input, {
        ...baseMetrics,
        simulationPaused: timing.simulationPaused,
        frameDt: timing.dt,
      });
      input.endFrame();

      expect(snap.player.weapon.slot).toBe(slot);
    }

    // Fire bow once on a normal frame so ammo drops below magazine, then press KeyR on a rawDt === 0 frame
    win.emit('keydown', { code: 'KeyJ', preventDefault() {} });
    session.update(1 / 60, (simElapsed += 1 / 60), input, {
      ...baseMetrics,
      simulationPaused: false,
      frameDt: 1 / 60,
    });
    input.endFrame();
    win.emit('keyup', { code: 'KeyJ', preventDefault() {} });
    session.update(0.35, (simElapsed += 0.35), input, {
      ...baseMetrics,
      simulationPaused: false,
      frameDt: 0.35,
    });
    input.endFrame();
    expect(session.getWorldState().player.weapon.ammo).toBeLessThan(
      session.getWorldState().player.weapon.magazine,
    );

    win.emit('keydown', { code: 'KeyR', preventDefault() {} });
    win.emit('keyup', { code: 'KeyR', preventDefault() {} });
    const reloadZero = computeFrameSimulationTiming({
      nowMs: 3000,
      lastTimeMs: 3000,
      playMode: true,
      timeScale: 1,
    });
    const reloadSnap = session.update(reloadZero.simDt, (simElapsed += reloadZero.simDt), input, {
      ...baseMetrics,
      simulationPaused: reloadZero.simulationPaused,
      frameDt: reloadZero.dt,
    });
    input.endFrame();
    expect(reloadSnap.player.weapon.reloading).toBe(true);

    // Press Space on a rawDt === 0 frame (even if caller passes dt = 0 directly while unpaused): jump starts cleanly
    win.emit('keydown', { code: 'Space', preventDefault() {} });
    const jumpSnap = session.update(0, simElapsed, input, {
      ...baseMetrics,
      simulationPaused: false,
      frameDt: 0,
    });
    input.endFrame();
    win.emit('keyup', { code: 'Space', preventDefault() {} });
    expect(jumpSnap.player.locomotion).toBe('Airborne');
    expect(session.player.fsm.vy).toBeGreaterThan(0);

    // Move away from spawn, then press F8 on a rawDt === 0 frame -> resets player to spawn
    win.emit('keydown', { code: 'KeyW', preventDefault() {} });
    for (let i = 0; i < 30; i++) {
      session.update(1 / 30, (simElapsed += 1 / 30), input, {
        ...baseMetrics,
        simulationPaused: false,
      });
      input.endFrame();
    }
    win.emit('keyup', { code: 'KeyW', preventDefault() {} });
    const movedPos = session.getWorldState().playerPosition;
    expect(Math.hypot(movedPos[0], movedPos[2] + 14)).toBeGreaterThan(2);

    win.emit('keydown', { code: 'F8', preventDefault() {} });
    win.emit('keyup', { code: 'F8', preventDefault() {} });
    const resetSnap = session.update(0, simElapsed, input, {
      ...baseMetrics,
      simulationPaused: false,
      frameDt: 0,
    });
    input.endFrame();
    expect(Math.hypot(resetSnap.playerPosition[0], resetSnap.playerPosition[2] + 14)).toBeLessThan(
      0.5,
    );

    // Explicit timeScale = 0 pause (simulationPaused: true) freezes simulation unless forceSimulationStep is set
    win.emit('keydown', { code: 'Digit2', preventDefault() {} });
    const frozenSnap = session.update(0, simElapsed, input, {
      ...baseMetrics,
      simulationPaused: true,
      frameDt: 1 / 60,
    });
    expect(frozenSnap.player.weapon.slot).toBe(5);

    const singleStepSnap = session.update(1 / 60, (simElapsed += 1 / 60), input, {
      ...baseMetrics,
      simulationPaused: false,
      forceSimulationStep: true,
      frameDt: 1 / 60,
    });
    input.endFrame();
    win.emit('keyup', { code: 'Digit2', preventDefault() {} });
    expect(singleStepSnap.player.weapon.slot).toBe(2);

    session.dispose();
    input.dispose();
  });

  it('preserves Space jump under Rapier KinematicCharacterController snapToGround on a quantized 1e-4s frame', async () => {
    const { win, input, session } = await createSessionHarness();
    session.dispose();

    const pw = await PhysicsWorld.create();
    pw.registerStaticCollider(
      'floor',
      { kind: 'cuboid', halfExtents: [40, 0.5, 40], position: [0, -0.5, 0] },
      COLLISION_GROUPS.TERRAIN,
    );
    const handle = pw.createCharacterController(
      'player',
      [0, PLAYER_CAPSULE.offsetY, -14],
      PLAYER_CAPSULE.radius,
      PLAYER_CAPSULE.halfHeight,
    );
    const player = new PlayerController({
      capsuleCenterOffsetY: PLAYER_CAPSULE.offsetY,
      spawnPosition: { x: 0, y: 0, z: -14 },
    });
    player.setPhysics(createPhysicsQueryAdapter(pw), handle);

    // Settle onto Rapier ground first
    player.update({
      dt: 1 / 60,
      elapsed: 1 / 60,
      input,
      cameraYaw: 0,
      cameraPitch: 0,
      targets: [],
    });
    input.endFrame();
    expect(player.fsm.grounded).toBe(true);

    // Press Space on a quantized rawDt === 0 frame (simDt = MIN_ACTIVE_RAW_DT_SECONDS)
    win.emit('keydown', { code: 'Space', preventDefault() {} });
    const timing = computeFrameSimulationTiming({
      nowMs: 5000,
      lastTimeMs: 5000,
      playMode: true,
      timeScale: 1,
    });
    player.update({
      dt: timing.simDt,
      elapsed: 1 / 60 + timing.simDt,
      input,
      cameraYaw: 0,
      cameraPitch: 0,
      targets: [],
    });
    input.endFrame();
    win.emit('keyup', { code: 'Space', preventDefault() {} });

    expect(player.fsm.vy).toBeGreaterThan(0);
    expect(player.getHudState().locomotion).toBe('Airborne');

    player.dispose();
    pw.dispose();
    input.dispose();
  });
});
