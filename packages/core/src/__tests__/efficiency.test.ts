import { describe, it, expect } from 'vitest';
import {
  mpgUK, mpgUS, kmPerLitre, litresPer100km, pricePerLitre, costPerKm, costPerMile,
  distanceFromOdometer, computeLogEfficiencies, aggregateIntervalEfficiency,
  LITRES_PER_UK_GALLON, LITRES_PER_US_GALLON,
  type IntervalLogInput,
} from '../index.js';

describe('efficiency', () => {
  it('computes the standard metrics', () => {
    expect(kmPerLitre(500, 40)).toBe(12.5);
    expect(litresPer100km(500, 40)).toBe(8);
    expect(pricePerLitre(60, 40)).toBe(1.5);
    expect(costPerKm(60, 500)).toBeCloseTo(0.12);
    expect(costPerMile(10, 100)).toBeCloseTo(0.1609, 4);
    // 500 km on 40 L ≈ 35.31 MPG (UK) and ≈ 29.40 MPG (US)
    expect(mpgUK(500, 40)).toBeCloseTo(35.31, 2);
    expect(mpgUS(500, 40)).toBeCloseTo(29.40, 2);
    expect(mpgUS(500, 40)! / mpgUK(500, 40)!).toBeCloseTo(
      LITRES_PER_US_GALLON / LITRES_PER_UK_GALLON,
      10,
    );
  });

  it('returns null for zero, negative, missing or non-finite input', () => {
    for (const fn of [mpgUK, mpgUS, kmPerLitre, litresPer100km, pricePerLitre, costPerKm, costPerMile]) {
      expect(fn(0, 10)).toBeNull();
      expect(fn(10, 0)).toBeNull();
      expect(fn(-1, 10)).toBeNull();
      expect(fn(Number.NaN, 10)).toBeNull();
      expect(fn(10, Number.POSITIVE_INFINITY)).toBeNull();
      expect(fn(undefined as unknown as number, 10)).toBeNull();
    }
  });

  it('kmPerLitre and litresPer100km are reciprocal (×100)', () => {
    for (const [d, l] of [[123.4, 9.8], [812, 61.2], [1, 1]]) {
      expect(kmPerLitre(d, l)! * litresPer100km(d, l)!).toBeCloseTo(100, 10);
    }
  });
});

describe('distanceFromOdometer', () => {
  it('returns the increase between readings', () => {
    expect(distanceFromOdometer(12500, 12000)).toBe(500);
  });

  it('rejects readings that do not increase', () => {
    expect(distanceFromOdometer(12000, 12000)).toBeNull();
    expect(distanceFromOdometer(11000, 12000)).toBeNull();
  });

  it('rejects negative or non-finite readings', () => {
    expect(distanceFromOdometer(-1, 0)).toBeNull();
    expect(distanceFromOdometer(100, -5)).toBeNull();
    expect(distanceFromOdometer(Number.NaN, 0)).toBeNull();
  });
});

