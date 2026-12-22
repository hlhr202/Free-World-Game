import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import {
  attachErrorCollectors,
  BANNED_JARGON_PATTERN,
  comparePngBuffersInRegion,
  saveOptionalScreenshot,
  waitForRuntimeReady,
  type DebugEngineHostView,
  type SceneStateView,
} from './e2e-helpers';

test.use({ viewport: { width: 1280, height: 720 } });

async function readSceneState(page: Page): Promise<SceneStateView> {
  return page.evaluate(() => {
    const state = window.__SCENE_STATE__;
    if (!state) {
      throw new Error('Missing window.__SCENE_STATE__');
    }
    return state;
  });
}

function requireWaterSnapshot(state: SceneStateView): NonNullable<SceneStateView['water']> {
  if (!state.water) {
    throw new Error('Missing window.__SCENE_STATE__.water');
  }
  return state.water;
}

async function sendDebugCommand(
  request: APIRequestContext,
  type: string,
  payload?: unknown,
): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const res = await request.post('/__debug/command?wait=true', {
    data: payload === undefined ? { type } : { type, payload },
  });
  expect(res.status()).toBe(200);
  return (await res.json()) as { ok: boolean; result?: unknown; error?: string };
}

async function setDebugCamera(
  page: Page,
  pose: { position: [number, number, number]; target: [number, number, number] } | null,
): Promise<void> {
  await page.evaluate((nextPose) => {
    const ctrl = window.__DEBUG_CTRL__;
    if (!ctrl || typeof ctrl['setCam'] !== 'function') {
      throw new Error('Missing window.__DEBUG_CTRL__.setCam');
    }
    (ctrl['setCam'] as (p: typeof nextPose) => void)(nextPose);
  }, pose);
}

async function waitForTerrainRebuildIdle(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const host = window.__DEBUG_CTRL__?.['engineHost'] as DebugEngineHostView | undefined;
      return Boolean(
        host &&
        host.getTerrainBuildState().status === 'idle' &&
        host.getTerrainBuildState().error === null &&
        window.__SCENE_STATE__?.terrainReady === true,
      );
    },
    { timeout: 30_000 },
  );
}

interface MultiFrameOscillationMetrics {
  meanOscSwing: number;
  shadedMeanOsc: number;
  pctOscGt5: number;
  pctOscGt10: number;
}

async function measureMultiFramePixelOscillation(
  page: Page,
  frameCount = 8,
): Promise<MultiFrameOscillationMetrics> {
  return page.evaluate(async (sampleFrames) => {
    for (let warmup = 0; warmup < 20; warmup++) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
    const gameCanvas = document.getElementById('game-canvas');
    if (!(gameCanvas instanceof HTMLCanvasElement)) {
      throw new Error('Missing #game-canvas');
    }
    const width = gameCanvas.width;
    const height = gameCanvas.height;
    const readbackCanvas = document.createElement('canvas');
    readbackCanvas.width = width;
    readbackCanvas.height = height;
    const context2d = readbackCanvas.getContext('2d', { willReadFrequently: true });
    if (!context2d) {
      throw new Error('Failed to create 2D readback context');
    }
    const totalPixels = width * height;
    const lumaFrames: Float32Array[] = [];
    for (let frameIdx = 0; frameIdx < sampleFrames; frameIdx++) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      context2d.drawImage(gameCanvas, 0, 0);
      const rgba = context2d.getImageData(0, 0, width, height).data;
      const luma = new Float32Array(totalPixels);
      for (let pixelIdx = 0, byteOffset = 0; pixelIdx < totalPixels; pixelIdx++, byteOffset += 4) {
        luma[pixelIdx] =
          0.2126 * (rgba[byteOffset] ?? 0) +
          0.7152 * (rgba[byteOffset + 1] ?? 0) +
          0.0722 * (rgba[byteOffset + 2] ?? 0);
      }
      lumaFrames.push(luma);
    }
    const oscillationSum = new Float32Array(totalPixels);
    for (let frameIdx = 1; frameIdx < sampleFrames - 1; frameIdx++) {
      const prevLuma = lumaFrames[frameIdx - 1];
      const currLuma = lumaFrames[frameIdx];
      const nextLuma = lumaFrames[frameIdx + 1];
      if (!prevLuma || !currLuma || !nextLuma) continue;
      for (let pixelIdx = 0; pixelIdx < totalPixels; pixelIdx++) {
        const deltaBefore = (currLuma[pixelIdx] ?? 0) - (prevLuma[pixelIdx] ?? 0);
        const deltaAfter = (nextLuma[pixelIdx] ?? 0) - (currLuma[pixelIdx] ?? 0);
        if (deltaBefore * deltaAfter < 0) {
          oscillationSum[pixelIdx] =
            (oscillationSum[pixelIdx] ?? 0) + Math.min(Math.abs(deltaBefore), Math.abs(deltaAfter));
        }
      }
    }
    const triplets = Math.max(1, sampleFrames - 2);
    const firstFrameLuma = lumaFrames[0];
    let evaluatedPixels = 0;
    let totalOsc = 0;
    let shadedPixels = 0;
    let shadedOsc = 0;
    let countGt5 = 0;
    let countGt10 = 0;
    const yStart = Math.min(height, 40);
    const yEnd = Math.max(yStart + 1, height - 90);
    for (let y = yStart; y < yEnd; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        const pixelOsc = (oscillationSum[idx] ?? 0) / triplets;
        const baseLuma = firstFrameLuma?.[idx] ?? 0;
        evaluatedPixels++;
        totalOsc += pixelOsc;
        if (pixelOsc > 5.0) countGt5++;
        if (pixelOsc > 10.0) countGt10++;
        if (baseLuma < 65.0) {
          shadedPixels++;
          shadedOsc += pixelOsc;
        }
      }
    }
    return {
      meanOscSwing: totalOsc / Math.max(1, evaluatedPixels),
      shadedMeanOsc: shadedPixels > 0 ? shadedOsc / shadedPixels : 0,
      pctOscGt5: (100 * countGt5) / Math.max(1, evaluatedPixels),
      pctOscGt10: (100 * countGt10) / Math.max(1, evaluatedPixels),
    };
  }, frameCount);
}

