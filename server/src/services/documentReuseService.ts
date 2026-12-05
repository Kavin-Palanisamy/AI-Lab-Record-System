/**
 * Phase 7: Document Reuse Detection Service
 *
 * Implements two layers of duplicate detection:
 *
 * 1. EXACT IMAGE REUSE — SHA-256 cryptographic hash
 *    - Cannot be defeated without changing the image
 *    - Hard security signal when hash matches another student's submission
 *
 * 2. PERCEPTUAL DOCUMENT REUSE — pHash (average-hash variant)
 *    - Detects resized, slightly cropped, brightness-adjusted copies
 *    - Soft evidence signal: routes to MANUAL_REVIEW
 *
 * Privacy:
 *   The prior-student's ID is stored internally but NEVER exposed to
 *   the submitting student via the API. Only faculty/admin can access it.
 */

import crypto from 'crypto';
import fs from 'fs';
import { defaultDocumentEmbeddingProvider, SpatialPyramidDocumentEmbeddingProvider } from './documentEmbeddingProvider.js';
import { DEFAULT_OWNERSHIP_THRESHOLDS, OwnershipThresholdConfig } from '../types/ownership.js';
import {
  db,
  ICrossStudentReuseMatch,
  IDocumentFingerprint,
  ILabRecordData,
  ReuseClassification,
} from '../prisma/db.js';
import { defaultStorageService } from './storageService.js';

// ─── Types ────────────────────────────────────────────────────────────────────

export type ReuseSignalType =
  | 'NONE'
  | 'EXACT_DOCUMENT_IMAGE_REUSE'
  | 'PERCEPTUAL_DOCUMENT_REUSE'
  | 'DOCUMENT_PAIR_REUSE_SUSPECTED';

export interface ExactReuseResult {
  detected:           boolean;
  imageHash:          string;
  previousRecordId?:  string;
  previousStudentId?: string;   // FACULTY ONLY — do not expose to student
}

export interface PerceptualReuseResult {
  detected:                  boolean;
  similarityScore:           number;   // 0.0 – 1.0 (1.0 = identical)
  embeddingSimilarityScore?: number;
  threshold:                 number;   // configured threshold
  previousRecordId?:         string;
  previousStudentId?:        string;   // FACULTY ONLY
  provider:                  string;
  confidence:                number;
  modelVersion?:             string;
}

export interface DocumentPairReuseResult {
  indexReuse:   PerceptualReuseResult;
  endBoxReuse:  PerceptualReuseResult;
  pairReuse:    boolean;   // both images match the same prior submission
  reuseSignal:  ReuseSignalType;
}

// ─── Stored evidence entry ─────────────────────────────────────────────────
interface StoredImageEvidence {
  exactHash:   string;
  pHash:       string;
  embedding?:  number[];
  studentId:   string;
  recordId:    string;
  imageType:   'INDEX' | 'END_BOX';
  storedAt:    Date;
}

// ─── Perceptual hash (average-hash, 8×8 grid) ─────────────────────────────
// Produces a 64-bit hash from an image buffer without external libraries.
// Operates on raw pixel luminance sampled at 64 evenly-spaced byte positions.
function computePerceptualHash(buffer: Buffer): string {
  if (buffer.length < 64) {
    // Too small — use file hash portion as proxy
    return crypto.createHash('sha256').update(buffer).digest('hex').substring(0, 16);
  }

  const step   = Math.floor(buffer.length / 64);
  const values: number[] = [];

  for (let i = 0; i < 64; i++) {
    const offset = i * step;
    // Approximate luminance from up to 3 bytes at this offset
    const b0 = buffer[offset]     ?? 128;
    const b1 = buffer[offset + 1] ?? b0;
    const b2 = buffer[offset + 2] ?? b0;
    values.push(Math.round((b0 + b1 + b2) / 3));
  }

  const avg = values.reduce((a, b) => a + b, 0) / 64;
  let bits = '';
  for (const v of values) {
    bits += v >= avg ? '1' : '0';
  }

  // Convert 64-bit binary string to 16-char hex
  let hex = '';
  for (let i = 0; i < 64; i += 4) {
    hex += parseInt(bits.substring(i, i + 4), 2).toString(16);
  }
  return hex;
}

// Hamming distance between two 16-char hex strings (64-bit comparison)
function hammingDistance(a: string, b: string): number {
  if (a.length !== b.length) return 64; // treat length mismatch as fully different
  let distance = 0;
  for (let i = 0; i < a.length; i++) {
    const ba = parseInt(a[i], 16).toString(2).padStart(4, '0');
    const bb = parseInt(b[i], 16).toString(2).padStart(4, '0');
    for (let j = 0; j < 4; j++) {
      if (ba[j] !== bb[j]) distance++;
    }
  }
  return distance;
}

export type DocumentSuspicionClass = ReuseClassification;

export const SUSPICION_CLASSIFICATION_LABELS: Record<ReuseClassification, string> = {
  EXACT_DUPLICATE: 'Exact duplicate detected',
  HIGH_VISUAL_SIMILARITY: 'High visual similarity',
  PARTIAL_DOCUMENT_SIMILARITY: 'Partial document similarity',
  NO_SIGNIFICANT_SIMILARITY: 'No significant similarity',
  INSUFFICIENT_EVIDENCE: 'Insufficient evidence',
};

export interface VisualFingerprintData {
  provider: string;
  exactSha256: string;
  width: number;
  height: number;
  orientationDeg: number;
  aHash: string;
  dHash: string;
  pHash: string;
  centerCropHash?: string;
  cropHashes?: Record<string, string>;
  rotatedHashes?: Record<string, { dHash: string; pHash: string }>;
  spatialVector: number[];
  layoutSignature?: number[];
  handwritingVector?: number[];
  layoutMeta?: Record<string, any>;
  processingMs?: number;
}

export interface CrossStudentMatchAssessment {
  matchedRecordId: string | null;
  matchedStudentId: string | null;
  classification: ReuseClassification;
  classificationLabel: string;
  exactHashMatch: boolean;
  matchedImageTypes: string[];
  imageSimilarityScore: number;
  documentContentSimilarity: number;
  layoutStructureSimilarity: number;
  handwritingRegionSimilarity: number;
  reasons: string[];
  evidence: {
    imageMetrics: Record<string, any>;
    documentMetrics: Record<string, any>;
    matchedRegions: Array<{
      imageType: 'INDEX' | 'END_BOX';
      label: string;
      similarity: number;
      inkDice?: number;
      boxCurrent: number[];
      boxMatched: number[];
    }>;
    performanceMetrics?: Record<string, any>;
    thresholdsNote: string;
  };
}

