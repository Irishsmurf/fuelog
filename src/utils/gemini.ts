import { auth, analytics } from '../firebase/config';
import { logEvent } from 'firebase/analytics';

export interface ReceiptData {
  cost: number | null;
  fuelAmountLiters: number | null;
  brand: string | null;
  purchaseDate: string | null; // ISO date "YYYY-MM-DD" as printed on the receipt
  purchaseTime: string | null; // 24-hour time "HH:MM" as printed on the receipt
  address: string | null;      // Station address/location, used to geocode a default map pin
  currency?: string | null;    // 3-letter ISO 4217 currency code as printed on the receipt
  unitPrice?: number | null;   // Price per litre as printed on the receipt
}

// Local `vercel dev` uses Express with a ~100KB body limit.
// Production Vercel allows up to 4.5MB — use higher quality for better OCR accuracy.
const MAX_DIMENSION = import.meta.env.DEV ? 768 : 1600;
const JPEG_QUALITY = import.meta.env.DEV ? 0.7 : 0.9;

const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
const SUPPORTED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export function validateReceiptFile(file: File): void {
  if (!SUPPORTED_MIME_TYPES.includes(file.type)) {
    throw new Error('Unsupported file type. Please use JPEG, PNG, or WebP.');
  }
  if (file.size > MAX_FILE_SIZE_BYTES) {
    throw new Error('File too large (max 10 MB). Please compress the image.');
  }
}

async function resizeAndEncode(file: File): Promise<{ base64Data: string; mimeType: string }> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch (error) {
    console.error('Failed to decode image:', error);
    throw new Error('Could not process image — please try a different photo.');
  }
  const { width, height } = bitmap;

  const scale = Math.min(1, MAX_DIMENSION / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);

  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => {
        if (!blob) return reject(new Error('Failed to compress image'));
        const reader = new FileReader();
        reader.onload = () => resolve({
          base64Data: (reader.result as string).split(',')[1],
          mimeType: 'image/jpeg',
        });
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      },
      'image/jpeg',
      JPEG_QUALITY,
    );
  });
}

export async function extractDataFromReceipt(file: File): Promise<ReceiptData> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('User is not authenticated.');
  }
  const idToken = await user.getIdToken();

  validateReceiptFile(file);

  analytics.then(a => { if (a) logEvent(a, 'receipt_scan_started'); });

  const { base64Data, mimeType } = await resizeAndEncode(file);

  const response = await fetch('/api/extract-receipt', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ base64Data, mimeType }),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    analytics.then(a => { if (a) logEvent(a, 'receipt_scan_failed', { status_code: response.status }); });
    throw new Error((err as { error?: string }).error || 'Failed to extract data from receipt.');
  }

  analytics.then(a => { if (a) logEvent(a, 'receipt_scan_success'); });
  return response.json() as Promise<ReceiptData>;
}
