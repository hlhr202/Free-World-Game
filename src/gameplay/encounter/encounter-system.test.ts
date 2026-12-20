import { describe, expect, it } from 'vite-plus/test';
import { Color } from 'three/webgpu';
import { DEFAULT_LEVEL_DOCUMENT } from '../../data/default-level';
import {
  BEACON_COMPLETED_EMISSIVE,
  BEACON_RESTING_EMISSIVE,
  DEFAULT_TRIGGER_CENTER,
  DEFAULT_TRIGGER_HALF_EXTENTS,
  ENCOUNTER_OBJECTIVE_ACTIVE_TEXT,
  ENCOUNTER_OBJECTIVE_COMPLETED_TEXT,
  EncounterSystem,
  isEncounterResetKeyCode,
  isInsideAabb,
  objectiveStateTransition,
  objectiveTextForPhase,
  shouldResetEncounterFromInput,
  type ObjectiveTransitionContext,
} from './encounter-system';

function baseCtx(
  currentState: ObjectiveTransitionContext['currentState'],
): ObjectiveTransitionContext {
  return {
    currentState,
    resetRequested: false,
    encounterTriggered: false,
    enemyDefeatedObserved: false,
    playerDeadObserved: false,
  };
}

describe('objectiveStateTransition', () => {
  it('transitions Pending -> Active on encounterTriggered', () => {
    expect(objectiveStateTransition({ ...baseCtx('Pending'), encounterTriggered: true })).toBe(
      'Active',
    );
    expect(objectiveStateTransition(baseCtx('Pending'))).toBe('Pending');
  });

  it('transitions Active -> Completed on enemyDefeated and prioritizes victory over death', () => {
    expect(objectiveStateTransition({ ...baseCtx('Active'), enemyDefeatedObserved: true })).toBe(
      'Completed',
    );

    expect(
      objectiveStateTransition({
        ...baseCtx('Active'),
        enemyDefeatedObserved: true,
        playerDeadObserved: true,
      }),
    ).toBe('Completed');
  });

  it('transitions Active -> Failed on playerDeadObserved when enemy not defeated', () => {
    expect(objectiveStateTransition({ ...baseCtx('Active'), playerDeadObserved: true })).toBe(
      'Failed',
    );
  });

  it('keeps Completed and Failed terminal until resetRequested', () => {
    expect(
      objectiveStateTransition({
        ...baseCtx('Completed'),
        encounterTriggered: true,
        playerDeadObserved: true,
      }),
    ).toBe('Completed');

    expect(
      objectiveStateTransition({
        ...baseCtx('Failed'),
        encounterTriggered: true,
        enemyDefeatedObserved: true,
      }),
    ).toBe('Failed');
  });

  it('gives resetRequested highest priority across every state', () => {
    for (const state of ['Pending', 'Active', 'Completed', 'Failed'] as const) {
      expect(
        objectiveStateTransition({
          ...baseCtx(state),
          resetRequested: true,
          enemyDefeatedObserved: true,
          playerDeadObserved: true,
        }),
      ).toBe('Pending');
    }
  });
});

describe('R-key isolation & reset triggers', () => {
  it('never triggers encounter reset when KeyR is pressed', () => {
    expect(isEncounterResetKeyCode('KeyR')).toBe(false);
    expect(isEncounterResetKeyCode('F8')).toBe(true);
    expect(isEncounterResetKeyCode('Backspace')).toBe(true);

    expect(
      shouldResetEncounterFromInput({
        f8Pressed: false,
        backspaceHoldSeconds: 0.0,
        rPressed: true,
      }),
    ).toBe(false);

    expect(
      shouldResetEncounterFromInput({
        f8Pressed: false,
        backspaceHoldSeconds: 0.79,
        rPressed: true,
      }),
    ).toBe(false);

    expect(
      shouldResetEncounterFromInput({
        f8Pressed: true,
        backspaceHoldSeconds: 0,
        rPressed: false,
      }),
    ).toBe(true);

    expect(
      shouldResetEncounterFromInput({
        f8Pressed: false,
        backspaceHoldSeconds: 0.8,
        rPressed: false,
      }),
    ).toBe(true);
  });
});

