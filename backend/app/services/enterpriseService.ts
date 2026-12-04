import type { DatabaseSync } from 'node:sqlite';
import type {
  ConflictRecord,
  DeviceRecord,
  EviaAnswer,
  IntegrationConfig,
  OrgMembership,
  OrgRole,
  Project
} from '../../../packages/shared-types/src/index.ts';
import type { IntelligenceEngine } from '../ai/intelligenceEngine.ts';
import { ApiError } from '../core/errors.ts';
import { generateId } from '../security/crypto.ts';
import { assertTenantAccess } from '../security/rbac.ts';
import type { AuditService } from './auditService.ts';
import type { MeetingService } from './meetingService.ts';

export class EnterpriseService {
  private readonly db: DatabaseSync;
  private readonly intelligence: IntelligenceEngine;
  private readonly meetings: MeetingService;
  private readonly audit: AuditService;

  constructor(deps: {
    db: DatabaseSync;
    intelligence: IntelligenceEngine;
    meetings: MeetingService;
    audit: AuditService;
  }) {
    this.db = deps.db;
    this.intelligence = deps.intelligence;
    this.meetings = deps.meetings;
    this.audit = deps.audit;
  }

  // --- Projects & Memory ---
  listProjects(orgId: string): Project[] {
    return this.db
      .prepare(
        `SELECT id, org_id as orgId, name, code, description, status, created_by as createdBy,
                created_at as createdAt, updated_at as updatedAt
         FROM projects WHERE org_id = ? ORDER BY created_at DESC`
      )
      .all(orgId) as unknown as Project[];
  }

  createProject(orgId: string, userId: string, input: { name: string; code: string; description?: string }): Project {
    const now = new Date().toISOString();
    const id = generateId('prj');
    this.db
      .prepare(
        `INSERT INTO projects (id, org_id, name, code, description, status, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?)`
      )
      .run(id, orgId, input.name, input.code.toUpperCase(), input.description ?? '', userId, now, now);
    return this.getProject(orgId, id);
  }

  getProject(orgId: string, projectId: string): Project {
    const row = this.db
      .prepare(
        `SELECT id, org_id as orgId, name, code, description, status, created_by as createdBy,
                created_at as createdAt, updated_at as updatedAt
         FROM projects WHERE id = ?`
      )
      .get(projectId) as Project | undefined;
    if (!row) throw new ApiError(404, 'PROJECT_NOT_FOUND', 'Project not found');
    assertTenantAccess(row.orgId, orgId);
    return row;
  }

  getProjectMemory(orgId: string, projectId: string) {
    const project = this.getProject(orgId, projectId);
    const projectMeetings = this.meetings.listMeetings(orgId, { projectId });
    const decisions = this.meetings.listDecisions(orgId, { projectId });
    const actionItems = this.meetings.listActionItems(orgId, { projectId });
    const conflicts = this.listConflicts(orgId, { projectId });
    return { project, meetings: projectMeetings, decisions, actionItems, conflicts };
  }

  // --- Conflicts ---
  listConflicts(orgId: string, opts: { projectId?: string; status?: string } = {}): ConflictRecord[] {
    let sql = `SELECT id, org_id as orgId, project_id as projectId, topic, description, severity, status,
                      source_meeting_id as sourceMeetingId, conflicting_meeting_id as conflictingMeetingId,
                      source_evidence as sourceEvidence, conflicting_evidence as conflictingEvidence,
                      resolution_note as resolutionNote, created_at as createdAt, updated_at as updatedAt
               FROM conflicts WHERE org_id = ?`;
    const params: string[] = [orgId];
    if (opts.projectId) {
      sql += ' AND project_id = ?';
      params.push(opts.projectId);
    }
    if (opts.status) {
      sql += ' AND status = ?';
      params.push(opts.status);
    }
    sql += ' ORDER BY created_at DESC';
    return this.db.prepare(sql).all(...params) as unknown as ConflictRecord[];
  }

