import { Capacitor } from '@capacitor/core';
import {
  base64ToBytes,
  base64UrlToUint8Array,
  bufferToBase64Url,
  bytesToBase64,
  clearActiveSessionDek,
  constantTimeEqualString,
  deleteBiometricDekFromNativeKeystore,
  deriveLegacyV1PinHashHex,
  generateDekBytes,
  getRandomBytes,
  importDekCryptoKey,
  isNativeKeystoreAvailable,
  KEYSTORE_HMAC_KEY,
  readBiometricDekFromNativeKeystore,
  readProtectedSecretFromNativeKeystore,
  requireWebCrypto,
  saveBiometricDekToNativeKeystore,
  saveProtectedSecretToNativeKeystore,
  setActiveSessionDek,
  toArrayBuffer,
  unwrapDekWithPin,
  unwrapDekWithRecoverySecret,
  wrapDekWithPin,
  wrapDekWithRecoverySecret,
  WrappedDekRecord,
  zeroizeBytes,
} from './cryptoVault';
import {
  hasIndexedDb,
  idbDelete,
  idbGet,
  idbPut,
  KEYRING_AUTH_META_KEY,
  KEYRING_HMAC_KEY,
  KEYRING_LOCKOUT_KEY,
  KEYRING_WEBAUTHN_DEK_KEY,
  STORE_VAULT_KEYRING,
} from './vaultDb';

export interface SecurityQuestionOption {
  id: string;
  prompt: string;
}

export interface SecurityQuestionAnswerInput {
  questionId: string;
  answer: string;
}

export interface SecurityRecoveryMetadata {
  version: 1;
  questions: SecurityQuestionOption[];
  wrappedDek: WrappedDekRecord;
  updatedAtIso: string;
}

export const SECURITY_QUESTIONS: readonly SecurityQuestionOption[] = [
  { id: 'first_school', prompt: 'What was the name of your first school?' },
  { id: 'birth_city', prompt: 'In which city or town were you born?' },
  { id: 'mother_maiden', prompt: "What is your mother's maiden name or hometown?" },
  { id: 'first_vehicle', prompt: 'What was the model of your first vehicle or bike?' },
  { id: 'favorite_teacher', prompt: 'What was the name of your favorite school teacher?' },
  { id: 'childhood_friend', prompt: 'What is the first name of your childhood best friend?' },
  { id: 'first_property_city', prompt: 'In which city or area was your first property or job?' },
  { id: 'pet_or_nickname', prompt: 'What was your childhood nickname or first pet name?' },
] as const;

export const REQUIRED_SECURITY_QUESTION_COUNT = 2;

export interface LocalAuthMetadata {
  version: 2 | 1;
  workspaceId: string;
  workspaceName: string;
  pinLength: number;
  biometricsEnabled: boolean;
  webAuthnCredentialId?: string;
  wrappedDek?: WrappedDekRecord;
  securityRecovery?: SecurityRecoveryMetadata;
  /** Legacy v1 fields — present only prior to Phase 2 vault migration verification */
  pinSaltHex?: string;
  pinHashHex?: string;
  legalConsentVersion?: string;
  legalConsentAcceptedAtIso?: string;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface BiometricAvailability {
  available: boolean;
  label: 'Face ID' | 'Fingerprint' | 'Device Biometrics';
  kind: 'native' | 'webauthn' | 'none';
}

export interface LockoutRecord {
  failedAttempts: number;
  consecutiveFailures: number;
  lockoutUntilMs: number;
  hmacB64: string;
}

export interface WebAuthnWrappedDekRecord {
  wrappingKey: CryptoKey;
  wrappedDekBuf: ArrayBuffer;
  ivB64: string;
}

const LEGACY_AUTH_META_STORAGE_KEY = 'asset_track_local_auth_v1';
const LEGACY_LOCKOUT_STORAGE_KEY = 'asset_track_local_lockout_v1';
const MAX_ATTEMPTS_PER_WINDOW = 5;

let memoryHmacKeyBytes: Uint8Array | null = null;
let cachedAuthMeta: LocalAuthMetadata | null = null;
let cachedLockout: { failedAttempts: number; consecutiveFailures: number; lockoutUntilMs: number } = {
  failedAttempts: 0,
  consecutiveFailures: 0,
  lockoutUntilMs: 0,
};

function computeCooldownMs(consecutiveFailures: number): number {
  if (consecutiveFailures < MAX_ATTEMPTS_PER_WINDOW) return 0;
  if (consecutiveFailures >= 10) return 300_000; // 5 minutes
  if (consecutiveFailures >= 8) return 120_000;  // 2 minutes
  if (consecutiveFailures >= 6) return 60_000;   // 1 minute
  return 30_000;                                 // 30 seconds at attempt 5
}

function readLegacyLocalStorage(key: string): string | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(key);
    }
  } catch {
    // ignore storage access issues
  }
  return null;
}

