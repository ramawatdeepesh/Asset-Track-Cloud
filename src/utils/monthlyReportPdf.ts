import { jsPDF } from 'jspdf';
import type { MonthlyBookkeepingReport } from '../domain/monthlyReport';
import { formatIndianComma, formatIndianDate } from './formatters';
import { saveOrShareExportFile } from './mobileDownload';

function pdfRupees(amount: number, options?: { showPlus?: boolean }): string {
  const abs = Math.abs(Math.round(amount));
  const formatted = abs === 0 ? '0' : formatIndianComma(abs);
  const sign = amount < 0 ? '-' : options?.showPlus && amount > 0 ? '+' : '';
  return `${sign}Rs. ${formatted}`;
}

export function sanitizeCsvCell(value: string | number | null | undefined): string {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '0';
  }
  const raw = String(value ?? '');
  const trimmedLeading = raw.replace(/^[\t\r\n ]+/, '');
  const needsFormulaNeutralize =
    /^[=+\-@\t\r]/.test(raw) || /^[=+\-@]/.test(trimmedLeading);
  const safe = needsFormulaNeutralize ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

const csvCell = sanitizeCsvCell;

function buildSafeReportBaseName(report: MonthlyBookkeepingReport): string {
  const slug =
    report.scopePropertyId === 'all'
      ? 'Portfolio'
      : report.scopeLabel
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 28) || 'Property';
  return `AssetTrack-Books-${report.monthIso}-${slug}`;
}

/**
 * Builds an accountant-friendly, multi-section CSV string for offline Excel / Tally / Sheets bookkeeping.
 */
