// src/components/LogCard.tsx
import { JSX, useState } from 'react';
import {
  kmPerLitre,
  litresPer100km,
  mpgUK,
  mpgUS,
  type IntervalEfficiency,
} from '@fuelog/core';
import { Log } from '../utils/types';
import { sanitizeUrl } from '../utils/sanitize';
import { formatDate } from '../utils/formatDate';
import { MapPin, Edit3, Trash2, FileText } from 'lucide-react';
import { useUnits } from '../hooks/useUnits';
import { useTranslation } from 'react-i18next';
import ReceiptModal from './ReceiptModal';
import TripPurposeBadge from './expenses/TripPurposeBadge';

interface LogCardProps {
  log: Log;
  onEdit: (log: Log) => void;
  onDelete: (logId: string) => void;
  vehicleName?: string;
  stationName?: string;
  intervalEfficiency?: IntervalEfficiency | null;
}

function LogCard({
  log,
  onEdit,
  onDelete,
  vehicleName,
  stationName,
  intervalEfficiency,
}: LogCardProps): JSX.Element {
  const {
    homeCurrency,
    currencySymbol,
    efficiencyUnit,
    efficiencyLabel,
    distanceUnit,
    convertDistance,
    formatCostPerDistance,
  } = useUnits();
  const { t } = useTranslation();
  const [isReceiptOpen, setIsReceiptOpen] = useState(false);
  const hasGeo = log.latitude !== undefined && log.longitude !== undefined;

  const resolvedEff: IntervalEfficiency | null =
    intervalEfficiency !== undefined
      ? intervalEfficiency
      : log.fillType === 'partial' || log.missedPrevious
        ? null
        : {
            effectiveDistanceKm: log.distanceKm,
            effectiveLitres: log.fuelAmountLiters,
            kmPerLitre: kmPerLitre(log.distanceKm, log.fuelAmountLiters),
            litresPer100km: litresPer100km(log.distanceKm, log.fuelAmountLiters),
            mpgUK: mpgUK(log.distanceKm, log.fuelAmountLiters),
            mpgUS: mpgUS(log.distanceKm, log.fuelAmountLiters),
          };

  const isPartial = log.fillType === 'partial';
  const showMissedBadge =
    !!log.missedPrevious ||
    (resolvedEff === null && !isPartial && log.distanceKm > 0 && log.fuelAmountLiters > 0);

  const fmtEff = (n: number | null | undefined) => (n !== undefined && n !== null ? n.toFixed(2) : null);
  const mpgVal = fmtEff(resolvedEff?.mpgUK);
  const kmLVal = fmtEff(resolvedEff?.kmPerLitre);
  const l100Val = fmtEff(resolvedEff?.litresPer100km);
  const mpgUsVal = fmtEff(resolvedEff?.mpgUS);

  const distUnitSuffix = distanceUnit === 'mi' ? ' mi' : ' Km';
  const distDisplay =
    log.distanceKm !== undefined && log.distanceKm !== null
      ? convertDistance(log.distanceKm).toFixed(1)
      : undefined;
  const odoDisplay =
    log.odometerKm !== undefined && log.odometerKm !== null
      ? convertDistance(log.odometerKm).toFixed(0)
      : undefined;

  const renderMetric = (
    label: string,
    value: string | number | undefined | null,
    unit: string = '',
    highlight: boolean = false,
  ) => {
    const displayValue =
      value !== undefined && value !== null && value !== 'N/A' && value !== 'Error' ? `${value}${unit}` : '-';
    return (
      <div
        className={
          highlight
            ? 'flex flex-col rounded-lg bg-amber-50/80 dark:bg-amber-950/40 px-2 py-1 border border-amber-200/80 dark:border-amber-800/50'
            : 'flex flex-col'
        }
      >
        <span
          className={`text-[10px] uppercase font-bold tracking-tight ${
            highlight ? 'text-amber-700 dark:text-amber-300' : 'text-gray-700 dark:text-gray-400'
          }`}
        >
          {label}
        </span>
        <span
          className={`text-sm font-semibold font-mono tracking-tighter ${
            highlight ? 'text-amber-700 dark:text-brand-primary' : 'text-gray-800 dark:text-gray-200'
          }`}
        >
          {displayValue}
        </span>
      </div>
    );
  };

  const costValue = log.cost?.toFixed(2);
  const originalCostInfo =
    log.currency && log.currency !== homeCurrency && log.originalCost != null
      ? `${log.originalCost.toFixed(2)} ${log.currency}`
      : null;

  return (
    <>
      <div className="w-full group">
        <div
          data-testid="log-card-body"
          className="nocturne-card rounded-2xl p-4 sm:p-5 flex flex-col overflow-y-auto"
        >
          {/* Header */}
          <div className="flex justify-between items-start mb-3">
            <div className="space-y-0.5 min-w-0 flex-grow">
              <div className="flex items-center space-x-1.5">
                <p className="text-[10px] font-bold text-amber-700 dark:text-amber-300 uppercase tracking-widest truncate">
                  {log.timestamp?.toDate() ? formatDate(log.timestamp.toDate()) : 'N/A'}
                </p>
                {hasGeo && <MapPin size={10} className="text-amber-700 dark:text-brand-primary shrink-0" />}
              </div>
              <h4 className="text-lg font-semibold tracking-tight text-gray-900 dark:text-gray-100 leading-tight truncate">
                {stationName || log.brand || t('logCard.unknownStation')}
              </h4>
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                {vehicleName && <span className="nocturne-tag-neutral">{vehicleName}</span>}
                {log.purpose && <TripPurposeBadge purpose={log.purpose} />}
                {isPartial && <span className="nocturne-tag">{t('quickLog.fields.fillType_partial')}</span>}
                {showMissedBadge && <span className="nocturne-tag">{t('logCard.missedBadge')}</span>}
              </div>
            </div>

            <div className="text-right shrink-0 ml-2">
              <p className="text-xl font-bold text-gray-900 dark:text-gray-100 font-mono leading-none">
                {currencySymbol}
                {costValue}
              </p>
              {originalCostInfo && (
                <p className="text-[10px] text-gray-700 dark:text-gray-400 font-bold italic font-mono mt-1 uppercase">
                  {originalCostInfo}
                </p>
              )}
            </div>
          </div>

          {/* Metrics Grid */}
          <div className="grid grid-cols-2 gap-3 py-3 border-y border-gray-200 dark:border-gray-700/60 mb-3">
            {odoDisplay !== undefined ? (
              <>
                {renderMetric(t('logCard.odometer'), odoDisplay, distUnitSuffix)}
                {renderMetric(t('logCard.distance'), distDisplay, distUnitSuffix)}
              </>
            ) : (
              <>
                {renderMetric(t('logCard.distance'), distDisplay, distUnitSuffix)}
                {renderMetric(t('logCard.fuelAdded'), log.fuelAmountLiters?.toFixed(2), ' L')}
              </>
            )}
          </div>

          {/* Efficiency Grid */}
          <div className="grid grid-cols-2 gap-y-3 gap-x-4 mb-4 items-center">
            {odoDisplay !== undefined &&
              renderMetric(t('logCard.fuelAdded'), log.fuelAmountLiters?.toFixed(2), ' L')}
            {efficiencyUnit === 'mpg_us' && renderMetric(efficiencyLabel, mpgUsVal, '', true)}
            {renderMetric(t('logCard.mpg'), mpgVal, '', efficiencyUnit === 'mpg_uk')}
            {renderMetric(t('logCard.kmL'), kmLVal, '', efficiencyUnit === 'km/L')}
            {renderMetric(t('logCard.l100km'), l100Val, '', efficiencyUnit === 'L/100km')}
            {renderMetric(
              t('logCard.costPerDistance', { unit: distanceUnit }),
              formatCostPerDistance(log.cost, log.distanceKm),
            )}
          </div>

          {/* Receipt Section */}
          {log.receiptUrl && (
            <div className="mb-3">
              <span className="text-[10px] text-gray-700 dark:text-gray-400 uppercase font-bold tracking-tight block mb-1">
                {t('logCard.receipt')}
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setIsReceiptOpen(true);
                }}
                className="inline-block relative rounded-lg overflow-hidden border border-gray-200 dark:border-gray-700 hover:opacity-80 transition-opacity"
              >
                <img
                  src={sanitizeUrl(log.receiptThumbUrl || log.receiptUrl)}
                  alt={t('logCard.receipt')}
                  className="h-10 w-16 object-cover"
                />
                <div className="absolute inset-0 flex items-center justify-center bg-black/20">
                  <FileText size={12} className="text-white" />
                </div>
              </button>
            </div>
          )}

          {/* Footer Actions */}
          <div className="flex justify-end items-center pt-3 border-t border-gray-200 dark:border-gray-700/60 mt-auto">
            <div className="flex space-x-2">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onEdit(log);
                }}
                className="flex items-center justify-center p-2 bg-gray-50 dark:bg-gray-700 hover:bg-indigo-50 dark:hover:bg-indigo-900/30 text-gray-700 hover:text-amber-700 dark:text-gray-300 dark:hover:text-brand-primary rounded-xl transition-colors border border-transparent hover:border-indigo-100 dark:hover:border-indigo-900/50"
                title={t('logCard.editEntry')}
              >
                <Edit3 size={16} />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDelete(log.id);
                }}
                className="flex items-center justify-center p-2 bg-gray-50 dark:bg-gray-700 hover:bg-red-50 dark:hover:bg-red-900/30 text-gray-700 hover:text-red-600 dark:text-gray-300 dark:hover:text-red-400 rounded-xl transition-colors border border-transparent hover:border-red-100 dark:hover:border-red-900/50"
                title={t('logCard.deleteEntry')}
              >
                <Trash2 size={16} />
              </button>
            </div>
          </div>
        </div>
      </div>
      {isReceiptOpen && log.receiptUrl && (
        <ReceiptModal url={log.receiptUrl} onClose={() => setIsReceiptOpen(false)} />
      )}
    </>
  );
}

export default LogCard;
