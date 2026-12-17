import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import HistoryPage from '../HistoryPage';
import { fetchLogsPage, fetchAllLogs, updateLog, type LogsPage } from '../../data/logs';
import { fetchMaintenanceLogs } from '../../data/maintenance';
import {
  fetchUserStations,
  fetchVehicles,
  fetchStationById,
  getLastOdometerReading,
  getNextOdometerReading,
} from '../../firebase/firestoreService';
import { exportLogsToPDF } from '../../utils/pdfExport';
import type { Log } from '../../utils/types';

const mockT = vi.hoisted(() =>
  vi.fn((key: string, opts?: Record<string, unknown>) =>
    opts && 'defaultValue' in opts ? (opts.defaultValue as string) : key,
  ),
);
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: mockT }) }));
const auth = vi.hoisted(() => ({
  user: { uid: 'u1', email: 'a@b.c' },
  profile: { homeCurrency: 'EUR' } as {
    homeCurrency: string;
    efficiencyUnit?: 'L/100km' | 'mpg_uk' | 'mpg_us' | 'km/L';
    distanceUnit?: 'km' | 'mi';
  },
}));
vi.mock('../../context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../../context/ThemeContext', () => ({ useTheme: () => ({ theme: 'light' }) }));
vi.mock('../../firebase/config', () => ({ db: {} }));
vi.mock('../../firebase/firestoreService', () => ({
  fetchUserStations: vi.fn().mockResolvedValue([]),
  fetchVehicles: vi.fn().mockResolvedValue([]),
  fetchStationById: vi.fn().mockResolvedValue(null),
  getLastOdometerReading: vi.fn().mockResolvedValue(null),
  getNextOdometerReading: vi.fn().mockResolvedValue(null),
}));
vi.mock('../../utils/pdfExport', () => ({ exportLogsToPDF: vi.fn() }));
vi.mock('../../components/LogCard', () => ({ default: () => <div data-testid="log-card" /> }));
const mockLocationPicker = vi.hoisted(() => vi.fn());
vi.mock('../../components/LocationPicker', () => ({
  default: (props: { value: { latitude: number; longitude: number } | null }) => {
    mockLocationPicker(props);
    return null;
  },
}));
vi.mock('../../components/ImageUpload', () => ({ default: () => null }));
vi.mock('../../components/ReceiptModal', () => ({ default: () => null }));
vi.mock('../../data/logs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/logs')>();
  return { ...actual, fetchLogsPage: vi.fn(), fetchAllLogs: vi.fn(), updateLog: vi.fn().mockResolvedValue(undefined) };
});
vi.mock('../../data/maintenance', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/maintenance')>();
  return { ...actual, fetchMaintenanceLogs: vi.fn() };
});

const ts = (d: string) =>
  ({ toDate: () => new Date(d), toMillis: () => new Date(d).getTime() }) as unknown as Log['timestamp'];
const log = (id: string, brand = 'Esso', extra: Partial<Log> = {}) => ({
  id,
  userId: 'u1',
  timestamp: ts('2026-11-01T10:00:00Z'),
  brand,
  cost: 50,
  distanceKm: 400,
  fuelAmountLiters: 30,
  ...extra,
}) as unknown as Log;
const cursor = { id: 'cursor-1' };

/** The export button renders (disabled) before the first page loads. */
async function enabledExportButton() {
  const button = await screen.findByRole('button', { name: /exportPdf/ });
  await waitFor(() => expect(button).toBeEnabled());
  return button;
}

function renderPage(initialEntry?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const content = initialEntry ? (
    <MemoryRouter initialEntries={[initialEntry]}>
      <HistoryPage />
    </MemoryRouter>
  ) : (
    <HistoryPage />
  );
  return render(<QueryClientProvider client={client}>{content}</QueryClientProvider>);
}

