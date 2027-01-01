import React, { useState, useEffect, useRef, useMemo } from 'react';
import { supabase } from '../lib/supabase';
import { db } from '../lib/firebase';
import { collection, query, where, getDocs, orderBy, limit, doc, deleteDoc } from 'firebase/firestore';
import { Button } from './ui/button';
import {
  Loader2,
  Search,
  ExternalLink,
  RefreshCw,
  FileSpreadsheet,
  Pencil,
  Copy,
  Check,
  ZoomIn,
  X,
  BellRing,
  Send,
  Trash2,
  LayoutGrid,
  Columns2,
  CheckCircle2,
  Clock,
  Plus,
  ImageOff,
  Shirt,
  Table2,
  Rows3,
  ArrowRight,
} from 'lucide-react';
import { Input } from './ui/input';
import { toast } from 'sonner';
import {
  syncFullSubmissionToGoogleSheets,
  sendReminderMailToModel,
  buildModelFeedbackLink,
  getActiveSheetId,
  getActiveWebhookUrl,
  getSheetTabNames,
  deleteRecordFromGoogleSheets,
  formatToDDMMYYYY,
} from '../services/googleSheetsService';
import { GoogleSheetsModal } from './GoogleSheetsModal';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from './ui/dialog';
import { extractPhotoUrl } from '../lib/image-utils';
import { getLocalModels } from '../lib/models-service';
import { getSeriesFromStyleNumber } from '../lib/series-utils';

interface RoundData {
  color?: string;
  given_for_fit_date?: string;
  received_date?: string;
  fit_date?: string;
  comments_received_date?: string;
  before_wash?: string;
  after_wash?: string;
  fabric_trims?: string;
  feedback?: string;
  fit_photo_url?: string;
  fit_photos?: any[];
  email_sent?: boolean;
  submitted_at?: string;
}

interface Assignment {
  id: string;
  model_name: string;
  model_email: string;
  color: string;
  size: string;
  given_for_fit_date?: string;
  round1?: RoundData | null;
  round2?: RoundData | null;
  round3?: RoundData | null;
  round4?: RoundData | null;
  round5?: RoundData | null;
}

interface Submission {
  id: string;
  style_number: string;
  type_of_sample: string;
  description: string;
  series: string;
  created_at: string;
  submitted_by: string;
  sample_photo_url?: string;
  assignments?: Assignment[];
}

interface HistoryTabProps {
  onEdit: (submissionId: string, round: string) => void;
}

const SERIES_FILTERS = ['ALL', 'Active wear', 'LW', 'SW', 'General'] as const;
type SeriesFilter = (typeof SERIES_FILTERS)[number];
type StatusFilter = 'PENDING' | 'COMPLETED' | 'ALL';
type ViewMode = 'board' | 'lookbook';
type RoundKey = '1' | '2' | '3' | '4' | '5';
type RoundStatus = 'completed' | 'pending' | 'not_started';

const ROUNDS: readonly RoundKey[] = ['1', '2', '3', '4', '5'];

const hasMeaningfulText = (val?: string | null): boolean => {
  if (!val) return false;
  const s = String(val).trim();
  return s.length > 0 && s !== '-' && s.toLowerCase() !== 'null' && s.toLowerCase() !== 'undefined';
};

const getRoundObj = (assignment: Assignment, round: RoundKey): RoundData | null => {
  const rd = (assignment as any)[`round${round}`];
  return rd && typeof rd === 'object' ? rd : null;
};

const getRoundDate = (assignment: Assignment, round: RoundKey): string => {
  const rData = getRoundObj(assignment, round);
  if (rData?.given_for_fit_date) {
    return formatToDDMMYYYY(rData.given_for_fit_date) || rData.given_for_fit_date;
  }
  if (round === '1' && assignment.given_for_fit_date) {
    return formatToDDMMYYYY(assignment.given_for_fit_date) || assignment.given_for_fit_date;
  }
  return '-';
};

const getRoundColor = (assignment: Assignment, round: RoundKey): string => {
  const rData = getRoundObj(assignment, round);
  if (hasMeaningfulText(rData?.color)) return String(rData!.color).trim();
  if (round === '1' && hasMeaningfulText(assignment.color)) return String(assignment.color).trim();
  return '-';
};

const getRoundStatus = (assignment: Assignment, round: RoundKey): RoundStatus => {
  const rd = getRoundObj(assignment, round);
  const hasFeedback =
    rd &&
    (hasMeaningfulText(rd.before_wash) ||
      hasMeaningfulText(rd.after_wash) ||
      hasMeaningfulText(rd.fabric_trims) ||
      hasMeaningfulText(rd.feedback) ||
      hasMeaningfulText(rd.submitted_at) ||
      hasMeaningfulText(rd.received_date) ||
      hasMeaningfulText(rd.fit_date) ||
      hasMeaningfulText(rd.comments_received_date));

  if (hasFeedback) return 'completed';

  const isStarted =
    round === '1' ||
    Boolean(
      rd &&
        (hasMeaningfulText(rd.given_for_fit_date) ||
          hasMeaningfulText(rd.color) ||
          rd.email_sent === true)
    );

  return isStarted ? 'pending' : 'not_started';
};

const getRoundCounts = (sub: Submission, round: RoundKey) => {
  const list = sub.assignments || [];
  let completed = 0;
  let pending = 0;
  let firstDate = '';
  for (const a of list) {
    const st = getRoundStatus(a, round);
    if (st === 'completed') completed++;
    else if (st === 'pending') pending++;
    if (!firstDate) {
      const d = getRoundDate(a, round);
      if (d !== '-') firstDate = d;
    }
  }
  return {
    total: list.length,
    completed,
    pending,
    active: completed + pending > 0,
    firstDate,
    status: (
      completed + pending === 0
        ? 'not_started'
        : completed === list.length && list.length > 0
          ? 'completed'
          : 'pending'
    ) as RoundStatus,
  };
};

const getStyleOverview = (sub: Submission) => {
  let highestRound: RoundKey = '1';
  for (const r of ROUNDS) {
    if (r === '1') continue;
    if (getRoundCounts(sub, r).active) highestRound = r;
  }
  const latest = getRoundCounts(sub, highestRound);
  const overallStatus: 'completed' | 'pending' =
    latest.total > 0 && latest.completed === latest.total ? 'completed' : 'pending';
  return {
    highestRound,
    completedCount: latest.completed,
    pendingCount: latest.pending,
    totalModels: latest.total,
    overallStatus,
    latestDate: latest.firstDate,
  };
};

const formatDisplayDate = (isoOrRaw?: string): string => {
  if (!isoOrRaw) return '-';
  return formatToDDMMYYYY(isoOrRaw) || '-';
};

const getFitPhotosFromRound = (rd: RoundData | null): string[] => {
  if (!rd) return [];
  const out: string[] = [];
  if (Array.isArray(rd.fit_photos)) {
    for (const p of rd.fit_photos) {
      const u = extractPhotoUrl(typeof p === 'string' ? p : p?.url || p?.dataUrl || '');
      if (u && !out.includes(u)) out.push(u);
    }
  }
  if (rd.fit_photo_url) {
    const u = extractPhotoUrl(rd.fit_photo_url);
    if (u && !out.includes(u)) out.push(u);
  }
  return out;
};

/**
 * Editorial garment thumbnail with shimmer loading, referrerPolicy="no-referrer", and clean fallback.
 */
function GarmentPhoto({
  src,
  alt,
  loading = false,
  className = 'w-14 h-[72px] rounded-lg',
  iconSize = 'w-5 h-5',
  onClick,
}: {
  src?: string;
  alt: string;
  loading?: boolean;
  className?: string;
  iconSize?: string;
  onClick?: (e: React.MouseEvent) => void;
}) {
  const [failed, setFailed] = useState(false);
  const cleanSrc = useMemo(() => extractPhotoUrl(src || ''), [src]);

  useEffect(() => {
    setFailed(false);
  }, [cleanSrc]);

  if (loading && !cleanSrc) {
    return (
      <div
        className={`${className} bg-[#f2f0ee] border border-slate-200/70 animate-pulse shrink-0`}
        aria-label="Loading garment photo"
      />
    );
  }

  if (!cleanSrc || failed) {
    return (
      <div
        className={`${className} bg-gradient-to-br from-[#f8f5f5] to-[#f1f0ee] border border-slate-200/80 flex flex-col items-center justify-center text-slate-300 shrink-0 select-none`}
        title={failed ? 'Photo unavailable' : 'No sample photo attached'}
      >
        {failed ? <ImageOff className={iconSize} /> : <Shirt className={iconSize} />}
      </div>
    );
  }

  const img = (
    <img
      src={cleanSrc}
      alt={alt}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="w-full h-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.04]"
    />
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className={`relative group overflow-hidden border border-slate-200/90 bg-[#f4f2f0] shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 ${className}`}
        title="Zoom garment sample photo"
      >
        {img}
        <span className="absolute inset-0 bg-slate-950/35 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white transition-opacity duration-150">
          <ZoomIn className="w-4 h-4" />
        </span>
      </button>
    );
  }

  return (
    <div className={`relative overflow-hidden border border-slate-200/90 bg-[#f4f2f0] shrink-0 ${className}`}>
      {img}
    </div>
  );
}

/**
 * Compact 5-tick visual round lifecycle track (R1–R5).
 */
function RoundProgressTrack({ sub }: { sub: Submission }) {
  return (
    <div className="flex items-center gap-1" aria-label="Rounds progress R1 to R5">
      {ROUNDS.map((r) => {
        const st = getRoundCounts(sub, r).status;
        const bg =
          st === 'completed'
            ? 'bg-emerald-500'
            : st === 'pending'
              ? 'bg-amber-400'
              : 'bg-slate-200';
        return (
          <span
            key={r}
            title={`Round ${r}: ${st === 'completed' ? 'Received' : st === 'pending' ? 'Pending' : 'Not started'}`}
            className={`h-1 flex-1 rounded-full ${bg}`}
          />
        );
      })}
    </div>
  );
}

/**
 * Synced top + bottom horizontal scrollbar container for the optional Full R1–R5 Table view.
 */
