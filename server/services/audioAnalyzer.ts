import http from 'http';
import path from 'path';
import { SAMPLE_RATE, UNKNOWN_SOUND_CLASS, getSoundCategory } from '../../src/config.ts';
import { getDb, getEffectiveSetting, type DbAudioAnalysis } from '../database/db.ts';
import {
  classifyWaveform,
  decodeBase64ToSamples,
  resetAcousticTemporalState,
} from './acousticClassifier.ts';
import { matchAlertRule } from './alertManager.ts';
import { processSoundDetection } from './eventProcessor.ts';

export const MAX_AUDIO_FILE_BYTES = 25 * 1024 * 1024; // 25 MB
export const MAX_AUDIO_CHUNKS = 600; // Up to 10 minutes at 1.0s per chunk
export const ALLOWED_AUDIO_EXTENSIONS = new Set([
  '.wav',
  '.mp3',
  '.ogg',
  '.m4a',
  '.aac',
  '.flac',
  '.webm',
]);

export interface AudioChunkAnalysisResult {
  chunk_index: number;
  start_sec: number;
  end_sec: number;
  detected: boolean;
  sound_class: string | null;
  sound_category: string;
  confidence: number;
  is_uncertain: boolean;
  vad?: {
    is_speech_active: boolean;
    speech_probability: number;
  };
  smoothed?: boolean;
  inference_engine: string;
}

export interface ImportantAudioEvent {
  chunk_index: number;
  start_sec: number;
  end_sec: number;
  sound_class: string;
  sound_category: string;
  severity: 'Low' | 'Medium' | 'High' | 'Critical';
  alert_type: string;
  confidence: number;
  description: string;
}

export interface AnalyzedAudioRecord {
  id: number;
  user_id: number;
  filename: string;
  file_size: number;
  mime_type: string;
  duration_sec: number;
  room: string;
  top_sound_class: string | null;
  top_confidence: number;
  important_events_count: number;
  inference_engine: string;
  chunks: AudioChunkAnalysisResult[];
  important_events: ImportantAudioEvent[];
  created_at: string;
}

export interface AnalyzeUploadInput {
  userId: number;
  filename: string;
  mimeType: string;
  fileSize: number;
  durationSec?: number;
  room?: string;
  chunks?: number[][];
  audio_base64?: string;
  sampleRate?: number;
  logToTimeline?: boolean;
}

export function sanitizeAudioFilename(rawName: unknown): string {
  const base = path.basename(String(rawName || 'uploaded-audio.wav').trim());
  const cleaned = base.replace(/[\x00-\x1f<>:"/\\|?*]+/g, '_').slice(0, 180);
  return cleaned || 'uploaded-audio.wav';
}

export function validateAudioFileMetadata(
  filename: string,
  mimeType: string,
  fileSize: number
): { valid: boolean; error?: string; cleanFilename?: string } {
  const cleanFilename = sanitizeAudioFilename(filename);
  const ext = path.extname(cleanFilename).toLowerCase();

  if (!ALLOWED_AUDIO_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      error: `Unsupported audio file extension "${ext || 'none'}". Supported formats: WAV, MP3, OGG, M4A, AAC, FLAC, WebM.`,
    };
  }

  const normalizedMime = String(mimeType || '').toLowerCase().split(';')[0].trim();
  if (
    normalizedMime &&
    !normalizedMime.startsWith('audio/') &&
    normalizedMime !== 'application/octet-stream' &&
    normalizedMime !== 'video/webm'
  ) {
    return {
      valid: false,
      error: `Invalid MIME type "${normalizedMime}". Please upload a valid audio file.`,
    };
  }

  if (!Number.isFinite(fileSize) || fileSize <= 0) {
    return { valid: false, error: 'Audio file appears to be empty.' };
  }

  if (fileSize > MAX_AUDIO_FILE_BYTES) {
    return {
      valid: false,
      error: `Audio file exceeds maximum allowed size of ${Math.round(MAX_AUDIO_FILE_BYTES / (1024 * 1024))} MB.`,
    };
  }

  return { valid: true, cleanFilename };
}

function callPythonAnalyzeChunks(
  chunks: number[][],
  sampleRate: number,
  confidenceThreshold: number,
  sessionId: string
): Promise<{ chunks: AudioChunkAnalysisResult[]; inference_engine?: string } | null> {
  return new Promise((resolve) => {
    const postData = JSON.stringify({
      chunks,
      sample_rate: sampleRate,
      chunk_duration_sec: 1.0,
      confidence_threshold: confidenceThreshold,
      client_session_id: sessionId,
    });

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: 5000,
        path: '/analyze-chunks',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(postData),
        },
        timeout: 20000,
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => {
          if (res.statusCode !== 200) {
            resolve(null);
            return;
          }
          try {
            const parsed = JSON.parse(body);
            if (parsed && Array.isArray(parsed.chunks)) {
              resolve(parsed);
            } else {
              resolve(null);
            }
          } catch {
            resolve(null);
          }
        });
      }
    );

    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });

    req.write(postData);
    req.end();
  });
}

