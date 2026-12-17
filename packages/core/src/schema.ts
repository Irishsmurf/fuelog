import { z } from 'zod';

/**
 * Persisted document schemas, shared by every reader and writer.
 *
 * Core has no Firebase dependency, so each schema is built by a factory that
 * takes the caller's timestamp validator: the web app passes Firestore's
 * client `Timestamp`, server code passes the Admin SDK one. Optional fields
 * stay optional so legacy documents still parse.
 */

export const CURRENT_SCHEMA_VERSION = 2;

export const FUEL_TYPES = ['Petrol', 'Diesel', 'Hybrid', 'Electric'] as const;
export type VehicleFuelType = (typeof FUEL_TYPES)[number];

export const TOKEN_SCOPES = ['read:logs', 'write:logs', 'read:vehicles', 'write:vehicles'] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

/** full = tank filled to the brim (efficiency is measured between two full fills). */
export const FILL_TYPES = ['full', 'partial'] as const;
export type FillType = (typeof FILL_TYPES)[number];

export const TRIP_PURPOSES = ['personal', 'business', 'commute'] as const;
export type TripPurpose = (typeof TRIP_PURPOSES)[number];

export const LOG_SOURCES = ['app', 'import', 'api', 'mcp'] as const;
export type LogSource = (typeof LOG_SOURCES)[number];

export const EFFICIENCY_UNITS = ['L/100km', 'mpg_uk', 'mpg_us', 'km/L'] as const;
export type EfficiencyUnit = (typeof EFFICIENCY_UNITS)[number];

export const DISTANCE_UNITS = ['km', 'mi'] as const;
export type DistanceUnit = (typeof DISTANCE_UNITS)[number];

export const MAINTENANCE_CATEGORIES = [
  'oil_change',
  'tyres',
  'brakes',
  'service',
  'inspection',
  'battery',
  'insurance',
  'tax',
  'repair',
  'upkeep',
  'accessories',
  'other',
] as const;
export type MaintenanceCategory = (typeof MAINTENANCE_CATEGORIES)[number];

