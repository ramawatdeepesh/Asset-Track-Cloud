import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const LIFETIME_PRODUCT_ID = 'assettrack_pro_lifetime';
export const MAX_FREE_DEVICE_TRANSFERS = 1;

export type BillingPlatform = 'android' | 'ios';
export type LicenseStatus = 'active' | 'revoked' | 'refunded';

export interface SignedLicenseTokenPayloadV2 {
  v: 2;
  licenseId: string;
  deviceId: string;
  plan: 'lifetime';
  productId: typeof LIFETIME_PRODUCT_ID;
  source: 'play_billing' | 'app_store';
  status: 'active';
  transfersUsed: number;
  maxFreeTransfers: number;
  transfersRemaining: number;
  issuedAtIso: string;
  transactionId?: string;
}

export interface StorePurchaseProofInput {
  platform: BillingPlatform;
  productId: string;
  purchaseToken?: string;
  transactionId?: string;
  originalTransactionId?: string;
  jwsRepresentation?: string;
  appAccountToken?: string;
}

export interface VerifiedStorePurchase {
  valid: boolean;
  revoked?: boolean;
  refunded?: boolean;
  pending?: boolean;
  productId: string;
  transactionId: string;
  originalTransactionId: string;
  environment?: string;
  error?: string;
}

export type StoreReceiptVerifier = (
  input: StorePurchaseProofInput
) => Promise<VerifiedStorePurchase>;

export interface LicenseServiceOptions {
  dbPath?: string;
  privateSigningJwk?: JsonWebKey | string;
  storeVerifier?: StoreReceiptVerifier;
  allowTestMode?: boolean;
}

export interface LicenseStatusView {
  licenseId: string;
  productId: string;
  platform: string;
  status: LicenseStatus;
  activeDeviceId: string | null;
  transfersUsed: number;
  maxFreeTransfers: number;
  transfersRemaining: number;
  revokedAtIso?: string | null;
  revocationReason?: string | null;
}

interface LicenseDbRow {
  license_id: string;
  platform: string;
  product_id: string;
  purchase_token_hash: string;
  transaction_id: string | null;
  original_transaction_id: string | null;
  app_account_token: string | null;
  status: LicenseStatus;
  active_device_id: string | null;
  transfers_used: number;
  max_free_transfers: number;
  recovery_code_hash: string;
  recovery_salt: string;
  created_at_iso: string;
  updated_at_iso: string;
  revoked_at_iso: string | null;
  revocation_reason: string | null;
}

export class LicenseServiceError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function fromBase64Url(input: string): Uint8Array {
  const padded = input
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(input.length / 4) * 4, '=');
  return new Uint8Array(Buffer.from(padded, 'base64'));
}

export function normalizeDeviceIdServer(raw: string): string {
  const cleaned = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.startsWith('AT') && cleaned.length === 14) {
    return `AT-${cleaned.slice(2, 6)}-${cleaned.slice(6, 10)}-${cleaned.slice(10, 14)}`;
  }
  return String(raw || '').trim().toUpperCase();
}

export function assertValidDeviceId(raw: string): string {
  const normalized = normalizeDeviceIdServer(raw);
  if (!/^AT-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(normalized)) {
    throw new LicenseServiceError(
      400,
      'INVALID_DEVICE_ID',
      'Invalid Device Installation Code. Expected format AT-XXXX-XXXX-XXXX.'
    );
  }
  return normalized;
}

export function maskDeviceHint(deviceId: string | null): string | null {
  if (!deviceId) return null;
  const parts = deviceId.split('-');
  if (parts.length !== 4) return 'AT-****-****';
  return `AT-${parts[1]}-****-${parts[3]}`;
}

function generateReadableToken(prefix: string, groups: number): string {
  const bytes = crypto.randomBytes(groups * 4);
  const chars: string[] = [];
  for (let i = 0; i < bytes.length; i += 1) {
    chars.push(CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length]);
  }
  const chunks: string[] = [];
  for (let g = 0; g < groups; g += 1) {
    chunks.push(chars.slice(g * 4, g * 4 + 4).join(''));
  }
  return `${prefix}-${chunks.join('-')}`;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function hashRecoveryCode(salt: string, recoveryCode: string): string {
  const normalized = recoveryCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return sha256Hex(`asset-track-recovery:v2:${salt}:${normalized}`);
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function loadPrivateSigningJwk(override?: JsonWebKey | string): JsonWebKey {
  const raw = override ?? process.env.LICENSE_SIGNING_PRIVATE_JWK;
  if (!raw) {
    throw new LicenseServiceError(
      503,
      'SIGNING_KEY_MISSING',
      'Server signing key (LICENSE_SIGNING_PRIVATE_JWK) is not configured.'
    );
  }
  const parsed =
    typeof raw === 'string' ? (JSON.parse(raw) as JsonWebKey) : (raw as JsonWebKey);
  if (!parsed || parsed.kty !== 'EC' || parsed.crv !== 'P-256' || !parsed.d) {
    throw new LicenseServiceError(
      500,
      'INVALID_SIGNING_KEY',
      'Configured LICENSE_SIGNING_PRIVATE_JWK is not a valid ECDSA P-256 private JWK.'
    );
  }
  return parsed;
}

async function signLicensePayloadV2(
  payload: SignedLicenseTokenPayloadV2,
  privateJwkOverride?: JsonWebKey | string
): Promise<string> {
  const jwk = loadPrivateSigningJwk(privateJwkOverride);
  const payloadB64 = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const signingInput = new TextEncoder().encode(`ATPRO2.${payloadB64}`);
  const key = await crypto.webcrypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
  const sig = await crypto.webcrypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    signingInput
  );
  return `ATPRO2.${payloadB64}.${toBase64Url(new Uint8Array(sig))}`;
}

