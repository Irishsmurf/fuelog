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
import { fetchLogsSince } from '../../data/logs';
import { fetchVehicles } from '../../data/vehicles';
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
  return { ...actual, fetchLogsSince: vi.fn() };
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
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([]);
    vi.mocked(addMaintenanceLog).mockResolvedValue('m-created');
    vi.mocked(updateMaintenanceLog).mockResolvedValue(undefined);
    vi.mocked(deleteMaintenanceLog).mockResolvedValue(undefined);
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

    await waitFor(() => expect(screen.getByText('$200.00')).toBeInTheDocument());
    expect(screen.getByText('$80.00')).toBeInTheDocument();
    expect(screen.getAllByText('$120.00').length).toBeGreaterThanOrEqual(2);
    // 200 / 1000 mi = $0.200 / mi
    expect(screen.getByText('maintenance.tco.costPerUnit(unit=mi)')).toBeInTheDocument();
    expect(screen.getByText('$0.200')).toBeInTheDocument();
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

    await waitFor(() => expect(screen.getByText('€300.00')).toBeInTheDocument());
    // 150 / 300 = 50% fuel, 50% maintenance; 300 / 1000 km = 0.300/km
    expect(screen.getAllByText('€150.00').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('50.0%')).toHaveLength(2);
    expect(screen.getByText('€0.300')).toBeInTheDocument();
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

    // Filter by vehicle triggers query with vehicleId
    fireEvent.change(vehicleSelect, { target: { value: 'v1' } });
    await waitFor(() => expect(fetchMaintenanceLogs).toHaveBeenCalledWith('user-1', 'v1'));
  });

  it('pre-filters by ?vehicleId= query parameter inside Router', async () => {
    renderPage('/maintenance?vehicleId=v2');

    await waitFor(() => expect(fetchMaintenanceLogs).toHaveBeenCalledWith('user-1', 'v2'));
    const vehicleSelect = (await screen.findByLabelText(
      'maintenance.filters.vehicle',
    )) as HTMLSelectElement;
    expect(vehicleSelect.value).toBe('v2');
  });

  it('renders standalone without Router and reads window.location.search', async () => {
    const originalSearch = window.location.search;
    window.history.replaceState({}, '', '/maintenance?vehicleId=v2');
    try {
      renderPage();
      await waitFor(() => expect(fetchMaintenanceLogs).toHaveBeenCalledWith('user-1', 'v2'));
      const vehicleSelect = (await screen.findByLabelText(
        'maintenance.filters.vehicle',
      )) as HTMLSelectElement;
      expect(vehicleSelect.value).toBe('v2');
    } finally {
      window.history.replaceState({}, '', `/${originalSearch}`);
    }
  });

  it('creates a service record via MaintenanceSheet with smart presets and mi->km conversion', async () => {
    auth.profile = { homeCurrency: 'USD', distanceUnit: 'mi' };
    vi.mocked(fetchLogsSince).mockResolvedValue([
      fuelLog('f1', { vehicleId: 'v1', odometerKm: 20000 * KM_PER_MILE }),
    ]);

    renderPage('/maintenance');

    fireEvent.click(await screen.findByRole('button', { name: 'maintenance.logService' }));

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

    // Open receipt modal
    fireEvent.click(screen.getByRole('button', { name: 'maintenance.card.viewReceipt' }));
    expect(screen.getByRole('dialog', { name: 'logCard.receipt' })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'logCard.receipt' })).not.toBeInTheDocument();

    // Open Edit sheet and clear provider + nextDueOdometerKm
    fireEvent.click(editBtn);
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.title'), {
      target: { value: 'Front Brake Job' },
    });
    fireEvent.change(within(dialog).getByLabelText('maintenance.form.provider'), {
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
});
