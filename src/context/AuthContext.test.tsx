import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { onAuthStateChanged, User } from 'firebase/auth';
import { onSnapshot, setDoc } from 'firebase/firestore';
import { AuthProvider, useAuth } from './AuthContext';
import { signInWithGoogle as mockSignInWithGoogle, logout as mockLogout } from '../firebase/config';

vi.mock('firebase/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('firebase/auth')>();
    return {
        ...actual,
        onAuthStateChanged: vi.fn(),
    };
});

vi.mock('firebase/firestore', async (importOriginal) => {
    const actual = await importOriginal<typeof import('firebase/firestore')>();
    return {
        ...actual,
        doc: vi.fn(),
        setDoc: vi.fn(),
        onSnapshot: vi.fn(),
    };
});

vi.mock('firebase/analytics', async (importOriginal) => {
    const actual = await importOriginal<typeof import('firebase/analytics')>();
    return {
        ...actual,
        setUserProperties: vi.fn(),
    };
});

vi.mock('@sentry/react', () => ({ captureMessage: vi.fn() }));

vi.mock('../firebase/config', () => ({
    auth: {},
    db: {},
    analytics: Promise.resolve(null),
    signInWithGoogle: vi.fn(),
    logout: vi.fn(),
}));

const TestComponent = () => {
    const { loading, user, profile, login, logout } = useAuth();
    if (loading) return <div data-testid="loading">Loading...</div>;
    return (
        <div data-testid="content">
            <span data-testid="user">{user ? user.uid : 'none'}</span>
            <span data-testid="profile">{profile ? profile.homeCurrency : 'none'}</span>
            <button onClick={() => login()}>Sign in</button>
            <button onClick={() => logout()}>Sign out</button>
        </div>
    );
};

