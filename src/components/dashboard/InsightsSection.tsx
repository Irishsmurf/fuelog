import { JSX, ReactNode, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useInRouterContext } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Award,
  CalendarClock,
  TrendingUp,
} from 'lucide-react';
import {
  computeDriverInsights,
  efficiencyForUnit,
  type EfficiencyUnit,
  type InsightLog,
  type InsightStation,
  type InsightVehicle,
  type RefuelPrediction,
  type SpendForecast,
} from '@fuelog/core';
import type { Log, Station, Vehicle } from '../../utils/types';

interface Props {
  logs: Log[];
  vehicles: Vehicle[];
  stations: Station[];
  homeCurrency: string;
  monthlyBudget?: number | null;
  currencySymbol: string;
  efficiencyUnit: EfficiencyUnit;
  efficiencyLabel: string;
}

interface InsightLinkProps {
  to: string;
  className?: string;
  ariaLabel?: string;
  children: ReactNode;
}

function InsightLink({ to, className, ariaLabel, children }: InsightLinkProps): JSX.Element {
  const inRouter = useInRouterContext();
  return inRouter ? (
    <Link to={to} className={className} aria-label={ariaLabel}>
      {children}
    </Link>
  ) : (
    <a href={to} className={className} aria-label={ariaLabel}>
      {children}
    </a>
  );
}

const getTimestampMs = (ts: Log['timestamp'] | undefined): number | null => {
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
};

const FORECAST_BADGE_CLASSES: Record<SpendForecast['status'], string> = {
  on_track: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400',
  caution: 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-brand-primary',
  over_pace: 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-400',
  no_budget: 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300',
};

const FORECAST_BAR_CLASSES: Record<Exclude<SpendForecast['status'], 'no_budget'>, string> = {
  on_track: 'bg-emerald-600',
  caution: 'bg-amber-600',
  over_pace: 'bg-red-600',
};

function getPredictionStatus(pred: RefuelPrediction): {
  key: 'dueToday' | 'overdueDays' | 'dueInDays';
  days?: number;
  badgeClass: string;
} {
  if (Math.abs(pred.daysUntil) < 0.5) {
    return {
      key: 'dueToday',
      badgeClass: 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-brand-primary',
    };
  }
  if (pred.isOverdue) {
    return {
      key: 'overdueDays',
      days: Math.max(1, Math.abs(Math.round(pred.daysUntil))),
      badgeClass: 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-400',
    };
  }
  return {
    key: 'dueInDays',
    days: Math.max(1, Math.round(pred.daysUntil)),
    badgeClass: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400',
  };
}

