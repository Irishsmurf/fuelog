import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Timestamp, writeBatch } from 'firebase/firestore';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';
import { fetchVehicles } from '../../firebase/firestoreService';
import { addVehicle } from '../../data/vehicles';
import type { Vehicle } from '../../utils/types';
import {
  detectDelimiter,
  parseDelimitedRows,
  parseImportContent,
  parseImportDate,
} from '../../utils/importParser';
import ImportPage from '../ImportPage';

const mockT = ((key: string, opts?: Record<string, unknown>) => {
  if (!opts) return key;
  const serialized = Object.entries(opts)
    .filter(([k]) => k !== 'defaultValue')
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
  return serialized ? `${key}:${serialized}` : key;
}) as unknown as TFunction;

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mockT }),
}));

const mockAuthState = vi.hoisted(() => ({
  user: { uid: 'u1', email: 'driver@example.com' } as { uid: string; email: string } | null,
  profile: { homeCurrency: 'EUR' } as { homeCurrency?: string } | null,
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => mockAuthState,
}));

const mockBatchSet = vi.fn();
const mockBatchCommit = vi.fn().mockResolvedValue(undefined);

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  let docCounter = 0;
  return {
    ...actual,
    collection: vi.fn((_db, name: string) => ({ path: name })),
    doc: vi.fn((colOrDb: { path?: string }, ...segments: string[]) => ({
      id: `doc-${++docCounter}`,
      path: segments.length > 0 ? segments.join('/') : `${colOrDb?.path ?? 'col'}/doc-${docCounter}`,
    })),
    writeBatch: vi.fn(() => ({
      set: mockBatchSet,
      commit: mockBatchCommit,
    })),
  };
});

vi.mock('../../firebase/config', () => ({
  db: {},
}));

vi.mock('../../firebase/firestoreService', () => ({
  fetchVehicles: vi.fn(),
  pickDefaultVehicle: (vs: Vehicle[]) => vs.find((v) => v.isDefault) ?? vs[0],
}));

vi.mock('../../data/vehicles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/vehicles')>();
  return {
    ...actual,
    addVehicle: vi.fn(),
  };
});

const vehiclesList: Vehicle[] = [
  {
    id: 'v-alpha',
    userId: 'u1',
    name: 'Alpha',
    make: 'VW',
    model: 'Golf',
    year: '2020',
    fuelType: 'Petrol',
    isDefault: false,
  },
  {
    id: 'v-default',
    userId: 'u1',
    name: 'Daily Polo',
    make: 'VW',
    model: 'Polo',
    year: '2022',
    fuelType: 'Petrol',
    isDefault: true,
  },
];

function renderImportPage() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
  const result = render(
    <QueryClientProvider client={queryClient}>
      <ImportPage />
    </QueryClientProvider>,
  );
  return { queryClient, invalidateSpy, ...result };
}

function uploadFile(name: string, content: string, type = 'text/csv') {
  const input = screen.getByLabelText('import.fields.dataFile') as HTMLInputElement;
  const file = new File([content], name, { type });
  fireEvent.change(input, { target: { files: [file] } });
  return file;
}

