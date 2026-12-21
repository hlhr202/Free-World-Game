import {
  LoadingManager,
  SRGBColorSpace,
  type Texture,
  TextureLoader,
  type ColorSpace,
  type CompressedTexture,
  type Object3D,
  type WebGPURenderer,
} from 'three/webgpu';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import {
  DEFAULT_TERRAIN_PREVIEW_MAX_DIMENSION_PX,
  GrowableByteAccumulator,
  inspectKtx2MipTailPrefix,
  repackKtx2MipTailPreviewBuffer,
} from './ktx2-progressive-stream';

export interface ProgressiveKtx2LoadOptions {
  readonly colorSpace?: ColorSpace | undefined;
  readonly previewMaxDimensionPx?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface ProgressiveKtx2StreamResult {
  readonly initialTexturePromise: Promise<CompressedTexture>;
  readonly highResolutionUpgradePromise: Promise<CompressedTexture | null>;
}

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

  loadProgressiveKtx2(
    url: string,
    options?: ProgressiveKtx2LoadOptions,
  ): ProgressiveKtx2StreamResult {
    this.assertNotDisposed();
    const colorSpace = options?.colorSpace ?? SRGBColorSpace;
    const previewMaxDimensionPx =
      options?.previewMaxDimensionPx ?? DEFAULT_TERRAIN_PREVIEW_MAX_DIMENSION_PX;
    const signal = options?.signal;
    const cacheKey = `${url}::${colorSpace}`;
    const cachedFull = this.ktx2Cache.get(cacheKey);
    if (cachedFull) {
      return {
        initialTexturePromise: cachedFull,
        highResolutionUpgradePromise: Promise.resolve(null),
      };
    }

    this.itemsStarted += 1;
    this.activeUrl = url;
    this.emitProgress();

    let resolveInitial: ((texture: CompressedTexture) => void) | null = null;
    let rejectInitial: ((reason: unknown) => void) | null = null;
    let initialSettled = false;

    const initialTexturePromise = new Promise<CompressedTexture>((resolve, reject) => {
      resolveInitial = (texture) => {
        if (initialSettled) return;
        initialSettled = true;
        resolve(texture);
      };
      rejectInitial = (reason) => {
        if (initialSettled) return;
        initialSettled = true;
        reject(reason);
      };
    });

    const settleInitialSuccess = (texture: CompressedTexture): void => {
      resolveInitial?.(texture);
    };
    const settleInitialFailure = (reason: unknown): void => {
      rejectInitial?.(reason);
    };

    const highResolutionUpgradePromise = (async (): Promise<CompressedTexture | null> => {
      let previewDispatchStarted = false;
      try {
        const response = await fetch(url, signal ? { signal } : undefined);
        if (!response.ok) {
          throw new Error(`Failed to fetch KTX2 "${url}": HTTP ${response.status}`);
        }

        const contentLengthHeader = Number(response.headers.get('content-length') ?? 0) || 0;
        const reader = response.body?.getReader?.();
        if (!reader) {
          const fullBuffer = await response.arrayBuffer();
          this.recordUrlBytes(url, fullBuffer.byteLength, fullBuffer.byteLength);
          const fullTexture = await this.parseKtx2ArrayBuffer(fullBuffer, colorSpace);
          this.itemsCompleted += 1;
          this.emitProgress();
          settleInitialSuccess(fullTexture);
          return null;
        }

        const accumulator = new GrowableByteAccumulator(
          contentLengthHeader > 0 ? contentLengthHeader : 1_048_576,
        );
        let inspectionResolved = false;
        let previewByteBudget = contentLengthHeader;

        for (;;) {
          if (this.disposed || signal?.aborted) {
            await reader.cancel();
            throw new DOMException('Progressive KTX2 stream aborted', 'AbortError');
          }
          const { done, value } = await reader.read();
          if (value && value.byteLength > 0) {
            accumulator.append(value);
          }

          if (!inspectionResolved) {
            const inspection = inspectKtx2MipTailPrefix(accumulator.view(), previewMaxDimensionPx);
            if (inspection.status === 'ready') {
              inspectionResolved = true;
              previewByteBudget = inspection.layout.requiredPrefixByteLength;
              if (!done && accumulator.byteLength >= inspection.layout.requiredPrefixByteLength) {
                previewDispatchStarted = true;
                this.recordUrlBytes(url, previewByteBudget, previewByteBudget);
                const previewBuffer = repackKtx2MipTailPreviewBuffer(
                  accumulator.view(),
                  inspection.layout,
                );
                void this.parseKtx2ArrayBuffer(previewBuffer, colorSpace)
                  .then((previewTex) => {
                    this.itemsCompleted += 1;
                    this.emitProgress();
                    settleInitialSuccess(previewTex);
                  })
                  .catch(settleInitialFailure);
              }
            } else if (inspection.status === 'unsupported') {
              inspectionResolved = true;
            } else if (done) {
              inspectionResolved = true;
            }
          } else if (
            !previewDispatchStarted &&
            !done &&
            previewByteBudget > 0 &&
            accumulator.byteLength >= previewByteBudget
          ) {
            const inspection = inspectKtx2MipTailPrefix(accumulator.view(), previewMaxDimensionPx);
            if (inspection.status === 'ready') {
              previewDispatchStarted = true;
              this.recordUrlBytes(url, previewByteBudget, previewByteBudget);
              const previewBuffer = repackKtx2MipTailPreviewBuffer(
                accumulator.view(),
                inspection.layout,
              );
              void this.parseKtx2ArrayBuffer(previewBuffer, colorSpace)
                .then((previewTex) => {
                  this.itemsCompleted += 1;
                  this.emitProgress();
                  settleInitialSuccess(previewTex);
                })
                .catch(settleInitialFailure);
            }
          }

          if (!previewDispatchStarted) {
            const trackedTotal =
              previewByteBudget > 0 ? previewByteBudget : Math.max(contentLengthHeader, 0);
            const trackedLoaded =
              previewByteBudget > 0
                ? Math.min(accumulator.byteLength, previewByteBudget)
                : accumulator.byteLength;
            this.recordUrlBytes(url, trackedLoaded, trackedTotal);
          }

          if (done) {
            break;
          }
        }

        const fullBuffer = accumulator.toTightArrayBuffer();
        if (!previewDispatchStarted) {
          this.recordUrlBytes(
            url,
            fullBuffer.byteLength,
            Math.max(previewByteBudget, fullBuffer.byteLength),
          );
          const fullTexture = await this.parseKtx2ArrayBuffer(fullBuffer, colorSpace);
          this.ktx2Cache.set(cacheKey, Promise.resolve(fullTexture));
          this.itemsCompleted += 1;
          this.emitProgress();
          settleInitialSuccess(fullTexture);
          return null;
        }

        if (this.disposed || signal?.aborted) {
          return null;
        }
        const upgradedTexture = await this.parseKtx2ArrayBuffer(fullBuffer, colorSpace);
        if (!this.disposed) {
          this.ktx2Cache.set(cacheKey, Promise.resolve(upgradedTexture));
        }
        return upgradedTexture;
      } catch (err) {
        if (!previewDispatchStarted) {
          settleInitialFailure(err);
          throw err;
        }
        if (err instanceof DOMException && err.name === 'AbortError') {
          return null;
        }
        if (this.disposed || signal?.aborted) {
          return null;
        }
        throw err;
      }
    })();

    return {
      initialTexturePromise,
      highResolutionUpgradePromise,
    };
  }

  releaseTexture(texture: Texture): void {
    this.resolvedTextures.delete(texture);
    texture.dispose();
  }

  private parseKtx2ArrayBuffer(
    buffer: ArrayBuffer,
    colorSpace: ColorSpace,
  ): Promise<CompressedTexture> {
    return new Promise<CompressedTexture>((resolve, reject) => {
      if (this.disposed) {
        reject(new Error('AssetRegistry has been disposed'));
        return;
      }
      this.ktx2Loader.parse(
        buffer,
        (tex) => {
          if (this.disposed) {
            tex.dispose();
            reject(new Error('AssetRegistry has been disposed'));
            return;
          }
          tex.colorSpace = colorSpace;
          tex.needsUpdate = true;
          this.resolvedTextures.add(tex);
          resolve(tex);
        },
        (err) => {
          reject(err instanceof Error ? err : new Error(String(err)));
        },
      );
    });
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