export function purgeLegacyAuthLocalStorage(): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(LEGACY_AUTH_META_STORAGE_KEY);
      window.localStorage.removeItem(LEGACY_LOCKOUT_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

async function getOrCreateHmacKey(): Promise<CryptoKey> {
  const { subtle } = requireWebCrypto();

  if (!memoryHmacKeyBytes) {
    // Prefer native Android Keystore / iOS Keychain if available
    const nativeSecret = await readProtectedSecretFromNativeKeystore(KEYSTORE_HMAC_KEY);
    if (nativeSecret) {
      memoryHmacKeyBytes = base64ToBytes(nativeSecret);
    }
  }

  if (!memoryHmacKeyBytes && hasIndexedDb()) {
    const storedB64 = await idbGet<string>(STORE_VAULT_KEYRING, KEYRING_HMAC_KEY).catch(() => null);
    if (typeof storedB64 === 'string' && storedB64.length > 0) {
      memoryHmacKeyBytes = base64ToBytes(storedB64);
    }
  }

  if (!memoryHmacKeyBytes) {
    const generated = getRandomBytes(32);
    const b64 = bytesToBase64(generated);
    memoryHmacKeyBytes = generated;
    await saveProtectedSecretToNativeKeystore(KEYSTORE_HMAC_KEY, b64);
    if (hasIndexedDb()) {
      await idbPut(STORE_VAULT_KEYRING, KEYRING_HMAC_KEY, b64).catch(() => {});
    }
  }

  return subtle.importKey(
    'raw',
    toArrayBuffer(memoryHmacKeyBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

async function signLockoutRecord(payload: {
  failedAttempts: number;
  consecutiveFailures: number;
  lockoutUntilMs: number;
}): Promise<string> {
  const { subtle } = requireWebCrypto();
  const key = await getOrCreateHmacKey();
  const canonical = new TextEncoder().encode(
    `lockout:v2:${payload.failedAttempts}:${payload.consecutiveFailures}:${payload.lockoutUntilMs}`
  );
  const sig = await subtle.sign('HMAC', key, toArrayBuffer(canonical));
  return bytesToBase64(new Uint8Array(sig));
}

async function persistLockoutRecord(payload: {
  failedAttempts: number;
  consecutiveFailures: number;
  lockoutUntilMs: number;
}): Promise<void> {
  cachedLockout = { ...payload };
  const hmacB64 = await signLockoutRecord(payload);
  const record: LockoutRecord = { ...payload, hmacB64 };
  if (hasIndexedDb()) {
    await idbPut(STORE_VAULT_KEYRING, KEYRING_LOCKOUT_KEY, record);
  }
}

export async function loadLockoutState(): Promise<{
  failedAttempts: number;
  consecutiveFailures: number;
  lockoutUntilMs: number;
  remainingSeconds: number;
}> {
  if (hasIndexedDb()) {
    const record = await idbGet<LockoutRecord>(STORE_VAULT_KEYRING, KEYRING_LOCKOUT_KEY).catch(
      () => null
    );
    if (record && typeof record.hmacB64 === 'string') {
      const expectedSig = await signLockoutRecord({
        failedAttempts: Number(record.failedAttempts || 0),
        consecutiveFailures: Number(record.consecutiveFailures || 0),
        lockoutUntilMs: Number(record.lockoutUntilMs || 0),
      });
      if (!constantTimeEqualString(expectedSig, record.hmacB64)) {
        // Tampered lockout record detected -> enforce full cooldown conservatively
        const safeUntil = Date.now() + 300_000;
        cachedLockout = { failedAttempts: 0, consecutiveFailures: 10, lockoutUntilMs: safeUntil };
        return {
          ...cachedLockout,
          remainingSeconds: 300,
        };
      }
      cachedLockout = {
        failedAttempts: Number(record.failedAttempts || 0),
        consecutiveFailures: Number(record.consecutiveFailures || 0),
        lockoutUntilMs: Number(record.lockoutUntilMs || 0),
      };
    } else {
      cachedLockout = { failedAttempts: 0, consecutiveFailures: 0, lockoutUntilMs: 0 };
    }
  }

  const now = Date.now();
  const remainingSeconds =
    cachedLockout.lockoutUntilMs > now
      ? Math.ceil((cachedLockout.lockoutUntilMs - now) / 1000)
      : 0;
  return {
    ...cachedLockout,
    remainingSeconds,
  };
}

export function getLockoutState(): {
  failedAttempts: number;
  lockoutUntilMs: number;
  remainingSeconds: number;
} {
  const now = Date.now();
  const remainingSeconds =
    cachedLockout.lockoutUntilMs > now
      ? Math.ceil((cachedLockout.lockoutUntilMs - now) / 1000)
      : 0;
  return {
    failedAttempts: cachedLockout.failedAttempts,
    lockoutUntilMs: cachedLockout.lockoutUntilMs,
    remainingSeconds,
  };
}

async function clearLockoutState(): Promise<void> {
  cachedLockout = { failedAttempts: 0, consecutiveFailures: 0, lockoutUntilMs: 0 };
  if (hasIndexedDb()) {
    await idbDelete(STORE_VAULT_KEYRING, KEYRING_LOCKOUT_KEY).catch(() => {});
  }
}

export async function loadLocalAuthMetadata(): Promise<LocalAuthMetadata | null> {
  if (hasIndexedDb()) {
    const storedV2 = await idbGet<LocalAuthMetadata>(
      STORE_VAULT_KEYRING,
      KEYRING_AUTH_META_KEY
    ).catch(() => null);
    if (
      storedV2 &&
      storedV2.version === 2 &&
      storedV2.wrappedDek &&
      typeof storedV2.workspaceId === 'string'
    ) {
      cachedAuthMeta = storedV2;
      return storedV2;
    }
  }

  // Legacy v1 detection (kept readable strictly until Phase 2 migration verifies v2)
  const rawLegacy = readLegacyLocalStorage(LEGACY_AUTH_META_STORAGE_KEY);
  if (rawLegacy) {
    try {
      const parsed = JSON.parse(rawLegacy) as Partial<LocalAuthMetadata>;
      if (
        parsed &&
        (parsed.version === undefined || parsed.version === 1) &&
        typeof parsed.pinHashHex === 'string' &&
        typeof parsed.pinSaltHex === 'string' &&
        typeof parsed.workspaceId === 'string'
      ) {
        const legacyMeta: LocalAuthMetadata = {
          version: 1,
          workspaceId: parsed.workspaceId,
          workspaceName: parsed.workspaceName || 'My Rental Portfolio',
          pinLength: Number(parsed.pinLength || 4),
          biometricsEnabled: Boolean(parsed.biometricsEnabled),
          webAuthnCredentialId: parsed.webAuthnCredentialId,
          pinSaltHex: parsed.pinSaltHex,
          pinHashHex: parsed.pinHashHex,
          createdAtIso: parsed.createdAtIso || new Date().toISOString(),
          updatedAtIso: parsed.updatedAtIso || new Date().toISOString(),
        };
        cachedAuthMeta = legacyMeta;
        return legacyMeta;
      }
    } catch {
      // ignore corrupt legacy auth JSON
    }
  }

  cachedAuthMeta = null;
  return null;
}

export function getLocalAuthMetadata(): LocalAuthMetadata | null {
  if (cachedAuthMeta) return cachedAuthMeta;
  const rawLegacy = readLegacyLocalStorage(LEGACY_AUTH_META_STORAGE_KEY);
  if (!rawLegacy) return null;
  try {
    const parsed = JSON.parse(rawLegacy) as LocalAuthMetadata;
    if (
      parsed &&
      (parsed.version === undefined || parsed.version === 1) &&
      parsed.pinHashHex &&
      parsed.pinSaltHex
    ) {
      const normalized: LocalAuthMetadata = { ...parsed, version: 1 };
      cachedAuthMeta = normalized;
      return normalized;
    }
  } catch {
    // ignore
  }
  return null;
}

async function saveV2AuthMetadata(meta: LocalAuthMetadata): Promise<void> {
  if (meta.version !== 2 || !meta.wrappedDek) {
    throw new Error('Only v2 wrapped-DEK auth metadata can be persisted to vault_keyring.');
  }
  cachedAuthMeta = meta;
  await idbPut(STORE_VAULT_KEYRING, KEYRING_AUTH_META_KEY, meta);
}

export function validatePinFormat(pin: string): string | null {
  if (!/^\d{4,6}$/.test(pin)) {
    return 'Passcode must be 4 to 6 digits.';
  }
  return null;
}

export function normalizeSecurityAnswer(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function validateSecurityQuestions(
  inputs: SecurityQuestionAnswerInput[]
): SecurityQuestionOption[] {
  if (!Array.isArray(inputs) || inputs.length !== REQUIRED_SECURITY_QUESTION_COUNT) {
    throw new Error(`Select and answer ${REQUIRED_SECURITY_QUESTION_COUNT} security questions.`);
  }
  const seen = new Set<string>();
  const resolved: SecurityQuestionOption[] = [];

  for (let i = 0; i < inputs.length; i += 1) {
    const item = inputs[i];
    const match = SECURITY_QUESTIONS.find((q) => q.id === item.questionId);
    if (!match) {
      throw new Error(`Choose a valid security question for Question ${i + 1}.`);
    }
    if (seen.has(match.id)) {
      throw new Error('Please choose two different security questions.');
    }
    seen.add(match.id);
    const normalized = normalizeSecurityAnswer(item.answer || '');
    if (normalized.length < 2) {
      throw new Error(`Answer for Question ${i + 1} must be at least 2 characters.`);
    }
    resolved.push({ id: match.id, prompt: match.prompt });
  }

  return resolved;
}

export function buildCanonicalRecoverySecret(
  inputs: SecurityQuestionAnswerInput[]
): string {
  return `v1|${inputs
    .map((item) => `${item.questionId}=${normalizeSecurityAnswer(item.answer || '')}`)
    .join('|')}`;
}

function isInsideIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, ms);
    promise
      .then((res) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(res);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(fallback);
        }
      });
  });
}

