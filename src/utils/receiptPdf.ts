import { jsPDF } from 'jspdf';
import { LandlordProfile, LedgerEntry, Property, Tenant, Unit } from '../types/assetTrack';
import { formatIndianComma, formatIndianDate, formatIndianPhone } from './formatters';
import { entryHasGst, getEntryGstAmount, getEntryWithoutGstAmount } from './gst';
import { saveOrShareExportFile } from './mobileDownload';

const DEFAULT_LANDLORD_PROFILE: LandlordProfile = {
  name: 'Property Owner',
  upiId: '',
};

const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];

const TENS = [
  '',
  '',
  'Twenty',
  'Thirty',
  'Forty',
  'Fifty',
  'Sixty',
  'Seventy',
  'Eighty',
  'Ninety',
];

function twoDigitsToWords(n: number): string {
  if (n === 0) return '';
  if (n < 20) return ONES[n];
  const ten = Math.floor(n / 10);
  const one = n % 10;
  return one > 0 ? `${TENS[ten]}-${ONES[one]}` : TENS[ten];
}

function threeDigitsToWords(n: number): string {
  const hundred = Math.floor(n / 100);
  const rest = n % 100;
  const parts: string[] = [];
  if (hundred > 0) parts.push(`${ONES[hundred]} Hundred`);
  if (rest > 0) parts.push(twoDigitsToWords(rest));
  return parts.join(' ');
}

function indianNumberCoreWords(n: number): string {
  if (n <= 0) return '';
  const crore = Math.floor(n / 10000000);
  const lakh = Math.floor((n % 10000000) / 100000);
  const thousand = Math.floor((n % 100000) / 1000);
  const remainder = n % 1000;

  const parts: string[] = [];
  if (crore > 0) parts.push(`${indianNumberCoreWords(crore)} Crore`);
  if (lakh > 0) parts.push(`${twoDigitsToWords(lakh)} Lakh`);
  if (thousand > 0) parts.push(`${twoDigitsToWords(thousand)} Thousand`);
  if (remainder > 0) parts.push(threeDigitsToWords(remainder));

  return parts.join(' ');
}

/**
 * Converts an integer INR amount into Indian numbering words (Lakhs / Crores),
 * supporting arbitrarily large amounts (>= 100 Crore) via recursive crore grouping.
 */
export function numberToIndianWords(amount: number): string {
  if (!Number.isFinite(amount)) return 'Rupees Zero Only';
  const rounded = Math.round(Math.abs(amount));
  if (rounded === 0) return 'Rupees Zero Only';
  const words = indianNumberCoreWords(rounded);
  return amount < 0 ? `Minus Rupees ${words} Only` : `Rupees ${words} Only`;
}

function formatPdfCurrency(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  const formatted = formatIndianComma(Math.abs(safe)) || '0';
  return safe < 0 ? `-Rs. ${formatted}` : `Rs. ${formatted}`;
}

export interface ReceiptPdfPayload {
  entry: LedgerEntry;
  unit: Unit | null;
  property: Property | null;
  tenant: Tenant | null;
  landlordProfile?: LandlordProfile;
}

/**
 * Builds the formatted A4 HRA Rent Receipt / Voided Receipt / Reversal Note PDF document.
 */
