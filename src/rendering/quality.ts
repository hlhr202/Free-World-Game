export type QualityTier = 'low' | 'balanced' | 'high';

export const QUALITY_TIERS: readonly QualityTier[] = ['low', 'balanced', 'high'];

export interface ResolvedQualityPolicy {
  tier: QualityTier;
  cdlod: {
    ordinarySsePx: number;
    skylineSsePx: number;
    geomorphing: boolean;
  };
  shadows: {
    cascades: number;
    mapSize: number;
    maxDistanceM: number;
    pcss: boolean;
    contactShadows: boolean;
  };
  ibl: {
    enabled: boolean;
    skyEnvSize: number;
  };
  gi: {
    mode: 'none' | 'gtao' | 'ssgi';
    sliceCount: number;
    stepCount: number;
    resolutionScale: number;
  };
  ssr: {
    enabled: boolean;
    stochastic: boolean;
    maxRoughness: number;
    resolutionScale: number;
  };
  clouds: {
    enabled: boolean;
    renderScale: number;
    maxSteps: number;
    temporalReprojection: boolean;
  };
  cloudShadows: {
    enabled: boolean;
    mapSize: number;
    steps: number;
    updateIntervalFrames: number;
  };
  grass: {
    enabled: boolean;
    densityScale: number;
    cullDistanceM: number;
  };
  trees: {
    enabled: boolean;
    densityScale: number;
    projectedErrorPx: number;
  };
  post: {
    antiAliasing: 'fxaa' | 'traa';
    bloom: boolean;
    aerialPerspective: boolean;
    maxPixelRatio: number;
  };
}

const QUALITY_POLICIES: Record<QualityTier, ResolvedQualityPolicy> = {
  low: {
    tier: 'low',
    cdlod: {
      ordinarySsePx: 4,
      skylineSsePx: 2,
      geomorphing: true,
    },
    shadows: {
      cascades: 2,
      mapSize: 1024,
      maxDistanceM: 96,
      pcss: false,
      contactShadows: false,
    },
    ibl: {
      enabled: false,
      skyEnvSize: 64,
    },
    gi: {
      mode: 'none',
      sliceCount: 0,
      stepCount: 0,
      resolutionScale: 0.5,
    },
    ssr: {
      enabled: false,
      stochastic: false,
      maxRoughness: 0.3,
      resolutionScale: 0.5,
    },
    clouds: {
      enabled: true,
      renderScale: 0.4,
      maxSteps: 32,
      temporalReprojection: true,
    },
    cloudShadows: {
      enabled: false,
      mapSize: 512,
      steps: 16,
      updateIntervalFrames: 8,
    },
    grass: {
      enabled: true,
      densityScale: 0.55,
      cullDistanceM: 96,
    },
    trees: {
      enabled: true,
      densityScale: 0.55,
      projectedErrorPx: 0.9,
    },
    post: {
      antiAliasing: 'fxaa',
      bloom: true,
      aerialPerspective: true,
      maxPixelRatio: 1.0,
    },
  },
  balanced: {
    tier: 'balanced',
    cdlod: {
      ordinarySsePx: 2,
      skylineSsePx: 1,
      geomorphing: true,
    },
    shadows: {
      cascades: 4,
      mapSize: 2048,
      maxDistanceM: 180,
      pcss: true,
      contactShadows: true,
    },
    ibl: {
      enabled: true,
      skyEnvSize: 128,
    },
    gi: {
      mode: 'gtao',
      sliceCount: 2,
      stepCount: 8,
      resolutionScale: 0.75,
    },
    ssr: {
      enabled: true,
      stochastic: false,
      maxRoughness: 0.42,
      resolutionScale: 0.5,
    },
    clouds: {
      enabled: true,
      renderScale: 0.6,
      maxSteps: 56,
      temporalReprojection: true,
    },
    cloudShadows: {
      enabled: true,
      mapSize: 512,
      steps: 24,
      updateIntervalFrames: 4,
    },
    grass: {
      enabled: true,
      densityScale: 1.0,
      cullDistanceM: 144,
    },
    trees: {
      enabled: true,
      densityScale: 1.0,
      projectedErrorPx: 0.5,
    },
    post: {
      antiAliasing: 'traa',
      bloom: true,
      aerialPerspective: true,
      maxPixelRatio: 1.5,
    },
  },
  high: {
    tier: 'high',
    cdlod: {
      ordinarySsePx: 1.25,
      skylineSsePx: 0.65,
      geomorphing: true,
    },
    shadows: {
      cascades: 4,
      mapSize: 2048,
      maxDistanceM: 240,
      pcss: true,
      contactShadows: true,
    },
    ibl: {
      enabled: true,
      skyEnvSize: 256,
    },
    gi: {
      mode: 'ssgi',
      sliceCount: 2,
      stepCount: 10,
      resolutionScale: 0.5,
    },
    ssr: {
      enabled: true,
      stochastic: false,
      maxRoughness: 0.44,
      resolutionScale: 0.5,
    },
    clouds: {
      enabled: true,
      renderScale: 0.68,
      maxSteps: 72,
      temporalReprojection: true,
    },
    cloudShadows: {
      enabled: true,
      mapSize: 512,
      steps: 28,
      updateIntervalFrames: 6,
    },
    grass: {
      enabled: true,
      densityScale: 1.15,
      cullDistanceM: 144,
    },
    trees: {
      enabled: true,
      densityScale: 1.15,
      projectedErrorPx: 0.5,
    },
    post: {
      antiAliasing: 'traa',
      bloom: true,
      aerialPerspective: true,
      maxPixelRatio: 1.5,
    },
  },
};

export function resolveQualityPolicy(tier: QualityTier): ResolvedQualityPolicy {
  return QUALITY_POLICIES[tier];
}

export function cycleQualityTier(current: QualityTier): QualityTier {
  const idx = QUALITY_TIERS.indexOf(current);
  return QUALITY_TIERS[(idx + 1) % QUALITY_TIERS.length] ?? 'balanced';
}
