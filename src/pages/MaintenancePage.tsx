import { JSX, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useInRouterContext, useSearchParams } from 'react-router-dom';
import {
  CalendarClock,
  Edit3,
  FileSpreadsheet,
  FileText,
  Plus,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import {
  MAINTENANCE_CATEGORIES,
  computeTotalCostOfOwnership,
  evaluateMaintenanceReminders,
  type MaintenanceRecordInput,
  type MaintenanceReminderStatus,
} from '@fuelog/core';
import { useAuth } from '../context/AuthContext';
import { useLogsSince } from '../data/logHooks';
import { matchesPurposeFilter, type PurposeFilter } from '../data/logs';
import {
  useAddMaintenanceLog,
  useDeleteMaintenanceLog,
  useMaintenanceLogs,
  useUpdateMaintenanceLog,
} from '../data/maintenanceHooks';
import { useVehicles } from '../data/vehicleHooks';
import { useUnits } from '../hooks/useUnits';
import { formatDate } from '../utils/formatDate';
import type { Log, MaintenanceCategory, MaintenanceLog, Vehicle } from '../utils/types';
import ReceiptModal from '../components/ReceiptModal';
import MaintenanceSheet from '../components/maintenance/MaintenanceSheet';
import TripPurposeBadge from '../components/expenses/TripPurposeBadge';
import TaxExpenseExportModal from '../components/expenses/TaxExpenseExportModal';

const NO_VEHICLES: Vehicle[] = [];
const NO_FUEL_LOGS: Log[] = [];
const NO_MAINTENANCE_LOGS: MaintenanceLog[] = [];

const REMINDER_BADGE_CLASSES: Record<MaintenanceReminderStatus, string> = {
  overdue: 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-400',
  due_soon: 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-brand-primary',
  upcoming: 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300',
};

const REMINDER_LABEL_KEYS: Record<MaintenanceReminderStatus, string> = {
  overdue: 'maintenance.reminders.overdue',
  due_soon: 'maintenance.reminders.dueSoon',
  upcoming: 'maintenance.reminders.upcoming',
};

function toValidDate(ts: unknown): Date | null {
  if (!ts || typeof ts !== 'object') return null;
  const candidate = ts as { toDate?: () => unknown; toMillis?: () => unknown };
  if (typeof candidate.toDate === 'function') {
    try {
      const d = candidate.toDate();
      if (d instanceof Date && Number.isFinite(d.getTime())) return d;
    } catch {
      return null;
    }
  }
  if (typeof candidate.toMillis === 'function') {
    try {
      const ms = candidate.toMillis();
      if (typeof ms === 'number' && Number.isFinite(ms)) {
        const d = new Date(ms);
        return Number.isFinite(d.getTime()) ? d : null;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function getTimestampMs(ts: unknown): number | null {
  if (!ts || typeof ts !== 'object') return null;
  const candidate = ts as { toMillis?: () => unknown; toDate?: () => unknown };
  if (typeof candidate.toMillis === 'function') {
    try {
      const ms = candidate.toMillis();
      if (typeof ms === 'number' && Number.isFinite(ms)) return ms;
    } catch {
      return null;
    }
  }
  const d = toValidDate(ts);
  return d ? d.getTime() : null;
}

function normalizeMaintenanceCategory(raw: unknown): MaintenanceCategory {
  return typeof raw === 'string' &&
    (MAINTENANCE_CATEGORIES as readonly string[]).includes(raw)
    ? (raw as MaintenanceCategory)
    : 'other';
}

function MaintenancePageInner({ initialVehicleId }: { initialVehicleId: string }): JSX.Element {
  const { user } = useAuth();
  const { t } = useTranslation();
  const uid = user?.uid;
  const { currencySymbol, distanceUnit, convertDistance } = useUnits();

  const [filterVehicleId, setFilterVehicleId] = useState<string>(initialVehicleId);
  const [prevInitialVehicleId, setPrevInitialVehicleId] = useState<string>(initialVehicleId);
  if (initialVehicleId !== prevInitialVehicleId) {
    setPrevInitialVehicleId(initialVehicleId);
    setFilterVehicleId(initialVehicleId);
  }
  const [filterCategory, setFilterCategory] = useState<string>('');
  const [filterPurpose, setFilterPurpose] = useState<PurposeFilter | ''>('');
  const [isTaxModalOpen, setIsTaxModalOpen] = useState<boolean>(false);
  const [isSheetOpen, setIsSheetOpen] = useState<boolean>(false);
  const [editingLog, setEditingLog] = useState<MaintenanceLog | null>(null);
  const [receiptModalUrl, setReceiptModalUrl] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [offlineNotice, setOfflineNotice] = useState<string | null>(null);

  const since = useMemo(() => new Date(0), []);
  const vehiclesQuery = useVehicles(uid, { includeArchived: true });
  const maintenanceQuery = useMaintenanceLogs(uid);
  const fuelLogsQuery = useLogsSince(uid, since);

  const addMutation = useAddMaintenanceLog(uid);
  const updateMutation = useUpdateMaintenanceLog(uid);
  const deleteMutation = useDeleteMaintenanceLog(uid);

  const allVehicles = vehiclesQuery.data ?? NO_VEHICLES;
  const activeVehicles = useMemo(
    () => allVehicles.filter((v) => !v.isArchived),
    [allVehicles],
  );
  const vehicleMap = useMemo(
    () => new Map(allVehicles.filter((v) => typeof v.id === 'string').map((v) => [v.id, v])),
    [allVehicles],
  );

  const effectiveVehicleId =
    !vehiclesQuery.isPending && filterVehicleId && !vehicleMap.has(filterVehicleId)
      ? ''
      : filterVehicleId;

  const filterVehicleOptions = useMemo(() => {
    if (!effectiveVehicleId || activeVehicles.some((v) => v.id === effectiveVehicleId)) {
      return activeVehicles;
    }
    const matchedArchived = vehicleMap.get(effectiveVehicleId);
    return matchedArchived ? [matchedArchived, ...activeVehicles] : activeVehicles;
  }, [activeVehicles, effectiveVehicleId, vehicleMap]);

  const allMaintenanceLogs = maintenanceQuery.data ?? NO_MAINTENANCE_LOGS;
  const allFuelLogs = fuelLogsQuery.data ?? NO_FUEL_LOGS;

  const latestOdometerByVehicle = useMemo(() => {
    const map: Record<string, number> = {};
    const record = (vehicleId: unknown, odometerKm: unknown) => {
      if (typeof vehicleId !== 'string') return;
      const trimmedId = vehicleId.trim();
      if (!trimmedId || typeof odometerKm !== 'number' || !Number.isFinite(odometerKm) || odometerKm < 0) {
        return;
      }
      const prev = map[trimmedId];
      if (prev === undefined || odometerKm > prev) {
        map[trimmedId] = odometerKm;
      }
    };
    for (const fl of allFuelLogs) {
      record(fl.vehicleId, fl.odometerKm);
    }
    for (const ml of allMaintenanceLogs) {
      record(ml.vehicleId, ml.odometerKm);
    }
    return map;
  }, [allFuelLogs, allMaintenanceLogs]);

  const reminders = useMemo(() => {
    const inputs: MaintenanceRecordInput[] = [];
    for (const log of allMaintenanceLogs) {
      const safeVehicleId = typeof log.vehicleId === 'string' ? log.vehicleId.trim() : '';
      if (!safeVehicleId || vehicleMap.get(safeVehicleId)?.isArchived) continue;
      const timestampMs = getTimestampMs(log.timestamp);
      if (timestampMs === null) continue;
      inputs.push({
        id: log.id,
        vehicleId: safeVehicleId,
        timestampMs,
        category: normalizeMaintenanceCategory(log.category),
        title: typeof log.title === 'string' ? log.title : '',
        cost: typeof log.cost === 'number' && Number.isFinite(log.cost) && log.cost >= 0 ? log.cost : 0,
        odometerKm: log.odometerKm,
        nextDueOdometerKm: log.nextDueOdometerKm,
        nextDueDateMs: getTimestampMs(log.nextDueDate) ?? undefined,
        provider: typeof log.provider === 'string' ? log.provider : undefined,
        notes: typeof log.notes === 'string' ? log.notes : undefined,
      });
    }
    return evaluateMaintenanceReminders(inputs, latestOdometerByVehicle);
  }, [allMaintenanceLogs, vehicleMap, latestOdometerByVehicle]);

  const scopedFuelLogs = useMemo(
    () =>
      effectiveVehicleId
        ? allFuelLogs.filter(
            (fl) => typeof fl.vehicleId === 'string' && fl.vehicleId.trim() === effectiveVehicleId,
          )
        : allFuelLogs,
    [allFuelLogs, effectiveVehicleId],
  );

  const scopedMaintenanceLogs = useMemo(
    () =>
      effectiveVehicleId
        ? allMaintenanceLogs.filter(
            (ml) => typeof ml.vehicleId === 'string' && ml.vehicleId.trim() === effectiveVehicleId,
          )
        : allMaintenanceLogs,
    [allMaintenanceLogs, effectiveVehicleId],
  );

  const tco = useMemo(
    () =>
      computeTotalCostOfOwnership(
        scopedFuelLogs,
        scopedMaintenanceLogs.map((log) => ({
          cost: log.cost,
          category: normalizeMaintenanceCategory(log.category),
          vehicleId: typeof log.vehicleId === 'string' ? log.vehicleId : undefined,
        })),
        effectiveVehicleId || undefined,
      ),
    [scopedFuelLogs, scopedMaintenanceLogs, effectiveVehicleId],
  );

  const filteredLogs = useMemo(
    () =>
      scopedMaintenanceLogs.filter((log) => {
        if (filterCategory && normalizeMaintenanceCategory(log.category) !== filterCategory) {
          return false;
        }
        if (filterPurpose && !matchesPurposeFilter(log.purpose, filterPurpose)) {
          return false;
        }
        return true;
      }),
    [scopedMaintenanceLogs, filterCategory, filterPurpose],
  );

  const costPerUnitValue = distanceUnit === 'mi' ? tco.costPerMile : tco.costPerKm;

  const openCreateSheet = () => {
    setEditingLog(null);
    setIsSheetOpen(true);
  };

  const openEditSheet = (log: MaintenanceLog) => {
    setEditingLog(log);
    setIsSheetOpen(true);
  };

  const closeSheet = () => {
    setIsSheetOpen(false);
    setEditingLog(null);
  };

  const handleDelete = (log: MaintenanceLog) => {
    if (!window.confirm(t('maintenance.card.deleteConfirm'))) return;
    setDeleteError(null);
    const safeReceiptUrl =
      typeof log.receiptUrl === 'string' && log.receiptUrl.trim() ? log.receiptUrl : undefined;
    void deleteMutation
      .mutateAsync({ id: log.id, receiptUrl: safeReceiptUrl })
      .catch((err) => {
        console.error('Failed to delete maintenance record:', err);
        setDeleteError(!navigator.onLine ? t('maintenance.offlineError') : t('maintenance.loadError'));
      });
  };

  if (maintenanceQuery.isError || vehiclesQuery.isError) {
    return (
      <div className="text-center py-10 px-4">
        <p role="alert" className="text-red-600 dark:text-red-400 bg-red-100 dark:bg-red-950/40 p-4 rounded-md">
          {!navigator.onLine ? t('maintenance.offlineError') : t('maintenance.loadError')}
        </p>
      </div>
    );
  }

  if (!!uid && (maintenanceQuery.isPending || vehiclesQuery.isPending)) {
    return (
      <div className="text-center py-8">
        <div className="animate-spin rounded-full h-10 w-10 border-2 border-gray-200 dark:border-gray-700 border-t-brand-primary mx-auto"></div>
        <p className="mt-2 text-sm text-gray-700 dark:text-gray-400 animate-pulse">
          {t('maintenance.loading')}
        </p>
      </div>
    );
  }

  return (
    <div className="container mx-auto max-w-4xl px-4 space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl font-medium tracking-tight text-gray-900 dark:text-gray-100">
            {t('maintenance.title')}
          </h2>
          <p className="text-sm text-gray-700 dark:text-gray-400 mt-0.5">
            {t('maintenance.subtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setIsTaxModalOpen(true)}
            className="brand-button-secondary"
          >
            <FileSpreadsheet size={16} aria-hidden="true" />
            <span>{t('taxReport.button')}</span>
          </button>
          <button
            type="button"
            onClick={openCreateSheet}
            disabled={activeVehicles.length === 0}
            className="brand-button-primary"
          >
            <Plus size={16} aria-hidden="true" />
            <span>{t('maintenance.logService')}</span>
          </button>
        </div>
      </div>

      {deleteError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-sm text-red-700 dark:text-red-300"
        >
          <span>{deleteError}</span>
          <button
            type="button"
            onClick={() => setDeleteError(null)}
            aria-label={t('maintenance.form.close')}
            className="p-1 rounded-md text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-900/40 transition-colors shrink-0"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}

      {offlineNotice && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/50 px-4 py-3 text-sm text-amber-800 dark:text-amber-200"
        >
          <span>{offlineNotice}</span>
          <button
            type="button"
            onClick={() => setOfflineNotice(null)}
            aria-label={t('maintenance.form.close')}
            className="p-1 rounded-md text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/40 transition-colors shrink-0"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}

      {fuelLogsQuery.isError && (
        <div
          role="alert"
          className="rounded-xl border border-amber-200 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/50 px-4 py-3 text-sm text-amber-800 dark:text-amber-200"
        >
          {!navigator.onLine ? t('maintenance.offlineError') : t('history.loadError')}
        </div>
      )}

      {/* Filters */}
      <div className="nocturne-card p-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label htmlFor="maintenance-filter-vehicle" className="nocturne-label">
            {t('maintenance.filters.vehicle')}
          </label>
          <select
            id="maintenance-filter-vehicle"
            value={effectiveVehicleId}
            onChange={(e) => setFilterVehicleId(e.target.value)}
            className="nocturne-input cursor-pointer"
          >
            <option value="">{t('maintenance.filters.allVehicles')}</option>
            {filterVehicleOptions.map((v) => {
              const vName = typeof v.name === 'string' && v.name.trim() ? v.name : v.id;
              const vMake = typeof v.make === 'string' && v.make.trim() ? v.make : '';
              return (
                <option key={v.id} value={v.id}>
                  {vMake ? `${vName} (${vMake})` : vName}
                </option>
              );
            })}
          </select>
        </div>

        <div>
          <label htmlFor="maintenance-filter-category" className="nocturne-label">
            {t('maintenance.filters.category')}
          </label>
          <select
            id="maintenance-filter-category"
            value={filterCategory}
            onChange={(e) => setFilterCategory(e.target.value)}
            className="nocturne-input cursor-pointer"
          >
            <option value="">{t('maintenance.filters.allCategories')}</option>
            {MAINTENANCE_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {t(`maintenance.categories.${cat}`)}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="maintenance-filter-purpose" className="nocturne-label">
            {t('purpose.label')}
          </label>
          <select
            id="maintenance-filter-purpose"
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
      </div>

      {/* TCO Summary Cards */}
      {(scopedFuelLogs.length > 0 || scopedMaintenanceLogs.length > 0) && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="nocturne-card p-4 flex flex-col items-center gap-1">
            <p className="text-[10px] font-medium text-gray-700 dark:text-gray-400 uppercase tracking-wider text-center">
              {t('maintenance.tco.fuel')}
            </p>
            <p className="text-xl font-semibold text-gray-900 dark:text-gray-100 fuel-numeral">
              {currencySymbol}
              {tco.fuelTotal.toFixed(2)}
            </p>
            {tco.combinedTotal > 0 && (
              <span className="text-[11px] text-gray-700 dark:text-gray-400 fuel-numeral">
                {tco.fuelSharePct.toFixed(1)}%
              </span>
            )}
          </div>

          <div className="nocturne-card p-4 flex flex-col items-center gap-1">
            <p className="text-[10px] font-medium text-gray-700 dark:text-gray-400 uppercase tracking-wider text-center">
              {t('maintenance.tco.maintenance')}
            </p>
            <p className="text-xl font-semibold text-gray-900 dark:text-gray-100 fuel-numeral">
              {currencySymbol}
              {tco.maintenanceTotal.toFixed(2)}
            </p>
            {tco.combinedTotal > 0 && (
              <span className="text-[11px] text-gray-700 dark:text-gray-400 fuel-numeral">
                {tco.maintenanceSharePct.toFixed(1)}%
              </span>
            )}
          </div>

          <div className="nocturne-card p-4 flex flex-col items-center gap-1">
            <p className="text-[10px] font-medium text-gray-700 dark:text-gray-400 uppercase tracking-wider text-center">
              {t('maintenance.tco.combined')}
            </p>
            <p className="text-xl font-semibold text-gray-900 dark:text-gray-100 fuel-numeral">
              {currencySymbol}
              {tco.combinedTotal.toFixed(2)}
            </p>
          </div>

          <div className="nocturne-card p-4 flex flex-col items-center gap-1">
            <p className="text-[10px] font-medium text-gray-700 dark:text-gray-400 uppercase tracking-wider text-center">
              {t('maintenance.tco.costPerUnit', { unit: distanceUnit })}
            </p>
            <p className="text-xl font-semibold text-gray-900 dark:text-gray-100 fuel-numeral">
              {costPerUnitValue !== null ? `${currencySymbol}${costPerUnitValue.toFixed(3)}` : 'N/A'}
            </p>
          </div>
        </div>
      )}

      {/* Reminders Strip */}
      {reminders.length > 0 && (
        <section aria-labelledby="maintenance-reminders-heading" className="space-y-3">
          <h3
            id="maintenance-reminders-heading"
            className="text-xs font-medium text-gray-700 dark:text-gray-400 uppercase tracking-wider flex items-center gap-1.5"
          >
            <CalendarClock size={14} className="text-amber-700 dark:text-brand-primary" aria-hidden="true" />
            <span>{t('maintenance.reminders.title')}</span>
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {reminders.map((rem) => {
              const rawVehicle = vehicleMap.get(rem.vehicleId);
              const vehicleName =
                typeof rawVehicle?.name === 'string' && rawVehicle.name.trim()
                  ? rawVehicle.name
                  : undefined;
              const safeCategory = normalizeMaintenanceCategory(rem.category);
              const safeTitle = typeof rem.title === 'string' ? rem.title : '';
              const kmText =
                rem.kmRemaining !== null
                  ? rem.kmRemaining <= 0
                    ? t('maintenance.reminders.kmOverdue', {
                        value: Math.round(Math.abs(convertDistance(rem.kmRemaining))),
                        unit: distanceUnit,
                      })
                    : t('maintenance.reminders.kmRemaining', {
                        value: Math.round(convertDistance(rem.kmRemaining)),
                        unit: distanceUnit,
                      })
                  : null;
              const daysText =
                rem.daysRemaining !== null
                  ? rem.daysRemaining === 0
                    ? t('maintenance.reminders.dueToday')
                    : rem.daysRemaining < 0
                      ? t('maintenance.reminders.daysOverdue', {
                          days: Math.abs(rem.daysRemaining),
                        })
                      : t('maintenance.reminders.daysRemaining', { days: rem.daysRemaining })
                  : null;

              return (
                <div
                  key={`${rem.vehicleId}-${safeCategory}-${rem.recordId}`}
                  className="nocturne-card p-4 flex flex-col justify-between gap-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-gray-900 dark:text-gray-100 truncate">
                        {safeTitle}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5 mt-1">
                        {vehicleName && (
                          <span className="nocturne-tag-neutral">{vehicleName}</span>
                        )}
                        <span className="nocturne-tag">
                          {t(`maintenance.categories.${safeCategory}`)}
                        </span>
                      </div>
                    </div>
                    <span
                      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium shrink-0 ${REMINDER_BADGE_CLASSES[rem.status]}`}
                    >
                      {t(REMINDER_LABEL_KEYS[rem.status])}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-700 dark:text-gray-400 fuel-numeral">
                    {kmText && <span>{kmText}</span>}
                    {daysText && <span>{daysText}</span>}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Service Records List / Empty State */}
      {activeVehicles.length === 0 && filteredLogs.length === 0 ? (
        <div className="nocturne-card p-8 text-center space-y-2">
          <Wrench size={28} className="mx-auto text-gray-400" aria-hidden="true" />
          <p className="text-gray-700 dark:text-gray-300 font-medium">
            {t('maintenance.emptyState.noVehicles')}
          </p>
        </div>
      ) : filteredLogs.length === 0 ? (
        <div className="nocturne-card p-8 text-center space-y-2">
          <Wrench size={28} className="mx-auto text-gray-400" aria-hidden="true" />
          <p className="text-gray-700 dark:text-gray-300 font-medium">
            {t('maintenance.emptyState.heading')}
          </p>
          <p className="text-gray-700 dark:text-gray-400 text-sm">
            {t('maintenance.emptyState.subtext')}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredLogs.map((log) => {
            const safeVehicleId = typeof log.vehicleId === 'string' ? log.vehicleId.trim() : '';
            const rawVehicle = safeVehicleId ? vehicleMap.get(safeVehicleId) : undefined;
            const vehicleName =
              typeof rawVehicle?.name === 'string' && rawVehicle.name.trim()
                ? rawVehicle.name
                : undefined;
            const safeCategory = normalizeMaintenanceCategory(log.category);
            const safeTitle = typeof log.title === 'string' ? log.title : '';
            const safeProvider =
              typeof log.provider === 'string' && log.provider.trim() ? log.provider : '';
            const safeNotes = typeof log.notes === 'string' && log.notes.trim() ? log.notes : '';
            const safeReceiptUrl =
              typeof log.receiptUrl === 'string' && log.receiptUrl.trim() ? log.receiptUrl : '';
            const hasValidCost = typeof log.cost === 'number' && Number.isFinite(log.cost);
            const validTimestamp = toValidDate(log.timestamp);
            const dateStr = validTimestamp ? formatDate(validTimestamp) : '';
            const dueParts: string[] = [];
            if (typeof log.nextDueOdometerKm === 'number' && Number.isFinite(log.nextDueOdometerKm)) {
              dueParts.push(`${Math.round(convertDistance(log.nextDueOdometerKm))} ${distanceUnit}`);
            }
            const validNextDueDate = toValidDate(log.nextDueDate);
            if (validNextDueDate) {
              dueParts.push(formatDate(validNextDueDate));
            }

            return (
              <article key={log.id} className="nocturne-card p-4 sm:p-5 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {dateStr && (
                        <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-300 uppercase tracking-wider fuel-numeral">
                          {dateStr}
                        </span>
                      )}
                      <span className="nocturne-tag">
                        {t(`maintenance.categories.${safeCategory}`)}
                      </span>
                      {vehicleName && (
                        <span className="nocturne-tag-neutral">{vehicleName}</span>
                      )}
                      {log.purpose && <TripPurposeBadge purpose={log.purpose} />}
                    </div>
                    <h4 className="text-base font-semibold text-gray-900 dark:text-gray-100 truncate">
                      {safeTitle}
                    </h4>
                  </div>

                  <p className="text-lg font-bold text-gray-900 dark:text-gray-100 fuel-numeral shrink-0">
                    {hasValidCost ? `${currencySymbol}${log.cost.toFixed(2)}` : 'N/A'}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-700 dark:text-gray-400">
                  {typeof log.odometerKm === 'number' && Number.isFinite(log.odometerKm) && (
                    <span className="fuel-numeral">
                      {t('maintenance.card.odometerAt', {
                        value: Math.round(convertDistance(log.odometerKm)),
                        unit: distanceUnit,
                      })}
                    </span>
                  )}
                  {safeProvider && <span>{safeProvider}</span>}
                  {dueParts.length > 0 && (
                    <span className="fuel-numeral text-amber-700 dark:text-brand-primary">
                      {t('maintenance.card.dueAt', { target: dueParts.join(' · ') })}
                    </span>
                  )}
                </div>

                {safeNotes && (
                  <p className="text-sm text-gray-700 dark:text-gray-300 whitespace-pre-line">
                    {safeNotes}
                  </p>
                )}

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-gray-200 dark:border-gray-700/60">
                  <div>
                    {safeReceiptUrl && (
                      <button
                        type="button"
                        onClick={() => setReceiptModalUrl(safeReceiptUrl)}
                        aria-label={
                          safeTitle
                            ? `${t('maintenance.card.viewReceipt')} — ${safeTitle}`
                            : t('maintenance.card.viewReceipt')
                        }
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-brand-primary hover:underline"
                      >
                        <FileText size={14} aria-hidden="true" />
                        <span>{t('maintenance.card.viewReceipt')}</span>
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openEditSheet(log)}
                      aria-label={
                        safeTitle
                          ? `${t('maintenance.card.edit')} ${safeTitle}`
                          : t('maintenance.card.edit')
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-700 hover:text-amber-700 dark:hover:text-amber-300 dark:hover:bg-gray-700/60 transition-colors"
                    >
                      <Edit3 size={14} aria-hidden="true" />
                      <span>{t('maintenance.card.edit')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(log)}
                      aria-label={
                        safeTitle
                          ? `${t('maintenance.card.delete')} ${safeTitle}`
                          : t('maintenance.card.delete')
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-700 hover:text-red-600 dark:hover:text-red-300 dark:hover:bg-red-900/30 transition-colors"
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      <span>{t('maintenance.card.delete')}</span>
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {isSheetOpen && (
        <MaintenanceSheet
          editingLog={editingLog}
          vehicles={allVehicles}
          initialVehicleId={effectiveVehicleId}
          latestOdometerByVehicle={latestOdometerByVehicle}
          userId={uid}
          onClose={closeSheet}
          onAdd={async (record) => {
            const res = await addMutation.mutateAsync(record);
            setOfflineNotice(res.savedOffline ? t('quickLog.messages.savedOffline') : null);
            return res;
          }}
          onUpdate={async (id, updates) => {
            const res = await updateMutation.mutateAsync({ id, updates });
            setOfflineNotice(res.savedOffline ? t('quickLog.messages.savedOffline') : null);
            return res;
          }}
        />
      )}

      {receiptModalUrl && (
        <ReceiptModal url={receiptModalUrl} onClose={() => setReceiptModalUrl(null)} />
      )}

      {isTaxModalOpen && (
        <TaxExpenseExportModal
          onClose={() => setIsTaxModalOpen(false)}
          initialVehicleId={effectiveVehicleId}
          initialPurpose={filterPurpose || 'all'}
        />
      )}
    </div>
  );
}

function MaintenancePageRouter(): JSX.Element {
  const [searchParams] = useSearchParams();
  const initialVehicleId = searchParams.get('vehicleId') ?? '';
  return <MaintenancePageInner initialVehicleId={initialVehicleId} />;
}

export default function MaintenancePage(): JSX.Element {
  const inRouter = useInRouterContext();
  if (inRouter) return <MaintenancePageRouter />;
  const standaloneVehicleId =
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('vehicleId') ?? ''
      : '';
  return <MaintenancePageInner initialVehicleId={standaloneVehicleId} />;
}
