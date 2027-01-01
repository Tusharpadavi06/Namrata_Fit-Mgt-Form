import React, { useState, useEffect } from 'react';
import { supabase, supabaseUrl, supabaseAnonKey } from '../lib/supabase';
import { db, safeFirestoreWrite } from '../lib/firebase';
import { doc, updateDoc, getDoc, serverTimestamp } from 'firebase/firestore';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from './ui/card';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Textarea } from './ui/textarea';
import { Badge } from './ui/badge';
import { Loader2, CheckCircle2, Info, Calendar as CalendarIcon, MessageSquare, Camera, Image as ImageIcon, ZoomIn, Trash2, UploadCloud, X, Check } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from './ui/dialog';
import {
  saveToGoogleSheets,
  getPublicAppBaseUrl,
  formatToDDMMYYYY,
  getActiveWebhookUrl,
  getActiveSheetId,
  buildModelFeedbackLink,
} from '../services/googleSheetsService';
import { getSeriesFromStyleNumber } from '../lib/series-utils';
import { compressImage, uploadImageToStorage, extractPhotoUrl } from '../lib/image-utils';
import headerBannerImg from '../assets/images/soie_blush_header_models_1796724413168.jpg';

// Helper to convert DD/MM/YYYY to YYYY-MM-DD for native HTML date controls
const ddmmyyyyToYyyymmdd = (dateStr: string): string => {
  if (!dateStr) return '';
  const cleanStr = String(dateStr).trim().toLowerCase();
  if (cleanStr === '' || cleanStr === 'null' || cleanStr === 'undefined' || cleanStr.includes('nan')) return '';
  
  const parts = dateStr.split('/');
  if (parts.length === 3) {
    const day = parts[0].padStart(2, '0');
    const month = parts[1].padStart(2, '0');
    const year = parts[2];
    if (isNaN(Number(day)) || isNaN(Number(month)) || isNaN(Number(year))) {
      return '';
    }
    return `${year}-${month}-${day}`;
  }
  
  // Try parsing ISO or other standard date string
  const t = Date.parse(dateStr);
  if (!isNaN(t)) {
    const d = new Date(t);
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    return `${year}-${month}-${day}`;
  }
  return '';
};

// Helper to convert YYYY-MM-DD back to DD/MM/YYYY for storing in database and sheets
const yyyymmddToDdmmyyyy = (dateStr: string): string => {
  if (!dateStr) return '';
  const cleanStr = String(dateStr).trim().toLowerCase();
  if (cleanStr === '' || cleanStr === 'null' || cleanStr === 'undefined' || cleanStr.includes('nan')) return '';
  
  const parts = dateStr.split('-');
  if (parts.length === 3) {
    const year = parts[0];
    const month = parts[1];
    const day = parts[2];
    if (isNaN(Number(day)) || isNaN(Number(month)) || isNaN(Number(year))) {
      return '';
    }
    return `${day}/${month}/${year}`;
  }
  return '';
};

interface ModelResponseViewProps {
  submissionId: string;
  assignmentId: string;
  round: string;
}

