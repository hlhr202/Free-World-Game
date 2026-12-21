import { describe, expect, it } from 'vite-plus/test';
import {
  createNoopWaterQuery,
  createNoopWaterRenderPassSlot,
} from '../rendering/water/water-contract.todo';
import { createNoopAudioBus } from './audio-bus';

describe('TODO(water-platform) contract', () => {
  it('provides a dry no-op water query and properly ordered pass slot', () => {
    const query = createNoopWaterQuery();
    const sample = query.sampleAt(12, -34, 5.5);

    expect(query.getSeaLevelY()).toBe(0);
    expect(query.isSubmerged(12, -10, -34, 5.5)).toBe(false);
    expect(sample.submerged).toBe(false);
    expect(sample.depthM).toBe(0);
    expect(sample.foamFactor).toBe(0);
    expect(sample.normal).toEqual([0, 1, 0]);
    expect(sample.flowVelocityXz).toEqual([0, 0]);

    const slot = createNoopWaterRenderPassSlot();
    expect(slot.todoTag).toBe('TODO(water-platform)');
    expect(slot.stage).toBe('after-clouds-before-transparents');
    expect(slot.fftStorageFormat).toBe('rgba16float');
    expect(slot.enabled).toBe(false);
    expect(slot.plannedTechniques).toEqual([
      'beer-lambert-absorption',
      'valve-flowmap',
      'stockham-fft-rgba16float',
    ]);
    const passthrough = { node: 'sceneColor' };
    expect(slot.attachPass?.(passthrough, {})).toBe(passthrough);
  });
});

describe('TODO(combat-wave-and-audio) audio bus contract', () => {
  it('creates a safe no-op AudioBus', () => {
    const bus = createNoopAudioBus();
    expect(() => {
      bus.playSfx({ kind: 'melee_swing', position: [1, 2, 3], volume: 0.8, pitchScale: 1.05 });
      bus.setAmbientWind(0.42, 0.18);
      bus.updateListener({ position: [0, 1, 0], forward: [0, 0, -1], up: [0, 1, 0] });
      bus.dispose();
    }).not.toThrow();
  });
});
