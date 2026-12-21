import fsp from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vite-plus/test';
import {
  createDebugState,
  handleAuthoringEndpoint,
  type HttpResponseWriter,
} from '../../../../vite-plugins/debug-endpoints';
import type { LevelInstance } from '../schemas';
import { createDocumentStore } from './document-store';

function requireFirstInstance(instances: readonly LevelInstance[]): LevelInstance {
  const first = instances[0];
  if (!first) {
    throw new Error('Expected level document to contain at least one instance');
  }
  return first;
}

async function invokeAuthoring(
  method: string,
  url: string,
  webRoot: string,
  authoredDir: string,
  bodyStr?: string,
): Promise<{ handled: boolean; status: number; body: string }> {
  const request = Readable.from(
    bodyStr !== undefined ? [Buffer.from(bodyStr)] : [],
  ) as IncomingMessage;
  request.method = method;
  request.url = url;
  request.headers = { 'content-type': 'application/json' };
  let status = 200;
  let body = '';
  const response: HttpResponseWriter = {
    statusCode: 200,
    setHeader() {
      return this;
    },
    writeHead(statusCode: number) {
      status = statusCode;
      return this;
    },
    end(chunk?: string | Uint8Array) {
      if (chunk !== undefined) {
        body += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      }
      return this;
    },
  };

  const handled = await handleAuthoringEndpoint(
    request,
    response,
    webRoot,
    authoredDir,
    createDebugState('dev'),
  );
  return { handled, status, body };
}

describe('DocumentStore F5 isolation & authoring security challenger probes', () => {
  it('isolates concurrent Draft + SessionOverride mutations across F5 Edit<->Play', () => {
    const store = createDocumentStore();
    store.getState().updateDraft(
      'level',
      (draft) => {
        requireFirstInstance(draft.instances).transform.translation[0] = 10;
      },
      'move 10',
    );
    store.getState().setSessionOverride('environment', { clouds: { fair: { coverage: 0.5 } } });
    const prePlayDraft = store.getState().domains.level.draftSource;

    store.getState().enterPlaySnapshot();
    store.getState().updateDraft(
      'level',
      (draft) => {
        requireFirstInstance(draft.instances).transform.translation[0] = 99;
      },
      'play move',
    );
    store.getState().setSessionOverride('environment', { clouds: { fair: { density: 0.99 } } });
    store.getState().setSessionOverride('gameplay', {
      profiles: { default: { locomotion: { speed: 12 } } },
    });
    store.getState().exitPlaySnapshot();

    expect(store.getState().domains.level.draftSource).toBe(prePlayDraft);
    expect(store.getState().getEffectiveState('environment').clouds.fair.coverage).toBe(0.5);
    expect(store.getState().getEffectiveState('environment').clouds.fair.density).toBe(0.62);
    expect(store.getState().domains.gameplay.sessionOverride).toBeNull();
    expect(store.getState().undoStack).toHaveLength(1);
    expect(store.getState().redoStack).toHaveLength(0);
  });

  it('REPRO: must not allow undo()/redo() during F5 playSnapshot to corrupt Edit undoStack', () => {
    const store = createDocumentStore();
    store.getState().updateDraft(
      'level',
      (draft) => {
        requireFirstInstance(draft.instances).transform.translation[0] = 10;
      },
      'move 10',
    );
    store.getState().updateDraft(
      'level',
      (draft) => {
        requireFirstInstance(draft.instances).transform.translation[0] = 20;
      },
      'move 20',
    );
    store.getState().enterPlaySnapshot();
    expect(store.getState().undo()).toBe(false);
    expect(store.getState().redo()).toBe(false);
    store.getState().exitPlaySnapshot();

    expect(store.getState().undoStack).toHaveLength(2);
    expect(store.getState().redoStack).toHaveLength(0);
    expect(store.getState().undo()).toBe(true);
    expect(
      requireFirstInstance(store.getState().domains.level.draftSource.instances).transform
        .translation[0],
    ).toBe(10);
  });

  it('rejects path traversal, %2e%2e, null bytes, and unknown domains on /__authoring/save & /load', async () => {
    const tempDirectory = await fsp.mkdtemp(path.join(os.tmpdir(), 'authoring-sec-'));
    try {
      const invalidDomains: unknown[] = [
        '../evil',
        '..\\evil',
        '%2e%2e/evil',
        '%2e%2e%2fevil',
        'level\0.json',
        'level%00',
        '../../etc/passwd',
        'unknown_domain',
        '__proto__',
        'constructor',
        '',
        123,
        ['level'],
      ];
      for (const domain of invalidDomains) {
        const result = await invokeAuthoring(
          'POST',
          '/__authoring/save',
          tempDirectory,
          tempDirectory,
          JSON.stringify({ domain, data: { ok: true } }),
        );
        expect(result.handled).toBe(true);
        expect([400, 403]).toContain(result.status);
      }

      for (const url of [
        '/__authoring/load/../package',
        '/__authoring/load/%2e%2e%2fpackage',
        '/__authoring/load/level%00',
        '/__authoring/load/%ZZ',
        '/__authoring/load/unknown_domain',
      ]) {
        const result = await invokeAuthoring('GET', url, tempDirectory, tempDirectory);
        expect(result.handled).toBe(true);
        expect([400, 403]).toContain(result.status);
      }

      expect(await fsp.readdir(tempDirectory)).toEqual([]);
    } finally {
      await fsp.rm(tempDirectory, { recursive: true, force: true });
    }
  });
});
