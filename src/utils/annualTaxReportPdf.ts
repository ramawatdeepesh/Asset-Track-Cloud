import { jsPDF } from 'jspdf';
import type { AnnualTaxReport } from '../domain/annualTaxReport.ts';
import { formatIndianDate } from './formatters.ts';
import { sanitizeCsvCell } from './monthlyReportPdf.ts';
import { saveOrShareExportFile } from './mobileDownload.ts';

function formatPdfInr(amount: number): string {
  const sign = amount < 0 ? '-' : '';
  return `${sign}Rs. ${new Intl.NumberFormat('en-IN', {
    maximumFractionDigits: 0,
  }).format(Math.abs(Math.round(amount)))}`;
}

function slugifyScope(label: string): string {
  const cleaned = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return cleaned || 'all-properties';
}

export function buildAnnualTaxReportFileBase(report: AnnualTaxReport): string {
  const fyCompact = report.fyLabel.replace(/\s+/g, '');
  const scopeSlug =
    report.scopePropertyId === 'all' ? 'all-properties' : slugifyScope(report.scopeLabel);
  return `AssetTrack-${fyCompact}-CA-Tax-Export-${scopeSlug}`;
}

/**
 * Generates an Excel / Tally / CA-ready multi-section CSV for the Indian Financial Year (Apr-Mar).
 * All cells are protected against spreadsheet formula injection via `sanitizeCsvCell`.
 */
