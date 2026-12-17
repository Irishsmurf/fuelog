import type { ReactNode } from 'react';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Timestamp } from 'firebase/firestore';
import DashboardPage from './DashboardPage';
import TcoAndMaintenanceCard from '../components/dashboard/TcoAndMaintenanceCard';
import TrendCharts from '../components/dashboard/TrendCharts';
import VehicleComparisonChart from '../components/dashboard/VehicleComparisonChart';
import { fetchLogsSince } from '../data/logs';
import { fetchMaintenanceLogs } from '../data/maintenance';
import { fetchVehicles } from '../data/vehicles';
import { fetchUserStations } from '../firebase/firestoreService';
import { DAYS_PER_YEAR, type DistanceUnit, type EfficiencyUnit } from '@fuelog/core';
import type { Log, MaintenanceLog, Vehicle } from '../utils/types';

const mockT = (key: string, opts?: Record<string, unknown>) => {
  if (opts && 'defaultValue' in opts) return opts.defaultValue as string;
  return key;
};

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockT }),
}));

const mockUser = { uid: 'user-1' };
let mockProfile: {
  homeCurrency: string;
  efficiencyUnit?: EfficiencyUnit;
  distanceUnit?: DistanceUnit;
  monthlyBudget?: number;
} = { homeCurrency: 'EUR' };

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: mockUser, profile: mockProfile }),
}));

vi.mock('../context/ThemeContext', () => ({
  useTheme: () => ({ theme: 'light' }),
}));

const mockGetLifetimeStats = vi.fn().mockResolvedValue({ totalCost: 0, totalLitres: 0, totalDistanceKm: 0, logCount: 0 });
vi.mock('../firebase/aggregationService', () => ({
  getLifetimeStats: (...args: unknown[]) => mockGetLifetimeStats(...args),
}));

vi.mock('../firebase/config', () => ({ db: {} }));

vi.mock('../firebase/firestoreService', () => ({
  fetchUserStations: vi.fn().mockResolvedValue([]),
}));

// The page reads through the data layer; mock its query functions.
vi.mock('../data/logs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../data/logs')>();
  return { ...actual, fetchLogsSince: vi.fn() };
});
vi.mock('../data/vehicles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../data/vehicles')>();
  return { ...actual, fetchVehicles: vi.fn() };
});
vi.mock('../data/maintenance', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../data/maintenance')>();
  return { ...actual, fetchMaintenanceLogs: vi.fn() };
});

