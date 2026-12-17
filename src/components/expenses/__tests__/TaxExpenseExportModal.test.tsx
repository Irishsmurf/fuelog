import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Timestamp } from 'firebase/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KM_PER_MILE, type DistanceUnit } from '@fuelog/core';
import TaxExpenseExportModal from '../TaxExpenseExportModal';
import { fetchAllLogs } from '../../../data/logs';
import { fetchMaintenanceLogs } from '../../../data/maintenance';
import { fetchVehicles } from '../../../data/vehicles';
import { exportTaxExpensePdf } from '../../../utils/expenseExport';
import type { Log, MaintenanceLog, Vehicle } from '../../../utils/types';

const mockT = vi.hoisted(() =>
  vi.fn((key: string, opts?: Record<string, unknown>) => {
    if (!opts) return key;
    const params = Object.entries(opts)
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(',');
    return params ? `${key}(${params})` : key;
  }),
);

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockT }),
}));

const auth = vi.hoisted(() => ({
  user: { uid: 'u1' } as { uid: string } | null,
  profile: { homeCurrency: 'EUR', distanceUnit: 'km' as DistanceUnit },
}));

vi.mock('../../../context/AuthContext', () => ({
  useAuth: () => auth,
}));

vi.mock('../../../firebase/config', () => ({ db: {}, storage: {} }));

vi.mock('../../../data/logs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/logs')>();
  return { ...actual, fetchAllLogs: vi.fn() };
});

vi.mock('../../../data/maintenance', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/maintenance')>();
  return { ...actual, fetchMaintenanceLogs: vi.fn() };
});

vi.mock('../../../data/vehicles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../data/vehicles')>();
  return { ...actual, fetchVehicles: vi.fn() };
});

vi.mock('../../../utils/expenseExport', () => ({
  exportTaxExpensePdf: vi.fn().mockResolvedValue(undefined),
}));

const tsUtc = (iso: string) => Timestamp.fromDate(new Date(iso));

const vehicles: Vehicle[] = [
  {
    id: 'v1',
    userId: 'u1',
    name: 'Golf',
    make: 'VW',
    model: 'Golf',
    year: '2022',
    fuelType: 'Petrol',
    isDefault: true,
  },
  {
    id: 'v2',
    userId: 'u1',
    name: 'Van',
    make: 'Ford',
    model: 'Transit',
    year: '2021',
    fuelType: 'Diesel',
    isDefault: false,
  },
];

const fuel2026: Log[] = [
  {
    id: 'f1',
    userId: 'u1',
    vehicleId: 'v1',
    timestamp: tsUtc('2026-03-10T10:00:00Z'),
    brand: 'Circle K',
    cost: 60,
    distanceKm: 400,
    fuelAmountLiters: 35,
    purpose: 'business',
    homeCurrency: 'EUR',
  },
  {
    id: 'f2',
    userId: 'u1',
    vehicleId: 'v2',
    timestamp: tsUtc('2026-04-12T10:00:00Z'),
    brand: 'Shell',
    cost: 40,
    distanceKm: 200,
    fuelAmountLiters: 25,
    purpose: 'personal',
    homeCurrency: 'EUR',
  },
];

const maint2026: MaintenanceLog[] = [
  {
    id: 'm1',
    userId: 'u1',
    vehicleId: 'v1',
    timestamp: tsUtc('2026-05-01T10:00:00Z'),
    category: 'service',
    title: 'Annual Service',
    cost: 150,
    purpose: 'business',
    homeCurrency: 'EUR',
  },
  {
    id: 'm2',
    userId: 'u1',
    vehicleId: 'v2',
    timestamp: tsUtc('2025-11-01T10:00:00Z'),
    category: 'tyres',
    title: '2025 Winter Tyres',
    cost: 300,
    purpose: 'commute',
    homeCurrency: 'EUR',
  },
];

function renderModal(props: Partial<React.ComponentProps<typeof TaxExpenseExportModal>> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onClose = props.onClose ?? vi.fn();
  return {
    onClose,
    ...render(
      <QueryClientProvider client={client}>
        <TaxExpenseExportModal initialYear={2026} onClose={onClose} {...props} />
      </QueryClientProvider>,
    ),
  };
}

