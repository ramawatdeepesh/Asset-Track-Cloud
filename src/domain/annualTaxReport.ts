import type {
  LandlordProfile,
  LedgerEntry,
  Property,
  Tenant,
  Unit,
} from '../types/assetTrack.ts';
import {
  formatBillingCycleLabel,
  toDateOnlyInTimeZone,
} from './rentWorkflow.ts';
import {
  isExpenseLedgerEntry,
  isReversalLedgerEntry,
  isSettledIncomeLedgerEntry,
} from './monthlyReport.ts';

export interface AnnualTaxPropertyRow {
  propertyId: string;
  propertyName: string;
  city: string;
  address: string;
  unitCount: number;
  occupiedUnitCount: number;
  rentCollected: number;
  utilityRecovered: number;
  totalCollected: number;
  operatingExpenses: number;
  netRentalIncome: number;
  securityDepositsHeld: number;
  receiptCount: number;
  expenseCount: number;
}

export interface AnnualTaxMonthRow {
  monthIso: string;
  monthLabel: string;
  shortLabel: string;
  rentCollected: number;
  utilityRecovered: number;
  totalCollected: number;
  operatingExpenses: number;
  netCashflow: number;
  receiptCount: number;
  expenseCount: number;
}

export interface AnnualTaxExpenseCategoryRow {
  category: string;
  count: number;
  totalAmount: number;
}

export interface AnnualTaxTransactionRow {
  id: string;
  date: string;
  fyMonthLabel: string;
  propertyId: string;
  propertyName: string;
  unitCode: string;
  counterparty: string;
  entryType: string;
  category: string;
  mode: string;
  referenceId: string;
  rentAmount: number;
  utilityAmount: number;
  signedAmount: number;
  notes: string;
  isExpense: boolean;
  isReversal: boolean;
}

export interface AnnualTaxReport {
  fyStartYear: number;
  fyLabel: string;
  ayLabel: string;
  startDateIso: string;
  endDateIso: string;
  periodLabel: string;
  generatedOnIso: string;
  scopePropertyId: string;
  scopeLabel: string;
  landlordProfile: LandlordProfile;
  summary: {
    grossRentCollected: number;
    utilityRecovered: number;
    gstCollected: number;
    crossPeriodReversalAdjustment: number;
    totalCashCollected: number;
    maintenanceExpenses: number;
    utilityExpenses: number;
    totalOperatingExpenses: number;
    netRentalIncome: number;
    indicativeStdDeduction30Pct: number;
    securityDepositsHeld: number;
    receiptCount: number;
    expenseCount: number;
    reversedEntriesCount: number;
    propertiesCount: number;
    totalUnitsCount: number;
    occupiedUnitsCount: number;
  };
  propertyBreakdown: AnnualTaxPropertyRow[];
  monthlyBreakdown: AnnualTaxMonthRow[];
  expenseCategories: AnnualTaxExpenseCategoryRow[];
  transactions: AnnualTaxTransactionRow[];
}

const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
] as const;

/**
 * Returns the Indian Financial Year start year for a YYYY-MM-DD or YYYY-MM string.
 * Apr 1 – Dec 31 belongs to FY YYYY-(YYYY+1); Jan 1 – Mar 31 belongs to FY (YYYY-1)-YYYY.
 */
export function getIndianFinancialYearStartYear(dateOrMonthIso: string): number {
  const match = /^(\d{4})-(\d{2})/.exec((dateOrMonthIso ?? '').trim());
  if (!match) {
    const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
    return getIndianFinancialYearStartYear(todayIso);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  return month >= 4 ? year : year - 1;
}

export function formatFinancialYearLabel(fyStartYear: number): string {
  const nextShort = String((fyStartYear + 1) % 100).padStart(2, '0');
  return `FY ${fyStartYear}-${nextShort}`;
}

export function formatAssessmentYearLabel(fyStartYear: number): string {
  const ayStart = fyStartYear + 1;
  const ayNextShort = String((ayStart + 1) % 100).padStart(2, '0');
  return `AY ${ayStart}-${ayNextShort}`;
}

export function getFinancialYearMonths(fyStartYear: number): string[] {
  const months: string[] = [];
  for (let m = 4; m <= 12; m += 1) {
    months.push(`${fyStartYear}-${String(m).padStart(2, '0')}`);
  }
  for (let m = 1; m <= 3; m += 1) {
    months.push(`${fyStartYear + 1}-${String(m).padStart(2, '0')}`);
  }
  return months;
}

export function getFinancialYearDateRange(fyStartYear: number): {
  startDateIso: string;
  endDateIso: string;
  periodLabel: string;
  months: string[];
} {
  return {
    startDateIso: `${fyStartYear}-04-01`,
    endDateIso: `${fyStartYear + 1}-03-31`,
    periodLabel: `01 Apr ${fyStartYear} – 31 Mar ${fyStartYear + 1}`,
    months: getFinancialYearMonths(fyStartYear),
  };
}

export function listAvailableFinancialYears(
  ledger: LedgerEntry[],
  referenceDateIso?: string
): number[] {
  const todayIso = referenceDateIso ?? toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
  const currentFy = getIndianFinancialYearStartYear(todayIso);
  const years = new Set<number>([currentFy, currentFy - 1]);
  for (const entry of ledger) {
    if (/^\d{4}-\d{2}-\d{2}/.test(entry.date)) {
      years.add(getIndianFinancialYearStartYear(entry.date));
    }
  }
  return Array.from(years).sort((a, b) => b - a);
}

function formatShortMonth(monthIso: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthIso);
  if (!match) return monthIso;
  const monthIdx = Math.max(0, Math.min(11, Number(match[2]) - 1));
  return `${SHORT_MONTHS[monthIdx]} '${match[1].slice(2)}`;
}

