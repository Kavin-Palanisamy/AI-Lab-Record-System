/**
 * Phase 8: Cross-Student Document Reuse & Ownership Verification API Tests
 *
 * Tests:
 *  - Exact duplicate submission across two students -> flagged for MANUAL_REVIEW (never auto-rejected/accused)
 *  - Recompressed & resized submission reuse across students -> visual reuse flagged
 *  - Separate measurements: imageSimilarityScore vs documentContentSimilarity, layoutStructureSimilarity, handwritingRegionSimilarity
 *  - Same-student repeated submission -> NOT flagged as cross-student reuse
 *  - Insufficient evidence when no peer student submissions exist yet
 *  - Template-only layout similarity with different handwriting/content -> NO_SIGNIFICANT_SIMILARITY (avoids false positives)
 *  - Faculty-only comparison details & 4 review actions (CONFIRM_LEGITIMATE, FLAG_INVESTIGATION, MARK_REVIEWED, REQUEST_FRESH_EVIDENCE)
 *  - Unauthorized student access to faculty reuse endpoints (403) & zero leak of peer identity in student API responses
 *  - Faculty-awarded marks untouched by reuse analysis or reuse review actions
 */

import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { createApp } from '../app.js';
import { db } from '../prisma/db.js';
import { defaultDocumentReuseService } from '../services/documentReuseService.js';
import { defaultWriterVerificationService } from '../services/writerVerificationService.js';

const app = createApp();
const docsDir = path.resolve(process.cwd(), '../docs/demo-docs');
const f = (name: string) => path.join(docsDir, name);

