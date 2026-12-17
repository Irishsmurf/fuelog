// src/context/ThemeContext.tsx
import React, { createContext, useState, useEffect, useContext, useCallback, useMemo, ReactNode } from 'react';

export type Theme = 'light' | 'dark';
export type ThemePreference = 'system' | 'light' | 'dark';

interface ThemeContextProps {
  theme: Theme;
  // Optional in the interface so legacy test mocks (e.g. ThemeToggle.test.tsx) remain compatible;
  // ThemeProvider and useTheme's fallback always populate both values at runtime.
  themePreference?: ThemePreference;
  toggleTheme: () => void;
  setThemeExplicitly: (theme: Theme) => void;
  setThemePreference?: (pref: ThemePreference) => void;
}

const ThemeContext = createContext<ThemeContextProps | undefined>(undefined);

const readSavedPreference = (): ThemePreference => {
  try {
    const pref = localStorage.getItem('themePreference');
    if (pref === 'system' || pref === 'light' || pref === 'dark') {
      return pref;
    }
    const legacy = localStorage.getItem('theme');
    if (legacy === 'light' || legacy === 'dark') {
      return legacy;
    }
  } catch {
    // Storage unavailable (private mode): fall back to system preference.
  }
  return 'system';
};

const readSystemTheme = (): Theme => {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'light';
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
};

export const ThemeProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [themePreference, setThemePreferenceState] = useState<ThemePreference>(() => readSavedPreference());
  const [systemTheme, setSystemTheme] = useState<Theme>(() => readSystemTheme());

  const theme: Theme = themePreference === 'system' ? systemTheme : themePreference;

  // Track live OS colour-scheme changes so 'system' preference always stays current.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (e: MediaQueryListEvent) => {
      setSystemTheme(e.matches ? 'dark' : 'light');
    };
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, []);

  // Keep the <html> class in sync with the resolved theme.
  useEffect(() => {
    const root = window.document.documentElement;
    root.classList.remove(theme === 'light' ? 'dark' : 'light');
    root.classList.add(theme);
  }, [theme]);

  const setThemePreference = useCallback((pref: ThemePreference) => {
    try {
      localStorage.setItem('themePreference', pref);
      if (pref === 'system') {
        localStorage.removeItem('theme');
      } else {
        localStorage.setItem('theme', pref);
      }
    } catch {
      // Storage unavailable (private mode): the choice lasts for this session only.
    }
    if (pref === 'system') {
      setSystemTheme(readSystemTheme());
    }
    setThemePreferenceState(pref);
  }, []);

  const setThemeExplicitly = useCallback(
    (newTheme: Theme) => setThemePreference(newTheme),
    [setThemePreference],
  );

  const toggleTheme = useCallback(
    () => setThemeExplicitly(theme === 'light' ? 'dark' : 'light'),
    [setThemeExplicitly, theme],
  );

  const value = useMemo(
    () => ({ theme, themePreference, toggleTheme, setThemeExplicitly, setThemePreference }),
    [theme, themePreference, toggleTheme, setThemeExplicitly, setThemePreference],
  );

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
};

// eslint-disable-next-line react-refresh/only-export-components
export const useTheme = (): ThemeContextProps => {
  const context = useContext(ThemeContext);
  if (!context) {
    return {
      theme: 'light',
      themePreference: 'system',
      toggleTheme: () => {},
      setThemeExplicitly: () => {},
      setThemePreference: () => {},
    };
  }
  return context;
};
