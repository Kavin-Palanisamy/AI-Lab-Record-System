import { Router } from 'express';
import {
  verifyQr,
  getRecordContentsImage,
  getRecordEndBoxImage,
} from '../controllers/recordController.js';
import { authenticate } from '../middleware/authMiddleware.js';

const router = Router();

// Require authentication for all record routes
router.use(authenticate);

router.post('/verify-qr', verifyQr);
router.get('/:id/images/contents', getRecordContentsImage);
router.get('/:id/images/endbox', getRecordEndBoxImage);

export default router;
