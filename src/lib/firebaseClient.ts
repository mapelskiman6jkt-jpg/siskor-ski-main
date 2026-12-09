import { initializeApp, getApps, getApp, type FirebaseApp } from 'firebase/app';
import {
  initializeAuth,
  getAuth,
  signInAnonymously,
  onAuthStateChanged,
  indexedDBLocalPersistence,
  browserLocalPersistence,
  inMemoryPersistence,
  type Auth,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

let app: FirebaseApp;
if (getApps().length === 0) {
  app = initializeApp(firebaseConfig);
} else {
  app = getApp();
}

let auth: Auth;
try {
  auth = initializeAuth(app, {
    persistence: [indexedDBLocalPersistence, browserLocalPersistence, inMemoryPersistence],
  });
} catch {
  auth = getAuth(app);
}

export function getAuthInstance(): Auth {
  return auth;
}

let authPromise: Promise<User> | null = null;

/**
 * Ensures an anonymous Firebase user session exists.
 * Deduplicates in-flight requests (preventing multiple anonymous accounts on rerenders or React StrictMode).
 */
export function ensureAnonymousAuth(): Promise<User> {
  if (auth.currentUser) {
    return Promise.resolve(auth.currentUser);
  }
  if (authPromise) {
    return authPromise;
  }

  authPromise = new Promise<User>((resolve, reject) => {
    let resolved = false;

    const unsubscribe = onAuthStateChanged(
      auth,
      async (user) => {
        if (user) {
          if (!resolved) {
            resolved = true;
            unsubscribe();
            authPromise = null;
            resolve(user);
          }
        } else {
          try {
            const cred = await signInAnonymously(auth);
            if (!resolved) {
              resolved = true;
              unsubscribe();
              authPromise = null;
              resolve(cred.user);
            }
          } catch (err) {
            if (!resolved) {
              resolved = true;
              unsubscribe();
              authPromise = null;
              reject(err instanceof Error ? err : new Error('Gagal menghubungkan sesi anonim Firebase.'));
            }
          }
        }
      },
      (error) => {
        if (!resolved) {
          resolved = true;
          unsubscribe();
          authPromise = null;
          reject(error);
        }
      }
    );
  });

  return authPromise;
}

/**
 * Retrieves a valid Firebase ID Token for the current anonymous user.
 */
export async function getFreshIdToken(forceRefresh: boolean = false): Promise<string> {
  const user = await ensureAnonymousAuth();
  return user.getIdToken(forceRefresh);
}

/**
 * Subscribes to auth state changes (used by UI for readiness and user identity).
 */
export function subscribeAuthState(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(auth, callback);
}
