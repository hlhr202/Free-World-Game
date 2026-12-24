import { describe, expect, it, vi } from 'vite-plus/test';
import { PCFShadowMap, PerspectiveCamera, Scene, Vector3 } from 'three/webgpu';
import { resolveQualityPolicy } from '../quality';
import { AtmosphereSystem } from './atmosphere-system';
import {
  MilkyWaySkySystem,
  computeGalacticBasis,
  computeNightSkyVisibility,
} from './milky-way-sky';

describe('MilkyWaySkySystem', () => {
  it('stays completely invisible in daylight and fades smoothly through twilight to full night', () => {
    const day = computeNightSkyVisibility(25);
    expect(day.starVisibility).toBe(0);
    expect(day.milkyWayVisibility).toBe(0);
    expect(day.midnightAirglowVisibility).toBe(0);

    const sunriseEdge = computeNightSkyVisibility(0.5);
    expect(sunriseEdge.starVisibility).toBeGreaterThan(0);
    expect(sunriseEdge.milkyWayVisibility).toBe(0);

    const civilTwilight = computeNightSkyVisibility(-4);
    expect(civilTwilight.starVisibility).toBeGreaterThan(sunriseEdge.starVisibility);
    expect(civilTwilight.milkyWayVisibility).toBeGreaterThan(0);
    expect(civilTwilight.milkyWayVisibility).toBeLessThan(1);

    const nauticalTwilight = computeNightSkyVisibility(-10);
    expect(nauticalTwilight.starVisibility).toBe(1);
    expect(nauticalTwilight.milkyWayVisibility).toBe(1);
    expect(nauticalTwilight.midnightAirglowVisibility).toBe(1);

    const midnight = computeNightSkyVisibility(-18);
    expect(midnight.starVisibility).toBe(1);
    expect(midnight.milkyWayVisibility).toBe(1);
    expect(midnight.midnightAirglowVisibility).toBe(1);
  });

  it('produces an orthonormal right-handed galactic basis with a northern sky core separated from the southern moon', () => {
    const midnightBasis = computeGalacticBasis(0);
    expect(midnightBasis.rowX.length()).toBeCloseTo(1, 5);
    expect(midnightBasis.rowY.length()).toBeCloseTo(1, 5);
    expect(midnightBasis.rowZ.length()).toBeCloseTo(1, 5);
    expect(midnightBasis.rowX.dot(midnightBasis.rowY)).toBeCloseTo(0, 5);
    expect(midnightBasis.rowX.dot(midnightBasis.rowZ)).toBeCloseTo(0, 5);
    expect(midnightBasis.rowY.dot(midnightBasis.rowZ)).toBeCloseTo(0, 5);

    const crossXY = new Vector3().crossVectors(midnightBasis.rowX, midnightBasis.rowY);
    expect(crossXY.dot(midnightBasis.rowZ)).toBeCloseTo(1, 5);

    expect(midnightBasis.rowX.y).toBeGreaterThan(0.4);
    expect(midnightBasis.rowX.z).toBeGreaterThan(0.6);

    const midnightMoonDir = new Vector3(0, Math.SQRT1_2, -Math.SQRT1_2);
    expect(Math.abs(midnightMoonDir.dot(midnightBasis.rowY))).toBeGreaterThan(0.5);

    const driftedBasis = computeGalacticBasis(0.25);
    expect(driftedBasis.rowY.dot(midnightBasis.rowY)).toBeLessThan(0.98);
  });

  it('rotates the starfield and Milky Way continuously across midnight (0.9999 -> 0.0 -> 0.0001)', () => {
    const beforeMidnight = computeGalacticBasis(0.9999);
    const atMidnight = computeGalacticBasis(0.0);
    const afterMidnight = computeGalacticBasis(0.0001);
    const wrappedFullCycle = computeGalacticBasis(1.0);

    expect(beforeMidnight.rowX.dot(atMidnight.rowX)).toBeGreaterThan(0.99999);
    expect(beforeMidnight.rowY.dot(atMidnight.rowY)).toBeGreaterThan(0.99999);
    expect(beforeMidnight.rowZ.dot(atMidnight.rowZ)).toBeGreaterThan(0.99999);
    expect(afterMidnight.rowX.dot(atMidnight.rowX)).toBeGreaterThan(0.99999);
    expect(beforeMidnight.rowX.dot(afterMidnight.rowX)).toBeGreaterThan(0.99999);
    expect(wrappedFullCycle.rowX.dot(atMidnight.rowX)).toBeCloseTo(1.0, 6);
    expect(wrappedFullCycle.rowY.dot(atMidnight.rowY)).toBeCloseTo(1.0, 6);
    expect(wrappedFullCycle.rowZ.dot(atMidnight.rowZ)).toBeCloseTo(1.0, 6);
  });

  it('defers one-time compute baking during daytime and bakes exactly once upon entering night', () => {
    const computeSpy = vi.fn();
    const scene = new Scene();
    const camera = new PerspectiveCamera(55, 16 / 9, 0.1, 4000);
    const atmosphere = new AtmosphereSystem({
      renderer: {
        contextNode: null,
        shadowMap: { enabled: true, type: PCFShadowMap },
        compute: computeSpy as never,
      },
      scene,
      camera,
      quality: resolveQualityPolicy('high'),
      initialTime: 0.5,
    });

    expect(atmosphere.milkyWaySky).toBeInstanceOf(MilkyWaySkySystem);
    expect(atmosphere.milkyWaySky.isBaked()).toBe(false);
    expect(computeSpy).not.toHaveBeenCalled();

    atmosphere.update(0.016, 1.0);
    expect(atmosphere.milkyWaySky.isBaked()).toBe(false);
    expect(computeSpy).not.toHaveBeenCalled();

    atmosphere.setNormalizedTime(0.0);
    atmosphere.update(0.016, 2.0);
    expect(atmosphere.milkyWaySky.isBaked()).toBe(true);
    expect(computeSpy).toHaveBeenCalledTimes(1);

    atmosphere.update(0.016, 3.0);
    expect(computeSpy).toHaveBeenCalledTimes(1);

    atmosphere.dispose();
  });

  it('brings up deep twilight blue airglow cleanly before stars dominate at -4 deg', () => {
    const sunset = computeNightSkyVisibility(2.0);
    const blueHour = computeNightSkyVisibility(-4.0);
    expect(sunset.midnightAirglowVisibility).toBe(0);
    expect(blueHour.midnightAirglowVisibility).toBeGreaterThan(0.2);
  });
});
