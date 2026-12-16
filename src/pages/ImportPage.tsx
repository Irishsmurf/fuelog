// src/pages/ImportPage.tsx
import { CURRENT_SCHEMA_VERSION, deriveDistances, type OdometerEntry } from '@fuelog/core';
import type { TFunction } from 'i18next';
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
import type { Vehicle } from '../utils/types';

type ImportStatus = 'idle' | 'reading' | 'parsing' | 'importing' | 'success' | 'error';

interface ImportMessage {
  type: 'info' | 'success' | 'error';
  text: string;
}

export interface ParsedImportRow {
  rowNumber: number;
  date: Date;
  brand: string;
  cost: number;
  fuelAmountLiters: number;
  distanceKm: number;
  odometerKm?: number;
  currency?: string;
  derivedFromOdometer: boolean;
}

export interface ImportPreview {
  validRows: ParsedImportRow[];
  skippedErrors: string[];
}

interface RawRow {
  rowNumber: number;
  cells: string[];
}

interface ColumnIndices {
  date: number;
  fuel: number;
  cost: number;
  brand: number;
  distance: number;
  odometer: number;
  currency: number;
}

const NO_VEHICLES: Vehicle[] = [];
const BATCH_SIZE = 499;
const PREVIEW_ROW_LIMIT = 5;
const PREVIEW_ERROR_LIMIT = 5;

const HEADER_ALIASES = {
  date: ['date', 'timestamp', 'fill date'],
  fuel: ['litres', 'liters', 'fuel', 'fuel amount', 'fuel (l)', 'volume'],
  cost: ['total cost', 'cost', 'amount', 'price', 'total'],
  brand: ['garage', 'brand', 'station', 'filling station'],
  distance: ['distance since fueled', 'distance', 'distance (km)', 'distance km', 'trip', 'km'],
  odometer: ['odometer', 'odometer (km)', 'odometer km'],
  currency: ['currency'],
} as const;

/** Strips a leading UTF-8 BOM if present. */
function stripBom(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

/** Detects the column delimiter (`\t`, `,`, or `;`) from the unquoted header line. */
// eslint-disable-next-line react-refresh/only-export-components
export function detectDelimiter(rawText: string): string {
  const text = stripBom(rawText);
  let inQuotes = false;
  let tabs = 0;
  let commas = 0;
  let semicolons = 0;
  let seenNonWhitespace = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      seenNonWhitespace = true;
      if (inQuotes && text[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }
    if (!inQuotes && (ch === '\r' || ch === '\n')) {
      if (seenNonWhitespace) break;
      continue;
    }
    if (ch.trim() !== '') seenNonWhitespace = true;
    if (!inQuotes) {
      if (ch === '\t') tabs++;
      else if (ch === ',') commas++;
      else if (ch === ';') semicolons++;
    }
  }

  if (tabs > 0 && tabs >= commas && tabs >= semicolons) return '\t';
  if (commas > 0 && commas >= semicolons) return ',';
  if (semicolons > 0) return ';';
  return ',';
}

function parseDelimitedRowsInternal(rawText: string, delimiter?: string): RawRow[] {
  const text = stripBom(rawText);
  const sep = delimiter ?? detectDelimiter(text);
  const rows: RawRow[] = [];

  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;
  let fieldStarted = false;
  let lineNumber = 1;
  let rowStartLine = 1;

  const pushRow = () => {
    currentRow.push(currentField);
    if (currentRow.some((cell) => cell.trim() !== '')) {
      rows.push({ rowNumber: rowStartLine, cells: currentRow });
    }
    currentRow = [];
    currentField = '';
    fieldStarted = false;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === '\r') {
          if (text[i + 1] === '\n') i++;
          lineNumber++;
          currentField += '\n';
        } else if (ch === '\n') {
          lineNumber++;
          currentField += '\n';
        } else {
          currentField += ch;
        }
      }
      continue;
    }

    if (!fieldStarted && ch === '"') {
      inQuotes = true;
      fieldStarted = true;
      continue;
    }

    if (ch === sep) {
      currentRow.push(currentField);
      currentField = '';
      fieldStarted = false;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      pushRow();
      lineNumber++;
      rowStartLine = lineNumber;
      continue;
    }

    currentField += ch;
    fieldStarted = true;
  }

  if (fieldStarted || currentRow.length > 0 || currentField !== '') {
    pushRow();
  }

  return rows;
}

