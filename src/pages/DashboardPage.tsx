// src/pages/DashboardPage.tsx
import { JSX, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useVehicles } from '../data/vehicleHooks';
import { useLogsSince } from '../data/logHooks';
import { useMaintenanceLogs } from '../data/maintenanceHooks';
import { useLifetimeStats, useVehicleComparison } from '../data/statsHooks';
import { useUserStations } from '../data/placesHooks';
import { buildTrendChartData, windowStart } from '../data/stats';
import { useUnits } from '../hooks/useUnits';
import MonthSummary from '../components/dashboard/MonthSummary';
import InsightsSection from '../components/dashboard/InsightsSection';
import TcoAndMaintenanceCard from '../components/dashboard/TcoAndMaintenanceCard';
import LifetimeStatsCards from '../components/dashboard/LifetimeStatsCards';
import TrendCharts from '../components/dashboard/TrendCharts';
import VehicleComparisonChart from '../components/dashboard/VehicleComparisonChart';
import type { Log, MaintenanceLog, Station, Vehicle } from '../utils/types';

const MONTHS_BACK = 6;
const NO_LOGS: Log[] = [];
const NO_MAINTENANCE_LOGS: MaintenanceLog[] = [];
const NO_VEHICLES: Vehicle[] = [];
const NO_STATIONS: Station[] = [];

