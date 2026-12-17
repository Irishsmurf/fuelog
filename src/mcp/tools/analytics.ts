import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '../firebase-admin.js';
import type { TokenIdentity } from '../auth.js';
import { hasScope } from '../auth.js';
import {
  aggregateIntervalEfficiency,
  computeDriverInsights,
  pricePerLitre,
  TRIP_PURPOSES,
  type InsightLog,
  type InsightStation,
  type InsightVehicle,
} from '../../../packages/core/src/index.js';
import { fetchTaxYearExpenseSummary } from '../expensesData.js';
import {
  fetchStationsForLogs,
  readProfilePrefs,
  toInsightLogs,
  toInsightVehicles,
} from '../insightsData.js';
import { isValidDocId } from '../maintenanceData.js';
import type { ServerLog } from '../types.js';

const VALID_TRIP_PURPOSES = new Set<string>(TRIP_PURPOSES);
const UNAUTHORIZED_READ_LOGS = {
  content: [{ type: 'text' as const, text: 'Error: token does not have the required scope.' }],
  isError: true,
};
const UNAUTHORIZED_EXPENSES = {
  content: [{ type: 'text' as const, text: 'Unauthorized: requires read:logs and read:vehicles scopes.' }],
  isError: true,
};

async function fetchLogs(
  userId: string,
  opts: { vehicleId?: string; startDate?: string; endDate?: string; since?: Date } = {},
): Promise<ServerLog[]> {
  const db = getAdminDb();
  let q = db.collection('fuelLogs')
    .where('userId', '==', userId)
    .orderBy('timestamp', 'desc') as FirebaseFirestore.Query;
  if (opts.vehicleId) q = q.where('vehicleId', '==', opts.vehicleId);
  if (opts.since) {
    q = q.where('timestamp', '>=', Timestamp.fromDate(opts.since));
  } else if (opts.startDate) {
    q = q.where('timestamp', '>=', Timestamp.fromDate(new Date(opts.startDate)));
  }
  if (opts.endDate) q = q.where('timestamp', '<=', Timestamp.fromDate(new Date(opts.endDate + 'T23:59:59Z')));
  const snap = await q.get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as ServerLog));
}

async function fetchDriverInsightsData(userId: string, vehicleId?: string): Promise<{
  logs: InsightLog[];
  vehicles: InsightVehicle[];
  stations: InsightStation[];
  homeCurrency: string;
  monthlyBudget: number | null;
}> {
  const db = getAdminDb();
  const since = new Date(Date.now() - 365 * 86_400_000);
  const [rawLogs, vehiclesSnap, profileDoc] = await Promise.all([
    fetchLogs(userId, { vehicleId, since }),
    db.collection('vehicles').where('userId', '==', userId).get(),
    db.collection('userProfiles').doc(userId).get(),
  ]);

  const logs = toInsightLogs(rawLogs);
  const vehicles = toInsightVehicles(vehiclesSnap.docs);
  const { homeCurrency, monthlyBudget } = readProfilePrefs(profileDoc);
  const stations = await fetchStationsForLogs(db, logs);

  return { logs, vehicles, stations, homeCurrency, monthlyBudget };
}

