export const CURRENT_CONSENT_VERSION = '2026-11-28-v1';

const CONSENT_STORAGE_KEY = 'asset_track_user_consent_v1';

export interface UserConsentRecord {
  version: string;
  acceptedAtIso: string;
}

function isValidConsentRecord(raw: unknown): raw is UserConsentRecord {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as Record<string, unknown>;
  return (
    candidate.version === CURRENT_CONSENT_VERSION &&
    typeof candidate.acceptedAtIso === 'string' &&
    candidate.acceptedAtIso.length >= 10 &&
    candidate.acceptedAtIso.length <= 64
  );
}

export function getStoredUserConsent(): UserConsentRecord | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(CONSENT_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isValidConsentRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function hasAcceptedCurrentConsent(): boolean {
  return getStoredUserConsent() !== null;
}

export function saveUserConsentAcceptance(now: Date = new Date()): UserConsentRecord {
  const record: UserConsentRecord = {
    version: CURRENT_CONSENT_VERSION,
    acceptedAtIso: now.toISOString(),
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify(record));
    } catch {
      // Ignore storage errors in restricted private browsing modes
    }
  }
  return record;
}

export function clearStoredUserConsent(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(CONSENT_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}
