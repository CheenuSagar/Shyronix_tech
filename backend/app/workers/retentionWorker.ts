import type { DatabaseSync } from 'node:sqlite';
import type { RecordingService } from '../recording/recordingService.ts';
import type { AuditService } from '../services/auditService.ts';

export interface RetentionSweepResult {
  orgsChecked: number;
  meetingsPurged: number;
  purgedIds: string[];
}

export class RetentionWorker {
  private readonly db: DatabaseSync;
  private readonly recordingService: RecordingService;
  private readonly audit: AuditService;

  constructor(deps: { db: DatabaseSync; recordingService: RecordingService; audit: AuditService }) {
    this.db = deps.db;
    this.recordingService = deps.recordingService;
    this.audit = deps.audit;
  }

  runSweep(now = new Date()): RetentionSweepResult {
    const orgs = this.db
      .prepare('SELECT id, retention_days as retentionDays FROM organizations')
      .all() as Array<{ id: string; retentionDays: number }>;

    const purgedIds: string[] = [];

    for (const org of orgs) {
      const cutoffIso = new Date(now.getTime() - org.retentionDays * 86400_000).toISOString();
      const expired = this.db
        .prepare(
          `SELECT id FROM meetings
           WHERE org_id = ? AND status IN ('completed', 'failed') AND updated_at < ?`
        )
        .all(org.id, cutoffIso) as Array<{ id: string }>;

      for (const m of expired) {
        this.recordingService.purgeFilesForMeeting(org.id, m.id);
        this.db.prepare('DELETE FROM meetings WHERE id = ? AND org_id = ?').run(m.id, org.id);
        this.audit.record({
          orgId: org.id,
          actorUserId: 'system_retention_worker',
          actorEmail: 'retention-worker@vinxa.local',
          action: 'retention.purge_meeting',
          resourceType: 'meeting',
          resourceId: m.id,
          metadata: { retentionDays: org.retentionDays, cutoffIso }
        });
        purgedIds.push(m.id);
      }
    }

    return {
      orgsChecked: orgs.length,
      meetingsPurged: purgedIds.length,
      purgedIds
    };
  }
}
