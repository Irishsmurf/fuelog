import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { Timestamp } from 'firebase/firestore';
import { KM_PER_MILE, type DistanceUnit, type EfficiencyUnit } from '@fuelog/core';
import MaintenancePage from '../MaintenancePage';
import {
  addMaintenanceLog,
  deleteMaintenanceLog,
  fetchMaintenanceLogs,
  updateMaintenanceLog,
} from '../../data/maintenance';
import { fetchLogsSince, fetchAllLogs } from '../../data/logs';
import { fetchVehicles } from '../../data/vehicles';
import { deleteReceipt, uploadReceipt } from '../../firebase/storageService';
import type { Log, MaintenanceLog, Vehicle } from '../../utils/types';

const mockT = vi.hoisted(() =>
  vi.fn((key: string, opts?: Record<string, unknown>) => {
    if (!opts) return key;
    if ('defaultValue' in opts && typeof opts.defaultValue === 'string') {
      return opts.defaultValue;
    }
    const entries = Object.entries(opts).map(([k, v]) => `${k}=${String(v)}`);
    return entries.length > 0 ? `${key}(${entries.join(',')})` : key;
  }),
);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockT }),
}));

const auth = vi.hoisted(() => ({
  user: { uid: 'user-1' } as { uid: string } | null,
  profile: { homeCurrency: 'EUR', distanceUnit: 'km' } as {
    homeCurrency?: string;
    distanceUnit?: DistanceUnit;
    efficiencyUnit?: EfficiencyUnit;
  },
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => auth,
}));

vi.mock('../../firebase/config', () => ({ db: {}, storage: {} }));

vi.mock('../../firebase/storageService', () => ({
  uploadReceipt: vi.fn().mockResolvedValue('https://example.com/uploaded.jpg'),
  deleteReceipt: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../data/vehicles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/vehicles')>();
  return { ...actual, fetchVehicles: vi.fn() };
});

vi.mock('../../data/logs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/logs')>();
  return { ...actual, fetchLogsSince: vi.fn(), fetchAllLogs: vi.fn() };
});

vi.mock('../../data/maintenance', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/maintenance')>();
  return {
    ...actual,
    fetchMaintenanceLogs: vi.fn(),
    addMaintenanceLog: vi.fn(),
    updateMaintenanceLog: vi.fn(),
    deleteMaintenanceLog: vi.fn(),
  };
});

const tsDaysFromNow = (days: number) =>
  Timestamp.fromDate(new Date(Date.now() + days * 86_400_000));

const vehicle = (id: string, over: Partial<Vehicle> = {}): Vehicle =>
  ({
    id,
    userId: 'user-1',
    name: `Car ${id}`,
    make: 'Toyota',
    model: 'Corolla',
    year: '2022',
    fuelType: 'Petrol',
    isDefault: id === 'v1',
    isArchived: false,
    ...over,
  }) as Vehicle;

const fuelLog = (id: string, over: Partial<Log> = {}): Log =>
  ({
    id,
    userId: 'user-1',
    vehicleId: 'v1',
    timestamp: tsDaysFromNow(-3),
    cost: 60,
    distanceKm: 400,
    fuelAmountLiters: 30,
    odometerKm: 50000,
    ...over,
  }) as unknown as Log;

const maintLog = (id: string, over: Partial<MaintenanceLog> = {}): MaintenanceLog =>
  ({
    id,
    userId: 'user-1',
    vehicleId: 'v1',
    timestamp: tsDaysFromNow(-10),
    category: 'oil_change',
    title: 'Annual Oil Change',
    cost: 120,
    ...over,
  }) as MaintenanceLog;

function renderPage(initialEntry?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const content = initialEntry ? (
    <MemoryRouter initialEntries={[initialEntry]}>
      <MaintenancePage />
    </MemoryRouter>
  ) : (
    <MaintenancePage />
  );
  return render(<QueryClientProvider client={client}>{content}</QueryClientProvider>);
}

