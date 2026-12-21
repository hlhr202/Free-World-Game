export const KTX2_IDENTIFIER_BYTES = new Uint8Array([
  0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a,
]);

export const KTX2_HEADER_BYTE_LENGTH = 80;
export const KTX2_LEVEL_INDEX_ENTRY_BYTE_LENGTH = 24;
export const DEFAULT_TERRAIN_PREVIEW_MAX_DIMENSION_PX = 512;

const HEADER_OFFSET_PIXEL_WIDTH = 20;
const HEADER_OFFSET_PIXEL_HEIGHT = 24;
const HEADER_OFFSET_PIXEL_DEPTH = 28;
const HEADER_OFFSET_LAYER_COUNT = 32;
const HEADER_OFFSET_LEVEL_COUNT = 40;
const HEADER_OFFSET_DFD_BYTE_OFFSET = 48;
const HEADER_OFFSET_DFD_BYTE_LENGTH = 52;
const HEADER_OFFSET_KVD_BYTE_OFFSET = 56;
const HEADER_OFFSET_KVD_BYTE_LENGTH = 60;
const HEADER_OFFSET_SGD_BYTE_LENGTH = 72;

export interface Ktx2MipLevelRange {
  readonly levelIndex: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly byteOffset: number;
  readonly byteLength: number;
  readonly uncompressedByteLength: number;
}

export interface Ktx2MipTailLayout {
  readonly fullWidthPx: number;
  readonly fullHeightPx: number;
  readonly pixelDepth: number;
  readonly layerCount: number;
  readonly totalLevelCount: number;
  readonly startLevelIndex: number;
  readonly keptLevelCount: number;
  readonly previewWidthPx: number;
  readonly previewHeightPx: number;
  readonly previewDepthPx: number;
  readonly dfdByteOffset: number;
  readonly dfdByteLength: number;
  readonly kvdByteOffset: number;
  readonly kvdByteLength: number;
  readonly requiredPrefixByteLength: number;
  readonly fullFileByteLength: number;
  readonly keptLevels: readonly Ktx2MipLevelRange[];
}

export type Ktx2MipTailInspection =
  | {
      readonly status: 'need_more_bytes';
      readonly minimumHeaderBytes: number;
    }
  | {
      readonly status: 'unsupported';
      readonly reason: string;
    }
  | {
      readonly status: 'ready';
      readonly layout: Ktx2MipTailLayout;
    };

function hasValidKtx2Identifier(bytes: Uint8Array): boolean {
  if (bytes.byteLength < KTX2_IDENTIFIER_BYTES.byteLength) {
    return false;
  }
  for (let i = 0; i < KTX2_IDENTIFIER_BYTES.byteLength; i++) {
    if (bytes[i] !== KTX2_IDENTIFIER_BYTES[i]) {
      return false;
    }
  }
  return true;
}

function readUint64SafeNumber(view: DataView, byteOffset: number): number | null {
  const value = view.getBigUint64(byteOffset, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    return null;
  }
  return Number(value);
}

