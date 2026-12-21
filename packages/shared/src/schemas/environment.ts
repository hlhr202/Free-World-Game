import { z } from 'zod';

export const Vec3TupleSchema = z.tuple([z.number(), z.number(), z.number()]);
export const Vec2TupleSchema = z.tuple([z.number(), z.number()]);

export const EnvironmentBundleSchema = z.object({
  skyProfile: z.string(),
  timeOfDayProfile: z.string(),
  cloudProfile: z.string(),
});

export const MoonSampleSchema = z.object({
  elevationDeg: z.number(),
  azimuthDeg: z.number(),
  illuminanceLux: z.number(),
  tint: Vec3TupleSchema,
  phase: z.number(),
});

export const TimeOfDaySampleSchema = z.object({
  sunElevationDeg: z.number(),
  sunAzimuthDeg: z.number(),
  illuminanceMultiplier: z.number().min(0),
  solarTint: Vec3TupleSchema,
  moon: MoonSampleSchema,
  exposureEv100: z.number(),
  iblIntensity: z.number().min(0),
  ambientIntensity: z.number().min(0),
  fogDensity: z.number().min(0),
  farBoundaryTransmittance: z.number().min(0).max(1),
  bloomIntensity: z.number().min(0),
  gradingTemperature: z.number(),
  gradingTint: z.number(),
  gradingSaturation: z.number().min(0),
});

export const TimeOfDayKeyframeSchema = z.object({
  normalizedTime: z.number().min(0).max(1),
  sample: TimeOfDaySampleSchema,
});

export const TimeOfDayAnchorSchema = z.object({
  name: z.string(),
  normalizedTime: z.number().min(0).max(1),
});

export const TimeOfDayProfileSchema = z.object({
  startNormalizedTime: z.number().min(0).max(1),
  cycleEnabled: z.boolean(),
  cycleDurationSeconds: z.number().positive(),
  baseIlluminanceLux: z.number().min(0),
  ambientFallbackColor: Vec3TupleSchema,
  ambientFallbackBrightness: z.number().min(0),
  goldenHourInterval: Vec2TupleSchema,
  anchors: z.array(TimeOfDayAnchorSchema),
  keyframes: z.array(TimeOfDayKeyframeSchema).min(1),
  interpolation: z.enum(['Linear', 'SmoothStep']),
  transitionPolicy: z.object({
    durationSeconds: z.number().min(0),
    easing: z.enum(['Linear', 'CubicInOut']),
  }),
});

export const SkyProfileSchema = z.object({
  innerRadiusKm: z.number().positive(),
  outerRadiusKm: z.number().positive(),
  groundAlbedo: z.number().min(0).max(1),
  mediumDensityMultiplier: z.number().min(0),
  rayleighMultiplier: z.number().min(0),
  mieMultiplier: z.number().min(0),
  sunDiskAngularSize: z.number().positive(),
  sunDiskIntensity: z.number().min(0),
});

export const CloudProfileSchema = z.object({
  viewMode: z.enum(['Ground', 'Orbit']),
  seed: z.number().int().nonnegative(),
  coverage: z.number().min(0).max(1),
  density: z.number().min(0),
  cloudTypeMix: z.number().min(0),
  baseHeightM: z.number().min(0),
  topHeightM: z.number().positive(),
  baseFadeFraction: z.number().min(0),
  topFadeFraction: z.number().min(0),
  weatherScaleM: z.number().positive(),
  shapeScaleM: z.number().positive(),
  detailScaleM: z.number().positive(),
  weatherOffsetM: Vec2TupleSchema,
  weatherWindMps: Vec2TupleSchema,
  shapeWindMps: Vec2TupleSchema,
  detailWindMps: Vec2TupleSchema,
  windShearMps: Vec2TupleSchema,
  evolutionPerSecond: z.number().min(0),
  selfShadowStrength: z.number().min(0),
  colorTint: Vec3TupleSchema,
  brightness: z.number().min(0),
  contrast: z.number().min(0),
  groundShadowStrength: z.number().min(0),
  groundShadowContrast: z.number().min(0),
  groundShadowSoftness: z.number().min(0),
  transitionDurationSeconds: z.number().min(0),
});

export const CloudProceduralNoiseSchema = z.object({
  seed: z.number().int().nonnegative(),
  shapePerlinWeight: z.number().min(0).max(1),
  billowContrast: z.number().min(0.5).max(2.5),
  detailCrispness: z.number().min(0.4).max(2.2),
  weatherCellFrequency: z.number().int().min(2).max(8),
  curlTurbulence: z.number().min(0).max(2.5),
});

export const EnvironmentCatalogSchema = z.object({
  schemaEpoch: z.number().int(),
  activeBundle: z.string(),
  cloudNoise: CloudProceduralNoiseSchema,
  environmentBundles: z
    .object({
      default: EnvironmentBundleSchema,
    })
    .catchall(EnvironmentBundleSchema),
  timeOfDay: z
    .object({
      day: TimeOfDayProfileSchema,
    })
    .catchall(TimeOfDayProfileSchema),
  sky: z
    .object({
      default: SkyProfileSchema,
    })
    .catchall(SkyProfileSchema),
  clouds: z
    .object({
      clear: CloudProfileSchema,
      fair: CloudProfileSchema,
      overcast: CloudProfileSchema,
      best: CloudProfileSchema,
      default: CloudProfileSchema,
    })
    .catchall(CloudProfileSchema),
});

export type EnvironmentBundle = z.infer<typeof EnvironmentBundleSchema>;
export type MoonSample = z.infer<typeof MoonSampleSchema>;
export type TimeOfDaySample = z.infer<typeof TimeOfDaySampleSchema>;
export type TimeOfDayKeyframe = z.infer<typeof TimeOfDayKeyframeSchema>;
export type TimeOfDayProfile = z.infer<typeof TimeOfDayProfileSchema>;
export type SkyProfile = z.infer<typeof SkyProfileSchema>;
export type CloudProfile = z.infer<typeof CloudProfileSchema>;
export type CloudProceduralNoise = z.infer<typeof CloudProceduralNoiseSchema>;
export type EnvironmentCatalog = z.infer<typeof EnvironmentCatalogSchema>;
