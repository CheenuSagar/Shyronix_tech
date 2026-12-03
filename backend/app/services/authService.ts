import type { DatabaseSync } from 'node:sqlite';
import type { OrgRole, Organization, User } from '../../../packages/shared-types/src/index.ts';
import type { AppConfig } from '../core/config.ts';
import { ApiError } from '../core/errors.ts';
import { generateId, hashPassword, sha256Hex, signJwt, verifyJwt, verifyPassword } from '../security/crypto.ts';
import { AuditService } from './auditService.ts';

export interface AuthSessionResponse {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: User;
  organization: Organization;
  role: OrgRole;
}

const AVATAR_COLORS = ['#38bdf8', '#6366f1', '#10b981', '#f59e0b', '#ec4899'];

export class AuthService {
  private readonly db: DatabaseSync;
  private readonly config: AppConfig;
  private readonly audit: AuditService;

  constructor(db: DatabaseSync, config: AppConfig, audit: AuditService) {
    this.db = db;
    this.config = config;
    this.audit = audit;
  }

  register(input: {
    email: string;
    password: string;
    fullName: string;
    organizationName?: string;
    ipAddress?: string;
  }): AuthSessionResponse {
    const existing = this.db.prepare('SELECT id FROM users WHERE email = ?').get(input.email);
    if (existing) {
      throw new ApiError(409, 'EMAIL_EXISTS', 'An account with this email already exists');
    }

    const now = new Date().toISOString();
    const userId = generateId('usr');
    const orgId = generateId('org');
    const orgName = input.organizationName?.trim() || `${input.fullName.split(' ')[0]}'s Workspace`;
    const slugBase = orgName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'workspace';
    const slug = `${slugBase}-${orgId.slice(-6)}`;
    const avatarColor = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
    const passwordHash = hashPassword(input.password);

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO users (id, email, full_name, password_hash, avatar_color, locale, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'en-IN', ?, ?)`
        )
        .run(userId, input.email, input.fullName, passwordHash, avatarColor, now, now);

      this.db
        .prepare(
          `INSERT INTO organizations (id, name, slug, plan, retention_days, auto_redact_pii, default_language, created_at)
           VALUES (?, ?, ?, 'enterprise', ?, ?, 'hi-en', ?)`
        )
        .run(orgId, orgName, slug, this.config.defaultRetentionDays, this.config.enableAutoRedaction ? 1 : 0, now);

      this.db
        .prepare(
          `INSERT INTO org_memberships (org_id, user_id, role, joined_at)
           VALUES (?, ?, 'owner', ?)`
        )
        .run(orgId, userId, now);

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    this.audit.record({
      orgId,
      actorUserId: userId,
      actorEmail: input.email,
      action: 'auth.register',
      resourceType: 'user',
      resourceId: userId,
      ipAddress: input.ipAddress
    });

    return this.issueSession(userId, orgId, 'owner', input.email);
  }

  login(input: { email: string; password: string; orgId?: string; ipAddress?: string }): AuthSessionResponse {
    const userRow = this.db
      .prepare('SELECT id, email, password_hash as passwordHash FROM users WHERE email = ?')
      .get(input.email) as { id: string; email: string; passwordHash: string } | undefined;

    if (!userRow || !verifyPassword(input.password, userRow.passwordHash)) {
      throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }

    const membership = input.orgId
      ? (this.db
          .prepare('SELECT org_id as orgId, role FROM org_memberships WHERE user_id = ? AND org_id = ?')
          .get(userRow.id, input.orgId) as { orgId: string; role: OrgRole } | undefined)
      : (this.db
          .prepare('SELECT org_id as orgId, role FROM org_memberships WHERE user_id = ? ORDER BY joined_at ASC LIMIT 1')
          .get(userRow.id) as { orgId: string; role: OrgRole } | undefined);

    if (!membership) {
      throw new ApiError(403, 'NO_ORG_MEMBERSHIP', 'User has no access to the requested organization');
    }

    this.audit.record({
      orgId: membership.orgId,
      actorUserId: userRow.id,
      actorEmail: userRow.email,
      action: 'auth.login',
      resourceType: 'session',
      resourceId: userRow.id,
      ipAddress: input.ipAddress
    });

    return this.issueSession(userRow.id, membership.orgId, membership.role, userRow.email);
  }

  refresh(refreshToken: string, targetOrgId?: string): AuthSessionResponse {
    const payload = verifyJwt(refreshToken, this.config.refreshSecret);
    if (!payload || payload.type !== 'refresh') {
      throw new ApiError(401, 'INVALID_REFRESH_TOKEN', 'Refresh token is invalid or expired');
    }
    const tokenHash = sha256Hex(refreshToken);
    const stored = this.db
      .prepare('SELECT id, revoked_at as revokedAt FROM refresh_tokens WHERE token_hash = ?')
      .get(tokenHash) as { id: string; revokedAt: string | null } | undefined;

    if (!stored || stored.revokedAt) {
      throw new ApiError(401, 'REFRESH_TOKEN_REVOKED', 'Refresh token has been revoked');
    }

    this.db.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE id = ?').run(new Date().toISOString(), stored.id);

    const orgId = targetOrgId ?? payload.orgId;
    const membership = this.db
      .prepare('SELECT org_id as orgId, role FROM org_memberships WHERE user_id = ? AND org_id = ?')
      .get(payload.sub, orgId) as { orgId: string; role: OrgRole } | undefined;

    if (!membership) {
      throw new ApiError(403, 'NO_ORG_MEMBERSHIP', 'Organization membership no longer active');
    }

    return this.issueSession(payload.sub, membership.orgId, membership.role, payload.email);
  }

  logout(refreshToken?: string): void {
    if (!refreshToken) return;
    const tokenHash = sha256Hex(refreshToken);
    this.db
      .prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL')
      .run(new Date().toISOString(), tokenHash);
  }

  issueGuestMeetingToken(input: { orgId: string; meetingId: string; displayName: string }): {
    accessToken: string;
    guestId: string;
    displayName: string;
    meetingId: string;
    expiresIn: number;
  } {
    const guestId = generateId('gst');
    const accessToken = signJwt(
      {
        sub: guestId,
        orgId: input.orgId,
        role: 'member',
        email: `${guestId}@guest.vinxa.local`,
        displayName: input.displayName,
        scopedMeetingId: input.meetingId,
        type: 'access'
      },
      this.config.jwtSecret,
      this.config.tokenTtlSeconds
    );
    return {
      accessToken,
      guestId,
      displayName: input.displayName,
      meetingId: input.meetingId,
      expiresIn: this.config.tokenTtlSeconds
    };
  }

  verifyAccessToken(token: string) {
    const payload = verifyJwt(token, this.config.jwtSecret);
    if (!payload || payload.type !== 'access') {
      throw new ApiError(401, 'UNAUTHORIZED', 'Invalid or expired access token');
    }

    if (payload.scopedMeetingId) {
      return {
        userId: payload.sub,
        orgId: payload.orgId,
        email: payload.email,
        role: 'member' as OrgRole,
        displayName: payload.displayName ?? 'Guest',
        scopedMeetingId: payload.scopedMeetingId
      };
    }

    const membership = this.db
      .prepare('SELECT role FROM org_memberships WHERE user_id = ? AND org_id = ?')
      .get(payload.sub, payload.orgId) as { role: OrgRole } | undefined;

    if (!membership) {
      throw new ApiError(403, 'FORBIDDEN', 'Organization membership revoked');
    }
    const userRow = this.db
      .prepare('SELECT full_name as fullName FROM users WHERE id = ?')
      .get(payload.sub) as { fullName: string } | undefined;

    return {
      userId: payload.sub,
      orgId: payload.orgId,
      email: payload.email,
      role: membership.role,
      displayName: userRow?.fullName ?? payload.email,
      scopedMeetingId: undefined
    };
  }

  getUserById(userId: string): User {
    const row = this.db
      .prepare(
        `SELECT id, email, full_name as fullName, avatar_color as avatarColor, locale,
                created_at as createdAt, updated_at as updatedAt
         FROM users WHERE id = ?`
      )
      .get(userId) as User | undefined;
    if (!row) {
      throw new ApiError(404, 'USER_NOT_FOUND', 'User not found');
    }
    return row;
  }

  getOrgById(orgId: string): Organization {
    const row = this.db
      .prepare(
        `SELECT id, name, slug, plan, retention_days as retentionDays,
                auto_redact_pii as autoRedactPii, default_language as defaultLanguage, created_at as createdAt
         FROM organizations WHERE id = ?`
      )
      .get(orgId) as (Omit<Organization, 'autoRedactPii'> & { autoRedactPii: number }) | undefined;
    if (!row) {
      throw new ApiError(404, 'ORG_NOT_FOUND', 'Organization not found');
    }
    return {
      ...row,
      autoRedactPii: Boolean(row.autoRedactPii)
    };
  }

  private issueSession(userId: string, orgId: string, role: OrgRole, email: string): AuthSessionResponse {
    const accessToken = signJwt(
      { sub: userId, orgId, role, email, type: 'access' },
      this.config.jwtSecret,
      this.config.tokenTtlSeconds
    );
    const refreshToken = signJwt(
      { sub: userId, orgId, role, email, type: 'refresh' },
      this.config.refreshSecret,
      this.config.refreshTtlSeconds
    );

    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.config.refreshTtlSeconds * 1000).toISOString();
    this.db
      .prepare(
        `INSERT INTO refresh_tokens (id, user_id, org_id, token_hash, expires_at, revoked_at, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?)`
      )
      .run(generateId('rtk'), userId, orgId, sha256Hex(refreshToken), expiresAt, now.toISOString());

    return {
      accessToken,
      refreshToken,
      expiresIn: this.config.tokenTtlSeconds,
      user: this.getUserById(userId),
      organization: this.getOrgById(orgId),
      role
    };
  }
}
