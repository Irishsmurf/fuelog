import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  doc, getDoc, setDoc, updateDoc, deleteDoc, deleteField, Timestamp, increment,
} from 'firebase/firestore';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';

const ALICE = 'alice';
const BOB = 'bob';
const HASH = 'a'.repeat(64);

let env: RulesTestEnvironment;

const asUser = (uid: string) => env.authenticatedContext(uid).firestore();
const anon = () => env.unauthenticatedContext().firestore();

/** Seed documents bypassing the rules. */
async function seed(path: string, data: Record<string, unknown>) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), path), data);
  });
}

const validLog = (userId: string) => ({
  userId,
  vehicleId: 'v1',
  timestamp: Timestamp.now(),
  brand: 'Circle K',
  cost: 60,
  distanceKm: 500,
  fuelAmountLiters: 40,
});

const validToken = (userId: string) => ({
  userId,
  name: 'laptop',
  tokenHash: HASH,
  tokenPrefix: 'flog_abcd',
  scopes: ['read:logs'],
  createdAt: Timestamp.now(),
  lastUsedAt: null,
  isRevoked: false,
  expiresAt: null,
});

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-fuelog-rules',
    firestore: {
      rules: readFileSync(resolve(__dirname, '../firestore.rules'), 'utf8'),
    },
  });
});

afterAll(async () => {
  await env?.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
});

describe('apiTokens', () => {
  it('lets a user create a well-formed token for themselves', async () => {
    await assertSucceeds(setDoc(doc(asUser(ALICE), 'apiTokens/t1'), validToken(ALICE)));
  });

  it('rejects creating a token for someone else', async () => {
    await assertFails(setDoc(doc(asUser(ALICE), 'apiTokens/t1'), validToken(BOB)));
  });

  it('rejects unknown scopes on create', async () => {
    await assertFails(setDoc(doc(asUser(ALICE), 'apiTokens/t1'), {
      ...validToken(ALICE), scopes: ['read:logs', 'admin'],
    }));
  });

  it('rejects creating an already-revoked or malformed token', async () => {
    await assertFails(setDoc(doc(asUser(ALICE), 'apiTokens/t1'), { ...validToken(ALICE), tokenHash: 'short' }));
    await assertFails(setDoc(doc(asUser(ALICE), 'apiTokens/t2'), { ...validToken(ALICE), isRevoked: true }));
  });

  it('blocks re-assigning a token to another user (account takeover)', async () => {
    await seed('apiTokens/t1', validToken(ALICE));
    await assertFails(updateDoc(doc(asUser(ALICE), 'apiTokens/t1'), { userId: BOB }));
  });

  it('blocks widening scopes, swapping the hash, or un-revoking', async () => {
    await seed('apiTokens/t1', validToken(ALICE));
    await seed('apiTokens/t2', { ...validToken(ALICE), isRevoked: true });
    const db = asUser(ALICE);
    await assertFails(updateDoc(doc(db, 'apiTokens/t1'), { scopes: ['read:logs', 'write:logs'] }));
    await assertFails(updateDoc(doc(db, 'apiTokens/t1'), { tokenHash: 'b'.repeat(64) }));
    await assertFails(updateDoc(doc(db, 'apiTokens/t1'), { expiresAt: null, isRevoked: true, name: 'x' }));
    await assertFails(updateDoc(doc(db, 'apiTokens/t2'), { isRevoked: false }));
  });

  it('allows the owner to revoke', async () => {
    await seed('apiTokens/t1', validToken(ALICE));
    await assertSucceeds(updateDoc(doc(asUser(ALICE), 'apiTokens/t1'), { isRevoked: true }));
  });

  it("hides and protects other users' tokens", async () => {
    await seed('apiTokens/t1', validToken(ALICE));
    const db = asUser(BOB);
    await assertFails(getDoc(doc(db, 'apiTokens/t1')));
    await assertFails(updateDoc(doc(db, 'apiTokens/t1'), { isRevoked: true }));
    await assertFails(deleteDoc(doc(db, 'apiTokens/t1')));
  });
});

