"""
Persistent PaddleOCR Worker Process

Runs inside the PaddleOCR environment (ai/.venv) and serves OCR requests over
JSON lines on stdin/stdout so PaddleOCR models load ONCE and remain warm.

Reuses the exact PaddleOCR configuration validated in ai/inference/ocr_page.py:
  - DocImgOrientationClassification (PP-LCNet_x1_0_doc_ori) for 90/180/270 detection
  - PaddleOCR(use_doc_orientation_classify=False, use_doc_unwarping=False, use_textline_orientation=True)
  - Optional cell-level digit isolation & recognition (adapted from ai/inference/read_cells.py)
"""
from __future__ import annotations

import json
import os
import re
import sys
import traceback
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np


def _log(msg: str) -> None:
    sys.stderr.write(f"[paddle_worker] {msg}\n")
    sys.stderr.flush()


def _soft_ink_boost(img: np.ndarray) -> np.ndarray:
    """Darken blue/red pen ink strokes while brightening grey paper toward white."""
    f = img.astype(np.float32)
    b, g, r = f[:, :, 0], f[:, :, 1], f[:, :, 2]
    luma = 0.299 * r + 0.587 * g + 0.114 * b
    chroma = np.maximum(np.abs(r - g), np.abs(b - r))
    bg = cv2.medianBlur(img, 25).astype(np.float32)
    bg_luma = 0.299 * bg[:, :, 2] + 0.587 * bg[:, :, 1] + 0.114 * bg[:, :, 0]
    diff = np.clip(bg_luma - luma + 0.8 * chroma, 0, 255)
    out = np.clip(255.0 - diff * 2.4, 0, 255).astype(np.uint8)
    return cv2.cvtColor(out, cv2.COLOR_GRAY2BGR)


def _clahe_bgr(img: np.ndarray) -> np.ndarray:
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) if len(img.shape) == 3 else img
    enhanced = cv2.createCLAHE(clipLimit=2.5, tileGridSize=(8, 8)).apply(gray)
    return cv2.cvtColor(enhanced, cv2.COLOR_GRAY2BGR)


