-- CreateEnum
CREATE TYPE "RecordStatus" AS ENUM ('PENDING', 'VERIFIED', 'REJECTED', 'MANUAL_REVIEW');

-- CreateEnum
CREATE TYPE "SessionStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ENDED', 'LOCKED');

-- CreateEnum
CREATE TYPE "RecordLifecycleState" AS ENUM ('GENERATED', 'SUBMITTABLE', 'SUBMITTED', 'VERIFIED', 'REJECTED', 'LOCKED');

-- CreateTable
CREATE TABLE "students" (
    "id" TEXT NOT NULL,
    "registerNumber" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "className" TEXT NOT NULL,
    "section" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "students_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "faculties" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "department" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "faculties_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "experiments" (
    "id" TEXT NOT NULL,
    "experimentNumber" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "endBoxPageNumber" INTEGER,
    "maxMark" DOUBLE PRECISION NOT NULL DEFAULT 10.0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "department" TEXT,
    "academicYear" TEXT,
    "semester" TEXT,
    "section" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "experiments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_sessions" (
    "id" TEXT NOT NULL,
    "experimentId" TEXT NOT NULL,
    "facultyId" TEXT NOT NULL,
    "sessionDate" TIMESTAMP(3) NOT NULL,
    "sessionCode" TEXT NOT NULL,
    "subject" TEXT NOT NULL DEFAULT 'Electrical Machines Laboratory',
    "className" TEXT NOT NULL DEFAULT 'III EEE',
    "section" TEXT NOT NULL DEFAULT 'A',
    "maxMark" DOUBLE PRECISION NOT NULL DEFAULT 10.0,
    "startTime" TEXT,
    "endTime" TEXT,
    "status" "SessionStatus" NOT NULL DEFAULT 'ACTIVE',
    "templateVersion" TEXT NOT NULL DEFAULT 'EEE-LAB-TEMPLATE-V1',
    "submissionWindowMinutes" INTEGER,
    "windowStartTime" TIMESTAMP(3),
    "windowEndTime" TIMESTAMP(3),
    "allowLateSubmission" BOOLEAN NOT NULL DEFAULT false,
    "lockedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lab_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lab_records" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "experimentId" TEXT NOT NULL,
    "labSessionId" TEXT NOT NULL,
    "uniqueRecordCode" TEXT NOT NULL,
    "qrToken" TEXT NOT NULL,
    "imagePath" TEXT,
    "endBoxImagePath" TEXT,
    "detectedStudentRegisterNumber" TEXT,
    "detectedMark" DOUBLE PRECISION,
    "facultyAwardedMark" DOUBLE PRECISION,
    "markVerificationStatus" TEXT,
    "maxMark" DOUBLE PRECISION NOT NULL DEFAULT 10.0,
    "status" "RecordStatus" NOT NULL DEFAULT 'PENDING',
    "aiConfidence" DOUBLE PRECISION,
    "aiExtractedData" TEXT,
    "facultySignaturePresent" BOOLEAN DEFAULT false,
    "manualReviewReason" TEXT,
    "facultyCorrectionHistory" TEXT,
    "submissionTimestamp" TIMESTAMP(3),
    "isLocked" BOOLEAN NOT NULL DEFAULT false,
    "templateVersion" TEXT NOT NULL DEFAULT 'EEE-LAB-TEMPLATE-V1',
    "reviewDurationSeconds" DOUBLE PRECISION,
    "firstSubmittedAt" TIMESTAMP(3),
    "lastSubmittedAt" TIMESTAMP(3),
    "submissionCount" INTEGER NOT NULL DEFAULT 0,
    "lifecycleState" "RecordLifecycleState" NOT NULL DEFAULT 'SUBMITTABLE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lab_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" TEXT NOT NULL,
    "actorType" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "metadata" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "students_registerNumber_key" ON "students"("registerNumber");

-- CreateIndex
CREATE UNIQUE INDEX "students_email_key" ON "students"("email");

-- CreateIndex
CREATE UNIQUE INDEX "faculties_email_key" ON "faculties"("email");

-- CreateIndex
CREATE UNIQUE INDEX "lab_sessions_sessionCode_key" ON "lab_sessions"("sessionCode");

-- CreateIndex
CREATE UNIQUE INDEX "lab_records_uniqueRecordCode_key" ON "lab_records"("uniqueRecordCode");

-- CreateIndex
CREATE UNIQUE INDEX "lab_records_qrToken_key" ON "lab_records"("qrToken");

-- CreateIndex
CREATE UNIQUE INDEX "lab_records_studentId_experimentId_labSessionId_key" ON "lab_records"("studentId", "experimentId", "labSessionId");

-- AddForeignKey
ALTER TABLE "lab_sessions" ADD CONSTRAINT "lab_sessions_experimentId_fkey" FOREIGN KEY ("experimentId") REFERENCES "experiments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_sessions" ADD CONSTRAINT "lab_sessions_facultyId_fkey" FOREIGN KEY ("facultyId") REFERENCES "faculties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_records" ADD CONSTRAINT "lab_records_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_records" ADD CONSTRAINT "lab_records_experimentId_fkey" FOREIGN KEY ("experimentId") REFERENCES "experiments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lab_records" ADD CONSTRAINT "lab_records_labSessionId_fkey" FOREIGN KEY ("labSessionId") REFERENCES "lab_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
