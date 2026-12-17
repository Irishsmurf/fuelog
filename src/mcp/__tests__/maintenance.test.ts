// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

const state = vi.hoisted(() => ({
  homeCurrency: 'EUR' as string | undefined,
  vehicles: {} as Record<string, Record<string, unknown>>,
  fuelLogs: {} as Record<string, Record<string, unknown>>,
  maintenanceLogs: {} as Record<string, Record<string, unknown>>,
  addedMaintenance: [] as Record<string, unknown>[],
  minimalQueryStub: false,
  lastLimit: undefined as number | undefined,
}));

vi.mock('../firebase-admin.js', () => ({
  getAdminDb: () => {
    const makeQuery = (
      col: string,
      filters: [string, string, unknown][] = [],
      limitVal?: number,
    ) => {
      const getResult = async () => {
        const source =
          col === 'maintenanceLogs'
            ? state.maintenanceLogs
            : col === 'fuelLogs'
              ? state.fuelLogs
              : col === 'vehicles'
                ? state.vehicles
                : {};
        const filtered = Object.entries(source).filter(([, d]) =>
          filters.every(([f, op, v]) => (op === '==' ? d[f] === v : true)),
        );
        const bounded =
          typeof limitVal === 'number' ? filtered.slice(0, limitVal) : filtered;
        return {
          docs: bounded.map(([id, d]) => ({ id, data: () => d })),
        };
      };

      if (state.minimalQueryStub && col === 'maintenanceLogs') {
        return {
          where: (field: string, op: string, val: unknown) =>
            makeQuery(col, [...filters, [field, op, val]], limitVal),
          get: getResult,
        };
      }

      return {
        where: (field: string, op: string, val: unknown) =>
          makeQuery(col, [...filters, [field, op, val]], limitVal),
        orderBy: () => makeQuery(col, filters, limitVal),
        limit: (n: number) => {
          state.lastLimit = n;
          return makeQuery(col, filters, n);
        },
        get: getResult,
      };
    };

    return {
      collection: (col: string) => ({
        doc: (id: string) => {
          if (id.includes('/')) {
            throw new Error(`Invalid doc id for ${col}: ${id}`);
          }
          return {
            id,
            get: async () => {
              if (col === 'userProfiles') {
                return state.homeCurrency !== undefined
                  ? {
                      exists: true,
                      id,
                      data: () => ({ homeCurrency: state.homeCurrency }),
                    }
                  : { exists: false, id, data: () => undefined };
              }
              if (col === 'vehicles') {
                const d = state.vehicles[id];
                return d
                  ? { exists: true, id, data: () => d }
                  : { exists: false, id, data: () => undefined };
              }
              return { exists: false, id, data: () => undefined };
            },
          };
        },
        add: async (data: Record<string, unknown>) => {
          state.addedMaintenance.push(data);
          return { id: `maint-${state.addedMaintenance.length}` };
        },
        ...makeQuery(col),
      }),
    };
  },
}));

import { registerMaintenanceTools } from '../tools/maintenance.js';
import { createMcpServer } from '../server.js';

type ToolDef = {
  inputSchema: Record<string, { safeParse: (v: unknown) => { success: boolean } }>;
};
type ToolHandler = (
  args: Record<string, unknown>,
) => Promise<{ content: { text: string }[]; isError?: boolean }>;

function captureMaintenanceTools(scopes = ['read:vehicles', 'write:vehicles']) {
  const tools: Record<string, { def: ToolDef; fn: ToolHandler }> = {};
  const server = {
    registerTool: (name: string, def: ToolDef, fn: ToolHandler) => {
      tools[name] = { def, fn };
    },
  };
  registerMaintenanceTools(server as unknown as McpServer, 'u1', {
    userId: 'u1',
    scopes,
    tokenId: 't1',
  });
  return tools;
}

const ts = (iso: string) => ({
  toMillis: () => new Date(iso).getTime(),
  toDate: () => new Date(iso),
});

