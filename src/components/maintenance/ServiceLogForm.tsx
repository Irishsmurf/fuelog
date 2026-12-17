import { JSX, FormEvent, ReactNode, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useInRouterContext } from 'react-router-dom';
import { Timestamp } from 'firebase/firestore';
import { ChevronDown } from 'lucide-react';
import {
  KM_PER_MILE,
  MAINTENANCE_CATEGORIES,
  TRIP_PURPOSES,
  isValidHttpUrl,
  type DistanceUnit,
  type TripPurpose,
} from '@fuelog/core';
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

export interface ServiceLogPrefill {
  vehicleId?: string;
  category?: MaintenanceCategory;
  title?: string;
}

export interface ServiceLogFormProps {
  mode: 'inline' | 'sheet';
  editingLog?: MaintenanceLog | null;
  prefill?: ServiceLogPrefill;
  vehicles: Vehicle[];
  initialVehicleId?: string;
  selectedVehicleId?: string;
  onVehicleChange?: (id: string) => void;
  latestOdometerByVehicle: Readonly<Record<string, number | undefined>>;
  userId: string | undefined;
  onAdd: (record: NewMaintenanceLog) => Promise<{ id: string; savedOffline: boolean }>;
  onUpdate?: (id: string, updates: MaintenanceLogUpdate) => Promise<{ savedOffline: boolean }>;
  onSaved?: (result: { id?: string; savedOffline: boolean; vehicleId: string; isEdit: boolean }) => void;
  onCancel?: () => void;
  onSavingChange?: (isSaving: boolean) => void;
}