describe('fuelLogs', () => {
  it('lets a user create, read, edit and delete their own log', async () => {
    const db = asUser(ALICE);
    await assertSucceeds(setDoc(doc(db, 'fuelLogs/l1'), validLog(ALICE)));
    await assertSucceeds(getDoc(doc(db, 'fuelLogs/l1')));
    await assertSucceeds(updateDoc(doc(db, 'fuelLogs/l1'), { cost: 65, odometerKm: 12000 }));
    await assertSucceeds(deleteDoc(doc(db, 'fuelLogs/l1')));
  });

  it('rejects creating a log for another user', async () => {
    await assertFails(setDoc(doc(asUser(ALICE), 'fuelLogs/l1'), validLog(BOB)));
  });

  it('blocks moving a log into another account', async () => {
    await seed('fuelLogs/l1', validLog(ALICE));
    await assertFails(updateDoc(doc(asUser(ALICE), 'fuelLogs/l1'), { userId: BOB }));
  });

  it('rejects wrongly-typed or missing core fields', async () => {
    const db = asUser(ALICE);
    await assertFails(setDoc(doc(db, 'fuelLogs/l1'), { ...validLog(ALICE), cost: '60' }));
    const noDistance: Partial<ReturnType<typeof validLog>> = validLog(ALICE);
    delete noDistance.distanceKm;
    await assertFails(setDoc(doc(db, 'fuelLogs/l2'), noDistance));
    await assertFails(setDoc(doc(db, 'fuelLogs/l3'), { ...validLog(ALICE), timestamp: '2026-01-01' }));
    await seed('fuelLogs/l4', validLog(ALICE));
    await assertFails(updateDoc(doc(db, 'fuelLogs/l4'), { odometerKm: 'lots' }));
  });

  it('accepts the v2 source/schemaVersion fields and rejects bad values', async () => {
    const db = asUser(ALICE);
    await assertSucceeds(setDoc(doc(db, 'fuelLogs/v2'), { ...validLog(ALICE), source: 'app', schemaVersion: 2 }));
    await assertFails(setDoc(doc(db, 'fuelLogs/v2bad'), { ...validLog(ALICE), source: 'scraper' }));
    await assertFails(setDoc(doc(db, 'fuelLogs/v2bad2'), { ...validLog(ALICE), schemaVersion: '2' }));
    await assertSucceeds(setDoc(doc(db, 'fuelLogs/v2fill'), { ...validLog(ALICE), fillType: 'partial', missedPrevious: true }));
    await assertFails(setDoc(doc(db, 'fuelLogs/v2bad3'), { ...validLog(ALICE), fillType: 'half' }));
    await assertFails(setDoc(doc(db, 'fuelLogs/v2bad4'), { ...validLog(ALICE), missedPrevious: 'yes' }));
  });

  it('keeps legacy logs (missing optional fields) editable', async () => {
    await seed('fuelLogs/legacy', {
      userId: ALICE, timestamp: Timestamp.now(), brand: 'Esso', cost: 50, distanceKm: 400, fuelAmountLiters: 35,
    });
    await assertSucceeds(updateDoc(doc(asUser(ALICE), 'fuelLogs/legacy'), { stationId: 'node_123' }));
  });

  it("denies access to other users' logs and to anonymous users", async () => {
    await seed('fuelLogs/l1', validLog(ALICE));
    await assertFails(getDoc(doc(asUser(BOB), 'fuelLogs/l1')));
    await assertFails(updateDoc(doc(asUser(BOB), 'fuelLogs/l1'), { cost: 1 }));
    await assertFails(deleteDoc(doc(asUser(BOB), 'fuelLogs/l1')));
    await assertFails(getDoc(doc(anon(), 'fuelLogs/l1')));
  });

  it('enforces numeric bounds and optional string fields on fuelLogs', async () => {
    const db = asUser(ALICE);
    await assertFails(setDoc(doc(db, 'fuelLogs/zeroCost'), { ...validLog(ALICE), cost: 0 }));
    await assertFails(setDoc(doc(db, 'fuelLogs/negDist'), { ...validLog(ALICE), distanceKm: -1 }));
    await assertFails(setDoc(doc(db, 'fuelLogs/zeroFuel'), { ...validLog(ALICE), fuelAmountLiters: 0 }));
    await assertFails(setDoc(doc(db, 'fuelLogs/negOdo'), { ...validLog(ALICE), odometerKm: -1 }));
    await assertFails(setDoc(doc(db, 'fuelLogs/zeroOrig'), { ...validLog(ALICE), originalCost: 0 }));
    await assertFails(setDoc(doc(db, 'fuelLogs/zeroRate'), { ...validLog(ALICE), exchangeRate: 0 }));
    await assertFails(setDoc(doc(db, 'fuelLogs/badLat'), { ...validLog(ALICE), latitude: 90.1 }));
    await assertFails(setDoc(doc(db, 'fuelLogs/badLon'), { ...validLog(ALICE), longitude: -180.1 }));
    await assertFails(setDoc(doc(db, 'fuelLogs/badHomeCur'), { ...validLog(ALICE), homeCurrency: 123 }));
    await assertFails(setDoc(doc(db, 'fuelLogs/badThumb'), { ...validLog(ALICE), receiptThumbUrl: 123 }));

    await assertSucceeds(setDoc(doc(db, 'fuelLogs/okBounds'), {
      ...validLog(ALICE),
      distanceKm: 0,
      odometerKm: 0,
      originalCost: 1,
      exchangeRate: 1,
      latitude: -90,
      longitude: 180,
      homeCurrency: 'EUR',
      receiptThumbUrl: 'https://example.com/thumb.webp',
    }));
    await assertSucceeds(updateDoc(doc(db, 'fuelLogs/okBounds'), { cost: 0 }));
    await assertFails(updateDoc(doc(db, 'fuelLogs/okBounds'), { cost: -0.01 }));
  });

  it('validates purpose on fuelLogs create, update, and deleteField clearing', async () => {
    const db = asUser(ALICE);
    for (const purpose of ['personal', 'business', 'commute'] as const) {
      await assertSucceeds(setDoc(doc(db, `fuelLogs/p_${purpose}`), { ...validLog(ALICE), purpose }));
    }
    await assertSucceeds(updateDoc(doc(db, 'fuelLogs/p_personal'), { purpose: 'business' }));
    await assertSucceeds(updateDoc(doc(db, 'fuelLogs/p_personal'), { purpose: deleteField() }));

    await assertFails(setDoc(doc(db, 'fuelLogs/p_bad1'), { ...validLog(ALICE), purpose: 'vacation' }));
    await assertFails(setDoc(doc(db, 'fuelLogs/p_bad2'), { ...validLog(ALICE), purpose: 123 }));
    await assertFails(setDoc(doc(db, 'fuelLogs/p_bad3'), { ...validLog(ALICE), purpose: null }));

    await seed('fuelLogs/p_seed', validLog(ALICE));
    await assertFails(updateDoc(doc(db, 'fuelLogs/p_seed'), { purpose: 'vacation' }));
    await assertFails(updateDoc(doc(db, 'fuelLogs/p_seed'), { purpose: 123 }));
    await assertFails(updateDoc(doc(db, 'fuelLogs/p_seed'), { purpose: null }));
  });
});