describe('ImportPage parsers', () => {
  it('detects tab, comma, and semicolon delimiters outside quotes and strips BOM', () => {
    expect(detectDelimiter('\uFEFF"Date, Time"\tLitres\tCost\n')).toBe('\t');
    expect(detectDelimiter('Date,Litres,Cost,Garage,Distance\n')).toBe(',');
    expect(detectDelimiter('Date;Litres;Cost;Garage;Distance\n')).toBe(';');
  });

  it('parses RFC-4180 quoted fields, escaped quotes, CRLF/LF newlines, and UTF-8 BOM', () => {
    const csv = '\uFEFFDate,Brand,Cost\r\n2026-03-01,"Circle K, ""M50""\nNorth",52.40\r\n2026-03-05,Maxol,48.00\r\n';
    const rows = parseDelimitedRows(csv);
    expect(rows).toEqual([
      ['Date', 'Brand', 'Cost'],
      ['2026-03-01', 'Circle K, "M50"\nNorth', '52.40'],
      ['2026-03-05', 'Maxol', '48.00'],
    ]);
  });

  it('parses YYYY-MM-DD, ISO datetime, space datetime, and DD/MM/YYYY / DD-MM-YYYY while rejecting invalid dates', () => {
    const d1 = parseImportDate('2026-03-15');
    expect(d1?.getFullYear()).toBe(2026);
    expect(d1?.getMonth()).toBe(2);
    expect(d1?.getDate()).toBe(15);

    const d2 = parseImportDate('2026-03-15T14:30');
    expect(d2?.getHours()).toBe(14);
    expect(d2?.getMinutes()).toBe(30);

    const d3 = parseImportDate('2026-03-15 08:45');
    expect(d3?.getHours()).toBe(8);
    expect(d3?.getMinutes()).toBe(45);

    const d4 = parseImportDate('05/04/2026');
    expect(d4?.getFullYear()).toBe(2026);
    expect(d4?.getMonth()).toBe(3);
    expect(d4?.getDate()).toBe(5);

    const d5 = parseImportDate('29-02-2024');
    expect(d5?.getFullYear()).toBe(2024);
    expect(d5?.getMonth()).toBe(1);
    expect(d5?.getDate()).toBe(29);

    expect(parseImportDate('2026-02-29')).toBeNull();
    expect(parseImportDate('31/02/2026')).toBeNull();
    expect(parseImportDate('2026-13-01')).toBeNull();
    expect(parseImportDate('not-a-date')).toBeNull();
    expect(parseImportDate('')).toBeNull();
  });

  it('rejects files missing both distance and odometer columns with missingDistanceOrOdometer', () => {
    const csv = 'Date,Litres,Cost,Brand\n2026-03-01,40,65,Circle K\n';
    expect(() => parseImportContent(csv, mockT)).toThrow('import.messages.missingDistanceOrOdometer');
  });

  it('does not let skipped non-increasing or equal odometer-only rows shift the baseline', () => {
    const csv = [
      'Date,Fuel,Cost,Station,Odometer',
      '2026-03-01,35.0,58.00,Circle K,10000',
      '2026-03-08,38.5,63.00,Maxol,9950',
      '2026-03-10,36.0,60.00,Esso,10000',
      '2026-03-15,40.0,66.00,Applegreen,10450',
    ].join('\n');

    const result = parseImportContent(csv, mockT);
    expect(result.validRows).toHaveLength(2);
    expect(result.validRows[0]).toMatchObject({ rowNumber: 2, distanceKm: 0, odometerKm: 10000 });
    expect(result.validRows[1]).toMatchObject({ rowNumber: 5, distanceKm: 450, odometerKm: 10450 });
    expect(result.skippedErrors).toEqual([
      'import.messages.derivedFromOdometer:row=3',
      'import.messages.derivedFromOdometer:row=4',
    ]);
  });

  it('matches Cost (<CURRENCY>) headers from TSV exports, allows Distance = 0 when paired with Odometer, and prevents out-of-order odometer on explicit-distance rows from corrupting derivation', () => {
    const tsv = [
      'Date\tVehicle\tBrand\tCost (EUR)\tOdometer (Km)\tDistance (km)\tFuel (L)',
      '2026-03-01\tPolo\tCircle K\t58.00\t10000\t0\t35.0',
      '2026-03-05\tPolo\tMaxol\t32.00\t9500\t200\t18.0',
      '2026-03-10\tPolo\tApplegreen\t66.00\t10450\t\t40.0',
    ].join('\n');

    const result = parseImportContent(tsv, mockT);
    expect(result.skippedErrors).toEqual([]);
    expect(result.validRows).toHaveLength(3);
    expect(result.validRows[0]).toMatchObject({
      rowNumber: 2,
      cost: 58,
      odometerKm: 10000,
      distanceKm: 0,
      derivedFromOdometer: false,
    });
    expect(result.validRows[1]).toMatchObject({
      rowNumber: 3,
      cost: 32,
      odometerKm: 9500,
      distanceKm: 200,
      derivedFromOdometer: false,
    });
    expect(result.validRows[2]).toMatchObject({
      rowNumber: 4,
      cost: 66,
      odometerKm: 10450,
      distanceKm: 450,
      derivedFromOdometer: true,
    });
  });
});

