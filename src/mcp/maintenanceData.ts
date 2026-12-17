import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import {
  FIRESTORE_MAX_MS,
  FIRESTORE_MIN_MS,
  parseIsoDateMs,
} from '../../api/_schemas.js';
import {
  MAINTENANCE_CATEGORIES,
  TRIP_PURPOSES,
  isValidHttpUrl,
  type ExpensePurpose,
  type MaintenanceCategory,
  type MaintenanceRecordInput,
  type TripPurpose,
} from '../../packages/core/src/index.js';
import { extractTimestampMs, readProfilePrefs } from './insightsData.js';
import type { ServerLog } from './types.js';

export { FIRESTORE_MAX_MS, FIRESTORE_MIN_MS };

const VALID_MAINTENANCE_CATEGORIES = new Set<string>(MAINTENANCE_CATEGORIES);
const VALID_TRIP_PURPOSES = new Set<string>(TRIP_PURPOSES);

export const FILTER_SCAN_PAGE = 200;
export const MAX_FILTER_SCAN = 5000;

const isFiniteNonNegative = (n: unknown): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n >= 0;

interface QueryDocLike {
  id: string;
  data(): Record<string, unknown>;
}

interface QueryLike {
  where(field: string, opStr: string, value: unknown): QueryLike;
  orderBy?: (field: string, directionStr?: 'asc' | 'desc') => QueryLike;
  startAfter?: (cursor: unknown) => QueryLike;
  limit?: (limit: number) => QueryLike;
  get(): Promise<{ docs: ReadonlyArray<QueryDocLike> }>;
}

export type MaintenanceRawDoc = { id: string } & Record<string, unknown>;

export type PreloadedDocLike =
  | { data(): Record<string, unknown> }
  | Record<string, unknown>;

