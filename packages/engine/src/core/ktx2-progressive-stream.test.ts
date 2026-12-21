import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import {
  DEFAULT_TERRAIN_PREVIEW_MAX_DIMENSION_PX,
  GrowableByteAccumulator,
  KTX2_HEADER_BYTE_LENGTH,
  inspectKtx2MipTailPrefix,
  repackKtx2MipTailPreviewBuffer,
} from './ktx2-progressive-stream';

interface Ktx2ParsedLevel {
  readonly levelData: Uint8Array;
  readonly uncompressedByteLength: number;
}

interface Ktx2ParsedContainer {
  readonly pixelWidth: number;
  readonly pixelHeight: number;
  readonly layerCount: number;
  readonly supercompressionScheme: number;
  readonly levels: readonly Ktx2ParsedLevel[];
}

interface Ktx2ParseModule {
  readonly read: (data: Uint8Array) => Ktx2ParsedContainer;
}

async function loadKtx2Reader(): Promise<(data: Uint8Array) => Ktx2ParsedContainer> {
  const ktxParseSpecifier = 'three/addons/libs/ktx-parse.module.js';
  const mod = await (import(ktxParseSpecifier) as Promise<Ktx2ParseModule>);
  return mod.read;
}

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '../../../../');
const TERRAIN_ALBEDO_KTX2_PATH = path.join(
  REPOSITORY_ROOT,
  'assets/textures/terrain/terrain_albedo_array.ktx2',
);
const TERRAIN_NORMAL_KTX2_PATH = path.join(
  REPOSITORY_ROOT,
  'assets/textures/terrain/terrain_normal_roughness_array.ktx2',
);

describe('ktx2-progressive-stream single-file mip-tail extraction', () => {
  it('requests more bytes until the 80-byte header and full level index table arrive', () => {
    const fullBytes = new Uint8Array(fs.readFileSync(TERRAIN_ALBEDO_KTX2_PATH));

    const shortHeader = inspectKtx2MipTailPrefix(fullBytes.subarray(0, 32));
    expect(shortHeader).toEqual({
      status: 'need_more_bytes',
      minimumHeaderBytes: KTX2_HEADER_BYTE_LENGTH,
    });

    const partialIndex = inspectKtx2MipTailPrefix(fullBytes.subarray(0, 120));
    expect(partialIndex).toEqual({
      status: 'need_more_bytes',
      minimumHeaderBytes: KTX2_HEADER_BYTE_LENGTH + 12 * 24,
    });
  });

  it('repacks < 2 MB 512x512x3 preview containers from both production terrain KTX2 arrays with bit-identical mip payloads', async () => {
    const readKtx2Container = await loadKtx2Reader();
    let combinedPreviewBytes = 0;

    for (const filePath of [TERRAIN_ALBEDO_KTX2_PATH, TERRAIN_NORMAL_KTX2_PATH]) {
      const fullBytes = new Uint8Array(fs.readFileSync(filePath));
      const fullParsed = readKtx2Container(fullBytes);

      const headerOnlyInspection = inspectKtx2MipTailPrefix(
        fullBytes.subarray(0, 544),
        DEFAULT_TERRAIN_PREVIEW_MAX_DIMENSION_PX,
      );
      expect(headerOnlyInspection.status).toBe('ready');
      if (headerOnlyInspection.status !== 'ready') {
        throw new Error('Expected ready KTX2 layout');
      }

      const { layout } = headerOnlyInspection;
      expect(layout.fullWidthPx).toBe(2048);
      expect(layout.fullHeightPx).toBe(2048);
      expect(layout.layerCount).toBe(3);
      expect(layout.startLevelIndex).toBe(2);
      expect(layout.keptLevelCount).toBe(10);
      expect(layout.previewWidthPx).toBe(512);
      expect(layout.previewHeightPx).toBe(512);
      expect(layout.requiredPrefixByteLength).toBeLessThan(1_050_000);
      expect(layout.fullFileByteLength).toBe(fullBytes.byteLength);

      const accumulator = new GrowableByteAccumulator(65_536);
      const chunkSize = 61_440;
      for (let offset = 0; offset < layout.requiredPrefixByteLength; offset += chunkSize) {
        const sliceEnd = Math.min(layout.requiredPrefixByteLength, offset + chunkSize);
        accumulator.append(fullBytes.subarray(offset, sliceEnd));
      }

      const previewBuffer = repackKtx2MipTailPreviewBuffer(accumulator.view(), layout);
      combinedPreviewBytes += previewBuffer.byteLength;

      const previewParsed = readKtx2Container(new Uint8Array(previewBuffer));
      expect(previewParsed.pixelWidth).toBe(512);
      expect(previewParsed.pixelHeight).toBe(512);
      expect(previewParsed.layerCount).toBe(3);
      expect(previewParsed.supercompressionScheme).toBe(fullParsed.supercompressionScheme);
      expect(previewParsed.levels).toHaveLength(10);

      for (let i = 0; i < 10; i++) {
        const previewLevel = previewParsed.levels[i];
        const originalLevel = fullParsed.levels[i + 2];
        expect(previewLevel).toBeDefined();
        expect(originalLevel).toBeDefined();
        if (!previewLevel || !originalLevel) {
          throw new Error(`Missing level ${i}`);
        }
        expect(previewLevel.uncompressedByteLength).toBe(originalLevel.uncompressedByteLength);
        expect(
          Buffer.from(previewLevel.levelData).equals(Buffer.from(originalLevel.levelData)),
        ).toBe(true);
      }
    }

    expect(combinedPreviewBytes).toBeLessThan(2_100_000);
  });

  it('rejects non-KTX2 payloads and textures already at or below preview resolution', () => {
    const invalidBytes = new Uint8Array(128);
    expect(inspectKtx2MipTailPrefix(invalidBytes)).toEqual({
      status: 'unsupported',
      reason: 'invalid_ktx2_identifier',
    });

    const fullBytes = new Uint8Array(fs.readFileSync(TERRAIN_ALBEDO_KTX2_PATH));
    expect(inspectKtx2MipTailPrefix(fullBytes.subarray(0, 544), 2048)).toEqual({
      status: 'unsupported',
      reason: 'already_within_preview_dimension',
    });
  });
});
