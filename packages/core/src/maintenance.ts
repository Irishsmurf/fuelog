import { MAINTENANCE_CATEGORIES, type MaintenanceCategory } from './schema.js';
import { KM_PER_MILE } from './units.js';

export const DAY_MS = 86_400_000;
export const DAYS_PER_YEAR = 365.25;
export const DAYS_PER_MONTH = DAYS_PER_YEAR / 12;

const DEFAULT_DUE_SOON_KM = 1000;
const DEFAULT_DUE_SOON_DAYS = 30;
const VALID_MAINTENANCE_CATEGORIES = new Set<string>(MAINTENANCE_CATEGORIES);

export interface MaintenanceRecordInput {
  id: string;
  vehicleId: string;
  timestampMs: number;
  category: MaintenanceCategory;
  title: string;
  cost: number;
  odometerKm?: number;
  nextDueOdometerKm?: number;
  nextDueDateMs?: number;
  provider?: string;
  location?: string;
  providerUrl?: string;
  notes?: string;
}

export type MaintenanceReminderStatus = 'overdue' | 'due_soon' | 'upcoming';

export interface MaintenanceReminder {
  recordId: string;
  vehicleId: string;
  category: MaintenanceCategory;
  title: string;
  status: MaintenanceReminderStatus;
  lastServiceMs: number;
  nextDueOdometerKm: number | null;
  kmRemaining: number | null;
  nextDueDateMs: number | null;
  daysRemaining: number | null;
  triggerReason: 'odometer' | 'date' | 'both';
}

export interface MaintenanceReminderOptions {
  dueSoonKm?: number;
  dueSoonDays?: number;
  /**
   * How `nextDueDateMs` is compared against `nowMs`:
   * - `'timestamp'` (default): exact ms comparison (`nextDueDateMs <= nowMs` is overdue).
   * - `'calendar'`: compares local calendar days so due-today (`daysRemaining === 0`)
   *   stays `'due_soon'` instead of flipping overdue at midnight `00:00:00`.
   */
  dateComparison?: 'timestamp' | 'calendar';
}

export interface TotalCostOfOwnershipOptions {
  nowMs?: number;
  /** Earliest known fuel/maintenance timestamp in ms (e.g. from server-side lifetime stats). */
  earliestTimestampMs?: number | null;
}

export type OwnershipPeriodGranularity = 'year' | 'quarter' | 'month';

export interface OwnershipPeriodBucket {
  key: string;
  year: number;
  quarter?: number;
  month?: number;
  fuelTotal: number;
  maintenanceTotal: number;
  combinedTotal: number;
  fuelSharePct: number;
  maintenanceSharePct: number;
}

export interface TotalCostOfOwnershipSummary {
  fuelTotal: number;
  maintenanceTotal: number;
  combinedTotal: number;
  totalDistanceKm: number;
  costPerKm: number | null;
  costPerMile: number | null;
  earliestTimestampMs: number | null;
  trackingSpanDays: number | null;
  trackingSpanMonths: number | null;
  costPerMonth: number | null;
  costPerQuarter: number | null;
  costPerYear: number | null;
  fuelSharePct: number;
  maintenanceSharePct: number;
  byCategory: Partial<Record<MaintenanceCategory, number>>;
  fuelLogCount: number;
  maintenanceLogCount: number;
}

const STATUS_PRIORITY: Record<MaintenanceReminderStatus, number> = {
  overdue: 0,
  due_soon: 1,
  upcoming: 2,
};

const isFiniteNonNegative = (n: unknown): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n >= 0;

const isFinitePositive = (n: unknown): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n > 0;

const normalizeZero = (n: number): number => (n === 0 ? 0 : n);

const localDayUtcMs = (ms: number): number => {
  const d = new Date(ms);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
};

const compareStringsAsc = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

const lookupLatestOdometer = (
  latestOdometerByVehicle:
    | Readonly<Record<string, number | undefined>>
    | ReadonlyMap<string, number>
    | undefined,
  vehicleId: string,
): number | null => {
  if (!latestOdometerByVehicle) return null;
  const reading =
    latestOdometerByVehicle instanceof Map
      ? latestOdometerByVehicle.get(vehicleId)
      : (latestOdometerByVehicle as Readonly<Record<string, number | undefined>>)[vehicleId];
  return isFiniteNonNegative(reading) ? reading : null;
};

