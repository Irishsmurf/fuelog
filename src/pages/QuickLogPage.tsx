// src/pages/QuickLogPage.tsx
import { buildCanonicalBrandList, currencySymbolOf, normalizeBrandName, type ParsedQuickFuelEntry } from '@fuelog/core';
import { JSX, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useInRouterContext, useSearchParams } from 'react-router-dom';
import { Fuel, Wrench } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useVehicles } from '../data/vehicleHooks';
import { useLastBrand, useLastOdometerReading, useNextOdometerReading, useRecentBrands } from '../data/logHooks';
import { useAddMaintenanceLog, useMaintenanceLogs } from '../data/maintenanceHooks';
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
import ServiceLogForm, { type ServiceLogPrefill } from '../components/maintenance/ServiceLogForm';
import { COMMON_CURRENCIES } from '../utils/currencyApi';
import type { MessageState } from '../components/quicklog/types';
import type { MaintenanceCategory, MaintenanceLog, Vehicle } from '../utils/types';

type QuickLogMode = 'fuel' | 'service';

const NO_VEHICLES: Vehicle[] = [];
const NO_BRANDS: string[] = [];
const NO_MAINTENANCE_LOGS: MaintenanceLog[] = [];

interface QuickLogPageInnerProps {
  initialVehicleId: string;
  logMode: QuickLogMode;
  onModeChange: (nextMode: QuickLogMode) => void;
  initialCategory?: string;
  initialTitle?: string;
}

