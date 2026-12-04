import test from 'node:test';
import assert from 'node:assert/strict';
import { installMockBrowserEnvironment } from './helpers/mockIndexedDb.ts';
import {
  clearActiveSessionDek,
  hasActiveSessionDek,
  requireWebCrypto,
} from '../src/services/cryptoVault.ts';
import {
  createLocalAuthVault,
  detectBiometricAvailability,
  loadLocalAuthMetadata,
  loadLockoutState,
  recordLocalLegalConsent,
  resetLocalAuthVault,
  updateLocalPin,
  verifyLocalPin,
  wipeLocalAuthMetadataForTestsOnly,
} from '../src/services/localAuth.ts';
import {
  addLocalExpense,
  addLocalUnit,
  createLocalProperty,
  exportEncryptedBackup,
  getLocalReceiptDocument,
  importEncryptedBackup,
  initializeLocalWorkspace,
  loadLocalVaultSnapshot,
  onboardLocalTenant,
  recordLocalPayment,
  removeLocalTenant,
  resetEntireLocalVault,
  resetLocalApplicationData,
  reverseLocalPayment,
  updateLocalTenant,
  wipeLocalVaultForTestsOnly,
} from '../src/services/localVaultStore.ts';
import { buildOfflineAlertPlan } from '../src/services/localNotifications.ts';
import { computeBackupFreshness, formatDisplayINR } from '../src/utils/formatters.ts';

test('Local PIN creation, DEK-wrapping verification, lockout, and PIN update work offline', async () => {
  installMockBrowserEnvironment();
  await wipeLocalAuthMetadataForTestsOnly();

  const meta = await createLocalAuthVault({
    workspaceName: 'Sharma Estates',
    pin: '2580',
    enableBiometrics: false,
  });

  assert.equal(meta.version, 2);
  assert.equal(meta.workspaceName, 'Sharma Estates');
  assert.equal(meta.pinLength, 4);
  assert.ok(meta.wrappedDek);
  assert.equal(meta.pinHashHex, undefined);
  assert.notEqual(meta.wrappedDek.wrappedDekB64, '2580');

  const stored = await loadLocalAuthMetadata();
  assert.ok(stored);

  clearActiveSessionDek();
  assert.equal(hasActiveSessionDek(), false);

  const badAttempt = await verifyLocalPin('9999');
  assert.equal(badAttempt.ok, false);
  assert.match(badAttempt.error || '', /4 attempts left/);
  assert.equal(hasActiveSessionDek(), false);

  const goodAttempt = await verifyLocalPin('2580');
  assert.equal(goodAttempt.ok, true);
  assert.equal(hasActiveSessionDek(), true);

  const updated = await updateLocalPin({ currentPin: '2580', newPin: '147258' });
  assert.equal(updated.pinLength, 6);
  assert.equal((await verifyLocalPin('147258')).ok, true);
  assert.equal((await verifyLocalPin('2580')).ok, false);

  const consented = await recordLocalLegalConsent('2026-11-v1');
  assert.equal(consented?.legalConsentVersion, '2026-11-v1');
  assert.ok(consented?.legalConsentAcceptedAtIso);
  const reloadedAfterConsent = await loadLocalAuthMetadata();
  assert.equal(reloadedAfterConsent?.legalConsentVersion, '2026-11-v1');
  assert.equal((await verifyLocalPin('147258')).ok, true);

  await wipeLocalAuthMetadataForTestsOnly();
});