/** RFC-4180 CSV/TSV parser supporting quoted fields, escaped quotes, CRLF/LF, and BOM. */
// eslint-disable-next-line react-refresh/only-export-components
export function parseDelimitedRows(rawText: string, delimiter?: string): string[][] {
  return parseDelimitedRowsInternal(rawText, delimiter).map((r) => r.cells);
}

function isValidCalendarDate(year: number, monthIndex: number, day: number): boolean {
  if (monthIndex < 0 || monthIndex > 11 || day < 1 || day > 31) return false;
  const d = new Date(year, monthIndex, day, 0, 0, 0, 0);
  return d.getFullYear() === year && d.getMonth() === monthIndex && d.getDate() === day;
}

function buildLocalDate(
  year: number,
  monthIndex: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
): Date | null {
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;
  if (!isValidCalendarDate(year, monthIndex, day)) return null;
  const d = new Date(year, monthIndex, day, hour, minute, second, 0);
  if (d.getHours() !== hour || d.getMinutes() !== minute || d.getSeconds() !== second) return null;
  return d;
}

/**
 * Parses `YYYY-MM-DD`, `YYYY-MM-DDTHH:mm` / `YYYY-MM-DD HH:mm` (with optional seconds/offset),
 * and `DD/MM/YYYY` / `DD-MM-YYYY`, validating real calendar dates.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function parseImportDate(raw: string): Date | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const isoDateOnly = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (isoDateOnly) {
    return buildLocalDate(
      Number(isoDateOnly[1]),
      Number(isoDateOnly[2]) - 1,
      Number(isoDateOnly[3]),
    );
  }

  const isoDateTime = trimmed.match(
    /^(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/,
  );
  if (isoDateTime) {
    const year = Number(isoDateTime[1]);
    const monthIndex = Number(isoDateTime[2]) - 1;
    const day = Number(isoDateTime[3]);
    const hour = Number(isoDateTime[4]);
    const minute = Number(isoDateTime[5]);
    const second = isoDateTime[6] ? Number(isoDateTime[6]) : 0;
    const tz = isoDateTime[7];

    if (!tz) {
      return buildLocalDate(year, monthIndex, day, hour, minute, second);
    }

    if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;
    if (!isValidCalendarDate(year, monthIndex, day)) return null;

    let offsetMinutes = 0;
    if (tz !== 'Z') {
      const sign = tz.startsWith('-') ? -1 : 1;
      const digits = tz.slice(1).replace(':', '');
      const tzHours = Number(digits.slice(0, 2));
      const tzMins = Number(digits.slice(2, 4));
      if (tzHours > 23 || tzMins > 59) return null;
      offsetMinutes = sign * (tzHours * 60 + tzMins);
    }

    const utcMs = Date.UTC(year, monthIndex, day, hour, minute, second) - offsetMinutes * 60_000;
    return new Date(utcMs);
  }

  const dmy = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (dmy) {
    return buildLocalDate(
      Number(dmy[3]),
      Number(dmy[2]) - 1,
      Number(dmy[1]),
      dmy[4] ? Number(dmy[4]) : 0,
      dmy[5] ? Number(dmy[5]) : 0,
      dmy[6] ? Number(dmy[6]) : 0,
    );
  }

  return null;
}

function parseStrictNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function resolveColumns(headers: string[]): ColumnIndices {
  const normalized = headers.map((h) => h.trim().toLowerCase().replace(/\s+/g, ' '));
  const findCol = (aliases: readonly string[]): number => {
    for (const alias of aliases) {
      const idx = normalized.indexOf(alias);
      if (idx !== -1) return idx;
    }
    return -1;
  };

  return {
    date: findCol(HEADER_ALIASES.date),
    fuel: findCol(HEADER_ALIASES.fuel),
    cost: findCol(HEADER_ALIASES.cost),
    brand: findCol(HEADER_ALIASES.brand),
    distance: findCol(HEADER_ALIASES.distance),
    odometer: findCol(HEADER_ALIASES.odometer),
    currency: findCol(HEADER_ALIASES.currency),
  };
}

interface CandidateRow {
  entryId: string;
  rowNumber: number;
  date: Date;
  brand: string;
  cost: number;
  fuelAmountLiters: number;
  explicitDistance?: number;
  odometerKm?: number;
  currency?: string;
}

interface RowError {
  rowNumber: number;
  message: string;
}

/** Parses a CSV or TSV string into preview rows and skipped row errors without writing to Firestore. */
// eslint-disable-next-line react-refresh/only-export-components
export function parseImportContent(content: string, t: TFunction): ImportPreview {
  const rows = parseDelimitedRowsInternal(content);
  if (rows.length < 2) {
    throw new Error(t('import.messages.minRows'));
  }

  const cols = resolveColumns(rows[0].cells);
  if (cols.date === -1) {
    throw new Error(t('import.messages.missingHeader', { header: t('history.table.date') }));
  }
  if (cols.fuel === -1) {
    throw new Error(t('import.messages.missingHeader', { header: t('history.table.fuel') }));
  }
  if (cols.cost === -1) {
    throw new Error(t('import.messages.missingHeader', { header: t('quickLog.fields.totalCost') }));
  }
  if (cols.distance === -1 && cols.odometer === -1) {
    throw new Error(t('import.messages.missingDistanceOrOdometer'));
  }

  const requiredDistanceIdx =
    cols.distance !== -1 && cols.odometer !== -1
      ? Math.min(cols.distance, cols.odometer)
      : Math.max(cols.distance, cols.odometer);
  const maxRequiredIndex = Math.max(cols.date, cols.fuel, cols.cost, requiredDistanceIdx);

  const candidates: CandidateRow[] = [];
  const rowErrors: RowError[] = [];

  for (let i = 1; i < rows.length; i++) {
    const { rowNumber, cells } = rows[i];
    if (cells.length <= maxRequiredIndex) {
      rowErrors.push({
        rowNumber,
        message: t('import.messages.insufficientColumns', { row: rowNumber }),
      });
      continue;
    }

    const dateRaw = cells[cols.date] ?? '';
    const fuelRaw = cells[cols.fuel] ?? '';
    const costRaw = cells[cols.cost] ?? '';
    const brandRaw = cols.brand !== -1 ? (cells[cols.brand] ?? '') : '';
    const distanceRaw = cols.distance !== -1 ? (cells[cols.distance] ?? '') : '';
    const odometerRaw = cols.odometer !== -1 ? (cells[cols.odometer] ?? '') : '';
    const currencyRaw = cols.currency !== -1 ? (cells[cols.currency] ?? '') : '';

    const parsedDate = parseImportDate(dateRaw);
    if (!parsedDate) {
      rowErrors.push({
        rowNumber,
        message: t('import.messages.invalidDate', { row: rowNumber, value: dateRaw.trim() }),
      });
      continue;
    }

    const fuelAmountLiters = parseStrictNumber(fuelRaw);
    if (fuelAmountLiters === null || fuelAmountLiters <= 0) {
      rowErrors.push({
        rowNumber,
        message: t('import.messages.invalidLitres', { row: rowNumber, value: fuelRaw.trim() }),
      });
      continue;
    }

    const cost = parseStrictNumber(costRaw);
    if (cost === null || cost <= 0) {
      rowErrors.push({
        rowNumber,
        message: t('import.messages.invalidCost', { row: rowNumber, value: costRaw.trim() }),
      });
      continue;
    }

    let explicitDistance: number | undefined;
    if (distanceRaw.trim() !== '') {
      const dist = parseStrictNumber(distanceRaw);
      if (dist === null || dist <= 0) {
        rowErrors.push({
          rowNumber,
          message: t('import.messages.invalidDistance', { row: rowNumber, value: distanceRaw.trim() }),
        });
        continue;
      }
      explicitDistance = dist;
    }

    let odometerKm: number | undefined;
    if (odometerRaw.trim() !== '') {
      const odo = parseStrictNumber(odometerRaw);
      if (odo === null || odo < 0) {
        rowErrors.push({
          rowNumber,
          message: t('import.messages.invalidDistance', { row: rowNumber, value: odometerRaw.trim() }),
        });
        continue;
      }
      odometerKm = odo;
    }

    if (explicitDistance === undefined && odometerKm === undefined) {
      rowErrors.push({
        rowNumber,
        message: t('import.messages.invalidDistance', {
          row: rowNumber,
          value: (distanceRaw || odometerRaw).trim(),
        }),
      });
      continue;
    }

    const trimmedCurrency = currencyRaw.trim();
    const candidate: CandidateRow = {
      entryId: `row-${String(rowNumber).padStart(6, '0')}`,
      rowNumber,
      date: parsedDate,
      brand: brandRaw.trim() || 'Unknown',
      cost,
      fuelAmountLiters,
    };
    if (explicitDistance !== undefined) candidate.explicitDistance = explicitDistance;
    if (odometerKm !== undefined) candidate.odometerKm = odometerKm;
    if (trimmedCurrency !== '') candidate.currency = trimmedCurrency.toUpperCase();
    candidates.push(candidate);
  }

  const odometerEntries: OdometerEntry[] = candidates
    .filter((c) => c.odometerKm !== undefined)
    .map((c) => ({
      id: c.entryId,
      at: c.date.getTime(),
      odometerKm: c.odometerKm,
    }));

  const derivedMap = odometerEntries.length > 0 ? deriveDistances(odometerEntries) : new Map<string, number>();
  let baselineAnchorId: string | null = null;
  if (odometerEntries.length > 0) {
    const earliest = [...odometerEntries].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))[0];
    baselineAnchorId = earliest.id;
  }

  const validRows: ParsedImportRow[] = [];
  for (const c of candidates) {
    if (c.explicitDistance !== undefined) {
      const row: ParsedImportRow = {
        rowNumber: c.rowNumber,
        date: c.date,
        brand: c.brand,
        cost: c.cost,
        fuelAmountLiters: c.fuelAmountLiters,
        distanceKm: c.explicitDistance,
        derivedFromOdometer: false,
      };
      if (c.odometerKm !== undefined) row.odometerKm = c.odometerKm;
      if (c.currency !== undefined) row.currency = c.currency;
      validRows.push(row);
      continue;
    }

    const derived = derivedMap.get(c.entryId);
    if (derived !== undefined) {
      const row: ParsedImportRow = {
        rowNumber: c.rowNumber,
        date: c.date,
        brand: c.brand,
        cost: c.cost,
        fuelAmountLiters: c.fuelAmountLiters,
        distanceKm: derived,
        odometerKm: c.odometerKm,
        derivedFromOdometer: true,
      };
      if (c.currency !== undefined) row.currency = c.currency;
      validRows.push(row);
      continue;
    }

    if (c.entryId === baselineAnchorId) {
      const row: ParsedImportRow = {
        rowNumber: c.rowNumber,
        date: c.date,
        brand: c.brand,
        cost: c.cost,
        fuelAmountLiters: c.fuelAmountLiters,
        distanceKm: 0,
        odometerKm: c.odometerKm,
        derivedFromOdometer: false,
      };
      if (c.currency !== undefined) row.currency = c.currency;
      validRows.push(row);
      continue;
    }

    rowErrors.push({
      rowNumber: c.rowNumber,
      message: t('import.messages.derivedFromOdometer', { row: c.rowNumber }),
    });
  }

  rowErrors.sort((a, b) => a.rowNumber - b.rowNumber);
  return {
    validRows,
    skippedErrors: rowErrors.map((e) => e.message),
  };
}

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
          if (row.currency !== undefined) logData.currency = row.currency;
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
                            <th className="px-3 py-2 font-medium">{t('history.table.date')}</th>
                            <th className="px-3 py-2 font-medium">{t('history.table.brand')}</th>
                            <th className="px-3 py-2 font-medium">{t('history.table.cost', { currency: homeCurrency })}</th>
                            <th className="px-3 py-2 font-medium">{t('history.table.fuel')}</th>
                            <th className="px-3 py-2 font-medium">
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
