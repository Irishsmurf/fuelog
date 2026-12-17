import type { ReactNode } from 'react';
import { render, renderHook, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ThemeProvider, useTheme } from './ThemeContext';

type ChangeListener = (e: MediaQueryListEvent) => void;

function installMatchMediaMock(initialMatches: boolean) {
  let matches = initialMatches;
  const listeners = new Set<ChangeListener>();

  const mql = {
    get matches() {
      return matches;
    },
    media: '(prefers-color-scheme: dark)',
    onchange: null,
    addEventListener: vi.fn((event: string, cb: ChangeListener) => {
      if (event === 'change') listeners.add(cb);
    }),
    removeEventListener: vi.fn((event: string, cb: ChangeListener) => {
      if (event === 'change') listeners.delete(cb);
    }),
    dispatchEvent: vi.fn(),
  };

  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn(() => mql),
  });

  return {
    setMatches(next: boolean) {
      matches = next;
      const event = { matches: next, media: '(prefers-color-scheme: dark)' } as MediaQueryListEvent;
      listeners.forEach((cb) => cb(event));
    },
    mql,
  };
}

const wrapper = ({ children }: { children: ReactNode }) => (
  <ThemeProvider>{children}</ThemeProvider>
);

describe('ThemeContext', () => {
  let originalMatchMediaDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    originalMatchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia');
    localStorage.clear();
    document.documentElement.classList.remove('light', 'dark');
  });

  afterEach(() => {
    if (originalMatchMediaDescriptor) {
      Object.defineProperty(window, 'matchMedia', originalMatchMediaDescriptor);
    } else {
      Reflect.deleteProperty(window, 'matchMedia');
    }
    vi.restoreAllMocks();
  });

  it('defaults to system preference and tracks live OS matchMedia changes', () => {
    const media = installMatchMediaMock(false);
    const { result } = renderHook(() => useTheme(), { wrapper });

    expect(result.current.themePreference).toBe('system');
    expect(result.current.theme).toBe('light');
    expect(document.documentElement).toHaveClass('light');
    expect(document.documentElement).not.toHaveClass('dark');

    act(() => {
      media.setMatches(true);
    });

    expect(result.current.themePreference).toBe('system');
    expect(result.current.theme).toBe('dark');
    expect(document.documentElement).toHaveClass('dark');
    expect(document.documentElement).not.toHaveClass('light');
  });

  it('migrates legacy localStorage theme key when themePreference is absent', () => {
    installMatchMediaMock(false);
    localStorage.setItem('theme', 'dark');

    const { result } = renderHook(() => useTheme(), { wrapper });

    expect(result.current.themePreference).toBe('dark');
    expect(result.current.theme).toBe('dark');
    expect(document.documentElement).toHaveClass('dark');
  });

  it('prefers saved themePreference over legacy theme key', () => {
    installMatchMediaMock(true);
    localStorage.setItem('themePreference', 'light');
    localStorage.setItem('theme', 'dark');

    const { result } = renderHook(() => useTheme(), { wrapper });

    expect(result.current.themePreference).toBe('light');
    expect(result.current.theme).toBe('light');
  });

  it('switches between system, light, and dark and cleans up legacy theme key when returning to system', () => {
    const media = installMatchMediaMock(true);
    const { result } = renderHook(() => useTheme(), { wrapper });

    expect(result.current.themePreference).toBe('system');
    expect(result.current.theme).toBe('dark');

    act(() => {
      result.current.setThemePreference?.('light');
    });
    expect(result.current.themePreference).toBe('light');
    expect(result.current.theme).toBe('light');
    expect(localStorage.getItem('themePreference')).toBe('light');
    expect(localStorage.getItem('theme')).toBe('light');
    expect(document.documentElement).toHaveClass('light');

    // OS changes while explicit 'light' is active should not change resolved theme.
    act(() => {
      media.setMatches(false);
    });
    expect(result.current.theme).toBe('light');

    act(() => {
      result.current.setThemePreference?.('dark');
    });
    expect(result.current.themePreference).toBe('dark');
    expect(result.current.theme).toBe('dark');
    expect(localStorage.getItem('themePreference')).toBe('dark');
    expect(localStorage.getItem('theme')).toBe('dark');
    expect(document.documentElement).toHaveClass('dark');

    // OS switches to dark while explicit dark -> switching back to system clears legacy key and tracks OS.
    act(() => {
      media.setMatches(false);
      result.current.setThemePreference?.('system');
    });
    expect(result.current.themePreference).toBe('system');
    expect(result.current.theme).toBe('light');
    expect(localStorage.getItem('themePreference')).toBe('system');
    expect(localStorage.getItem('theme')).toBeNull();
    expect(document.documentElement).toHaveClass('light');
  });

  it('keeps toggleTheme and setThemeExplicitly compatible', () => {
    installMatchMediaMock(false);
    const { result } = renderHook(() => useTheme(), { wrapper });

    expect(result.current.theme).toBe('light');

    act(() => {
      result.current.toggleTheme();
    });
    expect(result.current.theme).toBe('dark');
    expect(result.current.themePreference).toBe('dark');
    expect(localStorage.getItem('themePreference')).toBe('dark');
    expect(localStorage.getItem('theme')).toBe('dark');

    act(() => {
      result.current.setThemeExplicitly('light');
    });
    expect(result.current.theme).toBe('light');
    expect(result.current.themePreference).toBe('light');
    expect(localStorage.getItem('themePreference')).toBe('light');
    expect(localStorage.getItem('theme')).toBe('light');
  });

  it('returns safe fallback defaults when used outside ThemeProvider', () => {
    const { result } = renderHook(() => useTheme());
    expect(result.current.theme).toBe('light');
    expect(result.current.themePreference).toBe('system');
    expect(() => result.current.toggleTheme()).not.toThrow();
    expect(() => result.current.setThemeExplicitly('dark')).not.toThrow();
    expect(() => result.current.setThemePreference?.('dark')).not.toThrow();
  });

  it('gracefully handles localStorage throwing errors', () => {
    installMatchMediaMock(false);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });

    const { result } = renderHook(() => useTheme(), { wrapper });
    expect(result.current.themePreference).toBe('system');
    expect(result.current.theme).toBe('light');

    act(() => {
      result.current.setThemePreference?.('dark');
    });
    expect(result.current.themePreference).toBe('dark');
    expect(result.current.theme).toBe('dark');

    act(() => {
      result.current.setThemePreference?.('system');
    });
    expect(result.current.themePreference).toBe('system');
    expect(result.current.theme).toBe('light');
  });

  it('memoizes the context value across unrelated parent re-renders', () => {
    installMatchMediaMock(false);
    const seenValues: Array<ReturnType<typeof useTheme>> = [];
    const Consumer = () => {
      seenValues.push(useTheme());
      return null;
    };

    const { rerender } = render(
      <ThemeProvider>
        <Consumer />
      </ThemeProvider>,
    );
    rerender(
      <ThemeProvider>
        <Consumer />
      </ThemeProvider>,
    );

    expect(seenValues).toHaveLength(2);
    expect(seenValues[1]).toBe(seenValues[0]);
  });
});
