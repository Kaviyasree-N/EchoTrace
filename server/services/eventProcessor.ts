import { UNKNOWN_SOUND_CLASS, getSoundCategory } from '../../src/config.ts';
import { getDb, getEffectiveSetting, type DbAlert, type DbEvent } from '../database/db.ts';
import { checkForAlert } from './alertManager.ts';
import { evaluateRecentActivities } from './activityEngine.ts';

export function validateAndSanitizeSessionId(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  if (trimmed.length === 0 || trimmed.length > 128) return null;
  if (!/^[a-zA-Z0-9_\-:.]+$/.test(trimmed)) return null;
  return trimmed;
}

export interface ProcessEventInput {
  user_id?: number | null;
  sound_class: string;
  sound_category?: string;
  confidence: number;
  room: string;
  timestamp?: string;
  duration?: number;
  source?: 'microphone' | 'simulator' | 'upload';
  session_id?: string;
  client_session_id?: string | null;
  clientSessionId?: string | null;
}

export interface ProcessEventResult {
  status: 'created' | 'grouped' | 'suppressed' | 'rejected_threshold';
  event: DbEvent | null;
  alert?: DbAlert | null;
  message?: string;
}

const CRITICAL_DETECTION_CLASSES = new Set([
  'Smoke detector, smoke alarm',
  'Fire alarm',
  'Glass breaking',
]);

const CONTINUOUS_SOUND_CLASSES = new Set([
  'Footsteps',
  'Water tap, faucet',
  'Shower',
  'Vacuum cleaner',
  'Television',
  'Radio',
  'Speech',
  'Conversation',
  'Frying (food)',
  'Blender',
  'Snoring',
  UNKNOWN_SOUND_CLASS,
]);

function getCategoryEffectiveMinConfidence(soundClass: string, baseThreshold: number): number {
  if (CRITICAL_DETECTION_CLASSES.has(soundClass)) {
    const adjusted = 0.30 + (baseThreshold - 0.40) * 0.5;
    return Math.round(Math.max(0.25, Math.min(0.75, adjusted)) * 1000) / 1000;
  }
  if (soundClass === 'Footsteps') {
    const adjusted = 0.58 + (baseThreshold - 0.40);
    return Math.round(Math.max(0.50, Math.min(0.95, adjusted)) * 1000) / 1000;
  }
  if (soundClass === 'Speech' || soundClass === 'Conversation') {
    const adjusted = 0.34 + (baseThreshold - 0.40);
    return Math.round(Math.max(0.25, Math.min(0.90, adjusted)) * 1000) / 1000;
  }
  return baseThreshold;
}

export function processSoundDetection(input: ProcessEventInput): ProcessEventResult {
  const db = getDb();
  const userId = input.user_id ?? null;

  const minConfidence = parseFloat(getEffectiveSetting('confidence_threshold', userId) || '0.40');
  const effectiveMinConfidence = getCategoryEffectiveMinConfidence(input.sound_class, minConfidence);
  const cooldownSec = parseFloat(getEffectiveSetting('duplicate_cooldown_sec', userId) || '4.0');
  const groupingWindowSec = parseFloat(getEffectiveSetting('continuous_grouping_window_sec', userId) || '12.0');

  const isExplicitUncertain = input.sound_class === UNKNOWN_SOUND_CLASS;
  const soundCategory = input.sound_category || getSoundCategory(input.sound_class);

  // 1. Confidence check (allow explicit Unknown/Uncertain Sound through with >= 0.15 RMS confidence)
  if (!isExplicitUncertain && input.confidence < effectiveMinConfidence) {
    return {
      status: 'rejected_threshold',
      event: null,
      message: `Confidence ${input.confidence.toFixed(2)} is below threshold ${effectiveMinConfidence.toFixed(2)}`,
    };
  }

  const timestamp = input.timestamp || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const nowMs = new Date(timestamp).getTime();
  const source = input.source || 'microphone';
  const duration = input.duration || 1.0;
  const rawSession = input.client_session_id || input.clientSessionId || input.session_id;
  const validatedClientSession = validateAndSanitizeSessionId(rawSession);
  const sessionId =
    validatedClientSession ||
    (typeof input.session_id === 'string' && input.session_id.length <= 128 ? input.session_id : '');

  // 2. Query most recent identical sound in this room for this caregiver
  const lastEvent = (
    userId != null
      ? db
          .prepare(
            `SELECT * FROM events
             WHERE user_id = ? AND sound_class = ? AND room = ? AND source = ?
             ORDER BY timestamp DESC LIMIT 1`
          )
          .get(userId, input.sound_class, input.room, source)
      : db
          .prepare(
            `SELECT * FROM events
             WHERE user_id IS NULL AND sound_class = ? AND room = ? AND source = ?
             ORDER BY timestamp DESC LIMIT 1`
          )
          .get(input.sound_class, input.room, source)
  ) as DbEvent | undefined;

  if (lastEvent) {
    const lastEventTime = new Date(lastEvent.timestamp).getTime();
    const elapsedSec = (nowMs - lastEventTime) / 1000;

    const isContinuous = CONTINUOUS_SOUND_CLASSES.has(input.sound_class);
    if (isContinuous && elapsedSec >= 0 && elapsedSec <= lastEvent.duration + groupingWindowSec) {
      const newDuration = Math.round((lastEvent.duration + duration) * 10) / 10;
      const smoothedConfidence =
        Math.round((lastEvent.confidence * 0.7 + input.confidence * 0.3) * 100) / 100;

      db.prepare(`UPDATE events SET duration = ?, confidence = ? WHERE id = ?`).run(
        newDuration,
        smoothedConfidence,
        lastEvent.id
      );

      const updatedEvent: DbEvent = {
        ...lastEvent,
        duration: newDuration,
        confidence: smoothedConfidence,
      };

      if (!isExplicitUncertain) {
        evaluateRecentActivities(input.room, userId);
      }

      return {
        status: 'grouped',
        event: updatedEvent,
        message: `Grouped into existing ${input.sound_class} event #${lastEvent.id} (duration: ${newDuration}s)`,
      };
    }

    if (!isContinuous && elapsedSec >= 0 && elapsedSec < cooldownSec) {
      return {
        status: 'suppressed',
        event: lastEvent,
        alert: null,
        message: `Suppressed duplicate sound within cooldown (${elapsedSec.toFixed(1)}s < ${cooldownSec}s)`,
      };
    }
  }

  // 3. Create a new event
  const insertStmt = db.prepare(`
    INSERT INTO events (user_id, sound_class, sound_category, confidence, room, timestamp, duration, source, session_id, client_session_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const result = insertStmt.run(
    userId,
    input.sound_class,
    soundCategory,
    input.confidence,
    input.room,
    timestamp,
    duration,
    source,
    sessionId,
    validatedClientSession
  );

  const newEventId = Number(result.lastInsertRowid);
  const newEvent: DbEvent = {
    id: newEventId,
    user_id: userId,
    sound_class: input.sound_class,
    sound_category: soundCategory,
    confidence: input.confidence,
    room: input.room,
    timestamp,
    duration,
    source,
    session_id: sessionId,
    client_session_id: validatedClientSession,
  };

  // 4. Trigger alert evaluation (never alert on Unknown/Uncertain Sound)
  const alert = isExplicitUncertain ? null : checkForAlert(newEvent);

  // 5. Trigger activity interpretation engine
  if (!isExplicitUncertain) {
    evaluateRecentActivities(input.room, userId);
  }

  return {
    status: 'created',
    event: newEvent,
    alert,
  };
}
