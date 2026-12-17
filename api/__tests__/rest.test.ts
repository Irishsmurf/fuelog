import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { IncomingMessage, ServerResponse } from 'http';
import { FieldValue } from 'firebase-admin/firestore';
import handler from '../rest';
import { DEFAULT_LIST_LIMIT, parseLimit } from '../_schemas';
import { validateToken } from '../../src/mcp/auth.js';

// Mock dependencies
vi.mock('../../src/mcp/auth.js', () => ({
  validateToken: vi.fn(),
  hasScope: vi.fn(),
}));

vi.mock('../../src/mcp/firebase-admin.js', () => ({
  getAdminDb: vi.fn(),
}));

describe('REST API Handler', () => {
  let req: Partial<IncomingMessage>;
  let res: Partial<ServerResponse>;

  beforeEach(() => {
    req = {
      method: 'GET',
      headers: {},
      url: '/',
      on: vi.fn(),
    };
    res = {
      setHeader: vi.fn(),
      writeHead: vi.fn(),
      end: vi.fn(),
    };
    vi.resetAllMocks();
  });

  it('handles CORS OPTIONS preflight', async () => {
    req.method = 'OPTIONS';
    await handler(req as IncomingMessage, res as ServerResponse);
    expect(res.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Origin', expect.any(String));
    expect(res.writeHead).toHaveBeenCalledWith(204);
    expect(res.end).toHaveBeenCalled();
  });

  it('rejects requests without authorization header', async () => {
    req.method = 'GET';
    await handler(req as IncomingMessage, res as ServerResponse);
    expect(res.writeHead).toHaveBeenCalledWith(401, { 'Content-Type': 'application/json' });
    expect(res.end).toHaveBeenCalledWith(expect.stringContaining('Missing Authorization'));
  });

  it('rejects requests with invalid token', async () => {
    req.headers = { authorization: 'Bearer invalid_token' };
    vi.mocked(validateToken).mockResolvedValueOnce(null);

    await handler(req as IncomingMessage, res as ServerResponse);

    expect(validateToken).toHaveBeenCalledWith('invalid_token');
    expect(res.writeHead).toHaveBeenCalledWith(401, { 'Content-Type': 'application/json' });
    expect(res.end).toHaveBeenCalledWith(expect.stringContaining('Invalid or revoked token'));
  });

  it('returns 400 for invalid or missing type parameter', async () => {
    req.headers = { authorization: 'Bearer valid_token' };
    vi.mocked(validateToken).mockResolvedValueOnce({ userId: 'user123', scopes: [], tokenId: 'token123' });
    req.url = '/'; // No type param

    await handler(req as IncomingMessage, res as ServerResponse);

    expect(res.writeHead).toHaveBeenCalledWith(400, { 'Content-Type': 'application/json' });
    expect(res.end).toHaveBeenCalledWith(expect.stringContaining('Invalid or missing type parameter'));
  });
});

describe('REST API input validation', () => {
  type Handlers = Record<string, (arg?: unknown) => void>;

  function makeReq(method: string, url: string, body?: unknown): IncomingMessage {
    const handlers: Handlers = {};
    const req = {
      method,
      url,
      headers: { authorization: 'Bearer valid_token', host: 'localhost' },
      on: vi.fn((event: string, cb: (arg?: unknown) => void) => {
        handlers[event] = cb;
        if (event === 'end') {
          queueMicrotask(() => {
            if (body !== undefined) handlers.data?.(Buffer.from(JSON.stringify(body)));
            handlers.end?.();
          });
        }
        return req;
      }),
    };
    return req as unknown as IncomingMessage;
  }

  function makeRes() {
    return { setHeader: vi.fn(), writeHead: vi.fn(), end: vi.fn(), headersSent: false } as unknown as ServerResponse & {
      writeHead: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn>;
    };
  }

  const docRef = {
    get: vi.fn(),
    update: vi.fn(),
  };
  const collection = {
    add: vi.fn(),
    doc: vi.fn(() => docRef),
    where: vi.fn(),
    orderBy: vi.fn(),
    limit: vi.fn(),
    get: vi.fn(),
  };

  beforeEach(async () => {
    vi.resetAllMocks();
    const { hasScope } = await import('../../src/mcp/auth.js');
    const { getAdminDb } = await import('../../src/mcp/firebase-admin.js');
    vi.mocked(validateToken).mockResolvedValue({ userId: 'user123', scopes: ['write:logs', 'write:vehicles'], tokenId: 't' });
    vi.mocked(hasScope).mockReturnValue(true);
    collection.doc.mockReturnValue(docRef);
    collection.where.mockReturnValue(collection);
    collection.orderBy.mockReturnValue(collection);
    collection.limit.mockReturnValue(collection);
    collection.get.mockResolvedValue({ docs: [] });
    collection.add.mockResolvedValue({ id: 'new-log' });
    docRef.get.mockResolvedValue({ exists: true, data: () => ({ userId: 'user123' }) });
    docRef.update.mockResolvedValue(undefined);
    vi.mocked(getAdminDb).mockReturnValue({ collection: () => collection } as never);
  });

  it('rejects a log with a string cost (400, nothing written)', async () => {
    const res = makeRes();
    await handler(makeReq('POST', '/api/rest?type=logs', { brand: 'X', cost: '60', distanceKm: 500, fuelAmountLiters: 40 }), res);
    expect(res.writeHead).toHaveBeenCalledWith(400, expect.anything());
    expect(collection.add).not.toHaveBeenCalled();
  });

  it('returns 400 (not 500) for an invalid timestamp', async () => {
    const res = makeRes();
    await handler(makeReq('POST', '/api/rest?type=logs', { brand: 'X', cost: 60, distanceKm: 500, fuelAmountLiters: 40, timestamp: 'nope' }), res);
    expect(res.writeHead).toHaveBeenCalledWith(400, expect.anything());
  });

  it('creates a valid log owned by the caller, ignoring a spoofed userId', async () => {
    const res = makeRes();
    await handler(makeReq('POST', '/api/rest?type=logs', { brand: 'X', cost: 60, distanceKm: 500, fuelAmountLiters: 40, userId: 'victim' }), res);
    expect(res.writeHead).toHaveBeenCalledWith(201, expect.anything());
    expect(collection.add).toHaveBeenCalledWith(expect.objectContaining({ userId: 'user123', cost: 60, source: 'api', schemaVersion: 2 }));
  });

  it('accepts fillType/missedPrevious and rejects an unknown fill type', async () => {
    const ok = makeRes();
    await handler(makeReq('POST', '/api/rest?type=logs', { brand: 'X', cost: 30, distanceKm: 200, fuelAmountLiters: 20, fillType: 'partial', missedPrevious: true }), ok);
    expect(ok.writeHead).toHaveBeenCalledWith(201, expect.anything());
    expect(collection.add).toHaveBeenLastCalledWith(expect.objectContaining({ fillType: 'partial', missedPrevious: true }));
    const bad = makeRes();
    await handler(makeReq('POST', '/api/rest?type=logs', { brand: 'X', cost: 30, distanceKm: 200, fuelAmountLiters: 20, fillType: 'half' }), bad);
    expect(bad.writeHead).toHaveBeenCalledWith(400, expect.anything());
  });

  it('only writes allowlisted fields on log update', async () => {
    const res = makeRes();
    await handler(makeReq('PUT', '/api/rest?type=logs&id=l1', { cost: 70, userId: 'victim', stationId: 'evil' }), res);
    expect(res.writeHead).toHaveBeenCalledWith(200, expect.anything());
    expect(docRef.update).toHaveBeenCalledWith({ cost: 70 });
  });

  it('rejects an update with no updatable fields', async () => {
    const res = makeRes();
    await handler(makeReq('PUT', '/api/rest?type=logs&id=l1', { userId: 'victim' }), res);
    expect(res.writeHead).toHaveBeenCalledWith(400, expect.anything());
    expect(docRef.update).not.toHaveBeenCalled();
  });

  it('caps the list limit', async () => {
    const res = makeRes();
    await handler(makeReq('GET', '/api/rest?type=logs&limit=999999'), res);
    expect(collection.limit).toHaveBeenCalledWith(500);
  });

  it('rejects a vehicle update that tries to change ownership only', async () => {
    const res = makeRes();
    await handler(makeReq('PUT', '/api/rest?type=vehicles&id=v1', { userId: 'victim' }), res);
    expect(res.writeHead).toHaveBeenCalledWith(400, expect.anything());
    expect(docRef.update).not.toHaveBeenCalled();
  });

  it('rejects invalid analytics dates', async () => {
    const res = makeRes();
    await handler(makeReq('GET', '/api/rest?type=analytics&startDate=garbage'), res);
    expect(res.writeHead).toHaveBeenCalledWith(400, expect.anything());
  });

  describe('read scopes and vehicle deletes', () => {
    const scopesOnly = async (granted: string[]) => {
      const { hasScope } = await import('../../src/mcp/auth.js');
      vi.mocked(hasScope).mockImplementation((_id, scope) => granted.includes(scope));
    };

    it('rejects reading logs without read:logs (write-only token)', async () => {
      await scopesOnly(['write:logs']);
      const res = makeRes();
      await handler(makeReq('GET', '/api/rest?type=logs'), res);
      expect(res.writeHead).toHaveBeenCalledWith(403, expect.anything());
      expect(collection.get).not.toHaveBeenCalled();
    });

    it('rejects reading vehicles without read:vehicles', async () => {
      await scopesOnly(['read:logs', 'write:vehicles']);
      const res = makeRes();
      await handler(makeReq('GET', '/api/rest?type=vehicles'), res);
      expect(res.writeHead).toHaveBeenCalledWith(403, expect.anything());
    });

    it('rejects analytics without read:logs', async () => {
      await scopesOnly(['read:vehicles']);
      const res = makeRes();
      await handler(makeReq('GET', '/api/rest?type=analytics'), res);
      expect(res.writeHead).toHaveBeenCalledWith(403, expect.anything());
    });

    it('rejects insights without read:logs', async () => {
      await scopesOnly(['read:vehicles']);
      const res = makeRes();
      await handler(makeReq('GET', '/api/rest?type=insights'), res);
      expect(res.writeHead).toHaveBeenCalledWith(403, expect.anything());
      expect(collection.get).not.toHaveBeenCalled();
    });

    it('allows reading logs with read:logs', async () => {
      await scopesOnly(['read:logs']);
      const res = makeRes();
      await handler(makeReq('GET', '/api/rest?type=logs'), res);
      expect(res.writeHead).toHaveBeenCalledWith(200, expect.anything());
    });

    it('refuses to delete a vehicle that still has logs (409)', async () => {
      await scopesOnly(['write:vehicles']);
      const del = vi.fn();
      (docRef as unknown as { delete: typeof del }).delete = del;
      (collection as unknown as { count: () => unknown }).count = () => ({ get: async () => ({ data: () => ({ count: 3 }) }) });
      const res = makeRes();
      await handler(makeReq('DELETE', '/api/rest?type=vehicles&id=v1'), res);
      expect(res.writeHead).toHaveBeenCalledWith(409, expect.anything());
      expect(del).not.toHaveBeenCalled();
    });
  });

  describe('domain invariants: homeCurrency, vehicleId, odometerKm, archiving, analytics', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    function setupFakeDb(opts: {
      profile?: Record<string, unknown> | null;
      vehicles?: Record<string, Record<string, unknown>>;
      logs?: Record<string, Record<string, unknown>>;
      maintenanceLogs?: Record<string, Record<string, unknown>>;
      stations?: Record<string, Record<string, unknown>>;
      useGetAll?: boolean;
      useStartAfter?: boolean;
    }) {
      const addedLogs: Record<string, unknown>[] = [];
      const addedMaintenance: Record<string, unknown>[] = [];
      const updatedDocs: { path: string; data: Record<string, unknown> }[] = [];
      const deletedDocs: string[] = [];
      const batchUpdates: { path: string; data: Record<string, unknown> }[] = [];
      const batchCommit = vi.fn(async () => {});
      const getAllCalls: string[][] = [];
      const limitCalls: Array<{ col: string; limit: number | undefined }> = [];
      const queryCalls: Array<{ col: string; filters: [string, string, unknown][] }> = [];
      let stationDocGetCalls = 0;

      const makeStationSnap = (id: string) => {
        const d = opts.stations?.[id];
        return d ? { exists: true, id, data: () => d } : { exists: false, id, data: () => undefined };
      };

      const makeDocRef = (col: string, id: string) => {
        if ((col === 'stations' || col === 'vehicles' || col === 'maintenanceLogs') && id.includes('/')) {
          throw new Error(`Invalid doc id for ${col}: ${id}`);
        }
        return {
          id,
          path: `${col}/${id}`,
          get: async () => {
            if (col === 'userProfiles') {
              return opts.profile
                ? { exists: true, id, data: () => opts.profile }
                : { exists: false, id, data: () => undefined };
            }
            if (col === 'vehicles') {
              const d = opts.vehicles?.[id];
              return d ? { exists: true, id, data: () => d } : { exists: false, id, data: () => undefined };
            }
            if (col === 'fuelLogs') {
              const d = opts.logs?.[id];
              return d ? { exists: true, id, data: () => d } : { exists: false, id, data: () => undefined };
            }
            if (col === 'maintenanceLogs') {
              const d = opts.maintenanceLogs?.[id];
              return d ? { exists: true, id, data: () => d } : { exists: false, id, data: () => undefined };
            }
            if (col === 'stations') {
              stationDocGetCalls += 1;
              return makeStationSnap(id);
            }
            return { exists: false, id, data: () => undefined };
          },
          update: vi.fn(async (data: Record<string, unknown>) => {
            updatedDocs.push({ path: `${col}/${id}`, data });
          }),
          delete: vi.fn(async () => {
            deletedDocs.push(`${col}/${id}`);
          }),
        };
      };

      const filterSource = (col: string, filters: [string, string, unknown][]) => {
        const source =
          col === 'vehicles' ? (opts.vehicles ?? {})
            : col === 'fuelLogs' ? (opts.logs ?? {})
              : col === 'maintenanceLogs' ? (opts.maintenanceLogs ?? {})
                : col === 'stations' ? (opts.stations ?? {})
                  : {};
        return Object.entries(source)
          .filter(([, d]) => filters.every(([f, op, v]) => {
            if (op === '==') return d[f] === v;
            if (op === '>=' || op === '<' || op === '<=') {
              const lhs = (d[f] as { toMillis?: () => number } | undefined)?.toMillis?.();
              const rhs = (v as { toMillis?: () => number } | undefined)?.toMillis?.();
              if (typeof lhs === 'number' && typeof rhs === 'number') {
                if (op === '>=') return lhs >= rhs;
                if (op === '<') return lhs < rhs;
                return lhs <= rhs;
              }
            }
            return true;
          }));
      };

      const makeQuery = (
        col: string,
        filters: [string, string, unknown][] = [],
        limitVal?: number,
        offset = 0,
      ) => ({
        where: (field: string, op: string, val: unknown) => makeQuery(col, [...filters, [field, op, val]], limitVal, offset),
        orderBy: () => makeQuery(col, filters, limitVal, offset),
        ...(opts.useStartAfter
          ? {
              startAfter: (cursor: { id: string }) => {
                const all = filterSource(col, filters);
                const idx = all.findIndex(([id]) => id === cursor.id);
                return makeQuery(col, filters, limitVal, idx >= 0 ? idx + 1 : all.length);
              },
            }
          : {}),
        limit: (n?: number) => {
          limitCalls.push({ col, limit: n });
          return makeQuery(col, filters, n, offset);
        },
        count: () => ({
          get: async () => ({
            data: () => ({ count: filterSource(col, filters).length }),
          }),
        }),
        get: async () => {
          queryCalls.push({ col, filters });
          const filtered = filterSource(col, filters);
          const sliced = offset > 0 ? filtered.slice(offset) : filtered;
          const bounded = typeof limitVal === 'number' ? sliced.slice(0, limitVal) : sliced;
          const docs = bounded.map(([id, d]) => ({
            id,
            ref: makeDocRef(col, id),
            data: () => d,
          }));
          return { docs };
        },
      });

      const db = {
        collection: (col: string) => ({
          doc: (id: string) => makeDocRef(col, id),
          add: vi.fn(async (data: Record<string, unknown>) => {
            if (col === 'maintenanceLogs') {
              addedMaintenance.push(data);
              return { id: `new-maint-${addedMaintenance.length}` };
            }
            addedLogs.push(data);
            return { id: `new-${addedLogs.length}` };
          }),
          ...makeQuery(col),
        }),
        ...(opts.useGetAll
          ? {
              getAll: vi.fn(async (...refs: { id: string }[]) => {
                getAllCalls.push(refs.map((r) => r.id));
                return refs.map((r) => makeStationSnap(r.id));
              }),
            }
          : {}),
        batch: () => ({
          update: (ref: { path: string }, data: Record<string, unknown>) => {
            batchUpdates.push({ path: ref.path, data });
          },
          commit: batchCommit,
        }),
      };

      return {
        db,
        addedLogs,
        addedMaintenance,
        updatedDocs,
        deletedDocs,
        batchUpdates,
        batchCommit,
        getAllCalls,
        limitCalls,
        queryCalls,
        getStationDocGetCalls: () => stationDocGetCalls,
      };
    }

    it('stamps homeCurrency from userProfiles on POST /api/rest?type=logs and falls back to EUR when empty', async () => {
      const { getAdminDb } = await import('../../src/mcp/firebase-admin.js');
      const { db, addedLogs } = setupFakeDb({ profile: { homeCurrency: 'GBP' } });
      vi.mocked(getAdminDb).mockReturnValue(db as never);

      const res = makeRes();
      await handler(makeReq('POST', '/api/rest?type=logs', { brand: 'Shell', cost: 50, distanceKm: 400, fuelAmountLiters: 35 }), res);
      expect(res.writeHead).toHaveBeenCalledWith(201, expect.anything());
      expect(addedLogs[0]).toMatchObject({ homeCurrency: 'GBP', userId: 'user123' });

      const blank = setupFakeDb({ profile: { homeCurrency: '   ' } });
      vi.mocked(getAdminDb).mockReturnValue(blank.db as never);
      const resBlank = makeRes();
      await handler(makeReq('POST', '/api/rest?type=logs', { brand: 'Shell', cost: 50, distanceKm: 400, fuelAmountLiters: 35 }), resBlank);
      expect(resBlank.writeHead).toHaveBeenCalledWith(201, expect.anything());
      expect(blank.addedLogs[0]).toMatchObject({ homeCurrency: 'EUR', userId: 'user123' });
    });

    it('rejects POST/PUT with missing or foreign vehicleId (400)', async () => {
      const { getAdminDb } = await import('../../src/mcp/firebase-admin.js');
      const { db, addedLogs, updatedDocs } = setupFakeDb({
        vehicles: { other: { userId: 'victim', isDefault: true } },
        logs: { l1: { userId: 'user123', vehicleId: 'v1', cost: 50, distanceKm: 400, fuelAmountLiters: 35 } },
      });
      vi.mocked(getAdminDb).mockReturnValue(db as never);

      const resMissing = makeRes();
      await handler(makeReq('POST', '/api/rest?type=logs', { brand: 'Shell', cost: 50, distanceKm: 400, fuelAmountLiters: 35, vehicleId: 'missing' }), resMissing);
      expect(resMissing.writeHead).toHaveBeenCalledWith(400, expect.anything());

      const resForeign = makeRes();
      await handler(makeReq('POST', '/api/rest?type=logs', { brand: 'Shell', cost: 50, distanceKm: 400, fuelAmountLiters: 35, vehicleId: 'other' }), resForeign);
      expect(resForeign.writeHead).toHaveBeenCalledWith(400, expect.anything());
      expect(addedLogs).toHaveLength(0);

      const resPut = makeRes();
      await handler(makeReq('PUT', '/api/rest?type=logs&id=l1', { vehicleId: 'other' }), resPut);
      expect(resPut.writeHead).toHaveBeenCalledWith(400, expect.anything());
      expect(updatedDocs).toHaveLength(0);
    });

    it('validates odometerKm ordering on POST and PUT (allowing self-update)', async () => {
      const { getAdminDb } = await import('../../src/mcp/firebase-admin.js');
      const ts = (iso: string) => ({ toMillis: () => new Date(iso).getTime() });
      const { db, addedLogs, updatedDocs } = setupFakeDb({
        profile: { homeCurrency: 'EUR' },
        vehicles: { v1: { userId: 'user123' } },
        logs: {
          l1: { userId: 'user123', vehicleId: 'v1', odometerKm: 1000, timestamp: ts('2026-01-01T10:00:00Z') },
          l2: { userId: 'user123', vehicleId: 'v1', odometerKm: 1500, timestamp: ts('2026-01-10T10:00:00Z') },
        },
      });
      vi.mocked(getAdminDb).mockReturnValue(db as never);

      // Violates previous reading (<= 1000)
      const resLow = makeRes();
      await handler(makeReq('POST', '/api/rest?type=logs', {
        brand: 'Shell', cost: 50, distanceKm: 100, fuelAmountLiters: 10,
        vehicleId: 'v1', odometerKm: 950, timestamp: '2026-01-05T10:00:00Z',
      }), resLow);
      expect(resLow.writeHead).toHaveBeenCalledWith(400, expect.anything());

      // Violates next reading (>= 1500)
      const resHigh = makeRes();
      await handler(makeReq('POST', '/api/rest?type=logs', {
        brand: 'Shell', cost: 50, distanceKm: 100, fuelAmountLiters: 10,
        vehicleId: 'v1', odometerKm: 1600, timestamp: '2026-01-05T10:00:00Z',
      }), resHigh);
      expect(resHigh.writeHead).toHaveBeenCalledWith(400, expect.anything());
      expect(addedLogs).toHaveLength(0);

      // Valid between 1000 and 1500
      const resOk = makeRes();
      await handler(makeReq('POST', '/api/rest?type=logs', {
        brand: 'Shell', cost: 50, distanceKm: 250, fuelAmountLiters: 20,
        vehicleId: 'v1', odometerKm: 1250, timestamp: '2026-01-05T10:00:00Z',
      }), resOk);
      expect(resOk.writeHead).toHaveBeenCalledWith(201, expect.anything());
      expect(addedLogs).toHaveLength(1);

      // PUT updating l2's own odometerKm to 1600 (> 1000) succeeds (excludeId ignores l2's old 1500)
      const resPutOk = makeRes();
      await handler(makeReq('PUT', '/api/rest?type=logs&id=l2', { odometerKm: 1600 }), resPutOk);
      expect(resPutOk.writeHead).toHaveBeenCalledWith(200, expect.anything());
      expect(updatedDocs).toEqual([{ path: 'fuelLogs/l2', data: { odometerKm: 1600 } }]);

      // PUT updating l2's odometerKm below l1 (900) fails (400)
      const resPutBad = makeRes();
      await handler(makeReq('PUT', '/api/rest?type=logs&id=l2', { odometerKm: 900 }), resPutBad);
      expect(resPutBad.writeHead).toHaveBeenCalledWith(400, expect.anything());
    });

    it('clears isDefault and promotes next active vehicle when archiving default via PUT', async () => {
      const { getAdminDb } = await import('../../src/mcp/firebase-admin.js');
      const { db, batchUpdates, batchCommit } = setupFakeDb({
        vehicles: {
          v1: { userId: 'user123', isDefault: true, isArchived: false },
          v2: { userId: 'user123', isDefault: false, isArchived: true },
          v3: { userId: 'user123', isDefault: false, isArchived: false },
        },
      });
      vi.mocked(getAdminDb).mockReturnValue(db as never);

      const res = makeRes();
      await handler(makeReq('PUT', '/api/rest?type=vehicles&id=v1', { isArchived: true }), res);
      expect(res.writeHead).toHaveBeenCalledWith(200, expect.anything());
      expect(batchUpdates).toEqual([
        { path: 'vehicles/v1', data: { isArchived: true, isDefault: false } },
        { path: 'vehicles/v3', data: { isDefault: true } },
      ]);
      expect(batchCommit).toHaveBeenCalledTimes(1);
    });

    it('rejects setting an archived vehicle as default via PUT unless unarchived in the same request', async () => {
      const { getAdminDb } = await import('../../src/mcp/firebase-admin.js');
      const { db, updatedDocs, batchUpdates, batchCommit } = setupFakeDb({
        vehicles: {
          v1: { userId: 'user123', isDefault: true, isArchived: false },
          v2: { userId: 'user123', isDefault: false, isArchived: true },
        },
      });
      vi.mocked(getAdminDb).mockReturnValue(db as never);

      const resBlocked = makeRes();
      await handler(makeReq('PUT', '/api/rest?type=vehicles&id=v2', { isDefault: true }), resBlocked);
      expect(resBlocked.writeHead).toHaveBeenCalledWith(400, expect.anything());
      expect(resBlocked.end).toHaveBeenCalledWith(expect.stringContaining('Archived vehicles cannot be set as default'));
      expect(updatedDocs).toHaveLength(0);
      expect(batchUpdates).toHaveLength(0);

      const resUnarchive = makeRes();
      await handler(makeReq('PUT', '/api/rest?type=vehicles&id=v2', { isArchived: false, isDefault: true }), resUnarchive);
      expect(resUnarchive.writeHead).toHaveBeenCalledWith(200, expect.anything());
      expect(batchUpdates).toEqual([
        { path: 'vehicles/v1', data: { isDefault: false } },
        { path: 'vehicles/v2', data: { isArchived: false, isDefault: true } },
      ]);
      expect(batchCommit).toHaveBeenCalledTimes(1);
    });

    it('computes analytics efficiency with full-to-full intervals and includes mpgUS', async () => {
      const { hasScope } = await import('../../src/mcp/auth.js');
      const { getAdminDb } = await import('../../src/mcp/firebase-admin.js');
      vi.mocked(hasScope).mockImplementation((_id, s) => s === 'read:logs');
      const ts = (iso: string) => ({ toMillis: () => new Date(iso).getTime() });
      const { db } = setupFakeDb({
        profile: { homeCurrency: 'EUR' },
        logs: {
          l1: { userId: 'user123', vehicleId: 'v1', cost: 60, distanceKm: 500, fuelAmountLiters: 40, fillType: 'full', timestamp: ts('2026-01-01T10:00:00Z') },
          l2: { userId: 'user123', vehicleId: 'v1', cost: 30, distanceKm: 200, fuelAmountLiters: 20, fillType: 'partial', timestamp: ts('2026-01-05T10:00:00Z') },
          // l2 is unclosed trailing partial; only l1's 500km / 40L = 12.5 km/L should count!
        },
      });
      vi.mocked(getAdminDb).mockReturnValue(db as never);

      const res = makeRes();
      await handler(makeReq('GET', '/api/rest?type=analytics'), res);
      expect(res.writeHead).toHaveBeenCalledWith(200, expect.anything());
      const body = JSON.parse(vi.mocked(res.end).mock.calls[0][0] as string);
      expect(body.logCount).toBe(2);
      expect(body.totalSpent).toBe(90);
      expect(body.totalFuelLiters).toBe(60);
      expect(body.totalDistanceKm).toBe(700);
      expect(body.efficiency.kml).toBeCloseTo(12.5, 5);
      expect(body.efficiency.l100km).toBeCloseTo(8, 5);
      expect(body.efficiency.mpgUS).toBeGreaterThan(29);
      expect(body.efficiency.mpgUK).toBeGreaterThan(35);
    });

    it('computes driver insights (forecast, anomalies, refuels, stations, brands) and filters by vehicleId', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));

      const { hasScope } = await import('../../src/mcp/auth.js');
      const { getAdminDb } = await import('../../src/mcp/firebase-admin.js');
      vi.mocked(hasScope).mockImplementation((_id, s) => s === 'read:logs');
      const ts = (iso: string) => ({ toMillis: () => new Date(iso).getTime() });
      const { db } = setupFakeDb({
        profile: { homeCurrency: 'EUR', monthlyBudget: 250 },
        vehicles: {
          v1: { userId: 'user123', name: 'Corolla', isArchived: false },
          v2: { userId: 'user123', name: 'Civic', isArchived: false },
        },
        stations: {
          s1: { name: 'Circle K M50', brand: 'Circle K' },
          s2: { name: 'Shell N7', brand: 'Shell' },
        },
        logs: {
          l1: { userId: 'user123', vehicleId: 'v1', stationId: 's1', brand: 'Circle K', cost: 45, distanceKm: 600, fuelAmountLiters: 30, fillType: 'full', homeCurrency: 'EUR', timestamp: ts('2026-10-26T10:00:00Z') },
          l2: { userId: 'user123', vehicleId: 'v1', stationId: 's2', brand: 'Shell', cost: 54, distanceKm: 600, fuelAmountLiters: 30, fillType: 'full', homeCurrency: 'EUR', timestamp: ts('2026-11-05T10:00:00Z') },
          l3: { userId: 'user123', vehicleId: 'v1', stationId: 's1', brand: 'circle-k', cost: 45, distanceKm: 600, fuelAmountLiters: 30, fillType: 'full', homeCurrency: 'EUR', timestamp: ts('2026-11-15T10:00:00Z') },
          l4: { userId: 'user123', vehicleId: 'v1', stationId: 's2', brand: 'Shell', cost: 54, distanceKm: 450, fuelAmountLiters: 30, fillType: 'full', homeCurrency: 'EUR', timestamp: ts('2026-12-03T10:00:00Z') },
          l5: { userId: 'user123', vehicleId: 'v1', stationId: 's1', brand: 'Circle K', cost: 45, distanceKm: 420, fuelAmountLiters: 30, fillType: 'full', homeCurrency: 'EUR', timestamp: ts('2026-12-13T10:00:00Z') },
          l6: { userId: 'user123', vehicleId: 'v2', stationId: 's2', brand: 'Maxol', cost: 50, distanceKm: 500, fuelAmountLiters: 25, fillType: 'full', homeCurrency: 'EUR', timestamp: ts('2026-12-10T10:00:00Z') },
          lOld: { userId: 'user123', vehicleId: 'v1', brand: 'LegacyFuel', cost: 60, distanceKm: 500, fuelAmountLiters: 30, fillType: 'full', homeCurrency: 'EUR', timestamp: ts('2025-10-01T10:00:00Z') },
        },
      });
      vi.mocked(getAdminDb).mockReturnValue(db as never);

      const resAll = makeRes();
      await handler(makeReq('GET', '/api/rest?type=insights'), resAll);
      expect(resAll.writeHead).toHaveBeenCalledWith(200, expect.anything());
      const allBody = JSON.parse(vi.mocked(resAll.end).mock.calls[0][0] as string);
      expect(allBody.homeCurrency).toBe('EUR');
      expect(allBody.vehicleId).toBeNull();
      expect(allBody.forecast).toMatchObject({ mtdSpend: 149, budget: 250, status: 'over_pace' });
      expect(allBody.anomalies).toHaveLength(1);
      expect(allBody.anomalies[0]).toMatchObject({
        vehicleId: 'v1',
        vehicleName: 'Corolla',
        baselineKmPerLitre: 20,
        recentKmPerLitre: 14,
        dropPercent: 30,
      });
      expect(allBody.refuelPredictions).toHaveLength(1);
      expect(allBody.refuelPredictions[0]).toMatchObject({
        vehicleId: 'v1',
        vehicleName: 'Corolla',
        medianIntervalDays: 10,
        isOverdue: false,
        estimatedCost: 45,
        avgPricePerLitre: 1.5,
      });
      expect(allBody.bestValueStations[0]).toMatchObject({
        key: 'station:s1',
        label: 'Circle K M50',
        stationId: 's1',
        brand: 'Circle K',
        avgPricePerLitre: 1.5,
        visitCount: 3,
      });
      expect(allBody.canonicalBrands).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: 'circle k', label: 'Circle K', count: 3, variants: ['Circle K', 'circle-k'] }),
          expect.objectContaining({ key: 'maxol', label: 'Maxol', count: 1 }),
        ]),
      );
      expect(allBody.canonicalBrands.some((b: { key: string }) => b.key === 'legacyfuel')).toBe(false);

      const resFiltered = makeRes();
      await handler(makeReq('GET', '/api/rest?type=insights&vehicleId=v1'), resFiltered);
      expect(resFiltered.writeHead).toHaveBeenCalledWith(200, expect.anything());
      const filteredBody = JSON.parse(vi.mocked(resFiltered.end).mock.calls[0][0] as string);
      expect(filteredBody.vehicleId).toBe('v1');
      expect(filteredBody.forecast.mtdSpend).toBe(99);
      expect(filteredBody.canonicalBrands.some((b: { key: string }) => b.key === 'maxol')).toBe(false);
    });

    it('skips stations lookup when logs have no stationId', async () => {
      const { hasScope } = await import('../../src/mcp/auth.js');
      const { getAdminDb } = await import('../../src/mcp/firebase-admin.js');
      vi.mocked(hasScope).mockImplementation((_id, s) => s === 'read:logs');
      const { db } = setupFakeDb({ profile: { homeCurrency: 'USD' }, logs: {} });
      const collectionSpy = vi.spyOn(db, 'collection');
      vi.mocked(getAdminDb).mockReturnValue(db as never);

      const res = makeRes();
      await handler(makeReq('GET', '/api/rest?type=insights'), res);
      expect(res.writeHead).toHaveBeenCalledWith(200, expect.anything());
      const body = JSON.parse(vi.mocked(res.end).mock.calls[0][0] as string);
      expect(body.homeCurrency).toBe('USD');
      expect(body.forecast).toMatchObject({ mtdSpend: 0, projectedTotal: 0, budget: null, status: 'no_budget' });
      expect(collectionSpy).not.toHaveBeenCalledWith('stations');
    });

    it('batches station lookups via db.getAll and skips corrupt stationId containing /', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));

      const { hasScope } = await import('../../src/mcp/auth.js');
      const { getAdminDb } = await import('../../src/mcp/firebase-admin.js');
      vi.mocked(hasScope).mockImplementation((_id, s) => s === 'read:logs');
      const ts = (iso: string) => ({ toMillis: () => new Date(iso).getTime() });
      const { db, getAllCalls, getStationDocGetCalls } = setupFakeDb({
        useGetAll: true,
        profile: { homeCurrency: 'EUR' },
        vehicles: { v1: { userId: 'user123', name: 'Corolla' } },
        stations: {
          s1: { name: 'Circle K M50', brand: 'Circle K' },
          s2: { name: 'Shell N7', brand: 'Shell' },
        },
        logs: {
          l1: { userId: 'user123', vehicleId: 'v1', stationId: 's1', brand: 'Circle K', cost: 45, distanceKm: 500, fuelAmountLiters: 30, homeCurrency: 'EUR', timestamp: ts('2026-12-01T10:00:00Z') },
          l2: { userId: 'user123', vehicleId: 'v1', stationId: 's1', brand: 'Circle K', cost: 45, distanceKm: 500, fuelAmountLiters: 30, homeCurrency: 'EUR', timestamp: ts('2026-12-05T10:00:00Z') },
          l3: { userId: 'user123', vehicleId: 'v1', stationId: 's2', brand: 'Shell', cost: 60, distanceKm: 500, fuelAmountLiters: 30, homeCurrency: 'EUR', timestamp: ts('2026-12-08T10:00:00Z') },
          lBad: { userId: 'user123', vehicleId: 'v1', stationId: 'stations/corrupt', brand: 'Shell', cost: 60, distanceKm: 500, fuelAmountLiters: 30, homeCurrency: 'EUR', timestamp: ts('2026-12-10T10:00:00Z') },
          lBlank: { userId: 'user123', vehicleId: 'v1', stationId: '   ', brand: 'Shell', cost: 60, distanceKm: 500, fuelAmountLiters: 30, homeCurrency: 'EUR', timestamp: ts('2026-12-12T10:00:00Z') },
        },
      });
      vi.mocked(getAdminDb).mockReturnValue(db as never);

      const res = makeRes();
      await handler(makeReq('GET', '/api/rest?type=insights'), res);
      expect(res.writeHead).toHaveBeenCalledWith(200, expect.anything());
      const body = JSON.parse(vi.mocked(res.end).mock.calls[0][0] as string);
      expect(getAllCalls).toEqual([['s1', 's2']]);
      expect(getStationDocGetCalls()).toBe(0);
      expect(body.bestValueStations[0]).toMatchObject({
        key: 'station:s1',
        label: 'Circle K M50',
        stationId: 's1',
      });
    });

    describe('maintenance and maintenance_reminders', () => {
      const scopesOnly = async (granted: string[]) => {
        const { hasScope } = await import('../../src/mcp/auth.js');
        vi.mocked(hasScope).mockImplementation((_id, scope) => granted.includes(scope));
      };

      it('enforces read:vehicles and write:vehicles scopes (403)', async () => {
        await scopesOnly(['read:logs', 'write:logs']);
        for (const [method, url] of [
          ['GET', '/api/rest?type=maintenance'],
          ['GET', '/api/rest?type=maintenance_reminders'],
        ] as const) {
          const res = makeRes();
          await handler(makeReq(method, url), res);
          expect(res.writeHead).toHaveBeenCalledWith(403, expect.anything());
        }

        await scopesOnly(['read:vehicles']);
        for (const [method, url, body] of [
          ['POST', '/api/rest?type=maintenance', { vehicleId: 'v1', category: 'oil_change', title: 'Oil', cost: 50 }],
          ['PUT', '/api/rest?type=maintenance&id=m1', { cost: 60 }],
          ['DELETE', '/api/rest?type=maintenance&id=m1', undefined],
        ] as const) {
          const res = makeRes();
          await handler(makeReq(method, url, body), res);
          expect(res.writeHead).toHaveBeenCalledWith(403, expect.anything());
        }
      });

      it('rejects unowned, missing, or slash-containing vehicleId on POST (400)', async () => {
        await scopesOnly(['read:vehicles', 'write:vehicles']);
        const { getAdminDb } = await import('../../src/mcp/firebase-admin.js');
        const { db, addedMaintenance } = setupFakeDb({
          vehicles: {
            v1: { userId: 'user123', name: 'Corolla' },
            foreign: { userId: 'victim', name: 'Civic' },
          },
        });
        vi.mocked(getAdminDb).mockReturnValue(db as never);

        for (const badVehicleId of ['missing', 'foreign', 'vehicles/v1']) {
          const res = makeRes();
          await handler(
            makeReq('POST', '/api/rest?type=maintenance', {
              vehicleId: badVehicleId,
              category: 'oil_change',
              title: 'Oil change',
              cost: 80,
            }),
            res,
          );
          expect(res.writeHead).toHaveBeenCalledWith(400, expect.anything());
          expect(res.end).toHaveBeenCalledWith(expect.stringContaining('Invalid vehicleId'));
        }
        expect(addedMaintenance).toHaveLength(0);
      });

      it('creates, lists, updates, and deletes maintenance logs while enforcing ownership and validation', async () => {
        await scopesOnly(['read:vehicles', 'write:vehicles']);
        const { getAdminDb } = await import('../../src/mcp/firebase-admin.js');
        const ts = (iso: string) => ({ toMillis: () => new Date(iso).getTime(), toDate: () => new Date(iso) });
        const { db, addedMaintenance, updatedDocs, deletedDocs } = setupFakeDb({
          profile: { homeCurrency: 'GBP' },
          vehicles: {
            v1: { userId: 'user123', name: 'Corolla' },
            v2: { userId: 'user123', name: 'Van' },
            foreignVeh: { userId: 'victim', name: 'Other' },
          },
          maintenanceLogs: {
            m1: {
              userId: 'user123',
              vehicleId: 'v1',
              category: 'oil_change',
              title: 'Oil service',
              cost: 90,
              odometerKm: 50000,
              nextDueOdometerKm: 60000,
              nextDueDate: ts('2027-01-01T00:00:00Z'),
              timestamp: ts('2026-06-01T10:00:00Z'),
            },
            m2: {
              userId: 'user123',
              vehicleId: 'v2',
              category: 'tyres',
              title: 'Front tyres',
              cost: 240,
              timestamp: ts('2026-05-01T10:00:00Z'),
            },
            foreignLog: {
              userId: 'victim',
              vehicleId: 'foreignVeh',
              category: 'service',
              title: 'Foreign',
              cost: 100,
              timestamp: ts('2026-05-01T10:00:00Z'),
            },
          },
        });
        vi.mocked(getAdminDb).mockReturnValue(db as never);

        // POST valid maintenance log with optional nextDueDate & cost=0
        const postRes = makeRes();
        await handler(
          makeReq('POST', '/api/rest?type=maintenance', {
            vehicleId: 'v1',
            category: 'inspection',
            title: 'NCT Check',
            cost: 0,
            odometerKm: 51000,
            nextDueOdometerKm: 70000,
            nextDueDate: '2027-06-01T00:00:00Z',
            provider: 'NCT Centre',
            userId: 'victim',
          }),
          postRes,
        );
        expect(postRes.writeHead).toHaveBeenCalledWith(201, expect.anything());
        expect(JSON.parse(vi.mocked(postRes.end).mock.calls[0][0] as string)).toEqual({ id: 'new-maint-1' });
        expect(addedMaintenance).toHaveLength(1);
        expect(addedMaintenance[0]).toMatchObject({
          userId: 'user123',
          vehicleId: 'v1',
          category: 'inspection',
          title: 'NCT Check',
          cost: 0,
          homeCurrency: 'GBP',
          odometerKm: 51000,
          nextDueOdometerKm: 70000,
          provider: 'NCT Centre',
          source: 'api',
          schemaVersion: 2,
        });
        expect((addedMaintenance[0].timestamp as { toDate: () => Date }).toDate()).toBeInstanceOf(Date);
        expect((addedMaintenance[0].nextDueDate as { toDate: () => Date }).toDate().toISOString()).toBe('2027-06-01T00:00:00.000Z');

        // GET all and filtered by vehicleId + limit
        const getRes = makeRes();
        await handler(makeReq('GET', '/api/rest?type=maintenance&vehicleId=v1&limit=5'), getRes);
        expect(getRes.writeHead).toHaveBeenCalledWith(200, expect.anything());
        const getBody = JSON.parse(vi.mocked(getRes.end).mock.calls[0][0] as string);
        expect(getBody.maintenance).toHaveLength(1);
        expect(getBody.maintenance[0]).toMatchObject({
          id: 'm1',
          vehicleId: 'v1',
          timestamp: '2026-06-01T10:00:00.000Z',
          nextDueDate: '2027-01-01T00:00:00.000Z',
        });

        // PUT updates valid fields including Timestamp conversion & rejects bad id / empty / foreign vehicle / wrong owner
        const putRes = makeRes();
        await handler(
          makeReq('PUT', '/api/rest?type=maintenance&id=m1', {
            cost: 95,
            nextDueDate: '2027-02-01T00:00:00Z',
            userId: 'victim',
          }),
          putRes,
        );
        expect(putRes.writeHead).toHaveBeenCalledWith(200, expect.anything());
        expect(updatedDocs).toHaveLength(1);
        expect(updatedDocs[0].path).toBe('maintenanceLogs/m1');
        expect(updatedDocs[0].data.cost).toBe(95);
        expect(updatedDocs[0].data).not.toHaveProperty('userId');
        expect((updatedDocs[0].data.nextDueDate as { toDate: () => Date }).toDate().toISOString()).toBe('2027-02-01T00:00:00.000Z');

        const putEmpty = makeRes();
        await handler(makeReq('PUT', '/api/rest?type=maintenance&id=m1', { userId: 'victim' }), putEmpty);
        expect(putEmpty.writeHead).toHaveBeenCalledWith(400, expect.anything());

        const putBadId = makeRes();
        await handler(makeReq('PUT', '/api/rest?type=maintenance&id=bad/id', { cost: 10 }), putBadId);
        expect(putBadId.writeHead).toHaveBeenCalledWith(400, expect.anything());

        const putForeignVehicle = makeRes();
        await handler(makeReq('PUT', '/api/rest?type=maintenance&id=m1', { vehicleId: 'foreignVeh' }), putForeignVehicle);
        expect(putForeignVehicle.writeHead).toHaveBeenCalledWith(400, expect.anything());

        const putForeignDoc = makeRes();
        await handler(makeReq('PUT', '/api/rest?type=maintenance&id=foreignLog', { cost: 10 }), putForeignDoc);
        expect(putForeignDoc.writeHead).toHaveBeenCalledWith(404, expect.anything());

        const putMissingDoc = makeRes();
        await handler(makeReq('PUT', '/api/rest?type=maintenance&id=nope', { cost: 10 }), putMissingDoc);
        expect(putMissingDoc.writeHead).toHaveBeenCalledWith(404, expect.anything());

        // DELETE own doc, 404 on wrong-owner/missing, 400 on invalid id
        const delForeign = makeRes();
        await handler(makeReq('DELETE', '/api/rest?type=maintenance&id=foreignLog'), delForeign);
        expect(delForeign.writeHead).toHaveBeenCalledWith(404, expect.anything());

        const delMissing = makeRes();
        await handler(makeReq('DELETE', '/api/rest?type=maintenance&id=nope'), delMissing);
        expect(delMissing.writeHead).toHaveBeenCalledWith(404, expect.anything());

        const delBadId = makeRes();
        await handler(makeReq('DELETE', '/api/rest?type=maintenance&id=bad/id'), delBadId);
        expect(delBadId.writeHead).toHaveBeenCalledWith(400, expect.anything());

        const delOk = makeRes();
        await handler(makeReq('DELETE', '/api/rest?type=maintenance&id=m1'), delOk);
        expect(delOk.writeHead).toHaveBeenCalledWith(200, expect.anything());
        expect(deletedDocs).toEqual(['maintenanceLogs/m1']);
      });

      it('evaluates maintenance_reminders across fuelLogs and maintenanceLogs odometers and filters by vehicleId', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));

        await scopesOnly(['read:vehicles']);
        const { getAdminDb } = await import('../../src/mcp/firebase-admin.js');
        const ts = (iso: string) => ({ toMillis: () => new Date(iso).getTime(), toDate: () => new Date(iso) });
        const { db } = setupFakeDb({
          logs: {
            f1: { userId: 'user123', vehicleId: 'v1', odometerKm: 60500, timestamp: ts('2026-12-10T10:00:00Z') },
          },
          maintenanceLogs: {
            mOverdue: {
              userId: 'user123',
              vehicleId: 'v1',
              category: 'oil_change',
              title: 'Oil & Filter',
              cost: 90,
              odometerKm: 50000,
              nextDueOdometerKm: 60000,
              timestamp: ts('2026-06-01T10:00:00Z'),
            },
            mDueSoon: {
              userId: 'user123',
              vehicleId: 'v2',
              category: 'inspection',
              title: 'NCT Inspection',
              cost: 55,
              nextDueDate: ts('2026-12-25T12:00:00Z'),
              timestamp: ts('2026-01-01T10:00:00Z'),
            },
            mUpcoming: {
              userId: 'user123',
              vehicleId: 'v1',
              category: 'tyres',
              title: 'Tyre Rotation',
              cost: 40,
              odometerKm: 60100,
              nextDueOdometerKm: 65000,
              timestamp: ts('2026-12-01T10:00:00Z'),
            },
          },
        });
        vi.mocked(getAdminDb).mockReturnValue(db as never);

        const resAll = makeRes();
        await handler(makeReq('GET', '/api/rest?type=maintenance_reminders'), resAll);
        expect(resAll.writeHead).toHaveBeenCalledWith(200, expect.anything());
        const allBody = JSON.parse(vi.mocked(resAll.end).mock.calls[0][0] as string);
        expect(allBody.count).toBe(3);
        expect(allBody.reminders.map((r: { recordId: string; status: string; kmRemaining: number | null; daysRemaining: number | null }) => ({
          recordId: r.recordId,
          status: r.status,
          kmRemaining: r.kmRemaining,
          daysRemaining: r.daysRemaining,
        }))).toEqual([
          { recordId: 'mOverdue', status: 'overdue', kmRemaining: -500, daysRemaining: null },
          { recordId: 'mDueSoon', status: 'due_soon', kmRemaining: null, daysRemaining: 10 },
          { recordId: 'mUpcoming', status: 'upcoming', kmRemaining: 4500, daysRemaining: null },
        ]);

        const resVeh = makeRes();
        await handler(makeReq('GET', '/api/rest?type=maintenance_reminders&vehicleId=v2'), resVeh);
        expect(resVeh.writeHead).toHaveBeenCalledWith(200, expect.anything());
        const vehBody = JSON.parse(vi.mocked(resVeh.end).mock.calls[0][0] as string);
        expect(vehBody.count).toBe(1);
        expect(vehBody.reminders[0].recordId).toBe('mDueSoon');
      });

      it('bounds fractional limit=0.5 to DEFAULT_LIST_LIMIT (100) rather than 0', async () => {
        expect(parseLimit('0.5')).toBe(DEFAULT_LIST_LIMIT);

        await scopesOnly(['read:vehicles']);
        const { getAdminDb } = await import('../../src/mcp/firebase-admin.js');
        const ts = (iso: string) => ({ toMillis: () => new Date(iso).getTime(), toDate: () => new Date(iso) });
        const { db, limitCalls } = setupFakeDb({
          maintenanceLogs: {
            m1: { userId: 'user123', vehicleId: 'v1', category: 'oil_change', title: 'Oil', cost: 80, timestamp: ts('2026-06-01T10:00:00Z') },
          },
        });
        vi.mocked(getAdminDb).mockReturnValue(db as never);

        const res = makeRes();
        await handler(makeReq('GET', '/api/rest?type=maintenance&limit=0.5'), res);
        expect(res.writeHead).toHaveBeenCalledWith(200, expect.anything());
        expect(limitCalls).toEqual([{ col: 'maintenanceLogs', limit: DEFAULT_LIST_LIMIT }]);
        const body = JSON.parse(vi.mocked(res.end).mock.calls[0][0] as string);
        expect(body.maintenance).toHaveLength(1);
      });

      it('rejects out-of-range Firestore Timestamp dates with 400 and accepts boundary dates', async () => {
        await scopesOnly(['read:logs', 'write:logs', 'write:vehicles']);
        const { getAdminDb } = await import('../../src/mcp/firebase-admin.js');
        const { db, addedMaintenance, addedLogs } = setupFakeDb({
          profile: { homeCurrency: 'EUR' },
          vehicles: { v1: { userId: 'user123', name: 'Corolla' } },
        });
        vi.mocked(getAdminDb).mockReturnValue(db as never);

        for (const badDate of [
          '10000-01-01T00:00:00Z',
          '+010000-01-01T00:00:00Z',
          '10000-01-01',
          '0000-12-31T23:59:59Z',
        ]) {
          const resMaint = makeRes();
          await handler(
            makeReq('POST', '/api/rest?type=maintenance', {
              vehicleId: 'v1',
              category: 'oil_change',
              title: 'Oil',
              cost: 50,
              nextDueDate: badDate,
            }),
            resMaint,
          );
          expect(resMaint.writeHead).toHaveBeenCalledWith(400, expect.anything());

          const resLog = makeRes();
          await handler(
            makeReq('POST', '/api/rest?type=logs', {
              brand: 'Shell',
              cost: 50,
              distanceKm: 400,
              fuelAmountLiters: 30,
              timestamp: badDate,
            }),
            resLog,
          );
          expect(resLog.writeHead).toHaveBeenCalledWith(400, expect.anything());

          const resAnalytics = makeRes();
          await handler(makeReq('GET', `/api/rest?type=analytics&startDate=${encodeURIComponent(badDate)}`), resAnalytics);
          expect(resAnalytics.writeHead).toHaveBeenCalledWith(400, expect.anything());
        }
        expect(addedMaintenance).toHaveLength(0);
        expect(addedLogs).toHaveLength(0);

        const resBoundary = makeRes();
        await handler(
          makeReq('POST', '/api/rest?type=maintenance', {
            vehicleId: 'v1',
            category: 'oil_change',
            title: 'Boundary service',
            cost: 50,
            timestamp: '0001-01-01T00:00:00Z',
            nextDueDate: '9999-12-31T23:59:59.999Z',
          }),
          resBoundary,
        );
        expect(resBoundary.writeHead).toHaveBeenCalledWith(201, expect.anything());
      });

      it('rejects whitespace-padded and __reserved__ doc IDs with 400', async () => {
        await scopesOnly(['write:vehicles']);
        const { getAdminDb } = await import('../../src/mcp/firebase-admin.js');
        const { db, updatedDocs, deletedDocs, addedMaintenance } = setupFakeDb({
          vehicles: { v1: { userId: 'user123' } },
          maintenanceLogs: { m1: { userId: 'user123', vehicleId: 'v1' } },
        });
        vi.mocked(getAdminDb).mockReturnValue(db as never);

        for (const badId of [' m1 ', '__name__', '__reserved__', '.', '..']) {
          const encoded = encodeURIComponent(badId);
          const putRes = makeRes();
          await handler(makeReq('PUT', `/api/rest?type=maintenance&id=${encoded}`, { cost: 10 }), putRes);
          expect(putRes.writeHead).toHaveBeenCalledWith(400, expect.anything());

          const delRes = makeRes();
          await handler(makeReq('DELETE', `/api/rest?type=maintenance&id=${encoded}`), delRes);
          expect(delRes.writeHead).toHaveBeenCalledWith(400, expect.anything());
        }

        const postRes = makeRes();
        await handler(
          makeReq('POST', '/api/rest?type=maintenance', {
            vehicleId: ' __reserved__ ',
            category: 'oil_change',
            title: 'Oil',
            cost: 40,
          }),
          postRes,
        );
        expect(postRes.writeHead).toHaveBeenCalledWith(400, expect.anything());
        expect(updatedDocs).toHaveLength(0);
        expect(deletedDocs).toHaveLength(0);
        expect(addedMaintenance).toHaveLength(0);
      });

      it('returns 409 when deleting a vehicle that has maintenanceLogs and 200 when clean', async () => {
        await scopesOnly(['write:vehicles']);
        const { getAdminDb } = await import('../../src/mcp/firebase-admin.js');
        const { db, deletedDocs } = setupFakeDb({
          vehicles: {
            vMaintOnly: { userId: 'user123', name: 'MaintCar' },
            vClean: { userId: 'user123', name: 'CleanCar' },
          },
          maintenanceLogs: {
            m1: { userId: 'user123', vehicleId: 'vMaintOnly', cost: 100 },
          },
        });
        vi.mocked(getAdminDb).mockReturnValue(db as never);

        const resBlocked = makeRes();
        await handler(makeReq('DELETE', '/api/rest?type=vehicles&id=vMaintOnly'), resBlocked);
        expect(resBlocked.writeHead).toHaveBeenCalledWith(409, expect.anything());
        expect(resBlocked.end).toHaveBeenCalledWith(expect.stringContaining('1 maintenance log'));
        expect(deletedDocs).toHaveLength(0);

        const resOk = makeRes();
        await handler(makeReq('DELETE', '/api/rest?type=vehicles&id=vClean'), resOk);
        expect(resOk.writeHead).toHaveBeenCalledWith(200, expect.anything());
        expect(deletedDocs).toEqual(['vehicles/vClean']);
      });

      it('reads maintenanceLogs only once and scopes fuelLogs by vehicleId on maintenance_reminders', async () => {
        await scopesOnly(['read:vehicles']);
        const { getAdminDb } = await import('../../src/mcp/firebase-admin.js');
        const ts = (iso: string) => ({ toMillis: () => new Date(iso).getTime(), toDate: () => new Date(iso) });
        const { db, queryCalls } = setupFakeDb({
          logs: {
            f1: { userId: 'user123', vehicleId: 'v1', odometerKm: 55000, timestamp: ts('2026-12-01T10:00:00Z') },
          },
          maintenanceLogs: {
            m1: {
              userId: 'user123',
              vehicleId: 'v1',
              category: 'oil_change',
              title: 'Oil',
              cost: 80,
              nextDueOdometerKm: 60000,
              timestamp: ts('2026-10-01T10:00:00Z'),
            },
          },
        });
        vi.mocked(getAdminDb).mockReturnValue(db as never);

        const res = makeRes();
        await handler(makeReq('GET', '/api/rest?type=maintenance_reminders&vehicleId=v1'), res);
        expect(res.writeHead).toHaveBeenCalledWith(200, expect.anything());

        const maintCalls = queryCalls.filter((c) => c.col === 'maintenanceLogs');
        const fuelCalls = queryCalls.filter((c) => c.col === 'fuelLogs');
        expect(maintCalls).toHaveLength(1);
        expect(fuelCalls).toHaveLength(1);
        expect(fuelCalls[0].filters).toContainEqual(['vehicleId', '==', 'v1']);
      });
    });

    describe('trip purpose and tax-year expenses', () => {
      const scopesOnly = async (granted: string[]) => {
        const { hasScope } = await import('../../src/mcp/auth.js');
        vi.mocked(hasScope).mockImplementation((_id, scope) => granted.includes(scope));
      };

      it('persists, updates, clears (FieldValue.delete), and filters purpose on logs and maintenance', async () => {
        await scopesOnly(['read:logs', 'write:logs', 'read:vehicles', 'write:vehicles']);
        const { getAdminDb } = await import('../../src/mcp/firebase-admin.js');
        const ts = (iso: string) => ({ toMillis: () => new Date(iso).getTime(), toDate: () => new Date(iso) });

        // Build > 200 logs to verify cursor paging across pages when filtering by purpose
        const pagedLogs: Record<string, Record<string, unknown>> = {};
        for (let i = 0; i < 250; i += 1) {
          pagedLogs[`l${i}`] = {
            userId: 'user123',
            vehicleId: 'v1',
            brand: 'Shell',
            cost: 50,
            distanceKm: 400,
            fuelAmountLiters: 30,
            timestamp: ts('2026-06-01T10:00:00Z'),
            ...(i === 230 ? { purpose: 'business' } : i % 2 === 0 ? { purpose: 'personal' } : {}),
          };
        }

        const { db, addedLogs, addedMaintenance, updatedDocs, queryCalls } = setupFakeDb({
          useStartAfter: true,
          profile: { homeCurrency: 'EUR' },
          vehicles: { v1: { userId: 'user123', name: 'Corolla' } },
          logs: pagedLogs,
          maintenanceLogs: {
            m1: {
              userId: 'user123', vehicleId: 'v1', category: 'oil_change', title: 'Oil',
              cost: 80, purpose: 'commute', timestamp: ts('2026-05-01T10:00:00Z'),
            },
            m2: {
              userId: 'user123', vehicleId: 'v1', category: 'tyres', title: 'Tyres',
              cost: 200, timestamp: ts('2026-04-01T10:00:00Z'),
            },
          },
        });
        vi.mocked(getAdminDb).mockReturnValue(db as never);

        // POST fuel log with purpose & reject null/invalid
        const postLogOk = makeRes();
        await handler(makeReq('POST', '/api/rest?type=logs', {
          brand: 'Shell', cost: 60, distanceKm: 500, fuelAmountLiters: 40, purpose: 'business',
        }), postLogOk);
        expect(postLogOk.writeHead).toHaveBeenCalledWith(201, expect.anything());
        expect(addedLogs[0]).toMatchObject({ purpose: 'business' });

        for (const badPurpose of [null, 'vacation']) {
          const badRes = makeRes();
          await handler(makeReq('POST', '/api/rest?type=logs', {
            brand: 'Shell', cost: 60, distanceKm: 500, fuelAmountLiters: 40, purpose: badPurpose,
          }), badRes);
          expect(badRes.writeHead).toHaveBeenCalledWith(400, expect.anything());
        }

        // PATCH fuel log sets and clears purpose via FieldValue.delete()
        const patchLogSet = makeRes();
        await handler(makeReq('PATCH', '/api/rest?type=logs&id=l0', { purpose: 'commute' }), patchLogSet);
        expect(patchLogSet.writeHead).toHaveBeenCalledWith(200, expect.anything());
        expect(updatedDocs[0]).toEqual({ path: 'fuelLogs/l0', data: { purpose: 'commute' } });

        const patchLogClear = makeRes();
        await handler(makeReq('PATCH', '/api/rest?type=logs&id=l0', { purpose: null }), patchLogClear);
        expect(patchLogClear.writeHead).toHaveBeenCalledWith(200, expect.anything());
        expect(updatedDocs[1].path).toBe('fuelLogs/l0');
        expect(FieldValue.delete().isEqual(updatedDocs[1].data.purpose as FieldValue)).toBe(true);

        // POST & PATCH maintenance with purpose
        const postMaintOk = makeRes();
        await handler(makeReq('POST', '/api/rest?type=maintenance', {
          vehicleId: 'v1', category: 'service', title: 'Service', cost: 120, purpose: 'business',
        }), postMaintOk);
        expect(postMaintOk.writeHead).toHaveBeenCalledWith(201, expect.anything());
        expect(addedMaintenance[0]).toMatchObject({ purpose: 'business' });

        const postMaintNull = makeRes();
        await handler(makeReq('POST', '/api/rest?type=maintenance', {
          vehicleId: 'v1', category: 'service', title: 'Service', cost: 120, purpose: null,
        }), postMaintNull);
        expect(postMaintNull.writeHead).toHaveBeenCalledWith(400, expect.anything());

        const patchMaintClear = makeRes();
        await handler(makeReq('PATCH', '/api/rest?type=maintenance&id=m1', { purpose: null }), patchMaintClear);
        expect(patchMaintClear.writeHead).toHaveBeenCalledWith(200, expect.anything());
        expect(updatedDocs[2].path).toBe('maintenanceLogs/m1');
        expect(FieldValue.delete().isEqual(updatedDocs[2].data.purpose as FieldValue)).toBe(true);

        // GET logs filtered by purpose (across cursor pages, without Firestore where('purpose'))
        const getLogsBiz = makeRes();
        await handler(makeReq('GET', '/api/rest?type=logs&purpose=business&limit=5'), getLogsBiz);
        expect(getLogsBiz.writeHead).toHaveBeenCalledWith(200, expect.anything());
        const bizLogsBody = JSON.parse(vi.mocked(getLogsBiz.end).mock.calls[0][0] as string);
        expect(bizLogsBody.logs).toHaveLength(1);
        expect(bizLogsBody.logs[0]).toMatchObject({ id: 'l230', purpose: 'business' });
        expect(queryCalls.some((c) => c.col === 'fuelLogs' && c.filters.some(([f]) => f === 'purpose'))).toBe(false);

        const getLogsUntagged = makeRes();
        await handler(makeReq('GET', '/api/rest?type=logs&purpose=untagged&limit=3'), getLogsUntagged);
        expect(getLogsUntagged.writeHead).toHaveBeenCalledWith(200, expect.anything());
        const untaggedLogsBody = JSON.parse(vi.mocked(getLogsUntagged.end).mock.calls[0][0] as string);
        expect(untaggedLogsBody.logs).toHaveLength(3);
        expect(untaggedLogsBody.logs.every((l: { purpose?: string }) => l.purpose === undefined)).toBe(true);

        const getLogsBad = makeRes();
        await handler(makeReq('GET', '/api/rest?type=logs&purpose=vacation'), getLogsBad);
        expect(getLogsBad.writeHead).toHaveBeenCalledWith(400, expect.anything());

        // GET maintenance filtered by purpose & invalid purpose 400
        const getMaintCommute = makeRes();
        await handler(makeReq('GET', '/api/rest?type=maintenance&purpose=commute&limit=1'), getMaintCommute);
        expect(getMaintCommute.writeHead).toHaveBeenCalledWith(200, expect.anything());
        const commuteBody = JSON.parse(vi.mocked(getMaintCommute.end).mock.calls[0][0] as string);
        expect(commuteBody.maintenance).toHaveLength(1);
        expect(commuteBody.maintenance[0]).toMatchObject({ id: 'm1', purpose: 'commute' });

        const getMaintUntagged = makeRes();
        await handler(makeReq('GET', '/api/rest?type=maintenance&purpose=untagged'), getMaintUntagged);
        const untaggedMaintBody = JSON.parse(vi.mocked(getMaintUntagged.end).mock.calls[0][0] as string);
        expect(untaggedMaintBody.maintenance).toHaveLength(1);
        expect(untaggedMaintBody.maintenance[0].id).toBe('m2');
        expect(untaggedMaintBody.maintenance[0]).not.toHaveProperty('purpose');

        const getMaintBad = makeRes();
        await handler(makeReq('GET', '/api/rest?type=maintenance&purpose=invalid'), getMaintBad);
        expect(getMaintBad.writeHead).toHaveBeenCalledWith(400, expect.anything());
      });

      it('serves GET ?type=expenses as JSON and CSV with strict validation and scope checks', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));

        await scopesOnly(['read:vehicles']);
        const vehiclesOnlyRes = makeRes();
        await handler(makeReq('GET', '/api/rest?type=expenses'), vehiclesOnlyRes);
        expect(vehiclesOnlyRes.writeHead).toHaveBeenCalledWith(403, expect.anything());
        expect(vehiclesOnlyRes.end).toHaveBeenCalledWith(
          expect.stringContaining('read:logs and read:vehicles'),
        );

        await scopesOnly(['read:logs']);
        const logsOnlyRes = makeRes();
        await handler(makeReq('GET', '/api/rest?type=expenses'), logsOnlyRes);
        expect(logsOnlyRes.writeHead).toHaveBeenCalledWith(403, expect.anything());
        expect(logsOnlyRes.end).toHaveBeenCalledWith(
          expect.stringContaining('read:logs and read:vehicles'),
        );

        await scopesOnly(['read:logs', 'read:vehicles']);
        const { getAdminDb } = await import('../../src/mcp/firebase-admin.js');
        const ts = (iso: string) => ({ toMillis: () => new Date(iso).getTime(), toDate: () => new Date(iso) });
        const { db, queryCalls } = setupFakeDb({
          profile: { homeCurrency: 'EUR', distanceUnit: 'mi' },
          vehicles: {
            v1: { userId: 'user123', name: 'Corolla' },
            v2: { userId: 'user123', name: 'Work Van' },
          },
          logs: {
            f1: {
              userId: 'user123', vehicleId: 'v1', brand: 'Circle K', cost: 65.5,
              distanceKm: 160.9344, fuelAmountLiters: 40, purpose: 'business',
              timestamp: ts('2026-03-15T10:00:00Z'),
            },
            f2: {
              userId: 'user123', vehicleId: 'v2', brand: 'Shell', cost: 40,
              distanceKm: 100, fuelAmountLiters: 25,
              timestamp: ts('2026-04-01T10:00:00Z'),
            },
            f2025: {
              userId: 'user123', vehicleId: 'v1', brand: 'Esso', cost: 999,
              distanceKm: 500, fuelAmountLiters: 50, purpose: 'business',
              timestamp: ts('2025-12-31T23:59:59Z'),
            },
          },
          maintenanceLogs: {
            m1: {
              userId: 'user123', vehicleId: 'v1', category: 'oil_change', title: 'Oil Service',
              cost: 95, purpose: 'business', timestamp: ts('2026-06-15T10:00:00Z'),
            },
          },
        });
        vi.mocked(getAdminDb).mockReturnValue(db as never);

        // Validation errors (400)
        for (const badUrl of [
          '/api/rest?type=expenses&year=abc',
          '/api/rest?type=expenses&year=1800',
          '/api/rest?type=expenses&year=2101',
          '/api/rest?type=expenses&year=2026.5',
          '/api/rest?type=expenses&vehicleId=bad%2Fid',
          '/api/rest?type=expenses&vehicleId=__name__',
          '/api/rest?type=expenses&vehicleId=%20v1%20',
          '/api/rest?type=expenses&purpose=vacation',
          '/api/rest?type=expenses&format=pdf',
          '/api/rest?type=expenses&distanceUnit=yards',
        ]) {
          const badRes = makeRes();
          await handler(makeReq('GET', badUrl), badRes);
          expect(badRes.writeHead).toHaveBeenCalledWith(400, expect.anything());
        }

        // JSON response (defaults to current UTC year 2026)
        const jsonRes = makeRes();
        await handler(makeReq('GET', '/api/rest?type=expenses&purpose=business'), jsonRes);
        expect(jsonRes.writeHead).toHaveBeenCalledWith(200, { 'Content-Type': 'application/json' });
        const jsonBody = JSON.parse(vi.mocked(jsonRes.end).mock.calls[0][0] as string);
        expect(jsonBody).toMatchObject({
          year: 2026,
          homeCurrency: 'EUR',
          currencies: ['EUR'],
          mixedCurrencies: false,
          vehicleId: null,
          purposeFilter: 'business',
          entryCount: 2,
          fuelCount: 1,
          maintenanceCount: 1,
          totalCost: 160.5,
          fuelCost: 65.5,
          maintenanceCost: 95,
        });
        expect(jsonBody.byVehicle[0]).toMatchObject({ vehicleId: 'v1', vehicleName: 'Corolla' });
        expect(jsonBody.entries).toHaveLength(2);
        expect(queryCalls.some((c) => c.filters.some(([f]) => f === 'purpose'))).toBe(false);

        // CSV response using profile default distanceUnit ('mi')
        const csvRes = makeRes();
        await handler(makeReq('GET', '/api/rest?type=expenses&year=2026&vehicleId=v1&format=csv'), csvRes);
        expect(csvRes.writeHead).toHaveBeenCalledWith(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="fuelog-expenses-2026.csv"',
        });
        const csvBody = vi.mocked(csvRes.end).mock.calls[0][0] as string;
        const csvLines = csvBody.split('\n');
        expect(csvLines[0]).toBe('Date,Kind,Purpose,Vehicle,BrandOrTitle,Cost,HomeCurrency,OriginalCost,Currency,Distance,DistanceUnit,Litres,OdometerKm');
        expect(csvLines[1]).toBe('2026-03-15,fuel,business,Corolla,Circle K,65.50,EUR,,,100.0,mi,40.00,');
        expect(csvLines[2]).toBe('2026-06-15,maintenance,business,Corolla,Oil Service,95.00,EUR,,,,,,');

        // CSV response with explicit distanceUnit=km override
        const csvKmRes = makeRes();
        await handler(makeReq('GET', '/api/rest?type=expenses&year=2026&vehicleId=v1&format=csv&distanceUnit=km'), csvKmRes);
        const csvKmLines = (vi.mocked(csvKmRes.end).mock.calls[0][0] as string).split('\n');
        expect(csvKmLines[1]).toContain(',160.9,km,');
      });

      it('supports upkeep/accessories categories, location, providerUrl, and null-clearing on PATCH', async () => {
        await scopesOnly(['write:vehicles']);
        const { getAdminDb } = await import('../../src/mcp/firebase-admin.js');
        const { db, addedMaintenance, updatedDocs } = setupFakeDb({
          profile: { homeCurrency: 'EUR' },
          vehicles: { v1: { userId: 'user123' } },
          maintenanceLogs: {
            m1: {
              userId: 'user123',
              vehicleId: 'v1',
              category: 'upkeep',
              title: 'Car Wash',
              cost: 15,
              provider: 'Long Mile Motors',
              location: 'Kilmainham',
              providerUrl: 'https://www.google.com/maps/place/Long+Mile+Motors',
            },
          },
        });
        vi.mocked(getAdminDb).mockReturnValue(db as never);

        // Reject unsafe javascript: providerUrl
        const badUrlRes = makeRes();
        await handler(
          makeReq('POST', '/api/rest?type=maintenance', {
            vehicleId: 'v1',
            category: 'accessories',
            title: 'Wiper Blades',
            cost: 20,
            providerUrl: 'javascript:alert(1)',
          }),
          badUrlRes,
        );
        expect(badUrlRes.writeHead).toHaveBeenCalledWith(400, expect.anything());
        expect(addedMaintenance).toHaveLength(0);

        // Create upkeep log with location + Google Maps URL; empty optional strings are omitted
        const postRes = makeRes();
        await handler(
          makeReq('POST', '/api/rest?type=maintenance', {
            vehicleId: 'v1',
            category: 'upkeep',
            title: 'Valet',
            cost: 55,
            provider: '  Q-Park St Stephens Green  ',
            location: '  Dublin  ',
            providerUrl: 'https://www.google.com/maps/place/MSL+Service+Centre+(North+Dublin)/data=!4m2!3m1!19sChIJa2tfC80NZ0gR6lpk5EPzo4Y',
            notes: '   ',
            purpose: 'personal',
          }),
          postRes,
        );
        expect(postRes.writeHead).toHaveBeenCalledWith(201, expect.anything());
        expect(addedMaintenance).toHaveLength(1);
        expect(addedMaintenance[0]).toMatchObject({
          category: 'upkeep',
          provider: 'Q-Park St Stephens Green',
          location: 'Dublin',
          providerUrl: 'https://www.google.com/maps/place/MSL+Service+Centre+(North+Dublin)/data=!4m2!3m1!19sChIJa2tfC80NZ0gR6lpk5EPzo4Y',
          purpose: 'personal',
        });
        expect(addedMaintenance[0]).not.toHaveProperty('notes');

        // PATCH clears optional fields cleanly using FieldValue.delete()
        const patchClear = makeRes();
        await handler(
          makeReq('PATCH', '/api/rest?type=maintenance&id=m1', {
            category: 'accessories',
            odometerKm: null,
            nextDueOdometerKm: null,
            nextDueDate: null,
            provider: null,
            location: null,
            providerUrl: null,
            notes: null,
            purpose: null,
          }),
          patchClear,
        );
        expect(patchClear.writeHead).toHaveBeenCalledWith(200, expect.anything());
        expect(updatedDocs).toHaveLength(1);
        expect(updatedDocs[0].data.category).toBe('accessories');
        for (const key of [
          'odometerKm',
          'nextDueOdometerKm',
          'nextDueDate',
          'provider',
          'location',
          'providerUrl',
          'notes',
          'purpose',
        ]) {
          expect(FieldValue.delete().isEqual(updatedDocs[0].data[key] as FieldValue)).toBe(true);
        }
      });
    });
  });
});
