"""
Phase 7.1: Unified AI Image Processing + PaddleOCR Extraction Pipeline

Coordinates:
  1. OpenCV non-destructive preprocessing (validation, resolution, blur/light quality,
     CLAHE, denoising, adaptive thresholding, skew correction, separate output saving).
  2. Document orientation classification & correction (0/90/180/270 deg).
  3. PaddleOCR line extraction (text + confidence + bounding boxes).
  4. Document type classification ('contents' vs 'endbox' vs 'unknown').
  5. Structured extraction:
     - Contents: multi-row extraction via `parse_contents` (+ pilot card fallback),
       with cell-level numeric re-verification when page/marks are missing/ambiguous.
     - Endbox: component marks (preLab, execution, result, postLab, labRecord, total),
       page number, signature detection & text, confidence, and warnings.
  6. Graceful failure handling: never crashes on blurry/corrupt/unreadable images,
     never invents missing values.
"""
from __future__ import annotations

import logging
import os
import re
import statistics
from collections import Counter
from typing import Any, Dict, List, Optional, Sequence, Tuple

from ..ocr.paddle_provider import PaddleOCREngine, PaddleOCRResult, get_paddle_engine
from ..preprocessing.preprocessor import ImagePreprocessor, PreprocessingResult
from ..signature.signature_verifier import StrokeDensitySignatureProvider
from ..structure.layout_detector import (
    ContentsLayoutResult,
    EndBoxLayoutResult,
    detect_contents_layout,
    detect_endbox_layout,
)
from .contents_parser import (
    DATE_RE,
    DEFAULT_MAX_MARKS,
    ROW_START_RE,
    OcrLine,
    _find_columns,
    parse_contents,
)
from .endbox_parser import compute_arithmetic_check, parse_endbox

logger = logging.getLogger("securelab.ocr_pipeline")

ISO_DATE_RE = re.compile(r"(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)")
PAGE_RANGE_RE = re.compile(r"^\s*(\d{1,3})\s*(?:-\s*\d{1,3})?\s*$")
PILOT_NUM_RE = re.compile(r"^\s*(\d{1,3}(?:\.\d{1,2})?)\s*$")


def identify_document_type(lines: Sequence[OcrLine]) -> Tuple[str, float]:
    """
    Classify whether an image is a 'contents' page, an 'endbox' page, or 'unknown'
    based on recognized headings and keywords.
    """
    joined = " ".join(ln.text.lower() for ln in lines)

    contents_hits = 0
    for kw in (
        "contents",
        "name of the experiment",
        "name of experiment",
        "s. no",
        "s.no",
        "sign with",
        "page no",
    ):
        if kw in joined:
            contents_hits += 1
    date_rows = sum(1 for ln in lines if DATE_RE.search(ln.text) or ISO_DATE_RE.search(ln.text))
    if date_rows >= 2:
        contents_hits += 2
    elif date_rows == 1 and ("exp" in joined and "page" in joined and "marks" in joined):
        contents_hits += 2

    endbox_hits = 0
    for kw in (
        "pre lab",
        "pre-lab",
        "experiment execution",
        "experimental conduction",
        "result & interpretation",
        "post lab",
        "post-lab",
        "lab record",
        "marks allotted",
        "marks awarded",
        "continuous evaluation scheme",
        "total mark awarded",
        "viva-voce",
    ):
        if kw in joined:
            endbox_hits += 1

    # Fuzzy check for common OCR distortions of endbox row names
    if endbox_hits == 0:
        from .endbox_parser import match_endbox_row_key
        matched_keys = {match_endbox_row_key(ln.text) for ln in lines}
        matched_keys.discard(None)
        if len(matched_keys) >= 3:
            endbox_hits += len(matched_keys)

    if contents_hits > endbox_hits and contents_hits >= 2:
        return "contents", min(0.98, 0.65 + 0.08 * contents_hits)
    if endbox_hits > contents_hits and endbox_hits >= 2:
        return "endbox", min(0.98, 0.65 + 0.08 * endbox_hits)
    if contents_hits >= 1 and endbox_hits == 0:
        return "contents", 0.65
    if endbox_hits >= 1 and contents_hits == 0:
        return "endbox", 0.65
    return "unknown", 0.0


