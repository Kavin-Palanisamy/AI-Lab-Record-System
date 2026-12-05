import fs from 'fs';
import { Response, NextFunction } from 'express';
import { AuthenticatedRequest, AuthUser } from '../types/index.js';
import { db, ILabRecordData } from '../prisma/db.js';
import { defaultRecordService } from '../services/recordService.js';
import { defaultStorageService } from '../services/storageService.js';
import { parseQrPayload } from '../utils/idGenerator.js';
import { ValidationError, UnauthorizedError, NotFoundError, ForbiddenError } from '../utils/errors.js';

/**
 * Normalize department name for comparison
 */
function normalizeDepartment(dept?: string): string {
  if (!dept) return '';
  const d = dept.toLowerCase().trim();
  if (/\bece\b/.test(d) || (d.includes('electronics') && d.includes('communication'))) return 'ece';
  if (/\beee\b/.test(d) || (d.includes('electrical') && d.includes('electronics')) || d.includes('electrical')) return 'eee';
  if (/\bmech\b/.test(d) || d.includes('mechanical')) return 'mech';
  if (/\bcivil\b/.test(d) || d.includes('civil')) return 'civil';
  if (/\bcse\b/.test(d) || d.includes('computer')) return 'cse';
  if (/\bit\b/.test(d) || d.includes('information technology')) return 'it';
  return d.replace(/[^a-z0-9]/g, '');
}

/**
 * Check if requesting faculty is authorized to access a record
 */
async function checkFacultyAccess(user: AuthUser, record: ILabRecordData): Promise<boolean> {
  const session = await db.getLabSessionById(record.labSessionId);

  // If this faculty is the assigned evaluator/creator for this session
  if (session && session.facultyId === user.id) {
    return true;
  }

  // Resolve faculty department (prefer authoritative DB record if present, fallback to JWT)
  const facultyRecord = await db.findFacultyById(user.id);
  const facultyDept = facultyRecord?.department || user.department;

  // Resolve target department from experiment or session's assigned faculty
  const experiment =
    record.experiment || (record.experimentId ? await db.getExperimentById(record.experimentId) : null);
  let targetDept: string | undefined = experiment?.department ?? undefined;

  if (!targetDept && session) {
    const sessionFaculty = await db.findFacultyById(session.facultyId);
    targetDept = sessionFaculty?.department;
  }
  if (!targetDept) {
    targetDept = 'Department of Electrical and Electronics Engineering';
  }

  if (!facultyDept) {
    return false;
  }

  return normalizeDepartment(facultyDept) === normalizeDepartment(targetDept);
}

/**
 * Authorize image retrieval for student or faculty
 */
async function authorizeRecordImageAccess(user: AuthUser, record: ILabRecordData): Promise<void> {
  if (user.role === 'STUDENT') {
    if (record.studentId !== user.id) {
      throw new ForbiddenError(
        'You are not authorized to access submission images belonging to another student.',
        'RECORD_OWNERSHIP_MISMATCH'
      );
    }
    return;
  }

  if (user.role === 'FACULTY') {
    const isAuthorized = await checkFacultyAccess(user, record);
    if (!isAuthorized) {
      throw new ForbiddenError(
        'Faculty member is not authorized to access laboratory submissions outside their assigned department.',
        'UNAUTHORIZED_DEPARTMENT'
      );
    }
    return;
  }

  throw new ForbiddenError('Access restricted to authenticated students and faculty members');
}

/**
 * Stream image file from storage with security headers
 */
function streamSecureImage(resolvedPath: string, res: Response, next: NextFunction): void {
  const contentType = defaultStorageService.getContentType(resolvedPath);

  res.setHeader('Content-Type', contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');

  const stream = fs.createReadStream(resolvedPath);
  stream.on('error', (err) => {
    if (!res.headersSent) {
      next(err);
    }
  });
  stream.pipe(res);
}

export async function verifyQr(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    if (!req.user) {
      throw new UnauthorizedError('Authentication required');
    }

    const { qrToken, qrPayload } = req.body;
    let token = qrToken;

    if (!token && qrPayload) {
      token = parseQrPayload(qrPayload) || qrPayload;
    }

    if (!token) {
      throw new ValidationError('A valid qrToken or qrPayload is required');
    }

    const result = await defaultRecordService.verifyQr(req.user.id, token);

    res.json({
      success: true,
      message: 'QR code verified successfully and ownership confirmed',
      data: result,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * Shared handler to securely authorize, resolve, validate, and stream
 * either the contents page image or end-of-experiment evaluation box image.
 */
async function serveRecordImage(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
  imageType: 'contents' | 'endbox'
): Promise<void> {
  try {
    if (!req.user) {
      throw new UnauthorizedError('Authentication required');
    }

    const { id: recordId } = req.params;
    if (
      !recordId ||
      recordId.includes('..') ||
      recordId.includes('/') ||
      recordId.includes('\\') ||
      recordId.includes('\0')
    ) {
      throw new ValidationError('Invalid record identifier or path traversal sequence detected', 'PATH_TRAVERSAL_DETECTED');
    }

    const record = await db.getRecordById(recordId);
    if (!record) {
      throw new NotFoundError('Laboratory record not found');
    }

    await authorizeRecordImageAccess(req.user, record);

    const relativePath = imageType === 'contents' ? record.imagePath : record.endBoxImagePath;
    if (!relativePath) {
      throw new NotFoundError(
        imageType === 'contents'
          ? 'No contents image recorded for this submission'
          : 'No end-box image recorded for this submission'
      );
    }

    let resolvedPath: string;
    try {
      resolvedPath = defaultStorageService.resolvePath(relativePath);
    } catch (err: any) {
      throw new ValidationError(err.message || 'Invalid or traversed file path', 'INVALID_PATH');
    }

    if (!fs.existsSync(resolvedPath)) {
      throw new NotFoundError(
        imageType === 'contents'
          ? 'Physical contents image file not found on disk'
          : 'Physical end-box image file not found on disk'
      );
    }

    streamSecureImage(resolvedPath, res, next);
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/records/:id/images/contents
 * Securely stream the Contents / Index page image for a submission
 */
export async function getRecordContentsImage(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  return serveRecordImage(req, res, next, 'contents');
}

/**
 * GET /api/records/:id/images/endbox
 * Securely stream the End-of-Experiment evaluation box image for a submission
 */
export async function getRecordEndBoxImage(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  return serveRecordImage(req, res, next, 'endbox');
}
