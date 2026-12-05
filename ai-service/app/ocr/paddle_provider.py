"""
Phase 7.1: PaddleOCR Engine Bridge

Provides a thread-safe interface to PaddleOCR:
  - Uses in-process PaddleOCR if installed in the current Python interpreter.
  - Otherwise spawns and reuses a persistent worker subprocess using `ai/.venv`
    (or PADDLE_PYTHON_PATH) so models stay warm across requests without
    duplicating virtual environment packages.
"""
from __future__ import annotations

import json
import logging
import os
import subprocess
import tempfile
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np

from ..verification.contents_parser import Box, OcrLine

logger = logging.getLogger("securelab.paddle_ocr")

DEFAULT_WORKER_PATH = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "paddle_worker.py")
)


def _find_paddle_python() -> Optional[str]:
    env_path = os.getenv("PADDLE_PYTHON_PATH", "").strip()
    if env_path and os.path.exists(env_path):
        return env_path

    # Search workspace relative to ai-service/app/ocr/
    repo_root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
    candidates = [
        os.path.join(repo_root, "ai", ".venv", "Scripts", "python.exe"),
        os.path.join(repo_root, "ai", ".venv", "bin", "python"),
    ]
    for c in candidates:
        if os.path.exists(c):
            return c
    return None


@dataclass
class PaddleOCRResult:
    available: bool
    lines: List[OcrLine] = field(default_factory=list)
    image_size: Tuple[int, int] = (0, 0)
    orientation_detected: int = 0
    orientation_confidence: float = 1.0
    applied_rotation_cw: int = 0
    cell_readings: List[Dict[str, Any]] = field(default_factory=list)
    region_results: List[Dict[str, Any]] = field(default_factory=list)
    warnings: List[str] = field(default_factory=list)
    error: Optional[str] = None
    elapsed_ms: float = 0.0


