/**
 * Service to handle Google Sheets integration & Apps Script email triggers.
 * Connects to Google Apps Script Web App to store fit request & feedback data.
 */

export const DEFAULT_SHEET_ID = "1ItCgnXRothgSUuZA4QdgLu8ElJYRg8ePpQXksvv0P_4";
export const DEFAULT_WEBHOOK_URL = "https://script.google.com/macros/s/AKfycbxmEJxC1zcPMO6SUVQGWXf4n_xOl_ImJmGxl_K7WS1ZWe_u7YikZOo_pDz1Kd-i_4DG/exec";

/**
 * Cleanly extracts a 44-character Google Sheet ID from any full URL or string.
 */
export function extractSheetId(input?: string): string {
  if (!input) return DEFAULT_SHEET_ID;
  const match = input.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (match && match[1]) {
    return match[1];
  }
  const clean = input.trim();
  if (/^[a-zA-Z0-9-_]{20,}$/.test(clean)) {
    return clean;
  }
  return DEFAULT_SHEET_ID;
}

export function getActiveWebhookUrl(): string {
  try {
    const saved = localStorage.getItem("custom_webhook_url") || localStorage.getItem("custom_sheets_webhook_url");
    if (saved && saved.trim().startsWith("https://script.google.com/")) {
      return saved.trim();
    }
  } catch (_) {}

  const envWebhook = import.meta.env.VITE_GOOGLE_SHEETS_WEBHOOK_URL;
  if (envWebhook && envWebhook.trim().length > 15) {
    return envWebhook.trim();
  }
  return DEFAULT_WEBHOOK_URL;
}

export function setActiveWebhookUrl(url: string) {
  try {
    if (url) {
      localStorage.setItem("custom_webhook_url", url.trim());
      localStorage.setItem("custom_sheets_webhook_url", url.trim());
    } else {
      localStorage.removeItem("custom_webhook_url");
      localStorage.removeItem("custom_sheets_webhook_url");
    }
  } catch (_) {}
}

export function getActiveSheetId(): string {
  try {
    const saved = localStorage.getItem("custom_sheet_id");
    if (saved && saved.trim().length > 5) {
      return extractSheetId(saved.trim());
    }
  } catch (_) {}

  const envSheetId = import.meta.env.VITE_GOOGLE_SHEET_ID;
  if (envSheetId && envSheetId.trim().length > 5) {
    return extractSheetId(envSheetId.trim());
  }
  return DEFAULT_SHEET_ID;
}

export function setActiveSheetId(id: string) {
  try {
    if (id) {
      localStorage.setItem("custom_sheet_id", extractSheetId(id.trim()));
    } else {
      localStorage.removeItem("custom_sheet_id");
    }
  } catch (_) {}
}

export interface SaveResult {
  success: boolean;
  status?: number;
  error?: string;
  isUnauthorized?: boolean;
  result?: string;
  deleted?: boolean;
  deletedCount?: number;
}

/**
 * Saves or updates a row in Google Sheets and optionally sends an email via Google Apps Script.
 */
