import { describe, it, expect } from 'vitest';
import {
  normalizeBrandName,
  buildCanonicalBrandList,
  computeSpendForecast,
  detectEfficiencyAnomalies,
  predictNextRefuels,
  findBestValueStations,
  computeDriverInsights,
  type InsightLog,
  type InsightVehicle,
  type InsightStation,
} from '../index.js';

const DAY_MS = 86_400_000;
const utc = (iso: string) => Date.parse(iso);

describe('normalizeBrandName', () => {
  it('trims, lowercases, replaces punctuation/hyphens/underscores and collapses whitespace', () => {
    expect(normalizeBrandName('  Circle-K  ')).toBe('circle k');
    expect(normalizeBrandName('__CIRCLE_K__')).toBe('circle k');
    expect(normalizeBrandName('Shell / V-Power!')).toBe('shell v power');
    expect(normalizeBrandName('Maxol   Express--West')).toBe('maxol express west');
    expect(normalizeBrandName('TotalÉnergies')).toBe('totalenergies');
    expect(normalizeBrandName('7-Eleven')).toBe('7 eleven');
  });

  it('preserves non-ASCII Japanese, Korean, and European letters while normalizing punctuation', () => {
    expect(normalizeBrandName('出光')).toBe('出光');
    expect(normalizeBrandName('ガソリン-スタンド')).toBe('ガソリン スタンド');
    expect(normalizeBrandName('현대오일뱅크')).toBe('현대오일뱅크');
    expect(normalizeBrandName('현대-오일뱅크 / 강남')).toBe('현대 오일뱅크 강남');
    expect(normalizeBrandName('Straße')).toBe('straße');
    expect(normalizeBrandName('Øl')).toBe('øl');
    expect(normalizeBrandName('Café-Élan!')).toBe('cafe elan');
  });

  it('returns empty string for blank or punctuation-only input', () => {
    expect(normalizeBrandName('')).toBe('');
    expect(normalizeBrandName('   ')).toBe('');
    expect(normalizeBrandName('--- / ___!')).toBe('');
  });
});

describe('buildCanonicalBrandList', () => {
  it('groups fuzzy brand variants, picks most frequent spelling, tie-breaks lexicographically, and excludes Unknown', () => {
    const brands = buildCanonicalBrandList([
      { brand: 'Circle K' },
      { brand: 'Circle-K' },
      { brand: '  Circle K ' },
      { brand: 'circle_k' },
      { brand: 'Shell' },
      { brand: 'shell' },
      { brand: 'Applegreen' },
      { brand: 'Apple-Green' },
      { brand: 'Unknown' },
      { brand: ' unknown ' },
      { brand: '' },
      { brand: '---' },
      {},
    ]);

    expect(brands).toEqual([
      {
        key: 'circle k',
        label: 'Circle K',
        count: 4,
        variants: ['Circle K', 'circle_k', 'Circle-K'],
      },
      {
        key: 'apple green',
        label: 'Apple-Green',
        count: 1,
        variants: ['Apple-Green'],
      },
      {
        key: 'applegreen',
        label: 'Applegreen',
        count: 1,
        variants: ['Applegreen'],
      },
      {
        key: 'shell',
        label: 'Shell',
        count: 2,
        variants: ['Shell', 'shell'],
      },
    ].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)));
  });

  it('tie-breaks variant labels lexicographically when counts are equal', () => {
    const brands = buildCanonicalBrandList([
      { brand: 'Circle-K' },
      { brand: 'Circle K' },
    ]);
    expect(brands).toHaveLength(1);
    expect(brands[0].label).toBe('Circle K');
    expect(brands[0].count).toBe(2);
  });

  it('canonicalizes non-ASCII Japanese, Korean, and European brand variants', () => {
    const brands = buildCanonicalBrandList([
      { brand: '出光' },
      { brand: '  出光 ' },
      { brand: '현대오일뱅크' },
      { brand: '현대-오일뱅크' },
      { brand: 'Straße' },
      { brand: 'Øl' },
    ]);
    expect(brands.map((b) => [b.key, b.label, b.count])).toEqual([
      ['出光', '出光', 2],
      ['øl', 'Øl', 1],
      ['straße', 'Straße', 1],
      ['현대 오일뱅크', '현대-오일뱅크', 1],
      ['현대오일뱅크', '현대오일뱅크', 1],
    ]);
  });
});

