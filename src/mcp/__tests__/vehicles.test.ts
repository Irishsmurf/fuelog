// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

const state = vi.hoisted(() => ({
  vehicles: {} as Record<string, Record<string, unknown>>,
  fuelLogCount: 0,
  maintenanceLogCount: 0,
  countQueries: [] as { col: string; filters: [string, unknown][] }[],
  batchUpdates: [] as { id: string; data: Record<string, unknown> }[],
  batchCommits: 0,
  updated: [] as { id: string; data: Record<string, unknown> }[],
  deleted: [] as string[],
}));

vi.mock('../firebase-admin.js', () => ({
  getAdminDb: () => ({
    collection: (col: string) => ({
      doc: (id: string) => ({
        id,
        get: async () => {
          const d = col === 'vehicles' ? state.vehicles[id] : undefined;
          return d ? { exists: true, id, data: () => d } : { exists: false, id, data: () => undefined };
        },
        update: async (data: Record<string, unknown>) => {
          state.updated.push({ id, data });
        },
        delete: async () => {
          state.deleted.push(id);
        },
      }),
      where: function where(field: string, _op: string, val: unknown) {
        const filters: [string, unknown][] = [[field, val]];
        const q = {
          where: (f: string, _o: string, v: unknown) => { filters.push([f, v]); return q; },
          get: async () => {
            const source = col === 'vehicles' ? state.vehicles : {};
            const docs = Object.entries(source)
              .filter(([, d]) => filters.every(([f, v]) => d[f] === v))
              .map(([id, d]) => ({ id, ref: { id }, data: () => d }));
            return { docs };
          },
          count: () => ({
            get: async () => {
              state.countQueries.push({ col, filters: [...filters] });
              const count =
                col === 'fuelLogs'
                  ? state.fuelLogCount
                  : col === 'maintenanceLogs'
                    ? state.maintenanceLogCount
                    : 0;
              return { data: () => ({ count }) };
            },
          }),
        };
        return q;
      },
    }),
    batch: () => ({
      update: (ref: { id: string }, data: Record<string, unknown>) => {
        state.batchUpdates.push({ id: ref.id, data });
      },
      commit: async () => {
        state.batchCommits++;
      },
    }),
  }),
}));

import { registerVehicleTools } from '../tools/vehicles.js';

type ToolDef = { inputSchema: Record<string, { safeParse: (v: unknown) => { success: boolean } }> };
type ToolHandler = (args: Record<string, unknown>) => Promise<{ content: { text: string }[]; isError?: boolean }>;

function captureVehicleTools(scopes = ['read:vehicles', 'write:vehicles']) {
  const tools: Record<string, { def: ToolDef; fn: ToolHandler }> = {};
  const server = {
    registerTool: (name: string, def: ToolDef, fn: ToolHandler) => {
      tools[name] = { def, fn };
    },
  };
  registerVehicleTools(server as unknown as McpServer, 'u1', { userId: 'u1', scopes, tokenId: 't' });
  return tools;
}