function QuickLogPageInner({
  initialVehicleId,
  logMode,
  onModeChange,
  initialCategory,
  initialTitle,
}: QuickLogPageInnerProps): JSX.Element {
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

  // Only load maintenance logs when Service mode is active so Fuel mode makes zero extra queries.
  const maintenanceLogsQuery = useMaintenanceLogs(logMode === 'service' ? uid : undefined);
  const addMaintenanceMutation = useAddMaintenanceLog(uid);

  const serviceLatestOdometerByVehicle = useMemo(() => {
    const map: Record<string, number> = {};
    const record = (id: unknown, odo: unknown) => {
      if (typeof id !== 'string') return;
      const trimmed = id.trim();
      if (!trimmed || typeof odo !== 'number' || !Number.isFinite(odo) || odo < 0) return;
      const prev = map[trimmed];
      if (prev === undefined || odo > prev) {
        map[trimmed] = odo;
      }
    };
    if (vehicleId && lastOdometerReading !== null) {
      record(vehicleId, lastOdometerReading);
    }
    const mLogs = maintenanceLogsQuery.data ?? NO_MAINTENANCE_LOGS;
    for (const ml of mLogs) {
      record(ml.vehicleId, ml.odometerKm);
    }
    return map;
  }, [vehicleId, lastOdometerReading, maintenanceLogsQuery.data]);

  const servicePrefill = useMemo<ServiceLogPrefill | undefined>(() => {
    if (
      initialVehicleId === '' &&
      initialCategory === undefined &&
      initialTitle === undefined
    ) {
      return undefined;
    }
    return {
      ...(initialVehicleId ? { vehicleId: initialVehicleId } : {}),
      ...(initialCategory !== undefined
        ? { category: initialCategory as MaintenanceCategory }
        : {}),
      ...(initialTitle !== undefined ? { title: initialTitle } : {}),
    };
  }, [initialVehicleId, initialCategory, initialTitle]);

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
    <div className="pb-8 relative transition-colors duration-500">
      <div className="container mx-auto max-w-lg relative z-10">
        <div>
          <div
            role="group"
            aria-label={t('quickLog.mode.label')}
            className="nocturne-seg w-full grid grid-cols-2 mb-5"
          >
            <button
              type="button"
              aria-pressed={logMode === 'fuel'}
              onClick={() => onModeChange('fuel')}
              className={`nocturne-seg-opt justify-center py-2 ${
                logMode === 'fuel'
                  ? 'bg-brand-primary/10 text-brand-primary-hover dark:text-brand-primary shadow-[inset_0_0_0_1px_var(--color-brand-primary)] font-semibold'
                  : 'text-gray-600 dark:text-gray-300 hover:bg-gray-900/5 dark:hover:bg-gray-100/5 font-medium'
              }`}
            >
              <Fuel size={15} aria-hidden="true" />
              <span>{t('quickLog.mode.fuel')}</span>
            </button>
            <button
              type="button"
              aria-pressed={logMode === 'service'}
              onClick={() => onModeChange('service')}
              className={`nocturne-seg-opt justify-center py-2 ${
                logMode === 'service'
                  ? 'bg-brand-primary/10 text-brand-primary-hover dark:text-brand-primary shadow-[inset_0_0_0_1px_var(--color-brand-primary)] font-semibold'
                  : 'text-gray-600 dark:text-gray-300 hover:bg-gray-900/5 dark:hover:bg-gray-100/5 font-medium'
              }`}
            >
              <Wrench size={15} aria-hidden="true" />
              <span>{t('quickLog.mode.service')}</span>
            </button>
          </div>

          <h2 className="text-2xl font-display font-medium tracking-tight text-gray-900 dark:text-gray-100 mb-6">
            {logMode === 'service' ? t('quickLog.serviceTitle') : t('quickLog.title')}
          </h2>

          {!!uid && vehiclesQuery.isPending ? (
            <LoadingVehicles />
          ) : vehicles.length === 0 ? (
            <NoVehiclesPrompt />
          ) : logMode === 'service' ? (
            <ServiceLogForm
              mode="inline"
              vehicles={vehicles}
              selectedVehicleId={vehicleId}
              onVehicleChange={setPickedVehicleId}
              prefill={servicePrefill}
              latestOdometerByVehicle={serviceLatestOdometerByVehicle}
              userId={uid}
              onAdd={(record) => addMaintenanceMutation.mutateAsync(record)}
            />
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
  const [searchParams, setSearchParams] = useSearchParams();
  const logMode: QuickLogMode = searchParams.get('type') === 'service' ? 'service' : 'fuel';
  const initialVehicleId = searchParams.get('vehicleId') ?? '';
  const initialCategory = searchParams.get('category') ?? undefined;
  const initialTitle = searchParams.get('title') ?? undefined;

  const handleModeChange = (nextMode: QuickLogMode) => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (nextMode === 'service') {
          next.set('type', 'service');
        } else {
          next.delete('type');
          next.delete('category');
          next.delete('title');
        }
        return next;
      },
      { replace: true },
    );
  };

  return (
    <QuickLogPageInner
      initialVehicleId={initialVehicleId}
      logMode={logMode}
      onModeChange={handleModeChange}
      initialCategory={initialCategory}
      initialTitle={initialTitle}
    />
  );
}

function QuickLogPageStandalone(): JSX.Element {
  const initialParams = useMemo(
    () =>
      typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search)
        : new URLSearchParams(),
    [],
  );
  const [logMode, setLogMode] = useState<QuickLogMode>(() =>
    initialParams.get('type') === 'service' ? 'service' : 'fuel',
  );
  const initialVehicleId = initialParams.get('vehicleId') ?? '';
  const initialCategory =
    logMode === 'service' ? (initialParams.get('category') ?? undefined) : undefined;
  const initialTitle =
    logMode === 'service' ? (initialParams.get('title') ?? undefined) : undefined;

  return (
    <QuickLogPageInner
      initialVehicleId={initialVehicleId}
      logMode={logMode}
      onModeChange={setLogMode}
      initialCategory={initialCategory}
      initialTitle={initialTitle}
    />
  );
}

export default function QuickLogPage(): JSX.Element {
  const inRouter = useInRouterContext();
  if (inRouter) return <QuickLogPageRouter />;
  return <QuickLogPageStandalone />;
}