def _red_ink_isolated(img: np.ndarray) -> Optional[np.ndarray]:
    """Isolate red-pen ink strokes against white background when chrominance exists."""
    b, g, r = cv2.split(img)
    red_diff = np.clip(r.astype(np.int16) - ((g.astype(np.int16) + b.astype(np.int16)) // 2), 0, 255).astype(np.uint8)
    if int(np.max(red_diff)) < 16:
        return None
    enhanced = np.clip(255.0 - red_diff.astype(np.float32) * 3.0, 0, 255).astype(np.uint8)
    return cv2.cvtColor(enhanced, cv2.COLOR_GRAY2BGR)


def _rotate_cardinal(img: np.ndarray, cw_deg: int) -> np.ndarray:
    deg = cw_deg % 360
    if deg == 90:
        return cv2.rotate(img, cv2.ROTATE_90_CLOCKWISE)
    if deg == 180:
        return cv2.rotate(img, cv2.ROTATE_180)
    if deg == 270:
        return cv2.rotate(img, cv2.ROTATE_90_COUNTERCLOCKWISE)
    return img


def _isolate_cell_digits(cell: np.ndarray) -> Tuple[Optional[np.ndarray], float]:
    """
    Remove table rules and isolate handwritten/printed digits in a cell crop.
    Adapted from ai/inference/read_cells.py, with red/blue ink contrast boost.
    """
    if cell is None or cell.size == 0 or cell.shape[0] < 8 or cell.shape[1] < 8:
        return None, 0.0

    # Boost contrast for colored (red/blue) pen ink against white paper before grayscale
    if len(cell.shape) == 3:
        b, g_ch, r = cv2.split(cell)
        # Minimum across channels highlights dark ink AND red/blue ink (which has low B or low G)
        dark_ink = np.minimum(np.minimum(b, g_ch), r)
        g = dark_ink
    else:
        g = cell

    g = cv2.createCLAHE(2.0, (4, 4)).apply(g)
    bw = cv2.adaptiveThreshold(
        g, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 31, 12
    )
    h, w = bw.shape
    vk = cv2.getStructuringElement(cv2.MORPH_RECT, (1, max(10, h // 2)))
    hk = cv2.getStructuringElement(cv2.MORPH_RECT, (max(10, w // 2), 1))
    rules = cv2.bitwise_or(
        cv2.morphologyEx(bw, cv2.MORPH_OPEN, vk),
        cv2.morphologyEx(bw, cv2.MORPH_OPEN, hk),
    )
    ink = cv2.subtract(bw, cv2.dilate(rules, np.ones((3, 3), np.uint8)))
    n, labels, stats, _ = cv2.connectedComponentsWithStats(ink, connectivity=8)
    keep = np.zeros_like(ink)
    for i in range(1, n):
        area = stats[i, cv2.CC_STAT_AREA]
        ch = stats[i, cv2.CC_STAT_HEIGHT]
        cw = stats[i, cv2.CC_STAT_WIDTH]
        # Ignore full-width/height border remnants
        if ch > 0.92 * h and cw > 0.92 * w:
            continue
        if area >= max(6, int(0.0012 * h * w)) and ch >= max(4, int(0.10 * h)):
            keep[labels == i] = 255

    frac = float(np.count_nonzero(keep)) / max(h * w, 1)
    if frac < 0.003:
        return None, frac

    ys, xs = np.nonzero(keep)
    x1, x2, y1, y2 = int(xs.min()), int(xs.max()), int(ys.min()), int(ys.max())
    pad = max(6, int(0.35 * (y2 - y1 + 1)))
    glyph = 255 - keep[max(0, y1 - pad): y2 + pad + 1, max(0, x1 - pad): x2 + pad + 1]
    gh, gw = glyph.shape
    if gw < 3 * gh:
        canvas = np.full((gh, 3 * gh), 255, np.uint8)
        off = (3 * gh - gw) // 2
        canvas[:, off: off + gw] = glyph
        glyph = canvas
    return cv2.cvtColor(glyph, cv2.COLOR_GRAY2BGR), frac


class _WorkerModels:
    def __init__(self) -> None:
        self._ocr = None
        self._ori = None
        self._rec_v5 = None
        self._rec_v6 = None

    def get_ocr(self):
        if self._ocr is None:
            from paddleocr import PaddleOCR

            _log("Initializing PaddleOCR...")
            self._ocr = PaddleOCR(
                use_doc_orientation_classify=False,
                use_doc_unwarping=False,
                use_textline_orientation=True,
            )
            _log("PaddleOCR ready.")
        return self._ocr

    def get_ori(self):
        if self._ori is None:
            from paddleocr import DocImgOrientationClassification

            _log("Initializing DocImgOrientationClassification...")
            self._ori = DocImgOrientationClassification(model_name="PP-LCNet_x1_0_doc_ori")
            _log("DocImgOrientationClassification ready.")
        return self._ori

    def get_rec_readers(self):
        if self._rec_v6 is None:
            from paddleocr import TextRecognition

            _log("Initializing TextRecognition model (PP-OCRv6_medium_rec)...")
            self._rec_v6 = TextRecognition(model_name="PP-OCRv6_medium_rec")
            _log("TextRecognition model ready.")
        return [("v6", self._rec_v6)]


def process_request(models: _WorkerModels, req: Dict[str, Any]) -> Dict[str, Any]:
    image_path = req.get("image_path")
    if not image_path or not os.path.exists(image_path):
        return {"ok": False, "error": f"Image not found: {image_path}"}

    img = cv2.imread(image_path)
    if img is None:
        return {"ok": False, "error": f"Cannot decode image: {image_path}"}

    check_orientation = bool(req.get("check_orientation", True))
    detected_angle = 0
    ori_score = 1.0
    applied_rotation_cw = 0

    if check_orientation:
        try:
            ori_model = models.get_ori()
            ori_res = list(ori_model.predict(img))
            if ori_res:
                j = ori_res[0].json
                j = j.get("res", j)
                labels = j.get("label_names") or ["0"]
                scores = j.get("scores") or [0.0]
                detected_angle = int(str(labels[0]))
                ori_score = float(scores[0])
                # Model outputs detected clockwise angle (e.g. '90' -> rotated 90 CW)
                if detected_angle in (90, 180, 270) and ori_score >= 0.70:
                    applied_rotation_cw = (360 - detected_angle) % 360
                    img = _rotate_cardinal(img, applied_rotation_cw)
        except Exception as e:
            _log(f"Orientation classify warning: {e}")

    h, w = img.shape[:2]

    ocr = models.get_ocr()
    texts: List[str] = []
    scores: List[float] = []
    boxes: List[List[float]] = []

    if not req.get("skip_full_page", False):
        results = list(ocr.predict(img))
        if results:
            data = results[0].json
            data = data.get("res", data)
            texts = [str(t) for t in data.get("rec_texts", [])]
            scores = [float(s) for s in data.get("rec_scores", [])]
            boxes = [[float(v) for v in b] for b in data.get("rec_boxes", [])]

    # Phase 7.2: Region-based PaddleOCR (det+rec) on cropped & upscaled cell/table regions
    region_results: List[Dict[str, Any]] = []
    region_crops = req.get("region_crops") or []
    if region_crops:
        requested_variants = {v for rc in region_crops for v in rc.get("variants", ["raw", "ink_boost"])}
        img_variants: Dict[str, np.ndarray] = {"raw": img}
        if "ink_boost" in requested_variants:
            img_variants["ink_boost"] = _soft_ink_boost(img)
        if "clahe" in requested_variants:
            img_variants["clahe"] = _clahe_bgr(img)
        if "red_ink" in requested_variants:
            red_full = _red_ink_isolated(img)
            if red_full is not None:
                img_variants["red_ink"] = red_full

        for rc in region_crops:
            key = rc.get("key", "region")
            x1 = max(0, int(rc["x1"]))
            y1 = max(0, int(rc["y1"]))
            x2 = min(w, int(rc["x2"]))
            y2 = min(h, int(rc["y2"]))
            inset = int(rc.get("inset", 2))
            if (x2 - x1) > inset * 2 + 8:
                x1 += inset
                x2 -= inset
            if (y2 - y1) > inset * 2 + 8:
                y1 += inset
                y2 -= inset

            scale = float(rc.get("scale", 2.5))
            variants_out: Dict[str, Any] = {}
            if x2 > x1 and y2 > y1:
                for vname in rc.get("variants", ["raw", "ink_boost"]):
                    src_img = img_variants.get(vname)
                    if src_img is None:
                        continue
                    crop = src_img[y1:y2, x1:x2]
                    if scale != 1.0:
                        crop = cv2.resize(crop, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
                    padded = cv2.copyMakeBorder(crop, 14, 14, 20, 20, cv2.BORDER_CONSTANT, value=(255, 255, 255))
                    try:
                        r_list = list(ocr.predict(padded))
                        if r_list:
                            rj = r_list[0].json
                            rj = rj.get("res", rj)
                            variants_out[vname] = {
                                "texts": [str(t) for t in rj.get("rec_texts", [])],
                                "scores": [round(float(s), 4) for s in rj.get("rec_scores", [])],
                                "boxes": [[float(v) for v in b] for b in rj.get("rec_boxes", [])],
                            }
                        else:
                            variants_out[vname] = {"texts": [], "scores": [], "boxes": []}
                    except Exception as exc:
                        variants_out[vname] = {"texts": [], "scores": [], "boxes": [], "error": str(exc)}
            region_results.append({"key": key, "box": [x1, y1, x2, y2], "variants": variants_out})

    # Optional targeted cell recognition for cropped cell ROIs (normalized or pixel rects)
    cell_readings: List[Dict[str, Any]] = []
    cell_rois = req.get("cell_rois") or []
    if cell_rois:
        readers = models.get_rec_readers()
        for roi in cell_rois:
            key = roi.get("key", "cell")
            x1 = max(0, int(roi["x1"]))
            y1 = max(0, int(roi["y1"]))
            x2 = min(w, int(roi["x2"]))
            y2 = min(h, int(roi["y2"]))
            crop = img[y1:y2, x1:x2]
            if crop.size == 0:
                cell_readings.append({"key": key, "text": None, "score": 0.0, "empty": True})
                continue

            raw = cv2.resize(crop, None, fx=3, fy=3, interpolation=cv2.INTER_CUBIC)
            iso, frac = _isolate_cell_digits(crop)
            if iso is None:
                cell_readings.append({"key": key, "text": None, "score": 0.0, "empty": True, "ink_fraction": round(frac, 4)})
                continue

            candidates: List[Dict[str, Any]] = []
            for variant_name, vimg in (("raw", raw), ("iso", iso)):
                for rname, reader in readers:
                    try:
                        r_res = list(reader.predict(input=vimg, batch_size=1))
                        if r_res:
                            rj = r_res[0].json
                            rj = rj.get("res", rj)
                            r_text = str(rj.get("rec_text", "")).strip()
                            r_score = float(rj.get("rec_score", 0.0))
                            candidates.append({
                                "reader": rname,
                                "variant": variant_name,
                                "text": r_text,
                                "score": round(r_score, 4),
                            })
                    except Exception:
                        pass
            cell_readings.append({
                "key": key,
                "empty": False,
                "ink_fraction": round(frac, 4),
                "candidates": candidates,
            })

    # If rotation was applied, optionally write rotated upright copy if requested
    rotated_out_path = req.get("save_rotated_path")
    if applied_rotation_cw != 0 and rotated_out_path:
        os.makedirs(os.path.dirname(rotated_out_path) or ".", exist_ok=True)
        cv2.imwrite(rotated_out_path, img)

    return {
        "ok": True,
        "image_size": [w, h],
        "orientation_detected": detected_angle,
        "orientation_confidence": round(ori_score, 4),
        "applied_rotation_cw": applied_rotation_cw,
        "rec_texts": texts,
        "rec_scores": scores,
        "rec_boxes": boxes,
        "cell_readings": cell_readings,
        "region_results": region_results,
    }


def main() -> None:
    if len(sys.argv) >= 2 and sys.argv[1] == "--oneshot":
        payload = json.loads(sys.argv[2])
        models = _WorkerModels()
        res = process_request(models, payload)
        print(json.dumps(res, ensure_ascii=False), flush=True)
        return

    models = _WorkerModels()
    # Signal readiness
    print(json.dumps({"ready": True}), flush=True)

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        if line == "__EXIT__":
            break
        try:
            req = json.loads(line)
            if req.get("ping"):
                print(json.dumps({"ok": True, "pong": True}), flush=True)
                continue
            res = process_request(models, req)
            print(json.dumps(res, ensure_ascii=False), flush=True)
        except Exception as exc:
            _log(traceback.format_exc())
            print(json.dumps({"ok": False, "error": str(exc)}), flush=True)


if __name__ == "__main__":
    main()
