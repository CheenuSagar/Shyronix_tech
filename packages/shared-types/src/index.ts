// Shared domain types for VINXA LIVE (Backend, Web, Desktop)

export type OrgRole = 'owner' | 'admin' | 'member' | 'viewer';
export type MeetingStatus = 'scheduled' | 'recording' | 'paused' | 'processing' | 'completed' | 'failed';
export type LanguageTag = 'en-IN' | 'hi-IN' | 'hi-en' | 'auto';
export type DecisionStatus = 'proposed' | 'approved' | 'superseded' | 'reverted';
export type ActionItemStatus = 'open' | 'in_progress' | 'done' | 'blocked';
export type ActionPriority = 'low' | 'medium' | 'high' | 'urgent';
export type ConflictSeverity = 'low' | 'medium' | 'high';
export type ConflictStatus = 'open' | 'resolved' | 'dismissed';

export interface User {
  id: string;
  email: string;
  fullName: string;
  avatarColor: string;
  locale: string;
  createdAt: string;
  updatedAt: string;
}

export interface Organization {
  id: string;
  name: string;
  slug: string;
  plan: 'starter' | 'growth' | 'enterprise';
  retentionDays: number;
  autoRedactPii: boolean;
  defaultLanguage: LanguageTag;
  createdAt: string;
}

export interface OrgMembership {
  orgId: string;
  userId: string;
  role: OrgRole;
  joinedAt: string;
  user?: Pick<User, 'id' | 'email' | 'fullName' | 'avatarColor'>;
}

export interface Project {
  id: string;
  orgId: string;
  name: string;
  code: string;
  description: string;
  status: 'active' | 'archived';
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface Meeting {
  id: string;
  orgId: string;
  projectId: string | null;
  title: string;
  agenda: string;
  status: MeetingStatus;
  language: LanguageTag;
  createdBy: string;
  participants: string[];
  startedAt: string | null;
  endedAt: string | null;
  durationMs: number;
  isRedacted: boolean;
  shareToken: string | null;
  inviteToken: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RecordingMetadata {
  id: string;
  orgId: string;
  meetingId: string;
  deviceId: string | null;
  mimeType: string;
  sampleRateHz: number;
  channels: number;
  sizeBytes: number;
  durationMs: number;
  storageKey: string;
  checksumSha256: string;
  status: 'capturing' | 'uploaded' | 'processed' | 'deleted';
  createdAt: string;
}

export interface TranscriptSegment {
  id: string;
  orgId: string;
  meetingId: string;
  sequence: number;
  speakerLabel: string;
  speakerConfidence: number;
  startMs: number;
  endMs: number;
  text: string;
  redactedText: string;
  language: LanguageTag;
  hasPii: boolean;
  piiTypes: string[];
  isPartial: boolean;
  isHighlighted: boolean;
  highlightNote: string | null;
  source: 'live_ws' | 'upload_wav' | 'manual' | 'offline_sync';
  createdAt: string;
}

export interface MeetingChapter {
  id: string;
  title: string;
  startMs: number;
  endMs: number;
  summary: string;
  highlights: string[];
}

export interface MeetingSummary {
  id: string;
  orgId: string;
  meetingId: string;
  overview: string;
  keyPoints: string[];
  missedMeetingBrief: string;
  chapters: MeetingChapter[];
  provider: string;
  model: string;
  generatedAt: string;
}

export interface Decision {
  id: string;
  orgId: string;
  meetingId: string;
  projectId: string | null;
  title: string;
  rationale: string;
  ownerName: string;
  status: DecisionStatus;
  effectiveDate: string | null;
  evidenceSegmentId: string | null;
  evidenceQuote: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ActionItem {
  id: string;
  orgId: string;
  meetingId: string;
  projectId: string | null;
  title: string;
  assigneeName: string;
  dueDateIso: string | null;
  dueDateSourceText: string | null;
  priority: ActionPriority;
  status: ActionItemStatus;
  evidenceSegmentId: string | null;
  evidenceQuote: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConflictRecord {
  id: string;
  orgId: string;
  projectId: string | null;
  topic: string;
  description: string;
  severity: ConflictSeverity;
  status: ConflictStatus;
  sourceMeetingId: string;
  conflictingMeetingId: string;
  sourceEvidence: string;
  conflictingEvidence: string;
  resolutionNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EviaCitation {
  meetingId: string;
  meetingTitle: string;
  segmentId: string;
  speakerLabel: string;
  startMs: number;
  quote: string;
  relevanceScore: number;
}

export interface EviaAnswer {
  queryId: string;
  question: string;
  answer: string;
  confidence: number;
  citations: EviaCitation[];
  provider: string;
  createdAt: string;
}

export interface NotificationItem {
  id: string;
  orgId: string;
  userId: string;
  type: 'meeting_completed' | 'action_assigned' | 'conflict_detected' | 'pii_redacted' | 'system';
  title: string;
  body: string;
  linkPath: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface IntegrationConfig {
  id: string;
  orgId: string;
  provider: 'google_calendar' | 'slack' | 'jira' | 'azure_devops' | 'webhook';
  name: string;
  enabled: boolean;
  webhookUrlMasked: string | null;
  status: 'configured' | 'requires_credentials' | 'error';
  lastTestedAt: string | null;
  createdAt: string;
}

export interface DeviceRecord {
  id: string;
  orgId: string;
  userId: string;
  name: string;
  platform: 'web' | 'windows' | 'macos' | 'linux';
  appVersion: string;
  micLabel: string;
  trusted: boolean;
  lastSeenAt: string;
  createdAt: string;
}

export interface AuditLogEntry {
  id: string;
  orgId: string;
  actorUserId: string;
  actorEmail: string;
  action: string;
  resourceType: string;
  resourceId: string;
  metadataJson: string;
  ipAddress: string;
  createdAt: string;
}

export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    requestId: string;
    details?: Array<{ field?: string; message: string }>;
  };
}
