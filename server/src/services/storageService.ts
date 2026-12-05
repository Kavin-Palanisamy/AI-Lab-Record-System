import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

export interface SaveSubmissionPairParams {
  studentId: string;
  recordId: string;
  contentsBuffer: Buffer;
  contentsOriginalName: string;
  contentsMimeType?: string;
  endBoxBuffer: Buffer;
  endBoxOriginalName: string;
  endBoxMimeType?: string;
}

export interface SavedSubmissionPair {
  contentsRelativePath: string;
  endBoxRelativePath: string;
  contentsAbsolutePath: string;
  endBoxAbsolutePath: string;
}

export interface IStorageService {
  saveFile(fileBuffer: Buffer, originalFilename: string, mimeType: string): Promise<{ storedFilename: string; relativePath: string }>;
  saveSubmissionPair(params: SaveSubmissionPairParams): Promise<SavedSubmissionPair>;
  getFile(relativePath: string): Promise<Buffer>;
  deleteFile(relativePath: string): Promise<void>;
  deleteFiles(relativePaths: string[]): Promise<void>;
  filePhysicalExists(relativePath: string): boolean;
  getContentType(filenameOrPath: string): string;
  resolvePath(relativePath: string): string;
  getPublicUrl(relativePath: string): string;
}

export class LocalStorageService implements IStorageService {
  private baseStorageDir: string;
  private uploadDir: string;
  private submissionsDir: string;

  constructor(customUploadDir?: string) {
    if (customUploadDir) {
      this.uploadDir = customUploadDir;
      this.baseStorageDir = path.dirname(customUploadDir);
      this.submissionsDir = path.join(this.baseStorageDir, 'submissions');
    } else {
      // Robust detection: locate storage directory regardless of whether cwd is server/ or project root
      const cwd = process.cwd();
      if (fs.existsSync(path.resolve(cwd, 'storage'))) {
        this.baseStorageDir = path.resolve(cwd, 'storage');
      } else if (fs.existsSync(path.resolve(cwd, '../storage'))) {
        this.baseStorageDir = path.resolve(cwd, '../storage');
      } else {
        this.baseStorageDir = path.resolve(cwd, '../storage');
      }
      this.uploadDir = path.join(this.baseStorageDir, 'uploads');
      this.submissionsDir = path.join(this.baseStorageDir, 'submissions');
    }

    this.ensureDirectoryExists(this.uploadDir);
    this.ensureDirectoryExists(this.submissionsDir);
  }