describe('computeSpendForecast', () => {
  it('handles empty logs with and without budget', () => {
    const now = utc('2026-05-15T12:00:00Z');
    expect(computeSpendForecast([], null, now)).toEqual({
      mtdSpend: 0,
      projectedTotal: 0,
      dayOfMonth: 15,
      daysInMonth: 31,
      dailyBurnRate: 0,
      trailingDailyAvg: 0,
      budget: null,
      projectedBudgetRatio: null,
      status: 'no_budget',
    });

    expect(computeSpendForecast([], 0, now).status).toBe('no_budget');
    expect(computeSpendForecast([], -100, now).status).toBe('no_budget');
    expect(computeSpendForecast([], Number.NaN, now).status).toBe('no_budget');
    expect(computeSpendForecast([], 200, now)).toMatchObject({
      budget: 200,
      projectedTotal: 0,
      projectedBudgetRatio: 0,
      status: 'on_track',
    });
  });

  it('uses UTC month boundaries, handles leap years, and ignores future or invalid logs', () => {
    const leapNow = utc('2024-02-15T10:00:00Z');
    const logs = [
      { at: utc('2024-01-31T23:59:59Z'), cost: 50 }, // prior month UTC
      { at: utc('2024-02-01T00:00:00Z'), cost: 60 }, // start of Feb UTC
      { at: utc('2024-02-10T12:00:00Z'), cost: 90 },
      { at: utc('2024-02-20T12:00:00Z'), cost: 500 }, // future -> excluded
      { at: utc('2024-02-05T12:00:00Z'), cost: -20 }, // negative -> excluded
      { at: utc('2024-02-06T12:00:00Z'), cost: Number.NaN }, // NaN -> excluded
    ];

    const res = computeSpendForecast(logs, 300, leapNow);
    expect(res.dayOfMonth).toBe(15);
    expect(res.daysInMonth).toBe(29);
    expect(res.mtdSpend).toBe(150);
    // Earliest in 90d window is 2024-01-31T23:59:59Z (~14.42d ago -> ceil = 15d)
    // trailingSpend = 50 + 60 + 90 = 200 -> 200 / 15 = 13.33
    expect(res.trailingDailyAvg).toBe(13.33);
    // dayOfMonth >= 10 -> weight = 1 -> dailyBurnRate = 150 / 15 = 10
    expect(res.dailyBurnRate).toBe(10);
    // 150 + 10 * (29 - 15) = 290
    expect(res.projectedTotal).toBe(290);
    expect(res.projectedBudgetRatio).toBe(0.967);
    expect(res.status).toBe('caution');
  });

  it('blends trailing average heavily on early days of the month to smooth spikes', () => {
    const now = utc('2026-06-02T12:00:00Z'); // Day 2 -> weight = 0.2
    const logs = [
      // 90 days ago exactly -> spanDays = 90
      { at: now - 90 * DAY_MS, cost: 180 },
      { at: now - 60 * DAY_MS, cost: 180 },
      { at: now - 30 * DAY_MS, cost: 90 },
      { at: utc('2026-06-01T08:00:00Z'), cost: 90 }, // MTD = 90 (currentPace = 45/day)
    ];
    // Total in 90d = 540 -> trailingDailyAvg = 540 / 90 = 6.00
    // dailyBurnRate = 0.2 * 45 + 0.8 * 6 = 9 + 4.8 = 13.80
    // remainingDays = 30 - 2 = 28 -> projected = 90 + 13.8 * 28 = 476.40
    const res = computeSpendForecast(logs, 400, now);
    expect(res.trailingDailyAvg).toBe(6);
    expect(res.dailyBurnRate).toBe(13.8);
    expect(res.projectedTotal).toBe(476.4);
    expect(res.status).toBe('over_pace');
  });

  it('does not dilute trailing average for a 14-day user and never projects below mtdSpend', () => {
    const now = utc('2026-05-31T20:00:00Z');
    const logs = [
      { at: now - 14 * DAY_MS, cost: 70 },
      { at: now - 7 * DAY_MS, cost: 70 },
    ];
    const res = computeSpendForecast(logs, 300, now);
    expect(res.trailingDailyAvg).toBe(10); // 140 / 14
    expect(res.mtdSpend).toBe(140);
    expect(res.projectedTotal).toBe(140); // last day of month -> remainingDays = 0
    expect(res.status).toBe('on_track');
  });
});

