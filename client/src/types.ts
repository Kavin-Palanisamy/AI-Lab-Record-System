export type UserRole = 'STUDENT' | 'FACULTY';

export type RecordStatus = 'PENDING' | 'VERIFIED' | 'REJECTED' | 'MANUAL_REVIEW';

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  registerNumber?: string;
  className?: string;
  section?: string;
  department?: string;
}

export interface Experiment {
  id: string;
  experimentNumber: number;
  title: string;
  subject: string;
  description: string;
  endBoxPageNumber?: number;
  maxMark?: number;
  isActive?: boolean;
  department?: string;
  academicYear?: string;
  semester?: string;
  section?: string;
  createdAt: string;
}

export interface StudentRosterImportResult {
  totalRows: number;
  imported: number;
  created: number;
  updated: number;
  skipped: number;
  errors: string[];
  students: Array<{
    registerNumber: string;
    name: string;
    email: string;
    section: string;
    className: string;
    isNew: boolean;
  }>;
}

export type SessionStatus = 'DRAFT' | 'ACTIVE' | 'ENDED' | 'LOCKED';

export interface LabSession {
  id: string;
  experimentId: string;
  facultyId: string;
  sessionDate: string;
  sessionCode: string;
  subject?: string;
  className?: string;
  section?: string;
  maxMark?: number;
  startTime?: string;
  endTime?: string;
  status?: SessionStatus;
  templateVersion?: string;
  lockedAt?: string | null;
  createdAt: string;
  experiment?: Experiment;
}

export interface FacultyCorrection {
  originalMark: number | null;
  correctedMark: number;
  facultyId: string;
  timestamp: string;
  reason: string;
}

export interface LabRecord {
  id: string;
  studentId: string;
  experimentId: string;
  labSessionId: string;
  uniqueRecordCode: string;
  qrToken: string;
  templateVersion?: string;
  reviewDurationSeconds?: number;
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
  submissionTimestamp?: string | null;
  firstSubmittedAt?: string | null;
  lastSubmittedAt?: string | null;
  submissionCount?: number;
  lifecycleState?: string;
  isLocked?: boolean;
  verificationBreakdown?: VerificationBreakdown | null;
  reviewPriority?: ReviewPriorityCategory | null;
  createdAt: string;
  updatedAt: string;
  student?: {
    id: string;
    name: string;
    registerNumber: string;
    className: string;
    section: string;
  };
  experiment?: Experiment;
  labSession?: LabSession;
}

export interface AuditLog {
  id: string;
  actorType: 'STUDENT' | 'FACULTY' | 'SYSTEM';
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  metadata: string;
  createdAt: string;
}

export interface FacultyDashboardStats {
  totalSubmissions: number;
  verifiedCount: number;
  pendingReviewCount: number;
  rejectedCount: number;
  totalRecords: number;
}

export interface AiBoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TemplateRegions {
  studentNameRegion?: AiBoundingBox;
  registerNumberRegion?: AiBoundingBox;
  experimentNumberRegion?: AiBoundingBox;
  experimentTitleRegion?: AiBoundingBox;
  markRegion?: AiBoundingBox;
  signatureRegion?: AiBoundingBox;
  qrRegion?: AiBoundingBox;
}

export interface AiMarkRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  extractedMarks: number[];
  variantLabels: string[];
  isConsistent: boolean;
  discrepancyDelta: number;
  mark: number | null;
  confidence: number;
}

export interface AiTamperAnalysis {
  suspicionScore: number;
  signals: string[];
  status: 'PASS' | 'SUSPICIOUS' | 'MANUAL_REVIEW';
  details?: Record<string, any>;
}

export interface AiSignatureAnalysis {
  status: 'SIGNATURE_PRESENT' | 'SIGNATURE_NOT_FOUND' | 'SIGNATURE_UNCERTAIN';
  confidence: number;
  strokeDensity: number;
  providerName: string;
}

export interface AiLayoutAnalysis {
  isComplete: boolean;
  detectedRegions: string[];
  missingRegions: string[];
  cropWarning?: string | null;
}

export interface AiAnalysisResult {
  success: boolean;
  templateVersion?: string;
  templateRegions?: TemplateRegions;
  document: {
    studentName: string | null;
    registerNumber: string | null;
    experimentNumber: string | null;
    experimentTitle: string | null;
    date: string | null;
    mark: number | null;
    maxMark: number | null;
    facultySignaturePresent: boolean;
    qrPayload?: string | null;
    qrToken?: string | null;
    rawText?: string | null;
  };
  confidence: {
    studentName: number;
    registerNumber: number;
    experimentNumber: number;
    mark: number;
    facultySignaturePresent: number;
    overall: number;
  };
  quality?: {
    imageQuality: string;
    documentBoundaryDetected: boolean;
    perspectiveCorrected: boolean;
    qrDetected: boolean;
    markRegionFound: boolean;
    suspicionFlags: string[];
    requiresReview: boolean;
    blurScore?: number;
    brightness?: number;
    contrast?: number;
    documentCoverage?: number;
    perspectiveSeverity?: number;
    glareEstimate?: number;
    resolution?: { width: number; height: number };
    decision?: 'GOOD' | 'RETAKE_REQUIRED' | 'MANUAL_REVIEW';
  };
  markRegion?: AiMarkRegion;
  tamperAnalysis?: AiTamperAnalysis;
  signatureAnalysis?: AiSignatureAnalysis;
  layoutAnalysis?: AiLayoutAnalysis;
  retakeGuidance?: {
    decision: 'GOOD' | 'RETAKE_REQUIRED' | 'MANUAL_REVIEW';
    reason: string;
    tips: string[];
  };
  retakeReason?: string;
  guidanceTips?: string[];
  handwritingScore?: number;
  consensusMethod?: string;
  message?: string;
}

