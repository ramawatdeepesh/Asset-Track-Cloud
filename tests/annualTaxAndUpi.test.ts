import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUpiPaymentLink,
  buildWhatsAppReminderDraft,
  buildWhatsAppRentReceiptDraft,
  buildWhatsAppShareUrl,
  resolvePreferredTenantWhatsAppPhone,
} from '../src/domain/rentWorkflow.ts';
import {
  buildAnnualTaxReport,
  formatAssessmentYearLabel,
  formatFinancialYearLabel,
  getFinancialYearMonths,
  getIndianFinancialYearStartYear,
} from '../src/domain/annualTaxReport.ts';
import {
  buildAnnualTaxReportCsv,
  buildAnnualTaxReportPdfDoc,
} from '../src/utils/annualTaxReportPdf.ts';
import type {
  LandlordProfile,
  LedgerEntry,
  Property,
  Tenant,
  Unit,
} from '../src/types/assetTrack.ts';

test('buildUpiPaymentLink generates valid NPCI UPI deep link and rejects invalid VPAs', () => {
  const link = buildUpiPaymentLink({
    upiId: 'landlord@okhdfcbank',
    payeeName: 'Deepesh Ramawat',
    amountRupees: 24500,
    transactionNote: 'Rent A-101 Oct 2026',
  });
  assert.ok(link);
  assert.ok(link.startsWith('upi://pay?'));
  assert.ok(link.includes('pa=landlord%40okhdfcbank'));
  assert.ok(link.includes('pn=Deepesh%20Ramawat'));
  assert.ok(link.includes('am=24500'));
  assert.ok(link.includes('cu=INR'));
  assert.ok(link.includes('tn=Rent%20A-101%20Oct%202026'));

  assert.equal(buildUpiPaymentLink({ upiId: '' }), null);
  assert.equal(buildUpiPaymentLink({ upiId: 'not-a-vpa' }), null);

  const withoutAmount = buildUpiPaymentLink({ upiId: 'owner@upi', amountRupees: 0 });
  assert.ok(withoutAmount);
  assert.ok(!withoutAmount.includes('am='));
});

test('buildWhatsAppReminderDraft embeds clickable UPI payment link when UPI ID is saved', () => {
  const draft = buildWhatsAppReminderDraft({
    tenantName: 'Aarav Sharma',
    propertyName: 'Skyline Residency',
    unitCode: 'A-204',
    dueDateIso: '2026-10-05',
    balanceRupees: 18500,
    billingCycleLabel: 'Oct 2026',
    landlordName: 'Deepesh Ramawat',
    upiId: 'deepesh@okaxis',
  });
  assert.ok(draft.includes('Namaste Aarav,'));
  assert.ok(draft.includes('₹18,500'));
  assert.ok(draft.includes('Pay directly via UPI: upi://pay?pa=deepesh%40okaxis'));
  assert.ok(draft.includes('am=18500'));
});

test('WhatsApp rent receipt prefers WhatsApp contact and falls back gracefully', () => {
  const preferred = resolvePreferredTenantWhatsAppPhone({
    phone: '9876543210',
    contactNumbers: [
      { phoneE164: '+919876543210', label: 'Primary', isPrimary: true },
      { phoneE164: '+91 99887 76655', label: 'WhatsApp', isPrimary: false },
    ],
  });
  assert.equal(preferred, '+91 99887 76655');

  const fallbackShare = buildWhatsAppShareUrl(null, 'Receipt text');
  assert.equal(fallbackShare, 'https://wa.me/?text=Receipt%20text');

  const directShare = buildWhatsAppShareUrl(preferred, 'Receipt text');
  assert.equal(directShare, 'https://wa.me/919988776655?text=Receipt%20text');

  const receipt = buildWhatsAppRentReceiptDraft({
    entry: {
      id: 'pay_1',
      unitId: 'u1',
      propertyId: 'p1',
      tenantName: 'Aarav Sharma',
      billingCycle: 'Oct 2026',
      date: '2026-10-03',
      entryType: 'Rent & Utility',
      rentAmount: 20000,
      utilityAmount: 1500,
      totalAmount: 21500,
      mode: 'UPI',
      referenceId: 'UTR123456',
      status: 'paid',
      notes: '',
    },
    unit: {
      id: 'u1',
      propertyId: 'p1',
      unitCode: 'A-204',
      title: '2BHK Flat',
      monthlyRent: 20000,
      monthlyMaintenance: 0,
      utilityPending: 0,
      meterNumber: 'M-101',
      securityDeposit: 80000,
      dueDayOfMonth: 5,
      status: 'paid',
      tenantId: 't1',
    },
    property: {
      id: 'p1',
      name: 'Skyline Residency',
      locality: 'Indiranagar',
      city: 'Bengaluru',
      address: '100 Feet Road, Indiranagar',
      imageUrl: '',
      propertyType: 'Residential',
    },
    landlordProfile: {
      name: 'Deepesh Ramawat',
      pan: 'ABCDE1234F',
      upiId: 'deepesh@okaxis',
    },
  });

  assert.ok(receipt.includes('*RENT RECEIPT — Oct 2026*'));
  assert.ok(receipt.includes('UTR123456'));
  assert.ok(receipt.includes('₹20,000'));
  assert.ok(receipt.includes('₹1,500'));
  assert.ok(receipt.includes('*Total Paid: ₹21,500*'));
  assert.ok(receipt.includes('Landlord PAN: ABCDE1234F'));
});

