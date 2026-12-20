import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, defineConfig } from '@playwright/test';

function resolveChromiumExecutable(): string | undefined {
  const defaultExec = chromium.executablePath();
  if (defaultExec && fs.existsSync(defaultExec)) {
    return defaultExec;
  }
  const candidates: string[] = [];
  if (process.platform === 'darwin') {
    const cacheDir = path.join(os.homedir(), 'Library/Caches/ms-playwright');
    if (fs.existsSync(cacheDir)) {
      const dirs = fs
        .readdirSync(cacheDir)
        .filter((d) => d.startsWith('chromium-'))
        .sort()
        .reverse();
      for (const dir of dirs) {
        candidates.push(
          path.join(
            cacheDir,
            dir,
            'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
          ),
          path.join(
            cacheDir,
            dir,
            'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
          ),
        );
      }
    }
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  }
  return candidates.find((p) => fs.existsSync(p));
}

const webgpuArgs =
  process.platform === 'darwin'
    ? ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist']
    : [
        '--enable-unsafe-webgpu',
        '--use-angle=vulkan',
        '--enable-features=Vulkan',
        '--ignore-gpu-blocklist',
      ];

const executablePath = resolveChromiumExecutable();

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 120_000,
  expect: {
    timeout: 30_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  outputDir: path.join(os.tmpdir(), 'test-bevy-playwright-results'),
  reporter: [['list']],
  webServer: {
    command: './node_modules/.bin/vp dev --port 5173 --strictPort',
    url: 'http://localhost:5173/__debug/health',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
  use: {
    baseURL: 'http://localhost:5173',
    viewport: { width: 1280, height: 720 },
    headless: true,
    launchOptions: {
      ...(executablePath ? { executablePath } : {}),
      args: webgpuArgs,
    },
  },
});