def _consensus_numeric_from_cell(cell_reading: Dict[str, Any]) -> Tuple[Optional[str], float]:
    """
    Agree-by-majority helper adapted from ai/inference/read_cells.py.
    Accepts a reading ONLY when >= 3 out of 4 model/variant predictions agree
    (or >= 2 out of 2 if only 2 predictions succeeded with high confidence >= 0.85).
    """
    if cell_reading.get("empty"):
        return None, 0.0
    candidates = cell_reading.get("candidates") or []
    valid_vals: List[Tuple[str, float]] = []
    for c in candidates:
        t = re.sub(r"\s+", "", str(c.get("text", "")))
        if re.fullmatch(r"\d{1,3}(\.\d{1,2})?", t):
            valid_vals.append((t, float(c.get("score", 0.0))))

    if not valid_vals:
        return None, 0.0

    counts = Counter(v for v, _ in valid_vals)
    top_val, cnt = counts.most_common(1)[0]
    top_scores = [s for v, s in valid_vals if v == top_val]
    avg_score = sum(top_scores) / len(top_scores)

    if cnt >= 3 or (len(candidates) <= 2 and cnt == len(candidates) and avg_score >= 0.85):
        return top_val, round(avg_score, 2)
    return None, 0.0


def _parse_pilot_contents_fallback(lines: Sequence[OcrLine]) -> List[Dict[str, Any]]:
    """
    Handle structured pilot contents cards (EXP | DATE | NAME OF EXPERIMENT | PAGE | MARKS | SIGN)
    that use YYYY-MM-DD dates and X-Y page ranges.
    """
    iso_idx = next((i for i, ln in enumerate(lines) if ISO_DATE_RE.search(ln.text)), None)
    if iso_idx is None:
        return []

    date_ln = lines[iso_idx]
    date_m = ISO_DATE_RE.search(date_ln.text)
    iso_date = date_m.group(0) if date_m else None

    # Gather row tokens roughly on the same horizontal band as date_ln
    cy_ref = (date_ln.box[1] + date_ln.box[3]) / 2.0 if date_ln.box else None
    row_tokens: List[OcrLine] = []
    for ln in lines:
        if ln.box and cy_ref is not None:
            cy = (ln.box[1] + ln.box[3]) / 2.0
            if abs(cy - cy_ref) <= 45:
                row_tokens.append(ln)
    if not row_tokens:
        row_tokens = list(lines)

    row_tokens.sort(key=lambda ln: ln.box[0] if ln.box else 0.0)

    exp_no: Optional[str] = None
    title_parts: List[str] = []
    page_no: Optional[str] = None
    marks: Optional[str] = None
    scores: List[float] = []

    for ln in row_tokens:
        txt = ln.text.strip()
        low = txt.lower()
        if low in ("exp", "date", "name of experiment", "page", "marks", "sign"):
            continue
        scores.append(ln.score)
        if ISO_DATE_RE.search(txt):
            continue
        if exp_no is None and re.fullmatch(r"\d{1,2}", txt):
            exp_no = txt.zfill(2)
        elif page_no is None and re.fullmatch(r"\d{1,3}\s*-\s*\d{1,3}", txt):
            page_no = txt.replace(" ", "")
        elif marks is None and re.fullmatch(r"\d{1,2}\.\d{1,2}", txt):
            marks = txt
        elif len(txt) >= 4 and re.search(r"[a-zA-Z]{3,}", txt):
            title_parts.append(txt)

    if not exp_no and not title_parts:
        return []

    avg_conf = round(sum(scores) / len(scores), 2) if scores else 0.70
    return [
        {
            "experimentNumber": exp_no,
            "experimentTitle": " ".join(title_parts) if title_parts else None,
            "date": iso_date,
            "pageNumber": page_no,
            "marks": marks,
            "signatureDetected": None,
            "confidence": avg_conf,
            "flags": ["pilot_card_layout"],
            "rawLines": [ln.text for ln in row_tokens],
        }
    ]


