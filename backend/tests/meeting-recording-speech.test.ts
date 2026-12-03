import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { createVinxaApp, type VinxaAppInstance } from '../app/appFactory.ts';
import { parseIndianDeadline } from '../app/speech/indianDates.ts';
import { redactSensitiveInfo } from '../app/speech/piiRedactor.ts';
import { generateMultiSpeakerWav } from '../app/speech/wavCodec.ts';

async function startTempServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vinxa-test-'));
  const app = createVinxaApp({
    databasePath: path.join(tmpDir, 'test.db'),
    recordingsDir: path.join(tmpDir, 'recordings'),
    port: 0,
    rateLimitMaxRequests: 500
  });
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', () => resolve()));
  const addr = app.server.address() as { port: number };
  return { app, tmpDir, port: addr.port, baseUrl: `http://127.0.0.1:${addr.port}` };
}

describe('Phase 1 & 2: Recording, Real WAV Audio Pipeline, WebSocket Streaming, PII Redaction, and Indian Dates', () => {
  let app: VinxaAppInstance;
  let tmpDir: string;
  let baseUrl: string;
  let port: number;
  let token: string;

  beforeEach(async () => {
    const started = await startTempServer();
    app = started.app;
    tmpDir = started.tmpDir;
    baseUrl = started.baseUrl;
    port = started.port;

    const reg = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'rohan@vinxa.in',
        password: 'SecurePassword1!',
        fullName: 'Rohan Verma',
        organizationName: 'Verma Tech'
      })
    }).then((r) => r.json());
    token = reg.accessToken;
  });

  afterEach(async () => {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('processes real 2-speaker WAV audio fixture, rejects empty/invalid audio, and purges files on delete', async () => {
    const meeting = await fetch(`${baseUrl}/api/v1/meetings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ title: 'Two Speaker Audio Verification', language: 'auto' })
    }).then((r) => r.json());

    // 1. Empty audio rejected
    const emptyRes = await fetch(`${baseUrl}/api/v1/meetings/${meeting.id}/recordings/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'audio/wav', Authorization: `Bearer ${token}` },
      body: new Uint8Array(0)
    });
    assert.equal(emptyRes.status, 400);

    // 2. Invalid/corrupted audio rejected
    const invalidRes = await fetch(`${baseUrl}/api/v1/meetings/${meeting.id}/recordings/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'audio/wav', Authorization: `Bearer ${token}` },
      body: new Uint8Array(Buffer.from('NOT_A_REAL_WAV_FILE_PAYLOAD_12345678901234567890'))
    });
    assert.equal(invalidRes.status, 400);

    // 3. Valid 2-speaker WAV audio fixture accepted & diarized
    const wavFixture = generateMultiSpeakerWav([
      { speaker: 'Speaker 1', durationMs: 2000, frequencyHz: 140 },
      { speaker: 'Speaker 2', durationMs: 2000, frequencyHz: 245 }
    ]);
    const uploadRes = await fetch(`${baseUrl}/api/v1/meetings/${meeting.id}/recordings/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'audio/wav', Authorization: `Bearer ${token}` },
      body: new Uint8Array(wavFixture)
    });
    assert.equal(uploadRes.status, 200);
    const uploaded = await uploadRes.json();
    assert.equal(uploaded.recording.status, 'uploaded');
    assert.ok(uploaded.recording.checksumSha256);
    assert.ok(uploaded.transcription.segments.length >= 2);
    const speakers = new Set(uploaded.transcription.segments.map((s: { speakerLabel: string }) => s.speakerLabel));
    assert.ok(speakers.has('Speaker 1') && speakers.has('Speaker 2'));

    // File exists on disk before delete
    const storedPath = path.join(tmpDir, 'recordings', uploaded.recording.storageKey);
    assert.equal(fs.existsSync(storedPath), true);

    // Delete meeting purges audio file & meeting record
    const delRes = await fetch(`${baseUrl}/api/v1/meetings/${meeting.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(delRes.status, 200);
    assert.equal(fs.existsSync(storedPath), false);
  });

  it('streams live transcript over WebSocket and replays missed segments after disconnection', async () => {
    const meeting = await fetch(`${baseUrl}/api/v1/meetings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ title: 'Live Hinglish Sync', language: 'hi-en' })
    }).then((r) => r.json());

    const ws1 = new WebSocket(`ws://127.0.0.1:${port}/ws/v1/meetings/${meeting.id}?token=${token}`);
    const received1: Array<{ type: string; segment?: { sequence: number; text: string } }> = [];

    await new Promise<void>((resolve) => {
      ws1.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        received1.push(msg);
        if (msg.type === 'connection.ready') resolve();
      });
    });

    ws1.send(
      JSON.stringify({
        type: 'transcript.final',
        speakerLabel: 'Speaker 1',
        text: 'Kal sham tak design finalize karna hai.'
      })
    );

    await new Promise<void>((resolve) => {
      const check = () => {
        if (received1.some((m) => m.type === 'transcript.segment')) resolve();
        else setTimeout(check, 20);
      };
      check();
    });
    ws1.close();

    // Add another segment while disconnected
    await fetch(`${baseUrl}/api/v1/meetings/${meeting.id}/transcripts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ speakerLabel: 'Speaker 2', text: 'Agreed, we approved the Q3 release.' })
    });

    // Reconnect with lastSequence=1 -> must replay sequence 2
    const ws2 = new WebSocket(`ws://127.0.0.1:${port}/ws/v1/meetings/${meeting.id}?token=${token}&lastSequence=1`);
    const readyPayload = await new Promise<{ replayedCount: number; segments: Array<{ sequence: number }> }>((resolve) => {
      ws2.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'connection.ready') resolve(msg);
      });
    });
    assert.equal(readyPayload.replayedCount, 1);
    assert.equal(readyPayload.segments[0].sequence, 2);
    ws2.close();
  });

  it('detects and redacts Indian PII and resolves Hinglish deadlines', () => {
    const sensitive = 'My Aadhaar is 4512 8899 1234, PAN is ABCDE1234F, UPI is rohan@oksbi, phone 9876543210, email rohan@example.in';
    const res = redactSensitiveInfo(sensitive);
    assert.equal(res.hasPii, true);
    assert.ok(res.piiTypes.includes('AADHAAR'));
    assert.ok(res.piiTypes.includes('PAN'));
    assert.ok(res.piiTypes.includes('PHONE_IN'));
    assert.ok(res.piiTypes.includes('UPI'));
    assert.ok(res.piiTypes.includes('EMAIL'));
    assert.ok(!res.redactedText.includes('4512 8899 1234'));
    assert.ok(!res.redactedText.includes('ABCDE1234F'));

    const ref = new Date('2026-12-03T10:00:00Z'); // Thursday
    assert.equal(parseIndianDeadline('Kal report bhej dena', ref).dueDateIso, '2026-12-04');
    assert.equal(parseIndianDeadline('Parso client demo hai', ref).dueDateIso, '2026-12-05');
    assert.equal(parseIndianDeadline('Agle somvar launch karte hain', ref).dueDateIso, '2026-12-07');
    assert.equal(parseIndianDeadline('Submit before 25/12/2026', ref).dueDateIso, '2026-12-25');
  });

  it('supports guest video call invite join, scoped isolation, and WebRTC signaling relay', async () => {
    const meeting = await fetch(`${baseUrl}/api/v1/meetings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ title: 'Zoom-Style Face-to-Face Sync', language: 'hi-en' })
    }).then((r) => r.json());

    const otherMeeting = await fetch(`${baseUrl}/api/v1/meetings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ title: 'Private Other Meeting' })
    }).then((r) => r.json());

    // Create invite link
    const inv = await fetch(`${baseUrl}/api/v1/meetings/${meeting.id}/invite`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    }).then((r) => r.json());
    assert.ok(inv.inviteToken);

    // Guest joins without login
    const guestJoined = await fetch(`${baseUrl}/api/v1/public/join/${inv.inviteToken}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Rohan Guest' })
    }).then((r) => r.json());
    assert.ok(guestJoined.accessToken);
    assert.equal(guestJoined.displayName, 'Rohan Guest');

    // Guest token MUST be rejected from other meetings
    const crossGuest = await fetch(`${baseUrl}/api/v1/meetings/${otherMeeting.id}/transcripts`, {
      headers: { Authorization: `Bearer ${guestJoined.accessToken}` }
    });
    assert.equal(crossGuest.status, 403);

    // Connect Host + Guest over WebSocket & relay WebRTC signaling
    const hostWs = new WebSocket(`ws://127.0.0.1:${port}/ws/v1/meetings/${meeting.id}?token=${token}`);
    const hostReady = await new Promise<{ selfPeerId: string }>((resolve) => {
      hostWs.on('message', (d) => {
        const msg = JSON.parse(d.toString());
        if (msg.type === 'connection.ready') resolve(msg);
      });
    });

    const guestWs = new WebSocket(`ws://127.0.0.1:${port}/ws/v1/meetings/${meeting.id}?token=${guestJoined.accessToken}`);
    const guestReady = await new Promise<{ selfPeerId: string; peers: Array<{ peerId: string }> }>((resolve) => {
      guestWs.on('message', (d) => {
        const msg = JSON.parse(d.toString());
        if (msg.type === 'connection.ready') resolve(msg);
      });
    });

    assert.equal(guestReady.peers.length, 1);
    assert.equal(guestReady.peers[0].peerId, hostReady.selfPeerId);

    // Guest sends rtc.offer -> Host receives it with fromPeerId
    const offerReceived = new Promise<{ type: string; fromPeerId: string; sdp: { type: string } }>((resolve) => {
      hostWs.on('message', (d) => {
        const msg = JSON.parse(d.toString());
        if (msg.type === 'rtc.offer') resolve(msg);
      });
    });

    guestWs.send(
      JSON.stringify({
        type: 'rtc.offer',
        targetPeerId: hostReady.selfPeerId,
        sdp: { type: 'offer', sdp: 'v=0-mock-sdp' }
      })
    );

    const relayed = await offerReceived;
    assert.equal(relayed.fromPeerId, guestReady.selfPeerId);
    assert.equal(relayed.sdp.type, 'offer');

    hostWs.close();
    guestWs.close();
  });
});
