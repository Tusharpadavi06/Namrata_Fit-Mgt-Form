import express from "express";
import path from "path";
import fs from "fs";
import { createServer as createViteServer } from "vite";

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: "25mb" }));
  app.use(express.urlencoded({ extended: true, limit: "25mb" }));

  // Ensure uploads directory exists
  const uploadsDir = path.join(process.cwd(), "public", "uploads");
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }

  // Serve uploads statically
  app.use("/uploads", express.static(uploadsDir));

  // API Route: Health Check
  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok", timestamp: new Date().toISOString() });
  });

  // API Route: Discover exact tab names from a Google Sheet
  app.get("/api/sheet-tabs", async (req, res) => {
    try {
      const sheetId = String(req.query.sheetId || "").trim();
      if (!/^[a-zA-Z0-9-_]{10,120}$/.test(sheetId)) {
        return res.status(400).json({ success: false, tabs: [], error: "Invalid sheetId" });
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const response = await fetch(`https://docs.google.com/spreadsheets/d/${sheetId}/htmlview`, {
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!response.ok) {
        return res.json({ success: false, tabs: [] });
      }
      const html = await response.text();
      const names = [...html.matchAll(/name:\s*"([^"]+)"/g)].map((m) => m[1].trim()).filter(Boolean);
      const uniqueTabs = Array.from(new Set(names));
      return res.json({ success: uniqueTabs.length > 0, tabs: uniqueTabs });
    } catch (err: any) {
      return res.json({ success: false, tabs: [], error: err?.message || "Failed to discover tabs" });
    }
  });

  // API Route: Upload and Store Photos (Sample reference & Fit attachments)
  app.post("/api/upload-photo", (req, res) => {
    try {
      const { base64, fileName } = req.body;
      if (!base64) {
        return res.status(400).json({ success: false, error: "Base64 image data required" });
      }

      // Extract raw base64 data
      let cleanBase64 = base64;
      let ext = "jpg";
      if (base64.startsWith("data:")) {
        const matches = base64.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
        if (matches && matches.length === 3) {
          ext = matches[1] === "jpeg" ? "jpg" : matches[1];
          cleanBase64 = matches[2];
        }
      }

      const safeName = (fileName || `photo_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`)
        .replace(/[^a-zA-Z0-9._-]/g, "_")
        .replace(/\.[^/.]+$/, "");
      const outputFilename = `${safeName}.${ext}`;
      const filePath = path.join(uploadsDir, outputFilename);

      // Write buffer to file
      const buffer = Buffer.from(cleanBase64, "base64");
      fs.writeFileSync(filePath, buffer);

      // Construct absolute publicly accessible URL (guarantee HTTPS in cloud deployment)
      const host = req.get("x-forwarded-host") || req.get("host") || "localhost:3000";
      const isLocal = host.startsWith("localhost") || host.startsWith("127.0.0.1");
      const proto = (req.get("x-forwarded-proto") === "https" || !isLocal) ? "https" : "http";
      const photoUrl = `${proto}://${host}/uploads/${outputFilename}`;

      console.log(`[API] Photo saved successfully: ${photoUrl} (${Math.round(buffer.length / 1024)} KB)`);

      return res.json({
        success: true,
        url: photoUrl,
        filename: outputFilename,
        sizeKb: Math.round(buffer.length / 1024)
      });
    } catch (err: any) {
      console.error("[API] Failed to upload photo:", err);
      return res.status(500).json({ success: false, error: err.message || "Failed to save photo" });
    }
  });

  // API Route: Test Google Sheets Webhook Connection
  app.post("/api/test-sheets-connection", async (req, res) => {
    try {
      const { webhookUrl, sheetId } = req.body;
      const targetUrl = (webhookUrl || process.env.VITE_GOOGLE_SHEETS_WEBHOOK_URL || "").trim();
      const targetSheetId = (sheetId || process.env.VITE_GOOGLE_SHEET_ID || "").trim();

      if (!targetUrl) {
        return res.status(400).json({
          success: false,
          error: "Webhook URL is missing. Please provide a valid Google Apps Script Web App URL."
        });
      }

      console.log(`[API] Testing Webhook: ${targetUrl} for Sheet: ${targetSheetId}`);

      // Attempt ping to Google Apps Script
      const testPayload = {
        type: "PING_TEST",
        sheetId: targetSheetId,
        timestamp: new Date().toISOString(),
        test: true
      };

      const response = await fetch(targetUrl, {
        method: "POST",
        headers: {
          "Content-Type": "text/plain;charset=utf-8",
        },
        body: JSON.stringify(testPayload),
        redirect: "follow",
      });

      const responseStatus = response.status;
      const responseText = await response.text();
      const finalUrl = response.url;

      console.log(`[API] Webhook test response: ${responseStatus} finalUrl: ${finalUrl} text snippet: ${responseText.slice(0, 150)}`);

      // Check if redirected to Google Accounts login (indicates "Who has access" is not "Anyone")
      if (responseStatus === 401 || finalUrl.includes("accounts.google.com") || responseText.includes("ServiceLogin") || responseText.includes("Sign in - Google Accounts")) {
        return res.json({
          success: false,
          status: 401,
          type: "UNAUTHORIZED_DOMAIN",
          error: "Google Apps Script returned 401 / Google Sign-In redirect.",
          message: "Your Google Apps Script Web App is NOT accessible without login. Under 'Who has access', it must be set to 'Anyone'.",
          instructions: [
            "1. Open your Google Sheet > Extensions > Apps Script",
            "2. Click 'Deploy' > 'Manage Deployments'",
            "3. Click the Pencil (Edit) icon next to your active deployment",
            "4. Change 'Who has access' from 'Only myself' to 'Anyone'",
            "5. Click 'Deploy' and authorize if prompted",
            "6. Copy the Web App URL and test again here!"
          ]
        });
      }

      if (responseStatus === 404 || responseText.includes("Sorry, unable to open the file")) {
        return res.json({
          success: false,
          status: 404,
          type: "NOT_FOUND",
          error: "Google Apps Script not found (404). Please verify your Web App URL.",
          message: "The URL might be invalid or the script deployment was deleted."
        });
      }

      if (response.ok || responseText.includes("Success") || responseText.includes("PING_OK") || responseStatus < 400) {
        let scriptVersion: string | undefined = undefined;
        try {
          const parsed = JSON.parse(responseText);
          if (parsed && typeof parsed.version === "string") {
            scriptVersion = parsed.version;
          }
        } catch (_) {}
        return res.json({
          success: true,
          status: responseStatus,
          scriptVersion,
          message: "Connection successful! Google Apps Script is responding.",
          responsePreview: responseText.slice(0, 200)
        });
      }

      return res.json({
        success: false,
        status: responseStatus,
        error: `Google Apps Script returned status ${responseStatus}: ${responseText.slice(0, 200)}`
      });

    } catch (err: any) {
      console.error("[API] Error testing sheets webhook:", err);
      return res.status(500).json({
        success: false,
        error: err.message || "Failed to reach Google Apps Script webhook"
      });
    }
  });

  // API Route: Proxy Google Sheets & Mail Data Submission
  app.post("/api/google-sheets", async (req, res) => {
    try {
      const payload = req.body;
      const targetUrl = (payload.webhookUrl || process.env.VITE_GOOGLE_SHEETS_WEBHOOK_URL || "").trim();

      if (!targetUrl) {
        return res.status(400).json({
          success: false,
          error: "Webhook URL is missing."
        });
      }

      console.log(`[API] Proxying to Google Apps Script: ${targetUrl} (Style: ${payload.styleNo || payload.style_number}, Assignment: ${payload.assignmentId})`);

      const response = await fetch(targetUrl, {
        method: "POST",
        headers: {
          "Content-Type": "text/plain;charset=utf-8",
        },
        body: JSON.stringify(payload),
        redirect: "follow",
      });

      const responseStatus = response.status;
      const responseText = await response.text();
      const finalUrl = response.url;

      console.log(`[API] Apps script response status: ${responseStatus}, text: ${responseText.slice(0, 150)}`);

      if (responseStatus === 401 || finalUrl.includes("accounts.google.com") || responseText.includes("ServiceLogin")) {
        return res.status(401).json({
          success: false,
          status: 401,
          error: "401 Unauthorized: Google Apps Script Web App requires 'Who has access' to be set to 'Anyone'."
        });
      }

      if (!response.ok && responseStatus >= 400) {
        return res.status(responseStatus).json({
          success: false,
          status: responseStatus,
          error: `Google Apps Script responded with ${responseStatus}: ${responseText.slice(0, 200)}`
        });
      }

      // Check if Apps Script returned an internal error message
      if (responseText.startsWith("Error:")) {
        return res.json({
          success: false,
          error: responseText
        });
      }

      // Parse Apps Script JSON if available to forward directUrl, viewUrl, fileId
      let parsedData: any = null;
      try {
        parsedData = JSON.parse(responseText);
      } catch (_) {}

      if (parsedData && typeof parsedData === "object") {
        return res.json({
          success: parsedData.success !== false,
          status: responseStatus,
          ...parsedData,
          result: responseText.slice(0, 200)
        });
      }

      return res.json({
        success: true,
        status: responseStatus,
        result: responseText.slice(0, 200)
      });

    } catch (err: any) {
      console.error("[API] Error in /api/google-sheets proxy:", err);
      return res.status(500).json({
        success: false,
        error: err.message || "Failed to communicate with Google Apps Script"
      });
    }
  });

  // Vite middleware setup
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
