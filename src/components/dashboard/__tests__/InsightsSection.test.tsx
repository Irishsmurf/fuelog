import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { efficiencyForUnit } from '@fuelog/core';
import InsightsSection from '../InsightsSection';
import type { Log, Station, Vehicle } from '../../../utils/types';

const mockT = vi.fn((key: string, opts?: Record<string, unknown>) => {
  if (!opts) return key;
  const serialized = Object.entries(opts)
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(',');
  return serialized ? `${key}(${serialized})` : key;
});

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockT }),
}));

const makeTs = (iso: string) =>
  ({
    toDate: () => new Date(iso),
    toMillis: () => new Date(iso).getTime(),
  }) as unknown as Log['timestamp'];

const makeLog = (
  id: string,
  iso: string,
  overrides: Partial<Log> = {},
): Log =>
  ({
    id,
    userId: 'u1',
    timestamp: makeTs(iso),
    cost: 60,
    distanceKm: 500,
    fuelAmountLiters: 40,
    fillType: 'full',
    ...overrides,
  }) as unknown as Log;

const makeVehicle = (id: string, name: string, isArchived = false): Vehicle =>
  ({
    id,
    userId: 'u1',
    name,
    make: 'VW',
    model: 'Polo',
    year: '2022',
    fuelType: 'Petrol',
    isDefault: id === 'v1',
    isArchived,
  }) as unknown as Vehicle;

const makeStation = (id: string, name: string, brand?: string): Station =>
  ({
    id,
    osmId: `node/${id}`,
    name,
    brand,
    latitude: 53.35,
    longitude: -6.26,
    logCount: 2,
  }) as unknown as Station;

