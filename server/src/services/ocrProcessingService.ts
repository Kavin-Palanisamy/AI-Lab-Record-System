/**
 * Phase 7.1: Backend AI Image Processing + OCR Service
 *
 * Bridges Node.js backend with the Python FastAPI AI microservice (/ocr/process-pair
 * and /ocr/process-pair-paths).
 *
 * Responsibilities:
 *  - Accept stored filesystem paths or uploaded buffers for Contents + Endbox images
 *  - Trigger OpenCV preprocessing + PaddleOCR extraction via AI microservice
 *  - Return structured extraction output without treating OCR text as verified truth
 *  - Handle AI service unavailability / OCR errors gracefully
 *  - Sanitize logs to prevent exposing credentials or sensitive environment strings
 */

import fs from 'fs';
import path from 'path';

export interface ContentsExperimentOCR {
  experimentNumber: string | null;
  experimentTitle: string | null;
  date: string | null;
  pageNumber: string | null;
  marks: string | null;
  signatureDetected?: boolean | null;
  confidence: number;
  flags?: string[];
  rawLines?: string[];
}

export interface ContentsOCRResult {
  documentType: 'contents' | 'endbox' | 'unknown';
  experiments?: ContentsExperimentOCR[];
  headerFound?: boolean;
  geometryUsed?: boolean;
  processingStatus: 'completed' | 'failed';
  warnings: string[];
  error?: string;
  preprocessing?: Record<string, any>;
  rawOcrConfidence?: number;
  rawLines?: string[];
  elapsedMs?: number;
}

export interface EndBoxMarksOCR {
  preLab: string | null;
  execution: string | null;
  result: string | null;
  postLab: string | null;
  labRecord: string | null;
  total: string | null;
}

export interface EndBoxOCRResult {
  documentType: 'contents' | 'endbox' | 'unknown';
  experimentNumber: string | null;
  pageNumber?: string | null;
  marks?: EndBoxMarksOCR;
  maxMarks?: Record<string, string | null>;
  signatureDetected: boolean | null;
  signatureText?: string | null;
  resultSummary?: string | null;
  confidence?: number;
  fieldConfidences?: Record<string, number>;
  processingStatus: 'completed' | 'failed';
  warnings: string[];
  error?: string;
  preprocessing?: Record<string, any>;
  rawOcrConfidence?: number;
  rawLines?: string[];
  elapsedMs?: number;
}

export interface PairOCRProcessingResult {
  success: boolean;
  processingStatus: 'completed' | 'partial' | 'failed' | 'unavailable';
  ocrProvider: string;
  contents?: ContentsOCRResult;
  endbox?: EndBoxOCRResult;
  warnings?: string[];
  error?: string;
  processedAt: string;
}

function sanitizeLogError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgresql://[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/(?:api[_-]?key|secret|password)\s*[:=]\s*[^\s,'"]+/gi, '[REDACTED]');
}

export class OcrProcessingService {
  private serviceUrl: string;
  private timeoutMs: number;

