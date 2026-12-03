import http from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { IntelligenceEngine } from './ai/intelligenceEngine.ts';
import { ApiRouter } from './api/httpContext.ts';
import { registerAllRoutes } from './api/routes.ts';
import { MeetingWebSocketGateway } from './api/wsGateway.ts';
import { loadConfig, type AppConfig } from './core/config.ts';
import { StructuredLogger } from './core/logger.ts';
import { SlidingWindowRateLimiter } from './core/rateLimiter.ts';
import { openDatabase } from './models/db.ts';
import { RecordingService } from './recording/recordingService.ts';
import { AuditService } from './services/auditService.ts';
import { AuthService } from './services/authService.ts';
import { EnterpriseService } from './services/enterpriseService.ts';
import { MeetingService } from './services/meetingService.ts';
import { SpeechPipeline } from './speech/sttPipeline.ts';
import { RetentionWorker } from './workers/retentionWorker.ts';

export interface VinxaAppInstance {
  server: http.Server;
  db: DatabaseSync;
  config: AppConfig;
  wsGateway: MeetingWebSocketGateway;
  authService: AuthService;
  meetingService: MeetingService;
  enterpriseService: EnterpriseService;
  speechPipeline: SpeechPipeline;
  retentionWorker: RetentionWorker;
  close: () => Promise<void>;
}

export function createVinxaApp(configOverrides: Partial<AppConfig> = {}): VinxaAppInstance {
  const config = loadConfig(configOverrides);
  const logger = new StructuredLogger();
  const db = openDatabase(config.databasePath);
  const rateLimiter = new SlidingWindowRateLimiter(config.rateLimitWindowMs, config.rateLimitMaxRequests);

  const auditService = new AuditService(db);
  const authService = new AuthService(db, config, auditService);
  const intelligence = new IntelligenceEngine(config);
  const recordingService = new RecordingService(db, config);
  const meetingService = new MeetingService({
    db,
    intelligence,
    recordingService,
    audit: auditService
  });
  const enterpriseService = new EnterpriseService({
    db,
    intelligence,
    meetings: meetingService,
    audit: auditService
  });
  const speechPipeline = new SpeechPipeline(config);
  const retentionWorker = new RetentionWorker({ db, recordingService, audit: auditService });

  const router = new ApiRouter({ config, logger, rateLimiter, authService });
  let wsGateway: MeetingWebSocketGateway | null = null;

  registerAllRoutes({
    router,
    db,
    config,
    authService,
    meetingService,
    recordingService,
    enterpriseService,
    speechPipeline,
    auditService,
    retentionWorker,
    getWsGateway: () => wsGateway
  });

  const server = http.createServer((req, res) => {
    void router.handle(req, res);
  });

  wsGateway = new MeetingWebSocketGateway({
    server,
    authService,
    meetingService,
    logger
  });

  return {
    server,
    db,
    config,
    wsGateway,
    authService,
    meetingService,
    enterpriseService,
    speechPipeline,
    retentionWorker,
    close: () =>
      new Promise((resolve) => {
        wsGateway?.closeAll();
        server.close(() => {
          db.close();
          resolve();
        });
      })
  };
}