export default function InsightsSection({
  logs,
  vehicles,
  stations,
  homeCurrency,
  monthlyBudget,
  currencySymbol,
  efficiencyUnit,
  efficiencyLabel,
}: Props): JSX.Element {
  const { t } = useTranslation();

  const insights = useMemo(() => {
    const insightLogs: InsightLog[] = [];
    for (const log of logs) {
      const at = getTimestampMs(log.timestamp);
      if (
        at === null ||
        !Number.isFinite(log.cost) ||
        !Number.isFinite(log.fuelAmountLiters) ||
        !Number.isFinite(log.distanceKm)
      ) {
        continue;
      }
      insightLogs.push({
        id: typeof log.id === 'string' ? log.id : '',
        at,
        cost: log.cost,
        fuelAmountLiters: log.fuelAmountLiters,
        distanceKm: log.distanceKm,
        vehicleId: typeof log.vehicleId === 'string' ? log.vehicleId : undefined,
        brand: typeof log.brand === 'string' ? log.brand : undefined,
        stationId: typeof log.stationId === 'string' ? log.stationId : undefined,
        homeCurrency: typeof log.homeCurrency === 'string' ? log.homeCurrency : undefined,
        fillType: log.fillType,
        missedPrevious: log.missedPrevious,
      });
    }

    const insightVehicles: InsightVehicle[] = vehicles.map((v) => ({
      id: typeof v.id === 'string' ? v.id : '',
      name: typeof v.name === 'string' ? v.name : '',
      isArchived: v.isArchived,
    }));

    const insightStations: InsightStation[] = stations.map((s) => ({
      id: typeof s.id === 'string' ? s.id : '',
      name: typeof s.name === 'string' ? s.name : '',
      brand: typeof s.brand === 'string' ? s.brand : undefined,
    }));

    const safeHomeCurrency =
      typeof homeCurrency === 'string' && homeCurrency.trim()
        ? homeCurrency.trim()
        : 'EUR';

    return computeDriverInsights({
      logs: insightLogs,
      vehicles: insightVehicles,
      stations: insightStations,
      homeCurrency: safeHomeCurrency,
      monthlyBudget: monthlyBudget ?? null,
    });
  }, [logs, vehicles, stations, homeCurrency, monthlyBudget]);

  const { forecast, refuelPredictions, anomalies, bestValueStations } = insights;
  const topPredictions = refuelPredictions.slice(0, 2);
  const topAnomaly = anomalies[0];
  const bestStation = bestValueStations[0];

  const ratioPercent = Math.round((forecast.projectedBudgetRatio ?? 0) * 100);
  const clampedBarPercent = Math.max(0, Math.min(100, ratioPercent));

  const recentEff = topAnomaly
    ? efficiencyForUnit(topAnomaly.recentKmPerLitre, 1, efficiencyUnit)
    : null;
  const baselineEff = topAnomaly
    ? efficiencyForUnit(topAnomaly.baselineKmPerLitre, 1, efficiencyUnit)
    : null;

  return (
    <section aria-labelledby="driver-insights-heading" className="space-y-3">
      <h3
        id="driver-insights-heading"
        className="text-xs font-medium text-gray-700 dark:text-gray-400 uppercase tracking-wider"
      >
        {t('dashboard.insights.sectionTitle')}
      </h3>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* 1. Spend Forecast & Budget Pace */}
        <div className="nocturne-card p-4 sm:p-5 flex flex-col justify-between gap-3">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-gray-400">
              <TrendingUp size={16} className="text-amber-700 dark:text-brand-primary shrink-0" aria-hidden="true" />
              <span>{t('dashboard.insights.spendForecast')}</span>
            </div>
            <span
              className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium shrink-0 ${FORECAST_BADGE_CLASSES[forecast.status]}`}
            >
              {t(`dashboard.insights.status_${forecast.status}`)}
            </span>
          </div>

          <div className="space-y-2">
            <p className="text-2xl font-medium fuel-numeral text-gray-900 dark:text-gray-100">
              {currencySymbol}
              {forecast.projectedTotal.toFixed(2)}
            </p>
            <p className="text-xs text-gray-700 dark:text-gray-400 fuel-numeral">
              {t('dashboard.insights.mtdProgress', {
                mtd: `${currencySymbol}${forecast.mtdSpend.toFixed(2)}`,
                day: forecast.dayOfMonth,
                days: forecast.daysInMonth,
              })}
            </p>
          </div>

          {forecast.budget !== null && forecast.status !== 'no_budget' && (
            <div className="space-y-1.5 pt-1">
              <div
                role="progressbar"
                aria-valuenow={clampedBarPercent}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={t('dashboard.insights.budgetRatio', {
                  percent: ratioPercent,
                  budget: `${currencySymbol}${forecast.budget.toFixed(2)}`,
                })}
                className="w-full h-2 rounded-full bg-gray-200 dark:bg-gray-700 overflow-hidden"
              >
                <div
                  className={`h-full rounded-full transition-all duration-300 ${FORECAST_BAR_CLASSES[forecast.status]}`}
                  style={{ width: `${clampedBarPercent}%` }}
                />
              </div>
              <p className="text-xs text-gray-700 dark:text-gray-400 fuel-numeral">
                {t('dashboard.insights.budgetRatio', {
                  percent: ratioPercent,
                  budget: `${currencySymbol}${forecast.budget.toFixed(2)}`,
                })}
              </p>
            </div>
          )}
        </div>

        {/* 2. Next Fill-Up Predictor */}
        {topPredictions.length > 0 && (
          <div className="nocturne-card p-4 sm:p-5 flex flex-col justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-gray-400">
              <CalendarClock size={16} className="text-amber-700 dark:text-brand-primary shrink-0" aria-hidden="true" />
              <span>{t('dashboard.insights.nextFill')}</span>
            </div>

            <div className="divide-y divide-gray-200 dark:divide-gray-700/60">
              {topPredictions.map((pred) => {
                const status = getPredictionStatus(pred);
                const statusLabel =
                  status.key === 'dueToday'
                    ? t('dashboard.insights.dueToday')
                    : t(`dashboard.insights.${status.key}`, { days: status.days });
                return (
                  <div
                    key={pred.vehicleId}
                    className="py-2 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">
                          {pred.vehicleName}
                        </span>
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${status.badgeClass}`}
                        >
                          {statusLabel}
                        </span>
                      </div>
                      {pred.estimatedCost !== null && (
                        <p className="text-xs text-gray-700 dark:text-gray-400 fuel-numeral">
                          {t('dashboard.insights.estFillCost', {
                            amount: `${currencySymbol}${pred.estimatedCost.toFixed(0)}`,
                          })}
                        </p>
                      )}
                    </div>

                    <InsightLink
                      to={`/?vehicleId=${encodeURIComponent(pred.vehicleId)}`}
                      ariaLabel={`${t('dashboard.insights.logFillNow')} — ${pred.vehicleName}`}
                      className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-brand-primary hover:underline shrink-0"
                    >
                      {t('dashboard.insights.logFillNow')}
                      <ArrowRight size={14} aria-hidden="true" />
                    </InsightLink>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 3. Efficiency Anomaly Alert */}
        {topAnomaly && (
          <div
            role="status"
            className={`nocturne-card p-4 sm:p-5 flex flex-col justify-between gap-3 border-l-4 ${
              topAnomaly.dropPercent >= 25
                ? 'border-l-red-600 dark:border-l-red-400'
                : 'border-l-amber-600 dark:border-l-brand-primary'
            }`}
          >
            <div className="flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-gray-400">
              <AlertTriangle
                size={16}
                className={
                  topAnomaly.dropPercent >= 25
                    ? 'text-red-700 dark:text-red-400 shrink-0'
                    : 'text-amber-700 dark:text-brand-primary shrink-0'
                }
                aria-hidden="true"
              />
              <span
                className={
                  topAnomaly.dropPercent >= 25
                    ? 'text-red-700 dark:text-red-400'
                    : 'text-amber-700 dark:text-brand-primary'
                }
              >
                {t('dashboard.insights.efficiencyDrop')}
              </span>
            </div>

            <p className="text-sm text-gray-700 dark:text-gray-400 fuel-numeral">
              {t('dashboard.insights.efficiencyDropSummary', {
                vehicle: topAnomaly.vehicleName,
                percent: Math.round(topAnomaly.dropPercent),
                recent: (recentEff ?? 0).toFixed(1),
                baseline: (baselineEff ?? 0).toFixed(1),
                unit: efficiencyLabel,
              })}
            </p>

            <div>
              <InsightLink
                to="/history"
                className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-brand-primary hover:underline"
              >
                {t('dashboard.insights.reviewHistory')}
                <ArrowRight size={14} aria-hidden="true" />
              </InsightLink>
            </div>
          </div>
        )}

        {/* 4. Best-Value Station Coach */}
        {bestStation && (
          <div className="nocturne-card p-4 sm:p-5 flex flex-col justify-between gap-3">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-gray-400">
                <Award size={16} className="text-emerald-700 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                <span>{t('dashboard.insights.bestStation')}</span>
              </div>
              <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400 fuel-numeral shrink-0">
                {t('dashboard.insights.savePerMonth', {
                  savings: `${currencySymbol}${bestStation.estimatedMonthlySavings.toFixed(2)}`,
                })}
              </span>
            </div>

            <div className="space-y-1">
              <p className="text-lg font-medium text-gray-900 dark:text-gray-100">
                {bestStation.label}
              </p>
              <p className="text-xs text-gray-700 dark:text-gray-400 fuel-numeral">
                {t('dashboard.insights.stationVsAvg', {
                  avg: `${currencySymbol}${bestStation.avgPricePerLitre.toFixed(3)}`,
                  visits: bestStation.visitCount,
                  overall: `${currencySymbol}${bestStation.overallAvgPricePerLitre.toFixed(3)}`,
                })}
              </p>
            </div>

            <div>
              <InsightLink
                to={
                  bestStation.stationId
                    ? `/history?stationId=${encodeURIComponent(bestStation.stationId)}`
                    : '/places'
                }
                className="inline-flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-brand-primary hover:underline"
              >
                {t('dashboard.insights.viewStationLogs')}
                <ArrowRight size={14} aria-hidden="true" />
              </InsightLink>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