async function tryEnrollWebAuthnWithDek(
  workspaceName: string,
  dekBytes: Uint8Array
): Promise<string | null> {
  if (
    typeof window === 'undefined' ||
    isInsideIframe() ||
    !window.isSecureContext ||
    !navigator.credentials ||
    !('PublicKeyCredential' in window)
  ) {
    return null;
  }

  try {
    const { subtle } = requireWebCrypto();
    const challenge = getRandomBytes(32);
    const userId = getRandomBytes(16);

    const cred = (await withTimeout(
      navigator.credentials.create({
        publicKey: {
          challenge: toArrayBuffer(challenge),
          rp: { name: 'Asset Track Local Vault' },
          user: {
            id: toArrayBuffer(userId),
            name: workspaceName,
            displayName: workspaceName,
          },
          pubKeyCredParams: [
            { type: 'public-key', alg: -7 },
            { type: 'public-key', alg: -257 },
          ],
          authenticatorSelection: {
            authenticatorAttachment: 'platform',
            userVerification: 'required',
            residentKey: 'preferred',
          },
          timeout: 12_000,
        },
      }),
      12_500,
      null
    )) as PublicKeyCredential | null;

    if (!cred?.rawId) return null;

    // Generate a non-extractable AES-256-GCM wrapping key stored in IDB and bound to WebAuthn check
    const wrappingKey = await subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['wrapKey', 'unwrapKey']
    );
    const sessionDek = await importDekCryptoKey(dekBytes, true);
    const iv = getRandomBytes(12);
    const wrappedDekBuf = await subtle.wrapKey('raw', sessionDek, wrappingKey, {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
    });

    await idbPut<WebAuthnWrappedDekRecord>(STORE_VAULT_KEYRING, KEYRING_WEBAUTHN_DEK_KEY, {
      wrappingKey,
      wrappedDekBuf,
      ivB64: bytesToBase64(iv),
    });

    return bufferToBase64Url(cred.rawId);
  } catch {
    return null;
  }
}

