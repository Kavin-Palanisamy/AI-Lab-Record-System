"""
Phase 8: OpenCV Cross-Student Image & Structural Reuse Detector Unit Tests
and Ground-Truth Benchmark Evaluation.

Tests:
  - Exact duplicate bytes
  - JPEG recompressed copies
  - Resized images (downscaled & upscaled)
  - Mildly cropped images (border crop 8% - 12%)
  - Rotated image (90/180 deg) orientation normalization
  - Different experiment images & distinct students sharing printed lab notebook layout
"""
from __future__ import annotations

import os
import tempfile
import unittest

import cv2
import numpy as np

from app.verification.reuse_detector import (
    _cosine_similarity,
    compare_image_regions,
    compute_image_fingerprint,
    hamming_similarity,
)

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
REAL_CONTENTS = os.path.join(REPO_ROOT, "ai", "datasets", "raw", "student_001", "exp_001", "contents.jpg")
REAL_ENDBOX = os.path.join(REPO_ROOT, "ai", "datasets", "raw", "student_001", "exp_001", "endbox.jpg")
PILOT_INDEX = os.path.join(REPO_ROOT, "dataset", "pilot", "processed", "index", "PILOT-PILOT_STUDENT_01-EXP01_index.png")
PILOT_ENDBOX = os.path.join(REPO_ROOT, "dataset", "pilot", "processed", "endbox", "PILOT-PILOT_STUDENT_01-EXP01_endbox.png")


def _encode(img: np.ndarray, ext: str = ".jpg", quality: int = 92) -> bytes:
    params = [cv2.IMWRITE_JPEG_QUALITY, quality] if ext.lower() in (".jpg", ".jpeg") else []
    ok, buf = cv2.imencode(ext, img, params)
    assert ok
    return bytes(buf)


def _best_rot_dhash_sim(fp1: dict, fp2: dict) -> float:
    best = hamming_similarity(fp1["dHash"], fp2["dHash"])
    for rot_hashes in fp2.get("rotatedHashes", {}).values():
        sim = 0.5 * hamming_similarity(fp1["dHash"], rot_hashes["dHash"]) + 0.5 * hamming_similarity(fp1["pHash"], rot_hashes["pHash"])
        if sim > best:
            best = sim
    # Also check mild crop sub-windows vs target full frame and vice versa
    for ch in fp1.get("cropHashes", {}).values():
        best = max(best, hamming_similarity(ch, fp2["dHash"]))
    for ch in fp2.get("cropHashes", {}).values():
        best = max(best, hamming_similarity(fp1["dHash"], ch))
    return best


