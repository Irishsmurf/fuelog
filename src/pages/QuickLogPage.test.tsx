import { render, renderHook, screen, waitFor, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { addDoc } from 'firebase/firestore';
import { addLog, fetchLastBrand, fetchRecentBrands } from '../data/logs';
import { addMaintenanceLog, fetchMaintenanceLogs } from '../data/maintenance';
import { addVehicle } from '../data/vehicles';
import { fetchExchangeRate } from '../utils/currencyApi';
import { getLastOdometerReading, getNextOdometerReading, getOrCreateStation, fetchVehicles } from '../firebase/firestoreService';
import { extractDataFromReceipt } from '../utils/gemini';
import { findNearestStation, geocodeAddress, isAccurateEnoughForStationMatch } from '../utils/locationService';
import OdometerHint from '../components/quicklog/OdometerHint';
import { useQuickLogSubmit } from '../hooks/useQuickLogSubmit';
import QuickLogPage from './QuickLogPage';
import { MemoryRouter, Link } from 'react-router-dom';

// Stub the MapLibre-based picker so these tests don't mount a real map; the
// picker has its own unit tests. Exposes a button that reports a fixed pin.
vi.mock('../components/LocationPicker', () => ({
  default: ({ onChange }: { onChange: (c: { latitude: number; longitude: number }) => void }) => (
    <button type="button" data-testid="pick-location" onClick={() => onChange({ latitude: 1.5, longitude: 2.5 })}>
      pick
    </button>
  ),
}));

const mockT = (key: string, opts?: Record<string, unknown>) => {
  if (key === 'quickLog.sanityPreview.unitPrice' && opts) {
    return `${opts.symbol ?? ''}${opts.price ?? ''}/L`;
  }
  if (key === 'quickLog.sanityPreview.efficiency' && opts) {
    return `${opts.value ?? ''} ${opts.unit ?? ''}`;
  }
  if (key === 'quickLog.ai.mismatchWarning' && opts) {
    return `quickLog.ai.mismatchWarning:${opts.computed ?? ''}:${opts.total ?? ''}`;
  }
  if (key === 'quickLog.fields.repeatLast' && opts) {
    return `quickLog.fields.repeatLast:${opts.brand ?? ''}`;
  }
  if (key === 'quickLog.quickParse.applied' && opts) {
    return `quickLog.quickParse.applied:${opts.count ?? ''}`;
  }
  const template = opts && 'defaultValue' in opts ? (opts.defaultValue as string) : key;
  if (!opts) return template;
  return template.replace(/\{\{(\w+)\}\}/g, (_match, name) => String(opts[name] ?? ''));
};

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockT }),
}));

const mockUser = { uid: 'user-1' };
const mockProfile = { homeCurrency: 'EUR' };

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: mockUser, profile: mockProfile }),
}));

// Only for the end-to-end offline check, which runs the real addLog.
vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return { ...actual, collection: vi.fn(() => ({})), addDoc: vi.fn() };
});

// The page writes through the data layer: mock its functions, not Firestore.
vi.mock('../data/logs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../data/logs')>();
  return {
    ...actual,
    addLog: vi.fn(),
    fetchRecentBrands: vi.fn().mockResolvedValue([]),
    fetchLastBrand: vi.fn().mockResolvedValue(null),
  };
});

vi.mock('../firebase/config', () => ({
  db: {},
  analytics: Promise.resolve(null),
}));

vi.mock('../utils/currencyApi', () => ({
  fetchExchangeRate: vi.fn(),
  COMMON_CURRENCIES: [
    { code: 'EUR', symbol: '€' },
    { code: 'USD', symbol: '$' },
    { code: 'GBP', symbol: '£' },
  ],
}));

vi.mock('../firebase/storageService', () => ({
  uploadReceipt: vi.fn().mockResolvedValue(''),
}));

vi.mock('../firebase/firestoreService', () => ({
  getLastOdometerReading: vi.fn().mockResolvedValue(null),
  getNextOdometerReading: vi.fn().mockResolvedValue(null),
  getOrCreateStation: vi.fn(),
  fetchVehicles: vi.fn(),
  pickDefaultVehicle: (vs: { isDefault?: boolean }[]) => vs.find(v => v.isDefault) ?? vs[0],
}));

vi.mock('../data/vehicles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../data/vehicles')>();
  return {
    ...actual,
    addVehicle: vi.fn(),
  };
});

vi.mock('../data/maintenance', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../data/maintenance')>();
  return {
    ...actual,
    fetchMaintenanceLogs: vi.fn().mockResolvedValue([]),
    addMaintenanceLog: vi.fn().mockResolvedValue({ id: 'm-created', savedOffline: false }),
  };
});

vi.mock('../utils/gemini', () => ({
  extractDataFromReceipt: vi.fn(),
}));

vi.mock('../utils/locationService', () => ({
  findNearestStation: vi.fn().mockResolvedValue(null),
  geocodeAddress: vi.fn().mockResolvedValue(null),
  getCurrentPosition: vi.fn().mockResolvedValue(null),
  isAccurateEnoughForStationMatch: vi.fn(() => true),
  GPS_ACCURACY_THRESHOLD_METERS: 100,
}));

const mockVehicle = { id: 'vehicle-1', name: 'Car', make: 'Toyota', isDefault: true, isArchived: false };

