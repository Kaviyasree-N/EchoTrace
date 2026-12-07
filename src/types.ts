export interface AuthUser {
  id: number;
  name: string;
  email: string;
  created_at?: string;
}

export interface SoundEvent {
  id: number;
  user_id?: number | null;
  timestamp: string;
  room: string;
  sound_class: string;
  sound_category?: string;
  confidence: number;
  duration: number;
  source: 'microphone' | 'simulator' | 'upload';
  session_id?: string;
  client_session_id?: string | null;
  clientSessionId?: string;
}

export interface Activity {
  id: number;
  user_id?: number | null;
  activity_type: string;
  description: string;
  room: string;
  start_time: string;
  end_time: string;
  confidence: number;
  related_event_ids: string;
}

export interface Alert {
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

export interface AudioChunkResult {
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

export interface ImportantAudioFinding {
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

export interface AudioAnalysisRecord {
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
  chunks: AudioChunkResult[];
  important_events: ImportantAudioFinding[];
  created_at: string;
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

export type NotificationPermissionState = 'granted' | 'denied' | 'default' | 'unsupported';

export interface CaregiverNotificationConfig {
  notificationsEnabled: boolean;
  chimeEnabled: boolean;
  minSeverityForNotification: 'Critical' | 'High';
  minSeverityForChime: 'Critical' | 'High';
}

export interface StatsData {
  total: number;
  today: number;
  thisWeek: number;
  top_sounds: Array<{ sound_class: string; n: number }>;
  roomDistribution?: Array<{ room: string; count: number; percentage: number }>;
  categoryDistribution?: Array<{ category: string; count: number }>;
  timeOfDay?: {
    morning: number;
    afternoon: number;
    evening: number;
    night: number;
  };
  alertsSummary?: {
    total: number;
    unacknowledged: number;
    resolved?: number;
    critical: number;
    high: number;
    medium: number;
    low: number;
  };
  activitiesCount?: number;
}

export interface AiStatus {
  ready: boolean;
  model: string;
  status: 'ready' | 'loading' | 'connecting' | 'fallback' | 'failed' | 'offline';
  is_neural_network?: boolean;
  inference_engine?: string;
  classes_count?: number;
  details?: any;
}

export interface AppSettings {
  confidence_threshold: number;
  duplicate_cooldown_sec: number;
  continuous_grouping_window_sec: number;
  activity_window_min: number;
  alerts_critical_enabled: boolean;
  alerts_high_enabled: boolean;
  notifications_enabled: boolean;
  chime_enabled: boolean;
  chime_severity: 'Critical' | 'High';
}
