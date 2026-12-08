import type {
  LandlordProfile,
  LedgerEntry,
  ObligationLifecycleStatus,
  PaymentMode,
  Property,
  RentObligation,
  RentStatus,
  Unit,
} from '../types/assetTrack.ts';

/**
 * Proposed grace boundary flagged for product confirmation:
 * - Example with dueDayOfMonth = 5:
 *   - 5th–9th (days 0..4 from due date, 5 days inclusive) => Amber (Due / Grace Window)
 *   - 10th onwards (day >= 5 from due date) => Red (Overdue)
 */
export const PROPOSED_GRACE_POLICY = {
  graceWindowDaysInclusive: 5,
  exampleDueDay: 5,
  amberRangeExample: '5th–9th',
  redStartsExample: '10th',
  requiresProductConfirmation: true,
} as const;

const MS_PER_DAY = 86_400_000;

export function parseIsoDateOnly(iso: string): { year: number; month: number; day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!match) {
    throw new Error(`Invalid ISO date-only string "${iso}". Expected YYYY-MM-DD.`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() + 1 !== month ||
    utc.getUTCDate() !== day
  ) {
    throw new Error(`Non-existent calendar date "${iso}".`);
  }
  return { year, month, day };
}

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error(`Invalid month "${month}".`);
  }
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

export function formatDateOnlyUtc(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function diffDaysDateOnly(laterIso: string, earlierIso: string): number {
  const a = parseIsoDateOnly(laterIso);
  const b = parseIsoDateOnly(earlierIso);
  const aEpochDays = Math.floor(Date.UTC(a.year, a.month - 1, a.day) / MS_PER_DAY);
  const bEpochDays = Math.floor(Date.UTC(b.year, b.month - 1, b.day) / MS_PER_DAY);
  return aEpochDays - bEpochDays;
}

export function addDaysDateOnly(iso: string, deltaDays: number): string {
  const { year, month, day } = parseIsoDateOnly(iso);
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return formatDateOnlyUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/**
 * Converts a Date or ISO timestamp to a YYYY-MM-DD date-only string
 * in the target IANA timezone (defaulting to Asia/Kolkata for India-first rent rules).
 */
export function toDateOnlyInTimeZone(
  input: Date | string,
  timeZone = 'Asia/Kolkata'
): string {
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.trim())) {
    parseIsoDateOnly(input.trim());
    return input.trim();
  }
  const dateObj = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(dateObj.getTime())) {
    throw new Error(`Invalid timestamp "${String(input)}".`);
  }
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(dateObj);
  const y = parts.find((p) => p.type === 'year')?.value;
  const m = parts.find((p) => p.type === 'month')?.value;
  const d = parts.find((p) => p.type === 'day')?.value;
  if (!y || !m || !d) {
    throw new Error(`Unable to resolve date in timezone "${timeZone}".`);
  }
  return `${y}-${m}-${d}`;
}

/**
 * Validates that Monthly Rent Due Day is an integer day of the month (1–31).
 */
export function validateDueDayOfMonth(day: number): number {
  if (!Number.isInteger(day) || day < 1 || day > 31) {
    throw new Error('Monthly Rent Due Day must be a valid day of the month between 1 and 31.');
  }
  return day;
}

/**
 * Shifts a YYYY-MM billing cycle backward or forward by deltaMonths without upper/lower limits.
 */
