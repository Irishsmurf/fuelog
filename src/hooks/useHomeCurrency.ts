import { currencySymbolOf } from '@fuelog/core';
import { useAuth } from '../context/AuthContext';

/** The signed-in user's home currency code and display symbol. */
export function useHomeCurrency(): { code: string; symbol: string } {
  const { profile } = useAuth();
  const code = profile?.homeCurrency || 'EUR';
  return { code, symbol: currencySymbolOf(code) };
}
