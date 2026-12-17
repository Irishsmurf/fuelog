import { renderHook, act, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getDocs, setDoc, deleteDoc, doc, collection, query, where, serverTimestamp } from 'firebase/firestore';
import { requestNotificationPermission, onForegroundMessage } from '../../firebase/messagingService';
import type { UserProfile } from '../../context/AuthContext';
import { useFCMToken } from '../useFCMToken';

let mockUser: { uid: string } | null = { uid: 'user-1' };
let mockProfile: UserProfile | null = { homeCurrency: 'EUR', tester_group: false };
const mockUpdateProfile = vi.fn();

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    user: mockUser,
    profile: mockProfile,
    updateProfile: mockUpdateProfile,
  }),
}));

vi.mock('../../firebase/config', () => ({
  db: {},
}));

vi.mock('../../firebase/messagingService', () => ({
  requestNotificationPermission: vi.fn(),
  onForegroundMessage: vi.fn(),
}));

vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db, name) => ({ path: name })),
  doc: vi.fn((_db, col, id) => ({ path: `${col}/${id}` })),
  query: vi.fn((...args) => ({ args })),
  where: vi.fn((field, op, value) => ({ field, op, value })),
  getDocs: vi.fn(),
  setDoc: vi.fn(),
  deleteDoc: vi.fn(),
  serverTimestamp: vi.fn(() => 'SERVER_TIMESTAMP'),
}));

function makeSnap(docIds: string[]) {
  const docs = docIds.map((id) => ({ id, ref: { id, path: `fcmTokens/${id}` } }));
  return { empty: docs.length === 0, docs };
}

