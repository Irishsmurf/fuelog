import { createElement, type ReactNode } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  addDoc,
  deleteDoc,
  deleteField,
  doc,
  getDocs,
  orderBy,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { CURRENT_SCHEMA_VERSION } from '@fuelog/core';
import {
  addMaintenanceLog,
  deleteMaintenanceLog,
  fetchMaintenanceLogs,
  updateMaintenanceLog,
  type NewMaintenanceLog,
} from '../maintenance';
import {
  useAddMaintenanceLog,
  useDeleteMaintenanceLog,
  useMaintenanceLogs,
  useUpdateMaintenanceLog,
} from '../maintenanceHooks';
import { maintenanceKeys } from '../keys';
import { deleteReceipt } from '../../firebase/storageService';

vi.mock('../../firebase/config', () => ({ db: {} }));
vi.mock('@sentry/react', () => ({ captureMessage: vi.fn() }));
vi.mock('../../firebase/storageService', () => ({
  deleteReceipt: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    collection: vi.fn(() => ({ path: 'maintenanceLogs' })),
    doc: vi.fn((_db: unknown, col: string, id: string) => ({ path: `${col}/${id}` })),
    where: vi.fn((field: string, op: string, value: unknown) => ({ field, op, value })),
    orderBy: vi.fn((field: string, dir: string) => ({ field, dir })),
    query: vi.fn((_c: unknown, ...cs: unknown[]) => ({ cs })),
    deleteField: vi.fn(() => ({ __sentinel: 'deleteField' })),
    getDocs: vi.fn(),
    addDoc: vi.fn(),
    updateDoc: vi.fn(),
    deleteDoc: vi.fn(),
  };
});

const ts = Timestamp.fromDate(new Date('2026-06-01T10:00:00Z'));

