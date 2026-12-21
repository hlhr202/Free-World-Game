import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it } from 'vite-plus/test';
import {
  createDebugState,
  handleAuthoringEndpoint,
} from '../../../../vite-plugins/debug-endpoints';
import { createDocumentStore } from './document-store';

async function invokeAuthoring(
  method: string,
  url: string,
  webRoot: string,
  authoredDir: string,
  bodyStr?: string,
): Promise<{ handled: boolean; status: number; body: string }> {
  const req = Readable.from(bodyStr !== undefined ? [Buffer.from(bodyStr)] : []) as IncomingMessage;
  req.method = method;
  req.url = url;
  req.headers = { 'content-type': 'application/json' };
  let status = 200;
  let body = '';
  const res = {
    statusCode: 200,
    setHeader() {},
    writeHead(s: number) {
      status = s;
      return this;
    },
    end(chunk?: unknown) {
      if (chunk) body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
      return this;
    },
  } as unknown as ServerResponse;

  const handled = await handleAuthoringEndpoint(
    req,
    res,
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
      (d) => {
        d.instances[0]!.transform.translation[0] = 10;
      },
      'move 10',
    );
    store.getState().setSessionOverride('environment', { clouds: { fair: { coverage: 0.5 } } });
    const prePlayDraft = store.getState().domains.level.draftSource;

    store.getState().enterPlaySnapshot();
    store.getState().updateDraft(
      'level',
      (d) => {
        d.instances[0]!.transform.translation[0] = 99;
      },
      'play move',
    );
    store.getState().setSessionOverride('environment', { clouds: { fair: { density: 0.99 } } });
    store.getState().setSessionOverride('gameplay', {
      profiles: { default: { locomotion: { speed: 12 } } },
    });
    store.getState().exitPlaySnapshot();

    expect(store.getState().domains.level.draftSource).toBe(prePlayDraft);
    expect(store.getState().getEffectiveState('environment').clouds.fair?.coverage).toBe(0.5);
    expect(store.getState().getEffectiveState('environment').clouds.fair?.density).toBe(0.62);
    expect(store.getState().domains.gameplay.sessionOverride).toBeNull();
    expect(store.getState().undoStack).toHaveLength(1);
    expect(store.getState().redoStack).toHaveLength(0);
  });

  it('REPRO: must not allow undo()/redo() during F5 playSnapshot to corrupt Edit undoStack', () => {
    const store = createDocumentStore();
    store.getState().updateDraft(
      'level',
      (d) => {
        d.instances[0]!.transform.translation[0] = 10;
      },
      'move 10',
    );
    store.getState().updateDraft(
      'level',
      (d) => {
        d.instances[0]!.transform.translation[0] = 20;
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
    expect(store.getState().domains.level.draftSource.instances[0]!.transform.translation[0]).toBe(
      10,
    );
  });

  it('rejects path traversal, %2e%2e, null bytes, and unknown domains on /__authoring/save & /load', async () => {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'authoring-sec-'));
    try {
      const badDomains: unknown[] = [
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
      for (const domain of badDomains) {
        const res = await invokeAuthoring(
          'POST',
          '/__authoring/save',
          tmpDir,
          tmpDir,
          JSON.stringify({ domain, data: { ok: true } }),
        );
        expect(res.handled).toBe(true);
        expect([400, 403]).toContain(res.status);
      }

      for (const url of [
        '/__authoring/load/../package',
        '/__authoring/load/%2e%2e%2fpackage',
        '/__authoring/load/level%00',
        '/__authoring/load/%ZZ',
        '/__authoring/load/unknown_domain',
      ]) {
        const res = await invokeAuthoring('GET', url, tmpDir, tmpDir);
        expect(res.handled).toBe(true);
        expect([400, 403]).toContain(res.status);
      }

      expect(await fsp.readdir(tmpDir)).toEqual([]);
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