  detectAndSaveConflicts(orgId: string, projectId?: string): ConflictRecord[] {
    const decisions = this.meetings.listDecisions(orgId, { projectId });
    const detected = this.intelligence.detectDecisionConflicts(decisions);
    const existing = this.listConflicts(orgId, { projectId });
    const existingPairs = new Set(
      existing.map((c) => `${c.sourceMeetingId}:${c.conflictingMeetingId}:${c.topic}`)
    );
    const now = new Date().toISOString();

    for (const c of detected) {
      const key = `${c.sourceMeetingId}:${c.conflictingMeetingId}:${c.topic}`;
      if (existingPairs.has(key)) continue;
      this.db
        .prepare(
          `INSERT INTO conflicts (id, org_id, project_id, topic, description, severity, status, source_meeting_id, conflicting_meeting_id, source_evidence, conflicting_evidence, resolution_note, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, NULL, ?, ?)`
        )
        .run(
          generateId('cnf'),
          orgId,
          c.projectId,
          c.topic,
          c.description,
          c.severity,
          c.sourceMeetingId,
          c.conflictingMeetingId,
          c.sourceEvidence,
          c.conflictingEvidence,
          now,
          now
        );
    }

    return this.listConflicts(orgId, { projectId });
  }

  updateConflict(orgId: string, conflictId: string, patch: { status?: ConflictRecord['status']; resolutionNote?: string | null }): ConflictRecord {
    const row = this.db.prepare('SELECT org_id as orgId, status, resolution_note as resolutionNote FROM conflicts WHERE id = ?').get(conflictId) as ConflictRecord | undefined;
    if (!row) throw new ApiError(404, 'CONFLICT_NOT_FOUND', 'Conflict record not found');
    assertTenantAccess(row.orgId, orgId);
    this.db
      .prepare('UPDATE conflicts SET status = ?, resolution_note = ?, updated_at = ? WHERE id = ? AND org_id = ?')
      .run(
        patch.status ?? row.status,
        patch.resolutionNote !== undefined ? patch.resolutionNote : row.resolutionNote,
        new Date().toISOString(),
        conflictId,
        orgId
      );
    return this.db
      .prepare(
        `SELECT id, org_id as orgId, project_id as projectId, topic, description, severity, status,
                source_meeting_id as sourceMeetingId, conflicting_meeting_id as conflictingMeetingId,
                source_evidence as sourceEvidence, conflicting_evidence as conflictingEvidence,
                resolution_note as resolutionNote, created_at as createdAt, updated_at as updatedAt
         FROM conflicts WHERE id = ?`
      )
      .get(conflictId) as unknown as ConflictRecord;
  }

  // --- EVIA Copilot ---
  async askEvia(orgId: string, userId: string, input: { question: string; meetingId?: string; projectId?: string }): Promise<EviaAnswer> {
    let sql = `
      SELECT s.id as segmentId, s.meeting_id as meetingId, m.title as meetingTitle,
             s.speaker_label as speakerLabel, s.start_ms as startMs,
             CASE WHEN m.is_redacted = 1 THEN s.redacted_text ELSE s.text END as text
      FROM transcript_segments s
      JOIN meetings m ON m.id = s.meeting_id
      WHERE s.org_id = ? AND s.is_partial = 0
    `;
    const params: string[] = [orgId];
    if (input.meetingId) {
      sql += ' AND s.meeting_id = ?';
      params.push(input.meetingId);
    }
    if (input.projectId) {
      sql += ' AND m.project_id = ?';
      params.push(input.projectId);
    }
    sql += ' ORDER BY s.created_at DESC LIMIT 300';

    const corpus = this.db.prepare(sql).all(...params) as Array<{
      segmentId: string;
      meetingId: string;
      meetingTitle: string;
      speakerLabel: string;
      startMs: number;
      text: string;
    }>;

    const result = await this.intelligence.answerEviaQuestionWithAi(input.question, corpus);
    const queryId = generateId('evi');
    const createdAt = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO evia_queries (id, org_id, user_id, meeting_id, project_id, question, answer, confidence, citations_json, provider, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        queryId,
        orgId,
        userId,
        input.meetingId ?? null,
        input.projectId ?? null,
        input.question,
        result.answer,
        result.confidence,
        JSON.stringify(result.citations),
        result.provider,
        createdAt
      );

    return {
      queryId,
      question: input.question,
      answer: result.answer,
      confidence: result.confidence,
      citations: result.citations,
      provider: result.provider,
      createdAt
    };
  }