export interface SessionStats {
  sessionId: string;
  sessionCode: string;
  totalStudents: number;
  submitted: number;
  submittedCount: number;
  pending: number;
  pendingCount: number;
  verified: number;
  verifiedCount: number;
  manualReview: number;
  manualReviewCount: number;
  rejected: number;
  rejectedCount: number;
  avgReviewTimeSeconds: number;
}

export interface EvaluationReport {
  timestamp: string;
  department: string;
  markRecognition: {
    totalEvaluated: number;
    exactMatchAccuracy: number;
    withinHalfMarkAccuracy: number;
    confusionPairs: Record<string, {
      confusedForward: number;
      confusedReverse: number;
      cleanDiscriminationRate: number;
    }>;
  };
  fieldAccuracy: {
    totalEvaluated: number;
    registerNumberAccuracy: number;
  };
  securityPerformance: {
    totalUnauthorizedAttempts: number;
    unauthorizedAccepted: number;
    unauthorizedAcceptanceRate: number;
    securityInvariantMaintained: boolean;
  };
}

export type VerificationCategoryStatus = 'PASS' | 'FAIL' | 'REVIEW';

export interface VerificationBreakdown {
  identity: VerificationCategoryStatus;
  qrSecurity: VerificationCategoryStatus;
  session: VerificationCategoryStatus;
  experiment: VerificationCategoryStatus;
  documentQuality: VerificationCategoryStatus;
  ocr: VerificationCategoryStatus;
  markMatch: VerificationCategoryStatus;
  documentIntegrity: VerificationCategoryStatus;
  overallScore: 'READY_FOR_FACULTY_REVIEW' | 'MANUAL_REVIEW_REQUIRED' | 'REJECTED';
}

export type ReviewPriorityCategory =
  | 'OWNERSHIP_MISMATCH'
  | 'QR_INVALID'
  | 'QR_EXPIRED'
  | 'MARK_MISMATCH'
  | 'OCR_LOW_CONFIDENCE'
  | 'LOW_IMAGE_QUALITY'
  | 'DOCUMENT_INCOMPLETE'
  | 'SUSPICIOUS_INTEGRITY'
  | 'SIGNATURE_UNCERTAIN';

export interface CaptureChallenge {
  challengeId: string;
  recordId: string;
  nonce: string;
  expiresAt: string;
  expiresInSeconds: number;
}

export interface BulkApproveResult {
  approvedCount: number;
  skippedCount: number;
  approved: LabRecord[];
  skipped: string[];
}

export interface OCRCandidateReading {
  variant: string;
  text: string;
  score: number;
  rejected?: string;
  nonNumeric?: boolean;
}

export interface ContentsExperimentOCR {
  serialNumber?: string | null;
  experimentNumber: string | null;
  experimentTitle: string | null;
  date: string | null;
  pageNumber: string | null;
  marks: string | null;
  signatureDetected?: boolean | null;
  confidence: number;
  fieldConfidences?: Record<string, number>;
  candidates?: Record<string, OCRCandidateReading[]>;
  uncertainFields?: string[];
  flags?: string[];
}

export interface ContentsLayoutRegions {
  layoutType: string;
  imageSize?: { width: number; height: number };
  tableBoundary?: number[] | null;
  horizontalSeparatorsCount?: number;
  verticalSeparatorsCount?: number;
  columnBoundaries?: Record<string, number[]>;
  detectedRowCount?: number;
  rows?: Array<{
    rowIndex: number;
    box: number[];
    cells: Record<string, number[]>;
  }>;
}

export interface ContentsOCRResult {
  documentType: string;
  layoutType?: string;
  layoutRegions?: ContentsLayoutRegions;
  rows?: ContentsExperimentOCR[];
  experiments?: ContentsExperimentOCR[];
  processingStatus: string;
  warnings: string[];
  error?: string;
  rawOcrConfidence?: number;
  preprocessing?: {
    originalResolution?: { width: number; height: number };
    processedResolution?: { width: number; height: number };
    skewAngleDeg?: number;
    skewCorrected?: boolean;
    orientationAngleDeg?: number;
    blurScore?: number;
    brightness?: number;
    contrast?: number;
    qualityDecision?: string;
    warnings?: string[];
  };
}

export interface ArithmeticCheckResult {
  expectedTotal: number | null;
  extractedTotal: number | null;
  matches: boolean | null;
  componentsCount: number;
  componentsExpected: number;
  componentsComplete: boolean;
  warning?: string | null;
}

