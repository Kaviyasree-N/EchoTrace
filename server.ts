import express from 'express';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import { spawn, ChildProcess } from 'child_process';
import http from 'http';

import { ROOMS, getSoundCategory } from './src/config.ts';
import {
  getDb,
  getEffectiveSetting,
  getUserSettingsMap,
  setUserSetting,
  type DbEvent,
} from './server/database/db.ts';
import { ensureDefaultUserRooms, seedDatabaseIfEmpty, seedUserWorkspace } from './server/database/seed.ts';
import {
  changeCaregiverPassword,
  loginCaregiver,
  requireAuth,
  signupCaregiver,
  type AuthenticatedRequest,
} from './server/services/authService.ts';
import { processSoundDetection, validateAndSanitizeSessionId } from './server/services/eventProcessor.ts';
import {
  acknowledgeAlert,
  acknowledgeAllAlerts,
  getAlerts,
  getUnacknowledgedAlertCount,
  resolveAlert,
} from './server/services/alertManager.ts';
import { getActivities } from './server/services/activityEngine.ts';
import { generateCsvReport, getDashboardInsights, getPeriodReport } from './server/services/reportGenerator.ts';
import { classifyWaveform, decodeBase64ToSamples } from './server/services/acousticClassifier.ts';
import {
  analyzeUploadedAudio,
  deleteAudioAnalysis,
  getAudioAnalysisById,
  listAudioAnalyses,
} from './server/services/audioAnalyzer.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const AI_SERVICE_PORT = 5000;
const AI_SERVICE_HOST = '127.0.0.1';

// Restrict CORS to explicit local/same-origin origins rather than wildcard '*' on authenticated APIs
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      if (
        origin.startsWith('http://localhost:') ||
        origin.startsWith('http://127.0.0.1:') ||
        origin.startsWith('https://localhost:')
      ) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);
app.use(express.json({ limit: '32mb' }));
app.use(express.raw({ type: 'audio/*', limit: '26mb' }));

// Initialize persistent SQLite database
const db = getDb();
seedDatabaseIfEmpty();

// ── Spawn Background Python AI Service ────────────────────────────────────────
let aiServiceProcess: ChildProcess | null = null;
let isAiServiceRunning = false;

function startPythonAiService() {
  try {
    const aiScript = path.join(process.cwd(), 'ai-service', 'main.py');
    console.log(`[EchoTrace] Launching Python YAMNet AI Service: ${aiScript}`);

    aiServiceProcess = spawn(process.env.PYTHON || 'python3', [aiScript], {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    aiServiceProcess.stdout?.on('data', (data) => {
      const msg = data.toString().trim();
      console.log(`[AI-Service] ${msg}`);
      if (msg.includes('EchoTrace AI Inference Service running')) {
        isAiServiceRunning = true;
      }
    });

    aiServiceProcess.stderr?.on('data', (data) => {
      console.warn(`[AI-Service STDERR] ${data.toString().trim()}`);
    });

    aiServiceProcess.on('exit', (code) => {
      console.warn(`[AI-Service] Exited with code ${code}`);
      isAiServiceRunning = false;
    });
  } catch (err) {
    console.warn(`[EchoTrace] Could not spawn Python AI service directly:`, err);
  }
}

startPythonAiService();

process.on('exit', () => {
  if (aiServiceProcess) {
    aiServiceProcess.kill();
  }
});

function callAiService(pathname: string, method: string = 'GET', data?: unknown): Promise<any> {
  return new Promise((resolve, reject) => {
    const postData = data ? (typeof data === 'string' ? data : JSON.stringify(data)) : null;
    const req = http.request(
      {
        hostname: AI_SERVICE_HOST,
        port: AI_SERVICE_PORT,
        path: pathname,
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(postData ? { 'Content-Length': Buffer.byteLength(postData) } : {}),
        },
        timeout: 5000,
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch {
            resolve(body);
          }
        });
      }
    );

    req.on('error', (err) => reject(err));
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('AI service request timed out'));
    });

    if (postData) {
      req.write(postData);
    }
    req.end();
  });
}