  listEviaHistory(orgId: string, limit = 25): EviaAnswer[] {
    const rows = this.db
      .prepare(
        `SELECT id as queryId, question, answer, confidence, citations_json as citationsJson, provider, created_at as createdAt
         FROM evia_queries WHERE org_id = ? ORDER BY created_at DESC LIMIT ?`
      )
      .all(orgId, Math.min(100, limit)) as Array<Omit<EviaAnswer, 'citations'> & { citationsJson: string }>;
    return rows.map((r) => ({
      queryId: r.queryId,
      question: r.question,
      answer: r.answer,
      confidence: r.confidence,
      citations: JSON.parse(r.citationsJson || '[]'),
      provider: r.provider,
      createdAt: r.createdAt
    }));
  }

  // --- Analytics ---
  getAnalyticsOverview(orgId: string) {
    const meetingCounts = this.db
      .prepare(
        `SELECT COUNT(*) as totalMeetings,
                SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completedMeetings,
                SUM(duration_ms) as totalDurationMs
         FROM meetings WHERE org_id = ?`
      )
      .get(orgId) as { totalMeetings: number; completedMeetings: number; totalDurationMs: number | null };

    const actionCounts = this.db
      .prepare(
        `SELECT COUNT(*) as totalActions,
                SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) as completedActions,
                SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) as openActions
         FROM action_items WHERE org_id = ?`
      )
      .get(orgId) as { totalActions: number; completedActions: number; openActions: number };

    const decisionCount = (
      this.db.prepare('SELECT COUNT(*) as cnt FROM decisions WHERE org_id = ?').get(orgId) as { cnt: number }
    ).cnt;

    const openConflicts = (
      this.db.prepare("SELECT COUNT(*) as cnt FROM conflicts WHERE org_id = ? AND status = 'open'").get(orgId) as { cnt: number }
    ).cnt;

    const languageBreakdown = this.db
      .prepare(
        `SELECT language, COUNT(*) as segments
         FROM transcript_segments WHERE org_id = ? GROUP BY language`
      )
      .all(orgId);

    const speakerBreakdown = this.db
      .prepare(
        `SELECT speaker_label as speakerLabel, COUNT(*) as segments, SUM(end_ms - start_ms) as speakingMs
         FROM transcript_segments WHERE org_id = ? GROUP BY speaker_label ORDER BY segments DESC LIMIT 10`
      )
      .all(orgId);

    return {
      totalMeetings: meetingCounts.totalMeetings ?? 0,
      completedMeetings: meetingCounts.completedMeetings ?? 0,
      totalDurationMs: meetingCounts.totalDurationMs ?? 0,
      totalActions: actionCounts.totalActions ?? 0,
      completedActions: actionCounts.completedActions ?? 0,
      openActions: actionCounts.openActions ?? 0,
      decisionCount,
      openConflicts,
      languageBreakdown,
      speakerBreakdown
    };
  }

  // --- Notifications ---
  listNotifications(orgId: string, userId: string) {
    return this.db
      .prepare(
        `SELECT id, org_id as orgId, user_id as userId, type, title, body, link_path as linkPath, read_at as readAt, created_at as createdAt
         FROM notifications WHERE org_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 50`
      )
      .all(orgId, userId);
  }

  markNotificationRead(orgId: string, userId: string, id: string) {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE notifications SET read_at = ? WHERE id = ? AND org_id = ? AND user_id = ?')
      .run(now, id, orgId, userId);
    return { id, readAt: now };
  }

