import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');

export interface AppConfig {
  env: string;
  port: number;
  host: string;
  frontendOrigin: string;
  databasePath: string;
  jwtSecret: string;
  refreshSecret: string;
  tokenTtlSeconds: number;
  refreshTtlSeconds: number;
  rateLimitWindowMs: number;
  rateLimitMaxRequests: number;
  sttProvider: string;
  aiProvider: string;
  openaiApiKey: string;
  deepgramApiKey: string;
  sarvamApiKey: string;
  geminiApiKey: string;
  defaultRetentionDays: number;
  enableAutoRedaction: boolean;
  recordingsDir: string;
  serveStaticWeb: boolean;
  turnUrls: string;
  turnUsername: string;
  turnCredential: string;
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const dbPathRaw = overrides.databasePath ?? process.env.DATABASE_PATH ?? path.join(REPO_ROOT, 'data', 'vinxa-live.db');
  const resolvedDbPath = dbPathRaw === ':memory:' ? ':memory:' : path.resolve(REPO_ROOT, dbPathRaw);
  const recordingsDir = overrides.recordingsDir ?? path.join(REPO_ROOT, 'data', 'recordings');

  return {
    env: overrides.env ?? process.env.NODE_ENV ?? 'development',
    port: overrides.port ?? Number(process.env.PORT ?? 4000),
    host: overrides.host ?? process.env.HOST ?? '127.0.0.1',
    frontendOrigin: overrides.frontendOrigin ?? process.env.FRONTEND_ORIGIN ?? 'http://127.0.0.1:5173',
    databasePath: resolvedDbPath,
    jwtSecret: overrides.jwtSecret ?? process.env.JWT_SECRET ?? 'vinxa-dev-jwt-secret-change-in-production-32chars',
    refreshSecret: overrides.refreshSecret ?? process.env.REFRESH_SECRET ?? 'vinxa-dev-refresh-secret-change-in-prod-32chars',
    tokenTtlSeconds: overrides.tokenTtlSeconds ?? Number(process.env.TOKEN_TTL_SECONDS ?? 3600),
    refreshTtlSeconds: overrides.refreshTtlSeconds ?? Number(process.env.REFRESH_TTL_SECONDS ?? 604800),
    rateLimitWindowMs: overrides.rateLimitWindowMs ?? Number(process.env.RATE_LIMIT_WINDOW_MS ?? 60000),
    rateLimitMaxRequests: overrides.rateLimitMaxRequests ?? Number(process.env.RATE_LIMIT_MAX_REQUESTS ?? 200),
    sttProvider: overrides.sttProvider ?? process.env.STT_PROVIDER ?? 'local',
    aiProvider: overrides.aiProvider ?? process.env.AI_PROVIDER ?? 'local',
    openaiApiKey: overrides.openaiApiKey ?? process.env.OPENAI_API_KEY ?? '',
    deepgramApiKey: overrides.deepgramApiKey ?? process.env.DEEPGRAM_API_KEY ?? '',
    sarvamApiKey: overrides.sarvamApiKey ?? process.env.SARVAM_API_KEY ?? '',
    geminiApiKey: overrides.geminiApiKey ?? process.env.GEMINI_API_KEY ?? '',
    defaultRetentionDays: overrides.defaultRetentionDays ?? Number(process.env.DEFAULT_RETENTION_DAYS ?? 90),
    enableAutoRedaction: overrides.enableAutoRedaction ?? (process.env.ENABLE_AUTO_REDACTION ?? 'true') === 'true',
    recordingsDir,
    serveStaticWeb: overrides.serveStaticWeb ?? (process.env.SERVE_STATIC_WEB ?? 'false') === 'true',
    turnUrls: overrides.turnUrls ?? process.env.TURN_URLS ?? '',
    turnUsername: overrides.turnUsername ?? process.env.TURN_USERNAME ?? '',
    turnCredential: overrides.turnCredential ?? process.env.TURN_CREDENTIAL ?? ''
  };
}
