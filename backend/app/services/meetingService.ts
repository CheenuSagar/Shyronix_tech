import type { DatabaseSync } from 'node:sqlite';
import type {
  ActionItem,
  Decision,
  LanguageTag,
  Meeting,
  MeetingSummary,
  TranscriptSegment
} from '../../../packages/shared-types/src/index.ts';
import type { IntelligenceEngine } from '../ai/intelligenceEngine.ts';
import { ApiError } from '../core/errors.ts';
import type { RecordingService } from '../recording/recordingService.ts';
import { generateId } from '../security/crypto.ts';
import { assertTenantAccess } from '../security/rbac.ts';
import { redactSensitiveInfo } from '../speech/piiRedactor.ts';
import { detectLanguageTag } from '../speech/sttPipeline.ts';
import type { AuditService } from './auditService.ts';
import { buildPdfBuffer } from './pdfExporter.ts';

export class MeetingService {
  private readonly db: DatabaseSync;
  private readonly intelligence: IntelligenceEngine;
  private readonly recordingService: RecordingService;
  private readonly audit: AuditService;

  constructor(deps: {
    db: DatabaseSync;
    intelligence: IntelligenceEngine;
    recordingService: RecordingService;
    audit: AuditService;
  }) {
    this.db = deps.db;
    this.intelligence = deps.intelligence;
    this.recordingService = deps.recordingService;
    this.audit = deps.audit;
  }

  listMeetings(orgId: string, opts: { projectId?: string; status?: string; limit?: number } = {}): Meeting[] {
    let sql = `SELECT id, org_id as orgId, project_id as projectId, title, agenda, status, language,
                      created_by as createdBy, participants_json as participantsJson,
                      started_at as startedAt, ended_at as endedAt, duration_ms as durationMs,
                      is_redacted as isRedacted, share_token as shareToken, invite_token as inviteToken,
                      created_at as createdAt, updated_at as updatedAt
               FROM meetings WHERE org_id = ?`;
    const params: Array<string | number> = [orgId];

    if (opts.projectId) {
      sql += ' AND project_id = ?';
      params.push(opts.projectId);
    }
    if (opts.status) {
      sql += ' AND status = ?';
      params.push(opts.status);
    }
    sql += ' ORDER BY created_at DESC LIMIT ?';
    params.push(Math.min(200, Math.max(1, opts.limit ?? 50)));

    const rows = this.db.prepare(sql).all(...params) as Array<
      Omit<Meeting, 'participants' | 'isRedacted'> & { participantsJson: string; isRedacted: number }
    >;

    return rows.map((r) => ({
      id: r.id,
      orgId: r.orgId,
      projectId: r.projectId,
      title: r.title,
      agenda: r.agenda,
      status: r.status,
      language: r.language,
      createdBy: r.createdBy,
      participants: JSON.parse(r.participantsJson || '[]'),
      startedAt: r.startedAt,
      endedAt: r.endedAt,
      durationMs: r.durationMs,
      isRedacted: Boolean(r.isRedacted),
      shareToken: r.shareToken ?? null,
      inviteToken: r.inviteToken ?? null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt
    }));
  }

  getMeeting(orgId: string, meetingId: string): Meeting {
    const r = this.db
      .prepare(
        `SELECT id, org_id as orgId, project_id as projectId, title, agenda, status, language,
                created_by as createdBy, participants_json as participantsJson,
                started_at as startedAt, ended_at as endedAt, duration_ms as durationMs,
                is_redacted as isRedacted, share_token as shareToken, invite_token as inviteToken,
                created_at as createdAt, updated_at as updatedAt
         FROM meetings WHERE id = ?`
      )
      .get(meetingId) as
      | (Omit<Meeting, 'participants' | 'isRedacted'> & { participantsJson: string; isRedacted: number })
      | undefined;

    if (!r) {
      throw new ApiError(404, 'MEETING_NOT_FOUND', `Meeting '${meetingId}' not found`);
    }
    assertTenantAccess(r.orgId, orgId);

    return {
      id: r.id,
      orgId: r.orgId,
      projectId: r.projectId,
      title: r.title,
      agenda: r.agenda,
      status: r.status,
      language: r.language,
      createdBy: r.createdBy,
      participants: JSON.parse(r.participantsJson || '[]'),
      startedAt: r.startedAt,
      endedAt: r.endedAt,
      durationMs: r.durationMs,
      isRedacted: Boolean(r.isRedacted),
      shareToken: r.shareToken ?? null,
      inviteToken: r.inviteToken ?? null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt
    };
  }

  enableInviteLink(orgId: string, meetingId: string, userId: string, userEmail: string): { inviteToken: string } {
    const meeting = this.getMeeting(orgId, meetingId);
    const token = meeting.inviteToken ?? generateId('inv');
    if (!meeting.inviteToken) {
      this.db
        .prepare('UPDATE meetings SET invite_token = ?, updated_at = ? WHERE id = ? AND org_id = ?')
        .run(token, new Date().toISOString(), meetingId, orgId);
      this.audit.record({
        orgId,
        actorUserId: userId,
        actorEmail: userEmail,
        action: 'meeting.invite_enabled',
        resourceType: 'meeting',
        resourceId: meetingId
      });
    }
    return { inviteToken: token };
  }

