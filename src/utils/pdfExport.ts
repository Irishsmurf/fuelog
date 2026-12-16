import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  aggregateIntervalEfficiency,
  computeLogEfficiencies,
  convertDistance,
  efficiencyForUnit,
  efficiencyUnitLabel,
  type DistanceUnit,
  type EfficiencyUnit,
} from '@fuelog/core';
import { Log } from './types';
import { formatDate } from './formatDate';

export interface PdfExportOptions {
  efficiencyUnit?: EfficiencyUnit;
  distanceUnit?: DistanceUnit;
}

/**
 * Generates and saves a PDF report of the fuel history.
 * @param logs Array of logs to include in the report.
 * @param userName Name of the user (e.g., for the header).
 * @param dateRange Description of the date range (e.g., "01/01/2024 - 31/01/2024").
 * @param vehicleName Optional name of the vehicle being filtered.
 * @param homeCurrency The user's home currency code.
 * @param homeCurrencySymbol The user's home currency symbol.
 * @param options Optional user display unit preferences.
 */
export const exportLogsToPDF = (
  logs: Log[],
  userName: string,
  dateRange: string,
  vehicleName?: string,
  homeCurrency: string = 'EUR',
  homeCurrencySymbol: string = '€',
  options?: PdfExportOptions,
) => {
  const doc = new jsPDF();
  const efficiencyUnit: EfficiencyUnit = options?.efficiencyUnit ?? 'L/100km';
  const distanceUnit: DistanceUnit = options?.distanceUnit ?? 'km';
  const effLabel = efficiencyUnitLabel(efficiencyUnit);

  // --- PDF Styling & Header ---
  const primaryColor = [79, 70, 229]; // indigo-600
  doc.setFontSize(22);
  doc.setTextColor(primaryColor[0], primaryColor[1], primaryColor[2]);
  doc.text('Fuelog History Report', 14, 20);

  doc.setFontSize(10);
  doc.setTextColor(100);
  doc.text(`User: ${userName}`, 14, 30);
  if (vehicleName) doc.text(`Vehicle: ${vehicleName}`, 14, 35);
  doc.text(`Date Range: ${dateRange}`, 14, vehicleName ? 40 : 35);
  doc.text(`Generated on: ${new Date().toLocaleString()}`, 14, vehicleName ? 45 : 40);

  const intervalInputs = logs.map((log) => ({
    id: log.id,
    at: log.timestamp?.toMillis?.() ?? log.timestamp?.toDate?.()?.getTime?.() ?? 0,
    vehicleId: log.vehicleId,
    distanceKm: log.distanceKm,
    fuelAmountLiters: log.fuelAmountLiters,
    fillType: log.fillType,
    missedPrevious: log.missedPrevious,
  }));
  const efficiencyMap = computeLogEfficiencies(intervalInputs);
  const aggregate = aggregateIntervalEfficiency(intervalInputs);

  // --- Summary Section ---
  const totalCost = logs.reduce((sum, log) => sum + (log.cost || 0), 0);
  const totalDistKm = logs.reduce((sum, log) => sum + (log.distanceKm || 0), 0);
  const totalFuel = logs.reduce((sum, log) => sum + (log.fuelAmountLiters || 0), 0);

  doc.setFontSize(12);
  doc.setTextColor(0);
  doc.text('Summary Metrics:', 14, 55);

  doc.setFontSize(10);
  doc.text(`Total Distance: ${convertDistance(totalDistKm, distanceUnit).toFixed(1)} ${distanceUnit}`, 14, 65);
  doc.text(`Total Fuel Added: ${totalFuel.toFixed(2)} Litres`, 80, 65);
  doc.text(`Total Cost (${homeCurrency}): ${homeCurrencySymbol}${totalCost.toFixed(2)}`, 14, 70);

  const avgEffValue = efficiencyForUnit(
    aggregate.totalEffectiveDistanceKm,
    aggregate.totalEffectiveLitres,
    efficiencyUnit,
  );
  const avgEfficiency = avgEffValue !== null ? avgEffValue.toFixed(2) : 'N/A';
  doc.text(`Average Efficiency: ${avgEfficiency} ${effLabel}`, 80, 70);

  // --- Table Generation ---
  const tableHeaders = [[
    'Date',
    'Brand',
    `Cost (${homeCurrency})`,
    'Original Cost',
    `Odo (${distanceUnit})`,
    `Dist (${distanceUnit})`,
    'Fuel (L)',
    effLabel,
  ]];
  const tableData = logs.map(log => {
    const eff = efficiencyMap.get(log.id) ?? null;
    const effValue = eff
      ? efficiencyForUnit(eff.effectiveDistanceKm, eff.effectiveLitres, efficiencyUnit)
      : null;
    const isPartial = log.fillType === 'partial';
    const isMissed =
      (eff === null || effValue === null) &&
      !isPartial &&
      (Boolean(log.missedPrevious) || (log.distanceKm > 0 && log.fuelAmountLiters > 0));
    const effDisplay = effValue !== null
      ? effValue.toFixed(2)
      : isPartial
        ? 'Partial'
        : isMissed
          ? 'Missed'
          : '-';

    return [
      log.timestamp?.toDate() ? formatDate(log.timestamp.toDate()) : 'N/A',
      log.brand || 'Unknown',
      `${homeCurrencySymbol}${log.cost?.toFixed(2)}`,
      log.currency && log.currency !== homeCurrency && log.originalCost != null
        ? `${log.originalCost.toFixed(2)} ${log.currency}`
        : '-',
      log.odometerKm != null ? convertDistance(log.odometerKm, distanceUnit).toFixed(0) : '-',
      log.distanceKm != null ? convertDistance(log.distanceKm, distanceUnit).toFixed(1) : '-',
      log.fuelAmountLiters?.toFixed(2),
      effDisplay,
    ];
  });

  autoTable(doc, {
    startY: 80,
    head: tableHeaders,
    body: tableData,
    headStyles: { fillColor: primaryColor as [number, number, number] },
    alternateRowStyles: { fillColor: [249, 250, 251] }, // gray-50
    margin: { top: 80 },
    didDrawPage: (data) => {
        // Footer (Page number)
        const str = `Page ${doc.getNumberOfPages()}`;
        doc.setFontSize(10);
        const pageSize = doc.internal.pageSize;
        const pageHeight = pageSize.height ? pageSize.height : pageSize.getHeight();
        doc.text(str, data.settings.margin.left, pageHeight - 10);
    }
  });

  // --- Save the PDF ---
  const fileName = `fuelog_report_${new Date().toISOString().split('T')[0]}.pdf`;
  doc.save(fileName);
};
