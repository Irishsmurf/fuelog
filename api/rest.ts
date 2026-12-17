import type { IncomingMessage, ServerResponse } from 'http';
import { URL } from 'url';
import { validateToken, hasScope } from '../src/mcp/auth.js';
import { getAdminDb } from '../src/mcp/firebase-admin.js';
import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { log } from './_logger.js';
// Relative import (not '@fuelog/core'): Vercel compiles api/ itself and is
// known to follow relative .ts imports; server code moves to Functions in step 3.
import {
  aggregateIntervalEfficiency, computeDriverInsights, evaluateMaintenanceReminders,
  formatExpenseCsv, pricePerLitre, validateOdometerReading, CURRENT_SCHEMA_VERSION,
  DISTANCE_UNITS,
} from '../packages/core/src/index.js';
import { fetchTaxYearExpenseSummary } from '../src/mcp/expensesData.js';
import {
  fetchStationsForLogs, readProfilePrefs, toInsightLogs, toInsightVehicles,
} from '../src/mcp/insightsData.js';
import {
  definedOnly, fetchLatestOdometerByVehicle, fetchMaintenanceRecords,
  fetchUserHomeCurrency, formatIsoTimestamp, isValidDocId, matchesExpensePurpose,
  parseOptionalTimestamp, queryWithMemoryFilter, verifyVehicleOwned,
} from '../src/mcp/maintenanceData.js';
import type { ServerLog, ServerVehicle } from '../src/mcp/types.js';
import { z } from 'zod';
import {
  expensePurposeFilter, expenseSummaryPurposeFilter, formatIssues, isoDateString,
  logCreateSchema, logUpdateSchema, maintenanceCreateSchema, maintenanceUpdateSchema,
  parseLimit, vehicleCreateSchema, vehicleUpdateSchema,
} from './_schemas.js';

function extractBearerToken(req: IncomingMessage): string | null {
  const auth = req.headers['authorization'];
  if (!auth || !auth.startsWith('Bearer ')) return null;
  return auth.slice(7).trim();
}

/**
 * Reads the request body stream and parses it as JSON.
 * @param req The incoming HTTP request.
 * @returns A promise that resolves to the parsed JSON object, or throws an error on invalid JSON.
 */
