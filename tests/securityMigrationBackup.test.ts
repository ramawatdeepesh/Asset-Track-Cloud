import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import {
  installMockBrowserEnvironment,
  readRawMockIndexedDbRecord,
  setSimulatedQuotaBytes,
  writeRawMockIndexedDbRecord,
} from './helpers/mockIndexedDb.ts';
import {
  clearActiveSessionDek,
  deriveLegacyV1PinHashHex,
  setNativeKeystoreAdapterForTests,
} from '../src/services/cryptoVault.ts';
import {
  createLocalAuthVault,
  loadLocalAuthMetadata,
  lockLocalAuthSession,
  toggleLocalBiometrics,
  verifyLocalBiometrics,
  verifyLocalPin,
  wipeLocalAuthMetadataForTestsOnly,
} from '../src/services/localAuth.ts';
import {
  addLocalUnit,
  clearInMemoryVaultCache,
  createLocalProperty,
  detectPendingLegacyVaultData,
  exportEncryptedBackup,
  getLocalReceiptDocument,
  importEncryptedBackup,
  initializeLocalWorkspace,
  inspectBackupFile,
  loadLocalVaultSnapshot,
  onboardLocalTenant,
  recordLocalPayment,
  runVaultMigrationToEncryptedV2,
  wipeLocalVaultForTestsOnly,
} from '../src/services/localVaultStore.ts';
import { verifySignedOfflineLicenseKey } from '../src/services/localLicense.ts';
import { AssetTrackLicenseService } from '../src/server/licenseService.ts';
import { createAssetTrackApp } from '../server.ts';

