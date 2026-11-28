import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMonthlyBookkeepingReport,
  isExpenseLedgerEntry,
  isReversalLedgerEntry,
  isSettledIncomeLedgerEntry,
} from '../src/domain/monthlyReport.ts';
import {
  buildMonthlyBookkeepingCsv,
  buildMonthlyBookkeepingPdfDoc,
} from '../src/utils/monthlyReportPdf.ts';
import { canGenerateMonthlyReport } from '../src/services/localLicense.ts';
import type {
  LedgerEntry,
  Property,
  RentObligation,
  Tenant,
  Unit,
} from '../src/types/assetTrack.ts';

function buildFixture() {
  const properties: Property[] = [
    {
      id: 'prop_1',
      name: 'Greenview Enclave',
      locality: 'Indiranagar',
      city: 'Bengaluru',
      address: '12th Main, Indiranagar',
      imageUrl: '',
      propertyType: 'Residential',
    },
    {
      id: 'prop_2',
      name: 'Lakeside Commercial',
      locality: 'Baner',
      city: 'Pune',
      address: 'Baner Road',
      imageUrl: '',
      propertyType: 'Commercial',
    },
  ];

  const units: Unit[] = [
    {
      id: 'unit_1',
      propertyId: 'prop_1',
      unitCode: 'A-101',
      title: '2 BHK East Facing',
      tenantId: 'ten_1',
      monthlyRent: 28000,
      monthlyMaintenance: 2000,
      utilityPending: 0,
      meterNumber: 'MTR-101',
      securityDeposit: 120000,
      status: 'paid',
      dueDayOfMonth: 5,
      lastPaidDate: '2026-04-04',
    },
    {
      id: 'unit_2',
      propertyId: 'prop_1',
      unitCode: 'A-102',
      title: '2 BHK West Facing',
      tenantId: 'ten_2',
      monthlyRent: 25000,
      monthlyMaintenance: 0,
      utilityPending: 500,
      meterNumber: 'MTR-102',
      securityDeposit: 100000,
      status: 'due_soon',
      dueDayOfMonth: 5,
    },
    {
      id: 'unit_3',
      propertyId: 'prop_2',
      unitCode: 'G-01',
      title: 'Ground Retail Bay',
      tenantId: null,
      monthlyRent: 35000,
      monthlyMaintenance: 0,
      utilityPending: 0,
      meterNumber: 'MTR-301',
      securityDeposit: 0,
      status: 'vacant',
      dueDayOfMonth: 5,
    },
  ];

  const tenants: Tenant[] = [
    {
      id: 'ten_1',
      name: 'Arjun Nair',
      phone: '9876543210',
      email: 'arjun@example.com',
      panNumber: 'ABCDE1234F',
      occupation: 'Engineer',
      unitId: 'unit_1',
      leaseStart: '2025-05-01',
      leaseEnd: '2026-04-30',
      escalationPercent: 5,
    },
    {
      id: 'ten_2',
      name: 'Meera Kulkarni',
      phone: '9822011223',
      email: 'meera@example.com',
      panNumber: 'FGHIJ5678K',
      occupation: 'Designer',
      unitId: 'unit_2',
      leaseStart: '2025-08-01',
      leaseEnd: '2026-07-31',
      escalationPercent: 5,
    },
  ];

  const obligations: RentObligation[] = [
    {
      id: 'ob_1',
      leaseId: 'lease_1',
      unitId: 'unit_1',
      propertyId: 'prop_1',
      tenantId: 'ten_1',
      billingCycle: '2026-04',
      dueDate: '2026-04-05',
      amountDue: 30000,
      amountReceived: 30000,
      balance: 0,
      overpaymentCredit: 0,
      obligationStatus: 'paid',
      uiStatus: 'paid',
      paymentCount: 1,
    },
    {
      id: 'ob_2',
      leaseId: 'lease_2',
      unitId: 'unit_2',
      propertyId: 'prop_1',
      tenantId: 'ten_2',
      billingCycle: '2026-04',
      dueDate: '2026-04-05',
      amountDue: 25500,
      amountReceived: 10000,
      balance: 15500,
      overpaymentCredit: 0,
      obligationStatus: 'partially_paid',
      uiStatus: 'due_soon',
      paymentCount: 1,
    },
  ];

  const ledger: LedgerEntry[] = [
    {
      id: 'led_1',
      date: '2026-04-04',
      billingCycle: 'Apr 2026',
      billingCycleIso: '2026-04',
      unitId: 'unit_1',
      propertyId: 'prop_1',
      tenantName: 'Arjun Nair',
      entryKind: 'payment',
      entryType: 'Rent & Utility',
      rentAmount: 30000,
      utilityAmount: 0,
      totalAmount: 30000,
      mode: 'UPI',
      referenceId: 'UTR-4041',
      status: 'paid',
      receiptStatus: 'posted',
    },
    // Voided receipt + reversal pair posted in same month — must NOT inflate collected rent
    {
      id: 'led_voided',
      date: '2026-04-05',
      billingCycle: 'Apr 2026',
      billingCycleIso: '2026-04',
      unitId: 'unit_2',
      propertyId: 'prop_1',
      tenantName: 'Meera Kulkarni',
      entryKind: 'payment',
      entryType: 'Rent & Utility',
      rentAmount: 25500,
      utilityAmount: 0,
      totalAmount: 25500,
      mode: 'NEFT',
      referenceId: 'NEFT-WRONG',
      status: 'paid',
      receiptStatus: 'reversed',
    },
    {
      id: 'led_rev',
      date: '2026-04-05',
      billingCycle: 'Apr 2026',
      billingCycleIso: '2026-04',
      unitId: 'unit_2',
      propertyId: 'prop_1',
      tenantName: 'Meera Kulkarni',
      entryKind: 'reversal',
      entryType: 'Rent & Utility',
      rentAmount: -25500,
      utilityAmount: 0,
      totalAmount: -25500,
      mode: 'NEFT',
      referenceId: 'REV-NEFT-WRONG',
      status: 'paid',
      reversesId: 'led_voided',
      notes: 'Reversed wrong amount entry',
    },
    // Partial valid receipt for Meera
    {
      id: 'led_2',
      date: '2026-04-06',
      billingCycle: 'Apr 2026',
      billingCycleIso: '2026-04',
      unitId: 'unit_2',
      propertyId: 'prop_1',
      tenantName: 'Meera Kulkarni',
      entryKind: 'payment',
      entryType: 'Rent & Utility',
      rentAmount: 9500,
      utilityAmount: 500,
      totalAmount: 10000,
      mode: 'UPI',
      referenceId: 'UTR-4062',
      status: 'paid',
      receiptStatus: 'posted',
    },
    // Maintenance expense on prop_1
    {
      id: 'led_exp_1',
      date: '2026-04-09',
      billingCycle: 'Apr 2026',
      billingCycleIso: '2026-04',
      unitId: 'unit_1',
      propertyId: 'prop_1',
      tenantName: 'Ramesh Electricals',
      entryKind: 'expense',
      entryType: 'Maintenance Expense',
      vendorCategory: 'Electrical',
      rentAmount: 0,
      utilityAmount: 0,
      totalAmount: 4200,
      mode: 'Cash',
      referenceId: 'CASH-88',
      status: 'paid',
      notes: 'Replaced staircase MCB',
    },
    // Utility expense on prop_2 (no tenant income, tests negative property net surplus)
    {
      id: 'led_exp_2',
      date: '2026-04-12',
      billingCycle: 'Apr 2026',
      billingCycleIso: '2026-04',
      unitId: 'unit_3',
      propertyId: 'prop_2',
      tenantName: 'MSEDCL',
      entryKind: 'expense',
      entryType: 'Utility Bill',
      vendorCategory: 'Electricity Bill',
      rentAmount: 0,
      utilityAmount: 0,
      totalAmount: 1800,
      mode: 'UPI',
      referenceId: 'BES-912',
      status: 'paid',
    },
    // Prior month receipt — must be excluded from Apr 2026 report
    {
      id: 'led_prev_month',
      date: '2026-03-04',
      billingCycle: 'Mar 2026',
      billingCycleIso: '2026-03',
      unitId: 'unit_1',
      propertyId: 'prop_1',
      tenantName: 'Arjun Nair',
      entryKind: 'payment',
      entryType: 'Rent & Utility',
      rentAmount: 30000,
      utilityAmount: 0,
      totalAmount: 30000,
      mode: 'UPI',
      referenceId: 'UTR-3041',
      status: 'paid',
      receiptStatus: 'posted',
    },
  ];

  return { properties, units, tenants, obligations, ledger };
}

