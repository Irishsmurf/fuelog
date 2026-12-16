// src/pages/ImportPage.tsx
import { CURRENT_SCHEMA_VERSION } from '@fuelog/core';
import { ChangeEvent, JSX, useRef, useState } from 'react';
import { collection, doc, Timestamp, writeBatch } from 'firebase/firestore';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import AddVehicleForm from '../components/profile/AddVehicleForm';
import type { StatusMessage } from '../components/profile/StatusBanner';
import { useAuth } from '../context/AuthContext';
import { logKeys } from '../data/keys';
import { useAddVehicle, useVehicles } from '../data/vehicleHooks';
import { pickDefaultVehicle, type NewVehicleInput } from '../data/vehicles';
import { db } from '../firebase/config';
import { parseImportContent, type ImportPreview } from '../utils/importParser';
import type { Vehicle } from '../utils/types';

type ImportStatus = 'idle' | 'reading' | 'parsing' | 'importing' | 'success' | 'error';

interface ImportMessage {
  type: 'info' | 'success' | 'error';
  text: string;
}

const NO_VEHICLES: Vehicle[] = [];
const BATCH_SIZE = 499;
const PREVIEW_ROW_LIMIT = 5;
const PREVIEW_ERROR_LIMIT = 5;

function readFileAsText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (event) => {
      if (typeof event.target?.result === 'string') {
        resolve(event.target.result);
      } else {
        reject(new Error('readError'));
      }
    };
    reader.onerror = () => reject(new Error('readError'));
    reader.readAsText(file);
  });
}

function formatPreviewDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = date.getHours();
  const mm = date.getMinutes();
  if (hh === 0 && mm === 0) return `${y}-${m}-${d}`;
  return `${y}-${m}-${d} ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function formatPreviewDistance(distanceKm: number): string {
  return Number.isInteger(distanceKm) ? String(distanceKm) : String(Number(distanceKm.toFixed(2)));
}

function ImportPage(): JSX.Element {
  const { user, profile } = useAuth();
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const uid = user?.uid;
  const homeCurrency = profile?.homeCurrency?.trim() || 'EUR';

  const vehiclesQuery = useVehicles(uid);
  const vehicles = vehiclesQuery.data ?? NO_VEHICLES;
  const addVehicle = useAddVehicle(uid);

  const [pickedVehicleId, setPickedVehicleId] = useState<string>('');
  const selectedVehicleId = vehicles.some((v) => v.id === pickedVehicleId)
    ? pickedVehicleId
    : (pickDefaultVehicle(vehicles)?.id ?? '');

  const [vehicleFormMessage, setVehicleFormMessage] = useState<StatusMessage | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [status, setStatus] = useState<ImportStatus>('idle');
  const [message, setMessage] = useState<ImportMessage | null>(null);
  const [importedCount, setImportedCount] = useState<number>(0);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const parseRequestIdRef = useRef<number>(0);

  const isBusy = status === 'reading' || status === 'parsing' || status === 'importing';

  const handleAddVehicle = async (input: NewVehicleInput): Promise<boolean> => {
    if (!user) return false;
    setVehicleFormMessage(null);
    try {
      await addVehicle.mutateAsync({ input, existing: vehicles });
      setVehicleFormMessage({ type: 'success', text: t('profile.messages.vehicleAdded') });
      return true;
    } catch (err) {
      console.error('Error adding vehicle:', err);
      const isPermissionDenied = (err as { code?: string })?.code === 'permission-denied';
      setVehicleFormMessage({
        type: 'error',
        text: isPermissionDenied ? t('profile.messages.permissionDenied') : t('profile.messages.failedToAdd'),
      });
      return false;
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    const requestId = ++parseRequestIdRef.current;

    setSelectedFile(file);
    setPreview(null);
    setMessage(null);
    setImportedCount(0);

    if (!file) {
      setStatus('idle');
      return;
    }

    setStatus('reading');
    try {
      const content = await readFileAsText(file);
      if (parseRequestIdRef.current !== requestId) return;

      setStatus('parsing');
      const parsed = parseImportContent(content, t);
      if (parseRequestIdRef.current !== requestId) return;

      setPreview(parsed);
      if (parsed.validRows.length === 0) {
        setStatus('error');
        setMessage({ type: 'error', text: t('import.messages.noLogs') });
      } else {
        setStatus('idle');
      }
    } catch (err: unknown) {
      if (parseRequestIdRef.current !== requestId) return;
      const errMsg = err instanceof Error ? err.message : String(err);
      setStatus('error');
      setMessage({
        type: 'error',
        text: errMsg === 'readError'
          ? t('import.messages.readError')
          : t('import.messages.error', { error: errMsg }),
      });
    }
  };

  const handleConfirmImport = async () => {
    if (!user || !selectedFile) {
      setMessage({ type: 'error', text: t('import.messages.fileAndLoginRequired') });
      return;
    }
    if (!selectedVehicleId) {
      setMessage({ type: 'error', text: t('import.messages.selectVehicle') });
      return;
    }
    if (!preview || preview.validRows.length === 0) {
      setMessage({ type: 'error', text: t('import.messages.noLogs') });
      return;
    }

    const { validRows, skippedErrors } = preview;
    setStatus('importing');
    setImportedCount(0);
    setMessage({ type: 'info', text: `${t('import.submit.importing')} (0/${validRows.length})` });

    try {
      let importedTotal = 0;
      for (let i = 0; i < validRows.length; i += BATCH_SIZE) {
        const batch = writeBatch(db);
        const chunk = validRows.slice(i, i + BATCH_SIZE);

        for (const row of chunk) {
          const logRef = doc(collection(db, 'fuelLogs'));
          // Optional fields are omitted rather than undefined so Firestore never rejects writes.
          const logData: Record<string, unknown> = {
            source: 'import',
            schemaVersion: CURRENT_SCHEMA_VERSION,
            userId: user.uid,
            vehicleId: selectedVehicleId,
            timestamp: Timestamp.fromDate(row.date),
            brand: row.brand,
            cost: row.cost,
            distanceKm: row.distanceKm,
            fuelAmountLiters: row.fuelAmountLiters,
            homeCurrency,
          };
          if (row.odometerKm !== undefined) logData.odometerKm = row.odometerKm;
          if (row.currency !== undefined) {
            logData.currency = row.currency;
            if (row.currency !== homeCurrency) logData.originalCost = row.cost;
          }
          batch.set(logRef, logData);
        }

        await batch.commit();
        importedTotal += chunk.length;
        setImportedCount(importedTotal);
        setMessage({
          type: 'info',
          text: `${t('import.submit.importing')} (${importedTotal}/${validRows.length})`,
        });
      }

      void queryClient.invalidateQueries({ queryKey: logKeys.all(user.uid) });
      setStatus('success');
      setPreview(null);
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setMessage({
        type: 'success',
        text: skippedErrors.length > 0
          ? t('import.messages.skippedNotice', { imported: importedTotal, skipped: skippedErrors.length })
          : t('import.messages.success', { count: importedTotal }),
      });
    } catch (error: unknown) {
      console.error('Import Error:', error);
      const errMsg = error instanceof Error ? error.message : String(error);
      setStatus('error');
      setMessage({ type: 'error', text: t('import.messages.error', { error: errMsg }) });
    }
  };

  const messageClasses = message?.type === 'error'
    ? 'text-red-700 bg-red-100 border-red-200 dark:bg-red-900/30 dark:text-red-300 dark:border-red-800'
    : message?.type === 'success'
      ? 'text-green-700 bg-green-100 border-green-200 dark:bg-green-900/30 dark:text-green-300 dark:border-green-800'
      : 'text-blue-700 bg-blue-100 border-blue-200 dark:bg-blue-900/30 dark:text-blue-300 dark:border-blue-800';

  return (
    <div className="min-h-screen pb-24 pt-6 px-4 relative transition-colors duration-500">
      <div className="container mx-auto max-w-2xl relative z-10 space-y-6">
        <h2 className="text-2xl font-display font-medium tracking-tight text-gray-900 dark:text-gray-100">
          {t('import.title')}
        </h2>

        {!!uid && vehiclesQuery.isPending ? (
          <div className="nocturne-card rounded-2xl p-6 sm:p-8 text-center animate-pulse text-sm text-gray-700 dark:text-gray-400">
            {t('import.loadingVehicles')}
          </div>
        ) : vehiclesQuery.isError ? (
          <div role="alert" className="p-4 rounded-xl border text-sm font-medium text-red-700 bg-red-100 border-red-200 dark:bg-red-900/30 dark:text-red-300 dark:border-red-800">
            {t('common.error')}
          </div>
        ) : vehicles.length === 0 ? (
          <div className="space-y-4">
            <p className="text-sm text-gray-700 dark:text-gray-400">
              {t('import.noVehicles.addInline')}
            </p>
            <AddVehicleForm
              onAdd={handleAddVehicle}
              isSaving={addVehicle.isPending}
              message={vehicleFormMessage}
              title={t('quickLog.noVehicles.title')}
              defaultIsDefault={true}
              hideDefaultToggle={true}
            />
          </div>
        ) : (
          <div className="space-y-6">
            <div className="nocturne-card rounded-2xl p-6 sm:p-8 space-y-5">
              <div>
                <label htmlFor="vehicle" className="nocturne-label">
                  {t('import.fields.targetVehicle')}
                </label>
                <select
                  id="vehicle"
                  value={selectedVehicleId}
                  onChange={(e) => setPickedVehicleId(e.target.value)}
                  className="nocturne-input"
                  disabled={isBusy}
                >
                  {vehicles.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name} ({v.make} {v.model})
                    </option>
                  ))}
                </select>
                <p className="mt-1.5 text-xs text-gray-700 dark:text-gray-400">
                  {t('import.fields.targetVehicleDesc')}
                </p>
              </div>

              <p className="text-sm text-gray-700 dark:text-gray-400 leading-relaxed">
                {t('import.descriptionCsvTsv')}
              </p>

              <div className="space-y-1.5">
                <label htmlFor="dataFile" className="nocturne-label">
                  {t('import.fields.dataFile')}
                </label>
                <input
                  ref={fileInputRef}
                  type="file"
                  id="dataFile"
                  accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
                  onChange={handleFileChange}
                  className="nocturne-input cursor-pointer file:mr-4 file:py-1.5 file:px-3 file:rounded-md file:border-0 file:text-xs file:font-semibold file:bg-indigo-50 file:text-indigo-700 dark:file:bg-indigo-900/50 dark:file:text-indigo-300 hover:file:bg-indigo-100 dark:hover:file:bg-indigo-900/70"
                  disabled={isBusy}
                />
              </div>
            </div>

            {preview && (
              <div data-testid="import-preview" className="nocturne-card rounded-2xl p-6 sm:p-8 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-lg font-medium tracking-tight text-gray-900 dark:text-gray-100">
                    {t('import.preview.heading')}
                  </h3>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="nocturne-tag-neutral font-medium">
                      {t('import.preview.validCount', { count: preview.validRows.length })}
                    </span>
                    {preview.skippedErrors.length > 0 && (
                      <span className="inline-flex items-center text-[11px] font-medium tracking-wide px-2.5 py-0.5 rounded-md bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300">
                        {t('import.preview.skippedCount', { count: preview.skippedErrors.length })}
                      </span>
                    )}
                  </div>
                </div>

                {preview.skippedErrors.length > 0 && (
                  <div className="rounded-lg border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 p-3 space-y-1">
                    <ul className="list-disc list-inside text-xs text-red-700 dark:text-red-300 space-y-0.5">
                      {preview.skippedErrors.slice(0, PREVIEW_ERROR_LIMIT).map((err, idx) => (
                        <li key={idx}>{err}</li>
                      ))}
                    </ul>
                    {preview.skippedErrors.length > PREVIEW_ERROR_LIMIT && (
                      <p className="text-xs font-medium text-red-700 dark:text-red-300">
                        {t('import.preview.moreErrors', { count: preview.skippedErrors.length - PREVIEW_ERROR_LIMIT })}
                      </p>
                    )}
                  </div>
                )}

                {preview.validRows.length > 0 && (
                  <div className="space-y-2">
                    {preview.validRows.length > PREVIEW_ROW_LIMIT && (
                      <p className="text-xs text-gray-700 dark:text-gray-400">
                        {t('import.preview.showingFirst', {
                          shown: PREVIEW_ROW_LIMIT,
                          total: preview.validRows.length,
                        })}
                      </p>
                    )}
                    <div className="overflow-x-auto rounded-lg border border-gray-200 dark:border-gray-700/60">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-gray-50 dark:bg-gray-900/60 text-gray-700 dark:text-gray-300">
                          <tr>
                            <th scope="col" className="px-3 py-2 font-medium">{t('history.table.date')}</th>
                            <th scope="col" className="px-3 py-2 font-medium">{t('history.table.brand')}</th>
                            <th scope="col" className="px-3 py-2 font-medium">{t('history.table.cost', { currency: homeCurrency })}</th>
                            <th scope="col" className="px-3 py-2 font-medium">{t('history.table.fuel')}</th>
                            <th scope="col" className="px-3 py-2 font-medium">
                              {`${t('history.table.distance')} / ${t('history.table.odometer')}`}
                            </th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-200 dark:divide-gray-700/60 text-gray-800 dark:text-gray-200">
                          {preview.validRows.slice(0, PREVIEW_ROW_LIMIT).map((row) => (
                            <tr key={row.rowNumber}>
                              <td className="px-3 py-2 fuel-numeral whitespace-nowrap">
                                {formatPreviewDate(row.date)}
                              </td>
                              <td className="px-3 py-2">{row.brand}</td>
                              <td className="px-3 py-2 fuel-numeral whitespace-nowrap">
                                {row.currency ? `${row.cost.toFixed(2)} ${row.currency}` : row.cost.toFixed(2)}
                              </td>
                              <td className="px-3 py-2 fuel-numeral whitespace-nowrap">
                                {row.fuelAmountLiters.toFixed(2)}
                              </td>
                              <td className="px-3 py-2 fuel-numeral">
                                <span>{formatPreviewDistance(row.distanceKm)}</span>
                                {row.odometerKm !== undefined && (
                                  <span className="block text-[11px] text-gray-700 dark:text-gray-400">
                                    {`${t('history.table.odometer')}: ${row.odometerKm}`}
                                  </span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleConfirmImport}
                  disabled={!selectedFile || !user || !selectedVehicleId || preview.validRows.length === 0 || isBusy}
                  className="w-full brand-button-primary py-3"
                >
                  {status === 'importing'
                    ? `${t('import.submit.importing')} (${importedCount}/${preview.validRows.length})`
                    : t('import.preview.confirmCta', { count: preview.validRows.length })}
                </button>
              </div>
            )}
          </div>
        )}

        {message && (
          <div role="status" className={`p-4 rounded-xl border text-sm font-medium ${messageClasses}`}>
            {message.text}
          </div>
        )}
      </div>
    </div>
  );
}

export default ImportPage;
