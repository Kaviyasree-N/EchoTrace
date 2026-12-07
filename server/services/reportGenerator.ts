import { getSoundCategory } from '../../src/config.ts';
import { getDb, type DbEvent, type DbActivity, type DbAlert } from '../database/db.ts';

export interface DashboardInsights {
  totalToday: number;
  totalThisWeek: number;
  totalAllTime: number;
  topSounds: Array<{ sound_class: string; count: number }>;
  categoryDistribution: Array<{ category: string; count: number }>;
  roomDistribution: Array<{ room: string; count: number; percentage: number }>;
  timeOfDay: {
    morning: number;
    afternoon: number;
    evening: number;
    night: number;
  };
  alertsSummary: {
    total: number;
    unacknowledged: number;
    resolved: number;
    critical: number;
    high: number;
    medium: number;
    low: number;
  };
  activitiesCount: number;
}

export interface PeriodReportSummary {
  period: 'daily' | 'weekly';
  startDate: string;
  endDate: string;
  totalEvents: number;
  uncertainEvents: number;
  alertsTotal: number;
  alertsResolved: number;
  alertsPending: number;
  activitiesCount: number;
  topCategories: Array<{ category: string; count: number }>;
  topSounds: Array<{ sound_class: string; category: string; count: number; avg_confidence: number }>;
  roomBreakdown: Array<{ room: string; count: number; percentage: number }>;
}

function buildUserScope(userId?: number | null, alias?: string): { sql: string; params: unknown[] } {
  const col = alias ? `${alias}.user_id` : 'user_id';
  if (userId != null) {
    return { sql: `${col} = ?`, params: [userId] };
  }
  return { sql: `${col} IS NULL`, params: [] };
}

export function getDashboardInsights(
  startDateStr?: string,
  endDateStr?: string,
  userId?: number | null
): DashboardInsights {
  const db = getDb();
  const userScope = buildUserScope(userId);

  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
  const weekStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();

  const eventClauses = [userScope.sql];
  const eventParams: unknown[] = [...userScope.params];

  if (startDateStr && endDateStr) {
    eventClauses.push('timestamp >= ?', 'timestamp <= ?');
    eventParams.push(startDateStr, endDateStr);
  } else if (startDateStr) {
    eventClauses.push('timestamp >= ?');
    eventParams.push(startDateStr);
  }
  const eventWhere = `WHERE ${eventClauses.join(' AND ')}`;

  const totalAllTime = (
    db.prepare(`SELECT COUNT(*) as c FROM events ${eventWhere}`).get(...eventParams) as { c: number }
  ).c;

  const totalToday = (
    db
      .prepare(`SELECT COUNT(*) as c FROM events WHERE ${userScope.sql} AND timestamp >= ?`)
      .get(...userScope.params, todayStart) as { c: number }
  ).c;

  const totalThisWeek = (
    db
      .prepare(`SELECT COUNT(*) as c FROM events WHERE ${userScope.sql} AND timestamp >= ?`)
      .get(...userScope.params, weekStart) as { c: number }
  ).c;

  const topSounds = db
    .prepare(
      `SELECT sound_class, COUNT(*) as count
       FROM events
       ${eventWhere}
       GROUP BY sound_class
       ORDER BY count DESC
       LIMIT 8`
    )
    .all(...eventParams) as Array<{ sound_class: string; count: number }>;

  const rawCategoryRows = db
    .prepare(
      `SELECT COALESCE(NULLIF(sound_category, ''), 'Other') as category, COUNT(*) as count
       FROM events
       ${eventWhere}
       GROUP BY category
       ORDER BY count DESC`
    )
    .all(...eventParams) as Array<{ category: string; count: number }>;

  const roomRows = db
    .prepare(
      `SELECT room, COUNT(*) as count
       FROM events
       ${eventWhere}
       GROUP BY room
       ORDER BY count DESC`
    )
    .all(...eventParams) as Array<{ room: string; count: number }>;

  const roomDistribution = roomRows.map((r) => ({
    room: r.room,
    count: r.count,
    percentage: totalAllTime > 0 ? Math.round((r.count / totalAllTime) * 100) : 0,
  }));

  const allTimestamps = db
    .prepare(`SELECT timestamp FROM events ${eventWhere}`)
    .all(...eventParams) as Array<{ timestamp: string }>;

  const timeOfDay = {
    morning: 0,
    afternoon: 0,
    evening: 0,
    night: 0,
  };

  for (const item of allTimestamps) {
    try {
      const dt = new Date(item.timestamp);
      const hour = dt.getHours();
      if (hour >= 6 && hour < 12) timeOfDay.morning++;
      else if (hour >= 12 && hour < 18) timeOfDay.afternoon++;
      else if (hour >= 18 && hour < 24) timeOfDay.evening++;
      else timeOfDay.night++;
    } catch {
      // ignore invalid dates
    }
  }

  const alertsTotal = (
    db.prepare(`SELECT COUNT(*) as c FROM alerts WHERE ${userScope.sql}`).get(...userScope.params) as { c: number }
  ).c;
  const unackAlerts = (
    db
      .prepare(`SELECT COUNT(*) as c FROM alerts WHERE ${userScope.sql} AND acknowledged = 0 AND COALESCE(resolved, 0) = 0`)
      .get(...userScope.params) as { c: number }
  ).c;
  const resolvedAlerts = (
    db
      .prepare(`SELECT COUNT(*) as c FROM alerts WHERE ${userScope.sql} AND COALESCE(resolved, 0) = 1`)
      .get(...userScope.params) as { c: number }
  ).c;
  const criticalAlerts = (
    db
      .prepare(`SELECT COUNT(*) as c FROM alerts WHERE ${userScope.sql} AND severity = 'Critical'`)
      .get(...userScope.params) as { c: number }
  ).c;
  const highAlerts = (
    db
      .prepare(`SELECT COUNT(*) as c FROM alerts WHERE ${userScope.sql} AND severity = 'High'`)
      .get(...userScope.params) as { c: number }
  ).c;
  const mediumAlerts = (
    db
      .prepare(`SELECT COUNT(*) as c FROM alerts WHERE ${userScope.sql} AND severity = 'Medium'`)
      .get(...userScope.params) as { c: number }
  ).c;
  const lowAlerts = (
    db
      .prepare(`SELECT COUNT(*) as c FROM alerts WHERE ${userScope.sql} AND severity = 'Low'`)
      .get(...userScope.params) as { c: number }
  ).c;

  const activitiesCount = (
    db.prepare(`SELECT COUNT(*) as c FROM activities WHERE ${userScope.sql}`).get(...userScope.params) as {
      c: number;
    }
  ).c;

  return {
    totalToday,
    totalThisWeek,
    totalAllTime,
    topSounds,
    categoryDistribution: rawCategoryRows,
    roomDistribution,
    timeOfDay,
    alertsSummary: {
      total: alertsTotal,
      unacknowledged: unackAlerts,
      resolved: resolvedAlerts,
      critical: criticalAlerts,
      high: highAlerts,
      medium: mediumAlerts,
      low: lowAlerts,
    },
    activitiesCount,
  };
}