async function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let body = '';

    // Explicitly handle string conversion on incoming chunks
    req.on('data', chunk => {
      body += chunk.toString();
    });

    req.on('end', () => {
      if (!body) {
        return resolve({});
      }
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

type ParseResult<T> = { ok: true; data: T } | { ok: false; status: number; error: string };

/** Reads the request body and validates it against a schema. */
async function readValidBody<S extends z.ZodType>(req: IncomingMessage, schema: S): Promise<ParseResult<z.output<S>>> {
  let raw: unknown;
  try {
    raw = await readBody(req);
  } catch (e: unknown) {
    return { ok: false, status: 400, error: (e as Error).message };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, status: 400, error: formatIssues(parsed.error) };
  return { ok: true, data: parsed.data };
}

async function verifyVehicleOwnership(
  db: Firestore,
  userId: string,
  vehicleId: string,
): Promise<string | null> {
  const owned = await verifyVehicleOwned(db, userId, vehicleId);
  if (!owned) {
    return 'Invalid vehicleId: vehicle not found or not owned by user';
  }
  return null;
}

function validateIdParam(id: string, res: ServerResponse): boolean {
  if (!id) {
    sendResponse(res, 400, { error: 'Missing id parameter' });
    return false;
  }
  if (!isValidDocId(id)) {
    sendResponse(res, 400, { error: 'Invalid id parameter' });
    return false;
  }
  return true;
}

async function checkOdometerOrder(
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
    ? `odometerKm (${odometerKm}) must be greater than previous reading (${check.bound})`
    : `odometerKm (${odometerKm}) must be less than next reading (${check.bound})`;
}

const expenseFormatSchema = z.enum(['json', 'csv']);
const expenseDistanceUnitSchema = z.enum(DISTANCE_UNITS);

function parseOptionalQueryEnum<T extends string>(
  raw: string | null,
  schema: z.ZodType<T>,
  label: string,
): { ok: true; value: T | undefined } | { ok: false; error: string } {
  if (raw === null || raw === '') return { ok: true, value: undefined };
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: `Invalid ${label} parameter` };
  return { ok: true, value: parsed.data };
}

function serializeFuelLogDoc(id: string, data: Record<string, unknown>): Record<string, unknown> {
  const timestamp = formatIsoTimestamp(data.timestamp);
  const result: Record<string, unknown> = {
    id,
    ...data,
  };
  if (timestamp !== undefined) {
    result.timestamp = timestamp;
  } else {
    delete result.timestamp;
  }
  if (result.purpose == null) {
    delete result.purpose;
  }
  return result;
}

function sendResponse(res: ServerResponse, statusCode: number, data: unknown) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

function handleCors(req: IncomingMessage, res: ServerResponse): boolean {
  const allowedOrigin = process.env.CORS_ORIGIN || 'https://fuel.paddez.com';
  res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, DELETE, PUT, PATCH, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return true; // CORS handled, exit early
  }
  return false;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const startMs = Date.now();
  if (handleCors(req, res)) return;

  // Authenticate
  const rawToken = extractBearerToken(req);
  if (!rawToken) {
    return sendResponse(res, 401, { error: 'Missing Authorization: Bearer <token> header' });
  }

  const identity = await validateToken(rawToken);
  if (!identity) {
    return sendResponse(res, 401, { error: 'Invalid or revoked token' });
  }

  try {
    const host = req.headers.host || 'localhost';
    const protocol = req.headers['x-forwarded-proto'] || 'http';
    const url = new URL(req.url || '/', `${protocol}://${host}`);
    const type = url.searchParams.get('type') || '';
    const id = url.searchParams.get('id') || '';

    const db = getAdminDb();
    const userId = identity.userId;

    if (type === 'logs') {
      if (req.method === 'GET') {
        if (!hasScope(identity, 'read:logs')) {
          return sendResponse(res, 403, { error: 'Missing read:logs scope' });
        }
        const limit = parseLimit(url.searchParams.get('limit'));
        const purposeParam = parseOptionalQueryEnum(
          url.searchParams.get('purpose'),
          expensePurposeFilter,
          'purpose',
        );
        if (!purposeParam.ok) {
          return sendResponse(res, 400, { error: purposeParam.error });
        }

        const baseQuery = db.collection('fuelLogs').where('userId', '==', userId).orderBy('timestamp', 'desc');
        let logs: Record<string, unknown>[];
        if (!purposeParam.value) {
          const snapshot = await baseQuery.limit(limit).get();
          logs = snapshot.docs.map(doc => serializeFuelLogDoc(doc.id, doc.data()));
        } else {
          const targetPurpose = purposeParam.value;
          const matchedDocs = await queryWithMemoryFilter(
            baseQuery as unknown as Parameters<typeof queryWithMemoryFilter>[0],
            limit,
            (data) => matchesExpensePurpose(data.purpose, targetPurpose),
          );
          logs = matchedDocs.map(doc => serializeFuelLogDoc(doc.id, doc.data()));
        }
        return sendResponse(res, 200, { logs });
      }

      if (!hasScope(identity, 'write:logs')) {
         return sendResponse(res, 403, { error: 'Missing write:logs scope' });
      }

      if (req.method === 'POST') {
        const parsed = await readValidBody(req, logCreateSchema);
        if (!parsed.ok) return sendResponse(res, parsed.status, { error: parsed.error });
        const { timestamp, ...fields } = parsed.data;
        if (fields.vehicleId) {
          const vehicleErr = await verifyVehicleOwnership(db, userId, fields.vehicleId);
          if (vehicleErr) return sendResponse(res, 400, { error: vehicleErr });
        }
        const ts = timestamp ? Timestamp.fromDate(new Date(timestamp)) : Timestamp.now();
        if (fields.odometerKm !== undefined && fields.vehicleId) {
          const odoErr = await checkOdometerOrder(db, userId, fields.vehicleId, ts.toMillis(), fields.odometerKm);
          if (odoErr) return sendResponse(res, 400, { error: odoErr });
        }
        const profileDoc = await db.collection('userProfiles').doc(userId).get();
        const { homeCurrency } = readProfilePrefs(profileDoc);
        const data = {
          ...definedOnly(fields),
          userId,
          homeCurrency,
          timestamp: ts,
          source: 'api',
          schemaVersion: CURRENT_SCHEMA_VERSION,
        };
        const ref = await db.collection('fuelLogs').add(data);
        return sendResponse(res, 201, { id: ref.id });
      }

      if (req.method === 'PUT' || req.method === 'PATCH') {
        if (!validateIdParam(id, res)) return;
        const parsed = await readValidBody(req, logUpdateSchema);
        if (!parsed.ok) return sendResponse(res, parsed.status, { error: parsed.error });
        const docRef = db.collection('fuelLogs').doc(id);
        const doc = await docRef.get();
        if (!doc.exists || doc.data()?.userId !== userId) {
          return sendResponse(res, 404, { error: 'Log not found' });
        }
        const { timestamp, purpose, ...fields } = parsed.data;
        const updates: Record<string, unknown> = definedOnly(fields);
        if (timestamp) updates.timestamp = Timestamp.fromDate(new Date(timestamp));
        if (purpose !== undefined) {
          updates.purpose = purpose === null ? FieldValue.delete() : purpose;
        }
        if (Object.keys(updates).length === 0) {
          return sendResponse(res, 400, { error: 'No updatable fields provided' });
        }
        if (fields.vehicleId) {
          const vehicleErr = await verifyVehicleOwnership(db, userId, fields.vehicleId);
          if (vehicleErr) return sendResponse(res, 400, { error: vehicleErr });
        }
        const existing = doc.data()!;
        const effectiveVehicleId = (fields.vehicleId ?? existing.vehicleId) as string | undefined;
        const effectiveOdometerKm = fields.odometerKm !== undefined
          ? fields.odometerKm
          : (existing.odometerKm as number | undefined);
        const atMs = timestamp
          ? new Date(timestamp).getTime()
          : (existing.timestamp?.toMillis?.() ?? existing.timestamp?.toDate?.()?.getTime?.());
        if (
          (fields.odometerKm !== undefined || timestamp !== undefined || fields.vehicleId !== undefined)
          && effectiveOdometerKm !== undefined
          && effectiveVehicleId
          && typeof atMs === 'number'
        ) {
          const odoErr = await checkOdometerOrder(db, userId, effectiveVehicleId, atMs, effectiveOdometerKm, id);
          if (odoErr) return sendResponse(res, 400, { error: odoErr });
        }

        await docRef.update(updates);
        return sendResponse(res, 200, { success: true });
      }

      if (req.method === 'DELETE') {
         if (!validateIdParam(id, res)) return;
         const docRef = db.collection('fuelLogs').doc(id);
         const doc = await docRef.get();
         if (!doc.exists || doc.data()?.userId !== userId) {
           return sendResponse(res, 404, { error: 'Log not found' });
         }
         await docRef.delete();
         return sendResponse(res, 200, { success: true });
      }
    } else if (type === 'vehicles') {
       if (req.method === 'GET') {
          if (!hasScope(identity, 'read:vehicles')) {
            return sendResponse(res, 403, { error: 'Missing read:vehicles scope' });
          }
          const includeArchived = url.searchParams.get('includeArchived') === 'true';
          const snapshot = await db.collection('vehicles').where('userId', '==', userId).get();
          let vehicles = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as ServerVehicle));
          if (!includeArchived) vehicles = vehicles.filter(v => !v.isArchived);
          return sendResponse(res, 200, { vehicles });
       }

       if (!hasScope(identity, 'write:vehicles')) {
           return sendResponse(res, 403, { error: 'Missing write:vehicles scope' });
       }

       if (req.method === 'POST') {
           const parsed = await readValidBody(req, vehicleCreateSchema);
           if (!parsed.ok) return sendResponse(res, parsed.status, { error: parsed.error });
           const body = parsed.data;
           const isDefault = !!body.isDefault;
           if (isDefault) {
             const existingSnapshot = await db.collection('vehicles')
               .where('userId', '==', userId)
               .where('isDefault', '==', true)
               .get();
             const batch = db.batch();
             existingSnapshot.docs.forEach(d => batch.update(d.ref, { isDefault: false }));
             await batch.commit();
           }
           const ref = await db.collection('vehicles').add({
              userId,
              name: body.name,
              make: body.make,
              model: body.model,
              year: body.year,
              fuelType: body.fuelType,
              isDefault,
              isArchived: false
           });
           return sendResponse(res, 201, { id: ref.id });
       }

       if (req.method === 'PUT' || req.method === 'PATCH') {
           if (!validateIdParam(id, res)) return;
           const parsed = await readValidBody(req, vehicleUpdateSchema);
           if (!parsed.ok) return sendResponse(res, parsed.status, { error: parsed.error });
           const updates: Record<string, unknown> = definedOnly(parsed.data);
           if (Object.keys(updates).length === 0) {
             return sendResponse(res, 400, { error: 'No updatable fields provided' });
           }
           const docRef = db.collection('vehicles').doc(id);
           const doc = await docRef.get();
           if (!doc.exists || doc.data()?.userId !== userId) {
             return sendResponse(res, 404, { error: 'Vehicle not found' });
           }
           if (updates.isArchived === true && doc.data()?.isDefault) {
             updates.isDefault = false;
             const allVehiclesSnap = await db.collection('vehicles')
               .where('userId', '==', userId)
               .get();
             const nextDefault = allVehiclesSnap.docs.find(
               (d) => d.id !== id && !d.data().isArchived,
             );
             if (nextDefault) {
               const batch = db.batch();
               batch.update(docRef, updates);
               batch.update(nextDefault.ref, { isDefault: true });
               await batch.commit();
               return sendResponse(res, 200, { success: true });
             }
           } else if (updates.isArchived === true && updates.isDefault) {
             updates.isDefault = false;
           } else if (Boolean(doc.data()?.isArchived) && updates.isArchived !== false && updates.isDefault) {
             return sendResponse(res, 400, { error: 'Archived vehicles cannot be set as default' });
           } else if (updates.isDefault) {
             const existingSnapshot = await db.collection('vehicles')
               .where('userId', '==', userId)
               .where('isDefault', '==', true)
               .get();
             const batch = db.batch();
             existingSnapshot.docs.forEach(d => { if (d.id !== id) batch.update(d.ref, { isDefault: false }); });
             batch.update(docRef, updates);
             await batch.commit();
             return sendResponse(res, 200, { success: true });
           }
           await docRef.update(updates);
           return sendResponse(res, 200, { success: true });
       }

       if (req.method === 'DELETE') {
           if (!validateIdParam(id, res)) return;
           const docRef = db.collection('vehicles').doc(id);
           const doc = await docRef.get();
           if (!doc.exists || doc.data()?.userId !== userId) {
             return sendResponse(res, 404, { error: 'Vehicle not found' });
           }
           // Deleting a vehicle that still has logs would orphan them.
           const [fuelLogSnap, maintLogSnap] = await Promise.all([
             db.collection('fuelLogs')
               .where('userId', '==', userId).where('vehicleId', '==', id)
               .count().get(),
             db.collection('maintenanceLogs')
               .where('userId', '==', userId).where('vehicleId', '==', id)
               .count().get(),
           ]);
           const fuelLogCount = fuelLogSnap.data().count;
           const maintLogCount = maintLogSnap.data().count;
           if (fuelLogCount > 0 || maintLogCount > 0) {
             const parts: string[] = [];
             if (fuelLogCount > 0) parts.push(`${fuelLogCount} fuel log${fuelLogCount === 1 ? '' : 's'}`);
             if (maintLogCount > 0) parts.push(`${maintLogCount} maintenance log${maintLogCount === 1 ? '' : 's'}`);
             return sendResponse(res, 409, {
               error: `Vehicle has ${parts.join(' and ')}; archive it instead (PUT isArchived: true)`,
             });
           }
           await docRef.delete();
           return sendResponse(res, 200, { success: true });
       }
    } else if (type === 'analytics') {
       if (req.method === 'GET') {
          if (!hasScope(identity, 'read:logs')) {
            return sendResponse(res, 403, { error: 'Missing read:logs scope' });
          }
          const vehicleId = url.searchParams.get('vehicleId');
          const startDate = url.searchParams.get('startDate');
          const endDate = url.searchParams.get('endDate');
          for (const [name, value] of [['startDate', startDate], ['endDate', endDate]] as const) {
            if (value && !isoDateString.safeParse(value).success) {
              return sendResponse(res, 400, { error: `Invalid ${name}` });
            }
          }

          let q = db.collection('fuelLogs').where('userId', '==', userId) as FirebaseFirestore.Query;
          if (vehicleId) q = q.where('vehicleId', '==', vehicleId);
          if (startDate) q = q.where('timestamp', '>=', Timestamp.fromDate(new Date(startDate)));
          if (endDate) q = q.where('timestamp', '<=', Timestamp.fromDate(new Date(endDate + 'T23:59:59Z')));

          const [logsSnap, profileDoc] = await Promise.all([
             q.get(),
             db.collection('userProfiles').doc(userId).get(),
          ]);

          const { homeCurrency } = readProfilePrefs(profileDoc);
          const logs = logsSnap.docs.map((d) => ({ id: d.id, ...d.data() } as ServerLog));

          const totalSpent = logs.reduce((s, l) => s + (l.cost ?? 0), 0);
          const totalLiters = logs.reduce((s, l) => s + (l.fuelAmountLiters ?? 0), 0);
          const totalKm = logs.reduce((s, l) => s + (l.distanceKm ?? 0), 0);
          const logCount = logs.length;

          const eff = aggregateIntervalEfficiency(toInsightLogs(logs));

          const result = {
            logCount,
            totalSpent: Math.round(totalSpent * 100) / 100,
            homeCurrency,
            totalFuelLiters: Math.round(totalLiters * 100) / 100,
            totalDistanceKm: Math.round(totalKm * 100) / 100,
            efficiency: {
              kml: eff.kmPerLitre,
              l100km: eff.litresPer100km,
              mpgUK: eff.mpgUK,
              mpgUS: eff.mpgUS,
            },
            avgCostPerLiter: pricePerLitre(totalSpent, totalLiters),
            avgCostPerKm: totalKm > 0 ? Math.round((totalSpent / totalKm) * 10000) / 10000 : null,
            filters: { vehicleId: vehicleId ?? null, startDate: startDate ?? null, endDate: endDate ?? null },
          };

          return sendResponse(res, 200, result);
       }
    } else if (type === 'insights') {
       if (req.method === 'GET') {
          if (!hasScope(identity, 'read:logs')) {
            return sendResponse(res, 403, { error: 'Missing read:logs scope' });
          }
          const vehicleId = url.searchParams.get('vehicleId')?.trim() || undefined;
          const since = Timestamp.fromDate(new Date(Date.now() - 365 * 86_400_000));

          let logsQuery = db.collection('fuelLogs')
            .where('userId', '==', userId)
            .where('timestamp', '>=', since) as FirebaseFirestore.Query;
          if (vehicleId) logsQuery = logsQuery.where('vehicleId', '==', vehicleId);

          const [logsSnap, vehiclesSnap, profileDoc] = await Promise.all([
            logsQuery.get(),
            db.collection('vehicles').where('userId', '==', userId).get(),
            db.collection('userProfiles').doc(userId).get(),
          ]);

          const rawLogs = logsSnap.docs.map((d) => ({ id: d.id, ...d.data() } as ServerLog));
          const logs = toInsightLogs(rawLogs);
          const vehicles = toInsightVehicles(vehiclesSnap.docs);
          const { homeCurrency, monthlyBudget } = readProfilePrefs(profileDoc);
          const stations = await fetchStationsForLogs(db, logs);

          const insights = computeDriverInsights({
            logs,
            vehicles,
            stations,
            homeCurrency,
            monthlyBudget,
          });

          return sendResponse(res, 200, {
            homeCurrency,
            vehicleId: vehicleId ?? null,
            ...insights,
          });
       }
    } else if (type === 'maintenance') {
      if (req.method === 'GET') {
        if (!hasScope(identity, 'read:vehicles')) {
          return sendResponse(res, 403, { error: 'Missing read:vehicles scope' });
        }
        const vehicleId = url.searchParams.get('vehicleId')?.trim() || undefined;
        const limit = parseLimit(url.searchParams.get('limit'));
        const purposeParam = parseOptionalQueryEnum(
          url.searchParams.get('purpose'),
          expensePurposeFilter,
          'purpose',
        );
        if (!purposeParam.ok) {
          return sendResponse(res, 400, { error: purposeParam.error });
        }
        const { serialized } = await fetchMaintenanceRecords(db, userId, {
          vehicleId,
          limit,
          purpose: purposeParam.value,
        });
        return sendResponse(res, 200, { maintenance: serialized });
      }

      if (!hasScope(identity, 'write:vehicles')) {
        return sendResponse(res, 403, { error: 'Missing write:vehicles scope' });
      }

      if (req.method === 'POST') {
        const parsed = await readValidBody(req, maintenanceCreateSchema);
        if (!parsed.ok) return sendResponse(res, parsed.status, { error: parsed.error });
        const { timestamp, nextDueDate, ...fields } = parsed.data;
        const parsedTs = parseOptionalTimestamp(timestamp);
        if (parsedTs === null) {
          return sendResponse(res, 400, { error: 'Invalid timestamp' });
        }
        const parsedNextDueDate = parseOptionalTimestamp(nextDueDate);
        if (parsedNextDueDate === null) {
          return sendResponse(res, 400, { error: 'Invalid nextDueDate' });
        }
        const vehicleErr = await verifyVehicleOwnership(db, userId, fields.vehicleId);
        if (vehicleErr) return sendResponse(res, 400, { error: vehicleErr });

        const homeCurrency = await fetchUserHomeCurrency(db, userId);
        const normalizedFields = {
          ...fields,
          provider: fields.provider || undefined,
          location: fields.location || undefined,
          notes: fields.notes || undefined,
        };
        const data = {
          ...definedOnly(normalizedFields),
          userId,
          homeCurrency,
          timestamp: parsedTs ?? Timestamp.now(),
          ...(parsedNextDueDate ? { nextDueDate: parsedNextDueDate } : {}),
          source: 'api',
          schemaVersion: CURRENT_SCHEMA_VERSION,
        };
        const ref = await db.collection('maintenanceLogs').add(data);
        return sendResponse(res, 201, { id: ref.id });
      }

      if (req.method === 'PUT' || req.method === 'PATCH') {
        if (!validateIdParam(id, res)) return;
        const parsed = await readValidBody(req, maintenanceUpdateSchema);
        if (!parsed.ok) return sendResponse(res, parsed.status, { error: parsed.error });

        const docRef = db.collection('maintenanceLogs').doc(id);
        const doc = await docRef.get();
        if (!doc.exists || doc.data()?.userId !== userId) {
          return sendResponse(res, 404, { error: 'Maintenance log not found' });
        }

        const {
          timestamp,
          nextDueDate,
          odometerKm,
          nextDueOdometerKm,
          provider,
          location,
          providerUrl,
          notes,
          purpose,
          ...fields
        } = parsed.data;
        const parsedTs = parseOptionalTimestamp(timestamp);
        if (parsedTs === null) {
          return sendResponse(res, 400, { error: 'Invalid timestamp' });
        }
        const parsedNextDueDate =
          nextDueDate === null ? undefined : parseOptionalTimestamp(nextDueDate);
        if (parsedNextDueDate === null) {
          return sendResponse(res, 400, { error: 'Invalid nextDueDate' });
        }
        const updates: Record<string, unknown> = definedOnly({
          ...fields,
          timestamp: parsedTs,
          nextDueDate: parsedNextDueDate,
        });
        const nullableEntries: ReadonlyArray<readonly [string, unknown]> = [
          ['odometerKm', odometerKm],
          ['nextDueOdometerKm', nextDueOdometerKm],
          ['nextDueDate', nextDueDate === null ? null : undefined],
          ['provider', provider],
          ['location', location],
          ['providerUrl', providerUrl],
          ['notes', notes],
          ['purpose', purpose],
        ];
        for (const [key, val] of nullableEntries) {
          if (val === undefined) continue;
          if (val === null || val === '') {
            updates[key] = FieldValue.delete();
          } else if (key !== 'nextDueDate') {
            updates[key] = val;
          }
        }
        if (Object.keys(updates).length === 0) {
          return sendResponse(res, 400, { error: 'No updatable fields provided' });
        }
        if (fields.vehicleId) {
          const vehicleErr = await verifyVehicleOwnership(db, userId, fields.vehicleId);
          if (vehicleErr) return sendResponse(res, 400, { error: vehicleErr });
        }

        await docRef.update(updates);
        return sendResponse(res, 200, { success: true });
      }

      if (req.method === 'DELETE') {
        if (!validateIdParam(id, res)) return;
        const docRef = db.collection('maintenanceLogs').doc(id);
        const doc = await docRef.get();
        if (!doc.exists || doc.data()?.userId !== userId) {
          return sendResponse(res, 404, { error: 'Maintenance log not found' });
        }
        await docRef.delete();
        return sendResponse(res, 200, { success: true });
      }
    } else if (type === 'maintenance_reminders') {
      if (req.method === 'GET') {
        if (!hasScope(identity, 'read:vehicles')) {
          return sendResponse(res, 403, { error: 'Missing read:vehicles scope' });
        }
        const vehicleId = url.searchParams.get('vehicleId')?.trim() || undefined;
        const fetched = await fetchMaintenanceRecords(db, userId, { vehicleId });
        const latestOdo = await fetchLatestOdometerByVehicle(db, userId, {
          vehicleId,
          preloadedMaintenanceDocs: fetched.rawDocs,
        });
        const allReminders = evaluateMaintenanceReminders(fetched.inputs, latestOdo, Date.now());
        const reminders = vehicleId
          ? allReminders.filter((r) => r.vehicleId === vehicleId)
          : allReminders;
        return sendResponse(res, 200, { reminders, count: reminders.length });
      }
    } else if (type === 'expenses') {
      if (req.method === 'GET') {
        if (!hasScope(identity, 'read:logs') || !hasScope(identity, 'read:vehicles')) {
          return sendResponse(res, 403, {
            error: 'Missing required read:logs and read:vehicles scopes',
          });
        }

        const rawYear = url.searchParams.get('year');
        let year = new Date().getUTCFullYear();
        if (rawYear !== null && rawYear !== '') {
          if (!/^-?\d+$/.test(rawYear)) {
            return sendResponse(res, 400, { error: 'Invalid year parameter' });
          }
          const parsedYear = Number(rawYear);
          if (!Number.isInteger(parsedYear) || parsedYear < 1970 || parsedYear > 2100) {
            return sendResponse(res, 400, { error: 'Invalid year parameter' });
          }
          year = parsedYear;
        }

        const rawVehicleId = url.searchParams.get('vehicleId');
        let vehicleId: string | undefined;
        if (rawVehicleId !== null && rawVehicleId !== '') {
          if (!isValidDocId(rawVehicleId) || rawVehicleId.length > 128) {
            return sendResponse(res, 400, { error: 'Invalid vehicleId parameter' });
          }
          vehicleId = rawVehicleId;
        }

        const purposeParam = parseOptionalQueryEnum(
          url.searchParams.get('purpose'),
          expenseSummaryPurposeFilter,
          'purpose',
        );
        if (!purposeParam.ok) {
          return sendResponse(res, 400, { error: purposeParam.error });
        }

        const formatParam = parseOptionalQueryEnum(
          url.searchParams.get('format'),
          expenseFormatSchema,
          'format',
        );
        if (!formatParam.ok) {
          return sendResponse(res, 400, { error: formatParam.error });
        }
        const format = formatParam.value ?? 'json';

        const distanceUnitParam = parseOptionalQueryEnum(
          url.searchParams.get('distanceUnit'),
          expenseDistanceUnitSchema,
          'distanceUnit',
        );
        if (!distanceUnitParam.ok) {
          return sendResponse(res, 400, { error: distanceUnitParam.error });
        }

        const { summary, distanceUnit: profileDistanceUnit } = await fetchTaxYearExpenseSummary(db, userId, {
          year,
          vehicleId,
          purpose: purposeParam.value,
        });

        if (format === 'csv') {
          const distanceUnit = distanceUnitParam.value ?? profileDistanceUnit;
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="fuelog-expenses-${year}.csv"`,
          });
          res.end(formatExpenseCsv(summary.entries, { distanceUnit }));
          return;
        }

        return sendResponse(res, 200, summary);
      }
    }

    return sendResponse(res, 400, { error: 'Invalid or missing type parameter' });
  } catch (err) {
    log('error', 'rest', 'Handler error', { message: (err as Error).message, method: req.method, url: req.url, durationMs: Date.now() - startMs });
    if (!res.headersSent) {
      return sendResponse(res, 500, { error: 'Internal server error' });
    }
  }
}