describe('detectEfficiencyAnomalies', () => {
  const vehicles: InsightVehicle[] = [
    { id: 'v1', name: 'VW Golf' },
    { id: 'v2', name: 'Noisy Van' },
    { id: 'v3', name: 'Old Civic', isArchived: true },
  ];

  const makeLog = (
    id: string,
    day: number,
    distanceKm: number,
    fuelAmountLiters: number,
    overrides: Partial<InsightLog> = {},
  ): InsightLog => ({
    id,
    at: utc('2026-01-01T10:00:00Z') + day * DAY_MS,
    cost: fuelAmountLiters * 1.75,
    fuelAmountLiters,
    distanceKm,
    vehicleId: 'v1',
    fillType: 'full',
    ...overrides,
  });

  it('detects sustained drop on clean full-to-full intervals with >= 6 samples', () => {
    const logs: InsightLog[] = [
      makeLog('l1', 1, 600, 40), // 15.0 km/L
      makeLog('l2', 8, 608, 40), // 15.2 km/L
      makeLog('l3', 15, 592, 40), // 14.8 km/L
      makeLog('l4', 22, 604, 40), // 15.1 km/L
      makeLog('l5', 29, 440, 40), // 11.0 km/L
      makeLog('l6', 36, 440, 40), // 11.0 km/L
    ];

    const anomalies = detectEfficiencyAnomalies(logs, vehicles);
    expect(anomalies).toEqual([
      {
        vehicleId: 'v1',
        vehicleName: 'VW Golf',
        baselineKmPerLitre: 15.05,
        recentKmPerLitre: 11,
        dropPercent: 26.9,
        sampleCount: 6,
        latestLogId: 'l6',
        latestTimestampMs: logs[5].at,
      },
    ]);
  });

  it('works with 4 clean intervals (3 baseline + 1 recent) and respects partial/missed chains', () => {
    const logs: InsightLog[] = [
      makeLog('l1', 1, 600, 40), // 15.0
      makeLog('p1', 5, 300, 20, { fillType: 'partial' }),
      makeLog('l2', 10, 300, 20, { fillType: 'full' }), // combined 600/40 = 15.0
      makeLog('m1', 15, 100, 30, { fillType: 'full', missedPrevious: true }), // reset -> excluded
      makeLog('l3', 22, 600, 40), // 15.0
      makeLog('l4', 30, 400, 40), // 10.0 (-33.3%)
    ];

    const anomalies = detectEfficiencyAnomalies(logs, vehicles);
    expect(anomalies).toHaveLength(1);
    expect(anomalies[0]).toMatchObject({
      vehicleId: 'v1',
      baselineKmPerLitre: 15,
      recentKmPerLitre: 10,
      dropPercent: 33.3,
      sampleCount: 4,
      latestLogId: 'l4',
    });
  });

  it('suppresses false alarms when baseline variance (MAD) is high', () => {
    // Baseline: [10, 15, 20, 15] -> median = 15, MAD = 2.5 -> threshold = 15 - 1.5*2.5 = 11.25
    // Recent: 12.2 (-18.7% >= 15%, but NOT < 11.25) -> should NOT trigger
    const logs: InsightLog[] = [
      makeLog('n1', 1, 400, 40, { vehicleId: 'v2' }), // 10
      makeLog('n2', 8, 600, 40, { vehicleId: 'v2' }), // 15
      makeLog('n3', 15, 800, 40, { vehicleId: 'v2' }), // 20
      makeLog('n4', 22, 600, 40, { vehicleId: 'v2' }), // 15
      makeLog('n5', 29, 488, 40, { vehicleId: 'v2' }), // 12.2
      makeLog('n6', 36, 488, 40, { vehicleId: 'v2' }), // 12.2
    ];

    expect(detectEfficiencyAnomalies(logs, vehicles)).toEqual([]);
  });

  it('skips archived vehicles, unassigned logs, and vehicles below minCleanIntervals; sorts by dropPercent desc', () => {
    const logs: InsightLog[] = [
      // Archived vehicle v3 with huge drop -> skipped
      makeLog('a1', 1, 600, 40, { vehicleId: 'v3' }),
      makeLog('a2', 8, 600, 40, { vehicleId: 'v3' }),
      makeLog('a3', 15, 600, 40, { vehicleId: 'v3' }),
      makeLog('a4', 22, 300, 40, { vehicleId: 'v3' }),
      // Unassigned -> skipped
      makeLog('u1', 1, 600, 40, { vehicleId: undefined }),
      makeLog('u2', 8, 600, 40, { vehicleId: undefined }),
      makeLog('u3', 15, 600, 40, { vehicleId: undefined }),
      makeLog('u4', 22, 300, 40, { vehicleId: undefined }),
      // Too few intervals for v1 -> skipped at default minCleanIntervals=4
      makeLog('f1', 1, 600, 40, { vehicleId: 'v1' }),
      makeLog('f2', 8, 600, 40, { vehicleId: 'v1' }),
      makeLog('f3', 15, 400, 40, { vehicleId: 'v1' }),
      // Unknown-id vehicle fallback name with 4 intervals -> detected
      makeLog('x1', 1, 600, 40, { vehicleId: 'legacy-car' }),
      makeLog('x2', 8, 600, 40, { vehicleId: 'legacy-car' }),
      makeLog('x3', 15, 600, 40, { vehicleId: 'legacy-car' }),
      makeLog('x4', 22, 420, 40, { vehicleId: 'legacy-car' }), // -30%
    ];

    const defaultResult = detectEfficiencyAnomalies(logs, vehicles);
    expect(defaultResult.map((a) => a.vehicleId)).toEqual(['legacy-car']);
    expect(defaultResult[0].vehicleName).toBe('legacy-car');

    const relaxedResult = detectEfficiencyAnomalies(logs, vehicles, { minCleanIntervals: 3 });
    expect(relaxedResult.map((a) => [a.vehicleId, a.dropPercent])).toEqual([
      ['v1', 33.3],
      ['legacy-car', 30],
    ]);
  });

  it('falls back to defaults on NaN options and matches trimmed vehicleId across partial chains', () => {
    const logs: InsightLog[] = [
      makeLog('t1', 1, 600, 40, { vehicleId: ' v1 ' }), // 15.0
      makeLog('t2', 6, 300, 20, { vehicleId: 'v1', fillType: 'partial' }),
      makeLog('t3', 11, 300, 20, { vehicleId: ' v1 ', fillType: 'full' }), // combined 15.0
      makeLog('t4', 18, 600, 40, { vehicleId: 'v1' }), // 15.0
      makeLog('t5', 25, 400, 40, { vehicleId: ' v1 ' }), // 10.0 (-33.3%)
    ];

    const anomalies = detectEfficiencyAnomalies(logs, vehicles, {
      minCleanIntervals: Number.NaN,
      minDropRatio: Number.NaN,
    });
    expect(anomalies).toHaveLength(1);
    expect(anomalies[0]).toMatchObject({
      vehicleId: 'v1',
      vehicleName: 'VW Golf',
      sampleCount: 4,
      dropPercent: 33.3,
    });
  });
});

