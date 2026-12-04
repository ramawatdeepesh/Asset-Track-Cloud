import type {
  ActivityAuditRecord,
  GstCalculationMode,
  GstFilterMode,
  GstRateOption,
  HistoryEvent,
  HistoryEventType,
  LedgerEntry,
  ReminderLogEntry,
  Tenant,
  Unit,
} from '../types/assetTrack';

export const GST_RATE_OPTIONS: readonly GstRateOption[] = [0, 5, 12, 18, 28] as const;

export const GST_DROPDOWN_OPTIONS: ReadonlyArray<{
  rate: GstRateOption;
  label: string;
  shortLabel: string;
}> = [
  { rate: 0, label: 'Without GST (0%)', shortLabel: 'Without GST' },
  { rate: 5, label: 'With GST — 5%', shortLabel: 'GST 5%' },
  { rate: 12, label: 'With GST — 12%', shortLabel: 'GST 12%' },
  { rate: 18, label: 'With GST — 18%', shortLabel: 'GST 18%' },
  { rate: 28, label: 'With GST — 28%', shortLabel: 'GST 28%' },
];

export const GST_CALCULATION_MODE_OPTIONS: ReadonlyArray<{
  value: GstCalculationMode;
  label: string;
  shortLabel: string;
  hint: string;
}> = [
  {
    value: 'exclusive',
    label: 'Excluding GST',
    shortLabel: 'Excl. GST',
    hint: 'Add GST on top of entered amount',
  },
  {
    value: 'inclusive',
    label: 'Including GST',
    shortLabel: 'Incl. GST',
    hint: 'GST is already included in entered amount',
  },
];

export const GST_FILTER_OPTIONS: ReadonlyArray<{
  value: GstFilterMode;
  label: string;
}> = [
  { value: 'all', label: 'All GST Status' },
  { value: 'with_gst', label: 'With GST Only' },
  { value: 'without_gst', label: 'Without GST Only' },
];

const INDIAN_GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export function formatGstinInput(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 15);
}

export function isValidGstin(raw: string): boolean {
  const clean = formatGstinInput(raw);
  return INDIAN_GSTIN_REGEX.test(clean);
}

export function normalizeGstRate(raw: unknown): GstRateOption {
  const num = Number(raw);
  if (num === 5 || num === 12 || num === 18 || num === 28) {
    return num;
  }
  return 0;
}

export function normalizeGstCalculationMode(raw: unknown): GstCalculationMode {
  return raw === 'inclusive' ? 'inclusive' : 'exclusive';
}

export interface GstBreakdown {
  baseAmountWithoutGst: number;
  gstApplicable: boolean;
  gstRate: GstRateOption;
  gstMode: GstCalculationMode;
  gstAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  totalWithGst: number;
}

/**
 * Calculates Indian GST breakdown for an amount using either:
 * - 'exclusive' (Excluding GST): entered amount is the taxable base; GST is added on top.
 * - 'inclusive' (Including GST): entered amount is the gross total; taxable base & GST are back-calculated.
 * Guarantees baseAmountWithoutGst + gstAmount === totalWithGst with integer INR rounding.
 */
export function calculateGstBreakdown(
  enteredAmount: number,
  rawRate: unknown,
  rawMode: unknown = 'exclusive'
): GstBreakdown {
  const safeAmount = Number.isFinite(enteredAmount) ? Math.max(0, Math.round(enteredAmount)) : 0;
  const gstRate = normalizeGstRate(rawRate);
  const gstMode = normalizeGstCalculationMode(rawMode);

  if (gstRate === 0 || safeAmount === 0) {
    return {
      baseAmountWithoutGst: safeAmount,
      gstApplicable: false,
      gstRate: 0,
      gstMode,
      gstAmount: 0,
      cgstAmount: 0,
      sgstAmount: 0,
      totalWithGst: safeAmount,
    };
  }

  if (gstMode === 'inclusive') {
    const totalWithGst = safeAmount;
    const baseAmountWithoutGst = Math.round(totalWithGst / (1 + gstRate / 100));
    const gstAmount = Math.max(0, totalWithGst - baseAmountWithoutGst);
    const cgstAmount = Math.round(gstAmount / 2);
    const sgstAmount = gstAmount - cgstAmount;
    return {
      baseAmountWithoutGst,
      gstApplicable: true,
      gstRate,
      gstMode,
      gstAmount,
      cgstAmount,
      sgstAmount,
      totalWithGst,
    };
  }

  const gstAmount = Math.round((safeAmount * gstRate) / 100);
  const cgstAmount = Math.round(gstAmount / 2);
  const sgstAmount = gstAmount - cgstAmount;
  return {
    baseAmountWithoutGst: safeAmount,
    gstApplicable: true,
    gstRate,
    gstMode,
    gstAmount,
    cgstAmount,
    sgstAmount,
    totalWithGst: safeAmount + gstAmount,
  };
}

