import type { JSX } from 'react';
import { useTranslation } from 'react-i18next';

const ErrorIcon = () => (
  <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5 shrink-0" viewBox="0 0 20 20" fill="currentColor">
    <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7 4a1 1 0 11-2 0 1 1 0 012 0zm-1-9a1 1 0 00-1 1v4a1 1 0 102 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
  </svg>
);

const InfoIcon = () => (
  <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5 shrink-0" viewBox="0 0 20 20" fill="currentColor">
    <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
  </svg>
);

const CheckIcon = () => (
  <svg xmlns="http://www.w3.org/2000/svg" className="h-3.5 w-3.5 shrink-0" viewBox="0 0 20 20" fill="currentColor">
    <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
  </svg>
);

/** Explains how distance is derived from the odometer, or flags an out-of-range reading. */
export default function OdometerHint({
  odometerKm,
  lastReading,
  nextReading = null,
}: {
  odometerKm: string;
  lastReading: number | null;
  nextReading?: number | null;
}): JSX.Element {
  const { t } = useTranslation();
  const parsed = odometerKm.trim() ? Number(odometerKm.trim()) : NaN;
  const invalid = !Number.isFinite(parsed) || parsed < 0;
  const tooLow = !invalid && lastReading !== null && parsed <= lastReading;
  const tooHigh = !invalid && nextReading != null && parsed >= nextReading;

  if (invalid) {
    return (
      <p className="text-[11px] font-medium flex items-center gap-1.5 text-red-600 dark:text-red-400">
        <ErrorIcon />
        {t('quickLog.messages.validNumbers')}
      </p>
    );
  }

  if (tooLow) {
    return (
      <p className="text-[11px] font-medium flex items-center gap-1.5 text-red-600 dark:text-red-400">
        <ErrorIcon />
        {t('quickLog.fields.odometerErrorLower', { last: lastReading })}
      </p>
    );
  }

  if (tooHigh) {
    return (
      <p className="text-[11px] font-medium flex items-center gap-1.5 text-red-600 dark:text-red-400">
        <ErrorIcon />
        {t('quickLog.fields.odometerErrorHigher', { next: nextReading })}
      </p>
    );
  }

  if (lastReading === null) {
    return (
      <p className="text-[11px] text-amber-700 dark:text-amber-300 font-medium flex items-center gap-1.5">
        <InfoIcon />
        {t('quickLog.fields.odometerHintBaseline')}
      </p>
    );
  }

  return (
    <p className="text-[11px] font-medium flex items-center gap-1.5 text-amber-700 dark:text-brand-primary-glow">
      <CheckIcon />
      {t('quickLog.fields.odometerHintCalculating', { last: lastReading })}
    </p>
  );
}
