import type { ReactNode } from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Timestamp } from 'firebase/firestore';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useUrgentMaintenanceStatus } from '../useUrgentMaintenanceStatus';
import { fetchVehicles } from '../../data/vehicles';
import { fetchMaintenanceLogs } from '../../data/maintenance';
import { getLastOdometerReading } from '../../firebase/firestoreService';
import type { MaintenanceLog, Vehicle } from '../../utils/types';

vi.mock('../../firebase/config', () => ({ db: {} }));

vi.mock('../../data/vehicles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/vehicles')>();
  return { ...actual, fetchVehicles: vi.fn() };
});

vi.mock('../../data/maintenance', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/maintenance')>();
  return { ...actual, fetchMaintenanceLogs: vi.fn() };
});

vi.mock('../../firebase/firestoreService', () => ({
  getLastOdometerReading: vi.fn(),
}));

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

const maintLog = (id: string, over: Partial<MaintenanceLog> = {}): MaintenanceLog =>
  ({
    id,
    userId: 'user-1',
    vehicleId: 'v1',
    timestamp: tsDaysFromNow(-10),
    category: 'service',
    title: 'Annual Service',
    cost: 120,
    ...over,
  }) as MaintenanceLog;

function renderStatusHook(uid: string | undefined = 'user-1') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useUrgentMaintenanceStatus(uid), { wrapper });
}

describe('useUrgentMaintenanceStatus', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fetchVehicles).mockResolvedValue([vehicle('v1'), vehicle('v2')]);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([]);
    vi.mocked(getLastOdometerReading).mockResolvedValue(null);
  });

  it('returns overdue status for date-based reminders without calling getLastOdometerReading', async () => {
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      maintLog('m1', {
        vehicleId: 'v1',
        nextDueDate: tsDaysFromNow(-2),
      }),
    ]);

    const { result } = renderStatusHook('user-1');

    await waitFor(() => expect(result.current.status).toBe('overdue'));
    expect(result.current).toEqual({
      status: 'overdue',
      overdueCount: 1,
      dueSoonCount: 0,
    });
    expect(getLastOdometerReading).not.toHaveBeenCalled();
  });

  it('calls getLastOdometerReading ONLY for active vehicles whose latest category log has nextDueOdometerKm', async () => {
    vi.mocked(fetchVehicles).mockResolvedValue([
      vehicle('v1'),
      vehicle('v2'),
      vehicle('v3'),
      vehicle('v-arch', { isArchived: true }),
    ]);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      // v1: latest service log has nextDueOdometerKm -> NEEDS odometer lookup
      maintLog('m1', {
        vehicleId: 'v1',
        category: 'oil_change',
        timestamp: tsDaysFromNow(-5),
        odometerKm: 40000,
        nextDueOdometerKm: 50000,
      }),
      // v2: older record had nextDueOdometerKm, newer record in same category clears it -> NO lookup
      maintLog('m2-old', {
        vehicleId: 'v2',
        category: 'brakes',
        timestamp: tsDaysFromNow(-20),
        nextDueOdometerKm: 30000,
      }),
      maintLog('m2-new', {
        vehicleId: 'v2',
        category: 'brakes',
        timestamp: tsDaysFromNow(-2),
      }),
      // v3: date-only target -> NO lookup
      maintLog('m3', {
        vehicleId: 'v3',
        category: 'inspection',
        nextDueDate: tsDaysFromNow(90),
      }),
      // v-arch: archived vehicle with nextDueOdometerKm -> ignored
      maintLog('m-arch', {
        vehicleId: 'v-arch',
        category: 'tyres',
        nextDueOdometerKm: 10000,
        nextDueDate: tsDaysFromNow(-5),
      }),
    ]);
    // Fuel reading 49,500 km -> 500 km remaining (<= 1000 km -> due_soon)
    vi.mocked(getLastOdometerReading).mockResolvedValue(49500);

    const { result } = renderStatusHook('user-1');

    await waitFor(() => expect(result.current.status).toBe('due_soon'));
    expect(result.current).toEqual({
      status: 'due_soon',
      overdueCount: 0,
      dueSoonCount: 1,
    });
    expect(getLastOdometerReading).toHaveBeenCalledTimes(1);
    expect(getLastOdometerReading).toHaveBeenCalledWith('v1', expect.any(Date));
  });

  it('ignores archived vehicles completely', async () => {
    vi.mocked(fetchVehicles).mockResolvedValue([
      vehicle('v1', { isArchived: false }),
      vehicle('v-arch', { isArchived: true }),
    ]);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      maintLog('m-arch-date', {
        vehicleId: 'v-arch',
        nextDueDate: tsDaysFromNow(-10),
      }),
      maintLog('m-arch-odo', {
        vehicleId: 'v-arch',
        category: 'brakes',
        nextDueOdometerKm: 5000,
      }),
    ]);

    const { result } = renderStatusHook('user-1');

    await waitFor(() => expect(fetchMaintenanceLogs).toHaveBeenCalledTimes(1));
    expect(result.current).toEqual({
      status: null,
      overdueCount: 0,
      dueSoonCount: 0,
    });
    expect(getLastOdometerReading).not.toHaveBeenCalled();
  });

  it('fails open silently on query errors', async () => {
    vi.mocked(fetchMaintenanceLogs).mockRejectedValueOnce(new Error('firestore down'));

    const { result } = renderStatusHook('user-1');

    await waitFor(() => expect(fetchMaintenanceLogs).toHaveBeenCalledTimes(1));
    expect(result.current).toEqual({
      status: null,
      overdueCount: 0,
      dueSoonCount: 0,
    });

    vi.mocked(fetchMaintenanceLogs).mockResolvedValueOnce([
      maintLog('m1', { vehicleId: 'v1', odometerKm: 40000, nextDueOdometerKm: 50000 }),
    ]);
    vi.mocked(getLastOdometerReading).mockRejectedValueOnce(new Error('odometer read failed'));

    const { result: odoFailResult } = renderStatusHook('user-1');
    await waitFor(() => expect(getLastOdometerReading).toHaveBeenCalledTimes(1));
    expect(odoFailResult.current).toEqual({
      status: null,
      overdueCount: 0,
      dueSoonCount: 0,
    });
  });
});