export async function createLocalAuthVault(params: {
  workspaceName: string;
  pin: string;
  enableBiometrics?: boolean;
  securityQuestions?: SecurityQuestionAnswerInput[];
  legalConsentVersion?: string;
  legalConsentAcceptedAtIso?: string;
}): Promise<LocalAuthMetadata> {
  requireWebCrypto();
  const cleanName = params.workspaceName.trim();
  if (cleanName.length < 2) {
    throw new Error('Enter an estate or workspace name (at least 2 characters).');
  }
  const pinErr = validatePinFormat(params.pin);
  if (pinErr) throw new Error(pinErr);

  const resolvedQuestions =
    params.securityQuestions && params.securityQuestions.length > 0
      ? validateSecurityQuestions(params.securityQuestions)
      : null;

  const dekBytes = generateDekBytes();
  try {
    const wrappedDek = await wrapDekWithPin({ dekBytes, pin: params.pin });
    const nowIso = new Date().toISOString();

    let securityRecovery: SecurityRecoveryMetadata | undefined;
    if (resolvedQuestions && params.securityQuestions) {
      const recoverySecret = buildCanonicalRecoverySecret(params.securityQuestions);
      const recoveryWrappedDek = await wrapDekWithRecoverySecret({
        dekBytes,
        recoverySecret,
      });
      securityRecovery = {
        version: 1,
        questions: resolvedQuestions,
        wrappedDek: recoveryWrappedDek,
        updatedAtIso: nowIso,
      };
    }

    let webAuthnCredentialId: string | undefined;
    let biometricsEnabled = Boolean(params.enableBiometrics);

    if (biometricsEnabled) {
      if (isNativeKeystoreAvailable()) {
        try {
          await saveBiometricDekToNativeKeystore(dekBytes, cleanName);
        } catch {
          biometricsEnabled = false;
        }
      } else if (!isInsideIframe()) {
        const enrolled = await tryEnrollWebAuthnWithDek(cleanName, dekBytes);
        if (enrolled) {
          webAuthnCredentialId = enrolled;
        } else {
          biometricsEnabled = false;
        }
      } else {
        biometricsEnabled = false;
      }
    }

    const meta: LocalAuthMetadata = {
      version: 2,
      workspaceId: 'local_vault_primary',
      workspaceName: cleanName,
      pinLength: params.pin.length,
      biometricsEnabled,
      ...(webAuthnCredentialId ? { webAuthnCredentialId } : {}),
      wrappedDek,
      ...(securityRecovery ? { securityRecovery } : {}),
      ...(params.legalConsentVersion
        ? {
            legalConsentVersion: params.legalConsentVersion,
            legalConsentAcceptedAtIso: params.legalConsentAcceptedAtIso || nowIso,
          }
        : {}),
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
    };

    await saveV2AuthMetadata(meta);
    await clearLockoutState();
    const sessionKey = await importDekCryptoKey(dekBytes, false);
    setActiveSessionDek(sessionKey);
    return meta;
  } finally {
    zeroizeBytes(dekBytes);
  }
}

