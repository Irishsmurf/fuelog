import { JSX, FormEvent, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Timestamp } from 'firebase/firestore';
import { X } from 'lucide-react';
import { KM_PER_MILE, MAINTENANCE_CATEGORIES, TRIP_PURPOSES, type DistanceUnit, type TripPurpose } from '@fuelog/core';
import { pickDefaultVehicle } from '../../data/vehicles';
import type { MaintenanceLogUpdate, NewMaintenanceLog } from '../../data/maintenance';
import { deleteReceipt, uploadReceipt } from '../../firebase/storageService';
import { useUnits } from '../../hooks/useUnits';
import { toDatetimeLocal } from '../../utils/formatDate';
import type { MaintenanceCategory, MaintenanceLog, Vehicle } from '../../utils/types';
import ImageUpload from '../ImageUpload';
import TripPurposePills from '../expenses/TripPurposePills';

const FIRESTORE_MIN_MS = -62135596800000;
const FIRESTORE_MAX_MS = 253402300799999;

export interface MaintenanceSheetProps {
  editingLog?: MaintenanceLog | null;
  vehicles: Vehicle[];
  initialVehicleId?: string;
  latestOdometerByVehicle: Readonly<Record<string, number | undefined>>;
  userId: string | undefined;
  onClose: () => void;
  onAdd: (record: NewMaintenanceLog) => Promise<{ id: string; savedOffline: boolean }>;
  onUpdate: (id: string, updates: MaintenanceLogUpdate) => Promise<{ savedOffline: boolean }>;
}

function toYmdLocal(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function addMonthsYmd(baseDate: Date, months: number): string {
  const d = new Date(baseDate.getFullYear(), baseDate.getMonth() + months, baseDate.getDate());
  const rawTarget = (baseDate.getMonth() + months) % 12;
  const expectedMonth = rawTarget < 0 ? rawTarget + 12 : rawTarget;
  if (d.getMonth() !== expectedMonth) {
    d.setDate(0);
  }
  return toYmdLocal(d);
}

function parseDatetimeLocal(value: string): Date | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const d = new Date(trimmed);
  const ms = d.getTime();
  if (Number.isNaN(ms) || ms < FIRESTORE_MIN_MS || ms > FIRESTORE_MAX_MS) {
    return null;
  }
  const year = d.getFullYear();
  if (year < 1 || year > 9999) return null;
  return d;
}

function parseYmdLocal(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const d = new Date(year, month - 1, day, 0, 0, 0, 0);
  if (
    d.getFullYear() !== year ||
    d.getMonth() !== month - 1 ||
    d.getDate() !== day
  ) {
    return null;
  }
  const ms = d.getTime();
  if (Number.isNaN(ms) || ms < FIRESTORE_MIN_MS || ms > FIRESTORE_MAX_MS) {
    return null;
  }
  return d;
}

function isFiniteNonNegative(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0;
}

