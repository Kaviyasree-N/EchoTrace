import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { ROOMS, SOUND_CATEGORIES, TARGET_CLASSES, getSoundCategory } from './config';
import type {
  SoundEvent,
  Activity,
  Alert,
  StatsData,
  AiStatus,
  NotificationPermissionState,
  AppSettings,
  AuthUser,
  PeriodReportSummary,
} from './types';
import AuthScreen from './components/AuthScreen';
import AudioAnalysisPage from './components/AudioAnalysisPage';
import SettingsModal from './components/SettingsModal';
import OverviewDashboard from './components/OverviewDashboard';
import { playAlertChime, unlockAudioContext } from './utils/alertChime';
import {
  getNotificationPermissionStatus,
  requestNotificationPermission,
  sendCaregiverNotification,
} from './utils/notificationService';

function getOrCreateClientSessionId(): string {
  const SESSION_KEY = 'echotrace_client_session_id';
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const stored = window.sessionStorage.getItem(SESSION_KEY);
      if (stored && typeof stored === 'string' && stored.trim().length > 0) {
        return stored.trim();
      }
      let newId: string;
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        newId = crypto.randomUUID();
      } else {
        newId = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
          const r = (Math.random() * 16) | 0;
          const v = c === 'x' ? r : (r & 0x3) | 0x8;
          return v.toString(16);
        });
      }
      window.sessionStorage.setItem(SESSION_KEY, newId);
      return newId;
    }
  } catch {
    // sessionStorage might be restricted
  }
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : 'session-' + Date.now().toString(36) + '-' + Math.random().toString(36).substring(2, 10);
}

