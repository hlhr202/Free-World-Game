import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite-plus';
import { freeWorldAssetsAndDebugPlugin } from './vite-plugins/assets-debug-plugin.ts';

export default defineConfig({
  plugins: [
    ...(process.env['VITEST'] ? [] : [tailwindcss()]),
    react(),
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
    ignorePatterns: ['dist/**', 'node_modules/**', 'packages/*/node_modules/**'],
    jsPlugins: ['./tools/oxlint-project-rules.ts'],
    options: {
      typeAware: true,
      typeCheck: true,
    },
    categories: {
      correctness: 'error',
      suspicious: 'error',
    },
    rules: {
      'project/no-comments': 'error',
      'project/no-double-type-assertion': 'error',
      'max-lines': [
        'error',
        {
          max: 1000,
          skipBlankLines: false,
          skipComments: false,
        },
      ],
      eqeqeq: ['error', 'always'],
      'no-debugger': 'error',
      'no-empty': ['error', { allowEmptyCatch: false }],
      'no-underscore-dangle': 'off',
      'no-var': 'error',
      'prefer-const': 'error',
      'react/exhaustive-deps': 'error',
      'typescript/await-thenable': 'error',
      'typescript/ban-ts-comment': [
        'error',
        {
          'ts-check': true,
          'ts-expect-error': true,
          'ts-ignore': true,
          'ts-nocheck': true,
        },
      ],
      'typescript/consistent-type-exports': [
        'error',
        {
          fixMixedExportsWithInlineTypeSpecifier: true,
        },
      ],
      'typescript/consistent-type-imports': [
        'error',
        {
          fixStyle: 'inline-type-imports',
          prefer: 'type-imports',
        },
      ],
      'typescript/no-explicit-any': 'error',
      'typescript/no-floating-promises': 'error',
      'typescript/no-misused-promises': 'error',
      'typescript/no-non-null-assertion': 'error',
      'typescript/no-unsafe-argument': 'error',
      'typescript/no-unsafe-assignment': 'error',
      'typescript/no-unsafe-call': 'error',
      'typescript/no-unsafe-class-instance-assignment': 'off',
      'typescript/no-unsafe-member-access': 'error',
      'typescript/no-unsafe-return': 'error',
      'typescript/no-unsafe-type-assertion': 'off',
      'typescript/only-throw-error': 'error',
      'typescript/switch-exhaustiveness-check': 'error',
      'unicorn/no-empty-file': 'error',
    },
  },
  fmt: {
    ignorePatterns: ['dist/**', 'node_modules/**', 'packages/*/node_modules/**'],
    semi: true,
    singleQuote: true,
  },
});