// ── PUBLIC HEALTH & AUTH ROUTES ───────────────────────────────────────────────

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'EchoTrace', aiRunning: isAiServiceRunning });
});

app.post('/api/auth/signup', async (req, res) => {
  try {
    const { name, email, password } = req.body || {};
    const result = await signupCaregiver(name, email, password);
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.status(201).json({
      user: result.user,
      token: result.token,
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'Account creation failed.', details: err.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const result = await loginCaregiver(email, password);
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.json({
      user: result.user,
      token: result.token,
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'Login failed.', details: err.message });
  }
});

app.post('/api/auth/logout', (_req, res) => {
  res.json({ success: true, message: 'Signed out cleanly.' });
});

app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ user: req.user });
});

app.post('/api/auth/change-password', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    const result = await changeCaregiverPassword(req.user!.id, currentPassword, newPassword);
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.json({ success: true, message: 'Password updated successfully.' });
  } catch (err: any) {
    return res.status(500).json({ error: 'Password update failed.', details: err.message });
  }
});

// ── PROTECTED AI, TELEMETRY & CAREGIVER ROUTES ────────────────────────────────

app.get('/api/ai/status', requireAuth, async (_req, res) => {
  try {
    const health = await callAiService('/health', 'GET');
    const isReady = Boolean(health && health.status === 'ready' && health.is_neural_network);
    isAiServiceRunning = isReady;

    res.json({
      ready: isReady,
      model: isReady ? 'YAMNet' : health?.model || 'Acoustic-Spectral-Fallback',
      status: health?.status || (isReady ? 'ready' : 'fallback'),
      is_neural_network: Boolean(health?.is_neural_network),
      inference_engine:
        health?.inference_engine || (isReady ? 'yamnet_neural_network' : 'acoustic_spectral_fallback'),
      classes_count: health?.classes_count || 521,
      details: health,
    });
  } catch {
    res.json({
      ready: false,
      model: 'Acoustic-Spectral-Fallback',
      status: 'fallback',
      is_neural_network: false,
      inference_engine: 'acoustic_spectral_fallback',
      classes_count: 40,
      details: 'Built-in Node.js Acoustic Spectral Classifier active',
    });
  }
});

app.post('/api/ai/classify', requireAuth, async (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  const {
    samples,
    audio_base64,
    room,
    source = 'microphone',
    sample_rate = 16000,
    clientSessionId,
    client_session_id,
    session_id,
  } = req.body || {};

  const targetRoom = room || 'Living Room';
  const validatedSessionId = validateAndSanitizeSessionId(
    clientSessionId || client_session_id || session_id
  );
  // Scope AI temporal state per caregiver user + client session
  const aiSessionKey = validatedSessionId ? `u${userId}:${validatedSessionId}` : `u${userId}:default`;

  try {
    const configuredThreshold = parseFloat(
      getEffectiveSetting('confidence_threshold', userId) || '0.40'
    );

    let aiResponse: any = null;
    let aiServiceResponded = false;
    try {
      const pyResp = await callAiService('/classify', 'POST', {
        samples,
        audio_base64,
        sample_rate,
        confidence_threshold: configuredThreshold,
        clientSessionId: aiSessionKey,
        client_session_id: aiSessionKey,
      });
      if (pyResp && typeof pyResp === 'object' && 'detected' in pyResp) {
        aiResponse = pyResp;
        aiServiceResponded = true;
      }
    } catch {
      aiResponse = null;
      aiServiceResponded = false;
    }

    if (!aiServiceResponded) {
      const audioSamples: number[] =
        Array.isArray(samples) && samples.length > 0
          ? samples
          : typeof audio_base64 === 'string' && audio_base64.length > 0
          ? decodeBase64ToSamples(audio_base64)
          : [];

      if (audioSamples.length > 0) {
        aiResponse = classifyWaveform(audioSamples, sample_rate, {
          clientSessionId: aiSessionKey,
          confidenceThreshold: configuredThreshold,
        });
      }
    }

    if (aiResponse && aiResponse.detected && aiResponse.sound_class) {
      const soundCategory = aiResponse.sound_category || getSoundCategory(aiResponse.sound_class);
      const processResult = processSoundDetection({
        user_id: userId,
        sound_class: aiResponse.sound_class,
        sound_category: soundCategory,
        confidence: aiResponse.confidence,
        room: targetRoom,
        duration: aiResponse.duration || 1.0,
        source: source === 'simulator' ? 'simulator' : 'microphone',
        client_session_id: validatedSessionId,
        session_id: validatedSessionId || '',
      });

      return res.json({
        success: true,
        detected: true,
        prediction: {
          ...aiResponse,
          sound_category: soundCategory,
          is_uncertain: Boolean(aiResponse.is_uncertain || soundCategory === 'Uncertain'),
        },
        eventResult: processResult,
        clientSessionId: validatedSessionId,
      });
    }

    return res.json({
      success: true,
      detected: false,
      message: aiResponse?.message || 'No target sound detected above threshold',
      prediction: aiResponse,
      clientSessionId: validatedSessionId,
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'AI classification failed', details: err.message });
  }
});

