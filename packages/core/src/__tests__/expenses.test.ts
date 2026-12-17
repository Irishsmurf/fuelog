import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import {
  KM_PER_MILE,
  TRIP_PURPOSES,
  computeTaxYearExpenseSummary,
  createFuelLogSchema,
  createMaintenanceLogSchema,
  formatExpenseCsv,
  type ExpenseEntry,
  type ExpenseFuelInput,
  type ExpenseMaintenanceInput,
} from '../index.js';

const ts = z.custom<{ toDate(): Date }>(
  (v) => typeof (v as { toDate?: unknown })?.toDate === 'function',
);
const nowTs = { toDate: () => new Date() };
const fuelLogSchema = createFuelLogSchema(ts);
const maintenanceLogSchema = createMaintenanceLogSchema(ts);

const utc = (
  year: number,
  month: number,
  day: number,
  hour = 12,
  minute = 0,
  second = 0,
  ms = 0,
): number => Date.UTC(year, month - 1, day, hour, minute, second, ms);

describe('schema trip purpose validation', () => {
  const validFuelBase = {
    userId: 'user-1',
    timestamp: nowTs,
    brand: 'Circle K',
    cost: 65,
    distanceKm: 500,
    fuelAmountLiters: 40,
  };

  const validMaintBase = {
    userId: 'user-1',
    vehicleId: 'veh-1',
    timestamp: nowTs,
    category: 'service' as const,
    title: 'Annual Service',
    cost: 220,
  };

  it('accepts all TRIP_PURPOSES and omitted purpose on createFuelLogSchema', () => {
    expect(fuelLogSchema.safeParse(validFuelBase).success).toBe(true);
    expect(fuelLogSchema.safeParse({ ...validFuelBase, purpose: undefined }).success).toBe(true);

    for (const purpose of TRIP_PURPOSES) {
      const parsed = fuelLogSchema.safeParse({ ...validFuelBase, purpose });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.purpose).toBe(purpose);
      }
    }
  });

  it('accepts all TRIP_PURPOSES and omitted purpose on createMaintenanceLogSchema', () => {
    expect(maintenanceLogSchema.safeParse(validMaintBase).success).toBe(true);
    expect(maintenanceLogSchema.safeParse({ ...validMaintBase, purpose: undefined }).success).toBe(true);

    for (const purpose of TRIP_PURPOSES) {
      const parsed = maintenanceLogSchema.safeParse({ ...validMaintBase, purpose });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.purpose).toBe(purpose);
      }
    }
  });

  it('rejects invalid purpose values on both fuel and maintenance schemas', () => {
    for (const invalid of ['vacation', 'WORK', '', 123, null]) {
      expect(fuelLogSchema.safeParse({ ...validFuelBase, purpose: invalid }).success).toBe(false);
      expect(maintenanceLogSchema.safeParse({ ...validMaintBase, purpose: invalid }).success).toBe(
        false,
      );
    }
  });
});