describe('userProfiles', () => {
  it('validates efficiencyUnit and distanceUnit on create and update', async () => {
    const db = asUser(ALICE);
    await assertSucceeds(setDoc(doc(db, `userProfiles/${ALICE}`), {
      homeCurrency: 'EUR',
      efficiencyUnit: 'mpg_us',
      distanceUnit: 'mi',
    }));
    await assertSucceeds(updateDoc(doc(db, `userProfiles/${ALICE}`), {
      efficiencyUnit: 'L/100km',
      distanceUnit: 'km',
    }));
    await assertFails(updateDoc(doc(db, `userProfiles/${ALICE}`), { efficiencyUnit: 'furlongs' }));
    await assertFails(updateDoc(doc(db, `userProfiles/${ALICE}`), { distanceUnit: 'yards' }));
    await assertFails(setDoc(doc(asUser(BOB), `userProfiles/${ALICE}`), { homeCurrency: 'EUR' }));
  });

  it('validates priceDropAlertsEnabled and priceDropThresholdPct on create and update', async () => {
    const db = asUser(ALICE);
    await assertSucceeds(setDoc(doc(db, `userProfiles/${ALICE}`), {
      homeCurrency: 'EUR',
      priceDropAlertsEnabled: true,
      priceDropThresholdPct: 5,
    }));

    for (const threshold of [1, 3, 5, 10, 50]) {
      await assertSucceeds(updateDoc(doc(db, `userProfiles/${ALICE}`), {
        priceDropAlertsEnabled: threshold !== 50,
        priceDropThresholdPct: threshold,
      }));
    }

    await assertSucceeds(updateDoc(doc(db, `userProfiles/${ALICE}`), {
      priceDropAlertsEnabled: false,
      priceDropThresholdPct: deleteField(),
    }));

    // Invalid types for priceDropAlertsEnabled on update and create
    await assertFails(updateDoc(doc(db, `userProfiles/${ALICE}`), { priceDropAlertsEnabled: 'true' }));
    await assertFails(updateDoc(doc(db, `userProfiles/${ALICE}`), { priceDropAlertsEnabled: 1 }));
    await assertFails(updateDoc(doc(db, `userProfiles/${ALICE}`), { priceDropAlertsEnabled: null }));
    await assertFails(setDoc(doc(asUser(BOB), `userProfiles/${BOB}`), { priceDropAlertsEnabled: 'true' }));
    await assertFails(setDoc(doc(asUser(BOB), `userProfiles/${BOB}`), { priceDropAlertsEnabled: 1 }));

    // Invalid/out-of-range priceDropThresholdPct on update and create
    for (const bad of [0, -5, 51, '5', null]) {
      await assertFails(updateDoc(doc(db, `userProfiles/${ALICE}`), { priceDropThresholdPct: bad }));
      await assertFails(setDoc(doc(asUser(BOB), `userProfiles/${BOB}`), { priceDropThresholdPct: bad }));
    }
  });
});