describe('predictNextRefuels', () => {
  const vehicles: InsightVehicle[] = [
    { id: 'v1', name: 'Daily Car' },
    { id: 'v2', name: 'Weekend Car' },
    { id: 'v3', name: 'Archived Car', isArchived: true },
  ];

  const base = utc('2026-05-01T12:00:00Z');

  it('filters < 0.5 day top-offs, predicts next refuel, computes median cost/price, and sorts soonest first', () => {
    const logs: InsightLog[] = [
      // v1: fills on day 0, 7, 7.1 (top-off), 14, 21 -> valid gaps [7, 6.9, 7] -> median 7 days
      { id: 'v1-4', at: base + 21 * DAY_MS, cost: 70, fuelAmountLiters: 40, distanceKm: 500, vehicleId: 'v1' },
      { id: 'v1-1', at: base, cost: 60, fuelAmountLiters: 35, distanceKm: 450, vehicleId: 'v1' },
      { id: 'v1-3', at: base + 7.1 * DAY_MS, cost: 18, fuelAmountLiters: 10, distanceKm: 80, vehicleId: 'v1' },
      { id: 'v1-2', at: base + 7 * DAY_MS, cost: 64, fuelAmountLiters: 38, distanceKm: 480, vehicleId: 'v1' },
      { id: 'v1-5', at: base + 14 * DAY_MS, cost: 68, fuelAmountLiters: 40, distanceKm: 490, vehicleId: 'v1' },

      // v2: fills on day 0, 10, 20 -> median 10 days, lastFill day 20 -> predicted day 30 (overdue at day 31)
      { id: 'v2-1', at: base, cost: 80, fuelAmountLiters: 40, distanceKm: 550, vehicleId: 'v2' },
      { id: 'v2-2', at: base + 10 * DAY_MS, cost: 84, fuelAmountLiters: 42, distanceKm: 560, vehicleId: 'v2' },
      { id: 'v2-3', at: base + 20 * DAY_MS, cost: 88, fuelAmountLiters: 44, distanceKm: 570, vehicleId: 'v2' },

      // v3 archived -> excluded
      { id: 'v3-1', at: base, cost: 50, fuelAmountLiters: 30, distanceKm: 400, vehicleId: 'v3' },
      { id: 'v3-2', at: base + 5 * DAY_MS, cost: 50, fuelAmountLiters: 30, distanceKm: 400, vehicleId: 'v3' },
      { id: 'v3-3', at: base + 10 * DAY_MS, cost: 50, fuelAmountLiters: 30, distanceKm: 400, vehicleId: 'v3' },
    ];

    const now = base + 31 * DAY_MS;
    const preds = predictNextRefuels(logs, vehicles, now);

    // v1 predicted day 28 (-3d), v2 predicted day 30 (-1d)
    expect(preds).toHaveLength(2);
    expect(preds[0]).toEqual({
      vehicleId: 'v1',
      vehicleName: 'Daily Car',
      predictedAtMs: base + 28 * DAY_MS,
      daysUntil: -3,
      isOverdue: true,
      medianIntervalDays: 7,
      estimatedCost: 64,
      avgPricePerLitre: 1.714,
      lastFillMs: base + 21 * DAY_MS,
    });
    expect(preds[1]).toEqual({
      vehicleId: 'v2',
      vehicleName: 'Weekend Car',
      predictedAtMs: base + 30 * DAY_MS,
      daysUntil: -1,
      isOverdue: true,
      medianIntervalDays: 10,
      estimatedCost: 84,
      avgPricePerLitre: 2,
      lastFillMs: base + 20 * DAY_MS,
    });
  });

  it('requires >= 3 fills and >= 2 valid gaps >= 0.5 days, and avoids -0 daysUntil', () => {
    const logs: InsightLog[] = [
      // v1: 3 fills but two on same day -> only 1 gap >= 0.5 -> excluded
      { id: 'a', at: base, cost: 50, fuelAmountLiters: 30, distanceKm: 300, vehicleId: 'v1' },
      { id: 'b', at: base + 0.1 * DAY_MS, cost: 20, fuelAmountLiters: 12, distanceKm: 50, vehicleId: 'v1' },
      { id: 'c', at: base + 5 * DAY_MS, cost: 50, fuelAmountLiters: 30, distanceKm: 350, vehicleId: 'v1' },
      // v2: zero cost fills -> still predicts date, null cost/price
      { id: 'd', at: base, cost: 0, fuelAmountLiters: 30, distanceKm: 300, vehicleId: 'v2' },
      { id: 'e', at: base + 5 * DAY_MS, cost: 0, fuelAmountLiters: 30, distanceKm: 300, vehicleId: 'v2' },
      { id: 'f', at: base + 10 * DAY_MS, cost: 0, fuelAmountLiters: 30, distanceKm: 300, vehicleId: 'v2' },
    ];

    // 1 hour past predicted (base + 15d) -> daysUntil rounds to 0, never -0
    const preds = predictNextRefuels(logs, vehicles, base + 15 * DAY_MS + 3_600_000);
    expect(preds).toHaveLength(1);
    expect(preds[0].vehicleId).toBe('v2');
    expect(preds[0].isOverdue).toBe(true);
    expect(Object.is(preds[0].daysUntil, 0)).toBe(true);
    expect(preds[0].estimatedCost).toBeNull();
    expect(preds[0].avgPricePerLitre).toBeNull();
  });

  it('ignores future-dated logs in predictNextRefuels', () => {
    const logs: InsightLog[] = [
      { id: '1', at: base, cost: 60, fuelAmountLiters: 40, distanceKm: 500, vehicleId: 'v1' },
      { id: '2', at: base + 10 * DAY_MS, cost: 60, fuelAmountLiters: 40, distanceKm: 500, vehicleId: 'v1' },
      { id: '3', at: base + 20 * DAY_MS, cost: 60, fuelAmountLiters: 40, distanceKm: 500, vehicleId: 'v1' },
      // Future-dated log beyond `now` must not affect lastFillMs, medianIntervalDays, or cost
      { id: '4', at: base + 60 * DAY_MS, cost: 200, fuelAmountLiters: 80, distanceKm: 900, vehicleId: 'v1' },
    ];

    const preds = predictNextRefuels(logs, vehicles, base + 25 * DAY_MS);
    expect(preds).toHaveLength(1);
    expect(preds[0]).toMatchObject({
      vehicleId: 'v1',
      lastFillMs: base + 20 * DAY_MS,
      predictedAtMs: base + 30 * DAY_MS,
      daysUntil: 5,
      medianIntervalDays: 10,
      estimatedCost: 60,
      avgPricePerLitre: 1.5,
    });
  });
});

