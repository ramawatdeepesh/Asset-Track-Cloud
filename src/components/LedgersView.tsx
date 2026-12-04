import React, { useMemo, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Paperclip,
  Pencil,
  Plus,
  RefreshCw,
  Search,
} from 'lucide-react';
import {
  GstFilterMode,
  LedgerEntry,
  Property,
  RentObligation,
  RentStatus,
  Unit,
} from '../types/assetTrack';
import { formatDisplayINR, formatIndianDate } from '../utils/formatters';
import {
  entryHasGst,
  getEntryGstAmount,
  getEntryWithGstAmount,
  getEntryWithoutGstAmount,
  GST_FILTER_OPTIONS,
  matchesGstFilter,
} from '../utils/gst';
import {
  formatBillingCycleLabel,
  shiftBillingCycle,
  toDateOnlyInTimeZone,
} from '../domain/rentWorkflow';
import { StatusBadge } from './StatusBadge';
import { EmptyState, ErrorState, LedgerSkeletonRows } from './StateViews';
import { sanitizeCsvCell } from '../utils/monthlyReportPdf';
import { saveOrShareExportFile } from '../utils/mobileDownload';

interface LedgersViewProps {
  ledger: LedgerEntry[];
  units: Unit[];
  properties: Property[];
  obligations?: RentObligation[];
  tenants?: Array<{ id: string; name: string }>;
  selectedMonth?: string;
  onSelectMonth?: (monthIso: string) => void;
  statusFilter?: LedgerFilter;
  onStatusFilterChange?: (next: LedgerFilter) => void;
  isRefreshing: boolean;
  ledgerError: string | null;
  onRefreshLedger: () => void;
  onClearError: () => void;
  onAddExpense: () => void;
  onEditExpense?: (entry: LedgerEntry) => void;
  onRecordForUnit: (unit: Unit) => void;
  onViewReceipt: (entry: LedgerEntry) => void;
  onOpenPrivateReceiptDoc?: (entry: LedgerEntry) => void;
  onReversePayment?: (entry: LedgerEntry, reason: string) => Promise<void> | void;
  onExportSuccess: () => void;
  privacyMode?: boolean;
  isPro?: boolean;
  onOpenMonthlyReport?: (monthIso?: string) => void;
}

export type LedgerFilter = 'all' | 'paid' | 'due_soon' | 'overdue';

