import { z } from 'zod';

/**
 * TODO(combat-wave-and-audio): Multi-wave encounter schemas & weapon expansion slot contracts.
 */

export interface OneHandRangedSlotTodo {
  readonly todoTag: 'TODO(combat-wave-and-audio)';
  readonly slot: 8;
  readonly weaponClass: 'one_hand_ranged';
  readonly candidateMeshes: readonly ['crossbow_1handed.gltf', 'wand.gltf'];
  readonly fireMode: 'semi_auto' | 'charged_wand';
}

export interface BowDrawTransitionTodo {
  readonly todoTag: 'TODO(combat-wave-and-audio)';
  readonly pack: 'Rig_Medium_CombatRanged';
  readonly clipName: 'Ranged_Bow_Draw';
  readonly blendInSeconds: number;
  readonly nextClip: 'Ranged_Bow_Aiming_Idle';
}

export const MultiWaveEnemySpawnSchema = z.object({
  archetype: z.string().min(1),
  count: z.number().int().positive(),
  spawnOffsetXzM: z.tuple([z.number(), z.number()]).optional(),
});

export const MultiWaveEntrySchema = z.object({
  waveIndex: z.number().int().nonnegative(),
  spawnDelaySeconds: z.number().min(0),
  enemies: z.array(MultiWaveEnemySpawnSchema).min(1),
});

export const MultiWaveEncounterConfigSchema = z.object({
  encounterId: z.string().min(1),
  completionPolicy: z.enum(['clear_all_waves', 'defeat_boss_wave']).default('clear_all_waves'),
  interWaveDelaySeconds: z.number().min(0).default(2.0),
  waves: z.array(MultiWaveEntrySchema).min(1),
});

export type MultiWaveEnemySpawn = z.infer<typeof MultiWaveEnemySpawnSchema>;
export type MultiWaveEntry = z.infer<typeof MultiWaveEntrySchema>;
export type MultiWaveEncounterConfig = z.input<typeof MultiWaveEncounterConfigSchema>;
export type ParsedMultiWaveEncounterConfig = z.infer<typeof MultiWaveEncounterConfigSchema>;
