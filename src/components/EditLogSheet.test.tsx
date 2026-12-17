import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Timestamp } from 'firebase/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import EditLogSheet from './history/EditLogSheet';
import type { Log, Vehicle } from '../utils/types';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock('../firebase/config', () => ({ db: {}, storage: {} }));
vi.mock('../firebase/firestoreService', () => ({
  getLastOdometerReading: vi.fn().mockResolvedValue(null),
  getNextOdometerReading: vi.fn().mockResolvedValue(null),
}));
vi.mock('../firebase/storageService', () => ({
  uploadReceipt: vi.fn().mockResolvedValue(''),
}));
vi.mock('./LocationPicker', () => ({ default: () => null }));
vi.mock('./ImageUpload', () => ({ default: () => null }));

const makeLog = (over: Partial<Log> = {}): Log =>
  ({
    id: 'log-1',
    userId: 'u1',
    vehicleId: 'v1',
    timestamp: Timestamp.fromDate(new Date('2026-06-15T12:00:00Z')),
    brand: 'Circle K',
    cost: 60,
    distanceKm: 420,
    fuelAmountLiters: 35,
    ...over,
  }) as Log;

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
];

function renderSheet(log: Log, onSave = vi.fn().mockResolvedValue(undefined)) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    onSave,
    ...render(
      <QueryClientProvider client={client}>
        <EditLogSheet
          editingLog={log}
          vehicles={vehicles}
          loadedLogs={[log]}
          userId="u1"
          homeCurrency="EUR"
          onClose={vi.fn()}
          onSave={onSave}
        />
      </QueryClientProvider>,
    ),
  };
}

describe('EditLogSheet (trip purpose)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('pre-selects existing log purpose and updates to a different purpose', async () => {
    const { onSave } = renderSheet(makeLog({ purpose: 'personal' }));

    const personalBtn = screen.getByRole('button', { name: 'purpose.personal' });
    const businessBtn = screen.getByRole('button', { name: 'purpose.business' });
    expect(personalBtn).toHaveAttribute('aria-pressed', 'true');
    expect(businessBtn).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(businessBtn);
    expect(businessBtn).toHaveAttribute('aria-pressed', 'true');
    expect(personalBtn).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(screen.getByRole('button', { name: 'history.edit.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][1]).toMatchObject({ purpose: 'business' });
  });

  it('clears existing log purpose by toggling off the active pill and emits purpose: null', async () => {
    const { onSave } = renderSheet(makeLog({ purpose: 'commute' }));

    const commuteBtn = screen.getByRole('button', { name: 'purpose.commute' });
    expect(commuteBtn).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(commuteBtn);
    expect(commuteBtn).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(screen.getByRole('button', { name: 'history.edit.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][1]).toMatchObject({ purpose: null });
  });

  it('omits purpose from updates when an untagged log is saved untagged, and sets it when picked', async () => {
    const { onSave, unmount } = renderSheet(makeLog());

    fireEvent.click(screen.getByRole('button', { name: 'history.edit.save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect('purpose' in onSave.mock.calls[0][1]).toBe(false);
    unmount();

    const { onSave: onSave2 } = renderSheet(makeLog());
    fireEvent.click(screen.getByRole('button', { name: 'purpose.commute' }));
    fireEvent.click(screen.getByRole('button', { name: 'history.edit.save' }));
    await waitFor(() => expect(onSave2).toHaveBeenCalledTimes(1));
    expect(onSave2.mock.calls[0][1]).toMatchObject({ purpose: 'commute' });
  });
});
