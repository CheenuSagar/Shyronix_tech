import fs from 'node:fs';
import path from 'node:path';

export interface DesktopQueueItem {
  id: string;
  meetingId: string;
  kind: 'transcript_segment' | 'recording_stop' | 'meeting_patch';
  payload: Record<string, unknown>;
  attempts: number;
  createdAt: string;
  nextAttemptAt: string;
}

export class DesktopOfflineQueue {
  private readonly storePath: string;
  private items: DesktopQueueItem[];

  constructor(storePath: string) {
    this.storePath = storePath;
    this.items = this.loadFromDisk();
  }

  enqueue(kind: DesktopQueueItem['kind'], meetingId: string, payload: Record<string, unknown>): DesktopQueueItem {
    const now = new Date().toISOString();
    const item: DesktopQueueItem = {
      id: `dq_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      meetingId,
      kind,
      payload,
      attempts: 0,
      createdAt: now,
      nextAttemptAt: now
    };
    this.items.push(item);
    this.saveToDisk();
    return item;
  }

  listPending(): DesktopQueueItem[] {
    return [...this.items];
  }

  async syncPending(
    dispatcher: (item: DesktopQueueItem) => Promise<void>,
    nowMs = Date.now()
  ): Promise<{ synced: number; failed: number; remaining: number }> {
    let synced = 0;
    let failed = 0;
    const remaining: DesktopQueueItem[] = [];

    for (const item of this.items) {
      if (Date.parse(item.nextAttemptAt) > nowMs) {
        remaining.push(item);
        continue;
      }
      try {
        await dispatcher(item);
        synced += 1;
      } catch {
        const attempts = item.attempts + 1;
        const backoffMs = Math.min(300_000, 1000 * 2 ** attempts);
        remaining.push({
          ...item,
          attempts,
          nextAttemptAt: new Date(nowMs + backoffMs).toISOString()
        });
        failed += 1;
      }
    }

    this.items = remaining;
    this.saveToDisk();
    return { synced, failed, remaining: this.items.length };
  }

  private loadFromDisk(): DesktopQueueItem[] {
    try {
      if (!fs.existsSync(this.storePath)) return [];
      const raw = fs.readFileSync(this.storePath, 'utf8');
      return JSON.parse(raw) as DesktopQueueItem[];
    } catch {
      return [];
    }
  }

  private saveToDisk(): void {
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
    fs.writeFileSync(this.storePath, JSON.stringify(this.items, null, 2));
  }
}
