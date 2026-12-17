// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

const state = vi.hoisted(() => ({
  logs: [] as { id: string; data: () => Record<string, unknown> }[],
  maintenanceLogs: [] as { id: string; data: () => Record<string, unknown> }[],
  vehicles: [] as { id: string; data: () => Record<string, unknown> }[],
  stations: {} as Record<string, Record<string, unknown>>,
  minimalStationsStub: false,
  useGetAll: false,
  getAllCalls: [] as string[][],
  stationDocGetCalls: 0,
  homeCurrency: 'EUR',
  monthlyBudget: undefined as number | undefined,
}));

vi.mock('../firebase-admin.js', () => ({
  getAdminDb: () => ({
    ...(state.useGetAll
      ? {
          getAll: async (...refs: { id: string }[]) => {
            state.getAllCalls.push(refs.map((r) => r.id));
            return refs.map((ref) => {
              const s = state.stations[ref.id];
              return s ? { exists: true, id: ref.id, data: () => s } : { exists: false, id: ref.id, data: () => undefined };
            });
          },
        }
      : {}),
    collection: (col: string) => {
      if (col === 'stations' && state.minimalStationsStub) {
        return {
          where: () => ({ get: async () => ({ docs: [] }) }),
          get: async () => ({ docs: [] }),
        };
      }
      const makeQuery = (filters: [string, string, unknown][] = []) => ({
        where: (field: string, op: string, val: unknown) => makeQuery([...filters, [field, op, val]]),
        orderBy: () => makeQuery(filters),
        get: async () => {
          const source = col === 'vehicles'
            ? state.vehicles
            : col === 'fuelLogs'
              ? state.logs
              : col === 'maintenanceLogs'
                ? state.maintenanceLogs
                : [];
          const docs = source.filter((doc) => {
            const d = doc.data();
            return filters.every(([f, op, v]) => {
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
            });
          });
          return { docs };
        },
      });
      return {
        ...makeQuery(),
        doc: (id: string) => {
          if (col === 'stations' && id.includes('/')) {
            throw new Error(`Invalid station doc id: ${id}`);
          }
          return {
            id,
            get: async () => {
              if (col === 'stations') {
                state.stationDocGetCalls += 1;
                const s = state.stations[id];
                return s ? { exists: true, id, data: () => s } : { exists: false, id, data: () => undefined };
              }
              return {
                exists: true,
                id,
                data: () => ({
                  homeCurrency: state.homeCurrency,
                  ...(state.monthlyBudget !== undefined ? { monthlyBudget: state.monthlyBudget } : {}),
                }),
              };
            },
          };
        },
      };
    },
  }),
}));

import { registerAnalyticsTools } from '../tools/analytics.js';
import { registerAnalyticsResources } from '../resources/analytics.js';
import { createMcpServer } from '../server.js';

const ts = (iso: string) => ({
  toMillis: () => new Date(iso).getTime(),
  toDate: () => new Date(iso),
});