export function inspectKtx2MipTailPrefix(
  receivedBytes: Uint8Array,
  targetPreviewMaxDimensionPx = DEFAULT_TERRAIN_PREVIEW_MAX_DIMENSION_PX,
): Ktx2MipTailInspection {
  if (receivedBytes.byteLength < KTX2_HEADER_BYTE_LENGTH) {
    return {
      status: 'need_more_bytes',
      minimumHeaderBytes: KTX2_HEADER_BYTE_LENGTH,
    };
  }

  if (!hasValidKtx2Identifier(receivedBytes)) {
    return {
      status: 'unsupported',
      reason: 'invalid_ktx2_identifier',
    };
  }

  const view = new DataView(
    receivedBytes.buffer,
    receivedBytes.byteOffset,
    receivedBytes.byteLength,
  );
  const fullWidthPx = view.getUint32(HEADER_OFFSET_PIXEL_WIDTH, true);
  const fullHeightPx = Math.max(1, view.getUint32(HEADER_OFFSET_PIXEL_HEIGHT, true));
  const pixelDepth = view.getUint32(HEADER_OFFSET_PIXEL_DEPTH, true);
  const layerCount = view.getUint32(HEADER_OFFSET_LAYER_COUNT, true);
  const totalLevelCount = view.getUint32(HEADER_OFFSET_LEVEL_COUNT, true);

  if (fullWidthPx === 0 || totalLevelCount <= 1) {
    return {
      status: 'unsupported',
      reason: 'single_level_or_empty_dimensions',
    };
  }

  const sgdByteLength = readUint64SafeNumber(view, HEADER_OFFSET_SGD_BYTE_LENGTH);
  if (sgdByteLength === null || sgdByteLength > 0) {
    return {
      status: 'unsupported',
      reason: 'global_supercompression_dictionary_present',
    };
  }

  const fullDimensionMax = Math.max(fullWidthPx, fullHeightPx, pixelDepth);
  if (fullDimensionMax <= targetPreviewMaxDimensionPx) {
    return {
      status: 'unsupported',
      reason: 'already_within_preview_dimension',
    };
  }

  const headerAndIndexBytes =
    KTX2_HEADER_BYTE_LENGTH + totalLevelCount * KTX2_LEVEL_INDEX_ENTRY_BYTE_LENGTH;
  if (receivedBytes.byteLength < headerAndIndexBytes) {
    return {
      status: 'need_more_bytes',
      minimumHeaderBytes: headerAndIndexBytes,
    };
  }

  const dfdByteOffset = view.getUint32(HEADER_OFFSET_DFD_BYTE_OFFSET, true);
  const dfdByteLength = view.getUint32(HEADER_OFFSET_DFD_BYTE_LENGTH, true);
  const kvdByteOffset = view.getUint32(HEADER_OFFSET_KVD_BYTE_OFFSET, true);
  const kvdByteLength = view.getUint32(HEADER_OFFSET_KVD_BYTE_LENGTH, true);

  const allLevels: Ktx2MipLevelRange[] = [];
  let fullFileByteLength = Math.max(
    headerAndIndexBytes,
    dfdByteOffset + dfdByteLength,
    kvdByteOffset + kvdByteLength,
  );

  for (let levelIndex = 0; levelIndex < totalLevelCount; levelIndex++) {
    const entryOffset = KTX2_HEADER_BYTE_LENGTH + levelIndex * KTX2_LEVEL_INDEX_ENTRY_BYTE_LENGTH;
    const byteOffset = readUint64SafeNumber(view, entryOffset);
    const byteLength = readUint64SafeNumber(view, entryOffset + 8);
    const uncompressedByteLength = readUint64SafeNumber(view, entryOffset + 16);
    if (byteOffset === null || byteLength === null || uncompressedByteLength === null) {
      return {
        status: 'unsupported',
        reason: 'level_offset_exceeds_safe_integer',
      };
    }
    const widthPx = Math.max(1, fullWidthPx >>> levelIndex);
    const heightPx = Math.max(1, fullHeightPx >>> levelIndex);
    allLevels.push({
      levelIndex,
      widthPx,
      heightPx,
      byteOffset,
      byteLength,
      uncompressedByteLength,
    });
    fullFileByteLength = Math.max(fullFileByteLength, byteOffset + byteLength);
  }

  let startLevelIndex = -1;
  for (let levelIndex = 0; levelIndex < totalLevelCount; levelIndex++) {
    const levelWidth = Math.max(1, fullWidthPx >>> levelIndex);
    const levelHeight = Math.max(1, fullHeightPx >>> levelIndex);
    const levelDepth = pixelDepth > 0 ? Math.max(1, pixelDepth >>> levelIndex) : 0;
    if (Math.max(levelWidth, levelHeight, levelDepth) <= targetPreviewMaxDimensionPx) {
      startLevelIndex = levelIndex;
      break;
    }
  }

  if (startLevelIndex <= 0) {
    return {
      status: 'unsupported',
      reason: 'no_smaller_mip_level_matches_target',
    };
  }

  const keptLevels = allLevels.slice(startLevelIndex);
  let requiredPrefixByteLength = Math.max(
    headerAndIndexBytes,
    dfdByteOffset + dfdByteLength,
    kvdByteOffset + kvdByteLength,
  );
  for (const level of keptLevels) {
    if (level.byteOffset < headerAndIndexBytes) {
      return {
        status: 'unsupported',
        reason: 'invalid_level_data_offset',
      };
    }
    requiredPrefixByteLength = Math.max(
      requiredPrefixByteLength,
      level.byteOffset + level.byteLength,
    );
  }

  for (let excludedIndex = 0; excludedIndex < startLevelIndex; excludedIndex++) {
    const excluded = allLevels[excludedIndex];
    if (!excluded || excluded.byteOffset < requiredPrefixByteLength) {
      return {
        status: 'unsupported',
        reason: 'largest_mips_stored_before_mip_tail',
      };
    }
  }

  return {
    status: 'ready',
    layout: {
      fullWidthPx,
      fullHeightPx,
      pixelDepth,
      layerCount,
      totalLevelCount,
      startLevelIndex,
      keptLevelCount: keptLevels.length,
      previewWidthPx: Math.max(1, fullWidthPx >>> startLevelIndex),
      previewHeightPx: Math.max(1, fullHeightPx >>> startLevelIndex),
      previewDepthPx: pixelDepth > 0 ? Math.max(1, pixelDepth >>> startLevelIndex) : 0,
      dfdByteOffset,
      dfdByteLength,
      kvdByteOffset,
      kvdByteLength,
      requiredPrefixByteLength,
      fullFileByteLength,
      keptLevels,
    },
  };
}