function DashboardPage(): JSX.Element {
    const { user, profile } = useAuth();
    const { theme } = useTheme();
    const { t } = useTranslation();
    const uid = user?.uid;
    const homeCurrency =
        typeof profile?.homeCurrency === 'string' && profile.homeCurrency.trim()
            ? profile.homeCurrency.trim()
            : 'EUR';
    const monthlyBudget = profile?.monthlyBudget ?? null;

    const { currencySymbol, efficiencyUnit, efficiencyLabel, distanceUnit } = useUnits();

    const [selectedVehicleId, setSelectedVehicleId] = useState<string>('');
    // Fixed for the page's lifetime so the query key stays stable.
    const since = useMemo(() => windowStart(MONTHS_BACK), []);

    // Include archived vehicles so InsightsSection filters out their logs from anomaly detection.
    const vehiclesQuery = useVehicles(uid, { includeArchived: true });
    const logsQuery = useLogsSince(uid, since, selectedVehicleId || undefined);
    const maintenanceQuery = useMaintenanceLogs(uid, selectedVehicleId || undefined);
    const lifetimeQuery = useLifetimeStats(uid, selectedVehicleId || undefined);
    const allVehicles = vehiclesQuery.data ?? NO_VEHICLES;
    const activeVehicles = useMemo(
        () => allVehicles.filter((v) => !v.isArchived),
        [allVehicles],
    );
    const comparisonQuery = useVehicleComparison(uid, activeVehicles);

    const logs = logsQuery.data ?? NO_LOGS;
    const maintenanceLogs = maintenanceQuery.data ?? NO_MAINTENANCE_LOGS;
    const safeVehicles = !vehiclesQuery.isPending ? allVehicles : NO_VEHICLES;
    const stationsQuery = useUserStations(uid, logs);
    const stations = stationsQuery.data ?? NO_STATIONS;
    const trendChartData = useMemo(() => buildTrendChartData(logs, efficiencyUnit), [logs, efficiencyUnit]);
    const comparison = activeVehicles.length >= 2 ? comparisonQuery.data ?? [] : [];

    if (logsQuery.isError || vehiclesQuery.isError) {
        return (
            <div className="text-center py-10 px-4">
                <p className="text-red-600 bg-red-100 p-4 rounded-md">
                    {!navigator.onLine
                        ? t('dashboard.offlineError', { defaultValue: 'You are offline. Please check your connection and try again.' })
                        : t('dashboard.loadError', { defaultValue: 'Failed to load dashboard data. Please try again.' })}
                </p>
            </div>
        );
    }

    if (!!uid && (logsQuery.isPending || vehiclesQuery.isPending)) {
        return (
            <div className="text-center py-8">
                <div className="animate-spin rounded-full h-10 w-10 border-2 border-gray-200 dark:border-gray-700 border-t-brand-primary mx-auto"></div>
                <p className="mt-2 text-sm text-gray-500 animate-pulse">{t('dashboard.loading', { defaultValue: 'Loading dashboard...' })}</p>
            </div>
        );
    }

    return (
        <div className="container mx-auto max-w-3xl px-4 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <h2 className="text-2xl font-medium tracking-tight text-gray-900 dark:text-gray-100">{t('dashboard.title', { defaultValue: 'Dashboard' })}</h2>

                {activeVehicles.length > 1 && (
                    <div className="w-full sm:w-56">
                        <label htmlFor="dashboard-vehicle" className="sr-only">{t('dashboard.fields.vehicle', { defaultValue: 'Vehicle' })}</label>
                        <select
                            id="dashboard-vehicle"
                            value={selectedVehicleId}
                            onChange={(e) => setSelectedVehicleId(e.target.value)}
                            className="nocturne-input cursor-pointer"
                        >
                            <option value="">{t('dashboard.fields.allVehicles', { defaultValue: 'All Vehicles' })}</option>
                            {activeVehicles.map(v => (
                                <option key={v.id} value={v.id}>{v.name} ({v.make})</option>
                            ))}
                        </select>
                    </div>
                )}
            </div>

            {logs.length === 0 ? (
                <>
                    <div className="bg-gray-50 dark:bg-gray-900/40 border border-gray-100 dark:border-gray-700 rounded-xl p-8 text-center space-y-2">
                        <p className="text-gray-700 dark:text-gray-300 font-medium">{t('dashboard.emptyState.heading', { defaultValue: 'No fuel logs yet' })}</p>
                        <p className="text-gray-500 dark:text-gray-400 text-sm">{t('dashboard.emptyState.subtext', { defaultValue: 'Log your first fill-up to see your spending summary here.' })}</p>
                    </div>
                    {(maintenanceLogs.length > 0 || activeVehicles.length > 0) && (
                        <TcoAndMaintenanceCard
                            fuelLogs={logs}
                            maintenanceLogs={maintenanceLogs}
                            vehicles={safeVehicles}
                            selectedVehicleId={selectedVehicleId}
                            lifetimeFuelSummary={lifetimeQuery.data}
                            currencySymbol={currencySymbol}
                            distanceUnit={distanceUnit}
                        />
                    )}
                </>
            ) : (
                <>
                    <MonthSummary logs={logs} monthsBack={MONTHS_BACK} currencySymbol={currencySymbol} theme={theme} />
                    {(!uid || !vehiclesQuery.isPending) && (
                        <InsightsSection
                            logs={logs}
                            vehicles={allVehicles}
                            stations={stations}
                            homeCurrency={homeCurrency}
                            monthlyBudget={monthlyBudget}
                            currencySymbol={currencySymbol}
                            efficiencyUnit={efficiencyUnit}
                            efficiencyLabel={efficiencyLabel}
                        />
                    )}
                    <TcoAndMaintenanceCard
                        fuelLogs={logs}
                        maintenanceLogs={maintenanceLogs}
                        vehicles={safeVehicles}
                        selectedVehicleId={selectedVehicleId}
                        lifetimeFuelSummary={lifetimeQuery.data}
                        currencySymbol={currencySymbol}
                        distanceUnit={distanceUnit}
                    />
                    {lifetimeQuery.data && <LifetimeStatsCards stats={lifetimeQuery.data} currencySymbol={currencySymbol} distanceUnit={distanceUnit} />}
                    {trendChartData.length > 1 && <TrendCharts data={trendChartData} currencySymbol={currencySymbol} theme={theme} efficiencyLabel={efficiencyLabel} />}
                    {comparison.length >= 2 && <VehicleComparisonChart data={comparison} currencySymbol={currencySymbol} theme={theme} efficiencyUnit={efficiencyUnit} efficiencyLabel={efficiencyLabel} />}
                </>
            )}
        </div>
    );
}

export default DashboardPage;
