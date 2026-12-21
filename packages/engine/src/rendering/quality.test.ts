import { describe, expect, it } from 'vite-plus/test';
import {
  applyQualityOverrides,
  cycleQualityTier,
  parseQualityOverrides,
  QUALITY_TIERS,
  resolveQualityPolicy,
  type QualityTier,
} from './quality';

describe('resolveQualityPolicy', () => {
  it('resolves all three quality tiers with matching tier labels', () => {
    for (const tier of QUALITY_TIERS) {
      const policy = resolveQualityPolicy(tier);
      expect(policy.tier).toBe(tier);
      expect(policy.cdlod.geomorphing).toBe(true);
      expect(policy.shadows.maxDistanceM).toBeGreaterThanOrEqual(96);
    }
  });

  it('configures low tier for minimal GPU cost and FXAA without dynamic PMREM/SSR/GI', () => {
    const low = resolveQualityPolicy('low');
    expect(low.cdlod.ordinarySsePx).toBe(4);
    expect(low.cdlod.skylineSsePx).toBe(2);
    expect(low.shadows.cascades).toBe(2);
    expect(low.shadows.maxDistanceM).toBe(96);
    expect(low.ibl.enabled).toBe(false);
    expect(low.gi.mode).toBe('none');
    expect(low.ssr.enabled).toBe(false);
    expect(low.clouds.renderScale).toBe(0.4);
    expect(low.cloudShadows.enabled).toBe(false);
    expect(low.grass.densityScale).toBe(0.55);
    expect(low.trees.densityScale).toBe(0.55);
    expect(low.post.antiAliasing).toBe('fxaa');
  });

  it('configures balanced tier with 3 CSM cascades, GTAO, roughness-capped SSR, TRAA, and 512² cloud shadows', () => {
    const balanced = resolveQualityPolicy('balanced');
    expect(balanced.cdlod.ordinarySsePx).toBe(2);
    expect(balanced.cdlod.skylineSsePx).toBe(1);
    expect(balanced.shadows.cascades).toBe(3);
    expect(balanced.shadows.maxDistanceM).toBe(180);
    expect(balanced.ibl.enabled).toBe(true);
    expect(balanced.ibl.skyEnvSize).toBe(128);
    expect(balanced.gi.mode).toBe('gtao');
    expect(balanced.gi.sliceCount).toBe(2);
    expect(balanced.gi.stepCount).toBe(8);
    expect(balanced.gi.resolutionScale).toBe(0.5);
    expect(balanced.ssr.enabled).toBe(true);
    expect(balanced.ssr.stochastic).toBe(false);
    expect(balanced.clouds.renderScale).toBe(0.6);
    expect(balanced.cloudShadows).toEqual({
      enabled: true,
      mapSize: 512,
      steps: 24,
      updateIntervalFrames: 4,
    });
    expect(balanced.grass.densityScale).toBe(1.0);
    expect(balanced.grass.cullDistanceM).toBe(112);
    expect(balanced.trees.densityScale).toBe(1.0);
    expect(balanced.post.antiAliasing).toBe('traa');
    expect(balanced.post.maxPixelRatio).toBe(1.0);
    expect(balanced.post.aerialMoonScattering).toBe(false);
  });

  it('configures high tier with 3-slice half-res SSGI, roughness-gated 0.5x SSR, 256 IBL, and amortized 512² cloud shadows', () => {
    const high = resolveQualityPolicy('high');
    expect(high.cdlod.ordinarySsePx).toBe(1.25);
    expect(high.cdlod.skylineSsePx).toBe(0.65);
    expect(high.shadows.cascades).toBe(4);
    expect(high.shadows.maxDistanceM).toBe(240);
    expect(high.ibl.enabled).toBe(true);
    expect(high.ibl.skyEnvSize).toBe(256);
    expect(high.gi.mode).toBe('ssgi');
    expect(high.gi.sliceCount).toBe(3);
    expect(high.gi.stepCount).toBe(12);
    expect(high.gi.resolutionScale).toBe(0.5);
    expect(high.ssr.enabled).toBe(true);
    expect(high.ssr.stochastic).toBe(false);
    expect(high.ssr.resolutionScale).toBe(0.5);
    expect(high.ssr.maxRoughness).toBe(0.44);
    expect(high.clouds.renderScale).toBe(0.68);
    expect(high.cloudShadows).toEqual({
      enabled: true,
      mapSize: 512,
      steps: 28,
      updateIntervalFrames: 6,
    });
    expect(high.grass.densityScale).toBe(1.15);
    expect(high.trees.densityScale).toBe(1.15);
    expect(high.post.antiAliasing).toBe('traa');
    expect(high.post.maxPixelRatio).toBe(1.5);
  });

  it('cycles tiers deterministically low -> balanced -> high -> low', () => {
    const startTier: QualityTier = 'low';
    const secondTier = cycleQualityTier(startTier);
    const thirdTier = cycleQualityTier(secondTier);
    const wrappedTier = cycleQualityTier(thirdTier);
    expect([startTier, secondTier, thirdTier, wrappedTier]).toEqual([
      'low',
      'balanced',
      'high',
      'low',
    ]);
  });

  it('parses ?quality= and ?dpr= runtime overrides and ignores junk', () => {
    expect(parseQualityOverrides('?quality=low&dpr=1')).toEqual({ tier: 'low', maxPixelRatio: 1 });
    expect(parseQualityOverrides('?quality=ultra&dpr=abc')).toEqual({});
    expect(parseQualityOverrides('?dpr=9').maxPixelRatio).toBe(3);
    const base = resolveQualityPolicy('high');
    expect(applyQualityOverrides(base, {})).toBe(base);
    const capped = applyQualityOverrides(base, { maxPixelRatio: 0.75 });
    expect(capped.post.maxPixelRatio).toBe(0.75);
    expect(base.post.maxPixelRatio).toBe(1.5);
  });
});
