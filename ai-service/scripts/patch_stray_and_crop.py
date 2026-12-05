"""Patch 3 (run from the project root).
1) contents_parser.py: text far below the last table row (e.g. the page number printed
   at the bottom of the sheet) is no longer glued onto the last row.
2) crop_contents_cells.py: finds rows the same way the parser does (date OR '2)' prefix),
   so a row with a misread date is not skipped and row labels stay correct."""
import sys

def patch(path, swaps):
    src = open(path, encoding="utf-8").read()
    for old, new in swaps:
        assert src.count(old) == 1, f"{path}: expected exactly 1 match for {old[:70]!r}, found {src.count(old)}"
        src = src.replace(old, new)
    open(path, "w", encoding="utf-8").write(src)
    print("patched OK:", path)

patch("ai-service/app/verification/contents_parser.py", [
('''    anchor_y: List[float] = []
    tol = 0.0
    if res.geometry_used:
        anchor_y = [_cy(lines[i].box) for i in anchors]  # type: ignore[arg-type]
        if len(anchor_y) > 1:
            tol = 0.15 * statistics.median(b - a for a, b in zip(anchor_y, anchor_y[1:]))
''', '''    anchor_y: List[float] = []
    tol = 0.0
    pitch = 0.0
    if res.geometry_used:
        anchor_y = [_cy(lines[i].box) for i in anchors]  # type: ignore[arg-type]
        if len(anchor_y) > 1:
            pitch = statistics.median(b - a for a, b in zip(anchor_y, anchor_y[1:]))
            tol = 0.15 * pitch
'''),
('''            cy = _cy(ln.box)
            found = None
            for k, ay in enumerate(anchor_y):
                if ay - tol <= cy:
                    found = k
            return found
''', '''            cy = _cy(ln.box)
            found = None
            for k, ay in enumerate(anchor_y):
                if ay - tol <= cy:
                    found = k
            # text far below the last row is not part of the table (e.g. printed page number)
            if found is not None and found == len(anchor_y) - 1 and pitch and cy > anchor_y[found] + 1.6 * pitch:
                return None
            return found
'''),
])

patch("ai-service/scripts/crop_contents_cells.py", [
("from app.verification.contents_parser import DATE_RE, _find_columns, load_paddleocr_json  # noqa: E402",
 "from app.verification.contents_parser import DATE_RE, ROW_START_RE, _find_columns, load_paddleocr_json  # noqa: E402"),
("    anchors = [i for i, ln in enumerate(lines) if DATE_RE.search(ln.text)]",
 "    anchors = [i for i, ln in enumerate(lines) if DATE_RE.search(ln.text) or ROW_START_RE.match(ln.text)]"),
])
