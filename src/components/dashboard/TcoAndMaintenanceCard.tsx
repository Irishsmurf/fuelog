import { JSX, ReactNode, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useInRouterContext } from 'react-router-dom';
import { AlertTriangle, ArrowRight, Plus, Wrench } from 'lucide-react';
import {
  MAINTENANCE_CATEGORIES,
  computeTotalCostOfOwnership,
  evaluateMaintenanceReminders,
  type DistanceUnit,
  type MaintenanceCategory,
  type MaintenanceRecordInput,
} from '@fuelog/core';
import type { Log, MaintenanceLog, Vehicle } from '../../utils/types';
import OwnershipPaceStrip from '../maintenance/OwnershipPaceStrip';
import { formatTrackingSpan } from '../../utils/ownershipPace';

export interface LifetimeFuelSummary {
  totalCost: number;
  totalDistanceKm: number;
  logCount: number;
  earliestTimestampMs?: number;
}

interface TcoAndMaintenanceCardProps {
  fuelLogs: Log[];
  maintenanceLogs: MaintenanceLog[];
  vehicles: Vehicle[];
  selectedVehicleId?: string;
  lifetimeFuelSummary?: LifetimeFuelSummary | null;
  currencySymbol: string;
  distanceUnit?: DistanceUnit;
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
  if (typeof candidate.toDate === 'function') {
    try {
      const d = candidate.toDate();
      if (d instanceof Date && Number.isFinite(d.getTime())) return d.getTime();
    } catch {
      return null;
    }
  }
  return null;
}

function normalizeMaintenanceCategory(raw: unknown): MaintenanceCategory {
  return typeof raw === 'string' &&
    (MAINTENANCE_CATEGORIES as readonly string[]).includes(raw)
    ? (raw as MaintenanceCategory)
    : 'other';
}

