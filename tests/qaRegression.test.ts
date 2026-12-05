import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  installMockBrowserEnvironment,
  readRawMockIndexedDbRecord,
} from './helpers/mockIndexedDb.ts';
import {
  KEYRING_AUTH_META_KEY,
  STORE_VAULT_KEYRING,
  VAULT_DB_NAME,
} from '../src/services/vaultDb.ts';
import {
  computeBackupFreshness,
  daysUntilDate,
  formatDisplayINR,
  formatIndianComma,
  formatIndianDate,
  formatIndianPhone,
  formatINR,
  parseIndianNumber,
} from '../src/utils/formatters.ts';
import {
  buildRentReceiptPdfDoc,
  numberToIndianWords,
} from '../src/utils/receiptPdf.ts';
import {
  formatGoogleSignInError,
  isFirebasePendingPromiseAssertion,
} from '../src/utils/firebaseAuthErrors.ts';
import {
  normalizeToIndianMobileDigits,
  parseVCardContact,
  selectBestPhoneNumber,
} from '../src/utils/contactPicker.ts';
import {
  addMonthsDateOnly,
  buildAdvanceRentSchedule,
  buildRentObligationFromLease,
  buildWhatsAppClickToChatUrl,
  calculateProratedRentForMoveIn,
  computePortfolioCycleMetrics,
  detectDuplicateOrLikelyDuplicatePayment,
  formatInternationalPhoneForWaMe,
  reconcileObligationWithPayments,
  resolveCycleDueDate,
  resolveReceiptTenant,
  selectPaymentTargetObligation,
  toDateOnlyInTimeZone,
} from '../src/domain/rentWorkflow.ts';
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
  reverseLocalPayment,
  updateLocalUnit,
  wipeLocalVaultForTestsOnly,
} from '../src/services/localVaultStore.ts';
import {
  createLocalAuthVault,
  loadLocalAuthMetadata,
  lockLocalAuthSession,
  recoverLocalPinWithSecurityQuestions,
  updateLocalSecurityQuestions,
  verifyLocalPin,
  wipeLocalAuthMetadataForTestsOnly,
} from '../src/services/localAuth.ts';
import { hasActiveSessionDek } from '../src/services/cryptoVault.ts';
import {
  buildOfflineAlertPlan,
  DEFAULT_NOTIFICATION_PREFERENCES,
} from '../src/services/localNotifications.ts';
import { buildMonthlyBookkeepingReport } from '../src/domain/monthlyReport.ts';
import {
  buildMonthlyBookkeepingCsv,
  sanitizeCsvCell,
} from '../src/utils/monthlyReportPdf.ts';
import {
  AssetTrackLicenseService,
  LIFETIME_PRODUCT_ID,
} from '../src/server/licenseService.ts';
import {
  buildScopedAuditHistory,
  calculateGstBreakdown,
  entryHasGst,
  formatGstinInput,
  getEntryGstAmount,
  getEntryWithGstAmount,
  getEntryWithoutGstAmount,
  isValidGstin,
  matchesGstFilter,
  normalizeGstCalculationMode,
  normalizeGstRate,
  parseEscalationPercent,
  sanitizeEscalationInput,
  splitTaxablePaymentComponents,
} from '../src/utils/gst.ts';
import { filterTenantsByQuery } from '../src/utils/tenantSearch.ts';
import type {
  ActivityAuditRecord,
  LedgerEntry,
  Property,
  ReminderLogEntry,
  RentObligation,
  Tenant,
  Unit,
} from '../src/types/assetTrack.ts';

function extractPdfAsciiText(doc: { output: (type: 'arraybuffer') => ArrayBuffer }): string {
  const bytes = new Uint8Array(doc.output('arraybuffer'));
  return Buffer.from(bytes)
    .toString('latin1')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')');
}

/* ============================================================================
 * QA-MOD-01: FORMATTERS, INDIAN NUMBERING & DST-SAFE CALENDAR UTILITIES
 * ========================================================================== */
test('QA-MOD-01: Formatters handle Indian grouping, negative values, multi-dot inputs, and UTC/DST dates', () => {
  assert.equal(formatINR(0), '₹0');
  assert.equal(formatINR(1245000), '₹12,45,000');
  assert.equal(formatINR(-25000), '-₹25,000');
  assert.equal(formatINR(1500, { showPlus: true }), '+₹1,500');
  assert.equal(formatDisplayINR(-25000, true), '-₹ ••••');

  // DEFECT-03 regression: negative sign preserved in formatIndianComma
  assert.equal(formatIndianComma(250000), '2,50,000');
  assert.equal(formatIndianComma(-250000), '-2,50,000');
  assert.equal(formatIndianComma('-0'), '0');
  assert.equal(formatIndianComma(''), '');

  // DEFECT-03 regression: multiple decimal points handled safely instead of returning 0
  assert.equal(parseIndianNumber('₹1,25,000.50'), 125000.5);
  assert.equal(parseIndianNumber('12.34.56'), 12.3456);
  assert.equal(parseIndianNumber('abc'), 0);

  assert.equal(formatIndianPhone('9876543210'), '98765 43210');

  // DEFECT-03 regression: UTC calendar formatting & DST-safe day diffs
  assert.equal(formatIndianDate('2024-02-29'), '29 Feb 2024');
  assert.equal(formatIndianDate('2026-01-01'), '01 Jan 2026');
  assert.equal(formatIndianDate(undefined), '—');
  assert.equal(formatIndianDate('invalid-date'), 'invalid-date');

  // Across US DST spring-forward (2026-03-08) and fall-back (2026-11-01)
  assert.equal(daysUntilDate('2026-03-10', '2026-03-07'), 3);
  assert.equal(daysUntilDate('2026-11-03', '2026-10-31'), 3);
  assert.equal(daysUntilDate('2024-03-01', '2024-02-28'), 2); // leap year
  assert.ok(Number.isNaN(daysUntilDate('2026-02-30', '2026-02-01')));

  // Backup freshness boundary at 13 vs 14 days
  const nowMs = Date.parse('2026-11-20T10:00:00.000Z');
  const dayMs = 86_400_000;
  assert.equal(
    computeBackupFreshness({
      lastBackupAtIso: new Date(nowMs - 13 * dayMs).toISOString(),
      nowMs,
    }).status,
    'fresh'
  );
  assert.equal(
    computeBackupFreshness({
      lastBackupAtIso: new Date(nowMs - 14 * dayMs).toISOString(),
      nowMs,
    }).status,
    'overdue'
  );
});

/* ============================================================================
 * QA-MOD-02: HRA RECEIPT PDF & INDIAN NUMBER WORDS (DEFECT-01 & DEFECT-02)
 * ========================================================================== */
test('QA-MOD-02: numberToIndianWords handles >=100 Crore recursively and receipt PDF marks reversed receipts VOID', () => {
  assert.equal(numberToIndianWords(0), 'Rupees Zero Only');
  assert.equal(numberToIndianWords(25500), 'Rupees Twenty-Five Thousand Five Hundred Only');
  assert.equal(numberToIndianWords(10000000), 'Rupees One Crore Only');
  // DEFECT-01 regression: >= 100 Crore must NEVER produce "undefined Crore"
  const hundredCrore = numberToIndianWords(1000000000);
  assert.equal(hundredCrore, 'Rupees One Hundred Crore Only');
  assert.ok(!hundredCrore.includes('undefined'));

  const largePortfolio = numberToIndianWords(1234567890);
  assert.equal(
    largePortfolio,
    'Rupees One Hundred Twenty-Three Crore Forty-Five Lakh Sixty-Seven Thousand Eight Hundred Ninety Only'
  );
  assert.equal(numberToIndianWords(-25000), 'Minus Rupees Twenty-Five Thousand Only');

  const sampleProp: Property = {
    id: 'p1',
    name: 'Emerald Heights',
    locality: 'Indiranagar',
    address: 'Indiranagar, Bengaluru',
    city: 'Bengaluru',
    imageUrl: '',
    propertyType: 'Residential',
  };
  const sampleUnit: Unit = {
    id: 'u1',
    propertyId: 'p1',
    unitCode: 'A-101',
    title: '2BHK Flat',
    monthlyRent: 25000,
    monthlyMaintenance: 0,
    securityDeposit: 75000,
    dueDayOfMonth: 5,
    status: 'paid',
    tenantId: 't1',
    meterNumber: 'M-101',
    utilityPending: 0,
  };
  const sampleTenant: Tenant = {
    id: 't1',
    unitId: 'u1',
    name: 'Aarav Mehta',
    phone: '9876543210',
    email: 'aarav@example.com',
    leaseStart: '2026-01-01',
    leaseEnd: '2026-12-31',
    escalationPercent: 5,
    panNumber: 'ABCDE1234F',
    occupation: 'Engineer',
  };

  // 1. Valid paid receipt -> HRA compliant
  const validEntry: LedgerEntry = {
    id: 'pay1',
    unitId: 'u1',
    propertyId: 'p1',
    tenantName: 'Aarav Mehta',
    billingCycle: 'Nov 2026',
    billingCycleIso: '2026-11',
    date: '2026-11-02',
    entryType: 'Rent & Utility',
    rentAmount: 25000,
    utilityAmount: 0,
    totalAmount: 25000,
    mode: 'UPI',
    referenceId: 'UTR-1001',
    status: 'paid',
    notes: 'Paid on time',
    entryKind: 'payment',
    receiptStatus: 'posted',
  };
  const validPdfText = extractPdfAsciiText(
    buildRentReceiptPdfDoc({
      entry: validEntry,
      unit: sampleUnit,
      property: sampleProp,
      tenant: sampleTenant,
      landlordProfile: { name: 'Rajesh Sharma', upiId: 'rajesh@upi' },
    })
  );
  assert.ok(validPdfText.includes('RENT RECEIPT & INVOICE'));
  assert.ok(validPdfText.includes('PAID / SETTLED'));
  assert.ok(validPdfText.includes('Valid for Income Tax HRA exemption claims'));

  // 2. DEFECT-02 regression: Voided original receipt MUST NOT show PAID or valid HRA declaration
  const voidedEntry: LedgerEntry = {
    ...validEntry,
    receiptStatus: 'reversed',
  };
  const voidedPdfText = extractPdfAsciiText(
    buildRentReceiptPdfDoc({
      entry: voidedEntry,
      unit: sampleUnit,
      property: sampleProp,
      tenant: sampleTenant,
    })
  );
  assert.ok(voidedPdfText.includes('VOIDED RENT RECEIPT'));
  assert.ok(voidedPdfText.includes('REVERSED / VOID'));
  assert.ok(voidedPdfText.includes('VOIDED / NOT VALID FOR SECTION 10(13A) HRA CLAIMS'));
  assert.ok(voidedPdfText.includes('VOID / REVERSAL AUDIT NOTICE'));
  assert.ok(!voidedPdfText.includes('PAID / SETTLED'));

  // 3. DEFECT-02 regression: Reversal entry preserves negative sign and marks non-HRA
  const reversalEntry: LedgerEntry = {
    ...validEntry,
    id: 'rev1',
    entryKind: 'reversal',
    receiptStatus: 'posted',
    rentAmount: -25000,
    totalAmount: -25000,
    referenceId: 'REV-UTR-1001',
  };
  const reversalPdfText = extractPdfAsciiText(
    buildRentReceiptPdfDoc({
      entry: reversalEntry,
      unit: sampleUnit,
      property: sampleProp,
      tenant: sampleTenant,
    })
  );
  assert.ok(reversalPdfText.includes('PAYMENT REVERSAL NOTE'));
  assert.ok(reversalPdfText.includes('-Rs. 25,000'));
  assert.ok(reversalPdfText.includes('Minus Rupees Twenty-Five Thousand Only'));
  assert.ok(reversalPdfText.includes('VOIDED / NOT VALID FOR SECTION 10(13A) HRA CLAIMS'));
});

/* ============================================================================
 * QA-MOD-03: RENT WORKFLOW, PRORATION, CLAMPING & DEDUPLICATION EDGE CASES
 * ========================================================================== */