describe('EncounterSystem trigger, beacon & HUD state', () => {
  it('evaluates inclusive [8,3,8] AABB trigger at (0,0,-4) and flips beacon cyan -> gold -> cyan', () => {
    expect(isInsideAabb([0, 0, -4], DEFAULT_TRIGGER_CENTER, DEFAULT_TRIGGER_HALF_EXTENTS)).toBe(
      true,
    );
    expect(isInsideAabb([8, 3, 4], DEFAULT_TRIGGER_CENTER, DEFAULT_TRIGGER_HALF_EXTENTS)).toBe(
      true,
    );
    expect(isInsideAabb([0, 0, -14], DEFAULT_TRIGGER_CENTER, DEFAULT_TRIGGER_HALF_EXTENTS)).toBe(
      false,
    );

    const encounter = new EncounterSystem(DEFAULT_LEVEL_DOCUMENT);
    const emissive = new Color();
    const beaconMat = { emissive, emissiveIntensity: 1.0, needsUpdate: false };
    encounter.setBeaconMaterials([beaconMat]);

    expect(emissive.r).toBeCloseTo(BEACON_RESTING_EMISSIVE[0], 5);
    expect(emissive.g).toBeCloseTo(BEACON_RESTING_EMISSIVE[1], 5);
    expect(emissive.b).toBeCloseTo(BEACON_RESTING_EMISSIVE[2], 5);

    // Outside trigger at player spawn (0, 0, -14)
    encounter.update({
      playerPosition: { x: 0, y: 0, z: -14 },
      enemyDefeatedObserved: false,
      playerDeadObserved: false,
      resetRequested: false,
    });
    expect(encounter.getPhase()).toBe('Pending');

    // Enter trigger volume (0, 0, 0)
    const activeStep = encounter.update({
      playerPosition: { x: 0, y: 0, z: 0 },
      enemyDefeatedObserved: false,
      playerDeadObserved: false,
      resetRequested: false,
    });
    expect(activeStep.phase).toBe('Active');
    expect(activeStep.encounterTriggeredThisFrame).toBe(true);
    expect(objectiveTextForPhase('Active')).toBe(ENCOUNTER_OBJECTIVE_ACTIVE_TEXT);

    // Defeat enemy -> Completed & beacon turns gold
    const completeStep = encounter.update({
      playerPosition: { x: 0, y: 0, z: 0 },
      enemyDefeatedObserved: true,
      playerDeadObserved: false,
      resetRequested: false,
    });
    expect(completeStep.completedThisFrame).toBe(true);
    expect(encounter.getPhase()).toBe('Completed');
    expect(encounter.getHudState().objectiveText).toBe(ENCOUNTER_OBJECTIVE_COMPLETED_TEXT);
    expect(emissive.r).toBeCloseTo(BEACON_COMPLETED_EMISSIVE[0], 5);
    expect(emissive.g).toBeCloseTo(BEACON_COMPLETED_EMISSIVE[1], 5);
    expect(emissive.b).toBeCloseTo(BEACON_COMPLETED_EMISSIVE[2], 5);

    // Reset -> Pending & beacon restores cyan
    encounter.update({
      playerPosition: { x: 0, y: 0, z: -14 },
      enemyDefeatedObserved: false,
      playerDeadObserved: false,
      resetRequested: true,
    });
    expect(encounter.getPhase()).toBe('Pending');
    expect(emissive.r).toBeCloseTo(BEACON_RESTING_EMISSIVE[0], 5);
    expect(emissive.g).toBeCloseTo(BEACON_RESTING_EMISSIVE[1], 5);
    expect(emissive.b).toBeCloseTo(BEACON_RESTING_EMISSIVE[2], 5);

    encounter.dispose();
  });
});