const selectLatestByVehicleCategory = (
  records: ReadonlyArray<MaintenanceRecordInput>,
): Array<{ vehicleId: string; record: MaintenanceRecordInput }> => {
  const latestByGroup = new Map<string, { vehicleId: string; record: MaintenanceRecordInput }>();

  for (const record of records) {
    const vehicleId = typeof record.vehicleId === 'string' ? record.vehicleId.trim() : '';
    if (!vehicleId || !Number.isFinite(record.timestampMs)) continue;
    if (!VALID_MAINTENANCE_CATEGORIES.has(record.category)) continue;

    const key = `${vehicleId}\0${record.category}`;
    const existing = latestByGroup.get(key);
    if (
      !existing ||
      record.timestampMs > existing.record.timestampMs ||
      (record.timestampMs === existing.record.timestampMs &&
        compareStringsAsc(record.id, existing.record.id) > 0)
    ) {
      latestByGroup.set(key, { vehicleId, record });
    }
  }

  return Array.from(latestByGroup.values());
};

const resolveTriggerReason = (
  status: MaintenanceReminderStatus,
  isOdoOverdue: boolean,
  isDateOverdue: boolean,
  isOdoDueSoon: boolean,
  isDateDueSoon: boolean,
  hasOdoTarget: boolean,
  hasDateTarget: boolean,
): MaintenanceReminder['triggerReason'] => {
  if (status === 'overdue') {
    if (isOdoOverdue && isDateOverdue) return 'both';
    return isOdoOverdue ? 'odometer' : 'date';
  }
  if (status === 'due_soon') {
    if (isOdoDueSoon && isDateDueSoon) return 'both';
    return isOdoDueSoon ? 'odometer' : 'date';
  }
  if (hasOdoTarget && hasDateTarget) return 'both';
  return hasOdoTarget ? 'odometer' : 'date';
};

const computeUrgencyScore = (
  kmRemaining: number | null,
  nextDueDateMs: number | null,
  safeNow: number,
  dueSoonKm: number,
  dueSoonDays: number,
  calendarDaysRemaining: number | null,
): number => {
  const odoRatio = kmRemaining !== null ? kmRemaining / dueSoonKm : null;
  const dateRatio =
    calendarDaysRemaining !== null
      ? calendarDaysRemaining / dueSoonDays
      : nextDueDateMs !== null
        ? (nextDueDateMs - safeNow) / (dueSoonDays * DAY_MS)
        : null;

  if (odoRatio !== null && dateRatio !== null) return Math.min(odoRatio, dateRatio);
  if (odoRatio !== null) return odoRatio;
  if (dateRatio !== null) return dateRatio;
  return Number.POSITIVE_INFINITY;
};

interface RankedReminder {
  reminder: MaintenanceReminder;
  urgency: number;
}

const compareNullableAsc = (a: number | null, b: number | null): number => {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a - b;
};

const compareRankedReminders = (a: RankedReminder, b: RankedReminder): number => {
  const statusDiff = STATUS_PRIORITY[a.reminder.status] - STATUS_PRIORITY[b.reminder.status];
  if (statusDiff !== 0) return statusDiff;

  if (a.urgency !== b.urgency) return a.urgency < b.urgency ? -1 : 1;

  const daysDiff = compareNullableAsc(a.reminder.daysRemaining, b.reminder.daysRemaining);
  if (daysDiff !== 0) return daysDiff;

  const kmDiff = compareNullableAsc(a.reminder.kmRemaining, b.reminder.kmRemaining);
  if (kmDiff !== 0) return kmDiff;

  return (
    compareStringsAsc(a.reminder.vehicleId, b.reminder.vehicleId) ||
    compareStringsAsc(a.reminder.category, b.reminder.category) ||
    compareStringsAsc(a.reminder.recordId, b.reminder.recordId)
  );
};

/**
 * Evaluates active maintenance reminders per `(vehicleId, category)`.
 *
 * Only the latest valid record (by `timestampMs` DESC, tie-broken by `id` DESC)
 * is considered for each `(vehicleId, category)` pair, so a newer service log
 * without next-due targets supersedes and clears any older reminder.
 *
 * `triggerReason` reflects whichever target(s) caused `overdue` or `due_soon`,
 * or which target(s) are defined when `status` is `'upcoming'`.
 * Results are sorted by status priority (`overdue`, `due_soon`, `upcoming`)
 * and then by normalized urgency ratio ascending.
 */
