// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

const state = vi.hoisted(() => ({
  logs: [] as { id: string; data: () => Record<string, unknown> }[],
  vehicles: [] as { id: string; data: () => Record<string, unknown> }[],
  homeCurrency: 'EUR',
}));

vi.mock('../firebase-admin.js', () => ({
  getAdminDb: () => ({
    collection: (col: string) => {
      const makeQuery = () => ({
        where: () => makeQuery(),
        orderBy: () => makeQuery(),
        get: async () => ({ docs: col === 'vehicles' ? state.vehicles : state.logs }),
      });
      return {
        ...makeQuery(),
        doc: () => ({
          get: async () => ({ exists: true, data: () => ({ homeCurrency: state.homeCurrency }) }),
        }),
      };
    },
  }),
}));

import { registerAnalyticsTools } from '../tools/analytics.js';
import { registerAnalyticsResources } from '../resources/analytics.js';

const ts = (iso: string) => ({
  toMillis: () => new Date(iso).getTime(),
  toDate: () => new Date(iso),
});

describe('MCP analytics tools and resources (interval efficiency)', () => {
  beforeEach(() => {
    state.homeCurrency = 'EUR';
    state.vehicles = [{ id: 'v1', data: () => ({ name: 'Corolla' }) }];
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

  it('uses aggregateIntervalEfficiency in get_analytics and compare_vehicles (excluding trailing partial)', async () => {
    const tools: Record<string, (args: Record<string, unknown>) => Promise<{ content: { text: string }[] }>> = {};
    const server = { registerTool: (name: string, _def: unknown, fn: (typeof tools)[string]) => { tools[name] = fn; } };
    registerAnalyticsTools(server as unknown as McpServer, 'u1');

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
});