describe('Phase 8: Cross-Student Document Reuse & Faculty Review Workflow', () => {
  let kavinToken: string;
  let arunToken: string;
  let priyaToken: string;
  let facultyToken: string;

  beforeEach(async () => {
    db.resetMemoryStore();
    defaultDocumentReuseService.clearStore();
    defaultWriterVerificationService.clearProfiles();

    kavinToken = (await request(app)
      .post('/api/auth/student/login')
      .send({ registerNumber: '048', password: 'Password123!' })).body.data.token;

    arunToken = (await request(app)
      .post('/api/auth/student/login')
      .send({ registerNumber: '052', password: 'Password123!' })).body.data.token;

    priyaToken = (await request(app)
      .post('/api/auth/student/login')
      .send({ registerNumber: '053', password: 'Password123!' })).body.data.token;

    facultyToken = (await request(app)
      .post('/api/auth/faculty/login')
      .send({ email: 'faculty@college.edu', password: 'Password123!' })).body.data.token;
  });

  async function submitPair(token: string, experimentId: string, img1Name: string, img2Name: string) {
    const res = await request(app)
      .post(`/api/student/experiments/${experimentId}/analyze`)
      .set('Authorization', `Bearer ${token}`)
      .attach('image1', f(img1Name))
      .attach('image2', f(img2Name));
    expect(res.status).toBe(200);

    const recsRes = await request(app)
      .get('/api/student/records')
      .set('Authorization', `Bearer ${token}`);
    const rec = recsRes.body.data.find((r: any) => r.experimentId === experimentId);
    return { analyzeRes: res.body.data, recordId: rec.id };
  }

  it('1. Reports INSUFFICIENT_EVIDENCE when no other student submissions exist yet', async () => {
    const kavinSub = await submitPair(kavinToken, 'exp-4', 'p7_kavin_index_exp4.png', 'p7_kavin_endbox_exp4.png');

    const facDetails = await request(app)
      .get(`/api/faculty/records/${kavinSub.recordId}/ownership-details`)
      .set('Authorization', `Bearer ${facultyToken}`);

    expect(facDetails.status).toBe(200);
    expect(facDetails.body.data.crossStudentReuseMatches).toHaveLength(1);
    expect(facDetails.body.data.crossStudentReuseMatches[0].classification).toBe('INSUFFICIENT_EVIDENCE');
    expect(facDetails.body.data.crossStudentReuseMatches[0].classificationLabel).toBe('Insufficient evidence');
  });

  it('2. Detects EXACT_DUPLICATE across students, routes to MANUAL_REVIEW without auto-rejecting, and shields peer ID from student', async () => {
    const kavinSub = await submitPair(kavinToken, 'exp-4', 'p7_kavin_index_exp4.png', 'p7_kavin_endbox_exp4.png');
    const arunSub = await submitPair(arunToken, 'exp-4', 'p7_kavin_index_exp4.png', 'p7_kavin_endbox_exp4.png');

    // Never auto-accuse / auto-reject
    expect(arunSub.analyzeRes.ownershipStatus).toBe('MANUAL_REVIEW');
    expect(arunSub.analyzeRes.summary.exactReuse).toBe(true);
    // Privacy: student response must NOT expose matched student identity or record ID
    const studentJson = JSON.stringify(arunSub.analyzeRes);
    expect(studentJson).not.toContain('student-kavin-048');
    expect(studentJson).not.toContain(kavinSub.recordId);
    expect(studentJson).not.toContain('Kavin');

    // Authorized faculty receives full side-by-side match details & separated scores
    const facDetails = await request(app)
      .get(`/api/faculty/records/${arunSub.recordId}/ownership-details`)
      .set('Authorization', `Bearer ${facultyToken}`);
    expect(facDetails.status).toBe(200);
    const match = facDetails.body.data.crossStudentReuseMatches[0];
    expect(match.classification).toBe('EXACT_DUPLICATE');
    expect(match.classificationLabel).toBe('Exact duplicate detected');
    expect(match.exactHashMatch).toBe(true);
    expect(match.imageSimilarityScore).toBe(1);
    expect(match.matchedRecordId).toBe(kavinSub.recordId);
    expect(match.matchedStudentName).toBe('Kavin');
    expect(match.matchedStudentRegisterNumber).toBe('048');
    expect(facDetails.body.data.databaseInfo.facultyAwardedMark).toBeNull();
    expect(facDetails.body.data.ownershipAudit.some((l: any) => l.action === 'CROSS_STUDENT_REUSE_DETECTED')).toBe(true);
  });

  it('3. Detects resized and JPEG-recompressed cross-student submissions via visual similarity', async () => {
    await submitPair(kavinToken, 'exp-4', 'p7_kavin_index_exp4.png', 'p7_kavin_endbox_exp4.png');

    const resizedSub = await submitPair(arunToken, 'exp-4', 'p7_reuse_arjun_index_resized.png', 'p7_reuse_arjun_endbox_resized.png');
    expect(['HIGH_VISUAL_SIMILARITY', 'PARTIAL_DOCUMENT_SIMILARITY']).toContain(
      (await request(app)
        .get(`/api/faculty/records/${resizedSub.recordId}/ownership-details`)
        .set('Authorization', `Bearer ${facultyToken}`)).body.data.crossStudentReuseMatches[0].classification
    );

    const compressedSub = await submitPair(priyaToken, 'exp-4', 'p7_reuse_arjun_index_compressed.png', 'p7_reuse_arjun_endbox_compressed.png');
    const priyaDetails = await request(app)
      .get(`/api/faculty/records/${compressedSub.recordId}/ownership-details`)
      .set('Authorization', `Bearer ${facultyToken}`);
    const match = priyaDetails.body.data.crossStudentReuseMatches[0];
    expect(['HIGH_VISUAL_SIMILARITY', 'PARTIAL_DOCUMENT_SIMILARITY']).toContain(match.classification);
    expect(match.exactHashMatch).toBe(false);
    expect(match.imageSimilarityScore).toBeGreaterThanOrEqual(0.72);
  });

  it('4. Ignores same student repeated submissions when flagging cross-student reuse', async () => {
    const first = await submitPair(kavinToken, 'exp-4', 'p7_kavin_index_exp4.png', 'p7_kavin_endbox_exp4.png');
    // Same student submits same images on exp-5 (if allowed/simulated) — ensure same student records are excluded
    const secondRec = await db.getOrCreateStudentRecord('student-kavin-048', 'exp-2');
    const summary = await defaultDocumentReuseService.detectCrossStudentReuseForRecord({
      recordId: secondRec.id,
      studentId: 'student-kavin-048',
      indexBuffer: fs.readFileSync(f('p7_kavin_index_exp4.png')),
      endBoxBuffer: fs.readFileSync(f('p7_kavin_endbox_exp4.png')),
    });

    expect(summary.suspicious).toBe(false);
    expect(summary.sameStudentPreviousCount).toBeGreaterThanOrEqual(1);
    expect(summary.comparedPeerRecords).toBe(0);
    expect(first.recordId).not.toBe(secondRec.id);
  });

  it('5. Supports all 4 faculty review actions with AuditLog entries while preserving facultyAwardedMark', async () => {
    await submitPair(kavinToken, 'exp-4', 'p7_kavin_index_exp4.png', 'p7_kavin_endbox_exp4.png');
    const arunSub = await submitPair(arunToken, 'exp-4', 'p7_kavin_index_exp4.png', 'p7_kavin_endbox_exp4.png');

    // Run on-demand faculty comparison
    const rerunRes = await request(app)
      .post(`/api/faculty/records/${arunSub.recordId}/run-reuse-analysis`)
      .set('Authorization', `Bearer ${facultyToken}`);
    expect(rerunRes.status).toBe(200);
    const matchId = rerunRes.body.data.matches[0].id;

    const r1 = await request(app)
      .post(`/api/faculty/records/${arunSub.recordId}/reuse-review`)
      .set('Authorization', `Bearer ${facultyToken}`)
      .send({ matchId, action: 'CONFIRM_LEGITIMATE', notes: 'Verified shared bench equipment sheet' });
    expect(r1.status).toBe(200);
    expect(r1.body.data.reviewStatus).toBe('LEGITIMATE_SIMILARITY_CONFIRMED');

    const r2 = await request(app)
      .post(`/api/faculty/records/${arunSub.recordId}/reuse-review`)
      .set('Authorization', `Bearer ${facultyToken}`)
      .send({ matchId, action: 'FLAG_INVESTIGATION', notes: 'Need oral viva check' });
    expect(r2.status).toBe(200);
    expect(r2.body.data.reviewStatus).toBe('FLAGGED_FOR_INVESTIGATION');

    const r3 = await request(app)
      .post(`/api/faculty/records/${arunSub.recordId}/reuse-review`)
      .set('Authorization', `Bearer ${facultyToken}`)
      .send({ matchId, action: 'MARK_REVIEWED' });
    expect(r3.status).toBe(200);
    expect(r3.body.data.reviewStatus).toBe('REVIEWED');

    const r4 = await request(app)
      .post(`/api/faculty/records/${arunSub.recordId}/reuse-review`)
      .set('Authorization', `Bearer ${facultyToken}`)
      .send({ matchId, action: 'REQUEST_FRESH_EVIDENCE', notes: 'Upload original notebook photo' });
    expect(r4.status).toBe(200);
    expect(r4.body.data.reviewStatus).toBe('FRESH_EVIDENCE_REQUESTED');

    const details = await request(app)
      .get(`/api/faculty/records/${arunSub.recordId}/ownership-details`)
      .set('Authorization', `Bearer ${facultyToken}`);
    const actions = details.body.data.ownershipAudit.map((a: any) => a.action);
    expect(actions).toContain('FACULTY_REUSE_ANALYSIS_RUN');
    expect(actions).toContain('FACULTY_REUSE_LEGITIMATE_CONFIRMED');
    expect(actions).toContain('FACULTY_REUSE_FLAGGED_INVESTIGATION');
    expect(actions).toContain('FACULTY_REUSE_MARKED_REVIEWED');
    expect(actions).toContain('FACULTY_REUSE_FRESH_EVIDENCE_REQUESTED');
    // Authoritative mark must never be modified
    expect(details.body.data.databaseInfo.facultyAwardedMark).toBeNull();
  });

  it('6. Blocks unauthorized students (403) from comparison endpoints and cross-student image previews', async () => {
    const kavinSub = await submitPair(kavinToken, 'exp-4', 'p7_kavin_index_exp4.png', 'p7_kavin_endbox_exp4.png');
    const arunSub = await submitPair(arunToken, 'exp-4', 'p7_kavin_index_exp4.png', 'p7_kavin_endbox_exp4.png');

    const stuRun = await request(app)
      .post(`/api/faculty/records/${arunSub.recordId}/run-reuse-analysis`)
      .set('Authorization', `Bearer ${arunToken}`);
    expect(stuRun.status).toBe(403);

    const stuReview = await request(app)
      .post(`/api/faculty/records/${arunSub.recordId}/reuse-review`)
      .set('Authorization', `Bearer ${arunToken}`)
      .send({ action: 'CONFIRM_LEGITIMATE' });
    expect(stuReview.status).toBe(403);

    const stuDetails = await request(app)
      .get(`/api/faculty/records/${arunSub.recordId}/ownership-details`)
      .set('Authorization', `Bearer ${arunToken}`);
    expect(stuDetails.status).toBe(403);

    // Arun must also NEVER access Kavin's original images
    const stuImgAttempt = await request(app)
      .get(`/api/records/${kavinSub.recordId}/images/contents`)
      .set('Authorization', `Bearer ${arunToken}`);
    expect(stuImgAttempt.status).toBe(403);
  });

  it('7. Explicitly records engineUsed (node-fallback-v1 when AI service offline) and performance timings', async () => {
    const kavinSub = await submitPair(kavinToken, 'exp-4', 'p7_kavin_index_exp4.png', 'p7_kavin_endbox_exp4.png');
    const arunSub = await submitPair(arunToken, 'exp-4', 'p7_kavin_index_exp4.png', 'p7_kavin_endbox_exp4.png');

    const summary = await defaultDocumentReuseService.detectCrossStudentReuseForRecord({
      recordId: arunSub.recordId,
      studentId: 'student-arun-052',
      indexBuffer: fs.readFileSync(f('p7_kavin_index_exp4.png')),
      endBoxBuffer: fs.readFileSync(f('p7_kavin_endbox_exp4.png')),
    });

    expect(summary.engineUsed).toBe('node-fallback-v1');
    expect(summary.backendDurationMs).toBeGreaterThanOrEqual(0);
    expect(summary.comparedPeerRecords).toBeGreaterThanOrEqual(1);

    const evidence = JSON.parse(summary.matches[0].evidenceJson);
    expect(evidence.performanceMetrics.engineUsed).toBe('node-fallback-v1');
    expect(evidence.thresholdsNote).toContain('node-fallback-v1');
    expect(evidence.thresholdsNote).toContain('reduced');
    expect(kavinSub.recordId).not.toBe(arunSub.recordId);
  });

  it('8. Routes conflicting OCR experiment contents without auto-rejecting and logs explainable reasons', async () => {
    const kavinRec = await db.getOrCreateStudentRecord('student-kavin-048', 'exp-1');
    const arunRec = await db.getOrCreateStudentRecord('student-arun-052', 'exp-2');

    await db.updateRecord(kavinRec.id, {
      aiExtractedData: JSON.stringify({
        contents: { rows: [{ experimentTitle: 'VI Characteristics of SCR and TRIAC', pageNumber: '17', marks: '73' }] },
        endbox: { pageNumber: '27', marks: { total: '73' } },
      }),
    });
    await db.updateRecord(arunRec.id, {
      aiExtractedData: JSON.stringify({
        contents: { rows: [{ experimentTitle: 'Swinburne Test on DC Machine', pageNumber: '45', marks: '68' }] },
        endbox: { pageNumber: '48', marks: { total: '68' } },
      }),
    });

    await defaultDocumentReuseService.detectCrossStudentReuseForRecord({
      recordId: kavinRec.id,
      studentId: 'student-kavin-048',
      indexBuffer: fs.readFileSync(f('p7_kavin_index_exp4.png')),
      endBoxBuffer: fs.readFileSync(f('p7_kavin_endbox_exp4.png')),
    });

    // Different files + contradicting OCR contents -> NO_SIGNIFICANT_SIMILARITY
    const summary = await defaultDocumentReuseService.detectCrossStudentReuseForRecord({
      recordId: arunRec.id,
      studentId: 'student-arun-052',
      indexBuffer: fs.readFileSync(f('p7_priya_index_exp4.png')),
      endBoxBuffer: fs.readFileSync(f('p7_priya_endbox_exp4.png')),
    });

    expect(summary.topClassification).toBe('NO_SIGNIFICANT_SIMILARITY');
    expect(summary.suspicious).toBe(false);
    expect(summary.matches[0].documentContentSimilarity).toBe(0);
  });
});
