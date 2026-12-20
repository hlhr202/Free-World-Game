import { z } from 'zod';

/**
 * TODO(combat-wave-and-audio): Spatial WebAudio bus & combat expansion slots.
 *
 * Reserves:
 *  - WebAudio / Three.js PositionalAudio bus contract + no-op stub
 *  - 8th weapon slot (`OneHandRangedSlotTodo`: `crossbow_1handed.gltf` / `wand.gltf`)
 *  - `Ranged_Bow_Draw` aiming draw transition (`BowDrawTransitionTodo`)
 *  - Multi-wave encounter config schema (`MultiWaveEncounterConfigSchema`)
 */

export type AudioSfxKind =
  | 'footstep'
  | 'melee_swing'
  | 'melee_hit'
  | 'bow_release'
  | 'crossbow_fire'
  | 'magic_cast'
  | 'reload'
  | 'dodge'
  | 'player_hurt'
  | 'enemy_hurt'
  | 'enemy_death'
  | 'objective_complete';

export interface AudioSfxEvent {
  readonly kind: AudioSfxKind;
  readonly position?: readonly [number, number, number];
  readonly volume?: number;
  readonly pitchScale?: number;
}

export interface AudioListenerPose {
  readonly position: readonly [number, number, number];
  readonly forward: readonly [number, number, number];
  readonly up: readonly [number, number, number];
}

export interface AudioBus {
  playSfx(event: AudioSfxEvent): void;
  setAmbientWind(strength: number, gustStrength: number): void;
  updateListener(pose: AudioListenerPose): void;
  dispose(): void;
}

export function createNoopAudioBus(): AudioBus {
  return {
    playSfx(): void {},
    setAmbientWind(): void {},
    updateListener(): void {},
    dispose(): void {},
  };
}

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
