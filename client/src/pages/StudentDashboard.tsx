import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { api } from '../services/api';
import { LabRecord, Experiment } from '../types';
import {
  GraduationCap,
  FlaskConical,
  Camera,
  Award,
  Clock,
  ShieldCheck,
  ChevronRight,
  BookOpen,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  HelpCircle,
  Layers,
  Eye,
  ZoomIn,
  X,
  FileText,
  RefreshCw,
  ClipboardCheck,
} from 'lucide-react';

export const StudentDashboard: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();

  const [records, setRecords] = useState<LabRecord[]>([]);
  const [experiments, setExperiments] = useState<Experiment[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // Image preview modal state
  const [previewTarget, setPreviewTarget] = useState<{ record: LabRecord; title: string } | null>(null);
  const [contentsUrl, setContentsUrl] = useState<string | null>(null);
  const [endBoxUrl, setEndBoxUrl] = useState<string | null>(null);
  const [contentsLoading, setContentsLoading] = useState(false);
  const [endBoxLoading, setEndBoxLoading] = useState(false);
  const [contentsErr, setContentsErr] = useState<string | null>(null);
  const [endBoxErr, setEndBoxErr] = useState<string | null>(null);
  const [zoomedImage, setZoomedImage] = useState<{ url: string; title: string } | null>(null);

  useEffect(() => {
    fetchDashboardData();
  }, []);

  useEffect(() => {
    return () => {
      if (contentsUrl) window.URL.revokeObjectURL(contentsUrl);
      if (endBoxUrl) window.URL.revokeObjectURL(endBoxUrl);
    };
  }, [contentsUrl, endBoxUrl]);

  const openImagePreview = async (record: LabRecord, title: string) => {
    if (contentsUrl) window.URL.revokeObjectURL(contentsUrl);
    if (endBoxUrl) window.URL.revokeObjectURL(endBoxUrl);
    setContentsUrl(null);
    setEndBoxUrl(null);
    setContentsErr(null);
    setEndBoxErr(null);
    setZoomedImage(null);
    setPreviewTarget({ record, title });

    setContentsLoading(true);
    setEndBoxLoading(true);

    api
      .getRecordContentsBlobUrl(record.id)
      .then((url) => setContentsUrl(url))
      .catch((err: any) => setContentsErr(err.message || 'Contents image is unavailable for this record.'))
      .finally(() => setContentsLoading(false));

    api
      .getRecordEndBoxBlobUrl(record.id)
      .then((url) => setEndBoxUrl(url))
      .catch((err: any) => setEndBoxErr(err.message || 'End-box image is unavailable for this record.'))
      .finally(() => setEndBoxLoading(false));
  };

  const closeImagePreview = () => {
    if (contentsUrl) window.URL.revokeObjectURL(contentsUrl);
    if (endBoxUrl) window.URL.revokeObjectURL(endBoxUrl);
    setContentsUrl(null);
    setEndBoxUrl(null);
    setContentsErr(null);
    setEndBoxErr(null);
    setZoomedImage(null);
    setPreviewTarget(null);
  };

  const fetchDashboardData = async () => {
    try {
      setIsLoading(true);
      const [recs, exps] = await Promise.all([
        api.getStudentRecords(),
        api.getStudentExperiments(),
      ]);
      setRecords(recs);
      setExperiments(exps);
    } catch (err) {
      console.error('Failed to load student dashboard:', err);
    } finally {
      setIsLoading(false);
    }
  };

  // Metrics calculation
  const totalExps = experiments.length;
  const verifiedRecords = records.filter((r) => r.status === 'VERIFIED');
  const totalVerifiedMarks = verifiedRecords.reduce((acc, r) => acc + (r.detectedMark || 0), 0);
  const averageMark = verifiedRecords.length > 0 ? (totalVerifiedMarks / verifiedRecords.length).toFixed(1) : '-';

  const getStatusBadge = (record?: LabRecord) => {
    if (!record) {
      return (
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-slate-800 text-slate-400 border border-slate-700">
          <Clock className="w-3.5 h-3.5" /> Not Submitted
        </span>
      );
    }

    switch (record.status) {
      case 'VERIFIED':
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-950/70 text-emerald-300 border border-emerald-500/40">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> Verified / Accepted
          </span>
        );
      case 'REJECTED':
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-rose-950/70 text-rose-300 border border-rose-500/40">
            <XCircle className="w-3.5 h-3.5 text-rose-400" /> Blocked
          </span>
        );
      case 'MANUAL_REVIEW':
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-amber-950/70 text-amber-300 border border-amber-500/40">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400" /> Insufficient Evidence
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-indigo-950/70 text-indigo-300 border border-indigo-500/40">
            <Clock className="w-3.5 h-3.5 text-indigo-400" /> Submitted
          </span>
        );
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
      {/* Student Profile Card */}
      <div className="glass-panel rounded-2xl p-6 sm:p-8 mb-8 border border-slate-800 shadow-xl relative overflow-hidden">
        <div className="absolute top-0 right-0 p-8 opacity-10 pointer-events-none">
          <FlaskConical className="w-48 h-48 text-indigo-400" />
        </div>

        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 relative z-10">
          <div className="flex items-start gap-4">
            <div className="w-16 h-16 rounded-2xl bg-gradient-to-tr from-indigo-600 to-violet-600 flex items-center justify-center text-white shadow-xl shadow-indigo-600/25 shrink-0">
              <GraduationCap className="w-8 h-8" />
            </div>
            <div>
              <div className="flex items-center gap-3">
                <h1 className="text-2xl font-bold text-white tracking-tight">{user?.name}</h1>
                <span className="px-2.5 py-0.5 rounded-full text-xs font-mono font-semibold bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                  REG: {user?.registerNumber}
                </span>
              </div>
              <p className="text-sm text-slate-400 mt-1">
                {user?.className || 'III B.E. Electrical & Electronics Engineering'} • Section {user?.section || 'A'}
              </p>
              <div className="flex items-center gap-2 mt-2 text-xs text-emerald-400 font-medium">
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Authenticated Student Physical Record Assessment Active</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={() => navigate('/student/submit-record')}
              className="px-5 py-3 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold text-sm shadow-lg shadow-indigo-600/30 flex items-center gap-2 transition"
            >
              <Camera className="w-4 h-4" />
              <span>Submit Experiment Pages</span>
            </button>
          </div>
        </div>

        {/* Quick Stats Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 mt-8 pt-6 border-t border-slate-800/80">
          <div className="p-3 bg-slate-900/60 rounded-xl border border-slate-800">
            <div className="text-xs text-slate-400">Total Experiments</div>
            <div className="text-xl font-bold text-white mt-1">{totalExps}</div>
          </div>
          <div className="p-3 bg-slate-900/60 rounded-xl border border-slate-800">
            <div className="text-xs text-emerald-400">Verified Submissions</div>
            <div className="text-xl font-bold text-emerald-400 mt-1">{verifiedRecords.length}</div>
          </div>
          <div className="p-3 bg-slate-900/60 rounded-xl border border-slate-800">
            <div className="text-xs text-indigo-400">Average Mark</div>
            <div className="text-xl font-bold text-indigo-400 mt-1">
              {averageMark} <span className="text-xs text-slate-500 font-normal">/ 10</span>
            </div>
          </div>
        </div>
      </div>

      {/* Laboratory Experiments List */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold text-white tracking-tight flex items-center gap-2">
              <FlaskConical className="w-5 h-5 text-indigo-400" />
              MY LABORATORY RECORDS
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Select an experiment to upload your two notebook images (Contents/Index Row & Evaluation Box). No QR codes required.
            </p>
          </div>
          <button
            onClick={fetchDashboardData}
            disabled={isLoading}
            className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-white border border-slate-800 text-xs font-semibold flex items-center gap-1.5 transition shadow-sm"
            title="Refresh laboratory records"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin text-indigo-400' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {isLoading ? (
          <div className="p-12 text-center text-slate-400 glass-panel rounded-2xl">
            <div className="w-8 h-8 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
            Loading laboratory experiments...
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4">
            {experiments.map((exp) => {
              const record = records.find((r) => r.experimentId === exp.id);
              const isVerified = record?.status === 'VERIFIED';
              const endBoxPage = exp.endBoxPageNumber || exp.experimentNumber * 20;

              return (
                <div
                  key={exp.id}
                  className="glass-card rounded-2xl p-5 sm:p-6 border border-slate-800 hover:border-slate-700 transition shadow-lg"
                >
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    {/* Experiment details */}
                    <div className="space-y-1.5 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold font-mono px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 border border-indigo-500/30">
                          EXPERIMENT {exp.experimentNumber}
                        </span>
                        <span className="text-xs text-slate-400 font-medium">{exp.subject}</span>
                      </div>
                      <h3 className="text-base font-bold text-white">{exp.title}</h3>
                      <p className="text-xs text-slate-400 leading-relaxed max-w-2xl">
                        {exp.description}
                      </p>

                      <div className="flex flex-wrap items-center gap-2.5 pt-2 text-xs">
                        <span className="text-slate-400 font-mono bg-slate-900 px-2.5 py-1 rounded border border-slate-800 flex items-center gap-1.5">
                          <BookOpen className="w-3.5 h-3.5 text-indigo-400" />
                          Configured End-Box: <strong className="text-slate-200">Page {endBoxPage}</strong>
                        </span>
                        <span className="text-slate-400 font-mono bg-slate-900 px-2.5 py-1 rounded border border-slate-800 flex items-center gap-1.5">
                          <Award className="w-3.5 h-3.5 text-emerald-400" />
                          Maximum Mark: <strong className="text-slate-200">{exp.maxMark || 10.0} Marks</strong>
                        </span>

                        {/* Submission Date Display */}
                        {record && (record.submissionTimestamp || record.lastSubmittedAt || (record.status !== 'PENDING' && record.createdAt)) ? (
                          <span className="text-slate-300 font-mono bg-slate-900 px-2.5 py-1 rounded border border-slate-800 flex items-center gap-1.5">
                            <Clock className="w-3.5 h-3.5 text-indigo-400" />
                            Submitted:{' '}
                            <strong className="text-slate-100">
                              {new Date(
                                record.submissionTimestamp || record.lastSubmittedAt || record.createdAt
                              ).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                            </strong>
                          </span>
                        ) : (
                          <span className="text-slate-500 font-mono bg-slate-900/60 px-2.5 py-1 rounded border border-slate-800/60 flex items-center gap-1.5">
                            <Clock className="w-3.5 h-3.5 text-slate-600" />
                            Submitted: <strong className="text-slate-500 font-normal">Not Submitted</strong>
                          </span>
                        )}

                        {/* Contents Image Availability */}
                        <span
                          className={`px-2.5 py-1 rounded text-xs font-mono flex items-center gap-1.5 border ${
                            record?.imagePath
                              ? 'bg-emerald-950/40 text-emerald-300 border-emerald-800/40'
                              : 'bg-slate-900/60 text-slate-500 border-slate-800/60'
                          }`}
                        >
                          <FileText className={`w-3.5 h-3.5 ${record?.imagePath ? 'text-emerald-400' : 'text-slate-600'}`} />
                          Contents Image:{' '}
                          <strong className={record?.imagePath ? 'text-emerald-300' : 'text-slate-500 font-normal'}>
                            {record?.imagePath ? 'Available' : 'Missing'}
                          </strong>
                        </span>

                        {/* Endbox Image Availability */}
                        <span
                          className={`px-2.5 py-1 rounded text-xs font-mono flex items-center gap-1.5 border ${
                            record?.endBoxImagePath
                              ? 'bg-emerald-950/40 text-emerald-300 border-emerald-800/40'
                              : 'bg-slate-900/60 text-slate-500 border-slate-800/60'
                          }`}
                        >
                          <ClipboardCheck className={`w-3.5 h-3.5 ${record?.endBoxImagePath ? 'text-emerald-400' : 'text-slate-600'}`} />
                          Endbox Image:{' '}
                          <strong className={record?.endBoxImagePath ? 'text-emerald-300' : 'text-slate-500 font-normal'}>
                            {record?.endBoxImagePath ? 'Available' : 'Missing'}
                          </strong>
                        </span>

                        {isVerified && record?.detectedMark !== null && (
                          <span className="text-emerald-300 font-semibold bg-emerald-950/50 px-2.5 py-1 rounded border border-emerald-800/50">
                            Awarded Mark: {record.detectedMark} / {exp.maxMark || 10}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Status & Submission Action */}
                    <div className="flex flex-wrap sm:flex-nowrap items-center gap-3 lg:border-l lg:border-slate-800 lg:pl-6">
                      <div className="min-w-[130px]">
                        {getStatusBadge(record)}
                      </div>

                      {record && (record.imagePath || record.endBoxImagePath) && (
                        <button
                          type="button"
                          onClick={() => openImagePreview(record, `Experiment ${exp.experimentNumber}: ${exp.title}`)}
                          className="px-3.5 py-2.5 rounded-xl font-semibold text-xs transition flex items-center gap-1.5 bg-slate-800/90 hover:bg-slate-700 text-indigo-300 border border-indigo-500/30 shadow-md"
                          title="Preview submitted Contents & End-Box images"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>View Images</span>
                        </button>
                      )}

                      <button
                        onClick={() => navigate(`/student/submit-record?experimentId=${exp.id}`)}
                        className={`px-4 py-2.5 rounded-xl font-semibold text-xs transition flex items-center gap-1.5 shadow-md ${
                          isVerified
                            ? 'bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700'
                            : 'bg-indigo-600 hover:bg-indigo-500 text-white shadow-indigo-600/20'
                        }`}
                      >
                        <Camera className="w-3.5 h-3.5" />
                        <span>{isVerified ? 'Resubmit / View' : 'Submit Two Images'}</span>
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Student Submitted Images Preview Modal */}
      {previewTarget && (
        <div
          onClick={closeImagePreview}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="glass-panel w-full max-w-4xl rounded-2xl border border-slate-700 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800 bg-slate-900/80">
              <div>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <Eye className="w-4 h-4 text-indigo-400" />
                  Submitted Record Images
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  {previewTarget.title} • Code:{' '}
                  <span className="font-mono text-indigo-300">{previewTarget.record.uniqueRecordCode}</span>
                </p>
              </div>
              <div className="flex items-center gap-3">
                {getStatusBadge(previewTarget.record)}
                <button
                  type="button"
                  onClick={closeImagePreview}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Modal Body: Side-by-Side Previews */}
            <div className="p-6 overflow-y-auto grid grid-cols-1 md:grid-cols-2 gap-5">
              {/* Contents Image Panel */}
              <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-4 flex flex-col">
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                    <FileText className="w-4 h-4 text-indigo-400" />
                    Image 1: Contents / Index Page
                  </span>
                  {contentsUrl && (
                    <button
                      type="button"
                      onClick={() => setZoomedImage({ url: contentsUrl, title: 'Image 1: Contents / Index Page' })}
                      className="px-2.5 py-1 rounded-lg bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 text-xs font-medium hover:bg-indigo-500/25 flex items-center gap-1 transition"
                    >
                      <ZoomIn className="w-3.5 h-3.5" /> Zoom
                    </button>
                  )}
                </div>

                <div className="h-64 bg-slate-950 rounded-lg border border-dashed border-slate-800 flex items-center justify-center overflow-hidden">
                  {contentsLoading ? (
                    <div className="text-xs text-slate-400 flex items-center gap-2">
                      <RefreshCw className="w-4 h-4 animate-spin text-indigo-400" />
                      Loading contents image...
                    </div>
                  ) : contentsErr || !contentsUrl ? (
                    <div className="p-4 text-center">
                      <AlertTriangle className="w-6 h-6 text-amber-400 mx-auto mb-2" />
                      <p className="text-xs font-medium text-slate-300">Contents Image Unavailable</p>
                      <p className="text-xs text-slate-500 mt-1">
                        {contentsErr || 'No contents page image has been stored for this record.'}
                      </p>
                    </div>
                  ) : (
                    <img
                      src={contentsUrl}
                      alt="Submitted Contents Page"
                      onClick={() => setZoomedImage({ url: contentsUrl, title: 'Image 1: Contents / Index Page' })}
                      className="w-full h-full object-contain cursor-pointer"
                    />
                  )}
                </div>
              </div>

              {/* EndBox Image Panel */}
              <div className="bg-slate-900/70 border border-slate-800 rounded-xl p-4 flex flex-col">
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                    <BookOpen className="w-4 h-4 text-violet-400" />
                    Image 2: Evaluation Box
                  </span>
                  {endBoxUrl && (
                    <button
                      type="button"
                      onClick={() => setZoomedImage({ url: endBoxUrl, title: 'Image 2: End-of-Experiment Evaluation Box' })}
                      className="px-2.5 py-1 rounded-lg bg-violet-500/15 border border-violet-500/30 text-violet-300 text-xs font-medium hover:bg-violet-500/25 flex items-center gap-1 transition"
                    >
                      <ZoomIn className="w-3.5 h-3.5" /> Zoom
                    </button>
                  )}
                </div>

                <div className="h-64 bg-slate-950 rounded-lg border border-dashed border-slate-800 flex items-center justify-center overflow-hidden">
                  {endBoxLoading ? (
                    <div className="text-xs text-slate-400 flex items-center gap-2">
                      <RefreshCw className="w-4 h-4 animate-spin text-violet-400" />
                      Loading evaluation box image...
                    </div>
                  ) : endBoxErr || !endBoxUrl ? (
                    <div className="p-4 text-center">
                      <AlertTriangle className="w-6 h-6 text-amber-400 mx-auto mb-2" />
                      <p className="text-xs font-medium text-slate-300">End-Box Image Unavailable</p>
                      <p className="text-xs text-slate-500 mt-1">
                        {endBoxErr || 'No end-of-experiment box image has been stored for this record.'}
                      </p>
                    </div>
                  ) : (
                    <img
                      src={endBoxUrl}
                      alt="Submitted Evaluation Box"
                      onClick={() => setZoomedImage({ url: endBoxUrl, title: 'Image 2: End-of-Experiment Evaluation Box' })}
                      className="w-full h-full object-contain cursor-pointer"
                    />
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen Zoom Modal */}
      {zoomedImage && (
        <div
          onClick={() => setZoomedImage(null)}
          className="fixed inset-0 z-[60] bg-black/90 backdrop-blur-md flex items-center justify-center p-6"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="max-w-5xl w-full max-h-[90vh] bg-slate-900 rounded-2xl border border-indigo-500/30 overflow-hidden flex flex-col shadow-2xl"
          >
            <div className="flex items-center justify-between px-5 py-3 border-b border-slate-800 bg-slate-900">
              <span className="text-sm font-semibold text-slate-200">{zoomedImage.title}</span>
              <button
                type="button"
                onClick={() => setZoomedImage(null)}
                className="p-1 text-slate-400 hover:text-white transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 flex items-center justify-center overflow-auto max-h-[80vh]">
              <img
                src={zoomedImage.url}
                alt={zoomedImage.title}
                className="max-w-full max-h-[75vh] object-contain rounded-lg"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
