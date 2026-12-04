import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { clearAccessibleCookies } from './sessionRefresh';
import {
  formatGoogleSignInError,
  isFirebasePendingPromiseAssertion,
} from '../utils/firebaseAuthErrors';

export { formatGoogleSignInError, isFirebasePendingPromiseAssertion };

const CUSTOM_AUTH_DOMAIN = 'auth.trytastytrek.com';

const app = initializeApp({
  ...firebaseConfig,
  authDomain: CUSTOM_AUTH_DOMAIN,
});

export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

void testConnection();

let popupAssertionGuardInstalled = false;

function installFirebasePopupAssertionGuard(): void {
  if (popupAssertionGuardInstalled || typeof window === 'undefined') return;
  popupAssertionGuardInstalled = true;

  // @firebase/auth's AuthEventManager invokes async PopupOperation.onAuthEvent()
  // without catching rejections; if the SDK's popup-close/COOP timer clears
  // pendingPromise while signInWithIdp is still in flight, onAuthEvent emits an
  // orphaned "Pending promise was never set" rejection even when sign-in succeeds.
  window.addEventListener('unhandledrejection', (event) => {
    if (isFirebasePendingPromiseAssertion(event.reason)) {
      event.preventDefault();
    }
  });

  window.addEventListener('error', (event) => {
    if (
      isFirebasePendingPromiseAssertion(event.error) ||
      isFirebasePendingPromiseAssertion(event.message)
    ) {
      event.preventDefault();
    }
  });
}

installFirebasePopupAssertionGuard();

function waitForAuthUserAfterPopupRace(timeoutMs = 1200): Promise<User | null> {
  if (auth.currentUser) {
    return Promise.resolve(auth.currentUser);
  }
  return new Promise((resolve) => {
    let settled = false;
    let unsubscribe: (() => void) | null = null;
    const finish = (user: User | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timerId);
      unsubscribe?.();
      resolve(user);
    };
    const timerId = window.setTimeout(() => {
      finish(auth.currentUser ?? null);
    }, timeoutMs);
    unsubscribe = onAuthStateChanged(auth, (user) => {
      if (user) {
        finish(user);
      }
    });
  });
}

let activeGoogleSignInPromise: Promise<User | null> | null = null;

export function signInWithGoogle(): Promise<User | null> {
  if (activeGoogleSignInPromise) {
    return activeGoogleSignInPromise;
  }

  // Trigger signInWithPopup synchronously inside the click gesture turn
  // so Safari/Firefox/iOS retain popup permission and never overlap PopupOperations.
  const popupPromise = signInWithPopup(auth, googleProvider);

  const trackedPromise = popupPromise
    .then((result) => result.user)
    .catch(async (error: unknown): Promise<User | null> => {
      const code =
        error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
          ? (error as { code: string }).code
          : undefined;

      const isPopupRaceOrClose =
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        isFirebasePendingPromiseAssertion(error);

      if (isPopupRaceOrClose) {
        const recoveredUser = await waitForAuthUserAfterPopupRace(1200);
        if (recoveredUser) {
          return recoveredUser;
        }
        if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
          return null;
        }
        throw new Error(
          'Sign-in was interrupted before completing. Please click Continue with Google again.'
        );
      }

      throw error;
    })
    .finally(() => {
      if (activeGoogleSignInPromise === trackedPromise) {
        activeGoogleSignInPromise = null;
      }
    });

  activeGoogleSignInPromise = trackedPromise;
  return trackedPromise;
}

export async function signOutCloud(): Promise<void> {
  await signOut(auth);
  clearAccessibleCookies();
}
