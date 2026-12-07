"""
ai-service/main.py – EchoTrace AI Sound Classification Service
HTTP server running on port 5000 providing real-time YAMNet inference
"""

import base64
import json
import logging
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import audio_processor
from config import HOST, PORT, SAMPLE_RATE, TARGET_CLASSES
import detector

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("EchoTrace-AIService")


class AIServiceHandler(BaseHTTPRequestHandler):
    def _send_json(self, status_code: int, data: dict):
        body = json.dumps(data).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(200)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self):
        if self.path == "/health":
            status_info = detector.get_status()
            self._send_json(200, status_info)
        elif self.path == "/classes":
            self._send_json(200, {
                "target_classes": TARGET_CLASSES,
                "all_classes": detector.get_classes()[:100],
                "total_classes": len(detector.get_classes()),
            })
        else:
            self._send_json(404, {"error": "Endpoint not found"})

    def do_POST(self):
        if self.path == "/classify":
            content_length = int(self.headers.get("Content-Length", 0))
            if content_length == 0:
                self._send_json(400, {"error": "Empty audio payload"})
                return

            body = self.rfile.read(content_length)
            content_type = self.headers.get("Content-Type", "")

            samples = []
            client_session_id = None
            confidence_threshold = None

            if "application/json" in content_type:
                try:
                    payload = json.loads(body.decode("utf-8"))
                    client_session_id = (
                        payload.get("clientSessionId")
                        or payload.get("client_session_id")
                        or payload.get("session_id")
                    )
                    if payload.get("confidence_threshold") is not None:
                        try:
                            confidence_threshold = float(payload["confidence_threshold"])
                        except (TypeError, ValueError):
                            confidence_threshold = None

                    if "samples" in payload and isinstance(payload["samples"], list):
                        samples = [float(x) for x in payload["samples"]]
                        sample_rate = int(payload.get("sample_rate", SAMPLE_RATE))
                        if sample_rate != SAMPLE_RATE and sample_rate > 0 and len(samples) > 0:
                            samples = audio_processor.resample_linear(samples, sample_rate, SAMPLE_RATE)
                        samples = audio_processor.normalize_waveform(samples)
                    elif "audio_base64" in payload and isinstance(payload["audio_base64"], str):
                        raw_bytes = base64.b64decode(payload["audio_base64"])
                        samples = audio_processor.decode_audio_payload(raw_bytes, payload.get("format", ""))
                except Exception as exc:
                    self._send_json(400, {"error": f"Invalid JSON payload: {exc}"})
                    return
            else:
                samples = audio_processor.decode_audio_payload(body, content_type)

            if not samples:
                self._send_json(200, {
                    "detected": False,
                    "sound_class": None,
                    "confidence": 0.0,
                    "client_session_id": client_session_id,
                    "message": "Empty or silent audio waveform",
                    "inference_engine": detector.get_status()["inference_engine"],
                })
                return

            result = detector.classify_waveform(
                samples,
                client_session_id=client_session_id,
                confidence_threshold=confidence_threshold,
            )
            if result and result.get("sound_class"):
                self._send_json(200, {
                    "detected": True,
                    "client_session_id": client_session_id,
                    **result
                })
            else:
                status_engine = detector.get_status()["inference_engine"]
                self._send_json(200, {
                    "detected": False,
                    "sound_class": None,
                    "sound_category": "Uncertain",
                    "confidence": 0.0,
                    "is_uncertain": False,
                    "client_session_id": client_session_id,
                    "message": "No target sound detected above threshold",
                    "predictions": result.get("predictions", []) if result else [],
                    "vad": result.get("vad") if result else None,
                    "smoothed": result.get("smoothed", False) if result else False,
                    "inference_engine": result.get("inference_engine", status_engine) if result else status_engine,
                })
        elif self.path == "/analyze-chunks":
            content_length = int(self.headers.get("Content-Length", 0))
            if content_length == 0:
                self._send_json(400, {"error": "Empty audio analysis payload"})
                return

            body = self.rfile.read(content_length)
            try:
                payload = json.loads(body.decode("utf-8"))
            except Exception as exc:
                self._send_json(400, {"error": f"Invalid JSON payload: {exc}"})
                return

            session_id = (
                payload.get("clientSessionId")
                or payload.get("client_session_id")
                or f"upload-analysis-{threading.get_ident()}"
            )
            confidence_threshold = None
            if payload.get("confidence_threshold") is not None:
                try:
                    confidence_threshold = float(payload["confidence_threshold"])
                except (TypeError, ValueError):
                    confidence_threshold = None

            chunks_input = payload.get("chunks")
            raw_audio_b64 = payload.get("audio_base64")
            sample_rate = int(payload.get("sample_rate", SAMPLE_RATE))

            waveform_chunks = []
            if isinstance(chunks_input, list) and len(chunks_input) > 0:
                for ch in chunks_input:
                    if isinstance(ch, list) and len(ch) > 0:
                        arr = [float(x) for x in ch]
                        if sample_rate != SAMPLE_RATE and sample_rate > 0:
                            arr = audio_processor.resample_linear(arr, sample_rate, SAMPLE_RATE)
                        waveform_chunks.append(audio_processor.normalize_waveform(arr))
            elif isinstance(raw_audio_b64, str) and len(raw_audio_b64) > 0:
                try:
                    raw_bytes = base64.b64decode(raw_audio_b64)
                    full_wave = audio_processor.decode_audio_payload(raw_bytes, payload.get("format", ""))
                    chunk_len = SAMPLE_RATE
                    for start in range(0, len(full_wave), chunk_len):
                        segment = full_wave[start:start + chunk_len]
                        if len(segment) >= int(SAMPLE_RATE * 0.15):
                            waveform_chunks.append(segment)
                except Exception as exc:
                    self._send_json(400, {"error": f"Failed to decode uploaded audio: {exc}"})
                    return

            if not waveform_chunks:
                self._send_json(400, {"error": "No valid audio chunks provided for analysis"})
                return

            detector.reset_temporal_state(session_id)
            results = []
            offset_sec = 0.0
            try:
                for idx, chunk_samples in enumerate(waveform_chunks):
                    dur = round(len(chunk_samples) / SAMPLE_RATE, 2)
                    res = detector.classify_waveform(
                        chunk_samples,
                        client_session_id=session_id,
                        confidence_threshold=confidence_threshold,
                    )
                    if res and res.get("sound_class"):
                        results.append({
                            "chunkIndex": idx,
                            "startSec": round(offset_sec, 2),
                            "endSec": round(offset_sec + dur, 2),
                            "detected": True,
                            "sound_class": res["sound_class"],
                            "sound_category": res.get("sound_category", "Movement & Access"),
                            "confidence": res["confidence"],
                            "is_uncertain": bool(res.get("is_uncertain", False)),
                            "vad": res.get("vad"),
                            "predictions": res.get("predictions", []),
                            "inference_engine": res.get("inference_engine"),
                        })
                    else:
                        results.append({
                            "chunkIndex": idx,
                            "startSec": round(offset_sec, 2),
                            "endSec": round(offset_sec + dur, 2),
                            "detected": False,
                            "sound_class": None,
                            "sound_category": "Uncertain",
                            "confidence": 0.0,
                            "is_uncertain": False,
                            "vad": res.get("vad") if res else {"is_speech_active": False, "speech_probability": 0.0},
                            "predictions": res.get("predictions", []) if res else [],
                            "inference_engine": res.get("inference_engine") if res else detector.get_status()["inference_engine"],
                        })
                    offset_sec += dur
            finally:
                detector.reset_temporal_state(session_id)

            self._send_json(200, {
                "success": True,
                "duration_sec": round(offset_sec, 2),
                "inference_engine": detector.get_status()["inference_engine"],
                "chunks": results,
            })
        else:
            self._send_json(404, {"error": "Endpoint not found"})


def run():
    # Asynchronously initialize YAMNet model so HTTP server binds without delay
    init_thread = threading.Thread(target=detector.init_model, daemon=True)
    init_thread.start()

    server_address = (HOST, PORT)
    httpd = HTTPServer(server_address, AIServiceHandler)
    logger.info(f"EchoTrace AI Inference Service running on http://{HOST}:{PORT}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        logger.info("Stopping AI service...")
        httpd.server_close()


if __name__ == "__main__":
    run()
