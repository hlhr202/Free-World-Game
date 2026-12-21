import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type PluginOption } from 'vite-plus';
import { freeWorldAssetsAndDebugPlugin } from './vite-plugins/assets-debug-plugin.ts';

export default defineConfig({
  plugins: [
    ...(process.env.VITEST ? [] : [tailwindcss() as unknown as PluginOption]),
    react() as unknown as PluginOption,
    freeWorldAssetsAndDebugPlugin(),
  ],
  server: {
    port: 5173,
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './packages/ui/src'),
      '@free-world/studio': path.resolve(
        import.meta.dirname,
        './packages/studio/src/editor-shell.tsx',
      ),
    },
  },
  optimizeDeps: {
    exclude: [
      'three',
      'three/webgpu',
      'three/tsl',
      '@takram/three-atmosphere',
      '@takram/three-atmosphere/webgpu',
      '@takram/three-geospatial',
      '@takram/three-geospatial/webgpu',
    ],
  },
  ssr: {
    noExternal: ['@takram/three-atmosphere', '@takram/three-geospatial'],
  },
  build: {
    target: 'esnext',
    sourcemap: false,
    rollupOptions: {
      input: {
        index: path.resolve(import.meta.dirname, 'index.html'),
        studio: path.resolve(import.meta.dirname, 'studio.html'),
      },
    },
  },
  test: {
    include: ['packages/**/*.test.ts'],
    server: {
      deps: {
        inline: ['@takram/three-atmosphere', '@takram/three-geospatial'],
      },
    },
  },
  lint: {
    ignorePatterns: ['dist/**', 'node_modules/**', 'packages/*/node_modules/**', 'tools/**'],
  },
  fmt: {
    ignorePatterns: ['dist/**', 'node_modules/**', 'packages/*/node_modules/**', 'tools/**'],
    semi: true,
    singleQuote: true,
  },
});