function SyncedScrollContainer({
  children,
  bodyClassName = '',
}: {
  children: React.ReactNode;
  bodyClassName?: string;
}) {
  const topScrollRef = useRef<HTMLDivElement>(null);
  const bodyScrollRef = useRef<HTMLDivElement>(null);
  const [contentWidth, setContentWidth] = useState<number>(1380);
  const [needsHorizontalScroll, setNeedsHorizontalScroll] = useState<boolean>(true);
  const isSyncingRef = useRef<'top' | 'body' | null>(null);

  useEffect(() => {
    const bodyEl = bodyScrollRef.current;
    if (!bodyEl) return;
    const measure = () => {
      setContentWidth(bodyEl.scrollWidth);
      setNeedsHorizontalScroll(bodyEl.scrollWidth > bodyEl.clientWidth + 4);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(bodyEl);
    if (bodyEl.firstElementChild) ro.observe(bodyEl.firstElementChild);
    return () => ro.disconnect();
  }, [children]);

  const handleTopScroll = () => {
    if (isSyncingRef.current === 'body') return;
    isSyncingRef.current = 'top';
    if (topScrollRef.current && bodyScrollRef.current) {
      bodyScrollRef.current.scrollLeft = topScrollRef.current.scrollLeft;
    }
    requestAnimationFrame(() => {
      isSyncingRef.current = null;
    });
  };

  const handleBodyScroll = () => {
    if (isSyncingRef.current === 'top') return;
    isSyncingRef.current = 'body';
    if (topScrollRef.current && bodyScrollRef.current) {
      topScrollRef.current.scrollLeft = bodyScrollRef.current.scrollLeft;
    }
    requestAnimationFrame(() => {
      isSyncingRef.current = null;
    });
  };

  return (
    <div className="w-full min-w-0 max-w-full flex flex-col">
      {needsHorizontalScroll && (
        <div
          ref={topScrollRef}
          onScroll={handleTopScroll}
          className="top-sync-scrollbar w-full shrink-0"
          aria-label="Horizontal table scroll"
        >
          <div style={{ width: `${contentWidth}px`, height: '1px' }} />
        </div>
      )}
      <div
        ref={bodyScrollRef}
        onScroll={handleBodyScroll}
        className={`w-full min-w-0 max-w-full horizontal-only-scrollbar ${bodyClassName}`}
      >
        {children}
      </div>
    </div>
  );
}

export function HistoryTab({ onEdit }: HistoryTabProps) {
  const [submissions, setSubmissions] = useState<Submission[]>(() => {
    try {
      const raw = localStorage.getItem('history_cache');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (_) {}
    return [];
  });
  const [loading, setLoading] = useState(() => {
    try {
      const raw = localStorage.getItem('history_cache');
      if (raw) {
        const parsed = JSON.parse(raw);
        return !(Array.isArray(parsed) && parsed.length > 0);
      }
    } catch (_) {}
    return true;
  });
  const [photoMap, setPhotoMap] = useState<Record<string, string>>({});
  const [loadingPhotos, setLoadingPhotos] = useState(false);

  // ALWAYS default to PENDING so the team sees action-needed styles immediately!
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('PENDING');
  const [selectedSeries, setSelectedSeries] = useState<SeriesFilter>('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [viewMode, setViewMode] = useState<ViewMode>('board');

  const [refreshing, setRefreshing] = useState(false);
  const [supabaseFailed, setSupabaseFailed] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [sheetsModalOpen, setSheetsModalOpen] = useState(false);

  // Split Master-Detail active selection + round
  const [selectedStyleId, setSelectedStyleId] = useState<string | null>(null);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [detailRound, setDetailRound] = useState<RoundKey>('1');
  const [inspectorMode, setInspectorMode] = useState<'round' | 'matrix'>('round');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Lightbox Zoom
  const [previewPhotoModal, setPreviewPhotoModal] = useState<{ url: string; title: string } | null>(null);

  // Mail / Reminder Modal
  const [reminderTarget, setReminderTarget] = useState<{
    sub: Submission;
    assignment: Assignment;
    round: RoundKey;
  } | null>(null);
  const [reminderMessage, setReminderMessage] = useState('');
  const [reminderCustomized, setReminderCustomized] = useState(false);
  const [sendingReminder, setSendingReminder] = useState(false);
  const [mailMode, setMailMode] = useState<'reminder' | 'round'>('reminder');
  const [copiedModalLink, setCopiedModalLink] = useState(false);

  // Delete confirmation
  const [confirmDeleteAId, setConfirmDeleteAId] = useState<string | null>(null);
  const [deletingAId, setDeletingAId] = useState<string | null>(null);

  const photoRunRef = useRef(0);

  const getStylePhoto = (sub: Submission): string => {
    const key = (sub.style_number || '').trim().toLowerCase();
    return photoMap[sub.id] || (key ? photoMap[`style:${key}`] : '') || sub.sample_photo_url || '';
  };

  const saveCleanHistoryCache = (items: Submission[]) => {
    try {
      const slim = items.map((s) => ({
        ...s,
        sample_photo_url:
          s.sample_photo_url && s.sample_photo_url.startsWith('data:')
            ? undefined
            : s.sample_photo_url,
      }));
      localStorage.setItem('history_cache', JSON.stringify(slim));
    } catch (_) {}
  };

  const getDefaultReminderQuote = (styleNo: string, round: string) =>
    `Just a gentle reminder — we are waiting for your Round ${round} fit comments on Style ${styleNo}. Your quick feedback helps us stay on schedule for the next fitting stage. Thank you!`;

  const selectStyle = (sub: Submission, openOnMobile: boolean = false) => {
    const ov = getStyleOverview(sub);
    setSelectedStyleId(sub.id);
    setDetailRound(ov.highestRound);
    setInspectorMode('round');
    setConfirmDeleteAId(null);
    if (openOnMobile) {
      setMobileDrawerOpen(true);
    }
  };

  const openReminderModal = (
    sub: Submission,
    assignment: Assignment,
    round: RoundKey,
    defaultMode: 'reminder' | 'round' = 'reminder'
  ) => {
    setReminderTarget({ sub, assignment, round });
    setMailMode(defaultMode);
    setCopiedModalLink(false);
    setReminderCustomized(false);
    setReminderMessage(getDefaultReminderQuote(sub.style_number, round));
  };

  const handleCopyLink = (link: string, key: string, label: string) => {
    navigator.clipboard.writeText(link);
    setCopiedKey(key);
    toast.success(`Copied ${label}`);
    setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
  };

  const handleSendReminder = async () => {
    if (!reminderTarget) return;
    const { sub, assignment, round } = reminderTarget;
    if (!assignment.model_email) {
      toast.error(`No email address found for ${assignment.model_name}`);
      return;
    }

    setSendingReminder(true);
    try {
      const roundColor = getRoundColor(assignment, round);
      const roundDate = getRoundDate(assignment, round);
      const isReminder = mailMode === 'reminder';
      const photoUrl = getStylePhoto(sub);
      const res = await sendReminderMailToModel({
        submissionId: sub.id,
        assignmentId: assignment.id,
        modelName: assignment.model_name,
        modelEmail: assignment.model_email,
        styleNo: sub.style_number,
        sampleType: sub.type_of_sample,
        size: assignment.size || 'N/A',
        color: roundColor !== '-' ? roundColor : assignment.color || 'N/A',
        givenDate: roundDate !== '-' ? roundDate : '',
        description: sub.description || '',
        round,
        isReminder,
        reminderMessage: isReminder
          ? reminderMessage.trim() || getDefaultReminderQuote(sub.style_number, round)
          : '',
        samplePhotoUrl: photoUrl && photoUrl.startsWith('http') ? photoUrl : undefined,
        samplePhotoBase64: photoUrl && photoUrl.startsWith('data:image') ? photoUrl : undefined,
        senderEmail: sub.submitted_by,
      });

      if (res.success) {
        if (res.samplePhotoUrl && res.samplePhotoUrl.startsWith('http')) {
          const sk = (sub.style_number || '').trim().toLowerCase();
          setPhotoMap((prev) => ({
            ...prev,
            [sub.id]: res.samplePhotoUrl!,
            ...(sk ? { [`style:${sk}`]: res.samplePhotoUrl! } : {}),
          }));
          if (!sub.id.startsWith('sheet-sub-')) {
            supabase
              .from('submissions')
              .update({ sample_photo_url: res.samplePhotoUrl })
              .eq('id', sub.id)
              .then(() => {}, () => {});
          }
        }
        toast.success(
          isReminder
            ? `Reminder sent to ${assignment.model_name} (Round ${round})`
            : `Round ${round} mail sent to ${assignment.model_name}`
        );
        setReminderTarget(null);
      } else if (res.isUnauthorized || res.status === 401) {
        toast.error("Google Apps Script 401 Unauthorized: Set 'Who has access' to 'Anyone'.");
        setSheetsModalOpen(true);
      } else {
        toast.error(res.error || 'Failed to send email.');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to send email.');
    } finally {
      setSendingReminder(false);
    }
  };

  const handleDeleteAssignment = async (sub: Submission, assignment: Assignment) => {
    setDeletingAId(assignment.id);
    setConfirmDeleteAId(null);
    try {
      try {
        await supabase.from('assignments').delete().eq('id', assignment.id);
        const remainingCount = (sub.assignments || []).filter((a) => a.id !== assignment.id).length;
        if (remainingCount === 0 && !sub.id.startsWith('sheet-sub-')) {
          await supabase.from('submissions').delete().eq('id', sub.id);
        }
      } catch (_) {}

      try {
        await deleteDoc(doc(db, 'assignments', assignment.id));
      } catch (_) {}

      const sheetRes = await deleteRecordFromGoogleSheets({
        assignmentId: assignment.id,
        styleNo: sub.style_number,
        modelName: assignment.model_name,
        series: sub.series,
      });

      setSubmissions((prev) => {
        const updated = prev
          .map((s) => {
            if (s.id !== sub.id) return s;
            return { ...s, assignments: (s.assignments || []).filter((a) => a.id !== assignment.id) };
          })
          .filter((s) => (s.assignments || []).length > 0);
        saveCleanHistoryCache(updated);
        if (!updated.some((s) => s.id === sub.id)) {
          setMobileDrawerOpen(false);
        }
        return updated;
      });

      if (sheetRes.deleted) {
        toast.success(`Deleted ${assignment.model_name} from ${sub.style_number}`);
      } else {
        toast.warning(
          `Removed ${assignment.model_name} from app. Please delete the row in Google Sheet (or deploy Code.gs v4.4).`,
          { duration: 6000 }
        );
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to delete model row.');
    } finally {
      setDeletingAId(null);
    }
  };

  /**
   * 3-tier non-blocking photo hydration:
   * 1) Supabase HTTP URLs  2) Apps Script batch getPhotos (v4.4+)  3) Progressive base64 chunks of 3
   */
  const hydrateStylePhotos = async (items: Submission[]) => {
    if (items.length === 0) return;
    const runId = ++photoRunRef.current;
    setLoadingPhotos(true);

    const foundByKey: Record<string, string> = {};
    const recordPhoto = (id: string | undefined, styleNo: string | undefined, rawUrl: string | undefined) => {
      const clean = extractPhotoUrl(rawUrl || '');
      if (!clean || clean.includes('ais-dev-') || clean.includes('/uploads/samples_')) return false;
      if (id) foundByKey[id] = clean;
      const sk = (styleNo || '').trim().toLowerCase();
      if (sk && !foundByKey[`style:${sk}`]) foundByKey[`style:${sk}`] = clean;
      return true;
    };

    const flush = () => {
      if (photoRunRef.current !== runId) return;
      if (Object.keys(foundByKey).length > 0) {
        setPhotoMap((prev) => ({ ...prev, ...foundByKey }));
      }
    };

    try {
      for (const s of items) {
        if (s.sample_photo_url) recordPhoto(s.id, s.style_number, s.sample_photo_url);
      }
      flush();

      const webhookUrl = getActiveWebhookUrl();
      const sheetId = getActiveSheetId();

      const httpSupaTask = supabase
        .from('submissions')
        .select('id, style_number, sample_photo_url')
        .like('sample_photo_url', 'http%')
        .then(({ data }) => {
          if (!Array.isArray(data)) return;
          for (const row of data as any[]) recordPhoto(row.id, row.style_number, row.sample_photo_url);
          flush();
        }, () => {});

      const sheetPhotosTask = webhookUrl
        ? (async () => {
            try {
              const controller = new AbortController();
              const timer = setTimeout(() => controller.abort(), 5000);
              const res = await fetch(
                `${webhookUrl}?action=getPhotos&sheetId=${encodeURIComponent(sheetId)}`,
                { signal: controller.signal }
              );
              clearTimeout(timer);
              if (!res.ok) return;
              const json = await res.json().catch(() => null);
              if (json?.success && json.photos && typeof json.photos === 'object') {
                for (const [styleKey, url] of Object.entries(json.photos)) {
                  if (typeof url === 'string' && url.startsWith('http')) {
                    const normalized = styleKey.trim().toLowerCase();
                    if (!foundByKey[`style:${normalized}`]) foundByKey[`style:${normalized}`] = url;
                  }
                }
                flush();
              }
            } catch (_) {}
          })()
        : Promise.resolve();

      await Promise.all([httpSupaTask, sheetPhotosTask]);
      if (photoRunRef.current !== runId) return;

      const missingIds = items
        .filter((s) => {
          if (!s.id || s.id.startsWith('sheet-sub-')) return false;
          const sk = (s.style_number || '').trim().toLowerCase();
          return !foundByKey[s.id] && !(sk && foundByKey[`style:${sk}`]);
        })
        .map((s) => s.id);

      for (let i = 0; i < missingIds.length; i += 3) {
        if (photoRunRef.current !== runId) return;
        const batch = missingIds.slice(i, i + 3);
        try {
          const { data } = await supabase
            .from('submissions')
            .select('id, style_number, sample_photo_url')
            .in('id', batch)
            .not('sample_photo_url', 'is', null);
          if (Array.isArray(data) && data.length > 0) {
            let added = false;
            for (const row of data as any[]) {
              if (recordPhoto(row.id, row.style_number, row.sample_photo_url)) added = true;
            }
            if (added) flush();
          }
        } catch (_) {}
      }
    } finally {
      if (photoRunRef.current === runId) setLoadingPhotos(false);
    }
  };

  const parseSheetDateToIso = (raw: string, fallbackOffsetMs: number = 0): string => {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return new Date(Date.now() - fallbackOffsetMs).toISOString();
    const dmy = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i);
    if (dmy) {
      let day = Number(dmy[1]);
      let month = Number(dmy[2]);
      const year = Number(dmy[3]);
      if (month > 12 && day <= 12) {
        const tmp = day;
        day = month;
        month = tmp;
      }
      let hours = dmy[4] ? Number(dmy[4]) : 12;
      const mins = dmy[5] ? Number(dmy[5]) : 0;
      const secs = dmy[6] ? Number(dmy[6]) : 0;
      const ampm = dmy[7]?.toUpperCase();
      if (ampm === 'PM' && hours < 12) hours += 12;
      if (ampm === 'AM' && hours === 12) hours = 0;
      const parsed = new Date(year, month - 1, day, hours, mins, secs);
      if (!isNaN(parsed.getTime())) return parsed.toISOString();
    }
    const ts = Date.parse(trimmed);
    if (!isNaN(ts)) return new Date(ts).toISOString();
    return new Date(Date.now() - fallbackOffsetMs).toISOString();
  };

  const fetchAllSubmissionsFromGoogleSheets = async (): Promise<{
    loaded: boolean;
    submissions: Submission[];
  }> => {
    const sheetId = getActiveSheetId();
    if (!sheetId) return { loaded: false, submissions: [] };
    const localModels = getLocalModels();
    const findEmailForName = (name: string) => {
      const clean = (name || '').trim().toLowerCase();
      if (!clean) return '';
      const found = localModels.find((m: any) => (m.name || '').trim().toLowerCase() === clean);
      return found?.email || '';
    };

    const tabs = await getSheetTabNames(sheetId);
    let anyTabLoaded = false;
    const grouped = new Map<string, Submission>();
    const seenRowKeys = new Set<string>();

    const getCellStr = (cell: any): string => {
      if (!cell) return '';
      if (cell.f !== undefined && cell.f !== null && String(cell.f).trim() !== '') return String(cell.f).trim();
      if (cell.v !== undefined && cell.v !== null) return String(cell.v).trim();
      return '';
    };

    const buildRound = (cells: any[], startIdx: number): RoundData | null => {
      const color = getCellStr(cells[startIdx]);
      const given = formatToDDMMYYYY(getCellStr(cells[startIdx + 1]));
      const received = formatToDDMMYYYY(getCellStr(cells[startIdx + 2]));
      const commentsDate = formatToDDMMYYYY(getCellStr(cells[startIdx + 3]));
      const beforeWash = getCellStr(cells[startIdx + 4]);
      const afterWash = getCellStr(cells[startIdx + 5]);
      const fabricTrims = getCellStr(cells[startIdx + 6]);
      const feedback = getCellStr(cells[startIdx + 7]);
      if (!color && !given && !received && !commentsDate && !beforeWash && !afterWash && !fabricTrims && !feedback) {
        return null;
      }
      return {
        color: color || undefined,
        given_for_fit_date: given || undefined,
        received_date: received || undefined,
        comments_received_date: commentsDate || undefined,
        before_wash: beforeWash || undefined,
        after_wash: afterWash || undefined,
        fabric_trims: fabricTrims || undefined,
        feedback: feedback || undefined,
      };
    };

    await Promise.all(
      tabs.map(async (tab) => {
        try {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 5000);
          const res = await fetch(
            `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:json&sheet=${encodeURIComponent(tab)}`,
            { signal: controller.signal }
          );
          clearTimeout(timer);
          if (!res.ok) return;
          const text = await res.text();
          if (!text.includes('google.visualization.Query.setResponse')) return;
          const json = JSON.parse(text.substring(47).slice(0, -2));
          anyTabLoaded = true;
          const rows = json.table?.rows || [];
          const totalRows = rows.length;

          rows.forEach((r: any, idx: number) => {
            const c = r.c || [];
            const styleNo = getCellStr(c[3]);
            const modelName = getCellStr(c[1]);
            if (!styleNo || styleNo.toLowerCase() === 'style no') return;

            const styleKey = styleNo.trim().toLowerCase();
            const modelKey = modelName.trim().toLowerCase();
            const recordId = getCellStr(c[49]) || `sheet-${styleKey}-${modelKey || idx}`;
            const dedupeKey = `${styleKey}::${modelKey}::${recordId}`;
            if (seenRowKeys.has(dedupeKey)) return;
            seenRowKeys.add(dedupeKey);

            const sampleType = getCellStr(c[2]);
            const description = getCellStr(c[4]);
            const size = getCellStr(c[5]);
            const r1 = buildRound(c, 6);
            const r2 = buildRound(c, 14);
            const r3 = buildRound(c, 22);
            const r4 = buildRound(c, 30);
            const r5 = buildRound(c, 38);
            const tsRaw = getCellStr(c[0]) || r1?.given_for_fit_date || '';
            const createdIso = parseSheetDateToIso(tsRaw, (totalRows - idx) * 60000);
            const photoUrl =
              extractPhotoUrl(c[60]?.v) ||
              extractPhotoUrl(c[60]?.f) ||
              extractPhotoUrl(c[62]?.v) ||
              extractPhotoUrl(c[62]?.f) ||
              '';
            const inferredSeries = getSeriesFromStyleNumber(styleNo) || tab;

            const assignmentObj: Assignment = {
              id: recordId,
              model_name: modelName || 'Assigned Model',
              model_email: findEmailForName(modelName),
              color: r1?.color || r2?.color || '',
              size: size || '',
              given_for_fit_date: r1?.given_for_fit_date || '',
              round1: r1,
              round2: r2,
              round3: r3,
              round4: r4,
              round5: r5,
            };

            const existing = grouped.get(styleKey);
            if (existing) {
              if (!existing.assignments) existing.assignments = [];
              const dup = existing.assignments.some(
                (a) =>
                  a.id === assignmentObj.id ||
                  (a.model_name.trim().toLowerCase() === modelKey && modelKey !== '')
              );
              if (!dup) existing.assignments.push(assignmentObj);
              if (!existing.sample_photo_url && photoUrl) existing.sample_photo_url = photoUrl;
              if (new Date(createdIso).getTime() > new Date(existing.created_at).getTime()) {
                existing.created_at = createdIso;
              }
            } else {
              grouped.set(styleKey, {
                id: `sheet-sub-${styleKey}`,
                style_number: styleNo,
                type_of_sample: sampleType || 'Sample',
                description: description || '',
                series: inferredSeries,
                created_at: createdIso,
                submitted_by: 'Google Sheet',
                sample_photo_url: photoUrl || undefined,
                assignments: [assignmentObj],
              });
            }
          });
        } catch (_) {}
      })
    );

    return { loaded: anyTabLoaded, submissions: Array.from(grouped.values()) };
  };

  const reconcileWithGoogleSheet = (
    primary: Submission[],
    sheetResult: { loaded: boolean; submissions: Submission[] }
  ): Submission[] => {
    const metaByStyle = new Map<string, Submission>();
    const addMeta = (sub: Submission) => {
      const styleKey = (sub.style_number || '').trim().toLowerCase();
      if (!styleKey) return;
      const existing = metaByStyle.get(styleKey);
      if (!existing) {
        metaByStyle.set(styleKey, sub);
      } else {
        if (!existing.sample_photo_url && sub.sample_photo_url) {
          existing.sample_photo_url = sub.sample_photo_url;
        }
        const mergedAss = [...(existing.assignments || [])];
        for (const inc of sub.assignments || []) {
          const exists = mergedAss.some(
            (a) =>
              a.id === inc.id ||
              (a.model_name || '').trim().toLowerCase() === (inc.model_name || '').trim().toLowerCase()
          );
          if (!exists) mergedAss.push(inc);
        }
        existing.assignments = mergedAss;
      }
    };

    primary.forEach(addMeta);
    try {
      const rawHist = localStorage.getItem('history_cache');
      if (rawHist) {
        const cached = JSON.parse(rawHist);
        if (Array.isArray(cached)) cached.forEach(addMeta);
      }
    } catch (_) {}

    if (sheetResult.loaded && sheetResult.submissions.length > 0) {
      const reconciled: Submission[] = sheetResult.submissions.map((sheetSub) => {
        const styleKey = (sheetSub.style_number || '').trim().toLowerCase();
        const meta = metaByStyle.get(styleKey);
        const metaAssignments = meta?.assignments || [];

        const reconciledAssignments: Assignment[] = (sheetSub.assignments || []).map((sa) => {
          const saModelKey = (sa.model_name || '').trim().toLowerCase();
          const matched = metaAssignments.find(
            (ma) =>
              (sa.id && ma.id && ma.id === sa.id) ||
              (saModelKey && (ma.model_name || '').trim().toLowerCase() === saModelKey)
          );
          if (!matched) return sa;
          const mergeRound = (mr?: RoundData | null, sr?: RoundData | null): RoundData | null => {
            if (!mr && !sr) return null;
            return {
              ...(mr || {}),
              ...(sr || {}),
              given_for_fit_date:
                formatToDDMMYYYY(sr?.given_for_fit_date || mr?.given_for_fit_date || '') || undefined,
              received_date:
                formatToDDMMYYYY(sr?.received_date || mr?.received_date || mr?.fit_date || '') || undefined,
              comments_received_date:
                formatToDDMMYYYY(sr?.comments_received_date || mr?.comments_received_date || '') || undefined,
              before_wash: sr?.before_wash || mr?.before_wash,
              after_wash: sr?.after_wash || mr?.after_wash,
              fabric_trims: sr?.fabric_trims || mr?.fabric_trims,
              color: sr?.color || mr?.color,
              fit_photos: mr?.fit_photos || sr?.fit_photos,
              fit_photo_url: mr?.fit_photo_url || sr?.fit_photo_url,
              email_sent: mr?.email_sent,
              submitted_at: mr?.submitted_at,
            };
          };

          return {
            ...matched,
            size: sa.size || matched.size,
            color: sa.color || matched.color,
            model_email: matched.model_email || sa.model_email,
            given_for_fit_date:
              formatToDDMMYYYY(sa.given_for_fit_date || matched.given_for_fit_date || '') || undefined,
            round1: mergeRound(matched.round1, sa.round1),
            round2: mergeRound(matched.round2, sa.round2),
            round3: mergeRound(matched.round3, sa.round3),
            round4: mergeRound(matched.round4, sa.round4),
            round5: mergeRound(matched.round5, sa.round5),
          };
        });

        return {
          id: meta && !meta.id.startsWith('sheet-sub-') ? meta.id : sheetSub.id,
          style_number: sheetSub.style_number,
          type_of_sample: sheetSub.type_of_sample || meta?.type_of_sample || 'Sample',
          description: sheetSub.description || meta?.description || '',
          series: sheetSub.series || meta?.series || 'General',
          created_at: meta?.created_at || sheetSub.created_at,
          submitted_by: meta?.submitted_by || sheetSub.submitted_by || 'Google Sheet',
          sample_photo_url: meta?.sample_photo_url || sheetSub.sample_photo_url,
          assignments: reconciledAssignments,
        };
      });

      return reconciled.sort(
        (a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()
      );
    }

    if (sheetResult.loaded && sheetResult.submissions.length === 0) return [];

    return Array.from(metaByStyle.values()).sort(
      (a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime()
    );
  };

  const fetchSubmissions = async () => {
    if (submissions.length === 0) setLoading(true);
    else setRefreshing(true);
    setSupabaseFailed(false);

    const sheetPromise = fetchAllSubmissionsFromGoogleSheets().catch(() => ({
      loaded: false,
      submissions: [] as Submission[],
    }));

    try {
      const { data, error } = await supabase
        .from('submissions')
        .select(`
          id, style_number, type_of_sample, description, series, created_at, submitted_by,
          assignments(id, model_name, model_email, color, size, given_for_fit_date, round1, round2, round3, round4, round5)
        `)
        .order('created_at', { ascending: false });

      if (error) {
        setSupabaseFailed(true);
        throw error;
      }

      if (data) {
        const sheetResult = await sheetPromise;
        const merged = reconcileWithGoogleSheet(data as any, sheetResult);
        setSubmissions(merged);
        setSupabaseFailed(false);
        saveCleanHistoryCache(merged);
        hydrateStylePhotos(merged);
      }
    } catch (_) {
      setSupabaseFailed(true);
      try {
        let querySnapshot;
        try {
          querySnapshot = await getDocs(
            query(collection(db, 'submissions'), orderBy('updatedAt', 'desc'), limit(100))
          );
        } catch (_) {
          querySnapshot = await getDocs(query(collection(db, 'submissions'), limit(100)));
        }

        const submissionIds = querySnapshot.docs.map((d) => d.data().id || d.id);
        const allAssignments: any[] = [];
        for (let i = 0; i < submissionIds.length; i += 30) {
          const chunk = submissionIds.slice(i, i + 30);
          if (chunk.length === 0) continue;
          try {
            const assSnap = await getDocs(
              query(collection(db, 'assignments'), where('submission_id', 'in', chunk))
            );
            assSnap.forEach((assDoc) => {
              const ad = assDoc.data();
              allAssignments.push({
                id: assDoc.id || ad.id,
                submission_id: ad.submission_id || ad.submissionId || '',
                model_name: ad.model_name || ad.modelName || '',
                model_email: ad.model_email || ad.modelEmail || '',
                color: ad.color || '',
                size: ad.size || '',
                given_for_fit_date: ad.given_for_fit_date || '',
                round1: ad.round1 || ad.round1Data || null,
                round2: ad.round2 || ad.round2Data || null,
                round3: ad.round3 || ad.round3Data || null,
                round4: ad.round4 || ad.round4Data || null,
                round5: ad.round5 || ad.round5Data || null,
              });
            });
          } catch (_) {}
        }

        const docs: Submission[] = querySnapshot.docs.map((docSnap) => {
          const d = docSnap.data();
          const subId = d.id || docSnap.id;
          let createdAt = new Date().toISOString();
          const rawTs = d.updatedAt || d.createdAt;
          if (rawTs) {
            try {
              createdAt = rawTs.toDate().toISOString();
            } catch (_) {
              createdAt = rawTs.seconds
                ? new Date(rawTs.seconds * 1000).toISOString()
                : new Date(rawTs).toISOString();
            }
          }
          return {
            id: subId,
            style_number: d.style_number || d.styleNo || '',
            type_of_sample: d.type_of_sample || '',
            description: d.description || '',
            series: d.series || '',
            created_at: createdAt,
            submitted_by: d.submitted_by || 'Unknown',
            sample_photo_url: d.sample_photo_url || undefined,
            assignments: allAssignments.filter((a) => a.submission_id === subId),
          };
        });

        const sheetResult = await sheetPromise;
        const merged = reconcileWithGoogleSheet(docs, sheetResult);
        setSubmissions(merged);
        saveCleanHistoryCache(merged);
        hydrateStylePhotos(merged);
      } catch (_) {
        const sheetResult = await sheetPromise;
        const merged = reconcileWithGoogleSheet([], sheetResult);
        setSubmissions(merged);
        if (sheetResult.loaded || merged.length > 0) {
          saveCleanHistoryCache(merged);
          hydrateStylePhotos(merged);
          return;
        }
        toast.error('Failed to load submission history');
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    fetchSubmissions();
  }, []);

  const normalizeSeries = (rawSeries?: string): Exclude<SeriesFilter, 'ALL'> => {
    const val = (rawSeries || '').trim().toLowerCase();
    if (val === 'active wear' || val === 'activewear') return 'Active wear';
    if (val === 'lw' || val === 'lounge wear' || val === 'loungewear') return 'LW';
    if (val === 'sw' || val === 'sleep wear' || val === 'sleepwear') return 'SW';
    return 'General';
  };

  const getSeriesLabel = (series?: string) => {
    const norm = normalizeSeries(series);
    if (norm === 'LW') return 'Lounge Wear';
    if (norm === 'SW') return 'Sleep Wear';
    if (norm === 'Active wear') return 'Active Wear';
    return 'General';
  };

  // Status counts respect the active collection & search so numbers are always honest
  const scopedBySeriesAndSearch = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return submissions.filter((s) => {
      if (selectedSeries !== 'ALL' && normalizeSeries(s.series) !== selectedSeries) return false;
      if (!q) return true;
      const matchesCore =
        s.style_number?.toLowerCase().includes(q) ||
        s.type_of_sample?.toLowerCase().includes(q) ||
        s.description?.toLowerCase().includes(q) ||
        s.series?.toLowerCase().includes(q);
      if (matchesCore) return true;
      return (s.assignments || []).some(
        (a) => a.model_name?.toLowerCase().includes(q) || a.model_email?.toLowerCase().includes(q)
      );
    });
  }, [submissions, searchTerm, selectedSeries]);

  const statusCounts = useMemo(() => {
    let pending = 0;
    let completed = 0;
    for (const s of scopedBySeriesAndSearch) {
      if (getStyleOverview(s).overallStatus === 'completed') completed++;
      else pending++;
    }
    return { pending, completed, all: scopedBySeriesAndSearch.length };
  }, [scopedBySeriesAndSearch]);

  const seriesCounts = useMemo(() => {
    const counts: Record<SeriesFilter, number> = {
      ALL: 0,
      'Active wear': 0,
      LW: 0,
      SW: 0,
      General: 0,
    };
    for (const s of submissions) {
      if (statusFilter !== 'ALL') {
        const st = getStyleOverview(s).overallStatus;
        if (statusFilter === 'PENDING' && st !== 'pending') continue;
        if (statusFilter === 'COMPLETED' && st !== 'completed') continue;
      }
      counts.ALL += 1;
      counts[normalizeSeries(s.series)] += 1;
    }
    return counts;
  }, [submissions, statusFilter]);

  const filteredSubmissions = useMemo(() => {
    return scopedBySeriesAndSearch.filter((s) => {
      if (statusFilter === 'ALL') return true;
      const st = getStyleOverview(s).overallStatus;
      return statusFilter === 'PENDING' ? st === 'pending' : st === 'completed';
    });
  }, [scopedBySeriesAndSearch, statusFilter]);

  // Keep right inspector always synced to a valid item inside filteredSubmissions
  useEffect(() => {
    if (filteredSubmissions.length === 0) {
      setSelectedStyleId(null);
      return;
    }
    const stillVisible = selectedStyleId && filteredSubmissions.some((s) => s.id === selectedStyleId);
    if (!stillVisible) {
      const first = filteredSubmissions[0];
      setSelectedStyleId(first.id);
      setDetailRound(getStyleOverview(first).highestRound);
      setInspectorMode('round');
      setConfirmDeleteAId(null);
    }
  }, [filteredSubmissions, selectedStyleId]);

  const activeStyle = useMemo(
    () => (selectedStyleId ? filteredSubmissions.find((s) => s.id === selectedStyleId) || null : null),
    [selectedStyleId, filteredSubmissions]
  );

  const handleSyncSingle = async (sub: Submission) => {
    setSyncingId(sub.id);
    try {
      const ov = getStyleOverview(sub);
      const photo = getStylePhoto(sub);
      const payloadSub = photo && !sub.sample_photo_url ? { ...sub, sample_photo_url: photo } : sub;
      const res = await syncFullSubmissionToGoogleSheets(payloadSub, ov.highestRound, false);
      if (res.success) toast.success(`Style ${sub.style_number} synced to Google Sheet`);
      else if (res.errors.some((e) => e.includes('401') || e.includes('Unauthorized') || e.includes('CORS'))) {
        toast.error("Google Sheets 401 Unauthorized: Set 'Who has access' to 'Anyone'.");
        setSheetsModalOpen(true);
      } else {
        toast.error(`Sync warning: ${res.errors.join(', ')}`);
      }
    } catch (err: any) {
      toast.error(err.message || 'Failed to sync');
    } finally {
      setSyncingId(null);
    }
  };

  const handleSyncAllToGoogleSheets = async () => {
    if (filteredSubmissions.length === 0) return;
    setSyncingAll(true);
    let ok = 0;
    let fail = 0;
    toast.info(`Syncing ${filteredSubmissions.length} styles to Google Sheets...`);
    for (const sub of filteredSubmissions) {
      try {
        const ov = getStyleOverview(sub);
        const photo = getStylePhoto(sub);
        const payloadSub = photo && !sub.sample_photo_url ? { ...sub, sample_photo_url: photo } : sub;
        const res = await syncFullSubmissionToGoogleSheets(payloadSub, ov.highestRound, false);
        if (res.success) ok++;
        else {
          fail++;
          if (res.errors.some((e) => e.includes('401') || e.includes('Unauthorized') || e.includes('CORS'))) {
            toast.error("Google Apps Script 401 Unauthorized: Check 'Who has access'.");
            setSheetsModalOpen(true);
            break;
          }
        }
      } catch (_) {
        fail++;
      }
    }
    setSyncingAll(false);
    if (ok > 0) toast.success(`Synced ${ok} styles to Google Sheets`);
    if (fail > 0 && ok === 0) toast.error('Google Sheets sync failed.');
  };

  const renderStatusLabel = (status: RoundStatus, completed?: number, total?: number) => {
    if (status === 'completed') {
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-emerald-700 whitespace-nowrap">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>
            Received{total && total > 1 ? ` ${completed}/${total}` : ''}
          </span>
        </span>
      );
    }
    if (status === 'pending') {
      return (
        <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-amber-700 whitespace-nowrap">
          <Clock className="w-4 h-4 text-amber-500 shrink-0" />
          <span>
            Pending{total && total > 1 ? ` ${completed || 0}/${total}` : ''}
          </span>
        </span>
      );
    }
    return <span className="text-[13px] font-medium text-slate-400 whitespace-nowrap">Not started</span>;
  };

  const renderAllRoundsMatrix = (sub: Submission) => {
    const photo = getStylePhoto(sub);
    const permPhoto = photo.startsWith('http') ? photo : undefined;
    return (
      <SyncedScrollContainer bodyClassName="pb-2">
        <table className="w-full min-w-[1540px] border-separate border-spacing-0 text-[13px]">
          <thead className="bg-gradient-to-b from-[#f5f2f0] to-[#eae6e2] text-[#1e1b1d]">
            <tr>
              <th className="sticky left-0 z-20 bg-[#f0ece9] text-[#1e1b1d] font-bold px-5 py-3.5 text-left border-b border-r border-slate-300/80 shadow-[inset_0_1px_0_rgba(255,255,255,0.9)] min-w-[205px]">
                Model
              </th>
              <th className="font-bold px-3.5 py-3.5 text-center border-b border-r border-slate-300/80 shadow-[inset_0_1px_0_rgba(255,255,255,0.9)] min-w-[72px]">
                Size
              </th>
              {ROUNDS.map((r) => (
                <th
                  key={r}
                  className="font-bold px-4 py-3.5 text-left border-b border-r border-slate-300/80 shadow-[inset_0_1px_0_rgba(255,255,255,0.9)] last:border-r-0 min-w-[255px]"
                >
                  Round {r}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="bg-white">
            {(sub.assignments || []).map((a) => (
              <tr key={a.id} className="hover:bg-[#fcfbfa] align-top">
                <td className="sticky left-0 z-10 bg-white px-5 py-4 border-b border-r border-slate-200 align-top">
                  <div className="text-[15px] font-bold text-[#1e1b1d]">{a.model_name}</div>
                  <div className="text-xs text-slate-500 font-mono break-all mt-1">
                    {a.model_email || '-'}
                  </div>
                </td>
                <td className="px-3.5 py-4 text-center text-sm font-bold text-slate-900 border-b border-r border-slate-200 align-top tabular-nums">
                  {a.size || '-'}
                </td>
                {ROUNDS.map((r) => {
                  const rd = getRoundObj(a, r);
                  const st = getRoundStatus(a, r);
                  const rDate = getRoundDate(a, r);
                  const rColor = getRoundColor(a, r);
                  const recDate = formatDisplayDate(rd?.received_date || rd?.fit_date);
                  const comDate = formatDisplayDate(rd?.comments_received_date);
                  const active = st !== 'not_started';
                  const mLink = active
                    ? buildModelFeedbackLink(sub.id, a.id, r, permPhoto, {
                        styleNo: sub.style_number,
                        sampleType: sub.type_of_sample,
                        modelName: a.model_name,
                        size: a.size,
                        color: rColor !== '-' ? rColor : a.color,
                        givenDate: rDate !== '-' ? rDate : '',
                        desc: sub.description,
                      })
                    : '';
                  const cKey = `mtx-${a.id}-${r}`;
                  return (
                    <td
                      key={r}
                      className="px-4 py-4 border-b border-r border-slate-200 last:border-r-0 align-top space-y-2.5"
                    >
                      {!active ? (
                        <span className="text-slate-400 text-xs font-medium">Not started</span>
                      ) : (
                        <>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[13px] font-bold text-slate-900">{rColor}</span>
                            {st === 'completed' ? (
                              <span className="text-xs font-semibold text-emerald-700 inline-flex items-center gap-1 whitespace-nowrap">
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                Received
                              </span>
                            ) : (
                              <span className="text-xs font-semibold text-amber-700 inline-flex items-center gap-1 whitespace-nowrap">
                                <Clock className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                                Pending
                              </span>
                            )}
                          </div>

                          <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-slate-500 tabular-nums">
                            <span>Given</span>
                            <span className="font-mono font-medium text-slate-900">{rDate}</span>
                            <span>Received</span>
                            <span className="font-mono font-medium text-slate-900">{recDate}</span>
                            <span>Comments</span>
                            <span className="font-mono font-medium text-slate-900">{comDate}</span>
                          </div>

                          {st === 'completed' && rd && (
                            <div className="pt-2.5 border-t border-slate-100 space-y-2 text-[13px] leading-relaxed">
                              <div>
                                <span className="text-xs font-semibold text-slate-500 block">Before wash</span>
                                <span className="text-slate-900 whitespace-pre-line break-words">
                                  {hasMeaningfulText(rd.before_wash) ? rd.before_wash : '—'}
                                </span>
                              </div>
                              <div>
                                <span className="text-xs font-semibold text-slate-500 block">After wash</span>
                                <span className="text-slate-900 whitespace-pre-line break-words">
                                  {hasMeaningfulText(rd.after_wash) ? rd.after_wash : '—'}
                                </span>
                              </div>
                              <div>
                                <span className="text-xs font-semibold text-slate-500 block">Fabric / trims</span>
                                <span className="text-slate-900 whitespace-pre-line break-words">
                                  {hasMeaningfulText(rd.fabric_trims) ? rd.fabric_trims : '—'}
                                </span>
                              </div>
                            </div>
                          )}

                          <div className="pt-2 flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                openReminderModal(sub, a, r, st === 'pending' ? 'reminder' : 'round')
                              }
                              className={`h-8 px-2.5 rounded-md text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap cursor-pointer ${
                                st === 'pending'
                                  ? 'studio-3d-btn-amber text-amber-950'
                                  : 'studio-3d-btn-light text-slate-800'
                              }`}
                            >
                              {st === 'pending' ? (
                                <BellRing className="w-3.5 h-3.5 text-amber-700" />
                              ) : (
                                <Send className="w-3.5 h-3.5 text-slate-600" />
                              )}
                              <span>{st === 'pending' ? 'Remind' : 'Mail'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleCopyLink(mLink, cKey, `Round ${r} link`)}
                              className="h-8 px-2.5 rounded-md text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap studio-3d-btn-light text-slate-700 cursor-pointer"
                            >
                              {copiedKey === cKey ? (
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="w-3.5 h-3.5 text-slate-500" />
                              )}
                              <span>{copiedKey === cKey ? 'Copied' : 'Copy'}</span>
                            </button>
                            <a
                              href={mLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="h-8 px-2.5 rounded-md text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap studio-3d-btn-light text-slate-700"
                            >
                              <ExternalLink className="w-3.5 h-3.5 text-slate-500" />
                              <span>Form</span>
                            </a>
                          </div>
                        </>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </SyncedScrollContainer>
    );
  };

  /**
   * Shared Garment Inspector Content rendered inside the right split pane (desktop)
   * and inside the responsive drawer/modal (mobile & lookbook mode).
   */
  const renderStyleInspector = (sub: Submission, isModal: boolean = false) => {
    const photo = getStylePhoto(sub);
    const overview = getStyleOverview(sub);
    const roundInfo = getRoundCounts(sub, detailRound);
    const assignments = sub.assignments || [];
    const permPhoto = photo.startsWith('http') ? photo : undefined;

    return (
      <div className={isModal ? 'flex flex-col max-h-[92vh] bg-white' : 'flex flex-col bg-white'}>
        {/* Editorial Sculpted 3D Tech-Pack Hero Header */}
        <div className="px-5 sm:px-7 py-6 border-b border-slate-200/90 bg-gradient-to-b from-[#fcfbfa] to-[#f3f0ed] flex flex-col sm:flex-row gap-6 items-start shrink-0">
          <div className="shrink-0 rounded-2xl p-1 bg-white shadow-[0_14px_26px_-10px_rgba(30,27,29,0.28),0_2px_6px_-1px_rgba(30,27,29,0.12)] border border-slate-200/90">
            <GarmentPhoto
              src={photo}
              alt={`${sub.style_number} garment reference`}
              loading={loadingPhotos}
              className="w-28 h-36 sm:w-32 sm:h-40 rounded-xl border-0"
              iconSize="w-7 h-7"
              onClick={
                photo
                  ? () =>
                      setPreviewPhotoModal({
                        url: photo,
                        title: `${sub.style_number} · ${sub.type_of_sample}`,
                      })
                  : undefined
              }
            />
          </div>

          <div className="flex-1 min-w-0 w-full flex flex-col justify-between gap-3.5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-baseline gap-3 flex-wrap">
                  <h2 className="font-mono text-3xl sm:text-[34px] font-bold text-[#1e1b1d] tracking-tight leading-none studio-3d-heading">
                    {sub.style_number}
                  </h2>
                  <span className="text-lg font-bold text-slate-700 leading-none">{sub.type_of_sample}</span>
                </div>
                <p className="text-[13px] font-medium text-slate-600 mt-2 tabular-nums">
                  {getSeriesLabel(sub.series)}
                  <span className="mx-2 text-slate-300" aria-hidden="true">·</span>
                  Created {formatDisplayDate(sub.created_at)}
                  <span className="mx-2 text-slate-300" aria-hidden="true">·</span>
                  {assignments.length} {assignments.length === 1 ? 'model' : 'models'}
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {renderStatusLabel(overview.overallStatus, overview.completedCount, overview.totalModels)}
                {isModal && (
                  <button
                    type="button"
                    onClick={() => setMobileDrawerOpen(false)}
                    className="h-9 w-9 rounded-lg studio-3d-btn-light flex items-center justify-center text-slate-600 cursor-pointer ml-1"
                    aria-label="Close details"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            {sub.description ? (
              <p className="text-sm text-slate-800 leading-relaxed bg-white/95 border border-slate-200/90 shadow-[inset_0_1px_3px_rgba(30,27,29,0.06)] rounded-xl px-4 py-3">
                {sub.description}
              </p>
            ) : (
              <p className="text-[13px] text-slate-400 italic">No garment instructions recorded.</p>
            )}

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => {
                  if (isModal) setMobileDrawerOpen(false);
                  onEdit(sub.id, detailRound);
                }}
                className="h-10 px-5 rounded-lg text-[13px] font-bold text-white inline-flex items-center gap-2 whitespace-nowrap studio-3d-btn-dark cursor-pointer"
              >
                {roundInfo.active ? <Pencil className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                <span>{roundInfo.active ? `Edit Round ${detailRound}` : `Start Round ${detailRound}`}</span>
              </button>

              <button
                type="button"
                disabled={syncingId === sub.id}
                onClick={() => handleSyncSingle(sub)}
                className="h-10 px-4 rounded-lg text-[13px] font-semibold text-slate-800 inline-flex items-center gap-2 whitespace-nowrap studio-3d-btn-light cursor-pointer disabled:opacity-60"
              >
                <FileSpreadsheet className={`w-4 h-4 text-emerald-600 ${syncingId === sub.id ? 'animate-spin' : ''}`} />
                <span>{syncingId === sub.id ? 'Syncing...' : 'Sync Sheet'}</span>
              </button>

              {photo && (
                <button
                  type="button"
                  onClick={() =>
                    setPreviewPhotoModal({
                      url: photo,
                      title: `${sub.style_number} · ${sub.type_of_sample}`,
                    })
                  }
                  className="h-10 px-4 rounded-lg text-[13px] font-semibold text-slate-700 inline-flex items-center gap-2 whitespace-nowrap studio-3d-btn-light cursor-pointer"
                >
                  <ZoomIn className="w-4 h-4 text-slate-500" />
                  <span>Full Photo</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Sculpted 3D 5-Round Fit Selector + Table Mode Toggle */}
        <div className="px-5 sm:px-7 py-4 bg-[#f7f5f3] border-b border-slate-200 flex flex-col xl:flex-row xl:items-center justify-between gap-3.5 shrink-0">
          <div className="grid grid-cols-5 gap-2 flex-1 min-w-0 studio-3d-track p-1.5 rounded-xl border border-slate-300/60">
            {ROUNDS.map((r) => {
              const rc = getRoundCounts(sub, r);
              const active = inspectorMode === 'round' && detailRound === r;
              const statusTone =
                active
                  ? 'text-[#efa4a9]'
                  : rc.status === 'completed'
                    ? 'text-emerald-700'
                    : rc.status === 'pending'
                      ? 'text-amber-700'
                      : 'text-slate-400';

              return (
                <button
                  key={r}
                  type="button"
                  onClick={() => {
                    setInspectorMode('round');
                    setDetailRound(r);
                  }}
                  className={`relative px-3 py-2 rounded-lg text-left cursor-pointer ${
                    active
                      ? 'studio-3d-btn-dark text-white'
                      : 'bg-white/75 hover:bg-white border border-slate-200/80 border-b-2 border-b-slate-300/70 text-slate-700 transition-colors'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className={`text-[13px] font-bold tabular-nums ${active ? 'text-white' : 'text-slate-900'}`}>
                      R{r}
                    </span>
                    {rc.status === 'completed' ? (
                      <CheckCircle2 className={`w-4 h-4 shrink-0 ${active ? 'text-emerald-300' : 'text-emerald-600'}`} />
                    ) : rc.status === 'pending' ? (
                      <Clock className={`w-4 h-4 shrink-0 ${active ? 'text-amber-300' : 'text-amber-500'}`} />
                    ) : (
                      <Plus className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-slate-300' : 'text-slate-400'}`} />
                    )}
                  </div>
                  <div className={`text-[11px] font-mono font-semibold tabular-nums mt-0.5 truncate ${statusTone}`}>
                    {rc.active ? rc.firstDate || `${rc.completed}/${rc.total}` : 'Start'}
                  </div>
                  <div
                    className={`mt-1.5 h-1 w-full rounded-full ${
                      rc.status === 'completed'
                        ? active ? 'bg-emerald-400' : 'bg-emerald-500'
                        : rc.status === 'pending'
                          ? active ? 'bg-amber-400' : 'bg-amber-400'
                          : active ? 'bg-white/25' : 'bg-slate-200'
                    }`}
                  />
                </button>
              );
            })}
          </div>

          <div className="inline-flex items-center gap-1 p-1.5 studio-3d-track rounded-xl border border-slate-300/60 shrink-0 self-start xl:self-center">
            <button
              type="button"
              onClick={() => setInspectorMode('round')}
              className={`h-9 px-3.5 rounded-lg text-[13px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                inspectorMode === 'round'
                  ? 'studio-3d-btn-light text-[#1e1b1d]'
                  : 'text-slate-600 hover:text-slate-950'
              }`}
            >
              <Rows3 className="w-4 h-4" />
              <span>Round</span>
            </button>
            <button
              type="button"
              onClick={() => setInspectorMode('matrix')}
              className={`h-9 px-3.5 rounded-lg text-[13px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                inspectorMode === 'matrix'
                  ? 'studio-3d-btn-light text-[#1e1b1d]'
                  : 'text-slate-600 hover:text-slate-950'
              }`}
            >
              <Table2 className="w-4 h-4" />
              <span>R1–R5 Table</span>
            </button>
          </div>
        </div>

        {/* Model Fit Entries / Matrix Body — full height, zero vertical scroll on Board */}
        <div className={isModal ? 'flex-1 min-h-0 overflow-y-auto' : 'w-full min-w-0'}>
          {inspectorMode === 'matrix' ? (
            renderAllRoundsMatrix(sub)
          ) : !roundInfo.active ? (
            <div className="py-16 px-6 text-center space-y-2.5">
              <p className="text-sm font-semibold text-slate-800">
                Round {detailRound} has not started yet
              </p>
              <p className="text-xs text-slate-500 max-w-md mx-auto leading-relaxed">
                Start Round {detailRound} to assign updated color and date, and automatically email the Round {detailRound} feedback form link to your models.
              </p>
              <Button
                size="sm"
                onClick={() => {
                  if (isModal) setMobileDrawerOpen(false);
                  onEdit(sub.id, detailRound);
                }}
                className="mt-2 h-9 px-4 text-xs bg-[#1e1b1d] hover:bg-[#312c2f] text-white gap-1.5"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Start Round {detailRound}</span>
              </Button>
            </div>
          ) : (
            <>
              {/* Desktop Full Details Table (zero vertical scroll, readable typography, 3D actions) */}
              <div className="hidden md:block w-full horizontal-only-scrollbar">
                <table className="w-full min-w-[820px] border-collapse text-[13px]">
                  <thead>
                    <tr className="bg-gradient-to-b from-[#f5f2f0] to-[#eae6e2] text-[#1e1b1d] border-b border-slate-300/80 shadow-[inset_0_1px_0_rgba(255,255,255,0.9)] text-[13px]">
                      <th className="py-3.5 pl-6 pr-3 text-left font-bold w-[220px]">Model &amp; Specs</th>
                      <th className="py-3.5 px-3 text-left font-bold w-[155px]">Status &amp; Dates</th>
                      <th className="py-3.5 px-3 text-left font-bold">Before Wash</th>
                      <th className="py-3.5 px-3 text-left font-bold w-[115px]">After Wash</th>
                      <th className="py-3.5 px-3 text-left font-bold w-[125px]">Fabric / Trims</th>
                      <th className="py-3.5 px-3 text-left font-bold w-[90px]">Photos</th>
                      <th className="py-3.5 pl-3 pr-6 text-right font-bold w-[155px]">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/80 bg-white">
                    {assignments.map((a) => {
                      const rd = getRoundObj(a, detailRound);
                      const status = getRoundStatus(a, detailRound);
                      const rDate = getRoundDate(a, detailRound);
                      const rColor = getRoundColor(a, detailRound);
                      const modelLink = buildModelFeedbackLink(
                        sub.id,
                        a.id,
                        detailRound,
                        permPhoto,
                        {
                          styleNo: sub.style_number,
                          sampleType: sub.type_of_sample,
                          modelName: a.model_name,
                          size: a.size,
                          color: rColor !== '-' ? rColor : a.color,
                          givenDate: rDate !== '-' ? rDate : '',
                          desc: sub.description,
                        }
                      );
                      const cKey = `${a.id}-${detailRound}`;
                      const fitPhotos = getFitPhotosFromRound(rd);
                      const recDate = formatDisplayDate(rd?.received_date || rd?.fit_date);
                      const comDate = formatDisplayDate(rd?.comments_received_date);

                      return (
                        <tr key={a.id} className="align-top hover:bg-[#fcfbfa] transition-colors">
                          {/* Model & Specs */}
                          <td className="py-5 pl-6 pr-3">
                            <div className="font-bold text-[#1e1b1d] text-[15px]">{a.model_name}</div>
                            <div className="text-xs font-mono text-slate-500 break-all mt-0.5">
                              {a.model_email || 'No email saved'}
                            </div>
                            <div className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px] tabular-nums">
                              <span className="text-slate-500">Size</span>
                              <span className="font-bold text-slate-900">{a.size || '-'}</span>
                              <span className="text-slate-500">Color</span>
                              <span className="font-bold text-slate-900">{rColor}</span>
                              <span className="text-slate-500">Given</span>
                              <span className="font-mono font-semibold text-slate-900">{rDate}</span>
                            </div>
                          </td>

                          {/* Status & Dates */}
                          <td className="py-5 px-3">
                            <div>{renderStatusLabel(status)}</div>
                            <div className="mt-3 space-y-2 text-xs tabular-nums">
                              <div>
                                <span className="text-slate-500 block">Sample received</span>
                                <span className="font-mono font-semibold text-[13px] text-slate-900">{recDate}</span>
                              </div>
                              <div>
                                <span className="text-slate-500 block">Comments date</span>
                                <span className="font-mono font-semibold text-[13px] text-slate-900">{comDate}</span>
                              </div>
                            </div>
                          </td>

                          {/* Wash & Fabric Comments */}
                          {status === 'completed' && rd ? (
                            <>
                              <td className="py-5 px-3 text-[13.5px] text-slate-900 leading-relaxed whitespace-pre-line break-words">
                                {hasMeaningfulText(rd.before_wash) ? rd.before_wash : '—'}
                              </td>
                              <td className="py-5 px-3 text-[13.5px] text-slate-900 leading-relaxed whitespace-pre-line break-words">
                                {hasMeaningfulText(rd.after_wash) ? rd.after_wash : '—'}
                              </td>
                              <td className="py-5 px-3 text-[13.5px] text-slate-900 leading-relaxed whitespace-pre-line break-words">
                                {hasMeaningfulText(rd.fabric_trims) ? rd.fabric_trims : '—'}
                              </td>
                            </>
                          ) : (
                            <td colSpan={3} className="py-5 px-3">
                              <div className="rounded-xl bg-amber-50/70 border border-amber-200/80 px-4 py-3.5 text-[13px] text-amber-950 flex flex-wrap items-center justify-between gap-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.8)]">
                                <span className="font-medium">
                                  Waiting for {a.model_name} to submit Round {detailRound} fit comments.
                                </span>
                                <button
                                  type="button"
                                  onClick={() => openReminderModal(sub, a, detailRound, 'reminder')}
                                  className="h-8 px-3 rounded-lg text-xs font-bold text-amber-950 studio-3d-btn-amber inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
                                >
                                  <span>Send reminder</span>
                                  <ArrowRight className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          )}

                          {/* Fit Photos */}
                          <td className="py-5 px-3">
                            {fitPhotos.length > 0 ? (
                              <div className="flex flex-wrap gap-1.5">
                                {fitPhotos.map((fp, idx) => (
                                  <div key={idx} className="shrink-0">
                                    <GarmentPhoto
                                      src={fp}
                                      alt={`${a.model_name} fit photo ${idx + 1}`}
                                      className="w-12 h-16 rounded-lg shadow-sm"
                                      onClick={() =>
                                        setPreviewPhotoModal({
                                          url: fp,
                                          title: `${sub.style_number} · ${a.model_name} (Round ${detailRound})`,
                                        })
                                      }
                                    />
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>

                          {/* Tactile 3D Row Actions */}
                          <td className="py-5 pl-3 pr-6 text-right">
                            <div className="flex flex-col items-stretch gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  openReminderModal(sub, a, detailRound, status === 'pending' ? 'reminder' : 'round')
                                }
                                className={`h-9 px-3 rounded-lg text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer ${
                                  status === 'pending'
                                    ? 'studio-3d-btn-amber text-amber-950'
                                    : 'studio-3d-btn-dark text-white'
                                }`}
                              >
                                {status === 'pending' ? (
                                  <BellRing className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                                ) : (
                                  <Send className="w-3.5 h-3.5 text-[#efa4a9] shrink-0" />
                                )}
                                <span>{status === 'pending' ? 'Remind' : `Send R${detailRound} Mail`}</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => handleCopyLink(modelLink, cKey, `Round ${detailRound} link`)}
                                className="h-9 px-3 rounded-lg text-[13px] font-semibold text-slate-800 studio-3d-btn-light inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
                              >
                                {copiedKey === cKey ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                                )}
                                <span>{copiedKey === cKey ? 'Copied' : 'Copy Link'}</span>
                              </button>

                              <a
                                href={modelLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="h-9 px-3 rounded-lg text-[13px] font-semibold text-slate-800 studio-3d-btn-light inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                              >
                                <ExternalLink className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                                <span>Open Form</span>
                              </a>

                              {confirmDeleteAId === a.id ? (
                                <div className="flex items-center justify-center gap-1.5 pt-0.5">
                                  <Button
                                    size="sm"
                                    variant="destructive"
                                    disabled={deletingAId === a.id}
                                    className="h-8 text-xs px-2.5 flex-1 font-semibold"
                                    onClick={() => handleDeleteAssignment(sub, a)}
                                  >
                                    {deletingAId === a.id ? '...' : 'Yes'}
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-8 text-xs px-2.5 flex-1 font-semibold"
                                    onClick={() => setConfirmDeleteAId(null)}
                                  >
                                    No
                                  </Button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteAId(a.id)}
                                  className="h-8 px-2.5 rounded-lg text-xs font-semibold text-slate-500 hover:text-rose-700 hover:bg-rose-50 inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5 shrink-0" />
                                  <span>Delete</span>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile Compact Stacked Cards (< md) */}
              <div className="md:hidden divide-y divide-slate-200/80">
                {assignments.map((a) => {
                  const rd = getRoundObj(a, detailRound);
                  const status = getRoundStatus(a, detailRound);
                  const rDate = getRoundDate(a, detailRound);
                  const rColor = getRoundColor(a, detailRound);
                  const modelLink = buildModelFeedbackLink(
                    sub.id,
                    a.id,
                    detailRound,
                    permPhoto,
                    {
                      styleNo: sub.style_number,
                      sampleType: sub.type_of_sample,
                      modelName: a.model_name,
                      size: a.size,
                      color: rColor !== '-' ? rColor : a.color,
                      givenDate: rDate !== '-' ? rDate : '',
                      desc: sub.description,
                    }
                  );
                  const cKey = `${a.id}-${detailRound}`;
                  const fitPhotos = getFitPhotosFromRound(rd);
                  const recDate = formatDisplayDate(rd?.received_date || rd?.fit_date);
                  const comDate = formatDisplayDate(rd?.comments_received_date);

                  return (
                    <div key={a.id} className="px-5 py-5 space-y-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="text-sm font-semibold text-slate-900">{a.model_name}</h3>
                          <p className="text-[11px] font-mono text-slate-400 break-all">
                            {a.model_email || 'No email saved'}
                          </p>
                          <p className="text-xs text-slate-600 mt-1 tabular-nums">
                            Size <strong className="font-semibold text-slate-900">{a.size || '-'}</strong>
                            <span className="mx-1.5 text-slate-300">·</span>
                            Color <strong className="font-semibold text-slate-900">{rColor}</strong>
                            <span className="mx-1.5 text-slate-300">·</span>
                            Given <strong className="font-mono font-semibold text-slate-900">{rDate}</strong>
                          </p>
                        </div>
                        <div className="shrink-0">{renderStatusLabel(status)}</div>
                      </div>

                      {status === 'completed' && rd ? (
                        <div className="rounded-xl bg-[#faf9f8] border border-slate-200/80 p-3.5 space-y-3 text-xs">
                          <div className="flex flex-wrap gap-x-4 gap-y-1 text-slate-500 tabular-nums">
                            <span>
                              Sample received <strong className="font-mono text-slate-900">{recDate}</strong>
                            </span>
                            <span>
                              Comments date <strong className="font-mono text-slate-900">{comDate}</strong>
                            </span>
                          </div>
                          <div className="space-y-2.5 pt-2.5 border-t border-slate-200/70">
                            <div>
                              <span className="text-[11px] font-medium text-slate-400 block">Before wash</span>
                              <p className="text-slate-800 mt-0.5 leading-relaxed whitespace-pre-line">
                                {hasMeaningfulText(rd.before_wash) ? rd.before_wash : '—'}
                              </p>
                            </div>
                            <div>
                              <span className="text-[11px] font-medium text-slate-400 block">After wash</span>
                              <p className="text-slate-800 mt-0.5 leading-relaxed whitespace-pre-line">
                                {hasMeaningfulText(rd.after_wash) ? rd.after_wash : '—'}
                              </p>
                            </div>
                            <div>
                              <span className="text-[11px] font-medium text-slate-400 block">Fabric / trims</span>
                              <p className="text-slate-800 mt-0.5 leading-relaxed whitespace-pre-line">
                                {hasMeaningfulText(rd.fabric_trims) ? rd.fabric_trims : '—'}
                              </p>
                            </div>
                          </div>
                          {fitPhotos.length > 0 && (
                            <div className="flex items-center gap-2 pt-2.5 border-t border-slate-200/70 flex-wrap">
                              {fitPhotos.map((fp, idx) => (
                                <div key={idx} className="shrink-0">
                                  <GarmentPhoto
                                    src={fp}
                                    alt={`${a.model_name} fit photo ${idx + 1}`}
                                    className="w-12 h-14 rounded-md"
                                    onClick={() =>
                                      setPreviewPhotoModal({
                                        url: fp,
                                        title: `${sub.style_number} · ${a.model_name} (Round ${detailRound})`,
                                      })
                                    }
                                  />
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="rounded-xl bg-amber-50/50 border border-amber-200/70 px-3.5 py-2.5 text-xs text-amber-900 flex items-center justify-between gap-2">
                          <span>Waiting for {a.model_name}.</span>
                          <button
                            type="button"
                            onClick={() => openReminderModal(sub, a, detailRound, 'reminder')}
                            className="font-semibold text-amber-800 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                          >
                            <span>Remind</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              openReminderModal(sub, a, detailRound, status === 'pending' ? 'reminder' : 'round')
                            }
                            className="h-8 text-xs border-slate-200 gap-1.5"
                          >
                            {status === 'pending' ? (
                              <BellRing className="w-3.5 h-3.5 text-amber-600" />
                            ) : (
                              <Send className="w-3.5 h-3.5 text-slate-600" />
                            )}
                            <span>{status === 'pending' ? 'Remind' : `Send R${detailRound} Mail`}</span>
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => handleCopyLink(modelLink, cKey, `Round ${detailRound} link`)}
                            className="h-8 text-xs border-slate-200 gap-1.5"
                          >
                            {copiedKey === cKey ? (
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="w-3.5 h-3.5 text-slate-500" />
                            )}
                            <span>{copiedKey === cKey ? 'Copied' : 'Copy Link'}</span>
                          </Button>
                          <a
                            href={modelLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
                          >
                            <ExternalLink className="w-3.5 h-3.5 text-slate-500" />
                            <span>Open Form</span>
                          </a>
                        </div>
                        {confirmDeleteAId === a.id ? (
                          <div className="inline-flex items-center gap-1.5">
                            <span className="text-[11px] font-medium text-rose-700">Delete?</span>
                            <Button
                              size="sm"
                              variant="destructive"
                              disabled={deletingAId === a.id}
                              className="h-7 text-[11px] px-2.5"
                              onClick={() => handleDeleteAssignment(sub, a)}
                            >
                              {deletingAId === a.id ? '...' : 'Yes'}
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-[11px] px-2.5"
                              onClick={() => setConfirmDeleteAId(null)}
                            >
                              No
                            </Button>
                          </div>
                        ) : (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setConfirmDeleteAId(a.id)}
                            className="h-8 text-xs text-slate-400 hover:text-rose-600 gap-1"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Delete</span>
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {supabaseFailed && (
        <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-amber-900 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <span>
            <strong>Showing Google Sheet &amp; cached records.</strong> Primary database is temporarily unreachable.
          </span>
          <Button variant="outline" size="sm" onClick={fetchSubmissions} className="h-8 text-xs border-amber-300 bg-white shrink-0">
            Retry
          </Button>
        </div>
      )}

      {/* Primary Sculpted 3D Studio Workspace Shell */}
      <div className="bg-white border border-slate-300/80 rounded-2xl overflow-x-clip studio-3d-shell">
        {/* Bold 3D Heading Strip + Actions */}
        <div className="px-5 sm:px-7 py-5 border-b border-slate-200/90 bg-gradient-to-b from-[#ffffff] via-[#faf8f7] to-[#f1eeeb] rounded-t-2xl flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-[30px] font-extrabold tracking-tight text-[#1e1b1d] leading-tight studio-3d-heading">
              Fit History &amp; Reviews
            </h1>
            <p className="text-[13px] font-medium text-slate-600 mt-1 tabular-nums">
              {statusCounts.pending} pending
              <span className="mx-2 text-slate-300" aria-hidden="true">·</span>
              {statusCounts.completed} received
              <span className="mx-2 text-slate-300" aria-hidden="true">·</span>
              {submissions.length} total styles
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleSyncAllToGoogleSheets}
              disabled={syncingAll || loading || filteredSubmissions.length === 0}
              className="h-10 px-4 rounded-lg text-[13px] font-semibold text-slate-800 studio-3d-btn-light inline-flex items-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-50"
            >
              <FileSpreadsheet className={`w-4 h-4 text-emerald-600 ${syncingAll ? 'animate-spin' : ''}`} />
              <span>{syncingAll ? 'Syncing...' : 'Sync All'}</span>
            </button>

            <button
              type="button"
              onClick={fetchSubmissions}
              disabled={refreshing}
              className="h-10 w-10 rounded-lg studio-3d-btn-light inline-flex items-center justify-center text-slate-700 cursor-pointer disabled:opacity-50"
              title="Refresh history"
              aria-label="Refresh history"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Tactile 3D Filter & Control Deck */}
        <div className="px-5 sm:px-7 py-4 border-b border-slate-200 bg-[#faf9f8] flex flex-col gap-3.5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            {/* Status Switcher FIRST — Pending is ALWAYS the default */}
            <div
              className="inline-flex items-center gap-1.5 p-1.5 studio-3d-track rounded-xl border border-slate-300/60 self-start"
              role="tablist"
              aria-label="Feedback status filter"
            >
              {(
                [
                  { key: 'PENDING', label: 'Pending', count: statusCounts.pending },
                  { key: 'COMPLETED', label: 'Received', count: statusCounts.completed },
                  { key: 'ALL', label: 'All Status', count: statusCounts.all },
                ] as const
              ).map((item) => {
                const active = statusFilter === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setStatusFilter(item.key)}
                    className={`h-10 px-4 rounded-lg text-[13px] font-bold whitespace-nowrap shrink-0 inline-flex items-center gap-2 cursor-pointer ${
                      active
                        ? 'studio-3d-btn-dark text-white'
                        : 'text-slate-700 hover:bg-white/75 hover:text-slate-950 transition-colors'
                    }`}
                  >
                    <span>{item.label}</span>
                    <span
                      className={`font-mono text-xs font-semibold tabular-nums ${
                        active ? 'text-[#efa4a9]' : 'text-slate-500'
                      }`}
                    >
                      {item.count}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Search + Layout Switcher */}
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative flex-1 sm:flex-none sm:w-72">
                <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
                <Input
                  placeholder="Search style, sample, model..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="pl-10 pr-9 h-10 text-sm bg-white border-slate-300 shadow-[inset_0_1px_3px_rgba(30,27,29,0.08)] rounded-xl focus-visible:ring-slate-900/20"
                />
                {searchTerm && (
                  <button
                    type="button"
                    onClick={() => setSearchTerm('')}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-800 cursor-pointer"
                    aria-label="Clear search"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              <div
                className="inline-flex items-center gap-1 p-1.5 studio-3d-track rounded-xl border border-slate-300/60"
                role="group"
                aria-label="Workspace layout"
              >
                <button
                  type="button"
                  onClick={() => setViewMode('board')}
                  className={`h-9 px-3.5 rounded-lg text-[13px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                    viewMode === 'board'
                      ? 'studio-3d-btn-light text-[#1e1b1d]'
                      : 'text-slate-600 hover:text-slate-950'
                  }`}
                  title="Split Studio Board"
                >
                  <Columns2 className="w-4 h-4" />
                  <span>Board</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('lookbook')}
                  className={`h-9 px-3.5 rounded-lg text-[13px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
                    viewMode === 'lookbook'
                      ? 'studio-3d-btn-light text-[#1e1b1d]'
                      : 'text-slate-600 hover:text-slate-950'
                  }`}
                  title="Photo Lookbook Grid"
                >
                  <LayoutGrid className="w-4 h-4" />
                  <span>Lookbook</span>
                </button>
              </div>
            </div>
          </div>

          {/* Sculpted 3D Collection Filter Buttons */}
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            {SERIES_FILTERS.map((series) => {
              const active = selectedSeries === series;
              const label =
                series === 'ALL'
                  ? 'All Collections'
                  : series === 'LW'
                    ? 'Lounge Wear'
                    : series === 'SW'
                      ? 'Sleep Wear'
                      : series === 'Active wear'
                        ? 'Active Wear'
                        : 'General';
              return (
                <button
                  key={series}
                  type="button"
                  onClick={() => setSelectedSeries(series)}
                  className={`h-9 px-3.5 rounded-lg text-[13px] font-semibold whitespace-nowrap shrink-0 inline-flex items-center gap-2 cursor-pointer ${
                    active
                      ? 'studio-3d-btn-dark text-white'
                      : 'studio-3d-btn-light text-slate-700'
                  }`}
                >
                  <span>{label}</span>
                  <span
                    className={`font-mono text-xs font-semibold tabular-nums ${
                      active ? 'text-[#efa4a9]' : 'text-slate-400'
                    }`}
                  >
                    {seriesCounts[series]}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* WORKSPACE BODY */}
        {loading ? (
          <div className="grid lg:grid-cols-[380px_minmax(0,1fr)] min-h-[520px]">
            <div className="border-r border-slate-200 divide-y divide-slate-100 p-2">
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="p-3 flex items-center gap-3.5">
                  <div className="w-14 h-[72px] rounded-lg bg-[#f2f0ee] animate-pulse shrink-0" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3.5 w-24 bg-[#f2f0ee] rounded animate-pulse" />
                    <div className="h-3 w-36 bg-[#f2f0ee] rounded animate-pulse" />
                    <div className="h-1 w-full bg-[#f2f0ee] rounded-full animate-pulse mt-2" />
                  </div>
                </div>
              ))}
            </div>
            <div className="hidden lg:flex items-center justify-center p-12 text-xs text-slate-400 gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Loading style studio...</span>
            </div>
          </div>
        ) : filteredSubmissions.length === 0 ? (
          <div className="py-20 px-6 text-center space-y-3">
            <Shirt className="w-9 h-9 text-slate-300 mx-auto" />
            <div className="space-y-1">
              <p className="text-sm font-semibold text-slate-900">
                {statusFilter === 'PENDING' && !searchTerm && selectedSeries === 'ALL'
                  ? 'All fit comments are up to date'
                  : 'No styles match these filters'}
              </p>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                {statusFilter === 'PENDING' && !searchTerm && selectedSeries === 'ALL'
                  ? 'Every active style has received feedback. Switch to Received or All Status to browse past rounds.'
                  : 'Try clearing your search or switching status and collection filters.'}
              </p>
            </div>
            <div className="flex items-center justify-center gap-2 pt-1">
              {statusFilter === 'PENDING' && (
                <Button
                  size="sm"
                  onClick={() => setStatusFilter('COMPLETED')}
                  className="h-8 px-3.5 text-xs bg-[#1e1b1d] hover:bg-[#312c2f] text-white"
                >
                  View Received ({statusCounts.completed})
                </Button>
              )}
              {(statusFilter !== 'ALL' || searchTerm || selectedSeries !== 'ALL') && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setStatusFilter('ALL');
                    setSelectedSeries('ALL');
                    setSearchTerm('');
                  }}
                  className="h-8 px-3.5 text-xs border-slate-200"
                >
                  Show All Status
                </Button>
              )}
            </div>
          </div>
        ) : viewMode === 'lookbook' ? (
          /* EDITORIAL 3:4 GARMENT LOOKBOOK GRID */
          <div className="p-5 sm:p-7 bg-[#f5f3f1] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6 rounded-b-2xl">
            {filteredSubmissions.map((sub) => {
              const photo = getStylePhoto(sub);
              const ov = getStyleOverview(sub);
              const modelNames = (sub.assignments || []).map((a) => a.model_name).filter(Boolean);
              return (
                <article
                  key={sub.id}
                  onClick={() => selectStyle(sub, true)}
                  className="group bg-white border border-slate-200/90 rounded-2xl overflow-hidden cursor-pointer studio-3d-card hover:-translate-y-1 transition-transform duration-200 flex flex-col"
                >
                  <div className="aspect-[3/4] w-full bg-[#f4f2f0] overflow-hidden">
                    <GarmentPhoto
                      src={photo}
                      alt={`${sub.style_number} sample garment`}
                      loading={loadingPhotos}
                      className="w-full h-full border-0 rounded-none"
                      iconSize="w-9 h-9"
                    />
                  </div>
                  <div className="p-4 flex flex-col gap-2.5 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <h3 className="font-mono text-lg font-bold text-[#1e1b1d] truncate studio-3d-heading">
                        {sub.style_number}
                      </h3>
                      <span className="text-xs font-mono font-medium text-slate-500 tabular-nums shrink-0">
                        {formatDisplayDate(sub.created_at)}
                      </span>
                    </div>
                    <p className="text-[13px] font-medium text-slate-700 truncate -mt-1">
                      {sub.type_of_sample}
                      <span className="mx-1.5 text-slate-300" aria-hidden="true">·</span>
                      {getSeriesLabel(sub.series)}
                    </p>
                    <p className="text-xs text-slate-500 truncate">
                      {modelNames.length > 0 ? modelNames.join(', ') : 'No models assigned'}
                    </p>
                    <div className="pt-2.5 mt-auto space-y-2 border-t border-slate-100">
                      <RoundProgressTrack sub={sub} />
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13px] font-bold text-slate-800 tabular-nums">
                          Round {ov.highestRound}
                        </span>
                        {renderStatusLabel(ov.overallStatus, ov.completedCount, ov.totalModels)}
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          /* SIGNATURE SPLIT MASTER-DETAIL FIT BOARD */
          <div className="grid lg:grid-cols-[370px_minmax(0,1fr)] xl:grid-cols-[400px_minmax(0,1fr)] min-h-[580px]">
            {/* Left Style Queue Rail */}
            <aside
              aria-label="Style queue"
              className="lg:border-r border-slate-200 bg-[#f4f1ee] p-3 space-y-2 lg:sticky lg:top-4 lg:self-start lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto rounded-bl-2xl"
            >
              {filteredSubmissions.map((sub) => {
                const photo = getStylePhoto(sub);
                const ov = getStyleOverview(sub);
                const selected = activeStyle?.id === sub.id;
                const modelNames = (sub.assignments || []).map((a) => a.model_name).filter(Boolean);

                return (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => {
                      const isMobile = typeof window !== 'undefined' && window.innerWidth < 1024;
                      selectStyle(sub, isMobile);
                    }}
                    className={`w-full text-left p-3.5 rounded-xl flex items-center gap-3.5 transition-all cursor-pointer border ${
                      selected
                        ? 'bg-white border-[#1e1b1d] border-b-[3px] border-b-[#1e1b1d] studio-3d-card'
                        : 'bg-white/65 border-slate-200/80 hover:bg-white hover:border-slate-300'
                    }`}
                  >
                    <GarmentPhoto
                      src={photo}
                      alt={`${sub.style_number} sample`}
                      loading={loadingPhotos}
                      className="w-[60px] h-[78px] rounded-lg shadow-xs"
                      iconSize="w-5 h-5"
                    />

                    <div className="flex-1 min-w-0 space-y-1.5">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="font-mono text-[15px] font-bold text-[#1e1b1d] truncate">
                          {sub.style_number}
                        </span>
                        <span className="font-mono text-xs font-medium text-slate-500 tabular-nums shrink-0">
                          {ov.latestDate || formatDisplayDate(sub.created_at)}
                        </span>
                      </div>

                      <p className="text-[13px] font-medium text-slate-700 truncate">
                        {sub.type_of_sample}
                        <span className="mx-1.5 text-slate-300" aria-hidden="true">·</span>
                        {getSeriesLabel(sub.series)}
                      </p>

                      <p className="text-xs text-slate-500 truncate">
                        {modelNames.length > 0 ? modelNames.join(', ') : 'No models'}
                      </p>

                      <div className="pt-1 space-y-1.5">
                        <RoundProgressTrack sub={sub} />
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-slate-800 tabular-nums">
                            Round {ov.highestRound}
                          </span>
                          {renderStatusLabel(ov.overallStatus, ov.completedCount, ov.totalModels)}
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </aside>

            {/* Right Live Garment Inspector (Desktop — full natural height, zero inner vertical scroll) */}
            <section
              aria-label="Style fit inspector"
              className="hidden lg:flex flex-col min-w-0 bg-white rounded-br-2xl"
            >
              {activeStyle ? (
                renderStyleInspector(activeStyle, false)
              ) : (
                <div className="flex-1 flex items-center justify-center text-sm text-slate-400 p-12">
                  Select a style from the queue to review rounds and feedback.
                </div>
              )}
            </section>
          </div>
        )}
      </div>

      {/* Responsive Inspector Modal (Mobile Board taps & Lookbook Grid clicks) */}
      <Dialog open={mobileDrawerOpen && !!activeStyle} onOpenChange={(open) => !open && setMobileDrawerOpen(false)}>
        <DialogContent
          showCloseButton={false}
          className="sm:max-w-4xl max-w-4xl w-[96vw] max-h-[92vh] p-0 gap-0 bg-white rounded-2xl flex flex-col overflow-hidden border border-slate-200 shadow-xl"
        >
          {activeStyle && renderStyleInspector(activeStyle, true)}
        </DialogContent>
      </Dialog>

      {/* Lightbox Dialog */}
      <Dialog open={!!previewPhotoModal} onOpenChange={(open) => !open && setPreviewPhotoModal(null)}>
        <DialogContent className="sm:max-w-3xl max-w-3xl w-[94vw] p-5 bg-white rounded-2xl border border-slate-200">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold text-slate-900">
              {previewPhotoModal?.title || 'Sample Garment Photo'}
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              High-resolution garment reference photo.
            </DialogDescription>
          </DialogHeader>
          <div className="mt-2 flex items-center justify-center bg-[#141213] rounded-xl overflow-hidden max-h-[70vh] p-2">
            {previewPhotoModal?.url && (
              <img
                src={extractPhotoUrl(previewPhotoModal.url)}
                alt={previewPhotoModal.title || 'Sample garment photo'}
                className="max-h-[65vh] w-auto max-w-full object-contain rounded-lg"
                referrerPolicy="no-referrer"
              />
            )}
          </div>
          <div className="flex justify-end pt-2">
            <Button size="sm" variant="outline" onClick={() => setPreviewPhotoModal(null)}>
              Close
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Send Round / Reminder Mail Dialog */}
      <Dialog open={!!reminderTarget} onOpenChange={(open) => !open && !sendingReminder && setReminderTarget(null)}>
        <DialogContent className="sm:max-w-lg max-w-lg w-[94vw] p-5 bg-white rounded-2xl border border-slate-200">
          {reminderTarget && (() => {
            const modalRoundColor = getRoundColor(reminderTarget.assignment, reminderTarget.round);
            const modalRoundDate = getRoundDate(reminderTarget.assignment, reminderTarget.round);
            const modalPhoto = getStylePhoto(reminderTarget.sub);
            const modalFeedbackLink = buildModelFeedbackLink(
              reminderTarget.sub.id,
              reminderTarget.assignment.id,
              reminderTarget.round,
              modalPhoto && modalPhoto.startsWith('http') ? modalPhoto : undefined,
              {
                styleNo: reminderTarget.sub.style_number,
                sampleType: reminderTarget.sub.type_of_sample,
                modelName: reminderTarget.assignment.model_name,
                size: reminderTarget.assignment.size,
                color: modalRoundColor !== '-' ? modalRoundColor : reminderTarget.assignment.color,
                givenDate: modalRoundDate !== '-' ? modalRoundDate : '',
                desc: reminderTarget.sub.description,
              }
            );
            const isReminderMode = mailMode === 'reminder';

            return (
              <>
                <DialogHeader>
                  <DialogTitle className="text-base font-semibold text-slate-900 flex items-center gap-2">
                    {isReminderMode ? (
                      <BellRing className="w-4 h-4 text-amber-600" />
                    ) : (
                      <Send className="w-4 h-4 text-slate-800" />
                    )}
                    {isReminderMode ? 'Send Reminder Mail' : 'Send Round Feedback Mail'}
                  </DialogTitle>
                  <DialogDescription className="text-xs text-slate-500">
                    {isReminderMode
                      ? `Sends a gentle reminder with the Round ${reminderTarget.round} link without modifying Sheet rows.`
                      : `Re-sends the full Round ${reminderTarget.round} fit request email with sample details and feedback link.`}
                  </DialogDescription>
                </DialogHeader>

                <div className="space-y-4 mt-1">
                  <div className="grid grid-cols-2 gap-1 p-1 bg-[#f3f1ef] rounded-lg">
                    <button
                      type="button"
                      onClick={() => setMailMode('reminder')}
                      className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
                        isReminderMode ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Reminder Mail
                    </button>
                    <button
                      type="button"
                      onClick={() => setMailMode('round')}
                      className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
                        !isReminderMode ? 'bg-white text-slate-900 shadow-2xs' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Round Mail
                    </button>
                  </div>

                  <div className="rounded-xl bg-[#faf9f8] border border-slate-200/80 p-3.5 text-xs space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500">Model</span>
                      <span className="font-semibold text-slate-900">
                        {reminderTarget.assignment.model_name}
                        <span className="font-mono font-normal text-slate-500 ml-1.5">
                          ({reminderTarget.assignment.model_email})
                        </span>
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-slate-500">Style</span>
                      <span className="font-semibold text-slate-800">
                        <span className="font-mono">{reminderTarget.sub.style_number}</span>
                        {' · '}
                        {reminderTarget.sub.type_of_sample}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 tabular-nums">
                      <span className="text-slate-500">Size · Color · Date</span>
                      <span className="font-medium text-slate-800">
                        {reminderTarget.assignment.size || '-'}
                        {' · '}
                        {modalRoundColor !== '-' ? modalRoundColor : reminderTarget.assignment.color || '-'}
                        {' · '}
                        <span className="font-mono">{modalRoundDate}</span>
                      </span>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="text-xs font-medium text-slate-700 block">Round</span>
                    <div className="grid grid-cols-5 gap-1 p-1 bg-[#f3f1ef] rounded-lg">
                      {ROUNDS.map((r) => (
                        <button
                          key={r}
                          type="button"
                          onClick={() => {
                            setCopiedModalLink(false);
                            setReminderTarget((prev) => (prev ? { ...prev, round: r } : null));
                            if (!reminderCustomized) {
                              setReminderMessage(getDefaultReminderQuote(reminderTarget.sub.style_number, r));
                            }
                          }}
                          className={`py-1.5 text-xs font-medium rounded-md transition-colors ${
                            reminderTarget.round === r
                              ? 'bg-white text-slate-900 shadow-2xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          R{r}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="text-xs font-medium text-slate-700 block">
                      Round {reminderTarget.round} feedback link
                    </span>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        readOnly
                        value={modalFeedbackLink}
                        className="flex-1 min-w-0 h-8 rounded-md border border-slate-200 bg-[#faf9f8] px-2.5 text-[11px] font-mono text-slate-600 truncate focus:outline-none"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 text-xs gap-1 shrink-0 border-slate-200"
                        onClick={() => {
                          navigator.clipboard.writeText(modalFeedbackLink);
                          setCopiedModalLink(true);
                          toast.success(`Copied Round ${reminderTarget.round} link`);
                          setTimeout(() => setCopiedModalLink(false), 2000);
                        }}
                      >
                        {copiedModalLink ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                        <span>{copiedModalLink ? 'Copied' : 'Copy'}</span>
                      </Button>
                    </div>
                  </div>

                  {isReminderMode && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label htmlFor="reminder-quote-input" className="text-xs font-medium text-slate-700">
                          Message in email
                        </label>
                        {reminderCustomized && (
                          <button
                            type="button"
                            onClick={() => {
                              setReminderCustomized(false);
                              setReminderMessage(
                                getDefaultReminderQuote(reminderTarget.sub.style_number, reminderTarget.round)
                              );
                            }}
                            className="text-[11px] font-medium text-slate-700 hover:underline"
                          >
                            Reset default
                          </button>
                        )}
                      </div>
                      <textarea
                        id="reminder-quote-input"
                        rows={3}
                        value={reminderMessage}
                        onChange={(e) => {
                          setReminderCustomized(true);
                          setReminderMessage(e.target.value);
                        }}
                        className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900/15 focus-visible:border-slate-400 resize-none"
                      />
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={sendingReminder}
                      onClick={() => setReminderTarget(null)}
                      className="h-9 text-xs"
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={sendingReminder}
                      onClick={handleSendReminder}
                      className={`h-9 text-xs text-white gap-1.5 px-4 font-medium ${
                        isReminderMode
                          ? 'bg-amber-600 hover:bg-amber-700'
                          : 'bg-[#1e1b1d] hover:bg-[#312c2f]'
                      }`}
                    >
                      {sendingReminder ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>Sending...</span>
                        </>
                      ) : (
                        <>
                          <Send className="w-3.5 h-3.5" />
                          <span>
                            {isReminderMode
                              ? `Send Round ${reminderTarget.round} Reminder`
                              : `Send Round ${reminderTarget.round} Mail`}
                          </span>
                        </>
                      )}
                    </Button>
                  </div>
                </div>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>

      <GoogleSheetsModal isOpen={sheetsModalOpen} onOpenChange={setSheetsModalOpen} />
    </div>
  );
}
