import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  attachErrorCollectors,
  BANNED_JARGON_PATTERN,
  saveOptionalScreenshot,
  waitForRuntimeReady,
  type DebugEngineHostView,
  type EditorCameraPoseView,
} from './e2e-helpers';

test.use({ viewport: { width: 1440, height: 900 } });

async function bootStandaloneStudio(page: Page): Promise<void> {
  await page.goto('/studio.html');
  await expect(page).toHaveTitle('高地荒原 Studio');
  await waitForRuntimeReady(page);
  await expect(page.locator('[data-testid="studio-editor-root"]')).toBeVisible();
  await expect(page.locator('[data-testid="studio-viewport-mount"] > #game-canvas')).toBeVisible();
  await expect(page.locator('[data-testid="player-hud"]')).toBeHidden();
}

async function readCombatGizmosVisibility(page: Page): Promise<boolean | undefined> {
  return page.evaluate(() =>
    (
      window.__DEBUG_CTRL__?.['engineHost'] as DebugEngineHostView | undefined
    )?.isCombatGizmosVisible(),
  );
}

async function readEditorCameraPose(page: Page): Promise<EditorCameraPoseView> {
  return page.evaluate(() => {
    const host = window.__DEBUG_CTRL__?.['engineHost'] as DebugEngineHostView | undefined;
    if (!host) {
      throw new Error('Missing window.__DEBUG_CTRL__.engineHost');
    }
    return host.getEditorCameraPose();
  });
}

async function orbitAndZoomViewportCanvas(page: Page, viewportCanvas: Locator): Promise<void> {
  const box = await viewportCanvas.boundingBox();
  if (!box) {
    throw new Error('Missing studio viewport canvas bounding box');
  }
  const centerX = box.x + box.width * 0.5;
  const centerY = box.y + box.height * 0.5;

  await page.keyboard.down('Alt');
  await page.mouse.move(centerX, centerY);
  await page.mouse.down({ button: 'left' });
  await page.mouse.move(centerX + 150, centerY - 65, { steps: 10 });
  await page.mouse.up({ button: 'left' });
  await page.keyboard.up('Alt');
  await page.mouse.wheel(0, -180);
  await page.waitForTimeout(120);
}

