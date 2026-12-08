import React, { useEffect, useMemo, useState } from 'react';
import {
  Building2,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  FileText,
  Info,
  Receipt,
  ShieldCheck,
  TrendingUp,
} from 'lucide-react';
import type {
  LandlordProfile,
  LedgerEntry,
  Property,
  Tenant,
  Unit,
} from '../types/assetTrack';
import { BottomSheet } from './BottomSheet';
import {
  buildAnnualTaxReport,
  formatAssessmentYearLabel,
  formatFinancialYearLabel,
  getIndianFinancialYearStartYear,
  listAvailableFinancialYears,
} from '../domain/annualTaxReport';
import {
  exportAnnualTaxReportCsv,
  generateAnnualTaxReportPdf,
} from '../utils/annualTaxReportPdf';
import { formatDisplayINR, formatIndianDate } from '../utils/formatters';
import { toDateOnlyInTimeZone } from '../domain/rentWorkflow';

interface AnnualTaxReportSheetProps {
  isOpen: boolean;
  onClose: () => void;
  initialFyStartYear?: number;
  properties: Property[];
  units: Unit[];
  tenants: Tenant[];
  ledger: LedgerEntry[];
  landlordProfile: LandlordProfile;
  privacyMode?: boolean;
  onToast: (message: string, tone?: 'success' | 'info' | 'error') => void;
}

type PreviewTab = 'properties' | 'monthly' | 'expenses' | 'register';

