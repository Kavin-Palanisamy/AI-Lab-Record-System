"""
Phase 7.1: End-of-Experiment Evaluation Box Parser

Parses PaddleOCR line output (text + confidence + bounding boxes) for end-of-experiment
evaluation pages into structured mark components, page number, experiment number,
and signature presence.

Supports both:
  1. Physical EEE notebook table:
     Details | Marks Allotted | Marks Awarded
     Pre Lab Questions, Experiment Execution, Result & Interpretation,
     Post Lab Questions, Lab Record, Total + below-table signature/date + page number.
  2. Structured evaluation scheme card (pilot format):
     1. Aim, Pre-Lab & Circuit Diagram ...
     2. Experimental Conduction & Readings ...
     3. Calculations, Graphs & Model ...
     4. Viva-Voce & Record Submission ...
     TOTAL MARK AWARDED: X / Y

Design rules:
  - Never invents missing values: unreadable / missing fields stay None with warnings.
  - Preserves OCR confidence scores per extracted field.
"""
from __future__ import annotations

import difflib
import re
import statistics
from dataclasses import asdict, dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Tuple

from .contents_parser import Box, OcrLine

CANONICAL_ROWS: List[Tuple[str, Tuple[str, ...]]] = [
    ("preLab", ("pre lab questions", "pre-lab questions", "aim pre-lab", "pre lab", "prelab")),
    ("execution", ("experiment execution", "experimental conduction", "edp cetn", "execution", "conduction")),
    ("result", ("result interpretation", "result & interpretation", "resra tion", "calculations graphs", "interpretation")),
    ("postLab", ("post lab questions", "post-lab questions", "viva-voce", "post lab", "postlab")),
    ("labRecord", ("lab record", "record submission")),
    ("total", ("total mark awarded", "total marks", "total")),
]

PILOT_4ROW_CANONICAL_ROWS: List[Tuple[str, Tuple[str, ...]]] = [
    ("preLab", ("aim pre-lab", "aim pre lab circuit diagram", "pre-lab", "pre lab")),
    ("execution", ("experimental conduction", "conduction readings", "execution")),
    ("result", ("calculations graphs", "calculations graphs model", "result interpretation")),
    ("postLab", ("viva-voce", "viva voce record submission", "record submission", "post lab")),
    ("total", ("total mark awarded", "total marks", "total")),
]

HEADER_STOPWORDS = {
    "details",
    "marks",
    "awarded",
    "marks allotted",
    "marks awarded",
    "continuous evaluation scheme",
    "result",
}

NUM_RE = re.compile(r"^\s*(\d{1,3}(?:\.\d{1,2})?)\s*$")
FRAC_RE = re.compile(r"(\d{1,3}(?:\.\d{1,2})?)\s*/\s*(\d{1,3}(?:\.\d{1,2})?)")
EXP_NO_RE = re.compile(r"\b(?:exp(?:eriment)?\.?\s*(?:no\.?)?)\s*[:#-]?\s*(\d{1,2})\b", re.IGNORECASE)
PAGE_EXPLICIT_RE = re.compile(r"\b(?:page|pg)\s*(?:no\.?)?\s*[:#-]?\s*(\d{1,3})\b", re.IGNORECASE)


def _cy(box: Optional[Box]) -> float:
    if not box:
        return 0.0
    return (box[1] + box[3]) / 2.0


def _cx(box: Optional[Box]) -> float:
    if not box:
        return 0.0
    return (box[0] + box[2]) / 2.0


def _norm_label(text: str) -> str:
    return re.sub(r"[^a-z0-9\s]", " ", text.lower()).strip()


def match_endbox_row_key(text: str, layout_type: str = "eee_notebook_5row") -> Optional[str]:
    norm = re.sub(r"\s+", " ", _norm_label(text))
    if not norm or len(norm) < 4:
        return None

    if norm in HEADER_STOPWORDS:
        return None

    table_rows = PILOT_4ROW_CANONICAL_ROWS if layout_type == "pilot_4row_card" else CANONICAL_ROWS

    best_key: Optional[str] = None
    best_score = 0.0

    for key, aliases in table_rows:
        for alias in aliases:
            if alias in norm:
                score = 0.96 if norm == alias else 0.88
                if score > best_score:
                    best_score = score
                    best_key = key
            else:
                ratio = difflib.SequenceMatcher(None, norm, alias).ratio()
                if ratio > best_score:
                    best_score = ratio
                    best_key = key

    return best_key if best_score >= 0.64 else None