export function evaluateMaintenanceReminders(
  records: ReadonlyArray<MaintenanceRecordInput>,
  latestOdometerByVehicle:
    | Readonly<Record<string, number | undefined>>
    | ReadonlyMap<string, number> = {},
  nowMs: number = Date.now(),
  options?: MaintenanceReminderOptions,
): MaintenanceReminder[] {
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const dueSoonKm = isFinitePositive(options?.dueSoonKm)
    ? options.dueSoonKm
    : DEFAULT_DUE_SOON_KM;
  const dueSoonDays = isFinitePositive(options?.dueSoonDays)
    ? options.dueSoonDays
    : DEFAULT_DUE_SOON_DAYS;
  const dueSoonWindowMs = dueSoonDays * DAY_MS;
  const useCalendarDays = options?.dateComparison === 'calendar';

  const ranked: RankedReminder[] = [];

  for (const { vehicleId, record } of selectLatestByVehicleCategory(records)) {
    const nextDueOdometerKm = isFiniteNonNegative(record.nextDueOdometerKm)
      ? record.nextDueOdometerKm
      : null;
    const nextDueDateMs =
      typeof record.nextDueDateMs === 'number' && Number.isFinite(record.nextDueDateMs)
        ? record.nextDueDateMs
        : null;

    if (nextDueOdometerKm === null && nextDueDateMs === null) {
      continue;
    }

    const latestOdo = lookupLatestOdometer(latestOdometerByVehicle, vehicleId);
    const kmRemaining =
      nextDueOdometerKm !== null && latestOdo !== null
        ? normalizeZero(nextDueOdometerKm - latestOdo)
        : null;

    const calendarDaysRemaining =
      useCalendarDays && nextDueDateMs !== null
        ? normalizeZero(Math.round((localDayUtcMs(nextDueDateMs) - localDayUtcMs(safeNow)) / DAY_MS))
        : null;

    const isDateOverdue =
      nextDueDateMs !== null &&
      (calendarDaysRemaining !== null
        ? calendarDaysRemaining < 0
        : nextDueDateMs <= safeNow);
    const isDateDueSoon =
      nextDueDateMs !== null &&
      !isDateOverdue &&
      (calendarDaysRemaining !== null
        ? calendarDaysRemaining <= dueSoonDays
        : nextDueDateMs - safeNow <= dueSoonWindowMs);
    const daysRemaining =
      nextDueDateMs !== null
        ? (calendarDaysRemaining ?? normalizeZero(Math.round((nextDueDateMs - safeNow) / DAY_MS)))
        : null;

    const isOdoOverdue = kmRemaining !== null && kmRemaining <= 0;
    const isOdoDueSoon =
      kmRemaining !== null && !isOdoOverdue && kmRemaining <= dueSoonKm;

    const status: MaintenanceReminderStatus =
      isDateOverdue || isOdoOverdue
        ? 'overdue'
        : isDateDueSoon || isOdoDueSoon
          ? 'due_soon'
          : 'upcoming';

    const triggerReason = resolveTriggerReason(
      status,
      isOdoOverdue,
      isDateOverdue,
      isOdoDueSoon,
      isDateDueSoon,
      nextDueOdometerKm !== null,
      nextDueDateMs !== null,
    );

    ranked.push({
      reminder: {
        recordId: record.id,
        vehicleId,
        category: record.category,
        title: record.title,
        status,
        lastServiceMs: record.timestampMs,
        nextDueOdometerKm,
        kmRemaining,
        nextDueDateMs,
        daysRemaining,
        triggerReason,
      },
      urgency: computeUrgencyScore(
        kmRemaining,
        nextDueDateMs,
        safeNow,
        dueSoonKm,
        dueSoonDays,
        calendarDaysRemaining,
      ),
    });
  }

  ranked.sort(compareRankedReminders);
  return ranked.map((entry) => entry.reminder);
}

/**
 * Computes combined fuel and maintenance Total Cost of Ownership (TCO) metrics
 * across the whole fleet or filtered to a single `vehicleId`.
 * Non-finite or negative numeric inputs are ignored.
 */
