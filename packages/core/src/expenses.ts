import {
  TRIP_PURPOSES,
  type DistanceUnit,
  type MaintenanceCategory,
  type TripPurpose,
} from './schema.js';
import { KM_PER_MILE } from './units.js';

export type ExpenseKind = 'fuel' | 'maintenance';
export type ExpensePurpose = TripPurpose | 'untagged';

export interface ExpenseFuelInput {
  id: string;
  vehicleId?: string;
  timestampMs: number;
  cost: number;
  originalCost?: number;
  currency?: string;
  homeCurrency?: string;
  purpose?: TripPurpose;
  brand?: string;
  distanceKm?: number;
  fuelAmountLiters?: number;
  odometerKm?: number;
}

export interface ExpenseMaintenanceInput {
  id: string;
  vehicleId?: string;
  timestampMs: number;
  cost: number;
  originalCost?: number;
  currency?: string;
  homeCurrency?: string;
  purpose?: TripPurpose;
  title?: string;
  category?: MaintenanceCategory | string;
  odometerKm?: number;
}

export interface ExpenseEntry {
  id: string;
  kind: ExpenseKind;
  /** UTC calendar date in 'YYYY-MM-DD' format. */
  dateIso: string;
  timestampMs: number;
  vehicleId: string;
  vehicleName: string;
  purpose: ExpensePurpose;
  categoryOrBrand: string;
  cost: number;
  homeCurrency: string;
  originalCost?: number;
  currency?: string;
  distanceKm?: number;
  fuelAmountLiters?: number;
  odometerKm?: number;
}

export interface PurposeExpenseSummary {
  purpose: ExpensePurpose;
  entryCount: number;
  fuelCount: number;
  maintenanceCount: number;
  totalCost: number;
  fuelCost: number;
  maintenanceCost: number;
  distanceKm: number;
  liters: number;
}

export interface VehicleExpenseSummary {
  vehicleId: string;
  vehicleName: string;
  entryCount: number;
  fuelCount: number;
  maintenanceCount: number;
  totalCost: number;
  fuelCost: number;
  maintenanceCost: number;
  distanceKm: number;
  liters: number;
}

export interface MonthlyExpenseSummary {
  /** UTC year-month key in 'YYYY-MM' format. */
  month: string;
  entryCount: number;
  totalCost: number;
  fuelCost: number;
  maintenanceCost: number;
  distanceKm: number;
  liters: number;
}

export interface TaxYearExpenseOptions {
  year?: number | null;
  vehicleId?: string;
  purpose?: TripPurpose | 'all' | 'untagged';
  homeCurrency?: string;
  vehicleNames?: Readonly<Record<string, string>> | ReadonlyMap<string, string>;
}

export interface TaxYearExpenseSummary {
  year: number | null;
  homeCurrency: string;
  currencies: string[];
  mixedCurrencies: boolean;
  vehicleId: string | null;
  purposeFilter: ExpensePurpose | null;
  entryCount: number;
  fuelCount: number;
  maintenanceCount: number;
  totalCost: number;
  fuelCost: number;
  maintenanceCost: number;
  totalDistanceKm: number;
  totalLiters: number;
  byPurpose: PurposeExpenseSummary[];
  byVehicle: VehicleExpenseSummary[];
  byMonth: MonthlyExpenseSummary[];
  entries: ExpenseEntry[];
}

export interface ExpenseCsvOptions {
  distanceUnit?: DistanceUnit;
  includeHeader?: boolean;
}

const VALID_TRIP_PURPOSES = new Set<string>(TRIP_PURPOSES);
const PURPOSE_SORT_ORDER: Record<ExpensePurpose, number> = {
  business: 0,
  commute: 1,
  personal: 2,
  untagged: 3,
};

const MAX_VALID_DATE_MS = 8_640_000_000_000_000;
const MIN_TAX_YEAR = 1970;
const MAX_TAX_YEAR = 2100;

const CSV_FORMULA_PREFIX_RE = /^[\s]*[=+\-@\t\r]/;

const EXPENSE_CSV_HEADERS = [
  'Date',
  'Kind',
  'Purpose',
  'Vehicle',
  'BrandOrTitle',
  'Cost',
  'HomeCurrency',
  'OriginalCost',
  'Currency',
  'Distance',
  'DistanceUnit',
  'Litres',
  'OdometerKm',
] as const;

const isFiniteNonNegative = (n: unknown): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n >= 0;

const isValidTimestampMs = (ms: unknown): ms is number =>
  typeof ms === 'number' && Number.isFinite(ms) && Math.abs(ms) <= MAX_VALID_DATE_MS;

const normalizeZero = (n: number): number => (n === 0 ? 0 : n);

