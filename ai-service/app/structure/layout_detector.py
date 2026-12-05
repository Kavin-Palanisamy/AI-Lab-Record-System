"""
Phase 7.2: Document Table & Region Layout Detector

Detects physical table boundaries, horizontal row separators, vertical column
separators, and individual cell bounding boxes for:
  A. Contents / Index pages (S.No, Date, Name of Experiment, Page No., Marks, Sign)
  B. End-of-Experiment evaluation boxes (supporting both 5-row EEE notebook tables
     and 4-row pilot evaluation cards without forcing a single rigid template)

Reuses OpenCV morphological line detection fused with PaddleOCR header/row anchors.
"""
from __future__ import annotations

import re
import statistics
from dataclasses import asdict, dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Tuple

import cv2
import numpy as np

from ..verification.contents_parser import DATE_RE, ROW_START_RE, OcrLine, _find_columns

ISO_DATE_RE = re.compile(r"(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)")


def _cluster_coords(arr: np.ndarray, gap: int = 8) -> List[int]:
    if len(arr) == 0:
        return []
    groups: List[List[int]] = [[int(arr[0])]]
    for v in arr[1:]:
        iv = int(v)
        if iv - groups[-1][-1] <= gap:
            groups[-1].append(iv)
        else:
            groups.append([iv])
    return [int(np.mean(g)) for g in groups]


@dataclass
class GridDetectionResult:
    table_box: Optional[Tuple[int, int, int, int]] = None  # x1, y1, x2, y2
    h_lines: List[int] = field(default_factory=list)
    v_lines: List[int] = field(default_factory=list)
    image_size: Tuple[int, int] = (0, 0)  # width, height


@dataclass
class ContentsRowLayout:
    row_index: int
    box: Tuple[int, int, int, int]
    cells: Dict[str, Tuple[int, int, int, int]] = field(default_factory=dict)


@dataclass
class ContentsLayoutResult:
    layout_type: str = "contents_table"
    image_size: Tuple[int, int] = (0, 0)
    table_box: Optional[Tuple[int, int, int, int]] = None
    h_lines: List[int] = field(default_factory=list)
    v_lines: List[int] = field(default_factory=list)
    columns: Dict[str, Tuple[int, int]] = field(default_factory=dict)
    rows: List[ContentsRowLayout] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "layoutType": self.layout_type,
            "imageSize": {"width": self.image_size[0], "height": self.image_size[1]},
            "tableBoundary": list(self.table_box) if self.table_box else None,
            "horizontalSeparatorsCount": len(self.h_lines),
            "verticalSeparatorsCount": len(self.v_lines),
            "columnBoundaries": {k: list(v) for k, v in self.columns.items()},
            "detectedRowCount": len(self.rows),
            "rows": [
                {
                    "rowIndex": r.row_index,
                    "box": list(r.box),
                    "cells": {ck: list(cv) for ck, cv in r.cells.items()},
                }
                for r in self.rows
            ],
        }


@dataclass
class EndBoxLayoutResult:
    layout_type: str = "unknown_eval"  # "eee_notebook_5row" | "pilot_4row_card" | "unbordered_eval"
    image_size: Tuple[int, int] = (0, 0)
    evaluation_box: Optional[Tuple[int, int, int, int]] = None
    h_lines: List[int] = field(default_factory=list)
    v_lines: List[int] = field(default_factory=list)
    columns: Dict[str, Tuple[int, int]] = field(default_factory=dict)
    mark_cells: List[Dict[str, Any]] = field(default_factory=list)
    signature_zone: Optional[Tuple[int, int, int, int]] = None
    page_number_zone: Optional[Tuple[int, int, int, int]] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "layoutType": self.layout_type,
            "imageSize": {"width": self.image_size[0], "height": self.image_size[1]},
            "evaluationBoxBoundary": list(self.evaluation_box) if self.evaluation_box else None,
            "horizontalSeparators": list(self.h_lines),
            "verticalSeparators": list(self.v_lines),
            "columnBoundaries": {k: list(v) for k, v in self.columns.items()},
            "markCells": list(self.mark_cells),
            "signatureZone": list(self.signature_zone) if self.signature_zone else None,
            "pageNumberZone": list(self.page_number_zone) if self.page_number_zone else None,
        }


