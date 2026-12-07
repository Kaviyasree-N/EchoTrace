import { ROOMS, getSoundCategory } from '../../src/config.ts';
import { getDb } from './db.ts';

function buildSampleEvents(now: Date) {
  return [
    // Today - Morning Routine (Kitchen)
    { sound: 'Footsteps', room: 'Kitchen', conf: 0.82, offsetMin: 25, duration: 8.0, source: 'microphone' },
    { sound: 'Water tap, faucet', room: 'Kitchen', conf: 0.91, offsetMin: 23, duration: 15.0, source: 'microphone' },
    { sound: 'Dishes, pots, and pans', room: 'Kitchen', conf: 0.88, offsetMin: 20, duration: 22.0, source: 'microphone' },
    { sound: 'Coffee maker', room: 'Kitchen', conf: 0.94, offsetMin: 18, duration: 45.0, source: 'microphone' },
    { sound: 'Cupboard', room: 'Kitchen', conf: 0.77, offsetMin: 15, duration: 2.0, source: 'microphone' },

    // Today - Living Room Activity
    { sound: 'Door', room: 'Living Room', conf: 0.85, offsetMin: 55, duration: 2.5, source: 'microphone' },
    { sound: 'Keys jingling', room: 'Living Room', conf: 0.93, offsetMin: 54, duration: 3.0, source: 'microphone' },
    { sound: 'Television', room: 'Living Room', conf: 0.79, offsetMin: 80, duration: 120.0, source: 'microphone' },
    { sound: 'Speech', room: 'Living Room', conf: 0.83, offsetMin: 95, duration: 18.0, source: 'microphone' },

    // Today - Bedroom & Hallway
    { sound: 'Drawer', room: 'Bedroom', conf: 0.74, offsetMin: 130, duration: 3.0, source: 'microphone' },
    { sound: 'Footsteps', room: 'Hallway', conf: 0.71, offsetMin: 145, duration: 6.0, source: 'microphone' },

    // Today - Bathroom Hygiene
    { sound: 'Water tap, faucet', room: 'Bathroom', conf: 0.89, offsetMin: 175, duration: 25.0, source: 'microphone' },
    { sound: 'Toilet flush', room: 'Bathroom', conf: 0.96, offsetMin: 170, duration: 8.0, source: 'microphone' },

    // Yesterday - Sample data
    { sound: 'Microwave oven', room: 'Kitchen', conf: 0.84, offsetMin: 1440 + 60, duration: 60.0, source: 'microphone' },
    { sound: 'Knock', room: 'Living Room', conf: 0.90, offsetMin: 1440 + 120, duration: 2.0, source: 'microphone' },
    { sound: 'Doorbell', room: 'Hallway', conf: 0.95, offsetMin: 1440 + 121, duration: 3.0, source: 'microphone' },
    { sound: 'Crying, sobbing', room: 'Bedroom', conf: 0.81, offsetMin: 1440 + 200, duration: 12.0, source: 'microphone' },

    // Simulated test sound examples
    { sound: 'Keys jingling', room: 'Living Room', conf: 0.95, offsetMin: 5, duration: 2.0, source: 'simulator' },
    { sound: 'Knock', room: 'Living Room', conf: 0.89, offsetMin: 2, duration: 1.5, source: 'simulator' },
  ];
}

export function ensureDefaultUserRooms(userId: number): void {
  const db = getDb();
  const countRow = db
    .prepare(`SELECT COUNT(*) as count FROM user_rooms WHERE user_id = ?`)
    .get(userId) as { count: number };
  if (countRow.count > 0) return;

  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const stmt = db.prepare(`
    INSERT OR IGNORE INTO user_rooms (user_id, room_name, created_at)
    VALUES (?, ?, ?)
  `);
  for (const room of ROOMS) {
    stmt.run(userId, room, now);
  }
}

