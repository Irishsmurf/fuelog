// src/pages/PlacesPage.tsx
import React, { useEffect, useMemo, useState } from 'react';
import { localizeStation } from '@fuelog/core';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  AlertCircle,
  Fuel,
  Layers,
  Loader,
  Map as MapIcon,
  Search,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useFuelLocations, useUserStations } from '../data/placesHooks';
import { useUnits } from '../hooks/useUnits';
import { Coordinates, getCurrentPosition } from '../utils/locationService';
import type { Log, Station } from '../utils/types';
import FuelMapCanvas, { type StationGroup, type ViewMode } from '../components/map/FuelMapCanvas';
import StationTable from '../components/StationTable';
import StationDetail from '../components/StationDetail';

export interface PlacesPageProps {
  initialView?: 'map' | 'list';
}

const NO_LOGS: Log[] = [];
const NO_STATIONS: Station[] = [];

const getIsDesktopViewport = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(min-width: 768px)').matches
    : true;

const PlacesPage: React.FC<PlacesPageProps> = ({ initialView = 'map' }) => {
  const { t } = useTranslation();
  const { user } = useAuth();
  const uid = user?.uid;

  const { homeCurrency, currencySymbol, distanceUnit } = useUnits();
  const locationsQuery = useFuelLocations(uid);
  const locations = locationsQuery.data ?? NO_LOGS;
  const stationsQuery = useUserStations(uid, locations);
  const stations = stationsQuery.data ?? NO_STATIONS;

  const [mobileView, setMobileView] = useState<'map' | 'list'>(initialView);
  const [prevInitialView, setPrevInitialView] = useState<'map' | 'list'>(initialView);
  if (prevInitialView !== initialView) {
    setPrevInitialView(initialView);
    setMobileView(initialView);
  }

  const [viewMode, setViewMode] = useState<ViewMode>('cluster');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedStationId, setSelectedStationId] = useState<string | null>(null);
  const [geoOrigin, setGeoOrigin] = useState<Coordinates | null>(null);
  const [isDesktopViewport, setIsDesktopViewport] = useState(getIsDesktopViewport);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mediaQuery = window.matchMedia('(min-width: 768px)');
    const onChange = (event: MediaQueryListEvent) => setIsDesktopViewport(event.matches);
    mediaQuery.addEventListener?.('change', onChange);
    return () => mediaQuery.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    let cancelled = false;
    getCurrentPosition().then((position) => {
      if (!cancelled && position) {
        setGeoOrigin(position);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!selectedStationId) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setSelectedStationId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedStationId]);

  const fallbackOrigin = useMemo<Coordinates | null>(() => {
    const firstWithCoords = locations.find(
      (loc) => typeof loc.latitude === 'number' && typeof loc.longitude === 'number',
    );
    return firstWithCoords
      ? { latitude: firstWithCoords.latitude!, longitude: firstWithCoords.longitude! }
      : null;
  }, [locations]);

  const origin = geoOrigin ?? fallbackOrigin;

  const validLocations = useMemo(
    () => locations.filter((loc) => loc.latitude !== undefined && loc.longitude !== undefined),
    [locations],
  );

  const localizedStations = useMemo(
    () => stations.map((station) => localizeStation(station, homeCurrency)),
    [stations, homeCurrency],
  );

  const filteredStations = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return localizedStations;
    return localizedStations.filter((station) => {
      const name = station.name.toLowerCase();
      const brand = (station.brand ?? '').toLowerCase();
      const address = (station.address ?? '').toLowerCase();
      return name.includes(query) || brand.includes(query) || address.includes(query);
    });
  }, [localizedStations, searchQuery]);

  const stationGroups = useMemo(() => {
    const stationsById = new Map(localizedStations.map((station) => [station.id, station]));
    const groups: Record<string, StationGroup> = {};
    validLocations.forEach((log) => {
      const key = log.stationId
        ? `station-${log.stationId}`
        : `coord-${log.latitude!.toFixed(4)}_${log.longitude!.toFixed(4)}`;
      if (!groups[key]) {
        groups[key] = {
          logs: [],
          station: log.stationId ? stationsById.get(log.stationId) : undefined,
        };
      }
      groups[key].logs.push(log);
    });
    return groups;
  }, [validLocations, localizedStations]);

  const selectedStation = useMemo(
    () => localizedStations.find((station) => station.id === selectedStationId) ?? null,
    [localizedStations, selectedStationId],
  );

  const isLoading =
    Boolean(uid) &&
    (locationsQuery.isLoading || (locations.length > 0 && stationsQuery.isLoading));

  if (isLoading) {
    return (
      <div className="fixed inset-x-0 top-[61px] sm:top-[65px] bottom-16 sm:bottom-[53px] z-10 flex flex-col justify-center items-center gap-3 bg-gray-50 dark:bg-brand-dark-surface">
        <Loader className="w-8 h-8 animate-spin text-brand-primary" aria-hidden="true" />
        <p className="text-sm text-gray-700 dark:text-gray-300">{t('common.loadingMapData')}</p>
      </div>
    );
  }

  if (locationsQuery.isError || stationsQuery.isError) {
    return (
      <div className="fixed inset-x-0 top-[61px] sm:top-[65px] bottom-16 sm:bottom-[53px] z-10 flex flex-col justify-center items-center px-4 text-center bg-gray-50 dark:bg-brand-dark-surface text-red-700 dark:text-red-400">
        <AlertCircle className="w-12 h-12 mb-2" aria-hidden="true" />
        <p>{t('places.loadError')}</p>
      </div>
    );
  }

  return (
    <div className="fixed inset-x-0 top-[61px] sm:top-[65px] bottom-16 sm:bottom-[53px] z-10 flex flex-col md:flex-row bg-gray-50 dark:bg-brand-dark-surface overflow-hidden">
      {/* Mobile view switcher bar (<768px) */}
      <div className="md:hidden shrink-0 px-3 py-2 border-b border-gray-200 dark:border-gray-700/60 bg-white/95 dark:bg-gray-800/95 backdrop-blur flex flex-wrap items-center justify-between gap-2 z-20">
        <div
          role="group"
          aria-label={t('nav.places')}
          className="bg-white dark:bg-gray-800 rounded-lg shadow-sm border border-gray-200 dark:border-gray-700/60 flex overflow-hidden"
        >
          <button
            type="button"
            aria-pressed={mobileView === 'map'}
            onClick={() => setMobileView('map')}
            className={`px-3 py-1.5 text-sm font-medium flex items-center transition-colors ${
              mobileView === 'map'
                ? 'text-amber-700 dark:text-brand-primary shadow-[inset_0_0_0_1px_var(--color-brand-primary)]'
                : 'text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700'
            }`}
          >
            <MapIcon className="w-4 h-4 mr-1.5" aria-hidden="true" />
            {t('nav.map')}
          </button>
          <button
            type="button"
            aria-pressed={mobileView === 'list'}
            onClick={() => setMobileView('list')}
            className={`px-3 py-1.5 text-sm font-medium flex items-center transition-colors ${
              mobileView === 'list'
                ? 'text-amber-700 dark:text-brand-primary shadow-[inset_0_0_0_1px_var(--color-brand-primary)]'
                : 'text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700'
            }`}
          >
            <Fuel className="w-4 h-4 mr-1.5" aria-hidden="true" />
            {t('nav.stations')}
          </button>
        </div>
      </div>

      {/* Station list sidebar (desktop always visible; mobile when list view active) */}
      <aside
        data-testid="places-sidebar"
        className={`${
          mobileView === 'list' ? 'flex flex-1 min-h-0' : 'hidden'
        } md:flex md:flex-none md:w-80 lg:w-96 shrink-0 border-r border-gray-200 dark:border-gray-700/60 flex-col bg-gray-50 dark:bg-brand-dark-surface overflow-hidden`}
      >
        <div className="p-3 border-b border-gray-200 dark:border-gray-700/60 bg-white dark:bg-gray-800 space-y-2 shrink-0">
          <div className="relative">
            <Search
              className="w-4 h-4 text-gray-500 dark:text-gray-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('places.searchPlaceholder')}
              aria-label={t('places.searchPlaceholder')}
              className="nocturne-input pl-9"
            />
          </div>
          <p className="text-xs font-medium text-gray-700 dark:text-gray-400">
            {t('places.stationCount', { count: filteredStations.length })}
          </p>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-3">
          {localizedStations.length === 0 ? (
            <div className="nocturne-card p-6 text-center text-gray-700 dark:text-gray-300">
              <p>{t('stations.noStationsFound')}</p>
            </div>
          ) : filteredStations.length === 0 ? (
            <div className="nocturne-card p-6 text-center text-gray-700 dark:text-gray-300">
              <p>{t('places.noMatches')}</p>
            </div>
          ) : (
            <StationTable
              stations={filteredStations}
              onSelectStation={setSelectedStationId}
              selectedStationId={selectedStationId}
              origin={origin}
              distanceUnit={distanceUnit}
            />
          )}
        </div>
      </aside>

      {/* Interactive map pane (desktop always visible; mobile when map view active) */}
      <section
        data-testid="places-map-pane"
        className={`${
          mobileView === 'map' ? 'flex' : 'hidden'
        } md:flex relative flex-1 min-w-0 min-h-0 overflow-hidden`}
      >
        <FuelMapCanvas
          groups={stationGroups}
          points={validLocations}
          viewMode={viewMode}
          currencySymbol={currencySymbol}
          onSelectStation={setSelectedStationId}
          isVisible={isDesktopViewport || mobileView === 'map'}
          recheckTrigger={mobileView}
        />

        <div className="absolute top-3 inset-x-3 z-20 flex flex-col gap-2 pointer-events-none">
          <div className="pointer-events-auto self-start bg-white/90 dark:bg-gray-800/90 backdrop-blur rounded-lg shadow-md border border-gray-200 dark:border-gray-700/60 flex overflow-hidden">
            <button
              type="button"
              aria-pressed={viewMode === 'cluster'}
              onClick={() => setViewMode('cluster')}
              className={`px-3 py-1.5 text-sm font-medium flex items-center transition-colors ${
                viewMode === 'cluster'
                  ? 'text-amber-700 dark:text-brand-primary shadow-[inset_0_0_0_1px_var(--color-brand-primary)]'
                  : 'text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700'
              }`}
            >
              <Layers className="w-4 h-4 mr-1.5" aria-hidden="true" />
              {t('map.clusters')}
            </button>
            <button
              type="button"
              aria-pressed={viewMode === 'heatmap'}
              onClick={() => setViewMode('heatmap')}
              className={`px-3 py-1.5 text-sm font-medium flex items-center transition-colors ${
                viewMode === 'heatmap'
                  ? 'text-amber-700 dark:text-brand-primary shadow-[inset_0_0_0_1px_var(--color-brand-primary)]'
                  : 'text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700'
              }`}
            >
              <Activity className="w-4 h-4 mr-1.5" aria-hidden="true" />
              {t('map.heatmap')}
            </button>
          </div>

          {validLocations.length === 0 && (
            <div className="self-center pointer-events-auto bg-white/90 dark:bg-gray-800/90 backdrop-blur px-4 py-2 rounded-full shadow-md border border-gray-200 dark:border-gray-700 flex items-center">
              <AlertCircle className="w-4 h-4 mr-2 text-yellow-500 shrink-0" aria-hidden="true" />
              <span className="text-sm text-gray-700 dark:text-gray-300">{t('places.emptyMap')}</span>
            </div>
          )}
        </div>
      </section>

      {/* Station detail drawer (desktop) / fixed bottom sheet (mobile) */}
      {selectedStationId && (
        <>
          <div
            data-testid="station-detail-backdrop"
            className="fixed inset-0 bottom-16 sm:bottom-[53px] z-[1090] bg-black/40 md:hidden"
            onClick={() => setSelectedStationId(null)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-label={selectedStation?.name ?? t('nav.stations')}
            data-testid="station-detail-panel"
            className="fixed inset-x-0 bottom-16 sm:bottom-[53px] z-[1100] max-h-[68vh] md:absolute md:inset-y-3 md:right-3 md:left-auto md:bottom-3 md:max-h-none md:max-w-sm lg:max-w-lg md:w-full md:z-30 nocturne-card rounded-t-2xl md:rounded-xl shadow-2xl border-t md:border flex flex-col overflow-hidden"
          >
            <div className="flex items-center justify-end px-3 py-2 border-b border-gray-200 dark:border-gray-700/60 shrink-0">
              <button
                type="button"
                onClick={() => setSelectedStationId(null)}
                aria-label={t('places.closeDetail')}
                className="p-1.5 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-2">
              <div>
                <StationDetail key={selectedStationId} stationId={selectedStationId} />
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};

export default PlacesPage;
