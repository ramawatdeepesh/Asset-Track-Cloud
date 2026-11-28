import { Capacitor } from '@capacitor/core';

export const AES_GCM_KEY_BITS = 256;
export const AES_GCM_IV_BYTES = 12;
export const DEK_BYTES = 32;
export const PBKDF2_WRAP_ITERATIONS = 210_000;
export const PBKDF2_BACKUP_ITERATIONS = 310_000;

export const KEYSTORE_BIOMETRIC_DEK_KEY = 'asset_track.dek.bio.v2';
export const KEYSTORE_HMAC_KEY = 'asset_track.hmac.lockout.v2';
export const KEYSTORE_DEVICE_ID_KEY = 'asset_track.device_id.v2';

export const AAD_DEK_PIN_WRAP = 'asset-track:dek-wrap:pin:v2';
export const AAD_DEK_RECOVERY_WRAP = 'asset-track:dek-wrap:recovery:v2';
export const AAD_VAULT_STATE = 'asset-track:vault:v2';
export const AAD_DOC_PREFIX = 'asset-track:doc:v2:';
export const AAD_BACKUP_V2 = 'asset-track:backup:v2';

export interface WrappedDekRecord {
  version: 2;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  saltB64: string;
  ivB64: string;
  aad: string;
  wrappedDekB64: string;
}

export interface AesGcmEnvelope {
  v: 2;
  alg: 'AES-256-GCM';
  ivB64: string;
  aad: string;
  ciphertextB64: string;
}

export interface NativeKeystoreAdapter {
  setBiometricSecret(key: string, value: string, promptTitle: string): Promise<void>;
  getBiometricSecret(
    key: string,
    opts: { reason: string; title: string; subtitle: string }
  ): Promise<string>;
  deleteSecret(key: string): Promise<void>;
  isSecretSaved(key: string): Promise<boolean>;
  setProtectedSecret(key: string, value: string): Promise<void>;
  getProtectedSecret(key: string): Promise<string | null>;
}

let activeSessionDek: CryptoKey | null = null;
let testKeystoreAdapter: NativeKeystoreAdapter | null = null;

export function setNativeKeystoreAdapterForTests(adapter: NativeKeystoreAdapter | null): void {
  testKeystoreAdapter = adapter;
}

export function requireWebCrypto(): Crypto {
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (!c || typeof c.getRandomValues !== 'function' || !c.subtle) {
    throw new Error(
      'Hardware-accelerated Web Crypto (SubtleCrypto & CSPRNG) is required. Asset Track cannot run without secure cryptography.'
    );
  }
  return c;
}

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function getRandomBytes(length: number): Uint8Array {
  const c = requireWebCrypto();
  const out = new Uint8Array(length);
  c.getRandomValues(out);
  return out;
}

export function zeroizeBytes(bytes: Uint8Array): void {
  bytes.fill(0);
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined' && typeof atob !== 'function') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  if (clean.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error('Invalid hexadecimal encoding.');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bufferToBase64Url(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return bytesToBase64(bytes)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function base64UrlToUint8Array(base64Url: string): Uint8Array {
  const padded = base64Url
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(base64Url.length / 4) * 4, '=');
  return base64ToBytes(padded);
}