describe('ImportPage component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthState.user = { uid: 'u1', email: 'driver@example.com' };
    mockAuthState.profile = { homeCurrency: 'EUR' };
    vi.mocked(fetchVehicles).mockResolvedValue(vehiclesList);
    vi.mocked(addVehicle).mockResolvedValue(undefined);
    mockBatchCommit.mockResolvedValue(undefined);
  });

  it('renders 5-row dry-run preview for comma CSV with quoted brand BEFORE calling writeBatch, then stamps homeCurrency/source/schemaVersion and invalidates logs cache on confirm', async () => {
    mockAuthState.profile = { homeCurrency: 'GBP' };
    const { invalidateSpy } = renderImportPage();

    const vehicleSelect = await screen.findByLabelText('import.fields.targetVehicle') as HTMLSelectElement;
    expect(vehicleSelect.value).toBe('v-default');

    const csv = [
      'Date,Brand,Cost,Fuel (L),Distance (Km),Currency',
      '2026-03-01,"Circle K, M50",60.50,35.20,510,gbp',
      '2026-03-05,Maxol,55.00,32.00,480,',
      '2026-03-10,Applegreen,58.10,34.10,495,EUR',
      '2026-03-15,Shell,62.00,36.00,520,GBP',
      '2026-03-20,Esso,50.00,29.50,430,GBP',
      '2026-03-25,Texaco,64.25,37.00,540,GBP',
    ].join('\n');

    uploadFile('fuel.csv', csv, 'text/csv');

    const preview = await screen.findByTestId('import-preview');
    expect(within(preview).getByText('import.preview.heading')).toBeInTheDocument();
    expect(within(preview).getByText('import.preview.validCount:count=6')).toBeInTheDocument();
    expect(within(preview).getByText('import.preview.showingFirst:shown=5,total=6')).toBeInTheDocument();
    expect(within(preview).getByText('Circle K, M50')).toBeInTheDocument();
    expect(within(preview).getByText('Esso')).toBeInTheDocument();
    expect(within(preview).queryByText('Texaco')).not.toBeInTheDocument();
    expect(within(preview).getByText('history.table.cost:currency=GBP')).toBeInTheDocument();

    // Crucial: dry-run preview must NOT touch Firestore before user confirms.
    expect(writeBatch).not.toHaveBeenCalled();

    const confirmBtn = within(preview).getByRole('button', { name: 'import.preview.confirmCta:count=6' });
    expect(confirmBtn).toBeEnabled();
    fireEvent.click(confirmBtn);

    await waitFor(() => expect(mockBatchCommit).toHaveBeenCalledTimes(1));
    expect(mockBatchSet).toHaveBeenCalledTimes(6);

    const firstWrittenDoc = mockBatchSet.mock.calls[0][1] as Record<string, unknown>;
    expect(firstWrittenDoc).toMatchObject({
      source: 'import',
      schemaVersion: 2,
      userId: 'u1',
      vehicleId: 'v-default',
      brand: 'Circle K, M50',
      cost: 60.5,
      distanceKm: 510,
      fuelAmountLiters: 35.2,
      homeCurrency: 'GBP',
      currency: 'GBP',
    });
    expect(firstWrittenDoc.timestamp).toBeInstanceOf(Timestamp);
    expect('odometerKm' in firstWrittenDoc).toBe(false);
    expect('originalCost' in firstWrittenDoc).toBe(false);

    // Row 2 had empty currency -> optional currency omitted, never undefined.
    const secondWrittenDoc = mockBatchSet.mock.calls[1][1] as Record<string, unknown>;
    expect('currency' in secondWrittenDoc).toBe(false);
    expect('originalCost' in secondWrittenDoc).toBe(false);

    // Row 3 had foreign currency EUR under homeCurrency GBP -> stamps originalCost.
    const thirdWrittenDoc = mockBatchSet.mock.calls[2][1] as Record<string, unknown>;
    expect(thirdWrittenDoc).toMatchObject({
      brand: 'Applegreen',
      cost: 58.1,
      currency: 'EUR',
      homeCurrency: 'GBP',
      originalCost: 58.1,
    });

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['logs', 'u1'] });
    expect(await screen.findByRole('status')).toHaveTextContent('import.messages.success:count=6');
  });

  it('imports legacy TSV files with DD/MM/YYYY dates and original headers', async () => {
    renderImportPage();
    await screen.findByLabelText('import.fields.targetVehicle');

    const tsv = [
      'Date\tLitres\tTotal Cost\tGarage\tDistance since fueled',
      '15/02/2026\t40.5\t68.85\tCircle K\t560',
      '28/02/2026\t38.0\t64.60\t\t512',
    ].join('\r\n');

    uploadFile('legacy.tsv', tsv, 'text/tab-separated-values');

    const preview = await screen.findByTestId('import-preview');
    expect(within(preview).getByText('import.preview.validCount:count=2')).toBeInTheDocument();
    expect(within(preview).getByText('2026-02-15')).toBeInTheDocument();
    expect(within(preview).getByText('Circle K')).toBeInTheDocument();
    expect(within(preview).getByText('Unknown')).toBeInTheDocument();

    fireEvent.click(within(preview).getByRole('button', { name: 'import.preview.confirmCta:count=2' }));
    await waitFor(() => expect(mockBatchCommit).toHaveBeenCalledTimes(1));

    const firstDoc = mockBatchSet.mock.calls[0][1] as {
      timestamp: Timestamp;
      brand: string;
      distanceKm: number;
      homeCurrency: string;
    };
    const d = firstDoc.timestamp.toDate();
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(1);
    expect(d.getDate()).toBe(15);
    expect(firstDoc.brand).toBe('Circle K');
    expect(firstDoc.distanceKm).toBe(560);
    expect(firstDoc.homeCurrency).toBe('EUR');
  });

  it('derives distances for rows 1+ via deriveDistances on odometer-only CSVs (with baseline distanceKm = 0)', async () => {
    renderImportPage();
    await screen.findByLabelText('import.fields.targetVehicle');

    // Includes reverse-chronological ordering check: 2026-03-01 (10000) is earliest anchor,
    // 2026-03-08 (10450 -> 450 km), 2026-03-15 (10925 -> 475 km).
    const csv = [
      'Date,Fuel,Cost,Station,Odometer',
      '2026-03-01,35.0,58.00,Circle K,10000',
      '2026-03-15,40.0,66.00,Applegreen,10925',
      '2026-03-08,38.5,63.00,Maxol,10450',
    ].join('\n');

    uploadFile('odo.csv', csv, 'text/csv');

    const preview = await screen.findByTestId('import-preview');
    expect(within(preview).getByText('import.preview.validCount:count=3')).toBeInTheDocument();
    expect(within(preview).getByText('history.table.odometer: 10000')).toBeInTheDocument();
    expect(within(preview).getByText('history.table.odometer: 10925')).toBeInTheDocument();
    expect(within(preview).getByText('history.table.odometer: 10450')).toBeInTheDocument();
    expect(within(preview).getByText('475')).toBeInTheDocument();
    expect(within(preview).getByText('450')).toBeInTheDocument();
    expect(within(preview).queryByText(/derivedFromOdometer/)).not.toBeInTheDocument();

    fireEvent.click(within(preview).getByRole('button', { name: 'import.preview.confirmCta:count=3' }));
    await waitFor(() => expect(mockBatchCommit).toHaveBeenCalledTimes(1));
    expect(mockBatchSet).toHaveBeenCalledTimes(3);

    const writtenDocs = mockBatchSet.mock.calls.map((c) => c[1] as Record<string, unknown>);
    expect(writtenDocs[0]).toMatchObject({ distanceKm: 0, odometerKm: 10000, brand: 'Circle K' });
    expect(writtenDocs[1]).toMatchObject({ distanceKm: 475, odometerKm: 10925, brand: 'Applegreen' });
    expect(writtenDocs[2]).toMatchObject({ distanceKm: 450, odometerKm: 10450, brand: 'Maxol' });
  });

  it('renders inline AddVehicleForm when user has 0 vehicles and transitions smoothly into upload UI after adding', async () => {
    const createdVehicle: Vehicle = {
      id: 'v-new',
      userId: 'u1',
      name: 'My Civic',
      make: 'Honda',
      model: 'Civic',
      year: '2021',
      fuelType: 'Hybrid',
      isDefault: true,
    };

    vi.mocked(fetchVehicles)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([createdVehicle]);

    renderImportPage();

    expect(await screen.findByText('import.noVehicles.addInline')).toBeInTheDocument();
    expect(screen.getByText('quickLog.noVehicles.title')).toBeInTheDocument();
    expect(screen.queryByLabelText('import.fields.dataFile')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('profile.vehicleForm.nickname'), { target: { value: 'My Civic' } });
    fireEvent.change(screen.getByLabelText('profile.vehicleForm.make'), { target: { value: 'Honda' } });
    fireEvent.change(screen.getByLabelText('profile.vehicleForm.model'), { target: { value: 'Civic' } });
    fireEvent.change(screen.getByLabelText('profile.vehicleForm.fuelType'), { target: { value: 'Hybrid' } });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'profile.vehicleForm.register' }));
    });

    await waitFor(() => {
      expect(addVehicle).toHaveBeenCalledWith(
        'u1',
        expect.objectContaining({
          name: 'My Civic',
          make: 'Honda',
          model: 'Civic',
          fuelType: 'Hybrid',
          isDefault: true,
        }),
        [],
      );
    });

    const select = await screen.findByLabelText('import.fields.targetVehicle') as HTMLSelectElement;
    expect(select.value).toBe('v-new');
    expect(screen.getByLabelText('import.fields.dataFile')).toBeInTheDocument();
  });

  it('reports malformed rows cleanly in preview while keeping valid rows importable, and disables confirm when 0 valid rows remain', async () => {
    renderImportPage();
    await screen.findByLabelText('import.fields.targetVehicle');

    // 2 valid rows + 6 malformed rows -> shows 5 error lines + "+1 more" indicator.
    const mixedCsv = [
      'Date,Litres,Cost,Brand,Distance',
      '2026-03-01,35,55,Circle K,450',
      '2026-02-30,30,50,Maxol,400', // invalid date
      '2026-03-02,0,50,Maxol,400', // invalid litres
      '2026-03-03,30,-10,Maxol,400', // invalid cost
      '2026-03-04,30,50,Maxol,abc', // invalid distance
      '2026-03-05,30', // insufficient columns
      'bad-date,30,50,Maxol,400', // invalid date (6th error)
      '2026-03-10,40,66,Shell,520',
    ].join('\n');

    uploadFile('mixed.csv', mixedCsv, 'text/csv');

    const preview = await screen.findByTestId('import-preview');
    expect(within(preview).getByText('import.preview.validCount:count=2')).toBeInTheDocument();
    expect(within(preview).getByText('import.preview.skippedCount:count=6')).toBeInTheDocument();
    expect(within(preview).getByText('import.preview.moreErrors:count=1')).toBeInTheDocument();
    expect(within(preview).getByText('import.messages.invalidDate:row=3,value=2026-02-30')).toBeInTheDocument();
    expect(within(preview).queryByText('import.messages.invalidDate:row=8,value=bad-date')).not.toBeInTheDocument();

    const confirmBtn = within(preview).getByRole('button', { name: 'import.preview.confirmCta:count=2' });
    expect(confirmBtn).toBeEnabled();
    fireEvent.click(confirmBtn);

    await waitFor(() => expect(mockBatchCommit).toHaveBeenCalledTimes(1));
    expect(mockBatchSet).toHaveBeenCalledTimes(2);
    expect(await screen.findByRole('status')).toHaveTextContent('import.messages.skippedNotice:imported=2,skipped=6');

    // Now test 0 valid rows -> confirm button disabled and writeBatch not called again.
    vi.clearAllMocks();
    const allBadCsv = [
      'Date,Litres,Cost,Brand,Distance',
      '2026-02-30,30,50,Maxol,400',
      '2026-03-02,-5,50,Maxol,400',
    ].join('\n');

    uploadFile('all-bad.csv', allBadCsv, 'text/csv');

    const badPreview = await screen.findByTestId('import-preview');
    expect(within(badPreview).getByText('import.preview.validCount:count=0')).toBeInTheDocument();
    expect(within(badPreview).getByText('import.preview.skippedCount:count=2')).toBeInTheDocument();
    expect(within(badPreview).getByRole('button', { name: 'import.preview.confirmCta:count=0' })).toBeDisabled();
    expect(writeBatch).not.toHaveBeenCalled();
  });

  it('reports non-increasing odometer rows via derivedFromOdometer and skips them in preview without advancing baseline', async () => {
    renderImportPage();
    await screen.findByLabelText('import.fields.targetVehicle');

    const csv = [
      'Date,Fuel,Cost,Station,Odometer',
      '2026-03-01,35.0,58.00,Circle K,10000',
      '2026-03-08,38.5,63.00,Maxol,9950',
      '2026-03-10,36.0,60.00,Esso,10000',
      '2026-03-15,40.0,66.00,Applegreen,10450',
    ].join('\n');

    uploadFile('odo-bad.csv', csv, 'text/csv');

    const preview = await screen.findByTestId('import-preview');
    expect(within(preview).getByText('import.preview.validCount:count=2')).toBeInTheDocument();
    expect(within(preview).getByText('import.preview.skippedCount:count=2')).toBeInTheDocument();
    expect(within(preview).getByText('import.messages.derivedFromOdometer:row=3')).toBeInTheDocument();
    expect(within(preview).getByText('import.messages.derivedFromOdometer:row=4')).toBeInTheDocument();
    expect(within(preview).getByText('450')).toBeInTheDocument();
    expect(within(preview).queryByText('500')).not.toBeInTheDocument();
  });

  it('chunks Firestore batch writes at 499 documents per commit for large imports', async () => {
    renderImportPage();
    await screen.findByLabelText('import.fields.targetVehicle');

    const rows = ['Date,Litres,Cost,Brand,Distance'];
    for (let i = 0; i < 505; i++) {
      rows.push(`2026-01-01,30,50,Circle K,${400 + i}`);
    }
    uploadFile('large.csv', rows.join('\n'), 'text/csv');

    const preview = await screen.findByTestId('import-preview');
    expect(within(preview).getByText('import.preview.validCount:count=505')).toBeInTheDocument();

    fireEvent.click(within(preview).getByRole('button', { name: 'import.preview.confirmCta:count=505' }));
    await waitFor(() => expect(mockBatchCommit).toHaveBeenCalledTimes(2));
    expect(writeBatch).toHaveBeenCalledTimes(2);
    expect(mockBatchSet).toHaveBeenCalledTimes(505);
  });
});
