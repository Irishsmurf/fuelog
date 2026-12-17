import type { JSX, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useInRouterContext } from 'react-router-dom';
import { Archive, Car, CheckCircle2, Trash2, Wrench } from 'lucide-react';
import type { Vehicle } from '../../utils/types';

function ServiceLink({
  to,
  className,
  ariaLabel,
  children,
}: {
  to: string;
  className: string;
  ariaLabel?: string;
  children: ReactNode;
}): JSX.Element {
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

interface Props {
  vehicle: Vehicle;
  onSetDefault: (v: Vehicle) => void;
  onToggleArchive: (v: Vehicle) => void;
  onDelete: (id: string) => void;
}

export default function VehicleCard({ vehicle: v, onSetDefault, onToggleArchive, onDelete }: Props): JSX.Element {
  const { t } = useTranslation();
  return (
    <div className={`group relative bg-white dark:bg-gray-800 rounded-xl border transition-all duration-300 overflow-hidden ${v.isDefault ? 'border-brand-primary' : 'border-gray-200 dark:border-gray-700/60'}`}>
      <div className="p-5 flex items-start space-x-4">
        {/* Car Icon Accent */}
        <div className={`p-3 rounded-xl transition-colors ${v.isDefault ? 'bg-brand-primary/10 text-brand-primary' : 'bg-gray-50 dark:bg-gray-900 text-gray-400'}`}>
          <Car size={24} />
        </div>

        <div className="flex-grow min-w-0">
          <div className="flex justify-between items-start">
            <h4 className="text-lg font-semibold tracking-tight truncate text-gray-900 dark:text-white">{v.name}</h4>
            {v.isDefault && (
              <span className="nocturne-tag shrink-0">
                {t('profile.vehicleCard.primary')}
              </span>
            )}
          </div>
          <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mt-0.5">{v.make} • {v.model}</p>

          <div className="flex items-center space-x-3 mt-3">
            <div className="flex items-center text-[10px] font-bold text-gray-500 dark:text-gray-400">
              <span className="w-2 h-2 rounded-full bg-indigo-400 mr-1.5"></span>
              {v.year}
            </div>
            <div className="flex items-center text-[10px] font-bold text-gray-500 dark:text-gray-400">
              <span className={`w-2 h-2 rounded-full mr-1.5 ${v.fuelType === 'Electric' ? 'bg-green-400' : 'bg-amber-400'}`}></span>
              {v.fuelType}
            </div>
          </div>
        </div>
      </div>

      {/* Action Overlay/Bar */}
      {(() => {
        const showMakeDefault = !v.isArchived && !v.isDefault;
        return (
          <div className="grid grid-cols-2 sm:flex border-t border-gray-100 dark:border-gray-700 divide-x divide-y sm:divide-y-0 divide-gray-100 dark:divide-gray-700">
            {showMakeDefault && (
              <button
                onClick={() => onSetDefault(v)}
                className="sm:flex-1 py-3 px-2 text-[10px] font-bold uppercase tracking-wider text-gray-500 hover:text-brand-primary hover:bg-brand-primary/5 transition-all flex items-center justify-center space-x-1.5"
              >
                <CheckCircle2 size={12} />
                <span>{t('profile.vehicleCard.makeDefault')}</span>
              </button>
            )}
            <ServiceLink
              to={`/maintenance?vehicleId=${encodeURIComponent(v.id)}`}
              ariaLabel={
                typeof v.name === 'string' && v.name
                  ? `${t('profile.vehicleCard.service')} — ${v.name}`
                  : t('profile.vehicleCard.service')
              }
              className="sm:flex-1 py-3 px-2 text-[10px] font-bold uppercase tracking-wider text-amber-700 dark:text-brand-primary hover:bg-brand-primary/10 transition-all flex items-center justify-center space-x-1.5"
            >
              <Wrench size={12} aria-hidden="true" />
              <span>{t('profile.vehicleCard.service')}</span>
            </ServiceLink>
            <button
              onClick={() => onToggleArchive(v)}
              className="sm:flex-1 py-3 px-2 text-[10px] font-bold uppercase tracking-wider text-gray-500 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-900/10 transition-all flex items-center justify-center space-x-1.5"
              title={v.isArchived ? t('profile.vehicleCard.restore') : t('profile.vehicleCard.archive')}
            >
              <Archive size={12} />
              <span>{v.isArchived ? t('profile.vehicleCard.restore') : t('profile.vehicleCard.archive')}</span>
            </button>
            <button
              onClick={() => onDelete(v.id)}
              className={`sm:flex-1 py-3 px-2 text-[10px] font-bold uppercase tracking-wider text-gray-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/10 transition-all flex items-center justify-center space-x-1.5 ${
                showMakeDefault ? '' : 'col-span-2 sm:col-span-1 !border-l-0 sm:!border-l'
              }`}
            >
              <Trash2 size={12} />
              <span>{t('profile.vehicleCard.delete')}</span>
            </button>
          </div>
        );
      })()}
    </div>
  );
}
