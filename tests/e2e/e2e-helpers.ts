import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';

export type SceneStateView = NonNullable<Window['__SCENE_STATE__']>;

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
  sampleTerrainHeight: (x: number, z: number) => number;
  setWadingHeatmapEnabled: (enabled: boolean) => void;
  isWadingHeatmapEnabled: () => boolean;
  traceSpringRiverValley: (
    startX: number,
    startZ: number,
  ) => Array<{
    xzM: [number, number];
    halfWidthM: number;
    depthM: number;
    elevationOffsetM: number;
  }> | null;
  setEditorCameraPose: (pose: {
    position: [number, number, number];
    target?: [number, number, number];
  }) => void;
  getTerrainBuildState: () => {
    status: 'idle' | 'building' | 'error';
    lastBuildTimeMs: number | null;
    error: string | null;
  };
  subscribeTerrainBuildState: (
    fn: (st: { status: string; lastBuildTimeMs: number | null; error: string | null }) => void,
  ) => () => void;
  getCloudNoiseBuildState: () => {
    status: 'idle' | 'building' | 'error';
    lastBuildTimeMs: number | null;
    error: string | null;
  };
  subscribeCloudNoiseBuildState: (
    fn: (st: { status: string; lastBuildTimeMs: number | null; error: string | null }) => void,
  ) => () => void;
}

declare global {
  interface Window {
    __CLOUD_NOISE_REBUILT__?: boolean;
    __GPU_DRAW_STATS__?: {
      drawIndexedIndirectCalls: number;
      instancedDrawIndexedCalls: number;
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
        s.gameplay.physicsReady &&
        s.activePatches > 0 &&
        s.treeCount > 0,
      );
    },
    { timeout: 60_000 },
  );
  await expect(page.locator('#boot-loader')).toBeHidden({ timeout: 30_000 });
  return page.evaluate(() => {
    const state = window.__SCENE_STATE__;
    if (!state) {
      throw new Error('Expected window.__SCENE_STATE__ after runtime ready');
    }
    return state;
  });
}

export interface FrameDiffMetrics {
  meanAbsLumaDiff: number;
  highDeltaPixelRatio: number;
  isolatedFlickerRatio: number;
  samplePixelCount: number;
}

export async function comparePngBuffersInRegion(
  page: Page,
  firstPng: Buffer,
  secondPng: Buffer,
  region: { xRatio: number; yRatio: number; widthRatio: number; heightRatio: number },
): Promise<FrameDiffMetrics> {
  const firstB64 = firstPng.toString('base64');
  const secondB64 = secondPng.toString('base64');
  return page.evaluate(
    async ({ aB64, bB64, roi }) => {
      const decodedImages: ImageData[] = [];
      for (const b64 of [aB64, bB64]) {
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) {
          bytes[i] = bin.charCodeAt(i);
        }
        const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error('Failed to create 2D OffscreenCanvas context for frame comparison');
        }
        ctx.drawImage(bitmap, 0, 0);
        decodedImages.push(ctx.getImageData(0, 0, bitmap.width, bitmap.height));
        bitmap.close();
      }

      const [imgA, imgB] = decodedImages;
      if (!imgA || !imgB) {
        throw new Error('Expected two decoded PNG frames for comparison');
      }
      const width = Math.min(imgA.width, imgB.width);
      const height = Math.min(imgA.height, imgB.height);
      const x0 = Math.max(1, Math.floor(width * roi.xRatio));
      const y0 = Math.max(1, Math.floor(height * roi.yRatio));
      const x1 = Math.min(width - 2, Math.floor(width * (roi.xRatio + roi.widthRatio)));
      const y1 = Math.min(height - 2, Math.floor(height * (roi.yRatio + roi.heightRatio)));
      const roiW = Math.max(1, x1 - x0 + 1);
      const roiH = Math.max(1, y1 - y0 + 1);
      const lumaDiffGrid = new Float32Array(roiW * roiH);

      let sumAbsLuma = 0;
      let highDeltaCount = 0;
      const samplePixelCount = roiW * roiH;

      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const offset = (y * width + x) * 4;
          const rA = (imgA.data[offset] ?? 0) / 255;
          const gA = (imgA.data[offset + 1] ?? 0) / 255;
          const bA = (imgA.data[offset + 2] ?? 0) / 255;
          const rB = (imgB.data[offset] ?? 0) / 255;
          const gB = (imgB.data[offset + 1] ?? 0) / 255;
          const bB = (imgB.data[offset + 2] ?? 0) / 255;
          const dR = Math.abs(rA - rB);
          const dG = Math.abs(gA - gB);
          const dB = Math.abs(bA - bB);
          const lumaA = 0.2126 * rA + 0.7152 * gA + 0.0722 * bA;
          const lumaB = 0.2126 * rB + 0.7152 * gB + 0.0722 * bB;
          const signedDiff = lumaB - lumaA;
          lumaDiffGrid[(y - y0) * roiW + (x - x0)] = signedDiff;
          sumAbsLuma += Math.abs(signedDiff);
          if (Math.max(dR, dG, dB) > 0.12) {
            highDeltaCount += 1;
          }
        }
      }

      let isolatedFlickerCount = 0;
      let interiorCount = 0;
      for (let ry = 1; ry < roiH - 1; ry++) {
        for (let rx = 1; rx < roiW - 1; rx++) {
          const center = lumaDiffGrid[ry * roiW + rx] ?? 0;
          const avgNeighbor =
            ((lumaDiffGrid[(ry - 1) * roiW + rx] ?? 0) +
              (lumaDiffGrid[(ry + 1) * roiW + rx] ?? 0) +
              (lumaDiffGrid[ry * roiW + rx - 1] ?? 0) +
              (lumaDiffGrid[ry * roiW + rx + 1] ?? 0)) *
            0.25;
          if (Math.abs(center - avgNeighbor) > 0.06) {
            isolatedFlickerCount += 1;
          }
          interiorCount += 1;
        }
      }

      return {
        meanAbsLumaDiff: sumAbsLuma / Math.max(1, samplePixelCount),
        highDeltaPixelRatio: highDeltaCount / Math.max(1, samplePixelCount),
        isolatedFlickerRatio: isolatedFlickerCount / Math.max(1, interiorCount),
        samplePixelCount,
      };
    },
    { aB64: firstB64, bB64: secondB64, roi: region },
  );
}

export async function saveOptionalScreenshot(page: Page, filename: string): Promise<void> {
  const dir = process.env['E2E_SCREENSHOT_DIR'];
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, filename) });
}
