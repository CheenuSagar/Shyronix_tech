import fs from 'node:fs';
import type http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import type { OrgRole } from '../../../packages/shared-types/src/index.ts';
import { REPO_ROOT, type AppConfig } from '../core/config.ts';
import { ApiError, formatErrorEnvelope } from '../core/errors.ts';
import type { StructuredLogger } from '../core/logger.ts';
import type { SlidingWindowRateLimiter } from '../core/rateLimiter.ts';
import type { AuthService } from '../services/authService.ts';

export interface AuthActor {
  userId: string;
  orgId: string;
  email: string;
  role: OrgRole;
  displayName?: string;
  scopedMeetingId?: string;
}

export interface RouteRequest {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: URL;
  params: Record<string, string>;
  requestId: string;
  ipAddress: string;
  actor?: AuthActor;
  readJson: () => Promise<unknown>;
  readRawBuffer: (maxBytes?: number) => Promise<Buffer>;
}

export type RouteHandler = (ctx: RouteRequest) => Promise<unknown> | unknown;

interface CompiledRoute {
  method: string;
  pattern: string;
  regex: RegExp;
  paramNames: string[];
  requireAuth: boolean;
  handler: RouteHandler;
}

export class ApiRouter {
  private readonly routes: CompiledRoute[] = [];
  private readonly config: AppConfig;
  private readonly logger: StructuredLogger;
  private readonly rateLimiter: SlidingWindowRateLimiter;
  private readonly authService: AuthService;

  constructor(deps: {
    config: AppConfig;
    logger: StructuredLogger;
    rateLimiter: SlidingWindowRateLimiter;
    authService: AuthService;
  }) {
    this.config = deps.config;
    this.logger = deps.logger;
    this.rateLimiter = deps.rateLimiter;
    this.authService = deps.authService;
  }

  register(method: string, pattern: string, handler: RouteHandler, opts: { auth?: boolean } = {}): void {
    const paramNames: string[] = [];
    const regexSource = pattern
      .split('/')
      .map((part) => {
        if (part.startsWith(':')) {
          paramNames.push(part.slice(1));
          return '([^/]+)';
        }
        return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      })
      .join('/');
    this.routes.push({
      method: method.toUpperCase(),
      pattern,
      regex: new RegExp(`^${regexSource}$`),
      paramNames,
      requireAuth: opts.auth ?? true,
      handler
    });
  }

  async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const requestId = crypto.randomUUID();
    const startMs = Date.now();
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
    const ipAddress = req.socket.remoteAddress ?? '127.0.0.1';

    this.applySecurityHeaders(req, res, requestId);

    if (method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Rate limiting per IP + route bucket
    const rl = this.rateLimiter.check(`${ipAddress}`);
    res.setHeader('X-RateLimit-Limit', String(rl.limit));
    res.setHeader('X-RateLimit-Remaining', String(rl.remaining));
    res.setHeader('X-RateLimit-Reset', String(rl.resetAtEpochSec));

    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      const { statusCode, body } = formatErrorEnvelope(
        new ApiError(429, 'RATE_LIMIT_EXCEEDED', 'Too many requests; please retry shortly'),
        requestId
      );
      this.sendJson(res, statusCode, body);
      return;
    }

    try {
      const matched = this.matchRoute(method, url.pathname);
      if (!matched) {
        if (this.config.serveStaticWeb && method === 'GET' && !url.pathname.startsWith('/api/') && !url.pathname.startsWith('/ws/')) {
          if (this.tryServeStaticWeb(url.pathname, res)) {
            return;
          }
        }
        throw new ApiError(404, 'ROUTE_NOT_FOUND', `No endpoint for ${method} ${url.pathname}`);
      }

      let actor: AuthActor | undefined;
      if (matched.route.requireAuth) {
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
          throw new ApiError(401, 'UNAUTHORIZED', 'Missing Bearer authorization header');
        }
        actor = this.authService.verifyAccessToken(authHeader.slice(7).trim());
        // Enforce meeting-scoped guest token isolation
        if (actor.scopedMeetingId) {
          const targetMeetingId = matched.params.id ?? url.searchParams.get('meetingId');
          const allowedGuestPath =
            url.pathname === '/api/v1/rtc/ice-servers' ||
            (targetMeetingId === actor.scopedMeetingId &&
              (url.pathname.startsWith(`/api/v1/meetings/${actor.scopedMeetingId}`) ||
                url.pathname === '/api/v1/decisions' ||
                url.pathname === '/api/v1/action-items'));
          if (!allowedGuestPath) {
            throw new ApiError(403, 'GUEST_SCOPE_FORBIDDEN', 'Guest call token is restricted to its invited meeting');
          }
        }
      }

