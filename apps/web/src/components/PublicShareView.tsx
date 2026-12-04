import React, { useEffect, useState } from 'react';
import type { ActionItem, Decision, MeetingSummary } from '../../../../packages/shared-types/src/index.ts';
import { formatDurationMs, formatLanguageLabel, getSpeakerColor } from '../../../../packages/ui/src/index.ts';
import { apiRequest, ApiClientError } from '../lib/apiClient.ts';

interface PublicSharePayload {
  meeting: {
    id: string;
    title: string;
    agenda: string;
    status: string;
    language: string;
    durationMs: number;
    createdAt: string;
  };
  summary: MeetingSummary | null;
  decisions: Decision[];
  actionItems: ActionItem[];
  transcript: Array<{
    id: string;
    sequence: number;
    speakerLabel: string;
    startMs: number;
    endMs: number;
    text: string;
    language: string;
    isHighlighted: boolean;
    highlightNote: string | null;
  }>;
}

export const PublicShareView: React.FC<{ shareToken: string }> = ({ shareToken }) => {
  const [data, setData] = useState<PublicSharePayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void apiRequest<PublicSharePayload>(`/api/v1/public/share/${encodeURIComponent(shareToken)}`)
      .then(setData)
      .catch((err) => setError(err instanceof ApiClientError ? err.message : 'Unable to load shared notes'));
  }, [shareToken]);

  if (error) {
    return (
      <div className="vx-auth-wrap">
        <div className="vx-auth-card">
          <h2 style={{ marginTop: 0 }}>Shared Notes Unavailable</h2>
          <div className="vx-banner-error">{error}</div>
          <a href="/" className="vx-btn" style={{ marginTop: 14 }}>
            Go to VINXA LIVE
          </a>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="vx-auth-wrap">
        <div className="vx-auth-card">Loading shared meeting notes...</div>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 980, margin: '0 auto', padding: '28px 20px', display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="vx-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div className="vx-brand-mark" style={{ width: 44, height: 44 }}>
            <img src="/vinxa-logo.png" alt="VINXA LIVE" className="vx-brand-logo" />
          </div>
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--vx-accent-primary)', letterSpacing: '0.06em' }}>
              VINXA LIVE · READ-ONLY SHARED NOTES
            </div>
            <h1 style={{ margin: '4px 0 4px', fontSize: 22 }}>{data.meeting.title}</h1>
            <div style={{ fontSize: 13, color: 'var(--vx-text-secondary)' }}>
              {formatLanguageLabel(data.meeting.language)} · Duration {formatDurationMs(data.meeting.durationMs)} · {data.meeting.agenda || 'Meeting Notes'}
            </div>
          </div>
        </div>
        <span className="vx-badge vx-badge-success">PII Protected Read-Only</span>
      </div>

      {data.summary && (
        <div className="vx-card">
          <h2 className="vx-card-title">AI Summary</h2>
          <p style={{ margin: '0 0 10px', lineHeight: 1.6, color: 'var(--vx-text-secondary)' }}>{data.summary.overview}</p>
          {data.summary.keyPoints.length > 0 && (
            <ul style={{ margin: 0, paddingLeft: 18, lineHeight: 1.6 }}>
              {data.summary.keyPoints.map((kp, i) => (
                <li key={i}>{kp}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="vx-grid-2">
        <div className="vx-card">
          <h2 className="vx-card-title">Decisions ({data.decisions.length})</h2>
          {data.decisions.length === 0 ? (
            <p style={{ color: 'var(--vx-text-muted)', margin: 0 }}>No decisions recorded.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {data.decisions.map((d) => (
                <div key={d.id} className="vx-segment">
                  <strong>{d.title}</strong>
                  <div style={{ fontSize: 12, color: 'var(--vx-text-secondary)', marginTop: 4 }}>
                    Owner: {d.ownerName} · Status: {d.status}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="vx-card">
          <h2 className="vx-card-title">Action Items ({data.actionItems.length})</h2>
          {data.actionItems.length === 0 ? (
            <p style={{ color: 'var(--vx-text-muted)', margin: 0 }}>No action items recorded.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {data.actionItems.map((a) => (
                <div key={a.id} className="vx-segment">
                  <strong>{a.title}</strong>
                  <div style={{ fontSize: 12, color: 'var(--vx-text-secondary)', marginTop: 4 }}>
                    Assignee: {a.assigneeName} · Priority: {a.priority} {a.dueDateIso ? `· Due ${a.dueDateIso}` : ''}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="vx-card">
        <h2 className="vx-card-title">Transcript ({data.transcript.length})</h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {data.transcript.map((s) => (
            <div
              key={s.id}
              className="vx-segment"
              style={s.isHighlighted ? { borderColor: 'var(--vx-status-warning)', background: 'rgba(245, 158, 11, 0.08)' } : undefined}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                <strong style={{ color: getSpeakerColor(s.speakerLabel), fontSize: 13 }}>{s.speakerLabel}</strong>
                <div style={{ display: 'flex', gap: 6 }}>
                  {s.isHighlighted && <span className="vx-badge vx-badge-warning">Highlighted</span>}
                  <span style={{ fontSize: 12, color: 'var(--vx-text-muted)' }}>{formatDurationMs(s.startMs)}</span>
                </div>
              </div>
              <p style={{ margin: 0, fontSize: 14 }}>{s.text}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