export async function verifyLocalPin(pin: string): Promise<{
  ok: boolean;
  error?: string;
  remainingSeconds?: number;
  upgradedFromV1?: boolean;
}> {
  requireWebCrypto();
  const lockout = await loadLockoutState();
  if (lockout.remainingSeconds > 0) {
    return {
      ok: false,
      remainingSeconds: lockout.remainingSeconds,
      error: `Too many wrong attempts. Try again in ${lockout.remainingSeconds}s.`,
    };
  }

  const meta = (await loadLocalAuthMetadata()) ?? getLocalAuthMetadata();
  if (!meta) {
    return { ok: false, error: 'Local vault not initialized.' };
  }

  // Case A: Standard v2 AES-256-GCM DEK unwrapping
  if (meta.version === 2 && meta.wrappedDek) {
    let dekBytes: Uint8Array | null = null;
    try {
      dekBytes = await unwrapDekWithPin(meta.wrappedDek, pin);
      const sessionKey = await importDekCryptoKey(dekBytes, false);
      setActiveSessionDek(sessionKey);
      await clearLockoutState();
      return { ok: true };
    } catch {
      // Wrong PIN or failed auth tag — record progressive failure below
    } finally {
      if (dekBytes) zeroizeBytes(dekBytes);
    }
  } else if (meta.version === 1 && meta.pinSaltHex && meta.pinHashHex) {
    // Case B: Legacy v1 PBKDF2 unlock -> automatically upgrade auth wrapper to v2 DEK
    const candidateHash = await deriveLegacyV1PinHashHex(pin, meta.pinSaltHex);
    if (constantTimeEqualString(candidateHash, meta.pinHashHex)) {
      const freshDek = generateDekBytes();
      try {
        const wrappedDek = await wrapDekWithPin({ dekBytes: freshDek, pin });
        let bioEnabled = meta.biometricsEnabled;
        if (bioEnabled && isNativeKeystoreAvailable()) {
          try {
            await saveBiometricDekToNativeKeystore(freshDek, meta.workspaceName);
          } catch {
            bioEnabled = false;
          }
        }
        const upgradedMeta: LocalAuthMetadata = {
          version: 2,
          workspaceId: meta.workspaceId,
          workspaceName: meta.workspaceName,
          pinLength: meta.pinLength || pin.length,
          biometricsEnabled: bioEnabled,
          ...(meta.webAuthnCredentialId ? { webAuthnCredentialId: meta.webAuthnCredentialId } : {}),
          wrappedDek,
          createdAtIso: meta.createdAtIso,
          updatedAtIso: new Date().toISOString(),
        };
        await saveV2AuthMetadata(upgradedMeta);
        const sessionKey = await importDekCryptoKey(freshDek, false);
        setActiveSessionDek(sessionKey);
        await clearLockoutState();
        return { ok: true, upgradedFromV1: true };
      } finally {
        zeroizeBytes(freshDek);
      }
    }
  } else {
    return { ok: false, error: 'Vault key metadata is corrupted or missing.' };
  }

  // Handle failed verification with HMAC-protected progressive backoff
  const nextConsecutive = lockout.consecutiveFailures + 1;
  const cooldownMs = computeCooldownMs(nextConsecutive);
  const shouldLock = cooldownMs > 0;
  const nextFailedInWindow = shouldLock ? 0 : (lockout.failedAttempts + 1) % MAX_ATTEMPTS_PER_WINDOW;
  const lockoutUntilMs = shouldLock ? Date.now() + cooldownMs : 0;

  await persistLockoutRecord({
    failedAttempts: nextFailedInWindow,
    consecutiveFailures: nextConsecutive,
    lockoutUntilMs,
  });

  if (shouldLock) {
    const secs = Math.ceil(cooldownMs / 1000);
    return {
      ok: false,
      remainingSeconds: secs,
      error: `Too many wrong attempts. Locked for ${secs}s.`,
    };
  }

  const left = MAX_ATTEMPTS_PER_WINDOW - nextFailedInWindow;
  return {
    ok: false,
    error: `Incorrect passcode (${left} ${left === 1 ? 'attempt' : 'attempts'} left).`,
  };
}