const roundTo = (value: number, decimals: number): number => {
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return rounded === 0 ? 0 : rounded;
};

const compareStringsAsc = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

const normalizeCurrency = (code?: string): string | undefined => {
  if (typeof code !== 'string') return undefined;
  const trimmed = code.trim().toUpperCase();
  return trimmed || undefined;
};

const normalizePurpose = (purpose?: unknown): ExpensePurpose =>
  typeof purpose === 'string' && VALID_TRIP_PURPOSES.has(purpose)
    ? (purpose as TripPurpose)
    : 'untagged';

const resolvePurposeFilter = (
  purpose?: TaxYearExpenseOptions['purpose'],
): ExpensePurpose | null => {
  if (purpose === undefined || purpose === 'all') return null;
  if (purpose === 'untagged' || VALID_TRIP_PURPOSES.has(purpose)) {
    return purpose;
  }
  return null;
};

const resolveTaxYear = (year?: number | null): number | null => {
  if (typeof year !== 'number' || !Number.isInteger(year)) return null;
  return year >= MIN_TAX_YEAR && year <= MAX_TAX_YEAR ? year : null;
};

const resolveVehicleName = (
  vehicleNames: TaxYearExpenseOptions['vehicleNames'],
  vehicleId: string,
): string => {
  if (!vehicleNames || !vehicleId) return '';
  if (vehicleNames instanceof Map) {
    const raw = vehicleNames.get(vehicleId);
    return typeof raw === 'string' ? raw.trim() : '';
  }
  const record = vehicleNames as Readonly<Record<string, string | undefined>>;
  const raw = Object.prototype.hasOwnProperty.call(record, vehicleId)
    ? record[vehicleId]
    : undefined;
  return typeof raw === 'string' ? raw.trim() : '';
};

interface NormalizedBaseEntry {
  id: string;
  dateIso: string;
  timestampMs: number;
  vehicleId: string;
  vehicleName: string;
  purpose: ExpensePurpose;
  cost: number;
  homeCurrency: string;
  originalCost?: number;
  currency?: string;
  odometerKm?: number;
}

const normalizeBaseEntry = (
  input: {
    id: string;
    vehicleId?: string;
    timestampMs: number;
    cost: number;
    originalCost?: number;
    currency?: string;
    homeCurrency?: string;
    purpose?: TripPurpose;
    odometerKm?: number;
  },
  defaultHomeCurrency: string,
  vehicleNames: TaxYearExpenseOptions['vehicleNames'],
  targetYear: number | null,
  targetVehicleId: string | null,
  targetPurpose: ExpensePurpose | null,
): NormalizedBaseEntry | null => {
  if (!isValidTimestampMs(input.timestampMs) || !isFiniteNonNegative(input.cost)) {
    return null;
  }

  const date = new Date(input.timestampMs);
  if (targetYear !== null && date.getUTCFullYear() !== targetYear) {
    return null;
  }

  const vehicleId = typeof input.vehicleId === 'string' ? input.vehicleId.trim() : '';
  if (targetVehicleId !== null && vehicleId !== targetVehicleId) {
    return null;
  }

  const purpose = normalizePurpose(input.purpose);
  if (targetPurpose !== null && purpose !== targetPurpose) {
    return null;
  }

  const iso = date.toISOString();
  const dateIso = iso.slice(0, iso.indexOf('T'));
  const currency = normalizeCurrency(input.currency);
  const homeCurrency = normalizeCurrency(input.homeCurrency) ?? defaultHomeCurrency;

  return {
    id: typeof input.id === 'string' ? input.id : '',
    dateIso,
    timestampMs: normalizeZero(input.timestampMs),
    vehicleId,
    vehicleName: resolveVehicleName(vehicleNames, vehicleId),
    purpose,
    cost: normalizeZero(input.cost),
    homeCurrency,
    ...(isFiniteNonNegative(input.originalCost)
      ? { originalCost: normalizeZero(input.originalCost) }
      : {}),
    ...(currency !== undefined ? { currency } : {}),
    ...(isFiniteNonNegative(input.odometerKm)
      ? { odometerKm: normalizeZero(input.odometerKm) }
      : {}),
  };
};

interface BucketAccumulator {
  entryCount: number;
  fuelCount: number;
  maintenanceCount: number;
  fuelCost: number;
  maintenanceCost: number;
  distanceKm: number;
  liters: number;
}

const createBucketAccumulator = (): BucketAccumulator => ({
  entryCount: 0,
  fuelCount: 0,
  maintenanceCount: 0,
  fuelCost: 0,
  maintenanceCost: 0,
  distanceKm: 0,
  liters: 0,
});

