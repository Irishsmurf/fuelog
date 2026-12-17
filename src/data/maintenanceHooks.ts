// React Query hooks for maintenance logs. Mutations invalidate everything
// under ['maintenance', uid].
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { maintenanceKeys } from './keys';
import {
  addMaintenanceLog,
  deleteMaintenanceLog,
  fetchMaintenanceLogs,
  updateMaintenanceLog,
  type MaintenanceLogUpdate,
  type NewMaintenanceLog,
} from './maintenance';

/** Fetches maintenance logs for `userId`, optionally filtered by `vehicleId`. */
export function useMaintenanceLogs(userId: string | undefined, vehicleId?: string) {
  return useQuery({
    queryKey: maintenanceKeys.list(userId, vehicleId),
    queryFn: () => fetchMaintenanceLogs(userId!, vehicleId),
    enabled: !!userId,
  });
}

function useInvalidateMaintenance(userId: string | undefined) {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: maintenanceKeys.all(userId) });
  };
}

/** Adds a new maintenance log and invalidates cached maintenance queries. */
export function useAddMaintenanceLog(userId: string | undefined) {
  const invalidate = useInvalidateMaintenance(userId);
  return useMutation({
    mutationFn: (record: NewMaintenanceLog) => addMaintenanceLog(record),
    // Never pause offline: addMaintenanceLog queues the write and resolves right away.
    networkMode: 'always',
    onSuccess: invalidate,
  });
}

/** Updates an existing maintenance log and invalidates cached maintenance queries. */
export function useUpdateMaintenanceLog(userId: string | undefined) {
  const invalidate = useInvalidateMaintenance(userId);
  return useMutation({
    mutationFn: ({ id, updates }: { id: string; updates: MaintenanceLogUpdate }) =>
      updateMaintenanceLog(id, updates),
    networkMode: 'always',
    onSuccess: invalidate,
  });
}

/** Deletes a maintenance log (and optional receipt) and invalidates cached maintenance queries. */
export function useDeleteMaintenanceLog(userId: string | undefined) {
  const invalidate = useInvalidateMaintenance(userId);
  return useMutation({
    mutationFn: ({ id, receiptUrl }: { id: string; receiptUrl?: string }) =>
      deleteMaintenanceLog(id, receiptUrl),
    onSuccess: invalidate,
  });
}