  revokeInviteLink(orgId: string, meetingId: string, userId: string, userEmail: string): void {
    this.getMeeting(orgId, meetingId);
    this.db
      .prepare('UPDATE meetings SET invite_token = NULL, updated_at = ? WHERE id = ? AND org_id = ?')
      .run(new Date().toISOString(), meetingId, orgId);
    this.audit.record({
      orgId,
      actorUserId: userId,
      actorEmail: userEmail,
      action: 'meeting.invite_revoked',
      resourceType: 'meeting',
      resourceId: meetingId
    });
  }

  getMeetingByInviteToken(inviteToken: string): {
    id: string;
    orgId: string;
    title: string;
    agenda: string;
    language: LanguageTag;
    status: Meeting['status'];
  } {
    const row = this.db
      .prepare(
        `SELECT id, org_id as orgId, title, agenda, language, status
         FROM meetings WHERE invite_token = ?`
      )
      .get(inviteToken) as
      | { id: string; orgId: string; title: string; agenda: string; language: LanguageTag; status: Meeting['status'] }
      | undefined;
    if (!row) {
      throw new ApiError(404, 'INVITE_NOT_FOUND', 'Video call invite link is invalid or has been revoked');
    }
    return row;
  }

  enableShareLink(orgId: string, meetingId: string, userId: string, userEmail: string): { shareToken: string } {
    const meeting = this.getMeeting(orgId, meetingId);
    const token = meeting.shareToken ?? generateId('shr');
    if (!meeting.shareToken) {
      this.db
        .prepare('UPDATE meetings SET share_token = ?, updated_at = ? WHERE id = ? AND org_id = ?')
        .run(token, new Date().toISOString(), meetingId, orgId);
      this.audit.record({
        orgId,
        actorUserId: userId,
        actorEmail: userEmail,
        action: 'meeting.share_enabled',
        resourceType: 'meeting',
        resourceId: meetingId
      });
    }
    return { shareToken: token };
  }

  revokeShareLink(orgId: string, meetingId: string, userId: string, userEmail: string): void {
    this.getMeeting(orgId, meetingId);
    this.db
      .prepare('UPDATE meetings SET share_token = NULL, updated_at = ? WHERE id = ? AND org_id = ?')
      .run(new Date().toISOString(), meetingId, orgId);
    this.audit.record({
      orgId,
      actorUserId: userId,
      actorEmail: userEmail,
      action: 'meeting.share_revoked',
      resourceType: 'meeting',
      resourceId: meetingId
    });
  }

  getPublicSharedMeeting(shareToken: string) {
    const row = this.db
      .prepare(
        `SELECT id, org_id as orgId, title, agenda, status, language, duration_ms as durationMs,
                is_redacted as isRedacted, created_at as createdAt
         FROM meetings WHERE share_token = ?`
      )
      .get(shareToken) as
      | {
          id: string;
          orgId: string;
          title: string;
          agenda: string;
          status: string;
          language: LanguageTag;
          durationMs: number;
          isRedacted: number;
          createdAt: string;
        }
      | undefined;

    if (!row) {
      throw new ApiError(404, 'SHARE_NOT_FOUND', 'Shared meeting link is invalid or has been revoked');
    }

    const summary = this.getSummary(row.orgId, row.id);
    const decisions = this.listDecisions(row.orgId, { meetingId: row.id });
    const actionItems = this.listActionItems(row.orgId, { meetingId: row.id });
    // Always serve redacted text on public share links for privacy safety
    const segments = this.listTranscriptSegments(row.orgId, row.id).map((s) => ({
      id: s.id,
      sequence: s.sequence,
      speakerLabel: s.speakerLabel,
      startMs: s.startMs,
      endMs: s.endMs,
      text: s.redactedText,
      language: s.language,
      isHighlighted: s.isHighlighted,
      highlightNote: s.highlightNote
    }));

    return {
      meeting: {
        id: row.id,
        title: row.title,
        agenda: row.agenda,
        status: row.status,
        language: row.language,
        durationMs: row.durationMs,
        createdAt: row.createdAt
      },
      summary,
      decisions,
      actionItems,
      transcript: segments
    };
  }

  createMeeting(
    orgId: string,
    userId: string,
    userEmail: string,
    input: {
      title: string;
      agenda?: string;
      projectId?: string | null;
      language?: LanguageTag;
      participants?: string[];
    }
  ): Meeting {
    const now = new Date().toISOString();
    const id = generateId('mtg');

    if (input.projectId) {
      const proj = this.db
        .prepare('SELECT org_id as orgId FROM projects WHERE id = ?')
        .get(input.projectId) as { orgId: string } | undefined;
      if (!proj) throw new ApiError(404, 'PROJECT_NOT_FOUND', 'Linked project not found');
      assertTenantAccess(proj.orgId, orgId);
    }

    this.db
      .prepare(
        `INSERT INTO meetings (id, org_id, project_id, title, agenda, status, language, created_by, participants_json, started_at, ended_at, duration_ms, is_redacted, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'scheduled', ?, ?, ?, NULL, NULL, 0, 0, ?, ?)`
      )
      .run(
        id,
        orgId,
        input.projectId ?? null,
        input.title,
        input.agenda ?? '',
        input.language ?? 'hi-en',
        userId,
        JSON.stringify(input.participants ?? []),
        now,
        now
      );

    this.audit.record({
      orgId,
      actorUserId: userId,
      actorEmail: userEmail,
      action: 'meeting.create',
      resourceType: 'meeting',
      resourceId: id
    });

    return this.getMeeting(orgId, id);
  }