export function repackKtx2MipTailPreviewBuffer(
  receivedPrefixBytes: Uint8Array,
  layout: Ktx2MipTailLayout,
): ArrayBuffer {
  if (receivedPrefixBytes.byteLength < layout.requiredPrefixByteLength) {
    throw new Error(
      `Insufficient KTX2 prefix bytes: got ${receivedPrefixBytes.byteLength}, need ${layout.requiredPrefixByteLength}`,
    );
  }

  const removedIndexByteLength = layout.startLevelIndex * KTX2_LEVEL_INDEX_ENTRY_BYTE_LENGTH;
  const outputByteLength = layout.requiredPrefixByteLength - removedIndexByteLength;
  const outputBuffer = new ArrayBuffer(outputByteLength);
  const outputBytes = new Uint8Array(outputBuffer);
  const outputView = new DataView(outputBuffer);

  outputBytes.set(receivedPrefixBytes.subarray(0, KTX2_HEADER_BYTE_LENGTH), 0);
  outputView.setUint32(HEADER_OFFSET_PIXEL_WIDTH, layout.previewWidthPx, true);
  outputView.setUint32(HEADER_OFFSET_PIXEL_HEIGHT, layout.previewHeightPx, true);
  if (layout.pixelDepth > 0) {
    outputView.setUint32(HEADER_OFFSET_PIXEL_DEPTH, layout.previewDepthPx, true);
  }
  outputView.setUint32(HEADER_OFFSET_LEVEL_COUNT, layout.keptLevelCount, true);
  outputView.setUint32(
    HEADER_OFFSET_DFD_BYTE_OFFSET,
    layout.dfdByteOffset - removedIndexByteLength,
    true,
  );
  if (layout.kvdByteOffset > 0 && layout.kvdByteLength > 0) {
    outputView.setUint32(
      HEADER_OFFSET_KVD_BYTE_OFFSET,
      layout.kvdByteOffset - removedIndexByteLength,
      true,
    );
  }

  for (let i = 0; i < layout.keptLevels.length; i++) {
    const level = layout.keptLevels[i];
    if (!level) {
      throw new Error(`Missing kept KTX2 mip level at index ${i}`);
    }
    const dstEntryOffset = KTX2_HEADER_BYTE_LENGTH + i * KTX2_LEVEL_INDEX_ENTRY_BYTE_LENGTH;
    outputView.setBigUint64(
      dstEntryOffset,
      BigInt(level.byteOffset - removedIndexByteLength),
      true,
    );
    outputView.setBigUint64(dstEntryOffset + 8, BigInt(level.byteLength), true);
    outputView.setBigUint64(dstEntryOffset + 16, BigInt(level.uncompressedByteLength), true);
  }

  const originalPostIndexOffset =
    KTX2_HEADER_BYTE_LENGTH + layout.totalLevelCount * KTX2_LEVEL_INDEX_ENTRY_BYTE_LENGTH;
  const repackedPostIndexOffset =
    KTX2_HEADER_BYTE_LENGTH + layout.keptLevelCount * KTX2_LEVEL_INDEX_ENTRY_BYTE_LENGTH;
  outputBytes.set(
    receivedPrefixBytes.subarray(originalPostIndexOffset, layout.requiredPrefixByteLength),
    repackedPostIndexOffset,
  );

  return outputBuffer;
}

export class GrowableByteAccumulator {
  private buffer: Uint8Array;
  private length = 0;

  constructor(initialCapacityBytes = 65_536) {
    this.buffer = new Uint8Array(Math.max(1024, initialCapacityBytes));
  }

  get byteLength(): number {
    return this.length;
  }

  append(chunk: Uint8Array): void {
    if (chunk.byteLength === 0) return;
    const required = this.length + chunk.byteLength;
    if (required > this.buffer.byteLength) {
      let nextCapacity = Math.max(this.buffer.byteLength * 2, required);
      if (nextCapacity < required) nextCapacity = required;
      const grown = new Uint8Array(nextCapacity);
      grown.set(this.buffer.subarray(0, this.length), 0);
      this.buffer = grown;
    }
    this.buffer.set(chunk, this.length);
    this.length = required;
  }

  view(): Uint8Array {
    return this.buffer.subarray(0, this.length);
  }

  toTightArrayBuffer(): ArrayBuffer {
    if (this.length === this.buffer.byteLength && this.buffer.byteOffset === 0) {
      return this.buffer.buffer as ArrayBuffer;
    }
    return this.buffer.slice(0, this.length).buffer;
  }
}
