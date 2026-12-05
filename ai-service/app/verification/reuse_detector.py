"""
Phase 8 + 8.1: OpenCV Cross-Student Image & Structural Reuse Detector
=====================================================================

Separates printed notebook template geometry from actual handwritten/document ink:
  1. Exact SHA-256 hash.
  2. Illumination-normalized (reflectance) perceptual & multi-crop hashes:
     - Normalized against shadows, uneven lighting, brightness, and contrast shifts.
     - 0/90/180/270 cardinal rotation hashes + multi-window border-crop hashes.
  3. Separated Descriptors:
     - Printed Template Descriptor (`layoutSignature`): morphological H/V table borders.
     - Isolated Interior Ink Descriptor (`handwritingVector`): 8x4 fine interior ink
       density + Sobel stroke orientation after suppressing printed grid rules.
  4. Pairwise Geometric Alignment & Ink-Corroborated Verification (`compare_image_regions`):
     - Best cardinal rotation + RANSAC homography alignment (handles perspective tilt,
       camera re-photographs, resizing, cropping, and shadows).
     - Printed-line suppression prior to computing ink-only Dice overlap, active-ink ORB
       keypoint consensus, and blank-filtered 4x4 patch correspondence (`matchedRegions`).
     - Template-only coincidence guard: high printed-grid overlap with diverging interior
       ink does not inflate visual reuse scores.
"""
from __future__ import annotations

import hashlib
import io
import os
import time
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np

from ..preprocessing.preprocessor import ImagePreprocessor

try:
    from PIL import Image, ImageOps
except Exception:  # pragma: no cover
    Image = None
    ImageOps = None

SequenceLike = Any


def _decode_with_exif(
    image_bytes: Optional[bytes] = None,
    image_path: Optional[str] = None,
    min_dim: int = 40,
) -> np.ndarray:
    """Decode image applying EXIF orientation tag if present, without touching disk files."""
    if image_path is not None:
        if not os.path.exists(image_path) or not os.path.isfile(image_path):
            raise ValueError(f"Image file not found: {image_path}")
        with open(image_path, "rb") as f:
            image_bytes = f.read()

    if not image_bytes or len(image_bytes) < 64:
        raise ValueError("Image buffer is empty or truncated.")

    if Image is not None and ImageOps is not None:
        try:
            with Image.open(io.BytesIO(image_bytes)) as pil_img:
                pil_img = ImageOps.exif_transpose(pil_img)
                rgb = pil_img.convert("RGB")
                arr = np.array(rgb)
                bgr = cv2.cvtColor(arr, cv2.COLOR_RGB2BGR)
                h, w = bgr.shape[:2]
                if h >= min_dim and w >= min_dim:
                    return bgr
        except Exception:
            pass

    return ImagePreprocessor.load_and_validate(image_bytes=image_bytes, min_dim=min_dim)


def _bits_to_hex(bits: SequenceLike) -> str:
    bit_str = "".join("1" if b else "0" for b in bits)
    return "".join(f"{int(bit_str[i:i + 4], 2):x}" for i in range(0, len(bit_str), 4))