export async function saveToGoogleSheets(data: any): Promise<SaveResult> {
  const webhookUrl = getActiveWebhookUrl();
  const cleanSheetId = getActiveSheetId();
  const fullSheetUrl = `https://docs.google.com/spreadsheets/d/${cleanSheetId}/edit`;

  const payload = {
    ...data,
    webhookUrl: webhookUrl,
    sheetId: cleanSheetId,
    spreadsheetId: cleanSheetId,
    sheet_id: cleanSheetId,
    sheetUrl: fullSheetUrl,
    spreadsheetUrl: fullSheetUrl,
    url: fullSheetUrl,
    timestamp: new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
  };

  console.log("[SheetsService] Sending payload to Webhook:", webhookUrl);
  console.log("[SheetsService] Sheet Target ID:", cleanSheetId);

  // 1. Try via Express server proxy FIRST (bypasses browser CORS & gives detailed diagnostics)
  try {
    const apiRes = await fetch("/api/google-sheets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const resJson = await apiRes.json().catch(() => null);

    if (apiRes.ok && resJson && resJson.success) {
      console.log("[SheetsService] Proxy sync successful:", resJson.result);
      return {
        success: true,
        status: 200,
        result: resJson.result,
        deleted: resJson.deleted === true,
        deletedCount: typeof resJson.deletedCount === "number" ? resJson.deletedCount : undefined,
      };
    }

    if (apiRes.status === 401 || (resJson && resJson.status === 401)) {
      const errMsg = resJson?.error || "Google Apps Script 401 Unauthorized: 'Who has access' must be set to 'Anyone' in Manage Deployments.";
      console.warn("[SheetsService] Proxy returned 401 Unauthorized:", errMsg);
      return { success: false, status: 401, error: errMsg, isUnauthorized: true };
    }

    if (resJson && !resJson.success) {
      console.warn("[SheetsService] Proxy reported error:", resJson.error);
      return { success: false, status: apiRes.status, error: resJson.error };
    }
  } catch (proxyError: any) {
    console.warn("[SheetsService] Server proxy unavailable, falling back to direct browser fetch:", proxyError.message);
  }

  // 2. Direct client-side fetch fallback
  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain;charset=utf-8",
      },
      body: JSON.stringify(payload),
      redirect: "follow",
    });

    const responseText = await response.text();

    if (response.status === 401 || response.url.includes("accounts.google.com") || responseText.includes("ServiceLogin")) {
      return {
        success: false,
        status: 401,
        isUnauthorized: true,
        error: "Google Apps Script 401 Unauthorized: The Web App requires login. Please set 'Who has access' to 'Anyone' in Apps Script Deployments.",
      };
    }

    if (response.ok || responseText.includes("Success")) {
      let deleted = false;
      let deletedCount: number | undefined;
      try {
        const parsed = JSON.parse(responseText);
        if (parsed && parsed.deleted === true) deleted = true;
        if (parsed && typeof parsed.deletedCount === "number") deletedCount = parsed.deletedCount;
      } catch (_) {}
      return { success: true, status: response.status, result: responseText, deleted, deletedCount };
    }

    if (responseText.startsWith("Error:")) {
      return { success: false, status: response.status, error: responseText };
    }

    return {
      success: false,
      status: response.status,
      error: `Google Apps Script returned status ${response.status}: ${responseText.slice(0, 100)}`,
    };
  } catch (directError: any) {
    console.error("[SheetsService] Direct fetch error:", directError);
    // CORS errors usually happen when Google redirects to accounts.google.com (401)
    return {
      success: false,
      status: 401,
      isUnauthorized: true,
      error: "Google Apps Script connection blocked (CORS / 401). In Google Sheet > Extensions > Apps Script > Deploy > Manage Deployments > change 'Who has access' to 'Anyone'.",
    };
  }
}

/**
 * Tests the connection to the Google Apps Script Webhook.
 */
export async function testGoogleSheetsConnection(
  webhookUrlOverride?: string,
  sheetIdOverride?: string
): Promise<{
  success: boolean;
  status?: number;
  type?: string;
  error?: string;
  message?: string;
  scriptVersion?: string;
  instructions?: string[];
  responsePreview?: string;
}> {
  const webhookUrl = (webhookUrlOverride || getActiveWebhookUrl()).trim();
  const sheetId = (sheetIdOverride || getActiveSheetId()).trim();

  try {
    const res = await fetch("/api/test-sheets-connection", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ webhookUrl, sheetId }),
    });

    const data = await res.json();
    return data;
  } catch (err: any) {
    console.warn("API test endpoint failed, trying direct ping:", err);
    try {
      const direct = await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ type: "PING_TEST", sheetId, test: true }),
      });
      const text = await direct.text();
      if (direct.url.includes("accounts.google.com") || text.includes("ServiceLogin")) {
        return {
          success: false,
          status: 401,
          type: "UNAUTHORIZED_DOMAIN",
          error: "Google Apps Script requires Google Login (401 Unauthorized)",
          message: "Under 'Who has access', the script must be set to 'Anyone'.",
          instructions: [
            "1. Open your Google Sheet > Extensions > Apps Script",
            "2. Click Deploy > Manage Deployments",
            "3. Click the Pencil (Edit) icon next to the active deployment",
            "4. Change 'Who has access' from 'Only myself' to 'Anyone'",
            "5. Click Deploy and authorize if prompted",
          ],
        };
      }
      let scriptVersion: string | undefined = undefined;
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed.version === "string") scriptVersion = parsed.version;
      } catch (_) {}
      return {
        success: direct.ok,
        status: direct.status,
        scriptVersion,
        message: direct.ok ? "Connected to Google Apps Script successfully!" : text,
      };
    } catch (e: any) {
      return {
        success: false,
        error: e.message || "Failed to reach Google Apps Script Webhook URL.",
        message: "Network request blocked or URL unreachable. Make sure 'Who has access' is 'Anyone'.",
      };
    }
  }
}

