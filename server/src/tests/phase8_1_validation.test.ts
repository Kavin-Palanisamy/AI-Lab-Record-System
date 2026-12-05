/**
 * Phase 8.1: Real-World Validation, Template vs Ink Separation & Fallback Transparency Tests
 *
 * Tests:
 *  - Explicit engine identification & transparency between opencv-phash-v2 vs node-fallback-v1
 *  - Shared printed notebook template coincidence with diverging ink -> NO_SIGNIFICANT_SIMILARITY
 *  - Rephotographed & perspective-warped ink-corroborated document -> HIGH_VISUAL_SIMILARITY routed to MANUAL_REVIEW
 *  - Blank / low-ink upload -> INSUFFICIENT_EVIDENCE
 *  - Performance telemetry (backendDurationMs, fingerprintDurationMs, openCvCompareDurationMs, comparisonsCount)
 *  - Security & privacy preserved across faculty/student roles
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import path from 'path';
import { createApp } from '../app.js';
import { db } from '../prisma/db.js';
import { defaultDocumentReuseService, DocumentReuseService } from '../services/documentReuseService.js';
import { defaultWriterVerificationService } from '../services/writerVerificationService.js';
import { defaultStorageService } from '../services/storageService.js';

const app = createApp();
const docsDir = path.resolve(process.cwd(), '../docs/demo-docs');
const f = (name: string) => path.join(docsDir, name);

describe('Phase 8.1: False Positive Reduction, Ink Corroboration & Performance Telemetry', () => {
  let kavinToken: string;
  let arunToken: string;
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

    facultyToken = (await request(app)
      .post('/api/auth/faculty/login')
      .send({ email: 'faculty@college.edu', password: 'Password123!' })).body.data.token;
  });

  afterEach(() => {
    delete process.env.ENABLE_REAL_REUSE_IN_TEST;
    vi.restoreAllMocks();
  });

  it('1. Explicitly tags node-fallback-v1 and does not masquerade fallback as OpenCV precision', async () => {
    const rec1 = await db.getOrCreateStudentRecord('student-kavin-048', 'exp-4');
    const summary = await defaultDocumentReuseService.detectCrossStudentReuseForRecord({
      recordId: rec1.id,
      studentId: 'student-kavin-048',
      indexBuffer: fs.readFileSync(f('p7_kavin_index_exp4.png')),
      endBoxBuffer: fs.readFileSync(f('p7_kavin_endbox_exp4.png')),
    });

    expect(summary.engineUsed).toBe('node-fallback-v1');
    expect(typeof summary.backendDurationMs).toBe('number');
    expect(summary.matches[0].classification).toBe('INSUFFICIENT_EVIDENCE');
    const ev = JSON.parse(summary.matches[0].evidenceJson);
    expect(ev.performanceMetrics.engineUsed).toBe('node-fallback-v1');
    expect(ev.thresholdsNote).toContain('node-fallback-v1');
  });

  it('2. Suppresses printed-template-only coincidence into NO_SIGNIFICANT_SIMILARITY when OpenCV reports low ink overlap', async () => {
    process.env.ENABLE_REAL_REUSE_IN_TEST = 'true';

    // Mock OpenCV FastAPI returning shared table grid (0.94) but distinct handwritten ink (0.28) & 0 regions
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
      const url = String(input);
      if (url.includes('/reuse/fingerprint')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              provider: 'opencv-phash-v2',
              exactSha256: 'mock',
              width: 800,
              height: 1100,
              orientationDeg: 0,
              aHash: 'aaaa111122223333',
              dHash: 'bbbb111122223333',
              pHash: 'cccc111122223333',
              spatialVector: Array(64).fill(0.125),
              layoutSignature: Array(32).fill(0.176),
              handwritingVector: Array(96).fill(0.1),
              layoutMeta: { interiorInkCoverage: 0.045 },
              processingMs: 18.4,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/reuse/compare-paths')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              bestRotationDeg: 0,
              perspectiveAligned: true,
              perspectiveInliers: 8,
              perceptualHashSimilarity: 0.91,
              printedTemplateSimilarity: 0.94,
              inkOverlapSimilarity: 0.28,
              inkTightSimilarity: 0.14,
              inkOrbMatchScore: 0.03,
              inkOrbGoodMatches: 1,
              cropTemplateSimilarity: 0.17,
              meanLocalPatchSimilarity: 0.22,
              orbMatchScore: 0.03,
              orbGoodMatches: 1,
              combinedRegionSimilarity: 0.28,
              matchedRegions: [],
              processingMs: 29.2,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    });

    const svc = new DocumentReuseService();
    const kavinRec = await db.getOrCreateStudentRecord('student-kavin-048', 'exp-4');
    const savedK = await defaultStorageService.saveSubmissionPair({
      studentId: 'student-kavin-048',
      recordId: kavinRec.id,
      contentsBuffer: fs.readFileSync(f('p7_kavin_index_exp4.png')),
      contentsOriginalName: 'k_idx.png',
      contentsMimeType: 'image/png',
      endBoxBuffer: fs.readFileSync(f('p7_kavin_endbox_exp4.png')),
      endBoxOriginalName: 'k_eb.png',
      endBoxMimeType: 'image/png',
    });
    await db.updateRecord(kavinRec.id, {
      imagePath: savedK.contentsRelativePath,
      endBoxImagePath: savedK.endBoxRelativePath,
    });
    await svc.detectCrossStudentReuseForRecord({
      recordId: kavinRec.id,
      studentId: 'student-kavin-048',
      indexBuffer: Buffer.from('kavin-unique-image-bytes-A'.repeat(20)),
      endBoxBuffer: Buffer.from('kavin-unique-endbox-bytes-A'.repeat(20)),
      indexAbsPath: defaultStorageService.resolvePath(savedK.contentsRelativePath),
      endBoxAbsPath: defaultStorageService.resolvePath(savedK.endBoxRelativePath),
    });

    const arunRec = await db.getOrCreateStudentRecord('student-arun-052', 'exp-4');
    const savedA = await defaultStorageService.saveSubmissionPair({
      studentId: 'student-arun-052',
      recordId: arunRec.id,
      contentsBuffer: fs.readFileSync(f('p7_arun_index_exp4.png')),
      contentsOriginalName: 'a_idx.png',
      contentsMimeType: 'image/png',
      endBoxBuffer: fs.readFileSync(f('p7_arun_endbox_exp4.png')),
      endBoxOriginalName: 'a_eb.png',
      endBoxMimeType: 'image/png',
    });
    await db.updateRecord(arunRec.id, {
      imagePath: savedA.contentsRelativePath,
      endBoxImagePath: savedA.endBoxRelativePath,
    });
    const arunSummary = await svc.detectCrossStudentReuseForRecord({
      recordId: arunRec.id,
      studentId: 'student-arun-052',
      indexBuffer: Buffer.from('arun-different-writing-bytes-B'.repeat(20)),
      endBoxBuffer: Buffer.from('arun-different-endbox-bytes-B'.repeat(20)),
      indexAbsPath: defaultStorageService.resolvePath(savedA.contentsRelativePath),
      endBoxAbsPath: defaultStorageService.resolvePath(savedA.endBoxRelativePath),
    });
    await defaultStorageService.deleteFiles([
      savedK.contentsRelativePath, savedK.endBoxRelativePath,
      savedA.contentsRelativePath, savedA.endBoxRelativePath,
    ]);

    expect(arunSummary.engineUsed).toBe('opencv-phash-v2');
    expect(arunSummary.topClassification).toBe('NO_SIGNIFICANT_SIMILARITY');
    expect(arunSummary.suspicious).toBe(false);
    expect(arunSummary.matches[0].reasonsJson).toContain('Shared printed lab notebook template/table borders');
    expect(arunSummary.matches[0].imageSimilarityScore).toBeLessThan(0.72);
    expect(arunSummary.matches[0].layoutStructureSimilarity).toBeGreaterThanOrEqual(0.90);
  });

  it('3. Flags INSUFFICIENT_EVIDENCE when OpenCV detects a blank/empty page lacking interior ink', async () => {
    process.env.ENABLE_REAL_REUSE_IN_TEST = 'true';

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            provider: 'opencv-phash-v2',
            exactSha256: 'blank',
            width: 800,
            height: 1100,
            orientationDeg: 0,
            aHash: '0000000000000000',
            dHash: '0000000000000000',
            pHash: '0000000000000000',
            spatialVector: Array(64).fill(0),
            layoutSignature: Array(32).fill(0),
            handwritingVector: Array(96).fill(0),
            layoutMeta: { interiorInkCoverage: 0.001 },
            processingMs: 11.0,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const svc = new DocumentReuseService();
    const rec = await db.getOrCreateStudentRecord('student-kavin-048', 'exp-4');
    const summary = await svc.detectCrossStudentReuseForRecord({
      recordId: rec.id,
      studentId: 'student-kavin-048',
      indexBuffer: Buffer.from('blank-paper-page-image'.repeat(15)),
    });

    expect(summary.topClassification).toBe('INSUFFICIENT_EVIDENCE');
    expect(summary.suspicious).toBe(false);
    expect(summary.matches[0].reasonsJson).toContain('insufficient readable interior ink');
  });

  it('4. Detects rephotographed ink-corroborated reuse as HIGH_VISUAL_SIMILARITY without auto-rejecting and records timing metrics', async () => {
    process.env.ENABLE_REAL_REUSE_IN_TEST = 'true';

    let callIdx = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
      const url = String(input);
      if (url.includes('/reuse/fingerprint')) {
        callIdx++;
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              provider: 'opencv-phash-v2',
              exactSha256: `sha-${callIdx}`,
              width: 800,
              height: 1100,
              orientationDeg: 0,
              aHash: 'ffff111122223333',
              dHash: 'eeee111122223333',
              pHash: 'dddd111122223333',
              spatialVector: Array(64).fill(0.125),
              layoutSignature: Array(32).fill(0.176),
              handwritingVector: Array(96).fill(0.102),
              layoutMeta: { interiorInkCoverage: 0.06 },
              processingMs: 16.5,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('/reuse/compare-paths')) {
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              bestRotationDeg: 0,
              perspectiveAligned: true,
              perspectiveInliers: 48,
              perceptualHashSimilarity: 0.96,
              printedTemplateSimilarity: 0.89,
              inkOverlapSimilarity: 0.93,
              inkTightSimilarity: 0.82,
              inkOrbMatchScore: 0.85,
              inkOrbGoodMatches: 92,
              cropTemplateSimilarity: 0.95,
              meanLocalPatchSimilarity: 0.89,
              orbMatchScore: 0.85,
              orbGoodMatches: 92,
              combinedRegionSimilarity: 0.96,
              matchedRegions: [
                { label: 'Ink R1C2', similarity: 0.91, inkDice: 0.88, boxCurrent: [0.25, 0, 0.5, 0.25], boxMatched: [0.26, 0.01, 0.51, 0.26] },
                { label: 'Ink R2C2', similarity: 0.89, inkDice: 0.85, boxCurrent: [0.25, 0.25, 0.5, 0.5], boxMatched: [0.26, 0.26, 0.51, 0.51] },
                { label: 'Ink R3C2', similarity: 0.90, inkDice: 0.86, boxCurrent: [0.25, 0.5, 0.5, 0.75], boxMatched: [0.26, 0.51, 0.51, 0.76] },
              ],
              processingMs: 34.0,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    });

    const svc = new DocumentReuseService();
    const kavinRec = await db.getOrCreateStudentRecord('student-kavin-048', 'exp-4');
    const savedK = await defaultStorageService.saveSubmissionPair({
      studentId: 'student-kavin-048',
      recordId: kavinRec.id,
      contentsBuffer: fs.readFileSync(f('p7_kavin_index_exp4.png')),
      contentsOriginalName: 'k_idx2.png',
      contentsMimeType: 'image/png',
      endBoxBuffer: fs.readFileSync(f('p7_kavin_endbox_exp4.png')),
      endBoxOriginalName: 'k_eb2.png',
      endBoxMimeType: 'image/png',
    });
    await db.updateRecord(kavinRec.id, {
      imagePath: savedK.contentsRelativePath,
      endBoxImagePath: savedK.endBoxRelativePath,
    });
    await svc.detectCrossStudentReuseForRecord({
      recordId: kavinRec.id,
      studentId: 'student-kavin-048',
      indexBuffer: Buffer.from('kavin-original-photo-bytes'.repeat(20)),
      indexAbsPath: defaultStorageService.resolvePath(savedK.contentsRelativePath),
    });

    const arunRec = await db.getOrCreateStudentRecord('student-arun-052', 'exp-4');
    const savedA = await defaultStorageService.saveSubmissionPair({
      studentId: 'student-arun-052',
      recordId: arunRec.id,
      contentsBuffer: fs.readFileSync(f('p7_arun_index_exp4.png')),
      contentsOriginalName: 'a_idx2.png',
      contentsMimeType: 'image/png',
      endBoxBuffer: fs.readFileSync(f('p7_arun_endbox_exp4.png')),
      endBoxOriginalName: 'a_eb2.png',
      endBoxMimeType: 'image/png',
    });
    await db.updateRecord(arunRec.id, {
      imagePath: savedA.contentsRelativePath,
      endBoxImagePath: savedA.endBoxRelativePath,
    });
    const summary = await svc.detectCrossStudentReuseForRecord({
      recordId: arunRec.id,
      studentId: 'student-arun-052',
      indexBuffer: Buffer.from('arun-rephotographed-copy-bytes'.repeat(20)),
      indexAbsPath: defaultStorageService.resolvePath(savedA.contentsRelativePath),
    });
    await defaultStorageService.deleteFiles([
      savedK.contentsRelativePath, savedK.endBoxRelativePath,
      savedA.contentsRelativePath, savedA.endBoxRelativePath,
    ]);

    expect(summary.engineUsed).toBe('opencv-phash-v2');
    expect(summary.topClassification).toBe('HIGH_VISUAL_SIMILARITY');
    expect(summary.suspicious).toBe(true);
    expect(summary.comparedPeerRecords).toBe(1);
    expect(summary.openCvCompareDurationMs).toBeGreaterThan(0);
    expect(summary.matches[0].reviewStatus).toBe('PENDING_REVIEW');
  });

  it('5. Enforces strict 403 and privacy separation on faculty reuse endpoints', async () => {
    const facRes = await request(app)
      .get('/api/faculty/ownership-statistics')
      .set('Authorization', `Bearer ${facultyToken}`);
    expect(facRes.status).toBe(200);

    const kavinRec = await db.getOrCreateStudentRecord('student-kavin-048', 'exp-4');
    const stuAttempt = await request(app)
      .post(`/api/faculty/records/${kavinRec.id}/run-reuse-analysis`)
      .set('Authorization', `Bearer ${arunToken}`);
    expect(stuAttempt.status).toBe(403);
  });
});
