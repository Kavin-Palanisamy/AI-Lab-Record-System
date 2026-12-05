"""
Phase 7.1: AI Image Processing + OCR Integration Tests (All 10 Test Cases)

Tests:
  1. Clear contents page (real + pilot) & original file preservation
  2. Blurred contents page
  3. Multiple experiment rows (5 rows vs manually verified ground truth)
  4. Clear endbox (real + pilot)
  5. Handwritten marks extraction & honest ground-truth comparison
  6. Missing page number (stays null + warning)
  7. Poor lighting (CLAHE enhancement activation & text recovery)
  8. Rotated image (90 deg cardinal orientation + 5 deg skew detection/correction)
  9. Unsupported / corrupted image rejection (FastAPI 422 + pipeline failed)
 10. OCR processing failure graceful handling
"""
from __future__ import annotations

import hashlib
import os
import shutil
import tempfile
import unittest

import cv2
import numpy as np
from fastapi.testclient import TestClient

from app.main import app
from app.ocr.paddle_provider import PaddleOCRResult, get_paddle_engine
from app.preprocessing.preprocessor import ImagePreprocessor
from app.verification.contents_parser import OcrLine
from app.verification.endbox_parser import parse_endbox
from app.verification.ocr_pipeline import Phase71OCRPipeline, identify_document_type

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
REAL_CONTENTS = os.path.join(REPO_ROOT, "ai", "datasets", "raw", "student_001", "exp_001", "contents.jpg")
REAL_ENDBOX = os.path.join(REPO_ROOT, "ai", "datasets", "raw", "student_001", "exp_001", "endbox.jpg")
PILOT_INDEX = os.path.join(REPO_ROOT, "dataset", "pilot", "processed", "index", "PILOT-PILOT_STUDENT_01-EXP01_index.png")
PILOT_ENDBOX = os.path.join(REPO_ROOT, "dataset", "pilot", "processed", "endbox", "PILOT-PILOT_STUDENT_01-EXP01_endbox.png")

# Manually verified ground truth for ai/datasets/raw/student_001/exp_001/contents.jpg
GROUND_TRUTH_CONTENTS = [
    {"experimentNumber": "01", "date": "2026-07-21", "pageNumber": "17", "marks": "73"},
    {"experimentNumber": "02", "date": "2026-07-28", "pageNumber": "29", "marks": "73"},
    {"experimentNumber": "03", "date": "2026-08-04", "pageNumber": "65", "marks": "73"},
    {"experimentNumber": "04", "date": "2026-08-11", "pageNumber": "41", "marks": "69"},
    {"experimentNumber": "05", "date": "2026-08-18", "pageNumber": "91,95", "marks": "73"},
]

# Manually verified ground truth for ai/datasets/raw/student_001/exp_001/endbox.jpg
GROUND_TRUTH_ENDBOX = {
    "preLab": "10",
    "execution": "25",
    "result": "20",
    "postLab": "9",
    "labRecord": "9",
    "total": "73",
    "pageNumber": "27",
    "signatureDetected": True,
}


def _sha256(path: str) -> str:
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


class _FailingPaddleEngine:
    """Stub OCR engine simulating a runtime failure."""

    def is_available(self) -> bool:
        return True

    def run_ocr(self, *args, **kwargs) -> PaddleOCRResult:
        return PaddleOCRResult(
            available=False,
            error="Simulated PaddleOCR engine crash",
            warnings=["OCR processing failure: Simulated PaddleOCR engine crash"],
        )


