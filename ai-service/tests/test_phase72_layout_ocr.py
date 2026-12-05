"""
Phase 7.2: Layout Detection, Region-Based OCR, Multi-Variant Candidate Comparison,
Arithmetic Verification, and Ground-Truth Field-Level Accuracy Evaluation Tests.
"""
from __future__ import annotations

import difflib
import os
import shutil
import tempfile
import unittest

import cv2

from app.ocr.paddle_provider import get_paddle_engine
from app.preprocessing.preprocessor import ImagePreprocessor
from app.structure.layout_detector import detect_contents_layout, detect_endbox_layout
from app.verification.contents_parser import OcrLine
from app.verification.endbox_parser import (
    EndBoxMarks,
    compute_arithmetic_check,
    parse_endbox,
)
from app.verification.ocr_pipeline import Phase71OCRPipeline

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
REAL_CONTENTS = os.path.join(REPO_ROOT, "ai", "datasets", "raw", "student_001", "exp_001", "contents.jpg")
REAL_ENDBOX = os.path.join(REPO_ROOT, "ai", "datasets", "raw", "student_001", "exp_001", "endbox.jpg")
PILOT_INDEX = os.path.join(REPO_ROOT, "dataset", "pilot", "processed", "index", "PILOT-PILOT_STUDENT_01-EXP01_index.png")
PILOT_ENDBOX = os.path.join(REPO_ROOT, "dataset", "pilot", "processed", "endbox", "PILOT-PILOT_STUDENT_01-EXP01_endbox.png")

GT_CONTENTS_ROWS = [
    {"serialNumber": "01", "date": "2026-07-21", "title": "VI Characteristics of SCR and TRIAC", "pageNumber": "17", "marks": "73"},
    {"serialNumber": "02", "date": "2026-07-28", "title": "V-I and transfer Characteristics of MOSFET & IGBT", "pageNumber": "29", "marks": "73"},
    {"serialNumber": "03", "date": "2026-08-04", "title": "Step up chopper stepdown chopper", "pageNumber": "65", "marks": "73"},
    {"serialNumber": "04", "date": "2026-08-11", "title": "Single Phase half and fully controlled rectifier", "pageNumber": "41", "marks": "69"},
    {"serialNumber": "05", "date": "2026-08-18", "title": "Simulation of single Phase half & fully controlled Converter", "pageNumber": "91,95", "marks": "73"},
]

GT_ENDBOX_5ROW = {
    "preLab": "10",
    "execution": "25",
    "result": "20",
    "postLab": "9",
    "labRecord": "9",
    "total": "73",
    "pageNumber": "27",
}

GT_ENDBOX_4ROW_PILOT = {
    "preLab": "2.5",
    "execution": "3.5",
    "result": "2",
    "postLab": "1",
    "labRecord": None,
    "total": "9",
}