const accumulateEntry = (bucket: BucketAccumulator, entry: ExpenseEntry): void => {
  bucket.entryCount += 1;
  if (entry.kind === 'fuel') {
    bucket.fuelCount += 1;
    bucket.fuelCost += entry.cost;
  } else {
    bucket.maintenanceCount += 1;
    bucket.maintenanceCost += entry.cost;
  }
  if (entry.distanceKm !== undefined) {
    bucket.distanceKm += entry.distanceKm;
  }
  if (entry.fuelAmountLiters !== undefined) {
    bucket.liters += entry.fuelAmountLiters;
  }
};

const finalizeBucketTotals = (bucket: BucketAccumulator) => ({
  entryCount: bucket.entryCount,
  totalCost: roundTo(bucket.fuelCost + bucket.maintenanceCost, 2),
  fuelCost: roundTo(bucket.fuelCost, 2),
  maintenanceCost: roundTo(bucket.maintenanceCost, 2),
  distanceKm: roundTo(bucket.distanceKm, 2),
  liters: roundTo(bucket.liters, 2),
});

/**
 * Computes a UTC calendar-year (or all-time) tax and expense breakdown across
 * normalized fuel and maintenance entries, grouped by purpose, vehicle, and month.
 * Non-finite/negative costs and invalid timestamps are skipped without throwing.
 */
export function computeTaxYearExpenseSummary(
  fuelLogs: ReadonlyArray<ExpenseFuelInput>,
  maintenanceLogs: ReadonlyArray<ExpenseMaintenanceInput>,
  options?: TaxYearExpenseOptions,
): TaxYearExpenseSummary {
  const year = resolveTaxYear(options?.year);
  const homeCurrency = normalizeCurrency(options?.homeCurrency) ?? 'EUR';
  const vehicleIdFilter = options?.vehicleId?.trim() || null;
  const purposeFilter = resolvePurposeFilter(options?.purpose);
  const vehicleNames = options?.vehicleNames;

  const entries: ExpenseEntry[] = [];

  for (const log of fuelLogs) {
    const base = normalizeBaseEntry(
      log,
      homeCurrency,
      vehicleNames,
      year,
      vehicleIdFilter,
      purposeFilter,
    );
    if (!base) continue;

    entries.push({
      ...base,
      kind: 'fuel',
      categoryOrBrand: typeof log.brand === 'string' ? log.brand.trim() : '',
      ...(isFiniteNonNegative(log.distanceKm)
        ? { distanceKm: normalizeZero(log.distanceKm) }
        : {}),
      ...(isFiniteNonNegative(log.fuelAmountLiters)
        ? { fuelAmountLiters: normalizeZero(log.fuelAmountLiters) }
        : {}),
    });
  }

  for (const log of maintenanceLogs) {
    const base = normalizeBaseEntry(
      log,
      homeCurrency,
      vehicleNames,
      year,
      vehicleIdFilter,
      purposeFilter,
    );
    if (!base) continue;

    const title = typeof log.title === 'string' ? log.title.trim() : '';
    const category = typeof log.category === 'string' ? log.category.trim() : '';

    entries.push({
      ...base,
      kind: 'maintenance',
      categoryOrBrand: title || category,
    });
  }

  entries.sort(
    (a, b) =>
      a.timestampMs - b.timestampMs ||
      compareStringsAsc(a.kind, b.kind) ||
      compareStringsAsc(a.id, b.id),
  );

  const totals = createBucketAccumulator();
  const currencySet = new Set<string>();
  const purposeBuckets = new Map<ExpensePurpose, BucketAccumulator>();
  const vehicleBuckets = new Map<string, { vehicleName: string; acc: BucketAccumulator }>();
  const monthBuckets = new Map<string, BucketAccumulator>();

  for (const entry of entries) {
    accumulateEntry(totals, entry);
    currencySet.add(entry.homeCurrency);

    let purposeAcc = purposeBuckets.get(entry.purpose);
    if (!purposeAcc) {
      purposeAcc = createBucketAccumulator();
      purposeBuckets.set(entry.purpose, purposeAcc);
    }
    accumulateEntry(purposeAcc, entry);

    let vehicleBucket = vehicleBuckets.get(entry.vehicleId);
    if (!vehicleBucket) {
      vehicleBucket = {
        vehicleName: entry.vehicleName,
        acc: createBucketAccumulator(),
      };
      vehicleBuckets.set(entry.vehicleId, vehicleBucket);
    }
    accumulateEntry(vehicleBucket.acc, entry);

    const monthKey = entry.dateIso.slice(0, 7);
    let monthAcc = monthBuckets.get(monthKey);
    if (!monthAcc) {
      monthAcc = createBucketAccumulator();
      monthBuckets.set(monthKey, monthAcc);
    }
    accumulateEntry(monthAcc, entry);
  }

  const byPurpose: PurposeExpenseSummary[] = Array.from(purposeBuckets.entries())
    .sort((a, b) => PURPOSE_SORT_ORDER[a[0]] - PURPOSE_SORT_ORDER[b[0]])
    .map(([purpose, acc]) => ({
      purpose,
      fuelCount: acc.fuelCount,
      maintenanceCount: acc.maintenanceCount,
      ...finalizeBucketTotals(acc),
    }));

  const byVehicle: VehicleExpenseSummary[] = Array.from(vehicleBuckets.entries())
    .map(([vehicleId, { vehicleName, acc }]) => ({
      vehicleId,
      vehicleName,
      fuelCount: acc.fuelCount,
      maintenanceCount: acc.maintenanceCount,
      ...finalizeBucketTotals(acc),
    }))
    .sort(
      (a, b) =>
        b.totalCost - a.totalCost ||
        compareStringsAsc(a.vehicleName || a.vehicleId, b.vehicleName || b.vehicleId) ||
        compareStringsAsc(a.vehicleId, b.vehicleId),
    );

  const byMonth: MonthlyExpenseSummary[] = Array.from(monthBuckets.entries())
    .sort((a, b) => compareStringsAsc(a[0], b[0]))
    .map(([month, acc]) => ({
      month,
      ...finalizeBucketTotals(acc),
    }));

  const finalizedTotals = finalizeBucketTotals(totals);
  const currencies = Array.from(currencySet).sort(compareStringsAsc);
  const mixedCurrencies = currencies.length > 1;

  return {
    year,
    homeCurrency,
    currencies,
    mixedCurrencies,
    vehicleId: vehicleIdFilter,
    purposeFilter,
    entryCount: finalizedTotals.entryCount,
    fuelCount: totals.fuelCount,
    maintenanceCount: totals.maintenanceCount,
    totalCost: finalizedTotals.totalCost,
    fuelCost: finalizedTotals.fuelCost,
    maintenanceCost: finalizedTotals.maintenanceCost,
    totalDistanceKm: finalizedTotals.distanceKm,
    totalLiters: finalizedTotals.liters,
    byPurpose,
    byVehicle,
    byMonth,
    entries,
  };
}

