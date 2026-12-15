import { describe, it, expect } from 'vitest';
import {
  CURRENCY_SYMBOLS,
  currencySymbolOf,
  efficiencyForUnit,
  efficiencyUnitLabel,
  formatEfficiencyValue,
  convertDistance,
  formatDistanceValue,
  formatCostPerDistanceValue,
  KM_PER_MILE,
} from '../index.js';

describe('currency symbols', () => {
  it('maps major European and global currencies', () => {
    expect(CURRENCY_SYMBOLS.EUR).toBe('€');
    expect(CURRENCY_SYMBOLS.GBP).toBe('£');
    expect(CURRENCY_SYMBOLS.USD).toBe('$');
    expect(CURRENCY_SYMBOLS.CHF).toBe('CHF');
    expect(CURRENCY_SYMBOLS.SEK).toBe('kr');
    expect(CURRENCY_SYMBOLS.NOK).toBe('kr');
    expect(CURRENCY_SYMBOLS.DKK).toBe('kr');
    expect(CURRENCY_SYMBOLS.PLN).toBe('zł');
    expect(CURRENCY_SYMBOLS.CZK).toBe('Kč');
    expect(CURRENCY_SYMBOLS.HUF).toBe('Ft');
    expect(CURRENCY_SYMBOLS.JPY).toBe('¥');
    expect(CURRENCY_SYMBOLS.CAD).toBe('CA$');
    expect(CURRENCY_SYMBOLS.AUD).toBe('A$');
    expect(CURRENCY_SYMBOLS.NZD).toBe('NZ$');
    expect(CURRENCY_SYMBOLS.INR).toBe('₹');
  });

  it('normalizes currency codes and falls back safely', () => {
    expect(currencySymbolOf('EUR')).toBe('€');
    expect(currencySymbolOf(' gbp ')).toBe('£');
    expect(currencySymbolOf('chf')).toBe('CHF');
    expect(currencySymbolOf(undefined)).toBe('€');
    expect(currencySymbolOf('')).toBe('€');
    expect(currencySymbolOf('xyz')).toBe('XYZ');
  });
});

describe('efficiency formatters', () => {
  it('computes efficiencyForUnit for every EfficiencyUnit', () => {
    expect(efficiencyForUnit(500, 40, 'L/100km')).toBe(8);
    expect(efficiencyForUnit(500, 40, 'km/L')).toBe(12.5);
    expect(efficiencyForUnit(500, 40, 'mpg_uk')).toBeCloseTo(35.31, 2);
    expect(efficiencyForUnit(500, 40, 'mpg_us')).toBeCloseTo(29.40, 2);
    expect(efficiencyForUnit(0, 40, 'L/100km')).toBeNull();
    expect(efficiencyForUnit(500, -1, 'mpg_us')).toBeNull();
  });

  it('returns human labels via efficiencyUnitLabel', () => {
    expect(efficiencyUnitLabel('L/100km')).toBe('L/100km');
    expect(efficiencyUnitLabel('mpg_uk')).toBe('MPG (UK)');
    expect(efficiencyUnitLabel('mpg_us')).toBe('MPG (US)');
    expect(efficiencyUnitLabel('km/L')).toBe('km/L');
  });

  it('formats efficiency values or returns N/A', () => {
    expect(formatEfficiencyValue(500, 40, 'L/100km')).toBe('8.00');
    expect(formatEfficiencyValue(500, 40, 'km/L')).toBe('12.50');
    expect(formatEfficiencyValue(500, 40, 'mpg_uk')).toBe('35.31');
    expect(formatEfficiencyValue(500, 40, 'mpg_us')).toBe('29.40');
    expect(formatEfficiencyValue(0, 40, 'mpg_uk')).toBe('N/A');
    expect(formatEfficiencyValue(500, Number.NaN, 'km/L')).toBe('N/A');
  });
});

describe('distance and cost-per-distance formatters', () => {
  it('converts distance cleanly between km and mi', () => {
    expect(convertDistance(100, 'km')).toBe(100);
    expect(convertDistance(100 * KM_PER_MILE, 'mi')).toBeCloseTo(100, 10);
    expect(convertDistance(0, 'mi')).toBe(0);
  });

  it('formats valid non-negative distances and rejects negative or non-finite inputs', () => {
    expect(formatDistanceValue(123.45, 'km')).toBe('123.5 km');
    expect(formatDistanceValue(160.934, 'mi')).toBe('100.0 mi');
    expect(formatDistanceValue(160.934, 'mi', 0)).toBe('100 mi');
    expect(formatDistanceValue(0, 'km')).toBe('0.0 km');
    expect(formatDistanceValue(-5, 'km')).toBe('N/A');
    expect(formatDistanceValue(Number.NaN, 'mi')).toBe('N/A');
    expect(formatDistanceValue(Number.POSITIVE_INFINITY, 'km')).toBe('N/A');
  });

  it('formats cost per distance for km and mi or returns N/A', () => {
    expect(formatCostPerDistanceValue(60, 500, '€', 'km')).toBe('€0.120');
    expect(formatCostPerDistanceValue(10, 100, '€', 'mi')).toBe('€0.161');
    expect(formatCostPerDistanceValue(0, 500, '£', 'km')).toBe('N/A');
    expect(formatCostPerDistanceValue(50, 0, '$', 'mi')).toBe('N/A');
    expect(formatCostPerDistanceValue(Number.NaN, 100, '€', 'km')).toBe('N/A');
  });
});
