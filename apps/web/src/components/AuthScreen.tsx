import React, { useState } from 'react';
import { apiRequest, ApiClientError, type AuthSession } from '../lib/apiClient.ts';

interface AuthScreenProps {
  onAuthenticated: (session: AuthSession) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({ onAuthenticated }) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [organizationName, setOrganizationName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const path = mode === 'login' ? '/api/v1/auth/login' : '/api/v1/auth/register';
      const body =
        mode === 'login'
          ? { email, password }
          : { email, password, fullName, organizationName: organizationName || undefined };
      const session = await apiRequest<AuthSession>(path, { method: 'POST', body });
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  }

  async function startInstantCall() {
    setError(null);
    setLoading(true);
    try {
      const session = await apiRequest<AuthSession>('/api/v1/auth/instant', {
        method: 'POST',
        body: { fullName: 'Host' }
      });
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not start instant session');
    } finally {
      setLoading(false);
    }
  }

  function fillDemoCredentials() {
    setMode('login');
    setEmail('aarav@vinxalive.demo');
    setPassword('DemoUser!2026');
    setError(null);
  }

  return (
    <div className="vx-auth-wrap">
      <div className="vx-auth-card">
        <div className="vx-brand" style={{ padding: 0, marginBottom: 18 }}>
          <div className="vx-brand-mark" style={{ width: 44, height: 44 }}>
            <img src="/vinxa-logo.png" alt="VINXA LIVE" className="vx-brand-logo" />
          </div>
          <div>
            <div className="vx-brand-title">VINXA LIVE</div>
            <div className="vx-brand-sub">India-first AI Meeting Intelligence</div>
          </div>
        </div>

        <div className="vx-tabs" style={{ marginBottom: 16 }}>
          <button
            type="button"
            className={`vx-tab ${mode === 'login' ? 'active' : ''}`}
            onClick={() => {
              setMode('login');
              setError(null);
            }}
          >
            Sign In
          </button>
          <button
            type="button"
            className={`vx-tab ${mode === 'register' ? 'active' : ''}`}
            onClick={() => {
              setMode('register');
              setError(null);
            }}
          >
            Create Account
          </button>
        </div>

        {error && (
          <div role="alert" className="vx-banner-error" style={{ marginBottom: 14 }}>
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {mode === 'register' && (
            <>
              <div>
                <label htmlFor="auth-fullname" style={{ fontSize: 12.5, color: 'var(--vx-text-secondary)' }}>
                  Full Name
                </label>
                <input
                  id="auth-fullname"
                  className="vx-input"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Aarav Mehta"
                  required
                />
              </div>
              <div>
                <label htmlFor="auth-org" style={{ fontSize: 12.5, color: 'var(--vx-text-secondary)' }}>
                  Organization Name (optional)
                </label>
                <input
                  id="auth-org"
                  className="vx-input"
                  value={organizationName}
                  onChange={(e) => setOrganizationName(e.target.value)}
                  placeholder="BharatPay Engineering"
                />
              </div>
            </>
          )}

          <div>
            <label htmlFor="auth-email" style={{ fontSize: 12.5, color: 'var(--vx-text-secondary)' }}>
              Work Email
            </label>
            <input
              id="auth-email"
              type="email"
              className="vx-input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@company.in"
              required
            />
          </div>

          <div>
            <label htmlFor="auth-password" style={{ fontSize: 12.5, color: 'var(--vx-text-secondary)' }}>
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              className="vx-input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Minimum 8 characters"
              minLength={8}
              required
            />
          </div>

          <button type="submit" className="vx-btn vx-btn-primary" disabled={loading} style={{ marginTop: 4 }}>
            {loading ? 'Authenticating...' : mode === 'login' ? 'Sign In to Command Centre' : 'Create Workspace'}
          </button>
        </form>

        <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--vx-border-subtle)', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <button type="button" className="vx-btn" disabled={loading} onClick={() => void startInstantCall()}>
            Start Instant Meeting (No Login)
          </button>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
            <span style={{ fontSize: 12, color: 'var(--vx-text-muted)' }}>Seeded demo available</span>
            <button type="button" className="vx-btn" onClick={fillDemoCredentials}>
              Use Demo Account
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
