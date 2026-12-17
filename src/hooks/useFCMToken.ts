// src/hooks/useFCMToken.ts
import { useState, useEffect, useCallback } from 'react';
import { collection, doc, getDocs, query, setDoc, deleteDoc, where, serverTimestamp } from 'firebase/firestore';
import { db } from '../firebase/config';
import { requestNotificationPermission, onForegroundMessage } from '../firebase/messagingService';
import { useAuth } from '../context/AuthContext';

export interface FCMTokenState {
    /** Whether the user has enabled weekly digest push notifications */
    isEnabled: boolean;
    /** Whether a permission/token request is in progress */
    isLoading: boolean;
    /** True after the browser notification permission was explicitly denied */
    permissionDenied: boolean;
    /** Enable weekly digest notifications: ensure an FCM token exists and opt in */
    enable: () => Promise<void>;
    /** Disable weekly digest notifications, preserving shared token if price-drop alerts are enabled */
    disable: () => Promise<void>;
    /** Ensure a web push token is registered for this user without flipping weekly digest opt-in */
    ensurePushToken: () => Promise<boolean>;
    /** Delete stored FCM tokens when no push notification feature remains active */
    cleanupUnusedToken: (keepToken: boolean) => Promise<void>;
}

export function useFCMToken(): FCMTokenState {
    const { user, profile, updateProfile } = useAuth();
    // Track token presence keyed by uid so account switches / sign-out never leak stale state.
    const [tokenForUid, setTokenForUid] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState(false);
    const [permissionDenied, setPermissionDenied] = useState(false);

    const hasToken = Boolean(user && tokenForUid === user.uid);

    // Check on mount / user change whether the user already has a stored token
    useEffect(() => {
        if (!user) return;
        let cancelled = false;
        const q = query(collection(db, 'fcmTokens'), where('userId', '==', user.uid));
        getDocs(q)
            .then((snap) => {
                if (!cancelled) setTokenForUid(snap.empty ? null : user.uid);
            })
            .catch(() => {
                if (!cancelled) setTokenForUid(null);
            });
        return () => {
            cancelled = true;
        };
    }, [user]);

    // Register a foreground message handler to show in-app toasts
    useEffect(() => {
        let active = true;
        let unsubscribe: (() => void) | undefined;
        onForegroundMessage((payload) => {
            const { title, body } = payload.notification ?? {};
            console.log('Foreground FCM message:', title, body);
            // Foreground notifications can be handled by a toast library if desired.
        })
            .then((fn) => {
                if (active) {
                    unsubscribe = fn;
                } else {
                    fn();
                }
            })
            .catch(() => undefined);
        return () => {
            active = false;
            unsubscribe?.();
        };
    }, []);

    const acquireOrReuseToken = useCallback(async (): Promise<boolean> => {
        if (!user) return false;

        const q = query(collection(db, 'fcmTokens'), where('userId', '==', user.uid));
        const existingSnap = await getDocs(q);
        if (!existingSnap.empty) {
            setTokenForUid(user.uid);
            return true;
        }

        const token = await requestNotificationPermission();
        if (!token) {
            if (typeof Notification !== 'undefined' && Notification.permission === 'denied') {
                setPermissionDenied(true);
            }
            return false;
        }

        // Store token in Firestore — document ID is the token itself for easy upsert
        await setDoc(doc(db, 'fcmTokens', token), {
            userId: user.uid,
            token,
            platform: 'web',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
        });
        setTokenForUid(user.uid);
        return true;
    }, [user]);

    const deleteUserTokens = useCallback(async (): Promise<void> => {
        if (!user) return;
        const q = query(collection(db, 'fcmTokens'), where('userId', '==', user.uid));
        const snap = await getDocs(q);
        await Promise.all(snap.docs.map((d) => deleteDoc(d.ref)));
        setTokenForUid(null);
    }, [user]);

    const ensurePushToken = useCallback(async (): Promise<boolean> => {
        if (!user) return false;
        setIsLoading(true);
        setPermissionDenied(false);
        try {
            return await acquireOrReuseToken();
        } catch (err) {
            console.error('Failed to ensure push token:', err);
            return false;
        } finally {
            setIsLoading(false);
        }
    }, [user, acquireOrReuseToken]);

    const cleanupUnusedToken = useCallback(async (keepToken: boolean): Promise<void> => {
        if (!user || keepToken) return;
        setIsLoading(true);
        try {
            await deleteUserTokens();
        } catch (err) {
            console.error('Failed to clean up unused FCM token:', err);
        } finally {
            setIsLoading(false);
        }
    }, [user, deleteUserTokens]);

    const enable = useCallback(async () => {
        if (!user) return;
        setIsLoading(true);
        setPermissionDenied(false);
        try {
            const ok = await acquireOrReuseToken();
            if (!ok) return;
            // notificationsEnabled on the profile is the source of truth the
            // weeklyDigest Cloud Function checks before sending, separate
            // from token presence (a stale token shouldn't imply consent).
            await updateProfile({ notificationsEnabled: true });
        } catch (err) {
            console.error('Failed to enable notifications:', err);
        } finally {
            setIsLoading(false);
        }
    }, [user, acquireOrReuseToken, updateProfile]);

    const priceDropAlertsEnabled = Boolean(profile?.priceDropAlertsEnabled);

    const disable = useCallback(async () => {
        if (!user) return;
        setIsLoading(true);
        try {
            await updateProfile({ notificationsEnabled: false });
            if (!priceDropAlertsEnabled) {
                await deleteUserTokens();
            }
        } catch (err) {
            console.error('Failed to disable notifications:', err);
        } finally {
            setIsLoading(false);
        }
    }, [user, priceDropAlertsEnabled, updateProfile, deleteUserTokens]);

    // When price-drop alerts own the shared token and weekly digest was never
    // explicitly opted into (notificationsEnabled !== true), keep weekly digest off.
    const isEnabled = Boolean(
        user &&
            hasToken &&
            (profile?.notificationsEnabled === true ||
                (profile?.notificationsEnabled !== false && !profile?.priceDropAlertsEnabled)),
    );

    return {
        isEnabled,
        isLoading,
        permissionDenied,
        enable,
        disable,
        ensurePushToken,
        cleanupUnusedToken,
    };
}