function toValidDate(ts: unknown): Date | null {
  if (!ts || typeof ts !== 'object') return null;
  const candidate = ts as { toDate?: () => unknown; toMillis?: () => unknown };
  if (typeof candidate.toDate === 'function') {
    try {
      const d = candidate.toDate();
      if (d instanceof Date && Number.isFinite(d.getTime())) return d;
    } catch {
      return null;
    }
  }
  if (typeof candidate.toMillis === 'function') {
    try {
      const ms = candidate.toMillis();
      if (typeof ms === 'number' && Number.isFinite(ms)) {
        const d = new Date(ms);
        return Number.isFinite(d.getTime()) ? d : null;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function normalizeMaintenanceCategory(raw: unknown): MaintenanceCategory {
  return typeof raw === 'string' &&
    (MAINTENANCE_CATEGORIES as readonly string[]).includes(raw)
    ? (raw as MaintenanceCategory)
    : 'other';
}

function formatOdometerInput(
  km: number | undefined,
  distanceUnit: DistanceUnit,
  convertDistance: (km: number) => number,
): string {
  if (!isFiniteNonNegative(km)) return '';
  if (distanceUnit === 'mi') {
    return String(Math.round(convertDistance(km)));
  }
  return String(Number(km.toFixed(2)));
}

export default function MaintenanceSheet({
  editingLog = null,
  vehicles,
  initialVehicleId = '',
  latestOdometerByVehicle,
  userId,
  onClose,
  onAdd,
  onUpdate,
}: MaintenanceSheetProps): JSX.Element {
  const { t } = useTranslation();
  const { homeCurrency, currencySymbol, distanceUnit, convertDistance } = useUnits();

  const activeVehicles = useMemo(
    () => vehicles.filter((v) => !v.isArchived),
    [vehicles],
  );

  const fallbackVehicleOption = useMemo(() => {
    if (!editingLog) return null;
    const editVehicleId =
      typeof editingLog.vehicleId === 'string' ? editingLog.vehicleId.trim() : '';
    if (!editVehicleId || activeVehicles.some((v) => v.id === editVehicleId)) return null;
    const matched = vehicles.find((v) => v.id === editVehicleId);
    const label =
      matched && typeof matched.name === 'string' && matched.name.trim()
        ? `${matched.name.trim()} (${t('history.filters.archived')})`
        : t('history.edit.unassignedVehicle');
    return { id: editVehicleId, label };
  }, [editingLog, activeVehicles, vehicles, t]);

  const [vehicleId, setVehicleId] = useState<string>(() => {
    const editVehicleId =
      typeof editingLog?.vehicleId === 'string' ? editingLog.vehicleId.trim() : '';
    if (editingLog && editVehicleId) return editVehicleId;
    if (initialVehicleId && activeVehicles.some((v) => v.id === initialVehicleId)) {
      return initialVehicleId;
    }
    return pickDefaultVehicle(activeVehicles)?.id ?? '';
  });
  const [category, setCategory] = useState<MaintenanceCategory>(() =>
    editingLog ? normalizeMaintenanceCategory(editingLog.category) : 'service',
  );
  const [title, setTitle] = useState<string>(() =>
    typeof editingLog?.title === 'string' ? editingLog.title : '',
  );
  const [cost, setCost] = useState<string>(() =>
    typeof editingLog?.cost === 'number' && Number.isFinite(editingLog.cost)
      ? String(editingLog.cost)
      : '',
  );
  const [date, setDate] = useState<string>(() =>
    toDatetimeLocal(toValidDate(editingLog?.timestamp) ?? new Date()),
  );
  const [initialOdoText] = useState<string>(() =>
    formatOdometerInput(editingLog?.odometerKm, distanceUnit, convertDistance),
  );
  const [initialNextOdoText] = useState<string>(() =>
    formatOdometerInput(editingLog?.nextDueOdometerKm, distanceUnit, convertDistance),
  );
  const [odometer, setOdometer] = useState<string>(() => initialOdoText);
  const [provider, setProvider] = useState<string>(() =>
    typeof editingLog?.provider === 'string' ? editingLog.provider : '',
  );
  const [notes, setNotes] = useState<string>(() =>
    typeof editingLog?.notes === 'string' ? editingLog.notes : '',
  );
  const [nextDueOdometer, setNextDueOdometer] = useState<string>(() => initialNextOdoText);
  const [nextDueDate, setNextDueDate] = useState<string>(() => {
    const validNextDueDate = toValidDate(editingLog?.nextDueDate);
    return validNextDueDate ? toYmdLocal(validNextDueDate) : '';
  });
  const [purpose, setPurpose] = useState<TripPurpose | undefined>(() =>
    typeof editingLog?.purpose === 'string' &&
    (TRIP_PURPOSES as readonly string[]).includes(editingLog.purpose)
      ? (editingLog.purpose as TripPurpose)
      : undefined,
  );
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSaving) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isSaving, onClose]);

  const latestKnownKm = vehicleId ? latestOdometerByVehicle[vehicleId] : undefined;
  const hasLatestOdo = typeof latestKnownKm === 'number' && Number.isFinite(latestKnownKm) && latestKnownKm >= 0;
  const latestDisplayOdo = hasLatestOdo ? Math.round(convertDistance(latestKnownKm)) : null;

  const baseOdoForPreset = useMemo(() => {
    const parsed = odometer.trim() ? Number(odometer.trim()) : NaN;
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
    if (latestDisplayOdo !== null) return latestDisplayOdo;
    return 0;
  }, [odometer, latestDisplayOdo]);

  const handleDistancePreset = (deltaDisplayUnit: number) => {
    setNextDueOdometer(String(Math.round(baseOdoForPreset + deltaDisplayUnit)));
  };

  const handleDatePreset = (months: number) => {
    const baseDate = parseDatetimeLocal(date) ?? new Date();
    setNextDueDate(addMonthsYmd(baseDate, months));
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);

    const trimmedTitle = title.trim();
    const parsedCost = cost.trim() !== '' ? Number(cost.trim()) : NaN;
    const parsedDate = parseDatetimeLocal(date);

    const odoTrimmed = odometer.trim();
    const parsedOdo = odoTrimmed !== '' ? Number(odoTrimmed) : undefined;

    const nextOdoTrimmed = nextDueOdometer.trim();
    const parsedNextOdo = nextOdoTrimmed !== '' ? Number(nextOdoTrimmed) : undefined;

    const nextDateTrimmed = nextDueDate.trim();
    const parsedNextDate = nextDateTrimmed !== '' ? parseYmdLocal(nextDateTrimmed) : undefined;

    const trimmedProvider = provider.trim();
    const trimmedNotes = notes.trim();

    const isAllowedVehicle =
      activeVehicles.some((v) => v.id === vehicleId) ||
      (!!fallbackVehicleOption && vehicleId === fallbackVehicleOption.id);

    if (
      !userId ||
      !vehicleId ||
      !isAllowedVehicle ||
      !trimmedTitle ||
      trimmedTitle.length > 200 ||
      !Number.isFinite(parsedCost) ||
      parsedCost < 0 ||
      !parsedDate ||
      (odoTrimmed !== '' && (!Number.isFinite(parsedOdo) || (parsedOdo ?? -1) < 0)) ||
      (nextOdoTrimmed !== '' && (!Number.isFinite(parsedNextOdo) || (parsedNextOdo ?? -1) < 0)) ||
      (nextDateTrimmed !== '' && !parsedNextDate) ||
      trimmedProvider.length > 200 ||
      trimmedNotes.length > 2000
    ) {
      setError(t('maintenance.form.validationError'));
      return;
    }

    const toKm = (value: number) => (distanceUnit === 'mi' ? value * KM_PER_MILE : value);

    setIsSaving(true);
    let uploadedReceiptUrl: string | undefined;
    try {
      uploadedReceiptUrl =
        receiptFile && userId ? await uploadReceipt(receiptFile, userId) : undefined;

      if (editingLog) {
        const updates: MaintenanceLogUpdate = {
          vehicleId,
          category,
          title: trimmedTitle,
          cost: parsedCost,
          timestamp: Timestamp.fromDate(parsedDate),
        };
        if (parsedOdo !== undefined) {
          updates.odometerKm =
            odoTrimmed === initialOdoText && isFiniteNonNegative(editingLog.odometerKm)
              ? editingLog.odometerKm
              : toKm(parsedOdo);
        } else if (editingLog.odometerKm !== undefined) {
          updates.odometerKm = null;
        }
        if (parsedNextOdo !== undefined) {
          updates.nextDueOdometerKm =
            nextOdoTrimmed === initialNextOdoText &&
            isFiniteNonNegative(editingLog.nextDueOdometerKm)
              ? editingLog.nextDueOdometerKm
              : toKm(parsedNextOdo);
        } else if (editingLog.nextDueOdometerKm !== undefined) {
          updates.nextDueOdometerKm = null;
        }
        if (parsedNextDate) {
          updates.nextDueDate = Timestamp.fromDate(parsedNextDate);
        } else if (editingLog.nextDueDate !== undefined) {
          updates.nextDueDate = null;
        }
        if (trimmedProvider) {
          updates.provider = trimmedProvider;
        } else if (editingLog.provider !== undefined) {
          updates.provider = null;
        }
        if (trimmedNotes) {
          updates.notes = trimmedNotes;
        } else if (editingLog.notes !== undefined) {
          updates.notes = null;
        }
        if (uploadedReceiptUrl) {
          updates.receiptUrl = uploadedReceiptUrl;
        }
        if (purpose !== undefined) {
          updates.purpose = purpose;
        } else if (editingLog.purpose !== undefined) {
          updates.purpose = null;
        }
        await onUpdate(editingLog.id, updates);

        const previousReceiptUrl =
          typeof editingLog.receiptUrl === 'string' && editingLog.receiptUrl.trim()
            ? editingLog.receiptUrl
            : undefined;
        if (uploadedReceiptUrl && previousReceiptUrl && previousReceiptUrl !== uploadedReceiptUrl) {
          try {
            await deleteReceipt(previousReceiptUrl);
          } catch (cleanupErr) {
            console.error('Failed to delete replaced maintenance receipt:', cleanupErr);
          }
        }
      } else {
        const record: NewMaintenanceLog = {
          userId,
          vehicleId,
          category,
          title: trimmedTitle,
          cost: parsedCost,
          timestamp: Timestamp.fromDate(parsedDate),
          currency: homeCurrency,
          homeCurrency,
          ...(parsedOdo !== undefined ? { odometerKm: toKm(parsedOdo) } : {}),
          ...(parsedNextOdo !== undefined ? { nextDueOdometerKm: toKm(parsedNextOdo) } : {}),
          ...(parsedNextDate ? { nextDueDate: Timestamp.fromDate(parsedNextDate) } : {}),
          ...(trimmedProvider ? { provider: trimmedProvider } : {}),
          ...(trimmedNotes ? { notes: trimmedNotes } : {}),
          ...(purpose ? { purpose } : {}),
          ...(uploadedReceiptUrl ? { receiptUrl: uploadedReceiptUrl } : {}),
        };
        await onAdd(record);
      }
      onClose();
    } catch (err) {
      if (uploadedReceiptUrl) {
        try {
          await deleteReceipt(uploadedReceiptUrl);
        } catch (cleanupErr) {
          console.error('Failed to clean up orphaned maintenance receipt:', cleanupErr);
        }
      }
      console.error('Error saving maintenance record:', err);
      setError(t('maintenance.form.saveError'));
    } finally {
      setIsSaving(false);
    }
  };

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
        className="relative w-full max-w-md h-full bg-white dark:bg-gray-800 border-l border-gray-200 dark:border-gray-700/60 shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-gray-200 dark:border-gray-700/60 shrink-0">
          <h3 id="maintenance-sheet-title" className="text-lg font-medium text-gray-900 dark:text-gray-100 truncate">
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

        <form onSubmit={handleSubmit} noValidate className="flex flex-col flex-1 min-h-0">
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="maintenance-vehicle" className="nocturne-label">
                  {t('maintenance.form.vehicle')}
                </label>
                <select
                  id="maintenance-vehicle"
                  value={vehicleId}
                  onChange={(e) => setVehicleId(e.target.value)}
                  disabled={isSaving}
                  className="nocturne-input cursor-pointer"
                >
                  {fallbackVehicleOption && (
                    <option value={fallbackVehicleOption.id}>
                      {fallbackVehicleOption.label}
                    </option>
                  )}
                  {activeVehicles.map((v) => (
                    <option key={v.id} value={v.id}>
                      {typeof v.name === 'string' && v.name.trim() ? v.name : v.id}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="maintenance-category" className="nocturne-label">
                  {t('maintenance.form.category')}
                </label>
                <select
                  id="maintenance-category"
                  value={category}
                  onChange={(e) => setCategory(e.target.value as MaintenanceCategory)}
                  disabled={isSaving}
                  className="nocturne-input cursor-pointer"
                >
                  {MAINTENANCE_CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {t(`maintenance.categories.${cat}`)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="maintenance-title" className="nocturne-label">
                {t('maintenance.form.title')}
              </label>
              <input
                type="text"
                id="maintenance-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={200}
                required
                disabled={isSaving}
                placeholder={t('maintenance.form.titlePlaceholder')}
                className="nocturne-input"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="maintenance-cost" className="nocturne-label">
                  {t('maintenance.form.cost')}
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                    <span className="text-gray-700 dark:text-gray-400 text-sm font-medium">
                      {currencySymbol}
                    </span>
                  </div>
                  <input
                    type="number"
                    inputMode="decimal"
                    id="maintenance-cost"
                    value={cost}
                    onChange={(e) => setCost(e.target.value)}
                    step="0.01"
                    min="0"
                    required
                    disabled={isSaving}
                    placeholder="0.00"
                    className={`nocturne-input ${currencySymbol.length > 1 ? 'pl-12' : 'pl-8'} fuel-numeral`}
                  />
                </div>
              </div>

              <div>
                <label htmlFor="maintenance-date" className="nocturne-label">
                  {t('maintenance.form.date')}
                </label>
                <input
                  type="datetime-local"
                  id="maintenance-date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  required
                  disabled={isSaving}
                  className="nocturne-input dark:[color-scheme:dark]"
                />
              </div>
            </div>

            <div>
              <label htmlFor="maintenance-odometer" className="nocturne-label">
                {t('maintenance.form.odometer')}
              </label>
              <div className="relative">
                <input
                  type="number"
                  inputMode="decimal"
                  id="maintenance-odometer"
                  value={odometer}
                  onChange={(e) => setOdometer(e.target.value)}
                  step="1"
                  min="0"
                  disabled={isSaving}
                  className="nocturne-input fuel-numeral pr-10"
                />
                <div className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none">
                  <span className="text-[10px] text-gray-700 dark:text-gray-400 font-bold uppercase">
                    {distanceUnit}
                  </span>
                </div>
              </div>
              {latestDisplayOdo !== null && (
                <p className="mt-1 text-xs text-gray-700 dark:text-gray-400 fuel-numeral">
                  {t('maintenance.form.odometerHint', {
                    value: latestDisplayOdo,
                    unit: distanceUnit,
                  })}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="maintenance-provider" className="nocturne-label">
                {t('maintenance.form.provider')}
              </label>
              <input
                type="text"
                id="maintenance-provider"
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
                maxLength={200}
                disabled={isSaving}
                placeholder={t('maintenance.form.providerPlaceholder')}
                className="nocturne-input"
              />
            </div>

            <TripPurposePills
              value={purpose}
              onChange={setPurpose}
              disabled={isSaving}
              showOptionalHint
            />

            <div>
              <label htmlFor="maintenance-notes" className="nocturne-label">
                {t('maintenance.form.notes')}
              </label>
              <textarea
                id="maintenance-notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                maxLength={2000}
                rows={3}
                disabled={isSaving}
                placeholder={t('maintenance.form.notesPlaceholder')}
                className="nocturne-input resize-y"
              />
            </div>

            <div className="rounded-xl border border-gray-200 dark:border-gray-700/60 p-3.5 space-y-3 bg-gray-50/60 dark:bg-gray-900/30">
              <p className="text-xs font-medium text-gray-700 dark:text-gray-300 uppercase tracking-wider">
                {t('maintenance.form.nextDueSection')}
              </p>

              <div className="space-y-2">
                <label htmlFor="maintenance-nextDueOdometer" className="nocturne-label">
                  {t('maintenance.form.nextDueOdometer')}
                </label>
                <div className="relative">
                  <input
                    type="number"
                    inputMode="decimal"
                    id="maintenance-nextDueOdometer"
                    value={nextDueOdometer}
                    onChange={(e) => setNextDueOdometer(e.target.value)}
                    step="1"
                    min="0"
                    disabled={isSaving}
                    className="nocturne-input fuel-numeral pr-10"
                  />
                  <div className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none">
                    <span className="text-[10px] text-gray-700 dark:text-gray-400 font-bold uppercase">
                      {distanceUnit}
                    </span>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {distanceUnit === 'mi' ? (
                    <>
                      <button
                        type="button"
                        onClick={() => handleDistancePreset(6000)}
                        disabled={isSaving}
                        className="px-2.5 py-1 rounded-md text-xs font-medium bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-primary transition-colors"
                      >
                        {t('maintenance.form.presetMi6k')}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDistancePreset(10000)}
                        disabled={isSaving}
                        className="px-2.5 py-1 rounded-md text-xs font-medium bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-primary transition-colors"
                      >
                        {t('maintenance.form.presetMi10k')}
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => handleDistancePreset(10000)}
                        disabled={isSaving}
                        className="px-2.5 py-1 rounded-md text-xs font-medium bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-primary transition-colors"
                      >
                        {t('maintenance.form.presetKm10k')}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDistancePreset(15000)}
                        disabled={isSaving}
                        className="px-2.5 py-1 rounded-md text-xs font-medium bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-primary transition-colors"
                      >
                        {t('maintenance.form.presetKm15k')}
                      </button>
                    </>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <label htmlFor="maintenance-nextDueDate" className="nocturne-label">
                  {t('maintenance.form.nextDueDate')}
                </label>
                <input
                  type="date"
                  id="maintenance-nextDueDate"
                  value={nextDueDate}
                  onChange={(e) => setNextDueDate(e.target.value)}
                  disabled={isSaving}
                  className="nocturne-input dark:[color-scheme:dark]"
                />
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => handleDatePreset(6)}
                    disabled={isSaving}
                    className="px-2.5 py-1 rounded-md text-xs font-medium bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-primary transition-colors"
                  >
                    {t('maintenance.form.preset6Mo')}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDatePreset(12)}
                    disabled={isSaving}
                    className="px-2.5 py-1 rounded-md text-xs font-medium bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-700 text-gray-700 dark:text-gray-200 hover:border-brand-primary transition-colors"
                  >
                    {t('maintenance.form.preset1Yr')}
                  </button>
                </div>
              </div>
            </div>

            <div className="pt-1">
              <ImageUpload onFileSelect={setReceiptFile} label={t('maintenance.form.receipt')} />
            </div>
          </div>

          <div className="px-5 py-4 border-t border-gray-200 dark:border-gray-700/60 bg-white dark:bg-gray-800 shrink-0 space-y-3">
            {error && (
              <p role="alert" className="text-sm text-red-600 dark:text-red-400">
                {error}
              </p>
            )}
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={onClose}
                disabled={isSaving}
                className="brand-button-secondary w-full"
              >
                {t('maintenance.form.cancel')}
              </button>
              <button
                type="submit"
                disabled={isSaving}
                className="brand-button-primary w-full"
              >
                {isSaving ? t('maintenance.form.saving') : t('maintenance.form.save')}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
