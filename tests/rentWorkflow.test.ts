import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRentObligationFromLease,
  buildWhatsAppClickToChatUrl,
  buildWhatsAppReminderDraft,
  calculateProratedRentForMoveIn,
  daysInMonth,
  detectDuplicateOrLikelyDuplicatePayment,
  diffDaysDateOnly,
  evaluateRentDueStatus,
  formatBillingCycleLabel,
  formatInternationalPhoneForWaMe,
  isLeapYear,
  parseIsoDateOnly,
  PROPOSED_GRACE_POLICY,
  reconcileObligationWithPayments,
  resolveCycleDueDate,
  shiftBillingCycle,
  toDateOnlyInTimeZone,
  validateDueDayOfMonth,
} from '../src/domain/rentWorkflow.ts';
import type { LedgerEntry } from '../src/types/assetTrack.ts';

test('PROPOSED_GRACE_POLICY is explicitly flagged for product confirmation (5th–9th amber, 10th+ red)', () => {
  assert.equal(PROPOSED_GRACE_POLICY.graceWindowDaysInclusive, 5);
  assert.equal(PROPOSED_GRACE_POLICY.exampleDueDay, 5);
  assert.equal(PROPOSED_GRACE_POLICY.amberRangeExample, '5th–9th');
  assert.equal(PROPOSED_GRACE_POLICY.redStartsExample, '10th');
  assert.equal(PROPOSED_GRACE_POLICY.requiresProductConfirmation, true);
});

test('Due, grace (5th–9th amber), and overdue (10th+ red) boundaries evaluate deterministically', () => {
  const principalPaise = 48500 * 100;

  // Before due date (4th Nov)
  const beforeDue = evaluateRentDueStatus({
    dueDateIso: '2026-11-05',
    referenceDateIso: '2026-11-04',
    principalPaise,
    receivedPaise: 0,
  });
  assert.equal(beforeDue.obligationStatus, 'upcoming');
  assert.equal(beforeDue.uiStatus, 'due_soon');
  assert.equal(beforeDue.tone, 'amber');
  assert.equal(beforeDue.inGraceWindow, false);
  assert.equal(beforeDue.dueInDays, 1);
  assert.equal(beforeDue.graceEndsOnIso, '2026-11-09');
  assert.equal(beforeDue.overdueStartsOnIso, '2026-11-10');

  // Grace window start (5th Nov) and end (9th Nov)
  for (const day of ['2026-11-05', '2026-11-07', '2026-11-09']) {
    const res = evaluateRentDueStatus({
      dueDateIso: '2026-11-05',
      referenceDateIso: day,
      principalPaise,
      receivedPaise: 0,
    });
    assert.equal(res.obligationStatus, 'due', `Expected 'due' on ${day}`);
    assert.equal(res.uiStatus, 'due_soon', `Expected amber 'due_soon' on ${day}`);
    assert.equal(res.tone, 'amber');
    assert.equal(res.inGraceWindow, true);
  }

  // Overdue starts on 10th Nov
  const tenth = evaluateRentDueStatus({
    dueDateIso: '2026-11-05',
    referenceDateIso: '2026-11-10',
    principalPaise,
    receivedPaise: 0,
  });
  assert.equal(tenth.obligationStatus, 'overdue');
  assert.equal(tenth.uiStatus, 'overdue');
  assert.equal(tenth.tone, 'red');
  assert.equal(tenth.inGraceWindow, false);
  assert.equal(tenth.overdueDays, 5);
});

