import { useMemo } from 'react';
import {
  convertDistance,
  currencySymbolOf,
  efficiencyForUnit,
  efficiencyUnitLabel,
  formatCostPerDistanceValue,
  formatDistanceValue,
  formatEfficiencyValue,
  type DistanceUnit,
  type EfficiencyUnit,
} from '@fuelog/core';
import { useAuth } from '../context/AuthContext';

export interface UnitsHelpers {
  efficiencyUnit: EfficiencyUnit;
  distanceUnit: DistanceUnit;
  homeCurrency: string;
  currencySymbol: string;
  efficiencyLabel: string;
  numericEfficiency: (distanceKm: number, litres: number) => number | null;
  formatEfficiency: (distanceKm: number, litres: number) => string;
  convertDistance: (distanceKm: number) => number;
  formatDistance: (distanceKm: number, digits?: number) => string;
  formatCostPerDistance: (cost: number, distanceKm: number, symbol?: string) => string;
}

/**
 * Returns the signed-in user's measurement and currency unit preferences
 * alongside memoized formatting and conversion helpers backed by `@fuelog/core`.
 */
export function useUnits(): UnitsHelpers {
  const { profile } = useAuth();
  const efficiencyUnit: EfficiencyUnit = profile?.efficiencyUnit ?? 'L/100km';
  const distanceUnit: DistanceUnit = profile?.distanceUnit ?? 'km';
  const homeCurrency = profile?.homeCurrency || 'EUR';
  const currencySymbol = currencySymbolOf(homeCurrency);

  return useMemo(
    () => ({
      efficiencyUnit,
      distanceUnit,
      homeCurrency,
      currencySymbol,
      efficiencyLabel: efficiencyUnitLabel(efficiencyUnit),
      numericEfficiency: (distanceKm: number, litres: number) =>
        efficiencyForUnit(distanceKm, litres, efficiencyUnit),
      formatEfficiency: (distanceKm: number, litres: number) =>
        formatEfficiencyValue(distanceKm, litres, efficiencyUnit),
      convertDistance: (distanceKm: number) =>
        convertDistance(distanceKm, distanceUnit),
      formatDistance: (distanceKm: number, digits?: number) =>
        formatDistanceValue(distanceKm, distanceUnit, digits),
      formatCostPerDistance: (cost: number, distanceKm: number, symbol?: string) =>
        formatCostPerDistanceValue(cost, distanceKm, symbol ?? currencySymbol, distanceUnit),
    }),
    [efficiencyUnit, distanceUnit, homeCurrency, currencySymbol],
  );
}
