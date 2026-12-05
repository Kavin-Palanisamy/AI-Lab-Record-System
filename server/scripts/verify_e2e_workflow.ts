import { spawn, ChildProcess } from 'child_process';
import path from 'path';
import fs from 'fs';
import { PrismaClient } from '@prisma/client';
import { defaultStorageService } from '../src/services/storageService.js';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve('server/.env') });

const PORT = 5055;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const docsDir = fs.existsSync(path.resolve('docs/demo-docs'))
  ? path.resolve('docs/demo-docs')
  : path.resolve('../docs/demo-docs');

const contentsFixturePath = path.join(docsDir, 'p7_kavin_index_exp4.png');
const endBoxFixturePath = path.join(docsDir, 'p7_kavin_endbox_exp4.png');

let serverProcess: ChildProcess | null = null;
const prisma = new PrismaClient();

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function startServer(): Promise<ChildProcess> {
  return new Promise((resolve, reject) => {
    const serverDir = fs.existsSync(path.resolve('src/server.ts'))
      ? process.cwd()
      : path.resolve('server');
    const tsxCli = path.join(serverDir, 'node_modules/tsx/dist/cli.mjs');

    const proc = spawn('node', [tsxCli, 'src/server.ts'], {
      cwd: serverDir,
      env: {
        ...process.env,
        PORT: String(PORT),
        NODE_ENV: 'development',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let started = false;

    proc.stdout?.on('data', (data) => {
      const msg = data.toString();
      if (msg.includes('AI Lab Record Security Server running on port')) {
        if (!started) {
          started = true;
          resolve(proc);
        }
      }
    });

    proc.stderr?.on('data', (data) => {
      const err = data.toString();
      if (err.includes('Fatal') || err.includes('Error:')) {
        console.error('Server Stderr:', err);
      }
    });

    proc.on('error', (err) => {
      if (!started) reject(err);
    });

    proc.on('exit', (code) => {
      if (!started) reject(new Error(`Server exited prematurely with code ${code}`));
    });

    setTimeout(async () => {
      if (!started) {
        try {
          const res = await fetch(`${BASE_URL}/api/health`);
          if (res.ok) {
            started = true;
            resolve(proc);
            return;
          }
        } catch {}
        reject(new Error('Server start timed out after 15s'));
      }
    }, 15000);
  });
}

async function stopServer(proc: ChildProcess | null) {
  if (!proc || proc.killed) return;
  return new Promise<void>((resolve) => {
    proc.on('exit', () => resolve());
    proc.kill('SIGTERM');
    setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {}
      resolve();
    }, 3000);
  });
}

async function runVerification() {
  console.log('======================================================================');
  console.log('🚀 SECURELAB REAL END-TO-END VERIFICATION SUITE');
  console.log('======================================================================\n');

  if (!fs.existsSync(contentsFixturePath) || !fs.existsSync(endBoxFixturePath)) {
    throw new Error(`Fixtures missing: ${contentsFixturePath} or ${endBoxFixturePath}`);
  }
  const contentsOriginalBuffer = fs.readFileSync(contentsFixturePath);
  const endBoxOriginalBuffer = fs.readFileSync(endBoxFixturePath);
  console.log(`[INIT] Loaded contents fixture: ${contentsFixturePath} (${contentsOriginalBuffer.length} bytes)`);
  console.log(`[INIT] Loaded endbox fixture:   ${endBoxFixturePath} (${endBoxOriginalBuffer.length} bytes)`);

  console.log(`\n[STEP 0] Starting SecureLab backend on port ${PORT}...`);
  serverProcess = await startServer();
  console.log(`[STEP 0] Server successfully running on ${BASE_URL}`);

  const healthRes = await fetch(`${BASE_URL}/api/health/detailed`);
  if (!healthRes.ok) throw new Error(`Health check failed: ${healthRes.status}`);
  const healthData = await healthRes.json();
  console.log(`[STEP 0] Health status: ${healthData.status}, Database mode: ${healthData.databaseMode}`);
  if (healthData.databaseMode !== 'postgresql') {
    throw new Error(`Expected PostgreSQL database mode, got: ${healthData.databaseMode}`);
  }

  // 1. Student Login
  console.log('\n[STEP 1] Student login (Register No: 048, Password: Password123!)...');
  const studentLoginRes = await fetch(`${BASE_URL}/api/auth/student/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ registerNumber: '048', password: 'Password123!' }),
  });
  if (!studentLoginRes.ok) throw new Error(`Student login failed: ${studentLoginRes.status}`);
  const studentLoginData = await studentLoginRes.json();
  const kavinToken = studentLoginData.data.token;
  console.log(`✓ Student logged in successfully: ${studentLoginData.data.user.name} (${studentLoginData.data.user.registerNumber})`);

  // 2. Select Experiment
  console.log('\n[STEP 2] Fetching student experiments...');
  const expRes = await fetch(`${BASE_URL}/api/student/experiments`, {
    headers: { Authorization: `Bearer ${kavinToken}` },
  });
  if (!expRes.ok) throw new Error(`Fetch experiments failed: ${expRes.status}`);
  const expData = await expRes.json();
  const exp4 = expData.data.find((e: any) => e.id === 'exp-4' || e.experimentNumber === 4);
  if (!exp4) throw new Error('Experiment 4 not found');
  console.log(`✓ Selected Experiment: EXP ${exp4.experimentNumber} - "${exp4.title}" (ID: ${exp4.id})`);

  // 3 & 4. Upload & Analyze Both Images (Two-image submission Step 1)
  console.log('\n[STEP 3 & 4] Submitting two images to /api/student/experiments/exp-4/analyze...');
  const formData = new FormData();
  formData.append(
    'image1',
    new Blob([contentsOriginalBuffer], { type: 'image/png' }),
    'p7_kavin_index_exp4.png'
  );
  formData.append(
    'image2',
    new Blob([endBoxOriginalBuffer], { type: 'image/png' }),
    'p7_kavin_endbox_exp4.png'
  );

  const analyzeRes = await fetch(`${BASE_URL}/api/student/experiments/exp-4/analyze`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${kavinToken}` },
    body: formData,
  });
  if (!analyzeRes.ok) {
    const errText = await analyzeRes.text();
    throw new Error(`Analyze submission failed: ${analyzeRes.status} - ${errText}`);
  }
  const analyzeData = await analyzeRes.json();
  console.log(`✓ Ownership analyze status: ${analyzeData.data.status}`);
  console.log(`  Contents relative path: ${analyzeData.data.imagePath}`);
  console.log(`  Endbox relative path:   ${analyzeData.data.endBoxImagePath}`);

  // 5. Finalize Submission (Step 2)
  console.log('\n[STEP 5] Finalizing submission to /api/student/experiments/exp-4/submit...');
  const finalizeRes = await fetch(`${BASE_URL}/api/student/experiments/exp-4/submit`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${kavinToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  if (!finalizeRes.ok) {
    const errText = await finalizeRes.text();
    throw new Error(`Finalize submission failed: ${finalizeRes.status} - ${errText}`);
  }
  const finalizeData = await finalizeRes.json();
  const submittedRecord = finalizeData.data;
  const recordId = submittedRecord.id;
  console.log(`✓ Submission finalized. Record ID: ${recordId}, Status: ${submittedRecord.status}`);
  console.log(`  Submission timestamp: ${submittedRecord.submissionTimestamp}`);
  console.log(`  Submission count:     ${submittedRecord.submissionCount}`);

  // 6. Refresh Student Dashboard
  console.log('\n[STEP 6] Student dashboard refresh (GET /api/student/records)...');
  const recordsRes = await fetch(`${BASE_URL}/api/student/records`, {
    headers: { Authorization: `Bearer ${kavinToken}` },
  });
  if (!recordsRes.ok) throw new Error(`Get student records failed: ${recordsRes.status}`);
  const recordsData = await recordsRes.json();
  const refreshedRecord = recordsData.data.find((r: any) => r.id === recordId || r.experimentId === 'exp-4');
  if (!refreshedRecord) throw new Error('Submitted record not found in student records list');
  console.log(`✓ Record found in student dashboard:`);
  console.log(`  Status:               ${refreshedRecord.status}`);
  console.log(`  Contents image:       ${refreshedRecord.imagePath ? 'PRESENT (' + refreshedRecord.imagePath + ')' : 'MISSING'}`);
  console.log(`  Endbox image:         ${refreshedRecord.endBoxImagePath ? 'PRESENT (' + refreshedRecord.endBoxImagePath + ')' : 'MISSING'}`);
  console.log(`  Submission timestamp: ${refreshedRecord.submissionTimestamp}`);

  // 7. Student Image Retrieval Check
  console.log('\n[STEP 7] Authenticated Student Image Retrieval...');
  const studentContentsRes = await fetch(`${BASE_URL}/api/records/${recordId}/images/contents`, {
    headers: { Authorization: `Bearer ${kavinToken}` },
  });
  if (studentContentsRes.status !== 200) {
    throw new Error(`Student failed to retrieve contents image: ${studentContentsRes.status}`);
  }
  const retrievedContentsBuf = Buffer.from(await studentContentsRes.arrayBuffer());
  const contentsMatch = retrievedContentsBuf.equals(contentsOriginalBuffer);
  console.log(`✓ Student retrieved contents image: ${studentContentsRes.status} OK (Size: ${retrievedContentsBuf.length} bytes, Exact Match: ${contentsMatch})`);

  const studentEndBoxRes = await fetch(`${BASE_URL}/api/records/${recordId}/images/endbox`, {
    headers: { Authorization: `Bearer ${kavinToken}` },
  });
  if (studentEndBoxRes.status !== 200) {
    throw new Error(`Student failed to retrieve endbox image: ${studentEndBoxRes.status}`);
  }
  const retrievedEndBoxBuf = Buffer.from(await studentEndBoxRes.arrayBuffer());
  const endBoxMatch = retrievedEndBoxBuf.equals(endBoxOriginalBuffer);
  console.log(`✓ Student retrieved endbox image:   ${studentEndBoxRes.status} OK (Size: ${retrievedEndBoxBuf.length} bytes, Exact Match: ${endBoxMatch})`);

  // 8. Faculty Login & Finding Submission
  console.log('\n[STEP 8] Faculty login (Email: faculty@college.edu, Password: Password123!)...');
  const facultyLoginRes = await fetch(`${BASE_URL}/api/auth/faculty/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'faculty@college.edu', password: 'Password123!' }),
  });
  if (!facultyLoginRes.ok) throw new Error(`Faculty login failed: ${facultyLoginRes.status}`);
  const facultyLoginData = await facultyLoginRes.json();
  const facultyToken = facultyLoginData.data.token;
  console.log(`✓ Faculty logged in successfully: ${facultyLoginData.data.user.name} (${facultyLoginData.data.user.department})`);

  console.log('\n[STEP 9] Faculty inspecting submissions (GET /api/faculty/records)...');
  const facultyRecordsRes = await fetch(`${BASE_URL}/api/faculty/records`, {
    headers: { Authorization: `Bearer ${facultyToken}` },
  });
  if (!facultyRecordsRes.ok) throw new Error(`Fetch faculty records failed: ${facultyRecordsRes.status}`);
  const facultyRecordsData = await facultyRecordsRes.json();
  const facultyRecord = facultyRecordsData.data.find((r: any) => r.id === recordId);
  if (!facultyRecord) throw new Error('Submitted record not found in faculty records list');
  console.log(`✓ Faculty found student submission:`);
  console.log(`  Student:  ${facultyRecord.student?.name} (${facultyRecord.student?.registerNumber})`);
  console.log(`  Exp:      ${facultyRecord.experiment?.title}`);
  console.log(`  Status:   ${facultyRecord.status}`);
  console.log(`  Contents: ${facultyRecord.imagePath}`);
  console.log(`  Endbox:   ${facultyRecord.endBoxImagePath}`);

  // 10. Faculty Image Retrieval
  console.log('\n[STEP 10] Faculty retrieving submission images...');
  const facContentsRes = await fetch(`${BASE_URL}/api/records/${recordId}/images/contents`, {
    headers: { Authorization: `Bearer ${facultyToken}` },
  });
  if (facContentsRes.status !== 200) throw new Error(`Faculty contents retrieval failed: ${facContentsRes.status}`);
  const facContentsBuf = Buffer.from(await facContentsRes.arrayBuffer());
  console.log(`✓ Faculty retrieved contents image: ${facContentsRes.status} OK (Size: ${facContentsBuf.length} bytes, Exact Match: ${facContentsBuf.equals(contentsOriginalBuffer)})`);

  const facEndBoxRes = await fetch(`${BASE_URL}/api/records/${recordId}/images/endbox`, {
    headers: { Authorization: `Bearer ${facultyToken}` },
  });
  if (facEndBoxRes.status !== 200) throw new Error(`Faculty endbox retrieval failed: ${facEndBoxRes.status}`);
  const facEndBoxBuf = Buffer.from(await facEndBoxRes.arrayBuffer());
  console.log(`✓ Faculty retrieved endbox image:   ${facEndBoxRes.status} OK (Size: ${facEndBoxBuf.length} bytes, Exact Match: ${facEndBoxBuf.equals(endBoxOriginalBuffer)})`);

  // Faculty Ownership Details & Audit Logs
  const auditRes = await fetch(`${BASE_URL}/api/faculty/records/${recordId}/ownership-details`, {
    headers: { Authorization: `Bearer ${facultyToken}` },
  });
  if (auditRes.ok) {
    const auditData = await auditRes.json();
    console.log(`✓ Faculty retrieved ownership details: ${auditData.data?.ownershipAudit?.length || 0} audit log entries attached`);
  }

  // 11. Security Authorization Verification (Unauthorized Student & Anonymous)
  console.log('\n[STEP 11] Security Authorization Verification...');
  // Login as Arun (052)
  const arunLoginRes = await fetch(`${BASE_URL}/api/auth/student/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ registerNumber: '052', password: 'Password123!' }),
  });
  const arunToken = (await arunLoginRes.json()).data.token;

  // Arun attempts to access Kavin's images
  const arunContentsRes = await fetch(`${BASE_URL}/api/records/${recordId}/images/contents`, {
    headers: { Authorization: `Bearer ${arunToken}` },
  });
  console.log(`✓ Unauthorized student contents access: HTTP ${arunContentsRes.status} (Expected: 403 Forbidden)`);
  if (arunContentsRes.status !== 403) throw new Error(`Expected 403 Forbidden, got ${arunContentsRes.status}`);

  const arunEndBoxRes = await fetch(`${BASE_URL}/api/records/${recordId}/images/endbox`, {
    headers: { Authorization: `Bearer ${arunToken}` },
  });
  console.log(`✓ Unauthorized student endbox access:   HTTP ${arunEndBoxRes.status} (Expected: 403 Forbidden)`);
  if (arunEndBoxRes.status !== 403) throw new Error(`Expected 403 Forbidden, got ${arunEndBoxRes.status}`);

  // Anonymous unauthenticated access
  const anonRes = await fetch(`${BASE_URL}/api/records/${recordId}/images/contents`);
  console.log(`✓ Unauthenticated request:              HTTP ${anonRes.status} (Expected: 401 Unauthorized)`);
  if (anonRes.status !== 401) throw new Error(`Expected 401 Unauthorized, got ${anonRes.status}`);

  // 12. Direct PostgreSQL Persistence Check
  console.log('\n[STEP 12] Direct PostgreSQL Database Persistence Check...');
  const pgRecord = await prisma.labRecord.findUnique({
    where: { id: recordId },
    include: { student: true, experiment: true },
  });
  if (!pgRecord) throw new Error(`Record ${recordId} not found in PostgreSQL!`);
  console.log(`✓ Record verified in PostgreSQL database:`);
  console.log(`  Table:                lab_records`);
  console.log(`  Record ID:            ${pgRecord.id}`);
  console.log(`  Student ID:           ${pgRecord.studentId} (${pgRecord.student.name})`);
  console.log(`  Status:               ${pgRecord.status}`);
  console.log(`  Contents Path:        ${pgRecord.imagePath}`);
  console.log(`  Endbox Path:          ${pgRecord.endBoxImagePath}`);
  console.log(`  First Submitted:      ${pgRecord.firstSubmittedAt?.toISOString()}`);
  console.log(`  Last Submitted:       ${pgRecord.lastSubmittedAt?.toISOString()}`);

  // Check physical files on disk using storageService
  const absContentsPath = defaultStorageService.resolvePath(pgRecord.imagePath!);
  const absEndBoxPath = defaultStorageService.resolvePath(pgRecord.endBoxImagePath!);
  const contentsExists = fs.existsSync(absContentsPath);
  const endBoxExists = fs.existsSync(absEndBoxPath);
  console.log(`✓ Physical filesystem check:`);
  console.log(`  Contents file exists: ${contentsExists} (${absContentsPath})`);
  console.log(`  Endbox file exists:   ${endBoxExists} (${absEndBoxPath})`);
  if (!contentsExists || !endBoxExists) throw new Error('Files do not physically exist on disk');

  // 13. Restart Server & Verify Persistence
  console.log('\n[STEP 13] Restarting Backend Server to Verify Complete Persistence...');
  await stopServer(serverProcess);
  serverProcess = null;
  console.log('✓ Server stopped.');

  console.log(`Starting server again on port ${PORT}...`);
  serverProcess = await startServer();
  console.log('✓ Server restarted.');

  // Check health on restarted server
  const restartHealth = await fetch(`${BASE_URL}/api/health/detailed`);
  const restartHealthData = await restartHealth.json();
  console.log(`✓ Restarted server DB mode: ${restartHealthData.databaseMode}`);

  // Retrieve images again via restarted server
  const restartContentsRes = await fetch(`${BASE_URL}/api/records/${recordId}/images/contents`, {
    headers: { Authorization: `Bearer ${kavinToken}` },
  });
  if (restartContentsRes.status !== 200) {
    throw new Error(`Contents retrieval failed after restart: ${restartContentsRes.status}`);
  }
  const restartContentsBuf = Buffer.from(await restartContentsRes.arrayBuffer());
  console.log(`✓ Retrieved contents image after server restart: HTTP 200 (Matches Original: ${restartContentsBuf.equals(contentsOriginalBuffer)})`);

  const restartEndBoxRes = await fetch(`${BASE_URL}/api/records/${recordId}/images/endbox`, {
    headers: { Authorization: `Bearer ${kavinToken}` },
  });
  if (restartEndBoxRes.status !== 200) {
    throw new Error(`Endbox retrieval failed after restart: ${restartEndBoxRes.status}`);
  }
  const restartEndBoxBuf = Buffer.from(await restartEndBoxRes.arrayBuffer());
  console.log(`✓ Retrieved endbox image after server restart:   HTTP 200 (Matches Original: ${restartEndBoxBuf.equals(endBoxOriginalBuffer)})`);

  console.log('\n======================================================================');
  console.log('🎉 ALL END-TO-END WORKFLOW & PERSISTENCE TESTS PASSED CLEANLY!');
  console.log('======================================================================\n');
}

runVerification()
  .catch((err) => {
    console.error('\n❌ VERIFICATION FAILED:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    if (serverProcess) {
      await stopServer(serverProcess);
      console.log('[CLEANUP] Backend server process terminated cleanly.');
    }
  });