export function buildMonthlyBookkeepingCsv(report: MonthlyBookkeepingReport): string {
  const lines: string[] = [];
  const pushRow = (cols: Array<string | number>) => {
    lines.push(cols.map(csvCell).join(','));
  };

  pushRow(['ASSET TRACK - MONTHLY OFFLINE BOOKKEEPING STATEMENT']);
  pushRow(['Portfolio / Landlord', report.portfolioName]);
  if (report.gstLegalName) {
    pushRow(['GST Registered Name', report.gstLegalName]);
  }
  if (report.gstin) {
    pushRow(['Landlord GSTIN', report.gstin]);
  }
  pushRow(['Statement Period', `${report.monthLabel} (${report.monthIso})`]);
  pushRow(['Scope', report.scopeLabel]);
  pushRow(['GST Filter', report.gstFilterLabel]);
  pushRow(['Prepared On', formatIndianDate(report.generatedDateIso)]);
  pushRow([]);

  pushRow(['1. FINANCIAL SUMMARY (INR)']);
  pushRow(['Metric', 'Amount (INR)', 'Notes']);
  pushRow(['Expected Rent & Billed Dues', report.summary.expectedRentRupees, `${report.summary.occupiedUnits}/${report.summary.totalUnits} units occupied`]);
  pushRow(['Net Rent & Utility Collected (With GST)', report.summary.collectedRentRupees, `${report.summary.collectionRatePct}% collection rate (${report.summary.incomeReceiptCount} settled receipts)`]);
  pushRow(['Collected Income — Without GST', report.summary.collectedWithoutGstRupees, 'Taxable base value before GST']);
  pushRow(['GST Collected on Rent & Utilities', report.summary.collectedGstRupees, 'Output GST component across settled receipts']);
  pushRow(['Pending Rent Dues', report.summary.pendingDuesRupees, 'Open tenant balances for month']);
  pushRow(['Operating Expenses & Bills (With GST)', report.summary.expensesOutflowRupees, `${report.summary.expenseEntryCount} expense entries`]);
  pushRow(['Operating Expenses — Without GST', report.summary.expensesWithoutGstRupees, `Input GST on expenses: INR ${report.summary.expensesGstRupees}`]);
  pushRow(['Net Operating Surplus / (Deficit)', report.summary.netOperatingCashflowRupees, 'Collected Income minus Operating Expenses']);
  pushRow(['Security Deposits Held (Escrow Liability)', report.summary.securityDepositsHeldRupees, 'Tracked separately; NOT included in monthly income']);
  if (report.summary.reversalsCount > 0) {
    pushRow(['Payment Reversals in Period', report.summary.reversalsRupees, `${report.summary.reversalsCount} reversal entry/entries`]);
  }
  pushRow([]);

  if (report.propertySummaries.length > 0) {
    pushRow(['2. PROPERTY-WISE SUMMARY']);
    pushRow([
      'Property',
      'City',
      'Occupied / Total Units',
      'Expected (INR)',
      'Collected (INR)',
      'Pending (INR)',
      'Expenses (INR)',
      'Net Surplus (INR)',
      'Deposits Held (INR)',
    ]);
    for (const prop of report.propertySummaries) {
      pushRow([
        prop.propertyName,
        prop.city,
        `${prop.occupiedUnits}/${prop.totalUnits}`,
        prop.expectedRupees,
        prop.collectedRupees,
        prop.pendingRupees,
        prop.expensesRupees,
        prop.netCashflowRupees,
        prop.depositsHeldRupees,
      ]);
    }
    pushRow([]);
  }

  pushRow(['3. UNIT-BY-UNIT RENT ROLL']);
  pushRow([
    'Property',
    'Unit Code',
    'Unit Title',
    'Tenant',
    'Expected (INR)',
    'Collected (INR)',
    'Balance Due (INR)',
    'Status',
    'Deposit Held (INR)',
    'Receipt Reference / Due Info',
  ]);
  for (const row of report.rentRoll) {
    pushRow([
      row.propertyName,
      row.unitCode,
      row.unitTitle,
      row.tenantName,
      row.expectedRupees,
      row.collectedRupees,
      row.balanceRupees,
      row.statusLabel,
      row.securityDepositRupees,
      row.paymentSummary,
    ]);
  }
  pushRow([]);

  pushRow(['4. OPERATING EXPENSE CATEGORIES']);
  if (report.expenseCategories.length === 0) {
    pushRow(['No maintenance or utility expenses recorded for this month.']);
  } else {
    pushRow(['Category', 'Entries', 'Total Spend (INR)']);
    for (const cat of report.expenseCategories) {
      pushRow([cat.category, cat.entryCount, cat.amountRupees]);
    }
  }
  pushRow([]);

  pushRow(['5. TRANSACTION REGISTER']);
  if (report.transactions.length === 0) {
    pushRow(['No receipts, expenses, or reversals posted in this period.']);
  } else {
    pushRow([
      'Date',
      'Kind',
      'Unit',
      'Property',
      'Tenant / Payee',
      'Category / Type',
      'Mode',
      'Reference',
      'GST Status',
      'GST Rate (%)',
      'Without GST (INR)',
      'GST Amount (INR)',
      'With GST Total (INR)',
      'Notes',
    ]);
    for (const tx of report.transactions) {
      pushRow([
        tx.date,
        tx.kind === 'income'
          ? 'Receipt'
          : tx.kind === 'expense'
            ? 'Expense'
            : tx.kind === 'reversal'
              ? 'Reversal'
              : 'Voided Receipt',
        tx.unitCode,
        tx.propertyName,
        tx.partyName,
        tx.categoryLabel,
        tx.mode,
        tx.referenceId,
        tx.gstApplicable ? 'With GST' : 'Without GST',
        tx.gstRate,
        tx.kind === 'reversed_void' ? 0 : tx.signedWithoutGstRupees,
        tx.kind === 'reversed_void' ? 0 : tx.signedGstRupees,
        tx.kind === 'reversed_void' ? 0 : tx.signedAmountRupees,
        tx.notes,
      ]);
    }
  }

  return lines.join('\n');
}

/**
 * Generates an A4 Portrait jsPDF bookkeeping statement object (reusable in browser & unit tests).
 */
