// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { FieldValue } from 'firebase-admin/firestore';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

const allLogs = vi.hoisted(() => ({ docs: [] as { id: string; data: () => Record<string, unknown> }[] }));
const added = vi.hoisted(() => [] as Record<string, unknown>[]);
const customDb = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('../firebase-admin.js', () => {
  // Fake query that honours startAfter/limit over an ordered in-memory list.
  const makeQuery = (start = 0, max = Infinity) => ({
    where: () => makeQuery(start, max),
    orderBy: () => makeQuery(start, max),
    startAfter: (cursor: { id: string }) => makeQuery(allLogs.docs.findIndex(d => d.id === cursor.id) + 1, max),
    limit: (n: number) => makeQuery(start, n),
    get: async () => ({ docs: allLogs.docs.slice(start, start + max) }),
  });
  const add = async (d: Record<string, unknown>) => { added.push(d); return { id: 'new-log' }; };
  const defaultDb = { collection: () => ({ ...makeQuery(), add }) };
  return { getAdminDb: () => customDb.current ?? defaultDb };
});

import { registerFuelLogTools } from '../tools/fuelLogs.js';

type ToolHandler = (args: Record<string, unknown>) => Promise<{ content: { text: string }[] }>;

function captureTools() {
  const tools: Record<string, ToolHandler> = {};
  const server = { registerTool: (name: string, _def: unknown, fn: ToolHandler) => { tools[name] = fn; } };
  registerFuelLogTools(server as unknown as McpServer, 'u1', { userId: 'u1', scopes: ['read:logs'], tokenId: 't' });
  return tools;
}

describe('MCP list_logs', () => {
  beforeEach(() => {
    // 450 logs, newest first; only every 50th is a "Circle K".
    allLogs.docs = Array.from({ length: 450 }, (_, i) => ({
      id: `log${i}`,
      data: () => ({ userId: 'u1', brand: i % 50 === 0 ? 'Circle K' : 'Esso', cost: 50 }),
    }));
  });

  it('applies the limit to matching logs, not to the logs scanned', async () => {
    const { list_logs } = captureTools();
    const result = await list_logs({ limit: 5, brand: 'circle' });
    const logs = JSON.parse(result.content[0].text);
    expect(logs).toHaveLength(5);
    expect(logs.every((l: { brand: string }) => l.brand === 'Circle K')).toBe(true);
    expect(logs.map((l: { id: string }) => l.id)).toEqual(['log0', 'log50', 'log100', 'log150', 'log200']);
  });

  it('returns all matches when there are fewer than the limit', async () => {
    const { list_logs } = captureTools();
    const logs = JSON.parse((await list_logs({ limit: 100, brand: 'circle' })).content[0].text);
    expect(logs).toHaveLength(9);
  });

  it('without a brand filter returns exactly `limit` logs', async () => {
    const { list_logs } = captureTools();
    const logs = JSON.parse((await list_logs({ limit: 7 })).content[0].text);
    expect(logs).toHaveLength(7);
  });

  it('filters by purpose (including untagged) across cursor pages and includes purpose when present', async () => {
    allLogs.docs = Array.from({ length: 300 }, (_, i) => ({
      id: `log${i}`,
      data: () => ({
        userId: 'u1',
        brand: i % 2 === 0 ? 'Circle K' : 'Esso',
        cost: 50,
        ...(i === 10 || i === 250 ? { purpose: 'business' } : i % 3 === 0 ? { purpose: 'personal' } : {}),
      }),
    }));
    const { list_logs } = captureTools();
    const biz = JSON.parse((await list_logs({ limit: 5, purpose: 'business' })).content[0].text);
    expect(biz.map((l: { id: string; purpose?: string }) => ({ id: l.id, purpose: l.purpose }))).toEqual([
      { id: 'log10', purpose: 'business' },
      { id: 'log250', purpose: 'business' },
    ]);

    const untagged = JSON.parse((await list_logs({ limit: 3, purpose: 'untagged', brand: 'esso' })).content[0].text);
    expect(untagged).toHaveLength(3);
    expect(untagged.every((l: { purpose?: string }) => l.purpose === undefined)).toBe(true);
  });
});