export function shiftBillingCycle(billingCycle: string, deltaMonths: number): string {
  const match = /^(\d{4})-(\d{2})$/.exec(billingCycle.trim());
  if (!match) {
    throw new Error(`Invalid billingCycle "${billingCycle}". Expected YYYY-MM.`);
  }
  const year = Number(match[1]);
  const monthIdx = Number(match[2]) - 1;
  const dt = new Date(Date.UTC(year, monthIdx + deltaMonths, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * Adds deltaMonths to a YYYY-MM-DD date while safely clamping month-end days
 * (e.g., 2026-03-31 + 11 months => 2027-02-28 instead of overflowing to 2027-03-03).
 */
export function addMonthsDateOnly(iso: string, deltaMonths: number): string {
  const parsed = parseIsoDateOnly(iso);
  const targetFirst = new Date(Date.UTC(parsed.year, parsed.month - 1 + deltaMonths, 1));
  const targetYear = targetFirst.getUTCFullYear();
  const targetMonth = targetFirst.getUTCMonth() + 1;
  const clampedDay = Math.min(parsed.day, daysInMonth(targetYear, targetMonth));
  return formatDateOnlyUtc(targetYear, targetMonth, clampedDay);
}

/**
 * Selects the target RentObligation when recording a payment for a unit on a chosen billing cycle.
 * Always prefers an obligation matching the exact selected cycle first, before falling back to
 * the oldest open unpaid balance.
 */
export function selectPaymentTargetObligation(params: {
  obligations: RentObligation[];
  unitId: string;
  selectedCycleIso: string;
}): RentObligation | null {
  const unitObs = params.obligations.filter((o) => o.unitId === params.unitId);
  if (unitObs.length === 0) return null;

  const exactCycle = unitObs.find((o) => o.billingCycle === params.selectedCycleIso);
  if (exactCycle) return exactCycle;

  const oldestOpen = [...unitObs]
    .filter((o) => o.balance > 0)
    .sort((a, b) => a.billingCycle.localeCompare(b.billingCycle))[0];
  return oldestOpen ?? null;
}

/**
 * Resolves the historical tenant for a receipt entry without leaking a newer occupant's PAN/phone.
 */
export function resolveReceiptTenant<
  T extends { id: string; name: string; unitId: string; lastUnitId?: string }
>(params: {
  entry: Pick<LedgerEntry, 'tenantId' | 'tenantName' | 'unitId' | 'entryKind' | 'entryType'>;
  unit: { tenantId: string | null } | null;
  tenants: T[];
  exTenants: T[];
}): T | null {
  const { entry, unit, tenants, exTenants } = params;
  if (
    entry.entryKind === 'expense' ||
    entry.entryType === 'Maintenance Expense' ||
    entry.entryType === 'Utility Bill'
  ) {
    return null;
  }

  const allTenants = [...tenants, ...exTenants];
  if (entry.tenantId) {
    const byId = allTenants.find((t) => t.id === entry.tenantId);
    if (byId) return byId;
  }

  const normalizedEntryName = entry.tenantName.trim().toLowerCase();
  if (normalizedEntryName) {
    const sameUnitAndName = allTenants.find(
      (t) =>
        t.name.trim().toLowerCase() === normalizedEntryName &&
        (t.unitId === entry.unitId || t.lastUnitId === entry.unitId)
    );
    if (sameUnitAndName) return sameUnitAndName;

    const byName = allTenants.find((t) => t.name.trim().toLowerCase() === normalizedEntryName);
    if (byName) return byName;
  }

  // Only fall back to current unit tenant if entry has no tenantName or matches them
  if (unit?.tenantId) {
    const active = tenants.find((t) => t.id === unit.tenantId) ?? null;
    if (active && (!normalizedEntryName || active.name.trim().toLowerCase() === normalizedEntryName)) {
      return active;
    }
  }
  return null;
}

/**
 * Unified per-unit expected rent calculation for any YYYY-MM billing cycle.
 * Guarantees 100% consistency between Home KPI card, 6-Month Cashflow Chart, and Monthly Books:
 * - Uses obligation.amountDue for units that have an obligation in `monthIso`.
 * - For occupied units WITHOUT an obligation in `monthIso` (only when `monthIso === currentCycleIso`),
 *   adds prorated move-in rent + monthlyMaintenance + utilityPending.
 */
export function computePortfolioCycleMetrics(params: {
  monthIso: string;
  currentCycleIso: string;
  units: Array<{
    id: string;
    monthlyRent: number;
    monthlyMaintenance: number;
    utilityPending: number;
    status: RentStatus;
    tenantId: string | null;
  }>;
  tenants: Array<{ id: string; leaseStart?: string }>;
  obligations: RentObligation[];
}): {
  expectedRent: number;
  pendingFromObligations: number;
  uncoveredOccupiedCount: number;
} {
  const { monthIso, currentCycleIso, units, tenants, obligations } = params;
  const tenantMap = new Map(tenants.map((t) => [t.id, t]));
  const monthObs = obligations.filter((o) => o.billingCycle === monthIso);
  const obByUnit = new Map<string, RentObligation[]>();
  for (const ob of monthObs) {
    const arr = obByUnit.get(ob.unitId) ?? [];
    arr.push(ob);
    obByUnit.set(ob.unitId, arr);
  }

  let expectedRent = 0;
  let pendingFromObligations = 0;
  let uncoveredOccupiedCount = 0;

  // Include obligations for units (even if tenant later moved out)
  const coveredUnitIds = new Set<string>();
  for (const [unitId, unitObs] of obByUnit.entries()) {
    coveredUnitIds.add(unitId);
    for (const ob of unitObs) {
      expectedRent += ob.amountDue;
      pendingFromObligations += ob.balance;
    }
  }

  if (monthIso === currentCycleIso) {
    for (const unit of units) {
      if (unit.status === 'vacant') continue;
      if (coveredUnitIds.has(unit.id)) continue;
      uncoveredOccupiedCount += 1;
      const tenant = unit.tenantId ? tenantMap.get(unit.tenantId) : undefined;
      const prorated = calculateProratedRentForMoveIn({
        monthlyRentRupees: unit.monthlyRent,
        billingCycle: monthIso,
        leaseStartIso: tenant?.leaseStart,
      });
      const fallbackDue =
        prorated.effectiveRentRupees +
        (unit.monthlyMaintenance || 0) +
        (unit.utilityPending || 0);
      expectedRent += fallbackDue;
      if (unit.status !== 'paid') {
        pendingFromObligations += fallbackDue;
      }
    }
  }

  return { expectedRent, pendingFromObligations, uncoveredOccupiedCount };
}

/**
 * Calculates proportional monthly rent when a tenant moves in partway through a month.
 * Security deposits are never part of monthly rent or dues.
 */
export function calculateProratedRentForMoveIn(params: {
  monthlyRentRupees: number;
  billingCycle: string;
  leaseStartIso?: string;
}): {
  effectiveRentRupees: number;
  isProrated: boolean;
  occupiedDays: number;
  totalDaysInCycle: number;
} {
  const safeMonthlyRent = Math.max(0, Math.round(params.monthlyRentRupees));
  const match = /^(\d{4})-(\d{2})$/.exec(params.billingCycle.trim());
  if (!match) {
    throw new Error(`Invalid billingCycle "${params.billingCycle}". Expected YYYY-MM.`);
  }
  const cycleYear = Number(match[1]);
  const cycleMonth = Number(match[2]);
  const totalDaysInCycle = daysInMonth(cycleYear, cycleMonth);

  if (!params.leaseStartIso || !/^\d{4}-\d{2}-\d{2}$/.test(params.leaseStartIso.trim())) {
    return {
      effectiveRentRupees: safeMonthlyRent,
      isProrated: false,
      occupiedDays: totalDaysInCycle,
      totalDaysInCycle,
    };
  }

  const parsedStart = parseIsoDateOnly(params.leaseStartIso);
  const startCycle = `${String(parsedStart.year).padStart(4, '0')}-${String(parsedStart.month).padStart(2, '0')}`;

  if (startCycle > params.billingCycle.trim()) {
    return {
      effectiveRentRupees: 0,
      isProrated: true,
      occupiedDays: 0,
      totalDaysInCycle,
    };
  }

  if (startCycle === params.billingCycle.trim() && parsedStart.day > 1) {
    const occupiedDays = Math.max(1, totalDaysInCycle - parsedStart.day + 1);
    const effectiveRentRupees = Math.round((safeMonthlyRent * occupiedDays) / totalDaysInCycle);
    return {
      effectiveRentRupees,
      isProrated: true,
      occupiedDays,
      totalDaysInCycle,
    };
  }

  return {
    effectiveRentRupees: safeMonthlyRent,
    isProrated: false,
    occupiedDays: totalDaysInCycle,
    totalDaysInCycle,
  };
}

/**
 * Resolves the due date YYYY-MM-DD for a YYYY-MM billing cycle,
 * safely clamping dueDayOfMonth (1–31) to the last valid calendar day (Feb 28/29, 30-day months, etc.).
 */
export function resolveCycleDueDate(billingCycle: string, dueDayOfMonth: number): string {
  const match = /^(\d{4})-(\d{2})$/.exec(billingCycle.trim());
  if (!match) {
    throw new Error(`Invalid billingCycle "${billingCycle}". Expected YYYY-MM.`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const maxDay = daysInMonth(year, month);
  const safeDay = Math.max(1, Math.min(Math.trunc(dueDayOfMonth), maxDay));
  return formatDateOnlyUtc(year, month, safeDay);
}

export function formatBillingCycleLabel(billingCycle: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(billingCycle.trim());
  if (!match) return billingCycle;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const idx = Number(match[2]) - 1;
  return idx >= 0 && idx < 12 ? `${months[idx]} ${match[1]}` : billingCycle;
}

export interface RentDueEvaluation {
  obligationStatus: ObligationLifecycleStatus;
  uiStatus: RentStatus;
  tone: 'green' | 'amber' | 'red';
  balancePaise: number;
  overpaymentPaise: number;
  daysFromDue: number;
  dueInDays?: number;
  overdueDays?: number;
  inGraceWindow: boolean;
  graceEndsOnIso: string;
  overdueStartsOnIso: string;
  graceDaysRemaining: number;
  proposedPolicyFlag: boolean;
}

/**
 * Centralised Rent Due / Grace / Overdue evaluator.
 * - Marks 'paid' (green) ONLY when receivedPaise >= principalPaise.
 * - While balance > 0:
 *   - Before due date (daysFromDue < 0): 'upcoming' (still amber 'due_soon' badge in priority queue when near due).
 *   - Grace window: daysFromDue in [0, graceWindowDays - 1] (proposed: 5th–9th for due day 5) -> Amber ('due' or 'partially_paid').
 *   - Past grace window: daysFromDue >= graceWindowDays (proposed: 10th+ for due day 5) -> Red ('overdue').
 */
export function evaluateRentDueStatus(params: {
  dueDateIso: string;
  referenceDateIso: string;
  principalPaise: number;
  receivedPaise: number;
  graceWindowDays?: number;
}): RentDueEvaluation {
  const {
    dueDateIso,
    referenceDateIso,
    principalPaise,
    receivedPaise,
    graceWindowDays = PROPOSED_GRACE_POLICY.graceWindowDaysInclusive,
  } = params;

  const safePrincipal = Math.max(0, Math.round(principalPaise));
  const safeReceived = Math.max(0, Math.round(receivedPaise));
  const balancePaise = Math.max(0, safePrincipal - safeReceived);
  const overpaymentPaise = Math.max(0, safeReceived - safePrincipal);

  const daysFromDue = diffDaysDateOnly(referenceDateIso, dueDateIso);
  const graceEndsOnIso = addDaysDateOnly(dueDateIso, Math.max(0, graceWindowDays - 1));
  const overdueStartsOnIso = addDaysDateOnly(dueDateIso, graceWindowDays);

  if (balancePaise === 0) {
    return {
      obligationStatus: 'paid',
      uiStatus: 'paid',
      tone: 'green',
      balancePaise: 0,
      overpaymentPaise,
      daysFromDue,
      inGraceWindow: false,
      graceEndsOnIso,
      overdueStartsOnIso,
      graceDaysRemaining: 0,
      proposedPolicyFlag: PROPOSED_GRACE_POLICY.requiresProductConfirmation,
    };
  }

  if (daysFromDue >= graceWindowDays) {
    return {
      obligationStatus: 'overdue',
      uiStatus: 'overdue',
      tone: 'red',
      balancePaise,
      overpaymentPaise: 0,
      daysFromDue,
      overdueDays: daysFromDue,
      inGraceWindow: false,
      graceEndsOnIso,
      overdueStartsOnIso,
      graceDaysRemaining: 0,
      proposedPolicyFlag: PROPOSED_GRACE_POLICY.requiresProductConfirmation,
    };
  }

  if (daysFromDue >= 0) {
    return {
      obligationStatus: safeReceived > 0 ? 'partially_paid' : 'due',
      uiStatus: 'due_soon',
      tone: 'amber',
      balancePaise,
      overpaymentPaise: 0,
      daysFromDue,
      dueInDays: 0,
      inGraceWindow: true,
      graceEndsOnIso,
      overdueStartsOnIso,
      graceDaysRemaining: Math.max(0, graceWindowDays - 1 - daysFromDue),
      proposedPolicyFlag: PROPOSED_GRACE_POLICY.requiresProductConfirmation,
    };
  }

  return {
    obligationStatus: safeReceived > 0 ? 'partially_paid' : 'upcoming',
    uiStatus: 'due_soon',
    tone: 'amber',
    balancePaise,
    overpaymentPaise: 0,
    daysFromDue,
    dueInDays: Math.abs(daysFromDue),
    inGraceWindow: false,
    graceEndsOnIso,
    overdueStartsOnIso,
    graceDaysRemaining: graceWindowDays,
    proposedPolicyFlag: PROPOSED_GRACE_POLICY.requiresProductConfirmation,
  };
}

/**
 * Builds an obligation strictly from rent (prorated if mid-month move-in) + applicable utility & maintenance charges.
 * Security deposit is strictly excluded from rent dues.
 */
export function buildRentObligationFromLease(params: {
  id: string;
  organisationId?: string;
  propertyId: string;
  unitId: string;
  leaseId: string;
  tenantId: string;
  billingCycle: string;
  dueDayOfMonth: number;
  monthlyRentRupees: number;
  utilityShareRupees?: number;
  maintenanceRupees?: number;
  leaseStartIso?: string;
  referenceDateIso?: string;
}): RentObligation {
  const dueDate = resolveCycleDueDate(params.billingCycle, params.dueDayOfMonth);
  const refDate = params.referenceDateIso ?? toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
  const proration = calculateProratedRentForMoveIn({
    monthlyRentRupees: params.monthlyRentRupees,
    billingCycle: params.billingCycle,
    leaseStartIso: params.leaseStartIso,
  });
  const amountDue =
    proration.effectiveRentRupees +
    Math.max(0, params.utilityShareRupees ?? 0) +
    Math.max(0, params.maintenanceRupees ?? 0);

  const evaluation = evaluateRentDueStatus({
    dueDateIso: dueDate,
    referenceDateIso: refDate,
    principalPaise: Math.round(amountDue * 100),
    receivedPaise: 0,
  });

  return {
    id: params.id,
    organisationId: params.organisationId,
    propertyId: params.propertyId,
    unitId: params.unitId,
    leaseId: params.leaseId,
    tenantId: params.tenantId,
    billingCycle: params.billingCycle,
    dueDate,
    amountDue,
    amountReceived: 0,
    balance: evaluation.balancePaise / 100,
    overpaymentCredit: 0,
    obligationStatus: evaluation.obligationStatus,
    uiStatus: evaluation.uiStatus,
    paymentCount: 0,
    ...(proration.isProrated ? { isProrated: true } : {}),
  };
}

export function reconcileObligationWithPayments(params: {
  obligation: RentObligation;
  entries: ReadonlyArray<LedgerEntry>;
  referenceDateIso: string;
  graceWindowDays?: number;
}): {
  obligation: RentObligation;
  evaluation: RentDueEvaluation;
} {
  const { obligation, entries, referenceDateIso, graceWindowDays } = params;
  const cycleLabel = formatBillingCycleLabel(obligation.billingCycle);

  const activePayments = entries.filter((entry) => {
    const matchesObligation = entry.obligationId
      ? entry.obligationId === obligation.id
      : entry.unitId === obligation.unitId && entry.billingCycle === cycleLabel;
    if (!matchesObligation) return false;
    if (entry.entryType === 'Maintenance Expense' || entry.entryType === 'Utility Bill') {
      return false;
    }
    if (entry.entryKind === 'reversal') return false;
    if (entry.receiptStatus === 'reversed') return false;
    return entry.status === 'paid';
  });

  const receivedPaise = activePayments.reduce((sum, p) => {
    const gstPart = typeof p.gstAmount === 'number' && p.gstAmount > 0 ? p.gstAmount : 0;
    const principalRupees = Math.max(0, p.totalAmount - gstPart);
    return sum + Math.round(principalRupees * 100);
  }, 0);
  const principalPaise = Math.round(obligation.amountDue * 100);

  const evaluation = evaluateRentDueStatus({
    dueDateIso: obligation.dueDate,
    referenceDateIso,
    principalPaise,
    receivedPaise,
    graceWindowDays,
  });

  return {
    obligation: {
      ...obligation,
      amountReceived: receivedPaise / 100,
      balance: evaluation.balancePaise / 100,
      overpaymentCredit: evaluation.overpaymentPaise / 100,
      obligationStatus: evaluation.obligationStatus,
      uiStatus: evaluation.uiStatus,
      paymentCount: activePayments.length,
    },
    evaluation,
  };
}

export interface DuplicateDetectionResult {
  kind: 'none' | 'exact_submission' | 'duplicate_reference' | 'likely_duplicate';
  shouldBlock: boolean;
  reason?: string;
  conflictingEntry?: LedgerEntry;
}

/**
 * Prevents duplicate submissions via submissionId idempotency key and flags
 * likely duplicates (same reference or same unit + amount + method within ±3 days).
 */
export function detectDuplicateOrLikelyDuplicatePayment(params: {
  submissionId?: string;
  unitId: string;
  obligationId?: string;
  amountRupees: number;
  mode: PaymentMode;
  paidOnDate: string;
  referenceId?: string;
  existingEntries: ReadonlyArray<LedgerEntry>;
}): DuplicateDetectionResult {
  const {
    submissionId,
    unitId,
    obligationId,
    amountRupees,
    mode,
    paidOnDate,
    referenceId = '',
    existingEntries,
  } = params;

  const activeEntries = existingEntries.filter(
    (e) =>
      (e.entryType === 'Rent & Utility' || e.entryType === 'Advance Rent') &&
      e.entryKind !== 'reversal' &&
      e.receiptStatus !== 'reversed' &&
      e.status === 'paid'
  );

  if (submissionId) {
    const exactSub = activeEntries.find((e) => e.submissionId === submissionId);
    if (exactSub) {
      return {
        kind: 'exact_submission',
        shouldBlock: true,
        reason: 'This payment submission was already recorded (duplicate submission blocked).',
        conflictingEntry: exactSub,
      };
    }
  }

  const normalizedRef = referenceId.trim().toLowerCase();
  if (normalizedRef.length >= 3) {
    const refMatch = activeEntries.find(
      (e) => e.referenceId.trim().toLowerCase() === normalizedRef
    );
    if (refMatch) {
      return {
        kind: 'duplicate_reference',
        shouldBlock: false,
        reason: `Reference "${referenceId.trim()}" already exists on an active ${refMatch.mode} entry dated ${refMatch.date}.`,
        conflictingEntry: refMatch,
      };
    }
  }

  const targetPaise = Math.round(amountRupees * 100);
  const likelyMatch = activeEntries.find((e) => {
    const sameTarget = obligationId ? e.obligationId === obligationId || e.unitId === unitId : e.unitId === unitId;
    if (!sameTarget) return false;
    if (Math.round(e.totalAmount * 100) !== targetPaise) return false;
    if (e.mode !== mode) return false;
    try {
      const dayDelta = Math.abs(diffDaysDateOnly(paidOnDate, e.date));
      return dayDelta <= 3;
    } catch {
      return e.date === paidOnDate;
    }
  });

  if (likelyMatch) {
    return {
      kind: 'likely_duplicate',
      shouldBlock: false,
      reason: `Likely duplicate: ₹${amountRupees.toLocaleString('en-IN')} via ${mode} was already recorded on ${likelyMatch.date}.`,
      conflictingEntry: likelyMatch,
    };
  }

  return { kind: 'none', shouldBlock: false };
}

/**
 * Normalizes a tenant phone number to digits-only international format for https://wa.me/<number>.
 * Default country code +91 for 10-digit Indian mobile numbers.
 */
export function formatInternationalPhoneForWaMe(rawPhone: string): string | null {
  const digits = rawPhone.replace(/\D/g, '');
  if (!digits) return null;
  // 10-digit Indian mobile number starting 6-9
  if (/^[6-9]\d{9}$/.test(digits)) {
    return `91${digits}`;
  }
  // 0-prefixed 11-digit domestic Indian number
  if (/^0[6-9]\d{9}$/.test(digits)) {
    return `91${digits.slice(1)}`;
  }
  // 12-digit +91 Indian number
  if (/^91[6-9]\d{9}$/.test(digits)) {
    return digits;
  }
  // General E.164 length (8..15 digits) without leading 0
  if (/^[1-9]\d{7,14}$/.test(digits)) {
    return digits;
  }
  return null;
}

function formatInrSimple(amount: number): string {
  return `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(Math.abs(amount))}`;
}

function formatDateReadableIndian(iso: string): string {
  const { year, month, day } = parseIsoDateOnly(iso);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${String(day).padStart(2, '0')} ${months[month - 1]} ${year}`;
}

/**
 * Builds an NPCI-compliant UPI deep link (`upi://pay?...`) for one-tap payment
 * via GPay, PhonePe, Paytm, BHIM, or any UPI app.
 * Returns null if the UPI ID is missing or malformed.
 */
export function buildUpiPaymentLink(params: {
  upiId?: string;
  payeeName?: string;
  amountRupees?: number;
  transactionNote?: string;
}): string | null {
  const cleanUpi = (params.upiId ?? '').trim();
  if (!cleanUpi || !/^[^\s@]+@[^\s@]+$/.test(cleanUpi)) {
    return null;
  }

  const queryParts: string[] = [`pa=${encodeURIComponent(cleanUpi)}`];

  const cleanPayee = (params.payeeName ?? 'Landlord').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (cleanPayee) {
    queryParts.push(`pn=${encodeURIComponent(cleanPayee)}`);
  }

  if (
    typeof params.amountRupees === 'number' &&
    Number.isFinite(params.amountRupees) &&
    params.amountRupees > 0
  ) {
    const rounded = Math.round(params.amountRupees * 100) / 100;
    const amStr = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
    queryParts.push(`am=${encodeURIComponent(amStr)}`);
  }

  queryParts.push('cu=INR');

  const cleanNote = (params.transactionNote ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 50);
  if (cleanNote) {
    queryParts.push(`tn=${encodeURIComponent(cleanNote)}`);
  }

  return `upi://pay?${queryParts.join('&')}`;
}

export function buildWhatsAppReminderDraft(params: {
  tenantName: string;
  propertyName: string;
  unitCode: string;
  unitTitle?: string;
  dueDateIso: string;
  balanceRupees: number;
  billingCycleLabel?: string;
  landlordName: string;
  upiId?: string;
}): string {
  const firstName = params.tenantName.trim().split(/\s+/)[0] || params.tenantName;
  const dueReadable = formatDateReadableIndian(params.dueDateIso);
  const balanceText = formatInrSimple(params.balanceRupees);
  const cycleText = params.billingCycleLabel ? ` (${params.billingCycleLabel})` : '';
  const propertyUnitLine = `${params.propertyName} — ${params.unitCode}${params.unitTitle ? ` (${params.unitTitle})` : ''}`;

  const upiLink = buildUpiPaymentLink({
    upiId: params.upiId,
    payeeName: params.landlordName,
    amountRupees: params.balanceRupees,
    transactionNote: `Rent ${params.unitCode}${params.billingCycleLabel ? ` ${params.billingCycleLabel}` : ''}`,
  });

  const paymentLines = params.upiId
    ? [
        `Please remit via UPI (${params.upiId}) or bank transfer and share your payment reference so we can record it.`,
        ...(upiLink ? [`Pay directly via UPI: ${upiLink}`] : []),
      ]
    : ['Please share your payment reference once remitted so we can record it.'];

  return [
    `Namaste ${firstName},`,
    '',
    `Rent payment reminder${cycleText} for ${propertyUnitLine}:`,
    `• Tenant: ${params.tenantName}`,
    `• Due Date: ${dueReadable}`,
    `• Outstanding Balance: ${balanceText}`,
    '',
    ...paymentLines,
    '',
    'Regards,',
    params.landlordName,
  ].join('\n');
}

export function buildWhatsAppClickToChatUrl(rawPhone: string, message: string): string | null {
  const intl = formatInternationalPhoneForWaMe(rawPhone);
  if (!intl) return null;
  return `https://wa.me/${intl}?text=${encodeURIComponent(message)}`;
}

/**
 * Resolves the best WhatsApp-capable phone number for a tenant:
 * prefers a contact labeled WhatsApp, then primary contact, then first valid contact, then legacy phone.
 */
export function resolvePreferredTenantWhatsAppPhone(
  tenant?: {
    phone?: string;
    contactNumbers?: Array<{
      phoneE164?: string;
      phone?: string;
      label?: string;
      isPrimary?: boolean;
    }>;
  } | null
): string | null {
  if (!tenant) return null;
  const contacts = Array.isArray(tenant.contactNumbers) ? tenant.contactNumbers : [];
  const getPhone = (c: { phoneE164?: string; phone?: string }): string =>
    (c.phoneE164 ?? c.phone ?? '').trim();

  const whatsappLabeled = contacts.find((c) => {
    const p = getPhone(c);
    return /whatsapp/i.test(c.label ?? '') && Boolean(p && formatInternationalPhoneForWaMe(p));
  });
  if (whatsappLabeled) return getPhone(whatsappLabeled);

  const primary = contacts.find((c) => {
    const p = getPhone(c);
    return Boolean(c.isPrimary && p && formatInternationalPhoneForWaMe(p));
  });
  if (primary) return getPhone(primary);

  const firstValid = contacts.find((c) => {
    const p = getPhone(c);
    return Boolean(p && formatInternationalPhoneForWaMe(p));
  });
  if (firstValid) return getPhone(firstValid);

  if (tenant.phone && formatInternationalPhoneForWaMe(tenant.phone)) {
    return tenant.phone;
  }
  return null;
}

/**
 * Builds a WhatsApp share URL. Targets the tenant's phone directly when available,
 * otherwise falls back to WhatsApp's contact picker (`https://wa.me/?text=...`).
 */
export function buildWhatsAppShareUrl(
  rawPhone: string | null | undefined,
  message: string
): string {
  if (rawPhone) {
    const direct = buildWhatsAppClickToChatUrl(rawPhone, message);
    if (direct) return direct;
  }
  return `https://wa.me/?text=${encodeURIComponent(message)}`;
}

/**
 * Formats a concise, HRA-ready WhatsApp rent receipt for one-tap sharing with a tenant.
 */
export function buildWhatsAppRentReceiptDraft(params: {
  entry: LedgerEntry;
  unit?: Unit;
  property?: Property;
  tenantName?: string;
  landlordProfile: LandlordProfile;
}): string {
  const { entry, unit, property, landlordProfile } = params;
  const tenantDisplay = params.tenantName?.trim() || entry.tenantName || 'Tenant';
  const isAdvance = entry.entryType === 'Advance Rent';
  const headerTitle = isAdvance ? 'ADVANCE RENT RECEIPT' : 'RENT RECEIPT';
  const paidDateLabel = /^\d{4}-\d{2}-\d{2}$/.test(entry.date)
    ? formatDateReadableIndian(entry.date)
    : entry.date;
  const receiptRef = entry.referenceId || entry.id;
  const premises = [
    unit?.unitCode,
    property?.name,
    property?.locality ? `${property.locality}, ${property.city}` : property?.city,
  ]
    .filter(Boolean)
    .join(' · ');

  const lines: string[] = [
    `*${headerTitle} — ${entry.billingCycle}*`,
    `Receipt Ref: ${receiptRef}`,
    `Date: ${paidDateLabel}`,
    '',
    `Received from: *${tenantDisplay}*`,
    ...(premises ? [`Premises: ${premises}`] : []),
    '',
    `• Rent: ${formatInrSimple(entry.rentAmount)}`,
    ...(entry.utilityAmount > 0 ? [`• Utilities: ${formatInrSimple(entry.utilityAmount)}`] : []),
    ...(entry.gstApplicable && (entry.gstAmount ?? 0) > 0
      ? [`• GST (${entry.gstRate ?? 0}%): ${formatInrSimple(entry.gstAmount ?? 0)}`]
      : []),
    `*Total Paid: ${formatInrSimple(entry.totalAmount)}*`,
    `Payment Mode: ${entry.mode}`,
    '',
    `Landlord: ${landlordProfile.name || 'Landlord'}`,
    ...(landlordProfile.pan?.trim() ? [`Landlord PAN: ${landlordProfile.pan.trim().toUpperCase()}`] : []),
    '',
    'Thank you for your payment!',
  ];

  return lines.join('\n');
}

export interface AdvanceRentMonthAllocation {
  monthIndex: number;
  billingCycle: string;
  billingCycleLabel: string;
  enteredAmount: number;
}

/**
 * Splits a multi-month advance rent payment across consecutive billing cycles
 * starting at `startCycleIso` (YYYY-MM), preserving exact rupee totals with zero rounding drift.
 */
export function buildAdvanceRentSchedule(params: {
  startCycleIso: string;
  monthsCount: number;
  totalEnteredAmount: number;
}): AdvanceRentMonthAllocation[] {
  const safeCount = Math.max(1, Math.min(12, Math.round(params.monthsCount || 1)));
  const safeStart = /^\d{4}-\d{2}$/.test(params.startCycleIso)
    ? params.startCycleIso
    : toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata').slice(0, 7);
  const safeTotal = Math.max(0, Math.round(params.totalEnteredAmount || 0));

  const perMonthFloor = Math.floor(safeTotal / safeCount);
  const remainder = safeTotal - perMonthFloor * safeCount;

  const schedule: AdvanceRentMonthAllocation[] = [];
  for (let i = 0; i < safeCount; i += 1) {
    const cycle = shiftBillingCycle(safeStart, i);
    schedule.push({
      monthIndex: i,
      billingCycle: cycle,
      billingCycleLabel: formatBillingCycleLabel(cycle),
      enteredAmount: perMonthFloor + (i === 0 ? remainder : 0),
    });
  }
  return schedule;
}
