import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import {
  computeTaxYearExpenseSummary,
  type DistanceUnit,
  type ExpenseFuelInput,
  type ExpenseMaintenanceInput,
  type TaxYearExpenseOptions,
  type TaxYearExpenseSummary,
} from '../../packages/core/src/index.js';
import { readProfilePrefs, type ProfileDocLike } from './insightsData.js';
import { extractOptionalTimestampMs, normalizeTripPurpose } from './maintenanceData.js';

function readVehicleNames(
  docs: ReadonlyArray<{ id: string; data(): Record<string, unknown> }>,
): Map<string, string> {
  const names = new Map<string, string>();
  for (const doc of docs) {
    const name = doc.data()?.name;
    if (typeof name === 'string' && name.trim()) {
      names.set(doc.id, name.trim());
    }
  }
  return names;
}

/** Converts a Firestore `fuelLogs` document into an `ExpenseFuelInput`, or `null` if missing required fields. */
export function toExpenseFuelInput(
  id: string,
  data: Record<string, unknown>,
): ExpenseFuelInput | null {
  const timestampMs = extractOptionalTimestampMs(data.timestamp);
  const cost = data.cost;
  if (timestampMs === undefined || typeof cost !== 'number') return null;

  const vehicleId = typeof data.vehicleId === 'string' ? data.vehicleId.trim() : '';
  const purpose = normalizeTripPurpose(data.purpose);

  return {
    id,
    timestampMs,
    cost,
    ...(vehicleId ? { vehicleId } : {}),
    ...(typeof data.originalCost === 'number' ? { originalCost: data.originalCost } : {}),
    ...(typeof data.currency === 'string' ? { currency: data.currency } : {}),
    ...(typeof data.homeCurrency === 'string' ? { homeCurrency: data.homeCurrency } : {}),
    ...(purpose !== undefined ? { purpose } : {}),
    ...(typeof data.brand === 'string' ? { brand: data.brand } : {}),
    ...(typeof data.distanceKm === 'number' ? { distanceKm: data.distanceKm } : {}),
    ...(typeof data.fuelAmountLiters === 'number' ? { fuelAmountLiters: data.fuelAmountLiters } : {}),
    ...(typeof data.odometerKm === 'number' ? { odometerKm: data.odometerKm } : {}),
  };
}

/** Converts a Firestore `maintenanceLogs` document into an `ExpenseMaintenanceInput`, or `null` if missing required fields. */
export function toExpenseMaintenanceInput(
  id: string,
  data: Record<string, unknown>,
): ExpenseMaintenanceInput | null {
  const timestampMs = extractOptionalTimestampMs(data.timestamp);
  const cost = data.cost;
  if (timestampMs === undefined || typeof cost !== 'number') return null;

  const vehicleId = typeof data.vehicleId === 'string' ? data.vehicleId.trim() : '';
  const purpose = normalizeTripPurpose(data.purpose);

  return {
    id,
    timestampMs,
    cost,
    ...(vehicleId ? { vehicleId } : {}),
    ...(typeof data.originalCost === 'number' ? { originalCost: data.originalCost } : {}),
    ...(typeof data.currency === 'string' ? { currency: data.currency } : {}),
    ...(typeof data.homeCurrency === 'string' ? { homeCurrency: data.homeCurrency } : {}),
    ...(purpose !== undefined ? { purpose } : {}),
    ...(typeof data.title === 'string' ? { title: data.title } : {}),
    ...(typeof data.category === 'string' ? { category: data.category } : {}),
    ...(typeof data.odometerKm === 'number' ? { odometerKm: data.odometerKm } : {}),
  };
}

/**
 * Queries `fuelLogs`, `maintenanceLogs`, `vehicles`, and `userProfiles` in parallel
 * over UTC calendar year `[Jan 1 year, Jan 1 year+1)` and computes `TaxYearExpenseSummary`.
 */
export async function fetchTaxYearExpenseSummary(
  db: Firestore,
  userId: string,
  options: {
    year: number;
    vehicleId?: string;
    purpose?: TaxYearExpenseOptions['purpose'];
  },
): Promise<{ summary: TaxYearExpenseSummary; distanceUnit: DistanceUnit }> {
  const { year, vehicleId, purpose } = options;
  const startTs = Timestamp.fromDate(new Date(Date.UTC(year, 0, 1, 0, 0, 0, 0)));
  const endTs = Timestamp.fromDate(new Date(Date.UTC(year + 1, 0, 1, 0, 0, 0, 0)));

  let fuelQ = db.collection('fuelLogs')
    .where('userId', '==', userId)
    .where('timestamp', '>=', startTs)
    .where('timestamp', '<', endTs) as FirebaseFirestore.Query;
  let maintQ = db.collection('maintenanceLogs')
    .where('userId', '==', userId)
    .where('timestamp', '>=', startTs)
    .where('timestamp', '<', endTs) as FirebaseFirestore.Query;

  if (vehicleId) {
    fuelQ = fuelQ.where('vehicleId', '==', vehicleId);
    maintQ = maintQ.where('vehicleId', '==', vehicleId);
  }

  const profilesCol = db.collection('userProfiles');
  const profilePromise: Promise<ProfileDocLike> = typeof profilesCol?.doc === 'function'
    ? profilesCol.doc(userId).get()
    : Promise.resolve({ exists: false, data: () => undefined });

  const [fuelSnap, maintSnap, vehiclesSnap, profileDoc] = await Promise.all([
    fuelQ.get(),
    maintQ.get(),
    db.collection('vehicles').where('userId', '==', userId).get(),
    profilePromise,
  ]);

  const fuelInputs: ExpenseFuelInput[] = [];
  for (const doc of fuelSnap.docs) {
    const input = toExpenseFuelInput(doc.id, doc.data());
    if (input) fuelInputs.push(input);
  }

  const maintInputs: ExpenseMaintenanceInput[] = [];
  for (const doc of maintSnap.docs) {
    const input = toExpenseMaintenanceInput(doc.id, doc.data());
    if (input) maintInputs.push(input);
  }

  const { homeCurrency, distanceUnit } = readProfilePrefs(profileDoc);
  const vehicleNames = readVehicleNames(vehiclesSnap.docs);

  const summary = computeTaxYearExpenseSummary(fuelInputs, maintInputs, {
    year,
    vehicleId,
    purpose,
    homeCurrency,
    vehicleNames,
  });

  return { summary, distanceUnit };
}
