import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { AppConfig } from '../core/config.ts';
import { ApiError } from '../core/errors.ts';
import type { RecordingService } from '../recording/recordingService.ts';
import { requireObject, requireString, optionalString, optionalEnum, validateEmail } from '../schemas/validators.ts';
import { assertPermission } from '../security/rbac.ts';
import type { AuditService } from '../services/auditService.ts';
import type { AuthService } from '../services/authService.ts';
import type { EnterpriseService } from '../services/enterpriseService.ts';
import type { MeetingService } from '../services/meetingService.ts';
import type { SpeechPipeline } from '../speech/sttPipeline.ts';
import type { RetentionWorker } from '../workers/retentionWorker.ts';
import type { ApiRouter } from './httpContext.ts';
import { buildOpenApiSpec } from './openapi.ts';
import type { MeetingWebSocketGateway } from './wsGateway.ts';

export function registerAllRoutes(deps: {
  router: ApiRouter;
  db: DatabaseSync;
  config: AppConfig;
  authService: AuthService;
  meetingService: MeetingService;
  recordingService: RecordingService;
  enterpriseService: EnterpriseService;
  speechPipeline: SpeechPipeline;
  auditService: AuditService;
  retentionWorker: RetentionWorker;
  getWsGateway: () => MeetingWebSocketGateway | null;
}) {
  const { router, db, config, authService, meetingService, recordingService, enterpriseService, speechPipeline, auditService, retentionWorker } = deps;

  // --- Health, RTC ICE & OpenAPI ---
  router.register('GET', '/api/v1/health', () => ({ status: 'ok', service: 'vinxa-live-api', timestamp: new Date().toISOString() }), { auth: false });
  router.register('GET', '/api/v1/openapi.json', ({ url }) => buildOpenApiSpec(`${url.protocol}//${url.host}`), { auth: false });
  router.register('GET', '/api/v1/rtc/ice-servers', () => {
    const iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }> = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' }
    ];
    const turnUrls = config.turnUrls
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean);
    if (turnUrls.length > 0) {
      iceServers.push({
        urls: turnUrls.length === 1 ? turnUrls[0] : turnUrls,
        ...(config.turnUsername ? { username: config.turnUsername } : {}),
        ...(config.turnCredential ? { credential: config.turnCredential } : {})
      });
    }
    return { iceServers };
  });

  // --- Authentication ---
  router.register('POST', '/api/v1/auth/register', async ({ readJson, ipAddress }) => {
    const body = requireObject(await readJson());
    const email = validateEmail(requireString(body, 'email'));
    const password = requireString(body, 'password', { min: 8, max: 128 });
    const fullName = requireString(body, 'fullName', { min: 2, max: 120 });
    const organizationName = optionalString(body, 'organizationName', 120);
    return authService.register({ email, password, fullName, organizationName, ipAddress });
  }, { auth: false });

  router.register('POST', '/api/v1/auth/login', async ({ readJson, ipAddress }) => {
    const body = requireObject(await readJson());
    const email = validateEmail(requireString(body, 'email'));
    const password = requireString(body, 'password', { min: 1, max: 128 });
    const orgId = optionalString(body, 'orgId', 64);
    return authService.login({ email, password, orgId, ipAddress });
  }, { auth: false });

  router.register('POST', '/api/v1/auth/refresh', async ({ readJson }) => {
    const body = requireObject(await readJson());
    const refreshToken = requireString(body, 'refreshToken', { min: 10 });
    const orgId = optionalString(body, 'orgId', 64);
    return authService.refresh(refreshToken, orgId);
  }, { auth: false });

  router.register('POST', '/api/v1/auth/logout', async ({ readJson }) => {
    const body = requireObject(await readJson());
    const refreshToken = optionalString(body, 'refreshToken', 2000);
    authService.logout(refreshToken);
    return { loggedOut: true };
  }, { auth: false });

  router.register('POST', '/api/v1/auth/instant', async ({ readJson, ipAddress }) => {
    const body = requireObject(await readJson());
    const fullName = optionalString(body, 'fullName', 80) ?? 'Host';
    const rand = crypto.randomUUID().replaceAll('-', '').slice(0, 10);
    return authService.register({
      email: `instant-${rand}@vinxa.local`,
      password: `Inst!${rand}2026`,
      fullName,
      organizationName: `${fullName}'s Instant Room`,
      ipAddress
    });
  }, { auth: false });

  router.register('GET', '/api/v1/auth/me', ({ actor }) => ({
    user: authService.getUserById(actor!.userId),
    organization: authService.getOrgById(actor!.orgId),
    role: actor!.role
  }));

  // --- Users ---
  router.register('GET', '/api/v1/users/me', ({ actor }) => authService.getUserById(actor!.userId));
  router.register('PATCH', '/api/v1/users/me', async ({ actor, readJson }) => {
    const body = requireObject(await readJson());
    const fullName = optionalString(body, 'fullName', 120);
    const locale = optionalString(body, 'locale', 20);
    const current = authService.getUserById(actor!.userId);
    db.prepare('UPDATE users SET full_name = ?, locale = ?, updated_at = ? WHERE id = ?').run(
      fullName ?? current.fullName,
      locale ?? current.locale,
      new Date().toISOString(),
      actor!.userId
    );
    return authService.getUserById(actor!.userId);
  });
  router.register('GET', '/api/v1/users', ({ actor }) => {
    assertPermission(actor!.role, 'org:admin');
    return enterpriseService.listOrgMembers(actor!.orgId);
  });

  // --- Organizations ---
  router.register('GET', '/api/v1/organizations', ({ actor }) => {
    return db
      .prepare(
        `SELECT o.id, o.name, o.slug, o.plan, o.retention_days as retentionDays,
                o.auto_redact_pii as autoRedactPii, o.default_language as defaultLanguage,
                o.created_at as createdAt, m.role
         FROM organizations o
         JOIN org_memberships m ON m.org_id = o.id
         WHERE m.user_id = ?`
      )
      .all(actor!.userId);
  });
  router.register('POST', '/api/v1/organizations', async ({ actor, readJson }) => {
    const body = requireObject(await readJson());
    const name = requireString(body, 'name', { min: 2, max: 120 });
    const defaultLanguage = optionalEnum(body, 'defaultLanguage', ['en-IN', 'hi-IN', 'hi-en', 'auto'], 'hi-en');
    return enterpriseService.createOrganizationForUser(actor!.userId, actor!.email, { name, defaultLanguage });
  });
  router.register('GET', '/api/v1/organizations/:orgId', ({ actor, params }) => {
    if (params.orgId !== actor!.orgId) throw new ApiError(403, 'TENANT_ISOLATION_VIOLATION', 'Cannot access another organization');
    return authService.getOrgById(actor!.orgId);
  });
  router.register('PATCH', '/api/v1/organizations/:orgId', async ({ actor, params, readJson }) => {
    if (params.orgId !== actor!.orgId) throw new ApiError(403, 'TENANT_ISOLATION_VIOLATION', 'Cannot update another organization');
    assertPermission(actor!.role, 'org:admin');
    const body = requireObject(await readJson());
    const name = optionalString(body, 'name', 120);
    const defaultLanguage = optionalEnum(body, 'defaultLanguage', ['en-IN', 'hi-IN', 'hi-en', 'auto']);
    return enterpriseService.updateOrgSettings(
      actor!.orgId,
      {
        name,
        retentionDays: typeof body.retentionDays === 'number' ? body.retentionDays : undefined,
        autoRedactPii: typeof body.autoRedactPii === 'boolean' ? body.autoRedactPii : undefined,
        defaultLanguage
      },
      actor!.userId,
      actor!.email
    );
  });
  router.register('GET', '/api/v1/organizations/:orgId/members', ({ actor, params }) => {
    if (params.orgId !== actor!.orgId) throw new ApiError(403, 'TENANT_ISOLATION_VIOLATION', 'Cross-tenant access denied');
    assertPermission(actor!.role, 'meeting:read');
    return enterpriseService.listOrgMembers(actor!.orgId);
  });
  router.register('POST', '/api/v1/organizations/:orgId/members', async ({ actor, params, readJson }) => {
    if (params.orgId !== actor!.orgId) throw new ApiError(403, 'TENANT_ISOLATION_VIOLATION', 'Cross-tenant access denied');
    assertPermission(actor!.role, 'org:admin');
    const body = requireObject(await readJson());
    const email = validateEmail(requireString(body, 'email'));
    const role = optionalEnum(body, 'role', ['owner', 'admin', 'member', 'viewer'], 'member')!;
    return enterpriseService.addOrUpdateMemberRole(actor!.orgId, email, role, actor!.userId, actor!.email);
  });

  // --- Meetings ---
  router.register('GET', '/api/v1/meetings', ({ actor, url }) => {
    assertPermission(actor!.role, 'meeting:read');
    const projectId = url.searchParams.get('projectId') ?? undefined;
    const status = url.searchParams.get('status') ?? undefined;
    return meetingService.listMeetings(actor!.orgId, { projectId, status });
  });
  router.register('POST', '/api/v1/meetings', async ({ actor, readJson }) => {
    assertPermission(actor!.role, 'meeting:write');
    const body = requireObject(await readJson());
    const title = requireString(body, 'title', { min: 1, max: 200 });
    const agenda = optionalString(body, 'agenda', 2000);
    const projectId = optionalString(body, 'projectId', 64) ?? null;
    const language = optionalEnum(body, 'language', ['en-IN', 'hi-IN', 'hi-en', 'auto'], 'hi-en');
    const participants = Array.isArray(body.participants)
      ? body.participants.filter((p): p is string => typeof p === 'string').slice(0, 50)
      : [];
    return meetingService.createMeeting(actor!.orgId, actor!.userId, actor!.email, {
      title,
      agenda,
      projectId,
      language,
      participants
    });
  });
  router.register('GET', '/api/v1/meetings/:id', ({ actor, params }) => {
    assertPermission(actor!.role, 'meeting:read');
    return meetingService.getMeeting(actor!.orgId, params.id);
  });
  router.register('GET', '/api/v1/meetings/:id/events', ({ actor, params, url, req, res }) => {
    assertPermission(actor!.role, 'meeting:read');
    meetingService.getMeeting(actor!.orgId, params.id);
    const lastSequence = Number(url.searchParams.get('lastSequence') ?? 0);
    const gateway = deps.getWsGateway();
    if (!gateway) {
      throw new ApiError(503, 'REALTIME_UNAVAILABLE', 'Live event stream is not ready');
    }
    gateway.subscribeSse(actor!.orgId, params.id, req, res, Number.isFinite(lastSequence) ? lastSequence : 0);
  });
  router.register('PATCH', '/api/v1/meetings/:id', async ({ actor, params, readJson }) => {
    assertPermission(actor!.role, 'meeting:write');
    const body = requireObject(await readJson());
    const title = optionalString(body, 'title', 200);
    const agenda = optionalString(body, 'agenda', 2000);
    const status = optionalEnum(body, 'status', ['scheduled', 'recording', 'paused', 'processing', 'completed', 'failed']);
    const language = optionalEnum(body, 'language', ['en-IN', 'hi-IN', 'hi-en', 'auto']);
    return meetingService.updateMeeting(actor!.orgId, params.id, { title, agenda, status, language });
  });
  router.register('DELETE', '/api/v1/meetings/:id', ({ actor, params }) => {
    assertPermission(actor!.role, 'meeting:delete');
    meetingService.deleteMeeting(actor!.orgId, params.id, actor!.userId, actor!.email);
    return { deleted: true, id: params.id };
  });
  router.register('GET', '/api/v1/meetings/:id/export', ({ actor, params, url }) => {
    assertPermission(actor!.role, 'meeting:read');
    const format = (url.searchParams.get('format') ?? 'markdown') as 'markdown' | 'json' | 'txt' | 'pdf';
    if (!['markdown', 'json', 'txt', 'pdf'].includes(format)) {
      throw new ApiError(400, 'VALIDATION_ERROR', "Export format must be 'markdown', 'json', 'txt', or 'pdf'");
    }
    return meetingService.exportMeeting(actor!.orgId, params.id, format);
  });
  router.register('POST', '/api/v1/meetings/:id/share', ({ actor, params }) => {
    assertPermission(actor!.role, 'meeting:write');
    return meetingService.enableShareLink(actor!.orgId, params.id, actor!.userId, actor!.email);
  });
  router.register('DELETE', '/api/v1/meetings/:id/share', ({ actor, params }) => {
    assertPermission(actor!.role, 'meeting:write');
    meetingService.revokeShareLink(actor!.orgId, params.id, actor!.userId, actor!.email);
    return { revoked: true };
  });
  router.register('GET', '/api/v1/public/share/:shareToken', ({ params }) => {
    return meetingService.getPublicSharedMeeting(params.shareToken);
  }, { auth: false });
  router.register('POST', '/api/v1/meetings/:id/invite', ({ actor, params }) => {
    assertPermission(actor!.role, 'meeting:write');
    return meetingService.enableInviteLink(actor!.orgId, params.id, actor!.userId, actor!.email);
  });
  router.register('DELETE', '/api/v1/meetings/:id/invite', ({ actor, params }) => {
    assertPermission(actor!.role, 'meeting:write');
    meetingService.revokeInviteLink(actor!.orgId, params.id, actor!.userId, actor!.email);
    return { revoked: true };
  });
  router.register('GET', '/api/v1/public/join/:inviteToken', ({ params }) => {
    const info = meetingService.getMeetingByInviteToken(params.inviteToken);
    return {
      meetingId: info.id,
      title: info.title,
      agenda: info.agenda,
      language: info.language,
      status: info.status
    };
  }, { auth: false });
  router.register('POST', '/api/v1/public/join/:inviteToken', async ({ params, readJson }) => {
    const body = requireObject(await readJson());
    const displayName = requireString(body, 'displayName', { min: 1, max: 60 });
    const info = meetingService.getMeetingByInviteToken(params.inviteToken);
    const guestSession = authService.issueGuestMeetingToken({
      orgId: info.orgId,
      meetingId: info.id,
      displayName
    });
    const meeting = meetingService.getMeeting(info.orgId, info.id);
    return { ...guestSession, meeting };
  }, { auth: false });

  // --- Recordings ---
  router.register('GET', '/api/v1/meetings/:id/recordings', ({ actor, params }) => {
    assertPermission(actor!.role, 'meeting:read');
    meetingService.getMeeting(actor!.orgId, params.id);
    return recordingService.listForMeeting(actor!.orgId, params.id);
  });
  router.register('POST', '/api/v1/meetings/:id/recordings/start', async ({ actor, params, readJson }) => {
    assertPermission(actor!.role, 'recording:write');
    const body = requireObject(await readJson());
    const meeting = meetingService.getMeeting(actor!.orgId, params.id);
    const recording = recordingService.startRecording(actor!.orgId, params.id, {
      deviceId: optionalString(body, 'deviceId', 64) ?? null,
      mimeType: optionalString(body, 'mimeType', 64) ?? 'audio/wav',
      sampleRateHz: typeof body.sampleRateHz === 'number' ? body.sampleRateHz : 16000
    });
    const updated = meetingService.updateMeeting(actor!.orgId, params.id, {
      status: 'recording',
      startedAt: meeting.startedAt ?? new Date().toISOString()
    });
    deps.getWsGateway()?.broadcast(params.id, { type: 'meeting.status', meetingId: params.id, status: 'recording' });
    return { meeting: updated, recording };
  });
  router.register('POST', '/api/v1/meetings/:id/recordings/stop', async ({ actor, params, readJson }) => {
    assertPermission(actor!.role, 'recording:write');
    const body = requireObject(await readJson());
    const durationMs = typeof body.durationMs === 'number' ? body.durationMs : undefined;
    const recording = recordingService.stopRecording(actor!.orgId, params.id, durationMs);
    const updated = meetingService.updateMeeting(actor!.orgId, params.id, {
      status: 'completed',
      endedAt: new Date().toISOString(),
      ...(durationMs !== undefined ? { durationMs } : {})
    });

    // Auto-generate summary, decisions, and action items when recording stops
    const segments = meetingService.listTranscriptSegments(actor!.orgId, params.id);
    let summary = null;
    let decisions: unknown[] = [];
    let actionItems: unknown[] = [];
    if (segments.length > 0) {
      summary = await meetingService.generateSummary(actor!.orgId, params.id, updated.isRedacted);
      decisions = meetingService.extractAndStoreDecisions(actor!.orgId, params.id);
      actionItems = meetingService.extractAndStoreActionItems(actor!.orgId, params.id);
    }

    auditService.notify({
      orgId: actor!.orgId,
      userId: actor!.userId,
      type: 'meeting_completed',
      title: `Meeting completed: ${updated.title}`,
      body: segments.length > 0
        ? `Summary, ${decisions.length} decision(s), and ${actionItems.length} action item(s) auto-generated.`
        : 'Recording stopped.',
      linkPath: `/meetings/${params.id}`
    });
    deps.getWsGateway()?.broadcast(params.id, { type: 'meeting.status', meetingId: params.id, status: 'completed' });
    return { meeting: updated, recording, summary, decisions, actionItems };
  });
  router.register('POST', '/api/v1/meetings/:id/recordings/upload', async ({ actor, params, req, readRawBuffer }) => {
    assertPermission(actor!.role, 'recording:write');
    const meeting = meetingService.getMeeting(actor!.orgId, params.id);
    const contentType = String(req.headers['content-type'] ?? 'audio/wav').toLowerCase();
    const buffer = await readRawBuffer(25 * 1024 * 1024);
    const { recording, durationMs } = recordingService.saveUploadedAudio(actor!.orgId, params.id, buffer, contentType);

    let transcriptionResult = null;
    if (contentType.includes('wav') || buffer.toString('ascii', 0, 4) === 'RIFF') {
      transcriptionResult = await speechPipeline.transcribeWav(buffer, { language: meeting.language });
      for (const seg of transcriptionResult.segments) {
        const saved = meetingService.addTranscriptSegment(actor!.orgId, params.id, {
          ...seg,
          source: 'upload_wav'
        });
        deps.getWsGateway()?.broadcast(params.id, { type: 'transcript.segment', meetingId: params.id, segment: saved });
      }
      meetingService.updateMeeting(actor!.orgId, params.id, { status: 'completed', durationMs });
    }

    return { recording, transcription: transcriptionResult };
  });

  // --- Transcripts ---
  router.register('GET', '/api/v1/meetings/:id/transcripts', ({ actor, params, url }) => {
    assertPermission(actor!.role, 'meeting:read');
    const afterSeq = Number(url.searchParams.get('afterSequence') ?? 0);
    return meetingService.listTranscriptSegments(actor!.orgId, params.id, Number.isFinite(afterSeq) ? afterSeq : 0);
  });
  router.register('POST', '/api/v1/meetings/:id/transcripts', async ({ actor, params, readJson }) => {
    assertPermission(actor!.role, 'transcript:write');
    const body = requireObject(await readJson());
    const text = requireString(body, 'text', { min: 1, max: 5000 });
    const speakerLabel = optionalString(body, 'speakerLabel', 80) ?? 'Speaker 1';
    const language = optionalEnum(body, 'language', ['en-IN', 'hi-IN', 'hi-en', 'auto'], 'auto');
    const source = optionalEnum(body, 'source', ['live_ws', 'upload_wav', 'manual', 'offline_sync'], 'manual');
    const segment = meetingService.addTranscriptSegment(actor!.orgId, params.id, {
      speakerLabel,
      text,
      startMs: typeof body.startMs === 'number' ? body.startMs : undefined,
      endMs: typeof body.endMs === 'number' ? body.endMs : undefined,
      language,
      isPartial: body.isPartial === true,
      source
    });
    deps.getWsGateway()?.broadcast(params.id, { type: 'transcript.segment', meetingId: params.id, segment });
    return segment;
  });
  router.register('PATCH', '/api/v1/meetings/:id/transcripts/:segmentId', async ({ actor, params, readJson }) => {
    assertPermission(actor!.role, 'transcript:write');
    const body = requireObject(await readJson());
    return meetingService.updateTranscriptSegment(actor!.orgId, params.id, params.segmentId, {
      speakerLabel: optionalString(body, 'speakerLabel', 80),
      text: optionalString(body, 'text', 5000),
      isHighlighted: typeof body.isHighlighted === 'boolean' ? body.isHighlighted : undefined,
      highlightNote: body.highlightNote === null ? null : optionalString(body, 'highlightNote', 300)
    });
  });

  // --- Summaries & Chapters ---
  router.register('GET', '/api/v1/meetings/:id/summary', ({ actor, params }) => {
    assertPermission(actor!.role, 'meeting:read');
    return meetingService.getSummary(actor!.orgId, params.id);
  });
  router.register('POST', '/api/v1/meetings/:id/summary/generate', async ({ actor, params, readJson }) => {
    assertPermission(actor!.role, 'intelligence:write');
    const body = requireObject(await readJson());
    return meetingService.generateSummary(actor!.orgId, params.id, body.useRedacted === true);
  });
  router.register('GET', '/api/v1/meetings/:id/chapters', ({ actor, params }) => {
    assertPermission(actor!.role, 'meeting:read');
    return meetingService.getSummary(actor!.orgId, params.id)?.chapters ?? [];
  });

  // --- Decisions ---
  router.register('GET', '/api/v1/decisions', ({ actor, url }) => {
    assertPermission(actor!.role, 'meeting:read');
    return meetingService.listDecisions(actor!.orgId, {
      meetingId: url.searchParams.get('meetingId') ?? undefined,
      projectId: url.searchParams.get('projectId') ?? undefined
    });
  });
  router.register('POST', '/api/v1/meetings/:id/decisions', async ({ actor, params, readJson }) => {
    assertPermission(actor!.role, 'intelligence:write');
    const body = requireObject(await readJson());
    return meetingService.createDecision(actor!.orgId, params.id, {
      title: requireString(body, 'title', { min: 2, max: 300 }),
      rationale: optionalString(body, 'rationale', 2000),
      ownerName: optionalString(body, 'ownerName', 80),
      status: optionalEnum(body, 'status', ['proposed', 'approved', 'superseded', 'reverted'], 'approved'),
      effectiveDate: optionalString(body, 'effectiveDate', 32) ?? null
    });
  });
  router.register('POST', '/api/v1/meetings/:id/decisions/extract', ({ actor, params }) => {
    assertPermission(actor!.role, 'intelligence:write');
    return meetingService.extractAndStoreDecisions(actor!.orgId, params.id);
  });
  router.register('PATCH', '/api/v1/decisions/:id', async ({ actor, params, readJson }) => {
    assertPermission(actor!.role, 'intelligence:write');
    const body = requireObject(await readJson());
    return meetingService.updateDecision(actor!.orgId, params.id, {
      title: optionalString(body, 'title', 300),
      rationale: optionalString(body, 'rationale', 2000),
      ownerName: optionalString(body, 'ownerName', 80),
      status: optionalEnum(body, 'status', ['proposed', 'approved', 'superseded', 'reverted']),
      effectiveDate: body.effectiveDate === null ? null : optionalString(body, 'effectiveDate', 32)
    });
  });
  router.register('DELETE', '/api/v1/decisions/:id', ({ actor, params }) => {
    assertPermission(actor!.role, 'intelligence:write');
    meetingService.deleteDecision(actor!.orgId, params.id);
    return { deleted: true, id: params.id };
  });

  // --- Action Items ---
  router.register('GET', '/api/v1/action-items', ({ actor, url }) => {
    assertPermission(actor!.role, 'meeting:read');
    return meetingService.listActionItems(actor!.orgId, {
      meetingId: url.searchParams.get('meetingId') ?? undefined,
      projectId: url.searchParams.get('projectId') ?? undefined,
      status: url.searchParams.get('status') ?? undefined
    });
  });
  router.register('POST', '/api/v1/meetings/:id/action-items', async ({ actor, params, readJson }) => {
    assertPermission(actor!.role, 'intelligence:write');
    const body = requireObject(await readJson());
    return meetingService.createActionItem(actor!.orgId, params.id, {
      title: requireString(body, 'title', { min: 2, max: 300 }),
      assigneeName: optionalString(body, 'assigneeName', 80),
      dueDateIso: optionalString(body, 'dueDateIso', 32) ?? null,
      priority: optionalEnum(body, 'priority', ['low', 'medium', 'high', 'urgent'], 'medium')
    });
  });
  router.register('POST', '/api/v1/meetings/:id/action-items/extract', ({ actor, params }) => {
    assertPermission(actor!.role, 'intelligence:write');
    return meetingService.extractAndStoreActionItems(actor!.orgId, params.id);
  });
  router.register('PATCH', '/api/v1/action-items/:id', async ({ actor, params, readJson }) => {
    assertPermission(actor!.role, 'intelligence:write');
    const body = requireObject(await readJson());
    return meetingService.updateActionItem(actor!.orgId, params.id, {
      title: optionalString(body, 'title', 300),
      assigneeName: optionalString(body, 'assigneeName', 80),
      status: optionalEnum(body, 'status', ['open', 'in_progress', 'done', 'blocked']),
      priority: optionalEnum(body, 'priority', ['low', 'medium', 'high', 'urgent']),
      dueDateIso: body.dueDateIso === null ? null : optionalString(body, 'dueDateIso', 32)
    });
  });
  router.register('DELETE', '/api/v1/action-items/:id', ({ actor, params }) => {
    assertPermission(actor!.role, 'intelligence:write');
    meetingService.deleteActionItem(actor!.orgId, params.id);
    return { deleted: true, id: params.id };
  });
  router.register('POST', '/api/v1/action-items/:id/dispatch', async ({ actor, params, readJson }) => {
    assertPermission(actor!.role, 'intelligence:write');
    const body = requireObject(await readJson());
    return enterpriseService.dispatchActionItemWebhook(
      actor!.orgId,
      params.id,
      optionalString(body, 'integrationId', 64)
    );
  });

  // --- Projects & Memory ---
  router.register('GET', '/api/v1/projects', ({ actor }) => {
    assertPermission(actor!.role, 'project:read');
    return enterpriseService.listProjects(actor!.orgId);
  });
  router.register('POST', '/api/v1/projects', async ({ actor, readJson }) => {
    assertPermission(actor!.role, 'project:write');
    const body = requireObject(await readJson());
    return enterpriseService.createProject(actor!.orgId, actor!.userId, {
      name: requireString(body, 'name', { min: 2, max: 120 }),
      code: requireString(body, 'code', { min: 2, max: 16 }),
      description: optionalString(body, 'description', 1000)
    });
  });
  router.register('GET', '/api/v1/projects/:id', ({ actor, params }) => {
    assertPermission(actor!.role, 'project:read');
    return enterpriseService.getProject(actor!.orgId, params.id);
  });
  router.register('GET', '/api/v1/projects/:id/memory', ({ actor, params }) => {
    assertPermission(actor!.role, 'project:read');
    return enterpriseService.getProjectMemory(actor!.orgId, params.id);
  });

  // --- Conflicts ---
  router.register('GET', '/api/v1/conflicts', ({ actor, url }) => {
    assertPermission(actor!.role, 'meeting:read');
    return enterpriseService.listConflicts(actor!.orgId, {
      projectId: url.searchParams.get('projectId') ?? undefined,
      status: url.searchParams.get('status') ?? undefined
    });
  });
  router.register('POST', '/api/v1/conflicts/detect', async ({ actor, readJson }) => {
    assertPermission(actor!.role, 'intelligence:write');
    const body = requireObject(await readJson());
    return enterpriseService.detectAndSaveConflicts(actor!.orgId, optionalString(body, 'projectId', 64));
  });
  router.register('PATCH', '/api/v1/conflicts/:id', async ({ actor, params, readJson }) => {
    assertPermission(actor!.role, 'intelligence:write');
    const body = requireObject(await readJson());
    return enterpriseService.updateConflict(actor!.orgId, params.id, {
      status: optionalEnum(body, 'status', ['open', 'resolved', 'dismissed']),
      resolutionNote: optionalString(body, 'resolutionNote', 1000)
    });
  });

  // --- Search & EVIA ---
  router.register('GET', '/api/v1/search', ({ actor, url }) => {
    assertPermission(actor!.role, 'meeting:read');
    const q = (url.searchParams.get('q') ?? '').trim();
    if (!q) throw new ApiError(400, 'VALIDATION_ERROR', "Query parameter 'q' is required");
    return meetingService.searchAcrossOrg(actor!.orgId, q, {
      projectId: url.searchParams.get('projectId') ?? undefined,
      language: url.searchParams.get('language') ?? undefined
    });
  });

  router.register('POST', '/api/v1/evia/ask', async ({ actor, readJson }) => {
    assertPermission(actor!.role, 'evia:query');
    const body = requireObject(await readJson());
    return enterpriseService.askEvia(actor!.orgId, actor!.userId, {
      question: requireString(body, 'question', { min: 2, max: 1000 }),
      meetingId: optionalString(body, 'meetingId', 64),
      projectId: optionalString(body, 'projectId', 64)
    });
  });
  router.register('GET', '/api/v1/evia/missed-meeting/:meetingId', async ({ actor, params }) => {
    assertPermission(actor!.role, 'evia:query');
    let summary = meetingService.getSummary(actor!.orgId, params.meetingId);
    if (!summary) {
      summary = await meetingService.generateSummary(actor!.orgId, params.meetingId);
    }
    return {
      meetingId: params.meetingId,
      missedMeetingBrief: summary.missedMeetingBrief,
      keyPoints: summary.keyPoints,
      decisions: meetingService.listDecisions(actor!.orgId, { meetingId: params.meetingId }),
      actionItems: meetingService.listActionItems(actor!.orgId, { meetingId: params.meetingId })
    };
  });
  router.register('GET', '/api/v1/evia/conversations', ({ actor }) => {
    assertPermission(actor!.role, 'evia:query');
    return enterpriseService.listEviaHistory(actor!.orgId);
  });

  // --- Analytics & Notifications ---
  router.register('GET', '/api/v1/analytics/overview', ({ actor }) => {
    assertPermission(actor!.role, 'meeting:read');
    return enterpriseService.getAnalyticsOverview(actor!.orgId);
  });
  router.register('GET', '/api/v1/analytics/meetings/:id', ({ actor, params }) => {
    assertPermission(actor!.role, 'meeting:read');
    return enterpriseService.getMeetingAnalytics(actor!.orgId, params.id);
  });
  router.register('GET', '/api/v1/notifications', ({ actor }) => enterpriseService.listNotifications(actor!.orgId, actor!.userId));
  router.register('PATCH', '/api/v1/notifications/:id/read', ({ actor, params }) =>
    enterpriseService.markNotificationRead(actor!.orgId, actor!.userId, params.id)
  );
  router.register('POST', '/api/v1/notifications/read-all', ({ actor }) =>
    enterpriseService.markAllNotificationsRead(actor!.orgId, actor!.userId)
  );

  // --- Integrations ---
  router.register('GET', '/api/v1/integrations', ({ actor }) => {
    assertPermission(actor!.role, 'meeting:read');
    return enterpriseService.listIntegrations(actor!.orgId);
  });
  router.register('POST', '/api/v1/integrations', async ({ actor, readJson }) => {
    assertPermission(actor!.role, 'integration:manage');
    const body = requireObject(await readJson());
    return enterpriseService.createIntegration(actor!.orgId, {
      provider: optionalEnum(body, 'provider', ['google_calendar', 'slack', 'jira', 'azure_devops', 'webhook'], 'webhook')!,
      name: requireString(body, 'name', { min: 2, max: 80 }),
      webhookUrl: optionalString(body, 'webhookUrl', 500) ?? null,
      enabled: body.enabled === true
    });
  });
  router.register('PATCH', '/api/v1/integrations/:id', async ({ actor, params, readJson }) => {
    assertPermission(actor!.role, 'integration:manage');
    const body = requireObject(await readJson());
    return enterpriseService.updateIntegration(actor!.orgId, params.id, {
      name: optionalString(body, 'name', 80),
      webhookUrl: body.webhookUrl === null ? null : optionalString(body, 'webhookUrl', 500),
      enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined
    });
  });
  router.register('DELETE', '/api/v1/integrations/:id', ({ actor, params }) => {
    assertPermission(actor!.role, 'integration:manage');
    enterpriseService.deleteIntegration(actor!.orgId, params.id);
    return { deleted: true, id: params.id };
  });
  router.register('POST', '/api/v1/integrations/:id/test', ({ actor, params }) => {
    assertPermission(actor!.role, 'integration:manage');
    return enterpriseService.testIntegration(actor!.orgId, params.id);
  });

  // --- Privacy ---
  router.register('GET', '/api/v1/privacy/settings', ({ actor }) => {
    const org = authService.getOrgById(actor!.orgId);
    return {
      retentionDays: org.retentionDays,
      autoRedactPii: org.autoRedactPii,
      defaultLanguage: org.defaultLanguage
    };
  });
  router.register('PATCH', '/api/v1/privacy/settings', async ({ actor, readJson }) => {
    assertPermission(actor!.role, 'privacy:manage');
    const body = requireObject(await readJson());
    return enterpriseService.updateOrgSettings(
      actor!.orgId,
      {
        retentionDays: typeof body.retentionDays === 'number' ? Math.max(1, Math.min(3650, body.retentionDays)) : undefined,
        autoRedactPii: typeof body.autoRedactPii === 'boolean' ? body.autoRedactPii : undefined
      },
      actor!.userId,
      actor!.email
    );
  });
  router.register('POST', '/api/v1/privacy/redact/:meetingId', ({ actor, params }) => {
    assertPermission(actor!.role, 'privacy:manage');
    return meetingService.redactMeetingPii(actor!.orgId, params.meetingId, actor!.userId, actor!.email);
  });
  router.register('POST', '/api/v1/privacy/export-my-data', ({ actor }) => {
    const user = authService.getUserById(actor!.userId);
    const org = authService.getOrgById(actor!.orgId);
    const meetings = meetingService.listMeetings(actor!.orgId);
    auditService.record({
      orgId: actor!.orgId,
      actorUserId: actor!.userId,
      actorEmail: actor!.email,
      action: 'privacy.export_data',
      resourceType: 'user',
      resourceId: actor!.userId
    });
    return { exportedAt: new Date().toISOString(), user, organization: org, meetingsCount: meetings.length, meetings };
  });
  router.register('DELETE', '/api/v1/privacy/purge-meeting/:meetingId', ({ actor, params }) => {
    assertPermission(actor!.role, 'privacy:manage');
    meetingService.deleteMeeting(actor!.orgId, params.meetingId, actor!.userId, actor!.email);
    return { purged: true, meetingId: params.meetingId };
  });

  // --- Devices ---
  router.register('GET', '/api/v1/devices', ({ actor }) => enterpriseService.listDevices(actor!.orgId));
  router.register('POST', '/api/v1/devices', async ({ actor, readJson }) => {
    assertPermission(actor!.role, 'device:manage');
    const body = requireObject(await readJson());
    return enterpriseService.registerDevice(actor!.orgId, actor!.userId, {
      name: requireString(body, 'name', { min: 1, max: 100 }),
      platform: optionalEnum(body, 'platform', ['web', 'windows', 'macos', 'linux'], 'web')!,
      appVersion: optionalString(body, 'appVersion', 32),
      micLabel: optionalString(body, 'micLabel', 120)
    });
  });
  router.register('PATCH', '/api/v1/devices/:id', async ({ actor, params, readJson }) => {
    assertPermission(actor!.role, 'device:manage');
    const body = requireObject(await readJson());
    return enterpriseService.updateDevice(actor!.orgId, params.id, {
      name: optionalString(body, 'name', 100),
      micLabel: optionalString(body, 'micLabel', 120),
      trusted: typeof body.trusted === 'boolean' ? body.trusted : undefined
    });
  });
  router.register('DELETE', '/api/v1/devices/:id', ({ actor, params }) => {
    assertPermission(actor!.role, 'device:manage');
    enterpriseService.deleteDevice(actor!.orgId, params.id);
    return { deleted: true, id: params.id };
  });

  // --- Administration ---
  router.register('GET', '/api/v1/admin/audit-logs', ({ actor, url }) => {
    assertPermission(actor!.role, 'org:admin');
    const limit = Number(url.searchParams.get('limit') ?? 100);
    return auditService.listForOrg(actor!.orgId, limit);
  });
  router.register('GET', '/api/v1/admin/health', ({ actor }) => {
    assertPermission(actor!.role, 'org:admin');
    return {
      status: 'healthy',
      sttProvider: config.sttProvider,
      aiProvider: config.aiProvider,
      uptimeSeconds: Math.round(process.uptime())
    };
  });
  router.register('GET', '/api/v1/admin/retention', ({ actor }) => {
    assertPermission(actor!.role, 'org:admin');
    const org = authService.getOrgById(actor!.orgId);
    return { retentionDays: org.retentionDays, autoRedactPii: org.autoRedactPii };
  });
  router.register('PATCH', '/api/v1/admin/retention', async ({ actor, readJson }) => {
    assertPermission(actor!.role, 'org:admin');
    const body = requireObject(await readJson());
    if (typeof body.retentionDays !== 'number' || body.retentionDays < 1 || body.retentionDays > 3650) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'retentionDays must be between 1 and 3650');
    }
    return enterpriseService.updateOrgSettings(
      actor!.orgId,
      { retentionDays: body.retentionDays },
      actor!.userId,
      actor!.email
    );
  });
  router.register('POST', '/api/v1/admin/retention/sweep', ({ actor }) => {
    assertPermission(actor!.role, 'org:admin');
    return retentionWorker.runSweep();
  });
}