describe('findBestValueStations', () => {
  const now = utc('2026-06-01T12:00:00Z');
  const stations: InsightStation[] = [
    { id: 'st-1', name: 'Circle K M50', brand: 'Circle K' },
    { id: 'st-2', name: 'Expensive Service', brand: 'Shell' },
  ];

  it('groups by stationId and fuzzy canonical brand, filters by homeCurrency & window, and calculates savings', () => {
    const logs: InsightLog[] = [
      // st-1: 2 visits at 1.60/L (80L -> 128 EUR)
      { id: '1', at: now - 40 * DAY_MS, cost: 64, fuelAmountLiters: 40, distanceKm: 500, stationId: 'st-1', brand: 'Circle K', homeCurrency: 'EUR' },
      { id: '2', at: now - 20 * DAY_MS, cost: 64, fuelAmountLiters: 40, distanceKm: 500, stationId: 'st-1', brand: 'Circle-K', homeCurrency: 'EUR' },
      // Brand fallback: Applegreen (2 variants) at 1.70/L (80L -> 136 EUR)
      { id: '3', at: now - 35 * DAY_MS, cost: 68, fuelAmountLiters: 40, distanceKm: 500, brand: 'Applegreen', homeCurrency: 'EUR' },
      { id: '4', at: now - 15 * DAY_MS, cost: 68, fuelAmountLiters: 40, distanceKm: 500, brand: 'applegreen', homeCurrency: 'EUR' },
      // st-2 expensive: 2 visits at 2.00/L (80L -> 160 EUR) -> no savings, excluded from output
      { id: '5', at: now - 30 * DAY_MS, cost: 80, fuelAmountLiters: 40, distanceKm: 500, stationId: 'st-2', brand: 'Shell', homeCurrency: 'EUR' },
      { id: '6', at: now - 10 * DAY_MS, cost: 80, fuelAmountLiters: 40, distanceKm: 500, stationId: 'st-2', brand: 'Shell', homeCurrency: 'EUR' },
      // Unknown brand without stationId -> contributes to baseline (2.00/L, 60L -> 120 EUR), never listed
      { id: '7', at: now - 5 * DAY_MS, cost: 60, fuelAmountLiters: 30, distanceKm: 350, brand: 'Unknown', homeCurrency: 'EUR' },
      { id: '8', at: now - 2 * DAY_MS, cost: 60, fuelAmountLiters: 30, distanceKm: 350, brand: 'Unknown', homeCurrency: 'EUR' },
      // Different currency -> completely ignored
      { id: '9', at: now - 5 * DAY_MS, cost: 30, fuelAmountLiters: 40, distanceKm: 500, brand: 'CheapUSD', homeCurrency: 'USD' },
      { id: '10', at: now - 2 * DAY_MS, cost: 30, fuelAmountLiters: 40, distanceKm: 500, brand: 'CheapUSD', homeCurrency: 'USD' },
      // Outside 90-day window -> ignored
      { id: '11', at: now - 100 * DAY_MS, cost: 40, fuelAmountLiters: 40, distanceKm: 500, stationId: 'st-1', homeCurrency: 'EUR' },
    ];

    // Total EUR in window: cost = 128+136+160+120 = 544, litres = 300 -> overallAvg = 544/300 = 1.813333...
    // earliestAt = 40d -> spanDays = 40 -> monthlyLitres = (300 / 40) * 30 = 225 L/mo
    const results = findBestValueStations(logs, stations, 'EUR', { nowMs: now });

    expect(results).toHaveLength(2);
    expect(results[0]).toEqual({
      key: 'station:st-1',
      label: 'Circle K M50',
      stationId: 'st-1',
      brand: 'Circle K',
      avgPricePerLitre: 1.6,
      overallAvgPricePerLitre: 1.813,
      visitCount: 2,
      savingsPerLitre: 0.213,
      estimatedMonthlySavings: 48,
    });
    expect(results[1]).toEqual({
      key: 'brand:applegreen',
      label: 'Applegreen',
      brand: 'Applegreen',
      avgPricePerLitre: 1.7,
      overallAvgPricePerLitre: 1.813,
      visitCount: 2,
      savingsPerLitre: 0.113,
      estimatedMonthlySavings: 25.5,
    });
  });

  it('respects minVisits, maxResults, and returns empty array when all prices are equal', () => {
    const logs: InsightLog[] = [
      { id: '1', at: now - 5 * DAY_MS, cost: 70, fuelAmountLiters: 40, distanceKm: 500, brand: 'Esso' },
      { id: '2', at: now - 2 * DAY_MS, cost: 70, fuelAmountLiters: 40, distanceKm: 500, brand: 'Shell' },
    ];
    expect(findBestValueStations(logs, [], 'EUR', { nowMs: now })).toEqual([]);
    expect(findBestValueStations(logs, [], 'EUR', { nowMs: now, maxResults: 0 })).toEqual([]);
  });

  it('falls back from blank station.name to station.brand, then canonical log brand, then stationId', () => {
    const fallbackStations: InsightStation[] = [
      { id: 'st-blank-name', name: '   ', brand: 'Circle K' },
      { id: 'st-blank-both', name: '  ', brand: '  ' },
    ];
    const logs: InsightLog[] = [
      // Blank station.name with non-empty station.brand -> uses station.brand even when log brand is Unknown
      { id: '1', at: now - 20 * DAY_MS, cost: 60, fuelAmountLiters: 40, distanceKm: 500, stationId: 'st-blank-name', brand: 'Unknown' },
      { id: '2', at: now - 10 * DAY_MS, cost: 60, fuelAmountLiters: 40, distanceKm: 500, stationId: 'st-blank-name' },
      // Blank station.name & brand -> uses canonical log brand
      { id: '3', at: now - 18 * DAY_MS, cost: 64, fuelAmountLiters: 40, distanceKm: 500, stationId: 'st-blank-both', brand: 'applegreen' },
      { id: '4', at: now - 8 * DAY_MS, cost: 64, fuelAmountLiters: 40, distanceKm: 500, stationId: 'st-blank-both', brand: 'Applegreen' },
      // Missing station doc & no log brand -> falls back to stationId
      { id: '5', at: now - 15 * DAY_MS, cost: 66, fuelAmountLiters: 40, distanceKm: 500, stationId: 'st-raw-id' },
      { id: '6', at: now - 5 * DAY_MS, cost: 66, fuelAmountLiters: 40, distanceKm: 500, stationId: 'st-raw-id' },
      // Expensive baseline logs so all three above have savings
      { id: '7', at: now - 12 * DAY_MS, cost: 88, fuelAmountLiters: 40, distanceKm: 500, brand: 'Shell' },
      { id: '8', at: now - 3 * DAY_MS, cost: 88, fuelAmountLiters: 40, distanceKm: 500, brand: 'Shell' },
    ];

    const res = findBestValueStations(logs, fallbackStations, 'EUR', { nowMs: now });
    expect(res.map((r) => [r.stationId, r.label, r.brand])).toEqual([
      ['st-blank-name', 'Circle K', 'Circle K'],
      ['st-blank-both', 'Applegreen', 'Applegreen'],
      ['st-raw-id', 'st-raw-id', undefined],
    ]);
  });
});

