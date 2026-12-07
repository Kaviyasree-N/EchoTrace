import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';

const DB_PATH = process.env.ECHOTRACE_DB_PATH || path.join(process.cwd(), 'echotrace.db');

export interface DbUser {
  id: number;
  name: string;
  email: string;
  password_hash: string;
  created_at: string;
}

export interface DbUserRoom {
  id: number;
  user_id: number;
  room_name: string;
  created_at: string;
}

export interface DbEvent {
  id: number;
  user_id?: number | null;
  sound_class: string;
  sound_category?: string;
  confidence: number;
  room: string;
  timestamp: string;
  duration: number;
  source: 'microphone' | 'simulator' | 'upload';
  session_id: string;
  client_session_id?: string | null;
}

export interface DbActivity {
  id: number;
  user_id?: number | null;
  activity_type: string;
  description: string;
  room: string;
  start_time: string;
  end_time: string;
  confidence: number;
  related_event_ids: string; // JSON string array
}

export interface DbAlert {
  id: number;
  user_id?: number | null;
  event_id: number | null;
  alert_type: string;
  severity: 'Low' | 'Medium' | 'High' | 'Critical';
  description: string;
  timestamp: string;
  acknowledged: number; // 0 or 1
  acknowledged_at: string | null;
  resolved?: number; // 0 or 1
  resolved_at?: string | null;
  source: 'microphone' | 'simulator' | 'upload';
  room?: string;
}

export interface DbSetting {
  id: number;
  setting_key: string;
  setting_value: string;
}

export interface DbAudioAnalysis {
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
  chunks_json: string;
  important_events_json: string;
  created_at: string;
}

export const DEFAULT_USER_SETTINGS: Record<string, string> = {
  confidence_threshold: '0.40',
  continuous_grouping_window_sec: '12',
  activity_window_min: '15',
  duplicate_cooldown_sec: '4',
  ai_service_url: 'http://127.0.0.1:5000',
  alerts_critical_enabled: 'true',
  alerts_high_enabled: 'true',
  notifications_enabled: 'true',
  chime_enabled: 'false',
  chime_severity: 'Critical',
};

let dbInstance: Database.Database | null = null;

export function getDb(): Database.Database {
  if (!dbInstance) {
    const dbDir = path.dirname(DB_PATH);
    if (!fs.existsSync(dbDir)) {
      fs.mkdirSync(dbDir, { recursive: true });
    }

    dbInstance = new Database(DB_PATH);
    dbInstance.pragma('journal_mode = WAL');
    dbInstance.pragma('foreign_keys = ON');

    initSchema(dbInstance);
  }
  return dbInstance;
}