export const LedgersView: React.FC<LedgersViewProps> = ({
  ledger,
  units,
  properties,
  obligations = [],
  tenants = [],
  selectedMonth,
  onSelectMonth,
  statusFilter: controlledStatusFilter,
  onStatusFilterChange,
  isRefreshing,
  ledgerError,
  onRefreshLedger,
  onClearError,
  onAddExpense,
  onEditExpense,
  onRecordForUnit,
  onViewReceipt,
  onOpenPrivateReceiptDoc,
  onReversePayment,
  onExportSuccess,
  privacyMode = false,
  onOpenMonthlyReport,
}) => {
  const [search, setSearch] = useState('');
  const [internalStatusFilter, setInternalStatusFilter] = useState<LedgerFilter>('all');
  const [internalMonth, setInternalMonth] = useState<string>('all');
  const [gstFilter, setGstFilter] = useState<GstFilterMode>('all');
  const [gstColumnView, setGstColumnView] = useState<'both' | 'with_gst' | 'without_gst'>('both');
  const [reversingId, setReversingId] = useState<string | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [isReversing, setIsReversing] = useState(false);

  const statusFilter = controlledStatusFilter ?? internalStatusFilter;
  const setStatusFilter = (next: LedgerFilter) => {
    if (onStatusFilterChange) onStatusFilterChange(next);
    else setInternalStatusFilter(next);
  };

  const monthFilter = selectedMonth ?? internalMonth;
  const setMonthFilter = (next: string) => {
    if (onSelectMonth) {
      onSelectMonth(next);
    } else {
      setInternalMonth(next);
    }
  };

  const currentMonthIso = useMemo(
    () => toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata').slice(0, 7),
    []
  );

  const unitMap = useMemo(() => new Map(units.map((u) => [u.id, u])), [units]);
  const propertyMap = useMemo(() => new Map(properties.map((p) => [p.id, p])), [properties]);
  const tenantMap = useMemo(() => new Map(tenants.map((t) => [t.id, t])), [tenants]);
  const obligationMap = useMemo(
    () => new Map(obligations.map((o) => [o.id, o])),
    [obligations]
  );

  const monthScopedObligations = useMemo(() => {
    const openObs = obligations.filter((o) => o.balance > 0);
    if (monthFilter === 'all') return openObs;
    return openObs.filter((o) => o.billingCycle === monthFilter);
  }, [obligations, monthFilter]);

  const filteredOpenObligations = useMemo(() => {
    if (statusFilter === 'paid') return [];
    const q = search.trim().toLowerCase();
    return monthScopedObligations
      .filter((ob) => {
        if (statusFilter === 'overdue' && ob.uiStatus !== 'overdue') return false;
        if (statusFilter === 'due_soon' && ob.uiStatus !== 'due_soon') return false;
        if (!q) return true;
        const unit = unitMap.get(ob.unitId);
        const prop = propertyMap.get(ob.propertyId);
        const tenant = tenantMap.get(ob.tenantId);
        return (
          (tenant?.name.toLowerCase().includes(q) ?? false) ||
          (unit?.unitCode.toLowerCase().includes(q) ?? false) ||
          (unit?.title.toLowerCase().includes(q) ?? false) ||
          (prop?.name.toLowerCase().includes(q) ?? false) ||
          (prop?.city.toLowerCase().includes(q) ?? false)
        );
      })
      .sort((a, b) => {
        if (a.uiStatus === 'overdue' && b.uiStatus !== 'overdue') return -1;
        if (b.uiStatus === 'overdue' && a.uiStatus !== 'overdue') return 1;
        return a.dueDate.localeCompare(b.dueDate);
      });
  }, [monthScopedObligations, statusFilter, search, unitMap, propertyMap, tenantMap]);

  const monthScopedLedger = useMemo(() => {
    if (monthFilter === 'all') return ledger;
    return ledger.filter((entry) => {
      const entryMonth = entry.billingCycleIso || entry.date.slice(0, 7);
      return entryMonth === monthFilter;
    });
  }, [ledger, monthFilter]);

  const filteredLedger = useMemo(() => {
    const q = search.trim().toLowerCase();
    return monthScopedLedger
      .filter((entry) => {
        if (statusFilter !== 'all' && entry.status !== statusFilter) return false;
        if (!matchesGstFilter(entry, gstFilter)) return false;
        if (!q) return true;
        const unit = unitMap.get(entry.unitId);
        const prop = propertyMap.get(entry.propertyId);
        return (
          entry.tenantName.toLowerCase().includes(q) ||
          entry.referenceId.toLowerCase().includes(q) ||
          (unit?.unitCode.toLowerCase().includes(q) ?? false) ||
          (unit?.title.toLowerCase().includes(q) ?? false) ||
          (prop?.city.toLowerCase().includes(q) ?? false)
        );
      })
      .sort((a, b) => {
        const rank: Record<RentStatus, number> = {
          overdue: 0,
          due_soon: 1,
          vacant: 2,
          paid: 3,
        };
        if (rank[a.status] !== rank[b.status]) return rank[a.status] - rank[b.status];
        return b.date.localeCompare(a.date);
      });
  }, [monthScopedLedger, search, statusFilter, gstFilter, unitMap, propertyMap]);

  const summary = useMemo(() => {
    const gstScoped = monthScopedLedger.filter((l) => matchesGstFilter(l, gstFilter));
    const settledEntries = gstScoped.filter(
      (l) =>
        l.status === 'paid' &&
        l.entryType !== 'Maintenance Expense' &&
        l.entryType !== 'Utility Bill' &&
        l.entryKind !== 'reversal' &&
        l.receiptStatus !== 'reversed' &&
        l.totalAmount > 0
    );
    const settledInflow = settledEntries.reduce((s, l) => s + getEntryWithGstAmount(l), 0);
    const settledWithoutGst = settledEntries.reduce((s, l) => s + getEntryWithoutGstAmount(l), 0);
    const settledGst = settledEntries.reduce((s, l) => s + getEntryGstAmount(l), 0);
    const pendingInflow = monthScopedObligations.reduce((s, o) => s + o.balance, 0);
    const expenseEntries = gstScoped.filter(
      (l) => l.entryType === 'Maintenance Expense' || l.entryType === 'Utility Bill'
    );
    const expensesOutflow = expenseEntries.reduce((s, l) => s + getEntryWithGstAmount(l), 0);
    const expensesWithoutGst = expenseEntries.reduce((s, l) => s + getEntryWithoutGstAmount(l), 0);
    return {
      settledInflow,
      settledWithoutGst,
      settledGst,
      pendingInflow,
      expensesOutflow,
      expensesWithoutGst,
    };
  }, [monthScopedLedger, monthScopedObligations, gstFilter]);

  const handleStepMonth = (dir: -1 | 1) => {
    if (monthFilter === 'all') {
      if (dir === -1) {
        setMonthFilter(currentMonthIso);
      }
      return;
    }
    if (dir === 1 && monthFilter >= currentMonthIso) return;
    const next = shiftBillingCycle(monthFilter, dir);
    setMonthFilter(next > currentMonthIso ? currentMonthIso : next);
  };

  const canStepNewer = monthFilter !== 'all' && monthFilter < currentMonthIso;

  const handleDownloadCsv = async () => {
    const headers = [
      'Date',
      'Cycle',
      'Unit',
      'Tenant / Payee',
      'Type',
      'Category',
      'Rent (INR)',
      'Utility/Maint (INR)',
      'GST Status',
      'GST Rate (%)',
      'Without GST (INR)',
      'GST Amount (INR)',
      'With GST Total (INR)',
      'Mode',
      'Reference',
      'Status',
    ];
    const rows = filteredLedger.map((entry) => {
      const unit = unitMap.get(entry.unitId);
      const categoryLabel =
        entry.vendorCategory === 'Other' && entry.vendorCategoryComments
          ? `Other (${entry.vendorCategoryComments})`
          : entry.vendorCategory || '';
      const hasGst = entryHasGst(entry);
      return [
        entry.date,
        entry.billingCycle,
        unit?.unitCode ?? entry.unitId,
        entry.tenantName,
        entry.entryType,
        categoryLabel,
        entry.rentAmount,
        entry.utilityAmount,
        hasGst ? 'With GST' : 'Without GST',
        entry.gstRate ?? 0,
        getEntryWithoutGstAmount(entry),
        getEntryGstAmount(entry),
        getEntryWithGstAmount(entry),
        entry.mode,
        entry.referenceId,
        entry.receiptStatus === 'reversed' ? 'reversed' : entry.status,
      ]
        .map(sanitizeCsvCell)
        .join(',');
    });
    const csv = [headers.map(sanitizeCsvCell).join(','), ...rows].join('\n');
    const gstSuffix = gstFilter === 'all' ? '' : `-${gstFilter}`;
    const fileName = `asset-track-payments-${monthFilter === 'all' ? 'all' : monthFilter}${gstSuffix}.csv`;
    try {
      await saveOrShareExportFile({
        content: csv,
        fileName,
        mimeType: 'text/csv;charset=utf-8;',
      });
      onExportSuccess();
    } catch {
      // ignore cancelled share sheet
    }
  };

  return (
    <div className="space-y-4">
      {/* Page Title */}
      <div className="flex items-center justify-between gap-2">
        <div>
          <h1 className="text-[22px] font-bold leading-7 tracking-[-0.015em] text-[#0F172A]">
            Payments
          </h1>
          <p className="text-[12px] text-[#475569]">
            {monthFilter === 'all'
              ? 'All months · Rent receipts, utility splits & HRA PDFs'
              : `${formatBillingCycleLabel(monthFilter)} · Month-wise ledger & HRA PDFs`}
          </p>
        </div>

        <button
          type="button"
          onClick={onAddExpense}
          className="inline-flex h-11 items-center justify-center gap-1.5 rounded-[8px] bg-[#1D4ED8] px-3.5 text-[13px] font-semibold text-white hover:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="h-4 w-4" />
          <span>Log Bill</span>
        </button>
      </div>

      {/* Month-Wise Data Selector (any past month supported) */}
      <div className="flex items-center gap-1.5 rounded-[12px] border border-[#E2E8F0] bg-white p-1.5 elevation-tier-1">
        <button
          type="button"
          onClick={() => handleStepMonth(-1)}
          aria-label="Previous month"
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-[#E2E8F0] bg-[#F8F9FB] text-[#475569] hover:text-[#0F172A] transition-colors"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>

        {monthFilter === 'all' ? (
          <button
            type="button"
            onClick={() => setMonthFilter(currentMonthIso)}
            className="inline-flex h-9 flex-1 min-w-0 items-center justify-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-[#F8F9FB] px-3 text-[13px] font-semibold text-[#0F172A] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] transition-colors truncate"
          >
            <Calendar className="h-3.5 w-3.5 shrink-0 text-[#1D4ED8]" />
            <span className="truncate">All Months ({ledger.length}) · Pick Month</span>
          </button>
        ) : (
          <div className="relative flex-1 min-w-0">
            <Calendar className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#1D4ED8]" />
            <input
              type="month"
              aria-label="Filter payments by month"
              max={currentMonthIso}
              value={monthFilter}
              onChange={(e) => {
                if (!e.target.value) {
                  setMonthFilter('all');
                } else if (/^\d{4}-\d{2}$/.test(e.target.value)) {
                  setMonthFilter(
                    e.target.value > currentMonthIso ? currentMonthIso : e.target.value
                  );
                }
              }}
              className="h-9 w-full rounded-[8px] border border-[#E2E8F0] bg-[#F8F9FB] pl-8 pr-2.5 text-[13px] font-semibold text-[#0F172A] focus:outline-2 focus:outline-[#1D4ED8] tabular-nums"
            />
          </div>
        )}

        <button
          type="button"
          onClick={() => handleStepMonth(1)}
          disabled={!canStepNewer}
          aria-label="Next month"
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] border border-[#E2E8F0] bg-[#F8F9FB] text-[#475569] hover:text-[#0F172A] disabled:opacity-40 transition-colors"
        >
          <ChevronRight className="h-4 w-4" />
        </button>

        {monthFilter !== 'all' && (
          <button
            type="button"
            onClick={() => setMonthFilter('all')}
            className="inline-flex h-9 shrink-0 items-center rounded-[8px] bg-[#EFF6FF] px-2.5 text-[11px] font-semibold text-[#1D4ED8] hover:bg-[#DBEAFE] transition-colors whitespace-nowrap"
          >
            All
          </button>
        )}
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-3 gap-2">
        <div className="rounded-[12px] border border-[#E2E8F0] bg-white p-3 elevation-tier-1">
          <div className="text-[11px] font-medium text-[#475569]">
            {gstColumnView === 'without_gst' ? 'Settled (Excl. GST)' : 'Settled (With GST)'}
          </div>
          <div className="mt-0.5 text-[14px] font-bold text-[#059669] tabular-nums">
            {formatDisplayINR(
              gstColumnView === 'without_gst' ? summary.settledWithoutGst : summary.settledInflow,
              privacyMode
            )}
          </div>
          {summary.settledGst > 0 && (
            <div className="mt-0.5 text-[10px] font-medium text-[#64748B] tabular-nums truncate">
              Excl. {formatDisplayINR(summary.settledWithoutGst, privacyMode)} · GST {formatDisplayINR(summary.settledGst, privacyMode)}
            </div>
          )}
        </div>
        <div className="rounded-[12px] border border-[#E2E8F0] bg-white p-3 elevation-tier-1">
          <div className="text-[11px] font-medium text-[#475569]">Pending</div>
          <div className="mt-0.5 text-[14px] font-bold text-[#0F172A] tabular-nums">
            {formatDisplayINR(summary.pendingInflow, privacyMode)}
          </div>
        </div>
        <div className="rounded-[12px] border border-[#E2E8F0] bg-white p-3 elevation-tier-1">
          <div className="text-[11px] font-medium text-[#475569]">
            {gstColumnView === 'without_gst' ? 'Outflows (Excl. GST)' : 'Outflows'}
          </div>
          <div className="mt-0.5 text-[14px] font-bold text-[#0F172A] tabular-nums">
            {formatDisplayINR(
              gstColumnView === 'without_gst' ? summary.expensesWithoutGst : summary.expensesOutflow,
              privacyMode
            )}
          </div>
        </div>
      </div>

      {/* Search & Utility Toolbar */}
      <div className="space-y-2.5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94A3B8]" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search tenant, unit code, or UTR..."
            aria-label="Search payment entries"
            className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white pl-10 pr-4 text-[14px] text-[#0F172A] placeholder:text-[#94A3B8] transition-all"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onRefreshLedger}
            disabled={isRefreshing}
            className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-2.5 text-[12px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] disabled:opacity-60 transition-colors whitespace-nowrap"
          >
            <RefreshCw className={`h-3.5 w-3.5 shrink-0 ${isRefreshing ? 'animate-spin text-[#1D4ED8]' : 'text-[#475569]'}`} />
            <span>{isRefreshing ? 'Refreshing...' : 'Refresh'}</span>
          </button>

          <button
            type="button"
            onClick={handleDownloadCsv}
            className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-2.5 text-[12px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] transition-colors whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5 shrink-0 text-[#475569]" />
            <span>Export CSV</span>
          </button>

          {onOpenMonthlyReport && (
            <button
              type="button"
              onClick={() =>
                onOpenMonthlyReport(monthFilter !== 'all' ? monthFilter : undefined)
              }
              className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-[8px] border border-[#BFDBFE] bg-[#EFF6FF] px-2.5 text-[12px] font-semibold text-[#1D4ED8] hover:bg-[#DBEAFE] transition-colors whitespace-nowrap"
            >
              <FileText className="h-3.5 w-3.5 shrink-0" />
              <span>Monthly Report</span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-4 gap-1 rounded-[10px] bg-[#F1F4F8] p-1">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'overdue', label: 'Overdue' },
              { id: 'due_soon', label: 'Due Soon' },
              { id: 'paid', label: 'Paid' },
            ] as const
          ).map((tab) => {
            const active = statusFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`min-h-[36px] rounded-[7px] px-2 text-[12px] font-semibold transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-white text-[#0F172A] elevation-tier-1'
                    : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* GST Filter Dropdown + With GST / Without GST Column Selector */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div>
            <label htmlFor="ledger-gst-filter" className="sr-only">
              Filter by GST status
            </label>
            <select
              id="ledger-gst-filter"
              value={gstFilter}
              onChange={(e) => setGstFilter(e.target.value as GstFilterMode)}
              className="asset-input-field h-10 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12.5px] font-semibold text-[#0F172A]"
            >
              {GST_FILTER_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  GST Filter: {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="ledger-gst-columns" className="sr-only">
              Select GST columns display
            </label>
            <select
              id="ledger-gst-columns"
              value={gstColumnView}
              onChange={(e) =>
                setGstColumnView(e.target.value as 'both' | 'with_gst' | 'without_gst')
              }
              className="asset-input-field h-10 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12.5px] font-semibold text-[#0F172A]"
            >
              <option value="both">Columns: Without GST &amp; With GST</option>
              <option value="with_gst">Column: With GST Only</option>
              <option value="without_gst">Column: Without GST Only</option>
            </select>
          </div>
        </div>
      </div>

      {/* Body: Error -> Loading -> Empty -> Open Dues + Ledger List */}
      {ledgerError ? (
        <ErrorState
          title="Unable to refresh payment ledger"
          message={ledgerError}
          onRetry={onClearError}
          retryLabel="Retry Ledger Load"
        />
      ) : isRefreshing ? (
        <LedgerSkeletonRows count={5} />
      ) : ledger.length === 0 && filteredOpenObligations.length === 0 ? (
        <EmptyState
          headline="No Payments or Bills Recorded"
          description="Record a rent collection or log a utility or maintenance bill to start your ledger."
          actionLabel="Log Utility / Expense"
          onAction={onAddExpense}
          icon={<FileText className="h-6 w-6 text-[#1D4ED8]" />}
        />
      ) : filteredLedger.length === 0 && filteredOpenObligations.length === 0 ? (
        <EmptyState
          headline={
            monthFilter !== 'all' && statusFilter === 'all' && !search
              ? `No Data for ${formatBillingCycleLabel(monthFilter)}`
              : statusFilter === 'overdue' && !search
                ? 'No Overdue Payments'
                : 'No Matching Payments'
          }
          description={
            monthFilter !== 'all' && statusFilter === 'all' && !search
              ? `No rent obligations, payments, or expenses were recorded in ${formatBillingCycleLabel(monthFilter)}.`
              : statusFilter === 'overdue' && !search
                ? 'All tenant rent and utility dues are settled or within their grace period.'
                : 'No payment transactions matched your active month, search, or status filter.'
          }
          actionLabel={monthFilter !== 'all' ? 'View All Months' : 'Reset Filters'}
          onAction={() => {
            setSearch('');
            setStatusFilter('all');
            setGstFilter('all');
            setMonthFilter('all');
          }}
          icon={monthFilter !== 'all' ? <Calendar className="h-6 w-6 text-[#1D4ED8]" /> : <CheckCircle2 className="h-6 w-6" />}
        />
      ) : (
        <div className="space-y-4">
          {filteredOpenObligations.length > 0 && (
            <section className="rounded-[16px] border border-[#E2E8F0] bg-white elevation-tier-1 overflow-hidden">
              <div className="flex items-center justify-between gap-2 border-b border-[#EDF2F7] bg-[#F8F9FB] px-4 py-2.5">
                <span className="text-[12px] font-bold uppercase tracking-wider text-[#475569]">
                  Open Rent Dues ({filteredOpenObligations.length})
                </span>
                <span className="text-[12px] font-bold text-[#0F172A] tabular-nums">
                  {formatDisplayINR(
                    filteredOpenObligations.reduce((s, o) => s + o.balance, 0),
                    privacyMode
                  )}
                </span>
              </div>
              <div className="divide-y divide-[#EDF2F7]">
                {filteredOpenObligations.map((ob) => {
                  const unit = unitMap.get(ob.unitId);
                  const tenant = tenantMap.get(ob.tenantId);
                  return (
                    <div key={ob.id} className="flex items-center justify-between gap-3 px-4 py-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[14px] font-semibold text-[#0F172A] truncate">
                            {tenant?.name ?? unit?.title ?? 'Tenant'}
                          </span>
                          <StatusBadge status={ob.uiStatus} />
                        </div>
                        <div className="mt-0.5 text-[12px] text-[#475569] tabular-nums">
                          {unit?.unitCode ?? 'Unit'} · {formatBillingCycleLabel(ob.billingCycle)} · Due{' '}
                          {formatIndianDate(ob.dueDate)}
                        </div>
                        {ob.amountReceived > 0 && (
                          <div className="mt-0.5 text-[11px] font-medium text-[#1D4ED8] tabular-nums">
                            Paid {formatDisplayINR(ob.amountReceived, privacyMode)} of{' '}
                            {formatDisplayINR(ob.amountDue, privacyMode)}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-2.5 shrink-0">
                        <div className="text-right">
                          <div className="text-[15px] font-bold text-[#0F172A] tabular-nums">
                            {formatDisplayINR(ob.balance, privacyMode)}
                          </div>
                          <div className="text-[10.5px] text-[#64748B]">Balance</div>
                        </div>
                        {unit && (
                          <button
                            type="button"
                            onClick={() => onRecordForUnit(unit)}
                            className="inline-flex h-10 items-center rounded-[8px] bg-[#1D4ED8] px-3 text-[12px] font-semibold text-white hover:bg-[#1E40AF] transition-colors whitespace-nowrap"
                          >
                            Collect
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {filteredLedger.length > 0 && (
        <div className="divide-y divide-[#EDF2F7] rounded-[16px] border border-[#E2E8F0] bg-white elevation-tier-1 overflow-hidden">
          {/* Column Header Strip for With GST & Without GST Columns */}
          <div className="flex items-center justify-between gap-3 bg-[#F8F9FB] px-4 py-2 text-[11px] font-bold uppercase tracking-wide text-[#475569]">
            <span>Entry Details</span>
            <div className="flex items-center gap-3 text-right shrink-0">
              {(gstColumnView === 'both' || gstColumnView === 'without_gst') && (
                <span className="min-w-[82px]">Without GST</span>
              )}
              {(gstColumnView === 'both' || gstColumnView === 'with_gst') && (
                <span className="min-w-[88px]">With GST</span>
              )}
            </div>
          </div>

          {filteredLedger.map((entry) => {
            const unit = unitMap.get(entry.unitId);
            const obl = entry.obligationId ? obligationMap.get(entry.obligationId) : undefined;
            const isExpense =
              entry.entryKind === 'expense' ||
              entry.entryType === 'Maintenance Expense' ||
              entry.entryType === 'Utility Bill';
            const isReversalEntry = entry.entryKind === 'reversal' || entry.totalAmount < 0;
            const isReversedOriginal = entry.receiptStatus === 'reversed';
            const canReverse =
              Boolean(onReversePayment) &&
              entry.status === 'paid' &&
              !isExpense &&
              !isReversalEntry &&
              !isReversedOriginal;

            const hasGst = entryHasGst(entry);
            const withoutGstAmt = Math.abs(getEntryWithoutGstAmount(entry));
            const gstAmt = Math.abs(getEntryGstAmount(entry));
            const withGstAmt = Math.abs(getEntryWithGstAmount(entry));
            const amountPrefix = isExpense || entry.totalAmount < 0 ? '-' : '';

            return (
              <div key={entry.id} className="px-4 py-3.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span
                        className={`text-[14px] font-semibold truncate ${
                          isReversedOriginal ? 'line-through text-[#64748B]' : 'text-[#0F172A]'
                        }`}
                      >
                        {entry.tenantName}
                      </span>
                      {isReversalEntry ? (
                        <span className="inline-flex items-center rounded-[6px] border border-[#FECACA] bg-[#FEF2F2] px-2 py-0.5 text-[11px] font-semibold text-[#991B1B]">
                          Reversal Entry
                        </span>
                      ) : isReversedOriginal ? (
                        <span className="inline-flex items-center rounded-[6px] border border-[#E2E8F0] bg-[#F1F4F8] px-2 py-0.5 text-[11px] font-semibold text-[#475569]">
                          Reversed
                        </span>
                      ) : (
                        <StatusBadge
                          status={entry.status}
                          dueInDays={unit?.dueInDays}
                          overdueDays={unit?.overdueDays}
                        />
                      )}
                      {hasGst && (
                        <span className="inline-flex items-center rounded-[6px] border border-[#BFDBFE] bg-[#EFF6FF] px-1.5 py-0.5 text-[10px] font-semibold text-[#1D4ED8] tabular-nums">
                          GST {entry.gstRate ?? 0}%
                        </span>
                      )}
                    </div>
                    <div className="mt-1 text-[12px] text-[#475569] tabular-nums">
                      {unit?.unitCode ?? 'Property'} · {formatIndianDate(entry.date)} · {entry.mode}
                    </div>
                    {isExpense && entry.vendorCategory && (
                      <div className="mt-0.5 text-[11px] font-semibold text-[#1D4ED8] truncate">
                        Category:{' '}
                        {entry.vendorCategory === 'Other' && entry.vendorCategoryComments
                          ? `Other — ${entry.vendorCategoryComments}`
                          : entry.vendorCategory}
                      </div>
                    )}
                    <div className="mt-0.5 text-[11px] text-[#64748B] tabular-nums truncate">
                      Ref: {entry.referenceId || 'Not supplied'}
                      {hasGst
                        ? ` · GST ${formatDisplayINR(gstAmt, privacyMode)}`
                        : ' · No GST'}
                    </div>
                    {obl && obl.overpaymentCredit > 0 && entry.status === 'paid' && !isReversedOriginal && (
                      <div className="mt-0.5 text-[11px] font-semibold text-[#1D4ED8] tabular-nums">
                        Overpayment credit tracked: +{formatDisplayINR(obl.overpaymentCredit, privacyMode)}
                      </div>
                    )}
                    {entry.notes && (
                      <div className="mt-0.5 text-[11px] text-[#64748B] line-clamp-1">
                        {entry.notes}
                      </div>
                    )}
                    {(entry.receiptDocId || entry.receiptFileName) && (
                      <button
                        type="button"
                        onClick={() => onOpenPrivateReceiptDoc?.(entry)}
                        className="mt-1 inline-flex items-center gap-1 rounded-[5px] border border-[#E2E8F0] bg-[#F8F9FB] px-2 py-0.5 text-[10px] font-semibold text-[#1D4ED8] hover:bg-[#EFF6FF]"
                      >
                        <Paperclip className="h-3 w-3" />
                        <span>{entry.receiptFileName ?? 'Private Receipt Attached'}</span>
                      </button>
                    )}
                  </div>

                  <div className="text-right shrink-0">
                    <div className="flex items-start justify-end gap-3 tabular-nums">
                      {(gstColumnView === 'both' || gstColumnView === 'without_gst') && (
                        <div className="min-w-[82px]">
                          <div className="text-[10px] font-medium text-[#64748B]">
                            Without GST
                          </div>
                          <div
                            className={`text-[14px] font-semibold ${
                              isExpense || isReversalEntry
                                ? 'text-[#DC2626]'
                                : isReversedOriginal
                                  ? 'line-through text-[#94A3B8]'
                                  : 'text-[#334155]'
                            }`}
                          >
                            {amountPrefix}
                            {formatDisplayINR(withoutGstAmt, privacyMode)}
                          </div>
                        </div>
                      )}
                      {(gstColumnView === 'both' || gstColumnView === 'with_gst') && (
                        <div className="min-w-[88px]">
                          <div className="text-[10px] font-medium text-[#64748B]">
                            With GST
                          </div>
                          <div
                            className={`text-[15px] font-bold ${
                              isExpense || isReversalEntry
                                ? 'text-[#DC2626]'
                                : isReversedOriginal
                                  ? 'line-through text-[#94A3B8]'
                                  : 'text-[#0F172A]'
                            }`}
                          >
                            {amountPrefix}
                            {formatDisplayINR(withGstAmt, privacyMode)}
                          </div>
                        </div>
                      )}
                    </div>
                    <div className="mt-2 flex items-center justify-end gap-1.5">
                      {entry.status !== 'paid' && unit ? (
                        <button
                          type="button"
                          onClick={() => onRecordForUnit(unit)}
                          className="inline-flex h-10 items-center rounded-[8px] bg-[#1D4ED8] px-3.5 text-[12px] font-semibold text-white hover:bg-[#1E40AF] transition-colors"
                        >
                          Record
                        </button>
                      ) : (
                        <>
                          {isExpense && onEditExpense && (
                            <button
                              type="button"
                              onClick={() => onEditExpense(entry)}
                              aria-label={`Edit expense ${entry.tenantName}`}
                              className="inline-flex h-10 items-center gap-1 rounded-[8px] border border-[#E2E8F0] bg-white px-2.5 text-[12px] font-semibold text-[#475569] hover:bg-[#F8F9FB] hover:text-[#1D4ED8] transition-colors"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              <span>Edit</span>
                            </button>
                          )}
                          {canReverse && (
                            <button
                              type="button"
                              onClick={() => {
                                setReversingId(reversingId === entry.id ? null : entry.id);
                                setReverseReason('');
                              }}
                              className="inline-flex h-10 items-center rounded-[8px] border border-[#FECACA] bg-white px-2.5 text-[12px] font-semibold text-[#DC2626] hover:bg-[#FEF2F2] transition-colors"
                            >
                              Reverse
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => onViewReceipt(entry)}
                            className="inline-flex h-10 items-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] transition-colors"
                          >
                            <FileText className="h-3.5 w-3.5 text-[#475569]" />
                            <span>{isExpense ? 'Voucher' : 'Receipt'}</span>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {reversingId === entry.id && onReversePayment && (
                  <div className="mt-3 rounded-[10px] border border-[#FECACA] bg-[#FEF2F2] p-3 space-y-2">
                    <div className="text-[12px] font-semibold text-[#991B1B]">
                      Create Immutable Reversal Entry
                    </div>
                    <input
                      type="text"
                      value={reverseReason}
                      onChange={(e) => setReverseReason(e.target.value)}
                      placeholder="Reason (e.g. Cheque bounce / wrong unit)"
                      className="h-10 w-full rounded-[8px] border border-[#FECACA] bg-white px-3 text-[13px] text-[#0F172A]"
                    />
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isReversing}
                        onClick={() => setReversingId(null)}
                        className="h-9 flex-1 rounded-[8px] border border-[#E2E8F0] bg-white text-[12px] font-semibold text-[#475569] disabled:opacity-60"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={isReversing || !reverseReason.trim()}
                        onClick={async () => {
                          if (!reverseReason.trim() || isReversing) return;
                          setIsReversing(true);
                          try {
                            await onReversePayment(entry, reverseReason.trim());
                            setReversingId(null);
                            setReverseReason('');
                          } catch {
                            // Parent toast shows error; keep form open
                          } finally {
                            setIsReversing(false);
                          }
                        }}
                        className="h-9 flex-1 rounded-[8px] bg-[#DC2626] text-[12px] font-semibold text-white disabled:opacity-60"
                      >
                        {isReversing ? 'Posting...' : 'Post Reversal'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
          )}
        </div>
      )}
    </div>
  );
};
