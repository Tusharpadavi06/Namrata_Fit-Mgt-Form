import { supabase } from './supabase';

export interface CompressedImage {
  dataUrl: string;
  blob: Blob;
  sizeKb: number;
  width: number;
  height: number;
}

/**
 * Compresses an image file using HTML5 canvas.
 * Reduces 10MB mobile camera photos to ~150KB-250KB high-definition JPEGs.
 */
export async function compressImage(
  file: File | Blob,
  maxDimension: number = 1200,
  quality: number = 0.82
): Promise<CompressedImage> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Failed to read image file"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Failed to decode image"));
      img.onload = () => {
        let width = img.width;
        let height = img.height;

        if (width > maxDimension || height > maxDimension) {
          if (width > height) {
            height = Math.round((height * maxDimension) / width);
            width = maxDimension;
          } else {
            width = Math.round((width * maxDimension) / height);
            height = maxDimension;
          }
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error("Canvas context not available"));
          return;
        }

        // Draw with high quality smoothing
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, width, height);

        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        canvas.toBlob(
          (blob) => {
            if (!blob) {
              reject(new Error("Canvas toBlob failed"));
              return;
            }
            resolve({
              dataUrl,
              blob,
              sizeKb: Math.round(blob.size / 1024),
              width,
              height
            });
          },
          'image/jpeg',
          quality
        );
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Robust photo extractor that parses Google Sheet formulas, Google Drive links,
 * base64 data URLs, and standard image URLs.
 * Ensures Google Drive files are returned as direct CDN images: https://lh3.googleusercontent.com/d/<fileId>
 */
