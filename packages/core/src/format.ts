import {
  costPerKm,
  costPerMile,
  kmPerLitre,
  litresPer100km,
  mpgUK,
  mpgUS,
} from './efficiency.js';
import type { DistanceUnit, EfficiencyUnit } from './schema.js';
import { KM_PER_MILE } from './units.js';

/** Display symbol for ISO 4217 currency codes. */
export const CURRENCY_SYMBOLS: Record<string, string> = {
  EUR: '€',
  GBP: '£',
  USD: '$',
  CHF: 'CHF',
  SEK: 'kr',
  NOK: 'kr',
  DKK: 'kr',
  ISK: 'kr',
  PLN: 'zł',
  CZK: 'Kč',
  HUF: 'Ft',
  RON: 'lei',
  BGN: 'лв',
  TRY: '₺',
  JPY: '¥',
  CNY: '¥',
  CAD: 'CA$',
  AUD: 'A$',
  NZD: 'NZ$',
  INR: '₹',
  SGD: 'S$',
  HKD: 'HK$',
  KRW: '₩',
  MXN: 'MX$',
  BRL: 'R$',
  ZAR: 'R',
  ILS: '₪',
};

/** Returns the display symbol for `code`, falling back to `EUR` symbol when absent or the code itself when unknown. */
export function currencySymbolOf(code?: string): string {
  const normalized = code?.trim().toUpperCase();
  if (!normalized) return CURRENCY_SYMBOLS.EUR;
  return CURRENCY_SYMBOLS[normalized] ?? normalized;
}

/** Computes fuel efficiency in the requested `unit`, or `null` when inputs are non-positive/non-finite. */
export function efficiencyForUnit(
  distanceKm: number,
  litres: number,
  unit: EfficiencyUnit,
): number | null {
  switch (unit) {
    case 'L/100km':
      return litresPer100km(distanceKm, litres);
    case 'mpg_uk':
      return mpgUK(distanceKm, litres);
    case 'mpg_us':
      return mpgUS(distanceKm, litres);
    case 'km/L':
      return kmPerLitre(distanceKm, litres);
  }
}

/** Human-readable unit label for an `EfficiencyUnit`. */
export function efficiencyUnitLabel(unit: EfficiencyUnit): string {
  switch (unit) {
    case 'L/100km':
      return 'L/100km';
    case 'mpg_uk':
      return 'MPG (UK)';
    case 'mpg_us':
      return 'MPG (US)';
    case 'km/L':
      return 'km/L';
  }
}

/** Formats efficiency for `unit` to two decimal places, or `'N/A'` when unavailable. */
export function formatEfficiencyValue(
  distanceKm: number,
  litres: number,
  unit: EfficiencyUnit,
): string {
  const value = efficiencyForUnit(distanceKm, litres, unit);
  return value === null ? 'N/A' : value.toFixed(2);
}

/** Converts a distance in kilometres into `unit`. */
export function convertDistance(distanceKm: number, unit: DistanceUnit): number {
  return unit === 'mi' ? distanceKm / KM_PER_MILE : distanceKm;
}

/** Formats a non-negative finite distance in `unit`, or `'N/A'` when negative or non-finite. */
export function formatDistanceValue(
  distanceKm: number,
  unit: DistanceUnit,
  digits = 1,
): string {
  if (typeof distanceKm !== 'number' || !Number.isFinite(distanceKm) || distanceKm < 0) {
    return 'N/A';
  }
  return `${convertDistance(distanceKm, unit).toFixed(digits)} ${unit}`;
}

/** Formats cost per distance unit (`km` or `mi`) prefixed with `currencySymbol`, or `'N/A'`. */
export function formatCostPerDistanceValue(
  cost: number,
  distanceKm: number,
  currencySymbol: string,
  unit: DistanceUnit,
): string {
  const value = unit === 'mi' ? costPerMile(cost, distanceKm) : costPerKm(cost, distanceKm);
  return value === null ? 'N/A' : `${currencySymbol}${value.toFixed(3)}`;
}
