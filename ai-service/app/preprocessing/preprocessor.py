"""
Phase 7.1: OpenCV Image Preprocessing Module

Performs non-destructive preprocessing for laboratory record photographs:
  - Image loading & validation (magic/decode/dimension checks)
  - Resolution inspection
  - Noise reduction (bilateral filtering)
  - Grayscale conversion
  - Contrast enhancement via CLAHE
  - Adaptive Gaussian thresholding
  - Text/table-line skew detection and correction
  - Cardinal orientation helpers (90/180/270 deg)

IMPORTANT: Original uploaded evidence is NEVER modified or overwritten.
Processed variants are saved separately when `save_outputs=True`.
"""
from __future__ import annotations

import os
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np

from ..quality.quality_analyzer import ImageQualityAnalyzer


DEFAULT_PROCESSED_DIR = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "..", "storage", "processed")
)


@dataclass
class PreprocessingResult:
    original_image: np.ndarray
    deskewed_color: np.ndarray
    enhanced_gray: np.ndarray
    enhanced_bgr: np.ndarray
    adaptive_binary: np.ndarray
    original_resolution: Dict[str, int]
    processed_resolution: Dict[str, int]
    skew_angle_deg: float = 0.0
    skew_corrected: bool = False
    orientation_angle_deg: int = 0
    blur_score: float = 1.0
    brightness: float = 0.5
    contrast: float = 0.5
    quality_decision: str = "GOOD"
    warnings: List[str] = field(default_factory=list)
    saved_paths: Dict[str, str] = field(default_factory=dict)

    def to_metadata_dict(self) -> Dict[str, Any]:
        return {
            "originalResolution": self.original_resolution,
            "processedResolution": self.processed_resolution,
            "skewAngleDeg": round(self.skew_angle_deg, 2),
            "skewCorrected": self.skew_corrected,
            "orientationAngleDeg": self.orientation_angle_deg,
            "blurScore": self.blur_score,
            "brightness": self.brightness,
            "contrast": self.contrast,
            "qualityDecision": self.quality_decision,
            "warnings": list(self.warnings),
            "savedPaths": dict(self.saved_paths),
        }


