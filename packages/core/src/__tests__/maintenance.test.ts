import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import {
  DAY_MS,
  DAYS_PER_MONTH,
  DAYS_PER_YEAR,
  KM_PER_MILE,
  MAINTENANCE_CATEGORIES,
  createMaintenanceLogSchema,
  evaluateMaintenanceReminders,
  computeTotalCostOfOwnership,
  computeOwnershipSpendByPeriod,
  isValidHttpUrl,
  type MaintenanceRecordInput,
} from '../index.js';

const ts = z.custom<{ toDate(): Date }>(
  (v) => typeof (v as { toDate?: unknown })?.toDate === 'function',
);
const nowTs = { toDate: () => new Date() };
const maintenanceLogSchema = createMaintenanceLogSchema(ts);

const NOW_MS = Date.UTC(2026, 6, 15, 12, 0, 0);

const makeRecord = (
  overrides: Partial<MaintenanceRecordInput> = {},
): MaintenanceRecordInput => ({
  id: 'rec-1',
  vehicleId: 'veh-1',
  timestampMs: NOW_MS - 30 * DAY_MS,
  category: 'oil_change',
  title: 'Synthetic Oil Change',
  cost: 95,
  ...overrides,
});

describe('createMaintenanceLogSchema', () => {
  const validDoc = {
    userId: 'user-1',
    vehicleId: 'veh-1',
    timestamp: nowTs,
    category: 'oil_change' as const,
    title: 'Annual Oil & Filter Service',
    cost: 120,
  };

  it('accepts valid minimal and full maintenance log documents', () => {
    expect(maintenanceLogSchema.safeParse(validDoc).success).toBe(true);

    for (const category of MAINTENANCE_CATEGORIES) {
      expect(maintenanceLogSchema.safeParse({ ...validDoc, category }).success).toBe(true);
    }

    const full = maintenanceLogSchema.safeParse({
      ...validDoc,
      cost: 0,
      currency: 'GBP',
      homeCurrency: 'EUR',
      originalCost: 100,
      exchangeRate: 1.2,
      odometerKm: 52000,
      nextDueOdometerKm: 62000,
      nextDueDate: nowTs,
      provider: 'Main Street Garage',
      location: 'Kimmage, Dublin',
      providerUrl: 'https://www.google.com/maps/place/MSL+Service+Centre+(North+Dublin)/data=!4m2!3m1!19sChIJa2tfC80NZ0gR6lpk5EPzo4Y',
      notes: 'Used 5W-30 synthetic',
      receiptUrl: 'https://example.com/receipt.jpg',
      receiptThumbUrl: 'https://example.com/thumb.jpg',
      source: 'app',
      schemaVersion: 3,
    });
    expect(full.success).toBe(true);
  });

  it('rejects negative cost, originalCost, odometerKm, nextDueOdometerKm, and non-positive exchangeRate', () => {
    expect(maintenanceLogSchema.safeParse({ ...validDoc, cost: -1 }).success).toBe(false);
    expect(maintenanceLogSchema.safeParse({ ...validDoc, cost: Number.NaN }).success).toBe(false);
    expect(maintenanceLogSchema.safeParse({ ...validDoc, originalCost: -5 }).success).toBe(false);
    expect(maintenanceLogSchema.safeParse({ ...validDoc, odometerKm: -10 }).success).toBe(false);
    expect(maintenanceLogSchema.safeParse({ ...validDoc, nextDueOdometerKm: -1 }).success).toBe(false);
    expect(maintenanceLogSchema.safeParse({ ...validDoc, exchangeRate: 0 }).success).toBe(false);
    expect(maintenanceLogSchema.safeParse({ ...validDoc, exchangeRate: -1.1 }).success).toBe(false);
  });

  it('rejects invalid category, empty title/userId/vehicleId, and oversized text fields', () => {
    expect(maintenanceLogSchema.safeParse({ ...validDoc, category: 'transmission' }).success).toBe(false);
    expect(maintenanceLogSchema.safeParse({ ...validDoc, title: '' }).success).toBe(false);
    expect(maintenanceLogSchema.safeParse({ ...validDoc, title: 'a'.repeat(201) }).success).toBe(false);
    expect(maintenanceLogSchema.safeParse({ ...validDoc, userId: '' }).success).toBe(false);
    expect(maintenanceLogSchema.safeParse({ ...validDoc, vehicleId: '' }).success).toBe(false);
    expect(maintenanceLogSchema.safeParse({ ...validDoc, provider: 'p'.repeat(201) }).success).toBe(false);
    expect(maintenanceLogSchema.safeParse({ ...validDoc, location: 'l'.repeat(201) }).success).toBe(false);
    expect(maintenanceLogSchema.safeParse({ ...validDoc, providerUrl: 'javascript:alert(1)' }).success).toBe(false);
    expect(maintenanceLogSchema.safeParse({ ...validDoc, providerUrl: 'https://example.com/with space' }).success).toBe(false);
    expect(maintenanceLogSchema.safeParse({ ...validDoc, providerUrl: `https://example.com/${'a'.repeat(1000)}` }).success).toBe(false);
    expect(maintenanceLogSchema.safeParse({ ...validDoc, notes: 'n'.repeat(2001) }).success).toBe(false);
  });

  it('validates http(s) URLs with isValidHttpUrl', () => {
    expect(MAINTENANCE_CATEGORIES).toContain('upkeep');
    expect(MAINTENANCE_CATEGORIES).toContain('accessories');
    expect(isValidHttpUrl('https://www.google.com/maps/place/Halfords+-+Liffey+Valley+(Dublin)/data=!4m2!3m1!19sChIJgzP0ht9yZ0gRM0baiBn5XUk')).toBe(true);
    expect(isValidHttpUrl("http://example.com/Garage's+Location")).toBe(true);
    expect(isValidHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isValidHttpUrl('ftp://example.com/file')).toBe(false);
    expect(isValidHttpUrl('https://example.com/has space')).toBe(false);
    expect(isValidHttpUrl('not a url')).toBe(false);
    expect(isValidHttpUrl('')).toBe(false);
  });
});