test('Phase 1: Data and attachments are AES-256-GCM encrypted at rest, scrubbed on lock, and Keystore-backed for biometrics', async () => {
  const { localStorage } = installMockBrowserEnvironment();
  await wipeLocalAuthMetadataForTestsOnly();
  await wipeLocalVaultForTestsOnly();

  // Register a simulated hardware Android Keystore / iOS Keychain adapter
  const hwProtectedSecrets = new Map<string, string>();
  const hwBioSecrets = new Map<string, string>();
  setNativeKeystoreAdapterForTests({
    async setBiometricSecret(key: string, value: string) {
      hwBioSecrets.set(key, value);
    },
    async getBiometricSecret(key: string) {
      const val = hwBioSecrets.get(key);
      if (!val) throw new Error('Biometric secret not found in simulated Keystore.');
      return val;
    },
    async deleteSecret(key: string) {
      hwBioSecrets.delete(key);
      hwProtectedSecrets.delete(key);
    },
    async isSecretSaved(key: string) {
      return hwBioSecrets.has(key) || hwProtectedSecrets.has(key);
    },
    async setProtectedSecret(key: string, value: string) {
      hwProtectedSecrets.set(key, value);
    },
    async getProtectedSecret(key: string) {
      return hwProtectedSecrets.get(key) ?? null;
    },
  });

  try {
    await createLocalAuthVault({
      workspaceName: 'Sensitive Estate Vault',
      pin: '2580',
      enableBiometrics: true,
    });
    await initializeLocalWorkspace({
      orgName: 'Sensitive Estate Vault',
      defaultUpiId: 'vault@icici',
    });

    const propId = await createLocalProperty({
      name: 'Oberoi Woods',
      propertyType: 'Residential',
      locality: 'Goregaon',
      city: 'Mumbai',
      address: 'Film City Road',
    });
    await addLocalUnit({
      propertyId: propId,
      unitCode: 'C-904',
      title: 'Sea View',
      monthlyRent: 65000,
      monthlyMaintenance: 4000,
      meterNumber: 'MTR-9981',
      dueDayOfMonth: 5,
    });

    let snap = await loadLocalVaultSnapshot();
    const docFile = new File(['CONFIDENTIAL-DEED-CONTENT'], 'deed.pdf', {
      type: 'application/pdf',
    });
    await onboardLocalTenant({
      unit: snap.units[0],
      name: 'Siddharth Malhotra',
      phone: '9820012345',
      email: 'siddharth@example.com',
      panNumber: 'ZZZZZ9999Z',
      occupation: 'Surgeon',
      monthlyRent: 65000,
      securityDeposit: 300000,
      leaseStart: '2026-11-01',
      leaseEnd: '2027-10-31',
      escalationPercent: 5,
      agreementFile: docFile,
    });
    snap = await loadLocalVaultSnapshot();
    const docId = snap.tenants[0].agreementDocId!;

    // Inspect raw IndexedDB serialized JSON: sensitive values MUST NOT appear in plaintext
    const rawVaultRecord = JSON.stringify(
      readRawMockIndexedDbRecord('asset_track_vault_db', 'vault_state', 'primary_vault_v2')
    );
    const rawDocRecord = JSON.stringify(
      readRawMockIndexedDbRecord('asset_track_vault_db', 'encrypted_docs', docId)
    );
    assert.ok(rawVaultRecord.includes('"version":2'));
    for (const secret of [
      'Oberoi Woods',
      'Siddharth Malhotra',
      'ZZZZZ9999Z',
      '9820012345',
      '65000',
    ]) {
      assert.equal(rawVaultRecord.includes(secret), false, `Secret leaked in vault: ${secret}`);
    }
    const base64Plain = Buffer.from('CONFIDENTIAL-DEED-CONTENT').toString('base64');
    assert.equal(rawDocRecord.includes(base64Plain), false);

    // Ensure no sensitive customer data landed in localStorage
    assert.equal(localStorage.getItem('asset_track_local_vault_fallback_v1'), null);

    // Lock vault and clear memory -> reading throws instead of leaking data
    lockLocalAuthSession();
    clearInMemoryVaultCache();
    await assert.rejects(() => loadLocalVaultSnapshot(), /vault is locked/i);

    // Unlock via biometrics using simulated Keystore DEK
    const meta = await loadLocalAuthMetadata();
    assert.ok(meta);
    if (!meta.biometricsEnabled) {
      await verifyLocalPin('2580');
      await toggleLocalBiometrics(true, '2580');
      lockLocalAuthSession();
      clearInMemoryVaultCache();
    }
    const bioRes = await verifyLocalBiometrics();
    assert.equal(bioRes.ok, true);

    const unlockedSnap = await loadLocalVaultSnapshot();
    assert.equal(unlockedSnap.tenants[0].name, 'Siddharth Malhotra');
    const restoredDoc = await getLocalReceiptDocument(docId);
    assert.ok(restoredDoc?.dataUrl.includes(base64Plain));
  } finally {
    setNativeKeystoreAdapterForTests(null);
    await wipeLocalVaultForTestsOnly();
    await wipeLocalAuthMetadataForTestsOnly();
  }
});