test('QA-MOD-03: Rent workflow handles leap year proration, dueDay clamping, overpayments & ±3d duplicate checks', () => {
  // Leap year Feb 29 move-in: 1 active day out of 29
  const leapProration = calculateProratedRentForMoveIn({
    monthlyRentRupees: 29000,
    billingCycle: '2024-02',
    leaseStartIso: '2024-02-29',
  });
  assert.equal(leapProration.isProrated, true);
  assert.equal(leapProration.totalDaysInCycle, 29);
  assert.equal(leapProration.occupiedDays, 1);
  assert.equal(leapProration.effectiveRentRupees, 1000);

  // Future move-in returns 0
  const futureMoveIn = calculateProratedRentForMoveIn({
    monthlyRentRupees: 25000,
    billingCycle: '2026-10',
    leaseStartIso: '2026-11-05',
  });
  assert.equal(futureMoveIn.effectiveRentRupees, 0);

  // Due-day clamping across Feb (leap & non-leap) and 30-day months
  assert.equal(resolveCycleDueDate('2026-02', 31), '2026-02-28');
  assert.equal(resolveCycleDueDate('2024-02', 31), '2024-02-29');
  assert.equal(resolveCycleDueDate('2026-04', 31), '2026-04-30');

  // Overpayment credit reconciliation
  const ob = buildRentObligationFromLease({
    id: 'ob_u1_2026-11',
    propertyId: 'p1',
    unitId: 'u1',
    leaseId: 'l1',
    tenantId: 't1',
    billingCycle: '2026-11',
    dueDayOfMonth: 5,
    monthlyRentRupees: 20000,
    maintenanceRupees: 2000,
    utilityShareRupees: 0,
    referenceDateIso: '2026-11-04',
  });
  assert.equal(ob.amountDue, 22000);

  const overpayEntry: LedgerEntry = {
    id: 'pay_over',
    unitId: 'u1',
    propertyId: 'p1',
    tenantName: 'Aarav',
    billingCycle: 'Nov 2026',
    billingCycleIso: '2026-11',
    date: '2026-11-04',
    entryType: 'Rent & Utility',
    rentAmount: 25000,
    utilityAmount: 0,
    totalAmount: 25000,
    mode: 'UPI',
    referenceId: 'UTR-OVER',
    status: 'paid',
    notes: '',
    entryKind: 'payment',
    receiptStatus: 'posted',
    obligationId: ob.id,
  };
  const { obligation: reconciled } = reconcileObligationWithPayments({
    obligation: ob,
    entries: [overpayEntry],
    referenceDateIso: '2026-11-04',
  });
  assert.equal(reconciled.balance, 0);
  assert.equal(reconciled.overpaymentCredit, 3000);
  assert.equal(reconciled.obligationStatus, 'paid');

  // Duplicate detection within ±3 days vs outside ±3 days
  const dupMatch = detectDuplicateOrLikelyDuplicatePayment({
    existingEntries: [overpayEntry],
    unitId: 'u1',
    amountRupees: 25000,
    mode: 'UPI',
    paidOnDate: '2026-11-07',
  });
  assert.equal(dupMatch.kind, 'likely_duplicate');

  const nonDupMatch = detectDuplicateOrLikelyDuplicatePayment({
    existingEntries: [overpayEntry],
    unitId: 'u1',
    amountRupees: 25000,
    mode: 'UPI',
    paidOnDate: '2026-11-08',
  });
  assert.equal(nonDupMatch.kind, 'none');

  // WhatsApp E.164 normalization
  assert.equal(formatInternationalPhoneForWaMe('098765-43210'), '919876543210');
  const waLink = buildWhatsAppClickToChatUrl('98765 43210', 'Rent due Rs 22,000');
  assert.ok(waLink?.startsWith('https://wa.me/919876543210?text='));
});

/* ============================================================================
 * QA-MOD-04 & QA-MOD-05: VAULT STORE DEFECT REGRESSIONS (DEFECT-05 to DEFECT-09)
 * ========================================================================== */
test('QA-MOD-04/05: Vault validates amounts, preserves cross-month cycle, restores utility/lastPaidDate on reversal, syncs edits & partial move-out deductions', async () => {
  installMockBrowserEnvironment();
  await wipeLocalAuthMetadataForTestsOnly();
  await wipeLocalVaultForTestsOnly();

  await createLocalAuthVault({ workspaceName: 'QA Estates', pin: '4321', enableBiometrics: false });
  await initializeLocalWorkspace({ orgName: 'QA Owner', defaultUpiId: 'qa@upi' });

  const propId = await createLocalProperty({
    name: 'Sunrise Towers',
    locality: 'Koramangala',
    address: 'Koramangala, Bengaluru',
    city: 'Bengaluru',
    propertyType: 'Residential',
  });
  const unitId = await addLocalUnit({
    propertyId: propId,
    unitCode: 'B-202',
    title: '2BHK',
    monthlyRent: 20000,
    monthlyMaintenance: 2000,
    dueDayOfMonth: 5,
    meterNumber: 'M-202',
  });

  let snap = await loadLocalVaultSnapshot();
  let unit = snap.units.find((u) => u.id === unitId)!;

  await onboardLocalTenant({
    unit,
    name: 'Meera Nair',
    phone: '9988776655',
    email: 'meera@example.com',
    panNumber: 'MEERA1234K',
    occupation: 'Architect',
    leaseStart: '2026-01-01',
    leaseEnd: '2027-01-01',
    escalationPercent: 5,
    monthlyRent: 20000,
    securityDeposit: 50000,
  });

  // DEFECT-09 regression: editing unit rent/maintenance syncs unpaid current-cycle obligation
  snap = await loadLocalVaultSnapshot();
  unit = snap.units.find((u) => u.id === unitId)!;
  const tenant = snap.tenants.find((t) => t.unitId === unitId)!;
  const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
  const currentCycle = todayIso.slice(0, 7);

  const initialOb = snap.obligations.find(
    (o) => o.unitId === unitId && o.billingCycle === currentCycle
  )!;
  assert.equal(initialOb.amountDue, 22000); // 20000 + 2000

  await updateLocalUnit({
    unit,
    title: '2BHK Corner',
    monthlyRent: 22000,
    monthlyMaintenance: 2500,
    meterNumber: 'M-202A',
    dueDayOfMonth: 10,
  });

  snap = await loadLocalVaultSnapshot();
  unit = snap.units.find((u) => u.id === unitId)!;
  const syncedOb = snap.obligations.find(
    (o) => o.unitId === unitId && o.billingCycle === currentCycle
  )!;
  assert.equal(syncedOb.amountDue, 24500); // 22000 + 2500
  assert.equal(syncedOb.balance, 24500);
  assert.equal(syncedOb.dueDate, resolveCycleDueDate(currentCycle, 10));

  // DEFECT-06 regression: reject <= 0 or NaN payments and expenses
  await assert.rejects(
    () =>
      recordLocalPayment({
        unit,
        tenantId: tenant.id,
        leaseId: unit.activeLeaseId || 'lease_1',
        obligationId: syncedOb.id,
        rentRupees: 0,
        utilityRupees: 0,
        mode: 'UPI',
        referenceId: 'ZERO',
        paidOnDate: todayIso,
        notes: '',
        submissionId: 'sub_zero',
      }),
    /greater than ₹0/
  );
  await assert.rejects(
    () =>
      recordLocalPayment({
        unit,
        tenantId: tenant.id,
        leaseId: unit.activeLeaseId || 'lease_1',
        obligationId: syncedOb.id,
        rentRupees: -5000,
        utilityRupees: 0,
        mode: 'UPI',
        referenceId: 'NEG',
        paidOnDate: todayIso,
        notes: '',
        submissionId: 'sub_neg',
      }),
    /non-negative/
  );
  await assert.rejects(
    () =>
      addLocalExpense({
        unit,
        entryType: 'Maintenance Expense',
        payee: 'Plumber',
        amount: 0,
        mode: 'Cash',
        notes: '',
      }),
    /greater than ₹0/
  );
  await assert.rejects(
    () =>
      addLocalExpense({
        unit,
        entryType: 'Maintenance Expense',
        payee: '   ',
        amount: 500,
        mode: 'Cash',
        notes: '',
      }),
    /payee/i
  );

  // DEFECT-07a regression: expense entries CANNOT be reversed via reverseLocalPayment
  const expId = await addLocalExpense({
    unit,
    entryType: 'Maintenance Expense',
    payee: 'Ramesh Plumbing',
    vendorCategory: 'Plumbing',
    amount: 1200,
    mode: 'UPI',
    notes: 'Pipe repair',
  });
  await assert.rejects(
    () => reverseLocalPayment({ paymentId: expId, reason: 'Try reversing expense' }),
    /Expense entries cannot be reversed/
  );

  // DEFECT-05 regression: paying an earlier obligation on a later month preserves obligation's billingCycleIso
  // Record payment with utility share against current-cycle obligation on a date in the NEXT month
  const [yr, mo] = currentCycle.split('-').map(Number);
  const nextMonthDate =
    mo === 12
      ? `${yr + 1}-01-03`
      : `${yr}-${String(mo + 1).padStart(2, '0')}-03`;

  const payId = await recordLocalPayment({
    unit,
    tenantId: tenant.id,
    leaseId: unit.activeLeaseId || 'lease_1',
    obligationId: syncedOb.id,
    rentRupees: 24500,
    utilityRupees: 1500,
    mode: 'UPI',
    referenceId: 'UTR-LATE-01',
    paidOnDate: nextMonthDate,
    notes: 'Paid 3 days into next month',
    submissionId: 'sub_cross_month',
  });

  snap = await loadLocalVaultSnapshot();
  const recordedEntry = snap.ledger.find((l) => l.id === payId)!;
  assert.equal(recordedEntry.billingCycleIso, currentCycle);
  assert.equal(recordedEntry.date, nextMonthDate);
  unit = snap.units.find((u) => u.id === unitId)!;
  assert.equal(unit.utilityPending, 0);
  assert.equal(unit.lastPaidDate, nextMonthDate);

  // DEFECT-07b & 07c regression: reversing restores utilityPending AND clears lastPaidDate when no other payments exist
  await reverseLocalPayment({ paymentId: payId, reason: 'Wrong UTR logged' });
  snap = await loadLocalVaultSnapshot();
  unit = snap.units.find((u) => u.id === unitId)!;
  assert.equal(unit.utilityPending, 1500);
  assert.equal(unit.lastPaidDate, undefined);
  const obAfterRev = snap.obligations.find((o) => o.id === syncedOb.id)!;
  assert.equal(obAfterRev.balance, 24500);

  // DEFECT-08 regression: deposit shortfall (deposit ₹10,000 < unpaid rent ₹24,500) preserves ₹14,500 open balance
  await removeLocalTenant({
    tenant,
    settlement: {
      moveOutDateIso: todayIso,
      securityDepositHeld: 10000,
      unpaidRentDeduction: 24500,
      utilityDeduction: 0,
      damagePaintingDeduction: 0,
      otherDeduction: 0,
      totalDeductions: 24500,
      netRefundableAmount: 0,
      balanceOwedByTenant: 14500,
      settlementMode: 'UPI',
      settledAtIso: new Date().toISOString(),
    },
  });

  snap = await loadLocalVaultSnapshot();
  const obAfterMoveOut = snap.obligations.find((o) => o.id === syncedOb.id)!;
  assert.equal(obAfterMoveOut.balance, 14500); // ₹10,000 recovered from deposit; ₹14,500 shortfall preserved!
  assert.equal(obAfterMoveOut.obligationStatus, 'partially_paid');
  assert.equal(snap.exTenants.length, 1);
  assert.equal(snap.units.find((u) => u.id === unitId)?.status, 'vacant');

  await wipeLocalVaultForTestsOnly();
  await wipeLocalAuthMetadataForTestsOnly();
});

/* ============================================================================
 * QA-MOD-06: ATOMIC RESTORE PROTECTION ON QUOTA FAILURE (DEFECT-10)
 * ========================================================================== */
