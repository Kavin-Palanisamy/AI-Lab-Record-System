import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import path from 'path';
import fs from 'fs';
import { createApp } from '../app.js';
import { db } from '../prisma/db.js';
import { defaultStorageService } from '../services/storageService.js';

const docsDir = path.resolve(process.cwd(), '../docs/demo-docs');
const f = (name: string) => path.join(docsDir, name);

describe('Phase 2 & Phase 3: Real Image Upload & Persistent Storage Workflow', () => {
  let app: any;
  let kavinToken: string;
  let testExpId: string;
  let createdRecordId: string;
  let savedContentsPath: string;
  let savedEndBoxPath: string;

  beforeAll(async () => {
    app = createApp();
    db.resetMemoryStore();

    // 1. Authenticate Kavin
    const loginRes = await request(app)
      .post('/api/auth/student/login')
      .send({
        registerNumber: '048',
        password: 'Password123!',
      });

    expect(loginRes.status).toBe(200);
    expect(loginRes.body.success).toBe(true);
    kavinToken = loginRes.body.data.token;

    // 2. Fetch syllabus experiment 4
    const expRes = await request(app)
      .get('/api/student/experiments')
      .set('Authorization', `Bearer ${kavinToken}`);

    expect(expRes.status).toBe(200);
    const exp4 = expRes.body.data.find((e: any) => e.experimentNumber === 4);
    expect(exp4).toBeDefined();
    testExpId = exp4.id;
  });

  it('TEST 1: Upload valid contents.png and endbox.png to analyzeExperimentSubmission', async () => {
    const indexImgPath = f('p7_kavin_index_exp4.png');
    const endBoxImgPath = f('p7_kavin_endbox_exp4.png');

    expect(fs.existsSync(indexImgPath)).toBe(true);
    expect(fs.existsSync(endBoxImgPath)).toBe(true);

    const res = await request(app)
      .post(`/api/student/experiments/${testExpId}/analyze`)
      .set('Authorization', `Bearer ${kavinToken}`)
      .attach('image1', fs.readFileSync(indexImgPath), 'kavin_exp4_index.png')
      .attach('image2', fs.readFileSync(endBoxImgPath), 'kavin_exp4_endbox.png');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.imagePath).toBeDefined();
    expect(res.body.data.endBoxImagePath).toBeDefined();
    expect(res.body.data.imagePath).toMatch(/^\/submissions\/student-kavin-048\//);
    expect(res.body.data.endBoxImagePath).toMatch(/^\/submissions\/student-kavin-048\//);

    savedContentsPath = res.body.data.imagePath;
    savedEndBoxPath = res.body.data.endBoxImagePath;
  });

  it('TEST 2: Check storage directory – Both image files physically exist on disk', () => {
    expect(savedContentsPath).toBeDefined();
    expect(savedEndBoxPath).toBeDefined();

    // Check physical existence via storageService
    const contentsExists = defaultStorageService.filePhysicalExists(savedContentsPath);
    const endBoxExists = defaultStorageService.filePhysicalExists(savedEndBoxPath);

    expect(contentsExists).toBe(true);
    expect(endBoxExists).toBe(true);

    // Verify absolute file paths on filesystem
    const contentsAbsPath = defaultStorageService.resolvePath(savedContentsPath);
    const endBoxAbsPath = defaultStorageService.resolvePath(savedEndBoxPath);

    expect(fs.existsSync(contentsAbsPath)).toBe(true);
    expect(fs.existsSync(endBoxAbsPath)).toBe(true);

    const contentsStat = fs.statSync(contentsAbsPath);
    const endBoxStat = fs.statSync(endBoxAbsPath);

    expect(contentsStat.size).toBeGreaterThan(0);
    expect(endBoxStat.size).toBeGreaterThan(0);
  });

  it('TEST 3: Check database – Submission record and both image paths exist at runtime', async () => {
    const recRes = await request(app)
      .get('/api/student/records')
      .set('Authorization', `Bearer ${kavinToken}`);

    expect(recRes.status).toBe(200);
    const record = recRes.body.data.find((r: any) => r.experimentId === testExpId);

    expect(record).toBeDefined();
    createdRecordId = record.id;
    expect(record.imagePath).toBe(savedContentsPath);
    expect(record.endBoxImagePath).toBe(savedEndBoxPath);
  });

  it('TEST 4: Finalize submission – Preserves two-step workflow without overwriting', async () => {
    const submitRes = await request(app)
      .post(`/api/student/experiments/${testExpId}/submit`)
      .set('Authorization', `Bearer ${kavinToken}`);

    expect(submitRes.status).toBe(200);
    expect(submitRes.body.success).toBe(true);
    expect(submitRes.body.data.submissionTimestamp).toBeDefined();
    expect(submitRes.body.data.imagePath).toBe(savedContentsPath);
    expect(submitRes.body.data.endBoxImagePath).toBe(savedEndBoxPath);
  });

  it('TEST 5: Restart the backend (new app instance) – Confirm files still exist on disk', () => {
    // Re-initialize fresh Express app instance
    const freshApp = createApp();
    expect(freshApp).toBeDefined();

    // Verify the previously written physical files on disk remain completely intact
    const contentsExistsAfterRestart = defaultStorageService.filePhysicalExists(savedContentsPath);
    const endBoxExistsAfterRestart = defaultStorageService.filePhysicalExists(savedEndBoxPath);

    expect(contentsExistsAfterRestart).toBe(true);
    expect(endBoxExistsAfterRestart).toBe(true);

    const contentsAbsPath = defaultStorageService.resolvePath(savedContentsPath);
    const endBoxAbsPath = defaultStorageService.resolvePath(savedEndBoxPath);

    expect(fs.existsSync(contentsAbsPath)).toBe(true);
    expect(fs.existsSync(endBoxAbsPath)).toBe(true);
  });

  it('TEST 6: Failure Handling – Reject submission if only one image is uploaded', async () => {
    const indexImgPath = f('p7_kavin_index_exp4.png');

    const res = await request(app)
      .post(`/api/student/experiments/${testExpId}/analyze`)
      .set('Authorization', `Bearer ${kavinToken}`)
      .attach('image1', fs.readFileSync(indexImgPath), 'kavin_only_one.png');

    expect(res.status).toBe(422);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe('MISSING_IMAGES');
  });

  it('TEST 7: Failure Handling – Reject submission if uploaded image is empty (0 bytes)', async () => {
    const emptyBuffer = Buffer.alloc(0);

    const res = await request(app)
      .post(`/api/student/experiments/${testExpId}/analyze`)
      .set('Authorization', `Bearer ${kavinToken}`)
      .attach('image1', emptyBuffer, 'empty_index.png')
      .attach('image2', emptyBuffer, 'empty_endbox.png');

    expect(res.status).toBe(422);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe('EMPTY_IMAGE_FILE');
  });

  it('TEST 8: Failure Handling – Reject non-image file formats (e.g. text/pdf)', async () => {
    const textBuffer = Buffer.from('This is a text file, not a laboratory record image.');

    const res = await request(app)
      .post(`/api/student/experiments/${testExpId}/analyze`)
      .set('Authorization', `Bearer ${kavinToken}`)
      .attach('image1', textBuffer, 'malicious.txt')
      .attach('image2', textBuffer, 'malicious.pdf');

    expect(res.status).toBe(422);
    expect(res.body.success).toBe(false);
  });

  it('TEST 9: Prevent accidental overwrite – Locked records cannot be re-analyzed or modified', async () => {
    // Lock the record
    await db.updateRecord(createdRecordId, { isLocked: true });

    const indexImgPath = f('p7_kavin_index_exp4.png');
    const endBoxImgPath = f('p7_kavin_endbox_exp4.png');

    const res = await request(app)
      .post(`/api/student/experiments/${testExpId}/analyze`)
      .set('Authorization', `Bearer ${kavinToken}`)
      .attach('image1', fs.readFileSync(indexImgPath), 'kavin_exp4_index.png')
      .attach('image2', fs.readFileSync(endBoxImgPath), 'kavin_exp4_endbox.png');

    expect(res.status).toBe(422);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe('RECORD_LOCKED');
  });
});
