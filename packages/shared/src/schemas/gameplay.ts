import { z } from 'zod';

const Vec2Schema = z.tuple([z.number(), z.number()]);
const Vec3Schema = z.tuple([z.number(), z.number(), z.number()]);

export const AnimationClipRefSchema = z.object({
  pack: z.string(),
  clip: z.string(),
});

export const AnimationPackSchema = z.object({
  sourceUri: z.string(),
  knownClips: z.array(z.string()),
});

export const DeepWaterRuleSchema = z.enum(['StaminaSwim', 'FordOnlyReturn']);

export const LocomotionWaterConfigSchema = z.object({
  deepWaterRule: DeepWaterRuleSchema,
  wadeMinSpeedScale: z.number().min(0.1).max(1),
  currentDriftScale: z.number().min(0).max(3),
  swimSpeedMps: z.number().min(0.5).max(15),
  swimSprintMultiplier: z.number().min(1).max(3),
  swimStaminaDrainPerSec: z.number().min(0).max(100),
  swimSprintStaminaDrainPerSec: z.number().min(0).max(150),
  exhaustionHpPenaltyRatio: z.number().min(0).max(0.95),
});

export const LocomotionConfigSchema = z.object({
  speed: z.number().positive(),
  rotationLerpSpeed: z.number().positive(),
  dodgeDistance: z.number().positive(),
  dodgeDuration: z.number().positive(),
  dodgeCooldown: z.number().min(0),
  gravity: z.number(),
  jumpSpeed: z.number().positive(),
  jumpCutMultiplier: z.number().min(0).max(1),
  water: LocomotionWaterConfigSchema,
});

export const CameraConfigSchema = z.object({
  orbit: z.object({
    distance: z.number().positive(),
    sensitivity: Vec2Schema,
    pitchMin: z.number(),
    pitchMax: z.number(),
  }),
  aim: z.object({
    distance: z.number().positive(),
    shoulderOffset: z.number(),
    pivotHeight: z.number(),
    verticalOffset: z.number(),
    convergenceDistance: z.number().positive(),
    pitchMin: z.number(),
    pitchMax: z.number(),
    blendRate: z.number().positive(),
  }),
});

export const PlayerCombatConfigSchema = z.object({
  core: z.object({
    attackStartupDuration: z.number().min(0),
    attackActiveDuration: z.number().min(0),
    attackRecoveryDuration: z.number().min(0),
    attackStaminaCost: z.number().min(0),
    dodgeStaminaCost: z.number().min(0),
    dodgeIframeDuration: z.number().min(0),
    attackHitboxOffset: z.number(),
    attackHitboxRadius: z.number().positive(),
    attackHitboxDamage: z.number().min(0),
    spinHitboxRadius: z.number().positive(),
    spinHitboxDamage: z.number().min(0),
    dashHitboxRadius: z.number().positive(),
    dashHitboxDamage: z.number().min(0),
    staminaRegenRate: z.number().min(0),
    hitFlashDuration: z.number().min(0),
    knockbackDistance: z.number().min(0),
    knockbackDuration: z.number().min(0),
    healthMax: z.number().positive(),
    staminaMax: z.number().positive(),
    hitReactionDuration: z.number().min(0),
    cameraImpulseMagnitude: z.number().min(0),
    cameraImpulseDuration: z.number().min(0),
  }),
  ranged: z.object({
    projectileSpeed: z.number().positive(),
    projectileDamage: z.number().min(0),
    projectileRadius: z.number().positive(),
    projectileLifetime: z.number().positive(),
    projectileGravity: z.number(),
    spawnForward: z.number(),
    spawnHeight: z.number(),
    magazine: z.number().int().positive(),
    reloadDuration: z.number().positive(),
    lockOnRange: z.number().positive(),
  }),
  cast: z.object({
    castTime: z.number().positive(),
    projectileSpeed: z.number().positive(),
    projectileDamage: z.number().min(0),
    projectileRadius: z.number().positive(),
    projectileLifetime: z.number().positive(),
    projectileGravity: z.number(),
    spawnForward: z.number(),
    spawnHeight: z.number(),
    boltDamage: z.number().min(0),
    boltSpeed: z.number().positive(),
    boltRadius: z.number().positive(),
    lockRange: z.number().positive(),
  }),
});

export const MeleeSpecialSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('None') }),
  z.object({
    kind: z.literal('SpinChannel'),
    tickInterval: z.number().positive(),
    animation: AnimationClipRefSchema,
    playbackSpeed: z.number().positive(),
  }),
  z.object({
    kind: z.literal('ChargeDash'),
    animation: AnimationClipRefSchema,
    thrustFreezeFraction: z.number().min(0).max(1),
    thrustInSeconds: z.number().positive(),
    chargeCoilFraction: z.number().min(0).max(1),
    settleSeconds: z.number().min(0),
  }),
]);

