import {
  Data3DTexture,
  LinearFilter,
  LoadingManager,
  NoColorSpace,
  RepeatWrapping,
  RGBAFormat,
  SRGBColorSpace,
  type Texture,
  TextureLoader,
  UnsignedByteType,
  type ColorSpace,
  type CompressedTexture,
  type Object3D,
  type WebGPURenderer,
} from 'three/webgpu';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';

export interface GltfLoadedAsset {
  readonly scene: Object3D;
  readonly scenes?: readonly Object3D[] | undefined;
  readonly animations: readonly GLTF['animations'][number][];
}

export interface GltfAssetLoader {
  loadGltf(url: string): Promise<GltfLoadedAsset>;
}

export interface AssetLoadProgress {
  loadedBytes: number;
  knownTotalBytes: number;
  itemsStarted: number;
  itemsCompleted: number;
  activeUrl: string | null;
}

export type CloudAtlasSource =
  | HTMLImageElement
  | HTMLCanvasElement
  | ImageBitmap
  | { width: number; height: number; data: Uint8Array | Uint8ClampedArray };

export interface CloudAtlasDescriptor {
  gridCols: number;
  gridRows: number;
  tileSize: number;
  padPx: number;
}

export const CLOUD_SHAPE_ATLAS_SPEC: CloudAtlasDescriptor = {
  gridCols: 16,
  gridRows: 8,
  tileSize: 128,
  padPx: 1,
};

export const CLOUD_DETAIL_ATLAS_SPEC: CloudAtlasDescriptor = {
  gridCols: 8,
  gridRows: 8,
  tileSize: 64,
  padPx: 1,
};

export function unpackCloudAtlasRGBA8(
  pixels: Uint8Array | Uint8ClampedArray,
  imgWidth: number,
  imgHeight: number,
  gridCols: number,
  gridRows: number,
  tileSize: number,
  padPx: number,
): { data: Uint8Array; width: number; height: number; depth: number } {
  const paddedTile = tileSize + padPx * 2;
  const expectedWidth = gridCols * paddedTile;
  const expectedHeight = gridRows * paddedTile;
  if (imgWidth !== expectedWidth || imgHeight !== expectedHeight) {
    throw new Error(
      `Cloud atlas dimension mismatch: got ${imgWidth}x${imgHeight}, expected ${expectedWidth}x${expectedHeight}`,
    );
  }
  const expectedBytes = imgWidth * imgHeight * 4;
  if (pixels.length < expectedBytes) {
    throw new Error(`Cloud atlas pixel buffer too small: ${pixels.length} < ${expectedBytes}`);
  }

  const depth = gridCols * gridRows;
  const volume = new Uint8Array(tileSize * tileSize * depth * 4);

  for (let row = 0; row < gridRows; row++) {
    for (let col = 0; col < gridCols; col++) {
      const sliceZ = row * gridCols + col;
      const tileOriginX = col * paddedTile + padPx;
      const tileOriginY = row * paddedTile + padPx;

      for (let y = 0; y < tileSize; y++) {
        const srcRowOffset = ((tileOriginY + y) * imgWidth + tileOriginX) * 4;
        const dstRowOffset = (sliceZ * tileSize + y) * tileSize * 4;
        volume.set(pixels.subarray(srcRowOffset, srcRowOffset + tileSize * 4), dstRowOffset);
      }
    }
  }

  return { data: volume, width: tileSize, height: tileSize, depth };
}

function releaseCanvasBackingStore(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

function extractRGBA8Pixels(source: CloudAtlasSource): {
  pixels: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
} {
  if ('data' in source && source.data) {
    return { pixels: source.data, width: source.width, height: source.height };
  }
  if (typeof document === 'undefined') {
    throw new Error('Cannot extract image pixels without a DOM canvas outside pixel-buffer mode');
  }
  const width = source.width;
  const height = source.height;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to create 2D context for cloud atlas unpacking');
  }
  try {
    ctx.drawImage(source as CanvasImageSource, 0, 0);
    const imageData = ctx.getImageData(0, 0, width, height);
    return { pixels: imageData.data, width, height };
  } finally {
    releaseCanvasBackingStore(canvas);
  }
}