describe('MCP read scopes', () => {
  it('list_logs refuses a token without read:logs', async () => {
    const tools: Record<string, ToolHandler> = {};
    const server = { registerTool: (name: string, _def: unknown, fn: ToolHandler) => { tools[name] = fn; } };
    registerFuelLogTools(server as unknown as McpServer, 'u1', { userId: 'u1', scopes: ['write:logs'], tokenId: 't' });
    const result = await tools.list_logs({ limit: 5 }) as unknown as { isError?: boolean };
    expect(result.isError).toBe(true);
  });

  it('createMcpServer exposes no log/vehicle resources to a write-only token', async () => {
    const { createMcpServer } = await import('../server.js');
    const writeOnly = createMcpServer({ userId: 'u1', scopes: ['write:logs', 'write:vehicles'], tokenId: 't' });
    const full = createMcpServer({ userId: 'u1', scopes: ['read:logs', 'read:vehicles'], tokenId: 't' });
    const names = (s: unknown) => Object.keys((s as { _registeredResources: Record<string, unknown> })._registeredResources ?? {});
    expect(names(writeOnly)).not.toContain('fuelog://logs');
    expect(names(full)).toContain('fuelog://logs');
  });

  it('fuelog://logs and fuelog://logs/{id} include purpose (or null when untagged)', async () => {
    const { registerLogResources } = await import('../resources/logs.js');
    const ts = (iso: string) => ({ toDate: () => new Date(iso) });
    allLogs.docs = [
      {
        id: 'l1',
        data: () => ({
          userId: 'u1',
          timestamp: ts('2026-03-15T10:00:00Z'),
          brand: 'Shell',
          cost: 65,
          distanceKm: 500,
          fuelAmountLiters: 40,
          purpose: 'business',
        }),
      },
      {
        id: 'l2',
        data: () => ({
          userId: 'u1',
          timestamp: ts('2026-03-10T10:00:00Z'),
          brand: 'Esso',
          cost: 40,
          distanceKm: 300,
          fuelAmountLiters: 25,
        }),
      },
    ];
    customDb.current = {
      collection: () => ({
        where: () => ({
          orderBy: () => ({
            limit: () => ({ get: async () => ({ docs: allLogs.docs }) }),
          }),
        }),
        doc: (id: string) => ({
          get: async () => {
            const found = allLogs.docs.find((d) => d.id === id);
            return found ? { exists: true, id: found.id, data: found.data } : { exists: false, id, data: () => undefined };
          },
        }),
      }),
    };
    try {
      const resources: Record<string, (...args: unknown[]) => Promise<{ contents: { text: string }[] }>> = {};
      const server = {
        registerResource: (name: string, _uri: unknown, _meta: unknown, fn: (...args: unknown[]) => Promise<{ contents: { text: string }[] }>) => {
          resources[name] = fn;
        },
      };
      registerLogResources(server as unknown as McpServer, 'u1');

      const listRes = JSON.parse((await resources['fuel-logs']()).contents[0].text);
      expect(listRes[0].purpose).toBe('business');
      expect(listRes[1].purpose).toBeNull();

      const singleRes = JSON.parse(
        (await resources['fuel-log'](new URL('fuelog://logs/l1'), { id: 'l1' })).contents[0].text,
      );
      expect(singleRes.purpose).toBe('business');
    } finally {
      customDb.current = null;
    }
  });
});

