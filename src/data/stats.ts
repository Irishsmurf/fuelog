// Dashboard statistics: server-side lifetime aggregates plus the pure
// transforms the dashboard charts use. No React; hooks are in statsHooks.ts.
import { computeLogEfficiencies, type EfficiencyUnit, type IntervalEfficiency } from '@fuelog/core';
import { getLifetimeStats, type LifetimeStats } from '../firebase/aggregationService';
import { getNumericFuelPrice } from '../utils/calculations';
import { formatDate } from '../utils/formatDate';
import type { ChartDataPoint, Log, Vehicle } from '../utils/types';

export { getLifetimeStats, type LifetimeStats };

export interface VehicleComparisonDatum {
  vehicleId: string;
  name: string;
  avgL100km: number;
  avgCostPerLitre: number;
  totalSpend: number;
}

/** First day (local) of the month `monthsBack - 1` months before `now`'s month. */
export function windowStart(monthsBack: number, now: Date = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth() - (monthsBack - 1), 1);
}

/**
 * Per-vehicle comparison rows. Only vehicles with logs count, and fewer than
 * two such vehicles means there is nothing to compare (empty result).
 */
export function buildVehicleComparison(results: { vehicle: Vehicle; stats: LifetimeStats }[]): VehicleComparisonDatum[] {
  const withLogs = results.filter(({ stats }) => stats.logCount > 0);
  if (withLogs.length < 2) return [];
  return withLogs.map(({ vehicle, stats }) => ({
    vehicleId: vehicle.id,
    name: vehicle.name,
    avgL100km: stats.totalDistanceKm > 0 ? (stats.totalLitres / stats.totalDistanceKm) * 100 : 0,
    avgCostPerLitre: stats.totalLitres > 0 ? stats.totalCost / stats.totalLitres : 0,
    totalSpend: stats.totalCost,
  }));
}

/** Lifetime stats for each vehicle, as comparison rows. */
export async function fetchVehicleComparison(userId: string, vehicles: Vehicle[]): Promise<VehicleComparisonDatum[]> {
  if (vehicles.length < 2) return [];
  const results = await Promise.all(
    vehicles.map(vehicle => getLifetimeStats(userId, vehicle.id).then(stats => ({ vehicle, stats }))),
  );
  return buildVehicleComparison(results);
}

/** Extracts the numeric efficiency value matching `unit` from an interval efficiency record. */
export function pickIntervalEfficiency(
  eff: IntervalEfficiency | null | undefined,
  unit: EfficiencyUnit,
): number | null {
  if (!eff) return null;
  switch (unit) {
    case 'L/100km':
      return eff.litresPer100km;
    case 'mpg_uk':
      return eff.mpgUK;
    case 'mpg_us':
      return eff.mpgUS;
    case 'km/L':
      return eff.kmPerLitre;
  }
}

/** One chart point per log, oldest first, using full-to-full interval efficiencies. */
export function buildTrendChartData(logs: Log[], efficiencyUnit: EfficiencyUnit = 'L/100km'): ChartDataPoint[] {
  if (logs.length === 0) return [];
  const sorted = [...logs].sort(
    (a, b) => (a.timestamp?.toMillis?.() ?? 0) - (b.timestamp?.toMillis?.() ?? 0),
  );
  const efficiencyMap = computeLogEfficiencies(
    sorted.map(l => ({
      id: l.id,
      at: l.timestamp?.toMillis?.() ?? 0,
      vehicleId: l.vehicleId,
      distanceKm: l.distanceKm,
      fuelAmountLiters: l.fuelAmountLiters,
      fillType: l.fillType,
      missedPrevious: l.missedPrevious,
    })),
  );

  return sorted.map(log => {
    const eff = efficiencyMap.get(log.id) ?? null;
    return {
      date: log.timestamp?.toDate() ? formatDate(log.timestamp.toDate()) : 'N/A',
      timestampValue: log.timestamp?.toMillis(),
      mpg: eff ? eff.mpgUK : null,
      efficiency: pickIntervalEfficiency(eff, efficiencyUnit),
      cost: log.cost > 0 ? log.cost : null,
      fuelPrice: getNumericFuelPrice(log.cost, log.fuelAmountLiters),
    };
  });
}