test('Month boundaries, leap years, date-only validation, and Asia/Kolkata timezone handling', () => {
  // Leap year math (2000, 2024 leap; 2025, 2100 non-leap)
  assert.equal(isLeapYear(2024), true);
  assert.equal(isLeapYear(2025), false);
  assert.equal(isLeapYear(2000), true);
  assert.equal(isLeapYear(2100), false);
  assert.equal(daysInMonth(2024, 2), 29);
  assert.equal(daysInMonth(2025, 2), 28);

  // Month boundary clamping for leases with dueDayOfMonth = 31 or 30
  assert.equal(resolveCycleDueDate('2024-02', 31), '2024-02-29'); // leap Feb
  assert.equal(resolveCycleDueDate('2025-02', 31), '2025-02-28'); // non-leap Feb
  assert.equal(resolveCycleDueDate('2026-04', 31), '2026-04-30'); // 30-day April
  assert.equal(resolveCycleDueDate('2026-01', 31), '2026-01-31');

  // Year boundary & month-end transition: due Jan 30 -> Feb 3 is 4 days (still amber), Feb 4 is 5 days (red)
  const feb3 = evaluateRentDueStatus({
    dueDateIso: '2026-01-30',
    referenceDateIso: '2026-02-03',
    principalPaise: 5000000,
    receivedPaise: 0,
  });
  assert.equal(feb3.daysFromDue, 4);
  assert.equal(feb3.tone, 'amber');

  const feb4 = evaluateRentDueStatus({
    dueDateIso: '2026-01-30',
    referenceDateIso: '2026-02-04',
    principalPaise: 5000000,
    receivedPaise: 0,
  });
  assert.equal(feb4.daysFromDue, 5);
  assert.equal(feb4.tone, 'red');

  // Leap day transition: due 2024-02-28 -> 2024-03-03 is +4 days (amber), 2024-03-04 is +5 days (red)
  assert.equal(diffDaysDateOnly('2024-03-03', '2024-02-28'), 4);
  assert.equal(diffDaysDateOnly('2024-03-04', '2024-02-28'), 5);
  assert.equal(diffDaysDateOnly('2025-03-04', '2025-02-28'), 4); // non-leap year

  // Invalid date-only string must throw
  assert.throws(() => parseIsoDateOnly('2025-02-29'));
  assert.throws(() => parseIsoDateOnly('2026-11-31'));

  // Timezone boundary: 2026-11-09T18:45:00Z is already 2026-11-10T00:15:00+05:30 in IST
  const istDate = toDateOnlyInTimeZone('2026-11-09T18:45:00.000Z', 'Asia/Kolkata');
  const utcDate = toDateOnlyInTimeZone('2026-11-09T18:45:00.000Z', 'UTC');
  assert.equal(utcDate, '2026-11-09');
  assert.equal(istDate, '2026-11-10');
});

test('Lease obligation creation, partial/multiple payments, Paid threshold, overpayments, and reversals', () => {
  const obligation = buildRentObligationFromLease({
    id: 'obl-202611-unit-pnq-201',
    propertyId: 'prop-pnq',
    unitId: 'unit-pnq-201',
    leaseId: 'lease_unit-pnq-201',
    tenantId: 'ten-6',
    billingCycle: '2026-11',
    dueDayOfMonth: 7,
    monthlyRentRupees: 54000,
    utilityShareRupees: 3800,
    maintenanceRupees: 0,
    referenceDateIso: '2026-11-15',
  });

  assert.equal(obligation.dueDate, '2026-11-07');
  assert.equal(obligation.amountDue, 57800);
  assert.equal(obligation.balance, 57800);
  assert.equal(obligation.obligationStatus, 'overdue');

  // Partial payment 1: ₹20,000 -> Must NOT mark Paid
  const tranche1: LedgerEntry = {
    id: 'pay-1',
    unitId: 'unit-pnq-201',
    propertyId: 'prop-pnq',
    tenantName: 'Niharika Patwardhan',
    billingCycle: 'Nov 2026',
    date: '2026-11-10',
    entryType: 'Rent & Utility',
    rentAmount: 20000,
    utilityAmount: 0,
    totalAmount: 20000,
    mode: 'UPI',
    referenceId: 'UPI/1001',
    status: 'paid',
    entryKind: 'payment',
    receiptStatus: 'posted',
    obligationId: obligation.id,
  };

  const afterPart1 = reconcileObligationWithPayments({
    obligation,
    entries: [tranche1],
    referenceDateIso: '2026-11-11', // 4 days past Nov 7 -> inside 5-day grace window
  });
  assert.equal(afterPart1.obligation.amountReceived, 20000);
  assert.equal(afterPart1.obligation.balance, 37800);
  assert.equal(afterPart1.obligation.overpaymentCredit, 0);
  assert.equal(afterPart1.obligation.obligationStatus, 'partially_paid');
  assert.equal(afterPart1.obligation.uiStatus, 'due_soon');
  assert.notEqual(afterPart1.obligation.obligationStatus, 'paid');

  // Partial payment 2: ₹37,800 -> Exact completion marks Paid
  const tranche2: LedgerEntry = {
    ...tranche1,
    id: 'pay-2',
    date: '2026-11-15',
    rentAmount: 34000,
    utilityAmount: 3800,
    totalAmount: 37800,
    mode: 'Bank Transfer',
    referenceId: 'NEFT/2002',
  };

  const afterPart2 = reconcileObligationWithPayments({
    obligation,
    entries: [tranche1, tranche2],
    referenceDateIso: '2026-11-15',
  });
  assert.equal(afterPart2.obligation.amountReceived, 57800);
  assert.equal(afterPart2.obligation.balance, 0);
  assert.equal(afterPart2.obligation.overpaymentCredit, 0);
  assert.equal(afterPart2.obligation.obligationStatus, 'paid');
  assert.equal(afterPart2.obligation.uiStatus, 'paid');
  assert.equal(afterPart2.obligation.paymentCount, 2);

  // Overpayment: ₹40,000 instead of ₹37,800 -> ₹2,200 overpayment credit, balance clamped to ₹0
  const tranche2Over: LedgerEntry = {
    ...tranche2,
    rentAmount: 36200,
    utilityAmount: 3800,
    totalAmount: 40000,
  };
  const afterOverpay = reconcileObligationWithPayments({
    obligation,
    entries: [tranche1, tranche2Over],
    referenceDateIso: '2026-11-15',
  });
  assert.equal(afterOverpay.obligation.amountReceived, 60000);
  assert.equal(afterOverpay.obligation.balance, 0);
  assert.equal(afterOverpay.obligation.overpaymentCredit, 2200);
  assert.equal(afterOverpay.obligation.obligationStatus, 'paid');

  // Reversal preserves history and restores open balance + overdue status
  const reversedEntries: LedgerEntry[] = [
    tranche1,
    { ...tranche2, receiptStatus: 'reversed' },
    {
      ...tranche2,
      id: 'rev-2',
      rentAmount: -34000,
      utilityAmount: -3800,
      totalAmount: -37800,
      entryKind: 'reversal',
      receiptStatus: 'posted',
      reversesId: 'pay-2',
    },
  ];
  const afterReversal = reconcileObligationWithPayments({
    obligation,
    entries: reversedEntries,
    referenceDateIso: '2026-11-15',
  });
  assert.equal(afterReversal.obligation.amountReceived, 20000);
  assert.equal(afterReversal.obligation.balance, 37800);
  assert.equal(afterReversal.obligation.obligationStatus, 'overdue');
  assert.equal(afterReversal.obligation.paymentCount, 1);
});

