import type { ApiErrorEnvelope, Organization, OrgRole, User } from '../../../../packages/shared-types/src/index.ts';

export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: User;
  organization: Organization;
  role: OrgRole;
}

export interface OfflineQueuedSegment {
  id: string;
  meetingId: string;
  speakerLabel: string;
  text: string;
  createdAt: string;
}

const SESSION_KEY = 'vinxa.session.v1';
const OFFLINE_QUEUE_KEY = 'vinxa.offline_queue.v1';
const MEETINGS_CACHE_KEY = 'vinxa.meetings_cache.v1';

export class ApiClientError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function loadStoredSession(): AuthSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as AuthSession) : null;
  } catch {
    return null;
  }
}

export function saveStoredSession(session: AuthSession | null): void {
  if (!session) {
    localStorage.removeItem(SESSION_KEY);
  } else {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }
}

export function loadOfflineQueue(): OfflineQueuedSegment[] {
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
    return raw ? (JSON.parse(raw) as OfflineQueuedSegment[]) : [];
  } catch {
    return [];
  }
}

export function enqueueOfflineSegment(item: OfflineQueuedSegment): OfflineQueuedSegment[] {
  const queue = [...loadOfflineQueue(), item];
  localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(queue));
  return queue;
}

export function saveOfflineQueue(items: OfflineQueuedSegment[]): void {
  localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(items));
}

export function loadCachedMeetings<T>(): T[] {
  try {
    const raw = localStorage.getItem(MEETINGS_CACHE_KEY);
    return raw ? (JSON.parse(raw) as T[]) : [];
  } catch {
    return [];
  }
}

export function saveCachedMeetings<T>(items: T[]): void {
  try {
    localStorage.setItem(MEETINGS_CACHE_KEY, JSON.stringify(items));
  } catch {
    // ignore storage quota errors
  }
}

export function getApiBaseUrl(): string {
  if (typeof window !== 'undefined' && (window as unknown as { __VINXA_API_URL__?: string }).__VINXA_API_URL__) {
    return (window as unknown as { __VINXA_API_URL__: string }).__VINXA_API_URL__;
  }
  const viteEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  if (viteEnv?.VITE_API_URL) {
    return viteEnv.VITE_API_URL.replace(/\/$/, '');
  }
  return '';
}

export function getPublicAppOrigin(): string {
  if (typeof window !== 'undefined') {
    const origin = window.location.origin;
    if (
      origin &&
      !origin.startsWith('http://localhost') &&
      !origin.startsWith('https://localhost') &&
      !origin.startsWith('capacitor://')
    ) {
      return origin;
    }
  }
  const apiBase = getApiBaseUrl();
  if (apiBase) return apiBase;
  return typeof window !== 'undefined' ? window.location.origin : '';
}

export function buildWsUrl(meetingId: string, token: string, lastSequence = 0): string {
  const base = getApiBaseUrl();
  if (base) {
    const u = new URL(base);
    u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:';
    u.pathname = `/ws/v1/meetings/${encodeURIComponent(meetingId)}`;
    u.search = `?token=${encodeURIComponent(token)}&lastSequence=${lastSequence}`;
    return u.toString();
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/v1/meetings/${encodeURIComponent(meetingId)}?token=${encodeURIComponent(token)}&lastSequence=${lastSequence}`;
}

let sessionListener: ((s: AuthSession | null) => void) | null = null;
let refreshPromise: Promise<AuthSession | null> | null = null;

export function setSessionUpdateListener(cb: ((s: AuthSession | null) => void) | null): void {
  sessionListener = cb;
}

export function triggerFileDownload(
  filename: string,
  content: string,
  contentType = 'text/plain',
  isBase64 = false
): void {
  let blob: Blob;
  if (isBase64) {
    const binary = atob(content);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    blob = new Blob([bytes], { type: contentType });
  } else {
    blob = new Blob([content], { type: contentType });
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

async function tryRefreshSession(): Promise<AuthSession | null> {
  if (refreshPromise) return refreshPromise;
  const stored = loadStoredSession();
  if (!stored?.refreshToken) return null;

  refreshPromise = (async () => {
    try {
      const res = await fetch(`${getApiBaseUrl()}/api/v1/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: stored.refreshToken })
      });
      if (!res.ok) {
        saveStoredSession(null);
        sessionListener?.(null);
        return null;
      }
      const next = (await res.json()) as AuthSession;
      saveStoredSession(next);
      sessionListener?.(next);
      return next;
    } catch {
      return null;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

export async function apiRequest<T>(
  path: string,
  opts: {
    method?: string;
    token?: string;
    body?: unknown;
    rawBody?: BodyInit;
    headers?: Record<string, string>;
    _retried?: boolean;
  } = {}
): Promise<T> {
  const headers: Record<string, string> = {
    ...(opts.rawBody ? {} : { 'Content-Type': 'application/json' }),
    ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    ...(opts.headers ?? {})
  };

  const res = await fetch(`${getApiBaseUrl()}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    ...(opts.rawBody !== undefined
      ? { body: opts.rawBody }
      : opts.body !== undefined
        ? { body: JSON.stringify(opts.body) }
        : {})
  });

  if (res.status === 401 && opts.token && !opts._retried && !path.startsWith('/api/v1/auth/')) {
    const refreshed = await tryRefreshSession();
    if (refreshed?.accessToken) {
      return apiRequest<T>(path, { ...opts, token: refreshed.accessToken, _retried: true });
    }
  }

  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;

  if (!res.ok) {
    const errEnv = parsed as ApiErrorEnvelope | null;
    throw new ApiClientError(
      res.status,
      errEnv?.error?.code ?? 'HTTP_ERROR',
      errEnv?.error?.message ?? `Request failed with status ${res.status}`
    );
  }

  return parsed as T;
}
