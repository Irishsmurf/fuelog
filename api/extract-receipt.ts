import type { IncomingMessage, ServerResponse } from 'http';
import { getAdminApp, getAdminDb } from '../src/mcp/firebase-admin.js';
import { consumeDailyQuota, receiptDailyLimit } from './_quota.js';
import { getAuth } from 'firebase-admin/auth';
import { log } from './_logger.js';

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);
// The client resizes to 1600px before upload; Vercel caps bodies at 4.5 MB anyway.
const MAX_BASE64_CHARS = 4_500_000;

function handleCors(req: IncomingMessage, res: ServerResponse): boolean {
  const allowedOrigin = process.env.CORS_ORIGIN || 'https://fuel.paddez.com';
  res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return true;
  }
  return false;
}

function sendResponse(res: ServerResponse, statusCode: number, data: unknown) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => { body += chunk.toString(); });
    req.on('end', () => {
      if (!body) return resolve({});
      try { resolve(JSON.parse(body)); } catch { reject(new Error('Invalid JSON payload')); }
    });
    req.on('error', reject);
  });
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const startMs = Date.now();
  if (handleCors(req, res)) return;

  if (req.method !== 'POST') {
    return sendResponse(res, 405, { error: 'Method not allowed' });
  }

  // Verify Firebase ID token
  const authHeader = req.headers['authorization'];
  if (!authHeader?.startsWith('Bearer ')) {
    return sendResponse(res, 401, { error: 'Missing Authorization header' });
  }
  const idToken = authHeader.slice(7).trim();

  let uid: string;
  try {
    const adminApp = getAdminApp();
    ({ uid } = await getAuth(adminApp).verifyIdToken(idToken));
  } catch (err) {
    log('error', 'extract-receipt', 'ID token verification failed', { message: (err as Error).message });
    return sendResponse(res, 401, { error: 'Invalid or expired ID token' });
  }

  // Parse request body
  let body: { base64Data?: string; mimeType?: string };
  try {
    body = await readBody(req) as typeof body;
  } catch (e: unknown) {
    return sendResponse(res, 400, { error: (e as Error).message });
  }

  const { base64Data, mimeType } = body;
  if (!base64Data || !mimeType) {
    return sendResponse(res, 400, { error: 'Missing base64Data or mimeType' });
  }
  if (typeof base64Data !== 'string' || typeof mimeType !== 'string' || !ALLOWED_MIME_TYPES.has(mimeType)) {
    return sendResponse(res, 415, { error: 'Unsupported image type' });
  }
  if (base64Data.length > MAX_BASE64_CHARS) {
    return sendResponse(res, 413, { error: 'Image too large' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return sendResponse(res, 500, { error: 'Gemini API key is not configured on the server' });
  }

  try {
    const allowed = await consumeDailyQuota(getAdminDb(), uid, 'receipt', receiptDailyLimit());
    if (!allowed) {
      return sendResponse(res, 429, { error: 'Daily receipt scan limit reached. Please try again tomorrow.' });
    }
  } catch (err) {
    log('error', 'extract-receipt', 'Quota check failed', { message: (err as Error).message });
    return sendResponse(res, 503, { error: 'Receipt scanning is temporarily unavailable' });
  }

  const geminiModel = process.env.GEMINI_MODEL ?? 'gemini-2.5-flash';
  const thinkingLevel = process.env.GEMINI_THINKING_LEVEL ?? 'low';

  try {
    const { GoogleGenAI } = await import('@google/genai');
    const client = new GoogleGenAI({ apiKey });

    const prompt = `
      Analyze this receipt image and extract the following information for a fuel purchase:
      1. Total Cost (as a number)
      2. Fuel Amount in Liters (as a number)
      3. Filling Station Brand Name (as a string)
      4. Purchase Date (as a string in ISO format "YYYY-MM-DD")
      5. Purchase Time (as a string in 24-hour format "HH:MM")
      6. Station Address (the full street address or location of the station, as a string)
      7. Currency Code (3-letter ISO 4217 uppercase code such as "EUR", "GBP", "USD", as a string)
      8. Unit Price per Liter (as a number)

      Return ONLY a raw JSON object with exactly these keys: "cost", "fuelAmountLiters", "brand", "purchaseDate", "purchaseTime", "address", "currency", "unitPrice".
      If a value cannot be found, use null.
      Do not use markdown formatting like \`\`\`json.
    `;

    const interaction = await client.interactions.create({
      model: geminiModel,
      generation_config: {
        thinking_level: thinkingLevel,
      },
      input: [
        { type: 'text', text: prompt },
        { type: 'image', data: base64Data, mime_type: mimeType },
      ],
    });

    const text = interaction.output_text ?? '';
    let jsonText = text.trim();
    const jsonMatch = jsonText.match(/```(?:json)?\n([\s\S]*?)\n```/s);
    if (jsonMatch?.[1]) jsonText = jsonMatch[1];

    const parsed = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Invalid extraction payload');
    }
    const currency =
      typeof parsed.currency === 'string' && /^[A-Z]{3}$/.test(parsed.currency.trim().toUpperCase())
        ? parsed.currency.trim().toUpperCase()
        : null;
    const unitPrice =
      typeof parsed.unitPrice === 'number' && Number.isFinite(parsed.unitPrice) && parsed.unitPrice > 0
        ? parsed.unitPrice
        : null;

    log('info', 'extract-receipt', 'Extraction complete', { durationMs: Date.now() - startMs });
    return sendResponse(res, 200, {
      cost: typeof parsed.cost === 'number' ? parsed.cost : null,
      fuelAmountLiters: typeof parsed.fuelAmountLiters === 'number' ? parsed.fuelAmountLiters : null,
      brand: typeof parsed.brand === 'string' ? parsed.brand : null,
      purchaseDate: typeof parsed.purchaseDate === 'string' ? parsed.purchaseDate : null,
      purchaseTime: typeof parsed.purchaseTime === 'string' ? parsed.purchaseTime : null,
      address: typeof parsed.address === 'string' ? parsed.address : null,
      currency,
      unitPrice,
    });
  } catch (err) {
    log('error', 'extract-receipt', 'Gemini extraction failed', { message: (err as Error).message, durationMs: Date.now() - startMs });
    return sendResponse(res, 500, { error: 'Failed to extract data from receipt' });
  }
}
