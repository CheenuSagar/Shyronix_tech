import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { createServer, type ViteDevServer } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, '..');

describe('Frontend Component, Navigation, Form, State, and Responsive Layout Tests', () => {
  let vite: ViteDevServer;
  let dom: JSDOM;
  let React: typeof import('react');
  let createRoot: typeof import('react-dom/client').createRoot;
  let act: typeof import('react').act;

  before(async () => {
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://127.0.0.1:5173/'
    });

    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      localStorage: dom.window.localStorage,
      HTMLElement: dom.window.HTMLElement,
      HTMLInputElement: dom.window.HTMLInputElement,
      Event: dom.window.Event,
      IS_REACT_ACT_ENVIRONMENT: true
    });
    Object.defineProperty(globalThis, 'navigator', {
      value: dom.window.navigator,
      configurable: true
    });

    // Stub WebSocket in jsdom
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = class MockWebSocket {
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      send() {}
      close() {}
      constructor() {
        setTimeout(() => this.onopen?.(), 0);
      }
    };

    vite = await createServer({
      root: WEB_ROOT,
      server: { middlewareMode: true, ws: false },
      appType: 'custom',
      optimizeDeps: { noDiscovery: true },
      logLevel: 'silent'
    });

    React = await import('react');
    const client = await import('react-dom/client');
    createRoot = client.createRoot;
    act = React.act;
  });

  after(async () => {
    await vite?.close();
    dom?.window.close();
  });

  beforeEach(() => {
    dom.window.localStorage.clear();
    document.body.innerHTML = '<div id="root"></div>';
  });

  it('renders AuthScreen, toggles register/login form, and displays error states', async () => {
    const { AuthScreen } = (await vite.ssrLoadModule('/src/components/AuthScreen.tsx')) as {
      AuthScreen: React.FC<{ onAuthenticated: (s: unknown) => void }>;
    };

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({ error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password', requestId: 'req-1' } }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      );

    const container = document.getElementById('root')!;
    const root = createRoot(container);

    await act(async () => {
      root.render(React.createElement(AuthScreen, { onAuthenticated: () => {} }));
    });

    assert.ok(container.textContent?.includes('VINXA LIVE'));
    assert.ok(container.textContent?.includes('Sign In to Command Centre'));
    assert.ok(container.querySelector('img[src="/vinxa-logo.png"]'));

    // Switch to Create Account mode -> Full Name & Org fields appear
    const createTab = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Create Account')
    )!;
    await act(async () => {
      createTab.click();
    });
    assert.ok(container.querySelector('#auth-fullname'));
    assert.ok(container.querySelector('#auth-org'));

    // Switch back to login and trigger demo + submit -> verify error state renders
    const signInTab = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Sign In')!;
    const demoBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Use Demo Account'))!;
    await act(async () => {
      signInTab.click();
      demoBtn.click();
    });

    const form = container.querySelector('form')!;
    await act(async () => {
      form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 20));
    });

    const alertEl = container.querySelector('[role="alert"]');
    assert.ok(alertEl?.textContent?.includes('Invalid email or password'));

    globalThis.fetch = originalFetch;
    await act(async () => root.unmount());
  });

  it('renders Command Centre, handles loading state, navigation, and meeting workflow tabs', async () => {
    const { App } = (await vite.ssrLoadModule('/src/App.tsx')) as { App: React.FC };

    const fakeSession = {
      accessToken: 'tok-123',
      refreshToken: 'ref-123',
      expiresIn: 3600,
      role: 'owner',
      user: {
        id: 'usr_1',
        email: 'aarav@vinxa.in',
        fullName: 'Aarav Mehta',
        avatarColor: '#38bdf8',
        locale: 'en-IN',
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z'
      },
      organization: {
        id: 'org_1',
        name: 'BharatPay Engineering',
        slug: 'bharatpay',
        plan: 'enterprise',
        retentionDays: 90,
        autoRedactPii: true,
        defaultLanguage: 'hi-en',
        createdAt: '2026-12-01T00:00:00Z'
      }
    };
    dom.window.localStorage.setItem('vinxa.session.v1', JSON.stringify(fakeSession));

    const sampleMeeting = {
      id: 'mtg_1',
      orgId: 'org_1',
      projectId: null,
      title: 'Sprint Review Hinglish',
      agenda: 'Review Q4 payments',
      status: 'completed',
      language: 'hi-en',
      createdBy: 'usr_1',
      participants: ['Aarav', 'Priya'],
      startedAt: null,
      endedAt: null,
      durationMs: 12000,
      isRedacted: false,
      createdAt: '2026-12-03T10:00:00Z',
      updatedAt: '2026-12-03T10:00:00Z'
    };

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/meetings')) {
        return new Response(JSON.stringify([sampleMeeting]), { status: 200 });
      }
      if (url.includes('/transcripts')) {
        return new Response(
          JSON.stringify([
            {
              id: 'seg_1',
              orgId: 'org_1',
              meetingId: 'mtg_1',
              sequence: 1,
              speakerLabel: 'Speaker 1',
              speakerConfidence: 0.94,
              startMs: 0,
              endMs: 4000,
              text: 'Kal sham tak build deploy karna hai.',
              redactedText: 'Kal sham tak build deploy karna hai.',
              language: 'hi-en',
              hasPii: false,
              piiTypes: [],
              isPartial: false,
              source: 'live_ws',
              createdAt: '2026-12-03T10:00:00Z'
            }
          ]),
          { status: 200 }
        );
      }
      if (url.includes('/summary')) return new Response('null', { status: 200 });
      if (url.includes('/decisions') || url.includes('/action-items') || url.includes('/recordings') || url.includes('/evia/conversations')) {
        return new Response('[]', { status: 200 });
      }
      return new Response('{}', { status: 200 });
    };

    const container = document.getElementById('root')!;
    const root = createRoot(container);

    await act(async () => {
      root.render(React.createElement(App));
      await new Promise((r) => setTimeout(r, 30));
    });

    assert.ok(container.textContent?.includes('Sprint Review Hinglish'));
    assert.ok(container.textContent?.includes('BharatPay Engineering'));

    // Navigate to Live Meeting Room
    const openBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Open Room'))!;
    await act(async () => {
      openBtn.click();
      await new Promise((r) => setTimeout(r, 30));
    });

    assert.ok(container.textContent?.includes('Kal sham tak build deploy karna hai.'));

    // Navigate to EVIA Copilot
    const eviaNav = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('EVIA Copilot'))!;
    await act(async () => {
      eviaNav.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    assert.ok(container.textContent?.includes('EVIA — Evidence-Linked Meeting Copilot'));

    globalThis.fetch = originalFetch;
    await act(async () => root.unmount());
  });

  it('includes responsive layout breakpoints and offline queue utilities', async () => {
    const css = fs.readFileSync(path.join(WEB_ROOT, 'src', 'styles', 'app.css'), 'utf8');
    assert.ok(css.includes('@media (max-width: 960px)'));
    assert.ok(css.includes('.vx-mobile-toggle'));
    assert.ok(css.includes('safe-area-inset-top'));
    assert.ok(css.includes('.vx-video-stage-fullscreen'));

    const apiMod = (await vite.ssrLoadModule('/src/lib/apiClient.ts')) as {
      enqueueOfflineSegment: (item: unknown) => unknown[];
      loadOfflineQueue: () => unknown[];
      saveOfflineQueue: (items: unknown[]) => void;
    };
    apiMod.enqueueOfflineSegment({ id: 'q1', meetingId: 'm1', speakerLabel: 'S1', text: 'Offline note', createdAt: '2026-12-03' });
    assert.equal(apiMod.loadOfflineQueue().length, 1);
    apiMod.saveOfflineQueue([]);
    assert.equal(apiMod.loadOfflineQueue().length, 0);
  });

  it('toggles Big Screen fullscreen and Focus view in VideoCallGrid', async () => {
    const { VideoCallGrid } = (await vite.ssrLoadModule('/src/components/VideoCallGrid.tsx')) as {
      VideoCallGrid: React.FC<{
        participants: Array<{
          peerId: string;
          displayName: string;
          stream: null;
          isLocal?: boolean;
          micEnabled: boolean;
          camEnabled: boolean;
        }>;
        micEnabled: boolean;
        camEnabled: boolean;
        screenSharing: boolean;
        onToggleMic: () => void;
        onToggleCam: () => void;
        onToggleScreen: () => void;
        onCopyInvite: () => void;
        onEndCall: () => void;
      }>;
    };

    const container = document.getElementById('root')!;
    const root = createRoot(container);

    await act(async () => {
      root.render(
        React.createElement(VideoCallGrid, {
          participants: [
            { peerId: 'local', displayName: 'Aarav', stream: null, isLocal: true, micEnabled: true, camEnabled: true },
            { peerId: 'p2', displayName: 'Priya', stream: null, micEnabled: false, camEnabled: true }
          ],
          micEnabled: true,
          camEnabled: true,
          screenSharing: false,
          onToggleMic: () => {},
          onToggleCam: () => {},
          onToggleScreen: () => {},
          onCopyInvite: () => {},
          onEndCall: () => {}
        })
      );
    });

    const stage = container.querySelector('.vx-video-stage')!;
    assert.ok(!stage.classList.contains('vx-video-stage-fullscreen'));

    const bigBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Big Screen')!;
    await act(async () => {
      bigBtn.click();
    });
    assert.ok(stage.classList.contains('vx-video-stage-fullscreen'));

    const exitBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Exit Big Screen')!;
    await act(async () => {
      exitBtn.click();
    });
    assert.ok(!stage.classList.contains('vx-video-stage-fullscreen'));

    const focusBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Focus')!;
    await act(async () => {
      focusBtn.click();
    });
    assert.ok(container.querySelector('.vx-video-spotlight-layout'));

    await act(async () => root.unmount());
  });

  it('generates offline summary/actions and calls native Capacitor share plugin when available', async () => {
    const bridge = (await vite.ssrLoadModule('/src/lib/nativeBridge.ts')) as {
      generateOfflineFallbackIntelligence: (m: Record<string, unknown>, segs: Array<Record<string, unknown>>) => {
        summary: { overview: string };
        decisions: Array<{ title: string }>;
        actionItems: Array<{ title: string }>;
      };
      buildShareableSummaryText: (
        m: Record<string, unknown>,
        s: { overview: string } | null,
        d: Array<{ title: string }>,
        a: Array<{ title: string; assigneeName: string; dueDateIso: string | null; dueDateSourceText: string | null }>,
        url: string | null
      ) => string;
      shareNotesNatively: (opts: Record<string, unknown>) => Promise<string>;
      checkNativeSpeechAvailable: () => Promise<boolean>;
    };

    const intel = bridge.generateOfflineFallbackIntelligence(
      { id: 'm1', orgId: 'o1', projectId: null, title: 'Customer Demo' },
      [
        { id: 's1', speakerLabel: 'Sales Lead', text: 'We finalized the annual pricing tier today.' },
        { id: 's2', speakerLabel: 'Customer', text: 'Rohan will send the signed agreement kal sham tak.' }
      ]
    );
    assert.equal(intel.decisions.length, 1);
    assert.equal(intel.actionItems.length, 1);

    const shareMsg = bridge.buildShareableSummaryText(
      { title: 'Customer Demo' },
      intel.summary,
      intel.decisions,
      intel.actionItems as never,
      'https://vinxa-live-api.onrender.com/?share=tok1'
    );
    assert.ok(shareMsg.includes('Customer Demo'));
    assert.ok(shareMsg.includes('Decisions:'));
    assert.ok(shareMsg.includes('Action Items:'));

    let sharedPayload: Record<string, unknown> | null = null;
    (dom.window as unknown as { Capacitor?: unknown }).Capacitor = {
      Plugins: {
        VinxaNative: {
          isAvailable: async () => ({ available: true, speechAvailable: true }),
          shareContent: async (payload: Record<string, unknown>) => {
            sharedPayload = payload;
            return { shared: true };
          }
        }
      }
    };

    assert.equal(await bridge.checkNativeSpeechAvailable(), true);
    const mode = await bridge.shareNotesNatively({ title: 'Customer Demo', text: shareMsg });
    assert.equal(mode, 'native');
    assert.ok(sharedPayload);
    delete (dom.window as unknown as { Capacitor?: unknown }).Capacitor;

    const localPdf = (bridge as unknown as {
      buildLocalMeetingPdfExport: (
        m: Record<string, unknown>,
        s: unknown,
        d: unknown[],
        a: unknown[],
        segs: Array<Record<string, unknown>>,
        redacted: boolean
      ) => { filename: string; contentType: string; contentBase64: string };
    }).buildLocalMeetingPdfExport(
      { id: 'm1', title: 'Customer Demo', status: 'completed', language: 'hi-en', durationMs: 5000 },
      intel.summary,
      intel.decisions,
      intel.actionItems,
      [{ id: 's1', speakerLabel: 'Sales Lead', startMs: 1000, text: 'We finalized the annual pricing tier today.', redactedText: 'We finalized the annual pricing tier today.' }],
      false
    );
    assert.equal(localPdf.filename, 'customer-demo.pdf');
    assert.equal(localPdf.contentType, 'application/pdf');
    assert.ok(atob(localPdf.contentBase64).startsWith('%PDF-1.4'));
  });

  it('automatically refreshes expired access token on 401 and retries request', async () => {
    const apiMod = (await vite.ssrLoadModule('/src/lib/apiClient.ts')) as {
      apiRequest: <T>(path: string, opts?: Record<string, unknown>) => Promise<T>;
      saveStoredSession: (s: unknown) => void;
    };

    apiMod.saveStoredSession({
      accessToken: 'expired-tok',
      refreshToken: 'valid-ref',
      expiresIn: 3600,
      role: 'owner',
      user: { id: 'u1', email: 'a@b.in', fullName: 'A', avatarColor: '#fff', locale: 'en-IN', createdAt: '', updatedAt: '' },
      organization: { id: 'o1', name: 'Org', slug: 'org', plan: 'enterprise', retentionDays: 90, autoRedactPii: true, defaultLanguage: 'hi-en', createdAt: '' }
    });

    const originalFetch = globalThis.fetch;
    let meetingsCallCount = 0;
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth/refresh')) {
        return new Response(
          JSON.stringify({
            accessToken: 'fresh-tok',
            refreshToken: 'fresh-ref',
            expiresIn: 3600,
            role: 'owner',
            user: { id: 'u1', email: 'a@b.in', fullName: 'A', avatarColor: '#fff', locale: 'en-IN', createdAt: '', updatedAt: '' },
            organization: { id: 'o1', name: 'Org', slug: 'org', plan: 'enterprise', retentionDays: 90, autoRedactPii: true, defaultLanguage: 'hi-en', createdAt: '' }
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/api/v1/meetings')) {
        meetingsCallCount += 1;
        if (meetingsCallCount === 1) {
          return new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Expired', requestId: '1' } }), { status: 401 });
        }
        return new Response(JSON.stringify([{ id: 'm_refreshed' }]), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    };

    const res = await apiMod.apiRequest<Array<{ id: string }>>('/api/v1/meetings', { token: 'expired-tok' });
    assert.equal(res[0].id, 'm_refreshed');
    assert.equal(meetingsCallCount, 2);

    globalThis.fetch = originalFetch;
  });
});