class TestPhase72LayoutAndArithmeticUnit(unittest.TestCase):
    """Fast unit tests for layout detection, 4-row vs 5-row separation, arithmetic checker & candidate conflicts."""

    def test_arithmetic_checker_flags_mismatch_without_overwriting_total(self):
        marks = EndBoxMarks(
            preLab="10",
            execution="25",
            result="20",
            postLab="9",
            labRecord="9",
            total="13",
        )
        arith = compute_arithmetic_check(marks, layout_type="eee_notebook_5row")
        self.assertEqual(arith["expectedTotal"], 73)
        self.assertEqual(arith["extractedTotal"], 13)
        self.assertFalse(arith["matches"])
        self.assertTrue(arith["componentsComplete"])
        self.assertIn("does not match", arith["warning"])
        # Must NEVER overwrite extracted total
        self.assertEqual(marks.total, "13")

    def test_pilot_4row_layout_parsed_separately_from_5row_eee_template(self):
        pilot_lines = [
            OcrLine("CONTINUOUS EVALUATION SCHEME", 0.99, (160, 160, 480, 180)),
            OcrLine("1. Aim, Pre-Lab & Circuit Diagram", 0.99, (30, 210, 260, 230)),
            OcrLine("2.5", 0.99, (450, 210, 490, 230)),
            OcrLine("2. Experimental Conduction & Readings", 0.99, (30, 240, 290, 260)),
            OcrLine("3.5", 0.99, (450, 240, 490, 260)),
            OcrLine("3. Calculations, Graphs & Model", 0.99, (30, 270, 260, 290)),
            OcrLine("2.0", 0.99, (450, 270, 490, 290)),
            OcrLine("4. Viva-Voce & Record Submission", 0.99, (30, 300, 260, 320)),
            OcrLine("1.0", 0.99, (450, 300, 490, 320)),
            OcrLine("TOTAL MARK AWARDED:", 0.99, (30, 355, 220, 380)),
            OcrLine("9.0/10.0", 0.99, (340, 355, 430, 380)),
        ]
        res = parse_endbox(pilot_lines, image_size=(640, 420), layout_type="pilot_4row_card")
        self.assertEqual(res.layoutType, "pilot_4row_card")
        self.assertEqual(res.marks.preLab, "2.5")
        self.assertEqual(res.marks.execution, "3.5")
        self.assertEqual(res.marks.result, "2")
        self.assertEqual(res.marks.postLab, "1")
        self.assertIsNone(res.marks.labRecord)
        self.assertEqual(res.marks.total, "9")
        self.assertTrue(res.arithmeticCheck["matches"])

    def test_conflicting_confusing_numbers_never_blindly_picked_by_confidence(self):
        pipe = Phase71OCRPipeline(preprocessor=ImagePreprocessor(), paddle_engine=get_paddle_engine())
        # Confusing pair 13 vs 73 with 1-vs-1 tie (even if 13 has score 0.98) -> must return None + uncertain=True!
        val, conf, unc, cands = pipe._resolve_cell_candidates(
            baseline_val="13",
            baseline_score=0.98,
            region_variants={"ink_boost": {"texts": ["73"], "scores": [0.74]}},
        )
        self.assertIsNone(val)
        self.assertTrue(unc)
        self.assertEqual(len(cands), 2)

        # Confusing pair 29 vs 13
        val2, _, unc2, _ = pipe._resolve_cell_candidates(
            baseline_val="29",
            baseline_score=0.95,
            region_variants={"raw": {"texts": ["13"], "scores": [0.91]}},
        )
        self.assertIsNone(val2)
        self.assertTrue(unc2)

        # Consensus 2-vs-1 (41 wins when raw + ink_boost agree against truncated full_page '4')
        val3, _, unc3, _ = pipe._resolve_cell_candidates(
            baseline_val="4",
            baseline_score=0.93,
            region_variants={
                "raw": {"texts": ["41"], "scores": [0.85]},
                "ink_boost": {"texts": ["41"], "scores": [0.90]},
            },
        )
        self.assertEqual(val3, "41")
        self.assertTrue(unc3)

        # 18 vs 78 and 9 vs 0 conflicts stay null
        val4, _, unc4, _ = pipe._resolve_cell_candidates(
            baseline_val="18",
            baseline_score=0.92,
            region_variants={"ink_boost": {"texts": ["78"], "scores": [0.81]}},
        )
        self.assertIsNone(val4)
        self.assertTrue(unc4)

        val5, _, unc5, _ = pipe._resolve_cell_candidates(
            baseline_val="9",
            baseline_score=0.89,
            region_variants={"clahe": {"texts": ["0"], "scores": [0.88]}},
        )
        self.assertIsNone(val5)
        self.assertTrue(unc5)

    def test_layout_detector_physical_grids_on_real_and_pilot_images(self):
        if os.path.exists(REAL_ENDBOX):
            end_img = cv2.imread(REAL_ENDBOX)
            e_layout = detect_endbox_layout(end_img, [OcrLine("Marks Allotted", 0.99)])
            self.assertEqual(e_layout.layout_type, "eee_notebook_5row")
            self.assertIsNotNone(e_layout.evaluation_box)
            self.assertGreaterEqual(len(e_layout.h_lines), 6)
            self.assertGreaterEqual(len(e_layout.v_lines), 3)
            self.assertGreaterEqual(len(e_layout.mark_cells), 5)

        if os.path.exists(PILOT_ENDBOX):
            p_img = cv2.imread(PILOT_ENDBOX)
            p_layout = detect_endbox_layout(p_img, [OcrLine("CONTINUOUS EVALUATION SCHEME", 0.99)])
            self.assertEqual(p_layout.layout_type, "pilot_4row_card")
            self.assertIsNotNone(p_layout.evaluation_box)