describe('MCP analytics tools and resources (interval efficiency)', () => {
  beforeEach(() => {
    state.homeCurrency = 'EUR';
    state.monthlyBudget = undefined;
    state.stations = {};
    state.maintenanceLogs = [];
    state.minimalStationsStub = false;
    state.useGetAll = false;
    state.getAllCalls = [];
    state.stationDocGetCalls = 0;
    state.vehicles = [{ id: 'v1', data: () => ({ userId: 'u1', name: 'Corolla' }) }];
    state.logs = [
      {
        id: 'l1',
        data: () => ({
          userId: 'u1', vehicleId: 'v1', cost: 60, distanceKm: 500, fuelAmountLiters: 40,
          fillType: 'full', timestamp: ts('2026-01-05T10:00:00Z'),
        }),
      },
      {
        id: 'l2',
        data: () => ({
          userId: 'u1', vehicleId: 'v1', cost: 30, distanceKm: 200, fuelAmountLiters: 20,
          fillType: 'partial', timestamp: ts('2026-01-25T10:00:00Z'),
        }),
      },
      {
        id: 'l3',
        data: () => ({
          userId: 'u1', vehicleId: 'v1', cost: 45, distanceKm: 300, fuelAmountLiters: 30,
          fillType: 'full', timestamp: ts('2026-02-02T10:00:00Z'),
        }),
      },
      {
        id: 'l4',
        data: () => ({
          userId: 'u1', vehicleId: 'v1', cost: 15, distanceKm: 100, fuelAmountLiters: 10,
          fillType: 'partial', timestamp: ts('2026-02-10T10:00:00Z'),
        }),
      },
    ];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('uses aggregateIntervalEfficiency in get_analytics and compare_vehicles (excluding trailing partial)', async () => {
    const tools: Record<string, (args: Record<string, unknown>) => Promise<{ content: { text: string }[] }>> = {};
    const server = { registerTool: (name: string, _def: unknown, fn: (typeof tools)[string]) => { tools[name] = fn; } };
    registerAnalyticsTools(server as unknown as McpServer, 'u1', { userId: 'u1', scopes: ['read:logs'], tokenId: 't1' });

    // Valid intervals: l1 (500/40) + (l2+l3 = 500/50) => 1000 / 90 = 11.111... km/L; l4 trailing partial excluded
    const analyticsRes = JSON.parse((await tools.get_analytics({})).content[0].text);
    expect(analyticsRes.efficiency.kml).toBeCloseTo(1000 / 90, 5);
    expect(analyticsRes.efficiency.mpgUS).toBeGreaterThan(26);

    const compareRes = JSON.parse((await tools.compare_vehicles({})).content[0].text);
    expect(compareRes[0].kml).toBeCloseTo(1000 / 90, 5);
    expect(compareRes[0].mpgUS).toBeGreaterThan(26);
  });

  it('uses aggregateIntervalEfficiency across analytics summary, monthly, and vehicle resources', async () => {
    const resources: Record<string, () => Promise<{ contents: { text: string }[] }>> = {};
    const server = { registerResource: (name: string, _uri: string, _meta: unknown, fn: (typeof resources)[string]) => { resources[name] = fn; } };
    registerAnalyticsResources(server as unknown as McpServer, 'u1');

    const summary = JSON.parse((await resources['analytics-summary']()).contents[0].text);
    expect(summary.averageEfficiency.kml).toBeCloseTo(1000 / 90, 5);
    expect(summary.averageEfficiency.mpgUS).toBeGreaterThan(26);

    const monthly = JSON.parse((await resources['analytics-monthly']()).contents[0].text);
    // 2026-01 has l1 (500/40 = 12.5) while l2 carries into Feb; 2026-02 closes (l2+l3 = 500/50 = 10)
    expect(monthly.find((m: { month: string }) => m.month === '2026-01').avgEfficiencyKml).toBeCloseTo(12.5, 5);
    expect(monthly.find((m: { month: string }) => m.month === '2026-02').avgEfficiencyKml).toBeCloseTo(10, 5);

    const vehicles = JSON.parse((await resources['analytics-vehicles']()).contents[0].text);
    expect(vehicles[0].avgEfficiencyKml).toBeCloseTo(1000 / 90, 5);
    expect(vehicles[0].avgMpgUS).toBeGreaterThan(26);
  });

  it('returns forecast, efficiency anomaly, refuel prediction, and station insights from get_driver_insights', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));

    state.homeCurrency = 'EUR';
    state.monthlyBudget = 250;
    state.vehicles = [
      { id: 'v1', data: () => ({ userId: 'u1', name: 'Corolla', isArchived: false }) },
      { id: 'v2', data: () => ({ userId: 'u1', name: 'Civic', isArchived: false }) },
    ];
    state.stations = {
      s1: { name: 'Circle K M50', brand: 'Circle K' },
      s2: { name: 'Shell N7', brand: 'Shell' },
    };
    state.logs = [
      {
        id: 'l1',
        data: () => ({
          userId: 'u1', vehicleId: 'v1', stationId: 's1', brand: 'Circle K',
          cost: 45, distanceKm: 600, fuelAmountLiters: 30, fillType: 'full', homeCurrency: 'EUR',
          timestamp: ts('2026-10-26T10:00:00Z'),
        }),
      },
      {
        id: 'l2',
        data: () => ({
          userId: 'u1', vehicleId: 'v1', stationId: 's2', brand: 'Shell',
          cost: 54, distanceKm: 600, fuelAmountLiters: 30, fillType: 'full', homeCurrency: 'EUR',
          timestamp: ts('2026-11-05T10:00:00Z'),
        }),
      },
      {
        id: 'l3',
        data: () => ({
          userId: 'u1', vehicleId: 'v1', stationId: 's1', brand: 'circle-k',
          cost: 45, distanceKm: 600, fuelAmountLiters: 30, fillType: 'full', homeCurrency: 'EUR',
          timestamp: ts('2026-11-15T10:00:00Z'),
        }),
      },
      {
        id: 'l4',
        data: () => ({
          userId: 'u1', vehicleId: 'v1', stationId: 's2', brand: 'Shell',
          cost: 54, distanceKm: 450, fuelAmountLiters: 30, fillType: 'full', homeCurrency: 'EUR',
          timestamp: ts('2026-12-03T10:00:00Z'),
        }),
      },
      {
        id: 'l5',
        data: () => ({
          userId: 'u1', vehicleId: 'v1', stationId: 's1', brand: 'Circle K',
          cost: 45, distanceKm: 420, fuelAmountLiters: 30, fillType: 'full', homeCurrency: 'EUR',
          timestamp: ts('2026-12-13T10:00:00Z'),
        }),
      },
      {
        id: 'l6',
        data: () => ({
          userId: 'u1', vehicleId: 'v2', stationId: 's2', brand: 'Maxol',
          cost: 50, distanceKm: 500, fuelAmountLiters: 25, fillType: 'full', homeCurrency: 'EUR',
          timestamp: ts('2026-12-10T10:00:00Z'),
        }),
      },
    ];

    const tools: Record<string, (args: Record<string, unknown>) => Promise<{ content: { text: string }[] }>> = {};
    const server = { registerTool: (name: string, _def: unknown, fn: (typeof tools)[string]) => { tools[name] = fn; } };
    registerAnalyticsTools(server as unknown as McpServer, 'u1', { userId: 'u1', scopes: ['read:logs'], tokenId: 't1' });

    const res = JSON.parse((await tools.get_driver_insights({})).content[0].text);
    expect(res.homeCurrency).toBe('EUR');
    expect(res.vehicleId).toBeNull();
    expect(res.forecast).toMatchObject({ mtdSpend: 149, budget: 250, status: 'over_pace' });
    expect(res.anomalies).toHaveLength(1);
    expect(res.anomalies[0]).toMatchObject({
      vehicleId: 'v1',
      vehicleName: 'Corolla',
      baselineKmPerLitre: 20,
      recentKmPerLitre: 14,
      dropPercent: 30,
    });
    expect(res.refuelPredictions).toHaveLength(1);
    expect(res.refuelPredictions[0]).toMatchObject({
      vehicleId: 'v1',
      vehicleName: 'Corolla',
      medianIntervalDays: 10,
      isOverdue: false,
      estimatedCost: 45,
      avgPricePerLitre: 1.5,
    });
    expect(res.bestValueStations[0]).toMatchObject({
      key: 'station:s1',
      label: 'Circle K M50',
      stationId: 's1',
      brand: 'Circle K',
      avgPricePerLitre: 1.5,
      visitCount: 3,
    });
    expect(res.canonicalBrands).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'circle k', label: 'Circle K', count: 3, variants: ['Circle K', 'circle-k'] }),
        expect.objectContaining({ key: 'maxol', label: 'Maxol', count: 1 }),
      ]),
    );

    const filtered = JSON.parse((await tools.get_driver_insights({ vehicleId: 'v1' })).content[0].text);
    expect(filtered.vehicleId).toBe('v1');
    expect(filtered.forecast.mtdSpend).toBe(99);
    expect(filtered.canonicalBrands.some((b: { key: string }) => b.key === 'maxol')).toBe(false);

    // Minimal query stub for stations without .doc() should degrade gracefully
    state.minimalStationsStub = true;
    const minimalStubRes = JSON.parse((await tools.get_driver_insights({})).content[0].text);
    expect(minimalStubRes.bestValueStations[0]).toMatchObject({
      key: 'station:s1',
      label: 'Circle K',
      stationId: 's1',
    });
  });

  it('batches station lookups via db.getAll and skips corrupt stationId containing /', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));

    state.useGetAll = true;
    state.getAllCalls = [];
    state.stationDocGetCalls = 0;
    state.stations = {
      s1: { name: 'Circle K M50', brand: 'Circle K' },
      s2: { name: 'Shell N7', brand: 'Shell' },
    };
    state.logs = [
      {
        id: 'l1',
        data: () => ({
          userId: 'u1', vehicleId: 'v1', stationId: 's1', brand: 'Circle K',
          cost: 45, distanceKm: 500, fuelAmountLiters: 30, homeCurrency: 'EUR',
          timestamp: ts('2026-12-01T10:00:00Z'),
        }),
      },
      {
        id: 'l2',
        data: () => ({
          userId: 'u1', vehicleId: 'v1', stationId: 's1', brand: 'Circle K',
          cost: 45, distanceKm: 500, fuelAmountLiters: 30, homeCurrency: 'EUR',
          timestamp: ts('2026-12-05T10:00:00Z'),
        }),
      },
      {
        id: 'l3',
        data: () => ({
          userId: 'u1', vehicleId: 'v1', stationId: 's2', brand: 'Shell',
          cost: 60, distanceKm: 500, fuelAmountLiters: 30, homeCurrency: 'EUR',
          timestamp: ts('2026-12-08T10:00:00Z'),
        }),
      },
      {
        id: 'lBad',
        data: () => ({
          userId: 'u1', vehicleId: 'v1', stationId: 'stations/corrupt', brand: 'Shell',
          cost: 60, distanceKm: 500, fuelAmountLiters: 30, homeCurrency: 'EUR',
          timestamp: ts('2026-12-10T10:00:00Z'),
        }),
      },
    ];

    const tools: Record<string, (args: Record<string, unknown>) => Promise<{ content: { text: string }[] }>> = {};
    const server = { registerTool: (name: string, _def: unknown, fn: (typeof tools)[string]) => { tools[name] = fn; } };
    registerAnalyticsTools(server as unknown as McpServer, 'u1', { userId: 'u1', scopes: ['read:logs'], tokenId: 't1' });

    const res = JSON.parse((await tools.get_driver_insights({})).content[0].text);
    expect(state.getAllCalls).toEqual([['s1', 's2']]);
    expect(state.stationDocGetCalls).toBe(0);
    expect(res.bestValueStations[0]).toMatchObject({
      key: 'station:s1',
      label: 'Circle K M50',
      stationId: 's1',
    });
  });

  it('computes tax-year expense summary via get_tax_expense_summary across fuel and maintenance logs', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));

    state.homeCurrency = 'GBP';
    state.vehicles = [
      { id: 'v1', data: () => ({ userId: 'u1', name: 'Corolla' }) },
      { id: 'v2', data: () => ({ userId: 'u1', name: 'Van' }) },
    ];
    state.logs = [
      {
        id: 'f1',
        data: () => ({
          userId: 'u1', vehicleId: 'v1', brand: 'Circle K', cost: 60, distanceKm: 500, fuelAmountLiters: 40,
          purpose: 'business', timestamp: ts('2026-03-10T10:00:00Z'),
        }),
      },
      {
        id: 'f2',
        data: () => ({
          userId: 'u1', vehicleId: 'v2', brand: 'Esso', cost: 40, distanceKm: 300, fuelAmountLiters: 25,
          timestamp: ts('2026-04-02T10:00:00Z'),
        }),
      },
      {
        id: 'fPriorYear',
        data: () => ({
          userId: 'u1', vehicleId: 'v1', brand: 'Shell', cost: 999, distanceKm: 1000, fuelAmountLiters: 50,
          purpose: 'business', timestamp: ts('2025-12-31T23:59:59Z'),
        }),
      },
    ];
    state.maintenanceLogs = [
      {
        id: 'm1',
        data: () => ({
          userId: 'u1', vehicleId: 'v1', category: 'service', title: 'Annual Service', cost: 150,
          purpose: 'business', timestamp: ts('2026-03-20T10:00:00Z'),
        }),
      },
    ];

    const tools: Record<string, (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>> = {};
    const server = { registerTool: (name: string, _def: unknown, fn: (typeof tools)[string]) => { tools[name] = fn; } };
    registerAnalyticsTools(server as unknown as McpServer, 'u1', {
      userId: 'u1',
      scopes: ['read:logs', 'read:vehicles'],
      tokenId: 't1',
    });

    // Defaults to current UTC year (2026) and includes all purposes
    const allRes = JSON.parse((await tools.get_tax_expense_summary({})).content[0].text);
    expect(allRes).toMatchObject({
      year: 2026,
      homeCurrency: 'GBP',
      currencies: ['GBP'],
      mixedCurrencies: false,
      vehicleId: null,
      purposeFilter: null,
      entryCount: 3,
      fuelCount: 2,
      maintenanceCount: 1,
      totalCost: 250,
      fuelCost: 100,
      maintenanceCost: 150,
    });
    expect(allRes.byPurpose).toHaveLength(2);
    expect(allRes.byVehicle).toHaveLength(2);
    expect(allRes.byMonth).toHaveLength(2);
    expect(allRes.entries).toHaveLength(3);

    // Filters by purpose and vehicleId
    const bizRes = JSON.parse((await tools.get_tax_expense_summary({ year: 2026, vehicleId: 'v1', purpose: 'business' })).content[0].text);
    expect(bizRes).toMatchObject({
      year: 2026,
      vehicleId: 'v1',
      purposeFilter: 'business',
      entryCount: 2,
      totalCost: 210,
    });

    const untaggedRes = JSON.parse((await tools.get_tax_expense_summary({ year: 2026, purpose: 'untagged' })).content[0].text);
    expect(untaggedRes.entryCount).toBe(1);
    expect(untaggedRes.entries[0].id).toBe('f2');

    // Validates bad vehicleId
    for (const badId of ['vehicles/v1', '__name__', ' v1 ', '']) {
      const errRes = await tools.get_tax_expense_summary({ vehicleId: badId });
      expect(errRes.isError).toBe(true);
    }

    // Scope enforcement: get_tax_expense_summary requires BOTH read:logs and read:vehicles
    const callSummary = async (scopes: string[] | undefined) => {
      const scopedTools: Record<string, (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>> = {};
      const scopedServer = {
        registerTool: (name: string, _def: unknown, fn: (typeof scopedTools)[string]) => { scopedTools[name] = fn; },
      };
      registerAnalyticsTools(
        scopedServer as unknown as McpServer,
        'u1',
        scopes ? { userId: 'u1', scopes, tokenId: 't1' } : undefined,
      );
      return {
        scopedTools,
        summaryRes: await scopedTools.get_tax_expense_summary({}),
      };
    };

    const logsOnly = await callSummary(['read:logs']);
    expect(logsOnly.summaryRes.isError).toBe(true);
    expect(logsOnly.summaryRes.content[0].text).toBe('Unauthorized: requires read:logs and read:vehicles scopes.');
    // Fuel-only analytics tools remain usable with read:logs only
    expect((await logsOnly.scopedTools.get_analytics({})).isError).toBeUndefined();
    expect((await logsOnly.scopedTools.get_driver_insights({})).isError).toBeUndefined();

    const vehiclesOnly = await callSummary(['read:vehicles']);
    expect(vehiclesOnly.summaryRes.isError).toBe(true);
    expect(vehiclesOnly.summaryRes.content[0].text).toBe('Unauthorized: requires read:logs and read:vehicles scopes.');
    expect((await vehiclesOnly.scopedTools.get_analytics({})).isError).toBe(true);
    expect((await vehiclesOnly.scopedTools.compare_vehicles({})).isError).toBe(true);
    expect((await vehiclesOnly.scopedTools.get_driver_insights({})).isError).toBe(true);

    const noIdentity = await callSummary(undefined);
    expect(noIdentity.summaryRes.isError).toBe(true);

    // createMcpServer scope wiring
    const withBoth = createMcpServer({ userId: 'u1', scopes: ['read:logs', 'read:vehicles'], tokenId: 't1' });
    const withLogsOnly = createMcpServer({ userId: 'u1', scopes: ['read:logs'], tokenId: 't1' });
    const withVehiclesOnly = createMcpServer({ userId: 'u1', scopes: ['read:vehicles'], tokenId: 't1' });
    type RegisteredToolMap = Record<string, { handler: (args: Record<string, unknown>, extra: unknown) => Promise<{ content: { text: string }[]; isError?: boolean }> }>;
    const registeredToolsOf = (s: unknown) => (s as { _registeredTools: RegisteredToolMap })._registeredTools ?? {};
    const toolNames = (s: unknown) => Object.keys(registeredToolsOf(s));

    expect(toolNames(withBoth)).toContain('get_tax_expense_summary');
    expect(toolNames(withVehiclesOnly)).not.toContain('get_tax_expense_summary');
    const bothServerRes = await registeredToolsOf(withBoth).get_tax_expense_summary.handler({}, {});
    expect(bothServerRes.isError).toBeUndefined();
    const logsOnlyServerRes = await registeredToolsOf(withLogsOnly).get_tax_expense_summary.handler({}, {});
    expect(logsOnlyServerRes.isError).toBe(true);
    expect(logsOnlyServerRes.content[0].text).toBe('Unauthorized: requires read:logs and read:vehicles scopes.');
  });
});
