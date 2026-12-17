import {
  convertDistance,
  currencySymbolOf,
  formatDistanceValue,
  type DistanceUnit,
  type ExpensePurpose,
  type TaxYearExpenseSummary,
} from '@fuelog/core';

export interface TaxExpensePdfLabels {
  title: string;
  generated: string;
  summaryTotal: string;
  summaryFuel: string;
  summaryMaintenance: string;
  summaryDistance: string;
  summaryEntries: string;
  byPurposeTitle: string;
  mixedCurrencyNotice?: string;
  colDate: string;
  colType: string;
  colPurpose: string;
  colVehicle: string;
  colDetails: string;
  colAmount: string;
  kindFuel: string;
  kindMaintenance: string;
  purposeNames: Record<ExpensePurpose, string>;
}

export interface ExportTaxExpensePdfParams {
  summary: TaxYearExpenseSummary;
  distanceUnit: DistanceUnit;
  labels: TaxExpensePdfLabels;
  filename?: string;
}

interface JsPdfInstanceLike {
  setFontSize: (size: number) => void;
  setTextColor: (r: number, g?: number, b?: number) => void;
  text: (text: string, x: number, y: number) => void;
  save: (filename: string) => void;
  getNumberOfPages?: () => number;
  lastAutoTable?: { finalY?: number };
  internal: {
    getNumberOfPages?: () => number;
    pageSize: { height?: number; getHeight?: () => number };
  };
}

type AutoTableFn = (
  doc: JsPdfInstanceLike,
  options: Record<string, unknown>,
) => void;

function formatCurrencyAmount(amount: number, currencyCode: string): string {
  const normalized = currencyCode.trim().toUpperCase() || 'EUR';
  const symbol = currencySymbolOf(normalized);
  if (symbol === normalized) {
    return `${symbol} ${amount.toFixed(2)}`;
  }
  return `${symbol}${amount.toFixed(2)}`;
}

/**
 * Generates and downloads a multi-section tax & expense PDF report using lazy
 * dynamic imports so `jspdf` and `jspdf-autotable` stay out of page bundles.
 */
