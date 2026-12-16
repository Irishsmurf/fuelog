import { describe, it, expect, vi, beforeEach } from 'vitest';
import { exportLogsToPDF } from './pdfExport';
import { Log } from './types';
import { Timestamp } from 'firebase/firestore';

// Define the mock functions at the top level
const mockSave = vi.fn();
const mockText = vi.fn();
const mockSetFontSize = vi.fn();
const mockSetTextColor = vi.fn();
const mockGetNumberOfPages = vi.fn().mockReturnValue(1);

// Mock jspdf - Use a class for constructor support
vi.mock('jspdf', () => {
  return {
    default: function() {
      return {
        save: mockSave,
        text: mockText,
        setFontSize: mockSetFontSize,
        setTextColor: mockSetTextColor,
        internal: {
          getNumberOfPages: mockGetNumberOfPages,
          pageSize: { height: 297, getWidth: () => 210, getHeight: () => 297 }
        }
      };
    }
  };
});

// Mock jspdf-autotable
vi.mock('jspdf-autotable', () => ({
  default: vi.fn()
}));

import autoTable from 'jspdf-autotable';

describe('pdfExport utility', () => {
  const mockLogs: Log[] = [
    {
      id: '1',
      userId: 'user1',
      timestamp: Timestamp.fromDate(new Date('2024-01-01')),
      brand: 'Circle K',
      cost: 60.00,
      distanceKm: 500,
      fuelAmountLiters: 40,
    }
  ];

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should instantiate jsPDF and call autoTable', () => {
    exportLogsToPDF(mockLogs, 'Test User', 'Jan 2024');

    // Verify autoTable was called
    expect(autoTable).toHaveBeenCalled();

    const autoTableArgs = vi.mocked(autoTable).mock.calls[0][1];
    expect(autoTableArgs?.body).toHaveLength(1);
    
    // Check first row data
    const firstRow = autoTableArgs?.body ? autoTableArgs.body[0] : [];
    expect(firstRow).toContain('Circle K');
    expect(firstRow).toContain('€60.00');
    
    // Check that save was called
    expect(mockSave).toHaveBeenCalled();
  });

  it('uses interval efficiency, aggregateIntervalEfficiency, and user units when options are passed', () => {
    const logs: Log[] = [
      {
        id: 'full2',
        userId: 'user1',
        vehicleId: 'v1',
        timestamp: Timestamp.fromDate(new Date('2024-01-10')),
        brand: 'Maxol',
        cost: 50,
        distanceKm: 160.934, // 100 mi
        fuelAmountLiters: 25,
        fillType: 'full',
      },
      {
        id: 'partial1',
        userId: 'user1',
        vehicleId: 'v1',
        timestamp: Timestamp.fromDate(new Date('2024-01-05')),
        brand: 'Circle K',
        cost: 30,
        distanceKm: 160.934, // 100 mi
        fuelAmountLiters: 15,
        fillType: 'partial',
      },
      {
        id: 'trailing-partial',
        userId: 'user1',
        vehicleId: 'v1',
        timestamp: Timestamp.fromDate(new Date('2024-01-15')),
        brand: 'Esso',
        cost: 20,
        distanceKm: 80.467, // 50 mi (unclosed trailing partial: excluded from aggregate efficiency)
        fuelAmountLiters: 10,
        fillType: 'partial',
      },
    ];

    exportLogsToPDF(logs, 'Test User', 'Jan 2024', 'Car', 'USD', '$', {
      efficiencyUnit: 'km/L',
      distanceUnit: 'mi',
    });

    const autoTableArgs = vi.mocked(autoTable).mock.calls[0][1];
    expect(autoTableArgs?.head).toEqual([
      ['Date', 'Brand', 'Cost (USD)', 'Original Cost', 'Odo (mi)', 'Dist (mi)', 'Fuel (L)', 'km/L'],
    ]);

    const body = autoTableArgs?.body as string[][];
    // Row 0: closing full fill combines partial1 + full2 = 321.868 km / 40 L = 8.05 km/L
    expect(body[0][5]).toBe('100.0');
    expect(body[0][7]).toBe('8.05');
    // Row 1: partial1 shows 'Partial' instead of fake efficiency
    expect(body[1][7]).toBe('Partial');
    // Row 2: trailing unclosed partial shows 'Partial'
    expect(body[2][7]).toBe('Partial');

    // Summary uses converted total distance (250.0 mi) and aggregateIntervalEfficiency (8.05 km/L, excluding trailing partial)
    const textCalls = mockText.mock.calls.map(c => c[0] as string);
    expect(textCalls).toContain('Total Distance: 250.0 mi');
    expect(textCalls).toContain('Average Efficiency: 8.05 km/L');
  });

  it('renders "-" instead of "undefined USD" when a foreign-currency log has no originalCost', () => {
    const logs: Log[] = [
      {
        ...mockLogs[0],
        id: 'foreign-no-orig',
        currency: 'USD',
      },
      {
        ...mockLogs[0],
        id: 'foreign-with-orig',
        currency: 'USD',
        originalCost: 65.4,
      },
    ];

    exportLogsToPDF(logs, 'Test User', 'Jan 2024', undefined, 'EUR', '€');

    const autoTableArgs = vi.mocked(autoTable).mock.calls[0][1];
    const body = autoTableArgs?.body as string[][];
    expect(body[0][3]).toBe('-');
    expect(body[0].join(' ')).not.toContain('undefined');
    expect(body[1][3]).toBe('65.40 USD');
  });

  it('renders "Missed" for tainted closing full fills and "-" for baseline 0 km full fills', () => {
    const logs: Log[] = [
      {
        ...mockLogs[0],
        id: 'tainted-closing-full',
        vehicleId: 'v1',
        timestamp: Timestamp.fromDate(new Date('2024-01-10')),
        distanceKm: 300,
        fuelAmountLiters: 25,
        fillType: 'full',
      },
      {
        ...mockLogs[0],
        id: 'missed-partial',
        vehicleId: 'v1',
        timestamp: Timestamp.fromDate(new Date('2024-01-05')),
        distanceKm: 200,
        fuelAmountLiters: 15,
        fillType: 'partial',
        missedPrevious: true,
      },
      {
        ...mockLogs[0],
        id: 'baseline-full',
        vehicleId: 'v1',
        timestamp: Timestamp.fromDate(new Date('2024-01-01')),
        distanceKm: 0,
        odometerKm: 10000,
        fuelAmountLiters: 40,
        fillType: 'full',
      },
    ];

    exportLogsToPDF(logs, 'Test User', 'Jan 2024', undefined, 'EUR', '€');

    const autoTableArgs = vi.mocked(autoTable).mock.calls[0][1];
    const body = autoTableArgs?.body as string[][];
    expect(body[0][7]).toBe('Missed');
    expect(body[1][7]).toBe('Partial');
    expect(body[2][7]).toBe('-');
  });
});