describe('evaluateMaintenanceReminders', () => {
  it('evaluates odometer-only overdue, due_soon, and upcoming states', () => {
    const records: MaintenanceRecordInput[] = [
      makeRecord({
        id: 'odo-overdue',
        category: 'oil_change',
        nextDueOdometerKm: 50000,
      }),
      makeRecord({
        id: 'odo-due-soon',
        category: 'tyres',
        nextDueOdometerKm: 51000,
      }),
      makeRecord({
        id: 'odo-upcoming',
        category: 'brakes',
        nextDueOdometerKm: 55000,
      }),
    ];

    const reminders = evaluateMaintenanceReminders(records, { 'veh-1': 50200 }, NOW_MS);
    expect(reminders).toEqual([
      {
        recordId: 'odo-overdue',
        vehicleId: 'veh-1',
        category: 'oil_change',
        title: 'Synthetic Oil Change',
        status: 'overdue',
        lastServiceMs: NOW_MS - 30 * DAY_MS,
        nextDueOdometerKm: 50000,
        kmRemaining: -200,
        nextDueDateMs: null,
        daysRemaining: null,
        triggerReason: 'odometer',
      },
      {
        recordId: 'odo-due-soon',
        vehicleId: 'veh-1',
        category: 'tyres',
        title: 'Synthetic Oil Change',
        status: 'due_soon',
        lastServiceMs: NOW_MS - 30 * DAY_MS,
        nextDueOdometerKm: 51000,
        kmRemaining: 800,
        nextDueDateMs: null,
        daysRemaining: null,
        triggerReason: 'odometer',
      },
      {
        recordId: 'odo-upcoming',
        vehicleId: 'veh-1',
        category: 'brakes',
        title: 'Synthetic Oil Change',
        status: 'upcoming',
        lastServiceMs: NOW_MS - 30 * DAY_MS,
        nextDueOdometerKm: 55000,
        kmRemaining: 4800,
        nextDueDateMs: null,
        daysRemaining: null,
        triggerReason: 'odometer',
      },
    ]);
  });

  it('evaluates date-only overdue (including 1 hour past nowMs), due_soon, and upcoming states', () => {
    const oneHourMs = 3_600_000;
    const records: MaintenanceRecordInput[] = [
      makeRecord({
        id: 'date-1h-past',
        category: 'inspection',
        nextDueDateMs: NOW_MS - oneHourMs,
      }),
      makeRecord({
        id: 'date-exact-now',
        category: 'tax',
        nextDueDateMs: NOW_MS,
      }),
      makeRecord({
        id: 'date-due-soon',
        category: 'insurance',
        nextDueDateMs: NOW_MS + 10 * DAY_MS,
      }),
      makeRecord({
        id: 'date-upcoming',
        category: 'battery',
        nextDueDateMs: NOW_MS + 60 * DAY_MS,
      }),
    ];

    const reminders = evaluateMaintenanceReminders(records, {}, NOW_MS);
    expect(reminders.map((r) => ({ id: r.recordId, status: r.status, days: r.daysRemaining, reason: r.triggerReason }))).toEqual([
      { id: 'date-1h-past', status: 'overdue', days: 0, reason: 'date' },
      { id: 'date-exact-now', status: 'overdue', days: 0, reason: 'date' },
      { id: 'date-due-soon', status: 'due_soon', days: 10, reason: 'date' },
      { id: 'date-upcoming', status: 'upcoming', days: 60, reason: 'date' },
    ]);
    expect(Object.is(reminders[0].daysRemaining, -0)).toBe(false);
  });

  it('evaluates calendar dateComparison at local day boundaries so due-today stays due_soon', () => {
    const localMidday = new Date(2026, 11, 17, 13, 12, 0).getTime();
    const records: MaintenanceRecordInput[] = [
      makeRecord({
        id: 'cal-yesterday',
        category: 'oil_change',
        nextDueDateMs: new Date(2026, 11, 16, 0, 0, 0).getTime(),
      }),
      makeRecord({
        id: 'cal-today',
        category: 'tax',
        nextDueDateMs: new Date(2026, 11, 17, 0, 0, 0).getTime(),
      }),
      makeRecord({
        id: 'cal-plus-60',
        category: 'tyres',
        nextDueDateMs: new Date(2027, 1, 15, 0, 0, 0).getTime(),
      }),
    ];

    const reminders = evaluateMaintenanceReminders(records, {}, localMidday, {
      dateComparison: 'calendar',
    });
    expect(
      reminders.map((r) => ({ id: r.recordId, status: r.status, days: r.daysRemaining })),
    ).toEqual([
      { id: 'cal-yesterday', status: 'overdue', days: -1 },
      { id: 'cal-today', status: 'due_soon', days: 0 },
      { id: 'cal-plus-60', status: 'upcoming', days: 60 },
    ]);
  });

  it('sets triggerReason to both when both targets trigger or both are upcoming, and specific trigger when only one threshold fires', () => {
    const records: MaintenanceRecordInput[] = [
      makeRecord({
        id: 'both-overdue',
        category: 'oil_change',
        nextDueOdometerKm: 50000,
        nextDueDateMs: NOW_MS - 2 * DAY_MS,
      }),
      makeRecord({
        id: 'only-odo-overdue',
        category: 'brakes',
        nextDueOdometerKm: 50000,
        nextDueDateMs: NOW_MS + 90 * DAY_MS,
      }),
      makeRecord({
        id: 'both-due-soon',
        category: 'tyres',
        nextDueOdometerKm: 50500,
        nextDueDateMs: NOW_MS + 15 * DAY_MS,
      }),
      makeRecord({
        id: 'only-date-due-soon',
        category: 'service',
        nextDueOdometerKm: 60000,
        nextDueDateMs: NOW_MS + 15 * DAY_MS,
      }),
      makeRecord({
        id: 'both-upcoming',
        category: 'inspection',
        nextDueOdometerKm: 60000,
        nextDueDateMs: NOW_MS + 120 * DAY_MS,
      }),
    ];

    const reminders = evaluateMaintenanceReminders(records, { 'veh-1': 50100 }, NOW_MS);
    const byId = new Map(reminders.map((r) => [r.recordId, r]));

    expect(byId.get('both-overdue')?.status).toBe('overdue');
    expect(byId.get('both-overdue')?.triggerReason).toBe('both');

    expect(byId.get('only-odo-overdue')?.status).toBe('overdue');
    expect(byId.get('only-odo-overdue')?.triggerReason).toBe('odometer');

    expect(byId.get('both-due-soon')?.status).toBe('due_soon');
    expect(byId.get('both-due-soon')?.triggerReason).toBe('both');

    expect(byId.get('only-date-due-soon')?.status).toBe('due_soon');
    expect(byId.get('only-date-due-soon')?.triggerReason).toBe('date');

    expect(byId.get('both-upcoming')?.status).toBe('upcoming');
    expect(byId.get('both-upcoming')?.triggerReason).toBe('both');
  });

  it('supersedes older reminders for the same vehicle and category, and clears them when latest record omits targets', () => {
    const records: MaintenanceRecordInput[] = [
      makeRecord({
        id: 'oil-old',
        vehicleId: 'veh-1',
        category: 'oil_change',
        timestampMs: NOW_MS - 100 * DAY_MS,
        nextDueOdometerKm: 40000,
      }),
      makeRecord({
        id: 'oil-new',
        vehicleId: 'veh-1',
        category: 'oil_change',
        timestampMs: NOW_MS - 10 * DAY_MS,
        title: 'Fresh Oil Change',
        nextDueOdometerKm: 60000,
      }),
      makeRecord({
        id: 'tyres-old',
        vehicleId: 'veh-1',
        category: 'tyres',
        timestampMs: NOW_MS - 100 * DAY_MS,
        nextDueOdometerKm: 40000,
      }),
      makeRecord({
        id: 'tyres-cleared',
        vehicleId: 'veh-1',
        category: 'tyres',
        timestampMs: NOW_MS - 5 * DAY_MS,
        title: 'Tyre Replacement Without Next Due',
      }),
      // Equal timestampMs tie-break by id DESC ('rec-b' > 'rec-a')
      makeRecord({
        id: 'rec-a',
        vehicleId: 'veh-1',
        category: 'service',
        timestampMs: NOW_MS - 20 * DAY_MS,
        nextDueDateMs: NOW_MS - DAY_MS,
      }),
      makeRecord({
        id: 'rec-b',
        vehicleId: 'veh-1',
        category: 'service',
        timestampMs: NOW_MS - 20 * DAY_MS,
        nextDueDateMs: NOW_MS + 90 * DAY_MS,
      }),
    ];

    const reminders = evaluateMaintenanceReminders(records, { 'veh-1': 50000 }, NOW_MS);
    expect(reminders.map((r) => ({ id: r.recordId, status: r.status }))).toEqual([
      { id: 'rec-b', status: 'upcoming' },
      { id: 'oil-new', status: 'upcoming' },
    ]);
  });

  it('keeps separate vehicles and separate categories independent and sorts by status priority then urgency', () => {
    const records: MaintenanceRecordInput[] = [
      makeRecord({
        id: 'v1-upcoming',
        vehicleId: 'veh-1',
        category: 'oil_change',
        nextDueDateMs: NOW_MS + 90 * DAY_MS,
      }),
      makeRecord({
        id: 'v2-overdue-mild',
        vehicleId: 'veh-2',
        category: 'oil_change',
        nextDueOdometerKm: 80000,
      }),
      makeRecord({
        id: 'v1-overdue-severe',
        vehicleId: 'veh-1',
        category: 'brakes',
        nextDueOdometerKm: 48000,
      }),
      makeRecord({
        id: 'v2-due-soon-late',
        vehicleId: 'veh-2',
        category: 'inspection',
        nextDueDateMs: NOW_MS + 20 * DAY_MS,
      }),
      makeRecord({
        id: 'v1-due-soon-early',
        vehicleId: 'veh-1',
        category: 'tyres',
        nextDueOdometerKm: 50100,
      }),
    ];

    const reminders = evaluateMaintenanceReminders(
      records,
      { 'veh-1': 50000, 'veh-2': 80100 },
      NOW_MS,
    );

    expect(reminders.map((r) => `${r.vehicleId}:${r.category}:${r.status}`)).toEqual([
      'veh-1:brakes:overdue',
      'veh-2:oil_change:overdue',
      'veh-1:tyres:due_soon',
      'veh-2:inspection:due_soon',
      'veh-1:oil_change:upcoming',
    ]);
  });

  it('falls back to default 1000 km and 30 days for NaN/negative/zero options and ignores invalid records', () => {
    const records: MaintenanceRecordInput[] = [
      makeRecord({ id: 'invalid-veh', vehicleId: '  ', nextDueDateMs: NOW_MS }),
      makeRecord({ id: 'invalid-ts', timestampMs: Number.NaN, nextDueDateMs: NOW_MS }),
      makeRecord({ id: 'due-km-1000', category: 'oil_change', nextDueOdometerKm: 51000 }),
      makeRecord({ id: 'due-days-30', category: 'tax', nextDueDateMs: NOW_MS + 30 * DAY_MS }),
      makeRecord({ id: 'upcoming-km-1001', category: 'brakes', nextDueOdometerKm: 51001 }),
    ];

    const reminders = evaluateMaintenanceReminders(
      records,
      new Map([['veh-1', 50000]]),
      NOW_MS,
      { dueSoonKm: Number.NaN, dueSoonDays: -10 },
    );

    expect(reminders.map((r) => ({ id: r.recordId, status: r.status }))).toEqual([
      { id: 'due-days-30', status: 'due_soon' },
      { id: 'due-km-1000', status: 'due_soon' },
      { id: 'upcoming-km-1001', status: 'upcoming' },
    ]);

    const missingOdoReminders = evaluateMaintenanceReminders(
      [makeRecord({ id: 'no-odo-reading', nextDueOdometerKm: 55000 })],
      {},
      NOW_MS,
    );
    expect(missingOdoReminders).toHaveLength(1);
    expect(missingOdoReminders[0]).toMatchObject({
      recordId: 'no-odo-reading',
      status: 'upcoming',
      kmRemaining: null,
      triggerReason: 'odometer',
    });

    const zeroOptionReminders = evaluateMaintenanceReminders(
      [makeRecord({ id: 'due-km-zero-opt', nextDueOdometerKm: 50900 })],
      { 'veh-1': 50000 },
      NOW_MS,
      { dueSoonKm: 0, dueSoonDays: Number.POSITIVE_INFINITY },
    );
    expect(zeroOptionReminders[0]?.status).toBe('due_soon');
  });

  it('sorts multiple odometer-only reminders with no odometer readings deterministically without NaN corruption', () => {
    const records: MaintenanceRecordInput[] = [
      makeRecord({ id: 'rec-b-tyres', vehicleId: 'veh-b', category: 'tyres', nextDueOdometerKm: 60000 }),
      makeRecord({ id: 'rec-a-tyres', vehicleId: 'veh-a', category: 'tyres', nextDueOdometerKm: 60000 }),
      makeRecord({ id: 'rec-a-oil', vehicleId: 'veh-a', category: 'oil_change', nextDueOdometerKm: 55000 }),
      makeRecord({ id: 'rec-c-known', vehicleId: 'veh-c', category: 'brakes', nextDueOdometerKm: 55000 }),
    ];

    const mixed = evaluateMaintenanceReminders(records, { 'veh-c': 50000 }, NOW_MS);
    expect(mixed.map((r) => r.recordId)).toEqual([
      'rec-c-known',
      'rec-a-oil',
      'rec-a-tyres',
      'rec-b-tyres',
    ]);
    expect(mixed.slice(1).every((r) => r.kmRemaining === null && r.status === 'upcoming')).toBe(true);

    const noOdoOnly = evaluateMaintenanceReminders(records.slice(0, 3), {}, NOW_MS);
    expect(noOdoOnly.map((r) => r.recordId)).toEqual([
      'rec-a-oil',
      'rec-a-tyres',
      'rec-b-tyres',
    ]);
  });

  it('ignores negative odometer readings and invalid runtime maintenance categories', () => {
    const records: MaintenanceRecordInput[] = [
      makeRecord({ id: 'valid-rec', vehicleId: 'veh-1', category: 'oil_change', nextDueOdometerKm: 55000 }),
      makeRecord({
        id: 'bad-cat-rec',
        vehicleId: 'veh-1',
        category: 'bogus_category' as MaintenanceRecordInput['category'],
        nextDueDateMs: NOW_MS - DAY_MS,
      }),
    ];

    const fromObj = evaluateMaintenanceReminders(records, { 'veh-1': -100 }, NOW_MS);
    expect(fromObj).toHaveLength(1);
    expect(fromObj[0]).toMatchObject({
      recordId: 'valid-rec',
      status: 'upcoming',
      kmRemaining: null,
    });

    const fromMap = evaluateMaintenanceReminders(records, new Map([['veh-1', -1]]), NOW_MS);
    expect(fromMap).toHaveLength(1);
    expect(fromMap[0].kmRemaining).toBeNull();
  });
});