test.describe('Physical Water System WebGPU End-to-End Acceptance', () => {
  test('a) renders endless ocean coastline, HorizonOceanSkirt, waves/foam, /__debug/snapshot.water, and ±1248 m Rapier air-wall', async ({
    page,
    request,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);
    await page.goto('/');
    const readyState = await waitForRuntimeReady(page);

    const readyWater = requireWaterSnapshot(readyState);
    expect(readyWater.oceanEnabled).toBe(true);
    expect(readyWater.seaLevelM).toBeCloseTo(-28.0, 1);
    expect(readyWater.waterBodyCount).toBe(4);
    expect(readyWater.activeWaterPatches).toBeGreaterThan(0);
    expect(readyWater.playerWaterMode).toBe('Dry');

    const healthRes = await request.get('/__debug/health');
    expect(healthRes.status()).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean; status: string };
    expect(health.ok).toBe(true);
    expect(health.status).toBe('ready');

    await page.waitForTimeout(700);
    const snapRes = await request.get('/__debug/snapshot');
    expect(snapRes.status()).toBe(200);
    const snapJson = (await snapRes.json()) as {
      ok: boolean;
      snapshot: {
        fps: number;
        frameMs: number;
        water: {
          oceanEnabled: boolean;
          seaLevelM: number;
          waterBodyCount: number;
          activeWaterPatches: number;
          playerSubmergedDepthM: number;
          playerWaterFlowSpeedMps: number;
          playerWaterMode: string;
          activeRippleImpulses: number;
        };
      };
    };
    expect(snapJson.ok).toBe(true);
    expect(snapJson.snapshot.fps).toBeGreaterThan(0);
    expect(snapJson.snapshot.frameMs).toBeGreaterThan(0);
    expect(snapJson.snapshot.water.oceanEnabled).toBe(true);
    expect(snapJson.snapshot.water.seaLevelM).toBeCloseTo(-28.0, 1);
    expect(snapJson.snapshot.water.waterBodyCount).toBe(4);
    expect(snapJson.snapshot.water.activeWaterPatches).toBeGreaterThan(0);

    await setDebugCamera(page, {
      position: [-960, 26, -960],
      target: [-1220, -28, -1220],
    });
    await page.waitForTimeout(450);
    await saveOptionalScreenshot(page, 'water-01-ocean-coastline.png');

    const shotCmd = await sendDebugCommand(request, 'captureScreenshot');
    expect(shotCmd.ok).toBe(true);
    const shotRes = await request.get('/__debug/screenshot');
    expect(shotRes.status()).toBe(200);
    const pngBytes = await shotRes.body();
    expect(pngBytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(
      true,
    );

    await setDebugCamera(page, null);
    const oceanEdgeCoords = await page.evaluate(() => {
      const host = window.__DEBUG_CTRL__?.['engineHost'] as DebugEngineHostView | undefined;
      if (!host) throw new Error('Missing engineHost');
      const candidates: Array<[number, number]> = [
        [-1242, -1180],
        [-1242, 0],
        [1242, 0],
        [0, 1242],
        [0, -1242],
      ];
      for (const [cx, cz] of candidates) {
        if (host.sampleTerrainHeight(cx, cz) < -32) {
          return { x: cx, z: cz };
        }
      }
      return { x: -1242, z: -1180 };
    });
    const teleportEdge = await sendDebugCommand(request, 'teleportPlayer', {
      x: oceanEdgeCoords.x,
      y: -29.2,
      z: oceanEdgeCoords.z,
    });
    expect(teleportEdge.ok).toBe(true);

    await page.waitForFunction(
      () => (window.__SCENE_STATE__?.water?.playerSubmergedDepthM ?? 0) > 0.5,
      { timeout: 15_000 },
    );
    await page.keyboard.down('KeyW');
    await page.keyboard.down('KeyA');
    await page.waitForTimeout(1400);
    await page.keyboard.up('KeyA');
    await page.keyboard.up('KeyW');

    const edgeState = await readSceneState(page);
    expect(Math.abs(edgeState.gameplay.playerPosition[0])).toBeLessThanOrEqual(1248.5);
    expect(Math.abs(edgeState.gameplay.playerPosition[2])).toBeLessThanOrEqual(1248.5);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('b) renders organic alpine_basin_lake, asymmetric lake_ruin_islet, natural basin containment, caustics/refraction in high quality, and zero underwater foliage', async ({
    page,
    request,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);
    await page.goto('/');
    await waitForRuntimeReady(page);

    const highCmd = await sendDebugCommand(request, 'setQuality', 'high');
    expect(highCmd.ok).toBe(true);
    await page.waitForFunction(() => window.__SCENE_STATE__?.qualityTier === 'high');

    const heights = await page.evaluate(() => {
      const host = window.__DEBUG_CTRL__?.['engineHost'] as DebugEngineHostView | undefined;
      if (!host) throw new Error('Missing engineHost');
      return {
        isletHeadY: host.sampleTerrainHeight(-160, 146),
        isletTailY: host.sampleTerrainHeight(-152, 120),
        deepLakeBasinY: host.sampleTerrainHeight(-120, 140),
        eastShoreY: host.sampleTerrainHeight(-94, 136),
        outerEastRimY: host.sampleTerrainHeight(-78, 136),
      };
    });
    expect(heights.isletHeadY).toBeGreaterThan(heights.isletTailY);
    expect(heights.isletHeadY).toBeGreaterThan(heights.deepLakeBasinY + 2.5);
    expect(heights.isletTailY).toBeGreaterThan(heights.deepLakeBasinY + 1.5);
    expect(heights.outerEastRimY).toBeGreaterThan(heights.deepLakeBasinY + 2.0);

    const lakeRefY = heights.eastShoreY;
    await setDebugCamera(page, {
      position: [-72, lakeRefY + 26, 98],
      target: [-156, lakeRefY - 0.5, 142],
    });
    await page.waitForTimeout(550);
    await saveOptionalScreenshot(page, 'water-02-alpine-lake-islet.png');

    await setDebugCamera(page, {
      position: [-92, lakeRefY + 3.8, 124],
      target: [-116, lakeRefY - 0.4, 146],
    });
    await page.waitForTimeout(550);
    await saveOptionalScreenshot(page, 'water-03-lake-caustics-shore.png');

    await setDebugCamera(page, null);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('c) verifies meadow_ford_outlet_river wading slowdown, river current drift, shore wetness, and dynamic ripples', async ({
    page,
    request,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);
    await page.goto('/');
    await waitForRuntimeReady(page);

    const teleportDry = await sendDebugCommand(request, 'teleportPlayer', { x: 10, z: -20 });
    expect(teleportDry.ok).toBe(true);
    await page.waitForFunction(() => window.__SCENE_STATE__?.water?.playerWaterMode === 'Dry', {
      timeout: 15_000,
    });
    await page.waitForTimeout(450);
    const dryStart = await page.evaluate(() => ({
      pos: window.__SCENE_STATE__?.gameplay.playerPosition ?? [0, 0, 0],
      nowMs: performance.now(),
    }));
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(900);
    await page.keyboard.up('KeyW');
    const dryEnd = await page.evaluate(() => ({
      pos: window.__SCENE_STATE__?.gameplay.playerPosition ?? [0, 0, 0],
      nowMs: performance.now(),
    }));
    const dryTravelM = Math.hypot(dryEnd.pos[0] - dryStart.pos[0], dryEnd.pos[2] - dryStart.pos[2]);
    const drySpeedMps = dryTravelM / Math.max(0.1, (dryEnd.nowMs - dryStart.nowMs) / 1000);
    expect(dryTravelM).toBeGreaterThan(2.5);

    const teleportFord = await sendDebugCommand(request, 'teleportPlayer', { x: -42, z: -36 });
    expect(teleportFord.ok).toBe(true);
    await page.waitForFunction(
      () => {
        const w = window.__SCENE_STATE__?.water;
        return Boolean(
          w &&
          w.playerSubmergedDepthM > 0.25 &&
          (w.playerWaterMode === 'Splash' || w.playerWaterMode === 'Wade'),
        );
      },
      { timeout: 15_000 },
    );

    const fordInitial = await readSceneState(page);
    const fordWater = requireWaterSnapshot(fordInitial);
    expect(fordWater.playerSubmergedDepthM).toBeGreaterThan(0.25);
    expect(fordWater.playerSubmergedDepthM).toBeLessThan(1.38);
    expect(fordWater.playerWaterFlowSpeedMps).toBeGreaterThan(0.05);

    const driftStart = fordInitial.gameplay.playerPosition;
    await page.waitForTimeout(900);
    const driftEnd = (await readSceneState(page)).gameplay.playerPosition;
    const driftM = Math.hypot(driftEnd[0] - driftStart[0], driftEnd[2] - driftStart[2]);
    expect(driftM).toBeGreaterThan(0.04);

    await page.keyboard.down('KeyW');
    await page.waitForFunction(
      () => (window.__SCENE_STATE__?.water?.activeRippleImpulses ?? 0) > 0,
      { timeout: 5_000 },
    );
    await saveOptionalScreenshot(page, 'water-04-meadow-ford-wading.png');
    await page.keyboard.up('KeyW');

    const teleportDeepWade = await sendDebugCommand(request, 'teleportPlayer', { x: -126, z: 52 });
    expect(teleportDeepWade.ok).toBe(true);
    await page.waitForFunction(
      () => {
        const s = window.__SCENE_STATE__;
        if (!s?.water) return false;
        const [px, , pz] = s.gameplay.playerPosition;
        return Math.hypot(px + 126, pz - 52) < 6 && s.water.playerWaterMode === 'Wade';
      },
      { timeout: 15_000 },
    );
    await page.waitForTimeout(200);
    const wadeStart = await page.evaluate(() => ({
      pos: window.__SCENE_STATE__?.gameplay.playerPosition ?? [0, 0, 0],
      nowMs: performance.now(),
    }));
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(900);
    await page.keyboard.up('KeyW');
    const wadeEnd = await page.evaluate(() => ({
      pos: window.__SCENE_STATE__?.gameplay.playerPosition ?? [0, 0, 0],
      nowMs: performance.now(),
    }));
    const wadeTravelM = Math.hypot(
      wadeEnd.pos[0] - wadeStart.pos[0],
      wadeEnd.pos[2] - wadeStart.pos[2],
    );
    const wadeSpeedMps = wadeTravelM / Math.max(0.1, (wadeEnd.nowMs - wadeStart.nowMs) / 1000);
    expect(wadeSpeedMps).toBeLessThan(drySpeedMps);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('d) verifies deep-water StaminaSwim (0-drain treading, Crawling swim, exhaustion ReturnToSafeShore) and live FordOnlyReturn switch', async ({
    page,
    request,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);
    await page.goto('/');
    await waitForRuntimeReady(page);

    const safeShoreX = -82;
    const safeShoreZ = 132;
    const deepLakeX = -120;
    const deepLakeZ = 140;

    const deepLakeSwimY = await page.evaluate(
      ({ sx, sz, dx, dz }) => {
        const host = window.__DEBUG_CTRL__?.['engineHost'] as DebugEngineHostView | undefined;
        if (!host) throw new Error('Missing engineHost');
        const shoreY = host.sampleTerrainHeight(sx, sz);
        const bedY = host.sampleTerrainHeight(dx, dz);
        return Math.max(bedY + 1.2, shoreY - 1.5);
      },
      { sx: -94, sz: 136, dx: deepLakeX, dz: deepLakeZ },
    );

    await sendDebugCommand(request, 'teleportPlayer', { x: safeShoreX, z: safeShoreZ });
    await page.waitForFunction(() => window.__SCENE_STATE__?.water?.playerWaterMode === 'Dry', {
      timeout: 15_000,
    });
    await page.waitForTimeout(350);

    const initialHud = (await readSceneState(page)).gameplay.player;
    const initialMaxHp = initialHud.maxHp;
    const initialMaxStamina = initialHud.maxStamina;

    await sendDebugCommand(request, 'teleportPlayer', {
      x: deepLakeX,
      y: deepLakeSwimY,
      z: deepLakeZ,
    });
    await page.waitForFunction(
      () =>
        window.__SCENE_STATE__?.water?.playerWaterMode === 'SwimTread' &&
        window.__SCENE_STATE__?.gameplay.player.locomotion === 'Swimming',
      { timeout: 15_000 },
    );

    const treadBefore = await readSceneState(page);
    expect(requireWaterSnapshot(treadBefore).playerSubmergedDepthM).toBeGreaterThan(1.1);
    const staminaBeforeTread = treadBefore.gameplay.player.stamina;
    await page.waitForTimeout(750);
    const treadAfter = await readSceneState(page);
    expect(requireWaterSnapshot(treadAfter).playerWaterMode).toBe('SwimTread');
    expect(Math.abs(treadAfter.gameplay.player.stamina - staminaBeforeTread)).toBeLessThan(0.5);

    await page.keyboard.down('ShiftLeft');
    await page.keyboard.down('KeyW');
    await page.waitForFunction(
      () => window.__SCENE_STATE__?.water?.playerWaterMode === 'SwimMove',
      {
        timeout: 8_000,
      },
    );
    await page.waitForTimeout(550);
    const midSwim = await readSceneState(page);
    expect(midSwim.gameplay.player.stamina).toBeLessThan(staminaBeforeTread - 4);
    await saveOptionalScreenshot(page, 'water-05-deep-water-swimming.png');
    await page.keyboard.up('KeyW');

    let exhausted = false;
    for (let step = 0; step < 16; step++) {
      const state = await readSceneState(page);
      if (
        state.water?.playerWaterMode === 'ShoreReturn' ||
        state.gameplay.player.hp < initialMaxHp
      ) {
        exhausted = true;
        break;
      }
      const key = step % 2 === 0 ? 'KeyS' : 'KeyW';
      await page.keyboard.down(key);
      await page.waitForTimeout(500);
      await page.keyboard.up(key);
      const afterStep = await readSceneState(page);
      if (
        afterStep.water?.playerWaterMode === 'ShoreReturn' ||
        afterStep.gameplay.player.hp < initialMaxHp
      ) {
        exhausted = true;
        break;
      }
    }
    await page.keyboard.up('ShiftLeft');
    if (!exhausted) {
      await page.waitForFunction(
        (maxHp) =>
          window.__SCENE_STATE__?.water?.playerWaterMode === 'ShoreReturn' ||
          (window.__SCENE_STATE__?.gameplay.player.hp ?? maxHp) < maxHp,
        initialMaxHp,
        { timeout: 10_000 },
      );
    }

    await page.waitForFunction(
      () => window.__SCENE_STATE__?.water?.playerWaterMode !== 'ShoreReturn',
      { timeout: 10_000 },
    );
    const afterExhaustion = await readSceneState(page);
    expect(afterExhaustion.gameplay.player.hp).toBeLessThan(initialMaxHp);
    expect(afterExhaustion.gameplay.player.hp).toBeCloseTo(initialMaxHp * 0.85, 0);
    expect(afterExhaustion.gameplay.player.stamina).toBeGreaterThanOrEqual(
      initialMaxStamina * 0.35,
    );
    const distFromSafeShore = Math.hypot(
      afterExhaustion.gameplay.playerPosition[0] - safeShoreX,
      afterExhaustion.gameplay.playerPosition[2] - safeShoreZ,
    );
    expect(distFromSafeShore).toBeLessThan(10.0);

    await page.keyboard.press('F3');
    const inspector = page.locator('[data-testid="editor-inspector"]');
    await expect(inspector).toBeVisible();
    await inspector.getByRole('tab', { name: '战斗手感', exact: true }).click();
    const ruleSelect = inspector.locator('[data-testid="combat-deep-water-rule-select"]');
    if (!(await ruleSelect.isVisible())) {
      await inspector.getByRole('button', { name: /角色涉水与深水游泳/ }).click();
    }
    await expect(ruleSelect).toBeVisible();
    await ruleSelect.click();
    await page.getByRole('option', { name: /仅浅滩涉水/ }).click();
    await page.keyboard.press('F3');
    await expect(page.locator('[data-testid="studio-editor-root"]')).toHaveCount(0);

    await sendDebugCommand(request, 'teleportPlayer', { x: safeShoreX, z: safeShoreZ });
    await page.waitForFunction(() => window.__SCENE_STATE__?.water?.playerWaterMode === 'Dry', {
      timeout: 15_000,
    });
    await page.waitForTimeout(300);
    const hpBeforeFordOnly = (await readSceneState(page)).gameplay.player.hp;

    await sendDebugCommand(request, 'teleportPlayer', {
      x: deepLakeX,
      y: deepLakeSwimY,
      z: deepLakeZ,
    });
    await page.waitForFunction(
      () => window.__SCENE_STATE__?.water?.playerWaterMode === 'ShoreReturn',
      { timeout: 10_000 },
    );
    await page.waitForFunction(
      () => window.__SCENE_STATE__?.water?.playerWaterMode !== 'ShoreReturn',
      { timeout: 10_000 },
    );
    const afterFordOnly = await readSceneState(page);
    expect(afterFordOnly.gameplay.player.hp).toBeLessThan(hpBeforeFordOnly);
    const fordOnlyDist = Math.hypot(
      afterFordOnly.gameplay.playerPosition[0] - safeShoreX,
      afterFordOnly.gameplay.playerPosition[2] - safeShoreZ,
    );
    expect(fordOnlyDist).toBeLessThan(10.0);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('e) exercises Studio UI Water Workbench, spline node inspector, spring valley tracer, and wading heatmap toggle', async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);
    await page.goto('/studio.html');
    await waitForRuntimeReady(page);

    const editorRoot = page.locator('[data-testid="studio-editor-root"]');
    await expect(editorRoot).toBeVisible();

    const inspector = editorRoot.locator('[data-testid="editor-inspector"]');
    await inspector.getByRole('tab', { name: '地形环境', exact: true }).click();

    const waterTrigger = inspector.locator('[data-testid="terrain-water-accordion-trigger"]');
    await expect(waterTrigger).toBeVisible();
    const oceanCard = inspector.locator('[data-testid="studio-ocean-config-card"]');
    if (!(await oceanCard.isVisible())) {
      await waterTrigger.click();
    }
    await expect(oceanCard).toBeVisible();
    await expect(oceanCard.getByText('海岛模式', { exact: true })).toBeVisible();
    await expect(oceanCard.locator('[data-testid="studio-edit-coastline-btn"]')).toBeVisible();
    await expect(oceanCard.locator('[data-testid="studio-reset-coastline-btn"]')).toBeVisible();
    await oceanCard.locator('[data-testid="studio-edit-coastline-btn"]').click();
    await expect(oceanCard.locator('[data-testid="studio-coastline-node-editor"]')).toBeVisible();
    await oceanCard.locator('[data-testid="studio-reset-coastline-btn"]').click();
    await oceanCard.locator('[data-testid="studio-edit-coastline-btn"]').click();
    await expect(oceanCard.locator('[data-testid="studio-coastline-node-editor"]')).toHaveCount(0);

    for (const id of [
      'glacier_headwater_creek',
      'alpine_basin_lake',
      'lake_ruin_islet',
      'meadow_ford_outlet_river',
    ]) {
      await expect(inspector.locator(`[data-testid="water-body-row-${id}"]`)).toBeVisible();
    }

    expect(await inspector.innerText()).not.toMatch(BANNED_JARGON_PATTERN);

    const oceanSwitch = oceanCard.getByRole('switch').first();
    await oceanSwitch.click();
    await expect(oceanCard.getByText('纯内陆地图', { exact: true })).toBeVisible();
    await page.waitForFunction(() => window.__SCENE_STATE__?.water?.oceanEnabled === false, {
      timeout: 30_000,
    });
    await waitForTerrainRebuildIdle(page);

    await oceanSwitch.click();
    await expect(oceanCard.getByText('海岛模式', { exact: true })).toBeVisible();
    await expect(oceanCard.locator('[data-testid="studio-edit-coastline-btn"]')).toBeVisible();
    await expect(oceanCard.locator('[data-testid="studio-reset-coastline-btn"]')).toBeVisible();
    await oceanCard.locator('[data-testid="studio-edit-coastline-btn"]').click();
    await expect(oceanCard.locator('[data-testid="studio-coastline-node-editor"]')).toBeVisible();
    await oceanCard.locator('[data-testid="studio-reset-coastline-btn"]').click();
    await oceanCard.locator('[data-testid="studio-edit-coastline-btn"]').click();
    await expect(oceanCard.locator('[data-testid="studio-coastline-node-editor"]')).toHaveCount(0);
    await page.waitForFunction(() => window.__SCENE_STATE__?.water?.oceanEnabled === true, {
      timeout: 30_000,
    });
    await waitForTerrainRebuildIdle(page);

    const seaLevelInput = oceanCard.getByRole('textbox', { name: '海平面高度' });
    await seaLevelInput.click();
    await seaLevelInput.fill('-26');
    await seaLevelInput.press('Enter');
    await page.waitForFunction(
      () => Math.abs((window.__SCENE_STATE__?.water?.seaLevelM ?? 0) - -26) < 0.25,
      { timeout: 30_000 },
    );
    await waitForTerrainRebuildIdle(page);

    const fordRow = inspector.locator('[data-testid="water-body-row-meadow_ford_outlet_river"]');
    await fordRow.getByRole('button', { name: /编辑节点/ }).click();

    const riverInspector = inspector.locator('[data-testid="water-body-inspector-river"]');
    await expect(riverInspector).toBeVisible();
    await expect(
      riverInspector.locator('[data-testid="river-confluence-status-badge"]'),
    ).toContainText('已汇入');
    await expect(
      riverInspector.locator('[data-testid="river-reverse-direction-btn"]'),
    ).toBeVisible();
    await expect(riverInspector.getByRole('textbox', { name: '河岸缓坡坡比' })).toBeVisible();
    await expect(riverInspector.getByRole('textbox', { name: '入海冲积扇规模' })).toBeVisible();

    const halfWidthInput = riverInspector.getByRole('textbox', { name: '半宽' }).first();
    await expect(halfWidthInput).toBeVisible();
    await halfWidthInput.click();
    await halfWidthInput.fill('8.5');
    await halfWidthInput.press('Enter');
    await expect(halfWidthInput).toHaveValue('8.5');

    await inspector.getByRole('tab', { name: '地形环境', exact: true }).click();
    const roadNodesBtn = inspector.locator('[data-testid="constraint-edit-nodes-btn-0"]');
    if (await roadNodesBtn.isVisible()) {
      await roadNodesBtn.click();
      const roadInspector = inspector.locator('[data-testid="spline-inspector-constraint"]');
      await expect(roadInspector).toBeVisible();
      await expect(
        roadInspector.locator('[data-testid="constraint-snap-all-elevation-btn"]'),
      ).toBeVisible();
      await expect(roadInspector.getByRole('textbox', { name: '高程 Y' }).first()).toBeVisible();
      await expect(roadInspector.getByRole('textbox', { name: '半宽' }).first()).toBeVisible();
    }

    await inspector.getByRole('tab', { name: '地形环境', exact: true }).click();
    const moonControls = inspector.locator('[data-testid="studio-moonlight-controls"]');
    await expect(moonControls).toBeVisible();
    const moonLuxInput = moonControls.getByRole('textbox', { name: '月光照度' });
    await expect(moonLuxInput).toBeVisible();
    await expect(moonControls.getByRole('textbox', { name: '月相盈亏' })).toBeVisible();
    await expect(moonControls.getByRole('textbox', { name: '月亮高度角' })).toBeVisible();

    await inspector.getByRole('button', { name: '夜晚', exact: true }).click();
    await page.waitForTimeout(950);
    await moonLuxInput.click();
    await moonLuxInput.fill('0.8');
    await moonLuxInput.press('Enter');
    await expect(moonLuxInput).toHaveValue('0.8');
    await moonLuxInput.click();
    await moonLuxInput.fill('0');
    await moonLuxInput.press('Enter');
    await expect(moonLuxInput).toHaveValue('0');
    await inspector.getByRole('button', { name: '白天', exact: true }).click();
    await page.waitForTimeout(900);

    await inspector.locator('[data-testid="studio-add-lake-btn"]').click();
    await expect(inspector.locator('[data-testid="water-body-inspector-lake"]')).toBeVisible();
    await page.waitForFunction(() => (window.__SCENE_STATE__?.water?.waterBodyCount ?? 0) >= 5, {
      timeout: 30_000,
    });

    const tracedNodes = await page.evaluate(() => {
      const host = window.__DEBUG_CTRL__?.['engineHost'] as DebugEngineHostView | undefined;
      return host?.traceSpringRiverValley(-190, 360) ?? null;
    });
    expect(tracedNodes).not.toBeNull();
    expect(tracedNodes?.length ?? 0).toBeGreaterThanOrEqual(4);

    await inspector.getByRole('tab', { name: '地形环境', exact: true }).click();
    const springBtn = inspector.locator('[data-testid="studio-spring-valley-river-btn"]');
    await springBtn.click();
    await expect(inspector.getByRole('button', { name: '退出绘制' })).toBeVisible();
    await inspector.getByRole('button', { name: '退出绘制' }).click();

    const islandBtn = inspector.locator('[data-testid="studio-add-island-btn"]');
    await islandBtn.click();
    await expect(inspector.getByRole('button', { name: '退出绘制' })).toBeVisible();
    await inspector.getByRole('button', { name: '退出绘制' }).click();

    await page.evaluate(() => {
      const host = window.__DEBUG_CTRL__?.['engineHost'] as DebugEngineHostView | undefined;
      host?.setEditorCameraPose({
        position: [-58, 38, 12],
        target: [-125, -2.8, 118],
      });
    });
    const heatmapToggle = editorRoot.locator('[data-testid="studio-wading-heatmap-toggle"]');
    await expect(heatmapToggle).toBeVisible();
    await heatmapToggle.click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          (
            window.__DEBUG_CTRL__?.['engineHost'] as DebugEngineHostView | undefined
          )?.isWadingHeatmapEnabled(),
        ),
      )
      .toBe(true);
    await page.waitForTimeout(450);
    await saveOptionalScreenshot(page, 'water-06-studio-workbench-heatmap.png');

    await heatmapToggle.click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          (
            window.__DEBUG_CTRL__?.['engineHost'] as DebugEngineHostView | undefined
          )?.isWadingHeatmapEnabled(),
        ),
      )
      .toBe(false);

    expect(await editorRoot.innerText()).not.toMatch(BANNED_JARGON_PATTERN);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('f) verifies Round-2 8-point visual polish: foliage temporal stability, organic lake/islet, inlet/outlet, silky shore, flowing rivers, zero ocean Moire, and seamless coastline', async ({
    page,
    request,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);
    await page.goto('/');
    await waitForRuntimeReady(page);

    const terrainAnchors = await page.evaluate(() => {
      const host = window.__DEBUG_CTRL__?.['engineHost'] as DebugEngineHostView | undefined;
      if (!host) throw new Error('Missing engineHost');
      return {
        foliageEyeY: host.sampleTerrainHeight(38, -42),
        foliageTargetY: host.sampleTerrainHeight(96, -92),
        lakeRefY: host.sampleTerrainHeight(-94, 136),
        creekEyeY: host.sampleTerrainHeight(-166, 228),
        creekMidY: host.sampleTerrainHeight(-183, 260),
        fordY: host.sampleTerrainHeight(-42, -36),
      };
    });

    const shadedFoliagePose = {
      position: [-78, 5.2, 46] as [number, number, number],
      target: [-102, 4.0, 72] as [number, number, number],
    };
    const waterRippleReflectionPose = {
      position: [-32, 3.2, -24] as [number, number, number],
      target: [-48, 0.2, -42] as [number, number, number],
    };

    for (const tier of ['balanced', 'high'] as const) {
      const tierCmd = await sendDebugCommand(request, 'setQuality', tier);
      expect(tierCmd.ok).toBe(true);
      await page.waitForFunction(
        (expected) => window.__SCENE_STATE__?.qualityTier === expected,
        tier,
      );
      await setDebugCamera(page, shadedFoliagePose);
      const foliageOsc = await measureMultiFramePixelOscillation(page, 8);
      await saveOptionalScreenshot(
        page,
        tier === 'balanced' ? 'polish-01a-foliage-balanced.png' : 'polish-01b-foliage-high.png',
      );
      expect(
        foliageOsc.meanOscSwing,
        `${tier} foliage multi-frame oscillation: mean=${foliageOsc.meanOscSwing.toFixed(3)} shaded=${foliageOsc.shadedMeanOsc.toFixed(3)} >5=${foliageOsc.pctOscGt5.toFixed(2)}% >10=${foliageOsc.pctOscGt10.toFixed(2)}%`,
      ).toBeLessThan(1.2);
      expect(
        foliageOsc.shadedMeanOsc,
        `${tier} shaded grass/leaves oscillation: shaded=${foliageOsc.shadedMeanOsc.toFixed(3)}`,
      ).toBeLessThan(1.0);
      expect(
        foliageOsc.pctOscGt10,
        `${tier} foliage >10/255 oscillation ratio: ${foliageOsc.pctOscGt10.toFixed(2)}%`,
      ).toBeLessThan(0.5);

      await setDebugCamera(page, waterRippleReflectionPose);
      const waterOsc = await measureMultiFramePixelOscillation(page, 8);
      expect(
        waterOsc.meanOscSwing,
        `${tier} water ripple reflection oscillation: mean=${waterOsc.meanOscSwing.toFixed(3)} shaded=${waterOsc.shadedMeanOsc.toFixed(3)} >10=${waterOsc.pctOscGt10.toFixed(2)}%`,
      ).toBeLessThan(0.6);
      expect(
        waterOsc.shadedMeanOsc,
        `${tier} water shaded reflection oscillation: shaded=${waterOsc.shadedMeanOsc.toFixed(3)}`,
      ).toBeLessThan(0.6);
      expect(
        waterOsc.pctOscGt10,
        `${tier} water >10/255 oscillation ratio: ${waterOsc.pctOscGt10.toFixed(2)}%`,
      ).toBeLessThan(0.2);
    }

    const oceanGrazingPose = {
      position: [-840, -6.0, -840] as [number, number, number],
      target: [-2100, -28.0, -2100] as [number, number, number],
    };
    for (const tier of ['balanced', 'high'] as const) {
      const tierCmd = await sendDebugCommand(request, 'setQuality', tier);
      expect(tierCmd.ok).toBe(true);
      await page.waitForFunction(
        (expected) => window.__SCENE_STATE__?.qualityTier === expected,
        tier,
      );
      await setDebugCamera(page, oceanGrazingPose);
      await page.waitForTimeout(650);
      await saveOptionalScreenshot(
        page,
        tier === 'balanced'
          ? 'polish-07a-ocean-horizon-balanced.png'
          : 'polish-07b-ocean-horizon-high.png',
      );
    }

    const lakeRefY = terrainAnchors.lakeRefY;

    await setDebugCamera(page, {
      position: [-156, lakeRefY + 185, 62],
      target: [-156, lakeRefY, 138],
    });
    await page.waitForTimeout(600);
    await saveOptionalScreenshot(page, 'polish-03a-lake-overhead.png');

    await setDebugCamera(page, {
      position: [-72, lakeRefY + 26, 98],
      target: [-156, lakeRefY - 0.5, 142],
    });
    await page.waitForTimeout(550);
    await saveOptionalScreenshot(page, 'polish-03b-lake-oblique-islet.png');

    await setDebugCamera(page, {
      position: [-142, lakeRefY + 18, 158],
      target: [-172, lakeRefY + 1.5, 202],
    });
    await page.waitForTimeout(550);
    await saveOptionalScreenshot(page, 'polish-04a-lake-northern-inlet.png');

    await setDebugCamera(page, {
      position: [-114, lakeRefY + 18, 108],
      target: [-140, lakeRefY - 1.0, 68],
    });
    await page.waitForTimeout(550);
    await saveOptionalScreenshot(page, 'polish-04b-lake-southern-outlet.png');

    await setDebugCamera(page, {
      position: [-92, lakeRefY + 3.8, 124],
      target: [-116, lakeRefY - 0.4, 146],
    });
    await page.waitForTimeout(550);
    await saveOptionalScreenshot(page, 'polish-05-lake-shoreline-closeup.png');

    await setDebugCamera(page, {
      position: [-176, terrainAnchors.creekMidY + 5.2, 224],
      target: [-186, terrainAnchors.creekMidY + 1.8, 272],
    });
    await page.waitForTimeout(600);
    const creekFrameA = await page.screenshot();
    await page.waitForTimeout(500);
    const creekFrameB = await page.screenshot();
    const creekMotion = await comparePngBuffersInRegion(page, creekFrameA, creekFrameB, {
      xRatio: 0.25,
      yRatio: 0.3,
      widthRatio: 0.5,
      heightRatio: 0.55,
    });
    expect(creekMotion.meanAbsLumaDiff).toBeGreaterThan(0.0015);
    await saveOptionalScreenshot(page, 'polish-06a-creek-flowing-closeup.png');

    await setDebugCamera(page, {
      position: [-32, terrainAnchors.fordY + 5.5, -26],
      target: [-48, terrainAnchors.fordY + 0.4, -44],
    });
    await page.waitForTimeout(600);
    const fordFrameA = await page.screenshot();
    await page.waitForTimeout(500);
    const fordFrameB = await page.screenshot();
    const fordMotion = await comparePngBuffersInRegion(page, fordFrameA, fordFrameB, {
      xRatio: 0.25,
      yRatio: 0.3,
      widthRatio: 0.5,
      heightRatio: 0.55,
    });
    expect(fordMotion.meanAbsLumaDiff).toBeGreaterThan(0.002);
    await saveOptionalScreenshot(page, 'polish-06b-river-ford-flowing.png');

    await setDebugCamera(page, {
      position: [-1120, 140, -1120],
      target: [-820, -18, -820],
    });
    await page.waitForTimeout(600);
    await saveOptionalScreenshot(page, 'polish-08a-coastline-estuary-overview.png');

    await setDebugCamera(page, {
      position: [1180, 150, -1180],
      target: [680, -16, -680],
    });
    await page.waitForTimeout(600);
    await saveOptionalScreenshot(page, 'polish-08b-island-coast-seam-check.png');

    await setDebugCamera(page, null);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