class PaddleOCREngine:
    """Thread-safe PaddleOCR bridge supporting in-process or persistent venv worker."""

    def __init__(self, python_path: Optional[str] = None, timeout_seconds: int = 120):
        self.python_path = python_path or _find_paddle_python()
        self.timeout_seconds = timeout_seconds
        self._lock = threading.Lock()
        self._proc: Optional[subprocess.Popen[str]] = None
        self._in_process_models = None
        self._can_run_in_process: Optional[bool] = None

    def _check_in_process(self) -> bool:
        if self._can_run_in_process is not None:
            return self._can_run_in_process
        try:
            import paddleocr  # noqa: F401
            self._can_run_in_process = True
        except ImportError:
            self._can_run_in_process = False
        return self._can_run_in_process

    def is_available(self) -> bool:
        if self._check_in_process():
            return True
        return bool(self.python_path and os.path.exists(self.python_path))

    def _ensure_worker(self) -> subprocess.Popen[str]:
        if self._proc is not None and self._proc.poll() is None:
            return self._proc

        if not self.python_path or not os.path.exists(self.python_path):
            raise RuntimeError("PaddleOCR Python interpreter not found (checked PADDLE_PYTHON_PATH and ai/.venv).")

        env = os.environ.copy()
        env["PYTHONIOENCODING"] = "utf-8"

        self._proc = subprocess.Popen(
            [self.python_path, DEFAULT_WORKER_PATH],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=env,
        )

        # Wait for ready banner (skip any non-JSON lines if Paddle writes anything)
        deadline = time.time() + self.timeout_seconds
        assert self._proc.stdout is not None
        while time.time() < deadline:
            if self._proc.poll() is not None:
                stderr_out = self._proc.stderr.read() if self._proc.stderr else ""
                raise RuntimeError(f"PaddleOCR worker exited unexpectedly: {stderr_out[:400]}")
            line = self._proc.stdout.readline()
            if not line:
                time.sleep(0.05)
                continue
            line = line.strip()
            if line.startswith("{"):
                try:
                    msg = json.loads(line)
                    if msg.get("ready"):
                        return self._proc
                except json.JSONDecodeError:
                    pass

        raise TimeoutError("Timed out waiting for PaddleOCR worker startup.")

    def _dispatch_request(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        with self._lock:
            if self._check_in_process():
                from .paddle_worker import _WorkerModels, process_request

                if self._in_process_models is None:
                    self._in_process_models = _WorkerModels()
                return process_request(self._in_process_models, payload)

            proc = self._ensure_worker()
            assert proc.stdin is not None and proc.stdout is not None
            try:
                proc.stdin.write(json.dumps(payload, ensure_ascii=False) + "\n")
                proc.stdin.flush()

                deadline = time.time() + self.timeout_seconds
                while time.time() < deadline:
                    if proc.poll() is not None:
                        raise RuntimeError("PaddleOCR worker terminated during inference.")
                    line = proc.stdout.readline()
                    if not line:
                        time.sleep(0.05)
                        continue
                    stripped = line.strip()
                    if stripped.startswith("{"):
                        return json.loads(stripped)

                raise TimeoutError("PaddleOCR worker timed out during inference.")
            except Exception:
                # Reset broken worker so next call spawns clean
                self.shutdown()
                raise

    def run_ocr(
        self,
        image: Optional[np.ndarray] = None,
        image_path: Optional[str] = None,
        check_orientation: bool = True,
        cell_rois: Optional[List[Dict[str, Any]]] = None,
        region_crops: Optional[List[Dict[str, Any]]] = None,
        skip_full_page: bool = False,
        save_rotated_path: Optional[str] = None,
    ) -> PaddleOCRResult:
        """Execute PaddleOCR on an OpenCV image array or image path."""
        t0 = time.time()
        temp_path: Optional[str] = None

        if not self.is_available():
            return PaddleOCRResult(
                available=False,
                error="PaddleOCR runtime is not available on this host.",
                warnings=["PaddleOCR engine unavailable"],
            )

        try:
            target_path = image_path
            if target_path is None:
                if image is None:
                    raise ValueError("Either image or image_path must be supplied.")
                fd, temp_path = tempfile.mkstemp(suffix=".png", prefix="securelab_ocr_")
                os.close(fd)
                ok = cv2.imwrite(temp_path, image)
                if not ok:
                    raise ValueError("Failed to encode image for OCR.")
                target_path = temp_path

            payload: Dict[str, Any] = {
                "image_path": os.path.abspath(target_path),
                "check_orientation": check_orientation,
                "skip_full_page": skip_full_page,
            }
            if cell_rois:
                payload["cell_rois"] = cell_rois
            if region_crops:
                payload["region_crops"] = region_crops
            if save_rotated_path:
                payload["save_rotated_path"] = os.path.abspath(save_rotated_path)

            res = self._dispatch_request(payload)
            if not res.get("ok"):
                return PaddleOCRResult(
                    available=True,
                    error=res.get("error", "Unknown PaddleOCR failure"),
                    warnings=[res.get("error", "OCR execution failed")],
                    elapsed_ms=round((time.time() - t0) * 1000, 1),
                )

            texts = res.get("rec_texts", [])
            scores = res.get("rec_scores", [])
            boxes = res.get("rec_boxes", [])

            lines: List[OcrLine] = []
            for i, txt in enumerate(texts):
                sc = float(scores[i]) if i < len(scores) else 0.0
                bx: Optional[Box] = None
                if i < len(boxes) and len(boxes[i]) == 4:
                    b = boxes[i]
                    bx = (float(b[0]), float(b[1]), float(b[2]), float(b[3]))
                lines.append(OcrLine(text=str(txt), score=sc, box=bx))

            sz = res.get("image_size", [0, 0])
            warnings: List[str] = []
            if not lines:
                warnings.append("No text detected by OCR engine.")
            elif res.get("applied_rotation_cw", 0) != 0:
                warnings.append(
                    f"Image orientation corrected automatically (detected {res.get('orientation_detected')} deg)."
                )

            return PaddleOCRResult(
                available=True,
                lines=lines,
                image_size=(int(sz[0]), int(sz[1])) if len(sz) == 2 else (0, 0),
                orientation_detected=int(res.get("orientation_detected", 0)),
                orientation_confidence=float(res.get("orientation_confidence", 1.0)),
                applied_rotation_cw=int(res.get("applied_rotation_cw", 0)),
                cell_readings=res.get("cell_readings", []),
                region_results=res.get("region_results", []),
                warnings=warnings,
                elapsed_ms=round((time.time() - t0) * 1000, 1),
            )
        except Exception as exc:
            logger.error("PaddleOCR error: %s", exc)
            return PaddleOCRResult(
                available=False,
                error=str(exc),
                warnings=[f"OCR processing failure: {str(exc)}"],
                elapsed_ms=round((time.time() - t0) * 1000, 1),
            )
        finally:
            if temp_path and os.path.exists(temp_path):
                try:
                    os.remove(temp_path)
                except OSError:
                    pass

    def shutdown(self) -> None:
        if self._proc is not None:
            try:
                if self._proc.poll() is None and self._proc.stdin:
                    self._proc.stdin.write("__EXIT__\n")
                    self._proc.stdin.flush()
                    self._proc.wait(timeout=2)
            except Exception:
                try:
                    self._proc.kill()
                except Exception:
                    pass
            finally:
                for stream in (self._proc.stdin, self._proc.stdout, self._proc.stderr):
                    if stream is not None:
                        try:
                            stream.close()
                        except Exception:
                            pass
                self._proc = None


_default_paddle_engine: Optional[PaddleOCREngine] = None


def get_paddle_engine() -> PaddleOCREngine:
    global _default_paddle_engine
    if _default_paddle_engine is None:
        _default_paddle_engine = PaddleOCREngine()
    return _default_paddle_engine