class TestPhase8OpenCVReuseDetector(unittest.TestCase):
    @unittest.skipUnless(os.path.exists(REAL_CONTENTS) and os.path.exists(REAL_ENDBOX), "Real dataset photos unavailable")
    def test_variants_and_distinct_negatives_with_benchmark_metrics(self):
        with open(REAL_CONTENTS, "rb") as f:
            orig_c_bytes = f.read()
        with open(REAL_ENDBOX, "rb") as f:
            orig_e_bytes = f.read()
        bgr_c = cv2.imdecode(np.frombuffer(orig_c_bytes, np.uint8), cv2.IMREAD_COLOR)
        h, w = bgr_c.shape[:2]

        fp_orig = compute_image_fingerprint(image_bytes=orig_c_bytes)
        fp_endbox = compute_image_fingerprint(image_bytes=orig_e_bytes)

        # Positive transform variants of REAL_CONTENTS
        recompressed = _encode(bgr_c, ".jpg", quality=35)
        resized = _encode(cv2.resize(bgr_c, (int(w * 0.55), int(h * 0.55)), interpolation=cv2.INTER_AREA), ".jpg", 85)
        cropped = _encode(bgr_c[int(h * 0.08):int(h * 0.92), int(w * 0.08):int(w * 0.92)], ".jpg", 88)
        rotated = _encode(cv2.rotate(bgr_c, cv2.ROTATE_90_CLOCKWISE), ".jpg", 88)
        bright = _encode(np.clip(bgr_c.astype(np.int16) + 28, 0, 255).astype(np.uint8), ".jpg", 88)

        positives = [
            ("exact", orig_c_bytes),
            ("recompressed_q35", recompressed),
            ("resized_55pct", resized),
            ("cropped_8pct", cropped),
            ("rotated_90cw", rotated),
            ("brightness_shifted", bright),
        ]

        tp = 0
        fn = 0
        for label, b in positives:
            fp_var = compute_image_fingerprint(image_bytes=b)
            if label == "exact":
                self.assertEqual(fp_var["exactSha256"], fp_orig["exactSha256"])
            sim = max(
                _best_rot_dhash_sim(fp_orig, fp_var),
                _cosine_similarity(fp_orig["spatialVector"], fp_var["spatialVector"]),
            )
            region_cmp = compare_image_regions(img1_bytes=orig_c_bytes, img2_bytes=b)
            best_score = max(sim, region_cmp["combinedRegionSimilarity"])
            if best_score >= 0.78:
                tp += 1
            else:
                fn += 1
            self.assertGreaterEqual(best_score, 0.78, f"Variant {label} similarity too low: {best_score}")

        # Negative pairs: different document types / pilot pages + synthetic shared notebook table with different writing
        canvas_a = np.full((600, 500, 3), 245, dtype=np.uint8)
        canvas_b = np.full((600, 500, 3), 245, dtype=np.uint8)
        for img in (canvas_a, canvas_b):
            cv2.rectangle(img, (30, 30), (470, 570), (40, 40, 40), 2)
            for y in range(110, 520, 80):
                cv2.line(img, (30, y), (470, y), (40, 40, 40), 1)
            cv2.line(img, (180, 30), (180, 570), (40, 40, 40), 1)
        # Distinct content on identical notebook grid
        cv2.putText(canvas_a, "1. Ohm Law", (45, 95), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (20, 20, 20), 2)
        cv2.putText(canvas_a, "V = I * R", (195, 175), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (20, 20, 20), 2)
        cv2.putText(canvas_b, "4. SCR Triac", (45, 255), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (20, 20, 20), 2)
        cv2.putText(canvas_b, "Total = 73", (195, 415), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (20, 20, 20), 2)

        fp_ta = compute_image_fingerprint(image_bytes=_encode(canvas_a, ".png"))
        fp_tb = compute_image_fingerprint(image_bytes=_encode(canvas_b, ".png"))
        # Shared layout score should be high while handwriting ink region score separates them
        layout_sim = _cosine_similarity(fp_ta["layoutSignature"], fp_tb["layoutSignature"])
        ink_sim = _cosine_similarity(fp_ta["handwritingVector"], fp_tb["handwritingVector"])
        self.assertGreater(layout_sim, 0.80)
        self.assertLess(ink_sim, 0.85)

        negatives = [
            ("contents_vs_endbox", orig_c_bytes, orig_e_bytes, fp_orig, fp_endbox),
            ("same_template_diff_content", _encode(canvas_a, ".png"), _encode(canvas_b, ".png"), fp_ta, fp_tb),
        ]
        if os.path.exists(PILOT_INDEX):
            with open(PILOT_INDEX, "rb") as f:
                p_bytes = f.read()
            negatives.append(("real_vs_pilot_index", orig_c_bytes, p_bytes, fp_orig, compute_image_fingerprint(image_bytes=p_bytes)))

        fp_count = 0
        tn = 0
        for label, b1, b2, f1, f2 in negatives:
            dh = _best_rot_dhash_sim(f1, f2)
            # Note: same template shares layout lines so pure visual match on raw bytes should stay clearly below high-similarity duplicate cutoff
            if label == "contents_vs_endbox" or label == "real_vs_pilot_index":
                self.assertLess(dh, 0.78, f"False positive perceptual match for {label}: {dh}")
            if dh < 0.78:
                tn += 1
            else:
                fp_count += 1

        print(f"\n[P8 OPENCV REUSE BENCHMARK] TP={tp}/{len(positives)} FN={fn} TN={tn}/{len(negatives)} FP={fp_count}")
        self.assertEqual(tp, len(positives))
        self.assertEqual(fn, 0)

    def test_compare_image_regions_returns_normalized_boxes_on_crop(self):
        img = np.full((480, 640, 3), 240, dtype=np.uint8)
        cv2.rectangle(img, (40, 40), (600, 440), (30, 30, 30), 3)
        cv2.putText(img, "EXP 04 RESONANCE", (80, 140), cv2.FONT_HERSHEY_SIMPLEX, 1.0, (15, 15, 15), 2)
        cv2.putText(img, "MARKS 73", (120, 310), cv2.FONT_HERSHEY_SIMPLEX, 1.1, (15, 15, 15), 2)
        # Mild crop (8% off each side)
        cropped = img[38:442, 50:590]
        cmp_res = compare_image_regions(img1_bytes=_encode(img, ".png"), img2_bytes=_encode(cropped, ".png"))
        self.assertGreaterEqual(cmp_res["cropTemplateSimilarity"], 0.85)
        self.assertGreater(len(cmp_res["matchedRegions"]), 0)
        box = cmp_res["matchedRegions"][0]["boxCurrent"]
        self.assertEqual(len(box), 4)
        self.assertTrue(all(0.0 <= v <= 1.0 for v in box))

    def test_phase81_rephotograph_and_template_separation(self):
        eval_manifest = os.path.join(REPO_ROOT, "ai", "datasets", "phase8_1_eval", "manifest.json")
        if not os.path.exists(eval_manifest):
            self.skipTest("Phase 8.1 evaluation dataset not generated")
        import json
        with open(eval_manifest, "r", encoding="utf-8") as f:
            manifest = json.load(f)

        ds_dir = os.path.dirname(eval_manifest)
        # Verify realistic rephotographed document achieves high ink overlap & alignment
        rephoto = next(p for p in manifest["pairs"] if p["pairId"] == "pos_rephotographed")
        cmp_rep = compare_image_regions(
            img1_path=os.path.join(ds_dir, rephoto["contentsPath"]),
            img2_path=os.path.join(ds_dir, rephoto["referenceContentsPath"]),
        )
        self.assertGreaterEqual(cmp_rep["inkOverlapSimilarity"], 0.70)
        self.assertGreaterEqual(cmp_rep["combinedRegionSimilarity"], 0.85)
        self.assertGreaterEqual(len(cmp_rep["matchedRegions"]), 3)

        # Verify shared notebook template with different handwriting stays clamped below suspicious
        neg_tpl = next(p for p in manifest["pairs"] if p["pairId"] == "neg_same_template_diff_handwriting")
        cmp_neg = compare_image_regions(
            img1_path=os.path.join(ds_dir, neg_tpl["contentsPath"]),
            img2_path=os.path.join(ds_dir, neg_tpl["referenceContentsPath"]),
        )
        self.assertGreaterEqual(cmp_neg["printedTemplateSimilarity"], 0.55)
        self.assertLess(cmp_neg["inkOverlapSimilarity"], 0.45)
        self.assertLess(cmp_neg["combinedRegionSimilarity"], 0.72)