test('QA-MOD-06: Restore failure due to storage quota preserves existing encrypted documents', async () => {
  installMockBrowserEnvironment();
  await wipeLocalAuthMetadataForTestsOnly();
  await wipeLocalVaultForTestsOnly();

  await createLocalAuthVault({ workspaceName: 'Restore Safe Estate', pin: '1234', enableBiometrics: false });
  await initializeLocalWorkspace({ orgName: 'Owner', defaultUpiId: 'owner@upi' });

  const propId = await createLocalProperty({
    name: 'Safe Haven',
    locality: 'Baner',
    address: 'Baner, Pune',
    city: 'Pune',
    propertyType: 'Residential',
  });
  const unitId = await addLocalUnit({
    propertyId: propId,
    unitCode: 'C-1',
    title: '1BHK',
    monthlyRent: 15000,
    monthlyMaintenance: 0,
    dueDayOfMonth: 5,
    meterNumber: 'M-1',
  });
  let snap = await loadLocalVaultSnapshot();
  const unit = snap.units.find((u) => u.id === unitId)!;

  await onboardLocalTenant({
    unit,
    name: 'Doc Tenant',
    phone: '9123456789',
    email: 'doc@example.com',
    panNumber: 'DOCPT1234A',
    occupation: 'Designer',
    leaseStart: '2026-01-01',
    leaseEnd: '2026-12-31',
    escalationPercent: 5,
    monthlyRent: 15000,
    securityDeposit: 30000,
    agreementFile: new File(['AGREEMENT_PAYLOAD_BYTES'], 'lease.pdf', { type: 'application/pdf' }),
  });

  snap = await loadLocalVaultSnapshot();
  const agreementDocId = snap.tenants[0].agreementDocId!;
  assert.ok(agreementDocId);

  const backupJson = await exportEncryptedBackup('StrongPass!2026');

  // Simulate tight storage quota where only 10 bytes are available
  const origStorage = navigator.storage;
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: {
      estimate: async () => ({ usage: 1000, quota: 1010 }),
    },
  });

  try {
    await assert.rejects(
      () => importEncryptedBackup(backupJson, 'StrongPass!2026'),
      /Not enough device storage space/
    );
  } finally {
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: origStorage,
    });
  }

  // Existing encrypted agreement document MUST STILL BE INTACT (not cleared before quota check!)
  const existingDoc = await getLocalReceiptDocument(agreementDocId);
  assert.ok(existingDoc, 'Existing encrypted document must survive a failed quota restore');
  assert.equal(existingDoc.fileName, 'lease.pdf');

  await wipeLocalVaultForTestsOnly();
  await wipeLocalAuthMetadataForTestsOnly();
});

/* ============================================================================
 * QA-MOD-07: OFFLINE NOTIFICATIONS ROBUSTNESS (DEFECT-04)
 * ========================================================================== */
test('QA-MOD-07: buildOfflineAlertPlan ignores malformed leaseEnd dates without throwing and plans valid windows', () => {
  const props: Property[] = [
    {
      id: 'p1',
      name: 'Oakwood',
      locality: 'Bandra',
      address: 'Bandra, Mumbai',
      city: 'Mumbai',
      imageUrl: '',
      propertyType: 'Residential',
    },
  ];
  const units: Unit[] = [
    {
      id: 'u1',
      propertyId: 'p1',
      unitCode: '101',
      title: '1BHK',
      monthlyRent: 20000,
      monthlyMaintenance: 0,
      securityDeposit: 50000,
      dueDayOfMonth: 5,
      status: 'overdue',
      tenantId: 't1',
      meterNumber: 'M1',
      utilityPending: 0,
    },
    {
      id: 'u2',
      propertyId: 'p1',
      unitCode: '102',
      title: '2BHK',
      monthlyRent: 30000,
      monthlyMaintenance: 0,
      securityDeposit: 60000,
      dueDayOfMonth: 10,
      status: 'due_soon',
      tenantId: 't2',
      meterNumber: 'M2',
      utilityPending: 0,
    },
  ];
  const tenants: Tenant[] = [
    {
      id: 't1',
      unitId: 'u1',
      name: 'Corrupt Date Tenant',
      phone: '9999999999',
      email: '',
      leaseStart: '2026-01-01',
      leaseEnd: '2026-02-31', // Invalid calendar date!
      escalationPercent: 5,
      panNumber: '',
      occupation: '',
    },
    {
      id: 't2',
      unitId: 'u2',
      name: 'Valid Expiry Tenant',
      phone: '8888888888',
      email: '',
      leaseStart: '2026-01-01',
      leaseEnd: '2026-12-15', // 35 days after 2026-11-10 -> both 30d and 7d alerts fire
      escalationPercent: 5,
      panNumber: '',
      occupation: '',
    },
  ];

  // DEFECT-04 regression: must not throw on invalid leaseEnd or dueDate
  const alerts = buildOfflineAlertPlan({
    units,
    tenants,
    properties: props,
    obligations: [],
    preferences: DEFAULT_NOTIFICATION_PREFERENCES,
    referenceDateIso: '2026-11-10',
  });

  assert.ok(alerts.some((a) => a.category === 'overdue' && a.unitCode === '101'));
  const expiryAlerts = alerts.filter((a) => a.category === 'lease_expiry' && a.unitCode === '102');
  assert.equal(expiryAlerts.length, 2);

  const disabledAlerts = buildOfflineAlertPlan({
    units,
    tenants,
    properties: props,
    obligations: [],
    preferences: { ...DEFAULT_NOTIFICATION_PREFERENCES, enabled: false },
    referenceDateIso: '2026-11-10',
  });
  assert.equal(disabledAlerts.length, 0);
});

/* ============================================================================
 * QA-MOD-08: MONTHLY BOOKS CROSS-MONTH RECONCILIATION & CSV INJECTION (DEFECT-13 & 14)
 * ========================================================================== */
test('QA-MOD-08: Monthly books reconcile cross-month reversals per property and neutralize CSV formula injection', () => {
  // DEFECT-14 regression: CSV formula injection defense
  assert.equal(sanitizeCsvCell('=SUM(A1:A10)'), "'=SUM(A1:A10)");
  assert.equal(sanitizeCsvCell('+cmd|/C calc'), "'+cmd|/C calc");
  assert.equal(sanitizeCsvCell('-2+3'), "'-2+3");
  assert.equal(sanitizeCsvCell('@evil'), "'@evil");
  assert.equal(sanitizeCsvCell('  =1+1'), "'  =1+1");
  assert.equal(sanitizeCsvCell('Normal, "Quoted"'), '"Normal, ""Quoted"""');
  // Genuine numbers (including negative amounts) stay numeric for Excel/Tally
  assert.equal(sanitizeCsvCell(-5000), '-5000');
  assert.equal(sanitizeCsvCell(25000), '25000');

  // DEFECT-13 regression: cross-month reversal deducted identically in summary & propertySummaries
  const props: Property[] = [
    {
      id: 'p1',
      name: 'North Wing',
      locality: 'Hauz Khas',
      address: 'Hauz Khas, Delhi',
      city: 'Delhi',
      imageUrl: '',
      propertyType: 'Residential',
    },
    {
      id: 'p2',
      name: 'South Wing',
      locality: 'Sector 62',
      address: 'Sector 62, Noida',
      city: 'Noida',
      imageUrl: '',
      propertyType: 'Residential',
    },
  ];
  const units: Unit[] = [
    {
      id: 'u1',
      propertyId: 'p1',
      unitCode: 'N-1',
      title: 'Flat 1',
      monthlyRent: 30000,
      monthlyMaintenance: 0,
      securityDeposit: 60000,
      dueDayOfMonth: 5,
      status: 'paid',
      tenantId: 't1',
      meterNumber: 'M1',
      utilityPending: 0,
    },
    {
      id: 'u2',
      propertyId: 'p2',
      unitCode: 'S-1',
      title: 'Flat 2',
      monthlyRent: 20000,
      monthlyMaintenance: 0,
      securityDeposit: 40000,
      dueDayOfMonth: 5,
      status: 'paid',
      tenantId: 't2',
      meterNumber: 'M2',
      utilityPending: 0,
    },
  ];
  const tenants: Tenant[] = [
    {
      id: 't1',
      unitId: 'u1',
      name: '=HYPERLINK("http://evil")',
      phone: '9876543210',
      email: '',
      leaseStart: '2026-01-01',
      leaseEnd: '2026-12-31',
      escalationPercent: 5,
      panNumber: '',
      occupation: '',
    },
    {
      id: 't2',
      unitId: 'u2',
      name: 'Kiran Verma',
      phone: '9876543211',
      email: '',
      leaseStart: '2026-01-01',
      leaseEnd: '2026-12-31',
      escalationPercent: 5,
      panNumber: '',
      occupation: '',
    },
  ];
  const obs: RentObligation[] = [
    {
      id: 'ob_u1_2026-11',
      propertyId: 'p1',
      unitId: 'u1',
      leaseId: 'l1',
      tenantId: 't1',
      billingCycle: '2026-11',
      dueDate: '2026-11-05',
      amountDue: 30000,
      amountReceived: 30000,
      balance: 0,
      overpaymentCredit: 0,
      obligationStatus: 'paid',
      uiStatus: 'paid',
      paymentCount: 1,
    },
    {
      id: 'ob_u2_2026-11',
      propertyId: 'p2',
      unitId: 'u2',
      leaseId: 'l2',
      tenantId: 't2',
      billingCycle: '2026-11',
      dueDate: '2026-11-05',
      amountDue: 20000,
      amountReceived: 20000,
      balance: 0,
      overpaymentCredit: 0,
      obligationStatus: 'paid',
      uiStatus: 'paid',
      paymentCount: 1,
    },
  ];
  const ledger: LedgerEntry[] = [
    // Prior-month receipt (Oct) that got reversed in Nov
    {
      id: 'pay_oct',
      unitId: 'u1',
      propertyId: 'p1',
      tenantName: '=HYPERLINK("http://evil")',
      billingCycle: 'Oct 2026',
      billingCycleIso: '2026-10',
      date: '2026-10-04',
      entryType: 'Rent & Utility',
      rentAmount: 10000,
      utilityAmount: 0,
      totalAmount: 10000,
      mode: 'UPI',
      referenceId: 'UTR-OCT',
      status: 'paid',
      notes: '',
      entryKind: 'payment',
      receiptStatus: 'reversed',
    },
    // Reversal posted in Nov referencing Oct receipt
    {
      id: 'rev_nov',
      unitId: 'u1',
      propertyId: 'p1',
      tenantName: '=HYPERLINK("http://evil")',
      billingCycle: 'Nov 2026',
      billingCycleIso: '2026-11',
      date: '2026-11-02',
      entryType: 'Rent & Utility',
      rentAmount: -10000,
      utilityAmount: 0,
      totalAmount: -10000,
      mode: 'UPI',
      referenceId: 'REV-UTR-OCT',
      status: 'due_soon',
      notes: '+Reversal note',
      entryKind: 'reversal',
      receiptStatus: 'posted',
      reversesId: 'pay_oct',
    },
    // Regular Nov receipts
    {
      id: 'pay_nov_1',
      unitId: 'u1',
      propertyId: 'p1',
      tenantName: '=HYPERLINK("http://evil")',
      billingCycle: 'Nov 2026',
      billingCycleIso: '2026-11',
      date: '2026-11-03',
      entryType: 'Rent & Utility',
      rentAmount: 30000,
      utilityAmount: 0,
      totalAmount: 30000,
      mode: 'UPI',
      referenceId: 'UTR-NOV1',
      status: 'paid',
      notes: '',
      entryKind: 'payment',
      receiptStatus: 'posted',
      obligationId: 'ob_u1_2026-11',
    },
    {
      id: 'pay_nov_2',
      unitId: 'u2',
      propertyId: 'p2',
      tenantName: 'Kiran Verma',
      billingCycle: 'Nov 2026',
      billingCycleIso: '2026-11',
      date: '2026-11-04',
      entryType: 'Rent & Utility',
      rentAmount: 20000,
      utilityAmount: 0,
      totalAmount: 20000,
      mode: 'NEFT',
      referenceId: 'UTR-NOV2',
      status: 'paid',
      notes: '',
      entryKind: 'payment',
      receiptStatus: 'posted',
      obligationId: 'ob_u2_2026-11',
    },
  ];

  const report = buildMonthlyBookkeepingReport({
    monthIso: '2026-11',
    propertyId: 'all',
    landlordProfile: { name: 'QA Portfolio', upiId: 'qa@upi' },
    properties: props,
    units,
    tenants,
    obligations: obs,
    ledger,
    currentCycleIso: '2026-11',
    generatedAtIso: '2026-11-15',
  });

  // Portfolio net collected = (30000 + 20000) - 10000 cross-month reversal = 40000
  assert.equal(report.summary.collectedRentRupees, 40000);
  // Property summaries MUST sum to the exact same 40000!
  const sumPropCollected = report.propertySummaries.reduce((s, p) => s + p.collectedRupees, 0);
  const sumPropNet = report.propertySummaries.reduce((s, p) => s + p.netCashflowRupees, 0);
  assert.equal(sumPropCollected, report.summary.collectedRentRupees);
  assert.equal(sumPropNet, report.summary.netOperatingCashflowRupees);
  assert.equal(report.propertySummaries.find((p) => p.propertyId === 'p1')?.collectedRupees, 20000);
  assert.equal(report.propertySummaries.find((p) => p.propertyId === 'p2')?.collectedRupees, 20000);

  // CSV formula payload neutralized
  const csv = buildMonthlyBookkeepingCsv(report);
  assert.ok(!csv.includes(',=HYPERLINK('), 'Unescaped formula cell must not appear in CSV');
  assert.ok(csv.includes("'=HYPERLINK("), 'Formula string must be prefixed with single quote');
});

