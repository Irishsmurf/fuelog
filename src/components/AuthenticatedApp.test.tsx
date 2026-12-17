import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Timestamp } from 'firebase/firestore';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import AuthenticatedApp from './AuthenticatedApp';
import { fetchVehicles } from '../data/vehicles';
import { fetchMaintenanceLogs } from '../data/maintenance';
import type { MaintenanceLog, Vehicle } from '../utils/types';

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string) => key,
      i18n: { language: 'en', changeLanguage: vi.fn() },
    }),
  };
});

vi.mock('../firebase/config', () => ({
  db: {},
}));

vi.mock('firebase/firestore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/firestore')>();
  return {
    ...actual,
    onSnapshotsInSync: vi.fn(() => vi.fn()),
  };
});

vi.mock('../firebase/firestoreService', () => ({
  getLastOdometerReading: vi.fn().mockResolvedValue(null),
}));

vi.mock('../data/vehicles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../data/vehicles')>();
  return {
    ...actual,
    fetchVehicles: vi.fn().mockResolvedValue([]),
  };
});

vi.mock('../data/maintenance', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../data/maintenance')>();
  return {
    ...actual,
    fetchMaintenanceLogs: vi.fn().mockResolvedValue([]),
  };
});

const mockLogout = vi.fn().mockResolvedValue(undefined);

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { displayName: 'Test User', uid: 'u1' },
    profile: { hasSeenImportOnboarding: false },
    updateProfile: vi.fn(),
    logout: mockLogout,
  }),
}));

vi.mock('../context/ThemeContext', () => ({
  useTheme: () => ({
    theme: 'light',
    toggleTheme: vi.fn(),
    setThemeExplicitly: vi.fn(),
  }),
}));

