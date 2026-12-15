import { KM_PER_MILE, LITRES_PER_UK_GALLON, LITRES_PER_US_GALLON } from './units.js';

/**
 * Fuel-economy and cost maths. Every function returns `null` when an input is
 * missing, zero or negative, so callers decide how to render "no value".
 * This is the single source of truth for these formulas — the web app, the
 * REST/MCP API and Cloud Functions all import from here.
 */

const isPositive = (n: number | null | undefined): n is number =>
  typeof n === 'number' && Number.isFinite(n) && n > 0;

/** Miles per UK gallon. */
export function mpgUK(distanceKm: number, litres: number): number | null {
  if (!isPositive(distanceKm) || !isPositive(litres)) return null;
  return (distanceKm / KM_PER_MILE) / (litres / LITRES_PER_UK_GALLON);
}

/** Miles per US liquid gallon. */
export function mpgUS(distanceKm: number, litres: number): number | null {
  if (!isPositive(distanceKm) || !isPositive(litres)) return null;
  return (distanceKm / KM_PER_MILE) / (litres / LITRES_PER_US_GALLON);
}

/** Kilometres per litre. */
export function kmPerLitre(distanceKm: number, litres: number): number | null {
  if (!isPositive(distanceKm) || !isPositive(litres)) return null;
  return distanceKm / litres;
}

/** Litres per 100 km. */
export function litresPer100km(distanceKm: number, litres: number): number | null {
  if (!isPositive(distanceKm) || !isPositive(litres)) return null;
  return (litres / distanceKm) * 100;
}

/** Price per litre, in the currency of `cost`. */
export function pricePerLitre(cost: number, litres: number): number | null {
  if (!isPositive(cost) || !isPositive(litres)) return null;
  return cost / litres;
}

/** Cost per kilometre, in the currency of `cost`. */
export function costPerKm(cost: number, distanceKm: number): number | null {
  if (!isPositive(cost) || !isPositive(distanceKm)) return null;
  return cost / distanceKm;
}

/** Cost per mile, in the currency of `cost`. */
export function costPerMile(cost: number, distanceKm: number): number | null {
  if (!isPositive(cost) || !isPositive(distanceKm)) return null;
  return cost / (distanceKm / KM_PER_MILE);
}

/**
 * Distance driven between two odometer readings, or `null` when the readings
 * are invalid or do not increase (odometers only go up).
 */
export function distanceFromOdometer(currentKm: number, previousKm: number): number | null {
  if (!Number.isFinite(currentKm) || !Number.isFinite(previousKm)) return null;
  if (currentKm < 0 || previousKm < 0) return null;
  const diff = currentKm - previousKm;
  return diff > 0 ? diff : null;
}

/** Minimal log shape needed to compute full-to-full tank efficiency intervals. */
export interface IntervalLogInput {
  id: string;
  /** Milliseconds since epoch of the fill-up. */
  at: number;
  vehicleId?: string;
  distanceKm: number;
  fuelAmountLiters: number;
  fillType?: 'full' | 'partial';
  missedPrevious?: boolean;
}

/** Computed efficiency metrics for a completed full-to-full interval. */
export interface IntervalEfficiency {
  effectiveDistanceKm: number;
  effectiveLitres: number;
  kmPerLitre: number | null;
  litresPer100km: number | null;
  mpgUK: number | null;
  mpgUS: number | null;
}

/** Aggregated efficiency across all valid full-to-full intervals. */
export interface AggregateIntervalEfficiency {
  totalEffectiveDistanceKm: number;
  totalEffectiveLitres: number;
  kmPerLitre: number | null;
  litresPer100km: number | null;
  mpgUK: number | null;
  mpgUS: number | null;
}

const isValidIntervalInputs = (log: IntervalLogInput): boolean =>
  typeof log.distanceKm === 'number'
  && Number.isFinite(log.distanceKm)
  && log.distanceKm >= 0
  && typeof log.fuelAmountLiters === 'number'
  && Number.isFinite(log.fuelAmountLiters)
  && log.fuelAmountLiters > 0;

/**
 * Computes per-log efficiency across exact full-to-full tank intervals.
 * Partial fills accumulate distance and fuel into the next full fill;
 * missed fills reset the accumulator and taint any open partial chain
 * until a full fill restores a known-full tank baseline.
 */
export function computeLogEfficiencies(
  logs: IntervalLogInput[],
): Map<string, IntervalEfficiency | null> {
  const result = new Map<string, IntervalEfficiency | null>();
  const byVehicle = new Map<string, IntervalLogInput[]>();

  for (const log of logs) {
    const key = log.vehicleId ?? '__unassigned__';
    let group = byVehicle.get(key);
    if (!group) {
      group = [];
      byVehicle.set(key, group);
    }
    group.push(log);
  }

  for (const group of byVehicle.values()) {
    group.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    let accDist = 0;
    let accLitres = 0;
    let tainted = false;

    for (const log of group) {
      const ft = log.fillType ?? 'full';
      if (log.missedPrevious) {
        result.set(log.id, null);
        accDist = 0;
        accLitres = 0;
        tainted = ft === 'partial';
      } else if (ft === 'partial') {
        result.set(log.id, null);
        if (!tainted) {
          if (isValidIntervalInputs(log)) {
            accDist += log.distanceKm;
            accLitres += log.fuelAmountLiters;
          } else {
            // Corrupt partial fill (e.g. zero/missing fuel or negative distance) taints the chain
            tainted = true;
            accDist = 0;
            accLitres = 0;
          }
        }
      } else {
        if (tainted) {
          result.set(log.id, null);
          accDist = 0;
          accLitres = 0;
          tainted = false;
        } else {
          if (isValidIntervalInputs(log)) {
            const d = accDist + log.distanceKm;
            const l = accLitres + log.fuelAmountLiters;
            if (Number.isFinite(d) && Number.isFinite(l) && d > 0 && l > 0) {
              result.set(log.id, {
                effectiveDistanceKm: d,
                effectiveLitres: l,
                kmPerLitre: kmPerLitre(d, l),
                litresPer100km: litresPer100km(d, l),
                mpgUK: mpgUK(d, l),
                mpgUS: mpgUS(d, l),
              });
            } else {
              result.set(log.id, null);
            }
          } else {
            result.set(log.id, null);
          }
          accDist = 0;
          accLitres = 0;
        }
      }
    }
  }

  return result;
}

/**
 * Aggregates fuel efficiency over all valid full-to-full intervals,
 * excluding unclosed trailing partials and tainted chains.
 */
export function aggregateIntervalEfficiency(
  logs: IntervalLogInput[],
): AggregateIntervalEfficiency {
  const perLog = computeLogEfficiencies(logs);
  let totalEffectiveDistanceKm = 0;
  let totalEffectiveLitres = 0;

  for (const eff of perLog.values()) {
    if (!eff) continue;
    totalEffectiveDistanceKm += eff.effectiveDistanceKm;
    totalEffectiveLitres += eff.effectiveLitres;
  }

  return {
    totalEffectiveDistanceKm,
    totalEffectiveLitres,
    kmPerLitre: kmPerLitre(totalEffectiveDistanceKm, totalEffectiveLitres),
    litresPer100km: litresPer100km(totalEffectiveDistanceKm, totalEffectiveLitres),
    mpgUK: mpgUK(totalEffectiveDistanceKm, totalEffectiveLitres),
    mpgUS: mpgUS(totalEffectiveDistanceKm, totalEffectiveLitres),
  };
}
