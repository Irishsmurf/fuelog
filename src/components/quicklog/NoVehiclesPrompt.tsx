import { useState, type JSX } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useInRouterContext } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useAddVehicle } from '../../data/vehicleHooks';
import type { NewVehicleInput } from '../../data/vehicles';
import AddVehicleForm from '../profile/AddVehicleForm';
import type { StatusMessage } from '../profile/StatusBanner';

export function LoadingVehicles(): JSX.Element {
  const { t } = useTranslation();
  return (
    <div className="text-center py-12 flex flex-col items-center">
      <div className="w-12 h-12 rounded-full border-2 border-gray-200 dark:border-gray-700 border-t-brand-primary animate-spin"></div>
      <p className="mt-4 text-sm font-medium text-gray-700 dark:text-gray-400 animate-pulse">{t('quickLog.loadingVehicles')}</p>
    </div>
  );
}

/** Shown instead of the Quick Log form until the user registers an active vehicle. */
export default function NoVehiclesPrompt(): JSX.Element {
  const { user } = useAuth();
  const { t } = useTranslation();
  const inRouter = useInRouterContext();
  const addVehicle = useAddVehicle(user?.uid);
  const [message, setMessage] = useState<StatusMessage | null>(null);

  const handleAdd = async (input: NewVehicleInput): Promise<boolean> => {
    if (!user) return false;
    setMessage(null);
    try {
      await addVehicle.mutateAsync({ input, existing: [] });
      setMessage({ type: 'success', text: t('profile.messages.vehicleAdded') });
      return true;
    } catch (err) {
      console.error('Error adding vehicle:', err);
      const isPermissionDenied = (err as { code?: string })?.code === 'permission-denied';
      setMessage({
        type: 'error',
        text: isPermissionDenied ? t('profile.messages.permissionDenied') : t('profile.messages.failedToAdd'),
      });
      return false;
    }
  };

  return (
    <div className="space-y-4 mb-6">
      <p className="text-sm text-gray-700 dark:text-gray-400">{t('quickLog.noVehicles.subtext')}</p>

      <AddVehicleForm
        onAdd={handleAdd}
        isSaving={addVehicle.isPending}
        message={message}
        title={t('quickLog.noVehicles.title')}
        defaultIsDefault={true}
        hideDefaultToggle={true}
      />

      <div className="flex flex-wrap items-center justify-center gap-x-6 gap-y-2 pt-1 text-sm text-gray-700 dark:text-gray-400">
        {inRouter ? (
          <>
            <Link to="/import" className="text-amber-700 dark:text-brand-primary font-medium hover:underline">
              {t('quickLog.noVehicles.importLink')}
            </Link>
            <Link to="/profile" className="text-amber-700 dark:text-brand-primary font-medium hover:underline">
              {t('quickLog.noVehicles.profileLink')}
            </Link>
          </>
        ) : (
          <>
            <a href="/import" className="text-amber-700 dark:text-brand-primary font-medium hover:underline">
              {t('quickLog.noVehicles.importLink')}
            </a>
            <a href="/profile" className="text-amber-700 dark:text-brand-primary font-medium hover:underline">
              {t('quickLog.noVehicles.profileLink')}
            </a>
          </>
        )}
      </div>
    </div>
  );
}
