// src/pages/QuickLogPage.tsx
import { buildCanonicalBrandList, currencySymbolOf, normalizeBrandName, type ParsedQuickFuelEntry } from '@fuelog/core';
import { JSX, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useInRouterContext, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useVehicles } from '../data/vehicleHooks';
import { useLastBrand, useLastOdometerReading, useNextOdometerReading, useRecentBrands } from '../data/logHooks';
import { pickDefaultVehicle } from '../data/vehicles';
import { useOdometerDistance, useQuickLogFields } from '../hooks/useQuickLogFields';
import { useExchangeRate } from '../hooks/useExchangeRate';
import { useLocationPin } from '../hooks/useLocationPin';
import { useReceiptExtraction } from '../hooks/useReceiptExtraction';
import { useQuickLogSubmit } from '../hooks/useQuickLogSubmit';
import ReceiptAISection from '../components/ReceiptAISection';
import QuickParseBar from '../components/quicklog/QuickParseBar';
import VehicleAndBrandFields from '../components/quicklog/VehicleAndBrandFields';
import LocationSection from '../components/quicklog/LocationSection';
import FuelDetailsSection from '../components/quicklog/FuelDetailsSection';
import SaveControls from '../components/quicklog/SaveControls';
import NoVehiclesPrompt, { LoadingVehicles } from '../components/quicklog/NoVehiclesPrompt';
import { COMMON_CURRENCIES } from '../utils/currencyApi';
import type { MessageState } from '../components/quicklog/types';
import type { Vehicle } from '../utils/types';

const NO_VEHICLES: Vehicle[] = [];
const NO_BRANDS: string[] = [];