export function buildAnnualTaxReport(params: {
  fyStartYear: number;
  propertyId?: string;
  properties: Property[];
  units: Unit[];
  tenants: Tenant[];
  ledger: LedgerEntry[];
  landlordProfile: LandlordProfile;
  generatedOnIso?: string;
}): AnnualTaxReport {
  const {
    fyStartYear,
    properties,
    units,
    tenants,
    ledger,
    landlordProfile,
  } = params;
  const scopePropertyId = params.propertyId && params.propertyId !== 'all' ? params.propertyId : 'all';
  const generatedOnIso = params.generatedOnIso ?? toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
  const range = getFinancialYearDateRange(fyStartYear);

  const unitMap = new Map(units.map((u) => [u.id, u]));
  const propertyMap = new Map(properties.map((p) => [p.id, p]));

  const scopedProperties =
    scopePropertyId === 'all'
      ? properties
      : properties.filter((p) => p.id === scopePropertyId);

  const scopedPropertyIds = new Set(scopedProperties.map((p) => p.id));

  const scopedUnits = units.filter((u) =>
    scopePropertyId === 'all' ? true : u.propertyId === scopePropertyId
  );

  const resolveEntryPropertyId = (entry: LedgerEntry): string => {
    if (entry.propertyId) return entry.propertyId;
    const unit = unitMap.get(entry.unitId);
    return unit?.propertyId ?? 'unassigned';
  };

  // All entries inside the FY date window and property scope
  const fyEntries = ledger.filter((entry) => {
    if (!/^\d{4}-\d{2}-\d{2}/.test(entry.date)) return false;
    const dateOnly = entry.date.slice(0, 10);
    if (dateOnly < range.startDateIso || dateOnly > range.endDateIso) return false;
    if (scopePropertyId !== 'all' && resolveEntryPropertyId(entry) !== scopePropertyId) {
      return false;
    }
    return true;
  });

  // Track which payment IDs occurred inside this FY so we can distinguish same-FY vs cross-FY reversals
  const fyPaymentIds = new Set<string>(
    fyEntries
      .filter((e) => !isExpenseLedgerEntry(e) && !isReversalLedgerEntry(e))
      .map((e) => e.id)
  );

  // Initialize property buckets
  const propertyRowMap = new Map<string, AnnualTaxPropertyRow>();
  for (const prop of scopedProperties) {
    const propUnits = scopedUnits.filter((u) => u.propertyId === prop.id);
    const occupied = propUnits.filter((u) => u.status !== 'vacant');
    const depositsHeld = propUnits.reduce((sum, u) => {
      if (u.status === 'vacant' || !u.tenantId) return sum;
      return sum + Math.max(0, u.securityDeposit ?? 0);
    }, 0);

    propertyRowMap.set(prop.id, {
      propertyId: prop.id,
      propertyName: prop.name,
      city: prop.city || '',
      address: prop.address || prop.locality || '',
      unitCount: propUnits.length,
      occupiedUnitCount: occupied.length,
      rentCollected: 0,
      utilityRecovered: 0,
      totalCollected: 0,
      operatingExpenses: 0,
      netRentalIncome: 0,
      securityDepositsHeld: depositsHeld,
      receiptCount: 0,
      expenseCount: 0,
    });
  }

  const ensurePropertyBucket = (propId: string): AnnualTaxPropertyRow => {
    const existing = propertyRowMap.get(propId);
    if (existing) return existing;
    const prop = propertyMap.get(propId);
    const created: AnnualTaxPropertyRow = {
      propertyId: propId,
      propertyName: prop?.name ?? 'General / Unassigned',
      city: prop?.city ?? '',
      address: prop?.address ?? '',
      unitCount: 0,
      occupiedUnitCount: 0,
      rentCollected: 0,
      utilityRecovered: 0,
      totalCollected: 0,
      operatingExpenses: 0,
      netRentalIncome: 0,
      securityDepositsHeld: 0,
      receiptCount: 0,
      expenseCount: 0,
    };
    propertyRowMap.set(propId, created);
    return created;
  };

  // Initialize 12-month Apr–Mar buckets
  const monthRowMap = new Map<string, AnnualTaxMonthRow>();
  for (const monthIso of range.months) {
    monthRowMap.set(monthIso, {
      monthIso,
      monthLabel: formatBillingCycleLabel(monthIso),
      shortLabel: formatShortMonth(monthIso),
      rentCollected: 0,
      utilityRecovered: 0,
      totalCollected: 0,
      operatingExpenses: 0,
      netCashflow: 0,
      receiptCount: 0,
      expenseCount: 0,
    });
  }

  const expenseCategoryMap = new Map<string, AnnualTaxExpenseCategoryRow>();
  const transactions: AnnualTaxTransactionRow[] = [];

  let grossRentCollected = 0;
  let utilityRecovered = 0;
  let gstCollected = 0;
  let crossPeriodReversalAdjustment = 0;
  let maintenanceExpenses = 0;
  let utilityExpenses = 0;
  let receiptCount = 0;
  let expenseCount = 0;
  let reversedEntriesCount = 0;

  const sortedFyEntries = [...fyEntries].sort((a, b) => a.date.localeCompare(b.date));

  for (const entry of sortedFyEntries) {
    const propId = resolveEntryPropertyId(entry);
    const propBucket = ensurePropertyBucket(propId);
    const monthIso = entry.date.slice(0, 7);
    const monthBucket = monthRowMap.get(monthIso);
    const unit = unitMap.get(entry.unitId);

    const isExpense = isExpenseLedgerEntry(entry);
    const isReversal = isReversalLedgerEntry(entry);
    const isReversedOriginal = !isExpense && !isReversal && entry.receiptStatus === 'reversed';

    if (isReversedOriginal) {
      reversedEntriesCount += 1;
      continue;
    }

    if (isReversal) {
      reversedEntriesCount += 1;
      // Only impact FY net cashflow if the reversed payment was from a PRIOR FY
      const reversesSameFy = Boolean(
        entry.reversesId && fyPaymentIds.has(entry.reversesId)
      );
      if (!reversesSameFy) {
        const revSigned = entry.totalAmount < 0 ? entry.totalAmount : -Math.abs(entry.totalAmount);
        crossPeriodReversalAdjustment += revSigned;
        propBucket.totalCollected += revSigned;
        propBucket.netRentalIncome = propBucket.totalCollected - propBucket.operatingExpenses;
        if (monthBucket) {
          monthBucket.totalCollected += revSigned;
          monthBucket.netCashflow = monthBucket.totalCollected - monthBucket.operatingExpenses;
        }
        transactions.push({
          id: entry.id,
          date: entry.date.slice(0, 10),
          fyMonthLabel: formatBillingCycleLabel(monthIso),
          propertyId: propId,
          propertyName: propBucket.propertyName,
          unitCode: unit?.unitCode ?? 'Property',
          counterparty: entry.tenantName,
          entryType: 'Prior-FY Reversal',
          category: 'Reversal',
          mode: entry.mode,
          referenceId: entry.referenceId || entry.id,
          rentAmount: entry.rentAmount,
          utilityAmount: entry.utilityAmount,
          signedAmount: revSigned,
          notes: entry.notes || '',
          isExpense: false,
          isReversal: true,
        });
      }
      continue;
    }

    if (isExpense) {
      const amt = Math.abs(entry.totalAmount);
      if (entry.entryType === 'Utility Bill') {
        utilityExpenses += amt;
      } else {
        maintenanceExpenses += amt;
      }
      expenseCount += 1;

      propBucket.operatingExpenses += amt;
      propBucket.expenseCount += 1;
      propBucket.netRentalIncome = propBucket.totalCollected - propBucket.operatingExpenses;

      if (monthBucket) {
        monthBucket.operatingExpenses += amt;
        monthBucket.expenseCount += 1;
        monthBucket.netCashflow = monthBucket.totalCollected - monthBucket.operatingExpenses;
      }

      const categoryLabel =
        entry.vendorCategory === 'Other' && entry.vendorCategoryComments?.trim()
          ? `Other (${entry.vendorCategoryComments.trim()})`
          : entry.vendorCategory?.trim() || entry.entryType;

      const catBucket = expenseCategoryMap.get(categoryLabel) ?? {
        category: categoryLabel,
        count: 0,
        totalAmount: 0,
      };
      catBucket.count += 1;
      catBucket.totalAmount += amt;
      expenseCategoryMap.set(categoryLabel, catBucket);

      transactions.push({
        id: entry.id,
        date: entry.date.slice(0, 10),
        fyMonthLabel: formatBillingCycleLabel(monthIso),
        propertyId: propId,
        propertyName: propBucket.propertyName,
        unitCode: unit?.unitCode ?? 'Property',
        counterparty: entry.tenantName,
        entryType: entry.entryType,
        category: categoryLabel,
        mode: entry.mode,
        referenceId: entry.referenceId || entry.id,
        rentAmount: 0,
        utilityAmount: amt,
        signedAmount: -amt,
        notes: entry.notes || '',
        isExpense: true,
        isReversal: false,
      });
      continue;
    }

    if (isSettledIncomeLedgerEntry(entry)) {
      const totalAmt = Math.max(0, entry.totalAmount);
      const gstAmt = entry.gstApplicable && (entry.gstAmount ?? 0) > 0 ? Math.abs(entry.gstAmount ?? 0) : 0;
      const utilAmt = Math.max(0, entry.utilityAmount || 0);
      const rentAmt =
        entry.rentAmount > 0
          ? entry.rentAmount
          : Math.max(0, totalAmt - utilAmt - gstAmt);

      grossRentCollected += rentAmt;
      utilityRecovered += utilAmt;
      gstCollected += gstAmt;
      receiptCount += 1;

      propBucket.rentCollected += rentAmt;
      propBucket.utilityRecovered += utilAmt;
      propBucket.totalCollected += totalAmt;
      propBucket.receiptCount += 1;
      propBucket.netRentalIncome = propBucket.totalCollected - propBucket.operatingExpenses;

      if (monthBucket) {
        monthBucket.rentCollected += rentAmt;
        monthBucket.utilityRecovered += utilAmt;
        monthBucket.totalCollected += totalAmt;
        monthBucket.receiptCount += 1;
        monthBucket.netCashflow = monthBucket.totalCollected - monthBucket.operatingExpenses;
      }

      transactions.push({
        id: entry.id,
        date: entry.date.slice(0, 10),
        fyMonthLabel: formatBillingCycleLabel(monthIso),
        propertyId: propId,
        propertyName: propBucket.propertyName,
        unitCode: unit?.unitCode ?? 'Unit',
        counterparty: entry.tenantName,
        entryType: entry.entryType,
        category: entry.entryType === 'Advance Rent' ? 'Advance Rent' : 'Rental Income',
        mode: entry.mode,
        referenceId: entry.referenceId || entry.id,
        rentAmount: rentAmt,
        utilityAmount: utilAmt,
        signedAmount: totalAmt,
        notes: entry.notes || '',
        isExpense: false,
        isReversal: false,
      });
    }
  }

  const totalCashCollected =
    grossRentCollected + utilityRecovered + gstCollected + crossPeriodReversalAdjustment;
  const totalOperatingExpenses = maintenanceExpenses + utilityExpenses;
  const netRentalIncome = totalCashCollected - totalOperatingExpenses;
  const indicativeStdDeduction30Pct = Math.round(Math.max(0, grossRentCollected) * 0.3);

  const propertyBreakdown = Array.from(propertyRowMap.values()).sort(
    (a, b) => b.totalCollected - a.totalCollected || a.propertyName.localeCompare(b.propertyName)
  );
  const securityDepositsHeld = propertyBreakdown.reduce(
    (sum, p) => sum + p.securityDepositsHeld,
    0
  );
  const expenseCategories = Array.from(expenseCategoryMap.values()).sort(
    (a, b) => b.totalAmount - a.totalAmount || a.category.localeCompare(b.category)
  );
  const monthlyBreakdown = range.months.map((m) => monthRowMap.get(m)!);

  const scopeLabel =
    scopePropertyId === 'all'
      ? `All Properties (${scopedProperties.length})`
      : propertyMap.get(scopePropertyId)?.name ?? 'Selected Property';

  return {
    fyStartYear,
    fyLabel: formatFinancialYearLabel(fyStartYear),
    ayLabel: formatAssessmentYearLabel(fyStartYear),
    startDateIso: range.startDateIso,
    endDateIso: range.endDateIso,
    periodLabel: range.periodLabel,
    generatedOnIso,
    scopePropertyId,
    scopeLabel,
    landlordProfile,
    summary: {
      grossRentCollected,
      utilityRecovered,
      gstCollected,
      crossPeriodReversalAdjustment,
      totalCashCollected,
      maintenanceExpenses,
      utilityExpenses,
      totalOperatingExpenses,
      netRentalIncome,
      indicativeStdDeduction30Pct,
      securityDepositsHeld,
      receiptCount,
      expenseCount,
      reversedEntriesCount,
      propertiesCount: scopedPropertyIds.size,
      totalUnitsCount: scopedUnits.length,
      occupiedUnitsCount: scopedUnits.filter((u) => u.status !== 'vacant').length,
    },
    propertyBreakdown,
    monthlyBreakdown,
    expenseCategories,
    transactions,
  };
}