describe('computeTaxYearExpenseSummary', () => {
  it('returns an empty summary cleanly for empty datasets', () => {
    const summary = computeTaxYearExpenseSummary([], []);
    expect(summary).toEqual({
      year: null,
      homeCurrency: 'EUR',
      currencies: [],
      mixedCurrencies: false,
      vehicleId: null,
      purposeFilter: null,
      entryCount: 0,
      fuelCount: 0,
      maintenanceCount: 0,
      totalCost: 0,
      fuelCost: 0,
      maintenanceCost: 0,
      totalDistanceKm: 0,
      totalLiters: 0,
      byPurpose: [],
      byVehicle: [],
      byMonth: [],
      entries: [],
    });

    const filteredEmpty = computeTaxYearExpenseSummary([], [], {
      year: 2026,
      homeCurrency: ' gbp ',
      vehicleId: 'veh-1',
      purpose: 'business',
    });
    expect(filteredEmpty.year).toBe(2026);
    expect(filteredEmpty.homeCurrency).toBe('GBP');
    expect(filteredEmpty.currencies).toEqual([]);
    expect(filteredEmpty.mixedCurrencies).toBe(false);
    expect(filteredEmpty.vehicleId).toBe('veh-1');
    expect(filteredEmpty.purposeFilter).toBe('business');
    expect(filteredEmpty.entryCount).toBe(0);
    expect(filteredEmpty.byPurpose).toEqual([]);
  });

  it('filters strictly by UTC calendar year across year boundaries', () => {
    const fuel: ExpenseFuelInput[] = [
      {
        id: 'f-2025-end',
        vehicleId: 'v1',
        timestampMs: utc(2025, 12, 31, 23, 59, 59, 999),
        cost: 50,
        purpose: 'business',
      },
      {
        id: 'f-2026-start',
        vehicleId: 'v1',
        timestampMs: utc(2026, 1, 1, 0, 0, 0, 0),
        cost: 60,
        purpose: 'business',
        distanceKm: 420,
        fuelAmountLiters: 35,
      },
      {
        id: 'f-2027-start',
        vehicleId: 'v1',
        timestampMs: utc(2027, 1, 1, 0, 0, 0, 0),
        cost: 70,
        purpose: 'business',
      },
    ];
    const maint: ExpenseMaintenanceInput[] = [
      {
        id: 'm-2026-end',
        vehicleId: 'v1',
        timestampMs: utc(2026, 12, 31, 23, 59, 59, 999),
        cost: 180,
        purpose: 'business',
        title: 'Winter Tyres',
      },
    ];

    const res2026 = computeTaxYearExpenseSummary(fuel, maint, { year: 2026, homeCurrency: 'EUR' });
    expect(res2026.year).toBe(2026);
    expect(res2026.entryCount).toBe(2);
    expect(res2026.fuelCount).toBe(1);
    expect(res2026.maintenanceCount).toBe(1);
    expect(res2026.totalCost).toBe(240);
    expect(res2026.entries.map((e) => e.id)).toEqual(['f-2026-start', 'm-2026-end']);
    expect(res2026.entries.map((e) => e.dateIso)).toEqual(['2026-01-01', '2026-12-31']);

    const allYears = computeTaxYearExpenseSummary(fuel, maint, { year: Number.NaN });
    expect(allYears.year).toBeNull();
    expect(allYears.entryCount).toBe(4);
  });

  it('aggregates multi-vehicle, monthly, and purpose breakdowns with vehicle names and currency metadata', () => {
    const fuel: ExpenseFuelInput[] = [
      {
        id: 'f2',
        vehicleId: 'veh-a',
        timestampMs: utc(2026, 3, 15, 9, 0),
        cost: 62.15,
        originalCost: 52.4,
        currency: 'gbp',
        homeCurrency: 'eur',
        purpose: 'business',
        brand: ' Circle K ',
        distanceKm: 510.25,
        fuelAmountLiters: 38.4,
        odometerKm: 41200,
      },
      {
        id: 'f1',
        vehicleId: 'veh-b',
        timestampMs: utc(2026, 1, 10, 8, 30),
        cost: 48.1,
        purpose: 'commute',
        brand: 'Maxol',
        distanceKm: 390,
        fuelAmountLiters: 30.1,
      },
      {
        id: 'f3',
        timestampMs: utc(2026, 3, 20, 14, 0),
        cost: 30.2,
        brand: 'Esso',
        distanceKm: 200,
        fuelAmountLiters: 18.5,
      },
    ];
    const maint: ExpenseMaintenanceInput[] = [
      {
        id: 'm1',
        vehicleId: 'veh-a',
        timestampMs: utc(2026, 3, 15, 9, 0),
        cost: 150.25,
        purpose: 'business',
        title: 'Brake Inspection',
        category: 'inspection',
        odometerKm: 41210,
      },
      {
        id: 'm2',
        vehicleId: 'veh-b',
        timestampMs: utc(2026, 4, 2, 11, 0),
        cost: 90,
        purpose: 'personal',
        category: 'repair',
      },
    ];

    const summary = computeTaxYearExpenseSummary(fuel, maint, {
      year: 2026,
      homeCurrency: 'EUR',
      vehicleNames: { 'veh-a': 'VW Golf', 'veh-b': 'Honda Civic' },
    });

    expect(summary.entryCount).toBe(5);
    expect(summary.currencies).toEqual(['EUR']);
    expect(summary.mixedCurrencies).toBe(false);
    expect(summary.fuelCount).toBe(3);
    expect(summary.maintenanceCount).toBe(2);
    expect(summary.fuelCost).toBe(140.45);
    expect(summary.maintenanceCost).toBe(240.25);
    expect(summary.totalCost).toBe(380.7);
    expect(summary.totalDistanceKm).toBe(1100.25);
    expect(summary.totalLiters).toBe(87);

    // Chronological ascending: Jan f1 -> Mar 15 f2 (fuel before maint) -> Mar 15 m1 -> Mar 20 f3 -> Apr 2 m2
    expect(summary.entries.map((e) => `${e.kind}:${e.id}`)).toEqual([
      'fuel:f1',
      'fuel:f2',
      'maintenance:m1',
      'fuel:f3',
      'maintenance:m2',
    ]);

    expect(summary.entries[1]).toEqual({
      id: 'f2',
      kind: 'fuel',
      dateIso: '2026-03-15',
      timestampMs: utc(2026, 3, 15, 9, 0),
      vehicleId: 'veh-a',
      vehicleName: 'VW Golf',
      purpose: 'business',
      categoryOrBrand: 'Circle K',
      cost: 62.15,
      homeCurrency: 'EUR',
      originalCost: 52.4,
      currency: 'GBP',
      distanceKm: 510.25,
      fuelAmountLiters: 38.4,
      odometerKm: 41200,
    });
    // Maintenance prefers title, falls back to category when title is missing
    expect(summary.entries[2].categoryOrBrand).toBe('Brake Inspection');
    expect(summary.entries[4].categoryOrBrand).toBe('repair');
    // Unassigned vehicle resolves to ''
    expect(summary.entries[3].vehicleId).toBe('');
    expect(summary.entries[3].vehicleName).toBe('');
    expect(summary.entries[3].purpose).toBe('untagged');

    expect(summary.byPurpose).toEqual([
      {
        purpose: 'business',
        entryCount: 2,
        fuelCount: 1,
        maintenanceCount: 1,
        totalCost: 212.4,
        fuelCost: 62.15,
        maintenanceCost: 150.25,
        distanceKm: 510.25,
        liters: 38.4,
      },
      {
        purpose: 'commute',
        entryCount: 1,
        fuelCount: 1,
        maintenanceCount: 0,
        totalCost: 48.1,
        fuelCost: 48.1,
        maintenanceCost: 0,
        distanceKm: 390,
        liters: 30.1,
      },
      {
        purpose: 'personal',
        entryCount: 1,
        fuelCount: 0,
        maintenanceCount: 1,
        totalCost: 90,
        fuelCost: 0,
        maintenanceCost: 90,
        distanceKm: 0,
        liters: 0,
      },
      {
        purpose: 'untagged',
        entryCount: 1,
        fuelCount: 1,
        maintenanceCount: 0,
        totalCost: 30.2,
        fuelCost: 30.2,
        maintenanceCost: 0,
        distanceKm: 200,
        liters: 18.5,
      },
    ]);

    expect(summary.byVehicle).toEqual([
      {
        vehicleId: 'veh-a',
        vehicleName: 'VW Golf',
        entryCount: 2,
        fuelCount: 1,
        maintenanceCount: 1,
        totalCost: 212.4,
        fuelCost: 62.15,
        maintenanceCost: 150.25,
        distanceKm: 510.25,
        liters: 38.4,
      },
      {
        vehicleId: 'veh-b',
        vehicleName: 'Honda Civic',
        entryCount: 2,
        fuelCount: 1,
        maintenanceCount: 1,
        totalCost: 138.1,
        fuelCost: 48.1,
        maintenanceCost: 90,
        distanceKm: 390,
        liters: 30.1,
      },
      {
        vehicleId: '',
        vehicleName: '',
        entryCount: 1,
        fuelCount: 1,
        maintenanceCount: 0,
        totalCost: 30.2,
        fuelCost: 30.2,
        maintenanceCost: 0,
        distanceKm: 200,
        liters: 18.5,
      },
    ]);

    expect(summary.byMonth).toEqual([
      {
        month: '2026-01',
        entryCount: 1,
        totalCost: 48.1,
        fuelCost: 48.1,
        maintenanceCost: 0,
        distanceKm: 390,
        liters: 30.1,
      },
      {
        month: '2026-03',
        entryCount: 3,
        totalCost: 242.6,
        fuelCost: 92.35,
        maintenanceCost: 150.25,
        distanceKm: 710.25,
        liters: 56.9,
      },
      {
        month: '2026-04',
        entryCount: 1,
        totalCost: 90,
        fuelCost: 0,
        maintenanceCost: 90,
        distanceKm: 0,
        liters: 0,
      },
    ]);
  });

  it('filters by vehicleId and purpose (business, untagged, all) and avoids IEEE-754 drift', () => {
    const fuel: ExpenseFuelInput[] = [
      { id: 'f1', vehicleId: 'v1', timestampMs: utc(2026, 2, 1), cost: 0.1, purpose: 'business' },
      { id: 'f2', vehicleId: 'v1', timestampMs: utc(2026, 2, 2), cost: 0.2, purpose: 'business' },
      { id: 'f3', vehicleId: 'v1', timestampMs: utc(2026, 2, 3), cost: 15 },
      { id: 'f4', vehicleId: 'v2', timestampMs: utc(2026, 2, 4), cost: 40, purpose: 'business' },
    ];
    const maint: ExpenseMaintenanceInput[] = [
      { id: 'm1', vehicleId: 'v1', timestampMs: utc(2026, 2, 5), cost: 25 },
    ];

    const v1Business = computeTaxYearExpenseSummary(fuel, maint, {
      vehicleId: 'v1',
      purpose: 'business',
    });
    expect(v1Business.vehicleId).toBe('v1');
    expect(v1Business.purposeFilter).toBe('business');
    expect(v1Business.entryCount).toBe(2);
    expect(v1Business.totalCost).toBe(0.3);

    const untagged = computeTaxYearExpenseSummary(fuel, maint, { purpose: 'untagged' });
    expect(untagged.purposeFilter).toBe('untagged');
    expect(untagged.entryCount).toBe(2);
    expect(untagged.entries.map((e) => e.id)).toEqual(['f3', 'm1']);
    expect(untagged.totalCost).toBe(40);

    const all = computeTaxYearExpenseSummary(fuel, maint, { purpose: 'all' });
    expect(all.purposeFilter).toBeNull();
    expect(all.entryCount).toBe(5);
  });

  it('breaks same-timestamp ties deterministically by kind then id and supports Map vehicleNames', () => {
    const t = utc(2026, 5, 1, 10, 0);
    const fuel: ExpenseFuelInput[] = [
      { id: 'b', vehicleId: 'v1', timestampMs: t, cost: 10 },
      { id: 'a', vehicleId: 'v1', timestampMs: t, cost: 10 },
    ];
    const maint: ExpenseMaintenanceInput[] = [
      { id: 'a', vehicleId: 'v1', timestampMs: t, cost: 20, title: 'Service' },
    ];

    const vehicleNames = new Map([['v1', 'Model 3']]);
    const summary = computeTaxYearExpenseSummary(fuel, maint, { vehicleNames });

    expect(summary.entries.map((e) => `${e.kind}:${e.id}`)).toEqual([
      'fuel:a',
      'fuel:b',
      'maintenance:a',
    ]);
    expect(summary.entries[0].vehicleName).toBe('Model 3');
  });

  it('ignores non-finite or negative costs and invalid timestamps without throwing', () => {
    const fuel: ExpenseFuelInput[] = [
      { id: 'bad-neg', vehicleId: 'v1', timestampMs: utc(2026, 5, 1), cost: -10 },
      { id: 'bad-nan', vehicleId: 'v1', timestampMs: utc(2026, 5, 1), cost: Number.NaN },
      { id: 'bad-inf', vehicleId: 'v1', timestampMs: utc(2026, 5, 1), cost: Number.POSITIVE_INFINITY },
      { id: 'bad-ts', vehicleId: 'v1', timestampMs: Number.NaN, cost: 20 },
      { id: 'bad-ts-range', vehicleId: 'v1', timestampMs: 1e16, cost: 20 },
      {
        id: 'valid-partial',
        vehicleId: 'v1',
        timestampMs: utc(2026, 5, 2),
        cost: 0,
        originalCost: -5,
        distanceKm: Number.NaN,
        fuelAmountLiters: -2,
        odometerKm: Number.POSITIVE_INFINITY,
      },
    ];
    const maint: ExpenseMaintenanceInput[] = [
      { id: 'bad-m', vehicleId: 'v1', timestampMs: utc(2026, 5, 1), cost: -1, title: 'Bad' },
    ];

    const summary = computeTaxYearExpenseSummary(fuel, maint);
    expect(summary.entryCount).toBe(1);
    expect(summary.entries[0]).toEqual({
      id: 'valid-partial',
      kind: 'fuel',
      dateIso: '2026-05-02',
      timestampMs: utc(2026, 5, 2),
      vehicleId: 'v1',
      vehicleName: '',
      purpose: 'untagged',
      categoryOrBrand: '',
      cost: 0,
      homeCurrency: 'EUR',
    });
  });

  it('reports sorted distinct home currencies and mixedCurrencies flag across included entries', () => {
    const fuel: ExpenseFuelInput[] = [
      { id: 'f-gbp', vehicleId: 'v1', timestampMs: utc(2026, 2, 1), cost: 50, homeCurrency: 'gbp' },
      { id: 'f-eur', vehicleId: 'v2', timestampMs: utc(2026, 3, 1), cost: 60, homeCurrency: 'EUR' },
      { id: 'f-usd-prev', vehicleId: 'v1', timestampMs: utc(2025, 12, 31), cost: 40, homeCurrency: 'USD' },
      { id: 'f-jpy-bad', vehicleId: 'v1', timestampMs: utc(2026, 4, 1), cost: -10, homeCurrency: 'JPY' },
    ];
    const maint: ExpenseMaintenanceInput[] = [
      { id: 'm-eur', vehicleId: 'v2', timestampMs: utc(2026, 5, 1), cost: 100, homeCurrency: 'eur', title: 'Service' },
    ];

    const mixed = computeTaxYearExpenseSummary(fuel, maint, { year: 2026, homeCurrency: 'EUR' });
    expect(mixed.currencies).toEqual(['EUR', 'GBP']);
    expect(mixed.mixedCurrencies).toBe(true);

    const single = computeTaxYearExpenseSummary(fuel, maint, { year: 2026, vehicleId: 'v1', homeCurrency: 'EUR' });
    expect(single.currencies).toEqual(['GBP']);
    expect(single.mixedCurrencies).toBe(false);
  });
});

