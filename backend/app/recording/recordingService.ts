import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { RecordingMetadata } from '../../../packages/shared-types/src/index.ts';
import type { AppConfig } from '../core/config.ts';
import { ApiError } from '../core/errors.ts';
import { generateId, sha256Hex } from '../security/crypto.ts';
import { parseWavBuffer } from '../speech/wavCodec.ts';

export class RecordingService {
  private readonly db: DatabaseSync;
  private readonly config: AppConfig;

  constructor(db: DatabaseSync, config: AppConfig) {
    this.db = db;
    this.config = config;
  }

  startRecording(orgId: string, meetingId: string, opts: { deviceId?: string | null; mimeType?: string; sampleRateHz?: number } = {}): RecordingMetadata {
    const now = new Date().toISOString();
    const id = generateId('rec');
    const storageKey = `${orgId}/${meetingId}/${id}.wav`;

    this.db
      .prepare(
        `INSERT INTO recording_metadata (id, org_id, meeting_id, device_id, mime_type, sample_rate_hz, channels, size_bytes, duration_ms, storage_key, checksum_sha256, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, 0, 0, ?, '', 'capturing', ?)`
      )
      .run(
        id,
        orgId,
        meetingId,
        opts.deviceId ?? null,
        opts.mimeType ?? 'audio/wav',
        opts.sampleRateHz ?? 16000,
        storageKey,
        now
      );

    return this.getById(id, orgId);
  }

  stopRecording(orgId: string, meetingId: string, durationMs?: number): RecordingMetadata | null {
    const active = this.db
      .prepare(
        `SELECT id, duration_ms as durationMs FROM recording_metadata
         WHERE org_id = ? AND meeting_id = ? AND status = 'capturing'
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(orgId, meetingId) as { id: string; durationMs: number } | undefined;

    if (!active) return null;
    this.db
      .prepare(`UPDATE recording_metadata SET status = 'processed', duration_ms = COALESCE(?, duration_ms) WHERE id = ?`)
      .run(durationMs ?? null, active.id);
    return this.getById(active.id, orgId);
  }

  saveUploadedAudio(
    orgId: string,
    meetingId: string,
    buffer: Buffer,
    mimeType: string
  ): { recording: RecordingMetadata; durationMs: number; sampleRateHz: number } {
    if (!buffer || buffer.length === 0) {
      throw new ApiError(400, 'EMPTY_AUDIO', 'Uploaded audio file is empty');
    }

    let sampleRateHz = 16000;
    let channels = 1;
    let durationMs = 0;

    if (mimeType.includes('wav') || buffer.toString('ascii', 0, 4) === 'RIFF') {
      const parsed = parseWavBuffer(buffer);
      sampleRateHz = parsed.sampleRateHz;
      channels = parsed.channels;
      durationMs = parsed.durationMs;
    } else if (mimeType.includes('webm') || mimeType.includes('ogg') || mimeType.includes('mp4')) {
      if (buffer.length < 64) {
        throw new ApiError(400, 'INVALID_AUDIO_FORMAT', 'Compressed audio payload is too small or invalid');
      }
      durationMs = Math.max(1000, Math.round(buffer.length / 4));
    } else {
      throw new ApiError(400, 'INVALID_AUDIO_FORMAT', `Unsupported audio content type '${mimeType}'`);
    }

    const id = generateId('rec');
    const ext = mimeType.includes('webm') ? 'webm' : 'wav';
    const relKey = path.join(orgId, meetingId, `${id}.${ext}`);
    const absPath = path.join(this.config.recordingsDir, relKey);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, buffer);

    const checksum = sha256Hex(buffer);
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO recording_metadata (id, org_id, meeting_id, device_id, mime_type, sample_rate_hz, channels, size_bytes, duration_ms, storage_key, checksum_sha256, status, created_at)
         VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, 'uploaded', ?)`
      )
      .run(id, orgId, meetingId, mimeType, sampleRateHz, channels, buffer.length, durationMs, relKey.replace(/\\/g, '/'), checksum, now);

    return {
      recording: this.getById(id, orgId),
      durationMs,
      sampleRateHz
    };
  }

  listForMeeting(orgId: string, meetingId: string): RecordingMetadata[] {
    return this.db
      .prepare(
        `SELECT id, org_id as orgId, meeting_id as meetingId, device_id as deviceId,
                mime_type as mimeType, sample_rate_hz as sampleRateHz, channels,
                size_bytes as sizeBytes, duration_ms as durationMs, storage_key as storageKey,
                checksum_sha256 as checksumSha256, status, created_at as createdAt
         FROM recording_metadata
         WHERE org_id = ? AND meeting_id = ?
         ORDER BY created_at DESC`
      )
      .all(orgId, meetingId) as unknown as RecordingMetadata[];
  }

  purgeFilesForMeeting(orgId: string, meetingId: string): void {
    const records = this.listForMeeting(orgId, meetingId);
    for (const r of records) {
      const absPath = path.join(this.config.recordingsDir, r.storageKey);
      if (fs.existsSync(absPath)) {
        fs.unlinkSync(absPath);
      }
    }
  }

  private getById(id: string, orgId: string): RecordingMetadata {
    const row = this.db
      .prepare(
        `SELECT id, org_id as orgId, meeting_id as meetingId, device_id as deviceId,
                mime_type as mimeType, sample_rate_hz as sampleRateHz, channels,
                size_bytes as sizeBytes, duration_ms as durationMs, storage_key as storageKey,
                checksum_sha256 as checksumSha256, status, created_at as createdAt
         FROM recording_metadata
         WHERE id = ? AND org_id = ?`
      )
      .get(id, orgId) as RecordingMetadata | undefined;
    if (!row) throw new ApiError(404, 'RECORDING_NOT_FOUND', 'Recording metadata not found');
    return row;
  }
}