export function buildMonthlyBookkeepingPdfDoc(report: MonthlyBookkeepingReport): jsPDF {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = doc.internal.pageSize.getWidth(); // 210mm
  const pageHeight = doc.internal.pageSize.getHeight(); // 297mm
  const margin = 14;
  const contentWidth = pageWidth - margin * 2;
  const bottomLimit = pageHeight - 18;
  let y = 16;

  const drawTopAccent = () => {
    doc.setFillColor(29, 78, 216); // #1D4ED8
    doc.rect(0, 0, pageWidth, 3.5, 'F');
  };

  const ensureSpace = (neededMm: number, continuationTitle?: string) => {
    if (y + neededMm <= bottomLimit) return;
    doc.addPage();
    drawTopAccent();
    y = 14;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text(
      `ASSET TRACK · ${report.monthLabel.toUpperCase()} BOOKS · ${report.portfolioName}`,
      margin,
      y
    );
    if (continuationTitle) {
      doc.text(continuationTitle, pageWidth - margin, y, { align: 'right' });
    }
    y += 3;
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.25);
    doc.line(margin, y, pageWidth - margin, y);
    y += 7;
  };

  const drawSectionHeading = (title: string, subtitle?: string) => {
    ensureSpace(18, title);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text(title, margin, y);
    if (subtitle) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.setTextColor(100, 116, 139);
      doc.text(subtitle, pageWidth - margin, y, { align: 'right' });
    }
    y += 4;
  };

  // Page 1 Header
  drawTopAccent();
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.setTextColor(15, 23, 42);
  doc.text('ASSET TRACK', margin, y);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(29, 78, 216);
  doc.text('MONTHLY OFFLINE BOOKS', pageWidth - margin, y, { align: 'right' });

  y += 5.5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `${report.portfolioName}${report.gstin ? ` · GSTIN: ${report.gstin}` : ''}${report.upiId ? ` · UPI: ${report.upiId}` : ''}`,
    margin,
    y
  );
  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text(`${report.monthLabel} (${report.monthIso})`, pageWidth - margin, y, {
    align: 'right',
  });

  y += 4.5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(100, 116, 139);
  doc.text(`Scope: ${report.scopeLabel} · GST: ${report.gstFilterLabel}`, margin, y);
  doc.text(`Prepared ${formatIndianDate(report.generatedDateIso)}`, pageWidth - margin, y, {
    align: 'right',
  });

  y += 4.5;
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.3);
  doc.line(margin, y, pageWidth - margin, y);
  y += 7;

  // Section 1: 6 Executive Metric Cards (2 rows x 3 cols)
  drawSectionHeading('1. Executive Financial Summary', 'INR Book Totals');
  const boxGap = 3.5;
  const boxW = (contentWidth - boxGap * 2) / 3;
  const boxH = 19;
  const kpiCards: Array<{
    label: string;
    value: string;
    sub: string;
    tone: 'neutral' | 'good' | 'warn' | 'brand';
  }> = [
    {
      label: 'NET COLLECTED INCOME',
      value: pdfRupees(report.summary.collectedRentRupees),
      sub: `${report.summary.collectionRatePct}% of ${pdfRupees(report.summary.expectedRentRupees)} billed`,
      tone: 'good',
    },
    {
      label: 'OPERATING EXPENSES',
      value: pdfRupees(report.summary.expensesOutflowRupees),
      sub: `${report.summary.expenseEntryCount} bill / upkeep entries`,
      tone: 'neutral',
    },
    {
      label: 'NET OPERATING SURPLUS',
      value: pdfRupees(report.summary.netOperatingCashflowRupees),
      sub: 'Collected income minus expenses',
      tone: report.summary.netOperatingCashflowRupees >= 0 ? 'brand' : 'warn',
    },
    {
      label: 'EXPECTED RENT BILLED',
      value: pdfRupees(report.summary.expectedRentRupees),
      sub: `${report.summary.occupiedUnits}/${report.summary.totalUnits} units occupied`,
      tone: 'neutral',
    },
    {
      label: 'PENDING DUES',
      value: pdfRupees(report.summary.pendingDuesRupees),
      sub:
        report.summary.pendingDuesRupees > 0
          ? 'Open receivables for cycle'
          : 'Zero unpaid dues for month',
      tone: report.summary.pendingDuesRupees > 0 ? 'warn' : 'good',
    },
    {
      label: 'SECURITY DEPOSITS HELD',
      value: pdfRupees(report.summary.securityDepositsHeldRupees),
      sub: 'Escrow liability (not income)',
      tone: 'neutral',
    },
  ];

  kpiCards.forEach((card, idx) => {
    const col = idx % 3;
    const row = Math.floor(idx / 3);
    const x = margin + col * (boxW + boxGap);
    const cy = y + row * (boxH + 3);

    if (card.tone === 'brand') {
      doc.setFillColor(239, 246, 255);
      doc.setDrawColor(191, 219, 254);
    } else {
      doc.setFillColor(248, 249, 251);
      doc.setDrawColor(226, 232, 240);
    }
    doc.roundedRect(x, cy, boxW, boxH, 1.8, 1.8, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.setTextColor(100, 116, 139);
    doc.text(card.label, x + 3.2, cy + 5.2);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    if (card.tone === 'good') doc.setTextColor(6, 95, 70);
    else if (card.tone === 'warn') doc.setTextColor(180, 83, 9);
    else if (card.tone === 'brand') doc.setTextColor(29, 78, 216);
    else doc.setTextColor(15, 23, 42);
    doc.text(card.value, x + 3.2, cy + 11.4);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(71, 85, 105);
    const clippedSub = doc.splitTextToSize(card.sub, boxW - 6.4)[0] ?? card.sub;
    doc.text(clippedSub, x + 3.2, cy + 16.2);
  });

  y += boxH * 2 + 10;

  if (report.summary.reversalsCount > 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(153, 27, 27);
    doc.text(
      `Audit Note: ${report.summary.reversalsCount} payment reversal(s) totaling ${pdfRupees(
        report.summary.reversalsRupees
      )} were posted in ${report.monthLabel} and excluded from Net Collected Income.`,
      margin,
      y
    );
    y += 6;
  }

  // Section 2: Property-Wise Summary (when multiple properties or >0 properties)
  if (report.propertySummaries.length > 0) {
    drawSectionHeading('2. Property-Wise Summary', `${report.propertySummaries.length} Estate(s)`);
    const drawPropHeader = () => {
      doc.setFillColor(15, 23, 42);
      doc.rect(margin, y, contentWidth, 7.5, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(255, 255, 255);
      doc.text('ESTATE / CITY', margin + 3, y + 5);
      doc.text('OCC', margin + 62, y + 5);
      doc.text('BILLED', margin + 96, y + 5, { align: 'right' });
      doc.text('COLLECTED', margin + 125, y + 5, { align: 'right' });
      doc.text('EXPENSES', margin + 153, y + 5, { align: 'right' });
      doc.text('NET SURPLUS', pageWidth - margin - 3, y + 5, { align: 'right' });
      y += 7.5;
    };

    drawPropHeader();
    report.propertySummaries.forEach((p, idx) => {
      if (y + 8 > bottomLimit) {
        ensureSpace(16, '2. Property-Wise Summary (cont.)');
        drawPropHeader();
      }
      doc.setFillColor(idx % 2 === 0 ? 255 : 248, idx % 2 === 0 ? 255 : 249, idx % 2 === 0 ? 255 : 251);
      doc.setDrawColor(237, 242, 247);
      doc.rect(margin, y, contentWidth, 8, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(15, 23, 42);
      const label = `${p.propertyName} (${p.city})`;
      doc.text(doc.splitTextToSize(label, 54)[0] ?? label, margin + 3, y + 5.2);

      doc.setFont('helvetica', 'normal');
      doc.setTextColor(71, 85, 105);
      doc.text(`${p.occupiedUnits}/${p.totalUnits}`, margin + 62, y + 5.2);
      doc.text(pdfRupees(p.expectedRupees), margin + 96, y + 5.2, { align: 'right' });
      doc.setTextColor(6, 95, 70);
      doc.text(pdfRupees(p.collectedRupees), margin + 125, y + 5.2, { align: 'right' });
      doc.setTextColor(71, 85, 105);
      doc.text(pdfRupees(p.expensesRupees), margin + 153, y + 5.2, { align: 'right' });
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(p.netCashflowRupees >= 0 ? 29 : 185, p.netCashflowRupees >= 0 ? 78 : 28, p.netCashflowRupees >= 0 ? 216 : 28);
      doc.text(pdfRupees(p.netCashflowRupees), pageWidth - margin - 3, y + 5.2, { align: 'right' });
      y += 8;
    });
    y += 7;
  }

  // Section 3: Unit-By-Unit Rent Roll
  drawSectionHeading('3. Unit-By-Unit Rent Roll', `${report.rentRoll.length} Unit(s)`);
  if (report.rentRoll.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text('No rental units recorded in this scope.', margin, y + 2);
    y += 10;
  } else {
    const drawRollHeader = () => {
      doc.setFillColor(15, 23, 42);
      doc.rect(margin, y, contentWidth, 7.5, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(255, 255, 255);
      doc.text('UNIT', margin + 3, y + 5);
      doc.text('TENANT', margin + 38, y + 5);
      doc.text('EXPECTED', margin + 106, y + 5, { align: 'right' });
      doc.text('COLLECTED', margin + 134, y + 5, { align: 'right' });
      doc.text('BALANCE', margin + 160, y + 5, { align: 'right' });
      doc.text('STATUS', pageWidth - margin - 3, y + 5, { align: 'right' });
      y += 7.5;
    };

    drawRollHeader();
    report.rentRoll.forEach((row, idx) => {
      if (y + 8.5 > bottomLimit) {
        ensureSpace(16, '3. Unit-By-Unit Rent Roll (cont.)');
        drawRollHeader();
      }
      doc.setFillColor(idx % 2 === 0 ? 255 : 248, idx % 2 === 0 ? 255 : 249, idx % 2 === 0 ? 255 : 251);
      doc.setDrawColor(237, 242, 247);
      doc.rect(margin, y, contentWidth, 8.2, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.setTextColor(15, 23, 42);
      const unitStr = `${row.unitCode} · ${row.unitTitle}`;
      doc.text(doc.splitTextToSize(unitStr, 32)[0] ?? row.unitCode, margin + 3, y + 5.4);

      doc.setFont('helvetica', 'normal');
      doc.setTextColor(51, 65, 85);
      doc.text(doc.splitTextToSize(row.tenantName, 44)[0] ?? row.tenantName, margin + 38, y + 5.4);

      doc.text(pdfRupees(row.expectedRupees), margin + 106, y + 5.4, { align: 'right' });
      doc.setTextColor(6, 95, 70);
      doc.text(pdfRupees(row.collectedRupees), margin + 134, y + 5.4, { align: 'right' });

      if (row.balanceRupees > 0) doc.setTextColor(180, 83, 9);
      else doc.setTextColor(100, 116, 139);
      doc.text(pdfRupees(row.balanceRupees), margin + 160, y + 5.4, { align: 'right' });

      doc.setFont('helvetica', 'bold');
      if (row.statusLabel === 'Paid') doc.setTextColor(6, 95, 70);
      else if (row.statusLabel === 'Overdue') doc.setTextColor(185, 28, 28);
      else if (row.statusLabel === 'Partial' || row.statusLabel === 'Due Soon') doc.setTextColor(180, 83, 9);
      else doc.setTextColor(100, 116, 139);
      doc.text(row.statusLabel.toUpperCase(), pageWidth - margin - 3, y + 5.4, { align: 'right' });

      y += 8.2;
    });

    // Rent Roll Total Row
    if (y + 9 > bottomLimit) {
      ensureSpace(12, '3. Unit-By-Unit Rent Roll (Total)');
    }
    doc.setFillColor(239, 246, 255);
    doc.setDrawColor(191, 219, 254);
    doc.rect(margin, y, contentWidth, 8.5, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.2);
    doc.setTextColor(15, 23, 42);
    doc.text('TOTAL RENT ROLL', margin + 3, y + 5.6);
    doc.text(pdfRupees(report.summary.expectedRentRupees), margin + 106, y + 5.6, { align: 'right' });
    doc.setTextColor(6, 95, 70);
    doc.text(pdfRupees(report.summary.collectedRentRupees), margin + 134, y + 5.6, { align: 'right' });
    doc.setTextColor(report.summary.pendingDuesRupees > 0 ? 180 : 15, report.summary.pendingDuesRupees > 0 ? 83 : 23, report.summary.pendingDuesRupees > 0 ? 9 : 42);
    doc.text(pdfRupees(report.summary.pendingDuesRupees), margin + 160, y + 5.6, { align: 'right' });
    doc.text(`${report.summary.collectionRatePct}%`, pageWidth - margin - 3, y + 5.6, { align: 'right' });
    y += 15;
  }

  // Section 4: Expense Category Breakdown
  drawSectionHeading(
    '4. Operating Expenses by Category',
    pdfRupees(report.summary.expensesOutflowRupees)
  );
  if (report.expenseCategories.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text(`No utility or maintenance expenses recorded during ${report.monthLabel}.`, margin, y + 2);
    y += 10;
  } else {
    const drawExpHeader = () => {
      doc.setFillColor(15, 23, 42);
      doc.rect(margin, y, contentWidth, 7.5, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(255, 255, 255);
      doc.text('CATEGORY', margin + 3, y + 5);
      doc.text('ENTRIES', margin + 120, y + 5, { align: 'right' });
      doc.text('TOTAL SPEND', pageWidth - margin - 3, y + 5, { align: 'right' });
      y += 7.5;
    };

    drawExpHeader();
    report.expenseCategories.forEach((cat, idx) => {
      if (y + 8 > bottomLimit) {
        ensureSpace(14, '4. Operating Expenses (cont.)');
        drawExpHeader();
      }
      doc.setFillColor(idx % 2 === 0 ? 255 : 248, idx % 2 === 0 ? 255 : 249, idx % 2 === 0 ? 255 : 251);
      doc.setDrawColor(237, 242, 247);
      doc.rect(margin, y, contentWidth, 8, 'FD');

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.2);
      doc.setTextColor(15, 23, 42);
      doc.text(doc.splitTextToSize(cat.category, 100)[0] ?? cat.category, margin + 3, y + 5.2);
      doc.setTextColor(71, 85, 105);
      doc.text(String(cat.entryCount), margin + 120, y + 5.2, { align: 'right' });
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(185, 28, 28);
      doc.text(pdfRupees(cat.amountRupees), pageWidth - margin - 3, y + 5.2, { align: 'right' });
      y += 8;
    });
    y += 7;
  }

  // Section 5: Itemized Transaction Register
  drawSectionHeading(
    '5. Itemized Transaction Register',
    `${report.transactions.length} Entry/Entries`
  );
  if (report.transactions.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text(`No transactions recorded in ${report.monthLabel}.`, margin, y + 2);
    y += 10;
  } else {
    const drawTxHeader = () => {
      doc.setFillColor(15, 23, 42);
      doc.rect(margin, y, contentWidth, 7.5, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.2);
      doc.setTextColor(255, 255, 255);
      doc.text('DATE', margin + 2.5, y + 5);
      doc.text('UNIT', margin + 23, y + 5);
      doc.text('PARTY & CATEGORY', margin + 40, y + 5);
      doc.text('WITHOUT GST', margin + 125, y + 5, { align: 'right' });
      doc.text('GST', margin + 149, y + 5, { align: 'right' });
      doc.text('WITH GST', pageWidth - margin - 2.5, y + 5, { align: 'right' });
      y += 7.5;
    };

    drawTxHeader();
    report.transactions.forEach((tx, idx) => {
      if (y + 8.5 > bottomLimit) {
        ensureSpace(16, '5. Itemized Transaction Register (cont.)');
        drawTxHeader();
      }
      doc.setFillColor(idx % 2 === 0 ? 255 : 248, idx % 2 === 0 ? 255 : 249, idx % 2 === 0 ? 255 : 251);
      doc.setDrawColor(237, 242, 247);
      doc.rect(margin, y, contentWidth, 8.2, 'FD');

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.4);
      doc.setTextColor(71, 85, 105);
      doc.text(formatIndianDate(tx.date), margin + 2.5, y + 5.4);

      doc.setFont('helvetica', 'bold');
      doc.setTextColor(15, 23, 42);
      doc.text(doc.splitTextToSize(tx.unitCode, 15)[0] ?? tx.unitCode, margin + 23, y + 5.4);

      doc.setFont('helvetica', 'normal');
      const partyDesc = `${tx.partyName} · ${tx.categoryLabel} (${tx.mode})`;
      doc.text(doc.splitTextToSize(partyDesc, 62)[0] ?? partyDesc, margin + 40, y + 5.4);

      if (tx.kind === 'reversed_void') {
        doc.setFont('helvetica', 'bold');
        doc.setTextColor(100, 116, 139);
        doc.text('—', margin + 125, y + 5.4, { align: 'right' });
        doc.text('—', margin + 149, y + 5.4, { align: 'right' });
        doc.text('VOIDED', pageWidth - margin - 2.5, y + 5.4, { align: 'right' });
      } else {
        doc.setFont('helvetica', 'normal');
        doc.setTextColor(51, 65, 85);
        doc.text(
          pdfRupees(tx.signedWithoutGstRupees, { showPlus: tx.kind === 'income' }),
          margin + 125,
          y + 5.4,
          { align: 'right' }
        );
        doc.setTextColor(100, 116, 139);
        doc.text(
          tx.gstApplicable ? `${pdfRupees(tx.signedGstRupees)} (${tx.gstRate}%)` : '—',
          margin + 149,
          y + 5.4,
          { align: 'right' }
        );
        doc.setFont('helvetica', 'bold');
        if (tx.kind === 'income') {
          doc.setTextColor(6, 95, 70);
          doc.text(
            pdfRupees(tx.signedAmountRupees, { showPlus: true }),
            pageWidth - margin - 2.5,
            y + 5.4,
            { align: 'right' }
          );
        } else {
          doc.setTextColor(185, 28, 28);
          doc.text(pdfRupees(tx.signedAmountRupees), pageWidth - margin - 2.5, y + 5.4, {
            align: 'right',
          });
        }
      }

      y += 8.2;
    });
  }

  // Add page numbers & footer on every page
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.25);
    doc.line(margin, pageHeight - 13, pageWidth - margin, pageHeight - 13);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(148, 163, 184);
    doc.text(
      `Asset Track Offline Books · ${report.monthLabel} · Security deposits excluded from income`,
      margin,
      pageHeight - 8
    );
    doc.text(`Page ${p} of ${totalPages}`, pageWidth - margin, pageHeight - 8, {
      align: 'right',
    });
  }

  return doc;
}

export async function generateMonthlyBookkeepingPdf(
  report: MonthlyBookkeepingReport
): Promise<string> {
  const doc = buildMonthlyBookkeepingPdfDoc(report);
  const fileName = `${buildSafeReportBaseName(report)}.pdf`;
  const pdfBlob = doc.output('blob');
  await saveOrShareExportFile({
    content: pdfBlob,
    fileName,
    mimeType: 'application/pdf',
  });
  return fileName;
}

export async function exportMonthlyBookkeepingCsv(
  report: MonthlyBookkeepingReport
): Promise<string> {
  const csv = buildMonthlyBookkeepingCsv(report);
  const fileName = `${buildSafeReportBaseName(report)}.csv`;
  await saveOrShareExportFile({
    content: csv,
    fileName,
    mimeType: 'text/csv;charset=utf-8;',
  });
  return fileName;
}
