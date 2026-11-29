import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Building2,
  Calendar,
  CalendarClock,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  DoorOpen,
  Eye,
  EyeOff,
  FileText,
  MessageSquare,
  Phone,
  Plus,
  TrendingUp,
  UserPlus,
} from 'lucide-react';
import {
  LedgerEntry,
  MonthlyCashflow,
  NavTab,
  Property,
  RentObligation,
  Tenant,
  Unit,
} from '../types/assetTrack';
import {
  daysUntilDate,
  formatDisplayINR,
  formatIndianDate,
} from '../utils/formatters';
import {
  calculateProratedRentForMoveIn,
  computePortfolioCycleMetrics,
  formatBillingCycleLabel,
  shiftBillingCycle,
  toDateOnlyInTimeZone,
} from '../domain/rentWorkflow';
import { StatusBadge } from './StatusBadge';
import { EmptyState } from './StateViews';
import { PWAInstallPromptCard } from './PWAInstallBanner';

interface OverviewViewProps {
  properties: Property[];
  units: Unit[];
  tenants: Tenant[];
  obligations?: RentObligation[];
  ledger?: LedgerEntry[];
  cashflow: MonthlyCashflow[];
  hasConfiguredProfile?: boolean;
  onRecordPayment: (unit: Unit) => void;
  onOpenWhatsApp: (unit: Unit, tenant: Tenant) => void;
  onQuickDial: (tenant: Tenant) => void;
  onSelectUnit: (unit: Unit) => void;
  onAssignTenant: (unit: Unit) => void;
  onNavigateTab: (tab: NavTab) => void;
  onSelectProperty?: (propertyId: string) => void;
  onViewVacantUnits?: () => void;
  onInspectMonthInPayments?: (monthIso: string, statusFilter?: 'all' | 'paid' | 'due_soon' | 'overdue') => void;
  onApplyRenewal: (tenant: Tenant, unit: Unit) => Promise<void> | void;
  onGenerateObligations?: () => void;
  onAddProperty?: () => void;
  onInstalledToast: () => void;
  privacyMode?: boolean;
  onTogglePrivacyMode?: () => void;
  lastBackupAtIso?: string;
  workspaceCreatedAtIso?: string;
  onExportBackup?: () => Promise<void> | void;
  isPro?: boolean;
  onOpenMonthlyReport?: (monthIso: string) => void;
}

