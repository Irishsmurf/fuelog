// src/pages/HistoryPage.tsx
import { JSX, useMemo, useState } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useInRouterContext, useSearchParams } from 'react-router-dom';
import { buildCanonicalBrandList, computeLogEfficiencies, normalizeBrandName } from '@fuelog/core';
import { ArrowRight, FileSpreadsheet, FileText, MapPin, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useUnits } from '../hooks/useUnits';
import { logKeys } from '../data/keys';
import { useDeleteLog, useUpdateLog } from '../data/logHooks';
import { pickIntervalEfficiency } from '../data/stats';
import { useVehicles } from '../data/vehicleHooks';
import {
  fetchLogsPage,
  fetchAllLogs,
  matchesPurposeFilter,
  DEFAULT_PAGE_SIZE,
  type FuelLogUpdate,
  type LogFilters,
  type LogsPage,
  type LogCursor,
  type PurposeFilter,
} from '../data/logs';
import * as firestoreService from '../firebase/firestoreService';
import LogCard from '../components/LogCard';
import ReceiptModal from '../components/ReceiptModal';
import EditLogSheet from '../components/history/EditLogSheet';
import TripPurposeBadge from '../components/expenses/TripPurposeBadge';
import TaxExpenseExportModal from '../components/expenses/TaxExpenseExportModal';
import { exportLogsToPDF } from '../utils/pdfExport';
import { sanitizeUrl } from '../utils/sanitize';
import { formatDate } from '../utils/formatDate';
import type { Log, Station, Vehicle, ViewMode } from '../utils/types';

const EMPTY_BY_FILTER: Record<string, Record<string, number>> = {};

function countsEqual(
  a: Record<string, number> | undefined,
  b: Record<string, number>,
): boolean {
  if (!a) return Object.keys(b).length === 0;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) => Object.prototype.hasOwnProperty.call(b, k) && a[k] === b[k]);
}

interface HistoryPageInnerProps {
  stationId: string;
  onClearStation: () => void;
  inRouter: boolean;
}