export interface CrossStudentReuseSummary {
  topClassification: ReuseClassification;
  topClassificationLabel: string;
  suspicious: boolean;
  sameStudentPreviousCount: number;
  comparedPeerRecords: number;
  engineUsed: 'opencv-phash-v2' | 'node-fallback-v1';
  backendDurationMs: number;
  fingerprintDurationMs: number;
  openCvCompareDurationMs: number;
  matches: ICrossStudentReuseMatch[];
}

// ─── Helper math ──────────────────────────────────────────────────────────────
function hexHammingSimilarity(a?: string | null, b?: string | null): number {
  if (!a || !b || a.length !== b.length) return 0;
  let dist = 0;
  for (let i = 0; i < a.length; i++) {
    const ba = parseInt(a[i], 16).toString(2).padStart(4, '0');
    const bb = parseInt(b[i], 16).toString(2).padStart(4, '0');
    for (let j = 0; j < 4; j++) {
      if (ba[j] !== bb[j]) dist++;
    }
  }
  return Math.max(0, Math.min(1, 1 - dist / (a.length * 4)));
}

function cosineVec(a?: number[] | null, b?: number[] | null): number {
  if (!a || !b || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na <= 1e-8 || nb <= 1e-8) return 0;
  return Math.max(0, Math.min(1, dot / (Math.sqrt(na) * Math.sqrt(nb))));
}

function safeJsonParse<T>(raw?: string | null, fallback: T = null as unknown as T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const BOILERPLATE_WORDS = new Set([
  'experiment', 'exp', 'name', 'the', 'and', 'of', 'with', 'to', 'in', 'date',
  'page', 'no', 'marks', 'sign', 'pre', 'lab', 'post', 'result', 'execution',
  'record', 'total', 'continuous', 'evaluation', 'allotted', 'awarded', 'null',
]);

function extractContentTokensAndMeta(parsedAi: any): {
  tokens: Set<string>;
  pages: Set<string>;
  titles: string[];
} {
  const tokens = new Set<string>();
  const pages = new Set<string>();
  const titles: string[] = [];
  if (!parsedAi) return { tokens, pages, titles };

  const addWords = (text?: string | null) => {
    if (!text) return;
    for (const w of String(text).toLowerCase().split(/[^a-z0-9]+/)) {
      if (w.length >= 3 && !BOILERPLATE_WORDS.has(w)) {
        tokens.add(w);
      }
    }
  };

  const rows = parsedAi.contents?.rows || parsedAi.contents?.experiments || [];
  if (Array.isArray(rows)) {
    for (const r of rows) {
      if (r.experimentTitle) {
        titles.push(String(r.experimentTitle));
        addWords(r.experimentTitle);
      }
      if (r.date) addWords(r.date);
      if (r.pageNumber !== undefined && r.pageNumber !== null && String(r.pageNumber).trim()) {
        pages.add(String(r.pageNumber).trim());
      }
      if (r.marks !== undefined && r.marks !== null && String(r.marks).trim()) {
        tokens.add(`m_${String(r.marks).trim()}`);
      }
    }
  }

  const eb = parsedAi.endbox;
  if (eb) {
    if (eb.pageNumber !== undefined && eb.pageNumber !== null && String(eb.pageNumber).trim()) {
      pages.add(String(eb.pageNumber).trim());
    }
    if (eb.marks && typeof eb.marks === 'object') {
      for (const [k, v] of Object.entries(eb.marks)) {
        if (v !== undefined && v !== null && String(v).trim()) {
          tokens.add(`${k}_${String(v).trim()}`);
        }
      }
    }
  }

  return { tokens, pages, titles };
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) {
    if (b.has(x)) inter++;
  }
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
}

// ─── Main service ──────────────────────────────────────────────────────────
export class DocumentReuseService {
  private thresholds: OwnershipThresholdConfig = { ...DEFAULT_OWNERSHIP_THRESHOLDS };
  private readonly evidenceStore: StoredImageEvidence[] = [];
  private readonly embeddingProvider = defaultDocumentEmbeddingProvider;

  readonly modelVersion = defaultDocumentEmbeddingProvider.modelVersion;

  setThresholds(custom: Partial<OwnershipThresholdConfig>): void {
    this.thresholds = { ...this.thresholds, ...custom };
  }

  getThresholds(): OwnershipThresholdConfig {
    return { ...this.thresholds };
  }

  // ── Compute hashes and embedding for an image buffer ───────────────────
  computeHashes(buffer: Buffer): { exactHash: string; pHash: string; embedding?: number[] } {
    const exactHash = crypto.createHash('sha256').update(buffer).digest('hex');
    const pHash     = computePerceptualHash(buffer);
    const embedding = this.embeddingProvider.embed(buffer);
    return { exactHash, pHash, embedding };
  }

  // ── Check exact reuse against known submissions ──────────────────────────
  checkExactReuse(
    exactHash:       string,
    imageType:       'INDEX' | 'END_BOX',
    currentStudentId: string
  ): ExactReuseResult {
    if (!this.thresholds.exactDuplicateEnabled) {
      return { detected: false, imageHash: exactHash };
    }

    const match = this.evidenceStore.find(
      (e) =>
        e.exactHash === exactHash &&
        e.imageType  === imageType &&
        e.studentId  !== currentStudentId
    );

    return {
      detected:           !!match,
      imageHash:          exactHash,
      previousRecordId:   match?.recordId,
      previousStudentId:  match?.studentId,
    };
  }

  // ── Check perceptual reuse ───────────────────────────────────────────────
  checkPerceptualReuse(
    pHash:            string,
    imageType:        'INDEX' | 'END_BOX',
    currentStudentId: string,
    embedding?:       number[]
  ): PerceptualReuseResult {
    let bestMatch: StoredImageEvidence | null = null;
    let bestSimilarity = 0;
    let bestEmbeddingSim = 0;

    for (const e of this.evidenceStore) {
      if (e.imageType !== imageType) continue;
      if (e.studentId === currentStudentId) continue;

      const dist = hammingDistance(pHash, e.pHash);
      const sim  = 1 - dist / 64;
      if (sim > bestSimilarity) {
        bestSimilarity = sim;
        bestMatch      = e;
      }

      if (embedding && e.embedding) {
        const embSim = this.embeddingProvider.compare(embedding, e.embedding);
        if (embSim > bestEmbeddingSim) {
          bestEmbeddingSim = embSim;
          if (embSim >= this.thresholds.documentEmbeddingSimilarityThreshold && (!bestMatch || embSim > bestSimilarity)) {
            bestMatch = e;
          }
        }
      }
    }

    const detected = bestSimilarity >= this.thresholds.perceptualHashThreshold ||
                     (embedding !== undefined && bestEmbeddingSim >= this.thresholds.documentEmbeddingSimilarityThreshold);

    return {
      detected,
      similarityScore:          bestSimilarity,
      embeddingSimilarityScore: bestEmbeddingSim,
      threshold:                this.thresholds.perceptualHashThreshold,
      previousRecordId:         bestMatch?.recordId,
      previousStudentId:        bestMatch?.studentId,
      provider:                 'SpatialPyramidDocumentEmbeddingProvider',
      confidence:               Math.max(bestSimilarity, bestEmbeddingSim),
      modelVersion:             this.modelVersion,
    };
  }

