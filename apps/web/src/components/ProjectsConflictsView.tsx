import React, { useEffect, useState } from 'react';
import type { ConflictRecord, Project } from '../../../../packages/shared-types/src/index.ts';
import { apiRequest, ApiClientError } from '../lib/apiClient.ts';

interface ProjectsConflictsViewProps {
  token: string;
}

export const ProjectsConflictsView: React.FC<ProjectsConflictsViewProps> = ({ token }) => {
  const [projects, setProjects] = useState<Project[]>([]);
  const [conflicts, setConflicts] = useState<ConflictRecord[]>([]);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function load() {
    try {
      const [p, c] = await Promise.all([
        apiRequest<Project[]>('/api/v1/projects', { token }),
        apiRequest<ConflictRecord[]>('/api/v1/conflicts', { token })
      ]);
      setProjects(p);
      setConflicts(c);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to load projects');
    }
  }

  useEffect(() => {
    void load();
  }, [token]);

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const created = await apiRequest<Project>('/api/v1/projects', {
        method: 'POST',
        token,
        body: { name, code, description }
      });
      setProjects((prev) => [created, ...prev]);
      setName('');
      setCode('');
      setDescription('');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not create project');
    }
  }

  async function handleScanConflicts() {
    const detected = await apiRequest<ConflictRecord[]>('/api/v1/conflicts/detect', {
      method: 'POST',
      token,
      body: {}
    });
    setConflicts(detected);
  }

  async function handleResolveConflict(id: string) {
    const updated = await apiRequest<ConflictRecord>(`/api/v1/conflicts/${id}`, {
      method: 'PATCH',
      token,
      body: { status: 'resolved', resolutionNote: 'Reviewed in Command Centre' }
    });
    setConflicts((prev) => prev.map((c) => (c.id === id ? updated : c)));
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {error && <div className="vx-banner-error">{error}</div>}

      <div className="vx-grid-2">
        <div className="vx-card">
          <h3 className="vx-card-title">Create Project Workspace</h3>
          <form onSubmit={handleCreateProject} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <input className="vx-input" placeholder="Project Name" value={name} onChange={(e) => setName(e.target.value)} required />
            <input className="vx-input" placeholder="Short Code (e.g., UPI3)" value={code} onChange={(e) => setCode(e.target.value)} required />
            <input className="vx-input" placeholder="Description" value={description} onChange={(e) => setDescription(e.target.value)} />
            <button type="submit" className="vx-btn vx-btn-primary">Create Project</button>
          </form>
        </div>

        <div className="vx-card">
          <div className="vx-card-title">
            <span>Active Projects ({projects.length})</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {projects.map((p) => (
              <div key={p.id} className="vx-segment">
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <strong>{p.name}</strong>
                  <span className="vx-badge">{p.code}</span>
                </div>
                <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--vx-text-secondary)' }}>{p.description || 'No description'}</p>
              </div>
            ))}
            {projects.length === 0 && <p style={{ color: 'var(--vx-text-muted)', margin: 0 }}>No projects created yet.</p>}
          </div>
        </div>
      </div>

      <div className="vx-card">
        <div className="vx-card-title">
          <span>Cross-Meeting Conflict Detection ({conflicts.length})</span>
          <button type="button" className="vx-btn" onClick={() => void handleScanConflicts()}>
            Scan Decisions for Conflicts
          </button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {conflicts.map((c) => (
            <div key={c.id} className="vx-segment">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <strong>{c.description}</strong>
                <div style={{ display: 'flex', gap: 6 }}>
                  <span className={`vx-badge ${c.status === 'open' ? 'vx-badge-warning' : 'vx-badge-success'}`}>
                    {c.severity.toUpperCase()} · {c.status}
                  </span>
                  {c.status === 'open' && (
                    <button type="button" className="vx-btn" onClick={() => void handleResolveConflict(c.id)}>
                      Resolve
                    </button>
                  )}
                </div>
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--vx-text-secondary)', marginTop: 6 }}>
                <div>Source: "{c.sourceEvidence}"</div>
                <div>Conflicting: "{c.conflictingEvidence}"</div>
              </div>
            </div>
          ))}
          {conflicts.length === 0 && <p style={{ color: 'var(--vx-text-muted)', margin: 0 }}>No decision conflicts detected.</p>}
        </div>
      </div>
    </div>
  );
};
