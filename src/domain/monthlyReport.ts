import {
  calculateProratedRentForMoveIn,
  formatBillingCycleLabel,
  toDateOnlyInTimeZone,
} from './rentWorkflow';
import {
  GstFilterMode,
  LandlordProfile,
  LedgerEntry,
  Property,
  RentObligation,
  Tenant,
  Unit,
} from '../types/assetTrack';
import {
  entryHasGst,
  getEntryGstAmount,
  getEntryWithoutGstAmount,
  matchesGstFilter,
} from '../utils/gst';

export type RentRollStatusLabel =
  | 'Paid'
  | 'Partial'
  | 'Due Soon'
  | 'Overdue'
  | 'Vacant';

export interface MonthlyRentRollRow {
  unitId: string;
  propertyId: string;
  propertyName: string;
  unitCode: string;
  unitTitle: string;
  tenantName: string;
  isOccupied: boolean;
  expectedRupees: number;
  collectedRupees: number;
  balanceRupees: number;
  overpaymentCreditRupees: number;
  securityDepositRupees: number;
  statusLabel: RentRollStatusLabel;
  paymentSummary: string;
}

export interface PropertyMonthlySummary {
  propertyId: string;
  propertyName: string;
  city: string;
  totalUnits: number;
  occupiedUnits: number;
  expectedRupees: number;
  collectedRupees: number;
  pendingRupees: number;
  expensesRupees: number;
  netCashflowRupees: number;
  depositsHeldRupees: number;
}

export interface ExpenseCategorySummary {
  category: string;
  entryCount: number;
  amountRupees: number;
}

export interface MonthlyTransactionRow {
  id: string;
  date: string;
  kind: 'income' | 'expense' | 'reversal' | 'reversed_void';
  entryType: string;
  categoryLabel: string;
  unitCode: string;
  propertyName: string;
  partyName: string;
  mode: string;
  referenceId: string;
  rentRupees: number;
  utilityRupees: number;
  gstApplicable: boolean;
  gstRate: number;
  signedWithoutGstRupees: number;
  signedGstRupees: number;
  signedAmountRupees: number;
  notes: string;
}

export interface MonthlyBookkeepingReport {
  monthIso: string;
  monthLabel: string;
  generatedAtIso: string;
  generatedDateIso: string;
  portfolioName: string;
  upiId: string;
  gstin: string;
  gstLegalName: string;
  gstFilter: GstFilterMode;
  gstFilterLabel: string;
  scopePropertyId: string | 'all';
  scopeLabel: string;
  summary: {
    expectedRentRupees: number;
    collectedRentRupees: number;
    collectedWithoutGstRupees: number;
    collectedGstRupees: number;
    collectedBaseRentRupees: number;
    collectedUtilityRupees: number;
    pendingDuesRupees: number;
    expensesOutflowRupees: number;
    expensesWithoutGstRupees: number;
    expensesGstRupees: number;
    netOperatingCashflowRupees: number;
    collectionRatePct: number;
    securityDepositsHeldRupees: number;
    reversalsCount: number;
    reversalsRupees: number;
    totalUnits: number;
    occupiedUnits: number;
    vacantUnits: number;
    incomeReceiptCount: number;
    expenseEntryCount: number;
  };
  propertySummaries: PropertyMonthlySummary[];
  rentRoll: MonthlyRentRollRow[];
  expenseCategories: ExpenseCategorySummary[];
  transactions: MonthlyTransactionRow[];
}

export function isExpenseLedgerEntry(entry: LedgerEntry): boolean {
  return (
    entry.entryKind === 'expense' ||
    entry.entryType === 'Maintenance Expense' ||
    entry.entryType === 'Utility Bill'
  );
}

export function isReversalLedgerEntry(entry: LedgerEntry): boolean {
  return entry.entryKind === 'reversal' || entry.totalAmount < 0;
}

export function isSettledIncomeLedgerEntry(entry: LedgerEntry): boolean {
  return (
    !isExpenseLedgerEntry(entry) &&
    !isReversalLedgerEntry(entry) &&
    entry.status === 'paid' &&
    entry.receiptStatus !== 'reversed' &&
    entry.totalAmount > 0
  );
}