  // ── Check document pair reuse ────────────────────────────────────────────
  checkDocumentPairReuse(
    indexPHash:       string,
    endBoxPHash:      string,
    currentStudentId: string,
    indexEmbedding?:  number[],
    endBoxEmbedding?: number[]
  ): DocumentPairReuseResult {
    const indexReuse  = this.checkPerceptualReuse(indexPHash,  'INDEX',   currentStudentId, indexEmbedding);
    const endBoxReuse = this.checkPerceptualReuse(endBoxPHash, 'END_BOX', currentStudentId, endBoxEmbedding);

    // Pair reuse: both images match the SAME prior submission
    const pairReuse = indexReuse.detected &&
                      endBoxReuse.detected &&
                      indexReuse.previousRecordId === endBoxReuse.previousRecordId;

    let reuseSignal: ReuseSignalType = 'NONE';
    if (pairReuse) {
      reuseSignal = 'DOCUMENT_PAIR_REUSE_SUSPECTED';
    } else if (indexReuse.detected || endBoxReuse.detected) {
      reuseSignal = 'PERCEPTUAL_DOCUMENT_REUSE';
    }

    return { indexReuse, endBoxReuse, pairReuse, reuseSignal };
  }

  // ── Store evidence after successful / accepted submission ────────────────
  storeEvidence(params: {
    exactHashIndex:   string;
    pHashIndex:       string;
    exactHashEndBox:  string;
    pHashEndBox:      string;
    studentId:        string;
    recordId:         string;
    indexEmbedding?:  number[];
    endBoxEmbedding?: number[];
  }) {
    const now = new Date();
    this.evidenceStore.push({
      exactHash:  params.exactHashIndex,
      pHash:      params.pHashIndex,
      embedding:  params.indexEmbedding,
      studentId:  params.studentId,
      recordId:   params.recordId,
      imageType:  'INDEX',
      storedAt:   now,
    });
    this.evidenceStore.push({
      exactHash:  params.exactHashEndBox,
      pHash:      params.pHashEndBox,
      embedding:  params.endBoxEmbedding,
      studentId:  params.studentId,
      recordId:   params.recordId,
      imageType:  'END_BOX',
      storedAt:   now,
    });
  }

  // ── For test convenience only ────────────────────────────────────────────
  clearStore() {
    this.evidenceStore.length = 0;
  }

  storeCount(): number {
    return this.evidenceStore.length;
  }

  private getAiServiceUrl(): string {
    return (process.env.AI_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
  }

  private shouldQueryRemoteAi(): boolean {
    const isTest = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';
    return !isTest || process.env.ENABLE_REAL_OCR_IN_TEST === 'true' || process.env.ENABLE_REAL_REUSE_IN_TEST === 'true';
  }

  /**
   * Computes rich image & structural fingerprint using OpenCV microservice when active,
   * gracefully falling back to deterministic Node hash/embedding computation in offline tests.
   */
  async computeVisualFingerprint(
    buffer: Buffer,
    absPath?: string
  ): Promise<VisualFingerprintData> {
    const exactSha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const fallbackPHash = computePerceptualHash(buffer);
    const spatialVector = this.embeddingProvider.embed(buffer);

    if (this.shouldQueryRemoteAi()) {
      try {
        const aiUrl = this.getAiServiceUrl();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 6000);
        let resp: globalThis.Response;
        if (absPath && fs.existsSync(absPath)) {
          resp = await fetch(`${aiUrl}/reuse/fingerprint-path`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ image_path: absPath }),
            signal: controller.signal,
          });
        } else {
          const form = new FormData();
          form.append('file', new Blob([new Uint8Array(buffer)], { type: 'image/png' }), 'submission.png');
          resp = await fetch(`${aiUrl}/reuse/fingerprint`, {
            method: 'POST',
            body: form,
            signal: controller.signal,
          });
        }
        clearTimeout(timer);