export async function exportTaxExpensePdf({
  summary,
  distanceUnit,
  labels,
  filename,
}: ExportTaxExpensePdfParams): Promise<void> {
  const [jspdfModule, autoTableModule] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ]);

  const JsPdfCtor = (jspdfModule.jsPDF ?? jspdfModule.default) as unknown as new () => JsPdfInstanceLike;
  const autoTable = ((autoTableModule as { default?: AutoTableFn }).default ??
    (autoTableModule as { autoTable?: AutoTableFn }).autoTable) as AutoTableFn;

  const doc = new JsPdfCtor();
  const accentColor: [number, number, number] = [93, 82, 148];

  doc.setFontSize(20);
  doc.setTextColor(accentColor[0], accentColor[1], accentColor[2]);
  doc.text(labels.title, 14, 20);

  doc.setFontSize(10);
  doc.setTextColor(100);
  doc.text(labels.generated, 14, 28);

  let yOffset = 35;
  if (summary.mixedCurrencies && labels.mixedCurrencyNotice) {
    doc.setTextColor(160, 80, 0);
    doc.text(labels.mixedCurrencyNotice, 14, yOffset);
    yOffset += 8;
  }

  // KPI summary block
  doc.setFontSize(10);
  doc.setTextColor(30);
  doc.text(
    `${labels.summaryTotal}: ${formatCurrencyAmount(summary.totalCost, summary.homeCurrency)}`,
    14,
    yOffset,
  );
  doc.text(
    `${labels.summaryFuel}: ${formatCurrencyAmount(summary.fuelCost, summary.homeCurrency)}`,
    110,
    yOffset,
  );
  yOffset += 6;
  doc.text(
    `${labels.summaryMaintenance}: ${formatCurrencyAmount(summary.maintenanceCost, summary.homeCurrency)}`,
    14,
    yOffset,
  );
  doc.text(
    `${labels.summaryDistance}: ${formatDistanceValue(summary.totalDistanceKm, distanceUnit, 1)}`,
    110,
    yOffset,
  );
  yOffset += 6;
  doc.text(`${labels.summaryEntries}: ${summary.entryCount}`, 14, yOffset);
  yOffset += 10;

  // Breakdown by trip purpose table
  doc.setFontSize(12);
  doc.setTextColor(20);
  doc.text(labels.byPurposeTitle, 14, yOffset);

  const purposeHeaders = [[
    labels.colPurpose,
    labels.summaryEntries,
    labels.summaryFuel,
    labels.summaryMaintenance,
    labels.summaryDistance,
    labels.summaryTotal,
  ]];
  const purposeRows = summary.byPurpose.map((row) => [
    labels.purposeNames[row.purpose] ?? row.purpose,
    String(row.entryCount),
    formatCurrencyAmount(row.fuelCost, summary.homeCurrency),
    formatCurrencyAmount(row.maintenanceCost, summary.homeCurrency),
    formatDistanceValue(row.distanceKm, distanceUnit, 1),
    formatCurrencyAmount(row.totalCost, summary.homeCurrency),
  ]);

  const drawFooter = (data: { settings?: { margin?: { left?: number } } }) => {
    const pages =
      typeof doc.getNumberOfPages === 'function'
        ? doc.getNumberOfPages()
        : typeof doc.internal?.getNumberOfPages === 'function'
          ? doc.internal.getNumberOfPages()
          : 1;
    const pageSize = doc.internal?.pageSize;
    const pageHeight =
      typeof pageSize?.getHeight === 'function'
        ? pageSize.getHeight()
        : pageSize?.height ?? 297;
    doc.setFontSize(9);
    doc.setTextColor(120);
    doc.text(String(pages), data?.settings?.margin?.left ?? 14, pageHeight - 10);
  };

  autoTable(doc, {
    startY: yOffset + 4,
    head: purposeHeaders,
    body: purposeRows,
    headStyles: { fillColor: accentColor },
    alternateRowStyles: { fillColor: [248, 249, 253] },
    didDrawPage: drawFooter,
  });

  const nextStartY = (doc.lastAutoTable?.finalY ?? yOffset + 35) + 10;

  // Itemised expense entries table
  const entryHeaders = [[
    labels.colDate,
    labels.colType,
    labels.colPurpose,
    labels.colVehicle,
    labels.colDetails,
    labels.summaryDistance,
    labels.colAmount,
  ]];
  const entryRows = summary.entries.map((entry) => {
    const distanceDisplay =
      typeof entry.distanceKm === 'number' && Number.isFinite(entry.distanceKm)
        ? `${convertDistance(entry.distanceKm, distanceUnit).toFixed(1)} ${distanceUnit}`
        : '-';
    const amountText =
      entry.currency &&
      entry.currency !== entry.homeCurrency &&
      entry.originalCost !== undefined
        ? `${formatCurrencyAmount(entry.cost, entry.homeCurrency)} (${formatCurrencyAmount(entry.originalCost, entry.currency)})`
        : formatCurrencyAmount(entry.cost, entry.homeCurrency);

    return [
      entry.dateIso,
      entry.kind === 'fuel' ? labels.kindFuel : labels.kindMaintenance,
      labels.purposeNames[entry.purpose] ?? entry.purpose,
      entry.vehicleName || entry.vehicleId || '-',
      entry.categoryOrBrand || '-',
      distanceDisplay,
      amountText,
    ];
  });

  autoTable(doc, {
    startY: nextStartY,
    head: entryHeaders,
    body: entryRows,
    headStyles: { fillColor: accentColor },
    alternateRowStyles: { fillColor: [248, 249, 253] },
    didDrawPage: drawFooter,
  });

  const resolvedFilename =
    filename ?? `fuelog-expenses-${summary.year ?? 'all'}.pdf`;
  doc.save(resolvedFilename);
}
