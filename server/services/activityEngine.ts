import { getDb, getEffectiveSetting, type DbActivity, type DbEvent } from '../database/db.ts';

export function evaluateRecentActivities(targetRoom: string, userId?: number | null): DbActivity | null {
  const db = getDb();
  const scopedUserId = userId ?? null;

  const windowMin = parseInt(getEffectiveSetting('activity_window_min', scopedUserId) || '15', 10);
  const cutoff = new Date(Date.now() - windowMin * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

  const recentEvents = (
    scopedUserId != null
      ? db
          .prepare(
            `SELECT * FROM events
             WHERE user_id = ? AND room = ? AND timestamp >= ?
             ORDER BY timestamp ASC`
          )
          .all(scopedUserId, targetRoom, cutoff)
      : db
          .prepare(
            `SELECT * FROM events
             WHERE user_id IS NULL AND room = ? AND timestamp >= ?
             ORDER BY timestamp ASC`
          )
          .all(targetRoom, cutoff)
  ) as DbEvent[];

  if (recentEvents.length < 2) return null;

  const eventSoundClasses = new Set(recentEvents.map((e) => e.sound_class));
  const eventIds = recentEvents.map((e) => e.id);
  const startTime = recentEvents[0].timestamp;
  const endTime = recentEvents[recentEvents.length - 1].timestamp;

  const avgConfidence =
    Math.round((recentEvents.reduce((acc, curr) => acc + curr.confidence, 0) / recentEvents.length) * 100) /
    100;

  let activityType: string | null = null;
  let description: string | null = null;

  if (targetRoom === 'Kitchen') {
    const kitchenSounds = [
      'Water tap, faucet',
      'Dishes, pots, and pans',
      'Coffee maker',
      'Microwave oven',
      'Cupboard',
      'Stove',
      'Frying (food)',
    ];
    const matched = kitchenSounds.filter((s) => eventSoundClasses.has(s));
    if (matched.length >= 2 || (matched.length >= 1 && eventSoundClasses.has('Footsteps'))) {
      activityType = 'Kitchen Activity';
      description = `Possible kitchen or meal preparation observed in Kitchen (${matched.join(', ')}).`;
    }
  }

  if (targetRoom === 'Bathroom') {
    const bathroomSounds = ['Water tap, faucet', 'Toilet flush', 'Shower', 'Bathtub (filling or washing)'];
    const matched = bathroomSounds.filter((s) => eventSoundClasses.has(s));
    if (matched.length >= 1) {
      activityType = 'Hygiene Routine';
      description = `Possible personal hygiene routine detected in Bathroom (${matched.join(', ')}).`;
    }
  }

  if (
    eventSoundClasses.has('Door') ||
    eventSoundClasses.has('Keys jingling') ||
    eventSoundClasses.has('Knock') ||
    eventSoundClasses.has('Sliding door')
  ) {
    if (eventSoundClasses.has('Footsteps') || eventSoundClasses.has('Keys jingling') || eventSoundClasses.has('Door')) {
      activityType = 'Room Transition / Movement';
      description = `Possible movement, door access, or room transition observed in ${targetRoom}.`;
    }
  }

  if (eventSoundClasses.has('Television') || eventSoundClasses.has('Radio')) {
    activityType = 'Media & Leisure';
    description = `Possible television or radio entertainment activity in ${targetRoom}.`;
  }

  if (
    eventSoundClasses.has('Glass breaking') ||
    eventSoundClasses.has('Crying, sobbing') ||
    eventSoundClasses.has('Smoke detector, smoke alarm')
  ) {
    activityType = 'Unusual Ambient Sound Pattern';
    description = `Potential unusual sound cluster detected in ${targetRoom}. Caregiver attention recommended.`;
  }

  if (!activityType || !description) return null;

  const existing = (
    scopedUserId != null
      ? db
          .prepare(
            `SELECT * FROM activities
             WHERE user_id = ? AND activity_type = ? AND room = ?
             ORDER BY end_time DESC LIMIT 1`
          )
          .get(scopedUserId, activityType, targetRoom)
      : db
          .prepare(
            `SELECT * FROM activities
             WHERE user_id IS NULL AND activity_type = ? AND room = ?
             ORDER BY end_time DESC LIMIT 1`
          )
          .get(activityType, targetRoom)
  ) as DbActivity | undefined;

  if (existing) {
    const lastEndMs = new Date(existing.end_time).getTime();
    const currentStartMs = new Date(startTime).getTime();
    if (Math.abs(currentStartMs - lastEndMs) < 10 * 60 * 1000) {
      const prevIds: number[] = JSON.parse(existing.related_event_ids || '[]');
      const combinedIds = Array.from(new Set([...prevIds, ...eventIds]));

      db.prepare(
        `UPDATE activities SET end_time = ?, related_event_ids = ?, confidence = ? WHERE id = ?`
      ).run(endTime, JSON.stringify(combinedIds), avgConfidence, existing.id);

      return {
        ...existing,
        end_time: endTime,
        related_event_ids: JSON.stringify(combinedIds),
        confidence: avgConfidence,
      };
    }
  }

  const insertStmt = db.prepare(`
    INSERT INTO activities (user_id, activity_type, description, room, start_time, end_time, confidence, related_event_ids)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const result = insertStmt.run(
    scopedUserId,
    activityType,
    description,
    targetRoom,
    startTime,
    endTime,
    avgConfidence,
    JSON.stringify(eventIds)
  );

  return {
    id: Number(result.lastInsertRowid),
    user_id: scopedUserId,
    activity_type: activityType,
    description,
    room: targetRoom,
    start_time: startTime,
    end_time: endTime,
    confidence: avgConfidence,
    related_event_ids: JSON.stringify(eventIds),
  };
}

export function getActivities(
  limit: number = 30,
  roomFilter?: string,
  userId?: number | null
): DbActivity[] {
  const db = getDb();
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (userId != null) {
    clauses.push('user_id = ?');
    params.push(userId);
  } else {
    clauses.push('user_id IS NULL');
  }

  if (roomFilter && roomFilter !== 'All Rooms') {
    clauses.push('room = ?');
    params.push(roomFilter);
  }

  let query = `SELECT * FROM activities`;
  if (clauses.length > 0) {
    query += ` WHERE ${clauses.join(' AND ')}`;
  }
  query += ` ORDER BY end_time DESC LIMIT ?`;
  params.push(limit);

  return db.prepare(query).all(...params) as DbActivity[];
}