def _normalize_reflectance(gray: np.ndarray) -> np.ndarray:
    """
    Divide out smooth local paper illumination gradients (shadows, exposure shifts,
    uneven lighting) while preserving crisp foreground handwriting and printed ink.
    """
    h, w = gray.shape[:2]
    k = max(21, (min(h, w) // 10) | 1)
    bg = cv2.GaussianBlur(gray, (k, k), 0)
    bg = np.maximum(bg, 24).astype(np.float32)
    refl = (gray.astype(np.float32) / bg) * 235.0
    return np.clip(refl, 0, 255).astype(np.uint8)


def compute_ahash(gray: np.ndarray) -> str:
    small = cv2.resize(gray, (8, 8), interpolation=cv2.INTER_AREA)
    mean_val = float(np.mean(small))
    return _bits_to_hex((small >= mean_val).flatten())


def compute_dhash(gray: np.ndarray) -> str:
    small = cv2.resize(gray, (9, 8), interpolation=cv2.INTER_AREA)
    diff = small[:, 1:] > small[:, :-1]
    return _bits_to_hex(diff.flatten())


def compute_phash_dct(gray: np.ndarray) -> str:
    small = cv2.resize(gray, (32, 32), interpolation=cv2.INTER_AREA).astype(np.float32)
    dct = cv2.dct(small)
    low = dct[:8, :8]
    ac = low.flatten()[1:]
    med = float(np.median(ac))
    return _bits_to_hex((low > med).flatten())


def hamming_similarity(hex_a: str, hex_b: str) -> float:
    if not hex_a or not hex_b or len(hex_a) != len(hex_b):
        return 0.0
    total_bits = len(hex_a) * 4
    dist = 0
    for ca, cb in zip(hex_a, hex_b):
        xor = int(ca, 16) ^ int(cb, 16)
        dist += xor.bit_count()
    return max(0.0, min(1.0, 1.0 - dist / float(total_bits)))


def _cosine_similarity(vec_a: List[float], vec_b: List[float]) -> float:
    if not vec_a or not vec_b or len(vec_a) != len(vec_b):
        return 0.0
    a = np.asarray(vec_a, dtype=np.float32)
    b = np.asarray(vec_b, dtype=np.float32)
    na = float(np.linalg.norm(a))
    nb = float(np.linalg.norm(b))
    if na <= 1e-8 or nb <= 1e-8:
        return 0.0
    return float(max(0.0, min(1.0, float(np.dot(a, b) / (na * nb)))))


def _extract_crop_variants(gray: np.ndarray) -> Dict[str, str]:
    h, w = gray.shape[:2]
    windows = {
        "center84": (int(h * 0.08), int(h * 0.92), int(w * 0.08), int(w * 0.92)),
        "center76": (int(h * 0.12), int(h * 0.88), int(w * 0.12), int(w * 0.88)),
        "tl88": (0, int(h * 0.88), 0, int(w * 0.88)),
        "tr88": (0, int(h * 0.88), int(w * 0.12), w),
        "bl88": (int(h * 0.12), h, 0, int(w * 0.88)),
        "br88": (int(h * 0.12), h, int(w * 0.12), w),
    }
    hashes: Dict[str, str] = {}
    for key, (y1, y2, x1, x2) in windows.items():
        if y2 - y1 >= 16 and x2 - x1 >= 16:
            hashes[key] = compute_dhash(gray[y1:y2, x1:x2])
    return hashes


def _normalize_orientation_candidates(gray: np.ndarray) -> Tuple[np.ndarray, int]:
    """Normalize mild skew (<15 deg) and estimate 0/90 orientation heuristically."""
    h, w = gray.shape[:2]
    work = gray
    skew = ImagePreprocessor.detect_skew_angle(work)
    if abs(skew) >= 0.7:
        work = ImagePreprocessor.rotate_bound(work, skew)

    norm_w = 512
    scale = norm_w / float(max(1, work.shape[1]))
    small = cv2.resize(work, (norm_w, max(64, int(work.shape[0] * scale))), interpolation=cv2.INTER_AREA)
    binary_inv = cv2.adaptiveThreshold(
        small, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 21, 10
    )
    h_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (32, 1))
    v_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (1, 32))
    h_mask = cv2.morphologyEx(binary_inv, cv2.MORPH_OPEN, h_kernel)
    v_mask = cv2.morphologyEx(binary_inv, cv2.MORPH_OPEN, v_kernel)
    h_energy = int(np.count_nonzero(h_mask))
    v_energy = int(np.count_nonzero(v_mask))

    est_deg = 0
    if v_energy > h_energy * 2.2 and h > w * 1.15:
        est_deg = 90
    return work, est_deg


def _compute_spatial_vector(refl: np.ndarray) -> List[float]:
    """64-D normalized spatial intensity-deviation & gradient vector over 4x4 zones."""
    resized = cv2.resize(refl, (32, 32), interpolation=cv2.INTER_AREA).astype(np.float32)
    # Subtract global mean so uniform paper brightness does not dominate cosine similarity
    centered = np.abs(resized - float(np.mean(resized)))
    gx = np.abs(cv2.Sobel(resized, cv2.CV_32F, 1, 0, ksize=3))
    gy = np.abs(cv2.Sobel(resized, cv2.CV_32F, 0, 1, ksize=3))

    vec: List[float] = []
    for r in range(4):
        for c in range(4):
            patch = centered[r * 8:(r + 1) * 8, c * 8:(c + 1) * 8]
            px = gx[r * 8:(r + 1) * 8, c * 8:(c + 1) * 8]
            py = gy[r * 8:(r + 1) * 8, c * 8:(c + 1) * 8]
            dev_v = float(np.mean(patch)) / 128.0
            std_v = float(np.std(patch)) / 128.0
            gx_v = float(np.mean(px)) / 255.0
            gy_v = float(np.mean(py)) / 255.0
            vec.extend([min(1.0, dev_v), min(1.0, std_v), min(1.0, gx_v), min(1.0, gy_v)])

    arr = np.asarray(vec, dtype=np.float32)
    norm = float(np.linalg.norm(arr))
    if norm > 1e-8:
        arr = arr / norm
    return [round(float(x), 6) for x in arr]


