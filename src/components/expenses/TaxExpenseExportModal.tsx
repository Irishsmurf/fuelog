import { useEffect, useMemo, useState, type JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Download, FileText, X } from 'lucide-react';
import {
  computeTaxYearExpenseSummary,
  currencySymbolOf,
  formatDistanceValue,
  formatExpenseCsv,
  type ExpenseFuelInput,
  type ExpenseMaintenanceInput,
  type ExpensePurpose,
} from '@fuelog/core';
import { useAuth } from '../../context/AuthContext';
import { logKeys } from '../../data/keys';
import { fetchAllLogs } from '../../data/logs';
import { useMaintenanceLogs } from '../../data/maintenanceHooks';
import { useVehicles } from '../../data/vehicleHooks';
import { useUnits } from '../../hooks/useUnits';
import { formatDate } from '../../utils/formatDate';
import type { Log, MaintenanceLog, Vehicle } from '../../utils/types';
import TripPurposeBadge from './TripPurposeBadge';

export interface TaxExpenseExportModalProps {
  onClose: () => void;
  initialYear?: number;
  initialVehicleId?: string;
  initialPurpose?: ExpensePurpose | 'all';
}

const NO_FUEL_LOGS: Log[] = [];
const NO_MAINTENANCE_LOGS: MaintenanceLog[] = [];
const NO_VEHICLES: Vehicle[] = [];
const MIN_TAX_YEAR = 1970;
const MAX_TAX_YEAR = 2100;

function toTimestampMs(ts: unknown): number {
  if (!ts || typeof ts !== 'object') return Number.NaN;
  const candidate = ts as { toMillis?: () => unknown; toDate?: () => unknown };
  if (typeof candidate.toMillis === 'function') {
    try {
      const ms = candidate.toMillis();
      if (typeof ms === 'number' && Number.isFinite(ms)) return ms;
    } catch {
      return Number.NaN;
    }
  }
  if (typeof candidate.toDate === 'function') {
    try {
      const d = candidate.toDate();
      if (d instanceof Date && Number.isFinite(d.getTime())) return d.getTime();
    } catch {
      return Number.NaN;
    }
  }
  return Number.NaN;
}

function formatMoney(amount: number, currencyCode: string): string {
  const normalized = currencyCode.trim().toUpperCase() || 'EUR';
  const symbol = currencySymbolOf(normalized);
  if (symbol === normalized) {
    return `${symbol} ${amount.toFixed(2)}`;
  }
  return `${symbol}${amount.toFixed(2)}`;
}

/**
 * Interactive tax & expense export dialog summarizing fuel and maintenance
 * expenses by UTC tax year, vehicle, and trip purpose, with CSV and lazy-loaded PDF export.
 */