describe('computeTotalCostOfOwnership', () => {
  it('aggregates fleet totals, per-distance costs, shares, and byCategory breakdown', () => {
    const summary = computeTotalCostOfOwnership(
      [
        { cost: 70, distanceKm: 500, vehicleId: 'veh-1' },
        { cost: 80, distanceKm: 500, vehicleId: 'veh-2' },
      ],
      [
        { cost: 100, category: 'oil_change', vehicleId: 'veh-1' },
        { cost: 50, category: 'oil_change', vehicleId: 'veh-2' },
        { cost: 200, category: 'tyres', vehicleId: 'veh-2' },
        { cost: 15, category: 'upkeep', vehicleId: 'veh-1' },
        { cost: 36.94, category: 'accessories', vehicleId: 'veh-1' },
      ],
    );

    expect(summary.fuelTotal).toBe(150);
    expect(summary.maintenanceTotal).toBeCloseTo(401.94);
    expect(summary.combinedTotal).toBeCloseTo(551.94);
    expect(summary.totalDistanceKm).toBe(1000);
    expect(summary.costPerKm).toBeCloseTo(0.55194);
    expect(summary.costPerMile).toBeCloseTo(0.55194 * KM_PER_MILE);
    expect(summary.fuelSharePct).toBeCloseTo(27.2, 1);
    expect(summary.maintenanceSharePct).toBeCloseTo(72.8, 1);
    expect(summary.fuelSharePct + summary.maintenanceSharePct).toBeCloseTo(100, 1);
    expect(summary.byCategory).toEqual({
      oil_change: 150,
      tyres: 200,
      upkeep: 15,
      accessories: 36.94,
    });
    expect(summary.fuelLogCount).toBe(2);
    expect(summary.maintenanceLogCount).toBe(5);
  });

  it('filters by vehicleId when provided and preserves share sum of 100 on rounding', () => {
    const summary = computeTotalCostOfOwnership(
      [
        { cost: 100, distanceKm: 400, vehicleId: 'veh-1' },
        { cost: 200, distanceKm: 800, vehicleId: 'veh-2' },
      ],
      [
        { cost: 200, category: 'service', vehicleId: 'veh-1' },
        { cost: 500, category: 'repair', vehicleId: 'veh-2' },
      ],
      'veh-1',
    );

    expect(summary.fuelTotal).toBe(100);
    expect(summary.maintenanceTotal).toBe(200);
    expect(summary.combinedTotal).toBe(300);
    expect(summary.totalDistanceKm).toBe(400);
    expect(summary.costPerKm).toBeCloseTo(0.75);
    expect(summary.costPerMile).toBeCloseTo(0.75 * KM_PER_MILE);
    expect(summary.fuelSharePct).toBe(33.3);
    expect(summary.maintenanceSharePct).toBe(66.7);
    expect(summary.fuelSharePct + summary.maintenanceSharePct).toBe(100);
    expect(summary.byCategory).toEqual({ service: 200 });
    expect(summary.fuelLogCount).toBe(1);
    expect(summary.maintenanceLogCount).toBe(1);
  });

  it('returns null per-distance costs when totalDistanceKm is zero and handles empty inputs', () => {
    const zeroDistance = computeTotalCostOfOwnership(
      [{ cost: 50, distanceKm: 0, vehicleId: 'veh-1' }],
      [{ cost: 50, category: 'tax', vehicleId: 'veh-1' }],
    );
    expect(zeroDistance.costPerKm).toBeNull();
    expect(zeroDistance.costPerMile).toBeNull();
    expect(zeroDistance.fuelSharePct).toBe(50);
    expect(zeroDistance.maintenanceSharePct).toBe(50);

    const empty = computeTotalCostOfOwnership([], []);
    expect(empty).toEqual({
      fuelTotal: 0,
      maintenanceTotal: 0,
      combinedTotal: 0,
      totalDistanceKm: 0,
      costPerKm: null,
      costPerMile: null,
      earliestTimestampMs: null,
      trackingSpanDays: null,
      trackingSpanMonths: null,
      costPerMonth: null,
      costPerQuarter: null,
      costPerYear: null,
      fuelSharePct: 0,
      maintenanceSharePct: 0,
      byCategory: {},
      fuelLogCount: 0,
      maintenanceLogCount: 0,
    });
  });

  it('ignores non-finite and negative values', () => {
    const summary = computeTotalCostOfOwnership(
      [
        { cost: 60, distanceKm: 300, vehicleId: 'veh-1' },
        { cost: -20, distanceKm: -100, vehicleId: 'veh-1' },
        { cost: Number.NaN, distanceKm: Number.POSITIVE_INFINITY, vehicleId: 'veh-1' },
      ],
      [
        { cost: 40, category: 'battery', vehicleId: 'veh-1' },
        { cost: 0, category: 'inspection', vehicleId: 'veh-1' },
        { cost: -15, category: 'repair', vehicleId: 'veh-1' },
        { cost: Number.NaN, category: 'other', vehicleId: 'veh-1' },
      ],
    );

    expect(summary.fuelTotal).toBe(60);
    expect(summary.maintenanceTotal).toBe(40);
    expect(summary.combinedTotal).toBe(100);
    expect(summary.totalDistanceKm).toBe(300);
    expect(summary.byCategory).toEqual({ battery: 40, inspection: 0 });
    expect(summary.fuelLogCount).toBe(1);
    expect(summary.maintenanceLogCount).toBe(2);
    expect(summary.costPerYear).toBeNull();
  });

  it('computes monthly, quarterly, and yearly ownership rates across a multi-year span', () => {
    const startMs = NOW_MS - 3 * DAYS_PER_YEAR * DAY_MS;
    const summary = computeTotalCostOfOwnership(
      [{ cost: 3000, distanceKm: 20000, timestampMs: startMs, vehicleId: 'veh-1' }],
      [{ cost: 3000, category: 'service', timestampMs: NOW_MS - DAYS_PER_YEAR * DAY_MS, vehicleId: 'veh-1' }],
      'veh-1',
      { nowMs: NOW_MS },
    );

    expect(summary.earliestTimestampMs).toBe(startMs);
    expect(summary.trackingSpanDays).toBeCloseTo(3 * DAYS_PER_YEAR, 4);
    expect(summary.trackingSpanMonths).toBeCloseTo((3 * DAYS_PER_YEAR) / DAYS_PER_MONTH, 4);
    expect(summary.costPerMonth).toBeCloseTo(6000 / 36, 2);
    expect(summary.costPerQuarter).toBeCloseTo((6000 / 36) * 3, 2);
    expect(summary.costPerYear).toBeCloseTo(2000, 2);
  });

  it('enforces a 1-month minimum floor on short tracking spans while reporting true trackingSpanDays', () => {
    const startMs = NOW_MS - 2 * DAY_MS;
    const summary = computeTotalCostOfOwnership(
      [{ cost: 100, distanceKm: 400, timestampMs: startMs, vehicleId: 'veh-1' }],
      [{ cost: 50, category: 'upkeep', timestampMs: NOW_MS - DAY_MS, vehicleId: 'veh-1' }],
      undefined,
      { nowMs: NOW_MS },
    );

    expect(summary.trackingSpanDays).toBeCloseTo(2, 4);
    expect(summary.costPerMonth).toBeCloseTo(150, 2);
    expect(summary.costPerQuarter).toBeCloseTo(450, 2);
    expect(summary.costPerYear).toBeCloseTo(1800, 2);
  });

  it('uses options.earliestTimestampMs when older than in-memory window logs', () => {
    const twoYearsAgo = NOW_MS - 2 * DAYS_PER_YEAR * DAY_MS;
    const recentMonth = NOW_MS - 15 * DAY_MS;
    const summary = computeTotalCostOfOwnership(
      [{ cost: 1200, distanceKm: 5000, timestampMs: recentMonth, vehicleId: 'veh-1' }],
      [{ cost: 1200, category: 'insurance', timestampMs: recentMonth, vehicleId: 'veh-1' }],
      'veh-1',
      { nowMs: NOW_MS, earliestTimestampMs: twoYearsAgo },
    );

    expect(summary.earliestTimestampMs).toBe(twoYearsAgo);
    expect(summary.trackingSpanMonths).toBeCloseTo(24, 4);
    expect(summary.costPerYear).toBeCloseTo(1200, 2);
  });
});

