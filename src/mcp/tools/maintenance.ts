import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '../firebase-admin.js';
import type { TokenIdentity } from '../auth.js';
import { hasScope } from '../auth.js';
import {
  CURRENT_SCHEMA_VERSION,
  MAINTENANCE_CATEGORIES,
  TRIP_PURPOSES,
  evaluateMaintenanceReminders,
  isValidHttpUrl,
} from '../../../packages/core/src/index.js';
import {
  definedOnly,
  fetchLatestOdometerByVehicle,
  fetchMaintenanceRecords,
  fetchUserHomeCurrency,
  isValidDocId,
  parseOptionalTimestamp,
  verifyVehicleOwned,
} from '../maintenanceData.js';

const UNAUTHORIZED = {
  content: [{ type: 'text' as const, text: 'Error: token does not have the required scope.' }],
  isError: true,
};
const textErr = (text: string) => ({
  content: [{ type: 'text' as const, text }],
  isError: true,
});

const VALID_CATEGORIES = new Set<string>(MAINTENANCE_CATEGORIES);
const VALID_TRIP_PURPOSES = new Set<string>(TRIP_PURPOSES);

export function registerMaintenanceTools(
  server: McpServer,
  userId: string,
  identity: TokenIdentity,
) {
  server.registerTool(
    'list_maintenance',
    {
      description: 'List maintenance log entries for this user with optional vehicleId, purpose, and limit filters.',
      inputSchema: {
        vehicleId: z.string().optional().describe('Filter by vehicle ID'),
        limit: z.number().min(1).max(500).optional().describe('Max entries to return (1–500, default 100)'),
        purpose: z.enum([...TRIP_PURPOSES, 'untagged'] as const).optional().describe('Filter by trip purpose (personal, business, commute, or untagged)'),
      },
    },
    async ({ vehicleId, limit = 100, purpose }) => {
      if (!hasScope(identity, 'read:vehicles')) return UNAUTHORIZED;
      if (purpose !== undefined && purpose !== 'untagged' && !VALID_TRIP_PURPOSES.has(purpose)) {
        return textErr(`Error: invalid purpose filter "${String(purpose)}".`);
      }
      const db = getAdminDb();
      const normalizedVehicleId = vehicleId?.trim() || undefined;
      const safeLimit =
        typeof limit === 'number' && Number.isFinite(limit) && limit >= 1
          ? Math.min(Math.floor(limit), 500)
          : 100;
      const { serialized } = await fetchMaintenanceRecords(db, userId, {
        vehicleId: normalizedVehicleId,
        limit: safeLimit,
        purpose,
      });
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(serialized, null, 2) }],
      };
    },
  );

  server.registerTool(
    'log_maintenance',
    {
      description: 'Create a new vehicle maintenance log entry. Costs should be in the user\'s home currency.',
      inputSchema: {
        vehicleId: z.string().min(1).describe('Vehicle ID to associate this maintenance log with'),
        category: z.enum(MAINTENANCE_CATEGORIES).describe('Maintenance category'),
        title: z.string().min(1).max(200).describe('Short title describing the work or expense'),
        cost: z.number().nonnegative().describe('Cost in home currency'),
        timestamp: z.string().optional().describe('ISO 8601 datetime for the maintenance event (defaults to now)'),
        currency: z.string().regex(/^[A-Z]{3}$/, 'Expected a 3-letter ISO currency code').optional().describe('3-letter ISO transaction currency code if different from home currency'),
        originalCost: z.number().nonnegative().optional().describe('Cost in transaction currency'),
        exchangeRate: z.number().positive().optional().describe('Exchange rate: 1 transaction currency = X home currency'),
        odometerKm: z.number().nonnegative().optional().describe('Vehicle odometer reading in kilometres'),
        nextDueOdometerKm: z.number().nonnegative().optional().describe('Next service due odometer reading in kilometres'),
        nextDueDate: z.string().optional().describe('Next service due date (ISO 8601 string)'),
        provider: z.string().max(200).optional().describe('Garage or service provider name'),
        location: z.string().max(200).optional().describe('Town, suburb, or area of the provider'),
        providerUrl: z.string().max(1000).optional().describe('Provider website or Maps URL (http or https)'),
        notes: z.string().max(2000).optional().describe('Optional service notes'),
        purpose: z.enum(TRIP_PURPOSES).optional().describe('Trip purpose: personal, business, or commute'),
      },
    },
    async (args) => {
      if (!hasScope(identity, 'write:vehicles')) return UNAUTHORIZED;

      const vehicleId = typeof args.vehicleId === 'string' ? args.vehicleId.trim() : '';
      if (!vehicleId || vehicleId.length > 128) {
        return textErr('Error: vehicleId must be 1–128 characters.');
      }

      if (!VALID_CATEGORIES.has(args.category)) {
        return textErr(`Error: invalid maintenance category "${String(args.category)}".`);
      }

      const title = typeof args.title === 'string' ? args.title.trim() : '';
      if (!title || title.length > 200) {
        return textErr('Error: title must be 1–200 characters.');
      }

      if (typeof args.cost !== 'number' || !Number.isFinite(args.cost) || args.cost < 0) {
        return textErr('Error: cost must be a finite non-negative number.');
      }

      if (args.currency !== undefined && !/^[A-Z]{3}$/.test(args.currency)) {
        return textErr('Error: currency must be a 3-letter ISO currency code.');
      }
      if (
        args.originalCost !== undefined &&
        (typeof args.originalCost !== 'number' || !Number.isFinite(args.originalCost) || args.originalCost < 0)
      ) {
        return textErr('Error: originalCost must be a finite non-negative number.');
      }
      if (
        args.exchangeRate !== undefined &&
        (typeof args.exchangeRate !== 'number' || !Number.isFinite(args.exchangeRate) || args.exchangeRate <= 0)
      ) {
        return textErr('Error: exchangeRate must be a finite positive number.');
      }
      if (
        args.odometerKm !== undefined &&
        (typeof args.odometerKm !== 'number' || !Number.isFinite(args.odometerKm) || args.odometerKm < 0)
      ) {
        return textErr('Error: odometerKm must be a finite non-negative number.');
      }
      if (
        args.nextDueOdometerKm !== undefined &&
        (typeof args.nextDueOdometerKm !== 'number' || !Number.isFinite(args.nextDueOdometerKm) || args.nextDueOdometerKm < 0)
      ) {
        return textErr('Error: nextDueOdometerKm must be a finite non-negative number.');
      }

      const rawProvider = args.provider !== undefined ? args.provider.trim() : undefined;
      if (rawProvider !== undefined && rawProvider.length > 200) {
        return textErr('Error: provider must be at most 200 characters.');
      }
      const provider = rawProvider || undefined;
      const rawLocation = args.location !== undefined ? args.location.trim() : undefined;
      if (rawLocation !== undefined && rawLocation.length > 200) {
        return textErr('Error: location must be at most 200 characters.');
      }
      const location = rawLocation || undefined;
      const rawProviderUrl = args.providerUrl !== undefined ? args.providerUrl.trim() : undefined;
      if (
        rawProviderUrl !== undefined &&
        rawProviderUrl !== '' &&
        (rawProviderUrl.length > 1000 || !isValidHttpUrl(rawProviderUrl))
      ) {
        return textErr('Error: providerUrl must be a valid http(s) URL (at most 1000 characters).');
      }
      const providerUrl = rawProviderUrl || undefined;
      const rawNotes = args.notes !== undefined ? args.notes.trim() : undefined;
      if (rawNotes !== undefined && rawNotes.length > 2000) {
        return textErr('Error: notes must be at most 2000 characters.');
      }
      const notes = rawNotes || undefined;
      if (args.purpose !== undefined && !VALID_TRIP_PURPOSES.has(args.purpose)) {
        return textErr(`Error: invalid trip purpose "${String(args.purpose)}".`);
      }

      const parsedTimestamp = parseOptionalTimestamp(args.timestamp);
      if (parsedTimestamp === null) {
        return textErr('Error: invalid ISO 8601 timestamp.');
      }
      const parsedNextDueDate = parseOptionalTimestamp(args.nextDueDate);
      if (parsedNextDueDate === null) {
        return textErr('Error: invalid ISO 8601 nextDueDate.');
      }

      const db = getAdminDb();
      const owned = await verifyVehicleOwned(db, userId, vehicleId);
      if (!owned) {
        return textErr(`Error: vehicle ${vehicleId} not found.`);
      }

      const homeCurrency = await fetchUserHomeCurrency(db, userId);
      const data = {
        ...definedOnly({
          currency: args.currency,
          originalCost: args.originalCost,
          exchangeRate: args.exchangeRate,
          odometerKm: args.odometerKm,
          nextDueOdometerKm: args.nextDueOdometerKm,
          provider,
          location,
          providerUrl,
          notes,
          purpose: args.purpose,
        }),
        userId,
        vehicleId,
        category: args.category,
        title,
        cost: args.cost,
        homeCurrency,
        timestamp: parsedTimestamp ?? Timestamp.now(),
        ...(parsedNextDueDate !== undefined ? { nextDueDate: parsedNextDueDate } : {}),
        source: 'mcp',
        schemaVersion: CURRENT_SCHEMA_VERSION,
      };

      const ref = await db.collection('maintenanceLogs').add(data);
      return {
        content: [{ type: 'text' as const, text: `Maintenance log created with ID: ${ref.id}` }],
      };
    },
  );

  server.registerTool(
    'edit_maintenance_log',
    {
      description: 'Update fields of an existing vehicle maintenance log entry.',
      inputSchema: {
        logId: z.string().describe('The ID of the maintenance log entry to update'),
        vehicleId: z.string().optional().describe('Vehicle ID to associate this maintenance log with'),
        category: z.enum(MAINTENANCE_CATEGORIES).optional().describe('Maintenance category'),
        title: z.string().optional().describe('Short title describing the work or expense'),
        cost: z.number().finite().nonnegative().optional().describe('Cost in home currency'),
        odometerKm: z.number().finite().nonnegative().nullable().optional().describe('Vehicle odometer reading in kilometres, or null to clear'),
        nextDueOdometerKm: z.number().finite().nonnegative().nullable().optional().describe('Next service due odometer reading in kilometres, or null to clear'),
        nextDueDate: z.string().nullable().optional().describe('Next service due date (ISO 8601 string), or null to clear'),
        provider: z.string().nullable().optional().describe('Garage or service provider name, or null to clear'),
        location: z.string().nullable().optional().describe('Town, suburb, or area of the provider, or null to clear'),
        providerUrl: z.string().nullable().optional().describe('Provider website or Maps URL (http or https), or null to clear'),
        notes: z.string().nullable().optional().describe('Optional service notes, or null to clear'),
        purpose: z.enum(TRIP_PURPOSES).nullable().optional().describe('Trip purpose (personal, business, commute), or null to clear'),
        timestamp: z.string().optional().describe('ISO 8601 datetime for the maintenance event'),
      },
    },
    async (args) => {
      if (!hasScope(identity, 'write:vehicles')) return UNAUTHORIZED;

      const logId = typeof args.logId === 'string' ? args.logId : '';
      if (!isValidDocId(logId)) {
        return textErr('Error: invalid logId.');
      }

      const updates: Record<string, unknown> = {};
      let targetVehicleId: string | undefined;

      if (args.vehicleId !== undefined) {
        const vehicleId = typeof args.vehicleId === 'string' ? args.vehicleId.trim() : '';
        if (!vehicleId || vehicleId.length > 128 || !isValidDocId(vehicleId)) {
          return textErr('Error: vehicleId must be 1–128 characters.');
        }
        targetVehicleId = vehicleId;
        updates.vehicleId = vehicleId;
      }

      if (args.category !== undefined) {
        if (!VALID_CATEGORIES.has(args.category)) {
          return textErr(`Error: invalid maintenance category "${String(args.category)}".`);
        }
        updates.category = args.category;
      }

      if (args.title !== undefined) {
        const title = typeof args.title === 'string' ? args.title.trim() : '';
        if (!title || title.length > 200) {
          return textErr('Error: title must be 1–200 characters.');
        }
        updates.title = title;
      }

      if (args.cost !== undefined) {
        if (typeof args.cost !== 'number' || !Number.isFinite(args.cost) || args.cost < 0) {
          return textErr('Error: cost must be a finite non-negative number.');
        }
        updates.cost = args.cost;
      }

      if (args.odometerKm !== undefined) {
        if (args.odometerKm === null) {
          updates.odometerKm = FieldValue.delete();
        } else if (typeof args.odometerKm !== 'number' || !Number.isFinite(args.odometerKm) || args.odometerKm < 0) {
          return textErr('Error: odometerKm must be a finite non-negative number.');
        } else {
          updates.odometerKm = args.odometerKm;
        }
      }

      if (args.nextDueOdometerKm !== undefined) {
        if (args.nextDueOdometerKm === null) {
          updates.nextDueOdometerKm = FieldValue.delete();
        } else if (
          typeof args.nextDueOdometerKm !== 'number' ||
          !Number.isFinite(args.nextDueOdometerKm) ||
          args.nextDueOdometerKm < 0
        ) {
          return textErr('Error: nextDueOdometerKm must be a finite non-negative number.');
        } else {
          updates.nextDueOdometerKm = args.nextDueOdometerKm;
        }
      }

      if (args.nextDueDate !== undefined) {
        if (args.nextDueDate === null) {
          updates.nextDueDate = FieldValue.delete();
        } else if (typeof args.nextDueDate !== 'string') {
          return textErr('Error: invalid ISO 8601 nextDueDate.');
        } else {
          const parsedNextDueDate = parseOptionalTimestamp(args.nextDueDate);
          if (!parsedNextDueDate) {
            return textErr('Error: invalid ISO 8601 nextDueDate.');
          }
          updates.nextDueDate = parsedNextDueDate;
        }
      }

      if (args.provider !== undefined) {
        if (args.provider === null) {
          updates.provider = FieldValue.delete();
        } else if (typeof args.provider !== 'string') {
          return textErr('Error: provider must be a string or null.');
        } else {
          const provider = args.provider.trim();
          if (provider.length > 200) {
            return textErr('Error: provider must be at most 200 characters.');
          }
          updates.provider = provider;
        }
      }

      if (args.location !== undefined) {
        if (args.location === null) {
          updates.location = FieldValue.delete();
        } else if (typeof args.location !== 'string') {
          return textErr('Error: location must be a string or null.');
        } else {
          const location = args.location.trim();
          if (location.length > 200) {
            return textErr('Error: location must be at most 200 characters.');
          }
          updates.location = location;
        }
      }

      if (args.providerUrl !== undefined) {
        if (args.providerUrl === null) {
          updates.providerUrl = FieldValue.delete();
        } else if (typeof args.providerUrl !== 'string') {
          return textErr('Error: providerUrl must be a valid http(s) URL or null.');
        } else {
          const providerUrl = args.providerUrl.trim();
          if (!providerUrl || providerUrl.length > 1000 || !isValidHttpUrl(providerUrl)) {
            return textErr('Error: providerUrl must be a valid http(s) URL (at most 1000 characters).');
          }
          updates.providerUrl = providerUrl;
        }
      }

      if (args.notes !== undefined) {
        if (args.notes === null) {
          updates.notes = FieldValue.delete();
        } else if (typeof args.notes !== 'string') {
          return textErr('Error: notes must be a string or null.');
        } else {
          const notes = args.notes.trim();
          if (notes.length > 2000) {
            return textErr('Error: notes must be at most 2000 characters.');
          }
          updates.notes = notes;
        }
      }

      if (args.purpose !== undefined) {
        if (args.purpose === null) {
          updates.purpose = FieldValue.delete();
        } else if (!VALID_TRIP_PURPOSES.has(args.purpose)) {
          return textErr(`Error: invalid trip purpose "${String(args.purpose)}".`);
        } else {
          updates.purpose = args.purpose;
        }
      }

      if (args.timestamp !== undefined) {
        if (typeof args.timestamp !== 'string') {
          return textErr('Error: invalid ISO 8601 timestamp.');
        }
        const parsedTimestamp = parseOptionalTimestamp(args.timestamp);
        if (!parsedTimestamp) {
          return textErr('Error: invalid ISO 8601 timestamp.');
        }
        updates.timestamp = parsedTimestamp;
      }

      if (Object.keys(updates).length === 0) {
        return textErr('Error: no updatable fields provided.');
      }

      const db = getAdminDb();
      const docRef = db.collection('maintenanceLogs').doc(logId);
      const doc = await docRef.get();
      if (!doc.exists || doc.data()?.userId !== userId) {
        return textErr(`Error: maintenance log ${logId} not found.`);
      }

      if (targetVehicleId !== undefined) {
        const owned = await verifyVehicleOwned(db, userId, targetVehicleId);
        if (!owned) {
          return textErr(`Error: vehicle ${targetVehicleId} not found.`);
        }
      }

      await docRef.update(updates);
      return {
        content: [{ type: 'text' as const, text: `Maintenance log ${logId} updated successfully.` }],
      };
    },
  );

  server.registerTool(
    'get_maintenance_reminders',
    {
      description: 'Evaluate overdue, due-soon, and upcoming maintenance reminders across vehicles or for a single vehicle.',
      inputSchema: {
        vehicleId: z.string().optional().describe('Limit reminders to a specific vehicle ID'),
      },
    },
    async ({ vehicleId }) => {
      if (!hasScope(identity, 'read:vehicles')) return UNAUTHORIZED;
      const db = getAdminDb();
      const normalizedVehicleId = vehicleId?.trim() || undefined;
      const fetched = await fetchMaintenanceRecords(db, userId, { vehicleId: normalizedVehicleId });
      const latestOdo = await fetchLatestOdometerByVehicle(db, userId, {
        vehicleId: normalizedVehicleId,
        preloadedMaintenanceDocs: fetched.rawDocs,
      });
      const allReminders = evaluateMaintenanceReminders(fetched.inputs, latestOdo, Date.now());
      const reminders = normalizedVehicleId
        ? allReminders.filter((r) => r.vehicleId === normalizedVehicleId)
        : allReminders;
      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({ reminders, count: reminders.length }, null, 2),
          },
        ],
      };
    },
  );
}
