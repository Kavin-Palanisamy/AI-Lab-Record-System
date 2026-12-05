-- CreateTable
CREATE TABLE "faculty_ocr_verifications" (
    "id" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "documentSection" TEXT NOT NULL,
    "rowIndex" INTEGER NOT NULL DEFAULT 0,
    "fieldKey" TEXT NOT NULL,
    "originalOcrValue" TEXT,
    "originalConfidence" DOUBLE PRECISION,
    "facultyValue" TEXT,
    "verificationStatus" TEXT NOT NULL,
    "notes" TEXT,
    "verifiedByFacultyId" TEXT NOT NULL,
    "verifiedByName" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "faculty_ocr_verifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "faculty_ocr_verifications_recordId_idx" ON "faculty_ocr_verifications"("recordId");

-- CreateIndex
CREATE UNIQUE INDEX "faculty_ocr_verifications_recordId_documentSection_rowIndex_key" ON "faculty_ocr_verifications"("recordId", "documentSection", "rowIndex", "fieldKey");

-- AddForeignKey
ALTER TABLE "faculty_ocr_verifications" ADD CONSTRAINT "faculty_ocr_verifications_recordId_fkey" FOREIGN KEY ("recordId") REFERENCES "lab_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "faculty_ocr_verifications" ADD CONSTRAINT "faculty_ocr_verifications_verifiedByFacultyId_fkey" FOREIGN KEY ("verifiedByFacultyId") REFERENCES "faculties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