describe('computeLogEfficiencies', () => {
  it('computes full-to-full intervals across partial fills regardless of input order', () => {
    const logs: IntervalLogInput[] = [
      { id: 'l3', at: 300, vehicleId: 'v1', distanceKm: 300, fuelAmountLiters: 25, fillType: 'full' },
      { id: 'l1', at: 100, vehicleId: 'v1', distanceKm: 500, fuelAmountLiters: 40 }, // legacy omitted fillType -> full
      { id: 'l2', at: 200, vehicleId: 'v1', distanceKm: 200, fuelAmountLiters: 15, fillType: 'partial' },
      { id: 'l4', at: 400, vehicleId: 'v1', distanceKm: 120, fuelAmountLiters: 10, fillType: 'partial' }, // trailing partial
    ];

    const map = computeLogEfficiencies(logs);
    expect(map.get('l1')).toMatchObject({ effectiveDistanceKm: 500, effectiveLitres: 40, kmPerLitre: 12.5, litresPer100km: 8 });
    expect(map.get('l2')).toBeNull();
    expect(map.get('l3')).toMatchObject({ effectiveDistanceKm: 500, effectiveLitres: 40, kmPerLitre: 12.5 });
    expect(map.get('l4')).toBeNull();
  });

  it('resets partial accumulator on missedPrevious full fill and establishes a clean baseline', () => {
    const logs: IntervalLogInput[] = [
      { id: 'l1', at: 100, vehicleId: 'v1', distanceKm: 200, fuelAmountLiters: 15, fillType: 'partial' },
      { id: 'l2', at: 200, vehicleId: 'v1', distanceKm: 300, fuelAmountLiters: 25, fillType: 'full', missedPrevious: true },
      { id: 'l3', at: 300, vehicleId: 'v1', distanceKm: 400, fuelAmountLiters: 32, fillType: 'full' },
    ];

    const map = computeLogEfficiencies(logs);
    expect(map.get('l1')).toBeNull();
    expect(map.get('l2')).toBeNull();
    expect(map.get('l3')).toMatchObject({ effectiveDistanceKm: 400, effectiveLitres: 32, kmPerLitre: 12.5 });
  });

  it('taints open chains after missedPrevious partial until a full fill restores baseline', () => {
    const logs: IntervalLogInput[] = [
      { id: 'l1', at: 100, vehicleId: 'v1', distanceKm: 200, fuelAmountLiters: 15, fillType: 'partial' },
      { id: 'l2', at: 200, vehicleId: 'v1', distanceKm: 150, fuelAmountLiters: 12, fillType: 'partial', missedPrevious: true },
      { id: 'l3', at: 300, vehicleId: 'v1', distanceKm: 100, fuelAmountLiters: 8, fillType: 'partial' },
      { id: 'l4', at: 400, vehicleId: 'v1', distanceKm: 300, fuelAmountLiters: 24, fillType: 'full' },
      { id: 'l5', at: 500, vehicleId: 'v1', distanceKm: 450, fuelAmountLiters: 36, fillType: 'full' },
    ];

    const map = computeLogEfficiencies(logs);
    expect(map.get('l1')).toBeNull();
    expect(map.get('l2')).toBeNull();
    expect(map.get('l3')).toBeNull();
    expect(map.get('l4')).toBeNull();
    expect(map.get('l5')).toMatchObject({ effectiveDistanceKm: 450, effectiveLitres: 36, kmPerLitre: 12.5 });
  });

  it('isolates vehicles including unassigned logs and handles deterministic same-timestamp tie-breaking', () => {
    const logs: IntervalLogInput[] = [
      { id: 'b', at: 100, distanceKm: 300, fuelAmountLiters: 25, fillType: 'full' },
      { id: 'a', at: 100, distanceKm: 200, fuelAmountLiters: 15, fillType: 'partial' },
      { id: 'v2-1', at: 100, vehicleId: 'v2', distanceKm: 400, fuelAmountLiters: 30, fillType: 'partial' },
      { id: 'v2-2', at: 200, vehicleId: 'v2', distanceKm: 100, fuelAmountLiters: 10, fillType: 'full' },
    ];

    const map = computeLogEfficiencies(logs);
    // Unassigned group: 'a' sorts before 'b', so 'a' partial accumulates into 'b' full
    expect(map.get('a')).toBeNull();
    expect(map.get('b')).toMatchObject({ effectiveDistanceKm: 500, effectiveLitres: 40 });
    // Vehicle v2: 'v2-1' partial + 'v2-2' full -> (500, 40)
    expect(map.get('v2-1')).toBeNull();
    expect(map.get('v2-2')).toMatchObject({ effectiveDistanceKm: 500, effectiveLitres: 40 });
  });

  it('returns null for a full fill with non-positive distance or fuel and does not leak into next fill', () => {
    const logs: IntervalLogInput[] = [
      { id: 'l1', at: 100, vehicleId: 'v1', distanceKm: 0, fuelAmountLiters: 35, fillType: 'full' },
      { id: 'l2', at: 200, vehicleId: 'v1', distanceKm: 400, fuelAmountLiters: 32, fillType: 'full' },
    ];
    const map = computeLogEfficiencies(logs);
    expect(map.get('l1')).toBeNull();
    expect(map.get('l2')).toMatchObject({ effectiveDistanceKm: 400, effectiveLitres: 32 });
  });

  it('taints open partial chain when a partial fill has invalid distance or non-positive fuel', () => {
    const logs: IntervalLogInput[] = [
      { id: 'p1', at: 100, vehicleId: 'v1', distanceKm: 200, fuelAmountLiters: 15, fillType: 'partial' },
      { id: 'p2', at: 200, vehicleId: 'v1', distanceKm: 150, fuelAmountLiters: 0, fillType: 'partial' },
      { id: 'f1', at: 300, vehicleId: 'v1', distanceKm: 100, fuelAmountLiters: 10, fillType: 'full' },
      { id: 'p3', at: 400, vehicleId: 'v1', distanceKm: -50, fuelAmountLiters: 10, fillType: 'partial' },
      { id: 'f2', at: 500, vehicleId: 'v1', distanceKm: 300, fuelAmountLiters: 24, fillType: 'full' },
      { id: 'f3', at: 600, vehicleId: 'v1', distanceKm: 400, fuelAmountLiters: 32, fillType: 'full' },
    ];
    const map = computeLogEfficiencies(logs);
    expect(map.get('p1')).toBeNull();
    expect(map.get('p2')).toBeNull();
    expect(map.get('f1')).toBeNull();
    expect(map.get('p3')).toBeNull();
    expect(map.get('f2')).toBeNull();
    expect(map.get('f3')).toMatchObject({ effectiveDistanceKm: 400, effectiveLitres: 32, kmPerLitre: 12.5 });
  });

  it('rejects closing full fills with non-positive fuel or negative/NaN distance and resets accumulator', () => {
    const logs: IntervalLogInput[] = [
      { id: 'p1', at: 100, vehicleId: 'v1', distanceKm: 400, fuelAmountLiters: 30, fillType: 'partial' },
      { id: 'f1', at: 200, vehicleId: 'v1', distanceKm: 0, fuelAmountLiters: 0, fillType: 'full' },
      { id: 'p2', at: 300, vehicleId: 'v1', distanceKm: 200, fuelAmountLiters: 15, fillType: 'partial' },
      { id: 'f2', at: 400, vehicleId: 'v1', distanceKm: -10, fuelAmountLiters: 20, fillType: 'full' },
      { id: 'p3', at: 500, vehicleId: 'v1', distanceKm: 200, fuelAmountLiters: 15, fillType: 'partial' },
      { id: 'f3', at: 600, vehicleId: 'v1', distanceKm: Number.NaN, fuelAmountLiters: 20, fillType: 'full' },
      { id: 'f4', at: 700, vehicleId: 'v1', distanceKm: 300, fuelAmountLiters: 24, fillType: 'full' },
      { id: 'p4', at: 800, vehicleId: 'v1', distanceKm: 250, fuelAmountLiters: 20, fillType: 'partial' },
      { id: 'f5', at: 900, vehicleId: 'v1', distanceKm: 0, fuelAmountLiters: 5, fillType: 'full' },
    ];
    const map = computeLogEfficiencies(logs);
    expect(map.get('f1')).toBeNull();
    expect(map.get('f2')).toBeNull();
    expect(map.get('f3')).toBeNull();
    expect(map.get('f4')).toMatchObject({ effectiveDistanceKm: 300, effectiveLitres: 24, kmPerLitre: 12.5 });
    expect(map.get('f5')).toMatchObject({ effectiveDistanceKm: 250, effectiveLitres: 25, kmPerLitre: 10 });
  });
});

