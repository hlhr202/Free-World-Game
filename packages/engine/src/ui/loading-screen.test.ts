import { describe, expect, it } from 'vite-plus/test';
import { computeEnemyBarOpacity, ENEMY_BAR_FADE_START_M, ENEMY_BAR_MAX_DIST_M } from './hud';
import {
  BootLoadTracker,
  FIRST_SCREEN_ASSET_RAW_BYTES,
  FIRST_SCREEN_CORE_RAW_BYTES,
  FIRST_SCREEN_TOTAL_RAW_BYTES,
} from './loading-screen';

const FORBIDDEN_TECH_TERMS = /webgpu|cdlod|ktx2|pbr|glb|gltf|wasm|513|128|gzip|mb/i;

describe('BootLoadTracker & HUD distance rules', () => {
  it('advances monotonically without exposing technical terms or internal filenames', () => {
    const tracker = new BootLoadTracker();
    const s0 = tracker.getSnapshot();
    expect(s0.phase).toBe('booting');
    expect(s0.percent).toBe(6);
    expect(s0.loadedBytes).toBe(FIRST_SCREEN_CORE_RAW_BYTES);
    expect(s0.ready).toBe(false);
    expect(s0.stageLabel).not.toMatch(FORBIDDEN_TECH_TERMS);

    const history: number[] = [s0.progress01];
    const push = (p: number, label: string) => {
      const prevProgress = history.at(-1) ?? 0;
      expect(p).toBeGreaterThanOrEqual(prevProgress);
      expect(label).not.toMatch(FORBIDDEN_TECH_TERMS);
      history.push(p);
    };

    const sEngine = tracker.setStage('engine', 'done');
    push(sEngine.progress01, sEngine.stageLabel);

    for (const k of ['terrainWorker', 'terrainTextures', 'clouds', 'forest', 'actors'] as const) {
      const sn = tracker.setStage(k, 'loading');
      push(sn.progress01, sn.stageLabel);
    }

    const sStream = tracker.updateAssetProgress({
      loadedBytes: 31_000_000,
      knownTotalBytes: 45_000_000,
      itemsStarted: 24,
      itemsCompleted: 6,
      activeUrl: '/assets/textures/terrain/terrain_normal_roughness_array.ktx2',
    });
    expect(sStream.stageLabel).not.toContain('terrain_normal_roughness_array');
    expect(sStream.loadedBytes).toBeGreaterThanOrEqual(FIRST_SCREEN_CORE_RAW_BYTES + 31_000_000);
    push(sStream.progress01, sStream.stageLabel);

    const sNoRegress = tracker.updateAssetProgress({
      loadedBytes: 12_000_000,
      knownTotalBytes: 45_000_000,
      itemsStarted: 24,
      itemsCompleted: 6,
      activeUrl: null,
    });
    expect(sNoRegress.loadedBytes).toBe(sStream.loadedBytes);
    push(sNoRegress.progress01, sNoRegress.stageLabel);

    for (const k of ['terrainWorker', 'terrainTextures', 'clouds', 'forest', 'actors'] as const) {
      const sn = tracker.setStage(k, 'done');
      push(sn.progress01, sn.stageLabel);
    }

    const sWarm0 = tracker.getSnapshot();
    expect(sWarm0.phase).toBe('warmup');
    expect(sWarm0.ready).toBe(false);
    expect(sWarm0.percent).toBe(95);
    expect(sWarm0.loadedBytes).toBe(FIRST_SCREEN_TOTAL_RAW_BYTES);
    expect(sWarm0.stageLabel).not.toMatch(FORBIDDEN_TECH_TERMS);

    const sWarm1 = tracker.recordRenderedFrame();
    expect(sWarm1.ready).toBe(false);
    push(sWarm1.progress01, sWarm1.stageLabel);

    const sReady = tracker.recordRenderedFrame();
    expect(sReady.ready).toBe(true);
    expect(sReady.phase).toBe('ready');
    expect(sReady.percent).toBe(100);
    expect(sReady.progress01).toBe(1);
    expect(sReady.stageLabel).not.toMatch(FORBIDDEN_TECH_TERMS);
  });

  it('transitions cleanly to error phase on fatal initialization failure', () => {
    const tracker = new BootLoadTracker();
    const sErr = tracker.markFatalError();
    expect(sErr.phase).toBe('error');
    expect(sErr.ready).toBe(false);
  });

  it('enforces streamed first-screen asset budget below 40 MB after KTX2 mip-tail streaming and procedural clouds', () => {
    expect(FIRST_SCREEN_ASSET_RAW_BYTES).toBeLessThan(40_000_000);
    expect(FIRST_SCREEN_TOTAL_RAW_BYTES).toBeLessThan(48_000_000);
  });

  it('shows enemy health bars close-up, fades across 24..32m, and hides >= 32m', () => {
    const cam = { x: 0, y: 2, z: 0 };
    expect(computeEnemyBarOpacity(cam, [0, 2, 10])).toBe(1);
    expect(computeEnemyBarOpacity(cam, [0, 2, ENEMY_BAR_FADE_START_M])).toBe(1);
    const mid = computeEnemyBarOpacity(cam, [
      0,
      2,
      (ENEMY_BAR_FADE_START_M + ENEMY_BAR_MAX_DIST_M) * 0.5,
    ]);
    expect(mid).toBeCloseTo(0.5, 4);
    expect(computeEnemyBarOpacity(cam, [0, 2, ENEMY_BAR_MAX_DIST_M])).toBe(0);
    expect(computeEnemyBarOpacity(cam, [254, 11.8, 238])).toBe(0);
  });
});
