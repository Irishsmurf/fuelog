// Fuel-log reads and writes for list views, exports, the log form and the
// dashboard. Pure Firestore access (no React) so it can be unit-tested and
// shared by hooks (see logHooks.ts).
import {
  collection, query, where, orderBy, getDocs, limit, startAfter, Timestamp, getCountFromServer,
  addDoc, updateDoc, deleteDoc, doc,
  type QueryConstraint, type QueryDocumentSnapshot, type DocumentData,
} from 'firebase/firestore';
import { buildCanonicalBrandList, normalizeBrandName } from '@fuelog/core';
import { db } from '../firebase/config';
import { fuelLogSchema, withId } from '../firebase/converters';
import type { FuelLogData, Log } from '../utils/types';

export interface LogFilters {
  vehicleId?: string;
  /** Station ID filter. Uses Firestore composite index when vehicleId is unset, client-side otherwise. */
  stationId?: string;
  /** Inclusive local date, YYYY-MM-DD. */
  startDate?: string;
  /** Inclusive local date, YYYY-MM-DD. */
  endDate?: string;
  /** Normalized brand match (case- and punctuation-insensitive). Applied client-side (Firestore can't combine it with the other filters without many indexes). */
  brand?: string;
}

export type LogCursor = QueryDocumentSnapshot<DocumentData>;

export interface LogsPage {
  logs: Log[];
  /** Cursor for the next page, or null when there is nothing more to load. */
  nextCursor: LogCursor | null;
  /** Distinct brands seen in the documents scanned for this page. */
  brands: string[];
  /** Occurrence count per trimmed real brand seen in the documents scanned for this page. */
  brandCounts?: Record<string, number>;
}

export const DEFAULT_PAGE_SIZE = 25;
/** Upper bound on documents scanned to fill one brand-filtered page. */
const MAX_SCAN_PER_PAGE = 500;
/** Upper bound on documents read for an export. */
export const MAX_EXPORT_LOGS = 5000;

const localDayStart = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d, 0, 0, 0, 0);
};
const localDayEnd = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d, 23, 59, 59, 999);
};

/** Firestore constraints for a user's logs (newest first) under `filters`, excluding client-side brand (and stationId when combined with vehicleId). */
export function logQueryConstraints(userId: string, filters: LogFilters): QueryConstraint[] {
  const c: QueryConstraint[] = [where('userId', '==', userId), orderBy('timestamp', 'desc')];
  if (filters.vehicleId) c.push(where('vehicleId', '==', filters.vehicleId));
  if (filters.stationId && !filters.vehicleId) c.push(where('stationId', '==', filters.stationId));
  if (filters.startDate) c.push(where('timestamp', '>=', Timestamp.fromDate(localDayStart(filters.startDate))));
  if (filters.endDate) c.push(where('timestamp', '<=', Timestamp.fromDate(localDayEnd(filters.endDate))));
  return c;
}

const isRealBrand = (b?: unknown): b is string =>
  typeof b === 'string' && b.trim() !== '' && b.trim().toLowerCase() !== 'unknown';

/**
 * Fetches one page of logs. With client-side filters (brand, or stationId
 * combined with vehicleId) it keeps reading raw pages until it has `pageSize`
 * matches or runs out, so a filter that matches nothing on the first raw page
 * no longer looks like "no more logs".
 */
export async function fetchLogsPage(
  userId: string,
  filters: LogFilters,
  cursor: LogCursor | null,
  pageSize: number = DEFAULT_PAGE_SIZE,
): Promise<LogsPage> {
  const base = logQueryConstraints(userId, filters);
  const rawFilterBrand = filters.brand?.trim() ?? '';
  const normalizedFilterBrand = rawFilterBrand ? normalizeBrandName(rawFilterBrand) : '';
  const hasBrandFilter = rawFilterBrand !== '';
  const needsClientScan = hasBrandFilter || (!!filters.stationId && !!filters.vehicleId);
  const logs: Log[] = [];
  const brandCounts: Record<string, number> = {};
  let next: LogCursor | null = cursor;
  let scanned = 0;

  for (;;) {
    const constraints = [...base, ...(next ? [startAfter(next)] : []), limit(pageSize)];
    const snap = await getDocs(query(collection(db, 'fuelLogs'), ...constraints));
    const docs = snap.docs;

    for (let i = 0; i < docs.length; i++) {
      const log = withId(fuelLogSchema, 'fuelLog', docs[i]) as Log;
      if (isRealBrand(log.brand)) {
        const trimmed = log.brand.trim();
        const prevCount = Object.prototype.hasOwnProperty.call(brandCounts, trimmed) ? brandCounts[trimmed] : 0;
        brandCounts[trimmed] = prevCount + 1;
      }
      const brandMatches = !hasBrandFilter || (
        normalizedFilterBrand && normalizedFilterBrand !== 'unknown'
          ? normalizeBrandName(log.brand ?? '') === normalizedFilterBrand
          : log.brand === filters.brand
      );
      if (
        brandMatches
        && (!filters.stationId || log.stationId === filters.stationId)
      ) {
        logs.push(log);
        if (logs.length >= pageSize) {
          // Page is full mid-batch: resume right after this document.
          const more = i < docs.length - 1 || docs.length === pageSize;
          return { logs, nextCursor: more ? docs[i] : null, brands: Object.keys(brandCounts), brandCounts };
        }
      }
    }

    scanned += docs.length;
    const exhausted = docs.length < pageSize;
    next = docs.length ? docs[docs.length - 1] : next;
    if (exhausted) return { logs, nextCursor: null, brands: Object.keys(brandCounts), brandCounts };
    if (!needsClientScan || scanned >= MAX_SCAN_PER_PAGE) {
      return { logs, nextCursor: next, brands: Object.keys(brandCounts), brandCounts };
    }
  }
}