  updateMeeting(
    orgId: string,
    meetingId: string,
    patch: {
      title?: string;
      agenda?: string;
      status?: Meeting['status'];
      language?: LanguageTag;
      participants?: string[];
      startedAt?: string | null;
      endedAt?: string | null;
      durationMs?: number;
      isRedacted?: boolean;
    }
  ): Meeting {
    const existing = this.getMeeting(orgId, meetingId);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE meetings
         SET title = ?, agenda = ?, status = ?, language = ?, participants_json = ?,
             started_at = ?, ended_at = ?, duration_ms = ?, is_redacted = ?, updated_at = ?
         WHERE id = ? AND org_id = ?`
      )
      .run(
        patch.title ?? existing.title,
        patch.agenda ?? existing.agenda,
        patch.status ?? existing.status,
        patch.language ?? existing.language,
        JSON.stringify(patch.participants ?? existing.participants),
        patch.startedAt !== undefined ? patch.startedAt : existing.startedAt,
        patch.endedAt !== undefined ? patch.endedAt : existing.endedAt,
        patch.durationMs ?? existing.durationMs,
        patch.isRedacted !== undefined ? (patch.isRedacted ? 1 : 0) : existing.isRedacted ? 1 : 0,
        now,
        meetingId,
        orgId
      );
    return this.getMeeting(orgId, meetingId);
  }

  deleteMeeting(orgId: string, meetingId: string, userId: string, userEmail: string): void {
    this.getMeeting(orgId, meetingId);
    this.recordingService.purgeFilesForMeeting(orgId, meetingId);
    this.db.prepare('DELETE FROM meetings WHERE id = ? AND org_id = ?').run(meetingId, orgId);
    this.audit.record({
      orgId,
      actorUserId: userId,
      actorEmail: userEmail,
      action: 'meeting.delete',
      resourceType: 'meeting',
      resourceId: meetingId
    });
  }

  addTranscriptSegment(
    orgId: string,
    meetingId: string,
    input: {
      speakerLabel: string;
      speakerConfidence?: number;
      startMs?: number;
      endMs?: number;
      text: string;
      language?: LanguageTag;
      isPartial?: boolean;
      isHighlighted?: boolean;
      highlightNote?: string | null;
      source?: TranscriptSegment['source'];
    }
  ): TranscriptSegment {
    const meeting = this.getMeeting(orgId, meetingId);
    const now = new Date().toISOString();
    const id = generateId('seg');

    const seqRow = this.db
      .prepare('SELECT COALESCE(MAX(sequence), 0) as maxSeq FROM transcript_segments WHERE meeting_id = ?')
      .get(meetingId) as { maxSeq: number };
    const sequence = seqRow.maxSeq + 1;

    const redaction = redactSensitiveInfo(input.text);
    const detectedLang = input.language && input.language !== 'auto' ? input.language : detectLanguageTag(input.text);
    const startMs = input.startMs ?? (sequence - 1) * 4000;
    const endMs = input.endMs ?? startMs + 3500;

    this.db
      .prepare(
        `INSERT INTO transcript_segments (id, org_id, meeting_id, sequence, speaker_label, speaker_confidence, start_ms, end_ms, text, redacted_text, language, has_pii, pii_types_json, is_partial, is_highlighted, highlight_note, source, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        orgId,
        meetingId,
        sequence,
        input.speakerLabel,
        input.speakerConfidence ?? 0.92,
        startMs,
        endMs,
        input.text,
        redaction.redactedText,
        detectedLang,
        redaction.hasPii ? 1 : 0,
        JSON.stringify(redaction.piiTypes),
        input.isPartial ? 1 : 0,
        input.isHighlighted ? 1 : 0,
        input.highlightNote ?? null,
        input.source ?? 'live_ws',
        now
      );

    if (endMs > meeting.durationMs) {
      this.db.prepare('UPDATE meetings SET duration_ms = ?, updated_at = ? WHERE id = ?').run(endMs, now, meetingId);
    }

    return this.getSegmentById(orgId, id);
  }