function QuickLogPageInner({ initialVehicleId }: { initialVehicleId: string }): JSX.Element {
  const { user, profile } = useAuth();
  const { t } = useTranslation();
  const uid = user?.uid;
  const homeCurrency = profile?.homeCurrency || 'EUR';
  const currencySymbol = currencySymbolOf(homeCurrency);

  const [message, setMessage] = useState<MessageState>({ type: '', text: '' });
  const [stationWarning, setStationWarning] = useState<string>('');

  // --- Vehicles: the user's pick, else ?vehicleId=, else the default ---
  const vehiclesQuery = useVehicles(uid);
  const vehicles = vehiclesQuery.data ?? NO_VEHICLES;
  const [pickedVehicleId, setPickedVehicleId] = useState<string>('');
  const [prevInitialVehicleId, setPrevInitialVehicleId] = useState<string>(initialVehicleId);
  if (initialVehicleId !== prevInitialVehicleId) {
    setPrevInitialVehicleId(initialVehicleId);
    setPickedVehicleId('');
  }
  const vehicleId = vehicles.some(v => v.id === pickedVehicleId)
    ? pickedVehicleId
    : vehicles.some(v => v.id === initialVehicleId)
      ? initialVehicleId
      : pickDefaultVehicle(vehicles)?.id ?? '';

  const brandsQuery = useRecentBrands(uid);
  const knownBrands = useMemo(() => {
    const raw = brandsQuery.data ?? NO_BRANDS;
    if (raw.length === 0) return NO_BRANDS;
    const canonical = buildCanonicalBrandList(raw.map((b) => ({ brand: b })))
      .map((c) => c.label)
      .sort((a, b) => a.localeCompare(b));
    return canonical.length > 0 ? canonical : NO_BRANDS;
  }, [brandsQuery.data]);
  const lastBrandQuery = useLastBrand(uid);
  const resolvedLastBrand = useMemo(() => {
    const raw = lastBrandQuery.data?.trim();
    if (!raw) return null;
    const normalizedRaw = normalizeBrandName(raw);
    if (!normalizedRaw) return raw;
    return knownBrands.find((b) => normalizeBrandName(b) === normalizedRaw) ?? raw;
  }, [lastBrandQuery.data, knownBrands]);
  const fields = useQuickLogFields();
  const [suppressAutoDistanceForOdo, setSuppressAutoDistanceForOdo] = useState<string | null>(null);

  // --- Odometer: closest earlier and later readings to derive distance & bracket readings ---
  const odometerQuery = useLastOdometerReading(uid, vehicleId, fields.loggedAtDate);
  const lastOdometerReading = vehicleId ? odometerQuery.data ?? null : null;
  const nextOdometerQuery = useNextOdometerReading(uid, vehicleId, fields.loggedAtDate);
  const nextOdometerReading = vehicleId ? nextOdometerQuery.data ?? null : null;
  useOdometerDistance(fields, lastOdometerReading, {
    suppressAutoDistanceForOdo,
    clearSuppressAutoDistance: () => setSuppressAutoDistanceForOdo(null),
  });
  // Report each failed lookup once (state adjusted during render, not in an effect).
  const [reportedOdometerError, setReportedOdometerError] = useState(0);
  const [reportedNextOdometerError, setReportedNextOdometerError] = useState(0);
  const hasNewLastOdoError = odometerQuery.isError && odometerQuery.errorUpdatedAt !== reportedOdometerError;
  const hasNewNextOdoError = nextOdometerQuery.isError && nextOdometerQuery.errorUpdatedAt !== reportedNextOdometerError;
  if (hasNewLastOdoError || hasNewNextOdoError) {
    if (hasNewLastOdoError) setReportedOdometerError(odometerQuery.errorUpdatedAt);
    if (hasNewNextOdoError) setReportedNextOdometerError(nextOdometerQuery.errorUpdatedAt);
    setMessage({
      type: 'error',
      text: !navigator.onLine
        ? t('quickLog.messages.offline', { defaultValue: 'You are offline. Please check your connection and try again.' })
        : t('quickLog.messages.fetchOdometerError', { defaultValue: 'Failed to load last odometer reading.' }),
    });
  }

  const rate = useExchangeRate({ homeCurrency, rateDate: fields.loggedAtDate, setMessage, t });
  const pin = useLocationPin({ setBrand: fields.setBrand, setStationWarning, t });
  const receipt = useReceiptExtraction({ fields, pin, onCurrencyDetected: rate.setCurrency, setMessage, t });
  const { handleSubmit, isSaving, savingStep } = useQuickLogSubmit({
    user,
    hasVehicles: vehicles.length > 0,
    vehicleId,
    homeCurrency,
    lastOdometerReading,
    nextOdometerReading,
    fields,
    rate,
    pin,
    receipt,
    setMessage,
    setStationWarning,
    t,
  });

  const handleQuickParseApply = (parsed: ParsedQuickFuelEntry): number => {
    let applied = 0;
    if (parsed.cost != null) {
      fields.setCost(parsed.cost.toString());
      applied += 1;
    }
    if (parsed.currency != null && COMMON_CURRENCIES.some((c) => c.code === parsed.currency)) {
      rate.setCurrency(parsed.currency);
      applied += 1;
    }
    if (parsed.fuelAmountLiters != null) {
      fields.setFuelAmountLiters(parsed.fuelAmountLiters.toString());
      applied += 1;
    }
    const odoStr = parsed.odometerKm != null ? Math.round(parsed.odometerKm).toString() : null;
    const distStr = parsed.distanceKm != null ? Number(parsed.distanceKm.toFixed(1)).toString() : null;
    if (odoStr != null && distStr != null && odoStr !== fields.odometerKm) {
      setSuppressAutoDistanceForOdo(odoStr);
    }
    if (odoStr != null) {
      fields.setOdometerKm(odoStr);
      applied += 1;
    }
    if (distStr != null) {
      fields.setDistanceKm(distStr);
      applied += 1;
    }
    if (parsed.brand != null) {
      fields.setBrand(parsed.brand);
      applied += 1;
    }
    if (parsed.fillType != null) {
      fields.setFillType(parsed.fillType);
      applied += 1;
    }
    if (parsed.purpose != null) {
      fields.setPurpose(parsed.purpose);
      applied += 1;
    }
    return applied;
  };

  return (
    <div className="min-h-screen pb-24 pt-6 px-4 relative transition-colors duration-500">
      <div className="container mx-auto max-w-lg relative z-10">
        <div>
          <h2 className="text-2xl font-display font-medium tracking-tight text-gray-900 dark:text-gray-100 mb-6">
            {t('quickLog.title')}
          </h2>

          {!!uid && vehiclesQuery.isPending ? (
            <LoadingVehicles />
          ) : vehicles.length === 0 ? (
            <NoVehiclesPrompt />
          ) : (
            <form onSubmit={handleSubmit} noValidate className="space-y-6">
              <QuickParseBar
                knownBrands={knownBrands}
                homeCurrency={homeCurrency}
                isSaving={isSaving}
                onApply={handleQuickParseApply}
              />

              <VehicleAndBrandFields
                vehicles={vehicles}
                vehicleId={vehicleId}
                onVehicleChange={setPickedVehicleId}
                brand={fields.brand}
                onBrandChange={fields.setBrand}
                knownBrands={knownBrands}
                lastBrand={resolvedLastBrand}
                isSaving={isSaving}
              />

              <ReceiptAISection
                receiptFile={receipt.receiptFile}
                setReceiptFile={receipt.setReceiptFile}
                isExtracting={receipt.isExtracting}
                extractedData={receipt.extractedData}
                setExtractedData={receipt.setExtractedData}
                handleExtractData={receipt.handleExtractData}
                handleConfirmExtraction={receipt.handleConfirmExtraction}
                handleCancelExtraction={receipt.handleCancelExtraction}
              />

              <LocationSection pin={pin} isSaving={isSaving} />

              <FuelDetailsSection
                fields={fields}
                rate={rate}
                homeCurrency={homeCurrency}
                currencySymbol={currencySymbol}
                lastOdometerReading={lastOdometerReading}
                nextOdometerReading={nextOdometerReading}
                isSaving={isSaving}
              />

              <SaveControls
                isSaving={isSaving}
                disabled={isSaving}
                savingStep={savingStep}
                stationWarning={stationWarning}
                message={message}
              />
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

function QuickLogPageRouter(): JSX.Element {
  const [searchParams] = useSearchParams();
  const initialVehicleId = searchParams.get('vehicleId') ?? '';
  return <QuickLogPageInner initialVehicleId={initialVehicleId} />;
}

export default function QuickLogPage(): JSX.Element {
  const inRouter = useInRouterContext();
  if (inRouter) return <QuickLogPageRouter />;
  const standaloneVehicleId =
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('vehicleId') ?? ''
      : '';
  return <QuickLogPageInner initialVehicleId={standaloneVehicleId} />;
}