      const ctx: RouteRequest = {
        req,
        res,
        url,
        params: matched.params,
        requestId,
        ipAddress,
        actor,
        readJson: () => readJsonBody(req),
        readRawBuffer: (maxBytes) => readRawBody(req, maxBytes)
      };

      const result = await matched.route.handler(ctx);
      if (!res.headersSent && !res.writableEnded) {
        const statusCode = method === 'POST' && result !== null ? 200 : 200;
        if (result === undefined) {
          res.writeHead(204);
          res.end();
        } else {
          this.sendJson(res, statusCode, result);
        }
      }

      this.logger.info('http.request', {
        requestId,
        method,
        path: url.pathname,
        status: res.statusCode,
        durationMs: Date.now() - startMs,
        userId: actor?.userId
      });
    } catch (err) {
      const { statusCode, body } = formatErrorEnvelope(err, requestId);
      if (!res.writableEnded) {
        this.sendJson(res, statusCode, body);
      }
      this.logger.warn('http.error', {
        requestId,
        method,
        path: url.pathname,
        status: statusCode,
        code: (body as { error: { code: string } }).error.code
      });
    }
  }

  private matchRoute(method: string, pathname: string): { route: CompiledRoute; params: Record<string, string> } | null {
    for (const route of this.routes) {
      if (route.method !== method) continue;
      const match = pathname.match(route.regex);
      if (!match) continue;
      const params: Record<string, string> = {};
      route.paramNames.forEach((name, idx) => {
        params[name] = decodeURIComponent(match[idx + 1] ?? '');
      });
      return { route, params };
    }
    return null;
  }

  private applySecurityHeaders(req: http.IncomingMessage, res: http.ServerResponse, requestId: string): void {
    const origin = req.headers.origin;
    const configuredOrigins = this.config.frontendOrigin
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const allowAll = configuredOrigins.includes('*');
    const allowedOrigins = new Set([
      ...configuredOrigins,
      'http://localhost:5173',
      'http://127.0.0.1:5173',
      'http://localhost:4173',
      'http://127.0.0.1:4173',
      'tauri://localhost'
    ]);
    if (allowAll) {
      res.setHeader('Access-Control-Allow-Origin', origin ?? '*');
      if (origin) res.setHeader('Vary', 'Origin');
    } else if (origin && allowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    } else if (!origin) {
      res.setHeader('Access-Control-Allow-Origin', configuredOrigins[0] ?? '*');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Request-Id');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Request-Id', requestId);
  }

  private sendJson(res: http.ServerResponse, statusCode: number, payload: unknown): void {
    const json = JSON.stringify(payload);
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(json)
    });
    res.end(json);
  }

  private tryServeStaticWeb(pathname: string, res: http.ServerResponse): boolean {
    const distDir = path.join(REPO_ROOT, 'apps', 'web', 'dist');
    if (!fs.existsSync(distDir)) return false;

    const cleanPath = path.normalize(pathname === '/' ? '/index.html' : pathname).replace(/^(\.\.[/\\])+/, '');
    let targetPath = path.join(distDir, cleanPath);
    if (!fs.existsSync(targetPath) || fs.statSync(targetPath).isDirectory()) {
      targetPath = path.join(distDir, 'index.html');
    }
    if (!targetPath.startsWith(distDir) || !fs.existsSync(targetPath)) return false;

    const ext = path.extname(targetPath).toLowerCase();
    const mimeTypes: Record<string, string> = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.ico': 'image/x-icon'
    };
    const data = fs.readFileSync(targetPath);
    res.writeHead(200, {
      'Content-Type': mimeTypes[ext] ?? 'application/octet-stream',
      'Content-Length': data.length
    });
    res.end(data);
    return true;
  }
}

async function readRawBody(req: http.IncomingMessage, maxBytes = 25 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new ApiError(413, 'PAYLOAD_TOO_LARGE', `Request body exceeds ${maxBytes} bytes`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const raw = await readRawBody(req, 2 * 1024 * 1024);
  if (raw.length === 0) return {};
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch {
    throw new ApiError(400, 'INVALID_JSON', 'Malformed JSON request body');
  }
}