/**
 * Syncs an entire submission (with all its assignments and rounds) from Supabase/Firestore to Google Sheets.
 */
export async function syncFullSubmissionToGoogleSheets(
  submission: any,
  round: string = "1",
  triggerEmail: boolean = false
): Promise<{ success: boolean; syncedCount: number; errors: string[] }> {
  if (!submission || !submission.assignments || submission.assignments.length === 0) {
    return { success: false, syncedCount: 0, errors: ["No assignments found for this style."] };
  }

  let syncedCount = 0;
  const errors: string[] = [];
  const assignments = submission.assignments;

  for (const a of assignments) {
    const r1 = a.round1 || {};
    const r2 = a.round2 || {};
    const r3 = a.round3 || {};
    const r4 = a.round4 || {};
    const r5 = a.round5 || {};

    let appBaseUrl = window.location.origin;
    const envAppUrl = import.meta.env.VITE_APP_URL;
    if (envAppUrl && envAppUrl !== "undefined" && envAppUrl.length > 5) {
      appBaseUrl = envAppUrl.replace(/\/$/, "");
    }

    const currentLink = `${appBaseUrl}/?submissionId=${submission.id}&assignmentId=${a.id}&round=${round}`;

    const payload = {
      type: "SYNC_RECORD",
      assignmentId: a.id,
      submissionId: submission.id,
      modelName: a.model_name || a.modelName,
      modelEmail: a.model_email || a.modelEmail,
      email: a.model_email || a.modelEmail,
      recipientEmail: a.model_email || a.modelEmail,
      sampleType: submission.type_of_sample || submission.sampleType,
      styleNo: submission.style_number || submission.styleNo,
      description: submission.description,
      size: a.size,
      color: a.color,
      round: String(round),
      "B": a.model_name || a.modelName || "",
      "C": submission.type_of_sample || submission.sampleType || "",
      "D": submission.style_number || submission.styleNo || "",
      "E": submission.description || "",
      "F": a.size || "",
      // Round 1
      "G": r1.color || a.color || "",
      "H": r1.given_for_fit_date || a.given_for_fit_date || "",
      "I": r1.received_date || r1.fit_date || "",
      "J": r1.comments_received_date || "",
      "K": r1.before_wash || "",
      "L": r1.after_wash || "",
      "M": r1.fabric_trims || "",
      // Round 2
      "O": r2.color || "",
      "P": r2.given_for_fit_date || "",
      "Q": r2.received_date || r2.fit_date || "",
      "R": r2.comments_received_date || "",
      "S": r2.before_wash || "",
      "T": r2.after_wash || "",
      "U": r2.fabric_trims || "",
      // Round 3
      "W": r3.color || "",
      "X": r3.given_for_fit_date || "",
      "Y": r3.received_date || r3.fit_date || "",
      "Z": r3.comments_received_date || "",
      "AA": r3.before_wash || "",
      "AB": r3.after_wash || "",
      "AC": r3.fabric_trims || "",
      // Round 4
      "AE": r4.color || "",
      "AF": r4.given_for_fit_date || "",
      "AG": r4.received_date || r4.fit_date || "",
      "AH": r4.comments_received_date || "",
      "AI": r4.before_wash || "",
      "AJ": r4.after_wash || "",
      "AK": r4.fabric_trims || "",
      // Round 5
      "AM": r5.color || "",
      "AN": r5.given_for_fit_date || "",
      "AO": r5.received_date || r5.fit_date || "",
      "AP": r5.comments_received_date || "",
      "AQ": r5.before_wash || "",
      "AR": r5.after_wash || "",
      "AS": r5.fabric_trims || "",
      samplePhoto: submission.sample_photo_url || submission.sample_photo || "",
      samplePhotoUrl: submission.sample_photo_url || submission.sample_photo || "",
      sample_photo_url: submission.sample_photo_url || submission.sample_photo || "",
      samplePhotoBase64: (submission.sample_photo_url && submission.sample_photo_url.startsWith('data:image')) ? submission.sample_photo_url : "",
      // Designer Sample Photo: ONLY Column BI for Round 1!
      "BI": submission.sample_photo_url || submission.sample_photo || "",
      // Model Fit Photos per round (only for rounds that actually have attachments):
      "BJ": r1.fit_photo_url || (r1.fit_photos && r1.fit_photos[0]?.url) || a.fit_photo_url || "",
      ...(r2.fit_photo_url || (r2.fit_photos && r2.fit_photos[0]?.url) ? {
        "BK": submission.sample_photo_url || submission.sample_photo || "",
        "BL": r2.fit_photo_url || (r2.fit_photos && r2.fit_photos[0]?.url) || ""
      } : {}),
      ...(r3.fit_photo_url || (r3.fit_photos && r3.fit_photos[0]?.url) ? {
        "BM": submission.sample_photo_url || submission.sample_photo || "",
        "BN": r3.fit_photo_url || (r3.fit_photos && r3.fit_photos[0]?.url) || ""
      } : {}),
      ...(r4.fit_photo_url || (r4.fit_photos && r4.fit_photos[0]?.url) ? {
        "BO": submission.sample_photo_url || submission.sample_photo || "",
        "BP": r4.fit_photo_url || (r4.fit_photos && r4.fit_photos[0]?.url) || ""
      } : {}),
      ...(r5.fit_photo_url || (r5.fit_photos && r5.fit_photos[0]?.url) ? {
        "BQ": submission.sample_photo_url || submission.sample_photo || "",
        "BR": r5.fit_photo_url || (r5.fit_photos && r5.fit_photos[0]?.url) || ""
      } : {}),
      link: currentLink,
      responseUrl: currentLink,
      tabName: submission.series || "General",
      triggerEmail: triggerEmail,
      senderEmail: submission.submitted_by || "Admin",
      senderName: "Fit Comment System",
      timestamp: new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }),
      "AX": a.id,
    };

    const res = await saveToGoogleSheets(payload);
    if (res.success) {
      syncedCount++;
    } else {
      errors.push(`${a.model_name || a.modelEmail}: ${res.error || "Sync failed"}`);
    }
  }

  return {
    success: errors.length === 0,
    syncedCount,
    errors,
  };
}

