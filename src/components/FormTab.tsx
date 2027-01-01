import React, { useState, useEffect } from 'react';
import { supabase, supabaseUrl, supabaseAnonKey } from '../lib/supabase';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from './ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Label } from './ui/label';
import { Plus, Trash2, Send, Loader2, Info, RefreshCw, User, Copy, ExternalLink, ShieldAlert, Globe, HelpCircle, Camera, Image as ImageIcon, UploadCloud, ZoomIn, X, Check, Pencil } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from './ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from './ui/dialog';
import { getSeriesFromStyleNumber } from '../lib/series-utils';
import { v4 as uuidv4 } from 'uuid';
import { isValidUuid } from '../lib/models-service';
import { saveToGoogleSheets, getPublicAppBaseUrl, buildModelFeedbackLink, formatToDDMMYYYY } from '../services/googleSheetsService';
import { compressImage, uploadImageToStorage, extractPhotoUrl } from '../lib/image-utils';
import { db, auth, safeFirestoreWrite, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, onAuthStateChanged, signOut } from '../lib/firebase';
import { doc, setDoc, getDoc, getDocs, collection, query, where, serverTimestamp } from 'firebase/firestore';

interface ModelListItem {
  id: string;
  name: string;
  email: string;
}

interface AssignmentRow {
  id: string;
  modelId: string;
  modelName: string;
  modelEmail: string;
  color: string;
  size: string;
  givenForFitDate: string;
  round1Data?: any;
  round2Data?: any;
  round3Data?: any;
  round4Data?: any;
  round5Data?: any;
}

interface FormTabProps {
  key?: string;
  modelPool: ModelListItem[];
  loadingModels: boolean;
  refreshModels: () => Promise<void>;
}