test('Encrypted local vault supports full estate/unit/tenant/payment/reversal/ex-tenant/backup/reset lifecycle offline', async () => {
  installMockBrowserEnvironment();
  await wipeLocalAuthMetadataForTestsOnly();
  await wipeLocalVaultForTestsOnly();

  await createLocalAuthVault({
    workspaceName: 'Koregaon Estates',
    pin: '2580',
    enableBiometrics: false,
  });

  await initializeLocalWorkspace({
    orgName: 'Koregaon Estates',
    defaultUpiId: 'koregaon@icici',
  });

  const propId = await createLocalProperty({
    name: 'Lotus Residency',
    propertyType: 'Residential',
    locality: 'Indiranagar',
    city: 'Bengaluru',
    address: '12th Main Road, Bengaluru',
  });

  // Due day validation: reject 0 and 32, allow 1..31
  await assert.rejects(
    () =>
      addLocalUnit({
        propertyId: propId,
        unitCode: 'A-301',
        title: 'East Facing',
        monthlyRent: 42000,
        monthlyMaintenance: 3000,
        meterNumber: 'MTR-8821',
        dueDayOfMonth: 0,
      }),
    /between 1 and 31/
  );
  await assert.rejects(
    () =>
      addLocalUnit({
        propertyId: propId,
        unitCode: 'A-301',
        title: 'East Facing',
        monthlyRent: 42000,
        monthlyMaintenance: 3000,
        meterNumber: 'MTR-8821',
        dueDayOfMonth: 32,
      }),
    /between 1 and 31/
  );

  const unitId = await addLocalUnit({
    propertyId: propId,
    unitCode: 'A-301',
    title: 'East Facing',
    monthlyRent: 42000,
    monthlyMaintenance: 3000,
    meterNumber: 'MTR-8821',
    dueDayOfMonth: 31,
  });

  let snap = await loadLocalVaultSnapshot();
  assert.equal(snap.properties.length, 1);
  assert.equal(snap.units.length, 1);
  assert.equal(snap.units[0].id, unitId);
  assert.equal(snap.units[0].status, 'vacant');
  assert.equal(snap.units[0].dueDayOfMonth, 31);

  const agreementFile = new File(['agreement-pdf'], 'agreement.pdf', { type: 'application/pdf' });
  const idProofFile = new File(['id-proof-png'], 'aadhaar.png', { type: 'image/png' });

  // Move in on the 16th of the current calendar month so mid-month proration is always exercised
  // Security deposit 2,00,000 is excluded from due calculation
  const nowDate = new Date();
  const curYear = nowDate.getFullYear();
  const curMonthNum = nowDate.getMonth() + 1;
  const daysInCurMonth = new Date(curYear, curMonthNum, 0).getDate();
  const midMonthIso = `${curYear}-${String(curMonthNum).padStart(2, '0')}-16`;
  const nextYearLeaseEndIso = `${curYear + 1}-${String(curMonthNum).padStart(2, '0')}-15`;
  const occupiedDays = daysInCurMonth - 16 + 1;
  const expectedProratedRent = Math.round((42000 * occupiedDays) / daysInCurMonth);
  const expectedTotalDue = expectedProratedRent + 3000;

  await onboardLocalTenant({
    unit: snap.units[0],
    name: 'Rohan Mehta',
    phone: '9845012345',
    email: 'rohan@example.com',
    panNumber: 'ABCDE1234F',
    occupation: 'Product Architect',
    monthlyRent: 42000,
    securityDeposit: 200000,
    leaseStart: midMonthIso,
    leaseEnd: nextYearLeaseEndIso,
    escalationPercent: 5,
    agreementFile,
    idProofFile,
  });

  snap = await loadLocalVaultSnapshot();
  assert.equal(snap.tenants.length, 1);
  assert.ok(snap.units[0].tenantId);
  assert.ok(snap.tenants[0].agreementDocId);
  assert.equal(snap.tenants[0].agreementFileName, 'agreement.pdf');
  assert.ok(snap.tenants[0].idProofDocId);
  assert.equal(snap.tenants[0].idProofFileName, 'aadhaar.png');
  assert.equal(snap.obligations[0].amountDue, expectedTotalDue);
  assert.equal(snap.obligations[0].isProrated, true);

  const agreementDoc = await getLocalReceiptDocument(snap.tenants[0].agreementDocId!);
  assert.ok(agreementDoc);
  assert.equal(agreementDoc.fileName, 'agreement.pdf');

  // Update tenant ID proof & verify
  const updatedIdFile = new File(['passport-pdf'], 'passport.pdf', { type: 'application/pdf' });
  await updateLocalTenant({
    tenant: snap.tenants[0],
    unit: snap.units[0],
    name: snap.tenants[0].name,
    phone: snap.tenants[0].phone,
    email: snap.tenants[0].email,
    panNumber: snap.tenants[0].panNumber,
    occupation: snap.tenants[0].occupation,
    monthlyRent: 42000,
    securityDeposit: 200000,
    leaseEnd: snap.tenants[0].leaseEnd,
    escalationPercent: snap.tenants[0].escalationPercent,
    idProofFile: updatedIdFile,
  });
  snap = await loadLocalVaultSnapshot();
  assert.equal(snap.tenants[0].idProofFileName, 'passport.pdf');

  const payId = await recordLocalPayment({
    unit: snap.units[0],
    tenantId: snap.tenants[0].id,
    leaseId: snap.units[0].activeLeaseId || 'lease_1',
    obligationId: snap.obligations[0]?.id,
    rentRupees: expectedProratedRent,
    utilityRupees: 3000,
    mode: 'UPI',
    referenceId: 'UTR991122',
    notes: 'Prorated rent',
    submissionId: 'sub_test_1',
    paidOnDate: midMonthIso,
  });

  snap = await loadLocalVaultSnapshot();
  assert.equal(snap.ledger.length, 1);
  assert.equal(snap.obligations[0].amountReceived, expectedTotalDue);
  assert.equal(snap.obligations[0].balance, 0);

  await reverseLocalPayment({
    paymentId: payId,
    reason: 'Wrong UPI reference entered',
  });

  snap = await loadLocalVaultSnapshot();
  assert.equal(snap.ledger.length, 2);
  assert.equal(snap.obligations[0].amountReceived, 0);

  // Payee / Vendor expense categories & Other validation
  await addLocalExpense({
    unit: snap.units[0],
    entryType: 'Maintenance Expense',
    payee: 'Asian Paints Contractor',
    vendorCategory: 'Paint',
    amount: 4500,
    mode: 'UPI',
    notes: 'Balcony repaint',
  });

  await assert.rejects(
    () =>
      addLocalExpense({
        unit: snap.units[0],
        entryType: 'Maintenance Expense',
        payee: 'Local Vendor',
        vendorCategory: 'Other',
        amount: 1200,
        mode: 'Cash',
        notes: 'Misc',
      }),
    /comments field/i
  );

  await addLocalExpense({
    unit: snap.units[0],
    entryType: 'Maintenance Expense',
    payee: 'Kaveri Pest Control',
    vendorCategory: 'Other',
    vendorCategoryComments: 'Pest Control',
    amount: 1200,
    mode: 'Cash',
    notes: 'Kitchen treatment',
  });

  snap = await loadLocalVaultSnapshot();
  assert.equal(snap.ledger.length, 4);
  assert.equal(snap.ledger[0].vendorCategory, 'Other');
  assert.equal(snap.ledger[0].vendorCategoryComments, 'Pest Control');

  // Removing tenant preserves full record + docs in Ex-Tenants and vacates unit
  const agreementDocIdBeforeDelete = snap.tenants[0].agreementDocId!;
  await removeLocalTenant({ tenant: snap.tenants[0] });

  snap = await loadLocalVaultSnapshot();
  assert.equal(snap.tenants.length, 0);
  assert.equal(snap.exTenants.length, 1);
  assert.equal(snap.exTenants[0].status, 'ex_tenant');
  assert.equal(snap.exTenants[0].lastUnitCode, 'A-301');
  assert.equal(snap.exTenants[0].lastPropertyName, 'Lotus Residency');
  assert.equal(snap.exTenants[0].agreementDocId, agreementDocIdBeforeDelete);
  assert.equal(snap.units[0].status, 'vacant');
  assert.equal(snap.units[0].tenantId, null);

  const preservedDoc = await getLocalReceiptDocument(agreementDocIdBeforeDelete);
  assert.ok(preservedDoc);
  assert.equal(preservedDoc.fileName, 'agreement.pdf');

  const backupAtbak = await exportEncryptedBackup('KoregaonStrong#99');
  await resetLocalApplicationData();

  snap = await loadLocalVaultSnapshot();
  assert.equal(snap.properties.length, 0);
  assert.equal(snap.exTenants.length, 0);
  assert.equal(snap.ledger.length, 0);
  assert.equal(snap.profile.name, 'Koregaon Estates');

  await importEncryptedBackup(backupAtbak, 'KoregaonStrong#99');
  snap = await loadLocalVaultSnapshot();
  assert.equal(snap.properties.length, 1);
  assert.equal(snap.exTenants.length, 1);
  assert.equal(snap.ledger.length, 4);
  assert.ok(snap.lastBackupAtIso);

  const restoredDoc = await getLocalReceiptDocument(agreementDocIdBeforeDelete);
  assert.ok(restoredDoc);
  assert.equal(restoredDoc.fileName, 'agreement.pdf');

  await wipeLocalVaultForTestsOnly();
  await wipeLocalAuthMetadataForTestsOnly();
});