describe('MCP log_fuel', () => {
  it('stamps new logs with source "mcp" and the current schema version', async () => {
    added.length = 0;
    const tools: Record<string, ToolHandler> = {};
    const server = { registerTool: (name: string, _def: unknown, fn: ToolHandler) => { tools[name] = fn; } };
    registerFuelLogTools(server as unknown as McpServer, 'u1', { userId: 'u1', scopes: ['write:logs'], tokenId: 't' });
    await tools.log_fuel({ brand: 'Esso', cost: 60, distanceKm: 500, fuelAmountLiters: 40 });
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ userId: 'u1', brand: 'Esso', source: 'mcp', schemaVersion: 2 });
    expect(added[0]).not.toHaveProperty('fillType');
  });

  it('passes fillType, missedPrevious, and purpose through', async () => {
    added.length = 0;
    const tools: Record<string, ToolHandler> = {};
    const server = { registerTool: (name: string, _def: unknown, fn: ToolHandler) => { tools[name] = fn; } };
    registerFuelLogTools(server as unknown as McpServer, 'u1', { userId: 'u1', scopes: ['write:logs'], tokenId: 't' });
    await tools.log_fuel({
      brand: 'Esso',
      cost: 30,
      distanceKm: 200,
      fuelAmountLiters: 20,
      fillType: 'partial',
      missedPrevious: true,
      purpose: 'business',
    });
    expect(added[0]).toMatchObject({ fillType: 'partial', missedPrevious: true, purpose: 'business' });
  });

  it('rejects empty vehicleId in schema and invalid timestamp in log_fuel', async () => {
    added.length = 0;
    const defs: Record<string, { inputSchema: Record<string, { safeParse: (v: unknown) => { success: boolean } }> }> = {};
    const tools: Record<string, (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>> = {};
    const server = {
      registerTool: (name: string, def: typeof defs[string], fn: typeof tools[string]) => {
        defs[name] = def;
        tools[name] = fn;
      },
    };
    registerFuelLogTools(server as unknown as McpServer, 'u1', { userId: 'u1', scopes: ['write:logs'], tokenId: 't' });

    expect(defs.log_fuel.inputSchema.vehicleId.safeParse('').success).toBe(false);
    expect(defs.edit_fuel_log.inputSchema.vehicleId.safeParse('').success).toBe(false);
    expect(defs.log_fuel.inputSchema.vehicleId.safeParse('v1').success).toBe(true);
    expect(defs.log_fuel.inputSchema.vehicleId.safeParse(undefined).success).toBe(true);

    const badTs = await tools.log_fuel({
      brand: 'Esso', cost: 40, distanceKm: 200, fuelAmountLiters: 25, timestamp: 'not-a-date',
    });
    expect(badTs.isError).toBe(true);
    expect(badTs.content[0].text).toContain('invalid ISO 8601 timestamp');

    const emptyTs = await tools.log_fuel({
      brand: 'Esso', cost: 40, distanceKm: 200, fuelAmountLiters: 25, timestamp: '',
    });
    expect(emptyTs.isError).toBe(true);
    expect(emptyTs.content[0].text).toContain('invalid ISO 8601 timestamp');

    const emptyVehicle = await tools.log_fuel({
      brand: 'Esso', cost: 40, distanceKm: 200, fuelAmountLiters: 25, vehicleId: '',
    });
    expect(emptyVehicle.isError).toBe(true);
    expect(added).toHaveLength(0);
  });
});