class Phase71OCRPipeline:
    """Reusable image preprocessing + PaddleOCR structured extraction pipeline."""

    def __init__(
        self,
        preprocessor: Optional[ImagePreprocessor] = None,
        paddle_engine: Optional[PaddleOCREngine] = None,
    ):
        self.preprocessor = preprocessor or ImagePreprocessor()
        self.paddle_engine = paddle_engine or get_paddle_engine()
        self.signature_verifier = StrokeDensitySignatureProvider()

    def _run_ocr_with_lighting_adaptation(
        self,
        prep: PreprocessingResult,
        check_orientation: bool = True,
    ) -> PaddleOCRResult:
        """
        Run PaddleOCR on deskewed color image; if lighting/contrast is poor or
        initial pass detects very few lines, also try CLAHE-enhanced image and
        keep whichever yields richer confident text.
        """
        is_poor_lighting = prep.brightness < 0.38 or prep.contrast < 0.30
        primary_img = prep.enhanced_bgr if is_poor_lighting else prep.deskewed_color

        res = self.paddle_engine.run_ocr(
            image=primary_img,
            check_orientation=check_orientation,
        )
        if not res.available:
            return res

        if len(res.lines) < 3 and not is_poor_lighting:
            alt = self.paddle_engine.run_ocr(
                image=prep.enhanced_bgr,
                check_orientation=check_orientation,
            )
            if alt.available and len(alt.lines) > len(res.lines):
                alt.warnings.append("Used CLAHE contrast-enhanced image to improve text recovery.")
                return alt

        if is_poor_lighting:
            res.warnings.append("Low lighting/contrast detected; processed with CLAHE enhancement.")
        return res

    def _contents_cell_rois(
        self, lines: Sequence[OcrLine], img_w: int, img_h: int
    ) -> List[Dict[str, Any]]:
        anchors = [i for i, ln in enumerate(lines) if DATE_RE.search(ln.text) or ROW_START_RE.match(ln.text)]
        if not anchors:
            return []
        cols = _find_columns(lines[: anchors[0]])
        if cols is None:
            return []
        tops = [lines[i].box[1] for i in anchors if lines[i].box is not None]
        if len(tops) != len(anchors):
            return []
        pitch = statistics.median(b - a for a, b in zip(tops, tops[1:])) if len(tops) > 1 else img_h * 0.07
        pad = 0.09 * pitch

        rois: List[Dict[str, Any]] = []
        for k, top in enumerate(tops):
            y1 = max(0, int(top - pad))
            y2 = min(img_h, int(tops[k + 1] - pad) if k + 1 < len(tops) else int(top + pitch - pad))
            rois.append({"key": f"row{k}_page", "x1": int(cols.b1), "y1": y1, "x2": int(cols.b2), "y2": y2})
            rois.append({"key": f"row{k}_marks", "x1": int(cols.b2), "y1": y1, "x2": int(cols.b3), "y2": y2})
        return rois

    @staticmethod
    def _normalize_numeric_token(raw_text: str, allow_comma_pages: bool = False) -> Optional[str]:
        t = re.sub(r"\s+", "", str(raw_text or "").strip())
        if not t:
            return None
        if allow_comma_pages and re.fullmatch(r"\d{1,3}(?:,\d{1,3})+", t):
            parts = [str(int(p)) for p in t.split(",")]
            if all(1 <= int(p) <= 999 for p in parts):
                return ",".join(parts)
        if re.fullmatch(r"\d{1,3}(?:\.\d{1,2})?", t):
            try:
                v = float(t)
                return str(int(v)) if v.is_integer() else str(v)
            except ValueError:
                return None
        return None

    def _resolve_cell_candidates(
        self,
        baseline_val: Optional[str],
        baseline_score: float,
        region_variants: Dict[str, Any],
        allow_comma_pages: bool = False,
        max_value: Optional[float] = None,
    ) -> Tuple[Optional[str], float, bool, List[Dict[str, Any]]]:
        """
        Compare candidate readings across baseline OCR and cropped cell preprocessing
        variants (raw, ink_boost, clahe). Never blindly trusts a conflicting singleton
        solely on confidence.
        Returns (chosen_value, confidence, uncertain, candidate_records).
        """
        candidates: List[Dict[str, Any]] = []
        if baseline_val is not None:
            candidates.append({
                "variant": "full_page",
                "text": str(baseline_val),
                "score": round(float(baseline_score), 3),
            })

        for vname, vdata in (region_variants or {}).items():
            texts = vdata.get("texts") or []
            scores = vdata.get("scores") or []
            joined = "".join(t.strip() for t in texts) if len(texts) > 1 and allow_comma_pages else (texts[0] if texts else "")
            if not texts:
                continue
            cand_raw = texts[0] if len(texts) == 1 else " ".join(texts)
            norm = self._normalize_numeric_token(cand_raw, allow_comma_pages=allow_comma_pages)
            if norm is None and allow_comma_pages:
                norm = self._normalize_numeric_token(joined, allow_comma_pages=True)
            sc = float(scores[0]) if scores else 0.0
            if norm is not None:
                if max_value is not None and "," not in norm:
                    try:
                        if float(norm) > max_value:
                            candidates.append({"variant": f"cell_{vname}", "text": norm, "score": round(sc, 3), "rejected": "exceeds_max"})
                            continue
                    except ValueError:
                        pass
                candidates.append({"variant": f"cell_{vname}", "text": norm, "score": round(sc, 3)})
            elif cand_raw.strip():
                candidates.append({"variant": f"cell_{vname}", "text": cand_raw.strip(), "score": round(sc, 3), "nonNumeric": True})

        valid = [c for c in candidates if not c.get("rejected") and not c.get("nonNumeric")]
        if not valid:
            return None, 0.0, bool(candidates), candidates

        counts = Counter(c["text"] for c in valid)
        distinct = list(counts.keys())
        top_val, top_cnt = counts.most_common(1)[0]
        top_scores = [c["score"] for c in valid if c["text"] == top_val]
        avg_top = round(sum(top_scores) / len(top_scores), 2) if top_scores else 0.0

        if len(distinct) == 1:
            return top_val, avg_top, False, candidates

        # Multiple distinct numeric candidates exist -> uncertain!
        if top_cnt >= 2:
            # Consensus majority across >= 2 independent passes
            return top_val, round(min(avg_top, 0.85), 2), True, candidates

        # Pure 1-vs-1 tie across variants: check if ink_boost recovered a missing value when baseline was None
        ink_cands = [c for c in valid if c["variant"] == "cell_ink_boost"]
        if baseline_val is None and ink_cands and len(valid) == 1:
            return ink_cands[0]["text"], round(min(ink_cands[0]["score"], 0.78), 2), True, candidates

        # Conflicting uncorroborated candidates -> refuse to guess
        return None, round(avg_top * 0.5, 2), True, candidates

    def process_single(
        self,
        image_bytes: Optional[bytes] = None,
        image_path: Optional[str] = None,
        expected_doc_type: Optional[str] = None,
        target_exp_no: Optional[int] = None,
        prefix: str = "doc",
        save_processed: bool = True,
        enable_cell_refinement: bool = True,
    ) -> Dict[str, Any]:
        """
        Preprocess a single uploaded image (contents or endbox) and execute Phase 7.2
        layout-aware region OCR extraction. Never overwrites the original image.
        """
        # 1. Preprocess (validation + quality + CLAHE + skew + separate save)
        try:
            prep = self.preprocessor.preprocess(
                image_bytes=image_bytes,
                image_path=image_path,
                prefix=prefix,
                save_outputs=save_processed,
            )
        except ValueError as ve:
            return {
                "documentType": expected_doc_type or "unknown",
                "processingStatus": "failed",
                "warnings": [str(ve)],
                "error": str(ve),
                "rawOcrConfidence": 0.0,
            }

        warnings = list(prep.warnings)

        # 2. Run PaddleOCR (orientation check + baseline line extraction)
        ocr_res = self._run_ocr_with_lighting_adaptation(prep, check_orientation=True)
        if not ocr_res.available or ocr_res.error:
            warnings.extend(ocr_res.warnings)
            return {
                "documentType": expected_doc_type or "unknown",
                "processingStatus": "failed",
                "warnings": list(dict.fromkeys(warnings)),
                "error": ocr_res.error or "OCR engine unavailable",
                "preprocessing": prep.to_metadata_dict(),
                "rawOcrConfidence": 0.0,
            }

        warnings.extend(ocr_res.warnings)
        lines = ocr_res.lines

        upright_img = prep.deskewed_color
        upright_orig = prep.original_image
        if ocr_res.applied_rotation_cw != 0:
            upright_img = self.preprocessor.rotate_cardinal(upright_img, ocr_res.applied_rotation_cw)
            upright_orig = self.preprocessor.rotate_cardinal(upright_orig, ocr_res.applied_rotation_cw)
            prep.orientation_angle_deg = ocr_res.orientation_detected
            if save_processed and prep.saved_paths:
                rot_path = prep.saved_paths["deskewedColor"].replace("_deskewed.png", "_upright.png")
                import cv2
                cv2.imwrite(rot_path, upright_img)
                prep.saved_paths["upright"] = rot_path

        # 3. Identify Document Type
        detected_type, type_conf = identify_document_type(lines)
        doc_type = detected_type if detected_type != "unknown" else (expected_doc_type or "unknown")
        if expected_doc_type and detected_type != "unknown" and detected_type != expected_doc_type:
            warnings.append(
                f"Detected document type '{detected_type}' (conf={type_conf:.2f}) differs from expected '{expected_doc_type}'."
            )

        avg_line_conf = round(sum(l.score for l in lines) / len(lines), 2) if lines else 0.0
        if prep.blur_score < 0.35:
            warnings.append("Image appears blurred; extracted values may be missing or low-confidence.")

        # 4. Layout-Aware Region Extraction by Document Type
        if doc_type == "contents":
            contents_layout: ContentsLayoutResult = detect_contents_layout(upright_img, lines)
            parsed = parse_contents(lines, target_exp_no=target_exp_no, max_marks=DEFAULT_MAX_MARKS)

            region_map: Dict[str, Dict[str, Any]] = {}
            if enable_cell_refinement and contents_layout.rows:
                batch_crops: List[Dict[str, Any]] = []
                for idx_r, row_layout in enumerate(contents_layout.rows):
                    for col_key in ("page", "marks"):
                        if col_key in row_layout.cells:
                            cx1, cy1, cx2, cy2 = row_layout.cells[col_key]
                            batch_crops.append({
                                "key": f"row{idx_r}_{col_key}",
                                "x1": cx1,
                                "y1": cy1,
                                "x2": cx2,
                                "y2": cy2,
                                "scale": 2.5,
                                "variants": ["raw", "ink_boost"],
                            })
                    # Also crop date cell when full-page date parsing failed
                    if idx_r < len(parsed.rows) and parsed.rows[idx_r].date is None and "date" in row_layout.cells:
                        dx1, dy1, dx2, dy2 = row_layout.cells["date"]
                        batch_crops.append({
                            "key": f"row{idx_r}_date",
                            "x1": dx1,
                            "y1": dy1,
                            "x2": dx2,
                            "y2": dy2,
                            "scale": 2.5,
                            "variants": ["raw", "ink_boost"],
                        })

                if batch_crops:
                    cell_ocr = self.paddle_engine.run_ocr(
                        image=upright_img,
                        check_orientation=False,
                        skip_full_page=True,
                        region_crops=batch_crops,
                    )
                    region_map = {rr["key"]: rr.get("variants", {}) for rr in cell_ocr.region_results}

            experiments: List[Dict[str, Any]] = []
            structured_rows: List[Dict[str, Any]] = []
            if parsed.rows:
                for idx, r in enumerate(parsed.rows):
                    exp_num_str = str(r.serial).zfill(2) if r.serial is not None else str(idx + 1).zfill(2)
                    base_page = str(r.page_no) if r.page_no is not None else None
                    base_mark = (
                        str(int(r.marks)) if (r.marks is not None and float(r.marks).is_integer()) else str(r.marks)
                    ) if r.marks is not None else None

                    row_candidates: Dict[str, List[Dict[str, Any]]] = {}
                    row_uncertain: List[str] = []
                    row_flags = list(r.flags)

                    # Reconcile Page cell candidates
                    page_variants = region_map.get(f"row{idx}_page", {})
                    if page_variants:
                        chosen_p, p_conf, p_unc, p_cands = self._resolve_cell_candidates(
                            base_page, r.confidence, page_variants, allow_comma_pages=True, max_value=999.0
                        )
                        row_candidates["pageNumber"] = p_cands
                        if chosen_p is not None and (base_page is None or not p_unc or (len(chosen_p) > len(base_page) and chosen_p.startswith(base_page))):
                            # Prefer multi-variant full page (e.g., "41" or "91,95") when baseline lost digit/ambiguity
                            final_page = chosen_p
                            if base_page != chosen_p:
                                row_flags.append("page_region_ocr_refined")
                        elif p_unc and chosen_p is None:
                            final_page = None
                            row_uncertain.append("pageNumber")
                            row_flags.append("page_uncertain_disagree")
                        else:
                            final_page = base_page
                        if p_unc and "pageNumber" not in row_uncertain:
                            row_uncertain.append("pageNumber")
                    else:
                        final_page = base_page
                        p_conf = r.confidence if final_page else 0.0

                    # Reconcile Marks cell candidates
                    marks_variants = region_map.get(f"row{idx}_marks", {})
                    if marks_variants:
                        chosen_m, m_conf, m_unc, m_cands = self._resolve_cell_candidates(
                            base_mark, r.confidence, marks_variants, allow_comma_pages=False, max_value=DEFAULT_MAX_MARKS
                        )
                        row_candidates["marks"] = m_cands
                        if chosen_m is not None and (base_mark is None or not m_unc):
                            final_marks = chosen_m
                            if base_mark != chosen_m:
                                row_flags.append("marks_region_ocr_refined")
                        elif m_unc and chosen_m is None:
                            final_marks = None
                            row_uncertain.append("marks")
                            row_flags.append("marks_uncertain_disagree")
                        else:
                            final_marks = base_mark
                        if m_unc and "marks" not in row_uncertain:
                            row_uncertain.append("marks")
                    else:
                        final_marks = base_mark
                        m_conf = r.confidence if final_marks else 0.0

                    # Reconcile Date cell if baseline date was unreadable
                    final_date = r.date
                    date_variants = region_map.get(f"row{idx}_date", {})
                    if final_date is None and date_variants:
                        from .contents_parser import parse_date
                        for vname, vdata in date_variants.items():
                            for txt in vdata.get("texts") or []:
                                dm = DATE_RE.search(txt)
                                if dm:
                                    parsed_d = parse_date(dm)
                                    if parsed_d:
                                        final_date = parsed_d
                                        row_flags.append("date_region_ocr_refined")
                                        break
                            if final_date:
                                break

                    field_confs = {
                        "serialNumber": r.confidence,
                        "date": round(r.confidence if final_date else 0.0, 2),
                        "experimentTitle": r.confidence if r.title else 0.0,
                        "pageNumber": round(p_conf, 2) if final_page else 0.0,
                        "marks": round(m_conf, 2) if final_marks else 0.0,
                        "overall": r.confidence,
                    }

                    exp_entry = {
                        "serialNumber": exp_num_str,
                        "experimentNumber": exp_num_str,
                        "experimentTitle": r.title or None,
                        "date": final_date,
                        "pageNumber": final_page,
                        "marks": final_marks,
                        "signatureDetected": r.signature_present,
                        "confidence": r.confidence,
                        "fieldConfidences": field_confs,
                        "candidates": row_candidates,
                        "uncertainFields": row_uncertain,
                        "flags": list(dict.fromkeys(row_flags)),
                        "rawLines": list(r.raw_lines),
                    }
                    experiments.append(exp_entry)
                    structured_rows.append(exp_entry)
                warnings.extend(parsed.flags)
            else:
                pilot_rows = _parse_pilot_contents_fallback(lines)
                if pilot_rows:
                    for pr_row in pilot_rows:
                        pr_row.setdefault("serialNumber", pr_row.get("experimentNumber"))
                    experiments = pilot_rows
                    structured_rows = pilot_rows
                else:
                    warnings.extend(parsed.flags)
                    warnings.append("No structured experiment rows could be parsed from contents image.")

            return {
                "documentType": "contents",
                "layoutType": contents_layout.layout_type,
                "layoutRegions": contents_layout.to_dict(),
                "rows": structured_rows,
                "experiments": experiments,
                "headerFound": parsed.header_found,
                "geometryUsed": parsed.geometry_used,
                "processingStatus": "completed",
                "warnings": list(dict.fromkeys(warnings)),
                "preprocessing": prep.to_metadata_dict(),
                "rawOcrConfidence": avg_line_conf,
                "rawLines": [ln.text for ln in lines],
                "elapsedMs": ocr_res.elapsed_ms,
            }

        if doc_type == "endbox":
            img_w, img_h = ocr_res.image_size or (upright_img.shape[1], upright_img.shape[0])
            # Prefer sharp un-smoothed upright image for morphological grid detection when available
            endbox_layout: EndBoxLayoutResult = detect_endbox_layout(upright_img, lines)
            layout_img = upright_img
            if endbox_layout.layout_type != "pilot_4row_card" and len(endbox_layout.h_lines) < 5:
                orig_layout = detect_endbox_layout(upright_orig, lines)
                if len(orig_layout.h_lines) > len(endbox_layout.h_lines):
                    endbox_layout = orig_layout
                    layout_img = upright_orig

            end_parsed = parse_endbox(
                lines,
                image_size=(img_w, img_h),
                layout_type=endbox_layout.layout_type,
            )

            # Region-based evaluation box + cell OCR refinement for physical multi-column grids
            if enable_cell_refinement and endbox_layout.layout_type == "eee_notebook_5row" and endbox_layout.evaluation_box:
                tx1, ty1, tx2, ty2 = endbox_layout.evaluation_box
                batch_crops = [{
                    "key": "eval_box_table",
                    "x1": max(0, tx1 - 8),
                    "y1": max(0, ty1 - 8),
                    "x2": min(layout_img.shape[1], tx2 + 8),
                    "y2": min(layout_img.shape[0], ty2 + 8),
                    "scale": 2.0,
                    "inset": 0,
                    "variants": ["raw", "ink_boost"],
                }]
                for mc in endbox_layout.mark_cells:
                    ax1, ay1, ax2, ay2 = mc["awardedBox"]
                    batch_crops.append({
                        "key": f"cell_{mc['key']}",
                        "x1": ax1,
                        "y1": ay1,
                        "x2": ax2,
                        "y2": ay2,
                        "scale": 2.5,
                        "inset": 3,
                        "variants": ["raw", "ink_boost", "clahe"],
                    })

                reg_res = self.paddle_engine.run_ocr(
                    image=layout_img,
                    check_orientation=False,
                    skip_full_page=True,
                    region_crops=batch_crops,
                )
                reg_map = {rr["key"]: rr.get("variants", {}) for rr in reg_res.region_results}

                # Parse evaluation box ink_boost 2x crop cleanly (handles red/blue ink + printed labels!)
                tbl_variants = reg_map.get("eval_box_table", {})
                boost_lines: List[OcrLine] = []
                raw_tbl_lines: List[OcrLine] = []
                for src_list, vkey in ((boost_lines, "ink_boost"), (raw_tbl_lines, "raw")):
                    vdata = tbl_variants.get(vkey) or {}
                    vtexts = vdata.get("texts") or []
                    vscores = vdata.get("scores") or []
                    vboxes = vdata.get("boxes") or []
                    for i, t in enumerate(vtexts):
                        sc = float(vscores[i]) if i < len(vscores) else 0.0
                        bx = (float(vboxes[i][0]), float(vboxes[i][1]), float(vboxes[i][2]), float(vboxes[i][3])) if i < len(vboxes) else None
                        src_list.append(OcrLine(text=str(t), score=sc, box=bx))

                tbl_size = (
                    int((min(layout_img.shape[1], tx2 + 8) - max(0, tx1 - 8)) * 2.0),
                    int((min(layout_img.shape[0], ty2 + 8) - max(0, ty1 - 8)) * 2.0),
                )
                boost_parsed = parse_endbox(boost_lines, image_size=tbl_size, layout_type="eee_notebook_5row") if boost_lines else None
                raw_tbl_parsed = parse_endbox(raw_tbl_lines, image_size=tbl_size, layout_type="eee_notebook_5row") if raw_tbl_lines else None

                # Compare candidates per mark field across full_page, eval_box_raw, eval_box_ink_boost, and cell variants
                for key in ("preLab", "execution", "result", "postLab", "labRecord", "total"):
                    allotted_max: Optional[float] = None
                    allot_s = end_parsed.maxMarks.get(key) or (boost_parsed.maxMarks.get(key) if boost_parsed else None)
                    if allot_s:
                        try:
                            allotted_max = float(allot_s) + 0.5
                        except ValueError:
                            allotted_max = None

                    field_cands: List[Dict[str, Any]] = []
                    base_val = getattr(end_parsed.marks, key)
                    if base_val is not None:
                        field_cands.append({"variant": "full_page", "text": str(base_val), "score": round(end_parsed.fieldConfidences.get(key, 0.0), 3)})
                    if raw_tbl_parsed and getattr(raw_tbl_parsed.marks, key) is not None:
                        field_cands.append({"variant": "eval_box_raw_2x", "text": str(getattr(raw_tbl_parsed.marks, key)), "score": round(raw_tbl_parsed.fieldConfidences.get(key, 0.0), 3)})
                    if boost_parsed and getattr(boost_parsed.marks, key) is not None:
                        field_cands.append({"variant": "eval_box_ink_boost_2x", "text": str(getattr(boost_parsed.marks, key)), "score": round(boost_parsed.fieldConfidences.get(key, 0.0), 3)})

                    cell_vars = reg_map.get(f"cell_{key}", {})
                    chosen_v, v_conf, v_unc, cell_cands = self._resolve_cell_candidates(
                        None, 0.0, cell_vars, allow_comma_pages=False, max_value=allotted_max
                    )
                    # Combine without duplicating full_page
                    all_cands = field_cands + cell_cands
                    valid_cands = [c for c in all_cands if not c.get("rejected") and not c.get("nonNumeric")]
                    end_parsed.candidates[key] = all_cands

                    if valid_cands:
                        cnts = Counter(c["text"] for c in valid_cands)
                        top_txt, top_n = cnts.most_common(1)[0]
                        distinct_txts = list(cnts.keys())
                        top_scores = [c["score"] for c in valid_cands if c["text"] == top_txt]
                        best_conf = round(sum(top_scores) / len(top_scores), 2) if top_scores else 0.0

                        if len(distinct_txts) > 1:
                            if key not in end_parsed.uncertainFields:
                                end_parsed.uncertainFields.append(key)
                            if top_n >= 2:
                                setattr(end_parsed.marks, key, top_txt)
                                end_parsed.fieldConfidences[key] = round(min(best_conf, 0.88), 2)
                            else:
                                # Conflict with no consensus -> keep null and warn
                                setattr(end_parsed.marks, key, None)
                                end_parsed.warnings.append(
                                    f"Uncertain reading for '{key}' across variants ({', '.join(distinct_txts)}); set to null."
                                )
                        else:
                            setattr(end_parsed.marks, key, top_txt)
                            end_parsed.fieldConfidences[key] = best_conf

                    if allot_s and key not in end_parsed.maxMarks:
                        end_parsed.maxMarks[key] = allot_s

                # Recompute arithmetic check after candidate reconciliation (NEVER overwrites total!)
                end_parsed.warnings = [
                    w for w in end_parsed.warnings
                    if not w.startswith("Extracted total")
                    and not w.startswith("Marks awarded value missing")
                    and not w.startswith("Total mark could not")
                ]
                arith = compute_arithmetic_check(end_parsed.marks, layout_type=end_parsed.layoutType)
                end_parsed.arithmeticCheck = arith
                if arith.get("warning"):
                    end_parsed.warnings.append(arith["warning"])
                    if arith.get("matches") is False and "total" not in end_parsed.uncertainFields:
                        end_parsed.uncertainFields.append("total")

                confs = [v for v in end_parsed.fieldConfidences.values() if v > 0]
                if confs:
                    end_parsed.overallConfidence = round(sum(confs) / len(confs), 2)

            # Supplement signature detection with existing OpenCV StrokeDensitySignatureProvider
            if end_parsed.signatureDetected is None:
                sig_res = self.signature_verifier.verify_signature(upright_img)
                if sig_res.status == "SIGNATURE_PRESENT":
                    end_parsed.signatureDetected = True
                elif sig_res.status == "SIGNATURE_NOT_FOUND":
                    end_parsed.signatureDetected = False
                else:
                    end_parsed.signatureDetected = None

            out = end_parsed.to_dict()
            out["layoutRegions"] = endbox_layout.to_dict()
            out["warnings"] = list(dict.fromkeys(warnings + out.get("warnings", [])))
            out["preprocessing"] = prep.to_metadata_dict()
            out["rawOcrConfidence"] = avg_line_conf
            out["elapsedMs"] = ocr_res.elapsed_ms
            return out

        # Unknown document type
        warnings.append("Could not reliably classify document type as 'contents' or 'endbox'.")
        return {
            "documentType": "unknown",
            "experiments": [],
            "processingStatus": "completed",
            "warnings": list(dict.fromkeys(warnings)),
            "preprocessing": prep.to_metadata_dict(),
            "rawOcrConfidence": avg_line_conf,
            "rawLines": [ln.text for ln in lines],
            "elapsedMs": ocr_res.elapsed_ms,
        }

    def process_pair(
        self,
        contents_bytes: Optional[bytes] = None,
        endbox_bytes: Optional[bytes] = None,
        contents_path: Optional[str] = None,
        endbox_path: Optional[str] = None,
        target_exp_no: Optional[int] = None,
        save_processed: bool = True,
    ) -> Dict[str, Any]:
        """Process both Contents/Index and End-of-Experiment images together."""
        contents_res = self.process_single(
            image_bytes=contents_bytes,
            image_path=contents_path,
            expected_doc_type="contents",
            target_exp_no=target_exp_no,
            prefix="contents",
            save_processed=save_processed,
        )
        endbox_res = self.process_single(
            image_bytes=endbox_bytes,
            image_path=endbox_path,
            expected_doc_type="endbox",
            target_exp_no=target_exp_no,
            prefix="endbox",
            save_processed=save_processed,
        )

        overall_status = "completed"
        if contents_res.get("processingStatus") == "failed" and endbox_res.get("processingStatus") == "failed":
            overall_status = "failed"
        elif contents_res.get("processingStatus") == "failed" or endbox_res.get("processingStatus") == "failed":
            overall_status = "partial"

        return {
            "success": overall_status != "failed",
            "processingStatus": overall_status,
            "ocrProvider": "PaddleOCR",
            "contents": contents_res,
            "endbox": endbox_res,
        }
