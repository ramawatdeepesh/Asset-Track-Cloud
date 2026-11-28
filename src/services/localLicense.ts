import { Capacitor } from '@capacitor/core';
import {
  NativePurchases,
  PURCHASE_TYPE,
  type Product,
  type Transaction,
} from '@capgo/native-purchases';
import {
  base64UrlToUint8Array,
  getRandomBytes,
  KEYSTORE_DEVICE_ID_KEY,
  readProtectedSecretFromNativeKeystore,
  requireWebCrypto,
  saveProtectedSecretToNativeKeystore,
} from './cryptoVault';
import {
  hasIndexedDb,
  idbDelete,
  idbGet,
  idbPut,
  KEYRING_LICENSE_DEVICE_KEY,
  KEYRING_LICENSE_ENTITLEMENT_KEY,
  STORE_VAULT_KEYRING,
} from './vaultDb';

export const FREE_TIER_MAX_PROPERTIES = 1;
export const FREE_TIER_MAX_UNITS = 2;

export const PRO_PRODUCT_IDS = {
  lifetime: 'assettrack_pro_lifetime',
} as const;

export type ProPlanKind = 'lifetime';
export type EntitlementSource = 'free' | 'play_billing' | 'app_store' | 'offline_key';

export interface ProEntitlement {
  isPro: boolean;
  plan: 'free' | ProPlanKind;
  source: EntitlementSource;
  deviceId: string;
  productId?: string;
  licenseId?: string;
  holderName?: string;
  activatedAtIso?: string;
  transactionId?: string;
  transfersUsed?: number;
  maxFreeTransfers?: number;
  transfersRemaining?: number;
  rawLicenseKey?: string;
  licensePreview?: string;
}

export interface StoreProProductOffer {
  plan: ProPlanKind;
  productIdentifier: string;
  title: string;
  description: string;
  priceString: string;
  planIdentifier?: string;
  offerToken?: string;
  isLiveStorePrice: boolean;
}

export interface OfflineLicensePayloadV1 {
  v: 1;
  deviceId: string;
  plan: 'lifetime';
  holderName?: string;
  issuedAtIso: string;
}

export interface SignedLicensePayloadV2 {
  v: 2;
  licenseId: string;
  deviceId: string;
  plan: 'lifetime';
  productId: string;
  source: 'play_billing' | 'app_store';
  status: 'active';
  transfersUsed: number;
  maxFreeTransfers: number;
  transfersRemaining: number;
  issuedAtIso: string;
  transactionId?: string;
}

export type VerifiedLicenseTokenPayload = OfflineLicensePayloadV1 | SignedLicensePayloadV2;

const DEVICE_INSTALL_ID_STORAGE_KEY = 'asset_track_device_install_id_v1';
const LEGACY_ENTITLEMENT_STORAGE_KEY = 'asset_track_pro_entitlement_v1';

/**
 * Rotated ECDSA P-256 public verification key (JWK public components only).
 * The previous keypair was compromised and permanently revoked.
 * Private signing key is NEVER included in client builds or git repositories.
 */
export const LICENSE_PUBLIC_JWK: JsonWebKey = {
  kty: 'EC',
  crv: 'P-256',
  x: 'UGLYFh5nU70wDkJWc-Lsw9PMP8PfdZbKmBTd7IQe9Uc',
  y: 'cRDu2i8NBy7DzQHvLLXjsOEefhcEsBFClz3EAXO_R4k',
  ext: true,
  key_ops: ['verify'],
};

const INSTALL_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

let memoryDeviceInstallId: string | null = null;
let memoryEntitlement: ProEntitlement | null = null;

function getConfiguredLicenseApiBaseUrl(): string {
  const envUrl =
    (import.meta as { env?: Record<string, string | undefined> }).env
      ?.VITE_LICENSE_API_BASE_URL ||
    (typeof process !== 'undefined' ? process.env?.VITE_LICENSE_API_BASE_URL : undefined) ||
    '';
  return envUrl.trim().replace(/\/+$/, '');
}

function buildLicenseApiUrl(routePath: string): string {
  const base = getConfiguredLicenseApiBaseUrl();
  if (base) return `${base}${routePath}`;
  if (typeof window !== 'undefined' && window.location?.origin?.startsWith('http')) {
    return `${window.location.origin}${routePath}`;
  }
  return routePath;
}