export function FormTab({ modelPool, loadingModels, refreshModels }: FormTabProps) {
  const [typeOfSample, setTypeOfSample] = useState('');
  const [styleNo, setStyleNo] = useState('');
  const [description, setDescription] = useState('');
  const [assignments, setAssignments] = useState<AssignmentRow[]>([]);
  const [sharedColor, setSharedColor] = useState('');
  const [sharedSize, setSharedSize] = useState('');
  const [sharedFitDate, setSharedFitDate] = useState(new Date().toLocaleDateString('en-GB'));
  const [samplePhotoUrl, setSamplePhotoUrl] = useState<string>('');
  const [samplePhotoBlob, setSamplePhotoBlob] = useState<Blob | null>(null);
  const [samplePhotoSizeKb, setSamplePhotoSizeKb] = useState<number>(0);
  const [isCompressingSample, setIsCompressingSample] = useState(false);
  const [previewPhotoModalOpen, setPreviewPhotoModalOpen] = useState(false);
  const cameraInputRef = React.useRef<HTMLInputElement>(null);
  const galleryInputRef = React.useRef<HTMLInputElement>(null);
  const [submitting, setSubmitting] = useState(false);
  const [loadingData, setLoadingData] = useState(false);
  const [lastSubmission, setLastSubmission] = useState<any>(null);
  const [editMode, setEditMode] = useState(false);
  const [currentRound, setCurrentRound] = useState('1');
  const [existingSubmissionId, setExistingSubmissionId] = useState<string | null>(null);
  const [user, setUser] = useState<any>(() => {
    try {
      const saved = localStorage.getItem('app_guest_user');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });
  const [deletedAssignmentIds, setDeletedAssignmentIds] = useState<string[]>([]);
  const [originalAssignmentIds, setOriginalAssignmentIds] = useState<string[]>([]);
  const [originalModelEmails, setOriginalModelEmails] = useState<string[]>([]);
  const [originalRoundInitiatedIds, setOriginalRoundInitiatedIds] = useState<string[]>([]);
  const [forceEmailAllInEditMode, setForceEmailAllInEditMode] = useState(false);
  const [showConfirmClear, setShowConfirmClear] = useState(false);

  const hasRoundData = (roundObj: any) => {
    if (!roundObj || typeof roundObj !== 'object') return false;
    return Boolean(
      roundObj.email_sent ||
      roundObj.color ||
      roundObj.given_for_fit_date ||
      roundObj.received_date ||
      roundObj.fit_date ||
      roundObj.comments_received_date ||
      roundObj.before_wash ||
      roundObj.after_wash ||
      roundObj.fabric_trims ||
      roundObj.feedback
    );
  };

  const isNewAssignmentInEditMode = (a: { id?: string; modelEmail?: string }) => {
    if (!editMode) return true;
    const idMatch = Boolean(a.id && originalAssignmentIds.includes(a.id));
    const cleanEmail = (a.modelEmail || '').trim().toLowerCase();
    const emailMatch = Boolean(cleanEmail && originalModelEmails.includes(cleanEmail));
    return !idMatch && !emailMatch;
  };

  const shouldSendEmailForAssignment = (a: { id?: string; modelEmail?: string }) => {
    if (!editMode) return true;
    if (forceEmailAllInEditMode) return true;
    if (isNewAssignmentInEditMode(a)) return true;
    // Existing model who has NOT yet received/started the current round (e.g. moving AT-35 from R1 -> R2)
    if (!a.id || !originalRoundInitiatedIds.includes(a.id)) return true;
    return false;
  };
  const [domainNoticeOpen, setDomainNoticeOpen] = useState(false);
  const [guestEmailInput, setGuestEmailInput] = useState('tushpadavi1@gmail.com');
  const [guestNameInput, setGuestNameInput] = useState('Admin');

  const handleQuickSignIn = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!guestEmailInput.trim()) {
      toast.error("Please enter a valid email address");
      return;
    }
    const guestUser = {
      email: guestEmailInput.trim(),
      displayName: guestNameInput.trim() || guestEmailInput.trim().split('@')[0],
      provider: 'local'
    };
    setUser(guestUser);
    localStorage.setItem('app_guest_user', JSON.stringify(guestUser));
    toast.success(`Signed in as ${guestUser.displayName}`);
    setDomainNoticeOpen(false);
  };

  const getDeterministicId = (subId: string, email: string) => {
    if (!subId || !email) return uuidv4();
    
    // Create a 32-char hex string from subId and email
    const seed = `${subId}_${email.toLowerCase().trim()}`;
    
    // Simple deterministic hash function
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0, ch; i < seed.length; i++) {
        ch = seed.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    
    const hex1 = (h1 >>> 0).toString(16).padStart(8, '0');
    const hex2 = (h2 >>> 0).toString(16).padStart(8, '0');
    const hex3 = ((h1 ^ 0x6E616E6F) >>> 0).toString(16).padStart(8, '0');
    const hex4 = ((h2 ^ 0x62756C6C) >>> 0).toString(16).padStart(8, '0');
    
    const fullHex = (hex1 + hex2 + hex3 + hex4).substring(0, 32);
    
    // Format as UUID: 8-4-4-4-12
    return `${fullHex.slice(0, 8)}-${fullHex.slice(8, 12)}-${fullHex.slice(12, 16)}-${fullHex.slice(16, 20)}-${fullHex.slice(20, 32)}`;
  };

  const handleImageFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      toast.error("Please select an image file (JPG, PNG, WEBP)");
      return;
    }

    setIsCompressingSample(true);
    const toastId = toast.loading("Processing and optimizing sample photo...");
    try {
      const compressed = await compressImage(file, 1200, 0.82);
      setSamplePhotoUrl(compressed.dataUrl);
      setSamplePhotoBlob(compressed.blob);
      setSamplePhotoSizeKb(compressed.sizeKb);
      toast.success(`Sample photo attached! (${compressed.sizeKb} KB)`, { id: toastId });
    } catch (err: any) {
      console.error("Image processing error:", err);
      toast.error("Failed to process image: " + (err.message || "Unknown error"), { id: toastId });
    } finally {
      setIsCompressingSample(false);
      if (e.target) e.target.value = '';
    }
  };

  const handleRemoveSamplePhoto = () => {
    setSamplePhotoUrl('');
    setSamplePhotoBlob(null);
    setSamplePhotoSizeKb(0);
    toast.info("Sample photo removed");
  };

  // Listen for Style No changes to auto-detect existing submissions
  useEffect(() => {
    const timer = setTimeout(() => {
      if (styleNo && styleNo.length > 3 && !editMode) {
        checkExistingStyle();
      }
    }, 1000);
    return () => clearTimeout(timer);
  }, [styleNo]);

  const checkExistingStyle = async () => {
    const series = getSeriesFromStyleNumber(styleNo);
    const { data } = await supabase
      .from('submissions')
      .select('id, sample_photo_url')
      .eq('style_number', styleNo.trim())
      .eq('series', series || 'General')
      .maybeSingle();

    if (data && data.id) {
      toast.info(`Found existing submission for ${styleNo}. Switching to Update Mode.`, {
        action: {
          label: "Load Data",
          onClick: () => {
            setEditMode(true);
            setExistingSubmissionId(data.id);
            loadExistingSubmission(data.id, '1');
          }
        }
      });
    }
  };

  const isPreviewRunAppHost = () => {
    if (typeof window === 'undefined') return false;
    const host = window.location.hostname;
    return host.endsWith('.run.app') && (host.startsWith('ais-dev-') || host.startsWith('ais-pre-'));
  };

  // Listen for Auth changes (both Firebase and Supabase)
  useEffect(() => {
    let firebaseUnsub = () => {};
    if (auth) {
      // Check for redirect result when returning from Google Sign-In redirect
      if (!isPreviewRunAppHost()) {
        getRedirectResult(auth)
          .then((result) => {
            if (result?.user) {
              setUser({
                email: result.user.email,
                displayName: result.user.displayName || result.user.email?.split('@')[0],
                photoURL: result.user.photoURL,
                provider: 'firebase'
              });
              toast.success("Signed in successfully with Google");
            }
          })
          .catch((err) => {
            if (err?.code === 'auth/unauthorized-domain') {
              setDomainNoticeOpen(true);
            }
          });
      }

      firebaseUnsub = onAuthStateChanged(auth, (currentUser: any) => {
        if (currentUser) {
          setUser({
            email: currentUser.email,
            displayName: currentUser.displayName || currentUser.email?.split('@')[0],
            photoURL: currentUser.photoURL,
            provider: 'firebase'
          });
        }
      });
    }

    // Check Supabase session
    if (supabaseUrl && supabaseAnonKey) {
      supabase.auth.getSession().then(({ data: { session } }) => {
        if (session?.user) {
          setUser({
            email: session.user.email,
            displayName: session.user.user_metadata?.full_name || session.user.user_metadata?.name || session.user.email?.split('@')[0],
            photoURL: session.user.user_metadata?.avatar_url,
            provider: 'supabase'
          });
        }
      });

      const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
        if (session?.user) {
          setUser({
            email: session.user.email,
            displayName: session.user.user_metadata?.full_name || session.user.user_metadata?.name || session.user.email?.split('@')[0],
            photoURL: session.user.user_metadata?.avatar_url,
            provider: 'supabase'
          });
        }
      });

      return () => {
        firebaseUnsub();
        subscription?.unsubscribe();
      };
    }

    return () => firebaseUnsub();
  }, []);

  const handleLogin = async () => {
    if (!auth) {
      setDomainNoticeOpen(true);
      toast.info("Use Instant Admin Sign In below to continue.");
      return;
    }
    if (isPreviewRunAppHost()) {
      setDomainNoticeOpen(true);
      toast.info("Google sign-in popup isn't available on this preview URL. Click 'Continue as Admin' below to sign in.");
      return;
    }
    const provider = new GoogleAuthProvider();
    try {
      await signInWithPopup(auth, provider);
      toast.success("Signed in successfully with Google");
      setDomainNoticeOpen(false);
    } catch (error: any) {
      if (error?.code === 'auth/unauthorized-domain' || error?.code === 'auth/operation-not-supported-in-this-environment') {
        setDomainNoticeOpen(true);
        toast.info("Google sign-in is not authorized for this domain. Use Instant Admin Sign In below.");
      } else if (error?.code === 'auth/popup-blocked' || error?.code === 'auth/cancelled-popup-request') {
        toast.info("Popup blocked. Attempting redirect sign-in...");
        try {
          await signInWithRedirect(auth, provider);
        } catch (redirectErr: any) {
          if (redirectErr?.code === 'auth/unauthorized-domain') {
            setDomainNoticeOpen(true);
            toast.info("Google sign-in is not authorized for this domain. Use Instant Admin Sign In below.");
          } else {
            toast.error("Could not sign in with Google. Use Instant Admin Sign In below.");
          }
        }
      } else if (error?.code === 'auth/popup-closed-by-user') {
        // User closed popup intentionally; no error needed
      } else {
        toast.error("Could not sign in with Google: " + (error?.message || "Unknown error"));
      }
    }
  };

  const handleSupabaseLogin = async () => {
    if (!supabaseUrl || !supabaseAnonKey) {
      toast.error("Supabase URL and Anon Key are required for Supabase sign-in.");
      return;
    }
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: window.location.origin,
        }
      });
      if (error) throw error;
    } catch (err: any) {
      toast.error("Supabase Sign-In error: " + (err.message || "Unknown error"));
    }
  };

  const handleLogout = async () => {
    try {
      if (user?.provider === 'supabase') {
        await supabase.auth.signOut();
      } else if (user?.provider === 'firebase' && auth) {
        await signOut(auth);
      }
      localStorage.removeItem('app_guest_user');
      setUser(null);
      toast.success("Signed out");
    } catch (error) {
      console.error("Logout failed:", error);
    }
  };

  const loadedEditKeyRef = React.useRef<string | null>(null);

  // Fetch existing data if in edit mode (only once per submissionId + round)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const mode = params.get('mode');
    const submissionId = params.get('submissionId');
    const round = params.get('round') || '1';

    if (mode === 'edit' && submissionId) {
      const key = `${submissionId}::${round}`;
      setEditMode(true);
      setCurrentRound(round);
      setExistingSubmissionId(submissionId);
      if (loadedEditKeyRef.current !== key) {
        loadedEditKeyRef.current = key;
        loadExistingSubmission(submissionId, round);
      }
    }
  }, []);

  const loadExistingSubmission = async (id: string, round: string) => {
    setLoadingData(true);
    try {
      console.log(`Loading submission: ${id} for Round ${round}`);

      const fetchWithTimeout = <T,>(promise: Promise<T>, ms: number = 4000): Promise<T> =>
        Promise.race([
          promise,
          new Promise<T>((_, reject) => setTimeout(() => reject(new Error('Request timed out')), ms))
        ]);
      
      // 1. Try Supabase for Submission & Assignments (skip dead DB wait for sheet-only IDs)
      let finalSub: any = null;
      let finalAss: any = null;
      if (!id.startsWith('sheet-sub-')) {
        try {
          const [{ data: sub, error: subErr }, { data: ass, error: assErr }] = await Promise.all([
            supabase
              .from('submissions')
              .select('id,type_of_sample,style_number,description,series,submitted_by,sample_photo_url')
              .eq('id', id)
              .maybeSingle(),
            supabase
              .from('assignments')
              .select('id,submission_id,model_id,model_name,model_email,color,size,given_for_fit_date,round1,round2,round3,round4,round5')
              .eq('submission_id', id)
          ]);

          if (subErr) console.log("Supabase sub fetch error ignored:", subErr.message);
          if (assErr) console.log("Supabase ass fetch error ignored:", assErr.message);

          finalSub = sub;
          finalAss = ass;
        } catch (supaErr: any) {
          console.warn("Supabase fetch skipped:", supaErr?.message || supaErr);
        }
      }

      // 2. Firestore Fallback (skip for sheet-only IDs to avoid offline timeout delays)
      if (!finalSub && !id.startsWith('sheet-sub-') && db) {
        try {
          console.log("Firestore fallback for submission...");
          const subDoc = await fetchWithTimeout(getDoc(doc(db, 'submissions', id)));
          if (subDoc && subDoc.exists()) {
            const d = subDoc.data();
            finalSub = {
              id: d.id,
              type_of_sample: d.type_of_sample,
              style_number: d.style_number,
              description: d.description,
              series: d.series,
              submitted_by: d.submitted_by,
              sample_photo_url: d.sample_photo_url || d.sample_photo || d.attachments
            };
          }
        } catch (fsSubErr: any) {
          console.warn("Firestore submission fallback unavailable:", fsSubErr?.message || fsSubErr);
        }
      }

      if ((!finalAss || finalAss.length === 0) && !id.startsWith('sheet-sub-') && db) {
        try {
          console.log("Firestore fallback for assignments...");
          const q = query(collection(db, 'assignments'), where('submission_id', '==', id));
          const querySnapshot = await fetchWithTimeout(getDocs(q));
          const docs: any[] = [];
          querySnapshot.forEach((docSnap) => {
            const d = docSnap.data();
            docs.push({
              id: d.id,
              model_id: d.model_id,
              model_name: d.model_name,
              model_email: d.model_email,
              color: d.color,
              size: d.size,
              given_for_fit_date: d.given_for_fit_date,
              round1: d.round1,
              round2: d.round2,
              round3: d.round3,
              round4: d.round4,
              round5: d.round5
            });
          });
          finalAss = docs;
        } catch (fsAssErr: any) {
          console.warn("Firestore assignments fallback unavailable:", fsAssErr?.message || fsAssErr);
        }
      }

      // 3. Local cache fallback (e.g. when Firestore client is offline)
      if (!finalSub || !finalAss || finalAss.length === 0) {
        try {
          const cachedRaw = localStorage.getItem('history_cache');
          if (cachedRaw) {
            const cachedList = JSON.parse(cachedRaw);
            if (Array.isArray(cachedList)) {
              const cachedSub = cachedList.find((item: any) => item && item.id === id);
              if (cachedSub) {
                if (!finalSub) {
                  finalSub = {
                    id: cachedSub.id,
                    type_of_sample: cachedSub.type_of_sample,
                    style_number: cachedSub.style_number,
                    description: cachedSub.description,
                    series: cachedSub.series,
                    submitted_by: cachedSub.submitted_by,
                    sample_photo_url: cachedSub.sample_photo_url || cachedSub.sample_photo || cachedSub.attachments
                  };
                }
                if ((!finalAss || finalAss.length === 0) && Array.isArray(cachedSub.assignments)) {
                  finalAss = cachedSub.assignments;
                }
              }
            }
          }
        } catch (_) {}
      }

      // Populate state
      if (finalSub) {
        setTypeOfSample(finalSub.type_of_sample || '');
        setStyleNo(finalSub.style_number || '');
        setDescription(finalSub.description || '');
        let photo = extractPhotoUrl(finalSub.sample_photo_url) || extractPhotoUrl(finalSub.sample_photo) || extractPhotoUrl(finalSub.attachments);
        
        // If photo is missing or was saved as an ephemeral dev URL, check Google Sheets in parallel
        if (!photo || photo.includes('ais-dev-') || photo.includes('/uploads/samples_')) {
          try {
            const sheetId = import.meta.env.VITE_GOOGLE_SHEET_ID || '1ItCgnXRothgSUuZA4QdgLu8ElJYRg8ePpQXksvv0P_4';
            const tabs = ['Active Wear', 'Lounge Wear', 'Sleep Wear'];
            const foundPhotos = await Promise.all(
              tabs.map(async (tab) => {
                try {
                  const controller = new AbortController();
                  const timer = setTimeout(() => controller.abort(), 3000);
                  const res = await fetch(
                    `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:json&sheet=${encodeURIComponent(tab)}`,
                    { signal: controller.signal }
                  );
                  clearTimeout(timer);
                  const text = await res.text();
                  if (!text.includes('google.visualization.Query.setResponse')) return '';
                  const json = JSON.parse(text.substring(47).slice(0, -2));
                  const rows = json.table?.rows || [];
                  for (const r of rows) {
                    const getCellVal = (c: any) => (c && (c.v !== null && c.v !== undefined ? String(c.v) : String(c.f || ''))) || '';
                    const styleVal = getCellVal(r.c?.[3]);
                    if (finalSub?.style_number && styleVal.trim().toLowerCase() === finalSub.style_number.trim().toLowerCase()) {
                      for (const cIdx of [60, 62, 64, 66, 68]) {
                        const cellObj = r.c?.[cIdx];
                        if (cellObj) {
                          const extracted = extractPhotoUrl(cellObj.v) || extractPhotoUrl(cellObj.f);
                          if (extracted && extracted.includes('lh3.googleusercontent.com')) return extracted;
                        }
                      }
                    }
                  }
                } catch (_) {}
                return '';
              })
            );
            const match = foundPhotos.find(Boolean);
            if (match) photo = match;
          } catch (_) {}
        }

        if (photo) {
          setSamplePhotoUrl(photo);
        }
      }

      if (finalAss && finalAss.length > 0) {
        console.log(`Found ${finalAss.length} assignments for this submission`);
        const mappedAssignments = finalAss.map((a: any) => {
          const r1 = a.round1 || {};
          const r2 = a.round2 || {};
          const r3 = a.round3 || {};
          const r4 = a.round4 || {};
          const r5 = a.round5 || {};
          
          // Use current round color if available, otherwise fallback to main color
          let currentColor = a.color || '';
          if (round === '1') currentColor = r1.color || a.color || '';
          if (round === '2') currentColor = r2.color || a.color || '';
          if (round === '3') currentColor = r3.color || a.color || '';
          if (round === '4') currentColor = r4.color || a.color || '';
          if (round === '5') currentColor = r5.color || a.color || '';

          // Use current round date if available; for a brand-new round (R2-R5) default to today's date
          const todayGb = new Date().toLocaleDateString('en-GB');
          let currentDate = round === '1' ? (a.given_for_fit_date || todayGb) : todayGb;
          if (round === '1') currentDate = r1.given_for_fit_date || currentDate;
          if (round === '2') currentDate = r2.given_for_fit_date || todayGb;
          if (round === '3') currentDate = r3.given_for_fit_date || todayGb;
          if (round === '4') currentDate = r4.given_for_fit_date || todayGb;
          if (round === '5') currentDate = r5.given_for_fit_date || todayGb;

          // CRITICAL: Ensure model name and email are present. Fallback to modelPool lookup if db record is missing them.
          let mName = a.model_name || '';
          let mEmail = a.model_email || '';
          
          if ((!mName || !mEmail) && a.model_id && modelPool.length > 0) {
            const poolModel = modelPool.find(m => m.id === a.model_id);
            if (poolModel) {
              if (!mName) mName = poolModel.name;
              if (!mEmail) mEmail = poolModel.email;
            }
          }

          // If STILL no name (rare), use a placeholder
          if (!mName) mName = "Assigned Model";

          return {
            id: a.id,
            modelId: a.model_id,
            modelName: mName,
            modelEmail: mEmail,
            color: currentColor,
            size: a.size,
            givenForFitDate: currentDate,
            round1Data: r1,
            round2Data: r2,
            round3Data: r3,
            round4Data: r4,
            round5Data: r5
          };
        });
        
        if (mappedAssignments.length > 0) {
          setAssignments(mappedAssignments);
          setOriginalAssignmentIds(mappedAssignments.map((a: AssignmentRow) => a.id).filter(Boolean));
          setOriginalModelEmails(mappedAssignments.map((a: AssignmentRow) => (a.modelEmail || '').trim().toLowerCase()).filter(Boolean));
          const roundKey = `round${round}Data` as 'round1Data' | 'round2Data' | 'round3Data' | 'round4Data' | 'round5Data';
          setOriginalRoundInitiatedIds(
            mappedAssignments
              .filter((a: AssignmentRow) => hasRoundData(a[roundKey]))
              .map((a: AssignmentRow) => a.id)
              .filter(Boolean)
          );
          setForceEmailAllInEditMode(false);
          setDeletedAssignmentIds([]);
          const firstColor = mappedAssignments[0].color || '';
          const firstSize = mappedAssignments[0].size || '';
          if (firstColor) setSharedColor(firstColor);
          if (firstSize) setSharedSize(firstSize);
        }
      } else {
        setOriginalAssignmentIds([]);
        setOriginalModelEmails([]);
        setOriginalRoundInitiatedIds([]);
        setForceEmailAllInEditMode(false);
        setDeletedAssignmentIds([]);
        console.warn("No assignments found for submission ID:", id);
      }
    } catch (err: any) {
      console.warn("Error loading existing submission:", err?.message || err);
      toast.error("Failed to load existing data. Please check your connection and try again.");
    } finally {
      setLoadingData(false);
    }
  };

  const toggleModelSelection = (model: ModelListItem) => {
    const isSelected = assignments.some(a => a.modelId === model.id);
    if (isSelected) {
      // Find the assignment(s) for this model
      const modelAssignment = assignments.find(a => a.modelId === model.id);
      
      if (editMode && modelAssignment && originalAssignmentIds.includes(modelAssignment.id)) {
        setDeletedAssignmentIds(prev => (prev.includes(modelAssignment.id) ? prev : [...prev, modelAssignment.id]));
      }

      if (assignments.length > 1) {
        setAssignments(assignments.filter(a => a.modelId !== model.id));
      } else {
        setAssignments(assignments.map(a => 
          a.modelId === model.id ? { ...a, modelId: '', modelName: '', modelEmail: '', color: '', size: '' } : a
        ));
      }
    } else {
      // row.id mark logic: use deterministic ID if we have a submission ID, otherwise a temp uuid
      const aId = existingSubmissionId ? getDeterministicId(existingSubmissionId, model.email) : uuidv4();
      setDeletedAssignmentIds(prev => prev.filter(id => id !== aId));
      
      const newAssignment: AssignmentRow = { 
        id: aId, 
        modelId: model.id, 
        modelName: model.name, 
        modelEmail: model.email, 
        color: sharedColor, 
        size: sharedSize, 
        givenForFitDate: sharedFitDate,
        round1Data: {},
        round2Data: {},
        round3Data: {},
        round4Data: {},
        round5Data: {}
      };

      // If we are in edit mode, ensure the round data reflects current round
      if (editMode) {
        if (currentRound === '1') newAssignment.round1Data = { color: sharedColor, given_for_fit_date: sharedFitDate };
        if (currentRound === '2') newAssignment.round2Data = { color: sharedColor, given_for_fit_date: sharedFitDate };
        if (currentRound === '3') newAssignment.round3Data = { color: sharedColor, given_for_fit_date: sharedFitDate };
        if (currentRound === '4') newAssignment.round4Data = { color: sharedColor, given_for_fit_date: sharedFitDate };
        if (currentRound === '5') newAssignment.round5Data = { color: sharedColor, given_for_fit_date: sharedFitDate };
      }

      const emptyRowIndex = assignments.findIndex(a => !a.modelId);
      if (emptyRowIndex !== -1) {
        setAssignments(assignments.map((a, idx) => 
          idx === emptyRowIndex ? newAssignment : a
        ));
      } else {
        setAssignments([...assignments, newAssignment]);
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    // Auto-fallback for user if not logged in
    const currentUser = user || {
      email: 'admin@fitcomment.com',
      displayName: 'Admin User',
      provider: 'guest'
    };
    if (!user) {
      setUser(currentUser);
      localStorage.setItem('app_guest_user', JSON.stringify(currentUser));
    }

    if (!typeOfSample || !styleNo || !description) {
      toast.error('Please fill in all basic fields');
      return;
    }

    const validAssignments = assignments.filter(a => a.modelId && a.color && a.size);
    if (validAssignments.length === 0) {
      toast.error('Please add at least one valid model assignment');
      return;
    }

    setSubmitting(true);
    
    const submissionPromise = (async () => {
      let submissionId = existingSubmissionId;
      const series = getSeriesFromStyleNumber(styleNo);

      // Final check for submissionId if we don't have one (e.g. user ignored the toast)
      if (!submissionId) {
        const { data: existingSub } = await supabase
          .from('submissions')
          .select('id')
          .eq('style_number', styleNo.trim())
          .eq('series', series || 'General')
          .maybeSingle();
        
        if (existingSub) {
          submissionId = existingSub.id;
        } else {
          submissionId = uuidv4();
        }
      }

      // Determine the publicly accessible base URL for model links (never emits private ais-dev- URLs)
      const modelFeedbackBaseUrl = getPublicAppBaseUrl(); 
        
      const userEmail = currentUser?.email || 'admin@fitcomment.com'; 
      const userName = currentUser?.displayName || userEmail;

      // Keep base64 string if present so Google Drive upload in Apps Script has direct binary access
      const photoBase64 = samplePhotoUrl && samplePhotoUrl.startsWith('data:image') ? samplePhotoUrl : '';

      // Upload sample photo to storage if a new blob was selected (prioritizes Google Drive via Apps Script)
      let finalPhotoUrl = samplePhotoUrl;
      if (samplePhotoBlob) {
        try {
          const filePath = `${styleNo || 'sample'}_r${currentRound}_${Date.now()}`;
          const uploadedUrl = await uploadImageToStorage(samplePhotoBlob, filePath);
          if (uploadedUrl) {
            finalPhotoUrl = uploadedUrl;
            setSamplePhotoUrl(uploadedUrl);
          }
        } catch (upErr) {
          console.warn("Sample photo cloud upload note, using optimized base64:", upErr);
        }
      }

      const assignmentsWithLinks = validAssignments.map(a => {
        // Use existing assignment ID if available, otherwise deterministic ID
        // This guarantees updating the exact same row in database and Google Sheets (Column AX)
        const finalAId = a.id || getDeterministicId(submissionId!, a.modelEmail);
        const linkBaseMeta = {
          styleNo: styleNo.trim(),
          sampleType: typeOfSample,
          modelName: a.modelName,
          size: a.size,
          desc: description,
        };
        const getRoundDateVal = (r: string) => {
          if (currentRound === r) return formatToDDMMYYYY(a.givenForFitDate);
          const rd = (a as any)[`round${r}Data`];
          return formatToDDMMYYYY(rd?.given_for_fit_date || '');
        };
        const getRoundColorVal = (r: string) => {
          if (currentRound === r) return a.color;
          const rd = (a as any)[`round${r}Data`];
          return rd?.color || a.color;
        };

        const r1Link = buildModelFeedbackLink(submissionId!, finalAId, '1', finalPhotoUrl, { ...linkBaseMeta, color: getRoundColorVal('1'), givenDate: getRoundDateVal('1') });
        const r2Link = buildModelFeedbackLink(submissionId!, finalAId, '2', finalPhotoUrl, { ...linkBaseMeta, color: getRoundColorVal('2'), givenDate: getRoundDateVal('2') });
        const r3Link = buildModelFeedbackLink(submissionId!, finalAId, '3', finalPhotoUrl, { ...linkBaseMeta, color: getRoundColorVal('3'), givenDate: getRoundDateVal('3') });
        const r4Link = buildModelFeedbackLink(submissionId!, finalAId, '4', finalPhotoUrl, { ...linkBaseMeta, color: getRoundColorVal('4'), givenDate: getRoundDateVal('4') });
        const r5Link = buildModelFeedbackLink(submissionId!, finalAId, '5', finalPhotoUrl, { ...linkBaseMeta, color: getRoundColorVal('5'), givenDate: getRoundDateVal('5') });
        return { ...a, id: finalAId, r1Link, r2Link, r3Link, r4Link, r5Link };
      });

      // 0. Ensure models in uniqueModels are in Supabase models table with valid UUIDs
      const modelIdMap = new Map<string, string>(); // email -> real valid UUID
      try {
        for (const a of validAssignments) {
          const cleanEmail = a.modelEmail.trim().toLowerCase();
          if (!cleanEmail || modelIdMap.has(cleanEmail)) continue;

          // Check if already in models table
          const { data: existing } = await supabase
            .from('models')
            .select('id')
            .eq('email', cleanEmail)
            .maybeSingle();

          if (existing && existing.id && isValidUuid(existing.id)) {
            modelIdMap.set(cleanEmail, existing.id);
          } else {
            // Generate a valid UUID and insert
            const generatedId = (a.modelId && isValidUuid(a.modelId)) ? a.modelId : uuidv4();
            const { data: insData } = await supabase
              .from('models')
              .insert([{ id: generatedId, name: a.modelName.trim(), email: cleanEmail }])
              .select('id')
              .maybeSingle();

            if (insData?.id) {
              modelIdMap.set(cleanEmail, insData.id);
            } else {
              modelIdMap.set(cleanEmail, generatedId);
            }
          }
        }
      } catch (mEx) {
        console.warn("Models sync to Supabase skipped:", mEx);
      }

      // 1. Supabase Submission (prefer permanent HTTP URL; keep compressed base64 as fallback so History shows photo even before Drive upload returns)
      const isBase64Photo = Boolean(finalPhotoUrl && finalPhotoUrl.startsWith('data:image'));
      const supaPhotoUrl = finalPhotoUrl || null;
      const { error: subErr } = await supabase.from('submissions').upsert({
        id: submissionId,
        style_number: styleNo.trim(),
        type_of_sample: typeOfSample,
        description: description,
        series: series || 'General',
        submitted_by: userEmail,
        sample_photo_url: supaPhotoUrl,
        attachments: supaPhotoUrl && !isBase64Photo ? [supaPhotoUrl] : null
      });
      if (subErr) {
        console.warn("Supabase submission upsert warning, retrying core fields:", subErr.message);
        const { error: retryErr } = await supabase.from('submissions').upsert({
          id: submissionId,
          style_number: styleNo.trim(),
          type_of_sample: typeOfSample,
          description: description,
          series: series || 'General',
          submitted_by: userEmail
        });
        if (retryErr) {
          console.warn("Supabase submission retry failed:", retryErr.message);
        }
      }

      // 1b. Firestore Submission (Backup for ModelResponseView)
      safeFirestoreWrite(async () => {
        await setDoc(doc(db, 'submissions', submissionId), {
          id: submissionId,
          style_number: styleNo.trim(),
          type_of_sample: typeOfSample,
          description: description,
          series: series || 'General',
          submitted_by: userEmail,
          sample_photo_url: finalPhotoUrl || null,
          attachments: finalPhotoUrl ? [finalPhotoUrl] : null,
          updatedAt: serverTimestamp()
        }, { merge: true });
      });

      // Compute who should receive the email BEFORE updating DB/cache
      const emailTargetIds = new Set(
        assignmentsWithLinks.filter(a => shouldSendEmailForAssignment(a)).map(a => a.id)
      );

      // 2. Supabase Assignments
      const assPayload = assignmentsWithLinks.map(a => {
        const cleanEmail = a.modelEmail.trim().toLowerCase();
        const resolvedModelId = modelIdMap.get(cleanEmail) || (a.modelId && isValidUuid(a.modelId) ? a.modelId : null);
        const willEmail = emailTargetIds.has(a.id);

        // Dynamic assignment round specific updates during admin submission
        const r1 = currentRound === '1' ? { ...a.round1Data, color: a.color, given_for_fit_date: a.givenForFitDate, email_sent: willEmail ? true : a.round1Data?.email_sent } : a.round1Data;
        const r2 = currentRound === '2' ? { ...a.round2Data, color: a.color, given_for_fit_date: a.givenForFitDate, email_sent: willEmail ? true : a.round2Data?.email_sent } : a.round2Data;
        const r3 = currentRound === '3' ? { ...a.round3Data, color: a.color, given_for_fit_date: a.givenForFitDate, email_sent: willEmail ? true : a.round3Data?.email_sent } : a.round3Data;
        const r4 = currentRound === '4' ? { ...a.round4Data, color: a.color, given_for_fit_date: a.givenForFitDate, email_sent: willEmail ? true : a.round4Data?.email_sent } : a.round4Data;
        const r5 = currentRound === '5' ? { ...a.round5Data, color: a.color, given_for_fit_date: a.givenForFitDate, email_sent: willEmail ? true : a.round5Data?.email_sent } : a.round5Data;

        return {
          id: a.id,
          submission_id: submissionId,
          model_id: resolvedModelId,
          model_name: a.modelName,
          model_email: a.modelEmail,
          color: a.color,
          size: a.size,
          r1_link: a.r1Link,
          r2_link: a.r2Link,
          r3_link: a.r3Link,
          r4_link: a.r4Link,
          r5_link: a.r5Link,
          given_for_fit_date: a.givenForFitDate,
          attachments: supaPhotoUrl ? [supaPhotoUrl] : null,
          // Preserve and update feedback data per round
          round1: r1 || null,
          round2: r2 || null,
          round3: r3 || null,
          round4: r4 || null,
          round5: r5 || null
        };
      });

      const { error: assError } = await supabase.from('assignments').upsert(assPayload);
      
      if (assError) {
        console.warn("Supabase Assignments batch with model_id failed, trying safe fallback without model_id:", assError);
        // Safe fallback - keep ALL data intact, only set model_id to null so FK constraint is bypassed
        const safeAssPayload = assPayload.map(a => ({ ...a, model_id: null }));
        const { error: safeErr } = await supabase.from('assignments').upsert(safeAssPayload);
        if (safeErr) {
          console.error("Critical: Safe Supabase fallback also failed:", safeErr);
        }
      }

      // Update local history cache immediately so data is visible instantly in History and ModelResponseView
      try {
        const existingCache = localStorage.getItem('history_cache');
        let cacheList: any[] = existingCache ? JSON.parse(existingCache) : [];
        const previousItem = cacheList.find(c => c.id === submissionId);
        const newHistItem = {
          id: submissionId,
          style_number: styleNo.trim(),
          type_of_sample: typeOfSample,
          description: description,
          series: series || 'General',
          submitted_by: userEmail,
          created_at: (editMode && previousItem?.created_at) ? previousItem.created_at : new Date().toISOString(),
          sample_photo_url: finalPhotoUrl || null,
          assignments: assignmentsWithLinks.map(a => {
            const willEmail = emailTargetIds.has(a.id);
            return {
              id: a.id,
              submission_id: submissionId,
              model_name: a.modelName,
              model_email: a.modelEmail,
              color: a.color,
              size: a.size,
              given_for_fit_date: a.givenForFitDate,
              r1_link: a.r1Link,
              r2_link: a.r2Link,
              r3_link: a.r3Link,
              r4_link: a.r4Link,
              r5_link: a.r5Link,
              round1: currentRound === '1' ? { ...a.round1Data, color: a.color, given_for_fit_date: a.givenForFitDate, email_sent: willEmail ? true : a.round1Data?.email_sent } : (a.round1Data || null),
              round2: currentRound === '2' ? { ...a.round2Data, color: a.color, given_for_fit_date: a.givenForFitDate, email_sent: willEmail ? true : a.round2Data?.email_sent } : (a.round2Data || null),
              round3: currentRound === '3' ? { ...a.round3Data, color: a.color, given_for_fit_date: a.givenForFitDate, email_sent: willEmail ? true : a.round3Data?.email_sent } : (a.round3Data || null),
              round4: currentRound === '4' ? { ...a.round4Data, color: a.color, given_for_fit_date: a.givenForFitDate, email_sent: willEmail ? true : a.round4Data?.email_sent } : (a.round4Data || null),
              round5: currentRound === '5' ? { ...a.round5Data, color: a.color, given_for_fit_date: a.givenForFitDate, email_sent: willEmail ? true : a.round5Data?.email_sent } : (a.round5Data || null)
            };
          })
        };
        cacheList = [newHistItem, ...cacheList.filter(c => c.id !== submissionId)];
        localStorage.setItem('history_cache', JSON.stringify(cacheList));
      } catch (cErr) {
        console.warn("Local history cache update failed:", cErr);
      }

      // 2b. Firestore Assignments (Critical for ModelResponseView)
      safeFirestoreWrite(async () => {
        for (const a of assignmentsWithLinks) {
          const willEmail = emailTargetIds.has(a.id);
          const r1 = currentRound === '1' ? { ...a.round1Data, color: a.color, given_for_fit_date: a.givenForFitDate, email_sent: willEmail ? true : a.round1Data?.email_sent } : a.round1Data;
          const r2 = currentRound === '2' ? { ...a.round2Data, color: a.color, given_for_fit_date: a.givenForFitDate, email_sent: willEmail ? true : a.round2Data?.email_sent } : a.round2Data;
          const r3 = currentRound === '3' ? { ...a.round3Data, color: a.color, given_for_fit_date: a.givenForFitDate, email_sent: willEmail ? true : a.round3Data?.email_sent } : a.round3Data;
          const r4 = currentRound === '4' ? { ...a.round4Data, color: a.color, given_for_fit_date: a.givenForFitDate, email_sent: willEmail ? true : a.round4Data?.email_sent } : a.round4Data;
          const r5 = currentRound === '5' ? { ...a.round5Data, color: a.color, given_for_fit_date: a.givenForFitDate, email_sent: willEmail ? true : a.round5Data?.email_sent } : a.round5Data;

          await setDoc(doc(db, 'assignments', a.id), {
            id: a.id,
            submission_id: submissionId,
            model_id: a.modelId,
            model_name: a.modelName,
            model_email: a.modelEmail,
            color: a.color,
            size: a.size,
            given_for_fit_date: a.givenForFitDate,
            r1_link: a.r1Link,
            r2_link: a.r2Link,
            r3_link: a.r3Link,
            r4_link: a.r4Link,
            r5_link: a.r5Link,
            round1: r1 || null,
            round2: r2 || null,
            round3: r3 || null,
            round4: r4 || null,
            round5: r5 || null,
            last_updated: serverTimestamp()
          }, { merge: true });
        }
      });

      // 2c. Handle Deletions (Supabase & Firestore)
      if (editMode && deletedAssignmentIds.length > 0) {
        console.log("Deleting assignments:", deletedAssignmentIds);
        await supabase.from('assignments').delete().in('id', deletedAssignmentIds);
        // Firestore doesn't have a batch delete tool here but orphans are generally fine for this app
      }

      // 3. Google Sheets Sync
      console.log(`Syncing ${assignmentsWithLinks.length} items to Google Sheets...`);
      // Guarantee Google Sheets never receives ephemeral Cloud Run server URLs:
      // Prefer permanent Google Drive / Supabase link, otherwise send base64 so Apps Script uploads directly to Drive!
      const isGoogleDrivePhoto = finalPhotoUrl && (finalPhotoUrl.includes('googleusercontent.com') || finalPhotoUrl.includes('drive.google.com') || finalPhotoUrl.includes('supabase'));
      const safePhotoPayload = isGoogleDrivePhoto ? finalPhotoUrl : (photoBase64 || (finalPhotoUrl && !finalPhotoUrl.includes('ais-dev-') && !finalPhotoUrl.includes('/uploads/') ? finalPhotoUrl : ''));

      const emailedAssignments = assignmentsWithLinks.filter(a => emailTargetIds.has(a.id));
      const results = await Promise.all(assignmentsWithLinks.map(async (a) => {
        const currentLink = currentRound === '2' ? a.r2Link : (currentRound === '3' ? a.r3Link : (currentRound === '4' ? a.r4Link : (currentRound === '5' ? a.r5Link : a.r1Link)));
        const shouldSendEmail = emailTargetIds.has(a.id);
        
        const payload = {
          type: shouldSendEmail ? 'NEW_SUBMISSION' : 'UPDATE_SUBMISSION',
          assignmentId: a.id,
          submissionId: submissionId,
          modelName: a.modelName,
          modelEmail: a.modelEmail,
          email: a.modelEmail,
          recipientEmail: a.modelEmail,
          recipient_email: a.modelEmail,
          recipient: a.modelEmail,
          model_email: a.modelEmail,
          model_name: a.modelName,
          sampleType: typeOfSample,
          styleNo: styleNo.trim(),
          style_number: styleNo.trim(),
          description: description,
          size: a.size,
          color: a.color,
          givenDate: formatToDDMMYYYY(a.givenForFitDate),
          givenForFitDate: formatToDDMMYYYY(a.givenForFitDate),
          round: currentRound,
          "B": a.modelName || "",
          "C": typeOfSample || "",
          "D": styleNo.trim() || "",
          "E": description || "",
          "F": a.size || "",
          ...(currentRound === '1' ? { "G": a.color || "", "H": formatToDDMMYYYY(a.givenForFitDate) || "" } : {}),
          ...(currentRound === '2' ? { "O": a.color || "", "P": formatToDDMMYYYY(a.givenForFitDate) || "" } : {}),
          ...(currentRound === '3' ? { "W": a.color || "", "X": formatToDDMMYYYY(a.givenForFitDate) || "" } : {}),
          ...(currentRound === '4' ? { "AE": a.color || "", "AF": formatToDDMMYYYY(a.givenForFitDate) || "" } : {}),
          ...(currentRound === '5' ? { "AM": a.color || "", "AN": formatToDDMMYYYY(a.givenForFitDate) || "" } : {}),
          link: currentLink,
          responseUrl: currentLink,
          tabName: series || "General",
          triggerEmail: shouldSendEmail, // Sends Round email to ALL models entering this round & any newly added models (or all when checked)
          samplePhoto: safePhotoPayload || "",
          samplePhotoUrl: safePhotoPayload || "",
          sample_photo_url: safePhotoPayload || "",
          samplePhotoBase64: photoBase64 || (finalPhotoUrl && finalPhotoUrl.startsWith('data:image') ? finalPhotoUrl : ""),
          ...(currentRound === '1' ? { "BI": safePhotoPayload || "" } : {}),
          ...(currentRound === '2' ? { "BK": safePhotoPayload || "" } : {}),
          ...(currentRound === '3' ? { "BM": safePhotoPayload || "" } : {}),
          ...(currentRound === '4' ? { "BO": safePhotoPayload || "" } : {}),
          ...(currentRound === '5' ? { "BQ": safePhotoPayload || "" } : {}),
          senderEmail: userEmail,
          senderName: userName,
          timestamp: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }),
          "AX": a.id
        };
        return saveToGoogleSheets(payload);
      }));

      // If Apps Script uploaded a Drive photo and returned a permanent URL, store it for History & Model links
      const returnedDriveUrl = results.find(
        (r) => r.samplePhotoUrl && r.samplePhotoUrl.startsWith('http')
      )?.samplePhotoUrl;
      if (returnedDriveUrl && (!finalPhotoUrl || finalPhotoUrl.startsWith('data:image'))) {
        finalPhotoUrl = returnedDriveUrl;
        setSamplePhotoUrl(returnedDriveUrl);
        try {
          await supabase
            .from('submissions')
            .update({ sample_photo_url: returnedDriveUrl, attachments: [returnedDriveUrl] })
            .eq('id', submissionId);
        } catch (_) {}
        try {
          const rawCache = localStorage.getItem('history_cache');
          if (rawCache) {
            const list = JSON.parse(rawCache);
            if (Array.isArray(list)) {
              const updated = list.map((item: any) =>
                item.id === submissionId ? { ...item, sample_photo_url: returnedDriveUrl } : item
              );
              localStorage.setItem('history_cache', JSON.stringify(updated));
            }
          }
        } catch (_) {}
      }

      const allSuccess = results.every(r => r.success);

      setLastSubmission({
        id: submissionId,
        assignments: assignmentsWithLinks,
        type: typeOfSample,
        style: styleNo,
        round: currentRound,
        samplePhotoUrl: finalPhotoUrl,
        isUpdate: editMode,
        emailedNewCount: emailedAssignments.length,
        emailedNewNames: emailedAssignments.map(a => a.modelName).filter(Boolean)
      });

      if (editMode) {
        const savedIds = assignmentsWithLinks.map(a => a.id).filter(Boolean);
        setOriginalAssignmentIds(savedIds);
        setOriginalModelEmails(assignmentsWithLinks.map(a => (a.modelEmail || '').trim().toLowerCase()).filter(Boolean));
        setOriginalRoundInitiatedIds(savedIds);
        setForceEmailAllInEditMode(false);
        setDeletedAssignmentIds([]);
      } else {
        setTypeOfSample('');
        setStyleNo('');
        setDescription('');
        setSharedColor('');
        setSharedSize('');
        setSharedFitDate(new Date().toLocaleDateString('en-GB'));
        setSamplePhotoUrl('');
        setSamplePhotoBlob(null);
        setSamplePhotoSizeKb(0);
        setAssignments([]);
        setOriginalAssignmentIds([]);
        setOriginalModelEmails([]);
        setOriginalRoundInitiatedIds([]);
        setForceEmailAllInEditMode(false);
      }

      if (!allSuccess) {
        const isAuthErr = results.some(r => r.isUnauthorized || r.status === 401);
        if (isAuthErr) {
          toast.error("Google Sheets 401 Unauthorized: Apps Script me 'Who has access' ko 'Anyone' karein. Header me 'Google Sheet & Mail' button dabayein.", { duration: 10000 });
        }
        return editMode 
          ? `Submission updated in Supabase (Google Sheet sync failed)` 
          : "Saved in Supabase! (Google Sheet sync failed - check header button)";
      }
      
      if (editMode && emailedAssignments.length > 0) {
        return `Round ${currentRound} email sent to ${emailedAssignments.length} model(s): ${emailedAssignments.map(a => a.modelName).join(', ')}.`;
      }
      return editMode 
        ? `Submission Updated! (Supabase & Google Sheet row updated. No re-email sent.)` 
        : "Form Submitted successfully!";
    })();

    toast.promise(submissionPromise, {
      loading: editMode
        ? (assignments.some(a => a.modelId && shouldSendEmailForAssignment(a))
            ? `Saving Round ${currentRound} & sending email to ${assignments.filter(a => a.modelId && shouldSendEmailForAssignment(a)).length} model(s)...`
            : `Updating submission in Supabase & Google Sheet row...`)
        : 'Submitting and sending emails...',
      success: (msg) => msg,
      error: (err) => `Error: ${err.message || 'Unknown failure'}`
    });

    try {
      await submissionPromise;
    } catch (e) {
      console.error("Submission failed:", e);
    } finally {
      setSubmitting(false);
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
              Supabase credentials are not set. Please add <strong>VITE_SUPABASE_URL</strong> and <strong>VITE_SUPABASE_ANON_KEY</strong> to your environment variables.
            </CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  if (lastSubmission) {
    const isUpdate = lastSubmission.isUpdate;
    const round = lastSubmission.round;
    
    return (
      <div className="space-y-4 max-w-2xl mx-auto animate-in fade-in slide-in-from-bottom-4 duration-500">
        <Card className="overflow-hidden border-t-0 shadow-sm">
          <div className={`h-2.5 ${isUpdate ? 'bg-amber-500' : 'bg-green-500'} w-full`}></div>
          <CardHeader className="pt-6 pb-4">
            <CardTitle className="text-3xl font-normal text-slate-900 tracking-tight">
              {isUpdate ? `Round ${round} Updated!` : 'Submission Successful!'}
            </CardTitle>
            <CardDescription className="text-sm text-slate-600 mt-2">
              {isUpdate
                ? (lastSubmission.emailedNewCount > 0
                    ? `The fit request has been saved for Round ${round}. Round ${round} email sent to ${lastSubmission.emailedNewCount} model(s)${lastSubmission.emailedNewNames?.length ? ` (${lastSubmission.emailedNewNames.join(', ')})` : ''}.`
                    : `The fit request has been updated for Round ${round}. No duplicate email was sent to already-emailed models.`)
                : 'Your fit request has been recorded. The models listed below have been notified.'}
            </CardDescription>
          </CardHeader>
        </Card>

        <div className="space-y-4">
          <Card className="shadow-sm">
            <CardContent className="pt-6 space-y-4">
              <h3 className="font-medium text-slate-800 border-b pb-2">Assigned Model Links</h3>
              {lastSubmission.assignments.map((a: any) => (
                <div key={a.id} className="p-4 border rounded-lg bg-slate-50/50 space-y-4">
                  <div className="flex justify-between items-start">
                    <div className="space-y-1">
                      <span className="font-semibold text-slate-900 block">{a.modelName}</span>
                      <p className="text-[10px] text-slate-500">{a.modelEmail}</p>
                    </div>
                    <Badge variant="secondary" className="bg-white border text-[10px] font-bold uppercase">{a.color} • {a.size}</Badge>
                  </div>

          <div className="space-y-4 pt-2 border-t border-slate-200/50">
                    <div className="space-y-1.5">
                      <Label className="text-[10px] text-slate-400 font-bold uppercase">Round 1 (Main Response)</Label>
                      <div className="flex gap-2">
                        <Input readOnly value={a.r1Link} className="text-[10px] bg-white h-8" />
                        <Button size="sm" variant="outline" className="h-8 shrink-0 text-[10px]" onClick={() => window.open(a.r1Link, '_blank')}>Open</Button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <Label className="text-[10px] text-slate-400 font-bold uppercase">Round 2 Link</Label>
                        <div className="flex gap-1">
                          <Input readOnly value={a.r2Link} className="text-[9px] bg-white h-7" />
                          <Button size="sm" variant="ghost" className="h-7 w-7 p-0 shrink-0" onClick={() => { navigator.clipboard.writeText(a.r2Link); toast.success("Copied R2"); }}>📋</Button>
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-[10px] text-slate-400 font-bold uppercase">Round 3 Link</Label>
                        <div className="flex gap-1">
                          <Input readOnly value={a.r3Link} className="text-[9px] bg-white h-7" />
                          <Button size="sm" variant="ghost" className="h-7 w-7 p-0 shrink-0" onClick={() => { navigator.clipboard.writeText(a.r3Link); toast.success("Copied R3"); }}>📋</Button>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <Label className="text-[10px] text-slate-400 font-bold uppercase">Round 4 Link</Label>
                        <div className="flex gap-1">
                          <Input readOnly value={a.r4Link} className="text-[9px] bg-white h-7" />
                          <Button size="sm" variant="ghost" className="h-7 w-7 p-0 shrink-0" onClick={() => { navigator.clipboard.writeText(a.r4Link); toast.success("Copied R4"); }}>📋</Button>
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-[10px] text-slate-400 font-bold uppercase">Round 5 Link</Label>
                        <div className="flex gap-1">
                          <Input readOnly value={a.r5Link} className="text-[9px] bg-white h-7" />
                          <Button size="sm" variant="ghost" className="h-7 w-7 p-0 shrink-0" onClick={() => { navigator.clipboard.writeText(a.r5Link); toast.success("Copied R5"); }}>📋</Button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          <div className="flex justify-start gap-4">
            <Button variant="ghost" className="text-primary" onClick={() => setLastSubmission(null)}>
              Submit another response
            </Button>
            {Number(lastSubmission.round) < 5 && (
              <Button variant="outline" className="text-slate-600 border-slate-200" onClick={() => {
                const nextRound = String(Number(lastSubmission.round) + 1);
                window.location.search = `?mode=edit&submissionId=${lastSubmission.id}&round=${nextRound}`;
              }}>
                Initiate Round {Number(lastSubmission.round) + 1}
              </Button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 max-w-full mx-auto pb-10">
      {editMode && (
        <div className="space-y-4">
          <Card className="bg-primary/5 border-primary/20 shadow-sm overflow-hidden">
            <div className="h-1 bg-primary w-full"></div>
            <CardContent className="pt-6 pb-4">
              <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
                <div>
                  <h3 className="text-lg font-semibold text-primary flex items-center gap-2">
                    <RefreshCw className="w-5 h-5" />
                    Round Selection
                  </h3>
                  <p className="text-xs text-slate-500">Initiating a new round will generate a fresh response link for the model.</p>
                </div>
                <div className="flex gap-2 bg-white p-1 rounded-lg border shadow-sm self-stretch md:self-auto overflow-x-auto">
                  {['1', '2', '3', '4', '5'].map((r) => (
                    <Button 
                      key={r}
                      type="button"
                      variant={currentRound === r ? 'default' : 'ghost'}
                      size="sm"
                      onClick={() => {
                        setCurrentRound(r);
                        // Update URL without reload to keep experience smooth, but FormTab's mount logic might not trigger
                        // since we use key={window.location.search} in App.tsx, we SHOULD update search params
                        const url = new URL(window.location.href);
                        url.searchParams.set('round', r);
                        window.history.pushState({}, '', url);
                        
                        // Manually trigger reload for the new round
                        if (existingSubmissionId) {
                          loadExistingSubmission(existingSubmissionId, r);
                        }
                      }}
                      className={`flex-1 md:w-20 rounded-md transition-all ${currentRound === r ? 'shadow-md' : ''}`}
                    >
                      Round {r}
                    </Button>
                  ))}
                </div>
              </div>
            </CardContent>
          </Card>

          <Card className="bg-amber-50 border-amber-200">
            <CardContent className="py-2 flex items-center justify-between">
              <p className="text-xs font-medium text-amber-800">
                <Badge variant="outline" className="mr-2 bg-amber-100 border-amber-300 uppercase">EDIT MODE</Badge>
                Updating Style <strong>{styleNo}</strong>. Submit to record data and notify models.
              </p>
              <Button variant="ghost" size="sm" onClick={() => {
                window.history.pushState({}, '', window.location.origin);
                setEditMode(false);
                setCurrentRound('1');
                setTypeOfSample('');
                setStyleNo('');
                setDescription('');
                setSharedColor('');
                setSharedSize('');
                setSharedFitDate(new Date().toLocaleDateString('en-GB'));
                setAssignments([]);
                setOriginalAssignmentIds([]);
                setOriginalModelEmails([]);
                setOriginalRoundInitiatedIds([]);
                setForceEmailAllInEditMode(false);
                setDeletedAssignmentIds([]);
              }} className="text-amber-700 hover:bg-amber-100">Cancel</Button>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Auth Section */}
      <Card className="border border-slate-200/90 shadow-2xs bg-white rounded-xl">
        <CardContent className="py-3 px-5 flex flex-col md:flex-row items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {user ? (
              <>
                <div className="h-9 w-9 rounded-full bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-700 font-bold text-sm">
                  {user.displayName?.[0] || user.email?.[0] || 'U'}
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-900">Signed in as {user.displayName || 'Authorized Admin'}</p>
                  <p className="text-xs text-slate-500">Sender email: {user.email}</p>
                </div>
              </>
            ) : (
              <>
                <div className="h-9 w-9 rounded-full bg-slate-100 flex items-center justify-center text-slate-500">
                  <Info className="w-4 h-4" />
                </div>
                <p className="text-sm font-semibold text-slate-900">Admin Authentication</p>
              </>
            )}
          </div>
          <div className="flex items-center gap-2">
            {user ? (
              <Button variant="outline" size="sm" onClick={handleLogout} className="h-8 text-xs border-slate-200">Sign Out</Button>
            ) : (
              <div className="flex items-center gap-2">
                <Button onClick={handleLogin} size="sm" className="h-8 px-3 font-medium text-xs">
                  Sign in with Google
                </Button>
                <Button onClick={() => setDomainNoticeOpen(!domainNoticeOpen)} variant="secondary" size="sm" className="h-8 px-3 text-xs">
                  Quick Sign In
                </Button>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Instant Admin Sign In */}
      {domainNoticeOpen && (
        <Card className="border border-slate-200 bg-white shadow-sm rounded-xl transition-all animate-in fade-in slide-in-from-top-2">
          <CardContent className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-900 text-xs flex items-center gap-1.5">
                <User className="w-3.5 h-3.5 text-primary" /> Instant Admin Sign In (No Setup Required)
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setDomainNoticeOpen(false)}
                className="h-6 w-6 p-0 text-slate-500 hover:bg-slate-100 rounded-full"
                aria-label="Close quick sign in"
              >
                ✕
              </Button>
            </div>
            <form onSubmit={handleQuickSignIn} className="flex flex-col sm:flex-row gap-2">
              <Input
                type="email"
                placeholder="admin@example.com"
                value={guestEmailInput}
                onChange={(e) => setGuestEmailInput(e.target.value)}
                className="h-8 text-xs bg-slate-50 border-slate-300 flex-1"
                required
              />
              <Input
                type="text"
                placeholder="Display Name"
                value={guestNameInput}
                onChange={(e) => setGuestNameInput(e.target.value)}
                className="h-8 text-xs bg-slate-50 border-slate-300 w-full sm:w-32"
              />
              <Button type="submit" size="sm" className="h-8 text-xs px-4 shrink-0 font-medium bg-emerald-600 hover:bg-emerald-700 text-white">
                Continue as Admin
              </Button>
            </form>
          </CardContent>
        </Card>
      )}

      <form onSubmit={handleSubmit} className="space-y-4 relative">
        {loadingData && (
          <div className="absolute inset-0 z-50 bg-white/60 backdrop-blur-[1px] flex flex-col items-center justify-center rounded-xl min-h-[400px]">
            <Loader2 className="w-10 h-10 animate-spin text-primary mb-4" />
            <p className="text-slate-600 font-medium animate-pulse">Loading previous round data...</p>
          </div>
        )}

        {/* Clear Edit Mode Status Banner */}
        {editMode && (
          <div className="p-4 bg-indigo-50/90 border-2 border-indigo-200 rounded-xl text-indigo-950 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-xs">
            <div className="space-y-1">
              <div className="flex items-center gap-2 font-bold text-sm text-indigo-900">
                <span className="p-1 rounded-md bg-indigo-200 text-indigo-800">
                  <Pencil className="w-3.5 h-3.5" />
                </span>
                <span>Editing Existing Submission: Style {styleNo || existingSubmissionId} (Round {currentRound})</span>
              </div>
              <p className="text-xs text-indigo-700 leading-relaxed">
                When you initiate a new round (or add a new model), <strong>all models listed for Round {currentRound} will automatically receive the Round {currentRound} email</strong> with their feedback link.
              </p>
              <div className="flex flex-wrap items-center gap-3 pt-0.5">
                {assignments.some(a => a.modelId && shouldSendEmailForAssignment(a)) && (
                  <p className="text-xs font-semibold text-emerald-800 bg-emerald-100/90 border border-emerald-300 rounded-md px-2.5 py-1 w-fit">
                    {assignments.filter(a => a.modelId && shouldSendEmailForAssignment(a)).length} model(s) will receive the Round {currentRound} mail when you save.
                  </p>
                )}
                {assignments.some(a => a.modelId && originalRoundInitiatedIds.includes(a.id)) && (
                  <label className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-900 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={forceEmailAllInEditMode}
                      onChange={e => setForceEmailAllInEditMode(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-indigo-400 text-indigo-600 focus:ring-indigo-500"
                    />
                    Also re-send Round {currentRound} email to already-emailed models
                  </label>
                )}
              </div>
            </div>
            <Button 
              type="button" 
              variant="outline" 
              size="sm" 
              className="h-8 text-xs bg-white text-slate-700 border-indigo-300 hover:bg-indigo-100 hover:text-indigo-900 font-medium shrink-0 shadow-2xs"
              onClick={() => {
                const url = new URL(window.location.href);
                url.searchParams.delete('mode');
                url.searchParams.delete('submissionId');
                url.searchParams.delete('round');
                window.history.pushState({}, '', url);
                window.location.href = window.location.pathname;
              }}
            >
              Exit Edit Mode
            </Button>
          </div>
        )}

        {/* Unified Style & Sample Specifications Card */}
        <Card className="border border-slate-300/90 shadow-xs rounded-xl overflow-hidden bg-white">
          <CardHeader className="py-3 px-6 bg-[#3b3437] border-b border-[#2c2629]">
            <CardTitle className="text-sm font-semibold text-white tracking-tight">
              Style &amp; Sample Specifications
            </CardTitle>
            <CardDescription className="text-xs text-[#f3d4d7]">
              Enter garment details and fit evaluation instructions for this sample request.
            </CardDescription>
          </CardHeader>
          <CardContent className="p-6 space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-slate-700">
                  Type of Sample <span className="text-destructive ml-0.5">*</span>
                </Label>
                <Input
                  placeholder="e.g. Proto / Fit / PPS / Long Sleeve T-Shirt"
                  value={typeOfSample}
                  onChange={e => setTypeOfSample(e.target.value)}
                  className="h-10 text-sm bg-white border-slate-200 focus-visible:border-indigo-500 placeholder:text-slate-400/60 placeholder:font-normal placeholder:text-xs"
                  required
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-xs font-semibold text-slate-700">
                    Style Number <span className="text-destructive ml-0.5">*</span>
                  </Label>
                  {styleNo && !editMode && (
                    <span className="text-[11px] text-slate-500">
                      Sheet Tab: <strong className="text-indigo-700">{getSeriesFromStyleNumber(styleNo) || 'General'}</strong>
                    </span>
                  )}
                </div>
                <Input
                  placeholder="e.g. AT-101 (Active wear), LW-101 (LW), SW-101 (SW)"
                  value={styleNo}
                  onChange={e => setStyleNo(e.target.value)}
                  readOnly={editMode}
                  className={`h-10 text-sm font-mono bg-white border-slate-200 focus-visible:border-indigo-500 placeholder:font-sans placeholder:text-slate-400/60 placeholder:font-normal placeholder:text-xs ${editMode ? 'bg-slate-50 text-slate-600 font-semibold' : ''}`}
                  required
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-semibold text-slate-700">
                Instructions / Description <span className="text-destructive ml-0.5">*</span>
              </Label>
              <textarea
                rows={3}
                placeholder="Enter specific fit instructions, fabric notes, or measurement checks..."
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 placeholder:text-slate-400/60 placeholder:font-normal placeholder:text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/20 focus-visible:border-indigo-500 transition-colors resize-none"
                value={description}
                onChange={e => setDescription(e.target.value)}
                required
              />
            </div>
          </CardContent>
        </Card>

        {/* Sample Garment Photo / Attachment Card */}
        <Card className="border border-slate-300/90 shadow-xs rounded-xl overflow-hidden bg-white">
          <CardHeader className="py-2.5 px-5 bg-[#3b3437] border-b border-[#2c2629] flex flex-row items-center justify-between">
            <CardTitle className="text-sm font-semibold text-white flex items-center gap-2 tracking-tight">
              <Camera className="w-4 h-4 text-[#efa4a9]" />
              Sample Garment Photo / Attachment
            </CardTitle>
            {samplePhotoUrl && (
              <Badge variant="outline" className="bg-emerald-500/20 text-emerald-100 border-emerald-400/40 gap-1 text-[11px]">
                <Check className="w-3 h-3" /> Attached {samplePhotoSizeKb ? `(${samplePhotoSizeKb} KB)` : ''}
              </Badge>
            )}
          </CardHeader>
          <CardContent className="p-3.5 sm:px-5">
            {/* Native file inputs for Camera and Gallery (sr-only ensures native OS mobile camera/gallery triggers) */}
            <input
              id="admin-sample-camera-input"
              type="file"
              ref={cameraInputRef}
              accept="image/*"
              capture="environment"
              className="sr-only"
              style={{ position: 'absolute', width: '1px', height: '1px', opacity: 0, pointerEvents: 'none' }}
              onChange={handleImageFileSelect}
            />
            <input
              id="admin-sample-gallery-input"
              type="file"
              ref={galleryInputRef}
              accept="image/*"
              className="sr-only"
              style={{ position: 'absolute', width: '1px', height: '1px', opacity: 0, pointerEvents: 'none' }}
              onChange={handleImageFileSelect}
            />

            {samplePhotoUrl ? (
              <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3 p-3 rounded-lg border border-indigo-100 bg-indigo-50/20">
                <div 
                  onClick={() => setPreviewPhotoModalOpen(true)}
                  className="relative group rounded-lg overflow-hidden border border-slate-200 bg-white h-16 w-16 shrink-0 cursor-pointer shadow-2xs hover:shadow-sm transition-all flex items-center justify-center"
                >
                  <img 
                    src={samplePhotoUrl} 
                    alt="Sample garment preview" 
                    className="h-full w-full object-cover object-center group-hover:scale-105 transition-transform duration-200"
                  />
                  <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white">
                    <ZoomIn className="w-4 h-4" />
                  </div>
                </div>

                <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 w-full">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-xs font-semibold text-slate-800 truncate">Garment Sample Photo Ready</span>
                    {samplePhotoSizeKb > 0 && (
                      <span className="text-[11px] text-slate-500 tabular-nums shrink-0">
                        ({samplePhotoSizeKb} KB)
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 text-xs gap-1.5 bg-white hover:bg-slate-50 px-2.5"
                      onClick={() => setPreviewPhotoModalOpen(true)}
                    >
                      <ZoomIn className="w-3.5 h-3.5 text-indigo-600" />
                      Preview
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 text-xs gap-1.5 bg-white hover:bg-slate-50 px-2.5"
                      onClick={() => galleryInputRef.current?.click()}
                      disabled={isCompressingSample}
                    >
                      <ImageIcon className="w-3.5 h-3.5 text-slate-600" />
                      Replace
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-8 text-xs text-destructive hover:bg-destructive/10 gap-1 px-2"
                      onClick={handleRemoveSamplePhoto}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Remove
                    </Button>
                  </div>
                </div>
              </div>
            ) : (
              <div 
                className="border border-dashed border-slate-300 hover:border-indigo-400 rounded-lg px-4 py-3 transition-all bg-slate-50/60 hover:bg-indigo-50/15 cursor-pointer flex flex-col sm:flex-row items-center justify-between gap-3"
                onClick={() => galleryInputRef.current?.click()}
                onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const file = e.dataTransfer.files?.[0];
                  if (file && file.type.startsWith('image/')) {
                    const fakeEvent = { target: { files: [file] } } as any;
                    handleImageFileSelect(fakeEvent);
                  } else {
                    toast.error("Please drop an image file");
                  }
                }}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                    <UploadCloud className="w-4 h-4" />
                  </div>
                  <div className="text-left min-w-0">
                    <h4 className="text-xs font-semibold text-slate-800">
                      {isCompressingSample ? "Compressing & Optimizing Photo..." : "Add Sample Garment Photo"}
                    </h4>
                    <p className="text-[11px] text-slate-500">
                      Drop image here, take a live photo, or choose from files
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
                  <label
                    htmlFor="admin-sample-camera-input"
                    className="inline-flex items-center justify-center h-8 px-3 text-xs font-semibold gap-1.5 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white shadow-2xs cursor-pointer active:scale-95 transition-transform select-none whitespace-nowrap"
                    onClick={() => {
                      try { cameraInputRef.current?.click(); } catch (_) {}
                    }}
                  >
                    <Camera className="w-3.5 h-3.5" />
                    Take Photo
                  </label>
                  <label
                    htmlFor="admin-sample-gallery-input"
                    className="inline-flex items-center justify-center h-8 px-3 text-xs font-semibold gap-1.5 rounded-md bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 shadow-2xs cursor-pointer active:scale-95 transition-transform select-none whitespace-nowrap"
                    onClick={() => {
                      try { galleryInputRef.current?.click(); } catch (_) {}
                    }}
                  >
                    <ImageIcon className="w-3.5 h-3.5 text-slate-600" />
                    Gallery / Files
                  </label>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

      {/* Assignment Section - Show model selector always */}
      <div className="space-y-4 pt-1">
        <Card className="border border-slate-300/90 shadow-xs rounded-xl overflow-hidden bg-white">
          <CardHeader className="py-2.5 px-5 bg-[#3b3437] border-b border-[#2c2629]">
            <CardTitle className="text-sm font-semibold text-white flex items-center gap-2 tracking-tight">
              <User className="w-4 h-4 text-[#efa4a9]" />
              {editMode ? `Add Models for Round ${currentRound}` : 'Select Models for Assignment'}
            </CardTitle>
          </CardHeader>
          <CardContent className="px-5 py-3.5">
            {loadingModels ? (
              <div className="flex items-center gap-2 py-1.5">
                <Loader2 className="w-3 h-3 animate-spin text-slate-400" />
                <span className="text-[11px] text-slate-400 font-medium">Fetching model pool...</span>
              </div>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {modelPool.map(model => {
                  const isSelected = assignments.some(a => a.modelId === model.id);
                  return (
                    <button
                      key={model.id}
                      type="button"
                      onClick={() => toggleModelSelection(model)}
                      className={`px-2.5 py-1 rounded-full text-xs font-medium transition-all border flex items-center gap-1 ${
                        isSelected 
                          ? 'bg-indigo-600 text-white border-indigo-700 shadow-2xs' 
                          : 'bg-slate-50/70 text-slate-700 border-slate-200 hover:border-indigo-400 hover:text-indigo-600 hover:bg-white'
                      }`}
                    >
                      {model.name}
                      {isSelected && <Plus className="w-3 h-3 rotate-45" />}
                    </button>
                  );
                })}
                {modelPool.length === 0 && (
                  <p className="text-xs text-slate-400 italic">No models available. Add them in the Models Tab.</p>
                )}
              </div>
            )}
          </CardContent>
        </Card>

          <div className="flex items-center justify-between px-1">
            <h3 className="text-base font-semibold text-slate-800">
              {editMode ? `Round ${currentRound} Details` : 'Model Details & Assignments'}
            </h3>
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-indigo-700 tabular-nums">
                {assignments.filter(a => a.modelId).length} Models Assigned
              </span>
            </div>
          </div>

          {assignments.length > 0 && (
            <Card className="border border-slate-300/90 shadow-xs rounded-xl overflow-hidden bg-white">
              <CardHeader className="py-2.5 px-5 bg-[#3b3437] border-b border-[#2c2629] flex flex-row items-center justify-between">
                <CardTitle className="text-sm font-semibold text-white flex items-center gap-2 tracking-tight">
                  <RefreshCw className="w-3.5 h-3.5 text-[#efa4a9]" />
                  Default Details
                </CardTitle>
              </CardHeader>
              <CardContent className="px-5 py-3.5">
                <div className="grid gap-4 md:grid-cols-2">
                  <div className="space-y-1.5">
                    <div className="flex justify-between items-center">
                      <Label className="text-[11px] uppercase tracking-wider font-semibold text-slate-600">Default Color</Label>
                      <button 
                        type="button" 
                        onClick={() => setAssignments(prev => prev.map(a => ({ ...a, color: sharedColor })))}
                        className="text-[11px] font-semibold text-indigo-600 hover:underline"
                      >
                        Apply to All
                      </button>
                    </div>
                    <Input 
                      placeholder="e.g. Navy" 
                      value={sharedColor} 
                      onChange={e => setSharedColor(e.target.value)}
                      className="h-9 text-sm bg-white border-indigo-200/80 focus-visible:border-indigo-500"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex justify-between items-center">
                      <Label className="text-[11px] uppercase tracking-wider font-semibold text-slate-600">Default Size</Label>
                      <button 
                        type="button" 
                        onClick={() => setAssignments(prev => prev.map(a => ({ ...a, size: sharedSize })))}
                        className="text-[11px] font-semibold text-indigo-600 hover:underline"
                      >
                        Apply to All
                      </button>
                    </div>
                    <Input 
                      placeholder="e.g. Medium" 
                      value={sharedSize} 
                      onChange={e => setSharedSize(e.target.value)}
                      className="h-9 text-sm bg-white border-indigo-200/80 focus-visible:border-indigo-500"
                    />
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          <div className="space-y-3">
            {assignments.length > 0 ? (
              <Card className="shadow-sm border-slate-200 overflow-hidden">
                <Table>
                  <TableHeader className="bg-slate-50/50">
                    <TableRow>
                      <TableHead className="font-bold text-[10px] uppercase tracking-wider text-slate-500 py-3 pl-6">Model Info</TableHead>
                      <TableHead className="font-bold text-[10px] uppercase tracking-wider text-slate-500 py-3">
                        {editMode ? "Date Given" : "Date"}
                      </TableHead>
                      <TableHead className="font-bold text-[10px] uppercase tracking-wider text-slate-500 py-3">
                        {editMode ? `Round ${currentRound} Color` : "Color"}
                      </TableHead>
                      <TableHead className="font-bold text-[10px] uppercase tracking-wider text-slate-500 py-3">Size</TableHead>
                      {!editMode && <TableHead className="w-10 py-3"></TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {assignments.map((row) => (
                      <TableRow key={row.id} className={`${!row.modelId ? 'hidden' : ''} hover:bg-slate-50/30 transition-colors`}>
                        <TableCell className="py-4 pl-6">
                          <div className="flex flex-col">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-bold text-slate-900">{row.modelName || 'Unknown Model'}</span>
                              {editMode && shouldSendEmailForAssignment(row) && (
                                <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-300 text-[10px] px-1.5 py-0 h-4 font-semibold">
                                  {isNewAssignmentInEditMode(row) ? `New • R${currentRound} Mail` : `R${currentRound} Mail`}
                                </Badge>
                              )}
                            </div>
                            <span className="text-[10px] text-slate-400">{row.modelEmail}</span>
                          </div>
                        </TableCell>
                        <TableCell className="py-4">
                          <Input 
                            value={row.givenForFitDate} 
                            onChange={e => {
                              const newAss = assignments.map(a => a.id === row.id ? { ...a, givenForFitDate: e.target.value } : a);
                              setAssignments(newAss);
                            }}
                            className="border-0 border-b border-slate-100 rounded-none px-0 focus-visible:ring-0 shadow-none focus-visible:border-indigo-500 h-8 bg-transparent text-sm w-32"
                          />
                        </TableCell>
                        <TableCell className="py-4">
                          <div className="space-y-1">
                            <Input 
                              value={row.color} 
                              onChange={e => {
                                const newAss = assignments.map(a => a.id === row.id ? { ...a, color: e.target.value } : a);
                                setAssignments(newAss);
                              }}
                              className="border-0 border-b border-indigo-200 rounded-none px-0 focus-visible:ring-0 shadow-none focus-visible:border-indigo-500 h-8 bg-transparent text-sm font-bold text-slate-900 w-32"
                            />
                            {editMode && currentRound !== '1' && row.round1Data?.color && (
                              <p className="text-[9px] text-slate-400 italic">R1: {row.round1Data.color}</p>
                            )}
                            {editMode && currentRound === '3' && row.round2Data?.color && (
                              <p className="text-[9px] text-slate-400 italic">R2: {row.round2Data.color}</p>
                            )}
                            {editMode && currentRound === '4' && row.round3Data?.color && (
                              <p className="text-[9px] text-slate-400 italic">R3: {row.round3Data.color}</p>
                            )}
                            {editMode && currentRound === '5' && row.round4Data?.color && (
                              <p className="text-[9px] text-slate-400 italic">R4: {row.round4Data.color}</p>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="py-4">
                          <Input 
                            value={row.size} 
                            onChange={e => {
                              const newAss = assignments.map(a => a.id === row.id ? { ...a, size: e.target.value } : a);
                              setAssignments(newAss);
                            }}
                            className="border-0 border-b border-indigo-200 rounded-none px-0 focus-visible:ring-0 shadow-none focus-visible:border-indigo-500 h-8 bg-transparent text-sm font-bold text-slate-900 w-24"
                          />
                        </TableCell>
                      <TableCell className="py-4 pr-4 text-right">
                        <Button 
                          type="button" 
                          variant="ghost" 
                          size="icon"
                          onClick={() => {
                            const model = modelPool.find(m => m.id === row.modelId);
                            if (model) toggleModelSelection(model);
                          }}
                          className="h-8 w-8 text-slate-300 hover:text-destructive"
                        >
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Card>
            ) : (
              <div className="text-center py-8 border-2 border-dashed rounded-xl bg-slate-50/50">
                <User className="w-8 h-8 text-slate-200 mx-auto mb-2" />
                <p className="text-xs text-slate-400">Please select models above to begin assignment.</p>
              </div>
            )}
          </div>
        </div>

        {/* Action Buttons Footer */}
        <div className="flex justify-between items-center pt-4 px-1">
          {!editMode ? (
            showConfirmClear ? (
              <div className="flex items-center gap-2">
                <Button 
                  type="button" 
                  variant="destructive" 
                  size="sm"
                  onClick={() => {
                    setTypeOfSample('');
                    setStyleNo('');
                    setDescription('');
                    setSharedColor('');
                    setSharedSize('');
                    setSharedFitDate(new Date().toLocaleDateString('en-GB'));
                    setAssignments([]);
                    setShowConfirmClear(false);
                  }}
                  className="h-9 px-3 text-xs"
                >
                  Confirm Clear
                </Button>
                <Button 
                  type="button" 
                  variant="ghost" 
                  size="sm"
                  onClick={() => setShowConfirmClear(false)}
                  className="h-9 px-3 text-xs text-slate-500 hover:text-slate-700"
                >
                  Cancel
                </Button>
              </div>
            ) : (
              <Button 
                type="button" 
                variant="outline" 
                onClick={() => {
                  setShowConfirmClear(true);
                  setTimeout(() => setShowConfirmClear(false), 4000);
                }}
                className="h-10 text-xs text-slate-600 border-slate-200 hover:bg-slate-100"
              >
                Clear Form
              </Button>
            )
          ) : <div />}

          <Button type="submit" size="lg" className="px-7 h-10 text-sm font-semibold shadow-xs" disabled={submitting}>
            {submitting ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                {editMode ? 'Saving Changes...' : 'Submitting...'}
              </>
            ) : (
              editMode
                ? (assignments.filter(a => a.modelId && shouldSendEmailForAssignment(a)).length > 0
                    ? `Save & Send Round ${currentRound} Mail (${assignments.filter(a => a.modelId && shouldSendEmailForAssignment(a)).length} Model${assignments.filter(a => a.modelId && shouldSendEmailForAssignment(a)).length > 1 ? 's' : ''})`
                    : 'Save & Update Submission (No Re-email)')
                : 'Submit Fit Request'
            )}
          </Button>
        </div>
      </form>

      {/* Lightbox / Full Size Zoom Dialog for Sample Photo */}
      <Dialog open={previewPhotoModalOpen} onOpenChange={setPreviewPhotoModalOpen}>
        <DialogContent className="max-w-3xl p-4 sm:p-6 bg-white rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-semibold flex items-center gap-2">
              <Camera className="w-5 h-5 text-indigo-600" />
              Sample Garment Photo Preview
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-500">
              Style: {styleNo || 'Sample'} {typeOfSample ? `• ${typeOfSample}` : ''}
            </DialogDescription>
          </DialogHeader>
          <div className="mt-2 flex items-center justify-center bg-slate-900 rounded-xl overflow-hidden max-h-[70vh] p-2">
            {samplePhotoUrl && (
              <img 
                src={samplePhotoUrl} 
                alt="Full size garment sample" 
                className="max-h-[65vh] w-auto max-w-full object-contain rounded-lg"
              />
            )}
          </div>
          <div className="flex justify-between items-center pt-2">
            <span className="text-xs text-slate-500">
              {samplePhotoSizeKb ? `Size: ${samplePhotoSizeKb} KB (Optimized)` : ''}
            </span>
            <Button size="sm" variant="outline" onClick={() => setPreviewPhotoModalOpen(false)}>
              Close
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