def _extract_masks_512(gray_or_refl: np.ndarray) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    Return (resized_refl_512, printed_line_mask_512, ink_only_mask_512).
    Suppresses straight horizontal and vertical table borders before handwriting extraction.
    """
    refl = _normalize_reflectance(gray_or_refl)
    sz = 512
    resized = cv2.resize(refl, (sz, sz), interpolation=cv2.INTER_AREA)
    binary_inv = cv2.adaptiveThreshold(
        resized, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 21, 11
    )

    h_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (28, 1))
    v_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (1, 28))
    h_mask = cv2.morphologyEx(binary_inv, cv2.MORPH_OPEN, h_kernel)
    v_mask = cv2.morphologyEx(binary_inv, cv2.MORPH_OPEN, v_kernel)
    line_mask = cv2.bitwise_or(h_mask, v_mask)

    lines_dilated = cv2.dilate(line_mask, np.ones((5, 5), np.uint8), iterations=1)
    ink_only = cv2.subtract(binary_inv, lines_dilated)

    # Clear extreme 5% outer margins (scanner borders / page edges)
    margin = int(sz * 0.05)
    ink_only[:margin, :] = 0
    ink_only[sz - margin:, :] = 0
    ink_only[:, :margin] = 0
    ink_only[:, sz - margin:] = 0

    return resized, line_mask, ink_only


def _extract_layout_and_ink_vectors(gray: np.ndarray) -> Tuple[List[float], List[float], Dict[str, Any]]:
    """
    Separate geometric table layout (ruled borders) from fine-grained interior ink
    stroke orientation & density across an 8x4 interior grid (96-D descriptor).
    """
    resized, line_mask, ink_only = _extract_masks_512(gray)
    binary_inv = cv2.adaptiveThreshold(
        resized, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 21, 11
    )
    h_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (28, 1))
    v_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (1, 28))
    h_mask = cv2.morphologyEx(binary_inv, cv2.MORPH_OPEN, h_kernel)
    v_mask = cv2.morphologyEx(binary_inv, cv2.MORPH_OPEN, v_kernel)

    h_proj = np.mean(h_mask, axis=1) / 255.0
    v_proj = np.mean(v_mask, axis=0) / 255.0
    h_bins = [float(np.mean(h_proj[i * 32:(i + 1) * 32])) for i in range(16)]
    v_bins = [float(np.mean(v_proj[i * 32:(i + 1) * 32])) for i in range(16)]
    layout_arr = np.asarray(h_bins + v_bins, dtype=np.float32)
    l_norm = float(np.linalg.norm(layout_arr))
    if l_norm > 1e-8:
        layout_arr = layout_arr / l_norm

    h_rule_rows = int(np.sum(h_proj > 0.22))
    v_rule_cols = int(np.sum(v_proj > 0.22))

    margin = int(512 * 0.05)
    interior_ink = ink_only[margin:512 - margin, margin:512 - margin]
    interior_gray = resized[margin:512 - margin, margin:512 - margin]

    gx = cv2.Sobel(interior_gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(interior_gray, cv2.CV_32F, 0, 1, ksize=3)

    ih, iw = interior_ink.shape[:2]
    ink_vec: List[float] = []
    # 8 rows x 4 cols = 32 cells * 3 features = 96-D fine interior handwriting descriptor
    for r in range(8):
        for c in range(4):
            ry1, ry2 = (r * ih) // 8, ((r + 1) * ih) // 8
            cx1, cx2 = (c * iw) // 4, ((c + 1) * iw) // 4
            blk_ink = interior_ink[ry1:ry2, cx1:cx2]
            blk_gx = np.abs(gx[ry1:ry2, cx1:cx2])
            blk_gy = np.abs(gy[ry1:ry2, cx1:cx2])

            mask = blk_ink > 0
            density = float(np.mean(mask))
            if np.any(mask):
                gx_m = float(np.mean(blk_gx[mask])) / 255.0
                gy_m = float(np.mean(blk_gy[mask])) / 255.0
            else:
                gx_m, gy_m = 0.0, 0.0
            ink_vec.extend([density, min(1.0, gx_m * density * 4.0), min(1.0, gy_m * density * 4.0)])

    ink_arr = np.asarray(ink_vec, dtype=np.float32)
    i_norm = float(np.linalg.norm(ink_arr))
    if i_norm > 1e-8:
        ink_arr = ink_arr / i_norm

    ink_coverage = float(np.mean(interior_ink > 0))
    line_coverage = float(np.mean(line_mask > 0))
    layout_meta = {
        "horizontalRuleStrength": round(float(np.mean(h_mask > 0)), 4),
        "verticalRuleStrength": round(float(np.mean(v_mask > 0)), 4),
        "horizontalRuleRows": h_rule_rows,
        "verticalRuleCols": v_rule_cols,
        "hasGridTable": bool(h_rule_rows >= 3 and v_rule_cols >= 2),
        "interiorInkCoverage": round(ink_coverage, 4),
        "printedLineCoverage": round(line_coverage, 4),
    }

    return (
        [round(float(x), 6) for x in layout_arr],
        [round(float(x), 6) for x in ink_arr],
        layout_meta,
    )


def compute_image_fingerprint(
    image_bytes: Optional[bytes] = None,
    image_path: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Compute a full Phase 8.1 fingerprint dictionary for an uploaded laboratory record image.
    Original files remain untouched.
    """
    t_start = time.perf_counter()
    if image_path is not None:
        if not os.path.exists(image_path) or not os.path.isfile(image_path):
            raise ValueError(f"Image file not found: {image_path}")
        with open(image_path, "rb") as f:
            image_bytes = f.read()

    if not image_bytes or len(image_bytes) < 64:
        raise ValueError("Image buffer is empty or truncated.")

    exact_sha256 = hashlib.sha256(image_bytes).hexdigest()
    bgr = _decode_with_exif(image_bytes=image_bytes, min_dim=48)
    h, w = bgr.shape[:2]
    gray_raw = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)

    gray, est_orientation = _normalize_orientation_candidates(gray_raw)
    refl = _normalize_reflectance(gray)

    ahash = compute_ahash(refl)
    dhash = compute_dhash(refl)
    phash = compute_phash_dct(refl)
    crop_hashes = _extract_crop_variants(refl)

    rotated_hashes: Dict[str, Dict[str, str]] = {}
    for deg in (0, 90, 180, 270):
        rot_g = refl if deg == 0 else ImagePreprocessor.rotate_cardinal(refl, deg)
        rotated_hashes[str(deg)] = {
            "dHash": compute_dhash(rot_g),
            "pHash": compute_phash_dct(rot_g),
        }

    spatial_vec = _compute_spatial_vector(refl)
    layout_vec, handwriting_vec, layout_meta = _extract_layout_and_ink_vectors(gray)
    elapsed_ms = round((time.perf_counter() - t_start) * 1000.0, 2)

    return {
        "provider": "opencv-phash-v2",
        "exactSha256": exact_sha256,
        "width": int(w),
        "height": int(h),
        "orientationDeg": int(est_orientation),
        "aHash": ahash,
        "dHash": dhash,
        "pHash": phash,
        "centerCropHash": crop_hashes.get("center84", dhash),
        "cropHashes": crop_hashes,
        "rotatedHashes": rotated_hashes,
        "spatialVector": spatial_vec,
        "layoutSignature": layout_vec,
        "handwritingVector": handwriting_vec,
        "layoutMeta": layout_meta,
        "processingMs": elapsed_ms,
    }


