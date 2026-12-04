import React, { useEffect, useState } from 'react';
import type { LanguageTag, Meeting } from '../../../packages/shared-types/src/index.ts';
import { formatDurationMs, formatLanguageLabel } from '../../../packages/ui/src/index.ts';
import { AuthScreen } from './components/AuthScreen.tsx';
import { EnterpriseAdminView } from './components/EnterpriseAdminView.tsx';
import { EviaPanel } from './components/EviaPanel.tsx';
import { MeetingWorkspace } from './components/MeetingWorkspace.tsx';
import { ProjectsConflictsView } from './components/ProjectsConflictsView.tsx';
import { PublicShareView } from './components/PublicShareView.tsx';
import { JoinCallView } from './components/JoinCallView.tsx';
import {
  apiRequest,
  ApiClientError,
  loadCachedMeetings,
  loadOfflineQueue,
  loadStoredSession,
  saveCachedMeetings,
  saveStoredSession,
  setSessionUpdateListener,
  type AuthSession
} from './lib/apiClient.ts';

type NavView = 'dashboard' | 'meeting' | 'evia' | 'projects' | 'enterprise';

export const App: React.FC = () => {
  const [session, setSession] = useState<AuthSession | null>(() => loadStoredSession());
  const [view, setView] = useState<NavView>('dashboard');
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [selectedMeetingId, setSelectedMeetingId] = useState<string | null>(null);
  const [loadingMeetings, setLoadingMeetings] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [globalError, setGlobalError] = useState<string | null>(null);

  // Create Meeting Form
  const [newTitle, setNewTitle] = useState('');
  const [newAgenda, setNewAgenda] = useState('');
  const [newLanguage, setNewLanguage] = useState<LanguageTag>('hi-en');

  // Search
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<{
    meetings: Array<{ id: string; title: string; status: string }>;
    transcripts: Array<{ segmentId: string; meetingId: string; meetingTitle: string; speakerLabel: string; snippet: string }>;
  } | null>(null);

  // EVIA deep-link
  const [eviaPrompt, setEviaPrompt] = useState<{ meetingId: string; question: string } | null>(null);
  const offlineCount = loadOfflineQueue().length;

  useEffect(() => {
    setSessionUpdateListener((next) => setSession(next));
    return () => setSessionUpdateListener(null);
  }, []);

  useEffect(() => {
    if (!session) return;
    setLoadingMeetings(true);
    void apiRequest<Meeting[]>('/api/v1/meetings', { token: session.accessToken })
      .then((list) => {
        setMeetings(list);
        saveCachedMeetings(list);
        if (list.length > 0 && !selectedMeetingId) {
          setSelectedMeetingId(list[0].id);
        }
      })
      .catch((err) => {
        if (
          err instanceof ApiClientError &&
          (err.status === 401 || (err.status === 403 && /membership|revoked/i.test(err.message)))
        ) {
          handleLogout();
        } else {
          const cached = loadCachedMeetings<Meeting>();
          if (cached.length > 0) {
            setMeetings(cached);
            if (!selectedMeetingId) setSelectedMeetingId(cached[0].id);
            setGlobalError('Offline mode: showing locally cached meetings.');
          } else {
            setGlobalError(err instanceof Error ? err.message : 'Failed to load meetings');
          }
        }
      })
      .finally(() => setLoadingMeetings(false));
  }, [session?.accessToken]);

  function handleAuthenticated(next: AuthSession) {
    saveStoredSession(next);
    setSession(next);
    setView('dashboard');
  }

  function handleLogout() {
    if (session?.refreshToken) {
      void apiRequest('/api/v1/auth/logout', {
        method: 'POST',
        body: { refreshToken: session.refreshToken }
      }).catch(() => {});
    }
    saveStoredSession(null);
    setSession(null);
    setMeetings([]);
    setSelectedMeetingId(null);
  }

  async function handleCreateMeeting(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !newTitle.trim()) return;
    setGlobalError(null);
    try {
      const created = await apiRequest<Meeting>('/api/v1/meetings', {
        method: 'POST',
        token: session.accessToken,
        body: { title: newTitle.trim(), agenda: newAgenda.trim(), language: newLanguage }
      });
      setMeetings((prev) => [created, ...prev]);
      setSelectedMeetingId(created.id);
      setNewTitle('');
      setNewAgenda('');
      setView('meeting');
    } catch (err) {
      setGlobalError(err instanceof ApiClientError ? err.message : 'Could not create meeting');
    }
  }

  async function handleGlobalSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!session || !searchQuery.trim()) return;
    try {
      const res = await apiRequest<{
        meetings: Array<{ id: string; title: string; status: string }>;
        transcripts: Array<{ segmentId: string; meetingId: string; meetingTitle: string; speakerLabel: string; snippet: string }>;
      }>(`/api/v1/search?q=${encodeURIComponent(searchQuery.trim())}`, { token: session.accessToken });
      setSearchResults(res);
    } catch (err) {
      setGlobalError(err instanceof ApiClientError ? err.message : 'Search failed');
    }
  }

  const searchParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const shareToken = searchParams?.get('share') ?? null;
  const joinToken = searchParams?.get('join') ?? null;

  if (joinToken) {
    return <JoinCallView inviteToken={joinToken} />;
  }

  if (shareToken) {
    return <PublicShareView shareToken={shareToken} />;
  }

  if (!session) {
    return <AuthScreen onAuthenticated={handleAuthenticated} />;
  }

  const activeMeeting = meetings.find((m) => m.id === selectedMeetingId) ?? meetings[0] ?? null;

  return (
    <div className="vx-shell">
      <div
        className={`vx-sidebar-backdrop ${mobileNavOpen ? 'open' : ''}`}
        onClick={() => setMobileNavOpen(false)}
        aria-hidden="true"
      />
      <aside className={`vx-sidebar ${mobileNavOpen ? 'open' : ''}`}>
        <div className="vx-brand">
          <div className="vx-brand-mark">
            <img src="/vinxa-logo.png" alt="VINXA LIVE" className="vx-brand-logo" />
          </div>
          <div>
            <div className="vx-brand-title">VINXA LIVE</div>
            <div className="vx-brand-sub">{session.organization.name}</div>
          </div>
        </div>

        <nav className="vx-nav" aria-label="Primary Navigation">
          <button
            type="button"
            className={`vx-nav-btn ${view === 'dashboard' ? 'active' : ''}`}
            onClick={() => {
              setView('dashboard');
              setMobileNavOpen(false);
            }}
          >
            <span>Command Centre</span>
            <span className="vx-badge">{meetings.length}</span>
          </button>

          <button
            type="button"
            className={`vx-nav-btn ${view === 'meeting' ? 'active' : ''}`}
            onClick={() => {
              setView('meeting');
              setMobileNavOpen(false);
            }}
          >
            <span>Live Meeting Room</span>
          </button>

          <button
            type="button"
            className={`vx-nav-btn ${view === 'evia' ? 'active' : ''}`}
            onClick={() => {
              setView('evia');
              setMobileNavOpen(false);
            }}
          >
            <span>EVIA Copilot</span>
          </button>

          <button
            type="button"
            className={`vx-nav-btn ${view === 'projects' ? 'active' : ''}`}
            onClick={() => {
              setView('projects');
              setMobileNavOpen(false);
            }}
          >
            <span>Projects & Conflicts</span>
          </button>

          <button
            type="button"
            className={`vx-nav-btn ${view === 'enterprise' ? 'active' : ''}`}
            onClick={() => {
              setView('enterprise');
              setMobileNavOpen(false);
            }}
          >
            <span>Governance & Admin</span>
          </button>
        </nav>

        <div style={{ marginTop: 'auto', paddingTop: 14, borderTop: '1px solid var(--vx-border-subtle)', fontSize: 12.5 }}>
          <div style={{ fontWeight: 600 }}>{session.user.fullName}</div>
          <div style={{ color: 'var(--vx-text-muted)', marginBottom: 10 }}>
            {session.user.email} · {session.role}
          </div>
          <button type="button" className="vx-btn" style={{ width: '100%' }} onClick={handleLogout}>
            Sign Out
          </button>
        </div>
      </aside>

      <div className="vx-main">
        <header className="vx-topbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1 }}>
            <button
              type="button"
              className="vx-btn vx-mobile-toggle"
              onClick={() => setMobileNavOpen((o) => !o)}
            >
              Menu
            </button>

            <form onSubmit={handleGlobalSearch} className="vx-search-bar">
              <input
                aria-label="Search Meetings and Transcripts"
                className="vx-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search meetings, transcripts, decisions..."
              />
              <button type="submit" className="vx-btn">
                Search
              </button>
            </form>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {offlineCount > 0 && <span className="vx-badge vx-badge-warning">Offline: {offlineCount}</span>}
            <span className="vx-badge vx-badge-success vx-hide-mobile">Tenant Isolated</span>
          </div>
        </header>

        <main className="vx-content">
          {globalError && (
            <div role="alert" className="vx-banner-error">
              {globalError}
            </div>
          )}

          {searchResults && (
            <div className="vx-card">
              <div className="vx-card-title">
                <span>Search Results ({searchResults.transcripts.length} transcript hits)</span>
                <button type="button" className="vx-btn" onClick={() => setSearchResults(null)}>
                  Clear
                </button>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {searchResults.transcripts.map((hit) => (
                  <button
                    key={hit.segmentId}
                    type="button"
                    className="vx-segment"
                    style={{ textAlign: 'left', cursor: 'pointer' }}
                    onClick={() => {
                      setSelectedMeetingId(hit.meetingId);
                      setView('meeting');
                      setSearchResults(null);
                    }}
                  >
                    <div style={{ fontSize: 12, color: 'var(--vx-accent-primary)' }}>
                      {hit.meetingTitle} · {hit.speakerLabel}
                    </div>
                    <div style={{ fontSize: 13 }}>{hit.snippet}</div>
                  </button>
                ))}
                {searchResults.transcripts.length === 0 && searchResults.meetings.length === 0 && (
                  <p style={{ margin: 0, color: 'var(--vx-text-muted)' }}>No results matched "{searchQuery}".</p>
                )}
              </div>
            </div>
          )}

          {view === 'dashboard' && (
            <>
              <div className="vx-grid-2">
                <div className="vx-card">
                  <h2 className="vx-card-title">Start a New Meeting</h2>
                  <form onSubmit={handleCreateMeeting} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <input
                      aria-label="Meeting Title"
                      className="vx-input"
                      value={newTitle}
                      onChange={(e) => setNewTitle(e.target.value)}
                      placeholder="e.g., Q4 Hinglish Product Sync"
                      required
                    />
                    <input
                      aria-label="Meeting Agenda"
                      className="vx-input"
                      value={newAgenda}
                      onChange={(e) => setNewAgenda(e.target.value)}
                      placeholder="Agenda & expected outcomes (optional)"
                    />
                    <div style={{ display: 'flex', gap: 10 }}>
                      <select
                        aria-label="Meeting Language"
                        className="vx-select"
                        value={newLanguage}
                        onChange={(e) => setNewLanguage(e.target.value as LanguageTag)}
                      >
                        <option value="hi-en">Hinglish (hi-en)</option>
                        <option value="en-IN">Indian English (en-IN)</option>
                        <option value="hi-IN">Hindi (hi-IN)</option>
                        <option value="auto">Auto-Detect</option>
                      </select>
                      <button type="submit" className="vx-btn vx-btn-primary">
                        Create Meeting
                      </button>
                    </div>
                  </form>
                </div>

                <div className="vx-card">
                  <h2 className="vx-card-title">Quick Actions</h2>
                  <p style={{ margin: '0 0 12px', fontSize: 13.5, color: 'var(--vx-text-secondary)', lineHeight: 1.5 }}>
                    Welcome, <strong>{session.user.fullName}</strong>. Start a call above or jump straight into your workspace.
                  </p>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {activeMeeting && (
                      <button
                        type="button"
                        className="vx-btn vx-btn-primary"
                        onClick={() => {
                          setSelectedMeetingId(activeMeeting.id);
                          setView('meeting');
                        }}
                      >
                        Join Latest Room
                      </button>
                    )}
                    <button type="button" className="vx-btn" onClick={() => setView('evia')}>
                      Open EVIA Copilot
                    </button>
                    <button type="button" className="vx-btn" onClick={() => setView('projects')}>
                      Review Conflicts
                    </button>
                  </div>
                </div>
              </div>

              <div className="vx-card">
                <h2 className="vx-card-title">Meeting History ({meetings.length})</h2>
                {loadingMeetings ? (
                  <p style={{ color: 'var(--vx-text-secondary)' }}>Loading meetings...</p>
                ) : meetings.length === 0 ? (
                  <p style={{ color: 'var(--vx-text-muted)', margin: 0 }}>No meetings yet. Create your first meeting above.</p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {meetings.map((m) => (
                      <div
                        key={m.id}
                        className="vx-segment"
                        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}
                      >
                        <div>
                          <div style={{ fontWeight: 700, fontSize: 15 }}>{m.title}</div>
                          <div style={{ fontSize: 12.5, color: 'var(--vx-text-secondary)', marginTop: 4 }}>
                            {formatLanguageLabel(m.language)} · Duration {formatDurationMs(m.durationMs)} · {m.agenda || 'No agenda'}
                          </div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span className={`vx-badge ${m.status === 'recording' ? 'vx-badge-live' : 'vx-badge-success'}`}>
                            {m.status}
                          </span>
                          <button
                            type="button"
                            className="vx-btn vx-btn-primary"
                            onClick={() => {
                              setSelectedMeetingId(m.id);
                              setView('meeting');
                            }}
                          >
                            Open Room
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {view === 'meeting' && (
            activeMeeting ? (
              <MeetingWorkspace
                token={session.accessToken}
                meeting={activeMeeting}
                currentUserName={session.user.fullName}
                onMeetingUpdated={(updated) => setMeetings((prev) => prev.map((m) => (m.id === updated.id ? updated : m)))}
                onMeetingDeleted={(deletedId) => {
                  const rest = meetings.filter((m) => m.id !== deletedId);
                  setMeetings(rest);
                  setSelectedMeetingId(rest[0]?.id ?? null);
                  setView('dashboard');
                }}
                onAskEviaAboutMeeting={(meetingId, question) => {
                  setEviaPrompt({ meetingId, question });
                  setView('evia');
                }}
              />
            ) : (
              <div className="vx-card">
                <p style={{ margin: 0 }}>Select or create a meeting from the Command Centre first.</p>
              </div>
            )
          )}

          {view === 'evia' && (
            <EviaPanel
              token={session.accessToken}
              meetings={meetings}
              initialMeetingId={eviaPrompt?.meetingId}
              initialQuestion={eviaPrompt?.question}
              onOpenMeeting={(id) => {
                setSelectedMeetingId(id);
                setView('meeting');
              }}
            />
          )}

          {view === 'projects' && <ProjectsConflictsView token={session.accessToken} />}

          {view === 'enterprise' && (
            <EnterpriseAdminView
              token={session.accessToken}
              orgId={session.organization.id}
              userRole={session.role}
            />
          )}
        </main>
      </div>
    </div>
  );
};