/**
 * Resolves taxable rent and utility components plus GST breakdown from user-entered amounts
 * in either 'exclusive' or 'inclusive' mode.
 * Always preserves: taxableRent + taxableUtility === breakdown.baseAmountWithoutGst
 * and baseAmountWithoutGst + breakdown.gstAmount === breakdown.totalWithGst.
 */
export function splitTaxablePaymentComponents(params: {
  rentInput: number;
  utilityInput: number;
  gstRate: unknown;
  gstMode?: unknown;
}): {
  taxableRent: number;
  taxableUtility: number;
  breakdown: GstBreakdown;
} {
  const safeRent = Number.isFinite(params.rentInput) ? Math.max(0, Math.round(params.rentInput)) : 0;
  const safeUtility = Number.isFinite(params.utilityInput)
    ? Math.max(0, Math.round(params.utilityInput))
    : 0;
  const gstRate = normalizeGstRate(params.gstRate);
  const gstMode = normalizeGstCalculationMode(params.gstMode);
  const breakdown = calculateGstBreakdown(safeRent + safeUtility, gstRate, gstMode);

  if (gstRate === 0 || gstMode === 'exclusive') {
    return {
      taxableRent: safeRent,
      taxableUtility: safeUtility,
      breakdown,
    };
  }

  const taxableUtility =
    safeUtility === 0
      ? 0
      : Math.min(breakdown.baseAmountWithoutGst, Math.round(safeUtility / (1 + gstRate / 100)));
  const taxableRent = Math.max(0, breakdown.baseAmountWithoutGst - taxableUtility);

  return {
    taxableRent,
    taxableUtility,
    breakdown,
  };
}

export function entryHasGst(
  entry: Pick<LedgerEntry, 'gstApplicable' | 'gstRate' | 'gstAmount'>
): boolean {
  return (
    Boolean(entry.gstApplicable) ||
    (typeof entry.gstRate === 'number' && entry.gstRate > 0) ||
    (typeof entry.gstAmount === 'number' && Math.abs(entry.gstAmount) > 0)
  );
}

export function getEntryGstAmount(entry: Pick<LedgerEntry, 'gstAmount'>): number {
  return typeof entry.gstAmount === 'number' && Number.isFinite(entry.gstAmount)
    ? Math.round(entry.gstAmount)
    : 0;
}

/**
 * Signed amount WITHOUT GST (taxable base).
 * Preserves negative sign on reversals when both totalAmount and gstAmount are negative.
 */
export function getEntryWithoutGstAmount(
  entry: Pick<LedgerEntry, 'totalAmount' | 'gstAmount'>
): number {
  const total = Number.isFinite(entry.totalAmount) ? Math.round(entry.totalAmount) : 0;
  const gst = getEntryGstAmount(entry);
  return total - gst;
}

/**
 * Signed amount WITH GST (grand total).
 */
export function getEntryWithGstAmount(entry: Pick<LedgerEntry, 'totalAmount'>): number {
  return Number.isFinite(entry.totalAmount) ? Math.round(entry.totalAmount) : 0;
}

export function matchesGstFilter(
  entry: Pick<LedgerEntry, 'gstApplicable' | 'gstRate' | 'gstAmount'>,
  filter: GstFilterMode
): boolean {
  if (filter === 'all') return true;
  const hasGst = entryHasGst(entry);
  return filter === 'with_gst' ? hasGst : !hasGst;
}

/**
 * Sanitizes yearly increment (%) input text so clearing and typing a number
 * never prepends a stray leading "0" (e.g., typing "5" after clearing yields "5", not "05").
 * Still permits "0", "0.5", "7.5", "10", or "" while editing.
 */
