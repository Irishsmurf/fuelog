import { renderHook } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useUnits } from '../useUnits';
import type { UserProfile } from '../../context/AuthContext';

let mockProfile: UserProfile | null = null;

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ profile: mockProfile }),
}));

describe('useUnits', () => {
  beforeEach(() => {
    mockProfile = null;
  });

  it('defaults to L/100km, km, and EUR (€) when profile is absent or unconfigured', () => {
    const { result } = renderHook(() => useUnits());

    expect(result.current.efficiencyUnit).toBe('L/100km');
    expect(result.current.distanceUnit).toBe('km');
    expect(result.current.homeCurrency).toBe('EUR');
    expect(result.current.currencySymbol).toBe('€');
    expect(result.current.efficiencyLabel).toBe('L/100km');

    // 400 km on 25 L = 6.25 L/100km
    expect(result.current.numericEfficiency(400, 25)).toBeCloseTo(6.25, 4);
    expect(result.current.formatEfficiency(400, 25)).toBe('6.25');

    expect(result.current.convertDistance(100)).toBe(100);
    expect(result.current.formatDistance(100)).toBe('100.0 km');
    expect(result.current.formatDistance(100, 0)).toBe('100 km');

    // €50 over 400 km = €0.125/km
    expect(result.current.formatCostPerDistance(50, 400)).toBe('€0.125');
    expect(result.current.formatCostPerDistance(50, 400, '£')).toBe('£0.125');
  });

  it('uses configured profile units (mpg_us, mi, USD/$)', () => {
    mockProfile = {
      homeCurrency: 'USD',
      efficiencyUnit: 'mpg_us',
      distanceUnit: 'mi',
      tester_group: false,
    };

    const { result } = renderHook(() => useUnits());

    expect(result.current.efficiencyUnit).toBe('mpg_us');
    expect(result.current.distanceUnit).toBe('mi');
    expect(result.current.homeCurrency).toBe('USD');
    expect(result.current.currencySymbol).toBe('$');
    expect(result.current.efficiencyLabel).toBe('MPG (US)');

    // 400 km / 1.60934 = 248.549... miles; 25 L / 3.785411784 = 6.6043... US gal -> ~37.63 mpg US
    const expectedMpgUs = (400 / 1.60934) / (25 / 3.785411784);
    expect(result.current.numericEfficiency(400, 25)).toBeCloseTo(expectedMpgUs, 4);
    expect(result.current.formatEfficiency(400, 25)).toBe(expectedMpgUs.toFixed(2));

    expect(result.current.convertDistance(160.934)).toBeCloseTo(100, 4);
    expect(result.current.formatDistance(160.934)).toBe('100.0 mi');
    expect(result.current.formatDistance(160.934, 0)).toBe('100 mi');

    // $50 over 160.934 km (100 mi) = $0.500/mi
    expect(result.current.formatCostPerDistance(50, 160.934)).toBe('$0.500');
  });
});