def _try_perspective_align(refl1_512: np.ndarray, refl2_512: np.ndarray) -> Tuple[np.ndarray, bool, int]:
    """
    Attempt RANSAC homography alignment of refl2_512 onto refl1_512 using ORB keypoints.
    Rejects degenerate or implausibly warped homographies cleanly.
    """
    sz = refl1_512.shape[0]
    try:
        orb = cv2.ORB_create(nfeatures=900)
        kp1, des1 = orb.detectAndCompute(refl1_512, None)
        kp2, des2 = orb.detectAndCompute(refl2_512, None)
        if des1 is None or des2 is None or len(kp1) < 16 or len(kp2) < 16:
            return refl2_512, False, 0

        bf = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=False)
        knn = bf.knnMatch(des2, des1, k=2)
        good = []
        for pair in knn:
            if len(pair) == 2 and pair[0].distance < 0.78 * pair[1].distance:
                good.append(pair[0])

        if len(good) < 12:
            return refl2_512, False, len(good)

        src_pts = np.float32([kp2[m.queryIdx].pt for m in good]).reshape(-1, 1, 2)
        dst_pts = np.float32([kp1[m.trainIdx].pt for m in good]).reshape(-1, 1, 2)
        H, mask = cv2.findHomography(src_pts, dst_pts, cv2.RANSAC, 6.0)
        if H is None or mask is None:
            return refl2_512, False, 0

        inliers = int(np.sum(mask))
        if inliers < 10:
            return refl2_512, False, inliers

        # Sanity-check transformed page quad: convex & area ratio in [0.35, 2.8]
        corners = np.float32([[0, 0], [sz - 1, 0], [sz - 1, sz - 1], [0, sz - 1]]).reshape(-1, 1, 2)
        warped_corners = cv2.perspectiveTransform(corners, H).reshape(-1, 2)
        area = float(cv2.contourArea(warped_corners))
        total_area = float(sz * sz)
        if not cv2.isContourConvex(warped_corners.astype(np.float32)):
            return refl2_512, False, inliers
        if area < total_area * 0.35 or area > total_area * 2.8:
            return refl2_512, False, inliers

        warped = cv2.warpPerspective(refl2_512, H, (sz, sz), borderMode=cv2.BORDER_REPLICATE)
        return warped, True, inliers
    except Exception:
        return refl2_512, False, 0


