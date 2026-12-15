// src/firebase/config.ts
import { initializeApp, FirebaseApp, FirebaseOptions } from "firebase/app";
import { getAnalytics, Analytics, isSupported } from "firebase/analytics";
import { getPerformance, FirebasePerformance } from "firebase/performance";
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  Auth,
  connectAuthEmulator,
} from "firebase/auth";
// Import updated Firestore functions and types for persistence
import {
    initializeFirestore, // Use initializeFirestore instead of getFirestore
    Firestore,
    persistentLocalCache, // Factory for persistent cache settings
    persistentSingleTabManager, // Use single tab manager (most common for web)
    // persistentMultipleTabManager // Alternative if multi-tab support needed
    FirestoreSettings, // Type for settings object
    connectFirestoreEmulator,
} from "firebase/firestore";
import { getStorage, FirebaseStorage } from "firebase/storage";
import { getFunctions, Functions } from "firebase/functions";

// Config interface (remains the same)
interface FirebaseConfig {
  apiKey: string | undefined;
  authDomain: string | undefined;
  projectId: string | undefined;
  storageBucket: string | undefined;
  messagingSenderId: string | undefined;
  appId: string | undefined;
  measurementId: string | undefined;
}

// Load environment variables (remains the same)
const firebaseConfig: FirebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID,
};

// Input Validation (remains the same)
if (!firebaseConfig.apiKey || !firebaseConfig.projectId) {
  console.error("Firebase configuration is missing or incomplete.");
  // Handle error appropriately
}

// Initialize Firebase App (remains the same)
const app: FirebaseApp = initializeApp(firebaseConfig as FirebaseOptions);

// Initialize Firebase Auth (remains the same)
const auth: Auth = getAuth(app);

// Initialize Firebase Storage
const storage: FirebaseStorage = getStorage(app);

// Initialize Cloud Functions client (for callable functions like sendTestNotification)
const functions: Functions = getFunctions(app);

// --- Initialize Firestore with Offline Persistence Settings ---
let db: Firestore; // Declare db variable

try {
  // Define the settings for Firestore, enabling offline persistence
  const firestoreSettings: FirestoreSettings = {
    // Use persistentLocalCache with persistentSingleTabManager
    // This enables IndexedDB persistence for the current browser tab.
    localCache: persistentLocalCache({ tabManager: persistentSingleTabManager({}) })
    // If you needed multi-tab offline sync (more complex), you might use:
    // localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
  };

  // Initialize Firestore WITH the settings object
  db = initializeFirestore(app, firestoreSettings);
  console.log("Firestore initialized with offline persistence enabled.");

} catch (error: unknown) {
  // Catch potential errors during initialization (e.g., persistence unavailable)
  console.error("Firestore initialization with persistence failed:", error);
  // Fallback: Initialize Firestore without persistence if enabling fails
  // This allows the app to continue working online.
  console.warn("Falling back to initializing Firestore without offline persistence.");
  db = initializeFirestore(app, {}); // Initialize with default settings
}
// --- End Firestore Initialization ---

// --- Local emulators (E2E tests only) ---
// Builds made with VITE_USE_EMULATORS=true talk to the Firebase Auth and
// Firestore emulators and expose a tiny test hook. The flag is a build-time
// constant, so production bundles contain none of this.
if (import.meta.env.VITE_USE_EMULATORS === 'true') {
  const authPort = Number(import.meta.env.VITE_AUTH_EMULATOR_PORT) || 9099;
  const firestorePort = Number(import.meta.env.VITE_FIRESTORE_EMULATOR_PORT) || 8080;
  connectAuthEmulator(auth, `http://127.0.0.1:${authPort}`, { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', firestorePort);
  import('./e2eHooks').then(m => m.installE2EHooks(auth, db));
}


// Initialize Firebase Analytics (only in environments that support it)
// Exported as a Promise so consumers can await or .then() to get the instance.
const analytics: Promise<Analytics | null> = isSupported().then(supported =>
  supported ? getAnalytics(app) : null
);

// Initialize Firebase Performance Monitoring — auto-instruments all fetch() calls.
// Reuses the same isSupported() guard as Analytics.
const perf: Promise<FirebasePerformance | null> = isSupported().then(supported =>
  supported ? getPerformance(app) : null
);

// Google Auth Provider (remains the same)
const googleProvider: GoogleAuthProvider = new GoogleAuthProvider();


// --- Authentication Functions ---
const signInWithGoogle = async (): Promise<void> => {
  try {
    await signInWithPopup(auth, googleProvider);
  } catch (error) {
    console.error("Google Sign-In Error:", error);
    throw error;
  }
};

const logout = async (): Promise<void> => {
  try {
    await signOut(auth);
    console.log("User signed out successfully.");
  } catch (error) {
    console.error("Sign Out Error:", error);
    throw error;
  }
};

// Export the necessary instances and functions
export {
  app,
  auth,
  db,
  storage,
  functions,
  analytics,
  perf,
  googleProvider,
  signInWithGoogle,
  logout,
};
