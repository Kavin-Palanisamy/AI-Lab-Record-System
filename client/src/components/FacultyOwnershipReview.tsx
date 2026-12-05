/**
 * Phase 7: Faculty Document Ownership Review Panel
 *
 * Shows faculty the full ownership verification evidence for a record.
 * Allows: Approve / Reject / Request Retake
 *
 * Privacy rules enforced server-side:
 *  - This panel may receive prior student ID from audit logs (faculty-only)
 *  - Student-facing UI must NEVER receive this information
 */

import React, { useState, useEffect } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  XCircle,
  CheckCircle2,
  AlertTriangle,
  User,
  FileText,
  RefreshCw,
  Hash,
  Eye,
  BookOpen,
  Clock,
  Search,
  ThumbsUp,
  ThumbsDown,
  RotateCcw,
  ZoomIn,
  Check,
  Edit3,
} from 'lucide-react';
import { api } from '../services/api';
import {
  PairOCRProcessingResult,
  FacultyDatabaseInfo,
  FacultyOcrVerificationItem,
  FacultyArithmeticSummary,
  OCRCandidateReading,
  CrossStudentReuseMatchItem,
} from '../types';

// ─── Types ────────────────────────────────────────────────────────────────────
interface AuditEntry {
  id:         string;
  action:     string;
  actorType:  string;
  actorId:    string;
  metadata:   Record<string, any>;
  createdAt:  string;
}

interface FacultyOwnershipData {
  recordId:                 string;
  studentId:                string;
  studentName?:             string | null;
  studentRegisterNumber?:   string | null;
  status:                   string;
  reviewReason:             string | null;
  aiExtractedData?:         PairOCRProcessingResult | null;
  facultyVerifications?:    FacultyOcrVerificationItem[];
  facultyArithmeticSummary?: FacultyArithmeticSummary | null;
  crossStudentReuseMatches?: CrossStudentReuseMatchItem[];
  databaseInfo?:            FacultyDatabaseInfo | null;
  ownershipAudit:           AuditEntry[];
}

interface Props {
  recordId:   string;
  recordCode: string;
  studentName?: string;
  onClose?:   () => void;
  onAction?:  () => void;
}

// ─── Signal Chip ──────────────────────────────────────────────────────────────
const Chip: React.FC<{
  label: string;
  value: boolean | null | string;
  good?: string;
  bad?: string;
}> = ({ label, value, good = 'YES', bad = 'NO' }) => {
  const isGood = value === true || value === 'PASS' || value === 'CONSISTENT';
  const isNull = value === null || value === undefined;
  const color  = isNull ? '#94a3b8' : isGood ? '#10b981' : '#ef4444';
  const bg     = isNull ? 'rgba(148,163,184,0.1)' : isGood ? 'rgba(16,185,129,0.1)' : 'rgba(239,68,68,0.1)';

  return (
    <div style={{
      padding: '8px 12px',
      borderRadius: '8px',
      border: `1px solid ${color}30`,
      background: bg,
      display: 'flex',
      flexDirection: 'column',
      gap: '2px',
    }}>
      <div style={{ fontSize: '10px', color: '#64748b', fontWeight: 600, letterSpacing: '0.5px' }}>{label.toUpperCase()}</div>
      <div style={{ fontSize: '13px', fontWeight: 700, color }}>
        {isNull ? 'N/A' : value === true ? good : value === false ? bad : String(value)}
      </div>
    </div>
  );
};

// ─── Action Button ────────────────────────────────────────────────────────────
const ActionButton: React.FC<{
  label:    string;
  icon:     React.ReactNode;
  variant:  'approve' | 'reject' | 'retake';
  onClick:  () => void;
  loading:  boolean;
}> = ({ label, icon, variant, onClick, loading }) => {
  const colors: Record<string, { bg: string; border: string; color: string }> = {
    approve: { bg: 'rgba(16, 185, 129, 0.12)', border: 'rgba(16, 185, 129, 0.35)', color: '#10b981' },
    reject:  { bg: 'rgba(239, 68, 68, 0.12)',  border: 'rgba(239, 68, 68, 0.35)',  color: '#ef4444' },
    retake:  { bg: 'rgba(245, 158, 11, 0.12)', border: 'rgba(245, 158, 11, 0.35)', color: '#f59e0b' },
  };
  const c = colors[variant];

  return (
    <button
      onClick={onClick}
      disabled={loading}
      style={{
        flex: 1,
        padding: '12px 16px',
        borderRadius: '10px',
        border: `1px solid ${c.border}`,
        background: c.bg,
        color: c.color,
        fontSize: '14px',
        fontWeight: 700,
        cursor: loading ? 'not-allowed' : 'pointer',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '8px',
        opacity: loading ? 0.6 : 1,
        transition: 'all 0.2s ease',
      }}
    >
      {loading ? <RefreshCw size={14} style={{ animation: 'spin 1s linear infinite' }} /> : icon}
      {label}
    </button>
  );
};

// ─── Non-destructive Canvas Region Crop Preview ──────────────────────────────
const OriginalRegionCrop: React.FC<{
  imageUrl: string | null;
  box?: number[] | null;
  sourceSize?: { width: number; height: number } | null;
  maxWidth?: number;
  maxHeight?: number;
  label: string;
  onZoom?: (url: string, title: string) => void;
}> = ({ imageUrl, box, sourceSize, maxWidth = 112, maxHeight = 36, label, onZoom }) => {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const [croppedDataUrl, setCroppedDataUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!imageUrl || !box || box.length < 4) {
      setCroppedDataUrl(null);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      const canvas = canvasRef.current;
      if (!canvas) return;
      const refW = sourceSize?.width && sourceSize.width > 0 ? sourceSize.width : img.naturalWidth;
      const refH = sourceSize?.height && sourceSize.height > 0 ? sourceSize.height : img.naturalHeight;
      const sxScale = img.naturalWidth / refW;
      const syScale = img.naturalHeight / refH;

      const pad = 6;
      const sx = Math.max(0, Math.floor(box[0] * sxScale) - pad);
      const sy = Math.max(0, Math.floor(box[1] * syScale) - pad);
      const ex = Math.min(img.naturalWidth, Math.ceil(box[2] * sxScale) + pad);
      const ey = Math.min(img.naturalHeight, Math.ceil(box[3] * syScale) + pad);
      const sw = Math.max(4, ex - sx);
      const sh = Math.max(4, ey - sy);

      const scale = Math.min(maxWidth / sw, maxHeight / sh, 2.5);
      const dw = Math.max(24, Math.round(sw * scale));
      const dh = Math.max(18, Math.round(sh * scale));
      canvas.width = dw;
      canvas.height = dh;

      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, dw, dh);
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);

      try {
        // Also generate higher-res crop URL for modal inspection
        const hiCanvas = document.createElement('canvas');
        hiCanvas.width = sw;
        hiCanvas.height = sh;
        const hiCtx = hiCanvas.getContext('2d');
        if (hiCtx) {
          hiCtx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
          setCroppedDataUrl(hiCanvas.toDataURL('image/png'));
        }
      } catch {
        setCroppedDataUrl(null);
      }
    };
    img.src = imageUrl;
    return () => {
      cancelled = true;
    };
  }, [imageUrl, box?.[0], box?.[1], box?.[2], box?.[3], sourceSize?.width, sourceSize?.height, maxWidth, maxHeight]);

  if (!imageUrl || !box || box.length < 4) {
    return (
      <span style={{ fontSize: '9px', color: '#64748b', fontStyle: 'italic' }}>
        No crop box
      </span>
    );
  }

  return (
    <canvas
      ref={canvasRef}
      title={`Click to zoom original crop: ${label}`}
      onClick={() => onZoom && onZoom(croppedDataUrl || imageUrl, `Original Image Crop — ${label}`)}
      style={{
        borderRadius: '4px',
        border: '1px solid rgba(56, 189, 248, 0.35)',
        background: '#090d16',
        cursor: onZoom ? 'pointer' : 'default',
        display: 'block',
        flexShrink: 0,
      }}
    />
  );
};

