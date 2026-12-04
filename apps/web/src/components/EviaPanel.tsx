import React, { useEffect, useState } from 'react';
import type { EviaAnswer, Meeting } from '../../../../packages/shared-types/src/index.ts';
import { formatDurationMs } from '../../../../packages/ui/src/index.ts';
import { apiRequest, ApiClientError } from '../lib/apiClient.ts';

interface EviaPanelProps {
  token: string;
  meetings: Meeting[];
  initialMeetingId?: string;
  initialQuestion?: string;
  onOpenMeeting: (meetingId: string) => void;
}

export const EviaPanel: React.FC<EviaPanelProps> = ({
  token,
  meetings,
  initialMeetingId,
  initialQuestion,
  onOpenMeeting
}) => {
  const [question, setQuestion] = useState(initialQuestion ?? '');
  const [selectedMeetingId, setSelectedMeetingId] = useState(initialMeetingId ?? '');
  const [answers, setAnswers] = useState<EviaAnswer[]>([]);
  const [missedBrief, setMissedBrief] = useState<{
    meetingId: string;
    missedMeetingBrief: string;
    keyPoints: string[];
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void apiRequest<EviaAnswer[]>('/api/v1/evia/conversations', { token })
      .then(setAnswers)
      .catch(() => {});
  }, [token]);

  useEffect(() => {
    if (initialQuestion) {
      setQuestion(initialQuestion);
      if (initialMeetingId) setSelectedMeetingId(initialMeetingId);
      void askQuestion(initialQuestion, initialMeetingId);
    }
  }, [initialQuestion, initialMeetingId]);

  async function askQuestion(qText = question, mtgId = selectedMeetingId) {
    if (!qText.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<EviaAnswer>('/api/v1/evia/ask', {
        method: 'POST',
        token,
        body: {
          question: qText.trim(),
          ...(mtgId ? { meetingId: mtgId } : {})
        }
      });
      setAnswers((prev) => [res, ...prev]);
      setQuestion('');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'EVIA query failed');
    } finally {
      setLoading(false);
    }
  }

  async function loadMissedMeeting(meetingId: string) {
    if (!meetingId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ meetingId: string; missedMeetingBrief: string; keyPoints: string[] }>(
        `/api/v1/evia/missed-meeting/${meetingId}`,
        { token }
      );
      setMissedBrief(res);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not load missed-meeting brief');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="vx-card">
        <h2 className="vx-card-title">EVIA — Evidence-Linked Meeting Copilot</h2>
        <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--vx-text-secondary)' }}>
          Ask across a single meeting or your entire Knowledge Vault. Every answer links directly to verified transcript citations.
        </p>

        {error && (
          <div role="alert" className="vx-banner-error" style={{ marginBottom: 12 }}>
            {error}
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void askQuestion();
          }}
          className="vx-evia-form"
        >
          <select
            aria-label="Scope Meeting"
            className="vx-select"
            value={selectedMeetingId}
            onChange={(e) => setSelectedMeetingId(e.target.value)}
          >
            <option value="">All Workspace Meetings</option>
            {meetings.map((m) => (
              <option key={m.id} value={m.id}>
                {m.title}
              </option>
            ))}
          </select>

          <input
            aria-label="Ask EVIA"
            className="vx-input"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask EVIA (e.g., What was decided about UPI Autopay rollout?)"
          />

          <button type="submit" className="vx-btn vx-btn-primary" disabled={loading}>
            {loading ? 'Searching...' : 'Ask EVIA'}
          </button>
        </form>
      </div>

      {/* Missed Meeting Catch-Up */}
      <div className="vx-card">
        <div className="vx-card-title" style={{ flexWrap: 'wrap' }}>
          <span>Missed-Meeting Intelligence</span>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flex: '1 1 260px', justifyContent: 'flex-end' }}>
            <select
              aria-label="Missed Meeting Select"
              className="vx-select"
              style={{ flex: '1 1 180px', maxWidth: 260 }}
              value={selectedMeetingId}
              onChange={(e) => setSelectedMeetingId(e.target.value)}
            >
              <option value="">Select a meeting...</option>
              {meetings.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.title}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="vx-btn"
              disabled={!selectedMeetingId || loading}
              onClick={() => void loadMissedMeeting(selectedMeetingId)}
            >
              Get Catch-up Brief
            </button>
          </div>
        </div>
        {missedBrief ? (
          <pre style={{ margin: 0, whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13.5, lineHeight: 1.55, color: 'var(--vx-text-secondary)' }}>
            {missedBrief.missedMeetingBrief}
          </pre>
        ) : (
          <p style={{ margin: 0, fontSize: 13, color: 'var(--vx-text-muted)' }}>
            Select any meeting above to generate an instant missed-meeting briefing.
          </p>
        )}
      </div>

      {/* Answers + Citations */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {answers.map((ans) => (
          <div key={ans.queryId} className="vx-card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <strong style={{ color: 'var(--vx-accent-primary)' }}>Q: {ans.question}</strong>
              <span className="vx-badge">Confidence: {Math.round(ans.confidence * 100)}%</span>
            </div>
            <pre style={{ margin: '0 0 12px', whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13.5, lineHeight: 1.55 }}>
              {ans.answer}
            </pre>
            {ans.citations.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--vx-text-muted)' }}>SOURCE EVIDENCE</div>
                {ans.citations.map((c) => (
                  <button
                    key={c.segmentId}
                    type="button"
                    className="vx-segment"
                    style={{ textAlign: 'left', cursor: 'pointer', borderColor: 'var(--vx-border-strong)' }}
                    onClick={() => onOpenMeeting(c.meetingId)}
                  >
                    <div style={{ fontSize: 12, color: 'var(--vx-accent-primary)', marginBottom: 3 }}>
                      {c.meetingTitle} · {c.speakerLabel} · {formatDurationMs(c.startMs)}
                    </div>
                    <div style={{ fontSize: 13 }}>"{c.quote}"</div>
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};
