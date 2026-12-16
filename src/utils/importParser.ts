import { deriveDistances, distanceFromOdometer, type OdometerEntry } from '@fuelog/core';
import type { TFunction } from 'i18next';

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

  const costIdx = findCol(HEADER_ALIASES.cost);
  const cost =
    costIdx !== -1 ? costIdx : normalized.findIndex((h) => /^cost \([a-z]{3}\)$/.test(h));

  return {
    date: findCol(HEADER_ALIASES.date),
    fuel: findCol(HEADER_ALIASES.fuel),
    cost,
    brand: findCol(HEADER_ALIASES.brand),
    distance: findCol(HEADER_ALIASES.distance),
    odometer: findCol(HEADER_ALIASES.odometer),
    currency: findCol(HEADER_ALIASES.currency),
  };
}

/** Parses a CSV or TSV string into preview rows and skipped row errors without writing to Firestore. */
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

    let explicitDistance: number | undefined;
    if (distanceRaw.trim() !== '') {
      const dist = parseStrictNumber(distanceRaw);
      if (dist === null || dist < 0 || (dist === 0 && odometerKm === undefined)) {
        rowErrors.push({
          rowNumber,
          message: t('import.messages.invalidDistance', { row: rowNumber, value: distanceRaw.trim() }),
        });
        continue;
      }
      if (dist > 0) {
        explicitDistance = dist;
      }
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

  const sortedOdometerCandidates = candidates
    .filter((c) => c.odometerKm !== undefined)
    .sort((a, b) => a.date.getTime() - b.date.getTime() || a.entryId.localeCompare(b.entryId));

  let prevOdometerKm: number | undefined;
  let baselineAnchorId: string | null = null;
  const acceptedOdometerEntries: OdometerEntry[] = [];

  for (const c of sortedOdometerCandidates) {
    const odo = c.odometerKm!;
    if (c.explicitDistance === undefined) {
      if (prevOdometerKm === undefined) {
        baselineAnchorId = c.entryId;
        prevOdometerKm = odo;
        acceptedOdometerEntries.push({ id: c.entryId, at: c.date.getTime(), odometerKm: odo });
        continue;
      }
      if (distanceFromOdometer(odo, prevOdometerKm) === null) {
        // Skipped odometer-only rows are not imported; keep prevOdometerKm at the last accepted reading.
        continue;
      }
      acceptedOdometerEntries.push({ id: c.entryId, at: c.date.getTime(), odometerKm: odo });
      prevOdometerKm = odo;
    } else if (prevOdometerKm === undefined || distanceFromOdometer(odo, prevOdometerKm) !== null) {
      acceptedOdometerEntries.push({ id: c.entryId, at: c.date.getTime(), odometerKm: odo });
      prevOdometerKm = odo;
    }
  }

  const derivedMap =
    acceptedOdometerEntries.length > 0 ? deriveDistances(acceptedOdometerEntries) : new Map<string, number>();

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