describe('MaintenancePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.user = { uid: 'user-1' };
    auth.profile = { homeCurrency: 'EUR', distanceUnit: 'km' };
    vi.mocked(fetchVehicles).mockResolvedValue([vehicle('v1'), vehicle('v2', { name: 'Van v2' })]);
    vi.mocked(fetchLogsSince).mockResolvedValue([]);
    vi.mocked(fetchAllLogs).mockResolvedValue({ logs: [], truncated: false });
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([]);
    vi.mocked(addMaintenanceLog).mockResolvedValue({ id: 'm-created', savedOffline: false });
    vi.mocked(updateMaintenanceLog).mockResolvedValue({ savedOffline: false });
    vi.mocked(deleteMaintenanceLog).mockResolvedValue(undefined);
    vi.mocked(uploadReceipt).mockResolvedValue('https://example.com/uploaded.jpg');
    vi.mocked(deleteReceipt).mockResolvedValue(undefined);
  });

  it('renders reminders across overdue, due_soon, and upcoming statuses using combined odometer', async () => {
    // Latest fuel odometer for v1 is 55,000 km; maint has 52,000 km -> 55,000 km wins
    vi.mocked(fetchLogsSince).mockResolvedValue([
      fuelLog('f1', { vehicleId: 'v1', odometerKm: 55000 }),
    ]);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      maintLog('m-overdue', {
        category: 'oil_change',
        title: 'Engine Oil',
        odometerKm: 52000,
        nextDueOdometerKm: 54000, // 1000 km overdue
        nextDueDate: tsDaysFromNow(-5), // 5d overdue
      }),
      maintLog('m-soon', {
        category: 'brakes',
        title: 'Brake Check',
        nextDueOdometerKm: 55500, // 500 km left -> due_soon
        nextDueDate: tsDaysFromNow(10), // 10d left -> due_soon
      }),
      maintLog('m-upcoming', {
        category: 'inspection',
        title: 'NCT Inspection',
        nextDueDate: tsDaysFromNow(90), // 90d -> upcoming
      }),
    ]);

    renderPage('/maintenance');

    await waitFor(() =>
      expect(screen.getByText('maintenance.reminders.title')).toBeInTheDocument(),
    );
    expect(screen.getByText('maintenance.reminders.overdue')).toBeInTheDocument();
    expect(screen.getByText('maintenance.reminders.dueSoon')).toBeInTheDocument();
    expect(screen.getByText('maintenance.reminders.upcoming')).toBeInTheDocument();
    expect(
      screen.getByText('maintenance.reminders.kmOverdue(value=1000,unit=km)'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('maintenance.reminders.daysOverdue(days=5)'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('maintenance.reminders.kmRemaining(value=500,unit=km)'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('maintenance.reminders.daysRemaining(days=10)'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('maintenance.reminders.daysRemaining(days=90)'),
    ).toBeInTheDocument();
  });

  it('converts distances and currency according to user units (mi, $)', async () => {
    auth.profile = { homeCurrency: 'USD', distanceUnit: 'mi' };
    vi.mocked(fetchLogsSince).mockResolvedValue([
      fuelLog('f1', {
        cost: 80,
        distanceKm: 1000 * KM_PER_MILE,
        odometerKm: 20000 * KM_PER_MILE,
      }),
    ]);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      maintLog('m1', {
        cost: 120,
        odometerKm: 15000 * KM_PER_MILE,
        nextDueOdometerKm: 20500 * KM_PER_MILE,
      }),
    ]);

    renderPage('/maintenance');

    await waitFor(() => expect(screen.getAllByText('$200.00').length).toBeGreaterThanOrEqual(1));
    expect(screen.getByText('$80.00')).toBeInTheDocument();
    expect(screen.getAllByText('$120.00').length).toBeGreaterThanOrEqual(2);
    // 10-day span hits 1-month baseline: $200/mo -> $2400/yr (and no costPerUnit/distance TCO metric)
    expect(screen.queryByText(/maintenance\.tco\.costPerUnit/)).not.toBeInTheDocument();
    expect(screen.getAllByText('maintenance.tco.perYear').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('$2400.00').length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getByText('maintenance.tco.perMonthShort(amount=$200.00)'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('maintenance.reminders.kmRemaining(value=500,unit=mi)'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('maintenance.card.odometerAt(value=15000,unit=mi)'),
    ).toBeInTheDocument();
  });

  it('computes TCO card summary across fuel and maintenance logs', async () => {
    vi.mocked(fetchLogsSince).mockResolvedValue([
      fuelLog('f1', { cost: 100, distanceKm: 500 }),
      fuelLog('f2', { cost: 50, distanceKm: 500 }),
    ]);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      maintLog('m1', { cost: 150 }),
    ]);

    renderPage('/maintenance');

    await waitFor(() => expect(screen.getAllByText('€300.00').length).toBeGreaterThanOrEqual(1));
    // 150 / 300 = 50% fuel, 50% maintenance; 10-day span -> €300/mo, €900/qtr, €3600/yr
    expect(screen.getAllByText('€150.00').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('50.0%')).toHaveLength(2);
    expect(screen.getAllByText('€3600.00').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('€900.00')).toBeInTheDocument();
    expect(
      screen.getByText('maintenance.tco.perMonthShort(amount=€300.00)'),
    ).toBeInTheDocument();
  });

  it('switches Cost Over Time breakdown across Year, Quarter, and Month with Show all pagination', async () => {
    const fuel = [
      fuelLog('fy24', { cost: 100, timestamp: Timestamp.fromDate(new Date(2024, 1, 10, 12)) }),
      fuelLog('fy25a', { cost: 120, timestamp: Timestamp.fromDate(new Date(2025, 0, 5, 12)) }),
      fuelLog('fy25b', { cost: 80, timestamp: Timestamp.fromDate(new Date(2025, 2, 5, 12)) }),
      fuelLog('fy25c', { cost: 90, timestamp: Timestamp.fromDate(new Date(2025, 4, 5, 12)) }),
      fuelLog('fy25d', { cost: 70, timestamp: Timestamp.fromDate(new Date(2025, 6, 5, 12)) }),
    ];
    const maint = [
      maintLog('my24', { cost: 900, timestamp: Timestamp.fromDate(new Date(2024, 3, 1, 12)) }),
      maintLog('my25e', { cost: 200, timestamp: Timestamp.fromDate(new Date(2025, 8, 1, 12)) }),
      maintLog('my26a', { cost: 300, timestamp: Timestamp.fromDate(new Date(2026, 0, 1, 12)) }),
      maintLog('my26b', { cost: 15, category: 'upkeep', timestamp: Timestamp.fromDate(new Date(2026, 5, 1, 12)) }),
    ];
    vi.mocked(fetchLogsSince).mockResolvedValue(fuel);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue(maint);

    renderPage('/maintenance');

    const heading = await screen.findByText('maintenance.tco.overTimeTitle');
    const section = heading.closest('section') as HTMLElement;

    // Default Year view: 2026 (€315.00), 2025 (€560.00), 2024 (€1000.00)
    expect(within(section).getByText('2026')).toBeInTheDocument();
    expect(within(section).getByText('€315.00')).toBeInTheDocument();
    expect(within(section).getByText('2025')).toBeInTheDocument();
    expect(within(section).getByText('€560.00')).toBeInTheDocument();
    expect(within(section).getByText('2024')).toBeInTheDocument();
    expect(within(section).getByText('€1000.00')).toBeInTheDocument();

    // Switch to Quarter
    fireEvent.click(within(section).getByRole('button', { name: 'maintenance.tco.periodQuarter' }));
    expect(within(section).getByText('maintenance.tco.quarterLabel(quarter=2,year=2026)')).toBeInTheDocument();
    expect(within(section).getByText('maintenance.tco.quarterLabel(quarter=1,year=2026)')).toBeInTheDocument();

    // Switch to Month (9 distinct months -> capped at 6 initially + Show all toggle)
    fireEvent.click(within(section).getByRole('button', { name: 'maintenance.tco.periodMonth' }));
    const showAllBtn = within(section).getByRole('button', {
      name: 'maintenance.tco.showAllPeriods(count=9)',
    });
    expect(showAllBtn).toBeInTheDocument();
    fireEvent.click(showAllBtn);
    expect(
      within(section).getByRole('button', { name: 'maintenance.tco.showLessPeriods' }),
    ).toBeInTheDocument();
    expect(within(section).getByText('€900.00')).toBeInTheDocument();
  });

  it('filters by vehicle and category while resolving archived vehicle names on cards', async () => {
    vi.mocked(fetchVehicles).mockResolvedValue([
      vehicle('v1', { name: 'Active Sedan' }),
      vehicle('v-arch', { name: 'Sold Coupe', isArchived: true, isDefault: false }),
    ]);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      maintLog('m1', { vehicleId: 'v-arch', category: 'tyres', title: 'Winter Tyres' }),
      maintLog('m2', { vehicleId: 'v1', category: 'brakes', title: 'Brake Pads' }),
    ]);

    renderPage('/maintenance');

    await waitFor(() => expect(screen.getByText('Winter Tyres')).toBeInTheDocument());
    expect(screen.getByText('Sold Coupe')).toBeInTheDocument();
    expect(screen.getByText('Brake Pads')).toBeInTheDocument();

    // Archived vehicle is excluded from the vehicle filter dropdown
    const vehicleSelect = screen.getByLabelText('maintenance.filters.vehicle') as HTMLSelectElement;
    expect(Array.from(vehicleSelect.options).map((o) => o.value)).toEqual(['', 'v1']);

    // Filter by category
    const categorySelect = screen.getByLabelText('maintenance.filters.category');
    fireEvent.change(categorySelect, { target: { value: 'brakes' } });
    expect(screen.queryByText('Winter Tyres')).not.toBeInTheDocument();
    expect(screen.getByText('Brake Pads')).toBeInTheDocument();

    // Filter by vehicle client-side without refetching
    fireEvent.change(categorySelect, { target: { value: '' } });
    expect(screen.getByText('Winter Tyres')).toBeInTheDocument();
    fireEvent.change(vehicleSelect, { target: { value: 'v1' } });
    expect(screen.queryByText('Winter Tyres')).not.toBeInTheDocument();
    expect(screen.getByText('Brake Pads')).toBeInTheDocument();
    expect(fetchMaintenanceLogs).toHaveBeenCalledTimes(1);
    expect(fetchMaintenanceLogs).toHaveBeenCalledWith('user-1', undefined);
  });

  it('pre-filters by ?vehicleId= query parameter inside Router client-side', async () => {
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      maintLog('m1', { vehicleId: 'v1', title: 'Car 1 Oil' }),
      maintLog('m2', { vehicleId: 'v2', title: 'Van 2 Tyres' }),
    ]);

    renderPage('/maintenance?vehicleId=v2');

    await waitFor(() => expect(fetchMaintenanceLogs).toHaveBeenCalledWith('user-1', undefined));
    const vehicleSelect = (await screen.findByLabelText(
      'maintenance.filters.vehicle',
    )) as HTMLSelectElement;
    expect(vehicleSelect.value).toBe('v2');
    expect(screen.getByText('Van 2 Tyres')).toBeInTheDocument();
    expect(screen.queryByText('Car 1 Oil')).not.toBeInTheDocument();
  });

  it('renders standalone without Router and reads window.location.search', async () => {
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      maintLog('m1', { vehicleId: 'v2', title: 'Van 2 Service' }),
    ]);
    const originalSearch = window.location.search;
    window.history.replaceState({}, '', '/maintenance?vehicleId=v2');
    try {
      renderPage();
      await waitFor(() => expect(fetchMaintenanceLogs).toHaveBeenCalledWith('user-1', undefined));
      const vehicleSelect = (await screen.findByLabelText(
        'maintenance.filters.vehicle',
      )) as HTMLSelectElement;
      expect(vehicleSelect.value).toBe('v2');
    } finally {
      window.history.replaceState({}, '', `/${originalSearch}`);
    }
  });

  it('treats unknown ?vehicleId= as All Vehicles once vehicles finish loading', async () => {
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      maintLog('m1', { vehicleId: 'v1', title: 'Car 1 Oil' }),
      maintLog('m2', { vehicleId: 'v2', title: 'Van 2 Tyres' }),
    ]);

    renderPage('/maintenance?vehicleId=non-existent-vehicle');

    const vehicleSelect = (await screen.findByLabelText(
      'maintenance.filters.vehicle',
    )) as HTMLSelectElement;
    expect(vehicleSelect.value).toBe('');
    expect(screen.getByText('Car 1 Oil')).toBeInTheDocument();
    expect(screen.getByText('Van 2 Tyres')).toBeInTheDocument();
  });

  it('creates a service record via MaintenanceSheet with smart presets and mi->km conversion', async () => {
    auth.profile = { homeCurrency: 'USD', distanceUnit: 'mi' };
    vi.mocked(fetchLogsSince).mockResolvedValue([
      fuelLog('f1', { vehicleId: 'v1', odometerKm: 20000 * KM_PER_MILE }),
    ]);

    renderPage('/maintenance');

    const logButtons = await screen.findAllByRole('button', { name: 'maintenance.logService' });
    fireEvent.click(logButtons[0]);

    const dialog = screen.getByRole('dialog');
    // Shows odometer hint in miles
    expect(
      within(dialog).getByText('maintenance.form.odometerHint(value=20000,unit=mi)'),
    ).toBeInTheDocument();

    // Validation error when submitting empty title/cost
    fireEvent.click(within(dialog).getByRole('button', { name: 'maintenance.form.save' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('maintenance.form.validationError');
    expect(addMaintenanceLog).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText('maintenance.form.title'), {
      target: { value: '60k Service' },
    });
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.cost'), {
      target: { value: '199.5' },
    });
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.date'), {
      target: { value: '2026-06-15T10:30' },
    });
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.odometer'), {
      target: { value: '21000' },
    });

    // Click +6,000 mi preset (adds onto entered 21,000 -> 27,000) and +6 mo preset (2026-12-15)
    fireEvent.click(within(dialog).getByRole('button', { name: 'maintenance.form.presetMi6k' }));
    expect(
      (within(dialog).getByLabelText('maintenance.form.nextDueOdometer') as HTMLInputElement).value,
    ).toBe('27000');

    fireEvent.click(within(dialog).getByRole('button', { name: 'maintenance.form.preset6Mo' }));
    expect(
      (within(dialog).getByLabelText('maintenance.form.nextDueDate') as HTMLInputElement).value,
    ).toBe('2026-12-15');

    fireEvent.click(within(dialog).getByRole('button', { name: 'maintenance.form.save' }));

    await waitFor(() => expect(addMaintenanceLog).toHaveBeenCalledTimes(1));
    const saved = vi.mocked(addMaintenanceLog).mock.calls[0][0];
    expect(saved.userId).toBe('user-1');
    expect(saved.vehicleId).toBe('v1');
    expect(saved.title).toBe('60k Service');
    expect(saved.cost).toBe(199.5);
    expect(saved.odometerKm).toBeCloseTo(21000 * KM_PER_MILE, 2);
    expect(saved.nextDueOdometerKm).toBeCloseTo(27000 * KM_PER_MILE, 2);
    expect(saved.nextDueDate?.toDate().getFullYear()).toBe(2026);
    expect(saved.nextDueDate?.toDate().getMonth()).toBe(11);
    expect(saved.nextDueDate?.toDate().getDate()).toBe(15);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('edits an existing record (passing null for cleared optional fields) and deletes with receipt cleanup', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      maintLog('m-edit', {
        title: 'Full Brake Job',
        cost: 350,
        provider: 'AutoCare',
        location: 'Kimmage',
        providerUrl: 'https://www.google.com/maps/place/Tyreland/data=!4m2!3m1!19sChIJa9Cpf3MMZ0gRvu-nAmoOuHI',
        notes: 'Front & rear pads',
        odometerKm: 60000,
        nextDueOdometerKm: 90000,
        nextDueDate: Timestamp.fromDate(new Date(2027, 0, 15)),
        receiptUrl: 'https://example.com/brake-receipt.jpg',
      }),
    ]);

    renderPage('/maintenance');

    const editBtn = await screen.findByRole('button', {
      name: 'maintenance.card.edit Full Brake Job',
    });

    // Safe external link & location render cleanly on the card
    const providerLink = screen.getByRole('link', { name: 'AutoCare' });
    expect(providerLink).toHaveAttribute(
      'href',
      'https://www.google.com/maps/place/Tyreland/data=!4m2!3m1!19sChIJa9Cpf3MMZ0gRvu-nAmoOuHI',
    );
    expect(providerLink).toHaveAttribute('target', '_blank');
    expect(providerLink).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByText('Kimmage')).toBeInTheDocument();

    // Open receipt modal
    fireEvent.click(
      screen.getByRole('button', { name: 'maintenance.card.viewReceipt — Full Brake Job' }),
    );
    expect(screen.getByRole('dialog', { name: 'logCard.receipt' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'logCard.receipt' })).not.toBeInTheDocument();

    // Open Edit sheet and clear provider + location + providerUrl + nextDueOdometerKm
    fireEvent.click(editBtn);
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.title'), {
      target: { value: 'Front Brake Job' },
    });
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.provider'), {
      target: { value: '' },
    });
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.location'), {
      target: { value: '' },
    });
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.providerUrl'), {
      target: { value: '' },
    });
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.nextDueOdometer'), {
      target: { value: '' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'maintenance.form.save' }));

    await waitFor(() => expect(updateMaintenanceLog).toHaveBeenCalledTimes(1));
    expect(vi.mocked(updateMaintenanceLog).mock.calls[0][0]).toBe('m-edit');
    expect(vi.mocked(updateMaintenanceLog).mock.calls[0][1]).toMatchObject({
      title: 'Front Brake Job',
      provider: null,
      location: null,
      providerUrl: null,
      nextDueOdometerKm: null,
    });

    // Delete record
    fireEvent.click(
      screen.getByRole('button', { name: 'maintenance.card.delete Full Brake Job' }),
    );
    await waitFor(() =>
      expect(deleteMaintenanceLog).toHaveBeenCalledWith(
        'm-edit',
        'https://example.com/brake-receipt.jpg',
      ),
    );
  });

  it('shows loadError when fetching maintenance logs rejects', async () => {
    vi.mocked(fetchMaintenanceLogs).mockRejectedValue(new Error('firestore error'));

    renderPage('/maintenance');

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('maintenance.loadError'),
    );
  });

  it('renders malformed partial maintenance docs safely without NaN/NaN/NaN or runtime throws', async () => {
    const badDateTimestamp = { toDate: () => new Date('invalid') };
    const badMillisTimestamp = { toMillis: () => Number.NaN };
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      {
        id: 'm-malformed-1',
        userId: 'user-1',
        cost: '120',
        timestamp: badDateTimestamp,
        nextDueDate: badMillisTimestamp,
        category: 'bogus_category',
        title: undefined,
        vehicleId: undefined,
        provider: 42,
        notes: { bad: true },
      } as unknown as MaintenanceLog,
    ]);

    renderPage('/maintenance');

    const card = await screen.findByRole('article');
    expect(within(card).getByText('N/A')).toBeInTheDocument();
    expect(within(card).getByText('maintenance.categories.other')).toBeInTheDocument();
    expect(screen.queryByText(/NaN/)).not.toBeInTheDocument();
  });

  it('preserves exact odometerKm and nextDueOdometerKm during mi edit round-trip when unrelated fields change', async () => {
    auth.profile = { homeCurrency: 'USD', distanceUnit: 'mi' };
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      maintLog('m-mi', {
        title: 'Tyre Rotation',
        cost: 50,
        notes: 'Initial notes',
        odometerKm: 50000,
        nextDueOdometerKm: 60000,
      }),
    ]);

    renderPage('/maintenance');

    fireEvent.click(
      await screen.findByRole('button', { name: 'maintenance.card.edit Tyre Rotation' }),
    );
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.notes'), {
      target: { value: 'Updated notes only' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'maintenance.form.save' }));

    await waitFor(() => expect(updateMaintenanceLog).toHaveBeenCalledTimes(1));
    const updates = vi.mocked(updateMaintenanceLog).mock.calls[0][1];
    expect(updates.notes).toBe('Updated notes only');
    expect(updates.odometerKm).toBe(50000);
    expect(updates.nextDueOdometerKm).toBe(60000);
  });

  it('allows editing records belonging to archived or deleted vehicles using fallback option and keeps fleet odometer hints when filtered', async () => {
    vi.mocked(fetchVehicles).mockResolvedValue([
      vehicle('v1', { name: 'Active Sedan' }),
      vehicle('v2', { name: 'Van v2' }),
      vehicle('v-arch', { name: 'Sold Coupe', isArchived: true, isDefault: false }),
    ]);
    vi.mocked(fetchLogsSince).mockResolvedValue([
      fuelLog('f1', { vehicleId: 'v1', odometerKm: 44000 }),
    ]);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      maintLog('m-deleted-v', {
        vehicleId: 'v-deleted-99',
        title: 'Old Vehicle Service',
        cost: 90,
      }),
      maintLog('m-arch-v', {
        vehicleId: 'v-arch',
        title: 'Archived Coupe Service',
        cost: 150,
      }),
    ]);

    renderPage('/maintenance');

    // 1. Deleted vehicle fallback option
    fireEvent.click(
      await screen.findByRole('button', { name: 'maintenance.card.edit Old Vehicle Service' }),
    );
    let dialog = screen.getByRole('dialog');
    let vehicleSelect = within(dialog).getByLabelText(
      'maintenance.form.vehicle',
    ) as HTMLSelectElement;
    expect(vehicleSelect.value).toBe('v-deleted-99');

    fireEvent.change(within(dialog).getByLabelText('maintenance.form.title'), {
      target: { value: 'Updated Old Vehicle Service' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'maintenance.form.save' }));

    await waitFor(() => expect(updateMaintenanceLog).toHaveBeenCalledTimes(1));
    expect(vi.mocked(updateMaintenanceLog).mock.calls[0][1]).toMatchObject({
      vehicleId: 'v-deleted-99',
      title: 'Updated Old Vehicle Service',
    });

    // 2. Archived vehicle fallback option
    fireEvent.click(
      screen.getByRole('button', { name: 'maintenance.card.edit Archived Coupe Service' }),
    );
    dialog = screen.getByRole('dialog');
    vehicleSelect = within(dialog).getByLabelText(
      'maintenance.form.vehicle',
    ) as HTMLSelectElement;
    expect(vehicleSelect.value).toBe('v-arch');
    fireEvent.click(within(dialog).getByRole('button', { name: 'maintenance.form.save' }));
    await waitFor(() => expect(updateMaintenanceLog).toHaveBeenCalledTimes(2));
    expect(vi.mocked(updateMaintenanceLog).mock.calls[1][1]).toMatchObject({
      vehicleId: 'v-arch',
    });

    // 3. Filtering page to v2 still preserves v1 odometer hint in MaintenanceSheet
    fireEvent.change(screen.getByLabelText('maintenance.filters.vehicle'), {
      target: { value: 'v2' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'maintenance.logService' }));
    dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.vehicle'), {
      target: { value: 'v1' },
    });
    expect(
      within(dialog).getByText('maintenance.form.odometerHint(value=44000,unit=km)'),
    ).toBeInTheDocument();
  });

  it('surfaces a dismissible error banner if handleDelete fails', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      maintLog('m-del-fail', { title: 'Failing Delete' }),
    ]);
    vi.mocked(deleteMaintenanceLog).mockRejectedValueOnce(new Error('delete failed'));

    renderPage('/maintenance');

    fireEvent.click(
      await screen.findByRole('button', { name: 'maintenance.card.delete Failing Delete' }),
    );

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('maintenance.loadError');

    fireEvent.click(within(alert).getByRole('button', { name: 'maintenance.form.close' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    errSpy.mockRestore();
  });

  it('surfaces a non-blocking warning alert when fuelLogsQuery fails while keeping maintenance records visible', async () => {
    vi.mocked(fetchLogsSince).mockRejectedValue(new Error('fuel logs unavailable'));
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      maintLog('m1', { title: 'Still Visible Service' }),
    ]);

    renderPage('/maintenance');

    await waitFor(() =>
      expect(screen.getByText('Still Visible Service')).toBeInTheDocument(),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('history.loadError');
  });

  it('cleans up newly uploaded receipt if save fails, and cleans up replaced receipt on edit success', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      maintLog('m-rec', {
        title: 'Receipt Job',
        receiptUrl: 'https://example.com/old-receipt.jpg',
      }),
    ]);

    renderPage('/maintenance');

    // 1. Create failure cleans up newly uploaded receipt
    const logButtons = await screen.findAllByRole('button', { name: 'maintenance.logService' });
    fireEvent.click(logButtons[0]);
    let dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.title'), {
      target: { value: 'Failed Create' },
    });
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.cost'), {
      target: { value: '80' },
    });
    const fileInput1 = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput1, {
      target: { files: [new File(['img1'], 'new1.jpg', { type: 'image/jpeg' })] },
    });
    vi.mocked(uploadReceipt).mockResolvedValueOnce('https://example.com/orphan.jpg');
    vi.mocked(addMaintenanceLog).mockRejectedValueOnce(new Error('write error'));
    fireEvent.click(within(dialog).getByRole('button', { name: 'maintenance.form.save' }));

    await waitFor(() =>
      expect(deleteReceipt).toHaveBeenCalledWith('https://example.com/orphan.jpg'),
    );
    expect(within(dialog).getByRole('alert')).toHaveTextContent('maintenance.form.saveError');
    fireEvent.click(within(dialog).getByRole('button', { name: 'maintenance.form.cancel' }));

    // 2. Edit success with replacement receipt deletes the old receipt
    vi.mocked(deleteReceipt).mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'maintenance.card.edit Receipt Job' }));
    dialog = screen.getByRole('dialog');
    const fileInput2 = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(fileInput2, {
      target: { files: [new File(['img2'], 'new2.jpg', { type: 'image/jpeg' })] },
    });
    vi.mocked(uploadReceipt).mockResolvedValueOnce('https://example.com/replacement.jpg');
    fireEvent.click(within(dialog).getByRole('button', { name: 'maintenance.form.save' }));

    await waitFor(() => expect(updateMaintenanceLog).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(deleteReceipt).toHaveBeenCalledWith('https://example.com/old-receipt.jpg'),
    );
    errSpy.mockRestore();
  });

  it('creates, updates, clears, filters, and renders trip purpose badges on maintenance records, and opens Tax Report modal', async () => {
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      maintLog('m-biz', { title: 'Business Tyres', purpose: 'business' }),
      maintLog('m-untagged', { title: 'Untagged Wash' }),
    ]);

    renderPage('/maintenance');

    await waitFor(() => expect(screen.getByText('Business Tyres')).toBeInTheDocument());
    expect(screen.getByTestId('purpose-badge-business')).toHaveTextContent('purpose.business');
    expect(screen.getByText('Untagged Wash')).toBeInTheDocument();

    // Filter by purpose
    const purposeSelect = screen.getByLabelText('purpose.label');
    fireEvent.change(purposeSelect, { target: { value: 'business' } });
    expect(screen.getByText('Business Tyres')).toBeInTheDocument();
    expect(screen.queryByText('Untagged Wash')).not.toBeInTheDocument();

    fireEvent.change(purposeSelect, { target: { value: 'untagged' } });
    expect(screen.queryByText('Business Tyres')).not.toBeInTheDocument();
    expect(screen.getByText('Untagged Wash')).toBeInTheDocument();

    fireEvent.change(purposeSelect, { target: { value: '' } });
    expect(screen.getByText('Business Tyres')).toBeInTheDocument();

    // Edit record and clear purpose -> purpose: null
    fireEvent.click(screen.getByRole('button', { name: 'maintenance.card.edit Business Tyres' }));
    let dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'purpose.business' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(dialog).getByRole('button', { name: 'purpose.clear' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'maintenance.form.save' }));

    await waitFor(() => expect(updateMaintenanceLog).toHaveBeenCalledTimes(1));
    expect(vi.mocked(updateMaintenanceLog).mock.calls[0][1]).toMatchObject({ purpose: null });

    // Create record with purpose: 'commute'
    fireEvent.click(screen.getByRole('button', { name: 'maintenance.logService' }));
    dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.title'), {
      target: { value: 'Commute Service' },
    });
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.cost'), {
      target: { value: '90' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'purpose.commute' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'maintenance.form.save' }));

    await waitFor(() => expect(addMaintenanceLog).toHaveBeenCalledTimes(1));
    expect(vi.mocked(addMaintenanceLog).mock.calls[0][0]).toMatchObject({
      title: 'Commute Service',
      purpose: 'commute',
    });

    // Open Tax Report modal
    fireEvent.click(screen.getByRole('button', { name: 'taxReport.button' }));
    const taxDialog = await screen.findByRole('dialog');
    expect(taxDialog).toHaveTextContent('taxReport.title');
    fireEvent.click(within(taxDialog).getByRole('button', { name: 'taxReport.close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('scopes reminders to selected vehicle and prefills MaintenanceSheet when clicking Log done', async () => {
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      maintLog('m-v1', {
        vehicleId: 'v1',
        category: 'oil_change',
        title: 'Car 1 Oil Change',
        nextDueDate: tsDaysFromNow(-3),
      }),
      maintLog('m-v2', {
        vehicleId: 'v2',
        category: 'brakes',
        title: 'Van 2 Brakes',
        nextDueDate: tsDaysFromNow(5),
      }),
    ]);

    renderPage('/maintenance');

    const remindersSection = await screen.findByRole('region', {
      name: 'maintenance.reminders.title',
    });
    expect(within(remindersSection).getByText('Car 1 Oil Change')).toBeInTheDocument();
    expect(within(remindersSection).getByText('Van 2 Brakes')).toBeInTheDocument();

    // Filter to v2 -> only Van 2 Brakes reminder remains in reminders section
    fireEvent.change(screen.getByLabelText('maintenance.filters.vehicle'), {
      target: { value: 'v2' },
    });
    expect(within(remindersSection).getByText('Van 2 Brakes')).toBeInTheDocument();
    expect(within(remindersSection).queryByText('Car 1 Oil Change')).not.toBeInTheDocument();

    // Click "Log done" on the reminder card -> opens prefilled MaintenanceSheet
    fireEvent.click(
      within(remindersSection).getByRole('button', {
        name: 'maintenance.reminders.logDone — Van 2 Brakes',
      }),
    );
    const dialog = screen.getByRole('dialog');
    expect((within(dialog).getByLabelText('maintenance.form.vehicle') as HTMLSelectElement).value).toBe('v2');
    expect((within(dialog).getByLabelText('maintenance.form.category') as HTMLSelectElement).value).toBe('brakes');
    expect((within(dialog).getByLabelText('maintenance.form.title') as HTMLInputElement).value).toBe('Van 2 Brakes');

    fireEvent.change(within(dialog).getByLabelText('maintenance.form.cost'), {
      target: { value: '180' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'maintenance.form.save' }));

    await waitFor(() => expect(addMaintenanceLog).toHaveBeenCalledTimes(1));
    expect(vi.mocked(addMaintenanceLog).mock.calls[0][0]).toMatchObject({
      vehicleId: 'v2',
      category: 'brakes',
      title: 'Van 2 Brakes',
      cost: 180,
    });
  });

  it('auto-opens MaintenanceSheet ONCE for ?action=new&vehicleId=v2&category=tyres&title=Rotation', async () => {
    renderPage('/maintenance?action=new&vehicleId=v2&category=tyres&title=Rotation');

    const dialog = await screen.findByRole('dialog');
    expect((within(dialog).getByLabelText('maintenance.form.vehicle') as HTMLSelectElement).value).toBe('v2');
    expect((within(dialog).getByLabelText('maintenance.form.category') as HTMLSelectElement).value).toBe('tyres');
    expect((within(dialog).getByLabelText('maintenance.form.title') as HTMLInputElement).value).toBe('Rotation');

    // Closing the sheet must not re-open it
    fireEvent.click(within(dialog).getByRole('button', { name: 'maintenance.form.cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('renders actionable empty states for 0 vehicles, 0 records, and 0 filtered matches', async () => {
    // 1. 0 active vehicles -> Profile link CTA
    vi.mocked(fetchVehicles).mockResolvedValueOnce([]);
    const firstRender = renderPage('/maintenance');
    expect(await screen.findByText('maintenance.emptyState.noVehicles')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'maintenance.emptyState.goToProfile' })).toHaveAttribute(
      'href',
      '/profile',
    );
    firstRender.unmount();

    // 2. Active vehicles with 0 records -> hides filters card and renders single inline Log Service CTA
    vi.mocked(fetchVehicles).mockResolvedValue([vehicle('v1')]);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([]);
    const secondRender = renderPage('/maintenance');
    const emptyRecordsCard = await screen.findByTestId('maintenance-empty-records');
    expect(screen.queryByLabelText('maintenance.filters.vehicle')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'maintenance.logService' })).toHaveLength(1);
    expect(within(emptyRecordsCard).getByText('maintenance.emptyState.heading')).toBeInTheDocument();
    fireEvent.click(within(emptyRecordsCard).getByRole('button', { name: 'maintenance.logService' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    secondRender.unmount();

    // 3. Records exist but filters match none -> Clear filters resets all filters
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      maintLog('m1', { vehicleId: 'v1', category: 'oil_change', title: 'Oil Filter' }),
    ]);
    renderPage('/maintenance');
    await waitFor(() => expect(screen.getByText('Oil Filter')).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText('maintenance.filters.category'), {
      target: { value: 'tyres' },
    });
    expect(screen.getByText('maintenance.emptyState.noMatches')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'maintenance.filters.clear' }));
    expect(screen.getByText('Oil Filter')).toBeInTheDocument();
  });

  it('shows dismissible online confirmation banners after creating and updating a record', async () => {
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      maintLog('m1', { title: 'Initial Service', cost: 100 }),
    ]);

    renderPage('/maintenance');

    fireEvent.click(await screen.findByRole('button', { name: 'maintenance.logService' }));
    let dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.title'), {
      target: { value: 'Wiper Blades' },
    });
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.cost'), {
      target: { value: '40' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'maintenance.form.save' }));

    const savedBanner = await screen.findByRole('status');
    expect(savedBanner).toHaveTextContent('maintenance.messages.savedSuccess');
    fireEvent.click(within(savedBanner).getByRole('button', { name: 'maintenance.form.close' }));
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'maintenance.card.edit Initial Service' }));
    dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.cost'), {
      target: { value: '110' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'maintenance.form.save' }));

    const updatedBanner = await screen.findByRole('status');
    expect(updatedBanner).toHaveTextContent('maintenance.messages.updatedSuccess');
  });

  it('moves focus into MaintenanceSheet on open, traps Tab/Shift+Tab, and restores focus to trigger on close', async () => {
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      maintLog('m1', { title: 'Focus Test Service', cost: 50 }),
    ]);

    renderPage('/maintenance');

    const openBtn = await screen.findByRole('button', { name: 'maintenance.logService' });
    openBtn.focus();
    expect(document.activeElement).toBe(openBtn);

    fireEvent.click(openBtn);
    const dialog = screen.getByRole('dialog');
    const panel = dialog.firstElementChild as HTMLElement;
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(panel);

    const closeBtn = within(dialog).getByRole('button', { name: 'maintenance.form.close' });
    const saveBtn = within(dialog).getByRole('button', { name: 'maintenance.form.save' });

    saveBtn.focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(document.activeElement).toBe(closeBtn);

    closeBtn.focus();
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(saveBtn);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(openBtn);
  });

  it('ignores non-http(s) providerUrl on cards and rejects unsafe providerUrl in form', async () => {
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      maintLog('m-unsafe', {
        title: 'Unsafe Link Log',
        provider: 'Sketchy Garage',
        providerUrl: 'javascript:alert(1)',
        location: 'Dublin',
      }),
      maintLog('m-only-url', {
        category: 'upkeep',
        title: 'Applegreen Wash',
        providerUrl: 'https://maps.google.com/?q=Applegreen+Santry',
      }),
    ]);

    renderPage('/maintenance');

    await waitFor(() => expect(screen.getByText('Sketchy Garage')).toBeInTheDocument());
    expect(screen.queryByRole('link', { name: 'Sketchy Garage' })).not.toBeInTheDocument();
    expect(screen.getByText('Dublin')).toBeInTheDocument();

    const fallbackLink = screen.getByRole('link', { name: 'maintenance.card.openLink' });
    expect(fallbackLink).toHaveAttribute('href', 'https://maps.google.com/?q=Applegreen+Santry');
    expect(fallbackLink).toHaveAttribute('target', '_blank');

    fireEvent.click(screen.getByRole('button', { name: 'maintenance.logService' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.title'), {
      target: { value: 'Wipers' },
    });
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.cost'), {
      target: { value: '20' },
    });
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.providerUrl'), {
      target: { value: 'javascript:alert(1)' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'maintenance.form.save' }));

    expect(within(dialog).getByRole('alert')).toHaveTextContent('maintenance.form.invalidUrl');
    expect(addMaintenanceLog).not.toHaveBeenCalled();
  });
});