describe('MCP log_fuel and edit_fuel_log with full DB mock (vehicleId, odometerKm, homeCurrency)', () => {
  function setupFullDb(opts: {
    homeCurrency?: string;
    vehicles?: Record<string, Record<string, unknown>>;
    logs?: Record<string, Record<string, unknown>>;
  }) {
    const addedDocs: Record<string, unknown>[] = [];
    const updatedDocs: { id: string; data: Record<string, unknown> }[] = [];
    const db = {
      collection: (col: string) => ({
        doc: (id: string) => ({
          get: async () => {
            if (col === 'userProfiles') {
              return opts.homeCurrency !== undefined
                ? { exists: true, id, data: () => ({ homeCurrency: opts.homeCurrency }) }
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
            return { exists: false, id, data: () => undefined };
          },
          update: async (data: Record<string, unknown>) => {
            updatedDocs.push({ id, data });
          },
        }),
        where: function where(field: string, _op: string, val: unknown) {
          const filters: [string, unknown][] = [[field, val]];
          const q = {
            where: (f: string, _o: string, v: unknown) => { filters.push([f, v]); return q; },
            get: async () => {
              const source = col === 'fuelLogs' ? (opts.logs ?? {}) : {};
              const docs = Object.entries(source)
                .filter(([, d]) => filters.every(([f, v]) => d[f] === v))
                .map(([id, d]) => ({ id, data: () => d }));
              return { docs };
            },
          };
          return q;
        },
        add: async (data: Record<string, unknown>) => {
          addedDocs.push(data);
          return { id: 'created-1' };
        },
      }),
    };
    customDb.current = db;
    return { addedDocs, updatedDocs };
  }

  function makeWriteTools() {
    const tools: Record<string, (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>> = {};
    const server = { registerTool: (name: string, _def: unknown, fn: (typeof tools)[string]) => { tools[name] = fn; } };
    registerFuelLogTools(server as unknown as McpServer, 'u1', { userId: 'u1', scopes: ['write:logs'], tokenId: 't' });
    return tools;
  }

  it('stamps homeCurrency and validates vehicleId & odometerKm on log_fuel', async () => {
    const ts = (iso: string) => ({ toMillis: () => new Date(iso).getTime() });
    const { addedDocs } = setupFullDb({
      homeCurrency: 'GBP',
      vehicles: { v1: { userId: 'u1' }, foreign: { userId: 'u2' } },
      logs: {
        l1: { userId: 'u1', vehicleId: 'v1', odometerKm: 1000, timestamp: ts('2026-01-01T10:00:00Z') },
        l2: { userId: 'u1', vehicleId: 'v1', odometerKm: 1500, timestamp: ts('2026-01-10T10:00:00Z') },
      },
    });
    try {
      const tools = makeWriteTools();

      const badVehicle = await tools.log_fuel({
        brand: 'Esso', cost: 40, distanceKm: 200, fuelAmountLiters: 25, vehicleId: 'foreign',
      });
      expect(badVehicle.isError).toBe(true);
      expect(addedDocs).toHaveLength(0);

      const badOdo = await tools.log_fuel({
        brand: 'Esso', cost: 40, distanceKm: 200, fuelAmountLiters: 25,
        vehicleId: 'v1', odometerKm: 900, timestamp: '2026-01-05T10:00:00Z',
      });
      expect(badOdo.isError).toBe(true);
      expect(addedDocs).toHaveLength(0);

      const ok = await tools.log_fuel({
        brand: 'Esso', cost: 40, distanceKm: 250, fuelAmountLiters: 25,
        vehicleId: 'v1', odometerKm: 1250, timestamp: '2026-01-05T10:00:00Z',
      });
      expect(ok.isError).toBeUndefined();
      expect(addedDocs).toHaveLength(1);
      expect(addedDocs[0]).toMatchObject({ homeCurrency: 'GBP', vehicleId: 'v1', odometerKm: 1250 });
    } finally {
      customDb.current = null;
    }
  });

  it('supports odometerKm, fillType, missedPrevious and validates odometer/vehicle on edit_fuel_log', async () => {
    const ts = (iso: string) => ({ toMillis: () => new Date(iso).getTime() });
    const { updatedDocs } = setupFullDb({
      vehicles: { v1: { userId: 'u1' }, foreign: { userId: 'u2' } },
      logs: {
        l1: { userId: 'u1', vehicleId: 'v1', odometerKm: 1000, timestamp: ts('2026-01-01T10:00:00Z') },
        l2: { userId: 'u1', vehicleId: 'v1', odometerKm: 1300, timestamp: ts('2026-01-05T10:00:00Z') },
      },
    });
    try {
      const tools = makeWriteTools();

      const badVehicle = await tools.edit_fuel_log({ logId: 'l2', vehicleId: 'foreign' });
      expect(badVehicle.isError).toBe(true);

      const badOdo = await tools.edit_fuel_log({ logId: 'l2', odometerKm: 950 });
      expect(badOdo.isError).toBe(true);
      expect(updatedDocs).toHaveLength(0);

      const ok = await tools.edit_fuel_log({
        logId: 'l2', odometerKm: 1350, fillType: 'partial', missedPrevious: true, purpose: 'commute',
      });
      expect(ok.isError).toBeUndefined();
      expect(updatedDocs).toEqual([
        { id: 'l2', data: { odometerKm: 1350, fillType: 'partial', missedPrevious: true, purpose: 'commute' } },
      ]);

      const cleared = await tools.edit_fuel_log({ logId: 'l2', purpose: null });
      expect(cleared.isError).toBeUndefined();
      expect(updatedDocs[1].id).toBe('l2');
      expect(FieldValue.delete().isEqual(updatedDocs[1].data.purpose as FieldValue)).toBe(true);

      const emptyVehicle = await tools.edit_fuel_log({ logId: 'l2', vehicleId: '' });
      expect(emptyVehicle.isError).toBe(true);
    } finally {
      customDb.current = null;
    }
  });

  it('falls back to EUR when profile homeCurrency is empty or whitespace', async () => {
    const { addedDocs } = setupFullDb({ homeCurrency: '   ' });
    try {
      const tools = makeWriteTools();
      const res = await tools.log_fuel({
        brand: 'Esso', cost: 40, distanceKm: 250, fuelAmountLiters: 25,
      });
      expect(res.isError).toBeUndefined();
      expect(addedDocs[0]).toMatchObject({ homeCurrency: 'EUR' });
    } finally {
      customDb.current = null;
    }
  });
});