test('Duplicate submission prevention and likely-duplicate flagging work accurately', () => {
  const existing: LedgerEntry[] = [
    {
      id: 'pay-existing',
      unitId: 'unit-blr-202',
      propertyId: 'prop-blr',
      tenantName: 'Karthik Subramanian',
      billingCycle: 'Nov 2026',
      date: '2026-11-14',
      entryType: 'Rent & Utility',
      rentAmount: 25000,
      utilityAmount: 0,
      totalAmount: 25000,
      mode: 'UPI',
      referenceId: 'UPI/631499881122',
      status: 'paid',
      entryKind: 'payment',
      receiptStatus: 'posted',
      submissionId: 'sub_abc_123',
      obligationId: 'obl-202611-unit-blr-202',
    },
  ];

  // 1. Exact submissionId retry is strictly blocked
  const exactRetry = detectDuplicateOrLikelyDuplicatePayment({
    submissionId: 'sub_abc_123',
    unitId: 'unit-blr-202',
    obligationId: 'obl-202611-unit-blr-202',
    amountRupees: 25000,
    mode: 'UPI',
    paidOnDate: '2026-11-14',
    referenceId: 'UPI/631499881122',
    existingEntries: existing,
  });
  assert.equal(exactRetry.kind, 'exact_submission');
  assert.equal(exactRetry.shouldBlock, true);

  // 2. Duplicate reference number is flagged even on another date
  const dupRef = detectDuplicateOrLikelyDuplicatePayment({
    submissionId: 'sub_new_456',
    unitId: 'unit-blr-202',
    amountRupees: 15000,
    mode: 'UPI',
    paidOnDate: '2026-11-15',
    referenceId: 'upi/631499881122',
    existingEntries: existing,
  });
  assert.equal(dupRef.kind, 'duplicate_reference');
  assert.equal(dupRef.shouldBlock, false);

  // 3. Same unit + amount + mode within ±3 days without same reference is flagged as likely duplicate
  const likely = detectDuplicateOrLikelyDuplicatePayment({
    submissionId: 'sub_new_789',
    unitId: 'unit-blr-202',
    obligationId: 'obl-202611-unit-blr-202',
    amountRupees: 25000,
    mode: 'UPI',
    paidOnDate: '2026-11-16',
    referenceId: '',
    existingEntries: existing,
  });
  assert.equal(likely.kind, 'likely_duplicate');
  assert.equal(likely.shouldBlock, false);

  // 4. Reversed entry does NOT trigger duplicate or likely duplicate
  const afterRev: LedgerEntry[] = [{ ...existing[0], receiptStatus: 'reversed' }];
  const reEntered = detectDuplicateOrLikelyDuplicatePayment({
    submissionId: 'sub_new_999',
    unitId: 'unit-blr-202',
    obligationId: 'obl-202611-unit-blr-202',
    amountRupees: 25000,
    mode: 'UPI',
    paidOnDate: '2026-11-15',
    referenceId: 'UPI/631499881122',
    existingEntries: afterRev,
  });
  assert.equal(reEntered.kind, 'none');
  assert.equal(reEntered.shouldBlock, false);
});

