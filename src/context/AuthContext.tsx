// src/context/AuthContext.tsx
import { createContext, JSX, useState, useEffect, useContext, useMemo, useCallback, ReactNode } from 'react';
// Import User type from firebase/auth
import { onAuthStateChanged, User } from "firebase/auth";
import { doc, setDoc, onSnapshot } from "firebase/firestore";
import { parseDoc, userProfileSchema } from "../firebase/converters";
import { setUserProperties } from "firebase/analytics";
import { auth, db, analytics, signInWithGoogle, logout } from '../firebase/config';
import type { DistanceUnit, EfficiencyUnit } from '@fuelog/core';

/** User preferences and profile data stored in Firestore */
export interface UserProfile {
  homeCurrency: string;
  efficiencyUnit?: EfficiencyUnit;
  distanceUnit?: DistanceUnit;
  tester_group: boolean;
  /** Optional monthly fuel spend budget, in homeCurrency. Unset = no budget alerts. */
  monthlyBudget?: number;
  /** Whether the user has opted in to the weekly fuel digest push notification. */
  notificationsEnabled?: boolean;
  /** Whether the user has opted in to station price-drop push alerts. */
  priceDropAlertsEnabled?: boolean;
  /** Percentage drop below 90-day station median required to trigger an alert. */
  priceDropThresholdPct?: number;
  /** Whether the one-time CSV import onboarding prompt has been shown/dismissed. */
  hasSeenImportOnboarding?: boolean;
}

// Define the shape of the context value
interface AuthContextType {
  user: User | null; // Firebase User object or null
  profile: UserProfile | null; // Custom profile data
  loading: boolean;
  login: () => Promise<void>; // Adjust return type if needed based on signInWithGoogle
  logout: () => Promise<void>;
  updateProfile: (updates: Partial<UserProfile>) => Promise<void>;
}

// Create the context with an initial value of null or a default shape
const AuthContext = createContext<AuthContextType | null>(null);
export default AuthContext

// Define props for the provider component
interface AuthProviderProps {
  children: ReactNode; // Type for children prop
}

const DEFAULT_PROFILE: UserProfile = {
  homeCurrency: 'EUR',
  tester_group: false,
};

// Create a provider component
export function AuthProvider({ children }: AuthProviderProps): JSX.Element {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  useEffect(() => {
    let unsubscribeProfile: (() => void) | undefined;

    const unsubscribeAuth = onAuthStateChanged(auth, async (currentUser: User | null) => {
      setUser(currentUser);
      // Always drop the previous user's listener first, so switching accounts
      // (A -> B) can't leave A's profile snapshot feeding B's session.
      if (unsubscribeProfile) { unsubscribeProfile(); unsubscribeProfile = undefined; }

      if (currentUser) {
        // Clear any prior account's profile before attaching the new snapshot
        // so switching accounts (A -> B) never briefly renders A's preferences.
        setProfile(null);
        const profileRef = doc(db, "userProfiles", currentUser.uid);
        unsubscribeProfile = onSnapshot(profileRef, async (docSnap) => {
          const profileData: UserProfile = docSnap.exists()
            ? (parseDoc(userProfileSchema, 'userProfile', docSnap.id, docSnap.data()) as UserProfile)
            : DEFAULT_PROFILE;

          if (!docSnap.exists()) {
            setDoc(profileRef, DEFAULT_PROFILE);
          }

          setProfile(profileData);

          const analyticsInstance = await analytics;
          if (analyticsInstance) {
            setUserProperties(analyticsInstance, { tester_group: String(profileData.tester_group) });
          }
          setLoading(false);
        }, (error) => {
          console.error("Profile Snapshot Error:", error);
          if (error.code === 'permission-denied') {
            console.warn("Firestore rules might be missing for userProfiles collection.");
          }
          setLoading(false);
        });
        // Do not block app boot waiting for Firestore profile hydration.
        setLoading(false);
      } else {
        setProfile(null);
        setLoading(false);
      }
    });

    return () => {
      unsubscribeAuth();
      if (unsubscribeProfile) unsubscribeProfile();
    };
  }, []);

  const updateProfile = useCallback(async (updates: Partial<UserProfile>) => {
    if (!user) return;
    const profileRef = doc(db, "userProfiles", user.uid);
    // Merge only the changed fields: spreading the in-memory profile could
    // write back stale values over a newer server copy.
    await setDoc(profileRef, updates, { merge: true });
  }, [user]);

  // Memoized context value with the defined type
  const value: AuthContextType = useMemo(() => ({
    user,
    profile,
    loading,
    login: signInWithGoogle,
    logout: logout, // Correctly reference the imported logout function
    updateProfile
  }), [user, profile, loading, updateProfile]);

  // Render children unconditionally so consumers (e.g. AppContent) can render
  // their own loading state while initial auth resolution is in flight.
  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

// Custom hook to consume the AuthContext
// Ensures the context is used within a provider and returns the defined type
// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (context === null) {
    // Provides a helpful error message if used outside of the provider
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