export function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function constantTimeEqualString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function makeSecureRandomId(prefix: string): string {
  const randHex = bytesToHex(getRandomBytes(8));
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${safePrefix}_${Date.now()}_${randHex}`;
}

export async function sha256Base64(input: Uint8Array | string): Promise<string> {
  const { subtle } = requireWebCrypto();
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const digest = await subtle.digest('SHA-256', toArrayBuffer(bytes));
  return bytesToBase64(new Uint8Array(digest));
}

export function generateDekBytes(): Uint8Array {
  return getRandomBytes(DEK_BYTES);
}

export async function importDekCryptoKey(
  dekBytes: Uint8Array,
  extractable = false
): Promise<CryptoKey> {
  if (dekBytes.byteLength !== DEK_BYTES) {
    throw new Error('Invalid Data Encryption Key length.');
  }
  const { subtle } = requireWebCrypto();
  return subtle.importKey(
    'raw',
    toArrayBuffer(dekBytes),
    { name: 'AES-GCM', length: AES_GCM_KEY_BITS },
    extractable,
    ['encrypt', 'decrypt']
  );
}

export async function deriveAesGcmKekFromSecret(params: {
  secret: string;
  saltB64: string;
  iterations: number;
  usages?: KeyUsage[];
}): Promise<CryptoKey> {
  const { subtle } = requireWebCrypto();
  const secretBytes = new TextEncoder().encode(params.secret);
  const saltBytes = base64ToBytes(params.saltB64);
  try {
    const baseKey = await subtle.importKey(
      'raw',
      toArrayBuffer(secretBytes),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );
    return await subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: toArrayBuffer(saltBytes),
        iterations: params.iterations,
        hash: 'SHA-256',
      },
      baseKey,
      { name: 'AES-GCM', length: AES_GCM_KEY_BITS },
      false,
      params.usages ?? ['encrypt', 'decrypt']
    );
  } finally {
    zeroizeBytes(secretBytes);
  }
}

export async function wrapDekWithPin(params: {
  dekBytes: Uint8Array;
  pin: string;
  iterations?: number;
}): Promise<WrappedDekRecord> {
  if (params.dekBytes.byteLength !== DEK_BYTES) {
    throw new Error('Invalid DEK size for PIN key wrapping.');
  }
  const { subtle } = requireWebCrypto();
  const iterations = params.iterations ?? PBKDF2_WRAP_ITERATIONS;
  const saltB64 = bytesToBase64(getRandomBytes(16));
  const iv = getRandomBytes(AES_GCM_IV_BYTES);
  const kek = await deriveAesGcmKekFromSecret({
    secret: params.pin,
    saltB64,
    iterations,
    usages: ['encrypt'],
  });
  const aadBytes = new TextEncoder().encode(AAD_DEK_PIN_WRAP);
  const wrappedBuf = await subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aadBytes),
      tagLength: 128,
    },
    kek,
    toArrayBuffer(params.dekBytes)
  );
  return {
    version: 2,
    kdf: 'PBKDF2-SHA256',
    iterations,
    saltB64,
    ivB64: bytesToBase64(iv),
    aad: AAD_DEK_PIN_WRAP,
    wrappedDekB64: bytesToBase64(new Uint8Array(wrappedBuf)),
  };
}

export async function unwrapDekWithPin(
  wrapped: WrappedDekRecord,
  pin: string
): Promise<Uint8Array> {
  if (wrapped.version !== 2 || wrapped.kdf !== 'PBKDF2-SHA256') {
    throw new Error('Unsupported wrapped DEK format.');
  }
  const { subtle } = requireWebCrypto();
  const kek = await deriveAesGcmKekFromSecret({
    secret: pin,
    saltB64: wrapped.saltB64,
    iterations: wrapped.iterations,
    usages: ['decrypt'],
  });
  const iv = base64ToBytes(wrapped.ivB64);
  const aadBytes = new TextEncoder().encode(wrapped.aad || AAD_DEK_PIN_WRAP);
  const ciphertext = base64ToBytes(wrapped.wrappedDekB64);
  const plainBuf = await subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aadBytes),
      tagLength: 128,
    },
    kek,
    toArrayBuffer(ciphertext)
  );
  const dekBytes = new Uint8Array(plainBuf);
  if (dekBytes.byteLength !== DEK_BYTES) {
    zeroizeBytes(dekBytes);
    throw new Error('Unwrapped DEK has unexpected length.');
  }
  return dekBytes;
}

export async function wrapDekWithRecoverySecret(params: {
  dekBytes: Uint8Array;
  recoverySecret: string;
  iterations?: number;
}): Promise<WrappedDekRecord> {
  if (params.dekBytes.byteLength !== DEK_BYTES) {
    throw new Error('Invalid DEK size for recovery key wrapping.');
  }
  const { subtle } = requireWebCrypto();
  const iterations = params.iterations ?? PBKDF2_WRAP_ITERATIONS;
  const saltB64 = bytesToBase64(getRandomBytes(16));
  const iv = getRandomBytes(AES_GCM_IV_BYTES);
  const kek = await deriveAesGcmKekFromSecret({
    secret: params.recoverySecret,
    saltB64,
    iterations,
    usages: ['encrypt'],
  });
  const aadBytes = new TextEncoder().encode(AAD_DEK_RECOVERY_WRAP);
  const wrappedBuf = await subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aadBytes),
      tagLength: 128,
    },
    kek,
    toArrayBuffer(params.dekBytes)
  );
  return {
    version: 2,
    kdf: 'PBKDF2-SHA256',
    iterations,
    saltB64,
    ivB64: bytesToBase64(iv),
    aad: AAD_DEK_RECOVERY_WRAP,
    wrappedDekB64: bytesToBase64(new Uint8Array(wrappedBuf)),
  };
}

export async function unwrapDekWithRecoverySecret(
  wrapped: WrappedDekRecord,
  recoverySecret: string
): Promise<Uint8Array> {
  if (
    wrapped.version !== 2 ||
    wrapped.kdf !== 'PBKDF2-SHA256' ||
    wrapped.aad !== AAD_DEK_RECOVERY_WRAP
  ) {
    throw new Error('Unsupported or mismatched recovery wrapped DEK format.');
  }
  const { subtle } = requireWebCrypto();
  const kek = await deriveAesGcmKekFromSecret({
    secret: recoverySecret,
    saltB64: wrapped.saltB64,
    iterations: wrapped.iterations,
    usages: ['decrypt'],
  });
  const iv = base64ToBytes(wrapped.ivB64);
  const aadBytes = new TextEncoder().encode(AAD_DEK_RECOVERY_WRAP);
  const ciphertext = base64ToBytes(wrapped.wrappedDekB64);
  const plainBuf = await subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aadBytes),
      tagLength: 128,
    },
    kek,
    toArrayBuffer(ciphertext)
  );
  const dekBytes = new Uint8Array(plainBuf);
  if (dekBytes.byteLength !== DEK_BYTES) {
    zeroizeBytes(dekBytes);
    throw new Error('Unwrapped recovery DEK has unexpected length.');
  }
  return dekBytes;
}

export async function encryptBytesWithKey(
  key: CryptoKey,
  plaintext: Uint8Array,
  aad: string
): Promise<AesGcmEnvelope> {
  const { subtle } = requireWebCrypto();
  const iv = getRandomBytes(AES_GCM_IV_BYTES);
  const aadBytes = new TextEncoder().encode(aad);
  const cipherBuf = await subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aadBytes),
      tagLength: 128,
    },
    key,
    toArrayBuffer(plaintext)
  );
  return {
    v: 2,
    alg: 'AES-256-GCM',
    ivB64: bytesToBase64(iv),
    aad,
    ciphertextB64: bytesToBase64(new Uint8Array(cipherBuf)),
  };
}

export async function decryptBytesWithKey(
  key: CryptoKey,
  envelope: AesGcmEnvelope,
  expectedAad: string
): Promise<Uint8Array> {
  if (!envelope || envelope.v !== 2 || envelope.alg !== 'AES-256-GCM') {
    throw new Error('Invalid encrypted vault envelope.');
  }
  if (envelope.aad !== expectedAad) {
    throw new Error('Encrypted payload context mismatch (AAD check failed).');
  }
  const { subtle } = requireWebCrypto();
  const iv = base64ToBytes(envelope.ivB64);
  const aadBytes = new TextEncoder().encode(expectedAad);
  const ciphertext = base64ToBytes(envelope.ciphertextB64);
  const plainBuf = await subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aadBytes),
      tagLength: 128,
    },
    key,
    toArrayBuffer(ciphertext)
  );
  return new Uint8Array(plainBuf);
}

export async function encryptJsonWithKey<T>(
  key: CryptoKey,
  value: T,
  aad: string
): Promise<AesGcmEnvelope> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return encryptBytesWithKey(key, bytes, aad);
}

export async function decryptJsonWithKey<T>(
  key: CryptoKey,
  envelope: AesGcmEnvelope,
  expectedAad: string
): Promise<T> {
  const bytes = await decryptBytesWithKey(key, envelope, expectedAad);
  const json = new TextDecoder().decode(bytes);
  return JSON.parse(json) as T;
}

export function setActiveSessionDek(key: CryptoKey | null): void {
  activeSessionDek = key;
}

export function hasActiveSessionDek(): boolean {
  return activeSessionDek !== null;
}

export function requireActiveSessionDek(): CryptoKey {
  if (!activeSessionDek) {
    throw new Error('Device vault is locked. Enter your passcode or biometrics to decrypt data.');
  }
  return activeSessionDek;
}

export function clearActiveSessionDek(): void {
  activeSessionDek = null;
}

export function isNativeKeystoreAvailable(): boolean {
  return Boolean(testKeystoreAdapter) || Capacitor.isNativePlatform();
}

export async function saveBiometricDekToNativeKeystore(
  dekBytes: Uint8Array,
  workspaceName: string
): Promise<void> {
  const dekB64 = bytesToBase64(dekBytes);
  if (testKeystoreAdapter) {
    await testKeystoreAdapter.setBiometricSecret(
      KEYSTORE_BIOMETRIC_DEK_KEY,
      dekB64,
      `Protect ${workspaceName} Vault`
    );
    return;
  }
  if (!Capacitor.isNativePlatform()) {
    throw new Error('Native Android Keystore / iOS Keychain is not available in browser mode.');
  }
  const { AccessControl, NativeBiometric } = await import(
    '@capgo/capacitor-native-biometric'
  );
  if (Capacitor.getPlatform() === 'ios') {
    await NativeBiometric.verifyIdentity({
      reason: `Confirm biometrics to unlock ${workspaceName}`,
      title: 'Enable Biometric Unlock',
      subtitle: workspaceName,
      useFallback: false,
    });
  }
  await NativeBiometric.setData({
    key: KEYSTORE_BIOMETRIC_DEK_KEY,
    value: dekB64,
    accessControl: AccessControl.BIOMETRY_ANY,
    title: 'Enable Biometric Unlock',
    negativeButtonText: 'Cancel',
    maxAttempts: 5,
  });
}

export async function readBiometricDekFromNativeKeystore(
  workspaceName: string
): Promise<Uint8Array> {
  if (testKeystoreAdapter) {
    const b64 = await testKeystoreAdapter.getBiometricSecret(KEYSTORE_BIOMETRIC_DEK_KEY, {
      reason: `Unlock your private ${workspaceName} ledger`,
      title: 'Unlock Asset Track',
      subtitle: workspaceName,
    });
    return base64ToBytes(b64);
  }
  if (!Capacitor.isNativePlatform()) {
    throw new Error('Native Keystore is only available inside Android / iOS builds.');
  }
  const { NativeBiometric } = await import('@capgo/capacitor-native-biometric');
  const { value } = await NativeBiometric.getSecureData({
    key: KEYSTORE_BIOMETRIC_DEK_KEY,
    reason: `Unlock your private ${workspaceName} ledger`,
    title: 'Unlock Asset Track',
    subtitle: workspaceName,
    negativeButtonText: 'Use Passcode',
    fallbackTitle: '',
    maxAttempts: 5,
  });
  return base64ToBytes(value);
}

export async function deleteBiometricDekFromNativeKeystore(): Promise<void> {
  if (testKeystoreAdapter) {
    await testKeystoreAdapter.deleteSecret(KEYSTORE_BIOMETRIC_DEK_KEY);
    return;
  }
  if (!Capacitor.isNativePlatform()) return;
  try {
    const { NativeBiometric } = await import('@capgo/capacitor-native-biometric');
    await NativeBiometric.deleteData({ key: KEYSTORE_BIOMETRIC_DEK_KEY });
  } catch {
    // ignore if key was never stored
  }
}

export async function hasBiometricDekInNativeKeystore(): Promise<boolean> {
  if (testKeystoreAdapter) {
    return testKeystoreAdapter.isSecretSaved(KEYSTORE_BIOMETRIC_DEK_KEY);
  }
  if (!Capacitor.isNativePlatform()) return false;
  try {
    const { NativeBiometric } = await import('@capgo/capacitor-native-biometric');
    const res = await NativeBiometric.isDataSaved({ key: KEYSTORE_BIOMETRIC_DEK_KEY });
    return Boolean(res.isSaved);
  } catch {
    return false;
  }
}

export async function saveProtectedSecretToNativeKeystore(
  key: string,
  value: string
): Promise<boolean> {
  if (testKeystoreAdapter) {
    await testKeystoreAdapter.setProtectedSecret(key, value);
    return true;
  }
  if (!Capacitor.isNativePlatform()) return false;
  try {
    const { AccessControl, NativeBiometric } = await import(
      '@capgo/capacitor-native-biometric'
    );
    await NativeBiometric.setData({
      key,
      value,
      accessControl: AccessControl.NONE,
    });
    return true;
  } catch {
    return false;
  }
}

export async function readProtectedSecretFromNativeKeystore(
  key: string
): Promise<string | null> {
  if (testKeystoreAdapter) {
    return testKeystoreAdapter.getProtectedSecret(key);
  }
  if (!Capacitor.isNativePlatform()) return null;
  try {
    const { NativeBiometric } = await import('@capgo/capacitor-native-biometric');
    const res = await NativeBiometric.getData({ key });
    return typeof res?.value === 'string' && res.value.length > 0 ? res.value : null;
  } catch {
    return null;
  }
}

export async function deriveLegacyV1PinHashHex(pin: string, saltHex: string): Promise<string> {
  const { subtle } = requireWebCrypto();
  const pinBytes = new TextEncoder().encode(pin);
  const saltBytes = hexToBytes(saltHex);
  try {
    const keyMaterial = await subtle.importKey(
      'raw',
      toArrayBuffer(pinBytes),
      { name: 'PBKDF2' },
      false,
      ['deriveBits']
    );
    const derived = await subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: toArrayBuffer(saltBytes),
        iterations: 100_000,
        hash: 'SHA-256',
      },
      keyMaterial,
      256
    );
    return bytesToHex(new Uint8Array(derived));
  } finally {
    zeroizeBytes(pinBytes);
  }
}