@dataclass
class EndBoxMarks:
    preLab: Optional[str] = None
    execution: Optional[str] = None
    result: Optional[str] = None
    postLab: Optional[str] = None
    labRecord: Optional[str] = None
    total: Optional[str] = None


@dataclass
class EndBoxParseResult:
    documentType: str = "endbox"
    layoutType: str = "eee_notebook_5row"
    experimentNumber: Optional[str] = None
    pageNumber: Optional[str] = None
    marks: EndBoxMarks = field(default_factory=EndBoxMarks)
    maxMarks: Dict[str, Optional[str]] = field(default_factory=dict)
    signatureDetected: Optional[bool] = None
    signatureText: Optional[str] = None
    resultSummary: Optional[str] = None
    fieldConfidences: Dict[str, float] = field(default_factory=dict)
    candidates: Dict[str, List[Dict[str, Any]]] = field(default_factory=dict)
    uncertainFields: List[str] = field(default_factory=list)
    arithmeticCheck: Optional[Dict[str, Any]] = None
    overallConfidence: float = 0.0
    processingStatus: str = "completed"
    warnings: List[str] = field(default_factory=list)
    rawLines: List[str] = field(default_factory=list)
    markCellRois: List[Dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "documentType": self.documentType,
            "layoutType": self.layoutType,
            "experimentNumber": self.experimentNumber,
            "pageNumber": self.pageNumber,
            "marks": asdict(self.marks),
            "maxMarks": dict(self.maxMarks),
            "signatureDetected": self.signatureDetected,
            "signatureText": self.signatureText,
            "resultSummary": self.resultSummary,
            "confidence": round(self.overallConfidence, 2),
            "fieldConfidences": {k: round(v, 2) for k, v in self.fieldConfidences.items()},
            "candidates": dict(self.candidates),
            "uncertainFields": list(self.uncertainFields),
            "arithmeticCheck": self.arithmeticCheck,
            "processingStatus": self.processingStatus,
            "warnings": list(self.warnings),
            "rawLines": list(self.rawLines),
        }


def _to_clean_num(val: float) -> Any:
    return int(round(val)) if abs(val - round(val)) < 1e-6 else round(val, 2)


def compute_arithmetic_check(marks: EndBoxMarks, layout_type: str = "eee_notebook_5row") -> Dict[str, Any]:
    """
    Separate arithmetic consistency checker.
    Computes expectedTotal from component marks and compares against extractedTotal.
    NEVER modifies or overwrites marks.total.
    """
    comp_keys = (
        ("preLab", "execution", "result", "postLab")
        if layout_type == "pilot_4row_card"
        else ("preLab", "execution", "result", "postLab", "labRecord")
    )
    vals: List[float] = []
    for k in comp_keys:
        raw = getattr(marks, k)
        if raw is not None:
            try:
                vals.append(float(raw))
            except ValueError:
                pass

    expected_total: Optional[Any] = _to_clean_num(sum(vals)) if vals else None
    extracted_total: Optional[Any] = None
    if marks.total is not None:
        try:
            extracted_total = _to_clean_num(float(marks.total))
        except ValueError:
            extracted_total = None

    components_complete = len(vals) == len(comp_keys)
    matches: Optional[bool] = None
    warning: Optional[str] = None

    if expected_total is not None and extracted_total is not None:
        if components_complete:
            matches = abs(float(expected_total) - float(extracted_total)) <= 0.1
            if not matches:
                warning = (
                    f"Extracted total ({extracted_total}) does not match component marks sum ({expected_total})."
                )
        elif float(extracted_total) < float(expected_total):
            matches = False
            warning = (
                f"Extracted total ({extracted_total}) is lower than partial sum of detected components ({expected_total})."
            )
    elif extracted_total is None and components_complete:
        warning = "Total mark could not be read; cannot verify arithmetic total."

    return {
        "expectedTotal": expected_total if components_complete or vals else None,
        "extractedTotal": extracted_total,
        "matches": matches,
        "componentsCount": len(vals),
        "componentsExpected": len(comp_keys),
        "componentsComplete": components_complete,
        "warning": warning,
    }


def _extract_numeric(text: str) -> Optional[str]:
    t = text.strip()
    m = NUM_RE.match(t)
    if m:
        return m.group(1)
    fm = FRAC_RE.search(t)
    if fm:
        return fm.group(1)
    return None


def _fmt_num(val_str: str) -> str:
    try:
        v = float(val_str)
        return str(int(v)) if v.is_integer() else str(v)
    except ValueError:
        return val_str