export function buildAnnualTaxReportCsv(report: AnnualTaxReport): string {
  const lines: string[] = [];
  const pushRow = (cells: Array<string | number | null | undefined>) => {
    lines.push(cells.map((c) => sanitizeCsvCell(c)).join(','));
  };

  pushRow(['ASSET TRACK CLOUD — ANNUAL FINANCIAL YEAR CA / TAX STATEMENT']);
  pushRow(['Financial Year', report.fyLabel, 'Assessment Year', report.ayLabel]);
  pushRow(['Period', report.periodLabel, 'Scope', report.scopeLabel]);
  pushRow([
    'Landlord / Assessee',
    report.landlordProfile.name || 'Property Owner',
    'PAN',
    report.landlordProfile.pan?.trim().toUpperCase() || 'Not Supplied',
  ]);
  pushRow(['Generated On', report.generatedOnIso]);
  lines.push('');

  // Section 1: Executive Summary
  pushRow(['SECTION 1: EXECUTIVE INCOME & EXPENSE SUMMARY (INR)']);
  pushRow(['Metric', 'Amount (INR)', 'Notes']);
  pushRow(['Gross Rent Collected (Incl. Advance Rent)', report.summary.grossRentCollected, 'Cash basis in FY']);
  pushRow(['Utilities / Maintenance Recovered', report.summary.utilityRecovered, 'Tenant reimbursements']);
  if (report.summary.gstCollected > 0) {
    pushRow(['GST Collected', report.summary.gstCollected, 'Where applicable']);
  }
  if (report.summary.crossPeriodReversalAdjustment !== 0) {
    pushRow([
      'Prior-FY Reversal Adjustments',
      report.summary.crossPeriodReversalAdjustment,
      'Reversals posted during this FY',
    ]);
  }
  pushRow(['Total Cash Collected', report.summary.totalCashCollected, `${report.summary.receiptCount} receipts`]);
  pushRow(['Maintenance & Repair Expenses', report.summary.maintenanceExpenses, '']);
  pushRow(['Utility Bill Expenses', report.summary.utilityExpenses, '']);
  pushRow(['Total Operating Expenses', report.summary.totalOperatingExpenses, `${report.summary.expenseCount} vouchers`]);
  pushRow(['Net Rental Cashflow (Collected - Expenses)', report.summary.netRentalIncome, '']);
  pushRow([
    'Indicative Sec. 24(a) 30% Standard Deduction Ref.',
    report.summary.indicativeStdDeduction30Pct,
    '30% of Gross Rent Collected (for CA review; not tax advice)',
  ]);
  pushRow([
    'Refundable Security Deposits Held (Non-Income Liability)',
    report.summary.securityDepositsHeld,
    'Excluded from rental income',
  ]);
  lines.push('');

  // Section 2: Property-Wise Breakdown
  pushRow(['SECTION 2: PROPERTY-WISE FY SUMMARY (INR)']);
  pushRow([
    'Property',
    'City',
    'Units',
    'Rent Collected',
    'Utilities Recovered',
    'Total Collected',
    'Operating Expenses',
    'Net Rental Income',
    'Security Deposits Held (Liability)',
    'Receipts',
    'Expenses',
  ]);
  for (const row of report.propertyBreakdown) {
    pushRow([
      row.propertyName,
      row.city,
      row.unitCount,
      row.rentCollected,
      row.utilityRecovered,
      row.totalCollected,
      row.operatingExpenses,
      row.netRentalIncome,
      row.securityDepositsHeld,
      row.receiptCount,
      row.expenseCount,
    ]);
  }
  lines.push('');

  // Section 3: Month-by-Month Apr–Mar Cashflow
  pushRow(['SECTION 3: MONTH-BY-MONTH CASHFLOW (APR - MAR)']);
  pushRow([
    'Month',
    'Rent Collected',
    'Utilities Recovered',
    'Total Collected',
    'Operating Expenses',
    'Net Cashflow',
    'Receipts',
    'Expenses',
  ]);
  for (const m of report.monthlyBreakdown) {
    pushRow([
      m.monthLabel,
      m.rentCollected,
      m.utilityRecovered,
      m.totalCollected,
      m.operatingExpenses,
      m.netCashflow,
      m.receiptCount,
      m.expenseCount,
    ]);
  }
  lines.push('');

  // Section 4: Expense Category Breakdown
  pushRow(['SECTION 4: EXPENSE CATEGORY BREAKDOWN']);
  pushRow(['Category', 'Voucher Count', 'Amount (INR)']);
  if (report.expenseCategories.length === 0) {
    pushRow(['No operating expenses recorded in this FY', 0, 0]);
  } else {
    for (const cat of report.expenseCategories) {
      pushRow([cat.category, cat.count, cat.totalAmount]);
    }
  }
  lines.push('');

  // Section 5: Complete FY Transaction Register
  pushRow(['SECTION 5: FULL FY TRANSACTION REGISTER']);
  pushRow([
    'Date',
    'Month',
    'Property',
    'Unit',
    'Tenant / Vendor',
    'Type',
    'Category',
    'Mode',
    'Reference ID',
    'Signed Amount (INR)',
    'Notes',
  ]);
  for (const tx of report.transactions) {
    pushRow([
      tx.date,
      tx.fyMonthLabel,
      tx.propertyName,
      tx.unitCode,
      tx.counterparty,
      tx.entryType,
      tx.category,
      tx.mode,
      tx.referenceId,
      tx.signedAmount,
      tx.notes,
    ]);
  }

  return lines.join('\r\n');
}

/**
 * Generates an A4 CA / Tax Summary PDF for the Indian Financial Year (Apr–Mar).
 */
