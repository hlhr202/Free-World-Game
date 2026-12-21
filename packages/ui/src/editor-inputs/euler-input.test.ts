import { describe, expect, it } from 'vite-plus/test';
import { catalogCommandFilter } from './catalog-combobox';
import { parseHexColor, rgbToHex } from './color-popover';
import {
  eulerDegToQuat,
  IDENTITY_QUATERNION,
  normalizeQuat,
  quatToEulerDeg,
  type EulerAnglesDeg,
  type QuaternionValue,
} from './euler-input';
import { clampAndRoundNumber, formatScrubberNumber } from './number-scrubber';

function quatNorm(q: QuaternionValue): number {
  return Math.hypot(q.x, q.y, q.z, q.w);
}

function quatAbsDot(a: QuaternionValue, b: QuaternionValue): number {
  return Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w);
}

describe('euler-input pure math helpers', () => {
  it('maps (0, 0, 0) degrees to exact identity unit quaternion and back', () => {
    const q = eulerDegToQuat({ x: 0, y: 0, z: 0 });
    expect(q).toEqual(IDENTITY_QUATERNION);
    expect(quatNorm(q)).toBeCloseTo(1, 12);

    const euler = quatToEulerDeg(q);
    expect(euler).toEqual({ x: 0, y: 0, z: 0 });
    expect(Object.is(euler.x, -0)).toBe(false);
    expect(Object.is(euler.y, -0)).toBe(false);
    expect(Object.is(euler.z, -0)).toBe(false);
  });

  it('preserves strict unit-norm invariant across single-axis, compound, and multi-turn angles', () => {
    const samples: EulerAnglesDeg[] = [
      { x: 90, y: 0, z: 0 },
      { x: 0, y: 90, z: 0 },
      { x: 0, y: -90, z: 0 },
      { x: 0, y: 0, z: 180 },
      { x: 15, y: -35, z: 72.5 },
      { x: -128.4, y: 44.2, z: -179.9 },
      { x: 370, y: -540, z: 1080 },
      { x: 0.001, y: -0.002, z: 0.003 },
    ];

    for (const sample of samples) {
      const q = eulerDegToQuat(sample);
      expect(Math.abs(quatNorm(q) - 1)).toBeLessThan(1e-12);
    }
  });

  it('roundtrips canonical Euler angles (-90 < Y < 90) accurately through quaternion and back', () => {
    const canonicalSamples: EulerAnglesDeg[] = [
      { x: 0, y: 0, z: 0 },
      { x: 30, y: 45, z: 60 },
      { x: -45, y: -30, z: 120 },
      { x: 170, y: 12.5, z: -165 },
      { x: -12.25, y: 84.5, z: 33.75 },
      { x: 89.5, y: -88.25, z: -45 },
    ];

    for (const euler of canonicalSamples) {
      const q = eulerDegToQuat(euler);
      const restored = quatToEulerDeg(q);
      expect(restored.x).toBeCloseTo(euler.x, 8);
      expect(restored.y).toBeCloseTo(euler.y, 8);
      expect(restored.z).toBeCloseTo(euler.z, 8);
    }
  });

  it('preserves 3D rotational equivalence (|dot| === 1) for arbitrary and gimbal-locked angles', () => {
    const arbitraryAngles: EulerAnglesDeg[] = [
      { x: 35, y: 90, z: 20 },
      { x: -50, y: -90, z: 75 },
      { x: 210, y: 135, z: -300 },
      { x: -405, y: -225, z: 515 },
    ];

    for (const angles of arbitraryAngles) {
      const q1 = eulerDegToQuat(angles);
      const extracted = quatToEulerDeg(q1);
      const q2 = eulerDegToQuat(extracted);
      expect(Math.abs(quatNorm(q2) - 1)).toBeLessThan(1e-12);
      expect(quatAbsDot(q1, q2)).toBeCloseTo(1, 10);
    }
  });

  it('normalizes non-unit and degenerate quaternions safely without NaN', () => {
    const scaled: QuaternionValue = { x: 2, y: -4, z: 4, w: 2 };
    const unit = normalizeQuat(scaled);
    expect(Math.abs(quatNorm(unit) - 1)).toBeLessThan(1e-12);

    const roundtripped = eulerDegToQuat(quatToEulerDeg(scaled));
    expect(quatAbsDot(unit, roundtripped)).toBeCloseTo(1, 10);

    const zeroQuat = normalizeQuat({ x: 0, y: 0, z: 0, w: 0 });
    expect(zeroQuat).toEqual(IDENTITY_QUATERNION);
    expect(quatToEulerDeg({ x: 0, y: 0, z: 0, w: 0 })).toEqual({ x: 0, y: 0, z: 0 });
  });
});

describe('editor-inputs utility helpers', () => {
  it('clamps, rounds, and strips -0 in number scrubber helpers', () => {
    expect(clampAndRoundNumber(-0.00001, -10, 10, 2)).toBe(0);
    expect(Object.is(clampAndRoundNumber(-0.00001, -10, 10, 2), -0)).toBe(false);
    expect(clampAndRoundNumber(12.3456, 0, 10, 2)).toBe(10);
    expect(clampAndRoundNumber(3.14159, 0, 10, 3)).toBe(3.142);
    expect(formatScrubberNumber(1.5, 3)).toBe('1.5');
  });

  it('parses and formats hex colors cleanly', () => {
    expect(parseHexColor('#ff8800')).toEqual({ r: 255, g: 136, b: 0 });
    expect(parseHexColor('#f80')).toEqual({ r: 255, g: 136, b: 0 });
    expect(rgbToHex({ r: 255, g: 136, b: 0 })).toBe('#ff8800');
  });

  it('matches both Chinese names and English IDs in catalogCommandFilter', () => {
    const keywords = ['骷髅战士刷怪点', 'gameplay/enemy_spawn', '出生点与触发器'];
    expect(catalogCommandFilter('gameplay/enemy_spawn', '骷髅', keywords)).toBeGreaterThan(0.7);
    expect(catalogCommandFilter('gameplay/enemy_spawn', 'gameplay/enemy_spawn', keywords)).toBe(1);
    expect(catalogCommandFilter('gameplay/enemy_spawn', 'enemy_spawn', keywords)).toBeGreaterThan(
      0.95,
    );
    expect(catalogCommandFilter('gameplay/enemy_spawn', '刷怪 spawn', keywords)).toBeGreaterThan(
      0.7,
    );
    expect(catalogCommandFilter('gameplay/enemy_spawn', '完全无关词条', keywords)).toBe(0);
  });
});