def parse_endbox(
    lines: Sequence[OcrLine],
    image_size: Tuple[int, int] = (0, 0),
    cell_overrides: Optional[Dict[str, Tuple[Optional[str], float]]] = None,
    layout_type: str = "auto",
) -> EndBoxParseResult:
    joined_lower = " ".join(ln.text.lower() for ln in lines)
    if layout_type == "auto":
        if "continuous evaluation scheme" in joined_lower or "total mark awarded" in joined_lower or "viva-voce" in joined_lower:
            resolved_layout = "pilot_4row_card"
        else:
            resolved_layout = "eee_notebook_5row"
    else:
        resolved_layout = layout_type

    res = EndBoxParseResult(layoutType=resolved_layout)
    res.rawLines = [ln.text for ln in lines]
    if not lines:
        res.warnings.append("No text lines detected in evaluation box image.")
        return res

    img_w, img_h = image_size

    # 1. Locate header columns if present (Marks Allotted vs Marks Awarded)
    allotted_x: Optional[float] = None
    awarded_x: Optional[float] = None
    header_max_y: float = 0.0

    for ln in lines:
        low = ln.text.lower().strip()
        if "allotted" in low and ln.box:
            allotted_x = _cx(ln.box)
            header_max_y = max(header_max_y, ln.box[3])
        if "total" not in low and ("awarded" in low or low == "marks") and ln.box:
            if "awarded" in low or awarded_x is None or _cx(ln.box) > awarded_x:
                awarded_x = _cx(ln.box)
            header_max_y = max(header_max_y, ln.box[3])
        if low == "details" and ln.box:
            header_max_y = max(header_max_y, ln.box[3])

    col_split_x: Optional[float] = None
    if allotted_x is not None and awarded_x is not None and awarded_x > allotted_x:
        col_split_x = (allotted_x + awarded_x) / 2.0

    # 2. Detect experiment number & explicit page number from text
    for ln in lines:
        if res.experimentNumber is None:
            em = EXP_NO_RE.search(ln.text)
            if em:
                res.experimentNumber = em.group(1).zfill(2)
                res.fieldConfidences["experimentNumber"] = ln.score
        if res.pageNumber is None:
            pm = PAGE_EXPLICIT_RE.search(ln.text)
            if pm:
                res.pageNumber = pm.group(1)
                res.fieldConfidences["pageNumber"] = ln.score

    # 3. Match canonical evaluation rows below header
    row_boxes: Dict[str, Tuple[OcrLine, float]] = {}
    for ln in lines:
        if ln.box and header_max_y > 0 and _cy(ln.box) <= header_max_y - 4:
            continue
        key = match_endbox_row_key(ln.text, layout_type=resolved_layout)
        if key:
            # Prefer later/lower row for 'total' if multiple hits
            if key not in row_boxes or (key == "total" and _cy(ln.box) > row_boxes[key][1]):
                row_boxes[key] = (ln, _cy(ln.box))

    total_row_y: Optional[float] = row_boxes["total"][1] if "total" in row_boxes else None

    # Compute row pitch from sorted row Y positions
    ys = sorted(cy for _, cy in row_boxes.values() if cy > 0)
    row_pitch = statistics.median(b - a for a, b in zip(ys, ys[1:])) if len(ys) >= 2 else (img_h * 0.035 if img_h else 26.0)
    y_tol = max(14.0, row_pitch * 0.65)

    # 4. Handle inline fractions first (pilot cards: "TOTAL MARK AWARDED: 9.0 / 10.0")
    for key, (label_ln, _) in row_boxes.items():
        inline_frac = FRAC_RE.search(label_ln.text)
        if inline_frac:
            setattr(res.marks, key, _fmt_num(inline_frac.group(1)))
            res.maxMarks[key] = _fmt_num(inline_frac.group(2))
            res.fieldConfidences[key] = round(label_ln.score, 2)

    # 5. Partition numeric OCR tokens into 'allotted' and 'awarded' columns
    min_label_right = min((ln.box[2] for ln, _ in row_boxes.values() if ln.box), default=0.0)
    sorted_rows = sorted(row_boxes.items(), key=lambda kv: kv[1][1])
    table_top_y = sorted_rows[0][1][1] - row_pitch * 0.7 if sorted_rows else 0.0
    table_end_y = (total_row_y if total_row_y is not None else sorted_rows[-1][1][1]) + row_pitch * 1.15 if sorted_rows else img_h

    allotted_tokens: List[Tuple[OcrLine, str]] = []
    awarded_tokens: List[Tuple[OcrLine, str]] = []
    unsplit_tokens: List[Tuple[OcrLine, str]] = []

    for cand in lines:
        if cand.box is None:
            continue
        cy = _cy(cand.box)
        cx = _cx(cand.box)
        if header_max_y > 0 and cy <= header_max_y:
            continue
        if sorted_rows and (cy < table_top_y or cy > table_end_y):
            continue
        if cx <= min_label_right - 10:
            continue
        val = _extract_numeric(cand.text)
        if val is None:
            continue

        if col_split_x is not None:
            if cx >= col_split_x:
                awarded_tokens.append((cand, val))
            else:
                allotted_tokens.append((cand, val))
        else:
            unsplit_tokens.append((cand, val))

    # Helper for monotonic 1-to-1 row pairing when column counts match, else nearest-row bipartite match
    def _pair_column_to_rows(
        tokens: List[Tuple[OcrLine, str]],
        row_anchor_ys: Optional[Dict[str, float]] = None,
    ) -> Dict[str, Tuple[OcrLine, str]]:
        if not tokens or not sorted_rows:
            return {}
        tokens_sorted = sorted(tokens, key=lambda t: _cy(t[0].box))
        # Exact 1-to-1 count match within table band -> preserve row order cleanly
        if len(tokens_sorted) == len(sorted_rows):
            paired: Dict[str, Tuple[OcrLine, str]] = {}
            ok = True
            for (rkey, (_, rcy)), tok in zip(sorted_rows, tokens_sorted):
                anchor_y = (row_anchor_ys or {}).get(rkey, rcy)
                if abs(_cy(tok[0].box) - anchor_y) > max(y_tol * 1.4, row_pitch * 0.95):
                    ok = False
                    break
                paired[rkey] = tok
            if ok:
                return paired

        # General greedy closest-Y 1-to-1 matching
        pairs: List[Tuple[float, str, Tuple[OcrLine, str]]] = []
        for rkey, (_, rcy) in sorted_rows:
            anchor_y = (row_anchor_ys or {}).get(rkey, rcy)
            max_dy = max(y_tol * 1.35, row_pitch * 0.9) if rkey == "total" else max(y_tol, row_pitch * 0.75)
            for idx_t, tok in enumerate(tokens_sorted):
                dy = abs(_cy(tok[0].box) - anchor_y)
                if dy <= max_dy:
                    pairs.append((dy, rkey, (tok[0], f"{idx_t}::{tok[1]}")))

        pairs.sort(key=lambda item: item[0])
        used_rows = set()
        used_toks = set()
        result_map: Dict[str, Tuple[OcrLine, str]] = {}
        for _, rkey, (tln, tagged_val) in pairs:
            idx_str, val_str = tagged_val.split("::", 1)
            if rkey in used_rows or idx_str in used_toks:
                continue
            used_rows.add(rkey)
            used_toks.add(idx_str)
            result_map[rkey] = (tln, val_str)
        return result_map

    awarded_xs: List[float] = []
    if col_split_x is not None:
        allotted_map = _pair_column_to_rows(allotted_tokens)
        # Use allotted box Y as an even tighter anchor for the adjacent awarded column!
        allotted_anchor_ys = {
            rkey: _cy(tok[0].box) for rkey, tok in allotted_map.items() if tok[0].box is not None
        }
        awarded_map = _pair_column_to_rows(awarded_tokens, row_anchor_ys=allotted_anchor_ys)

        for rkey, (allot_ln, allot_val) in allotted_map.items():
            if rkey not in res.maxMarks:
                res.maxMarks[rkey] = _fmt_num(allot_val)
        for rkey, (awd_ln, awd_val) in awarded_map.items():
            if getattr(res.marks, rkey) is None:
                setattr(res.marks, rkey, _fmt_num(awd_val))
                res.fieldConfidences[rkey] = round(awd_ln.score, 2)
                if awd_ln.box:
                    awarded_xs.append(_cx(awd_ln.box))
    else:
        # Unsplit fallback (no explicit allotted/awarded headers)
        unsplit_map = _pair_column_to_rows(unsplit_tokens)
        for rkey, (tok_ln, tok_val) in unsplit_map.items():
            if getattr(res.marks, rkey) is None:
                setattr(res.marks, rkey, _fmt_num(tok_val))
                res.fieldConfidences[rkey] = round(tok_ln.score, 2)
                if tok_ln.box:
                    awarded_xs.append(_cx(tok_ln.box))

    # Track lowest table Y so signature text doesn't swallow the Total number
    last_table_y = total_row_y or (sorted_rows[-1][1][1] if sorted_rows else 0.0)
    if col_split_x is not None and "total" in awarded_map and awarded_map["total"][0].box:
        last_table_y = max(last_table_y, awarded_map["total"][0].box[3])
    elif total_row_y is not None:
        last_table_y = max(last_table_y, total_row_y + row_pitch * 0.5)

    # Build ROI boxes for optional cell-level refinement
    est_awarded_cx = awarded_x or (statistics.median(awarded_xs) if awarded_xs else None)
    if est_awarded_cx is not None and img_w > 0 and img_h > 0:
        half_w = max(32.0, img_w * 0.065)
        for key, (_, row_cy) in row_boxes.items():
            rx1 = int(max(0, est_awarded_cx - half_w))
            rx2 = int(min(img_w, est_awarded_cx + half_w))
            ry1 = int(max(0, row_cy - row_pitch * 0.55))
            ry2 = int(min(img_h, row_cy + row_pitch * 0.55))
            if rx2 > rx1 and ry2 > ry1:
                res.markCellRois.append({"key": key, "x1": rx1, "y1": ry1, "x2": rx2, "y2": ry2})

    # Apply unanimous/agreeing cell overrides when supplied
    if cell_overrides:
        for key, (val, conf) in cell_overrides.items():
            if val is not None and conf >= 0.70 and hasattr(res.marks, key):
                setattr(res.marks, key, _fmt_num(val))
                res.fieldConfidences[key] = round(conf, 2)

    # 6. Page number from standalone footer/bottom number if not explicitly labeled
    if res.pageNumber is None and img_h > 0:
        footer_candidates = [
            ln for ln in lines
            if ln.box is not None
            and _cy(ln.box) >= img_h * 0.85
            and NUM_RE.match(ln.text.strip())
        ]
        if len(footer_candidates) == 1:
            fc = footer_candidates[0]
            p_num = int(float(fc.text.strip()))
            if 1 <= p_num <= 999:
                res.pageNumber = str(p_num)
                res.fieldConfidences["pageNumber"] = round(fc.score, 2)

    if res.pageNumber is None:
        res.warnings.append("Page number not detected in evaluation box image.")

    # 7. Extract RESULT paragraph if present
    result_idx = next((i for i, ln in enumerate(lines) if ln.text.strip().upper() == "RESULT"), None)
    if result_idx is not None:
        result_hdr = lines[result_idx]
        result_lines = []
        for ln in lines[result_idx + 1:]:
            if ln.box and img_h and _cy(ln.box) >= img_h * 0.90 and NUM_RE.match(ln.text.strip()):
                continue
            if ln.box and result_hdr.box and _cy(ln.box) < result_hdr.box[1]:
                continue
            result_lines.append(ln.text.strip())
        if result_lines:
            res.resultSummary = " ".join(result_lines)

    # 8. Signature-related text strictly below Total row on right side
    if total_row_y is not None:
        sig_texts = []
        for ln in lines:
            if ln.box is None:
                continue
            cy = _cy(ln.box)
            cx = _cx(ln.box)
            if last_table_y < cy <= last_table_y + row_pitch * 2.5 and cx >= (img_w * 0.55 if img_w else 250):
                txt = ln.text.strip()
                if txt and txt.upper() != "RESULT":
                    sig_texts.append(txt)
        if sig_texts:
            res.signatureText = " ".join(sig_texts)
            res.signatureDetected = True
            res.fieldConfidences["signature"] = 0.78

    # 9. Arithmetic consistency check (separate verifier, NEVER overwrites extracted total)
    arith = compute_arithmetic_check(res.marks, layout_type=resolved_layout)
    res.arithmeticCheck = arith
    if arith.get("warning"):
        res.warnings.append(arith["warning"])
        if arith.get("matches") is False and "total" not in res.uncertainFields:
            res.uncertainFields.append("total")

    comp_keys = (
        ("preLab", "execution", "result", "postLab")
        if resolved_layout == "pilot_4row_card"
        else ("preLab", "execution", "result", "postLab", "labRecord")
    )
    for k in comp_keys:
        if getattr(res.marks, k) is None and k in row_boxes:
            res.warnings.append(f"Marks awarded value missing or unreadable for '{k}'.")
    if res.marks.total is None:
        res.warnings.append("Total mark could not be reliably extracted.")

    confs = [v for v in res.fieldConfidences.values() if v > 0]
    if not confs and lines:
        confs = [ln.score for ln in lines if ln.score > 0]
    res.overallConfidence = round(sum(confs) / len(confs), 2) if confs else 0.0

    return res
