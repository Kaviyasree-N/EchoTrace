import { getDb, getEffectiveSetting, type DbAlert, type DbEvent } from '../database/db.ts';

export interface AlertRule {
  soundMatch: string[];
  alertType: string;
  severity: 'Low' | 'Medium' | 'High' | 'Critical';
  descriptionTemplate: (event: DbEvent) => string;
}

export const ALERT_RULES: AlertRule[] = [
  {
    soundMatch: ['Smoke detector, smoke alarm'],
    alertType: 'Smoke Detector Activated',
    severity: 'Critical',
    descriptionTemplate: (e) =>
      `CRITICAL: Smoke detector alarm sound detected in ${e.room} (confidence: ${Math.round(e.confidence * 100)}%). Immediate caregiver check required!`,
  },
  {
    soundMatch: ['Fire alarm'],
    alertType: 'Fire Alarm Triggered',
    severity: 'Critical',
    descriptionTemplate: (e) =>
      `CRITICAL: Fire alarm detected in ${e.room} (confidence: ${Math.round(e.confidence * 100)}%). Check resident safety immediately!`,
  },
  {
    soundMatch: ['Glass breaking'],
    alertType: 'Glass Breaking / Potential Shatter',
    severity: 'High',
    descriptionTemplate: (e) =>
      `Potential glass breaking or fallen item in ${e.room}. Caregiver inspection advised to prevent injury.`,
  },
  {
    soundMatch: ['Loud impacts', 'Impact', 'Crash'],
    alertType: 'Loud Impact / Possible Fall',
    severity: 'High',
    descriptionTemplate: (e) =>
      `Sudden heavy impact sound detected in ${e.room}. Verify resident has not fallen or dropped a heavy object.`,
  },
  {
    soundMatch: ['Crying, sobbing'],
    alertType: 'Distress Vocalization',
    severity: 'Medium',
    descriptionTemplate: (e) =>
      `Crying or sobbing sounds detected in ${e.room}. Resident may be experiencing anxiety, confusion, or distress.`,
  },
];

export function matchAlertRule(soundClass: string): AlertRule | undefined {
  return ALERT_RULES.find((r) =>
    r.soundMatch.some((match) => soundClass.toLowerCase().includes(match.toLowerCase()))
  );
}

export function checkForAlert(event: DbEvent): DbAlert | null {
  const db = getDb();
  const userId = event.user_id ?? null;

  const rule = matchAlertRule(event.sound_class);
  if (!rule) return null;

  if (rule.severity === 'Critical') {
    if (getEffectiveSetting('alerts_critical_enabled', userId) === 'false') {
      return null;
    }
  } else if (rule.severity === 'High') {
    if (getEffectiveSetting('alerts_high_enabled', userId) === 'false') {
      return null;
    }
  }

  // Prevent duplicate alerts for the same room & alert type:
  // - Suppress for 3 minutes if an active (unresolved/unacknowledged) alert already exists
  // - Suppress for 45 seconds even if just acknowledged/resolved to stop continuous-sound alert storms
  const recentAlert = (
    userId != null
      ? db
          .prepare(
            `SELECT a.* FROM alerts a
             LEFT JOIN events e ON a.event_id = e.id
             WHERE a.user_id = ? AND a.alert_type = ? AND (e.room = ? OR e.room IS NULL)
             ORDER BY a.timestamp DESC LIMIT 1`
          )
          .get(userId, rule.alertType, event.room)
      : db
          .prepare(
            `SELECT a.* FROM alerts a
             LEFT JOIN events e ON a.event_id = e.id
             WHERE a.user_id IS NULL AND a.alert_type = ? AND (e.room = ? OR e.room IS NULL)
             ORDER BY a.timestamp DESC LIMIT 1`
          )
          .get(rule.alertType, event.room)
  ) as DbAlert | undefined;

  if (recentAlert) {
    const timeDiff = Math.abs(
      new Date(event.timestamp).getTime() - new Date(recentAlert.timestamp).getTime()
    );
    const isStillPending = !recentAlert.acknowledged && !recentAlert.resolved;
    const dedupWindowMs = isStillPending ? 3 * 60 * 1000 : 45 * 1000;
    if (timeDiff < dedupWindowMs) {
      return null;
    }
  }

  const desc = rule.descriptionTemplate(event);

  const insertStmt = db.prepare(`
    INSERT INTO alerts (user_id, event_id, alert_type, severity, description, timestamp, acknowledged, acknowledged_at, resolved, resolved_at, source)
    VALUES (?, ?, ?, ?, ?, ?, 0, NULL, 0, NULL, ?)
  `);

  const result = insertStmt.run(
    userId,
    event.id,
    rule.alertType,
    rule.severity,
    desc,
    event.timestamp,
    event.source
  );

  return {
    id: Number(result.lastInsertRowid),
    user_id: userId,
    event_id: event.id,
    alert_type: rule.alertType,
    severity: rule.severity,
    description: desc,
    timestamp: event.timestamp,
    acknowledged: 0,
    acknowledged_at: null,
    resolved: 0,
    resolved_at: null,
    source: event.source,
    room: event.room,
  };
}