describe('useFCMToken', () => {
  const originalNotification = globalThis.Notification;

  beforeEach(() => {
    vi.clearAllMocks();
    mockUser = { uid: 'user-1' };
    mockProfile = { homeCurrency: 'EUR', tester_group: false };
    mockUpdateProfile.mockResolvedValue(undefined);
    vi.mocked(onForegroundMessage).mockResolvedValue(() => undefined);
    vi.mocked(getDocs).mockResolvedValue(makeSnap([]) as never);
    vi.mocked(setDoc).mockResolvedValue(undefined);
    vi.mocked(deleteDoc).mockResolvedValue(undefined);
    vi.mocked(requestNotificationPermission).mockResolvedValue('tok-new');
    Object.defineProperty(globalThis, 'Notification', {
      configurable: true,
      value: { permission: 'default' },
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'Notification', {
      configurable: true,
      value: originalNotification,
    });
  });

  it('reports isEnabled false when signed out and does not query fcmTokens', () => {
    mockUser = null;
    const { result } = renderHook(() => useFCMToken());
    expect(result.current.isEnabled).toBe(false);
    expect(getDocs).not.toHaveBeenCalled();
  });

  it('reports isEnabled true on mount when token exists and weekly digest is enabled or legacy', async () => {
    mockProfile = { homeCurrency: 'EUR', tester_group: false, notificationsEnabled: true };
    vi.mocked(getDocs).mockResolvedValue(makeSnap(['tok-1']) as never);

    const { result } = renderHook(() => useFCMToken());
    await waitFor(() => expect(result.current.isEnabled).toBe(true));

    expect(collection).toHaveBeenCalledWith({}, 'fcmTokens');
    expect(where).toHaveBeenCalledWith('userId', '==', 'user-1');
    expect(query).toHaveBeenCalled();
  });

  it('keeps isEnabled false when notificationsEnabled is false even with a shared token for price-drop alerts', async () => {
    mockProfile = {
      homeCurrency: 'EUR',
      tester_group: false,
      notificationsEnabled: false,
      priceDropAlertsEnabled: true,
    };
    vi.mocked(getDocs).mockResolvedValue(makeSnap(['tok-shared']) as never);

    const { result } = renderHook(() => useFCMToken());
    await waitFor(() => expect(getDocs).toHaveBeenCalledTimes(1));

    expect(result.current.isEnabled).toBe(false);
  });

  it('keeps isEnabled false when only priceDropAlertsEnabled is set and notificationsEnabled was never opted in', async () => {
    mockProfile = {
      homeCurrency: 'EUR',
      tester_group: false,
      priceDropAlertsEnabled: true,
    };
    vi.mocked(getDocs).mockResolvedValue(makeSnap(['tok-shared']) as never);

    const { result } = renderHook(() => useFCMToken());
    await waitFor(() => expect(getDocs).toHaveBeenCalledTimes(1));

    expect(result.current.isEnabled).toBe(false);
  });

  it('ensurePushToken requests permission, upserts token, returns true, and does not flip notificationsEnabled', async () => {
    const { result } = renderHook(() => useFCMToken());
    await waitFor(() => expect(getDocs).toHaveBeenCalledTimes(1));

    let ok = false;
    await act(async () => {
      ok = await result.current.ensurePushToken();
    });

    expect(ok).toBe(true);
    expect(requestNotificationPermission).toHaveBeenCalledTimes(1);
    expect(doc).toHaveBeenCalledWith({}, 'fcmTokens', 'tok-new');
    expect(setDoc).toHaveBeenCalledWith(
      { path: 'fcmTokens/tok-new' },
      {
        userId: 'user-1',
        token: 'tok-new',
        platform: 'web',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
    );
    expect(mockUpdateProfile).not.toHaveBeenCalled();
  });

  it('ensurePushToken reuses an existing fcmTokens doc without re-prompting browser permission', async () => {
    vi.mocked(getDocs).mockResolvedValue(makeSnap(['tok-existing']) as never);

    const { result } = renderHook(() => useFCMToken());
    await waitFor(() => expect(result.current.isEnabled).toBe(true));

    let ok = false;
    await act(async () => {
      ok = await result.current.ensurePushToken();
    });

    expect(ok).toBe(true);
    expect(requestNotificationPermission).not.toHaveBeenCalled();
    expect(setDoc).not.toHaveBeenCalled();
    expect(mockUpdateProfile).not.toHaveBeenCalled();
  });

  it('ensurePushToken sets permissionDenied and returns false when permission is denied', async () => {
    Object.defineProperty(globalThis, 'Notification', {
      configurable: true,
      value: { permission: 'denied' },
    });
    vi.mocked(requestNotificationPermission).mockResolvedValue(null);

    const { result } = renderHook(() => useFCMToken());
    await waitFor(() => expect(getDocs).toHaveBeenCalledTimes(1));

    let ok = true;
    await act(async () => {
      ok = await result.current.ensurePushToken();
    });

    expect(ok).toBe(false);
    expect(result.current.permissionDenied).toBe(true);
    expect(setDoc).not.toHaveBeenCalled();
    expect(mockUpdateProfile).not.toHaveBeenCalled();
  });

  it('ensurePushToken returns false when signed out', async () => {
    mockUser = null;
    const { result } = renderHook(() => useFCMToken());

    let ok = true;
    await act(async () => {
      ok = await result.current.ensurePushToken();
    });

    expect(ok).toBe(false);
    expect(requestNotificationPermission).not.toHaveBeenCalled();
  });

  it('cleanupUnusedToken preserves tokens when keepToken is true and deletes them when false', async () => {
    vi.mocked(getDocs).mockResolvedValue(makeSnap(['tok-1', 'tok-2']) as never);

    const { result } = renderHook(() => useFCMToken());
    await waitFor(() => expect(result.current.isEnabled).toBe(true));
    vi.mocked(getDocs).mockClear();

    await act(async () => {
      await result.current.cleanupUnusedToken(true);
    });
    expect(getDocs).not.toHaveBeenCalled();
    expect(deleteDoc).not.toHaveBeenCalled();
    expect(result.current.isEnabled).toBe(true);

    await act(async () => {
      await result.current.cleanupUnusedToken(false);
    });
    expect(getDocs).toHaveBeenCalledTimes(1);
    expect(deleteDoc).toHaveBeenCalledTimes(2);
    expect(result.current.isEnabled).toBe(false);
  });

  it('enable sets notificationsEnabled: true after ensuring push token', async () => {
    const { result } = renderHook(() => useFCMToken());
    await waitFor(() => expect(getDocs).toHaveBeenCalledTimes(1));

    await act(async () => {
      await result.current.enable();
    });

    expect(setDoc).toHaveBeenCalledTimes(1);
    expect(mockUpdateProfile).toHaveBeenCalledWith({ notificationsEnabled: true });
    expect(result.current.isEnabled).toBe(true);
  });

  it('disable deletes fcmTokens when priceDropAlertsEnabled is false', async () => {
    mockProfile = {
      homeCurrency: 'EUR',
      tester_group: false,
      notificationsEnabled: true,
      priceDropAlertsEnabled: false,
    };
    vi.mocked(getDocs).mockResolvedValue(makeSnap(['tok-1']) as never);

    const { result } = renderHook(() => useFCMToken());
    await waitFor(() => expect(result.current.isEnabled).toBe(true));

    await act(async () => {
      await result.current.disable();
    });

    expect(mockUpdateProfile).toHaveBeenCalledWith({ notificationsEnabled: false });
    expect(deleteDoc).toHaveBeenCalledTimes(1);
    expect(result.current.isEnabled).toBe(false);
  });

  it('disable preserves shared fcmTokens when priceDropAlertsEnabled is true and updates isEnabled when profile reflects false', async () => {
    mockProfile = {
      homeCurrency: 'EUR',
      tester_group: false,
      notificationsEnabled: true,
      priceDropAlertsEnabled: true,
    };
    vi.mocked(getDocs).mockResolvedValue(makeSnap(['tok-shared']) as never);

    const { result, rerender } = renderHook(() => useFCMToken());
    await waitFor(() => expect(result.current.isEnabled).toBe(true));

    await act(async () => {
      await result.current.disable();
    });

    expect(mockUpdateProfile).toHaveBeenCalledWith({ notificationsEnabled: false });
    expect(deleteDoc).not.toHaveBeenCalled();

    mockProfile = {
      ...mockProfile,
      notificationsEnabled: false,
    };
    rerender();
    expect(result.current.isEnabled).toBe(false);
  });

  it('tracks isLoading true during initial fcmTokens hydration and resets once settled', async () => {
    let resolveDocs!: (snap: ReturnType<typeof makeSnap>) => void;
    vi.mocked(getDocs).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDocs = resolve;
        }) as never,
    );

    const { result } = renderHook(() => useFCMToken());
    expect(result.current.isLoading).toBe(true);

    await act(async () => {
      resolveDocs(makeSnap([]));
    });

    expect(result.current.isLoading).toBe(false);
    expect(result.current.isEnabled).toBe(false);
  });

  it('keeps isEnabled false after ensurePushToken acquires a new token when notificationsEnabled is undefined', async () => {
    mockProfile = { homeCurrency: 'EUR', tester_group: false };
    const { result } = renderHook(() => useFCMToken());
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    let ok = false;
    await act(async () => {
      ok = await result.current.ensurePushToken();
    });

    expect(ok).toBe(true);
    expect(setDoc).toHaveBeenCalledTimes(1);
    expect(result.current.isEnabled).toBe(false);
    expect(result.current.tokenError).toBe(false);

    // If updateProfile fails and cleanupUnusedToken(isEnabled) is called, token is removed
    vi.mocked(getDocs).mockResolvedValueOnce(makeSnap(['tok-new']) as never);
    await act(async () => {
      await result.current.cleanupUnusedToken(result.current.isEnabled);
    });
    expect(deleteDoc).toHaveBeenCalledTimes(1);
  });

  it('sets tokenError on non-permission failures or thrown errors, and clears it on retry', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // Non-denied null token (e.g. missing VAPID / unsupported browser)
      vi.mocked(requestNotificationPermission).mockResolvedValueOnce(null);
      const { result } = renderHook(() => useFCMToken());
      await waitFor(() => expect(result.current.isLoading).toBe(false));
      expect(result.current.tokenError).toBe(false);

      let ok = true;
      await act(async () => {
        ok = await result.current.ensurePushToken();
      });
      expect(ok).toBe(false);
      expect(result.current.permissionDenied).toBe(false);
      expect(result.current.tokenError).toBe(true);

      // Thrown error during token persistence
      vi.mocked(requestNotificationPermission).mockResolvedValueOnce('tok-new');
      vi.mocked(setDoc).mockRejectedValueOnce(new Error('firestore unavailable'));
      await act(async () => {
        ok = await result.current.ensurePushToken();
      });
      expect(ok).toBe(false);
      expect(result.current.tokenError).toBe(true);

      // Subsequent successful ensurePushToken clears tokenError
      vi.mocked(requestNotificationPermission).mockResolvedValueOnce('tok-new');
      await act(async () => {
        ok = await result.current.ensurePushToken();
      });
      expect(ok).toBe(true);
      expect(result.current.tokenError).toBe(false);
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it('keeps isEnabled false and sets tokenError if updateProfile rejects during enable', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      mockUpdateProfile.mockRejectedValueOnce(new Error('profile write failed'));
      const { result } = renderHook(() => useFCMToken());
      await waitFor(() => expect(result.current.isLoading).toBe(false));

      await act(async () => {
        await result.current.enable();
      });

      expect(result.current.isEnabled).toBe(false);
      expect(result.current.tokenError).toBe(true);
    } finally {
      consoleSpy.mockRestore();
    }
  });
});