export interface ReminderMailParams {
  submissionId: string;
  assignmentId: string;
  modelName: string;
  modelEmail: string;
  styleNo: string;
  sampleType: string;
  size: string;
  color: string;
  description?: string;
  round: '1' | '2' | '3' | '4' | '5';
  reminderMessage: string;
  samplePhotoUrl?: string;
  senderEmail?: string;
  senderName?: string;
}

/**
 * Builds the canonical model feedback URL for a given submission, assignment, and round.
 */
export function buildModelFeedbackLink(
  submissionId: string,
  assignmentId: string,
  round: string,
  samplePhotoUrl?: string
): string {
  let appBaseUrl = typeof window !== "undefined" ? window.location.origin : "";
  const envAppUrl = import.meta.env.VITE_APP_URL;
  if (envAppUrl && envAppUrl !== "undefined" && envAppUrl.length > 5) {
    appBaseUrl = envAppUrl;
  }
  if (appBaseUrl.endsWith("/")) {
    appBaseUrl = appBaseUrl.slice(0, -1);
  }
  const isPermLink =
    samplePhotoUrl &&
    (samplePhotoUrl.includes("googleusercontent.com") ||
      samplePhotoUrl.includes("drive.google.com") ||
      samplePhotoUrl.includes("supabase"));
  const photoParam = isPermLink ? `&samplePhoto=${encodeURIComponent(samplePhotoUrl)}` : "";
  return `${appBaseUrl}/?submissionId=${submissionId}&assignmentId=${assignmentId}&round=${round}${photoParam}`;
}