test('canGenerateMonthlyReport gates Monthly Offline Books strictly behind Pro Lifetime entitlement', () => {
  assert.equal(canGenerateMonthlyReport(false), false);
  assert.equal(canGenerateMonthlyReport(true), true);
});

test('buildMonthlyBookkeepingReport aggregates P&L, excludes reversed receipts, and separates security deposits', () => {
  const { properties, units, tenants, obligations, ledger } = buildFixture();

  assert.equal(isSettledIncomeLedgerEntry(ledger[0]), true);
  assert.equal(isSettledIncomeLedgerEntry(ledger[1]), false); // reversed original receipt excluded
  assert.equal(isReversalLedgerEntry(ledger[2]), true);
  assert.equal(isExpenseLedgerEntry(ledger[4]), true);

  const report = buildMonthlyBookkeepingReport({
    monthIso: '2026-04',
    propertyId: 'all',
    properties,
    units,
    tenants,
    obligations,
    ledger,
    landlordProfile: { name: 'Sharma Family Estates', upiId: 'sharma@okicici' },
    currentCycleIso: '2026-04',
    generatedAtIso: '2026-04-15T10:00:00.000Z',
  });

  assert.equal(report.monthIso, '2026-04');
  assert.equal(report.monthLabel, 'Apr 2026');
  assert.equal(report.portfolioName, 'Sharma Family Estates');

  // Expected = 30,000 + 25,500 = 55,500
  assert.equal(report.summary.expectedRentRupees, 55500);
  // Collected = 30,000 + 10,000 = 40,000 (voided 25,500 excluded; prior month 30,000 excluded; deposits 2,20,000 NOT included)
  assert.equal(report.summary.collectedRentRupees, 40000);
  assert.equal(report.summary.pendingDuesRupees, 15500);
  // Expenses = 4,200 + 1,800 = 6,000
  assert.equal(report.summary.expensesOutflowRupees, 6000);
  // Net Operating Surplus = 40,000 - 6,000 = 34,000
  assert.equal(report.summary.netOperatingCashflowRupees, 34000);
  assert.equal(report.summary.collectionRatePct, 72);
  // Security deposits held strictly tracked in escrow summary (1,20,000 + 1,00,000 = 2,20,000)
  assert.equal(report.summary.securityDepositsHeldRupees, 220000);
  assert.equal(report.summary.reversalsCount, 1);
  assert.equal(report.summary.reversalsRupees, 25500);
  assert.equal(report.summary.occupiedUnits, 2);
  assert.equal(report.summary.vacantUnits, 1);

  // Rent Roll status classification
  assert.equal(report.rentRoll.length, 3);
  const a101 = report.rentRoll.find((r) => r.unitCode === 'A-101');
  const a102 = report.rentRoll.find((r) => r.unitCode === 'A-102');
  const g01 = report.rentRoll.find((r) => r.unitCode === 'G-01');
  assert.equal(a101?.statusLabel, 'Paid');
  assert.equal(a102?.statusLabel, 'Partial');
  assert.equal(a102?.balanceRupees, 15500);
  assert.equal(g01?.statusLabel, 'Vacant');

  // Property rollup
  assert.equal(report.propertySummaries.length, 2);
  const prop1Sum = report.propertySummaries.find((p) => p.propertyId === 'prop_1');
  const prop2Sum = report.propertySummaries.find((p) => p.propertyId === 'prop_2');
  assert.equal(prop1Sum?.netCashflowRupees, 40000 - 4200);
  assert.equal(prop2Sum?.netCashflowRupees, -1800);

  // Expense categories sorted descending
  assert.equal(report.expenseCategories.length, 2);
  assert.equal(report.expenseCategories[0]?.category, 'Electrical');
  assert.equal(report.expenseCategories[0]?.amountRupees, 4200);
});

