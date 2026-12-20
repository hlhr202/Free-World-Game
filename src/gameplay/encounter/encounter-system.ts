import type { Entity } from 'koota';
import type { Color } from 'three/webgpu';
import { ObjectiveStateTrait, type ObjectivePhase, world } from '../../core/world';
import type { LevelDocument } from '../../schemas/level';

export const DEFAULT_TRIGGER_CENTER: readonly [number, number, number] = [0.0, 0.0, -4.0];
export const DEFAULT_TRIGGER_HALF_EXTENTS: readonly [number, number, number] = [8.0, 3.0, 8.0];

export const BEACON_RESTING_EMISSIVE: readonly [number, number, number] = [0.2, 0.8, 1.0];
export const BEACON_COMPLETED_EMISSIVE: readonly [number, number, number] = [2.7, 2.1, 0.45];

export const ENCOUNTER_OBJECTIVE_ACTIVE_TEXT = '目标：击败遗迹守卫';
export const ENCOUNTER_OBJECTIVE_COMPLETED_TEXT = '目标完成';
export const ENCOUNTER_RESET_PROMPT_TEXT = '按 F8 或长按 Backspace 重新开始';

export interface Vec3TupleLike {
  readonly x?: number;
  readonly y?: number;
  readonly z?: number;
}

export interface TriggerVolumeSpec {
  id: string;
  center: [number, number, number];
  halfExtents: [number, number, number];
}

export interface ObjectiveTransitionContext {
  currentState: ObjectivePhase;
  resetRequested: boolean;
  encounterTriggered: boolean;
  enemyDefeatedObserved: boolean;
  playerDeadObserved: boolean;
}

export interface EncounterResetInput {
  f8Pressed: boolean;
  backspaceHoldSeconds: number;
  rPressed?: boolean;
  holdThresholdSeconds?: number;
}

export interface BeaconMaterialLike {
  emissive?: Color;
  emissiveIntensity?: number;
  needsUpdate?: boolean;
}

export interface EncounterUpdateInput {
  playerPosition: { x: number; y: number; z: number } | null;
  enemyDefeatedObserved: boolean;
  playerDeadObserved: boolean;
  resetRequested: boolean;
  enemiesRemaining?: number;
}

export interface EncounterUpdateResult {
  phase: ObjectivePhase;
  previousPhase: ObjectivePhase;
  encounterTriggeredThisFrame: boolean;
  completedThisFrame: boolean;
  failedThisFrame: boolean;
  resetThisFrame: boolean;
}

export interface EncounterHudState {
  phase: ObjectivePhase;
  objectiveText: string;
  centerTitle: string;
  resetPrompt: string;
  showResetButton: boolean;
}

/**
 * Inclusive AABB containment test matching Rust `is_inside_aabb`.
 */
export function isInsideAabb(
  point: readonly [number, number, number] | { x: number; y: number; z: number },
  center: readonly [number, number, number],
  halfExtents: readonly [number, number, number],
): boolean {
  const px = Array.isArray(point) ? point[0] : (point as { x: number }).x;
  const py = Array.isArray(point) ? point[1] : (point as { y: number }).y;
  const pz = Array.isArray(point) ? point[2] : (point as { z: number }).z;
  return (
    Math.abs(px - center[0]) <= halfExtents[0] &&
    Math.abs(py - center[1]) <= halfExtents[1] &&
    Math.abs(pz - center[2]) <= halfExtents[2]
  );
}

/**
 * Pure objective state transition table matching Rust `objective_state_transition`.
 *
 * Priority order:
 * 1. `resetRequested` -> `'Pending'` (any state).
 * 2. `'Active' -> 'Completed'` when `enemyDefeatedObserved` (victory dominates death).
 * 3. `'Active' -> 'Failed'` when `playerDeadObserved`.
 * 4. `'Pending' -> 'Active'` when `encounterTriggered`.
 */
