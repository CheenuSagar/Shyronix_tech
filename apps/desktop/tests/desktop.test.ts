import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DesktopOfflineQueue } from '../src/offlineSync.ts';
import { checkNativePermissions, sendNativeNotification } from '../src/nativeBridge.ts';

describe('Phase 5: Desktop Offline Queue, Sync Recovery, and Tauri Native Bridge', () => {
  let tmpDir: string;
  let queuePath: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vinxa-desktop-'));
    queuePath = path.join(tmpDir, 'offline-queue.json');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('persists offline mutations across restarts, applies backoff on failure, and syncs cleanly', async () => {
    const q1 = new DesktopOfflineQueue(queuePath);
    q1.enqueue('transcript_segment', 'mtg_demo', { speakerLabel: 'Speaker 1', text: 'Offline Hinglish note' });
    q1.enqueue('recording_stop', 'mtg_demo', { durationMs: 4500 });

    // Reopen from disk to prove persistence
    const q2 = new DesktopOfflineQueue(queuePath);
    assert.equal(q2.listPending().length, 2);

    // First sync fails on second item -> increments attempts & keeps item
    let callIdx = 0;
    const firstPass = await q2.syncPending(async () => {
      callIdx += 1;
      if (callIdx === 2) throw new Error('Network unreachable');
    });
    assert.equal(firstPass.synced, 1);
    assert.equal(firstPass.failed, 1);
    assert.equal(firstPass.remaining, 1);

    // Subsequent sync after backoff window succeeds
    const secondPass = await q2.syncPending(async () => {}, Date.now() + 60_000);
    assert.equal(secondPass.synced, 1);
    assert.equal(secondPass.remaining, 0);
  });

  it('exposes clean fallback outside Tauri and invokes native bridge when Tauri internals exist', async () => {
    const fallbackPerms = await checkNativePermissions();
    assert.equal(fallbackPerms.runtime, 'web-fallback');
    assert.equal(await sendNativeNotification('Test', 'Body'), false);

    // Simulate Tauri v2 runtime IPC
    (globalThis as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
      invoke: async (cmd: string) => {
        if (cmd === 'check_microphone_permission') {
          return { microphone: 'granted', notifications: 'granted', runtime: 'tauri' };
        }
        return null;
      }
    };

    const tauriPerms = await checkNativePermissions();
    assert.equal(tauriPerms.runtime, 'tauri');
    assert.equal(tauriPerms.microphone, 'granted');
    assert.equal(await sendNativeNotification('Meeting Ready', 'Summary generated'), true);

    delete (globalThis as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });
});