describe('MCP vehicle tools', () => {
  beforeEach(() => {
    state.vehicles = {
      v1: { userId: 'u1', name: 'Car', isDefault: true, isArchived: false },
      v2: { userId: 'u1', name: 'Archived', isDefault: false, isArchived: true },
      v3: { userId: 'u1', name: 'Van', isDefault: false, isArchived: false },
      other: { userId: 'u2', name: 'Other', isDefault: true, isArchived: false },
    };
    state.fuelLogCount = 0;
    state.maintenanceLogCount = 0;
    state.countQueries = [];
    state.batchUpdates = [];
    state.batchCommits = 0;
    state.updated = [];
    state.deleted = [];
  });

  it('update_vehicle clears default and promotes next active vehicle when archiving default', async () => {
    const tools = captureVehicleTools();
    const res = await tools.update_vehicle.fn({ vehicleId: 'v1', isArchived: true });
    expect(res.isError).toBeUndefined();
    expect(state.batchUpdates).toEqual([
      { id: 'v1', data: { isArchived: true, isDefault: false } },
      { id: 'v3', data: { isDefault: true } },
    ]);
    expect(state.batchCommits).toBe(1);
    expect(state.updated).toHaveLength(0);
  });

  it('update_vehicle clears default without promoting if no active vehicle remains', async () => {
    delete state.vehicles.v3;
    const tools = captureVehicleTools();
    const res = await tools.update_vehicle.fn({ vehicleId: 'v1', isArchived: true });
    expect(res.isError).toBeUndefined();
    expect(state.updated).toEqual([{ id: 'v1', data: { isArchived: true, isDefault: false } }]);
  });

  it('update_vehicle rejects setting an archived vehicle as default unless unarchived in the same call', async () => {
    const tools = captureVehicleTools();
    const blocked = await tools.update_vehicle.fn({ vehicleId: 'v2', isDefault: true });
    expect(blocked.isError).toBe(true);
    expect(blocked.content[0].text).toContain('archived vehicles cannot be set as default');
    expect(state.updated).toHaveLength(0);
    expect(state.batchUpdates).toHaveLength(0);

    const unarchived = await tools.update_vehicle.fn({ vehicleId: 'v2', isArchived: false, isDefault: true });
    expect(unarchived.isError).toBeUndefined();
    expect(state.batchUpdates).toEqual([
      { id: 'v1', data: { isDefault: false } },
      { id: 'v2', data: { isArchived: false, isDefault: true } },
    ]);
    expect(state.batchCommits).toBe(1);
  });

  it('delete_vehicle requires write:vehicles scope and ownership', async () => {
    const readOnly = captureVehicleTools(['read:vehicles']);
    const unauth = await readOnly.delete_vehicle.fn({ vehicleId: 'v1', confirm: true });
    expect(unauth.isError).toBe(true);

    const tools = captureVehicleTools();
    const foreign = await tools.delete_vehicle.fn({ vehicleId: 'other', confirm: true });
    expect(foreign.isError).toBe(true);
    expect(state.deleted).toHaveLength(0);
  });

  it('delete_vehicle enforces confirm: true in inputSchema', () => {
    const tools = captureVehicleTools();
    expect(tools.delete_vehicle.def.inputSchema.confirm.safeParse(true).success).toBe(true);
    expect(tools.delete_vehicle.def.inputSchema.confirm.safeParse(false).success).toBe(false);
  });

  it('delete_vehicle refuses when vehicle has fuel logs or maintenance logs and deletes when both are empty', async () => {
    const tools = captureVehicleTools();

    state.fuelLogCount = 2;
    state.maintenanceLogCount = 0;
    const blockedByFuel = await tools.delete_vehicle.fn({ vehicleId: 'v1', confirm: true });
    expect(blockedByFuel.isError).toBe(true);
    expect(blockedByFuel.content[0].text).toContain(
      'Error: vehicle v1 still has 2 fuel log(s) and 0 maintenance log(s)',
    );
    expect(state.deleted).toHaveLength(0);
    expect(state.countQueries).toEqual([
      { col: 'fuelLogs', filters: [['userId', 'u1'], ['vehicleId', 'v1']] },
      { col: 'maintenanceLogs', filters: [['userId', 'u1'], ['vehicleId', 'v1']] },
    ]);

    state.fuelLogCount = 0;
    state.maintenanceLogCount = 3;
    const blockedByMaintenance = await tools.delete_vehicle.fn({ vehicleId: 'v1', confirm: true });
    expect(blockedByMaintenance.isError).toBe(true);
    expect(blockedByMaintenance.content[0].text).toContain(
      'Error: vehicle v1 still has 0 fuel log(s) and 3 maintenance log(s)',
    );
    expect(state.deleted).toHaveLength(0);

    state.fuelLogCount = 0;
    state.maintenanceLogCount = 0;
    const ok = await tools.delete_vehicle.fn({ vehicleId: 'v3', confirm: true });
    expect(ok.isError).toBeUndefined();
    expect(state.deleted).toEqual(['v3']);
  });
});