export function registerAnalyticsTools(
  server: McpServer,
  userId: string,
  identity?: TokenIdentity,
) {
  server.registerTool('get_analytics', {
    description: 'Compute fuel efficiency and cost statistics for a time period or vehicle.',
    inputSchema: {
      vehicleId: z.string().optional().describe('Limit to a specific vehicle'),
      startDate: z.string().optional().describe('Start date (ISO 8601, e.g. 2025-01-01)'),
      endDate: z.string().optional().describe('End date (ISO 8601, e.g. 2025-12-31)'),
    },
  }, async ({ vehicleId, startDate, endDate }) => {
    if (!identity || !hasScope(identity, 'read:logs')) return UNAUTHORIZED_READ_LOGS;
    const db = getAdminDb();
    const [logs, profileDoc] = await Promise.all([
      fetchLogs(userId, { vehicleId, startDate, endDate }),
      db.collection('userProfiles').doc(userId).get(),
    ]);
    const { homeCurrency } = readProfilePrefs(profileDoc);

    if (logs.length === 0) {
      return { content: [{ type: 'text' as const, text: 'No logs found for the specified filters.' }] };
    }

    const totalSpent = logs.reduce((s, l) => s + (l.cost ?? 0), 0);
    const totalLiters = logs.reduce((s, l) => s + (l.fuelAmountLiters ?? 0), 0);
    const totalKm = logs.reduce((s, l) => s + (l.distanceKm ?? 0), 0);
    const eff = aggregateIntervalEfficiency(toInsightLogs(logs));

    const result = {
      logCount: logs.length,
      totalSpent: Math.round(totalSpent * 100) / 100,
      homeCurrency,
      totalFuelLiters: Math.round(totalLiters * 100) / 100,
      totalDistanceKm: Math.round(totalKm * 100) / 100,
      efficiency: {
        kml: eff.kmPerLitre,
        l100km: eff.litresPer100km,
        mpgUK: eff.mpgUK,
        mpgUS: eff.mpgUS,
      },
      avgCostPerLiter: pricePerLitre(totalSpent, totalLiters),
      avgCostPerKm: totalKm > 0 ? Math.round((totalSpent / totalKm) * 10000) / 10000 : null,
      filters: { vehicleId: vehicleId ?? null, startDate: startDate ?? null, endDate: endDate ?? null },
    };
    return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
  });

  server.registerTool('compare_vehicles', {
    description: 'Compare fuel efficiency and costs across multiple vehicles.',
    inputSchema: {
      vehicleIds: z.array(z.string()).optional().describe('Specific vehicle IDs to compare (defaults to all vehicles)'),
      startDate: z.string().optional().describe('Start date for comparison period'),
      endDate: z.string().optional().describe('End date for comparison period'),
    },
  }, async ({ vehicleIds, startDate, endDate }) => {
    if (!identity || !hasScope(identity, 'read:logs')) return UNAUTHORIZED_READ_LOGS;
    const db = getAdminDb();
    const [allLogs, vehiclesSnapshot] = await Promise.all([
      fetchLogs(userId, { startDate, endDate }),
      db.collection('vehicles').where('userId', '==', userId).get(),
    ]);

    const vehicleMap = new Map<string, string>();
    vehiclesSnapshot.docs.forEach(d => vehicleMap.set(d.id, d.data().name ?? d.id));

    const filteredLogs = vehicleIds
      ? allLogs.filter(l => l.vehicleId && vehicleIds.includes(l.vehicleId))
      : allLogs;

    const byVehicle = new Map<string, ServerLog[]>();
    for (const log of filteredLogs) {
      const vid = log.vehicleId ?? '__unknown__';
      if (!byVehicle.has(vid)) byVehicle.set(vid, []);
      byVehicle.get(vid)!.push(log);
    }

    const comparison = [...byVehicle.entries()].map(([vehicleId, logs]) => {
      const totalSpent = logs.reduce((s, l) => s + (l.cost ?? 0), 0);
      const totalLiters = logs.reduce((s, l) => s + (l.fuelAmountLiters ?? 0), 0);
      const totalKm = logs.reduce((s, l) => s + (l.distanceKm ?? 0), 0);
      const eff = aggregateIntervalEfficiency(toInsightLogs(logs));
      return {
        vehicleId,
        vehicleName: vehicleMap.get(vehicleId) ?? (vehicleId === '__unknown__' ? 'No vehicle' : vehicleId),
        logCount: logs.length,
        totalSpent: Math.round(totalSpent * 100) / 100,
        totalKm: Math.round(totalKm * 100) / 100,
        kml: eff.kmPerLitre,
        mpgUK: eff.mpgUK,
        mpgUS: eff.mpgUS,
        l100km: eff.litresPer100km,
        avgCostPerLiter: pricePerLitre(totalSpent, totalLiters),
      };
    });

    return { content: [{ type: 'text' as const, text: JSON.stringify(comparison, null, 2) }] };
  });

  server.registerTool('get_driver_insights', {
    description: 'Compute driver intelligence insights: end-of-month spend forecast, fuel efficiency anomalies, next refuel predictions, best-value stations, and canonical fuel brands.',
    inputSchema: {
      vehicleId: z.string().optional().describe('Limit insights to a specific vehicle'),
    },
  }, async ({ vehicleId }) => {
    if (!identity || !hasScope(identity, 'read:logs')) return UNAUTHORIZED_READ_LOGS;
    const normalizedVehicleId = vehicleId?.trim() || undefined;
    const { logs, vehicles, stations, homeCurrency, monthlyBudget } = await fetchDriverInsightsData(
      userId,
      normalizedVehicleId,
    );
    const insights = computeDriverInsights({
      logs,
      vehicles,
      stations,
      homeCurrency,
      monthlyBudget,
    });

    return {
      content: [{
        type: 'text' as const,
        text: JSON.stringify({
          homeCurrency,
          vehicleId: normalizedVehicleId ?? null,
          ...insights,
        }, null, 2),
      }],
    };
  });

  server.registerTool('get_tax_expense_summary', {
    description: 'Compute an accountant-ready UTC tax-year expense summary across fuel and maintenance logs, grouped by trip purpose, vehicle, and month.',
    inputSchema: {
      year: z.number().int().min(1970).max(2100).optional().describe('UTC calendar year (1970-2100, defaults to current UTC year)'),
      vehicleId: z.string().min(1).max(128).optional().describe('Limit summary to a specific vehicle ID'),
      purpose: z.enum(['all', ...TRIP_PURPOSES, 'untagged'] as const).optional().describe('Filter by trip purpose (all, personal, business, commute, or untagged)'),
    },
  }, async ({ year, vehicleId, purpose }) => {
    if (!identity || !hasScope(identity, 'read:logs') || !hasScope(identity, 'read:vehicles')) {
      return UNAUTHORIZED_EXPENSES;
    }

    const targetYear = year ?? new Date().getUTCFullYear();
    if (!Number.isInteger(targetYear) || targetYear < 1970 || targetYear > 2100) {
      return {
        content: [{ type: 'text' as const, text: 'Error: year must be an integer between 1970 and 2100.' }],
        isError: true,
      };
    }

    if (vehicleId !== undefined && (!isValidDocId(vehicleId) || vehicleId.length > 128)) {
      return {
        content: [{ type: 'text' as const, text: 'Error: invalid vehicleId.' }],
        isError: true,
      };
    }

    if (
      purpose !== undefined &&
      purpose !== 'all' &&
      purpose !== 'untagged' &&
      !VALID_TRIP_PURPOSES.has(purpose)
    ) {
      return {
        content: [{ type: 'text' as const, text: 'Error: invalid purpose filter.' }],
        isError: true,
      };
    }

    const db = getAdminDb();
    const { summary } = await fetchTaxYearExpenseSummary(db, userId, {
      year: targetYear,
      vehicleId,
      purpose,
    });

    return {
      content: [{ type: 'text' as const, text: JSON.stringify(summary, null, 2) }],
    };
  });
}