export const RangedAnimationsSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('Bow'),
    draw: AnimationClipRefSchema,
    aimingIdle: AnimationClipRefSchema,
    release: AnimationClipRefSchema,
    reload: AnimationClipRefSchema,
  }),
  z.object({
    kind: z.literal('TwoHandRanged'),
    aiming: AnimationClipRefSchema,
    shoot: AnimationClipRefSchema,
    reload: AnimationClipRefSchema,
  }),
]);

export const WeaponModuleSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('MeleeCombo'),
    combo: z.object({
      segmentClips: z.array(AnimationClipRefSchema).min(1),
      segmentThrust: z.array(z.number()),
      thrustDuration: z.number().positive(),
      comboResetTime: z.number().positive(),
      bufferWindow: z.number().min(0),
      cancelFraction: z.number().min(0).max(1),
      segmentStartFraction: z.array(z.number().min(0).max(1)),
      segmentReverse: z.array(z.boolean()),
      attackSpeedScale: z.number().positive(),
      segmentSpeedScale: z.array(z.number().positive()),
    }),
    special: MeleeSpecialSchema,
  }),
  z.object({
    kind: z.literal('RangedAim'),
    releaseHoldSeconds: z.number().min(0),
    animations: RangedAnimationsSchema,
  }),
  z.object({
    kind: z.literal('Cast'),
    animation: AnimationClipRefSchema,
  }),
]);

export const WeaponGripSchema = z.object({
  idleEulerDeg: Vec3Schema,
  fireEulerDeg: Vec3Schema,
  aimEulerDeg: Vec3Schema,
});

export const WeaponArchetypeSchema = z.object({
  meshes: z.object({
    mainHand: z.string().nullable(),
    offHand: z.string().nullable(),
  }),
  grip: WeaponGripSchema.nullable(),
  module: WeaponModuleSchema,
});

export const EnemyArchetypeSchema = z.object({
  visualPrefab: z.string(),
  healthMax: z.number().positive(),
  ai: z.object({
    aggroRange: z.number().positive(),
    leashFactor: z.number().positive(),
    alertDuration: z.number().min(0),
    hitReactionDuration: z.number().min(0),
    deathDuration: z.number().min(0),
    chaseSpeed: z.number().positive(),
    attackRange: z.number().positive(),
  }),
  combat: z.object({
    attackStartupDuration: z.number().min(0),
    attackActiveDuration: z.number().min(0),
    attackRecoveryDuration: z.number().min(0),
    attackHitboxOffset: z.number(),
    attackHitboxRadius: z.number().positive(),
    attackHitboxDamage: z.number().min(0),
    attackCooldownDuration: z.number().min(0),
  }),
});

export const GameplayProfileSchema = z.object({
  locomotion: LocomotionConfigSchema,
  camera: CameraConfigSchema,
  playerCombat: PlayerCombatConfigSchema,
  weaponArchetypes: z
    .object({
      one_hand_melee: WeaponArchetypeSchema,
      two_hand_melee: WeaponArchetypeSchema,
      dual_melee: WeaponArchetypeSchema,
      unarmed: WeaponArchetypeSchema,
      bow: WeaponArchetypeSchema,
      two_hand_ranged: WeaponArchetypeSchema,
      magic: WeaponArchetypeSchema,
    })
    .catchall(WeaponArchetypeSchema),
  enemyArchetypes: z
    .object({
      placeholder_grunt: EnemyArchetypeSchema,
    })
    .catchall(EnemyArchetypeSchema),
});

export const GameplayCatalogSchema = z.object({
  schemaEpoch: z.number().int(),
  schemaMajor: z.number().int(),
  activeProfile: z.string(),
  weaponAssets: z.object({
    sceneUris: z.array(z.string()),
    animationPacks: z.record(z.string(), AnimationPackSchema),
  }),
  profiles: z
    .object({
      default: GameplayProfileSchema,
    })
    .catchall(GameplayProfileSchema),
});

export type AnimationClipRef = z.infer<typeof AnimationClipRefSchema>;
export type DeepWaterRule = z.infer<typeof DeepWaterRuleSchema>;
export type LocomotionWaterConfig = z.infer<typeof LocomotionWaterConfigSchema>;
export type LocomotionConfig = z.infer<typeof LocomotionConfigSchema>;
export type CameraConfig = z.infer<typeof CameraConfigSchema>;
export type PlayerCombatConfig = z.infer<typeof PlayerCombatConfigSchema>;
export type WeaponArchetype = z.infer<typeof WeaponArchetypeSchema>;
export type EnemyArchetype = z.infer<typeof EnemyArchetypeSchema>;
export type GameplayProfile = z.infer<typeof GameplayProfileSchema>;
export type GameplayCatalog = z.infer<typeof GameplayCatalogSchema>;
