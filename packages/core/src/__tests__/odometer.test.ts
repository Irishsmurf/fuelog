import { describe, it, expect } from 'vitest';
import {
  deriveDistances,
  findOdometerViolations,
  nextReading,
  previousReading,
  validateOdometerReading,
  type OdometerEntry,
} from '../index.js';

/** Small deterministic PRNG so the property tests are reproducible. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/** A random but valid history: strictly increasing readings, shuffled. */
function randomHistory(seed: number, n: number): OdometerEntry[] {
  const r = rng(seed);
  let odo = Math.floor(r() * 100000);
  const entries: OdometerEntry[] = [];
  for (let i = 0; i < n; i++) {
    odo += 1 + Math.floor(r() * 900);
    entries.push({ id: `l${i}`, at: i * 86_400_000, odometerKm: r() < 0.2 ? undefined : odo });
  }
  return entries.sort(() => r() - 0.5);
}

describe('odometer rules (property tests)', () => {
  for (let seed = 1; seed <= 25; seed++) {
    it(`valid history #${seed} has no violations and positive derived distances`, () => {
      const h = randomHistory(seed, 40);
      expect(findOdometerViolations(h)).toEqual([]);
      const d = deriveDistances(h);
      for (const v of d.values()) expect(v).toBeGreaterThan(0);
      // Sum of derived distances = last reading - first reading.
      const readings = h.filter(e => e.odometerKm !== undefined).sort((a, b) => a.at - b.at);
      const span = readings[readings.length - 1].odometerKm! - readings[0].odometerKm!;
      expect([...d.values()].reduce((a, b) => a + b, 0)).toBe(span);
    });
  }

  it('flags a reading that goes backwards, regardless of input order', () => {
    const h: OdometerEntry[] = [
      { id: 'c', at: 3, odometerKm: 1200 },
      { id: 'a', at: 1, odometerKm: 1000 },
      { id: 'b', at: 2, odometerKm: 1300 },
    ];
    expect(findOdometerViolations(h)).toEqual([
      { id: 'c', previousId: 'b', odometerKm: 1200, previousOdometerKm: 1300 },
    ]);
  });
});

describe('previousReading & nextReading', () => {
  const h: OdometerEntry[] = [
    { id: 'a', at: 100, odometerKm: 1000 },
    { id: 'b', at: 300, odometerKm: 1600 },
    { id: 'c', at: 200 }, // no reading
  ];

  it('uses the reading just before the fill-up time (back-dating safe)', () => {
    expect(previousReading(h, 250)).toBe(1000);
    expect(previousReading(h, 400)).toBe(1600);
    expect(previousReading(h, 300)).toBe(1000);
  });

  it('returns null when nothing is earlier', () => {
    expect(previousReading(h, 100)).toBeNull();
    expect(previousReading(h, 50)).toBeNull();
  });

  it('supports excludeId and tie-breaking on previousReading', () => {
    expect(previousReading(h, 400, 'b')).toBe(1000);
    const tied: OdometerEntry[] = [
      { id: 'x', at: 100, odometerKm: 1000 },
      { id: 'y', at: 100, odometerKm: 1200 },
    ];
    expect(previousReading(tied, 200)).toBe(1200);
    expect(previousReading(tied, 200, 'y')).toBe(1000);
  });

  it('finds the reading strictly after at with nextReading', () => {
    expect(nextReading(h, 50)).toBe(1000);
    expect(nextReading(h, 100)).toBe(1600);
    expect(nextReading(h, 250)).toBe(1600);
    expect(nextReading(h, 300)).toBeNull();
    expect(nextReading(h, 50, 'a')).toBe(1600);

    const tied: OdometerEntry[] = [
      { id: 'y', at: 100, odometerKm: 1200 },
      { id: 'x', at: 100, odometerKm: 1000 },
    ];
    expect(nextReading(tied, 50)).toBe(1000);
    expect(nextReading(tied, 50, 'x')).toBe(1200);
  });
});

describe('validateOdometerReading', () => {
  const h: OdometerEntry[] = [
    { id: 'a', at: 100, odometerKm: 1000 },
    { id: 'b', at: 200 }, // no reading
    { id: 'c', at: 300, odometerKm: 1500 },
    { id: 'd', at: 500, odometerKm: 2000 },
  ];

  it('accepts any reading on empty history or open ends', () => {
    expect(validateOdometerReading([], 100, 500)).toEqual({ ok: true, prev: null, next: null });
    expect(validateOdometerReading(h, 50, 900)).toEqual({ ok: true, prev: null, next: 1000 });
    expect(validateOdometerReading(h, 600, 2200)).toEqual({ ok: true, prev: 2000, next: null });
  });

  it('accepts readings strictly between prev and next', () => {
    expect(validateOdometerReading(h, 200, 1250)).toEqual({ ok: true, prev: 1000, next: 1500 });
  });

  it('rejects readings not strictly above previous', () => {
    expect(validateOdometerReading(h, 200, 1000)).toEqual({
      ok: false, reason: 'not_above_previous', bound: 1000, prev: 1000, next: 1500,
    });
    expect(validateOdometerReading(h, 200, 950)).toEqual({
      ok: false, reason: 'not_above_previous', bound: 1000, prev: 1000, next: 1500,
    });
  });

  it('rejects readings not strictly below next', () => {
    expect(validateOdometerReading(h, 200, 1500)).toEqual({
      ok: false, reason: 'not_below_next', bound: 1500, prev: 1000, next: 1500,
    });
    expect(validateOdometerReading(h, 200, 1600)).toEqual({
      ok: false, reason: 'not_below_next', bound: 1500, prev: 1000, next: 1500,
    });
  });

  it('respects excludeId when editing an existing reading and blocks duplicate timestamps otherwise', () => {
    // Editing log 'c' at at=300 allows keeping 1500 or changing within (1000, 2000)
    expect(validateOdometerReading(h, 300, 1500, 'c')).toEqual({ ok: true, prev: 1000, next: 2000 });
    expect(validateOdometerReading(h, 300, 1800, 'c')).toEqual({ ok: true, prev: 1000, next: 2000 });
    // Without excludeId, another log at at=300 conflicts with 'c' (1500)
    expect(validateOdometerReading(h, 300, 1500)).toEqual({
      ok: false, reason: 'not_above_previous', bound: 1500, prev: 1500, next: 1500,
    });
    expect(validateOdometerReading(h, 300, 1600)).toEqual({
      ok: false, reason: 'not_below_next', bound: 1500, prev: 1500, next: 1500,
    });
  });

  it('uses max of earlier readings and min of later readings even if history has an existing inversion', () => {
    const inverted: OdometerEntry[] = [
      { id: 'a', at: 100, odometerKm: 1500 },
      { id: 'b', at: 200, odometerKm: 1200 },
    ];
    expect(validateOdometerReading(inverted, 300, 1400)).toEqual({
      ok: false, reason: 'not_above_previous', bound: 1500, prev: 1500, next: null,
    });
  });
});

describe('deriveDistances after an edit/delete', () => {
  it('recomputes the following log when a middle log is removed', () => {
    const full: OdometerEntry[] = [
      { id: 'a', at: 1, odometerKm: 1000 },
      { id: 'b', at: 2, odometerKm: 1400 },
      { id: 'c', at: 3, odometerKm: 1900 },
    ];
    expect(deriveDistances(full).get('c')).toBe(500);
    expect(deriveDistances(full.filter(e => e.id !== 'b')).get('c')).toBe(900);
  });
});
