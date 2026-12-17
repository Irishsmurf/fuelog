import type { Firestore } from 'firebase-admin/firestore';
import type { DistanceUnit, InsightLog, InsightStation, InsightVehicle } from '../../packages/core/src/index.js';
import type { ServerLog } from './types.js';

export interface ProfileDocLike {
  exists: boolean;
  data(): Record<string, unknown> | undefined;
}

/**
 * Extracts `homeCurrency` (defaulting to `'EUR'`) and optional positive
 * `monthlyBudget` from a `userProfiles` document snapshot.
 */
export function readProfilePrefs(profileDoc: ProfileDocLike): {
  homeCurrency: string;
  monthlyBudget: number | null;
  distanceUnit: DistanceUnit;
} {
  const data = profileDoc.exists ? profileDoc.data() : undefined;
  const rawCurrency = data?.homeCurrency;
  const homeCurrency = (typeof rawCurrency === 'string' ? rawCurrency.trim() : '') || 'EUR';
  const rawBudget = data?.monthlyBudget;
  const monthlyBudget = typeof rawBudget === 'number' && Number.isFinite(rawBudget) && rawBudget > 0
    ? rawBudget
    : null;
  const distanceUnit: DistanceUnit = data?.distanceUnit === 'mi' ? 'mi' : 'km';
  return { homeCurrency, monthlyBudget, distanceUnit };
}

/** Normalizes Firestore Timestamp, Date-like, or numeric timestamps to epoch ms. */
export function extractTimestampMs(ts: ServerLog['timestamp'] | number | undefined): number {
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
  if (ts && typeof ts === 'object') {
    if (typeof ts.toMillis === 'function') {
      const ms = ts.toMillis();
      return Number.isFinite(ms) ? ms : 0;
    }
    if (typeof ts.toDate === 'function') {
      const ms = ts.toDate().getTime();
      return Number.isFinite(ms) ? ms : 0;
    }
  }
  return 0;
}

/** Maps raw `ServerLog` documents into `@fuelog/core` `InsightLog` inputs. */
export function toInsightLogs(logs: ReadonlyArray<ServerLog>): InsightLog[] {
  return logs.map((l) => ({
    id: l.id,
    at: extractTimestampMs(l.timestamp),
    cost: l.cost ?? 0,
    fuelAmountLiters: l.fuelAmountLiters ?? 0,
    distanceKm: l.distanceKm ?? 0,
    vehicleId: l.vehicleId,
    brand: l.brand,
    stationId: l.stationId,
    homeCurrency: l.homeCurrency,
    fillType: l.fillType,
    missedPrevious: l.missedPrevious,
  }));
}

/** Maps Firestore vehicle document snapshots into `@fuelog/core` `InsightVehicle` entries. */
export function toInsightVehicles(
  docs: ReadonlyArray<{ id: string; data(): Record<string, unknown> }>,
): InsightVehicle[] {
  return docs.map((d) => {
    const data = d.data();
    return {
      id: d.id,
      name: typeof data?.name === 'string' ? data.name : d.id,
      ...(typeof data?.isArchived === 'boolean' ? { isArchived: data.isArchived } : {}),
    };
  });
}

/**
 * Fetches distinct referenced station documents in batches via `db.getAll`
 * (with `Promise.all(ref.get())` fallback), skipping invalid IDs containing `/`.
 */
export async function fetchStationsForLogs(
  db: Firestore,
  logs: ReadonlyArray<Pick<InsightLog, 'stationId'>>,
): Promise<InsightStation[]> {
  const stationIds = [...new Set(
    logs
      .map((l) => (typeof l.stationId === 'string' ? l.stationId.trim() : ''))
      .filter((sid) => sid !== '' && !sid.includes('/') && sid !== '.' && sid !== '..'),
  )];
  if (stationIds.length === 0) return [];

  const stationsCol = db.collection('stations');
  if (typeof stationsCol?.doc !== 'function') return [];

  const stations: InsightStation[] = [];
  for (let i = 0; i < stationIds.length; i += 100) {
    const chunkIds = stationIds.slice(i, i + 100);
    const refs = chunkIds.map((sid) => stationsCol.doc(sid));
    const snapDocs = typeof db.getAll === 'function'
      ? await db.getAll(...refs)
      : await Promise.all(refs.map((ref) => ref.get()));
    snapDocs.forEach((doc, idx) => {
      if (!doc?.exists) return;
      const data = doc.data();
      const name = typeof data?.name === 'string' ? data.name.trim() : '';
      const brand = typeof data?.brand === 'string' ? data.brand.trim() : '';
      if (!name && !brand) return;
      stations.push({
        id: doc.id || chunkIds[idx],
        name,
        ...(brand ? { brand } : {}),
      });
    });
  }
  return stations;
}