describe('computeOwnershipSpendByPeriod', () => {
  const fuel = [
    { cost: 100, timestampMs: new Date(2024, 0, 15, 12).getTime(), vehicleId: 'v1' },
    { cost: 200, timestampMs: new Date(2025, 3, 10, 12).getTime(), vehicleId: 'v1' },
    { cost: 999, timestampMs: new Date(2025, 3, 11, 12).getTime(), vehicleId: 'v2' },
    { cost: -50, timestampMs: new Date(2025, 4, 1, 12).getTime(), vehicleId: 'v1' },
  ];
  const maint = [
    { cost: 924.37, timestampMs: new Date(2024, 0, 1, 12).getTime(), category: 'insurance' as const, vehicleId: 'v1' },
    { cost: 50, timestampMs: new Date(2025, 3, 20, 12).getTime(), category: 'tyres' as const, vehicleId: 'v1' },
    { cost: 300, timestampMs: new Date(2025, 8, 5, 12).getTime(), category: 'service' as const, vehicleId: 'v1' },
  ];

  it('aggregates by year newest-first and filters by vehicleId', () => {
    const years = computeOwnershipSpendByPeriod(fuel, maint, 'year', 'v1');
    expect(years).toEqual([
      {
        key: '2025',
        year: 2025,
        fuelTotal: 200,
        maintenanceTotal: 350,
        combinedTotal: 550,
        fuelSharePct: 36.4,
        maintenanceSharePct: 63.6,
      },
      {
        key: '2024',
        year: 2024,
        fuelTotal: 100,
        maintenanceTotal: 924.37,
        combinedTotal: 1024.37,
        fuelSharePct: 9.8,
        maintenanceSharePct: 90.2,
      },
    ]);
  });

  it('aggregates by quarter and month newest-first', () => {
    const quarters = computeOwnershipSpendByPeriod(fuel, maint, 'quarter', 'v1');
    expect(quarters.map((q) => q.key)).toEqual(['2025-Q3', '2025-Q2', '2024-Q1']);
    expect(quarters[1]).toMatchObject({
      year: 2025,
      quarter: 2,
      fuelTotal: 200,
      maintenanceTotal: 50,
      combinedTotal: 250,
    });

    const months = computeOwnershipSpendByPeriod(fuel, maint, 'month', 'v1');
    expect(months.map((m) => m.key)).toEqual(['2025-09', '2025-04', '2024-01']);
    expect(months[1]).toMatchObject({ year: 2025, month: 4, combinedTotal: 250 });
  });
});
