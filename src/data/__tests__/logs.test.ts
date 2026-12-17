import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getDocs, startAfter, where, orderBy, limit } from 'firebase/firestore';
import { fetchLogsPage, fetchAllLogs, fetchLastBrand, fetchRecentBrands, logQueryConstraints, MAX_EXPORT_LOGS } from '../logs';

vi.mock('../../firebase/config', () => ({ db: {} }));
vi.mock('@sentry/react', () => ({ captureMessage: vi.fn() }));

// In-memory "collection": an ordered list of docs; startAfter/limit honoured.
const store = vi.hoisted(() => ({ docs: [] as { id: string; data: () => Record<string, unknown> }[] }));

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    collection: vi.fn(() => ({})),
    where: vi.fn((field: string, op: string, value: unknown) => ({ type: 'where', field, op, value })),
    orderBy: vi.fn((field: string, dir?: string) => ({ type: 'orderBy', field, dir })),
    limit: vi.fn((n: number) => ({ type: 'limit', n })),
    startAfter: vi.fn((cursor: { id: string }) => ({ type: 'startAfter', cursor })),
    query: vi.fn((_c: unknown, ...cs: { type: string; field?: string; value?: unknown; n?: number; cursor?: { id: string } }[]) => ({ cs })),
    getDocs: vi.fn(async (q: { cs: { type: string; field?: string; value?: unknown; n?: number; cursor?: { id: string } }[] }) => {
      const stationWhere = q.cs.find(c => c.type === 'where' && c.field === 'stationId');
      const vehicleWhere = q.cs.find(c => c.type === 'where' && c.field === 'vehicleId');
      const matching = store.docs.filter(d => {
        const data = d.data();
        if (stationWhere && data.stationId !== stationWhere.value) return false;
        if (vehicleWhere && data.vehicleId !== vehicleWhere.value) return false;
        return true;
      });
      const after = q.cs.find(c => c.type === 'startAfter')?.cursor;
      const n = q.cs.find(c => c.type === 'limit')?.n ?? Infinity;
      const start = after ? matching.findIndex(d => d.id === after.id) + 1 : 0;
      const docs = matching.slice(start, start + n);
      return { docs, empty: docs.length === 0 };
    }),
    Timestamp: { fromDate: (d: Date) => ({ toDate: () => d }) },
  };
});

const ts = { toDate: () => new Date(), toMillis: () => 0 };
const makeLogs = (n: number, brandOf: (i: number) => unknown, extraOf?: (i: number) => Record<string, unknown>) => {
  store.docs = Array.from({ length: n }, (_, i) => ({
    id: `log${i}`,
    data: () => ({
      userId: 'u1',
      timestamp: ts,
      brand: brandOf(i),
      cost: 50,
      distanceKm: 400,
      fuelAmountLiters: 30,
      ...(extraOf ? extraOf(i) : {}),
    }),
  }));
};