  markAllNotificationsRead(orgId: string, userId: string) {
    const now = new Date().toISOString();
    const res = this.db
      .prepare('UPDATE notifications SET read_at = ? WHERE org_id = ? AND user_id = ? AND read_at IS NULL')
      .run(now, orgId, userId);
    return { updated: Number(res.changes), readAt: now };
  }

  getMeetingAnalytics(orgId: string, meetingId: string) {
    const meeting = this.meetings.getMeeting(orgId, meetingId);
    const segments = this.meetings.listTranscriptSegments(orgId, meetingId);
    const decisions = this.meetings.listDecisions(orgId, { meetingId });
    const actions = this.meetings.listActionItems(orgId, { meetingId });
    const speakerMap = new Map<string, { segments: number; speakingMs: number }>();
    const langMap = new Map<string, number>();

    for (const seg of segments) {
      const s = speakerMap.get(seg.speakerLabel) ?? { segments: 0, speakingMs: 0 };
      s.segments += 1;
      s.speakingMs += Math.max(0, seg.endMs - seg.startMs);
      speakerMap.set(seg.speakerLabel, s);
      langMap.set(seg.language, (langMap.get(seg.language) ?? 0) + 1);
    }

    return {
      meetingId: meeting.id,
      durationMs: meeting.durationMs,
      totalSegments: segments.length,
      piiSegments: segments.filter((s) => s.hasPii).length,
      decisionsCount: decisions.length,
      actionItemsCount: actions.length,
      speakers: Array.from(speakerMap.entries()).map(([speakerLabel, stats]) => ({ speakerLabel, ...stats })),
      languages: Array.from(langMap.entries()).map(([language, count]) => ({ language, count }))
    };
  }