class ImagePreprocessor:
    """Reusable OpenCV preprocessing pipeline preserving original evidence."""

    def __init__(self, processed_dir: Optional[str] = None):
        self.processed_dir = processed_dir or DEFAULT_PROCESSED_DIR
        self.quality_analyzer = ImageQualityAnalyzer()

    @staticmethod
    def load_and_validate(
        image_bytes: Optional[bytes] = None,
        image_path: Optional[str] = None,
        min_dim: int = 40,
    ) -> np.ndarray:
        """Load image from bytes or path and validate it is a decodable non-trivial image."""
        if image_bytes is None and not image_path:
            raise ValueError("Either image_bytes or image_path must be provided.")

        if image_path is not None:
            if not os.path.exists(image_path) or not os.path.isfile(image_path):
                raise ValueError(f"Image file not found: {image_path}")
            with open(image_path, "rb") as f:
                image_bytes = f.read()

        if not image_bytes or len(image_bytes) < 64:
            raise ValueError("Invalid image file: file is empty or truncated.")

        nparr = np.frombuffer(image_bytes, np.uint8)
        img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
        if img is None:
            raise ValueError("Unsupported or corrupted image file: unable to decode buffer.")

        h, w = img.shape[:2]
        if h < min_dim or w < min_dim:
            raise ValueError(f"Image dimensions too small ({w}x{h}); minimum {min_dim}x{min_dim} required.")

        return img

    @staticmethod
    def detect_skew_angle(gray: np.ndarray) -> float:
        """
        Estimate document skew angle in degrees within [-15, +15].
        Uses Hough line segments near horizontal (text baselines & table rules).
        Returns 0.0 when no reliable skew signal is detected.
        """
        h, w = gray.shape[:2]
        if h < 80 or w < 80:
            return 0.0

        blurred = cv2.GaussianBlur(gray, (5, 5), 0)
        edges = cv2.Canny(blurred, 50, 150, apertureSize=3)
        min_len = max(40, int(w * 0.15))
        lines = cv2.HoughLinesP(
            edges, 1, np.pi / 180.0, threshold=60, minLineLength=min_len, maxLineGap=20
        )
        if lines is None:
            return 0.0

        angles: List[float] = []
        for x1, y1, x2, y2 in np.reshape(lines, (-1, 4)):
            dx = x2 - x1
            dy = y2 - y1
            if abs(dx) < 10:
                continue
            angle = float(np.degrees(np.arctan2(dy, dx)))
            # Consider only near-horizontal ruled lines / text lines
            if -15.0 <= angle <= 15.0:
                angles.append(angle)

        if len(angles) < 3:
            return 0.0

        median_angle = float(np.median(angles))
        return median_angle

    @staticmethod
    def rotate_bound(img: np.ndarray, angle_deg: float) -> np.ndarray:
        """Rotate image around center keeping border pixels replicated (avoids black triangles)."""
        if abs(angle_deg) < 0.05:
            return img.copy()
        h, w = img.shape[:2]
        center = (w / 2.0, h / 2.0)
        rot_mat = cv2.getRotationMatrix2D(center, angle_deg, 1.0)
        cos = abs(rot_mat[0, 0])
        sin = abs(rot_mat[0, 1])
        new_w = int((h * sin) + (w * cos))
        new_h = int((h * cos) + (w * sin))
        rot_mat[0, 2] += (new_w / 2.0) - center[0]
        rot_mat[1, 2] += (new_h / 2.0) - center[1]
        return cv2.warpAffine(
            img,
            rot_mat,
            (new_w, new_h),
            flags=cv2.INTER_CUBIC,
            borderMode=cv2.BORDER_REPLICATE,
        )

    @staticmethod
    def rotate_cardinal(img: np.ndarray, clockwise_deg: int) -> np.ndarray:
        """Rotate image by 0, 90, 180, or 270 degrees clockwise."""
        deg = clockwise_deg % 360
        if deg == 90:
            return cv2.rotate(img, cv2.ROTATE_90_CLOCKWISE)
        if deg == 180:
            return cv2.rotate(img, cv2.ROTATE_180)
        if deg == 270:
            return cv2.rotate(img, cv2.ROTATE_90_COUNTERCLOCKWISE)
        return img.copy()

    @staticmethod
    def soft_ink_boost(img: np.ndarray) -> np.ndarray:
        """
        Darken blue and red pen ink while brightening grey paper background toward white,
        preserving anti-aliased strokes (avoids binary breaks on faint '7' top bars).
        """
        if len(img.shape) == 2:
            bgr = cv2.cvtColor(img, cv2.COLOR_GRAY2BGR)
        else:
            bgr = img
        f = bgr.astype(np.float32)
        b, g, r = f[:, :, 0], f[:, :, 1], f[:, :, 2]
        luma = 0.299 * r + 0.587 * g + 0.114 * b
        chroma = np.maximum(np.abs(r - g), np.abs(b - r))
        bg = cv2.medianBlur(bgr, 25).astype(np.float32)
        bg_luma = 0.299 * bg[:, :, 2] + 0.587 * bg[:, :, 1] + 0.114 * bg[:, :, 0]
        diff = np.clip(bg_luma - luma + 0.8 * chroma, 0, 255)
        out = np.clip(255.0 - diff * 2.4, 0, 255).astype(np.uint8)
        return cv2.cvtColor(out, cv2.COLOR_GRAY2BGR)

    def preprocess(
        self,
        image_bytes: Optional[bytes] = None,
        image_path: Optional[str] = None,
        prefix: str = "doc",
        save_outputs: bool = True,
        output_dir: Optional[str] = None,
    ) -> PreprocessingResult:
        """
        Run full OpenCV preprocessing without modifying the original image.
        Produces:
          - noise-reduced color image
          - CLAHE contrast-enhanced grayscale & BGR image (ideal for PaddleOCR on low-light/shadowed pages)
          - adaptive threshold binary image
          - deskewed image when skew exceeds 0.5 degrees
        """
        original = self.load_and_validate(image_bytes=image_bytes, image_path=image_path)
        orig_h, orig_w = original.shape[:2]
        orig_res = {"width": int(orig_w), "height": int(orig_h)}

        # Reuse existing ImageQualityAnalyzer
        quality = self.quality_analyzer.analyze(original)
        warnings: List[str] = list(quality.suspicionFlags)

        if orig_w < 400 or orig_h < 400:
            warnings.append(f"Low resolution ({orig_w}x{orig_h}) may reduce handwritten OCR accuracy.")

        # 1. Noise reduction while preserving strokes
        denoised_color = cv2.bilateralFilter(original, d=7, sigmaColor=50, sigmaSpace=50)

        # 2. Grayscale conversion
        gray = cv2.cvtColor(denoised_color, cv2.COLOR_BGR2GRAY)

        # 3. Skew detection & correction
        skew_angle = self.detect_skew_angle(gray)
        skew_corrected = False
        if 0.5 <= abs(skew_angle) <= 15.0:
            # Rotate by +skew_angle in cv2.getRotationMatrix2D (CCW positive)
            # When lines tilt downward to right (dy/dx > 0, angle > 0), rotating CCW by +angle levels them.
            deskewed_color = self.rotate_bound(denoised_color, skew_angle)
            gray_work = cv2.cvtColor(deskewed_color, cv2.COLOR_BGR2GRAY)
            skew_corrected = True
        else:
            deskewed_color = denoised_color.copy()
            gray_work = gray

        # 4. Contrast enhancement via CLAHE (helps uneven/poor lighting)
        clahe = cv2.createCLAHE(clipLimit=2.5, tileGridSize=(8, 8))
        enhanced_gray = clahe.apply(gray_work)
        enhanced_bgr = cv2.cvtColor(enhanced_gray, cv2.COLOR_GRAY2BGR)

        # 5. Adaptive Gaussian thresholding
        block_size = 31 if min(gray_work.shape[:2]) >= 120 else 15
        adaptive_binary = cv2.adaptiveThreshold(
            enhanced_gray,
            255,
            cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
            cv2.THRESH_BINARY,
            block_size,
            10,
        )

        proc_h, proc_w = deskewed_color.shape[:2]
        proc_res = {"width": int(proc_w), "height": int(proc_h)}

        saved_paths: Dict[str, str] = {}
        if save_outputs:
            target_dir = output_dir or self.processed_dir
            os.makedirs(target_dir, exist_ok=True)
            safe_prefix = "".join(c if c.isalnum() or c in ("-", "_") else "_" for c in prefix)
            tag = f"{safe_prefix}_{int(time.time() * 1000)}_{uuid.uuid4().hex[:8]}"

            deskewed_path = os.path.join(target_dir, f"{tag}_deskewed.png")
            enhanced_path = os.path.join(target_dir, f"{tag}_clahe.png")
            binary_path = os.path.join(target_dir, f"{tag}_binary.png")

            cv2.imwrite(deskewed_path, deskewed_color)
            cv2.imwrite(enhanced_path, enhanced_gray)
            cv2.imwrite(binary_path, adaptive_binary)

            saved_paths = {
                "deskewedColor": deskewed_path,
                "claheEnhanced": enhanced_path,
                "adaptiveBinary": binary_path,
            }

        return PreprocessingResult(
            original_image=original,
            deskewed_color=deskewed_color,
            enhanced_gray=enhanced_gray,
            enhanced_bgr=enhanced_bgr,
            adaptive_binary=adaptive_binary,
            original_resolution=orig_res,
            processed_resolution=proc_res,
            skew_angle_deg=skew_angle,
            skew_corrected=skew_corrected,
            orientation_angle_deg=0,
            blur_score=quality.blurScore,
            brightness=quality.brightness,
            contrast=quality.contrast,
            quality_decision=quality.decision,
            warnings=warnings,
            saved_paths=saved_paths,
        )
