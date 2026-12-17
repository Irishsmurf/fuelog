import { computeLogEfficiencies, type IntervalLogInput } from './efficiency.js';

const MS_PER_DAY = 86_400_000;
const DEFAULT_FORECAST_WINDOW_DAYS = 90;
const DEFAULT_STATION_WINDOW_DAYS = 90;
const MIN_SAVINGS_PER_LITRE_EPSILON = 0.0005;

export interface InsightLog {
  id: string;
  at: number;
  cost: number;
  fuelAmountLiters: number;
  distanceKm: number;
  vehicleId?: string;
  brand?: string;
  stationId?: string;
  homeCurrency?: string;
  fillType?: 'full' | 'partial';
  missedPrevious?: boolean;
}

export interface InsightVehicle {
  id: string;
  name: string;
  isArchived?: boolean;
}

export interface InsightStation {
  id: string;
  name: string;
  brand?: string;
}

export interface SpendForecast {
  mtdSpend: number;
  projectedTotal: number;
  dayOfMonth: number;
  daysInMonth: number;
  dailyBurnRate: number;
  trailingDailyAvg: number;
  budget: number | null;
  projectedBudgetRatio: number | null;
  status: 'on_track' | 'caution' | 'over_pace' | 'no_budget';
}

export interface EfficiencyAnomaly {
  vehicleId: string;
  vehicleName: string;
  baselineKmPerLitre: number;
  recentKmPerLitre: number;
  dropPercent: number;
  sampleCount: number;
  latestLogId: string;
  latestTimestampMs: number;
}

export interface RefuelPrediction {
  vehicleId: string;
  vehicleName: string;
  predictedAtMs: number;
  daysUntil: number;
  isOverdue: boolean;
  medianIntervalDays: number;
  estimatedCost: number | null;
  avgPricePerLitre: number | null;
  lastFillMs: number;
}

export interface StationValueInsight {
  key: string;
  label: string;
  stationId?: string;
  brand?: string;
  avgPricePerLitre: number;
  overallAvgPricePerLitre: number;
  visitCount: number;
  savingsPerLitre: number;
  estimatedMonthlySavings: number;
}

export interface CanonicalBrand {
  key: string;
  label: string;
  count: number;
  variants: string[];
}

export interface DriverInsights {
  forecast: SpendForecast;
  anomalies: EfficiencyAnomaly[];
  refuelPredictions: RefuelPrediction[];
  bestValueStations: StationValueInsight[];
  canonicalBrands: CanonicalBrand[];
}

const roundTo = (value: number, decimals: number): number => {
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return rounded === 0 ? 0 : rounded;
};

const isFinitePositive = (n: number | null | undefined): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n > 0;

const isFiniteNonNegative = (n: number | null | undefined): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n >= 0;

const finiteOr = (value: number | undefined, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

const mean = (values: ReadonlyArray<number>): number => {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
};

const median = (values: ReadonlyArray<number>): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
};

const isRealNormalizedBrand = (normalized: string): boolean =>
  normalized !== '' && normalized !== 'unknown';

const compareLabels = (a: string, b: string): number =>
  a.localeCompare(b, 'en', { caseFirst: 'upper' }) || (a < b ? -1 : a > b ? 1 : 0);

/**
 * Normalizes a fuel brand string for fuzzy grouping:
 * trims, strips diacritics, lowercases, replaces hyphens/underscores/punctuation
 * with spaces, and collapses whitespace to a single space.
 */