test.describe('Studio Chinese Workbench End-to-End Acceptance', () => {
  test('1) launches standalone /studio.html, exercises BaseCN Menubar & Cmd+K Command search, and verifies zero banned jargon', async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);
    await bootStandaloneStudio(page);

    const editorRoot = page.locator('[data-testid="studio-editor-root"]');
    expect(await editorRoot.innerText()).not.toMatch(BANNED_JARGON_PATTERN);

    await saveOptionalScreenshot(page, 'studio-01-workbench-default.png');

    const menubar = editorRoot.locator('[data-testid="studio-menubar"]');
    await menubar.getByRole('menuitem', { name: '视图', exact: true }).click();
    const combatGizmoItem = page.getByRole('menuitemcheckbox', { name: /攻击与受击判定框/ });
    await expect(combatGizmoItem).toBeVisible();
    await combatGizmoItem.click();
    await expect.poll(() => readCombatGizmosVisibility(page)).toBe(true);

    await page.keyboard.press('Escape');
    await page.keyboard.press('F2');
    await expect.poll(() => readCombatGizmosVisibility(page)).toBe(false);

    await page.keyboard.press('Control+KeyK');
    const cmdInput = page.getByPlaceholder('输入关键字定位场景节点、预制体、属性页或执行命令...');
    await expect(cmdInput).toBeVisible();
    await page.waitForTimeout(220);

    await saveOptionalScreenshot(page, 'studio-02-command-palette.png');

    await cmdInput.fill('地形环境');
    const terrainCmdItem = page.getByRole('option', { name: /打开属性检查器：地形环境/ });
    await expect(terrainCmdItem).toBeVisible();
    await terrainCmdItem.click();
    await expect(cmdInput).toBeHidden();

    const inspector = editorRoot.locator('[data-testid="editor-inspector"]');
    await expect(inspector.getByText('地形实时更新', { exact: true })).toBeVisible();
    expect(await inspector.innerText()).not.toMatch(BANNED_JARGON_PATTERN);

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('2) isolates EditorCamera pose across F5 Play/Stop while resetting player back to spawn', async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);
    await bootStandaloneStudio(page);

    const initialPose = await readEditorCameraPose(page);
    const viewportCanvas = page.locator('[data-testid="studio-viewport-mount"] > #game-canvas');
    await orbitAndZoomViewportCanvas(page, viewportCanvas);

    const editedPose = await readEditorCameraPose(page);
    const editMoveDelta = Math.hypot(
      editedPose.position[0] - initialPose.position[0],
      editedPose.position[1] - initialPose.position[1],
      editedPose.position[2] - initialPose.position[2],
    );
    expect(editMoveDelta).toBeGreaterThan(2.0);

    await page.keyboard.press('F5');
    const toolbar = page.locator('[data-testid="studio-toolbar"]');
    await expect(toolbar.getByText('试玩中', { exact: true })).toBeVisible();
    await expect(page.locator('[data-testid="player-hud"]')).toBeVisible();

    await page.keyboard.down('KeyW');
    await page.waitForTimeout(950);
    await page.keyboard.up('KeyW');

    const playDistFromSpawn = await page.evaluate(() => {
      const state = window.__SCENE_STATE__;
      if (!state) {
        throw new Error('Missing window.__SCENE_STATE__');
      }
      const p = state.gameplay.playerPosition;
      return Math.hypot(p[0], p[2] + 14);
    });
    expect(playDistFromSpawn).toBeGreaterThan(2.0);

    const playCamDistFromEdit = await page.evaluate((ep) => {
      const host = window.__DEBUG_CTRL__?.['engineHost'] as DebugEngineHostView | undefined;
      if (!host) {
        throw new Error('Missing window.__DEBUG_CTRL__.engineHost');
      }
      const c = host.getCamera().position;
      return Math.hypot(c.x - ep[0], c.y - ep[1], c.z - ep[2]);
    }, editedPose.position);
    expect(playCamDistFromEdit).toBeGreaterThan(3.0);

    await page.keyboard.press('F5');
    await expect(toolbar.getByText('编辑模式', { exact: true })).toBeVisible();
    await expect(page.locator('[data-testid="player-hud"]')).toBeHidden();

    const restored = await page.evaluate(() => {
      const host = window.__DEBUG_CTRL__?.['engineHost'] as DebugEngineHostView | undefined;
      const state = window.__SCENE_STATE__;
      if (!host || !state) {
        throw new Error('Missing debug engineHost or __SCENE_STATE__');
      }
      const pose = host.getEditorCameraPose();
      const cam = host.getCamera();
      const gp = state.gameplay;
      return {
        pose,
        camPos: [cam.position.x, cam.position.y, cam.position.z] as [number, number, number],
        camQuat: [cam.quaternion.x, cam.quaternion.y, cam.quaternion.z, cam.quaternion.w] as [
          number,
          number,
          number,
          number,
        ],
        playerSpawnDist: Math.hypot(gp.playerPosition[0], gp.playerPosition[2] + 14),
        encounterPhase: gp.encounterPhase,
      };
    });

    for (const axisIndex of [0, 1, 2] as const) {
      expect(restored.pose.position[axisIndex]).toBeCloseTo(editedPose.position[axisIndex], 2);
      expect(restored.camPos[axisIndex]).toBeCloseTo(editedPose.position[axisIndex], 2);
    }
    for (const quatIndex of [0, 1, 2, 3] as const) {
      expect(restored.camQuat[quatIndex]).toBeCloseTo(editedPose.quaternion[quatIndex], 3);
    }
    expect(restored.playerSpawnDist).toBeLessThan(0.6);
    expect(restored.encounterPhase).toBe('Pending');

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('3) edits Terrain & Environment seed and completes live terrain regeneration with zero WebGPU errors', async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);
    await bootStandaloneStudio(page);

    const inspector = page.locator('[data-testid="editor-inspector"]');
    await inspector.getByRole('tab', { name: '地形环境', exact: true }).click();
    await expect(inspector.getByText('地形实时更新', { exact: true })).toBeVisible();

    const manualRebuildToggle = inspector.getByRole('switch').first();
    await manualRebuildToggle.click();

    const seedInput = inspector.getByRole('textbox', { name: '地形随机种子' });
    await expect(seedInput).toBeVisible();
    await seedInput.click();
    await seedInput.fill('20261221');
    await seedInput.press('Enter');

    const rebuildBtn = inspector.getByRole('button', { name: '立即重新生成' });
    await expect(rebuildBtn).toBeEnabled();

    await page.evaluate(() => {
      window.__TERRAIN_REBUILT__ = false;
      const host = window.__DEBUG_CTRL__?.['engineHost'] as DebugEngineHostView | undefined;
      if (!host) {
        throw new Error('Missing window.__DEBUG_CTRL__.engineHost');
      }
      let sawBuilding = false;
      const unsub = host.subscribeTerrainBuildState((st) => {
        if (st.status === 'building') sawBuilding = true;
        else if (sawBuilding && st.status === 'idle' && st.error === null) {
          window.__TERRAIN_REBUILT__ = true;
          unsub();
        }
      });
    });

    await rebuildBtn.click();
    await page.waitForFunction(
      () =>
        Boolean(window.__TERRAIN_REBUILT__) &&
        window.__SCENE_STATE__?.terrainReady === true &&
        (window.__SCENE_STATE__?.activePatches ?? 0) > 0,
      { timeout: 30_000 },
    );

    await expect(inspector.locator('[data-testid="terrain-build-status-badge"]')).toHaveText(
      /^已就绪 \(\d+ ms\)$/,
    );

    const cloudBadge = inspector.locator('[data-testid="cloud-noise-build-status-badge"]');
    await expect(cloudBadge).toHaveText(/^云形已就绪 \(\d+ ms\)$/);

    await page.evaluate(() => {
      window.__CLOUD_NOISE_REBUILT__ = false;
      const host = window.__DEBUG_CTRL__?.['engineHost'] as DebugEngineHostView | undefined;
      if (!host) {
        throw new Error('Missing window.__DEBUG_CTRL__.engineHost');
      }
      let sawBuilding = false;
      const unsub = host.subscribeCloudNoiseBuildState((st) => {
        if (st.status === 'building') sawBuilding = true;
        else if (sawBuilding && st.status === 'idle' && st.error === null) {
          window.__CLOUD_NOISE_REBUILT__ = true;
          unsub();
        }
      });
    });

    const cloudSeedInput = inspector.getByRole('textbox', { name: '云形噪声种子' });
    await expect(cloudSeedInput).toBeVisible();
    await cloudSeedInput.click();
    await cloudSeedInput.fill('20261222');
    await cloudSeedInput.press('Enter');

    await page.waitForFunction(
      () => Boolean(window.__CLOUD_NOISE_REBUILT__) && window.__SCENE_STATE__?.cloudsReady === true,
      { timeout: 30_000 },
    );
    await expect(cloudBadge).toHaveText(/^云形已就绪 \(\d+ ms\)$/);

    await page.waitForTimeout(250);
    await saveOptionalScreenshot(page, 'studio-03-terrain-env-inspector.png');

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('4) tunes Combat Feel live during F5 Play mode and promotes session override to draft across exit Play', async ({
    page,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);
    await bootStandaloneStudio(page);

    const inspector = page.locator('[data-testid="editor-inspector"]');
    await inspector.getByRole('tab', { name: '战斗手感', exact: true }).click();
    await expect(inspector.getByText('战斗手感调优', { exact: true })).toBeVisible();
    expect(await inspector.innerText()).not.toMatch(BANNED_JARGON_PATTERN);

    const speedInput = inspector.getByRole('textbox', { name: '地面移动速度' });
    await expect(speedInput).toBeVisible();
    const originalSpeed = await speedInput.inputValue();
    expect(originalSpeed).not.toBe('13.6');

    await page.keyboard.press('F5');
    await expect(page.locator('[data-testid="studio-toolbar"]').getByText('试玩中')).toBeVisible();
    await expect(inspector.getByText('试玩实时调参中', { exact: true })).toBeVisible();
    const playerHud = page.locator('[data-testid="player-hud"]');
    await expect(playerHud).toHaveAttribute('data-hud-layout', 'compact');
    const hudNonOverlapping = await page.evaluate(() => {
      const hud = document.querySelector('[data-testid="player-hud"]');
      const hotbar = document.querySelector('[data-testid="hud-hotbar"]');
      const hpSpan = Array.from(hud?.querySelectorAll('span') ?? []).find(
        (el) => el.textContent === 'HP',
      );
      const vitals = hpSpan?.parentElement?.parentElement?.parentElement;
      if (!hotbar || !vitals) return false;
      const hr = hotbar.getBoundingClientRect();
      const vr = vitals.getBoundingClientRect();
      const xOverlap = Math.min(hr.right, vr.right) - Math.max(hr.left, vr.left);
      const yOverlap = Math.min(hr.bottom, vr.bottom) - Math.max(hr.top, vr.top);
      return !(xOverlap > 0 && yOverlap > 0);
    });
    expect(hudNonOverlapping).toBe(true);

    await speedInput.click();
    await speedInput.fill('13.6');
    await speedInput.press('Enter');

    await expect(inspector.getByText('试玩临时值').first()).toBeVisible();
    const promoteBtn = inspector.getByRole('button', { name: '写入正式草稿' });
    await expect(promoteBtn).toBeEnabled();

    await saveOptionalScreenshot(page, 'studio-04-combat-feel-play.png');

    await promoteBtn.click();
    await expect(promoteBtn).toBeDisabled();

    await page.keyboard.press('F5');
    await expect(
      page.locator('[data-testid="studio-toolbar"]').getByText('编辑模式'),
    ).toBeVisible();
    await expect(speedInput).toHaveValue('13.6');

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('5) loads KayKit glTF catalog from /__authoring/assets and places an ExternalScene model into the 3D level', async ({
    page,
    request,
  }) => {
    const { consoleErrors, pageErrors } = attachErrorCollectors(page);

    const catalogRes = await request.get('/__authoring/assets');
    expect(catalogRes.status()).toBe(200);
    const catalogJson = (await catalogRes.json()) as {
      ok: boolean;
      assets: Array<{ id: string; name: string; category: string; assetPath: string }>;
    };
    expect(catalogJson.ok).toBe(true);
    expect(catalogJson.assets.length).toBeGreaterThan(10);
    expect(catalogJson.assets.some((a) => a.assetPath.startsWith('/models/'))).toBe(true);

    await bootStandaloneStudio(page);

    const hierarchy = page.locator('[data-testid="studio-hierarchy"]');
    const beforeHeading = await hierarchy.getByText(/^场景节点 \(\d+\)$/).innerText();
    const beforeCount = Number.parseInt(beforeHeading.replace(/\D+/g, ''), 10);
    expect(beforeCount).toBeGreaterThan(0);

    const bottomDock = page.locator('[data-testid="studio-bottom-dock"]');
    await expect(bottomDock.getByText('内置模型清单')).toHaveCount(0);

    const medievalBtn = bottomDock.getByRole('button', { name: /KayKit 中世纪建筑/ });
    await expect(medievalBtn).toBeVisible();
    await medievalBtn.click();

    const placeBtn = bottomDock.getByRole('button', { name: '放置', exact: true }).first();
    await expect(placeBtn).toBeVisible();
    await placeBtn.click();

    await expect(hierarchy.getByText(`场景节点 (${beforeCount + 1})`)).toBeVisible();

    const inspector = page.locator('[data-testid="editor-inspector"]');
    const idInput = inspector.getByRole('textbox', { name: '节点标识' });
    await expect(idInput).toBeVisible();
    const placedInstanceId = await idInput.inputValue();

    const extPathInput = inspector.getByRole('textbox', { name: '外部模型路径' });
    await expect(extPathInput).toBeVisible();
    expect(await extPathInput.inputValue()).toMatch(/^\/models\/.+\.(gltf|glb)$/i);

    await page.waitForFunction(
      (targetId) => {
        const host = window.__DEBUG_CTRL__?.['engineHost'] as DebugEngineHostView | undefined;
        const scene = host?.getScene();
        if (!scene) return false;
        let meshCount = 0;
        scene.traverse((obj) => {
          if (obj.userData?.['levelInstanceId'] === targetId && obj.isMesh) {
            meshCount++;
          }
        });
        return meshCount > 0;
      },
      placedInstanceId,
      { timeout: 20_000 },
    );

    await page.waitForTimeout(250);
    await saveOptionalScreenshot(page, 'studio-05-kaykit-asset-placed.png');

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
