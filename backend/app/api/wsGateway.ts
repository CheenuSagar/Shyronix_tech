import type http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type { StructuredLogger } from '../core/logger.ts';
import { assertPermission } from '../security/rbac.ts';
import type { AuthService } from '../services/authService.ts';
import type { MeetingService } from '../services/meetingService.ts';
import { detectLanguageTag } from '../speech/sttPipeline.ts';

interface RoomClient {
  ws: WebSocket;
  userId: string;
  orgId: string;
  meetingId: string;
}

export class MeetingWebSocketGateway {
  private readonly wss: WebSocketServer;
  private readonly rooms = new Map<string, Set<RoomClient>>();
  private readonly authService: AuthService;
  private readonly meetingService: MeetingService;
  private readonly logger: StructuredLogger;

  constructor(deps: {
    server: http.Server;
    authService: AuthService;
    meetingService: MeetingService;
    logger: StructuredLogger;
  }) {
    this.authService = deps.authService;
    this.meetingService = deps.meetingService;
    this.logger = deps.logger;
    this.wss = new WebSocketServer({ noServer: true });

    deps.server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? '127.0.0.1'}`);
      const match = url.pathname.match(/^\/ws\/v1\/meetings\/([^/]+)$/);
      if (!match) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }

      const meetingId = decodeURIComponent(match[1]);
      const token = url.searchParams.get('token') ?? '';
      const lastSequence = Number(url.searchParams.get('lastSequence') ?? 0);

      try {
        const actor = this.authService.verifyAccessToken(token);
        assertPermission(actor.role, 'meeting:read');
        this.meetingService.getMeeting(actor.orgId, meetingId);

        this.wss.handleUpgrade(req, socket, head, (ws) => {
          this.onConnect(ws, { ...actor, meetingId, lastSequence });
        });
      } catch {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
      }
    });
  }

  broadcast(meetingId: string, event: Record<string, unknown>): void {
    const clients = this.rooms.get(meetingId);
    if (!clients) return;
    const payload = JSON.stringify(event);
    for (const c of clients) {
      if (c.ws.readyState === WebSocket.OPEN) {
        c.ws.send(payload);
      }
    }
  }

  closeAll(): void {
    for (const clients of this.rooms.values()) {
      for (const c of clients) {
        c.ws.close();
      }
    }
    this.rooms.clear();
    this.wss.close();
  }

  private onConnect(
    ws: WebSocket,
    ctx: { userId: string; orgId: string; role: 'owner' | 'admin' | 'member' | 'viewer'; meetingId: string; lastSequence: number }
  ): void {
    const client: RoomClient = { ws, userId: ctx.userId, orgId: ctx.orgId, meetingId: ctx.meetingId };
    let set = this.rooms.get(ctx.meetingId);
    if (!set) {
      set = new Set();
      this.rooms.set(ctx.meetingId, set);
    }
    set.add(client);

    // Send initial connection ack + replay any missed transcript segments since lastSequence
    const missed = this.meetingService.listTranscriptSegments(ctx.orgId, ctx.meetingId, ctx.lastSequence);
    ws.send(
      JSON.stringify({
        type: 'connection.ready',
        meetingId: ctx.meetingId,
        replayedCount: missed.length,
        segments: missed
      })
    );

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8')) as {
          type?: string;
          speakerLabel?: string;
          text?: string;
          startMs?: number;
          endMs?: number;
          language?: 'en-IN' | 'hi-IN' | 'hi-en' | 'auto';
          chunkBytes?: number;
          rmsLevel?: number;
        };

        if (msg.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', timestamp: new Date().toISOString() }));
          return;
        }

        if (msg.type === 'audio.chunk') {
          // Live audio energy telemetry & optional server-side VAD acknowledgment
          this.broadcast(ctx.meetingId, {
            type: 'audio.telemetry',
            meetingId: ctx.meetingId,
            rmsLevel: msg.rmsLevel ?? 0,
            chunkBytes: msg.chunkBytes ?? 0,
            timestamp: new Date().toISOString()
          });
          return;
        }

        if (msg.type === 'transcript.partial' && msg.text) {
          assertPermission(ctx.role, 'transcript:write');
          this.broadcast(ctx.meetingId, {
            type: 'transcript.partial',
            meetingId: ctx.meetingId,
            speakerLabel: msg.speakerLabel ?? 'Speaker 1',
            text: msg.text,
            language: msg.language && msg.language !== 'auto' ? msg.language : detectLanguageTag(msg.text),
            timestamp: new Date().toISOString()
          });
          return;
        }

        if (msg.type === 'transcript.final' && msg.text) {
          assertPermission(ctx.role, 'transcript:write');
          const saved = this.meetingService.addTranscriptSegment(ctx.orgId, ctx.meetingId, {
            speakerLabel: msg.speakerLabel ?? 'Speaker 1',
            text: msg.text,
            startMs: msg.startMs,
            endMs: msg.endMs,
            language: msg.language ?? 'auto',
            isPartial: false,
            source: 'live_ws'
          });
          this.broadcast(ctx.meetingId, {
            type: 'transcript.segment',
            meetingId: ctx.meetingId,
            segment: saved
          });
        }
      } catch (err) {
        ws.send(
          JSON.stringify({
            type: 'error',
            message: err instanceof Error ? err.message : 'Invalid WebSocket message'
          })
        );
      }
    });

    ws.on('close', () => {
      const room = this.rooms.get(ctx.meetingId);
      if (room) {
        room.delete(client);
        if (room.size === 0) {
          this.rooms.delete(ctx.meetingId);
        }
      }
      this.logger.info('ws.disconnect', { meetingId: ctx.meetingId, userId: ctx.userId });
    });
  }
}
