import type { CloudProceduralNoise } from '@free-world/shared';
import {
  generateProceduralCloudNoiseTextures,
  sanitizeCloudProceduralNoise,
  type GeneratedCloudNoiseTextures,
} from './cloud-noise-generator';

export interface CloudNoiseWorkerRequest {
  readonly requestId: number;
  readonly config: CloudProceduralNoise;
}

export interface CloudNoiseWorkerSuccess extends GeneratedCloudNoiseTextures {
  readonly requestId: number;
  readonly ok: true;
}

export interface CloudNoiseWorkerError {
  readonly requestId: number;
  readonly ok: false;
  readonly error: string;
}

export type CloudNoiseWorkerResponse = CloudNoiseWorkerSuccess | CloudNoiseWorkerError;

export interface CloudNoiseWorkerRunOptions {
  readonly forceSync?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
}

function buildCloudNoiseWorkerPayload(req: CloudNoiseWorkerRequest): CloudNoiseWorkerSuccess {
  const generated = generateProceduralCloudNoiseTextures(req.config);
  return {
    requestId: req.requestId,
    ok: true,
    ...generated,
  };
}

function collectCloudNoiseTransferables(payload: CloudNoiseWorkerSuccess): Transferable[] {
  const seen = new Set<ArrayBuffer>();
  const list: Transferable[] = [];
  for (const buf of [
    payload.shape128.buffer,
    payload.detail64.buffer,
    payload.weather512.buffer,
    payload.curl128.buffer,
    payload.blue128.buffer,
  ]) {
    if (buf instanceof ArrayBuffer && !seen.has(buf)) {
      seen.add(buf);
      list.push(buf);
    }
  }
  return list;
}

export class CloudNoiseWorkerClient {
  private worker: Worker | null = null;
  private nextRequestId = 1;
  private readonly pending = new Map<
    number,
    { resolve: (res: CloudNoiseWorkerSuccess) => void; reject: (err: Error) => void }
  >();
  private disposed = false;

  private getWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./cloud-noise.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.addEventListener('message', (event: MessageEvent<CloudNoiseWorkerResponse>) => {
      const msg = event.data;
      if (!msg || typeof msg.requestId !== 'number') return;
      const job = this.pending.get(msg.requestId);
      if (!job) return;
      this.pending.delete(msg.requestId);
      if (msg.ok) {
        job.resolve(msg);
      } else {
        job.reject(new Error(msg.error));
      }
    });
    worker.addEventListener('error', (event) => {
      const err = new Error(event.message || 'CloudNoiseWorker execution error');
      for (const job of this.pending.values()) job.reject(err);
      this.pending.clear();
    });
    this.worker = worker;
    return worker;
  }

  run(
    rawConfig?: Partial<CloudProceduralNoise>,
    options?: CloudNoiseWorkerRunOptions,
  ): Promise<CloudNoiseWorkerSuccess> {
    if (this.disposed) {
      return Promise.reject(new Error('CloudNoiseWorkerClient has been disposed'));
    }
    if (options?.signal?.aborted) {
      return Promise.reject(new Error('Cloud noise worker request aborted'));
    }

    const requestId = this.nextRequestId++;
    const req: CloudNoiseWorkerRequest = {
      requestId,
      config: sanitizeCloudProceduralNoise(rawConfig),
    };

    if (options?.forceSync || typeof Worker === 'undefined') {
      return Promise.resolve().then(() => buildCloudNoiseWorkerPayload(req));
    }

    const worker = this.getWorker();
    return new Promise<CloudNoiseWorkerSuccess>((resolve, reject) => {
      const onAbort = (): void => {
        if (this.pending.delete(requestId)) {
          reject(new Error('Cloud noise worker request aborted'));
        }
      };
      options?.signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(requestId, {
        resolve: (result) => {
          options?.signal?.removeEventListener('abort', onAbort);
          resolve(result);
        },
        reject: (err) => {
          options?.signal?.removeEventListener('abort', onAbort);
          reject(err);
        },
      });
      worker.postMessage(req, []);
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const job of this.pending.values()) {
      job.reject(new Error('CloudNoiseWorkerClient disposed'));
    }
    this.pending.clear();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}

export async function runCloudNoiseWorker(
  config?: Partial<CloudProceduralNoise>,
  options?: CloudNoiseWorkerRunOptions,
): Promise<CloudNoiseWorkerSuccess> {
  if (options?.forceSync || typeof Worker === 'undefined') {
    if (options?.signal?.aborted) {
      throw new Error('Cloud noise worker request aborted');
    }
    return buildCloudNoiseWorkerPayload({
      requestId: 1,
      config: sanitizeCloudProceduralNoise(config),
    });
  }
  const client = new CloudNoiseWorkerClient();
  try {
    return await client.run(config, options);
  } finally {
    client.dispose();
  }
}

function isDedicatedWorkerGlobalScope(
  candidate: typeof globalThis,
): candidate is typeof globalThis & DedicatedWorkerGlobalScope {
  return (
    typeof DedicatedWorkerGlobalScope !== 'undefined' &&
    candidate instanceof DedicatedWorkerGlobalScope
  );
}

if (isDedicatedWorkerGlobalScope(globalThis)) {
  globalThis.addEventListener('message', (event: MessageEvent<CloudNoiseWorkerRequest>) => {
    const req = event.data;
    try {
      const payload = buildCloudNoiseWorkerPayload(req);
      const transferables = collectCloudNoiseTransferables(payload);
      globalThis.postMessage(payload, transferables);
    } catch (err) {
      globalThis.postMessage(
        {
          requestId: req?.requestId ?? 0,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        },
        [],
      );
    }
  });
}
