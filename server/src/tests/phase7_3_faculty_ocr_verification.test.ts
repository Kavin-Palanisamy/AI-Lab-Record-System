/**
 * Phase 7.3: Faculty-Assisted OCR Verification Integration Tests
 *
 * Verifies:
 *  - Faculty confirmation of extracted OCR fields
 *  - Faculty correction preserves original OCR value and LabRecord.aiExtractedData immutably
 *  - Marking an extracted field unreadable & blocking confirmation of empty OCR values
 *  - Requesting a clearer image (RETAKE_REQUESTED) with optional manual review flagging
 *  - Unauthorized student access blocked with 403 Forbidden
 *  - Arithmetic mismatch warning flagged without overwriting OCR Total or auto-awarding marks
 *  - AuditLog creation for confirm, correct, unreadable, and retake actions
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import path from 'path';
import { createApp } from '../app.js';
import { db } from '../prisma/db.js';

const app = createApp();
const docsDir = path.resolve(process.cwd(), '../docs/demo-docs');
const f = (name: string) => path.join(docsDir, name);

describe('Phase 7.3: Faculty-Assisted OCR Verification Workflow', () => {
  let kavinToken: string;
  let facultyToken: string;
  let recordId: string;

  const mockPhase72Ocr = {
    success: true,
    processingStatus: 'completed',
    ocrProvider: 'PaddleOCR-PP-OCRv6-Region',
    contents: {
      documentType: 'contents',
      layoutType: 'ruled_contents_table',
      rawOcrConfidence: 0.86,
      rows: [
        {
          serialNumber: '04',
          experimentNumber: '04',
          experimentTitle: 'RLC Series and Parallel Resonance',
          date: '2026-09-28',
          pageNumber: '61',
          marks: '63',
          confidence: 0.86,
          fieldConfidences: {
            serialNumber: 0.92,
            experimentTitle: 0.91,
            date: 0.89,
            pageNumber: 0.78,
            marks: 0.64,
          },
          uncertainFields: ['marks'],
          candidates: {
            marks: [
              { variant: 'bin', text: '63', score: 0.64 },
              { variant: 'clahe', text: '68', score: 0.61 },
            ],
          },
        },
      ],
      warnings: [],
    },
    endbox: {
      documentType: 'endbox',
      layoutType: 'eee_notebook_5row',
      experimentNumber: '04',
      pageNumber: '61',
      confidence: 0.82,
      marks: {
        preLab: '16',
        execution: '18',
        result: '10',
        postLab: '9',
        labRecord: '10',
        total: '75', // Intentional mismatch: 16+18+10+9+10 = 63 vs OCR 75
      },
      fieldConfidences: {
        preLab: 0.88,
        execution: 0.85,
        result: 0.84,
        postLab: 0.71,
        labRecord: 0.9,
        total: 0.58,
        pageNumber: 0.83,
      },
      uncertainFields: ['total'],
      candidates: {
        total: [
          { variant: 'orig', text: '75', score: 0.58 },
          { variant: 'gray', text: '63', score: 0.55 },
        ],
      },
      arithmeticCheck: {
        expectedTotal: 63,
        extractedTotal: 75,
        matches: false,
        componentsCount: 5,
        componentsExpected: 5,
        componentsComplete: true,
        warning: 'Component sum (63) does not match extracted Total (75).',
      },
      signatureDetected: true,
      warnings: ['Arithmetic mismatch detected'],
    },
    warnings: [],
    processedAt: new Date().toISOString(),
  };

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

    const submitRes = await request(app)
      .post('/api/student/experiments/exp-4/analyze')
      .set('Authorization', `Bearer ${kavinToken}`)
      .attach('image1', f('p7_kavin_index_exp4.png'))
      .attach('image2', f('p7_kavin_endbox_exp4.png'));
    expect(submitRes.status).toBe(200);

    const recordsRes = await request(app)
      .get('/api/student/records')
      .set('Authorization', `Bearer ${kavinToken}`);
    recordId = recordsRes.body.data.find((r: any) => r.experimentId === 'exp-4').id;

    // Seed stored AI extraction output as produced by Phase 7.2
    await db.updateRecord(recordId, {
      aiExtractedData: JSON.stringify(mockPhase72Ocr),
      facultyAwardedMark: null,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1. Allows faculty to confirm extracted fields and creates immutable AuditLog entries', async () => {
    const res = await request(app)
      .post(`/api/faculty/records/${recordId}/ocr-verify-field`)
      .set('Authorization', `Bearer ${facultyToken}`)
      .send({
        documentSection: 'endbox',
        rowIndex: 0,
        fieldKey: 'preLab',
        action: 'CONFIRMED',
      });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.verification.verificationStatus).toBe('CONFIRMED');
    expect(res.body.data.verification.originalOcrValue).toBe('16');
    expect(res.body.data.verification.facultyValue).toBe('16');
    expect(res.body.data.verification.verifiedByFacultyId).toBeTruthy();
    expect(res.body.data.verification.verifiedByName).toBeTruthy();

    const details = await request(app)
      .get(`/api/faculty/records/${recordId}/ownership-details`)
      .set('Authorization', `Bearer ${facultyToken}`);
    expect(details.status).toBe(200);
    expect(details.body.data.facultyVerifications).toHaveLength(1);
    expect(
      details.body.data.ownershipAudit.some((l: any) => l.action === 'FACULTY_OCR_FIELD_CONFIRMED')
    ).toBe(true);
  });

  it('2. Preserves original AI extraction when faculty corrects a field and resolves arithmetic mismatch separately', async () => {
    // Initially arithmetic check fails (63 vs 75)
    const initialDetails = await request(app)
      .get(`/api/faculty/records/${recordId}/ownership-details`)
      .set('Authorization', `Bearer ${facultyToken}`);
    expect(initialDetails.body.data.aiExtractedData.endbox.marks.total).toBe('75');
    expect(initialDetails.body.data.aiExtractedData.endbox.arithmeticCheck.matches).toBe(false);
    expect(initialDetails.body.data.facultyArithmeticSummary.matches).toBe(false);

    // Faculty corrects total to '63'
    const correctRes = await request(app)
      .post(`/api/faculty/records/${recordId}/ocr-verify-field`)
      .set('Authorization', `Bearer ${facultyToken}`)
      .send({
        documentSection: 'endbox',
        rowIndex: 0,
        fieldKey: 'total',
        action: 'CORRECTED',
        facultyValue: '63',
        notes: 'Handwritten 63 misread as 75 by OCR',
      });

    expect(correctRes.status).toBe(200);
    expect(correctRes.body.data.verification.verificationStatus).toBe('CORRECTED');
    expect(correctRes.body.data.verification.originalOcrValue).toBe('75');
    expect(correctRes.body.data.verification.facultyValue).toBe('63');
    expect(correctRes.body.data.facultyArithmeticSummary.expectedTotal).toBe(63);
    expect(correctRes.body.data.facultyArithmeticSummary.effectiveTotal).toBe(63);
    expect(correctRes.body.data.facultyArithmeticSummary.matches).toBe(true);

    // Original AI extraction MUST remain untouched, and facultyAwardedMark must NOT be auto-awarded
    const afterDetails = await request(app)
      .get(`/api/faculty/records/${recordId}/ownership-details`)
      .set('Authorization', `Bearer ${facultyToken}`);
    expect(afterDetails.body.data.aiExtractedData.endbox.marks.total).toBe('75');
    expect(afterDetails.body.data.aiExtractedData.endbox.arithmeticCheck.matches).toBe(false);
    expect(afterDetails.body.data.databaseInfo.facultyAwardedMark).toBeNull();
    expect(
      afterDetails.body.data.ownershipAudit.some((l: any) => l.action === 'FACULTY_OCR_FIELD_CORRECTED')
    ).toBe(true);
  });

  it('3. Supports marking a field UNREADABLE and requesting a clearer image (RETAKE_REQUESTED)', async () => {
    const unreadableRes = await request(app)
      .post(`/api/faculty/records/${recordId}/ocr-verify-field`)
      .set('Authorization', `Bearer ${facultyToken}`)
      .send({
        documentSection: 'contents',
        rowIndex: 0,
        fieldKey: 'marks',
        action: 'UNREADABLE',
        notes: 'Ink smudged over marks cell',
      });

    expect(unreadableRes.status).toBe(200);
    expect(unreadableRes.body.data.verification.verificationStatus).toBe('UNREADABLE');
    expect(unreadableRes.body.data.verification.originalOcrValue).toBe('63');
    expect(unreadableRes.body.data.verification.facultyValue).toBeNull();

    const retakeRes = await request(app)
      .post(`/api/faculty/records/${recordId}/ocr-verify-field`)
      .set('Authorization', `Bearer ${facultyToken}`)
      .send({
        documentSection: 'endbox',
        rowIndex: 0,
        fieldKey: 'pageNumber',
        action: 'RETAKE_REQUESTED',
        notes: 'Corner cropped out page number',
        requestRecordRetake: true,
      });

    expect(retakeRes.status).toBe(200);
    expect(retakeRes.body.data.verification.verificationStatus).toBe('RETAKE_REQUESTED');

    const details = await request(app)
      .get(`/api/faculty/records/${recordId}/ownership-details`)
      .set('Authorization', `Bearer ${facultyToken}`);
    expect(details.body.data.status).toBe('MANUAL_REVIEW');
    expect(
      details.body.data.ownershipAudit.some((l: any) => l.action === 'FACULTY_OCR_FIELD_UNREADABLE')
    ).toBe(true);
    expect(
      details.body.data.ownershipAudit.some((l: any) => l.action === 'FACULTY_OCR_RETAKE_REQUESTED')
    ).toBe(true);
  });

  it('4. Rejects unauthorized student attempts to verify or modify OCR fields with 403', async () => {
    const studentAttempt = await request(app)
      .post(`/api/faculty/records/${recordId}/ocr-verify-field`)
      .set('Authorization', `Bearer ${kavinToken}`)
      .send({
        documentSection: 'endbox',
        rowIndex: 0,
        fieldKey: 'total',
        action: 'CORRECTED',
        facultyValue: '100',
      });

    expect(studentAttempt.status).toBe(403);

    const details = await request(app)
      .get(`/api/faculty/records/${recordId}/ownership-details`)
      .set('Authorization', `Bearer ${facultyToken}`);
    expect(details.body.data.facultyVerifications).toHaveLength(0);
    expect(details.body.data.aiExtractedData.endbox.marks.total).toBe('75');
  });

  it('5. Rejects negative/invalid numeric mark corrections and confirming empty OCR values', async () => {
    // Attempt confirming non-existent row value
    const confirmEmpty = await request(app)
      .post(`/api/faculty/records/${recordId}/ocr-verify-field`)
      .set('Authorization', `Bearer ${facultyToken}`)
      .send({
        documentSection: 'contents',
        rowIndex: 5,
        fieldKey: 'marks',
        action: 'CONFIRMED',
      });
    expect(confirmEmpty.status).toBe(422);

    // Attempt negative corrected mark
    const negMark = await request(app)
      .post(`/api/faculty/records/${recordId}/ocr-verify-field`)
      .set('Authorization', `Bearer ${facultyToken}`)
      .send({
        documentSection: 'endbox',
        rowIndex: 0,
        fieldKey: 'preLab',
        action: 'CORRECTED',
        facultyValue: '-5',
      });
    expect(negMark.status).toBe(422);
  });
});
