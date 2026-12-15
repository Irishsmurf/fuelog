import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { getAdminDb } from '../firebase-admin.js';
import type { TokenIdentity } from '../auth.js';
import { hasScope } from '../auth.js';
import type { ServerLog } from '../types.js';
import { CURRENT_SCHEMA_VERSION, validateOdometerReading } from '../../../packages/core/src/index.js';

const BRAND_SCAN_PAGE = 200;
const MAX_BRAND_SCAN = 5000;

const UNAUTHORIZED = { content: [{ type: 'text' as const, text: 'Error: token does not have the required scope.' }], isError: true };
const textErr = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true });

async function ensureVehicleOwned(
  db: Firestore,
  userId: string,
  vehicleId: string,
): Promise<string | null> {
  const vehiclesCol = db.collection('vehicles');
  if (typeof vehiclesCol.doc !== 'function') return null;
  const vehicleDoc = await vehiclesCol.doc(vehicleId).get();
  if (!vehicleDoc.exists || vehicleDoc.data()?.userId !== userId) {
    return `Error: vehicle ${vehicleId} not found.`;
  }
  return null;
}

async function checkVehicleOdometer(
  db: Firestore,
  userId: string,
  vehicleId: string,
  atMs: number,
  odometerKm: number,
  excludeLogId?: string,
): Promise<string | null> {
  const logsSnap = await db.collection('fuelLogs')
    .where('userId', '==', userId)
    .where('vehicleId', '==', vehicleId)
    .get();
  const entries = logsSnap.docs.flatMap((d) => {
    const data = d.data();
    const at = data.timestamp?.toMillis?.() ?? data.timestamp?.toDate?.()?.getTime?.();
    if (typeof at !== 'number') return [];
    return [{
      id: d.id,
      at,
      ...(typeof data.odometerKm === 'number' ? { odometerKm: data.odometerKm } : {}),
    }];
  });
  const check = validateOdometerReading(entries, atMs, odometerKm, excludeLogId);
  if (check.ok) return null;
  return check.reason === 'not_above_previous'
    ? `Error: odometerKm (${odometerKm}) must be greater than previous reading (${check.bound}).`
    : `Error: odometerKm (${odometerKm}) must be less than next reading (${check.bound}).`;
}

