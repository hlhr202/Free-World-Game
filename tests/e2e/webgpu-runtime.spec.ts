import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  attachErrorCollectors,
  BANNED_JARGON_PATTERN,
  saveOptionalScreenshot,
  waitForRuntimeReady,
} from './e2e-helpers';

test.describe('WebGPU M1-M6 Runtime Acceptance', () => {
  test('a/b) boots WebGPU without errors and lazy-loads F3 Studio Editor only on demand', async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);
    const preF3Urls: string[] = [];
    const postF3Urls: string[] = [];
    let f3Pressed = false;

    page.on('request', (req) => {
      if (f3Pressed) postF3Urls.push(req.url());
      else preF3Urls.push(req.url());
    });

    await page.goto('/');

    const canvas = page.locator('#game-canvas');
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(1280);
    expect(box!.height).toBeGreaterThanOrEqual(720);

    await expect(page.locator('[data-testid="webgpu-diagnostic-banner"]')).toHaveCount(0);

    const adapterOk = await page.evaluate(async () => {
      if (!navigator.gpu) return false;
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      return adapter !== null;
    });
    expect(adapterOk).toBe(true);

    const readyState = await waitForRuntimeReady(page);
    expect(readyState.coverageHoles).toBe(0);
    expect(readyState.maxNeighborDelta).toBeLessThanOrEqual(1);
    await expect(page.locator('#boot-loader')).toBeHidden({ timeout: 30_000 });

    const playerHud = page.locator('[data-testid="player-hud"]');
    await expect(playerHud).toBeVisible();
    await expect(page.locator('[data-testid="hud-hotbar"]')).toBeVisible();

    const leakedEditorChunks = preF3Urls.filter((u) =>
      /editor-shell|packages\/studio|base-ui|\/react(-dom)?(\.js|@|\?|\+)/i.test(u),
    );
    expect(leakedEditorChunks).toEqual([]);
    await expect(page.locator('[data-testid="studio-editor-root"]')).toHaveCount(0);

    await saveOptionalScreenshot(page, '01-boot-balanced-day.png');

    f3Pressed = true;
    await page.keyboard.press('F3');

    const editorRoot = page.locator('[data-testid="studio-editor-root"]');
    await expect(editorRoot).toBeVisible();
    expect(postF3Urls.some((u) => /editor-shell|packages\/studio/i.test(u))).toBe(true);
    expect(await editorRoot.innerText()).not.toMatch(BANNED_JARGON_PATTERN);

    // Canvas is docked inside Studio viewport and game HUD is hidden in Edit mode
    await expect(
      page.locator('[data-testid="studio-viewport-mount"] > #game-canvas'),
    ).toBeVisible();
    await expect(playerHud).toBeHidden();

    // Chinese BaseCN Menubar
    const menubar = editorRoot.locator('[data-testid="studio-menubar"]');
    await expect(menubar).toBeVisible();
    for (const menuLabel of ['文件', '编辑', '创建', '视图', '布局']) {
      await expect(menubar.getByRole('menuitem', { name: menuLabel, exact: true })).toBeVisible();
    }

    // Chinese Toolbar
    const toolbar = editorRoot.locator('[data-testid="studio-toolbar"]');
    await expect(toolbar).toBeVisible();
    await expect(toolbar.getByText('编辑模式', { exact: true })).toBeVisible();
    await expect(toolbar.getByRole('button', { name: /^保存/ })).toBeVisible();
    await expect(toolbar.getByRole('button', { name: '撤销', exact: true })).toBeVisible();
    await expect(toolbar.getByRole('button', { name: '重做', exact: true })).toBeVisible();
    await expect(toolbar.getByRole('button', { name: /试玩 \(F5\)/ })).toBeVisible();

    // Hierarchy, Inspector, and Bottom Dock
    const hierarchy = editorRoot.locator('[data-testid="studio-hierarchy"]');
    await expect(hierarchy).toBeVisible();
    await expect(hierarchy.getByText('层级', { exact: true })).toBeVisible();

    const inspector = editorRoot.locator('[data-testid="editor-inspector"]');
    await expect(inspector).toBeVisible();
    await expect(inspector.getByRole('heading', { name: '属性检查器', exact: true })).toBeVisible();
    for (const tabLabel of ['节点', '地形环境', '战斗手感']) {
      await expect(inspector.getByRole('tab', { name: tabLabel, exact: true })).toBeVisible();
    }

    const bottomDock = editorRoot.locator('[data-testid="studio-bottom-dock"]');
    await expect(bottomDock).toBeVisible();
    for (const dockTab of [/^资源/, /^控制台/, /^性能监控$/]) {
      await expect(bottomDock.getByRole('tab', { name: dockTab })).toBeVisible();
    }

    await saveOptionalScreenshot(page, '02-studio-editor-open.png');

    // F5 toggles Play mode (showing HUD) and F5 returns to Edit mode (hiding HUD)
    await page.keyboard.press('F5');
    await expect(toolbar.getByText('试玩中', { exact: true })).toBeVisible();
    await expect(toolbar.getByRole('button', { name: /停止试玩 \(F5\)/ })).toBeVisible();
    await expect(playerHud).toBeVisible();

    await page.keyboard.press('F5');
    await expect(toolbar.getByText('编辑模式', { exact: true })).toBeVisible();
    await expect(playerHud).toBeHidden();

    // F3 closes Studio and restores #game-canvas to #app
    await page.keyboard.press('F3');
    await expect(editorRoot).toHaveCount(0);
    await expect(page.locator('#app > #game-canvas')).toBeVisible();
    await expect(playerHud).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('c) cycles quality presets (F9), ToD (KeyN), clouds (KeyM), and verifies /__debug/snapshot telemetry', async ({
    page,
    request,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);
    await page.goto('/');
    await waitForRuntimeReady(page);

    const tiersSeen: string[] = [];
    for (let i = 0; i < 3; i++) {
      const prevTier = await page.evaluate(() => window.__SCENE_STATE__!.qualityTier);
      await page.keyboard.press('F9');
      await page.waitForFunction((prev) => window.__SCENE_STATE__?.qualityTier !== prev, prevTier);
      const tier = await page.evaluate(() => window.__SCENE_STATE__!.qualityTier);
      tiersSeen.push(tier);
    }
    expect(new Set(tiersSeen)).toEqual(new Set(['high', 'low', 'balanced']));

    await page.keyboard.press('KeyN');
    await page.waitForFunction(() => window.__SCENE_STATE__?.activeAnchor === 'golden_hour');
    await page.waitForTimeout(1700);
    await saveOptionalScreenshot(page, '03-golden-hour.png');

    await page.keyboard.press('KeyN');
    await page.waitForFunction(() => window.__SCENE_STATE__?.activeAnchor === 'night');
    await page.waitForTimeout(1700);
    await saveOptionalScreenshot(page, '04-night-moon.png');

    await page.keyboard.press('KeyN');
    await page.waitForFunction(() => window.__SCENE_STATE__?.activeAnchor === 'day');

    await page.keyboard.press('KeyM');
    await page.waitForFunction(() => window.__SCENE_STATE__?.cloudPreset === 'overcast');

    await page.waitForTimeout(700);
    const snapRes = await request.get('/__debug/snapshot');
    expect(snapRes.status()).toBe(200);
    const snapBody = (await snapRes.json()) as {
      ok: boolean;
      snapshot: {
        fps: number;
        frameMs: number;
        cdlod: {
          terrainReady: boolean;
          activePatches: number;
          coverageHoles: number;
          maxNeighborDelta: number;
        };
        grass: { enabled: boolean; candidateThreads: number };
        trees: { treeCount: number };
        encounter: { physicsReady: boolean };
      };
    };
    expect(snapBody.ok).toBe(true);
    expect(snapBody.snapshot.fps).toBeGreaterThan(0);
    expect(snapBody.snapshot.cdlod.terrainReady).toBe(true);
    expect(snapBody.snapshot.cdlod.activePatches).toBeGreaterThan(0);
    expect(snapBody.snapshot.cdlod.coverageHoles).toBe(0);
    expect(snapBody.snapshot.cdlod.maxNeighborDelta).toBeLessThanOrEqual(1);
    expect(snapBody.snapshot.grass.enabled).toBe(true);
    expect(snapBody.snapshot.trees.treeCount).toBeGreaterThan(0);
    expect(snapBody.snapshot.encounter.physicsReady).toBe(true);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('d) switches weapons 1-7, isolates R reload from F8/Backspace reset, and toggles F2/F4/F7 gizmos', async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);
    await page.goto('/');
    await waitForRuntimeReady(page);

    for (const slot of [2, 3, 4, 5, 6, 7, 1]) {
      await page.keyboard.press(`Digit${slot}`);
      await page.waitForFunction(
        (expected) => window.__SCENE_STATE__?.gameplay.player.weapon.slot === expected,
        slot,
      );
      if (slot === 5 || slot === 6) {
        await expect(page.locator('[data-testid="hud-ammo-box"]')).toBeVisible();
      } else {
        await expect(page.locator('[data-testid="hud-ammo-box"]')).toBeHidden();
      }
    }

    // Move away from spawn (0, y, -14) using KeyW (camera-forward is (-sin(yaw), -cos(yaw))).
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(1100);
    await page.keyboard.up('KeyW');

    const movedState = await page.evaluate(() => window.__SCENE_STATE__!.gameplay);
    const movedDistFromSpawn = Math.hypot(
      movedState.playerPosition[0],
      movedState.playerPosition[2] + 14,
    );
    expect(movedDistFromSpawn).toBeGreaterThan(2.5);

    // Switch to Bow (5), shoot once with left mouse, then press R (reload) and ensure no reset.
    await page.keyboard.press('Digit5');
    await page.mouse.down({ button: 'left' });
    await page.waitForTimeout(80);
    await page.mouse.up({ button: 'left' });
    await page.keyboard.press('KeyR');
    await page.waitForTimeout(200);

    const afterReload = await page.evaluate(() => window.__SCENE_STATE__!.gameplay);
    const afterReloadDist = Math.hypot(
      afterReload.playerPosition[0],
      afterReload.playerPosition[2] + 14,
    );
    expect(afterReloadDist).toBeGreaterThan(2.5);

    // Toggle F2 combat gizmos, F4 perf HUD, and F7 physics wireframes cleanly.
    const perfOverlay = page.locator('[data-testid="perf-debug-overlay"]');
    await expect(perfOverlay).toBeHidden();
    await page.keyboard.press('F4');
    await expect(perfOverlay).toBeVisible();
    await expect(perfOverlay).toContainText('FPS:');
    await expect(perfOverlay).toContainText('CDLOD Patches:');
    await page.keyboard.press('F4');
    await expect(perfOverlay).toBeHidden();

    await page.keyboard.press('F2');
    await page.keyboard.press('F7');
    await page.waitForTimeout(150);
    await page.keyboard.press('F2');
    await page.keyboard.press('F7');

    // F8 resets player back to spawn (0, y, -14) and encounter back to Pending.
    await page.keyboard.press('F8');
    await page.waitForFunction(() => {
      const gp = window.__SCENE_STATE__?.gameplay;
      if (!gp) return false;
      const dist = Math.hypot(gp.playerPosition[0], gp.playerPosition[2] + 14);
      return gp.encounterPhase === 'Pending' && dist < 0.6;
    });

    // Move again and verify long-press Backspace (>= 0.8s) resets player back to spawn.
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(700);
    await page.keyboard.up('KeyW');
    const beforeBackspaceDist = await page.evaluate(() => {
      const p = window.__SCENE_STATE__!.gameplay.playerPosition;
      return Math.hypot(p[0], p[2] + 14);
    });
    expect(beforeBackspaceDist).toBeGreaterThan(1.5);

    await page.keyboard.down('Backspace');
    await page.waitForTimeout(250);
    await page.keyboard.up('Backspace');
    const afterShortBackspaceDist = await page.evaluate(() => {
      const p = window.__SCENE_STATE__!.gameplay.playerPosition;
      return Math.hypot(p[0], p[2] + 14);
    });
    expect(afterShortBackspaceDist).toBeGreaterThan(1.5);

    await page.keyboard.down('Backspace');
    await page.waitForFunction(() => {
      const p = window.__SCENE_STATE__?.gameplay.playerPosition;
      return Boolean(p && Math.hypot(p[0], p[2] + 14) < 0.6);
    });
    await page.keyboard.up('Backspace');

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('e) verifies /__debug/* command/screenshot pipeline and /__authoring/save path traversal guard', async ({
    page,
    request,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);
    await page.goto('/');
    await waitForRuntimeReady(page);

    const healthRes = await request.get('/__debug/health');
    expect(healthRes.status()).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean; status: string };
    expect(health.ok).toBe(true);
    expect(health.status).toBe('ready');

    const qualityCmd = await request.post('/__debug/command?wait=true', {
      data: { type: 'setQuality', payload: 'high' },
    });
    expect(qualityCmd.status()).toBe(200);
    const qualityRes = (await qualityCmd.json()) as { ok: boolean };
    expect(qualityRes.ok).toBe(true);
    await page.waitForFunction(() => window.__SCENE_STATE__?.qualityTier === 'high');

    const openEdCmd = await request.post('/__debug/command?wait=true', {
      data: { type: 'toggleEditor', payload: { open: true } },
    });
    expect(openEdCmd.status()).toBe(200);
    await expect(page.locator('[data-testid="studio-editor-root"]')).toBeVisible();

    const closeEdCmd = await request.post('/__debug/command?wait=true', {
      data: { type: 'toggleEditor', payload: { open: false } },
    });
    expect(closeEdCmd.status()).toBe(200);
    await expect(page.locator('[data-testid="studio-editor-root"]')).toHaveCount(0);

    const shotCmd = await request.post('/__debug/command?wait=true', {
      data: { type: 'captureScreenshot' },
    });
    expect(shotCmd.status()).toBe(200);
    const shotRes = await request.get('/__debug/screenshot');
    expect(shotRes.status()).toBe(200);
    expect(shotRes.headers()['content-type']).toContain('image/png');
    const pngBytes = await shotRes.body();
    expect(pngBytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))).toBe(
      true,
    );
    const shotDir = process.env.E2E_SCREENSHOT_DIR;
    if (shotDir) {
      fs.mkdirSync(shotDir, { recursive: true });
      fs.writeFileSync(path.join(shotDir, '05-debug-capture-screenshot.png'), pngBytes);
    }

    const traversalRes = await request.post('/__authoring/save', {
      data: { domain: '../evil', data: { bad: true } },
    });
    expect([400, 403]).toContain(traversalRes.status());

    const badDomainRes = await request.post('/__authoring/save', {
      data: { domain: 'unknown_domain', data: {} },
    });
    expect([400, 403]).toContain(badDomainRes.status());

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('f) activates Safari direct-instanced foliage path automatically under Safari UA with zero drawIndexedIndirect calls', async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'userAgent', {
        get: () =>
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.5 Safari/605.1.15',
        configurable: true,
      });
      const stats = { drawIndexedIndirectCalls: 0, instancedDrawIndexedCalls: 0 };
      window.__GPU_DRAW_STATS__ = stats;

      const proto = (
        globalThis as { GPURenderPassEncoder?: { prototype: Record<string, unknown> } }
      ).GPURenderPassEncoder?.prototype;
      if (proto) {
        const origIndirect = proto.drawIndexedIndirect as (buf: unknown, off: number) => unknown;
        proto.drawIndexedIndirect = function (buf: unknown, off: number) {
          stats.drawIndexedIndirectCalls++;
          return origIndirect.call(this, buf, off);
        };
        const origIndexed = proto.drawIndexed as (
          indexCount: number,
          instanceCount?: number,
          firstIndex?: number,
          baseVertex?: number,
          firstInstance?: number,
        ) => unknown;
        proto.drawIndexed = function (
          indexCount: number,
          instanceCount?: number,
          firstIndex?: number,
          baseVertex?: number,
          firstInstance?: number,
        ) {
          if ((instanceCount ?? 1) > 1) stats.instancedDrawIndexedCalls++;
          return origIndexed.call(
            this,
            indexCount,
            instanceCount,
            firstIndex,
            baseVertex,
            firstInstance,
          );
        };
      }
    });

    await page.goto('/');
    const readyState = await waitForRuntimeReady(page);
    expect(readyState.grass.directInstancing).toBe(true);
    expect(readyState.forest.directInstancing).toBe(true);

    // Exercise CSM cascades under Golden Hour + quality preset cycling (balanced -> high -> low)
    await page.keyboard.press('KeyN');
    await page.waitForFunction(() => window.__SCENE_STATE__?.activeAnchor === 'golden_hour');
    await page.keyboard.press('F9');
    await page.waitForFunction(() => window.__SCENE_STATE__?.qualityTier === 'high');
    await page.waitForTimeout(400);
    await page.keyboard.press('F9');
    await page.waitForFunction(() => window.__SCENE_STATE__?.qualityTier === 'low');
    await page.waitForTimeout(300);

    const drawStats = await page.evaluate(() => window.__GPU_DRAW_STATS__!);
    expect(drawStats.drawIndexedIndirectCalls).toBe(0);
    expect(drawStats.instancedDrawIndexedCalls).toBeGreaterThan(20);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