/**
 * Every log matching `filters` (up to MAX_EXPORT_LOGS), for exports — not
 * just the pages currently loaded on screen.
 */
export async function fetchAllLogs(userId: string, filters: LogFilters): Promise<{ logs: Log[]; truncated: boolean }> {
  const all: Log[] = [];
  let cursor: LogCursor | null = null;
  for (;;) {
    const page = await fetchLogsPage(userId, filters, cursor, 200);
    all.push(...page.logs);
    if (all.length >= MAX_EXPORT_LOGS) return { logs: all.slice(0, MAX_EXPORT_LOGS), truncated: true };
    if (!page.nextCursor) return { logs: all, truncated: false };
    cursor = page.nextCursor;
  }
}

/**
 * Distinct brands from the user's most recent logs, for autocomplete.
 * Bounded: the previous implementation downloaded every log the user had.
 */
export async function fetchRecentBrands(userId: string, recent = 200): Promise<string[]> {
  const snap = await getDocs(query(
    collection(db, 'fuelLogs'), where('userId', '==', userId), orderBy('timestamp', 'desc'), limit(recent),
  ));
  const brandOccurrences: Array<{ brand: string }> = [];
  snap.docs.forEach(d => {
    const brand = (d.data() as { brand?: unknown }).brand;
    if (isRealBrand(brand)) brandOccurrences.push({ brand: brand.trim() });
  });
  return buildCanonicalBrandList(brandOccurrences)
    .map(c => c.label)
    .sort((a, b) => a.localeCompare(b));
}

/**
 * Most recent real filling station brand from the user's logs, for 1-tap quick fill.
 */
export async function fetchLastBrand(userId: string): Promise<string | null> {
  const snap = await getDocs(query(
    collection(db, 'fuelLogs'), where('userId', '==', userId), orderBy('timestamp', 'desc'), limit(25),
  ));
  for (const d of snap.docs) {
    const brand = (d.data() as { brand?: unknown }).brand;
    if (isRealBrand(brand)) return brand.trim();
  }
  return null;
}

/** How many logs reference a vehicle (server count; needs a connection). */
export async function countVehicleLogs(userId: string, vehicleId: string): Promise<number> {
  const snap = await getCountFromServer(query(
    collection(db, 'fuelLogs'), where('userId', '==', userId), where('vehicleId', '==', vehicleId),
  ));
  return snap.data().count;
}

/**
 * Logs since `since` (inclusive), optionally for one vehicle. Unordered; the
 * dashboard sorts and buckets them itself.
 */
export async function fetchLogsSince(userId: string, since: Date, vehicleId?: string): Promise<Log[]> {
  const c: QueryConstraint[] = [
    where('userId', '==', userId),
    where('timestamp', '>=', Timestamp.fromDate(since)),
  ];
  if (vehicleId) c.push(where('vehicleId', '==', vehicleId));
  const snap = await getDocs(query(collection(db, 'fuelLogs'), ...c));
  return snap.docs.map(d => withId(fuelLogSchema, 'fuelLog', d) as Log);
}

/** A new log as the client writes it (user-entered fields only). */
export type NewFuelLog = Omit<FuelLogData, 'timestamp'> & { timestamp: Timestamp; userId: string };

/**
 * Adds a fuel log. `addDoc` only resolves once the *server* acknowledges the
 * write, so offline we don't wait: Firestore has already queued it locally
 * and will sync it on reconnect. Rejects only when an online write fails.
 */
export async function addLog(log: NewFuelLog): Promise<{ savedOffline: boolean }> {
  const pendingWrite = addDoc(collection(db, 'fuelLogs'), log);
  if (!navigator.onLine) {
    pendingWrite.catch(err => console.error('Queued fuel log failed to sync:', err));
    return { savedOffline: true };
  }
  await pendingWrite;
  return { savedOffline: false };
}

/** Updates fields of a log. Never pass `undefined` values: updateDoc rejects them. */
export async function updateLog(logId: string, updates: Partial<FuelLogData>): Promise<void> {
  await updateDoc(doc(db, 'fuelLogs', logId), updates);
}

export async function deleteLog(logId: string): Promise<void> {
  await deleteDoc(doc(db, 'fuelLogs', logId));
}