describe('InsightsSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('Spend Forecast & Budget Pace', () => {
    const forecastLogs = [
      makeLog('l1', '2026-12-03T10:00:00Z', { cost: 50 }),
      makeLog('l2', '2026-12-08T10:00:00Z', { cost: 50 }),
      makeLog('l3', '2026-12-13T10:00:00Z', { cost: 50 }),
    ];
    // mtdSpend = 150 on day 15 of 31 -> 10/day -> projectedTotal = 150 + 10*16 = 310.00

    it('renders no_budget status and omits progress bar when monthlyBudget is unset', () => {
      render(
        <InsightsSection
          logs={forecastLogs}
          vehicles={[]}
          stations={[]}
          homeCurrency="EUR"
          monthlyBudget={null}
          currencySymbol="€"
          efficiencyUnit="L/100km"
          efficiencyLabel="L/100km"
        />,
      );

      expect(screen.getByText('€310.00')).toBeInTheDocument();
      expect(screen.getByText('dashboard.insights.status_no_budget')).toBeInTheDocument();
      expect(
        screen.getByText('dashboard.insights.mtdProgress(mtd=€150.00,day=15,days=31)'),
      ).toBeInTheDocument();
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    it('renders emerald on_track status and bar when projected spend is under 80% of budget', () => {
      render(
        <InsightsSection
          logs={forecastLogs}
          vehicles={[]}
          stations={[]}
          homeCurrency="EUR"
          monthlyBudget={500}
          currencySymbol="€"
          efficiencyUnit="L/100km"
          efficiencyLabel="L/100km"
        />,
      );

      const pill = screen.getByText('dashboard.insights.status_on_track');
      expect(pill).toHaveClass('text-emerald-700', 'dark:text-emerald-400');

      const bar = screen.getByRole('progressbar');
      expect(bar).toHaveAttribute('aria-valuenow', '62');
      expect(bar.firstElementChild).toHaveClass('bg-emerald-600');
      expect(bar.firstElementChild).toHaveStyle({ width: '62%' });
      expect(
        screen.getByText('dashboard.insights.budgetRatio(percent=62,budget=€500.00)'),
      ).toBeInTheDocument();
    });

    it('renders amber caution status and bar when projected spend is 80%-99% of budget', () => {
      render(
        <InsightsSection
          logs={forecastLogs}
          vehicles={[]}
          stations={[]}
          homeCurrency="EUR"
          monthlyBudget={350}
          currencySymbol="€"
          efficiencyUnit="L/100km"
          efficiencyLabel="L/100km"
        />,
      );

      const pill = screen.getByText('dashboard.insights.status_caution');
      expect(pill).toHaveClass('text-amber-700', 'dark:text-brand-primary');

      const bar = screen.getByRole('progressbar');
      expect(bar).toHaveAttribute('aria-valuenow', '89');
      expect(bar.firstElementChild).toHaveClass('bg-amber-600');
      expect(bar.firstElementChild).toHaveStyle({ width: '89%' });
    });

    it('renders red over_pace status and clamps progress bar width to 100%', () => {
      render(
        <InsightsSection
          logs={forecastLogs}
          vehicles={[]}
          stations={[]}
          homeCurrency="EUR"
          monthlyBudget={200}
          currencySymbol="€"
          efficiencyUnit="L/100km"
          efficiencyLabel="L/100km"
        />,
      );

      const pill = screen.getByText('dashboard.insights.status_over_pace');
      expect(pill).toHaveClass('text-red-700', 'dark:text-red-400');

      const bar = screen.getByRole('progressbar');
      expect(bar).toHaveAttribute('aria-valuenow', '100');
      expect(bar.firstElementChild).toHaveClass('bg-red-600');
      expect(bar.firstElementChild).toHaveStyle({ width: '100%' });
      expect(
        screen.getByText('dashboard.insights.budgetRatio(percent=155,budget=€200.00)'),
      ).toBeInTheDocument();
    });
  });

  describe('Next Fill-Up Predictor', () => {
    it('shows dueInDays, overdueDays, estimated fill cost, and /?vehicleId= CTA links', () => {
      const vehicles = [
        makeVehicle('v1', 'Polo'),
        makeVehicle('v2', 'Golf'),
        makeVehicle('v3', 'Civic'),
      ];
      const logs = [
        // v3: 10d cadence, last fill Dec 2 -> predicted Dec 12 -> 3d overdue
        makeLog('c1', '2026-11-12T12:00:00Z', { vehicleId: 'v3', cost: 48 }),
        makeLog('c2', '2026-11-22T12:00:00Z', { vehicleId: 'v3', cost: 50 }),
        makeLog('c3', '2026-12-02T12:00:00Z', { vehicleId: 'v3', cost: 52 }),
        // v1: 7d cadence, last fill Dec 15 -> predicted Dec 22 -> due in 7d
        makeLog('p1', '2026-12-01T12:00:00Z', { vehicleId: 'v1', cost: 60 }),
        makeLog('p2', '2026-12-08T12:00:00Z', { vehicleId: 'v1', cost: 60 }),
        makeLog('p3', '2026-12-15T12:00:00Z', { vehicleId: 'v1', cost: 60 }),
        // v2: 7d cadence, last fill Dec 17? Wait: use Dec 19+ wouldn't be <= now, so use 14d cadence -> Dec 25
        makeLog('g1', '2026-11-17T12:00:00Z', { vehicleId: 'v2', cost: 70 }),
        makeLog('g2', '2026-12-01T12:00:00Z', { vehicleId: 'v2', cost: 70 }),
        makeLog('g3', '2026-12-15T12:00:00Z', { vehicleId: 'v2', cost: 70 }),
      ];

      render(
        <InsightsSection
          logs={logs}
          vehicles={vehicles}
          stations={[]}
          homeCurrency="EUR"
          currencySymbol="€"
          efficiencyUnit="L/100km"
          efficiencyLabel="L/100km"
        />,
      );

      // Top 2 soonest predictions render: Civic (overdue) and Polo (due in 7 days). Golf is capped out.
      expect(screen.getByText('Civic')).toBeInTheDocument();
      expect(screen.getByText('Polo')).toBeInTheDocument();
      expect(screen.queryByText('Golf')).not.toBeInTheDocument();

      expect(screen.getByText('dashboard.insights.overdueDays(days=3)')).toBeInTheDocument();
      expect(screen.getByText('dashboard.insights.dueInDays(days=7)')).toBeInTheDocument();
      expect(screen.getByText('dashboard.insights.estFillCost(amount=€50)')).toBeInTheDocument();
      expect(screen.getByText('dashboard.insights.estFillCost(amount=€60)')).toBeInTheDocument();

      expect(
        screen.getByRole('link', { name: 'dashboard.insights.logFillNow — Civic' }),
      ).toHaveAttribute('href', '/?vehicleId=v3');
      expect(
        screen.getByRole('link', { name: 'dashboard.insights.logFillNow — Polo' }),
      ).toHaveAttribute('href', '/?vehicleId=v1');
    });

    it('renders dueToday when predicted fill-up is within 0.5 days and works inside MemoryRouter', () => {
      const vehicles = [makeVehicle('v1', 'Polo')];
      const logs = [
        makeLog('p1', '2026-11-15T12:00:00Z', { vehicleId: 'v1', cost: 55 }),
        makeLog('p2', '2026-11-25T12:00:00Z', { vehicleId: 'v1', cost: 55 }),
        makeLog('p3', '2026-12-05T12:00:00Z', { vehicleId: 'v1', cost: 55 }),
      ];

      render(
        <MemoryRouter>
          <InsightsSection
            logs={logs}
            vehicles={vehicles}
            stations={[]}
            homeCurrency="EUR"
            currencySymbol="€"
            efficiencyUnit="L/100km"
            efficiencyLabel="L/100km"
          />
        </MemoryRouter>,
      );

      expect(screen.getByText('dashboard.insights.dueToday')).toBeInTheDocument();
      expect(
        screen.getByRole('link', { name: 'dashboard.insights.logFillNow — Polo' }),
      ).toHaveAttribute(
        'href',
        '/?vehicleId=v1',
      );
    });
  });

  describe('Efficiency Anomaly Alert', () => {
    const vehicles = [makeVehicle('v1', 'Polo')];
    const anomalyLogs = [
      makeLog('a1', '2026-11-01T10:00:00Z', { vehicleId: 'v1', distanceKm: 600, fuelAmountLiters: 40 }),
      makeLog('a2', '2026-11-10T10:00:00Z', { vehicleId: 'v1', distanceKm: 610, fuelAmountLiters: 40 }),
      makeLog('a3', '2026-11-20T10:00:00Z', { vehicleId: 'v1', distanceKm: 590, fuelAmountLiters: 40 }),
      makeLog('a4', '2026-12-01T10:00:00Z', { vehicleId: 'v1', distanceKm: 600, fuelAmountLiters: 40 }),
      makeLog('a5', '2026-12-10T10:00:00Z', { vehicleId: 'v1', distanceKm: 400, fuelAmountLiters: 40 }),
    ];

    it('is omitted when there are no anomalies', () => {
      render(
        <InsightsSection
          logs={anomalyLogs.slice(0, 4)}
          vehicles={vehicles}
          stations={[]}
          homeCurrency="EUR"
          currencySymbol="€"
          efficiencyUnit="L/100km"
          efficiencyLabel="L/100km"
        />,
      );

      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      expect(screen.queryByText('dashboard.insights.efficiencyDrop')).not.toBeInTheDocument();
    });

    it('converts anomaly baseline and recent efficiency to mpg_uk', () => {
      render(
        <InsightsSection
          logs={anomalyLogs}
          vehicles={vehicles}
          stations={[]}
          homeCurrency="EUR"
          currencySymbol="€"
          efficiencyUnit="mpg_uk"
          efficiencyLabel="MPG (UK)"
        />,
      );

      const expectedBaseline = efficiencyForUnit(15, 1, 'mpg_uk')!.toFixed(1);
      const expectedRecent = efficiencyForUnit(10, 1, 'mpg_uk')!.toFixed(1);

      expect(screen.getByRole('status')).toBeInTheDocument();
      expect(screen.getByText('dashboard.insights.efficiencyDrop')).toBeInTheDocument();
      expect(
        screen.getByText(
          `dashboard.insights.efficiencyDropSummary(vehicle=Polo,percent=33,recent=${expectedRecent},baseline=${expectedBaseline},unit=MPG (UK))`,
        ),
      ).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'dashboard.insights.reviewHistory' })).toHaveAttribute(
        'href',
        '/history',
      );
    });

    it('converts anomaly baseline and recent efficiency to L/100km', () => {
      render(
        <InsightsSection
          logs={anomalyLogs}
          vehicles={vehicles}
          stations={[]}
          homeCurrency="EUR"
          currencySymbol="€"
          efficiencyUnit="L/100km"
          efficiencyLabel="L/100km"
        />,
      );

      const expectedBaseline = efficiencyForUnit(15, 1, 'L/100km')!.toFixed(1);
      const expectedRecent = efficiencyForUnit(10, 1, 'L/100km')!.toFixed(1);

      expect(
        screen.getByText(
          `dashboard.insights.efficiencyDropSummary(vehicle=Polo,percent=33,recent=${expectedRecent},baseline=${expectedBaseline},unit=L/100km)`,
        ),
      ).toBeInTheDocument();
    });
  });

  describe('Best-Value Station Coach', () => {
    it('isolates calculations to homeCurrency and links to /history?stationId=...', () => {
      const stations = [
        makeStation('st-cheap', 'Circle K M50', 'Circle K'),
        makeStation('st-exp', 'Expensive Forecourt', 'Shell'),
        makeStation('st-usd', 'US Highway Stop', 'Chevron'),
      ];
      const logs = [
        // Foreign USD logs that must be ignored under homeCurrency='EUR'
        makeLog('u1', '2026-12-01T10:00:00Z', {
          stationId: 'st-usd',
          cost: 20,
          fuelAmountLiters: 40,
          homeCurrency: 'USD',
        }),
        makeLog('u2', '2026-12-05T10:00:00Z', {
          stationId: 'st-usd',
          cost: 20,
          fuelAmountLiters: 40,
          homeCurrency: 'USD',
        }),
        // EUR logs: st-cheap = 1.500/L, st-exp = 2.000/L, overall = 1.750/L
        makeLog('e1', '2026-12-02T10:00:00Z', {
          stationId: 'st-cheap',
          cost: 60,
          fuelAmountLiters: 40,
          homeCurrency: 'EUR',
        }),
        makeLog('e2', '2026-12-06T10:00:00Z', {
          stationId: 'st-cheap',
          cost: 60,
          fuelAmountLiters: 40,
          homeCurrency: 'EUR',
        }),
        makeLog('e3', '2026-12-04T10:00:00Z', {
          stationId: 'st-exp',
          cost: 80,
          fuelAmountLiters: 40,
          homeCurrency: 'EUR',
        }),
        makeLog('e4', '2026-12-09T10:00:00Z', {
          stationId: 'st-exp',
          cost: 80,
          fuelAmountLiters: 40,
          homeCurrency: 'EUR',
        }),
      ];

      render(
        <InsightsSection
          logs={logs}
          vehicles={[]}
          stations={stations}
          homeCurrency="EUR"
          currencySymbol="€"
          efficiencyUnit="L/100km"
          efficiencyLabel="L/100km"
        />,
      );

      expect(screen.getByText('dashboard.insights.bestStation')).toBeInTheDocument();
      expect(screen.getByText('Circle K M50')).toBeInTheDocument();
      expect(screen.queryByText('US Highway Stop')).not.toBeInTheDocument();
      expect(
        screen.getByText('dashboard.insights.stationVsAvg(avg=€1.500,visits=2,overall=€1.750)'),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('link', { name: 'dashboard.insights.viewStationLogs' }),
      ).toHaveAttribute('href', '/history?stationId=st-cheap');
    });

    it('falls back to /places when best-value group is a brand without stationId and skips malformed logs', () => {
      const logs = [
        makeLog('b1', '2026-12-02T10:00:00Z', { brand: 'Circle K', cost: 60, fuelAmountLiters: 40 }),
        makeLog('b2', '2026-12-06T10:00:00Z', { brand: 'Circle-K', cost: 60, fuelAmountLiters: 40 }),
        makeLog('b3', '2026-12-04T10:00:00Z', { brand: 'Esso', cost: 80, fuelAmountLiters: 40 }),
        makeLog('b4', '2026-12-09T10:00:00Z', { brand: 'Esso', cost: 80, fuelAmountLiters: 40 }),
        // Malformed log (invalid timestamp & NaN cost) safely ignored
        {
          id: 'bad',
          userId: 'u1',
          timestamp: null,
          cost: Number.NaN,
          distanceKm: 100,
          fuelAmountLiters: 10,
        } as unknown as Log,
      ];

      render(
        <InsightsSection
          logs={logs}
          vehicles={[]}
          stations={[]}
          homeCurrency="EUR"
          currencySymbol="€"
          efficiencyUnit="L/100km"
          efficiencyLabel="L/100km"
        />,
      );

      expect(screen.getByText('Circle K')).toBeInTheDocument();
      expect(
        screen.getByRole('link', { name: 'dashboard.insights.viewStationLogs' }),
      ).toHaveAttribute('href', '/places');
    });

    it('defensively handles malformed null vehicle/station names and non-string log fields', () => {
      const vehicles = [makeVehicle('v-null', null as unknown as string)];
      const stations = [makeStation('st-null', null as unknown as string, null as unknown as string)];
      const logs = [
        makeLog('m1', '2026-11-15T12:00:00Z', { vehicleId: 'v-null', cost: 55 }),
        makeLog('m2', '2026-11-25T12:00:00Z', { vehicleId: 'v-null', cost: 55 }),
        makeLog('m3', '2026-12-05T12:00:00Z', { vehicleId: 'v-null', cost: 55 }),
        makeLog('m4', '2026-12-06T12:00:00Z', {
          vehicleId: 123 as unknown as string,
          stationId: 456 as unknown as string,
          brand: null as unknown as string,
          homeCurrency: 99 as unknown as string,
        }),
      ];

      render(
        <InsightsSection
          logs={logs}
          vehicles={vehicles}
          stations={stations}
          homeCurrency="EUR"
          currencySymbol="€"
          efficiencyUnit="L/100km"
          efficiencyLabel="L/100km"
        />,
      );

      expect(screen.getByText('v-null')).toBeInTheDocument();
      expect(
        screen.getByRole('link', { name: 'dashboard.insights.logFillNow — v-null' }),
      ).toHaveAttribute('href', '/?vehicleId=v-null');
    });
  });
});
