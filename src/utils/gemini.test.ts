import { vi, describe, it, expect, beforeEach } from 'vitest';

// Mock firebase/config before importing gemini
vi.mock('../firebase/config', () => ({
  auth: {
    currentUser: {
      getIdToken: vi.fn().mockResolvedValue('mock-id-token'),
    },
  },
  analytics: Promise.resolve(null),
}));

describe('gemini utility', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    // Mock createImageBitmap (not available in jsdom)
    globalThis.createImageBitmap = vi.fn().mockResolvedValue({
      width: 800,
      height: 600,
      close: vi.fn(),
    });

    // Mock canvas + toBlob
    const mockCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn().mockReturnValue({ drawImage: vi.fn() }),
      toBlob: vi.fn((cb: BlobCallback) => {
        cb(new Blob(['mock'], { type: 'image/jpeg' }));
      }),
    };
    vi.spyOn(document, 'createElement').mockReturnValue(mockCanvas as unknown as HTMLCanvasElement);

    class MockFileReader {
      onload: () => void = () => {};
      onerror: (err: unknown) => void = () => {};
      result: string = 'data:image/jpeg;base64,mockbase64data';
      readAsDataURL() {
        setTimeout(() => this.onload(), 0);
      }
    }
    // @ts-expect-error - Mocking global object for testing purposes
    globalThis.FileReader = MockFileReader;
  });

  it('scales down images larger than MAX_DIMENSION', async () => {
    // Simulate a 2000x1500 image — should be scaled to 768x576 in dev
    globalThis.createImageBitmap = vi.fn().mockResolvedValue({
      width: 2000,
      height: 1500,
      close: vi.fn(),
    });
    const mockCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn().mockReturnValue({ drawImage: vi.fn() }),
      toBlob: vi.fn((cb: BlobCallback) => {
        cb(new Blob(['mock'], { type: 'image/jpeg' }));
      }),
    };
    vi.spyOn(document, 'createElement').mockReturnValue(mockCanvas as unknown as HTMLCanvasElement);

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ cost: 10, fuelAmountLiters: 5, brand: 'Shell' }),
    }) as unknown as typeof fetch;

    const gemini = await import('./gemini');
    await gemini.extractDataFromReceipt(new File(['x'], 'big.jpg', { type: 'image/jpeg' }));

    // In dev: MAX_DIMENSION=768, scale = 768/2000 = 0.384 → 768x576
    expect(mockCanvas.width).toBe(768);
    expect(mockCanvas.height).toBe(576);
  });

  it('does not upscale images smaller than MAX_DIMENSION', async () => {
    // 400x300 image — should remain 400x300
    globalThis.createImageBitmap = vi.fn().mockResolvedValue({
      width: 400,
      height: 300,
      close: vi.fn(),
    });
    const mockCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn().mockReturnValue({ drawImage: vi.fn() }),
      toBlob: vi.fn((cb: BlobCallback) => {
        cb(new Blob(['mock'], { type: 'image/jpeg' }));
      }),
    };
    vi.spyOn(document, 'createElement').mockReturnValue(mockCanvas as unknown as HTMLCanvasElement);

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ cost: 10, fuelAmountLiters: 5, brand: 'Shell' }),
    }) as unknown as typeof fetch;

    const gemini = await import('./gemini');
    await gemini.extractDataFromReceipt(new File(['x'], 'small.jpg', { type: 'image/jpeg' }));

    expect(mockCanvas.width).toBe(400);
    expect(mockCanvas.height).toBe(300);
  });

  it('extracts data from a receipt image successfully', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ cost: 45.67, fuelAmountLiters: 30.5, brand: 'Test Brand' }),
    }) as unknown as typeof fetch;

    const gemini = await import('./gemini');
    const mockFile = new File(['mock content'], 'test.png', { type: 'image/png' });
    const result = await gemini.extractDataFromReceipt(mockFile);

    expect(result).toEqual({ cost: 45.67, fuelAmountLiters: 30.5, brand: 'Test Brand' });
    expect(fetch).toHaveBeenCalledWith('/api/extract-receipt', expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ Authorization: 'Bearer mock-id-token' }),
    }));
  });

  it('passes through optional currency and unitPrice fields from the extraction API', async () => {
    const payload = {
      cost: 50,
      fuelAmountLiters: 25,
      brand: 'Shell',
      purchaseDate: '2026-10-01',
      purchaseTime: '09:15',
      address: '1 Main St',
      currency: 'GBP',
      unitPrice: 1.99,
    };
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(payload),
    }) as unknown as typeof fetch;

    const gemini = await import('./gemini');
    const mockFile = new File(['mock content'], 'test.png', { type: 'image/png' });
    const result = await gemini.extractDataFromReceipt(mockFile);

    expect(result).toEqual(payload);
  });

  it('throws when the API returns an error', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      json: () => Promise.resolve({ error: 'Failed to extract data from receipt.' }),
    }) as unknown as typeof fetch;

    const gemini = await import('./gemini');
    const mockFile = new File(['mock content'], 'test.png', { type: 'image/png' });

    await expect(gemini.extractDataFromReceipt(mockFile)).rejects.toThrow('Failed to extract data from receipt.');
  });

  it('rejects unsupported file types before processing', async () => {
    const gemini = await import('./gemini');
    const mockFile = new File(['mock content'], 'receipt.pdf', { type: 'application/pdf' });

    await expect(gemini.extractDataFromReceipt(mockFile)).rejects.toThrow(
      'Unsupported file type. Please use JPEG, PNG, or WebP.'
    );
    expect(globalThis.createImageBitmap).not.toHaveBeenCalled();
  });

  it('rejects files larger than 10MB before processing', async () => {
    const gemini = await import('./gemini');
    const bigContent = new Uint8Array(10 * 1024 * 1024 + 1);
    const mockFile = new File([bigContent], 'big.jpg', { type: 'image/jpeg' });

    await expect(gemini.extractDataFromReceipt(mockFile)).rejects.toThrow(
      'File too large (max 10 MB). Please compress the image.'
    );
    expect(globalThis.createImageBitmap).not.toHaveBeenCalled();
  });

  it('surfaces a friendly error when the image cannot be decoded', async () => {
    globalThis.createImageBitmap = vi.fn().mockRejectedValue(new Error('decode failed'));

    const gemini = await import('./gemini');
    const mockFile = new File(['mock content'], 'corrupt.jpg', { type: 'image/jpeg' });

    await expect(gemini.extractDataFromReceipt(mockFile)).rejects.toThrow(
      'Could not process image — please try a different photo.'
    );
  });
});