/**
 * In Google Play & Apple App Store builds, external activation keys MUST NOT be displayed
 * for unlocking digital features (Store Payments Policy / Apple Guideline 3.1.1).
 *
 * Defaults to `true` on native iOS/Android builds and whenever `VITE_STORE_DISTRIBUTION=true`.
 * Explicitly setting `VITE_STORE_DISTRIBUTION=false` at build time enables direct signed
 * offline keys for personal Xcode/APK sideloads outside the stores.
 */
export function isStoreDistributionBuild(): boolean {
  const viteRaw = (import.meta as { env?: Record<string, string | undefined> }).env
    ?.VITE_STORE_DISTRIBUTION;
  const nodeRaw =
    typeof process !== 'undefined' ? process.env?.VITE_STORE_DISTRIBUTION : undefined;
  if (viteRaw === 'true' || nodeRaw === 'true') return true;
  if (viteRaw === 'false' || nodeRaw === 'false') return false;
  return Capacitor.isNativePlatform();
}

function safeReadLocalStorage(key: string): string | null {
  try {
    return typeof window !== 'undefined' && window.localStorage
      ? window.localStorage.getItem(key)
      : null;
  } catch {
    return null;
  }
}

function safeWriteLocalStorage(key: string, value: string): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // ignore storage limits for non-sensitive device install code
  }
}

function safeRemoveLocalStorage(key: string): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
}

export function normalizeDeviceInstallId(raw: string): string {
  const cleaned = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.startsWith('AT') && cleaned.length === 14) {
    return `AT-${cleaned.slice(2, 6)}-${cleaned.slice(6, 10)}-${cleaned.slice(10, 14)}`;
  }
  return raw.trim().toUpperCase();
}