  constructor(customUrl?: string, timeoutMs = 120_000) {
    this.serviceUrl = (customUrl || process.env.AI_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
  }

  /**
   * Process two stored image paths by forwarding buffers to /ocr/process-pair.
   * Forwarding file buffers over HTTP works identically whether AI service runs
   * on the same host or another container, while keeping original files untouched.
   */
  async processPairFromPaths(
    contentsAbsPath: string,
    endBoxAbsPath: string,
    targetExperimentNumber?: number | null
  ): Promise<PairOCRProcessingResult> {
    if (!contentsAbsPath || !fs.existsSync(contentsAbsPath)) {
      return {
        success: false,
        processingStatus: 'failed',
        ocrProvider: 'PaddleOCR',
        warnings: [`Contents image file not found on storage path.`],
        error: 'Contents image file missing on disk',
        processedAt: new Date().toISOString(),
      };
    }

    if (!endBoxAbsPath || !fs.existsSync(endBoxAbsPath)) {
      return {
        success: false,
        processingStatus: 'failed',
        ocrProvider: 'PaddleOCR',
        warnings: [`Endbox image file not found on storage path.`],
        error: 'Endbox image file missing on disk',
        processedAt: new Date().toISOString(),
      };
    }

    try {
      const [contentsBuf, endBoxBuf] = await Promise.all([
        fs.promises.readFile(contentsAbsPath),
        fs.promises.readFile(endBoxAbsPath),
      ]);

      return await this.processPairFromBuffers(
        contentsBuf,
        endBoxBuf,
        path.basename(contentsAbsPath),
        path.basename(endBoxAbsPath),
        targetExperimentNumber
      );
    } catch (err) {
      const safeMsg = sanitizeLogError(err);
      console.error('OCR path read failure:', safeMsg);
      return {
        success: false,
        processingStatus: 'failed',
        ocrProvider: 'PaddleOCR',
        warnings: [`Failed to load stored image files: ${safeMsg}`],
        error: safeMsg,
        processedAt: new Date().toISOString(),
      };
    }
  }

  /**
   * Send two image buffers to Python FastAPI /ocr/process-pair endpoint.
   */
  async processPairFromBuffers(
    contentsBuffer: Buffer,
    endBoxBuffer: Buffer,
    contentsFilename = 'contents.png',
    endBoxFilename = 'endbox.png',
    targetExperimentNumber?: number | null
  ): Promise<PairOCRProcessingResult> {
    try {
      const formData = new FormData();
      const contentsMime = this.inferMime(contentsFilename);
      const endBoxMime = this.inferMime(endBoxFilename);

      formData.append('contents_image', new Blob([contentsBuffer], { type: contentsMime }), contentsFilename);
      formData.append('endbox_image', new Blob([endBoxBuffer], { type: endBoxMime }), endBoxFilename);
      if (targetExperimentNumber !== undefined && targetExperimentNumber !== null) {
        formData.append('target_exp_no', String(targetExperimentNumber));
      }

      const response = await fetch(`${this.serviceUrl}/ocr/process-pair`, {
        method: 'POST',
        body: formData,
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!response.ok) {
        const errBody = await response.text().catch(() => '');
        const safeErr = sanitizeLogError(errBody || `HTTP ${response.status}`);
        console.warn(`AI OCR endpoint returned HTTP ${response.status}: ${safeErr}`);
        return {
          success: false,
          processingStatus: 'failed',
          ocrProvider: 'PaddleOCR',
          warnings: [`AI OCR service returned status ${response.status}: ${safeErr}`],
          error: safeErr,
          processedAt: new Date().toISOString(),
        };
      }

      const payload = (await response.json()) as any;
      return {
        success: Boolean(payload.success),
        processingStatus: payload.processingStatus || (payload.success ? 'completed' : 'failed'),
        ocrProvider: payload.ocrProvider || 'PaddleOCR',
        contents: payload.contents,
        endbox: payload.endbox,
        warnings: payload.warnings || [],
        error: payload.error,
        processedAt: new Date().toISOString(),
      };
    } catch (err) {
      const safeMsg = sanitizeLogError(err);
      console.warn('AI OCR service unavailable or timed out:', safeMsg);
      return {
        success: false,
        processingStatus: 'unavailable',
        ocrProvider: 'PaddleOCR',
        warnings: [`AI OCR service unavailable: ${safeMsg}`],
        error: safeMsg,
        processedAt: new Date().toISOString(),
      };
    }
  }

  private inferMime(filename: string): string {
    const low = filename.toLowerCase();
    if (low.endsWith('.jpg') || low.endsWith('.jpeg')) return 'image/jpeg';
    if (low.endsWith('.webp')) return 'image/webp';
    return 'image/png';
  }
}

export const defaultOcrProcessingService = new OcrProcessingService();
