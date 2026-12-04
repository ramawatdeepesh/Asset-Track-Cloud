const FIREBASE_PENDING_PROMISE_NEEDLE = 'Pending promise was never set';

export function isFirebasePendingPromiseAssertion(error: unknown): boolean {
  if (!error) return false;
  const message =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? error.message
        : typeof error === 'object' &&
            'message' in error &&
            typeof (error as { message?: unknown }).message === 'string'
          ? (error as { message: string }).message
          : String(error);
  return message.includes(FIREBASE_PENDING_PROMISE_NEEDLE);
}

export function formatGoogleSignInError(error: unknown): string | null {
  const code =
    error &&
    typeof error === 'object' &&
    'code' in error &&
    typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : undefined;

  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return null;
  }
  if (isFirebasePendingPromiseAssertion(error)) {
    return 'Sign-in was interrupted before completing. Please click Continue with Google again.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Your browser blocked the Google sign-in popup. Please allow popups for this site and try again.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error while signing in with Google. Please check your connection and try again.';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'This domain is not yet authorized for Firebase Authentication. Please verify Authorized Domains in Firebase Console.';
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return 'Unable to sign in with Google right now. Please try again.';
}