export function buildMonthlyBookkeepingReport(params: {
  monthIso: string;
  propertyId?: string | 'all';
  gstFilter?: GstFilterMode;
  properties: Property[];
  units: Unit[];
  tenants: Tenant[];
  exTenants?: Tenant[];
  obligations: RentObligation[];
  ledger: LedgerEntry[];
  landlordProfile?: LandlordProfile;
  currentCycleIso?: string;
  generatedAtIso?: string;
}): MonthlyBookkeepingReport {
  const monthIso = /^\d{4}-\d{2}$/.test(params.monthIso)
    ? params.monthIso
    : toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata').slice(0, 7);
  const currentCycleIso =
    params.currentCycleIso ?? toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata').slice(0, 7);
  const generatedAtIso = params.generatedAtIso ?? new Date().toISOString();
  const generatedDateIso = toDateOnlyInTimeZone(generatedAtIso, 'Asia/Kolkata');
  const gstFilter: GstFilterMode = params.gstFilter ?? 'all';
  const gstFilterLabel =
    gstFilter === 'with_gst'
      ? 'With GST Only'
      : gstFilter === 'without_gst'
        ? 'Without GST Only'
        : 'All Entries (With & Without GST)';

  const scopePropertyId =
    params.propertyId && params.propertyId !== 'all' ? params.propertyId : 'all';

  const scopedProperties =
    scopePropertyId === 'all'
      ? params.properties
      : params.properties.filter((p) => p.id === scopePropertyId);
  const scopedPropIds = new Set(scopedProperties.map((p) => p.id));

  const scopedUnits = params.units.filter((u) =>
    scopePropertyId === 'all' ? true : u.propertyId === scopePropertyId
  );
  const scopedUnitIds = new Set(scopedUnits.map((u) => u.id));

  const propertyMap = new Map(params.properties.map((p) => [p.id, p]));
  const unitMap = new Map(params.units.map((u) => [u.id, u]));
  const tenantMap = new Map<string, Tenant>();
  for (const t of params.tenants) {
    tenantMap.set(t.id, t);
  }
  for (const ex of params.exTenants ?? []) {
    if (!tenantMap.has(ex.id)) {
      tenantMap.set(ex.id, ex);
    }
  }

  const scopeLabel =
    scopePropertyId === 'all'
      ? `All Properties (${scopedProperties.length})`
      : propertyMap.get(scopePropertyId)?.name ?? 'Selected Property';

  // Scoped obligations & ledger entries for target month
  const monthObligations = params.obligations.filter((o) => {
    if (o.billingCycle !== monthIso) return false;
    if (scopePropertyId === 'all') return true;
    return o.propertyId === scopePropertyId || scopedUnitIds.has(o.unitId);
  });

  const monthLedger = params.ledger.filter((entry) => {
    const entryMonth = entry.billingCycleIso || entry.date.slice(0, 7);
    if (entryMonth !== monthIso) return false;
    if (!matchesGstFilter(entry, gstFilter)) return false;
    if (scopePropertyId === 'all') return true;
    return entry.propertyId === scopePropertyId || scopedUnitIds.has(entry.unitId);
  });

  // 1. Income, Expenses & Reversals classification
  const settledIncomeEntries = monthLedger.filter(isSettledIncomeLedgerEntry);
  const expenseEntries = monthLedger.filter(isExpenseLedgerEntry);
  const reversalEntries = monthLedger.filter(isReversalLedgerEntry);

  const collectedFromLedger = settledIncomeEntries.reduce(
    (sum, e) => sum + e.totalAmount,
    0
  );
  const collectedGstRupees = settledIncomeEntries.reduce(
    (sum, e) => sum + Math.max(0, getEntryGstAmount(e)),
    0
  );
  const collectedWithoutGstRupees = settledIncomeEntries.reduce(
    (sum, e) => sum + Math.max(0, getEntryWithoutGstAmount(e)),
    0
  );
  const collectedBaseRentRupees = settledIncomeEntries.reduce(
    (sum, e) => sum + Math.max(0, e.rentAmount),
    0
  );
  const collectedUtilityRupees = settledIncomeEntries.reduce(
    (sum, e) => sum + Math.max(0, e.utilityAmount),
    0
  );

  // Subtract reversals belonging to a receipt outside this month if not already excluded via receiptStatus='reversed'
  const ledgerById = new Map(params.ledger.map((l) => [l.id, l]));
  const crossMonthReversalDeduction = reversalEntries.reduce((sum, rev) => {
    const target = rev.reversesId ? ledgerById.get(rev.reversesId) : undefined;
    const targetMonth = target ? target.billingCycleIso || target.date.slice(0, 7) : null;
    if (!target || targetMonth !== monthIso) {
      return sum + Math.abs(rev.totalAmount);
    }
    return sum;
  }, 0);

  const expensesOutflowRupees = expenseEntries.reduce(
    (sum, e) => sum + Math.max(0, e.totalAmount),
    0
  );
  const expensesGstRupees = expenseEntries.reduce(
    (sum, e) => sum + Math.max(0, getEntryGstAmount(e)),
    0
  );
  const expensesWithoutGstRupees = expenseEntries.reduce(
    (sum, e) => sum + Math.max(0, getEntryWithoutGstAmount(e)),
    0
  );
  const reversalsRupees = reversalEntries.reduce(
    (sum, e) => sum + Math.abs(e.totalAmount),
    0
  );

  // 2. Unit-by-unit Rent Roll
  const obByUnit = new Map<string, RentObligation[]>();
  for (const ob of monthObligations) {
    const list = obByUnit.get(ob.unitId) ?? [];
    list.push(ob);
    obByUnit.set(ob.unitId, list);
  }

  const incomeByUnit = new Map<string, LedgerEntry[]>();
  for (const inc of settledIncomeEntries) {
    const list = incomeByUnit.get(inc.unitId) ?? [];
    list.push(inc);
    incomeByUnit.set(inc.unitId, list);
  }

  const sortedUnits = [...scopedUnits].sort((a, b) => {
    const propA = propertyMap.get(a.propertyId)?.name ?? '';
    const propB = propertyMap.get(b.propertyId)?.name ?? '';
    if (propA !== propB) return propA.localeCompare(propB);
    return a.unitCode.localeCompare(b.unitCode);
  });

  const rentRoll: MonthlyRentRollRow[] = sortedUnits.map((unit) => {
    const prop = propertyMap.get(unit.propertyId);
    const unitObs = obByUnit.get(unit.id) ?? [];
    const unitIncomes = incomeByUnit.get(unit.id) ?? [];
    const activeTenant = unit.tenantId ? tenantMap.get(unit.tenantId) : undefined;
    const obTenant = unitObs[0]?.tenantId ? tenantMap.get(unitObs[0].tenantId) : undefined;
    const resolvedTenant = activeTenant ?? obTenant;

    const unitCollectedLedger = unitIncomes.reduce((s, e) => s + e.totalAmount, 0);
    const unitExpectedObs = unitObs.reduce((s, o) => s + o.amountDue, 0);
    const unitReceivedObs = unitObs.reduce((s, o) => s + o.amountReceived, 0);
    const unitBalanceObs = unitObs.reduce((s, o) => s + o.balance, 0);
    const unitOverpaymentObs = unitObs.reduce((s, o) => s + o.overpaymentCredit, 0);

    const isOccupiedForCycle =
      unit.status !== 'vacant' || unitObs.length > 0 || unitIncomes.length > 0;

    let expectedRupees = unitExpectedObs;
    let collectedRupees = Math.max(unitCollectedLedger, unitReceivedObs);
    let balanceRupees = unitBalanceObs;

    if (unitObs.length === 0 && isOccupiedForCycle && monthIso === currentCycleIso) {
      expectedRupees = calculateProratedRentForMoveIn({
        monthlyRentRupees: unit.monthlyRent,
        billingCycle: monthIso,
        leaseStartIso: resolvedTenant?.leaseStart,
      }).effectiveRentRupees + unit.monthlyMaintenance + unit.utilityPending;
      collectedRupees =
        unitCollectedLedger > 0
          ? unitCollectedLedger
          : unit.status === 'paid'
            ? expectedRupees
            : 0;
      balanceRupees = Math.max(0, expectedRupees - collectedRupees);
    }

    let statusLabel: RentRollStatusLabel = 'Vacant';
    if (!isOccupiedForCycle) {
      statusLabel = 'Vacant';
    } else if (unitObs.length > 0) {
      const anyOverdue = unitObs.some((o) => o.uiStatus === 'overdue' && o.balance > 0);
      const anyPartial = unitObs.some(
        (o) => o.obligationStatus === 'partially_paid' && o.balance > 0
      );
      if (unitBalanceObs <= 0) {
        statusLabel = 'Paid';
      } else if (anyOverdue) {
        statusLabel = 'Overdue';
      } else if (anyPartial) {
        statusLabel = 'Partial';
      } else {
        statusLabel = 'Due Soon';
      }
    } else if (unit.status === 'paid' || (expectedRupees > 0 && balanceRupees === 0)) {
      statusLabel = 'Paid';
    } else if (collectedRupees > 0 && balanceRupees > 0) {
      statusLabel = 'Partial';
    } else if (unit.status === 'overdue') {
      statusLabel = 'Overdue';
    } else {
      statusLabel = 'Due Soon';
    }

    const latestIncome = [...unitIncomes].sort((a, b) => b.date.localeCompare(a.date))[0];
    const paymentSummary = latestIncome
      ? `${latestIncome.date} · ${latestIncome.mode}${latestIncome.referenceId ? ` (${latestIncome.referenceId})` : ''}`
      : isOccupiedForCycle
        ? unitBalanceObs > 0
          ? `Due Day ${unit.dueDayOfMonth}`
          : 'No receipt recorded'
        : 'Vacant unit';

    return {
      unitId: unit.id,
      propertyId: unit.propertyId,
      propertyName: prop?.name ?? 'Estate',
      unitCode: unit.unitCode,
      unitTitle: unit.title,
      tenantName:
        resolvedTenant?.name ??
        latestIncome?.tenantName ??
        (isOccupiedForCycle ? 'Active Tenant' : 'Vacant'),
      isOccupied: isOccupiedForCycle,
      expectedRupees,
      collectedRupees,
      balanceRupees,
      overpaymentCreditRupees: unitOverpaymentObs,
      securityDepositRupees: unit.status !== 'vacant' ? unit.securityDeposit : 0,
      statusLabel,
      paymentSummary,
    };
  });

  // Totals derived cleanly from roll & ledger
  const expectedRentRupees = rentRoll.reduce((s, r) => s + r.expectedRupees, 0);
  const rawCollectedTotal =
    gstFilter === 'all'
      ? Math.max(
          collectedFromLedger,
          monthObligations.reduce((s, o) => s + o.amountReceived, 0)
        )
      : collectedFromLedger;
  const collectedRentRupees = Math.max(0, rawCollectedTotal - crossMonthReversalDeduction);
  const pendingDuesRupees = rentRoll.reduce((s, r) => s + r.balanceRupees, 0);
  const netOperatingCashflowRupees = collectedRentRupees - expensesOutflowRupees;
  const securityDepositsHeldRupees = scopedUnits
    .filter((u) => u.status !== 'vacant')
    .reduce((s, u) => s + Math.max(0, u.securityDeposit), 0);
  const collectionRatePct =
    expectedRentRupees > 0
      ? Math.round((collectedRentRupees / expectedRentRupees) * 100)
      : collectedRentRupees > 0
        ? 100
        : 0;

  // 3. Property-Wise Summary
  const propertySummaries: PropertyMonthlySummary[] = scopedProperties
    .filter((p) => scopedPropIds.has(p.id))
    .map((prop) => {
      const propUnits = scopedUnits.filter((u) => u.propertyId === prop.id);
      const propRoll = rentRoll.filter((r) => r.propertyId === prop.id);
      const propExpenses = expenseEntries
        .filter((e) => e.propertyId === prop.id)
        .reduce((s, e) => s + Math.max(0, e.totalAmount), 0);
      const propIncomeDirect = settledIncomeEntries
        .filter((e) => e.propertyId === prop.id)
        .reduce((s, e) => s + e.totalAmount, 0);
      const propCrossMonthReversalDeduction = reversalEntries
        .filter((rev) => rev.propertyId === prop.id)
        .reduce((sum, rev) => {
          const target = rev.reversesId ? ledgerById.get(rev.reversesId) : undefined;
          const targetMonth = target ? target.billingCycleIso || target.date.slice(0, 7) : null;
          if (!target || targetMonth !== monthIso) {
            return sum + Math.abs(rev.totalAmount);
          }
          return sum;
        }, 0);
      const propExpected = propRoll.reduce((s, r) => s + r.expectedRupees, 0);
      const rawPropCollected = Math.max(
        propIncomeDirect,
        propRoll.reduce((s, r) => s + r.collectedRupees, 0)
      );
      const propCollected = Math.max(0, rawPropCollected - propCrossMonthReversalDeduction);
      const propPending = propRoll.reduce((s, r) => s + r.balanceRupees, 0);
      const propDeposits = propUnits
        .filter((u) => u.status !== 'vacant')
        .reduce((s, u) => s + Math.max(0, u.securityDeposit), 0);

      return {
        propertyId: prop.id,
        propertyName: prop.name,
        city: prop.city,
        totalUnits: propUnits.length,
        occupiedUnits: propUnits.filter((u) => u.status !== 'vacant').length,
        expectedRupees: propExpected,
        collectedRupees: propCollected,
        pendingRupees: propPending,
        expensesRupees: propExpenses,
        netCashflowRupees: propCollected - propExpenses,
        depositsHeldRupees: propDeposits,
      };
    });

  // 4. Expense Category Rollup
  const catMap = new Map<string, ExpenseCategorySummary>();
  for (const exp of expenseEntries) {
    const label =
      exp.vendorCategory === 'Other' && exp.vendorCategoryComments
        ? `Other (${exp.vendorCategoryComments})`
        : exp.vendorCategory || exp.entryType;
    const prev = catMap.get(label) ?? { category: label, entryCount: 0, amountRupees: 0 };
    prev.entryCount += 1;
    prev.amountRupees += Math.max(0, exp.totalAmount);
    catMap.set(label, prev);
  }
  const expenseCategories = Array.from(catMap.values()).sort(
    (a, b) => b.amountRupees - a.amountRupees
  );

  // 5. Full Clean Transaction Register (chronological order for books)
  const transactions: MonthlyTransactionRow[] = [...monthLedger]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((entry) => {
      const unit = unitMap.get(entry.unitId);
      const prop = propertyMap.get(entry.propertyId);
      const isExp = isExpenseLedgerEntry(entry);
      const isRev = isReversalLedgerEntry(entry);
      const isVoidedOriginal = !isExp && !isRev && entry.receiptStatus === 'reversed';

      const kind: MonthlyTransactionRow['kind'] = isRev
        ? 'reversal'
        : isExp
          ? 'expense'
          : isVoidedOriginal
            ? 'reversed_void'
            : 'income';

      const categoryLabel = isExp
        ? entry.vendorCategory === 'Other' && entry.vendorCategoryComments
          ? `Other (${entry.vendorCategoryComments})`
          : entry.vendorCategory || entry.entryType
        : isRev
          ? 'Reversal'
          : isVoidedOriginal
            ? 'Voided Receipt'
            : entry.entryType;

      const hasGst = entryHasGst(entry);
      const gstRateVal = hasGst ? Math.max(0, Number(entry.gstRate || 0)) : 0;
      const absGst = Math.abs(getEntryGstAmount(entry));
      const absWithoutGst = Math.abs(getEntryWithoutGstAmount(entry));

      const signedAmountRupees = isExp
        ? -Math.abs(entry.totalAmount)
        : isRev
          ? -Math.abs(entry.totalAmount)
          : entry.totalAmount;
      const signedWithoutGstRupees = isExp
        ? -absWithoutGst
        : isRev
          ? -absWithoutGst
          : absWithoutGst;
      const signedGstRupees = isExp ? -absGst : isRev ? -absGst : absGst;

      return {
        id: entry.id,
        date: entry.date,
        kind,
        entryType: entry.entryType,
        categoryLabel,
        unitCode: unit?.unitCode ?? 'Estate',
        propertyName: prop?.name ?? 'Portfolio',
        partyName: entry.tenantName,
        mode: entry.mode,
        referenceId: entry.referenceId || '—',
        rentRupees: entry.rentAmount,
        utilityRupees: entry.utilityAmount,
        gstApplicable: hasGst,
        gstRate: gstRateVal,
        signedWithoutGstRupees,
        signedGstRupees,
        signedAmountRupees,
        notes: entry.notes || '',
      };
    });

  const occupiedCount = scopedUnits.filter((u) => u.status !== 'vacant').length;

  return {
    monthIso,
    monthLabel: formatBillingCycleLabel(monthIso),
    generatedAtIso,
    generatedDateIso,
    portfolioName: params.landlordProfile?.name || 'My Rental Portfolio',
    upiId: params.landlordProfile?.upiId || '',
    gstin: params.landlordProfile?.gstin?.trim().toUpperCase() || '',
    gstLegalName: params.landlordProfile?.gstLegalName?.trim() || '',
    gstFilter,
    gstFilterLabel,
    scopePropertyId,
    scopeLabel,
    summary: {
      expectedRentRupees,
      collectedRentRupees,
      collectedWithoutGstRupees,
      collectedGstRupees,
      collectedBaseRentRupees,
      collectedUtilityRupees,
      pendingDuesRupees,
      expensesOutflowRupees,
      expensesWithoutGstRupees,
      expensesGstRupees,
      netOperatingCashflowRupees,
      collectionRatePct,
      securityDepositsHeldRupees,
      reversalsCount: reversalEntries.length,
      reversalsRupees,
      totalUnits: scopedUnits.length,
      occupiedUnits: occupiedCount,
      vacantUnits: Math.max(0, scopedUnits.length - occupiedCount),
      incomeReceiptCount: settledIncomeEntries.length,
      expenseEntryCount: expenseEntries.length,
    },
    propertySummaries,
    rentRoll,
    expenseCategories,
    transactions,
  };
}