/**
 * Neutralizes spreadsheet formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`,
 * including after leading whitespace) and applies RFC-4180 CSV quoting.
 */
const formatCsvCell = (rawValue: string): string => {
  const safe = CSV_FORMULA_PREFIX_RE.test(rawValue) ? `'${rawValue}` : rawValue;
  if (
    safe.includes(',') ||
    safe.includes('"') ||
    safe.includes('\n') ||
    safe.includes('\r')
  ) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
};

const formatOptionalFixed = (value: number | undefined, digits: number): string =>
  isFiniteNonNegative(value) ? normalizeZero(value).toFixed(digits) : '';

/**
 * Formats unified `ExpenseEntry` items as an RFC-4180 CSV string with formula
 * injection neutralization and optional mile distance conversion.
 */
export function formatExpenseCsv(
  entries: ReadonlyArray<ExpenseEntry>,
  options?: ExpenseCsvOptions,
): string {
  const distanceUnit: DistanceUnit = options?.distanceUnit === 'mi' ? 'mi' : 'km';
  const includeHeader = options?.includeHeader ?? true;
  const rows: string[] = [];

  if (includeHeader) {
    rows.push(EXPENSE_CSV_HEADERS.join(','));
  }

  for (const entry of entries) {
    const hasDistance = isFiniteNonNegative(entry.distanceKm);
    const convertedDistance = hasDistance
      ? distanceUnit === 'mi'
        ? entry.distanceKm! / KM_PER_MILE
        : entry.distanceKm!
      : undefined;

    const cells = [
      formatCsvCell(entry.dateIso),
      formatCsvCell(entry.kind),
      formatCsvCell(entry.purpose),
      formatCsvCell(entry.vehicleName.trim() ? entry.vehicleName : entry.vehicleId),
      formatCsvCell(entry.categoryOrBrand),
      formatOptionalFixed(entry.cost, 2),
      formatCsvCell(entry.homeCurrency),
      formatOptionalFixed(entry.originalCost, 2),
      formatCsvCell(entry.currency ?? ''),
      formatOptionalFixed(convertedDistance, 1),
      hasDistance ? distanceUnit : '',
      formatOptionalFixed(entry.fuelAmountLiters, 2),
      formatOptionalFixed(entry.odometerKm, 1),
    ];

    rows.push(cells.join(','));
  }

  return rows.join('\n');
}
