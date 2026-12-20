import { describe, expect, it } from 'vite-plus/test';
import {
  advanceEnemyAttackPhase,
  computeLeashDistance,
  DEFAULT_ENEMY_AI_CONFIG,
  DEFAULT_ENEMY_COMBAT_CONFIG,
  enemyStateTransition,
  type EnemyTransitionContext,
} from './enemy-fsm';

function makeContext(overrides: Partial<EnemyTransitionContext> = {}): EnemyTransitionContext {
  return {
    currentState: 'Idle',
    playerDistance: 12.0,
    aggroRange: DEFAULT_ENEMY_AI_CONFIG.aggroRange,
    leashFactor: DEFAULT_ENEMY_AI_CONFIG.leashFactor,
    attackRange: DEFAULT_ENEMY_AI_CONFIG.attackRange,
    attackCooldownReady: true,
    hp: 100,
    stateTimerRemaining: 0,
    damageTakenThisFrame: false,
    attackCompleted: false,
    ...overrides,
  };
}

describe('enemyStateTransition', () => {
  it('computes default leash distance as 7.0 * 1.5 = 10.5m', () => {
    expect(
      computeLeashDistance(DEFAULT_ENEMY_AI_CONFIG.aggroRange, DEFAULT_ENEMY_AI_CONFIG.leashFactor),
    ).toBeCloseTo(10.5, 6);
  });

  it('transitions Idle -> Alert when player enters aggroRange (7.0m) and stays Idle outside', () => {
    expect(enemyStateTransition(makeContext({ currentState: 'Idle', playerDistance: 7.0 }))).toBe(
      'Idle',
    );
    expect(enemyStateTransition(makeContext({ currentState: 'Idle', playerDistance: 6.99 }))).toBe(
      'Alert',
    );
  });

  it('holds Alert for alertDuration (0.4s) then transitions Alert -> Chase', () => {
    expect(
      enemyStateTransition(
        makeContext({ currentState: 'Alert', stateTimerRemaining: 0.15, playerDistance: 6.0 }),
      ),
    ).toBe('Alert');

    expect(
      enemyStateTransition(
        makeContext({ currentState: 'Alert', stateTimerRemaining: 0, playerDistance: 6.0 }),
      ),
    ).toBe('Chase');
  });

  it('transitions Chase -> Attack when within attackRange (1.6m) and cooldown ready', () => {
    expect(
      enemyStateTransition(
        makeContext({
          currentState: 'Chase',
          playerDistance: 1.6,
          attackCooldownReady: false,
        }),
      ),
    ).toBe('Chase');

    expect(
      enemyStateTransition(
        makeContext({
          currentState: 'Chase',
          playerDistance: 1.6,
          attackCooldownReady: true,
        }),
      ),
    ).toBe('Attack');
  });

  it('applies leash hysteresis (stays Chase between 7.0m and 10.5m, returns Idle > 10.5m)', () => {
    expect(enemyStateTransition(makeContext({ currentState: 'Chase', playerDistance: 10.4 }))).toBe(
      'Chase',
    );

    expect(
      enemyStateTransition(makeContext({ currentState: 'Chase', playerDistance: 10.51 })),
    ).toBe('Idle');
  });

  it('transitions Attack -> Chase or Idle upon attackCompleted', () => {
    expect(
      enemyStateTransition(
        makeContext({
          currentState: 'Attack',
          attackCompleted: false,
          playerDistance: 2.0,
        }),
      ),
    ).toBe('Attack');

    expect(
      enemyStateTransition(
        makeContext({
          currentState: 'Attack',
          attackCompleted: true,
          playerDistance: 3.0,
        }),
      ),
    ).toBe('Chase');

    expect(
      enemyStateTransition(
        makeContext({
          currentState: 'Attack',
          attackCompleted: true,
          playerDistance: 11.0,
        }),
      ),
    ).toBe('Idle');
  });

  it('staggers into Hit from any alive state when damaged and recovers to Chase', () => {
    for (const state of ['Idle', 'Alert', 'Chase', 'Attack'] as const) {
      expect(
        enemyStateTransition(
          makeContext({
            currentState: state,
            hp: 75,
            damageTakenThisFrame: true,
          }),
        ),
      ).toBe('Hit');
    }

    expect(
      enemyStateTransition(makeContext({ currentState: 'Hit', stateTimerRemaining: 0.2 })),
    ).toBe('Hit');
    expect(enemyStateTransition(makeContext({ currentState: 'Hit', stateTimerRemaining: 0 }))).toBe(
      'Chase',
    );
  });

  it('treats hp <= 0 as highest priority absorbing Dead state', () => {
    expect(
      enemyStateTransition(
        makeContext({
          currentState: 'Chase',
          hp: 0,
          damageTakenThisFrame: true,
        }),
      ),
    ).toBe('Dead');

    expect(
      enemyStateTransition(
        makeContext({
          currentState: 'Dead',
          hp: 0,
          playerDistance: 1.0,
          damageTakenThisFrame: false,
        }),
      ),
    ).toBe('Dead');
  });
});

describe('advanceEnemyAttackPhase', () => {
  it('progresses Startup (0.35s) -> Active (0.12s) -> Recovery (0.45s) -> completed', () => {
    let res = advanceEnemyAttackPhase(
      'Startup',
      DEFAULT_ENEMY_COMBAT_CONFIG.attackStartupDuration,
      0.2,
      DEFAULT_ENEMY_COMBAT_CONFIG,
    );
    expect(res.phase).toBe('Startup');
    expect(res.timer).toBeCloseTo(0.15, 6);
    expect(res.enteredActive).toBe(false);
    expect(res.completed).toBe(false);

    res = advanceEnemyAttackPhase(res.phase, res.timer, 0.16, DEFAULT_ENEMY_COMBAT_CONFIG);
    expect(res.phase).toBe('Active');
    expect(res.timer).toBeCloseTo(0.11, 6);
    expect(res.enteredActive).toBe(true);
    expect(res.exitedActive).toBe(false);

    res = advanceEnemyAttackPhase(res.phase, res.timer, 0.12, DEFAULT_ENEMY_COMBAT_CONFIG);
    expect(res.phase).toBe('Recovery');
    expect(res.timer).toBeCloseTo(0.44, 6);
    expect(res.exitedActive).toBe(true);
    expect(res.completed).toBe(false);

    res = advanceEnemyAttackPhase(res.phase, res.timer, 0.5, DEFAULT_ENEMY_COMBAT_CONFIG);
    expect(res.completed).toBe(true);
    expect(res.timer).toBe(0);
  });
});