/**
 * Sends a reminder email to a specific model for rounds R1–R5 via Google Apps Script
 * without altering existing Google Sheet rows.
 */
export async function sendReminderMailToModel(params: ReminderMailParams): Promise<SaveResult> {
  const feedbackLink = buildModelFeedbackLink(
    params.submissionId,
    params.assignmentId,
    params.round,
    params.samplePhotoUrl
  );

  let senderEmail = params.senderEmail || "";
  let senderName = params.senderName || "SOIE Fit System";
  try {
    const saved = localStorage.getItem("app_guest_user");
    if (saved) {
      const parsed = JSON.parse(saved);
      if (!senderEmail && parsed?.email) senderEmail = parsed.email;
      if (parsed?.displayName) senderName = parsed.displayName;
    }
  } catch (_) {}

  const isPermPhoto =
    params.samplePhotoUrl &&
    params.samplePhotoUrl.startsWith("http") &&
    !params.samplePhotoUrl.includes("ais-dev-") &&
    !params.samplePhotoUrl.includes("/uploads/");

  return saveToGoogleSheets({
    type: "SEND_MAIL",
    isReminder: true,
    reminderMessage: params.reminderMessage,
    submissionId: params.submissionId,
    assignmentId: params.assignmentId,
    modelName: params.modelName,
    modelEmail: params.modelEmail,
    email: params.modelEmail,
    recipientEmail: params.modelEmail,
    styleNo: params.styleNo,
    style_number: params.styleNo,
    sampleType: params.sampleType,
    size: params.size || "N/A",
    color: params.color || "N/A",
    description: params.description || "",
    round: params.round,
    link: feedbackLink,
    responseUrl: feedbackLink,
    samplePhotoUrl: isPermPhoto ? params.samplePhotoUrl : "",
    samplePhoto: isPermPhoto ? params.samplePhotoUrl : "",
    senderEmail: senderEmail || undefined,
    senderName,
  });
}

const sheetTabsMemoryCache = new Map<string, string[]>();

/**
 * Discovers the exact tab names present in the configured Google Sheet.
 * Cached per session for instant History loads. Falls back to standard tab names.
 */
export async function getSheetTabNames(sheetIdOverride?: string): Promise<string[]> {
  const sheetId = (sheetIdOverride || getActiveSheetId()).trim();
  const fallbackTabs = ["Active Wear", "Lounge Wear", "Sleep Wear"];
  if (!sheetId) return fallbackTabs;

  const memCached = sheetTabsMemoryCache.get(sheetId);
  if (memCached && memCached.length > 0) return memCached;

  try {
    const ssKey = `sheet_tabs_cache_${sheetId}`;
    const saved = sessionStorage.getItem(ssKey);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) {
        sheetTabsMemoryCache.set(sheetId, parsed);
        return parsed;
      }
    }
  } catch (_) {}

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(`/api/sheet-tabs?sheetId=${encodeURIComponent(sheetId)}`, {
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      const json = await res.json();
      if (json?.success && Array.isArray(json.tabs) && json.tabs.length > 0) {
        sheetTabsMemoryCache.set(sheetId, json.tabs);
        try {
          sessionStorage.setItem(`sheet_tabs_cache_${sheetId}`, JSON.stringify(json.tabs));
        } catch (_) {}
        return json.tabs;
      }
    }
  } catch (_) {}
  return fallbackTabs;
}

/**
 * Deletes a model assignment row from Google Sheets via Apps Script webhook.
 */
export async function deleteRecordFromGoogleSheets(params: {
  assignmentId?: string;
  styleNo: string;
  modelName: string;
  series?: string;
}): Promise<SaveResult> {
  return saveToGoogleSheets({
    type: "DELETE_RECORD",
    assignmentId: params.assignmentId || "",
    styleNo: params.styleNo,
    modelName: params.modelName,
    tabName: params.series || "General",
  });
}
