// src/hooks/useFCMToken.ts
import { useState, useEffect, useCallback, useRef } from 'react';
import { collection, doc, getDocs, query, setDoc, deleteDoc, where, serverTimestamp } from 'firebase/firestore';
import { db } from '../firebase/config';
import { requestNotificationPermission, onForegroundMessage } from '../firebase/messagingService';
import { useAuth } from '../context/AuthContext';

export interface FCMTokenState {
    /** Whether the user has enabled weekly digest push notifications */
    isEnabled: boolean;
    /** Whether a permission/token request or initial token hydration is in progress */
    isLoading: boolean;
    /** True after the browser notification permission was explicitly denied */
    permissionDenied: boolean;
    /** True when acquiring or persisting a push token failed for a non-permission reason */
    tokenError: boolean;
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
    const uid = user?.uid ?? null;
    // Track token presence, hydration, alert-only ownership, and errors keyed by uid
    // so account switches / sign-out never leak stale state across sessions.
    const [tokenForUid, setTokenForUid] = useState<string | null>(null);
    const [hydratedUid, setHydratedUid] = useState<string | null>(null);
    const [alertOnlyTokenUid, setAlertOnlyTokenUid] = useState<string | null>(null);
    const [isActionLoading, setIsActionLoading] = useState(false);
    const [permissionDeniedUid, setPermissionDeniedUid] = useState<string | null>(null);
    const [tokenErrorUid, setTokenErrorUid] = useState<string | null>(null);
    const hadUserRef = useRef(false);

    const hasToken = Boolean(uid && tokenForUid === uid);
    const isHydratingTokens = Boolean(uid && hydratedUid !== uid);
    const isAlertOnlyToken = Boolean(uid && alertOnlyTokenUid === uid);
    const permissionDenied = Boolean(uid && permissionDeniedUid === uid);
    const tokenError = Boolean(uid && tokenErrorUid === uid);
    const isLoading = isActionLoading || isHydratingTokens;

    // Check on mount / user change whether the user already has a stored token
    useEffect(() => {
        if (!uid) {
            if (!hadUserRef.current) return;
            hadUserRef.current = false;
            let active = true;
            Promise.resolve().then(() => {
                if (!active) return;
                setTokenForUid(null);
                setHydratedUid(null);
                setAlertOnlyTokenUid(null);
                setPermissionDeniedUid(null);
                setTokenErrorUid(null);
            });
            return () => {
                active = false;
            };
        }
        hadUserRef.current = true;
        let cancelled = false;
        const q = query(collection(db, 'fcmTokens'), where('userId', '==', uid));
        getDocs(q)
            .then((snap) => {
                if (!cancelled) setTokenForUid(snap.empty ? null : uid);
            })
            .catch(() => {
                if (!cancelled) setTokenForUid(null);
            })
            .finally(() => {
                if (!cancelled) setHydratedUid(uid);
            });
        return () => {
            cancelled = true;
        };
    }, [uid]);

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
        if (!uid) return false;

        const q = query(collection(db, 'fcmTokens'), where('userId', '==', uid));
        const existingSnap = await getDocs(q);
        if (!existingSnap.empty) {
            setTokenForUid(uid);
            return true;
        }

        const token = await requestNotificationPermission();
        if (!token) {
            if (typeof Notification !== 'undefined' && Notification.permission === 'denied') {
                setPermissionDeniedUid(uid);
            } else {
                setTokenErrorUid(uid);
            }
            return false;
        }

        // Store token in Firestore — document ID is the token itself for easy upsert
        await setDoc(doc(db, 'fcmTokens', token), {
            userId: uid,
            token,
            platform: 'web',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
        });
        setTokenForUid(uid);
        if (profile?.notificationsEnabled !== true) {
            setAlertOnlyTokenUid(uid);
        }
        return true;
    }, [uid, profile?.notificationsEnabled]);

    const deleteUserTokens = useCallback(async (): Promise<void> => {
        if (!uid) return;
        const q = query(collection(db, 'fcmTokens'), where('userId', '==', uid));
        const snap = await getDocs(q);
        await Promise.all(snap.docs.map((d) => deleteDoc(d.ref)));
        setTokenForUid(null);
        setAlertOnlyTokenUid(null);
    }, [uid]);

    const ensurePushToken = useCallback(async (): Promise<boolean> => {
        if (!uid) return false;
        setIsActionLoading(true);
        setPermissionDeniedUid(null);
        setTokenErrorUid(null);
        try {
            return await acquireOrReuseToken();
        } catch (err) {
            console.error('Failed to ensure push token:', err);
            setTokenErrorUid(uid);
            return false;
        } finally {
            setIsActionLoading(false);
        }
    }, [uid, acquireOrReuseToken]);

    const cleanupUnusedToken = useCallback(async (keepToken: boolean): Promise<void> => {
        if (!uid || keepToken) return;
        setIsActionLoading(true);
        try {
            await deleteUserTokens();
        } catch (err) {
            console.error('Failed to clean up unused FCM token:', err);
        } finally {
            setIsActionLoading(false);
        }
    }, [uid, deleteUserTokens]);

    const enable = useCallback(async () => {
        if (!uid) return;
        setIsActionLoading(true);
        setPermissionDeniedUid(null);
        setTokenErrorUid(null);
        try {
            const ok = await acquireOrReuseToken();
            if (!ok) return;
            // notificationsEnabled on the profile is the source of truth the
            // weeklyDigest Cloud Function checks before sending, separate
            // from token presence (a stale token shouldn't imply consent).
            await updateProfile({ notificationsEnabled: true });
            setAlertOnlyTokenUid(null);
        } catch (err) {
            console.error('Failed to enable notifications:', err);
            setTokenErrorUid(uid);
        } finally {
            setIsActionLoading(false);
        }
    }, [uid, acquireOrReuseToken, updateProfile]);

    const priceDropAlertsEnabled = Boolean(profile?.priceDropAlertsEnabled);

    const disable = useCallback(async () => {
        if (!uid) return;
        setIsActionLoading(true);
        try {
            await updateProfile({ notificationsEnabled: false });
            if (!priceDropAlertsEnabled) {
                await deleteUserTokens();
            }
        } catch (err) {
            console.error('Failed to disable notifications:', err);
        } finally {
            setIsActionLoading(false);
        }
    }, [uid, priceDropAlertsEnabled, updateProfile, deleteUserTokens]);

    // When price-drop alerts own the shared token and weekly digest was never
    // explicitly opted into (notificationsEnabled !== true), keep weekly digest off.
    const isEnabled = Boolean(
        uid &&
            hasToken &&
            (profile?.notificationsEnabled === true ||
                (!isAlertOnlyToken && profile?.notificationsEnabled !== false && !profile?.priceDropAlertsEnabled)),
    );

    return {
        isEnabled,
        isLoading,
        permissionDenied,
        tokenError,
        enable,
        disable,
        ensurePushToken,
        cleanupUnusedToken,
    };
}
