import { JSX, ChangeEvent, FormEvent, useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Timestamp } from 'firebase/firestore';
import { X } from 'lucide-react';
import { TRIP_PURPOSES, validateOdometerReading, type OdometerEntry, type TripPurpose } from '@fuelog/core';
import { calculateDistance } from '../../utils/calculations';
import { formatDate, toDatetimeLocal } from '../../utils/formatDate';
import { logKeys } from '../../data/keys';
import type { FuelLogUpdate } from '../../data/logs';
import * as firestoreService from '../../firebase/firestoreService';
import { uploadReceipt } from '../../firebase/storageService';
import ImageUpload from '../ImageUpload';
import LocationPicker, { PickerCoords } from '../LocationPicker';
import OdometerHint from '../quicklog/OdometerHint';
import TripPurposePills from '../expenses/TripPurposePills';
import type { EditFormData, Log, Vehicle } from '../../utils/types';

export interface EditLogSheetProps {
  editingLog: Log;
  vehicles: Vehicle[];
  loadedLogs: Log[];
  userId: string | undefined;
  homeCurrency: string;
  onClose: () => void;
  onSave: (logId: string, updates: FuelLogUpdate) => Promise<void>;
}

function initialFormState(log: Log): EditFormData {
  const validPurpose =
    typeof log.purpose === 'string' &&
    (TRIP_PURPOSES as readonly string[]).includes(log.purpose)
      ? (log.purpose as TripPurpose)
      : undefined;
  return {
    brand: log.brand || '',
    cost: log.cost?.toString() || '',
    distanceKm: log.distanceKm?.toString() || '',
    fuelAmountLiters: log.fuelAmountLiters?.toString() || '',
    odometerKm: log.odometerKm?.toString() || '',
    vehicleId: log.vehicleId || '',
    latitude: log.latitude?.toString() || '',
    longitude: log.longitude?.toString() || '',
    loggedAt: log.timestamp ? toDatetimeLocal(log.timestamp.toDate()) : '',
    fillType: log.fillType ?? 'full',
    missedPrevious: log.missedPrevious ?? false,
    purpose: validPurpose,
  };
}