class TestPhase72GroundTruthEvaluation(unittest.TestCase):
    """Measures actual field-level extraction accuracy across real & pilot images."""

    @classmethod
    def setUpClass(cls):
        cls.engine = get_paddle_engine()
        if not cls.engine.is_available():
            raise unittest.SkipTest("PaddleOCR runtime unavailable")
        cls.tmp_dir = tempfile.mkdtemp(prefix="securelab_p72_eval_")
        cls.pipeline = Phase71OCRPipeline(
            preprocessor=ImagePreprocessor(processed_dir=cls.tmp_dir),
            paddle_engine=cls.engine,
        )

    @classmethod
    def tearDownClass(cls):
        cls.engine.shutdown()
        shutil.rmtree(cls.tmp_dir, ignore_errors=True)

    def test_ground_truth_contents_and_endbox_metrics(self):
        # 1. Contents page evaluation
        c_res = self.pipeline.process_single(image_path=REAL_CONTENTS, expected_doc_type="contents", save_processed=False)
        rows = c_res.get("rows", [])
        row_rate = len(rows) / len(GT_CONTENTS_ROWS)
        exp_no_ok = sum(1 for p, g in zip(rows, GT_CONTENTS_ROWS) if p.get("serialNumber") == g["serialNumber"])
        date_ok = sum(1 for p, g in zip(rows, GT_CONTENTS_ROWS) if p.get("date") == g["date"])
        page_ok = sum(1 for p, g in zip(rows, GT_CONTENTS_ROWS) if p.get("pageNumber") == g["pageNumber"])
        marks_ok = sum(1 for p, g in zip(rows, GT_CONTENTS_ROWS) if p.get("marks") == g["marks"])
        title_sims = [
            difflib.SequenceMatcher(None, (p.get("experimentTitle") or "").lower(), g["title"].lower()).ratio()
            for p, g in zip(rows, GT_CONTENTS_ROWS)
        ]
        title_ok = sum(1 for sim in title_sims if sim >= 0.65)

        print(
            f"\n[P7.2 CONTENTS GT] layout={c_res.get('layoutType')} "
            f"row_detect={len(rows)}/5 ({row_rate*100:.0f}%) "
            f"exp_no={exp_no_ok}/5 title(>0.65)={title_ok}/5 "
            f"date={date_ok}/5 page={page_ok}/5 marks={marks_ok}/5"
        )
        self.assertEqual(len(rows), 5)
        self.assertGreaterEqual(page_ok, 4, "Region-based OCR should recover >= 4/5 contents page numbers")

        # 2. Real 5-row Endbox evaluation
        e_res = self.pipeline.process_single(image_path=REAL_ENDBOX, expected_doc_type="endbox", save_processed=False)
        e_marks = e_res.get("marks", {})
        comp_keys_5 = ("preLab", "execution", "result", "postLab", "labRecord")
        comp_ok_5 = sum(1 for k in comp_keys_5 if e_marks.get(k) == GT_ENDBOX_5ROW[k])
        total_ok_5 = 1 if e_marks.get("total") == GT_ENDBOX_5ROW["total"] else 0

        print(
            f"[P7.2 ENDBOX 5-ROW GT] layout={e_res.get('layoutType')} "
            f"components={comp_ok_5}/5 total={total_ok_5}/1 "
            f"page={e_res.get('pageNumber')} (gt={GT_ENDBOX_5ROW['pageNumber']}) "
            f"arith={e_res.get('arithmeticCheck')}"
        )
        self.assertEqual(e_res.get("layoutType"), "eee_notebook_5row")
        self.assertEqual(comp_ok_5, 5, "All 5 component marks on real endbox should match ground truth")
        self.assertFalse(e_res["arithmeticCheck"]["matches"])
        self.assertEqual(e_res["arithmeticCheck"]["expectedTotal"], 73)

        # 3. Pilot 4-row Endbox evaluation
        if os.path.exists(PILOT_ENDBOX):
            p_res = self.pipeline.process_single(image_path=PILOT_ENDBOX, expected_doc_type="endbox", save_processed=False)
            p_marks = p_res.get("marks", {})
            comp_keys_4 = ("preLab", "execution", "result", "postLab")
            comp_ok_4 = sum(1 for k in comp_keys_4 if p_marks.get(k) == GT_ENDBOX_4ROW_PILOT[k])
            total_ok_4 = 1 if p_marks.get("total") == GT_ENDBOX_4ROW_PILOT["total"] else 0
            print(
                f"[P7.2 ENDBOX 4-ROW PILOT GT] layout={p_res.get('layoutType')} "
                f"components={comp_ok_4}/4 labRecord={p_marks.get('labRecord')} total={total_ok_4}/1 "
                f"arith={p_res.get('arithmeticCheck')}"
            )
            self.assertEqual(p_res.get("layoutType"), "pilot_4row_card")
            self.assertEqual(comp_ok_4, 4)
            self.assertIsNone(p_marks.get("labRecord"))
            self.assertEqual(total_ok_4, 1)
            self.assertTrue(p_res["arithmeticCheck"]["matches"])


if __name__ == "__main__":
    unittest.main()
