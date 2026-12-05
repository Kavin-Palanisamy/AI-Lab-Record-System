/**
 * Phase 7.1: Backend OCR Service & Faculty Evidence Review API Integration Tests
 *
 * Verifies:
 *  - OcrProcessingService processes two stored image paths against AI microservice contract
 *  - Graceful handling when AI service is unreachable or returns errors
 *  - POST /api/faculty/records/:id/run-ocr executes OCR, saves aiExtractedData, and NEVER auto-awards marks
 *  - GET /api/faculty/records/:id/ownership-details cleanly separates aiExtractedData, databaseInfo, and faculty-confirmed status
 *  - Students cannot invoke faculty OCR endpoints (403 Forbidden)
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import fs from 'fs';
import { createApp } from '../app.js';
import { db } from '../prisma/db.js';
import { defaultStorageService } from '../services/storageService.js';
import { OcrProcessingService } from '../services/ocrProcessingService.js';

const app = createApp();
const docsDir = path.resolve(process.cwd(), '../docs/demo-docs');
const f = (name: string) => path.join(docsDir, name);

describe('Phase 7.1: AI Image Processing + OCR Backend Integration', () => {
  let kavinToken: string;
  let facultyToken: string;
  let recordId: string;

  beforeEach(async () => {
    db.resetMemoryStore();

    const kavinRes = await request(app)
      .post('/api/auth/student/login')
      .send({ registerNumber: '048', password: 'Password123!' });
    kavinToken = kavinRes.body.data.token;

    const facRes = await request(app)
      .post('/api/auth/faculty/login')
      .send({ email: 'faculty@college.edu', password: 'Password123!' });
    facultyToken = facRes.body.data.token;

    // Upload genuine 2-image pair first
    const submitRes = await request(app)
      .post('/api/student/experiments/exp-4/analyze')
      .set('Authorization', `Bearer ${kavinToken}`)
      .attach('image1', f('p7_kavin_index_exp4.png'))
      .attach('image2', f('p7_kavin_endbox_exp4.png'));

    expect(submitRes.status).toBe(200);
    const recordsRes = await request(app)
      .get('/api/student/records')
      .set('Authorization', `Bearer ${kavinToken}`);
    const exp4Rec = recordsRes.body.data.find((r: any) => r.experimentId === 'exp-4');
    recordId = exp4Rec.id;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1. OcrProcessingService gracefully handles missing file paths', async () => {
    const svc = new OcrProcessingService('http://127.0.0.1:8000', 5000);
    const res = await svc.processPairFromPaths('/nonexistent/c.png', '/nonexistent/e.png', 4);
    expect(res.success).toBe(false);
    expect(res.processingStatus).toBe('failed');
    expect(res.warnings?.length).toBeGreaterThan(0);
  });

  it('2. OcrProcessingService gracefully handles AI microservice connection failure without exposing secrets', async () => {
    const svc = new OcrProcessingService('http://127.0.0.1:59999', 2000);
    const rec = await db.getRecordById(recordId);
    const cPath = defaultStorageService.resolvePath(rec!.imagePath!);
    const ePath = defaultStorageService.resolvePath(rec!.endBoxImagePath!);

    const res = await svc.processPairFromPaths(cPath, ePath, 4);
    expect(res.success).toBe(false);
    expect(res.processingStatus).toBe('unavailable');
    expect(res.error).toBeTruthy();
    expect(res.error).not.toContain('postgresql://');
  });

  it('3. Faculty can invoke POST /api/faculty/records/:id/run-ocr and retrieve separated AI vs DB vs Faculty fields', async () => {
    // Mock global fetch for Python AI service /ocr/process-pair response
    const mockOcrPayload = {
      success: true,
      processingStatus: 'completed',
      ocrProvider: 'PaddleOCR',
      contents: {
        documentType: 'contents',
        experiments: [
          {
            experimentNumber: '04',
            experimentTitle: 'RLC Series and Parallel Resonance',
            date: '2026-09-28',
            pageNumber: '61',
            marks: '75',
            confidence: 0.91,
          },
        ],
        processingStatus: 'completed',
        warnings: [],
        rawOcrConfidence: 0.92,
      },
      endbox: {
        documentType: 'endbox',
        experimentNumber: '04',
        pageNumber: '80',
        marks: {
          preLab: '10',
          execution: '25',
          result: '20',
          postLab: '9',
          labRecord: '9',
          total: '73',
        },
        signatureDetected: true,
        confidence: 0.94,
        processingStatus: 'completed',
        warnings: [],
      },
    };

    const origFetch = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init?: any) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.includes('/ocr/process-pair')) {
        return new Response(JSON.stringify(mockOcrPayload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return origFetch(input, init);
    });

    const beforeRec = await db.getRecordById(recordId);
    const beforeAwarded = beforeRec?.facultyAwardedMark;

    const ocrRes = await request(app)
      .post(`/api/faculty/records/${recordId}/run-ocr`)
      .set('Authorization', `Bearer ${facultyToken}`);

    expect(ocrRes.status).toBe(200);
    expect(ocrRes.body.success).toBe(true);
    expect(ocrRes.body.data.ocrProvider).toBe('PaddleOCR');
    expect(ocrRes.body.data.contents.experiments).toHaveLength(1);
    expect(ocrRes.body.data.endbox.marks.total).toBe('73');

    // Crucial invariant: OCR must NEVER auto-award faculty marks!
    const afterRec = await db.getRecordById(recordId);
    expect(afterRec?.facultyAwardedMark).toBe(beforeAwarded);

    // Ownership details returns clearly separated aiExtractedData and databaseInfo
    const detailsRes = await request(app)
      .get(`/api/faculty/records/${recordId}/ownership-details`)
      .set('Authorization', `Bearer ${facultyToken}`);

    expect(detailsRes.status).toBe(200);
    expect(detailsRes.body.data.aiExtractedData).toBeDefined();
    expect(detailsRes.body.data.aiExtractedData.endbox.marks.preLab).toBe('10');
    expect(detailsRes.body.data.databaseInfo).toBeDefined();
    expect(detailsRes.body.data.databaseInfo.experimentNumber).toBe(4);
    expect(detailsRes.body.data.databaseInfo.facultyAwardedMark).toBeNull();
  });

  it('4. Student cannot invoke POST /api/faculty/records/:id/run-ocr (403 Forbidden)', async () => {
    const res = await request(app)
      .post(`/api/faculty/records/${recordId}/run-ocr`)
      .set('Authorization', `Bearer ${kavinToken}`);
    expect(res.status).toBe(403);
  });

  it('5. Original image files on disk remain completely unmodified after OCR processing', async () => {
    const rec = await db.getRecordById(recordId);
    const cPath = defaultStorageService.resolvePath(rec!.imagePath!);
    const ePath = defaultStorageService.resolvePath(rec!.endBoxImagePath!);
    const cBefore = fs.readFileSync(cPath);
    const eBefore = fs.readFileSync(ePath);

    await request(app)
      .post(`/api/faculty/records/${recordId}/run-ocr`)
      .set('Authorization', `Bearer ${facultyToken}`);

    expect(fs.readFileSync(cPath).equals(cBefore)).toBe(true);
    expect(fs.readFileSync(ePath).equals(eBefore)).toBe(true);
  });
});