function safeAddColumn(db: Database.Database, table: string, column: string, definition: string): void {
  const tableInfo = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  const colNames = tableInfo.map((c) => c.name);
  if (!colNames.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition};`);
  }
}

function initSchema(db: Database.Database) {
  // Table 0: users (caregiver authentication)
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
  `);

  // Table 1: events
  db.exec(`
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER DEFAULT NULL,
      sound_class TEXT NOT NULL,
      sound_category TEXT DEFAULT 'Other',
      confidence REAL NOT NULL,
      room TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      duration REAL DEFAULT 1.0,
      source TEXT DEFAULT 'microphone',
      session_id TEXT DEFAULT '',
      client_session_id TEXT DEFAULT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_events_timestamp ON events(timestamp);
    CREATE INDEX IF NOT EXISTS idx_events_room ON events(room);
    CREATE INDEX IF NOT EXISTS idx_events_sound ON events(sound_class);
    CREATE INDEX IF NOT EXISTS idx_events_source ON events(source);
    CREATE INDEX IF NOT EXISTS idx_events_session_id ON events(session_id);
  `);

  try {
    safeAddColumn(db, 'events', 'client_session_id', 'TEXT DEFAULT NULL');
    safeAddColumn(db, 'events', 'user_id', 'INTEGER DEFAULT NULL REFERENCES users(id) ON DELETE CASCADE');
    safeAddColumn(db, 'events', 'sound_category', "TEXT DEFAULT 'Other'");
    db.exec(`CREATE INDEX IF NOT EXISTS idx_events_client_session_id ON events(client_session_id);`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_events_user_id ON events(user_id);`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_events_category ON events(sound_category);`);
  } catch (err) {
    console.warn('[EchoTrace] Events migration notice:', err);
  }

  // Table 2: activities
  db.exec(`
    CREATE TABLE IF NOT EXISTS activities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER DEFAULT NULL,
      activity_type TEXT NOT NULL,
      description TEXT NOT NULL,
      room TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      confidence REAL NOT NULL,
      related_event_ids TEXT DEFAULT '[]',
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_activities_start_time ON activities(start_time);
    CREATE INDEX IF NOT EXISTS idx_activities_room ON activities(room);
  `);

  try {
    safeAddColumn(db, 'activities', 'user_id', 'INTEGER DEFAULT NULL REFERENCES users(id) ON DELETE CASCADE');
    db.exec(`CREATE INDEX IF NOT EXISTS idx_activities_user_id ON activities(user_id);`);
  } catch (err) {
    console.warn('[EchoTrace] Activities migration notice:', err);
  }

  // Table 3: alerts
  db.exec(`
    CREATE TABLE IF NOT EXISTS alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER DEFAULT NULL,
      event_id INTEGER,
      alert_type TEXT NOT NULL,
      severity TEXT NOT NULL,
      description TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      acknowledged INTEGER DEFAULT 0,
      acknowledged_at TEXT,
      resolved INTEGER DEFAULT 0,
      resolved_at TEXT DEFAULT NULL,
      source TEXT DEFAULT 'microphone',
      FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_alerts_timestamp ON alerts(timestamp);
    CREATE INDEX IF NOT EXISTS idx_alerts_ack ON alerts(acknowledged);
  `);

  try {
    safeAddColumn(db, 'alerts', 'user_id', 'INTEGER DEFAULT NULL REFERENCES users(id) ON DELETE CASCADE');
    safeAddColumn(db, 'alerts', 'resolved', 'INTEGER DEFAULT 0');
    safeAddColumn(db, 'alerts', 'resolved_at', 'TEXT DEFAULT NULL');
    db.exec(`CREATE INDEX IF NOT EXISTS idx_alerts_user_id ON alerts(user_id);`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_alerts_resolved ON alerts(resolved);`);
  } catch (err) {
    console.warn('[EchoTrace] Alerts migration notice:', err);
  }

  // Table 4: global settings (preserved for standalone unit tests)
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      setting_key TEXT UNIQUE NOT NULL,
      setting_value TEXT NOT NULL
    );
  `);

  const insertSetting = db.prepare(`
    INSERT OR IGNORE INTO settings (setting_key, setting_value) VALUES (?, ?)
  `);
  for (const [k, v] of Object.entries(DEFAULT_USER_SETTINGS)) {
    insertSetting.run(k, v);
  }

  // Table 5: user_settings (strict per-user settings isolation)
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      setting_key TEXT NOT NULL,
      setting_value TEXT NOT NULL,
      UNIQUE(user_id, setting_key),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_user_settings_user_id ON user_settings(user_id);
  `);

  // Table 6: user_rooms (multi-room management per caregiver)
  db.exec(`
    CREATE TABLE IF NOT EXISTS user_rooms (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      room_name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(user_id, room_name),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_user_rooms_user_id ON user_rooms(user_id);
  `);

  // Table 7: audio_analyses (persisted uploaded audio chunk analyses per user)
  db.exec(`
    CREATE TABLE IF NOT EXISTS audio_analyses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      filename TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      mime_type TEXT NOT NULL,
      duration_sec REAL NOT NULL,
      room TEXT NOT NULL,
      top_sound_class TEXT DEFAULT NULL,
      top_confidence REAL DEFAULT 0,
      important_events_count INTEGER DEFAULT 0,
      inference_engine TEXT NOT NULL,
      chunks_json TEXT NOT NULL,
      important_events_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_audio_analyses_user_id ON audio_analyses(user_id);
    CREATE INDEX IF NOT EXISTS idx_audio_analyses_created ON audio_analyses(created_at);
  `);
}

export function getEffectiveSetting(settingKey: string, userId?: number | null): string {
  const db = getDb();
  if (userId != null) {
    const userRow = db
      .prepare(`SELECT setting_value FROM user_settings WHERE user_id = ? AND setting_key = ?`)
      .get(userId, settingKey) as { setting_value: string } | undefined;
    if (userRow) return userRow.setting_value;
  }
  const globalRow = db
    .prepare(`SELECT setting_value FROM settings WHERE setting_key = ?`)
    .get(settingKey) as { setting_value: string } | undefined;
  return globalRow ? globalRow.setting_value : DEFAULT_USER_SETTINGS[settingKey] ?? '';
}

export function getUserSettingsMap(userId: number): Record<string, string> {
  const db = getDb();
  const base: Record<string, string> = { ...DEFAULT_USER_SETTINGS };
  const globalRows = db.prepare(`SELECT setting_key, setting_value FROM settings`).all() as DbSetting[];
  for (const r of globalRows) {
    base[r.setting_key] = r.setting_value;
  }
  const userRows = db
    .prepare(`SELECT setting_key, setting_value FROM user_settings WHERE user_id = ?`)
    .all(userId) as Array<{ setting_key: string; setting_value: string }>;
  for (const r of userRows) {
    base[r.setting_key] = r.setting_value;
  }
  return base;
}

export function setUserSetting(userId: number, key: string, value: string): void {
  const db = getDb();
  db.prepare(`
    INSERT INTO user_settings (user_id, setting_key, setting_value)
    VALUES (?, ?, ?)
    ON CONFLICT(user_id, setting_key) DO UPDATE SET setting_value = excluded.setting_value
  `).run(userId, key, value);
}

export function closeDb(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}
