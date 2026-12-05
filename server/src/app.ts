import express, { Express } from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import apiRouter from './routes/index.js';
import { errorHandler } from './middleware/errorHandler.js';
import { observabilityMiddleware, getSystemMetrics } from './middleware/observability.js';
import { config, isPilotMode } from './config.js';
import { db } from './prisma/db.js';

export function createApp(): Express {
  const app = express();

  // CORS configuration
  app.use(
    cors({
      origin: true,
      credentials: true,
    })
  );

  // Observability & Request Tracing Middleware
  app.use(observabilityMiddleware);

  app.use(express.json({ limit: '15mb' }));
  app.use(express.urlencoded({ extended: true, limit: '15mb' }));

  // Static storage path for legitimate legacy assets (private submissions live in storage/submissions)
  const uploadDir = fs.existsSync(path.resolve(process.cwd(), 'storage/uploads'))
    ? path.resolve(process.cwd(), 'storage/uploads')
    : path.resolve(process.cwd(), '../storage/uploads');
  if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
  }
  app.use(
    '/uploads',
    (req, res, next) => {
      let decoded = req.path;
      try {
        decoded = decodeURIComponent(req.path);
      } catch {
        res.status(400).json({ success: false, code: 'INVALID_PATH', message: 'Malformed path' });
        return;
      }
      if (
        req.originalUrl.includes('..') ||
        req.path.includes('..') ||
        decoded.includes('..') ||
        decoded.includes('\0') ||
        decoded.toLowerCase().includes('submissions')
      ) {
        res.status(403).json({
          success: false,
          code: 'FORBIDDEN_STATIC_ACCESS',
          message: 'Private submission files cannot be accessed via static URLs',
        });
        return;
      }
      next();
    },
    express.static(uploadDir, {
      dotfiles: 'ignore',
      index: false,
      setHeaders: (res) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
      },
    })
  );

  // Explicitly block any direct unauthenticated static access to /submissions
  app.use('/submissions', (_req, res) => {
    res.status(403).json({
      success: false,
      code: 'FORBIDDEN_STATIC_ACCESS',
      message: 'Private submissions require authenticated API retrieval',
    });
  });

  // Health check endpoint
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'healthy',
      service: 'AI-Powered Secure Laboratory Record & Mark Management System',
      version: '1.0.0',
      pilotMode: isPilotMode(),
      timestamp: new Date().toISOString(),
    });
  });

  // Detailed Health Check for Production / Pilot Observability
  app.get('/api/health/detailed', async (_req, res) => {
    let dbStatus = 'healthy';
    try {
      const students = await db.getAllStudents();
      if (students.length === 0) dbStatus = 'initializing';
    } catch {
      dbStatus = 'degraded';
    }

    const storageStatus = fs.existsSync(uploadDir) ? 'healthy' : 'unavailable';

    res.json({
      status: dbStatus === 'healthy' && storageStatus === 'healthy' ? 'healthy' : 'degraded',
      service: 'SecureLab',
      pilotMode: isPilotMode(),
      environment: config.nodeEnv,
      databaseMode: db.getDatabaseMode(),
      components: {
        database: dbStatus,
        storage: storageStatus,
      },
      metrics: getSystemMetrics(),
      retentionPolicy: config.retention,
      timestamp: new Date().toISOString(),
    });
  });

  // Mount API router
  app.use('/api', apiRouter);

  // Centralized Error Handling Middleware
  app.use(errorHandler);

  return app;
}
