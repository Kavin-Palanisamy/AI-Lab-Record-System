import { PrismaClient, RecordLifecycleState, RecordStatus, SessionStatus } from '@prisma/client';
import crypto from 'crypto';
import { CreateAuditLogParams } from '../services/auditService.js';
import { generateUniqueRecordCode, generateSecureQrToken } from '../utils/idGenerator.js';

// Prisma client instance
export const prisma = new PrismaClient({
  log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
});

export { SessionStatus, RecordLifecycleState };

export interface IStudentData {
  id: string;
  registerNumber: string;
  name: string;
  email: string;
  passwordHash: string;
  className: string;
  section: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface IFacultyData {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  department: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface IExperimentData {
  id: string;
  experimentNumber: number;
  title: string;
  subject: string;
  description: string;
  endBoxPageNumber?: number | null; // End-of-experiment evaluation box page number configured by faculty
  maxMark?: number;                 // Maximum mark configured by faculty
  isActive?: boolean;               // Active status
  department?: string | null;
  academicYear?: string | null;
  semester?: string | null;
  section?: string | null;
  createdAt: Date;
}

export interface ILabSessionData {
  id: string;
  experimentId: string;
  facultyId: string;
  sessionDate: Date;
  sessionCode: string;
  subject: string;
  className: string;
  section: string;
  maxMark: number;
  startTime?: string | null;
  endTime?: string | null;
  status: SessionStatus;
  templateVersion?: string;
  submissionWindowMinutes?: number | null;
  windowStartTime?: Date | null;
  windowEndTime?: Date | null;
  allowLateSubmission?: boolean;
  lockedAt?: Date | null;
  createdAt: Date;

  experiment?: IExperimentData;
  faculty?: IFacultyData;
  records?: ILabRecordData[];
}

export interface ILabRecordData {
  id: string;
  studentId: string;
  experimentId: string;
  labSessionId: string;
  uniqueRecordCode: string;
  qrToken: string;
  imagePath: string | null;
  endBoxImagePath?: string | null;
  detectedStudentRegisterNumber: string | null;
  detectedMark: number | null;
  facultyAwardedMark?: number | null;
  markVerificationStatus?: string | null;
  maxMark: number;
  status: RecordStatus;
  aiConfidence?: number | null;
  aiExtractedData?: string | null;
  facultySignaturePresent?: boolean | null;
  manualReviewReason?: string | null;
  facultyCorrectionHistory?: string | null;
  submissionTimestamp?: Date | null;
  isLocked?: boolean;
  templateVersion?: string;
  reviewDurationSeconds?: number | null;
  firstSubmittedAt?: Date | null;
  lastSubmittedAt?: Date | null;
  submissionCount?: number;
  lifecycleState?: RecordLifecycleState;
  createdAt: Date;
  updatedAt: Date;

  student?: IStudentData;
  experiment?: IExperimentData;
  labSession?: ILabSessionData;
}

export interface ICaptureChallenge {
  id: string;
  challengeId: string;
  recordId: string;
  studentId: string;
  nonce: string;
  expiresAt: Date;
  isUsed: boolean;
  createdAt: Date;
}

export interface IAuditLogData {
  id: string;
  actorType: string;
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  metadata: string;
  createdAt: Date;
}

export interface IFacultyOcrVerification {
  id: string;
  recordId: string;
  documentSection: 'contents' | 'endbox';
  rowIndex: number;
  fieldKey: string;
  originalOcrValue: string | null;
  originalConfidence: number | null;
  facultyValue: string | null;
  verificationStatus: 'CONFIRMED' | 'CORRECTED' | 'UNREADABLE' | 'RETAKE_REQUESTED';
  notes: string | null;
  verifiedByFacultyId: string;
  verifiedByName: string;
  verifiedAt: Date;
  updatedAt: Date;
}

export interface IDocumentFingerprint {
  id: string;
  recordId: string;
  studentId: string;
  imageType: 'INDEX' | 'END_BOX';
  exactSha256: string;
  pHash: string;
  dHash: string;
  aHash: string;
  cropHashesJson: string | null;
  spatialVectorJson: string | null;
  layoutSignatureJson: string | null;
  handwritingVectorJson: string | null;
  orientationDeg: number;
  width: number;
  height: number;
  provider: string;
  createdAt: Date;
  updatedAt: Date;
}

export type ReuseClassification =
  | 'EXACT_DUPLICATE'
  | 'HIGH_VISUAL_SIMILARITY'
  | 'PARTIAL_DOCUMENT_SIMILARITY'
  | 'NO_SIGNIFICANT_SIMILARITY'
  | 'INSUFFICIENT_EVIDENCE';

export type ReuseReviewStatus =
  | 'PENDING_REVIEW'
  | 'LEGITIMATE_SIMILARITY_CONFIRMED'
  | 'FLAGGED_FOR_INVESTIGATION'
  | 'REVIEWED'
  | 'FRESH_EVIDENCE_REQUESTED';

export interface ICrossStudentReuseMatch {
  id: string;
  recordId: string;
  studentId: string;
  matchedRecordId: string | null;
  matchedStudentId: string | null;
  classification: ReuseClassification;
  exactHashMatch: boolean;
  matchedImageTypes: string;
  imageSimilarityScore: number;
  documentContentSimilarity: number;
  layoutStructureSimilarity: number;
  handwritingRegionSimilarity: number;
  reasonsJson: string;
  evidenceJson: string;
  reviewStatus: ReuseReviewStatus;
  reviewedByFacultyId: string | null;
  reviewedByName: string | null;
  reviewNotes: string | null;
  reviewedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Robust Database Store that supports PostgreSQL via Prisma ORM
 * and maintains an in-memory transactional cache for testing & offline mode.
 */
class DatabaseManager {
  private usePrisma = false;
  private isInitialized = false;

  // In-memory repositories initialized with standard seed data
  public students: IStudentData[] = [];
  public faculties: IFacultyData[] = [];
  public experiments: IExperimentData[] = [];
  public sessions: ILabSessionData[] = [];
  public records: ILabRecordData[] = [];
  public auditLogs: IAuditLogData[] = [];
  public captureChallenges: ICaptureChallenge[] = [];
  public facultyOcrVerifications: IFacultyOcrVerification[] = [];
  public documentFingerprints: IDocumentFingerprint[] = [];
  public crossStudentReuseMatches: ICrossStudentReuseMatch[] = [];

  constructor() {
    this.seedDefaultData();
  }

  public isExplicitTestMode(): boolean {
    return (
      process.env.USE_IN_MEMORY_DB === 'true' ||
      ((process.env.NODE_ENV === 'test' || process.env.VITEST === 'true') &&
        process.env.USE_POSTGRES_IN_TESTS !== 'true')
    );
  }

  public isUsingPrisma(): boolean {
    return this.usePrisma;
  }

  public getDatabaseMode(): 'postgresql' | 'in-memory' {
    return this.usePrisma ? 'postgresql' : 'in-memory';
  }

  private sanitizeDatabaseError(error: unknown): string {
    const raw = error instanceof Error ? error.message : String(error);
    return raw.replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, 'postgresql://[REDACTED]');
  }

  public async init() {
    if (this.isInitialized) return;

    if (this.isExplicitTestMode()) {
      this.usePrisma = false;
      this.isInitialized = true;
      console.log('ℹ Explicit test/in-memory DB mode active');
      return;
    }

    if (!process.env.DATABASE_URL || !process.env.DATABASE_URL.trim()) {
      this.usePrisma = false;
      const err = new Error(
        'DATABASE_URL is not configured. PostgreSQL persistence is required outside explicit test/in-memory mode.'
      );
      console.error(`✗ Database initialization failed: ${err.message}`);
      throw err;
    }

    try {
      await prisma.$connect();
      await prisma.$queryRaw`SELECT 1`;
      this.usePrisma = true;
      this.isInitialized = true;
      console.log('✓ Successfully connected to PostgreSQL via Prisma ORM');
    } catch (error) {
      this.usePrisma = false;
      this.isInitialized = false;
      const safeMessage = this.sanitizeDatabaseError(error);
      console.error(`✗ PostgreSQL connection failed (silent in-memory fallback disabled): ${safeMessage}`);
      throw new Error(`PostgreSQL connection failed: ${safeMessage}`);
    }
  }

  public resetMemoryStore() {
    this.seedDefaultData();
  }

  private seedDefaultData() {
    // Valid BCrypt hash for standard demo password: "Password123!"
    const DEFAULT_HASH = '$2a$10$6UB3AQyEvAh8VV3s86D1I.Uo1QS17/MCE.shGWs28PnafKpGaqXba';

    this.students = [
      {
        id: 'student-kavin-048',
        registerNumber: '048',
        name: 'Kavin',
        email: 'kavin@college.edu',
        passwordHash: DEFAULT_HASH,
        className: 'III EEE',
        section: 'A',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: 'student-arun-052',
        registerNumber: '052',
        name: 'Arun',
        email: 'arun@college.edu',
        passwordHash: DEFAULT_HASH,
        className: 'III EEE',
        section: 'A',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: 'student-priya-053',
        registerNumber: '053',
        name: 'Priya',
        email: 'priya@college.edu',
        passwordHash: DEFAULT_HASH,
        className: 'III EEE',
        section: 'A',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];

    this.faculties = [
      {
        id: 'faculty-ramanathan-001',
        name: 'Dr. Raman (Faculty Evaluator)',
        email: 'faculty@college.edu',
        passwordHash: DEFAULT_HASH,
        department: 'Department of Electrical and Electronics Engineering',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];

    this.experiments = [
      {
        id: 'exp-1',
        experimentNumber: 1,
        title: 'Transformer Open Circuit Test',
        subject: 'Electrical Machines Laboratory',
        description: 'Determination of equivalent circuit parameters, iron loss, and core characteristics of single-phase transformer.',
        endBoxPageNumber: 12,
        maxMark: 10.0,
        isActive: true,
        createdAt: new Date(),
      },
      {
        id: 'exp-2',
        experimentNumber: 2,
        title: 'Transformer Short Circuit Test',
        subject: 'Electrical Machines Laboratory',
        description: 'Determination of equivalent impedance, copper loss, and efficiency of single-phase transformer under rated current.',
        endBoxPageNumber: 18,
        maxMark: 10.0,
        isActive: true,
        createdAt: new Date(),
      },
      {
        id: 'exp-3',
        experimentNumber: 3,
        title: 'Digital Logic Verification',
        subject: 'Digital Electronics Laboratory',
        description: 'Design and implementation of Combinational Logic Circuits and verification of Truth Tables.',
        endBoxPageNumber: 25,
        maxMark: 10.0,
        isActive: true,
        createdAt: new Date(),
      },
      {
        id: 'exp-4',
        experimentNumber: 4,
        title: 'RLC Series and Parallel Resonance',
        subject: 'Electrical Circuits & Instrumentation Laboratory',
        description: 'Frequency response characteristics, bandwidth, and quality factor determination in RLC circuits.',
        endBoxPageNumber: 32,
        maxMark: 10.0,
        isActive: true,
        createdAt: new Date(),
      },
      {
        id: 'exp-5',
        experimentNumber: 5,
        title: 'SCR Controlled Rectifier',
        subject: 'Power Electronics Laboratory',
        description: 'Single-phase half-wave and full-wave controlled rectifier with resistive and inductive loads.',
        endBoxPageNumber: 38,
        maxMark: 10.0,
        isActive: true,
        createdAt: new Date(),
      },
      {
        id: 'exp-6',
        experimentNumber: 6,
        title: '8051 Microcontroller Timer & Port Interfacing',
        subject: 'Microcontroller Laboratory',
        description: 'Programming 8051 timers for square wave generation and 8-bit LED / 7-segment display interfacing.',
        endBoxPageNumber: 44,
        maxMark: 10.0,
        isActive: true,
        createdAt: new Date(),
      },
    ];

    this.sessions = [
      {
        id: 'session-12',
        experimentId: 'exp-3',
        facultyId: 'faculty-ramanathan-001',
        sessionDate: new Date('2026-09-28T09:00:00Z'),
        sessionCode: 'SESSION12',
        subject: 'Digital Electronics Laboratory',
        className: 'III EEE',
        section: 'A',
        maxMark: 10.0,
        startTime: '09:00 AM',
        endTime: '12:00 PM',
        status: 'ACTIVE',
        lockedAt: null,
        createdAt: new Date(),
      },
      {
        id: 'session-11',
        experimentId: 'exp-1',
        facultyId: 'faculty-ramanathan-001',
        sessionDate: new Date('2026-09-21T09:00:00Z'),
        sessionCode: 'SESSION11',
        subject: 'Electrical Machines Laboratory',
        className: 'III EEE',
        section: 'A',
        maxMark: 10.0,
        startTime: '09:00 AM',
        endTime: '12:00 PM',
        status: 'ACTIVE',
        lockedAt: null,
        createdAt: new Date(),
      },
      {
        id: 'session-10',
        experimentId: 'exp-2',
        facultyId: 'faculty-ramanathan-001',
        sessionDate: new Date('2026-09-25T09:00:00Z'),
        sessionCode: 'SESSION10',
        subject: 'Electrical Machines Laboratory',
        className: 'III EEE',
        section: 'A',
        maxMark: 10.0,
        startTime: '09:00 AM',
        endTime: '12:00 PM',
        status: 'ACTIVE',
        lockedAt: null,
        createdAt: new Date(),
      },
    ];

    // Seed deterministic QR tokens and records
    // Kavin's records:
    // Exp 1: Verified (8/10)
    // Exp 2: Pending
    // Exp 3: Pending ready for submission demo!
    const kavinExp3Token = 'kavin-qr-token-secure-exp03-2026';
    const arunExp3Token = 'arun-qr-token-secure-exp03-2026';
    const priyaExp3Token = 'priya-qr-token-secure-exp03-2026';

    this.records = [
      // Kavin - Exp 1 (Verified 8/10)
      {
        id: 'record-kavin-exp1',
        studentId: 'student-kavin-048',
        experimentId: 'exp-1',
        labSessionId: 'session-11',
        uniqueRecordCode: generateUniqueRecordCode('048', 1, 'SESSION11'),
        qrToken: 'kavin-qr-token-exp01-verified',
        imagePath: null,
        detectedStudentRegisterNumber: '048',
        detectedMark: 8.0,
        maxMark: 10.0,
        status: RecordStatus.VERIFIED,
        createdAt: new Date('2026-09-21T11:30:00Z'),
        updatedAt: new Date('2026-09-21T12:00:00Z'),
      },
      // Kavin - Exp 2 (Pending)
      {
        id: 'record-kavin-exp2',
        studentId: 'student-kavin-048',
        experimentId: 'exp-2',
        labSessionId: 'session-10',
        uniqueRecordCode: generateUniqueRecordCode('048', 2, 'SESSION10'),
        qrToken: 'kavin-qr-token-exp02-pending',
        imagePath: null,
        detectedStudentRegisterNumber: '048',
        detectedMark: null,
        maxMark: 10.0,
        status: RecordStatus.PENDING,
        createdAt: new Date('2026-09-25T11:30:00Z'),
        updatedAt: new Date('2026-09-25T11:30:00Z'),
      },
      // Kavin - Exp 3 (Active target for demo!)
      {
        id: 'record-kavin-exp3',
        studentId: 'student-kavin-048',
        experimentId: 'exp-3',
        labSessionId: 'session-12',
        uniqueRecordCode: generateUniqueRecordCode('048', 3, 'SESSION12'),
        qrToken: kavinExp3Token,
        imagePath: null,
        detectedStudentRegisterNumber: null,
        detectedMark: null,
        maxMark: 10.0,
        status: RecordStatus.PENDING,
        createdAt: new Date('2026-09-28T09:30:00Z'),
        updatedAt: new Date('2026-09-28T09:30:00Z'),
      },

      // Arun - Exp 3 (Arun's record used to test security rejection!)
      {
        id: 'record-arun-exp3',
        studentId: 'student-arun-052',
        experimentId: 'exp-3',
        labSessionId: 'session-12',
        uniqueRecordCode: generateUniqueRecordCode('052', 3, 'SESSION12'),
        qrToken: arunExp3Token,
        imagePath: null,
        detectedStudentRegisterNumber: null,
        detectedMark: null,
        maxMark: 10.0,
        status: RecordStatus.PENDING,
        createdAt: new Date('2026-09-28T09:30:00Z'),
        updatedAt: new Date('2026-09-28T09:30:00Z'),
      },

      // Priya - Exp 3
      {
        id: 'record-priya-exp3',
        studentId: 'student-priya-053',
        experimentId: 'exp-3',
        labSessionId: 'session-12',
        uniqueRecordCode: generateUniqueRecordCode('053', 3, 'SESSION12'),
        qrToken: priyaExp3Token,
        imagePath: null,
        detectedStudentRegisterNumber: null,
        detectedMark: null,
        maxMark: 10.0,
        status: RecordStatus.PENDING,
        createdAt: new Date('2026-09-28T09:30:00Z'),
        updatedAt: new Date('2026-09-28T09:30:00Z'),
      },
    ];

    this.auditLogs = [];
    this.facultyOcrVerifications = [];
    this.documentFingerprints = [];
    this.crossStudentReuseMatches = [];
  }

  // --- Student Methods ---
  async getAllStudents(className?: string, section?: string): Promise<IStudentData[]> {
    if (this.usePrisma) {
      const where: any = {};
      if (className) where.className = className;
      if (section) where.section = section;
      const students = await prisma.student.findMany({ where, orderBy: { registerNumber: 'asc' } });
      return students as IStudentData[];
    }
    return this.students.filter((s) => {
      if (className && s.className !== className) return false;
      if (section && s.section !== section) return false;
      return true;
    });
  }

  async findStudentByRegisterNumber(registerNumber: string): Promise<IStudentData | null> {
    if (this.usePrisma) {
      const student = await prisma.student.findUnique({ where: { registerNumber } });
      return (student as IStudentData) || null;
    }
    return this.students.find((s) => s.registerNumber === registerNumber) || null;
  }

  async findStudentById(id: string): Promise<IStudentData | null> {
    if (this.usePrisma) {
      const student = await prisma.student.findUnique({ where: { id } });
      return (student as IStudentData) || null;
    }
    return this.students.find((s) => s.id === id) || null;
  }

  async upsertStudent(data: {
    registerNumber: string;
    name: string;
    email: string;
    className?: string;
    section?: string;
    passwordHash?: string;
  }): Promise<{ student: IStudentData; isNew: boolean }> {
    const defaultHash = '$2a$10$6UB3AQyEvAh8VV3s86D1I.Uo1QS17/MCE.shGWs28PnafKpGaqXba'; // "Password123!"

    if (this.usePrisma) {
      const existing = await prisma.student.findFirst({
        where: {
          OR: [
            { registerNumber: { equals: data.registerNumber, mode: 'insensitive' } },
            { email: { equals: data.email, mode: 'insensitive' } },
          ],
        },
      });

      if (existing) {
        const updated = await prisma.student.update({
          where: { id: existing.id },
          data: {
            name: data.name || existing.name,
            className: data.className || existing.className,
            section: data.section || existing.section,
            ...(data.passwordHash ? { passwordHash: data.passwordHash } : {}),
            updatedAt: new Date(),
          },
        });
        return { student: updated as IStudentData, isNew: false };
      }

      const newStudent: IStudentData = {
        id: `student-${data.registerNumber.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
        registerNumber: data.registerNumber,
        name: data.name,
        email: data.email,
        passwordHash: data.passwordHash || defaultHash,
        className: data.className || 'III EEE',
        section: data.section || 'A',
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const created = await prisma.student.create({ data: newStudent });
      return { student: created as IStudentData, isNew: true };
    }

    const existing = this.students.find(
      (s) => s.registerNumber.toLowerCase() === data.registerNumber.toLowerCase() ||
             s.email.toLowerCase() === data.email.toLowerCase()
    );

    if (existing) {
      existing.name = data.name || existing.name;
      existing.className = data.className || existing.className;
      existing.section = data.section || existing.section;
      if (data.passwordHash) existing.passwordHash = data.passwordHash;
      existing.updatedAt = new Date();
      return { student: existing, isNew: false };
    }

    const newStudent: IStudentData = {
      id: `student-${data.registerNumber.toLowerCase().replace(/[^a-z0-9]/g, '-')}`,
      registerNumber: data.registerNumber,
      name: data.name,
      email: data.email,
      passwordHash: data.passwordHash || defaultHash,
      className: data.className || 'III EEE',
      section: data.section || 'A',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    this.students.push(newStudent);
    return { student: newStudent, isNew: true };
  }

  // --- Faculty Methods ---
  async findFacultyByEmail(email: string): Promise<IFacultyData | null> {
    if (this.usePrisma) {
      const fac = await prisma.faculty.findFirst({
        where: { email: { equals: email, mode: 'insensitive' } },
      });
      return (fac as IFacultyData) || null;
    }
    return this.faculties.find((f) => f.email.toLowerCase() === email.toLowerCase()) || null;
  }

  async findFacultyById(id: string): Promise<IFacultyData | null> {
    if (this.usePrisma) {
      const fac = await prisma.faculty.findUnique({ where: { id } });
      return (fac as IFacultyData) || null;
    }
    return this.faculties.find((f) => f.id === id) || null;
  }

  // --- Experiments & Sessions ---
  async getExperiments(): Promise<IExperimentData[]> {
    if (this.usePrisma) {
      return (await prisma.experiment.findMany({ orderBy: { experimentNumber: 'asc' } })) as IExperimentData[];
    }
    return [...this.experiments].sort((a, b) => a.experimentNumber - b.experimentNumber);
  }

  async getExperimentById(id: string): Promise<IExperimentData | null> {
    if (this.usePrisma) {
      const exp = await prisma.experiment.findUnique({ where: { id } });
      return (exp as IExperimentData) || null;
    }
    return this.experiments.find((e) => e.id === id) || null;
  }

  async createExperiment(data: {
    experimentNumber: number;
    title: string;
    subject?: string;
    description?: string;
    endBoxPageNumber?: number | null;
    maxMark?: number;
    isActive?: boolean;
    department?: string | null;
    academicYear?: string | null;
    semester?: string | null;
    section?: string | null;
  }): Promise<IExperimentData> {
    const exp: IExperimentData = {
      id: `exp-${data.experimentNumber}-${Date.now()}`,
      experimentNumber: data.experimentNumber,
      title: data.title,
      subject: data.subject || 'Electrical Machines Laboratory',
      description: data.description || '',
      endBoxPageNumber: data.endBoxPageNumber ?? null,
      maxMark: data.maxMark ?? 10.0,
      isActive: data.isActive ?? true,
      department: data.department ?? 'Electrical and Electronics Engineering',
      academicYear: data.academicYear ?? '2026-2027',
      semester: data.semester ?? 'Semester VI',
      section: data.section ?? 'A',
      createdAt: new Date(),
    };

    if (this.usePrisma) {
      const created = await prisma.experiment.create({
        data: {
          id: exp.id,
          experimentNumber: exp.experimentNumber,
          title: exp.title,
          subject: exp.subject,
          description: exp.description,
          endBoxPageNumber: exp.endBoxPageNumber ?? null,
          maxMark: exp.maxMark ?? 10.0,
          isActive: exp.isActive ?? true,
          department: exp.department ?? null,
          academicYear: exp.academicYear ?? null,
          semester: exp.semester ?? null,
          section: exp.section ?? null,
          createdAt: exp.createdAt,
        },
      });
      return created as IExperimentData;
    }

    this.experiments.push(exp);
    return exp;
  }

  async updateExperiment(id: string, data: Partial<IExperimentData>): Promise<IExperimentData> {
    const { id: _ignoredId, createdAt: _ignoredCreatedAt, ...updateData } = data;
    if (this.usePrisma) {
      const updated = await prisma.experiment.update({
        where: { id },
        data: updateData,
      });
      return updated as IExperimentData;
    }
    const idx = this.experiments.findIndex((e) => e.id === id);
    if (idx === -1) {
      throw new Error(`Experiment not found: ${id}`);
    }
    this.experiments[idx] = {
      ...this.experiments[idx],
      ...data,
    };
    return this.experiments[idx];
  }

  async createLabSession(data: {
    experimentId: string;
    facultyId: string;
    sessionDate: Date;
    sessionCode: string;
    subject: string;
    className: string;
    section: string;
    maxMark?: number;
    startTime?: string | null;
    endTime?: string | null;
    status?: SessionStatus;
    templateVersion?: string;
    submissionWindowMinutes?: number | null;
    windowStartTime?: Date | null;
    windowEndTime?: Date | null;
    allowLateSubmission?: boolean;
    lockedAt?: Date | null;
  }): Promise<ILabSessionData> {
    const session: ILabSessionData = {
      id: `session-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      experimentId: data.experimentId,
      facultyId: data.facultyId,
      sessionDate: data.sessionDate,
      sessionCode: data.sessionCode,
      subject: data.subject || 'Electrical Machines Laboratory',
      className: data.className || 'III EEE',
      section: data.section || 'A',
      maxMark: data.maxMark ?? 10.0,
      startTime: data.startTime || null,
      endTime: data.endTime || null,
      status: data.status || 'ACTIVE',
      templateVersion: data.templateVersion || 'EEE-LAB-TEMPLATE-V1',
      submissionWindowMinutes: data.submissionWindowMinutes ?? null,
      windowStartTime: data.windowStartTime ?? null,
      windowEndTime: data.windowEndTime ?? null,
      allowLateSubmission: data.allowLateSubmission ?? false,
      lockedAt: data.lockedAt || null,
      createdAt: new Date(),
    };

    if (this.usePrisma) {
      const created = await prisma.labSession.create({
        data: {
          id: session.id,
          experimentId: session.experimentId,
          facultyId: session.facultyId,
          sessionDate: session.sessionDate,
          sessionCode: session.sessionCode,
          subject: session.subject,
          className: session.className,
          section: session.section,
          maxMark: session.maxMark,
          startTime: session.startTime,
          endTime: session.endTime,
          status: session.status,
          templateVersion: session.templateVersion || 'EEE-LAB-TEMPLATE-V1',
          submissionWindowMinutes: session.submissionWindowMinutes ?? null,
          windowStartTime: session.windowStartTime ?? null,
          windowEndTime: session.windowEndTime ?? null,
          allowLateSubmission: session.allowLateSubmission ?? false,
          lockedAt: session.lockedAt,
        },
        include: { experiment: true, faculty: true },
      });
      return created as any;
    }

    this.sessions.push(session);
    return this.populateSession(session);
  }

  async getLabSessions(facultyId?: string): Promise<ILabSessionData[]> {
    if (this.usePrisma) {
      const where = facultyId ? { facultyId } : {};
      const sessions = await prisma.labSession.findMany({
        where,
        include: { experiment: true, faculty: true, records: { include: { student: true } } },
        orderBy: { createdAt: 'desc' },
      });
      return sessions as any;
    }
    const filtered = facultyId ? this.sessions.filter((s) => s.facultyId === facultyId) : this.sessions;
    return filtered.map((s) => this.populateSession(s));
  }

  async getLabSessionById(id: string): Promise<ILabSessionData | null> {
    if (this.usePrisma) {
      const session = await prisma.labSession.findFirst({
        where: { OR: [{ id }, { sessionCode: id }] },
        include: { experiment: true, faculty: true, records: { include: { student: true, experiment: true } } },
      });
      return (session as any) || null;
    }
    const found = this.sessions.find((s) => s.id === id || s.sessionCode === id);
    return found ? this.populateSession(found) : null;
  }

  async updateLabSession(id: string, data: Partial<ILabSessionData>): Promise<ILabSessionData> {
    const { experiment, faculty, records, id: _ignoredId, createdAt: _ignoredCreatedAt, ...scalarData } = data;
    if (this.usePrisma) {
      const updated = await prisma.labSession.update({
        where: { id },
        data: scalarData as any,
        include: { experiment: true, faculty: true, records: true },
      });
      return updated as any;
    }
    const idx = this.sessions.findIndex((s) => s.id === id);
    if (idx === -1) {
      throw new Error(`Session not found: ${id}`);
    }
    this.sessions[idx] = {
      ...this.sessions[idx],
      ...data,
    };
    return this.populateSession(this.sessions[idx]);
  }

  populateSession(session: ILabSessionData): ILabSessionData {
    return {
      ...session,
      experiment: this.experiments.find((e) => e.id === session.experimentId),
      faculty: this.faculties.find((f) => f.id === session.facultyId),
      records: this.records.filter((r) => r.labSessionId === session.id).map((r) => this.populateRecord(r)),
    };
  }

  // --- Lab Record Methods ---
  async getStudentRecords(studentId: string): Promise<ILabRecordData[]> {
    if (this.usePrisma) {
      const records = await prisma.labRecord.findMany({
        where: { studentId },
        include: { experiment: true, labSession: true },
        orderBy: { createdAt: 'desc' },
      });
      return records as any;
    }
    return this.records
      .filter((r) => r.studentId === studentId)
      .map((r) => this.populateRecord(r));
  }

  async getRecordById(id: string): Promise<ILabRecordData | null> {
    if (this.usePrisma) {
      const record = await prisma.labRecord.findUnique({
        where: { id },
        include: { student: true, experiment: true, labSession: true },
      });
      return (record as any) || null;
    }
    const found = this.records.find((r) => r.id === id);
    return found ? this.populateRecord(found) : null;
  }

  async getOrCreateStudentRecord(studentId: string, experimentId: string): Promise<ILabRecordData> {
    if (this.usePrisma) {
      const existing = await prisma.labRecord.findFirst({
        where: { studentId, experimentId },
        include: { student: true, experiment: true, labSession: true },
        orderBy: { createdAt: 'desc' },
      });
      if (existing) {
        return existing as any;
      }

      const [student, experiment] = await Promise.all([
        this.findStudentById(studentId),
        this.getExperimentById(experimentId),
      ]);
      if (!student) {
        throw new Error(`Cannot create lab record: student not found (${studentId})`);
      }
      if (!experiment) {
        throw new Error(`Cannot create lab record: experiment not found (${experimentId})`);
      }

      const session =
        (await prisma.labSession.findFirst({
          where: { experimentId },
          orderBy: { createdAt: 'desc' },
        })) ||
        (await prisma.labSession.findFirst({
          where: { status: 'ACTIVE' },
          orderBy: { createdAt: 'desc' },
        })) ||
        (await prisma.labSession.findFirst({
          orderBy: { createdAt: 'desc' },
        }));

      if (!session) {
        throw new Error(`Cannot create lab record: no LabSession exists in PostgreSQL for experiment ${experimentId}`);
      }

      const recordId = `record-${studentId}-${experimentId}-${session.id}`;
      try {
        const created = await prisma.labRecord.create({
          data: {
            id: recordId,
            studentId,
            experimentId,
            labSessionId: session.id,
            uniqueRecordCode: generateUniqueRecordCode(
              student.registerNumber,
              experiment.experimentNumber,
              session.sessionCode
            ),
            qrToken: generateSecureQrToken(),
            imagePath: null,
            endBoxImagePath: null,
            detectedStudentRegisterNumber: null,
            detectedMark: null,
            maxMark: experiment.maxMark ?? session.maxMark ?? 10.0,
            status: RecordStatus.PENDING,
            templateVersion: session.templateVersion || 'EEE-LAB-TEMPLATE-V1',
            submissionCount: 0,
            lifecycleState: RecordLifecycleState.SUBMITTABLE,
          },
          include: { student: true, experiment: true, labSession: true },
        });
        return created as any;
      } catch (err: any) {
        if (err?.code === 'P2002') {
          const raced = await prisma.labRecord.findFirst({
            where: { studentId, experimentId },
            include: { student: true, experiment: true, labSession: true },
            orderBy: { createdAt: 'desc' },
          });
          if (raced) return raced as any;
        }
        throw err;
      }
    }

    const existing = this.records.find((r) => r.studentId === studentId && r.experimentId === experimentId);
    if (existing) {
      return this.populateRecord(existing);
    }

    const student = await this.findStudentById(studentId);
    const experiment = await this.getExperimentById(experimentId);
    const session = this.sessions[0];
    const sessionCode = session?.sessionCode || 'EEE-LAB';

    const newRecord: ILabRecordData = {
      id: `record-${studentId}-${experimentId}`,
      studentId,
      experimentId,
      labSessionId: session?.id || 'session-default',
      uniqueRecordCode: generateUniqueRecordCode(student?.registerNumber || '000', experiment?.experimentNumber || 1, sessionCode),
      qrToken: `legacy-token-${Date.now()}`,
      imagePath: null,
      endBoxImagePath: null,
      detectedStudentRegisterNumber: null,
      detectedMark: null,
      maxMark: experiment?.maxMark ?? 10.0,
      status: RecordStatus.PENDING,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    this.records.push(newRecord);
    return this.populateRecord(newRecord);
  }

  async getRecordByToken(qrToken: string): Promise<ILabRecordData | null> {
    if (this.usePrisma) {
      const record = await prisma.labRecord.findUnique({
        where: { qrToken },
        include: { student: true, experiment: true, labSession: true },
      });
      if (record) return record as any;

      if (qrToken && typeof qrToken === 'string' && qrToken.startsWith('v1.')) {
        let decodedRecordId: string | undefined;
        try {
          const parts = qrToken.split('.');
          if (parts.length === 3 && parts[1]) {
            const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
            decodedRecordId = payload?.recordId;
          }
        } catch {}
        if (decodedRecordId) {
          const byPayloadId = await prisma.labRecord.findUnique({
            where: { id: decodedRecordId },
            include: { student: true, experiment: true, labSession: true },
          });
          if (byPayloadId) return byPayloadId as any;
        }
      }

      return null;
    }
    let found = this.records.find((r) => r.qrToken === qrToken);
    if (found) return this.populateRecord(found);

    // If not found directly and token is in signed format (v1.payload.sig), decode recordId from payload
    if (qrToken && typeof qrToken === 'string' && qrToken.startsWith('v1.')) {
      try {
        const parts = qrToken.split('.');
        if (parts.length === 3 && parts[1]) {
          const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
          if (payload && payload.recordId) {
            found = this.records.find((r) => r.id === payload.recordId);
            if (found) return this.populateRecord(found);
          }
        }
      } catch {}
    }

    return null;
  }

  async getRecordByCode(uniqueRecordCode: string): Promise<ILabRecordData | null> {
    if (this.usePrisma) {
      const record = await prisma.labRecord.findUnique({
        where: { uniqueRecordCode },
        include: { student: true, experiment: true, labSession: true },
      });
      return (record as any) || null;
    }
    const found = this.records.find((r) => r.uniqueRecordCode === uniqueRecordCode);
    return found ? this.populateRecord(found) : null;
  }

  async getAllRecords(): Promise<ILabRecordData[]> {
    if (this.usePrisma) {
      const records = await prisma.labRecord.findMany({
        include: { student: true, experiment: true, labSession: true },
        orderBy: { updatedAt: 'desc' },
      });
      return records as any;
    }
    return this.records.map((r) => this.populateRecord(r));
  }

  async createLabRecord(data: {
    studentId: string;
    experimentId: string;
    labSessionId: string;
    uniqueRecordCode: string;
    qrToken: string;
    imagePath?: string | null;
    endBoxImagePath?: string | null;
    maxMark?: number;
    facultyAwardedMark?: number | null;
    status?: RecordStatus;
    templateVersion?: string;
    reviewDurationSeconds?: number | null;
    firstSubmittedAt?: Date | null;
    lastSubmittedAt?: Date | null;
    submissionCount?: number;
    lifecycleState?: RecordLifecycleState;
    id?: string;
  }): Promise<ILabRecordData> {
    const record: ILabRecordData = {
      id: data.id || `record-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      studentId: data.studentId,
      experimentId: data.experimentId,
      labSessionId: data.labSessionId,
      uniqueRecordCode: data.uniqueRecordCode,
      qrToken: data.qrToken,
      imagePath: data.imagePath ?? null,
      endBoxImagePath: data.endBoxImagePath ?? null,
      detectedStudentRegisterNumber: null,
      detectedMark: null,
      facultyAwardedMark: data.facultyAwardedMark ?? null,
      markVerificationStatus: null,
      maxMark: data.maxMark ?? 10.0,
      status: data.status || RecordStatus.PENDING,
      submissionTimestamp: null,
      isLocked: false,
      templateVersion: data.templateVersion || 'EEE-LAB-TEMPLATE-V1',
      reviewDurationSeconds: data.reviewDurationSeconds ?? null,
      firstSubmittedAt: data.firstSubmittedAt ?? null,
      lastSubmittedAt: data.lastSubmittedAt ?? null,
      submissionCount: data.submissionCount ?? 0,
      lifecycleState: data.lifecycleState || RecordLifecycleState.SUBMITTABLE,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    if (this.usePrisma) {
      const created = await prisma.labRecord.create({
        data: {
          id: record.id,
          studentId: record.studentId,
          experimentId: record.experimentId,
          labSessionId: record.labSessionId,
          uniqueRecordCode: record.uniqueRecordCode,
          qrToken: record.qrToken,
          imagePath: record.imagePath,
          endBoxImagePath: record.endBoxImagePath ?? null,
          maxMark: record.maxMark,
          facultyAwardedMark: record.facultyAwardedMark,
          status: record.status,
          templateVersion: record.templateVersion || 'EEE-LAB-TEMPLATE-V1',
          reviewDurationSeconds: record.reviewDurationSeconds ?? null,
          firstSubmittedAt: record.firstSubmittedAt ?? null,
          lastSubmittedAt: record.lastSubmittedAt ?? null,
          submissionCount: record.submissionCount ?? 0,
          lifecycleState: record.lifecycleState || RecordLifecycleState.SUBMITTABLE,
        },
        include: { student: true, experiment: true, labSession: true },
      });
      return created as any;
    }

    this.records.push(record);
    return this.populateRecord(record);
  }

  async findRecordByStudentExpSession(
    studentId: string,
    experimentId: string,
    labSessionId: string
  ): Promise<ILabRecordData | null> {
    if (this.usePrisma) {
      const record = await prisma.labRecord.findFirst({
        where: { studentId, experimentId, labSessionId },
        include: { student: true, experiment: true, labSession: true },
      });
      return (record as any) || null;
    }
    const found = this.records.find(
      (r) => r.studentId === studentId && r.experimentId === experimentId && r.labSessionId === labSessionId
    );
    return found ? this.populateRecord(found) : null;
  }

  async getRecordsBySession(sessionId: string): Promise<ILabRecordData[]> {
    if (this.usePrisma) {
      const records = await prisma.labRecord.findMany({
        where: { labSessionId: sessionId },
        include: { student: true, experiment: true, labSession: true },
        orderBy: { createdAt: 'asc' },
      });
      return records as any;
    }
    return this.records.filter((r) => r.labSessionId === sessionId).map((r) => this.populateRecord(r));
  }

  async updateRecord(id: string, data: Partial<ILabRecordData>): Promise<ILabRecordData> {
    const rawData = data as Partial<ILabRecordData> & {
      verificationBreakdown?: unknown;
      reviewPriority?: unknown;
    };
    const {
      student,
      experiment,
      labSession,
      id: _ignoredId,
      createdAt: _ignoredCreatedAt,
      verificationBreakdown: _ignoredBreakdown,
      reviewPriority: _ignoredPriority,
      ...scalarData
    } = rawData;

    if (this.usePrisma) {
      const updated = await prisma.labRecord.update({
        where: { id },
        data: {
          ...(scalarData as any),
          updatedAt: new Date(),
        },
        include: { student: true, experiment: true, labSession: true },
      });
      return updated as any;
    }
    const idx = this.records.findIndex((r) => r.id === id);
    if (idx === -1) {
      throw new Error(`Record not found: ${id}`);
    }
    this.records[idx] = {
      ...this.records[idx],
      ...data,
      updatedAt: new Date(),
    };
    return this.populateRecord(this.records[idx]);
  }

  private populateRecord(record: ILabRecordData): ILabRecordData {
    return {
      ...record,
      student: this.students.find((s) => s.id === record.studentId),
      experiment: this.experiments.find((e) => e.id === record.experimentId),
      labSession: this.sessions.find((s) => s.id === record.labSessionId),
    };
  }

  // --- Audit Log Methods ---
  async createAuditLog(params: CreateAuditLogParams): Promise<IAuditLogData> {
    const log: IAuditLogData = {
      id: `audit-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
      actorType: params.actorType,
      actorId: params.actorId,
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId,
      metadata: JSON.stringify(params.metadata || {}),
      createdAt: new Date(),
    };

    if (this.usePrisma) {
      const created = await prisma.auditLog.create({
        data: {
          id: log.id,
          actorType: log.actorType,
          actorId: log.actorId,
          action: log.action,
          entityType: log.entityType,
          entityId: log.entityId,
          metadata: log.metadata,
          createdAt: log.createdAt,
        },
      });
      return created as IAuditLogData;
    }

    this.auditLogs.unshift(log);
    return log;
  }

  async getAuditLogs(limit = 100): Promise<IAuditLogData[]> {
    if (this.usePrisma) {
      return (await prisma.auditLog.findMany({
        orderBy: { createdAt: 'desc' },
        take: limit,
      })) as IAuditLogData[];
    }
    return this.auditLogs.slice(0, limit);
  }

  async getLogsByEntity(entityType: string, entityId: string): Promise<IAuditLogData[]> {
    if (this.usePrisma) {
      return (await prisma.auditLog.findMany({
        where: { entityType, entityId },
        orderBy: { createdAt: 'desc' },
      })) as IAuditLogData[];
    }
    return this.auditLogs.filter((l) => l.entityType === entityType && l.entityId === entityId);
  }

  // --- Capture Challenge Nonce Methods ---
  createCaptureChallenge(recordId: string, studentId: string, ttlSeconds = 300): ICaptureChallenge {
    const id = `chal-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
    const challenge: ICaptureChallenge = {
      id,
      challengeId: id,
      recordId,
      studentId,
      nonce: crypto.randomBytes(16).toString('hex'),
      expiresAt: new Date(Date.now() + ttlSeconds * 1000),
      isUsed: false,
      createdAt: new Date(),
    };
    this.captureChallenges.push(challenge);
    return challenge;
  }

  getCaptureChallenge(challengeId: string): ICaptureChallenge | null {
    return this.captureChallenges.find((c) => c.challengeId === challengeId || c.id === challengeId) || null;
  }

  consumeCaptureChallenge(challengeId: string): boolean {
    const chal = this.getCaptureChallenge(challengeId);
    if (!chal) return false;
    chal.isUsed = true;
    return true;
  }

  async reopenRecord(recordId: string, reason?: string): Promise<ILabRecordData> {
    const updated = await this.updateRecord(recordId, {
      status: RecordStatus.PENDING,
      isLocked: false,
      lifecycleState: 'SUBMITTABLE',
      manualReviewReason: reason ? `Reopened by faculty: ${reason}` : null,
    });
    return updated;
  }

  // --- Phase 7.3: Faculty-Assisted OCR Field Verifications ---
  async getFacultyOcrVerifications(recordId: string): Promise<IFacultyOcrVerification[]> {
    if (this.usePrisma) {
      const rows = await prisma.facultyOcrVerification.findMany({
        where: { recordId },
        orderBy: [{ documentSection: 'asc' }, { rowIndex: 'asc' }, { fieldKey: 'asc' }],
      });
      return rows as IFacultyOcrVerification[];
    }
    return this.facultyOcrVerifications
      .filter((v) => v.recordId === recordId)
      .sort((a, b) => a.documentSection.localeCompare(b.documentSection) || a.rowIndex - b.rowIndex || a.fieldKey.localeCompare(b.fieldKey));
  }

  async upsertFacultyOcrVerification(params: {
    recordId: string;
    documentSection: 'contents' | 'endbox';
    rowIndex: number;
    fieldKey: string;
    originalOcrValue: string | null;
    originalConfidence: number | null;
    facultyValue: string | null;
    verificationStatus: 'CONFIRMED' | 'CORRECTED' | 'UNREADABLE' | 'RETAKE_REQUESTED';
    notes: string | null;
    verifiedByFacultyId: string;
    verifiedByName: string;
  }): Promise<{
    verification: IFacultyOcrVerification;
    previousValue: string | null;
    previousStatus: string | null;
  }> {
    if (this.usePrisma) {
      const existing = await prisma.facultyOcrVerification.findUnique({
        where: {
          recordId_documentSection_rowIndex_fieldKey: {
            recordId: params.recordId,
            documentSection: params.documentSection,
            rowIndex: params.rowIndex,
            fieldKey: params.fieldKey,
          },
        },
      });
      const now = new Date();
      const upserted = await prisma.facultyOcrVerification.upsert({
        where: {
          recordId_documentSection_rowIndex_fieldKey: {
            recordId: params.recordId,
            documentSection: params.documentSection,
            rowIndex: params.rowIndex,
            fieldKey: params.fieldKey,
          },
        },
        create: {
          recordId: params.recordId,
          documentSection: params.documentSection,
          rowIndex: params.rowIndex,
          fieldKey: params.fieldKey,
          originalOcrValue: params.originalOcrValue,
          originalConfidence: params.originalConfidence,
          facultyValue: params.facultyValue,
          verificationStatus: params.verificationStatus,
          notes: params.notes,
          verifiedByFacultyId: params.verifiedByFacultyId,
          verifiedByName: params.verifiedByName,
          verifiedAt: now,
        },
        update: {
          // Preserve initial originalOcrValue if already captured
          originalOcrValue: existing?.originalOcrValue ?? params.originalOcrValue,
          originalConfidence: existing?.originalConfidence ?? params.originalConfidence,
          facultyValue: params.facultyValue,
          verificationStatus: params.verificationStatus,
          notes: params.notes,
          verifiedByFacultyId: params.verifiedByFacultyId,
          verifiedByName: params.verifiedByName,
          verifiedAt: now,
        },
      });
      return {
        verification: upserted as IFacultyOcrVerification,
        previousValue: existing?.facultyValue ?? null,
        previousStatus: existing?.verificationStatus ?? null,
      };
    }

    const idx = this.facultyOcrVerifications.findIndex(
      (v) =>
        v.recordId === params.recordId &&
        v.documentSection === params.documentSection &&
        v.rowIndex === params.rowIndex &&
        v.fieldKey === params.fieldKey
    );
    const now = new Date();
    if (idx >= 0) {
      const prev = this.facultyOcrVerifications[idx];
      const updated: IFacultyOcrVerification = {
        ...prev,
        facultyValue: params.facultyValue,
        verificationStatus: params.verificationStatus,
        notes: params.notes,
        verifiedByFacultyId: params.verifiedByFacultyId,
        verifiedByName: params.verifiedByName,
        verifiedAt: now,
        updatedAt: now,
      };
      this.facultyOcrVerifications[idx] = updated;
      return {
        verification: updated,
        previousValue: prev.facultyValue,
        previousStatus: prev.verificationStatus,
      };
    }

    const created: IFacultyOcrVerification = {
      id: `fov-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
      recordId: params.recordId,
      documentSection: params.documentSection,
      rowIndex: params.rowIndex,
      fieldKey: params.fieldKey,
      originalOcrValue: params.originalOcrValue,
      originalConfidence: params.originalConfidence,
      facultyValue: params.facultyValue,
      verificationStatus: params.verificationStatus,
      notes: params.notes,
      verifiedByFacultyId: params.verifiedByFacultyId,
      verifiedByName: params.verifiedByName,
      verifiedAt: now,
      updatedAt: now,
    };
    this.facultyOcrVerifications.push(created);
    return {
      verification: created,
      previousValue: null,
      previousStatus: null,
    };
  }

  // --- Phase 8: Document Fingerprints & Cross-Student Reuse Matches ---
  async upsertDocumentFingerprint(params: {
    recordId: string;
    studentId: string;
    imageType: 'INDEX' | 'END_BOX';
    exactSha256: string;
    pHash: string;
    dHash: string;
    aHash: string;
    cropHashesJson?: string | null;
    spatialVectorJson?: string | null;
    layoutSignatureJson?: string | null;
    handwritingVectorJson?: string | null;
    orientationDeg?: number;
    width?: number;
    height?: number;
    provider?: string;
  }): Promise<IDocumentFingerprint> {
    if (this.usePrisma) {
      const upserted = await prisma.documentFingerprint.upsert({
        where: {
          recordId_imageType: {
            recordId: params.recordId,
            imageType: params.imageType,
          },
        },
        create: {
          recordId: params.recordId,
          studentId: params.studentId,
          imageType: params.imageType,
          exactSha256: params.exactSha256,
          pHash: params.pHash,
          dHash: params.dHash,
          aHash: params.aHash,
          cropHashesJson: params.cropHashesJson ?? null,
          spatialVectorJson: params.spatialVectorJson ?? null,
          layoutSignatureJson: params.layoutSignatureJson ?? null,
          handwritingVectorJson: params.handwritingVectorJson ?? null,
          orientationDeg: params.orientationDeg ?? 0,
          width: params.width ?? 0,
          height: params.height ?? 0,
          provider: params.provider ?? 'node-fallback-v1',
        },
        update: {
          studentId: params.studentId,
          exactSha256: params.exactSha256,
          pHash: params.pHash,
          dHash: params.dHash,
          aHash: params.aHash,
          cropHashesJson: params.cropHashesJson ?? null,
          spatialVectorJson: params.spatialVectorJson ?? null,
          layoutSignatureJson: params.layoutSignatureJson ?? null,
          handwritingVectorJson: params.handwritingVectorJson ?? null,
          orientationDeg: params.orientationDeg ?? 0,
          width: params.width ?? 0,
          height: params.height ?? 0,
          provider: params.provider ?? 'node-fallback-v1',
        },
      });
      return upserted as IDocumentFingerprint;
    }

    const now = new Date();
    const idx = this.documentFingerprints.findIndex(
      (fp) => fp.recordId === params.recordId && fp.imageType === params.imageType
    );
    const nextItem: IDocumentFingerprint = {
      id: idx >= 0 ? this.documentFingerprints[idx].id : `dfp-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
      recordId: params.recordId,
      studentId: params.studentId,
      imageType: params.imageType,
      exactSha256: params.exactSha256,
      pHash: params.pHash,
      dHash: params.dHash,
      aHash: params.aHash,
      cropHashesJson: params.cropHashesJson ?? null,
      spatialVectorJson: params.spatialVectorJson ?? null,
      layoutSignatureJson: params.layoutSignatureJson ?? null,
      handwritingVectorJson: params.handwritingVectorJson ?? null,
      orientationDeg: params.orientationDeg ?? 0,
      width: params.width ?? 0,
      height: params.height ?? 0,
      provider: params.provider ?? 'node-fallback-v1',
      createdAt: idx >= 0 ? this.documentFingerprints[idx].createdAt : now,
      updatedAt: now,
    };
    if (idx >= 0) this.documentFingerprints[idx] = nextItem;
    else this.documentFingerprints.push(nextItem);
    return nextItem;
  }

  async getAllDocumentFingerprints(): Promise<IDocumentFingerprint[]> {
    if (this.usePrisma) {
      return (await prisma.documentFingerprint.findMany({
        orderBy: { createdAt: 'asc' },
      })) as IDocumentFingerprint[];
    }
    return [...this.documentFingerprints];
  }

  async replaceCrossStudentReuseMatches(
    recordId: string,
    matches: Array<{
      recordId: string;
      studentId: string;
      matchedRecordId: string | null;
      matchedStudentId: string | null;
      classification: ReuseClassification;
      exactHashMatch: boolean;
      matchedImageTypes: string;
      imageSimilarityScore: number;
      documentContentSimilarity: number;
      layoutStructureSimilarity: number;
      handwritingRegionSimilarity: number;
      reasonsJson: string;
      evidenceJson: string;
      reviewStatus?: ReuseReviewStatus;
    }>
  ): Promise<ICrossStudentReuseMatch[]> {
    const existingList = await this.getCrossStudentReuseMatches(recordId);
    const existingByMatched = new Map<string, ICrossStudentReuseMatch>();
    for (const ex of existingList) {
      existingByMatched.set(ex.matchedRecordId || '__NONE__', ex);
    }

    if (this.usePrisma) {
      await prisma.crossStudentReuseMatch.deleteMany({ where: { recordId } });
      const created: ICrossStudentReuseMatch[] = [];
      for (const m of matches) {
        const prev = existingByMatched.get(m.matchedRecordId || '__NONE__');
        const row = await prisma.crossStudentReuseMatch.create({
          data: {
            recordId: m.recordId,
            studentId: m.studentId,
            matchedRecordId: m.matchedRecordId,
            matchedStudentId: m.matchedStudentId,
            classification: m.classification,
            exactHashMatch: m.exactHashMatch,
            matchedImageTypes: m.matchedImageTypes,
            imageSimilarityScore: m.imageSimilarityScore,
            documentContentSimilarity: m.documentContentSimilarity,
            layoutStructureSimilarity: m.layoutStructureSimilarity,
            handwritingRegionSimilarity: m.handwritingRegionSimilarity,
            reasonsJson: m.reasonsJson,
            evidenceJson: m.evidenceJson,
            reviewStatus: m.reviewStatus ?? (prev?.reviewStatus as ReuseReviewStatus) ?? 'PENDING_REVIEW',
            reviewedByFacultyId: prev?.reviewedByFacultyId ?? null,
            reviewedByName: prev?.reviewedByName ?? null,
            reviewNotes: prev?.reviewNotes ?? null,
            reviewedAt: prev?.reviewedAt ?? null,
          },
        });
        created.push(row as ICrossStudentReuseMatch);
      }
      return created;
    }

    this.crossStudentReuseMatches = this.crossStudentReuseMatches.filter((m) => m.recordId !== recordId);
    const now = new Date();
    const inserted: ICrossStudentReuseMatch[] = matches.map((m) => {
      const prev = existingByMatched.get(m.matchedRecordId || '__NONE__');
      return {
        id: `crm-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
        recordId: m.recordId,
        studentId: m.studentId,
        matchedRecordId: m.matchedRecordId,
        matchedStudentId: m.matchedStudentId,
        classification: m.classification,
        exactHashMatch: m.exactHashMatch,
        matchedImageTypes: m.matchedImageTypes,
        imageSimilarityScore: m.imageSimilarityScore,
        documentContentSimilarity: m.documentContentSimilarity,
        layoutStructureSimilarity: m.layoutStructureSimilarity,
        handwritingRegionSimilarity: m.handwritingRegionSimilarity,
        reasonsJson: m.reasonsJson,
        evidenceJson: m.evidenceJson,
        reviewStatus: m.reviewStatus ?? prev?.reviewStatus ?? 'PENDING_REVIEW',
        reviewedByFacultyId: prev?.reviewedByFacultyId ?? null,
        reviewedByName: prev?.reviewedByName ?? null,
        reviewNotes: prev?.reviewNotes ?? null,
        reviewedAt: prev?.reviewedAt ?? null,
        createdAt: now,
        updatedAt: now,
      };
    });
    this.crossStudentReuseMatches.push(...inserted);
    return inserted;
  }

  async getCrossStudentReuseMatches(recordId: string): Promise<ICrossStudentReuseMatch[]> {
    if (this.usePrisma) {
      return (await prisma.crossStudentReuseMatch.findMany({
        where: { recordId },
        orderBy: [{ imageSimilarityScore: 'desc' }, { createdAt: 'desc' }],
      })) as ICrossStudentReuseMatch[];
    }
    return this.crossStudentReuseMatches
      .filter((m) => m.recordId === recordId)
      .sort((a, b) => b.imageSimilarityScore - a.imageSimilarityScore);
  }

  async updateCrossStudentReuseReview(params: {
    matchId: string;
    reviewStatus: ReuseReviewStatus;
    reviewedByFacultyId: string;
    reviewedByName: string;
    reviewNotes?: string | null;
  }): Promise<ICrossStudentReuseMatch> {
    const now = new Date();
    if (this.usePrisma) {
      const updated = await prisma.crossStudentReuseMatch.update({
        where: { id: params.matchId },
        data: {
          reviewStatus: params.reviewStatus,
          reviewedByFacultyId: params.reviewedByFacultyId,
          reviewedByName: params.reviewedByName,
          reviewNotes: params.reviewNotes ?? null,
          reviewedAt: now,
        },
      });
      return updated as ICrossStudentReuseMatch;
    }

    const idx = this.crossStudentReuseMatches.findIndex((m) => m.id === params.matchId);
    if (idx === -1) {
      throw new Error(`CrossStudentReuseMatch not found: ${params.matchId}`);
    }
    this.crossStudentReuseMatches[idx] = {
      ...this.crossStudentReuseMatches[idx],
      reviewStatus: params.reviewStatus,
      reviewedByFacultyId: params.reviewedByFacultyId,
      reviewedByName: params.reviewedByName,
      reviewNotes: params.reviewNotes ?? null,
      reviewedAt: now,
      updatedAt: now,
    };
    return this.crossStudentReuseMatches[idx];
  }
}

export const db = new DatabaseManager();