export default function TcoAndMaintenanceCard({
  fuelLogs,
  maintenanceLogs,
  vehicles,
  selectedVehicleId = '',
  lifetimeFuelSummary = null,
  currencySymbol,
}: TcoAndMaintenanceCardProps): JSX.Element {
  const { t } = useTranslation();
  const trimmedVehicleId = selectedVehicleId.trim();

  const archivedVehicleIds = useMemo(
    () =>
      new Set(
        vehicles
          .filter((v) => v.isArchived && typeof v.id === 'string')
          .map((v) => v.id.trim()),
      ),
    [vehicles],
  );

  const scopedFuelLogs = useMemo(
    () =>
      trimmedVehicleId
        ? fuelLogs.filter(
            (fl) => typeof fl.vehicleId === 'string' && fl.vehicleId.trim() === trimmedVehicleId,
          )
        : fuelLogs,
    [fuelLogs, trimmedVehicleId],
  );

  const scopedMaintenanceLogs = useMemo(
    () =>
      trimmedVehicleId
        ? maintenanceLogs.filter(
            (ml) => typeof ml.vehicleId === 'string' && ml.vehicleId.trim() === trimmedVehicleId,
          )
        : maintenanceLogs,
    [maintenanceLogs, trimmedVehicleId],
  );

  const { overdueCount, dueSoonCount } = useMemo(() => {
    const latestOdo: Record<string, number> = {};
    const recordOdo = (vehicleId: unknown, odometerKm: unknown) => {
      if (typeof vehicleId !== 'string') return;
      const id = vehicleId.trim();
      if (
        !id ||
        archivedVehicleIds.has(id) ||
        typeof odometerKm !== 'number' ||
        !Number.isFinite(odometerKm) ||
        odometerKm < 0
      ) {
        return;
      }
      const prev = latestOdo[id];
      if (prev === undefined || odometerKm > prev) {
        latestOdo[id] = odometerKm;
      }
    };

    for (const fl of scopedFuelLogs) {
      recordOdo(fl.vehicleId, fl.odometerKm);
    }

    const inputs: MaintenanceRecordInput[] = [];
    for (const ml of scopedMaintenanceLogs) {
      const vehicleId = typeof ml.vehicleId === 'string' ? ml.vehicleId.trim() : '';
      if (!vehicleId || archivedVehicleIds.has(vehicleId)) continue;
      recordOdo(vehicleId, ml.odometerKm);
      const timestampMs = getTimestampMs(ml.timestamp);
      if (timestampMs === null) continue;
      inputs.push({
        id: ml.id,
        vehicleId,
        timestampMs,
        category: normalizeMaintenanceCategory(ml.category),
        title: typeof ml.title === 'string' ? ml.title : '',
        cost: typeof ml.cost === 'number' && Number.isFinite(ml.cost) && ml.cost >= 0 ? ml.cost : 0,
        odometerKm: ml.odometerKm,
        nextDueOdometerKm: ml.nextDueOdometerKm,
        nextDueDateMs: getTimestampMs(ml.nextDueDate) ?? undefined,
        provider: typeof ml.provider === 'string' ? ml.provider : undefined,
        notes: typeof ml.notes === 'string' ? ml.notes : undefined,
      });
    }

    const reminders = evaluateMaintenanceReminders(inputs, latestOdo, undefined, {
      dateComparison: 'calendar',
    });
    return {
      overdueCount: reminders.filter((r) => r.status === 'overdue').length,
      dueSoonCount: reminders.filter((r) => r.status === 'due_soon').length,
    };
  }, [scopedFuelLogs, scopedMaintenanceLogs, archivedVehicleIds]);

  const tco = useMemo(() => {
    const hasLifetimeFuel =
      !!lifetimeFuelSummary &&
      ((typeof lifetimeFuelSummary.logCount === 'number' &&
        Number.isFinite(lifetimeFuelSummary.logCount) &&
        lifetimeFuelSummary.logCount > 0) ||
        (typeof lifetimeFuelSummary.totalCost === 'number' &&
          Number.isFinite(lifetimeFuelSummary.totalCost) &&
          lifetimeFuelSummary.totalCost > 0));

    const earliestWindowFuelMs = scopedFuelLogs.reduce<number | undefined>((min, fl) => {
      const ts = getTimestampMs(fl.timestamp);
      if (ts === null) return min;
      return min === undefined ? ts : Math.min(min, ts);
    }, undefined);
    const lifetimeEarliestMs =
      typeof lifetimeFuelSummary?.earliestTimestampMs === 'number' &&
      Number.isFinite(lifetimeFuelSummary.earliestTimestampMs)
        ? lifetimeFuelSummary.earliestTimestampMs
        : undefined;
    const earliestFuelMs =
      lifetimeEarliestMs !== undefined && earliestWindowFuelMs !== undefined
        ? Math.min(lifetimeEarliestMs, earliestWindowFuelMs)
        : (lifetimeEarliestMs ?? earliestWindowFuelMs);

    const tcoFuelInputs = hasLifetimeFuel
      ? [
          {
            cost: lifetimeFuelSummary.totalCost,
            distanceKm: lifetimeFuelSummary.totalDistanceKm,
            timestampMs: earliestFuelMs,
            vehicleId: trimmedVehicleId || undefined,
          },
        ]
      : scopedFuelLogs.map((fl) => ({
          cost: fl.cost,
          distanceKm: fl.distanceKm,
          timestampMs: getTimestampMs(fl.timestamp) ?? undefined,
          vehicleId: typeof fl.vehicleId === 'string' ? fl.vehicleId : undefined,
        }));

    const normalizedMaintenance = scopedMaintenanceLogs.map((ml) => ({
      cost: ml.cost,
      category: normalizeMaintenanceCategory(ml.category),
      timestampMs: getTimestampMs(ml.timestamp) ?? undefined,
      vehicleId: typeof ml.vehicleId === 'string' ? ml.vehicleId : undefined,
    }));

    return computeTotalCostOfOwnership(
      tcoFuelInputs,
      normalizedMaintenance,
      trimmedVehicleId || undefined,
      earliestFuelMs !== undefined ? { earliestTimestampMs: earliestFuelMs } : undefined,
    );
  }, [lifetimeFuelSummary, scopedFuelLogs, scopedMaintenanceLogs, trimmedVehicleId]);

  const hasUrgentReminders = overdueCount > 0 || dueSoonCount > 0;
  const maintenanceHref = trimmedVehicleId
    ? `/maintenance?vehicleId=${encodeURIComponent(trimmedVehicleId)}`
    : '/maintenance';
  const logServiceHref = trimmedVehicleId
    ? `/?type=service&vehicleId=${encodeURIComponent(trimmedVehicleId)}`
    : '/?type=service';

  if (scopedMaintenanceLogs.length === 0) {
    return (
      <div className="nocturne-card px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
        <div className="flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-gray-300">
          <Wrench size={16} className="text-amber-700 dark:text-brand-primary shrink-0" aria-hidden="true" />
          <span>{t('dashboard.tco.sectionTitle')}</span>
        </div>
        <div className="flex flex-wrap items-center gap-4 shrink-0">
          <SafeLink
            to={logServiceHref}
            className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-brand-primary hover:underline shrink-0"
          >
            <Plus size={14} aria-hidden="true" />
            <span>{t('dashboard.tco.logService')}</span>
          </SafeLink>
          <SafeLink
            to={maintenanceHref}
            className="inline-flex items-center gap-1 text-xs font-semibold text-gray-700 dark:text-gray-300 hover:text-amber-700 dark:hover:text-brand-primary hover:underline shrink-0"
          >
            <span>{t('dashboard.tco.openMaintenance')}</span>
            <ArrowRight size={14} aria-hidden="true" />
          </SafeLink>
        </div>
      </div>
    );
  }

  const spanLabel = formatTrackingSpan(t, tco.trackingSpanDays, tco.trackingSpanMonths);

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
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-lg text-xs font-medium bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-400">
                  {t('dashboard.tco.urgentBannerOverdue', { count: overdueCount })}
                </span>
              )}
              {dueSoonCount > 0 && (
                <span className="inline-flex items-center px-2.5 py-0.5 rounded-lg text-xs font-medium bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-brand-primary">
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

      <div className="nocturne-card p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5">
          <div>
            <p className="text-xs font-medium text-gray-700 dark:text-gray-400">
              {t('dashboard.tco.combinedTotal')}
            </p>
            <p className="text-2xl font-medium fuel-numeral text-gray-900 dark:text-gray-100">
              {currencySymbol}
              {tco.combinedTotal.toFixed(2)}
            </p>
            {spanLabel && (
              <p className="text-xs text-gray-700 dark:text-gray-400 mt-0.5">{spanLabel}</p>
            )}
          </div>

          <div className="flex flex-wrap items-center sm:justify-end gap-3.5 shrink-0">
            <SafeLink
              to={logServiceHref}
              className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-brand-primary hover:underline"
            >
              <Plus size={13} aria-hidden="true" />
              <span>{t('dashboard.tco.logService')}</span>
            </SafeLink>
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

        {tco.costPerMonth !== null && tco.costPerQuarter !== null && tco.costPerYear !== null && (
          <OwnershipPaceStrip
            currencySymbol={currencySymbol}
            items={[
              { key: 'perMonth', label: t('dashboard.tco.perMonth'), amount: tco.costPerMonth },
              { key: 'perQuarter', label: t('dashboard.tco.perQuarter'), amount: tco.costPerQuarter },
              { key: 'perYear', label: t('dashboard.tco.perYear'), amount: tco.costPerYear },
            ]}
          />
        )}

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
            <div className="flex items-center gap-1.5 text-xs text-gray-700 dark:text-gray-400">
              <span className="w-2 h-2 rounded-full bg-amber-600 dark:bg-brand-primary shrink-0" />
              <span>{t('dashboard.tco.fuelShare')}</span>
            </div>
            <p className="text-sm font-semibold text-gray-900 dark:text-gray-100 fuel-numeral">
              {currencySymbol}
              {tco.fuelTotal.toFixed(2)}{' '}
              <span className="text-xs font-normal text-gray-700 dark:text-gray-400">
                ({tco.fuelSharePct.toFixed(1)}%)
              </span>
            </p>
          </div>

          <div className="space-y-0.5">
            <div className="flex items-center gap-1.5 text-xs text-gray-700 dark:text-gray-400">
              <span className="w-2 h-2 rounded-full bg-emerald-600 dark:bg-emerald-400 shrink-0" />
              <span>{t('dashboard.tco.maintenanceShare')}</span>
            </div>
            <p className="text-sm font-semibold text-gray-900 dark:text-gray-100 fuel-numeral">
              {currencySymbol}
              {tco.maintenanceTotal.toFixed(2)}{' '}
              <span className="text-xs font-normal text-gray-700 dark:text-gray-400">
                ({tco.maintenanceSharePct.toFixed(1)}%)
              </span>
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
