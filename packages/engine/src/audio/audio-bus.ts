import {
  MultiWaveEncounterConfigSchema,
  MultiWaveEnemySpawnSchema,
  MultiWaveEntrySchema,
  type BowDrawTransitionTodo,
  type MultiWaveEncounterConfig,
  type MultiWaveEnemySpawn,
  type MultiWaveEntry,
  type OneHandRangedSlotTodo,
  type ParsedMultiWaveEncounterConfig,
} from '@free-world/shared';

export {
  MultiWaveEncounterConfigSchema,
  MultiWaveEnemySpawnSchema,
  MultiWaveEntrySchema,
  type BowDrawTransitionTodo,
  type MultiWaveEncounterConfig,
  type MultiWaveEnemySpawn,
  type MultiWaveEntry,
  type OneHandRangedSlotTodo,
  type ParsedMultiWaveEncounterConfig,
};

/**
 * TODO(combat-wave-and-audio): Spatial WebAudio bus & combat expansion slots.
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
