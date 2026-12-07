import React, { useEffect, useRef, useState } from 'react';
import type { AudioAnalysisRecord } from '../types';

interface AudioAnalysisPageProps {
  rooms: string[];
  defaultRoom: string;
  apiFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  onAnalysisCompleted: () => void;
  formatDateTime: (ts: string) => string;
}

const ALLOWED_EXTENSIONS = ['.wav', '.mp3', '.ogg', '.m4a', '.aac', '.flac', '.webm'];
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const TARGET_SAMPLE_RATE = 16000;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatSec(sec: number): string {
  const mins = Math.floor(sec / 60);
  const rem = Math.round((sec % 60) * 10) / 10;
  return mins > 0 ? `${mins}m ${rem.toFixed(1)}s` : `${rem.toFixed(1)}s`;
}

function resampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const newLen = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(newLen);
  for (let i = 0; i < newLen; i++) {
    const srcIdx = i * ratio;
    const low = Math.floor(srcIdx);
    const high = Math.min(input.length - 1, low + 1);
    const frac = srcIdx - low;
    out[i] = input[low] * (1 - frac) + input[high] * frac;
  }
  return out;
}

function mixToMono(audioBuffer: AudioBuffer): Float32Array {
  const len = audioBuffer.length;
  const numChannels = audioBuffer.numberOfChannels;
  if (numChannels <= 1) {
    return audioBuffer.getChannelData(0);
  }
  const mono = new Float32Array(len);
  for (let ch = 0; ch < numChannels; ch++) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      mono[i] += data[i] / numChannels;
    }
  }
  return mono;
}

async function decodeFileTo16kChunks(file: File): Promise<{ chunks: number[][]; durationSec: number }> {
  const arrayBuffer = await file.arrayBuffer();
  const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('Web Audio API is not supported in this browser.');
  }

  const audioCtx = new AudioCtx();
  try {
    const decoded = await audioCtx.decodeAudioData(arrayBuffer.slice(0));
    const durationSec = Math.round(decoded.duration * 100) / 100;
    const mono = mixToMono(decoded);
    const resampled = resampleLinear(mono, decoded.sampleRate, TARGET_SAMPLE_RATE);

    const chunks: number[][] = [];
    const chunkLen = TARGET_SAMPLE_RATE; // 1.0 second chunks for YAMNet
    for (let start = 0; start < resampled.length && chunks.length < 600; start += chunkLen) {
      const slice = resampled.subarray(start, Math.min(resampled.length, start + chunkLen));
      if (slice.length >= TARGET_SAMPLE_RATE * 0.25) {
        const arr = new Array<number>(slice.length);
        for (let i = 0; i < slice.length; i++) {
          arr[i] = Math.round(slice[i] * 100000) / 100000;
        }
        chunks.push(arr);
      }
    }

    return { chunks, durationSec };
  } finally {
    await audioCtx.close().catch(() => {});
  }
}