export default function TaxExpenseExportModal({
  onClose,
  initialYear,
  initialVehicleId = '',
  initialPurpose = 'all',
}: TaxExpenseExportModalProps): JSX.Element {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { homeCurrency, distanceUnit } = useUnits();
  const uid = user?.uid;

  const currentYear = new Date().getUTCFullYear();
  const [selectedYear, setSelectedYear] = useState<number>(
    () => initialYear ?? currentYear,
  );
  const [selectedVehicleId, setSelectedVehicleId] = useState<string>(initialVehicleId);
  const [selectedPurpose, setSelectedPurpose] = useState<ExpensePurpose | 'all'>(
    initialPurpose,
  );
  const [isExportingPdf, setIsExportingPdf] = useState<boolean>(false);
  const [pdfError, setPdfError] = useState<string | null>(null);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isExportingPdf) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isExportingPdf, onClose]);

  const vehiclesQuery = useVehicles(uid, { includeArchived: true });
  const maintenanceQuery = useMaintenanceLogs(uid);
  const fuelLogsQuery = useQuery({
    queryKey: [...logKeys.all(uid), 'taxReport', selectedYear],
    queryFn: () =>
      fetchAllLogs(uid!, {
        startTimestampMs: Date.UTC(selectedYear, 0, 1),
        endTimestampMs: Date.UTC(selectedYear + 1, 0, 1),
      }),
    enabled: !!uid,
  });

  const vehicles = vehiclesQuery.data ?? NO_VEHICLES;
  const maintenanceLogs = maintenanceQuery.data ?? NO_MAINTENANCE_LOGS;
  const fuelLogs = fuelLogsQuery.data?.logs ?? NO_FUEL_LOGS;

  const yearOptions = useMemo(() => {
    const years = new Set<number>();
    for (let y = currentYear; y >= currentYear - 5; y -= 1) {
      years.add(y);
    }
    years.add(selectedYear);
    for (const ml of maintenanceLogs) {
      const ms = toTimestampMs(ml.timestamp);
      if (Number.isFinite(ms)) {
        const y = new Date(ms).getUTCFullYear();
        if (y >= MIN_TAX_YEAR && y <= MAX_TAX_YEAR) years.add(y);
      }
    }
    return Array.from(years).sort((a, b) => b - a);
  }, [currentYear, selectedYear, maintenanceLogs]);

  const vehicleNames = useMemo(() => {
    const map: Record<string, string> = {};
    for (const v of vehicles) {
      if (typeof v.id === 'string' && v.id) {
        map[v.id] = typeof v.name === 'string' && v.name.trim() ? v.name.trim() : v.id;
      }
    }
    return map;
  }, [vehicles]);

  const summary = useMemo(() => {
    const fuelInputs: ExpenseFuelInput[] = fuelLogs.map((log) => ({
      id: log.id,
      vehicleId: log.vehicleId,
      timestampMs: toTimestampMs(log.timestamp),
      cost: log.cost,
      originalCost: log.originalCost,
      currency: log.currency,
      homeCurrency: log.homeCurrency,
      purpose: log.purpose,
      brand: log.brand,
      distanceKm: log.distanceKm,
      fuelAmountLiters: log.fuelAmountLiters,
      odometerKm: log.odometerKm,
    }));

    const maintenanceInputs: ExpenseMaintenanceInput[] = maintenanceLogs.map((log) => ({
      id: log.id,
      vehicleId: log.vehicleId,
      timestampMs: toTimestampMs(log.timestamp),
      cost: log.cost,
      originalCost: log.originalCost,
      currency: log.currency,
      homeCurrency: log.homeCurrency,
      purpose: log.purpose,
      title: log.title,
      category: log.category,
      odometerKm: log.odometerKm,
    }));

    return computeTaxYearExpenseSummary(fuelInputs, maintenanceInputs, {
      year: selectedYear,
      vehicleId: selectedVehicleId || undefined,
      purpose: selectedPurpose,
      homeCurrency,
      vehicleNames,
    });
  }, [
    fuelLogs,
    maintenanceLogs,
    selectedYear,
    selectedVehicleId,
    selectedPurpose,
    homeCurrency,
    vehicleNames,
  ]);

  const isLoading =
    !!uid &&
    (fuelLogsQuery.isPending || maintenanceQuery.isPending || vehiclesQuery.isPending);
  const hasError =
    fuelLogsQuery.isError || maintenanceQuery.isError || vehiclesQuery.isError;
  const canExport = !isLoading && !hasError && summary.entryCount > 0;

  const handleDownloadCsv = () => {
    if (!canExport) return;
    const csv = formatExpenseCsv(summary.entries, { distanceUnit });
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `fuelog-expenses-${selectedYear}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleDownloadPdf = async () => {
    if (!canExport || isExportingPdf) return;
    setIsExportingPdf(true);
    setPdfError(null);
    try {
      const { exportTaxExpensePdf } = await import('../../utils/expenseExport');
      const generatedDate = formatDate(new Date());
      await exportTaxExpensePdf({
        summary,
        distanceUnit,
        filename: `fuelog-expenses-${selectedYear}.pdf`,
        labels: {
          title: t('taxReport.pdfTitle', { year: selectedYear }),
          generated: t('taxReport.pdfGenerated', { date: generatedDate }),
          summaryTotal: t('taxReport.summaryTotal'),
          summaryFuel: t('taxReport.summaryFuel'),
          summaryMaintenance: t('taxReport.summaryMaintenance'),
          summaryDistance: t('taxReport.summaryDistance'),
          summaryEntries: t('taxReport.summaryEntries'),
          byPurposeTitle: t('taxReport.byPurposeTitle'),
          mixedCurrencyNotice: summary.mixedCurrencies
            ? t('taxReport.mixedCurrencyNotice', {
                currencies: summary.currencies.join(', '),
              })
            : undefined,
          colDate: t('taxReport.colDate'),
          colType: t('taxReport.colType'),
          colPurpose: t('taxReport.colPurpose'),
          colVehicle: t('taxReport.colVehicle'),
          colDetails: t('taxReport.colDetails'),
          colAmount: t('taxReport.colAmount'),
          kindFuel: t('taxReport.kindFuel'),
          kindMaintenance: t('taxReport.kindMaintenance'),
          purposeNames: {
            business: t('purpose.business'),
            commute: t('purpose.commute'),
            personal: t('purpose.personal'),
            untagged: t('purpose.untagged'),
          },
        },
      });
    } catch (err) {
      console.error('Failed to export tax expense PDF:', err);
      setPdfError(t('taxReport.error'));
    } finally {
      setIsExportingPdf(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[1200] flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs transition-opacity"
      role="dialog"
      aria-modal="true"
      aria-labelledby="tax-report-modal-title"
      onClick={() => {
        if (!isExportingPdf) onClose();
      }}
    >
      <div
        className="relative w-full max-w-3xl max-h-[90vh] bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700/60 rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-gray-200 dark:border-gray-700/60 shrink-0">
          <div className="min-w-0">
            <h3
              id="tax-report-modal-title"
              className="text-lg font-medium text-gray-900 dark:text-gray-100 truncate"
            >
              {t('taxReport.title')}
            </h3>
            <p className="text-xs text-gray-700 dark:text-gray-400 mt-0.5">
              {t('taxReport.subtitle')}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isExportingPdf}
            aria-label={t('taxReport.close')}
            title={t('taxReport.close')}
            className="p-1.5 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors disabled:opacity-45 shrink-0"
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        {/* Filters */}
        <div className="px-5 py-3 border-b border-gray-200 dark:border-gray-700/60 bg-gray-50/70 dark:bg-gray-900/30 grid grid-cols-1 sm:grid-cols-3 gap-3 shrink-0">
          <div>
            <label htmlFor="tax-report-year" className="nocturne-label">
              {t('taxReport.yearLabel')}
            </label>
            <select
              id="tax-report-year"
              value={selectedYear}
              onChange={(e) => setSelectedYear(Number(e.target.value))}
              className="nocturne-input cursor-pointer"
            >
              {yearOptions.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="tax-report-vehicle" className="nocturne-label">
              {t('taxReport.vehicleLabel')}
            </label>
            <select
              id="tax-report-vehicle"
              value={selectedVehicleId}
              onChange={(e) => setSelectedVehicleId(e.target.value)}
              className="nocturne-input cursor-pointer"
            >
              <option value="">{t('taxReport.allVehicles')}</option>
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                  {v.isArchived ? ` (${t('history.filters.archived')})` : ''}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="tax-report-purpose" className="nocturne-label">
              {t('taxReport.purposeLabel')}
            </label>
            <select
              id="tax-report-purpose"
              value={selectedPurpose}
              onChange={(e) =>
                setSelectedPurpose(e.target.value as ExpensePurpose | 'all')
              }
              className="nocturne-input cursor-pointer"
            >
              <option value="all">{t('purpose.all')}</option>
              <option value="business">{t('purpose.business')}</option>
              <option value="commute">{t('purpose.commute')}</option>
              <option value="personal">{t('purpose.personal')}</option>
              <option value="untagged">{t('purpose.untagged')}</option>
            </select>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {isLoading && (
            <div className="text-center py-10">
              <div className="animate-spin rounded-full h-8 w-8 border-2 border-gray-200 dark:border-gray-700 border-t-brand-primary mx-auto" />
              <p className="mt-2 text-sm text-gray-700 dark:text-gray-300 animate-pulse">
                {t('taxReport.loading')}
              </p>
            </div>
          )}

          {!isLoading && hasError && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-sm text-red-700 dark:text-red-300"
            >
              {t('taxReport.error')}
            </div>
          )}

          {!isLoading && !hasError && summary.mixedCurrencies && (
            <div
              role="status"
              className="flex items-start gap-2.5 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/50 px-4 py-3 text-xs font-medium text-amber-900 dark:text-amber-100"
            >
              <AlertTriangle size={16} className="shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                {t('taxReport.mixedCurrencyNotice', {
                  currencies: summary.currencies.join(', '),
                })}
              </span>
            </div>
          )}

          {!isLoading && !hasError && summary.entryCount === 0 && (
            <div className="nocturne-card p-8 text-center">
              <p className="text-sm text-gray-700 dark:text-gray-300">
                {t('taxReport.empty', { year: selectedYear })}
              </p>
            </div>
          )}

          {!isLoading && !hasError && summary.entryCount > 0 && (
            <>
              {/* KPI Summary */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <div className="nocturne-card p-3">
                  <p className="text-[11px] font-medium text-gray-700 dark:text-gray-400">
                    {t('taxReport.summaryTotal')}
                  </p>
                  <p className="text-lg font-semibold text-gray-900 dark:text-gray-100 fuel-numeral mt-0.5">
                    {formatMoney(summary.totalCost, summary.homeCurrency)}
                  </p>
                </div>
                <div className="nocturne-card p-3">
                  <p className="text-[11px] font-medium text-gray-700 dark:text-gray-400">
                    {t('taxReport.summaryFuel')}
                  </p>
                  <p className="text-lg font-semibold text-gray-900 dark:text-gray-100 fuel-numeral mt-0.5">
                    {formatMoney(summary.fuelCost, summary.homeCurrency)}
                  </p>
                </div>
                <div className="nocturne-card p-3">
                  <p className="text-[11px] font-medium text-gray-700 dark:text-gray-400">
                    {t('taxReport.summaryMaintenance')}
                  </p>
                  <p className="text-lg font-semibold text-gray-900 dark:text-gray-100 fuel-numeral mt-0.5">
                    {formatMoney(summary.maintenanceCost, summary.homeCurrency)}
                  </p>
                </div>
                <div className="nocturne-card p-3">
                  <p className="text-[11px] font-medium text-gray-700 dark:text-gray-400">
                    {t('taxReport.summaryDistance')}
                  </p>
                  <p className="text-lg font-semibold text-gray-900 dark:text-gray-100 fuel-numeral mt-0.5">
                    {formatDistanceValue(summary.totalDistanceKm, distanceUnit, 1)}
                  </p>
                </div>
                <div className="nocturne-card p-3 col-span-2 sm:col-span-1">
                  <p className="text-[11px] font-medium text-gray-700 dark:text-gray-400">
                    {t('taxReport.summaryEntries')}
                  </p>
                  <p className="text-lg font-semibold text-gray-900 dark:text-gray-100 fuel-numeral mt-0.5">
                    {summary.entryCount}
                  </p>
                </div>
              </div>

              {/* Breakdown by Trip Purpose */}
              <div className="space-y-2">
                <h4 className="text-sm font-medium text-gray-900 dark:text-gray-100">
                  {t('taxReport.byPurposeTitle')}
                </h4>
                <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-gray-700">
                  <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700/60 text-xs">
                    <thead className="bg-gray-50 dark:bg-gray-900/40">
                      <tr>
                        <th className="px-3 py-2 text-left font-medium text-gray-700 dark:text-gray-300">
                          {t('taxReport.colPurpose')}
                        </th>
                        <th className="px-3 py-2 text-right font-medium text-gray-700 dark:text-gray-300">
                          {t('taxReport.summaryEntries')}
                        </th>
                        <th className="px-3 py-2 text-right font-medium text-gray-700 dark:text-gray-300">
                          {t('taxReport.summaryFuel')}
                        </th>
                        <th className="px-3 py-2 text-right font-medium text-gray-700 dark:text-gray-300">
                          {t('taxReport.summaryMaintenance')}
                        </th>
                        <th className="px-3 py-2 text-right font-medium text-gray-700 dark:text-gray-300">
                          {t('taxReport.summaryDistance')}
                        </th>
                        <th className="px-3 py-2 text-right font-medium text-gray-700 dark:text-gray-300">
                          {t('taxReport.summaryTotal')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200 dark:divide-gray-700/60 bg-white dark:bg-gray-800">
                      {summary.byPurpose.map((row) => (
                        <tr key={row.purpose}>
                          <td className="px-3 py-2 whitespace-nowrap font-medium text-gray-900 dark:text-gray-100">
                            {row.purpose === 'untagged' ? (
                              <span className="text-gray-700 dark:text-gray-300">
                                {t('purpose.untagged')}
                              </span>
                            ) : (
                              <TripPurposeBadge purpose={row.purpose} />
                            )}
                          </td>
                          <td className="px-3 py-2 text-right fuel-numeral text-gray-700 dark:text-gray-300">
                            {row.entryCount}
                          </td>
                          <td className="px-3 py-2 text-right fuel-numeral text-gray-700 dark:text-gray-300">
                            {formatMoney(row.fuelCost, summary.homeCurrency)}
                          </td>
                          <td className="px-3 py-2 text-right fuel-numeral text-gray-700 dark:text-gray-300">
                            {formatMoney(row.maintenanceCost, summary.homeCurrency)}
                          </td>
                          <td className="px-3 py-2 text-right fuel-numeral text-gray-700 dark:text-gray-300">
                            {formatDistanceValue(row.distanceKm, distanceUnit, 1)}
                          </td>
                          <td className="px-3 py-2 text-right fuel-numeral font-semibold text-gray-900 dark:text-gray-100">
                            {formatMoney(row.totalCost, summary.homeCurrency)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Itemised Expense Preview */}
              <div className="overflow-x-auto max-h-56 rounded-xl border border-gray-200 dark:border-gray-700">
                <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700/60 text-xs">
                  <thead className="bg-gray-50 dark:bg-gray-900/40 sticky top-0">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium text-gray-700 dark:text-gray-300">
                        {t('taxReport.colDate')}
                      </th>
                      <th className="px-3 py-2 text-left font-medium text-gray-700 dark:text-gray-300">
                        {t('taxReport.colType')}
                      </th>
                      <th className="px-3 py-2 text-left font-medium text-gray-700 dark:text-gray-300">
                        {t('taxReport.colPurpose')}
                      </th>
                      <th className="px-3 py-2 text-left font-medium text-gray-700 dark:text-gray-300">
                        {t('taxReport.colVehicle')}
                      </th>
                      <th className="px-3 py-2 text-left font-medium text-gray-700 dark:text-gray-300">
                        {t('taxReport.colDetails')}
                      </th>
                      <th className="px-3 py-2 text-right font-medium text-gray-700 dark:text-gray-300">
                        {t('taxReport.colAmount')}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200 dark:divide-gray-700/60 bg-white dark:bg-gray-800">
                    {summary.entries.map((entry) => (
                      <tr key={`${entry.kind}-${entry.id}`}>
                        <td className="px-3 py-2 whitespace-nowrap fuel-numeral text-gray-700 dark:text-gray-300">
                          {entry.dateIso}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap text-gray-700 dark:text-gray-300">
                          {entry.kind === 'fuel'
                            ? t('taxReport.kindFuel')
                            : t('taxReport.kindMaintenance')}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap text-gray-700 dark:text-gray-300">
                          {t(`purpose.${entry.purpose}`)}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap text-gray-700 dark:text-gray-300">
                          {entry.vehicleName || entry.vehicleId || '-'}
                        </td>
                        <td className="px-3 py-2 text-gray-700 dark:text-gray-300">
                          {entry.categoryOrBrand || '-'}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap text-right fuel-numeral font-medium text-gray-900 dark:text-gray-100">
                          {formatMoney(entry.cost, entry.homeCurrency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-4 border-t border-gray-200 dark:border-gray-700/60 bg-white dark:bg-gray-800 shrink-0 space-y-2">
          {pdfError && (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {pdfError}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-3">
            <button
              type="button"
              onClick={handleDownloadCsv}
              disabled={!canExport}
              className="brand-button-secondary"
            >
              <Download size={16} aria-hidden="true" />
              <span>{t('taxReport.downloadCsv')}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleDownloadPdf()}
              disabled={!canExport || isExportingPdf}
              className="brand-button-primary"
            >
              <FileText size={16} aria-hidden="true" />
              <span>
                {isExportingPdf
                  ? t('taxReport.exportingPdf')
                  : t('taxReport.downloadPdf')}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
