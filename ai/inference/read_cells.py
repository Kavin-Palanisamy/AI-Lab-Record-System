"""
Experiment: read the Page and Marks cell of every contents row on their own.

For each cell we make 2 image variants (raw crop, ink-isolated crop) and read each with
2 recognition models (PP-OCRv5_server_rec, PP-OCRv6_medium_rec). Everything is printed so
we can see how often the readings agree. Nothing is accepted or stored here.

Run with the Paddle environment, from the project root:
  .\\ai\\.venv\\Scripts\\python.exe ai\\inference\\read_cells.py ai\\inference\\ocr_out\\contents_lines.json
"""
import json
import os
import re
import statistics
import sys
from collections import Counter

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "ai-service"))
from app.verification.contents_parser import (  # noqa: E402
    DATE_RE, ROW_START_RE, _find_columns, load_paddleocr_json, parse_contents,
)

OUT_DIR = os.path.join("ai", "inference", "crops", "read")
EMPTY_INK_FRACTION = 0.004  # below this the cell is treated as blank (printed so it can be tuned)


def isolate_digits(cell):
    """Remove table rules, keep handwriting. Returns (line-like BGR image or None, ink fraction)."""
    g = cv2.cvtColor(cell, cv2.COLOR_BGR2GRAY)
    g = cv2.createCLAHE(2.0, (4, 4)).apply(g)
    bw = cv2.adaptiveThreshold(g, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 31, 12)
    h, w = bw.shape
    vk = cv2.getStructuringElement(cv2.MORPH_RECT, (1, max(15, h // 3)))
    hk = cv2.getStructuringElement(cv2.MORPH_RECT, (max(15, w // 2), 1))
    rules = cv2.bitwise_or(cv2.morphologyEx(bw, cv2.MORPH_OPEN, vk), cv2.morphologyEx(bw, cv2.MORPH_OPEN, hk))
    ink = cv2.subtract(bw, cv2.dilate(rules, np.ones((3, 3), np.uint8)))
    n, labels, stats, _ = cv2.connectedComponentsWithStats(ink, connectivity=8)
    keep = np.zeros_like(ink)
    for i in range(1, n):
        if stats[i, cv2.CC_STAT_AREA] >= 0.0015 * h * w and stats[i, cv2.CC_STAT_HEIGHT] >= 0.10 * h:
            keep[labels == i] = 255
    frac = float(np.count_nonzero(keep)) / (h * w)
    if frac < EMPTY_INK_FRACTION:
        return None, frac
    ys, xs = np.nonzero(keep)
    x1, x2, y1, y2 = xs.min(), xs.max(), ys.min(), ys.max()
    pad = int(0.35 * (y2 - y1 + 1))
    glyph = 255 - keep[max(0, y1 - pad): y2 + pad + 1, max(0, x1 - pad): x2 + pad + 1]
    gh, gw = glyph.shape
    if gw < 3 * gh:  # recognition models expect a text LINE, so pad to a wide strip
        canvas = np.full((gh, 3 * gh), 255, np.uint8)
        off = (3 * gh - gw) // 2
        canvas[:, off: off + gw] = glyph
        glyph = canvas
    return cv2.cvtColor(glyph, cv2.COLOR_GRAY2BGR), frac


def to_value(text):
    t = re.sub(r"\s+", "", str(text))
    return t if re.fullmatch(r"\d{1,3}(\.\d)?", t) else None


def read_with(reader, img):
    res = list(reader.predict(input=img, batch_size=1))[0]
    data = res.json
    data = data.get("res", data)
    return str(data["rec_text"]), float(data["rec_score"])


def main(json_path):
    meta = json.load(open(json_path, encoding="utf-8"))
    img = cv2.imread(meta["image_path"])
    if img is None or [img.shape[1], img.shape[0]] != list(meta["image_size"]):
        sys.exit("Image missing or does not match the OCR json. Re-run ocr_page.py.")
    h, w = img.shape[:2]
    lines = load_paddleocr_json(json_path)
    anchors = [i for i, ln in enumerate(lines) if DATE_RE.search(ln.text) or ROW_START_RE.match(ln.text)]
    cols = _find_columns(lines[: anchors[0]])
    if not anchors or cols is None:
        sys.exit("Could not find rows / Page+Marks header.")
    tops = [lines[i].box[1] for i in anchors]
    pitch = statistics.median(b - a for a, b in zip(tops, tops[1:])) if len(tops) > 1 else h * 0.07
    pad = 0.09 * pitch

    from paddleocr import TextRecognition  # slow import, so late
    readers = {
        "v5": TextRecognition(model_name="PP-OCRv5_server_rec"),
        "v6": TextRecognition(model_name="PP-OCRv6_medium_rec"),
    }
    line_ocr = {r.serial: r for r in parse_contents(lines, max_marks=1000).rows}
    os.makedirs(OUT_DIR, exist_ok=True)
    zones = {"page": (int(cols.b1), int(cols.b2)), "marks": (int(cols.b2), int(cols.b3))}

    for k, top in enumerate(tops):
        y1 = max(0, int(top - pad))
        y2 = min(h, int(tops[k + 1] - pad) if k + 1 < len(tops) else int(top + pitch - pad))
        row_no = k + 1
        print(f"\n=== row {row_no} (y {y1}-{y2}) ===")
        for zone, (x1, x2) in zones.items():
            cell = img[y1:y2, x1:x2]
            raw = cv2.resize(cell, None, fx=3, fy=3, interpolation=cv2.INTER_CUBIC)
            iso, frac = isolate_digits(cell)
            tag = f"row{row_no}_{zone}"
            cv2.imwrite(os.path.join(OUT_DIR, f"{tag}_raw.png"), raw)
            lr = line_ocr.get(row_no)
            line_val = (lr.page_no if zone == "page" else lr.marks) if lr else None
            if iso is None:
                print(f"{zone:5s}: EMPTY? ink={frac:.4f} (line-OCR value: {line_val})")
                continue
            cv2.imwrite(os.path.join(OUT_DIR, f"{tag}_isolated.png"), iso)
            values = []
            parts = []
            for vname, vimg in (("raw", raw), ("iso", iso)):
                for rname, reader in readers.items():
                    text, score = read_with(reader, vimg)
                    val = to_value(text)
                    values.append(val)
                    parts.append(f"{rname}/{vname}={text!r}({score:.2f})")
            good = [v for v in values if v is not None]
            top_val, cnt = (Counter(good).most_common(1)[0] if good else (None, 0))
            verdict = "AGREE" if cnt >= 3 else "DISAGREE"
            print(f"{zone:5s}: ink={frac:.3f} | " + " ".join(parts))
            print(f"       -> {verdict} top={top_val} ({cnt}/4) | line-OCR value: {line_val}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