// Audio Upload & Chunked Analysis Routes
app.post('/api/audio/analyze', requireAuth, async (req: AuthenticatedRequest, res) => {
  try {
    const userId = req.user!.id;
    const {
      filename,
      mimeType,
      fileSize,
      durationSec,
      room,
      chunks,
      audio_base64,
      sampleRate,
      logToTimeline,
    } = req.body || {};

    const result = await analyzeUploadedAudio({
      userId,
      filename: String(filename || 'uploaded-audio.wav'),
      mimeType: String(mimeType || 'audio/wav'),
      fileSize: Number(fileSize || 0),
      durationSec: durationSec !== undefined ? Number(durationSec) : undefined,
      room: typeof room === 'string' ? room : 'Living Room',
      chunks,
      audio_base64,
      sampleRate: sampleRate !== undefined ? Number(sampleRate) : 16000,
      logToTimeline: logToTimeline !== false,
    });

    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }

    return res.status(201).json({ success: true, analysis: result.analysis });
  } catch (err: any) {
    return res.status(500).json({ error: 'Audio analysis failed', details: err.message });
  }
});

app.get('/api/audio/analyses', requireAuth, (req: AuthenticatedRequest, res) => {
  const limit = Math.min(Number(req.query.limit) || 30, 100);
  const analyses = listAudioAnalyses(req.user!.id, limit);
  res.json(analyses);
});

app.get('/api/audio/analyses/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const record = getAudioAnalysisById(id, req.user!.id);
  if (!record) {
    return res.status(404).json({ error: `Audio analysis #${id} not found.` });
  }
  return res.json(record);
});

app.delete('/api/audio/analyses/:id', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const deleted = deleteAudioAnalysis(id, req.user!.id);
  if (!deleted) {
    return res.status(404).json({ error: `Audio analysis #${id} not found.` });
  }
  return res.json({ success: true });
});

// Stats & Dashboard Insights (user-isolated)
app.get('/api/stats', requireAuth, (req: AuthenticatedRequest, res) => {
  const startDate = typeof req.query.startDate === 'string' ? req.query.startDate : undefined;
  const endDate = typeof req.query.endDate === 'string' ? req.query.endDate : undefined;

  const insights = getDashboardInsights(startDate, endDate, req.user!.id);

  res.json({
    total: insights.totalAllTime,
    today: insights.totalToday,
    thisWeek: insights.totalThisWeek,
    top_sounds: insights.topSounds.map((s) => ({ sound_class: s.sound_class, n: s.count })),
    categoryDistribution: insights.categoryDistribution,
    roomDistribution: insights.roomDistribution,
    timeOfDay: insights.timeOfDay,
    alertsSummary: insights.alertsSummary,
    activitiesCount: insights.activitiesCount,
  });
});

