import { JSX, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useInRouterContext, useSearchParams } from 'react-router-dom';
import {
  CalendarClock,
  Edit3,
  FileText,
  Plus,
  Trash2,
  Wrench,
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

const NO_VEHICLES: Vehicle[] = [];
const NO_FUEL_LOGS: Log[] = [];
const NO_MAINTENANCE_LOGS: MaintenanceLog[] = [];

const REMINDER_BADGE_CLASSES: Record<MaintenanceReminderStatus, string> = {
  overdue: 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-400',
  due_soon: 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-brand-primary',
  upcoming: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300',
};

const REMINDER_LABEL_KEYS: Record<MaintenanceReminderStatus, string> = {
  overdue: 'maintenance.reminders.overdue',
  due_soon: 'maintenance.reminders.dueSoon',
  upcoming: 'maintenance.reminders.upcoming',
};

function getTimestampMs(ts: { toMillis?: () => number; toDate?: () => Date } | undefined): number | null {
  if (!ts) return null;
  if (typeof ts.toMillis === 'function') {
    const ms = ts.toMillis();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof ts.toDate === 'function') {
    const ms = ts.toDate().getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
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
  const [isSheetOpen, setIsSheetOpen] = useState<boolean>(false);
  const [editingLog, setEditingLog] = useState<MaintenanceLog | null>(null);
  const [receiptModalUrl, setReceiptModalUrl] = useState<string | null>(null);

  const since = useMemo(() => new Date(0), []);
  const vehiclesQuery = useVehicles(uid, { includeArchived: true });
  const maintenanceQuery = useMaintenanceLogs(uid, filterVehicleId || undefined);
  const fuelLogsQuery = useLogsSince(uid, since, filterVehicleId || undefined);

  const addMutation = useAddMaintenanceLog(uid);
  const updateMutation = useUpdateMaintenanceLog(uid);
  const deleteMutation = useDeleteMaintenanceLog(uid);

  const allVehicles = vehiclesQuery.data ?? NO_VEHICLES;
  const activeVehicles = useMemo(
    () => allVehicles.filter((v) => !v.isArchived),
    [allVehicles],
  );
  const vehicleMap = useMemo(
    () => new Map(allVehicles.map((v) => [v.id, v])),
    [allVehicles],
  );

  const filterVehicleOptions = useMemo(() => {
    if (!filterVehicleId || activeVehicles.some((v) => v.id === filterVehicleId)) {
      return activeVehicles;
    }
    const matchedArchived = vehicleMap.get(filterVehicleId);
    return matchedArchived ? [matchedArchived, ...activeVehicles] : activeVehicles;
  }, [activeVehicles, filterVehicleId, vehicleMap]);

  const maintenanceLogs = maintenanceQuery.data ?? NO_MAINTENANCE_LOGS;
  const fuelLogs = fuelLogsQuery.data ?? NO_FUEL_LOGS;

  const latestOdometerByVehicle = useMemo(() => {
    const map: Record<string, number> = {};
    const record = (vehicleId: string | undefined, odometerKm: number | undefined) => {
      if (!vehicleId || typeof odometerKm !== 'number' || !Number.isFinite(odometerKm) || odometerKm < 0) {
        return;
      }
      const prev = map[vehicleId];
      if (prev === undefined || odometerKm > prev) {
        map[vehicleId] = odometerKm;
      }
    };
    for (const fl of fuelLogs) {
      record(fl.vehicleId, fl.odometerKm);
    }
    for (const ml of maintenanceLogs) {
      record(ml.vehicleId, ml.odometerKm);
    }
    return map;
  }, [fuelLogs, maintenanceLogs]);

  const reminders = useMemo(() => {
    const inputs: MaintenanceRecordInput[] = [];
    for (const log of maintenanceLogs) {
      if (vehicleMap.get(log.vehicleId)?.isArchived) continue;
      const timestampMs = getTimestampMs(log.timestamp);
      if (timestampMs === null) continue;
      inputs.push({
        id: log.id,
        vehicleId: log.vehicleId,
        timestampMs,
        category: log.category,
        title: log.title,
        cost: log.cost,
        odometerKm: log.odometerKm,
        nextDueOdometerKm: log.nextDueOdometerKm,
        nextDueDateMs: getTimestampMs(log.nextDueDate) ?? undefined,
        provider: log.provider,
        notes: log.notes,
      });
    }
    return evaluateMaintenanceReminders(inputs, latestOdometerByVehicle);
  }, [maintenanceLogs, vehicleMap, latestOdometerByVehicle]);

  const tco = useMemo(
    () => computeTotalCostOfOwnership(fuelLogs, maintenanceLogs, filterVehicleId || undefined),
    [fuelLogs, maintenanceLogs, filterVehicleId],
  );

  const filteredLogs = useMemo(
    () =>
      filterCategory
        ? maintenanceLogs.filter((log) => log.category === (filterCategory as MaintenanceCategory))
        : maintenanceLogs,
    [maintenanceLogs, filterCategory],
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
    void deleteMutation
      .mutateAsync({ id: log.id, receiptUrl: log.receiptUrl })
      .catch((err) => console.error('Failed to delete maintenance record:', err));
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
        <p className="mt-2 text-sm text-gray-500 dark:text-gray-400 animate-pulse">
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
          <p className="text-sm text-gray-600 dark:text-gray-400 mt-0.5">
            {t('maintenance.subtitle')}
          </p>
        </div>

        <button
          type="button"
          onClick={openCreateSheet}
          disabled={activeVehicles.length === 0}
          className="brand-button-primary shrink-0"
        >
          <Plus size={16} aria-hidden="true" />
          <span>{t('maintenance.logService')}</span>
        </button>
      </div>

      {/* Filters */}
      <div className="nocturne-card p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label htmlFor="maintenance-filter-vehicle" className="nocturne-label">
            {t('maintenance.filters.vehicle')}
          </label>
          <select
            id="maintenance-filter-vehicle"
            value={filterVehicleId}
            onChange={(e) => setFilterVehicleId(e.target.value)}
            className="nocturne-input cursor-pointer"
          >
            <option value="">{t('maintenance.filters.allVehicles')}</option>
            {filterVehicleOptions.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name} ({v.make})
              </option>
            ))}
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
      </div>

      {/* TCO Summary Cards */}
      {(fuelLogs.length > 0 || maintenanceLogs.length > 0) && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="nocturne-card p-4 flex flex-col items-center gap-1">
            <p className="text-[10px] font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider text-center">
              {t('maintenance.tco.fuel')}
            </p>
            <p className="text-xl font-semibold text-gray-900 dark:text-gray-100 fuel-numeral">
              {currencySymbol}
              {tco.fuelTotal.toFixed(2)}
            </p>
            {tco.combinedTotal > 0 && (
              <span className="text-[11px] text-gray-500 dark:text-gray-400 fuel-numeral">
                {tco.fuelSharePct.toFixed(1)}%
              </span>
            )}
          </div>

          <div className="nocturne-card p-4 flex flex-col items-center gap-1">
            <p className="text-[10px] font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider text-center">
              {t('maintenance.tco.maintenance')}
            </p>
            <p className="text-xl font-semibold text-gray-900 dark:text-gray-100 fuel-numeral">
              {currencySymbol}
              {tco.maintenanceTotal.toFixed(2)}
            </p>
            {tco.combinedTotal > 0 && (
              <span className="text-[11px] text-gray-500 dark:text-gray-400 fuel-numeral">
                {tco.maintenanceSharePct.toFixed(1)}%
              </span>
            )}
          </div>

          <div className="nocturne-card p-4 flex flex-col items-center gap-1">
            <p className="text-[10px] font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider text-center">
              {t('maintenance.tco.combined')}
            </p>
            <p className="text-xl font-semibold text-gray-900 dark:text-gray-100 fuel-numeral">
              {currencySymbol}
              {tco.combinedTotal.toFixed(2)}
            </p>
          </div>

          <div className="nocturne-card p-4 flex flex-col items-center gap-1">
            <p className="text-[10px] font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider text-center">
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
              const vehicleName = vehicleMap.get(rem.vehicleId)?.name;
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
                  key={`${rem.vehicleId}-${rem.category}-${rem.recordId}`}
                  className="nocturne-card p-4 flex flex-col justify-between gap-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-gray-900 dark:text-gray-100 truncate">
                        {rem.title}
                      </p>
                      <div className="flex flex-wrap items-center gap-1.5 mt-1">
                        {vehicleName && (
                          <span className="nocturne-tag-neutral">{vehicleName}</span>
                        )}
                        <span className="nocturne-tag">
                          {t(`maintenance.categories.${rem.category}`)}
                        </span>
                      </div>
                    </div>
                    <span
                      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium shrink-0 ${REMINDER_BADGE_CLASSES[rem.status]}`}
                    >
                      {t(REMINDER_LABEL_KEYS[rem.status])}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-600 dark:text-gray-400 fuel-numeral">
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
          <p className="text-gray-500 dark:text-gray-400 text-sm">
            {t('maintenance.emptyState.subtext')}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredLogs.map((log) => {
            const vehicleName = vehicleMap.get(log.vehicleId)?.name;
            const dateStr = log.timestamp?.toDate ? formatDate(log.timestamp.toDate()) : '';
            const dueParts: string[] = [];
            if (typeof log.nextDueOdometerKm === 'number' && Number.isFinite(log.nextDueOdometerKm)) {
              dueParts.push(`${Math.round(convertDistance(log.nextDueOdometerKm))} ${distanceUnit}`);
            }
            if (log.nextDueDate?.toDate) {
              dueParts.push(formatDate(log.nextDueDate.toDate()));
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
                        {t(`maintenance.categories.${log.category}`)}
                      </span>
                      {vehicleName && (
                        <span className="nocturne-tag-neutral">{vehicleName}</span>
                      )}
                    </div>
                    <h4 className="text-base font-semibold text-gray-900 dark:text-gray-100 truncate">
                      {log.title}
                    </h4>
                  </div>

                  <p className="text-lg font-bold text-gray-900 dark:text-gray-100 fuel-numeral shrink-0">
                    {currencySymbol}
                    {log.cost.toFixed(2)}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-600 dark:text-gray-400">
                  {typeof log.odometerKm === 'number' && Number.isFinite(log.odometerKm) && (
                    <span className="fuel-numeral">
                      {t('maintenance.card.odometerAt', {
                        value: Math.round(convertDistance(log.odometerKm)),
                        unit: distanceUnit,
                      })}
                    </span>
                  )}
                  {log.provider && <span>{log.provider}</span>}
                  {dueParts.length > 0 && (
                    <span className="fuel-numeral text-amber-700 dark:text-brand-primary">
                      {t('maintenance.card.dueAt', { target: dueParts.join(' · ') })}
                    </span>
                  )}
                </div>

                {log.notes && (
                  <p className="text-sm text-gray-700 dark:text-gray-300 whitespace-pre-line">
                    {log.notes}
                  </p>
                )}

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-gray-200 dark:border-gray-700/60">
                  <div>
                    {log.receiptUrl && (
                      <button
                        type="button"
                        onClick={() => setReceiptModalUrl(log.receiptUrl!)}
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
                      aria-label={`${t('maintenance.card.edit')} ${log.title}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-700 hover:text-amber-700 dark:hover:text-brand-primary transition-colors"
                    >
                      <Edit3 size={14} aria-hidden="true" />
                      <span>{t('maintenance.card.edit')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(log)}
                      aria-label={`${t('maintenance.card.delete')} ${log.title}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-gray-700 hover:text-red-600 dark:hover:text-red-400 transition-colors"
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
          initialVehicleId={filterVehicleId}
          latestOdometerByVehicle={latestOdometerByVehicle}
          userId={uid}
          onClose={closeSheet}
          onAdd={(record) => addMutation.mutateAsync(record)}
          onUpdate={(id, updates) => updateMutation.mutateAsync({ id, updates })}
        />
      )}

      {receiptModalUrl && (
        <ReceiptModal url={receiptModalUrl} onClose={() => setReceiptModalUrl(null)} />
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