// ─── Main Component ───────────────────────────────────────────────────────────
export const FacultyOwnershipReview: React.FC<Props> = ({
  recordId,
  recordCode,
  studentName,
  onClose,
  onAction,
}) => {
  const [loading, setLoading]   = useState(true);
  const [data, setData]         = useState<FacultyOwnershipData | null>(null);
  const [error, setError]       = useState<string | null>(null);
  const [notes, setNotes]       = useState('');
  const [acting, setActing]     = useState<string | null>(null);
  const [actionDone, setActionDone] = useState<string | null>(null);
  const [ocrRunning, setOcrRunning] = useState(false);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [showRegionsOverlay, setShowRegionsOverlay] = useState(true);

  // Phase 7.3: Field-level Faculty OCR Verification states
  const [verifyingKey, setVerifyingKey] = useState<string | null>(null);
  const [activeEditor, setActiveEditor] = useState<{
    compositeKey: string;
    mode: 'CORRECTED' | 'RETAKE_REQUESTED';
    documentSection: 'contents' | 'endbox';
    rowIndex: number;
    fieldKey: string;
    value: string;
    notes: string;
    requestRecordRetake: boolean;
  } | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);

  // Phase 4: Secure Image Retrieval States
  const [contentsImageUrl, setContentsImageUrl] = useState<string | null>(null);
  const [endBoxImageUrl, setEndBoxImageUrl] = useState<string | null>(null);
  const [contentsLoading, setContentsLoading] = useState(true);
  const [endBoxLoading, setEndBoxLoading] = useState(true);
  const [contentsError, setContentsError] = useState<string | null>(null);
  const [endBoxError, setEndBoxError] = useState<string | null>(null);
  const [zoomedImage, setZoomedImage] = useState<{ url: string; title: string } | null>(null);

  // Phase 8: Cross-Student Document Reuse comparison states
  const [reuseRunning, setReuseRunning] = useState(false);
  const [reuseActingId, setReuseActingId] = useState<string | null>(null);
  const [reuseError, setReuseError] = useState<string | null>(null);
  const [reuseNotesById, setReuseNotesById] = useState<Record<string, string>>({});
  const [matchedImages, setMatchedImages] = useState<Record<string, { contentsUrl?: string; endBoxUrl?: string }>>({});

  const token = localStorage.getItem('token');

  useEffect(() => {
    fetchDetails();

    let active = true;
    let cBlobUrl: string | null = null;
    let eBlobUrl: string | null = null;

    async function loadSubmissionImages() {
      setContentsLoading(true);
      setEndBoxLoading(true);
      setContentsError(null);
      setEndBoxError(null);

      try {
        const url = await api.getRecordContentsBlobUrl(recordId);
        if (active) {
          cBlobUrl = url;
          setContentsImageUrl(url);
        }
      } catch (err: any) {
        if (active) setContentsError(err.message || 'Contents image unavailable');
      } finally {
        if (active) setContentsLoading(false);
      }

      try {
        const url = await api.getRecordEndBoxBlobUrl(recordId);
        if (active) {
          eBlobUrl = url;
          setEndBoxImageUrl(url);
        }
      } catch (err: any) {
        if (active) setEndBoxError(err.message || 'End-box image unavailable');
      } finally {
        if (active) setEndBoxLoading(false);
      }
    }

    loadSubmissionImages();

    return () => {
      active = false;
      if (cBlobUrl) window.URL.revokeObjectURL(cBlobUrl);
      if (eBlobUrl) window.URL.revokeObjectURL(eBlobUrl);
    };
  }, [recordId]);

  // Phase 8: Lazy-load matched peer submission images securely for faculty side-by-side review
  useEffect(() => {
    const matches = data?.crossStudentReuseMatches || [];
    const peerIdsToLoad = matches
      .filter((m) => m.matchedRecordId && !matchedImages[m.matchedRecordId])
      .map((m) => ({
        matchedRecordId: m.matchedRecordId!,
        hasC: m.hasMatchedContentsImage,
        hasE: m.hasMatchedEndBoxImage,
      }));
    if (peerIdsToLoad.length === 0) return;

    let active = true;
    const loadedUrls: string[] = [];

    (async () => {
      for (const item of peerIdsToLoad) {
        let contentsUrl: string | undefined;
        let endBoxUrl: string | undefined;
        if (item.hasC) {
          try {
            contentsUrl = await api.getRecordContentsBlobUrl(item.matchedRecordId);
            loadedUrls.push(contentsUrl);
          } catch {}
        }
        if (item.hasE) {
          try {
            endBoxUrl = await api.getRecordEndBoxBlobUrl(item.matchedRecordId);
            loadedUrls.push(endBoxUrl);
          } catch {}
        }
        if (active && (contentsUrl || endBoxUrl)) {
          setMatchedImages((prev) => ({
            ...prev,
            [item.matchedRecordId]: { contentsUrl, endBoxUrl },
          }));
        }
      }
    })();

    return () => {
      active = false;
      for (const u of loadedUrls) {
        try { window.URL.revokeObjectURL(u); } catch {}
      }
    };
  }, [data?.crossStudentReuseMatches]);

  const fetchDetails = async () => {
    setLoading(true);
    setError(null);
    try {
      const res  = await fetch(`/api/faculty/records/${recordId}/ownership-details`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || 'Failed to load');
      setData(json.data);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  const doAction = async (action: 'approve' | 'reject' | 'retake') => {
    setActing(action);
    try {
      const endpoint = {
        approve: 'ownership-approve',
        reject:  'ownership-reject',
        retake:  'ownership-retake',
      }[action];

      const body = action === 'approve'
        ? { notes }
        : { reason: notes };

      const res = await fetch(`/api/faculty/records/${recordId}/${endpoint}`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body:    JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.message || 'Action failed');

      setActionDone(action);
      if (onAction) onAction();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setActing(null);
    }
  };

  const handleRunOcr = async () => {
    setOcrRunning(true);
    setOcrError(null);
    try {
      const ocrResult = await api.runRecordOcrExtraction(recordId);
      setData((prev) => (prev ? { ...prev, aiExtractedData: ocrResult } : prev));
    } catch (e: any) {
      setOcrError(e.message || 'Failed to execute OCR extraction');
    } finally {
      setOcrRunning(false);
    }
  };

  const getFieldVerification = (
    documentSection: 'contents' | 'endbox',
    rowIndex: number,
    fieldKey: string
  ): FacultyOcrVerificationItem | undefined => {
    return data?.facultyVerifications?.find(
      (v) => v.documentSection === documentSection && v.rowIndex === rowIndex && v.fieldKey === fieldKey
    );
  };

  const handleVerifyField = async (payload: {
    documentSection: 'contents' | 'endbox';
    rowIndex: number;
    fieldKey: string;
    action: 'CONFIRMED' | 'CORRECTED' | 'UNREADABLE' | 'RETAKE_REQUESTED';
    facultyValue?: string;
    notes?: string;
    requestRecordRetake?: boolean;
  }) => {
    const compositeKey = `${payload.documentSection}:${payload.rowIndex}:${payload.fieldKey}`;
    setVerifyingKey(compositeKey);
    setFieldError(null);
    try {
      const resData = await api.verifyFacultyOcrField(recordId, payload);
      setData((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          facultyVerifications: resData.facultyVerifications,
          facultyArithmeticSummary: resData.facultyArithmeticSummary,
          status:
            payload.action === 'RETAKE_REQUESTED' && payload.requestRecordRetake
              ? 'MANUAL_REVIEW'
              : prev.status,
        };
      });
      setActiveEditor(null);
      // Keep the review modal open so faculty can continue verifying additional fields
      try {
        const res = await fetch(`/api/faculty/records/${recordId}/ownership-details`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (res.ok) {
          const refreshed = await res.json();
          if (refreshed?.data) setData(refreshed.data);
        }
      } catch {}
    } catch (e: any) {
      setFieldError(e.message || 'Failed to save field verification');
    } finally {
      setVerifyingKey(null);
    }
  };

  const handleRunReuseAnalysis = async () => {
    setReuseRunning(true);
    setReuseError(null);
    try {
      const resData = await api.runCrossStudentReuseAnalysis(recordId);
      setData((prev) => (prev ? { ...prev, crossStudentReuseMatches: resData.matches } : prev));
      const refreshed = await fetch(`/api/faculty/records/${recordId}/ownership-details`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (refreshed.ok) {
        const j = await refreshed.json();
        if (j?.data) setData(j.data);
      }
    } catch (e: any) {
      setReuseError(e.message || 'Failed to run cross-student similarity comparison');
    } finally {
      setReuseRunning(false);
    }
  };

  const handleReuseReviewAction = async (
    matchId: string,
    action: 'CONFIRM_LEGITIMATE' | 'FLAG_INVESTIGATION' | 'MARK_REVIEWED' | 'REQUEST_FRESH_EVIDENCE'
  ) => {
    setReuseActingId(matchId);
    setReuseError(null);
    try {
      await api.reviewCrossStudentReuseMatch(recordId, {
        matchId,
        action,
        notes: reuseNotesById[matchId] || undefined,
      });
      const refreshed = await fetch(`/api/faculty/records/${recordId}/ownership-details`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (refreshed.ok) {
        const j = await refreshed.json();
        if (j?.data) setData(j.data);
      }
    } catch (e: any) {
      setReuseError(e.message || 'Failed to save cross-student reuse review');
    } finally {
      setReuseActingId(null);
    }
  };

  const renderFieldVerificationRow = (params: {
    documentSection: 'contents' | 'endbox';
    rowIndex: number;
    fieldKey: string;
    label: string;
    originalValue: string | number | null | undefined;
    confidence?: number | null;
    candidates?: OCRCandidateReading[];
    isUncertain?: boolean;
    cropImageUrl: string | null;
    cropBox?: number[] | null;
    cropSourceSize?: { width: number; height: number } | null;
  }) => {
    const {
      documentSection,
      rowIndex,
      fieldKey,
      label,
      originalValue,
      confidence,
      candidates,
      isUncertain,
      cropImageUrl,
      cropBox,
      cropSourceSize,
    } = params;
    const compositeKey = `${documentSection}:${rowIndex}:${fieldKey}`;
    const ver = getFieldVerification(documentSection, rowIndex, fieldKey);
    const strOrig =
      originalValue !== undefined && originalValue !== null && String(originalValue).trim() !== ''
        ? String(originalValue)
        : null;
    const busy = verifyingKey === compositeKey;
    const isEditingThis = activeEditor?.compositeKey === compositeKey;

    const statusBadgeStyle = (status?: string) => {
      if (status === 'CONFIRMED') return { bg: 'rgba(16, 185, 129, 0.16)', border: 'rgba(16, 185, 129, 0.45)', color: '#34d399', text: 'CONFIRMED' };
      if (status === 'CORRECTED') return { bg: 'rgba(56, 189, 248, 0.16)', border: 'rgba(56, 189, 248, 0.45)', color: '#38bdf8', text: 'CORRECTED' };
      if (status === 'UNREADABLE') return { bg: 'rgba(239, 68, 68, 0.16)', border: 'rgba(239, 68, 68, 0.45)', color: '#f87171', text: 'UNREADABLE' };
      if (status === 'RETAKE_REQUESTED') return { bg: 'rgba(245, 158, 11, 0.18)', border: 'rgba(245, 158, 11, 0.45)', color: '#fbbf24', text: 'RETAKE REQUESTED' };
      return { bg: 'rgba(100, 116, 139, 0.16)', border: 'rgba(100, 116, 139, 0.35)', color: '#94a3b8', text: 'UNVERIFIED' };
    };
    const badge = statusBadgeStyle(ver?.verificationStatus);

    return (
      <div
        key={compositeKey}
        data-testid={`ocr-field-${compositeKey}`}
        style={{
          padding: '8px 10px',
          borderRadius: '8px',
          background: 'rgba(15, 23, 42, 0.72)',
          border: `1px solid ${ver ? badge.border : isUncertain ? 'rgba(245, 158, 11, 0.45)' : 'rgba(51, 65, 85, 0.45)'}`,
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
        }}
      >
        {/* Top Row: Label, Status Badge, Crop */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '11px', fontWeight: 700, color: '#e2e8f0' }}>{label}</span>
            <span
              style={{
                fontSize: '9px',
                fontWeight: 700,
                padding: '1px 6px',
                borderRadius: '999px',
                background: badge.bg,
                border: `1px solid ${badge.border}`,
                color: badge.color,
              }}
            >
              {badge.text}
            </span>
            {isUncertain && (
              <span style={{ fontSize: '9px', color: '#fbbf24', fontWeight: 700 }}>[LOW CONF / UNCERTAIN]</span>
            )}
          </div>
          <OriginalRegionCrop
            imageUrl={cropImageUrl}
            box={cropBox}
            sourceSize={cropSourceSize}
            label={`${documentSection === 'contents' ? `Row ${rowIndex + 1} ` : ''}${label}`}
            onZoom={(url, title) => setZoomedImage({ url, title })}
          />
        </div>

        {/* Values Layer: Always preserve original OCR + show Faculty Confirmed/Corrected value separately */}
        <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', fontSize: '11px', alignItems: 'baseline' }}>
          <div style={{ color: '#cbd5e1' }}>
            <span style={{ color: '#94a3b8' }}>Original OCR: </span>
            <strong style={{ color: isUncertain ? '#fbbf24' : '#f8fafc' }}>{strOrig ?? 'null'}</strong>
            {confidence != null && (
              <span style={{ color: '#64748b', fontSize: '10px', marginLeft: '4px' }}>
                ({Math.round(confidence * 100)}%)
              </span>
            )}
          </div>
          {ver && (
            <div style={{ color: badge.color }}>
              <span style={{ color: '#94a3b8' }}>Faculty Value: </span>
              <strong>
                {ver.verificationStatus === 'UNREADABLE'
                  ? 'Marked Unreadable'
                  : ver.verificationStatus === 'RETAKE_REQUESTED'
                  ? 'Clearer Image Requested'
                  : ver.facultyValue ?? 'null'}
              </strong>
              <span style={{ color: '#64748b', fontSize: '10px', marginLeft: '6px' }}>
                by {ver.verifiedByName} · {new Date(ver.updatedAt || ver.verifiedAt).toLocaleTimeString()}
              </span>
            </div>
          )}
        </div>

        {/* Multi-variant OCR candidates */}
        {candidates && candidates.length > 0 && (
          <div style={{ fontSize: '10px', color: '#fbbf24' }}>
            Candidates: {candidates.map((c) => `${c.variant}:${c.text}(${Math.round(c.score * 100)}%)`).join(', ')}
          </div>
        )}

        {ver?.notes && (
          <div style={{ fontSize: '10px', color: '#94a3b8', fontStyle: 'italic' }}>
            Faculty Note: {ver.notes}
          </div>
        )}

        {/* Controls */}
        <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap', marginTop: '2px' }}>
          <button
            type="button"
            disabled={busy || !strOrig}
            onClick={() =>
              handleVerifyField({
                documentSection,
                rowIndex,
                fieldKey,
                action: 'CONFIRMED',
              })
            }
            title={!strOrig ? 'Empty OCR extraction cannot be confirmed; use Correct or Mark Unreadable' : 'Confirm OCR extraction'}
            style={{
              padding: '3px 8px',
              fontSize: '10px',
              fontWeight: 600,
              borderRadius: '5px',
              border: '1px solid rgba(16, 185, 129, 0.4)',
              background: ver?.verificationStatus === 'CONFIRMED' ? 'rgba(16, 185, 129, 0.25)' : 'rgba(16, 185, 129, 0.1)',
              color: !strOrig ? '#475569' : '#34d399',
              cursor: busy || !strOrig ? 'not-allowed' : 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '3px',
            }}
          >
            <Check size={10} /> Confirm
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() =>
              setActiveEditor({
                compositeKey,
                mode: 'CORRECTED',
                documentSection,
                rowIndex,
                fieldKey,
                value: ver?.facultyValue ?? strOrig ?? '',
                notes: ver?.notes ?? '',
                requestRecordRetake: false,
              })
            }
            style={{
              padding: '3px 8px',
              fontSize: '10px',
              fontWeight: 600,
              borderRadius: '5px',
              border: '1px solid rgba(56, 189, 248, 0.4)',
              background: ver?.verificationStatus === 'CORRECTED' ? 'rgba(56, 189, 248, 0.25)' : 'rgba(56, 189, 248, 0.1)',
              color: '#38bdf8',
              cursor: busy ? 'not-allowed' : 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '3px',
            }}
          >
            <Edit3 size={10} /> Correct
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() =>
              handleVerifyField({
                documentSection,
                rowIndex,
                fieldKey,
                action: 'UNREADABLE',
                notes: 'Marked unreadable during faculty OCR verification',
              })
            }
            style={{
              padding: '3px 8px',
              fontSize: '10px',
              fontWeight: 600,
              borderRadius: '5px',
              border: '1px solid rgba(239, 68, 68, 0.4)',
              background: ver?.verificationStatus === 'UNREADABLE' ? 'rgba(239, 68, 68, 0.25)' : 'rgba(239, 68, 68, 0.1)',
              color: '#f87171',
              cursor: busy ? 'not-allowed' : 'pointer',
            }}
          >
            Unreadable
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() =>
              setActiveEditor({
                compositeKey,
                mode: 'RETAKE_REQUESTED',
                documentSection,
                rowIndex,
                fieldKey,
                value: '',
                notes: ver?.notes ?? `Handwritten ${label} is unclear; please upload a sharper photo.`,
                requestRecordRetake: true,
              })
            }
            style={{
              padding: '3px 8px',
              fontSize: '10px',
              fontWeight: 600,
              borderRadius: '5px',
              border: '1px solid rgba(245, 158, 11, 0.4)',
              background: ver?.verificationStatus === 'RETAKE_REQUESTED' ? 'rgba(245, 158, 11, 0.25)' : 'rgba(245, 158, 11, 0.1)',
              color: '#fbbf24',
              cursor: busy ? 'not-allowed' : 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '3px',
            }}
          >
            <RotateCcw size={10} /> Clearer Image
          </button>
        </div>

        {/* Inline Editor for Correct / Clearer Image */}
        {isEditingThis && activeEditor && (
          <div style={{
            marginTop: '4px',
            padding: '8px',
            borderRadius: '6px',
            background: 'rgba(2, 6, 23, 0.75)',
            border: '1px solid rgba(99, 102, 241, 0.4)',
            display: 'flex',
            flexDirection: 'column',
            gap: '6px',
          }}>
            {activeEditor.mode === 'CORRECTED' && (
              <input
                type="text"
                aria-label={`Corrected value for ${label}`}
                placeholder={`Enter verified ${label}...`}
                value={activeEditor.value}
                onChange={(e) => setActiveEditor((prev) => prev ? { ...prev, value: e.target.value } : prev)}
                style={{
                  padding: '5px 8px',
                  borderRadius: '5px',
                  border: '1px solid rgba(56, 189, 248, 0.45)',
                  background: '#0f172a',
                  color: '#f8fafc',
                  fontSize: '11px',
                }}
              />
            )}
            <input
              type="text"
              aria-label={`Notes for ${label}`}
              placeholder={activeEditor.mode === 'CORRECTED' ? 'Optional verification note...' : 'Reason clearer image is needed...'}
              value={activeEditor.notes}
              onChange={(e) => setActiveEditor((prev) => prev ? { ...prev, notes: e.target.value } : prev)}
              style={{
                padding: '5px 8px',
                borderRadius: '5px',
                border: '1px solid rgba(71, 85, 105, 0.6)',
                background: '#0f172a',
                color: '#cbd5e1',
                fontSize: '11px',
              }}
            />
            {activeEditor.mode === 'RETAKE_REQUESTED' && (
              <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '10px', color: '#fcd34d', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={activeEditor.requestRecordRetake}
                  onChange={(e) => setActiveEditor((prev) => prev ? { ...prev, requestRecordRetake: e.target.checked } : prev)}
                />
                Flag submission status as Manual Review / Clearer Image Needed
              </label>
            )}
            <div style={{ display: 'flex', gap: '6px' }}>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  handleVerifyField({
                    documentSection: activeEditor.documentSection,
                    rowIndex: activeEditor.rowIndex,
                    fieldKey: activeEditor.fieldKey,
                    action: activeEditor.mode,
                    facultyValue: activeEditor.mode === 'CORRECTED' ? activeEditor.value : undefined,
                    notes: activeEditor.notes,
                    requestRecordRetake: activeEditor.mode === 'RETAKE_REQUESTED' ? activeEditor.requestRecordRetake : false,
                  })
                }
                style={{
                  padding: '4px 10px',
                  fontSize: '10px',
                  fontWeight: 700,
                  borderRadius: '5px',
                  border: 'none',
                  background: activeEditor.mode === 'CORRECTED' ? '#0284c7' : '#d97706',
                  color: '#ffffff',
                  cursor: busy ? 'not-allowed' : 'pointer',
                }}
              >
                {busy ? 'Saving...' : activeEditor.mode === 'CORRECTED' ? 'Save Correction' : 'Send Retake Request'}
              </button>
              <button
                type="button"
                onClick={() => setActiveEditor(null)}
                style={{
                  padding: '4px 10px',
                  fontSize: '10px',
                  borderRadius: '5px',
                  border: '1px solid rgba(100, 116, 139, 0.45)',
                  background: 'transparent',
                  color: '#94a3b8',
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  // Extract latest ownership analysis from audit
  const latestAnalysis = data?.ownershipAudit.find(
    (l) => l.action === 'OWNERSHIP_ANALYSIS_COMPLETED'
  );
  const reuseDetected = data?.ownershipAudit.some(
    (l) => l.action === 'DOCUMENT_REUSE_SUSPECTED'
  );
  const writerFlag = data?.ownershipAudit.some(
    (l) => l.action === 'WRITER_INCONSISTENCY'
  );
  const markFlag = data?.ownershipAudit.some(
    (l) => l.action === 'MARK_INCONSISTENCY'
  );

  if (loading) {
    return (
      <div style={{ padding: '40px', textAlign: 'center', color: '#64748b' }}>
        <RefreshCw size={24} style={{ animation: 'spin 1s linear infinite', marginBottom: '12px' }} />
        <div>Loading ownership analysis data...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div style={{
        background: 'rgba(239, 68, 68, 0.1)',
        border: '1px solid rgba(239, 68, 68, 0.3)',
        borderRadius: '10px',
        padding: '20px',
        color: '#fca5a5',
        textAlign: 'center',
      }}>
        <AlertTriangle size={20} style={{ marginBottom: '8px' }} />
        <div>{error}</div>
        <button onClick={fetchDetails} style={{ marginTop: '12px', padding: '8px 16px', borderRadius: '6px', border: '1px solid #ef4444', background: 'none', color: '#ef4444', cursor: 'pointer' }}>
          Retry
        </button>
      </div>
    );
  }

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      style={{
        background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)',
        border: '1px solid rgba(99, 102, 241, 0.25)',
        borderRadius: '16px',
        padding: '28px',
        maxWidth: '860px',
        width: '100%',
        maxHeight: '90vh',
        overflowY: 'auto',
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: '24px' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '4px', flexWrap: 'wrap' }}>
            <Search size={20} color="#6366f1" />
            <h2 style={{ color: '#e2e8f0', fontSize: '18px', fontWeight: 700, margin: 0 }}>
              Document Ownership Review
            </h2>
            {data?.status && (
              <span style={{
                fontSize: '11px',
                fontWeight: 700,
                padding: '2px 8px',
                borderRadius: '999px',
                background: data.status === 'VERIFIED'
                  ? 'rgba(16, 185, 129, 0.15)'
                  : data.status === 'REJECTED'
                  ? 'rgba(239, 68, 68, 0.15)'
                  : data.status === 'MANUAL_REVIEW'
                  ? 'rgba(245, 158, 11, 0.15)'
                  : 'rgba(99, 102, 241, 0.15)',
                color: data.status === 'VERIFIED'
                  ? '#10b981'
                  : data.status === 'REJECTED'
                  ? '#ef4444'
                  : data.status === 'MANUAL_REVIEW'
                  ? '#f59e0b'
                  : '#818cf8',
                border: `1px solid ${
                  data.status === 'VERIFIED'
                    ? 'rgba(16, 185, 129, 0.4)'
                    : data.status === 'REJECTED'
                    ? 'rgba(239, 68, 68, 0.4)'
                    : data.status === 'MANUAL_REVIEW'
                    ? 'rgba(245, 158, 11, 0.4)'
                    : 'rgba(99, 102, 241, 0.4)'
                }`,
              }}>
                {data.status}
              </span>
            )}
          </div>
          <div style={{ color: '#64748b', fontSize: '13px' }}>
            Record: <span style={{ color: '#6366f1', fontFamily: 'monospace', fontWeight: 600 }}>{recordCode}</span>
            {studentName && (
              <span style={{ marginLeft: '12px' }}>
                Student: <span style={{ color: '#94a3b8' }}>{studentName}</span>
              </span>
            )}
          </div>
        </div>
        {onClose && (
          <button onClick={onClose} style={{ background: 'none', border: 'none', color: '#64748b', cursor: 'pointer', fontSize: '20px', lineHeight: 1 }}>×</button>
        )}
      </div>

      {/* Side-by-Side Submission Image Viewer */}
      <div style={{ marginBottom: '24px' }}>
        <div style={{ fontSize: '12px', color: '#64748b', fontWeight: 600, letterSpacing: '0.5px', marginBottom: '12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
          <span>SUBMISSION EVIDENCE IMAGES (SIDE-BY-SIDE VERIFICATION)</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            {(data?.aiExtractedData?.contents?.layoutRegions || data?.aiExtractedData?.endbox?.layoutRegions) && (
              <button
                type="button"
                onClick={() => setShowRegionsOverlay((v) => !v)}
                style={{
                  background: showRegionsOverlay ? 'rgba(16, 185, 129, 0.15)' : 'rgba(51, 65, 85, 0.4)',
                  border: `1px solid ${showRegionsOverlay ? 'rgba(16, 185, 129, 0.45)' : 'rgba(71, 85, 105, 0.5)'}`,
                  borderRadius: '6px',
                  color: showRegionsOverlay ? '#34d399' : '#94a3b8',
                  padding: '3px 8px',
                  fontSize: '11px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {showRegionsOverlay ? 'Hide Layout Regions' : 'Show Layout Regions'}
              </button>
            )}
            <span style={{ fontSize: '11px', color: '#818cf8', display: 'flex', alignItems: 'center', gap: '4px' }}>
              <ZoomIn size={12} /> Click image to zoom
            </span>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '16px' }}>
          {/* Contents Image Card */}
          <div style={{
            background: 'rgba(15, 23, 42, 0.8)',
            border: '1px solid rgba(51, 65, 85, 0.6)',
            borderRadius: '12px',
            padding: '12px',
            display: 'flex',
            flexDirection: 'column',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
              <span style={{ fontSize: '12px', fontWeight: 700, color: '#e2e8f0', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <FileText size={14} color="#6366f1" />
                Image 1: Contents / Index Row
              </span>
              {contentsImageUrl && (
                <button
                  type="button"
                  onClick={() => setZoomedImage({ url: contentsImageUrl, title: 'Contents / Index Page Image' })}
                  style={{ background: 'rgba(99, 102, 241, 0.15)', border: '1px solid rgba(99, 102, 241, 0.4)', borderRadius: '6px', color: '#a5b4fc', padding: '4px 8px', fontSize: '11px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px' }}
                >
                  <ZoomIn size={12} /> Zoom
                </button>
              )}
            </div>

            <div style={{
              height: '210px',
              background: '#090d16',
              borderRadius: '8px',
              overflow: 'hidden',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              border: '1px dashed rgba(51, 65, 85, 0.5)',
              position: 'relative',
            }}>
              {contentsLoading ? (
                <div style={{ color: '#64748b', fontSize: '12px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <RefreshCw size={14} style={{ animation: 'spin 1s linear infinite' }} /> Loading contents image...
                </div>
              ) : contentsError || !contentsImageUrl ? (
                <div style={{ padding: '16px', textAlign: 'center', color: '#94a3b8', fontSize: '12px' }}>
                  <AlertTriangle size={18} color="#f59e0b" style={{ margin: '0 auto 6px' }} />
                  <div>{contentsError || 'Contents image unavailable'}</div>
                </div>
              ) : (
                <div style={{ position: 'relative', display: 'inline-block', maxHeight: '210px', maxWidth: '100%' }}>
                  <img
                    src={contentsImageUrl}
                    alt="Contents Page"
                    onClick={() => setZoomedImage({ url: contentsImageUrl, title: 'Contents / Index Page Image' })}
                    style={{ maxHeight: '210px', maxWidth: '100%', width: 'auto', height: 'auto', display: 'block', cursor: 'pointer' }}
                  />
                  {showRegionsOverlay && data?.aiExtractedData?.contents?.layoutRegions?.imageSize && (
                    <svg
                      viewBox={`0 0 ${data.aiExtractedData.contents.layoutRegions.imageSize.width} ${data.aiExtractedData.contents.layoutRegions.imageSize.height}`}
                      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
                    >
                      {data.aiExtractedData.contents.layoutRegions.tableBoundary && (
                        <rect
                          x={data.aiExtractedData.contents.layoutRegions.tableBoundary[0]}
                          y={data.aiExtractedData.contents.layoutRegions.tableBoundary[1]}
                          width={data.aiExtractedData.contents.layoutRegions.tableBoundary[2] - data.aiExtractedData.contents.layoutRegions.tableBoundary[0]}
                          height={data.aiExtractedData.contents.layoutRegions.tableBoundary[3] - data.aiExtractedData.contents.layoutRegions.tableBoundary[1]}
                          fill="none"
                          stroke="#38bdf8"
                          strokeWidth="3"
                        />
                      )}
                      {data.aiExtractedData.contents.layoutRegions.rows?.map((row) => (
                        <g key={row.rowIndex}>
                          <rect
                            x={row.box[0]}
                            y={row.box[1]}
                            width={row.box[2] - row.box[0]}
                            height={row.box[3] - row.box[1]}
                            fill="rgba(99, 102, 241, 0.08)"
                            stroke="#818cf8"
                            strokeWidth="2"
                          />
                          {row.cells.page && (
                            <rect
                              x={row.cells.page[0]}
                              y={row.cells.page[1]}
                              width={row.cells.page[2] - row.cells.page[0]}
                              height={row.cells.page[3] - row.cells.page[1]}
                              fill="rgba(16, 185, 129, 0.14)"
                              stroke="#10b981"
                              strokeWidth="2"
                            />
                          )}
                          {row.cells.marks && (
                            <rect
                              x={row.cells.marks[0]}
                              y={row.cells.marks[1]}
                              width={row.cells.marks[2] - row.cells.marks[0]}
                              height={row.cells.marks[3] - row.cells.marks[1]}
                              fill="rgba(245, 158, 11, 0.14)"
                              stroke="#f59e0b"
                              strokeWidth="2"
                            />
                          )}
                        </g>
                      ))}
                    </svg>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* EndBox Image Card */}
          <div style={{
            background: 'rgba(15, 23, 42, 0.8)',
            border: '1px solid rgba(51, 65, 85, 0.6)',
            borderRadius: '12px',
            padding: '12px',
            display: 'flex',
            flexDirection: 'column',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
              <span style={{ fontSize: '12px', fontWeight: 700, color: '#e2e8f0', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <BookOpen size={14} color="#8b5cf6" />
                Image 2: Evaluation Box
              </span>
              {endBoxImageUrl && (
                <button
                  type="button"
                  onClick={() => setZoomedImage({ url: endBoxImageUrl, title: 'End-of-Experiment Evaluation Box Image' })}
                  style={{ background: 'rgba(139, 92, 246, 0.15)', border: '1px solid rgba(139, 92, 246, 0.4)', borderRadius: '6px', color: '#c4b5fd', padding: '4px 8px', fontSize: '11px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px' }}
                >
                  <ZoomIn size={12} /> Zoom
                </button>
              )}
            </div>

            <div style={{
              height: '210px',
              background: '#090d16',
              borderRadius: '8px',
              overflow: 'hidden',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              border: '1px dashed rgba(51, 65, 85, 0.5)',
              position: 'relative',
            }}>
              {endBoxLoading ? (
                <div style={{ color: '#64748b', fontSize: '12px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <RefreshCw size={14} style={{ animation: 'spin 1s linear infinite' }} /> Loading evaluation box image...
                </div>
              ) : endBoxError || !endBoxImageUrl ? (
                <div style={{ padding: '16px', textAlign: 'center', color: '#94a3b8', fontSize: '12px' }}>
                  <AlertTriangle size={18} color="#f59e0b" style={{ margin: '0 auto 6px' }} />
                  <div>{endBoxError || 'Evaluation box image unavailable'}</div>
                </div>
              ) : (
                <div style={{ position: 'relative', display: 'inline-block', maxHeight: '210px', maxWidth: '100%' }}>
                  <img
                    src={endBoxImageUrl}
                    alt="Evaluation Box"
                    onClick={() => setZoomedImage({ url: endBoxImageUrl, title: 'End-of-Experiment Evaluation Box Image' })}
                    style={{ maxHeight: '210px', maxWidth: '100%', width: 'auto', height: 'auto', display: 'block', cursor: 'pointer' }}
                  />
                  {showRegionsOverlay && data?.aiExtractedData?.endbox?.layoutRegions?.imageSize && (
                    <svg
                      viewBox={`0 0 ${data.aiExtractedData.endbox.layoutRegions.imageSize.width} ${data.aiExtractedData.endbox.layoutRegions.imageSize.height}`}
                      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
                    >
                      {data.aiExtractedData.endbox.layoutRegions.evaluationBoxBoundary && (
                        <rect
                          x={data.aiExtractedData.endbox.layoutRegions.evaluationBoxBoundary[0]}
                          y={data.aiExtractedData.endbox.layoutRegions.evaluationBoxBoundary[1]}
                          width={data.aiExtractedData.endbox.layoutRegions.evaluationBoxBoundary[2] - data.aiExtractedData.endbox.layoutRegions.evaluationBoxBoundary[0]}
                          height={data.aiExtractedData.endbox.layoutRegions.evaluationBoxBoundary[3] - data.aiExtractedData.endbox.layoutRegions.evaluationBoxBoundary[1]}
                          fill="none"
                          stroke="#38bdf8"
                          strokeWidth="3"
                        />
                      )}
                      {data.aiExtractedData.endbox.layoutRegions.markCells?.map((mc) => (
                        <rect
                          key={mc.key}
                          x={mc.awardedBox[0]}
                          y={mc.awardedBox[1]}
                          width={mc.awardedBox[2] - mc.awardedBox[0]}
                          height={mc.awardedBox[3] - mc.awardedBox[1]}
                          fill="rgba(245, 158, 11, 0.16)"
                          stroke="#f59e0b"
                          strokeWidth="2"
                        />
                      ))}
                    </svg>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Evidence Summary Chips */}
      {latestAnalysis && (
        <div style={{ marginBottom: '24px' }}>
          <div style={{ fontSize: '12px', color: '#64748b', fontWeight: 600, letterSpacing: '0.5px', marginBottom: '12px' }}>
            OWNERSHIP EVIDENCE SUMMARY
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '8px' }}>
            <Chip label="Experiment"    value={latestAnalysis.metadata?.experimentMatch}      good="Match" bad="Mismatch" />
            <Chip label="Marks"         value={latestAnalysis.metadata?.markConsistent}        good="Consistent" bad="Mismatch" />
            <Chip label="Arithmetic"    value={latestAnalysis.metadata?.arithmeticConsistent}  good="Correct" bad="Error" />
            <Chip label="Writer"        value={latestAnalysis.metadata?.writerConsistent}       good="Consistent" bad="Flag" />
            <Chip label="Exact Reuse"   value={!reuseDetected} good="Clean" bad="DETECTED" />
            <Chip label="Visual Reuse"  value={!latestAnalysis.metadata?.visualReuse} good="Unique" bad="Similar" />
            <Chip label="Writer Flag"   value={!writerFlag} good="OK" bad="Flagged" />
            <Chip label="Mark Flag"     value={!markFlag} good="OK" bad="Flagged" />
          </div>
        </div>
      )}

      {/* Phase 7.1: AI-Extracted OCR vs Database vs Faculty-Confirmed Separation */}
      <div style={{ marginBottom: '24px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
          <div style={{ fontSize: '12px', color: '#94a3b8', fontWeight: 700, letterSpacing: '0.5px' }}>
            EVIDENCE COMPARISON: AI OCR vs DATABASE vs FACULTY CONFIRMATION
          </div>
          <button
            type="button"
            onClick={handleRunOcr}
            disabled={ocrRunning}
            style={{
              padding: '6px 12px',
              borderRadius: '8px',
              border: '1px solid rgba(99, 102, 241, 0.45)',
              background: 'rgba(99, 102, 241, 0.15)',
              color: '#a5b4fc',
              fontSize: '12px',
              fontWeight: 600,
              cursor: ocrRunning ? 'not-allowed' : 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            <RefreshCw size={12} style={ocrRunning ? { animation: 'spin 1s linear infinite' } : undefined} />
            {ocrRunning ? 'Running OpenCV + PaddleOCR...' : data?.aiExtractedData ? 'Re-Run OCR Analysis' : 'Run OCR Extraction'}
          </button>
        </div>

        {ocrError && (
          <div style={{ padding: '10px 12px', borderRadius: '8px', background: 'rgba(239, 68, 68, 0.12)', border: '1px solid rgba(239, 68, 68, 0.35)', color: '#fca5a5', fontSize: '12px' }}>
            {ocrError}
          </div>
        )}

        {/* 1. Database & Faculty-Confirmed Comparison Row */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '12px' }}>
          <div style={{ background: 'rgba(15, 23, 42, 0.75)', border: '1px solid rgba(56, 189, 248, 0.3)', borderRadius: '10px', padding: '12px 14px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
              <span style={{ fontSize: '11px', fontWeight: 700, color: '#38bdf8', letterSpacing: '0.5px' }}>DATABASE INFORMATION</span>
              <span style={{ fontSize: '10px', color: '#64748b' }}>System Config</span>
            </div>
            <div style={{ fontSize: '12px', color: '#cbd5e1', display: 'grid', gap: '4px' }}>
              <div>Experiment: <strong>{data?.databaseInfo?.experimentNumber ? `Exp ${data.databaseInfo.experimentNumber} — ${data.databaseInfo.experimentTitle || ''}` : 'N/A'}</strong></div>
              <div>Expected End-Box Page: <strong>{data?.databaseInfo?.expectedEndBoxPageNumber ?? 'Not configured'}</strong></div>
              <div>Configured Max Mark: <strong>{data?.databaseInfo?.maxMark ?? 'N/A'}</strong></div>
              <div>Session Date: <strong>{data?.databaseInfo?.sessionDate ? new Date(data.databaseInfo.sessionDate).toLocaleDateString() : 'N/A'}</strong></div>
            </div>
          </div>

          <div style={{ background: 'rgba(15, 23, 42, 0.75)', border: '1px solid rgba(16, 185, 129, 0.35)', borderRadius: '10px', padding: '12px 14px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
              <span style={{ fontSize: '11px', fontWeight: 700, color: '#10b981', letterSpacing: '0.5px' }}>FACULTY-CONFIRMED INFORMATION</span>
              <span style={{ fontSize: '10px', color: '#64748b' }}>Authoritative</span>
            </div>
            <div style={{ fontSize: '12px', color: '#cbd5e1', display: 'grid', gap: '4px' }}>
              <div>Verification Status: <strong style={{ color: '#e2e8f0' }}>{data?.status || 'PENDING'}</strong></div>
              <div>
                Faculty Awarded Mark:{' '}
                <strong style={{ color: data?.databaseInfo?.facultyAwardedMark != null ? '#10b981' : '#f59e0b' }}>
                  {data?.databaseInfo?.facultyAwardedMark != null
                    ? `${data.databaseInfo.facultyAwardedMark} / ${data?.databaseInfo?.maxMark ?? 10}`
                    : 'Not Awarded Yet (Manual Confirmation Required)'}
                </strong>
              </div>
              <div>Mark Parity Status: <strong>{data?.databaseInfo?.markVerificationStatus || 'Pending Faculty Review'}</strong></div>
            </div>
          </div>
        </div>

        {/* 2. AI-Extracted Information (Unverified OCR Assist) */}
        <div style={{ background: 'rgba(15, 23, 42, 0.85)', border: '1px solid rgba(245, 158, 11, 0.35)', borderRadius: '12px', padding: '14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '11px', fontWeight: 700, color: '#fbbf24', letterSpacing: '0.5px' }}>
                AI-EXTRACTED INFORMATION (UNVERIFIED OCR ASSIST)
              </span>
              {data?.aiExtractedData?.ocrProvider && (
                <span style={{ fontSize: '10px', padding: '2px 6px', borderRadius: '4px', background: 'rgba(99,102,241,0.18)', color: '#a5b4fc', fontWeight: 600 }}>
                  {data.aiExtractedData.ocrProvider}
                </span>
              )}
            </div>
            <span style={{ fontSize: '10px', color: '#94a3b8' }}>
              Advisory only — OCR does NOT auto-award marks
            </span>
          </div>

          {!data?.aiExtractedData ? (
            <div style={{ fontSize: '12px', color: '#94a3b8', padding: '8px 0' }}>
              No OCR extraction saved for this submission yet. Click &quot;Run OCR Extraction&quot; above to inspect extracted contents rows, page numbers, and evaluation box marks.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {data.aiExtractedData.processingStatus === 'unavailable' || data.aiExtractedData.processingStatus === 'failed' ? (
                <div style={{ padding: '10px', borderRadius: '8px', background: 'rgba(245, 158, 11, 0.1)', border: '1px solid rgba(245, 158, 11, 0.3)', color: '#fcd34d', fontSize: '12px' }}>
                  OCR Status: <strong>{data.aiExtractedData.processingStatus.toUpperCase()}</strong>
                  {data.aiExtractedData.error ? ` — ${data.aiExtractedData.error}` : ''}
                </div>
              ) : null}

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '12px' }}>
                {/* Extracted Contents Details + Faculty Field Verification */}
                <div style={{ background: 'rgba(30, 41, 59, 0.55)', borderRadius: '8px', padding: '10px 12px', border: '1px solid rgba(51, 65, 85, 0.5)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px', fontSize: '11px', fontWeight: 700, color: '#e2e8f0', flexWrap: 'wrap', gap: '6px' }}>
                    <span>CONTENTS PAGE EXTRACTION &amp; VERIFICATION</span>
                    <span style={{ color: '#94a3b8' }}>
                      {data.aiExtractedData.contents?.layoutType ? `Layout: ${data.aiExtractedData.contents.layoutType} · ` : ''}
                      OCR Conf: {data.aiExtractedData.contents?.rawOcrConfidence != null ? `${Math.round(data.aiExtractedData.contents.rawOcrConfidence * 100)}%` : 'N/A'}
                    </span>
                  </div>
                  {data.aiExtractedData.contents?.layoutRegions && (
                    <div style={{ fontSize: '10px', color: '#38bdf8', marginBottom: '8px' }}>
                      Regions: {data.aiExtractedData.contents.layoutRegions.detectedRowCount ?? 0} rows ·{' '}
                      {data.aiExtractedData.contents.layoutRegions.verticalSeparatorsCount ?? 0} column separators ·{' '}
                      {data.aiExtractedData.contents.layoutRegions.horizontalSeparatorsCount ?? 0} row rules
                    </div>
                  )}
                  {fieldError && (
                    <div style={{ marginBottom: '8px', padding: '6px 8px', borderRadius: '6px', background: 'rgba(239, 68, 68, 0.14)', border: '1px solid rgba(239, 68, 68, 0.4)', color: '#fca5a5', fontSize: '11px' }}>
                      {fieldError}
                    </div>
                  )}
                  {(data.aiExtractedData.contents?.rows || data.aiExtractedData.contents?.experiments || []).length > 0 ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', maxHeight: '420px', overflowY: 'auto', paddingRight: '2px' }}>
                      {(data.aiExtractedData.contents?.rows || data.aiExtractedData.contents?.experiments || []).map((exp, idx) => {
                        const rowLayout = data.aiExtractedData?.contents?.layoutRegions?.rows?.[idx];
                        const srcSize = data.aiExtractedData?.contents?.layoutRegions?.imageSize || null;
                        const serialKey = exp.serialNumber !== undefined ? 'serialNumber' : 'experimentNumber';
                        const serialVal = exp.serialNumber ?? exp.experimentNumber;
                        return (
                          <div key={idx} style={{ padding: '8px', borderRadius: '8px', background: 'rgba(2, 6, 23, 0.45)', border: '1px solid rgba(71, 85, 105, 0.45)', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                            <div style={{ fontSize: '11px', fontWeight: 700, color: '#94a3b8', display: 'flex', justifyContent: 'space-between' }}>
                              <span>Contents Row #{idx + 1}</span>
                              <span style={{ color: exp.confidence >= 0.75 ? '#34d399' : '#fbbf24' }}>Row Conf: {Math.round((exp.confidence || 0) * 100)}%</span>
                            </div>
                            {renderFieldVerificationRow({
                              documentSection: 'contents',
                              rowIndex: idx,
                              fieldKey: serialKey,
                              label: 'S.No',
                              originalValue: serialVal,
                              confidence: exp.fieldConfidences?.[serialKey] ?? exp.confidence,
                              candidates: exp.candidates?.[serialKey],
                              isUncertain: exp.uncertainFields?.includes(serialKey),
                              cropImageUrl: contentsImageUrl,
                              cropBox: rowLayout?.cells?.serial || rowLayout?.box,
                              cropSourceSize: srcSize,
                            })}
                            {renderFieldVerificationRow({
                              documentSection: 'contents',
                              rowIndex: idx,
                              fieldKey: 'date',
                              label: 'Date',
                              originalValue: exp.date,
                              confidence: exp.fieldConfidences?.date ?? exp.confidence,
                              candidates: exp.candidates?.date,
                              isUncertain: exp.uncertainFields?.includes('date'),
                              cropImageUrl: contentsImageUrl,
                              cropBox: rowLayout?.cells?.date || rowLayout?.box,
                              cropSourceSize: srcSize,
                            })}
                            {renderFieldVerificationRow({
                              documentSection: 'contents',
                              rowIndex: idx,
                              fieldKey: 'experimentTitle',
                              label: 'Experiment Title',
                              originalValue: exp.experimentTitle,
                              confidence: exp.fieldConfidences?.experimentTitle ?? exp.confidence,
                              candidates: exp.candidates?.experimentTitle,
                              isUncertain: exp.uncertainFields?.includes('experimentTitle'),
                              cropImageUrl: contentsImageUrl,
                              cropBox: rowLayout?.cells?.title || rowLayout?.box,
                              cropSourceSize: srcSize,
                            })}
                            {renderFieldVerificationRow({
                              documentSection: 'contents',
                              rowIndex: idx,
                              fieldKey: 'pageNumber',
                              label: 'Page No.',
                              originalValue: exp.pageNumber,
                              confidence: exp.fieldConfidences?.pageNumber ?? exp.confidence,
                              candidates: exp.candidates?.pageNumber,
                              isUncertain: exp.uncertainFields?.includes('pageNumber'),
                              cropImageUrl: contentsImageUrl,
                              cropBox: rowLayout?.cells?.page || rowLayout?.box,
                              cropSourceSize: srcSize,
                            })}
                            {renderFieldVerificationRow({
                              documentSection: 'contents',
                              rowIndex: idx,
                              fieldKey: 'marks',
                              label: 'Marks',
                              originalValue: exp.marks,
                              confidence: exp.fieldConfidences?.marks ?? exp.confidence,
                              candidates: exp.candidates?.marks,
                              isUncertain: exp.uncertainFields?.includes('marks'),
                              cropImageUrl: contentsImageUrl,
                              cropBox: rowLayout?.cells?.marks || rowLayout?.box,
                              cropSourceSize: srcSize,
                            })}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div style={{ fontSize: '11px', color: '#94a3b8' }}>
                      No structured contents rows extracted ({data.aiExtractedData.contents?.processingStatus || 'unknown'}).
                    </div>
                  )}
                  {data.aiExtractedData.contents?.warnings && data.aiExtractedData.contents.warnings.length > 0 && (
                    <div style={{ marginTop: '8px', fontSize: '11px', color: '#fbbf24' }}>
                      Warnings: {data.aiExtractedData.contents.warnings.join(' · ')}
                    </div>
                  )}
                </div>

                {/* Extracted Endbox Details + Faculty Field Verification */}
                <div style={{ background: 'rgba(30, 41, 59, 0.55)', borderRadius: '8px', padding: '10px 12px', border: '1px solid rgba(51, 65, 85, 0.5)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px', fontSize: '11px', fontWeight: 700, color: '#e2e8f0', flexWrap: 'wrap', gap: '6px' }}>
                    <span>ENDBOX EXTRACTION &amp; VERIFICATION</span>
                    <span style={{ color: '#94a3b8' }}>
                      {data.aiExtractedData.endbox?.layoutType ? `Layout: ${data.aiExtractedData.endbox.layoutType} · ` : ''}
                      OCR Conf: {data.aiExtractedData.endbox?.confidence != null ? `${Math.round(data.aiExtractedData.endbox.confidence * 100)}%` : 'N/A'}
                    </span>
                  </div>
                  {data.aiExtractedData.endbox?.layoutRegions && (
                    <div style={{ fontSize: '10px', color: '#38bdf8', marginBottom: '8px' }}>
                      Regions: {data.aiExtractedData.endbox.layoutRegions.markCells?.length ?? 0} mark cells ·{' '}
                      {data.aiExtractedData.endbox.layoutRegions.verticalSeparators?.length ?? 0} column separators ·{' '}
                      {data.aiExtractedData.endbox.layoutRegions.horizontalSeparators?.length ?? 0} row rules
                    </div>
                  )}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '420px', overflowY: 'auto', paddingRight: '2px' }}>
                    {([
                      ['preLab', 'Pre-Lab Questions'],
                      ['execution', 'Experiment Execution'],
                      ['result', 'Result & Interpretation'],
                      ['postLab', 'Post-Lab Questions'],
                      ['labRecord', 'Lab Record'],
                      ['total', 'Total Marks'],
                    ] as const).map(([key, label]) => {
                      const val = data.aiExtractedData?.endbox?.marks?.[key];
                      const isUnc = data.aiExtractedData?.endbox?.uncertainFields?.includes(key);
                      const conf = data.aiExtractedData?.endbox?.fieldConfidences?.[key];
                      const mc = data.aiExtractedData?.endbox?.layoutRegions?.markCells?.find((c) => c.key === key);
                      return renderFieldVerificationRow({
                        documentSection: 'endbox',
                        rowIndex: 0,
                        fieldKey: key,
                        label,
                        originalValue: val,
                        confidence: conf,
                        candidates: data.aiExtractedData?.endbox?.candidates?.[key],
                        isUncertain: isUnc,
                        cropImageUrl: endBoxImageUrl,
                        cropBox: mc?.awardedBox || mc?.rowBox || null,
                        cropSourceSize: data.aiExtractedData?.endbox?.layoutRegions?.imageSize || null,
                      });
                    })}
                    {renderFieldVerificationRow({
                      documentSection: 'endbox',
                      rowIndex: 0,
                      fieldKey: 'pageNumber',
                      label: 'End-Box Page No.',
                      originalValue: data.aiExtractedData.endbox?.pageNumber,
                      confidence: data.aiExtractedData.endbox?.fieldConfidences?.pageNumber,
                      candidates: data.aiExtractedData?.endbox?.candidates?.pageNumber,
                      isUncertain: data.aiExtractedData?.endbox?.uncertainFields?.includes('pageNumber'),
                      cropImageUrl: endBoxImageUrl,
                      cropBox: data.aiExtractedData?.endbox?.layoutRegions?.pageNumberZone || null,
                      cropSourceSize: data.aiExtractedData?.endbox?.layoutRegions?.imageSize || null,
                    })}
                    <div style={{ fontSize: '11px', color: '#cbd5e1', padding: '4px 2px' }}>
                      Signature Detected: <strong>{data.aiExtractedData.endbox?.signatureDetected === null || data.aiExtractedData.endbox?.signatureDetected === undefined ? 'null' : data.aiExtractedData.endbox.signatureDetected ? 'Yes' : 'No'}</strong>
                    </div>
                  </div>

                  {/* Separate Arithmetic Check Banner (Raw OCR + Faculty-Verified) */}
                  {data.aiExtractedData.endbox?.arithmeticCheck && (
                    <div style={{
                      marginTop: '10px',
                      padding: '8px 10px',
                      borderRadius: '6px',
                      fontSize: '11px',
                      background: data.aiExtractedData.endbox.arithmeticCheck.matches === false
                        ? 'rgba(239, 68, 68, 0.14)'
                        : data.aiExtractedData.endbox.arithmeticCheck.matches === true
                        ? 'rgba(16, 185, 129, 0.12)'
                        : 'rgba(245, 158, 11, 0.12)',
                      border: `1px solid ${
                        data.aiExtractedData.endbox.arithmeticCheck.matches === false
                          ? 'rgba(239, 68, 68, 0.45)'
                          : data.aiExtractedData.endbox.arithmeticCheck.matches === true
                          ? 'rgba(16, 185, 129, 0.35)'
                          : 'rgba(245, 158, 11, 0.35)'
                      }`,
                      color: data.aiExtractedData.endbox.arithmeticCheck.matches === false
                        ? '#fca5a5'
                        : data.aiExtractedData.endbox.arithmeticCheck.matches === true
                        ? '#6ee7b7'
                        : '#fcd34d',
                    }}>
                      <strong>OCR Arithmetic Check:</strong>{' '}
                      Expected Sum = <strong>{data.aiExtractedData.endbox.arithmeticCheck.expectedTotal ?? 'null'}</strong> ·{' '}
                      Extracted Total = <strong>{data.aiExtractedData.endbox.arithmeticCheck.extractedTotal ?? 'null'}</strong>
                      {data.aiExtractedData.endbox.arithmeticCheck.warning ? ` — ${data.aiExtractedData.endbox.arithmeticCheck.warning}` : ' (Matches)'}
                    </div>
                  )}

                  {data.facultyArithmeticSummary && (
                    <div style={{
                      marginTop: '6px',
                      padding: '8px 10px',
                      borderRadius: '6px',
                      fontSize: '11px',
                      background: data.facultyArithmeticSummary.matches === false
                        ? 'rgba(239, 68, 68, 0.14)'
                        : data.facultyArithmeticSummary.matches === true
                        ? 'rgba(56, 189, 248, 0.12)'
                        : 'rgba(148, 163, 184, 0.12)',
                      border: `1px solid ${
                        data.facultyArithmeticSummary.matches === false
                          ? 'rgba(239, 68, 68, 0.45)'
                          : data.facultyArithmeticSummary.matches === true
                          ? 'rgba(56, 189, 248, 0.35)'
                          : 'rgba(148, 163, 184, 0.3)'
                      }`,
                      color: data.facultyArithmeticSummary.matches === false
                        ? '#fca5a5'
                        : data.facultyArithmeticSummary.matches === true
                        ? '#7dd3fc'
                        : '#cbd5e1',
                    }}>
                      <strong>Faculty-Verified Arithmetic Check:</strong>{' '}
                      Component Sum ({data.facultyArithmeticSummary.componentsCount}/{data.facultyArithmeticSummary.componentsExpected}) ={' '}
                      <strong>{data.facultyArithmeticSummary.expectedTotal ?? 'null'}</strong> ·{' '}
                      Effective Total = <strong>{data.facultyArithmeticSummary.effectiveTotal ?? 'null'}</strong>
                      {data.facultyArithmeticSummary.matches === false
                        ? ' — Component sum disagrees with effective Total; manual review required.'
                        : data.facultyArithmeticSummary.matches === true
                        ? ' (Matches — advisory only; finalize marks separately)'
                        : ' (Incomplete components)'}
                    </div>
                  )}

                  {data.aiExtractedData.endbox?.warnings && data.aiExtractedData.endbox.warnings.length > 0 && (
                    <div style={{ marginTop: '8px', fontSize: '11px', color: '#fbbf24' }}>
                      Warnings: {data.aiExtractedData.endbox.warnings.join(' · ')}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Phase 8: Cross-Student Document Reuse & Ownership Comparison */}
      <div style={{
        marginBottom: '22px',
        background: 'rgba(15, 23, 42, 0.85)',
        border: '1px solid rgba(99, 102, 241, 0.35)',
        borderRadius: '12px',
        padding: '16px',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
          <div>
            <div style={{ fontSize: '12px', fontWeight: 700, color: '#a5b4fc', letterSpacing: '0.5px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <ShieldAlert size={14} color="#818cf8" />
              CROSS-STUDENT DOCUMENT REUSE &amp; SIMILARITY COMPARISON (FACULTY ONLY)
            </div>
            <div style={{ fontSize: '11px', color: '#94a3b8', marginTop: '2px' }}>
              Image similarity and document-content similarity are measured separately for advisory faculty review; submissions are never auto-rejected.
            </div>
          </div>
          <button
            type="button"
            onClick={handleRunReuseAnalysis}
            disabled={reuseRunning}
            style={{
              padding: '6px 12px',
              borderRadius: '8px',
              border: '1px solid rgba(129, 140, 248, 0.45)',
              background: 'rgba(99, 102, 241, 0.16)',
              color: '#c7d2fe',
              fontSize: '11px',
              fontWeight: 600,
              cursor: reuseRunning ? 'not-allowed' : 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
            }}
          >
            <RefreshCw size={12} style={reuseRunning ? { animation: 'spin 1s linear infinite' } : undefined} />
            {reuseRunning ? 'Comparing Peers...' : 'Run Cross-Student Comparison'}
          </button>
        </div>

        {reuseError && (
          <div style={{ marginBottom: '10px', padding: '8px 10px', borderRadius: '6px', background: 'rgba(239, 68, 68, 0.14)', border: '1px solid rgba(239, 68, 68, 0.4)', color: '#fca5a5', fontSize: '11px' }}>
            {reuseError}
          </div>
        )}

        {(!data?.crossStudentReuseMatches || data.crossStudentReuseMatches.length === 0) ? (
          <div style={{ fontSize: '12px', color: '#94a3b8', padding: '8px 0' }}>
            No cross-student reuse comparison stored yet. Click &quot;Run Cross-Student Comparison&quot; above to compare against other students&apos; submissions.
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            {data.crossStudentReuseMatches.map((m) => {
              const clsColors: Record<string, { bg: string; border: string; color: string }> = {
                EXACT_DUPLICATE: { bg: 'rgba(239, 68, 68, 0.16)', border: 'rgba(239, 68, 68, 0.45)', color: '#fca5a5' },
                HIGH_VISUAL_SIMILARITY: { bg: 'rgba(245, 158, 11, 0.16)', border: 'rgba(245, 158, 11, 0.45)', color: '#fcd34d' },
                PARTIAL_DOCUMENT_SIMILARITY: { bg: 'rgba(56, 189, 248, 0.16)', border: 'rgba(56, 189, 248, 0.45)', color: '#7dd3fc' },
                NO_SIGNIFICANT_SIMILARITY: { bg: 'rgba(16, 185, 129, 0.14)', border: 'rgba(16, 185, 129, 0.4)', color: '#6ee7b7' },
                INSUFFICIENT_EVIDENCE: { bg: 'rgba(148, 163, 184, 0.14)', border: 'rgba(148, 163, 184, 0.35)', color: '#cbd5e1' },
              };
              const cStyle = clsColors[m.classification] || clsColors.INSUFFICIENT_EVIDENCE;
              const peerBlobs = m.matchedRecordId ? matchedImages[m.matchedRecordId] : undefined;
              const matchedRegions = m.evidence?.matchedRegions || [];
              const indexRegions = matchedRegions.filter((r) => r.imageType === 'INDEX');
              const endBoxRegions = matchedRegions.filter((r) => r.imageType === 'END_BOX');
              const busyReview = reuseActingId === m.id;

              return (
                <div
                  key={m.id}
                  data-testid={`reuse-match-${m.id}`}
                  style={{
                    padding: '12px',
                    borderRadius: '10px',
                    background: 'rgba(30, 41, 59, 0.55)',
                    border: `1px solid ${cStyle.border}`,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                  }}
                >
                  {/* Header: Classification + Review Status */}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <span style={{
                        fontSize: '11px',
                        fontWeight: 700,
                        padding: '3px 9px',
                        borderRadius: '999px',
                        background: cStyle.bg,
                        border: `1px solid ${cStyle.border}`,
                        color: cStyle.color,
                      }}>
                        {m.classificationLabel}
                      </span>
                      {m.matchedImageTypes.length > 0 && (
                        <span style={{ fontSize: '10px', color: '#cbd5e1' }}>
                          Pages: {m.matchedImageTypes.join(', ')}
                        </span>
                      )}
                    </div>
                    <span style={{
                      fontSize: '10px',
                      fontWeight: 700,
                      padding: '2px 8px',
                      borderRadius: '999px',
                      background: 'rgba(99, 102, 241, 0.16)',
                      border: '1px solid rgba(99, 102, 241, 0.4)',
                      color: '#c7d2fe',
                    }}>
                      Review Status: {m.reviewStatus.replace(/_/g, ' ')}
                    </span>
                  </div>

                  {/* Current vs Matching Student Identities (Faculty Only) */}
                  {m.matchedRecordId && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '10px', fontSize: '11px' }}>
                      <div style={{ padding: '8px 10px', borderRadius: '6px', background: 'rgba(15, 23, 42, 0.7)', border: '1px solid rgba(51, 65, 85, 0.5)', color: '#cbd5e1' }}>
                        <div style={{ fontSize: '10px', color: '#94a3b8', fontWeight: 700, marginBottom: '3px' }}>CURRENT SUBMISSION</div>
                        <div>Student: <strong>{data.studentName || studentName || 'Student'}</strong> ({data.studentRegisterNumber || data.studentId})</div>
                        <div>Record: <span style={{ fontFamily: 'monospace' }}>{recordCode}</span></div>
                      </div>
                      <div style={{ padding: '8px 10px', borderRadius: '6px', background: 'rgba(15, 23, 42, 0.7)', border: `1px solid ${cStyle.border}`, color: '#cbd5e1' }}>
                        <div style={{ fontSize: '10px', color: cStyle.color, fontWeight: 700, marginBottom: '3px' }}>MATCHED PREVIOUS SUBMISSION</div>
                        <div>Student: <strong>{m.matchedStudentName || 'Other Student'}</strong> ({m.matchedStudentRegisterNumber || m.matchedStudentId})</div>
                        <div>Record: <span style={{ fontFamily: 'monospace' }}>{m.matchedRecordCode || m.matchedRecordId}</span> · {m.matchedExperimentTitle || 'Prior Submission'}</div>
                        {m.matchedSubmissionTimestamp && (
                          <div style={{ color: '#94a3b8', fontSize: '10px' }}>Submitted: {new Date(m.matchedSubmissionTimestamp).toLocaleString()}</div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Separated Similarity Measurements */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '8px', fontSize: '11px' }}>
                    <div style={{ padding: '8px 10px', borderRadius: '6px', background: 'rgba(2, 6, 23, 0.55)', border: '1px solid rgba(56, 189, 248, 0.3)', color: '#cbd5e1' }}>
                      <div style={{ fontSize: '10px', fontWeight: 700, color: '#38bdf8', marginBottom: '4px' }}>IMAGE-LEVEL SIMILARITY</div>
                      <div>Overall Visual Score: <strong>{Math.round(m.imageSimilarityScore * 100)}%</strong> {m.exactHashMatch ? '(SHA-256 Exact)' : ''}</div>
                      {m.evidence?.imageMetrics && (
                        <div style={{ fontSize: '10px', color: '#94a3b8', marginTop: '2px' }}>
                          Ink Overlap: {Math.round((m.evidence.imageMetrics.inkOverlapSimilarity || 0) * 100)}% ·
                          Printed Grid: {Math.round((m.evidence.imageMetrics.printedTemplateSimilarity || 0) * 100)}% ·
                          ORB: {Math.round((m.evidence.imageMetrics.orbMatchScore || 0) * 100)}%
                          {m.evidence.imageMetrics.bestRotationDeg ? ` · Rot: ${m.evidence.imageMetrics.bestRotationDeg}°` : ''}
                          {m.evidence.performanceMetrics?.engineUsed ? ` · Engine: ${m.evidence.performanceMetrics.engineUsed}` : ''}
                        </div>
                      )}
                    </div>
                    <div style={{ padding: '8px 10px', borderRadius: '6px', background: 'rgba(2, 6, 23, 0.55)', border: '1px solid rgba(167, 139, 250, 0.3)', color: '#cbd5e1' }}>
                      <div style={{ fontSize: '10px', fontWeight: 700, color: '#c4b5fd', marginBottom: '4px' }}>DOCUMENT-LEVEL &amp; STRUCTURE SIMILARITY</div>
                      <div>Content Overlap: <strong>{Math.round(m.documentContentSimilarity * 100)}%</strong> · Table Layout: <strong>{Math.round(m.layoutStructureSimilarity * 100)}%</strong></div>
                      <div style={{ fontSize: '10px', color: '#94a3b8', marginTop: '2px' }}>
                        Handwriting Regions: <strong>{Math.round(m.handwritingRegionSimilarity * 100)}%</strong> (advisory only; does not prove writer identity)
                      </div>
                    </div>
                  </div>

                  {/* Side-by-Side Images with Highlighted Matching Regions */}
                  {m.matchedRecordId && (contentsImageUrl || endBoxImageUrl || peerBlobs?.contentsUrl || peerBlobs?.endBoxUrl) && (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '10px' }}>
                      {/* Current Student Side */}
                      <div style={{ padding: '8px', borderRadius: '8px', background: '#090d16', border: '1px solid rgba(51, 65, 85, 0.5)' }}>
                        <div style={{ fontSize: '10px', fontWeight: 700, color: '#94a3b8', marginBottom: '6px' }}>
                          CURRENT ({data.studentName || studentName || 'Current'})
                        </div>
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                          {contentsImageUrl && (
                            <div style={{ position: 'relative', flex: 1, minWidth: '120px' }}>
                              <img
                                src={contentsImageUrl}
                                alt="Current Contents"
                                onClick={() => setZoomedImage({ url: contentsImageUrl, title: 'Current Student Contents Image' })}
                                style={{ width: '100%', maxHeight: '150px', objectFit: 'contain', borderRadius: '4px', cursor: 'pointer', display: 'block' }}
                              />
                              {indexRegions.length > 0 && (
                                <svg viewBox="0 0 1 1" preserveAspectRatio="none" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
                                  {indexRegions.map((rg, rIdx) => (
                                    <rect
                                      key={rIdx}
                                      x={rg.boxCurrent[0]}
                                      y={rg.boxCurrent[1]}
                                      width={rg.boxCurrent[2] - rg.boxCurrent[0]}
                                      height={rg.boxCurrent[3] - rg.boxCurrent[1]}
                                      fill="rgba(239, 68, 68, 0.14)"
                                      stroke="#f87171"
                                      strokeWidth="0.015"
                                    />
                                  ))}
                                </svg>
                              )}
                            </div>
                          )}
                          {endBoxImageUrl && (
                            <div style={{ position: 'relative', flex: 1, minWidth: '120px' }}>
                              <img
                                src={endBoxImageUrl}
                                alt="Current Endbox"
                                onClick={() => setZoomedImage({ url: endBoxImageUrl, title: 'Current Student End-Box Image' })}
                                style={{ width: '100%', maxHeight: '150px', objectFit: 'contain', borderRadius: '4px', cursor: 'pointer', display: 'block' }}
                              />
                              {endBoxRegions.length > 0 && (
                                <svg viewBox="0 0 1 1" preserveAspectRatio="none" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
                                  {endBoxRegions.map((rg, rIdx) => (
                                    <rect
                                      key={rIdx}
                                      x={rg.boxCurrent[0]}
                                      y={rg.boxCurrent[1]}
                                      width={rg.boxCurrent[2] - rg.boxCurrent[0]}
                                      height={rg.boxCurrent[3] - rg.boxCurrent[1]}
                                      fill="rgba(239, 68, 68, 0.14)"
                                      stroke="#f87171"
                                      strokeWidth="0.015"
                                    />
                                  ))}
                                </svg>
                              )}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Matched Peer Student Side */}
                      <div style={{ padding: '8px', borderRadius: '8px', background: '#090d16', border: `1px solid ${cStyle.border}` }}>
                        <div style={{ fontSize: '10px', fontWeight: 700, color: cStyle.color, marginBottom: '6px' }}>
                          MATCHED ({m.matchedStudentName || m.matchedStudentRegisterNumber || 'Prior Student'})
                        </div>
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                          {peerBlobs?.contentsUrl ? (
                            <div style={{ position: 'relative', flex: 1, minWidth: '120px' }}>
                              <img
                                src={peerBlobs.contentsUrl}
                                alt="Matched Contents"
                                onClick={() => setZoomedImage({ url: peerBlobs.contentsUrl!, title: `Matched Contents (${m.matchedStudentName || m.matchedRecordId})` })}
                                style={{ width: '100%', maxHeight: '150px', objectFit: 'contain', borderRadius: '4px', cursor: 'pointer', display: 'block' }}
                              />
                              {indexRegions.length > 0 && (
                                <svg viewBox="0 0 1 1" preserveAspectRatio="none" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
                                  {indexRegions.map((rg, rIdx) => (
                                    <rect
                                      key={rIdx}
                                      x={rg.boxMatched[0]}
                                      y={rg.boxMatched[1]}
                                      width={rg.boxMatched[2] - rg.boxMatched[0]}
                                      height={rg.boxMatched[3] - rg.boxMatched[1]}
                                      fill="rgba(245, 158, 11, 0.16)"
                                      stroke="#fbbf24"
                                      strokeWidth="0.015"
                                    />
                                  ))}
                                </svg>
                              )}
                            </div>
                          ) : (
                            <div style={{ fontSize: '10px', color: '#64748b' }}>Contents preview unavailable</div>
                          )}
                          {peerBlobs?.endBoxUrl ? (
                            <div style={{ position: 'relative', flex: 1, minWidth: '120px' }}>
                              <img
                                src={peerBlobs.endBoxUrl}
                                alt="Matched Endbox"
                                onClick={() => setZoomedImage({ url: peerBlobs.endBoxUrl!, title: `Matched End-Box (${m.matchedStudentName || m.matchedRecordId})` })}
                                style={{ width: '100%', maxHeight: '150px', objectFit: 'contain', borderRadius: '4px', cursor: 'pointer', display: 'block' }}
                              />
                              {endBoxRegions.length > 0 && (
                                <svg viewBox="0 0 1 1" preserveAspectRatio="none" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
                                  {endBoxRegions.map((rg, rIdx) => (
                                    <rect
                                      key={rIdx}
                                      x={rg.boxMatched[0]}
                                      y={rg.boxMatched[1]}
                                      width={rg.boxMatched[2] - rg.boxMatched[0]}
                                      height={rg.boxMatched[3] - rg.boxMatched[1]}
                                      fill="rgba(245, 158, 11, 0.16)"
                                      stroke="#fbbf24"
                                      strokeWidth="0.015"
                                    />
                                  ))}
                                </svg>
                              )}
                            </div>
                          ) : (
                            <div style={{ fontSize: '10px', color: '#64748b' }}>End-box preview unavailable</div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Explainable Reasons & Region Summary */}
                  <div style={{ fontSize: '11px', color: '#cbd5e1', display: 'flex', flexDirection: 'column', gap: '3px' }}>
                    {m.reasons.map((r, idx) => (
                      <div key={idx}>• {r}</div>
                    ))}
                    {matchedRegions.length > 0 && (
                      <div style={{ fontSize: '10px', color: '#fbbf24' }}>
                        Highlighted Matching Regions ({matchedRegions.length}): {matchedRegions.slice(0, 4).map((rg) => `${rg.imageType} ${rg.label} (${Math.round(rg.similarity * 100)}%)`).join(' · ')}
                      </div>
                    )}
                    {m.evidence?.thresholdsNote && (
                      <div style={{ fontSize: '10px', color: '#64748b', fontStyle: 'italic' }}>
                        {m.evidence.thresholdsNote}
                      </div>
                    )}
                  </div>

                  {/* Review History Note */}
                  {m.reviewedByName && (
                    <div style={{ fontSize: '10px', color: '#a5b4fc', padding: '5px 8px', borderRadius: '5px', background: 'rgba(99, 102, 241, 0.1)' }}>
                      Last reviewed by <strong>{m.reviewedByName}</strong> {m.reviewedAt ? `at ${new Date(m.reviewedAt).toLocaleString()}` : ''}
                      {m.reviewNotes ? ` — "${m.reviewNotes}"` : ''}
                    </div>
                  )}

                  {/* Faculty Reuse Review Controls */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', borderTop: '1px solid rgba(51, 65, 85, 0.4)', paddingTop: '8px' }}>
                    <input
                      type="text"
                      placeholder="Optional similarity review notes (e.g., joint lab bench experiment or follow-up reason)..."
                      value={reuseNotesById[m.id] ?? ''}
                      onChange={(e) => setReuseNotesById((prev) => ({ ...prev, [m.id]: e.target.value }))}
                      style={{
                        padding: '5px 8px',
                        borderRadius: '6px',
                        border: '1px solid rgba(71, 85, 105, 0.6)',
                        background: '#0f172a',
                        color: '#e2e8f0',
                        fontSize: '11px',
                      }}
                    />
                    <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        disabled={busyReview}
                        onClick={() => handleReuseReviewAction(m.id, 'CONFIRM_LEGITIMATE')}
                        style={{ padding: '4px 9px', fontSize: '10px', fontWeight: 700, borderRadius: '6px', border: '1px solid rgba(16, 185, 129, 0.45)', background: 'rgba(16, 185, 129, 0.14)', color: '#34d399', cursor: busyReview ? 'not-allowed' : 'pointer' }}
                      >
                        Confirm Legitimate Similarity
                      </button>
                      <button
                        type="button"
                        disabled={busyReview}
                        onClick={() => handleReuseReviewAction(m.id, 'FLAG_INVESTIGATION')}
                        style={{ padding: '4px 9px', fontSize: '10px', fontWeight: 700, borderRadius: '6px', border: '1px solid rgba(239, 68, 68, 0.45)', background: 'rgba(239, 68, 68, 0.14)', color: '#f87171', cursor: busyReview ? 'not-allowed' : 'pointer' }}
                      >
                        Flag for Further Investigation
                      </button>
                      <button
                        type="button"
                        disabled={busyReview}
                        onClick={() => handleReuseReviewAction(m.id, 'MARK_REVIEWED')}
                        style={{ padding: '4px 9px', fontSize: '10px', fontWeight: 700, borderRadius: '6px', border: '1px solid rgba(99, 102, 241, 0.45)', background: 'rgba(99, 102, 241, 0.14)', color: '#a5b4fc', cursor: busyReview ? 'not-allowed' : 'pointer' }}
                      >
                        Mark as Reviewed
                      </button>
                      <button
                        type="button"
                        disabled={busyReview}
                        onClick={() => handleReuseReviewAction(m.id, 'REQUEST_FRESH_EVIDENCE')}
                        style={{ padding: '4px 9px', fontSize: '10px', fontWeight: 700, borderRadius: '6px', border: '1px solid rgba(245, 158, 11, 0.45)', background: 'rgba(245, 158, 11, 0.14)', color: '#fbbf24', cursor: busyReview ? 'not-allowed' : 'pointer' }}
                      >
                        Request Fresh Evidence
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Record Status */}
      <div style={{
        background: 'rgba(30, 41, 59, 0.7)',
        border: '1px solid rgba(51, 65, 85, 0.5)',
        borderRadius: '10px',
        padding: '14px 16px',
        marginBottom: '20px',
        display: 'flex',
        alignItems: 'center',
        gap: '12px',
      }}>
        <div>
          <div style={{ fontSize: '11px', color: '#64748b', marginBottom: '4px' }}>RECORD STATUS</div>
          <div style={{ fontWeight: 700, fontSize: '14px', color: '#e2e8f0' }}>{data?.status}</div>
        </div>
        {data?.reviewReason && (
          <div style={{ flex: 1, borderLeft: '1px solid rgba(51, 65, 85, 0.6)', paddingLeft: '16px' }}>
            <div style={{ fontSize: '11px', color: '#64748b', marginBottom: '4px' }}>REVIEW REASON</div>
            <div style={{ fontSize: '13px', color: '#f59e0b', lineHeight: 1.4 }}>{data.reviewReason}</div>
          </div>
        )}
      </div>

      {/* Audit Log Timeline */}
      <div style={{ marginBottom: '24px' }}>
        <div style={{ fontSize: '12px', color: '#64748b', fontWeight: 600, letterSpacing: '0.5px', marginBottom: '12px' }}>
          OWNERSHIP AUDIT TRAIL
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {data?.ownershipAudit.map((entry) => (
            <div key={entry.id} style={{
              display: 'flex',
              gap: '12px',
              padding: '10px 14px',
              borderRadius: '8px',
              background: 'rgba(30, 41, 59, 0.6)',
              border: '1px solid rgba(51, 65, 85, 0.3)',
            }}>
              <div style={{ marginTop: '2px', flexShrink: 0 }}>
                {entry.action.includes('APPROVED')  ? <CheckCircle2 size={14} color="#10b981" /> :
                 entry.action.includes('REJECTED')  ? <XCircle       size={14} color="#ef4444" /> :
                 entry.action.includes('REUSE')     ? <ShieldAlert   size={14} color="#f59e0b" /> :
                 entry.action.includes('WRITER')    ? <FileText      size={14} color="#8b5cf6" /> :
                 entry.action.includes('MARK')      ? <Hash          size={14} color="#f59e0b" /> :
                                                      <Eye           size={14} color="#6366f1" />}
              </div>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: '12px', fontWeight: 600, color: '#94a3b8', fontFamily: 'monospace' }}>
                  {entry.action}
                </div>
                {entry.metadata?.ownershipStatus && (
                  <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                    Status: {entry.metadata.ownershipStatus} · Risk: {entry.metadata.riskLevel}
                  </div>
                )}
              </div>
              <div style={{ fontSize: '11px', color: '#475569', flexShrink: 0, alignSelf: 'center' }}>
                {new Date(entry.createdAt).toLocaleTimeString()}
              </div>
            </div>
          ))}
          {(!data?.ownershipAudit || data.ownershipAudit.length === 0) && (
            <div style={{ textAlign: 'center', color: '#475569', fontSize: '13px', padding: '20px 0' }}>
              No ownership analysis events logged yet.
            </div>
          )}
        </div>
      </div>

      {/* Notes input */}
      {!actionDone && (
        <>
          <div style={{ marginBottom: '16px' }}>
            <div style={{ fontSize: '12px', color: '#94a3b8', fontWeight: 600, letterSpacing: '0.5px', marginBottom: '8px' }}>
              FACULTY NOTES (OPTIONAL)
            </div>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Record observations, reason for decision, physical verification details..."
              style={{
                width: '100%',
                padding: '12px',
                borderRadius: '8px',
                border: '1px solid rgba(51, 65, 85, 0.6)',
                background: 'rgba(15, 23, 42, 0.7)',
                color: '#e2e8f0',
                fontSize: '13px',
                resize: 'vertical',
                minHeight: '80px',
                boxSizing: 'border-box',
                fontFamily: 'inherit',
              }}
            />
          </div>

          {/* Action Buttons */}
          <div style={{ display: 'flex', gap: '12px' }}>
            <ActionButton
              label="Approve"
              icon={<ThumbsUp size={16} />}
              variant="approve"
              loading={acting === 'approve'}
              onClick={() => doAction('approve')}
            />
            <ActionButton
              label="Reject"
              icon={<ThumbsDown size={16} />}
              variant="reject"
              loading={acting === 'reject'}
              onClick={() => doAction('reject')}
            />
            <ActionButton
              label="Request Retake"
              icon={<RotateCcw size={16} />}
              variant="retake"
              loading={acting === 'retake'}
              onClick={() => doAction('retake')}
            />
          </div>
        </>
      )}

      {/* Action Confirmation */}
      {actionDone && (
        <div style={{
          background: actionDone === 'approve' ? 'rgba(16,185,129,0.1)' : actionDone === 'reject' ? 'rgba(239,68,68,0.1)' : 'rgba(245,158,11,0.1)',
          border: `1px solid ${actionDone === 'approve' ? 'rgba(16,185,129,0.3)' : actionDone === 'reject' ? 'rgba(239,68,68,0.3)' : 'rgba(245,158,11,0.3)'}`,
          borderRadius: '10px',
          padding: '16px',
          textAlign: 'center',
          color: actionDone === 'approve' ? '#10b981' : actionDone === 'reject' ? '#ef4444' : '#f59e0b',
          fontWeight: 700,
        }}>
          {actionDone === 'approve' && '✓ Ownership approved. Audit logged.'}
          {actionDone === 'reject'  && '✕ Submission rejected. Audit logged.'}
          {actionDone === 'retake'  && '↺ Retake requested. Audit logged.'}
        </div>
      )}

      {/* Image Zoom Modal */}
      {zoomedImage && (
        <div
          onClick={() => setZoomedImage(null)}
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(0, 0, 0, 0.85)',
            backdropFilter: 'blur(8px)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: '24px',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: '90vw',
              maxHeight: '85vh',
              background: '#0f172a',
              borderRadius: '16px',
              border: '1px solid rgba(99, 102, 241, 0.3)',
              overflow: 'hidden',
              display: 'flex',
              flexDirection: 'column',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.7)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 20px', borderBottom: '1px solid rgba(51, 65, 85, 0.5)', background: '#1e293b' }}>
              <span style={{ color: '#e2e8f0', fontWeight: 600, fontSize: '14px' }}>{zoomedImage.title}</span>
              <button
                type="button"
                onClick={() => setZoomedImage(null)}
                style={{ background: 'none', border: 'none', color: '#94a3b8', fontSize: '20px', cursor: 'pointer', lineHeight: 1 }}
              >
                ×
              </button>
            </div>
            <div style={{ padding: '12px', display: 'flex', alignItems: 'center', justifyContent: 'center', maxHeight: 'calc(85vh - 55px)', overflow: 'auto' }}>
              <img
                src={zoomedImage.url}
                alt={zoomedImage.title}
                style={{ maxWidth: '100%', maxHeight: '75vh', objectFit: 'contain', borderRadius: '8px' }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default FacultyOwnershipReview;