app.get('/api/reports/summary', requireAuth, (req: AuthenticatedRequest, res) => {
  const period = req.query.period === 'weekly' ? 'weekly' : 'daily';
  const summary = getPeriodReport(period, req.user!.id);
  res.json(summary);
});

// Events Search & Query (user-isolated + category filter)
app.get('/api/events', requireAuth, (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  const query = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
  const roomFilter = typeof req.query.room === 'string' ? req.query.room.trim() : '';
  const sourceFilter = typeof req.query.source === 'string' ? req.query.source.trim() : '';
  const categoryFilter = typeof req.query.category === 'string' ? req.query.category.trim() : '';
  const sessionFilter =
    typeof req.query.session === 'string'
      ? req.query.session.trim()
      : typeof req.query.sessionId === 'string'
      ? req.query.sessionId.trim()
      : typeof req.query.clientSessionId === 'string'
      ? req.query.clientSessionId.trim()
      : '';
  const startDate = typeof req.query.startDate === 'string' ? req.query.startDate : '';
  const endDate = typeof req.query.endDate === 'string' ? req.query.endDate : '';
  const limit = Math.min(Number(req.query.limit) || 100, 500);

  let sql = `SELECT * FROM events WHERE user_id = ?`;
  const params: any[] = [userId];

  if (query) {
    sql += ` AND (LOWER(sound_class) LIKE ? OR LOWER(room) LIKE ? OR LOWER(COALESCE(sound_category, '')) LIKE ?)`;
    params.push(`%${query}%`, `%${query}%`, `%${query}%`);
  }

  if (roomFilter && roomFilter !== 'All Rooms') {
    sql += ` AND room = ?`;
    params.push(roomFilter);
  }

  if (sourceFilter && sourceFilter !== 'All') {
    sql += ` AND source = ?`;
    params.push(sourceFilter);
  }

  if (categoryFilter && categoryFilter !== 'All') {
    sql += ` AND sound_category = ?`;
    params.push(categoryFilter);
  }

  if (sessionFilter && sessionFilter !== 'All') {
    sql += ` AND (client_session_id = ? OR session_id = ?)`;
    params.push(sessionFilter, sessionFilter);
  }

  if (startDate) {
    sql += ` AND timestamp >= ?`;
    params.push(startDate);
  }

  if (endDate) {
    sql += ` AND timestamp <= ?`;
    params.push(endDate);
  }

  sql += ` ORDER BY timestamp DESC LIMIT ?`;
  params.push(limit);

  const rows = db.prepare(sql).all(...params) as DbEvent[];
  res.json(rows);
});

app.get('/api/sessions', requireAuth, (req: AuthenticatedRequest, res) => {
  const rows = db
    .prepare(
      `SELECT DISTINCT COALESCE(NULLIF(client_session_id, ''), NULLIF(session_id, '')) as session_id,
              COUNT(*) as event_count,
              MIN(timestamp) as started_at,
              MAX(timestamp) as last_seen
       FROM events
       WHERE user_id = ?
         AND ((client_session_id IS NOT NULL AND client_session_id != '')
          OR (session_id IS NOT NULL AND session_id != ''))
       GROUP BY COALESCE(NULLIF(client_session_id, ''), NULLIF(session_id, ''))
       ORDER BY last_seen DESC
       LIMIT 50`
    )
    .all(req.user!.id);
  res.json(rows);
});