describe('vehicles', () => {
  const vehicle = (userId: string) => ({ userId, name: 'Corolla', make: 'Toyota', isDefault: true, isArchived: false });

  it('lets the owner manage their vehicle', async () => {
    const db = asUser(ALICE);
    await assertSucceeds(setDoc(doc(db, 'vehicles/v1'), vehicle(ALICE)));
    await assertSucceeds(updateDoc(doc(db, 'vehicles/v1'), { isDefault: false }));
  });

  it('blocks transferring a vehicle to another user', async () => {
    await seed('vehicles/v1', vehicle(ALICE));
    await assertFails(updateDoc(doc(asUser(ALICE), 'vehicles/v1'), { userId: BOB }));
  });

  it("denies access to other users' vehicles", async () => {
    await seed('vehicles/v1', vehicle(ALICE));
    await assertFails(getDoc(doc(asUser(BOB), 'vehicles/v1')));
    await assertFails(updateDoc(doc(asUser(BOB), 'vehicles/v1'), { name: 'mine' }));
  });
});

describe('stations', () => {
  const station = { osmId: 'node/1', name: 'Circle K', brand: 'Circle K', latitude: 53.3, longitude: -6.2, address: '', logCount: 0, avgPrice: 0 };

  it('allows creating a station with zeroed stats', async () => {
    await assertSucceeds(setDoc(doc(asUser(ALICE), 'stations/node_1'), station));
  });

  it('rejects creating a station with pre-seeded stats', async () => {
    await assertFails(setDoc(doc(asUser(ALICE), 'stations/node_1'), { ...station, logCount: 50, avgPrice: 0.5 }));
  });

  it('rejects every client update — stats are server-owned', async () => {
    await seed('stations/node_1', { ...station, logCount: 2, avgPrice: 1.7, lastPrice: 1.7 });
    const db = asUser(ALICE);
    // Even the update the old client used to make is now rejected.
    const newAvg = (1.7 * 2 + 1.8) / 3;
    await assertFails(updateDoc(doc(db, 'stations/node_1'), { logCount: increment(1), avgPrice: newAvg, lastPrice: 1.8 }));
    await assertFails(updateDoc(doc(db, 'stations/node_1'), { priceStats: { EUR: { count: 99 } } }));
    await assertFails(updateDoc(doc(db, 'stations/node_1'), { name: 'Hijacked' }));
  });

  it('rejects creating a station with server-owned priceStats', async () => {
    await assertFails(setDoc(doc(asUser(ALICE), 'stations/node_1'), { ...station, priceStats: { EUR: { count: 5 } } }));
  });

  it('requires sign-in to read', async () => {
    await seed('stations/node_1', station);
    await assertFails(getDoc(doc(anon(), 'stations/node_1')));
    await assertSucceeds(getDoc(doc(asUser(BOB), 'stations/node_1')));
  });
});