describe('AuthContext', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('sets loading false and exposes the user once signed in with a profile', async () => {
        const mockUser = { uid: 'user-1' } as User;

        vi.mocked(onAuthStateChanged).mockImplementation((_auth, callback) => {
            (callback as (user: User | null) => void)(mockUser);
            return vi.fn();
        });

        vi.mocked(onSnapshot).mockImplementation((_ref, onNext) => {
            (onNext as (snap: { exists: () => boolean; data: () => unknown }) => void)({
                exists: () => true,
                data: () => ({ homeCurrency: 'USD', tester_group: false }),
            });
            return vi.fn();
        });

        render(
            <AuthProvider>
                <TestComponent />
            </AuthProvider>
        );

        await waitFor(() => {
            expect(screen.getByTestId('content')).toBeInTheDocument();
        });

        expect(screen.getByTestId('user').textContent).toBe('user-1');
        expect(screen.getByTestId('profile').textContent).toBe('USD');
    });

    it('renders children while loading and resolves loading immediately upon auth before async profile snapshot arrives', async () => {
        let emitAuth: (u: User | null) => void = () => {};
        let emitSnap: (snap: { id: string; exists: () => boolean; data: () => unknown }) => void = () => {};

        vi.mocked(onAuthStateChanged).mockImplementation((_auth, callback) => {
            emitAuth = callback as (u: User | null) => void;
            return vi.fn();
        });

        vi.mocked(onSnapshot).mockImplementation((_ref, onNext) => {
            emitSnap = onNext as typeof emitSnap;
            return vi.fn();
        });

        render(
            <AuthProvider>
                <TestComponent />
            </AuthProvider>
        );

        // Children render immediately even while initial auth loading is true.
        expect(screen.getByTestId('loading')).toBeInTheDocument();

        // Auth emits a user, but Firestore onSnapshot has not responded yet.
        emitAuth({ uid: 'user-async' } as User);

        await waitFor(() => {
            expect(screen.getByTestId('content')).toBeInTheDocument();
        });
        expect(screen.getByTestId('user').textContent).toBe('user-async');
        expect(screen.getByTestId('profile').textContent).toBe('none');

        // Async snapshot later delivers the profile.
        emitSnap({
            id: 'user-async',
            exists: () => true,
            data: () => ({ homeCurrency: 'GBP', efficiencyUnit: 'mpg_uk', distanceUnit: 'mi', tester_group: false }),
        });

        await waitFor(() => {
            expect(screen.getByTestId('profile').textContent).toBe('GBP');
        });
    });

    it('clears the user and profile, and stops loading, when signed out', async () => {
        vi.mocked(onAuthStateChanged).mockImplementation((_auth, callback) => {
            (callback as (user: User | null) => void)(null);
            return vi.fn();
        });

        render(
            <AuthProvider>
                <TestComponent />
            </AuthProvider>
        );

        await waitFor(() => {
            expect(screen.getByTestId('content')).toBeInTheDocument();
        });

        expect(screen.getByTestId('user').textContent).toBe('none');
        expect(screen.getByTestId('profile').textContent).toBe('none');
    });

    it('clears loading even if the profile snapshot errors out', async () => {
        const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        vi.mocked(onAuthStateChanged).mockImplementation((_auth, callback) => {
            (callback as (user: User | null) => void)({ uid: 'user-1' } as User);
            return vi.fn();
        });

        vi.mocked(onSnapshot).mockImplementation((_ref, _onNext, onError) => {
            (onError as unknown as (error: { code: string; message: string }) => void)({
                code: 'permission-denied',
                message: 'Missing permissions',
            });
            return vi.fn();
        });

        render(
            <AuthProvider>
                <TestComponent />
            </AuthProvider>
        );

        await waitFor(() => {
            expect(screen.getByTestId('content')).toBeInTheDocument();
        });

        expect(screen.getByTestId('profile').textContent).toBe('none');
        expect(consoleErrorSpy).toHaveBeenCalled();
        expect(consoleWarnSpy).toHaveBeenCalled();

        consoleErrorSpy.mockRestore();
        consoleWarnSpy.mockRestore();
    });

    it('login() calls signInWithGoogle', async () => {
        vi.mocked(onAuthStateChanged).mockImplementation((_auth, callback) => {
            (callback as (user: User | null) => void)(null);
            return vi.fn();
        });

        render(
            <AuthProvider>
                <TestComponent />
            </AuthProvider>
        );

        await waitFor(() => {
            expect(screen.getByTestId('content')).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText('Sign in'));

        expect(mockSignInWithGoogle).toHaveBeenCalledTimes(1);
    });

    it('logout() calls logout from config', async () => {
        vi.mocked(onAuthStateChanged).mockImplementation((_auth, callback) => {
            (callback as (user: User | null) => void)({ uid: 'user-1' } as User);
            return vi.fn();
        });

        render(
            <AuthProvider>
                <TestComponent />
            </AuthProvider>
        );

        await waitFor(() => {
            expect(screen.getByTestId('content')).toBeInTheDocument();
        });

        fireEvent.click(screen.getByText('Sign out'));

        expect(mockLogout).toHaveBeenCalledTimes(1);
    });

    it('drops the previous user\'s profile listener when switching accounts', async () => {
        let emitAuth: (u: User | null) => void = () => {};
        vi.mocked(onAuthStateChanged).mockImplementation((_auth, callback) => {
            emitAuth = callback as (u: User | null) => void;
            return vi.fn();
        });
        const unsubs: ReturnType<typeof vi.fn>[] = [];
        const emitSnaps: Array<(snap: { id: string; exists: () => boolean; data: () => unknown }) => void> = [];
        vi.mocked(onSnapshot).mockImplementation((_ref, onNext) => {
            emitSnaps.push(onNext as typeof emitSnaps[number]);
            const u = vi.fn();
            unsubs.push(u);
            return u;
        });

        render(<AuthProvider><TestComponent /></AuthProvider>);
        emitAuth({ uid: 'user-a' } as User);
        await waitFor(() => expect(emitSnaps).toHaveLength(1));

        emitSnaps[0]({
            id: 'user-a',
            exists: () => true,
            data: () => ({ homeCurrency: 'EUR', tester_group: false }),
        });
        await waitFor(() => expect(screen.getByTestId('profile').textContent).toBe('EUR'));

        emitAuth({ uid: 'user-b' } as User);

        await waitFor(() => expect(unsubs).toHaveLength(2));
        expect(unsubs[0]).toHaveBeenCalledTimes(1); // A's listener is gone
        expect(unsubs[1]).not.toHaveBeenCalled();    // B's is live
        expect(screen.getByTestId('user').textContent).toBe('user-b');
        expect(screen.getByTestId('profile').textContent).toBe('none');
    });

    it('updateProfile merges only the changed fields', async () => {
        vi.mocked(onAuthStateChanged).mockImplementation((_auth, callback) => {
            (callback as (u: User | null) => void)({ uid: 'user-1' } as User);
            return vi.fn();
        });
        vi.mocked(onSnapshot).mockImplementation((_ref, onNext) => {
            (onNext as (snap: { id: string; exists: () => boolean; data: () => unknown }) => void)({
                id: 'user-1', exists: () => true, data: () => ({ homeCurrency: 'USD', tester_group: false, monthlyBudget: 100 }),
            });
            return vi.fn();
        });
        const Save = () => {
            const { updateProfile, profile } = useAuth();
            return profile ? <button onClick={() => updateProfile({ monthlyBudget: 200 })}>save</button> : null;
        };

        render(<AuthProvider><Save /></AuthProvider>);
        fireEvent.click(await screen.findByRole('button', { name: 'save' }));
        await waitFor(() => expect(setDoc).toHaveBeenCalled());

        expect(setDoc).toHaveBeenCalledWith(undefined, { monthlyBudget: 200 }, { merge: true });
    });

    it('preserves priceDropAlertsEnabled and priceDropThresholdPct from userProfile snapshots', async () => {
        vi.mocked(onAuthStateChanged).mockImplementation((_auth, callback) => {
            (callback as (u: User | null) => void)({ uid: 'user-1' } as User);
            return vi.fn();
        });
        vi.mocked(onSnapshot).mockImplementation((_ref, onNext) => {
            (onNext as (snap: { id: string; exists: () => boolean; data: () => unknown }) => void)({
                id: 'user-1',
                exists: () => true,
                data: () => ({
                    homeCurrency: 'EUR',
                    tester_group: false,
                    priceDropAlertsEnabled: true,
                    priceDropThresholdPct: 10,
                }),
            });
            return vi.fn();
        });
        const PriceDropReader = () => {
            const { profile } = useAuth();
            return (
                <div>
                    <span data-testid="pd-enabled">{String(profile?.priceDropAlertsEnabled)}</span>
                    <span data-testid="pd-threshold">{String(profile?.priceDropThresholdPct)}</span>
                </div>
            );
        };

        render(<AuthProvider><PriceDropReader /></AuthProvider>);
        await waitFor(() => {
            expect(screen.getByTestId('pd-enabled').textContent).toBe('true');
            expect(screen.getByTestId('pd-threshold').textContent).toBe('10');
        });
    });

    it('throws when useAuth is used outside of an AuthProvider', () => {
        const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(() => render(<TestComponent />)).toThrow('useAuth must be used within an AuthProvider');
        consoleSpy.mockRestore();
    });
});