function sliceSamplesIntoChunks(samples: number[], sampleRate: number): number[][] {
  const chunkSize = Math.max(1600, Math.round(sampleRate));
  const chunks: number[][] = [];
  for (let start = 0; start < samples.length && chunks.length < MAX_AUDIO_CHUNKS; start += chunkSize) {
    const slice = samples.slice(start, start + chunkSize);
    if (slice.length >= Math.round(sampleRate * 0.25)) {
      chunks.push(slice);
    }
  }
  return chunks;
}

function mapRowToRecord(row: DbAudioAnalysis): AnalyzedAudioRecord {
  let chunks: AudioChunkAnalysisResult[] = [];
  let importantEvents: ImportantAudioEvent[] = [];
  try {
    chunks = JSON.parse(row.chunks_json || '[]');
  } catch {
    chunks = [];
  }
  try {
    importantEvents = JSON.parse(row.important_events_json || '[]');
  } catch {
    importantEvents = [];
  }

  return {
    id: row.id,
    user_id: row.user_id,
    filename: row.filename,
    file_size: row.file_size,
    mime_type: row.mime_type,
    duration_sec: row.duration_sec,
    room: row.room,
    top_sound_class: row.top_sound_class,
    top_confidence: row.top_confidence,
    important_events_count: row.important_events_count,
    inference_engine: row.inference_engine,
    chunks,
    important_events: importantEvents,
    created_at: row.created_at,
  };
}