function renderPage(initialEntry?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={initialEntry ? [initialEntry] : undefined}>
        <QuickLogPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('QuickLogPage', () => {
  let mockGetCurrentPosition: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(addLog).mockResolvedValue({ savedOffline: false });
    vi.mocked(fetchLastBrand).mockResolvedValue(null);
    vi.mocked(addVehicle).mockResolvedValue();
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([]);
    vi.mocked(addMaintenanceLog).mockResolvedValue({ id: 'm-created', savedOffline: false });
    vi.mocked(getLastOdometerReading).mockResolvedValue(null);
    vi.mocked(getNextOdometerReading).mockResolvedValue(null);
    vi.mocked(findNearestStation).mockResolvedValue(null);
    vi.mocked(fetchVehicles).mockResolvedValue([mockVehicle] as never);

    mockGetCurrentPosition = vi.fn((_success, error) => error?.({ code: 1, message: 'denied' }));
    Object.defineProperty(globalThis.navigator, 'geolocation', {
      value: { getCurrentPosition: mockGetCurrentPosition },
      configurable: true,
    });
  });

  it('saves a fuel log with the correct payload on the happy path', async () => {
    renderPage();

    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText(/quickLog\.fields\.fillingStation/), { target: { value: 'Shell' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '30' } });

    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

    await waitFor(() => expect(addLog).toHaveBeenCalledTimes(1));

    const [payload] = vi.mocked(addLog).mock.calls[0];
    expect(payload).toMatchObject({
      userId: 'user-1',
      vehicleId: 'vehicle-1',
      brand: 'Shell',
      cost: 50,
      distanceKm: 400,
      fuelAmountLiters: 30,
      currency: 'EUR',
      originalCost: 50,
      exchangeRate: 1,
      source: 'app',
      schemaVersion: 2,
      fillType: 'full',
      missedPrevious: false,
    });
  });

  it('records a partial fill and a missed previous fill-up', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '20' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '150' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('radio', { name: 'quickLog.fields.fillType_partial' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'quickLog.fields.missedPrevious' }));
    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

    await waitFor(() => expect(addLog).toHaveBeenCalledTimes(1));
    expect(vi.mocked(addLog).mock.calls[0][0]).toMatchObject({ fillType: 'partial', missedPrevious: true });
  });

  it('refreshes log-derived data (e.g. brand suggestions) after a save', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());
    await waitFor(() => expect(fetchRecentBrands).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

    await waitFor(() => expect(addLog).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(fetchRecentBrands).toHaveBeenCalledTimes(2));
  });

  it('reports a failed exchange-rate lookup', async () => {
    vi.mocked(fetchExchangeRate).mockRejectedValue(new Error('down'));
    renderPage();
    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.currency')).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText('quickLog.fields.currency'), { target: { value: 'USD' } });
    await waitFor(() => expect(screen.getByText('quickLog.messages.fetchRateError')).toBeInTheDocument());
  });

  it('reports a failed odometer lookup', async () => {
    vi.mocked(getLastOdometerReading).mockRejectedValue(new Error('down'));
    renderPage();
    await waitFor(() => expect(screen.getByText('Failed to load last odometer reading.')).toBeInTheDocument());
  });

  it('preselects the default vehicle', async () => {
    vi.mocked(fetchVehicles).mockResolvedValue([
      { ...mockVehicle, id: 'a', name: 'Alpha', isDefault: false },
      { ...mockVehicle, id: 'b', name: 'Beta', isDefault: true },
    ] as never);
    renderPage();
    const beta = await screen.findByRole('radio', { name: 'Beta' });
    expect(beta).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'Alpha' }));
    expect(screen.getByRole('radio', { name: 'Alpha' })).toBeChecked();
  });

  it('shows a validation error when required fields are missing', async () => {
    renderPage();

    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

    await waitFor(() => expect(screen.getByText('quickLog.messages.fillRequired')).toBeInTheDocument());
    expect(addLog).not.toHaveBeenCalled();
  });

  it('auto-populates distance from the odometer reading when a prior reading exists', async () => {
    vi.mocked(getLastOdometerReading).mockResolvedValue(10000);

    renderPage();

    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.odometer')).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText('quickLog.fields.odometer'), { target: { value: '10400' } });

    await waitFor(() => {
      expect((screen.getByLabelText('quickLog.fields.distance') as HTMLInputElement).value).toBe('400.0');
    });
  });

  it('fetches the exchange rate and stores originalCost + exchangeRate when a non-home currency is selected', async () => {
    vi.mocked(fetchExchangeRate).mockResolvedValue(1.1);

    renderPage();

    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.currency')).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText('quickLog.fields.currency'), { target: { value: 'USD' } });

    await waitFor(() => expect(fetchExchangeRate).toHaveBeenCalledWith(expect.any(Date), 'USD', 'EUR'));
    await waitFor(() => expect((screen.getByLabelText(/quickLog.fields.exchangeRate/) as HTMLInputElement).value).toBe('1.1'));

    fireEvent.change(screen.getByLabelText(/quickLog\.fields\.fillingStation/), { target: { value: 'Shell' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '30' } });

    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

    await waitFor(() => expect(addLog).toHaveBeenCalledTimes(1));
    const [payload] = vi.mocked(addLog).mock.calls[0];
    expect(payload).toMatchObject({
      currency: 'USD',
      originalCost: 50,
      exchangeRate: 1.1,
    });
    expect((payload as { cost: number }).cost).toBeCloseTo(55);
  });

  it('keeps a rate the user typed when the fill-up time changes', async () => {
    vi.mocked(fetchExchangeRate).mockResolvedValue(1.1);
    renderPage();
    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.currency')).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText('quickLog.fields.currency'), { target: { value: 'USD' } });
    const rateInput = screen.getByLabelText(/quickLog.fields.exchangeRate/) as HTMLInputElement;
    await waitFor(() => expect(rateInput.value).toBe('1.1'));

    fireEvent.change(rateInput, { target: { value: '1.25' } });
    const callsBefore = vi.mocked(fetchExchangeRate).mock.calls.length;
    fireEvent.change(document.getElementById('loggedAt') as HTMLInputElement, { target: { value: '2026-11-01T09:30' } });

    // No refetch overwrites the typed rate.
    await new Promise(r => setTimeout(r, 50));
    expect(vi.mocked(fetchExchangeRate).mock.calls.length).toBe(callsBefore);
    expect(rateInput.value).toBe('1.25');
  });

  it('reports an offline save as queued instead of waiting for the server', async () => {
    // addLog resolves at once offline (see data/logs tests) and says so.
    vi.mocked(addLog).mockResolvedValueOnce({ savedOffline: true });
    renderPage();
    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText(/quickLog\.fields\.fillingStation/), { target: { value: 'Shell' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

    await waitFor(() => expect(screen.getByText(/quickLog.messages.savedOffline|back online/)).toBeInTheDocument());
    expect(addLog).toHaveBeenCalledTimes(1);
    // The form is cleared for the next entry.
    expect((screen.getByLabelText('quickLog.fields.totalCost') as HTMLInputElement).value).toBe('');
  });

  it('does not hang offline even when the underlying Firestore write never resolves', async () => {
    const online = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');
    Object.defineProperty(window.navigator, 'onLine', { value: false, configurable: true });
    const actual = await vi.importActual<typeof import('../data/logs')>('../data/logs');
    // Offline, addDoc never resolves (it waits for the server ack).
    vi.mocked(addDoc).mockReturnValueOnce(new Promise(() => {}) as never);
    vi.mocked(addLog).mockImplementationOnce(actual.addLog);
    try {
      renderPage();
      await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());
      fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '50' } });
      fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
      fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '30' } });
      fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

      await waitFor(() => expect(screen.getByText(/quickLog.messages.savedOffline|back online/)).toBeInTheDocument());
      expect(addDoc).toHaveBeenCalledTimes(1);
    } finally {
      delete (window.navigator as unknown as Record<string, unknown>).onLine;
      if (online) Object.defineProperty(Navigator.prototype, 'onLine', online);
    }
  });

  it('extracts and pre-fills form fields from a receipt image', async () => {
    vi.mocked(extractDataFromReceipt).mockResolvedValue({ cost: 42.5, fuelAmountLiters: 28, brand: 'Esso', purchaseDate: null, purchaseTime: null, address: null });

    renderPage();

    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());

    const file = new File(['mock'], 'receipt.jpg', { type: 'image/jpeg' });
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    await fireEvent.change(fileInput, { target: { files: [file] } });

    const extractButton = await screen.findByRole('button', { name: 'receipt.autoFillWithAI' });
    fireEvent.click(extractButton);

    await waitFor(() => expect(extractDataFromReceipt).toHaveBeenCalledWith(file));

    const useValuesButton = await screen.findByRole('button', { name: 'receipt.useValues' });
    fireEvent.click(useValuesButton);

    expect((screen.getByLabelText('quickLog.fields.totalCost') as HTMLInputElement).value).toBe('42.5');
    expect((screen.getByLabelText('quickLog.fields.fuel') as HTMLInputElement).value).toBe('28');
    expect((screen.getByLabelText(/quickLog\.fields\.fillingStation/) as HTMLInputElement).value).toBe('Esso');
  });

  it('pre-fills the date/time field from the receipt', async () => {
    vi.mocked(extractDataFromReceipt).mockResolvedValue({
      cost: null, fuelAmountLiters: null, brand: null,
      purchaseDate: '2026-06-20', purchaseTime: '14:30', address: null,
    });

    renderPage();
    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());

    const file = new File(['mock'], 'receipt.jpg', { type: 'image/jpeg' });
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [file] } });
    fireEvent.click(await screen.findByRole('button', { name: 'receipt.autoFillWithAI' }));
    fireEvent.click(await screen.findByRole('button', { name: 'receipt.useValues' }));

    expect((screen.getByLabelText('Date & time of fuelling') as HTMLInputElement).value).toBe('2026-06-20T14:30');
  });

  it('geocodes the receipt address to default the map pin', async () => {
    vi.mocked(extractDataFromReceipt).mockResolvedValue({
      cost: 10, fuelAmountLiters: 5, brand: 'Esso',
      purchaseDate: null, purchaseTime: null, address: '1 Main St, Dublin',
    });
    vi.mocked(geocodeAddress).mockResolvedValue({ latitude: 10, longitude: 20 });
    vi.mocked(findNearestStation).mockResolvedValue(null);

    renderPage();
    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());

    const file = new File(['mock'], 'receipt.jpg', { type: 'image/jpeg' });
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [file] } });
    fireEvent.click(await screen.findByRole('button', { name: 'receipt.autoFillWithAI' }));
    fireEvent.click(await screen.findByRole('button', { name: 'receipt.useValues' }));

    await waitFor(() => expect(geocodeAddress).toHaveBeenCalledWith('1 Main St, Dublin'));
    // The pin becomes a manual location once geocoded.
    await waitFor(() => expect(screen.getByText('Pinned')).toBeInTheDocument());
  });

  it('saves a manually pinned location (no accuracy) and links its station', async () => {
    const mockStation = {
      id: 'station-9', osmId: 'node/9', name: 'Pinned Station', brand: 'Shell',
      latitude: 1.5, longitude: 2.5,
    };
    vi.mocked(findNearestStation).mockResolvedValue(mockStation);
    vi.mocked(getOrCreateStation).mockResolvedValue('station-9');

    renderPage();
    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());

    // Open the map and drop a pin via the stubbed picker.
    fireEvent.click(screen.getByRole('button', { name: 'Adjust on map' }));
    fireEvent.click(screen.getByTestId('pick-location'));
    await waitFor(() => expect(findNearestStation).toHaveBeenCalledWith(1.5, 2.5));

    fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

    await waitFor(() => expect(addLog).toHaveBeenCalledTimes(1));
    const [payload] = vi.mocked(addLog).mock.calls[0];
    expect(payload).toMatchObject({ latitude: 1.5, longitude: 2.5, stationId: 'station-9' });
    // Manual pins carry no GPS accuracy figure.
    expect(payload).not.toHaveProperty('locationAccuracy');
  });

  describe('low GPS accuracy warning', () => {
    const setGeolocationAccuracy = (accuracy: number) => {
      mockGetCurrentPosition.mockImplementation((success) => {
        success({ coords: { latitude: 53.3, longitude: -6.2, accuracy } });
      });
    };

    it('shows a persistent warning banner that survives the save flow when accuracy is poor', async () => {
      vi.mocked(isAccurateEnoughForStationMatch).mockReturnValue(false);
      setGeolocationAccuracy(500);

      renderPage();

      await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());

      fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '50' } });
      fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
      fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '30' } });

      fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

      // The warning appears during station-detection...
      await waitFor(() =>
        expect(screen.getByText('GPS accuracy is low (500m); skipping station detection.')).toBeInTheDocument()
      );

      // ...and is still visible once the save completes successfully (not overwritten
      // by the subsequent "saving"/"success" status messages, which share a different slot).
      await waitFor(() => expect(addLog).toHaveBeenCalledTimes(1));
      expect(screen.getByText('GPS accuracy is low (500m); skipping station detection.')).toBeInTheDocument();
    });

    it('does not show the warning banner when accuracy is within the threshold', async () => {
      vi.mocked(isAccurateEnoughForStationMatch).mockReturnValue(true);
      setGeolocationAccuracy(20);

      renderPage();

      await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());

      fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '50' } });
      fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
      fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '30' } });

      fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

      await waitFor(() => expect(addLog).toHaveBeenCalledTimes(1));
      expect(screen.queryByText(/skipping station detection/)).not.toBeInTheDocument();
    });

    it('clears a previous warning when a new submission has good accuracy', async () => {
      vi.mocked(isAccurateEnoughForStationMatch).mockReturnValue(false);
      setGeolocationAccuracy(500);

      renderPage();
      await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());

      fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '50' } });
      fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
      fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '30' } });
      fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

      await waitFor(() =>
        expect(screen.getByText('GPS accuracy is low (500m); skipping station detection.')).toBeInTheDocument()
      );
      await waitFor(() => expect(addLog).toHaveBeenCalledTimes(1));

      // Second submission with good accuracy should clear the stale warning.
      vi.mocked(isAccurateEnoughForStationMatch).mockReturnValue(true);
      setGeolocationAccuracy(20);

      fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '60' } });
      fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '300' } });
      fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '20' } });
      fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

      await waitFor(() => expect(addLog).toHaveBeenCalledTimes(2));
      expect(screen.queryByText(/skipping station detection/)).not.toBeInTheDocument();
    });
  });

  it('successfully captures location, matches nearest station, and updates station metrics', async () => {
    const mockStation = {
      id: 'station-123',
      osmId: 'node/123',
      name: 'Shell Berlin',
      brand: 'Shell',
      latitude: 52.52,
      longitude: 13.405,
    };

    vi.mocked(findNearestStation).mockResolvedValue(mockStation);
    vi.mocked(getOrCreateStation).mockResolvedValue('station-123');

    mockGetCurrentPosition.mockImplementation((success) =>
      success({
        coords: {
          latitude: 52.52,
          longitude: 13.405,
          accuracy: 15,
        },
      })
    );

    renderPage();

    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '30' } });

    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

    await waitFor(() => expect(addLog).toHaveBeenCalledTimes(1));

    const [payload] = vi.mocked(addLog).mock.calls[0];
    expect(payload).toMatchObject({
      brand: 'Shell Berlin',
      latitude: 52.52,
      longitude: 13.405,
      locationAccuracy: 15,
      stationId: 'station-123',
    });

    // Station stats are server-side now; the client only links the station.
    expect(Object.keys(payload as Record<string, unknown>)).not.toContain('avgPrice');
  });

  it('omits stationId from the payload when no station is linked (no undefined fields)', async () => {
    // Geolocation is denied in the default beforeEach, so no station is linked.
    renderPage();

    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText(/quickLog\.fields\.fillingStation/), { target: { value: 'Shell' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '30' } });

    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

    await waitFor(() => expect(addLog).toHaveBeenCalledTimes(1));

    const [payload] = vi.mocked(addLog).mock.calls[0];
    // Firestore's addDoc() rejects fields whose value is undefined, so optional
    // fields must be absent rather than set to undefined.
    expect(payload).not.toHaveProperty('stationId');
    expect(payload).not.toHaveProperty('receiptUrl');
    expect(Object.values(payload as Record<string, unknown>)).not.toContain(undefined);
  });

  it('shows a clear error with the failure detail when the Firestore write fails', async () => {
    vi.mocked(addLog).mockRejectedValue(new Error('permission-denied'));

    renderPage();

    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '30' } });

    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

    await waitFor(() => expect(addLog).toHaveBeenCalledTimes(1));
    // The save error is surfaced to the user instead of only being logged.
    // (The mock t() returns the key; the real en.json string interpolates the
    // {{detail}} placeholder with the underlying error message.)
    await waitFor(() =>
      expect(screen.getByText(/quickLog\.messages\.saveError/)).toBeInTheDocument()
    );
  });

  it('still saves the log and warns the user when station lookup fails', async () => {
    vi.mocked(findNearestStation).mockRejectedValue(new Error('network'));

    mockGetCurrentPosition.mockImplementation((success) =>
      success({ coords: { latitude: 52.52, longitude: 13.405, accuracy: 15 } })
    );

    renderPage();

    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '30' } });

    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

    await waitFor(() => expect(addLog).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByText(/quickLog\.messages\.stationLookupWarning/)).toBeInTheDocument()
    );

    const [payload] = vi.mocked(addLog).mock.calls[0];
    expect(payload).not.toHaveProperty('stationId');
  });

  it('allows typing brand and saving while recent brands are still loading', async () => {
    vi.mocked(fetchRecentBrands).mockReturnValueOnce(new Promise(() => {}) as never);

    renderPage();

    const brandInput = await screen.findByLabelText(/quickLog\.fields\.fillingStation/);
    const saveButton = screen.getByRole('button', { name: /quickLog.submit.save/ });
    expect(brandInput).not.toBeDisabled();
    expect(saveButton).not.toBeDisabled();

    fireEvent.change(brandInput, { target: { value: 'Circle K' } });
    expect((brandInput as HTMLInputElement).value).toBe('Circle K');
  });

  it('renders inline first-vehicle setup in NoVehiclesPrompt and transitions to Quick Log on submit', async () => {
    vi.mocked(fetchVehicles)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValue([mockVehicle] as never);

    renderPage();

    expect(await screen.findByText('quickLog.noVehicles.title')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'profile.vehicleForm.setAsDefault' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'quickLog.noVehicles.importLink' })).toHaveAttribute('href', '/import');
    expect(screen.getByRole('link', { name: 'quickLog.noVehicles.profileLink' })).toHaveAttribute('href', '/profile');

    fireEvent.change(screen.getByPlaceholderText('profile.vehicleForm.nicknamePlaceholder'), { target: { value: 'My Polo' } });
    fireEvent.change(screen.getByPlaceholderText('profile.vehicleForm.makePlaceholder'), { target: { value: 'VW' } });
    fireEvent.change(screen.getByPlaceholderText('profile.vehicleForm.modelPlaceholder'), { target: { value: 'Polo' } });
    fireEvent.click(screen.getByRole('button', { name: 'profile.vehicleForm.register' }));

    await waitFor(() => expect(addVehicle).toHaveBeenCalledTimes(1));
    expect(vi.mocked(addVehicle).mock.calls[0][0]).toBe('user-1');
    expect(vi.mocked(addVehicle).mock.calls[0][1]).toMatchObject({
      name: 'My Polo',
      make: 'VW',
      model: 'Polo',
      isDefault: true,
    });
    expect(vi.mocked(addVehicle).mock.calls[0][2]).toEqual([]);

    // Once vehicle query invalidates & refetches, Quick Log form appears inline on /.
    expect(await screen.findByLabelText('quickLog.fields.totalCost')).toBeInTheDocument();
  });

  it('shows GBP transaction symbol prefix on cost while stamping EUR homeCurrency on save', async () => {
    vi.mocked(fetchExchangeRate).mockResolvedValue(1.18);

    renderPage();

    const costInput = await screen.findByLabelText('quickLog.fields.totalCost');
    const costPrefixContainer = costInput.parentElement!;
    expect(costPrefixContainer).toHaveTextContent('€');

    fireEvent.change(screen.getByLabelText('quickLog.fields.currency'), { target: { value: 'GBP' } });
    expect(costPrefixContainer).toHaveTextContent('£');
    expect(costPrefixContainer).not.toHaveTextContent('€');

    await waitFor(() => expect(fetchExchangeRate).toHaveBeenCalledWith(expect.any(Date), 'GBP', 'EUR'));
    await waitFor(() => expect((screen.getByLabelText(/quickLog.fields.exchangeRate/) as HTMLInputElement).value).toBe('1.18'));

    fireEvent.change(costInput, { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

    await waitFor(() => expect(addLog).toHaveBeenCalledTimes(1));
    const [payload] = vi.mocked(addLog).mock.calls[0];
    expect(payload).toMatchObject({
      currency: 'GBP',
      homeCurrency: 'EUR',
      originalCost: 50,
      exchangeRate: 1.18,
    });
    expect((payload as { cost: number }).cost).toBeCloseTo(59);
  });

  it('displays live sanity preview for unit price and full-tank efficiency', async () => {
    renderPage();

    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());
    expect(screen.queryByTestId('live-sanity-preview')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '30' } });

    const preview = await screen.findByTestId('live-sanity-preview');
    expect(preview).toHaveTextContent('€1.667/L');
    expect(preview).not.toHaveTextContent('L/100km');

    fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
    expect(preview).toHaveTextContent('€1.667/L');
    expect(preview).toHaveTextContent('7.50 L/100km');

    fireEvent.click(screen.getByRole('radio', { name: 'quickLog.fields.fillType_partial' }));
    expect(preview).toHaveTextContent('€1.667/L');
    expect(preview).not.toHaveTextContent('7.50 L/100km');

    fireEvent.click(screen.getByRole('radio', { name: 'quickLog.fields.fillType_full' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'quickLog.fields.missedPrevious' }));
    expect(preview).not.toHaveTextContent('7.50 L/100km');
  });

  it('blocks submit when odometer violates lower or upper bracketing readings', async () => {
    vi.mocked(getLastOdometerReading).mockResolvedValue(10000);
    vi.mocked(getNextOdometerReading).mockResolvedValue(11000);

    renderPage();

    const odoInput = await screen.findByLabelText('quickLog.fields.odometer');
    await waitFor(() => expect(getNextOdometerReading).toHaveBeenCalled());

    fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '30' } });

    // Equal to previous reading -> blocked.
    fireEvent.change(odoInput, { target: { value: '10000' } });
    expect(await screen.findByText('quickLog.fields.odometerErrorLower')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));
    await waitFor(() => expect(screen.getAllByText('quickLog.fields.odometerErrorLower').length).toBeGreaterThanOrEqual(2));
    expect(addLog).not.toHaveBeenCalled();

    // Lower than previous reading -> blocked.
    fireEvent.change(odoInput, { target: { value: '9999' } });
    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));
    await waitFor(() => expect(screen.getAllByText('quickLog.fields.odometerErrorLower').length).toBeGreaterThanOrEqual(2));
    expect(addLog).not.toHaveBeenCalled();

    // Equal to next reading -> blocked.
    fireEvent.change(odoInput, { target: { value: '11000' } });
    expect(await screen.findByText('quickLog.fields.odometerErrorHigher')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));
    await waitFor(() => expect(screen.getAllByText('quickLog.fields.odometerErrorHigher').length).toBeGreaterThanOrEqual(2));
    expect(addLog).not.toHaveBeenCalled();

    // Higher than next reading -> blocked.
    fireEvent.change(odoInput, { target: { value: '11500' } });
    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));
    await waitFor(() => expect(screen.getAllByText('quickLog.fields.odometerErrorHigher').length).toBeGreaterThanOrEqual(2));
    expect(addLog).not.toHaveBeenCalled();

    // Strictly between 10000 and 11000 -> succeeds.
    fireEvent.change(odoInput, { target: { value: '10500' } });
    expect(await screen.findByText('quickLog.fields.odometerHintCalculating')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

    await waitFor(() => expect(addLog).toHaveBeenCalledTimes(1));
    expect(vi.mocked(addLog).mock.calls[0][0]).toMatchObject({ odometerKm: 10500, distanceKm: 500 });
  });

  it('shows honest GPS status without auto-polling on mount, reuses Detect now fix on save, and renders View in History after save', async () => {
    mockGetCurrentPosition.mockImplementation((success) =>
      success({ coords: { latitude: 53.35, longitude: -6.26, accuracy: 12 } })
    );

    renderPage();

    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());
    expect(mockGetCurrentPosition).not.toHaveBeenCalled();
    expect(screen.getByText('quickLog.location.autoOnSave')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'quickLog.location.detectNow' }));
    await waitFor(() => expect(mockGetCurrentPosition).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('53.3500, -6.2600')).toBeInTheDocument();
    expect(screen.getByText('GPS')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

    await waitFor(() => expect(addLog).toHaveBeenCalledTimes(1));
    expect(mockGetCurrentPosition).toHaveBeenCalledTimes(1);
    expect(vi.mocked(addLog).mock.calls[0][0]).toMatchObject({
      latitude: 53.35,
      longitude: -6.26,
      locationAccuracy: 12,
    });
    const historyLink = await screen.findByRole('link', { name: 'quickLog.viewInHistory' });
    expect(historyLink).toHaveAttribute('href', '/history');
  });

  it('supersedes an in-flight Detect now lookup when a manual pin is placed', async () => {
    let resolvePosition!: (pos: { coords: { latitude: number; longitude: number; accuracy: number } }) => void;
    mockGetCurrentPosition.mockImplementation((success) => {
      resolvePosition = success;
    });

    renderPage();
    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'quickLog.location.detectNow' }));
    await waitFor(() => expect(mockGetCurrentPosition).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: 'quickLog.submit.locating' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Adjust on map' }));
    fireEvent.click(screen.getByTestId('pick-location'));
    expect(await screen.findByText('Pinned')).toBeInTheDocument();
    expect(screen.getByText('1.5000, 2.5000')).toBeInTheDocument();

    await act(async () => {
      resolvePosition({ coords: { latitude: 53.35, longitude: -6.26, accuracy: 12 } });
    });

    expect(screen.getByText('Pinned')).toBeInTheDocument();
    expect(screen.getByText('1.5000, 2.5000')).toBeInTheDocument();
    expect(screen.queryByText('GPS')).not.toBeInTheDocument();
    expect(screen.queryByText('53.3500, -6.2600')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

    await waitFor(() => expect(addLog).toHaveBeenCalledTimes(1));
    expect(mockGetCurrentPosition).toHaveBeenCalledTimes(1);
    const [payload] = vi.mocked(addLog).mock.calls[0];
    expect(payload).toMatchObject({ latitude: 1.5, longitude: 2.5 });
    expect(payload).not.toHaveProperty('locationAccuracy');
  });

  it('does not render View in History link on AI receipt auto-fill banner, only after saving', async () => {
    vi.mocked(extractDataFromReceipt).mockResolvedValue({
      cost: 42.5,
      fuelAmountLiters: 28,
      brand: 'Esso',
      purchaseDate: null,
      purchaseTime: null,
      address: null,
    });
    mockGetCurrentPosition.mockImplementation((success) =>
      success({ coords: { latitude: 53.35, longitude: -6.26, accuracy: 12 } })
    );

    renderPage();
    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());

    const file = new File(['mock'], 'receipt.jpg', { type: 'image/jpeg' });
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [file] } });
    fireEvent.click(await screen.findByRole('button', { name: 'receipt.autoFillWithAI' }));
    fireEvent.click(await screen.findByRole('button', { name: 'receipt.useValues' }));

    expect(await screen.findByText('receipt.autoFilled')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'quickLog.viewInHistory' })).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

    await waitFor(() => expect(addLog).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('quickLog.messages.savedSuccess')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'quickLog.viewInHistory' })).toHaveAttribute('href', '/history');
  });

  it('reports a failed next-odometer lookup', async () => {
    vi.mocked(getNextOdometerReading).mockRejectedValue(new Error('down'));
    renderPage();
    await waitFor(() => expect(screen.getByText('Failed to load last odometer reading.')).toBeInTheDocument());
  });

  it('clears previous vehicle odometer bounds immediately when switching vehicles', async () => {
    vi.mocked(fetchVehicles).mockResolvedValue([
      { ...mockVehicle, id: 'vehicle-a', name: 'Alpha', isDefault: true },
      { ...mockVehicle, id: 'vehicle-b', name: 'Beta', isDefault: false },
    ] as never);
    vi.mocked(getLastOdometerReading).mockImplementation((vehicleId) =>
      vehicleId === 'vehicle-a' ? Promise.resolve(10000) : new Promise(() => {})
    );
    vi.mocked(getNextOdometerReading).mockImplementation((vehicleId) =>
      vehicleId === 'vehicle-a' ? Promise.resolve(11000) : new Promise(() => {})
    );

    renderPage();

    const odoInput = await screen.findByLabelText('quickLog.fields.odometer');
    await waitFor(() => expect(getNextOdometerReading).toHaveBeenCalledWith('vehicle-a', expect.any(Date)));

    fireEvent.change(odoInput, { target: { value: '11500' } });
    expect(await screen.findByText('quickLog.fields.odometerErrorHigher')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: 'Beta' }));

    expect(await screen.findByText('quickLog.fields.odometerHintBaseline')).toBeInTheDocument();
    expect(screen.queryByText('quickLog.fields.odometerErrorHigher')).not.toBeInTheDocument();
    expect(screen.queryByText('quickLog.fields.odometerErrorLower')).not.toBeInTheDocument();
  });

  it('rejects negative odometer readings in hint and submit validation', async () => {
    renderPage();

    const odoInput = await screen.findByLabelText('quickLog.fields.odometer');
    fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '30' } });

    fireEvent.change(odoInput, { target: { value: '-5' } });
    expect(await screen.findByText('quickLog.messages.validNumbers')).toBeInTheDocument();
    expect(screen.queryByText('quickLog.fields.odometerHintBaseline')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));
    await waitFor(() => expect(screen.getAllByText('quickLog.messages.validNumbers').length).toBeGreaterThanOrEqual(2));
    expect(addLog).not.toHaveBeenCalled();
  });

  it('rejects non-finite and negative strings in OdometerHint and useQuickLogSubmit', async () => {
    const { rerender } = render(<OdometerHint odometerKm="abc" lastReading={null} />);
    expect(screen.getByText('quickLog.messages.validNumbers')).toBeInTheDocument();
    expect(screen.queryByText('quickLog.fields.odometerHintBaseline')).not.toBeInTheDocument();

    rerender(<OdometerHint odometerKm="Infinity" lastReading={10000} nextReading={null} />);
    expect(screen.getByText('quickLog.messages.validNumbers')).toBeInTheDocument();

    rerender(<OdometerHint odometerKm="100abc" lastReading={10000} nextReading={11000} />);
    expect(screen.getByText('quickLog.messages.validNumbers')).toBeInTheDocument();

    rerender(<OdometerHint odometerKm="-1" lastReading={10000} nextReading={11000} />);
    expect(screen.getByText('quickLog.messages.validNumbers')).toBeInTheDocument();

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const setMessage = vi.fn();
    for (const badOdo of ['Infinity', '100abc', '-5']) {
      setMessage.mockClear();
      const { result } = renderHook(
        () =>
          useQuickLogSubmit({
            user: mockUser as never,
            hasVehicles: true,
            vehicleId: 'vehicle-1',
            homeCurrency: 'EUR',
            lastOdometerReading: null,
            nextOdometerReading: null,
            fields: {
              brand: '',
              setBrand: vi.fn(),
              cost: '50',
              setCost: vi.fn(),
              distanceKm: '400',
              setDistanceKm: vi.fn(),
              odometerKm: badOdo,
              setOdometerKm: vi.fn(),
              fuelAmountLiters: '30',
              setFuelAmountLiters: vi.fn(),
              fillType: 'full',
              setFillType: vi.fn(),
              missedPrevious: false,
              setMissedPrevious: vi.fn(),
              purpose: undefined,
              setPurpose: vi.fn(),
              loggedAt: '2026-12-01T10:00',
              setLoggedAt: vi.fn(),
              loggedAtDate: new Date('2026-12-01T10:00'),
              reset: vi.fn(),
            },
            rate: {
              currency: 'EUR',
              setCurrency: vi.fn(),
              exchangeRate: 1,
              isFetchingRate: false,
              handleRateChange: vi.fn(),
              clearManualRate: vi.fn(),
            },
            pin: {
              location: null,
              locationMode: 'gps',
              showMap: false,
              setShowMap: vi.fn(),
              matchedStation: null,
              isResolvingStation: false,
              isDetecting: false,
              handlePinChange: vi.fn(),
              pinAndShow: vi.fn(),
              detectNow: vi.fn(),
              reset: vi.fn(),
            },
            receipt: {
              receiptFile: null,
              setReceiptFile: vi.fn(),
              isExtracting: false,
              extractedData: null,
              setExtractedData: vi.fn(),
              handleExtractData: vi.fn(),
              handleConfirmExtraction: vi.fn(),
              handleCancelExtraction: vi.fn(),
            },
            setMessage,
            setStationWarning: vi.fn(),
            t: mockT as never,
          }),
        { wrapper }
      );

      await act(async () => {
        await result.current.handleSubmit({ preventDefault: vi.fn() } as never);
      });
      expect(setMessage).toHaveBeenCalledWith({ type: 'error', text: 'quickLog.messages.validNumbers' });
      expect(addLog).not.toHaveBeenCalled();
    }
  });

  it('preselects the vehicle from ?vehicleId= over the default vehicle', async () => {
    vi.mocked(fetchVehicles).mockResolvedValue([
      { ...mockVehicle, id: 'v-default', name: 'Default Car', isDefault: true },
      { ...mockVehicle, id: 'v-second', name: 'Second Car', isDefault: false },
    ] as never);

    renderPage('/?vehicleId=v-second');

    expect(await screen.findByRole('radio', { name: 'Second Car' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Default Car' })).not.toBeChecked();

    fireEvent.click(screen.getByRole('radio', { name: 'Default Car' }));
    expect(screen.getByRole('radio', { name: 'Default Car' })).toBeChecked();
  });

  it('collapses duplicate brand casing and punctuation variants to one canonical suggestion sorted alphabetically', async () => {
    vi.mocked(fetchRecentBrands).mockResolvedValue([
      'Shell',
      'Shell',
      'Circle-K',
      'Circle K',
      'Circle K',
      'Applegreen',
    ]);

    renderPage();

    await waitFor(() => expect(fetchRecentBrands).toHaveBeenCalled());
    await waitFor(() => {
      const options = Array.from(document.querySelectorAll('#brand-suggestions option')).map(
        (o) => o.getAttribute('value'),
      );
      expect(options).toEqual(['Applegreen', 'Circle K', 'Shell']);
    });
  });

  it('syncs vehicle selection when ?vehicleId= changes via router navigation after user selection', async () => {
    vi.mocked(fetchVehicles).mockResolvedValue([
      { ...mockVehicle, id: 'v-default', name: 'Default Car', isDefault: true },
      { ...mockVehicle, id: 'v-second', name: 'Second Car', isDefault: false },
      { ...mockVehicle, id: 'v-third', name: 'Third Car', isDefault: false },
    ] as never);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/?vehicleId=v-second']}>
          <Link to="/?vehicleId=v-third">Switch to third</Link>
          <QuickLogPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('radio', { name: 'Second Car' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'Default Car' }));
    expect(screen.getByRole('radio', { name: 'Default Car' })).toBeChecked();

    fireEvent.click(screen.getByRole('link', { name: 'Switch to third' }));
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Third Car' })).toBeChecked());
  });

  it('renders cleanly standalone without a Router wrapper and reads ?vehicleId= from window.location.search', async () => {
    vi.mocked(fetchVehicles).mockResolvedValue([
      { ...mockVehicle, id: 'v-default', name: 'Default Car', isDefault: true },
      { ...mockVehicle, id: 'v-second', name: 'Second Car', isDefault: false },
    ] as never);

    const originalUrl = window.location.pathname + window.location.search;
    window.history.replaceState({}, '', '/?vehicleId=v-second');
    try {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(<QueryClientProvider client={client}><QuickLogPage /></QueryClientProvider>);

      expect(await screen.findByRole('radio', { name: 'Second Car' })).toBeChecked();
    } finally {
      window.history.replaceState({}, '', originalUrl);
    }
  });

  it('shows 1-tap Repeat Last brand pill with canonical spelling, fills brand on click, and hides once typed', async () => {
    vi.mocked(fetchRecentBrands).mockResolvedValue(['Circle K', 'Shell']);
    vi.mocked(fetchLastBrand).mockResolvedValue('circle-k');

    renderPage();

    const pill = await screen.findByRole('button', { name: 'quickLog.fields.repeatLast:Circle K' });
    expect(pill).toBeInTheDocument();

    fireEvent.click(pill);

    const brandInput = screen.getByLabelText(/quickLog\.fields\.fillingStation/) as HTMLInputElement;
    expect(brandInput.value).toBe('Circle K');
    expect(screen.queryByRole('button', { name: /quickLog\.fields\.repeatLast/ })).not.toBeInTheDocument();

    fireEvent.change(brandInput, { target: { value: '' } });
    expect(await screen.findByRole('button', { name: 'quickLog.fields.repeatLast:Circle K' })).toBeInTheDocument();

    fireEvent.change(brandInput, { target: { value: 'Maxol' } });
    expect(screen.queryByRole('button', { name: /quickLog\.fields\.repeatLast/ })).not.toBeInTheDocument();
  });

  it('keeps the form usable with no error alert when fetchLastBrand rejects', async () => {
    vi.mocked(fetchLastBrand).mockRejectedValueOnce(new Error('network error'));

    renderPage();

    const brandInput = await screen.findByLabelText(/quickLog\.fields\.fillingStation/);
    await waitFor(() => expect(fetchLastBrand).toHaveBeenCalledTimes(1));

    expect(brandInput).toBeEnabled();
    expect(screen.queryByRole('button', { name: /quickLog\.fields\.repeatLast/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(/network error/i)).not.toBeInTheDocument();

    fireEvent.change(brandInput, { target: { value: 'Maxol' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

    await waitFor(() => expect(addLog).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('quickLog.messages.savedNoLocation')).toBeInTheDocument();
  });

  it('shows an amber cross-check warning when receipt total and litres * unitPrice differ by >5%', async () => {
    vi.mocked(extractDataFromReceipt).mockResolvedValue({
      cost: 60,
      fuelAmountLiters: 25,
      brand: 'Shell',
      purchaseDate: null,
      purchaseTime: null,
      address: null,
      currency: 'EUR',
      unitPrice: 1.8,
    });

    renderPage();
    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());

    const file = new File(['mock'], 'receipt.jpg', { type: 'image/jpeg' });
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [file] } });
    fireEvent.click(await screen.findByRole('button', { name: 'receipt.autoFillWithAI' }));

    const warning = await screen.findByRole('status');
    expect(warning).toHaveTextContent('quickLog.ai.mismatchWarning:45.00:60.00');
  });

  it('does not show cross-check warning when receipt total matches litres * unitPrice within 5%', async () => {
    vi.mocked(extractDataFromReceipt).mockResolvedValue({
      cost: 50,
      fuelAmountLiters: 28,
      brand: 'Shell',
      purchaseDate: null,
      purchaseTime: null,
      address: null,
      currency: 'EUR',
      unitPrice: 1.79,
    });

    renderPage();
    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());

    const file = new File(['mock'], 'receipt.jpg', { type: 'image/jpeg' });
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [file] } });
    fireEvent.click(await screen.findByRole('button', { name: 'receipt.autoFillWithAI' }));

    await screen.findByRole('button', { name: 'receipt.useValues' });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('auto-selects currency and fetches exchange rate when confirming a foreign-currency receipt', async () => {
    vi.mocked(fetchExchangeRate).mockResolvedValue(0.92);
    vi.mocked(extractDataFromReceipt).mockResolvedValue({
      cost: 45,
      fuelAmountLiters: 30,
      brand: 'Shell',
      purchaseDate: '2026-06-20',
      purchaseTime: '14:30',
      address: null,
      currency: 'usd',
      unitPrice: 1.5,
    });

    renderPage();
    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.currency')).toBeInTheDocument());

    const file = new File(['mock'], 'receipt.jpg', { type: 'image/jpeg' });
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [file] } });
    fireEvent.click(await screen.findByRole('button', { name: 'receipt.autoFillWithAI' }));

    const currencyRow = (await screen.findByText(/receipt\.currency/)).closest('li');
    expect(currencyRow).toHaveTextContent('receipt.currency: usd');
    expect(screen.getByText(/receipt\.unitPrice/).closest('li')).toHaveTextContent('receipt.unitPrice: 1.5');

    fireEvent.click(screen.getByRole('button', { name: 'receipt.useValues' }));

    const currencySelect = screen.getByLabelText('quickLog.fields.currency') as HTMLSelectElement;
    expect(currencySelect.value).toBe('USD');
    await waitFor(() => {
      expect(fetchExchangeRate).toHaveBeenCalledWith(expect.any(Date), 'USD', 'EUR');
      const calls = vi.mocked(fetchExchangeRate).mock.calls;
      const rateDate = calls[calls.length - 1][0];
      const ymd = `${rateDate.getFullYear()}-${String(rateDate.getMonth() + 1).padStart(2, '0')}-${String(rateDate.getDate()).padStart(2, '0')}`;
      expect(ymd).toBe('2026-06-20');
    });
    await waitFor(() => expect((screen.getByLabelText(/quickLog.fields.exchangeRate/) as HTMLInputElement).value).toBe('0.92'));
  });

  it('hides blank currency and non-positive unitPrice in extracted receipt preview', async () => {
    vi.mocked(extractDataFromReceipt).mockResolvedValue({
      cost: 45,
      fuelAmountLiters: 30,
      brand: 'Shell',
      purchaseDate: null,
      purchaseTime: null,
      address: null,
      currency: '   ',
      unitPrice: 0,
    });

    renderPage();
    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());

    const file = new File(['mock'], 'receipt.jpg', { type: 'image/jpeg' });
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [file] } });
    fireEvent.click(await screen.findByRole('button', { name: 'receipt.autoFillWithAI' }));

    await screen.findByRole('button', { name: 'receipt.useValues' });
    expect(screen.queryByText(/receipt\.currency/)).not.toBeInTheDocument();
    expect(screen.queryByText(/receipt\.unitPrice/)).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('parses natural-language entry in QuickParseBar to fill cost, currency, fuel, odometer, brand and fetch exchange rate', async () => {
    vi.mocked(fetchExchangeRate).mockResolvedValue(1.18);

    renderPage();

    const parseInput = await screen.findByLabelText('quickLog.quickParse.label');
    fireEvent.change(parseInput, {
      target: { value: 'Spent 58 GBP at Circle K for 34.2L odo 84210' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'quickLog.quickParse.apply' }));

    expect((document.getElementById('cost') as HTMLInputElement).value).toBe('58');
    expect((document.getElementById('fuelAmount') as HTMLInputElement).value).toBe('34.2');
    expect((document.getElementById('odometer') as HTMLInputElement).value).toBe('84210');
    expect((document.getElementById('brand') as HTMLInputElement).value).toBe('Circle K');
    expect((document.getElementById('currency') as HTMLSelectElement).value).toBe('GBP');

    await waitFor(() => expect(fetchExchangeRate).toHaveBeenCalledWith(expect.any(Date), 'GBP', 'EUR'));
    expect(screen.getByRole('status')).toHaveTextContent('quickLog.quickParse.applied:5');
    expect(addLog).not.toHaveBeenCalled();
  });

  it('applies QuickParseBar on Enter without submitting the form, wires purpose, and skips unsupported currency', async () => {
    renderPage();

    const parseInput = await screen.findByLabelText('quickLog.quickParse.label');

    // Purpose alone is wired -> applied count 1 and selects purpose pill
    fireEvent.change(parseInput, { target: { value: 'business' } });
    fireEvent.keyDown(parseInput, { key: 'Enter', code: 'Enter' });
    expect(screen.getByRole('status')).toHaveTextContent('quickLog.quickParse.applied:1');
    expect(screen.getByRole('button', { name: 'purpose.business' })).toHaveAttribute('aria-pressed', 'true');
    expect(addLog).not.toHaveBeenCalled();

    // Unrecognized text -> applied count 0 -> noMatch
    fireEvent.change(parseInput, { target: { value: 'just drove around' } });
    fireEvent.keyDown(parseInput, { key: 'Enter', code: 'Enter' });
    expect(screen.getByRole('status')).toHaveTextContent('quickLog.quickParse.noMatch');

    // Unsupported currency SEK is excluded from applied count and does not overwrite EUR; partial fill & distance are applied.
    fireEvent.change(parseInput, { target: { value: 'Top-up 500 SEK 25L dist 300km' } });
    fireEvent.keyDown(parseInput, { key: 'Enter', code: 'Enter' });

    expect((document.getElementById('cost') as HTMLInputElement).value).toBe('500');
    expect((document.getElementById('currency') as HTMLSelectElement).value).toBe('EUR');
    expect((document.getElementById('fuelAmount') as HTMLInputElement).value).toBe('25');
    expect((document.getElementById('distance') as HTMLInputElement).value).toBe('300');
    expect(screen.getByRole('radio', { name: 'quickLog.fields.fillType_partial' })).toBeChecked();
    expect(screen.getByRole('status')).toHaveTextContent('quickLog.quickParse.applied:4');
    expect(addLog).not.toHaveBeenCalled();
  });

  it('allows toggling and clearing trip purpose pills and resets purpose after submit', async () => {
    renderPage();
    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());

    const businessPill = screen.getByRole('button', { name: 'purpose.business' });
    const commutePill = screen.getByRole('button', { name: 'purpose.commute' });
    expect(businessPill).toHaveAttribute('aria-pressed', 'false');

    // Select business, then toggle off by clicking again
    fireEvent.click(businessPill);
    expect(businessPill).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(businessPill);
    expect(businessPill).toHaveAttribute('aria-pressed', 'false');

    // Select commute, submit, verify payload & reset
    fireEvent.click(commutePill);
    expect(commutePill).toHaveAttribute('aria-pressed', 'true');
    fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '400' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '30' } });
    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

    await waitFor(() => expect(addLog).toHaveBeenCalledTimes(1));
    expect(vi.mocked(addLog).mock.calls[0][0]).toMatchObject({ purpose: 'commute' });
    await waitFor(() => expect(commutePill).toHaveAttribute('aria-pressed', 'false'));

    // Submitting without purpose omits the purpose property entirely
    fireEvent.change(screen.getByLabelText('quickLog.fields.totalCost'), { target: { value: '40' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.distance'), { target: { value: '300' } });
    fireEvent.change(screen.getByLabelText('quickLog.fields.fuel'), { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: /quickLog.submit.save/ }));

    await waitFor(() => expect(addLog).toHaveBeenCalledTimes(2));
    expect('purpose' in vi.mocked(addLog).mock.calls[1][0]).toBe(false);
  });

  it('parses "Spent 58 euro business 34L" via QuickParseBar and selects the business purpose pill', async () => {
    renderPage();

    const parseInput = await screen.findByLabelText('quickLog.quickParse.label');
    fireEvent.change(parseInput, { target: { value: 'Spent 58 euro business 34L' } });
    fireEvent.click(screen.getByRole('button', { name: 'quickLog.quickParse.apply' }));

    expect((document.getElementById('cost') as HTMLInputElement).value).toBe('58');
    expect((document.getElementById('fuelAmount') as HTMLInputElement).value).toBe('34');
    expect(screen.getByRole('button', { name: 'purpose.business' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('status')).toHaveTextContent('quickLog.quickParse.applied:4');
  });

  it('preserves explicit QuickParseBar trip distance when prior odometer reading exists', async () => {
    vi.mocked(getLastOdometerReading).mockResolvedValue(84000);

    renderPage();

    const parseInput = await screen.findByLabelText('quickLog.quickParse.label');
    await waitFor(() => expect(getLastOdometerReading).toHaveBeenCalled());

    fireEvent.change(parseInput, {
      target: { value: 'Spent 58 euro at Circle K for 34.2L, trip 210 km, odo 84250' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'quickLog.quickParse.apply' }));

    expect((document.getElementById('odometer') as HTMLInputElement).value).toBe('84250');
    expect((document.getElementById('distance') as HTMLInputElement).value).toBe('210');
    expect(await screen.findByText('quickLog.fields.odometerHintCalculating')).toBeInTheDocument();
    expect((document.getElementById('distance') as HTMLInputElement).value).toBe('210');

    // Subsequent manual odometer edits resume auto-calculating distance from lastOdometerReading.
    fireEvent.change(document.getElementById('odometer') as HTMLInputElement, {
      target: { value: '84300' },
    });
    expect((document.getElementById('distance') as HTMLInputElement).value).toBe('300.0');
  });

  it('rounds miles-converted odometer to an integer and distance to 1 decimal place in QuickParseBar', async () => {
    renderPage();

    const parseInput = await screen.findByLabelText('quickLog.quickParse.label');
    fireEvent.change(parseInput, {
      target: { value: '34L 210 miles odo 52000 mi' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'quickLog.quickParse.apply' }));

    const odometerVal = (document.getElementById('odometer') as HTMLInputElement).value;
    const distanceVal = (document.getElementById('distance') as HTMLInputElement).value;
    expect(odometerVal).toBe('83686');
    expect(distanceVal).toBe('338');
    expect(Number.isInteger(Number(odometerVal))).toBe(true);
    expect(distanceVal).toMatch(/^\d+(?:\.\d)?$/);
    expect((document.getElementById('fuelAmount') as HTMLInputElement).value).toBe('34');
  });

  it('defaults to Fuel mode without fetching maintenance logs, and switches cleanly to Service mode', async () => {
    renderPage();

    await waitFor(() => expect(screen.getByLabelText('quickLog.fields.totalCost')).toBeInTheDocument());
    const modeGroup = screen.getByRole('group', { name: 'quickLog.mode.label' });
    const fuelBtn = modeGroup.querySelector('button:first-child') as HTMLButtonElement;
    const serviceBtn = modeGroup.querySelector('button:last-child') as HTMLButtonElement;

    expect(fuelBtn).toHaveAttribute('aria-pressed', 'true');
    expect(serviceBtn).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('heading', { name: 'quickLog.title' })).toBeInTheDocument();
    expect(fetchMaintenanceLogs).not.toHaveBeenCalled();

    fireEvent.click(serviceBtn);

    expect(serviceBtn).toHaveAttribute('aria-pressed', 'true');
    expect(fuelBtn).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('heading', { name: 'quickLog.serviceTitle' })).toBeInTheDocument();
    expect(screen.getByLabelText('maintenance.form.title')).toBeInTheDocument();
    await waitFor(() => expect(fetchMaintenanceLogs).toHaveBeenCalledWith('user-1', undefined));
  });

  it('prefills Service mode from URL query params (type, vehicleId, category, title) and sanitizes invalid/long params', async () => {
    vi.mocked(fetchVehicles).mockResolvedValue([
      { ...mockVehicle, id: 'v1', name: 'Car 1', isDefault: true },
      { ...mockVehicle, id: 'v2', name: 'Car 2', isDefault: false },
    ] as never);

    const firstRender = renderPage('/?type=service&vehicleId=v2&category=oil_change&title=Oil');

    expect(await screen.findByRole('radio', { name: 'Car 2' })).toBeChecked();
    expect(screen.getByRole('heading', { name: 'quickLog.serviceTitle' })).toBeInTheDocument();
    expect((screen.getByLabelText('maintenance.form.category') as HTMLSelectElement).value).toBe('oil_change');
    expect((screen.getByLabelText('maintenance.form.title') as HTMLInputElement).value).toBe('Oil');
    firstRender.unmount();

    // Invalid category falls back to 'service', long title caps at 200 chars
    const longTitle = 'A'.repeat(250);
    renderPage(`/?type=service&category=bogus_cat&title=${longTitle}`);
    expect((await screen.findByLabelText('maintenance.form.category') as HTMLSelectElement).value).toBe('service');
    expect((screen.getByLabelText('maintenance.form.title') as HTMLInputElement).value).toHaveLength(200);
  });

  it('carries over selected vehicle when switching Fuel -> Service -> Fuel', async () => {
    vi.mocked(fetchVehicles).mockResolvedValue([
      { ...mockVehicle, id: 'v1', name: 'Car 1', isDefault: true },
      { ...mockVehicle, id: 'v2', name: 'Car 2', isDefault: false },
    ] as never);

    renderPage();

    fireEvent.click(await screen.findByRole('radio', { name: 'Car 2' }));
    expect(screen.getByRole('radio', { name: 'Car 2' })).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: 'quickLog.mode.service' }));
    expect(await screen.findByRole('radio', { name: 'Car 2' })).toBeChecked();

    fireEvent.click(screen.getByRole('radio', { name: 'Car 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'quickLog.mode.fuel' }));
    expect(await screen.findByRole('radio', { name: 'Car 1' })).toBeChecked();
  });

  it('submits an inline service entry, resets fields, keeps vehicle, and shows View in Service link', async () => {
    vi.mocked(fetchVehicles).mockResolvedValue([
      { ...mockVehicle, id: 'v1', name: 'Car 1', isDefault: true },
      { ...mockVehicle, id: 'v2', name: 'Car 2', isDefault: false },
    ] as never);
    vi.mocked(getLastOdometerReading).mockResolvedValue(42000);

    renderPage('/?type=service&vehicleId=v2');

    const titleInput = (await screen.findByLabelText('maintenance.form.title')) as HTMLInputElement;
    expect(await screen.findByText('maintenance.form.odometerHint')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('maintenance.form.category'), {
      target: { value: 'brakes' },
    });
    fireEvent.change(titleInput, { target: { value: 'Brake Pads' } });
    fireEvent.change(screen.getByLabelText('maintenance.form.cost'), {
      target: { value: '240' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'maintenance.form.save' }));

    await waitFor(() => expect(addMaintenanceLog).toHaveBeenCalledTimes(1));
    expect(vi.mocked(addMaintenanceLog).mock.calls[0][0]).toMatchObject({
      userId: 'user-1',
      vehicleId: 'v2',
      category: 'brakes',
      title: 'Brake Pads',
      cost: 240,
    });

    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent('maintenance.messages.savedSuccess');
    expect(screen.getByRole('link', { name: 'quickLog.viewInService' })).toHaveAttribute(
      'href',
      '/maintenance?vehicleId=v2',
    );

    // Fields reset while selected vehicle stays v2 and category resets to 'service'
    expect(titleInput.value).toBe('');
    expect((screen.getByLabelText('maintenance.form.cost') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('maintenance.form.category') as HTMLSelectElement).value).toBe('service');
    expect(screen.getByRole('radio', { name: 'Car 2' })).toBeChecked();
  });

  it('shows offline confirmation notice with View in Service link when inline service saves offline', async () => {
    vi.mocked(addMaintenanceLog).mockResolvedValueOnce({ id: 'm-off', savedOffline: true });

    renderPage('/?type=service');

    fireEvent.change(await screen.findByLabelText('maintenance.form.title'), {
      target: { value: 'Offline Tyre Check' },
    });
    fireEvent.change(screen.getByLabelText('maintenance.form.cost'), {
      target: { value: '35' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'maintenance.form.save' }));

    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent('quickLog.messages.savedOffline');
    expect(screen.getByRole('link', { name: 'quickLog.viewInService' })).toHaveAttribute(
      'href',
      '/maintenance?vehicleId=vehicle-1',
    );
  });
});