/* ============================================================================
 * QA-MOD-09: LICENSING SERVER NEGATIVE & BOUNDARY CASES
 * ========================================================================== */
test('QA-MOD-09: License service rejects malformed device IDs, invalid products, double transfers & revoked recoveries', async () => {
  const keyPair = await crypto.webcrypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const privateJwk = await crypto.webcrypto.subtle.exportKey('jwk', keyPair.privateKey);

  const svc = new AssetTrackLicenseService({
    dbPath: ':memory:',
    privateSigningJwk: privateJwk,
    storeVerifier: async (input) => ({
      valid: input.purchaseToken !== 'BAD_TOKEN',
      refunded: input.purchaseToken === 'REFUNDED_TOKEN',
      productId: input.productId,
      transactionId: input.purchaseToken || 'TX-1',
      originalTransactionId: input.purchaseToken || 'TX-1',
    }),
  });

  try {
    // Malformed device ID rejected
    await assert.rejects(
      () =>
        svc.verifyAndBindStorePurchase({
          platform: 'android',
          productId: LIFETIME_PRODUCT_ID,
          deviceId: 'NOT-A-VALID-ID',
          purchaseToken: 'TOK-1',
        }),
      (err: unknown) => (err as { code?: string }).code === 'INVALID_DEVICE_ID'
    );

    // Unsupported product rejected (no annual subscriptions)
    await assert.rejects(
      () =>
        svc.verifyAndBindStorePurchase({
          platform: 'android',
          productId: 'assettrack_annual_sub',
          deviceId: 'AT-AAAA-BBBB-CCCC',
          purchaseToken: 'TOK-1',
        }),
      (err: unknown) => (err as { code?: string }).code === 'UNSUPPORTED_PRODUCT'
    );

    // Valid initial bind on Device 1
    const bound = await svc.verifyAndBindStorePurchase({
      platform: 'android',
      productId: LIFETIME_PRODUCT_ID,
      deviceId: 'AT-AAAA-BBBB-CCCC',
      purchaseToken: 'TOK-VALID-1',
    });
    assert.equal(bound.isNewIssuance, true);
    assert.ok(bound.recoveryCode);
    assert.equal(bound.entitlementStatus.transfersRemaining, 1);

    // Second device rejected with 409 DEVICE_LIMIT_REACHED
    await assert.rejects(
      () =>
        svc.verifyAndBindStorePurchase({
          platform: 'android',
          productId: LIFETIME_PRODUCT_ID,
          deviceId: 'AT-DDDD-EEEE-FFFF',
          purchaseToken: 'TOK-VALID-1',
        }),
      (err: unknown) => (err as { code?: string }).code === 'DEVICE_LIMIT_REACHED'
    );

    // Unauthorized transfer (wrong recovery code) rejected
    await assert.rejects(
      () =>
        svc.transferLicenseDevice({
          licenseId: bound.licenseId,
          newDeviceId: 'AT-DDDD-EEEE-FFFF',
          recoveryCode: 'ATR-0000-0000-0000',
        }),
      (err: unknown) => (err as { code?: string }).code === 'TRANSFER_UNAUTHORIZED'
    );

    // Authorized transfer #1 succeeds (uses 1 free transfer)
    const transferred = await svc.transferLicenseDevice({
      licenseId: bound.licenseId,
      newDeviceId: 'AT-DDDD-EEEE-FFFF',
      recoveryCode: bound.recoveryCode,
    });
    assert.equal(transferred.entitlementStatus.transfersRemaining, 0);

    // Transfer #2 rejected with TRANSFER_LIMIT_EXCEEDED
    await assert.rejects(
      () =>
        svc.transferLicenseDevice({
          licenseId: bound.licenseId,
          newDeviceId: 'AT-GGGG-HHHH-JJJJ',
          recoveryCode: bound.recoveryCode,
        }),
      (err: unknown) => (err as { code?: string }).code === 'TRANSFER_LIMIT_EXCEEDED'
    );

    // Revocation permanently blocks status & recovery
    svc.revokeLicense({
      licenseId: bound.licenseId,
      status: 'refunded',
      reason: 'Google Play refund',
    });
    const statusAfterRefund = await svc.getStatusForDevice({
      licenseId: bound.licenseId,
      deviceId: 'AT-DDDD-EEEE-FFFF',
    });
    assert.equal(statusAfterRefund.valid, false);
    assert.equal(statusAfterRefund.status, 'refunded');

    await assert.rejects(
      () =>
        svc.recoverLicense({
          licenseId: bound.licenseId,
          recoveryCode: bound.recoveryCode,
          newDeviceId: 'AT-DDDD-EEEE-FFFF',
        }),
      (err: unknown) => (err as { code?: string }).code === 'LICENSE_REVOKED'
    );
  } finally {
    svc.close();
  }
});

/* ============================================================================
 * QA-MOD-10: TENANT SEARCH FILTERING (NAME, UNIT CODE, PHONE NUMBER)
 * ========================================================================== */
test('QA-MOD-10: filterTenantsByQuery matches by name, hyphen-insensitive unit code, and formatted +91 phone numbers', () => {
  const propMap = new Map<string, Property>([
    [
      'p1',
      {
        id: 'p1',
        name: 'Emerald Heights',
        locality: 'Indiranagar',
        address: 'Indiranagar, Bengaluru',
        city: 'Bengaluru',
        imageUrl: '',
        propertyType: 'Residential',
      },
    ],
  ]);
  const unitMap = new Map<string, Unit>([
    [
      'u1',
      {
        id: 'u1',
        propertyId: 'p1',
        unitCode: 'A-101',
        title: '2BHK Flat',
        monthlyRent: 25000,
        monthlyMaintenance: 0,
        securityDeposit: 50000,
        dueDayOfMonth: 5,
        status: 'paid',
        tenantId: 't1',
        meterNumber: 'M1',
        utilityPending: 0,
      },
    ],
    [
      'u2',
      {
        id: 'u2',
        propertyId: 'p1',
        unitCode: 'B-204',
        title: '3BHK Corner',
        monthlyRent: 40000,
        monthlyMaintenance: 0,
        securityDeposit: 80000,
        dueDayOfMonth: 5,
        status: 'due_soon',
        tenantId: 't2',
        meterNumber: 'M2',
        utilityPending: 0,
      },
    ],
  ]);

  const tenants: Tenant[] = [
    {
      id: 't1',
      unitId: 'u1',
      name: 'Rohan Deshmukh',
      phone: '9876543210',
      contactNumbers: [
        { id: 'c1', label: 'Primary', phoneE164: '+919876543210', isPrimary: true },
        { id: 'c2', label: 'Alternate', phoneE164: '+919112233445' },
      ],
      email: 'rohan@example.com',
      panNumber: 'ABCDE1234F',
      occupation: 'Product Manager',
      leaseStart: '2026-01-01',
      leaseEnd: '2026-12-31',
      escalationPercent: 5,
    },
    {
      id: 't2',
      unitId: 'u2',
      name: 'Ananya Iyer',
      phone: '8800112233',
      email: 'ananya@example.com',
      panNumber: 'FGHIJ5678K',
      occupation: 'Doctor',
      leaseStart: '2026-02-01',
      leaseEnd: '2027-01-31',
      escalationPercent: 5,
    },
  ];

  // Empty query returns all tenants
  assert.equal(filterTenantsByQuery({ tenants, query: '   ', unitMap, propertyMap: propMap }).length, 2);

  // Name search (case-insensitive)
  assert.deepEqual(
    filterTenantsByQuery({ tenants, query: 'ananya', unitMap, propertyMap: propMap }).map((t) => t.id),
    ['t2']
  );

  // Unit code search (exact & hyphen-insensitive)
  assert.deepEqual(
    filterTenantsByQuery({ tenants, query: 'A-101', unitMap, propertyMap: propMap }).map((t) => t.id),
    ['t1']
  );
  assert.deepEqual(
    filterTenantsByQuery({ tenants, query: 'b204', unitMap, propertyMap: propMap }).map((t) => t.id),
    ['t2']
  );

  // Phone search (+91 with spaces, hyphenated, 0-prefixed, partial last 4 digits, alternate number)
  for (const phoneQuery of ['+91 98765 43210', '+91-98765-43210', '09876543210', '3210', '91122 33445']) {
    assert.deepEqual(
      filterTenantsByQuery({ tenants, query: phoneQuery, unitMap, propertyMap: propMap }).map((t) => t.id),
      ['t1'],
      `Expected phone query "${phoneQuery}" to match t1`
    );
  }

  // Non-matching query returns empty array
  assert.deepEqual(
    filterTenantsByQuery({ tenants, query: 'nonexistent-xyz', unitMap, propertyMap: propMap }),
    []
  );
});

/* ============================================================================
 * QA-MOD-11: FORGOT-PIN SECURITY QUESTIONS CRYPTO RECOVERY & LOCKOUT
 * ========================================================================== */
