import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '../firebase-admin.js';
import {
  aggregateIntervalEfficiency,
  computeDriverInsights,
  pricePerLitre,
  type InsightLog,
  type InsightStation,
  type InsightVehicle,
} from '../../../packages/core/src/index.js';
import type { ServerLog } from '../types.js';

function extractTimestampMs(ts: ServerLog['timestamp'] | number | undefined): number {
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
  if (ts && typeof ts === 'object') {
    if (typeof ts.toMillis === 'function') return ts.toMillis();
    if (typeof ts.toDate === 'function') return ts.toDate().getTime();
  }
  return 0;
}

function toInsightInputs(logs: ServerLog[]): InsightLog[] {
  return logs.map((l) => ({
    id: l.id,
    at: extractTimestampMs(l.timestamp),
    cost: l.cost ?? 0,
    fuelAmountLiters: l.fuelAmountLiters ?? 0,
    distanceKm: l.distanceKm ?? 0,
    vehicleId: l.vehicleId,
    brand: l.brand,
    stationId: l.stationId,
    homeCurrency: l.homeCurrency,
    fillType: l.fillType,
    missedPrevious: l.missedPrevious,
  }));
}

function readProfilePrefs(profileDoc: { exists: boolean; data(): Record<string, unknown> | undefined }): {
  homeCurrency: string;
  monthlyBudget: number | null;
} {
  const data = profileDoc.exists ? profileDoc.data() : undefined;
  const rawCurrency = data?.homeCurrency;
  const homeCurrency = (typeof rawCurrency === 'string' ? rawCurrency.trim() : '') || 'EUR';
  const rawBudget = data?.monthlyBudget;
  const monthlyBudget = typeof rawBudget === 'number' && Number.isFinite(rawBudget) && rawBudget > 0
    ? rawBudget
    : null;
  return { homeCurrency, monthlyBudget };
}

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

  const logs = toInsightInputs(rawLogs);
  const vehicles: InsightVehicle[] = vehiclesSnap.docs.map((d) => {
    const data = d.data();
    return {
      id: d.id,
      name: typeof data?.name === 'string' ? data.name : d.id,
      ...(typeof data?.isArchived === 'boolean' ? { isArchived: data.isArchived } : {}),
    };
  });
  const { homeCurrency, monthlyBudget } = readProfilePrefs(profileDoc);

  const stationIds = [...new Set(
    logs
      .map((l) => (typeof l.stationId === 'string' ? l.stationId.trim() : ''))
      .filter(Boolean),
  )];
  const stations: InsightStation[] = [];
  if (stationIds.length > 0) {
    const stationsCol = db.collection('stations');
    if (typeof stationsCol?.doc === 'function') {
      for (let i = 0; i < stationIds.length; i += 100) {
        const chunkIds = stationIds.slice(i, i + 100);
        const refs = chunkIds.map((sid) => stationsCol.doc(sid));
        const snapDocs = typeof db.getAll === 'function'
          ? await db.getAll(...refs)
          : await Promise.all(refs.map((ref) => ref.get()));
        snapDocs.forEach((doc, idx) => {
          if (!doc?.exists) return;
          const data = doc.data();
          const name = typeof data?.name === 'string' ? data.name.trim() : '';
          const brand = typeof data?.brand === 'string' ? data.brand.trim() : '';
          if (!name && !brand) return;
          stations.push({
            id: doc.id || chunkIds[idx],
            name,
            ...(brand ? { brand } : {}),
          });
        });
      }
    }
  }

  return { logs, vehicles, stations, homeCurrency, monthlyBudget };
}

export function registerAnalyticsTools(server: McpServer, userId: string) {
  server.registerTool('get_analytics', {
    description: 'Compute fuel efficiency and cost statistics for a time period or vehicle.',
    inputSchema: {
      vehicleId: z.string().optional().describe('Limit to a specific vehicle'),
      startDate: z.string().optional().describe('Start date (ISO 8601, e.g. 2025-01-01)'),
      endDate: z.string().optional().describe('End date (ISO 8601, e.g. 2025-12-31)'),
    },
  }, async ({ vehicleId, startDate, endDate }) => {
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
    const eff = aggregateIntervalEfficiency(toInsightInputs(logs));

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
      const eff = aggregateIntervalEfficiency(toInsightInputs(logs));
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
}