export function buildAnnualTaxReportPdfDoc(report: AnnualTaxReport): jsPDF {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const marginX = 14;
  const contentW = pageW - marginX * 2;
  let y = 16;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > pageH - 18) {
      doc.addPage();
      y = 16;
    }
  };

  const drawSectionHeader = (title: string) => {
    ensureSpace(14);
    doc.setFillColor(241, 245, 249);
    doc.rect(marginX, y, contentW, 7.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    doc.text(title, marginX + 3, y + 5.2);
    y += 10.5;
  };

  // Top Header Banner
  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, pageW, 30, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(255, 255, 255);
  doc.text(`ANNUAL RENTAL INCOME & TAX SUMMARY (${report.fyLabel})`, marginX, 12);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(203, 213, 225);
  doc.text(
    `${report.periodLabel}  |  ${report.ayLabel}  |  Scope: ${report.scopeLabel}`,
    marginX,
    18.5
  );
  const landlordLine = [
    `Assessee: ${report.landlordProfile.name || 'Property Owner'}`,
    report.landlordProfile.pan?.trim()
      ? `PAN: ${report.landlordProfile.pan.trim().toUpperCase()}`
      : null,
    `Generated: ${formatIndianDate(report.generatedOnIso)}`,
  ]
    .filter(Boolean)
    .join('   |   ');
  doc.text(landlordLine, marginX, 24.5);

  y = 37;

  // 4 Executive KPI Cards
  const cardW = (contentW - 9) / 4;
  const kpis = [
    {
      label: 'TOTAL COLLECTED',
      value: formatPdfInr(report.summary.totalCashCollected),
      sub: `${report.summary.receiptCount} receipts`,
      accent: [5, 150, 105] as [number, number, number],
    },
    {
      label: 'EXPENSES',
      value: formatPdfInr(report.summary.totalOperatingExpenses),
      sub: `${report.summary.expenseCount} vouchers`,
      accent: [220, 38, 38] as [number, number, number],
    },
    {
      label: 'NET RENTAL INCOME',
      value: formatPdfInr(report.summary.netRentalIncome),
      sub: 'Cash basis',
      accent: [29, 78, 216] as [number, number, number],
    },
    {
      label: 'DEPOSITS HELD',
      value: formatPdfInr(report.summary.securityDepositsHeld),
      sub: 'Liability (non-income)',
      accent: [71, 85, 105] as [number, number, number],
    },
  ];

  kpis.forEach((kpi, idx) => {
    const x = marginX + idx * (cardW + 3);
    doc.setDrawColor(226, 232, 240);
    doc.setFillColor(248, 250, 252);
    doc.roundedRect(x, y, cardW, 20, 2, 2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.8);
    doc.setTextColor(100, 116, 139);
    doc.text(kpi.label, x + 2.5, y + 5.2);

    doc.setFontSize(10.5);
    doc.setTextColor(kpi.accent[0], kpi.accent[1], kpi.accent[2]);
    doc.text(kpi.value, x + 2.5, y + 12.2);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(100, 116, 139);
    doc.text(kpi.sub, x + 2.5, y + 17.2);
  });

  y += 24;

  // Indicative Sec 24(a) CA Reference Banner
  doc.setDrawColor(191, 219, 254);
  doc.setFillColor(239, 246, 255);
  doc.roundedRect(marginX, y, contentW, 11, 2, 2, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(30, 58, 138);
  doc.text(
    `CA Reference — Sec. 24(a) 30% Standard Deduction (on Gross Rent ${formatPdfInr(report.summary.grossRentCollected)}): ${formatPdfInr(report.summary.indicativeStdDeduction30Pct)}`,
    marginX + 3,
    y + 4.8
  );
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.2);
  doc.setTextColor(51, 65, 85);
  doc.text(
    'Note: Refundable security deposits are excluded from income. Indicative figures for Chartered Accountant review; not tax advice.',
    marginX + 3,
    y + 9
  );
  y += 16;

  // Section 1: Property-Wise FY Summary
  drawSectionHeader('1. PROPERTY-WISE FINANCIAL YEAR SUMMARY');

  const propCols = [
    { label: 'Property', x: marginX + 2, align: 'left' as const },
    { label: 'Units', x: marginX + 64, align: 'right' as const },
    { label: 'Collected', x: marginX + 94, align: 'right' as const },
    { label: 'Expenses', x: marginX + 123, align: 'right' as const },
    { label: 'Net Income', x: marginX + 153, align: 'right' as const },
    { label: 'Deposits', x: marginX + contentW - 2, align: 'right' as const },
  ];

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  for (const col of propCols) {
    doc.text(col.label, col.x, y, { align: col.align });
  }
  y += 2;
  doc.setDrawColor(203, 213, 225);
  doc.line(marginX, y, marginX + contentW, y);
  y += 4.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  for (const row of report.propertyBreakdown) {
    ensureSpace(7);
    doc.setTextColor(15, 23, 42);
    const propLabel = `${row.propertyName}${row.city ? ` (${row.city})` : ''}`.slice(0, 32);
    doc.text(propLabel, propCols[0].x, y);
    doc.text(String(row.unitCount), propCols[1].x, y, { align: 'right' });
    doc.text(formatPdfInr(row.totalCollected), propCols[2].x, y, { align: 'right' });
    doc.text(formatPdfInr(row.operatingExpenses), propCols[3].x, y, { align: 'right' });
    doc.setFont('helvetica', 'bold');
    doc.text(formatPdfInr(row.netRentalIncome), propCols[4].x, y, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(71, 85, 105);
    doc.text(formatPdfInr(row.securityDepositsHeld), propCols[5].x, y, { align: 'right' });
    y += 5.5;
  }

  y += 3;

  // Section 2: Month-by-Month Apr–Mar Summary
  drawSectionHeader('2. MONTH-BY-MONTH CASHFLOW (APR – MAR)');

  const mCols = [
    { label: 'Month', x: marginX + 2, align: 'left' as const },
    { label: 'Rent', x: marginX + 58, align: 'right' as const },
    { label: 'Utilities', x: marginX + 86, align: 'right' as const },
    { label: 'Collected', x: marginX + 116, align: 'right' as const },
    { label: 'Expenses', x: marginX + 146, align: 'right' as const },
    { label: 'Net Cashflow', x: marginX + contentW - 2, align: 'right' as const },
  ];

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  for (const col of mCols) {
    doc.text(col.label, col.x, y, { align: col.align });
  }
  y += 2;
  doc.setDrawColor(203, 213, 225);
  doc.line(marginX, y, marginX + contentW, y);
  y += 4.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  for (const m of report.monthlyBreakdown) {
    ensureSpace(6);
    doc.setTextColor(15, 23, 42);
    doc.text(m.monthLabel, mCols[0].x, y);
    doc.text(formatPdfInr(m.rentCollected), mCols[1].x, y, { align: 'right' });
    doc.text(formatPdfInr(m.utilityRecovered), mCols[2].x, y, { align: 'right' });
    doc.text(formatPdfInr(m.totalCollected), mCols[3].x, y, { align: 'right' });
    doc.setTextColor(185, 28, 28);
    doc.text(formatPdfInr(m.operatingExpenses), mCols[4].x, y, { align: 'right' });
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(m.netCashflow >= 0 ? 5 : 185, m.netCashflow >= 0 ? 150 : 28, m.netCashflow >= 0 ? 105 : 28);
    doc.text(formatPdfInr(m.netCashflow), mCols[5].x, y, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    y += 5.2;
  }

  // Totals row
  doc.setDrawColor(148, 163, 184);
  doc.line(marginX, y - 2, marginX + contentW, y - 2);
  y += 2;
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text('FY TOTAL', mCols[0].x, y);
  doc.text(formatPdfInr(report.summary.grossRentCollected), mCols[1].x, y, { align: 'right' });
  doc.text(formatPdfInr(report.summary.utilityRecovered), mCols[2].x, y, { align: 'right' });
  doc.text(formatPdfInr(report.summary.totalCashCollected), mCols[3].x, y, { align: 'right' });
  doc.text(formatPdfInr(report.summary.totalOperatingExpenses), mCols[4].x, y, { align: 'right' });
  doc.text(formatPdfInr(report.summary.netRentalIncome), mCols[5].x, y, { align: 'right' });
  y += 8;

  // Section 3: Expense Category Rollup
  if (report.expenseCategories.length > 0) {
    drawSectionHeader('3. OPERATING EXPENSE BREAKDOWN BY CATEGORY');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    for (const cat of report.expenseCategories) {
      ensureSpace(6);
      doc.setTextColor(15, 23, 42);
      doc.text(`${cat.category} (${cat.count} ${cat.count === 1 ? 'voucher' : 'vouchers'})`, marginX + 2, y);
      doc.setFont('helvetica', 'bold');
      doc.text(formatPdfInr(cat.totalAmount), marginX + contentW - 2, y, { align: 'right' });
      doc.setFont('helvetica', 'normal');
      y += 5.2;
    }
    y += 4;
  }

  // Section 4: Chronological FY Transaction Register
  drawSectionHeader(
    `${report.expenseCategories.length > 0 ? '4' : '3'}. FY TRANSACTION REGISTER (${report.transactions.length} ENTRIES)`
  );

  const txCols = [
    { label: 'Date', x: marginX + 2, align: 'left' as const },
    { label: 'Property / Unit', x: marginX + 24, align: 'left' as const },
    { label: 'Party & Type', x: marginX + 74, align: 'left' as const },
    { label: 'Mode / Ref', x: marginX + 126, align: 'left' as const },
    { label: 'Amount', x: marginX + contentW - 2, align: 'right' as const },
  ];

  const drawTxHeader = () => {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.2);
    doc.setTextColor(71, 85, 105);
    for (const col of txCols) {
      doc.text(col.label, col.x, y, { align: col.align });
    }
    y += 1.8;
    doc.setDrawColor(203, 213, 225);
    doc.line(marginX, y, marginX + contentW, y);
    y += 4.2;
  };

  if (report.transactions.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text('No settled rent receipts or operating expenses recorded in this Financial Year.', marginX + 2, y);
  } else {
    drawTxHeader();
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.4);
    for (const tx of report.transactions) {
      if (y > pageH - 18) {
        doc.addPage();
        y = 16;
        drawTxHeader();
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.4);
      }
      doc.setTextColor(15, 23, 42);
      doc.text(formatIndianDate(tx.date), txCols[0].x, y);
      doc.text(`${tx.propertyName} · ${tx.unitCode}`.slice(0, 26), txCols[1].x, y);
      doc.text(`${tx.counterparty} (${tx.entryType})`.slice(0, 27), txCols[2].x, y);
      doc.setTextColor(71, 85, 105);
      doc.text(`${tx.mode} · ${tx.referenceId}`.slice(0, 20), txCols[3].x, y);
      doc.setFont('helvetica', 'bold');
      if (tx.signedAmount < 0) {
        doc.setTextColor(185, 28, 28);
      } else {
        doc.setTextColor(5, 150, 105);
      }
      doc.text(formatPdfInr(tx.signedAmount), txCols[4].x, y, { align: 'right' });
      doc.setFont('helvetica', 'normal');
      y += 5;
    }
  }

  // Page Numbers Footer
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(148, 163, 184);
    doc.text(
      `Asset Track Cloud · ${report.fyLabel} (${report.ayLabel}) CA / Tax Export`,
      marginX,
      pageH - 8
    );
    doc.text(`Page ${p} of ${totalPages}`, pageW - marginX, pageH - 8, { align: 'right' });
  }

  return doc;
}

export async function generateAnnualTaxReportPdf(report: AnnualTaxReport): Promise<string> {
  const doc = buildAnnualTaxReportPdfDoc(report);
  const fileName = `${buildAnnualTaxReportFileBase(report)}.pdf`;
  const blob = doc.output('blob');
  await saveOrShareExportFile({
    content: blob,
    fileName,
    mimeType: 'application/pdf',
  });
  return fileName;
}

export async function exportAnnualTaxReportCsv(report: AnnualTaxReport): Promise<string> {
  const csv = buildAnnualTaxReportCsv(report);
  const fileName = `${buildAnnualTaxReportFileBase(report)}.csv`;
  await saveOrShareExportFile({
    content: csv,
    fileName,
    mimeType: 'text/csv;charset=utf-8;',
  });
  return fileName;
}