  private ensureDirectoryExists(dir: string): void {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  private sanitizeExtension(originalFilename: string): string {
    const ext = path.extname(originalFilename || '').toLowerCase();
    if (['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
      return ext === '.jpeg' ? '.jpg' : ext;
    }
    return '.png';
  }

  private sanitizeSegment(segment: string): string {
    return (segment || 'unknown').replace(/[^a-zA-Z0-9_-]/g, '_');
  }

  /**
   * Save a single legacy file to storage/uploads
   */
  async saveFile(fileBuffer: Buffer, originalFilename: string, _mimeType: string): Promise<{ storedFilename: string; relativePath: string }> {
    this.ensureDirectoryExists(this.uploadDir);
    const ext = this.sanitizeExtension(originalFilename);
    const randomHex = crypto.randomBytes(8).toString('hex');
    const storedFilename = `record_${Date.now()}_${randomHex}${ext}`;
    const destination = path.join(this.uploadDir, storedFilename);

    await fs.promises.writeFile(destination, fileBuffer);

    return {
      storedFilename,
      relativePath: `/uploads/${storedFilename}`,
    };
  }

  /**
   * Save both Contents and End-Box images in structured directory:
   * storage/submissions/<studentId>/<recordId>/
   */
  async saveSubmissionPair(params: SaveSubmissionPairParams): Promise<SavedSubmissionPair> {
    const safeStudentId = this.sanitizeSegment(params.studentId);
    const safeRecordId = this.sanitizeSegment(params.recordId);

    const submissionDir = path.join(this.submissionsDir, safeStudentId, safeRecordId);
    this.ensureDirectoryExists(submissionDir);

    const contentsExt = this.sanitizeExtension(params.contentsOriginalName);
    const endBoxExt = this.sanitizeExtension(params.endBoxOriginalName);

    const randomSuffix = crypto.randomBytes(6).toString('hex');
    const timestamp = Date.now();

    const contentsFilename = `contents_${timestamp}_${randomSuffix}${contentsExt}`;
    const endBoxFilename = `endbox_${timestamp}_${randomSuffix}${endBoxExt}`;

    const contentsDest = path.join(submissionDir, contentsFilename);
    const endBoxDest = path.join(submissionDir, endBoxFilename);

    // Write contents file first
    await fs.promises.writeFile(contentsDest, params.contentsBuffer);

    try {
      // Write endbox file
      await fs.promises.writeFile(endBoxDest, params.endBoxBuffer);
    } catch (writeErr) {
      // Safe cleanup: delete contents file if endbox fails to write
      if (fs.existsSync(contentsDest)) {
        await fs.promises.unlink(contentsDest).catch(() => {});
      }
      throw writeErr;
    }

    return {
      contentsRelativePath: `/submissions/${safeStudentId}/${safeRecordId}/${contentsFilename}`,
      endBoxRelativePath: `/submissions/${safeStudentId}/${safeRecordId}/${endBoxFilename}`,
      contentsAbsolutePath: contentsDest,
      endBoxAbsolutePath: endBoxDest,
    };
  }

  /**
   * Resolve a relative storage path (e.g. /submissions/..., /uploads/...) to absolute path
   */
  /**
   * Determine safe Content-Type from filename or path extension
   */
  getContentType(filenameOrPath: string): string {
    const ext = path.extname(filenameOrPath || '').toLowerCase();
    switch (ext) {
      case '.jpg':
      case '.jpeg':
        return 'image/jpeg';
      case '.png':
        return 'image/png';
      case '.webp':
        return 'image/webp';
      default:
        return 'application/octet-stream';
    }
  }

  /**
   * Resolve a relative storage path (e.g. /submissions/..., /uploads/...) to absolute path
   * with strict path traversal protections.
   */
  resolvePath(relativePath: string): string {
    if (!relativePath || typeof relativePath !== 'string') {
      throw new Error('Invalid file path: path must be a non-empty string');
    }

    let decodedPath = relativePath;
    try {
      decodedPath = decodeURIComponent(relativePath);
    } catch {
      throw new Error('Malformed encoded file path');
    }

    // Explicit rejection of directory traversal, null byte injections, or Windows drive/colon paths
    if (
      relativePath.includes('..') ||
      decodedPath.includes('..') ||
      relativePath.includes('\0') ||
      decodedPath.includes('\0') ||
      /^[a-zA-Z]:/.test(relativePath) ||
      /^[a-zA-Z]:/.test(decodedPath)
    ) {
      throw new Error('Path traversal sequence detected');
    }

    const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
    const safeBase = path.resolve(this.baseStorageDir);
    const safeSubmissions = path.resolve(this.submissionsDir);
    const safeUploads = path.resolve(this.uploadDir);
    let resolved: string;

    if (normalized.startsWith('submissions/')) {
      const sub = normalized.substring('submissions/'.length);
      resolved = path.resolve(safeSubmissions, sub);
      if (!resolved.startsWith(safeSubmissions + path.sep)) {
        throw new Error('Resolved path falls outside authorized submissions directory');
      }
    } else if (normalized.startsWith('uploads/')) {
      const sub = normalized.substring('uploads/'.length);
      resolved = path.resolve(safeUploads, sub);
      if (!resolved.startsWith(safeUploads + path.sep)) {
        throw new Error('Resolved path falls outside authorized uploads directory');
      }
    } else {
      // Reject unprefixed arbitrary paths that attempt directory structure outside uploads/submissions
      if (normalized.includes('/')) {
        throw new Error('Invalid relative storage path prefix');
      }
      const candidateSubmission = path.resolve(safeSubmissions, normalized);
      if (fs.existsSync(candidateSubmission)) {
        resolved = candidateSubmission;
      } else {
        resolved = path.resolve(safeUploads, path.basename(normalized));
      }
    }

    // Boundary check: verified to reside strictly within baseStorageDir
    if (!resolved.startsWith(safeBase + path.sep)) {
      throw new Error('Resolved path falls outside authorized storage root');
    }

    return resolved;
  }

  /**
   * Verify if a file physically exists on the disk
   */
  filePhysicalExists(relativePath: string): boolean {
    if (!relativePath) return false;
    try {
      const absolutePath = this.resolvePath(relativePath);
      return fs.existsSync(absolutePath);
    } catch {
      return false;
    }
  }

  /**
   * Read file content from storage
   */
  async getFile(relativePath: string): Promise<Buffer> {
    const filePath = this.resolvePath(relativePath);
    if (!fs.existsSync(filePath)) {
      throw new Error(`File not found: ${relativePath}`);
    }
    return fs.promises.readFile(filePath);
  }

  /**
   * Delete a single file from storage
   */
  async deleteFile(relativePath: string): Promise<void> {
    if (!relativePath) return;
    const filePath = this.resolvePath(relativePath);
    if (fs.existsSync(filePath)) {
      await fs.promises.unlink(filePath);
    }
  }

  /**
   * Safe cleanup utility: delete multiple files (ignoring missing files)
   */
  async deleteFiles(relativePaths: string[]): Promise<void> {
    for (const rel of relativePaths) {
      if (!rel) continue;
      try {
        await this.deleteFile(rel);
      } catch (err) {
        console.warn(`[StorageService] Failed to clean up file ${rel}:`, err);
      }
    }
  }

  getPublicUrl(relativePath: string): string {
    return relativePath;
  }
}

export const defaultStorageService = new LocalStorageService();