vi.mock('recharts', () => ({
  BarChart: ({ children, data }: { children?: ReactNode; data?: unknown[] }) => (
    <div data-testid="bar-chart" data-points={JSON.stringify(data)}>
      {children}
    </div>
  ),
  Bar: ({ name, dataKey }: { name?: string; dataKey?: string }) => (
    <div data-testid={`bar-${dataKey ?? 'unknown'}`} data-name={name} />
  ),
  LineChart: ({ children, data }: { children?: ReactNode; data?: unknown[] }) => (
    <div data-testid="line-chart" data-points={JSON.stringify(data)}>
      {children}
    </div>
  ),
  Line: ({ name, dataKey }: { name?: string; dataKey?: string }) => (
    <div data-testid={`line-${dataKey ?? 'unknown'}`} data-name={name} />
  ),
  XAxis: () => <div />,
  YAxis: ({ label }: { label?: { value?: string } }) => (
    <div data-testid="y-axis" data-label={label?.value} />
  ),
  CartesianGrid: () => <div />,
  Tooltip: () => <div />,
  Legend: () => <div />,
  ResponsiveContainer: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

const log = (id: string, cost: number, distanceKm: number, fuelAmountLiters: number) => ({
  id, userId: 'user-1', timestamp: Timestamp.fromDate(new Date()), cost, distanceKm, fuelAmountLiters,
}) as unknown as Log;

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><DashboardPage /></QueryClientProvider>);
}

describe('DashboardPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockProfile = { homeCurrency: 'EUR' };
    mockGetLifetimeStats.mockResolvedValue({ totalCost: 0, totalLitres: 0, totalDistanceKm: 0, logCount: 0 });
    vi.mocked(fetchVehicles).mockResolvedValue([]);
    vi.mocked(fetchLogsSince).mockResolvedValue([]);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([]);
    vi.mocked(fetchUserStations).mockResolvedValue([]);
  });

  it('renders the empty state when the user has no logs', async () => {
    renderPage();

    await waitFor(() => expect(screen.getByText('No fuel logs yet')).toBeInTheDocument());
    expect(screen.queryByText(/Failed to load/)).not.toBeInTheDocument();
  });

  it('reads the last six months of logs for the user', async () => {
    renderPage();
    await waitFor(() => expect(fetchLogsSince).toHaveBeenCalled());
    const [uid, since, vehicleId] = vi.mocked(fetchLogsSince).mock.calls[0];
    expect(uid).toBe('user-1');
    const now = new Date();
    expect(since).toEqual(new Date(now.getFullYear(), now.getMonth() - 5, 1));
    expect(vehicleId).toBeUndefined();
  });

  it('shows accurate current-month cost, litres, and avg price/litre cards', async () => {
    vi.mocked(fetchLogsSince).mockResolvedValue([log('log1', 50, 400, 25), log('log2', 30, 200, 15)]);

    renderPage();

    await waitFor(() => expect(screen.getByText('€80.00')).toBeInTheDocument());
    expect(screen.getByText('40.0L')).toBeInTheDocument();
    // avg price/litre = 80 / 40 = 2.000
    expect(screen.getByText('€2.000')).toBeInTheDocument();
  });

  it('shows an error banner when fetching logs fails', async () => {
    vi.mocked(fetchLogsSince).mockRejectedValue(new Error('Firestore error'));

    renderPage();

    await waitFor(() => expect(screen.getByText('Failed to load dashboard data. Please try again.')).toBeInTheDocument());
  });

  it('shows an error banner when fetching vehicles fails', async () => {
    vi.mocked(fetchVehicles).mockRejectedValue(new Error('Firestore error'));

    renderPage();

    await waitFor(() => expect(screen.getByText('Failed to load dashboard data. Please try again.')).toBeInTheDocument());
  });

  it('renders lifetime stats and the MPG/price trend chart when enough logs exist', async () => {
    mockGetLifetimeStats.mockResolvedValue({ totalCost: 123.45, totalLitres: 67.8, totalDistanceKm: 910, logCount: 12 });
    vi.mocked(fetchLogsSince).mockResolvedValue([log('log1', 50, 400, 25), log('log2', 30, 200, 15)]);

    renderPage();

    await waitFor(() => expect(screen.getByText('€123.45')).toBeInTheDocument());
    expect(screen.getByText('67.8L')).toBeInTheDocument();
    expect(screen.getByText('910km')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
    // MPG/price trend plus cost-per-litre trend.
    expect(screen.getAllByTestId('line-chart')).toHaveLength(2);
  });

  it('renders the multi-vehicle comparison chart when two vehicles have stats', async () => {
    const vehicles = [
      { id: 'v1', name: 'Car 1', make: 'Toyota', userId: 'user-1', isArchived: false },
      { id: 'v2', name: 'Car 2', make: 'Honda', userId: 'user-1', isArchived: false },
    ] as unknown as Vehicle[];
    mockGetLifetimeStats.mockImplementation((_uid: string, vehicleId?: string) => {
      if (vehicleId === 'v1') return Promise.resolve({ totalCost: 100, totalLitres: 50, totalDistanceKm: 500, logCount: 5 });
      if (vehicleId === 'v2') return Promise.resolve({ totalCost: 200, totalLitres: 80, totalDistanceKm: 800, logCount: 8 });
      return Promise.resolve({ totalCost: 0, totalLitres: 0, totalDistanceKm: 0, logCount: 0 });
    });
    vi.mocked(fetchVehicles).mockResolvedValue(vehicles);
    vi.mocked(fetchLogsSince).mockResolvedValue([log('log1', 50, 400, 25)]);

    renderPage();

    await waitFor(() => expect(screen.getAllByTestId('bar-chart').length).toBeGreaterThan(1));
  });

  it('renders the cost-per-litre chart when there are two or more logs', async () => {
    vi.mocked(fetchLogsSince).mockResolvedValue([log('log1', 50, 400, 25), log('log2', 30, 200, 15)]);

    renderPage();

    await waitFor(() => expect(screen.getAllByTestId('line-chart').length).toBe(2));
  });

  it('respects user unit and currency preferences (mpg_us, mi, $)', async () => {
    mockProfile = { homeCurrency: 'USD', efficiencyUnit: 'mpg_us', distanceUnit: 'mi' };
    mockGetLifetimeStats.mockResolvedValue({ totalCost: 123.45, totalLitres: 67.8, totalDistanceKm: 910, logCount: 12 });
    vi.mocked(fetchLogsSince).mockResolvedValue([log('log1', 50, 400, 25), log('log2', 30, 200, 15)]);

    renderPage();

    await waitFor(() => expect(screen.getByText('$123.45')).toBeInTheDocument());
    expect(screen.getByText('565mi')).toBeInTheDocument();
    expect(screen.getByText('history.charts.efficiencyOverTime')).toBeInTheDocument();

    const effLine = screen.getByTestId('line-efficiency');
    expect(effLine).toHaveAttribute('data-name', 'MPG (US)');

    const axisLabels = screen.getAllByTestId('y-axis').map((el) => el.getAttribute('data-label'));
    expect(axisLabels).toContain('MPG (US)');
    expect(axisLabels).toContain('history.charts.pricePerLitre ($)');
  });

  it('uses L/100km as the default efficiency unit on trend charts when not configured', async () => {
    vi.mocked(fetchLogsSince).mockResolvedValue([log('log1', 50, 400, 25), log('log2', 30, 200, 15)]);

    renderPage();

    await waitFor(() => expect(screen.getByTestId('line-efficiency')).toBeInTheDocument());
    expect(screen.getByTestId('line-efficiency')).toHaveAttribute('data-name', 'L/100km');

    const chart = screen.getAllByTestId('line-chart')[0];
    const points = JSON.parse(chart.getAttribute('data-points') ?? '[]') as Array<{ efficiency: number }>;
    // 400 km, 25 L -> 6.25 L/100km
    expect(points[0].efficiency).toBeCloseTo(6.25, 4);
  });

  it('converts VehicleComparisonChart efficiency to the user preference (mpg_us)', async () => {
    mockProfile = { homeCurrency: 'USD', efficiencyUnit: 'mpg_us', distanceUnit: 'mi' };
    const vehicles = [
      { id: 'v1', name: 'Car 1', make: 'Toyota', userId: 'user-1', isArchived: false },
      { id: 'v2', name: 'Car 2', make: 'Honda', userId: 'user-1', isArchived: false },
    ] as unknown as Vehicle[];
    mockGetLifetimeStats.mockImplementation((_uid: string, vehicleId?: string) => {
      if (vehicleId === 'v1') return Promise.resolve({ totalCost: 100, totalLitres: 50, totalDistanceKm: 500, logCount: 5 });
      if (vehicleId === 'v2') return Promise.resolve({ totalCost: 200, totalLitres: 80, totalDistanceKm: 800, logCount: 8 });
      return Promise.resolve({ totalCost: 0, totalLitres: 0, totalDistanceKm: 0, logCount: 0 });
    });
    vi.mocked(fetchVehicles).mockResolvedValue(vehicles);
    vi.mocked(fetchLogsSince).mockResolvedValue([log('log1', 50, 400, 25)]);

    renderPage();

    await waitFor(() => expect(screen.getByTestId('bar-avgEfficiency')).toBeInTheDocument());
    expect(screen.getByTestId('bar-avgEfficiency')).toHaveAttribute('data-name', 'MPG (US)');

    const barCharts = screen.getAllByTestId('bar-chart');
    const comparisonChart = barCharts[barCharts.length - 1];
    const points = JSON.parse(comparisonChart.getAttribute('data-points') ?? '[]') as Array<{ avgEfficiency: number }>;
    // 10 L/100km -> ~23.5215 MPG (US)
    expect(points[0].avgEfficiency).toBeCloseTo(23.5215, 3);
    expect(points[1].avgEfficiency).toBeCloseTo(23.5215, 3);
  });

  it('handles zero avgL100km cleanly in VehicleComparisonChart', () => {
    render(
      <VehicleComparisonChart
        data={[
          { vehicleId: 'v1', name: 'Car 1', avgL100km: 0, avgCostPerLitre: 1.5, totalSpend: 50 },
          { vehicleId: 'v2', name: 'Car 2', avgL100km: 8, avgCostPerLitre: 1.6, totalSpend: 80 },
        ]}
        currencySymbol="€"
        theme="light"
      />,
    );

    expect(screen.getByTestId('bar-avgEfficiency')).toHaveAttribute('data-name', 'L/100km');
    const points = JSON.parse(screen.getByTestId('bar-chart').getAttribute('data-points') ?? '[]') as Array<{ avgEfficiency: number }>;
    expect(points[0].avgEfficiency).toBe(0);
    expect(points[1].avgEfficiency).toBe(8);
  });

  it('preserves explicit null efficiency in TrendCharts instead of falling back to mpg', () => {
    render(
      <TrendCharts
        data={[
          { date: '2026-01-01', timestampValue: 1, mpg: 35, efficiency: null, cost: 50, fuelPrice: 1.5 },
          { date: '2026-01-02', timestampValue: 2, mpg: 40, cost: 60, fuelPrice: 1.6 },
        ]}
        currencySymbol="€"
        theme="light"
      />,
    );

    expect(screen.getByTestId('line-efficiency')).toHaveAttribute('data-name', 'L/100km');
    const chart = screen.getAllByTestId('line-chart')[0];
    const points = JSON.parse(chart.getAttribute('data-points') ?? '[]') as Array<{ efficiency: number | null }>;
    expect(points[0].efficiency).toBeNull();
    expect(points[1].efficiency).toBe(40);
  });

  it('renders the Driver Intelligence section when logs are present and passes profile budget', async () => {
    mockProfile = { homeCurrency: 'EUR', monthlyBudget: 200 };
    vi.mocked(fetchLogsSince).mockResolvedValue([log('log1', 50, 400, 25), log('log2', 30, 200, 15)]);

    renderPage();

    await waitFor(() => expect(screen.getByText('dashboard.insights.sectionTitle')).toBeInTheDocument());
    expect(screen.getByText('dashboard.insights.spendForecast')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    expect(screen.getByText('dashboard.insights.budgetRatio')).toBeInTheDocument();
  });

  it('keeps rendering Dashboard and Driver Intelligence even if fetching user stations fails', async () => {
    vi.mocked(fetchUserStations).mockRejectedValue(new Error('stations unavailable'));
    vi.mocked(fetchLogsSince).mockResolvedValue([log('log1', 50, 400, 25)]);

    renderPage();

    await waitFor(() => expect(screen.getByText('dashboard.insights.sectionTitle')).toBeInTheDocument());
    expect(screen.getByText('€50.00')).toBeInTheDocument();
    expect(screen.queryByText(/Failed to load/)).not.toBeInTheDocument();
  });

  it('excludes archived vehicles from Efficiency Alerts, dropdown, and pending flash', async () => {
    const daysAgo = (n: number) => Timestamp.fromDate(new Date(Date.now() - n * 24 * 60 * 60 * 1000));
    const vehicles = [
      { id: 'v-active-1', name: 'Active Car', make: 'Toyota', userId: 'user-1', isArchived: false },
      { id: 'v-active-2', name: 'Active Van', make: 'Ford', userId: 'user-1', isArchived: false },
      { id: 'v-archived', name: 'Archived Car', make: 'VW', userId: 'user-1', isArchived: true },
    ] as unknown as Vehicle[];
    const archivedDropLogs = [
      { ...log('a1', 60, 600, 40), vehicleId: 'v-archived', timestamp: daysAgo(40) },
      { ...log('a2', 60, 600, 40), vehicleId: 'v-archived', timestamp: daysAgo(30) },
      { ...log('a3', 60, 600, 40), vehicleId: 'v-archived', timestamp: daysAgo(20) },
      { ...log('a4', 60, 600, 40), vehicleId: 'v-archived', timestamp: daysAgo(10) },
      { ...log('a5', 60, 400, 40), vehicleId: 'v-archived', timestamp: daysAgo(2) },
      { ...log('c1', 50, 400, 25), vehicleId: 'v-active-1', timestamp: daysAgo(1) },
    ] as unknown as Log[];

    let resolveVehicles!: (v: Vehicle[]) => void;
    vi.mocked(fetchVehicles).mockImplementation(
      () => new Promise<Vehicle[]>((resolve) => { resolveVehicles = resolve; }),
    );
    vi.mocked(fetchLogsSince).mockResolvedValue(archivedDropLogs);

    renderPage();

    // While vehicles are still pending, InsightsSection must not flash archived anomalies.
    await waitFor(() => expect(fetchLogsSince).toHaveBeenCalled());
    await waitFor(() => expect(fetchVehicles).toHaveBeenCalledWith('user-1', { includeArchived: true }));
    expect(screen.queryByText('dashboard.insights.sectionTitle')).not.toBeInTheDocument();
    expect(screen.queryByText('dashboard.insights.efficiencyDrop')).not.toBeInTheDocument();

    resolveVehicles(vehicles);

    await waitFor(() => expect(screen.getByText('dashboard.insights.sectionTitle')).toBeInTheDocument());
    expect(screen.queryByText('dashboard.insights.efficiencyDrop')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    const select = screen.getByLabelText('Vehicle') as HTMLSelectElement;
    const optionTexts = Array.from(select.options).map((o) => o.textContent);
    expect(optionTexts).toEqual(['All Vehicles', 'Active Car (Toyota)', 'Active Van (Ford)']);
  });

  it('renders TCO Fuel-vs-Maintenance split card and urgent reminder banner while ignoring archived reminders', async () => {
    const vehicles = [
      { id: 'v1', name: 'Active Car', make: 'Toyota', userId: 'user-1', isArchived: false },
      { id: 'v-arch', name: 'Sold Car', make: 'VW', userId: 'user-1', isArchived: true },
    ] as unknown as Vehicle[];
    const yesterday = Timestamp.fromDate(new Date(Date.now() - 86_400_000));
    const maintLogs = [
      {
        id: 'm1',
        userId: 'user-1',
        vehicleId: 'v1',
        timestamp: Timestamp.fromDate(new Date(Date.now() - 10 * 86_400_000)),
        category: 'oil_change',
        title: 'Oil Change',
        cost: 140,
        nextDueDate: yesterday,
      },
      {
        id: 'm-arch',
        userId: 'user-1',
        vehicleId: 'v-arch',
        timestamp: Timestamp.fromDate(new Date(Date.now() - 10 * 86_400_000)),
        category: 'brakes',
        title: 'Archived Brakes',
        cost: 10,
        nextDueDate: yesterday,
      },
    ] as unknown as MaintenanceLog[];

    vi.mocked(fetchVehicles).mockResolvedValue(vehicles);
    vi.mocked(fetchLogsSince).mockResolvedValue([log('log1', 50, 400, 25), log('log2', 50, 400, 25)]);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue(maintLogs);

    renderPage();

    await waitFor(() => expect(screen.getByText('dashboard.tco.sectionTitle')).toBeInTheDocument());
    expect(screen.getAllByText('€250.00').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('€150.00')).toBeInTheDocument();
    expect(screen.getByText('(40.0%)')).toBeInTheDocument();
    expect(screen.getByText('(60.0%)')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('dashboard.tco.urgentBannerOverdue');
    expect(screen.getByRole('link', { name: 'dashboard.tco.viewReminders' })).toHaveAttribute('href', '/maintenance');
  });

  it('keeps rendering the fuel dashboard without error when fetchMaintenanceLogs rejects', async () => {
    vi.mocked(fetchMaintenanceLogs).mockRejectedValue(new Error('maintenance unavailable'));
    vi.mocked(fetchLogsSince).mockResolvedValue([log('log1', 50, 400, 25), log('log2', 30, 200, 15)]);

    renderPage();

    await waitFor(() => expect(screen.getByText('€80.00')).toBeInTheDocument());
    expect(screen.queryByText(/Failed to load/)).not.toBeInTheDocument();
  });

  it('uses lifetime getLifetimeStats for Dashboard TCO even alongside 6-month fuel logs', async () => {
    mockGetLifetimeStats.mockResolvedValue({
      totalCost: 400,
      totalLitres: 200,
      totalDistanceKm: 4000,
      logCount: 10,
    });
    vi.mocked(fetchLogsSince).mockResolvedValue([log('log1', 50, 400, 25)]);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      {
        id: 'm1',
        userId: 'user-1',
        vehicleId: 'v1',
        timestamp: Timestamp.fromDate(new Date()),
        category: 'service',
        title: 'Annual Service',
        cost: 100,
      } as unknown as MaintenanceLog,
    ]);

    renderPage();

    // Lifetime fuel €400 + maintenance €100 = €500 (not 6-month €50 + €100 = €150)
    await waitFor(() => expect(screen.getByText('dashboard.tco.sectionTitle')).toBeInTheDocument());
    const tcoSection = screen.getByText('dashboard.tco.sectionTitle').closest('section') as HTMLElement;
    expect(within(tcoSection).getAllByText('€500.00').length).toBeGreaterThanOrEqual(1);
    expect(within(tcoSection).getByText('€400.00')).toBeInTheDocument();
    expect(within(tcoSection).getByText('(80.0%)')).toBeInTheDocument();
    expect(within(tcoSection).getByText('(20.0%)')).toBeInTheDocument();
  });

  it('still renders TcoAndMaintenanceCard below empty fuel notice when 6-month fuel logs are empty but maintenance logs exist', async () => {
    mockGetLifetimeStats.mockResolvedValue({
      totalCost: 300,
      totalLitres: 150,
      totalDistanceKm: 3000,
      logCount: 6,
    });
    vi.mocked(fetchLogsSince).mockResolvedValue([]);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      {
        id: 'm1',
        userId: 'user-1',
        vehicleId: 'v1',
        timestamp: Timestamp.fromDate(new Date()),
        category: 'tyres',
        title: 'Tyre Change',
        cost: 100,
        nextDueDate: Timestamp.fromDate(new Date(Date.now() - 86_400_000)),
      } as unknown as MaintenanceLog,
    ]);

    renderPage();

    await waitFor(() => expect(screen.getByText('No fuel logs yet')).toBeInTheDocument());
    expect(screen.getByText('dashboard.tco.sectionTitle')).toBeInTheDocument();
    expect(screen.getAllByText('€400.00').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole('status')).toHaveTextContent('dashboard.tco.urgentBannerOverdue');
  });

  it('scopes Dashboard TCO, queries, and reminders cleanly when selectedVehicleId changes', async () => {
    const vehicles = [
      { id: 'v1', name: 'Car 1', make: 'Toyota', userId: 'user-1', isArchived: false },
      { id: 'v2', name: 'Car 2', make: 'Ford', userId: 'user-1', isArchived: false },
    ] as unknown as Vehicle[];
    const yesterday = Timestamp.fromDate(new Date(Date.now() - 86_400_000));
    const soon = Timestamp.fromDate(new Date(Date.now() + 5 * 86_400_000));

    vi.mocked(fetchVehicles).mockResolvedValue(vehicles);
    vi.mocked(fetchLogsSince).mockImplementation(async (_uid, _since, vehicleId) => {
      if (vehicleId === 'v1') return [{ ...log('l1', 60, 400, 25), vehicleId: 'v1' }];
      return [
        { ...log('l1', 60, 400, 25), vehicleId: 'v1' },
        { ...log('l2', 90, 600, 40), vehicleId: 'v2' },
      ];
    });
    mockGetLifetimeStats.mockImplementation(async (_uid, vehicleId) => {
      if (vehicleId === 'v1') return { totalCost: 200, totalLitres: 100, totalDistanceKm: 2000, logCount: 4 };
      return { totalCost: 500, totalLitres: 250, totalDistanceKm: 5000, logCount: 10 };
    });
    vi.mocked(fetchMaintenanceLogs).mockImplementation(async (_uid, vehicleId) => {
      const m1 = {
        id: 'm1',
        userId: 'user-1',
        vehicleId: 'v1',
        timestamp: Timestamp.fromDate(new Date(Date.now() - 10 * 86_400_000)),
        category: 'service',
        title: 'Car 1 Service',
        cost: 50,
        nextDueDate: soon,
      } as unknown as MaintenanceLog;
      const m2 = {
        id: 'm2',
        userId: 'user-1',
        vehicleId: 'v2',
        timestamp: Timestamp.fromDate(new Date(Date.now() - 10 * 86_400_000)),
        category: 'brakes',
        title: 'Car 2 Brakes',
        cost: 250,
        nextDueDate: yesterday,
      } as unknown as MaintenanceLog;
      return vehicleId === 'v1' ? [m1] : [m1, m2];
    });

    renderPage();

    await waitFor(() => expect(screen.getAllByText('€800.00').length).toBeGreaterThanOrEqual(1));
    expect(screen.getByRole('status')).toHaveTextContent('dashboard.tco.urgentBannerOverdue');

    fireEvent.change(screen.getByLabelText('Vehicle'), { target: { value: 'v1' } });

    await waitFor(() => expect(screen.getAllByText('€250.00').length).toBeGreaterThanOrEqual(1));
    expect(screen.getByRole('status')).toHaveTextContent('dashboard.tco.urgentBannerDueSoon');
    expect(screen.getByRole('status')).not.toHaveTextContent('dashboard.tco.urgentBannerOverdue');
    expect(screen.getByRole('link', { name: 'dashboard.tco.viewReminders' })).toHaveAttribute(
      'href',
      '/maintenance?vehicleId=v1',
    );
  });

  it('TcoAndMaintenanceCard scopes full arrays by selectedVehicleId so fleet reminders and totals never leak', () => {
    const vehicles = [
      { id: 'v1', name: 'Car 1', make: 'Toyota', userId: 'user-1', isArchived: false },
      { id: 'v2', name: 'Car 2', make: 'Ford', userId: 'user-1', isArchived: false },
    ] as unknown as Vehicle[];
    const yesterday = Timestamp.fromDate(new Date(Date.now() - 86_400_000));
    const allFuel = [
      { ...log('f1', 100, 500, 30), vehicleId: 'v1' },
      { ...log('f2', 400, 2000, 120), vehicleId: 'v2' },
    ];
    const allMaint = [
      {
        id: 'm1',
        userId: 'user-1',
        vehicleId: 'v1',
        timestamp: Timestamp.fromDate(new Date(Date.now() - 10 * 86_400_000)),
        category: 'service',
        title: 'Car 1 Check',
        cost: 100,
      },
      {
        id: 'm2',
        userId: 'user-1',
        vehicleId: 'v2',
        timestamp: Timestamp.fromDate(new Date(Date.now() - 10 * 86_400_000)),
        category: 'brakes',
        title: 'Car 2 Overdue',
        cost: 300,
        nextDueDate: yesterday,
      },
    ] as unknown as MaintenanceLog[];

    render(
      <TcoAndMaintenanceCard
        fuelLogs={allFuel}
        maintenanceLogs={allMaint}
        vehicles={vehicles}
        selectedVehicleId="v1"
        currencySymbol="€"
        distanceUnit="km"
      />,
    );

    // Only v1 totals: €100 fuel + €100 maint = €200.00; v2's overdue reminder is excluded
    expect(screen.getAllByText('€200.00').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('(50.0%)')).toHaveLength(2);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /dashboard\.tco\.openMaintenance/ })).toHaveAttribute(
      'href',
      '/maintenance?vehicleId=v1',
    );
    expect(screen.getByRole('link', { name: /dashboard\.tco\.logService/ })).toHaveAttribute(
      'href',
      '/?type=service&vehicleId=v1',
    );
  });

  it('renders TcoAndMaintenanceCard compact bar with Log service link when 0 fuel logs and 0 service logs exist for an active vehicle', async () => {
    vi.mocked(fetchVehicles).mockResolvedValue([
      { id: 'v1', name: 'Car 1', make: 'Toyota', userId: 'user-1', isArchived: false } as unknown as Vehicle,
    ]);
    vi.mocked(fetchLogsSince).mockResolvedValue([]);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([]);

    renderPage();

    await waitFor(() => expect(screen.getByText('No fuel logs yet')).toBeInTheDocument());
    expect(screen.getByText('dashboard.tco.sectionTitle')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'dashboard.tco.logService' })).toHaveAttribute(
      'href',
      '/?type=service',
    );
    expect(screen.getByRole('link', { name: 'dashboard.tco.openMaintenance' })).toHaveAttribute(
      'href',
      '/maintenance',
    );
  });

  it('shows per-month, per-quarter, and per-year ownership costs using earliestTimestampMs without distance cost', async () => {
    const twoYearsAgoMs = Date.now() - 2 * DAYS_PER_YEAR * 86_400_000;
    mockGetLifetimeStats.mockResolvedValue({
      totalCost: 2000,
      totalLitres: 1000,
      totalDistanceKm: 20000,
      logCount: 40,
      earliestTimestampMs: twoYearsAgoMs,
    });
    vi.mocked(fetchLogsSince).mockResolvedValue([log('l1', 100, 600, 40)]);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      {
        id: 'm1',
        userId: 'user-1',
        vehicleId: 'v1',
        timestamp: Timestamp.fromDate(new Date()),
        category: 'service',
        title: 'Annual Service',
        cost: 400,
      } as unknown as MaintenanceLog,
    ]);

    renderPage();

    await waitFor(() => expect(screen.getByText('dashboard.tco.sectionTitle')).toBeInTheDocument());
    const tcoSection = screen.getByText('dashboard.tco.sectionTitle').closest('section') as HTMLElement;
    expect(within(tcoSection).getByText('€2400.00')).toBeInTheDocument();
    expect(within(tcoSection).getByText('dashboard.tco.avgSpanYears')).toBeInTheDocument();
    expect(within(tcoSection).getByText('dashboard.tco.perMonth')).toBeInTheDocument();
    expect(within(tcoSection).getByText('dashboard.tco.perQuarter')).toBeInTheDocument();
    expect(within(tcoSection).getByText('dashboard.tco.perYear')).toBeInTheDocument();
    expect(within(tcoSection).getByText('€100.00')).toBeInTheDocument();
    expect(within(tcoSection).getByText('€300.00')).toBeInTheDocument();
    expect(within(tcoSection).getByText('€1200.00')).toBeInTheDocument();
    expect(screen.queryByText(/dashboard\.tco\.costPerDistance/)).not.toBeInTheDocument();
  });

  it('applies a 1-month baseline floor on Dashboard TCO when tracked span is under 30 days', async () => {
    const twoDaysAgoMs = Date.now() - 2 * 86_400_000;
    mockGetLifetimeStats.mockResolvedValue({
      totalCost: 50,
      totalLitres: 30,
      totalDistanceKm: 400,
      logCount: 1,
      earliestTimestampMs: twoDaysAgoMs,
    });
    vi.mocked(fetchLogsSince).mockResolvedValue([
      { ...log('l1', 50, 400, 30), timestamp: Timestamp.fromMillis(twoDaysAgoMs) } as unknown as Log,
    ]);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      {
        id: 'm1',
        userId: 'user-1',
        vehicleId: 'v1',
        timestamp: Timestamp.fromDate(new Date()),
        category: 'upkeep',
        title: 'Car Wash',
        cost: 100,
      } as unknown as MaintenanceLog,
    ]);

    renderPage();

    await waitFor(() => expect(screen.getByText('dashboard.tco.avgSpanUnderMonth')).toBeInTheDocument());
    expect(screen.getAllByText('€150.00').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('€450.00')).toBeInTheDocument();
    expect(screen.getByText('€1800.00')).toBeInTheDocument();
  });
});