interface GoogleServiceAccountCreds {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

function loadGoogleServiceAccount(): GoogleServiceAccountCreds | null {
  const raw = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw) return null;
  let jsonText = raw;
  if (!raw.startsWith('{') && fs.existsSync(raw)) {
    jsonText = fs.readFileSync(raw, 'utf8');
  }
  const parsed = JSON.parse(jsonText) as Partial<GoogleServiceAccountCreds>;
  if (!parsed.client_email || !parsed.private_key) {
    throw new LicenseServiceError(
      500,
      'INVALID_GOOGLE_PLAY_CREDENTIALS',
      'GOOGLE_PLAY_SERVICE_ACCOUNT_JSON must contain client_email and private_key.'
    );
  }
  return {
    client_email: parsed.client_email,
    private_key: parsed.private_key,
    token_uri: parsed.token_uri || 'https://oauth2.googleapis.com/token',
  };
}

async function fetchGooglePlayAccessToken(creds: GoogleServiceAccountCreds): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  const headerB64 = toBase64Url(
    new TextEncoder().encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  );
  const claimB64 = toBase64Url(
    new TextEncoder().encode(
      JSON.stringify({
        iss: creds.client_email,
        scope: 'https://www.googleapis.com/auth/androidpublisher',
        aud: creds.token_uri || 'https://oauth2.googleapis.com/token',
        iat: nowSec,
        exp: nowSec + 3600,
      })
    )
  );
  const unsigned = `${headerB64}.${claimB64}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  const sigB64 = toBase64Url(new Uint8Array(signer.sign(creds.private_key)));

  const resp = await fetch(creds.token_uri || 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${sigB64}`,
    }),
  });
  if (!resp.ok) {
    throw new LicenseServiceError(
      502,
      'GOOGLE_OAUTH_FAILED',
      'Unable to authenticate with Google Play Developer API.'
    );
  }
  const body = (await resp.json()) as { access_token?: string };
  if (!body.access_token) {
    throw new LicenseServiceError(
      502,
      'GOOGLE_OAUTH_FAILED',
      'Google Play OAuth response did not contain an access token.'
    );
  }
  return body.access_token;
}