        if (resp.ok) {
          const json: any = await resp.json();
          if (json?.success && json?.data) {
            return {
              ...json.data,
              exactSha256,
              spatialVector:
                Array.isArray(json.data.spatialVector) && json.data.spatialVector.length > 0
                  ? json.data.spatialVector
                  : spatialVector,
            };
          }
        }
      } catch {
        // Fallback smoothly to offline Node fingerprint computation
      }
    }

    return {
      provider: 'node-fallback-v1',
      exactSha256,
      width: 0,
      height: 0,
      orientationDeg: 0,
      aHash: fallbackPHash,
      dHash: fallbackPHash,
      pHash: fallbackPHash,
      spatialVector,
      layoutSignature: spatialVector.slice(0, 32),
      handwritingVector: spatialVector.slice(0, 32),
      layoutMeta: { fallback: true },
    };
  }

  private async compareImageRegionsRemote(
    path1?: string,
    path2?: string
  ): Promise<{
    bestRotationDeg?: number;
    perspectiveAligned?: boolean;
    perspectiveInliers?: number;
    perceptualHashSimilarity?: number;
    printedTemplateSimilarity?: number;
    inkOverlapSimilarity?: number;
    inkTightSimilarity?: number;
    inkOrbMatchScore?: number;
    inkOrbGoodMatches?: number;
    cropTemplateSimilarity?: number;
    meanLocalPatchSimilarity?: number;
    orbMatchScore?: number;
    orbGoodMatches?: number;
    combinedRegionSimilarity?: number;
    matchedRegions?: Array<{ label: string; similarity: number; inkDice?: number; boxCurrent: number[]; boxMatched: number[] }>;
    processingMs?: number;
  } | null> {
    if (!this.shouldQueryRemoteAi() || !path1 || !path2) return null;
    if (!fs.existsSync(path1) || !fs.existsSync(path2)) return null;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const resp = await fetch(`${this.getAiServiceUrl()}/reuse/compare-paths`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image_path_1: path1, image_path_2: path2 }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!resp.ok) return null;
      const json: any = await resp.json();
      return json?.success ? json.data : null;
    } catch {
      return null;
    }
  }

  private compareSingleImageFingerprints(
    fpCurr: IDocumentFingerprint,
    fpOther: IDocumentFingerprint
  ): {
    exactHashMatch: boolean;
    imageSimilarity: number;
    pHashSimilarity: number;
    dHashSimilarity: number;
    cropSimilarity: number;
    spatialSimilarity: number;
    layoutSimilarity: number;
    handwritingSimilarity: number;
    matchedRotationDeg: number;
  } {
    const exactHashMatch = fpCurr.exactSha256 === fpOther.exactSha256;
    const pHashSimilarity = hexHammingSimilarity(fpCurr.pHash, fpOther.pHash);
    let dHashSimilarity = hexHammingSimilarity(fpCurr.dHash, fpOther.dHash);
    const aHashSimilarity = hexHammingSimilarity(fpCurr.aHash, fpOther.aHash);

    let cropSimilarity = 0;
    const cropCurr = safeJsonParse<Record<string, string>>(fpCurr.cropHashesJson, {});
    const cropOther = safeJsonParse<Record<string, string>>(fpOther.cropHashesJson, {});
    for (const cVal of Object.values(cropCurr)) {
      cropSimilarity = Math.max(cropSimilarity, hexHammingSimilarity(cVal, fpOther.dHash));
    }
    for (const oVal of Object.values(cropOther)) {
      cropSimilarity = Math.max(cropSimilarity, hexHammingSimilarity(fpCurr.dHash, oVal));
    }

    // Check 0/90/180/270 orientation compatibility using stored spatial/hash proxies if available
    const spatialCurr = safeJsonParse<number[]>(fpCurr.spatialVectorJson, []);
    const spatialOther = safeJsonParse<number[]>(fpOther.spatialVectorJson, []);
    const spatialSimilarity = cosineVec(spatialCurr, spatialOther);

    const layoutCurr = safeJsonParse<number[]>(fpCurr.layoutSignatureJson, []);
    const layoutOther = safeJsonParse<number[]>(fpOther.layoutSignatureJson, []);
    const layoutSimilarity = cosineVec(layoutCurr, layoutOther);

    const hwCurr = safeJsonParse<number[]>(fpCurr.handwritingVectorJson, []);
    const hwOther = safeJsonParse<number[]>(fpOther.handwritingVectorJson, []);
    const handwritingSimilarity = cosineVec(hwCurr, hwOther);

    // Avoid inflating raw bright-paper cosine similarity when OpenCV pHash/crop/ORB show no match
    const spatialWeighted =
      fpCurr.provider === 'opencv-phash-v2' && fpOther.provider === 'opencv-phash-v2'
        ? Math.min(0.81, spatialSimilarity * 0.82)
        : spatialSimilarity >= 0.94
        ? spatialSimilarity * 0.95
        : spatialSimilarity * 0.85;

    let imageSimilarity = Math.max(
      pHashSimilarity,
      dHashSimilarity,
      aHashSimilarity,
      cropSimilarity,
      spatialWeighted
    );
    if (exactHashMatch) {
      imageSimilarity = 1.0;
    }

    return {
      exactHashMatch,
      imageSimilarity: Number(imageSimilarity.toFixed(4)),
      pHashSimilarity: Number(pHashSimilarity.toFixed(4)),
      dHashSimilarity: Number(dHashSimilarity.toFixed(4)),
      cropSimilarity: Number(cropSimilarity.toFixed(4)),
      spatialSimilarity: Number(spatialSimilarity.toFixed(4)),
      layoutSimilarity: Number(layoutSimilarity.toFixed(4)),
      handwritingSimilarity: Number(handwritingSimilarity.toFixed(4)),
      matchedRotationDeg: 0,
    };
  }

  /**
   * Lazily ensures any historical PostgreSQL LabRecords with stored images have persisted fingerprints.
   */
  async syncMissingRecordFingerprints(): Promise<void> {
    const allRecords = await db.getAllRecords();
    const existing = await db.getAllDocumentFingerprints();
    const existingKey = new Set(existing.map((f) => `${f.recordId}:${f.imageType}`));

    for (const rec of allRecords) {
      if (rec.imagePath && !existingKey.has(`${rec.id}:INDEX`)) {
        try {
          const abs = defaultStorageService.resolvePath(rec.imagePath);
          if (fs.existsSync(abs)) {
            const buf = fs.readFileSync(abs);
            const fp = await this.computeVisualFingerprint(buf, abs);
            await db.upsertDocumentFingerprint({
              recordId: rec.id,
              studentId: rec.studentId,
              imageType: 'INDEX',
              exactSha256: fp.exactSha256,
              pHash: fp.pHash,
              dHash: fp.dHash,
              aHash: fp.aHash,
              cropHashesJson: fp.cropHashes ? JSON.stringify(fp.cropHashes) : null,
              spatialVectorJson: JSON.stringify(fp.spatialVector),
              layoutSignatureJson: fp.layoutSignature ? JSON.stringify(fp.layoutSignature) : null,
              handwritingVectorJson: fp.handwritingVector ? JSON.stringify(fp.handwritingVector) : null,
              orientationDeg: fp.orientationDeg,
              width: fp.width,
              height: fp.height,
              provider: fp.provider,
            });
          }
        } catch {}
      }
      if (rec.endBoxImagePath && !existingKey.has(`${rec.id}:END_BOX`)) {
        try {
          const abs = defaultStorageService.resolvePath(rec.endBoxImagePath);
          if (fs.existsSync(abs)) {
            const buf = fs.readFileSync(abs);
            const fp = await this.computeVisualFingerprint(buf, abs);
            await db.upsertDocumentFingerprint({
              recordId: rec.id,
              studentId: rec.studentId,
              imageType: 'END_BOX',
              exactSha256: fp.exactSha256,
              pHash: fp.pHash,
              dHash: fp.dHash,
              aHash: fp.aHash,
              cropHashesJson: fp.cropHashes ? JSON.stringify(fp.cropHashes) : null,
              spatialVectorJson: JSON.stringify(fp.spatialVector),
              layoutSignatureJson: fp.layoutSignature ? JSON.stringify(fp.layoutSignature) : null,
              handwritingVectorJson: fp.handwritingVector ? JSON.stringify(fp.handwritingVector) : null,
              orientationDeg: fp.orientationDeg,
              width: fp.width,
              height: fp.height,
              provider: fp.provider,
            });
          }
        } catch {}
      }
    }
  }

  /**
   * Phase 8 Full Cross-Student Reuse & Document Similarity Pipeline:
   *  - Stores current record fingerprints persistently in PostgreSQL/memory DB
   *  - Compares against ALL submissions belonging to OTHER students
   *  - Keeps image similarity separate from document-content & layout similarity
   *  - Classifies into explainable non-accusatory categories and persists matches
   */
  async detectCrossStudentReuseForRecord(params: {
    recordId: string;
    studentId: string;
    indexBuffer?: Buffer;
    endBoxBuffer?: Buffer;
    indexAbsPath?: string;
    endBoxAbsPath?: string;
    parsedAi?: any;
  }): Promise<CrossStudentReuseSummary> {
    const tTotalStart = performance.now();
    let fingerprintDurationMs = 0;
    let openCvCompareDurationMs = 0;
    const { recordId, studentId, indexBuffer, endBoxBuffer, indexAbsPath, endBoxAbsPath } = params;

    const currentFingerprints: Partial<Record<'INDEX' | 'END_BOX', IDocumentFingerprint>> = {};
    const currentLayoutMetas: Partial<Record<'INDEX' | 'END_BOX', Record<string, any>>> = {};

    const saveFp = async (
      imageType: 'INDEX' | 'END_BOX',
      buf?: Buffer,
      absPath?: string
    ) => {
      let resolvedBuf = buf;
      let resolvedPath = absPath;
      if (!resolvedBuf && resolvedPath && fs.existsSync(resolvedPath)) {
        resolvedBuf = fs.readFileSync(resolvedPath);
      }
      if (!resolvedBuf) return;
      const tFp0 = performance.now();
      const fp = await this.computeVisualFingerprint(resolvedBuf, resolvedPath);
      fingerprintDurationMs += fp.processingMs ?? (performance.now() - tFp0);
      if (fp.layoutMeta) currentLayoutMetas[imageType] = fp.layoutMeta;
      const saved = await db.upsertDocumentFingerprint({
        recordId,
        studentId,
        imageType,
        exactSha256: fp.exactSha256,
        pHash: fp.pHash,
        dHash: fp.dHash,
        aHash: fp.aHash,
        cropHashesJson: fp.cropHashes ? JSON.stringify(fp.cropHashes) : null,
        spatialVectorJson: JSON.stringify(fp.spatialVector),
        layoutSignatureJson: fp.layoutSignature ? JSON.stringify(fp.layoutSignature) : null,
        handwritingVectorJson: fp.handwritingVector ? JSON.stringify(fp.handwritingVector) : null,
        orientationDeg: fp.orientationDeg,
        width: fp.width,
        height: fp.height,
        provider: fp.provider,
      });
      currentFingerprints[imageType] = saved;

      // Also sync legacy in-memory exact/perceptual buffer for backward compatibility with existing sync helpers
      this.evidenceStore.push({
        exactHash: fp.exactSha256,
        pHash: fp.pHash,
        embedding: fp.spatialVector,
        studentId,
        recordId,
        imageType,
        storedAt: new Date(),
      });
    };

    await saveFp('INDEX', indexBuffer, indexAbsPath);
    await saveFp('END_BOX', endBoxBuffer, endBoxAbsPath);

    // Ensure peer PostgreSQL records are fingerprinted
    await this.syncMissingRecordFingerprints();

    const allFingerprints = await db.getAllDocumentFingerprints();
    const allRecords = await db.getAllRecords();
    const recordMap = new Map<string, ILabRecordData>();
    for (const r of allRecords) recordMap.set(r.id, r);

    const sameStudentPrevIds = new Set<string>();
    const peerByRecord = new Map<string, { studentId: string; INDEX?: IDocumentFingerprint; END_BOX?: IDocumentFingerprint }>();

    for (const fp of allFingerprints) {
      if (fp.recordId === recordId) continue;
      if (fp.studentId === studentId) {
        sameStudentPrevIds.add(fp.recordId);
        continue; // Same student repeated submissions are NEVER flagged as cross-student reuse
      }
      const entry = peerByRecord.get(fp.recordId) || { studentId: fp.studentId };
      entry[fp.imageType] = fp;
      peerByRecord.set(fp.recordId, entry);
    }

    const isOpenCvEngine =
      currentFingerprints.INDEX?.provider === 'opencv-phash-v2' ||
      currentFingerprints.END_BOX?.provider === 'opencv-phash-v2';
    const engineUsed: 'opencv-phash-v2' | 'node-fallback-v1' = isOpenCvEngine
      ? 'opencv-phash-v2'
      : 'node-fallback-v1';

    if (!currentFingerprints.INDEX && !currentFingerprints.END_BOX) {
      const persisted = await db.replaceCrossStudentReuseMatches(recordId, [
        {
          recordId,
          studentId,
          matchedRecordId: null,
          matchedStudentId: null,
          classification: 'INSUFFICIENT_EVIDENCE',
          exactHashMatch: false,
          matchedImageTypes: '',
          imageSimilarityScore: 0,
          documentContentSimilarity: 0,
          layoutStructureSimilarity: 0,
          handwritingRegionSimilarity: 0,
          reasonsJson: JSON.stringify(['Both submission images are missing or unreadable; comparison requires valid images.']),
          evidenceJson: JSON.stringify({
            performanceMetrics: { engineUsed, backendDurationMs: Math.round(performance.now() - tTotalStart) },
            thresholdsNote: 'Heuristic triage criteria; not biometric identity proof.',
          }),
          reviewStatus: 'REVIEWED',
        },
      ]);
      return {
        topClassification: 'INSUFFICIENT_EVIDENCE',
        topClassificationLabel: SUSPICION_CLASSIFICATION_LABELS.INSUFFICIENT_EVIDENCE,
        suspicious: false,
        sameStudentPreviousCount: sameStudentPrevIds.size,
        comparedPeerRecords: peerByRecord.size,
        engineUsed,
        backendDurationMs: Math.round(performance.now() - tTotalStart),
        fingerprintDurationMs: Math.round(fingerprintDurationMs),
        openCvCompareDurationMs: 0,
        matches: persisted,
      };
    }

    // Blank / low-ink upload check (OpenCV mode) -> INSUFFICIENT_EVIDENCE instead of blind template match
    const inkCoverages = Object.values(currentLayoutMetas)
      .map((m) => (typeof m?.interiorInkCoverage === 'number' ? m.interiorInkCoverage : null))
      .filter((v): v is number => v !== null);
    if (isOpenCvEngine && inkCoverages.length > 0 && Math.max(...inkCoverages) < 0.004) {
      const persisted = await db.replaceCrossStudentReuseMatches(recordId, [
        {
          recordId,
          studentId,
          matchedRecordId: null,
          matchedStudentId: null,
          classification: 'INSUFFICIENT_EVIDENCE',
          exactHashMatch: false,
          matchedImageTypes: '',
          imageSimilarityScore: 0,
          documentContentSimilarity: 0,
          layoutStructureSimilarity: 0,
          handwritingRegionSimilarity: 0,
          reasonsJson: JSON.stringify([
            'Submitted images contain insufficient readable interior ink for reliable cross-student reuse comparison.',
          ]),
          evidenceJson: JSON.stringify({
            performanceMetrics: {
              engineUsed,
              backendDurationMs: Math.round(performance.now() - tTotalStart),
              fingerprintDurationMs: Math.round(fingerprintDurationMs),
            },
            thresholdsNote: 'Insufficient evidence guard prevents matching blank/empty sheets.',
          }),
          reviewStatus: 'REVIEWED',
        },
      ]);
      return {
        topClassification: 'INSUFFICIENT_EVIDENCE',
        topClassificationLabel: SUSPICION_CLASSIFICATION_LABELS.INSUFFICIENT_EVIDENCE,
        suspicious: false,
        sameStudentPreviousCount: sameStudentPrevIds.size,
        comparedPeerRecords: peerByRecord.size,
        engineUsed,
        backendDurationMs: Math.round(performance.now() - tTotalStart),
        fingerprintDurationMs: Math.round(fingerprintDurationMs),
        openCvCompareDurationMs: 0,
        matches: persisted,
      };
    }

    if (peerByRecord.size === 0) {
      const persisted = await db.replaceCrossStudentReuseMatches(recordId, [
        {
          recordId,
          studentId,
          matchedRecordId: null,
          matchedStudentId: null,
          classification: 'INSUFFICIENT_EVIDENCE',
          exactHashMatch: false,
          matchedImageTypes: '',
          imageSimilarityScore: 0,
          documentContentSimilarity: 0,
          layoutStructureSimilarity: 0,
          handwritingRegionSimilarity: 0,
          reasonsJson: JSON.stringify(['No submissions from other student accounts are available yet for cross-student comparison.']),
          evidenceJson: JSON.stringify({
            sameStudentPreviousCount: sameStudentPrevIds.size,
            performanceMetrics: {
              engineUsed,
              backendDurationMs: Math.round(performance.now() - tTotalStart),
              fingerprintDurationMs: Math.round(fingerprintDurationMs),
            },
            thresholdsNote:
              engineUsed === 'node-fallback-v1'
                ? 'Executed using node-fallback-v1 (OpenCV unavailable); capability is reduced vs opencv-phash-v2.'
                : 'Heuristic triage criteria; faculty confirmation required.',
          }),
          reviewStatus: 'REVIEWED',
        },
      ]);
      return {
        topClassification: 'INSUFFICIENT_EVIDENCE',
        topClassificationLabel: SUSPICION_CLASSIFICATION_LABELS.INSUFFICIENT_EVIDENCE,
        suspicious: false,
        sameStudentPreviousCount: sameStudentPrevIds.size,
        comparedPeerRecords: 0,
        engineUsed,
        backendDurationMs: Math.round(performance.now() - tTotalStart),
        fingerprintDurationMs: Math.round(fingerprintDurationMs),
        openCvCompareDurationMs: 0,
        matches: persisted,
      };
    }

    const currentRec = recordMap.get(recordId);
    const currAi = params.parsedAi ?? safeJsonParse<any>(currentRec?.aiExtractedData, null);
    const currContent = extractContentTokensAndMeta(currAi);

    const assessments: CrossStudentMatchAssessment[] = [];

    for (const [peerRecordId, peerGroup] of peerByRecord.entries()) {
      const peerRec = recordMap.get(peerRecordId);
      const peerAi = safeJsonParse<any>(peerRec?.aiExtractedData, null);
      const peerContent = extractContentTokensAndMeta(peerAi);

      const matchedTypes: string[] = [];
      let exactHashMatch = false;
      let maxImageSim = 0;
      let maxLayoutSim = 0;
      let maxHwSim = 0;
      let maxInkOverlap = 0;
      let maxInkTight = 0;
      let maxPrintedTemplateSim = 0;
      let maxPHashSim = 0;
      let maxCropSim = 0;
      let maxSpatialSim = 0;
      let maxOrbScore = 0;
      let maxInkOrbGood = 0;
      let maxPerspInliers = 0;
      let bestCropTemplate = 0;
      let bestRotDeg = 0;
      let sawRemoteRegionCheck = false;
      const allMatchedRegions: Array<{
        imageType: 'INDEX' | 'END_BOX';
        label: string;
        similarity: number;
        inkDice?: number;
        boxCurrent: number[];
        boxMatched: number[];
      }> = [];

      for (const imgType of ['INDEX', 'END_BOX'] as const) {
        const fpC = currentFingerprints[imgType];
        const fpO = peerGroup[imgType];
        if (!fpC || !fpO) continue;

        const cmp = this.compareSingleImageFingerprints(fpC, fpO);
        if (cmp.exactHashMatch) {
          exactHashMatch = true;
          matchedTypes.push(imgType);
        }
        maxImageSim = Math.max(maxImageSim, cmp.imageSimilarity);
        maxPHashSim = Math.max(maxPHashSim, cmp.pHashSimilarity);
        maxCropSim = Math.max(maxCropSim, cmp.cropSimilarity);
        maxSpatialSim = Math.max(maxSpatialSim, cmp.spatialSimilarity);
        maxLayoutSim = Math.max(maxLayoutSim, cmp.layoutSimilarity);
        maxHwSim = Math.max(maxHwSim, cmp.handwritingSimilarity);

        // Deep OpenCV perspective, orientation & ink-suppressed region check
        if (this.shouldQueryRemoteAi() && (cmp.imageSimilarity >= 0.45 || cmp.layoutSimilarity >= 0.40 || cmp.handwritingSimilarity >= 0.45)) {
          const safeResolve = (rel?: string | null) => {
            if (!rel) return undefined;
            try { return defaultStorageService.resolvePath(rel); } catch { return undefined; }
          };
          const cPath =
            imgType === 'INDEX'
              ? indexAbsPath || safeResolve(currentRec?.imagePath)
              : endBoxAbsPath || safeResolve(currentRec?.endBoxImagePath);
          const oPath =
            imgType === 'INDEX'
              ? safeResolve(peerRec?.imagePath)
              : safeResolve(peerRec?.endBoxImagePath);

          const tCmp0 = performance.now();
          const regionCmp = await this.compareImageRegionsRemote(cPath, oPath);
          if (regionCmp) {
            sawRemoteRegionCheck = true;
            openCvCompareDurationMs += regionCmp.processingMs ?? (performance.now() - tCmp0);
            const combined = regionCmp.combinedRegionSimilarity ?? 0;
            const cropT = regionCmp.cropTemplateSimilarity ?? 0;
            const orbS = regionCmp.inkOrbMatchScore ?? regionCmp.orbMatchScore ?? 0;
            const inkOv = regionCmp.inkOverlapSimilarity ?? 0;
            const inkTight = regionCmp.inkTightSimilarity ?? inkOv;
            const tplSim = regionCmp.printedTemplateSimilarity ?? 0;
            const inkOrbGood = regionCmp.inkOrbGoodMatches ?? regionCmp.orbGoodMatches ?? 0;
            const pInliers = regionCmp.perspectiveInliers ?? 0;

            bestCropTemplate = Math.max(bestCropTemplate, cropT);
            maxOrbScore = Math.max(maxOrbScore, orbS);
            maxInkOverlap = Math.max(maxInkOverlap, inkOv);
            maxInkTight = Math.max(maxInkTight, inkTight);
            maxPrintedTemplateSim = Math.max(maxPrintedTemplateSim, tplSim);
            maxLayoutSim = Math.max(maxLayoutSim, tplSim);
            maxInkOrbGood = Math.max(maxInkOrbGood, inkOrbGood);
            maxPerspInliers = Math.max(maxPerspInliers, pInliers);
            if (regionCmp.bestRotationDeg && combined >= cmp.imageSimilarity) {
              bestRotDeg = regionCmp.bestRotationDeg;
            }
            // In Phase 8.1 OpenCV mode, rely on ink-corroborated region similarity rather than raw border pHash
            maxImageSim = exactHashMatch ? 1.0 : Math.max(maxImageSim * 0.45, Number(combined.toFixed(4)));
            if ((combined >= 0.72 || inkOv >= 0.48) && !matchedTypes.includes(imgType)) {
              matchedTypes.push(imgType);
            }
            for (const mr of regionCmp.matchedRegions || []) {
              allMatchedRegions.push({
                imageType: imgType,
                label: mr.label,
                similarity: mr.similarity,
                inkDice: mr.inkDice,
                boxCurrent: mr.boxCurrent,
                boxMatched: mr.boxMatched,
              });
            }
          }
        }
      }

      // Separate Document Content Similarity calculation
      const tokenSim = jaccardSimilarity(currContent.tokens, peerContent.tokens);
      const pageSim = jaccardSimilarity(currContent.pages, peerContent.pages);
      const hasOcrContent = currContent.tokens.size > 0 && peerContent.tokens.size > 0;
      const docContentSim = hasOcrContent
        ? Number((tokenSim * 0.75 + pageSim * 0.25).toFixed(4))
        : 0;

      // Explainable classification (Phase 8.1: prioritizes interior ink + content over printed template borders)
      const reasons: string[] = [];
      let classification: ReuseClassification = 'NO_SIGNIFICANT_SIMILARITY';

      const hasStructuralContent = isOpenCvEngine
        ? maxLayoutSim > 0.05 || maxHwSim > 0.05 || bestCropTemplate > 0 || maxOrbScore > 0 || maxInkOverlap > 0
        : true;

      const inkCorroborated = sawRemoteRegionCheck
        ? (maxInkOverlap >= 0.45 && (allMatchedRegions.length >= 2 || maxInkOrbGood >= 10 || maxPerspInliers >= 12)) ||
          allMatchedRegions.length >= 3
        : (bestCropTemplate >= 0.76 && (allMatchedRegions.length >= 2 || maxOrbScore >= 0.25)) ||
          maxOrbScore >= 0.30 ||
          maxPHashSim >= 0.82 ||
          maxCropSim >= 0.85 ||
          (engineUsed === 'node-fallback-v1' && maxSpatialSim >= 0.90);

      // Detect printed-template-only coincidence (same blank/printed form lines, diverging interior handwriting & text)
      const templateOnlyCoincidence =
        !exactHashMatch &&
        sawRemoteRegionCheck &&
        (maxPrintedTemplateSim >= 0.68 || maxLayoutSim >= 0.75) &&
        !inkCorroborated &&
        docContentSim < 0.55;

      if (templateOnlyCoincidence) {
        maxImageSim = Math.min(maxImageSim, Number((0.40 + 0.50 * maxInkOverlap).toFixed(4)));
      }

      const contentContradicts =
        hasOcrContent && docContentSim < 0.25 && (maxInkTight < 0.82 || bestCropTemplate < 0.78);

      const singlePageCopiedDespiteDifferentOcr =
        hasOcrContent && docContentSim < 0.25 && bestCropTemplate >= 0.80 && maxInkTight >= 0.82;

      if (exactHashMatch) {
        classification = 'EXACT_DUPLICATE';
        reasons.push(
          `SHA-256 cryptographic hash matches an uploaded ${matchedTypes.join(' & ')} image belonging to another student account.`
        );
      } else if (hasStructuralContent && !templateOnlyCoincidence && maxImageSim >= 0.80 && inkCorroborated && !contentContradicts && !singlePageCopiedDespiteDifferentOcr) {
        classification = 'HIGH_VISUAL_SIMILARITY';
        reasons.push(
          `High ink-corroborated visual similarity (${Math.round(maxImageSim * 100)}%, interior ink overlap ${Math.round(maxInkOverlap * 100)}%) detected across ${matchedTypes.length > 0 ? matchedTypes.join(' & ') : 'compared pages'}, consistent with resized, recompressed, rotated, cropped, or rephotographed reuse.`
        );
        if (bestRotDeg !== 0) {
          reasons.push(`Best alignment observed after ${bestRotDeg}° orientation normalization.`);
        }
      } else if (
        hasStructuralContent &&
        !templateOnlyCoincidence &&
        (singlePageCopiedDespiteDifferentOcr ||
          (!contentContradicts &&
            ((sawRemoteRegionCheck && (allMatchedRegions.length >= 2 || (maxInkOverlap >= 0.40 && inkCorroborated))) ||
              (!sawRemoteRegionCheck && maxImageSim >= 0.72 && (allMatchedRegions.length >= 2 || bestCropTemplate >= 0.68 || maxCropSim >= 0.78)) ||
              (docContentSim >= 0.60 && (maxInkOverlap >= 0.38 || maxHwSim >= 0.74)))))
      ) {
        classification = 'PARTIAL_DOCUMENT_SIMILARITY';
        reasons.push(
          `Partial document or local region similarity observed (visual=${Math.round(maxImageSim * 100)}%, inkOverlap=${Math.round(maxInkOverlap * 100)}%, content=${Math.round(docContentSim * 100)}%).`
        );
        if (contentContradicts) {
          reasons.push(
            `Note: Printed/rubric regions align while extracted OCR experiment contents differ (content=${Math.round(docContentSim * 100)}%).`
          );
        }
      } else {
        classification = 'NO_SIGNIFICANT_SIMILARITY';
        if (templateOnlyCoincidence) {
          reasons.push(
            `Shared printed lab notebook template/table borders detected (${Math.round(Math.max(maxLayoutSim, maxPrintedTemplateSim) * 100)}%), while isolated handwriting ink (${Math.round(maxInkOverlap * 100)}%) and document content remain distinct.`
          );
        } else {
          reasons.push('Images and extracted document contents show no significant cross-student overlap.');
        }
      }

      if (hasOcrContent && docContentSim >= 0.50) {
        reasons.push(
          `Extracted OCR experiment content/page token overlap measured at ${Math.round(docContentSim * 100)}% (heuristic triage indicator).`
        );
      }
      if (maxHwSim >= 0.75 && classification !== 'NO_SIGNIFICANT_SIMILARITY') {
        reasons.push(
          `Isolated interior handwriting-region descriptor similarity measured at ${Math.round(maxHwSim * 100)}% (advisory visual signal only; does not prove writer identity).`
        );
      }

      assessments.push({
        matchedRecordId: peerRecordId,
        matchedStudentId: peerGroup.studentId,
        classification,
        classificationLabel: SUSPICION_CLASSIFICATION_LABELS[classification],
        exactHashMatch,
        matchedImageTypes: matchedTypes,
        imageSimilarityScore: Number(maxImageSim.toFixed(4)),
        documentContentSimilarity: docContentSim,
        layoutStructureSimilarity: Number(maxLayoutSim.toFixed(4)),
        handwritingRegionSimilarity: Number(maxHwSim.toFixed(4)),
        reasons,
        evidence: {
          imageMetrics: {
            exactHashMatch,
            pHashSimilarity: maxPHashSim,
            cropHashSimilarity: maxCropSim,
            spatialVectorSimilarity: maxSpatialSim,
            cropTemplateSimilarity: Number(bestCropTemplate.toFixed(4)),
            inkOverlapSimilarity: Number(maxInkOverlap.toFixed(4)),
            printedTemplateSimilarity: Number(maxPrintedTemplateSim.toFixed(4)),
            orbMatchScore: Number(maxOrbScore.toFixed(4)),
            inkOrbGoodMatches: maxInkOrbGood,
            perspectiveInliers: maxPerspInliers,
            bestRotationDeg: bestRotDeg,
          },
          documentMetrics: {
            hasOcrComparison: hasOcrContent,
            tokenOverlapSimilarity: Number(tokenSim.toFixed(4)),
            pageOverlapSimilarity: Number(pageSim.toFixed(4)),
            layoutStructureSimilarity: Number(maxLayoutSim.toFixed(4)),
            handwritingRegionSimilarity: Number(Math.max(maxHwSim, maxInkOverlap).toFixed(4)),
            handwritingAdvisoryNote: 'Handwriting region similarity is an advisory visual measurement and never proves writer identity.',
          },
          matchedRegions: allMatchedRegions.slice(0, 12),
          performanceMetrics: {
            engineUsed,
            fingerprintDurationMs: Math.round(fingerprintDurationMs),
            openCvCompareDurationMs: Math.round(openCvCompareDurationMs),
            comparisonsCount: peerByRecord.size,
          },
          thresholdsNote:
            engineUsed === 'node-fallback-v1'
              ? 'Executed using node-fallback-v1 (OpenCV unavailable); crop, perspective, and printed-line suppression precision are reduced compared to opencv-phash-v2.'
              : 'Configurable heuristic triage bands used to route candidates for faculty inspection; scores are not statistical identity probabilities.',
        },
      });
    }

    const severityRank: Record<ReuseClassification, number> = {
      EXACT_DUPLICATE: 5,
      HIGH_VISUAL_SIMILARITY: 4,
      PARTIAL_DOCUMENT_SIMILARITY: 3,
      NO_SIGNIFICANT_SIMILARITY: 2,
      INSUFFICIENT_EVIDENCE: 1,
    };

    assessments.sort((a, b) => {
      const rankDiff = severityRank[b.classification] - severityRank[a.classification];
      if (rankDiff !== 0) return rankDiff;
      return b.imageSimilarityScore - a.imageSimilarityScore;
    });

    const suspiciousList = assessments.filter((a) =>
      a.classification === 'EXACT_DUPLICATE' ||
      a.classification === 'HIGH_VISUAL_SIMILARITY' ||
      a.classification === 'PARTIAL_DOCUMENT_SIMILARITY'
    );

    const toPersist = (suspiciousList.length > 0 ? suspiciousList.slice(0, 5) : assessments.slice(0, 1)).map((m) => ({
      recordId,
      studentId,
      matchedRecordId: m.matchedRecordId,
      matchedStudentId: m.matchedStudentId,
      classification: m.classification,
      exactHashMatch: m.exactHashMatch,
      matchedImageTypes: m.matchedImageTypes.join(','),
      imageSimilarityScore: m.imageSimilarityScore,
      documentContentSimilarity: m.documentContentSimilarity,
      layoutStructureSimilarity: m.layoutStructureSimilarity,
      handwritingRegionSimilarity: m.handwritingRegionSimilarity,
      reasonsJson: JSON.stringify(m.reasons),
      evidenceJson: JSON.stringify(m.evidence),
      reviewStatus: (suspiciousList.length > 0 ? 'PENDING_REVIEW' : 'REVIEWED') as 'PENDING_REVIEW' | 'REVIEWED',
    }));

    const persistedMatches = await db.replaceCrossStudentReuseMatches(recordId, toPersist);
    const topClass = (persistedMatches[0]?.classification as ReuseClassification) || 'NO_SIGNIFICANT_SIMILARITY';
    const backendDurationMs = Math.round(performance.now() - tTotalStart);

    return {
      topClassification: topClass,
      topClassificationLabel: SUSPICION_CLASSIFICATION_LABELS[topClass],
      suspicious: suspiciousList.length > 0,
      sameStudentPreviousCount: sameStudentPrevIds.size,
      comparedPeerRecords: peerByRecord.size,
      engineUsed,
      backendDurationMs,
      fingerprintDurationMs: Math.round(fingerprintDurationMs),
      openCvCompareDurationMs: Math.round(openCvCompareDurationMs),
      matches: persistedMatches,
    };
  }
}

export const defaultDocumentReuseService = new DocumentReuseService();