test('Move-out settlement, offline alerts planner, privacy masking, and 14-day backup freshness work accurately', async () => {
  installMockBrowserEnvironment();
  await wipeLocalAuthMetadataForTestsOnly();
  await wipeLocalVaultForTestsOnly();

  await createLocalAuthVault({
    workspaceName: 'Skyline Homes',
    pin: '2580',
    enableBiometrics: false,
  });

  await initializeLocalWorkspace({
    orgName: 'Skyline Homes',
    defaultUpiId: 'skyline@hdfc',
  });
  const propId = await createLocalProperty({
    name: 'Skyline Towers',
    propertyType: 'Residential',
    locality: 'Koramangala',
    city: 'Bengaluru',
    address: '80 Feet Road',
  });
  await addLocalUnit({
    propertyId: propId,
    unitCode: 'B-202',
    title: 'Corner 2BHK',
    monthlyRent: 30000,
    monthlyMaintenance: 2000,
    meterNumber: 'MTR-551',
    dueDayOfMonth: 5,
  });

  let snap = await loadLocalVaultSnapshot();
  await onboardLocalTenant({
    unit: snap.units[0],
    name: 'Ananya Rao',
    phone: '9880011223',
    email: 'ananya@example.com',
    panNumber: 'FGHIJ5678K',
    occupation: 'Designer',
    monthlyRent: 30000,
    securityDeposit: 120000,
    leaseStart: '2026-10-01',
    leaseEnd: '2026-11-25',
    escalationPercent: 5,
  });

  snap = await loadLocalVaultSnapshot();

  // Offline alert planner detects rent due + lease expiry alerts within window
  const alerts = buildOfflineAlertPlan({
    units: snap.units,
    tenants: snap.tenants,
    properties: snap.properties,
    obligations: snap.obligations,
    referenceDateIso: '2026-11-01',
  });
  assert.ok(alerts.some((a) => a.category === 'rent_due' && a.unitCode === 'B-202'));
  assert.ok(alerts.some((a) => a.category === 'lease_expiry' && a.unitCode === 'B-202'));

  // Move out with security deposit settlement deductions
  await removeLocalTenant({
    tenant: snap.tenants[0],
    settlement: {
      moveOutDateIso: '2026-11-17',
      securityDepositHeld: 120000,
      unpaidRentDeduction: 15000,
      utilityDeduction: 1800,
      damagePaintingDeduction: 6200,
      otherDeduction: 0,
      totalDeductions: 23000,
      netRefundableAmount: 97000,
      balanceOwedByTenant: 0,
      settlementMode: 'UPI',
      settlementRef: 'UTR11223344',
      notes: 'Keys handed over cleanly',
      settledAtIso: '2026-11-17T10:00:00.000Z',
    },
  });

  snap = await loadLocalVaultSnapshot();
  assert.equal(snap.units[0].status, 'vacant');
  assert.equal(snap.units[0].securityDeposit, 0);
  assert.equal(snap.exTenants.length, 1);
  assert.equal(snap.exTenants[0].settlement?.netRefundableAmount, 97000);
  assert.equal(snap.exTenants[0].settlement?.totalDeductions, 23000);
  assert.equal(snap.obligations.every((o) => o.balance === 0), true);

  // Privacy Mode masking
  assert.equal(formatDisplayINR(125000, true), '₹ ••••');
  assert.equal(formatDisplayINR(125000, false), '₹1,25,000');

  // 14+ day backup freshness calculation
  const nowMs = Date.parse('2026-11-17T12:00:00.000Z');
  const freshSummary = computeBackupFreshness({
    lastBackupAtIso: '2026-11-12T12:00:00.000Z',
    nowMs,
  });
  assert.equal(freshSummary.status, 'fresh');
  assert.equal(freshSummary.isReminderDue, false);

  const overdueSummary = computeBackupFreshness({
    lastBackupAtIso: '2026-11-01T12:00:00.000Z',
    nowMs,
  });
  assert.equal(overdueSummary.status, 'overdue');
  assert.equal(overdueSummary.isReminderDue, true);
  assert.equal(overdueSummary.daysSinceBackup, 16);

  await wipeLocalVaultForTestsOnly();
  await wipeLocalAuthMetadataForTestsOnly();
});

