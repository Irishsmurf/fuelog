// src/firebase/aggregationService.ts
import {
  collection,
  query,
  where,
  orderBy,
  limitToLast,
  getDocs,
  getAggregateFromServer,
  sum,
  count,
  type QueryConstraint,
} from 'firebase/firestore';
import { db } from './config';

export interface LifetimeStats {
  totalCost: number;
  totalLitres: number;
  totalDistanceKm: number;
  logCount: number;
  earliestTimestampMs?: number;
}

function readTimestampMs(raw: unknown): number | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const ts = raw as { toMillis?: () => unknown; toDate?: () => unknown };
  if (typeof ts.toMillis === 'function') {
    const ms = ts.toMillis();
    if (typeof ms === 'number' && Number.isFinite(ms)) return ms;
  }
  if (typeof ts.toDate === 'function') {
    const d = ts.toDate();
    if (d instanceof Date && Number.isFinite(d.getTime())) return d.getTime();
  }
  return undefined;
}

async function fetchEarliestFuelTimestampMs(
  constraints: QueryConstraint[],
): Promise<number | undefined> {
  try {
    const oldestQuery = query(
      collection(db, 'fuelLogs'),
      ...constraints,
      orderBy('timestamp', 'desc'),
      limitToLast(1),
    );
    const snap = await getDocs(oldestQuery);
    const firstDoc = snap?.docs?.[0];
    if (!firstDoc) return undefined;
    return readTimestampMs(firstDoc.data()?.timestamp);
  } catch {
    return undefined;
  }
}

/**
 * Fetches lifetime aggregate stats for a user using Firestore server-side aggregation.
 * Optionally filtered by vehicleId. Avoids downloading all documents.
 */
export async function getLifetimeStats(userId: string, vehicleId?: string): Promise<LifetimeStats> {
  const constraints: QueryConstraint[] = [
    where('userId', '==', userId),
    ...(vehicleId ? [where('vehicleId', '==', vehicleId)] : []),
  ];
  const q = query(collection(db, 'fuelLogs'), ...constraints);

  const [result, earliestTimestampMs] = await Promise.all([
    getAggregateFromServer(q, {
      totalCost: sum('cost'),
      totalLitres: sum('fuelAmountLiters'),
      totalDistanceKm: sum('distanceKm'),
      logCount: count(),
    }),
    fetchEarliestFuelTimestampMs(constraints),
  ]);

  const data = result.data();
  return {
    totalCost: data.totalCost ?? 0,
    totalLitres: data.totalLitres ?? 0,
    totalDistanceKm: data.totalDistanceKm ?? 0,
    logCount: data.logCount ?? 0,
    ...(earliestTimestampMs !== undefined ? { earliestTimestampMs } : {}),
  };
}
