import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { IncomingMessage, ServerResponse } from 'http';
import { Readable } from 'stream';
import handler from '../extract-receipt.js';

vi.mock('../../src/mcp/firebase-admin.js', () => ({
  getAdminApp: vi.fn().mockReturnValue({}),
  getAdminDb: vi.fn().mockReturnValue({}),
}));

const quota = vi.hoisted(() => ({ allowed: true }));
vi.mock('../_quota.js', () => ({
  consumeDailyQuota: vi.fn(async () => quota.allowed),
  receiptDailyLimit: vi.fn(() => 50),
}));

vi.mock('firebase-admin/auth', () => ({
  getAuth: vi.fn().mockReturnValue({
    verifyIdToken: vi.fn().mockResolvedValue({ uid: 'test-user' }),
  }),
}));

const mockInteractionsCreate = vi.hoisted(() => vi.fn());

class MockGoogleGenAI {
  interactions = {
    create: mockInteractionsCreate,
  };
}

vi.mock('@google/genai', () => ({
  GoogleGenAI: MockGoogleGenAI,
}));

function createMockReq(overrides: Partial<IncomingMessage> & { bodyData?: string } = {}): IncomingMessage {
  const { bodyData, ...rest } = overrides;
  const stream = Readable.from(bodyData !== undefined ? [bodyData] : []);
  return Object.assign(stream, {
    method: 'POST',
    headers: { authorization: 'Bearer valid-token' },
    ...rest,
  }) as unknown as IncomingMessage;
}

function createMockRes(): ServerResponse & { _statusCode: number; _body: string } {
  const res = {
    _statusCode: 0,
    _body: '',
    setHeader: vi.fn(),
    writeHead: vi.fn(function (this: { _statusCode: number }, code: number) { this._statusCode = code; }),
    end: vi.fn(function (this: { _body: string }, data?: string) { this._body = data ?? ''; }),
  };
  return res as unknown as ServerResponse & { _statusCode: number; _body: string };
}

describe('api/extract-receipt handler', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('GEMINI_API_KEY', 'test-key');
    mockInteractionsCreate.mockResolvedValue({
      output_text: '{"cost": 42.5, "fuelAmountLiters": 28, "brand": "Esso", "purchaseDate": "2026-06-20", "purchaseTime": "14:30", "address": "Main St, Dublin"}',
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('returns 405 for non-POST requests', async () => {
    const req = createMockReq({ method: 'GET' });
    const res = createMockRes();
    await handler(req, res);
    expect(res._statusCode).toBe(405);
  });

  it('returns 401 without authorization header', async () => {
    const req = createMockReq({ headers: {} });
    const res = createMockRes();
    await handler(req, res);
    expect(res._statusCode).toBe(401);
  });

  it('returns 400 without required body fields', async () => {
    const req = createMockReq({ bodyData: JSON.stringify({}) });
    const res = createMockRes();
    await handler(req, res);
    expect(res._statusCode).toBe(400);
    expect(JSON.parse(res._body).error).toContain('Missing');
  });

  it('dynamically imports @google/genai without ESM errors', async () => {
    const req = createMockReq({
      bodyData: JSON.stringify({ base64Data: 'abc123', mimeType: 'image/jpeg' }),
    });
    const res = createMockRes();
    await handler(req, res);
    expect(res._statusCode).toBe(200);
    const body = JSON.parse(res._body);
    expect(body).toEqual({
      cost: 42.5,
      fuelAmountLiters: 28,
      brand: 'Esso',
      purchaseDate: '2026-06-20',
      purchaseTime: '14:30',
      address: 'Main St, Dublin',
      currency: null,
      unitPrice: null,
    });
  });

  it('normalizes valid currency and positive unitPrice, and rejects invalid values', async () => {
    mockInteractionsCreate.mockResolvedValueOnce({
      output_text: '{"cost": 42.5, "fuelAmountLiters": 25, "brand": "Esso", "purchaseDate": "2026-06-20", "purchaseTime": "14:30", "address": "Main St, Dublin", "currency": " eur ", "unitPrice": 1.7}',
    });

    const reqValid = createMockReq({
      bodyData: JSON.stringify({ base64Data: 'abc123', mimeType: 'image/jpeg' }),
    });
    const resValid = createMockRes();
    await handler(reqValid, resValid);
    expect(resValid._statusCode).toBe(200);
    expect(JSON.parse(resValid._body)).toEqual({
      cost: 42.5,
      fuelAmountLiters: 25,
      brand: 'Esso',
      purchaseDate: '2026-06-20',
      purchaseTime: '14:30',
      address: 'Main St, Dublin',
      currency: 'EUR',
      unitPrice: 1.7,
    });

    mockInteractionsCreate.mockResolvedValueOnce({
      output_text: '{"cost": 42.5, "fuelAmountLiters": 25, "brand": "Esso", "purchaseDate": null, "purchaseTime": null, "address": null, "currency": "euro", "unitPrice": -1}',
    });

    const reqInvalid = createMockReq({
      bodyData: JSON.stringify({ base64Data: 'abc123', mimeType: 'image/jpeg' }),
    });
    const resInvalid = createMockRes();
    await handler(reqInvalid, resInvalid);
    expect(resInvalid._statusCode).toBe(200);
    expect(JSON.parse(resInvalid._body)).toMatchObject({
      currency: null,
      unitPrice: null,
    });
  });

  it.each(['null', '[]'])('returns 500 when Gemini returns non-object JSON (%s)', async (outputText) => {
    mockInteractionsCreate.mockResolvedValueOnce({ output_text: outputText });
    const req = createMockReq({
      bodyData: JSON.stringify({ base64Data: 'abc123', mimeType: 'image/jpeg' }),
    });
    const res = createMockRes();
    await handler(req, res);
    expect(res._statusCode).toBe(500);
    expect(JSON.parse(res._body)).toEqual({ error: 'Failed to extract data from receipt' });
  });

  it('rejects unsupported image types with 415', async () => {
    const req = createMockReq({ bodyData: JSON.stringify({ base64Data: 'abc', mimeType: 'application/pdf' }) });
    const res = createMockRes();
    await handler(req, res);
    expect(res._statusCode).toBe(415);
  });

  it('rejects oversized payloads with 413', async () => {
    const req = createMockReq({ bodyData: JSON.stringify({ base64Data: 'a'.repeat(4_500_001), mimeType: 'image/png' }) });
    const res = createMockRes();
    await handler(req, res);
    expect(res._statusCode).toBe(413);
  });

  it('returns 429 once the daily quota is used up', async () => {
    quota.allowed = false;
    try {
      const req = createMockReq({ bodyData: JSON.stringify({ base64Data: 'abc', mimeType: 'image/jpeg' }) });
      const res = createMockRes();
      await handler(req, res);
      expect(res._statusCode).toBe(429);
    } finally {
      quota.allowed = true;
    }
  });
});