function SafeLink({
  to,
  className,
  children,
}: {
  to: string;
  className?: string;
  children: ReactNode;
}): JSX.Element {
  const inRouter = useInRouterContext();
  return inRouter ? (
    <Link to={to} className={className}>
      {children}
    </Link>
  ) : (
    <a href={to} className={className}>
      {children}
    </a>
  );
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
  const d = new Date(year, month - 1, day, 12, 0, 0, 0);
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

function sanitizePrefillCategory(raw: unknown): MaintenanceCategory {
  return typeof raw === 'string' &&
    (MAINTENANCE_CATEGORIES as readonly string[]).includes(raw)
    ? (raw as MaintenanceCategory)
    : 'service';
}

function sanitizePrefillTitle(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().slice(0, 200) : '';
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

/**
 * Shared service/maintenance entry form rendered either inline on QuickLogPage
 * or inside MaintenanceSheet.
 */
export default function ServiceLogForm({
  mode,
  editingLog = null,
  prefill,
  vehicles,
  initialVehicleId = '',
  selectedVehicleId,
  onVehicleChange,
  latestOdometerByVehicle,
  userId,
  onAdd,
  onUpdate,
  onSaved,
  onCancel,
  onSavingChange,
}: ServiceLogFormProps): JSX.Element {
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

  const prefillCategory = prefill?.category !== undefined
    ? sanitizePrefillCategory(prefill.category)
    : undefined;
  const prefillTitle = prefill?.title !== undefined
    ? sanitizePrefillTitle(prefill.title)
    : undefined;
  const prefillVehicleId =
    typeof prefill?.vehicleId === 'string' &&
    activeVehicles.some((v) => v.id === prefill.vehicleId)
      ? prefill.vehicleId
      : undefined;

  const [internalVehicleId, setInternalVehicleId] = useState<string>(() => {
    const editVehicleId =
      typeof editingLog?.vehicleId === 'string' ? editingLog.vehicleId.trim() : '';
    if (editingLog && editVehicleId) return editVehicleId;
    if (prefillVehicleId) return prefillVehicleId;
    if (initialVehicleId && activeVehicles.some((v) => v.id === initialVehicleId)) {
      return initialVehicleId;
    }
    return pickDefaultVehicle(activeVehicles)?.id ?? '';
  });
  const [category, setCategory] = useState<MaintenanceCategory>(() =>
    editingLog
      ? normalizeMaintenanceCategory(editingLog.category)
      : (prefillCategory ?? 'service'),
  );
  const [title, setTitle] = useState<string>(() =>
    typeof editingLog?.title === 'string' ? editingLog.title : (prefillTitle ?? ''),
  );
  const [cost, setCost] = useState<string>(() =>
    typeof editingLog?.cost === 'number' && Number.isFinite(editingLog.cost)
      ? String(editingLog.cost)
      : '',
  );
  const [date, setDate] = useState<string>(() =>
    toDatetimeLocal(toValidDate(editingLog?.timestamp) ?? new Date()),
  );
  const [isDateTouched, setIsDateTouched] = useState<boolean>(false);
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
  const [location, setLocation] = useState<string>(() =>
    typeof editingLog?.location === 'string' ? editingLog.location : '',
  );
  const [providerUrl, setProviderUrl] = useState<string>(() =>
    typeof editingLog?.providerUrl === 'string' ? editingLog.providerUrl : '',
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
  const [resetKey, setResetKey] = useState<number>(0);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [saveBanner, setSaveBanner] = useState<{
    text: string;
    vehicleId: string;
    isOffline: boolean;
  } | null>(null);

  // Sync prefill changes cleanly when not editing an existing record.
  const prefillKey = editingLog
    ? ''
    : `${prefillVehicleId ?? ''}\0${prefillCategory ?? ''}\0${prefillTitle ?? ''}`;
  const [prevPrefillKey, setPrevPrefillKey] = useState<string>(prefillKey);
  if (!editingLog && prefillKey !== prevPrefillKey) {
    setPrevPrefillKey(prefillKey);
    if (prefillVehicleId !== undefined) {
      setInternalVehicleId(prefillVehicleId);
      if (selectedVehicleId === undefined) {
        onVehicleChange?.(prefillVehicleId);
      }
    }
    setCategory(prefillCategory ?? 'service');
    setTitle(prefillTitle ?? '');
  }

  const isControlledVehicle = !editingLog && selectedVehicleId !== undefined;
  const vehicleId = isControlledVehicle ? selectedVehicleId : internalVehicleId;

  const handleVehicleChange = (nextVehicleId: string) => {
    setInternalVehicleId(nextVehicleId);
    onVehicleChange?.(nextVehicleId);
  };

  const setSavingState = (next: boolean) => {
    setIsSaving(next);
    onSavingChange?.(next);
  };

  const latestKnownKm = vehicleId ? latestOdometerByVehicle[vehicleId] : undefined;
  const hasLatestOdo =
    typeof latestKnownKm === 'number' && Number.isFinite(latestKnownKm) && latestKnownKm >= 0;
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
    setSaveBanner(null);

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
    const trimmedLocation = location.trim();
    const trimmedProviderUrl = providerUrl.trim();
    const trimmedNotes = notes.trim();

    if (
      trimmedProviderUrl !== '' &&
      (trimmedProviderUrl.length > 1000 || !isValidHttpUrl(trimmedProviderUrl))
    ) {
      setError(t('maintenance.form.invalidUrl'));
      return;
    }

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
      trimmedLocation.length > 200 ||
      trimmedNotes.length > 2000
    ) {
      setError(t('maintenance.form.validationError'));
      return;
    }

    const toKm = (value: number) => (distanceUnit === 'mi' ? value * KM_PER_MILE : value);

    setSavingState(true);
    let uploadedReceiptUrl: string | undefined;
    try {
      uploadedReceiptUrl =
        receiptFile && userId ? await uploadReceipt(receiptFile, userId) : undefined;

      if (editingLog) {
        if (!onUpdate) {
          throw new Error('onUpdate is required when editing a service record');
        }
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
        if (trimmedLocation) {
          updates.location = trimmedLocation;
        } else if (editingLog.location !== undefined) {
          updates.location = null;
        }
        if (trimmedProviderUrl) {
          updates.providerUrl = trimmedProviderUrl;
        } else if (editingLog.providerUrl !== undefined) {
          updates.providerUrl = null;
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
        const updateRes = await onUpdate(editingLog.id, updates);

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
        onSaved?.({
          id: editingLog.id,
          savedOffline: updateRes.savedOffline,
          vehicleId,
          isEdit: true,
        });
      } else {
        const submitDate = isDateTouched ? parsedDate : new Date();
        const record: NewMaintenanceLog = {
          userId,
          vehicleId,
          category,
          title: trimmedTitle,
          cost: parsedCost,
          timestamp: Timestamp.fromDate(submitDate),
          currency: homeCurrency,
          homeCurrency,
          ...(parsedOdo !== undefined ? { odometerKm: toKm(parsedOdo) } : {}),
          ...(parsedNextOdo !== undefined ? { nextDueOdometerKm: toKm(parsedNextOdo) } : {}),
          ...(parsedNextDate ? { nextDueDate: Timestamp.fromDate(parsedNextDate) } : {}),
          ...(trimmedProvider ? { provider: trimmedProvider } : {}),
          ...(trimmedLocation ? { location: trimmedLocation } : {}),
          ...(trimmedProviderUrl ? { providerUrl: trimmedProviderUrl } : {}),
          ...(trimmedNotes ? { notes: trimmedNotes } : {}),
          ...(purpose ? { purpose } : {}),
          ...(uploadedReceiptUrl ? { receiptUrl: uploadedReceiptUrl } : {}),
        };
        const addRes = await onAdd(record);

        if (mode === 'inline') {
          setTitle('');
          setCost('');
          setDate(toDatetimeLocal(new Date()));
          setIsDateTouched(false);
          setOdometer('');
          setProvider('');
          setLocation('');
          setProviderUrl('');
          setNotes('');
          setNextDueOdometer('');
          setNextDueDate('');
          setPurpose(undefined);
          setReceiptFile(null);
          setResetKey((k) => k + 1);
          setCategory('service');
          setSaveBanner({
            text: addRes.savedOffline
              ? t('quickLog.messages.savedOffline')
              : t('maintenance.messages.savedSuccess'),
            vehicleId,
            isOffline: addRes.savedOffline,
          });
        }

        onSaved?.({
          id: addRes.id,
          savedOffline: addRes.savedOffline,
          vehicleId,
          isEdit: false,
        });
      }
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
      setSavingState(false);
    }
  };

  const useSelectForVehicle =
    mode === 'sheet' || Boolean(editingLog) || activeVehicles.length > 3;

  const vehicleField = (
    <div>
      <label
        htmlFor={useSelectForVehicle ? 'maintenance-vehicle' : undefined}
        className="nocturne-label"
      >
        {t('maintenance.form.vehicle')}
      </label>
      {!useSelectForVehicle ? (
        <div
          className="nocturne-seg"
          role="radiogroup"
          aria-label={t('maintenance.form.vehicle')}
        >
          {activeVehicles.map((v) => (
            <label key={v.id} className="nocturne-seg-opt relative">
              <input
                type="radio"
                name="maintenance-vehicle"
                value={v.id}
                checked={vehicleId === v.id}
                onChange={() => handleVehicleChange(v.id)}
                disabled={isSaving}
              />
              {typeof v.name === 'string' && v.name.trim() ? v.name : v.id}
            </label>
          ))}
        </div>
      ) : (
        <div className="relative">
          <select
            id="maintenance-vehicle"
            value={vehicleId}
            onChange={(e) => handleVehicleChange(e.target.value)}
            disabled={isSaving}
            className="nocturne-input appearance-none pr-8 cursor-pointer"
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
          <ChevronDown
            size={16}
            className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-500 dark:text-gray-400"
            aria-hidden="true"
          />
        </div>
      )}
    </div>
  );

  const categoryField = (
    <div>
      <label htmlFor="maintenance-category" className="nocturne-label">
        {t('maintenance.form.category')}
      </label>
      <div className="relative">
        <select
          id="maintenance-category"
          value={category}
          onChange={(e) => setCategory(e.target.value as MaintenanceCategory)}
          disabled={isSaving}
          className="nocturne-input appearance-none pr-8 cursor-pointer"
        >
          {MAINTENANCE_CATEGORIES.map((cat) => (
            <option key={cat} value={cat}>
              {t(`maintenance.categories.${cat}`)}
            </option>
          ))}
        </select>
        <ChevronDown
          size={16}
          className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-500 dark:text-gray-400"
          aria-hidden="true"
        />
      </div>
    </div>
  );

  const formFields = (
    <>
      {useSelectForVehicle ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {vehicleField}
          {categoryField}
        </div>
      ) : (
        <div className="space-y-4">
          {vehicleField}
          {categoryField}
        </div>
      )}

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
            onChange={(e) => {
              setDate(e.target.value);
              setIsDateTouched(true);
            }}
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

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label htmlFor="maintenance-location" className="nocturne-label">
            {t('maintenance.form.location')}
          </label>
          <input
            type="text"
            id="maintenance-location"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            maxLength={200}
            disabled={isSaving}
            placeholder={t('maintenance.form.locationPlaceholder')}
            className="nocturne-input"
          />
        </div>

        <div>
          <label htmlFor="maintenance-providerUrl" className="nocturne-label">
            {t('maintenance.form.providerUrl')}
          </label>
          <input
            type="url"
            id="maintenance-providerUrl"
            value={providerUrl}
            onChange={(e) => setProviderUrl(e.target.value)}
            maxLength={1000}
            disabled={isSaving}
            placeholder={t('maintenance.form.providerUrlPlaceholder')}
            className="nocturne-input"
          />
        </div>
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
        <ImageUpload
          key={resetKey}
          onFileSelect={setReceiptFile}
          label={t('maintenance.form.receipt')}
        />
      </div>
    </>
  );

  if (mode === 'inline') {
    return (
      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        {formFields}

        <div className="pt-2">
          <button
            type="submit"
            disabled={isSaving}
            className="w-full brand-button-primary py-3 text-base"
          >
            {isSaving ? t('maintenance.form.saving') : t('maintenance.form.save')}
          </button>
        </div>

        {error && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {error}
          </p>
        )}

        {saveBanner && (
          <div
            role="status"
            className={`p-4 rounded-2xl border text-sm font-medium flex flex-wrap items-center justify-center gap-2 shadow-sm animate-[squish_0.3s_ease-out] ${
              saveBanner.isOffline
                ? 'text-amber-800 bg-amber-50 border-amber-200 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-800/60'
                : 'text-green-700 bg-green-100 border-green-200 dark:bg-green-900/30 dark:text-green-300 dark:border-green-800'
            }`}
          >
            <span>{saveBanner.text}</span>
            <SafeLink
              to={`/maintenance?vehicleId=${encodeURIComponent(saveBanner.vehicleId)}`}
              className="underline font-semibold hover:opacity-80"
            >
              {t('quickLog.viewInService')}
            </SafeLink>
          </div>
        )}
      </form>
    );
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="flex flex-col flex-1 min-h-0">
      <div className="flex-1 overflow-y-auto p-5 space-y-4">
        {formFields}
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
            onClick={onCancel}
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
  );
}