export default function App() {
  // Authentication state held strictly in React memory (never persisted to localStorage/sessionStorage)
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);

  // Client session identification
  const [clientSessionId] = useState<string>(() => getOrCreateClientSessionId());

  // Navigation & room state
  const [room, setRoom] = useState<string>('Living Room');
  const [allRooms, setAllRooms] = useState<string[]>([...ROOMS]);
  const [roomManagerOpen, setRoomManagerOpen] = useState<boolean>(false);
  const [newRoomName, setNewRoomName] = useState<string>('');
  const [roomError, setRoomError] = useState<string | null>(null);
  const [isListening, setIsListening] = useState<boolean>(false);
  const [audioLevel, setAudioLevel] = useState<number>(0);
  const [micError, setMicError] = useState<string | null>(null);

  // AI Service & Model status
  const [aiStatus, setAiStatus] = useState<AiStatus>({
    ready: false,
    model: 'YAMNet',
    status: 'connecting',
  });

  // Data states from SQLite
  const [recentEvents, setRecentEvents] = useState<SoundEvent[]>([]);
  const [allEvents, setAllEvents] = useState<SoundEvent[]>([]);
  const [activities, setActivities] = useState<Activity[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const [unackAlertCount, setUnackAlertCount] = useState<number>(0);
  const [stats, setStats] = useState<StatsData>({
    total: 0,
    today: 0,
    thisWeek: 0,
    top_sounds: [],
    categoryDistribution: [],
    roomDistribution: [],
    timeOfDay: { morning: 0, afternoon: 0, evening: 0, night: 0 },
    alertsSummary: { total: 0, unacknowledged: 0, resolved: 0, critical: 0, high: 0, medium: 0, low: 0 },
    activitiesCount: 0,
  });
  const [sessionCounts, setSessionCounts] = useState<Record<string, number>>({});

  // Period report summary (Daily / Weekly)
  const [reportPeriod, setReportPeriod] = useState<'daily' | 'weekly'>('daily');
  const [periodReport, setPeriodReport] = useState<PeriodReportSummary | null>(null);

  // Search & Filter state
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchRoom, setSearchRoom] = useState<string>('All Rooms');
  const [searchSource, setSearchSource] = useState<string>('All');
  const [searchCategory, setSearchCategory] = useState<string>('All');
  const [searchSession, setSearchSession] = useState<string>('All');
  const [searchStartDate, setSearchStartDate] = useState<string>('');
  const [searchEndDate, setSearchEndDate] = useState<string>('');
  const [searchResults, setSearchResults] = useState<SoundEvent[]>([]);

  // Alerts filters
  const [onlyUnackAlerts, setOnlyUnackAlerts] = useState<boolean>(false);
  const [alertSeverityFilter, setAlertSeverityFilter] = useState<string>('All');
  const [alertStatusFilter, setAlertStatusFilter] = useState<string>('all');

  // Expanders & Modals
  const [simulatorOpen, setSimulatorOpen] = useState<boolean>(true);
  const [fullLogOpen, setFullLogOpen] = useState<boolean>(false);
  const [resetModalOpen, setResetModalOpen] = useState<boolean>(false);
  const [clearModalOpen, setClearModalOpen] = useState<boolean>(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<
    'overview' | 'alerts' | 'activities' | 'upload' | 'history' | 'analytics'
  >('overview');
  const [infoModalOpen, setInfoModalOpen] = useState<'privacy' | 'monitored' | null>(null);

  // Caregiver Alert Notification & Chime preferences (non-sensitive UI preferences)
  const [notificationsEnabled, setNotificationsEnabled] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    return localStorage.getItem('echotrace_notifications_enabled') !== 'false';
  });
  const [chimeEnabled, setChimeEnabled] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return localStorage.getItem('echotrace_chime_enabled') === 'true';
  });
  const [chimeSeverity, setChimeSeverity] = useState<'Critical' | 'High'>(() => {
    if (typeof window === 'undefined') return 'Critical';
    return (localStorage.getItem('echotrace_chime_severity') as 'Critical' | 'High') || 'Critical';
  });
  const [notificationPermission, setNotificationPermission] = useState<NotificationPermissionState>(
    getNotificationPermissionStatus()
  );
  const [notificationSettingsOpen, setNotificationSettingsOpen] = useState<boolean>(false);
  const [testNotificationFeedback, setTestNotificationFeedback] = useState<string | null>(null);

  const notifiedAlertIdsRef = useRef<Set<number>>(new Set());
  const isInitialAlertsLoadedRef = useRef<boolean>(false);

  // Web Audio refs for microphone capture via AudioWorklet
  const audioContextRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioWorkletNodeRef = useRef<AudioWorkletNode | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const isClassifyingRef = useRef<boolean>(false);
  const roomRef = useRef<string>(room);
  const authTokenRef = useRef<string | null>(authToken);

  useEffect(() => {
    roomRef.current = room;
  }, [room]);

  useEffect(() => {
    authTokenRef.current = authToken;
  }, [authToken]);

  const stopAudioCapture = useCallback(() => {
    setIsListening(false);
    setAudioLevel(0);

    if (audioWorkletNodeRef.current) {
      try {
        audioWorkletNodeRef.current.port.postMessage({ command: 'stop' });
        audioWorkletNodeRef.current.disconnect();
      } catch {
        // ignore disconnect errors
      }
      audioWorkletNodeRef.current = null;
    }

    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch {
        // ignore disconnect errors
      }
      sourceNodeRef.current = null;
    }

    if (mediaStreamRef.current) {
      try {
        mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      } catch {
        // ignore
      }
      mediaStreamRef.current = null;
    }

    if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
      audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
    }
  }, []);

  const handleLogout = useCallback(async () => {
    stopAudioCapture();
    const token = authTokenRef.current;
    setAuthToken(null);
    setCurrentUser(null);
    setRecentEvents([]);
    setAllEvents([]);
    setActivities([]);
    setAlerts([]);
    setUnackAlertCount(0);
    setSessionCounts({});
    setSearchResults([]);
    setPeriodReport(null);
    notifiedAlertIdsRef.current.clear();
    isInitialAlertsLoadedRef.current = false;
    if (token) {
      fetch('/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
  }, [stopAudioCapture]);

  // Authenticated fetch wrapper attaching Bearer token in memory
  const apiFetch = useCallback(
    async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
      const token = authTokenRef.current;
      const headers = new Headers(init.headers || {});
      if (token) {
        headers.set('Authorization', `Bearer ${token}`);
      }
      const res = await fetch(input, { ...init, headers });
      if (res.status === 401 && token) {
        handleLogout();
      }
      return res;
    },
    [handleLogout]
  );

  // ── Data Fetching Functions ───────────────────────────────────────────────

  const checkAiStatus = useCallback(async () => {
    if (!authTokenRef.current) return;
    try {
      const res = await apiFetch('/api/ai/status');
      if (res.ok) {
        const data = await res.json();
        setAiStatus(data);
      }
    } catch {
      setAiStatus({ ready: false, model: 'YAMNet', status: 'offline' });
    }
  }, [apiFetch]);

  const refreshStats = useCallback(async () => {
    if (!authTokenRef.current) return;
    try {
      const res = await apiFetch('/api/stats');
      if (res.ok) {
        const data = await res.json();
        setStats(data);
      }
    } catch {
      // ignore
    }
  }, [apiFetch]);

  const refreshPeriodReport = useCallback(
    async (period: 'daily' | 'weekly' = reportPeriod) => {
      if (!authTokenRef.current) return;
      try {
        const res = await apiFetch(`/api/reports/summary?period=${period}`);
        if (res.ok) {
          const data = await res.json();
          setPeriodReport(data);
        }
      } catch {
        // ignore
      }
    },
    [apiFetch, reportPeriod]
  );

  const refreshRooms = useCallback(async () => {
    if (!authTokenRef.current) return;
    try {
      const res = await apiFetch('/api/rooms');
      if (res.ok) {
        const roomsList: string[] = await res.json();
        if (Array.isArray(roomsList) && roomsList.length > 0) {
          setAllRooms(roomsList);
          setRoom((prev) => (roomsList.includes(prev) ? prev : roomsList[0]));
        }
      }
    } catch {
      // ignore
    }
  }, [apiFetch]);

  const refreshRecentEvents = useCallback(async () => {
    if (!authTokenRef.current) return;
    try {
      const res = await apiFetch('/api/events?limit=8');
      if (res.ok) {
        const data = await res.json();
        setRecentEvents(data);
      }
    } catch {
      // ignore
    }
  }, [apiFetch]);

  const refreshAllEvents = useCallback(async () => {
    if (!authTokenRef.current) return;
    try {
      const res = await apiFetch('/api/events?limit=100');
      if (res.ok) {
        const data = await res.json();
        setAllEvents(data);
      }
    } catch {
      // ignore
    }
  }, [apiFetch]);

  const refreshActivities = useCallback(async () => {
    if (!authTokenRef.current) return;
    try {
      const res = await apiFetch('/api/activities?limit=15');
      if (res.ok) {
        const data = await res.json();
        setActivities(data);
      }
    } catch {
      // ignore
    }
  }, [apiFetch]);

  const refreshSettings = useCallback(async () => {
    if (!authTokenRef.current) return;
    try {
      const res = await apiFetch('/api/settings');
      if (res.ok) {
        const data = await res.json();
        if (data.notifications_enabled !== undefined) {
          const val = data.notifications_enabled !== 'false';
          setNotificationsEnabled(val);
          localStorage.setItem('echotrace_notifications_enabled', String(val));
        }
        if (data.chime_enabled !== undefined) {
          const val = data.chime_enabled === 'true';
          setChimeEnabled(val);
          localStorage.setItem('echotrace_chime_enabled', String(val));
        }
        if (data.chime_severity !== undefined) {
          const val = (data.chime_severity as 'Critical' | 'High') || 'Critical';
          setChimeSeverity(val);
          localStorage.setItem('echotrace_chime_severity', val);
        }
      }
    } catch {
      // ignore
    }
  }, [apiFetch]);

  const notifyNewAlert = useCallback(
    (alert: Alert) => {
      if (!alert || alert.acknowledged === 1 || alert.resolved === 1) return;
      if (notifiedAlertIdsRef.current.has(alert.id)) return;

      notifiedAlertIdsRef.current.add(alert.id);

      const qualifiesForChime =
        alert.severity === 'Critical' || (chimeSeverity === 'High' && alert.severity === 'High');

      if (chimeEnabled && qualifiesForChime) {
        playAlertChime();
      }

      if (
        notificationsEnabled &&
        notificationPermission === 'granted' &&
        (alert.severity === 'Critical' || alert.severity === 'High')
      ) {
        sendCaregiverNotification(alert, (id) => {
          const el = document.getElementById(`alert-row-${id}`) || document.getElementById('alerts-section');
          if (el) {
            el.scrollIntoView({ behavior: 'smooth' });
          }
        });
      }
    },
    [chimeEnabled, chimeSeverity, notificationPermission, notificationsEnabled]
  );

  const refreshAlerts = useCallback(async () => {
    if (!authTokenRef.current) return;
    try {
      const params = new URLSearchParams();
      if (onlyUnackAlerts) params.set('onlyUnacknowledged', 'true');
      if (alertSeverityFilter !== 'All') params.set('severity', alertSeverityFilter);
      if (alertStatusFilter !== 'all') params.set('status', alertStatusFilter);

      const res = await apiFetch(`/api/alerts?${params.toString()}`);
      if (res.ok) {
        const data = await res.json();
        const incomingAlerts: Alert[] = data.alerts || [];
        setAlerts(incomingAlerts);
        setUnackAlertCount(data.unacknowledgedCount || 0);

        if (!isInitialAlertsLoadedRef.current) {
          incomingAlerts.forEach((a) => notifiedAlertIdsRef.current.add(a.id));
          isInitialAlertsLoadedRef.current = true;
        } else {
          incomingAlerts.forEach((a) => {
            if (a.acknowledged === 0 && a.resolved !== 1 && !notifiedAlertIdsRef.current.has(a.id)) {
              notifyNewAlert(a);
            }
          });
        }
      }
    } catch {
      // ignore
    }
  }, [apiFetch, onlyUnackAlerts, alertSeverityFilter, alertStatusFilter, notifyNewAlert]);

  // Initial load & refresh on auth or filter changes
  useEffect(() => {
    if (!authToken) return;
    checkAiStatus();
    refreshSettings();
    refreshStats();
    refreshRooms();
    refreshRecentEvents();
    refreshActivities();
    refreshAlerts();
    refreshPeriodReport(reportPeriod);
  }, [
    authToken,
    onlyUnackAlerts,
    alertSeverityFilter,
    alertStatusFilter,
    reportPeriod,
    checkAiStatus,
    refreshSettings,
    refreshStats,
    refreshRooms,
    refreshRecentEvents,
    refreshActivities,
    refreshAlerts,
    refreshPeriodReport,
  ]);

  useEffect(() => {
    if (!authToken) return;
    const timer = setInterval(checkAiStatus, 6000);
    return () => clearInterval(timer);
  }, [authToken, checkAiStatus]);

  useEffect(() => {
    if (!authToken || !isListening) return;
    const interval = setInterval(() => {
      refreshRecentEvents();
      refreshStats();
      refreshActivities();
      refreshAlerts();
      if (fullLogOpen) refreshAllEvents();
    }, 3000);
    return () => clearInterval(interval);
  }, [authToken, isListening, fullLogOpen, refreshRecentEvents, refreshStats, refreshActivities, refreshAlerts, refreshAllEvents]);

  // Search effect with debounce (supports category, room, source, date range, query)
  useEffect(() => {
    if (!authToken) return;
    const hasFilter =
      searchQuery.trim() ||
      searchRoom !== 'All Rooms' ||
      searchSource !== 'All' ||
      searchCategory !== 'All' ||
      searchSession !== 'All' ||
      searchStartDate ||
      searchEndDate;

    if (!hasFilter) {
      setSearchResults([]);
      return;
    }

    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams();
        if (searchQuery.trim()) params.set('q', searchQuery.trim());
        if (searchRoom !== 'All Rooms') params.set('room', searchRoom);
        if (searchSource !== 'All') params.set('source', searchSource);
        if (searchCategory !== 'All') params.set('category', searchCategory);
        if (searchSession !== 'All') params.set('session', searchSession);
        if (searchStartDate) params.set('startDate', `${searchStartDate}T00:00:00Z`);
        if (searchEndDate) params.set('endDate', `${searchEndDate}T23:59:59Z`);
        params.set('limit', '200');

        const res = await apiFetch(`/api/events?${params.toString()}`);
        if (res.ok) {
          const data = await res.json();
          setSearchResults(data);
        }
      } catch {
        // ignore
      }
    }, 250);

    return () => clearTimeout(timer);
  }, [authToken, searchQuery, searchRoom, searchSource, searchCategory, searchSession, searchStartDate, searchEndDate, apiFetch]);

  // ── Notification & Chime Handlers ─────────────────────────────────────────

  const handleRequestNotificationPermission = async () => {
    unlockAudioContext();
    const perm = await requestNotificationPermission();
    setNotificationPermission(perm);
    if (perm === 'granted') {
      setNotificationsEnabled(true);
      localStorage.setItem('echotrace_notifications_enabled', 'true');
      setTestNotificationFeedback('✓ Permission granted! Browser notifications are active.');
      setTimeout(() => setTestNotificationFeedback(null), 4000);
    } else if (perm === 'denied') {
      setTestNotificationFeedback('⚠ Notification permission was blocked in browser settings.');
      setTimeout(() => setTestNotificationFeedback(null), 6000);
    }
  };

  const handleToggleNotifications = () => {
    const next = !notificationsEnabled;
    setNotificationsEnabled(next);
    localStorage.setItem('echotrace_notifications_enabled', String(next));
    if (next && notificationPermission !== 'granted') {
      handleRequestNotificationPermission();
    }
  };

  const handleToggleChime = () => {
    unlockAudioContext();
    const next = !chimeEnabled;
    setChimeEnabled(next);
    localStorage.setItem('echotrace_chime_enabled', String(next));
    if (next) {
      playAlertChime();
    }
  };

  const handleTestChime = () => {
    unlockAudioContext();
    playAlertChime();
  };

  const handleTestNotification = () => {
    if (notificationPermission !== 'granted') {
      handleRequestNotificationPermission();
      return;
    }
    const sampleAlert: Alert = {
      id: Date.now(),
      event_id: null,
      alert_type: 'Smoke Detector Activated',
      severity: 'Critical',
      description: 'Caregiver notification test: verification of browser notifications and chime.',
      timestamp: new Date().toISOString(),
      acknowledged: 0,
      acknowledged_at: null,
      source: 'simulator',
      room,
    };
    sendCaregiverNotification(sampleAlert, () => {
      const el = document.getElementById('alerts-section');
      if (el) el.scrollIntoView({ behavior: 'smooth' });
    });
    if (chimeEnabled) {
      playAlertChime();
    }
    setTestNotificationFeedback('✓ Test notification dispatched to your desktop.');
    setTimeout(() => setTestNotificationFeedback(null), 4000);
  };

  // ── Real Microphone Web Audio Pipeline (AudioWorklet) ────────────────────

  const startAudioCapture = async () => {
    setMicError(null);
    unlockAudioContext();
    stopAudioCapture();

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Microphone access is not supported by your browser or environment.');
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: { ideal: 1 },
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });

      mediaStreamRef.current = stream;
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) {
        throw new Error('Web Audio API is not supported in this browser.');
      }

      const audioCtx = new AudioCtx();
      audioContextRef.current = audioCtx;

      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }

      if (!audioCtx.audioWorklet) {
        throw new Error('AudioWorklet is not supported in this browser context.');
      }

      await audioCtx.audioWorklet.addModule('/audio-recorder-worklet.js');

      const workletNode = new AudioWorkletNode(audioCtx, 'audio-recorder-worklet');
      audioWorkletNodeRef.current = workletNode;

      const source = audioCtx.createMediaStreamSource(stream);
      sourceNodeRef.current = source;
      source.connect(workletNode);

      const muteGain = audioCtx.createGain();
      muteGain.gain.value = 0;
      workletNode.connect(muteGain);
      muteGain.connect(audioCtx.destination);

      workletNode.port.onmessage = async (event: MessageEvent) => {
        const data = event.data;
        if (!data) return;

        if (data.type === 'volume') {
          setAudioLevel(data.level ?? 0);
        } else if (data.type === 'chunk') {
          const chunkToSend: number[] = data.samples;
          if (!chunkToSend || chunkToSend.length === 0) return;

          const rms = Math.sqrt(chunkToSend.reduce((acc, v) => acc + v * v, 0) / chunkToSend.length);
          if (rms > 0.012 && !isClassifyingRef.current) {
            isClassifyingRef.current = true;
            try {
              const res = await apiFetch('/api/ai/classify', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  samples: chunkToSend,
                  sample_rate: data.sampleRate || 16000,
                  room: roomRef.current,
                  source: 'microphone',
                  clientSessionId,
                  client_session_id: clientSessionId,
                  session_id: clientSessionId,
                }),
              });

              if (res.ok) {
                const result = await res.json();
                if (result.detected && result.eventResult?.event && result.eventResult.status !== 'suppressed') {
                  const ev = result.eventResult.event;
                  setRecentEvents((prev) => [ev, ...prev.filter((p) => p.id !== ev.id).slice(0, 7)]);
                  setSessionCounts((prev) => ({
                    ...prev,
                    [ev.sound_class]: (prev[ev.sound_class] || 0) + 1,
                  }));
                  if (result.eventResult?.alert) {
                    notifyNewAlert(result.eventResult.alert);
                  }
                  refreshStats();
                  refreshActivities();
                  refreshAlerts();
                }
              }
            } catch (err) {
              console.warn('AudioWorklet inference request failed:', err);
            } finally {
              isClassifyingRef.current = false;
            }
          }
        }
      };

      workletNode.port.postMessage({ command: 'start' });
      setIsListening(true);
    } catch (err: any) {
      console.warn('Microphone AudioWorklet error:', err);
      let errorDesc = err.message || 'Unknown error';
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        errorDesc =
          'Microphone permission was denied. Please allow microphone access in your browser site permissions to monitor live sound.';
      } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
        errorDesc = 'No microphone input device was detected on your computer.';
      } else if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
        errorDesc = 'Microphone is currently in use or blocked by another application or browser tab.';
      }
      setMicError(
        `Microphone unavailable: ${errorDesc} You can test detections anytime using the Sound Simulator or Audio Analysis page.`
      );
      stopAudioCapture();
    }
  };

  useEffect(() => {
    return () => {
      stopAudioCapture();
    };
  }, [stopAudioCapture]);

  // ── Actions ───────────────────────────────────────────────────────────────

  const triggerSimulatedSound = async (soundClass: string, confidence: number = 0.88) => {
    try {
      const payload = {
        sound_class: soundClass,
        confidence,
        room,
        duration: 1.5,
        source: 'simulator',
        timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
        clientSessionId,
        client_session_id: clientSessionId,
        session_id: clientSessionId,
      };

      const res = await apiFetch('/api/events', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (res.ok) {
        const result = await res.json();
        if (result.status !== 'suppressed' && result.event) {
          const ev = result.event;
          setRecentEvents((prev) => [ev, ...prev.filter((p) => p.id !== ev.id).slice(0, 7)]);
          setSessionCounts((prev) => ({
            ...prev,
            [ev.sound_class]: (prev[ev.sound_class] || 0) + 1,
          }));
          if (result.alert) {
            notifyNewAlert(result.alert);
          }
          refreshStats();
          refreshActivities();
          refreshAlerts();
          refreshRooms();
          refreshPeriodReport();
          if (fullLogOpen) refreshAllEvents();
        }
      }
    } catch (err) {
      console.error('Simulator trigger failed:', err);
    }
  };

  const handleAcknowledgeAlert = async (alertId: number) => {
    try {
      const res = await apiFetch(`/api/alerts/${alertId}/ack`, { method: 'POST' });
      if (res.ok) {
        refreshAlerts();
        refreshStats();
        refreshPeriodReport();
      }
    } catch (err) {
      console.error('Ack alert failed:', err);
    }
  };

  const handleResolveAlert = async (alertId: number) => {
    try {
      const res = await apiFetch(`/api/alerts/${alertId}/resolve`, { method: 'POST' });
      if (res.ok) {
        refreshAlerts();
        refreshStats();
        refreshPeriodReport();
      }
    } catch (err) {
      console.error('Resolve alert failed:', err);
    }
  };

  const handleAcknowledgeAllAlerts = async () => {
    try {
      const res = await apiFetch('/api/alerts/ack-all', { method: 'POST' });
      if (res.ok) {
        refreshAlerts();
        refreshStats();
      }
    } catch (err) {
      console.error('Ack all alerts failed:', err);
    }
  };

  const handleAddRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    setRoomError(null);
    const trimmed = newRoomName.trim();
    if (trimmed.length < 2) {
      setRoomError('Room name must be at least 2 characters.');
      return;
    }
    try {
      const res = await apiFetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ room_name: trimmed }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRoomError(data.error || 'Could not add room.');
        return;
      }
      if (Array.isArray(data.rooms)) {
        setAllRooms(data.rooms);
      } else {
        refreshRooms();
      }
      setRoom(data.room || trimmed);
      setNewRoomName('');
    } catch {
      setRoomError('Failed to save room.');
    }
  };

  const handleDeleteRoom = async (targetRoom: string) => {
    setRoomError(null);
    try {
      const res = await apiFetch(`/api/rooms/${encodeURIComponent(targetRoom)}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setRoomError(data.error || 'Could not remove room.');
        return;
      }
      if (Array.isArray(data.rooms) && data.rooms.length > 0) {
        setAllRooms(data.rooms);
        if (room === targetRoom) {
          setRoom(data.rooms[0]);
        }
      }
    } catch {
      setRoomError('Failed to remove room.');
    }
  };

  const handleExportCsv = async () => {
    try {
      const params = new URLSearchParams();
      if (searchStartDate) params.set('startDate', `${searchStartDate}T00:00:00Z`);
      if (searchEndDate) params.set('endDate', `${searchEndDate}T23:59:59Z`);
      if (searchCategory !== 'All') params.set('category', searchCategory);

      const res = await apiFetch(`/api/reports/csv?${params.toString()}`);
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `echotrace-report-${new Date().toISOString().split('T')[0]}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('CSV export failed:', err);
    }
  };

  const handleResetSampleData = async () => {
    try {
      const res = await apiFetch('/api/reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true }),
      });
      if (res.ok) {
        setResetModalOpen(false);
        refreshStats();
        refreshRecentEvents();
        refreshAllEvents();
        refreshActivities();
        refreshAlerts();
        refreshPeriodReport();
        setSessionCounts({});
      }
    } catch (err) {
      console.error('Reset failed:', err);
    }
  };

  const handleClearHistory = async () => {
    try {
      const res = await apiFetch('/api/events', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true }),
      });
      if (res.ok) {
        setClearModalOpen(false);
        refreshStats();
        refreshRecentEvents();
        refreshAllEvents();
        refreshActivities();
        refreshAlerts();
        refreshPeriodReport();
        setSessionCounts({});
      }
    } catch (err) {
      console.error('Clear failed:', err);
    }
  };

  const handleSettingsSaved = (newSettings: AppSettings) => {
    setNotificationsEnabled(newSettings.notifications_enabled);
    setChimeEnabled(newSettings.chime_enabled);
    setChimeSeverity(newSettings.chime_severity);
    refreshStats();
    refreshRecentEvents();
    refreshActivities();
    refreshAlerts();
    if (fullLogOpen) refreshAllEvents();
  };

  const formatTime = (ts: string) => {
    try {
      return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
      return ts;
    }
  };

  const formatDateTime = (ts: string) => {
    try {
      return new Date(ts).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
    } catch {
      return ts;
    }
  };

  const barChartData = useMemo(() => {
    if (Object.keys(sessionCounts).length > 0) {
      return Object.entries(sessionCounts)
        .map(([sound, count]) => ({ sound, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 8);
    }
    if (stats.top_sounds && stats.top_sounds.length > 0) {
      return stats.top_sounds.map((s) => ({ sound: s.sound_class, count: s.n }));
    }
    return [];
  }, [sessionCounts, stats.top_sounds]);

  const maxBarCount = useMemo(() => {
    if (barChartData.length === 0) return 1;
    return Math.max(...barChartData.map((d) => d.count), 1);
  }, [barChartData]);

  const topActiveAlert = useMemo(() => {
    return alerts.find(
      (a) => a.acknowledged === 0 && a.resolved !== 1 && (a.severity === 'Critical' || a.severity === 'High')
    );
  }, [alerts]);

  if (!authToken || !currentUser) {
    return (
      <AuthScreen
        onAuthenticated={(user, token) => {
          setCurrentUser(user);
          setAuthToken(token);
        }}
      />
    );
  }

  return (
    <div style={{ display: 'flex', minHeight: '100vh', backgroundColor: '#0d1117', color: '#e6edf3', fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif' }}>
      {/* ── SIDEBAR NAVIGATION ─────────────────────────────────────────────── */}
      <aside
        style={{
          width: '264px',
          minWidth: '264px',
          backgroundColor: '#161b22',
          borderRight: '1px solid #30363d',
          padding: '20px 16px',
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          gap: '14px',
          userSelect: 'none',
        }}
      >
        {/* Brand */}
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
            <span style={{ fontSize: '1.4rem' }}>🎧</span>
            <h2 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 700, color: '#ffffff', letterSpacing: '-0.02em' }}>
              EchoTrace
            </h2>
          </div>
          <div style={{ fontSize: '0.76rem', color: '#8b949e', lineHeight: 1.3 }}>
            Ambient Sound Memory · Caregiver Assistant
          </div>
        </div>

        {/* Signed-in Caregiver Card */}
        <div
          style={{
            backgroundColor: '#0d1117',
            border: '1px solid #30363d',
            borderRadius: '8px',
            padding: '10px 12px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '8px',
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: '0.82rem', fontWeight: 600, color: '#ffffff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {currentUser.name}
            </div>
            <div style={{ fontSize: '0.7rem', color: '#8b949e', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {currentUser.email}
            </div>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            style={{
              backgroundColor: '#21262d',
              color: '#f85149',
              border: '1px solid #30363d',
              borderRadius: '6px',
              padding: '4px 8px',
              fontSize: '0.7rem',
              fontWeight: 600,
              cursor: 'pointer',
              flexShrink: 0,
            }}
          >
            Logout
          </button>
        </div>

        {/* Room selector + Multi-room management */}
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
            <label style={{ fontSize: '0.74rem', color: '#8b949e', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              📍 Monitored Room
            </label>
            <button
              type="button"
              onClick={() => {
                setRoomManagerOpen((prev) => !prev);
                setRoomError(null);
              }}
              style={{
                background: 'transparent',
                border: 'none',
                color: '#58a6ff',
                fontSize: '0.72rem',
                fontWeight: 600,
                cursor: 'pointer',
                padding: 0,
              }}
            >
              {roomManagerOpen ? 'Done' : '+ Manage'}
            </button>
          </div>
          <select
            value={room}
            onChange={(e) => setRoom(e.target.value)}
            style={{
              width: '100%',
              backgroundColor: '#21262d',
              color: '#e6edf3',
              border: '1px solid #30363d',
              borderRadius: '6px',
              padding: '8px 10px',
              fontSize: '0.85rem',
              fontWeight: 500,
              outline: 'none',
              cursor: 'pointer',
            }}
          >
            {allRooms.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>

          {roomManagerOpen && (
            <div style={{ marginTop: '8px', backgroundColor: '#0d1117', border: '1px solid #30363d', borderRadius: '6px', padding: '8px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <form onSubmit={handleAddRoom} style={{ display: 'flex', gap: '6px' }}>
                <input
                  type="text"
                  placeholder="New room name…"
                  value={newRoomName}
                  onChange={(e) => setNewRoomName(e.target.value)}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    backgroundColor: '#161b22',
                    border: '1px solid #30363d',
                    borderRadius: '4px',
                    padding: '5px 7px',
                    color: '#e6edf3',
                    fontSize: '0.76rem',
                  }}
                />
                <button
                  type="submit"
                  style={{
                    backgroundColor: '#238636',
                    color: '#ffffff',
                    border: 'none',
                    borderRadius: '4px',
                    padding: '5px 8px',
                    fontSize: '0.74rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Add
                </button>
              </form>
              {roomError && <div style={{ fontSize: '0.7rem', color: '#f85149' }}>{roomError}</div>}
              <div style={{ maxHeight: '110px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                {allRooms.map((r) => (
                  <div key={r} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.74rem', color: '#c9d1d9' }}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r}</span>
                    {allRooms.length > 1 && (
                      <button
                        type="button"
                        onClick={() => handleDeleteRoom(r)}
                        title={`Remove ${r}`}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: '#8b949e',
                          cursor: 'pointer',
                          fontSize: '0.72rem',
                          padding: '0 4px',
                        }}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Navigation Tabs Menu */}
        <div>
          <div style={{ fontSize: '0.74rem', color: '#8b949e', marginBottom: '6px', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Navigation
          </div>
          <nav style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
            {[
              { id: 'overview', label: 'Live Overview', icon: '🔴', count: null },
              { id: 'alerts', label: 'Caregiver Alerts', icon: '🚨', count: unackAlertCount > 0 ? unackAlertCount : null, alert: unackAlertCount > 0 },
              { id: 'upload', label: 'Audio Upload & Analysis', icon: '🎵', count: null },
              { id: 'activities', label: 'Daily Routines', icon: '🧠', count: activities.length },
              { id: 'history', label: 'Search & Timeline', icon: '🔍', count: null },
              { id: 'analytics', label: 'Insights & Reports', icon: '📊', count: null },
            ].map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setActiveTab(item.id as typeof activeTab)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    width: '100%',
                    padding: '8px 10px',
                    borderRadius: '6px',
                    border: active ? '1px solid #1f6feb' : '1px solid transparent',
                    backgroundColor: active ? 'rgba(31, 111, 235, 0.15)' : 'transparent',
                    color: active ? '#58a6ff' : '#c9d1d9',
                    fontSize: '0.82rem',
                    fontWeight: active ? 600 : 500,
                    cursor: 'pointer',
                    textAlign: 'left',
                    transition: 'all 0.15s ease',
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span>{item.icon}</span>
                    <span>{item.label}</span>
                  </span>
                  {item.count !== null && (
                    <span
                      style={{
                        fontSize: '0.7rem',
                        fontWeight: 700,
                        padding: '1px 6px',
                        borderRadius: '999px',
                        backgroundColor: item.alert ? '#da3633' : '#21262d',
                        color: item.alert ? '#ffffff' : '#8b949e',
                      }}
                    >
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* System & Session Status */}
        <div style={{ backgroundColor: '#0d1117', border: '1px solid #30363d', borderRadius: '8px', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.74rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ color: '#8b949e' }}>AI Model:</span>
            <span
              style={{
                color: aiStatus.ready && aiStatus.is_neural_network ? '#3fb950' : '#e3b341',
                fontWeight: 600,
              }}
            >
              {aiStatus.ready && aiStatus.is_neural_network ? '✓ YAMNet Ready' : '✓ Acoustic + VAD Ready'}
            </span>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ color: '#8b949e' }}>Session:</span>
            <span
              title={`Active Tab Session: ${clientSessionId}`}
              style={{
                fontFamily: 'monospace',
                color: '#58a6ff',
                backgroundColor: '#161b22',
                padding: '1px 5px',
                borderRadius: '4px',
                border: '1px solid #30363d',
              }}
            >
              {clientSessionId.slice(0, 8)}…
            </span>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ color: '#8b949e' }}>Microphone:</span>
            <span style={{ color: isListening ? '#3fb950' : '#8b949e', fontWeight: 600 }}>
              {isListening ? `● Live (${audioLevel}%)` : '○ Standby'}
            </span>
          </div>
        </div>

        {/* Bottom Navigation & Tools */}
        <div style={{ marginTop: 'auto', display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <button
            onClick={() => setSettingsModalOpen(true)}
            style={{
              width: '100%',
              backgroundColor: '#21262d',
              color: '#e6edf3',
              border: '1px solid #30363d',
              borderRadius: '6px',
              padding: '7px 10px',
              fontSize: '0.78rem',
              fontWeight: 600,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '6px',
            }}
          >
            ⚙️ Settings & Thresholds
          </button>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
            <button
              onClick={() => setInfoModalOpen('privacy')}
              style={{
                backgroundColor: '#161b22',
                color: '#8b949e',
                border: '1px solid #30363d',
                borderRadius: '6px',
                padding: '5px 6px',
                fontSize: '0.72rem',
                cursor: 'pointer',
                textAlign: 'center',
              }}
            >
              🔒 Privacy
            </button>
            <button
              onClick={() => setInfoModalOpen('monitored')}
              style={{
                backgroundColor: '#161b22',
                color: '#8b949e',
                border: '1px solid #30363d',
                borderRadius: '6px',
                padding: '5px 6px',
                fontSize: '0.72rem',
                cursor: 'pointer',
                textAlign: 'center',
              }}
            >
              📋 Classes ({TARGET_CLASSES.length})
            </button>
          </div>

          <button
            type="button"
            onClick={handleExportCsv}
            style={{
              width: '100%',
              backgroundColor: '#161b22',
              color: '#58a6ff',
              border: '1px solid #30363d',
              borderRadius: '6px',
              padding: '6px 10px',
              fontSize: '0.74rem',
              fontWeight: 500,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '6px',
              boxSizing: 'border-box',
            }}
          >
            📥 Export CSV Report
          </button>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
            <button
              onClick={() => setResetModalOpen(true)}
              style={{
                backgroundColor: '#161b22',
                color: '#8b949e',
                border: '1px solid #30363d',
                borderRadius: '6px',
                padding: '5px 4px',
                fontSize: '0.7rem',
                cursor: 'pointer',
                textAlign: 'center',
              }}
            >
              🔄 Load Demo Data
            </button>
            <button
              onClick={() => setClearModalOpen(true)}
              style={{
                backgroundColor: '#161b22',
                color: '#f85149',
                border: '1px solid #30363d',
                borderRadius: '6px',
                padding: '5px 4px',
                fontSize: '0.7rem',
                cursor: 'pointer',
                textAlign: 'center',
              }}
            >
              🗑️ Clear History
            </button>
          </div>
        </div>
      </aside>

      {/* ── MAIN CONTENT AREA ──────────────────────────────────────────────── */}
      <main style={{ flex: 1, padding: '24px 32px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '20px' }}>
        {/* Top Active Urgent Alert Banner */}
        {topActiveAlert && (
          <div
            style={{
              backgroundColor: 'rgba(218, 54, 51, 0.15)',
              border: '1px solid #f85149',
              borderRadius: '8px',
              padding: '12px 18px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              boxShadow: '0 4px 16px rgba(248,81,73,0.18)',
              flexWrap: 'wrap',
              gap: '12px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <span style={{ fontSize: '1.4rem' }}>🚨</span>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <strong style={{ color: '#ffffff', fontSize: '0.95rem' }}>
                    {topActiveAlert.alert_type} ({topActiveAlert.severity} Alert)
                  </strong>
                  <span
                    style={{
                      fontSize: '0.68rem',
                      padding: '1px 6px',
                      borderRadius: '4px',
                      backgroundColor: topActiveAlert.source === 'microphone' ? '#0d4429' : '#271d0a',
                      color: topActiveAlert.source === 'microphone' ? '#3fb950' : '#e3b341',
                      border: '1px solid currentColor',
                    }}
                  >
                    {topActiveAlert.source === 'microphone'
                      ? '🎙️ Real Mic'
                      : topActiveAlert.source === 'upload'
                      ? '🎵 Uploaded Audio'
                      : '⚡ Simulated'}
                  </span>
                </div>
                <div style={{ color: '#ffb3ba', fontSize: '0.8rem', marginTop: '2px' }}>
                  {topActiveAlert.description} &nbsp;·&nbsp; {topActiveAlert.room ? `📍 ${topActiveAlert.room}` : ''} &nbsp;·&nbsp; {formatDateTime(topActiveAlert.timestamp)}
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
              <button
                onClick={() => setActiveTab('alerts')}
                style={{
                  backgroundColor: '#21262d',
                  color: '#e6edf3',
                  border: '1px solid #30363d',
                  borderRadius: '6px',
                  padding: '6px 12px',
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                View Details
              </button>
              <button
                onClick={() => handleAcknowledgeAlert(topActiveAlert.id)}
                style={{
                  backgroundColor: '#f85149',
                  color: '#ffffff',
                  border: 'none',
                  borderRadius: '6px',
                  padding: '6px 14px',
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                ✓ Acknowledge
              </button>
              <button
                onClick={() => handleResolveAlert(topActiveAlert.id)}
                style={{
                  backgroundColor: '#238636',
                  color: '#ffffff',
                  border: 'none',
                  borderRadius: '6px',
                  padding: '6px 14px',
                  fontSize: '0.8rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Resolve
              </button>
            </div>
          </div>
        )}

        {/* View Header */}
        <header
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '16px',
            paddingBottom: '16px',
            borderBottom: '1px solid #21262d',
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '4px', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '0.82rem', fontWeight: 700, color: '#58a6ff', letterSpacing: '0.01em' }}>
                🎧 EchoTrace
              </span>
              <span aria-hidden="true" style={{ color: '#30363d' }}>/</span>
              <h1 style={{ margin: 0, fontSize: '1.45rem', fontWeight: 700, color: '#ffffff', letterSpacing: '-0.01em' }}>
                {activeTab === 'overview' && 'Ambient Sound Monitor'}
                {activeTab === 'alerts' && 'Caregiver Alerts & Urgent Sounds'}
                {activeTab === 'upload' && 'Audio Upload & Chunk Analysis'}
                {activeTab === 'activities' && 'Interpreted Daily Routines'}
                {activeTab === 'history' && 'Sound Timeline & Search'}
                {activeTab === 'analytics' && 'Activity Insights & Reports'}
              </h1>
            </div>
            <div style={{ fontSize: '0.84rem', color: '#8b949e' }}>
              {activeTab === 'overview' && `Real-time ambient sound classification and caregiver monitoring for ${room}`}
              {activeTab === 'alerts' && 'Filter, acknowledge, and resolve urgent caregiver sound alerts'}
              {activeTab === 'upload' && 'Upload recordings (WAV, MP3, OGG, M4A, FLAC, WebM) for chunked YAMNet analysis & storage'}
              {activeTab === 'activities' && 'Composite routines synthesized from sequences of domestic sounds'}
              {activeTab === 'history' && 'Search and filter your private sound memory database by category, room, source, and date'}
              {activeTab === 'analytics' && 'Daily & weekly sound summaries, time-of-day trends, and room distribution'}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexShrink: 0 }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                padding: '6px 12px',
                borderRadius: '6px',
                fontSize: '0.8rem',
                fontWeight: 600,
                fontVariantNumeric: 'tabular-nums',
                backgroundColor: isListening ? 'rgba(63, 185, 80, 0.12)' : '#161b22',
                color: isListening ? '#3fb950' : '#8b949e',
                border: isListening ? '1px solid #238636' : '1px solid #30363d',
                whiteSpace: 'nowrap',
              }}
            >
              {isListening ? `● Live Monitoring (${audioLevel}%)` : '○ Monitoring Standby'}
            </span>

            <button
              type="button"
              onClick={() => setSettingsModalOpen(true)}
              style={{
                backgroundColor: '#21262d',
                color: '#e6edf3',
                border: '1px solid #30363d',
                borderRadius: '6px',
                padding: '7px 14px',
                fontSize: '0.82rem',
                fontWeight: 600,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                whiteSpace: 'nowrap',
              }}
            >
              ⚙️ Settings
            </button>
          </div>
        </header>

        {/* ── TAB 1: LIVE OVERVIEW (MAIN DASHBOARD) ─────────────────────────── */}
        {activeTab === 'overview' && (
          <OverviewDashboard
            room={room}
            rooms={allRooms}
            onRoomChange={setRoom}
            isListening={isListening}
            audioLevel={audioLevel}
            micError={micError}
            aiStatus={aiStatus}
            onStartListening={startAudioCapture}
            onStopListening={stopAudioCapture}
            stats={stats}
            unackAlertCount={unackAlertCount}
            alerts={alerts}
            recentEvents={recentEvents}
            activities={activities}
            barChartData={barChartData}
            maxBarCount={maxBarCount}
            simulatorOpen={simulatorOpen}
            onToggleSimulator={() => setSimulatorOpen((prev) => !prev)}
            onTriggerSimulatedSound={triggerSimulatedSound}
            onAcknowledgeAlert={handleAcknowledgeAlert}
            onResolveAlert={handleResolveAlert}
            onAcknowledgeAllAlerts={handleAcknowledgeAllAlerts}
            onTestChime={handleTestChime}
            onNavigateTab={setActiveTab}
            formatTime={formatTime}
            formatDateTime={formatDateTime}
          />
        )}

        {/* ── TAB 2: CAREGIVER ALERTS ──────────────────────────────────────── */}
        {activeTab === 'alerts' && (
          <div id="alerts-section" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '1rem', fontWeight: 600, color: '#e6edf3' }}>
                  Alert History ({alerts.length})
                </span>
                {unackAlertCount > 0 && (
                  <span
                    style={{
                      fontSize: '0.72rem',
                      backgroundColor: '#da3633',
                      color: '#ffffff',
                      borderRadius: '999px',
                      padding: '2px 8px',
                      fontWeight: 700,
                    }}
                  >
                    {unackAlertCount} Pending
                  </span>
                )}
              </div>

              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                <select
                  aria-label="Severity filter"
                  value={alertSeverityFilter}
                  onChange={(e) => setAlertSeverityFilter(e.target.value)}
                  style={{
                    backgroundColor: '#21262d',
                    color: '#e6edf3',
                    border: '1px solid #30363d',
                    borderRadius: '6px',
                    padding: '6px 10px',
                    fontSize: '0.78rem',
                    cursor: 'pointer',
                  }}
                >
                  <option value="All">All Severities</option>
                  <option value="Critical">Critical</option>
                  <option value="High">High</option>
                  <option value="Medium">Medium</option>
                  <option value="Low">Low</option>
                </select>

                <select
                  aria-label="Alert status filter"
                  value={alertStatusFilter}
                  onChange={(e) => setAlertStatusFilter(e.target.value)}
                  style={{
                    backgroundColor: '#21262d',
                    color: '#e6edf3',
                    border: '1px solid #30363d',
                    borderRadius: '6px',
                    padding: '6px 10px',
                    fontSize: '0.78rem',
                    cursor: 'pointer',
                  }}
                >
                  <option value="all">All Statuses</option>
                  <option value="pending">Pending</option>
                  <option value="acknowledged">Acknowledged</option>
                  <option value="resolved">Resolved</option>
                </select>

                <button
                  onClick={() => setNotificationSettingsOpen(!notificationSettingsOpen)}
                  style={{
                    backgroundColor: '#21262d',
                    color: '#e6edf3',
                    border: '1px solid #30363d',
                    borderRadius: '6px',
                    padding: '6px 12px',
                    fontSize: '0.78rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  🔔 {notificationSettingsOpen ? 'Hide Notification Config' : 'Configure Chime & Notifications'}
                </button>

                {unackAlertCount > 0 && (
                  <button
                    onClick={handleAcknowledgeAllAlerts}
                    style={{
                      backgroundColor: '#238636',
                      color: '#ffffff',
                      border: '1px solid #2ea043',
                      borderRadius: '6px',
                      padding: '6px 12px',
                      fontSize: '0.78rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    ✓ Acknowledge All ({unackAlertCount})
                  </button>
                )}

                <button
                  onClick={() => setOnlyUnackAlerts(!onlyUnackAlerts)}
                  style={{
                    backgroundColor: onlyUnackAlerts ? '#1f6feb' : '#21262d',
                    color: onlyUnackAlerts ? '#ffffff' : '#8b949e',
                    border: '1px solid #30363d',
                    borderRadius: '6px',
                    padding: '6px 12px',
                    fontSize: '0.78rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {onlyUnackAlerts ? 'Showing Pending Only' : 'Show All'}
                </button>
              </div>
            </div>

            {notificationSettingsOpen && (
              <div
                style={{
                  backgroundColor: '#161b22',
                  border: '1px solid #30363d',
                  borderRadius: '8px',
                  padding: '16px 20px',
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  gap: '20px',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontWeight: 600, color: '#e6edf3', fontSize: '0.85rem' }}>
                      🖥️ Desktop Browser Notifications
                    </span>
                    <span
                      style={{
                        fontSize: '0.7rem',
                        padding: '2px 6px',
                        borderRadius: '4px',
                        backgroundColor: notificationPermission === 'granted' ? '#0d4429' : '#21262d',
                        color: notificationPermission === 'granted' ? '#3fb950' : '#8b949e',
                        border: '1px solid #30363d',
                        fontWeight: 600,
                      }}
                    >
                      {notificationPermission === 'granted' ? '✓ Permission Granted' : '○ Permission Needed'}
                    </span>
                  </div>
                  <div style={{ fontSize: '0.76rem', color: '#8b949e', lineHeight: 1.4 }}>
                    Dispatches OS-level notifications for critical sounds even when tab is backgrounded.
                  </div>
                  <div style={{ display: 'flex', gap: '8px', marginTop: '4px' }}>
                    <button
                      onClick={handleToggleNotifications}
                      style={{
                        backgroundColor: notificationsEnabled ? '#238636' : '#21262d',
                        color: notificationsEnabled ? '#ffffff' : '#8b949e',
                        border: '1px solid #30363d',
                        borderRadius: '6px',
                        padding: '6px 10px',
                        fontSize: '0.74rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      {notificationsEnabled ? '🔔 Notifications: On' : '🔕 Notifications: Muted'}
                    </button>
                    {notificationPermission !== 'granted' && (
                      <button
                        onClick={handleRequestNotificationPermission}
                        style={{
                          backgroundColor: '#1f6feb',
                          color: '#ffffff',
                          border: 'none',
                          borderRadius: '6px',
                          padding: '6px 10px',
                          fontSize: '0.74rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        Grant Permission
                      </button>
                    )}
                    <button
                      onClick={handleTestNotification}
                      style={{
                        backgroundColor: '#21262d',
                        color: '#58a6ff',
                        border: '1px solid #30363d',
                        borderRadius: '6px',
                        padding: '6px 10px',
                        fontSize: '0.74rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      Test Alert
                    </button>
                  </div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontWeight: 600, color: '#e6edf3', fontSize: '0.85rem' }}>
                      🔔 Audible Caregiver Chime
                    </span>
                    <span
                      style={{
                        fontSize: '0.7rem',
                        padding: '2px 6px',
                        borderRadius: '4px',
                        backgroundColor: chimeEnabled ? '#0d4429' : '#21262d',
                        color: chimeEnabled ? '#3fb950' : '#8b949e',
                        border: '1px solid #30363d',
                        fontWeight: 600,
                      }}
                    >
                      {chimeEnabled ? '🔊 Sound Active' : '🔇 Muted'}
                    </span>
                  </div>
                  <div style={{ fontSize: '0.76rem', color: '#8b949e', lineHeight: 1.4 }}>
                    Plays a gentle 2-tone melodic chime via Web Audio API. Never sounds for ordinary ambient noises.
                  </div>
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginTop: '4px' }}>
                    <button
                      onClick={handleToggleChime}
                      style={{
                        backgroundColor: chimeEnabled ? '#238636' : '#21262d',
                        color: chimeEnabled ? '#ffffff' : '#8b949e',
                        border: '1px solid #30363d',
                        borderRadius: '6px',
                        padding: '6px 10px',
                        fontSize: '0.74rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      {chimeEnabled ? '🔊 Chime: On' : '🔇 Chime: Muted'}
                    </button>
                    <button
                      onClick={handleTestChime}
                      style={{
                        backgroundColor: '#21262d',
                        color: '#58a6ff',
                        border: '1px solid #30363d',
                        borderRadius: '6px',
                        padding: '6px 10px',
                        fontSize: '0.74rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      ▶ Preview
                    </button>
                    <select
                      value={chimeSeverity}
                      onChange={(e) => {
                        const val = e.target.value as 'Critical' | 'High';
                        setChimeSeverity(val);
                        localStorage.setItem('echotrace_chime_severity', val);
                      }}
                      style={{
                        backgroundColor: '#21262d',
                        color: '#c9d1d9',
                        border: '1px solid #30363d',
                        borderRadius: '6px',
                        padding: '5px 8px',
                        fontSize: '0.74rem',
                      }}
                    >
                      <option value="Critical">Critical Only</option>
                      <option value="High">Critical &amp; High</option>
                    </select>
                  </div>
                </div>
              </div>
            )}

            {testNotificationFeedback && (
              <div
                style={{
                  padding: '8px 12px',
                  backgroundColor: testNotificationFeedback.startsWith('✓') ? '#0d4429' : '#271d0a',
                  border: `1px solid ${testNotificationFeedback.startsWith('✓') ? '#238636' : '#9e6a03'}`,
                  borderRadius: '6px',
                  fontSize: '0.76rem',
                  color: testNotificationFeedback.startsWith('✓') ? '#3fb950' : '#e3b341',
                }}
              >
                {testNotificationFeedback}
              </div>
            )}

            {alerts.length > 0 ? (
              <div style={{ backgroundColor: '#161b22', border: '1px solid #30363d', borderRadius: '8px', overflow: 'hidden' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.8rem' }}>
                  <thead>
                    <tr style={{ backgroundColor: '#21262d', color: '#8b949e', borderBottom: '1px solid #30363d' }}>
                      <th style={{ padding: '8px 12px' }}>Severity</th>
                      <th style={{ padding: '8px 12px' }}>Alert Type</th>
                      <th style={{ padding: '8px 12px' }}>Room</th>
                      <th style={{ padding: '8px 12px' }}>Timestamp</th>
                      <th style={{ padding: '8px 12px' }}>Source</th>
                      <th style={{ padding: '8px 12px' }}>Status</th>
                      <th style={{ padding: '8px 12px', textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {alerts.map((al) => {
                      const severityColor =
                        al.severity === 'Critical'
                          ? '#f85149'
                          : al.severity === 'High'
                          ? '#e3b341'
                          : al.severity === 'Medium'
                          ? '#58a6ff'
                          : '#8b949e';
                      const isResolved = al.resolved === 1;

                      return (
                        <tr
                          key={al.id}
                          id={`alert-row-${al.id}`}
                          style={{
                            borderBottom: '1px solid #21262d',
                            backgroundColor: !al.acknowledged && !isResolved ? 'rgba(248, 81, 73, 0.05)' : 'transparent',
                          }}
                        >
                          <td style={{ padding: '8px 12px' }}>
                            <span
                              style={{
                                color: severityColor,
                                fontWeight: 700,
                                fontSize: '0.72rem',
                                border: `1px solid ${severityColor}`,
                                padding: '2px 6px',
                                borderRadius: '4px',
                              }}
                            >
                              {al.severity}
                            </span>
                          </td>
                          <td style={{ padding: '8px 12px', color: '#ffffff', fontWeight: 500 }}>
                            <div>{al.alert_type}</div>
                            <div style={{ fontSize: '0.72rem', color: '#8b949e', marginTop: '2px' }}>
                              {al.description}
                            </div>
                          </td>
                          <td style={{ padding: '8px 12px', color: '#c9d1d9' }}>
                            {al.room ? `📍 ${al.room}` : '—'}
                          </td>
                          <td style={{ padding: '8px 12px', color: '#8b949e' }}>{formatDateTime(al.timestamp)}</td>
                          <td style={{ padding: '8px 12px' }}>
                            <span
                              style={{
                                fontSize: '0.7rem',
                                padding: '2px 6px',
                                borderRadius: '4px',
                                backgroundColor: al.source === 'microphone' ? '#0d4429' : '#21262d',
                                color: al.source === 'microphone' ? '#3fb950' : al.source === 'upload' ? '#58a6ff' : '#e3b341',
                                border: '1px solid #30363d',
                              }}
                            >
                              {al.source === 'microphone' ? '🎙️ Mic' : al.source === 'upload' ? '🎵 Upload' : '⚡ Sim'}
                            </span>
                          </td>
                          <td style={{ padding: '8px 12px' }}>
                            {isResolved ? (
                              <span style={{ color: '#3fb950', fontSize: '0.75rem', fontWeight: 600 }}>✓ Resolved</span>
                            ) : al.acknowledged ? (
                              <span style={{ color: '#58a6ff', fontSize: '0.75rem', fontWeight: 500 }}>✓ Acknowledged</span>
                            ) : (
                              <span style={{ color: '#f85149', fontWeight: 600, fontSize: '0.75rem' }}>● Pending</span>
                            )}
                          </td>
                          <td style={{ padding: '8px 12px', textAlign: 'right' }}>
                            <div style={{ display: 'inline-flex', gap: '6px' }}>
                              {!al.acknowledged && !isResolved && (
                                <button
                                  onClick={() => handleAcknowledgeAlert(al.id)}
                                  style={{
                                    backgroundColor: '#21262d',
                                    color: '#58a6ff',
                                    border: '1px solid #30363d',
                                    borderRadius: '4px',
                                    padding: '4px 8px',
                                    fontSize: '0.72rem',
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                  }}
                                >
                                  Acknowledge
                                </button>
                              )}
                              {!isResolved && (
                                <button
                                  onClick={() => handleResolveAlert(al.id)}
                                  style={{
                                    backgroundColor: 'rgba(63, 185, 80, 0.14)',
                                    color: '#3fb950',
                                    border: '1px solid rgba(63, 185, 80, 0.4)',
                                    borderRadius: '4px',
                                    padding: '4px 8px',
                                    fontSize: '0.72rem',
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                  }}
                                >
                                  Resolve
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div style={{ padding: '24px', backgroundColor: '#161b22', borderRadius: '8px', color: '#8b949e', textAlign: 'center', fontSize: '0.85rem' }}>
                ✓ No caregiver alerts match the current filters.
              </div>
            )}
          </div>
        )}

        {/* ── TAB 3: AUDIO UPLOAD & CHUNK ANALYSIS ─────────────────────────── */}
        {activeTab === 'upload' && (
          <AudioAnalysisPage
            rooms={allRooms}
            defaultRoom={room}
            apiFetch={apiFetch}
            onAnalysisCompleted={() => {
              refreshStats();
              refreshRecentEvents();
              refreshActivities();
              refreshAlerts();
              refreshPeriodReport();
            }}
            formatDateTime={formatDateTime}
          />
        )}

        {/* ── TAB 4: DAILY ACTIVITIES ──────────────────────────────────────── */}
        {activeTab === 'activities' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div>
              <h3 style={{ fontSize: '0.98rem', fontWeight: 600, color: '#e6edf3', margin: 0 }}>
                🧠 Interpreted Daily Routines ({activities.length})
              </h3>
              <div style={{ fontSize: '0.78rem', color: '#8b949e', marginTop: '2px' }}>
                EchoTrace groups sequences of related domestic sounds into daily habits (meal prep, hygiene, transitions).
              </div>
            </div>

            {activities.length > 0 ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: '12px' }}>
                {activities.map((act) => {
                  const eventCount = JSON.parse(act.related_event_ids || '[]').length;
                  return (
                    <div
                      key={act.id}
                      style={{
                        backgroundColor: '#161b22',
                        border: '1px solid #30363d',
                        borderRadius: '8px',
                        padding: '14px 16px',
                        borderLeft: '3px solid #3fb950',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                        <strong style={{ color: '#ffffff', fontSize: '0.92rem' }}>{act.activity_type}</strong>
                        <span
                          style={{
                            fontSize: '0.7rem',
                            backgroundColor: '#21262d',
                            color: '#58a6ff',
                            padding: '2px 8px',
                            borderRadius: '4px',
                          }}
                        >
                          📍 {act.room}
                        </span>
                      </div>
                      <div style={{ fontSize: '0.8rem', color: '#c9d1d9', lineHeight: 1.4, marginBottom: '8px' }}>
                        {act.description}
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.74rem', color: '#8b949e' }}>
                        <span>🕐 {formatTime(act.start_time)} – {formatTime(act.end_time)}</span>
                        <span>{eventCount} supporting sound(s)</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div style={{ padding: '24px', backgroundColor: '#161b22', borderRadius: '8px', color: '#8b949e', textAlign: 'center', fontSize: '0.85rem' }}>
                No daily activities interpreted yet. As multiple sounds occur in a room, routine patterns will form here.
              </div>
            )}
          </div>
        )}

        {/* ── TAB 5: HISTORY & SEARCH ──────────────────────────────────────── */}
        {activeTab === 'history' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
              <input
                type="text"
                placeholder="Search sounds (e.g., door, keys, speech, water)…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{
                  flex: 1,
                  minWidth: '180px',
                  backgroundColor: '#21262d',
                  border: '1px solid #30363d',
                  color: '#e6edf3',
                  borderRadius: '6px',
                  padding: '8px 12px',
                  fontSize: '0.84rem',
                  outline: 'none',
                }}
              />
              <select
                aria-label="Filter by sound category"
                value={searchCategory}
                onChange={(e) => setSearchCategory(e.target.value)}
                style={{
                  backgroundColor: '#21262d',
                  color: '#e6edf3',
                  border: '1px solid #30363d',
                  borderRadius: '6px',
                  padding: '8px 10px',
                  fontSize: '0.84rem',
                  cursor: 'pointer',
                }}
              >
                <option value="All">All Categories</option>
                {SOUND_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
              <select
                value={searchRoom}
                onChange={(e) => setSearchRoom(e.target.value)}
                style={{
                  backgroundColor: '#21262d',
                  color: '#e6edf3',
                  border: '1px solid #30363d',
                  borderRadius: '6px',
                  padding: '8px 10px',
                  fontSize: '0.84rem',
                  cursor: 'pointer',
                }}
              >
                <option value="All Rooms">All Rooms</option>
                {allRooms.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              <select
                value={searchSource}
                onChange={(e) => setSearchSource(e.target.value)}
                style={{
                  backgroundColor: '#21262d',
                  color: '#e6edf3',
                  border: '1px solid #30363d',
                  borderRadius: '6px',
                  padding: '8px 10px',
                  fontSize: '0.84rem',
                  cursor: 'pointer',
                }}
              >
                <option value="All">All Sources</option>
                <option value="microphone">Real Mic</option>
                <option value="upload">Uploaded Audio</option>
                <option value="simulator">Simulator</option>
              </select>
              <select
                value={searchSession}
                onChange={(e) => setSearchSession(e.target.value)}
                style={{
                  backgroundColor: '#21262d',
                  color: '#e6edf3',
                  border: '1px solid #30363d',
                  borderRadius: '6px',
                  padding: '8px 10px',
                  fontSize: '0.84rem',
                  cursor: 'pointer',
                }}
              >
                <option value="All">All Sessions</option>
                <option value={clientSessionId}>Current Tab</option>
              </select>
              <input
                type="date"
                aria-label="Start date"
                value={searchStartDate}
                onChange={(e) => setSearchStartDate(e.target.value)}
                style={{
                  backgroundColor: '#21262d',
                  color: '#e6edf3',
                  border: '1px solid #30363d',
                  borderRadius: '6px',
                  padding: '7px 10px',
                  fontSize: '0.82rem',
                }}
              />
              <input
                type="date"
                aria-label="End date"
                value={searchEndDate}
                onChange={(e) => setSearchEndDate(e.target.value)}
                style={{
                  backgroundColor: '#21262d',
                  color: '#e6edf3',
                  border: '1px solid #30363d',
                  borderRadius: '6px',
                  padding: '7px 10px',
                  fontSize: '0.82rem',
                }}
              />
            </div>

            {searchQuery.trim() ||
            searchRoom !== 'All Rooms' ||
            searchSource !== 'All' ||
            searchCategory !== 'All' ||
            searchSession !== 'All' ||
            searchStartDate ||
            searchEndDate ? (
              searchResults.length > 0 ? (
                <div style={{ backgroundColor: '#161b22', border: '1px solid #30363d', borderRadius: '8px', overflow: 'hidden' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.8rem' }}>
                    <thead>
                      <tr style={{ backgroundColor: '#21262d', color: '#8b949e', borderBottom: '1px solid #30363d' }}>
                        <th style={{ padding: '8px 12px' }}>Timestamp</th>
                        <th style={{ padding: '8px 12px' }}>Room</th>
                        <th style={{ padding: '8px 12px' }}>Sound Class</th>
                        <th style={{ padding: '8px 12px' }}>Category</th>
                        <th style={{ padding: '8px 12px' }}>Source</th>
                        <th style={{ padding: '8px 12px', textAlign: 'right' }}>Confidence</th>
                      </tr>
                    </thead>
                    <tbody>
                      {searchResults.map((ev) => (
                        <tr key={ev.id} style={{ borderBottom: '1px solid #21262d' }}>
                          <td style={{ padding: '8px 12px', color: '#8b949e' }}>{formatDateTime(ev.timestamp)}</td>
                          <td style={{ padding: '8px 12px', color: '#e6edf3' }}>{ev.room}</td>
                          <td style={{ padding: '8px 12px', color: '#58a6ff', fontWeight: 500 }}>{ev.sound_class}</td>
                          <td style={{ padding: '8px 12px', color: '#c9d1d9' }}>
                            {ev.sound_category || getSoundCategory(ev.sound_class)}
                          </td>
                          <td style={{ padding: '8px 12px' }}>
                            <span style={{ color: ev.source === 'microphone' ? '#3fb950' : ev.source === 'upload' ? '#58a6ff' : '#8b949e' }}>
                              {ev.source === 'microphone' ? '🎙️ Mic' : ev.source === 'upload' ? '🎵 Upload' : '⚡ Sim'}
                            </span>
                          </td>
                          <td style={{ padding: '8px 12px', textAlign: 'right', color: '#3fb950' }}>
                            {Math.round(ev.confidence * 100)}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div style={{ padding: '16px', backgroundColor: '#161b22', borderRadius: '8px', color: '#8b949e', textAlign: 'center', fontSize: '0.82rem' }}>
                  No events found matching the current search filters.
                </div>
              )
            ) : null}

            {/* Full SQLite Event Log Expander */}
            <div style={{ border: '1px solid #30363d', borderRadius: '8px', overflow: 'hidden' }}>
              <button
                onClick={() => {
                  const next = !fullLogOpen;
                  setFullLogOpen(next);
                  if (next) refreshAllEvents();
                }}
                style={{
                  width: '100%',
                  backgroundColor: '#161b22',
                  color: '#e6edf3',
                  border: 'none',
                  padding: '10px 14px',
                  textAlign: 'left',
                  fontSize: '0.85rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                }}
              >
                <span>📜 Full Event Log from SQLite (last 100)</span>
                <span style={{ color: '#8b949e', fontSize: '0.8rem' }}>{fullLogOpen ? '▲ Hide' : '▼ View'}</span>
              </button>
              {fullLogOpen && (
                <div style={{ backgroundColor: '#0d1117', borderTop: '1px solid #30363d', maxHeight: '360px', overflowY: 'auto' }}>
                  {allEvents.length > 0 ? (
                    <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.8rem' }}>
                      <thead>
                        <tr style={{ backgroundColor: '#161b22', color: '#8b949e', borderBottom: '1px solid #30363d' }}>
                          <th style={{ padding: '8px 12px' }}>ID</th>
                          <th style={{ padding: '8px 12px' }}>Timestamp</th>
                          <th style={{ padding: '8px 12px' }}>Room</th>
                          <th style={{ padding: '8px 12px' }}>Sound Class</th>
                          <th style={{ padding: '8px 12px' }}>Category</th>
                          <th style={{ padding: '8px 12px' }}>Duration</th>
                          <th style={{ padding: '8px 12px' }}>Source</th>
                          <th style={{ padding: '8px 12px', textAlign: 'right' }}>Confidence</th>
                        </tr>
                      </thead>
                      <tbody>
                        {allEvents.map((ev) => (
                          <tr key={ev.id} style={{ borderBottom: '1px solid #21262d' }}>
                            <td style={{ padding: '8px 12px', color: '#8b949e' }}>#{ev.id}</td>
                            <td style={{ padding: '8px 12px', color: '#8b949e' }}>{formatDateTime(ev.timestamp)}</td>
                            <td style={{ padding: '8px 12px', color: '#e6edf3' }}>{ev.room}</td>
                            <td style={{ padding: '8px 12px', color: '#58a6ff', fontWeight: 500 }}>{ev.sound_class}</td>
                            <td style={{ padding: '8px 12px', color: '#c9d1d9' }}>
                              {ev.sound_category || getSoundCategory(ev.sound_class)}
                            </td>
                            <td style={{ padding: '8px 12px', color: '#8b949e' }}>{ev.duration}s</td>
                            <td style={{ padding: '8px 12px' }}>
                              <span style={{ color: ev.source === 'microphone' ? '#3fb950' : ev.source === 'upload' ? '#58a6ff' : '#8b949e' }}>
                                {ev.source === 'microphone' ? '🎙️ Mic' : ev.source === 'upload' ? '🎵 Upload' : '⚡ Sim'}
                              </span>
                            </td>
                            <td style={{ padding: '8px 12px', textAlign: 'right', color: '#3fb950' }}>
                              {Math.round(ev.confidence * 100)}%
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : (
                    <div style={{ padding: '16px', color: '#8b949e', fontSize: '0.82rem' }}>No events recorded yet.</div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ── TAB 6: INSIGHTS & REPORTS ────────────────────────────────────── */}
        {activeTab === 'analytics' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            {/* Daily / Weekly Caregiver Report Summary */}
            <div style={{ backgroundColor: '#161b22', border: '1px solid #30363d', borderRadius: '10px', padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1rem', color: '#ffffff' }}>
                    Caregiver Sound Summary Report
                  </h3>
                  <div style={{ fontSize: '0.78rem', color: '#8b949e', marginTop: '2px' }}>
                    {reportPeriod === 'daily' ? 'Today’s ambient acoustic summary' : 'Past 7 days acoustic & safety summary'}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <button
                    type="button"
                    onClick={() => setReportPeriod('daily')}
                    style={{
                      backgroundColor: reportPeriod === 'daily' ? '#1f6feb' : '#21262d',
                      color: '#ffffff',
                      border: '1px solid #30363d',
                      borderRadius: '6px',
                      padding: '6px 12px',
                      fontSize: '0.78rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Daily Report
                  </button>
                  <button
                    type="button"
                    onClick={() => setReportPeriod('weekly')}
                    style={{
                      backgroundColor: reportPeriod === 'weekly' ? '#1f6feb' : '#21262d',
                      color: '#ffffff',
                      border: '1px solid #30363d',
                      borderRadius: '6px',
                      padding: '6px 12px',
                      fontSize: '0.78rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Weekly Report
                  </button>
                  <button
                    type="button"
                    onClick={handleExportCsv}
                    style={{
                      backgroundColor: '#21262d',
                      color: '#58a6ff',
                      border: '1px solid #30363d',
                      borderRadius: '6px',
                      padding: '6px 12px',
                      fontSize: '0.78rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    📥 Export CSV
                  </button>
                </div>
              </div>

              {periodReport && (
                <>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '10px' }}>
                    <div style={{ backgroundColor: '#0d1117', border: '1px solid #21262d', borderRadius: '8px', padding: '12px' }}>
                      <div style={{ fontSize: '0.72rem', color: '#8b949e' }}>Total Sounds</div>
                      <div style={{ fontSize: '1.35rem', fontWeight: 700, color: '#ffffff', marginTop: '4px' }}>
                        {periodReport.totalEvents}
                      </div>
                    </div>
                    <div style={{ backgroundColor: '#0d1117', border: '1px solid #21262d', borderRadius: '8px', padding: '12px' }}>
                      <div style={{ fontSize: '0.72rem', color: '#8b949e' }}>Uncertain Sounds</div>
                      <div style={{ fontSize: '1.35rem', fontWeight: 700, color: '#e3b341', marginTop: '4px' }}>
                        {periodReport.uncertainEvents}
                      </div>
                    </div>
                    <div style={{ backgroundColor: '#0d1117', border: '1px solid #21262d', borderRadius: '8px', padding: '12px' }}>
                      <div style={{ fontSize: '0.72rem', color: '#8b949e' }}>Alerts Pending</div>
                      <div style={{ fontSize: '1.35rem', fontWeight: 700, color: periodReport.alertsPending > 0 ? '#f85149' : '#3fb950', marginTop: '4px' }}>
                        {periodReport.alertsPending}
                      </div>
                    </div>
                    <div style={{ backgroundColor: '#0d1117', border: '1px solid #21262d', borderRadius: '8px', padding: '12px' }}>
                      <div style={{ fontSize: '0.72rem', color: '#8b949e' }}>Alerts Resolved</div>
                      <div style={{ fontSize: '1.35rem', fontWeight: 700, color: '#3fb950', marginTop: '4px' }}>
                        {periodReport.alertsResolved}
                      </div>
                    </div>
                    <div style={{ backgroundColor: '#0d1117', border: '1px solid #21262d', borderRadius: '8px', padding: '12px' }}>
                      <div style={{ fontSize: '0.72rem', color: '#8b949e' }}>Routines Inferred</div>
                      <div style={{ fontSize: '1.35rem', fontWeight: 700, color: '#58a6ff', marginTop: '4px' }}>
                        {periodReport.activitiesCount}
                      </div>
                    </div>
                  </div>

                  {periodReport.topCategories.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                      {periodReport.topCategories.map((cat) => (
                        <div
                          key={cat.category}
                          style={{
                            backgroundColor: '#0d1117',
                            border: '1px solid #30363d',
                            borderRadius: '6px',
                            padding: '6px 10px',
                            fontSize: '0.78rem',
                          }}
                        >
                          <strong style={{ color: '#e6edf3' }}>{cat.category}:</strong>{' '}
                          <span style={{ color: '#58a6ff', fontWeight: 600 }}>{cat.count}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px' }}>
              <div style={{ backgroundColor: '#161b22', border: '1px solid #30363d', borderRadius: '8px', padding: '16px 18px' }}>
                <h4 style={{ margin: '0 0 12px 0', fontSize: '0.9rem', color: '#e6edf3' }}>
                  🕒 Time-of-Day Activity Patterns
                </h4>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px', textAlign: 'center' }}>
                  <div style={{ backgroundColor: '#21262d', padding: '10px 8px', borderRadius: '6px' }}>
                    <div style={{ fontSize: '0.7rem', color: '#8b949e' }}>Morning (6-12)</div>
                    <div style={{ fontSize: '1.2rem', fontWeight: 700, color: '#e6edf3', marginTop: '4px' }}>
                      {stats.timeOfDay?.morning || 0}
                    </div>
                  </div>
                  <div style={{ backgroundColor: '#21262d', padding: '10px 8px', borderRadius: '6px' }}>
                    <div style={{ fontSize: '0.7rem', color: '#8b949e' }}>Afternoon (12-18)</div>
                    <div style={{ fontSize: '1.2rem', fontWeight: 700, color: '#e6edf3', marginTop: '4px' }}>
                      {stats.timeOfDay?.afternoon || 0}
                    </div>
                  </div>
                  <div style={{ backgroundColor: '#21262d', padding: '10px 8px', borderRadius: '6px' }}>
                    <div style={{ fontSize: '0.7rem', color: '#8b949e' }}>Evening (18-24)</div>
                    <div style={{ fontSize: '1.2rem', fontWeight: 700, color: '#e6edf3', marginTop: '4px' }}>
                      {stats.timeOfDay?.evening || 0}
                    </div>
                  </div>
                  <div style={{ backgroundColor: '#21262d', padding: '10px 8px', borderRadius: '6px' }}>
                    <div style={{ fontSize: '0.7rem', color: '#8b949e' }}>Night (0-6)</div>
                    <div style={{ fontSize: '1.2rem', fontWeight: 700, color: '#e6edf3', marginTop: '4px' }}>
                      {stats.timeOfDay?.night || 0}
                    </div>
                  </div>
                </div>
              </div>

              <div style={{ backgroundColor: '#161b22', border: '1px solid #30363d', borderRadius: '8px', padding: '16px 18px' }}>
                <h4 style={{ margin: '0 0 12px 0', fontSize: '0.9rem', color: '#e6edf3' }}>
                  📍 Room-wise Sound Distribution
                </h4>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {stats.roomDistribution && stats.roomDistribution.length > 0 ? (
                    stats.roomDistribution.slice(0, 6).map((r) => (
                      <div key={r.room}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.74rem', marginBottom: '2px' }}>
                          <span style={{ color: '#e6edf3' }}>{r.room}</span>
                          <span style={{ color: '#8b949e' }}>
                            {r.count} ({r.percentage}%)
                          </span>
                        </div>
                        <div style={{ height: '6px', backgroundColor: '#21262d', borderRadius: '3px', overflow: 'hidden' }}>
                          <div style={{ width: `${r.percentage}%`, height: '100%', backgroundColor: '#58a6ff' }} />
                        </div>
                      </div>
                    ))
                  ) : (
                    <div style={{ color: '#8b949e', fontSize: '0.78rem' }}>No room data yet.</div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Footer */}
        <footer
          style={{
            textAlign: 'center',
            color: '#484f58',
            fontSize: '0.74rem',
            marginTop: 'auto',
            paddingTop: '16px',
            borderTop: '1px solid #21262d',
          }}
        >
          EchoTrace · Privacy-first local AI classification · Per-caregiver isolated SQLite storage
        </footer>
      </main>

      {/* ── PRIVACY GUARANTEE MODAL ────────────────────────────────────────── */}
      {infoModalOpen === 'privacy' && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.7)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
          }}
        >
          <div style={{ backgroundColor: '#161b22', border: '1px solid #30363d', borderRadius: '10px', padding: '24px', maxWidth: '480px', width: '90%' }}>
            <h3 style={{ margin: '0 0 10px 0', color: '#ffffff', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span>🔒</span> Privacy &amp; Security Architecture
            </h3>
            <p style={{ fontSize: '0.85rem', color: '#c9d1d9', lineHeight: 1.6, margin: '0 0 14px 0' }}>
              EchoTrace was built specifically for privacy in residential and caregiving environments:
            </p>
            <ul style={{ fontSize: '0.82rem', color: '#8b949e', lineHeight: 1.6, paddingLeft: '20px', margin: '0 0 20px 0' }}>
              <li><strong>Zero Live Mic Recording Storage:</strong> Live 1-second microphone windows are analyzed in RAM and immediately discarded.</li>
              <li><strong>Caregiver Account Isolation:</strong> All events, alerts, uploaded audio analyses, rooms, and reports are scoped to your signed-in caregiver account.</li>
              <li><strong>Local AI Classification:</strong> YAMNet + VAD inference runs locally on this machine without third-party cloud uploads.</li>
            </ul>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                onClick={() => setInfoModalOpen(null)}
                style={{
                  backgroundColor: '#21262d',
                  color: '#e6edf3',
                  border: '1px solid #30363d',
                  borderRadius: '6px',
                  padding: '8px 16px',
                  fontSize: '0.85rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── MONITORED SOUND CLASSES MODAL ──────────────────────────────────── */}
      {infoModalOpen === 'monitored' && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.7)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
          }}
        >
          <div style={{ backgroundColor: '#161b22', border: '1px solid #30363d', borderRadius: '10px', padding: '24px', maxWidth: '520px', width: '90%' }}>
            <h3 style={{ margin: '0 0 8px 0', color: '#ffffff', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span>📋</span> Monitored Acoustic Classes ({TARGET_CLASSES.length})
            </h3>
            <p style={{ fontSize: '0.8rem', color: '#8b949e', margin: '0 0 14px 0' }}>
              EchoTrace maps 521 AudioSet classes into focused domestic, safety, and uncertain sound events:
            </p>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: '8px',
                maxHeight: '260px',
                overflowY: 'auto',
                padding: '8px',
                backgroundColor: '#0d1117',
                borderRadius: '6px',
                border: '1px solid #30363d',
                marginBottom: '16px',
                fontSize: '0.78rem',
                color: '#c9d1d9',
              }}
            >
              {[...TARGET_CLASSES].sort().map((c) => (
                <div key={c} style={{ padding: '2px 4px' }}>• {c}</div>
              ))}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                onClick={() => setInfoModalOpen(null)}
                style={{
                  backgroundColor: '#21262d',
                  color: '#e6edf3',
                  border: '1px solid #30363d',
                  borderRadius: '6px',
                  padding: '8px 16px',
                  fontSize: '0.85rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── RESET CONFIRMATION MODAL ───────────────────────────────────────── */}
      {resetModalOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.7)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
          }}
        >
          <div style={{ backgroundColor: '#161b22', border: '1px solid #30363d', borderRadius: '10px', padding: '24px', maxWidth: '420px', width: '90%' }}>
            <h3 style={{ margin: '0 0 10px 0', color: '#ffffff' }}>🔄 Load Demo Sample Data?</h3>
            <p style={{ fontSize: '0.85rem', color: '#8b949e', lineHeight: 1.5, margin: '0 0 20px 0' }}>
              This populates your caregiver workspace with sample morning routines, alerts, and sound events without affecting any other accounts.
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                onClick={() => setResetModalOpen(false)}
                style={{
                  backgroundColor: '#21262d',
                  color: '#e6edf3',
                  border: '1px solid #30363d',
                  borderRadius: '6px',
                  padding: '8px 14px',
                  fontSize: '0.85rem',
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
              <button
                onClick={handleResetSampleData}
                style={{
                  backgroundColor: '#238636',
                  color: '#ffffff',
                  border: 'none',
                  borderRadius: '6px',
                  padding: '8px 14px',
                  fontSize: '0.85rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Confirm Reset
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── CLEAR HISTORY CONFIRMATION MODAL ───────────────────────────────── */}
      {clearModalOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.7)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
          }}
        >
          <div style={{ backgroundColor: '#161b22', border: '1px solid #30363d', borderRadius: '10px', padding: '24px', maxWidth: '420px', width: '90%' }}>
            <h3 style={{ margin: '0 0 10px 0', color: '#f85149' }}>🗑️ Clear Your History?</h3>
            <p style={{ fontSize: '0.85rem', color: '#8b949e', lineHeight: 1.5, margin: '0 0 20px 0' }}>
              Are you sure you want to permanently clear all events, interpreted activities, and caregiver alerts in your workspace?
            </p>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button
                onClick={() => setClearModalOpen(false)}
                style={{
                  backgroundColor: '#21262d',
                  color: '#e6edf3',
                  border: '1px solid #30363d',
                  borderRadius: '6px',
                  padding: '8px 14px',
                  fontSize: '0.85rem',
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
              <button
                onClick={handleClearHistory}
                style={{
                  backgroundColor: '#da3633',
                  color: '#ffffff',
                  border: 'none',
                  borderRadius: '6px',
                  padding: '8px 14px',
                  fontSize: '0.85rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Permanently Clear
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Centralized Settings Modal ────────────────────────────────────── */}
      <SettingsModal
        isOpen={settingsModalOpen}
        onClose={() => setSettingsModalOpen(false)}
        onSettingsSaved={handleSettingsSaved}
        currentRoom={room}
        apiFetch={apiFetch}
      />
    </div>
  );
}
