import type { TFunction } from 'i18next';

/** Formats the tracked ownership span caption consistently across Dashboard and Service views. */
export function formatTrackingSpan(
  t: TFunction,
  trackingSpanDays: number | null,
  trackingSpanMonths: number | null,
): string | null {
  if (trackingSpanDays === null || trackingSpanMonths === null) return null;
  if (trackingSpanDays < 30) {
    return t('dashboard.tco.avgSpanUnderMonth');
  }
  if (trackingSpanMonths < 12) {
    return t('dashboard.tco.avgSpanMonths', {
      count: Math.max(1, Math.round(trackingSpanMonths)),
    });
  }
  return t('dashboard.tco.avgSpanYears', {
    years: (trackingSpanMonths / 12).toFixed(1),
  });
}