  listTranscriptSegments(orgId: string, meetingId: string, afterSequence = 0): TranscriptSegment[] {
    this.getMeeting(orgId, meetingId);
    const rows = this.db
      .prepare(
        `SELECT id, org_id as orgId, meeting_id as meetingId, sequence, speaker_label as speakerLabel,
                speaker_confidence as speakerConfidence, start_ms as startMs, end_ms as endMs,
                text, redacted_text as redactedText, language, has_pii as hasPii,
                pii_types_json as piiTypesJson, is_partial as isPartial,
                is_highlighted as isHighlighted, highlight_note as highlightNote,
                source, created_at as createdAt
         FROM transcript_segments
         WHERE org_id = ? AND meeting_id = ? AND sequence > ?
         ORDER BY sequence ASC`
      )
      .all(orgId, meetingId, afterSequence) as Array<
      Omit<TranscriptSegment, 'hasPii' | 'piiTypes' | 'isPartial' | 'isHighlighted'> & {
        hasPii: number;
        piiTypesJson: string;
        isPartial: number;
        isHighlighted: number;
      }
    >;

    return rows.map((r) => ({
      id: r.id,
      orgId: r.orgId,
      meetingId: r.meetingId,
      sequence: r.sequence,
      speakerLabel: r.speakerLabel,
      speakerConfidence: r.speakerConfidence,
      startMs: r.startMs,
      endMs: r.endMs,
      text: r.text,
      redactedText: r.redactedText,
      language: r.language,
      hasPii: Boolean(r.hasPii),
      piiTypes: JSON.parse(r.piiTypesJson || '[]'),
      isPartial: Boolean(r.isPartial),
      isHighlighted: Boolean(r.isHighlighted),
      highlightNote: r.highlightNote ?? null,
      source: r.source,
      createdAt: r.createdAt
    }));
  }

  updateTranscriptSegment(
    orgId: string,
    meetingId: string,
    segmentId: string,
    patch: { speakerLabel?: string; text?: string; isHighlighted?: boolean; highlightNote?: string | null }
  ): TranscriptSegment {
    const seg = this.getSegmentById(orgId, segmentId);
    if (seg.meetingId !== meetingId) {
      throw new ApiError(404, 'SEGMENT_NOT_FOUND', 'Transcript segment not found in this meeting');
    }
    const nextText = patch.text ?? seg.text;
    const redaction = redactSensitiveInfo(nextText);
    this.db
      .prepare(
        `UPDATE transcript_segments
         SET speaker_label = ?, text = ?, redacted_text = ?, has_pii = ?, pii_types_json = ?,
             is_highlighted = ?, highlight_note = ?
         WHERE id = ? AND org_id = ?`
      )
      .run(
        patch.speakerLabel ?? seg.speakerLabel,
        nextText,
        redaction.redactedText,
        redaction.hasPii ? 1 : 0,
        JSON.stringify(redaction.piiTypes),
        patch.isHighlighted !== undefined ? (patch.isHighlighted ? 1 : 0) : seg.isHighlighted ? 1 : 0,
        patch.highlightNote !== undefined ? patch.highlightNote : seg.highlightNote,
        segmentId,
        orgId
      );
    return this.getSegmentById(orgId, segmentId);
  }

  async generateSummary(orgId: string, meetingId: string, useRedacted = false): Promise<MeetingSummary> {
    const meeting = this.getMeeting(orgId, meetingId);
    const segments = this.listTranscriptSegments(orgId, meetingId);
    const generated = await this.intelligence.generateSummary(meeting.title, segments, useRedacted || meeting.isRedacted);
    const now = new Date().toISOString();
    const id = generateId('sum');

    this.db
      .prepare(
        `INSERT INTO meeting_summaries (id, org_id, meeting_id, overview, key_points_json, missed_meeting_brief, chapters_json, provider, model, generated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(meeting_id) DO UPDATE SET
           overview = excluded.overview,
           key_points_json = excluded.key_points_json,
           missed_meeting_brief = excluded.missed_meeting_brief,
           chapters_json = excluded.chapters_json,
           provider = excluded.provider,
           model = excluded.model,
           generated_at = excluded.generated_at`
      )
      .run(
        id,
        orgId,
        meetingId,
        generated.overview,
        JSON.stringify(generated.keyPoints),
        generated.missedMeetingBrief,
        JSON.stringify(generated.chapters),
        generated.provider,
        generated.model,
        now
      );

    return this.getSummary(orgId, meetingId)!;
  }

  getSummary(orgId: string, meetingId: string): MeetingSummary | null {
    this.getMeeting(orgId, meetingId);
    const row = this.db
      .prepare(
        `SELECT id, org_id as orgId, meeting_id as meetingId, overview,
                key_points_json as keyPointsJson, missed_meeting_brief as missedMeetingBrief,
                chapters_json as chaptersJson, provider, model, generated_at as generatedAt
         FROM meeting_summaries WHERE org_id = ? AND meeting_id = ?`
      )
      .get(orgId, meetingId) as
      | (Omit<MeetingSummary, 'keyPoints' | 'chapters'> & { keyPointsJson: string; chaptersJson: string })
      | undefined;

    if (!row) return null;
    return {
      id: row.id,
      orgId: row.orgId,
      meetingId: row.meetingId,
      overview: row.overview,
      keyPoints: JSON.parse(row.keyPointsJson || '[]'),
      missedMeetingBrief: row.missedMeetingBrief,
      chapters: JSON.parse(row.chaptersJson || '[]'),
      provider: row.provider,
      model: row.model,
      generatedAt: row.generatedAt
    };
  }

