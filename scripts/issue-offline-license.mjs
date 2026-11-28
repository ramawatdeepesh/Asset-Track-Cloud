#!/usr/bin/env node
/**
 * Offline Developer License Key Issuer for Asset Track Pro (Lifetime Only)
 *
 * Security Note:
 * Private signing keys are NEVER embedded in source files or committed to git.
 * Pass the ECDSA P-256 private JWK via:
 *   1) Environment variable LICENSE_SIGNING_PRIVATE_JWK (raw JSON), or
 *   2) --key-file <path-to-private-jwk.json>
 *
 * Generate a fresh keypair cleanly:
 *   node scripts/issue-offline-license.mjs --keygen
 *
 * Sign a device-bound key (non-store sideload / enterprise builds only):
 *   LICENSE_SIGNING_PRIVATE_JWK='...' node scripts/issue-offline-license.mjs AT-8K4P-M9Q2-7XVB "Rajesh Sharma"
 */

import fs from 'node:fs';

function toBase64Url(bytes) {
  return Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function normalizeDeviceId(raw) {
  const cleaned = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.startsWith('AT') && cleaned.length === 14) {
    return `AT-${cleaned.slice(2, 6)}-${cleaned.slice(6, 10)}-${cleaned.slice(10, 14)}`;
  }
  return String(raw || '').trim().toUpperCase();
}

export async function generateLicenseSigningKeyPair() {
  const pair = await globalThis.crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const publicJwk = await globalThis.crypto.subtle.exportKey('jwk', pair.publicKey);
  const privateJwk = await globalThis.crypto.subtle.exportKey('jwk', pair.privateKey);
  return { publicJwk, privateJwk };
}

function resolvePrivateKeyFromEnvOrArg(keyFilePath) {
  if (keyFilePath) {
    const raw = fs.readFileSync(keyFilePath, 'utf8');
    return JSON.parse(raw);
  }
  const envVal = process.env.LICENSE_SIGNING_PRIVATE_JWK;
  if (envVal) {
    return JSON.parse(envVal);
  }
  throw new Error(
    'Missing private signing key. Set LICENSE_SIGNING_PRIVATE_JWK or pass --key-file <path>.'
  );
}

/**
 * @param {object} opts
 * @param {string} opts.deviceId
 * @param {'lifetime'} [opts.plan]
 * @param {string} [opts.holderName]
 * @param {string} [opts.issuedAtIso]
 * @param {JsonWebKey} [opts.privateJwk]
 * @returns {Promise<string>}
 */
export async function signOfflineLicenseKey({
  deviceId,
  plan = 'lifetime',
  holderName = undefined,
  issuedAtIso = new Date().toISOString(),
  privateJwk,
}) {
  const normalizedDeviceId = normalizeDeviceId(deviceId);
  if (!/^AT-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(normalizedDeviceId)) {
    throw new Error(
      `Invalid Device Installation Code "${deviceId}". Expected format AT-XXXX-XXXX-XXXX.`
    );
  }
  if (plan !== 'lifetime') {
    throw new Error(
      `Unsupported plan "${plan}". Asset Track Pro is strictly a Lifetime-only product.`
    );
  }

  const effectivePrivateJwk = privateJwk || resolvePrivateKeyFromEnvOrArg();
  if (!effectivePrivateJwk || !effectivePrivateJwk.d) {
    throw new Error('Provided JWK is missing private scalar "d".');
  }

  const payload = {
    v: 1,
    deviceId: normalizedDeviceId,
    plan: 'lifetime',
    ...(holderName ? { holderName: String(holderName).trim() } : {}),
    issuedAtIso,
  };

  const payloadB64 = toBase64Url(
    new TextEncoder().encode(JSON.stringify(payload))
  );
  const signingInput = new TextEncoder().encode(`ATPRO1.${payloadB64}`);

  const signingKey = await globalThis.crypto.subtle.importKey(
    'jwk',
    effectivePrivateJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );

  const signatureBuf = await globalThis.crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    signingKey,
    signingInput
  );
  const signatureB64 = toBase64Url(new Uint8Array(signatureBuf));
  return `ATPRO1.${payloadB64}.${signatureB64}`;
}

const isCliEntry =
  typeof process !== 'undefined' &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  process.argv[1].endsWith('issue-offline-license.mjs');

if (isCliEntry) {
  const args = process.argv.slice(2);
  if (args.includes('--keygen')) {
    generateLicenseSigningKeyPair()
      .then((pair) => {
        console.log(JSON.stringify(pair, null, 2));
      })
      .catch((err) => {
        console.error(err.message || err);
        process.exit(1);
      });
  } else {
    let keyFile;
    const positional = [];
    for (let i = 0; i < args.length; i += 1) {
      if (args[i] === '--key-file' && args[i + 1]) {
        keyFile = args[i + 1];
        i += 1;
      } else {
        positional.push(args[i]);
      }
    }

    const [rawDeviceId, ...holderParts] = positional;
    if (!rawDeviceId) {
      console.error(
        'Usage:\n  node scripts/issue-offline-license.mjs --keygen\n  LICENSE_SIGNING_PRIVATE_JWK=... node scripts/issue-offline-license.mjs <AT-XXXX-XXXX-XXXX> [Holder Name] [--key-file key.json]'
      );
      process.exit(1);
    }

    const holderName = holderParts.join(' ').trim() || undefined;
    const privateJwk = resolvePrivateKeyFromEnvOrArg(keyFile);
    signOfflineLicenseKey({
      deviceId: rawDeviceId,
      plan: 'lifetime',
      holderName,
      privateJwk,
    })
      .then((key) => {
        console.log(key);
      })
      .catch((err) => {
        console.error(err.message || err);
        process.exit(1);
      });
  }
}
