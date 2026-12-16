// src/components/FuelMapPage.tsx
import React, { useState, useEffect, useMemo } from 'react';
import { localizeStation } from '@fuelog/core';
import { Link, useInRouterContext } from 'react-router-dom';
import { useHomeCurrency } from '../hooks/useHomeCurrency';
import { AlertCircle, Loader, Layers, Activity, Map as MapIcon, Fuel } from 'lucide-react';
import FuelMapCanvas, { type StationGroup, type ViewMode } from './map/FuelMapCanvas';

import { fetchFuelLocations, fetchUserStations } from '../firebase/firestoreService';
import { Log, Station } from '../utils/types';
import { useTranslation } from 'react-i18next';

const FuelMapPage: React.FC = () => {
  const { t } = useTranslation();
  const inRouter = useInRouterContext();
  const { code: homeCurrency, symbol: currencySymbol } = useHomeCurrency();
  const [locations, setLocations] = useState<Log[]>([]);
  const [stations, setStations] = useState<Station[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('cluster');

  useEffect(() => {
    const loadData = async () => {
      setLoading(true);
      setError(null);
      try {
        const logs = await fetchFuelLocations();
        setLocations(logs);

        const stationData = await fetchUserStations(logs);
        setStations(stationData);
      } catch (err) {
        setError("Failed to load map data.");
        console.error(err);
      } finally {
        setLoading(false);
      }
    };
    loadData();
  }, []);

  const validLocations = useMemo(() => {
    return locations.filter(loc => loc.latitude !== undefined && loc.longitude !== undefined);
  }, [locations]);

  // Group logs by stationId — the canonical grouping key, since a station's
  // stored coordinates and a log's raw GPS reading are independent values
  // that don't reliably round to the same key. Logs with no stationId
  // (pre-station-association logs, or low-GPS-accuracy logs that skipped
  // association) fall back to coordinate-rounding so they still appear on
  // the map, grouped separately and flagged as unassigned.
  const stationGroups = useMemo(() => {
    const stationsById = new Map(stations.map(s => [s.id, localizeStation(s, homeCurrency)]));

    const groups: Record<string, StationGroup> = {};
    validLocations.forEach(log => {
      const key = log.stationId
        ? `station-${log.stationId}`
        : `coord-${log.latitude!.toFixed(4)}_${log.longitude!.toFixed(4)}`;
      if (!groups[key]) {
        groups[key] = { logs: [], station: log.stationId ? stationsById.get(log.stationId) : undefined };
      }
      groups[key].logs.push(log);
    });
    return groups;
  }, [validLocations, stations, homeCurrency]);

  if (loading) {
    return (
      <div className="fixed inset-x-0 top-0 bottom-16 sm:bottom-0 z-0 flex justify-center items-center bg-gray-50 dark:bg-brand-dark-surface">
        <Loader className="w-8 h-8 animate-spin text-brand-primary" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="fixed inset-x-0 top-0 bottom-16 sm:bottom-0 z-0 flex flex-col justify-center items-center bg-gray-50 dark:bg-brand-dark-surface text-red-500 dark:text-red-400">
        <AlertCircle className="w-12 h-12 mb-2" />
        <p>{error}</p>
      </div>
    );
  }

  return (
    <div className="fixed inset-x-0 top-0 bottom-16 sm:bottom-0 z-0 overflow-hidden">
      <FuelMapCanvas groups={stationGroups} points={validLocations} viewMode={viewMode} currencySymbol={currencySymbol} />

      <div className="absolute top-20 inset-x-4 z-[1000] flex flex-col gap-2 pointer-events-none">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="pointer-events-auto bg-white/90 dark:bg-gray-800/90 backdrop-blur rounded-lg shadow-md border border-gray-200 dark:border-gray-700/60 flex overflow-hidden">
            <span
              aria-current="page"
              className="px-3 py-1.5 text-sm font-medium flex items-center text-amber-700 dark:text-brand-primary shadow-[inset_0_0_0_1px_var(--color-brand-primary)]"
            >
              <MapIcon className="w-4 h-4 mr-1.5" aria-hidden="true" />
              {t('nav.map')}
            </span>
            {inRouter ? (
              <Link
                to="/stations"
                className="px-3 py-1.5 text-sm font-medium flex items-center text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
              >
                <Fuel className="w-4 h-4 mr-1.5" aria-hidden="true" />
                {t('nav.stations')}
              </Link>
            ) : (
              <a
                href="/stations"
                className="px-3 py-1.5 text-sm font-medium flex items-center text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
              >
                <Fuel className="w-4 h-4 mr-1.5" aria-hidden="true" />
                {t('nav.stations')}
              </a>
            )}
          </div>

          <div className="pointer-events-auto bg-white/90 dark:bg-gray-800/90 backdrop-blur rounded-lg shadow-md border border-gray-200 dark:border-gray-700/60 flex overflow-hidden">
            <button
              onClick={() => setViewMode('cluster')}
              className={`px-3 py-1.5 text-sm font-medium flex items-center ${viewMode === 'cluster' ? 'text-brand-primary-hover dark:text-brand-primary shadow-[inset_0_0_0_1px_var(--color-brand-primary)]' : 'text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700'}`}
            >
              <Layers className="w-4 h-4 mr-1.5" />
              {t('map.clusters', 'Clusters')}
            </button>
            <button
              onClick={() => setViewMode('heatmap')}
              className={`px-3 py-1.5 text-sm font-medium flex items-center ${viewMode === 'heatmap' ? 'text-brand-primary-hover dark:text-brand-primary shadow-[inset_0_0_0_1px_var(--color-brand-primary)]' : 'text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700'}`}
            >
              <Activity className="w-4 h-4 mr-1.5" />
              {t('map.heatmap', 'Heatmap')}
            </button>
          </div>
        </div>

        {validLocations.length === 0 && (
          <div className="self-center pointer-events-auto bg-white/90 dark:bg-gray-800/90 backdrop-blur px-4 py-2 rounded-full shadow-md border border-gray-200 dark:border-gray-700 flex items-center">
            <AlertCircle className="w-4 h-4 mr-2 text-yellow-500 shrink-0" />
            <span className="text-sm text-gray-700 dark:text-gray-300">No fuel logs with location data found.</span>
          </div>
        )}
      </div>
    </div>
  );
};

export default FuelMapPage;