test('Phase 2: Legacy v1 plaintext data migrates safely to AES-256-GCM v2 and handles interrupted migration idempotently', async () => {
  const { localStorage } = installMockBrowserEnvironment();

  // Seed legacy v1 PBKDF2 localStorage auth record
  const pinSaltHex = 'aabbccddeeff00112233445566778899';
  const pinHashHex = await deriveLegacyV1PinHashHex('2580', pinSaltHex);
  localStorage.setItem(
    'asset_track_local_auth_v1',
    JSON.stringify({
      workspaceId: 'ws_legacy_1',
      workspaceName: 'Legacy Estate',
      pinLength: 4,
      pinSaltHex,
      pinHashHex,
      biometricsEnabled: false,
      createdAtIso: '2026-01-01T00:00:00.000Z',
      updatedAtIso: '2026-01-01T00:00:00.000Z',
    })
  );

  // Seed legacy v1 plaintext IndexedDB vault_state/primary_vault with 1 property, 1 unit, 1 tenant, 1 payment, and 1 attachment
  writeRawMockIndexedDbRecord('asset_track_vault_db', 'vault_state', 'primary_vault', {
    version: 1,
    updatedAtIso: '2026-05-01T00:00:00.000Z',
    profile: { name: 'Legacy Estate', upiId: 'legacy@sbi' },
    properties: [
      {
        id: 'prop_leg_1',
        name: 'Heritage Villa',
        propertyType: 'Residential',
        locality: 'Sadashivanagar',
        city: 'Bengaluru',
        address: '1st Main',
      },
    ],
    units: [
      {
        id: 'unit_leg_1',
        propertyId: 'prop_leg_1',
        unitCode: 'V-01',
        title: 'Ground Villa',
        monthlyRent: 50000,
        monthlyMaintenance: 2500,
        securityDeposit: 200000,
        meterNumber: 'MTR-1',
        dueDayOfMonth: 5,
        status: 'occupied',
        tenantId: 'ten_leg_1',
        activeLeaseId: 'lease_leg_1',
      },
    ],
    tenants: [
      {
        id: 'ten_leg_1',
        unitId: 'unit_leg_1',
        name: 'Vikram Seth',
        phone: '9845098450',
        email: 'vikram@example.com',
        panNumber: 'LLLLL1111L',
        occupation: 'Founder',
        leaseStart: '2026-01-01',
        leaseEnd: '2026-12-31',
        escalationPercent: 5,
        securityDeposit: 200000,
        status: 'active',
        agreementDocId: 'doc_leg_1',
        agreementFileName: 'legacy-deed.pdf',
      },
    ],
    exTenants: [],
    obligations: [],
    ledger: [
      {
        id: 'pay_leg_1',
        unitId: 'unit_leg_1',
        propertyId: 'prop_leg_1',
        tenantName: 'Vikram Seth',
        entryType: 'Rent Payment',
        billingCycle: 'May 2026',
        billingCycleIso: '2026-05',
        date: '2026-05-05',
        rentAmount: 50000,
        utilityAmount: 2500,
        totalAmount: 52500,
        mode: 'UPI',
        referenceId: 'UTR-LEG-1',
        status: 'paid',
        notes: 'Legacy payment',
      },
    ],
    reminderLogs: [],
    activityEvents: [],
    receiptDocs: {
      doc_leg_1: {
        docId: 'doc_leg_1',
        fileName: 'legacy-deed.pdf',
        mimeType: 'application/pdf',
        byteSize: 21,
        dataUrl: 'data:application/pdf;base64,TEVHRUNZ',
        createdAtIso: '2026-01-01T00:00:00.000Z',
      },
    },
  }, 2);

  // Also seed encrypted_docs & vault_keyring stores so IDB v2 schema exists
  writeRawMockIndexedDbRecord('asset_track_vault_db', 'encrypted_docs', '__init', {}, 2);
  writeRawMockIndexedDbRecord('asset_track_vault_db', 'vault_keyring', '__init', {}, 2);

  const pendingBefore = await detectPendingLegacyVaultData();
  assert.equal(pendingBefore.requiresMigration, true);

  // Unlock legacy PIN -> seamlessly upgrades auth metadata to v2 DEK-wrapped without losing access
  const unlockRes = await verifyLocalPin('2580');
  assert.equal(unlockRes.ok, true);
  assert.equal(unlockRes.upgradedFromV1, true);

  // First migration run
  const mig1 = await runVaultMigrationToEncryptedV2();
  assert.equal(mig1.status.state, 'verified');
  assert.equal(mig1.migrated, true);
  assert.equal(mig1.status.migratedDocuments, 1);

  // Legacy plaintext record and legacy localStorage auth must be cleaned up ONLY after verification
  assert.equal(
    readRawMockIndexedDbRecord('asset_track_vault_db', 'vault_state', 'primary_vault'),
    undefined
  );
  assert.equal(localStorage.getItem('asset_track_local_auth_v1'), null);

  // Simulate interrupted migration: re-plant legacy primary_vault alongside migrated v2 record and re-run
  writeRawMockIndexedDbRecord('asset_track_vault_db', 'vault_state', 'primary_vault', {
    version: 1,
    updatedAtIso: '2026-05-01T00:00:00.000Z',
    profile: { name: 'Legacy Estate', upiId: 'legacy@sbi' },
    properties: [{ id: 'prop_leg_1', name: 'Heritage Villa', propertyType: 'Residential', locality: 'Sadashivanagar', city: 'Bengaluru', address: '1st Main' }],
    units: [],
    tenants: [],
    exTenants: [],
    obligations: [],
    ledger: [],
    reminderLogs: [],
    activityEvents: [],
    receiptDocs: {},
  }, 2);
  const mig2 = await runVaultMigrationToEncryptedV2();
  assert.equal(mig2.status.state, 'verified');

  const migratedSnap = await loadLocalVaultSnapshot();
  assert.equal(migratedSnap.properties.length, 1);
  assert.equal(migratedSnap.tenants.length, 1);
  assert.equal(migratedSnap.ledger.length, 1);
  const migratedDoc = await getLocalReceiptDocument('doc_leg_1');
  assert.equal(migratedDoc?.fileName, 'legacy-deed.pdf');

  await wipeLocalVaultForTestsOnly();
  await wipeLocalAuthMetadataForTestsOnly();
});

