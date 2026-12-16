import { describe, it, expect, vi, beforeEach } from 'vitest';
import { buildTrendChartData, buildVehicleComparison, fetchVehicleComparison, windowStart } from '../stats';
import { getLifetimeStats } from '../../firebase/aggregationService';
import type { Log, Vehicle } from '../../utils/types';

vi.mock('../../firebase/aggregationService', () => ({ getLifetimeStats: vi.fn() }));

const stats = (totalCost: number, totalLitres: number, totalDistanceKm: number, logCount: number) =>
  ({ totalCost, totalLitres, totalDistanceKm, logCount });
const vehicle = (id: string) => ({ id, name: `Car ${id}` }) as Vehicle;

describe('windowStart', () => {
  it('is the first of the month, monthsBack - 1 months ago', () => {
    expect(windowStart(6, new Date(2026, 10, 17, 15))).toEqual(new Date(2026, 5, 1));
    expect(windowStart(1, new Date(2026, 0, 31))).toEqual(new Date(2026, 0, 1));
    expect(windowStart(6, new Date(2026, 1, 10))).toEqual(new Date(2025, 8, 1));
  });
});

describe('buildVehicleComparison', () => {
  it('computes L/100km, cost per litre and spend per vehicle with logs', () => {
    const rows = buildVehicleComparison([
      { vehicle: vehicle('a'), stats: stats(100, 50, 500, 5) },
      { vehicle: vehicle('b'), stats: stats(200, 80, 800, 8) },
      { vehicle: vehicle('c'), stats: stats(0, 0, 0, 0) },
    ]);
    expect(rows).toEqual([
      { vehicleId: 'a', name: 'Car a', avgL100km: 10, avgCostPerLitre: 2, totalSpend: 100 },
      { vehicleId: 'b', name: 'Car b', avgL100km: 10, avgCostPerLitre: 2.5, totalSpend: 200 },
    ]);
  });

  it('returns nothing to compare when fewer than two vehicles have logs', () => {
    expect(buildVehicleComparison([
      { vehicle: vehicle('a'), stats: stats(100, 50, 500, 5) },
      { vehicle: vehicle('b'), stats: stats(0, 0, 0, 0) },
    ])).toEqual([]);
  });

  it('avoids dividing by zero', () => {
    const rows = buildVehicleComparison([
      { vehicle: vehicle('a'), stats: stats(10, 0, 0, 1) },
      { vehicle: vehicle('b'), stats: stats(10, 0, 0, 1) },
    ]);
    expect(rows[0]).toMatchObject({ avgL100km: 0, avgCostPerLitre: 0 });
  });
});

describe('fetchVehicleComparison', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reads lifetime stats per vehicle', async () => {
    vi.mocked(getLifetimeStats).mockImplementation(async (_u, id) => (id === 'a' ? stats(100, 50, 500, 5) : stats(200, 80, 800, 8)));
    const rows = await fetchVehicleComparison('u1', [vehicle('a'), vehicle('b')]);
    expect(getLifetimeStats).toHaveBeenCalledWith('u1', 'a');
    expect(getLifetimeStats).toHaveBeenCalledWith('u1', 'b');
    expect(rows).toHaveLength(2);
  });

  it('does not query with a single vehicle', async () => {
    expect(await fetchVehicleComparison('u1', [vehicle('a')])).toEqual([]);
    expect(getLifetimeStats).not.toHaveBeenCalled();
  });
});

describe('buildTrendChartData', () => {
  const at = (ms: number) => ({ toDate: () => new Date(ms), toMillis: () => ms });
  const log = (
    ms: number,
    cost: number,
    distanceKm: number,
    fuelAmountLiters: number,
    extra: Partial<Log> = {},
  ) =>
    ({ id: String(ms), timestamp: at(ms), cost, distanceKm, fuelAmountLiters, ...extra }) as unknown as Log;

  it('sorts oldest first and derives price per litre', () => {
    const data = buildTrendChartData([log(2000, 60, 300, 30), log(1000, 50, 400, 25)]);
    expect(data.map(d => d.timestampValue)).toEqual([1000, 2000]);
    expect(data[0].fuelPrice).toBeCloseTo(2);
    expect(data[1].cost).toBe(60);
  });

  it('nulls out a zero cost', () => {
    expect(buildTrendChartData([log(1000, 0, 400, 25)])[0].cost).toBeNull();
  });

  it('is empty for no logs', () => {
    expect(buildTrendChartData([])).toEqual([]);
  });

  it('defaults efficiencyUnit to L/100km', () => {
    const [point] = buildTrendChartData([log(1000, 50, 400, 25)]);
    expect(point.efficiency).toBeCloseTo(6.25, 4);
  });

  it('computes efficiency in the requested unit while preserving mpg', () => {
    // 400 km on 25 L: 6.25 L/100km, 16 km/L
    const [l100] = buildTrendChartData([log(1000, 50, 400, 25)], 'L/100km');
    expect(l100.efficiency).toBeCloseTo(6.25, 4);
    expect(l100.mpg).toBeCloseTo((400 / 1.60934) / (25 / 4.54609), 4);

    const [mpgUs] = buildTrendChartData([log(1000, 50, 400, 25)], 'mpg_us');
    expect(mpgUs.efficiency).toBeCloseTo((400 / 1.60934) / (25 / 3.785411784), 4);

    const [kmL] = buildTrendChartData([log(1000, 50, 400, 25)], 'km/L');
    expect(kmL.efficiency).toBeCloseTo(16, 4);
  });

  it('accumulates partial fills into the closing full fill and sets partial points to null', () => {
    const partial = log(1000, 30, 200, 15, { vehicleId: 'v1', fillType: 'partial' });
    const closingFull = log(2000, 40, 300, 25, { vehicleId: 'v1', fillType: 'full' });
    const data = buildTrendChartData([closingFull, partial], 'L/100km');

    expect(data[0].mpg).toBeNull();
    expect(data[0].efficiency).toBeNull();
    // Effective interval: 500 km / 40 L = 8.0 L/100km
    expect(data[1].efficiency).toBeCloseTo(8.0, 4);
    expect(data[1].mpg).toBeCloseTo((500 / 1.60934) / (40 / 4.54609), 4);
  });

  it('sets mpg and efficiency to null on missedPrevious and taints open partial chains until a full fill', () => {
    const partial = log(1000, 20, 150, 10, { vehicleId: 'v1', fillType: 'partial' });
    const missedPartial = log(2000, 30, 200, 15, { vehicleId: 'v1', fillType: 'partial', missedPrevious: true });
    const taintedFull = log(3000, 40, 250, 20, { vehicleId: 'v1', fillType: 'full' });
    const cleanFull = log(4000, 50, 400, 25, { vehicleId: 'v1', fillType: 'full' });
    const data = buildTrendChartData([partial, missedPartial, taintedFull, cleanFull], 'km/L');

    expect(data[0].mpg).toBeNull();
    expect(data[0].efficiency).toBeNull();
    expect(data[1].mpg).toBeNull();
    expect(data[1].efficiency).toBeNull();
    // Tainted closing full fill cannot compute an exact interval
    expect(data[2].mpg).toBeNull();
    expect(data[2].efficiency).toBeNull();
    // Next full fill after clean full baseline computes normally: 400 / 25 = 16 km/L
    expect(data[3].efficiency).toBeCloseTo(16, 4);
    expect(data[3].mpg).not.toBeNull();
  });
});
