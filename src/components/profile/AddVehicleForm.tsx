// The "add new vehicle" form. The parent saves; the form resets on success.
import { ChangeEvent, FormEvent, JSX, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, PlusCircle, RefreshCw } from 'lucide-react';
import type { NewVehicleInput } from '../../data/vehicles';
import StatusBanner, { type StatusMessage } from './StatusBanner';

const emptyForm = (defaultIsDefault = false): NewVehicleInput => ({
  name: '', make: '', model: '', year: new Date().getFullYear().toString(), fuelType: 'Petrol', isDefault: defaultIsDefault,
});

interface Props {
  /** Saves the vehicle; resolves true on success (the form then clears). */
  onAdd: (input: NewVehicleInput) => Promise<boolean>;
  isSaving: boolean;
  message: StatusMessage | null;
  title?: string;
  hideDefaultToggle?: boolean;
  defaultIsDefault?: boolean;
}

export default function AddVehicleForm({
  onAdd,
  isSaving,
  message,
  title,
  hideDefaultToggle = false,
  defaultIsDefault = false,
}: Props): JSX.Element {
  const { t } = useTranslation();
  const fieldId = useId();
  const [formData, setFormData] = useState<NewVehicleInput>(() => emptyForm(defaultIsDefault));

  const handleInputChange = (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const { name, value, type } = e.target;
    const val = type === 'checkbox' ? (e.target as HTMLInputElement).checked : value;
    setFormData(prev => ({ ...prev, [name]: val }));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (await onAdd(formData)) setFormData(emptyForm(defaultIsDefault));
  };

  return (
    <div className="nocturne-card rounded-2xl p-6 sm:p-8">
      <div className="flex items-center space-x-3 mb-8">
        <div className="bg-brand-primary/10 p-2 rounded-lg text-brand-primary">
          <PlusCircle size={20} />
        </div>
        <h3 className="text-xl font-medium tracking-tight">{title ?? t('profile.addNewVehicle')}</h3>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
          <div className="sm:col-span-2">
            <label htmlFor={`${fieldId}-name`} className="block nocturne-label uppercase tracking-wider">{t('profile.vehicleForm.nickname')}</label>
            <input id={`${fieldId}-name`} type="text" name="name" value={formData.name} onChange={handleInputChange} required placeholder={t('profile.vehicleForm.nicknamePlaceholder')} className="nocturne-input" />
          </div>
          <div>
            <label htmlFor={`${fieldId}-make`} className="block nocturne-label uppercase tracking-wider">{t('profile.vehicleForm.make')}</label>
            <input id={`${fieldId}-make`} type="text" name="make" value={formData.make} onChange={handleInputChange} required placeholder={t('profile.vehicleForm.makePlaceholder')} className="nocturne-input" />
          </div>
          <div>
            <label htmlFor={`${fieldId}-model`} className="block nocturne-label uppercase tracking-wider">{t('profile.vehicleForm.model')}</label>
            <input id={`${fieldId}-model`} type="text" name="model" value={formData.model} onChange={handleInputChange} required placeholder={t('profile.vehicleForm.modelPlaceholder')} className="nocturne-input" />
          </div>
          <div>
            <label htmlFor={`${fieldId}-year`} className="block nocturne-label uppercase tracking-wider">{t('profile.vehicleForm.year')}</label>
            <input id={`${fieldId}-year`} type="number" name="year" value={formData.year} onChange={handleInputChange} required className="nocturne-input" />
          </div>
          <div>
            <label htmlFor={`${fieldId}-fuelType`} className="block nocturne-label uppercase tracking-wider">{t('profile.vehicleForm.fuelType')}</label>
            <select id={`${fieldId}-fuelType`} name="fuelType" value={formData.fuelType} onChange={handleInputChange} className="nocturne-input">
              <option value="Petrol">{t('profile.vehicleForm.fuelTypes.petrol')}</option>
              <option value="Diesel">{t('profile.vehicleForm.fuelTypes.diesel')}</option>
              <option value="Hybrid">{t('profile.vehicleForm.fuelTypes.hybrid')}</option>
              <option value="Electric">{t('profile.vehicleForm.fuelTypes.electric')}</option>
            </select>
          </div>
        </div>

        {!hideDefaultToggle && (
          <div className="flex items-center p-4 bg-gray-50 dark:bg-gray-900 rounded-2xl">
            <input type="checkbox" name="isDefault" id={`${fieldId}-isDefault`} checked={formData.isDefault} onChange={handleInputChange} className="h-5 w-5 text-brand-primary rounded-lg border-none focus:ring-0 focus:ring-offset-0 transition-all" />
            <label htmlFor={`${fieldId}-isDefault`} className="ml-3 text-sm font-bold text-gray-700 dark:text-gray-300 flex items-center">
              <CheckCircle2 size={16} className="mr-2 text-brand-primary" />
              {t('profile.vehicleForm.setAsDefault')}
            </label>
          </div>
        )}

        <button type="submit" disabled={isSaving} className="brand-button-primary w-full py-4 text-base shadow-xl">
          {isSaving ? (
            <div className="flex items-center space-x-2">
              <RefreshCw size={20} className="animate-spin" />
              <span>{t('profile.vehicleForm.registering')}</span>
            </div>
          ) : t('profile.vehicleForm.register')}
        </button>
      </form>

      {message && <StatusBanner message={message} />}
    </div>
  );
}
