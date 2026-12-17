import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import {
  MAINTENANCE_CATEGORIES,
  type MaintenanceCategory,
  type MaintenanceRecordInput,
} from '../../packages/core/src/index.js';
import { extractTimestampMs, readProfilePrefs } from './insightsData.js';
import type { ServerLog } from './types.js';

const VALID_MAINTENANCE_CATEGORIES = new Set<string>(MAINTENANCE_CATEGORIES);

const isFiniteNonNegative = (n: unknown): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n >= 0;

interface QueryDocLike {
  id: string;
  data(): Record<string, unknown>;
}

interface QueryLike {
  where(field: string, opStr: string, value: unknown): QueryLike;
  orderBy?: (field: string, directionStr?: 'asc' | 'desc') => QueryLike;
  limit?: (limit: number) => QueryLike;
  get(): Promise<{ docs: ReadonlyArray<QueryDocLike> }>;
}

export type MaintenanceRawDoc = { id: string } & Record<string, unknown>;

/** Validates a Firestore document ID (non-empty and free of path traversal segments). */
export function isValidDocId(id: string): boolean {
  if (typeof id !== 'string') return false;
  const trimmed = id.trim();
  return trimmed !== '' && !id.includes('/') && trimmed !== '.' && trimmed !== '..';
}

/** Removes keys whose value is `undefined` (Firestore rejects `undefined` values). */
export function definedOnly<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(obj).filter(([, v]) => v !== undefined),
  ) as Partial<T>;
}

/** Checks that `vehicleId` is a safe doc ID and refers to a vehicle owned by `userId`. */
export async function verifyVehicleOwned(
  db: Firestore,
  userId: string,
  vehicleId: string,
): Promise<boolean> {
  if (!isValidDocId(vehicleId)) return false;
  const vehiclesCol = db.collection('vehicles');
  if (typeof vehiclesCol?.doc !== 'function') return false;
  const doc = await vehiclesCol.doc(vehicleId).get();
  return doc.exists && doc.data()?.userId === userId;
}

/** Reads `homeCurrency` from `userProfiles/{userId}`, defaulting to `'EUR'`. */
export async function fetchUserHomeCurrency(
  db: Firestore,
  userId: string,
): Promise<string> {
  const profilesCol = db.collection('userProfiles');
  if (typeof profilesCol?.doc !== 'function') return 'EUR';
  const profileDoc = await profilesCol.doc(userId).get();
  return readProfilePrefs(profileDoc).homeCurrency;
}

function extractOptionalTimestampMs(raw: unknown): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (raw instanceof Date) {
    const ms = raw.getTime();
    return Number.isFinite(ms) ? ms : undefined;
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : undefined;
  }
  if (typeof raw === 'object') {
    const candidate = raw as { toMillis?: unknown; toDate?: unknown };
    if (typeof candidate.toMillis === 'function' || typeof candidate.toDate === 'function') {
      const ms = extractTimestampMs(raw as ServerLog['timestamp']);
      return Number.isFinite(ms) ? ms : undefined;
    }
  }
  return undefined;
}

function formatIsoTimestamp(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'string') {
    return !Number.isNaN(Date.parse(raw)) ? raw : undefined;
  }
  const ms = extractOptionalTimestampMs(raw);
  return ms !== undefined ? new Date(ms).toISOString() : undefined;
}

/** Parses an optional ISO date string into a Firestore `Timestamp` or `null` if invalid. */
export function parseOptionalTimestamp(iso?: string): Timestamp | null | undefined {
  if (iso === undefined) return undefined;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  return Timestamp.fromDate(new Date(ms));
}

/**
 * Validates and converts a Firestore `maintenanceLogs` document into a
 * `@fuelog/core` `MaintenanceRecordInput`, or returns `null` if invalid.
 */
export function toMaintenanceRecordInput(
  id: string,
  data: Record<string, unknown>,
): MaintenanceRecordInput | null {
  const vehicleId = typeof data.vehicleId === 'string' ? data.vehicleId.trim() : '';
  const title = typeof data.title === 'string' ? data.title.trim() : '';
  const category = typeof data.category === 'string' ? data.category : '';
  const cost = data.cost;
  const timestampMs = extractOptionalTimestampMs(data.timestamp);

  if (
    !vehicleId ||
    !title ||
    !VALID_MAINTENANCE_CATEGORIES.has(category) ||
    !isFiniteNonNegative(cost) ||
    timestampMs === undefined
  ) {
    return null;
  }

  const nextDueDateMs = extractOptionalTimestampMs(data.nextDueDate);
  const provider =
    typeof data.provider === 'string' && data.provider.trim()
      ? data.provider.trim()
      : undefined;
  const notes =
    typeof data.notes === 'string' && data.notes.trim()
      ? data.notes.trim()
      : undefined;

  return {
    id,
    vehicleId,
    timestampMs,
    category: category as MaintenanceCategory,
    title,
    cost,
    ...(isFiniteNonNegative(data.odometerKm) ? { odometerKm: data.odometerKm } : {}),
    ...(isFiniteNonNegative(data.nextDueOdometerKm)
      ? { nextDueOdometerKm: data.nextDueOdometerKm }
      : {}),
    ...(nextDueDateMs !== undefined ? { nextDueDateMs } : {}),
    ...(provider !== undefined ? { provider } : {}),
    ...(notes !== undefined ? { notes } : {}),
  };
}

