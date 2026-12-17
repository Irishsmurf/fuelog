import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { Timestamp } from 'firebase-admin/firestore';
import { getAdminDb } from '../firebase-admin.js';
import type { TokenIdentity } from '../auth.js';
import { hasScope } from '../auth.js';
import {
  CURRENT_SCHEMA_VERSION,
  MAINTENANCE_CATEGORIES,
  TRIP_PURPOSES,
  evaluateMaintenanceReminders,
} from '../../../packages/core/src/index.js';
import {
  definedOnly,
  fetchLatestOdometerByVehicle,
  fetchMaintenanceRecords,
  fetchUserHomeCurrency,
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

      const provider = args.provider !== undefined ? args.provider.trim() : undefined;
      if (provider !== undefined && provider.length > 200) {
        return textErr('Error: provider must be at most 200 characters.');
      }
      const notes = args.notes !== undefined ? args.notes.trim() : undefined;
      if (notes !== undefined && notes.length > 2000) {
        return textErr('Error: notes must be at most 2000 characters.');
      }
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
