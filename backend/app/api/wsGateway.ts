import crypto from 'node:crypto';
import type http from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import type { StructuredLogger } from '../core/logger.ts';
import { assertPermission } from '../security/rbac.ts';
import type { AuthService } from '../services/authService.ts';
import type { MeetingService } from '../services/meetingService.ts';
import { detectLanguageTag } from '../speech/sttPipeline.ts';

interface RoomClient {
  ws: WebSocket;
  peerId: string;
  userId: string;
  displayName: string;
  orgId: string;
  meetingId: string;
  micEnabled: boolean;
  camEnabled: boolean;
  screenSharing: boolean;
}

export class MeetingWebSocketGateway {
  private readonly wss: WebSocketServer;
  private readonly rooms = new Map<string, Set<RoomClient>>();
  private readonly sseStreams = new Map<string, Set<http.ServerResponse>>();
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
        if (actor.scopedMeetingId && actor.scopedMeetingId !== meetingId) {
          throw new Error('Guest token restricted to another meeting');
        }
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

  broadcast(meetingId: string, event: Record<string, unknown>, excludePeerId?: string): void {
    const payload = JSON.stringify(event);
    const clients = this.rooms.get(meetingId);
    if (clients) {
      for (const c of clients) {
        if (excludePeerId && c.peerId === excludePeerId) continue;
        if (c.ws.readyState === WebSocket.OPEN) {
          c.ws.send(payload);
        }
      }
    }
    const sseClients = this.sseStreams.get(meetingId);
    if (sseClients && sseClients.size > 0) {
      const sseFrame = `data: ${payload}\n\n`;
      for (const res of sseClients) {
        if (!res.writableEnded) {
          res.write(sseFrame);
        }
      }
    }
  }