export function getPeriodReport(
  period: 'daily' | 'weekly',
  userId?: number | null
): PeriodReportSummary {
  const db = getDb();
  const userScope = buildUserScope(userId);
  const now = new Date();
  const endDate = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const startDate =
    period === 'daily'
      ? new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString().replace(/\.\d{3}Z$/, 'Z')
      : new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

  const events = db
    .prepare(
      `SELECT * FROM events
       WHERE ${userScope.sql} AND timestamp >= ? AND timestamp <= ?
       ORDER BY timestamp DESC`
    )
    .all(...userScope.params, startDate, endDate) as DbEvent[];

  const totalEvents = events.length;
  let uncertainEvents = 0;
  const categoryMap = new Map<string, number>();
  const soundMap = new Map<string, { category: string; count: number; confSum: number }>();
  const roomMap = new Map<string, number>();

  for (const ev of events) {
    const category = ev.sound_category || getSoundCategory(ev.sound_class);
    if (category === 'Uncertain' || ev.sound_class === 'Unknown/Uncertain Sound') {
      uncertainEvents++;
    }
    categoryMap.set(category, (categoryMap.get(category) || 0) + 1);
    roomMap.set(ev.room, (roomMap.get(ev.room) || 0) + 1);

    const existingSound = soundMap.get(ev.sound_class);
    if (existingSound) {
      existingSound.count++;
      existingSound.confSum += ev.confidence;
    } else {
      soundMap.set(ev.sound_class, { category, count: 1, confSum: ev.confidence });
    }
  }

  const topCategories = Array.from(categoryMap.entries())
    .map(([category, count]) => ({ category, count }))
    .sort((a, b) => b.count - a.count);

  const topSounds = Array.from(soundMap.entries())
    .map(([sound_class, info]) => ({
      sound_class,
      category: info.category,
      count: info.count,
      avg_confidence: Math.round((info.confSum / info.count) * 100) / 100,
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);

  const roomBreakdown = Array.from(roomMap.entries())
    .map(([room, count]) => ({
      room,
      count,
      percentage: totalEvents > 0 ? Math.round((count / totalEvents) * 100) : 0,
    }))
    .sort((a, b) => b.count - a.count);

  const alertsRows = db
    .prepare(
      `SELECT acknowledged, COALESCE(resolved, 0) as resolved
       FROM alerts
       WHERE ${userScope.sql} AND timestamp >= ? AND timestamp <= ?`
    )
    .all(...userScope.params, startDate, endDate) as Array<{ acknowledged: number; resolved: number }>;

  const alertsTotal = alertsRows.length;
  const alertsResolved = alertsRows.filter((a) => a.resolved === 1).length;
  const alertsPending = alertsRows.filter((a) => a.acknowledged === 0 && a.resolved === 0).length;

  const activitiesCount = (
    db
      .prepare(
        `SELECT COUNT(*) as c FROM activities
         WHERE ${userScope.sql} AND start_time >= ? AND start_time <= ?`
      )
      .get(...userScope.params, startDate, endDate) as { c: number }
  ).c;

  return {
    period,
    startDate,
    endDate,
    totalEvents,
    uncertainEvents,
    alertsTotal,
    alertsResolved,
    alertsPending,
    activitiesCount,
    topCategories,
    topSounds,
    roomBreakdown,
  };
}

export function generateCsvReport(
  startDateStr?: string,
  endDateStr?: string,
  userId?: number | null,
  filters: { category?: string; severity?: string } = {}
): string {
  const db = getDb();
  const userScope = buildUserScope(userId);

  const eventClauses = [userScope.sql];
  const eventParams: unknown[] = [...userScope.params];
  if (startDateStr && endDateStr) {
    eventClauses.push('timestamp >= ?', 'timestamp <= ?');
    eventParams.push(startDateStr, endDateStr);
  } else if (startDateStr) {
    eventClauses.push('timestamp >= ?');
    eventParams.push(startDateStr);
  }
  if (filters.category && filters.category !== 'All') {
    eventClauses.push('sound_category = ?');
    eventParams.push(filters.category);
  }

  const events = db
    .prepare(`SELECT * FROM events WHERE ${eventClauses.join(' AND ')} ORDER BY timestamp DESC LIMIT 1000`)
    .all(...eventParams) as DbEvent[];

  const activities = db
    .prepare(`SELECT * FROM activities WHERE ${userScope.sql} ORDER BY start_time DESC LIMIT 100`)
    .all(...userScope.params) as DbActivity[];

  const alertClauses = [userScope.sql];
  const alertParams: unknown[] = [...userScope.params];
  if (filters.severity && filters.severity !== 'All') {
    alertClauses.push('severity = ?');
    alertParams.push(filters.severity);
  }

  const alerts = db
    .prepare(`SELECT * FROM alerts WHERE ${alertClauses.join(' AND ')} ORDER BY timestamp DESC LIMIT 100`)
    .all(...alertParams) as DbAlert[];

  const lines: string[] = [];

  lines.push('# EchoTrace Caregiver Sound Memory Report');
  lines.push(`# Generated At: ${new Date().toISOString()}`);
  lines.push(`# Reporting Filter: ${startDateStr || 'All'} to ${endDateStr || 'All'}`);
  if (filters.category && filters.category !== 'All') {
    lines.push(`# Category Filter: ${filters.category}`);
  }
  lines.push(`# Total Events Exported: ${events.length}`);
  lines.push('');

  lines.push('--- EVENTS LOG ---');
  lines.push('ID,Timestamp,Room,SoundClass,SoundCategory,ConfidencePercent,DurationSeconds,Source');
  for (const ev of events) {
    const cleanSound = `"${ev.sound_class.replace(/"/g, '""')}"`;
    const cleanCategory = `"${(ev.sound_category || getSoundCategory(ev.sound_class)).replace(/"/g, '""')}"`;
    const cleanRoom = `"${ev.room.replace(/"/g, '""')}"`;
    lines.push(
      `${ev.id},${ev.timestamp},${cleanRoom},${cleanSound},${cleanCategory},${Math.round(ev.confidence * 100)},${ev.duration},${ev.source}`
    );
  }
  lines.push('');

  lines.push('--- INTERPRETED ACTIVITIES ---');
  lines.push('ID,StartTime,EndTime,Room,ActivityType,ConfidencePercent,Description');
  for (const act of activities) {
    const cleanType = `"${act.activity_type.replace(/"/g, '""')}"`;
    const cleanRoom = `"${act.room.replace(/"/g, '""')}"`;
    const cleanDesc = `"${act.description.replace(/"/g, '""')}"`;
    lines.push(
      `${act.id},${act.start_time},${act.end_time},${cleanRoom},${cleanType},${Math.round(act.confidence * 100)},${cleanDesc}`
    );
  }
  lines.push('');

  lines.push('--- CAREGIVER ALERTS ---');
  lines.push('ID,Timestamp,Severity,AlertType,Acknowledged,AcknowledgedAt,Resolved,ResolvedAt,Source,Description');
  for (const al of alerts) {
    const cleanType = `"${al.alert_type.replace(/"/g, '""')}"`;
    const cleanDesc = `"${al.description.replace(/"/g, '""')}"`;
    lines.push(
      `${al.id},${al.timestamp},${al.severity},${cleanType},${al.acknowledged ? 'YES' : 'NO'},${al.acknowledged_at || 'N/A'},${al.resolved ? 'YES' : 'NO'},${al.resolved_at || 'N/A'},${al.source},${cleanDesc}`
    );
  }

  return lines.join('\n');
}
