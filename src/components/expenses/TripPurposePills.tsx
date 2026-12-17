import { useId, type JSX } from 'react';
import { useTranslation } from 'react-i18next';
import { TRIP_PURPOSES, type TripPurpose } from '@fuelog/core';

export interface TripPurposePillsProps {
  value: TripPurpose | undefined;
  onChange: (purpose: TripPurpose | undefined) => void;
  disabled?: boolean;
  showOptionalHint?: boolean;
  showClearButton?: boolean;
}

/**
 * Accessible toggle group for tagging a fuel or maintenance log with an
 * optional trip purpose (`personal`, `business`, `commute`). Clicking an
 * already-selected pill clears the selection back to `undefined`.
 */
export default function TripPurposePills({
  value,
  onChange,
  disabled = false,
  showOptionalHint = false,
  showClearButton = true,
}: TripPurposePillsProps): JSX.Element {
  const { t } = useTranslation();
  const labelId = useId();

  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <span
          id={labelId}
          className="block text-xs font-medium text-gray-700 dark:text-gray-300"
        >
          {t('purpose.label')}
        </span>
        <div className="flex items-center gap-2">
          {showOptionalHint && (
            <span className="text-xs text-gray-700 dark:text-gray-400 font-normal">
              {t('purpose.optional')}
            </span>
          )}
          {showClearButton && value !== undefined && (
            <button
              type="button"
              onClick={() => onChange(undefined)}
              disabled={disabled}
              className="text-xs font-medium text-amber-700 dark:text-amber-300 hover:underline underline-offset-2 disabled:opacity-45 disabled:pointer-events-none"
            >
              {t('purpose.clear')}
            </button>
          )}
        </div>
      </div>

      <div
        role="group"
        aria-labelledby={labelId}
        className="flex flex-wrap gap-2"
      >
        {TRIP_PURPOSES.map((purpose) => {
          const isSelected = value === purpose;
          return (
            <button
              key={purpose}
              type="button"
              aria-pressed={isSelected}
              disabled={disabled}
              onClick={() => onChange(isSelected ? undefined : purpose)}
              className={`inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium border transition-colors disabled:opacity-45 disabled:pointer-events-none ${
                isSelected
                  ? 'bg-amber-100 border-amber-700 text-amber-900 dark:bg-amber-800 dark:border-brand-primary dark:text-amber-50'
                  : 'bg-white border-gray-300 text-gray-800 hover:bg-gray-50 dark:bg-gray-900/60 dark:border-gray-700 dark:text-gray-200 dark:hover:bg-gray-700/60'
              }`}
            >
              {t(`purpose.${purpose}`)}
            </button>
          );
        })}
      </div>
    </div>
  );
}
