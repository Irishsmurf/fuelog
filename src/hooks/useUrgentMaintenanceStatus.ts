import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import {
  MAINTENANCE_CATEGORIES,
  evaluateMaintenanceReminders,
  type MaintenanceCategory,
  type MaintenanceRecordInput,
} from '@fuelog/core';
import { useMaintenanceLogs } from '../data/maintenanceHooks';
import { useVehicles } from '../data/vehicleHooks';
import { getLastOdometerReading } from '../firebase/firestoreService';
import type { MaintenanceLog, Vehicle } from '../utils/types';

export type UrgentMaintenanceStatus = 'overdue' | 'due_soon' | null;

export interface UrgentMaintenanceResult {
  status: UrgentMaintenanceStatus;
  overdueCount: number;
  dueSoonCount: number;
}

const NO_VEHICLES: Vehicle[] = [];
const NO_MAINTENANCE_LOGS: MaintenanceLog[] = [];
const EMPTY_RESULT: UrgentMaintenanceResult = {
  status: null,
  overdueCount: 0,
  dueSoonCount: 0,
};

function isFiniteNonNegative(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0;
}

function getTimestampMs(ts: unknown): number | null {
  if (!ts || typeof ts !== 'object') return null;
  const candidate = ts as { toMillis?: () => unknown; toDate?: () => unknown };
  if (typeof candidate.toMillis === 'function') {
    try {
      const ms = candidate.toMillis();
      if (typeof ms === 'number' && Number.isFinite(ms)) return ms;
    } catch {
      return null;
    }
  }
  if (typeof candidate.toDate === 'function') {
    try {
      const d = candidate.toDate();
      if (d instanceof Date && Number.isFinite(d.getTime())) return d.getTime();
    } catch {
      return null;
    }
  }
  return null;
}

function normalizeMaintenanceCategory(raw: unknown): MaintenanceCategory {
  return typeof raw === 'string' &&
    (MAINTENANCE_CATEGORIES as readonly string[]).includes(raw)
    ? (raw as MaintenanceCategory)
    : 'other';
}

function compareStringsAsc(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Computes lightweight fleet-wide overdue/due-soon reminder status for
 * primary navigation chrome without fetching full fuel history.
 *
 * Fetches `getLastOdometerReading` ONLY for active (non-archived) vehicles
 * whose latest maintenance record (by `timestampMs` desc, tie-broken by `id`
 * desc) in any category has a finite non-negative `nextDueOdometerKm`.
 * Fails open silently (`status: null`) on any query error.
 */
export function useUrgentMaintenanceStatus(
  uid: string | undefined,
): UrgentMaintenanceResult {
  const stableNowDate = useMemo(() => new Date(), []);
  const vehiclesQuery = useVehicles(uid, { includeArchived: true });
  const maintenanceQuery = useMaintenanceLogs(uid);

  const hasBaseError =
    !uid || vehiclesQuery.isError || maintenanceQuery.isError;
  const isBaseReady =
    Boolean(uid) &&
    !vehiclesQuery.isPending &&
    !maintenanceQuery.isPending &&
    !hasBaseError;

  const vehicles = vehiclesQuery.data ?? NO_VEHICLES;
  const maintenanceLogs = maintenanceQuery.data ?? NO_MAINTENANCE_LOGS;

  const { activeInputs, vehicleIdsNeedingOdo } = useMemo(() => {
    if (!isBaseReady) {
      return { activeInputs: [] as MaintenanceRecordInput[], vehicleIdsNeedingOdo: [] as string[] };
    }

    const activeVehicleIds = new Set<string>();
    for (const v of vehicles) {
      if (!v.isArchived && typeof v.id === 'string' && v.id.trim()) {
        activeVehicleIds.add(v.id.trim());
      }
    }

    const inputs: MaintenanceRecordInput[] = [];
    const latestByVehicleCategory = new Map<string, MaintenanceRecordInput>();

    for (const log of maintenanceLogs) {
      const safeVehicleId = typeof log.vehicleId === 'string' ? log.vehicleId.trim() : '';
      if (!safeVehicleId || !activeVehicleIds.has(safeVehicleId)) continue;
      const timestampMs = getTimestampMs(log.timestamp);
      if (timestampMs === null) continue;

      const category = normalizeMaintenanceCategory(log.category);
      const record: MaintenanceRecordInput = {
        id: log.id,
        vehicleId: safeVehicleId,
        timestampMs,
        category,
        title: typeof log.title === 'string' ? log.title : '',
        cost: isFiniteNonNegative(log.cost) ? log.cost : 0,
        odometerKm: log.odometerKm,
        nextDueOdometerKm: log.nextDueOdometerKm,
        nextDueDateMs: getTimestampMs(log.nextDueDate) ?? undefined,
        provider: typeof log.provider === 'string' ? log.provider : undefined,
        notes: typeof log.notes === 'string' ? log.notes : undefined,
      };
      inputs.push(record);

      const groupKey = `${safeVehicleId}\0${category}`;
      const existing = latestByVehicleCategory.get(groupKey);
      if (
        !existing ||
        record.timestampMs > existing.timestampMs ||
        (record.timestampMs === existing.timestampMs &&
          compareStringsAsc(record.id, existing.id) > 0)
      ) {
        latestByVehicleCategory.set(groupKey, record);
      }
    }

    const neededVehicleIds = new Set<string>();
    for (const latest of latestByVehicleCategory.values()) {
      if (isFiniteNonNegative(latest.nextDueOdometerKm)) {
        neededVehicleIds.add(latest.vehicleId);
      }
    }

    return {
      activeInputs: inputs,
      vehicleIdsNeedingOdo: Array.from(neededVehicleIds).sort(compareStringsAsc),
    };
  }, [isBaseReady, vehicles, maintenanceLogs]);

  const odometerQueries = useQueries({
    queries: vehicleIdsNeedingOdo.map((vehicleId) => ({
      queryKey: ['logs', uid, 'latestOdometerNav', vehicleId] as const,
      queryFn: () => getLastOdometerReading(vehicleId, stableNowDate),
      enabled: Boolean(uid),
      staleTime: 60_000,
      retry: false,
    })),
  });

  return useMemo<UrgentMaintenanceResult>(() => {
    if (!isBaseReady || activeInputs.length === 0) {
      return EMPTY_RESULT;
    }

    const latestOdometerByVehicle: Record<string, number> = {};
    const recordOdo = (vehicleId: string, reading: unknown) => {
      if (!isFiniteNonNegative(reading)) return;
      const prev = latestOdometerByVehicle[vehicleId];
      if (prev === undefined || reading > prev) {
        latestOdometerByVehicle[vehicleId] = reading;
      }
    };

    for (const input of activeInputs) {
      recordOdo(input.vehicleId, input.odometerKm);
    }
    for (let i = 0; i < vehicleIdsNeedingOdo.length; i += 1) {
      const q = odometerQueries[i];
      if (q && !q.isError) {
        recordOdo(vehicleIdsNeedingOdo[i], q.data);
      }
    }

    const reminders = evaluateMaintenanceReminders(activeInputs, latestOdometerByVehicle, undefined, {
      dateComparison: 'calendar',
    });
    const overdueCount = reminders.filter((r) => r.status === 'overdue').length;
    const dueSoonCount = reminders.filter((r) => r.status === 'due_soon').length;
    const status: UrgentMaintenanceStatus =
      overdueCount > 0 ? 'overdue' : dueSoonCount > 0 ? 'due_soon' : null;

    return { status, overdueCount, dueSoonCount };
  }, [isBaseReady, activeInputs, vehicleIdsNeedingOdo, odometerQueries]);
}