  createOrganizationForUser(userId: string, actorEmail: string, input: { name: string; defaultLanguage?: string }) {
    const now = new Date().toISOString();
    const orgId = generateId('org');
    const slugBase = input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'org';
    const slug = `${slugBase}-${orgId.slice(-6)}`;

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO organizations (id, name, slug, plan, retention_days, auto_redact_pii, default_language, created_at)
           VALUES (?, ?, ?, 'enterprise', 90, 1, ?, ?)`
        )
        .run(orgId, input.name, slug, input.defaultLanguage ?? 'hi-en', now);

      this.db
        .prepare(`INSERT INTO org_memberships (org_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)`)
        .run(orgId, userId, now);

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    this.audit.record({
      orgId,
      actorUserId: userId,
      actorEmail,
      action: 'org.create',
      resourceType: 'organization',
      resourceId: orgId
    });

    return this.db
      .prepare(
        `SELECT id, name, slug, plan, retention_days as retentionDays, auto_redact_pii as autoRedactPii,
                default_language as defaultLanguage, created_at as createdAt
         FROM organizations WHERE id = ?`
      )
      .get(orgId);
  }

  // --- Integrations ---
  listIntegrations(orgId: string): IntegrationConfig[] {
    const rows = this.db
      .prepare(
        `SELECT id, org_id as orgId, provider, name, enabled, webhook_url as webhookUrl, status, last_tested_at as lastTestedAt, created_at as createdAt
         FROM integrations WHERE org_id = ? ORDER BY created_at DESC`
      )
      .all(orgId) as Array<Omit<IntegrationConfig, 'enabled' | 'webhookUrlMasked'> & { enabled: number; webhookUrl: string | null }>;

    return rows.map((r) => ({
      id: r.id,
      orgId: r.orgId,
      provider: r.provider,
      name: r.name,
      enabled: Boolean(r.enabled),
      webhookUrlMasked: r.webhookUrl ? `${r.webhookUrl.slice(0, 24)}...` : null,
      status: r.status,
      lastTestedAt: r.lastTestedAt,
      createdAt: r.createdAt
    }));
  }

  createIntegration(
    orgId: string,
    input: { provider: IntegrationConfig['provider']; name: string; webhookUrl?: string | null; enabled?: boolean }
  ): IntegrationConfig {
    const id = generateId('int');
    const now = new Date().toISOString();
    const status = input.webhookUrl ? 'configured' : 'requires_credentials';
    this.db
      .prepare(
        `INSERT INTO integrations (id, org_id, provider, name, enabled, webhook_url, status, last_tested_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`
      )
      .run(id, orgId, input.provider, input.name, input.enabled ? 1 : 0, input.webhookUrl ?? null, status, now);
    return this.listIntegrations(orgId).find((i) => i.id === id)!;
  }

  testIntegration(orgId: string, integrationId: string) {
    const row = this.db
      .prepare('SELECT id, org_id as orgId, webhook_url as webhookUrl FROM integrations WHERE id = ?')
      .get(integrationId) as { id: string; orgId: string; webhookUrl: string | null } | undefined;
    if (!row) throw new ApiError(404, 'INTEGRATION_NOT_FOUND', 'Integration not found');
    assertTenantAccess(row.orgId, orgId);
    const now = new Date().toISOString();
    const status = row.webhookUrl ? 'configured' : 'requires_credentials';
    this.db.prepare('UPDATE integrations SET last_tested_at = ?, status = ? WHERE id = ?').run(now, status, integrationId);
    return {
      integrationId,
      status,
      checkedAt: now,
      message: row.webhookUrl
        ? 'Webhook boundary validated (dry-run ready; outbound delivery occurs on live events).'
        : 'Missing webhook URL or OAuth credentials; configure credentials before enabling sync.'
    };
  }

  updateIntegration(
    orgId: string,
    integrationId: string,
    patch: { name?: string; webhookUrl?: string | null; enabled?: boolean }
  ): IntegrationConfig {
    const row = this.db
      .prepare('SELECT id, org_id as orgId, name, webhook_url as webhookUrl, enabled FROM integrations WHERE id = ?')
      .get(integrationId) as { id: string; orgId: string; name: string; webhookUrl: string | null; enabled: number } | undefined;
    if (!row) throw new ApiError(404, 'INTEGRATION_NOT_FOUND', 'Integration not found');
    assertTenantAccess(row.orgId, orgId);
    const nextUrl = patch.webhookUrl !== undefined ? patch.webhookUrl : row.webhookUrl;
    const status = nextUrl ? 'configured' : 'requires_credentials';
    this.db
      .prepare('UPDATE integrations SET name = ?, webhook_url = ?, enabled = ?, status = ? WHERE id = ? AND org_id = ?')
      .run(
        patch.name ?? row.name,
        nextUrl,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : row.enabled,
        status,
        integrationId,
        orgId
      );
    return this.listIntegrations(orgId).find((i) => i.id === integrationId)!;
  }

  deleteIntegration(orgId: string, integrationId: string): void {
    const row = this.db.prepare('SELECT org_id as orgId FROM integrations WHERE id = ?').get(integrationId) as { orgId: string } | undefined;
    if (!row) throw new ApiError(404, 'INTEGRATION_NOT_FOUND', 'Integration not found');
    assertTenantAccess(row.orgId, orgId);
    this.db.prepare('DELETE FROM integrations WHERE id = ? AND org_id = ?').run(integrationId, orgId);
  }

  async dispatchActionItemWebhook(orgId: string, actionItemId: string, integrationId?: string) {
    const action = this.meetings.listActionItems(orgId).find((a) => a.id === actionItemId);
    if (!action) throw new ApiError(404, 'ACTION_ITEM_NOT_FOUND', 'Action item not found');

    const integrations = this.db
      .prepare(
        `SELECT id, provider, name, webhook_url as webhookUrl, enabled
         FROM integrations WHERE org_id = ?`
      )
      .all(orgId) as Array<{ id: string; provider: string; name: string; webhookUrl: string | null; enabled: number }>;

    const target = integrationId
      ? integrations.find((i) => i.id === integrationId)
      : integrations.find((i) => ['jira', 'azure_devops', 'webhook', 'slack'].includes(i.provider) && i.webhookUrl);

    if (!target) {
      return {
        dispatched: false,
        status: 'no_connector_configured',
        message: 'No Jira, Azure DevOps, Slack, or Webhook integration is configured yet. Add a connector with a webhook URL in Governance & Admin.',
        payload: {
          event: 'vinxa.action_item.created',
          actionItem: {
            id: action.id,
            title: action.title,
            assignee: action.assigneeName,
            dueDate: action.dueDateIso,
            priority: action.priority,
            status: action.status
          }
        }
      };
    }

    if (!target.webhookUrl) {
      return {
        dispatched: false,
        status: 'requires_credentials',
        integrationName: target.name,
        message: `Integration "${target.name}" has no webhook URL configured.`
      };
    }

    const payload = {
      event: 'vinxa.action_item.exported',
      provider: target.provider,
      title: action.title,
      assignee: action.assigneeName,
      dueDate: action.dueDateIso,
      priority: action.priority,
      evidenceQuote: action.evidenceQuote
    };

    try {
      const resp = await fetch(target.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      return {
        dispatched: resp.ok,
        status: resp.ok ? 'delivered' : 'delivery_failed',
        httpStatus: resp.status,
        integrationName: target.name,
        message: resp.ok ? `Delivered action item to ${target.name}` : `Webhook returned HTTP ${resp.status}`
      };
    } catch (err) {
      return {
        dispatched: false,
        status: 'delivery_error',
        integrationName: target.name,
        message: err instanceof Error ? err.message : 'Webhook request failed'
      };
    }
  }

  updateDevice(orgId: string, deviceId: string, patch: { name?: string; micLabel?: string; trusted?: boolean }): DeviceRecord {
    const row = this.db
      .prepare('SELECT id, org_id as orgId, name, mic_label as micLabel, trusted FROM devices WHERE id = ?')
      .get(deviceId) as { id: string; orgId: string; name: string; micLabel: string; trusted: number } | undefined;
    if (!row) throw new ApiError(404, 'DEVICE_NOT_FOUND', 'Device not found');
    assertTenantAccess(row.orgId, orgId);
    this.db
      .prepare('UPDATE devices SET name = ?, mic_label = ?, trusted = ?, last_seen_at = ? WHERE id = ? AND org_id = ?')
      .run(
        patch.name ?? row.name,
        patch.micLabel ?? row.micLabel,
        patch.trusted !== undefined ? (patch.trusted ? 1 : 0) : row.trusted,
        new Date().toISOString(),
        deviceId,
        orgId
      );
    return this.listDevices(orgId).find((d) => d.id === deviceId)!;
  }

  // --- Devices ---
  listDevices(orgId: string): DeviceRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, org_id as orgId, user_id as userId, name, platform, app_version as appVersion,
                mic_label as micLabel, trusted, last_seen_at as lastSeenAt, created_at as createdAt
         FROM devices WHERE org_id = ? ORDER BY last_seen_at DESC`
      )
      .all(orgId) as Array<Omit<DeviceRecord, 'trusted'> & { trusted: number }>;
    return rows.map((r) => ({ ...r, trusted: Boolean(r.trusted) }));
  }

