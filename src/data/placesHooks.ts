// React Query hooks for Places (fuel log coordinates and stations).
// Keys live under ['logs', uid], so log mutations automatically invalidate them.
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchFuelLocations, fetchUserStations } from '../firebase/firestoreService';
import { logKeys } from './keys';
import type { Log } from '../utils/types';

/** All fuel logs with recorded coordinates for the signed-in user. */
export function useFuelLocations(userId: string | undefined) {
  return useQuery({
    queryKey: logKeys.locations(userId),
    queryFn: () => fetchFuelLocations(),
    enabled: !!userId,
  });
}

/** Unique stations referenced by `logs`, keyed stably by count and sorted IDs. */
export function useUserStations(userId: string | undefined, logs: Log[]) {
  const stationIdsKey = useMemo(
    () =>
      Array.from(
        new Set(logs.map((log) => log.stationId).filter((id): id is string => Boolean(id))),
      )
        .sort()
        .join(','),
    [logs],
  );

  return useQuery({
    queryKey: logKeys.userStations(userId, logs.length, stationIdsKey),
    queryFn: () => fetchUserStations(logs),
    enabled: !!userId && logs.length > 0,
  });
}