export function ModelResponseView({ submissionId, assignmentId, round }: ModelResponseViewProps) {
  const [submissionData, setSubmissionData] = useState<any>(null);
  const [assignmentData, setAssignmentData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [mailing, setMailing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Helper for today's date formatted as YYYY-MM-DD for native date picker
  const getTodayYyyymmdd = () => {
    const today = new Date();
    const yyyy = today.getFullYear();
    const mm = String(today.getMonth() + 1).padStart(2, '0');
    const dd = String(today.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  };

  // Form states - Comment Date defaults to today's date automatically
  const [receivedDate, setReceivedDate] = useState('');
  const [commentsReceivedDate, setCommentsReceivedDate] = useState(getTodayYyyymmdd());
  const [givenForFitDate, setGivenForFitDate] = useState('');
  const [beforeWash, setBeforeWash] = useState('');
  const [afterWash, setAfterWash] = useState('');
  const [fabricTrims, setFabricTrims] = useState('');
  const [color, setColor] = useState('');

  // Photos states
  const [designerPhoto, setDesignerPhoto] = useState<string>('');
  const [fitPhotos, setFitPhotos] = useState<{ id: string; dataUrl: string; blob?: Blob; sizeKb: number; url?: string }[]>([]);
  const [isCompressingFit, setIsCompressingFit] = useState(false);
  const [photoZoomUrl, setPhotoZoomUrl] = useState<string | null>(null);
  const [photoZoomTitle, setPhotoZoomTitle] = useState<string>('');
  const [tabClosedAttempted, setTabClosedAttempted] = useState(false);
  const fitCameraInputRef = React.useRef<HTMLInputElement>(null);
  const fitGalleryInputRef = React.useRef<HTMLInputElement>(null);

  const handleCloseTab = () => {
    setTabClosedAttempted(true);
    try {
      window.open('', '_self', '');
      window.close();
    } catch (_) {}
    try {
      window.close();
    } catch (_) {}
    // If browser history has previous page, try navigating back after a moment
    setTimeout(() => {
      if (window.history.length > 1) {
        try { window.history.back(); } catch (_) {}
      }
    }, 400);
  };

  const handleFitPhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    setIsCompressingFit(true);
    const toastId = toast.loading("Processing & saving fit photo...");
    try {
      const newItems: { id: string; dataUrl: string; blob?: Blob; sizeKb: number; url?: string }[] = [];
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (file.type.startsWith('image/')) {
          const compressed = await compressImage(file, 1200, 0.82);
          const fileName = `fit_${assignmentId || 'fit'}_r${round}_${Date.now()}_${i}.jpg`;
          
          let uploadedUrl = '';
          try {
            const upl = await uploadImageToStorage(compressed.blob, fileName);
            if (upl) uploadedUrl = upl;
          } catch (e) {
            console.warn("Storage upload fallback:", e);
          }

          newItems.push({
            id: `fit-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
            dataUrl: compressed.dataUrl,
            blob: compressed.blob,
            sizeKb: compressed.sizeKb,
            url: uploadedUrl || compressed.dataUrl
          });
        }
      }
      setFitPhotos(prev => [...prev, ...newItems]);
      toast.success(`${newItems.length} photo(s) attached!`, { id: toastId });
    } catch (err: any) {
      console.error("Fit photo compression error:", err);
      toast.error("Failed to process photo: " + (err.message || "Unknown error"), { id: toastId });
    } finally {
      setIsCompressingFit(false);
      if (e.target) e.target.value = '';
    }
  };

  const handleRemoveFitPhoto = (id: string) => {
    setFitPhotos(prev => prev.filter(p => p.id !== id));
    toast.info("Fit photo removed");
  };

  useEffect(() => {
    const fetchData = async () => {
      if (!submissionId || !assignmentId) {
        setLoading(false);
        return;
      }
      
      try {
        const sId = (submissionId || "").trim();
        let aId = (assignmentId || "").trim();
        
        // Sanitize aId - handle prefixes from old links and potential malformed characters
        if (aId.startsWith('new-')) aId = aId.substring(4);
        
        // Remove double hyphens if present (legacy bug fix)
        aId = aId.replace(/--/g, '-');
        
        console.log("Fetching matching data for Style:", sId, "Assignment:", aId, "Round:", round);
        
        if (!sId || !aId) {
          setError("Malformed link. Submission or Assignment ID missing.");
          setLoading(false);
          return;
        }

        const urlParams = new URLSearchParams(window.location.search);
        const urlStyleNo = (urlParams.get('styleNo') || '').trim();
        const urlSampleType = (urlParams.get('sampleType') || '').trim();
        const urlModelName = (urlParams.get('modelName') || '').trim();
        const urlSize = (urlParams.get('size') || '').trim();
        const urlColor = (urlParams.get('color') || '').trim();
        const urlGivenDate = formatToDDMMYYYY(urlParams.get('givenDate') || '');
        const urlDesc = (urlParams.get('desc') || '').trim();

        let subData: any = null;
        let assData: any = null;

      // 1. Try Firestore FIRST (With 3-second timeout so offline errors don't hang)
      let firestoreFailed = false;
      try {
        console.log("Attempting Firestore fetch for:", sId, aId);
        const subRef = doc(db, 'submissions', sId);
        const assRef = doc(db, 'assignments', aId);
        
        const fetchWithTimeout = (promise: Promise<any>, ms: number = 3000) => 
          Promise.race([
            promise,
            new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), ms))
          ]);

        const [subDoc, assDoc] = await Promise.all([
          fetchWithTimeout(getDoc(subRef)).catch(e => { console.warn("Firestore Sub error:", e.message || e); firestoreFailed = true; return null; }),
          fetchWithTimeout(getDoc(assRef)).catch(e => { console.warn("Firestore Ass error:", e); firestoreFailed = true; return null; })
        ]);
        
        if (subDoc && subDoc.exists()) {
          const d = subDoc.data();
          subData = { id: subDoc.id, ...d };
          console.log("Firestore submission found");
        }
        
        if (assDoc && assDoc.exists()) {
          const d = assDoc.data();
          assData = { id: assDoc.id, ...d };
          console.log("Firestore assignment found");
        }
      } catch (fe: any) {
        console.warn("Firestore fetch issue (handled):", fe.message);
        firestoreFailed = true;
      }

        // 2. Try Supabase if Firestore missed something or failed
        if (!subData || !assData || firestoreFailed) {
          try {
            console.log("Checking Supabase for IDs:", sId, aId);
            if (!subData) {
              const { data: sList } = await supabase
                .from('submissions')
                .select('*')
                .eq('id', sId)
                .maybeSingle();
              
              if (sList) {
                subData = sList;
                console.log("Supabase submission found");
              }
            }

            if (!assData && aId) {
              // Priority 1: Fetch by Assignment ID
              console.log("Fetching assignment by ID:", aId);
              try {
                if (aId.length >= 20) {
                  const { data: aList } = await supabase
                    .from('assignments')
                    .select('*')
                    .eq('id', aId);

                  if (aList && aList.length > 0) {
                    assData = aList[0];
                    console.log("Supabase assignment found by exact ID");
                  }
                }
              } catch (e: any) {
                console.warn("Supabase assignment ID query failed:", e.message);
              }

              // Priority 2: Fallback - Fetch by submission_id if we have it
              if (!assData && sId) {
                 console.log("Fallback: searching for assignment by submission_id:", sId);
                 try {
                   const { data: fallbackList } = await supabase
                     .from('assignments')
                     .select('*')
                     .eq('submission_id', sId)
                     .limit(50);
                   
                   if (fallbackList && fallbackList.length > 0) {
                     const cleanAId = aId.toLowerCase();
                     assData = fallbackList.find(a => 
                        a.id === aId || 
                        (a.model_email && cleanAId.includes(a.model_email.toLowerCase().split('@')[0])) ||
                        (a.model_name && cleanAId.includes(a.model_name.toLowerCase().replace(/\s/g, '')))
                     );
                     
                     if (!assData && fallbackList.length === 1) {
                       assData = fallbackList[0];
                     }
                     
                     if (assData) console.log("Supabase assignment found via submission fallback match");
                   }
                 } catch (fe: any) {
                    console.warn("Supabase fallback exception:", fe.message);
                 }
              }
            }
          } catch (se: any) {
            console.warn("Supabase fetch exception (handled):", se.message);
          }
        }

        // 3. Check LocalStorage cache fallback if missing
        if (!subData || !assData) {
          try {
            const rawHist = localStorage.getItem('history_cache');
            if (rawHist) {
              const hist = JSON.parse(rawHist);
              if (Array.isArray(hist)) {
                for (const item of hist) {
                  if (item.id === sId || (item.assignments && item.assignments.some((a: any) => a.id === aId))) {
                    if (!subData) {
                      subData = {
                        id: item.id || sId,
                        style_number: item.style_number || item.styleNo || 'Style Sample',
                        type_of_sample: item.type_of_sample || item.sampleType || 'Fit Comment',
                        description: item.description || '',
                        series: item.series || ''
                      };
                    }
                    if (!assData && item.assignments) {
                      const matchedAss = item.assignments.find((a: any) => a.id === aId);
                      if (matchedAss) {
                        assData = matchedAss;
                      }
                    }
                  }
                }
              }
            }
          } catch (lErr) {
            console.warn("LocalStorage cache search exception:", lErr);
          }
        }

        // 3.4 Apps Script getRecord endpoint (v4.3+): returns exact DD/MM/YYYY display values + Drive formula photo URLs
        let sheetPhotoFromGetRecord = '';
        if (!subData || !assData || !subData?.sample_photo_url || !assData?.given_for_fit_date) {
          try {
            const webhookUrl = getActiveWebhookUrl();
            const activeSheetId = getActiveSheetId();
            if (webhookUrl) {
              const controller = new AbortController();
              const timer = setTimeout(() => controller.abort(), 3500);
              const qUrl = `${webhookUrl}?action=getRecord&assignmentId=${encodeURIComponent(aId)}&styleNo=${encodeURIComponent(urlStyleNo || subData?.style_number || '')}&modelName=${encodeURIComponent(urlModelName || assData?.model_name || '')}&sheetId=${encodeURIComponent(activeSheetId)}`;
              const recRes = await fetch(qUrl, { signal: controller.signal });
              clearTimeout(timer);
              if (recRes.ok) {
                const rec = await recRes.json().catch(() => null);
                if (rec && rec.success === true) {
                  const activeRoundObj = rec[`round${round}`] || null;
                  const resolvedRecDate = formatToDDMMYYYY(
                    activeRoundObj?.given_for_fit_date || rec.given_for_fit_date || rec.timestamp || ''
                  );
                  if (rec.sample_photo_url) {
                    sheetPhotoFromGetRecord = extractPhotoUrl(rec.sample_photo_url);
                  }
                  if (!subData) {
                    subData = {
                      id: sId,
                      style_number: rec.style_number || urlStyleNo || 'Style Sample',
                      type_of_sample: rec.type_of_sample || urlSampleType || 'Fit Comment',
                      description: rec.description || urlDesc || '',
                      series: rec.tab || '',
                      sample_photo_url: sheetPhotoFromGetRecord || undefined,
                    };
                  } else if (!subData.sample_photo_url && sheetPhotoFromGetRecord) {
                    subData.sample_photo_url = sheetPhotoFromGetRecord;
                  }
                  if (!assData) {
                    assData = {
                      id: aId,
                      submission_id: sId,
                      model_name: rec.model_name || urlModelName || 'Model',
                      model_email: '',
                      color: activeRoundObj?.color || rec.color || urlColor || '',
                      size: rec.size || urlSize || '',
                      given_for_fit_date: resolvedRecDate,
                      sample_photo_url: sheetPhotoFromGetRecord || undefined,
                      round1: rec.round1 || null,
                      round2: rec.round2 || null,
                      round3: rec.round3 || null,
                      round4: rec.round4 || null,
                      round5: rec.round5 || null,
                    };
                  } else {
                    if (!assData.given_for_fit_date && resolvedRecDate) {
                      assData.given_for_fit_date = resolvedRecDate;
                    }
                    if (!assData.color && (activeRoundObj?.color || rec.color)) {
                      assData.color = activeRoundObj?.color || rec.color;
                    }
                  }
                  if (sheetPhotoFromGetRecord) {
                    setDesignerPhoto(sheetPhotoFromGetRecord);
                  }
                }
              }
            }
          } catch (_) {}
        }

        // 3.5 Fallback: Query Google Sheets gviz if assignment/submission data is still missing
        if (!subData || !assData) {
          try {
            console.log("Checking Google Sheets as resilient fallback for assignment ID:", aId);
            const sheetId = getActiveSheetId();
            const tabs = ['Active Wear', 'Active wear', 'Lounge Wear', 'LW', 'Sleep Wear', 'SW', 'General'];
            const roundStartColMap: Record<string, number> = { '1': 6, '2': 14, '3': 22, '4': 30, '5': 38 };
            const rStartIdx = roundStartColMap[String(round)] ?? 6;
            const getCellStr = (cell: any): string => {
              if (!cell) return '';
              if (cell.f !== undefined && cell.f !== null && String(cell.f).trim() !== '') return String(cell.f).trim();
              if (cell.v !== undefined && cell.v !== null) return String(cell.v).trim();
              return '';
            };

            for (const tab of tabs) {
              if (subData && assData) break;
              try {
                const res = await fetch(`https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:json&sheet=${encodeURIComponent(tab)}`);
                const text = await res.text();
                if (!text.includes('google.visualization.Query.setResponse')) continue;
                const json = JSON.parse(text.substring(47).slice(0, -2));
                const rows = json.table?.rows || [];
                for (const r of rows) {
                  const rawCells = r.c || [];
                  const cells = rawCells.map((cell: any) => getCellStr(cell));
                  const rowIdMatch = cells[49] === aId || cells.includes(aId);
                  const rowStyleMatch = urlStyleNo && cells[3] && cells[3].trim().toLowerCase() === urlStyleNo.toLowerCase() && (!urlModelName || (cells[1] || '').trim().toLowerCase() === urlModelName.toLowerCase());
                  if (rowIdMatch || rowStyleMatch) {
                    const activeColor = cells[rStartIdx] || cells[6] || urlColor || '';
                    const activeGivenDate = formatToDDMMYYYY(
                      cells[rStartIdx + 1] || cells[7] || cells[0] || urlGivenDate || ''
                    );
                    let sheetSamplePhoto = '';
                    for (const cIdx of [60, 62, 64, 66, 68]) {
                      const extracted = extractPhotoUrl(rawCells[cIdx]?.v) || extractPhotoUrl(rawCells[cIdx]?.f);
                      if (extracted) {
                        sheetSamplePhoto = extracted;
                        if (extracted.includes('lh3.googleusercontent.com')) break;
                      }
                    }

                    if (!assData) {
                      assData = {
                        id: aId,
                        submission_id: sId,
                        model_name: cells[1] || urlModelName || 'Model',
                        model_email: '',
                        color: activeColor,
                        size: cells[5] || urlSize || '',
                        given_for_fit_date: activeGivenDate,
                        sample_photo_url: sheetSamplePhoto,
                      };
                    }
                    if (!subData) {
                      subData = {
                        id: sId,
                        style_number: cells[3] || urlStyleNo || 'Style Sample',
                        type_of_sample: cells[2] || urlSampleType || 'Fit Comment',
                        description: cells[4] || urlDesc || '',
                        series: tab,
                        sample_photo_url: sheetSamplePhoto,
                      };
                    }
                    if (sheetSamplePhoto && !designerPhoto) {
                      setDesignerPhoto(sheetSamplePhoto);
                    }
                    break;
                  }
                }
              } catch (_) {}
            }
          } catch (sheetErr) {
            console.warn("Google Sheets fallback search failed:", sheetErr);
          }
        }

        // 4. Guaranteed Resilient Fallback - Use URL query metadata FIRST so links NEVER show UUID stubs or blank dates!
        if (!subData && sId) {
          subData = {
            id: sId,
            style_number: urlStyleNo || 'Style ' + (sId.length > 8 ? sId.slice(0, 8) : sId),
            type_of_sample: urlSampleType || 'Fit Comment',
            description: urlDesc || '',
          };
        } else if (subData) {
          if ((!subData.style_number || subData.style_number === 'Style Sample') && urlStyleNo) subData.style_number = urlStyleNo;
          if ((!subData.type_of_sample || subData.type_of_sample === 'Fit Comment') && urlSampleType) subData.type_of_sample = urlSampleType;
          if (!subData.description && urlDesc) subData.description = urlDesc;
        }

        if (!assData && aId) {
          assData = {
            id: aId,
            submission_id: sId,
            model_name: urlModelName || 'Model Feedback',
            model_email: '',
            color: urlColor || '',
            size: urlSize || '',
            given_for_fit_date: urlGivenDate || formatToDDMMYYYY(new Date()),
          };
        } else if (assData) {
          if ((!assData.model_name || assData.model_name === 'Model') && urlModelName) assData.model_name = urlModelName;
          if (!assData.size && urlSize) assData.size = urlSize;
          if (!assData.color && urlColor) assData.color = urlColor;
          if (!assData.given_for_fit_date && urlGivenDate) assData.given_for_fit_date = urlGivenDate;
        }
        
        // Helper to detect ephemeral or dead cloud-run dev server URLs
        const isEphemeralUrl = (u: string) => {
          if (!u) return true;
          return u.includes('ais-dev-') || u.includes('localhost') || u.includes('/uploads/samples_');
        };

        // Ensure keys are accessible via both snake_case and camelCase
        let resolvedDesignerPhoto = '';
        if (subData) {
          subData.style_number = subData.style_number || subData.styleNo || subData.styleNumber || 'Style Sample';
          subData.type_of_sample = subData.type_of_sample || subData.sampleType || subData.typeOfSample || 'Fit Comment';
          resolvedDesignerPhoto = extractPhotoUrl(subData.sample_photo_url) ||
                                  extractPhotoUrl(subData.sample_photo) ||
                                  extractPhotoUrl(subData.attachments);
          setSubmissionData(subData);
        }
        
        if ((!resolvedDesignerPhoto || isEphemeralUrl(resolvedDesignerPhoto)) && assData) {
          const assPhoto = extractPhotoUrl(assData.sample_photo_url) ||
                           extractPhotoUrl(assData.sample_photo) ||
                           extractPhotoUrl(assData.attachments);
          if (assPhoto) resolvedDesignerPhoto = assPhoto;
        }

        // Check local history cache for freshly edited photo
        if (!resolvedDesignerPhoto || isEphemeralUrl(resolvedDesignerPhoto)) {
          try {
            const rawCache = localStorage.getItem('history_cache');
            if (rawCache) {
              const cacheList = JSON.parse(rawCache);
              const found = cacheList.find((c: any) => c.id === sId || (subData?.style_number && c.style_number?.trim().toLowerCase() === subData.style_number.trim().toLowerCase()));
              if (found && found.sample_photo_url) {
                const cachedPhoto = extractPhotoUrl(found.sample_photo_url);
                if (cachedPhoto && !isEphemeralUrl(cachedPhoto)) {
                  resolvedDesignerPhoto = cachedPhoto;
                }
              }
            }
          } catch (_) {}
        }

        // Check Google Sheets for matching Assignment ID or Style Number
        // CRITICAL: Google Sheets holds the live synced state!
        // If the model opened an OLD email link (which may contain an old or dead URL in ?samplePhoto=),
        // Google Sheets (Col BI, BK, BM, BO, BQ) will provide the newly updated Google Drive photo!
        if (!resolvedDesignerPhoto || isEphemeralUrl(resolvedDesignerPhoto) || !resolvedDesignerPhoto.includes('lh3.googleusercontent.com')) {
          try {
            const sheetId = import.meta.env.VITE_GOOGLE_SHEET_ID || '1ItCgnXRothgSUuZA4QdgLu8ElJYRg8ePpQXksvv0P_4';
            const tabs = ['Active wear', 'Active Wear', 'LW', 'Lounge Wear', 'SW', 'Sleep Wear', 'General'];
            for (const tab of tabs) {
              try {
                const res = await fetch(`https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:json&sheet=${encodeURIComponent(tab)}`);
                const text = await res.text();
                const json = JSON.parse(text.substring(47).slice(0, -2));
                const rows = json.table?.rows || [];
                for (const r of rows) {
                  const getCellVal = (c: any) => (c && (c.v !== null && c.v !== undefined ? String(c.v) : String(c.f || ''))) || '';
                  const cells = (r.c || []).map((cell: any) => getCellVal(cell));
                  const matchAId = cells[49] === aId || cells.includes(aId);
                  const matchStyle = subData?.style_number && cells[3] && cells[3].trim().toLowerCase() === subData.style_number.trim().toLowerCase();
                  
                  if (matchAId || matchStyle) {
                    let sheetPhoto = '';
                    // Check all possible sample photo columns: BI (60), BK (62), BM (64), BO (66), BQ (68), AY (50), BH (59)
                    const sampleCols = [60, 62, 64, 66, 68, 50, 59];
                    for (const cIdx of sampleCols) {
                      if (r.c && r.c[cIdx]) {
                        const cellObj = r.c[cIdx];
                        const extracted = extractPhotoUrl(cellObj.v) || extractPhotoUrl(cellObj.f);
                        if (extracted) {
                          sheetPhoto = extracted;
                          // If it's a permanent Google Drive image, prioritize it immediately
                          if (extracted.includes('lh3.googleusercontent.com')) break;
                        }
                      }
                    }

                    if (sheetPhoto) {
                      resolvedDesignerPhoto = sheetPhoto;
                      break;
                    }
                  }
                }
                if (resolvedDesignerPhoto && resolvedDesignerPhoto.includes('lh3.googleusercontent.com')) break;
              } catch (_) {}
            }
          } catch (_) {}
        }

        // Only fallback to URL query param if no valid permanent photo was found
        if (!resolvedDesignerPhoto || isEphemeralUrl(resolvedDesignerPhoto)) {
          const urlPhoto = new URLSearchParams(window.location.search).get('samplePhoto');
          if (urlPhoto) {
            const extractedUrl = extractPhotoUrl(decodeURIComponent(urlPhoto));
            if (extractedUrl) {
              resolvedDesignerPhoto = extractedUrl;
            }
          }
        }

        // Check other submissions with matching style_number in Supabase as final fallback
        if ((!resolvedDesignerPhoto || isEphemeralUrl(resolvedDesignerPhoto)) && subData?.style_number) {
          try {
            const { data: styleMatches } = await supabase
              .from('submissions')
              .select('sample_photo_url, attachments')
              .eq('style_number', subData.style_number.trim())
              .not('sample_photo_url', 'is', null)
              .limit(1);
            if (styleMatches && styleMatches.length > 0) {
              const matchPhoto = extractPhotoUrl(styleMatches[0].sample_photo_url) || extractPhotoUrl(styleMatches[0].attachments);
              if (matchPhoto && !isEphemeralUrl(matchPhoto)) {
                resolvedDesignerPhoto = matchPhoto;
              }
            }
          } catch (_) {}
        }

        if (resolvedDesignerPhoto) {
          console.log("[ModelResponseView] Successfully resolved designer reference photo");
          setDesignerPhoto(resolvedDesignerPhoto);
        }
        
        if (assData) {
          assData.model_name = assData.model_name || assData.modelName || 'Model';
          assData.model_email = assData.model_email || assData.modelEmail || '';
          assData.given_for_fit_date = assData.given_for_fit_date || assData.givenForFitDate || '';
          setAssignmentData(assData);
        }

      } catch (error) {
        console.error("Critical fetch error:", error);
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, [submissionId, assignmentId, round]);

  // Refactored Prefill Logic (Triggers when assignmentData is loaded)
  useEffect(() => {
    if (!assignmentData) return;

    console.log("Analyzing assignment data for pre-fills:", assignmentData.id);
    
    // 1. Color handled separately per round if round > 1
    if (assignmentData.color && !color) {
      setColor(assignmentData.color);
    }
    
    // Support per-round color pre-fill if available
    const currentRoundKeys = [`round${round}`, `round_${round}`];
    for (const key of currentRoundKeys) {
      if (assignmentData[key]?.color && !color) {
        setColor(assignmentData[key].color);
      }
    }
    
    // 2. Given for Fit Date (determine correct date per round)
    let resolvedFitDate = '';
    
    // Priority 1: Current specific round's given_for_fit_date
    for (const key of currentRoundKeys) {
      if (assignmentData[key]?.given_for_fit_date) {
        resolvedFitDate = assignmentData[key].given_for_fit_date;
        break;
      }
    }
    
    // Priority 2: Root level given_for_fit_date (which matches active round date from admin form)
    if (!resolvedFitDate && assignmentData.given_for_fit_date) {
      resolvedFitDate = assignmentData.given_for_fit_date;
    }
    
    // Priority 3: Fallback helper - previous round's given_for_fit_date
    const roundNumVal = parseInt(round) || 1;
    if (!resolvedFitDate && roundNumVal > 1) {
      const prevRoundNum = roundNumVal - 1;
      const prevData = assignmentData[`round${prevRoundNum}`] || assignmentData[`round_${prevRoundNum}`];
      if (prevData?.given_for_fit_date) {
        resolvedFitDate = prevData.given_for_fit_date;
      }
    }
    
    // Priority 4: Final fallback - Round 1 given date
    if (!resolvedFitDate) {
      resolvedFitDate = assignmentData.round1?.given_for_fit_date || assignmentData.round_1?.given_for_fit_date || '';
    }
    
    if (resolvedFitDate) {
      setGivenForFitDate(formatToDDMMYYYY(resolvedFitDate) || resolvedFitDate);
    } else {
      const urlGiven = formatToDDMMYYYY(new URLSearchParams(window.location.search).get('givenDate') || '');
      const fallbackDate = formatToDDMMYYYY(
        assignmentData.given_for_fit_date ||
          assignmentData.givenForFitDate ||
          urlGiven ||
          submissionData?.created_at ||
          (submissionData?.updatedAt?.seconds ? new Date(submissionData.updatedAt.seconds * 1000) : '')
      );
      setGivenForFitDate(fallbackDate);
    }

    // 3. Current active round saved data pre-fill (if already submitted/saved previously in this round)
    let loadedReceivedDate = '';
    let loadedCommentsDate = '';
    
    for (const key of currentRoundKeys) {
      if (assignmentData[key]) {
        const roundData = assignmentData[key];
        if (roundData.received_date || roundData.receivedDate || roundData.fit_date) {
          loadedReceivedDate = roundData.received_date || roundData.receivedDate || roundData.fit_date || '';
        }
        if (roundData.comments_received_date || roundData.commentsReceivedDate) {
          loadedCommentsDate = roundData.comments_received_date || roundData.commentsReceivedDate || '';
        }
        if (roundData.before_wash || roundData.beforeWash) {
          setBeforeWash(roundData.before_wash || roundData.beforeWash);
        }
        if (roundData.after_wash || roundData.afterWash) {
          setAfterWash(roundData.after_wash || roundData.afterWash);
        }
        if (roundData.fabric_trims || roundData.fabricTrims) {
          setFabricTrims(roundData.fabric_trims || roundData.fabricTrims);
        }
        if (roundData.fit_photos && Array.isArray(roundData.fit_photos) && roundData.fit_photos.length > 0) {
          setFitPhotos(roundData.fit_photos.map((p: any, idx: number) => ({
            id: `saved-${idx}-${Date.now()}`,
            dataUrl: p.url || p.dataUrl || p,
            url: p.url || p.dataUrl || p,
            sizeKb: p.sizeKb || 0
          })));
        } else if (roundData.fit_photo_url) {
          setFitPhotos([{
            id: `saved-0-${Date.now()}`,
            dataUrl: roundData.fit_photo_url,
            url: roundData.fit_photo_url,
            sizeKb: 0
          }]);
        }
      }
    }
    
    setReceivedDate(ddmmyyyyToYyyymmdd(loadedReceivedDate));
    // Defaults to today's date automatically if no saved comments date, and user can change it
    const convertedCommentsDate = loadedCommentsDate ? ddmmyyyyToYyyymmdd(loadedCommentsDate) : '';
    setCommentsReceivedDate(convertedCommentsDate || getTodayYyyymmdd());
  }, [assignmentData, round]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    
    setSubmitting(true);
    const sId = (submissionId || '').trim();
    const aId = (assignmentId || '').trim();

    console.log("Submitting response for round:", round, "sId:", sId, "aId:", aId);

    try {
      if (!assignmentData || !submissionData) {
        throw new Error("Form data not loaded properly. Please refresh and try again.");
      }

      // Show success state early
      setCompleted(true);
      toast.success('Submission Successful!');

      // Process and upload fit photos if any
      const uploadedFitPhotos: any[] = [];
      for (let i = 0; i < fitPhotos.length; i++) {
        const photo = fitPhotos[i];
        let photoUrl = photo.dataUrl;
        if (photo.blob) {
          try {
            const filePath = `feedback/fit_${aId}_r${round}_${i}_${Date.now()}.jpg`;
            const upl = await uploadImageToStorage(photo.blob, filePath);
            if (upl) photoUrl = upl;
          } catch (e) {
            console.warn("Storage upload note, using optimized dataUrl:", e);
          }
        }
        const isPerm = photoUrl && (photoUrl.includes('googleusercontent.com') || photoUrl.includes('drive.google.com') || photoUrl.includes('supabase'));
        uploadedFitPhotos.push({
          url: isPerm ? photoUrl : (photo.dataUrl || photoUrl),
          dataUrl: photo.dataUrl || photoUrl,
          sizeKb: photo.sizeKb
        });
      }

      const primaryFitPhotoUrl = uploadedFitPhotos[0]?.url || "";
      const primaryFitPhotoBase64 = fitPhotos[0]?.dataUrl || (primaryFitPhotoUrl.startsWith('data:image') ? primaryFitPhotoUrl : "");

      // Firebase Save
      safeFirestoreWrite(async () => {
        const fbRoundKey = `round_${round}`;
        await updateDoc(doc(db, 'assignments', aId), {
          [fbRoundKey]: {
            given_for_fit_date: givenForFitDate,
            received_date: yyyymmddToDdmmyyyy(receivedDate),
            comments_received_date: yyyymmddToDdmmyyyy(commentsReceivedDate),
            before_wash: beforeWash,
            after_wash: afterWash,
            fabric_trims: fabricTrims,
            color: color || assignmentData.color || assignmentData.modelColor,
            fit_photos: uploadedFitPhotos,
            fit_photo_url: primaryFitPhotoUrl,
            submitted_at: serverTimestamp()
          },
          last_updated: serverTimestamp()
        });
      });

      // 1b. Supabase Update (Sync round data to Supabase)
      try {
        if (assignmentId) {
          const supabaseRoundKey = `round${round}`; // round1, round2, round3
          const roundData = {
            fit_date: yyyymmddToDdmmyyyy(receivedDate),
            given_for_fit_date: givenForFitDate,
            comments_received_date: yyyymmddToDdmmyyyy(commentsReceivedDate),
            before_wash: beforeWash,
            after_wash: afterWash,
            fabric_trims: fabricTrims,
            color: color || assignmentData.color || assignmentData.modelColor,
            fit_photos: uploadedFitPhotos,
            fit_photo_url: primaryFitPhotoUrl,
            submitted_at: new Date().toISOString()
          };
          
          console.log(`Updating Supabase Assignment ${assignmentId} for Round ${round}...`);
          
          const { error: updErr } = await supabase
            .from('assignments')
            .update({ 
              [supabaseRoundKey]: roundData,
              fit_photo_url: primaryFitPhotoUrl || null,
              attachments: uploadedFitPhotos.map(p => p.url || p.dataUrl),
              [`round${round}_attachments`]: uploadedFitPhotos.map(p => p.url || p.dataUrl)
            })
            .eq('id', assignmentId);
          
          if (updErr) {
            console.error("Supabase Assignment Update Error:", updErr);
          } else {
            console.log("Supabase Assignment Update successful");
          }
        }
      } catch (suErr) {
        console.warn("Supabase round update exception:", suErr);
      }

      // 2. Google Sheets Save
      const userEmail = assignmentData.model_email || assignmentData.modelEmail || 'model@example.com'; 
      const userName = assignmentData.model_name || assignmentData.modelName || userEmail;
      const sheetId = import.meta.env.VITE_GOOGLE_SHEET_ID;
      
      const appBaseUrl = getPublicAppBaseUrl();
      const modelFeedbackBaseUrl = appBaseUrl;
      console.log("ModelView: Final base URL for links:", modelFeedbackBaseUrl);
      
      // Links for the Google Sheet
      const resR1Link = `${modelFeedbackBaseUrl}/?submissionId=${submissionId}&assignmentId=${aId}&round=1`;
      const resR2Link = `${modelFeedbackBaseUrl}/?submissionId=${submissionId}&assignmentId=${aId}&round=2`;
      const resR3Link = `${modelFeedbackBaseUrl}/?submissionId=${submissionId}&assignmentId=${aId}&round=3`;
      const resR4Link = `${modelFeedbackBaseUrl}/?submissionId=${submissionId}&assignmentId=${aId}&round=4`;
      const resR5Link = `${modelFeedbackBaseUrl}/?submissionId=${submissionId}&assignmentId=${aId}&round=5`;
      
      const adminEditR1Link = `${appBaseUrl}/?mode=edit&submissionId=${submissionId}&assignmentId=${aId}&round=1`;
      const adminEditR2Link = `${appBaseUrl}/?mode=edit&submissionId=${submissionId}&assignmentId=${aId}&round=2`;
      const adminEditR3Link = `${appBaseUrl}/?mode=edit&submissionId=${submissionId}&assignmentId=${aId}&round=3`;
      const adminEditR4Link = `${appBaseUrl}/?mode=edit&submissionId=${submissionId}&assignmentId=${aId}&round=4`;
      const adminEditR5Link = `${appBaseUrl}/?mode=edit&submissionId=${submissionId}&assignmentId=${aId}&round=5`;

      const series = submissionData.series || getSeriesFromStyleNumber(submissionData.style_number || submissionData.styleNo || "");
      const safeDesignerPhoto = (designerPhoto && !designerPhoto.includes('ais-dev-') && !designerPhoto.includes('/uploads/')) ? designerPhoto : "";

      const sheetPayload = {
        assignmentId: assignmentId,
        submissionId: submissionId,
        sheetId: sheetId,
        tabName: series || "General",
        senderEmail: userEmail,
        timestamp: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
        round: String(round),
        color: color || assignmentData.color || "",
        givenForFitDate: givenForFitDate,
        receivedDate: yyyymmddToDdmmyyyy(receivedDate),
        received_date: yyyymmddToDdmmyyyy(receivedDate),
        commentsDate: yyyymmddToDdmmyyyy(commentsReceivedDate),
        commentsReceivedDate: yyyymmddToDdmmyyyy(commentsReceivedDate),
        comments_received_date: yyyymmddToDdmmyyyy(commentsReceivedDate),
        beforeWash: beforeWash,
        before_wash: beforeWash,
        afterWash: afterWash,
        after_wash: afterWash,
        fabricComments: fabricTrims,
        fabricTrims: fabricTrims,
        fabric_trims: fabricTrims,
        // Removed explicit link from N, V, AD as per user request
        
        // Round 1 (G-M)
        "G": round === "1" ? (color || assignmentData.color || "") : (assignmentData.round1?.color || assignmentData.round_1?.color || ""),
        "H": round === "1" ? (givenForFitDate || "") : (assignmentData.round1?.given_for_fit_date || assignmentData.round_1?.given_for_fit_date || ""),
        "I": round === "1" ? (yyyymmddToDdmmyyyy(receivedDate) || "") : (assignmentData.round1?.received_date || assignmentData.round_1?.received_date || ""),
        "J": round === "1" ? (yyyymmddToDdmmyyyy(commentsReceivedDate) || "") : (assignmentData.round1?.comments_received_date || assignmentData.round_1?.comments_received_date || ""),
        "K": round === "1" ? (beforeWash || "") : (assignmentData.round1?.before_wash || assignmentData.round_1?.before_wash || ""),
        "L": round === "1" ? (afterWash || "") : (assignmentData.round1?.after_wash || assignmentData.round_1?.after_wash || ""),
        "M": round === "1" ? (fabricTrims || "") : (assignmentData.round1?.fabric_trims || assignmentData.round_1?.fabric_trims || ""),
        
        // Round 2 (O-U)
        "O": round === "2" ? (color || assignmentData.color || "") : (assignmentData.round2?.color || assignmentData.round_2?.color || ""),
        "P": round === "2" ? (givenForFitDate || "") : (assignmentData.round2?.given_for_fit_date || assignmentData.round_2?.given_for_fit_date || ""),
        "Q": round === "2" ? (yyyymmddToDdmmyyyy(receivedDate) || "") : (assignmentData.round2?.received_date || assignmentData.round_2?.received_date || ""),
        "R": round === "2" ? (yyyymmddToDdmmyyyy(commentsReceivedDate) || "") : (assignmentData.round2?.comments_received_date || assignmentData.round_2?.comments_received_date || ""),
        "S": round === "2" ? (beforeWash || "") : (assignmentData.round2?.before_wash || assignmentData.round_2?.before_wash || ""),
        "T": round === "2" ? (afterWash || "") : (assignmentData.round2?.after_wash || assignmentData.round_2?.after_wash || ""),
        "U": round === "2" ? (fabricTrims || "") : (assignmentData.round2?.fabric_trims || assignmentData.round_2?.fabric_trims || ""),

        // Round 3 (W-AC)
        "W": round === "3" ? (color || assignmentData.color || "") : (assignmentData.round3?.color || assignmentData.round_3?.color || ""),
        "X": round === "3" ? (givenForFitDate || "") : (assignmentData.round3?.given_for_fit_date || assignmentData.round_3?.given_for_fit_date || ""),
        "Y": round === "3" ? (yyyymmddToDdmmyyyy(receivedDate) || "") : (assignmentData.round3?.received_date || assignmentData.round_3?.received_date || ""),
        "Z": round === "3" ? (yyyymmddToDdmmyyyy(commentsReceivedDate) || "") : (assignmentData.round3?.comments_received_date || assignmentData.round_3?.comments_received_date || ""),
        "AA": round === "3" ? (beforeWash || "") : (assignmentData.round3?.before_wash || assignmentData.round_3?.before_wash || ""),
        "AB": round === "3" ? (afterWash || "") : (assignmentData.round3?.after_wash || assignmentData.round_3?.after_wash || ""),
        "AC": round === "3" ? (fabricTrims || "") : (assignmentData.round3?.fabric_trims || assignmentData.round_3?.fabric_trims || ""),

        // Round 4 (AE-AK)
        "AE": round === "4" ? (color || assignmentData.color || "") : (assignmentData.round4?.color || (assignmentData.round_4?.color || "")),
        "AF": round === "4" ? (givenForFitDate || "") : (assignmentData.round4?.given_for_fit_date || (assignmentData.round_4?.given_for_fit_date || "")),
        "AG": round === "4" ? (yyyymmddToDdmmyyyy(receivedDate) || "") : (assignmentData.round4?.received_date || (assignmentData.round_4?.received_date || "")),
        "AH": round === "4" ? (yyyymmddToDdmmyyyy(commentsReceivedDate) || "") : (assignmentData.round4?.comments_received_date || (assignmentData.round_4?.comments_received_date || "")),
        "AI": round === "4" ? (beforeWash || "") : (assignmentData.round4?.before_wash || (assignmentData.round_4?.before_wash || "")),
        "AJ": round === "4" ? (afterWash || "") : (assignmentData.round4?.after_wash || (assignmentData.round_4?.after_wash || "")),
        "AK": round === "4" ? (fabricTrims || "") : (assignmentData.round4?.fabric_trims || (assignmentData.round_4?.fabric_trims || "")),

        // Round 5 (AM-AS)
        "AM": round === "5" ? (color || assignmentData.color || "") : (assignmentData.round5?.color || (assignmentData.round_5?.color || "")),
        "AN": round === "5" ? (givenForFitDate || "") : (assignmentData.round5?.given_for_fit_date || (assignmentData.round_5?.given_for_fit_date || "")),
        "AO": round === "5" ? (yyyymmddToDdmmyyyy(receivedDate) || "") : (assignmentData.round5?.received_date || (assignmentData.round_5?.received_date || "")),
        "AP": round === "5" ? (yyyymmddToDdmmyyyy(commentsReceivedDate) || "") : (assignmentData.round5?.comments_received_date || (assignmentData.round_5?.comments_received_date || "")),
        "AQ": round === "5" ? (beforeWash || "") : (assignmentData.round5?.before_wash || (assignmentData.round_5?.before_wash || "")),
        "AR": round === "5" ? (afterWash || "") : (assignmentData.round5?.after_wash || (assignmentData.round_5?.after_wash || "")),
        "AS": round === "5" ? (fabricTrims || "") : (assignmentData.round5?.fabric_trims || (assignmentData.round_5?.fabric_trims || "")),
        
        "Style No": submissionData.style_number || submissionData.styleNo || "",
        "Style Number": submissionData.style_number || submissionData.styleNo || "",
        "Style N": submissionData.style_number || submissionData.styleNo || "",
        styleNo: submissionData.style_number || submissionData.styleNo || "",
        style_number: submissionData.style_number || submissionData.styleNo || "",
        "Type of Sample": submissionData.type_of_sample || submissionData.sampleType || "",
        "Sample Type": submissionData.type_of_sample || submissionData.sampleType || "",
        sampleType: submissionData.type_of_sample || submissionData.sampleType || "",
        typeOfSample: submissionData.type_of_sample || submissionData.sampleType || "",
        "Model Name": assignmentData.model_name || assignmentData.modelName || "",
        modelName: assignmentData.model_name || assignmentData.modelName || "",
        "Model Email": assignmentData.model_email || assignmentData.modelEmail || "",
        modelEmail: assignmentData.model_email || assignmentData.modelEmail || "",
        "Size": assignmentData.size || "",
        "Color": color || assignmentData.color || "",
        "Round": String(round),
        "Date Sent": (givenForFitDate || assignmentData?.given_for_fit_date || assignmentData?.givenForFitDate) || (submissionData?.created_at ? new Date(submissionData.created_at).toLocaleDateString('en-GB') : new Date().toLocaleDateString('en-GB')),
        "Instructions": submissionData.description || "",
        "Round 2 Edit Link": adminEditR2Link,
        "Round 3 Edit Link": adminEditR3Link,
        "Round 4 Edit Link": adminEditR4Link,
        "Round 5 Edit Link": adminEditR5Link,
        samplePhoto: safeDesignerPhoto || submissionData.sample_photo_url || "",
        samplePhotoUrl: safeDesignerPhoto || submissionData.sample_photo_url || "",
        sample_photo_url: safeDesignerPhoto || submissionData.sample_photo_url || "",
        samplePhotoBase64: (safeDesignerPhoto && safeDesignerPhoto.startsWith('data:image')) ? safeDesignerPhoto : "",
        fitPhoto: primaryFitPhotoUrl,
        fitPhotoUrl: primaryFitPhotoUrl,
        fit_photo_url: primaryFitPhotoUrl,
        fitPhotos: uploadedFitPhotos.map(p => p.url),
        allImages: uploadedFitPhotos.map(p => p.dataUrl || p.url),
        attachments: uploadedFitPhotos.map(p => p.dataUrl || p.url),
        fitPhotoBase64: primaryFitPhotoBase64,
        // Designer Sample Photo: ONLY Column BI (Col 61: 1st R. Product Image in user's sheet) for Round 1
        ...(round === "1" ? { "BI": safeDesignerPhoto || submissionData.sample_photo_url || "" } : {}),
        ...(round === "2" ? { "BK": safeDesignerPhoto || submissionData.sample_photo_url || "" } : {}),
        ...(round === "3" ? { "BM": safeDesignerPhoto || submissionData.sample_photo_url || "" } : {}),
        ...(round === "4" ? { "BO": safeDesignerPhoto || submissionData.sample_photo_url || "" } : {}),
        ...(round === "5" ? { "BQ": safeDesignerPhoto || submissionData.sample_photo_url || "" } : {}),
        // Model Fit Photos per Round: ONLY for this specific active round (NEVER overwrite reminder columns AZ-BD)
        ...(round === "1" ? { "BJ": primaryFitPhotoUrl } : {}),
        ...(round === "2" ? { "BL": primaryFitPhotoUrl } : {}),
        ...(round === "3" ? { "BN": primaryFitPhotoUrl } : {}),
        ...(round === "4" ? { "BP": primaryFitPhotoUrl } : {}),
        ...(round === "5" ? { "BR": primaryFitPhotoUrl } : {}),
        "AX": aId
      };
      
      const sheetResult = await saveToGoogleSheets(sheetPayload);
      if (!sheetResult.success) {
         console.warn("Google Sheets update note:", sheetResult.error);
         toast.info("Feedback recorded successfully! Google Sheet sync will be finalized by admin.");
      } else {
         console.log("Feedback successfully synced to Google Sheets");
      }

      // AUTOMATIC EMAIL TRIGGER REMOVED per user request
      // Admin will send next round link manually from the fit history / admin panel
      /*
      if (parseInt(round) < 5) {
        console.log("Next round notification is now manual via Fit History.");
      }
      */

    } catch (error: any) {
      console.error("Submission error:", error);
      toast.error(error.message || 'Failed to submit response');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendNextRoundLink = async () => {
    if (mailing) return;
    setMailing(true);
    
    try {
      const nextRound = parseInt(round) + 1;
      
      const nextRoundLink = buildModelFeedbackLink(
        submissionId,
        assignmentId,
        String(nextRound),
        designerPhoto || submissionData.sample_photo_url,
        {
          styleNo: submissionData.style_number || submissionData.styleNo,
          sampleType: submissionData.type_of_sample || submissionData.sampleType,
          modelName: assignmentData.model_name || assignmentData.modelName,
          size: assignmentData.size,
          color: color || assignmentData.color,
          givenDate: givenForFitDate,
          desc: submissionData.description,
        }
      );
      
      const mailPayload = {
        type: 'SEND_MAIL',
        modelEmail: assignmentData.model_email || assignmentData.modelEmail,
        modelName: assignmentData.model_name || assignmentData.modelName,
        email: assignmentData.model_email || assignmentData.modelEmail,
        recipientEmail: assignmentData.model_email || assignmentData.modelEmail,
        recipient_email: assignmentData.model_email || assignmentData.modelEmail,
        recipient: assignmentData.model_email || assignmentData.modelEmail,
        model_email:  assignmentData.model_email || assignmentData.modelEmail,
        senderEmail: submissionData.submitted_by || 'Admin',
        senderName: "Fit System Notification",
        styleNo: submissionData.style_number || submissionData.styleNo,
        round: String(round),
        date: receivedDate,
        beforeWash: beforeWash,
        afterWash: afterWash,
        responseUrl: nextRound < 6 ? nextRoundLink : "",
        link: nextRound < 6 ? nextRoundLink : "", // Adding both link and responseUrl
        tabName: submissionData.series || "General"
      };

      toast.promise(saveToGoogleSheets(mailPayload), {
        loading: 'Sending link to your email...',
        success: 'Email sent successfully!',
        error: 'Failed to send email. You can still use the link columns in the sheet.'
      });
      
    } catch (error) {
      console.error("Mail error:", error);
    } finally {
      setMailing(false);
    }
  };

  if (!supabaseUrl || !supabaseAnonKey) {
    return (
      <div className="max-w-2xl mx-auto p-4">
        <Card className="border-destructive/50 bg-destructive/5">
          <CardHeader>
            <CardTitle className="text-destructive flex items-center gap-2">
              <Info className="w-5 h-5" />
              Configuration Missing
            </CardTitle>
            <CardDescription>
              Supabase credentials are not set. The administrator needs to configure the application.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  const dateSentFormatted =
    formatToDDMMYYYY(
      givenForFitDate ||
        assignmentData?.given_for_fit_date ||
        assignmentData?.givenForFitDate ||
        new URLSearchParams(window.location.search).get('givenDate') ||
        submissionData?.created_at ||
        (submissionData?.updatedAt?.seconds ? new Date(submissionData.updatedAt.seconds * 1000) : '')
    ) || '-';

  if (loading) {
    return (
      <div className="flex justify-center p-12">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="max-w-lg mx-auto p-8 text-center bg-white rounded-xl shadow-sm border mt-10 space-y-4">
        <div className="h-16 w-16 bg-destructive/10 rounded-full flex items-center justify-center mx-auto">
          <Info className="h-8 w-8 text-destructive" />
        </div>
        <h2 className="text-xl font-bold text-slate-900">Oops!</h2>
        <p className="text-slate-500">{error}</p>
        <Button variant="outline" onClick={() => window.location.reload()}>Retry</Button>
      </div>
    );
  }

  if (!submissionData || !assignmentData) {
    return (
      <div className="max-w-lg mx-auto p-8 text-center bg-white rounded-xl shadow-sm border mt-10">
        <p className="text-slate-500">Invalid link or assignment not found.</p>
      </div>
    );
  }

  if (completed) {
    return (
      <div className="max-w-lg mx-auto p-12 text-center bg-white rounded-xl shadow-lg border mt-10 space-y-6 animate-in zoom-in-95 duration-300">
        <div className="h-20 w-20 bg-green-100 rounded-full flex items-center justify-center mx-auto">
          <CheckCircle2 className="h-10 w-10 text-green-600" />
        </div>
        <div className="space-y-2">
          <h2 className="text-2xl font-bold text-slate-900">Submission Successful!</h2>
          <p className="text-slate-500 font-medium">Thank you! Your feedback for Round {round} has been saved.</p>
          <p className="text-sm text-slate-400">The tracking sheet has been updated automatically.</p>
        </div>
        <div className="pt-4 border-t border-slate-100 italic text-xs text-slate-400">
          You can safely close this tab now.
        </div>
        
        {parseInt(round) < 5 && (
          <Button 
            onClick={handleSendNextRoundLink}
            disabled={mailing}
            className="w-full h-12 bg-indigo-600 hover:bg-indigo-700 text-white shadow-md shadow-indigo-100"
          >
            {mailing ? (
              <Loader2 className="w-5 h-5 animate-spin mr-2" />
            ) : (
              <MessageSquare className="w-5 h-5 mr-2" />
            )}
            Email me Round {parseInt(round) + 1} Link
          </Button>
        )}

        {tabClosedAttempted ? (
          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-center space-y-2 animate-in fade-in duration-300">
            <div className="w-8 h-8 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-5 h-5" />
            </div>
            <p className="text-sm font-semibold text-slate-800">You can safely close this tab now</p>
            <p className="text-xs text-slate-500 max-w-sm mx-auto">
              Your feedback & photos are safely saved. If your browser restricts automatic tab closing, please tap the <strong>✕</strong> or swipe this tab away.
            </p>
          </div>
        ) : (
          <Button 
            variant="outline" 
            onClick={handleCloseTab} 
            className="w-full h-12 font-medium border-slate-300 hover:bg-slate-50 text-slate-700 shadow-xs"
          >
            Close Tab
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto p-4 md:p-8 space-y-6">
      {/* Header Image and Box */}
      <Card className="border-0 shadow-sm bg-white overflow-hidden">
        <div className="relative overflow-hidden border-b border-[#e29399]/60 bg-[#efa4a9] flex flex-col sm:flex-row items-stretch justify-between min-h-[160px] sm:min-h-[196px]">
          <div className="flex-1 flex items-end justify-center sm:justify-start pl-2 sm:pl-3 pt-2 overflow-hidden">
            <img 
              src={headerBannerImg} 
              alt="Active Wear, Lounge Wear, and Sleep Wear Models" 
              className="h-36 sm:h-44 md:h-48 w-auto max-w-full object-contain object-bottom block [mask-image:linear-gradient(to_right,black_94%,transparent_100%)]"
              loading="eager"
              referrerPolicy="no-referrer"
            />
          </div>
          <div className="shrink-0 flex flex-row sm:flex-col items-center sm:items-end justify-between px-4 sm:px-6 py-3.5 sm:py-5 gap-3 sm:min-w-[200px]">
            <img
              src="/assets/aistudio/Soie_Logo_b0c116bc.png"
              alt="SOIE Logo"
              className="h-8 sm:h-10 md:h-11 w-auto object-contain select-none"
              loading="eager"
            />
            <div className="text-right sm:mt-auto sm:pb-1">
              <span className="text-base sm:text-lg md:text-xl font-bold tracking-tight text-[#3b3437] leading-tight whitespace-nowrap block">
                Fit Comments Form
              </span>
            </div>
          </div>
        </div>
        <CardHeader className="bg-slate-50/50 border-b">
          <div className="flex justify-between items-center">
            <div>
              <CardTitle className="text-2xl font-normal">Bio Model Feedback</CardTitle>
              <CardDescription>Details for style {submissionData.style_number}</CardDescription>
            </div>
            <Badge variant="outline" className="bg-white border-primary/20 text-primary px-3 py-1">
              Round {round}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="pt-6 space-y-6">
          <div className="grid grid-cols-2 md:grid-cols-3 gap-y-6 gap-x-4">
            <div className="space-y-1">
              <span className="text-[10px] uppercase text-slate-400 font-bold tracking-wider">Model Name</span>
              <p className="font-medium text-sm text-slate-900">{assignmentData.model_name}</p>
            </div>
            <div className="space-y-1">
              <span className="text-[10px] uppercase text-slate-400 font-bold tracking-wider">Type of Sample</span>
              <p className="font-medium text-sm text-slate-900">{submissionData.type_of_sample}</p>
            </div>
            <div className="space-y-1">
              <span className="text-[10px] uppercase text-slate-400 font-bold tracking-wider">Style No</span>
              <p className="font-medium text-sm text-primary font-mono">{submissionData.style_number}</p>
            </div>
            <div className="space-y-1">
              <span className="text-[10px] uppercase text-slate-400 font-bold tracking-wider">Size</span>
              <p className="font-medium text-sm text-slate-900">{assignmentData.size}</p>
            </div>
            <div className="space-y-1">
              <span className="text-[10px] uppercase text-slate-400 font-bold tracking-wider">Color</span>
              <p className="font-medium text-sm text-slate-900">{assignmentData.color}</p>
            </div>
            <div className="space-y-1">
              <span className="text-[10px] uppercase text-slate-400 font-bold tracking-wider">Sample Given for Fit Date</span>
              <p className="font-medium text-sm text-slate-900">{givenForFitDate || '-'}</p>
            </div>
            <div className="space-y-1">
              <span className="text-[10px] uppercase text-slate-400 font-bold tracking-wider">Date Sent</span>
              <p className="font-medium text-sm text-slate-900">{dateSentFormatted}</p>
            </div>
          </div>
          {submissionData.description && (
            <div className="pt-4 border-t space-y-1">
              <span className="text-[10px] uppercase text-slate-400 font-bold tracking-wider">Instructions / Description</span>
              <p className="text-sm text-slate-600 italic">"{submissionData.description}"</p>
            </div>
          )}

          {/* Designer Sample Reference Photo Section */}
          <div className="pt-4 border-t space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs uppercase text-indigo-700 font-bold tracking-wider flex items-center gap-1.5">
                <Camera className="w-4 h-4 text-indigo-600" /> Sample Garment Photo (From Designer)
              </span>
              {designerPhoto && (
                <span className="text-[11px] text-indigo-600 font-semibold flex items-center gap-1 cursor-pointer" onClick={() => {
                  setPhotoZoomUrl(designerPhoto);
                  setPhotoZoomTitle(`Designer Reference Sample: ${submissionData.style_number} (${submissionData.type_of_sample})`);
                }}>
                  <ZoomIn className="w-3.5 h-3.5" /> Tap to zoom
                </span>
              )}
            </div>
            {designerPhoto ? (
              <div 
                onClick={() => {
                  setPhotoZoomUrl(designerPhoto);
                  setPhotoZoomTitle(`Designer Reference Sample: ${submissionData.style_number} (${submissionData.type_of_sample})`);
                }}
                className="relative group rounded-xl overflow-hidden border-2 border-indigo-100 bg-white cursor-pointer max-h-80 flex items-center justify-center shadow-xs hover:shadow-md hover:border-indigo-300 transition-all p-3"
              >
                <img 
                  src={designerPhoto} 
                  alt={`Sample Garment ${submissionData.style_number}`} 
                  className="max-h-72 w-auto object-contain rounded-lg transition-transform duration-300 group-hover:scale-[1.02]"
                  referrerPolicy="no-referrer"
                  onError={(e) => {
                    const img = e.currentTarget;
                    if (img.src.startsWith('http://')) {
                      img.src = img.src.replace(/^http:\/\//i, 'https://');
                    }
                  }}
                />
                <div className="absolute inset-0 bg-black/20 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity rounded-xl">
                  <span className="bg-white text-slate-800 text-xs font-bold px-3.5 py-2 rounded-full shadow-lg flex items-center gap-1.5 border border-slate-100">
                    <ZoomIn className="w-4 h-4 text-indigo-600" /> Click to Zoom Full Image
                  </span>
                </div>
              </div>
            ) : (
              <div className="p-4 rounded-xl border border-dashed border-slate-200 bg-slate-50 text-center">
                <p className="text-xs text-slate-400 italic">(No reference photo attached by designer for this style)</p>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Response Form */}
      <form onSubmit={handleSubmit} className="space-y-6">
        <Card className="shadow-lg border-2 border-primary/5">
          <CardHeader className="border-b bg-white">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-lg">Response Form (Round {round})</CardTitle>
                <CardDescription>Fill in your fitting feedback and attach fit photos below</CardDescription>
              </div>
              <Badge variant="outline" className="bg-indigo-50 border-indigo-200 text-indigo-700 text-xs font-semibold px-2.5 py-1 flex items-center gap-1.5">
                <Camera className="w-3.5 h-3.5" /> Attachments Enabled
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="pt-6 space-y-6">
            <div className="grid md:grid-cols-2 gap-6">
              <div className="space-y-2 md:col-span-2">
                <Label className="flex items-center gap-2 text-slate-700 font-bold">
                  <CalendarIcon className="w-4 h-4 text-primary" />
                  Sample Given for Fit Date (Read-only) *
                </Label>
                <Input 
                  value={givenForFitDate}
                  readOnly
                  placeholder="DD/MM/YYYY"
                  className="border-primary/20 bg-slate-50 text-slate-500 cursor-not-allowed font-medium shadow-none focus-visible:ring-0"
                  required
                />
              </div>
              {parseInt(round) > 1 && (
                <div className="space-y-2 md:col-span-2">
                  <Label className="flex items-center gap-2 text-slate-700 font-bold">
                    <Info className="w-4 h-4 text-primary" />
                    Updated Color for Round {round} *
                  </Label>
                  <Input 
                    value={color}
                    onChange={(e) => setColor(e.target.value)}
                    placeholder="Enter new color name..."
                    className="border-primary/20 focus:border-primary"
                    required
                  />
                </div>
              )}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Label className="flex items-center gap-2 text-slate-700 font-bold">
                    <CalendarIcon className="w-4 h-4 text-primary" />
                    Sample Received Date *
                  </Label>
                  {receivedDate && (
                    <span className="text-[11px] font-mono font-semibold text-slate-700 bg-slate-100 border border-slate-200 px-2 py-0.5 rounded">
                      {yyyymmddToDdmmyyyy(receivedDate)}
                    </span>
                  )}
                </div>
                <Input 
                  type="date"
                  value={receivedDate}
                  onChange={(e) => setReceivedDate(e.target.value)}
                  className="border-primary/20 focus:border-primary font-medium"
                  required
                />
                <p className="text-[11px] text-slate-400">Format: DD/MM/YYYY{receivedDate ? ` (${yyyymmddToDdmmyyyy(receivedDate)})` : ''}</p>
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Label className="flex items-center gap-2 text-slate-700 font-bold">
                    <MessageSquare className="w-4 h-4 text-primary" />
                    Comment Date *
                  </Label>
                  <span className="text-[11px] font-mono font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200 px-2 py-0.5 rounded">
                    {commentsReceivedDate ? yyyymmddToDdmmyyyy(commentsReceivedDate) : 'DD/MM/YYYY'}
                  </span>
                </div>
                <Input 
                  type="date"
                  value={commentsReceivedDate}
                  onChange={(e) => setCommentsReceivedDate(e.target.value)}
                  className="border-primary/20 focus:border-primary font-medium bg-white"
                  required
                />
                <p className="text-[11px] text-slate-400">Format: DD/MM/YYYY · Auto-set to today.</p>
              </div>
            </div>

            <div className="space-y-2">
              <Label className="text-slate-700 font-bold">Fit comments before wash *</Label>
              <Textarea 
                placeholder="Enter comments..." 
                value={beforeWash}
                onChange={(e) => setBeforeWash(e.target.value)}
                className="min-h-[100px] resize-none"
                required
              />
            </div>

            <div className="space-y-2">
              <Label className="text-slate-700 font-bold">Fit comments after wash *</Label>
              <Textarea 
                placeholder="Enter comments..." 
                value={afterWash}
                onChange={(e) => setAfterWash(e.target.value)}
                className="min-h-[100px] resize-none"
                required
              />
            </div>

            <div className="space-y-2">
              <Label className="text-slate-700 font-bold">Comments on fabric / trims *</Label>
              <Textarea 
                placeholder="Enter comments..." 
                value={fabricTrims}
                onChange={(e) => setFabricTrims(e.target.value)}
                className="min-h-[100px] resize-none"
                required
              />
            </div>

            {/* Model Fit Photos & Attachment Section */}
            <div className="pt-6 border-t-2 border-slate-100 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <Label className="text-base font-bold text-slate-800 flex items-center gap-2">
                    <Camera className="w-5 h-5 text-indigo-600" />
                    Attachment / Fit Photo Option (Round {round})
                  </Label>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Attach photos of how the garment fits (Front, Back, Side, or any specific issue areas).
                  </p>
                </div>
                <Badge variant="outline" className="bg-indigo-50 border-indigo-200 text-indigo-700 text-xs font-semibold px-2.5 py-1">
                  Attachment Option
                </Badge>
              </div>

              {/* Native file inputs for Mobile Camera and Gallery (sr-only ensures native OS activation without display:none bugs) */}
              <input
                id="model-fit-camera-input"
                type="file"
                ref={fitCameraInputRef}
                accept="image/*"
                capture="environment"
                className="sr-only"
                style={{ position: 'absolute', width: '1px', height: '1px', opacity: 0, pointerEvents: 'none' }}
                onChange={handleFitPhotoSelect}
              />
              <input
                id="model-fit-gallery-input"
                type="file"
                ref={fitGalleryInputRef}
                accept="image/*"
                multiple
                className="sr-only"
                style={{ position: 'absolute', width: '1px', height: '1px', opacity: 0, pointerEvents: 'none' }}
                onChange={handleFitPhotoSelect}
              />

              {/* Upload Dropzone / Button Trigger */}
              <div 
                className="border-2 border-dashed border-indigo-200 bg-indigo-50/20 rounded-xl p-5 text-center transition-all"
              >
                <div className="mx-auto w-10 h-10 rounded-full bg-indigo-100 text-indigo-600 flex items-center justify-center mb-2">
                  <UploadCloud className="w-5 h-5" />
                </div>
                <h4 className="text-sm font-semibold text-slate-800">
                  {isCompressingFit ? "Optimizing & Attaching Photo..." : "Add Fit Photo or Attachment"}
                </h4>
                <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
                  Take a live photo from your phone camera or select from your gallery / files.
                </p>

                <div className="flex flex-wrap items-center justify-center gap-3 mt-4">
                  <label
                    htmlFor="model-fit-camera-input"
                    className="inline-flex items-center justify-center h-10 px-4 text-xs font-semibold gap-2 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm cursor-pointer active:scale-95 transition-transform select-none"
                    onClick={() => {
                      try { fitCameraInputRef.current?.click(); } catch (_) {}
                    }}
                  >
                    <Camera className="w-4 h-4" />
                    Take Photo (Camera)
                  </label>
                  <label
                    htmlFor="model-fit-gallery-input"
                    className="inline-flex items-center justify-center h-10 px-4 text-xs font-semibold gap-2 rounded-md bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 shadow-xs cursor-pointer active:scale-95 transition-transform select-none"
                    onClick={() => {
                      try { fitGalleryInputRef.current?.click(); } catch (_) {}
                    }}
                  >
                    <ImageIcon className="w-4 h-4 text-slate-600" />
                    Upload from Gallery / Files
                  </label>
                </div>

                {isCompressingFit && (
                  <div className="flex items-center justify-center gap-2 text-xs text-indigo-600 font-semibold animate-pulse mt-3">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Optimizing photo for fast upload...
                  </div>
                )}
              </div>

              {/* Photos Grid when attached */}
              {fitPhotos.length > 0 && (
                <div className="space-y-2 pt-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-700">
                      Attached Photos ({fitPhotos.length})
                    </span>
                    <span className="text-[11px] text-slate-400">
                      Tap photo to zoom preview
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {fitPhotos.map((photo, idx) => (
                      <div 
                        key={photo.id} 
                        className="relative group rounded-xl overflow-hidden border border-slate-200 bg-white h-36 flex items-center justify-center shadow-sm hover:shadow-md transition-all"
                      >
                        <img 
                          src={photo.dataUrl} 
                          alt={`Fit photo ${idx + 1}`} 
                          className="h-full w-full object-cover"
                        />
                        <Badge className="absolute top-2 left-2 bg-black/70 text-white border-0 text-[10px] px-2 py-0.5 pointer-events-none">
                          Attachment {idx + 1}
                        </Badge>
                        <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
                          <Button
                            type="button"
                            variant="secondary"
                            size="icon"
                            className="h-8 w-8 rounded-full bg-white/95 hover:bg-white text-slate-800"
                            onClick={() => {
                              setPhotoZoomUrl(photo.dataUrl);
                              setPhotoZoomTitle(`Fit Photo Attachment ${idx + 1}`);
                            }}
                          >
                            <ZoomIn className="w-4 h-4" />
                          </Button>
                          <Button
                            type="button"
                            variant="destructive"
                            size="icon"
                            className="h-8 w-8 rounded-full shadow-sm"
                            onClick={() => handleRemoveFitPhoto(photo.id)}
                          >
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        <Button 
          type="submit" 
          className="w-full h-12 text-lg font-medium shadow-md shadow-primary/20 hover:shadow-lg transition-all"
          disabled={submitting}
        >
          {submitting ? (
            <div className="flex items-center gap-2">
              <Loader2 className="w-5 h-5 animate-spin" />
              Submitting Feedback...
            </div>
          ) : (
            "Complete Response"
          )}
        </Button>
      </form>

      {/* Lightbox / Zoom Dialog for Photos */}
      <Dialog open={!!photoZoomUrl} onOpenChange={(open) => !open && setPhotoZoomUrl(null)}>
        <DialogContent className="max-w-3xl p-4 sm:p-6 bg-white rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-semibold flex items-center gap-2">
              <Camera className="w-5 h-5 text-indigo-600" />
              {photoZoomTitle || "Photo Zoom Preview"}
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Style: {submissionData.style_number} • Round {round}
            </DialogDescription>
          </DialogHeader>
          <div className="mt-2 flex items-center justify-center bg-slate-900 rounded-xl overflow-hidden max-h-[70vh] p-2">
            {photoZoomUrl && (
              <img 
                src={photoZoomUrl} 
                alt={photoZoomTitle || "Garment Photo"} 
                className="max-h-[65vh] w-auto max-w-full object-contain rounded-lg"
              />
            )}
          </div>
          <div className="flex justify-between items-center pt-2">
            <span className="text-xs text-slate-400">High-Resolution View</span>
            <Button size="sm" variant="outline" onClick={() => setPhotoZoomUrl(null)}>
              Close
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