export async function updateLocalPin(params: {
  currentPin: string;
  newPin: string;
}): Promise<LocalAuthMetadata> {
  const verified = await verifyLocalPin(params.currentPin);
  if (!verified.ok) {
    throw new Error(verified.error || 'Current passcode is incorrect.');
  }
  const pinErr = validatePinFormat(params.newPin);
  if (pinErr) throw new Error(pinErr);

  const meta = await loadLocalAuthMetadata();
  if (!meta || meta.version !== 2 || !meta.wrappedDek) {
    throw new Error('Encrypted v2 vault metadata not found.');
  }

  const dekBytes = await unwrapDekWithPin(meta.wrappedDek, params.currentPin);
  try {
    const newWrappedDek = await wrapDekWithPin({ dekBytes, pin: params.newPin });
    const updated: LocalAuthMetadata = {
      ...meta,
      version: 2,
      pinLength: params.newPin.length,
      wrappedDek: newWrappedDek,
      updatedAtIso: new Date().toISOString(),
    };
    await saveV2AuthMetadata(updated);
    const sessionKey = await importDekCryptoKey(dekBytes, false);
    setActiveSessionDek(sessionKey);
    return updated;
  } finally {
    zeroizeBytes(dekBytes);
  }
}

export async function updateLocalSecurityQuestions(params: {
  currentPin: string;
  securityQuestions: SecurityQuestionAnswerInput[];
}): Promise<LocalAuthMetadata> {
  requireWebCrypto();
  const resolvedQuestions = validateSecurityQuestions(params.securityQuestions);

  const verified = await verifyLocalPin(params.currentPin);
  if (!verified.ok) {
    throw new Error(verified.error || 'Current passcode is incorrect.');
  }

  const meta = await loadLocalAuthMetadata();
  if (!meta || meta.version !== 2 || !meta.wrappedDek) {
    throw new Error('Encrypted v2 vault metadata not found.');
  }

  const dekBytes = await unwrapDekWithPin(meta.wrappedDek, params.currentPin);
  try {
    const recoverySecret = buildCanonicalRecoverySecret(params.securityQuestions);
    const recoveryWrappedDek = await wrapDekWithRecoverySecret({
      dekBytes,
      recoverySecret,
    });
    const nowIso = new Date().toISOString();
    const updated: LocalAuthMetadata = {
      ...meta,
      version: 2,
      securityRecovery: {
        version: 1,
        questions: resolvedQuestions,
        wrappedDek: recoveryWrappedDek,
        updatedAtIso: nowIso,
      },
      updatedAtIso: nowIso,
    };
    await saveV2AuthMetadata(updated);
    const sessionKey = await importDekCryptoKey(dekBytes, false);
    setActiveSessionDek(sessionKey);
    return updated;
  } finally {
    zeroizeBytes(dekBytes);
  }
}

export async function recoverLocalPinWithSecurityQuestions(params: {
  answers: SecurityQuestionAnswerInput[];
  newPin: string;
}): Promise<{
  ok: boolean;
  meta?: LocalAuthMetadata;
  error?: string;
  remainingSeconds?: number;
}> {
  requireWebCrypto();
  const lockout = await loadLockoutState();
  if (lockout.remainingSeconds > 0) {
    return {
      ok: false,
      remainingSeconds: lockout.remainingSeconds,
      error: `Too many wrong attempts. Try again in ${lockout.remainingSeconds}s.`,
    };
  }

  const pinErr = validatePinFormat(params.newPin);
  if (pinErr) {
    return { ok: false, error: pinErr };
  }

  const meta = (await loadLocalAuthMetadata()) ?? getLocalAuthMetadata();
  if (!meta || meta.version !== 2 || !meta.wrappedDek) {
    return { ok: false, error: 'Encrypted local vault not found.' };
  }
  if (!meta.securityRecovery || !meta.securityRecovery.wrappedDek) {
    return {
      ok: false,
      error:
        'Security questions are not configured for this vault. Restore an encrypted backup or reset the vault.',
    };
  }

  const expectedQuestions = meta.securityRecovery.questions;
  const orderedAnswers: SecurityQuestionAnswerInput[] = [];
  for (let i = 0; i < expectedQuestions.length; i += 1) {
    const q = expectedQuestions[i];
    const provided = params.answers.find((a) => a.questionId === q.id);
    if (!provided || normalizeSecurityAnswer(provided.answer || '').length < 1) {
      return { ok: false, error: `Please answer Question ${i + 1}.` };
    }
    orderedAnswers.push({ questionId: q.id, answer: provided.answer });
  }

  const recoverySecret = buildCanonicalRecoverySecret(orderedAnswers);
  let dekBytes: Uint8Array | null = null;
  try {
    dekBytes = await unwrapDekWithRecoverySecret(
      meta.securityRecovery.wrappedDek,
      recoverySecret
    );
    const newWrappedDek = await wrapDekWithPin({
      dekBytes,
      pin: params.newPin,
    });
    const nowIso = new Date().toISOString();
    const updated: LocalAuthMetadata = {
      ...meta,
      version: 2,
      pinLength: params.newPin.length,
      wrappedDek: newWrappedDek,
      updatedAtIso: nowIso,
    };
    await saveV2AuthMetadata(updated);
    const sessionKey = await importDekCryptoKey(dekBytes, false);
    setActiveSessionDek(sessionKey);
    await clearLockoutState();
    return { ok: true, meta: updated };
  } catch {
    // Wrong security answers or failed GCM auth tag -> record HMAC-protected progressive lockout
  } finally {
    if (dekBytes) zeroizeBytes(dekBytes);
  }

  const nextConsecutive = lockout.consecutiveFailures + 1;
  const cooldownMs = computeCooldownMs(nextConsecutive);
  const shouldLock = cooldownMs > 0;
  const nextFailedInWindow = shouldLock
    ? 0
    : (lockout.failedAttempts + 1) % MAX_ATTEMPTS_PER_WINDOW;
  const lockoutUntilMs = shouldLock ? Date.now() + cooldownMs : 0;

  await persistLockoutRecord({
    failedAttempts: nextFailedInWindow,
    consecutiveFailures: nextConsecutive,
    lockoutUntilMs,
  });

  if (shouldLock) {
    const secs = Math.ceil(cooldownMs / 1000);
    return {
      ok: false,
      remainingSeconds: secs,
      error: `Too many wrong attempts. Locked for ${secs}s.`,
    };
  }

  const left = MAX_ATTEMPTS_PER_WINDOW - nextFailedInWindow;
  return {
    ok: false,
    error: `Security answers do not match (${left} ${left === 1 ? 'attempt' : 'attempts'} left).`,
  };
}