describe('server-only collections', () => {
  it('denies all client access to budgetAlerts, testNotifications and usageQuotas', async () => {
    const db = asUser(ALICE);
    await assertFails(setDoc(doc(db, `budgetAlerts/${ALICE}_2026-11`), { userId: ALICE }));
    await assertFails(getDoc(doc(db, `budgetAlerts/${ALICE}_2026-11`)));
    await assertFails(setDoc(doc(db, 'testNotifications/n1'), { userId: ALICE }));
    await assertFails(setDoc(doc(db, `usageQuotas/${ALICE}_receipt_2026-11-16`), { uid: ALICE, count: 0 }));
    await assertFails(getDoc(doc(db, `usageQuotas/${ALICE}_receipt_2026-11-16`)));
  });

  it('denies all client access to priceDropAlerts', async () => {
    const alertPath = `priceDropAlerts/${ALICE}_node_1`;
    await seed(alertPath, { userId: ALICE, stationId: 'node_1', dropPct: 6 });

    const db = asUser(ALICE);
    await assertFails(getDoc(doc(db, alertPath)));
    await assertFails(setDoc(doc(db, `priceDropAlerts/${ALICE}_node_2`), { userId: ALICE, stationId: 'node_2' }));
    await assertFails(updateDoc(doc(db, alertPath), { dropPct: 10 }));
    await assertFails(deleteDoc(doc(db, alertPath)));
  });
});

