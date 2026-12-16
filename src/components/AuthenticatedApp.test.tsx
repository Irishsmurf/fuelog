import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import AuthenticatedApp from './AuthenticatedApp';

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

  it.each(['/places', '/places/', '/map', '/map/', '/stations', '/stations/'])('highlights Places in desktop nav when route is %s', (route) => {
    render(
      <MemoryRouter initialEntries={[route]}>
        <AuthenticatedApp />
      </MemoryRouter>
    );

    const placesLinks = screen.getAllByRole('link', { name: 'nav.places' });
    expect(placesLinks.length).toBeGreaterThanOrEqual(1);
    placesLinks.forEach((link) => {
      expect(link).toHaveAttribute('href', '/places');
      expect(link.className).toContain('text-brand-primary-hover');
    });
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
