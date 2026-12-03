import React, { useEffect, useState } from 'react';
import type {
  AuditLogEntry,
  DeviceRecord,
  IntegrationConfig,
  NotificationItem,
  OrgMembership
} from '../../../../packages/shared-types/src/index.ts';
import { apiRequest, ApiClientError, triggerFileDownload } from '../lib/apiClient.ts';

interface EnterpriseAdminViewProps {
  token: string;
  orgId: string;
  userRole: string;
}

export const EnterpriseAdminView: React.FC<EnterpriseAdminViewProps> = ({ token, orgId, userRole }) => {
  const [analytics, setAnalytics] = useState<{
    totalMeetings: number;
    completedMeetings: number;
    totalActions: number;
    completedActions: number;
    decisionCount: number;
    openConflicts: number;
  } | null>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [integrations, setIntegrations] = useState<IntegrationConfig[]>([]);
  const [members, setMembers] = useState<OrgMembership[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [retentionDays, setRetentionDays] = useState(90);
  const [autoRedactPii, setAutoRedactPii] = useState(true);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'member' | 'admin' | 'viewer'>('member');
  const [intProvider, setIntProvider] = useState<IntegrationConfig['provider']>('slack');
  const [intName, setIntName] = useState('');
  const [intWebhook, setIntWebhook] = useState('');

  const isAdmin = userRole === 'owner' || userRole === 'admin';

  useEffect(() => {
    void (async () => {
      const [an, nt, dv, ig, mb, pv] = await Promise.all([
        apiRequest<typeof analytics>('/api/v1/analytics/overview', { token }),
        apiRequest<NotificationItem[]>('/api/v1/notifications', { token }),
        apiRequest<DeviceRecord[]>('/api/v1/devices', { token }),
        apiRequest<IntegrationConfig[]>('/api/v1/integrations', { token }),
        apiRequest<OrgMembership[]>(`/api/v1/organizations/${orgId}/members`, { token }),
        apiRequest<{ retentionDays: number; autoRedactPii: boolean }>('/api/v1/privacy/settings', { token })
      ]);
      setAnalytics(an);
      setNotifications(nt);
      setDevices(dv);
      setIntegrations(ig);
      setMembers(mb);
      setRetentionDays(pv.retentionDays);
      setAutoRedactPii(pv.autoRedactPii);
      if (isAdmin) {
        const logs = await apiRequest<AuditLogEntry[]>('/api/v1/admin/audit-logs?limit=20', { token });
        setAuditLogs(logs);
      }
    })();
  }, [token, orgId, isAdmin]);

  async function savePrivacy() {
    try {
      await apiRequest('/api/v1/privacy/settings', {
        method: 'PATCH',
        token,
        body: { retentionDays, autoRedactPii }
      });
      setStatusMessage('Privacy & retention settings updated.');
    } catch (err) {
      setStatusMessage(err instanceof ApiClientError ? err.message : 'Update failed');
    }
  }

  async function registerBrowserDevice() {
    const dev = await apiRequest<DeviceRecord>('/api/v1/devices', {
      method: 'POST',
      token,
      body: { name: 'Web Command Console', platform: 'web', micLabel: 'Browser Microphone' }
    });
    setDevices((prev) => [dev, ...prev]);
  }

  async function testIntegration(id: string) {
    const res = await apiRequest<{ message: string }>(`/api/v1/integrations/${id}/test`, { method: 'POST', token });
    setStatusMessage(res.message);
  }

  async function addIntegration(e: React.FormEvent) {
    e.preventDefault();
    if (!intName.trim()) return;
    try {
      const created = await apiRequest<IntegrationConfig>('/api/v1/integrations', {
        method: 'POST',
        token,
        body: { provider: intProvider, name: intName.trim(), webhookUrl: intWebhook.trim() || null, enabled: Boolean(intWebhook.trim()) }
      });
      setIntegrations((prev) => [created, ...prev]);
      setIntName('');
      setIntWebhook('');
      setStatusMessage('Integration added.');
    } catch (err) {
      setStatusMessage(err instanceof ApiClientError ? err.message : 'Could not add integration');
    }
  }

  async function removeIntegration(id: string) {
    await apiRequest(`/api/v1/integrations/${id}`, { method: 'DELETE', token });
    setIntegrations((prev) => prev.filter((i) => i.id !== id));
  }

  async function inviteMember(e: React.FormEvent) {
    e.preventDefault();
    if (!inviteEmail.trim()) return;
    try {
      const member = await apiRequest<OrgMembership>(`/api/v1/organizations/${orgId}/members`, {
        method: 'POST',
        token,
        body: { email: inviteEmail.trim(), role: inviteRole }
      });
      setMembers((prev) => {
        const filtered = prev.filter((m) => m.userId !== member.userId);
        return [...filtered, member];
      });
      setInviteEmail('');
      setStatusMessage(`Updated role for ${member.user?.email ?? member.userId} to ${member.role}.`);
    } catch (err) {
      setStatusMessage(err instanceof ApiClientError ? err.message : 'Member update failed');
    }
  }

  async function exportMyData() {
    const data = await apiRequest<Record<string, unknown>>('/api/v1/privacy/export-my-data', { method: 'POST', token });
    triggerFileDownload('vinxa-my-data-export.json', JSON.stringify(data, null, 2), 'application/json');
    setStatusMessage('Personal & workspace data exported.');
  }

  async function runRetentionSweep() {
    const res = await apiRequest<{ meetingsPurged: number }>('/api/v1/admin/retention/sweep', { method: 'POST', token });
    setStatusMessage(`Retention sweep completed (${res.meetingsPurged} expired meeting(s) purged).`);
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {statusMessage && <div className="vx-banner-info">{statusMessage}</div>}

      {analytics && (
        <div className="vx-grid-4">
          <div className="vx-card">
            <div className="vx-stat-val">{analytics.totalMeetings}</div>
            <div className="vx-stat-label">Total Meetings ({analytics.completedMeetings} completed)</div>
          </div>
          <div className="vx-card">
            <div className="vx-stat-val">{analytics.decisionCount}</div>
            <div className="vx-stat-label">Tracked Decisions</div>
          </div>
          <div className="vx-card">
            <div className="vx-stat-val">{analytics.completedActions}/{analytics.totalActions}</div>
            <div className="vx-stat-label">Action Items Completed</div>
          </div>
          <div className="vx-card">
            <div className="vx-stat-val">{analytics.openConflicts}</div>
            <div className="vx-stat-label">Open Decision Conflicts</div>
          </div>
        </div>
      )}

      <div className="vx-grid-2">
        <div className="vx-card">
          <h3 className="vx-card-title">Privacy, PII Redaction & Retention</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13.5 }}>
              <input type="checkbox" checked={autoRedactPii} onChange={(e) => setAutoRedactPii(e.target.checked)} />
              Auto-detect Aadhaar, PAN, UPI, Phone & Email PII
            </label>
            <div>
              <label style={{ fontSize: 12.5, color: 'var(--vx-text-secondary)' }}>Retention Period (Days)</label>
              <input
                type="number"
                className="vx-input"
                min={1}
                max={3650}
                value={retentionDays}
                onChange={(e) => setRetentionDays(Number(e.target.value))}
              />
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {isAdmin && (
                <>
                  <button type="button" className="vx-btn vx-btn-primary" onClick={() => void savePrivacy()}>
                    Save Governance Policy
                  </button>
                  <button type="button" className="vx-btn" onClick={() => void runRetentionSweep()}>
                    Run Retention Sweep
                  </button>
                </>
              )}
              <button type="button" className="vx-btn" onClick={() => void exportMyData()}>
                Export My Data
              </button>
            </div>
          </div>
        </div>

        <div className="vx-card">
          <div className="vx-card-title">
            <span>Devices ({devices.length})</span>
            <button type="button" className="vx-btn" onClick={() => void registerBrowserDevice()}>
              Register This Device
            </button>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {devices.map((d) => (
              <div key={d.id} className="vx-segment" style={{ display: 'flex', justifyContent: 'space-between' }}>
                <div>
                  <strong>{d.name}</strong>
                  <div style={{ fontSize: 12, color: 'var(--vx-text-secondary)' }}>
                    {d.platform} · {d.micLabel}
                  </div>
                </div>
                <span className="vx-badge vx-badge-success">{d.trusted ? 'Trusted' : 'Unverified'}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="vx-grid-2">
        <div className="vx-card">
          <h3 className="vx-card-title">Integrations & Connector Boundaries</h3>
          {isAdmin && (
            <form onSubmit={addIntegration} style={{ display: 'grid', gridTemplateColumns: '130px 1fr 1fr auto', gap: 8, marginBottom: 12 }}>
              <select className="vx-select" value={intProvider} onChange={(e) => setIntProvider(e.target.value as IntegrationConfig['provider'])}>
                <option value="slack">Slack</option>
                <option value="jira">Jira</option>
                <option value="azure_devops">Azure DevOps</option>
                <option value="google_calendar">Calendar</option>
                <option value="webhook">Webhook</option>
              </select>
              <input className="vx-input" placeholder="Connector Name" value={intName} onChange={(e) => setIntName(e.target.value)} required />
              <input className="vx-input" placeholder="Webhook URL (optional)" value={intWebhook} onChange={(e) => setIntWebhook(e.target.value)} />
              <button type="submit" className="vx-btn vx-btn-primary">Add</button>
            </form>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {integrations.map((i) => (
              <div key={i.id} className="vx-segment" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <div>
                  <strong>{i.name}</strong>
                  <div style={{ fontSize: 12, color: 'var(--vx-text-secondary)' }}>
                    {i.provider} · {i.status}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className="vx-btn" onClick={() => void testIntegration(i.id)}>
                    Check
                  </button>
                  {isAdmin && (
                    <button type="button" className="vx-btn vx-btn-danger" onClick={() => void removeIntegration(i.id)}>
                      Remove
                    </button>
                  )}
                </div>
              </div>
            ))}
            {integrations.length === 0 && (
              <p style={{ color: 'var(--vx-text-muted)', margin: 0 }}>No external webhooks configured yet.</p>
            )}
          </div>
        </div>

        <div className="vx-card">
          <h3 className="vx-card-title">Organization Members ({members.length}) & Notifications ({notifications.length})</h3>
          {isAdmin && (
            <form onSubmit={inviteMember} style={{ display: 'grid', gridTemplateColumns: '1fr 120px auto', gap: 8, marginBottom: 12 }}>
              <input
                aria-label="Member Email"
                type="email"
                className="vx-input"
                placeholder="Registered user email"
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                required
              />
              <select aria-label="Member Role" className="vx-select" value={inviteRole} onChange={(e) => setInviteRole(e.target.value as 'member' | 'admin' | 'viewer')}>
                <option value="member">Member</option>
                <option value="admin">Admin</option>
                <option value="viewer">Viewer</option>
              </select>
              <button type="submit" className="vx-btn vx-btn-primary">Assign Role</button>
            </form>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {members.map((m) => (
              <div key={m.userId} className="vx-segment" style={{ display: 'flex', justifyContent: 'space-between' }}>
                <span>{m.user?.fullName ?? m.userId} ({m.user?.email})</span>
                <span className="vx-badge">{m.role}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {isAdmin && (
        <div className="vx-card">
          <h3 className="vx-card-title">Enterprise Audit Log</h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
            {auditLogs.map((log) => (
              <div key={log.id} className="vx-segment" style={{ fontSize: 12.5, display: 'flex', justifyContent: 'space-between' }}>
                <span>
                  <strong>{log.action}</strong> · {log.actorEmail} · {log.resourceType}/{log.resourceId}
                </span>
                <span style={{ color: 'var(--vx-text-muted)' }}>{new Date(log.createdAt).toLocaleString()}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
