import { useState, useEffect, useRef } from 'react';
import {
  ExternalLink,
  Loader2,
  X,
  CheckCircle2,
  AlertCircle,
  Clock,
  Edit3,
  Trash2,
  RefreshCw,
  Upload,
} from 'lucide-react';
import {
  ManualSubmissionTimestampPatch,
  StudentGradeRow,
  SubmissionItem,
} from '../../shared/types.ts';
import { getGasStudentDetail } from '../lib/gasSecureClient.ts';

interface StudentDetailDrawerProps {
  student: StudentGradeRow;
  className: string;
  onClose: () => void;
  onSaveStudentUpdates: (
    studentName: string,
    submissionUpdates: ManualSubmissionTimestampPatch[],
    updatedAsasScore: number | null,
    verificationReason?: string
  ) => Promise<void>;
  onReplaceSingleSubmission: (
    studentNo: number,
    studentName: string,
    submissionId: string,
    payload: { file?: File; sourceUrl?: string; infographicIndex?: 1 | 2 | 3 }
  ) => Promise<void>;
  onDeleteSingleSubmission: (
    studentNo: number,
    studentName: string,
    submissionId: string
  ) => Promise<void>;
}

function toDatetimeLocalInput(isoWib: string | null): string {
  if (!isoWib) return '';
  const m = isoWib.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
  return m ? `${m[1]}T${m[2]}` : '';
}

export function StudentDetailDrawer({
  student,
  className,
  onClose,
  onSaveStudentUpdates,
  onReplaceSingleSubmission,
  onDeleteSingleSubmission,
}: StudentDetailDrawerProps) {
  const [draftSubs, setDraftSubs] = useState<SubmissionItem[]>(student.submissions);
  const [touchedPatches, setTouchedPatches] = useState<
    Record<string, ManualSubmissionTimestampPatch>
  >({});
  const [draftAsas, setDraftAsas] = useState<string>(
    student.asasScore !== null ? String(student.asasScore) : ''
  );
  const [saving, setSaving] = useState(false);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [loadDetailError, setLoadDetailError] = useState<string | null>(null);

  // Per-submission Edit/Replace & Delete state
  const [editingSubId, setEditingSubId] = useState<string | null>(null);
  const [editSubIndex, setEditSubIndex] = useState<1 | 2 | 3>(1);
  const [editSubUrl, setEditSubUrl] = useState('');
  const [editSubFile, setEditSubFile] = useState<File | null>(null);
  const [editSubError, setEditSubError] = useState<string | null>(null);
  const [replacingSubId, setReplacingSubId] = useState<string | null>(null);
  const [subNotice, setSubNotice] = useState<string | null>(null);

  const [confirmDeleteSubId, setConfirmDeleteSubId] = useState<string | null>(null);
  const [deletingSubId, setDeletingSubId] = useState<string | null>(null);
  const singleFileInputRef = useRef<HTMLInputElement | null>(null);

  // Sync draft state whenever parent assessment updates after replace/delete
  useEffect(() => {
    setDraftSubs(student.submissions);
  }, [student.submissions]);

  useEffect(() => {
    setDraftAsas(student.asasScore !== null ? String(student.asasScore) : '');
  }, [student.asasScore]);

  useEffect(() => {
    let active = true;
    const fetchFreshStudentDetail = async () => {
      try {
        setIsLoadingDetail(true);
        setLoadDetailError(null);
        const studentKey = `${student.no}_${student.name}`;
        const res = await getGasStudentDetail(className, studentKey);
        const freshStudent = res.data?.student;
        if (active && freshStudent) {
          if (Array.isArray(freshStudent.submissions)) {
            setDraftSubs(freshStudent.submissions);
          }
          if (freshStudent.asasScore !== undefined) {
            setDraftAsas(freshStudent.asasScore !== null ? String(freshStudent.asasScore) : '');
          }
        }
      } catch (err: any) {
        if (active && err?.status !== 404) {
          setLoadDetailError(err?.message || 'Gagal memuat rincian terbaru dari server.');
        }
      } finally {
        if (active) setIsLoadingDetail(false);
      }
    };

    fetchFreshStudentDetail();
    return () => {
      active = false;
    };
  }, [student.name, student.no, className]);

  const ensurePriorSnapshot = (s: SubmissionItem) => {
    const existing = Array.isArray(s.timestampCandidates) ? [...s.timestampCandidates] : [];