test('Indian Financial Year boundaries (Mar 31 vs Apr 1) and Apr-Mar months sequence', () => {
  assert.equal(getIndianFinancialYearStartYear('2026-03-31'), 2025);
  assert.equal(getIndianFinancialYearStartYear('2026-04-01'), 2026);
  assert.equal(formatFinancialYearLabel(2026), 'FY 2026-27');
  assert.equal(formatAssessmentYearLabel(2026), 'AY 2027-28');

  const months = getFinancialYearMonths(2026);
  assert.equal(months.length, 12);
  assert.equal(months[0], '2026-04');
  assert.equal(months[11], '2027-03');
});

test('buildAnnualTaxReport aggregates Apr-Mar cashflow, handles reversals, separates deposits, and exports safe CSV & PDF', () => {
  const properties: Property[] = [
    {
      id: 'p1',
      name: '=HYPERLINK("bad") Villa',
      locality: 'Koramangala',
      city: 'Bengaluru',
      address: '4th Block',
      imageUrl: '',
      propertyType: 'Residential',
    },
    {
      id: 'p2',
      name: 'Metro Plaza',
      locality: 'Andheri',
      city: 'Mumbai',
      address: 'Link Road',
      imageUrl: '',
      propertyType: 'Commercial',
    },
  ];
  const units: Unit[] = [
    {
      id: 'u1',
      propertyId: 'p1',
      unitCode: '101',
      title: '2BHK',
      monthlyRent: 25000,
      monthlyMaintenance: 0,
      utilityPending: 0,
      meterNumber: 'M-101',
      securityDeposit: 100000,
      dueDayOfMonth: 5,
      status: 'paid',
      tenantId: 't1',
    },
    {
      id: 'u2',
      propertyId: 'p2',
      unitCode: 'S-1',
      title: 'Shop 1',
      monthlyRent: 40000,
      monthlyMaintenance: 0,
      utilityPending: 0,
      meterNumber: 'M-201',
      securityDeposit: 150000,
      dueDayOfMonth: 5,
      status: 'paid',
      tenantId: 't2',
    },
  ];
  const tenants: Tenant[] = [
    {
      id: 't1',
      unitId: 'u1',
      name: 'Riya Patel',
      phone: '9876543210',
      email: 'riya@example.com',
      panNumber: 'ABCDE1111A',
      occupation: 'Engineer',
      leaseStart: '2025-04-01',
      leaseEnd: '2027-03-31',
      escalationPercent: 5,
    },
    {
      id: 't2',
      unitId: 'u2',
      name: 'Karan Mehta',
      phone: '9876543211',
      email: 'karan@example.com',
      panNumber: 'ABCDE2222B',
      occupation: 'Business',
      leaseStart: '2025-04-01',
      leaseEnd: '2027-03-31',
      escalationPercent: 5,
    },
  ];
  const ledger: LedgerEntry[] = [
    // Outside FY 2026-27 (Mar 2026 belongs to FY 2025-26)
    {
      id: 'p_prev_fy',
      unitId: 'u1',
      propertyId: 'p1',
      tenantName: 'Riya Patel',
      billingCycle: 'Mar 2026',
      date: '2026-03-31',
      entryType: 'Rent & Utility',
      rentAmount: 25000,
      utilityAmount: 0,
      totalAmount: 25000,
      mode: 'UPI',
      referenceId: 'PREV1',
      status: 'paid',
      notes: '',
      entryKind: 'payment',
      receiptStatus: 'posted',
    },
    // Inside FY 2026-27: Apr 2026 payment
    {
      id: 'p_apr',
      unitId: 'u1',
      propertyId: 'p1',
      tenantName: 'Riya Patel',
      billingCycle: 'Apr 2026',
      date: '2026-04-02',
      entryType: 'Rent & Utility',
      rentAmount: 25000,
      utilityAmount: 1000,
      totalAmount: 26000,
      mode: 'UPI',
      referenceId: 'APR1',
      status: 'paid',
      notes: '',
      entryKind: 'payment',
      receiptStatus: 'posted',
    },
    // Inside FY 2026-27: Same-FY reversed payment + reversal entry (must net to 0)
    {
      id: 'p_wrong',
      unitId: 'u1',
      propertyId: 'p1',
      tenantName: 'Riya Patel',
      billingCycle: 'May 2026',
      date: '2026-05-02',
      entryType: 'Rent & Utility',
      rentAmount: 25000,
      utilityAmount: 0,
      totalAmount: 25000,
      mode: 'UPI',
      referenceId: 'WRONG',
      status: 'paid',
      notes: '',
      entryKind: 'payment',
      receiptStatus: 'reversed',
    },
    {
      id: 'rev_wrong',
      unitId: 'u1',
      propertyId: 'p1',
      tenantName: 'Riya Patel',
      billingCycle: 'May 2026',
      date: '2026-05-03',
      entryType: 'Rent & Utility',
      rentAmount: -25000,
      utilityAmount: 0,
      totalAmount: -25000,
      mode: 'UPI',
      referenceId: 'REV-WRONG',
      status: 'paid',
      notes: 'Duplicate',
      entryKind: 'reversal',
      reversesId: 'p_wrong',
    },
    // Inside FY 2026-27: Mar 2027 payment on property 2
    {
      id: 'p_mar_next',
      unitId: 'u2',
      propertyId: 'p2',
      tenantName: 'Karan Mehta',
      billingCycle: 'Mar 2027',
      date: '2027-03-15',
      entryType: 'Advance Rent',
      rentAmount: 40000,
      utilityAmount: 0,
      totalAmount: 40000,
      mode: 'Bank Transfer',
      referenceId: 'NEFT77',
      status: 'paid',
      notes: '',
      entryKind: 'payment',
      receiptStatus: 'posted',
    },
    // Inside FY 2026-27: Expense on property 1
    {
      id: 'exp_1',
      unitId: 'u1',
      propertyId: 'p1',
      tenantName: 'ABC Plumbing',
      billingCycle: 'Jun 2026',
      date: '2026-06-10',
      entryType: 'Maintenance Expense',
      vendorCategory: 'Plumbing',
      rentAmount: 0,
      utilityAmount: 4500,
      totalAmount: 4500,
      mode: 'UPI',
      referenceId: 'EXP1',
      status: 'paid',
      notes: 'Pipe fix',
      entryKind: 'expense',
    },
  ];
  const landlordProfile: LandlordProfile = {
    name: 'Deepesh Ramawat',
    pan: 'ABCDE1234F',
    upiId: 'deepesh@okaxis',
  };

  const report = buildAnnualTaxReport({
    fyStartYear: 2026,
    properties,
    units,
    tenants,
    ledger,
    landlordProfile,
    generatedOnIso: '2027-04-02',
  });

  assert.equal(report.fyLabel, 'FY 2026-27');
  assert.equal(report.ayLabel, 'AY 2027-28');
  assert.equal(report.summary.grossRentCollected, 65000);
  assert.equal(report.summary.utilityRecovered, 1000);
  assert.equal(report.summary.totalCashCollected, 66000);
  assert.equal(report.summary.totalOperatingExpenses, 4500);
  assert.equal(report.summary.netRentalIncome, 61500);
  assert.equal(report.summary.indicativeStdDeduction30Pct, 19500);
  assert.equal(report.summary.securityDepositsHeld, 250000);
  assert.equal(report.summary.receiptCount, 2);
  assert.equal(report.summary.expenseCount, 1);
  assert.equal(report.monthlyBreakdown.length, 12);
  assert.equal(report.monthlyBreakdown[0].totalCollected, 26000); // Apr 2026
  assert.equal(report.monthlyBreakdown[2].operatingExpenses, 4500); // Jun 2026
  assert.equal(report.monthlyBreakdown[11].totalCollected, 40000); // Mar 2027

  // Property-scoped report
  const scoped = buildAnnualTaxReport({
    fyStartYear: 2026,
    propertyId: 'p1',
    properties,
    units,
    tenants,
    ledger,
    landlordProfile,
    generatedOnIso: '2027-04-02',
  });
  assert.equal(scoped.summary.totalCashCollected, 26000);
  assert.equal(scoped.summary.totalOperatingExpenses, 4500);
  assert.equal(scoped.summary.securityDepositsHeld, 100000);

  // CSV formula neutralization check
  const csv = buildAnnualTaxReportCsv(report);
  assert.ok(csv.includes('FY 2026-27'));
  assert.ok(csv.includes('AY 2027-28'));
  assert.ok(csv.includes("'=HYPERLINK(\"\"bad\"\") Villa"));

  // PDF generation check
  const pdfDoc = buildAnnualTaxReportPdfDoc(report);
  const pdfText = pdfDoc.output();
  assert.ok(pdfText.startsWith('%PDF-'));
});