test('Insecure crypto fallback is rejected, iframe biometrics skip cleanly, and lock-screen reset clears vault & lockout', async () => {
  installMockBrowserEnvironment();
  await wipeLocalAuthMetadataForTestsOnly();
  await wipeLocalVaultForTestsOnly();

  // 1. Verify missing Web Crypto throws explicitly instead of using an insecure fallback
  const originalCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', {
    value: undefined,
    configurable: true,
    writable: true,
  });

  try {
    assert.throws(() => requireWebCrypto(), /Web Crypto/);
    await assert.rejects(
      () =>
        createLocalAuthVault({
          workspaceName: 'Insecure Preview Portfolio',
          pin: '4321',
          enableBiometrics: true,
        }),
      /Web Crypto/
    );
  } finally {
    if (originalCryptoDesc) {
      Object.defineProperty(globalThis, 'crypto', originalCryptoDesc);
    }
  }

  // 2. Verify detectBiometricAvailability skips WebAuthn inside cross-origin/nested iframes
  const originalWindow = (globalThis as { window?: unknown }).window;
  Object.defineProperty(globalThis, 'window', {
    value: {
      self: {},
      top: {},
      isSecureContext: true,
    },
    configurable: true,
    writable: true,
  });
  try {
    const bio = await detectBiometricAvailability();
    assert.equal(bio.available, false);
    assert.equal(bio.kind, 'none');
  } finally {
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
  }

  // 3. Verify lock-screen full reset wipes both workspace data and auth/lockout state
  await createLocalAuthVault({
    workspaceName: 'Resettable Portfolio',
    pin: '2580',
    enableBiometrics: false,
  });
  await verifyLocalPin('9999');
  assert.equal((await loadLockoutState()).failedAttempts, 1);
  await verifyLocalPin('2580');

  await initializeLocalWorkspace({
    orgName: 'Resettable Portfolio',
    defaultUpiId: 'reset@icici',
  });
  await createLocalProperty({
    name: 'Temp Heights',
    propertyType: 'Residential',
    locality: 'HSR',
    city: 'Bengaluru',
    address: '27th Main',
  });

  await resetEntireLocalVault();
  await resetLocalAuthVault();

  assert.equal(await loadLocalAuthMetadata(), null);
  assert.equal((await loadLockoutState()).failedAttempts, 0);

  // Fresh vault initialization creates empty default snapshot
  await createLocalAuthVault({
    workspaceName: 'My Rental Portfolio',
    pin: '1122',
    enableBiometrics: false,
  });
  const snapAfterReset = await loadLocalVaultSnapshot();
  assert.equal(snapAfterReset.properties.length, 0);
  assert.equal(snapAfterReset.profile.name, 'My Rental Portfolio');

  await wipeLocalVaultForTestsOnly();
  await wipeLocalAuthMetadataForTestsOnly();
});
