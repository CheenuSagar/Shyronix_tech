import { ApiError } from '../core/errors.ts';

export interface ParsedWavAudio {
  sampleRateHz: number;
  channels: number;
  bitsPerSample: number;
  pcmSamples: Int16Array;
  durationMs: number;
}

export interface AcousticWindow {
  startMs: number;
  endMs: number;
  rms: number;
  zeroCrossingRate: number;
  estimatedSpeaker: string;
}

export function parseWavBuffer(buffer: Buffer): ParsedWavAudio {
  if (!buffer || buffer.length < 44) {
    throw new ApiError(400, 'EMPTY_OR_INVALID_AUDIO', 'Audio payload is empty or too short to be a valid WAV file');
  }
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new ApiError(400, 'INVALID_AUDIO_FORMAT', 'Invalid audio file: expected RIFF/WAVE header');
  }

  let offset = 12;
  let sampleRateHz = 16000;
  let channels = 1;
  let bitsPerSample = 16;
  let dataStart = -1;
  let dataSize = 0;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkBodyOffset = offset + 8;

    if (chunkId === 'fmt ') {
      if (chunkSize < 16 || chunkBodyOffset + 16 > buffer.length) {
        throw new ApiError(400, 'INVALID_AUDIO_FORMAT', 'Corrupted WAV fmt chunk');
      }
      const audioFormat = buffer.readUInt16LE(chunkBodyOffset);
      if (audioFormat !== 1) {
        throw new ApiError(400, 'UNSUPPORTED_AUDIO_FORMAT', 'Only uncompressed PCM (format=1) WAV is supported');
      }
      channels = buffer.readUInt16LE(chunkBodyOffset + 2);
      sampleRateHz = buffer.readUInt32LE(chunkBodyOffset + 4);
      bitsPerSample = buffer.readUInt16LE(chunkBodyOffset + 14);
    } else if (chunkId === 'data') {
      dataStart = chunkBodyOffset;
      dataSize = Math.min(chunkSize, buffer.length - chunkBodyOffset);
      break;
    }
    offset = chunkBodyOffset + chunkSize + (chunkSize % 2);
  }

  if (dataStart < 0 || dataSize <= 0) {
    throw new ApiError(400, 'EMPTY_AUDIO', 'WAV file contains no audio data frames');
  }
  if (bitsPerSample !== 16) {
    throw new ApiError(400, 'UNSUPPORTED_AUDIO_FORMAT', `Expected 16-bit PCM WAV, received ${bitsPerSample}-bit`);
  }

  const sampleCount = Math.floor(dataSize / 2);
  const pcmSamples = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    pcmSamples[i] = buffer.readInt16LE(dataStart + i * 2);
  }

  const frames = Math.floor(sampleCount / Math.max(1, channels));
  const durationMs = Math.round((frames / Math.max(1, sampleRateHz)) * 1000);
  if (durationMs <= 0) {
    throw new ApiError(400, 'EMPTY_AUDIO', 'Audio duration is zero');
  }

  return { sampleRateHz, channels, bitsPerSample, pcmSamples, durationMs };
}

/**
 * Analyzes 1-second windows of mono/stereo PCM samples to detect active speech segments
 * and cluster speakers by zero-crossing rate (fundamental frequency proxy).
 */
export function analyzeAcousticWindows(audio: ParsedWavAudio, windowMs = 1000): AcousticWindow[] {
  const samplesPerWindow = Math.max(160, Math.floor((audio.sampleRateHz * windowMs) / 1000) * audio.channels);
  const windows: AcousticWindow[] = [];

  for (let i = 0; i < audio.pcmSamples.length; i += samplesPerWindow) {
    const end = Math.min(audio.pcmSamples.length, i + samplesPerWindow);
    const len = end - i;
    if (len < 64) break;

    let sumSq = 0;
    let zeroCrossings = 0;
    let prev = audio.pcmSamples[i];

    for (let j = i; j < end; j += audio.channels) {
      const s = audio.pcmSamples[j] / 32768;
      sumSq += s * s;
      if ((prev >= 0 && audio.pcmSamples[j] < 0) || (prev < 0 && audio.pcmSamples[j] >= 0)) {
        zeroCrossings += 1;
      }
      prev = audio.pcmSamples[j];
    }

    const monoCount = Math.max(1, Math.floor(len / audio.channels));
    const rms = Math.sqrt(sumSq / monoCount);
    const zcr = zeroCrossings / monoCount;
    const startMs = Math.round((i / audio.channels / audio.sampleRateHz) * 1000);
    const endMs = Math.round((end / audio.channels / audio.sampleRateHz) * 1000);

    if (rms >= 0.015) {
      // Low ZCR (~140 Hz voice) => Speaker 1, Higher ZCR (~220+ Hz voice) => Speaker 2
      const estimatedSpeaker = zcr >= 0.024 ? 'Speaker 2' : 'Speaker 1';
      windows.push({ startMs, endMs, rms, zeroCrossingRate: zcr, estimatedSpeaker });
    }
  }

  return windows;
}

export interface FixtureToneSegment {
  speaker: 'Speaker 1' | 'Speaker 2';
  durationMs: number;
  frequencyHz: number;
  amplitude?: number;
  noiseAmplitude?: number;
  overlapFreqHz?: number;
}

/**
 * Generates a real, valid RIFF/WAVE 16-bit mono PCM audio buffer with distinct speaker frequencies.
 */
export function generateMultiSpeakerWav(segments: FixtureToneSegment[], sampleRateHz = 16000): Buffer {
  const totalFrames = segments.reduce((sum, s) => sum + Math.floor((s.durationMs / 1000) * sampleRateHz), 0);
  const dataBytes = totalFrames * 2;
  const buf = Buffer.alloc(44 + dataBytes);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // Mono
  buf.writeUInt32LE(sampleRateHz, 24);
  buf.writeUInt32LE(sampleRateHz * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);

  let frameCursor = 0;
  for (const seg of segments) {
    const frames = Math.floor((seg.durationMs / 1000) * sampleRateHz);
    const amp = seg.amplitude ?? 0.45;
    const noiseAmp = seg.noiseAmplitude ?? 0.01;
    for (let f = 0; f < frames; f += 1) {
      const t = f / sampleRateHz;
      let sample = amp * Math.sin(2 * Math.PI * seg.frequencyHz * t);
      if (seg.overlapFreqHz) {
        sample += (amp * 0.55) * Math.sin(2 * Math.PI * seg.overlapFreqHz * t);
      }
      // Deterministic pseudo-noise for repeatable test conditions
      const pseudoNoise = noiseAmp * Math.sin(2 * Math.PI * 1777 * t + f * 0.13);
      const clamped = Math.max(-0.98, Math.min(0.98, sample + pseudoNoise));
      buf.writeInt16LE(Math.round(clamped * 32767), 44 + frameCursor * 2);
      frameCursor += 1;
    }
  }

  return buf;
}