  subscribeSse(orgId: string, meetingId: string, req: http.IncomingMessage, res: http.ServerResponse, lastSequence = 0): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive'
    });

    let set = this.sseStreams.get(meetingId);
    if (!set) {
      set = new Set();
      this.sseStreams.set(meetingId, set);
    }
    set.add(res);

    res.write(`data: ${JSON.stringify({ type: 'sse.ready', meetingId, timestamp: new Date().toISOString() })}\n\n`);
    const missed = this.meetingService.listTranscriptSegments(orgId, meetingId, lastSequence);
    if (missed.length > 0) {
      res.write(`data: ${JSON.stringify({ type: 'transcript.replay', meetingId, segments: missed })}\n\n`);
    }

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': ping\n\n');
      }
    }, 20000);

    const cleanup = () => {
      clearInterval(heartbeat);
      const current = this.sseStreams.get(meetingId);
      if (current) {
        current.delete(res);
        if (current.size === 0) {
          this.sseStreams.delete(meetingId);
        }
      }
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
  }

  sendToPeer(meetingId: string, targetPeerId: string, event: Record<string, unknown>): void {
    const clients = this.rooms.get(meetingId);
    if (!clients) return;
    const payload = JSON.stringify(event);
    for (const c of clients) {
      if (c.peerId === targetPeerId && c.ws.readyState === WebSocket.OPEN) {
        c.ws.send(payload);
        break;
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
    for (const sseSet of this.sseStreams.values()) {
      for (const res of sseSet) {
        if (!res.writableEnded) res.end();
      }
    }
    this.sseStreams.clear();
    this.wss.close();
  }

  private onConnect(
    ws: WebSocket,
    ctx: {
      userId: string;
      orgId: string;
      displayName: string;
      role: 'owner' | 'admin' | 'member' | 'viewer';
      meetingId: string;
      lastSequence: number;
    }
  ): void {
    const peerId = `peer_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
    const client: RoomClient = {
      ws,
      peerId,
      userId: ctx.userId,
      displayName: ctx.displayName || 'Participant',
      orgId: ctx.orgId,
      meetingId: ctx.meetingId,
      micEnabled: true,
      camEnabled: false,
      screenSharing: false
    };

    let set = this.rooms.get(ctx.meetingId);
    if (!set) {
      set = new Set();
      this.rooms.set(ctx.meetingId, set);
    }

    const existingPeers = Array.from(set).map((p) => ({
      peerId: p.peerId,
      displayName: p.displayName,
      micEnabled: p.micEnabled,
      camEnabled: p.camEnabled,
      screenSharing: p.screenSharing
    }));

    set.add(client);

    const missed = this.meetingService.listTranscriptSegments(ctx.orgId, ctx.meetingId, ctx.lastSequence);
    ws.send(
      JSON.stringify({
        type: 'connection.ready',
        meetingId: ctx.meetingId,
        selfPeerId: peerId,
        selfDisplayName: client.displayName,
        peers: existingPeers,
        replayedCount: missed.length,
        segments: missed
      })
    );

    // Notify existing room participants that a new peer joined
    this.broadcast(
      ctx.meetingId,
      {
        type: 'room.peer_joined',
        meetingId: ctx.meetingId,
        peer: {
          peerId,
          displayName: client.displayName,
          micEnabled: client.micEnabled,
          camEnabled: client.camEnabled,
          screenSharing: client.screenSharing
        }
      },
      peerId
    );

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString('utf8')) as {
          type?: string;
          targetPeerId?: string;
          sdp?: unknown;
          candidate?: unknown;
          micEnabled?: boolean;
          camEnabled?: boolean;
          screenSharing?: boolean;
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

        // --- WebRTC Signaling Relay ---
        if ((msg.type === 'rtc.offer' || msg.type === 'rtc.answer' || msg.type === 'rtc.ice_candidate') && msg.targetPeerId) {
          this.sendToPeer(ctx.meetingId, msg.targetPeerId, {
            type: msg.type,
            fromPeerId: peerId,
            fromDisplayName: client.displayName,
            ...(msg.sdp !== undefined ? { sdp: msg.sdp } : {}),
            ...(msg.candidate !== undefined ? { candidate: msg.candidate } : {})
          });
          return;
        }

        if (msg.type === 'rtc.media_state') {
          if (typeof msg.micEnabled === 'boolean') client.micEnabled = msg.micEnabled;
          if (typeof msg.camEnabled === 'boolean') client.camEnabled = msg.camEnabled;
          if (typeof msg.screenSharing === 'boolean') client.screenSharing = msg.screenSharing;
          this.broadcast(
            ctx.meetingId,
            {
              type: 'rtc.media_state',
              peerId,
              displayName: client.displayName,
              micEnabled: client.micEnabled,
              camEnabled: client.camEnabled,
              screenSharing: client.screenSharing
            },
            peerId
          );
          return;
        }

        if (msg.type === 'audio.chunk') {
          this.broadcast(ctx.meetingId, {
            type: 'audio.telemetry',
            meetingId: ctx.meetingId,
            peerId,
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
            speakerLabel: msg.speakerLabel ?? client.displayName,
            text: msg.text,
            language: msg.language && msg.language !== 'auto' ? msg.language : detectLanguageTag(msg.text),
            timestamp: new Date().toISOString()
          });
          return;
        }

        if (msg.type === 'transcript.final' && msg.text) {
          assertPermission(ctx.role, 'transcript:write');
          const saved = this.meetingService.addTranscriptSegment(ctx.orgId, ctx.meetingId, {
            speakerLabel: msg.speakerLabel ?? client.displayName,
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
        this.broadcast(ctx.meetingId, {
          type: 'room.peer_left',
          meetingId: ctx.meetingId,
          peerId,
          displayName: client.displayName
        });
        if (room.size === 0) {
          this.rooms.delete(ctx.meetingId);
        }
      }
      this.logger.info('ws.disconnect', { meetingId: ctx.meetingId, userId: ctx.userId, peerId });
    });
  }
}