export async function updateLocalWorkspaceName(
  workspaceName: string
): Promise<LocalAuthMetadata | null> {
  const meta = await loadLocalAuthMetadata();
  if (!meta) return null;
  if (meta.version !== 2 || !meta.wrappedDek) return meta;
  const updated: LocalAuthMetadata = {
    ...meta,
    workspaceName: workspaceName.trim() || meta.workspaceName,
    updatedAtIso: new Date().toISOString(),
  };
  await saveV2AuthMetadata(updated);
  return updated;
}

export async function detectBiometricAvailability(): Promise<BiometricAvailability> {
  try {
    if (isNativeKeystoreAvailable() && Capacitor.isNativePlatform()) {
      const { NativeBiometric, BiometryType } = await import(
        '@capgo/capacitor-native-biometric'
      );
      const res = await withTimeout(NativeBiometric.isAvailable(), 2_500, null);
      if (res && res.isAvailable && res.biometryType !== BiometryType.NONE) {
        const label =
          res.biometryType === BiometryType.FACE_ID ||
          res.biometryType === BiometryType.FACE_AUTHENTICATION
            ? 'Face ID'
            : res.biometryType === BiometryType.TOUCH_ID ||
                res.biometryType === BiometryType.FINGERPRINT
              ? 'Fingerprint'
              : 'Device Biometrics';
        return { available: true, label, kind: 'native' };
      }
      return { available: false, label: 'Device Biometrics', kind: 'none' };
    }

    if (
      typeof window !== 'undefined' &&
      !isInsideIframe() &&
      window.isSecureContext &&
      'PublicKeyCredential' in window &&
      typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function'
    ) {
      const available = await withTimeout(
        PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(),
        1_500,
        false
      );
      if (available) {
        return { available: true, label: 'Device Biometrics', kind: 'webauthn' };
      }
    }
  } catch {
    // graceful fallback when platform capability query fails
  }
  return { available: false, label: 'Device Biometrics', kind: 'none' };
}

export async function toggleLocalBiometrics(
  enable: boolean,
  confirmPin?: string
): Promise<LocalAuthMetadata> {
  const meta = await loadLocalAuthMetadata();
  if (!meta || meta.version !== 2 || !meta.wrappedDek) {
    throw new Error('Encrypted local vault not initialized.');
  }

  if (!enable) {
    await deleteBiometricDekFromNativeKeystore();
    await idbDelete(STORE_VAULT_KEYRING, KEYRING_WEBAUTHN_DEK_KEY).catch(() => {});
    const next: LocalAuthMetadata = {
      ...meta,
      biometricsEnabled: false,
      webAuthnCredentialId: undefined,
      updatedAtIso: new Date().toISOString(),
    };
    await saveV2AuthMetadata(next);
    return next;
  }

  if (!confirmPin) {
    throw new Error('Enter your current device passcode to bind biometrics to your vault key.');
  }
  const pinCheck = await verifyLocalPin(confirmPin);
  if (!pinCheck.ok) {
    throw new Error(pinCheck.error || 'Passcode confirmation failed.');
  }

  const avail = await detectBiometricAvailability();
  if (!avail.available && !isNativeKeystoreAvailable()) {
    throw new Error('Fingerprint / Face ID is not available on this device.');
  }

  const dekBytes = await unwrapDekWithPin(meta.wrappedDek, confirmPin);
  try {
    let webAuthnCredentialId = meta.webAuthnCredentialId;
    if (isNativeKeystoreAvailable()) {
      await saveBiometricDekToNativeKeystore(dekBytes, meta.workspaceName);
    } else if (avail.kind === 'webauthn') {
      const enrolled = await tryEnrollWebAuthnWithDek(meta.workspaceName, dekBytes);
      if (!enrolled) {
        throw new Error('Biometric registration was cancelled or failed.');
      }
      webAuthnCredentialId = enrolled;
    } else {
      throw new Error('Fingerprint / Face ID is not available on this device.');
    }

    const next: LocalAuthMetadata = {
      ...meta,
      biometricsEnabled: true,
      ...(webAuthnCredentialId ? { webAuthnCredentialId } : {}),
      updatedAtIso: new Date().toISOString(),
    };
    await saveV2AuthMetadata(next);
    return next;
  } finally {
    zeroizeBytes(dekBytes);
  }
}