export interface EndBoxLayoutRegions {
  layoutType: string;
  imageSize?: { width: number; height: number };
  evaluationBoxBoundary?: number[] | null;
  horizontalSeparators?: number[];
  verticalSeparators?: number[];
  columnBoundaries?: Record<string, number[]>;
  markCells?: Array<{
    key: string;
    rowBox: number[];
    labelBox: number[];
    allottedBox: number[];
    awardedBox: number[];
  }>;
  signatureZone?: number[] | null;
  pageNumberZone?: number[] | null;
}

export interface EndBoxOCRResult {
  documentType: string;
  layoutType?: string;
  layoutRegions?: EndBoxLayoutRegions;
  experimentNumber: string | null;
  pageNumber?: string | null;
  marks?: {
    preLab: string | null;
    execution: string | null;
    result: string | null;
    postLab: string | null;
    labRecord: string | null;
    total: string | null;
  };
  maxMarks?: Record<string, string | null>;
  signatureDetected: boolean | null;
  signatureText?: string | null;
  resultSummary?: string | null;
  confidence?: number;
  fieldConfidences?: Record<string, number>;
  candidates?: Record<string, OCRCandidateReading[]>;
  uncertainFields?: string[];
  arithmeticCheck?: ArithmeticCheckResult | null;
  processingStatus: string;
  warnings: string[];
  error?: string;
  rawOcrConfidence?: number;
  preprocessing?: Record<string, any>;
}

export interface PairOCRProcessingResult {
  success: boolean;
  processingStatus: 'completed' | 'partial' | 'failed' | 'unavailable';
  ocrProvider: string;
  contents?: ContentsOCRResult;
  endbox?: EndBoxOCRResult;
  warnings?: string[];
  error?: string;
  processedAt?: string;
}

export interface FacultyDatabaseInfo {
  experimentNumber: number | null;
  experimentTitle: string | null;
  expectedEndBoxPageNumber: number | null;
  maxMark: number | null;
  sessionDate: string | null;
  detectedMark: number | null;
  facultyAwardedMark: number | null;
  markVerificationStatus: string | null;
}

export type FacultyOcrVerificationStatus =
  | 'CONFIRMED'
  | 'CORRECTED'
  | 'UNREADABLE'
  | 'RETAKE_REQUESTED';

export interface FacultyOcrVerificationItem {
  id: string;
  recordId: string;
  documentSection: 'contents' | 'endbox';
  rowIndex: number;
  fieldKey: string;
  originalOcrValue: string | null;
  originalConfidence: number | null;
  facultyValue: string | null;
  verificationStatus: FacultyOcrVerificationStatus;
  notes: string | null;
  verifiedByFacultyId: string;
  verifiedByName: string;
  verifiedAt: string;
  updatedAt: string;
}

export interface FacultyArithmeticSummary {
  expectedTotal: number | null;
  effectiveTotal: number | null;
  matches: boolean | null;
  componentsCount: number;
  componentsExpected: number;
}

export type CrossStudentReuseClassification =
  | 'EXACT_DUPLICATE'
  | 'HIGH_VISUAL_SIMILARITY'
  | 'PARTIAL_DOCUMENT_SIMILARITY'
  | 'NO_SIGNIFICANT_SIMILARITY'
  | 'INSUFFICIENT_EVIDENCE';

export type CrossStudentReuseReviewStatus =
  | 'PENDING_REVIEW'
  | 'LEGITIMATE_SIMILARITY_CONFIRMED'
  | 'FLAGGED_FOR_INVESTIGATION'
  | 'REVIEWED'
  | 'FRESH_EVIDENCE_REQUESTED';

export interface CrossStudentReuseMatchItem {
  id: string;
  recordId: string;
  studentId: string;
  matchedRecordId: string | null;
  matchedStudentId: string | null;
  matchedStudentName: string | null;
  matchedStudentRegisterNumber: string | null;
  matchedRecordCode: string | null;
  matchedExperimentTitle: string | null;
  matchedExperimentNumber: number | null;
  matchedSubmissionTimestamp: string | null;
  hasMatchedContentsImage: boolean;
  hasMatchedEndBoxImage: boolean;
  classification: CrossStudentReuseClassification;
  classificationLabel: string;
  exactHashMatch: boolean;
  matchedImageTypes: string[];
  imageSimilarityScore: number;
  documentContentSimilarity: number;
  layoutStructureSimilarity: number;
  handwritingRegionSimilarity: number;
  reasons: string[];
  evidence: {
    imageMetrics?: Record<string, any>;
    documentMetrics?: Record<string, any>;
    matchedRegions?: Array<{
      imageType: 'INDEX' | 'END_BOX';
      label: string;
      similarity: number;
      boxCurrent: number[];
      boxMatched: number[];
    }>;
    performanceMetrics?: Record<string, any>;
    thresholdsNote?: string;
  };
  reviewStatus: CrossStudentReuseReviewStatus;
  reviewedByFacultyId: string | null;
  reviewedByName: string | null;
  reviewNotes: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}