export function acknowledgeAlert(alertId: number, userId?: number | null): boolean {
  const db = getDb();
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const result =
    userId != null
      ? db
          .prepare(
            `UPDATE alerts
             SET acknowledged = 1, acknowledged_at = COALESCE(acknowledged_at, ?)
             WHERE id = ? AND user_id = ?`
          )
          .run(now, alertId, userId)
      : db
          .prepare(
            `UPDATE alerts
             SET acknowledged = 1, acknowledged_at = COALESCE(acknowledged_at, ?)
             WHERE id = ? AND user_id IS NULL`
          )
          .run(now, alertId);

  return result.changes > 0;
}

export function resolveAlert(alertId: number, userId?: number | null): boolean {
  const db = getDb();
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const result =
    userId != null
      ? db
          .prepare(
            `UPDATE alerts
             SET acknowledged = 1,
                 acknowledged_at = COALESCE(acknowledged_at, ?),
                 resolved = 1,
                 resolved_at = ?
             WHERE id = ? AND user_id = ?`
          )
          .run(now, now, alertId, userId)
      : db
          .prepare(
            `UPDATE alerts
             SET acknowledged = 1,
                 acknowledged_at = COALESCE(acknowledged_at, ?),
                 resolved = 1,
                 resolved_at = ?
             WHERE id = ? AND user_id IS NULL`
          )
          .run(now, now, alertId);

  return result.changes > 0;
}

export function acknowledgeAllAlerts(userId?: number | null): number {
  const db = getDb();
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const result =
    userId != null
      ? db
          .prepare(
            `UPDATE alerts
             SET acknowledged = 1, acknowledged_at = COALESCE(acknowledged_at, ?)
             WHERE acknowledged = 0 AND user_id = ?`
          )
          .run(now, userId)
      : db
          .prepare(
            `UPDATE alerts
             SET acknowledged = 1, acknowledged_at = COALESCE(acknowledged_at, ?)
             WHERE acknowledged = 0 AND user_id IS NULL`
          )
          .run(now);

  return result.changes;
}

export interface AlertQueryOptions {
  userId?: number | null;
  severity?: string;
  status?: string;
}

export function getAlerts(
  limit: number = 50,
  onlyUnacknowledged: boolean = false,
  options: AlertQueryOptions = {}
): DbAlert[] {
  const db = getDb();
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (options.userId != null) {
    clauses.push('a.user_id = ?');
    params.push(options.userId);
  } else {
    clauses.push('a.user_id IS NULL');
  }

  if (onlyUnacknowledged) {
    clauses.push('a.acknowledged = 0');
  }

  if (options.severity && options.severity !== 'All') {
    clauses.push('a.severity = ?');
    params.push(options.severity);
  }

  if (options.status && options.status !== 'all') {
    if (options.status === 'pending') {
      clauses.push('a.acknowledged = 0 AND COALESCE(a.resolved, 0) = 0');
    } else if (options.status === 'acknowledged') {
      clauses.push('a.acknowledged = 1 AND COALESCE(a.resolved, 0) = 0');
    } else if (options.status === 'resolved') {
      clauses.push('COALESCE(a.resolved, 0) = 1');
    } else if (options.status === 'unresolved') {
      clauses.push('COALESCE(a.resolved, 0) = 0');
    }
  }

  let query = `
    SELECT a.*, e.room as room
    FROM alerts a
    LEFT JOIN events e ON a.event_id = e.id
  `;
  if (clauses.length > 0) {
    query += ` WHERE ${clauses.join(' AND ')}`;
  }
  query += ` ORDER BY a.timestamp DESC LIMIT ?`;
  params.push(limit);

  return db.prepare(query).all(...params) as DbAlert[];
}

export function getUnacknowledgedAlertCount(userId?: number | null): number {
  const db = getDb();
  const row = (
    userId != null
      ? db
          .prepare(
            `SELECT COUNT(*) as count FROM alerts WHERE acknowledged = 0 AND COALESCE(resolved, 0) = 0 AND user_id = ?`
          )
          .get(userId)
      : db
          .prepare(
            `SELECT COUNT(*) as count FROM alerts WHERE acknowledged = 0 AND COALESCE(resolved, 0) = 0 AND user_id IS NULL`
          )
          .get()
  ) as { count: number };
  return row.count;
}