export async function analyzeUploadedAudio(
  input: AnalyzeUploadInput
): Promise<{ ok: true; analysis: AnalyzedAudioRecord } | { ok: false; status: number; error: string }> {
  const metaCheck = validateAudioFileMetadata(input.filename, input.mimeType, input.fileSize);
  if (!metaCheck.valid || !metaCheck.cleanFilename) {
    return { ok: false, status: 400, error: metaCheck.error || 'Invalid audio metadata.' };
  }

  const sampleRate = Number(input.sampleRate) > 0 ? Number(input.sampleRate) : SAMPLE_RATE;
  const targetRoom = (input.room || 'Living Room').trim() || 'Living Room';

  let chunks: number[][] = [];
  if (Array.isArray(input.chunks) && input.chunks.length > 0) {
    chunks = input.chunks
      .slice(0, MAX_AUDIO_CHUNKS)
      .filter((c) => Array.isArray(c) && c.length >= 400)
      .map((c) => c.map((v) => Math.max(-1, Math.min(1, Number(v) || 0))));
  } else if (typeof input.audio_base64 === 'string' && input.audio_base64.trim().length > 0) {
    const decoded = decodeBase64ToSamples(input.audio_base64.trim());
    if (decoded.length === 0) {
      return {
        ok: false,
        status: 400,
        error: 'Could not decode PCM/WAV audio samples on server. Please decode audio in browser or upload a valid 16-bit PCM WAV.',
      };
    }
    chunks = sliceSamplesIntoChunks(decoded, sampleRate);
  }

  if (chunks.length === 0) {
    return {
      ok: false,
      status: 400,
      error: 'Audio recording is too short or contains no valid audio samples to analyze.',
    };
  }

  const confidenceThreshold = parseFloat(
    getEffectiveSetting('confidence_threshold', input.userId) || '0.40'
  );
  const uploadSessionId = `upload-u${input.userId}-${Date.now()}`;

  // 1. Prefer existing Python YAMNet service /analyze-chunks endpoint
  const pyResponse = await callPythonAnalyzeChunks(
    chunks,
    sampleRate,
    confidenceThreshold,
    uploadSessionId
  );

  let chunkResults: AudioChunkAnalysisResult[] = [];
  let inferenceEngine = 'acoustic_spectral_engine';

  if (pyResponse && Array.isArray(pyResponse.chunks)) {
    inferenceEngine = pyResponse.inference_engine || 'yamnet_neural_network';
    chunkResults = pyResponse.chunks.map((c) => {
      const soundClass = c.sound_class || null;
      return {
        chunk_index: c.chunk_index,
        start_sec: c.start_sec,
        end_sec: c.end_sec,
        detected: Boolean(c.detected && soundClass),
        sound_class: soundClass,
        sound_category: c.sound_category || (soundClass ? getSoundCategory(soundClass) : 'Uncertain'),
        confidence: Number(c.confidence || 0),
        is_uncertain: Boolean(c.is_uncertain || soundClass === UNKNOWN_SOUND_CLASS),
        vad: c.vad,
        smoothed: Boolean(c.smoothed),
        inference_engine: c.inference_engine || inferenceEngine,
      };
    });
  } else {
    // Fallback to Node acoustic classifier sequentially with isolated temporal session
    resetAcousticTemporalState(uploadSessionId);
    try {
      for (let idx = 0; idx < chunks.length; idx++) {
        const chunkSamples = chunks[idx];
        const res = classifyWaveform(chunkSamples, sampleRate, {
          clientSessionId: uploadSessionId,
          confidenceThreshold,
        });
        const chunkDur = Math.round((chunkSamples.length / sampleRate) * 100) / 100;
        const startSec = idx;
        const endSec = Math.round((startSec + chunkDur) * 100) / 100;
        const soundClass = res.sound_class || null;
        chunkResults.push({
          chunk_index: idx,
          start_sec: startSec,
          end_sec: endSec,
          detected: Boolean(res.detected && soundClass),
          sound_class: soundClass,
          sound_category: res.sound_category || (soundClass ? getSoundCategory(soundClass) : 'Uncertain'),
          confidence: Number(res.confidence || 0),
          is_uncertain: Boolean(res.is_uncertain || soundClass === UNKNOWN_SOUND_CLASS),
          vad: res.vad,
          smoothed: Boolean(res.smoothed),
          inference_engine: res.inference_engine,
        });
      }
    } finally {
      resetAcousticTemporalState(uploadSessionId);
    }
  }

  // 2. Summarize top detected sound & extract important events
  const classStats = new Map<string, { count: number; maxConf: number }>();
  const importantEvents: ImportantAudioEvent[] = [];
  const lastImportantIdxByType = new Map<string, number>();

  for (const ch of chunkResults) {
    if (!ch.detected || !ch.sound_class) continue;

    if (ch.sound_class !== UNKNOWN_SOUND_CLASS) {
      const curr = classStats.get(ch.sound_class);
      if (curr) {
        curr.count++;
        if (ch.confidence > curr.maxConf) curr.maxConf = ch.confidence;
      } else {
        classStats.set(ch.sound_class, { count: 1, maxConf: ch.confidence });
      }
    }

    const rule = matchAlertRule(ch.sound_class);
    if (rule) {
      const prevIdx = lastImportantIdxByType.get(rule.alertType);
      // Coalesce consecutive chunks of the same alert within 3 seconds in upload summary
      if (prevIdx !== undefined && ch.chunk_index - prevIdx <= 2) {
        const existingImp = importantEvents.find(
          (imp) => imp.alert_type === rule.alertType && imp.chunk_index === prevIdx
        );
        if (existingImp) {
          existingImp.end_sec = ch.end_sec;
          existingImp.confidence = Math.max(existingImp.confidence, ch.confidence);
        }
        lastImportantIdxByType.set(rule.alertType, ch.chunk_index);
      } else {
        lastImportantIdxByType.set(rule.alertType, ch.chunk_index);
        importantEvents.push({
          chunk_index: ch.chunk_index,
          start_sec: ch.start_sec,
          end_sec: ch.end_sec,
          sound_class: ch.sound_class,
          sound_category: ch.sound_category,
          severity: rule.severity,
          alert_type: rule.alertType,
          confidence: ch.confidence,
          description: `${rule.alertType} detected between ${ch.start_sec}s and ${ch.end_sec}s (${Math.round(
            ch.confidence * 100
          )}% confidence).`,
        });
      }
    }
  }

  let topSoundClass: string | null = null;
  let topConfidence = 0;
  let bestScore = -1;
  for (const [cls, st] of classStats.entries()) {
    const weighted = st.count * 0.5 + st.maxConf;
    if (weighted > bestScore) {
      bestScore = weighted;
      topSoundClass = cls;
      topConfidence = Math.round(st.maxConf * 1000) / 1000;
    }
  }

  if (!topSoundClass) {
    const uncertainChunk = chunkResults.find((c) => c.detected && c.sound_class);
    if (uncertainChunk) {
      topSoundClass = uncertainChunk.sound_class;
      topConfidence = uncertainChunk.confidence;
    }
  }

  const computedDuration =
    Number(input.durationSec) > 0
      ? Math.round(Number(input.durationSec) * 100) / 100
      : Math.round(chunkResults.reduce((acc, c) => Math.max(acc, c.end_sec), 0) * 100) / 100;

  const createdAt = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const db = getDb();

  const insertRes = db
    .prepare(
      `INSERT INTO audio_analyses (
         user_id, filename, file_size, mime_type, duration_sec, room,
         top_sound_class, top_confidence, important_events_count,
         inference_engine, chunks_json, important_events_json, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.userId,
      metaCheck.cleanFilename,
      input.fileSize,
      input.mimeType || 'audio/wav',
      computedDuration,
      targetRoom,
      topSoundClass,
      topConfidence,
      importantEvents.length,
      inferenceEngine,
      JSON.stringify(chunkResults),
      JSON.stringify(importantEvents),
      createdAt
    );

  // Optionally persist key detected sounds into user's timeline (preserving timestamp order)
  if (input.logToTimeline !== false) {
    const baseMs = Date.now() - Math.round(computedDuration * 1000);
    for (const ch of chunkResults) {
      if (!ch.detected || !ch.sound_class || ch.sound_class === UNKNOWN_SOUND_CLASS) continue;
      const evTime = new Date(baseMs + Math.round(ch.start_sec * 1000))
        .toISOString()
        .replace(/\.\d{3}Z$/, 'Z');
      processSoundDetection({
        user_id: input.userId,
        sound_class: ch.sound_class,
        sound_category: ch.sound_category,
        confidence: ch.confidence,
        room: targetRoom,
        timestamp: evTime,
        duration: Math.max(1.0, Math.round((ch.end_sec - ch.start_sec) * 10) / 10),
        source: 'upload',
        session_id: uploadSessionId,
        client_session_id: uploadSessionId,
      });
    }
  }

  const row = db
    .prepare(`SELECT * FROM audio_analyses WHERE id = ?`)
    .get(Number(insertRes.lastInsertRowid)) as DbAudioAnalysis;

  return { ok: true, analysis: mapRowToRecord(row) };
}

export function listAudioAnalyses(userId: number, limit: number = 30): AnalyzedAudioRecord[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM audio_analyses WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`
    )
    .all(userId, limit) as DbAudioAnalysis[];
  return rows.map(mapRowToRecord);
}

export function getAudioAnalysisById(id: number, userId: number): AnalyzedAudioRecord | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT * FROM audio_analyses WHERE id = ? AND user_id = ?`)
    .get(id, userId) as DbAudioAnalysis | undefined;
  return row ? mapRowToRecord(row) : null;
}

export function deleteAudioAnalysis(id: number, userId: number): boolean {
  const db = getDb();
  const result = db
    .prepare(`DELETE FROM audio_analyses WHERE id = ? AND user_id = ?`)
    .run(id, userId);
  return result.changes > 0;
}