describe('maintenance data layer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('fetchMaintenanceLogs', () => {
    it('queries user maintenance logs newest-first and parses docs with ids', async () => {
      vi.mocked(getDocs).mockResolvedValue({
        docs: [
          {
            id: 'm1',
            data: () => ({
              userId: 'u1',
              vehicleId: 'v1',
              timestamp: ts,
              category: 'oil_change',
              title: 'Oil & Filter',
              cost: 85,
            }),
          },
        ],
      } as never);

      const logs = await fetchMaintenanceLogs('u1');

      expect(where).toHaveBeenCalledWith('userId', '==', 'u1');
      expect(where).not.toHaveBeenCalledWith('vehicleId', expect.anything(), expect.anything());
      expect(orderBy).toHaveBeenCalledWith('timestamp', 'desc');
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({
        id: 'm1',
        vehicleId: 'v1',
        category: 'oil_change',
        title: 'Oil & Filter',
        cost: 85,
      });
    });

    it('adds a vehicleId filter when specified', async () => {
      vi.mocked(getDocs).mockResolvedValue({ docs: [] } as never);

      await fetchMaintenanceLogs('u1', 'v2');

      expect(where).toHaveBeenCalledWith('userId', '==', 'u1');
      expect(where).toHaveBeenCalledWith('vehicleId', '==', 'v2');
      expect(orderBy).toHaveBeenCalledWith('timestamp', 'desc');
    });
  });

  describe('addMaintenanceLog', () => {
    it('strips undefined values, stamps source and schemaVersion, and returns ref.id', async () => {
      vi.mocked(addDoc).mockResolvedValue({ id: 'new-maint-1' } as never);

      const input = {
        userId: 'u1',
        vehicleId: 'v1',
        timestamp: ts,
        category: 'tyres',
        title: 'Front Tyres',
        cost: 240,
        provider: undefined,
        notes: undefined,
        odometerKm: 52000,
      } as unknown as NewMaintenanceLog;

      const id = await addMaintenanceLog(input);

      expect(id).toBe('new-maint-1');
      const written = vi.mocked(addDoc).mock.calls[0][1] as Record<string, unknown>;
      expect(written).toEqual({
        userId: 'u1',
        vehicleId: 'v1',
        timestamp: ts,
        category: 'tyres',
        title: 'Front Tyres',
        cost: 240,
        odometerKm: 52000,
        source: 'app',
        schemaVersion: CURRENT_SCHEMA_VERSION,
      });
      expect('provider' in written).toBe(false);
      expect('notes' in written).toBe(false);
    });
  });

  describe('updateMaintenanceLog', () => {
    it('strips undefined and converts explicit null fields to deleteField()', async () => {
      vi.mocked(updateDoc).mockResolvedValue(undefined);

      await updateMaintenanceLog('m1', {
        title: 'Updated Oil Change',
        cost: 95,
        provider: undefined,
        notes: null,
        odometerKm: null,
        nextDueOdometerKm: null,
        nextDueDate: null,
      });

      expect(doc).toHaveBeenCalledWith({}, 'maintenanceLogs', 'm1');
      const sentinel = vi.mocked(deleteField).mock.results[0].value;
      expect(updateDoc).toHaveBeenCalledWith(
        { path: 'maintenanceLogs/m1' },
        {
          title: 'Updated Oil Change',
          cost: 95,
          notes: sentinel,
          odometerKm: sentinel,
          nextDueOdometerKm: sentinel,
          nextDueDate: sentinel,
        },
      );
      const payload = vi.mocked(updateDoc).mock.calls[0][1] as unknown as Record<string, unknown>;
      expect('provider' in payload).toBe(false);
    });
  });

  describe('deleteMaintenanceLog', () => {
    it('deletes the Firestore document first and calls deleteReceipt when receiptUrl is provided', async () => {
      const order: string[] = [];
      vi.mocked(deleteDoc).mockImplementation(async () => {
        order.push('deleteDoc');
      });
      vi.mocked(deleteReceipt).mockImplementation(async () => {
        order.push('deleteReceipt');
      });

      await deleteMaintenanceLog('m1', 'https://example.com/receipt.jpg');

      expect(doc).toHaveBeenCalledWith({}, 'maintenanceLogs', 'm1');
      expect(deleteDoc).toHaveBeenCalledWith({ path: 'maintenanceLogs/m1' });
      expect(deleteReceipt).toHaveBeenCalledWith('https://example.com/receipt.jpg');
      expect(order).toEqual(['deleteDoc', 'deleteReceipt']);
    });

    it('skips deleteReceipt when receiptUrl is absent', async () => {
      vi.mocked(deleteDoc).mockResolvedValue(undefined);

      await deleteMaintenanceLog('m2');

      expect(deleteDoc).toHaveBeenCalledWith({ path: 'maintenanceLogs/m2' });
      expect(deleteReceipt).not.toHaveBeenCalled();
    });

    it('swallows best-effort receipt deletion errors', async () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.mocked(deleteDoc).mockResolvedValue(undefined);
      vi.mocked(deleteReceipt).mockRejectedValueOnce(new Error('storage error'));

      await expect(
        deleteMaintenanceLog('m3', 'https://example.com/broken.jpg'),
      ).resolves.toBeUndefined();
      expect(errSpy).toHaveBeenCalled();
      errSpy.mockRestore();
    });
  });

  describe('maintenanceHooks', () => {
    function setup() {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const invalidate = vi.spyOn(client, 'invalidateQueries');
      const wrapper = ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client }, children);
      return { client, invalidate, wrapper };
    }

    it('does not fetch when uid is undefined', () => {
      const { wrapper } = setup();
      renderHook(() => useMaintenanceLogs(undefined), { wrapper });
      expect(getDocs).not.toHaveBeenCalled();
    });

    it('invalidates maintenanceKeys.all(uid) on add, update, and delete', async () => {
      vi.mocked(addDoc).mockResolvedValue({ id: 'm-new' } as never);
      vi.mocked(updateDoc).mockResolvedValue(undefined);
      vi.mocked(deleteDoc).mockResolvedValue(undefined);
      const { invalidate, wrapper } = setup();

      const addHook = renderHook(() => useAddMaintenanceLog('u1'), { wrapper });
      await act(() =>
        addHook.result.current.mutateAsync({
          userId: 'u1',
          vehicleId: 'v1',
          timestamp: ts,
          category: 'service',
          title: 'Service',
          cost: 120,
        }),
      );

      const updateHook = renderHook(() => useUpdateMaintenanceLog('u1'), { wrapper });
      await act(() =>
        updateHook.result.current.mutateAsync({ id: 'm-new', updates: { cost: 130 } }),
      );

      const deleteHook = renderHook(() => useDeleteMaintenanceLog('u1'), { wrapper });
      await act(() =>
        deleteHook.result.current.mutateAsync({
          id: 'm-new',
          receiptUrl: 'https://example.com/r.jpg',
        }),
      );

      const keys = invalidate.mock.calls.map(
        (c) => (c[0] as { queryKey: unknown[] }).queryKey,
      );
      expect(keys).toEqual([
        maintenanceKeys.all('u1'),
        maintenanceKeys.all('u1'),
        maintenanceKeys.all('u1'),
      ]);
    });
  });
});