export function objectiveStateTransition(ctx: ObjectiveTransitionContext): ObjectivePhase {
  if (ctx.resetRequested) {
    return 'Pending';
  }

  switch (ctx.currentState) {
    case 'Pending':
      return ctx.encounterTriggered ? 'Active' : 'Pending';
    case 'Active':
      if (ctx.enemyDefeatedObserved) return 'Completed';
      if (ctx.playerDeadObserved) return 'Failed';
      return 'Active';
    case 'Completed':
      return 'Completed';
    case 'Failed':
      return 'Failed';
  }
}

/**
 * Evaluates encounter reset input. KeyR (`rPressed`) is strictly ignored so `R`
 * remains exclusively bound to ranged weapon reload.
 */
export function shouldResetEncounterFromInput(input: EncounterResetInput): boolean {
  const threshold = input.holdThresholdSeconds ?? 0.8;
  return input.f8Pressed || input.backspaceHoldSeconds >= threshold;
}

export function isEncounterResetKeyCode(code: string): boolean {
  return code === 'F8' || code === 'Backspace';
}

export function objectiveTextForPhase(phase: ObjectivePhase): string {
  switch (phase) {
    case 'Active':
      return ENCOUNTER_OBJECTIVE_ACTIVE_TEXT;
    case 'Completed':
      return ENCOUNTER_OBJECTIVE_COMPLETED_TEXT;
    case 'Pending':
    case 'Failed':
      return '';
  }
}

export function extractTriggerVolumes(level: LevelDocument): TriggerVolumeSpec[] {
  const volumes: TriggerVolumeSpec[] = [];
  for (const inst of level.instances) {
    if (inst.prefab === 'gameplay/encounter_trigger') {
      const [x, y, z] = inst.transform.translation;
      const [sx, sy, sz] = inst.transform.scale;
      volumes.push({
        id: inst.id,
        center: [x, y, z],
        halfExtents: [
          DEFAULT_TRIGGER_HALF_EXTENTS[0] * Math.abs(sx),
          DEFAULT_TRIGGER_HALF_EXTENTS[1] * Math.abs(sy),
          DEFAULT_TRIGGER_HALF_EXTENTS[2] * Math.abs(sz),
        ],
      });
    }
  }
  if (volumes.length === 0) {
    volumes.push({
      id: 'default_encounter_trigger',
      center: [...DEFAULT_TRIGGER_CENTER],
      halfExtents: [...DEFAULT_TRIGGER_HALF_EXTENTS],
    });
  }
  return volumes;
}

export function applyBeaconEmissive(
  materials: readonly BeaconMaterialLike[],
  phase: ObjectivePhase,
): void {
  const rgb = phase === 'Completed' ? BEACON_COMPLETED_EMISSIVE : BEACON_RESTING_EMISSIVE;
  for (const mat of materials) {
    if (!mat.emissive) continue;
    mat.emissive.setRGB(rgb[0], rgb[1], rgb[2]);
    if (typeof mat.emissiveIntensity === 'number') {
      mat.emissiveIntensity = phase === 'Completed' ? 2.5 : 1.0;
    }
    if ('needsUpdate' in mat) {
      mat.needsUpdate = true;
    }
  }
}

export class EncounterSystem {
  private phase: ObjectivePhase = 'Pending';
  private triggerVolumes: TriggerVolumeSpec[];
  private beaconMaterials: BeaconMaterialLike[] = [];
  private objectiveEntity: Entity | null = null;
  private lastBeaconPhase: ObjectivePhase | null = null;

  constructor(level?: LevelDocument) {
    this.triggerVolumes = level
      ? extractTriggerVolumes(level)
      : [
          {
            id: 'default_encounter_trigger',
            center: [...DEFAULT_TRIGGER_CENTER],
            halfExtents: [...DEFAULT_TRIGGER_HALF_EXTENTS],
          },
        ];
  }

  setTriggerVolumesFromLevel(level: LevelDocument): void {
    this.triggerVolumes = extractTriggerVolumes(level);
  }

