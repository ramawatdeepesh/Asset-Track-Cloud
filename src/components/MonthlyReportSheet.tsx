import React, { useEffect, useMemo, useState } from 'react';
import {
  Building2,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  FileText,
  ShieldCheck,
} from 'lucide-react';
import { buildMonthlyBookkeepingReport } from '../domain/monthlyReport';
import { shiftBillingCycle, toDateOnlyInTimeZone } from '../domain/rentWorkflow';
import type {
  GstFilterMode,
  LandlordProfile,
  LedgerEntry,
  Property,
  RentObligation,
  Tenant,
  Unit,
} from '../types/assetTrack';
import { formatDisplayINR, formatIndianDate } from '../utils/formatters';
import { GST_FILTER_OPTIONS } from '../utils/gst';
import {
  exportMonthlyBookkeepingCsv,
  generateMonthlyBookkeepingPdf,
} from '../utils/monthlyReportPdf';
import { BottomSheet } from './BottomSheet';

interface MonthlyReportSheetProps {
  isOpen: boolean;
  onClose: () => void;
  initialMonthIso?: string;
  properties: Property[];
  units: Unit[];
  tenants: Tenant[];
  exTenants: Tenant[];
  obligations: RentObligation[];
  ledger: LedgerEntry[];
  landlordProfile: LandlordProfile;
  privacyMode?: boolean;
  onToast: (message: string, tone?: 'success' | 'info' | 'error') => void;
}

type ReportSectionTab = 'overview' | 'rent_roll' | 'expenses' | 'register';