export function sanitizeEscalationInput(raw: string): string {
  const cleaned = raw.replace(/[^0-9.]/g, '');
  if (!cleaned) return '';

  const firstDot = cleaned.indexOf('.');
  let normalized = cleaned;
  if (firstDot !== -1) {
    const intPart = cleaned.slice(0, firstDot);
    const decPart = cleaned.slice(firstDot + 1).replace(/\./g, '').slice(0, 2);
    const strippedInt = intPart.replace(/^0+(?=\d)/, '') || '0';
    normalized = `${strippedInt}.${decPart}`;
  } else {
    normalized = cleaned.replace(/^0+(?=\d)/, '');
  }

  const parsed = Number(normalized);
  if (Number.isFinite(parsed) && parsed > 100) {
    return '100';
  }
  return normalized;
}

export function parseEscalationPercent(raw: string, maxPercent = 100): number {
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.min(maxPercent, Math.round(parsed * 100) / 100);
}

function mapActionToHistoryType(action: string, targetType: string): HistoryEventType {
  const a = action.toLowerCase();
  if (a.includes('payment') || a.includes('reversal')) return 'payment';
  if (a.includes('expense')) return 'expense';
  if (a.includes('reminder')) return 'reminder';
  if (a.includes('renew')) return 'renewal';
  if (a.includes('tenant') || a.includes('lease')) return 'lease';
  if (a.includes('unit') || a.includes('property') || a.includes('photo')) return 'unit';
  if (targetType === 'payment') return 'payment';
  if (targetType === 'expense') return 'expense';
  if (targetType === 'tenant') return 'lease';
  if (targetType === 'unit' || targetType === 'property') return 'unit';
  return 'sync';
}