export function normalizeBrandName(raw: string): string {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Groups non-empty, non-"Unknown" brand names by `normalizeBrandName`,
 * selecting the most frequent trimmed spelling (tie-breaking lexicographically)
 * as the canonical `label`. Returns entries sorted by `count desc, label asc`.
 */
export function buildCanonicalBrandList(
  logs: ReadonlyArray<{ brand?: string }>,
): CanonicalBrand[] {
  const groups = new Map<string, { count: number; variants: Map<string, number> }>();

  for (const log of logs) {
    if (typeof log.brand !== 'string') continue;
    const trimmed = log.brand.trim();
    if (!trimmed) continue;
    const key = normalizeBrandName(trimmed);
    if (!isRealNormalizedBrand(key)) continue;

    let group = groups.get(key);
    if (!group) {
      group = { count: 0, variants: new Map() };
      groups.set(key, group);
    }
    group.count += 1;
    group.variants.set(trimmed, (group.variants.get(trimmed) ?? 0) + 1);
  }

  const result: CanonicalBrand[] = [];
  for (const [key, group] of groups.entries()) {
    const sortedVariants = [...group.variants.entries()]
      .sort((a, b) => b[1] - a[1] || compareLabels(a[0], b[0]))
      .map(([variant]) => variant);

    result.push({
      key,
      label: sortedVariants[0],
      count: group.count,
      variants: sortedVariants,
    });
  }

  result.sort((a, b) => b.count - a.count || compareLabels(a.label, b.label));
  return result;
}

/**
 * Forecasts end-of-month fuel spend in UTC by blending the current month-to-date
 * burn rate with the trailing 90-day daily average using a progressive 10-day ramp.
 */
export function computeSpendForecast(
  logs: ReadonlyArray<Pick<InsightLog, 'at' | 'cost'>>,
  monthlyBudget?: number | null,
  nowMs: number = Date.now(),
): SpendForecast {
  const safeNow = finiteOr(nowMs, Date.now());
  const nowDate = new Date(safeNow);
  const utcYear = nowDate.getUTCFullYear();
  const utcMonth = nowDate.getUTCMonth();
  const dayOfMonth = nowDate.getUTCDate();
  const daysInMonth = new Date(Date.UTC(utcYear, utcMonth + 1, 0)).getUTCDate();
  const monthStartMs = Date.UTC(utcYear, utcMonth, 1, 0, 0, 0, 0);
  const windowStartMs = safeNow - DEFAULT_FORECAST_WINDOW_DAYS * MS_PER_DAY;

  let mtdSpendRaw = 0;
  let trailingSpendRaw = 0;
  let earliestInWindow: number | null = null;

  for (const log of logs) {
    if (!Number.isFinite(log.at) || !isFiniteNonNegative(log.cost)) continue;
    if (log.at >= monthStartMs && log.at <= safeNow) {
      mtdSpendRaw += log.cost;
    }
    if (log.at >= windowStartMs && log.at <= safeNow) {
      trailingSpendRaw += log.cost;
      if (earliestInWindow === null || log.at < earliestInWindow) {
        earliestInWindow = log.at;
      }
    }
  }

  const trailingSpanDays = earliestInWindow === null
    ? DEFAULT_FORECAST_WINDOW_DAYS
    : Math.max(
        1,
        Math.min(
          DEFAULT_FORECAST_WINDOW_DAYS,
          Math.ceil((safeNow - earliestInWindow) / MS_PER_DAY),
        ),
      );
  const trailingDailyAvgRaw = earliestInWindow === null ? 0 : trailingSpendRaw / trailingSpanDays;

  const currentPace = mtdSpendRaw / Math.max(1, dayOfMonth);
  const weight = Math.min(1, dayOfMonth / 10);
  const dailyBurnRateRaw = trailingDailyAvgRaw > 0
    ? weight * currentPace + (1 - weight) * trailingDailyAvgRaw
    : currentPace;

  const remainingDays = Math.max(0, daysInMonth - dayOfMonth);
  const projectedRaw = mtdSpendRaw === 0 && trailingDailyAvgRaw === 0
    ? 0
    : Math.max(mtdSpendRaw, mtdSpendRaw + dailyBurnRateRaw * remainingDays);

  const mtdSpend = roundTo(mtdSpendRaw, 2);
  const projectedTotal = Math.max(mtdSpend, roundTo(projectedRaw, 2));
  const dailyBurnRate = roundTo(dailyBurnRateRaw, 2);
  const trailingDailyAvg = roundTo(trailingDailyAvgRaw, 2);

  if (!isFinitePositive(monthlyBudget)) {
    return {
      mtdSpend,
      projectedTotal,
      dayOfMonth,
      daysInMonth,
      dailyBurnRate,
      trailingDailyAvg,
      budget: null,
      projectedBudgetRatio: null,
      status: 'no_budget',
    };
  }

  const roundedBudget = roundTo(monthlyBudget, 2);
  const budgetDenominator = roundedBudget > 0 ? roundedBudget : monthlyBudget;
  const projectedBudgetRatio = Math.round((projectedTotal / budgetDenominator) * 1000) / 1000;
  const status: SpendForecast['status'] =
    projectedBudgetRatio >= 1.0
      ? 'over_pace'
      : projectedBudgetRatio >= 0.8
        ? 'caution'
        : 'on_track';

  return {
    mtdSpend,
    projectedTotal,
    dayOfMonth,
    daysInMonth,
    dailyBurnRate,
    trailingDailyAvg,
    budget: roundedBudget,
    projectedBudgetRatio,
    status,
  };
}

/**
 * Detects sustained fuel-efficiency drops per vehicle using clean full-to-full
 * intervals from `computeLogEfficiencies` and Median Absolute Deviation (MAD)
 * noise rejection.
 */
export function detectEfficiencyAnomalies(
  logs: ReadonlyArray<InsightLog>,
  vehicles: ReadonlyArray<InsightVehicle>,
  options?: { minCleanIntervals?: number; minDropRatio?: number },
): EfficiencyAnomaly[] {
  const minCleanIntervals = Math.max(2, finiteOr(options?.minCleanIntervals, 4));
  const minDropRatio = finiteOr(options?.minDropRatio, 0.15);

  const vehicleMap = new Map<string, InsightVehicle>();
  for (const v of vehicles) {
    vehicleMap.set(v.id, v);
  }

  const validLogs: Array<IntervalLogInput & { vehicleId: string }> = [];
  for (const log of logs) {
    if (!Number.isFinite(log.at)) continue;
    const vehicleId = log.vehicleId?.trim();
    if (!vehicleId) continue;
    if (vehicleMap.get(vehicleId)?.isArchived) continue;
    validLogs.push({ ...log, vehicleId });
  }

  const efficiencies = computeLogEfficiencies(validLogs);

  const byVehicle = new Map<string, Array<{ id: string; at: number; kmPerLitre: number }>>();
  for (const log of validLogs) {
    const eff = efficiencies.get(log.id);
    if (!eff || eff.kmPerLitre === null || !Number.isFinite(eff.kmPerLitre) || eff.kmPerLitre <= 0) {
      continue;
    }

    let series = byVehicle.get(log.vehicleId);
    if (!series) {
      series = [];
      byVehicle.set(log.vehicleId, series);
    }
    series.push({ id: log.id, at: log.at, kmPerLitre: eff.kmPerLitre });
  }

  const anomalies: EfficiencyAnomaly[] = [];
  for (const [vehicleId, series] of byVehicle.entries()) {
    if (series.length < minCleanIntervals) continue;

    series.sort((a, b) => a.at - b.at || compareLabels(a.id, b.id));

    const recentCount = Math.min(2, Math.floor(series.length / 3) || 1);
    const baselineValues = series.slice(0, series.length - recentCount).map((s) => s.kmPerLitre);
    const recentValues = series.slice(series.length - recentCount).map((s) => s.kmPerLitre);
    if (baselineValues.length === 0 || recentValues.length === 0) continue;

    const baselineKmPerLitre = median(baselineValues);
    if (baselineKmPerLitre <= 0) continue;

    const mad = median(baselineValues.map((v) => Math.abs(v - baselineKmPerLitre)));
    const recentKmPerLitre = mean(recentValues);
    const dropRatio = (baselineKmPerLitre - recentKmPerLitre) / baselineKmPerLitre;
    const madFloor = Math.max(mad, baselineKmPerLitre * 0.05);

    if (dropRatio >= minDropRatio && recentKmPerLitre < baselineKmPerLitre - 1.5 * madFloor) {
      const latest = series[series.length - 1];
      const vehicleName = vehicleMap.get(vehicleId)?.name.trim() || vehicleId;
      anomalies.push({
        vehicleId,
        vehicleName,
        baselineKmPerLitre: roundTo(baselineKmPerLitre, 2),
        recentKmPerLitre: roundTo(recentKmPerLitre, 2),
        dropPercent: roundTo(dropRatio * 100, 1),
        sampleCount: series.length,
        latestLogId: latest.id,
        latestTimestampMs: latest.at,
      });
    }
  }

  anomalies.sort(
    (a, b) =>
      b.dropPercent - a.dropPercent ||
      compareLabels(a.vehicleName, b.vehicleName) ||
      compareLabels(a.vehicleId, b.vehicleId),
  );
  return anomalies;
}

/**
 * Predicts the next refuel date and expected fill cost for each active vehicle
 * using median fill-up intervals (filtering same-day top-offs under 0.5 days).
 */
export function predictNextRefuels(
  logs: ReadonlyArray<InsightLog>,
  vehicles: ReadonlyArray<InsightVehicle>,
  nowMs: number = Date.now(),
): RefuelPrediction[] {
  const safeNow = finiteOr(nowMs, Date.now());
  const activeVehicles = new Map<string, InsightVehicle>();
  for (const v of vehicles) {
    if (!v.isArchived) activeVehicles.set(v.id, v);
  }

  const byVehicle = new Map<string, InsightLog[]>();
  for (const log of logs) {
    const vehicleId = log.vehicleId?.trim();
    if (!vehicleId || !activeVehicles.has(vehicleId)) continue;
    if (
      !Number.isFinite(log.at) ||
      log.at > safeNow ||
      !Number.isFinite(log.cost) ||
      !isFinitePositive(log.fuelAmountLiters)
    ) {
      continue;
    }

    let list = byVehicle.get(vehicleId);
    if (!list) {
      list = [];
      byVehicle.set(vehicleId, list);
    }
    list.push(log);
  }

  const predictions: RefuelPrediction[] = [];
  for (const [vehicleId, fills] of byVehicle.entries()) {
    if (fills.length < 3) continue;

    fills.sort((a, b) => a.at - b.at || compareLabels(a.id, b.id));

    const validGaps: number[] = [];
    for (let i = 1; i < fills.length; i++) {
      const gapDays = (fills[i].at - fills[i - 1].at) / MS_PER_DAY;
      if (gapDays >= 0.5) {
        validGaps.push(gapDays);
      }
    }
    if (validGaps.length < 2) continue;

    const medianGapDays = median(validGaps);
    const lastFillMs = fills[fills.length - 1].at;
    const predictedAtMs = Math.round(lastFillMs + medianGapDays * MS_PER_DAY);
    const daysUntil = roundTo((predictedAtMs - safeNow) / MS_PER_DAY, 1);
    const isOverdue = predictedAtMs < safeNow;

    const recentPriced = fills
      .filter((f) => isFinitePositive(f.cost))
      .slice(-5);

    let estimatedCost: number | null = null;
    let avgPricePerLitre: number | null = null;

    if (recentPriced.length > 0) {
      estimatedCost = roundTo(median(recentPriced.map((f) => f.cost)), 2);
      avgPricePerLitre = roundTo(
        median(recentPriced.map((f) => f.cost / f.fuelAmountLiters)),
        3,
      );
    }

    const vehicleName = activeVehicles.get(vehicleId)?.name.trim() || vehicleId;
    predictions.push({
      vehicleId,
      vehicleName,
      predictedAtMs,
      daysUntil,
      isOverdue,
      medianIntervalDays: roundTo(medianGapDays, 1),
      estimatedCost,
      avgPricePerLitre,
      lastFillMs,
    });
  }

  predictions.sort(
    (a, b) =>
      a.predictedAtMs - b.predictedAtMs ||
      compareLabels(a.vehicleName, b.vehicleName) ||
      compareLabels(a.vehicleId, b.vehicleId),
  );
  return predictions;
}

/**
 * Ranks cheapest visited stations or canonical fuel brands within a trailing
 * window and matching `homeCurrency`, estimating monthly savings vs overall
 * weighted price per litre.
 */
export function findBestValueStations(
  logs: ReadonlyArray<InsightLog>,
  stations: ReadonlyArray<InsightStation>,
  homeCurrency: string,
  options?: { windowDays?: number; minVisits?: number; maxResults?: number; nowMs?: number },
): StationValueInsight[] {
  const windowDays = Math.max(1, finiteOr(options?.windowDays, DEFAULT_STATION_WINDOW_DAYS));
  const minVisits = Math.max(1, finiteOr(options?.minVisits, 2));
  const maxResults = Math.max(0, finiteOr(options?.maxResults, 5));
  if (maxResults === 0) return [];

  const safeNow = finiteOr(options?.nowMs, Date.now());
  const windowStartMs = safeNow - windowDays * MS_PER_DAY;
  const targetCurrency = homeCurrency.trim().toUpperCase();

  const stationMap = new Map<string, InsightStation>();
  for (const s of stations) {
    stationMap.set(s.id, s);
  }

  const windowLogs: InsightLog[] = [];
  let totalCost = 0;
  let totalLitres = 0;
  let earliestAt = safeNow;

  for (const log of logs) {
    if (!Number.isFinite(log.at) || log.at < windowStartMs || log.at > safeNow) continue;
    if (!isFinitePositive(log.cost) || !isFinitePositive(log.fuelAmountLiters)) continue;
    const logCurrency = (log.homeCurrency ?? homeCurrency).trim().toUpperCase();
    if (logCurrency !== targetCurrency) continue;

    windowLogs.push(log);
    totalCost += log.cost;
    totalLitres += log.fuelAmountLiters;
    if (log.at < earliestAt) earliestAt = log.at;
  }

  if (windowLogs.length === 0 || totalLitres <= 0) return [];

  const overallAvgPricePerLitreRaw = totalCost / totalLitres;
  const minSpan = Math.min(7, windowDays);
  const spanDays = Math.max(
    minSpan,
    Math.min(windowDays, Math.ceil((safeNow - earliestAt) / MS_PER_DAY)),
  );
  const monthlyLitres = (totalLitres / spanDays) * 30;

  const canonicalBrands = buildCanonicalBrandList(windowLogs);
  const canonicalBrandByKey = new Map<string, string>();
  for (const b of canonicalBrands) {
    canonicalBrandByKey.set(b.key, b.label);
  }

  interface StationGroupAcc {
    key: string;
    label: string;
    stationId?: string;
    brand?: string;
    cost: number;
    litres: number;
    visitCount: number;
  }

  const groups = new Map<string, StationGroupAcc>();

  for (const log of windowLogs) {
    const stationId = log.stationId?.trim();
    const normalizedBrand = typeof log.brand === 'string' ? normalizeBrandName(log.brand) : '';
    const canonicalBrand = isRealNormalizedBrand(normalizedBrand)
      ? canonicalBrandByKey.get(normalizedBrand) ?? log.brand!.trim()
      : undefined;

    if (stationId) {
      const station = stationMap.get(stationId);
      const key = `station:${stationId}`;
      let acc = groups.get(key);
      if (!acc) {
        const stationName = station?.name?.trim();
        const stationDocBrand = station?.brand?.trim();
        const stationBrand = stationDocBrand || canonicalBrand;
        acc = {
          key,
          label: stationName || stationDocBrand || canonicalBrand || stationId,
          stationId,
          ...(stationBrand ? { brand: stationBrand } : {}),
          cost: 0,
          litres: 0,
          visitCount: 0,
        };
        groups.set(key, acc);
      } else {
        if (!acc.brand && canonicalBrand) {
          acc.brand = canonicalBrand;
        }
        if (acc.label === stationId && !station?.name?.trim() && !station?.brand?.trim() && canonicalBrand) {
          acc.label = canonicalBrand;
        }
      }
      acc.cost += log.cost;
      acc.litres += log.fuelAmountLiters;
      acc.visitCount += 1;
    } else if (canonicalBrand) {
      const key = `brand:${normalizedBrand}`;
      let acc = groups.get(key);
      if (!acc) {
        acc = {
          key,
          label: canonicalBrand,
          brand: canonicalBrand,
          cost: 0,
          litres: 0,
          visitCount: 0,
        };
        groups.set(key, acc);
      }
      acc.cost += log.cost;
      acc.litres += log.fuelAmountLiters;
      acc.visitCount += 1;
    }
  }

  const overallAvgPricePerLitre = roundTo(overallAvgPricePerLitreRaw, 3);
  const insights: StationValueInsight[] = [];

  for (const group of groups.values()) {
    if (group.visitCount < minVisits || group.litres <= 0) continue;
    const avgPricePerLitreRaw = group.cost / group.litres;
    const savingsPerLitreRaw = overallAvgPricePerLitreRaw - avgPricePerLitreRaw;
    if (savingsPerLitreRaw <= MIN_SAVINGS_PER_LITRE_EPSILON) continue;

    insights.push({
      key: group.key,
      label: group.label,
      ...(group.stationId ? { stationId: group.stationId } : {}),
      ...(group.brand ? { brand: group.brand } : {}),
      avgPricePerLitre: roundTo(avgPricePerLitreRaw, 3),
      overallAvgPricePerLitre,
      visitCount: group.visitCount,
      savingsPerLitre: roundTo(savingsPerLitreRaw, 3),
      estimatedMonthlySavings: roundTo(savingsPerLitreRaw * monthlyLitres, 2),
    });
  }

  insights.sort(
    (a, b) =>
      a.avgPricePerLitre - b.avgPricePerLitre ||
      b.visitCount - a.visitCount ||
      compareLabels(a.label, b.label) ||
      compareLabels(a.key, b.key),
  );

  return insights.slice(0, maxResults);
}

/**
 * Aggregates all five Driver Intelligence metrics for a user's fleet, logs,
 * stations, currency, and optional monthly budget.
 */
export function computeDriverInsights(input: {
  logs: ReadonlyArray<InsightLog>;
  vehicles: ReadonlyArray<InsightVehicle>;
  stations?: ReadonlyArray<InsightStation>;
  homeCurrency?: string;
  monthlyBudget?: number | null;
  nowMs?: number;
}): DriverInsights {
  const stations = input.stations ?? [];
  const homeCurrency = input.homeCurrency ?? 'EUR';
  const monthlyBudget = input.monthlyBudget ?? null;
  const nowMs = input.nowMs ?? Date.now();

  return {
    forecast: computeSpendForecast(input.logs, monthlyBudget, nowMs),
    anomalies: detectEfficiencyAnomalies(input.logs, input.vehicles),
    refuelPredictions: predictNextRefuels(input.logs, input.vehicles, nowMs),
    bestValueStations: findBestValueStations(input.logs, stations, homeCurrency, { nowMs }),
    canonicalBrands: buildCanonicalBrandList(input.logs),
  };
}