describe('computeDriverInsights', () => {
  it('aggregates all five driver insights in one pure call', () => {
    const now = utc('2026-05-20T12:00:00Z');
    const vehicles: InsightVehicle[] = [{ id: 'v1', name: 'Hyundai Ioniq' }];
    const stations: InsightStation[] = [{ id: 's1', name: 'Applegreen M1', brand: 'Applegreen' }];
    const logs: InsightLog[] = [
      { id: '1', at: now - 28 * DAY_MS, cost: 50, fuelAmountLiters: 30, distanceKm: 540, vehicleId: 'v1', stationId: 's1', brand: 'Applegreen' },
      { id: '2', at: now - 21 * DAY_MS, cost: 51, fuelAmountLiters: 30, distanceKm: 540, vehicleId: 'v1', stationId: 's1', brand: 'Applegreen' },
      { id: '3', at: now - 14 * DAY_MS, cost: 51, fuelAmountLiters: 30, distanceKm: 540, vehicleId: 'v1', brand: 'Applegreen' },
      { id: '4', at: now - 7 * DAY_MS, cost: 60, fuelAmountLiters: 30, distanceKm: 390, vehicleId: 'v1', brand: 'Maxol' },
      { id: '5', at: now - 1 * DAY_MS, cost: 60, fuelAmountLiters: 30, distanceKm: 390, vehicleId: 'v1', brand: 'Maxol' },
    ];

    const out = computeDriverInsights({
      logs,
      vehicles,
      stations,
      homeCurrency: 'EUR',
      monthlyBudget: 250,
      nowMs: now,
    });

    expect(out.forecast.budget).toBe(250);
    expect(out.forecast.mtdSpend).toBe(171); // logs 3, 4, 5 are in May 2026 (days 6, 13, 19)
    expect(out.anomalies).toHaveLength(1);
    expect(out.anomalies[0].vehicleName).toBe('Hyundai Ioniq');
    expect(out.refuelPredictions).toHaveLength(1);
    expect(out.refuelPredictions[0].medianIntervalDays).toBe(7);
    expect(out.bestValueStations).toHaveLength(1);
    expect(out.bestValueStations[0].label).toBe('Applegreen M1');
    expect(out.canonicalBrands.map((b) => b.label)).toEqual(['Applegreen', 'Maxol']);
  });
});