async function verifyGooglePlayProductPurchase(
  input: StorePurchaseProofInput
): Promise<VerifiedStorePurchase> {
  const creds = loadGoogleServiceAccount();
  if (!creds) {
    throw new LicenseServiceError(
      503,
      'STORE_VERIFIER_UNCONFIGURED',
      'Google Play purchase verification requires GOOGLE_PLAY_SERVICE_ACCOUNT_JSON on the licensing server.'
    );
  }
  const purchaseToken = input.purchaseToken?.trim();
  if (!purchaseToken) {
    throw new LicenseServiceError(
      400,
      'MISSING_PURCHASE_TOKEN',
      'Google Play purchaseToken is required for verification.'
    );
  }

  const pkgName = (process.env.GOOGLE_PLAY_PACKAGE_NAME || 'com.fytrek.assettrack').trim();
  const accessToken = await fetchGooglePlayAccessToken(creds);
  const productUrl = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(
    pkgName
  )}/purchases/products/${encodeURIComponent(input.productId)}/tokens/${encodeURIComponent(
    purchaseToken
  )}`;

  const res = await fetch(productUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!res.ok) {
    return {
      valid: false,
      productId: input.productId,
      transactionId: input.transactionId || '',
      originalTransactionId: input.transactionId || purchaseToken,
      error: `Google Play verification returned status ${res.status}.`,
    };
  }

  const data = (await res.json()) as {
    purchaseState?: number; // 0 = Purchased, 1 = Canceled, 2 = Pending
    acknowledgementState?: number; // 0 = Yet to be acknowledged, 1 = Acknowledged
    orderId?: string;
    purchaseType?: number;
  };

  if (data.purchaseState === 1) {
    return {
      valid: false,
      refunded: true,
      productId: input.productId,
      transactionId: data.orderId || input.transactionId || '',
      originalTransactionId: data.orderId || input.transactionId || purchaseToken,
      error: 'Google Play reports this purchase was canceled or refunded.',
    };
  }
  if (data.purchaseState === 2) {
    return {
      valid: false,
      pending: true,
      productId: input.productId,
      transactionId: data.orderId || input.transactionId || '',
      originalTransactionId: data.orderId || input.transactionId || purchaseToken,
      error: 'Google Play payment is still pending confirmation.',
    };
  }
  if (data.purchaseState !== 0) {
    return {
      valid: false,
      productId: input.productId,
      transactionId: data.orderId || input.transactionId || '',
      originalTransactionId: data.orderId || input.transactionId || purchaseToken,
      error: 'Google Play purchase state is invalid.',
    };
  }

  // Acknowledge non-acknowledged purchase server-side cleanly
  if (data.acknowledgementState === 0) {
    await fetch(`${productUrl}:acknowledge`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ developerPayload: 'asset-track-lifetime-verified' }),
    }).catch(() => {});
  }

  const orderId = data.orderId || input.transactionId || purchaseToken;
  return {
    valid: true,
    productId: input.productId,
    transactionId: orderId,
    originalTransactionId: orderId,
    environment: data.purchaseType === 0 ? 'sandbox' : 'production',
  };
}

function buildAppleStoreServerJwt(): string | null {
  const issuerId = process.env.APPLE_ISSUER_ID?.trim();
  const keyId = process.env.APPLE_KEY_ID?.trim();
  const rawKey = process.env.APPLE_PRIVATE_KEY_P8?.trim();
  if (!issuerId || !keyId || !rawKey) return null;

  let pem = rawKey.replace(/\\n/g, '\n');
  if (!pem.includes('BEGIN PRIVATE KEY') && fs.existsSync(rawKey)) {
    pem = fs.readFileSync(rawKey, 'utf8');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const bundleId = (process.env.APPLE_BUNDLE_ID || 'com.fytrek.assettrack').trim();
  const headerB64 = toBase64Url(
    new TextEncoder().encode(JSON.stringify({ alg: 'ES256', kid: keyId, typ: 'JWT' }))
  );
  const claimsB64 = toBase64Url(
    new TextEncoder().encode(
      JSON.stringify({
        iss: issuerId,
        iat: nowSec,
        exp: nowSec + 1200,
        aud: 'appstoreconnect-v1',
        bid: bundleId,
      })
    )
  );
  const unsigned = `${headerB64}.${claimsB64}`;
  const sig = crypto.sign('sha256', Buffer.from(unsigned, 'utf8'), {
    key: pem,
    dsaEncoding: 'ieee-p1363',
  });
  return `${unsigned}.${toBase64Url(new Uint8Array(sig))}`;
}

function decodeUnverifiedAppleJwsPayload(jws: string): Record<string, unknown> | null {
  const parts = jws.split('.');
  if (parts.length !== 3) return null;
  try {
    const json = Buffer.from(fromBase64Url(parts[1])).toString('utf8');
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function verifyAppleAppStorePurchase(
  input: StorePurchaseProofInput
): Promise<VerifiedStorePurchase> {
  const jwt = buildAppleStoreServerJwt();
  if (!jwt) {
    throw new LicenseServiceError(
      503,
      'STORE_VERIFIER_UNCONFIGURED',
      'Apple StoreKit verification requires APPLE_ISSUER_ID, APPLE_KEY_ID, and APPLE_PRIVATE_KEY_P8 on the licensing server.'
    );
  }
  const txId = input.transactionId?.trim() || input.originalTransactionId?.trim();
  if (!txId) {
    throw new LicenseServiceError(
      400,
      'MISSING_TRANSACTION_ID',
      'Apple App Store transactionId is required for server verification.'
    );
  }

  const queryApple = async (baseUrl: string) =>
    fetch(`${baseUrl}/inApps/v1/transactions/${encodeURIComponent(txId)}`, {
      headers: { Authorization: `Bearer ${jwt}` },
    });

  let resp = await queryApple('https://api.storekit.itunes.apple.com');
  if (resp.status === 404) {
    resp = await queryApple('https://api.storekit-sandbox.itunes.apple.com');
  }

  if (!resp.ok) {
    return {
      valid: false,
      productId: input.productId,
      transactionId: txId,
      originalTransactionId: input.originalTransactionId || txId,
      error: `Apple App Store Server API returned status ${resp.status}.`,
    };
  }

  const body = (await resp.json()) as { signedTransactionInfo?: string };
  const payload = body.signedTransactionInfo
    ? decodeUnverifiedAppleJwsPayload(body.signedTransactionInfo)
    : null;
  if (!payload) {
    return {
      valid: false,
      productId: input.productId,
      transactionId: txId,
      originalTransactionId: txId,
      error: 'Apple transaction payload missing or malformed.',
    };
  }

  const expectedBundle = (process.env.APPLE_BUNDLE_ID || 'com.fytrek.assettrack').trim();
  if (payload.bundleId !== expectedBundle || payload.productId !== LIFETIME_PRODUCT_ID) {
    return {
      valid: false,
      productId: String(payload.productId || input.productId),
      transactionId: txId,
      originalTransactionId: String(payload.originalTransactionId || txId),
      error: 'Apple transaction bundleId or productId does not match Asset Track Lifetime.',
    };
  }

  if (payload.revocationDate) {
    return {
      valid: false,
      revoked: true,
      refunded: true,
      productId: String(payload.productId),
      transactionId: String(payload.transactionId || txId),
      originalTransactionId: String(payload.originalTransactionId || txId),
      error: 'Apple reports this purchase was refunded or revoked.',
    };
  }

  return {
    valid: true,
    productId: LIFETIME_PRODUCT_ID,
    transactionId: String(payload.transactionId || txId),
    originalTransactionId: String(payload.originalTransactionId || txId),
    environment: String(payload.environment || 'production'),
  };
}

export class AssetTrackLicenseService {
  private readonly db: DatabaseSync;
  private readonly privateSigningJwk?: JsonWebKey | string;
  private readonly storeVerifier: StoreReceiptVerifier;

  constructor(options: LicenseServiceOptions = {}) {
    const dbPath =
      options.dbPath ||
      process.env.LICENSE_DB_PATH ||
      path.resolve(process.cwd(), 'data', 'asset-track-licenses.sqlite');

    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }

    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.initSchema();

    this.privateSigningJwk = options.privateSigningJwk;
    const allowTestMode =
      options.allowTestMode ?? process.env.ALLOW_LOCAL_BILLING_TEST_MODE === 'true';

    this.storeVerifier =
      options.storeVerifier ??
      (async (input: StorePurchaseProofInput): Promise<VerifiedStorePurchase> => {
        if (input.productId !== LIFETIME_PRODUCT_ID) {
          return {
            valid: false,
            productId: input.productId,
            transactionId: input.transactionId || '',
            originalTransactionId: input.originalTransactionId || '',
            error: `Only ${LIFETIME_PRODUCT_ID} (₹1,999 one-time) is supported.`,
          };
        }

        if (input.platform === 'android') {
          if (process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON?.trim()) {
            return verifyGooglePlayProductPurchase(input);
          }
        } else if (input.platform === 'ios') {
          if (
            process.env.APPLE_ISSUER_ID?.trim() &&
            process.env.APPLE_KEY_ID?.trim() &&
            process.env.APPLE_PRIVATE_KEY_P8?.trim()
          ) {
            return verifyAppleAppStorePurchase(input);
          }
        }

        if (allowTestMode && (input.purchaseToken || input.transactionId)) {
          const tx = input.transactionId || input.purchaseToken || 'TEST_TX';
          return {
            valid: true,
            productId: input.productId,
            transactionId: tx,
            originalTransactionId: input.originalTransactionId || tx,
            environment: 'local_test_mode',
          };
        }

        throw new LicenseServiceError(
          503,
          'STORE_VERIFIER_UNCONFIGURED',
          input.platform === 'android'
            ? 'Google Play server verification is not configured (missing GOOGLE_PLAY_SERVICE_ACCOUNT_JSON).'
            : 'Apple App Store server verification is not configured (missing APPLE_ISSUER_ID / APPLE_KEY_ID / APPLE_PRIVATE_KEY_P8).'
        );
      });
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS licenses (
        license_id TEXT PRIMARY KEY,
        platform TEXT NOT NULL,
        product_id TEXT NOT NULL,
        purchase_token_hash TEXT UNIQUE NOT NULL,
        transaction_id TEXT,
        original_transaction_id TEXT,
        app_account_token TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        active_device_id TEXT,
        transfers_used INTEGER NOT NULL DEFAULT 0,
        max_free_transfers INTEGER NOT NULL DEFAULT 1,
        recovery_code_hash TEXT NOT NULL,
        recovery_salt TEXT NOT NULL,
        created_at_iso TEXT NOT NULL,
        updated_at_iso TEXT NOT NULL,
        revoked_at_iso TEXT,
        revocation_reason TEXT
      );

      CREATE TABLE IF NOT EXISTS device_transfers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        license_id TEXT NOT NULL REFERENCES licenses(license_id) ON DELETE CASCADE,
        from_device_id TEXT,
        to_device_id TEXT NOT NULL,
        transfer_kind TEXT NOT NULL,
        transferred_at_iso TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_licenses_active_device ON licenses(active_device_id);
      CREATE INDEX IF NOT EXISTS idx_transfers_license ON device_transfers(license_id);
    `);
  }

  close(): void {
    this.db.close();
  }

  private toStatusView(row: LicenseDbRow): LicenseStatusView {
    return {
      licenseId: row.license_id,
      productId: row.product_id,
      platform: row.platform,
      status: row.status,
      activeDeviceId: row.active_device_id,
      transfersUsed: row.transfers_used,
      maxFreeTransfers: row.max_free_transfers,
      transfersRemaining: Math.max(0, row.max_free_transfers - row.transfers_used),
      revokedAtIso: row.revoked_at_iso,
      revocationReason: row.revocation_reason,
    };
  }

  private async issueTokenForRow(row: LicenseDbRow, deviceId: string): Promise<string> {
    const transfersRemaining = Math.max(0, row.max_free_transfers - row.transfers_used);
    const payload: SignedLicenseTokenPayloadV2 = {
      v: 2,
      licenseId: row.license_id,
      deviceId,
      plan: 'lifetime',
      productId: LIFETIME_PRODUCT_ID,
      source: row.platform === 'ios' ? 'app_store' : 'play_billing',
      status: 'active',
      transfersUsed: row.transfers_used,
      maxFreeTransfers: row.max_free_transfers,
      transfersRemaining,
      issuedAtIso: row.created_at_iso,
      ...(row.transaction_id ? { transactionId: row.transaction_id } : {}),
    };
    return signLicensePayloadV2(payload, this.privateSigningJwk);
  }

  private getLicenseById(licenseId: string): LicenseDbRow | null {
    const clean = String(licenseId || '').trim().toUpperCase();
    if (!clean) return null;
    const stmt = this.db.prepare('SELECT * FROM licenses WHERE license_id = ?');
    const row = stmt.get(clean) as LicenseDbRow | undefined;
    return row ?? null;
  }

  private getLicenseByTokenHash(tokenHash: string): LicenseDbRow | null {
    const stmt = this.db.prepare('SELECT * FROM licenses WHERE purchase_token_hash = ?');
    const row = stmt.get(tokenHash) as LicenseDbRow | undefined;
    return row ?? null;
  }

  async verifyAndBindStorePurchase(params: {
    platform: BillingPlatform;
    productId: string;
    deviceId: string;
    purchaseToken?: string;
    transactionId?: string;
    originalTransactionId?: string;
    jwsRepresentation?: string;
    appAccountToken?: string;
  }): Promise<{
    licenseId: string;
    licenseToken: string;
    recoveryCode?: string;
    entitlementStatus: LicenseStatusView;
    isNewIssuance: boolean;
  }> {
    if (params.platform !== 'android' && params.platform !== 'ios') {
      throw new LicenseServiceError(400, 'INVALID_PLATFORM', 'Platform must be android or ios.');
    }
    if (params.productId !== LIFETIME_PRODUCT_ID) {
      throw new LicenseServiceError(
        400,
        'UNSUPPORTED_PRODUCT',
        `Asset Track only sells a one-time Lifetime Pro license (${LIFETIME_PRODUCT_ID}).`
      );
    }

    const deviceId = assertValidDeviceId(params.deviceId);
    const verified = await this.storeVerifier({
      platform: params.platform,
      productId: params.productId,
      purchaseToken: params.purchaseToken,
      transactionId: params.transactionId,
      originalTransactionId: params.originalTransactionId,
      jwsRepresentation: params.jwsRepresentation,
      appAccountToken: params.appAccountToken,
    });

    const canonicalSeed =
      verified.originalTransactionId ||
      verified.transactionId ||
      params.originalTransactionId ||
      params.purchaseToken ||
      params.transactionId ||
      '';

    const tokenHash = canonicalSeed
      ? sha256Hex(`${params.platform}:${canonicalSeed}`)
      : '';

    if (verified.revoked || verified.refunded) {
      if (tokenHash) {
        const existing = this.getLicenseByTokenHash(tokenHash);
        if (existing && existing.status === 'active') {
          this.revokeLicenseInternal(existing.license_id, 'refunded', 'Store reported refund or revocation');
        }
      }
      throw new LicenseServiceError(
        403,
        'PURCHASE_REFUNDED_OR_REVOKED',
        verified.error || 'Purchase was refunded or revoked by the app store.'
      );
    }

    if (verified.pending) {
      throw new LicenseServiceError(
        402,
        'PURCHASE_PENDING',
        verified.error || 'Payment is pending confirmation from the app store.'
      );
    }

    if (!verified.valid || !tokenHash) {
      throw new LicenseServiceError(
        403,
        'PURCHASE_VERIFICATION_FAILED',
        verified.error || 'Store purchase verification failed.'
      );
    }

    const existing = this.getLicenseByTokenHash(tokenHash);
    const nowIso = new Date().toISOString();

    if (!existing) {
      const licenseId = generateReadableToken('LIC', 3);
      const recoveryCode = generateReadableToken('ATR', 3);
      const recoverySalt = crypto.randomBytes(16).toString('hex');
      const recoveryHash = hashRecoveryCode(recoverySalt, recoveryCode);

      this.db
        .prepare(
          `INSERT INTO licenses (
            license_id, platform, product_id, purchase_token_hash, transaction_id,
            original_transaction_id, app_account_token, status, active_device_id,
            transfers_used, max_free_transfers, recovery_code_hash, recovery_salt,
            created_at_iso, updated_at_iso
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, 0, ?, ?, ?, ?, ?)`
        )
        .run(
          licenseId,
          params.platform,
          LIFETIME_PRODUCT_ID,
          tokenHash,
          verified.transactionId || null,
          verified.originalTransactionId || null,
          params.appAccountToken || null,
          deviceId,
          MAX_FREE_DEVICE_TRANSFERS,
          recoveryHash,
          recoverySalt,
          nowIso,
          nowIso
        );

      this.db
        .prepare(
          `INSERT INTO device_transfers (license_id, from_device_id, to_device_id, transfer_kind, transferred_at_iso)
           VALUES (?, NULL, ?, 'initial_bind', ?)`
        )
        .run(licenseId, deviceId, nowIso);

      const createdRow = this.getLicenseById(licenseId)!;
      const licenseToken = await this.issueTokenForRow(createdRow, deviceId);
      return {
        licenseId,
        licenseToken,
        recoveryCode,
        entitlementStatus: this.toStatusView(createdRow),
        isNewIssuance: true,
      };
    }

    if (existing.status !== 'active') {
      throw new LicenseServiceError(
        403,
        'LICENSE_REVOKED',
        `This license is ${existing.status}${existing.revocation_reason ? `: ${existing.revocation_reason}` : '.'}`
      );
    }

    // Same device re-verification or reinstall on same device ID consumes 0 transfers
    if (existing.active_device_id === deviceId) {
      const licenseToken = await this.issueTokenForRow(existing, deviceId);
      return {
        licenseId: existing.license_id,
        licenseToken,
        entitlementStatus: this.toStatusView(existing),
        isNewIssuance: false,
      };
    }

    // Different device attempting to use the same single-device purchase: refuse silent double-activation
    const transfersRemaining = Math.max(0, existing.max_free_transfers - existing.transfers_used);
    throw new LicenseServiceError(
      409,
      'DEVICE_LIMIT_REACHED',
      `This Lifetime Pro license is already active on another device (${maskDeviceHint(
        existing.active_device_id
      )}). Use Transfer Device or Recover License (${transfersRemaining} free transfer remaining).`,
      {
        licenseId: existing.license_id,
        activeDeviceHint: maskDeviceHint(existing.active_device_id),
        transfersRemaining,
      }
    );
  }

  async getStatusForDevice(params: {
    licenseId?: string;
    deviceId: string;
  }): Promise<{
    valid: boolean;
    status: LicenseStatus | 'unbound' | 'transferred_away';
    licenseToken?: string;
    entitlementStatus?: LicenseStatusView;
    reason?: string;
  }> {
    const deviceId = assertValidDeviceId(params.deviceId);
    let row: LicenseDbRow | null = null;
    if (params.licenseId) {
      row = this.getLicenseById(params.licenseId);
    } else {
      const found = this.db
        .prepare('SELECT * FROM licenses WHERE active_device_id = ? LIMIT 1')
        .get(deviceId) as LicenseDbRow | undefined;
      row = found ?? null;
    }

    if (!row) {
      return { valid: false, status: 'unbound' };
    }

    if (row.status !== 'active') {
      return {
        valid: false,
        status: row.status,
        entitlementStatus: this.toStatusView(row),
        reason: row.revocation_reason || `License ${row.status}.`,
      };
    }

    if (row.active_device_id !== deviceId) {
      return {
        valid: false,
        status: 'transferred_away',
        entitlementStatus: this.toStatusView(row),
        reason: `License was transferred to ${maskDeviceHint(row.active_device_id)}.`,
      };
    }

    const licenseToken = await this.issueTokenForRow(row, deviceId);
    return {
      valid: true,
      status: 'active',
      licenseToken,
      entitlementStatus: this.toStatusView(row),
    };
  }

  async transferLicenseDevice(params: {
    licenseId: string;
    newDeviceId: string;
    fromDeviceId?: string;
    recoveryCode?: string;
  }): Promise<{
    licenseId: string;
    licenseToken: string;
    entitlementStatus: LicenseStatusView;
  }> {
    const newDeviceId = assertValidDeviceId(params.newDeviceId);
    const row = this.getLicenseById(params.licenseId);
    if (!row) {
      throw new LicenseServiceError(404, 'LICENSE_NOT_FOUND', 'License ID was not found.');
    }
    if (row.status !== 'active') {
      throw new LicenseServiceError(
        403,
        'LICENSE_REVOKED',
        `Cannot transfer a ${row.status} license.`
      );
    }

    const normalizedFrom = params.fromDeviceId
      ? assertValidDeviceId(params.fromDeviceId)
      : null;
    const recoveryOk = params.recoveryCode
      ? timingSafeHexEqual(
          hashRecoveryCode(row.recovery_salt, params.recoveryCode),
          row.recovery_code_hash
        )
      : false;
    const fromDeviceMatches = Boolean(
      normalizedFrom && row.active_device_id && normalizedFrom === row.active_device_id
    );

    if (!recoveryOk && !fromDeviceMatches) {
      throw new LicenseServiceError(
        403,
        'TRANSFER_UNAUTHORIZED',
        'Device transfer requires either the currently active device ID or your saved Recovery Code.'
      );
    }

    if (row.active_device_id === newDeviceId) {
      const licenseToken = await this.issueTokenForRow(row, newDeviceId);
      return {
        licenseId: row.license_id,
        licenseToken,
        entitlementStatus: this.toStatusView(row),
      };
    }

    if (row.transfers_used >= row.max_free_transfers) {
      throw new LicenseServiceError(
        403,
        'TRANSFER_LIMIT_EXCEEDED',
        'Your 1 free device transfer has already been used for this Lifetime license.'
      );
    }

    const nowIso = new Date().toISOString();
    const res = this.db
      .prepare(
        `UPDATE licenses
         SET active_device_id = ?, transfers_used = transfers_used + 1, updated_at_iso = ?
         WHERE license_id = ? AND status = 'active' AND transfers_used < max_free_transfers`
      )
      .run(newDeviceId, nowIso, row.license_id);

    if (res.changes === 0) {
      throw new LicenseServiceError(
        403,
        'TRANSFER_LIMIT_EXCEEDED',
        'Your 1 free device transfer has already been used.'
      );
    }

    this.db
      .prepare(
        `INSERT INTO device_transfers (license_id, from_device_id, to_device_id, transfer_kind, transferred_at_iso)
         VALUES (?, ?, ?, 'transfer', ?)`
      )
      .run(row.license_id, row.active_device_id, newDeviceId, nowIso);

    const updated = this.getLicenseById(row.license_id)!;
    const licenseToken = await this.issueTokenForRow(updated, newDeviceId);
    return {
      licenseId: updated.license_id,
      licenseToken,
      entitlementStatus: this.toStatusView(updated),
    };
  }

  async recoverLicense(params: {
    newDeviceId: string;
    licenseId?: string;
    recoveryCode?: string;
    platform?: BillingPlatform;
    productId?: string;
    purchaseToken?: string;
    transactionId?: string;
    originalTransactionId?: string;
    jwsRepresentation?: string;
  }): Promise<{
    licenseId: string;
    licenseToken: string;
    entitlementStatus: LicenseStatusView;
    sameDeviceRestored: boolean;
  }> {
    const newDeviceId = assertValidDeviceId(params.newDeviceId);
    let row: LicenseDbRow | null = null;

    if (params.licenseId && params.recoveryCode) {
      const candidate = this.getLicenseById(params.licenseId);
      if (!candidate) {
        throw new LicenseServiceError(404, 'LICENSE_NOT_FOUND', 'License ID not found.');
      }
      const match = timingSafeHexEqual(
        hashRecoveryCode(candidate.recovery_salt, params.recoveryCode),
        candidate.recovery_code_hash
      );
      if (!match) {
        throw new LicenseServiceError(
          403,
          'INVALID_RECOVERY_CODE',
          'Recovery code does not match this License ID.'
        );
      }
      row = candidate;
    } else if (params.platform && (params.purchaseToken || params.transactionId)) {
      const productId = params.productId || LIFETIME_PRODUCT_ID;
      const verified = await this.storeVerifier({
        platform: params.platform,
        productId,
        purchaseToken: params.purchaseToken,
        transactionId: params.transactionId,
        originalTransactionId: params.originalTransactionId,
        jwsRepresentation: params.jwsRepresentation,
      });

      const canonicalSeed =
        verified.originalTransactionId ||
        verified.transactionId ||
        params.originalTransactionId ||
        params.purchaseToken ||
        params.transactionId ||
        '';
      const tokenHash = canonicalSeed ? sha256Hex(`${params.platform}:${canonicalSeed}`) : '';

      if (verified.revoked || verified.refunded) {
        if (tokenHash) {
          const existingRev = this.getLicenseByTokenHash(tokenHash);
          if (existingRev) {
            this.revokeLicenseInternal(
              existingRev.license_id,
              'refunded',
              'Store reported refund/revocation during recovery'
            );
          }
        }
        throw new LicenseServiceError(
          403,
          'PURCHASE_REFUNDED_OR_REVOKED',
          verified.error || 'Store purchase has been refunded or revoked.'
        );
      }

      if (!verified.valid || !tokenHash) {
        throw new LicenseServiceError(
          403,
          'PURCHASE_VERIFICATION_FAILED',
          verified.error || 'Could not verify store purchase for recovery.'
        );
      }

      row = this.getLicenseByTokenHash(tokenHash);
      if (!row) {
        // First time this valid store purchase hits our backend -> bind directly
        const bound = await this.verifyAndBindStorePurchase({
          platform: params.platform,
          productId,
          deviceId: newDeviceId,
          purchaseToken: params.purchaseToken,
          transactionId: params.transactionId,
          originalTransactionId: params.originalTransactionId,
          jwsRepresentation: params.jwsRepresentation,
        });
        return {
          licenseId: bound.licenseId,
          licenseToken: bound.licenseToken,
          entitlementStatus: bound.entitlementStatus,
          sameDeviceRestored: false,
        };
      }
    } else {
      throw new LicenseServiceError(
        400,
        'MISSING_RECOVERY_PROOF',
        'Provide your License ID + Recovery Code, or restore via Google Play / App Store receipt.'
      );
    }

    if (row.status !== 'active') {
      throw new LicenseServiceError(
        403,
        'LICENSE_REVOKED',
        `This license is ${row.status} and cannot be recovered.`
      );
    }

    if (row.active_device_id === newDeviceId) {
      const licenseToken = await this.issueTokenForRow(row, newDeviceId);
      return {
        licenseId: row.license_id,
        licenseToken,
        entitlementStatus: this.toStatusView(row),
        sameDeviceRestored: true,
      };
    }

    if (row.transfers_used >= row.max_free_transfers) {
      throw new LicenseServiceError(
        403,
        'TRANSFER_LIMIT_EXCEEDED',
        `License is active on ${maskDeviceHint(
          row.active_device_id
        )} and its 1 free device transfer has already been used.`
      );
    }

    const nowIso = new Date().toISOString();
    const res = this.db
      .prepare(
        `UPDATE licenses
         SET active_device_id = ?, transfers_used = transfers_used + 1, updated_at_iso = ?
         WHERE license_id = ? AND status = 'active' AND transfers_used < max_free_transfers`
      )
      .run(newDeviceId, nowIso, row.license_id);

    if (res.changes === 0) {
      throw new LicenseServiceError(
        403,
        'TRANSFER_LIMIT_EXCEEDED',
        'Free device transfer limit reached.'
      );
    }

    this.db
      .prepare(
        `INSERT INTO device_transfers (license_id, from_device_id, to_device_id, transfer_kind, transferred_at_iso)
         VALUES (?, ?, ?, 'recovery', ?)`
      )
      .run(row.license_id, row.active_device_id, newDeviceId, nowIso);

    const updated = this.getLicenseById(row.license_id)!;
    const licenseToken = await this.issueTokenForRow(updated, newDeviceId);
    return {
      licenseId: updated.license_id,
      licenseToken,
      entitlementStatus: this.toStatusView(updated),
      sameDeviceRestored: false,
    };
  }

  private revokeLicenseInternal(
    licenseId: string,
    nextStatus: 'revoked' | 'refunded',
    reason: string
  ): LicenseStatusView {
    const row = this.getLicenseById(licenseId);
    if (!row) {
      throw new LicenseServiceError(404, 'LICENSE_NOT_FOUND', 'License ID not found.');
    }
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE licenses
         SET status = ?, revoked_at_iso = ?, revocation_reason = ?, updated_at_iso = ?
         WHERE license_id = ?`
      )
      .run(nextStatus, nowIso, reason.slice(0, 240), nowIso, row.license_id);

    return this.toStatusView(this.getLicenseById(row.license_id)!);
  }

  revokeLicense(params: {
    licenseId: string;
    status?: 'revoked' | 'refunded';
    reason?: string;
  }): LicenseStatusView {
    return this.revokeLicenseInternal(
      params.licenseId,
      params.status === 'refunded' ? 'refunded' : 'revoked',
      params.reason || 'Revoked by administrator'
    );
  }
}