class TestPhase71UnitAndFailureCases(unittest.TestCase):
    """Fast unit + API contract tests (preprocessing, parsers, unsupported image, OCR failure)."""

    def setUp(self):
        self.tmp_dir = tempfile.mkdtemp(prefix="securelab_p71_")
        self.preprocessor = ImagePreprocessor(processed_dir=self.tmp_dir)
        self.client = TestClient(app)

    def tearDown(self):
        shutil.rmtree(self.tmp_dir, ignore_errors=True)

    def test_preprocessing_preserves_original_and_saves_separately(self):
        if not os.path.exists(REAL_CONTENTS):
            self.skipTest("Real contents image not found")

        orig_hash = _sha256(REAL_CONTENTS)
        res = self.preprocessor.preprocess(image_path=REAL_CONTENTS, prefix="unit_c", save_outputs=True)
        after_hash = _sha256(REAL_CONTENTS)

        self.assertEqual(orig_hash, after_hash, "Original image must never be overwritten")
        self.assertIn("deskewedColor", res.saved_paths)
        self.assertIn("claheEnhanced", res.saved_paths)
        self.assertIn("adaptiveBinary", res.saved_paths)
        for p in res.saved_paths.values():
            self.assertTrue(os.path.exists(p))
            self.assertNotEqual(os.path.abspath(p), os.path.abspath(REAL_CONTENTS))

    def test_skew_detection_and_correction(self):
        # Create synthetic crisp table image rotated by 5 degrees
        canvas = np.full((600, 800, 3), 255, dtype=np.uint8)
        for y in range(100, 500, 80):
            cv2.line(canvas, (80, y), (720, y), (0, 0, 0), 2)
        skewed = ImagePreprocessor.rotate_bound(canvas, -5.0)
        ok, buf = cv2.imencode(".png", skewed)
        self.assertTrue(ok)

        res = self.preprocessor.preprocess(image_bytes=buf.tobytes(), prefix="skew_test", save_outputs=False)
        self.assertTrue(res.skew_corrected)
        self.assertGreater(abs(res.skew_angle_deg), 2.5)

    def test_case_9_unsupported_image_rejected_cleanly(self):
        # Pipeline rejects non-image bytes
        pipeline = Phase71OCRPipeline(preprocessor=self.preprocessor, paddle_engine=_FailingPaddleEngine())
        out = pipeline.process_single(image_bytes=b"plain text not an image", expected_doc_type="contents", save_processed=False)
        self.assertEqual(out["processingStatus"], "failed")
        self.assertTrue(len(out["warnings"]) > 0)

        # FastAPI /ocr/process-image returns 422 for text MIME
        resp = self.client.post(
            "/ocr/process-image",
            files={"file": ("notes.txt", b"hello world", "text/plain")},
        )
        self.assertEqual(resp.status_code, 422)

    def test_case_10_ocr_processing_failure_graceful(self):
        if not os.path.exists(REAL_CONTENTS):
            self.skipTest("Real contents image not found")

        pipeline = Phase71OCRPipeline(preprocessor=self.preprocessor, paddle_engine=_FailingPaddleEngine())
        pair = pipeline.process_pair(contents_path=REAL_CONTENTS, endbox_path=REAL_ENDBOX, save_processed=False)
        self.assertFalse(pair["success"])
        self.assertEqual(pair["processingStatus"], "failed")
        self.assertEqual(pair["contents"]["processingStatus"], "failed")
        self.assertIn("Simulated PaddleOCR engine crash", pair["contents"]["error"])

    def test_endbox_parser_never_invents_missing_page(self):
        lines = [
            OcrLine("Details", 0.99, (219, 372, 266, 394)),
            OcrLine("Marks Allotted", 0.99, (346, 371, 436, 394)),
            OcrLine("Marks", 0.99, (472, 367, 517, 385)),
            OcrLine("Awarded", 0.99, (466, 380, 524, 400)),
            OcrLine("Pre Lab Questions", 0.99, (153, 403, 258, 423)),
            OcrLine("10", 0.99, (380, 402, 404, 426)),
            OcrLine("9", 0.95, (476, 400, 508, 425)),
            OcrLine("Total", 0.99, (150, 528, 193, 552)),
            OcrLine("75", 0.99, (381, 527, 407, 548)),
            OcrLine("70", 0.95, (460, 526, 500, 550)),
        ]
        res = parse_endbox(lines, image_size=(579, 861))
        self.assertIsNone(res.pageNumber)
        self.assertIn("Page number not detected in evaluation box image.", res.warnings)
        self.assertEqual(res.marks.preLab, "9")
        self.assertEqual(res.marks.total, "70")

    def test_document_type_classification(self):
        c_type, _ = identify_document_type([OcrLine("CONTENTS", 0.99), OcrLine("Name of the Experiment", 0.98)])
        e_type, _ = identify_document_type([OcrLine("Pre Lab Questions", 0.99), OcrLine("Marks Awarded", 0.99)])
        self.assertEqual(c_type, "contents")
        self.assertEqual(e_type, "endbox")