test('Phase 3: Encrypted backups handle wrong password, corrupted envelope SHA-256, and cross-device restore cleanly', async () => {
  installMockBrowserEnvironment();
  await wipeLocalAuthMetadataForTestsOnly();
  await wipeLocalVaultForTestsOnly();

  await createLocalAuthVault({
    workspaceName: 'Backup Portfolio',
    pin: '2580',
    enableBiometrics: false,
  });
  await initializeLocalWorkspace({ orgName: 'Backup Portfolio', defaultUpiId: 'bak@icici' });
  const propId = await createLocalProperty({
    name: 'Emerald Heights',
    propertyType: 'Commercial',
    locality: 'Bandra',
    city: 'Mumbai',
    address: 'Linking Road',
  });
  await addLocalUnit({
    propertyId: propId,
    unitCode: 'S-101',
    title: 'Shop Front',
    monthlyRent: 80000,
    monthlyMaintenance: 5000,
    meterNumber: 'MTR-332',
    dueDayOfMonth: 5,
  });

  const encryptedBackup = await exportEncryptedBackup('StrongVaultPass#2026');
  const inspected = await inspectBackupFile(encryptedBackup);
  assert.equal(inspected.kind, 'encrypted_v2');
  if (inspected.kind === 'encrypted_v2') {
    assert.equal(inspected.manifest.propertyCount, 1);
    assert.equal(inspected.manifest.unitCount, 1);
  }
  // Sensitive details are absent from the raw .atbak text
  assert.equal(encryptedBackup.includes('Emerald Heights'), false);
  assert.equal(encryptedBackup.includes('MTR-332'), false);

  // Wrong password fails cleanly without corrupting current device data
  await assert.rejects(
    () => importEncryptedBackup(encryptedBackup, 'WrongPassword#123'),
    /Incorrect backup password/
  );
  const stillIntact = await loadLocalVaultSnapshot();
  assert.equal(stillIntact.properties[0].name, 'Emerald Heights');

  // Corrupted payload triggers SHA-256 integrity error
  const parsed = JSON.parse(encryptedBackup);
  parsed.ciphertextB64 =
    (parsed.ciphertextB64 as string).slice(0, -4) + 'AAAA';
  await assert.rejects(
    () => importEncryptedBackup(JSON.stringify(parsed), 'StrongVaultPass#2026'),
    /corrupted or modified/i
  );

  // Clean new-device restore into fresh vault works cleanly
  clearActiveSessionDek();
  await wipeLocalVaultForTestsOnly();
  await wipeLocalAuthMetadataForTestsOnly();
  await createLocalAuthVault({
    workspaceName: 'Restoring',
    pin: '4321',
    enableBiometrics: false,
  });
  await importEncryptedBackup(encryptedBackup, 'StrongVaultPass#2026');
  const restoredSnap = await loadLocalVaultSnapshot();
  assert.equal(restoredSnap.properties[0].name, 'Emerald Heights');
  assert.equal(restoredSnap.units[0].unitCode, 'S-101');

  await wipeLocalVaultForTestsOnly();
  await wipeLocalAuthMetadataForTestsOnly();
});