app.post('/api/events', requireAuth, (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  const {
    sound_class,
    sound_category,
    confidence,
    room,
    timestamp,
    duration,
    source,
    session_id,
    clientSessionId,
    client_session_id,
  } = req.body || {};

  if (!sound_class) {
    return res.status(400).json({ error: 'sound_class is required' });
  }

  const validatedSessionId = validateAndSanitizeSessionId(
    clientSessionId || client_session_id || session_id
  );

  const result = processSoundDetection({
    user_id: userId,
    sound_class: String(sound_class),
    sound_category: typeof sound_category === 'string' ? sound_category : undefined,
    confidence: Number(confidence) || 0.8,
    room: room || 'Living Room',
    timestamp,
    duration: Number(duration) || 1.0,
    source: source === 'simulator' ? 'simulator' : source === 'upload' ? 'upload' : 'microphone',
    session_id:
      validatedSessionId || (typeof session_id === 'string' && session_id.length <= 128 ? session_id : ''),
    client_session_id: validatedSessionId,
  });

  res.status(201).json(result);
});

// Caregiver Alerts (user-isolated + severity/status filtering + resolve)
app.get('/api/alerts', requireAuth, (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  const limit = Math.min(Number(req.query.limit) || 50, 100);
  const onlyUnack = req.query.onlyUnacknowledged === 'true';
  const severity = typeof req.query.severity === 'string' ? req.query.severity : undefined;
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;

  const alerts = getAlerts(limit, onlyUnack, { userId, severity, status });
  const unackCount = getUnacknowledgedAlertCount(userId);
  res.json({ alerts, unacknowledgedCount: unackCount });
});

app.post('/api/alerts/:id/ack', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const success = acknowledgeAlert(id, req.user!.id);
  if (success) {
    res.json({ success: true, message: `Alert #${id} acknowledged` });
  } else {
    res.status(404).json({ error: `Alert #${id} not found` });
  }
});

app.post('/api/alerts/:id/resolve', requireAuth, (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const success = resolveAlert(id, req.user!.id);
  if (success) {
    res.json({ success: true, message: `Alert #${id} resolved` });
  } else {
    res.status(404).json({ error: `Alert #${id} not found` });
  }
});

app.post('/api/alerts/ack-all', requireAuth, (req: AuthenticatedRequest, res) => {
  const count = acknowledgeAllAlerts(req.user!.id);
  res.json({ success: true, count, message: `${count} alert(s) acknowledged` });
});

// Interpreted Activities (user-isolated)
app.get('/api/activities', requireAuth, (req: AuthenticatedRequest, res) => {
  const limit = Math.min(Number(req.query.limit) || 30, 100);
  const roomFilter = typeof req.query.room === 'string' ? req.query.room : undefined;
  const activities = getActivities(limit, roomFilter, req.user!.id);
  res.json(activities);
});

// Multi-Room Management (user-isolated)
app.get('/api/rooms', requireAuth, (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  ensureDefaultUserRooms(userId);
  const userRoomRows = db
    .prepare(`SELECT room_name FROM user_rooms WHERE user_id = ? ORDER BY id ASC`)
    .all(userId) as Array<{ room_name: string }>;
  const recorded = db
    .prepare(`SELECT DISTINCT room FROM events WHERE user_id = ? ORDER BY room`)
    .all(userId) as Array<{ room: string }>;

  const allRooms = Array.from(
    new Set([
      ...(userRoomRows.length > 0 ? userRoomRows.map((r) => r.room_name) : ROOMS),
      ...recorded.map((r) => r.room),
    ])
  );
  res.json(allRooms);
});