class TestPhase71RealPaddleOCRBenchmark(unittest.TestCase):
    """
    Runs real OpenCV + PaddleOCR pipeline across test cases 1..8 on real & transformed lab images,
    measuring actual extraction accuracy against ground truth.
    """

    @classmethod
    def setUpClass(cls):
        cls.engine = get_paddle_engine()
        if not cls.engine.is_available():
            raise unittest.SkipTest("PaddleOCR runtime unavailable")
        cls.tmp_dir = tempfile.mkdtemp(prefix="securelab_p71_real_")
        cls.pipeline = Phase71OCRPipeline(
            preprocessor=ImagePreprocessor(processed_dir=cls.tmp_dir),
            paddle_engine=cls.engine,
        )

    @classmethod
    def tearDownClass(cls):
        cls.engine.shutdown()
        shutil.rmtree(cls.tmp_dir, ignore_errors=True)

    def test_cases_1_3_5_real_clear_contents_and_multi_rows(self):
        res = self.pipeline.process_single(image_path=REAL_CONTENTS, expected_doc_type="contents", save_processed=True)
        self.assertEqual(res["processingStatus"], "completed")
        self.assertEqual(res["documentType"], "contents")
        exps = res["experiments"]
        self.assertEqual(len(exps), 5, "Should detect all 5 experiment rows on contents page")

        # Measure ground truth matches honestly
        date_matches = sum(1 for pred, gt in zip(exps, GROUND_TRUTH_CONTENTS) if pred["date"] == gt["date"])
        page_matches = sum(1 for pred, gt in zip(exps, GROUND_TRUTH_CONTENTS) if pred["pageNumber"] == gt["pageNumber"])
        mark_matches = sum(1 for pred, gt in zip(exps, GROUND_TRUTH_CONTENTS) if pred["marks"] == gt["marks"])
        print(
            f"\n[METRIC Contents Clear] rows={len(exps)}/5 dates={date_matches}/5 "
            f"pages={page_matches}/5 marks={mark_matches}/5 rawConf={res['rawOcrConfidence']}"
        )
        self.assertGreaterEqual(date_matches, 3)
        self.assertGreaterEqual(page_matches, 2)

    def test_cases_4_5_real_clear_endbox_and_handwritten_marks(self):
        res = self.pipeline.process_single(image_path=REAL_ENDBOX, expected_doc_type="endbox", save_processed=True)
        self.assertEqual(res["processingStatus"], "completed")
        self.assertEqual(res["documentType"], "endbox")
        marks = res["marks"]

        comp_keys = ("preLab", "execution", "result", "postLab", "labRecord", "total")
        comp_matches = sum(1 for k in comp_keys if marks.get(k) == GROUND_TRUTH_ENDBOX[k])
        print(
            f"\n[METRIC Endbox Clear] marks={marks} matched={comp_matches}/6 "
            f"page={res['pageNumber']} (gt={GROUND_TRUTH_ENDBOX['pageNumber']}) "
            f"sig={res['signatureDetected']} conf={res['confidence']}"
        )
        self.assertEqual(res["pageNumber"], GROUND_TRUTH_ENDBOX["pageNumber"])
        self.assertTrue(res["signatureDetected"])
        self.assertGreaterEqual(comp_matches, 4)

    def test_pilot_card_contents_and_endbox(self):
        if not os.path.exists(PILOT_INDEX) or not os.path.exists(PILOT_ENDBOX):
            self.skipTest("Pilot dataset images missing")

        c_res = self.pipeline.process_single(image_path=PILOT_INDEX, expected_doc_type="contents", save_processed=False)
        e_res = self.pipeline.process_single(image_path=PILOT_ENDBOX, expected_doc_type="endbox", save_processed=False)
        print(f"\n[METRIC Pilot Index] experiments={c_res.get('experiments')}")
        print(f"[METRIC Pilot Endbox] marks={e_res.get('marks')} conf={e_res.get('confidence')}")
        self.assertEqual(c_res["documentType"], "contents")
        self.assertGreaterEqual(len(c_res["experiments"]), 1)
        self.assertEqual(e_res["documentType"], "endbox")
        self.assertEqual(e_res["marks"].get("total"), "9")

    def test_case_2_blurred_contents(self):
        img = cv2.imread(REAL_CONTENTS)
        blurred = cv2.GaussianBlur(img, (21, 21), 8.0)
        ok, buf = cv2.imencode(".png", blurred)
        self.assertTrue(ok)

        res = self.pipeline.process_single(image_bytes=buf.tobytes(), expected_doc_type="contents", save_processed=False)
        print(f"\n[METRIC Blurred Contents] blurScore={res['preprocessing']['blurScore']} status={res['processingStatus']} warnings={res['warnings']}")
        self.assertEqual(res["processingStatus"], "completed")
        self.assertLess(res["preprocessing"]["blurScore"], 0.35)
        self.assertTrue(len(res["warnings"]) > 0)

    def test_case_6_missing_page_number(self):
        img = cv2.imread(REAL_ENDBOX)
        h, w = img.shape[:2]
        # Mask out the bottom page number ("27") region cleanly with paper white
        masked = img.copy()
        masked[int(h * 0.90):h, :] = 240
        ok, buf = cv2.imencode(".png", masked)
        self.assertTrue(ok)

        res = self.pipeline.process_single(image_bytes=buf.tobytes(), expected_doc_type="endbox", save_processed=False)
        print(f"\n[METRIC Missing Page] pageNumber={res.get('pageNumber')} warnings={res.get('warnings')}")
        self.assertIsNone(res.get("pageNumber"))
        self.assertTrue(any("page number" in w.lower() for w in res.get("warnings", [])))

    def test_case_7_poor_lighting(self):
        img = cv2.imread(REAL_ENDBOX)
        dark = np.clip(img.astype(np.float32) * 0.30, 0, 255).astype(np.uint8)
        ok, buf = cv2.imencode(".png", dark)
        self.assertTrue(ok)

        res = self.pipeline.process_single(image_bytes=buf.tobytes(), expected_doc_type="endbox", save_processed=False)
        print(
            f"\n[METRIC Poor Lighting] brightness={res['preprocessing']['brightness']} "
            f"marks={res.get('marks')} warnings={res.get('warnings')}"
        )
        self.assertEqual(res["processingStatus"], "completed")
        self.assertLess(res["preprocessing"]["brightness"], 0.35)
        self.assertTrue(any("clahe" in w.lower() or "lighting" in w.lower() for w in res.get("warnings", [])))
        self.assertEqual(res["marks"].get("preLab"), "10")

    def test_case_8_rotated_image_90cw(self):
        img = cv2.imread(REAL_CONTENTS)
        rot90 = cv2.rotate(img, cv2.ROTATE_90_CLOCKWISE)
        ok, buf = cv2.imencode(".png", rot90)
        self.assertTrue(ok)

        res = self.pipeline.process_single(image_bytes=buf.tobytes(), expected_doc_type="contents", save_processed=False)
        print(
            f"\n[METRIC Rotated 90CW] detectedOri={res['preprocessing']['orientationAngleDeg']} "
            f"docType={res['documentType']} rows={len(res.get('experiments', []))}"
        )
        self.assertEqual(res["processingStatus"], "completed")
        self.assertEqual(res["preprocessing"]["orientationAngleDeg"], 90)
        self.assertEqual(res["documentType"], "contents")
        self.assertGreaterEqual(len(res["experiments"]), 4)


if __name__ == "__main__":
    unittest.main()