describe('aggregateIntervalEfficiency', () => {
  it('returns zero totals and null metrics when there are no valid full-to-full intervals', () => {
    expect(aggregateIntervalEfficiency([])).toEqual({
      totalEffectiveDistanceKm: 0,
      totalEffectiveLitres: 0,
      kmPerLitre: null,
      litresPer100km: null,
      mpgUK: null,
      mpgUS: null,
    });

    expect(aggregateIntervalEfficiency([
      { id: 'p1', at: 100, distanceKm: 200, fuelAmountLiters: 15, fillType: 'partial' },
      { id: 'm1', at: 200, distanceKm: 300, fuelAmountLiters: 25, fillType: 'full', missedPrevious: true },
    ])).toEqual({
      totalEffectiveDistanceKm: 0,
      totalEffectiveLitres: 0,
      kmPerLitre: null,
      litresPer100km: null,
      mpgUK: null,
      mpgUS: null,
    });
  });

  it('aggregates across valid intervals while excluding trailing partial fills', () => {
    const agg = aggregateIntervalEfficiency([
      { id: 'l1', at: 100, vehicleId: 'v1', distanceKm: 500, fuelAmountLiters: 40, fillType: 'full' },
      { id: 'l2', at: 200, vehicleId: 'v1', distanceKm: 200, fuelAmountLiters: 15, fillType: 'partial' },
      { id: 'l3', at: 300, vehicleId: 'v1', distanceKm: 300, fuelAmountLiters: 25, fillType: 'full' },
      { id: 'l4', at: 400, vehicleId: 'v1', distanceKm: 999, fuelAmountLiters: 5, fillType: 'partial' },
    ]);

    expect(agg.totalEffectiveDistanceKm).toBe(1000);
    expect(agg.totalEffectiveLitres).toBe(80);
    expect(agg.kmPerLitre).toBe(12.5);
    expect(agg.litresPer100km).toBe(8);
    expect(agg.mpgUK).toBeCloseTo(mpgUK(1000, 80)!, 10);
    expect(agg.mpgUS).toBeCloseTo(mpgUS(1000, 80)!, 10);
  });
});