test('QA-MOD-11: Security questions wrap DEK without plaintext storage, recover forgotten PIN with full encrypted data intact, enforce lockout, and support rotation', async () => {
  installMockBrowserEnvironment();
  await wipeLocalAuthMetadataForTestsOnly();
  await wipeLocalVaultForTestsOnly();

  // 1. Validation rejects duplicate questions or answers shorter than 2 characters
  await assert.rejects(
    () =>
      createLocalAuthVault({
        workspaceName: 'Recovery Estate',
        pin: '2468',
        securityQuestions: [
          { questionId: 'first_school', answer: 'St. Xavier' },
          { questionId: 'first_school', answer: 'Jaipur' },
        ],
      }),
    /two different security questions/i
  );

  await assert.rejects(
    () =>
      createLocalAuthVault({
        workspaceName: 'Recovery Estate',
        pin: '2468',
        securityQuestions: [
          { questionId: 'first_school', answer: 'A' },
          { questionId: 'birth_city', answer: 'Jaipur' },
        ],
      }),
    /at least 2 characters/i
  );

  // 2. Create vault with 2 security questions + populate encrypted property & unit
  const meta = await createLocalAuthVault({
    workspaceName: 'Recovery Estate',
    pin: '2468',
    securityQuestions: [
      { questionId: 'first_school', answer: 'St. Marys Convent' },
      { questionId: 'birth_city', answer: 'Jaipur' },
    ],
  });
  assert.ok(meta.securityRecovery, 'securityRecovery metadata must be stored');
  assert.equal(meta.securityRecovery.questions.length, 2);

  // Plaintext answers MUST NEVER appear anywhere in IndexedDB keyring record!
  const rawAuthRecord = readRawMockIndexedDbRecord(
    VAULT_DB_NAME,
    STORE_VAULT_KEYRING,
    KEYRING_AUTH_META_KEY
  );
  const dumpedKeyring = JSON.stringify(rawAuthRecord).toLowerCase();
  assert.ok(!dumpedKeyring.includes('marys'), 'Security answer 1 must never appear in plaintext in IDB');
  assert.ok(!dumpedKeyring.includes('jaipur'), 'Security answer 2 must never appear in plaintext in IDB');
  assert.ok(!dumpedKeyring.includes('2468'), 'Passcode must never appear in plaintext in IDB');

  await initializeLocalWorkspace({ orgName: 'Recovery Estate', defaultUpiId: 'rec@icici' });
  const propId = await createLocalProperty({
    name: 'Heritage Residency',
    locality: 'Malviya Nagar',
    address: 'Malviya Nagar, Jaipur',
    city: 'Jaipur',
    propertyType: 'Residential',
  });
  await addLocalUnit({
    propertyId: propId,
    unitCode: 'H-101',
    title: '2BHK Flat',
    monthlyRent: 28000,
    monthlyMaintenance: 2000,
    dueDayOfMonth: 5,
    meterNumber: 'MTR-101',
  });

  // 3. Lock session — simulate user forgetting their PIN
  lockLocalAuthSession();
  assert.equal(hasActiveSessionDek(), false);

  // 4. Wrong security answers fail decryption and keep DEK cleared
  const wrongAttempt = await recoverLocalPinWithSecurityQuestions({
    answers: [
      { questionId: 'first_school', answer: 'Wrong School' },
      { questionId: 'birth_city', answer: 'Jaipur' },
    ],
    newPin: '991122',
  });
  assert.equal(wrongAttempt.ok, false);
  assert.match(wrongAttempt.error || '', /do not match/i);
  assert.equal(hasActiveSessionDek(), false);

  // 5. Correct answers (even with different case & extra whitespace, provided in any array order)
  //    unwrap the original 256-bit DEK, set a new 6-digit PIN, and decrypt all existing vault data!
  const recoveryOk = await recoverLocalPinWithSecurityQuestions({
    answers: [
      { questionId: 'birth_city', answer: '  JAIPUR  ' },
      { questionId: 'first_school', answer: '  st.   MARYS   convent ' },
    ],
    newPin: '991122',
  });
  assert.equal(recoveryOk.ok, true);
  assert.equal(recoveryOk.meta?.pinLength, 6);
  assert.equal(hasActiveSessionDek(), true);

  // Verify previously encrypted property & unit are 100% intact and decryptable with recovered DEK
  const snapshotAfterRecovery = await loadLocalVaultSnapshot();
  assert.equal(snapshotAfterRecovery.properties.length, 1);
  assert.equal(snapshotAfterRecovery.properties[0].name, 'Heritage Residency');
  assert.equal(snapshotAfterRecovery.units.length, 1);
  assert.equal(snapshotAfterRecovery.units[0].unitCode, 'H-101');

  // 6. Lock again: old PIN must be rejected, new 6-digit PIN must unlock cleanly
  lockLocalAuthSession();
  const oldPinRes = await verifyLocalPin('2468');
  assert.equal(oldPinRes.ok, false);
  const newPinRes = await verifyLocalPin('991122');
  assert.equal(newPinRes.ok, true);

  // 7. Update security questions via current PIN -> old answers invalidated, new answers work
  const rotatedMeta = await updateLocalSecurityQuestions({
    currentPin: '991122',
    securityQuestions: [
      { questionId: 'first_vehicle', answer: 'Honda Activa' },
      { questionId: 'favorite_teacher', answer: 'Mrs Sharma' },
    ],
  });
  assert.deepEqual(
    rotatedMeta.securityRecovery?.questions.map((q) => q.id),
    ['first_vehicle', 'favorite_teacher']
  );

  // Confirm stored metadata persisted cleanly and still contains no plaintext answers
  const reloadedMeta = await loadLocalAuthMetadata();
  assert.equal(reloadedMeta?.securityRecovery?.questions[0].id, 'first_vehicle');
  const rawAfterRotate = readRawMockIndexedDbRecord(
    VAULT_DB_NAME,
    STORE_VAULT_KEYRING,
    KEYRING_AUTH_META_KEY
  );
  const dumpedAfterRotate = JSON.stringify(rawAfterRotate).toLowerCase();
  assert.ok(!dumpedAfterRotate.includes('activa'));
  assert.ok(!dumpedAfterRotate.includes('sharma'));

  // 8. Lock and verify progressive lockout triggers after 5 wrong recovery attempts
  lockLocalAuthSession();
  for (let i = 1; i <= 4; i += 1) {
    const r = await recoverLocalPinWithSecurityQuestions({
      answers: [
        { questionId: 'first_vehicle', answer: 'Wrong Bike' },
        { questionId: 'favorite_teacher', answer: 'Wrong Teacher' },
      ],
      newPin: '5544',
    });
    assert.equal(r.ok, false);
    assert.equal(r.remainingSeconds, undefined);
  }
  const fifthWrong = await recoverLocalPinWithSecurityQuestions({
    answers: [
      { questionId: 'first_vehicle', answer: 'Wrong Bike' },
      { questionId: 'favorite_teacher', answer: 'Wrong Teacher' },
    ],
    newPin: '5544',
  });
  assert.equal(fifthWrong.ok, false);
  assert.ok((fifthWrong.remainingSeconds ?? 0) >= 25, '5th failed recovery attempt must trigger cooldown lockout');

  await wipeLocalVaultForTestsOnly();
  await wipeLocalAuthMetadataForTestsOnly();
});

/* ============================================================================
 * QA-MOD-12: CLAMPED MONTH-END DATE ARITHMETIC (LEASE END & RENEWAL REGRESSION)
 * ========================================================================== */
test('QA-MOD-12: addMonthsDateOnly clamps month-end dates safely across Feb, leap years & 30-day months', () => {
  // Standard 11-month Indian leave & license from 31 March -> 28 Feb (never overflows to 3 March)
  assert.equal(addMonthsDateOnly('2026-03-31', 11), '2027-02-28');
  // Leap year Feb clamping
  assert.equal(addMonthsDateOnly('2023-03-31', 11), '2024-02-29');
  // 31st -> 30-day month
  assert.equal(addMonthsDateOnly('2026-01-31', 3), '2026-04-30');
  // Leap day + 12 months -> non-leap Feb 28
  assert.equal(addMonthsDateOnly('2024-02-29', 12), '2025-02-28');
  // Normal mid-month date unchanged
  assert.equal(addMonthsDateOnly('2026-06-15', 11), '2027-05-15');
});

/* ============================================================================
 * QA-MOD-13: EXACT CYCLE PAYMENT TARGETING (BUG-03 REGRESSION)
 * ========================================================================== */
test('QA-MOD-13: selectPaymentTargetObligation prefers exact selected cycle before falling back to oldest open balance', () => {
  const obligations: RentObligation[] = [
    {
      id: 'ob_u1_2026-10',
      propertyId: 'p1',
      unitId: 'u1',
      leaseId: 'l1',
      tenantId: 't1',
      billingCycle: '2026-10',
      dueDate: '2026-10-05',
      amountDue: 25000,
      amountReceived: 0,
      balance: 25000,
      overpaymentCredit: 0,
      obligationStatus: 'overdue',
      uiStatus: 'overdue',
      paymentCount: 0,
    },
    {
      id: 'ob_u1_2026-11',
      propertyId: 'p1',
      unitId: 'u1',
      leaseId: 'l1',
      tenantId: 't1',
      billingCycle: '2026-11',
      dueDate: '2026-11-05',
      amountDue: 25000,
      amountReceived: 0,
      balance: 25000,
      overpaymentCredit: 0,
      obligationStatus: 'due',
      uiStatus: 'due_soon',
      paymentCount: 0,
    },
  ];

  // Paying with November date must target November obligation (not hijack October!)
  const novTarget = selectPaymentTargetObligation({
    obligations,
    unitId: 'u1',
    selectedCycleIso: '2026-11',
  });
  assert.equal(novTarget?.id, 'ob_u1_2026-11');

  // Paying with October date targets October obligation
  const octTarget = selectPaymentTargetObligation({
    obligations,
    unitId: 'u1',
    selectedCycleIso: '2026-10',
  });
  assert.equal(octTarget?.id, 'ob_u1_2026-10');

  // Paying in December (no Dec obligation yet) falls back to oldest open balance (October)
  const decFallback = selectPaymentTargetObligation({
    obligations,
    unitId: 'u1',
    selectedCycleIso: '2026-12',
  });
  assert.equal(decFallback?.id, 'ob_u1_2026-10');

  // Unknown unit returns null
  assert.equal(
    selectPaymentTargetObligation({
      obligations,
      unitId: 'u_unknown',
      selectedCycleIso: '2026-11',
    }),
    null
  );
});

/* ============================================================================
 * QA-MOD-14: HISTORICAL / EX-TENANT RECEIPT RESOLUTION (BUG-02 REGRESSION)
 * ========================================================================== */
test('QA-MOD-14: resolveReceiptTenant resolves historical ex-tenant without leaking newer occupant PAN/phone and returns null for expenses', () => {
  const newTenant: Tenant = {
    id: 't_new',
    unitId: 'u1',
    name: 'Neha Kulkarni',
    phone: '9000011111',
    email: 'neha@example.com',
    leaseStart: '2026-11-01',
    leaseEnd: '2027-09-30',
    escalationPercent: 5,
    panNumber: 'NEWPN9999Z',
    occupation: 'Consultant',
  };
  const exTenant: Tenant = {
    id: 't_old',
    unitId: '',
    lastUnitId: 'u1',
    name: 'Vikram Joshi',
    phone: '9888877777',
    email: 'vikram@example.com',
    leaseStart: '2025-11-01',
    leaseEnd: '2026-10-31',
    escalationPercent: 5,
    panNumber: 'OLDPN1234A',
    occupation: 'Designer',
  };

  // 1. Historical receipt with explicit tenantId resolves ex-tenant
  const resolvedById = resolveReceiptTenant({
    entry: {
      tenantId: 't_old',
      tenantName: 'Vikram Joshi',
      unitId: 'u1',
      entryKind: 'payment',
      entryType: 'Rent & Utility',
    },
    unit: { tenantId: 't_new' },
    tenants: [newTenant],
    exTenants: [exTenant],
  });
  assert.equal(resolvedById?.id, 't_old');
  assert.equal(resolvedById?.panNumber, 'OLDPN1234A');

  // 2. Legacy historical receipt (no tenantId) matches ex-tenant by name + lastUnitId (NOT newTenant!)
  const resolvedLegacy = resolveReceiptTenant({
    entry: {
      tenantName: 'Vikram Joshi',
      unitId: 'u1',
      entryKind: 'payment',
      entryType: 'Rent & Utility',
    },
    unit: { tenantId: 't_new' },
    tenants: [newTenant],
    exTenants: [exTenant],
  });
  assert.equal(resolvedLegacy?.id, 't_old');
  assert.equal(resolvedLegacy?.phone, '9888877777');

  // 3. Unknown historical tenant name never leaks current occupant's PAN
  const unknownHistorical = resolveReceiptTenant({
    entry: {
      tenantName: 'Deleted Former Tenant',
      unitId: 'u1',
      entryKind: 'payment',
      entryType: 'Rent & Utility',
    },
    unit: { tenantId: 't_new' },
    tenants: [newTenant],
    exTenants: [exTenant],
  });
  assert.equal(unknownHistorical, null);

  // 4. Expense entry always returns null (never attaches tenant PAN to vendor voucher)
  const expenseResolved = resolveReceiptTenant({
    entry: {
      tenantName: 'Ramesh Electricals',
      unitId: 'u1',
      entryKind: 'expense',
      entryType: 'Maintenance Expense',
    },
    unit: { tenantId: 't_new' },
    tenants: [newTenant],
    exTenants: [exTenant],
  });
  assert.equal(expenseResolved, null);
});