describe('TaxExpenseExportModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.user = { uid: 'u1' };
    auth.profile = { homeCurrency: 'EUR', distanceUnit: 'km' };
    vi.mocked(fetchVehicles).mockResolvedValue(vehicles);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue(maint2026);
    vi.mocked(fetchAllLogs).mockResolvedValue({ logs: fuel2026, truncated: false });
    vi.mocked(exportTaxExpensePdf).mockResolvedValue(undefined);
  });

  it('shows loading state and then renders summary KPIs, purpose breakdown, and filters dynamically by vehicle, purpose, and year', async () => {
    renderModal();

    expect(screen.getByText('taxReport.loading')).toBeInTheDocument();

    await waitFor(() => expect(screen.getByText('€250.00')).toBeInTheDocument());
    expect(fetchAllLogs).toHaveBeenCalledWith('u1', {
      startTimestampMs: Date.UTC(2026, 0, 1),
      endTimestampMs: Date.UTC(2027, 0, 1),
    });

    // Total €250 (60 + 40 fuel + 150 maint), Fuel €100, Maint €150, Distance 600.0 km, Entries 3
    expect(screen.getByText('€100.00')).toBeInTheDocument();
    expect(screen.getAllByText('€150.00').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('600.0 km')).toBeInTheDocument();
    expect(screen.getByText('taxReport.byPurposeTitle')).toBeInTheDocument();

    // Filter by purpose = business -> f1 (€60) + m1 (€150) = €210.00
    fireEvent.change(screen.getByLabelText('taxReport.purposeLabel'), {
      target: { value: 'business' },
    });
    expect(screen.getAllByText('€210.00').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('400.0 km').length).toBeGreaterThanOrEqual(1);

    // Filter by vehicle = v2 while purpose = business -> 0 entries -> empty state
    fireEvent.change(screen.getByLabelText('taxReport.vehicleLabel'), {
      target: { value: 'v2' },
    });
    expect(screen.getByText('taxReport.empty(year=2026)')).toBeInTheDocument();

    // Switch back to all vehicles & all purposes, then switch year to 2025 -> triggers new fetchAllLogs query
    fireEvent.change(screen.getByLabelText('taxReport.vehicleLabel'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('taxReport.purposeLabel'), { target: { value: 'all' } });
    vi.mocked(fetchAllLogs).mockResolvedValueOnce({ logs: [], truncated: false });

    fireEvent.change(screen.getByLabelText('taxReport.yearLabel'), {
      target: { value: '2025' },
    });

    await waitFor(() =>
      expect(fetchAllLogs).toHaveBeenCalledWith('u1', {
        startTimestampMs: Date.UTC(2025, 0, 1),
        endTimestampMs: Date.UTC(2026, 0, 1),
      }),
    );
    await waitFor(() => expect(screen.getAllByText('€300.00').length).toBeGreaterThanOrEqual(1));
    expect(screen.getByText('2025 Winter Tyres')).toBeInTheDocument();
  });

  it('shows error state when fetching logs fails', async () => {
    vi.mocked(fetchAllLogs).mockRejectedValue(new Error('network error'));

    renderModal();

    expect(await screen.findByRole('alert')).toHaveTextContent('taxReport.error');
    expect(screen.getByRole('button', { name: 'taxReport.downloadCsv' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'taxReport.downloadPdf' })).toBeDisabled();
  });

  it('shows mixed currency notice when entries span multiple home currencies', async () => {
    vi.mocked(fetchAllLogs).mockResolvedValue({
      logs: [
        { ...fuel2026[0], homeCurrency: 'EUR' },
        { ...fuel2026[1], homeCurrency: 'USD' },
      ],
      truncated: false,
    });

    renderModal();

    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('taxReport.mixedCurrencyNotice(currencies=EUR, USD)');
  });

  it('downloads CSV with converted distances and triggers lazy PDF export', async () => {
    auth.profile = { homeCurrency: 'EUR', distanceUnit: 'mi' };
    vi.mocked(fetchAllLogs).mockResolvedValue({
      logs: [{ ...fuel2026[0], distanceKm: 100 * KM_PER_MILE }],
      truncated: false,
    });
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([]);

    let capturedBlob: Blob | null = null;
    const createObjectURL = vi.fn((blob: Blob) => {
      capturedBlob = blob;
      return 'blob:mock-csv';
    });
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });

    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    renderModal();

    await waitFor(() => expect(screen.getAllByText('100.0 mi').length).toBeGreaterThanOrEqual(1));

    fireEvent.click(screen.getByRole('button', { name: 'taxReport.downloadCsv' }));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-csv');
    expect(capturedBlob).not.toBeNull();
    const csvText = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(capturedBlob!);
    });
    expect(csvText).toContain('Date,Kind,Purpose,Vehicle,BrandOrTitle,Cost,HomeCurrency');
    expect(csvText).toContain('2026-03-10,fuel,business,Golf,Circle K,60.00,EUR,,,100.0,mi,35.00,');

    fireEvent.click(screen.getByRole('button', { name: 'taxReport.downloadPdf' }));
    await waitFor(() => expect(exportTaxExpensePdf).toHaveBeenCalledTimes(1));
    expect(vi.mocked(exportTaxExpensePdf).mock.calls[0][0]).toMatchObject({
      distanceUnit: 'mi',
      filename: 'fuelog-expenses-2026.pdf',
      summary: expect.objectContaining({ year: 2026, totalCost: 60 }),
    });

    clickSpy.mockRestore();
  });

  it('surfaces an error alert if PDF export fails', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(exportTaxExpensePdf).mockRejectedValueOnce(new Error('pdf failed'));

    renderModal();

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'taxReport.downloadPdf' })).toBeEnabled(),
    );

    fireEvent.click(screen.getByRole('button', { name: 'taxReport.downloadPdf' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('taxReport.error');
    errSpy.mockRestore();
  });
});