test('Phase 4: FIFO write mutex prevents concurrent write loss and QuotaExceededError surfaces loudly', async () => {
  installMockBrowserEnvironment();
  await wipeLocalAuthMetadataForTestsOnly();
  await wipeLocalVaultForTestsOnly();

  await createLocalAuthVault({
    workspaceName: 'Concurrency Portfolio',
    pin: '2580',
    enableBiometrics: false,
  });
  await initializeLocalWorkspace({ orgName: 'Concurrency Portfolio', defaultUpiId: '' });
  const propId = await createLocalProperty({
    name: 'Parallel Plaza',
    propertyType: 'Residential',
    locality: 'Whitefield',
    city: 'Bengaluru',
    address: 'ITPL Main Rd',
  });

  // Fire 5 concurrent unit writes simultaneously
  await Promise.all(
    [1, 2, 3, 4, 5].map((i) =>
      addLocalUnit({
        propertyId: propId,
        unitCode: `P-10${i}`,
        title: `Unit ${i}`,
        monthlyRent: 20000 + i * 1000,
        monthlyMaintenance: 1000,
        meterNumber: `M-${i}`,
        dueDayOfMonth: 5,
      })
    )
  );

  const snap = await loadLocalVaultSnapshot();
  assert.equal(snap.units.length, 5);

  // Trigger simulated QuotaExceededError -> must fail loudly without dropping existing data
  setSimulatedQuotaBytes(150);
  await assert.rejects(
    () =>
      recordLocalPayment({
        unit: snap.units[0],
        tenantId: 'ten_1',
        leaseId: 'lease_1',
        rentRupees: 21000,
        utilityRupees: 1000,
        mode: 'UPI',
        paidOnDate: '2026-11-16',
        referenceId: 'UTR-QUOTA',
        notes: 'Over quota',
        submissionId: 'sub_q_1',
      }),
    /storage space|quota/i
  );

  setSimulatedQuotaBytes(null);
  const afterFail = await loadLocalVaultSnapshot();
  assert.equal(afterFail.units.length, 5);

  await wipeLocalVaultForTestsOnly();
  await wipeLocalAuthMetadataForTestsOnly();
});