/* ============================================================================
 * QA-MOD-15: UNIFIED PORTFOLIO CYCLE METRICS (BUG-07 & PARTIAL CYCLE REGRESSION)
 * ========================================================================== */
test('QA-MOD-15: computePortfolioCycleMetrics reconciles partial-cycle obligations with uncovered occupied units including maintenance & utilities', () => {
  const units: Unit[] = [
    {
      id: 'u1',
      propertyId: 'p1',
      unitCode: 'A-101',
      title: '2BHK',
      monthlyRent: 20000,
      monthlyMaintenance: 2000,
      securityDeposit: 50000,
      dueDayOfMonth: 5,
      status: 'due_soon',
      tenantId: 't1',
      meterNumber: 'M1',
      utilityPending: 500,
    },
    {
      id: 'u2',
      propertyId: 'p1',
      unitCode: 'A-102',
      title: '2BHK',
      monthlyRent: 30000,
      monthlyMaintenance: 3000,
      securityDeposit: 60000,
      dueDayOfMonth: 5,
      status: 'overdue',
      tenantId: 't2',
      meterNumber: 'M2',
      utilityPending: 1000,
    },
    {
      id: 'u3',
      propertyId: 'p1',
      unitCode: 'A-103',
      title: '1BHK Vacant',
      monthlyRent: 15000,
      monthlyMaintenance: 1000,
      securityDeposit: 30000,
      dueDayOfMonth: 5,
      status: 'vacant',
      tenantId: null,
      meterNumber: 'M3',
      utilityPending: 0,
    },
  ];
  const tenants: Array<{ id: string; leaseStart?: string }> = [
    { id: 't1', leaseStart: '2026-01-01' },
    { id: 't2', leaseStart: '2026-01-01' },
  ];
  // Only u1 has an obligation generated for 2026-11; u2 is occupied but uncovered!
  const obligations: RentObligation[] = [
    {
      id: 'ob_u1_2026-11',
      propertyId: 'p1',
      unitId: 'u1',
      leaseId: 'l1',
      tenantId: 't1',
      billingCycle: '2026-11',
      dueDate: '2026-11-05',
      amountDue: 22500,
      amountReceived: 10000,
      balance: 12500,
      overpaymentCredit: 0,
      obligationStatus: 'partially_paid',
      uiStatus: 'due_soon',
      paymentCount: 1,
    },
  ];

  // Current month: u1 obligation (22,500 due / 12,500 pending) + u2 uncovered (30,000 + 3,000 + 1,000 = 34,000)
  const currentRes = computePortfolioCycleMetrics({
    monthIso: '2026-11',
    currentCycleIso: '2026-11',
    units,
    tenants,
    obligations,
  });
  assert.equal(currentRes.expectedRent, 56500);
  assert.equal(currentRes.pendingFromObligations, 46500);
  assert.equal(currentRes.uncoveredOccupiedCount, 1);

  // Past month with no obligations returns strictly 0 (never projects current units onto past months)
  const pastRes = computePortfolioCycleMetrics({
    monthIso: '2026-08',
    currentCycleIso: '2026-11',
    units,
    tenants,
    obligations,
  });
  assert.equal(pastRes.expectedRent, 0);
  assert.equal(pastRes.pendingFromObligations, 0);
  assert.equal(pastRes.uncoveredOccupiedCount, 0);
});

/* ============================================================================
 * QA-MOD-16: EXPENSE VOUCHER PDF & LANDLORD PAN ON HRA RECEIPTS
 * ========================================================================== */
test('QA-MOD-16: Receipt PDF renders Expense Voucher for maintenance/utility outflows and prints Landlord PAN on HRA receipts', () => {
  const prop: Property = {
    id: 'p1',
    name: 'Greenview Residency',
    locality: 'Whitefield',
    address: 'Whitefield, Bengaluru',
    city: 'Bengaluru',
    imageUrl: '',
    propertyType: 'Residential',
  };
  const unit: Unit = {
    id: 'u1',
    propertyId: 'p1',
    unitCode: 'G-401',
    title: '3BHK',
    monthlyRent: 45000,
    monthlyMaintenance: 4000,
    securityDeposit: 150000,
    dueDayOfMonth: 5,
    status: 'paid',
    tenantId: 't1',
    meterNumber: 'M-401',
    utilityPending: 0,
  };
  const tenant: Tenant = {
    id: 't1',
    unitId: 'u1',
    name: 'Priya Menon',
    phone: '9845012345',
    email: 'priya@example.com',
    leaseStart: '2026-01-01',
    leaseEnd: '2026-11-30',
    escalationPercent: 5,
    panNumber: 'PRIYA5678M',
    occupation: 'Manager',
  };

  // 1. Valid HRA Rent Receipt prints Landlord PAN when provided
  const rentEntry: LedgerEntry = {
    id: 'pay_hra',
    unitId: 'u1',
    propertyId: 'p1',
    tenantId: 't1',
    tenantName: 'Priya Menon',
    billingCycle: 'Nov 2026',
    billingCycleIso: '2026-11',
    date: '2026-11-04',
    entryType: 'Rent & Utility',
    rentAmount: 45000,
    utilityAmount: 4000,
    totalAmount: 49000,
    mode: 'UPI',
    referenceId: 'UTR-HRA-99',
    status: 'paid',
    notes: 'Nov rent',
    entryKind: 'payment',
    receiptStatus: 'posted',
  };
  const hraPdfText = extractPdfAsciiText(
    buildRentReceiptPdfDoc({
      entry: rentEntry,
      unit,
      property: prop,
      tenant,
      landlordProfile: {
        name: 'Deepesh Ramawat',
        upiId: 'deepesh@icici',
        pan: 'ABCDE1234F',
      },
    })
  );
  assert.ok(hraPdfText.includes('RENT RECEIPT & INVOICE'));
  assert.ok(hraPdfText.includes('Landlord PAN: ABCDE1234F'));
  assert.ok(hraPdfText.includes('Valid for Income Tax HRA exemption claims'));

  // 2. Maintenance Expense renders EXPENSE VOUCHER (NOT HRA Rent Receipt!)
  const expenseEntry: LedgerEntry = {
    id: 'exp_01',
    unitId: 'u1',
    propertyId: 'p1',
    tenantName: 'Suresh Plumbing Works',
    billingCycle: 'Nov 2026',
    billingCycleIso: '2026-11',
    date: '2026-11-06',
    entryType: 'Maintenance Expense',
    vendorCategory: 'Plumbing',
    rentAmount: 0,
    utilityAmount: 3500,
    totalAmount: 3500,
    mode: 'UPI',
    referenceId: 'Suresh Plumbing Works',
    status: 'paid',
    notes: 'Kitchen sink leak repair',
    entryKind: 'expense',
    receiptStatus: 'posted',
  };
  const voucherPdfText = extractPdfAsciiText(
    buildRentReceiptPdfDoc({
      entry: expenseEntry,
      unit,
      property: prop,
      tenant: null,
      landlordProfile: {
        name: 'Deepesh Ramawat',
        upiId: 'deepesh@icici',
        pan: 'ABCDE1234F',
      },
    })
  );
  assert.ok(voucherPdfText.includes('EXPENSE VOUCHER'));
  assert.ok(voucherPdfText.includes('PAID BY (LANDLORD)'));
  assert.ok(voucherPdfText.includes('PAID TO (VENDOR / PAYEE)'));
  assert.ok(voucherPdfText.includes('Suresh Plumbing Works'));
  assert.ok(!voucherPdfText.includes('Valid for Income Tax HRA exemption claims'));
});

test('QA-MOD-17: Contact picker normalizes Indian phone formats, prioritizes mobile over landline, and parses vCard (.vcf)', () => {
  assert.equal(normalizeToIndianMobileDigits('+91 98450-42190'), '9845042190');
  assert.equal(normalizeToIndianMobileDigits('098450 42190'), '9845042190');
  assert.equal(normalizeToIndianMobileDigits('0091 (98450) 42190'), '9845042190');
  assert.equal(normalizeToIndianMobileDigits('919845042190'), '9845042190');

  // Prefers valid 10-digit Indian mobile (6–9 prefix) over landline number
  const best = selectBestPhoneNumber(['080-23456789', '+91 98765 43210']);
  assert.ok(best);
  assert.equal(best.phoneDigits, '9876543210');

  // Parses standard vCard (.vcf) with folded lines, multiple TELs, and EMAIL
  const sampleVcf = [
    'BEGIN:VCARD',
    'VERSION:3.0',
    'N:Sharma;Rohan;;;',
    'FN:Rohan',
    ' Sharma',
    'TEL;TYPE=HOME:080-22223333',
    'TEL;TYPE=CELL:+91 99801 12345',
    'EMAIL;TYPE=INTERNET:rohan.sharma@example.com',
    'END:VCARD',
  ].join('\r\n');
  const parsed = parseVCardContact(sampleVcf);
  assert.ok(parsed);
  assert.equal(parsed.name, 'RohanSharma');
  assert.equal(parsed.phoneDigits, '9980112345');
  assert.equal(parsed.email, 'rohan.sharma@example.com');
});

/* ============================================================================
 * QA-MOD-18: GST DROPDOWN, INDIAN GSTIN VALIDATION, RECONCILIATION & REPORTS
 * ========================================================================== */