/** Formats a `maintenanceLogs` document for JSON responses with ISO timestamp strings. */
export function serializeMaintenanceDoc(
  id: string,
  data: Record<string, unknown>,
): Record<string, unknown> {
  const timestamp = formatIsoTimestamp(data.timestamp);
  const nextDueDate = formatIsoTimestamp(data.nextDueDate);
  const result: Record<string, unknown> = {
    id,
    ...data,
  };
  if (timestamp !== undefined) {
    result.timestamp = timestamp;
  } else {
    delete result.timestamp;
  }
  if (nextDueDate !== undefined) {
    result.nextDueDate = nextDueDate;
  } else {
    delete result.nextDueDate;
  }
  return result;
}

/**
 * Fetches `maintenanceLogs` for `userId` (optionally filtered by `vehicleId`
 * and bounded by `limit`), returning raw documents, JSON-serialized records,
 * and validated `@fuelog/core` reminder inputs.
 */
export async function fetchMaintenanceRecords(
  db: Firestore,
  userId: string,
  options?: { vehicleId?: string; limit?: number },
): Promise<{
  rawDocs: MaintenanceRawDoc[];
  serialized: Record<string, unknown>[];
  inputs: MaintenanceRecordInput[];
}> {
  const vehicleId = options?.vehicleId?.trim() || undefined;
  let q = db
    .collection('maintenanceLogs')
    .where('userId', '==', userId) as unknown as QueryLike;

  if (vehicleId) {
    q = q.where('vehicleId', '==', vehicleId);
  }
  if (typeof q.orderBy === 'function') {
    q = q.orderBy('timestamp', 'desc');
  }

  const hasValidLimit =
    typeof options?.limit === 'number' &&
    Number.isFinite(options.limit) &&
    options.limit > 0;
  const limitCount = hasValidLimit ? Math.floor(options!.limit!) : undefined;

  let usedQueryLimit = false;
  if (limitCount !== undefined && typeof q.limit === 'function') {
    q = q.limit(limitCount);
    usedQueryLimit = true;
  }

  const snapshot = await q.get();
  const docs =
    !usedQueryLimit && limitCount !== undefined
      ? snapshot.docs.slice(0, limitCount)
      : [...snapshot.docs];

  const rawDocs: MaintenanceRawDoc[] = [];
  const serialized: Record<string, unknown>[] = [];
  const inputs: MaintenanceRecordInput[] = [];

  for (const doc of docs) {
    const data = doc.data() ?? {};
    rawDocs.push({ id: doc.id, ...data });
    serialized.push(serializeMaintenanceDoc(doc.id, data));
    const input = toMaintenanceRecordInput(doc.id, data);
    if (input) inputs.push(input);
  }

  return { rawDocs, serialized, inputs };
}

/**
 * Computes the maximum finite non-negative `odometerKm` per `vehicleId` across
 * both `fuelLogs` and `maintenanceLogs` for `userId`.
 */
export async function fetchLatestOdometerByVehicle(
  db: Firestore,
  userId: string,
): Promise<Record<string, number>> {
  const [fuelSnap, maintSnap] = await Promise.all([
    db.collection('fuelLogs').where('userId', '==', userId).get(),
    db.collection('maintenanceLogs').where('userId', '==', userId).get(),
  ]);

  const maxByVehicle = new Map<string, number>();
  for (const doc of [...fuelSnap.docs, ...maintSnap.docs]) {
    const data = doc.data();
    const vehicleId = typeof data?.vehicleId === 'string' ? data.vehicleId.trim() : '';
    const odometerKm = data?.odometerKm;
    if (!vehicleId || !isFiniteNonNegative(odometerKm)) continue;
    const prev = maxByVehicle.get(vehicleId);
    if (prev === undefined || odometerKm > prev) {
      maxByVehicle.set(vehicleId, odometerKm);
    }
  }

  return Object.fromEntries(maxByVehicle);
}
