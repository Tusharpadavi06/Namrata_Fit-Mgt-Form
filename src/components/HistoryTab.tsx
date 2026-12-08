import React, { useState, useEffect, useRef, useMemo } from 'react';
import { supabase } from '../lib/supabase';
import { db } from '../lib/firebase';
import { collection, query, where, getDocs, orderBy, limit } from 'firebase/firestore';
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
  Camera,
  ZoomIn,
  Maximize2,
  ChevronRight,
  X,
  BellRing,
  Send,
} from 'lucide-react';
import { Input } from './ui/input';
import { toast } from 'sonner';
import {
  syncFullSubmissionToGoogleSheets,
  sendReminderMailToModel,
  buildModelFeedbackLink,
} from '../services/googleSheetsService';
import { GoogleSheetsModal } from './GoogleSheetsModal';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from './ui/dialog';
import { extractPhotoUrl } from '../lib/image-utils';

interface Submission {
  id: string;
  style_number: string;
  type_of_sample: string;
  description: string;
  series: string;
  created_at: string;
  submitted_by: string;
  sample_photo_url?: string;
  assignments?: { 
    id: string;
    model_name: string;
    model_email: string;
    color: string;
    size: string;
    round1?: any;
    round2?: any;
    round3?: any;
    round4?: any;
    round5?: any;
  }[];
}

interface HistoryTabProps {
  onEdit: (submissionId: string, round: string) => void;
}

const SERIES_FILTERS = ['ALL', 'Active wear', 'LW', 'SW', 'General'] as const;
type SeriesFilter = (typeof SERIES_FILTERS)[number];

/**
 * Dual-scrollbar wrapper: renders a native synced horizontal scrollbar directly
 * ABOVE the table header as well as the standard scrollbar inside a bounded viewport,
 * so users can scroll horizontally across columns while viewing rows 1–3 without
 * scrolling vertically to the bottom first.
 */
