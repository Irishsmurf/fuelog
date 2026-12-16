// src/pages/StationsPage.tsx
import React, { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useInRouterContext } from 'react-router-dom';
import { Loader, AlertCircle, Map as MapIcon, Fuel } from 'lucide-react';

import { fetchFuelLocations, fetchUserStations } from '../firebase/firestoreService';
import { Station } from '../utils/types';
import { Coordinates, getCurrentPosition } from '../utils/locationService';
import StationTable from '../components/StationTable'; // Will create this component
import StationDetail from '../components/StationDetail'; // Will create this component

const StationsPage: React.FC = () => {
    const { t } = useTranslation();
    const inRouter = useInRouterContext();
    const [stations, setStations] = useState<Station[]>([]);
    const [loading, setLoading] = useState<boolean>(true);
    const [error, setError] = useState<string | null>(null);
    const [selectedStationId, setSelectedStationId] = useState<string | null>(null);
    const [origin, setOrigin] = useState<Coordinates | null>(null);
    // Geolocation should always win over the fallback, regardless of which
    // resolves first; this guards the fallback from clobbering a real fix.
    const hasGeolocationFix = useRef(false);

    useEffect(() => {
        const loadStations = async () => {
            setLoading(true);
            setError(null);
            try {
                const logs = await fetchFuelLocations();
                const userStations = await fetchUserStations(logs);
                setStations(userStations);
                // Fallback origin: the most recent fill-up location (logs are
                // ordered timestamp desc and pre-filtered to have coordinates).
                const lastLog = logs[0];
                if (!hasGeolocationFix.current && lastLog?.latitude !== undefined && lastLog?.longitude !== undefined) {
                    setOrigin({ latitude: lastLog.latitude, longitude: lastLog.longitude });
                }
            } catch (err) {
                console.error("Failed to load stations:", err);
                setError(t('stations.errorLoading'));
            } finally {
                setLoading(false);
            }
        };

        loadStations();
    }, [t]);

    useEffect(() => {
        let cancelled = false;
        getCurrentPosition().then((position) => {
            if (!cancelled && position) {
                hasGeolocationFix.current = true;
                setOrigin(position);
            }
        });
        return () => { cancelled = true; };
    }, []);

    const handleSelectStation = (stationId: string) => {
        setSelectedStationId(stationId);
    };

    if (loading) {
        return (
            <div className="flex flex-col items-center justify-center h-64 text-gray-500 dark:text-gray-400">
                <Loader className="w-8 h-8 animate-spin mb-2" />
                <p>{t('stations.loading')}</p>
            </div>
        );
    }

    if (error) {
        return (
            <div className="flex flex-col items-center justify-center h-64 text-red-500 dark:text-red-400 bg-red-50 dark:bg-red-900/20 rounded-lg border border-red-200 dark:border-red-800 m-4">
                <AlertCircle className="w-8 h-8 mb-2" />
                <p>{error}</p>
            </div>
        );
    }

    return (
        <div className="p-4 sm:p-6 lg:p-8">
            <div className="flex flex-wrap items-center justify-between gap-4 mb-6">
                <h1 className="text-2xl sm:text-3xl font-medium tracking-tight text-gray-900 dark:text-gray-100">{t('stations.title')}</h1>
                <div className="bg-white/90 dark:bg-gray-800/90 backdrop-blur rounded-lg shadow-sm border border-gray-200 dark:border-gray-700/60 flex overflow-hidden">
                    {inRouter ? (
                        <Link
                            to="/places"
                            className="px-3 py-1.5 text-sm font-medium flex items-center text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
                        >
                            <MapIcon className="w-4 h-4 mr-1.5" aria-hidden="true" />
                            {t('nav.map')}
                        </Link>
                    ) : (
                        <a
                            href="/places"
                            className="px-3 py-1.5 text-sm font-medium flex items-center text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
                        >
                            <MapIcon className="w-4 h-4 mr-1.5" aria-hidden="true" />
                            {t('nav.map')}
                        </a>
                    )}
                    <span
                        aria-current="page"
                        className="px-3 py-1.5 text-sm font-medium flex items-center text-amber-700 dark:text-brand-primary shadow-[inset_0_0_0_1px_var(--color-brand-primary)]"
                    >
                        <Fuel className="w-4 h-4 mr-1.5" aria-hidden="true" />
                        {t('nav.stations')}
                    </span>
                </div>
            </div>
            
            {stations.length === 0 ? (
                <div className="nocturne-card p-6 text-center text-gray-600 dark:text-gray-300">
                    <p>{t('stations.noStationsFound')}</p>
                </div>
            ) : (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                    <div className="md:col-span-1">
                        <StationTable
                            stations={stations}
                            onSelectStation={handleSelectStation}
                            selectedStationId={selectedStationId}
                            origin={origin}
                        />
                    </div>
                    <div className="md:col-span-2">
                        {selectedStationId ? (
                            <StationDetail stationId={selectedStationId} />
                        ) : (
                            <div className="nocturne-card p-6 text-center text-gray-600 dark:text-gray-300">
                                <p>{t('stations.selectStationPrompt')}</p>
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
};

export default StationsPage;