  extractAndStoreActionItems(orgId: string, meetingId: string): ActionItem[] {
    const meeting = this.getMeeting(orgId, meetingId);
    const segments = this.listTranscriptSegments(orgId, meetingId);
    const drafts = this.intelligence.extractActionItems(segments, meeting.isRedacted);
    const now = new Date().toISOString();

    const existingQuotes = new Set(
      this.listActionItems(orgId, { meetingId }).map((a) => a.evidenceQuote ?? a.title)
    );

    for (const d of drafts) {
      if (existingQuotes.has(d.evidenceQuote)) continue;
      this.db
        .prepare(
          `INSERT INTO action_items (id, org_id, meeting_id, project_id, title, assignee_name, due_date_iso, due_date_source_text, priority, status, evidence_segment_id, evidence_quote, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`
        )
        .run(
          generateId('act'),
          orgId,
          meetingId,
          meeting.projectId,
          d.title,
          d.assigneeName,
          d.dueDateIso,
          d.dueDateSourceText,
          d.priority,
          d.evidenceSegmentId,
          d.evidenceQuote,
          now,
          now
        );
    }

    return this.listActionItems(orgId, { meetingId });
  }

  extractAndStoreDecisions(orgId: string, meetingId: string): Decision[] {
    const meeting = this.getMeeting(orgId, meetingId);
    const segments = this.listTranscriptSegments(orgId, meetingId);
    const drafts = this.intelligence.extractDecisions(segments, meeting.isRedacted);
    const now = new Date().toISOString();

    const existingQuotes = new Set(
      this.listDecisions(orgId, { meetingId }).map((d) => d.evidenceQuote ?? d.title)
    );

    for (const d of drafts) {
      if (existingQuotes.has(d.evidenceQuote)) continue;
      this.db
        .prepare(
          `INSERT INTO decisions (id, org_id, meeting_id, project_id, title, rationale, owner_name, status, effective_date, evidence_segment_id, evidence_quote, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?)`
        )
        .run(
          generateId('dec'),
          orgId,
          meetingId,
          meeting.projectId,
          d.title,
          d.rationale,
          d.ownerName,
          d.effectiveDate,
          d.evidenceSegmentId,
          d.evidenceQuote,
          now,
          now
        );
    }

    return this.listDecisions(orgId, { meetingId });
  }

  listDecisions(orgId: string, opts: { meetingId?: string; projectId?: string } = {}): Decision[] {
    let sql = `SELECT id, org_id as orgId, meeting_id as meetingId, project_id as projectId, title, rationale,
                      owner_name as ownerName, status, effective_date as effectiveDate,
                      evidence_segment_id as evidenceSegmentId, evidence_quote as evidenceQuote,
                      created_at as createdAt, updated_at as updatedAt
               FROM decisions WHERE org_id = ?`;
    const params: string[] = [orgId];
    if (opts.meetingId) {
      sql += ' AND meeting_id = ?';
      params.push(opts.meetingId);
    }
    if (opts.projectId) {
      sql += ' AND project_id = ?';
      params.push(opts.projectId);
    }
    sql += ' ORDER BY created_at DESC';
    return this.db.prepare(sql).all(...params) as unknown as Decision[];
  }

