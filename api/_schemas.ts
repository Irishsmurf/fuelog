import { z } from 'zod';
import { MAINTENANCE_CATEGORIES, TRIP_PURPOSES, isValidHttpUrl } from '../packages/core/src/index.js';

/**
 * Request-body schemas for the REST API. Unknown keys are stripped, so only
 * the fields listed here can ever reach Firestore (userId, id, stationId,
 * receipt fields, etc. cannot be set through the API).
 */

const nonNegative = z.number().finite().nonnegative();
const positive = z.number().finite().positive();

/** Firestore Timestamp bounds (years 0001-01-01T00:00:00.000Z .. 9999-12-31T23:59:59.999Z). */
export const FIRESTORE_MIN_MS = -62135596800000;
export const FIRESTORE_MAX_MS = 253402300799999;

/** Parses an ISO date string and enforces Firestore Timestamp bounds, or returns `null`. */
export function parseIsoDateMs(iso: string): number | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms) || ms < FIRESTORE_MIN_MS || ms > FIRESTORE_MAX_MS) {
    return null;
  }
  return ms;
}

export const isoDateString = z
  .string()
  .refine((s) => parseIsoDateMs(s) !== null, { message: 'Invalid date' });

export const httpUrlString = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .refine(isValidHttpUrl, { message: 'Expected a valid http(s) URL' });

export const MAX_LIST_LIMIT = 500;
export const DEFAULT_LIST_LIMIT = 100;

export const tripPurpose = z.enum(TRIP_PURPOSES);
export const expensePurposeFilter = z.enum([...TRIP_PURPOSES, 'untagged'] as const);
export const expenseSummaryPurposeFilter = z.enum(['all', ...TRIP_PURPOSES, 'untagged'] as const);

export const logCreateSchema = z.object({
  brand: z.string().trim().min(1).max(200),
  cost: nonNegative,
  distanceKm: nonNegative,
  fuelAmountLiters: positive,
  timestamp: isoDateString.optional(),
  currency: z.string().regex(/^[A-Z]{3}$/, 'Expected a 3-letter ISO currency code').optional(),
  originalCost: nonNegative.optional(),
  exchangeRate: positive.optional(),
  vehicleId: z.string().min(1).max(128).optional(),
  odometerKm: nonNegative.optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  fillType: z.enum(['full', 'partial']).optional(),
  missedPrevious: z.boolean().optional(),
  purpose: tripPurpose.optional(),
});

export const logUpdateSchema = logCreateSchema.partial().extend({
  purpose: tripPurpose.nullable().optional(),
});

const fuelType = z.enum(['Petrol', 'Diesel', 'Hybrid', 'Electric']);
// Vehicles store year as a string; accept numbers for API convenience.
const year = z.union([z.string().trim().min(1).max(10), z.number().int()]).transform(String);

export const vehicleCreateSchema = z.object({
  name: z.string().trim().min(1).max(100),
  make: z.string().trim().min(1).max(100),
  model: z.string().trim().min(1).max(100),
  year,
  fuelType,
  isDefault: z.boolean().optional(),
});

export const vehicleUpdateSchema = vehicleCreateSchema.partial().extend({
  isArchived: z.boolean().optional(),
});

export const maintenanceCategory = z.enum(MAINTENANCE_CATEGORIES);

export const maintenanceCreateSchema = z.object({
  vehicleId: z.string().trim().min(1).max(128),
  category: maintenanceCategory,
  title: z.string().trim().min(1).max(200),
  cost: nonNegative,
  timestamp: isoDateString.optional(),
  currency: z.string().regex(/^[A-Z]{3}$/, 'Expected a 3-letter ISO currency code').optional(),
  originalCost: nonNegative.optional(),
  exchangeRate: positive.optional(),
  odometerKm: nonNegative.optional(),
  nextDueOdometerKm: nonNegative.optional(),
  nextDueDate: isoDateString.optional(),
  provider: z.string().trim().max(200).optional(),
  location: z.string().trim().max(200).optional(),
  providerUrl: httpUrlString.optional(),
  notes: z.string().trim().max(2000).optional(),
  purpose: tripPurpose.optional(),
});

export const maintenanceUpdateSchema = maintenanceCreateSchema.partial().extend({
  odometerKm: nonNegative.nullable().optional(),
  nextDueOdometerKm: nonNegative.nullable().optional(),
  nextDueDate: isoDateString.nullable().optional(),
  provider: z.string().trim().max(200).nullable().optional(),
  location: z.string().trim().max(200).nullable().optional(),
  providerUrl: httpUrlString.nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  purpose: tripPurpose.nullable().optional(),
});

/** Formats zod issues into a compact, client-readable message. */
export function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message))
    .join('; ');
}

/** Parses the `limit` query param, clamped to [1, MAX_LIST_LIMIT]. */
export function parseLimit(raw: string | null): number {
  const n = Number(raw);
  if (!raw || !Number.isFinite(n) || n < 1) return DEFAULT_LIST_LIMIT;
  return Math.min(Math.floor(n), MAX_LIST_LIMIT);
}