export const OverviewView: React.FC<OverviewViewProps> = ({
  properties,
  units,
  tenants,
  obligations = [],
  ledger = [],
  cashflow,
  hasConfiguredProfile = false,
  onRecordPayment,
  onOpenWhatsApp,
  onQuickDial,
  onSelectUnit,
  onAssignTenant,
  onNavigateTab,
  onSelectProperty,
  onViewVacantUnits,
  onInspectMonthInPayments,
  onApplyRenewal,
  onGenerateObligations,
  onAddProperty,
  onInstalledToast,
  privacyMode = false,
  onTogglePrivacyMode,
  onOpenMonthlyReport,
}) => {
  const currentCycleIso = useMemo(
    () => toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata').slice(0, 7),
    []
  );
  const [selectedMonthIso, setSelectedMonthIso] = useState<string>(currentCycleIso);
  const [renewingTenantId, setRenewingTenantId] = useState<string | null>(null);
  const [isGeneratingCycle, setIsGeneratingCycle] = useState(false);

  const activeMonthLabel = useMemo(
    () => formatBillingCycleLabel(selectedMonthIso),
    [selectedMonthIso]
  );
  const isViewingCurrentMonth = selectedMonthIso === currentCycleIso;

  const canStepNewer = selectedMonthIso < currentCycleIso;
  const stepMonth = (dir: -1 | 1) => {
    if (dir === 1 && !canStepNewer) return;
    const next = shiftBillingCycle(selectedMonthIso, dir);
    setSelectedMonthIso(next > currentCycleIso ? currentCycleIso : next);
  };

  const propertyMap = useMemo(
    () => new Map(properties.map((p) => [p.id, p])),
    [properties]
  );
  const tenantMap = useMemo(
    () => new Map(tenants.map((t) => [t.id, t])),
    [tenants]
  );
  const obligationByUnitForMonth = useMemo(() => {
    const map = new Map<string, RentObligation>();
    obligations
      .filter((o) => o.billingCycle === selectedMonthIso)
      .forEach((o) => {
        const existing = map.get(o.unitId);
        if (!existing || o.balance > existing.balance) {
          map.set(o.unitId, o);
        }
      });
    return map;
  }, [obligations, selectedMonthIso]);

  const metrics = useMemo(() => {
    const occupiedUnits = units.filter((u) => u.status !== 'vacant');
    const vacantUnits = units.filter((u) => u.status === 'vacant');

    const monthObs = obligations.filter((o) => o.billingCycle === selectedMonthIso);
    const monthEntries = ledger.filter((entry) => {
      const m = entry.billingCycleIso || entry.date.slice(0, 7);
      return m === selectedMonthIso;
    });

    const expensesFromLedger = monthEntries
      .filter(
        (entry) =>
          entry.entryType === 'Maintenance Expense' || entry.entryType === 'Utility Bill'
      )
      .reduce((sum, entry) => sum + entry.totalAmount, 0);

    const collectedFromLedger = monthEntries
      .filter(
        (entry) =>
          entry.status === 'paid' &&
          entry.entryType !== 'Maintenance Expense' &&
          entry.entryType !== 'Utility Bill' &&
          entry.entryKind !== 'reversal' &&
          entry.receiptStatus !== 'reversed' &&
          entry.totalAmount > 0
      )
      .reduce((sum, entry) => sum + entry.totalAmount, 0);

    const unified = computePortfolioCycleMetrics({
      monthIso: selectedMonthIso,
      currentCycleIso,
      units,
      tenants,
      obligations,
    });

    const expectedRent = unified.expectedRent;
    const monthObsCollected = monthObs.reduce((sum, o) => sum + o.amountReceived, 0);
    const collectedRent = isViewingCurrentMonth
      ? Math.max(monthObsCollected, collectedFromLedger)
      : Math.max(collectedFromLedger, monthObsCollected);

    const pendingAmount = unified.pendingFromObligations;
    const coveredUnitIds = new Set(monthObs.map((o) => o.unitId));
    const uncoveredPendingUnits = isViewingCurrentMonth
      ? occupiedUnits.filter(
          (u) => !coveredUnitIds.has(u.id) && (u.status === 'overdue' || u.status === 'due_soon')
        )
      : [];
    const pendingCount =
      monthObs.filter((o) => o.balance > 0).length + uncoveredPendingUnits.length;
    const overdueCount =
      monthObs.filter((o) => o.uiStatus === 'overdue' && o.balance > 0).length +
      uncoveredPendingUnits.filter((u) => u.status === 'overdue').length;

    const totalDeposits = occupiedUnits.reduce((sum, u) => sum + u.securityDeposit, 0);
    const occupancyPct = units.length > 0 ? (occupiedUnits.length / units.length) * 100 : 0;
    const vacancyPct = units.length > 0 ? (vacantUnits.length / units.length) * 100 : 0;
    const vacantAskingRent = vacantUnits.reduce((sum, u) => sum + u.monthlyRent, 0);
    const hasMonthData =
      monthObs.length > 0 ||
      monthEntries.length > 0 ||
      (isViewingCurrentMonth && units.length > 0);

    return {
      expectedRent,
      collectedRent,
      expensesAmount: expensesFromLedger,
      collectionPct:
        expectedRent > 0
          ? Math.round((collectedRent / expectedRent) * 100)
          : collectedRent > 0
            ? 100
            : 0,
      pendingAmount,
      pendingCount,
      overdueCount,
      uncoveredOccupiedCount: unified.uncoveredOccupiedCount,
      totalDeposits,
      occupiedCount: occupiedUnits.length,
      vacantCount: vacantUnits.length,
      occupancyPct,
      vacancyPct,
      vacantAskingRent,
      hasMonthData,
    };
  }, [units, tenants, obligations, ledger, selectedMonthIso, isViewingCurrentMonth, currentCycleIso]);

  const priorityQueue = useMemo(() => {
    const unitById = new Map(units.map((u) => [u.id, u]));
    if (!isViewingCurrentMonth) {
      return obligations
        .filter((o) => o.billingCycle === selectedMonthIso && o.balance > 0)
        .map((o) => ({
          unit: unitById.get(o.unitId),
          obligation: o,
        }))
        .filter((item): item is { unit: Unit; obligation: RentObligation } => Boolean(item.unit))
        .sort((a, b) => {
          if (a.obligation.uiStatus === 'overdue' && b.obligation.uiStatus !== 'overdue') return -1;
          if (b.obligation.uiStatus === 'overdue' && a.obligation.uiStatus !== 'overdue') return 1;
          return b.obligation.balance - a.obligation.balance;
        });
    }

    const items: Array<{ unit: Unit; obligation?: RentObligation }> = [];
    const seen = new Set<string>();
    for (const o of obligations) {
      if (o.billingCycle !== selectedMonthIso || o.balance <= 0) continue;
      const u = unitById.get(o.unitId);
      if (!u) continue;
      seen.add(u.id);
      items.push({ unit: u, obligation: o });
    }
    for (const u of units) {
      if (seen.has(u.id)) continue;
      if (u.status === 'overdue' || u.status === 'due_soon') {
        items.push({ unit: u, obligation: obligationByUnitForMonth.get(u.id) });
      }
    }
    return items.sort((a, b) => {
      const aOverdue = (a.obligation?.uiStatus ?? a.unit.status) === 'overdue';
      const bOverdue = (b.obligation?.uiStatus ?? b.unit.status) === 'overdue';
      if (aOverdue && !bOverdue) return -1;
      if (bOverdue && !aOverdue) return 1;
      return (b.unit.overdueDays ?? 0) - (a.unit.overdueDays ?? 0);
    });
  }, [units, obligations, selectedMonthIso, isViewingCurrentMonth, obligationByUnitForMonth]);

  const upcomingRenewals = useMemo(() => {
    return tenants
      .map((tenant) => {
        const unit = units.find((u) => u.id === tenant.unitId);
        const daysLeft = tenant.leaseEnd ? daysUntilDate(tenant.leaseEnd) : Number.POSITIVE_INFINITY;
        return { tenant, unit, daysLeft };
      })
      .filter((item) => Boolean(item.unit && item.tenant.leaseEnd) && item.daysLeft <= 60)
      .sort((a, b) => a.daysLeft - b.daysLeft);
  }, [tenants, units]);

  const vacantUnits = useMemo(() => units.filter((u) => u.status === 'vacant'), [units]);

  const displayedCashflow = useMemo<MonthlyCashflow[]>(() => {
    if (isViewingCurrentMonth && cashflow.length > 0) return cashflow;
    const windowCycles: string[] = [];
    for (let offset = -5; offset <= 0; offset += 1) {
      windowCycles.push(shiftBillingCycle(selectedMonthIso, offset));
    }
    return windowCycles.map((cycleIso) => {
      const unified = computePortfolioCycleMetrics({
        monthIso: cycleIso,
        currentCycleIso,
        units,
        tenants,
        obligations,
      });
      const monthEntries = ledger.filter(
        (entry) => (entry.billingCycleIso || entry.date.slice(0, 7)) === cycleIso
      );
      const collected = monthEntries
        .filter(
          (entry) =>
            entry.status === 'paid' &&
            entry.entryType !== 'Maintenance Expense' &&
            entry.entryType !== 'Utility Bill' &&
            entry.entryKind !== 'reversal' &&
            entry.receiptStatus !== 'reversed' &&
            entry.totalAmount > 0
        )
        .reduce((sum, entry) => sum + entry.totalAmount, 0);
      const expenses = monthEntries
        .filter(
          (entry) =>
            entry.entryType === 'Maintenance Expense' || entry.entryType === 'Utility Bill'
        )
        .reduce((sum, entry) => sum + entry.totalAmount, 0);

      return {
        month: formatBillingCycleLabel(cycleIso).slice(0, 3),
        monthIso: cycleIso,
        expected: unified.expectedRent,
        collected,
        expenses,
      };
    });
  }, [isViewingCurrentMonth, cashflow, selectedMonthIso, currentCycleIso, units, tenants, obligations, ledger]);

  const onboardingSteps = useMemo(() => {
    const hasProperties = properties.length > 0;
    const hasUnits = units.length > 0;
    const hasTenants = tenants.length > 0;
    const steps = [
      {
        id: 'property',
        label: 'Add your first property',
        done: hasProperties,
        actionLabel: 'Add Property',
        onAction: () => (onAddProperty ? onAddProperty() : onNavigateTab('properties')),
      },
      {
        id: 'unit',
        label: 'Add a rental unit & monthly rent',
        done: hasUnits,
        actionLabel: 'Add Unit',
        onAction: () => (onAddProperty ? onAddProperty() : onNavigateTab('properties')),
      },
      {
        id: 'tenant',
        label: 'Onboard a tenant with lease details',
        done: hasTenants,
        actionLabel: 'Onboard',
        onAction: () => {
          const firstVacant = units.find((u) => u.status === 'vacant');
          if (firstVacant) onAssignTenant(firstVacant);
          else onNavigateTab('tenants');
        },
      },
      {
        id: 'profile',
        label: 'Set UPI ID & optional Landlord PAN for HRA receipts',
        done: hasConfiguredProfile,
        actionLabel: 'Setup',
        onAction: () => onNavigateTab('more'),
      },
    ];
    const completed = steps.filter((s) => s.done).length;
    return { steps, completed, show: completed < steps.length && (!hasTenants || !hasConfiguredProfile) };
  }, [properties.length, units, tenants.length, hasConfiguredProfile, onAddProperty, onAssignTenant, onNavigateTab]);

  const maxChartVal = useMemo(() => {
    const max = Math.max(...displayedCashflow.map((m) => Math.max(m.expected, m.collected)), 100000);
    return Math.ceil(max / 50000) * 50000;
  }, [displayedCashflow]);

  const renderRupeeCompact = (amount: number) => {
    const isNeg = amount < 0;
    const formattedAbs = formatDisplayINR(Math.abs(amount), privacyMode)
      .replace(/^[+-]?₹\s*/, '')
      .trim();
    return (
      <span className="text-[22px] font-bold leading-7 tracking-[-0.02em] text-[#0F172A] tabular-nums">
        {isNeg && <span className="font-medium text-[#475569]">-</span>}
        <span className="font-medium text-[#475569] mr-0.5">₹</span>
        {formattedAbs}
      </span>
    );
  };

  return (
    <div className="space-y-4">
      {/* Page Title */}
      <div className="flex items-end justify-between gap-2">
        <div className="min-w-0">
          <h1 className="text-[22px] font-bold leading-7 tracking-[-0.015em] text-[#0F172A]">
            Portfolio Home
          </h1>
          <p className="mt-0.5 text-[13px] text-[#475569]">
            {activeMonthLabel} cycle · {properties.length}{' '}
            {properties.length === 1 ? 'property' : 'properties'} · {units.length}{' '}
            {units.length === 1 ? 'unit' : 'units'}
          </p>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {onTogglePrivacyMode && (
            <button
              type="button"
              onClick={onTogglePrivacyMode}
              aria-pressed={privacyMode}
              aria-label={privacyMode ? 'Show currency amounts' : 'Hide currency amounts (Privacy Mode)'}
              className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-[8px] border px-2.5 text-[12px] font-semibold transition-colors whitespace-nowrap ${
                privacyMode
                  ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]'
                  : 'border-[#E2E8F0] bg-white text-[#475569] hover:text-[#0F172A]'
              }`}
            >
              {privacyMode ? (
                <>
                  <EyeOff className="h-4 w-4 shrink-0" />
                  <span>Masked</span>
                </>
              ) : (
                <>
                  <Eye className="h-4 w-4 shrink-0" />
                  <span>Privacy</span>
                </>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigateTab('payments')}
            className="inline-flex min-h-[44px] items-center gap-1 pl-1 text-[13px] font-semibold text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap"
          >
            <span>Payments</span>
            <ArrowUpRight className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Month-Wise Data Switcher (any past month supported) */}
      <div className="flex items-center gap-1.5 rounded-[12px] border border-[#E2E8F0] bg-white p-1.5 elevation-tier-1">
        <button
          type="button"
          onClick={() => stepMonth(-1)}
          aria-label="Previous month summary"
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-[#E2E8F0] bg-[#F8F9FB] text-[#475569] hover:text-[#0F172A] transition-colors"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>

        <div className="relative flex-1 min-w-0">
          <Calendar className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#1D4ED8]" />
          <input
            type="month"
            aria-label="Select month for portfolio summary"
            max={currentCycleIso}
            value={selectedMonthIso}
            onChange={(e) => {
              if (/^\d{4}-\d{2}$/.test(e.target.value)) {
                setSelectedMonthIso(
                  e.target.value > currentCycleIso ? currentCycleIso : e.target.value
                );
              }
            }}
            className="h-9 w-full rounded-[8px] border border-[#E2E8F0] bg-[#F8F9FB] pl-8 pr-2.5 text-[13px] font-semibold text-[#0F172A] focus:outline-2 focus:outline-[#1D4ED8] tabular-nums"
          />
        </div>

        <button
          type="button"
          onClick={() => stepMonth(1)}
          disabled={!canStepNewer}
          aria-label="Next month summary"
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-[#E2E8F0] bg-[#F8F9FB] text-[#475569] hover:text-[#0F172A] disabled:opacity-40 transition-colors"
        >
          <ChevronRight className="h-4 w-4" />
        </button>

        {!isViewingCurrentMonth && (
          <button
            type="button"
            onClick={() => setSelectedMonthIso(currentCycleIso)}
            className="inline-flex h-9 shrink-0 items-center rounded-[8px] bg-[#EFF6FF] px-2.5 text-[11px] font-semibold text-[#1D4ED8] hover:bg-[#DBEAFE] transition-colors whitespace-nowrap"
          >
            Current
          </button>
        )}
      </div>

      {/* Guided 4-Step Quick Setup Checklist for New Portfolios */}
      {onboardingSteps.show && (
        <section
          aria-label="Quick setup checklist"
          className="rounded-[16px] border border-[#BFDBFE] bg-white p-4 elevation-tier-1 space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-[15px] font-semibold text-[#0F172A]">
                Get Started Checklist
              </h2>
              <p className="text-[12px] text-[#475569]">
                Complete {onboardingSteps.steps.length - onboardingSteps.completed} more{' '}
                {onboardingSteps.steps.length - onboardingSteps.completed === 1 ? 'step' : 'steps'} to run your monthly rent workflow smoothly.
              </p>
            </div>
            <span className="rounded-full bg-[#EFF6FF] px-2.5 py-1 text-[11px] font-bold text-[#1D4ED8] tabular-nums shrink-0">
              {onboardingSteps.completed}/{onboardingSteps.steps.length}
            </span>
          </div>
          <div className="divide-y divide-[#EDF2F7] rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FB]">
            {onboardingSteps.steps.map((step, idx) => (
              <div key={step.id} className="flex items-center justify-between gap-2 px-3 py-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                      step.done
                        ? 'bg-[#059669] text-white'
                        : 'border border-[#CBD5E1] bg-white text-[#475569]'
                    }`}
                  >
                    {step.done ? '✓' : idx + 1}
                  </span>
                  <span
                    className={`text-[12.5px] truncate ${
                      step.done ? 'line-through text-[#64748B]' : 'font-medium text-[#0F172A]'
                    }`}
                  >
                    {step.label}
                  </span>
                </div>
                {!step.done && (
                  <button
                    type="button"
                    onClick={step.onAction}
                    className="shrink-0 rounded-[7px] bg-[#1D4ED8] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#1E40AF] transition-colors whitespace-nowrap"
                  >
                    {step.actionLabel}
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Auto-Prompt to Generate Missing Monthly Rent Dues */}
      {isViewingCurrentMonth && metrics.uncoveredOccupiedCount > 0 && onGenerateObligations && (
        <div className="flex items-center justify-between gap-3 rounded-[14px] border border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-3 elevation-tier-1">
          <div className="min-w-0">
            <div className="text-[13px] font-semibold text-[#92400E]">
              {activeMonthLabel} dues ready to generate
            </div>
            <p className="text-[11.5px] text-[#B45309]">
              {metrics.uncoveredOccupiedCount} occupied{' '}
              {metrics.uncoveredOccupiedCount === 1 ? 'unit does' : 'units do'} not have a rent cycle bill yet.
            </p>
          </div>
          <button
            type="button"
            disabled={isGeneratingCycle}
            onClick={async () => {
              setIsGeneratingCycle(true);
              try {
                await onGenerateObligations();
              } finally {
                setIsGeneratingCycle(false);
              }
            }}
            className="inline-flex h-9 shrink-0 items-center gap-1 rounded-[8px] bg-[#D97706] px-3 text-[12px] font-semibold text-white hover:bg-[#B45309] disabled:opacity-60 whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{isGeneratingCycle ? 'Generating...' : 'Generate Dues'}</span>
          </button>
        </div>
      )}

      {/* Clear Empty State for Past Months With No Recorded Data */}
      {properties.length > 0 && !isViewingCurrentMonth && !metrics.hasMonthData ? (
        <EmptyState
          headline={`No Data for ${activeMonthLabel}`}
          description={`No rent obligations, payments, or utility/maintenance expenses were recorded in ${activeMonthLabel}.`}
          actionLabel="Return to Current Month"
          onAction={() => setSelectedMonthIso(currentCycleIso)}
          icon={<Calendar className="h-6 w-6 text-[#1D4ED8]" />}
        />
      ) : (
        <>
          {/* Responsive KPI Grid (2x2 mobile, 4-up desktop) */}
          <section aria-label="Portfolio financial metrics" className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <button
              type="button"
              onClick={() =>
                onInspectMonthInPayments
                  ? onInspectMonthInPayments(selectedMonthIso, 'paid')
                  : onNavigateTab('payments')
              }
              className="text-left rounded-[14px] border border-[#E2E8F0] bg-white p-3.5 elevation-tier-1 hover:border-[#BFDBFE] transition-colors"
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-[12px] font-medium text-[#475569]">Collected</span>
                <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-[#065F46] tabular-nums">
                  <TrendingUp className="h-3 w-3" />
                  {metrics.collectionPct}%
                </span>
              </div>
              <div className="mt-1.5">{renderRupeeCompact(metrics.collectedRent)}</div>
              <div className="mt-2.5">
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#F1F4F8]">
                  <div
                    className="h-full rounded-full bg-[#1D4ED8] transition-all duration-300"
                    style={{ width: `${Math.min(100, metrics.collectionPct)}%` }}
                  />
                </div>
                <div className="mt-1 text-[11px] text-[#64748B] tabular-nums">
                  {metrics.collectionPct}% of {formatDisplayINR(metrics.expectedRent, privacyMode)}
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() =>
                onInspectMonthInPayments
                  ? onInspectMonthInPayments(
                      selectedMonthIso,
                      metrics.overdueCount > 0 ? 'overdue' : 'due_soon'
                    )
                  : onNavigateTab('payments')
              }
              className="text-left rounded-[14px] border border-[#E2E8F0] bg-white p-3.5 elevation-tier-1 hover:border-[#BFDBFE] transition-colors"
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-[12px] font-medium text-[#475569]">Pending</span>
                {metrics.overdueCount > 0 ? (
                  <span className="text-[11px] font-semibold text-[#991B1B] tabular-nums">
                    {metrics.overdueCount} Overdue
                  </span>
                ) : (
                  <span className="text-[11px] font-semibold text-[#065F46]">Settled</span>
                )}
              </div>
              <div className="mt-1.5">{renderRupeeCompact(metrics.pendingAmount)}</div>
              <p className="mt-2.5 text-[11px] leading-4 text-[#64748B] tabular-nums">
                {metrics.pendingCount > 0
                  ? `${metrics.pendingCount} ${metrics.pendingCount === 1 ? 'unit' : 'units'} incl. utilities`
                  : 'Zero pending dues'}
              </p>
            </button>

            <div className="rounded-[14px] border border-[#E2E8F0] bg-white p-3.5 elevation-tier-1">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[12px] font-medium text-[#475569]">Deposits</span>
                <span className="text-[11px] font-semibold text-[#475569] tabular-nums">
                  {metrics.occupiedCount} Leases
                </span>
              </div>
              <div className="mt-1.5">{renderRupeeCompact(metrics.totalDeposits)}</div>
              <p className="mt-2 text-[11px] text-[#64748B]">Excluded from dues</p>
            </div>

            <button
              type="button"
              onClick={() =>
                metrics.vacantCount > 0 && onViewVacantUnits
                  ? onViewVacantUnits()
                  : onNavigateTab('properties')
              }
              className="text-left rounded-[14px] border border-[#E2E8F0] bg-white p-3.5 elevation-tier-1 hover:border-[#BFDBFE] transition-colors"
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-[12px] font-medium text-[#475569]">Occupancy</span>
                <span className="text-[11px] font-semibold text-[#065F46] tabular-nums">
                  {metrics.occupiedCount}/{units.length} Units
                </span>
              </div>
              <div className="mt-1.5 flex items-baseline gap-1">
                <span className="text-[22px] font-bold leading-7 tracking-[-0.02em] text-[#0F172A] tabular-nums">
                  {metrics.occupancyPct.toFixed(0)}%
                </span>
                <span className="text-[11px] font-medium text-[#64748B]">leased</span>
              </div>
              <p className="mt-2 text-[11px] text-[#64748B] tabular-nums">
                {units.length === 0
                  ? 'No units added yet'
                  : metrics.vacantCount > 0
                    ? `${metrics.vacantCount} vacant ${metrics.vacantCount === 1 ? 'unit' : 'units'}`
                    : '100% occupied'}
              </p>
            </button>
          </section>

          {/* Portfolio Vacancy Summary Card */}
          {(() => {
            const vacancyPctDisplay = metrics.vacancyPct.toFixed(1).replace(/\.0$/, '');
            const isHealthy = units.length > 0 && metrics.vacancyPct <= 15;
            const isModerate = units.length > 0 && metrics.vacancyPct > 15 && metrics.vacancyPct <= 30;
            const isHigh = units.length > 0 && metrics.vacancyPct > 30;
            const barColor = isHigh
              ? 'bg-[#DC2626]'
              : isModerate
                ? 'bg-[#D97706]'
                : 'bg-[#059669]';

            return (
              <section
                aria-label="Portfolio vacancy health"
                className="rounded-[14px] border border-[#E2E8F0] bg-white p-3.5 elevation-tier-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12px] font-medium text-[#475569]">
                    <DoorOpen className="h-3.5 w-3.5 text-[#1D4ED8]" />
                    <span>Portfolio Vacancy</span>
                  </div>

                  {units.length === 0 ? (
                    <span className="text-[11px] font-semibold text-[#64748B]">
                      No units
                    </span>
                  ) : metrics.vacantCount === 0 ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#065F46]">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>Healthy · Fully leased</span>
                    </span>
                  ) : isHealthy ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#065F46]">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>Healthy</span>
                    </span>
                  ) : isModerate ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#92400E]">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      <span>Watch · Moderate</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#991B1B]">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      <span>Attention · High vacancy</span>
                    </span>
                  )}
                </div>

                <div className="mt-2 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-[24px] font-bold leading-7 tracking-[-0.02em] text-[#0F172A] tabular-nums">
                        {metrics.vacantCount}
                      </span>
                      <span className="text-[13px] font-medium text-[#475569]">
                        {metrics.vacantCount === 1 ? 'vacant unit' : 'vacant units'}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[12px] text-[#475569] tabular-nums">
                      <span className="font-semibold text-[#0F172A]">{vacancyPctDisplay}%</span>{' '}
                      of {units.length} {units.length === 1 ? 'unit' : 'units'} vacant
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      onViewVacantUnits ? onViewVacantUnits() : onNavigateTab('properties')
                    }
                    className="inline-flex min-h-[44px] items-center gap-1 rounded-[8px] border border-[#E2E8F0] bg-[#F8F9FB] px-3 text-[12px] font-semibold text-[#1D4ED8] hover:bg-[#EFF6FF] transition-colors whitespace-nowrap shrink-0"
                  >
                    <span>{metrics.vacantCount > 0 ? 'View Vacant' : 'Properties'}</span>
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="mt-2.5">
                  <div
                    className="h-1.5 w-full overflow-hidden rounded-full bg-[#F1F4F8]"
                    role="progressbar"
                    aria-valuenow={Math.round(metrics.vacancyPct)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label="Portfolio vacancy percentage"
                  >
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                      style={{ width: `${Math.min(100, metrics.vacancyPct)}%` }}
                    />
                  </div>
                  <p className="mt-1.5 text-[11px] text-[#64748B] tabular-nums">
                    {units.length === 0
                      ? 'Add units to track occupancy and vacancy rate'
                      : metrics.vacantCount === 0
                        ? `100% occupied across ${metrics.occupiedCount} active ${metrics.occupiedCount === 1 ? 'lease' : 'leases'}`
                        : `${formatDisplayINR(metrics.vacantAskingRent, privacyMode)}/mo potential rent · ${metrics.occupiedCount} occupied`}
                  </p>
                </div>
              </section>
            );
          })()}

          {/* PWA Install Prompt (auto-hides when installed) */}
          <PWAInstallPromptCard onInstalled={onInstalledToast} />

      {/* Main Desktop 2-Column Section: Priority Queue & Collection Trajectory */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
      {/* Priority Rent Queue */}
      <section className="rounded-[16px] border border-[#E2E8F0] bg-white elevation-tier-1 overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-[#EDF2F7] px-4 py-3.5">
          <div>
            <h2 className="text-[16px] font-semibold text-[#0F172A]">Priority Rent Queue</h2>
            <p className="text-[11px] text-[#475569]">
              {activeMonthLabel} open &amp; overdue rent dues
            </p>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {onGenerateObligations && isViewingCurrentMonth && (
              <button
                type="button"
                onClick={onGenerateObligations}
                className="min-h-[44px] px-2 text-[12px] font-semibold text-[#475569] hover:text-[#0F172A] whitespace-nowrap"
              >
                Generate Dues
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                onInspectMonthInPayments
                  ? onInspectMonthInPayments(selectedMonthIso)
                  : onNavigateTab('payments')
              }
              className="min-h-[44px] px-2 text-[13px] font-semibold text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap"
            >
              View All
            </button>
          </div>
        </div>

        {priorityQueue.length === 0 ? (
          <div className="p-4">
            {units.length === 0 ? (
              <EmptyState
                headline="No Units Added Yet"
                description="Add a property and residential or commercial units to start tracking monthly rent cycles."
                actionLabel={onAddProperty ? 'Add Property / Unit' : 'Go to Properties'}
                onAction={onAddProperty ?? (() => onNavigateTab('properties'))}
                icon={<Building2 className="h-6 w-6 text-[#1D4ED8]" />}
              />
            ) : metrics.occupiedCount === 0 ? (
              <EmptyState
                headline="No Occupied Units Yet"
                description="Assign a tenant to any vacant unit below to begin tracking rent collections."
                actionLabel="Go to Properties"
                onAction={() => onNavigateTab('properties')}
                icon={<UserPlus className="h-6 w-6 text-[#1D4ED8]" />}
              />
            ) : (
              <EmptyState
                headline={`All ${activeMonthLabel} Rents Collected`}
                description="Every occupied unit has settled its rent and utility dues for this cycle."
                actionLabel="View Payment Receipts"
                onAction={() =>
                  onInspectMonthInPayments
                    ? onInspectMonthInPayments(selectedMonthIso)
                    : onNavigateTab('payments')
                }
                icon={<CheckCircle2 className="h-6 w-6 text-[#059669]" />}
              />
            )}
          </div>
        ) : (
          <div className="divide-y divide-[#EDF2F7]">
            {priorityQueue.map(({ unit, obligation: obl }) => {
              const property = propertyMap.get(unit.propertyId);
              const tenant = unit.tenantId ? tenantMap.get(unit.tenantId) : undefined;
              const proratedFallback = calculateProratedRentForMoveIn({
                monthlyRentRupees: unit.monthlyRent,
                billingCycle: selectedMonthIso,
                leaseStartIso: tenant?.leaseStart,
              }).effectiveRentRupees;
              const totalDue = obl
                ? obl.balance
                : proratedFallback + unit.monthlyMaintenance + unit.utilityPending;
              const rowStatus = obl ? obl.uiStatus : unit.status;

              return (
                <div key={obl ? obl.id : unit.id} className="px-4 py-3.5 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => onSelectUnit(unit)}
                      className="min-w-0 flex-1 text-left focus-visible:outline-2 focus-visible:outline-[#1D4ED8] rounded"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[14px] font-semibold text-[#0F172A]">
                          {unit.title}
                        </span>
                        <StatusBadge
                          status={rowStatus}
                          dueInDays={unit.dueInDays}
                          overdueDays={unit.overdueDays}
                        />
                      </div>
                      <div className="mt-1 text-[12px] text-[#475569] truncate">
                        <span className="font-medium text-[#0F172A]">
                          {tenant?.name ?? 'Tenant'}
                        </span>
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        <span>{property?.city}</span>
                      </div>
                      {obl && obl.amountReceived > 0 ? (
                        <div className="mt-0.5 text-[11px] font-medium text-[#1D4ED8] tabular-nums">
                          Received {formatDisplayINR(obl.amountReceived, privacyMode)} of {formatDisplayINR(obl.amountDue, privacyMode)} · Partial balance open
                        </div>
                      ) : unit.utilityPending > 0 ? (
                        <div className="mt-0.5 text-[11px] text-[#64748B] tabular-nums">
                          Incl. {formatDisplayINR(unit.utilityPending, privacyMode)} utility share
                        </div>
                      ) : null}
                    </button>

                    <div className="text-right shrink-0">
                      <div className="text-[15px] font-bold text-[#0F172A] tabular-nums">
                        {formatDisplayINR(totalDue, privacyMode)}
                      </div>
                      <div className="text-[11px] text-[#64748B]">
                        Due {obl ? formatIndianDate(obl.dueDate) : `Day ${unit.dueDayOfMonth}`}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {tenant && (
                      <>
                        <button
                          type="button"
                          onClick={() => onQuickDial(tenant)}
                          aria-label={`Call ${tenant.name}`}
                          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[8px] border border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F8F9FB] transition-colors"
                        >
                          <Phone className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenWhatsApp(unit, tenant)}
                          aria-label={`Send WhatsApp rent reminder to ${tenant.name}`}
                          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[8px] border border-[#E2E8F0] bg-white text-[#059669] hover:bg-[#ECFDF5] transition-colors"
                        >
                          <MessageSquare className="h-4 w-4" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => onRecordPayment(unit)}
                      className="inline-flex h-11 flex-1 items-center justify-center rounded-[8px] bg-[#1D4ED8] px-4 text-[13px] font-semibold text-white hover:bg-[#1E40AF] transition-colors whitespace-nowrap"
                    >
                      Record Payment
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 6-Month Collection Trajectory */}
      <section className="rounded-[16px] border border-[#E2E8F0] bg-white p-4 elevation-tier-1">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-[16px] font-semibold text-[#0F172A]">
              Collection Trajectory
            </h2>
            <p className="text-[12px] text-[#475569]">
              {displayedCashflow.length >= 2
                ? `${displayedCashflow[0].month} – ${displayedCashflow[displayedCashflow.length - 1].month} realized vs. expected`
                : '6-month window realized vs. expected'}
            </p>
          </div>
          <div className="flex items-center gap-3 text-[11px] font-medium text-[#475569]">
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-xs bg-[#1D4ED8]" />
              Paid
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-xs bg-[#DAE2FD]" />
              Target
            </span>
          </div>
        </div>

        <div className="mt-4">
          <div className="grid grid-cols-6 gap-2 items-end h-[140px] pt-5 border-b border-[#E2E8F0]">
            {displayedCashflow.map((item) => {
              const expectedHeight = Math.round((item.expected / maxChartVal) * 110);
              const collectedHeight = Math.round((item.collected / maxChartVal) * 110);
              const isSelected = Boolean(item.monthIso && selectedMonthIso === item.monthIso);

              return (
                <button
                  key={item.monthIso ?? item.month}
                  type="button"
                  onClick={() => {
                    if (item.monthIso) setSelectedMonthIso(item.monthIso);
                  }}
                  aria-label={`Inspect ${item.month} cashflow`}
                  className={`relative flex flex-col items-center justify-end h-full focus-visible:outline-2 focus-visible:outline-[#1D4ED8] rounded transition-colors ${
                    isSelected ? 'bg-[#EFF6FF]/60' : 'hover:bg-[#F8F9FB]'
                  }`}
                >
                  {isSelected && (
                    <div className="absolute -top-1 z-10 -translate-y-full rounded-[8px] bg-[#0F172A] px-2 py-1 text-[10px] font-medium text-white whitespace-nowrap elevation-tier-3 tabular-nums">
                      {formatDisplayINR(item.collected, privacyMode)}
                    </div>
                  )}
                  <div className="flex items-end gap-1 w-full justify-center">
                    <div
                      className="w-2.5 rounded-t-[3px] bg-[#DAE2FD]"
                      style={{ height: `${expectedHeight}px` }}
                    />
                    <div
                      className={`w-2.5 rounded-t-[3px] ${isSelected ? 'bg-[#1E40AF]' : 'bg-[#1D4ED8]'}`}
                      style={{ height: `${collectedHeight}px` }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-6 gap-2 pt-2 text-center">
            {displayedCashflow.map((item) => {
              const isSelected = Boolean(item.monthIso && selectedMonthIso === item.monthIso);
              return (
                <button
                  key={item.monthIso ?? item.month}
                  type="button"
                  onClick={() => {
                    if (item.monthIso) setSelectedMonthIso(item.monthIso);
                  }}
                  className={`text-[11px] font-semibold ${
                    isSelected ? 'text-[#1D4ED8]' : 'text-[#475569]'
                  }`}
                >
                  {item.month}
                </button>
              );
            })}
          </div>
        </div>

        {/* Selected Month Detailed Breakdown */}
        <div className="mt-4 rounded-[12px] border border-[#E2E8F0] bg-[#F8F9FB] p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12px] font-bold text-[#0F172A]">
              {activeMonthLabel} Breakdown
            </span>
            <div className="flex items-center gap-3">
              {onOpenMonthlyReport && (
                <button
                  type="button"
                  onClick={() => onOpenMonthlyReport(selectedMonthIso)}
                  className="inline-flex min-h-[36px] items-center gap-1 text-[11px] font-semibold text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap"
                >
                  <FileText className="h-3.5 w-3.5" />
                  <span>Monthly Report</span>
                </button>
              )}
              {onInspectMonthInPayments && (
                <button
                  type="button"
                  onClick={() => onInspectMonthInPayments(selectedMonthIso)}
                  className="inline-flex min-h-[36px] items-center gap-1 text-[11px] font-semibold text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap"
                >
                  <span>View Ledger</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2 text-[11px]">
            <div className="rounded-[8px] bg-white px-2.5 py-2 border border-[#E2E8F0]">
              <div className="text-[#64748B]">Expected</div>
              <div className="mt-0.5 font-bold text-[#0F172A] tabular-nums">
                {formatDisplayINR(metrics.expectedRent, privacyMode)}
              </div>
            </div>
            <div className="rounded-[8px] bg-white px-2.5 py-2 border border-[#E2E8F0]">
              <div className="text-[#64748B]">Collected</div>
              <div className="mt-0.5 font-bold text-[#059669] tabular-nums">
                {formatDisplayINR(metrics.collectedRent, privacyMode)}
              </div>
            </div>
            <div className="rounded-[8px] bg-white px-2.5 py-2 border border-[#E2E8F0]">
              <div className="text-[#64748B]">Expenses</div>
              <div className="mt-0.5 font-bold text-[#DC2626] tabular-nums">
                {formatDisplayINR(metrics.expensesAmount, privacyMode)}
              </div>
            </div>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5 border-t border-[#EDF2F7] pt-3.5">
          {properties.map((prop) => {
            const propUnits = units.filter((u) => u.propertyId === prop.id);
            const propRent = propUnits
              .filter((u) => u.status !== 'vacant')
              .reduce((s, u) => s + u.monthlyRent, 0);
            return (
              <button
                key={prop.id}
                type="button"
                onClick={() =>
                  onSelectProperty ? onSelectProperty(prop.id) : onNavigateTab('properties')
                }
                className="text-left rounded-[8px] bg-[#F8F9FB] px-3 py-2 hover:bg-[#EFF6FF] transition-colors"
              >
                <div className="text-[11px] font-semibold text-[#475569] truncate">
                  {prop.name} · {propUnits.length} {propUnits.length === 1 ? 'unit' : 'units'}
                </div>
                <div className="mt-0.5 text-[14px] font-bold text-[#0F172A] tabular-nums">
                  {formatDisplayINR(propRent, privacyMode)}
                </div>
              </button>
            );
          })}
        </div>
      </section>
      </div>

      {/* Bottom Desktop 2-Column Section: Vacancy Watchlist & Upcoming Renewals */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
      {/* Vacant Units */}
      <section className="rounded-[16px] border border-[#E2E8F0] bg-white elevation-tier-1 overflow-hidden">
        <div className="flex items-center justify-between gap-2 border-b border-[#EDF2F7] px-4 py-3.5">
          <div className="flex items-center gap-2">
            <Building2 className="h-4 w-4 text-[#475569]" />
            <h2 className="text-[15px] font-semibold text-[#0F172A]">Vacancy Watchlist</h2>
          </div>
          <span className="text-[12px] font-semibold text-[#475569] tabular-nums">
            {vacantUnits.length} Vacant
          </span>
        </div>

        {vacantUnits.length === 0 ? (
          <div className="px-4 py-5 text-[13px] text-[#475569]">
            All units across your portfolio are currently leased.
          </div>
        ) : (
          <div className="divide-y divide-[#EDF2F7]">
            {vacantUnits.map((unit) => {
              const prop = propertyMap.get(unit.propertyId);
              return (
                <div key={unit.id} className="px-4 py-3.5 space-y-3">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[14px] font-semibold text-[#0F172A]">
                        {unit.title}
                      </span>
                      <StatusBadge status="vacant" vacantDays={unit.vacantDays} />
                    </div>
                    <p className="mt-1 text-[12px] text-[#475569]">
                      {[prop?.locality, prop?.city].filter(Boolean).join(', ')}
                    </p>
                    <p className="mt-1 text-[13px] font-semibold text-[#0F172A] tabular-nums">
                      Asking {formatDisplayINR(unit.monthlyRent, privacyMode)}/mo
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onAssignTenant(unit)}
                      className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-[8px] bg-[#1D4ED8] px-3 text-[13px] font-semibold text-white hover:bg-[#1E40AF] transition-colors"
                    >
                      <UserPlus className="h-4 w-4" />
                      <span>Assign Tenant</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onSelectUnit(unit)}
                      className="inline-flex h-11 items-center justify-center rounded-[8px] border border-[#E2E8F0] bg-white px-3.5 text-[13px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] transition-colors"
                    >
                      Specs
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Upcoming Lease Renewals */}
      <section className="rounded-[16px] border border-[#E2E8F0] bg-white elevation-tier-1 overflow-hidden">
        <div className="flex items-center justify-between gap-2 border-b border-[#EDF2F7] px-4 py-3.5">
          <div className="flex items-center gap-2">
            <CalendarClock className="h-4 w-4 text-[#475569]" />
            <h2 className="text-[15px] font-semibold text-[#0F172A]">Upcoming Renewals</h2>
          </div>
          <span className="text-[12px] font-semibold text-[#92400E] tabular-nums">
            Within 60d
          </span>
        </div>

        {upcomingRenewals.length === 0 ? (
          <div className="px-4 py-5 text-[13px] text-[#475569]">
            No leases expiring within the next 60 days.
          </div>
        ) : (
          <div className="divide-y divide-[#EDF2F7]">
            {upcomingRenewals.map(({ tenant, unit, daysLeft }) => {
              if (!unit) return null;
              const escalatedRent = Math.round(
                unit.monthlyRent * (1 + tenant.escalationPercent / 100)
              );
              return (
                <div key={tenant.id} className="px-4 py-3.5 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[14px] font-semibold text-[#0F172A] truncate">
                        {tenant.name}
                      </div>
                      <div className="mt-0.5 text-[12px] text-[#475569]">
                        {unit.unitCode} · Ends {formatIndianDate(tenant.leaseEnd)}
                      </div>
                    </div>
                    <span className="inline-flex h-6 items-center rounded-full border border-[#FDE68A] bg-[#FFFBEB] px-2.5 text-[11px] font-semibold text-[#92400E] tabular-nums whitespace-nowrap shrink-0">
                      {daysLeft}d left
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2 border-t border-[#EDF2F7] pt-2.5">
                    <div className="text-[12px] text-[#475569] tabular-nums">
                      <span>{formatDisplayINR(unit.monthlyRent, privacyMode)}</span>
                      <span className="mx-1 text-[#94A3B8]">→</span>
                      <span className="font-semibold text-[#059669]">
                        {formatDisplayINR(escalatedRent, privacyMode)} (+{tenant.escalationPercent}%)
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={renewingTenantId === tenant.id}
                      onClick={async () => {
                        setRenewingTenantId(tenant.id);
                        try {
                          await onApplyRenewal(tenant, unit);
                        } finally {
                          setRenewingTenantId(null);
                        }
                      }}
                      className="inline-flex h-10 items-center gap-1 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12px] font-semibold text-[#1D4ED8] hover:bg-[#EFF6FF] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{renewingTenantId === tenant.id ? 'Extending...' : 'Extend 11 Mo'}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
      </div>
        </>
      )}
    </div>
  );
};
