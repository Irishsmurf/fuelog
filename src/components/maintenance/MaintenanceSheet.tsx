import { JSX, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import type { MaintenanceLogUpdate, NewMaintenanceLog } from '../../data/maintenance';
import type { MaintenanceLog, Vehicle } from '../../utils/types';
import ServiceLogForm, { type ServiceLogPrefill } from './ServiceLogForm';

export interface MaintenanceSheetProps {
  editingLog?: MaintenanceLog | null;
  prefill?: ServiceLogPrefill;
  vehicles: Vehicle[];
  initialVehicleId?: string;
  latestOdometerByVehicle: Readonly<Record<string, number | undefined>>;
  userId: string | undefined;
  onClose: () => void;
  onAdd: (record: NewMaintenanceLog) => Promise<{ id: string; savedOffline: boolean }>;
  onUpdate: (id: string, updates: MaintenanceLogUpdate) => Promise<{ savedOffline: boolean }>;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export default function MaintenanceSheet({
  editingLog = null,
  prefill,
  vehicles,
  initialVehicleId = '',
  latestOdometerByVehicle,
  userId,
  onClose,
  onAdd,
  onUpdate,
}: MaintenanceSheetProps): JSX.Element {
  const { t } = useTranslation();
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panelRef.current?.focus();

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
      const previous = previousFocusRef.current;
      if (previous && document.contains(previous)) {
        previous.focus();
      }
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSaving) {
        onClose();
        return;
      }
      if (e.key !== 'Tab' || !panelRef.current) return;
      const focusables = Array.from(
        panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((el) => {
        const style = window.getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden';
      });
      if (focusables.length === 0) {
        e.preventDefault();
        panelRef.current.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === first || active === panelRef.current || !panelRef.current.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last || !panelRef.current.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isSaving, onClose]);

  return (
    <div
      className="fixed inset-0 z-[1200] flex justify-end bg-black/50 backdrop-blur-xs transition-opacity"
      aria-labelledby="maintenance-sheet-title"
      role="dialog"
      aria-modal="true"
      onClick={() => {
        if (!isSaving) onClose();
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="relative w-full max-w-md h-full bg-white dark:bg-gray-800 border-l border-gray-200 dark:border-gray-700/60 shadow-2xl flex flex-col focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-gray-200 dark:border-gray-700/60 shrink-0">
          <h3
            id="maintenance-sheet-title"
            className="text-lg font-medium text-gray-900 dark:text-gray-100 truncate"
          >
            {editingLog ? t('maintenance.editService') : t('maintenance.logService')}
          </h3>
          <button
            type="button"
            onClick={onClose}
            disabled={isSaving}
            aria-label={t('maintenance.form.close')}
            title={t('maintenance.form.close')}
            className="p-1.5 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors disabled:opacity-45"
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        <ServiceLogForm
          mode="sheet"
          editingLog={editingLog}
          prefill={prefill}
          vehicles={vehicles}
          initialVehicleId={initialVehicleId}
          latestOdometerByVehicle={latestOdometerByVehicle}
          userId={userId}
          onAdd={onAdd}
          onUpdate={onUpdate}
          onSaved={() => onClose()}
          onCancel={onClose}
          onSavingChange={setIsSaving}
        />
      </div>
    </div>
  );
}