def _tolerant_mask_dice(mask_a: np.ndarray, mask_b: np.ndarray, dilate_px: int = 3) -> float:
    """Symmetric dilated Dice overlap between two binary ink or printed-line masks."""
    a_on = mask_a > 0
    b_on = mask_b > 0
    na = int(np.count_nonzero(a_on))
    nb = int(np.count_nonzero(b_on))
    if na == 0 or nb == 0:
        return 0.0
    k = np.ones((dilate_px, dilate_px), np.uint8)
    a_dil = cv2.dilate(mask_a, k, iterations=1) > 0
    b_dil = cv2.dilate(mask_b, k, iterations=1) > 0
    hit_ab = int(np.count_nonzero(a_on & b_dil))
    hit_ba = int(np.count_nonzero(b_on & a_dil))
    return float(max(0.0, min(1.0, (hit_ab + hit_ba) / float(na + nb))))


def _ink_masked_orb(refl1: np.ndarray, refl2: np.ndarray, ink1: np.ndarray, ink2: np.ndarray) -> Tuple[float, int]:
    """ORB keypoint correspondence strictly on interior non-table ink pixels."""
    try:
        m1 = cv2.dilate(ink1, np.ones((7, 7), np.uint8), iterations=1)
        m2 = cv2.dilate(ink2, np.ones((7, 7), np.uint8), iterations=1)
        if int(np.count_nonzero(m1)) < 40 or int(np.count_nonzero(m2)) < 40:
            return 0.0, 0
        orb = cv2.ORB_create(nfeatures=600)
        kp1, des1 = orb.detectAndCompute(refl1, m1)
        kp2, des2 = orb.detectAndCompute(refl2, m2)
        if des1 is None or des2 is None or len(kp1) < 10 or len(kp2) < 10:
            return 0.0, 0
        bf = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)
        matches = bf.match(des1, des2)
        good = [m for m in matches if m.distance <= 38]
        denom = float(max(24, min(len(kp1), len(kp2)) // 2))
        return min(1.0, len(good) / denom), len(good)
    except Exception:
        return 0.0, 0


def compare_image_regions(
    img1_path: Optional[str] = None,
    img2_path: Optional[str] = None,
    img1_bytes: Optional[bytes] = None,
    img2_bytes: Optional[bytes] = None,
) -> Dict[str, Any]:
    """
    Phase 8.1 Deep Pairwise OpenCV Comparison:
      - Illumination reflectance normalization (shadows/lighting invariance)
      - Cardinal rotation + RANSAC perspective homography alignment
      - Explicit separation of Printed Template borders vs. Interior Ink Overlap
      - Blank-region & single-region artifact filtering
    """
    t_start = time.perf_counter()
    bgr1 = _decode_with_exif(image_bytes=img1_bytes, image_path=img1_path, min_dim=48)
    bgr2 = _decode_with_exif(image_bytes=img2_bytes, image_path=img2_path, min_dim=48)

    g1_raw = cv2.cvtColor(bgr1, cv2.COLOR_BGR2GRAY)
    g2_raw = cv2.cvtColor(bgr2, cv2.COLOR_BGR2GRAY)
    g1_skew, _ = _normalize_orientation_candidates(g1_raw)
    refl1_full = _normalize_reflectance(g1_skew)

    # Best cardinal orientation alignment using reflectance perceptual + crop hashes
    d1 = compute_dhash(refl1_full)
    p1 = compute_phash_dct(refl1_full)
    crop1 = _extract_crop_variants(refl1_full)

    best_deg = 0
    best_pair_score = -1.0
    best_refl2_full = _normalize_reflectance(g2_raw)
    best_g2_full = g2_raw

    for deg in (0, 90, 180, 270):
        cand_raw = g2_raw if deg == 0 else ImagePreprocessor.rotate_cardinal(g2_raw, deg)
        cand_skew, _ = _normalize_orientation_candidates(cand_raw)
        cand_refl = _normalize_reflectance(cand_skew)
        d2 = compute_dhash(cand_refl)
        p2 = compute_phash_dct(cand_refl)
        crop2 = _extract_crop_variants(cand_refl)
        crop_best = 0.0
        for ch in crop1.values():
            crop_best = max(crop_best, hamming_similarity(ch, d2))
        for ch in crop2.values():
            crop_best = max(crop_best, hamming_similarity(d1, ch))
        sc = max(0.5 * hamming_similarity(d1, d2) + 0.5 * hamming_similarity(p1, p2), crop_best * 0.96)
        if sc > best_pair_score:
            best_pair_score = sc
            best_deg = deg
            best_refl2_full = cand_refl
            best_g2_full = cand_skew

    sz = 512
    c1_refl = cv2.resize(refl1_full, (sz, sz), interpolation=cv2.INTER_AREA)
    c2_refl = cv2.resize(best_refl2_full, (sz, sz), interpolation=cv2.INTER_AREA)

    # Try projective perspective alignment (handles re-photographs, camera tilt, and crops)
    c2_aligned, persp_ok, persp_inliers = _try_perspective_align(c1_refl, c2_refl)

    # Extract separated printed-grid and interior ink masks
    refl1_512, line1_512, ink1_512 = _extract_masks_512(c1_refl)
    refl2_src = c2_aligned if persp_ok else cv2.resize(best_g2_full, (sz, sz), interpolation=cv2.INTER_AREA)
    refl2_512, line2_512, ink2_512 = _extract_masks_512(refl2_src)

    def _proj32(lm: np.ndarray) -> List[float]:
        hp = np.mean(lm, axis=1) / 255.0
        vp = np.mean(lm, axis=0) / 255.0
        return [float(np.mean(hp[i * 32:(i + 1) * 32])) for i in range(16)] + [
            float(np.mean(vp[i * 32:(i + 1) * 32])) for i in range(16)
        ]

    printed_template_sim = max(
        _tolerant_mask_dice(line1_512, line2_512, dilate_px=7),
        _cosine_similarity(_proj32(line1_512), _proj32(line2_512)),
    )

    # Fine-scale interior ink Dice overlap (tolerant +-2px for rephotograph/resize softness)
    ink_overlap_sim = _tolerant_mask_dice(ink1_512, ink2_512, dilate_px=5)
    # Tight 3px ink Dice (highlights exact stroke alignment vs shifted different strokes)
    ink_tight_sim = _tolerant_mask_dice(ink1_512, ink2_512, dilate_px=3)

    # Refresh perceptual hashes after alignment for accurate aligned pHash/dHash
    aligned_phash_sim = 0.5 * hamming_similarity(compute_dhash(refl1_512), compute_dhash(refl2_512)) + \
                        0.5 * hamming_similarity(compute_phash_dct(refl1_512), compute_phash_dct(refl2_512))

    # Multi-scale interior template correlation guarded by non-blank ink variance
    crop_margin = int(sz * 0.14)
    sub2_base = refl2_512[crop_margin:sz - crop_margin, crop_margin:sz - crop_margin]
    sub1_base = refl1_512[crop_margin:sz - crop_margin, crop_margin:sz - crop_margin]
    max_cc = 0.0
    loc_21 = (0, 0)
    loc_12 = (0, 0)

    if float(np.std(sub1_base)) >= 12.0 and float(np.std(sub2_base)) >= 12.0:
        # Compare aligned interior directly AND multi-scale unaligned search
        for sc in (0.78, 0.86, 0.94, 1.0):
            th = max(32, int(sub2_base.shape[0] * sc))
            tw = max(32, int(sub2_base.shape[1] * sc))
            if th < sz and tw < sz:
                s2 = cv2.resize(sub2_base, (tw, th), interpolation=cv2.INTER_AREA)
                res21 = cv2.matchTemplate(refl1_512, s2, cv2.TM_CCOEFF_NORMED)
                _, mv21, _, ml21 = cv2.minMaxLoc(res21)
                roi21 = refl1_512[ml21[1]:ml21[1] + th, ml21[0]:ml21[0] + tw]
                if mv21 > max_cc and float(np.std(roi21)) >= 12.0:
                    max_cc = float(mv21)
                    loc_21 = ml21

                s1 = cv2.resize(sub1_base, (tw, th), interpolation=cv2.INTER_AREA)
                res12 = cv2.matchTemplate(refl2_512, s1, cv2.TM_CCOEFF_NORMED)
                _, mv12, _, ml12 = cv2.minMaxLoc(res12)
                roi12 = refl2_512[ml12[1]:ml12[1] + th, ml12[0]:ml12[0] + tw]
                if mv12 > max_cc and float(np.std(roi12)) >= 12.0:
                    max_cc = float(mv12)
                    loc_12 = ml12

    sub_match_score = float(max(0.0, min(1.0, max_cc)))

    # 4x4 Blank-filtered AND Ink-Corroborated Patch Matching
    matched_regions: List[Dict[str, Any]] = []
    grid_ink_scores: List[float] = []
    cell = sz // 4
    pad_search = 56

    for r in range(4):
        for c in range(4):
            y1, y2 = r * cell, (r + 1) * cell
            x1, x2 = c * cell, (c + 1) * cell
            patch_refl = refl1_512[y1:y2, x1:x2]
            patch_ink = ink1_512[y1:y2, x1:x2]

            # Filter blank / border-only cells without real interior handwritten/printed ink
            if float(np.std(patch_refl)) < 12.0 or float(np.mean(patch_ink > 0)) < 0.010:
                continue

            # When perspective homography aligned, also test exact collocated cell directly first
            collocated_ink_dice = _tolerant_mask_dice(patch_ink, ink2_512[y1:y2, x1:x2], dilate_px=5)

            sy1 = max(0, y1 - pad_search)
            sy2 = min(sz, y2 + pad_search)
            sx1 = max(0, x1 - pad_search)
            sx2 = min(sz, x2 + pad_search)
            win_refl = refl2_512[sy1:sy2, sx1:sx2]
            win_ink = ink2_512[sy1:sy2, sx1:sx2]
            if float(np.std(win_refl)) < 12.0:
                continue

            best_cell_ncc = 0.0
            best_cell_dice = collocated_ink_dice
            best_loc = (x1 - sx1, y1 - sy1)
            best_sz = cell

            for psc in ((1.0,) if persp_ok else (1.0, 0.88, 0.78)):
                psz = max(24, int(cell * psc))
                if win_refl.shape[0] >= psz and win_refl.shape[1] >= psz:
                    p_ref = patch_refl if psc == 1.0 else cv2.resize(patch_refl, (psz, psz), interpolation=cv2.INTER_AREA)
                    p_ik = patch_ink if psc == 1.0 else cv2.resize(patch_ink, (psz, psz), interpolation=cv2.INTER_NEAREST)
                    res = cv2.matchTemplate(win_refl, p_ref, cv2.TM_CCOEFF_NORMED)
                    _, mv, _, ml = cv2.minMaxLoc(res)
                    tgt_ref = win_refl[ml[1]:ml[1] + psz, ml[0]:ml[0] + psz]
                    tgt_ink = win_ink[ml[1]:ml[1] + psz, ml[0]:ml[0] + psz]
                    if float(np.std(tgt_ref)) >= 12.0 and float(np.mean(tgt_ink > 0)) >= 0.008:
                        local_dice = max(collocated_ink_dice, _tolerant_mask_dice(p_ik, tgt_ink, dilate_px=5))
                        if mv > best_cell_ncc:
                            best_cell_ncc = float(mv)
                            best_cell_dice = max(best_cell_dice, local_dice)
                            best_loc = ml
                            best_sz = psz

            # Region counts ONLY if both reflectance AND line-suppressed ink strokes agree
            corroborated_sim = 0.45 * max(0.0, min(1.0, best_cell_ncc)) + 0.55 * best_cell_dice
            grid_ink_scores.append(corroborated_sim)
            if best_cell_ncc >= 0.62 and best_cell_dice >= 0.44:
                mx1 = sx1 + best_loc[0]
                my1 = sy1 + best_loc[1]
                matched_regions.append({
                    "label": f"Ink R{r + 1}C{c + 1}",
                    "similarity": round(corroborated_sim, 3),
                    "inkDice": round(best_cell_dice, 3),
                    "boxCurrent": [round(x1 / sz, 3), round(y1 / sz, 3), round(x2 / sz, 3), round(y2 / sz, 3)],
                    "boxMatched": [
                        round(mx1 / sz, 3),
                        round(my1 / sz, 3),
                        round(min(sz, mx1 + best_sz) / sz, 3),
                        round(min(sz, my1 + best_sz) / sz, 3),
                    ],
                })

    # Ink-only ORB consensus (excludes printed border corners)
    ink_orb_score, ink_orb_good = _ink_masked_orb(refl1_512, refl2_512, ink1_512, ink2_512)

    mean_ink_patch_sim = float(np.mean(grid_ink_scores)) if grid_ink_scores else 0.0

    # Combined Visual Reuse Score weighted heavily toward aligned interior ink corroboration
    # rather than raw border/paper pHash alone:
    ink_composite = max(
        ink_overlap_sim,
        0.5 * ink_tight_sim + 0.5 * ink_orb_score,
        mean_ink_patch_sim,
    )

    if best_pair_score >= 0.99 and ink_overlap_sim >= 0.72:
        combined_visual = max(best_pair_score, ink_composite)
    elif len(matched_regions) >= 3 and ink_overlap_sim >= 0.48:
        combined_visual = max(aligned_phash_sim * 0.95, ink_composite * 1.05, sub_match_score * 0.94, ink_orb_score)
    elif ink_overlap_sim >= 0.48 and (persp_inliers >= 12 or ink_orb_good >= 10):
        combined_visual = max(aligned_phash_sim, ink_composite, sub_match_score * 0.92)
    else:
        # Printed-border / blank-table guard: clamp raw grayscale score when interior ink diverges
        combined_visual = min(0.70, max(ink_overlap_sim, mean_ink_patch_sim, ink_orb_score))

    combined_visual = float(max(0.0, min(1.0, combined_visual)))
    elapsed_ms = round((time.perf_counter() - t_start) * 1000.0, 2)

    return {
        "bestRotationDeg": int(best_deg),
        "perspectiveAligned": bool(persp_ok),
        "perspectiveInliers": int(persp_inliers),
        "perceptualHashSimilarity": round(max(best_pair_score, aligned_phash_sim), 4),
        "printedTemplateSimilarity": round(printed_template_sim, 4),
        "inkOverlapSimilarity": round(ink_overlap_sim, 4),
        "inkTightSimilarity": round(ink_tight_sim, 4),
        "inkOrbMatchScore": round(float(ink_orb_score), 4),
        "inkOrbGoodMatches": int(ink_orb_good),
        "cropTemplateSimilarity": round(sub_match_score, 4),
        "meanLocalPatchSimilarity": round(mean_ink_patch_sim, 4),
        "orbMatchScore": round(float(ink_orb_score), 4),
        "orbGoodMatches": int(ink_orb_good),
        "combinedRegionSimilarity": round(combined_visual, 4),
        "matchedRegions": matched_regions[:12],
        "cropMatchOffset": {
            "21": [round(loc_21[0] / sz, 3), round(loc_21[1] / sz, 3)],
            "12": [round(loc_12[0] / sz, 3), round(loc_12[1] / sz, 3)],
        },
        "processingMs": elapsed_ms,
    }