test('QA-MOD-18: GST calculations, Indian GSTIN validation, obligation reconciliation without false overpayment, Monthly Books With/Without GST columns, and Receipt PDF GST breakdown', () => {
  // 1. Indian GSTIN formatting & validation
  assert.equal(formatGstinInput(' 29aabcu-9603r1zm '), '29AABCU9603R1ZM');
  assert.equal(isValidGstin('29AABCU9603R1ZM'), true);
  assert.equal(isValidGstin('27AAPFU0939F1ZV'), true);
  assert.equal(isValidGstin('INVALID123'), false);
  assert.equal(isValidGstin('29AABCU9603R1AM'), false); // 14th char must be 'Z'

  // 2. GST rate normalization & slab math (0%, 5%, 12%, 18%, 28%)
  assert.equal(normalizeGstRate(18), 18);
  assert.equal(normalizeGstRate('12'), 12);
  assert.equal(normalizeGstRate(99), 0);

  const gst0 = calculateGstBreakdown(50000, 0);
  assert.equal(gst0.gstApplicable, false);
  assert.equal(gst0.gstAmount, 0);
  assert.equal(gst0.totalWithGst, 50000);

  const gst18 = calculateGstBreakdown(50000, 18);
  assert.equal(gst18.gstApplicable, true);
  assert.equal(gst18.baseAmountWithoutGst, 50000);
  assert.equal(gst18.gstAmount, 9000);
  assert.equal(gst18.cgstAmount, 4500);
  assert.equal(gst18.sgstAmount, 4500);
  assert.equal(gst18.totalWithGst, 59000);

  // Odd GST rounding preserves cgst + sgst === gstAmount
  const gst5Odd = calculateGstBreakdown(1001, 5);
  assert.equal(gst5Odd.gstAmount, 50);
  assert.equal(gst5Odd.cgstAmount + gst5Odd.sgstAmount, gst5Odd.gstAmount);

  // 3. Obligation reconciliation with 18% GST MUST NOT create phantom overpayment credit
  const commercialOb = buildRentObligationFromLease({
    id: 'ob_comm_2026-11',
    propertyId: 'p_comm',
    unitId: 'u_comm',
    leaseId: 'l_comm',
    tenantId: 't_comm',
    billingCycle: '2026-11',
    dueDayOfMonth: 5,
    monthlyRentRupees: 50000,
    maintenanceRupees: 0,
    utilityShareRupees: 0,
    referenceDateIso: '2026-11-03',
  });
  const gstRentEntry: LedgerEntry = {
    id: 'pay_gst_1',
    unitId: 'u_comm',
    propertyId: 'p_comm',
    tenantId: 't_comm',
    tenantName: 'Apex Retail LLP',
    billingCycle: 'Nov 2026',
    billingCycleIso: '2026-11',
    date: '2026-11-04',
    entryType: 'Rent & Utility',
    rentAmount: 50000,
    utilityAmount: 0,
    totalAmount: 59000,
    gstApplicable: true,
    gstRate: 18,
    gstAmount: 9000,
    mode: 'Bank Transfer',
    referenceId: 'UTR-GST-01',
    status: 'paid',
    notes: 'Commercial shop rent + 18% GST',
    entryKind: 'payment',
    receiptStatus: 'posted',
    obligationId: commercialOb.id,
  };
  const nonGstRentEntry: LedgerEntry = {
    id: 'pay_nogst_1',
    unitId: 'u_res',
    propertyId: 'p_comm',
    tenantId: 't_res',
    tenantName: 'Neha Rao',
    billingCycle: 'Nov 2026',
    billingCycleIso: '2026-11',
    date: '2026-11-04',
    entryType: 'Rent & Utility',
    rentAmount: 25000,
    utilityAmount: 0,
    totalAmount: 25000,
    gstApplicable: false,
    gstRate: 0,
    gstAmount: 0,
    mode: 'UPI',
    referenceId: 'UTR-RES-01',
    status: 'paid',
    notes: 'Residential flat rent',
    entryKind: 'payment',
    receiptStatus: 'posted',
  };

  assert.equal(entryHasGst(gstRentEntry), true);
  assert.equal(entryHasGst(nonGstRentEntry), false);
  assert.equal(getEntryWithoutGstAmount(gstRentEntry), 50000);
  assert.equal(getEntryGstAmount(gstRentEntry), 9000);
  assert.equal(getEntryWithGstAmount(gstRentEntry), 59000);
  assert.equal(matchesGstFilter(gstRentEntry, 'with_gst'), true);
  assert.equal(matchesGstFilter(gstRentEntry, 'without_gst'), false);
  assert.equal(matchesGstFilter(nonGstRentEntry, 'without_gst'), true);

  const { obligation: reconciledComm } = reconcileObligationWithPayments({
    obligation: commercialOb,
    entries: [gstRentEntry],
    referenceDateIso: '2026-11-04',
  });
  assert.equal(reconciledComm.amountReceived, 50000);
  assert.equal(reconciledComm.balance, 0);
  assert.equal(reconciledComm.overpaymentCredit, 0);
  assert.equal(reconciledComm.obligationStatus, 'paid');

  // 4. Monthly Bookkeeping Report GST filter + CSV With GST & Without GST columns
  const prop: Property = {
    id: 'p_comm',
    name: 'Indiranagar Plaza',
    locality: 'Indiranagar',
    address: '100ft Rd, Bengaluru',
    city: 'Bengaluru',
    imageUrl: '',
    propertyType: 'Mixed-Use',
  };
  const units: Unit[] = [
    {
      id: 'u_comm',
      propertyId: 'p_comm',
      unitCode: 'SH-01',
      title: 'Shop 01',
      monthlyRent: 50000,
      monthlyMaintenance: 0,
      securityDeposit: 200000,
      dueDayOfMonth: 5,
      status: 'paid',
      tenantId: 't_comm',
      meterNumber: 'M-SH1',
      utilityPending: 0,
    },
    {
      id: 'u_res',
      propertyId: 'p_comm',
      unitCode: 'FL-101',
      title: 'Flat 101',
      monthlyRent: 25000,
      monthlyMaintenance: 0,
      securityDeposit: 75000,
      dueDayOfMonth: 5,
      status: 'paid',
      tenantId: 't_res',
      meterNumber: 'M-FL1',
      utilityPending: 0,
    },
  ];
  const reportAll = buildMonthlyBookkeepingReport({
    monthIso: '2026-11',
    propertyId: 'all',
    gstFilter: 'all',
    landlordProfile: {
      name: 'Vikram Estates',
      upiId: 'vikram@icici',
      gstin: '29AABCU9603R1ZM',
      gstLegalName: 'Vikram Commercial Spaces Pvt Ltd',
      defaultGstRate: 18,
    },
    properties: [prop],
    units,
    tenants: [],
    obligations: [reconciledComm],
    ledger: [gstRentEntry, nonGstRentEntry],
    currentCycleIso: '2026-11',
  });
  assert.equal(reportAll.summary.collectedRentRupees, 84000);
  assert.equal(reportAll.summary.collectedWithoutGstRupees, 75000);
  assert.equal(reportAll.summary.collectedGstRupees, 9000);
  assert.equal(reportAll.gstin, '29AABCU9603R1ZM');

  const csvAll = buildMonthlyBookkeepingCsv(reportAll);
  assert.ok(csvAll.includes('Without GST (INR)'));
  assert.ok(csvAll.includes('GST Amount (INR)'));
  assert.ok(csvAll.includes('With GST Total (INR)'));
  assert.ok(csvAll.includes('29AABCU9603R1ZM'));

  const reportGstOnly = buildMonthlyBookkeepingReport({
    monthIso: '2026-11',
    propertyId: 'all',
    gstFilter: 'with_gst',
    landlordProfile: { name: 'Vikram Estates', upiId: 'vikram@icici', gstin: '29AABCU9603R1ZM' },
    properties: [prop],
    units,
    tenants: [],
    obligations: [reconciledComm],
    ledger: [gstRentEntry, nonGstRentEntry],
    currentCycleIso: '2026-11',
  });
  assert.equal(reportGstOnly.transactions.length, 1);
  assert.equal(reportGstOnly.summary.collectedRentRupees, 59000);
  assert.equal(reportGstOnly.summary.collectedWithoutGstRupees, 50000);
  assert.equal(reportGstOnly.summary.collectedGstRupees, 9000);

  // 5. Receipt PDF prints Landlord GSTIN, Trade Name, Taxable Value (Without GST), CGST & SGST
  const gstPdfText = extractPdfAsciiText(
    buildRentReceiptPdfDoc({
      entry: gstRentEntry,
      unit: units[0],
      property: prop,
      tenant: null,
      landlordProfile: {
        name: 'Vikram Estates',
        upiId: 'vikram@icici',
        gstin: '29AABCU9603R1ZM',
        gstLegalName: 'Vikram Commercial Spaces Pvt Ltd',
      },
    })
  );
  assert.ok(gstPdfText.includes('GSTIN: 29AABCU9603R1ZM'));
  assert.ok(gstPdfText.includes('Taxable Value (Without GST)'));
  assert.ok(gstPdfText.includes('CGST @ 9%'));
  assert.ok(gstPdfText.includes('SGST @ 9%'));
  assert.ok(gstPdfText.includes('Rs. 59,000'));
});

/* ============================================================================
 * QA-MOD-19: YEARLY INCREMENT LEADING-ZERO DEFECT FIX
 * ========================================================================== */
test('QA-MOD-19: sanitizeEscalationInput & parseEscalationPercent eliminate leading-zero bug while preserving decimals and 0%', () => {
  // Clearing field produces empty string (never forces "0")
  assert.equal(sanitizeEscalationInput(''), '');
  // Typing after "0" strips the stray leading zero (05 -> 5, 010 -> 10, 0007 -> 7)
  assert.equal(sanitizeEscalationInput('05'), '5');
  assert.equal(sanitizeEscalationInput('010'), '10');
  assert.equal(sanitizeEscalationInput('0007'), '7');
  // Explicit zero and decimal fractions remain valid
  assert.equal(sanitizeEscalationInput('0'), '0');
  assert.equal(sanitizeEscalationInput('0.5'), '0.5');
  assert.equal(sanitizeEscalationInput('7.5'), '7.5');
  assert.equal(sanitizeEscalationInput('07.55'), '7.55');
  // Strips non-numeric chars and clamps > 100
  assert.equal(sanitizeEscalationInput('abc12.5%'), '12.5');
  assert.equal(sanitizeEscalationInput('150'), '100');

  assert.equal(parseEscalationPercent(''), 0);
  assert.equal(parseEscalationPercent('0'), 0);
  assert.equal(parseEscalationPercent('10'), 10);
  assert.equal(parseEscalationPercent('7.5'), 7.5);
  assert.equal(parseEscalationPercent('120', 100), 100);
});

/* ============================================================================
 * QA-MOD-20: TENANT MOVE-IN DATE MODIFICATION & PRORATION RECALCULATION
 * ========================================================================== */
test('QA-MOD-20: Modifying tenant leaseStart date mid-month accurately recalculates proration', () => {
  const fullMonth = calculateProratedRentForMoveIn({
    monthlyRentRupees: 30000,
    billingCycle: '2026-11',
    leaseStartIso: '2026-11-01',
  });
  assert.equal(fullMonth.isProrated, false);
  assert.equal(fullMonth.effectiveRentRupees, 30000);

  // Landlord updates tenant leaseStart from Nov 1 to Nov 16 -> 15 active days out of 30 = ₹15,000
  const updatedMidMonth = calculateProratedRentForMoveIn({
    monthlyRentRupees: 30000,
    billingCycle: '2026-11',
    leaseStartIso: '2026-11-16',
  });
  assert.equal(updatedMidMonth.isProrated, true);
  assert.equal(updatedMidMonth.occupiedDays, 15);
  assert.equal(updatedMidMonth.totalDaysInCycle, 30);
  assert.equal(updatedMidMonth.effectiveRentRupees, 15000);
});

/* ============================================================================
 * QA-MOD-21: PROPERTY & UNIT AUDIT HISTORY SCOPING
 * ========================================================================== */