/** Validates a Firestore document ID (non-empty, untrimmed-free, and free of path traversal or reserved segments). */
export function isValidDocId(id: string): boolean {
  if (typeof id !== 'string') return false;
  return (
    id !== '' &&
    id === id.trim() &&
    !id.includes('/') &&
    id !== '.' &&
    id !== '..' &&
    !/^__.*__$/.test(id)
  );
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

/** Normalizes a candidate trip purpose to a valid `TripPurpose`, or `undefined`. */
export function normalizeTripPurpose(raw: unknown): TripPurpose | undefined {
  return typeof raw === 'string' && VALID_TRIP_PURPOSES.has(raw)
    ? (raw as TripPurpose)
    : undefined;
}

/** Checks whether a document's `purpose` field matches an `ExpensePurpose` filter (`personal | business | commute | untagged`). */
export function matchesExpensePurpose(raw: unknown, filter: ExpensePurpose): boolean {
  return (normalizeTripPurpose(raw) ?? 'untagged') === filter;
}

/** Extracts an epoch ms timestamp from a Firestore `Timestamp`, `Date`, ISO string, or finite number. */
export function extractOptionalTimestampMs(raw: unknown): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (raw instanceof Date) {
    const ms = raw.getTime();
    return Number.isFinite(ms) ? ms : undefined;
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : undefined;
  }
  if (typeof raw === 'string') {
    if (!raw.trim()) return undefined;
    const ms = parseIsoDateMs(raw);
    return ms ?? undefined;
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

/** Formats a Firestore `Timestamp`, `Date`, ISO string, or epoch ms into an ISO 8601 string. */
export function formatIsoTimestamp(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'string') {
    return !Number.isNaN(Date.parse(raw)) ? raw : undefined;
  }
  const ms = extractOptionalTimestampMs(raw);
  return ms !== undefined ? new Date(ms).toISOString() : undefined;
}

/**
 * Executes a Firestore query with an in-memory predicate, paging via `startAfter`
 * when supported by the query object or falling back to an unbounded fetch on
 * minimal test stubs so `limitCount` applies to matched items rather than scanned items.
 */
export async function queryWithMemoryFilter(
  q: QueryLike,
  limitCount: number | undefined,
  predicate: (data: Record<string, unknown>) => boolean,
): Promise<QueryDocLike[]> {
  const target = limitCount ?? Infinity;
  const matched: QueryDocLike[] = [];

  if (typeof q.startAfter === 'function' && typeof q.limit === 'function') {
    let cursor: unknown;
    let scanned = 0;
    while (matched.length < target && scanned < MAX_FILTER_SCAN) {
      const paged = cursor ? q.startAfter(cursor) : q;
      const snapshot = await paged.limit!(FILTER_SCAN_PAGE).get();
      for (const doc of snapshot.docs) {
        if (predicate(doc.data() ?? {})) {
          matched.push(doc);
          if (matched.length >= target) break;
        }
      }
      scanned += snapshot.docs.length;
      if (snapshot.docs.length < FILTER_SCAN_PAGE) break;
      cursor = snapshot.docs[snapshot.docs.length - 1];
    }
    return matched;
  }

  const snapshot = await q.get();
  for (const doc of snapshot.docs) {
    if (predicate(doc.data() ?? {})) {
      matched.push(doc);
      if (matched.length >= target) break;
    }
  }
  return matched;
}

/** Parses an optional ISO date string into a Firestore `Timestamp` or `null` if invalid/out of range. */
export function parseOptionalTimestamp(iso?: string): Timestamp | null | undefined {
  if (iso === undefined) return undefined;
  const ms = parseIsoDateMs(iso);
  if (ms === null) return null;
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
  const rawLocation = typeof data.location === 'string' ? data.location.trim() : '';
  const location =
    rawLocation && rawLocation.length <= 200 ? rawLocation : undefined;
  const rawProviderUrl = typeof data.providerUrl === 'string' ? data.providerUrl.trim() : '';
  const providerUrl =
    rawProviderUrl && rawProviderUrl.length <= 1000 && isValidHttpUrl(rawProviderUrl)
      ? rawProviderUrl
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
    ...(location !== undefined ? { location } : {}),
    ...(providerUrl !== undefined ? { providerUrl } : {}),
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
  if (result.purpose == null) {
    delete result.purpose;
  }
  return result;
}

/**
 * Fetches `maintenanceLogs` for `userId` (optionally filtered by `vehicleId`,
 * in-memory `purpose`, and bounded by `limit`), returning raw documents,
 * JSON-serialized records, and validated `@fuelog/core` reminder inputs.
 */
export async function fetchMaintenanceRecords(
  db: Firestore,
  userId: string,
  options?: { vehicleId?: string; limit?: number; purpose?: ExpensePurpose },
): Promise<{
  rawDocs: MaintenanceRawDoc[];
  serialized: Record<string, unknown>[];
  inputs: MaintenanceRecordInput[];
}> {
  const vehicleId = options?.vehicleId?.trim() || undefined;
  const purposeFilter = options?.purpose;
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
    options.limit >= 1;
  const limitCount = hasValidLimit ? Math.floor(options!.limit!) : undefined;

  let docs: ReadonlyArray<QueryDocLike>;
  if (purposeFilter) {
    docs = await queryWithMemoryFilter(q, limitCount, (data) =>
      matchesExpensePurpose(data.purpose, purposeFilter),
    );
  } else {
    let usedQueryLimit = false;
    if (limitCount !== undefined && typeof q.limit === 'function') {
      q = q.limit(limitCount);
      usedQueryLimit = true;
    }

    const snapshot = await q.get();
    docs =
      !usedQueryLimit && limitCount !== undefined
        ? snapshot.docs.slice(0, limitCount)
        : [...snapshot.docs];
  }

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

const readPreloadedData = (doc: PreloadedDocLike): Record<string, unknown> => {
  if (typeof (doc as { data?: unknown }).data === 'function') {
    return (doc as { data(): Record<string, unknown> }).data() ?? {};
  }
  return doc as Record<string, unknown>;
};

/**
 * Computes the maximum finite non-negative `odometerKm` per `vehicleId` across
 * both `fuelLogs` and `maintenanceLogs` for `userId`.
 *
 * When `options.vehicleId` is provided, queries and scans are scoped to that vehicle.
 * When `options.preloadedMaintenanceDocs` is provided, those docs are scanned directly
 * instead of issuing a second `maintenanceLogs` query.
 */
export async function fetchLatestOdometerByVehicle(
  db: Firestore,
  userId: string,
  options?: {
    vehicleId?: string;
    preloadedMaintenanceDocs?: ReadonlyArray<PreloadedDocLike>;
  },
): Promise<Record<string, number>> {
  const targetVehicleId = options?.vehicleId?.trim() || undefined;

  let fuelQuery = db
    .collection('fuelLogs')
    .where('userId', '==', userId) as unknown as QueryLike;
  if (targetVehicleId) {
    fuelQuery = fuelQuery.where('vehicleId', '==', targetVehicleId);
  }

  let maintDocsPromise: Promise<ReadonlyArray<PreloadedDocLike>>;
  if (options?.preloadedMaintenanceDocs !== undefined) {
    maintDocsPromise = Promise.resolve(options.preloadedMaintenanceDocs);
  } else {
    let maintQuery = db
      .collection('maintenanceLogs')
      .where('userId', '==', userId) as unknown as QueryLike;
    if (targetVehicleId) {
      maintQuery = maintQuery.where('vehicleId', '==', targetVehicleId);
    }
    maintDocsPromise = maintQuery.get().then((snap) => snap.docs);
  }

  const [fuelSnap, maintDocs] = await Promise.all([
    fuelQuery.get(),
    maintDocsPromise,
  ]);

  const maxByVehicle = new Map<string, number>();
  for (const doc of [...fuelSnap.docs, ...maintDocs]) {
    const data = readPreloadedData(doc);
    const vehicleId = typeof data?.vehicleId === 'string' ? data.vehicleId.trim() : '';
    if (targetVehicleId && vehicleId !== targetVehicleId) continue;
    const odometerKm = data?.odometerKm;
    if (!vehicleId || !isFiniteNonNegative(odometerKm)) continue;
    const prev = maxByVehicle.get(vehicleId);
    if (prev === undefined || odometerKm > prev) {
      maxByVehicle.set(vehicleId, odometerKm);
    }
  }

  return Object.fromEntries(maxByVehicle);
}