export default function EditLogSheet({
  editingLog,
  vehicles,
  loadedLogs,
  userId,
  homeCurrency,
  onClose,
  onSave,
}: EditLogSheetProps): JSX.Element {
  const { t } = useTranslation();
  const [formData, setFormData] = useState<EditFormData>(() => initialFormState(editingLog));
  const [editReceiptFile, setEditReceiptFile] = useState<File | null>(null);
  const [isUpdating, setIsUpdating] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [odometerEdited, setOdometerEdited] = useState(false);
  const [distanceEdited, setDistanceEdited] = useState(false);
  const [fallbackAtMs] = useState(
    () =>
      editingLog.timestamp?.toMillis?.() ??
      editingLog.timestamp?.toDate?.()?.getTime?.() ??
      Date.now(),
  );

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isUpdating) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isUpdating, onClose]);

  const editedAtMs = useMemo(() => {
    if (!formData.loggedAt) return fallbackAtMs;
    const parsed = new Date(formData.loggedAt);
    return isNaN(parsed.getTime()) ? fallbackAtMs : parsed.getTime();
  }, [formData.loggedAt, fallbackAtMs]);

  const activeVehicleId = formData.vehicleId || '';

  const remotePrevQuery = useQuery({
    queryKey: [...logKeys.all(userId), 'editLog', 'lastOdometer', activeVehicleId, editedAtMs, editingLog.id],
    queryFn: () =>
      typeof firestoreService.getLastOdometerReading === 'function'
        ? firestoreService.getLastOdometerReading(activeVehicleId, new Date(editedAtMs), editingLog.id)
        : Promise.resolve(null),
    enabled: !!userId && !!activeVehicleId,
    retry: false,
  });

  const remoteNextQuery = useQuery({
    queryKey: [...logKeys.all(userId), 'editLog', 'nextOdometer', activeVehicleId, editedAtMs, editingLog.id],
    queryFn: () =>
      typeof firestoreService.getNextOdometerReading === 'function'
        ? firestoreService.getNextOdometerReading(activeVehicleId, new Date(editedAtMs), editingLog.id)
        : Promise.resolve(null),
    enabled: !!userId && !!activeVehicleId,
    retry: false,
  });

  const odometerEntries = useMemo<OdometerEntry[]>(() => {
    const entries: OdometerEntry[] = loadedLogs
      .filter(
        (l) =>
          l.id !== editingLog.id &&
          (l.vehicleId || '') === activeVehicleId &&
          typeof l.odometerKm === 'number' &&
          Number.isFinite(l.odometerKm),
      )
      .map((l) => ({
        id: l.id,
        at: l.timestamp?.toMillis?.() ?? l.timestamp?.toDate?.()?.getTime?.() ?? 0,
        odometerKm: l.odometerKm,
      }));

    const remotePrev = remotePrevQuery.data ?? null;
    if (remotePrev !== null) {
      entries.push({ id: '__remote_prev__', at: editedAtMs - 1, odometerKm: remotePrev });
    }

    const remoteNext = remoteNextQuery.data ?? null;
    if (remoteNext !== null) {
      entries.push({ id: '__remote_next__', at: editedAtMs + 1, odometerKm: remoteNext });
    }

    return entries;
  }, [loadedLogs, editingLog, activeVehicleId, editedAtMs, remotePrevQuery.data, remoteNextQuery.data]);

  const odoValidation = useMemo(() => {
    const trimmed = (formData.odometerKm || '').trim();
    const parsed = trimmed ? Number(trimmed) : NaN;
    const check = validateOdometerReading(
      odometerEntries,
      editedAtMs,
      Number.isFinite(parsed) ? parsed : 0,
      editingLog.id,
    );
    return { trimmed, parsed, check };
  }, [formData.odometerKm, odometerEntries, editedAtMs, editingLog.id]);

  const handleFormChange = (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const { name, value } = e.target;
    if (name === 'distanceKm') {
      setDistanceEdited(true);
    }
    if (name === 'odometerKm') {
      setOdometerEdited(true);
      setDistanceEdited(false);
      const parsed = value.trim() ? Number(value.trim()) : NaN;
      const prevReading = odoValidation.check.prev;
      if (Number.isFinite(parsed) && prevReading !== null) {
        const derived = calculateDistance(parsed, prevReading);
        if (derived !== null) {
          setFormData((prev) => ({ ...prev, odometerKm: value, distanceKm: derived.toFixed(1) }));
          return;
        }
      }
    }
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const handleOdometerBlur = () => {
    if (!odometerEdited || distanceEdited) return;
    const prevReading = odoValidation.check.prev;
    if (prevReading !== null && odoValidation.trimmed && Number.isFinite(odoValidation.parsed)) {
      const derived = calculateDistance(odoValidation.parsed, prevReading);
      if (derived !== null) {
        setFormData((prev) => ({ ...prev, distanceKm: derived.toFixed(1) }));
      }
    }
  };

  const handlePinChange = (coords: PickerCoords) => {
    setFormData((prev) => ({
      ...prev,
      latitude: coords.latitude.toFixed(6),
      longitude: coords.longitude.toFixed(6),
    }));
  };

  const allowZeroDistance =
    editingLog.distanceKm === 0 || (odoValidation.check.prev === null && formData.odometerKm.trim() !== '');

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const { brand, cost, distanceKm, fuelAmountLiters, odometerKm, latitude, longitude, loggedAt } = formData;
    if (!cost || !distanceKm || !fuelAmountLiters) {
      setModalError(t('history.edit.requiredFieldsError'));
      return;
    }

    const parsedCost = parseFloat(cost);
    const parsedDistanceKm = parseFloat(distanceKm);
    const parsedFuel = parseFloat(fuelAmountLiters);
    if (
      isNaN(parsedCost) ||
      isNaN(parsedDistanceKm) ||
      isNaN(parsedFuel) ||
      parsedCost <= 0 ||
      (allowZeroDistance ? parsedDistanceKm < 0 : parsedDistanceKm <= 0) ||
      parsedFuel <= 0
    ) {
      setModalError(t('history.edit.positiveNumbersError'));
      return;
    }

    const parsedLat = latitude ? parseFloat(latitude) : undefined;
    const parsedLon = longitude ? parseFloat(longitude) : undefined;
    if (latitude && (isNaN(parsedLat!) || parsedLat! < -90 || parsedLat! > 90)) {
      setModalError(t('history.edit.invalidLatitudeError'));
      return;
    }
    if (longitude && (isNaN(parsedLon!) || parsedLon! < -180 || parsedLon! > 180)) {
      setModalError(t('history.edit.invalidLongitudeError'));
      return;
    }

    if (!loggedAt) {
      setModalError(t('history.edit.invalidDate'));
      return;
    }
    const editedDate = new Date(loggedAt);
    if (isNaN(editedDate.getTime())) {
      setModalError(t('history.edit.invalidDate'));
      return;
    }
    if (editedDate.getTime() > Date.now() + 60_000) {
      setModalError(t('history.edit.futureDate'));
      return;
    }

    const odoTrimmed = odometerKm.trim();
    const parsedOdometer = odoTrimmed ? Number(odoTrimmed) : NaN;
    if (odoTrimmed !== '') {
      if (!Number.isFinite(parsedOdometer) || parsedOdometer < 0) {
        setModalError(t('quickLog.messages.validNumbers'));
        return;
      }
      const check = validateOdometerReading(
        odometerEntries,
        editedDate.getTime(),
        parsedOdometer,
        editingLog.id,
      );
      if (!check.ok) {
        setModalError(
          check.reason === 'not_above_previous'
            ? t('quickLog.fields.odometerErrorLower', { last: check.bound })
            : t('quickLog.fields.odometerErrorHigher', { next: check.bound }),
        );
        return;
      }
    }

    const editedTimestamp = Timestamp.fromDate(editedDate);
    setIsUpdating(true);
    setModalError(null);
    try {
      const updatedData: FuelLogUpdate = {
        brand: brand.trim() || 'Unknown',
        cost: parsedCost,
        distanceKm: parsedDistanceKm,
        fuelAmountLiters: parsedFuel,
      };
      if (
        editingLog.currency &&
        editingLog.currency !== homeCurrency &&
        editingLog.exchangeRate &&
        editingLog.exchangeRate > 0 &&
        parsedCost !== editingLog.cost
      ) {
        updatedData.originalCost = Math.round((parsedCost / editingLog.exchangeRate) * 100) / 100;
      }
      if (formData.vehicleId) {
        updatedData.vehicleId = formData.vehicleId;
      }
      if (editingLog.fillType !== undefined || formData.fillType === 'partial') {
        updatedData.fillType = formData.fillType ?? 'full';
      }
      if (editingLog.missedPrevious !== undefined || formData.missedPrevious) {
        updatedData.missedPrevious = !!formData.missedPrevious;
      }
      if (formData.purpose !== undefined) {
        updatedData.purpose = formData.purpose;
      } else if (editingLog.purpose !== undefined) {
        updatedData.purpose = null;
      }
      if (editReceiptFile && userId) {
        updatedData.receiptUrl = await uploadReceipt(editReceiptFile, userId);
      }
      if (!isNaN(parsedOdometer)) {
        updatedData.odometerKm = parsedOdometer;
      }
      if (parsedLat !== undefined && parsedLon !== undefined) {
        updatedData.latitude = parsedLat;
        updatedData.longitude = parsedLon;
      }
      updatedData.timestamp = editedTimestamp;

      await onSave(editingLog.id, updatedData);
    } catch (error) {
      console.error('Error updating document: ', error);
      setModalError(t('history.updateError'));
    } finally {
      setIsUpdating(false);
    }
  };

  const pickerValue = (() => {
    const lat = parseFloat(formData.latitude || '');
    const lng = parseFloat(formData.longitude || '');
    return Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      lat >= -90 &&
      lat <= 90 &&
      lng >= -180 &&
      lng <= 180
      ? { latitude: lat, longitude: lng }
      : null;
  })();

  return (
    <div
      className="fixed inset-0 z-[1200] flex justify-end bg-black/50 backdrop-blur-xs transition-opacity"
      aria-labelledby="modal-title"
      role="dialog"
      aria-modal="true"
      onClick={() => {
        if (!isUpdating) onClose();
      }}
    >
      <div
        className="relative w-full max-w-md h-full bg-white dark:bg-gray-800 border-l border-gray-200 dark:border-gray-700/60 shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-gray-200 dark:border-gray-700/60 shrink-0">
          <h3 id="modal-title" className="text-lg font-medium text-gray-900 dark:text-gray-100 truncate">
            {t('history.edit.title')} ({editingLog.timestamp?.toDate ? formatDate(editingLog.timestamp.toDate()) : 'N/A'})
          </h3>
          <button
            type="button"
            onClick={onClose}
            disabled={isUpdating}
            aria-label={t('history.edit.close')}
            title={t('history.edit.close')}
            className="p-1.5 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors disabled:opacity-45"
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate className="flex flex-col flex-1 min-h-0">
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            <div>
              <label htmlFor="edit-vehicle" className="nocturne-label">
                {t('history.edit.vehicle')}
              </label>
              <select
                name="vehicleId"
                id="edit-vehicle"
                value={formData.vehicleId}
                onChange={handleFormChange}
                className="nocturne-input cursor-pointer"
              >
                {!formData.vehicleId && vehicles.length > 0 && (
                  <option value="">{t('history.edit.unassignedVehicle')}</option>
                )}
                {vehicles.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="edit-loggedAt" className="nocturne-label">
                {t('history.edit.dateTime')}
              </label>
              <input
                type="datetime-local"
                name="loggedAt"
                id="edit-loggedAt"
                value={formData.loggedAt || ''}
                max={toDatetimeLocal(new Date())}
                onChange={handleFormChange}
                required
                className="nocturne-input dark:[color-scheme:dark]"
              />
            </div>

            <div>
              <label htmlFor="edit-brand" className="nocturne-label">
                {t('history.edit.brand')}
              </label>
              <input
                type="text"
                name="brand"
                id="edit-brand"
                value={formData.brand}
                onChange={handleFormChange}
                className="nocturne-input"
              />
            </div>

            <div>
              <label htmlFor="edit-cost" className="nocturne-label">
                {t('history.edit.cost', { currency: homeCurrency })}
              </label>
              <input
                type="number"
                inputMode="decimal"
                name="cost"
                id="edit-cost"
                value={formData.cost}
                onChange={handleFormChange}
                step="0.01"
                min="0.01"
                required
                className="nocturne-input fuel-numeral"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="edit-odometerKm" className="nocturne-label">
                  {t('history.edit.odometer')}
                </label>
                <input
                  type="number"
                  inputMode="decimal"
                  name="odometerKm"
                  id="edit-odometerKm"
                  value={formData.odometerKm}
                  onChange={handleFormChange}
                  onBlur={handleOdometerBlur}
                  step="1"
                  min="0"
                  className="nocturne-input fuel-numeral"
                />
              </div>
              <div>
                <label htmlFor="edit-distanceKm" className="nocturne-label">
                  {t('history.edit.distance')}
                </label>
                <input
                  type="number"
                  inputMode="decimal"
                  name="distanceKm"
                  id="edit-distanceKm"
                  value={formData.distanceKm}
                  onChange={handleFormChange}
                  step="0.1"
                  min={allowZeroDistance ? '0' : '0.1'}
                  required
                  className="nocturne-input fuel-numeral"
                />
              </div>
            </div>

            {formData.odometerKm.trim() !== '' && (
              <OdometerHint
                odometerKm={formData.odometerKm}
                lastReading={odoValidation.check.prev}
                nextReading={odoValidation.check.next}
              />
            )}

            <div>
              <label htmlFor="edit-fuelAmountLiters" className="nocturne-label">
                {t('history.edit.fuel')}
              </label>
              <input
                type="number"
                inputMode="decimal"
                name="fuelAmountLiters"
                id="edit-fuelAmountLiters"
                value={formData.fuelAmountLiters}
                onChange={handleFormChange}
                step="0.01"
                min="0.01"
                required
                className="nocturne-input fuel-numeral"
              />
            </div>

            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <div className="nocturne-seg" role="radiogroup" aria-label={t('quickLog.fields.fillType')}>
                {(['full', 'partial'] as const).map((type) => (
                  <label key={type} className="nocturne-seg-opt relative">
                    <input
                      type="radio"
                      name="edit-fillType"
                      value={type}
                      checked={(formData.fillType ?? 'full') === type}
                      onChange={() => setFormData((prev) => ({ ...prev, fillType: type }))}
                    />
                    {t(`quickLog.fields.fillType_${type}`)}
                  </label>
                ))}
              </div>
              <label className="inline-flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300 cursor-pointer">
                <input
                  type="checkbox"
                  id="edit-missedPrevious"
                  checked={!!formData.missedPrevious}
                  onChange={(e) => setFormData((prev) => ({ ...prev, missedPrevious: e.target.checked }))}
                  className="h-4 w-4 accent-brand-primary"
                />
                {t('quickLog.fields.missedPrevious')}
              </label>
            </div>

            <TripPurposePills
              value={formData.purpose}
              onChange={(purpose) => setFormData((prev) => ({ ...prev, purpose }))}
              disabled={isUpdating}
              showOptionalHint
            />

            <div>
              <span className="nocturne-label">{t('history.edit.location')}</span>
              <LocationPicker value={pickerValue} onChange={handlePinChange} />
            </div>

            <details className="rounded-lg border border-gray-200 dark:border-gray-700/60 p-3">
              <summary className="text-xs font-medium text-gray-700 dark:text-gray-300 cursor-pointer select-none">
                {t('history.edit.advancedCoords')}
              </summary>
              <div className="grid grid-cols-2 gap-3 mt-3">
                <div>
                  <label htmlFor="edit-latitude" className="nocturne-label">
                    {t('history.edit.latitude')}
                  </label>
                  <input
                    type="number"
                    inputMode="decimal"
                    name="latitude"
                    id="edit-latitude"
                    value={formData.latitude}
                    onChange={handleFormChange}
                    step="0.000001"
                    min="-90"
                    max="90"
                    className="nocturne-input fuel-numeral"
                    placeholder="51.5074"
                  />
                </div>
                <div>
                  <label htmlFor="edit-longitude" className="nocturne-label">
                    {t('history.edit.longitude')}
                  </label>
                  <input
                    type="number"
                    inputMode="decimal"
                    name="longitude"
                    id="edit-longitude"
                    value={formData.longitude}
                    onChange={handleFormChange}
                    step="0.000001"
                    min="-180"
                    max="180"
                    className="nocturne-input fuel-numeral"
                    placeholder="-0.1278"
                  />
                </div>
              </div>
            </details>

            <div className="pt-1">
              <ImageUpload onFileSelect={setEditReceiptFile} label={t('history.edit.updateReceipt')} />
              {editingLog.receiptUrl && !editReceiptFile && (
                <p className="text-xs text-gray-700 dark:text-gray-400 mt-1 italic">
                  {t('history.edit.receiptKept')}
                </p>
              )}
            </div>
          </div>

          <div className="px-5 py-4 border-t border-gray-200 dark:border-gray-700/60 bg-white dark:bg-gray-800 shrink-0 space-y-3">
            {modalError && (
              <p role="alert" className="text-sm text-red-600 dark:text-red-400">
                {modalError}
              </p>
            )}
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={onClose}
                disabled={isUpdating}
                className="brand-button-secondary w-full"
              >
                {t('history.edit.cancel')}
              </button>
              <button
                type="submit"
                disabled={isUpdating}
                className="brand-button-primary w-full"
              >
                {isUpdating ? t('history.edit.saving') : t('history.edit.save')}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