app.post('/api/rooms', requireAuth, (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  const rawName = typeof req.body?.room_name === 'string' ? req.body.room_name.trim() : '';
  if (rawName.length < 2 || rawName.length > 40 || !/^[a-zA-Z0-9\s\-']+$/.test(rawName)) {
    return res.status(400).json({
      error: 'Room name must be 2–40 characters using letters, numbers, spaces, hyphens, or apostrophes.',
    });
  }

  ensureDefaultUserRooms(userId);
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  db.prepare(`INSERT OR IGNORE INTO user_rooms (user_id, room_name, created_at) VALUES (?, ?, ?)`).run(
    userId,
    rawName,
    now
  );

  const rooms = db
    .prepare(`SELECT room_name FROM user_rooms WHERE user_id = ? ORDER BY id ASC`)
    .all(userId) as Array<{ room_name: string }>;
  res.status(201).json({ success: true, room: rawName, rooms: rooms.map((r) => r.room_name) });
});

app.delete('/api/rooms/:name', requireAuth, (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  const roomName = decodeURIComponent(req.params.name || '').trim();
  const countRow = db
    .prepare(`SELECT COUNT(*) as c FROM user_rooms WHERE user_id = ?`)
    .get(userId) as { c: number };
  if (countRow.c <= 1) {
    return res.status(400).json({ error: 'At least one monitored room must remain.' });
  }

  const del = db
    .prepare(`DELETE FROM user_rooms WHERE user_id = ? AND room_name = ?`)
    .run(userId, roomName);
  if (del.changes === 0) {
    return res.status(404).json({ error: `Room "${roomName}" not found.` });
  }

  const rooms = db
    .prepare(`SELECT room_name FROM user_rooms WHERE user_id = ? ORDER BY id ASC`)
    .all(userId) as Array<{ room_name: string }>;
  res.json({ success: true, rooms: rooms.map((r) => r.room_name) });
});

// CSV Report Export (user-isolated + category/severity filters)
app.get('/api/reports/csv', requireAuth, (req: AuthenticatedRequest, res) => {
  const startDate = typeof req.query.startDate === 'string' ? req.query.startDate : undefined;
  const endDate = typeof req.query.endDate === 'string' ? req.query.endDate : undefined;
  const category = typeof req.query.category === 'string' ? req.query.category : undefined;
  const severity = typeof req.query.severity === 'string' ? req.query.severity : undefined;

  const csv = generateCsvReport(startDate, endDate, req.user!.id, { category, severity });
  const filename = `echotrace-report-${new Date().toISOString().split('T')[0]}.csv`;

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(csv);
});

// Clear Database History for Current User (Requires Explicit Confirmation)
app.delete('/api/events', requireAuth, (req: AuthenticatedRequest, res) => {
  const { confirm } = req.body || {};
  if (!confirm) {
    return res.status(400).json({
      error: 'Confirmation required. Pass { confirm: true } to clear event history.',
    });
  }

  const userId = req.user!.id;
  db.prepare(`DELETE FROM alerts WHERE user_id = ?`).run(userId);
  db.prepare(`DELETE FROM activities WHERE user_id = ?`).run(userId);
  db.prepare(`DELETE FROM events WHERE user_id = ?`).run(userId);

  res.json({ message: 'Your event logs, activities, and alerts cleared successfully.' });
});

// Reset Sample Data for Current User (Requires Explicit Confirmation)
app.post('/api/reset', requireAuth, (req: AuthenticatedRequest, res) => {
  const { confirm } = req.body || {};
  if (!confirm) {
    return res.status(400).json({
      error: 'Confirmation required. Pass { confirm: true } to reset sample data.',
    });
  }

  seedUserWorkspace(req.user!.id, true);
  res.json({ message: 'Sample workspace reset with fresh activity and alert records.' });
});

// Settings validation & per-user persistence
function validateSetting(key: string, value: unknown): { valid: boolean; normalizedValue: string; error?: string } {
  const strVal = String(value).trim();
  switch (key) {
    case 'confidence_threshold': {
      const num = parseFloat(strVal);
      if (isNaN(num) || num < 0.0 || num > 1.0) {
        return { valid: false, normalizedValue: '', error: 'Confidence threshold must be a number between 0.0 and 1.0' };
      }
      return { valid: true, normalizedValue: num.toFixed(2) };
    }
    case 'duplicate_cooldown_sec': {
      const num = parseFloat(strVal);
      if (isNaN(num) || num < 1.0 || num > 120.0) {
        return { valid: false, normalizedValue: '', error: 'Duplicate cooldown must be between 1 and 120 seconds' };
      }
      return { valid: true, normalizedValue: String(Math.round(num * 10) / 10) };
    }
    case 'continuous_grouping_window_sec': {
      const num = parseFloat(strVal);
      if (isNaN(num) || num < 2.0 || num > 120.0) {
        return { valid: false, normalizedValue: '', error: 'Continuous grouping window must be between 2 and 120 seconds' };
      }
      return { valid: true, normalizedValue: String(Math.round(num * 10) / 10) };
    }
    case 'activity_window_min': {
      const num = parseInt(strVal, 10);
      if (isNaN(num) || num < 1 || num > 240) {
        return { valid: false, normalizedValue: '', error: 'Activity window must be an integer between 1 and 240 minutes' };
      }
      return { valid: true, normalizedValue: String(num) };
    }
    case 'alerts_critical_enabled':
    case 'alerts_high_enabled':
    case 'notifications_enabled':
    case 'chime_enabled': {
      const lower = strVal.toLowerCase();
      if (lower !== 'true' && lower !== 'false' && lower !== '1' && lower !== '0') {
        return { valid: false, normalizedValue: '', error: `${key} must be a boolean ('true' or 'false')` };
      }
      return { valid: true, normalizedValue: lower === 'true' || lower === '1' ? 'true' : 'false' };
    }
    case 'chime_severity': {
      if (strVal !== 'Critical' && strVal !== 'High') {
        return { valid: false, normalizedValue: '', error: 'Chime severity must be either "Critical" or "High"' };
      }
      return { valid: true, normalizedValue: strVal };
    }
    case 'ai_service_url': {
      return { valid: true, normalizedValue: strVal };
    }
    default:
      return { valid: true, normalizedValue: strVal };
  }
}

app.get('/api/settings', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json(getUserSettingsMap(req.user!.id));
});