export default function AudioAnalysisPage({
  rooms,
  defaultRoom,
  apiFetch,
  onAnalysisCompleted,
  formatDateTime,
}: AudioAnalysisPageProps) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [fileDurationSec, setFileDurationSec] = useState<number | null>(null);
  const [selectedRoom, setSelectedRoom] = useState<string>(defaultRoom || 'Living Room');
  const [logToTimeline, setLogToTimeline] = useState<boolean>(true);
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [activeAnalysis, setActiveAnalysis] = useState<AudioAnalysisRecord | null>(null);
  const [savedAnalyses, setSavedAnalyses] = useState<AudioAnalysisRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState<boolean>(true);

  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setSelectedRoom(defaultRoom || 'Living Room');
  }, [defaultRoom]);

  const loadSavedAnalyses = async () => {
    setLoadingHistory(true);
    try {
      const res = await apiFetch('/api/audio/analyses?limit=25');
      if (res.ok) {
        const rows: AudioAnalysisRecord[] = await res.json();
        setSavedAnalyses(rows);
        if (!activeAnalysis && rows.length > 0) {
          setActiveAnalysis(rows[0]);
        }
      }
    } catch {
      // ignore transient errors
    } finally {
      setLoadingHistory(false);
    }
  };

  useEffect(() => {
    loadSavedAnalyses();
  }, []);

  useEffect(() => {
    return () => {
      if (audioUrl) {
        URL.revokeObjectURL(audioUrl);
      }
    };
  }, [audioUrl]);

  const handleFileSelected = (file: File | null) => {
    setErrorMsg(null);
    if (!file) return;

    const lower = file.name.toLowerCase();
    const hasAllowedExt = ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext));
    if (!hasAllowedExt) {
      setErrorMsg('Unsupported audio format. Please select a WAV, MP3, OGG, M4A, AAC, FLAC, or WebM file.');
      return;
    }

    if (file.size <= 0) {
      setErrorMsg('The selected audio file is empty.');
      return;
    }

    if (file.size > MAX_FILE_BYTES) {
      setErrorMsg('File size exceeds the 25 MB limit.');
      return;
    }

    if (audioUrl) {
      URL.revokeObjectURL(audioUrl);
    }
    const nextUrl = URL.createObjectURL(file);
    setSelectedFile(file);
    setAudioUrl(nextUrl);
    setFileDurationSec(null);
  };

  const handleAnalyzeFile = async () => {
    if (!selectedFile) return;
    setErrorMsg(null);
    setIsAnalyzing(true);

    try {
      const { chunks, durationSec } = await decodeFileTo16kChunks(selectedFile);
      if (chunks.length === 0) {
        throw new Error('Could not extract valid audio chunks (minimum 0.25s audio required).');
      }
      setFileDurationSec(durationSec);

      const res = await apiFetch('/api/audio/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: selectedFile.name,
          mimeType: selectedFile.type || 'audio/wav',
          fileSize: selectedFile.size,
          durationSec,
          room: selectedRoom,
          sampleRate: TARGET_SAMPLE_RATE,
          chunks,
          logToTimeline,
        }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || `Server error (${res.status})`);
      }

      if (data.analysis) {
        setActiveAnalysis(data.analysis);
        setSavedAnalyses((prev) => [data.analysis, ...prev.filter((item) => item.id !== data.analysis.id)]);
        onAnalysisCompleted();
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to decode or analyze this audio file.');
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleDeleteAnalysis = async (id: number) => {
    try {
      const res = await apiFetch(`/api/audio/analyses/${id}`, { method: 'DELETE' });
      if (res.ok) {
        setSavedAnalyses((prev) => {
          const next = prev.filter((item) => item.id !== id);
          if (activeAnalysis?.id === id) {
            setActiveAnalysis(next[0] || null);
          }
          return next;
        });
      }
    } catch {
      // ignore
    }
  };

  const seekAudioTo = (seconds: number) => {
    if (!audioPlayerRef.current || !audioUrl) return;
    audioPlayerRef.current.currentTime = seconds;
    audioPlayerRef.current.play().catch(() => {});
  };

  const categoryColor = (cat: string) => {
    switch (cat) {
      case 'Safety':
        return { text: '#f85149', bg: 'rgba(248, 81, 73, 0.14)', border: 'rgba(248, 81, 73, 0.45)' };
      case 'Speech':
        return { text: '#3fb950', bg: 'rgba(63, 185, 80, 0.14)', border: 'rgba(63, 185, 80, 0.4)' };
      case 'Movement':
        return { text: '#58a6ff', bg: 'rgba(88, 166, 255, 0.14)', border: 'rgba(88, 166, 255, 0.4)' };
      case 'Uncertain':
        return { text: '#e3b341', bg: 'rgba(227, 179, 65, 0.12)', border: 'rgba(227, 179, 65, 0.4)' };
      default:
        return { text: '#c9d1d9', bg: '#21262d', border: '#30363d' };
    }
  };

  const severityColor = (severity: string) => {
    if (severity === 'Critical') return '#f85149';
    if (severity === 'High') return '#e3b341';
    return '#58a6ff';
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {/* Upload & Playback Card */}
      <section
        style={{
          backgroundColor: '#161b22',
          border: '1px solid #30363d',
          borderRadius: '10px',
          padding: '20px 24px',
          display: 'flex',
          flexDirection: 'column',
          gap: '16px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 600, color: '#ffffff' }}>
              Upload Audio Recording for YAMNet Chunk Analysis
            </h2>
            <div style={{ fontSize: '0.8rem', color: '#8b949e', marginTop: '3px' }}>
              Supports WAV, MP3, OGG, M4A, AAC, FLAC, WebM (max 25 MB) · Processed in 1.0s chunks through the Python YAMNet &amp; VAD pipeline
            </div>
          </div>

          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            style={{
              backgroundColor: '#21262d',
              color: '#e6edf3',
              border: '1px solid #30363d',
              borderRadius: '8px',
              padding: '9px 16px',
              fontSize: '0.84rem',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            📁 Choose Audio File
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".wav,.mp3,.ogg,.m4a,.aac,.flac,.webm,audio/*"
            style={{ display: 'none' }}
            onChange={(e) => handleFileSelected(e.target.files?.[0] || null)}
          />
        </div>

        {/* Drag & Drop Zone */}
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            handleFileSelected(e.dataTransfer.files?.[0] || null);
          }}
          style={{
            backgroundColor: '#0d1117',
            border: '1px dashed #30363d',
            borderRadius: '8px',
            padding: '18px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          {selectedFile ? (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
                <div>
                  <div style={{ fontSize: '0.92rem', fontWeight: 600, color: '#ffffff' }}>
                    {selectedFile.name}
                  </div>
                  <div style={{ fontSize: '0.78rem', color: '#8b949e', marginTop: '2px' }}>
                    Size: {formatBytes(selectedFile.size)}
                    {fileDurationSec !== null && ` · Duration: ${formatSec(fileDurationSec)}`}
                    {selectedFile.type && ` · ${selectedFile.type}`}
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                  <label style={{ fontSize: '0.8rem', color: '#8b949e', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    Room:
                    <select
                      value={selectedRoom}
                      onChange={(e) => setSelectedRoom(e.target.value)}
                      style={{
                        backgroundColor: '#21262d',
                        color: '#e6edf3',
                        border: '1px solid #30363d',
                        borderRadius: '6px',
                        padding: '5px 8px',
                        fontSize: '0.8rem',
                      }}
                    >
                      {rooms.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label style={{ fontSize: '0.78rem', color: '#c9d1d9', display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={logToTimeline}
                      onChange={(e) => setLogToTimeline(e.target.checked)}
                      style={{ accentColor: '#2ea043' }}
                    />
                    Log important detections to timeline
                  </label>

                  <button
                    type="button"
                    disabled={isAnalyzing}
                    onClick={handleAnalyzeFile}
                    style={{
                      backgroundColor: isAnalyzing ? '#195b28' : '#238636',
                      color: '#ffffff',
                      border: '1px solid #2ea043',
                      borderRadius: '8px',
                      padding: '9px 18px',
                      fontSize: '0.85rem',
                      fontWeight: 600,
                      cursor: isAnalyzing ? 'wait' : 'pointer',
                    }}
                  >
                    {isAnalyzing ? 'Analyzing Audio Chunks…' : '▶ Analyze Audio'}
                  </button>
                </div>
              </div>

              {audioUrl && (
                <audio
                  ref={audioPlayerRef}
                  controls
                  src={audioUrl}
                  onLoadedMetadata={(e) => {
                    const dur = e.currentTarget.duration;
                    if (Number.isFinite(dur) && dur > 0) {
                      setFileDurationSec(Math.round(dur * 100) / 100);
                    }
                  }}
                  style={{ width: '100%', height: '38px' }}
                />
              )}
            </>
          ) : (
            <div style={{ textAlign: 'center', padding: '14px 10px', color: '#8b949e', fontSize: '0.84rem' }}>
              Drag &amp; drop an audio file here, or click <strong style={{ color: '#58a6ff' }}>Choose Audio File</strong> above to preview playback and run chunked sound classification.
            </div>
          )}
        </div>

        {errorMsg && (
          <div
            role="alert"
            style={{
              backgroundColor: 'rgba(218, 54, 51, 0.14)',
              border: '1px solid #f85149',
              borderRadius: '6px',
              padding: '10px 14px',
              fontSize: '0.82rem',
              color: '#ffb3ba',
            }}
          >
            {errorMsg}
          </div>
        )}
      </section>

      {/* Active Analysis Results */}
      {activeAnalysis && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {/* Summary Strip */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
              gap: '12px',
            }}
          >
            <div style={{ backgroundColor: '#161b22', border: '1px solid #30363d', borderRadius: '8px', padding: '14px' }}>
              <div style={{ fontSize: '0.74rem', color: '#8b949e' }}>File Analyzed</div>
              <div style={{ fontSize: '0.92rem', fontWeight: 600, color: '#ffffff', marginTop: '4px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {activeAnalysis.filename}
              </div>
              <div style={{ fontSize: '0.74rem', color: '#8b949e', marginTop: '2px' }}>
                {formatSec(activeAnalysis.duration_sec)} · {activeAnalysis.room}
              </div>
            </div>

            <div style={{ backgroundColor: '#161b22', border: '1px solid #30363d', borderRadius: '8px', padding: '14px' }}>
              <div style={{ fontSize: '0.74rem', color: '#8b949e' }}>Primary Detected Sound</div>
              <div style={{ fontSize: '0.95rem', fontWeight: 700, color: '#58a6ff', marginTop: '4px' }}>
                {activeAnalysis.top_sound_class || 'Silence / Ambient'}
              </div>
              <div style={{ fontSize: '0.74rem', color: '#3fb950', marginTop: '2px' }}>
                Peak confidence: {Math.round((activeAnalysis.top_confidence || 0) * 100)}%
              </div>
            </div>

            <div style={{ backgroundColor: '#161b22', border: '1px solid #30363d', borderRadius: '8px', padding: '14px' }}>
              <div style={{ fontSize: '0.74rem', color: '#8b949e' }}>Important Safety Findings</div>
              <div
                style={{
                  fontSize: '1.25rem',
                  fontWeight: 700,
                  color: activeAnalysis.important_events_count > 0 ? '#f85149' : '#3fb950',
                  marginTop: '4px',
                }}
              >
                {activeAnalysis.important_events_count}
              </div>
              <div style={{ fontSize: '0.74rem', color: '#8b949e', marginTop: '2px' }}>
                {activeAnalysis.important_events_count > 0 ? 'Urgent audio segments flagged' : 'No urgent safety sounds'}
              </div>
            </div>

            <div style={{ backgroundColor: '#161b22', border: '1px solid #30363d', borderRadius: '8px', padding: '14px' }}>
              <div style={{ fontSize: '0.74rem', color: '#8b949e' }}>Inference Engine</div>
              <div style={{ fontSize: '0.88rem', fontWeight: 600, color: '#e6edf3', marginTop: '4px' }}>
                {activeAnalysis.inference_engine === 'yamnet_neural_network'
                  ? 'Google YAMNet (521)'
                  : 'VAD + Acoustic Engine'}
              </div>
              <div style={{ fontSize: '0.74rem', color: '#8b949e', marginTop: '2px' }}>
                {activeAnalysis.chunks.length} analyzed 1s chunk{activeAnalysis.chunks.length === 1 ? '' : 's'}
              </div>
            </div>
          </div>

          {/* Important Events Highlight */}
          {activeAnalysis.important_events.length > 0 && (
            <section
              style={{
                backgroundColor: '#161b22',
                border: '1px solid rgba(248, 81, 73, 0.45)',
                borderRadius: '10px',
                padding: '16px 20px',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
              }}
            >
              <h3 style={{ margin: 0, fontSize: '0.96rem', fontWeight: 600, color: '#ffffff' }}>
                🚨 Important Events &amp; Severity Breakdown
              </h3>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '10px' }}>
                {activeAnalysis.important_events.map((ev, i) => {
                  const sColor = severityColor(ev.severity);
                  return (
                    <div
                      key={`${ev.chunk_index}-${i}`}
                      style={{
                        backgroundColor: '#0d1117',
                        border: `1px solid ${sColor}`,
                        borderRadius: '8px',
                        padding: '12px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '6px',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                        <span style={{ fontWeight: 600, fontSize: '0.88rem', color: '#ffffff' }}>
                          {ev.alert_type}
                        </span>
                        <span
                          style={{
                            fontSize: '0.7rem',
                            fontWeight: 700,
                            color: sColor,
                            border: `1px solid ${sColor}`,
                            borderRadius: '4px',
                            padding: '1px 6px',
                          }}
                        >
                          {ev.severity}
                        </span>
                      </div>
                      <div style={{ fontSize: '0.78rem', color: '#c9d1d9' }}>{ev.description}</div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px' }}>
                        <span style={{ fontSize: '0.74rem', color: '#8b949e' }}>
                          {ev.start_sec}s – {ev.end_sec}s · {Math.round(ev.confidence * 100)}%
                        </span>
                        {audioUrl && selectedFile?.name === activeAnalysis.filename && (
                          <button
                            type="button"
                            onClick={() => seekAudioTo(ev.start_sec)}
                            style={{
                              backgroundColor: '#21262d',
                              color: '#58a6ff',
                              border: '1px solid #30363d',
                              borderRadius: '4px',
                              padding: '3px 8px',
                              fontSize: '0.72rem',
                              cursor: 'pointer',
                            }}
                          >
                            ▶ Play Segment
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Chunk Timeline Table */}
          <section
            style={{
              backgroundColor: '#161b22',
              border: '1px solid #30363d',
              borderRadius: '10px',
              overflow: 'hidden',
            }}
          >
            <div style={{ padding: '14px 18px', borderBottom: '1px solid #30363d', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontSize: '0.96rem', fontWeight: 600, color: '#ffffff' }}>
                Chunk-by-Chunk Sound Timeline ({activeAnalysis.chunks.length} chunks)
              </h3>
              <span style={{ fontSize: '0.76rem', color: '#8b949e' }}>
                Analyzed {formatDateTime(activeAnalysis.created_at)}
              </span>
            </div>

            <div style={{ maxHeight: '360px', overflowY: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.8rem' }}>
                <thead>
                  <tr style={{ backgroundColor: '#21262d', color: '#8b949e', borderBottom: '1px solid #30363d' }}>
                    <th style={{ padding: '8px 14px' }}>Timestamp</th>
                    <th style={{ padding: '8px 14px' }}>Detected Sound</th>
                    <th style={{ padding: '8px 14px' }}>Category</th>
                    <th style={{ padding: '8px 14px' }}>Confidence</th>
                    <th style={{ padding: '8px 14px' }}>VAD Speech</th>
                    <th style={{ padding: '8px 14px', textAlign: 'right' }}>Audio</th>
                  </tr>
                </thead>
                <tbody>
                  {activeAnalysis.chunks.map((ch) => {
                    const catStyle = categoryColor(ch.sound_category);
                    return (
                      <tr key={ch.chunk_index} style={{ borderBottom: '1px solid #21262d' }}>
                        <td style={{ padding: '8px 14px', color: '#8b949e', fontVariantNumeric: 'tabular-nums' }}>
                          {ch.start_sec.toFixed(1)}s – {ch.end_sec.toFixed(1)}s
                        </td>
                        <td style={{ padding: '8px 14px', fontWeight: 600, color: ch.detected ? '#ffffff' : '#8b949e' }}>
                          {ch.sound_class || 'Quiet / Below Noise Floor'}
                        </td>
                        <td style={{ padding: '8px 14px' }}>
                          <span
                            style={{
                              fontSize: '0.7rem',
                              fontWeight: 600,
                              color: catStyle.text,
                              backgroundColor: catStyle.bg,
                              border: `1px solid ${catStyle.border}`,
                              borderRadius: '4px',
                              padding: '2px 6px',
                            }}
                          >
                            {ch.sound_category}
                          </span>
                        </td>
                        <td style={{ padding: '8px 14px', color: '#58a6ff', fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                          {ch.detected ? `${Math.round(ch.confidence * 100)}%` : '—'}
                        </td>
                        <td style={{ padding: '8px 14px', color: ch.vad?.is_speech_active ? '#3fb950' : '#8b949e', fontSize: '0.75rem' }}>
                          {ch.vad?.is_speech_active ? `Yes (${Math.round((ch.vad.speech_probability || 0) * 100)}%)` : 'No'}
                        </td>
                        <td style={{ padding: '8px 14px', textAlign: 'right' }}>
                          {audioUrl && selectedFile?.name === activeAnalysis.filename ? (
                            <button
                              type="button"
                              onClick={() => seekAudioTo(ch.start_sec)}
                              style={{
                                backgroundColor: '#21262d',
                                color: '#58a6ff',
                                border: '1px solid #30363d',
                                borderRadius: '4px',
                                padding: '3px 8px',
                                fontSize: '0.72rem',
                                cursor: 'pointer',
                              }}
                            >
                              ▶ Seek
                            </button>
                          ) : (
                            <span style={{ color: '#484f58', fontSize: '0.72rem' }}>Saved</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* Saved Analyses Archive */}
      <section
        style={{
          backgroundColor: '#161b22',
          border: '1px solid #30363d',
          borderRadius: '10px',
          overflow: 'hidden',
        }}
      >
        <div style={{ padding: '14px 18px', borderBottom: '1px solid #30363d' }}>
          <h3 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 600, color: '#ffffff' }}>
            Saved Audio Analyses ({savedAnalyses.length})
          </h3>
        </div>

        {loadingHistory ? (
          <div style={{ padding: '20px', color: '#8b949e', fontSize: '0.84rem' }}>Loading saved analyses…</div>
        ) : savedAnalyses.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {savedAnalyses.map((item, idx) => {
              const isSelected = activeAnalysis?.id === item.id;
              return (
                <div
                  key={item.id}
                  style={{
                    padding: '12px 18px',
                    borderBottom: idx === savedAnalyses.length - 1 ? 'none' : '1px solid #21262d',
                    backgroundColor: isSelected ? 'rgba(88, 166, 255, 0.08)' : 'transparent',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '12px',
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600, fontSize: '0.88rem', color: '#ffffff' }}>
                      {item.filename}
                    </div>
                    <div style={{ fontSize: '0.76rem', color: '#8b949e', marginTop: '2px' }}>
                      Top: <strong style={{ color: '#58a6ff' }}>{item.top_sound_class || 'Quiet'}</strong> ({Math.round((item.top_confidence || 0) * 100)}%) · {formatSec(item.duration_sec)} · {item.room} · {formatDateTime(item.created_at)}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    {item.important_events_count > 0 && (
                      <span
                        style={{
                          fontSize: '0.72rem',
                          fontWeight: 600,
                          color: '#f85149',
                          backgroundColor: 'rgba(248, 81, 73, 0.12)',
                          border: '1px solid rgba(248, 81, 73, 0.4)',
                          borderRadius: '4px',
                          padding: '2px 7px',
                        }}
                      >
                        {item.important_events_count} urgent
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => setActiveAnalysis(item)}
                      style={{
                        backgroundColor: '#21262d',
                        color: '#e6edf3',
                        border: '1px solid #30363d',
                        borderRadius: '6px',
                        padding: '5px 10px',
                        fontSize: '0.76rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      Inspect
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteAnalysis(item.id)}
                      style={{
                        backgroundColor: 'transparent',
                        color: '#f85149',
                        border: '1px solid #30363d',
                        borderRadius: '6px',
                        padding: '5px 9px',
                        fontSize: '0.76rem',
                        cursor: 'pointer',
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div style={{ padding: '20px', color: '#8b949e', fontSize: '0.84rem' }}>
            No uploaded audio analyses saved yet. Upload an audio recording above to run chunked classification and store the results.
          </div>
        )}
      </section>
    </div>
  );
}