describe('HistoryPage (data layer)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.profile = { homeCurrency: 'EUR' };
    vi.mocked(fetchUserStations).mockResolvedValue([]);
    vi.mocked(fetchVehicles).mockResolvedValue([]);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([]);
    vi.mocked(fetchAllLogs).mockResolvedValue({ logs: [], truncated: false });
    vi.mocked(fetchStationById).mockResolvedValue(null);
    vi.mocked(getLastOdometerReading).mockResolvedValue(null);
    vi.mocked(getNextOdometerReading).mockResolvedValue(null);
    Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true });
  });

  it('shows the first page and loads the next one from the returned cursor', async () => {
    vi.mocked(fetchLogsPage)
      .mockResolvedValueOnce({ logs: [log('a'), log('b')], nextCursor: cursor as never, brands: ['Esso'] })
      .mockResolvedValueOnce({ logs: [log('c')], nextCursor: null, brands: ['Esso'] });
    renderPage();

    const loadMore = await screen.findByRole('button', { name: 'Load More' });
    fireEvent.click(loadMore);

    await waitFor(() => expect(fetchLogsPage).toHaveBeenCalledTimes(2));
    expect(vi.mocked(fetchLogsPage).mock.calls[1][2]).toBe(cursor);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Load More' })).not.toBeInTheDocument());
  });

  it('keeps every seen brand in the filter while a brand is selected', async () => {
    vi.mocked(fetchLogsPage).mockImplementation(async (_uid, filters) => (
      filters.brand === 'Shell'
        ? { logs: [log('s', 'Shell')], nextCursor: null, brands: ['Shell'] }
        : { logs: [log('a', 'Esso'), log('b', 'Shell')], nextCursor: null, brands: ['Shell', 'Esso'] }
    ));
    renderPage();

    const brandSelect = () => screen.getByLabelText('history.filters.brand') as HTMLSelectElement;
    const options = () => Array.from(brandSelect().options).map(o => o.value).filter(Boolean);
    await waitFor(() => expect(options()).toEqual(['Esso', 'Shell']));

    fireEvent.change(brandSelect(), { target: { value: 'Shell' } });
    const lastCall = () => vi.mocked(fetchLogsPage).mock.calls[vi.mocked(fetchLogsPage).mock.calls.length - 1];
    await waitFor(() => expect(lastCall()[1].brand).toBe('Shell'));
    // Narrowing to one brand must not drop the other option from the dropdown.
    expect(options()).toEqual(['Esso', 'Shell']);
  });

  it('exports every matching log, not just the loaded page', async () => {
    vi.mocked(fetchLogsPage).mockResolvedValue({ logs: [log('a')], nextCursor: cursor as never, brands: ['Esso'] });
    const all = Array.from({ length: 120 }, (_, i) => log(`l${i}`));
    vi.mocked(fetchAllLogs).mockResolvedValue({ logs: all as never, truncated: false });
    renderPage();

    fireEvent.click(await enabledExportButton());

    await waitFor(() => expect(exportLogsToPDF).toHaveBeenCalled());
    expect(fetchAllLogs).toHaveBeenCalledWith('u1', expect.any(Object));
    expect(vi.mocked(exportLogsToPDF).mock.calls[0][0]).toHaveLength(120);
  });

  it('skips the extra fetch when everything is already loaded', async () => {
    vi.mocked(fetchLogsPage).mockResolvedValue({ logs: [log('a'), log('b')], nextCursor: null, brands: ['Esso'] });
    renderPage();

    fireEvent.click(await enabledExportButton());

    await waitFor(() => expect(exportLogsToPDF).toHaveBeenCalled());
    expect(fetchAllLogs).not.toHaveBeenCalled();
    expect(vi.mocked(exportLogsToPDF).mock.calls[0][0]).toHaveLength(2);
  });

  it('passes the brand filter to the query instead of filtering loaded rows', async () => {
    vi.mocked(fetchLogsPage).mockResolvedValue({ logs: [log('a', 'Esso'), log('b', 'Shell')], nextCursor: null, brands: ['Esso', 'Shell'] });
    renderPage();
    await screen.findByRole('button', { name: /exportPdf/ });

    const brandSelect = screen.getByLabelText('history.filters.brand');
    await waitFor(() => expect(brandSelect.querySelector('option[value="Shell"]')).not.toBeNull());
    fireEvent.change(brandSelect, { target: { value: 'Shell' } });

    await waitFor(() => {
      const calls = vi.mocked(fetchLogsPage).mock.calls;
      const lastCall = calls[calls.length - 1];
      expect(lastCall[1]).toMatchObject({ brand: 'Shell' });
    });
  });

  describe('editing fill type', () => {
    const openAndSave = async (choose?: () => void) => {
      renderPage();
      fireEvent.click(await screen.findByTitle('history.table.editLog'));
      choose?.();
      fireEvent.click(screen.getByRole('button', { name: 'history.edit.save' }));
      await waitFor(() => expect(updateLog).toHaveBeenCalledTimes(1));
      return vi.mocked(updateLog).mock.calls[0][1];
    };

    it('does not stamp a legacy log with fillType when it is saved unchanged', async () => {
      vi.mocked(fetchLogsPage).mockResolvedValue({ logs: [log('a')], nextCursor: null, brands: ['Esso'] });
      const updates = await openAndSave();
      expect(updates).not.toHaveProperty('fillType');
      expect(updates).not.toHaveProperty('missedPrevious');
    });

    it('saves a partial fill and a missed previous fill-up', async () => {
      vi.mocked(fetchLogsPage).mockResolvedValue({ logs: [log('a')], nextCursor: null, brands: ['Esso'] });
      const updates = await openAndSave(() => {
        fireEvent.click(screen.getByRole('radio', { name: 'quickLog.fields.fillType_partial' }));
        fireEvent.click(screen.getByRole('checkbox', { name: 'quickLog.fields.missedPrevious' }));
      });
      expect(updates).toMatchObject({ fillType: 'partial', missedPrevious: true });
    });
  });

  describe('stationId query sync and summary strip', () => {
    it('syncs ?stationId= from router search params, shows station pill, and clears it on click', async () => {
      vi.mocked(fetchLogsPage).mockImplementation(async (_uid, filters) =>
        filters.stationId === 'st-1'
          ? { logs: [log('a', 'Circle K', { stationId: 'st-1' })], nextCursor: null, brands: ['Circle K'] }
          : { logs: [log('a', 'Circle K', { stationId: 'st-1' }), log('b', 'Esso')], nextCursor: null, brands: ['Circle K', 'Esso'] },
      );
      vi.mocked(fetchUserStations).mockResolvedValue([
        { id: 'st-1', osmId: '1', name: 'Circle K M50', latitude: 53.3, longitude: -6.2, logCount: 1 },
      ]);

      renderPage('/history?stationId=st-1');

      await waitFor(() =>
        expect(fetchLogsPage).toHaveBeenCalledWith(
          'u1',
          expect.objectContaining({ stationId: 'st-1' }),
          null,
          25,
        ),
      );
      const pill = await screen.findByTestId('active-station-filter');
      expect(pill).toBeInTheDocument();
      await waitFor(() =>
        expect(mockT).toHaveBeenCalledWith('history.filters.stationActive', { station: 'Circle K M50' }),
      );

      fireEvent.click(screen.getByRole('button', { name: 'history.filters.clearStation' }));

      await waitFor(() =>
        expect(fetchLogsPage).toHaveBeenLastCalledWith(
          'u1',
          expect.objectContaining({ stationId: undefined }),
          null,
          25,
        ),
      );
      expect(screen.queryByTestId('active-station-filter')).not.toBeInTheDocument();
    });

    it('renders the compact summary strip with a /dashboard link inside and outside Router', async () => {
      vi.mocked(fetchLogsPage).mockResolvedValue({
        logs: [log('a', 'Esso', { cost: 60, fuelAmountLiters: 30 })],
        nextCursor: null,
        brands: ['Esso'],
      });

      const { unmount } = renderPage();
      const strip = await screen.findByTestId('history-summary-strip');
      expect(strip).toBeInTheDocument();
      const anchor = screen.getByRole('link', { name: 'history.summaryStrip.fullInsights' });
      expect(anchor).toHaveAttribute('href', '/dashboard');
      expect(mockT).toHaveBeenCalledWith('history.summaryStrip.totalSpent', { symbol: '€', amount: '60.00' });
      expect(mockT).toHaveBeenCalledWith('history.summaryStrip.totalFuel', { amount: '30.00' });
      unmount();

      renderPage('/history');
      await screen.findByTestId('history-summary-strip');
      expect(screen.getByRole('link', { name: 'history.summaryStrip.fullInsights' })).toHaveAttribute(
        'href',
        '/dashboard',
      );
    });
  });

  describe('interval efficiency, units, thumbnails, and PDF options', () => {
    it('shows "-" + badge on partial/missed fills and interval efficiency on closing full fill', async () => {
      auth.profile = { homeCurrency: 'EUR', efficiencyUnit: 'L/100km', distanceUnit: 'km' };
      const logs = [
        log('missed', 'Shell', {
          timestamp: ts('2026-11-03T10:00:00Z'),
          vehicleId: 'v1',
          distanceKm: 100,
          fuelAmountLiters: 10,
          missedPrevious: true,
        }),
        log('full2', 'Esso', {
          timestamp: ts('2026-11-02T10:00:00Z'),
          vehicleId: 'v1',
          distanceKm: 300,
          fuelAmountLiters: 25,
          fillType: 'full',
        }),
        log('partial1', 'Esso', {
          timestamp: ts('2026-11-01T10:00:00Z'),
          vehicleId: 'v1',
          distanceKm: 200,
          fuelAmountLiters: 15,
          fillType: 'partial',
        }),
      ];
      vi.mocked(fetchLogsPage).mockResolvedValue({ logs, nextCursor: null, brands: ['Esso', 'Shell'] });

      renderPage();

      // Closing full fill: (15 + 25) L / (200 + 300) km * 100 = 8.00 L/100km
      expect(await screen.findByText('8.00')).toBeInTheDocument();
      expect(screen.getByText('quickLog.fields.fillType_partial')).toBeInTheDocument();
      expect(screen.getByText('logCard.missedBadge')).toBeInTheDocument();
    });

    it('uses receiptThumbUrl for table thumbnail and passes user units to exportLogsToPDF', async () => {
      auth.profile = { homeCurrency: 'USD', efficiencyUnit: 'mpg_us', distanceUnit: 'mi' };
      vi.mocked(fetchLogsPage).mockResolvedValue({
        logs: [
          log('a', 'Esso', {
            receiptUrl: 'https://example.com/full.jpg',
            receiptThumbUrl: 'https://example.com/thumb.jpg',
          }),
        ],
        nextCursor: null,
        brands: ['Esso'],
      });

      renderPage();

      const thumb = await screen.findByAltText('history.table.receipt');
      expect(thumb).toHaveAttribute('src', 'https://example.com/thumb.jpg');

      fireEvent.click(await enabledExportButton());
      await waitFor(() => expect(exportLogsToPDF).toHaveBeenCalled());
      expect(vi.mocked(exportLogsToPDF).mock.calls[0][6]).toEqual({
        efficiencyUnit: 'mpg_us',
        distanceUnit: 'mi',
      });
    });
  });

  describe('EditLogSheet drawer, collapsed coords, and odometer validation', () => {
    it('closes on Escape and keeps lat/lng inside collapsed details', async () => {
      vi.mocked(fetchLogsPage).mockResolvedValue({ logs: [log('a')], nextCursor: null, brands: ['Esso'] });
      renderPage();

      fireEvent.click(await screen.findByTitle('history.table.editLog'));
      const dialog = screen.getByRole('dialog');
      expect(dialog).toBeInTheDocument();

      const details = screen.getByText('history.edit.advancedCoords').closest('details');
      expect(details).not.toBeNull();
      expect(details).not.toHaveAttribute('open');

      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('passes null to LocationPicker and shows invalidLatitudeError for out-of-bounds manual latitude', async () => {
      vi.mocked(fetchLogsPage).mockResolvedValue({
        logs: [log('a', 'Esso', { latitude: 53.3498, longitude: -6.2603 })],
        nextCursor: null,
        brands: ['Esso'],
      });
      renderPage();

      fireEvent.click(await screen.findByTitle('history.table.editLog'));
      expect(mockLocationPicker).toHaveBeenLastCalledWith(
        expect.objectContaining({ value: { latitude: 53.3498, longitude: -6.2603 } }),
      );

      fireEvent.click(screen.getByText('history.edit.advancedCoords'));
      const latInput = screen.getByLabelText('history.edit.latitude') as HTMLInputElement;
      fireEvent.change(latInput, { target: { value: '999' } });

      expect(mockLocationPicker).toHaveBeenLastCalledWith(
        expect.objectContaining({ value: null }),
      );

      fireEvent.click(screen.getByRole('button', { name: 'history.edit.save' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('history.edit.invalidLatitudeError');
      expect(updateLog).not.toHaveBeenCalled();
    });

    it('renders the unassignedVehicle option when editing a legacy log without vehicleId', async () => {
      vi.mocked(fetchVehicles).mockResolvedValue([
        { id: 'v1', userId: 'u1', name: 'Polo', make: 'VW', model: 'Polo', year: '2020', fuelType: 'Petrol', isDefault: true },
      ]);
      vi.mocked(fetchLogsPage).mockResolvedValue({
        logs: [log('legacy', 'Esso')],
        nextCursor: null,
        brands: ['Esso'],
      });
      renderPage();

      fireEvent.click(await screen.findByTitle('history.table.editLog'));
      const dialog = screen.getByRole('dialog');

      const unassignedOption = await within(dialog).findByRole('option', {
        name: 'history.edit.unassignedVehicle',
      });
      expect(unassignedOption).toBeInTheDocument();
      expect((within(dialog).getByLabelText('history.edit.vehicle') as HTMLSelectElement).value).toBe('');
      expect(within(dialog).getByRole('option', { name: 'Polo' })).toBeInTheDocument();
      expect(
        within(dialog).queryByRole('option', { name: 'history.filters.allVehicles' }),
      ).not.toBeInTheDocument();
    });

    it('derives distance from earlier odometer and blocks out-of-range odometer readings', async () => {
      vi.mocked(fetchVehicles).mockResolvedValue([
        { id: 'v1', userId: 'u1', name: 'Polo', make: 'VW', model: 'Polo', year: '2020', fuelType: 'Petrol', isDefault: true },
      ]);
      const earlier = log('l1', 'Esso', {
        timestamp: ts('2026-11-01T10:00:00Z'),
        vehicleId: 'v1',
        odometerKm: 10000,
      });
      const target = log('l2', 'Shell', {
        timestamp: ts('2026-11-05T10:00:00Z'),
        vehicleId: 'v1',
        odometerKm: 10500,
        distanceKm: 500,
      });
      vi.mocked(fetchLogsPage).mockResolvedValue({ logs: [target, earlier], nextCursor: null, brands: ['Esso', 'Shell'] });
      vi.mocked(getLastOdometerReading).mockResolvedValue(10000);
      vi.mocked(getNextOdometerReading).mockResolvedValue(11000);

      renderPage();

      const editButtons = await screen.findAllByTitle('history.table.editLog');
      fireEvent.click(editButtons[0]);

      await waitFor(() => expect(getNextOdometerReading).toHaveBeenCalled());

      const odoInput = screen.getByLabelText('history.edit.odometer') as HTMLInputElement;
      const distInput = screen.getByLabelText('history.edit.distance') as HTMLInputElement;

      // Updating odometer derives distance from 10000
      fireEvent.change(odoInput, { target: { value: '10650' } });
      expect(distInput.value).toBe('650.0');

      // Lower-bound violation blocks submit
      fireEvent.change(odoInput, { target: { value: '9900' } });
      fireEvent.click(screen.getByRole('button', { name: 'history.edit.save' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('quickLog.fields.odometerErrorLower');
      expect(updateLog).not.toHaveBeenCalled();

      // Upper-bound violation blocks submit
      fireEvent.change(odoInput, { target: { value: '11200' } });
      fireEvent.click(screen.getByRole('button', { name: 'history.edit.save' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('quickLog.fields.odometerErrorHigher');
      expect(updateLog).not.toHaveBeenCalled();
    });

    it('renders EditLogSheet above BottomNav and allows editing a baseline log with distanceKm 0', async () => {
      const baseline = log('base', 'Circle K', {
        timestamp: ts('2026-11-01T10:00:00Z'),
        vehicleId: 'v1',
        distanceKm: 0,
        odometerKm: 10000,
      });
      vi.mocked(fetchLogsPage).mockResolvedValue({ logs: [baseline], nextCursor: null, brands: ['Circle K'] });

      renderPage();

      fireEvent.click(await screen.findByTitle('history.table.editLog'));
      const dialog = screen.getByRole('dialog');
      expect(dialog).toHaveClass('z-[1200]');

      const distInput = screen.getByLabelText('history.edit.distance') as HTMLInputElement;
      expect(distInput.value).toBe('0');
      expect(distInput).toHaveAttribute('min', '0');

      fireEvent.change(screen.getByLabelText('history.edit.brand'), { target: { value: 'Maxol' } });
      fireEvent.click(screen.getByRole('button', { name: 'history.edit.save' }));

      await waitFor(() => expect(updateLog).toHaveBeenCalledTimes(1));
      expect(vi.mocked(updateLog).mock.calls[0][1]).toMatchObject({
        brand: 'Maxol',
        distanceKm: 0,
        odometerKm: 10000,
      });
    });

    it('allows setting distanceKm to 0 on the first odometer baseline log (prev === null) but rejects 0 when a prior odometer reading exists', async () => {
      vi.mocked(fetchVehicles).mockResolvedValue([
        { id: 'v1', userId: 'u1', name: 'Polo', make: 'VW', model: 'Polo', year: '2020', fuelType: 'Petrol', isDefault: true },
      ]);

      // 1) First odometer baseline log (prev === null): saving distanceKm = 0 succeeds
      const firstBaseline = log('first', 'Circle K', {
        timestamp: ts('2026-11-01T10:00:00Z'),
        vehicleId: 'v1',
        distanceKm: 400,
        odometerKm: 10000,
      });
      vi.mocked(fetchLogsPage).mockResolvedValueOnce({
        logs: [firstBaseline],
        nextCursor: null,
        brands: ['Circle K'],
      });
      vi.mocked(getLastOdometerReading).mockResolvedValue(null);

      const { unmount } = renderPage();

      fireEvent.click(await screen.findByTitle('history.table.editLog'));
      await screen.findByText('quickLog.fields.odometerHintBaseline');

      const distInput1 = screen.getByLabelText('history.edit.distance') as HTMLInputElement;
      expect(distInput1).toHaveAttribute('min', '0');
      fireEvent.change(distInput1, { target: { value: '0' } });
      fireEvent.click(screen.getByRole('button', { name: 'history.edit.save' }));

      await waitFor(() => expect(updateLog).toHaveBeenCalledTimes(1));
      expect(vi.mocked(updateLog).mock.calls[0][1]).toMatchObject({
        distanceKm: 0,
        odometerKm: 10000,
      });
      unmount();

      // 2) Subsequent log with prior odometer reading (getLastOdometerReading -> 10000): saving distanceKm = 0 is rejected
      vi.clearAllMocks();
      vi.mocked(fetchVehicles).mockResolvedValue([
        { id: 'v1', userId: 'u1', name: 'Polo', make: 'VW', model: 'Polo', year: '2020', fuelType: 'Petrol', isDefault: true },
      ]);
      const laterLog = log('later', 'Shell', {
        timestamp: ts('2026-11-05T10:00:00Z'),
        vehicleId: 'v1',
        distanceKm: 500,
        odometerKm: 10500,
      });
      vi.mocked(fetchLogsPage).mockResolvedValueOnce({
        logs: [laterLog],
        nextCursor: null,
        brands: ['Shell'],
      });
      vi.mocked(getLastOdometerReading).mockResolvedValue(10000);

      renderPage();

      fireEvent.click(await screen.findByTitle('history.table.editLog'));
      await screen.findByText('quickLog.fields.odometerHintCalculating');

      const distInput2 = screen.getByLabelText('history.edit.distance') as HTMLInputElement;
      expect(distInput2).toHaveAttribute('min', '0.1');
      fireEvent.change(distInput2, { target: { value: '0' } });
      fireEvent.click(screen.getByRole('button', { name: 'history.edit.save' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('history.edit.positiveNumbersError');
      expect(updateLog).not.toHaveBeenCalled();
    });

    it('passes editingLog.id to getLastOdometerReading and enforces remote prev when loggedAt moves forward', async () => {
      vi.mocked(fetchVehicles).mockResolvedValue([
        { id: 'v1', userId: 'u1', name: 'Polo', make: 'VW', model: 'Polo', year: '2020', fuelType: 'Petrol', isDefault: true },
      ]);
      const target = log('l2', 'Shell', {
        timestamp: ts('2026-11-05T10:00:00Z'),
        vehicleId: 'v1',
        odometerKm: 10000,
        distanceKm: 500,
      });
      vi.mocked(fetchLogsPage).mockResolvedValue({ logs: [target], nextCursor: null, brands: ['Shell'] });
      vi.mocked(getLastOdometerReading).mockResolvedValue(10000);

      renderPage();

      fireEvent.click(await screen.findByTitle('history.table.editLog'));
      await waitFor(() =>
        expect(getLastOdometerReading).toHaveBeenCalledWith('v1', expect.any(Date), 'l2'),
      );

      fireEvent.change(screen.getByLabelText('history.edit.dateTime'), {
        target: { value: '2026-11-10T12:00' },
      });

      await waitFor(() =>
        expect(getLastOdometerReading).toHaveBeenLastCalledWith(
          'v1',
          new Date('2026-11-10T12:00'),
          'l2',
        ),
      );

      const odoInput = screen.getByLabelText('history.edit.odometer') as HTMLInputElement;
      const distInput = screen.getByLabelText('history.edit.distance') as HTMLInputElement;

      fireEvent.change(odoInput, { target: { value: '10600' } });
      expect(distInput.value).toBe('600.0');

      fireEvent.change(odoInput, { target: { value: '9900' } });
      fireEvent.click(screen.getByRole('button', { name: 'history.edit.save' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('quickLog.fields.odometerErrorLower');
      expect(updateLog).not.toHaveBeenCalled();
    });
  });

  describe('foreign originalCost guard and odometer unit conversion', () => {
    it('omits originalCost when missing on a foreign-currency log and guards missing exchangeRate title', async () => {
      auth.profile = { homeCurrency: 'EUR' };
      vi.mocked(fetchLogsPage).mockResolvedValue({
        logs: [
          log('foreign-no-orig', 'Esso', { currency: 'USD' }),
          log('foreign-no-rate', 'Shell', { currency: 'USD', originalCost: 54.5 }),
        ],
        nextCursor: null,
        brands: ['Esso', 'Shell'],
      });

      renderPage();

      expect(await screen.findByText('54.50 USD')).toBeInTheDocument();
      expect(screen.queryByText(/undefined/i)).not.toBeInTheDocument();
      expect(screen.getByText('54.50 USD')).not.toHaveAttribute('title');
    });

    it('converts odometerKm to miles in the desktop table and TSV export when distanceUnit is mi', async () => {
      auth.profile = { homeCurrency: 'EUR', efficiencyUnit: 'mpg_uk', distanceUnit: 'mi' };
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText },
        configurable: true,
      });

      vi.mocked(fetchLogsPage).mockResolvedValue({
        logs: [
          log('mi-1', 'Circle K', {
            odometerKm: 16093.4,
            distanceKm: 160.934,
          }),
        ],
        nextCursor: null,
        brands: ['Circle K'],
      });

      renderPage();

      expect(await screen.findByRole('columnheader', { name: 'history.table.odometerUnit' })).toBeInTheDocument();
      expect(mockT).toHaveBeenCalledWith('history.table.odometerUnit', { unit: 'mi' });
      expect(screen.getByText('10000')).toBeInTheDocument();
      expect(screen.getByText('100.0')).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'history.copyStatus.idle' }));
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      const tsv = writeText.mock.calls[0][0] as string;
      const [headerLine, rowLine] = tsv.split('\n');
      expect(headerLine).toContain('Odometer (mi)');
      expect(headerLine).toContain('Distance (mi)');
      expect(rowLine.split('\t')[4]).toBe('10000');
      expect(rowLine.split('\t')[5]).toBe('100.0');
    });
  });

  describe('canonical brand filter dropdown', () => {
    it('renders sorted canonical options without duplicate variants from brandCounts', async () => {
      vi.mocked(fetchLogsPage).mockResolvedValue({
        logs: [log('l1', 'Circle-K'), log('l2', 'Circle K'), log('l3', 'Shell')],
        nextCursor: null,
        brands: ['Circle-K', 'Circle K', 'Shell'],
        brandCounts: { 'Circle-K': 1, 'Circle K': 3, Shell: 2 },
      });

      renderPage();

      const brandSelect = () => screen.getByLabelText('history.filters.brand') as HTMLSelectElement;
      const options = () => Array.from(brandSelect().options).map((o) => o.value).filter(Boolean);
      await waitFor(() => expect(options()).toEqual(['Circle K', 'Shell']));
      expect(brandSelect().querySelector('option[value="Circle-K"]')).toBeNull();
    });

    it('keeps #filterBrand visually synced to canonical Circle K after deeper scan while maintaining the Circle-K filter', async () => {
      vi.mocked(fetchLogsPage).mockImplementation(async (_uid, filters): Promise<LogsPage> => {
        if (filters.brand === 'Circle-K') {
          return {
            logs: [log('l1', 'Circle-K'), log('l4', 'Circle K')],
            nextCursor: null,
            brands: ['Circle-K', 'Circle K'],
            brandCounts: { 'Circle-K': 1, 'Circle K': 3 },
          };
        }
        return {
          logs: [log('l1', 'Circle-K'), log('l2', 'Shell'), log('l3', 'Shell')],
          nextCursor: null,
          brands: ['Circle-K', 'Shell'],
          brandCounts: { 'Circle-K': 1, Shell: 2 },
        };
      });

      renderPage();

      const brandSelect = () => screen.getByLabelText('history.filters.brand') as HTMLSelectElement;
      const options = () => Array.from(brandSelect().options).map((o) => o.value).filter(Boolean);
      await waitFor(() => expect(options()).toEqual(['Circle-K', 'Shell']));

      fireEvent.change(brandSelect(), { target: { value: 'Circle-K' } });

      await waitFor(() => expect(options()).toEqual(['Circle K', 'Shell']));
      await waitFor(() => expect(brandSelect().value).toBe('Circle K'));
      expect(brandSelect().selectedOptions).toHaveLength(1);
      expect(brandSelect().selectedOptions[0]?.textContent).toBe('Circle K');

      const calls = vi.mocked(fetchLogsPage).mock.calls;
      expect(calls).toHaveLength(2);
      expect(calls[1][1]).toMatchObject({ brand: 'Circle-K' });

      const table = screen.getByRole('table');
      expect(within(table).getByText('Circle K')).toBeInTheDocument();
      expect(within(table).queryByText('Shell')).not.toBeInTheDocument();
    });
  });

  describe('trip purpose filtering, badges, editing, and tax report modal', () => {
    it('passes the purpose filter into LogFilters and renders purpose badges in the table', async () => {
      vi.mocked(fetchLogsPage).mockResolvedValue({
        logs: [
          log('l1', 'Circle K', { purpose: 'business' }),
          log('l2', 'Shell', { purpose: 'commute' }),
        ],
        nextCursor: null,
        brands: ['Circle K', 'Shell'],
      });

      renderPage();

      expect(await screen.findByTestId('purpose-badge-business')).toHaveTextContent('purpose.business');
      expect(screen.getByTestId('purpose-badge-commute')).toHaveTextContent('purpose.commute');

      const purposeSelect = screen.getByLabelText('purpose.label');
      fireEvent.change(purposeSelect, { target: { value: 'business' } });

      await waitFor(() => {
        const calls = vi.mocked(fetchLogsPage).mock.calls;
        expect(calls[calls.length - 1][1]).toMatchObject({ purpose: 'business' });
      });

      fireEvent.change(purposeSelect, { target: { value: 'untagged' } });
      await waitFor(() => {
        const calls = vi.mocked(fetchLogsPage).mock.calls;
        expect(calls[calls.length - 1][1]).toMatchObject({ purpose: 'untagged' });
      });
    });

    it('clears a log purpose to null when cleared in EditLogSheet', async () => {
      vi.mocked(fetchLogsPage).mockResolvedValue({
        logs: [log('l-biz', 'Circle K', { purpose: 'business' })],
        nextCursor: null,
        brands: ['Circle K'],
      });

      renderPage();

      fireEvent.click(await screen.findByTitle('history.table.editLog'));
      const dialog = screen.getByRole('dialog');
      const businessPill = within(dialog).getByRole('button', { name: 'purpose.business' });
      expect(businessPill).toHaveAttribute('aria-pressed', 'true');

      fireEvent.click(within(dialog).getByRole('button', { name: 'purpose.clear' }));
      expect(businessPill).toHaveAttribute('aria-pressed', 'false');

      fireEvent.click(within(dialog).getByRole('button', { name: 'history.edit.save' }));
      await waitFor(() => expect(updateLog).toHaveBeenCalledTimes(1));
      expect(vi.mocked(updateLog).mock.calls[0][1]).toMatchObject({ purpose: null });
    });

    it('opens TaxExpenseExportModal when clicking the Tax Report CTA', async () => {
      vi.mocked(fetchLogsPage).mockResolvedValue({
        logs: [log('l1', 'Esso', { purpose: 'business' })],
        nextCursor: null,
        brands: ['Esso'],
      });
      vi.mocked(fetchAllLogs).mockResolvedValue({
        logs: [log('l1', 'Esso', { purpose: 'business' })] as never,
        truncated: false,
      });

      renderPage();

      fireEvent.click(await screen.findByRole('button', { name: 'taxReport.button' }));
      const dialog = await screen.findByRole('dialog');
      expect(dialog).toHaveTextContent('taxReport.title');

      fireEvent.click(within(dialog).getByRole('button', { name: 'taxReport.close' }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });
});