describe('formatExpenseCsv', () => {
  const makeEntry = (overrides: Partial<ExpenseEntry> = {}): ExpenseEntry => ({
    id: 'e1',
    kind: 'fuel',
    dateIso: '2026-03-15',
    timestampMs: utc(2026, 3, 15),
    vehicleId: 'veh-1',
    vehicleName: 'VW Golf',
    purpose: 'business',
    categoryOrBrand: 'Circle K',
    cost: 62.15,
    homeCurrency: 'EUR',
    originalCost: 52.4,
    currency: 'GBP',
    distanceKm: 160.934,
    fuelAmountLiters: 38.4,
    odometerKm: 41200,
    ...overrides,
  });

  it('outputs header only when entries are empty and supports includeHeader: false', () => {
    expect(formatExpenseCsv([])).toBe(
      'Date,Kind,Purpose,Vehicle,BrandOrTitle,Cost,HomeCurrency,OriginalCost,Currency,Distance,DistanceUnit,Litres,OdometerKm',
    );
    expect(formatExpenseCsv([], { includeHeader: false })).toBe('');

    const noHeader = formatExpenseCsv([makeEntry()], { includeHeader: false });
    expect(noHeader).toBe(
      '2026-03-15,fuel,business,VW Golf,Circle K,62.15,EUR,52.40,GBP,160.9,km,38.40,41200.0',
    );
  });

  it('converts distance to miles when distanceUnit is mi while keeping OdometerKm in km', () => {
    const fuel = makeEntry({ distanceKm: KM_PER_MILE * 125.4, odometerKm: 50000 });
    const maint = makeEntry({
      id: 'm1',
      kind: 'maintenance',
      vehicleId: 'veh-2',
      vehicleName: '',
      categoryOrBrand: 'Tyre Rotation',
      cost: 45,
      originalCost: undefined,
      currency: undefined,
      distanceKm: undefined,
      fuelAmountLiters: undefined,
      odometerKm: undefined,
    });

    const csv = formatExpenseCsv([fuel, maint], { distanceUnit: 'mi' });
    const lines = csv.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe(
      '2026-03-15,fuel,business,VW Golf,Circle K,62.15,EUR,52.40,GBP,125.4,mi,38.40,50000.0',
    );
    expect(lines[2]).toBe(
      '2026-03-15,maintenance,business,veh-2,Tyre Rotation,45.00,EUR,,,,,,',
    );
  });

  it('falls back to vehicleId when vehicleName is whitespace-only', () => {
    const csv = formatExpenseCsv(
      [makeEntry({ vehicleId: 'veh-ws', vehicleName: '   ' })],
      { includeHeader: false },
    );
    expect(csv).toBe(
      '2026-03-15,fuel,business,veh-ws,Circle K,62.15,EUR,52.40,GBP,160.9,km,38.40,41200.0',
    );
  });

  it('escapes RFC-4180 special characters (commas, quotes, newlines)', () => {
    const entry = makeEntry({
      vehicleName: 'Car, "Primary"',
      categoryOrBrand: 'Circle K, "M50"\nNorth',
    });

    const lines = formatExpenseCsv([entry], { includeHeader: false });
    expect(lines).toBe(
      '2026-03-15,fuel,business,"Car, ""Primary""","Circle K, ""M50""\nNorth",62.15,EUR,52.40,GBP,160.9,km,38.40,41200.0',
    );
  });

  it('neutralizes CSV formula injection across dangerous prefixes and leading whitespace', () => {
    const payloads = [
      { input: '=CMD()', expected: "'=CMD()" },
      { input: '+1', expected: "'+1" },
      { input: '-2', expected: "'-2" },
      { input: '@SUM', expected: "'@SUM" },
      { input: '\t=foo', expected: "'\t=foo" },
      { input: '\r=bar', expected: '"\'\r=bar"' },
      { input: '  =1+1', expected: "'  =1+1" },
      { input: 'Co-op M50', expected: 'Co-op M50' },
    ];

    for (const { input, expected } of payloads) {
      const row = formatExpenseCsv(
        [makeEntry({ vehicleName: input, categoryOrBrand: input })],
        { includeHeader: false },
      );
      expect(row).toBe(
        `2026-03-15,fuel,business,${expected},${expected},62.15,EUR,52.40,GBP,160.9,km,38.40,41200.0`,
      );
    }
  });
});