describe('maintenanceLogs', () => {
  const validMaintenance = (userId: string) => ({
    userId,
    vehicleId: 'v1',
    title: 'Annual oil change',
    category: 'oil_change',
    cost: 89.5,
    timestamp: Timestamp.now(),
  });

  it('lets the owner create, read, update (with optional reminder fields), and delete', async () => {
    const db = asUser(ALICE);
    await assertSucceeds(setDoc(doc(db, 'maintenanceLogs/m1'), validMaintenance(ALICE)));
    await assertSucceeds(getDoc(doc(db, 'maintenanceLogs/m1')));
    await assertSucceeds(updateDoc(doc(db, 'maintenanceLogs/m1'), {
      cost: 0,
      odometerKm: 50000,
      nextDueOdometerKm: 60000,
      nextDueDate: Timestamp.fromMillis(Date.now() + 86_400_000),
      provider: 'Main Street Garage',
      notes: 'Synthetic 5W-30',
      source: 'app',
      schemaVersion: 2,
    }));
    await assertSucceeds(deleteDoc(doc(db, 'maintenanceLogs/m1')));
  });

  it('denies unauthenticated read and write access', async () => {
    await seed('maintenanceLogs/m1', validMaintenance(ALICE));
    const db = anon();
    await assertFails(getDoc(doc(db, 'maintenanceLogs/m1')));
    await assertFails(setDoc(doc(db, 'maintenanceLogs/m2'), validMaintenance(ALICE)));
    await assertFails(updateDoc(doc(db, 'maintenanceLogs/m1'), { cost: 10 }));
    await assertFails(deleteDoc(doc(db, 'maintenanceLogs/m1')));
  });

  it('rejects creating with wrong userId and blocks cross-user access and ownership reassignment', async () => {
    await assertFails(setDoc(doc(asUser(ALICE), 'maintenanceLogs/m1'), validMaintenance(BOB)));

    await seed('maintenanceLogs/m1', validMaintenance(ALICE));
    const bobDb = asUser(BOB);
    await assertFails(getDoc(doc(bobDb, 'maintenanceLogs/m1')));
    await assertFails(updateDoc(doc(bobDb, 'maintenanceLogs/m1'), { cost: 1 }));
    await assertFails(deleteDoc(doc(bobDb, 'maintenanceLogs/m1')));

    await assertFails(updateDoc(doc(asUser(ALICE), 'maintenanceLogs/m1'), { userId: BOB }));
  });

  it('rejects negative numeric bounds on create and update', async () => {
    const db = asUser(ALICE);
    await assertFails(setDoc(doc(db, 'maintenanceLogs/negCost'), { ...validMaintenance(ALICE), cost: -0.01 }));
    await assertFails(setDoc(doc(db, 'maintenanceLogs/negOdo'), { ...validMaintenance(ALICE), odometerKm: -1 }));
    await assertFails(setDoc(doc(db, 'maintenanceLogs/negDueOdo'), { ...validMaintenance(ALICE), nextDueOdometerKm: -1 }));
    await assertFails(setDoc(doc(db, 'maintenanceLogs/negOrigCost'), { ...validMaintenance(ALICE), originalCost: -1 }));
    await assertFails(setDoc(doc(db, 'maintenanceLogs/zeroRate'), { ...validMaintenance(ALICE), exchangeRate: 0 }));

    await seed('maintenanceLogs/m1', validMaintenance(ALICE));
    await assertFails(updateDoc(doc(db, 'maintenanceLogs/m1'), { cost: -5 }));
    await assertFails(updateDoc(doc(db, 'maintenanceLogs/m1'), { odometerKm: -10 }));
    await assertFails(updateDoc(doc(db, 'maintenanceLogs/m1'), { nextDueOdometerKm: -10 }));
  });

  it('rejects invalid category, empty title/vehicleId, missing timestamp on create, and non-Timestamp nextDueDate', async () => {
    const db = asUser(ALICE);
    await assertFails(setDoc(doc(db, 'maintenanceLogs/badCat'), { ...validMaintenance(ALICE), category: 'magic' }));
    await assertFails(setDoc(doc(db, 'maintenanceLogs/emptyTitle'), { ...validMaintenance(ALICE), title: '' }));
    await assertFails(setDoc(doc(db, 'maintenanceLogs/longTitle'), { ...validMaintenance(ALICE), title: 'a'.repeat(201) }));
    await assertFails(setDoc(doc(db, 'maintenanceLogs/emptyVeh'), { ...validMaintenance(ALICE), vehicleId: '' }));
    await assertFails(setDoc(doc(db, 'maintenanceLogs/badNextDate'), { ...validMaintenance(ALICE), nextDueDate: '2027-01-01' }));
    await assertFails(setDoc(doc(db, 'maintenanceLogs/badSource'), { ...validMaintenance(ALICE), source: 'scraper' }));

    const noTimestamp: Partial<ReturnType<typeof validMaintenance>> = validMaintenance(ALICE);
    delete noTimestamp.timestamp;
    await assertFails(setDoc(doc(db, 'maintenanceLogs/noTs'), noTimestamp));

    await seed('maintenanceLogs/m1', validMaintenance(ALICE));
    await assertFails(updateDoc(doc(db, 'maintenanceLogs/m1'), { nextDueDate: '2027-01-01' }));
    await assertFails(updateDoc(doc(db, 'maintenanceLogs/m1'), { category: 'magic' }));
  });

  it('enforces vehicleId/provider/notes length caps and prevents deleting timestamp on update', async () => {
    const db = asUser(ALICE);
    await assertFails(setDoc(doc(db, 'maintenanceLogs/longVeh'), { ...validMaintenance(ALICE), vehicleId: 'v'.repeat(129) }));
    await assertFails(setDoc(doc(db, 'maintenanceLogs/longProvider'), { ...validMaintenance(ALICE), provider: 'p'.repeat(201) }));
    await assertFails(setDoc(doc(db, 'maintenanceLogs/badProvider'), { ...validMaintenance(ALICE), provider: 123 }));
    await assertFails(setDoc(doc(db, 'maintenanceLogs/longNotes'), { ...validMaintenance(ALICE), notes: 'n'.repeat(2001) }));
    await assertFails(setDoc(doc(db, 'maintenanceLogs/badNotes'), { ...validMaintenance(ALICE), notes: 123 }));

    await assertSucceeds(setDoc(doc(db, 'maintenanceLogs/maxBounds'), {
      ...validMaintenance(ALICE),
      vehicleId: 'v'.repeat(128),
      provider: 'p'.repeat(200),
      notes: 'n'.repeat(2000),
    }));

    await seed('maintenanceLogs/m1', validMaintenance(ALICE));
    await assertFails(updateDoc(doc(db, 'maintenanceLogs/m1'), { vehicleId: 'v'.repeat(129) }));
    await assertFails(updateDoc(doc(db, 'maintenanceLogs/m1'), { provider: 'p'.repeat(201) }));
    await assertFails(updateDoc(doc(db, 'maintenanceLogs/m1'), { notes: 'n'.repeat(2001) }));
    await assertFails(updateDoc(doc(db, 'maintenanceLogs/m1'), { timestamp: deleteField() }));
  });

  it('validates purpose on maintenanceLogs create, update, and deleteField clearing', async () => {
    const db = asUser(ALICE);
    for (const purpose of ['personal', 'business', 'commute'] as const) {
      await assertSucceeds(setDoc(doc(db, `maintenanceLogs/mp_${purpose}`), { ...validMaintenance(ALICE), purpose }));
    }
    await assertSucceeds(updateDoc(doc(db, 'maintenanceLogs/mp_personal'), { purpose: 'commute' }));
    await assertSucceeds(updateDoc(doc(db, 'maintenanceLogs/mp_personal'), { purpose: deleteField() }));

    await assertFails(setDoc(doc(db, 'maintenanceLogs/mp_bad1'), { ...validMaintenance(ALICE), purpose: 'vacation' }));
    await assertFails(setDoc(doc(db, 'maintenanceLogs/mp_bad2'), { ...validMaintenance(ALICE), purpose: 123 }));
    await assertFails(setDoc(doc(db, 'maintenanceLogs/mp_bad3'), { ...validMaintenance(ALICE), purpose: null }));

    await seed('maintenanceLogs/mp_seed', validMaintenance(ALICE));
    await assertFails(updateDoc(doc(db, 'maintenanceLogs/mp_seed'), { purpose: 'vacation' }));
    await assertFails(updateDoc(doc(db, 'maintenanceLogs/mp_seed'), { purpose: 123 }));
    await assertFails(updateDoc(doc(db, 'maintenanceLogs/mp_seed'), { purpose: null }));
  });

  it('validates upkeep/accessories categories, location, providerUrl, and deleteField clearing', async () => {
    const db = asUser(ALICE);
    const mapsUrl = "https://www.google.com/maps/place/Hamilton's+Auto+Electrics+Ltd/data=!4m2!3m1!19sChIJ80Qk4R8MZ0gR1-0WSKZN4A4";
    await assertSucceeds(setDoc(doc(db, 'maintenanceLogs/mu_1'), {
      ...validMaintenance(ALICE),
      category: 'upkeep',
      location: 'Kimmage, Dublin',
      providerUrl: mapsUrl,
    }));
    await assertSucceeds(setDoc(doc(db, 'maintenanceLogs/ma_1'), {
      ...validMaintenance(ALICE),
      category: 'accessories',
    }));
    await assertSucceeds(updateDoc(doc(db, 'maintenanceLogs/mu_1'), {
      location: 'North Circular Road',
      providerUrl: 'http://example.com/service',
    }));
    await assertSucceeds(updateDoc(doc(db, 'maintenanceLogs/mu_1'), {
      location: deleteField(),
      providerUrl: deleteField(),
    }));

    // Reject invalid location / providerUrl on create
    await assertFails(setDoc(doc(db, 'maintenanceLogs/bad_loc_len'), { ...validMaintenance(ALICE), location: 'l'.repeat(201) }));
    await assertFails(setDoc(doc(db, 'maintenanceLogs/bad_loc_type'), { ...validMaintenance(ALICE), location: 123 }));
    await assertFails(setDoc(doc(db, 'maintenanceLogs/bad_url_len'), { ...validMaintenance(ALICE), providerUrl: `https://example.com/${'u'.repeat(990)}` }));
    await assertFails(setDoc(doc(db, 'maintenanceLogs/bad_url_js'), { ...validMaintenance(ALICE), providerUrl: 'javascript:alert(1)' }));
    await assertFails(setDoc(doc(db, 'maintenanceLogs/bad_url_space'), { ...validMaintenance(ALICE), providerUrl: 'https://example.com/has space' }));
    await assertFails(setDoc(doc(db, 'maintenanceLogs/bad_url_type'), { ...validMaintenance(ALICE), providerUrl: 42 }));

    // Reject invalid location / providerUrl on update
    await assertFails(updateDoc(doc(db, 'maintenanceLogs/mu_1'), { location: 'l'.repeat(201) }));
    await assertFails(updateDoc(doc(db, 'maintenanceLogs/mu_1'), { location: 123 }));
    await assertFails(updateDoc(doc(db, 'maintenanceLogs/mu_1'), { providerUrl: 'javascript:alert(1)' }));
    await assertFails(updateDoc(doc(db, 'maintenanceLogs/mu_1'), { providerUrl: 'https://example.com/has space' }));
  });
});