describe('fetchLogsPage', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns a page and a cursor while more remain', async () => {
    makeLogs(60, () => 'Esso');
    const p1 = await fetchLogsPage('u1', {}, null, 25);
    expect(p1.logs).toHaveLength(25);
    expect(p1.nextCursor?.id).toBe('log24');
    const p3 = await fetchLogsPage('u1', {}, store.docs[49] as never, 25);
    expect(p3.logs).toHaveLength(10);
    expect(p3.nextCursor).toBeNull();
  });

  it('keeps scanning so a rare brand still fills the page (no false "no more logs")', async () => {
    // Only every 20th log is Circle K: none in the first raw page of 25.
    makeLogs(300, i => (i % 20 === 19 ? 'Circle K' : 'Esso'));
    const page = await fetchLogsPage('u1', { brand: 'Circle K' }, null, 5);
    expect(page.logs.map(l => l.id)).toEqual(['log19', 'log39', 'log59', 'log79', 'log99']);
    expect(page.nextCursor?.id).toBe('log99');
    const next = await fetchLogsPage('u1', { brand: 'Circle K' }, page.nextCursor, 5);
    expect(next.logs[0].id).toBe('log119');
    expect(vi.mocked(startAfter)).toHaveBeenCalled();
  });

  it('reports no next page when the brand has no further matches', async () => {
    makeLogs(40, i => (i === 3 ? 'Circle K' : 'Esso'));
    const page = await fetchLogsPage('u1', { brand: 'Circle K' }, null, 25);
    expect(page.logs.map(l => l.id)).toEqual(['log3']);
    expect(page.nextCursor).toBeNull();
  });

  it('matches brand variants using normalizeBrandName (e.g. Circle K matches Circle-K)', async () => {
    makeLogs(5, i => ['Circle K', 'Circle-K', 'circle k', 'Esso', 'Shell'][i]);
    const page = await fetchLogsPage('u1', { brand: 'Circle K' }, null, 25);
    expect(page.logs.map(l => l.id)).toEqual(['log0', 'log1', 'log2']);
    expect(page.nextCursor).toBeNull();
  });

  it('collects distinct real brands and brandCounts for the filter dropdown', async () => {
    makeLogs(5, i => ['Esso', 'Unknown', 'Shell ', '', 'Esso'][i]);
    const page = await fetchLogsPage('u1', {}, null, 25);
    expect(page.brands.sort()).toEqual(['Esso', 'Shell']);
    expect(page.brandCounts).toEqual({ Esso: 2, Shell: 1 });
  });

  it('adds stationId Firestore constraint only when vehicleId is unset', () => {
    logQueryConstraints('u1', { stationId: 'st-1' });
    expect(vi.mocked(where)).toHaveBeenCalledWith('stationId', '==', 'st-1');

    vi.clearAllMocks();
    logQueryConstraints('u1', { stationId: 'st-1', vehicleId: 'v-1' });
    expect(vi.mocked(where)).toHaveBeenCalledWith('vehicleId', '==', 'v-1');
    expect(vi.mocked(where)).not.toHaveBeenCalledWith('stationId', '==', 'st-1');
  });

  it('filters by stationId on the Firestore query when vehicleId is unset', async () => {
    makeLogs(10, () => 'Esso', i => ({ stationId: i % 2 === 0 ? 'st-1' : 'st-2' }));
    const page = await fetchLogsPage('u1', { stationId: 'st-1' }, null, 25);
    expect(page.logs.map(l => l.id)).toEqual(['log0', 'log2', 'log4', 'log6', 'log8']);
    expect(page.nextCursor).toBeNull();
  });

  it('scans across pages client-side when both stationId and vehicleId are set', async () => {
    // Only every 10th doc matches st-1 (all have vehicleId v-1); pageSize=3 forces scanning past raw page 1
    makeLogs(35, () => 'Esso', i => ({ vehicleId: 'v-1', stationId: i % 10 === 9 ? 'st-1' : 'st-2' }));
    const page = await fetchLogsPage('u1', { vehicleId: 'v-1', stationId: 'st-1' }, null, 3);
    expect(page.logs.map(l => l.id)).toEqual(['log9', 'log19', 'log29']);
    expect(page.nextCursor?.id).toBe('log29');

    const next = await fetchLogsPage('u1', { vehicleId: 'v-1', stationId: 'st-1' }, page.nextCursor, 3);
    expect(next.logs).toEqual([]);
    expect(next.nextCursor).toBeNull();
  });

  it('filters by purpose client-side without adding a Firestore where("purpose", ...) constraint', async () => {
    makeLogs(30, () => 'Esso', i => ({
      purpose: i % 10 === 0 ? 'business' : i % 10 === 1 ? 'commute' : i % 10 === 2 ? 'personal' : undefined,
    }));

    const businessPage = await fetchLogsPage('u1', { purpose: 'business' }, null, 3);
    expect(businessPage.logs.map(l => l.id)).toEqual(['log0', 'log10', 'log20']);
    expect(vi.mocked(where)).not.toHaveBeenCalledWith('purpose', expect.anything(), expect.anything());

    const untaggedPage = await fetchLogsPage('u1', { purpose: 'untagged' }, null, 5);
    expect(untaggedPage.logs.map(l => l.id)).toEqual(['log3', 'log4', 'log5', 'log6', 'log7']);
  });

  it('uses UTC millisecond bounds in logQueryConstraints when startTimestampMs and endTimestampMs are given', () => {
    const startMs = Date.UTC(2026, 0, 1);
    const endMs = Date.UTC(2027, 0, 1);
    logQueryConstraints('u1', { startTimestampMs: startMs, endTimestampMs: endMs, purpose: 'business' });

    const whereCalls = vi.mocked(where).mock.calls;
    expect(whereCalls.some(c => c[0] === 'purpose')).toBe(false);
    const gteCall = whereCalls.find(c => c[0] === 'timestamp' && c[1] === '>=');
    const ltCall = whereCalls.find(c => c[0] === 'timestamp' && c[1] === '<');
    expect((gteCall?.[2] as { toDate: () => Date }).toDate().getTime()).toBe(startMs);
    expect((ltCall?.[2] as { toDate: () => Date }).toDate().getTime()).toBe(endMs);
  });
});