export function registerFuelLogTools(server: McpServer, userId: string, identity: TokenIdentity) {
  server.registerTool('list_logs', {
    description: 'List fuel log entries with optional filters. Returns up to 100 entries by default.',
    inputSchema: {
      limit: z.number().min(1).max(500).optional().describe('Max entries to return (default 100)'),
      vehicleId: z.string().optional().describe('Filter by vehicle ID'),
      startDate: z.string().optional().describe('Filter from this date (ISO 8601, e.g. 2025-01-01)'),
      endDate: z.string().optional().describe('Filter to this date (ISO 8601, e.g. 2025-12-31)'),
      brand: z.string().optional().describe('Filter by fuel station brand (case-insensitive partial match)'),
    },
  }, async ({ limit = 100, vehicleId, startDate, endDate, brand }) => {
    if (!hasScope(identity, 'read:logs')) return UNAUTHORIZED;
    const db = getAdminDb();
    let q = db.collection('fuelLogs')
      .where('userId', '==', userId)
      .orderBy('timestamp', 'desc') as FirebaseFirestore.Query;

    if (vehicleId) q = q.where('vehicleId', '==', vehicleId);
    if (startDate) q = q.where('timestamp', '>=', Timestamp.fromDate(new Date(startDate)));
    if (endDate) q = q.where('timestamp', '<=', Timestamp.fromDate(new Date(endDate + 'T23:59:59Z')));

    // Brand is a case-insensitive substring match, which Firestore can't do,
    // so filter in memory — but page through results so the limit applies to
    // the *matching* logs rather than to the logs scanned.
    const needle = brand?.toLowerCase();
    const logs: (ServerLog & { id: string })[] = [];
    let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;
    let scanned = 0;
    while (logs.length < limit && scanned < MAX_BRAND_SCAN) {
      const page = needle ? BRAND_SCAN_PAGE : limit;
      const snapshot = await (cursor ? q.startAfter(cursor) : q).limit(page).get();
      for (const doc of snapshot.docs) {
        const log = { id: doc.id, ...doc.data() } as ServerLog & { id: string };
        if (!needle || log.brand?.toLowerCase().includes(needle)) logs.push(log);
        if (logs.length >= limit) break;
      }
      scanned += snapshot.docs.length;
      if (!needle || snapshot.docs.length < page) break;
      cursor = snapshot.docs[snapshot.docs.length - 1];
    }

    return { content: [{ type: 'text' as const, text: JSON.stringify(logs.map(l => ({ ...l, timestamp: l.timestamp?.toDate?.()?.toISOString() })), null, 2) }] };
  });

  server.registerTool('log_fuel', {
    description: 'Create a new fuel log entry. Costs should be in the user\'s home currency.',
    inputSchema: {
      brand: z.string().describe('Fuel station / brand name'),
      cost: z.number().positive().describe('Cost in home currency'),
      distanceKm: z.number().positive().describe('Distance driven since last fill-up in kilometres'),
      fuelAmountLiters: z.number().positive().describe('Fuel amount added in litres'),
      currency: z.string().optional().describe('Transaction currency code if different from home currency (e.g. GBP)'),
      originalCost: z.number().positive().optional().describe('Cost in transaction currency (if currency differs from home)'),
      exchangeRate: z.number().positive().optional().describe('Exchange rate: 1 transaction currency = X home currency'),
      vehicleId: z.string().min(1).optional().describe('Vehicle ID to associate this log with'),
      odometerKm: z.number().nonnegative().optional().describe('Vehicle odometer reading at fill-up in kilometres'),
      timestamp: z.string().optional().describe('ISO 8601 datetime for the entry (defaults to now)'),
      latitude: z.number().optional().describe('GPS latitude'),
      longitude: z.number().optional().describe('GPS longitude'),
      fillType: z.enum(['full', 'partial']).optional().describe("'full' (tank filled up) or 'partial'; efficiency is only exact between full fills"),
      missedPrevious: z.boolean().optional().describe('True if a fill-up before this one was not logged'),
    },
  }, async (args) => {
    if (!hasScope(identity, 'write:logs')) return UNAUTHORIZED;
    const db = getAdminDb();

    if (args.vehicleId !== undefined) {
      if (!args.vehicleId) return textErr('Error: vehicleId must not be empty.');
      const vehicleErr = await ensureVehicleOwned(db, userId, args.vehicleId);
      if (vehicleErr) return textErr(vehicleErr);
    }

    let ts: Timestamp;
    if (args.timestamp !== undefined) {
      const parsedDate = new Date(args.timestamp);
      if (Number.isNaN(parsedDate.getTime())) {
        return textErr('Error: invalid ISO 8601 timestamp.');
      }
      ts = Timestamp.fromDate(parsedDate);
    } else {
      ts = Timestamp.now();
    }
    if (args.odometerKm !== undefined && args.vehicleId) {
      const odoErr = await checkVehicleOdometer(db, userId, args.vehicleId, ts.toMillis(), args.odometerKm);
      if (odoErr) return textErr(odoErr);
    }

    let homeCurrency = 'EUR';
    const profilesCol = db.collection('userProfiles');
    if (typeof profilesCol.doc === 'function') {
      const profileDoc = await profilesCol.doc(userId).get();
      if (profileDoc.exists) {
        const raw = profileDoc.data()?.homeCurrency;
        homeCurrency = (typeof raw === 'string' ? raw.trim() : '') || 'EUR';
      }
    }

    const data = {
      userId,
      timestamp: ts,
      brand: args.brand,
      cost: args.cost,
      distanceKm: args.distanceKm,
      fuelAmountLiters: args.fuelAmountLiters,
      homeCurrency,
      ...(args.currency && { currency: args.currency }),
      ...(args.originalCost && { originalCost: args.originalCost }),
      ...(args.exchangeRate && { exchangeRate: args.exchangeRate }),
      ...(args.vehicleId && { vehicleId: args.vehicleId }),
      ...(args.odometerKm !== undefined && { odometerKm: args.odometerKm }),
      ...(args.latitude !== undefined && { latitude: args.latitude }),
      ...(args.longitude !== undefined && { longitude: args.longitude }),
      ...(args.fillType && { fillType: args.fillType }),
      ...(args.missedPrevious !== undefined && { missedPrevious: args.missedPrevious }),
      source: 'mcp',
      schemaVersion: CURRENT_SCHEMA_VERSION,
    };
    const ref = await db.collection('fuelLogs').add(data);
    return { content: [{ type: 'text' as const, text: `Fuel log created with ID: ${ref.id}` }] };
  });

  server.registerTool('edit_fuel_log', {
    description: 'Update fields of an existing fuel log entry.',
    inputSchema: {
      logId: z.string().describe('The ID of the log entry to update'),
      brand: z.string().optional(),
      cost: z.number().positive().optional(),
      distanceKm: z.number().positive().optional(),
      fuelAmountLiters: z.number().positive().optional(),
      currency: z.string().optional(),
      originalCost: z.number().positive().optional(),
      exchangeRate: z.number().positive().optional(),
      vehicleId: z.string().min(1).optional(),
      odometerKm: z.number().nonnegative().optional(),
      fillType: z.enum(['full', 'partial']).optional(),
      missedPrevious: z.boolean().optional(),
    },
  }, async ({ logId, ...updates }) => {
    if (!hasScope(identity, 'write:logs')) return UNAUTHORIZED;
    const db = getAdminDb();
    const docRef = db.collection('fuelLogs').doc(logId);
    const doc = await docRef.get();
    if (!doc.exists || doc.data()?.userId !== userId) {
      return textErr(`Error: log ${logId} not found.`);
    }

    if (updates.vehicleId !== undefined) {
      if (!updates.vehicleId) return textErr('Error: vehicleId must not be empty.');
      const vehicleErr = await ensureVehicleOwned(db, userId, updates.vehicleId);
      if (vehicleErr) return textErr(vehicleErr);
    }

    const existing = doc.data()!;
    const effectiveVehicleId = (updates.vehicleId ?? existing.vehicleId) as string | undefined;
    const effectiveOdometerKm = updates.odometerKm !== undefined
      ? updates.odometerKm
      : (existing.odometerKm as number | undefined);
    const atMs = existing.timestamp?.toMillis?.() ?? existing.timestamp?.toDate?.()?.getTime?.();
    if (
      (updates.odometerKm !== undefined || updates.vehicleId !== undefined)
      && effectiveOdometerKm !== undefined
      && effectiveVehicleId
      && typeof atMs === 'number'
    ) {
      const odoErr = await checkVehicleOdometer(db, userId, effectiveVehicleId, atMs, effectiveOdometerKm, logId);
      if (odoErr) return textErr(odoErr);
    }

    const filtered = Object.fromEntries(Object.entries(updates).filter(([, v]) => v !== undefined));
    if (Object.keys(filtered).length === 0) {
      return textErr('Error: no updatable fields provided.');
    }
    await docRef.update(filtered);
    return { content: [{ type: 'text' as const, text: `Log ${logId} updated successfully.` }] };
  });

  server.registerTool('delete_fuel_log', {
    description: 'Permanently delete a fuel log entry. This cannot be undone.',
    inputSchema: {
      logId: z.string().describe('The ID of the log entry to delete'),
      confirm: z.literal(true).describe('Must be true to confirm deletion'),
    },
  }, async ({ logId }) => {
    if (!hasScope(identity, 'write:logs')) return UNAUTHORIZED;
    const db = getAdminDb();
    const docRef = db.collection('fuelLogs').doc(logId);
    const doc = await docRef.get();
    if (!doc.exists || doc.data()?.userId !== userId) {
      return { content: [{ type: 'text' as const, text: `Error: log ${logId} not found.` }], isError: true };
    }
    await docRef.delete();
    return { content: [{ type: 'text' as const, text: `Log ${logId} deleted successfully.` }] };
  });
}