export function buildRentReceiptPdfDoc({
  entry,
  unit,
  property,
  tenant,
  landlordProfile = DEFAULT_LANDLORD_PROFILE,
}: ReceiptPdfPayload): jsPDF {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const isReversalEntry = entry.entryKind === 'reversal';
  const isExpenseEntry =
    entry.entryKind === 'expense' ||
    entry.entryType === 'Maintenance Expense' ||
    entry.entryType === 'Utility Bill';
  const isVoidedReceipt = !isReversalEntry && !isExpenseEntry && entry.receiptStatus === 'reversed';
  const isVoidOrReversal = isReversalEntry || isVoidedReceipt;

  const pageWidth = doc.internal.pageSize.getWidth(); // 210mm
  const margin = 16;
  const contentWidth = pageWidth - margin * 2;
  let y = 18;

  // Top Accent Bar (Red for voided/reversal, Slate for Expense Voucher, Royal Indigo for HRA receipt)
  if (isVoidOrReversal) {
    doc.setFillColor(185, 28, 28); // #B91C1C
  } else if (isExpenseEntry) {
    doc.setFillColor(51, 65, 85); // #334155
  } else {
    doc.setFillColor(29, 78, 216); // #1D4ED8
  }
  doc.rect(0, 0, pageWidth, 4, 'F');

  // Header Brand & Document Title
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(15, 23, 42); // #0F172A
  doc.text('ASSET TRACK', margin, y);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  if (isVoidOrReversal) {
    doc.setTextColor(185, 28, 28);
    doc.text(
      isReversalEntry ? 'PAYMENT REVERSAL NOTE' : 'VOIDED RENT RECEIPT',
      pageWidth - margin,
      y,
      { align: 'right' }
    );
  } else if (isExpenseEntry) {
    doc.setTextColor(51, 65, 85);
    doc.text('EXPENSE VOUCHER', pageWidth - margin, y, { align: 'right' });
  } else {
    doc.setTextColor(29, 78, 216); // #1D4ED8
    doc.text('RENT RECEIPT & INVOICE', pageWidth - margin, y, { align: 'right' });
  }

  y += 6;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(71, 85, 105); // #475569
  doc.text('Property & Rental Portfolio Ledger', margin, y);
  if (isVoidOrReversal) {
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(185, 28, 28);
    doc.text('VOIDED / NOT VALID FOR SECTION 10(13A) HRA CLAIMS', pageWidth - margin, y, {
      align: 'right',
    });
  } else if (isExpenseEntry) {
    doc.text('Property Maintenance & Utility Expense Record (Non-HRA)', pageWidth - margin, y, {
      align: 'right',
    });
  } else {
    doc.text('Section 10(13A) HRA Compliant Document', pageWidth - margin, y, {
      align: 'right',
    });
  }

  y += 7;
  doc.setDrawColor(226, 232, 240); // #E2E8F0
  doc.setLineWidth(0.3);
  doc.line(margin, y, pageWidth - margin, y);

  // Receipt Metadata Strip
  y += 8;
  doc.setFillColor(248, 249, 251); // #F8F9FB
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(margin, y, contentWidth, 20, 2, 2, 'FD');

  const statusLabel = isReversalEntry
    ? 'REVERSAL ENTRY'
    : isVoidedReceipt
      ? 'REVERSED / VOID'
      : entry.status === 'paid'
        ? 'PAID / SETTLED'
        : entry.status.toUpperCase();

  const metaCols = [
    { label: 'RECEIPT / UTR REF', value: entry.referenceId || entry.id },
    { label: 'SETTLEMENT DATE', value: formatIndianDate(entry.date) },
    { label: 'BILLING CYCLE', value: entry.billingCycle },
    { label: 'PAYMENT STATUS', value: statusLabel },
  ];
  const colW = contentWidth / 4;
  metaCols.forEach((col, i) => {
    const cx = margin + 4 + i * colW;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(col.label, cx, y + 7);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    if (i === 3 && isVoidOrReversal) {
      doc.setTextColor(185, 28, 28); // #B91C1C
    } else if (i === 3 && entry.status === 'paid') {
      doc.setTextColor(6, 95, 70); // #065F46
    } else {
      doc.setTextColor(15, 23, 42);
    }
    const clipped = doc.splitTextToSize(col.value, colW - 6)[0] ?? col.value;
    doc.text(clipped, cx, y + 14);
  });

  // Two-column Parties Section: Landlord (From) & Tenant (Received From)
  y += 28;
  const halfW = (contentWidth - 8) / 2;

  // Left: Landlord
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(100, 116, 139);
  doc.text(isExpenseEntry ? 'PAID BY (LANDLORD)' : 'ISSUED BY (LANDLORD)', margin, y);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text(landlordProfile.name, margin, y + 6);

  let leftY = y + 12;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(71, 85, 105);
  if (landlordProfile.gstLegalName && landlordProfile.gstLegalName.trim()) {
    doc.text(`Trade Name: ${landlordProfile.gstLegalName.trim()}`, margin, leftY);
    leftY += 5.5;
  }
  if (landlordProfile.gstin && landlordProfile.gstin.trim()) {
    doc.text(`Landlord GSTIN: ${landlordProfile.gstin.trim().toUpperCase()}`, margin, leftY);
    leftY += 5.5;
  }
  if (landlordProfile.pan && landlordProfile.pan.trim() && !isExpenseEntry) {
    doc.text(`Landlord PAN: ${landlordProfile.pan.trim().toUpperCase()}`, margin, leftY);
    leftY += 5.5;
  }
  if (landlordProfile.upiId) {
    doc.text(`UPI VPA: ${landlordProfile.upiId}`, margin, leftY);
    leftY += 5.5;
  }

  // Right: Tenant or Vendor/Payee
  const rightX = margin + halfW + 8;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(100, 116, 139);
  doc.text(isExpenseEntry ? 'PAID TO (VENDOR / PAYEE)' : 'RECEIVED FROM (TENANT)', rightX, y);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  const tenantTitleLines = doc.splitTextToSize(entry.tenantName, halfW);
  doc.text(tenantTitleLines, rightX, y + 6);

  let rightY = y + 6 + tenantTitleLines.length * 5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(71, 85, 105);
  if (isExpenseEntry) {
    const catLabel =
      entry.vendorCategory === 'Other' && entry.vendorCategoryComments
        ? `Other (${entry.vendorCategoryComments})`
        : entry.vendorCategory || entry.entryType;
    doc.text(`Category: ${catLabel}`, rightX, rightY + 1);
    rightY += 5.5;
  } else {
    if (tenant?.panNumber && tenant.panNumber !== 'RESTRICTED') {
      doc.text(`Tenant PAN: ${tenant.panNumber}`, rightX, rightY + 1);
      rightY += 5.5;
    }
    if (tenant?.phone) {
      doc.text(`Mobile: +91 ${formatIndianPhone(tenant.phone)}`, rightX, rightY + 1);
      rightY += 5.5;
    }
  }

  // Premises Address Box
  y = Math.max(leftY + 4, rightY + 6);
  doc.setFillColor(250, 248, 255); // #FAF8FF
  doc.setDrawColor(226, 232, 240);
  const addressText = `${unit?.title ?? 'Unit'}${
    property?.address ? ` — ${property.address}` : ''
  }`;
  const addressLines = doc.splitTextToSize(addressText, contentWidth - 10);
  const boxHeight = 12 + addressLines.length * 5;
  doc.roundedRect(margin, y, contentWidth, boxHeight, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text('DEMISED PREMISES ADDRESS', margin + 5, y + 6);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  doc.text(addressLines, margin + 5, y + 11.5);

  // Itemized Invoice Table
  y += boxHeight + 10;
  doc.setFillColor(15, 23, 42); // #0F172A header row
  doc.rect(margin, y, contentWidth, 9.5, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(255, 255, 255);
  doc.text('DESCRIPTION', margin + 4, y + 6.2);
  doc.text('PERIOD / METER', margin + 102, y + 6.2);
  doc.text('AMOUNT (INR)', pageWidth - margin - 4, y + 6.2, { align: 'right' });

  y += 9.5;
  const lineItems: { desc: string; meta: string; amount: number }[] = [];

  if (entry.rentAmount > 0) {
    lineItems.push({
      desc:
        entry.entryType === 'Advance Rent'
          ? `Advance Lease Rent (${unit?.unitCode ?? ''})`
          : `Monthly Residential / Studio Lease Rent (${unit?.unitCode ?? ''})`,
      meta: entry.billingCycle,
      amount: entry.rentAmount,
    });
  }

  if (entry.utilityAmount > 0) {
    const utilDesc =
      entry.entryType === 'Maintenance Expense'
        ? 'Society Maintenance & Upkeep Charges'
        : entry.entryType === 'Utility Bill'
        ? 'Electricity / Water Utility Bill'
        : 'Electricity & Utility Share';
    const utilMeta = unit?.meterNumber ? `Elec. Meter ${unit.meterNumber}` : entry.billingCycle;
    lineItems.push({
      desc: utilDesc,
      meta: utilMeta,
      amount: entry.utilityAmount,
    });
  }

  const hasGst = entryHasGst(entry);
  const entryGstAmount = getEntryGstAmount(entry);
  const entryWithoutGst = getEntryWithoutGstAmount(entry);
  const gstRateLabel = entry.gstRate ? `${entry.gstRate}%` : 'GST';

  if (lineItems.length === 0) {
    lineItems.push({
      desc: entry.entryType,
      meta: entry.billingCycle,
      amount: hasGst ? entryWithoutGst : entry.totalAmount,
    });
  }

  if (hasGst && entryGstAmount !== 0) {
    const halfRate = entry.gstRate ? entry.gstRate / 2 : 0;
    const cgstAmt = Math.round(entryGstAmount / 2);
    const sgstAmt = entryGstAmount - cgstAmt;
    lineItems.push({
      desc: 'Taxable Value (Without GST)',
      meta: 'Subtotal',
      amount: entryWithoutGst,
    });
    lineItems.push({
      desc: halfRate > 0 ? `CGST @ ${halfRate}%` : `CGST (${gstRateLabel})`,
      meta: 'Central GST',
      amount: cgstAmt,
    });
    lineItems.push({
      desc: halfRate > 0 ? `SGST @ ${halfRate}%` : `SGST (${gstRateLabel})`,
      meta: 'State GST',
      amount: sgstAmt,
    });
  }

  lineItems.forEach((item, idx) => {
    const rowH = 10.5;
    doc.setFillColor(idx % 2 === 0 ? 255 : 248, idx % 2 === 0 ? 255 : 249, idx % 2 === 0 ? 255 : 251);
    doc.setDrawColor(237, 242, 247);
    doc.rect(margin, y, contentWidth, rowH, 'FD');

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    doc.text(doc.splitTextToSize(item.desc, 92)[0] ?? item.desc, margin + 4, y + 6.8);

    doc.setTextColor(71, 85, 105);
    doc.text(item.meta, margin + 102, y + 6.8);

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.text(formatPdfCurrency(item.amount), pageWidth - margin - 4, y + 6.8, {
      align: 'right',
    });

    y += rowH;
  });

  // Total Settled / Voided Row
  if (isVoidOrReversal) {
    doc.setFillColor(254, 242, 242);
    doc.setDrawColor(254, 202, 202);
  } else {
    doc.setFillColor(239, 246, 255); // subtle royal tint
    doc.setDrawColor(191, 219, 254);
  }
  doc.rect(margin, y, contentWidth, 13, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(isVoidOrReversal ? 153 : 15, isVoidOrReversal ? 27 : 23, isVoidOrReversal ? 27 : 42);
  const totalLabel = isReversalEntry
    ? `REVERSED AMOUNT (${entry.mode})`
    : isVoidedReceipt
      ? `VOIDED RECEIPT AMOUNT (${entry.mode})`
      : isExpenseEntry
        ? `TOTAL EXPENSE PAID (${entry.mode})`
        : `TOTAL AMOUNT SETTLED (${entry.mode})`;
  doc.text(totalLabel, margin + 4, y + 8.3);

  doc.setFontSize(12.5);
  if (isVoidOrReversal) {
    doc.setTextColor(185, 28, 28);
  } else if (isExpenseEntry) {
    doc.setTextColor(51, 65, 85);
  } else {
    doc.setTextColor(29, 78, 216);
  }
  doc.text(formatPdfCurrency(entry.totalAmount), pageWidth - margin - 4, y + 8.5, {
    align: 'right',
  });

  // Amount in Words & Notes
  y += 19;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(100, 116, 139);
  doc.text('AMOUNT IN WORDS', margin, y);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(15, 23, 42);
  const wordsLines = doc.splitTextToSize(numberToIndianWords(entry.totalAmount), contentWidth);
  doc.text(wordsLines, margin, y + 5.5);
  y += 5.5 + wordsLines.length * 5;

  if (entry.notes) {
    y += 3;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text('REMARKS / NOTES', margin, y);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(71, 85, 105);
    const noteLines = doc.splitTextToSize(entry.notes, contentWidth);
    doc.text(noteLines, margin, y + 5);
    y += 5 + noteLines.length * 4.5;
  }

  // HRA Declaration / Void Notice / Expense Voucher Notice & Signatory Footer
  y += 14;
  doc.setDrawColor(226, 232, 240);
  doc.line(margin, y, pageWidth - margin, y);

  y += 7;
  doc.setFont('helvetica', isVoidOrReversal ? 'bold' : 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(isVoidOrReversal ? 153 : 71, isVoidOrReversal ? 27 : 85, isVoidOrReversal ? 27 : 105);
  const declaration = isVoidOrReversal
    ? 'VOID / REVERSAL AUDIT NOTICE: This payment entry was reversed in the Asset Track ledger. This document is provided strictly for audit history and is NOT valid for Income Tax HRA exemption claims under Section 10(13A) of the Income Tax Act, 1961.'
    : isExpenseEntry
      ? 'Expense Record Notice: This voucher records an operating, maintenance, or utility outlay for the property listed above. Provided for landlord bookkeeping and accounting records only (not a tenant HRA rent receipt).'
      : 'Declaration: This receipt confirms receipt of rent towards residential/commercial tenancy for the billing period noted above. Valid for Income Tax HRA exemption claims under Section 10(13A) of the Income Tax Act, 1961.';
  const declLines = doc.splitTextToSize(declaration, contentWidth - 58);
  doc.text(declLines, margin, y);

  // Authorized Signatory block on right
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text(landlordProfile.name || 'Authorized Signatory', pageWidth - margin, y + 4, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text('Authorized Landlord / Property Manager', pageWidth - margin, y + 9, {
    align: 'right',
  });

  // Bottom Page Footer
  doc.setFontSize(8);
  doc.setTextColor(148, 163, 184);
  doc.text(
    `Generated via Asset Track · ${isExpenseEntry ? 'Voucher' : 'Receipt'} ${entry.referenceId || entry.id} · ${formatIndianDate(entry.date)}`,
    pageWidth / 2,
    284,
    { align: 'center' }
  );

  return doc;
}

/**
 * Generates and saves/shares a formatted A4 HRA Rent Receipt / Expense Voucher PDF.
 */
export async function generateRentReceiptPdf(payload: ReceiptPdfPayload): Promise<string> {
  const doc = buildRentReceiptPdfDoc(payload);
  const safeRef = (payload.entry.referenceId || payload.entry.id).replace(/[^a-zA-Z0-9-_]/g, '-');
  const isExpense =
    payload.entry.entryKind === 'expense' ||
    payload.entry.entryType === 'Maintenance Expense' ||
    payload.entry.entryType === 'Utility Bill';
  const suffix =
    payload.entry.entryKind === 'reversal'
      ? '-REVERSAL'
      : payload.entry.receiptStatus === 'reversed'
        ? '-VOID'
        : '';
  const prefix = isExpense ? 'AssetTrack-Expense' : 'AssetTrack-Receipt';
  const fileName = `${prefix}-${safeRef}${suffix}.pdf`;
  const pdfBlob = doc.output('blob');
  await saveOrShareExportFile({
    content: pdfBlob,
    fileName,
    mimeType: 'application/pdf',
  });
  return fileName;
}