app.post('/api/settings', requireAuth, (req: AuthenticatedRequest, res) => {
  const userId = req.user!.id;
  const body = req.body || {};
  let entries: Array<{ key: string; value: unknown }> = [];

  if (body.settings && typeof body.settings === 'object') {
    entries = Object.entries(body.settings).map(([k, v]) => ({ key: k, value: v }));
  } else if (body.key !== undefined && body.value !== undefined) {
    entries = [{ key: body.key, value: body.value }];
  } else if (typeof body === 'object' && Object.keys(body).length > 0) {
    entries = Object.entries(body).map(([k, v]) => ({ key: k, value: v }));
  }

  if (entries.length === 0) {
    return res.status(400).json({ error: 'No settings provided. Pass { key, value } or { settings: { ... } }' });
  }

  const validatedEntries: Array<{ key: string; normalizedValue: string }> = [];
  for (const item of entries) {
    const result = validateSetting(item.key, item.value);
    if (!result.valid) {
      return res.status(400).json({ error: result.error, key: item.key });
    }
    validatedEntries.push({ key: item.key, normalizedValue: result.normalizedValue });
  }

  const saveAll = db.transaction((items: Array<{ key: string; normalizedValue: string }>) => {
    for (const item of items) {
      setUserSetting(userId, item.key, item.normalizedValue);
    }
  });

  saveAll(validatedEntries);

  const allSettings = getUserSettingsMap(userId);
  const updatedMap: Record<string, string> = {};
  for (const item of validatedEntries) {
    updatedMap[item.key] = item.normalizedValue;
  }

  res.json({ success: true, updated: updatedMap, settings: allSettings });
});

// ── VITE / STATIC SERVING ────────────────────────────────────────────────────
async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.join(__dirname, 'dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(__dirname, 'dist', 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`[EchoTrace] Application running at http://${HOST}:${PORT}`);
  });
}

startServer();
