import { JSX, ReactNode, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useInRouterContext } from 'react-router-dom';
import { AlertTriangle, ArrowRight, Wrench } from 'lucide-react';
import {
  computeTotalCostOfOwnership,
  evaluateMaintenanceReminders,
  type DistanceUnit,
  type MaintenanceRecordInput,
} from '@fuelog/core';
import type { Log, MaintenanceLog, Vehicle } from '../../utils/types';

interface TcoAndMaintenanceCardProps {
  fuelLogs: Log[];
  maintenanceLogs: MaintenanceLog[];
  vehicles: Vehicle[];
  selectedVehicleId?: string;
  currencySymbol: string;
  distanceUnit: DistanceUnit;
}

interface SafeLinkProps {
  to: string;
  className?: string;
  children: ReactNode;
}

function SafeLink({ to, className, children }: SafeLinkProps): JSX.Element {
  const inRouter = useInRouterContext();
  return inRouter ? (
    <Link to={to} className={className}>
      {children}
    </Link>
  ) : (
    <a href={to} className={className}>
      {children}
    </a>
  );
}

function getTimestampMs(
  ts: { toMillis?: () => number; toDate?: () => Date } | undefined,
): number | null {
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

export default function TcoAndMaintenanceCard({
  fuelLogs,
  maintenanceLogs,
  vehicles,
  selectedVehicleId = '',
  currencySymbol,
  distanceUnit,
}: TcoAndMaintenanceCardProps): JSX.Element {
  const { t } = useTranslation();

  const archivedVehicleIds = useMemo(
    () => new Set(vehicles.filter((v) => v.isArchived).map((v) => v.id)),
    [vehicles],
  );

  const { overdueCount, dueSoonCount } = useMemo(() => {
    const latestOdo: Record<string, number> = {};
    const recordOdo = (vehicleId: string | undefined, odometerKm: number | undefined) => {
      if (
        !vehicleId ||
        archivedVehicleIds.has(vehicleId) ||
        typeof odometerKm !== 'number' ||
        !Number.isFinite(odometerKm) ||
        odometerKm < 0
      ) {
        return;
      }
      const prev = latestOdo[vehicleId];
      if (prev === undefined || odometerKm > prev) {
        latestOdo[vehicleId] = odometerKm;
      }
    };

    for (const fl of fuelLogs) {
      recordOdo(fl.vehicleId, fl.odometerKm);
    }

    const inputs: MaintenanceRecordInput[] = [];
    for (const ml of maintenanceLogs) {
      if (archivedVehicleIds.has(ml.vehicleId)) continue;
      recordOdo(ml.vehicleId, ml.odometerKm);
      const timestampMs = getTimestampMs(ml.timestamp);
      if (timestampMs === null) continue;
      inputs.push({
        id: ml.id,
        vehicleId: ml.vehicleId,
        timestampMs,
        category: ml.category,
        title: ml.title,
        cost: ml.cost,
        odometerKm: ml.odometerKm,
        nextDueOdometerKm: ml.nextDueOdometerKm,
        nextDueDateMs: getTimestampMs(ml.nextDueDate) ?? undefined,
        provider: ml.provider,
        notes: ml.notes,
      });
    }

    const reminders = evaluateMaintenanceReminders(inputs, latestOdo);
    return {
      overdueCount: reminders.filter((r) => r.status === 'overdue').length,
      dueSoonCount: reminders.filter((r) => r.status === 'due_soon').length,
    };
  }, [fuelLogs, maintenanceLogs, archivedVehicleIds]);

  const tco = useMemo(
    () =>
      computeTotalCostOfOwnership(
        fuelLogs,
        maintenanceLogs,
        selectedVehicleId || undefined,
      ),
    [fuelLogs, maintenanceLogs, selectedVehicleId],
  );

  const hasUrgentReminders = overdueCount > 0 || dueSoonCount > 0;
  const maintenanceHref = selectedVehicleId
    ? `/maintenance?vehicleId=${encodeURIComponent(selectedVehicleId)}`
    : '/maintenance';

  if (maintenanceLogs.length === 0 && !hasUrgentReminders) {
    return (
      <div className="nocturne-card px-4 py-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-gray-300">
          <Wrench size={16} className="text-amber-700 dark:text-brand-primary shrink-0" aria-hidden="true" />
          <span>{t('dashboard.tco.sectionTitle')}</span>
        </div>
        <SafeLink
          to={maintenanceHref}
          className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-brand-primary hover:underline shrink-0"
        >
          {t('dashboard.tco.openMaintenance')}
          <ArrowRight size={14} aria-hidden="true" />
        </SafeLink>
      </div>
    );
  }

  const costPerDistance = distanceUnit === 'mi' ? tco.costPerMile : tco.costPerKm;

  return (
    <section aria-labelledby="tco-maintenance-heading" className="space-y-3">
      <h3
        id="tco-maintenance-heading"
        className="text-xs font-medium text-gray-700 dark:text-gray-400 uppercase tracking-wider"
      >
        {t('dashboard.tco.sectionTitle')}
      </h3>

      {hasUrgentReminders && (
        <div
          role="status"
          className={`nocturne-card p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-l-4 ${
            overdueCount > 0
              ? 'border-l-red-600 dark:border-l-red-400'
              : 'border-l-amber-600 dark:border-l-brand-primary'
          }`}
        >
          <div className="flex items-start sm:items-center gap-2.5 min-w-0">
            <AlertTriangle
              size={18}
              className={
                overdueCount > 0
                  ? 'text-red-700 dark:text-red-400 shrink-0 mt-0.5 sm:mt-0'
                  : 'text-amber-700 dark:text-brand-primary shrink-0 mt-0.5 sm:mt-0'
              }
              aria-hidden="true"
            />
            <div className="flex flex-wrap items-center gap-2">
              {overdueCount > 0 && (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-400">
                  {t('dashboard.tco.urgentBannerOverdue', { count: overdueCount })}
                </span>
              )}
              {dueSoonCount > 0 && (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-brand-primary">
                  {t('dashboard.tco.urgentBannerDueSoon', { count: dueSoonCount })}
                </span>
              )}
            </div>
          </div>

          <SafeLink
            to={maintenanceHref}
            className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-brand-primary hover:underline shrink-0"
          >
            {t('dashboard.tco.viewReminders')}
            <ArrowRight size={14} aria-hidden="true" />
          </SafeLink>
        </div>
      )}

      {(tco.combinedTotal > 0 || maintenanceLogs.length > 0) && (
        <div className="nocturne-card p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-gray-600 dark:text-gray-400">
                {t('dashboard.tco.combinedTotal')}
              </p>
              <p className="text-2xl font-medium fuel-numeral text-gray-900 dark:text-gray-100">
                {currencySymbol}
                {tco.combinedTotal.toFixed(2)}
              </p>
            </div>

            <div className="flex flex-col items-end gap-1">
              {costPerDistance !== null && (
                <span className="text-xs font-medium text-gray-700 dark:text-gray-300 fuel-numeral">
                  {t('dashboard.tco.costPerDistance', {
                    amount: `${currencySymbol}${costPerDistance.toFixed(3)}`,
                    unit: distanceUnit,
                  })}
                </span>
              )}
              <SafeLink
                to={maintenanceHref}
                className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-brand-primary hover:underline"
              >
                <Wrench size={13} aria-hidden="true" />
                <span>{t('dashboard.tco.openMaintenance')}</span>
                <ArrowRight size={13} aria-hidden="true" />
              </SafeLink>
            </div>
          </div>

          <div
            className="w-full h-2.5 rounded-full bg-gray-200 dark:bg-gray-700 overflow-hidden flex"
            aria-hidden="true"
          >
            <div
              className="h-full bg-amber-600 dark:bg-brand-primary transition-all duration-300"
              style={{ width: `${tco.fuelSharePct}%` }}
            />
            <div
              className="h-full bg-emerald-600 dark:bg-emerald-400 transition-all duration-300"
              style={{ width: `${tco.maintenanceSharePct}%` }}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-400">
                <span className="w-2 h-2 rounded-full bg-amber-600 dark:bg-brand-primary shrink-0" />
                <span>{t('dashboard.tco.fuelShare')}</span>
              </div>
              <p className="text-sm font-semibold text-gray-900 dark:text-gray-100 fuel-numeral">
                {currencySymbol}
                {tco.fuelTotal.toFixed(2)}{' '}
                <span className="text-xs font-normal text-gray-500 dark:text-gray-400">
                  ({tco.fuelSharePct.toFixed(1)}%)
                </span>
              </p>
            </div>

            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5 text-xs text-gray-600 dark:text-gray-400">
                <span className="w-2 h-2 rounded-full bg-emerald-600 dark:bg-emerald-400 shrink-0" />
                <span>{t('dashboard.tco.maintenanceShare')}</span>
              </div>
              <p className="text-sm font-semibold text-gray-900 dark:text-gray-100 fuel-numeral">
                {currencySymbol}
                {tco.maintenanceTotal.toFixed(2)}{' '}
                <span className="text-xs font-normal text-gray-500 dark:text-gray-400">
                  ({tco.maintenanceSharePct.toFixed(1)}%)
                </span>
              </p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
