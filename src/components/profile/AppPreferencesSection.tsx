// Home currency, monthly budget and language preferences.
import { JSX, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Coins, Gauge, Route, Settings, Wallet } from 'lucide-react';
import type { DistanceUnit, EfficiencyUnit } from '@fuelog/core';
import { useAuth, type UserProfile } from '../../context/AuthContext';
import { COMMON_CURRENCIES } from '../../utils/currencyApi';
import LanguageSelector from '../LanguageSelector';

export default function AppPreferencesSection(): JSX.Element {
  const { profile, updateProfile } = useAuth();
  const { t } = useTranslation();
  // Seed the budget input from the loaded profile (0/unset renders as an empty
  // field), and re-seed whenever the stored budget changes.
  const savedBudget = profile?.monthlyBudget;
  const [budgetInput, setBudgetInput] = useState<string>(savedBudget ? String(savedBudget) : '');
  const [seededFrom, setSeededFrom] = useState(savedBudget);
  if (seededFrom !== savedBudget) {
    setSeededFrom(savedBudget);
    setBudgetInput(savedBudget ? String(savedBudget) : '');
  }

  const savePreference = (updates: Partial<UserProfile>) => {
    void Promise.resolve(updateProfile(updates)).catch((err) => {
      console.error('Failed to update preference:', err);
    });
  };

  const handleBudgetBlur = () => {
    const parsed = parseFloat(budgetInput);
    const monthlyBudget = !isNaN(parsed) && parsed > 0 ? parsed : 0;
    if (monthlyBudget !== (profile?.monthlyBudget ?? 0)) {
      savePreference({ monthlyBudget });
    }
  };

  return (
    <div className="nocturne-card rounded-2xl p-6 sm:p-8">
      <div className="flex items-center space-x-3 mb-8">
        <div className="bg-brand-primary/10 p-2 rounded-lg text-amber-700 dark:text-brand-primary">
          <Settings size={20} />
        </div>
        <h3 className="text-xl font-medium tracking-tight">{t('profile.appPreferences')}</h3>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
        <div className="space-y-4">
          <div className="flex items-center space-x-2 text-amber-700 dark:text-brand-primary">
            <Coins size={18} />
            <h4 className="text-xs font-medium uppercase tracking-wider">{t('profile.homeCurrency')}</h4>
          </div>
          <p className="text-xs text-gray-700 dark:text-gray-400 font-medium leading-relaxed">
            {t('profile.homeCurrencyDesc')}
          </p>
          <select
            value={profile?.homeCurrency || 'EUR'}
            onChange={(e) => savePreference({ homeCurrency: e.target.value })}
            className="nocturne-input"
          >
            {COMMON_CURRENCIES.map((curr) => (
              <option key={curr.code} value={curr.code}>
                {curr.code} ({curr.symbol}) - {curr.name}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-4">
          <div className="flex items-center space-x-2 text-amber-700 dark:text-brand-primary">
            <Wallet size={18} />
            <h4 className="text-xs font-medium uppercase tracking-wider">{t('profile.monthlyBudget')}</h4>
          </div>
          <p className="text-xs text-gray-700 dark:text-gray-400 font-medium leading-relaxed">
            {t('profile.monthlyBudgetDesc')}
          </p>
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="1"
            value={budgetInput}
            onChange={(e) => setBudgetInput(e.target.value)}
            onBlur={handleBudgetBlur}
            placeholder={t('profile.monthlyBudgetPlaceholder')}
            className="nocturne-input"
          />
        </div>

        <div className="space-y-4">
          <div className="flex items-center space-x-2 text-amber-700 dark:text-brand-primary">
            <Settings size={18} />
            <h4 className="text-xs font-medium uppercase tracking-wider">{t('language.label')}</h4>
          </div>
          <p className="text-xs text-gray-700 dark:text-gray-400 font-medium leading-relaxed">
            {t('language.en')} / {t('language.ga')}
          </p>
          <div className="px-4 py-3 bg-gray-50 dark:bg-gray-900 rounded-xl">
            <LanguageSelector />
          </div>
        </div>
      </div>

      <div className="mt-8 pt-8 border-t border-gray-200 dark:border-gray-700/60 grid grid-cols-1 md:grid-cols-2 gap-8">
        <div className="space-y-4">
          <div className="flex items-center space-x-2 text-amber-700 dark:text-brand-primary">
            <Gauge size={18} />
            <h4 className="text-xs font-medium uppercase tracking-wider">{t('profile.efficiencyUnit')}</h4>
          </div>
          <p className="text-xs text-gray-700 dark:text-gray-400 font-medium leading-relaxed">
            {t('profile.efficiencyUnitDesc')}
          </p>
          <select
            aria-label={t('profile.efficiencyUnit')}
            value={profile?.efficiencyUnit ?? 'L/100km'}
            onChange={(e) => savePreference({ efficiencyUnit: e.target.value as EfficiencyUnit })}
            className="nocturne-input"
          >
            <option value="L/100km">{t('units.lPer100km')}</option>
            <option value="mpg_uk">{t('units.mpgUk')}</option>
            <option value="mpg_us">{t('units.mpgUs')}</option>
            <option value="km/L">{t('units.kmPerL')}</option>
          </select>
        </div>

        <div className="space-y-4">
          <div className="flex items-center space-x-2 text-amber-700 dark:text-brand-primary">
            <Route size={18} />
            <h4 className="text-xs font-medium uppercase tracking-wider">{t('profile.distanceUnit')}</h4>
          </div>
          <p className="text-xs text-gray-700 dark:text-gray-400 font-medium leading-relaxed">
            {t('profile.distanceUnitDesc')}
          </p>
          <select
            aria-label={t('profile.distanceUnit')}
            value={profile?.distanceUnit ?? 'km'}
            onChange={(e) => savePreference({ distanceUnit: e.target.value as DistanceUnit })}
            className="nocturne-input"
          >
            <option value="km">{t('units.km')}</option>
            <option value="mi">{t('units.mi')}</option>
          </select>
        </div>
      </div>
    </div>
  );
}