export const MonthlyReportSheet: React.FC<MonthlyReportSheetProps> = ({
  isOpen,
  onClose,
  initialMonthIso,
  properties,
  units,
  tenants,
  exTenants,
  obligations,
  ledger,
  landlordProfile,
  privacyMode = false,
  onToast,
}) => {
  const currentCycleIso = useMemo(
    () => toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata').slice(0, 7),
    []
  );
  const [monthIso, setMonthIso] = useState<string>(initialMonthIso || currentCycleIso);
  const [propertyId, setPropertyId] = useState<string | 'all'>('all');
  const [gstFilter, setGstFilter] = useState<GstFilterMode>('all');
  const [activeTab, setActiveTab] = useState<ReportSectionTab>('overview');
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [isExportingCsv, setIsExportingCsv] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setMonthIso(
      initialMonthIso && /^\d{4}-\d{2}$/.test(initialMonthIso)
        ? initialMonthIso > currentCycleIso
          ? currentCycleIso
          : initialMonthIso
        : currentCycleIso
    );
    setPropertyId('all');
    setGstFilter('all');
    setActiveTab('overview');
  }, [isOpen, initialMonthIso, currentCycleIso]);

  const report = useMemo(
    () =>
      buildMonthlyBookkeepingReport({
        monthIso,
        propertyId,
        gstFilter,
        properties,
        units,
        tenants,
        exTenants,
        obligations,
        ledger,
        landlordProfile,
        currentCycleIso,
      }),
    [
      monthIso,
      propertyId,
      gstFilter,
      properties,
      units,
      tenants,
      exTenants,
      obligations,
      ledger,
      landlordProfile,
      currentCycleIso,
    ]
  );

  const canStepNewer = monthIso < currentCycleIso;
  const stepMonth = (delta: -1 | 1) => {
    if (delta === 1 && !canStepNewer) return;
    const next = shiftBillingCycle(monthIso, delta);
    setMonthIso(next > currentCycleIso ? currentCycleIso : next);
  };

  const handleSavePdf = async () => {
    if (isExportingPdf) return;
    setIsExportingPdf(true);
    try {
      const fileName = await generateMonthlyBookkeepingPdf(report);
      onToast(`Saved ${fileName}`);
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Unable to generate PDF statement',
        'error'
      );
    } finally {
      setIsExportingPdf(false);
    }
  };

  const handleSaveCsv = async () => {
    if (isExportingCsv) return;
    setIsExportingCsv(true);
    try {
      const fileName = await exportMonthlyBookkeepingCsv(report);
      onToast(`Saved ${fileName}`);
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Unable to export CSV report',
        'error'
      );
    } finally {
      setIsExportingCsv(false);
    }
  };

  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title="Monthly Offline Books"
      subtitle={`${report.monthLabel} · Clean statement for your accounting records`}
      footer={
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={isExportingCsv}
            onClick={handleSaveCsv}
            className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12.5px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] disabled:opacity-60 whitespace-nowrap"
          >
            <FileSpreadsheet className="h-4 w-4 shrink-0 text-[#059669]" />
            <span>{isExportingCsv ? 'Exporting...' : 'Export CSV'}</span>
          </button>
          <button
            type="button"
            disabled={isExportingPdf}
            onClick={handleSavePdf}
            className="inline-flex h-11 flex-[1.4] items-center justify-center gap-1.5 rounded-[8px] bg-[#1D4ED8] px-3 text-[12.5px] font-semibold text-white hover:bg-[#1E40AF] disabled:opacity-60 whitespace-nowrap"
          >
            <Download className="h-4 w-4 shrink-0" />
            <span>{isExportingPdf ? 'Building PDF...' : 'Save / Share PDF'}</span>
          </button>
        </div>
      }
    >
      <div className="space-y-3.5">
        {/* Month Switcher + Property Scope */}
        <div className="space-y-2">
          <div className="flex items-center gap-1.5 rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FB] p-1">
            <button
              type="button"
              onClick={() => stepMonth(-1)}
              aria-label="Previous report month"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[7px] border border-[#E2E8F0] bg-white text-[#475569] hover:text-[#0F172A]"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>

            <div className="relative flex-1 min-w-0">
              <Calendar className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#1D4ED8]" />
              <input
                type="month"
                aria-label="Select bookkeeping report month"
                max={currentCycleIso}
                value={monthIso}
                onChange={(e) => {
                  if (/^\d{4}-\d{2}$/.test(e.target.value)) {
                    setMonthIso(
                      e.target.value > currentCycleIso ? currentCycleIso : e.target.value
                    );
                  }
                }}
                className="h-9 w-full rounded-[7px] border border-[#E2E8F0] bg-white pl-8 pr-2.5 text-[13px] font-semibold text-[#0F172A] tabular-nums"
              />
            </div>

            <button
              type="button"
              onClick={() => stepMonth(1)}
              disabled={!canStepNewer}
              aria-label="Next report month"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[7px] border border-[#E2E8F0] bg-white text-[#475569] hover:text-[#0F172A] disabled:opacity-40"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          <div className={properties.length > 1 ? 'grid grid-cols-2 gap-2' : ''}>
            {properties.length > 1 && (
              <div className="relative">
                <Building2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#475569]" />
                <select
                  aria-label="Filter report by property"
                  value={propertyId}
                  onChange={(e) => setPropertyId(e.target.value)}
                  className="asset-input-field h-10 w-full rounded-[8px] border border-[#E2E8F0] bg-white pl-9 pr-3 text-[12.5px] font-semibold text-[#0F172A]"
                >
                  <option value="all">All Properties ({properties.length})</option>
                  {properties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.city})
                    </option>
                  ))}
                </select>
              </div>
            )}
            <select
              aria-label="Filter report by GST status"
              value={gstFilter}
              onChange={(e) => setGstFilter(e.target.value as GstFilterMode)}
              className="asset-input-field h-10 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12.5px] font-semibold text-[#0F172A]"
            >
              {GST_FILTER_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Privacy Mode Notice */}
        {privacyMode && (
          <div className="flex items-center gap-2 rounded-[10px] border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-2 text-[11.5px] text-[#1E3A8A]">
            <ShieldCheck className="h-4 w-4 shrink-0 text-[#1D4ED8]" />
            <span>
              Screen preview masked for privacy · Exported PDF &amp; CSV include exact INR book figures.
            </span>
          </div>
        )}

        {/* Executive Book Summary Grid */}
        <div className="grid grid-cols-2 gap-2.5">
          <div className="rounded-[12px] border border-[#E2E8F0] bg-white p-3">
            <div className="text-[11px] font-medium text-[#475569]">Net Collected Income</div>
            <div className="mt-0.5 text-[17px] font-bold text-[#059669] tabular-nums">
              {formatDisplayINR(report.summary.collectedRentRupees, privacyMode)}
            </div>
            <div className="mt-1 text-[11px] text-[#64748B] tabular-nums">
              {report.summary.collectionRatePct}% of {formatDisplayINR(report.summary.expectedRentRupees, privacyMode)}
            </div>
          </div>

          <div className="rounded-[12px] border border-[#E2E8F0] bg-white p-3">
            <div className="text-[11px] font-medium text-[#475569]">Operating Expenses</div>
            <div className="mt-0.5 text-[17px] font-bold text-[#DC2626] tabular-nums">
              {formatDisplayINR(report.summary.expensesOutflowRupees, privacyMode)}
            </div>
            <div className="mt-1 text-[11px] text-[#64748B] tabular-nums">
              {report.summary.expenseEntryCount} recorded {report.summary.expenseEntryCount === 1 ? 'bill' : 'bills'}
            </div>
          </div>

          <div className="rounded-[12px] border border-[#BFDBFE] bg-[#EFF6FF]/60 p-3">
            <div className="text-[11px] font-medium text-[#1E3A8A]">Net Operating Surplus</div>
            <div
              className={`mt-0.5 text-[17px] font-bold tabular-nums ${
                report.summary.netOperatingCashflowRupees >= 0 ? 'text-[#1D4ED8]' : 'text-[#DC2626]'
              }`}
            >
              {formatDisplayINR(report.summary.netOperatingCashflowRupees, privacyMode)}
            </div>
            <div className="mt-1 text-[11px] text-[#1E40AF]">Collected minus expenses</div>
          </div>

          <div className="rounded-[12px] border border-[#E2E8F0] bg-white p-3">
            <div className="text-[11px] font-medium text-[#475569]">Pending Dues</div>
            <div className="mt-0.5 text-[17px] font-bold text-[#0F172A] tabular-nums">
              {formatDisplayINR(report.summary.pendingDuesRupees, privacyMode)}
            </div>
            <div className="mt-1 text-[11px] text-[#64748B] tabular-nums">
              Deposits held: {formatDisplayINR(report.summary.securityDepositsHeldRupees, privacyMode)}
            </div>
          </div>
        </div>

        {/* GST Summary Strip */}
        <div className="grid grid-cols-3 gap-2 rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FB] px-3 py-2 text-[11px]">
          <div>
            <div className="text-[#64748B]">Without GST</div>
            <div className="font-bold text-[#0F172A] tabular-nums">
              {formatDisplayINR(report.summary.collectedWithoutGstRupees, privacyMode)}
            </div>
          </div>
          <div>
            <div className="text-[#64748B]">GST Collected</div>
            <div className="font-bold text-[#1D4ED8] tabular-nums">
              {formatDisplayINR(report.summary.collectedGstRupees, privacyMode)}
            </div>
          </div>
          <div className="text-right">
            <div className="text-[#64748B]">With GST Total</div>
            <div className="font-bold text-[#059669] tabular-nums">
              {formatDisplayINR(report.summary.collectedRentRupees, privacyMode)}
            </div>
          </div>
        </div>

        {/* Clean Segmented Preview Switcher */}
        <div className="grid grid-cols-4 gap-1 rounded-[10px] bg-[#F1F4F8] p-1">
          {(
            [
              { id: 'overview', label: 'Summary' },
              { id: 'rent_roll', label: 'Rent Roll' },
              { id: 'expenses', label: 'Expenses' },
              { id: 'register', label: 'Register' },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`min-h-[36px] rounded-[7px] px-1.5 text-[11.5px] font-semibold transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Tab 1: Property & Statement Summary */}
        {activeTab === 'overview' && (
          <div className="space-y-2.5">
            <div className="rounded-[12px] border border-[#E2E8F0] bg-[#F8F9FB] px-3.5 py-2.5 text-[11.5px] text-[#475569] flex flex-wrap items-center justify-between gap-2">
              <span>
                {report.portfolioName} · {report.summary.occupiedUnits}/{report.summary.totalUnits} occupied
              </span>
              <span className="tabular-nums">
                {report.summary.incomeReceiptCount} receipts · {report.transactions.length} entries
              </span>
            </div>

            {report.summary.reversalsCount > 0 && (
              <div className="rounded-[10px] border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-[11.5px] text-[#991B1B] tabular-nums">
                {report.summary.reversalsCount} reversal entry(s) totaling{' '}
                {formatDisplayINR(report.summary.reversalsRupees, privacyMode)} excluded from net rent collected.
              </div>
            )}

            {report.propertySummaries.length === 0 ? (
              <div className="rounded-[12px] border border-[#E2E8F0] bg-white p-4 text-center text-[12.5px] text-[#64748B]">
                No properties found in this scope yet.
              </div>
            ) : (
              <div className="divide-y divide-[#EDF2F7] rounded-[12px] border border-[#E2E8F0] bg-white overflow-hidden">
                {report.propertySummaries.map((prop) => (
                  <div key={prop.propertyId} className="px-3.5 py-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold text-[#0F172A] truncate">
                          {prop.propertyName}
                        </div>
                        <div className="text-[11px] text-[#64748B]">
                          {prop.city} · {prop.occupiedUnits}/{prop.totalUnits} units occupied
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div
                          className={`text-[13.5px] font-bold tabular-nums ${
                            prop.netCashflowRupees >= 0 ? 'text-[#1D4ED8]' : 'text-[#DC2626]'
                          }`}
                        >
                          {formatDisplayINR(prop.netCashflowRupees, privacyMode)}
                        </div>
                        <div className="text-[10.5px] text-[#64748B]">Net surplus</div>
                      </div>
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-[11px] text-[#475569] tabular-nums pt-1 border-t border-[#F1F5F9]">
                      <span>Billed: {formatDisplayINR(prop.expectedRupees, privacyMode)}</span>
                      <span className="text-[#059669]">
                        In: {formatDisplayINR(prop.collectedRupees, privacyMode)}
                      </span>
                      <span className="text-right text-[#DC2626]">
                        Out: {formatDisplayINR(prop.expensesRupees, privacyMode)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Tab 2: Unit-by-Unit Rent Roll */}
        {activeTab === 'rent_roll' && (
          <div className="divide-y divide-[#EDF2F7] rounded-[12px] border border-[#E2E8F0] bg-white overflow-hidden">
            {report.rentRoll.length === 0 ? (
              <div className="p-4 text-center text-[12.5px] text-[#64748B]">
                No rental units available in this scope.
              </div>
            ) : (
              report.rentRoll.map((row) => (
                <div key={row.unitId} className="px-3.5 py-2.5 space-y-1">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-[#0F172A] truncate">
                        {row.unitCode} · {row.tenantName}
                      </div>
                      <div className="text-[11px] text-[#64748B] truncate">
                        {row.propertyName} · {row.paymentSummary}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div
                        className={`text-[11.5px] font-bold ${
                          row.statusLabel === 'Paid'
                            ? 'text-[#059669]'
                            : row.statusLabel === 'Overdue'
                              ? 'text-[#DC2626]'
                              : row.statusLabel === 'Vacant'
                                ? 'text-[#64748B]'
                                : 'text-[#B45309]'
                        }`}
                      >
                        {row.statusLabel}
                      </div>
                      <div className="text-[12px] font-semibold text-[#0F172A] tabular-nums">
                        {formatDisplayINR(row.collectedRupees, privacyMode)}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center justify-between text-[11px] text-[#64748B] tabular-nums">
                    <span>Expected: {formatDisplayINR(row.expectedRupees, privacyMode)}</span>
                    <span>
                      Balance:{' '}
                      <strong className={row.balanceRupees > 0 ? 'text-[#B45309]' : 'text-[#475569]'}>
                        {formatDisplayINR(row.balanceRupees, privacyMode)}
                      </strong>
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* Tab 3: Operating Expense Category Breakdown */}
        {activeTab === 'expenses' && (
          <div className="divide-y divide-[#EDF2F7] rounded-[12px] border border-[#E2E8F0] bg-white overflow-hidden">
            {report.expenseCategories.length === 0 ? (
              <div className="p-4 text-center text-[12.5px] text-[#64748B]">
                No maintenance or utility expenses recorded for {report.monthLabel}.
              </div>
            ) : (
              report.expenseCategories.map((cat) => (
                <div
                  key={cat.category}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                >
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-[#0F172A] truncate">
                      {cat.category}
                    </div>
                    <div className="text-[11px] text-[#64748B] tabular-nums">
                      {cat.entryCount} {cat.entryCount === 1 ? 'entry' : 'entries'}
                    </div>
                  </div>
                  <div className="text-[13.5px] font-bold text-[#DC2626] tabular-nums shrink-0">
                    {formatDisplayINR(cat.amountRupees, privacyMode)}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* Tab 4: Chronological Transaction Register */}
        {activeTab === 'register' && (
          <div className="divide-y divide-[#EDF2F7] rounded-[12px] border border-[#E2E8F0] bg-white overflow-hidden max-h-[300px] overflow-y-auto">
            {report.transactions.length === 0 ? (
              <div className="p-4 text-center text-[12.5px] text-[#64748B]">
                <FileText className="mx-auto mb-1.5 h-5 w-5 text-[#94A3B8]" />
                No receipts, bills, or reversals logged in {report.monthLabel}.
              </div>
            ) : (
              report.transactions.map((tx) => (
                <div
                  key={tx.id}
                  className="flex items-start justify-between gap-2.5 px-3.5 py-2.5"
                >
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-[#0F172A] truncate">
                      {tx.partyName} · {tx.unitCode}
                    </div>
                    <div className="text-[11px] text-[#64748B] tabular-nums truncate">
                      {formatIndianDate(tx.date)} · {tx.categoryLabel} · {tx.mode}
                    </div>
                    {tx.referenceId && tx.referenceId !== '—' && (
                      <div className="text-[10.5px] text-[#94A3B8] truncate">
                        Ref: {tx.referenceId}
                      </div>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    <div
                      className={`text-[13px] font-bold tabular-nums ${
                        tx.kind === 'reversed_void'
                          ? 'line-through text-[#94A3B8]'
                          : tx.kind === 'income'
                            ? 'text-[#059669]'
                            : 'text-[#DC2626]'
                      }`}
                    >
                      {tx.kind === 'reversed_void'
                        ? formatDisplayINR(tx.signedAmountRupees, privacyMode)
                        : tx.kind === 'income'
                          ? formatDisplayINR(tx.signedAmountRupees, privacyMode, { showPlus: true })
                          : formatDisplayINR(tx.signedAmountRupees, privacyMode)}
                    </div>
                    <div className="text-[10.5px] text-[#64748B] tabular-nums">
                      {tx.gstApplicable
                        ? `Excl. GST ${formatDisplayINR(Math.abs(tx.signedWithoutGstRupees), privacyMode)} · ${tx.gstRate}%`
                        : 'Without GST'}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </BottomSheet>
  );
};