function formatActionTitle(action: string): string {
  const labels: Record<string, string> = {
    'property.created': 'Property Added',
    'property.updated': 'Property Updated',
    'property.deleted': 'Property Deleted',
    'property.photo_updated': 'Property Photo Updated',
    'unit.created': 'Unit Added',
    'unit.updated': 'Unit Updated',
    'unit.deleted': 'Unit Deleted',
    'unit.photos_added': 'Unit Photos Added',
    'photo.deleted': 'Photo Removed',
    'tenant.onboarded': 'Tenant Onboarded',
    'tenant.updated': 'Tenant & Lease Updated',
    'tenant.vacated': 'Tenant Moved Out',
    'lease.renewed': 'Lease Renewed',
    'payment.recorded': 'Rent Payment Recorded',
    'payment.reversed': 'Payment Reversed',
    'expense.logged': 'Expense Logged',
    'expense.updated': 'Expense Updated',
    'expense.deleted': 'Expense Deleted',
    'reminder.logged': 'WhatsApp Reminder Logged',
    'obligation.created': 'Rent Cycle Generated',
    'profile.updated': 'Landlord Profile Updated',
  };
  if (labels[action]) return labels[action];
  return action
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function buildScopedAuditHistory(params: {
  scope:
    | { type: 'property'; propertyId: string }
    | { type: 'unit'; unitId: string; propertyId: string; unitCode?: string };
  activityEvents: ReadonlyArray<ActivityAuditRecord>;
  reminderLogs: ReadonlyArray<ReminderLogEntry>;
  ledger: ReadonlyArray<LedgerEntry>;
  units: ReadonlyArray<Unit>;
  tenants: ReadonlyArray<Tenant>;
  exTenants?: ReadonlyArray<Tenant>;
}): {
  ledgerEntries: LedgerEntry[];
  historyEvents: HistoryEvent[];
} {
  const { scope, activityEvents, reminderLogs, ledger, units, tenants, exTenants = [] } = params;

  const ledgerById = new Map(ledger.map((l) => [l.id, l]));
  const allTenants = [...tenants, ...exTenants];
  const tenantById = new Map(allTenants.map((t) => [t.id, t]));
  const unitById = new Map(units.map((u) => [u.id, u]));

  const scopedLedger = ledger.filter((entry) =>
    scope.type === 'property'
      ? entry.propertyId === scope.propertyId
      : entry.unitId === scope.unitId
  );

  const scopedUnitIdsForProperty =
    scope.type === 'property'
      ? new Set(units.filter((u) => u.propertyId === scope.propertyId).map((u) => u.id))
      : new Set([scope.unitId]);

  const matchesActivity = (ev: ActivityAuditRecord): { match: boolean; unitId: string; propertyId: string; amount: number; referenceId: string } => {
    const linkedLedger =
      ev.targetType === 'payment' || ev.targetType === 'expense'
        ? ledgerById.get(ev.targetId)
        : undefined;
    const linkedTenant = ev.targetType === 'tenant' ? tenantById.get(ev.targetId) : undefined;
    const linkedUnit =
      ev.targetType === 'unit'
        ? unitById.get(ev.targetId)
        : ev.unitId
          ? unitById.get(ev.unitId)
          : linkedLedger
            ? unitById.get(linkedLedger.unitId)
            : linkedTenant?.unitId
              ? unitById.get(linkedTenant.unitId)
              : linkedTenant?.lastUnitId
                ? unitById.get(linkedTenant.lastUnitId)
                : undefined;

    const resolvedUnitId =
      ev.unitId ||
      (ev.targetType === 'unit' ? ev.targetId : '') ||
      linkedLedger?.unitId ||
      linkedTenant?.unitId ||
      linkedTenant?.lastUnitId ||
      '';
    const resolvedPropertyId =
      ev.propertyId ||
      (ev.targetType === 'property' ? ev.targetId : '') ||
      linkedLedger?.propertyId ||
      linkedUnit?.propertyId ||
      '';

    const amount = linkedLedger ? linkedLedger.totalAmount : 0;
    const referenceId = linkedLedger?.referenceId || '';

    if (scope.type === 'property') {
      const match =
        resolvedPropertyId === scope.propertyId ||
        (resolvedUnitId !== '' && scopedUnitIdsForProperty.has(resolvedUnitId)) ||
        (ev.targetType === 'property' && ev.targetId === scope.propertyId);
      return {
        match,
        unitId: resolvedUnitId,
        propertyId: resolvedPropertyId || scope.propertyId,
        amount,
        referenceId,
      };
    }

    // Unit scope
    const codeToken = scope.unitCode?.trim().toLowerCase();
    const summaryMentionsUnit =
      Boolean(codeToken) &&
      resolvedPropertyId === scope.propertyId &&
      ev.summary.toLowerCase().includes(codeToken!);

    const match =
      resolvedUnitId === scope.unitId ||
      ev.targetId === scope.unitId ||
      summaryMentionsUnit;

    return {
      match,
      unitId: resolvedUnitId || scope.unitId,
      propertyId: resolvedPropertyId || scope.propertyId,
      amount,
      referenceId,
    };
  };

  const mappedActivity: HistoryEvent[] = [];
  for (const ev of activityEvents) {
    const res = matchesActivity(ev);
    if (!res.match) continue;
    mappedActivity.push({
      id: ev.id,
      timestamp: ev.createdAtIso,
      type: mapActionToHistoryType(ev.action, ev.targetType),
      title: formatActionTitle(ev.action),
      description: ev.summary,
      unitId: res.unitId,
      propertyId: res.propertyId,
      amount: res.amount,
      referenceId: res.referenceId,
    });
  }

  // Merge reminder logs that might not have a matching activity entry
  const existingReminderTimestamps = new Set(
    mappedActivity.filter((e) => e.type === 'reminder').map((e) => e.timestamp.slice(0, 16))
  );
  for (const rem of reminderLogs) {
    const unit = unitById.get(rem.unitId);
    const inScope =
      scope.type === 'property'
        ? unit?.propertyId === scope.propertyId || scopedUnitIdsForProperty.has(rem.unitId)
        : rem.unitId === scope.unitId;
    if (!inScope) continue;
    if (existingReminderTimestamps.has(rem.reportedAtIso.slice(0, 16))) continue;
    mappedActivity.push({
      id: `rem_${rem.id}`,
      timestamp: rem.reportedAtIso,
      type: 'reminder',
      title: 'WhatsApp Reminder Logged',
      description: `${rem.messagePreview} (${rem.contactLabel}: ${rem.selectedPhoneE164})`,
      unitId: rem.unitId,
      propertyId: unit?.propertyId || scope.propertyId,
      amount: 0,
      referenceId: rem.selectedPhoneE164,
    });
  }

  mappedActivity.sort((a, b) => b.timestamp.localeCompare(a.timestamp));

  return {
    ledgerEntries: scopedLedger,
    historyEvents: mappedActivity,
  };
}
