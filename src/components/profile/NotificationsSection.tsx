// Push-notification toggles for the weekly fuel digest and station price-drop alerts.
import { useId, useState, type JSX } from 'react';
import { useTranslation } from 'react-i18next';
import { Bell, BellOff, TrendingDown } from 'lucide-react';
import { PRICE_DROP_THRESHOLDS, type PriceDropThreshold } from '@fuelog/core';
import { useAuth } from '../../context/AuthContext';
import { useFCMToken } from '../../hooks/useFCMToken';

export default function NotificationsSection(): JSX.Element {
  const { t } = useTranslation();
  const { profile, updateProfile } = useAuth();
  const {
    isEnabled,
    isLoading,
    permissionDenied,
    tokenError,
    enable,
    disable,
    ensurePushToken,
    cleanupUnusedToken,
  } = useFCMToken();

  const [isSavingPriceDrop, setIsSavingPriceDrop] = useState(false);
  const [priceDropSaveError, setPriceDropSaveError] = useState(false);

  const weeklyTitleId = useId();
  const weeklyDescId = useId();
  const priceDropTitleId = useId();
  const priceDropDescId = useId();
  const priceDropStatusId = useId();
  const thresholdLabelId = useId();

  const priceDropEnabled = Boolean(profile?.priceDropAlertsEnabled);
  const rawThreshold = profile?.priceDropThresholdPct;
  const activeThreshold: PriceDropThreshold =
    typeof rawThreshold === 'number' &&
    (PRICE_DROP_THRESHOLDS as readonly number[]).includes(rawThreshold)
      ? (rawThreshold as PriceDropThreshold)
      : 5;

  const isBusy = isLoading || isSavingPriceDrop;

  const handleTogglePriceDrop = async () => {
    setPriceDropSaveError(false);
    setIsSavingPriceDrop(true);
    let acquiredTokenForPriceDrop = false;
    try {
      if (priceDropEnabled) {
        await updateProfile({ priceDropAlertsEnabled: false });
        await cleanupUnusedToken(isEnabled);
      } else {
        const ok = await ensurePushToken();
        if (!ok) {
          const browserDenied =
            typeof Notification !== 'undefined' && Notification.permission === 'denied';
          if (!permissionDenied && !browserDenied) {
            setPriceDropSaveError(true);
          }
          return;
        }
        acquiredTokenForPriceDrop = true;
        await updateProfile({
          priceDropAlertsEnabled: true,
          priceDropThresholdPct: activeThreshold,
        });
      }
    } catch (err) {
      console.error('Failed to update price-drop alert settings:', err);
      setPriceDropSaveError(true);
      if (acquiredTokenForPriceDrop) {
        try {
          await cleanupUnusedToken(isEnabled);
        } catch (cleanupErr) {
          console.error('Failed to clean up push token after save error:', cleanupErr);
        }
      }
    } finally {
      setIsSavingPriceDrop(false);
    }
  };

  const handleThresholdChange = async (pct: PriceDropThreshold) => {
    setPriceDropSaveError(false);
    setIsSavingPriceDrop(true);
    try {
      await updateProfile({ priceDropThresholdPct: pct });
    } catch (err) {
      console.error('Failed to update price-drop threshold:', err);
      setPriceDropSaveError(true);
    } finally {
      setIsSavingPriceDrop(false);
    }
  };

  return (
    <div className="nocturne-card rounded-2xl p-6 sm:p-8">
      <div className="flex items-center gap-3 mb-6">
        <div className="w-10 h-10 rounded-2xl bg-amber-100 dark:bg-brand-primary/15 flex items-center justify-center">
          <Bell className="w-5 h-5 text-amber-700 dark:text-brand-primary-glow" aria-hidden="true" />
        </div>
        <h3 className="text-xl font-medium tracking-tight">{t('profile.notifications.heading', { defaultValue: 'Notifications' })}</h3>
      </div>

      <section aria-labelledby={weeklyTitleId} className="flex items-center justify-between gap-4">
        <div>
          <p id={weeklyTitleId} className="font-semibold text-gray-900 dark:text-white">{t('profile.notifications.weeklyDigest', { defaultValue: 'Weekly fuel digest' })}</p>
          <p id={weeklyDescId} className="text-sm text-gray-700 dark:text-gray-400 mt-0.5">{t('profile.notifications.weeklyDigestDesc', { defaultValue: 'Push notification every Monday with your weekly fuel summary.' })}</p>
        </div>
        <button
          type="button"
          aria-pressed={isEnabled}
          aria-describedby={`${weeklyTitleId} ${weeklyDescId}`}
          onClick={isEnabled ? disable : enable}
          disabled={isBusy}
          className={`shrink-0 flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
            isEnabled
              ? 'bg-amber-100 dark:bg-brand-primary/20 text-amber-700 dark:text-amber-200 hover:bg-amber-200 dark:hover:bg-brand-primary/30'
              : 'bg-gray-100 dark:bg-gray-700/60 text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-700'
          }`}
        >
          {isEnabled ? <BellOff className="w-4 h-4" aria-hidden="true" /> : <Bell className="w-4 h-4" aria-hidden="true" />}
          {isEnabled
            ? t('profile.notifications.disable', { defaultValue: 'Disable' })
            : t('profile.notifications.enable', { defaultValue: 'Enable' })}
        </button>
      </section>

      <section aria-labelledby={priceDropTitleId} className="mt-6 pt-6 border-t border-gray-200 dark:border-gray-700/60">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <TrendingDown className="w-4 h-4 text-amber-700 dark:text-brand-primary-glow shrink-0" aria-hidden="true" />
              <p id={priceDropTitleId} className="font-semibold text-gray-900 dark:text-white">
                {t('profile.notifications.priceDropTitle', { defaultValue: 'Station price-drop alerts' })}
              </p>
            </div>
            <p id={priceDropDescId} className="text-sm text-gray-700 dark:text-gray-400 mt-0.5">
              {t('profile.notifications.priceDropDescription', { defaultValue: 'Get a push alert when a station you use drops below its 90-day median price.' })}
            </p>
            <span
              id={priceDropStatusId}
              className={`inline-flex items-center mt-2 px-2.5 py-0.5 rounded-md text-xs font-medium ${
                priceDropEnabled
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                  : 'bg-gray-100 text-gray-700 dark:bg-gray-700/60 dark:text-gray-300'
              }`}
            >
              {priceDropEnabled
                ? t('profile.notifications.priceDropEnabled', { defaultValue: 'Price-drop alerts enabled' })
                : t('profile.notifications.priceDropDisabled', { defaultValue: 'Price-drop alerts disabled' })}
            </span>
          </div>
          <button
            type="button"
            aria-pressed={priceDropEnabled}
            aria-describedby={`${priceDropTitleId} ${priceDropDescId} ${priceDropStatusId}`}
            onClick={handleTogglePriceDrop}
            disabled={isBusy}
            className={`shrink-0 flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
              priceDropEnabled
                ? 'bg-amber-100 dark:bg-brand-primary/20 text-amber-700 dark:text-amber-200 hover:bg-amber-200 dark:hover:bg-brand-primary/30'
                : 'bg-gray-100 dark:bg-gray-700/60 text-gray-700 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-700'
            }`}
          >
            {priceDropEnabled ? <BellOff className="w-4 h-4" aria-hidden="true" /> : <Bell className="w-4 h-4" aria-hidden="true" />}
            {priceDropEnabled
              ? t('profile.notifications.disable', { defaultValue: 'Disable' })
              : t('profile.notifications.enable', { defaultValue: 'Enable' })}
          </button>
        </div>

        <div className="mt-4">
          <p
            id={thresholdLabelId}
            className="text-xs font-medium uppercase tracking-wider text-gray-700 dark:text-gray-300 mb-2"
          >
            {t('profile.notifications.priceDropThresholdLabel', { defaultValue: 'Alert threshold' })}
          </p>
          <div
            className="inline-flex border border-gray-300 dark:border-gray-700 rounded-lg bg-gray-50/70 dark:bg-gray-900/60"
            role="group"
            aria-labelledby={thresholdLabelId}
          >
            {PRICE_DROP_THRESHOLDS.map((pct) => {
              const isActive = activeThreshold === pct;
              return (
                <button
                  key={pct}
                  type="button"
                  aria-pressed={isActive}
                  disabled={isBusy}
                  onClick={() => handleThresholdChange(pct)}
                  className={`inline-flex items-center px-3.5 py-2 text-xs font-medium transition-colors border-r last:border-r-0 border-gray-300 dark:border-gray-700 first:rounded-l-[7px] last:rounded-r-[7px] focus-visible:relative focus-visible:z-10 disabled:opacity-50 disabled:cursor-not-allowed ${
                    isActive
                      ? 'bg-amber-100 text-amber-700 dark:bg-brand-primary/20 dark:text-amber-200'
                      : 'text-gray-700 dark:text-gray-300 hover:bg-gray-900/5 dark:hover:bg-gray-100/5'
                  }`}
                >
                  {t('profile.notifications.priceDropThresholdOption', { pct, defaultValue: '{{pct}}% drop' })}
                </button>
              );
            })}
          </div>
        </div>

        {(priceDropSaveError || Boolean(tokenError)) && !permissionDenied && (
          <p role="alert" className="mt-3 text-sm font-medium text-red-700 dark:text-red-300">
            {t('profile.notifications.priceDropSaveError', { defaultValue: 'Could not save price-drop alert settings. Please try again.' })}
          </p>
        )}
      </section>

      {permissionDenied && (
        <p role="alert" className="mt-4 text-sm font-medium text-red-700 dark:text-red-300">
          {t('profile.notifications.permissionDenied', { defaultValue: 'Notifications are blocked for this site in your browser settings. Enable them in your browser\'s site permissions, then try again.' })}
        </p>
      )}
    </div>
  );
}