describe('fetchAllLogs (exports)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns every matching log, not just the first page', async () => {
    makeLogs(530, i => (i % 2 ? 'Esso' : 'Shell'));
    const { logs, truncated } = await fetchAllLogs('u1', { brand: 'Shell' });
    expect(logs).toHaveLength(265);
    expect(truncated).toBe(false);
    expect(vi.mocked(getDocs).mock.calls.length).toBeGreaterThan(1);
  });

  it('filters all matching logs by purpose across pages', async () => {
    makeLogs(45, () => 'Esso', i => ({ purpose: i % 3 === 0 ? 'commute' : 'personal' }));
    const { logs, truncated } = await fetchAllLogs('u1', { purpose: 'commute' });
    expect(logs).toHaveLength(15);
    expect(logs.every(l => l.purpose === 'commute')).toBe(true);
    expect(truncated).toBe(false);
  });

  it('caps very large exports and says so', async () => {
    makeLogs(MAX_EXPORT_LOGS + 50, () => 'Esso');
    const { logs, truncated } = await fetchAllLogs('u1', {});
    expect(logs).toHaveLength(MAX_EXPORT_LOGS);
    expect(truncated).toBe(true);
  });
});

describe('fetchRecentBrands', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reads a bounded window of recent logs and returns sorted distinct brands', async () => {
    makeLogs(1000, i => ['Shell', 'Esso', 'Unknown', 'Applegreen'][i % 4]);
    const brands = await fetchRecentBrands('u1', 200);
    expect(brands).toEqual(['Applegreen', 'Esso', 'Shell']);
    expect(vi.mocked(limit)).toHaveBeenCalledWith(200);
  });

  it('prefers the most frequent canonical brand spelling and sorts alphabetically', async () => {
    makeLogs(7, i => ['CIRCLE K', 'Shell', 'Circle K', 'Circle K', 'Applegreen', 'Circle K', 'Unknown'][i]);
    const brands = await fetchRecentBrands('u1', 200);
    expect(brands).toEqual(['Applegreen', 'Circle K', 'Shell']);
  });
});

describe('fetchLastBrand', () => {
  beforeEach(() => vi.clearAllMocks());

  it('skips Unknown and empty brands and returns the most recent real trimmed brand', async () => {
    makeLogs(4, i => ['Unknown', '   ', '  Circle K  ', 'Shell'][i]);
    const brand = await fetchLastBrand('u1');
    expect(brand).toBe('Circle K');
    expect(vi.mocked(where)).toHaveBeenCalledWith('userId', '==', 'u1');
    expect(vi.mocked(orderBy)).toHaveBeenCalledWith('timestamp', 'desc');
    expect(vi.mocked(limit)).toHaveBeenCalledWith(25);
  });

  it('skips non-string brand values (null, numbers) and verifies query constraints', async () => {
    makeLogs(4, i => [null, 123, 'unknown', '  Maxol  '][i]);
    const brand = await fetchLastBrand('u1');
    expect(brand).toBe('Maxol');
    expect(vi.mocked(where)).toHaveBeenCalledWith('userId', '==', 'u1');
    expect(vi.mocked(orderBy)).toHaveBeenCalledWith('timestamp', 'desc');
    expect(vi.mocked(limit)).toHaveBeenCalledWith(25);
  });

  it('returns null when no recent log has a real brand', async () => {
    makeLogs(3, i => ['Unknown', '', 'unknown'][i]);
    const brand = await fetchLastBrand('u1');
    expect(brand).toBeNull();
  });

  it('returns null when the user has no logs', async () => {
    store.docs = [];
    const brand = await fetchLastBrand('u1');
    expect(brand).toBeNull();
  });
});
