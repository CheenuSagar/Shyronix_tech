import type { OrgRole } from '../../../packages/shared-types/src/index.ts';
import { ApiError } from '../core/errors.ts';

export type Permission =
  | 'meeting:read'
  | 'meeting:write'
  | 'meeting:delete'
  | 'recording:write'
  | 'transcript:write'
  | 'intelligence:write'
  | 'project:read'
  | 'project:write'
  | 'evia:query'
  | 'privacy:manage'
  | 'device:manage'
  | 'integration:manage'
  | 'org:admin'
  | 'org:billing';

const ROLE_PERMISSIONS: Record<OrgRole, ReadonlySet<Permission>> = {
  viewer: new Set(['meeting:read', 'project:read', 'evia:query']),
  member: new Set([
    'meeting:read',
    'meeting:write',
    'recording:write',
    'transcript:write',
    'intelligence:write',
    'project:read',
    'project:write',
    'evia:query',
    'device:manage'
  ]),
  admin: new Set([
    'meeting:read',
    'meeting:write',
    'meeting:delete',
    'recording:write',
    'transcript:write',
    'intelligence:write',
    'project:read',
    'project:write',
    'evia:query',
    'privacy:manage',
    'device:manage',
    'integration:manage',
    'org:admin'
  ]),
  owner: new Set([
    'meeting:read',
    'meeting:write',
    'meeting:delete',
    'recording:write',
    'transcript:write',
    'intelligence:write',
    'project:read',
    'project:write',
    'evia:query',
    'privacy:manage',
    'device:manage',
    'integration:manage',
    'org:admin',
    'org:billing'
  ])
};

export function hasPermission(role: OrgRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false;
}

export function assertPermission(role: OrgRole, permission: Permission): void {
  if (!hasPermission(role, permission)) {
    throw new ApiError(403, 'FORBIDDEN', `Role '${role}' lacks required permission '${permission}'`);
  }
}

export function assertTenantAccess(resourceOrgId: string, actorOrgId: string): void {
  if (resourceOrgId !== actorOrgId) {
    throw new ApiError(403, 'TENANT_ISOLATION_VIOLATION', 'Cross-tenant resource access denied');
  }
}