export async function verifyLocalBiometrics(): Promise<{
  ok: boolean;
  error?: string;
}> {
  const lockout = await loadLockoutState();
  if (lockout.remainingSeconds > 0) {
    return {
      ok: false,
      error: `Too many failed attempts. Wait ${lockout.remainingSeconds}s or use recovery.`,
    };
  }

  const meta = await loadLocalAuthMetadata();
  if (!meta || !meta.biometricsEnabled) {
    return { ok: false, error: 'Biometrics is not enabled.' };
  }

  try {
    if (isNativeKeystoreAvailable()) {
      const dekBytes = await readBiometricDekFromNativeKeystore(meta.workspaceName);
      try {
        const sessionKey = await importDekCryptoKey(dekBytes, false);
        setActiveSessionDek(sessionKey);
        await clearLockoutState();
        return { ok: true };
      } finally {
        zeroizeBytes(dekBytes);
      }
    }

    if (isInsideIframe()) {
      return {
        ok: false,
        error: 'Biometric prompt is unavailable in preview mode. Enter your passcode.',
      };
    }

    if (meta.webAuthnCredentialId && navigator.credentials) {
      const { subtle } = requireWebCrypto();
      const challenge = getRandomBytes(32);
      const credIdBytes = base64UrlToUint8Array(meta.webAuthnCredentialId);
      const assertion = await withTimeout(
        navigator.credentials.get({
          publicKey: {
            challenge: toArrayBuffer(challenge),
            allowCredentials: [{ type: 'public-key', id: toArrayBuffer(credIdBytes) }],
            userVerification: 'required',
            timeout: 15_000,
          },
        }),
        15_500,
        null
      );
      if (!assertion) {
        return { ok: false, error: 'Biometric prompt was cancelled.' };
      }

      const wrappedRecord = await idbGet<WebAuthnWrappedDekRecord>(
        STORE_VAULT_KEYRING,
        KEYRING_WEBAUTHN_DEK_KEY
      );
      if (!wrappedRecord?.wrappingKey || !wrappedRecord.wrappedDekBuf) {
        return {
          ok: false,
          error: 'Biometric key binding expired. Enter your passcode to unlock and re-enable.',
        };
      }

      const dekKey = await subtle.unwrapKey(
        'raw',
        wrappedRecord.wrappedDekBuf,
        wrappedRecord.wrappingKey,
        { name: 'AES-GCM', iv: toArrayBuffer(base64ToBytes(wrappedRecord.ivB64)) },
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
      );
      setActiveSessionDek(dekKey);
      await clearLockoutState();
      return { ok: true };
    }

    return { ok: false, error: 'Biometric credential not enrolled. Use your passcode.' };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Biometric verification failed. Use your passcode.',
    };
  }
}

export function lockLocalAuthSession(): void {
  clearActiveSessionDek();
}

export async function resetLocalAuthVault(): Promise<void> {
  clearActiveSessionDek();
  cachedAuthMeta = null;
  memoryHmacKeyBytes = null;
  purgeLegacyAuthLocalStorage();
  await deleteBiometricDekFromNativeKeystore();
  if (hasIndexedDb()) {
    await idbDelete(STORE_VAULT_KEYRING, KEYRING_AUTH_META_KEY).catch(() => {});
    await idbDelete(STORE_VAULT_KEYRING, KEYRING_WEBAUTHN_DEK_KEY).catch(() => {});
    await idbDelete(STORE_VAULT_KEYRING, KEYRING_HMAC_KEY).catch(() => {});
  }
  await clearLockoutState();
}

export async function recordLocalLegalConsent(
  version: string
): Promise<LocalAuthMetadata | null> {
  const existing = (await loadLocalAuthMetadata()) ?? getLocalAuthMetadata();
  if (!existing || existing.version !== 2 || !existing.wrappedDek) {
    return existing;
  }
  const nowIso = new Date().toISOString();
  const updated: LocalAuthMetadata = {
    ...existing,
    legalConsentVersion: version,
    legalConsentAcceptedAtIso: nowIso,
    updatedAtIso: nowIso,
  };
  await saveV2AuthMetadata(updated);
  return updated;
}

export async function wipeLocalAuthMetadataForTestsOnly(): Promise<void> {
  await resetLocalAuthVault();
}