function generateCsprngDeviceId(): string {
  const randomBytes = getRandomBytes(12);
  let chars = '';
  for (let i = 0; i < 12; i += 1) {
    chars += INSTALL_ALPHABET[randomBytes[i] % INSTALL_ALPHABET.length];
  }
  return `AT-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

export function getOrCreateDeviceInstallId(): string {
  if (memoryDeviceInstallId) return memoryDeviceInstallId;

  const existing = safeReadLocalStorage(DEVICE_INSTALL_ID_STORAGE_KEY);
  if (existing && /^AT-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(existing)) {
    memoryDeviceInstallId = existing;
    return existing;
  }

  const generated = generateCsprngDeviceId();
  memoryDeviceInstallId = generated;
  safeWriteLocalStorage(DEVICE_INSTALL_ID_STORAGE_KEY, generated);
  if (hasIndexedDb()) {
    idbPut(STORE_VAULT_KEYRING, KEYRING_LICENSE_DEVICE_KEY, generated).catch(() => {});
  }
  void saveProtectedSecretToNativeKeystore(KEYSTORE_DEVICE_ID_KEY, generated);
  return generated;
}

export async function loadOrCreateDeviceInstallId(): Promise<string> {
  const nativeId = await readProtectedSecretFromNativeKeystore(KEYSTORE_DEVICE_ID_KEY);
  if (nativeId && /^AT-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(nativeId)) {
    memoryDeviceInstallId = nativeId;
    safeWriteLocalStorage(DEVICE_INSTALL_ID_STORAGE_KEY, nativeId);
    if (hasIndexedDb()) {
      await idbPut(STORE_VAULT_KEYRING, KEYRING_LICENSE_DEVICE_KEY, nativeId).catch(() => {});
    }
    return nativeId;
  }

  if (hasIndexedDb()) {
    const idbId = await idbGet<string>(STORE_VAULT_KEYRING, KEYRING_LICENSE_DEVICE_KEY).catch(
      () => null
    );
    if (idbId && /^AT-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(idbId)) {
      memoryDeviceInstallId = idbId;
      safeWriteLocalStorage(DEVICE_INSTALL_ID_STORAGE_KEY, idbId);
      await saveProtectedSecretToNativeKeystore(KEYSTORE_DEVICE_ID_KEY, idbId);
      return idbId;
    }
  }

  const syncId = getOrCreateDeviceInstallId();
  await saveProtectedSecretToNativeKeystore(KEYSTORE_DEVICE_ID_KEY, syncId);
  if (hasIndexedDb()) {
    await idbPut(STORE_VAULT_KEYRING, KEYRING_LICENSE_DEVICE_KEY, syncId).catch(() => {});
  }
  return syncId;
}

export async function deriveStoreAccountToken(deviceId: string): Promise<string> {
  const { subtle } = requireWebCrypto();
  const data = new TextEncoder().encode(
    `asset-track-store-v2:${normalizeDeviceInstallId(deviceId)}`
  );
  const hashBuffer = await subtle.digest('SHA-256', data);
  const bytes = new Uint8Array(hashBuffer).slice(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function canCreateProperty(_currentPropertyCount: number, _isPro = true): boolean {
  return true;
}

export function canCreateUnit(_currentUnitCount: number, _isPro = true): boolean {
  return true;
}

export function canGenerateMonthlyReport(_isPro = true): boolean {
  return true;
}

export function createFreeEntitlement(
  deviceId = getOrCreateDeviceInstallId()
): ProEntitlement {
  return {
    isPro: true,
    plan: 'lifetime',
    source: 'free',
    deviceId,
  };
}

export function getCachedProEntitlement(): ProEntitlement {
  const deviceId = getOrCreateDeviceInstallId();
  if (memoryEntitlement && memoryEntitlement.deviceId === deviceId && memoryEntitlement.isPro) {
    return memoryEntitlement;
  }
  return createFreeEntitlement(deviceId);
}

async function persistEntitlement(entitlement: ProEntitlement): Promise<ProEntitlement> {
  memoryEntitlement = entitlement;
  safeRemoveLocalStorage(LEGACY_ENTITLEMENT_STORAGE_KEY);
  if (hasIndexedDb()) {
    await idbPut(STORE_VAULT_KEYRING, KEYRING_LICENSE_ENTITLEMENT_KEY, entitlement).catch(
      () => {}
    );
  }
  return entitlement;
}

export async function resetLocalProEntitlement(): Promise<ProEntitlement> {
  const deviceId = await loadOrCreateDeviceInstallId().catch(() => getOrCreateDeviceInstallId());
  const free = createFreeEntitlement(deviceId);
  memoryEntitlement = free;
  safeRemoveLocalStorage(LEGACY_ENTITLEMENT_STORAGE_KEY);
  if (hasIndexedDb()) {
    await idbDelete(STORE_VAULT_KEYRING, KEYRING_LICENSE_ENTITLEMENT_KEY).catch(() => {});
  }
  return free;
}

/**
 * Cryptographic verifier for device-bound ECDSA P-256 tokens (`ATPRO2` & `ATPRO1`).
 * Rejects tokens signed with any other key (including the old compromised key) or wrong deviceId.
 */
export async function verifySignedOfflineLicenseKey(params: {
  licenseKey: string;
  expectedDeviceId: string;
  publicJwk?: JsonWebKey;
}): Promise<
  | { ok: true; payload: VerifiedLicenseTokenPayload; normalizedKey: string }
  | { ok: false; error: string }
> {
  const normalizedKey = params.licenseKey.trim().replace(/\s+/g, '');
  const parts = normalizedKey.split('.');
  const prefix = parts[0];
  if (
    parts.length !== 3 ||
    (prefix !== 'ATPRO1' && prefix !== 'ATPRO2') ||
    !parts[1] ||
    !parts[2]
  ) {
    return {
      ok: false,
      error: 'Invalid license token format.',
    };
  }

  let payloadBytes: Uint8Array;
  let signatureBytes: Uint8Array;
  try {
    payloadBytes = base64UrlToUint8Array(parts[1]);
    signatureBytes = base64UrlToUint8Array(parts[2]);
  } catch {
    return { ok: false, error: 'License key encoding is corrupted.' };
  }

  try {
    const { subtle } = requireWebCrypto();
    const cryptoKey = await subtle.importKey(
      'jwk',
      params.publicJwk || LICENSE_PUBLIC_JWK,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );
    const signingInput = new TextEncoder().encode(`${prefix}.${parts[1]}`);
    const sigCopy = new Uint8Array(signatureBytes.length);
    sigCopy.set(signatureBytes);
    const isAuthentic = await subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      cryptoKey,
      sigCopy,
      signingInput
    );
    if (!isAuthentic) {
      return {
        ok: false,
        error: 'License signature check failed. Key may be tampered, forged, or revoked.',
      };
    }
  } catch {
    return {
      ok: false,
      error: 'Unable to verify cryptographic license signature on this device.',
    };
  }

  let payload: VerifiedLicenseTokenPayload;
  try {
    const payloadJson = new TextDecoder().decode(payloadBytes);
    payload = JSON.parse(payloadJson) as VerifiedLicenseTokenPayload;
  } catch {
    return { ok: false, error: 'License payload could not be decoded.' };
  }

  if ((payload.v !== 1 && payload.v !== 2) || payload.plan !== 'lifetime') {
    return {
      ok: false,
      error: 'Unsupported license version or plan (only Lifetime Pro is supported).',
    };
  }

  if (payload.v === 2 && payload.status !== 'active') {
    return { ok: false, error: 'This license has been revoked or refunded.' };
  }

  const expected = normalizeDeviceInstallId(params.expectedDeviceId);
  const actual = normalizeDeviceInstallId(payload.deviceId || '');
  if (!actual || actual !== expected) {
    return {
      ok: false,
      error: `This license is bound to device ${actual || 'unknown'} and cannot be used on ${expected}.`,
    };
  }

  return { ok: true, payload, normalizedKey };
}

function buildEntitlementFromVerifiedToken(params: {
  deviceId: string;
  normalizedKey: string;
  payload: VerifiedLicenseTokenPayload;
}): ProEntitlement {
  if (params.payload.v === 2) {
    return {
      isPro: true,
      plan: 'lifetime',
      source: params.payload.source,
      deviceId: params.deviceId,
      productId: params.payload.productId || PRO_PRODUCT_IDS.lifetime,
      licenseId: params.payload.licenseId,
      activatedAtIso: params.payload.issuedAtIso,
      transactionId: params.payload.transactionId,
      transfersUsed: params.payload.transfersUsed,
      maxFreeTransfers: params.payload.maxFreeTransfers,
      transfersRemaining: params.payload.transfersRemaining,
      rawLicenseKey: params.normalizedKey,
      licensePreview: `${params.payload.licenseId} · Lifetime`,
    };
  }

  return {
    isPro: true,
    plan: 'lifetime',
    source: 'offline_key',
    deviceId: params.deviceId,
    productId: PRO_PRODUCT_IDS.lifetime,
    holderName: params.payload.holderName?.trim() || undefined,
    activatedAtIso: params.payload.issuedAtIso,
    rawLicenseKey: params.normalizedKey,
    licensePreview: `ATPRO1...${params.normalizedKey.slice(-8)}`,
  };
}

export async function activateOfflineLicenseKey(
  licenseKey: string
): Promise<ProEntitlement> {
  if (isStoreDistributionBuild()) {
    throw new Error(
      'External license keys are disabled in Google Play / App Store builds. Purchase or restore through the app store.'
    );
  }
  const deviceId = await loadOrCreateDeviceInstallId();
  const res = await verifySignedOfflineLicenseKey({
    licenseKey,
    expectedDeviceId: deviceId,
  });
  if (res.ok === false) {
    throw new Error(res.error);
  }
  const entitlement = buildEntitlementFromVerifiedToken({
    deviceId,
    normalizedKey: res.normalizedKey,
    payload: res.payload,
  });
  return persistEntitlement(entitlement);
}

/**
 * Re-validates persisted entitlement strictly via ECDSA P-256 token verification.
 * Plaintext flags without a valid signed ATPRO2 / ATPRO1 token are downgraded to Free.
 */
export async function verifyStoredProEntitlement(): Promise<ProEntitlement> {
  const deviceId = await loadOrCreateDeviceInstallId().catch(() => getOrCreateDeviceInstallId());

  let candidate: ProEntitlement | null = memoryEntitlement;
  if (!candidate && hasIndexedDb()) {
    candidate = await idbGet<ProEntitlement>(
      STORE_VAULT_KEYRING,
      KEYRING_LICENSE_ENTITLEMENT_KEY
    ).catch(() => null);
  }

  if (!candidate || !candidate.isPro || !candidate.rawLicenseKey) {
    return resetLocalProEntitlement();
  }

  if (normalizeDeviceInstallId(candidate.deviceId) !== normalizeDeviceInstallId(deviceId)) {
    return resetLocalProEntitlement();
  }

  if (candidate.source === 'offline_key' && isStoreDistributionBuild()) {
    return resetLocalProEntitlement();
  }

  const verified = await verifySignedOfflineLicenseKey({
    licenseKey: candidate.rawLicenseKey,
    expectedDeviceId: deviceId,
  });

  if (verified.ok === false) {
    return resetLocalProEntitlement();
  }

  const verifiedEnt = buildEntitlementFromVerifiedToken({
    deviceId,
    normalizedKey: verified.normalizedKey,
    payload: verified.payload,
  });
  memoryEntitlement = verifiedEnt;
  return verifiedEnt;
}

export function getDefaultProOffers(): StoreProProductOffer[] {
  return [
    {
      plan: 'lifetime',
      productIdentifier: PRO_PRODUCT_IDS.lifetime,
      title: 'Asset Track Pro — Lifetime',
      description:
        'One-time payment (₹1,999). Unlimited properties & units forever · 1 active device + 1 free transfer.',
      priceString: '₹1,999 once',
      isLiveStorePrice: false,
    },
  ];
}

function isTransactionActiveOnPlatform(tx: Transaction, platform: string): boolean {
  if (tx.verificationError || tx.revocationDate) return false;
  if (platform === 'android') {
    return tx.purchaseState === '1' || tx.purchaseState === undefined;
  }
  if (platform === 'ios') {
    if (tx.subscriptionState === 'expired' || tx.subscriptionState === 'revoked') {
      return false;
    }
    if (typeof tx.isActive === 'boolean') return tx.isActive;
    return true;
  }
  return false;
}

function transactionMatchesLifetime(tx: Transaction): boolean {
  const id = (tx.productIdentifier || '').toLowerCase();
  return id === PRO_PRODUCT_IDS.lifetime || id.includes('lifetime');
}

export async function fetchStoreProProducts(): Promise<{
  isNativeBillingAvailable: boolean;
  offers: StoreProProductOffer[];
}> {
  const fallback = getDefaultProOffers();
  if (!Capacitor.isNativePlatform()) {
    return { isNativeBillingAvailable: false, offers: fallback };
  }

  try {
    const { isBillingSupported } = await NativePurchases.isBillingSupported();
    if (!isBillingSupported) {
      return { isNativeBillingAvailable: false, offers: fallback };
    }

    const inappRes = await NativePurchases.getProducts({
      productIdentifiers: [PRO_PRODUCT_IDS.lifetime],
      productType: PURCHASE_TYPE.INAPP,
    }).catch(() => ({ products: [] as Product[] }));

    const lifetimeProd =
      inappRes.products.find(
        (p) =>
          p.identifier === PRO_PRODUCT_IDS.lifetime ||
          p.planIdentifier === PRO_PRODUCT_IDS.lifetime
      ) ?? inappRes.products[0];

    const offer: StoreProProductOffer = lifetimeProd
      ? {
          plan: 'lifetime',
          productIdentifier: lifetimeProd.identifier || PRO_PRODUCT_IDS.lifetime,
          offerToken: lifetimeProd.offerToken,
          title: lifetimeProd.title || fallback[0].title,
          description: lifetimeProd.description || fallback[0].description,
          priceString: lifetimeProd.priceString || fallback[0].priceString,
          isLiveStorePrice: true,
        }
      : fallback[0];

    return { isNativeBillingAvailable: true, offers: [offer] };
  } catch {
    return { isNativeBillingAvailable: false, offers: fallback };
  }
}

async function callLicenseBackend<T>(route: string, body: Record<string, unknown>): Promise<T> {
  const resp = await fetch(buildLicenseApiUrl(route), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    const msg =
      typeof data.error === 'string'
        ? data.error
        : `Licensing server error (HTTP ${resp.status}).`;
    const err = new Error(msg) as Error & {
      code?: string;
      statusCode?: number;
      licenseId?: string;
      transfersRemaining?: number;
    };
    err.code = typeof data.code === 'string' ? data.code : undefined;
    err.statusCode = resp.status;
    err.licenseId = typeof data.licenseId === 'string' ? data.licenseId : undefined;
    err.transfersRemaining =
      typeof data.transfersRemaining === 'number' ? data.transfersRemaining : undefined;
    throw err;
  }
  return data as T;
}

export interface PurchaseActivationResult {
  entitlement: ProEntitlement;
  recoveryCode?: string;
}

async function bindVerifiedPurchaseWithBackend(params: {
  platform: 'android' | 'ios';
  tx: Transaction;
  deviceId: string;
  appAccountToken: string;
}): Promise<PurchaseActivationResult> {
  const response = await callLicenseBackend<{
    licenseId: string;
    licenseToken: string;
    recoveryCode?: string;
  }>('/api/license/verify-store', {
    platform: params.platform,
    productId: params.tx.productIdentifier || PRO_PRODUCT_IDS.lifetime,
    deviceId: params.deviceId,
    purchaseToken: params.tx.purchaseToken,
    transactionId: params.tx.transactionId || params.tx.orderId,
    originalTransactionId: params.tx.orderId || params.tx.transactionId,
    jwsRepresentation: params.tx.jwsRepresentation,
    appAccountToken: params.appAccountToken,
  });

  const verified = await verifySignedOfflineLicenseKey({
    licenseKey: response.licenseToken,
    expectedDeviceId: params.deviceId,
  });
  if (verified.ok === false) {
    throw new Error(verified.error);
  }

  const entitlement = buildEntitlementFromVerifiedToken({
    deviceId: params.deviceId,
    normalizedKey: verified.normalizedKey,
    payload: verified.payload,
  });
  await persistEntitlement(entitlement);
  return {
    entitlement,
    recoveryCode: response.recoveryCode,
  };
}

export async function syncStoreProEntitlement(): Promise<ProEntitlement> {
  const verifiedLocal = await verifyStoredProEntitlement();
  const deviceId = verifiedLocal.deviceId;

  if (
    verifiedLocal.isPro &&
    verifiedLocal.licenseId &&
    (verifiedLocal.source === 'play_billing' || verifiedLocal.source === 'app_store')
  ) {
    try {
      const statusRes = await callLicenseBackend<{
        valid: boolean;
        status: string;
        licenseToken?: string;
      }>('/api/license/status', {
        licenseId: verifiedLocal.licenseId,
        deviceId,
      });

      if (!statusRes.valid) {
        return resetLocalProEntitlement();
      }
      if (statusRes.licenseToken) {
        const recheck = await verifySignedOfflineLicenseKey({
          licenseKey: statusRes.licenseToken,
          expectedDeviceId: deviceId,
        });
        if (recheck.ok) {
          return persistEntitlement(
            buildEntitlementFromVerifiedToken({
              deviceId,
              normalizedKey: recheck.normalizedKey,
              payload: recheck.payload,
            })
          );
        }
      }
    } catch {
      // Offline mode: retain cryptographically verified local ATPRO2 token
    }
  }

  if (!Capacitor.isNativePlatform()) {
    return verifiedLocal;
  }

  const platform = Capacitor.getPlatform();
  if (platform !== 'android' && platform !== 'ios') {
    return verifiedLocal;
  }

  try {
    const inappPurchases = await NativePurchases.getPurchases({
      productType: PURCHASE_TYPE.INAPP,
      onlyCurrentEntitlements: true,
    }).catch(() => ({ purchases: [] as Transaction[] }));

    const revokedMatch = inappPurchases.purchases.find(
      (tx) => transactionMatchesLifetime(tx) && Boolean(tx.revocationDate)
    );
    if (
      revokedMatch &&
      !inappPurchases.purchases.some(
        (tx) => transactionMatchesLifetime(tx) && isTransactionActiveOnPlatform(tx, platform)
      )
    ) {
      return resetLocalProEntitlement();
    }
  } catch {
    // retain cached signed entitlement offline
  }

  return verifiedLocal;
}

export async function purchaseProOffer(
  offer: StoreProProductOffer
): Promise<PurchaseActivationResult> {
  if (!Capacitor.isNativePlatform()) {
    throw new Error(
      'Google Play / App Store ₹1,999 Lifetime purchase runs inside the installed Android or iOS app.'
    );
  }

  const platform = Capacitor.getPlatform() as 'android' | 'ios';
  const deviceId = await loadOrCreateDeviceInstallId();
  const appAccountToken = await deriveStoreAccountToken(deviceId);

  const tx = await NativePurchases.purchaseProduct({
    productIdentifier: offer.productIdentifier,
    productType: PURCHASE_TYPE.INAPP,
    offerToken: offer.offerToken,
    appAccountToken,
    isConsumable: false,
    autoAcknowledgePurchases: true,
  });

  if (!isTransactionActiveOnPlatform(tx, platform)) {
    throw new Error(
      tx.purchaseState === '0'
        ? 'Payment is pending confirmation from the store. Tap Restore Purchases once payment settles.'
        : 'Purchase could not be completed with the app store.'
    );
  }

  return bindVerifiedPurchaseWithBackend({
    platform,
    tx,
    deviceId,
    appAccountToken,
  });
}

export async function restoreProStorePurchases(): Promise<ProEntitlement> {
  if (!Capacitor.isNativePlatform()) {
    throw new Error(
      'Store purchase restoration is available in the Google Play Android or App Store iOS app. Or use Recover License with your License ID & Recovery Code.'
    );
  }

  const platform = Capacitor.getPlatform() as 'android' | 'ios';
  const deviceId = await loadOrCreateDeviceInstallId();
  const appAccountToken = await deriveStoreAccountToken(deviceId);

  await NativePurchases.restorePurchases();
  const inappPurchases = await NativePurchases.getPurchases({
    productType: PURCHASE_TYPE.INAPP,
    onlyCurrentEntitlements: true,
  });

  const activeTx = inappPurchases.purchases.find(
    (tx) => transactionMatchesLifetime(tx) && isTransactionActiveOnPlatform(tx, platform)
  );
  if (!activeTx) {
    throw new Error(
      'No active Asset Track Pro Lifetime purchase was found on this store account.'
    );
  }

  const res = await callLicenseBackend<{
    licenseId: string;
    licenseToken: string;
  }>('/api/license/recover', {
    newDeviceId: deviceId,
    platform,
    productId: activeTx.productIdentifier || PRO_PRODUCT_IDS.lifetime,
    purchaseToken: activeTx.purchaseToken,
    transactionId: activeTx.transactionId || activeTx.orderId,
    originalTransactionId: activeTx.orderId || activeTx.transactionId,
    jwsRepresentation: activeTx.jwsRepresentation,
    appAccountToken,
  });

  const verified = await verifySignedOfflineLicenseKey({
    licenseKey: res.licenseToken,
    expectedDeviceId: deviceId,
  });
  if (verified.ok === false) {
    throw new Error(verified.error);
  }

  return persistEntitlement(
    buildEntitlementFromVerifiedToken({
      deviceId,
      normalizedKey: verified.normalizedKey,
      payload: verified.payload,
    })
  );
}

export async function transferLicenseToCurrentDevice(params: {
  licenseId: string;
  recoveryCode: string;
}): Promise<ProEntitlement> {
  const deviceId = await loadOrCreateDeviceInstallId();
  const res = await callLicenseBackend<{
    licenseId: string;
    licenseToken: string;
  }>('/api/license/transfer-device', {
    licenseId: params.licenseId.trim().toUpperCase(),
    recoveryCode: params.recoveryCode.trim().toUpperCase(),
    newDeviceId: deviceId,
  });

  const verified = await verifySignedOfflineLicenseKey({
    licenseKey: res.licenseToken,
    expectedDeviceId: deviceId,
  });
  if (verified.ok === false) {
    throw new Error(verified.error);
  }

  return persistEntitlement(
    buildEntitlementFromVerifiedToken({
      deviceId,
      normalizedKey: verified.normalizedKey,
      payload: verified.payload,
    })
  );
}

export async function recoverLicenseWithCode(params: {
  licenseId: string;
  recoveryCode: string;
}): Promise<ProEntitlement> {
  const deviceId = await loadOrCreateDeviceInstallId();
  const res = await callLicenseBackend<{
    licenseId: string;
    licenseToken: string;
  }>('/api/license/recover', {
    licenseId: params.licenseId.trim().toUpperCase(),
    recoveryCode: params.recoveryCode.trim().toUpperCase(),
    newDeviceId: deviceId,
  });

  const verified = await verifySignedOfflineLicenseKey({
    licenseKey: res.licenseToken,
    expectedDeviceId: deviceId,
  });
  if (verified.ok === false) {
    throw new Error(verified.error);
  }

  return persistEntitlement(
    buildEntitlementFromVerifiedToken({
      deviceId,
      normalizedKey: verified.normalizedKey,
      payload: verified.payload,
    })
  );
}