const HTTP_URL_RE = /^https?:\/\/([^/\s?#]+)(?:[/?#]\S*)?$/;

/** Returns `true` when `value` is a syntactically valid `http:` or `https:` URL with no whitespace. */
export function isValidHttpUrl(value: string): boolean {
  if (typeof value !== 'string' || !value || /\s/.test(value)) return false;
  const match = HTTP_URL_RE.exec(value);
  if (!match) return false;
  const authority = match[1];
  const hostPort = authority.includes('@') ? (authority.split('@').pop() ?? '') : authority;
  const host = hostPort.startsWith('[')
    ? hostPort.slice(1, hostPort.indexOf(']') > 0 ? hostPort.indexOf(']') : 0)
    : hostPort.split(':')[0];
  return host.length > 0 && !host.startsWith('.') && !host.endsWith('.');
}

const finite = z.number().finite();

export const createFuelLogSchema = <TS extends z.ZodType>(timestamp: TS) =>
  z.object({
    userId: z.string().min(1),
    timestamp,
    brand: z.string().optional(),
    /** Cost in the user's home currency at the time of saving. */
    cost: finite,
    distanceKm: finite,
    fuelAmountLiters: finite,
    latitude: finite.optional(),
    longitude: finite.optional(),
    locationAccuracy: finite.optional(),
    odometerKm: finite.optional(),
    currency: z.string().optional(),
    homeCurrency: z.string().optional(),
    originalCost: finite.optional(),
    /** 1 unit of `currency` = `exchangeRate` units of home currency. */
    exchangeRate: finite.optional(),
    vehicleId: z.string().optional(),
    receiptUrl: z.string().optional(),
    receiptThumbUrl: z.string().optional(),
    stationId: z.string().optional(),
    // Written by the onLogWrite Cloud Function (absent until a log is derived).
    /** Home-currency cost per litre. */
    pricePerLitre: finite.optional(),
    /** distanceKm / fuelAmountLiters. */
    kmPerLitre: finite.optional(),
    // v2 fields — absent on legacy documents.
    fillType: z.enum(FILL_TYPES).optional(),
    missedPrevious: z.boolean().optional(),
    purpose: z.enum(TRIP_PURPOSES).optional(),
    source: z.enum(LOG_SOURCES).optional(),
    schemaVersion: z.number().int().optional(),
  });

export const createMaintenanceLogSchema = <TS extends z.ZodType>(timestamp: TS) =>
  z.object({
    userId: z.string().min(1),
    vehicleId: z.string().min(1),
    timestamp,
    category: z.enum(MAINTENANCE_CATEGORIES),
    title: z.string().min(1).max(200),
    cost: finite.nonnegative(),
    currency: z.string().optional(),
    homeCurrency: z.string().optional(),
    originalCost: finite.nonnegative().optional(),
    exchangeRate: finite.positive().optional(),
    odometerKm: finite.nonnegative().optional(),
    nextDueOdometerKm: finite.nonnegative().optional(),
    nextDueDate: timestamp.optional(),
    provider: z.string().max(200).optional(),
    location: z.string().max(200).optional(),
    providerUrl: z
      .string()
      .max(1000)
      .refine(isValidHttpUrl, { message: 'Expected a valid http(s) URL' })
      .optional(),
    notes: z.string().max(2000).optional(),
    receiptUrl: z.string().optional(),
    receiptThumbUrl: z.string().optional(),
    purpose: z.enum(TRIP_PURPOSES).optional(),
    source: z.enum(LOG_SOURCES).optional(),
    schemaVersion: z.number().int().optional(),
  });

export const vehicleSchema = z.object({
  userId: z.string().min(1),
  name: z.string(),
  make: z.string(),
  model: z.string(),
  // Stored as a string; tolerate legacy numeric years.
  year: z.union([z.string(), z.number()]).transform(String),
  fuelType: z.enum(FUEL_TYPES),
  isDefault: z.boolean().default(false),
  isArchived: z.boolean().optional(),
});

export const stationSchema = z.object({
  osmId: z.string(),
  name: z.string(),
  brand: z.string().optional(),
  latitude: finite,
  longitude: finite,
  address: z.string().optional(),
  // Legacy client-maintained aggregates (currency-mixed). Superseded by priceStats.
  lastPrice: finite.optional(),
  avgPrice: finite.optional(),
  logCount: z.number().int().nonnegative().default(0),
  /** Server-maintained per-currency stats (updateStationStats Cloud Function). */
  priceStats: z.record(z.string(), z.object({
    count: z.number().int().nonnegative(),
    total: finite,
    avgPrice: finite,
    lastPrice: finite.nullable(),
    lastAt: finite.nullable(),
  })).optional(),
});

export const PRICE_DROP_THRESHOLDS = [3, 5, 10] as const;
export type PriceDropThreshold = (typeof PRICE_DROP_THRESHOLDS)[number];

export const userProfileSchema = z.object({
  homeCurrency: z.string().default('EUR'),
  efficiencyUnit: z.enum(EFFICIENCY_UNITS).optional(),
  distanceUnit: z.enum(DISTANCE_UNITS).optional(),
  tester_group: z.boolean().default(false),
  monthlyBudget: finite.optional(),
  notificationsEnabled: z.boolean().optional(),
  priceDropAlertsEnabled: z.boolean().optional(),
  priceDropThresholdPct: finite.min(1).max(50).optional(),
  hasSeenImportOnboarding: z.boolean().optional(),
});

export const createApiTokenSchema = <TS extends z.ZodType>(timestamp: TS) =>
  z.object({
    userId: z.string().min(1),
    name: z.string(),
    tokenPrefix: z.string(),
    tokenHash: z.string().length(64).optional(),
    scopes: z.array(z.string()),
    createdAt: timestamp,
    lastUsedAt: timestamp.nullable(),
    isRevoked: z.boolean(),
    expiresAt: timestamp.nullable().optional(),
  });

export type VehicleDoc = z.output<typeof vehicleSchema>;
export type StationDoc = z.output<typeof stationSchema>;
export type UserProfileDoc = z.output<typeof userProfileSchema>;