test('WhatsApp reminder draft and wa.me click-to-chat URL formatting are accurate', () => {
  // International normalization for wa.me
  assert.equal(formatInternationalPhoneForWaMe('9820112233'), '919820112233');
  assert.equal(formatInternationalPhoneForWaMe('098201 12233'), '919820112233');
  assert.equal(formatInternationalPhoneForWaMe('+91 98201-12233'), '919820112233');
  assert.equal(formatInternationalPhoneForWaMe('+1 415 555 2671'), '14155552671');
  assert.equal(formatInternationalPhoneForWaMe('12345'), null);

  const draft = buildWhatsAppReminderDraft({
    tenantName: 'Niharika Patwardhan',
    propertyName: 'Kalyani Nagar Suites',
    unitCode: 'PNQ-201',
    unitTitle: 'Residence 201 · Kalyani Nagar',
    dueDateIso: '2026-11-07',
    balanceRupees: 37800,
    billingCycleLabel: formatBillingCycleLabel('2026-11'),
    landlordName: 'Arjun Deshpande',
    upiId: 'arjun.estates@okicici',
  });

  assert.match(draft, /Niharika Patwardhan/);
  assert.match(draft, /Kalyani Nagar Suites/);
  assert.match(draft, /PNQ-201/);
  assert.match(draft, /07 Nov 2026/);
  assert.match(draft, /₹37,800/);
  assert.match(draft, /arjun\.estates@okicici/);

  const url = buildWhatsAppClickToChatUrl('+91 97654 11223', draft);
  assert.ok(url);
  assert.ok(url.startsWith('https://wa.me/919765411223?text='));
  assert.equal(decodeURIComponent(url.split('?text=')[1]), draft);
});

test('Due day validation (1-31), unrestricted billing cycle shifting, and proportional move-in proration work accurately', () => {
  // Due day validation
  assert.equal(validateDueDayOfMonth(1), 1);
  assert.equal(validateDueDayOfMonth(15), 15);
  assert.equal(validateDueDayOfMonth(31), 31);
  assert.throws(() => validateDueDayOfMonth(0));
  assert.throws(() => validateDueDayOfMonth(32));
  assert.throws(() => validateDueDayOfMonth(-3));
  assert.throws(() => validateDueDayOfMonth(4.5));

  // Shifting billing cycles arbitrarily far back across years
  assert.equal(shiftBillingCycle('2026-11', -12), '2025-11');
  assert.equal(shiftBillingCycle('2026-01', -1), '2025-12');
  assert.equal(shiftBillingCycle('2026-03', -15), '2024-12');

  // Move in on 1st of month -> full rent, not prorated
  const fullMonth = calculateProratedRentForMoveIn({
    monthlyRentRupees: 30000,
    billingCycle: '2026-11',
    leaseStartIso: '2026-11-01',
  });
  assert.equal(fullMonth.effectiveRentRupees, 30000);
  assert.equal(fullMonth.isProrated, false);
  assert.equal(fullMonth.occupiedDays, 30);

  // Move in on 16th of 30-day month -> 15 occupied days -> 15,000
  const halfNov = calculateProratedRentForMoveIn({
    monthlyRentRupees: 30000,
    billingCycle: '2026-11',
    leaseStartIso: '2026-11-16',
  });
  assert.equal(halfNov.effectiveRentRupees, 15000);
  assert.equal(halfNov.isProrated, true);
  assert.equal(halfNov.occupiedDays, 15);
  assert.equal(halfNov.totalDaysInCycle, 30);

  // Leap Feb move-in on 15th of 29-day month -> 15 occupied days
  const leapFeb = calculateProratedRentForMoveIn({
    monthlyRentRupees: 29000,
    billingCycle: '2024-02',
    leaseStartIso: '2024-02-15',
  });
  assert.equal(leapFeb.effectiveRentRupees, 15000);
  assert.equal(leapFeb.isProrated, true);
  assert.equal(leapFeb.totalDaysInCycle, 29);

  // buildRentObligationFromLease applies proration and excludes security deposit
  const ob = buildRentObligationFromLease({
    id: 'ob-prorated',
    propertyId: 'p1',
    unitId: 'u1',
    leaseId: 'l1',
    tenantId: 't1',
    billingCycle: '2026-11',
    dueDayOfMonth: 5,
    monthlyRentRupees: 30000,
    utilityShareRupees: 1000,
    maintenanceRupees: 2000,
    leaseStartIso: '2026-11-16',
    referenceDateIso: '2026-11-16',
  });
  assert.equal(ob.amountDue, 18000); // 15,000 prorated rent + 1,000 utility + 2,000 maintenance
  assert.equal(ob.isProrated, true);
});

