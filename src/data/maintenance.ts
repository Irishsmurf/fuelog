// Maintenance-log reads and writes. Pure Firestore access (no React) so it
// can be unit-tested and shared by hooks (see maintenanceHooks.ts).
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDocs,
  orderBy,
  query,
  setDoc,
  updateDoc,
  where,
  type QueryConstraint,
  type Timestamp,
} from 'firebase/firestore';
import { CURRENT_SCHEMA_VERSION } from '@fuelog/core';
import { db } from '../firebase/config';
import { maintenanceLogSchema, withId } from '../firebase/converters';
import { deleteReceipt } from '../firebase/storageService';
import type { MaintenanceLog, MaintenanceLogData } from '../utils/types';

/** A new maintenance log as written by the client. */
export type NewMaintenanceLog = Omit<
  MaintenanceLogData,
  'timestamp' | 'nextDueDate' | 'source' | 'schemaVersion'
> & {
  timestamp: Timestamp;
  nextDueDate?: Timestamp;
  userId: string;
  source?: MaintenanceLogData['source'];
  schemaVersion?: MaintenanceLogData['schemaVersion'];
};

export type ClearableMaintenanceField =
  | 'odometerKm'
  | 'nextDueOdometerKm'
  | 'nextDueDate'
  | 'provider'
  | 'location'
  | 'providerUrl'
  | 'notes'
  | 'receiptUrl'
  | 'receiptThumbUrl'
  | 'currency'
  | 'homeCurrency'
  | 'originalCost'
  | 'exchangeRate'
  | 'purpose';

/** Partial maintenance log updates; passing `null` clears an optional field in Firestore. */
export type MaintenanceLogUpdate = Partial<
  Omit<MaintenanceLogData, ClearableMaintenanceField>
> & {
  [K in ClearableMaintenanceField]?: MaintenanceLogData[K] | null;
};

function stripUndefined<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(obj).filter(([, value]) => value !== undefined),
  );
}

/**
 * Fetches maintenance logs for `userId` ordered newest-first, optionally scoped
 * to a single `vehicleId`.
 */
export async function fetchMaintenanceLogs(
  userId: string,
  vehicleId?: string,
): Promise<MaintenanceLog[]> {
  const constraints: QueryConstraint[] = [where('userId', '==', userId)];
  const trimmedVehicleId = vehicleId?.trim();
  if (trimmedVehicleId) {
    constraints.push(where('vehicleId', '==', trimmedVehicleId));
  }
  constraints.push(orderBy('timestamp', 'desc'));

  const snap = await getDocs(query(collection(db, 'maintenanceLogs'), ...constraints));
  return snap.docs.map((d) => withId(maintenanceLogSchema, 'maintenanceLog', d) as MaintenanceLog);
}

/**
 * Adds a new maintenance log, stripping `undefined` values and stamping
 * `source: 'app'` and `schemaVersion`. Offline it resolves at once with
 * `{ id, savedOffline: true }` since Firestore has already queued the write
 * locally and will sync it on reconnect. Rejects only when an online write fails.
 */
export async function addMaintenanceLog(
  record: NewMaintenanceLog,
): Promise<{ id: string; savedOffline: boolean }> {
  const payload = stripUndefined({
    ...record,
    source: 'app' as const,
    schemaVersion: CURRENT_SCHEMA_VERSION,
  });
  const docRef = doc(collection(db, 'maintenanceLogs'));
  const pendingWrite = setDoc(docRef, payload);
  if (!navigator.onLine) {
    pendingWrite.catch((err) => console.error('Queued maintenance log failed to sync:', err));
    return { id: docRef.id, savedOffline: true };
  }
  await pendingWrite;
  return { id: docRef.id, savedOffline: false };
}

/**
 * Updates a maintenance log. `undefined` values are stripped and explicit `null`
 * values on optional fields are converted to `deleteField()` so Firestore rules
 * allow clearing optional fields like `odometerKm`, `nextDueOdometerKm`,
 * `nextDueDate`, `provider`, or `notes`. Offline it resolves at once with
 * `{ savedOffline: true }` once queued locally.
 */
export async function updateMaintenanceLog(
  id: string,
  updates: MaintenanceLogUpdate,
): Promise<{ savedOffline: boolean }> {
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(updates)) {
    if (value === undefined) continue;
    payload[key] = value === null ? deleteField() : value;
  }
  const pendingWrite = updateDoc(doc(db, 'maintenanceLogs', id), payload);
  if (!navigator.onLine) {
    pendingWrite.catch((err) => console.error('Queued maintenance update failed to sync:', err));
    return { savedOffline: true };
  }
  await pendingWrite;
  return { savedOffline: false };
}

/**
 * Deletes a maintenance log document first, then performs best-effort cleanup
 * of its stored receipt image if `receiptUrl` is provided.
 */
export async function deleteMaintenanceLog(id: string, receiptUrl?: string): Promise<void> {
  await deleteDoc(doc(db, 'maintenanceLogs', id));
  if (receiptUrl) {
    try {
      await deleteReceipt(receiptUrl);
    } catch (error) {
      console.error('Failed to delete maintenance receipt:', error);
    }
  }
}
