// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FieldValue } from 'firebase-admin/firestore';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

const state = vi.hoisted(() => ({
  homeCurrency: 'EUR' as string | undefined,
  vehicles: {} as Record<string, Record<string, unknown>>,
  fuelLogs: {} as Record<string, Record<string, unknown>>,
  maintenanceLogs: {} as Record<string, Record<string, unknown>>,
  addedMaintenance: [] as Record<string, unknown>[],
  updatedMaintenance: [] as { id: string; data: Record<string, unknown> }[],
  minimalQueryStub: false,
  lastLimit: undefined as number | undefined,
  maintenanceGetCount: 0,
  fuelQueries: [] as [string, string, unknown][][],
}));

vi.mock('../firebase-admin.js', () => ({
  getAdminDb: () => {
    const makeQuery = (
      col: string,
      filters: [string, string, unknown][] = [],
      limitVal?: number,
    ) => {
      const getResult = async () => {
        if (col === 'maintenanceLogs') state.maintenanceGetCount += 1;
        if (col === 'fuelLogs') state.fuelQueries.push(filters);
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
              if (col === 'maintenanceLogs') {
                const d = state.maintenanceLogs[id];
                return d
                  ? { exists: true, id, data: () => d }
                  : { exists: false, id, data: () => undefined };
              }
              return { exists: false, id, data: () => undefined };
            },
            update: async (data: Record<string, unknown>) => {
              state.updatedMaintenance.push({ id, data });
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
import {
  fetchLatestOdometerByVehicle,
  fetchMaintenanceRecords,
  isValidDocId,
  parseOptionalTimestamp,
  toMaintenanceRecordInput,
} from '../maintenanceData.js';
import { getAdminDb } from '../firebase-admin.js';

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
    state.updatedMaintenance = [];
    state.minimalQueryStub = false;
    state.lastLimit = undefined;
    state.maintenanceGetCount = 0;
    state.fuelQueries = [];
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
    const editDenied = await readOnly.edit_maintenance_log.fn({
      logId: 'm1',
      purpose: 'business',
    });
    expect(editDenied.isError).toBe(true);
    expect(state.addedMaintenance).toHaveLength(0);
    expect(state.updatedMaintenance).toHaveLength(0);
  });

  it('lists maintenance logs with optional vehicleId filter, limit cap, and minimal stub fallback', async () => {
    state.maintenanceLogs = {
      m1: {
        userId: 'u1',
        vehicleId: 'v1',
        category: 'oil_change',
        title: 'Oil & Filter',
        cost: 90,
        purpose: 'business',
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
      purpose: 'business',
      timestamp: '2026-11-01T10:00:00.000Z',
      nextDueDate: '2027-11-01T00:00:00.000Z',
    });
    expect(allItems[1]).not.toHaveProperty('purpose');

    const bizRes = await tools.list_maintenance.fn({ purpose: 'business', limit: 1 });
    const bizItems = JSON.parse(bizRes.content[0].text);
    expect(bizItems).toHaveLength(1);
    expect(bizItems[0]).toMatchObject({ id: 'm1', purpose: 'business' });

    const untaggedRes = await tools.list_maintenance.fn({ purpose: 'untagged' });
    const untaggedItems = JSON.parse(untaggedRes.content[0].text);
    expect(untaggedItems).toHaveLength(1);
    expect(untaggedItems[0].id).toBe('m2');

    const filteredRes = await tools.list_maintenance.fn({ vehicleId: 'v1' });
    const filteredItems = JSON.parse(filteredRes.content[0].text);
    expect(filteredItems).toHaveLength(1);
    expect(filteredItems[0].id).toBe('m1');

    state.minimalQueryStub = true;
    const stubRes = await tools.list_maintenance.fn({ limit: 1 });
    const stubItems = JSON.parse(stubRes.content[0].text);
    expect(stubItems).toHaveLength(1);

    const stubPurposeRes = await tools.list_maintenance.fn({ purpose: 'untagged', limit: 1 });
    const stubPurposeItems = JSON.parse(stubPurposeRes.content[0].text);
    expect(stubPurposeItems).toHaveLength(1);
    expect(stubPurposeItems[0].id).toBe('m2');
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
      purpose: 'business',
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
      purpose: 'business',
      source: 'mcp',
      schemaVersion: 2,
    });

    const badPurpose = await tools.log_maintenance.fn({
      vehicleId: 'v1',
      category: 'oil_change',
      title: 'Oil',
      cost: 75,
      purpose: 'vacation',
    });
    expect(badPurpose.isError).toBe(true);
    expect(state.addedMaintenance).toHaveLength(1);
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
        'edit_maintenance_log',
        'get_maintenance_reminders',
      ]),
    );
  });

  it('edits maintenance logs, clears nullable fields via FieldValue.delete, and validates ownership and inputs', async () => {
    state.maintenanceLogs = {
      m1: {
        userId: 'u1',
        vehicleId: 'v1',
        category: 'oil_change',
        title: 'Oil & Filter',
        cost: 90,
        purpose: 'personal',
        provider: 'Old Garage',
        notes: 'Old notes',
        odometerKm: 50000,
        nextDueOdometerKm: 60000,
        nextDueDate: ts('2027-01-01T00:00:00Z'),
        timestamp: ts('2026-06-01T10:00:00Z'),
      },
      foreignLog: {
        userId: 'u2',
        vehicleId: 'foreign',
        category: 'service',
        title: 'Foreign log',
        cost: 120,
        timestamp: ts('2026-06-01T10:00:00Z'),
      },
    };

    const tools = captureMaintenanceTools(['write:vehicles']);

    // Schema rejects invalid purpose
    expect(tools.edit_maintenance_log.def.inputSchema.purpose.safeParse('vacation').success).toBe(false);
    expect(tools.edit_maintenance_log.def.inputSchema.purpose.safeParse('business').success).toBe(true);
    expect(tools.edit_maintenance_log.def.inputSchema.purpose.safeParse(null).success).toBe(true);

    // Rejects invalid logId, missing log, and non-owner log
    for (const badId of ['', '   ', ' m1 ', 'maintenanceLogs/m1', '__name__', '.', '..']) {
      const res = await tools.edit_maintenance_log.fn({ logId: badId, cost: 100 });
      expect(res.isError).toBe(true);
    }
    expect((await tools.edit_maintenance_log.fn({ logId: 'missing', cost: 100 })).isError).toBe(true);
    expect((await tools.edit_maintenance_log.fn({ logId: 'foreignLog', purpose: 'business' })).isError).toBe(true);

    // Rejects invalid field updates, empty strings where invalid, foreign vehicle, and empty update payloads
    expect((await tools.edit_maintenance_log.fn({ logId: 'm1' })).isError).toBe(true);
    expect((await tools.edit_maintenance_log.fn({ logId: 'm1', purpose: 'vacation' })).isError).toBe(true);
    expect((await tools.edit_maintenance_log.fn({ logId: 'm1', category: 'magic' })).isError).toBe(true);
    expect((await tools.edit_maintenance_log.fn({ logId: 'm1', title: '   ' })).isError).toBe(true);
    expect((await tools.edit_maintenance_log.fn({ logId: 'm1', vehicleId: '' })).isError).toBe(true);
    expect((await tools.edit_maintenance_log.fn({ logId: 'm1', vehicleId: 'foreign' })).isError).toBe(true);
    expect((await tools.edit_maintenance_log.fn({ logId: 'm1', cost: -1 })).isError).toBe(true);
    expect((await tools.edit_maintenance_log.fn({ logId: 'm1', odometerKm: -5 })).isError).toBe(true);
    expect((await tools.edit_maintenance_log.fn({ logId: 'm1', nextDueOdometerKm: Number.NaN })).isError).toBe(true);
    expect((await tools.edit_maintenance_log.fn({ logId: 'm1', timestamp: 'not-a-date' })).isError).toBe(true);
    expect((await tools.edit_maintenance_log.fn({ logId: 'm1', nextDueDate: '' })).isError).toBe(true);
    expect(state.updatedMaintenance).toHaveLength(0);

    // Updates fields including vehicle reassignment, timestamps, and purpose
    const updateRes = await tools.edit_maintenance_log.fn({
      logId: 'm1',
      vehicleId: 'v2',
      category: 'service',
      title: ' Full Service ',
      cost: 145,
      odometerKm: 51000,
      nextDueOdometerKm: 61000,
      nextDueDate: '2027-06-15T00:00:00Z',
      provider: ' Main Street Garage ',
      notes: ' Replaced filters ',
      purpose: 'business',
      timestamp: '2026-06-15T09:30:00Z',
    });
    expect(updateRes.isError).toBeUndefined();
    expect(state.updatedMaintenance).toHaveLength(1);
    expect(state.updatedMaintenance[0].id).toBe('m1');
    expect(state.updatedMaintenance[0].data).toMatchObject({
      vehicleId: 'v2',
      category: 'service',
      title: 'Full Service',
      cost: 145,
      odometerKm: 51000,
      nextDueOdometerKm: 61000,
      provider: 'Main Street Garage',
      notes: 'Replaced filters',
      purpose: 'business',
    });
    expect(
      (state.updatedMaintenance[0].data.timestamp as { toDate: () => Date }).toDate().toISOString(),
    ).toBe('2026-06-15T09:30:00.000Z');
    expect(
      (state.updatedMaintenance[0].data.nextDueDate as { toDate: () => Date }).toDate().toISOString(),
    ).toBe('2027-06-15T00:00:00.000Z');

    // Clears nullable fields (including purpose) via FieldValue.delete()
    const clearRes = await tools.edit_maintenance_log.fn({
      logId: 'm1',
      purpose: null,
      odometerKm: null,
      nextDueOdometerKm: null,
      nextDueDate: null,
      provider: null,
      notes: null,
    });
    expect(clearRes.isError).toBeUndefined();
    expect(state.updatedMaintenance).toHaveLength(2);
    const clearedData = state.updatedMaintenance[1].data;
    for (const key of ['purpose', 'odometerKm', 'nextDueOdometerKm', 'nextDueDate', 'provider', 'notes']) {
      expect(FieldValue.delete().isEqual(clearedData[key] as FieldValue)).toBe(true);
    }
  });

  it('rejects whitespace-padded, reserved __*__, and traversal doc IDs via isValidDocId', () => {
    expect(isValidDocId('v1')).toBe(true);
    expect(isValidDocId('__not_closed')).toBe(true);
    for (const bad of ['', '   ', ' v1 ', 'a/b', '.', '..', '__name__', '__reserved__']) {
      expect(isValidDocId(bad)).toBe(false);
    }
  });

  it('handles fractional limit < 1 safely without truncating to 0', async () => {
    state.maintenanceLogs = {
      m1: {
        userId: 'u1',
        vehicleId: 'v1',
        category: 'oil_change',
        title: 'Oil & Filter',
        cost: 90,
        timestamp: ts('2026-11-01T10:00:00Z'),
      },
    };
    const tools = captureMaintenanceTools(['read:vehicles']);

    const res = await tools.list_maintenance.fn({ limit: 0.5 });
    expect(res.isError).toBeUndefined();
    expect(state.lastLimit).toBe(100);
    expect(JSON.parse(res.content[0].text)).toHaveLength(1);

    state.lastLimit = undefined;
    const direct = await fetchMaintenanceRecords(getAdminDb(), 'u1', { limit: 0.5 });
    expect(state.lastLimit).toBeUndefined();
    expect(direct.serialized).toHaveLength(1);
  });

  it('rejects out-of-range ISO dates and __reserved__ vehicleId in log_maintenance', async () => {
    expect(parseOptionalTimestamp('10000-01-01T00:00:00Z')).toBeNull();
    expect(parseOptionalTimestamp('+010000-01-01T00:00:00Z')).toBeNull();
    expect(parseOptionalTimestamp('0000-12-31T23:59:59Z')).toBeNull();
    expect(parseOptionalTimestamp('0001-01-01T00:00:00Z')).not.toBeNull();
    expect(parseOptionalTimestamp('9999-12-31T23:59:59.999Z')).not.toBeNull();

    const tools = captureMaintenanceTools(['write:vehicles']);
    for (const badDate of ['10000-01-01T00:00:00Z', '+010000-01-01T00:00:00Z', '0000-12-31T23:59:59Z']) {
      const badTsRes = await tools.log_maintenance.fn({
        vehicleId: 'v1',
        category: 'oil_change',
        title: 'Oil',
        cost: 70,
        timestamp: badDate,
      });
      expect(badTsRes.isError).toBe(true);

      const badDueRes = await tools.log_maintenance.fn({
        vehicleId: 'v1',
        category: 'oil_change',
        title: 'Oil',
        cost: 70,
        nextDueDate: badDate,
      });
      expect(badDueRes.isError).toBe(true);
    }

    const reservedRes = await tools.log_maintenance.fn({
      vehicleId: '__reserved__',
      category: 'oil_change',
      title: 'Oil',
      cost: 70,
    });
    expect(reservedRes.isError).toBe(true);
    expect(state.addedMaintenance).toHaveLength(0);
  });

  it('reads maintenanceLogs only once and scopes fuelLogs by vehicleId in get_maintenance_reminders', async () => {
    state.fuelLogs = {
      f1: { userId: 'u1', vehicleId: 'v1', odometerKm: 40000, timestamp: ts('2026-12-01T10:00:00Z') },
    };
    state.maintenanceLogs = {
      m1: {
        userId: 'u1',
        vehicleId: 'v1',
        category: 'oil_change',
        title: 'Oil',
        cost: 80,
        nextDueOdometerKm: 50000,
        timestamp: ts('2026-11-01T10:00:00Z'),
      },
    };
    const tools = captureMaintenanceTools(['read:vehicles']);

    const res = await tools.get_maintenance_reminders.fn({ vehicleId: 'v1' });
    expect(res.isError).toBeUndefined();
    expect(state.maintenanceGetCount).toBe(1);
    expect(state.fuelQueries).toHaveLength(1);
    expect(state.fuelQueries[0]).toContainEqual(['vehicleId', '==', 'v1']);

    // Direct call without preloadedMaintenanceDocs scopes both collections & guards client-side
    state.maintenanceGetCount = 0;
    state.fuelQueries = [];
    const odoScoped = await fetchLatestOdometerByVehicle(getAdminDb(), 'u1', { vehicleId: 'v1' });
    expect(odoScoped).toEqual({ v1: 40000 });
    expect(state.maintenanceGetCount).toBe(1);
    expect(state.fuelQueries[0]).toContainEqual(['vehicleId', '==', 'v1']);

    const odoPreloaded = await fetchLatestOdometerByVehicle(getAdminDb(), 'u1', {
      vehicleId: 'v1',
      preloadedMaintenanceDocs: [
        { vehicleId: 'v1', odometerKm: 42000 },
        { vehicleId: 'v2', odometerKm: 99999 },
      ],
    });
    expect(odoPreloaded).toEqual({ v1: 42000 });
    expect(state.maintenanceGetCount).toBe(1);
  });

  it('supports upkeep/accessories, location, and providerUrl across MCP tools and mapper', async () => {
    const tools = captureMaintenanceTools(['write:vehicles']);

    const badUrl = await tools.log_maintenance.fn({
      vehicleId: 'v1',
      category: 'upkeep',
      title: 'Car Wash',
      cost: 15,
      providerUrl: 'javascript:alert(1)',
    });
    expect(badUrl.isError).toBe(true);

    const created = await tools.log_maintenance.fn({
      vehicleId: 'v1',
      category: 'upkeep',
      title: 'Car Wash',
      cost: 15,
      provider: 'Long Mile Motors',
      location: ' Kilmainham ',
      providerUrl: ' https://www.google.com/maps/place/Long+Mile+Motors ',
      notes: '   ',
    });
    expect(created.isError).toBeUndefined();
    expect(state.addedMaintenance[0]).toMatchObject({
      category: 'upkeep',
      location: 'Kilmainham',
      providerUrl: 'https://www.google.com/maps/place/Long+Mile+Motors',
    });
    expect(state.addedMaintenance[0]).not.toHaveProperty('notes');

    state.maintenanceLogs = {
      m1: {
        userId: 'u1',
        vehicleId: 'v1',
        category: 'accessories',
        title: 'Wiper Blades',
        cost: 20,
      },
    };
    const badEditUrl = await tools.edit_maintenance_log.fn({
      logId: 'm1',
      providerUrl: 'not-a-url',
    });
    expect(badEditUrl.isError).toBe(true);

    const cleared = await tools.edit_maintenance_log.fn({
      logId: 'm1',
      category: 'accessories',
      location: null,
      providerUrl: null,
    });
    expect(cleared.isError).toBeUndefined();
    expect(FieldValue.delete().isEqual(state.updatedMaintenance[0].data.location as FieldValue)).toBe(true);
    expect(FieldValue.delete().isEqual(state.updatedMaintenance[0].data.providerUrl as FieldValue)).toBe(true);

    const mapped = toMaintenanceRecordInput('m-map', {
      vehicleId: 'v1',
      category: 'upkeep',
      title: 'Wash',
      cost: 10,
      location: ' Dublin ',
      providerUrl: 'https://example.com/wash',
      timestamp: ts('2026-12-01T10:00:00Z'),
    });
    expect(mapped).toMatchObject({
      location: 'Dublin',
      providerUrl: 'https://example.com/wash',
    });

    const mappedBadUrl = toMaintenanceRecordInput('m-map-bad', {
      vehicleId: 'v1',
      category: 'accessories',
      title: 'Wipers',
      cost: 15,
      providerUrl: 'javascript:alert(1)',
      timestamp: ts('2026-12-01T10:00:00Z'),
    });
    expect(mappedBadUrl).not.toBeNull();
    expect(mappedBadUrl).not.toHaveProperty('providerUrl');
  });
});