export function seedUserWorkspace(userId: number, populateSampleData: boolean = false): void {
  const db = getDb();
  ensureDefaultUserRooms(userId);

  if (!populateSampleData) {
    return;
  }

  db.prepare(`DELETE FROM alerts WHERE user_id = ?`).run(userId);
  db.prepare(`DELETE FROM activities WHERE user_id = ?`).run(userId);
  db.prepare(`DELETE FROM events WHERE user_id = ?`).run(userId);

  const now = new Date();
  const sampleEvents = buildSampleEvents(now);

  const insertEventStmt = db.prepare(`
    INSERT INTO events (user_id, sound_class, sound_category, confidence, room, timestamp, duration, source, session_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertedIds: number[] = [];
  for (const item of sampleEvents) {
    const time = new Date(now.getTime() - item.offsetMin * 60 * 1000);
    const result = insertEventStmt.run(
      userId,
      item.sound,
      getSoundCategory(item.sound),
      item.conf,
      item.room,
      time.toISOString().replace(/\.\d{3}Z$/, 'Z'),
      item.duration,
      item.source,
      `seed-user-${userId}`
    );
    insertedIds.push(Number(result.lastInsertRowid));
  }

  const insertActivityStmt = db.prepare(`
    INSERT INTO activities (user_id, activity_type, description, room, start_time, end_time, confidence, related_event_ids)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const morningStart = new Date(now.getTime() - 26 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const morningEnd = new Date(now.getTime() - 15 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  insertActivityStmt.run(
    userId,
    'Kitchen Activity',
    'Possible breakfast or beverage preparation detected with water running, coffee maker, and dishes.',
    'Kitchen',
    morningStart,
    morningEnd,
    0.89,
    JSON.stringify(insertedIds.slice(0, 5))
  );

  const arrivalStart = new Date(now.getTime() - 56 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const arrivalEnd = new Date(now.getTime() - 53 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  insertActivityStmt.run(
    userId,
    'Room Transition / Arrival',
    'Door opening and keys jingling indicating potential arrival or movement.',
    'Living Room',
    arrivalStart,
    arrivalEnd,
    0.88,
    JSON.stringify(insertedIds.slice(5, 7))
  );

  const hygieneStart = new Date(now.getTime() - 176 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const hygieneEnd = new Date(now.getTime() - 169 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  insertActivityStmt.run(
    userId,
    'Personal Hygiene Routine',
    'Water tap running and toilet flush indicating typical bathroom routine.',
    'Bathroom',
    hygieneStart,
    hygieneEnd,
    0.92,
    JSON.stringify(insertedIds.slice(11, 13))
  );

  const cryingEventId = insertedIds[16] || null;
  const cryingTime = new Date(now.getTime() - (1440 + 200) * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  db.prepare(`
    INSERT INTO alerts (user_id, event_id, alert_type, severity, description, timestamp, acknowledged, acknowledged_at, resolved, resolved_at, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    userId,
    cryingEventId,
    'Distress Vocalization',
    'Medium',
    'Vocal distress / crying detected in Bedroom. Check on resident if needed.',
    cryingTime,
    1,
    new Date(now.getTime() - (1440 + 190) * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    1,
    new Date(now.getTime() - (1440 + 185) * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    'microphone'
  );
}

export function seedDatabaseIfEmpty(forceReset: boolean = false): void {
  const db = getDb();

  const countRow = db.prepare('SELECT COUNT(*) as count FROM events WHERE user_id IS NULL').get() as { count: number };
  if (countRow.count > 0 && !forceReset) {
    return;
  }

  if (forceReset) {
    db.exec(`
      DELETE FROM alerts WHERE user_id IS NULL;
      DELETE FROM activities WHERE user_id IS NULL;
      DELETE FROM events WHERE user_id IS NULL;
    `);
  }

  const now = new Date();
  const sampleEvents = buildSampleEvents(now);

  const insertEventStmt = db.prepare(`
    INSERT INTO events (sound_class, sound_category, confidence, room, timestamp, duration, source, session_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertedIds: number[] = [];

  for (const item of sampleEvents) {
    const time = new Date(now.getTime() - item.offsetMin * 60 * 1000);
    const result = insertEventStmt.run(
      item.sound,
      getSoundCategory(item.sound),
      item.conf,
      item.room,
      time.toISOString().replace(/\.\d{3}Z$/, 'Z'),
      item.duration,
      item.source,
      'seed-session-1'
    );
    insertedIds.push(Number(result.lastInsertRowid));
  }

  const insertActivityStmt = db.prepare(`
    INSERT INTO activities (activity_type, description, room, start_time, end_time, confidence, related_event_ids)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const morningStart = new Date(now.getTime() - 26 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const morningEnd = new Date(now.getTime() - 15 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  insertActivityStmt.run(
    'Kitchen Activity',
    'Possible breakfast or beverage preparation detected with water running, coffee maker, and dishes.',
    'Kitchen',
    morningStart,
    morningEnd,
    0.89,
    JSON.stringify(insertedIds.slice(0, 5))
  );

  const arrivalStart = new Date(now.getTime() - 56 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const arrivalEnd = new Date(now.getTime() - 53 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  insertActivityStmt.run(
    'Room Transition / Arrival',
    'Door opening and keys jingling indicating potential arrival or movement.',
    'Living Room',
    arrivalStart,
    arrivalEnd,
    0.88,
    JSON.stringify(insertedIds.slice(5, 7))
  );

  const hygieneStart = new Date(now.getTime() - 176 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const hygieneEnd = new Date(now.getTime() - 169 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  insertActivityStmt.run(
    'Personal Hygiene Routine',
    'Water tap running and toilet flush indicating typical bathroom routine.',
    'Bathroom',
    hygieneStart,
    hygieneEnd,
    0.92,
    JSON.stringify(insertedIds.slice(11, 13))
  );

  const insertAlertStmt = db.prepare(`
    INSERT INTO alerts (event_id, alert_type, severity, description, timestamp, acknowledged, acknowledged_at, resolved, resolved_at, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const cryingEventId = insertedIds[16] || null;
  const cryingTime = new Date(now.getTime() - (1440 + 200) * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  insertAlertStmt.run(
    cryingEventId,
    'Distress Vocalization',
    'Medium',
    'Vocal distress / crying detected in Bedroom. Check on resident if needed.',
    cryingTime,
    1,
    new Date(now.getTime() - (1440 + 190) * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    0,
    null,
    'microphone'
  );
}