  setBeaconMaterials(materials: readonly BeaconMaterialLike[]): void {
    this.beaconMaterials = [...materials];
    this.lastBeaconPhase = null;
    this.syncBeaconVisual();
  }

  getTriggerVolumes(): readonly TriggerVolumeSpec[] {
    return this.triggerVolumes;
  }

  getPhase(): ObjectivePhase {
    return this.phase;
  }

  setPhaseForTest(phase: ObjectivePhase): void {
    this.phase = phase;
    this.syncBeaconVisual();
    this.syncEcsTrait(0);
  }

  reset(): void {
    this.phase = 'Pending';
    this.syncBeaconVisual();
    this.syncEcsTrait(0);
  }

  update(input: EncounterUpdateInput): EncounterUpdateResult {
    const previousPhase = this.phase;
    let encounterTriggered = false;

    if (this.phase === 'Pending' && !input.resetRequested && input.playerPosition) {
      for (const vol of this.triggerVolumes) {
        if (isInsideAabb(input.playerPosition, vol.center, vol.halfExtents)) {
          encounterTriggered = true;
          break;
        }
      }
    }

    const nextPhase = objectiveStateTransition({
      currentState: this.phase,
      resetRequested: input.resetRequested,
      encounterTriggered,
      enemyDefeatedObserved: input.enemyDefeatedObserved,
      playerDeadObserved: input.playerDeadObserved,
    });

    this.phase = nextPhase;
    this.syncBeaconVisual();
    this.syncEcsTrait(input.enemiesRemaining ?? 0);

    return {
      phase: nextPhase,
      previousPhase,
      encounterTriggeredThisFrame: previousPhase === 'Pending' && nextPhase === 'Active',
      completedThisFrame: previousPhase !== 'Completed' && nextPhase === 'Completed',
      failedThisFrame: previousPhase !== 'Failed' && nextPhase === 'Failed',
      resetThisFrame: input.resetRequested && nextPhase === 'Pending',
    };
  }

  getHudState(): EncounterHudState {
    const objectiveText = objectiveTextForPhase(this.phase);
    if (this.phase === 'Completed') {
      return {
        phase: this.phase,
        objectiveText,
        centerTitle: ENCOUNTER_OBJECTIVE_COMPLETED_TEXT,
        resetPrompt: ENCOUNTER_RESET_PROMPT_TEXT,
        showResetButton: true,
      };
    }
    if (this.phase === 'Failed') {
      return {
        phase: this.phase,
        objectiveText,
        centerTitle: '你已倒下',
        resetPrompt: ENCOUNTER_RESET_PROMPT_TEXT,
        showResetButton: true,
      };
    }
    return {
      phase: this.phase,
      objectiveText,
      centerTitle: '',
      resetPrompt: '',
      showResetButton: false,
    };
  }

  dispose(): void {
    if (this.objectiveEntity && this.objectiveEntity.isAlive()) {
      this.objectiveEntity.destroy();
    }
    this.objectiveEntity = null;
    this.beaconMaterials = [];
  }

  private syncBeaconVisual(): void {
    if (this.beaconMaterials.length === 0 || this.lastBeaconPhase === this.phase) {
      return;
    }
    applyBeaconEmissive(this.beaconMaterials, this.phase);
    this.lastBeaconPhase = this.phase;
  }

  private syncEcsTrait(enemiesRemaining: number): void {
    if (!this.objectiveEntity || !this.objectiveEntity.isAlive()) {
      this.objectiveEntity = world.spawn(
        ObjectiveStateTrait({
          phase: this.phase,
          objectiveId: 'ruins_guardian',
          label: ENCOUNTER_OBJECTIVE_ACTIVE_TEXT,
          enemiesRemaining,
        }),
      );
      return;
    }
    this.objectiveEntity.set(ObjectiveStateTrait, {
      phase: this.phase,
      objectiveId: 'ruins_guardian',
      label: ENCOUNTER_OBJECTIVE_ACTIVE_TEXT,
      enemiesRemaining,
    });
  }
}
