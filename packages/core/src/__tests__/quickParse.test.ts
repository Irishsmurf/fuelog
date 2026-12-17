import { describe, it, expect } from 'vitest';
import {
  KM_PER_MILE,
  TRIP_PURPOSES,
  parseQuickFuelText,
} from '../index.js';

describe('TRIP_PURPOSES', () => {
  it('defines canonical personal, business, and commute tags', () => {
    expect(TRIP_PURPOSES).toEqual(['personal', 'business', 'commute']);
  });
});

describe('parseQuickFuelText', () => {
  it('parses the canonical natural-language fill-up phrase', () => {
    const parsed = parseQuickFuelText('Spent 58 euro at Circle K for 34.2L odo 84210');
    expect(parsed).toEqual({
      cost: 58,
      currency: 'EUR',
      fuelAmountLiters: 34.2,
      odometerKm: 84210,
      distanceKm: null,
      brand: 'Circle K',
      fillType: null,
      purpose: null,
      matchedCount: 5,
    });
  });

  it('handles European comma decimals and comma thousand separators', () => {
    const parsed = parseQuickFuelText('Paid 58,50€ at Topaz for 34,2L odometer 84,210');
    expect(parsed).toEqual({
      cost: 58.5,
      currency: 'EUR',
      fuelAmountLiters: 34.2,
      odometerKm: 84210,
      distanceKm: null,
      brand: 'Topaz',
      fillType: null,
      purpose: null,
      matchedCount: 5,
    });
  });

  it('handles larger comma-grouped numbers and comma-decimal litres without currency', () => {
    const parsed = parseQuickFuelText('spent 1,234.50 at Maxol 45,5 litres odometer 1,184,210');
    expect(parsed).toEqual({
      cost: 1234.5,
      currency: null,
      fuelAmountLiters: 45.5,
      odometerKm: 1184210,
      distanceKm: null,
      brand: 'Maxol',
      fillType: null,
      purpose: null,
      matchedCount: 4,
    });
  });

  it('converts miles for both trip distance and odometer while ignoring l/100km ratios', () => {
    const parsed = parseQuickFuelText(
      '£45 at Shell 25.5 litres trip 210 miles odo 52000 mi avg 6.8 l/100km',
    );
    expect(parsed.cost).toBe(45);
    expect(parsed.currency).toBe('GBP');
    expect(parsed.fuelAmountLiters).toBe(25.5);
    expect(parsed.distanceKm).toBeCloseTo(210 * KM_PER_MILE, 5);
    expect(parsed.odometerKm).toBeCloseTo(52000 * KM_PER_MILE, 5);
    expect(parsed.brand).toBe('Shell');
    expect(parsed.matchedCount).toBe(6);

    const standaloneConsumption = parseQuickFuelText('averaging 7.2 L / 100 km');
    expect(standaloneConsumption.fuelAmountLiters).toBeNull();
    expect(standaloneConsumption.distanceKm).toBeNull();
    expect(standaloneConsumption.matchedCount).toBe(0);
  });

  it('does not double-match odometer km as trip distance', () => {
    const parsed = parseQuickFuelText('odo 84210 km 34.2L €55');
    expect(parsed.odometerKm).toBe(84210);
    expect(parsed.distanceKm).toBeNull();
    expect(parsed.fuelAmountLiters).toBe(34.2);
    expect(parsed.cost).toBe(55);
    expect(parsed.currency).toBe('EUR');
    expect(parsed.matchedCount).toBe(4);
  });

  it('supports standalone km/mi distance and explicit distance prefixes', () => {
    const standalone = parseQuickFuelText('420 km 30L $52.40');
    expect(standalone.distanceKm).toBe(420);
    expect(standalone.fuelAmountLiters).toBe(30);
    expect(standalone.cost).toBe(52.4);
    expect(standalone.currency).toBe('USD');

    const explicit = parseQuickFuelText('drove 150mi cost: 40 quid');
    expect(explicit.distanceKm).toBeCloseTo(150 * KM_PER_MILE, 5);
    expect(explicit.cost).toBe(40);
    expect(explicit.currency).toBe('GBP');
  });

  it('fuzzy-matches knownBrands using Unicode normalization and boundary checks', () => {
    const parsed = parseQuickFuelText('circle-k 40L 62.50 GBP', {
      knownBrands: ['Shell', 'Circle K'],
    });
    expect(parsed).toEqual({
      cost: 62.5,
      currency: 'GBP',
      fuelAmountLiters: 40,
      odometerKm: null,
      distanceKm: null,
      brand: 'Circle K',
      fillType: null,
      purpose: null,
      matchedCount: 4,
    });

    // Longest trimmed label wins over shorter prefix
    const longest = parseQuickFuelText('Shell Select 30L €50', {
      knownBrands: ['Shell', 'Shell Select'],
    });
    expect(longest.brand).toBe('Shell Select');

    // Diacritics normalized via normalizeBrandName
    const accented = parseQuickFuelText('elan 35L €55', {
      knownBrands: ['Élan'],
    });
    expect(accented.brand).toBe('Élan');

    // Guards against 1-char / 2-char stopword / substring accidental matches
    const guarded = parseQuickFuelText('Spent 50€ at Circle K', {
      knownBrands: ['K', 'at', 'el', 'Maxol'],
    });
    expect(guarded.brand).toBe('Circle K');

    // Legitimate 2-char brand still matches on exact token boundaries
    const bp = parseQuickFuelText('BP 40L 60 GBP', {
      knownBrands: ['BP'],
    });
    expect(bp.brand).toBe('BP');
  });

  it('extracts fillType and trip purpose across supported synonyms', () => {
    expect(parseQuickFuelText('partial 20L 30€').fillType).toBe('partial');
    expect(parseQuickFuelText('top-up 15L £25').fillType).toBe('partial');
    expect(parseQuickFuelText('top up 15L £25').fillType).toBe('partial');
    expect(parseQuickFuelText('full tank 45L €72').fillType).toBe('full');
    expect(parseQuickFuelText('filled to brim 45L €72').fillType).toBe('full');

    expect(parseQuickFuelText('business trip 300 km 40L €65').purpose).toBe('business');
    expect(parseQuickFuelText('for work 35L €55').purpose).toBe('business');
    expect(parseQuickFuelText('client visit 25L €40').purpose).toBe('business');
    expect(parseQuickFuelText('morning commute 30L €48').purpose).toBe('commute');
    expect(parseQuickFuelText('commuting 30L €48').purpose).toBe('commute');
    expect(parseQuickFuelText('personal 30L €48').purpose).toBe('personal');
    expect(parseQuickFuelText('private trip 120 km 30L €48').purpose).toBe('personal');

    const fullEntry = parseQuickFuelText(
      'Business full tank: spent 58 euro at Circle K for 34.2L, trip 210 km, odo 84210',
    );
    expect(fullEntry).toEqual({
      cost: 58,
      currency: 'EUR',
      fuelAmountLiters: 34.2,
      odometerKm: 84210,
      distanceKm: 210,
      brand: 'Circle K',
      fillType: 'full',
      purpose: 'business',
      matchedCount: 8,
    });
  });

  it('leaves currency null when verb-prefixed cost has no spoken currency token', () => {
    const parsed = parseQuickFuelText('spent 58 at Shell 34L', { homeCurrency: 'EUR' });
    expect(parsed.cost).toBe(58);
    expect(parsed.currency).toBeNull();
    expect(parsed.brand).toBe('Shell');
    expect(parsed.fuelAmountLiters).toBe(34);
  });

  it('supports prefix/suffix ISO codes and non-EUR currency symbols', () => {
    expect(parseQuickFuelText('¥8500 40L')).toMatchObject({ cost: 8500, currency: 'JPY', fuelAmountLiters: 40 });
    expect(parseQuickFuelText('₩75,000 45L')).toMatchObject({ cost: 75000, currency: 'KRW', fuelAmountLiters: 45 });
    expect(parseQuickFuelText('CHF 72.50 40L')).toMatchObject({ cost: 72.5, currency: 'CHF', fuelAmountLiters: 40 });
    expect(parseQuickFuelText('650 SEK 38L')).toMatchObject({ cost: 650, currency: 'SEK', fuelAmountLiters: 38 });
    expect(parseQuickFuelText('60 dollars 35L')).toMatchObject({ cost: 60, currency: 'USD', fuelAmountLiters: 35 });
  });

  it('cleans fallback brand names and avoids leaking keywords or trailing punctuation', () => {
    expect(parseQuickFuelText("Paid €52 at O'Brien's, for 34L.").brand).toBe("O'Brien's");
    expect(parseQuickFuelText('At Circle K M50 - business 40L €64').brand).toBe('Circle K M50');
    expect(parseQuickFuelText('at 34.2L at Esso 50€').brand).toBe('Esso');
    expect(parseQuickFuelText('spent 50€ at 7-Eleven').brand).toBe('7-Eleven');
  });

  it('returns matchedCount 0 for empty, garbage, non-numeric, and zero/negative guard inputs', () => {
    const empty = {
      cost: null,
      currency: null,
      fuelAmountLiters: null,
      odometerKm: null,
      distanceKm: null,
      brand: null,
      fillType: null,
      purpose: null,
      matchedCount: 0,
    };

    expect(parseQuickFuelText('')).toEqual(empty);
    expect(parseQuickFuelText('   \t\n  ')).toEqual(empty);
    expect(parseQuickFuelText(null as unknown as string)).toEqual(empty);
    expect(parseQuickFuelText(undefined as unknown as string)).toEqual(empty);
    expect(parseQuickFuelText('just driving around today')).toEqual(empty);
    expect(parseQuickFuelText('0€ 0L 0 km')).toEqual(empty);
    expect(parseQuickFuelText('-50€ -€50 -20L -100 km odo -500 spent -25')).toEqual(empty);
    expect(parseQuickFuelText('odo 84210 min')).toMatchObject({ odometerKm: 84210, matchedCount: 1 });
    expect(parseQuickFuelText('odo 0')).toMatchObject({ odometerKm: 0, matchedCount: 1 });
  });

  it('extracts cost and currency cleanly when preceded by trip/drove instead of hijacking distanceKm', () => {
    expect(parseQuickFuelText('business trip 65 euro 40L')).toEqual({
      cost: 65,
      currency: 'EUR',
      fuelAmountLiters: 40,
      odometerKm: null,
      distanceKm: null,
      brand: null,
      fillType: null,
      purpose: 'business',
      matchedCount: 4,
    });

    expect(parseQuickFuelText('drove 50 euros 30L')).toEqual({
      cost: 50,
      currency: 'EUR',
      fuelAmountLiters: 30,
      odometerKm: null,
      distanceKm: null,
      brand: null,
      fillType: null,
      purpose: null,
      matchedCount: 3,
    });

    expect(parseQuickFuelText('trip 50€')).toEqual({
      cost: 50,
      currency: 'EUR',
      fuelAmountLiters: null,
      odometerKm: null,
      distanceKm: null,
      brand: null,
      fillType: null,
      purpose: null,
      matchedCount: 2,
    });

    expect(parseQuickFuelText('€40 trip 50€')).toMatchObject({
      cost: 40,
      currency: 'EUR',
      distanceKm: null,
    });

    expect(parseQuickFuelText('drove 200 spent 50')).toMatchObject({
      distanceKm: 200,
      cost: 50,
      currency: null,
    });
  });

  it('masks unit prices (/L and per litre) and km/L ratios before fuel, cost, or distance', () => {
    expect(parseQuickFuelText('34.2L at 1.69€/L spent 57.80€ at Circle K')).toMatchObject({
      cost: 57.8,
      currency: 'EUR',
      fuelAmountLiters: 34.2,
      brand: 'Circle K',
      distanceKm: null,
    });

    expect(parseQuickFuelText('34.2L @ €1.69/L total €57.80')).toMatchObject({
      cost: 57.8,
      currency: 'EUR',
      fuelAmountLiters: 34.2,
      brand: null,
      distanceKm: null,
    });

    expect(parseQuickFuelText('34.2L at 1.69 euro per litre paid 57.80 euro')).toMatchObject({
      cost: 57.8,
      currency: 'EUR',
      fuelAmountLiters: 34.2,
    });

    expect(parseQuickFuelText('40L 15 km/L €64')).toMatchObject({
      cost: 64,
      currency: 'EUR',
      fuelAmountLiters: 40,
      distanceKm: null,
    });

    expect(parseQuickFuelText('7.2 l/100km-ish 30L 50€')).toMatchObject({
      fuelAmountLiters: 30,
      cost: 50,
      currency: 'EUR',
      distanceKm: null,
    });
  });

  it('rejects malformed multi-separator numbers and supports zł (PLN) and Fr. (CHF)', () => {
    expect(parseQuickFuelText('12,34,56€').cost).toBeNull();
    expect(parseQuickFuelText('12,34.56€').cost).toBeNull();
    expect(parseQuickFuelText('€12,34,56').cost).toBeNull();
    expect(parseQuickFuelText('€12,34.56').cost).toBeNull();

    expect(parseQuickFuelText('250 zł 40L')).toMatchObject({
      cost: 250,
      currency: 'PLN',
      fuelAmountLiters: 40,
    });
    expect(parseQuickFuelText('zł250 40L')).toMatchObject({
      cost: 250,
      currency: 'PLN',
      fuelAmountLiters: 40,
    });

    expect(parseQuickFuelText('Fr. 80 40L')).toMatchObject({
      cost: 80,
      currency: 'CHF',
      fuelAmountLiters: 40,
    });
    expect(parseQuickFuelText('80 Fr. 40L')).toMatchObject({
      cost: 80,
      currency: 'CHF',
      fuelAmountLiters: 40,
    });
    expect(parseQuickFuelText('80 Fr. 210 km 40L')).toMatchObject({
      cost: 80,
      currency: 'CHF',
      distanceKm: 210,
      fuelAmountLiters: 40,
    });
  });

  it('normalizes NFD input and disambiguates cost-verb stopword brands vs explicit @/at stations', () => {
    expect(parseQuickFuelText('at E\u0301lan 34L 50€')).toMatchObject({
      brand: 'Élan',
      fuelAmountLiters: 34,
      cost: 50,
      currency: 'EUR',
    });

    expect(
      parseQuickFuelText('Total 58 euro at Esso for 34.2L', {
        knownBrands: ['Total', 'Esso'],
      }),
    ).toMatchObject({
      brand: 'Esso',
      cost: 58,
      currency: 'EUR',
      fuelAmountLiters: 34.2,
    });

    expect(
      parseQuickFuelText('Total 58 euro @ Esso for 34.2L', {
        knownBrands: ['Total', 'Esso'],
      }),
    ).toMatchObject({
      brand: 'Esso',
      cost: 58,
      currency: 'EUR',
      fuelAmountLiters: 34.2,
    });

    expect(
      parseQuickFuelText('Total 58 euro 34.2L', {
        knownBrands: ['Total', 'Esso'],
      }),
    ).toMatchObject({
      brand: 'Total',
      cost: 58,
      currency: 'EUR',
      fuelAmountLiters: 34.2,
    });

    expect(
      parseQuickFuelText('at Total 58 euro 34.2L', {
        knownBrands: ['Total', 'Esso'],
      }),
    ).toMatchObject({
      brand: 'Total',
      cost: 58,
      currency: 'EUR',
      fuelAmountLiters: 34.2,
    });
  });
});
