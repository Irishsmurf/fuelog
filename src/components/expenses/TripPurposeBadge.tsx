import type { JSX } from 'react';
import { useTranslation } from 'react-i18next';
import { TRIP_PURPOSES, type TripPurpose } from '@fuelog/core';

const PURPOSE_BADGE_CLASSES: Record<TripPurpose, string> = {
  business:
    'bg-amber-100 text-amber-800 border border-amber-200 dark:bg-amber-800 dark:text-amber-100 dark:border-amber-700',
  commute:
    'bg-emerald-100 text-emerald-800 border border-emerald-200 dark:bg-emerald-950/80 dark:text-emerald-200 dark:border-emerald-800',
  personal:
    'bg-gray-200 text-gray-800 border border-gray-300 dark:bg-gray-700 dark:text-gray-100 dark:border-gray-600',
};

export interface TripPurposeBadgeProps {
  purpose?: string | null;
  className?: string;
}

/**
 * Compact Nocturne WCAG AA badge displaying a log's trip purpose (`business`,
 * `commute`, `personal`), or `null` when untagged/invalid.
 */
export default function TripPurposeBadge({
  purpose,
  className = '',
}: TripPurposeBadgeProps): JSX.Element | null {
  const { t } = useTranslation();
  if (
    typeof purpose !== 'string' ||
    !(TRIP_PURPOSES as readonly string[]).includes(purpose)
  ) {
    return null;
  }
  const validPurpose = purpose as TripPurpose;

  return (
    <span
      data-testid={`purpose-badge-${validPurpose}`}
      className={`inline-flex items-center text-[11px] font-medium tracking-wide px-2.5 py-0.5 rounded-md ${PURPOSE_BADGE_CLASSES[validPurpose]} ${className}`.trim()}
    >
      {t(`purpose.${validPurpose}`)}
    </span>
  );
}
