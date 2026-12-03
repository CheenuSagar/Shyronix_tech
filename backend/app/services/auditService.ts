import type { DatabaseSync } from 'node:sqlite';
import { generateId } from '../security/crypto.ts';

export class AuditService {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  record(input: {
    orgId: string;
    actorUserId: string;
    actorEmail: string;
    action: string;
    resourceType: string;
    resourceId: string;
    metadata?: Record<string, unknown>;
    ipAddress?: string;
  }): void {
    this.db
      .prepare(
        `INSERT INTO audit_logs (id, org_id, actor_user_id, actor_email, action, resource_type, resource_id, metadata_json, ip_address, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        generateId('aud'),
        input.orgId,
        input.actorUserId,
        input.actorEmail,
        input.action,
        input.resourceType,
        input.resourceId,
        JSON.stringify(input.metadata ?? {}),
        input.ipAddress ?? '127.0.0.1',
        new Date().toISOString()
      );
  }

  listForOrg(orgId: string, limit = 100) {
    return this.db
      .prepare(
        `SELECT id, org_id as orgId, actor_user_id as actorUserId, actor_email as actorEmail,
                action, resource_type as resourceType, resource_id as resourceId,
                metadata_json as metadataJson, ip_address as ipAddress, created_at as createdAt
         FROM audit_logs
         WHERE org_id = ?
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(orgId, Math.min(500, Math.max(1, limit)));
  }

  notify(input: {
    orgId: string;
    userId: string;
    type: 'meeting_completed' | 'action_assigned' | 'conflict_detected' | 'pii_redacted' | 'system';
    title: string;
    body: string;
    linkPath?: string | null;
  }): void {
    this.db
      .prepare(
        `INSERT INTO notifications (id, org_id, user_id, type, title, body, link_path, read_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`
      )
      .run(
        generateId('ntf'),
        input.orgId,
        input.userId,
        input.type,
        input.title,
        input.body,
        input.linkPath ?? null,
        new Date().toISOString()
      );
  }
}