describe('AuthenticatedApp header', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLogout.mockResolvedValue(undefined);
    vi.mocked(fetchVehicles).mockResolvedValue([]);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders the language switcher persistently in the header, not just on the Profile page (#139)', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <AuthenticatedApp />
      </MemoryRouter>
    );

    expect(screen.getByLabelText('language.label')).toBeInTheDocument();
  });

  it('no longer shows Import as a top-level nav destination (#154)', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <AuthenticatedApp />
      </MemoryRouter>
    );

    expect(screen.queryByText('nav.import')).not.toBeInTheDocument();
  });

  it('renders all 5 primary desktop navigation links in order without requiring QueryClientProvider', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <AuthenticatedApp />
      </MemoryRouter>
    );

    const desktopNav = document.querySelector('header nav .md\\:flex');
    expect(desktopNav).not.toBeNull();
    const links = Array.from(desktopNav!.querySelectorAll('a'));
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      '/',
      '/dashboard',
      '/history',
      '/maintenance',
      '/places',
    ]);
    expect(links.map((a) => a.textContent)).toEqual([
      'nav.log',
      'nav.dashboard',
      'nav.history',
      'nav.service',
      'nav.places',
    ]);
    expect(screen.queryByTestId('desktop-nav-service-dot')).not.toBeInTheDocument();
    expect(screen.queryByTestId('nav-service-dot')).not.toBeInTheDocument();
  });

  it('shows the import onboarding prompt for a user who has not seen it (#154)', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <AuthenticatedApp />
      </MemoryRouter>
    );

    expect(screen.getByText('importOnboarding.heading')).toBeInTheDocument();
  });

  it.each(['/profile', '/profile/'])('renders a persistent Profile & Fleet link in the header and highlights it on %s', (route) => {
    render(
      <MemoryRouter initialEntries={[route]}>
        <AuthenticatedApp />
      </MemoryRouter>
    );

    const profileLink = screen.getByRole('link', { name: 'nav.profile' });
    expect(profileLink).toHaveAttribute('href', '/profile');
    expect(profileLink.className).toContain('text-brand-primary-hover');
  });

  it.each(['/places', '/places/', '/map', '/map/', '/stations', '/stations/'])(
    'highlights Places in desktop and mobile nav when route is %s',
    (route) => {
      render(
        <MemoryRouter initialEntries={[route]}>
          <AuthenticatedApp />
        </MemoryRouter>
      );

      const placesLinks = screen.getAllByRole('link', { name: 'nav.places' });
      expect(placesLinks.length).toBeGreaterThanOrEqual(2);
      placesLinks.forEach((link) => {
        expect(link).toHaveAttribute('href', '/places');
        expect(link.className).toContain('text-brand-primary-hover');
        expect(link).toHaveAttribute('aria-current', 'page');
      });
    },
  );

  it.each(['/maintenance', '/maintenance/', '/service', '/service/'])(
    'highlights Service in desktop and mobile nav when route is %s',
    (route) => {
      render(
        <MemoryRouter initialEntries={[route]}>
          <AuthenticatedApp />
        </MemoryRouter>
      );

      const serviceLinks = screen.getAllByRole('link', { name: 'nav.service' });
      expect(serviceLinks.length).toBeGreaterThanOrEqual(2);
      serviceLinks.forEach((link) => {
        expect(link).toHaveAttribute('href', '/maintenance');
        expect(link.className).toContain('text-brand-primary-hover');
        expect(link).toHaveAttribute('aria-current', 'page');
      });
    },
  );

  it('shows overdue dot in both desktop and mobile nav when wrapped in QueryClientProvider', async () => {
    vi.mocked(fetchVehicles).mockResolvedValue([
      {
        id: 'v1',
        userId: 'u1',
        name: 'Daily Car',
        make: 'Toyota',
        model: 'Corolla',
        year: '2022',
        fuelType: 'Petrol',
        isDefault: true,
        isArchived: false,
      } as Vehicle,
    ]);
    vi.mocked(fetchMaintenanceLogs).mockResolvedValue([
      {
        id: 'm1',
        userId: 'u1',
        vehicleId: 'v1',
        timestamp: Timestamp.fromDate(new Date(Date.now() - 30 * 86_400_000)),
        category: 'oil_change',
        title: 'Oil Change',
        cost: 90,
        nextDueDate: Timestamp.fromDate(new Date(Date.now() - 86_400_000)),
      } as MaintenanceLog,
    ]);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/']}>
          <AuthenticatedApp />
        </MemoryRouter>
      </QueryClientProvider>
    );

    const desktopDot = await screen.findByTestId('desktop-nav-service-dot');
    const mobileDot = await screen.findByTestId('nav-service-dot');
    expect(desktopDot.className).toContain('bg-red-500');
    expect(mobileDot.className).toContain('bg-red-500');
    expect(screen.getAllByText('nav.serviceOverdueSr')).toHaveLength(2);
  });

  it('catches and logs sign-out errors without unhandled rejections', async () => {
    vi.spyOn(window, 'confirm').mockReturnValueOnce(true);
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockLogout.mockRejectedValueOnce(new Error('auth failure'));

    render(
      <MemoryRouter initialEntries={['/']}>
        <AuthenticatedApp />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByRole('button', { name: 'common.signOut' }));

    await waitFor(() => {
      expect(consoleSpy).toHaveBeenCalledWith('Sign out failed:', expect.any(Error));
    });
  });

  it('confirms before signing out and aborts if cancelled', () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);

    render(
      <MemoryRouter initialEntries={['/']}>
        <AuthenticatedApp />
      </MemoryRouter>
    );

    const signOutBtn = screen.getByRole('button', { name: 'common.signOut' });

    fireEvent.click(signOutBtn);
    expect(confirmSpy).toHaveBeenCalledWith('common.signOutConfirm');
    expect(mockLogout).not.toHaveBeenCalled();

    fireEvent.click(signOutBtn);
    expect(confirmSpy).toHaveBeenCalledTimes(2);
    expect(mockLogout).toHaveBeenCalledTimes(1);
  });
});