export function computeTotalCostOfOwnership(
  fuelLogs: ReadonlyArray<{
    cost?: number;
    distanceKm?: number;
    timestampMs?: number;
    vehicleId?: string;
  }>,
  maintenanceLogs: ReadonlyArray<{
    cost?: number;
    category: MaintenanceCategory;
    timestampMs?: number;
    vehicleId?: string;
  }>,
  vehicleId?: string,
  options?: TotalCostOfOwnershipOptions,
): TotalCostOfOwnershipSummary {
  const targetVehicleId = vehicleId?.trim() || undefined;

  let minTs: number | null = null;
  let maxTs: number | null = null;
  const trackTs = (ts: unknown) => {
    if (typeof ts !== 'number' || !Number.isFinite(ts)) return;
    minTs = minTs === null ? ts : Math.min(minTs, ts);
    maxTs = maxTs === null ? ts : Math.max(maxTs, ts);
  };

  if (
    typeof options?.earliestTimestampMs === 'number' &&
    Number.isFinite(options.earliestTimestampMs)
  ) {
    trackTs(options.earliestTimestampMs);
  }

  let fuelTotal = 0;
  let totalDistanceKm = 0;
  let fuelLogCount = 0;

  for (const log of fuelLogs) {
    if (targetVehicleId && log.vehicleId?.trim() !== targetVehicleId) continue;

    const hasValidCost = isFiniteNonNegative(log.cost);
    const hasValidDistance = isFiniteNonNegative(log.distanceKm);
    if (!hasValidCost && !hasValidDistance) continue;

    if (hasValidCost) fuelTotal += log.cost!;
    if (hasValidDistance) totalDistanceKm += log.distanceKm!;
    trackTs(log.timestampMs);
    fuelLogCount += 1;
  }

  let maintenanceTotal = 0;
  let maintenanceLogCount = 0;
  const byCategory: Partial<Record<MaintenanceCategory, number>> = {};

  for (const log of maintenanceLogs) {
    if (targetVehicleId && log.vehicleId?.trim() !== targetVehicleId) continue;
    if (!isFiniteNonNegative(log.cost)) continue;
    if (!VALID_MAINTENANCE_CATEGORIES.has(log.category)) continue;

    maintenanceTotal += log.cost;
    maintenanceLogCount += 1;
    byCategory[log.category] = (byCategory[log.category] ?? 0) + log.cost;
    trackTs(log.timestampMs);
  }

  const combinedTotal = fuelTotal + maintenanceTotal;
  const costPerKm = totalDistanceKm > 0 ? combinedTotal / totalDistanceKm : null;
  const costPerMile = costPerKm !== null ? costPerKm * KM_PER_MILE : null;

  let earliestTimestampMs: number | null = null;
  let trackingSpanDays: number | null = null;
  let trackingSpanMonths: number | null = null;
  let costPerMonth: number | null = null;
  let costPerQuarter: number | null = null;
  let costPerYear: number | null = null;

  if (combinedTotal > 0 && minTs !== null) {
    earliestTimestampMs = minTs;
    const safeNow =
      typeof options?.nowMs === 'number' && Number.isFinite(options.nowMs)
        ? options.nowMs
        : Date.now();
    const endMs = Math.max(safeNow, maxTs ?? minTs);
    const rawSpanDays = Math.max(0, (endMs - minTs) / DAY_MS);
    const effectiveSpanMonths = Math.max(rawSpanDays, DAYS_PER_MONTH) / DAYS_PER_MONTH;

    trackingSpanDays = normalizeZero(rawSpanDays);
    trackingSpanMonths = normalizeZero(rawSpanDays / DAYS_PER_MONTH);
    costPerMonth = combinedTotal / effectiveSpanMonths;
    costPerQuarter = costPerMonth * 3;
    costPerYear = costPerMonth * 12;
  }

  const fuelSharePct =
    combinedTotal > 0 ? normalizeZero(Math.round((fuelTotal / combinedTotal) * 1000) / 10) : 0;
  const maintenanceSharePct =
    combinedTotal > 0 ? normalizeZero(Math.round((100 - fuelSharePct) * 10) / 10) : 0;

  return {
    fuelTotal,
    maintenanceTotal,
    combinedTotal,
    totalDistanceKm,
    costPerKm,
    costPerMile,
    earliestTimestampMs,
    trackingSpanDays,
    trackingSpanMonths,
    costPerMonth,
    costPerQuarter,
    costPerYear,
    fuelSharePct,
    maintenanceSharePct,
    byCategory,
    fuelLogCount,
    maintenanceLogCount,
  };
}