test('QA-MOD-21: buildScopedAuditHistory isolates property-level and unit-level audit trails cleanly', () => {
  const units: Unit[] = [
    {
      id: 'u1',
      propertyId: 'p1',
      unitCode: 'A-101',
      title: 'Flat A-101',
      monthlyRent: 25000,
      monthlyMaintenance: 0,
      securityDeposit: 50000,
      dueDayOfMonth: 5,
      status: 'paid',
      tenantId: 't1',
      meterNumber: 'M1',
      utilityPending: 0,
    },
    {
      id: 'u2',
      propertyId: 'p1',
      unitCode: 'A-102',
      title: 'Flat A-102',
      monthlyRent: 28000,
      monthlyMaintenance: 0,
      securityDeposit: 56000,
      dueDayOfMonth: 5,
      status: 'vacant',
      tenantId: null,
      meterNumber: 'M2',
      utilityPending: 0,
    },
    {
      id: 'u3',
      propertyId: 'p2',
      unitCode: 'B-201',
      title: 'Shop B-201',
      monthlyRent: 40000,
      monthlyMaintenance: 0,
      securityDeposit: 120000,
      dueDayOfMonth: 5,
      status: 'paid',
      tenantId: 't3',
      meterNumber: 'M3',
      utilityPending: 0,
    },
  ];
  const tenants: Tenant[] = [
    {
      id: 't1',
      unitId: 'u1',
      name: 'Rohan',
      phone: '9876543210',
      email: '',
      panNumber: '',
      occupation: '',
      leaseStart: '2026-01-01',
      leaseEnd: '2026-12-31',
      escalationPercent: 5,
    },
    {
      id: 't3',
      unitId: 'u3',
      name: 'Meera',
      phone: '9988776655',
      email: '',
      panNumber: '',
      occupation: '',
      leaseStart: '2026-01-01',
      leaseEnd: '2026-12-31',
      escalationPercent: 10,
    },
  ];
  const ledger: LedgerEntry[] = [
    {
      id: 'pay_u1',
      unitId: 'u1',
      propertyId: 'p1',
      tenantId: 't1',
      tenantName: 'Rohan',
      billingCycle: 'Nov 2026',
      billingCycleIso: '2026-11',
      date: '2026-11-04',
      entryType: 'Rent & Utility',
      rentAmount: 25000,
      utilityAmount: 0,
      totalAmount: 25000,
      mode: 'UPI',
      referenceId: 'UTR-U1',
      status: 'paid',
      notes: '',
      entryKind: 'payment',
      receiptStatus: 'posted',
    },
    {
      id: 'pay_u3',
      unitId: 'u3',
      propertyId: 'p2',
      tenantId: 't3',
      tenantName: 'Meera',
      billingCycle: 'Nov 2026',
      billingCycleIso: '2026-11',
      date: '2026-11-05',
      entryType: 'Rent & Utility',
      rentAmount: 40000,
      utilityAmount: 0,
      totalAmount: 47200,
      gstApplicable: true,
      gstRate: 18,
      gstAmount: 7200,
      mode: 'Bank Transfer',
      referenceId: 'UTR-U3',
      status: 'paid',
      notes: '',
      entryKind: 'payment',
      receiptStatus: 'posted',
    },
  ];
  const activityEvents: ActivityAuditRecord[] = [
    {
      id: 'ev_prop1',
      createdAtIso: '2026-11-01T08:00:00.000Z',
      actorUid: 'owner_1',
      action: 'property.created',
      targetType: 'property',
      targetId: 'p1',
      propertyId: 'p1',
      summary: 'Created property Emerald Heights',
    },
    {
      id: 'ev_u1_pay',
      createdAtIso: '2026-11-04T09:00:00.000Z',
      actorUid: 'owner_1',
      action: 'payment.recorded',
      targetType: 'payment',
      targetId: 'pay_u1',
      propertyId: 'p1',
      unitId: 'u1',
      summary: 'Recorded ₹25,000 for A-101',
    },
    {
      id: 'ev_u2_edit',
      createdAtIso: '2026-11-04T10:00:00.000Z',
      actorUid: 'owner_1',
      action: 'unit.updated',
      targetType: 'unit',
      targetId: 'u2',
      propertyId: 'p1',
      unitId: 'u2',
      summary: 'Updated unit A-102 asking rent',
    },
    {
      id: 'ev_u3_pay',
      createdAtIso: '2026-11-05T11:00:00.000Z',
      actorUid: 'owner_1',
      action: 'payment.recorded',
      targetType: 'payment',
      targetId: 'pay_u3',
      propertyId: 'p2',
      unitId: 'u3',
      summary: 'Recorded ₹47,200 (incl. 18% GST) for B-201',
    },
  ];
  const reminderLogs: ReminderLogEntry[] = [
    {
      id: 'rem_u1',
      unitId: 'u1',
      tenantId: 't1',
      selectedPhoneE164: '+919876543210',
      contactLabel: 'WhatsApp',
      messagePreview: 'Rent reminder for A-101',
      reportedAtIso: '2026-11-03T12:00:00.000Z',
      status: 'user_reported',
    },
  ];

  // Property p1 scope: includes p1 property event, u1 payment, u2 update, and u1 reminder — NEVER p2/u3!
  const p1History = buildScopedAuditHistory({
    scope: { type: 'property', propertyId: 'p1' },
    activityEvents,
    reminderLogs,
    ledger,
    units,
    tenants,
  });
  assert.deepEqual(
    p1History.ledgerEntries.map((e) => e.id),
    ['pay_u1']
  );
  assert.ok(p1History.historyEvents.some((e) => e.id === 'ev_prop1'));
  assert.ok(p1History.historyEvents.some((e) => e.id === 'ev_u1_pay'));
  assert.ok(p1History.historyEvents.some((e) => e.id === 'ev_u2_edit'));
  assert.ok(p1History.historyEvents.some((e) => e.id === 'rem_rem_u1'));
  assert.ok(!p1History.historyEvents.some((e) => e.id === 'ev_u3_pay'));

  // Unit u1 scope: includes u1 payment + u1 reminder — excludes u2, p1 property creation, and u3!
  const u1History = buildScopedAuditHistory({
    scope: { type: 'unit', unitId: 'u1', propertyId: 'p1', unitCode: 'A-101' },
    activityEvents,
    reminderLogs,
    ledger,
    units,
    tenants,
  });
  assert.deepEqual(
    u1History.ledgerEntries.map((e) => e.id),
    ['pay_u1']
  );
  assert.deepEqual(
    u1History.historyEvents.map((e) => e.id),
    ['ev_u1_pay', 'rem_rem_u1']
  );
});

test('QA-MOD-22: Inclusive vs Exclusive GST calculations, zero rounding drift, and taxable payment splitting', () => {
  assert.equal(normalizeGstCalculationMode('inclusive'), 'inclusive');
  assert.equal(normalizeGstCalculationMode('exclusive'), 'exclusive');
  assert.equal(normalizeGstCalculationMode(undefined), 'exclusive');
  assert.equal(normalizeGstCalculationMode('bogus'), 'exclusive');

  // 1. Exclusive GST: ₹50,000 + 18% GST -> ₹50,000 base, ₹9,000 GST, ₹59,000 total
  const excl = calculateGstBreakdown(50000, 18, 'exclusive');
  assert.equal(excl.gstMode, 'exclusive');
  assert.equal(excl.baseAmountWithoutGst, 50000);
  assert.equal(excl.gstAmount, 9000);
  assert.equal(excl.cgstAmount, 4500);
  assert.equal(excl.sgstAmount, 4500);
  assert.equal(excl.totalWithGst, 59000);

  // 2. Inclusive GST: ₹59,000 incl. 18% GST -> ₹50,000 base, ₹9,000 GST, ₹59,000 total
  const inclExact = calculateGstBreakdown(59000, 18, 'inclusive');
  assert.equal(inclExact.gstMode, 'inclusive');
  assert.equal(inclExact.baseAmountWithoutGst, 50000);
  assert.equal(inclExact.gstAmount, 9000);
  assert.equal(inclExact.cgstAmount, 4500);
  assert.equal(inclExact.sgstAmount, 4500);
  assert.equal(inclExact.totalWithGst, 59000);

  // 3. Inclusive GST with non-round amount (₹10,000 incl. 18% GST) preserves base + gst === total
  const inclOdd = calculateGstBreakdown(10000, 18, 'inclusive');
  assert.equal(inclOdd.totalWithGst, 10000);
  assert.equal(inclOdd.baseAmountWithoutGst, 8475);
  assert.equal(inclOdd.gstAmount, 1525);
  assert.equal(inclOdd.baseAmountWithoutGst + inclOdd.gstAmount, inclOdd.totalWithGst);
  assert.equal(inclOdd.cgstAmount + inclOdd.sgstAmount, inclOdd.gstAmount);

  // 4. Split taxable payment components in inclusive mode & verify obligation settles cleanly to ₹0
  const splitIncl = splitTaxablePaymentComponents({
    rentInput: 59000,
    utilityInput: 5900,
    gstRate: 18,
    gstMode: 'inclusive',
  });
  assert.equal(splitIncl.taxableRent, 50000);
  assert.equal(splitIncl.taxableUtility, 5000);
  assert.equal(splitIncl.breakdown.baseAmountWithoutGst, 55000);
  assert.equal(splitIncl.breakdown.gstAmount, 9900);
  assert.equal(splitIncl.breakdown.totalWithGst, 64900);
  assert.equal(
    splitIncl.taxableRent + splitIncl.taxableUtility + splitIncl.breakdown.gstAmount,
    splitIncl.breakdown.totalWithGst
  );

  const ob = buildRentObligationFromLease({
    id: 'ob_incl_test',
    propertyId: 'p1',
    unitId: 'u1',
    leaseId: 'l1',
    tenantId: 't1',
    billingCycle: '2026-12',
    dueDayOfMonth: 5,
    monthlyRentRupees: 50000,
    maintenanceRupees: 0,
    utilityShareRupees: 5000,
    leaseStartIso: '2026-01-01',
    referenceDateIso: '2026-12-03',
  });
  const reconciled = reconcileObligationWithPayments({
    obligation: ob,
    entries: [
      {
        id: 'pay_incl_1',
        unitId: 'u1',
        propertyId: 'p1',
        tenantId: 't1',
        tenantName: 'Meera',
        billingCycle: 'Dec 2026',
        billingCycleIso: '2026-12',
        date: '2026-12-03',
        entryType: 'Rent & Utility',
        rentAmount: splitIncl.taxableRent,
        utilityAmount: splitIncl.taxableUtility,
        totalAmount: splitIncl.breakdown.totalWithGst,
        gstApplicable: splitIncl.breakdown.gstApplicable,
        gstRate: splitIncl.breakdown.gstRate,
        gstAmount: splitIncl.breakdown.gstAmount,
        mode: 'UPI',
        referenceId: 'UTR-INCL-1',
        status: 'paid',
        entryKind: 'payment',
        receiptStatus: 'posted',
        obligationId: ob.id,
      },
    ],
    referenceDateIso: '2026-12-03',
  });
  assert.equal(reconciled.obligation.amountReceived, 55000);
  assert.equal(reconciled.obligation.balance, 0);
  assert.equal(reconciled.obligation.overpaymentCredit, 0);
  assert.equal(reconciled.obligation.obligationStatus, 'paid');
});

/* ============================================================================
 * QA-MOD-23: FIREBASE AUTH POPUP PENDING PROMISE ASSERTION GUARD
 * ========================================================================== */
test('QA-MOD-23: Firebase Auth Pending promise assertion detection and error normalization', () => {
  const sdkAssertion = new Error(
    '@firebase/auth: Auth (13.4.0): INTERNAL ASSERTION FAILED: Pending promise was never set'
  );
  assert.equal(isFirebasePendingPromiseAssertion(sdkAssertion), true);
  assert.equal(
    isFirebasePendingPromiseAssertion('INTERNAL ASSERTION FAILED: Pending promise was never set'),
    true
  );
  assert.equal(isFirebasePendingPromiseAssertion(new Error('Network offline')), false);
  assert.equal(isFirebasePendingPromiseAssertion(null), false);

  assert.equal(formatGoogleSignInError({ code: 'auth/popup-closed-by-user' }), null);
  assert.equal(formatGoogleSignInError({ code: 'auth/cancelled-popup-request' }), null);
  assert.match(formatGoogleSignInError(sdkAssertion) ?? '', /interrupted before completing/i);
  assert.match(
    formatGoogleSignInError({ code: 'auth/popup-blocked' }) ?? '',
    /blocked the Google sign-in popup/i
  );
  assert.match(
    formatGoogleSignInError({ code: 'auth/unauthorized-domain' }) ?? '',
    /Authorized Domains/i
  );
});

/* ============================================================================
 * QA-MOD-24: ADVANCE RENT SCHEDULE & DUPLICATE DETECTION
 * ========================================================================== */
test('QA-MOD-24: buildAdvanceRentSchedule splits multi-month advance rent across year rollover with exact totals', () => {
  // 3 months crossing Dec -> Jan -> Feb with non-divisible amount (₹50,000 / 3)
  const slots = buildAdvanceRentSchedule({
    startCycleIso: '2026-12',
    monthsCount: 3,
    totalEnteredAmount: 50000,
  });
  assert.equal(slots.length, 3);
  assert.deepEqual(
    slots.map((s) => s.billingCycle),
    ['2026-12', '2027-01', '2027-02']
  );
  assert.equal(
    slots.reduce((sum, s) => sum + s.enteredAmount, 0),
    50000
  );
  assert.equal(slots[0].enteredAmount, 16668);
  assert.equal(slots[1].enteredAmount, 16666);
  assert.equal(slots[2].enteredAmount, 16666);

  // Single month exact pass-through
  const single = buildAdvanceRentSchedule({
    startCycleIso: '2027-01',
    monthsCount: 1,
    totalEnteredAmount: 25000,
  });
  assert.equal(single.length, 1);
  assert.equal(single[0].billingCycle, '2027-01');
  assert.equal(single[0].enteredAmount, 25000);

  // Duplicate guard recognizes Advance Rent entries
  const dup = detectDuplicateOrLikelyDuplicatePayment({
    submissionId: 'sub_adv_new',
    unitId: 'u1',
    amountRupees: 25000,
    mode: 'UPI',
    paidOnDate: '2026-12-03',
    referenceId: 'UTR-ADV-100',
    existingEntries: [
      {
        id: 'pay_adv_1',
        unitId: 'u1',
        propertyId: 'p1',
        tenantName: 'Arjun',
        billingCycle: 'Jan 2027',
        billingCycleIso: '2027-01',
        date: '2026-12-03',
        entryType: 'Advance Rent',
        rentAmount: 25000,
        utilityAmount: 0,
        totalAmount: 25000,
        mode: 'UPI',
        referenceId: 'UTR-ADV-100',
        status: 'paid',
        entryKind: 'payment',
        receiptStatus: 'posted',
      },
    ],
  });
  assert.equal(dup.kind, 'duplicate_reference');
});