export const AnnualTaxReportSheet: React.FC<AnnualTaxReportSheetProps> = ({
  isOpen,
  onClose,
  initialFyStartYear,
  properties,
  units,
  tenants,
  ledger,
  landlordProfile,
  privacyMode = false,
  onToast,
}) => {
  const todayIstIso = useMemo(
    () => toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata'),
    []
  );
  const currentFyStart = useMemo(
    () => getIndianFinancialYearStartYear(todayIstIso),
    [todayIstIso]
  );
  const availableFyYears = useMemo(
    () => listAvailableFinancialYears(ledger, todayIstIso),
    [ledger, todayIstIso]
  );

  const [fyStartYear, setFyStartYear] = useState<number>(
    initialFyStartYear ?? currentFyStart
  );
  const [propertyId, setPropertyId] = useState<string>('all');
  const [activeTab, setActiveTab] = useState<PreviewTab>('properties');
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [isExportingCsv, setIsExportingCsv] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setFyStartYear(initialFyStartYear ?? currentFyStart);
    setPropertyId('all');
    setActiveTab('properties');
  }, [isOpen, initialFyStartYear, currentFyStart]);

  const report = useMemo(
    () =>
      buildAnnualTaxReport({
        fyStartYear,
        propertyId,
        properties,
        units,
        tenants,
        ledger,
        landlordProfile,
        generatedOnIso: todayIstIso,
      }),
    [fyStartYear, propertyId, properties, units, tenants, ledger, landlordProfile, todayIstIso]
  );

  const handleExportPdf = async () => {
    if (isExportingPdf) return;
    setIsExportingPdf(true);
    try {
      const fileName = await generateAnnualTaxReportPdf(report);
      onToast(`Saved ${fileName}`, 'success');
    } catch {
      onToast('Could not generate Annual CA / Tax PDF', 'error');
    } finally {
      setIsExportingPdf(false);
    }
  };

  const handleExportCsv = async () => {
    if (isExportingCsv) return;
    setIsExportingCsv(true);
    try {
      const fileName = await exportAnnualTaxReportCsv(report);
      onToast(`Exported ${fileName}`, 'success');
    } catch {
      onToast('Could not export Annual CA / Tax CSV', 'error');
    } finally {
      setIsExportingCsv(false);
    }
  };

  const canStepForward = fyStartYear < currentFyStart;

  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title="Annual CA / Tax Export"
      subtitle={`${report.fyLabel} (${report.ayLabel}) · ${report.periodLabel}`}
      maxWidthClass="md:max-w-[740px]"
      footer={
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
          <button
            type="button"
            disabled={isExportingCsv}
            onClick={handleExportCsv}
            className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[13px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] disabled:opacity-60 transition-colors"
          >
            <FileSpreadsheet className="h-4 w-4 text-[#059669]" />
            <span>{isExportingCsv ? 'Exporting CSV...' : 'Export CA CSV (Excel/Tally)'}</span>
          </button>
          <button
            type="button"
            disabled={isExportingPdf}
            onClick={handleExportPdf}
            className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-[8px] bg-[#1D4ED8] px-4 text-[13px] font-semibold text-white hover:bg-[#1E40AF] disabled:opacity-60 transition-colors"
          >
            <Download className="h-4 w-4" />
            <span>{isExportingPdf ? 'Generating PDF...' : 'Save / Share Tax PDF'}</span>
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Financial Year & Property Scope Controls */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div className="flex items-center justify-between rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FB] px-2 py-1.5">
            <button
              type="button"
              onClick={() => setFyStartYear((y) => y - 1)}
              aria-label="Previous Financial Year"
              className="inline-flex h-9 w-9 items-center justify-center rounded-[7px] text-[#475569] hover:bg-white hover:text-[#0F172A] transition-colors"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <div className="text-center">
              <div className="text-[13.5px] font-bold text-[#0F172A] tabular-nums">
                {formatFinancialYearLabel(fyStartYear)}
              </div>
              <div className="text-[10.5px] font-medium text-[#64748B]">
                {formatAssessmentYearLabel(fyStartYear)} · Apr–Mar
              </div>
            </div>
            <button
              type="button"
              disabled={!canStepForward}
              onClick={() => setFyStartYear((y) => Math.min(currentFyStart, y + 1))}
              aria-label="Next Financial Year"
              className="inline-flex h-9 w-9 items-center justify-center rounded-[7px] text-[#475569] hover:bg-white hover:text-[#0F172A] disabled:opacity-35 transition-colors"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          <div className="flex items-center gap-2">
            <select
              aria-label="Filter by Property"
              value={propertyId}
              onChange={(e) => setPropertyId(e.target.value)}
              className="asset-input-field h-12 w-full rounded-[10px] border border-[#E2E8F0] bg-white px-3 text-[13px] font-semibold text-[#0F172A]"
            >
              <option value="all">All Properties ({properties.length})</option>
              {properties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Quick FY Pills if older years exist */}
        {availableFyYears.length > 2 && (
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {availableFyYears.map((yr) => (
              <button
                key={yr}
                type="button"
                onClick={() => setFyStartYear(yr)}
                className={`shrink-0 rounded-[7px] border px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                  yr === fyStartYear
                    ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]'
                    : 'border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F8F9FB]'
                }`}
              >
                {formatFinancialYearLabel(yr)}
              </button>
            ))}
          </div>
        )}

        {/* Executive KPI Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div className="rounded-[12px] border border-[#E2E8F0] bg-white p-3">
            <div className="text-[10.5px] font-semibold uppercase tracking-wide text-[#64748B]">
              Total Collected
            </div>
            <div className="mt-1 text-[16px] font-bold text-[#059669] tabular-nums">
              {formatDisplayINR(report.summary.totalCashCollected, privacyMode)}
            </div>
            <div className="mt-0.5 text-[10.5px] text-[#64748B] tabular-nums">
              {report.summary.receiptCount} receipts
            </div>
          </div>

          <div className="rounded-[12px] border border-[#E2E8F0] bg-white p-3">
            <div className="text-[10.5px] font-semibold uppercase tracking-wide text-[#64748B]">
              Expenses
            </div>
            <div className="mt-1 text-[16px] font-bold text-[#DC2626] tabular-nums">
              {formatDisplayINR(report.summary.totalOperatingExpenses, privacyMode)}
            </div>
            <div className="mt-0.5 text-[10.5px] text-[#64748B] tabular-nums">
              {report.summary.expenseCount} vouchers
            </div>
          </div>

          <div className="rounded-[12px] border border-[#BFDBFE] bg-[#EFF6FF]/60 p-3">
            <div className="text-[10.5px] font-semibold uppercase tracking-wide text-[#1E3A8A]">
              Net Rental Income
            </div>
            <div className="mt-1 text-[16px] font-bold text-[#1D4ED8] tabular-nums">
              {formatDisplayINR(report.summary.netRentalIncome, privacyMode)}
            </div>
            <div className="mt-0.5 text-[10.5px] text-[#1D4ED8]/80">
              Collected − Expenses
            </div>
          </div>

          <div className="rounded-[12px] border border-[#E2E8F0] bg-[#F8F9FB] p-3">
            <div className="text-[10.5px] font-semibold uppercase tracking-wide text-[#64748B]">
              Deposits Held
            </div>
            <div className="mt-1 text-[16px] font-bold text-[#0F172A] tabular-nums">
              {formatDisplayINR(report.summary.securityDepositsHeld, privacyMode)}
            </div>
            <div className="mt-0.5 text-[10.5px] text-[#64748B]">
              Liability (non-income)
            </div>
          </div>
        </div>

        {/* CA / ITR Note Banner */}
        <div className="flex items-start gap-2.5 rounded-[12px] border border-[#BFDBFE] bg-[#EFF6FF] p-3 text-[11.5px] leading-4 text-[#1E3A8A]">
          <ShieldCheck className="h-4 w-4 shrink-0 text-[#1D4ED8] mt-0.5" />
          <div className="space-y-0.5">
            <div>
              <strong>Indicative Sec. 24(a) 30% Standard Deduction Ref:</strong>{' '}
              <span className="font-bold tabular-nums">
                {formatDisplayINR(report.summary.indicativeStdDeduction30Pct, privacyMode)}
              </span>{' '}
              (on gross rent {formatDisplayINR(report.summary.grossRentCollected, privacyMode)}).
            </div>
            <div className="text-[#334155]">
              Refundable security deposits are listed separately as liability. Share the PDF or CSV with your Chartered Accountant for ITR verification.
            </div>
          </div>
        </div>

        {/* Preview Tabs */}
        <div className="grid grid-cols-4 gap-1 rounded-[10px] bg-[#F1F4F8] p-1">
          {[
            { id: 'properties' as const, label: 'By Property', icon: Building2 },
            { id: 'monthly' as const, label: 'Apr–Mar', icon: Calendar },
            { id: 'expenses' as const, label: 'Expenses', icon: TrendingUp },
            { id: 'register' as const, label: `Register (${report.transactions.length})`, icon: Receipt },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex min-h-[36px] items-center justify-center gap-1 rounded-[7px] px-2 text-[11.5px] font-semibold transition-colors ${
                  active
                    ? 'bg-white text-[#0F172A] elevation-tier-1'
                    : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                <Icon className="h-3.5 w-3.5 hidden sm:inline shrink-0" />
                <span className="truncate">{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Tab 1: Property-Wise Breakdown */}
        {activeTab === 'properties' && (
          <div className="divide-y divide-[#EDF2F7] rounded-[12px] border border-[#E2E8F0] bg-white overflow-hidden">
            {report.propertyBreakdown.length === 0 ? (
              <div className="p-6 text-center text-[13px] text-[#64748B]">
                No properties found in this scope.
              </div>
            ) : (
              report.propertyBreakdown.map((row) => (
                <div key={row.propertyId} className="p-3.5 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-bold text-[#0F172A] truncate">
                        {row.propertyName}
                      </div>
                      <div className="text-[11px] text-[#64748B] truncate">
                        {[row.city, `${row.unitCount} units`, `${row.receiptCount} receipts`]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                        Net Income
                      </div>
                      <div className="text-[14px] font-bold text-[#1D4ED8] tabular-nums">
                        {formatDisplayINR(row.netRentalIncome, privacyMode)}
                      </div>
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2 rounded-[8px] bg-[#F8F9FB] px-2.5 py-2 text-[11.5px]">
                    <div>
                      <div className="text-[10px] text-[#64748B]">Collected</div>
                      <div className="font-semibold text-[#059669] tabular-nums">
                        {formatDisplayINR(row.totalCollected, privacyMode)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[#64748B]">Expenses</div>
                      <div className="font-semibold text-[#DC2626] tabular-nums">
                        {formatDisplayINR(row.operatingExpenses, privacyMode)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[#64748B]">Deposits Held</div>
                      <div className="font-semibold text-[#0F172A] tabular-nums">
                        {formatDisplayINR(row.securityDepositsHeld, privacyMode)}
                      </div>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* Tab 2: Apr–Mar 12-Month Breakdown */}
        {activeTab === 'monthly' && (
          <div className="rounded-[12px] border border-[#E2E8F0] bg-white overflow-hidden">
            <div className="grid grid-cols-4 border-b border-[#EDF2F7] bg-[#F8F9FB] px-3.5 py-2 text-[10.5px] font-bold uppercase tracking-wide text-[#64748B]">
              <span>Month</span>
              <span className="text-right">Collected</span>
              <span className="text-right">Expenses</span>
              <span className="text-right">Net</span>
            </div>
            <div className="divide-y divide-[#EDF2F7]">
              {report.monthlyBreakdown.map((m) => {
                const hasActivity = m.totalCollected !== 0 || m.operatingExpenses !== 0;
                return (
                  <div
                    key={m.monthIso}
                    className={`grid grid-cols-4 items-center px-3.5 py-2.5 text-[12px] tabular-nums ${
                      hasActivity ? 'text-[#0F172A]' : 'text-[#94A3B8]'
                    }`}
                  >
                    <span className="font-semibold">{m.shortLabel}</span>
                    <span className="text-right text-[#059669] font-medium">
                      {formatDisplayINR(m.totalCollected, privacyMode)}
                    </span>
                    <span className="text-right text-[#DC2626] font-medium">
                      {formatDisplayINR(m.operatingExpenses, privacyMode)}
                    </span>
                    <span
                      className={`text-right font-bold ${
                        m.netCashflow < 0 ? 'text-[#DC2626]' : hasActivity ? 'text-[#0F172A]' : 'text-[#94A3B8]'
                      }`}
                    >
                      {formatDisplayINR(m.netCashflow, privacyMode)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Tab 3: Expense Category Breakdown */}
        {activeTab === 'expenses' && (
          <div className="divide-y divide-[#EDF2F7] rounded-[12px] border border-[#E2E8F0] bg-white overflow-hidden">
            {report.expenseCategories.length === 0 ? (
              <div className="p-6 text-center text-[13px] text-[#64748B]">
                No maintenance or utility expenses logged in {report.fyLabel}.
              </div>
            ) : (
              report.expenseCategories.map((cat) => (
                <div
                  key={cat.category}
                  className="flex items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold text-[#0F172A] truncate">
                      {cat.category}
                    </div>
                    <div className="text-[11px] text-[#64748B]">
                      {cat.count} {cat.count === 1 ? 'expense entry' : 'expense entries'}
                    </div>
                  </div>
                  <div className="text-[14px] font-bold text-[#DC2626] tabular-nums shrink-0">
                    {formatDisplayINR(cat.totalAmount, privacyMode)}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* Tab 4: Chronological Register */}
        {activeTab === 'register' && (
          <div className="divide-y divide-[#EDF2F7] rounded-[12px] border border-[#E2E8F0] bg-white overflow-hidden max-h-[340px] overflow-y-auto">
            {report.transactions.length === 0 ? (
              <div className="p-6 text-center text-[13px] text-[#64748B]">
                No settled payments or expenses recorded in {report.fyLabel}.
              </div>
            ) : (
              report.transactions.map((tx) => (
                <div
                  key={tx.id}
                  className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-[12.5px] font-semibold text-[#0F172A] truncate">
                      {tx.counterparty}
                    </div>
                    <div className="text-[11px] text-[#64748B] truncate tabular-nums">
                      {formatIndianDate(tx.date)} · {tx.propertyName} ({tx.unitCode}) · {tx.mode}
                    </div>
                  </div>
                  <div
                    className={`text-[13px] font-bold tabular-nums shrink-0 ${
                      tx.signedAmount < 0 ? 'text-[#DC2626]' : 'text-[#059669]'
                    }`}
                  >
                    {tx.signedAmount < 0 ? '-' : '+'}
                    {formatDisplayINR(Math.abs(tx.signedAmount), privacyMode)}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {!landlordProfile.pan?.trim() && (
          <div className="flex items-start gap-2 rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] p-2.5 text-[11.5px] leading-4 text-[#92400E]">
            <Info className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            <span>
              Tip: Add your <strong>PAN</strong> under <strong>More → Landlord Profile</strong> so it prints automatically on your CA / Tax PDF header.
            </span>
          </div>
        )}
      </div>
    </BottomSheet>
  );
};