  createDecision(
    orgId: string,
    meetingId: string,
    input: {
      title: string;
      rationale?: string;
      ownerName?: string;
      status?: Decision['status'];
      effectiveDate?: string | null;
      evidenceSegmentId?: string | null;
      evidenceQuote?: string | null;
    }
  ): Decision {
    const meeting = this.getMeeting(orgId, meetingId);
    const now = new Date().toISOString();
    const id = generateId('dec');
    this.db
      .prepare(
        `INSERT INTO decisions (id, org_id, meeting_id, project_id, title, rationale, owner_name, status, effective_date, evidence_segment_id, evidence_quote, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        orgId,
        meetingId,
        meeting.projectId,
        input.title,
        input.rationale ?? '',
        input.ownerName ?? 'Unassigned',
        input.status ?? 'approved',
        input.effectiveDate ?? null,
        input.evidenceSegmentId ?? null,
        input.evidenceQuote ?? null,
        now,
        now
      );
    return this.db
      .prepare(
        `SELECT id, org_id as orgId, meeting_id as meetingId, project_id as projectId, title, rationale,
                owner_name as ownerName, status, effective_date as effectiveDate,
                evidence_segment_id as evidenceSegmentId, evidence_quote as evidenceQuote,
                created_at as createdAt, updated_at as updatedAt
         FROM decisions WHERE id = ? AND org_id = ?`
      )
      .get(id, orgId) as unknown as Decision;
  }

  updateDecision(orgId: string, decisionId: string, patch: Partial<Pick<Decision, 'title' | 'status' | 'ownerName' | 'rationale' | 'effectiveDate'>>): Decision {
    const row = this.db.prepare('SELECT id, org_id as orgId, title, status, owner_name as ownerName, rationale, effective_date as effectiveDate FROM decisions WHERE id = ?').get(decisionId) as Decision | undefined;
    if (!row) throw new ApiError(404, 'DECISION_NOT_FOUND', 'Decision not found');
    assertTenantAccess(row.orgId, orgId);
    this.db
      .prepare(
        `UPDATE decisions SET title = ?, status = ?, owner_name = ?, rationale = ?, effective_date = ?, updated_at = ? WHERE id = ? AND org_id = ?`
      )
      .run(
        patch.title ?? row.title,
        patch.status ?? row.status,
        patch.ownerName ?? row.ownerName,
        patch.rationale ?? row.rationale,
        patch.effectiveDate !== undefined ? patch.effectiveDate : row.effectiveDate,
        new Date().toISOString(),
        decisionId,
        orgId
      );
    return this.db
      .prepare(
        `SELECT id, org_id as orgId, meeting_id as meetingId, project_id as projectId, title, rationale,
                owner_name as ownerName, status, effective_date as effectiveDate,
                evidence_segment_id as evidenceSegmentId, evidence_quote as evidenceQuote,
                created_at as createdAt, updated_at as updatedAt
         FROM decisions WHERE id = ?`
      )
      .get(decisionId) as unknown as Decision;
  }

  deleteDecision(orgId: string, decisionId: string): void {
    const row = this.db.prepare('SELECT org_id as orgId FROM decisions WHERE id = ?').get(decisionId) as { orgId: string } | undefined;
    if (!row) throw new ApiError(404, 'DECISION_NOT_FOUND', 'Decision not found');
    assertTenantAccess(row.orgId, orgId);
    this.db.prepare('DELETE FROM decisions WHERE id = ? AND org_id = ?').run(decisionId, orgId);
  }

  listActionItems(orgId: string, opts: { meetingId?: string; projectId?: string; status?: string } = {}): ActionItem[] {
    let sql = `SELECT id, org_id as orgId, meeting_id as meetingId, project_id as projectId, title,
                      assignee_name as assigneeName, due_date_iso as dueDateIso,
                      due_date_source_text as dueDateSourceText, priority, status,
                      evidence_segment_id as evidenceSegmentId, evidence_quote as evidenceQuote,
                      created_at as createdAt, updated_at as updatedAt
               FROM action_items WHERE org_id = ?`;
    const params: string[] = [orgId];
    if (opts.meetingId) {
      sql += ' AND meeting_id = ?';
      params.push(opts.meetingId);
    }
    if (opts.projectId) {
      sql += ' AND project_id = ?';
      params.push(opts.projectId);
    }
    if (opts.status) {
      sql += ' AND status = ?';
      params.push(opts.status);
    }
    sql += ' ORDER BY created_at DESC';
    return this.db.prepare(sql).all(...params) as unknown as ActionItem[];
  }

  createActionItem(
    orgId: string,
    meetingId: string,
    input: {
      title: string;
      assigneeName?: string;
      dueDateIso?: string | null;
      dueDateSourceText?: string | null;
      priority?: ActionItem['priority'];
    }
  ): ActionItem {
    const meeting = this.getMeeting(orgId, meetingId);
    const now = new Date().toISOString();
    const id = generateId('act');
    this.db
      .prepare(
        `INSERT INTO action_items (id, org_id, meeting_id, project_id, title, assignee_name, due_date_iso, due_date_source_text, priority, status, evidence_segment_id, evidence_quote, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', NULL, NULL, ?, ?)`
      )
      .run(
        id,
        orgId,
        meetingId,
        meeting.projectId,
        input.title,
        input.assigneeName ?? 'Unassigned',
        input.dueDateIso ?? null,
        input.dueDateSourceText ?? null,
        input.priority ?? 'medium',
        now,
        now
      );
    return this.db
      .prepare(
        `SELECT id, org_id as orgId, meeting_id as meetingId, project_id as projectId, title,
                assignee_name as assigneeName, due_date_iso as dueDateIso,
                due_date_source_text as dueDateSourceText, priority, status,
                evidence_segment_id as evidenceSegmentId, evidence_quote as evidenceQuote,
                created_at as createdAt, updated_at as updatedAt
         FROM action_items WHERE id = ?`
      )
      .get(id) as unknown as ActionItem;
  }

  updateActionItem(orgId: string, actionId: string, patch: Partial<Pick<ActionItem, 'title' | 'status' | 'priority' | 'assigneeName' | 'dueDateIso'>>): ActionItem {
    const row = this.db.prepare('SELECT id, org_id as orgId, title, status, priority, assignee_name as assigneeName, due_date_iso as dueDateIso FROM action_items WHERE id = ?').get(actionId) as ActionItem | undefined;
    if (!row) throw new ApiError(404, 'ACTION_ITEM_NOT_FOUND', 'Action item not found');
    assertTenantAccess(row.orgId, orgId);
    this.db
      .prepare(
        `UPDATE action_items SET title = ?, status = ?, priority = ?, assignee_name = ?, due_date_iso = ?, updated_at = ? WHERE id = ? AND org_id = ?`
      )
      .run(
        patch.title ?? row.title,
        patch.status ?? row.status,
        patch.priority ?? row.priority,
        patch.assigneeName ?? row.assigneeName,
        patch.dueDateIso !== undefined ? patch.dueDateIso : row.dueDateIso,
        new Date().toISOString(),
        actionId,
        orgId
      );
    return this.db
      .prepare(
        `SELECT id, org_id as orgId, meeting_id as meetingId, project_id as projectId, title,
                assignee_name as assigneeName, due_date_iso as dueDateIso,
                due_date_source_text as dueDateSourceText, priority, status,
                evidence_segment_id as evidenceSegmentId, evidence_quote as evidenceQuote,
                created_at as createdAt, updated_at as updatedAt
         FROM action_items WHERE id = ?`
      )
      .get(actionId) as unknown as ActionItem;
  }

  deleteActionItem(orgId: string, actionId: string): void {
    const row = this.db.prepare('SELECT org_id as orgId FROM action_items WHERE id = ?').get(actionId) as { orgId: string } | undefined;
    if (!row) throw new ApiError(404, 'ACTION_ITEM_NOT_FOUND', 'Action item not found');
    assertTenantAccess(row.orgId, orgId);
    this.db.prepare('DELETE FROM action_items WHERE id = ? AND org_id = ?').run(actionId, orgId);
  }

  redactMeetingPii(orgId: string, meetingId: string, userId: string, userEmail: string): { redactedSegments: number } {
    this.getMeeting(orgId, meetingId);
    const segments = this.listTranscriptSegments(orgId, meetingId);
    let count = 0;
    for (const seg of segments) {
      if (seg.hasPii && seg.text !== seg.redactedText) {
        this.db.prepare('UPDATE transcript_segments SET text = ? WHERE id = ? AND org_id = ?').run(seg.redactedText, seg.id, orgId);
        count += 1;
      }
    }
    this.db.prepare('UPDATE meetings SET is_redacted = 1, updated_at = ? WHERE id = ? AND org_id = ?').run(new Date().toISOString(), meetingId, orgId);
    this.audit.record({
      orgId,
      actorUserId: userId,
      actorEmail: userEmail,
      action: 'privacy.redact_meeting',
      resourceType: 'meeting',
      resourceId: meetingId,
      metadata: { redactedSegments: count }
    });
    return { redactedSegments: count };
  }

  exportMeeting(orgId: string, meetingId: string, format: 'markdown' | 'json' | 'txt' | 'pdf' = 'markdown') {
    const meeting = this.getMeeting(orgId, meetingId);
    const segments = this.listTranscriptSegments(orgId, meetingId);
    const summary = this.getSummary(orgId, meetingId);
    const decisions = this.listDecisions(orgId, { meetingId });
    const actionItems = this.listActionItems(orgId, { meetingId });
    const slug = meeting.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || meeting.id;

    if (format === 'json') {
      return {
        format: 'json',
        filename: `${slug}.json`,
        contentType: 'application/json',
        content: JSON.stringify({ meeting, summary, decisions, actionItems, transcript: segments }, null, 2)
      };
    }

    if (format === 'pdf') {
      const lines: string[] = [
        `Status: ${meeting.status} | Language: ${meeting.language} | Duration: ${Math.round(meeting.durationMs / 1000)}s`,
        '',
        'SUMMARY',
        summary?.overview ?? 'No summary generated.',
        '',
        'DECISIONS',
        ...(decisions.length ? decisions.map((d) => `- [${d.status}] ${d.title} (${d.ownerName})`) : ['- None']),
        '',
        'ACTION ITEMS',
        ...(actionItems.length
          ? actionItems.map((a) => `- [${a.status}] ${a.title} - ${a.assigneeName}${a.dueDateIso ? ` (Due ${a.dueDateIso})` : ''}`)
          : ['- None']),
        '',
        'TRANSCRIPT',
        ...(segments.length
          ? segments.map((s) => `${s.isHighlighted ? '[HIGHLIGHT] ' : ''}${s.speakerLabel}: ${meeting.isRedacted ? s.redactedText : s.text}`)
          : ['No transcript segments recorded.'])
      ];
      const pdfBuf = buildPdfBuffer(`VINXA LIVE - ${meeting.title}`, lines);
      return {
        format: 'pdf',
        filename: `${slug}.pdf`,
        contentType: 'application/pdf',
        content: lines.join('\n'),
        contentBase64: pdfBuf.toString('base64')
      };
    }

    if (format === 'txt') {
      const textBody = [
        `VINXA LIVE MEETING EXPORT: ${meeting.title}`,
        `Status: ${meeting.status} | Language: ${meeting.language}`,
        '',
        '--- SUMMARY ---',
        summary?.overview ?? 'No summary generated.',
        '',
        '--- TRANSCRIPT ---',
        ...segments.map((s) => `[${s.speakerLabel}] ${meeting.isRedacted ? s.redactedText : s.text}`)
      ].join('\n');
      return {
        format: 'txt',
        filename: `${slug}.txt`,
        contentType: 'text/plain',
        content: textBody
      };
    }

    const md = [
      `# ${meeting.title}`,
      '',
      `- **Status:** ${meeting.status}`,
      `- **Language:** ${meeting.language}`,
      `- **Duration:** ${Math.round(meeting.durationMs / 1000)}s`,
      '',
      '## AI Summary',
      summary?.overview ?? '_No summary generated yet._',
      '',
      ...(summary?.keyPoints?.length ? ['### Key Points', ...summary.keyPoints.map((k) => `- ${k}`), ''] : []),
      '## Decisions',
      ...(decisions.length ? decisions.map((d) => `- **[${d.status}]** ${d.title} *(Owner: ${d.ownerName})*`) : ['- None recorded']),
      '',
      '## Action Items',
      ...(actionItems.length
        ? actionItems.map((a) => `- [${a.status === 'done' ? 'x' : ' '}] ${a.title} — **${a.assigneeName}**${a.dueDateIso ? ` (Due: ${a.dueDateIso})` : ''}`)
        : ['- None recorded']),
      '',
      '## Transcript',
      ...(segments.length
        ? segments.map((s) => `- ${s.isHighlighted ? '★ ' : ''}**${s.speakerLabel}**: ${meeting.isRedacted ? s.redactedText : s.text}`)
        : ['_No transcript segments recorded._'])
    ].join('\n');

    return {
      format: 'markdown',
      filename: `${slug}.md`,
      contentType: 'text/markdown',
      content: md
    };
  }

  searchAcrossOrg(orgId: string, query: string, opts: { projectId?: string; language?: string } = {}) {
    const like = `%${query.trim()}%`;
    let segSql = `
      SELECT s.id as segmentId, s.meeting_id as meetingId, m.title as meetingTitle,
             s.speaker_label as speakerLabel, s.start_ms as startMs, s.language,
             CASE WHEN m.is_redacted = 1 THEN s.redacted_text ELSE s.text END as snippet
      FROM transcript_segments s
      JOIN meetings m ON m.id = s.meeting_id
      WHERE s.org_id = ? AND (s.text LIKE ? OR s.redacted_text LIKE ? OR m.title LIKE ?)
    `;
    const params: string[] = [orgId, like, like, like];
    if (opts.projectId) {
      segSql += ' AND m.project_id = ?';
      params.push(opts.projectId);
    }
    if (opts.language && opts.language !== 'all') {
      segSql += ' AND s.language = ?';
      params.push(opts.language);
    }
    segSql += ' ORDER BY s.created_at DESC LIMIT 40';

    const transcriptHits = this.db.prepare(segSql).all(...params);
    const meetingHits = this.db
      .prepare(
        `SELECT id, title, agenda, status, language, created_at as createdAt
         FROM meetings
         WHERE org_id = ? AND (title LIKE ? OR agenda LIKE ?)
         ORDER BY created_at DESC LIMIT 20`
      )
      .all(orgId, like, like);
    const decisionHits = this.db
      .prepare(
        `SELECT id, meeting_id as meetingId, title, status, owner_name as ownerName
         FROM decisions
         WHERE org_id = ? AND (title LIKE ? OR rationale LIKE ?)
         ORDER BY created_at DESC LIMIT 20`
      )
      .all(orgId, like, like);

    return { query, meetings: meetingHits, transcripts: transcriptHits, decisions: decisionHits };
  }

  private getSegmentById(orgId: string, segmentId: string): TranscriptSegment {
    const r = this.db
      .prepare(
        `SELECT id, org_id as orgId, meeting_id as meetingId, sequence, speaker_label as speakerLabel,
                speaker_confidence as speakerConfidence, start_ms as startMs, end_ms as endMs,
                text, redacted_text as redactedText, language, has_pii as hasPii,
                pii_types_json as piiTypesJson, is_partial as isPartial,
                is_highlighted as isHighlighted, highlight_note as highlightNote,
                source, created_at as createdAt
         FROM transcript_segments WHERE id = ? AND org_id = ?`
      )
      .get(segmentId, orgId) as
      | (Omit<TranscriptSegment, 'hasPii' | 'piiTypes' | 'isPartial' | 'isHighlighted'> & {
          hasPii: number;
          piiTypesJson: string;
          isPartial: number;
          isHighlighted: number;
        })
      | undefined;
    if (!r) throw new ApiError(404, 'SEGMENT_NOT_FOUND', 'Transcript segment not found');
    return {
      id: r.id,
      orgId: r.orgId,
      meetingId: r.meetingId,
      sequence: r.sequence,
      speakerLabel: r.speakerLabel,
      speakerConfidence: r.speakerConfidence,
      startMs: r.startMs,
      endMs: r.endMs,
      text: r.text,
      redactedText: r.redactedText,
      language: r.language,
      hasPii: Boolean(r.hasPii),
      piiTypes: JSON.parse(r.piiTypesJson || '[]'),
      isPartial: Boolean(r.isPartial),
      isHighlighted: Boolean(r.isHighlighted),
      highlightNote: r.highlightNote ?? null,
      source: r.source,
      createdAt: r.createdAt
    };
  }
}
