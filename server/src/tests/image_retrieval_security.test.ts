import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import path from 'path';
import fs from 'fs';
import { createApp } from '../app.js';
import { db } from '../prisma/db.js';
import { defaultStorageService } from '../services/storageService.js';
import { generateToken } from '../utils/token.js';

const docsDir = path.resolve(process.cwd(), '../docs/demo-docs');
const f = (name: string) => path.join(docsDir, name);

describe('Phase 4: Secure Image Retrieval & Authorization Security', () => {
  let app: any;
  let kavinToken: string;
  let arjunToken: string;
  let authorizedFacultyToken: string;
  let sameDeptColleagueToken: string;
  let mechFacultyToken: string;
  let eceFacultyToken: string;

  let kavinRecordId: string;
  let contentsBuffer: Buffer;
  let endBoxBuffer: Buffer;
  let missingPathRecordId: string;
  let missingFileRecordId: string;
  let traversalRecordId: string;

  beforeAll(async () => {
    app = createApp();
    db.resetMemoryStore();

    // 1. Login Kavin (student 048)
    const kavinLogin = await request(app)
      .post('/api/auth/student/login')
      .send({ registerNumber: '048', password: 'Password123!' });
    expect(kavinLogin.status).toBe(200);
    kavinToken = kavinLogin.body.data.token;

    // 2. Login Arjun (student 052)
    const arjunLogin = await request(app)
      .post('/api/auth/student/login')
      .send({ registerNumber: '052', password: 'Password123!' });
    expect(arjunLogin.status).toBe(200);
    arjunToken = arjunLogin.body.data.token;

    // 3. Login Dr. Raman (assigned EEE faculty)
    const facLogin = await request(app)
      .post('/api/auth/faculty/login')
      .send({ email: 'faculty@college.edu', password: 'Password123!' });
    expect(facLogin.status).toBe(200);
    authorizedFacultyToken = facLogin.body.data.token;

    // 4. Generate colleague EEE faculty & other-department faculty tokens
    sameDeptColleagueToken = generateToken({
      id: 'faculty-eee-colleague-002',
      role: 'FACULTY',
      email: 'siva.eee@college.edu',
      name: 'Prof. Siva (EEE)',
      department: 'EEE',
    });

    mechFacultyToken = generateToken({
      id: 'faculty-mech-003',
      role: 'FACULTY',
      email: 'kumar.mech@college.edu',
      name: 'Prof. Kumar (Mech)',
      department: 'Department of Mechanical Engineering',
    });

    eceFacultyToken = generateToken({
      id: 'faculty-ece-004',
      role: 'FACULTY',
      email: 'anitha.ece@college.edu',
      name: 'Prof. Anitha (ECE)',
      department: 'Department of Electronics and Communication Engineering',
    });

    // 5. Upload real image pair for Kavin on Experiment 4
    const expRes = await request(app)
      .get('/api/student/experiments')
      .set('Authorization', `Bearer ${kavinToken}`);
    expect(expRes.status).toBe(200);
    const exp4 = expRes.body.data.find((e: any) => e.experimentNumber === 4);
    expect(exp4).toBeDefined();

    contentsBuffer = fs.readFileSync(f('p7_kavin_index_exp4.png'));
    endBoxBuffer = fs.readFileSync(f('p7_kavin_endbox_exp4.png'));

    const analyzeRes = await request(app)
      .post(`/api/student/experiments/${exp4.id}/analyze`)
      .set('Authorization', `Bearer ${kavinToken}`)
      .attach('image1', contentsBuffer, 'kavin_exp4_index.png')
      .attach('image2', endBoxBuffer, 'kavin_exp4_endbox.png');

    expect(analyzeRes.status).toBe(200);
    expect(analyzeRes.body.data.imagePath).toBeDefined();
    expect(analyzeRes.body.data.endBoxImagePath).toBeDefined();

    const recRes = await request(app)
      .get('/api/student/records')
      .set('Authorization', `Bearer ${kavinToken}`);
    const kavinRec = recRes.body.data.find((r: any) => r.experimentId === exp4.id);
    expect(kavinRec).toBeDefined();
    kavinRecordId = kavinRec.id;

    // 6. Prepare synthetic records for edge-case retrieval tests (missing DB path, missing disk file, traversal DB path)
    const missingPathRec = await db.createLabRecord({
      studentId: 'student-kavin-048',
      experimentId: 'exp-1',
      labSessionId: 'session-11',
      uniqueRecordCode: `REC-TEST-MISSING-PATH-${Date.now()}`,
      qrToken: `QR-TEST-MISSING-PATH-${Date.now()}`,
    });
    missingPathRecordId = missingPathRec.id;

    const missingFileRec = await db.createLabRecord({
      studentId: 'student-kavin-048',
      experimentId: 'exp-2',
      labSessionId: 'session-10',
      uniqueRecordCode: `REC-TEST-MISSING-FILE-${Date.now()}`,
      qrToken: `QR-TEST-MISSING-FILE-${Date.now()}`,
    });
    await db.updateRecord(missingFileRec.id, {
      imagePath: '/submissions/student-kavin-048/missing-record/does_not_exist_contents.png',
      endBoxImagePath: '/submissions/student-kavin-048/missing-record/does_not_exist_endbox.png',
    });
    missingFileRecordId = missingFileRec.id;

    const traversalRec = await db.createLabRecord({
      studentId: 'student-kavin-048',
      experimentId: 'exp-3',
      labSessionId: 'session-12',
      uniqueRecordCode: `REC-TEST-TRAVERSAL-${Date.now()}`,
      qrToken: `QR-TEST-TRAVERSAL-${Date.now()}`,
    });
    await db.updateRecord(traversalRec.id, {
      imagePath: '../../package.json',
      endBoxImagePath: '/submissions/../../../etc/passwd',
    });
    traversalRecordId = traversalRec.id;
  });

  it('1. Student retrieves their own contents image (200 OK + binary stream + security headers)', async () => {
    const res = await request(app)
      .get(`/api/records/${kavinRecordId}/images/contents`)
      .set('Authorization', `Bearer ${kavinToken}`);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toContain('private');
    expect(res.headers['cache-control']).toContain('no-store');
    expect(Buffer.isBuffer(res.body)).toBe(true);
    expect(res.body.equals(contentsBuffer)).toBe(true);
  });

  it('2. Student retrieves their own endbox image (200 OK + binary stream + security headers)', async () => {
    const res = await request(app)
      .get(`/api/records/${kavinRecordId}/images/endbox`)
      .set('Authorization', `Bearer ${kavinToken}`);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toContain('private');
    expect(res.headers['cache-control']).toContain('no-store');
    expect(Buffer.isBuffer(res.body)).toBe(true);
    expect(res.body.equals(endBoxBuffer)).toBe(true);
  });

  it('3. Student tries to retrieve another student\'s image (403 Forbidden, ignores spoofed studentId query)', async () => {
    const resContents = await request(app)
      .get(`/api/records/${kavinRecordId}/images/contents?studentId=student-kavin-048`)
      .set('Authorization', `Bearer ${arjunToken}`);

    expect(resContents.status).toBe(403);

    const resEndBox = await request(app)
      .get(`/api/records/${kavinRecordId}/images/endbox`)
      .set('Authorization', `Bearer ${arjunToken}`);

    expect(resEndBox.status).toBe(403);
  });

  it('4. Unauthenticated user tries to retrieve an image (401 Unauthorized) and static /submissions is blocked', async () => {
    const resContents = await request(app).get(`/api/records/${kavinRecordId}/images/contents`);
    expect(resContents.status).toBe(401);

    const resEndBox = await request(app).get(`/api/records/${kavinRecordId}/images/endbox`);
    expect(resEndBox.status).toBe(401);

    // Direct static URL probing must not expose private student submission files
    const kavinRec = await db.getRecordById(kavinRecordId);
    const directStatic = await request(app).get(kavinRec!.imagePath!);
    expect([401, 403, 404]).toContain(directStatic.status);
  });

  it('5. Authorized faculty retrieves submission images (200 OK for assigned evaluator & same-dept faculty)', async () => {
    const assignedContents = await request(app)
      .get(`/api/records/${kavinRecordId}/images/contents`)
      .set('Authorization', `Bearer ${authorizedFacultyToken}`);
    expect(assignedContents.status).toBe(200);
    expect(assignedContents.body.equals(contentsBuffer)).toBe(true);

    const assignedEndBox = await request(app)
      .get(`/api/records/${kavinRecordId}/images/endbox`)
      .set('Authorization', `Bearer ${authorizedFacultyToken}`);
    expect(assignedEndBox.status).toBe(200);
    expect(assignedEndBox.body.equals(endBoxBuffer)).toBe(true);

    const colleagueRes = await request(app)
      .get(`/api/records/${kavinRecordId}/images/contents`)
      .set('Authorization', `Bearer ${sameDeptColleagueToken}`);
    expect(colleagueRes.status).toBe(200);
  });

  it('6. Unauthorized faculty retrieves another department\'s image (403 Forbidden)', async () => {
    const mechRes = await request(app)
      .get(`/api/records/${kavinRecordId}/images/contents`)
      .set('Authorization', `Bearer ${mechFacultyToken}`);
    expect(mechRes.status).toBe(403);

    const eceRes = await request(app)
      .get(`/api/records/${kavinRecordId}/images/endbox`)
      .set('Authorization', `Bearer ${eceFacultyToken}`);
    expect(eceRes.status).toBe(403);
  });

  it('7. Requested record does not exist (404 Not Found)', async () => {
    const resContents = await request(app)
      .get('/api/records/non-existent-record-999/images/contents')
      .set('Authorization', `Bearer ${kavinToken}`);
    expect(resContents.status).toBe(404);

    const resEndBox = await request(app)
      .get('/api/records/non-existent-record-999/images/endbox')
      .set('Authorization', `Bearer ${authorizedFacultyToken}`);
    expect(resEndBox.status).toBe(404);
  });

  it('8. Image path is missing in database (404 Not Found)', async () => {
    const resContents = await request(app)
      .get(`/api/records/${missingPathRecordId}/images/contents`)
      .set('Authorization', `Bearer ${kavinToken}`);
    expect(resContents.status).toBe(404);

    const resEndBox = await request(app)
      .get(`/api/records/${missingPathRecordId}/images/endbox`)
      .set('Authorization', `Bearer ${kavinToken}`);
    expect(resEndBox.status).toBe(404);
  });

  it('9. Physical image file is missing on disk (404 Not Found)', async () => {
    const rec = await db.getRecordById(missingFileRecordId);
    expect(rec?.imagePath).toBeTruthy();
    expect(defaultStorageService.filePhysicalExists(rec!.imagePath!)).toBe(false);

    const resContents = await request(app)
      .get(`/api/records/${missingFileRecordId}/images/contents`)
      .set('Authorization', `Bearer ${kavinToken}`);
    expect(resContents.status).toBe(404);

    const resEndBox = await request(app)
      .get(`/api/records/${missingFileRecordId}/images/endbox`)
      .set('Authorization', `Bearer ${authorizedFacultyToken}`);
    expect(resEndBox.status).toBe(404);
  });

  it('10. Malicious path traversal attempt is rejected safely without leaking files', async () => {
    // a) Encoded traversal in URL record ID parameter
    const urlTraversal = await request(app)
      .get('/api/records/..%2f..%2f..%2fetc%2fpasswd/images/contents')
      .set('Authorization', `Bearer ${kavinToken}`);
    expect([400, 403, 404, 422]).toContain(urlTraversal.status);
    expect(JSON.stringify(urlTraversal.body)).not.toContain('root:');

    // b) Traversal stored in DB imagePath / endBoxImagePath
    const dbTraversal1 = await request(app)
      .get(`/api/records/${traversalRecordId}/images/contents`)
      .set('Authorization', `Bearer ${kavinToken}`);
    expect([400, 403, 422]).toContain(dbTraversal1.status);
    expect(JSON.stringify(dbTraversal1.body)).not.toContain('dependencies');

    const dbTraversal2 = await request(app)
      .get(`/api/records/${traversalRecordId}/images/endbox`)
      .set('Authorization', `Bearer ${kavinToken}`);
    expect([400, 403, 422]).toContain(dbTraversal2.status);

    // c) Traversal via /uploads static route attempting to read /submissions
    const staticTraversal = await request(app).get('/uploads/..%2fsubmissions/student-kavin-048/test.png');
    expect([400, 403, 404]).toContain(staticTraversal.status);
  });
});
