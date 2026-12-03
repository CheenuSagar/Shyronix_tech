export function buildOpenApiSpec(baseUrl = 'http://127.0.0.1:4000') {
  return {
    openapi: '3.1.0',
    info: {
      title: 'VINXA LIVE API',
      version: '1.0.0',
      description:
        'Versioned REST & WebSocket API for VINXA LIVE — India-first AI Meeting Intelligence, Live Transcription, EVIA Evidence Copilot, and Enterprise Governance.'
    },
    servers: [{ url: baseUrl, description: 'VINXA LIVE API Server' }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT'
        }
      },
      schemas: {
        ErrorEnvelope: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message', 'requestId'],
              properties: {
                code: { type: 'string', example: 'VALIDATION_ERROR' },
                message: { type: 'string' },
                requestId: { type: 'string' },
                details: {
                  type: 'array',
                  items: {
                    type: 'object',
                    properties: {
                      field: { type: 'string' },
                      message: { type: 'string' }
                    }
                  }
                }
              }
            }
          }
        },
        AuthRegisterRequest: {
          type: 'object',
          required: ['email', 'password', 'fullName'],
          properties: {
            email: { type: 'string', format: 'email' },
            password: { type: 'string', minLength: 8 },
            fullName: { type: 'string' },
            organizationName: { type: 'string' }
          }
        },
        MeetingCreateRequest: {
          type: 'object',
          required: ['title'],
          properties: {
            title: { type: 'string' },
            agenda: { type: 'string' },
            projectId: { type: 'string', nullable: true },
            language: { type: 'string', enum: ['en-IN', 'hi-IN', 'hi-en', 'auto'] },
            participants: { type: 'array', items: { type: 'string' } }
          }
        },
        EviaAskRequest: {
          type: 'object',
          required: ['question'],
          properties: {
            question: { type: 'string' },
            meetingId: { type: 'string' },
            projectId: { type: 'string' }
          }
        }
      }
    },
    security: [{ bearerAuth: [] }],
    paths: {
      '/api/v1/health': { get: { summary: 'Health check', security: [] } },
      '/api/v1/openapi.json': { get: { summary: 'OpenAPI 3.1 Specification', security: [] } },
      '/api/v1/auth/register': { post: { summary: 'Register user and workspace', security: [] } },
      '/api/v1/auth/login': { post: { summary: 'Sign in with email and password', security: [] } },
      '/api/v1/auth/instant': { post: { summary: 'Zero-login instant meeting host session', security: [] } },
      '/api/v1/auth/refresh': { post: { summary: 'Rotate refresh token', security: [] } },
      '/api/v1/auth/logout': { post: { summary: 'Revoke refresh token', security: [] } },
      '/api/v1/auth/me': { get: { summary: 'Get authenticated session context' } },
      '/api/v1/users/me': { get: { summary: 'Get user profile' }, patch: { summary: 'Update user profile' } },
      '/api/v1/users': { get: { summary: 'List organization users (admin)' } },
      '/api/v1/organizations': { get: { summary: 'List user organizations' }, post: { summary: 'Create organization' } },
      '/api/v1/organizations/{orgId}': { get: { summary: 'Get organization' }, patch: { summary: 'Update organization settings' } },
      '/api/v1/organizations/{orgId}/members': { get: { summary: 'List organization members' }, post: { summary: 'Add or update member role' } },
      '/api/v1/meetings': { get: { summary: 'List meetings' }, post: { summary: 'Create meeting' } },
      '/api/v1/meetings/{id}': { get: { summary: 'Get meeting details' }, patch: { summary: 'Update meeting' }, delete: { summary: 'Delete meeting and recordings' } },
      '/api/v1/meetings/{id}/export': { get: { summary: 'Export meeting in markdown, json, txt, or pdf' } },
      '/api/v1/meetings/{id}/share': { post: { summary: 'Enable read-only public share link' }, delete: { summary: 'Revoke public share link' } },
      '/api/v1/public/share/{shareToken}': { get: { summary: 'Public read-only meeting notes', security: [] } },
      '/api/v1/meetings/{id}/invite': { post: { summary: 'Enable live video call invite link' }, delete: { summary: 'Revoke video call invite link' } },
      '/api/v1/public/join/{inviteToken}': { get: { summary: 'Get pre-call meeting room info', security: [] }, post: { summary: 'Join video call as guest without login', security: [] } },
      '/api/v1/meetings/{id}/recordings/start': { post: { summary: 'Start live recording session' } },
      '/api/v1/meetings/{id}/recordings/stop': { post: { summary: 'Stop active recording session' } },
      '/api/v1/meetings/{id}/recordings/upload': { post: { summary: 'Upload WAV/WebM recording and run STT/diarization' } },
      '/api/v1/meetings/{id}/recordings': { get: { summary: 'List recording metadata for meeting' } },
      '/api/v1/meetings/{id}/transcripts': { get: { summary: 'List transcript segments' }, post: { summary: 'Append transcript segment' } },
      '/api/v1/meetings/{id}/transcripts/{segmentId}': { patch: { summary: 'Edit speaker label or transcript text' } },
      '/api/v1/meetings/{id}/summary': { get: { summary: 'Get AI meeting summary and chapters' } },
      '/api/v1/meetings/{id}/summary/generate': { post: { summary: 'Generate AI summary and chapters from transcript' } },
      '/api/v1/meetings/{id}/chapters': { get: { summary: 'Get meeting chapters and highlights' } },
      '/api/v1/decisions': { get: { summary: 'List decisions across meetings' } },
      '/api/v1/meetings/{id}/decisions': { post: { summary: 'Create decision' } },
      '/api/v1/meetings/{id}/decisions/extract': { post: { summary: 'Extract decisions from transcript' } },
      '/api/v1/decisions/{id}': { patch: { summary: 'Update decision' }, delete: { summary: 'Delete decision' } },
      '/api/v1/action-items': { get: { summary: 'List action items' } },
      '/api/v1/meetings/{id}/action-items': { post: { summary: 'Create action item' } },
      '/api/v1/meetings/{id}/action-items/extract': { post: { summary: 'Extract action items with Indian deadline parsing' } },
      '/api/v1/action-items/{id}': { patch: { summary: 'Update action item' }, delete: { summary: 'Delete action item' } },
      '/api/v1/action-items/{id}/dispatch': { post: { summary: 'Dispatch action item to Jira / Azure DevOps / Webhook' } },
      '/api/v1/projects': { get: { summary: 'List projects' }, post: { summary: 'Create project' } },
      '/api/v1/projects/{id}': { get: { summary: 'Get project' } },
      '/api/v1/projects/{id}/memory': { get: { summary: 'Get project memory graph (meetings, decisions, actions, conflicts)' } },
      '/api/v1/conflicts': { get: { summary: 'List cross-meeting conflicts' } },
      '/api/v1/conflicts/detect': { post: { summary: 'Detect decision conflicts across meetings' } },
      '/api/v1/conflicts/{id}': { patch: { summary: 'Resolve or dismiss conflict' } },
      '/api/v1/search': { get: { summary: 'Search meetings, transcripts, and decisions' } },
      '/api/v1/evia/ask': { post: { summary: 'Ask EVIA copilot with transcript citations' } },
      '/api/v1/evia/missed-meeting/{meetingId}': { get: { summary: 'Get missed-meeting intelligence brief' } },
      '/api/v1/evia/conversations': { get: { summary: 'List EVIA query history' } },
      '/api/v1/analytics/overview': { get: { summary: 'Organization meeting intelligence analytics' } },
      '/api/v1/analytics/meetings/{id}': { get: { summary: 'Per-meeting speaker and language analytics' } },
      '/api/v1/notifications': { get: { summary: 'List user notifications' } },
      '/api/v1/notifications/{id}/read': { patch: { summary: 'Mark notification read' } },
      '/api/v1/notifications/read-all': { post: { summary: 'Mark all notifications read' } },
      '/api/v1/integrations': { get: { summary: 'List integrations' }, post: { summary: 'Create integration' } },
      '/api/v1/integrations/{id}': { patch: { summary: 'Update integration' }, delete: { summary: 'Delete integration' } },
      '/api/v1/integrations/{id}/test': { post: { summary: 'Validate integration credentials boundary' } },
      '/api/v1/privacy/settings': { get: { summary: 'Get tenant privacy settings' }, patch: { summary: 'Update privacy & redaction settings' } },
      '/api/v1/privacy/redact/{meetingId}': { post: { summary: 'Permanently redact PII in meeting transcript' } },
      '/api/v1/privacy/export-my-data': { post: { summary: 'Export personal user and organization data' } },
      '/api/v1/privacy/purge-meeting/{meetingId}': { delete: { summary: 'Hard-purge meeting and audio artifacts' } },
      '/api/v1/devices': { get: { summary: 'List registered capture devices' }, post: { summary: 'Register capture device' } },
      '/api/v1/devices/{id}': { patch: { summary: 'Update device' }, delete: { summary: 'Revoke device' } },
      '/api/v1/admin/audit-logs': { get: { summary: 'List organization audit logs (admin)' } },
      '/api/v1/admin/retention': { get: { summary: 'Get retention policy' }, patch: { summary: 'Update retention policy (admin)' } },
      '/api/v1/admin/retention/sweep': { post: { summary: 'Trigger retention policy purge sweep (admin)' } }
    }
  };
}