function SyncedScrollContainer({
  children,
  bodyClassName = 'max-h-[420px]',
  wrapperClassName = '',
}: {
  children: React.ReactNode;
  bodyClassName?: string;
  wrapperClassName?: string;
}) {
  const topScrollRef = useRef<HTMLDivElement>(null);
  const bodyScrollRef = useRef<HTMLDivElement>(null);
  const [contentWidth, setContentWidth] = useState<number>(1600);
  const [needsHorizontalScroll, setNeedsHorizontalScroll] = useState<boolean>(true);
  const isSyncingRef = useRef<'top' | 'body' | null>(null);

  useEffect(() => {
    const bodyEl = bodyScrollRef.current;
    if (!bodyEl) return;

    const measure = () => {
      const scrollW = bodyEl.scrollWidth;
      const clientW = bodyEl.clientWidth;
      setContentWidth(scrollW);
      setNeedsHorizontalScroll(scrollW > clientW + 4);
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(bodyEl);
    const firstChild = bodyEl.firstElementChild;
    if (firstChild) ro.observe(firstChild);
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
    <div className={`w-full min-w-0 max-w-full flex flex-col ${wrapperClassName}`}>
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
        className={`w-full min-w-0 max-w-full regular-table-scrollbar overflow-auto ${bodyClassName}`}
      >
        {children}
      </div>
    </div>
  );
}

export function HistoryTab({ onEdit }: HistoryTabProps) {
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedSeries, setSelectedSeries] = useState<SeriesFilter>('ALL');
  const [refreshing, setRefreshing] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [inlineLinkRound, setInlineLinkRound] = useState<'1' | '2' | '3' | '4' | '5'>('1');
  const [supabaseFailed, setSupabaseFailed] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [sheetsModalOpen, setSheetsModalOpen] = useState(false);
  const [copiedAId, setCopiedAId] = useState<string | null>(null);
  const [previewPhotoModal, setPreviewPhotoModal] = useState<{ url: string; title: string } | null>(null);
  const [fullSizeSub, setFullSizeSub] = useState<Submission | null>(null);
  const [fullSizeLinkRound, setFullSizeLinkRound] = useState<'1' | '2' | '3' | '4' | '5'>('1');
  const [reminderTarget, setReminderTarget] = useState<{
    sub: Submission;
    assignment: NonNullable<Submission['assignments']>[number];
    round: '1' | '2' | '3' | '4' | '5';
  } | null>(null);
  const [reminderMessage, setReminderMessage] = useState('');
  const [reminderCustomized, setReminderCustomized] = useState(false);
  const [sendingReminder, setSendingReminder] = useState(false);

  const getDefaultReminderQuote = (styleNo: string, round: string) =>
    `Just a gentle reminder — we are waiting for your Round ${round} fit comments on Style ${styleNo}. Your quick feedback helps us stay on schedule for the next fitting stage. Thank you!`;

  const openReminderModal = (
    sub: Submission,
    assignment: NonNullable<Submission['assignments']>[number],
    round: '1' | '2' | '3' | '4' | '5'
  ) => {
    setReminderTarget({ sub, assignment, round });
    setReminderCustomized(false);
    setReminderMessage(getDefaultReminderQuote(sub.style_number, round));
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
      const res = await sendReminderMailToModel({
        submissionId: sub.id,
        assignmentId: assignment.id,
        modelName: assignment.model_name,
        modelEmail: assignment.model_email,
        styleNo: sub.style_number,
        sampleType: sub.type_of_sample,
        size: assignment.size || 'N/A',
        color: roundColor !== '-' ? roundColor : assignment.color || 'N/A',
        description: sub.description || '',
        round,
        reminderMessage: reminderMessage.trim() || getDefaultReminderQuote(sub.style_number, round),
        samplePhotoUrl: sub.sample_photo_url,
        senderEmail: sub.submitted_by,
      });

      if (res.success) {
        toast.success(`Reminder email sent to ${assignment.model_name} (Round ${round})!`);
        setReminderTarget(null);
      } else if (res.isUnauthorized || res.status === 401) {
        toast.error("Google Apps Script 401 Unauthorized: Please set 'Who has access' to 'Anyone'.");
        setSheetsModalOpen(true);
      } else {
        toast.error(res.error || 'Failed to send reminder email.');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to send reminder email.');
    } finally {
      setSendingReminder(false);
    }
  };

  const getRoundDate = (assignment: any, round: string) => {
    const rData = assignment[`round${round}`];
    if (rData && rData.given_for_fit_date) return rData.given_for_fit_date;
    return '-';
  };

  const getRoundColor = (assignment: any, round: string) => {
    const rData = assignment[`round${round}`];
    if (rData && rData.color) return rData.color;
    // Fallback to base color for round 1 if round1 object doesn't have it
    if (round === '1') return assignment.color || '-';
    return '-';
  };

  const fetchSubmissions = async () => {
    setLoading(true);
    setSupabaseFailed(false);
    try {
      // Try Supabase first with join for assignments
      const { data, error } = await supabase
        .from('submissions')
        .select(`
          *,
          assignments(id, model_name, model_email, color, size, round1, round2, round3, round4, round5, attachments, fit_photo_url, round1_attachments, round2_attachments, round3_attachments, round4_attachments, round5_attachments)
        `)
        .order('created_at', { ascending: false });

      if (error) {
        console.warn("Supabase fetch in history failed, falling back to Firestore:", error.message);
        setSupabaseFailed(true);
        throw error;
      }

      if (data) {
        setSubmissions(data as any);
        setSupabaseFailed(false);
        try {
          localStorage.setItem('history_cache', JSON.stringify(data));
        } catch (_) {}
      }
    } catch (err) {
      setSupabaseFailed(true);
      // Defer-loaded, resilient chunked Firestore fallback
      try {
        let querySnapshot;
        try {
          const q = query(
            collection(db, 'submissions'),
            orderBy('updatedAt', 'desc'),
            limit(100)
          );
          querySnapshot = await getDocs(q);
        } catch (orderErr) {
          console.warn("Firestore ordered history query failed, trying simple query:", orderErr);
          // Fallback to simpler query without orderBy to ensure results are retrieved even without indices
          const qSimple = query(
            collection(db, 'submissions'),
            limit(100)
          );
          querySnapshot = await getDocs(qSimple);
        }

        const submissionIds = querySnapshot.docs.map(docSnapshot => {
          const d = docSnapshot.data();
          return d.id || docSnapshot.id;
        });

        // 1. Fetch assignments in chunks of 30 using Firestore 'in' operator instead of doing N separate queries
        const allAssignments: any[] = [];
        const chunkSize = 30;
        
        for (let i = 0; i < submissionIds.length; i += chunkSize) {
          const chunk = submissionIds.slice(i, i + chunkSize);
          if (chunk.length === 0) continue;
          
          try {
            const assQ = query(
              collection(db, 'assignments'),
              where('submission_id', 'in', chunk)
            );
            const assSnap = await getDocs(assQ);
            assSnap.forEach(assDoc => {
              const ad = assDoc.data();
              allAssignments.push({
                id: assDoc.id || ad.id,
                submission_id: ad.submission_id || ad.submissionId || '',
                model_name: ad.model_name || ad.modelName || '',
                model_email: ad.model_email || ad.modelEmail || '',
                color: ad.color || '',
                size: ad.size || '',
                round1: ad.round1 || ad.round1Data || null,
                round2: ad.round2 || ad.round2Data || null,
                round3: ad.round3 || ad.round3Data || null,
                round4: ad.round4 || ad.round4Data || null,
                round5: ad.round5 || ad.round5Data || null
              });
            });
          } catch (chunkErr) {
            console.error("Failed to fetch assignment chunk:", chunkErr);
          }
        }

        // 2. Correlate submissions with their loaded assignments in memory
        const docs: Submission[] = querySnapshot.docs.map((docSnapshot) => {
          const d = docSnapshot.data();
          const subId = d.id || docSnapshot.id;
          
          // Match pre-fetched assignments for this submission
          const assList = allAssignments.filter(a => a.submission_id === subId);

          let formattedCreatedAt = new Date().toISOString();
          if (d.updatedAt) {
            try {
              formattedCreatedAt = d.updatedAt.toDate().toISOString();
            } catch (_) {
              if (d.updatedAt.seconds) {
                formattedCreatedAt = new Date(d.updatedAt.seconds * 1000).toISOString();
              } else {
                formattedCreatedAt = new Date(d.updatedAt).toISOString();
              }
            }
          } else if (d.createdAt) {
            try {
              formattedCreatedAt = d.createdAt.toDate().toISOString();
            } catch (_) {
              if (d.createdAt.seconds) {
                formattedCreatedAt = new Date(d.createdAt.seconds * 1000).toISOString();
              } else {
                formattedCreatedAt = new Date(d.createdAt).toISOString();
              }
            }
          }

          return {
            id: subId,
            style_number: d.style_number || d.styleNo || '',
            type_of_sample: d.type_of_sample || '',
            description: d.description || '',
            series: d.series || '',
            created_at: formattedCreatedAt,
            submitted_by: d.submitted_by || 'Unknown',
            assignments: assList
          };
        });

        // Sort in-memory to preserve chrono order if ordered query fell back
        docs.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

        if (docs.length > 0) {
          setSubmissions(docs);
        } else {
          // Check local cache if Firestore returned 0 docs
          const rawHist = localStorage.getItem('history_cache');
          if (rawHist) {
            try {
              const cached = JSON.parse(rawHist);
              if (Array.isArray(cached) && cached.length > 0) {
                setSubmissions(cached);
              }
            } catch (_) {}
          }
        }
      } catch (fErr) {
        console.error("Firestore history fallback also failed:", fErr);
        const rawHist = localStorage.getItem('history_cache');
        if (rawHist) {
          try {
            const cached = JSON.parse(rawHist);
            if (Array.isArray(cached) && cached.length > 0) {
              setSubmissions(cached);
              return;
            }
          } catch (_) {}
        }
        toast.error("Failed to load submission history");
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    fetchSubmissions();
  }, []);

  const hasRoundData = (sub: Submission, round: '1' | '2' | '3' | '4' | '5') => {
    const assignments = sub.assignments || [];
    if (round === '1') return assignments.length > 0;
    return assignments.some((a) => {
      const rData = (a as any)[`round${round}`];
      return Boolean(
        rData &&
          (rData.given_for_fit_date ||
            rData.color ||
            rData.fit_status ||
            rData.comments ||
            rData.submitted_at)
      );
    });
  };

  const normalizeSeries = (rawSeries?: string): Exclude<SeriesFilter, 'ALL'> => {
    const val = (rawSeries || '').trim().toLowerCase();
    if (val === 'active wear' || val === 'activewear') return 'Active wear';
    if (val === 'lw' || val === 'lounge wear' || val === 'loungewear') return 'LW';
    if (val === 'sw' || val === 'sleep wear' || val === 'sleepwear') return 'SW';
    return 'General';
  };

  const seriesCounts = useMemo(() => {
    const counts: Record<SeriesFilter, number> = {
      ALL: submissions.length,
      'Active wear': 0,
      LW: 0,
      SW: 0,
      General: 0,
    };
    for (const s of submissions) {
      counts[normalizeSeries(s.series)] += 1;
    }
    return counts;
  }, [submissions]);

  const filteredSubmissions = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return submissions.filter((s) => {
      if (selectedSeries !== 'ALL' && normalizeSeries(s.series) !== selectedSeries) {
        return false;
      }
      if (!q) return true;
      const matchesCore =
        s.style_number?.toLowerCase().includes(q) ||
        s.type_of_sample?.toLowerCase().includes(q) ||
        s.description?.toLowerCase().includes(q) ||
        s.series?.toLowerCase().includes(q);
      if (matchesCore) return true;
      return (s.assignments || []).some(
        (a) =>
          a.model_name?.toLowerCase().includes(q) ||
          a.model_email?.toLowerCase().includes(q)
      );
    });
  }, [submissions, searchTerm, selectedSeries]);

  const handleRefresh = () => {
    setRefreshing(true);
    fetchSubmissions();
  };

  const handleSyncSingle = async (sub: Submission) => {
    setSyncingId(sub.id);
    try {
      // Determine highest active round in assignments
      let activeRound = '1';
      for (const a of (sub.assignments || [])) {
        if (a.round5 && Object.keys(a.round5).length > 0) activeRound = '5';
        else if (a.round4 && Object.keys(a.round4).length > 0 && parseInt(activeRound) < 4) activeRound = '4';
        else if (a.round3 && Object.keys(a.round3).length > 0 && parseInt(activeRound) < 3) activeRound = '3';
        else if (a.round2 && Object.keys(a.round2).length > 0 && parseInt(activeRound) < 2) activeRound = '2';
      }
      const res = await syncFullSubmissionToGoogleSheets(sub, activeRound, false);
      if (res.success) {
        toast.success(`Style ${sub.style_number} (${res.syncedCount} assignments) synced to Google Sheet with photos!`);
      } else {
        if (res.errors.some(e => e.includes('401') || e.includes('Unauthorized') || e.includes('CORS'))) {
          toast.error("Google Sheets 401 Unauthorized: 'Who has access' must be 'Anyone'. Opening connection settings...");
          setSheetsModalOpen(true);
        } else {
          toast.error(`Sync warning: ${res.errors.join(", ")}`);
        }
      }
    } catch (err: any) {
      toast.error(err.message || "Failed to sync to Google Sheets");
    } finally {
      setSyncingId(null);
    }
  };

  const handleSyncAllToGoogleSheets = async () => {
    if (filteredSubmissions.length === 0) return;
    setSyncingAll(true);
    let successCount = 0;
    let failedCount = 0;

    toast.info(`Starting sync of ${filteredSubmissions.length} styles to Google Sheets...`);

    for (const sub of filteredSubmissions) {
      try {
        const res = await syncFullSubmissionToGoogleSheets(sub, '1', false);
        if (res.success) {
          successCount++;
        } else {
          failedCount++;
          if (res.errors.some(e => e.includes('401') || e.includes('Unauthorized') || e.includes('CORS'))) {
            toast.error("Google Apps Script 401 Unauthorized: Please check 'Who has access' in Apps Script.");
            setSheetsModalOpen(true);
            break;
          }
        }
      } catch (_) {
        failedCount++;
      }
    }

    setSyncingAll(false);
    if (successCount > 0) {
      toast.success(`Successfully synced ${successCount} styles to Google Sheets!`);
    }
    if (failedCount > 0 && successCount === 0) {
      toast.error("Google Sheets sync failed. Please check the Google Sheets & Mail settings.");
    }
  };

  const getSeriesLabel = (series?: string) => {
    const norm = normalizeSeries(series);
    if (norm === 'LW') return 'Lounge Wear (LW)';
    if (norm === 'SW') return 'Sleep Wear (SW)';
    return norm;
  };

  const renderAssignmentMatrixTable = (
    sub: Submission,
    linkRound: '1' | '2' | '3' | '4' | '5',
    isFullSize: boolean
  ) => (
    <table className={`w-full ${isFullSize ? 'min-w-[1740px]' : 'min-w-[1660px]'} border-separate border-spacing-0 text-sm`}>
      <thead className="bg-slate-100 text-slate-800 sticky top-0 z-30">
        <tr>
          <th className="sticky left-0 z-40 bg-slate-100 text-slate-900 font-semibold text-xs px-4 py-3 text-left border-b border-r-2 border-slate-300 min-w-[175px] max-w-[175px] w-[175px] shadow-[4px_0_10px_-3px_rgba(15,23,42,0.12)] select-none">
            Model Name
          </th>
          <th className="text-[11px] font-semibold uppercase tracking-wide text-slate-600 py-3 px-3 border-b border-r border-slate-200 text-left min-w-[225px] bg-slate-100">
            Email
          </th>
          <th className="text-[11px] font-semibold uppercase tracking-wide text-slate-700 py-3 px-2 text-center bg-slate-200/70 border-b border-r border-slate-200 min-w-[72px]">
            Size
          </th>
          <th className="text-[11px] font-semibold uppercase tracking-wide py-3 px-2 text-center text-indigo-800 bg-indigo-50 border-b border-r border-slate-200 min-w-[102px]">
            R1 Date
          </th>
          <th className="text-[11px] font-semibold uppercase tracking-wide py-3 px-2 text-center text-indigo-800 bg-indigo-50 border-b border-r border-slate-200 min-w-[96px]">
            R1 Color
          </th>
          <th className="text-[11px] font-semibold uppercase tracking-wide py-3 px-2 text-center text-amber-800 bg-amber-50 border-b border-r border-slate-200 min-w-[102px]">
            R2 Date
          </th>
          <th className="text-[11px] font-semibold uppercase tracking-wide py-3 px-2 text-center text-amber-800 bg-amber-50 border-b border-r border-slate-200 min-w-[96px]">
            R2 Color
          </th>
          <th className="text-[11px] font-semibold uppercase tracking-wide py-3 px-2 text-center text-emerald-800 bg-emerald-50 border-b border-r border-slate-200 min-w-[102px]">
            R3 Date
          </th>
          <th className="text-[11px] font-semibold uppercase tracking-wide py-3 px-2 text-center text-emerald-800 bg-emerald-50 border-b border-r border-slate-200 min-w-[96px]">
            R3 Color
          </th>
          <th className="text-[11px] font-semibold uppercase tracking-wide py-3 px-2 text-center text-violet-800 bg-violet-50 border-b border-r border-slate-200 min-w-[102px]">
            R4 Date
          </th>
          <th className="text-[11px] font-semibold uppercase tracking-wide py-3 px-2 text-center text-violet-800 bg-violet-50 border-b border-r border-slate-200 min-w-[96px]">
            R4 Color
          </th>
          <th className="text-[11px] font-semibold uppercase tracking-wide py-3 px-2 text-center text-rose-800 bg-rose-50 border-b border-r border-slate-200 min-w-[102px]">
            R5 Date
          </th>
          <th className="text-[11px] font-semibold uppercase tracking-wide py-3 px-2 text-center text-rose-800 bg-rose-50 border-b border-r border-slate-200 min-w-[96px]">
            R5 Color
          </th>
          <th className="text-[11px] font-semibold uppercase tracking-wide py-3 px-3 text-center bg-slate-100 text-slate-700 border-b border-slate-200 min-w-[275px]">
            R{linkRound} Link &amp; Reminder
          </th>
        </tr>
      </thead>
      <tbody className="bg-white">
        {sub.assignments && sub.assignments.length > 0 ? (
          sub.assignments.map((a) => {
            const modelLink = buildModelFeedbackLink(sub.id, a.id, linkRound, sub.sample_photo_url);
            const copyKey = `${a.id}-${linkRound}`;
            const isCopied = copiedAId === copyKey;
            return (
              <tr key={a.id} className="hover:bg-slate-50/90 transition-colors group">
                <td className="sticky left-0 z-20 bg-white group-hover:bg-slate-50 font-semibold text-xs text-slate-900 px-4 py-2.5 border-b border-r-2 border-slate-300 min-w-[175px] max-w-[175px] w-[175px] shadow-[4px_0_10px_-3px_rgba(15,23,42,0.12)] truncate">
                  <span title={a.model_name}>{a.model_name}</span>
                </td>
                <td className="text-xs px-3 py-2.5 text-slate-600 font-mono border-b border-r border-slate-200 whitespace-nowrap min-w-[225px]" title={a.model_email}>
                  {a.model_email}
                </td>
                <td className="text-xs px-2 py-2.5 text-center font-semibold text-slate-800 bg-slate-50/50 border-b border-r border-slate-200 tabular-nums">
                  {a.size || '-'}
                </td>
                <td className="text-xs px-2 py-2.5 text-center font-mono tabular-nums text-slate-700 bg-indigo-50/15 border-b border-r border-slate-200 whitespace-nowrap">
                  {getRoundDate(a, '1')}
                </td>
                <td className="text-xs px-2 py-2.5 text-center text-slate-700 bg-indigo-50/15 border-b border-r border-slate-200 truncate max-w-[100px]" title={getRoundColor(a, '1')}>
                  {getRoundColor(a, '1')}
                </td>
                <td className="text-xs px-2 py-2.5 text-center font-mono tabular-nums text-slate-700 bg-amber-50/15 border-b border-r border-slate-200 whitespace-nowrap">
                  {getRoundDate(a, '2')}
                </td>
                <td className="text-xs px-2 py-2.5 text-center text-slate-700 bg-amber-50/15 border-b border-r border-slate-200 truncate max-w-[100px]" title={getRoundColor(a, '2')}>
                  {getRoundColor(a, '2')}
                </td>
                <td className="text-xs px-2 py-2.5 text-center font-mono tabular-nums text-slate-700 bg-emerald-50/15 border-b border-r border-slate-200 whitespace-nowrap">
                  {getRoundDate(a, '3')}
                </td>
                <td className="text-xs px-2 py-2.5 text-center text-slate-700 bg-emerald-50/15 border-b border-r border-slate-200 truncate max-w-[100px]" title={getRoundColor(a, '3')}>
                  {getRoundColor(a, '3')}
                </td>
                <td className="text-xs px-2 py-2.5 text-center font-mono tabular-nums text-slate-700 bg-violet-50/15 border-b border-r border-slate-200 whitespace-nowrap">
                  {getRoundDate(a, '4')}
                </td>
                <td className="text-xs px-2 py-2.5 text-center text-slate-700 bg-violet-50/15 border-b border-r border-slate-200 truncate max-w-[100px]" title={getRoundColor(a, '4')}>
                  {getRoundColor(a, '4')}
                </td>
                <td className="text-xs px-2 py-2.5 text-center font-mono tabular-nums text-slate-700 bg-rose-50/15 border-b border-r border-slate-200 whitespace-nowrap">
                  {getRoundDate(a, '5')}
                </td>
                <td className="text-xs px-2 py-2.5 text-center text-slate-700 bg-rose-50/15 border-b border-r border-slate-200 truncate max-w-[100px]" title={getRoundColor(a, '5')}>
                  {getRoundColor(a, '5')}
                </td>
                <td className="text-center py-2 px-3 bg-slate-50/60 border-b border-slate-200 whitespace-nowrap">
                  <div className="flex items-center justify-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs px-2.5 gap-1 border-amber-300 bg-amber-50/80 text-amber-800 hover:bg-amber-100 whitespace-nowrap font-medium"
                      onClick={() => openReminderModal(sub, a, linkRound)}
                      title={`Send Round ${linkRound} reminder email to ${a.model_name}`}
                    >
                      <BellRing className="w-3 h-3" />
                      <span>Remind R{linkRound}</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs px-2.5 gap-1 border-slate-300 bg-white text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                      onClick={() => {
                        navigator.clipboard.writeText(modelLink);
                        setCopiedAId(copyKey);
                        setTimeout(() => setCopiedAId(null), 2000);
                        toast.success(`Copied R${linkRound} link for ${a.model_name}`);
                      }}
                    >
                      {isCopied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                      {isCopied ? 'Copied' : `Copy R${linkRound}`}
                    </Button>
                    <a
                      href={modelLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center h-7 w-7 rounded-md text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
                      title={`Open Round ${linkRound} feedback form preview`}
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>
                </td>
              </tr>
            );
          })
        ) : (
          <tr>
            <td colSpan={14} className="py-8 text-center text-xs text-slate-400">
              No model assignments recorded for this style yet.
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );

  return (
    <div className="space-y-4">
      {/* Supabase Offline Fallback Banner */}
      {supabaseFailed && (
        <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl text-amber-800 text-sm space-y-2">
          <div className="flex items-center gap-2 font-semibold text-amber-900">
            <span>Primary Supabase Server Offline</span>
          </div>
          <p className="leading-relaxed text-amber-800 text-xs">
            Your primary database connection (Supabase) is currently unreachable. This usually means your free-tier Supabase project has been <strong>automatically paused</strong> due to inactivity.
          </p>
          <div className="text-xs bg-white/70 p-2.5 rounded-lg border border-amber-200/60 leading-relaxed text-amber-900">
            <strong className="block text-amber-950 mb-1">How to fix / इसे कैसे ठीक करें:</strong>
            <ol className="list-decimal pl-4 space-y-1">
              <li>Log in to your <a href="https://supabase.com/dashboard" target="_blank" rel="noopener noreferrer" className="underline font-semibold hover:text-amber-700">Supabase Dashboard ↗</a>.</li>
              <li>Find the project <code className="bg-amber-100/80 px-1 py-0.5 rounded font-mono text-[11px] border border-amber-200">xbksjtiqcwokbhuplcep</code>.</li>
              <li>Click <strong>"Restore Project"</strong> and refresh this app once active.</li>
            </ol>
          </div>
          <p className="text-[11px] text-amber-700/90 italic">
            Automatically displaying backup Firestore records in the meantime.
          </p>
        </div>
      )}

      {/* Main Submissions Workspace Card */}
      <div className="bg-white border border-slate-200/90 rounded-xl shadow-2xs overflow-hidden">
        {/* Toolbar: Title, Category Filters, Search & Sync Actions */}
        <div className="p-4 sm:px-5 border-b border-slate-200/90 bg-white flex flex-col gap-3.5">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <h2 className="text-base font-bold text-slate-900 tracking-tight">
                Submission History
              </h2>
              <span className="text-xs font-medium text-slate-500 tabular-nums">
                {filteredSubmissions.length} of {submissions.length} styles
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 sm:flex-none sm:w-64">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
                <Input
                  placeholder="Search style, sample, or model..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="pl-9 pr-8 h-9 text-xs bg-slate-50/70 border-slate-200 focus-visible:bg-white"
                />
                {searchTerm && (
                  <button
                    type="button"
                    onClick={() => setSearchTerm('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                    aria-label="Clear search"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <Button
                variant="outline"
                size="sm"
                onClick={handleSyncAllToGoogleSheets}
                disabled={syncingAll || loading || filteredSubmissions.length === 0}
                className="gap-1.5 text-xs border-emerald-200 text-emerald-800 hover:bg-emerald-50 h-9 whitespace-nowrap shrink-0"
                title="Sync all listed styles to Google Sheet"
              >
                <FileSpreadsheet className={`w-3.5 h-3.5 text-emerald-600 ${syncingAll ? 'animate-spin' : ''}`} />
                <span>{syncingAll ? 'Syncing...' : 'Sync All to Sheet'}</span>
              </Button>

              <Button
                variant="outline"
                size="icon"
                onClick={handleRefresh}
                disabled={refreshing}
                className="h-9 w-9 border-slate-200 text-slate-600 hover:text-slate-900 shrink-0"
                title="Refresh history"
              >
                <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
              </Button>
            </div>
          </div>

          {/* Segmented Collection Filter Bar */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {SERIES_FILTERS.map((series) => {
              const active = selectedSeries === series;
              const label =
                series === 'ALL'
                  ? 'All Collections'
                  : series === 'LW'
                    ? 'Lounge Wear (LW)'
                    : series === 'SW'
                      ? 'Sleep Wear (SW)'
                      : series;
              return (
                <button
                  key={series}
                  type="button"
                  onClick={() => setSelectedSeries(series)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                    active
                      ? 'bg-slate-900 text-white'
                      : 'bg-slate-100/80 text-slate-600 hover:bg-slate-200/70 hover:text-slate-900'
                  }`}
                >
                  <span>{label}</span>
                  <span
                    className={`text-[11px] tabular-nums ${
                      active ? 'text-slate-300' : 'text-slate-400'
                    }`}
                  >
                    {seriesCounts[series]}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Main Table Container — Bounded vertical viewport with sticky header & zero horizontal overflow on desktop */}
        {loading ? (
          <div className="flex flex-col items-center justify-center py-16 gap-3">
            <Loader2 className="w-7 h-7 animate-spin text-indigo-600" />
            <p className="text-xs text-slate-500">Loading submission records...</p>
          </div>
        ) : filteredSubmissions.length === 0 ? (
          <div className="py-16 px-6 text-center space-y-2">
            <p className="text-sm font-medium text-slate-700">No matching submissions found</p>
            <p className="text-xs text-slate-500">
              Try adjusting your search query or switching the collection filter.
            </p>
            {(searchTerm || selectedSeries !== 'ALL') && (
              <Button
                variant="outline"
                size="sm"
                className="mt-2 h-8 text-xs"
                onClick={() => {
                  setSearchTerm('');
                  setSelectedSeries('ALL');
                }}
              >
                Reset filters
              </Button>
            )}
          </div>
        ) : (
          <div className="max-h-[calc(100vh-340px)] min-h-[380px] overflow-y-auto overflow-x-auto regular-table-scrollbar">
            <table className="w-full min-w-[940px] border-collapse text-left">
              <thead className="sticky top-0 z-20 bg-slate-50/95 backdrop-blur-xs border-b border-slate-200">
                <tr>
                  <th className="py-3 pl-5 pr-3 text-[11px] font-semibold uppercase tracking-wider text-slate-500 w-[30%]">
                    Style &amp; Sample
                  </th>
                  <th className="py-3 px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-500 w-[14%]">
                    Collection &amp; Date
                  </th>
                  <th className="py-3 px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-500 w-[19%]">
                    Assigned Models
                  </th>
                  <th className="py-3 px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-500 w-[19%]">
                    Fit Rounds
                  </th>
                  <th className="py-3 pl-3 pr-5 text-[11px] font-semibold uppercase tracking-wider text-slate-500 text-right w-[18%]">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/80 bg-white">
                {filteredSubmissions.map((sub) => {
                  const isExpanded = expandedId === sub.id;
                  const modelNames = (sub.assignments || []).map((a) => a.model_name).filter(Boolean);
                  const visibleModels = modelNames.slice(0, 3).join(', ');
                  const extraModelsCount = Math.max(0, modelNames.length - 3);

                  return (
                    <React.Fragment key={sub.id}>
                      <tr
                        className={`transition-colors cursor-pointer ${
                          isExpanded ? 'bg-indigo-50/40' : 'hover:bg-slate-50/80'
                        }`}
                        onClick={() => setExpandedId(isExpanded ? null : sub.id)}
                      >
                        {/* Style & Sample */}
                        <td className="py-3.5 pl-5 pr-3 align-middle">
                          <div className="flex items-center gap-3 min-w-0">
                            <span
                              className={`inline-flex items-center justify-center w-6 h-6 rounded-md border transition-colors shrink-0 ${
                                isExpanded
                                  ? 'bg-indigo-600 border-indigo-600 text-white'
                                  : 'bg-white border-slate-200 text-slate-500'
                              }`}
                            >
                              <ChevronRight
                                className={`w-3.5 h-3.5 transition-transform duration-150 ${
                                  isExpanded ? 'rotate-90' : ''
                                }`}
                              />
                            </span>

                            {sub.sample_photo_url ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setPreviewPhotoModal({
                                    url: sub.sample_photo_url!,
                                    title: `Sample Garment: ${sub.style_number} (${sub.type_of_sample})`,
                                  });
                                }}
                                className="relative group w-9 h-9 rounded-lg overflow-hidden border border-slate-200 bg-slate-50 shrink-0"
                                title="Click to zoom garment sample photo"
                              >
                                <img
                                  src={extractPhotoUrl(sub.sample_photo_url)}
                                  alt={`${sub.style_number} sample`}
                                  className="w-full h-full object-cover"
                                  referrerPolicy="no-referrer"
                                />
                              </button>
                            ) : (
                              <div className="w-9 h-9 rounded-lg border border-dashed border-slate-200 bg-slate-50/70 flex items-center justify-center text-slate-300 shrink-0">
                                <Camera className="w-3.5 h-3.5" />
                              </div>
                            )}

                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="font-mono text-sm font-bold text-slate-900 tracking-tight">
                                  {sub.style_number}
                                </span>
                                <span className="text-slate-300" aria-hidden="true">·</span>
                                <span className="text-xs font-medium text-slate-700 truncate">
                                  {sub.type_of_sample}
                                </span>
                              </div>
                              {sub.description && (
                                <p className="text-xs text-slate-500 truncate max-w-[340px] mt-0.5" title={sub.description}>
                                  {sub.description}
                                </p>
                              )}
                            </div>
                          </div>
                        </td>

                        {/* Collection & Date */}
                        <td className="py-3.5 px-3 align-middle whitespace-nowrap">
                          <div className="flex flex-col">
                            <span className="text-xs font-semibold text-slate-800">
                              {getSeriesLabel(sub.series)}
                            </span>
                            <span className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                              {new Date(sub.created_at).toLocaleDateString('en-GB')}
                            </span>
                          </div>
                        </td>

                        {/* Assigned Models (clean metadata, zero pill scatter) */}
                        <td className="py-3.5 px-3 align-middle">
                          {modelNames.length > 0 ? (
                            <div className="min-w-0">
                              <span className="text-xs font-semibold text-slate-800 tabular-nums">
                                {modelNames.length} {modelNames.length === 1 ? 'Model' : 'Models'}
                              </span>
                              <p className="text-xs text-slate-500 truncate max-w-[230px] mt-0.5" title={modelNames.join(', ')}>
                                {visibleModels}
                                {extraModelsCount > 0 ? ` +${extraModelsCount} more` : ''}
                              </p>
                            </div>
                          ) : (
                            <span className="text-xs text-slate-400">No models assigned</span>
                          )}
                        </td>

                        {/* Compact Round Quick-Launchers (R1–R5) */}
                        <td className="py-3.5 px-3 align-middle whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-1">
                            {(['1', '2', '3', '4', '5'] as const).map((r) => {
                              const activeRound = hasRoundData(sub, r);
                              return (
                                <button
                                  key={r}
                                  type="button"
                                  onClick={() => onEdit(sub.id, r)}
                                  title={
                                    r === '1'
                                      ? `Edit Round 1 for ${sub.style_number}`
                                      : activeRound
                                        ? `Edit Round ${r} (active data recorded)`
                                        : `Start Round ${r} for ${sub.style_number}`
                                  }
                                  className={`h-7 w-8 rounded-md text-[11px] font-semibold tabular-nums transition-colors border ${
                                    activeRound
                                      ? 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100'
                                      : 'bg-white text-slate-500 border-slate-200 hover:border-slate-300 hover:text-slate-800 hover:bg-slate-50'
                                  }`}
                                >
                                  R{r}
                                </button>
                              );
                            })}
                          </div>
                        </td>

                        {/* Primary Row Actions */}
                        <td className="py-3.5 pl-3 pr-5 align-middle text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-8 text-xs border-indigo-200 text-indigo-700 hover:bg-indigo-50 font-medium gap-1 px-2.5 whitespace-nowrap shrink-0"
                              title="Open all columns and options in Full Size view"
                              onClick={() => {
                                setFullSizeLinkRound('1');
                                setFullSizeSub(sub);
                              }}
                            >
                              <Maximize2 className="w-3.5 h-3.5" />
                              <span>Full Size</span>
                            </Button>

                            <Button
                              variant="outline"
                              size="sm"
                              className="h-8 text-xs border-emerald-200 text-emerald-700 hover:bg-emerald-50 gap-1 px-2.5 font-medium whitespace-nowrap shrink-0"
                              title="Sync this style to Google Sheet"
                              disabled={syncingId === sub.id}
                              onClick={() => handleSyncSingle(sub)}
                            >
                              <FileSpreadsheet className={`w-3.5 h-3.5 ${syncingId === sub.id ? 'animate-spin' : ''}`} />
                              <span>Sync</span>
                            </Button>

                            <Button
                              variant="default"
                              size="sm"
                              className="h-8 text-xs bg-slate-900 hover:bg-slate-800 text-white font-medium gap-1 px-2.5 whitespace-nowrap shrink-0"
                              title="Edit size, color, description, and sample photo without re-emailing models"
                              onClick={() => onEdit(sub.id, '1')}
                            >
                              <Pencil className="w-3 h-3" />
                              <span>Edit</span>
                            </Button>
                          </div>
                        </td>
                      </tr>

                      {/* EXPANDABLE DETAILS DRAWER WITH TOP + BOTTOM SYNCED HORIZONTAL SCROLLBARS */}
                      {isExpanded && (
                        <tr className="bg-slate-50/70">
                          <td colSpan={5} className="p-3 sm:p-4 max-w-0 w-full overflow-hidden border-b border-slate-200">
                            <div className="w-full min-w-0 max-w-full bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
                              {/* Drawer Header */}
                              <div className="px-4 py-3 bg-slate-50/90 border-b border-slate-200 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
                                <div className="flex items-center gap-3 min-w-0">
                                  {sub.sample_photo_url && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setPreviewPhotoModal({
                                          url: sub.sample_photo_url!,
                                          title: `Sample Garment: ${sub.style_number} (${sub.type_of_sample})`,
                                        })
                                      }
                                      className="relative group w-10 h-10 rounded-lg overflow-hidden border border-slate-200 bg-white shrink-0"
                                      title="View full-size sample photo"
                                    >
                                      <img
                                        src={extractPhotoUrl(sub.sample_photo_url)}
                                        alt="Attached garment sample"
                                        className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                                        referrerPolicy="no-referrer"
                                      />
                                      <span className="absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 flex items-center justify-center text-white transition-opacity">
                                        <ZoomIn className="w-3.5 h-3.5" />
                                      </span>
                                    </button>
                                  )}
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <h3 className="text-sm font-bold text-slate-900">
                                        Model Assignment Details
                                      </h3>
                                      <span className="font-mono text-xs font-bold text-indigo-700">
                                        {sub.style_number}
                                      </span>
                                      <span className="text-slate-300" aria-hidden="true">·</span>
                                      <span className="text-xs font-medium text-slate-600">
                                        {getSeriesLabel(sub.series)}
                                      </span>
                                      <span className="text-slate-300" aria-hidden="true">·</span>
                                      <span className="text-xs text-slate-500 tabular-nums">
                                        {sub.assignments?.length || 0} models
                                      </span>
                                    </div>
                                    <p className="text-xs text-slate-500 mt-0.5 truncate">
                                      {sub.type_of_sample}
                                      {sub.description ? ` · ${sub.description}` : ''}
                                    </p>
                                  </div>
                                </div>

                                <div className="flex flex-wrap items-center gap-2 shrink-0">
                                  {/* Feedback link round selector */}
                                  <div className="flex items-center gap-1.5 mr-1">
                                    <span className="text-[11px] font-medium text-slate-500 whitespace-nowrap">Link:</span>
                                    <div className="inline-flex items-center p-0.5 bg-white border border-slate-200 rounded-lg">
                                      {(['1', '2', '3', '4', '5'] as const).map((r) => (
                                        <button
                                          key={r}
                                          type="button"
                                          onClick={() => setInlineLinkRound(r)}
                                          className={`px-2 py-0.5 text-[11px] font-semibold rounded-md transition-colors ${
                                            inlineLinkRound === r
                                              ? 'bg-slate-900 text-white'
                                              : 'text-slate-500 hover:text-slate-900'
                                          }`}
                                        >
                                          R{r}
                                        </button>
                                      ))}
                                    </div>
                                  </div>

                                  {sub.sample_photo_url && (
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      className="h-8 text-xs border-slate-200 text-slate-700 hover:bg-slate-100 gap-1 whitespace-nowrap"
                                      onClick={() =>
                                        setPreviewPhotoModal({
                                          url: sub.sample_photo_url!,
                                          title: `Sample Garment: ${sub.style_number} (${sub.type_of_sample})`,
                                        })
                                      }
                                    >
                                      <ZoomIn className="w-3.5 h-3.5" />
                                      <span>Photo</span>
                                    </Button>
                                  )}

                                  <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-8 text-xs border-indigo-200 text-indigo-700 hover:bg-indigo-50 gap-1.5 font-medium whitespace-nowrap"
                                    onClick={() => {
                                      setFullSizeLinkRound(inlineLinkRound);
                                      setFullSizeSub(sub);
                                    }}
                                  >
                                    <Maximize2 className="w-3.5 h-3.5" />
                                    <span>Full Size View</span>
                                  </Button>

                                  <Button
                                    size="sm"
                                    variant="default"
                                    className="h-8 text-xs bg-indigo-600 hover:bg-indigo-700 text-white gap-1.5 font-medium whitespace-nowrap"
                                    onClick={() => onEdit(sub.id, '1')}
                                  >
                                    <Pencil className="w-3.5 h-3.5" />
                                    <span>Edit Form</span>
                                  </Button>
                                </div>
                              </div>

                              {/* Synced Top + Bottom Horizontal Scrollbar Table */}
                              <SyncedScrollContainer bodyClassName="max-h-[380px]">
                                {renderAssignmentMatrixTable(sub, inlineLinkRound, false)}
                              </SyncedScrollContainer>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Lightbox Dialog for Sample Garment Photo */}
      <Dialog open={!!previewPhotoModal} onOpenChange={(open) => !open && setPreviewPhotoModal(null)}>
        <DialogContent className="sm:max-w-3xl max-w-3xl w-[94vw] p-4 sm:p-6 bg-white rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold flex items-center gap-2 text-slate-900">
              <Camera className="w-4 h-4 text-indigo-600" />
              {previewPhotoModal?.title || 'Sample Garment Reference Photo'}
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Attached by designer during submission and synchronized across Google Sheets and Model feedback forms.
            </DialogDescription>
          </DialogHeader>
          <div className="mt-2 flex items-center justify-center bg-slate-950 rounded-xl overflow-hidden max-h-[70vh] p-2">
            {previewPhotoModal?.url && (
              <img
                src={extractPhotoUrl(previewPhotoModal.url)}
                alt="Full size sample photo"
                className="max-h-[65vh] w-auto max-w-full object-contain rounded-lg shadow-md"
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

      {/* Full Size Page View Dialog for Model Assignment Details Table */}
      <Dialog open={!!fullSizeSub} onOpenChange={(open) => !open && setFullSizeSub(null)}>
        <DialogContent
          showCloseButton={false}
          className="sm:max-w-[98vw] max-w-[98vw] w-[98vw] max-h-[95vh] h-[95vh] p-0 gap-0 bg-white rounded-2xl flex flex-col overflow-hidden border border-slate-200 shadow-2xl"
        >
          {fullSizeSub && (
            <>
              {/* Header with ALL History Options clearly visible */}
              <div className="py-3.5 px-5 bg-slate-50 border-b border-slate-200 flex flex-col xl:flex-row xl:items-center justify-between gap-3 shrink-0">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="text-base font-bold text-slate-900 tracking-tight">
                      Model Assignment Details
                    </h2>
                    <span className="text-xs font-mono font-bold text-indigo-700">
                      Style: {fullSizeSub.style_number}
                    </span>
                    <span className="text-slate-300" aria-hidden="true">·</span>
                    <span className="text-xs font-semibold text-slate-600">
                      {getSeriesLabel(fullSizeSub.series)}
                    </span>
                    <span className="text-slate-300" aria-hidden="true">·</span>
                    <span className="text-xs text-slate-500 tabular-nums">
                      Created {new Date(fullSizeSub.created_at).toLocaleDateString('en-GB')}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5 truncate">
                    Sample Type: <strong className="text-slate-800">{fullSizeSub.type_of_sample}</strong>
                    {fullSizeSub.description && <span> · {fullSizeSub.description}</span>}
                  </p>
                </div>

                {/* All Manage Action Options */}
                <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                  <Button
                    size="sm"
                    variant="default"
                    className="h-8 text-xs bg-indigo-600 hover:bg-indigo-700 text-white gap-1.5 font-medium px-3 whitespace-nowrap shrink-0"
                    onClick={() => {
                      const id = fullSizeSub.id;
                      setFullSizeSub(null);
                      onEdit(id, '1');
                    }}
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    <span>Edit Form (R1)</span>
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 text-xs border-emerald-300 text-emerald-700 hover:bg-emerald-50 gap-1.5 font-medium px-3 whitespace-nowrap shrink-0"
                    disabled={syncingId === fullSizeSub.id}
                    onClick={() => handleSyncSingle(fullSizeSub)}
                  >
                    <FileSpreadsheet className={`w-3.5 h-3.5 ${syncingId === fullSizeSub.id ? 'animate-spin' : ''}`} />
                    <span>{syncingId === fullSizeSub.id ? 'Syncing...' : 'Sync Sheet'}</span>
                  </Button>
                  {(['2', '3', '4', '5'] as const).map((r) => (
                    <Button
                      key={r}
                      size="sm"
                      variant="outline"
                      className={`h-8 text-xs px-2.5 font-medium whitespace-nowrap shrink-0 ${
                        hasRoundData(fullSizeSub, r)
                          ? 'border-indigo-300 bg-indigo-50/70 text-indigo-800 hover:bg-indigo-100'
                          : 'border-slate-300 text-slate-700 hover:bg-slate-100'
                      }`}
                      onClick={() => {
                        const id = fullSizeSub.id;
                        setFullSizeSub(null);
                        onEdit(id, r);
                      }}
                    >
                      Round {r}
                    </Button>
                  ))}
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 text-xs border-slate-300 text-slate-700 hover:bg-slate-100 px-3 font-medium whitespace-nowrap shrink-0"
                    onClick={() => setFullSizeSub(null)}
                  >
                    Close
                  </Button>
                </div>
              </div>

              {/* Secondary Utility Bar: Sample Photo Preview + Feedback Link Round Selector */}
              <div className="px-5 py-2.5 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-3">
                  {fullSizeSub.sample_photo_url ? (
                    <>
                      <img
                        src={extractPhotoUrl(fullSizeSub.sample_photo_url)}
                        alt="Garment sample"
                        className="w-10 h-10 rounded-lg object-cover border border-slate-200 cursor-pointer shrink-0"
                        referrerPolicy="no-referrer"
                        onClick={() =>
                          setPreviewPhotoModal({
                            url: fullSizeSub.sample_photo_url!,
                            title: `Sample Garment: ${fullSizeSub.style_number}`,
                          })
                        }
                      />
                      <div>
                        <span className="text-xs font-semibold text-slate-800 block">
                          Attached Sample Garment Photo
                        </span>
                        <span className="text-[11px] text-slate-500 tabular-nums">
                          {fullSizeSub.assignments?.length || 0} assigned models · Saved to Sheet Col BI
                        </span>
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs text-indigo-700 border-indigo-200 hover:bg-indigo-50 gap-1 whitespace-nowrap"
                        onClick={() =>
                          setPreviewPhotoModal({
                            url: fullSizeSub.sample_photo_url!,
                            title: `Sample Garment: ${fullSizeSub.style_number}`,
                          })
                        }
                      >
                        <ZoomIn className="w-3.5 h-3.5" /> View Full Photo
                      </Button>
                    </>
                  ) : (
                    <span className="text-xs text-slate-600 font-medium tabular-nums">
                      Total Assigned Models: <strong className="text-slate-900">{fullSizeSub.assignments?.length || 0}</strong>
                    </span>
                  )}
                </div>

                {/* Round selector for Copy / Open Feedback Link column */}
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-slate-600 whitespace-nowrap">
                    Feedback Link Round:
                  </span>
                  <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-lg border border-slate-200">
                    {(['1', '2', '3', '4', '5'] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setFullSizeLinkRound(r)}
                        className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                          fullSizeLinkRound === r
                            ? 'bg-white text-indigo-700 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        R{r}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Table Body in Full Size with Synced Top + Bottom Horizontal Scrollbars */}
              <SyncedScrollContainer
                wrapperClassName="flex-1 min-h-0"
                bodyClassName="flex-1 min-h-0"
              >
                {renderAssignmentMatrixTable(fullSizeSub, fullSizeLinkRound, true)}
              </SyncedScrollContainer>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Send Reminder Mail Dialog (R1–R5) */}
      <Dialog open={!!reminderTarget} onOpenChange={(open) => !open && !sendingReminder && setReminderTarget(null)}>
        <DialogContent className="sm:max-w-lg max-w-lg w-[94vw] p-5 bg-white rounded-2xl border border-slate-200">
          {reminderTarget && (
            <>
              <DialogHeader>
                <DialogTitle className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <BellRing className="w-4 h-4 text-amber-600" />
                  Send Reminder Mail
                </DialogTitle>
                <DialogDescription className="text-xs text-slate-500">
                  Sends a gentle reminder with the direct Round {reminderTarget.round} feedback link without altering Google Sheet records.
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-4 mt-1">
                {/* Recipient & Style Summary */}
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 text-xs space-y-1.5">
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
                    <span className="text-slate-500">Style &amp; Sample</span>
                    <span className="font-semibold text-slate-800">
                      <span className="font-mono text-indigo-700">{reminderTarget.sub.style_number}</span>
                      {' · '}
                      {reminderTarget.sub.type_of_sample}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-500">Size / Round {reminderTarget.round} Color</span>
                    <span className="font-medium text-slate-800 tabular-nums">
                      {reminderTarget.assignment.size || '-'}
                      {' · '}
                      {getRoundColor(reminderTarget.assignment, reminderTarget.round) !== '-'
                        ? getRoundColor(reminderTarget.assignment, reminderTarget.round)
                        : reminderTarget.assignment.color || '-'}
                    </span>
                  </div>
                </div>

                {/* Round Selector R1–R5 */}
                <div className="space-y-1.5">
                  <span className="text-xs font-semibold text-slate-700 block">Select Round (R1–R5)</span>
                  <div className="grid grid-cols-5 gap-1.5 p-1 bg-slate-100 rounded-lg border border-slate-200">
                    {(['1', '2', '3', '4', '5'] as const).map((r) => {
                      const active = reminderTarget.round === r;
                      return (
                        <button
                          key={r}
                          type="button"
                          onClick={() => {
                            setReminderTarget((prev) => (prev ? { ...prev, round: r } : null));
                            if (!reminderCustomized) {
                              setReminderMessage(getDefaultReminderQuote(reminderTarget.sub.style_number, r));
                            }
                          }}
                          className={`py-1.5 text-xs font-semibold rounded-md transition-colors ${
                            active
                              ? 'bg-amber-600 text-white shadow-2xs'
                              : 'text-slate-600 hover:bg-white hover:text-slate-900'
                          }`}
                        >
                          Round {r}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Editable Reminder Quote */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label htmlFor="reminder-quote-input" className="text-xs font-semibold text-slate-700">
                      Reminder Quote in Email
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
                        className="text-[11px] font-medium text-indigo-600 hover:underline"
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
                    className="w-full rounded-lg border border-amber-200 bg-amber-50/40 px-3 py-2 text-xs text-slate-800 leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/20 focus-visible:border-amber-500 resize-none"
                  />
                </div>

                {/* Actions */}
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
                    className="h-9 text-xs bg-amber-600 hover:bg-amber-700 text-white gap-1.5 px-4 font-semibold"
                  >
                    {sendingReminder ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Sending...</span>
                      </>
                    ) : (
                      <>
                        <Send className="w-3.5 h-3.5" />
                        <span>Send Round {reminderTarget.round} Reminder</span>
                      </>
                    )}
                  </Button>
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      <GoogleSheetsModal isOpen={sheetsModalOpen} onOpenChange={setSheetsModalOpen} />
    </div>
  );
}