describe('MCP maintenance tools', () => {
  beforeEach(() => {
    state.homeCurrency = 'EUR';
    state.vehicles = {
      v1: { userId: 'u1', name: 'Corolla' },
      v2: { userId: 'u1', name: 'Van' },
      foreign: { userId: 'u2', name: 'Other' },
    };
    state.fuelLogs = {};
    state.maintenanceLogs = {};
    state.addedMaintenance = [];
    state.minimalQueryStub = false;
    state.lastLimit = undefined;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('enforces read:vehicles and write:vehicles scopes', async () => {
    const writeOnly = captureMaintenanceTools(['write:vehicles']);
    const listDenied = await writeOnly.list_maintenance.fn({});
    expect(listDenied.isError).toBe(true);
    const remDenied = await writeOnly.get_maintenance_reminders.fn({});
    expect(remDenied.isError).toBe(true);

    const readOnly = captureMaintenanceTools(['read:vehicles']);
    const logDenied = await readOnly.log_maintenance.fn({
      vehicleId: 'v1',
      category: 'oil_change',
      title: 'Oil service',
      cost: 80,
    });
    expect(logDenied.isError).toBe(true);
    expect(state.addedMaintenance).toHaveLength(0);
  });

  it('lists maintenance logs with optional vehicleId filter, limit cap, and minimal stub fallback', async () => {
    state.maintenanceLogs = {
      m1: {
        userId: 'u1',
        vehicleId: 'v1',
        category: 'oil_change',
        title: 'Oil & Filter',
        cost: 90,
        timestamp: ts('2026-11-01T10:00:00Z'),
        nextDueDate: ts('2027-11-01T00:00:00Z'),
      },
      m2: {
        userId: 'u1',
        vehicleId: 'v2',
        category: 'tyres',
        title: 'Rear tyres',
        cost: 220,
        timestamp: ts('2026-10-01T10:00:00Z'),
      },
      otherUser: {
        userId: 'u2',
        vehicleId: 'foreign',
        category: 'service',
        title: 'Other user log',
        cost: 150,
        timestamp: ts('2026-10-15T10:00:00Z'),
      },
    };

    const tools = captureMaintenanceTools(['read:vehicles']);

    const allRes = await tools.list_maintenance.fn({ limit: 9999 });
    expect(allRes.isError).toBeUndefined();
    expect(state.lastLimit).toBe(500);
    const allItems = JSON.parse(allRes.content[0].text);
    expect(allItems).toHaveLength(2);
    expect(allItems[0]).toMatchObject({
      id: 'm1',
      timestamp: '2026-11-01T10:00:00.000Z',
      nextDueDate: '2027-11-01T00:00:00.000Z',
    });

    const filteredRes = await tools.list_maintenance.fn({ vehicleId: 'v1' });
    const filteredItems = JSON.parse(filteredRes.content[0].text);
    expect(filteredItems).toHaveLength(1);
    expect(filteredItems[0].id).toBe('m1');

    state.minimalQueryStub = true;
    const stubRes = await tools.list_maintenance.fn({ limit: 1 });
    const stubItems = JSON.parse(stubRes.content[0].text);
    expect(stubItems).toHaveLength(1);
  });

  it('logs maintenance with homeCurrency, source mcp, schemaVersion, and validates vehicle & dates', async () => {
    state.homeCurrency = 'GBP';
    const tools = captureMaintenanceTools(['write:vehicles']);

    // Rejects missing, foreign, and slash-containing vehicleId
    for (const badVeh of ['missing', 'foreign', 'vehicles/v1']) {
      const errRes = await tools.log_maintenance.fn({
        vehicleId: badVeh,
        category: 'oil_change',
        title: 'Oil',
        cost: 75,
      });
      expect(errRes.isError).toBe(true);
    }

    // Rejects invalid timestamp and nextDueDate
    const badTs = await tools.log_maintenance.fn({
      vehicleId: 'v1',
      category: 'oil_change',
      title: 'Oil',
      cost: 75,
      timestamp: 'not-a-date',
    });
    expect(badTs.isError).toBe(true);

    const badDue = await tools.log_maintenance.fn({
      vehicleId: 'v1',
      category: 'oil_change',
      title: 'Oil',
      cost: 75,
      nextDueDate: '',
    });
    expect(badDue.isError).toBe(true);

    // Rejects invalid category and empty title
    const badCat = await tools.log_maintenance.fn({
      vehicleId: 'v1',
      category: 'magic',
      title: 'Oil',
      cost: 75,
    });
    expect(badCat.isError).toBe(true);

    const badTitle = await tools.log_maintenance.fn({
      vehicleId: 'v1',
      category: 'oil_change',
      title: '   ',
      cost: 75,
    });
    expect(badTitle.isError).toBe(true);

    expect(state.addedMaintenance).toHaveLength(0);

    // Valid creation (including cost: 0 and optional nextDueDate)
    const ok = await tools.log_maintenance.fn({
      vehicleId: 'v1',
      category: 'inspection',
      title: 'Annual Inspection',
      cost: 0,
      timestamp: '2026-12-01T09:00:00Z',
      odometerKm: 42000,
      nextDueOdometerKm: 52000,
      nextDueDate: '2027-12-01T00:00:00Z',
      provider: 'City Test Centre',
      notes: 'Passed first time',
    });
    expect(ok.isError).toBeUndefined();
    expect(ok.content[0].text).toContain('maint-1');
    expect(state.addedMaintenance).toHaveLength(1);
    expect(state.addedMaintenance[0]).toMatchObject({
      userId: 'u1',
      vehicleId: 'v1',
      category: 'inspection',
      title: 'Annual Inspection',
      cost: 0,
      homeCurrency: 'GBP',
      odometerKm: 42000,
      nextDueOdometerKm: 52000,
      provider: 'City Test Centre',
      notes: 'Passed first time',
      source: 'mcp',
      schemaVersion: 2,
    });
    expect(
      Object.values(state.addedMaintenance[0]).some((v) => v === undefined),
    ).toBe(false);
    expect(
      (state.addedMaintenance[0].timestamp as { toDate: () => Date }).toDate().toISOString(),
    ).toBe('2026-12-01T09:00:00.000Z');
    expect(
      (state.addedMaintenance[0].nextDueDate as { toDate: () => Date }).toDate().toISOString(),
    ).toBe('2027-12-01T00:00:00.000Z');
  });

  it('evaluates overdue, due_soon, and upcoming reminders via get_maintenance_reminders', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));

    state.fuelLogs = {
      f1: {
        userId: 'u1',
        vehicleId: 'v1',
        odometerKm: 50500,
        timestamp: ts('2026-12-12T10:00:00Z'),
      },
    };
    state.maintenanceLogs = {
      mOverdue: {
        userId: 'u1',
        vehicleId: 'v1',
        category: 'oil_change',
        title: 'Oil & Filter',
        cost: 90,
        odometerKm: 40000,
        nextDueOdometerKm: 50000,
        timestamp: ts('2026-06-01T10:00:00Z'),
      },
      mDueSoon: {
        userId: 'u1',
        vehicleId: 'v2',
        category: 'tax',
        title: 'Motor Tax Renewal',
        cost: 200,
        nextDueDate: ts('2026-12-25T12:00:00Z'),
        timestamp: ts('2026-01-01T10:00:00Z'),
      },
      mUpcoming: {
        userId: 'u1',
        vehicleId: 'v1',
        category: 'brakes',
        title: 'Brake Fluid',
        cost: 70,
        odometerKm: 48000,
        nextDueOdometerKm: 58000,
        timestamp: ts('2026-11-01T10:00:00Z'),
      },
    };

    const tools = captureMaintenanceTools(['read:vehicles']);

    const allRes = await tools.get_maintenance_reminders.fn({});
    expect(allRes.isError).toBeUndefined();
    const allBody = JSON.parse(allRes.content[0].text);
    expect(allBody.count).toBe(3);
    expect(
      allBody.reminders.map((r: { recordId: string; status: string; kmRemaining: number | null; daysRemaining: number | null }) => ({
        recordId: r.recordId,
        status: r.status,
        kmRemaining: r.kmRemaining,
        daysRemaining: r.daysRemaining,
      })),
    ).toEqual([
      { recordId: 'mOverdue', status: 'overdue', kmRemaining: -500, daysRemaining: null },
      { recordId: 'mDueSoon', status: 'due_soon', kmRemaining: null, daysRemaining: 10 },
      { recordId: 'mUpcoming', status: 'upcoming', kmRemaining: 7500, daysRemaining: null },
    ]);

    const vehRes = await tools.get_maintenance_reminders.fn({ vehicleId: 'v2' });
    const vehBody = JSON.parse(vehRes.content[0].text);
    expect(vehBody.count).toBe(1);
    expect(vehBody.reminders[0]).toMatchObject({
      recordId: 'mDueSoon',
      vehicleId: 'v2',
      status: 'due_soon',
    });
  });

  it('registers all maintenance tools in createMcpServer', () => {
    const server = createMcpServer({
      userId: 'u1',
      scopes: ['read:vehicles', 'write:vehicles'],
      tokenId: 't1',
    });
    const registeredTools = Object.keys(
      (server as unknown as { _registeredTools: Record<string, unknown> })._registeredTools ?? {},
    );
    expect(registeredTools).toEqual(
      expect.arrayContaining([
        'list_maintenance',
        'log_maintenance',
        'get_maintenance_reminders',
      ]),
    );
  });
});
