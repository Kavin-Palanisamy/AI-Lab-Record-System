-- CreateTable
CREATE TABLE "document_fingerprints" (
    "id" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "imageType" TEXT NOT NULL,
    "exactSha256" TEXT NOT NULL,
    "pHash" TEXT NOT NULL,
    "dHash" TEXT NOT NULL,
    "aHash" TEXT NOT NULL,
    "cropHashesJson" TEXT,
    "spatialVectorJson" TEXT,
    "layoutSignatureJson" TEXT,
    "handwritingVectorJson" TEXT,
    "orientationDeg" INTEGER NOT NULL DEFAULT 0,
    "width" INTEGER NOT NULL DEFAULT 0,
    "height" INTEGER NOT NULL DEFAULT 0,
    "provider" TEXT NOT NULL DEFAULT 'node-fallback-v1',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_fingerprints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cross_student_reuse_matches" (
    "id" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "matchedRecordId" TEXT,
    "matchedStudentId" TEXT,
    "classification" TEXT NOT NULL,
    "exactHashMatch" BOOLEAN NOT NULL DEFAULT false,
    "matchedImageTypes" TEXT NOT NULL DEFAULT '',
    "imageSimilarityScore" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "documentContentSimilarity" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "layoutStructureSimilarity" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "handwritingRegionSimilarity" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "reasonsJson" TEXT NOT NULL,
    "evidenceJson" TEXT NOT NULL,
    "reviewStatus" TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
    "reviewedByFacultyId" TEXT,
    "reviewedByName" TEXT,
    "reviewNotes" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cross_student_reuse_matches_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "document_fingerprints_exactSha256_idx" ON "document_fingerprints"("exactSha256");

-- CreateIndex
CREATE INDEX "document_fingerprints_studentId_idx" ON "document_fingerprints"("studentId");

-- CreateIndex
CREATE UNIQUE INDEX "document_fingerprints_recordId_imageType_key" ON "document_fingerprints"("recordId", "imageType");

-- CreateIndex
CREATE INDEX "cross_student_reuse_matches_recordId_idx" ON "cross_student_reuse_matches"("recordId");

-- CreateIndex
CREATE INDEX "cross_student_reuse_matches_matchedRecordId_idx" ON "cross_student_reuse_matches"("matchedRecordId");

-- CreateIndex
CREATE INDEX "cross_student_reuse_matches_studentId_idx" ON "cross_student_reuse_matches"("studentId");

-- AddForeignKey
ALTER TABLE "document_fingerprints" ADD CONSTRAINT "document_fingerprints_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "lab_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cross_student_reuse_matches" ADD CONSTRAINT "cross_student_reuse_matches_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "lab_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cross_student_reuse_matches" ADD CONSTRAINT "cross_student_reuse_matches_reviewedByFacultyId_fkey" FOREIGN KEY ("reviewedByFacultyId") REFERENCES "faculties"("id") ON DELETE SET NULL ON UPDATE CASCADE;