  registerDevice(
    orgId: string,
    userId: string,
    input: { name: string; platform: DeviceRecord['platform']; appVersion?: string; micLabel?: string }
  ): DeviceRecord {
    const id = generateId('dev');
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO devices (id, org_id, user_id, name, platform, app_version, mic_label, trusted, last_seen_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .run(id, orgId, userId, input.name, input.platform, input.appVersion ?? '1.0.0', input.micLabel ?? 'Default Microphone', now, now);
    return this.listDevices(orgId).find((d) => d.id === id)!;
  }

  deleteDevice(orgId: string, deviceId: string): void {
    const row = this.db.prepare('SELECT org_id as orgId FROM devices WHERE id = ?').get(deviceId) as { orgId: string } | undefined;
    if (!row) throw new ApiError(404, 'DEVICE_NOT_FOUND', 'Device not found');
    assertTenantAccess(row.orgId, orgId);
    this.db.prepare('DELETE FROM devices WHERE id = ? AND org_id = ?').run(deviceId, orgId);
  }

  // --- Organization Members & Privacy Settings ---
  listOrgMembers(orgId: string): OrgMembership[] {
    const rows = this.db
      .prepare(
        `SELECT m.org_id as orgId, m.user_id as userId, m.role, m.joined_at as joinedAt,
                u.email, u.full_name as fullName, u.avatar_color as avatarColor
         FROM org_memberships m
         JOIN users u ON u.id = m.user_id
         WHERE m.org_id = ?
         ORDER BY m.joined_at ASC`
      )
      .all(orgId) as Array<{
      orgId: string;
      userId: string;
      role: OrgRole;
      joinedAt: string;
      email: string;
      fullName: string;
      avatarColor: string;
    }>;

    return rows.map((r) => ({
      orgId: r.orgId,
      userId: r.userId,
      role: r.role,
      joinedAt: r.joinedAt,
      user: { id: r.userId, email: r.email, fullName: r.fullName, avatarColor: r.avatarColor }
    }));
  }

  addOrUpdateMemberRole(orgId: string, targetEmail: string, role: OrgRole, actorId: string, actorEmail: string): OrgMembership {
    const user = this.db
      .prepare('SELECT id, email FROM users WHERE email = ?')
      .get(targetEmail.trim().toLowerCase()) as { id: string; email: string } | undefined;
    if (!user) {
      throw new ApiError(404, 'USER_NOT_FOUND', `No registered user found with email '${targetEmail}'`);
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO org_memberships (org_id, user_id, role, joined_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(org_id, user_id) DO UPDATE SET role = excluded.role`
      )
      .run(orgId, user.id, role, now);

    this.audit.record({
      orgId,
      actorUserId: actorId,
      actorEmail,
      action: 'org.member_role_updated',
      resourceType: 'membership',
      resourceId: user.id,
      metadata: { targetEmail: user.email, role }
    });

    return this.listOrgMembers(orgId).find((m) => m.userId === user.id)!;
  }

  updateOrgSettings(
    orgId: string,
    patch: { name?: string; retentionDays?: number; autoRedactPii?: boolean; defaultLanguage?: string },
    actorId: string,
    actorEmail: string
  ) {
    const org = this.db
      .prepare('SELECT name, retention_days as retentionDays, auto_redact_pii as autoRedactPii, default_language as defaultLanguage FROM organizations WHERE id = ?')
      .get(orgId) as { name: string; retentionDays: number; autoRedactPii: number; defaultLanguage: string } | undefined;
    if (!org) throw new ApiError(404, 'ORG_NOT_FOUND', 'Organization not found');

    this.db
      .prepare(
        `UPDATE organizations SET name = ?, retention_days = ?, auto_redact_pii = ?, default_language = ? WHERE id = ?`
      )
      .run(
        patch.name ?? org.name,
        patch.retentionDays ?? org.retentionDays,
        patch.autoRedactPii !== undefined ? (patch.autoRedactPii ? 1 : 0) : org.autoRedactPii,
        patch.defaultLanguage ?? org.defaultLanguage,
        orgId
      );

    this.audit.record({
      orgId,
      actorUserId: actorId,
      actorEmail,
      action: 'org.settings_updated',
      resourceType: 'organization',
      resourceId: orgId,
      metadata: patch
    });

    return this.db
      .prepare(
        `SELECT id, name, slug, plan, retention_days as retentionDays, auto_redact_pii as autoRedactPii, default_language as defaultLanguage, created_at as createdAt
         FROM organizations WHERE id = ?`
      )
      .get(orgId);
  }
}
