import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computeTaxYearExpenseSummary } from '@fuelog/core';
import { exportTaxExpensePdf, type TaxExpensePdfLabels } from '../expenseExport';

const mockSave = vi.fn();
const mockText = vi.fn();
const mockSetFontSize = vi.fn();
const mockSetTextColor = vi.fn();
const mockGetNumberOfPages = vi.fn().mockReturnValue(2);
const mockAutoTable = vi.fn<
  (doc: { lastAutoTable?: { finalY?: number } }, options: { head?: string[][]; body?: string[][] }) => void
>((doc) => {
  doc.lastAutoTable = { finalY: 120 };
});

vi.mock('jspdf', () => ({
  jsPDF: function MockJsPdf() {
    return {
      save: mockSave,
      text: mockText,
      setFontSize: mockSetFontSize,
      setTextColor: mockSetTextColor,
      getNumberOfPages: mockGetNumberOfPages,
      internal: {
        getNumberOfPages: mockGetNumberOfPages,
        pageSize: { height: 297, getHeight: () => 297 },
      },
    };
  },
}));

vi.mock('jspdf-autotable', () => ({
  default: mockAutoTable,
}));

const labels: TaxExpensePdfLabels = {
  title: 'Expense Report 2026',
  generated: 'Generated 17/12/2026',
  summaryTotal: 'Total',
  summaryFuel: 'Fuel',
  summaryMaintenance: 'Maintenance',
  summaryDistance: 'Distance',
  summaryEntries: 'Entries',
  byPurposeTitle: 'By Purpose',
  mixedCurrencyNotice: 'Mixed currencies: EUR, USD',
  colDate: 'Date',
  colType: 'Type',
  colPurpose: 'Purpose',
  colVehicle: 'Vehicle',
  colDetails: 'Details',
  colAmount: 'Amount',
  kindFuel: 'Fuel',
  kindMaintenance: 'Maintenance',
  purposeNames: {
    business: 'Business',
    commute: 'Commute',
    personal: 'Personal',
    untagged: 'Untagged',
  },
};

describe('exportTaxExpensePdf', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('generates multi-section PDF with KPIs, purpose breakdown, converted distances, and saves file', async () => {
    const summary = computeTaxYearExpenseSummary(
      [
        {
          id: 'f1',
          vehicleId: 'v1',
          timestampMs: Date.UTC(2026, 4, 10),
          cost: 60,
          originalCost: 65,
          currency: 'USD',
          homeCurrency: 'EUR',
          purpose: 'business',
          brand: 'Circle K',
          distanceKm: 160.934, // 100.0 mi
          fuelAmountLiters: 35,
        },
      ],
      [
        {
          id: 'm1',
          vehicleId: 'v1',
          timestampMs: Date.UTC(2026, 5, 1),
          cost: 120,
          homeCurrency: 'EUR',
          purpose: 'commute',
          title: 'Tyre Service',
          category: 'tyres',
        },
      ],
      {
        year: 2026,
        homeCurrency: 'EUR',
        vehicleNames: { v1: 'Golf' },
      },
    );

    await exportTaxExpensePdf({
      summary,
      distanceUnit: 'mi',
      labels,
      filename: 'fuelog-expenses-2026.pdf',
    });

    const textLines = mockText.mock.calls.map((c) => c[0] as string);
    expect(textLines).toContain('Expense Report 2026');
    expect(textLines).toContain('Generated 17/12/2026');
    expect(textLines).toContain('Total: €180.00');
    expect(textLines).toContain('Fuel: €60.00');
    expect(textLines).toContain('Maintenance: €120.00');
    expect(textLines).toContain('Distance: 100.0 mi');
    expect(textLines).toContain('Entries: 2');
    expect(textLines).toContain('By Purpose');

    expect(mockAutoTable).toHaveBeenCalledTimes(2);
    const purposeTable = mockAutoTable.mock.calls[0][1] as {
      head: string[][];
      body: string[][];
    };
    expect(purposeTable.head).toEqual([
      ['Purpose', 'Entries', 'Fuel', 'Maintenance', 'Distance', 'Total'],
    ]);
    expect(purposeTable.body).toEqual([
      ['Business', '1', '€60.00', '€0.00', '100.0 mi', '€60.00'],
      ['Commute', '1', '€0.00', '€120.00', '0.0 mi', '€120.00'],
    ]);

    const entriesTable = mockAutoTable.mock.calls[1][1] as {
      head: string[][];
      body: string[][];
    };
    expect(entriesTable.head).toEqual([
      ['Date', 'Type', 'Purpose', 'Vehicle', 'Details', 'Distance', 'Amount'],
    ]);
    expect(entriesTable.body[0]).toEqual([
      '2026-05-10',
      'Fuel',
      'Business',
      'Golf',
      'Circle K',
      '100.0 mi',
      '€60.00 ($65.00)',
    ]);
    expect(entriesTable.body[1]).toEqual([
      '2026-06-01',
      'Maintenance',
      'Commute',
      'Golf',
      'Tyre Service',
      '-',
      '€120.00',
    ]);

    expect(mockSave).toHaveBeenCalledWith('fuelog-expenses-2026.pdf');
  });

  it('draws mixed currency notice when summary.mixedCurrencies is true', async () => {
    const summary = computeTaxYearExpenseSummary(
      [
        {
          id: 'f1',
          vehicleId: 'v1',
          timestampMs: Date.UTC(2026, 2, 1),
          cost: 50,
          homeCurrency: 'EUR',
          purpose: 'business',
        },
        {
          id: 'f2',
          vehicleId: 'v1',
          timestampMs: Date.UTC(2026, 3, 1),
          cost: 60,
          homeCurrency: 'USD',
          purpose: 'business',
        },
      ],
      [],
      { year: 2026, homeCurrency: 'EUR' },
    );

    await exportTaxExpensePdf({
      summary,
      distanceUnit: 'km',
      labels,
    });

    const textLines = mockText.mock.calls.map((c) => c[0] as string);
    expect(textLines).toContain('Mixed currencies: EUR, USD');
    expect(mockSave).toHaveBeenCalledWith('fuelog-expenses-2026.pdf');
  });
});