function HistoryPageInner({
  stationId: filterStationId,
  onClearStation,
  inRouter,
}: HistoryPageInnerProps): JSX.Element {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { theme } = useTheme();
  const {
    homeCurrency,
    currencySymbol,
    efficiencyUnit,
    efficiencyLabel,
    distanceUnit,
    convertDistance,
    formatCostPerDistance,
  } = useUnits();

  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [copyStatus, setCopyStatus] = useState<
    'idle' | 'copying' | 'copied' | 'failed' | 'noData' | 'unavailable'
  >('idle');

  // Include archived vehicles so their historical logs can still be filtered.
  const vehiclesQuery = useVehicles(user?.uid, { includeArchived: true });
  const vehicles: Vehicle[] = useMemo(() => vehiclesQuery.data ?? [], [vehiclesQuery.data]);
  const updateLogMutation = useUpdateLog(user?.uid);
  const deleteLogMutation = useDeleteLog(user?.uid);
  const [filterVehicleId, setFilterVehicleId] = useState<string>('');

  const [editingLog, setEditingLog] = useState<Log | null>(null);
  const [receiptModalUrl, setReceiptModalUrl] = useState<string | null>(null);

  const [filterStartDate, setFilterStartDate] = useState<string>('');
  const [filterEndDate, setFilterEndDate] = useState<string>('');
  const [filterBrand, setFilterBrand] = useState<string>('');
  const [filterPurpose, setFilterPurpose] = useState<PurposeFilter | ''>('');
  const [isTaxModalOpen, setIsTaxModalOpen] = useState<boolean>(false);

  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    typeof window !== 'undefined' && window.innerWidth < 768 ? 'cards' : 'table',
  );

  const filters: LogFilters = useMemo(
    () => ({
      vehicleId: filterVehicleId || undefined,
      stationId: filterStationId || undefined,
      startDate: filterStartDate || undefined,
      endDate: filterEndDate || undefined,
      brand: filterBrand || undefined,
      purpose: filterPurpose || undefined,
    }),
    [filterVehicleId, filterStationId, filterStartDate, filterEndDate, filterBrand, filterPurpose],
  );

  const queryClient = useQueryClient();
  const logsQueryKey = useMemo(() => logKeys.list(user?.uid, filters), [user?.uid, filters]);
  const logsQuery = useInfiniteQuery({
    queryKey: logsQueryKey,
    enabled: !!user,
    initialPageParam: null as LogCursor | null,
    queryFn: ({ pageParam }) => fetchLogsPage(user!.uid, filters, pageParam, DEFAULT_PAGE_SIZE),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });

  const logs: Log[] = useMemo(
    () => logsQuery.data?.pages.flatMap((p) => p.logs) ?? [],
    [logsQuery.data],
  );
  const hasMore = !!logsQuery.hasNextPage;
  const isLoading = !!user && logsQuery.isPending;
  const isLoadingMore = logsQuery.isFetchingNextPage;
  const listError = logsQuery.isError
    ? !navigator.onLine
      ? t('history.offlineError')
      : t('history.loadError')
    : null;

  // Brands accumulate across pages and survive picking a brand; they reset
  // when the underlying scope (vehicle, station, date range, or purpose) changes.
  const brandScope = `${user?.uid}|${filterVehicleId}|${filterStationId}|${filterStartDate}|${filterEndDate}|${filterPurpose}`;
  const [brandState, setBrandState] = useState<{
    scope: string;
    byFilterBrand: Record<string, Record<string, number>>;
  }>({
    scope: brandScope,
    byFilterBrand: EMPTY_BY_FILTER,
  });

  const currentBrandCounts = useMemo<Record<string, number>>(() => {
    const counts: Record<string, number> = {};
    for (const page of logsQuery.data?.pages ?? []) {
      if (page.brandCounts) {
        for (const [brand, count] of Object.entries(page.brandCounts)) {
          if (typeof brand === 'string' && brand.trim() && Number.isFinite(count) && count > 0) {
            const trimmed = brand.trim();
            const prev = Object.prototype.hasOwnProperty.call(counts, trimmed) ? counts[trimmed] : 0;
            counts[trimmed] = prev + count;
          }
        }
      } else {
        for (const brand of page.brands ?? []) {
          if (typeof brand === 'string' && brand.trim()) {
            const trimmed = brand.trim();
            const prev = Object.prototype.hasOwnProperty.call(counts, trimmed) ? counts[trimmed] : 0;
            counts[trimmed] = prev + 1;
          }
        }
      }
    }
    return counts;
  }, [logsQuery.data]);

  const activeByFilter = brandState.scope === brandScope ? brandState.byFilterBrand : EMPTY_BY_FILTER;
  const prevForFilter = Object.prototype.hasOwnProperty.call(activeByFilter, filterBrand)
    ? activeByFilter[filterBrand]
    : undefined;
  const needsScopeReset = brandState.scope !== brandScope;
  const needsCountSync = !!logsQuery.data && !countsEqual(prevForFilter, currentBrandCounts);

  const effectiveByFilter = useMemo(
    () =>
      needsCountSync
        ? { ...activeByFilter, [filterBrand]: currentBrandCounts }
        : activeByFilter,
    [activeByFilter, currentBrandCounts, filterBrand, needsCountSync],
  );

  if (needsScopeReset || needsCountSync) {
    setBrandState({
      scope: brandScope,
      byFilterBrand: effectiveByFilter,
    });
  }

  const uniqueBrands = useMemo(() => {
    const merged: Record<string, number> = {};
    for (const counts of Object.values(effectiveByFilter)) {
      for (const [brand, count] of Object.entries(counts)) {
        const prev = Object.prototype.hasOwnProperty.call(merged, brand) ? merged[brand] : 0;
        merged[brand] = Math.max(prev, count);
      }
    }
    const weightedLogs: Array<{ brand: string }> = [];
    for (const [brand, count] of Object.entries(merged)) {
      const n = Math.min(Math.floor(count), 10_000);
      for (let i = 0; i < n; i++) {
        weightedLogs.push({ brand });
      }
    }
    return buildCanonicalBrandList(weightedLogs)
      .map((c) => c.label)
      .sort((a, b) => a.localeCompare(b));
  }, [effectiveByFilter]);

  const selectedBrandOption = useMemo(() => {
    if (!filterBrand) return '';
    if (uniqueBrands.includes(filterBrand)) return filterBrand;
    const normalizedTarget = normalizeBrandName(filterBrand);
    if (!normalizedTarget) return filterBrand;
    return uniqueBrands.find((b) => normalizeBrandName(b) === normalizedTarget) ?? filterBrand;
  }, [filterBrand, uniqueBrands]);

  /** Applies a local change to every cached page of the current list. */
  const updateCachedLogs = (fn: (logs: Log[]) => Log[]) => {
    queryClient.setQueryData<InfiniteData<LogsPage, LogCursor | null>>(
      logsQueryKey,
      (data) =>
        data && {
          ...data,
          pages: data.pages.map((p) => ({ ...p, logs: fn(p.logs) })),
        },
    );
  };

  // Stations referenced by the loaded logs (names and brands for the table).
  const stationIds = useMemo(
    () => Array.from(new Set(logs.map((l) => l.stationId).filter((id): id is string => !!id))).sort(),
    [logs],
  );
  const stationsQuery = useQuery({
    queryKey: ['stations', user?.uid, stationIds],
    queryFn: () => firestoreService.fetchUserStations(logs),
    enabled: logs.length > 0,
  });
  const stations: Station[] = useMemo(
    () => (logs.length > 0 ? (stationsQuery.data ?? []) : []),
    [logs.length, stationsQuery.data],
  );
  const stationError = stationsQuery.isError
    ? !navigator.onLine
      ? t('history.offlineError')
      : t('history.loadError')
    : null;
  const error = listError ?? stationError;

  const activeStationQuery = useQuery({
    queryKey: ['station', filterStationId],
    queryFn: () =>
      typeof firestoreService.fetchStationById === 'function'
        ? firestoreService.fetchStationById(filterStationId)
        : Promise.resolve(null),
    enabled: !!filterStationId && !stations.some((s) => s.id === filterStationId),
    retry: false,
  });
  const activeStationName =
    stations.find((s) => s.id === filterStationId)?.name ||
    activeStationQuery.data?.name ||
    filterStationId;

  const filteredLogs = logs;

  const efficiencyMap = useMemo(
    () =>
      computeLogEfficiencies(
        filteredLogs.map((l) => ({
          id: l.id,
          at: l.timestamp?.toMillis?.() ?? l.timestamp?.toDate?.()?.getTime?.() ?? 0,
          vehicleId: l.vehicleId,
          distanceKm: l.distanceKm,
          fuelAmountLiters: l.fuelAmountLiters,
          fillType: l.fillType,
          missedPrevious: l.missedPrevious,
        })),
      ),
    [filteredLogs],
  );

  const vehicleMap = useMemo(() => {
    const map: Record<string, string> = {};
    vehicles.forEach((v) => {
      map[v.id] = v.name;
    });
    return map;
  }, [vehicles]);

  const summaryMetrics = useMemo(() => {
    if (!filteredLogs || filteredLogs.length === 0) {
      return { totalCost: 0, totalFuel: 0, averageCost: 0 };
    }
    const totals = filteredLogs.reduce(
      (acc, log) => ({
        cost: acc.cost + (log.cost || 0),
        fuel: acc.fuel + (log.fuelAmountLiters || 0),
      }),
      { cost: 0, fuel: 0 },
    );
    return {
      totalCost: totals.cost,
      totalFuel: totals.fuel,
      averageCost: totals.fuel > 0 ? totals.cost / totals.fuel : 0,
    };
  }, [filteredLogs]);

  const loadLogsForExport = async (): Promise<Log[]> => {
    if (!user) return [];
    if (!hasMore) return filteredLogs;
    const { logs: all, truncated } = await fetchAllLogs(user.uid, filters);
    if (truncated) console.warn(`Export truncated to ${all.length} logs.`);
    return all;
  };

  const copyTableData = async () => {
    if (!filteredLogs || filteredLogs.length === 0) {
      setCopyStatus('noData');
      setTimeout(() => setCopyStatus('idle'), 2000);
      return;
    }
    if (!navigator.clipboard || !navigator.clipboard.writeText) {
      setCopyStatus('unavailable');
      setTimeout(() => setCopyStatus('idle'), 3000);
      console.error('Clipboard API not available.');
      return;
    }
    setCopyStatus('copying');
    let exportLogs: Log[];
    try {
      exportLogs = await loadLogsForExport();
    } catch (err) {
      console.error('Failed to load logs for export:', err);
      setCopyStatus('failed');
      setTimeout(() => setCopyStatus('idle'), 2000);
      return;
    }

    const exportEffMap = computeLogEfficiencies(
      exportLogs.map((l) => ({
        id: l.id,
        at: l.timestamp?.toMillis?.() ?? l.timestamp?.toDate?.()?.getTime?.() ?? 0,
        vehicleId: l.vehicleId,
        distanceKm: l.distanceKm,
        fuelAmountLiters: l.fuelAmountLiters,
        fillType: l.fillType,
        missedPrevious: l.missedPrevious,
      })),
    );

    const headers = [
      'Date',
      'Vehicle',
      'Brand',
      `Cost (${homeCurrency})`,
      `Odometer (${distanceUnit === 'mi' ? 'mi' : 'Km'})`,
      `Distance (${distanceUnit})`,
      'Fuel (L)',
      'km/L',
      'L/100km',
      'MPG (UK)',
      `Cost/${distanceUnit} (${homeCurrency})`,
    ].join('\t');

    const dataRows = exportLogs.map((log) => {
      const date = log.timestamp?.toDate();
      const dateStr = date
        ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
        : '';
      const vehicleStr = (vehicleMap[log.vehicleId || ''] || '').replace(/\t|\n|\r/g, ' ');
      const brandStr = log.brand?.replace(/\t|\n|\r/g, ' ') ?? '';
      const costStr = log.cost?.toFixed(2) ?? '';
      const odometerStr = log.odometerKm != null ? convertDistance(log.odometerKm).toFixed(0) : '';
      const distStr = log.distanceKm != null ? convertDistance(log.distanceKm).toFixed(1) : '';
      const fuelLitersStr = log.fuelAmountLiters?.toFixed(2) ?? '';
      const eff = exportEffMap.get(log.id) ?? null;
      const kmLStr = eff?.kmPerLitre != null ? eff.kmPerLitre.toFixed(2) : 'N/A';
      const l100kmStr = eff?.litresPer100km != null ? eff.litresPer100km.toFixed(2) : 'N/A';
      const mpgStr = eff?.mpgUK != null ? eff.mpgUK.toFixed(2) : 'N/A';
      const costPerDistRaw = formatCostPerDistance(log.cost, log.distanceKm);
      const costPerDistStr = ['N/A', 'Error'].includes(costPerDistRaw)
        ? costPerDistRaw
        : costPerDistRaw.replace(/^[^\d]+/, '');
      return [
        dateStr,
        vehicleStr,
        brandStr,
        costStr,
        odometerStr,
        distStr,
        fuelLitersStr,
        kmLStr,
        l100kmStr,
        mpgStr,
        costPerDistStr,
      ].join('\t');
    });

    const tsvString = [headers, ...dataRows].join('\n');
    try {
      await navigator.clipboard.writeText(tsvString);
      setCopyStatus('copied');
    } catch (err) {
      console.error('Failed to copy data to clipboard:', err);
      setCopyStatus('failed');
    } finally {
      setTimeout(() => setCopyStatus('idle'), 2000);
    }
  };

  const handleDownloadPDF = async () => {
    if (filteredLogs.length === 0 || isExporting) return;
    setIsExporting(true);
    let exportLogs: Log[];
    try {
      exportLogs = await loadLogsForExport();
    } catch (err) {
      console.error('Failed to load logs for export:', err);
      alert(t('history.exportError'));
      setIsExporting(false);
      return;
    }
    const dateRangeText =
      filterStartDate && filterEndDate
        ? `${filterStartDate} to ${filterEndDate}`
        : filterStartDate
          ? `Since ${filterStartDate}`
          : filterEndDate
            ? `Until ${filterEndDate}`
            : 'All History';

    const vehicleName = filterVehicleId ? vehicleMap[filterVehicleId] : 'All Vehicles';
    try {
      exportLogsToPDF(
        exportLogs,
        user?.displayName || user?.email || 'User',
        dateRangeText,
        vehicleName,
        homeCurrency,
        currencySymbol,
        { efficiencyUnit, distanceUnit },
      );
    } finally {
      setIsExporting(false);
    }
  };

  const handleDeleteLog = async (logId: string) => {
    if (!logId) return;
    if (window.confirm(t('history.delete.confirm'))) {
      try {
        await deleteLogMutation.mutateAsync(logId);
        updateCachedLogs((prev) => prev.filter((l) => l.id !== logId));
      } catch (err) {
        console.error('Error deleting document: ', err);
        alert(t('history.deleteError'));
      }
    }
  };

  const handleSaveEditedLog = async (logId: string, updates: FuelLogUpdate) => {
    await updateLogMutation.mutateAsync({ logId, updates });
    updateCachedLogs((prev) =>
      prev
        .map((l) => {
          if (l.id !== logId) return l;
          const next: Log = { ...l, ...updates } as Log;
          if (updates.purpose === null) {
            delete next.purpose;
          }
          return next;
        })
        .filter(
          (l) =>
            (!filterVehicleId || l.vehicleId === filterVehicleId) &&
            matchesPurposeFilter(l.purpose, filterPurpose),
        ),
    );
    setEditingLog(null);
  };

  return (
    <div className={`space-y-6 ${theme === 'dark' ? 'dark' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-2xl sm:text-3xl font-medium tracking-tight text-gray-900 dark:text-gray-100">
          {t('history.pageTitle')}
        </h2>
        <button
          type="button"
          onClick={() => setIsTaxModalOpen(true)}
          className="brand-button-secondary shrink-0"
        >
          <FileSpreadsheet size={16} aria-hidden="true" />
          <span>{t('taxReport.button')}</span>
        </button>
      </div>

      {/* Filter Controls Section */}
      <div className="nocturne-card p-4">
        <h3 className="text-md font-medium text-gray-700 dark:text-gray-300 mb-3">
          {t('history.filters.heading')}
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-4 items-end">
          <div>
            <label
              htmlFor="filterVehicle"
              className="block text-sm font-medium text-gray-700 mb-1 dark:text-gray-300"
            >
              {t('history.filters.vehicle')}
            </label>
            <select
              id="filterVehicle"
              value={filterVehicleId}
              onChange={(e) => setFilterVehicleId(e.target.value)}
              className="nocturne-input cursor-pointer"
            >
              <option value="">{t('history.filters.allVehicles')}</option>
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                  {v.isArchived ? ` (${t('history.filters.archived')})` : ''}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label
              htmlFor="filterStartDate"
              className="block text-sm font-medium text-gray-700 mb-1 dark:text-gray-300"
            >
              {t('history.filters.startDate')}
            </label>
            <input
              type="date"
              id="filterStartDate"
              value={filterStartDate}
              onChange={(e) => setFilterStartDate(e.target.value)}
              className="nocturne-input dark:[color-scheme:dark]"
            />
          </div>
          <div>
            <label
              htmlFor="filterEndDate"
              className="block text-sm font-medium text-gray-700 mb-1 dark:text-gray-300"
            >
              {t('history.filters.endDate')}
            </label>
            <input
              type="date"
              id="filterEndDate"
              value={filterEndDate}
              onChange={(e) => setFilterEndDate(e.target.value)}
              className="nocturne-input dark:[color-scheme:dark]"
            />
          </div>
          <div>
            <label
              htmlFor="filterBrand"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
            >
              {t('history.filters.brand')}
            </label>
            <select
              id="filterBrand"
              value={selectedBrandOption}
              onChange={(e) => setFilterBrand(e.target.value)}
              className="nocturne-input cursor-pointer appearance-none"
            >
              <option value="">{t('history.filters.allBrands')}</option>
              {selectedBrandOption !== '' && !uniqueBrands.includes(selectedBrandOption) && (
                <option key={selectedBrandOption} value={selectedBrandOption}>
                  {selectedBrandOption}
                </option>
              )}
              {uniqueBrands.map((brand) => (
                <option key={brand} value={brand}>
                  {brand}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label
              htmlFor="filterPurpose"
              className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1"
            >
              {t('purpose.label')}
            </label>
            <select
              id="filterPurpose"
              value={filterPurpose}
              onChange={(e) => setFilterPurpose(e.target.value as PurposeFilter | '')}
              className="nocturne-input cursor-pointer"
            >
              <option value="">{t('purpose.all')}</option>
              <option value="business">{t('purpose.business')}</option>
              <option value="commute">{t('purpose.commute')}</option>
              <option value="personal">{t('purpose.personal')}</option>
              <option value="untagged">{t('purpose.untagged')}</option>
            </select>
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setViewMode((prev) => (prev === 'table' ? 'cards' : 'table'))}
              className="brand-button-secondary px-3 py-1.5 text-sm"
              title={
                viewMode === 'table'
                  ? t('history.viewToggle.switchToCards')
                  : t('history.viewToggle.switchToTable')
              }
            >
              {viewMode === 'table'
                ? t('history.viewToggle.viewCards')
                : t('history.viewToggle.viewTable')}
            </button>
          </div>
        </div>

        {filterStationId && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span data-testid="active-station-filter" className="nocturne-tag gap-1.5 py-1">
              <MapPin size={12} aria-hidden="true" />
              <span>{t('history.filters.stationActive', { station: activeStationName })}</span>
              <button
                type="button"
                onClick={onClearStation}
                aria-label={t('history.filters.clearStation')}
                title={t('history.filters.clearStation')}
                className="ml-1 inline-flex items-center rounded-full p-0.5 hover:bg-amber-200 dark:hover:bg-amber-700 transition-colors"
              >
                <X size={12} aria-hidden="true" />
              </button>
            </span>
          </div>
        )}
      </div>

      {/* Compact Filter Summary Strip */}
      {filteredLogs.length > 0 && !isLoading && !error && (
        <div
          data-testid="history-summary-strip"
          className="nocturne-card px-4 py-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-gray-700 dark:text-gray-300">
            <span className="font-medium fuel-numeral">
              {t('history.summaryStrip.loaded', { count: filteredLogs.length })}
            </span>
            <span className="font-medium fuel-numeral">
              {t('history.summaryStrip.totalSpent', {
                symbol: currencySymbol,
                amount: summaryMetrics.totalCost.toFixed(2),
              })}
            </span>
            <span className="text-gray-400 dark:text-gray-600" aria-hidden="true">
              ·
            </span>
            <span className="font-medium fuel-numeral">
              {t('history.summaryStrip.totalFuel', {
                amount: summaryMetrics.totalFuel.toFixed(2),
              })}
            </span>
            <span className="text-gray-400 dark:text-gray-600" aria-hidden="true">
              ·
            </span>
            <span className="font-medium fuel-numeral">
              {t('history.summaryStrip.avgPrice', {
                symbol: currencySymbol,
                price: summaryMetrics.averageCost.toFixed(3),
              })}
            </span>
            {hasMore && (
              <span className="text-xs text-gray-700 dark:text-gray-400">
                ({t('history.metrics.partialDisclaimer')})
              </span>
            )}
          </div>

          {inRouter ? (
            <Link
              to="/dashboard"
              className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-brand-primary hover:underline shrink-0"
            >
              {t('history.summaryStrip.fullInsights')}
              <ArrowRight size={14} aria-hidden="true" />
            </Link>
          ) : (
            <a
              href="/dashboard"
              className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-brand-primary hover:underline shrink-0"
            >
              {t('history.summaryStrip.fullInsights')}
              <ArrowRight size={14} aria-hidden="true" />
            </a>
          )}
        </div>
      )}

      {/* Table / Cards Section */}
      <div className="nocturne-card p-4 sm:p-6">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-4 sm:mb-6">
          <h3 className="text-lg font-medium text-gray-700 dark:text-gray-300 mb-2 sm:mb-0">
            {t('history.logDetails.heading')}{' '}
            {filteredLogs.length !== logs.length
              ? t('history.logDetails.filteredCount', {
                  filtered: filteredLogs.length,
                  total: logs.length,
                })
              : hasMore
                ? t('history.logDetails.loadedCount', {
                    count: logs.length,
                    defaultValue: '({{count}} loaded)',
                  })
                : t('history.logDetails.totalCount', { count: logs.length })}
          </h3>
          <div className="flex space-x-2">
            <button
              type="button"
              onClick={handleDownloadPDF}
              disabled={filteredLogs.length === 0 || isExporting}
              className="px-3 py-1.5 text-xs font-medium rounded-md shadow-sm transition duration-150 ease-in-out focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-red-500 bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300 hover:bg-red-200 dark:hover:bg-red-900/50 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {t('history.exportPdf')}
            </button>
            <button
              type="button"
              onClick={copyTableData}
              disabled={copyStatus !== 'idle' || filteredLogs.length === 0}
              className={`px-3 py-1.5 text-xs font-medium rounded-md shadow-sm transition duration-150 ease-in-out focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 ${
                copyStatus === 'copied'
                  ? 'bg-green-100 text-green-700'
                  : copyStatus === 'failed' || copyStatus === 'unavailable'
                    ? 'bg-red-100 text-red-700 cursor-not-allowed'
                    : copyStatus === 'copying' || copyStatus === 'noData'
                      ? 'bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400 cursor-not-allowed'
                      : 'bg-indigo-100 dark:bg-indigo-700 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-200 dark:hover:bg-indigo-600'
              }`}
            >
              {t(`history.copyStatus.${copyStatus}`)}
            </button>
          </div>
        </div>

        {isLoading && (
          <div className="text-center py-10">
            <p className="text-gray-700 dark:text-gray-400 animate-pulse">{t('history.loading')}</p>
          </div>
        )}
        {error && (
          <div className="text-center py-10 px-4">
            <p className="text-red-600 bg-red-100 p-4 rounded-md">{error}</p>
          </div>
        )}
        {!isLoading && !error && filteredLogs.length === 0 && (
          <div className="text-center py-10">
            <p className="text-gray-700 dark:text-gray-400">
              {logs.length > 0 ? t('history.noLogsForFilter') : t('history.noLogs')}
            </p>
          </div>
        )}

        {!isLoading && !error && filteredLogs.length > 0 && (
          viewMode === 'table' ? (
            <div className="w-full overflow-x-auto rounded-xl border border-gray-200 dark:border-gray-700 shadow-sm">
              <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700/60">
                <thead className="bg-gray-50 dark:bg-gray-900/40">
                  <tr>
                    <th
                      scope="col"
                      className="px-3 py-3 text-left text-xs font-medium text-gray-700 dark:text-gray-400 uppercase tracking-wider"
                    >
                      {t('history.table.date')}
                    </th>
                    <th
                      scope="col"
                      className="px-3 py-3 text-left text-xs font-medium text-gray-700 dark:text-gray-400 uppercase tracking-wider"
                    >
                      {t('history.table.vehicle')}
                    </th>
                    <th
                      scope="col"
                      className="px-3 py-3 text-left text-xs font-medium text-gray-700 dark:text-gray-400 uppercase tracking-wider"
                    >
                      {t('history.table.brand')}
                    </th>
                    <th
                      scope="col"
                      className="px-3 py-3 text-right text-xs font-medium text-gray-700 dark:text-gray-400 uppercase tracking-wider"
                    >
                      {t('history.table.cost', { currency: homeCurrency })}
                    </th>
                    <th
                      scope="col"
                      className="px-3 py-3 text-right text-xs font-medium text-gray-700 dark:text-gray-400 uppercase tracking-wider"
                    >
                      {t('history.table.odometerUnit', { unit: distanceUnit === 'mi' ? 'mi' : 'Km' })}
                    </th>
                    <th
                      scope="col"
                      className="px-3 py-3 text-right text-xs font-medium text-gray-700 dark:text-gray-400 uppercase tracking-wider"
                    >
                      {t('history.table.distanceUnit', { unit: distanceUnit })}
                    </th>
                    <th
                      scope="col"
                      className="px-3 py-3 text-right text-xs font-medium text-gray-700 dark:text-gray-400 uppercase tracking-wider"
                    >
                      {t('history.table.fuel')}
                    </th>
                    <th
                      scope="col"
                      className="px-3 py-3 text-right text-xs font-medium text-gray-700 dark:text-gray-400 uppercase tracking-wider"
                    >
                      {t('history.table.efficiency', { unit: efficiencyLabel })}
                    </th>
                    <th
                      scope="col"
                      className="px-3 py-3 text-right text-xs font-medium text-gray-700 dark:text-gray-400 uppercase tracking-wider"
                    >
                      {t('history.table.costPerDist', { unit: distanceUnit })}
                    </th>
                    <th
                      scope="col"
                      className="px-3 py-3 text-center text-xs font-medium text-gray-700 dark:text-gray-400 uppercase tracking-wider"
                    >
                      {t('history.table.receipt')}
                    </th>
                    <th
                      scope="col"
                      className="px-3 py-3 text-center text-xs font-medium text-gray-700 dark:text-gray-400 uppercase tracking-wider"
                    >
                      {t('history.table.actions')}
                    </th>
                  </tr>
                </thead>
                <tbody className="bg-white dark:bg-gray-800 divide-y divide-gray-200 dark:divide-gray-700/60">
                  {filteredLogs.map((log) => {
                    const eff = efficiencyMap.get(log.id) ?? null;
                    const effValue = pickIntervalEfficiency(eff, efficiencyUnit);
                    const isPartial = log.fillType === 'partial';
                    const showMissedBadge =
                      !!log.missedPrevious ||
                      (eff === null &&
                        !isPartial &&
                        log.distanceKm > 0 &&
                        log.fuelAmountLiters > 0);
                    return (
                      <tr
                        key={log.id}
                        className="hover:bg-gray-50 dark:hover:bg-gray-100/[0.04] transition duration-150 ease-in-out"
                      >
                        <td className="px-3 py-3 whitespace-nowrap text-sm text-gray-700 dark:text-gray-300">
                          {log.timestamp?.toDate() ? formatDate(log.timestamp.toDate()) : 'N/A'}
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap text-sm font-medium text-gray-700 dark:text-gray-200 font-mono tracking-tighter">
                          {vehicleMap[log.vehicleId || ''] || '-'}
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap text-sm text-gray-900 dark:text-gray-200">
                          <div className="flex items-center gap-1.5">
                            <span>{stations.find((s) => s.id === log.stationId)?.name || log.brand}</span>
                            {log.purpose && <TripPurposeBadge purpose={log.purpose} />}
                          </div>
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap text-sm text-gray-700 dark:text-gray-300 text-right font-mono tracking-tighter">
                          <div className="flex flex-col items-end">
                            <span>
                              {currencySymbol}
                              {log.cost?.toFixed(2)}
                            </span>
                            {log.currency && log.currency !== homeCurrency && log.originalCost != null && (
                              <span
                                className="text-[10px] text-gray-700 dark:text-gray-400 font-medium italic"
                                title={
                                  log.exchangeRate != null
                                    ? `1 ${log.currency} = ${log.exchangeRate} ${homeCurrency}`
                                    : undefined
                                }
                              >
                                {log.originalCost.toFixed(2)} {log.currency}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap text-sm text-gray-700 dark:text-gray-300 text-right font-mono tracking-tighter">
                          {log.odometerKm != null ? convertDistance(log.odometerKm).toFixed(0) : '-'}
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap text-sm text-gray-700 dark:text-gray-300 text-right font-mono tracking-tighter">
                          {log.distanceKm != null ? convertDistance(log.distanceKm).toFixed(1) : '-'}
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap text-sm text-gray-700 dark:text-gray-300 text-right font-mono tracking-tighter">
                          {log.fuelAmountLiters?.toFixed(2)}
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap text-sm text-gray-900 dark:text-gray-200 font-medium text-right font-mono tracking-tighter">
                          {effValue !== null ? (
                            effValue.toFixed(2)
                          ) : (
                            <span className="inline-flex items-center justify-end gap-1.5">
                              <span>-</span>
                              {isPartial && (
                                <span className="nocturne-tag font-sans tracking-normal">
                                  {t('quickLog.fields.fillType_partial')}
                                </span>
                              )}
                              {showMissedBadge && (
                                <span className="nocturne-tag font-sans tracking-normal">
                                  {t('logCard.missedBadge')}
                                </span>
                              )}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-3 whitespace-nowrap text-sm text-gray-700 dark:text-gray-300 text-right font-mono tracking-tighter">
                          {formatCostPerDistance(log.cost, log.distanceKm)}
                        </td>

                        <td className="px-3 py-3 whitespace-nowrap text-center">
                          {log.receiptUrl ? (
                            <button
                              type="button"
                              onClick={() => setReceiptModalUrl(log.receiptUrl!)}
                              className="inline-block relative rounded overflow-hidden border border-gray-200 dark:border-gray-700 hover:opacity-80 transition-opacity"
                            >
                              <img
                                src={sanitizeUrl(log.receiptThumbUrl || log.receiptUrl)}
                                alt={t('history.table.receipt')}
                                className="h-6 w-10 object-cover"
                              />
                              <div className="absolute inset-0 flex items-center justify-center bg-black/10">
                                <FileText size={10} className="text-white" />
                              </div>
                            </button>
                          ) : (
                            <span className="text-[10px] text-gray-700 dark:text-gray-400">-</span>
                          )}
                        </td>

                        <td className="px-3 py-3 whitespace-nowrap text-center text-sm font-medium space-x-2">
                          <button
                            type="button"
                            onClick={() => setEditingLog(log)}
                            className="text-amber-700 dark:text-brand-primary font-mono tracking-tighter hover:text-indigo-900 dark:hover:text-indigo-300 p-1 rounded hover:bg-indigo-100 dark:hover:bg-gray-600 transition duration-150 ease-in-out"
                            title={t('history.table.editLog')}
                          >
                            <svg
                              xmlns="http://www.w3.org/2000/svg"
                              fill="none"
                              viewBox="0 0 24 24"
                              strokeWidth={1.5}
                              stroke="currentColor"
                              className="w-4 h-4"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125M18 14v4.75A2.25 2.25 0 0 1 15.75 21H5.25A2.25 2.25 0 0 1 3 18.75V8.25A2.25 2.25 0 0 1 5.25 6H10"
                              />
                            </svg>
                            <span className="sr-only">{t('history.table.edit')}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteLog(log.id)}
                            className="text-red-600 dark:text-red-400 hover:text-red-900 dark:hover:text-red-300 p-1 rounded hover:bg-red-100 dark:hover:bg-gray-600 transition duration-150 ease-in-out"
                            title={t('history.table.deleteLog')}
                          >
                            <svg
                              xmlns="http://www.w3.org/2000/svg"
                              fill="none"
                              viewBox="0 0 24 24"
                              strokeWidth={1.5}
                              stroke="currentColor"
                              className="w-4 h-4"
                            >
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0"
                              />
                            </svg>
                            <span className="sr-only">{t('history.table.delete')}</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 items-start">
              {filteredLogs.map((log) => (
                <LogCard
                  key={log.id}
                  log={log}
                  onEdit={setEditingLog}
                  onDelete={handleDeleteLog}
                  vehicleName={vehicleMap[log.vehicleId || '']}
                  stationName={stations.find((s) => s.id === log.stationId)?.name}
                  intervalEfficiency={efficiencyMap.get(log.id) ?? null}
                />
              ))}
            </div>
          )
        )}

        {!isLoading && !error && hasMore && filteredLogs.length > 0 && (
          <div className="text-center mt-6">
            <button
              type="button"
              onClick={() => logsQuery.fetchNextPage()}
              disabled={isLoadingMore}
              className="px-6 py-2 text-sm font-medium rounded-md shadow-sm bg-indigo-100 dark:bg-indigo-700 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-200 dark:hover:bg-indigo-600 disabled:opacity-50 transition duration-150"
            >
              {isLoadingMore
                ? t('history.pagination.loading', { defaultValue: 'Loading...' })
                : t('history.pagination.loadMore', { defaultValue: 'Load More' })}
            </button>
          </div>
        )}
      </div>

      {editingLog && (
        <EditLogSheet
          key={editingLog.id}
          editingLog={editingLog}
          vehicles={vehicles}
          loadedLogs={logs}
          userId={user?.uid}
          homeCurrency={homeCurrency}
          onClose={() => setEditingLog(null)}
          onSave={handleSaveEditedLog}
        />
      )}

      {receiptModalUrl && (
        <ReceiptModal url={receiptModalUrl} onClose={() => setReceiptModalUrl(null)} />
      )}

      {isTaxModalOpen && (
        <TaxExpenseExportModal
          onClose={() => setIsTaxModalOpen(false)}
          initialVehicleId={filterVehicleId}
          initialPurpose={filterPurpose || 'all'}
        />
      )}
    </div>
  );
}

function HistoryPageRouter(): JSX.Element {
  const [searchParams, setSearchParams] = useSearchParams();
  const stationId = searchParams.get('stationId') || '';
  const handleClearStation = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('stationId');
    setSearchParams(next, { replace: true });
  };
  return <HistoryPageInner stationId={stationId} onClearStation={handleClearStation} inRouter />;
}

function HistoryPageStandalone(): JSX.Element {
  const [stationId, setStationId] = useState<string>(() =>
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('stationId') || ''
      : '',
  );
  return (
    <HistoryPageInner
      stationId={stationId}
      onClearStation={() => setStationId('')}
      inRouter={false}
    />
  );
}

function HistoryPage(): JSX.Element {
  const inRouter = useInRouterContext();
  return inRouter ? <HistoryPageRouter /> : <HistoryPageStandalone />;
}

export default HistoryPage;