test('buildMonthlyBookkeepingReport supports single-property scope filtering', () => {
  const { properties, units, tenants, obligations, ledger } = buildFixture();

  const prop2Report = buildMonthlyBookkeepingReport({
    monthIso: '2026-04',
    propertyId: 'prop_2',
    properties,
    units,
    tenants,
    obligations,
    ledger,
    currentCycleIso: '2026-04',
    generatedAtIso: '2026-04-15T10:00:00.000Z',
  });

  assert.equal(prop2Report.scopeLabel, 'Lakeside Commercial');
  assert.equal(prop2Report.rentRoll.length, 1);
  assert.equal(prop2Report.summary.collectedRentRupees, 0);
  assert.equal(prop2Report.summary.expensesOutflowRupees, 1800);
  assert.equal(prop2Report.summary.netOperatingCashflowRupees, -1800);
  assert.equal(prop2Report.summary.securityDepositsHeldRupees, 0);
});

test('buildMonthlyBookkeepingCsv & buildMonthlyBookkeepingPdfDoc generate complete offline accounting outputs', () => {
  const { properties, units, tenants, obligations, ledger } = buildFixture();
  const report = buildMonthlyBookkeepingReport({
    monthIso: '2026-04',
    propertyId: 'all',
    properties,
    units,
    tenants,
    obligations,
    ledger,
    landlordProfile: { name: 'Sharma Family Estates', upiId: 'sharma@okicici' },
    currentCycleIso: '2026-04',
    generatedAtIso: '2026-04-15T10:00:00.000Z',
  });

  const csv = buildMonthlyBookkeepingCsv(report);
  assert.match(csv, /ASSET TRACK - MONTHLY OFFLINE BOOKKEEPING STATEMENT/);
  assert.match(csv, /1\. FINANCIAL SUMMARY \(INR\)/);
  assert.match(csv, /2\. PROPERTY-WISE SUMMARY/);
  assert.match(csv, /3\. UNIT-BY-UNIT RENT ROLL/);
  assert.match(csv, /4\. OPERATING EXPENSE CATEGORIES/);
  assert.match(csv, /5\. TRANSACTION REGISTER/);
  assert.match(csv, /Security Deposits Held \(Escrow Liability\),220000/);
  assert.match(csv, /Net Operating Surplus \/ \(Deficit\),34000/);

  const pdfDoc = buildMonthlyBookkeepingPdfDoc(report);
  assert.ok(pdfDoc.getNumberOfPages() >= 1);
  const arrayBuffer = pdfDoc.output('arraybuffer');
  assert.ok(arrayBuffer.byteLength > 2000);
  const headerAscii = Buffer.from(arrayBuffer.slice(0, 5)).toString('ascii');
  assert.equal(headerAscii, '%PDF-');
});