export function extractPhotoUrl(source: any): string {
  if (!source) return '';

  let rawStr = '';
  if (typeof source === 'string') {
    rawStr = source.trim();
  } else if (Array.isArray(source) && source.length > 0) {
    const first = source[0];
    if (typeof first === 'string') rawStr = first.trim();
    else if (first && typeof first.url === 'string') rawStr = first.url.trim();
    else if (first && typeof first.dataUrl === 'string') rawStr = first.dataUrl.trim();
    else if (first && typeof first.sample_photo_url === 'string') rawStr = first.sample_photo_url.trim();
  } else if (typeof source === 'object' && source !== null) {
    if (typeof source.url === 'string') rawStr = source.url.trim();
    else if (typeof source.dataUrl === 'string') rawStr = source.dataUrl.trim();
    else if (typeof source.sample_photo_url === 'string') rawStr = source.sample_photo_url.trim();
    else if (typeof source.fit_photo_url === 'string') rawStr = source.fit_photo_url.trim();
  }

  if (!rawStr || rawStr.length < 5) return '';

  // 1. If it's a data URL, return as-is
  if (rawStr.startsWith('data:image/')) return rawStr;

  // 2. If it's inside an IMAGE formula, e.g. IMAGE("https://...", 1), extract that direct image link
  const imageFormulaMatch = rawStr.match(/IMAGE\s*\(\s*["']([^"']+)["']/i);
  if (imageFormulaMatch && imageFormulaMatch[1]) {
    rawStr = imageFormulaMatch[1].trim();
  }

  // 3. If it contains a Google Drive file ID or zoom link, format as direct image thumbnail
  const driveMatch = rawStr.match(/\/file\/d\/([a-zA-Z0-9_-]+)/) ||
                     rawStr.match(/[?&]id=([a-zA-Z0-9_-]+)/) ||
                     rawStr.match(/\/d\/([a-zA-Z0-9_-]+)/) ||
                     rawStr.match(/zoom=([a-zA-Z0-9_-]+)/);
  if (driveMatch && driveMatch[1]) {
    return `https://lh3.googleusercontent.com/d/${driveMatch[1]}`;
  }

  // 4. If it's already an lh3.googleusercontent.com link
  if (rawStr.includes('lh3.googleusercontent.com')) {
    const m = rawStr.match(/https?:\/\/[^\s"\)]+/);
    return m ? m[0] : rawStr;
  }

  // 5. Regular URL match
  const urlMatch = rawStr.match(/https?:\/\/[^\s"\)]+/);
  let finalUrl = urlMatch ? urlMatch[0] : rawStr;

  // 6. Fix mixed content: upgrade http:// to https:// when running in secure context
  if (typeof window !== 'undefined' && window.location.protocol === 'https:' && finalUrl.startsWith('http://')) {
    finalUrl = finalUrl.replace(/^http:\/\//i, 'https://');
  }

  return finalUrl;
}

/**
 * Uploads an image blob or base64 dataUrl to storage.
 * Prioritizes Google Drive via Google Apps Script (yielding native https://lh3.googleusercontent.com/d/<id>),
 * with fallback to server backend /api/upload-photo and Supabase Storage.
 */
export async function uploadImageToStorage(
  blobOrBase64: Blob | string,
  filePathOrName: string
): Promise<string | null> {
  let base64String = '';
  if (typeof blobOrBase64 === 'string') {
    base64String = blobOrBase64;
  } else {
    base64String = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result as string);
      reader.onerror = reject;
      reader.readAsDataURL(blobOrBase64);
    });
  }

  const cleanPrefix = filePathOrName.replace(/[^a-zA-Z0-9._-]/g, '_');

  // 1. Priority 1: Google Drive via Google Apps Script proxy /api/google-sheets
  try {
    const webhookUrl = localStorage.getItem("custom_sheets_webhook_url") || 
                       import.meta.env.VITE_GOOGLE_SHEETS_WEBHOOK_URL || "";

    if (webhookUrl && webhookUrl.startsWith("http")) {
      const proxyRes = await fetch("/api/google-sheets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "UPLOAD_IMAGE",
          prefix: cleanPrefix,
          base64: base64String,
          webhookUrl: webhookUrl
        })
      });

      if (proxyRes.ok) {
        const text = await proxyRes.text();
        try {
          const gJson = JSON.parse(text);
          const direct = gJson.directUrl || gJson.url;
          if (gJson.success && direct) {
            console.log("[Storage] Successfully uploaded to Google Drive via proxy:", direct);
            return direct;
          }
        } catch (_) {}
      }
    }
  } catch (driveProxyErr: any) {
    console.warn("[Storage] Google Drive proxy upload note:", driveProxyErr?.message || driveProxyErr);
  }

  // 2. Direct Webhook attempt if proxy failed
  try {
    const webhookUrl = localStorage.getItem("custom_sheets_webhook_url") || 
                       import.meta.env.VITE_GOOGLE_SHEETS_WEBHOOK_URL || "";
    if (webhookUrl && webhookUrl.startsWith("http")) {
      const gRes = await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          type: "UPLOAD_IMAGE",
          prefix: cleanPrefix,
          base64: base64String
        })
      });

      if (gRes.ok) {
        const gText = await gRes.text();
        try {
          const gJson = JSON.parse(gText);
          const direct = gJson.directUrl || gJson.url;
          if (gJson.success && direct) {
            console.log("[Storage] Successfully uploaded to Google Drive direct:", direct);
            return direct;
          }
        } catch (_) {}
      }
    }
  } catch (directDriveErr: any) {
    console.warn("[Storage] Google Drive direct upload note:", directDriveErr?.message || directDriveErr);
  }

  // 3. Priority 3: Supabase Storage (permanent public URL)
  try {
    const bucketName = 'fit-attachments';
    let blob: Blob;
    if (typeof blobOrBase64 === 'string') {
      const r = await fetch(blobOrBase64);
      blob = await r.blob();
    } else {
      blob = blobOrBase64;
    }

    const { data, error } = await supabase.storage
      .from(bucketName)
      .upload(cleanPrefix + '.jpg', blob, {
        contentType: 'image/jpeg',
        upsert: true
      });

    if (!error && data?.path) {
      const { data: publicUrlData } = supabase.storage
        .from(bucketName)
        .getPublicUrl(data.path);

      if (publicUrlData && publicUrlData.publicUrl) {
        console.log("[Storage] Uploaded to Supabase:", publicUrlData.publicUrl);
        return publicUrlData.publicUrl;
      }
    }
  } catch (err: any) {
    console.warn("[Storage] Supabase exception:", err?.message || err);
  }

  // 4. Fallback: Return optimized base64 dataUrl so Google Apps Script can upload to Drive directly
  if (base64String && base64String.startsWith('data:image')) {
    console.log("[Storage] Returning optimized base64 for direct Google Apps Script Drive processing");
    return base64String;
  }

  return null;
}