/**
 * Groups fuel and maintenance spend into local-calendar year, quarter, or month
 * buckets (newest first), optionally scoped to a single `vehicleId`.
 */
export function computeOwnershipSpendByPeriod(
  fuelLogs: ReadonlyArray<{ cost?: number; timestampMs?: number; vehicleId?: string }>,
  maintenanceLogs: ReadonlyArray<{
    cost?: number;
    timestampMs?: number;
    category?: MaintenanceCategory;
    vehicleId?: string;
  }>,
  granularity: OwnershipPeriodGranularity,
  vehicleId?: string,
): OwnershipPeriodBucket[] {
  const targetVehicleId = vehicleId?.trim() || undefined;
  const buckets = new Map<
    string,
    { year: number; quarter?: number; month?: number; fuelTotal: number; maintenanceTotal: number }
  >();

  const ensureBucket = (timestampMs: number) => {
    const d = new Date(timestampMs);
    if (Number.isNaN(d.getTime())) return null;
    const year = d.getFullYear();
    const zeroBasedMonth = d.getMonth();

    let key: string;
    let quarter: number | undefined;
    let month: number | undefined;

    if (granularity === 'year') {
      key = String(year);
    } else if (granularity === 'quarter') {
      quarter = Math.floor(zeroBasedMonth / 3) + 1;
      key = `${year}-Q${quarter}`;
    } else {
      month = zeroBasedMonth + 1;
      key = `${year}-${String(month).padStart(2, '0')}`;
    }

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        year,
        ...(quarter !== undefined ? { quarter } : {}),
        ...(month !== undefined ? { month } : {}),
        fuelTotal: 0,
        maintenanceTotal: 0,
      };
      buckets.set(key, bucket);
    }
    return bucket;
  };

  for (const log of fuelLogs) {
    if (targetVehicleId && log.vehicleId?.trim() !== targetVehicleId) continue;
    if (!isFiniteNonNegative(log.cost)) continue;
    if (typeof log.timestampMs !== 'number' || !Number.isFinite(log.timestampMs)) continue;
    const bucket = ensureBucket(log.timestampMs);
    if (bucket) bucket.fuelTotal += log.cost;
  }

  for (const log of maintenanceLogs) {
    if (targetVehicleId && log.vehicleId?.trim() !== targetVehicleId) continue;
    if (!isFiniteNonNegative(log.cost)) continue;
    if (typeof log.timestampMs !== 'number' || !Number.isFinite(log.timestampMs)) continue;
    if (log.category !== undefined && !VALID_MAINTENANCE_CATEGORIES.has(log.category)) continue;
    const bucket = ensureBucket(log.timestampMs);
    if (bucket) bucket.maintenanceTotal += log.cost;
  }

  const results: OwnershipPeriodBucket[] = [];
  for (const [key, bucket] of buckets.entries()) {
    const combinedTotal = bucket.fuelTotal + bucket.maintenanceTotal;
    const fuelSharePct =
      combinedTotal > 0
        ? normalizeZero(Math.round((bucket.fuelTotal / combinedTotal) * 1000) / 10)
        : 0;
    const maintenanceSharePct =
      combinedTotal > 0 ? normalizeZero(Math.round((100 - fuelSharePct) * 10) / 10) : 0;

    results.push({
      key,
      year: bucket.year,
      ...(bucket.quarter !== undefined ? { quarter: bucket.quarter } : {}),
      ...(bucket.month !== undefined ? { month: bucket.month } : {}),
      fuelTotal: bucket.fuelTotal,
      maintenanceTotal: bucket.maintenanceTotal,
      combinedTotal,
      fuelSharePct,
      maintenanceSharePct,
    });
  }

  results.sort(
    (a, b) =>
      b.year - a.year ||
      (b.quarter ?? 0) - (a.quarter ?? 0) ||
      (b.month ?? 0) - (a.month ?? 0),
  );
  return results;
}