test('Phase 5 & 6: Backend SQLite licensing enforces Lifetime-only billing, 1 active device, 1 free transfer, recovery, revocation & zero customer PII', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'asset-track-lic-'));
  const dbPath = path.join(tmpDir, 'licenses.sqlite');

  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const privateJwk = (await crypto.subtle.exportKey('jwk', keyPair.privateKey)) as JsonWebKey;
  const publicJwk = (await crypto.subtle.exportKey('jwk', keyPair.publicKey)) as JsonWebKey;

  const service = new AssetTrackLicenseService({
    dbPath,
    privateSigningJwk: privateJwk,
    allowTestMode: true,
  });

  const app = createAssetTrackApp({
    licenseService: service,
    adminSecret: 'test-admin-secret-999',
  });
  const server = app.listen(0);

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Reject annual plans
    const annualRes = await fetch(`${baseUrl}/api/license/verify-store`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        platform: 'android',
        productId: 'assettrack_pro_annual',
        purchaseToken: 'tok_annual_1',
        deviceId: 'AT-AAAA-BBBB-CCCC',
      }),
    });
    assert.equal(annualRes.status, 400);

    // 2. Verify Lifetime ₹1,999 purchase and bind to Device A
    const verifyRes = await fetch(`${baseUrl}/api/license/verify-store`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        platform: 'android',
        productId: 'assettrack_pro_lifetime',
        purchaseToken: 'play_tok_unique_001',
        deviceId: 'AT-DEV1-0001-AAAA',
      }),
    });
    assert.equal(verifyRes.status, 200);
    const verifyData = (await verifyRes.json()) as {
      licenseId: string;
      recoveryCode: string;
      licenseToken: string;
      entitlementStatus: { transfersRemaining: number };
    };
    assert.equal(verifyData.entitlementStatus.transfersRemaining, 1);
    assert.match(verifyData.recoveryCode, /^ATR-/);

    const tokenVerifyA = await verifySignedOfflineLicenseKey({
      licenseKey: verifyData.licenseToken,
      expectedDeviceId: 'AT-DEV1-0001-AAAA',
      publicJwk,
    });
    assert.equal(tokenVerifyA.ok, true);

    // 3. Reusing same purchase token silently on Device B is blocked (1 active device policy)
    const deviceBClone = await fetch(`${baseUrl}/api/license/verify-store`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        platform: 'android',
        productId: 'assettrack_pro_lifetime',
        purchaseToken: 'play_tok_unique_001',
        deviceId: 'AT-DEV2-0002-BBBB',
      }),
    });
    assert.equal(deviceBClone.status, 409);

    // 4. First free transfer from Device A -> Device B succeeds
    const transfer1 = await fetch(`${baseUrl}/api/license/transfer-device`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        licenseId: verifyData.licenseId,
        recoveryCode: verifyData.recoveryCode,
        newDeviceId: 'AT-DEV2-0002-BBBB',
      }),
    });
    assert.equal(transfer1.status, 200);
    const transfer1Data = (await transfer1.json()) as {
      entitlementStatus: { transfersRemaining: number };
      licenseToken: string;
    };
    assert.equal(transfer1Data.entitlementStatus.transfersRemaining, 0);

    // Device A status is now deactivated
    const statusA = await fetch(
      `${baseUrl}/api/license/status?licenseId=${encodeURIComponent(verifyData.licenseId)}&deviceId=AT-DEV1-0001-AAAA`
    );
    const statusAData = (await statusA.json()) as { valid: boolean; reason: string };
    assert.equal(statusAData.valid, false);

    // 5. Second transfer attempt (Device B -> Device C) is blocked (only 1 free transfer allowed)
    const transfer2 = await fetch(`${baseUrl}/api/license/transfer-device`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        licenseId: verifyData.licenseId,
        recoveryCode: verifyData.recoveryCode,
        newDeviceId: 'AT-DEV3-0003-CCCC',
      }),
    });
    assert.equal(transfer2.status, 403);

    // 6. Recovery on currently bound Device B succeeds
    const recoverB = await fetch(`${baseUrl}/api/license/recover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        licenseId: verifyData.licenseId,
        recoveryCode: verifyData.recoveryCode,
        newDeviceId: 'AT-DEV2-0002-BBBB',
      }),
    });
    assert.equal(recoverB.status, 200);

    // 7. Admin revocation requires x-license-admin-secret and revokes Device B immediately
    const unauthRevoke = await fetch(`${baseUrl}/api/license/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ licenseId: verifyData.licenseId, reason: 'refunded' }),
    });
    assert.equal(unauthRevoke.status, 401);

    const authRevoke = await fetch(`${baseUrl}/api/license/revoke`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-license-admin-secret': 'test-admin-secret-999',
      },
      body: JSON.stringify({ licenseId: verifyData.licenseId, reason: 'refunded' }),
    });
    assert.equal(authRevoke.status, 200);

    const statusBAfterRevoke = await fetch(
      `${baseUrl}/api/license/status?licenseId=${encodeURIComponent(verifyData.licenseId)}&deviceId=AT-DEV2-0002-BBBB`
    );
    const statusBData = (await statusBAfterRevoke.json()) as { valid: boolean; status: string };
    assert.equal(statusBData.valid, false);
    assert.equal(statusBData.status, 'revoked');

    // 8. Verify backend SQLite schema contains ZERO property/tenant/ledger columns
    const inspectDb = new DatabaseSync(dbPath, { readOnly: true });
    const cols = inspectDb
      .prepare('PRAGMA table_info(licenses)')
      .all()
      .map((row) => String((row as { name: string }).name));
    inspectDb.close();
    for (const forbidden of ['property', 'tenant', 'rent', 'ledger', 'upi', 'pan']) {
      assert.equal(cols.some((c) => c.toLowerCase().includes(forbidden)), false);
    }
  } finally {
    server.close();
    service.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
