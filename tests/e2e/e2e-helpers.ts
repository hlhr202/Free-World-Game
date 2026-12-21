import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';

export interface SceneStateView {
  qualityTier: string;
  terrainReady: boolean;
  terrainBuildTimeMs: number | null;
  activePatches: number;
  coverageHoles: number;
  maxNeighborDelta: number;
  treeCount: number;
  sparseCount: number;
  normalizedTime: number;
  activeAnchor: string | null;
  cloudPreset: string;
  cloudCoverage: number;
  cloudsReady: boolean;
  grass: {
    enabled: boolean;
    candidateThreads: number;
    directInstancing?: boolean;
  };
  forest: {
    treeCount: number;
    directInstancing?: boolean;
  };
  gameplay: {
    physicsReady: boolean;
    encounterPhase: string;
    activeTreeColliders: number;
    playerPosition: [number, number, number];
    player: {
      hp: number;
      maxHp: number;
      weapon: {
        slot: number;
        isRanged: boolean;
        ammo: number;
        magazine: number;
        reloading: boolean;
      };
    };
  };
}

export interface EditorCameraPoseView {
  position: [number, number, number];
  quaternion: [number, number, number, number];
  fov: number;
}

export interface DebugEngineHostView {
  getEditorCameraPose: () => EditorCameraPoseView;
  getCamera: () => {
    position: { x: number; y: number; z: number };
    quaternion: { x: number; y: number; z: number; w: number };
  };
  getScene: () => {
    traverse: (cb: (obj: { userData?: Record<string, unknown>; isMesh?: boolean }) => void) => void;
  };
  isCombatGizmosVisible: () => boolean;
  getTerrainBuildState: () => {
    status: 'idle' | 'building' | 'error';
    lastBuildTimeMs: number | null;
    error: string | null;
  };
  subscribeTerrainBuildState: (
    fn: (st: { status: string; lastBuildTimeMs: number | null; error: string | null }) => void,
  ) => () => void;
}

declare global {
  interface Window {
    __SCENE_STATE__?: SceneStateView;
    __GPU_DRAW_STATS__?: {
      drawIndexedIndirectCalls: number;
      instancedDrawIndexedCalls: number;
    };
    __DEBUG_CTRL__?: {
      engineHost: DebugEngineHostView;
    };
  }
}

export const WEBGPU_ERROR_PATTERN =
  /webgpu.*validation|validation error|wgsl|tint|unhandled|webgl fallback|invalid generated code|return statement used in an inline/i;

export const BANNED_JARGON_PATTERN =
  /赋能|闭环|心智|底座|抓手|编排|颗粒度|全链路|范式|态势|沉浸式|护城河|触达|有界|聚合|语义意图|会话覆盖|有效态|水合|落盘|LookDev/;

export function attachErrorCollectors(page: Page): {
  consoleErrors: string[];
  pageErrors: string[];
} {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (msg) => {
    const text = msg.text();
    if (msg.type() === 'error' || WEBGPU_ERROR_PATTERN.test(text)) {
      consoleErrors.push(`[${msg.type()}] ${text}`);
    }
  });
  page.on('pageerror', (err) => {
    pageErrors.push(err.message);
  });
  return { consoleErrors, pageErrors };
}

export async function waitForRuntimeReady(page: Page): Promise<SceneStateView> {
  await page.waitForFunction(
    () => {
      const s = window.__SCENE_STATE__;
      return Boolean(
        s &&
        s.terrainReady &&
        s.cloudsReady &&
        s.gameplay?.physicsReady &&
        s.activePatches > 0 &&
        s.treeCount > 0,
      );
    },
    { timeout: 60_000 },
  );
  await expect(page.locator('#boot-loader')).toBeHidden({ timeout: 30_000 });
  return page.evaluate(() => window.__SCENE_STATE__!);
}

export async function saveOptionalScreenshot(page: Page, filename: string): Promise<void> {
  const dir = process.env.E2E_SCREENSHOT_DIR;
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, filename) });
}