export function unpackCloudAtlas3D(
  image: CloudAtlasSource,
  gridCols: number,
  gridRows: number,
  tileSize: number,
  padPx: number,
): Data3DTexture {
  const { pixels, width, height } = extractRGBA8Pixels(image);
  const volume = unpackCloudAtlasRGBA8(pixels, width, height, gridCols, gridRows, tileSize, padPx);
  const tex = new Data3DTexture(volume.data, volume.width, volume.height, volume.depth);
  tex.format = RGBAFormat;
  tex.type = UnsignedByteType;
  tex.colorSpace = NoColorSpace;
  tex.wrapS = RepeatWrapping;
  tex.wrapT = RepeatWrapping;
  tex.wrapR = RepeatWrapping;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.generateMipmaps = false;
  tex.flipY = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

function disposeObjectSubtree(root: Object3D): void {
  root.traverse((obj) => {
    const meshLike = obj as {
      geometry?: { dispose: () => void };
      material?: { dispose: () => void } | Array<{ dispose: () => void }>;
    };
    meshLike.geometry?.dispose();
    if (Array.isArray(meshLike.material)) {
      for (const mat of meshLike.material) mat.dispose();
    } else {
      meshLike.material?.dispose();
    }
  });
}

export class AssetRegistry implements GltfAssetLoader {
  private readonly loadingManager: LoadingManager;
  private readonly ktx2Loader: KTX2Loader;
  private readonly gltfLoader: GLTFLoader;
  private readonly textureLoader: TextureLoader;

  private readonly gltfCache = new Map<string, Promise<GLTF>>();
  private readonly ktx2Cache = new Map<string, Promise<CompressedTexture>>();
  private readonly textureCache = new Map<string, Promise<Texture>>();
  private readonly data3dCache = new Map<string, Promise<Data3DTexture>>();

  private readonly resolvedGltfs = new Set<GLTF>();
  private readonly resolvedTextures = new Set<Texture>();
  private readonly urlByteMap = new Map<string, { loaded: number; total: number }>();
  private readonly progressListeners = new Set<(snap: AssetLoadProgress) => void>();
  private loadedBytes = 0;
  private knownTotalBytes = 0;
  private itemsStarted = 0;
  private itemsCompleted = 0;
  private activeUrl: string | null = null;
  private disposed = false;

  constructor(renderer: WebGPURenderer, transcoderPath = '/basis/') {
    if (!renderer.initialized) {
      throw new Error('AssetRegistry must be constructed after await renderer.init()');
    }
    this.loadingManager = new LoadingManager();
    this.loadingManager.onStart = (url, loaded, total) => {
      this.activeUrl = url;
      this.itemsStarted = Math.max(this.itemsStarted, total);
      this.itemsCompleted = Math.max(this.itemsCompleted, loaded);
      this.emitProgress();
    };
    this.loadingManager.onProgress = (url, loaded, total) => {
      this.activeUrl = url;
      this.itemsStarted = Math.max(this.itemsStarted, total);
      this.itemsCompleted = Math.max(this.itemsCompleted, loaded);
      this.emitProgress();
    };

    this.ktx2Loader = new KTX2Loader(this.loadingManager);
    this.ktx2Loader.setTranscoderPath(transcoderPath).detectSupport(renderer);

    this.gltfLoader = new GLTFLoader(this.loadingManager);
    this.gltfLoader.setKTX2Loader(this.ktx2Loader);

    this.textureLoader = new TextureLoader(this.loadingManager);
  }

  getProgress(): AssetLoadProgress {
    return {
      loadedBytes: this.loadedBytes,
      knownTotalBytes: this.knownTotalBytes,
      itemsStarted: this.itemsStarted,
      itemsCompleted: this.itemsCompleted,
      activeUrl: this.activeUrl,
    };
  }

  subscribeProgress(listener: (snap: AssetLoadProgress) => void): () => void {
    this.progressListeners.add(listener);
    listener(this.getProgress());
    return () => {
      this.progressListeners.delete(listener);
    };
  }

  loadGltf(url: string): Promise<GLTF> {
    this.assertNotDisposed();
    const existing = this.gltfCache.get(url);
    if (existing) return existing;

    const promise = this.gltfLoader
      .loadAsync(url, (ev) =>
        this.recordUrlBytes(url, ev.loaded, ev.lengthComputable ? ev.total : 0),
      )
      .then((gltf) => {
        this.resolvedGltfs.add(gltf);
        return gltf;
      });
    this.gltfCache.set(url, promise);
    return promise;
  }

  loadKtx2(url: string, colorSpace: ColorSpace = SRGBColorSpace): Promise<CompressedTexture> {
    this.assertNotDisposed();
    const key = `${url}::${colorSpace}`;
    const existing = this.ktx2Cache.get(key);
    if (existing) return existing;

    const promise = this.ktx2Loader
      .loadAsync(url, (ev) =>
        this.recordUrlBytes(url, ev.loaded, ev.lengthComputable ? ev.total : 0),
      )
      .then((tex) => {
        tex.colorSpace = colorSpace;
        tex.needsUpdate = true;
        this.resolvedTextures.add(tex);
        return tex;
      });
    this.ktx2Cache.set(key, promise);
    return promise;
  }

  loadTexture(url: string, colorSpace: ColorSpace = SRGBColorSpace): Promise<Texture> {
    this.assertNotDisposed();
    const key = `${url}::${colorSpace}`;
    const existing = this.textureCache.get(key);
    if (existing) return existing;

    const promise = this.textureLoader.loadAsync(url).then((tex) => {
      tex.colorSpace = colorSpace;
      tex.needsUpdate = true;
      this.resolvedTextures.add(tex);
      return tex;
    });
    this.textureCache.set(key, promise);
    return promise;
  }

  loadCloudData3D(
    url: string,
    gridCols: number,
    gridRows: number,
    tileSize: number,
    padPx: number,
  ): Promise<Data3DTexture> {
    this.assertNotDisposed();
    const key = `${url}::${gridCols}x${gridRows}@${tileSize}+${padPx}`;
    const existing = this.data3dCache.get(key);
    if (existing) return existing;

    this.itemsStarted += 1;
    this.activeUrl = url;
    this.emitProgress();

    const promise = (async () => {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Failed to fetch cloud atlas "${url}": HTTP ${response.status}`);
      }
      const blob = await this.readResponseBlobWithProgress(url, response);
      const bitmap = await createImageBitmap(blob);
      try {
        const tex3d = unpackCloudAtlas3D(bitmap, gridCols, gridRows, tileSize, padPx);
        this.resolvedTextures.add(tex3d);
        this.itemsCompleted += 1;
        this.emitProgress();
        return tex3d;
      } finally {
        bitmap.close();
      }
    })();

    this.data3dCache.set(key, promise);
    return promise;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const gltf of this.resolvedGltfs) {
      disposeObjectSubtree(gltf.scene);
    }
    this.resolvedGltfs.clear();

    for (const tex of this.resolvedTextures) {
      tex.dispose();
    }
    this.resolvedTextures.clear();

    this.gltfCache.clear();
    this.ktx2Cache.clear();
    this.textureCache.clear();
    this.data3dCache.clear();
    this.urlByteMap.clear();
    this.progressListeners.clear();
    this.ktx2Loader.dispose();
  }

  private recordUrlBytes(url: string, loaded: number, total: number): void {
    if (!Number.isFinite(loaded) || loaded < 0) return;
    const prev = this.urlByteMap.get(url) ?? { loaded: 0, total: 0 };
    const nextLoaded = Math.max(prev.loaded, loaded);
    const nextTotal = Math.max(prev.total, total, nextLoaded);
    this.loadedBytes += nextLoaded - prev.loaded;
    this.knownTotalBytes += nextTotal - prev.total;
    this.urlByteMap.set(url, { loaded: nextLoaded, total: nextTotal });
    this.activeUrl = url;
    this.emitProgress();
  }

  private async readResponseBlobWithProgress(url: string, response: Response): Promise<Blob> {
    const total = Number(response.headers.get('content-length') ?? 0) || 0;
    const reader = response.body?.getReader?.();
    if (!reader) {
      const blob = await response.blob();
      this.recordUrlBytes(url, blob.size, Math.max(total, blob.size));
      return blob;
    }
    const parts: BlobPart[] = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        parts.push(new Uint8Array(value));
        received += value.byteLength;
        this.recordUrlBytes(url, received, total);
      }
    }
    this.recordUrlBytes(url, received, Math.max(total, received));
    return new Blob(parts, { type: response.headers.get('content-type') ?? 'image/png' });
  }

  private emitProgress(): void {
    if (this.progressListeners.size === 0) return;
    const snap = this.getProgress();
    for (const listener of this.progressListeners) listener(snap);
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new Error('AssetRegistry has been disposed');
    }
  }
}