def detect_table_grid(
    img: np.ndarray,
    h_proj_frac: float = 0.28,
    v_proj_frac: float = 0.22,
    dilate_lines: bool = False,
) -> GridDetectionResult:
    """
    Detect printed table horizontal and vertical rules on sharp grayscale image.
    """
    if img is None or img.size == 0:
        return GridDetectionResult()

    h, w = img.shape[:2]
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) if len(img.shape) == 3 else img
    bw = cv2.adaptiveThreshold(
        ~gray, 255, cv2.ADAPTIVE_THRESH_MEAN_C, cv2.THRESH_BINARY, 15, -2
    )

    hk = cv2.getStructuringElement(cv2.MORPH_RECT, (max(24, w // 12), 1))
    vk = cv2.getStructuringElement(cv2.MORPH_RECT, (1, max(20, h // 12)))
    hlines = cv2.morphologyEx(bw, cv2.MORPH_OPEN, hk)
    vlines = cv2.morphologyEx(bw, cv2.MORPH_OPEN, vk)

    if dilate_lines:
        hlines = cv2.dilate(hlines, np.ones((3, 5), np.uint8))
        vlines = cv2.dilate(vlines, np.ones((5, 3), np.uint8))

    ys = _cluster_coords(np.where(np.sum(hlines > 0, axis=1) > w * h_proj_frac)[0], gap=10)
    ys = [y for y in ys if 6 < y < h - 12]

    # Prune isolated footer horizontal rule far below dense table rules
    if len(ys) >= 4:
        diffs = np.diff(ys[:-1])
        med = float(np.median(diffs)) if len(diffs) > 0 else 0.0
        if med > 0 and (ys[-1] - ys[-2]) > 3.0 * med:
            ys = ys[:-1]

    xs: List[int] = []
    table_box: Optional[Tuple[int, int, int, int]] = None
    if len(ys) >= 2:
        ty1, ty2 = ys[0], ys[-1]
        sub_v = vlines[ty1:ty2, :]
        min_v_cov = max(18, int((ty2 - ty1) * v_proj_frac))
        xs = _cluster_coords(np.where(np.sum(sub_v > 0, axis=0) > min_v_cov)[0], gap=10)
        xs = [x for x in xs if 4 < x < w - 4]

        # Left/right extent of horizontal rules if V-lines don't include outer border
        sub_h = hlines[ty1:ty2 + 1, :]
        hx_cols = np.where(np.sum(sub_h > 0, axis=0) >= max(2, len(ys) // 3))[0]
        tx1 = min([int(hx_cols[0])] + xs) if len(hx_cols) > 0 else (xs[0] if xs else 0)
        tx2 = max([int(hx_cols[-1])] + xs) if len(hx_cols) > 0 else (xs[-1] if xs else w)
        table_box = (max(0, tx1), max(0, ty1), min(w, tx2), min(h, ty2))

    return GridDetectionResult(
        table_box=table_box,
        h_lines=ys,
        v_lines=xs,
        image_size=(w, h),
    )


def detect_contents_layout(
    img: np.ndarray,
    ocr_lines: Sequence[OcrLine],
) -> ContentsLayoutResult:
    """
    Detect table boundary, 6 column boundaries (serial, date, title, page, marks, sign),
    and experiment row cell bounding boxes on a Contents/Index page.
    """
    h, w = img.shape[:2]
    grid = detect_table_grid(img, h_proj_frac=0.30, v_proj_frac=0.22, dilate_lines=True)

    # Fallback without dilation if dilated projection merged or missed thin grid
    if len(grid.h_lines) < 2:
        grid = detect_table_grid(img, h_proj_frac=0.25, v_proj_frac=0.20, dilate_lines=False)

    anchors = [
        i for i, ln in enumerate(ocr_lines)
        if DATE_RE.search(ln.text) or ROW_START_RE.match(ln.text) or ISO_DATE_RE.search(ln.text)
    ]

    # Header OCR clues for columns
    cols_ocr = _find_columns(ocr_lines[: anchors[0]]) if anchors else _find_columns(ocr_lines)
    header_map: Dict[str, OcrLine] = {}
    search_pool = ocr_lines[: anchors[0]] if anchors else ocr_lines
    for ln in search_pool:
        if ln.box is None:
            continue
        low = re.sub(r"[^a-z]", "", ln.text.lower())
        if low in ("sno", "exp", "slno") and "serial" not in header_map:
            header_map["serial"] = ln
        elif low == "date" and "date" not in header_map:
            header_map["date"] = ln
        elif ("experiment" in low or "nameof" in low) and "title" not in header_map:
            header_map["title"] = ln
        elif low in ("page", "pageno") and "page" not in header_map:
            header_map["page"] = ln
        elif low in ("mark", "marks") and "marks" not in header_map:
            header_map["marks"] = ln
        elif "sign" in low and "sign" not in header_map:
            header_map["sign"] = ln

    # Snap header column boundaries to detected OpenCV vertical separators when close
    def _nearest_v(target_x: float, max_dist: float = 45.0) -> Optional[int]:
        if not grid.v_lines:
            return None
        best = min(grid.v_lines, key=lambda vx: abs(vx - target_x))
        return best if abs(best - target_x) <= max_dist else None

    left_edge = grid.table_box[0] if grid.table_box else 0
    right_edge = grid.table_box[2] if grid.table_box else w

    # Determine column intervals: serial | date | title | page | marks | sign
    b_name_page: Optional[int] = None
    b_page_marks: Optional[int] = None
    b_marks_sign: Optional[int] = None

    if cols_ocr:
        b_name_page = _nearest_v(cols_ocr.b1) or int(cols_ocr.b1)
        b_page_marks = _nearest_v(cols_ocr.b2) or int(cols_ocr.b2)
        b_marks_sign = _nearest_v(cols_ocr.b3) or int(cols_ocr.b3)
    elif len(grid.v_lines) >= 3:
        # Take rightmost 3 interior vertical separators as Name|Page, Page|Marks, Marks|Sign
        interior = [v for v in grid.v_lines if w * 0.40 <= v <= w - 35]
        if len(interior) >= 3:
            b_name_page, b_page_marks, b_marks_sign = interior[-3], interior[-2], interior[-1]

    b_serial_date: Optional[int] = None
    b_date_title: Optional[int] = None
    if "serial" in header_map and "date" in header_map:
        mid_sd = (header_map["serial"].box[2] + header_map["date"].box[0]) / 2.0  # type: ignore[index]
        b_serial_date = _nearest_v(mid_sd, 35.0) or int(mid_sd)
    if "date" in header_map and "title" in header_map:
        mid_dt = (header_map["date"].box[2] + header_map["title"].box[0]) / 2.0  # type: ignore[index]
        b_date_title = _nearest_v(mid_dt, 50.0) or int(mid_dt)

    columns: Dict[str, Tuple[int, int]] = {}
    if b_name_page and b_page_marks and b_marks_sign:
        t_left = b_date_title or (int(w * 0.22) if "date" in header_map else left_edge)
        d_left = b_serial_date or int(w * 0.09)
        if b_serial_date and d_left < t_left:
            columns["serial"] = (max(0, left_edge), d_left)
            columns["date"] = (d_left, t_left)
            columns["title"] = (t_left, b_name_page)
        else:
            columns["title"] = (max(0, left_edge), b_name_page)
        columns["page"] = (b_name_page, b_page_marks)
        columns["marks"] = (b_page_marks, b_marks_sign)
        sign_r = min(w, max(right_edge, int(b_marks_sign + 1.8 * (b_marks_sign - b_page_marks))))
        columns["sign"] = (b_marks_sign, sign_r)

    # Build row Y bands from OCR anchors snapped to detected horizontal grid rules
    rows: List[ContentsRowLayout] = []
    row_ys: List[Tuple[int, int]] = []

    anchored_boxes = [ocr_lines[i].box for i in anchors if ocr_lines[i].box is not None]
    if anchored_boxes:
        tops = [b[1] for b in anchored_boxes]
        pitch = statistics.median(b - a for a, b in zip(tops, tops[1:])) if len(tops) > 1 else max(60.0, h * 0.08)

        def _snap_h_above(y_val: float, max_dist: float = 28.0) -> int:
            above = [hy for hy in grid.h_lines if hy <= y_val + 8]
            if above:
                cand = above[-1]
                if abs(cand - y_val) <= max_dist:
                    return cand
            return max(0, int(y_val - 0.10 * pitch))

        for k, b in enumerate(anchored_boxes):
            y1 = _snap_h_above(b[1])
            if k + 1 < len(anchored_boxes):
                y2 = _snap_h_above(anchored_boxes[k + 1][1])
            else:
                below = [hy for hy in grid.h_lines if y1 + pitch * 0.65 <= hy <= y1 + pitch * 1.45]
                y2 = below[-1] if below else min(h, int(y1 + pitch * 1.15))
            if y2 <= y1 + 10:
                y2 = min(h, int(y1 + pitch))
            row_ys.append((y1, y2))

    row_x1 = grid.table_box[0] if grid.table_box else 0
    row_x2 = grid.table_box[2] if grid.table_box else w

    for idx, (ry1, ry2) in enumerate(row_ys):
        cells: Dict[str, Tuple[int, int, int, int]] = {}
        for col_name, (cx1, cx2) in columns.items():
            cells[col_name] = (int(cx1), int(ry1), int(cx2), int(ry2))
        rows.append(ContentsRowLayout(row_index=idx + 1, box=(int(row_x1), int(ry1), int(row_x2), int(ry2)), cells=cells))

    layout_type = "pilot_contents_card" if (h < 300 and len(rows) <= 1) else "contents_table"
    return ContentsLayoutResult(
        layout_type=layout_type,
        image_size=(w, h),
        table_box=grid.table_box,
        h_lines=grid.h_lines,
        v_lines=grid.v_lines,
        columns=columns,
        rows=rows,
    )


def detect_endbox_layout(
    img: np.ndarray,
    ocr_lines: Sequence[OcrLine],
) -> EndBoxLayoutResult:
    """
    Detect evaluation box outer boundary, horizontal row separators, vertical column
    separators, and classify layout as:
      - 'eee_notebook_5row' (bordered grid with Marks Allotted + Marks Awarded columns)
      - 'pilot_4row_card' (bordered Continuous Evaluation Scheme card without internal column grid)
      - 'unbordered_eval' (text-only layout fallback)
    """
    h, w = img.shape[:2]
    joined = " ".join(ln.text.lower() for ln in ocr_lines)

    # First try sharp morphological grid without dilation (ideal for crisp 1px printed table borders)
    grid = detect_table_grid(img, h_proj_frac=0.35, v_proj_frac=0.45, dilate_lines=False)
    if len(grid.h_lines) < 3:
        grid = detect_table_grid(img, h_proj_frac=0.30, v_proj_frac=0.30, dilate_lines=True)

    is_pilot_card = (
        "continuous evaluation scheme" in joined
        or "total mark awarded" in joined
        or "viva-voce" in joined
    )

    # Distinguish multi-column notebook grid vs pilot card
    has_multicolumn_grid = len(grid.h_lines) >= 6 and len(grid.v_lines) >= 3 and not is_pilot_card

    if is_pilot_card:
        layout_type = "pilot_4row_card"
    elif has_multicolumn_grid or ("marks allotted" in joined and len(grid.h_lines) >= 4):
        layout_type = "eee_notebook_5row"
    else:
        layout_type = "unbordered_eval"

    columns: Dict[str, Tuple[int, int]] = {}
    mark_cells: List[Dict[str, Any]] = []
    signature_zone: Optional[Tuple[int, int, int, int]] = None
    page_number_zone: Optional[Tuple[int, int, int, int]] = None

    if layout_type == "eee_notebook_5row" and grid.table_box and len(grid.h_lines) >= 4:
        tx1, ty1, tx2, ty2 = grid.table_box
        # Filter vertical lines inside the table X span
        table_vs = sorted(v for v in grid.v_lines if tx1 <= v <= tx2)
        # Expect [label_left, label|allotted, allotted|awarded, awarded_right]
        if len(table_vs) >= 4:
            columns["label"] = (table_vs[0], table_vs[-3])
            columns["allotted"] = (table_vs[-3], table_vs[-2])
            columns["awarded"] = (table_vs[-2], table_vs[-1])
        elif len(table_vs) == 3:
            columns["label"] = (tx1, table_vs[0])
            columns["allotted"] = (table_vs[0], table_vs[1])
            columns["awarded"] = (table_vs[1], table_vs[2])

        # Build row bands between consecutive horizontal lines
        if "awarded" in columns and len(grid.h_lines) >= 3:
            ax1, ax2 = columns["awarded"]
            lx1, lx2 = columns["label"]
            alx1, alx2 = columns["allotted"]
            row_keys_5 = ["preLab", "execution", "result", "postLab", "labRecord", "total"]
            # Skip header row (h_lines[0]..h_lines[1]) when 7 intervals exist (8 h_lines)
            data_start = 1 if len(grid.h_lines) >= 7 else 0
            data_intervals = list(zip(grid.h_lines[data_start:], grid.h_lines[data_start + 1:]))
            for idx, (ry1, ry2) in enumerate(data_intervals[:6]):
                key = row_keys_5[idx] if idx < len(row_keys_5) else f"row_{idx}"
                mark_cells.append({
                    "key": key,
                    "rowBox": [tx1, ry1, tx2, ry2],
                    "labelBox": [lx1, ry1, lx2, ry2],
                    "allottedBox": [alx1, ry1, alx2, ry2],
                    "awardedBox": [ax1, ry1, ax2, ry2],
                })

        signature_zone = (int(max(tx1, (tx1 + tx2) * 0.55)), int(ty2), int(min(w, tx2 + 40)), int(min(h, ty2 + max(45, (ty2 - ty1) * 0.35))))
        page_number_zone = (0, int(h * 0.85), w, h)
    else:
        # Pilot 4-row card or unbordered layout
        if grid.table_box:
            tx1, ty1, tx2, ty2 = grid.table_box
            signature_zone = (int((tx1 + tx2) * 0.65), int(ty1 + (ty2 - ty1) * 0.68), tx2, ty2)
        page_number_zone = (0, int(h * 0.85), w, h)

    return EndBoxLayoutResult(
        layout_type=layout_type,
        image_size=(w, h),
        evaluation_box=grid.table_box,
        h_lines=grid.h_lines,
        v_lines=grid.v_lines,
        columns=columns,
        mark_cells=mark_cells,
        signature_zone=signature_zone,
        page_number_zone=page_number_zone,
    )
