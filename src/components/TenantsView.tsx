import React, { useMemo, useState } from 'react';
import {
  CalendarClock,
  FileText,
  History,
  LogOut,
  MessageSquare,
  Paperclip,
  Pencil,
  Phone,
  Search,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { GstRateOption, LedgerEntry, Property, Tenant, Unit } from '../types/assetTrack';
import {
  formatDisplayINR,
  formatIndianDate,
  formatIndianPhone,
  getInitials,
} from '../utils/formatters';
import {
  calculateGstBreakdown,
  normalizeGstCalculationMode,
  normalizeGstRate,
} from '../utils/gst';
import { filterTenantsByQuery } from '../utils/tenantSearch';
import {
  buildWhatsAppClickToChatUrl,
  formatBillingCycleLabel,
  toDateOnlyInTimeZone,
} from '../domain/rentWorkflow';
import { StatusBadge } from './StatusBadge';
import { EmptyState } from './StateViews';

interface TenantsViewProps {
  tenants: Tenant[];
  exTenants?: Tenant[];
  units: Unit[];
  properties: Property[];
  ledger?: LedgerEntry[];
  onQuickDial: (tenant: Tenant) => void;
  onOpenWhatsApp: (unit: Unit, tenant: Tenant) => void;
  onSelectUnit: (unit: Unit) => void;
  onAcceptAdvanceRent?: (unit: Unit) => void;
  onOnboardTenant: () => void;
  onEditTenant: (tenant: Tenant) => void;
  onDeleteTenant: (tenant: Tenant) => void;
  onOpenTenantDoc?: (docId: string, fileName?: string) => void;
  defaultGstRate?: GstRateOption;
  privacyMode?: boolean;
}

type TenantRentDisplayMode = 'both' | 'inclusive' | 'exclusive';

export const TenantsView: React.FC<TenantsViewProps> = ({
  tenants,
  exTenants = [],
  units,
  properties,
  ledger = [],
  onQuickDial,
  onOpenWhatsApp,
  onSelectUnit,
  onAcceptAdvanceRent,
  onOnboardTenant,
  onEditTenant,
  onDeleteTenant,
  onOpenTenantDoc,
  defaultGstRate = 0,
  privacyMode = false,
}) => {
  const [search, setSearch] = useState('');
  const [viewTab, setViewTab] = useState<'active' | 'ex_tenants'>('active');
  const [rentGstView, setRentGstView] = useState<TenantRentDisplayMode>('both');

  const unitMap = useMemo(() => new Map(units.map((u) => [u.id, u])), [units]);
  const propertyMap = useMemo(() => new Map(properties.map((p) => [p.id, p])), [properties]);

  const advancePaidByUnit = useMemo(() => {
    const todayCycleIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata').slice(0, 7);
    const map = new Map<string, string[]>();
    for (const entry of ledger) {
      if (
        entry.entryType !== 'Advance Rent' ||
        entry.entryKind === 'reversal' ||
        entry.receiptStatus === 'reversed'
      ) {
        continue;
      }
      const cycleIso =
        entry.billingCycleIso && /^\d{4}-\d{2}$/.test(entry.billingCycleIso)
          ? entry.billingCycleIso
          : /^\d{4}-\d{2}/.test(entry.date)
            ? entry.date.slice(0, 7)
            : '';
      if (!cycleIso || cycleIso < todayCycleIso) continue;
      const list = map.get(entry.unitId) ?? [];
      if (!list.includes(cycleIso)) list.push(cycleIso);
      map.set(entry.unitId, list);
    }
    for (const [uid, cycles] of map.entries()) {
      cycles.sort();
      map.set(uid, cycles);
    }
    return map;
  }, [ledger]);

  const hasQuery = search.trim().length > 0;

  const filteredActiveTenants = useMemo(
    () => filterTenantsByQuery({ tenants, query: search, unitMap, propertyMap }),
    [tenants, search, unitMap, propertyMap]
  );

  const filteredExTenants = useMemo(
    () => filterTenantsByQuery({ tenants: exTenants, query: search, unitMap, propertyMap }),
    [exTenants, search, unitMap, propertyMap]
  );

  const sourceList = viewTab === 'active' ? tenants : exTenants;
  const filteredTenants = viewTab === 'active' ? filteredActiveTenants : filteredExTenants;
  const otherTabMatchCount =
    viewTab === 'active' ? filteredExTenants.length : filteredActiveTenants.length;

  const activeRentGstTotals = useMemo(() => {
    let totalWithoutGst = 0;
    let totalGst = 0;
    let totalWithGst = 0;
    let gstTenantCount = 0;
    for (const t of filteredActiveTenants) {
      const u = unitMap.get(t.unitId);
      if (!u) continue;
      const rate =
        t.gstRate !== undefined ? normalizeGstRate(t.gstRate) : normalizeGstRate(defaultGstRate);
      const b = calculateGstBreakdown(u.monthlyRent, rate, 'exclusive');
      totalWithoutGst += b.baseAmountWithoutGst;
      totalGst += b.gstAmount;
      totalWithGst += b.totalWithGst;
      if (b.gstApplicable) gstTenantCount += 1;
    }
    return { totalWithoutGst, totalGst, totalWithGst, gstTenantCount };
  }, [filteredActiveTenants, unitMap, defaultGstRate]);

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between gap-2">
        <div>
          <h1 className="text-[22px] font-bold leading-7 tracking-[-0.015em] text-[#0F172A]">
            Tenants
          </h1>
          <p className="text-[12px] text-[#475569]">
            {tenants.length} active {tenants.length === 1 ? 'lease' : 'leases'} · {exTenants.length} ex-{exTenants.length === 1 ? 'tenant' : 'tenants'}
          </p>
        </div>

        <button
          type="button"
          onClick={onOnboardTenant}
          className="inline-flex h-11 items-center justify-center gap-1.5 rounded-[8px] bg-[#1D4ED8] px-3.5 text-[13px] font-semibold text-white hover:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0"
        >
          <UserPlus className="h-4 w-4" />
          <span>Onboard</span>
        </button>
      </div>

      {/* Top Search Bar: Filter by Name, Unit Code, or Phone Number */}
      <div className="space-y-1.5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
          <input
            type="text"
            inputMode="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && hasQuery) {
                setSearch('');
              }
            }}
            placeholder="Search by name, unit code, or phone number..."
            aria-label="Search tenants by name, unit code, or phone number"
            className="asset-input-field h-12 w-full rounded-[10px] border border-[#E2E8F0] bg-white pl-10 pr-10 text-[14px] text-[#0F172A] placeholder:text-[#94A3B8] shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-all"
          />
          {hasQuery && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear tenant search"
              className="absolute right-2 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-[7px] text-[#64748B] hover:bg-[#F1F5F9] hover:text-[#0F172A] transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {hasQuery && (
          <div className="flex items-center justify-between gap-2 px-0.5 text-[12px] text-[#475569]">
            <span className="tabular-nums">
              Showing <strong className="font-semibold text-[#0F172A]">{filteredTenants.length}</strong>{' '}
              of {sourceList.length} {viewTab === 'active' ? 'active' : 'former'}{' '}
              {sourceList.length === 1 ? 'tenant' : 'tenants'}
            </span>
            {filteredTenants.length === 0 && otherTabMatchCount > 0 && (
              <button
                type="button"
                onClick={() => setViewTab(viewTab === 'active' ? 'ex_tenants' : 'active')}
                className="font-semibold text-[#1D4ED8] hover:underline whitespace-nowrap"
              >
                View {otherTabMatchCount} in {viewTab === 'active' ? 'Ex-Tenants' : 'Active Tenants'}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Active Tenants / Ex-Tenants Switcher */}
      <div className="grid grid-cols-2 gap-1 rounded-[10px] bg-[#F1F4F8] p-1">
        <button
          type="button"
          onClick={() => setViewTab('active')}
          className={`min-h-[38px] rounded-[7px] px-3 text-[12px] font-semibold transition-colors whitespace-nowrap ${
            viewTab === 'active'
              ? 'bg-white text-[#0F172A] elevation-tier-1'
              : 'text-[#475569] hover:text-[#0F172A]'
          }`}
        >
          Active Tenants ({hasQuery ? `${filteredActiveTenants.length}/${tenants.length}` : tenants.length})
        </button>
        <button
          type="button"
          onClick={() => setViewTab('ex_tenants')}
          className={`min-h-[38px] rounded-[7px] px-3 text-[12px] font-semibold transition-colors whitespace-nowrap ${
            viewTab === 'ex_tenants'
              ? 'bg-white text-[#0F172A] elevation-tier-1'
              : 'text-[#475569] hover:text-[#0F172A]'
          }`}
        >
          Ex-Tenants ({hasQuery ? `${filteredExTenants.length}/${exTenants.length}` : exTenants.length})
        </button>
      </div>

      {/* Active Tenants GST Calculation Mode Selector & Monthly Rent Summary */}
      {viewTab === 'active' && filteredActiveTenants.length > 0 && (
        <div className="rounded-[12px] border border-[#E2E8F0] bg-white p-3 space-y-2.5 elevation-tier-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">
              Monthly Rent GST View
            </span>
            <div className="inline-flex rounded-[8px] bg-[#F1F4F8] p-0.5 text-[11px] font-semibold">
              {(
                [
                  { id: 'both', label: 'Excl. & Incl. GST' },
                  { id: 'inclusive', label: 'Including GST' },
                  { id: 'exclusive', label: 'Excluding GST' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setRentGstView(opt.id)}
                  className={`rounded-[6px] px-2.5 py-1 transition-colors whitespace-nowrap ${
                    rentGstView === opt.id
                      ? 'bg-white text-[#1D4ED8] shadow-xs'
                      : 'text-[#475569] hover:text-[#0F172A]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 border-t border-[#EDF2F7] pt-2.5 text-[12px] tabular-nums">
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                Rent (Excl. GST)
              </div>
              <div className="mt-0.5 font-bold text-[#0F172A]">
                {formatDisplayINR(activeRentGstTotals.totalWithoutGst, privacyMode)}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                Monthly GST ({activeRentGstTotals.gstTenantCount})
              </div>
              <div className="mt-0.5 font-bold text-[#1D4ED8]">
                {formatDisplayINR(activeRentGstTotals.totalGst, privacyMode)}
              </div>
            </div>
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                Rent (Incl. GST)
              </div>
              <div className="mt-0.5 font-bold text-[#059669]">
                {formatDisplayINR(activeRentGstTotals.totalWithGst, privacyMode)}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tenant / Ex-Tenant List */}
      {sourceList.length === 0 ? (
        viewTab === 'active' ? (
          <EmptyState
            headline="No Active Tenants Yet"
            description={
              units.length === 0
                ? 'Add a property and unit first, then onboard your tenant with lease, agreement copy, and ID proof.'
                : 'Assign a tenant to a vacant unit to track +91 contacts, lease terms, and uploaded documents.'
            }
            actionLabel="Onboard Tenant"
            onAction={onOnboardTenant}
            icon={<Users className="h-6 w-6 text-[#1D4ED8]" />}
          />
        ) : (
          <EmptyState
            headline="No Ex-Tenant Records Yet"
            description="When an active tenant is removed or replaced, their profile, lease dates, and uploaded documents are preserved here."
            actionLabel="View Active Tenants"
            onAction={() => setViewTab('active')}
            icon={<History className="h-6 w-6 text-[#475569]" />}
          />
        )
      ) : filteredTenants.length === 0 ? (
        <EmptyState
          headline="No Matching Tenants"
          description={
            otherTabMatchCount > 0
              ? `No ${viewTab === 'active' ? 'active tenants' : 'ex-tenants'} matched "${search.trim()}", but ${otherTabMatchCount} match${otherTabMatchCount === 1 ? '' : 'es'} exist in ${viewTab === 'active' ? 'Ex-Tenants' : 'Active Tenants'}.`
              : `No ${viewTab === 'active' ? 'active tenants' : 'ex-tenants'} matched "${search.trim()}".`
          }
          actionLabel={
            otherTabMatchCount > 0
              ? `Switch to ${viewTab === 'active' ? 'Ex-Tenants' : 'Active Tenants'}`
              : 'Clear Search'
          }
          onAction={() => {
            if (otherTabMatchCount > 0) {
              setViewTab(viewTab === 'active' ? 'ex_tenants' : 'active');
            } else {
              setSearch('');
            }
          }}
          icon={<Users className="h-6 w-6" />}
        />
      ) : (
        <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2 lg:items-start">
          {filteredTenants.map((tenant) => {
            const isExTenant = viewTab === 'ex_tenants';
            const unit = unitMap.get(tenant.unitId);
            const property = unit ? propertyMap.get(unit.propertyId) : undefined;

            return (
              <article
                key={tenant.id}
                className="rounded-[16px] border border-[#E2E8F0] bg-white p-4 elevation-tier-1"
              >
                <div className="flex items-start justify-between gap-2.5">
                  <div className="flex items-start gap-3 min-w-0">
                    <div
                      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[13px] font-bold ${
                        isExTenant
                          ? 'bg-[#F1F4F8] text-[#475569]'
                          : 'bg-[#EAEDFF] text-[#0037B0]'
                      }`}
                    >
                      {getInitials(tenant.name)}
                    </div>
                    <div className="min-w-0">
                      <h2 className="text-[15px] font-semibold text-[#0F172A] truncate">
                        {tenant.name}
                      </h2>
                      <p className="text-[12px] text-[#475569] truncate">
                        {tenant.occupation || (isExTenant ? 'Former Tenant' : 'Active Tenant')}
                      </p>
                    </div>
                  </div>

                  {isExTenant ? (
                    <span className="inline-flex h-6 shrink-0 items-center rounded-[6px] border border-[#E2E8F0] bg-[#F8F9FB] px-2 text-[11px] font-semibold text-[#475569]">
                      Ex-Tenant
                    </span>
                  ) : (
                    <div className="flex items-center gap-1.5 shrink-0">
                      {unit && (
                        <StatusBadge
                          status={unit.status}
                          dueInDays={unit.dueInDays}
                          overdueDays={unit.overdueDays}
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => onEditTenant(tenant)}
                        aria-label={`Edit ${tenant.name}`}
                        className="inline-flex h-9 w-9 items-center justify-center rounded-[8px] border border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F8F9FB] hover:text-[#1D4ED8] transition-colors"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteTenant(tenant)}
                        aria-label={`Move out and settle deposit for ${tenant.name}`}
                        title="Move Out & Settle Deposit"
                        className="inline-flex h-9 items-center justify-center gap-1 rounded-[8px] border border-[#FCD34D] bg-[#FFFBEB] px-2 text-[11px] font-semibold text-[#92400E] hover:bg-[#FEF3C7] transition-colors whitespace-nowrap"
                      >
                        <LogOut className="h-3.5 w-3.5" />
                        <span>Move Out</span>
                      </button>
                    </div>
                  )}
                </div>

                <div className="mt-3.5 grid grid-cols-2 gap-2.5 border-t border-[#EDF2F7] pt-3 text-[12px]">
                  <div>
                    <div className="text-[11px] font-semibold text-[#64748B]">
                      {isExTenant ? 'Last Unit' : 'Unit'}
                    </div>
                    <div className="mt-0.5 font-semibold text-[#0F172A] truncate">
                      {isExTenant
                        ? `${tenant.lastUnitCode ?? '—'}${tenant.lastPropertyName ? ` · ${tenant.lastPropertyName}` : ''}`
                        : `${unit?.unitCode ?? '—'}${property?.city ? ` · ${property.city}` : ''}`}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] font-semibold text-[#64748B]">Mobile (+91)</div>
                    <div className="mt-0.5 font-semibold text-[#0F172A] tabular-nums">
                      +91 {formatIndianPhone(tenant.phone)}
                    </div>
                  </div>
                  {isExTenant ? (
                    <>
                      <div>
                        <div className="text-[11px] font-semibold text-[#64748B]">Lease Period</div>
                        <div className="mt-0.5 font-semibold text-[#0F172A] tabular-nums">
                          {tenant.leaseStart ? formatIndianDate(tenant.leaseStart) : '—'} →{' '}
                          {tenant.leaseEnd ? formatIndianDate(tenant.leaseEnd) : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] font-semibold text-[#64748B]">Vacated On</div>
                        <div className="mt-0.5 font-semibold text-[#0F172A] tabular-nums">
                          {tenant.vacatedAtIso ? formatIndianDate(tenant.vacatedAtIso) : '—'}
                        </div>
                      </div>
                    </>
                  ) : (
                    <>
                      <div>
                        <div className="text-[11px] font-semibold text-[#64748B]">Security Deposit</div>
                        <div className="mt-0.5 font-semibold text-[#0F172A] tabular-nums">
                          {unit ? formatDisplayINR(unit.securityDeposit, privacyMode) : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] font-semibold text-[#64748B]">Lease Ends</div>
                        <div className="mt-0.5 font-semibold text-[#0F172A] tabular-nums">
                          {tenant.leaseEnd ? formatIndianDate(tenant.leaseEnd) : '—'}
                        </div>
                      </div>
                    </>
                  )}
                </div>

                {/* Per-Tenant Monthly Rent & GST Calculation Breakdown */}
                {!isExTenant && unit && (() => {
                  const effectiveGstRate =
                    tenant.gstRate !== undefined
                      ? normalizeGstRate(tenant.gstRate)
                      : normalizeGstRate(defaultGstRate);
                  const tenantGstMode = normalizeGstCalculationMode(tenant.gstMode);
                  const rentGst = calculateGstBreakdown(unit.monthlyRent, effectiveGstRate, 'exclusive');

                  return (
                    <div className="mt-3 rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FB] p-2.5 text-[11.5px] tabular-nums">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10.5px] font-semibold uppercase tracking-wide text-[#64748B]">
                          Monthly Rent &amp; GST
                        </span>
                        <span
                          className={`inline-flex items-center rounded-[5px] px-1.5 py-0.5 text-[10px] font-semibold ${
                            rentGst.gstApplicable
                              ? 'bg-[#EFF6FF] text-[#1D4ED8]'
                              : 'bg-[#F1F5F9] text-[#475569]'
                          }`}
                        >
                          {rentGst.gstApplicable
                            ? `GST ${rentGst.gstRate}% · ${tenantGstMode === 'inclusive' ? 'Incl. GST' : 'Excl. GST'}`
                            : 'Without GST (0%)'}
                        </span>
                      </div>

                      {rentGstView === 'both' ? (
                        <div className="mt-2 grid grid-cols-3 gap-2">
                          <div>
                            <div className="text-[10px] font-medium text-[#64748B]">Without GST</div>
                            <div className="mt-0.5 font-bold text-[#0F172A]">
                              {formatDisplayINR(rentGst.baseAmountWithoutGst, privacyMode)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[10px] font-medium text-[#64748B]">
                              GST ({rentGst.gstRate}%)
                            </div>
                            <div className="mt-0.5 font-bold text-[#1D4ED8]">
                              {formatDisplayINR(rentGst.gstAmount, privacyMode)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[10px] font-medium text-[#64748B]">With GST</div>
                            <div className="mt-0.5 font-bold text-[#059669]">
                              {formatDisplayINR(rentGst.totalWithGst, privacyMode)}
                            </div>
                          </div>
                        </div>
                      ) : rentGstView === 'inclusive' ? (
                        <div className="mt-1.5 flex items-baseline justify-between gap-2">
                          <div>
                            <span className="text-[10.5px] text-[#64748B]">Including GST: </span>
                            <span className="text-[14px] font-bold text-[#059669]">
                              {formatDisplayINR(rentGst.totalWithGst, privacyMode)}
                            </span>
                          </div>
                          <span className="text-[10.5px] text-[#475569]">
                            Base {formatDisplayINR(rentGst.baseAmountWithoutGst, privacyMode)} + GST{' '}
                            {formatDisplayINR(rentGst.gstAmount, privacyMode)}
                          </span>
                        </div>
                      ) : (
                        <div className="mt-1.5 flex items-baseline justify-between gap-2">
                          <div>
                            <span className="text-[10.5px] text-[#64748B]">Excluding GST: </span>
                            <span className="text-[14px] font-bold text-[#0F172A]">
                              {formatDisplayINR(rentGst.baseAmountWithoutGst, privacyMode)}
                            </span>
                          </div>
                          <span className="text-[10.5px] text-[#475569]">
                            {rentGst.gstApplicable
                              ? `+ GST ${formatDisplayINR(rentGst.gstAmount, privacyMode)} = ${formatDisplayINR(rentGst.totalWithGst, privacyMode)}`
                              : 'No GST applied'}
                          </span>
                        </div>
                      )}

                      {rentGst.gstApplicable && (
                        <div className="mt-1.5 flex items-center justify-between border-t border-[#E2E8F0] pt-1.5 text-[10px] text-[#64748B]">
                          <span>
                            CGST ({rentGst.gstRate / 2}%): {formatDisplayINR(rentGst.cgstAmount, privacyMode)} · SGST ({rentGst.gstRate / 2}%): {formatDisplayINR(rentGst.sgstAmount, privacyMode)}
                          </span>
                          {unit.monthlyMaintenance > 0 && (
                            <span>+ {formatDisplayINR(unit.monthlyMaintenance, privacyMode)} maint</span>
                          )}
                        </div>
                      )}
                      {!rentGst.gstApplicable && unit.monthlyMaintenance > 0 && (
                        <div className="mt-1 text-[10px] text-[#64748B]">
                          + {formatDisplayINR(unit.monthlyMaintenance, privacyMode)} monthly maintenance
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Advance Rent Paid Indicator */}
                {!isExTenant && unit && (() => {
                  const advCycles = advancePaidByUnit.get(unit.id);
                  if (!advCycles || advCycles.length === 0) return null;
                  const rangeLabel =
                    advCycles.length === 1
                      ? formatBillingCycleLabel(advCycles[0])
                      : `${formatBillingCycleLabel(advCycles[0])} – ${formatBillingCycleLabel(advCycles[advCycles.length - 1])}`;
                  return (
                    <div className="mt-2.5 flex items-center justify-between gap-2 rounded-[8px] border border-[#C7D2FE] bg-[#EEF2FF] px-2.5 py-2 text-[11.5px] font-semibold text-[#312E81]">
                      <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                        <CalendarClock className="h-3.5 w-3.5 shrink-0 text-[#4338CA]" />
                        <span className="truncate">Advance Paid: {rangeLabel}</span>
                      </span>
                      <span className="shrink-0 text-[10.5px] text-[#4338CA] tabular-nums">
                        {advCycles.length} {advCycles.length === 1 ? 'mo' : 'mos'}
                      </span>
                    </div>
                  );
                })()}

                {isExTenant && tenant.settlement && (
                  <div className="mt-3 rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FB] p-2.5 text-[11px] space-y-1.5">
                    <div className="flex items-center justify-between font-semibold text-[#0F172A]">
                      <span>Deposit Settlement ({tenant.settlement.settlementMode})</span>
                      <span
                        className={`tabular-nums ${
                          tenant.settlement.balanceOwedByTenant > 0
                            ? 'text-[#DC2626]'
                            : 'text-[#059669]'
                        }`}
                      >
                        {tenant.settlement.balanceOwedByTenant > 0
                          ? `Owed ${formatDisplayINR(tenant.settlement.balanceOwedByTenant, privacyMode)}`
                          : `Refunded ${formatDisplayINR(tenant.settlement.netRefundableAmount, privacyMode)}`}
                      </span>
                    </div>
                    <div className="text-[#475569] tabular-nums">
                      Deposit {formatDisplayINR(tenant.settlement.securityDepositHeld, privacyMode)} · Deductions{' '}
                      {formatDisplayINR(tenant.settlement.totalDeductions, privacyMode)}
                      {tenant.settlement.settlementRef ? ` · Ref ${tenant.settlement.settlementRef}` : ''}
                    </div>
                    {tenant.settlement.notes && (
                      <div className="text-[#64748B] line-clamp-1">{tenant.settlement.notes}</div>
                    )}
                  </div>
                )}

                {tenant.panNumber &&
                  tenant.panNumber !== 'RESTRICTED' &&
                  tenant.panNumber !== 'NOTSET000X' && (
                    <div className="mt-2.5 text-[11px] font-medium text-[#475569] tabular-nums">
                      PAN: {tenant.panNumber}
                    </div>
                  )}

                {/* Tenant Documents: Agreement Copy & ID Proof */}
                <div className="mt-3 grid grid-cols-2 gap-2 border-t border-[#EDF2F7] pt-3">
                  <div className="rounded-[8px] border border-[#E2E8F0] bg-[#F8F9FB] px-2.5 py-2">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                      Agreement Copy
                    </div>
                    {tenant.agreementDocId ? (
                      <button
                        type="button"
                        onClick={() =>
                          onOpenTenantDoc?.(tenant.agreementDocId!, tenant.agreementFileName)
                        }
                        className="mt-1 inline-flex w-full items-center gap-1 text-left text-[11px] font-semibold text-[#1D4ED8] hover:underline"
                      >
                        <FileText className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">
                          {tenant.agreementFileName || 'View Agreement'}
                        </span>
                      </button>
                    ) : (
                      <span className="mt-1 block text-[11px] text-[#64748B]">Not uploaded</span>
                    )}
                  </div>

                  <div className="rounded-[8px] border border-[#E2E8F0] bg-[#F8F9FB] px-2.5 py-2">
                    <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                      Tenant ID Proof
                    </div>
                    {tenant.idProofDocId ? (
                      <button
                        type="button"
                        onClick={() =>
                          onOpenTenantDoc?.(tenant.idProofDocId!, tenant.idProofFileName)
                        }
                        className="mt-1 inline-flex w-full items-center gap-1 text-left text-[11px] font-semibold text-[#1D4ED8] hover:underline"
                      >
                        <Paperclip className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">
                          {tenant.idProofFileName || 'View ID Proof'}
                        </span>
                      </button>
                    ) : (
                      <span className="mt-1 block text-[11px] text-[#64748B]">Not uploaded</span>
                    )}
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-[#EDF2F7] pt-3">
                  <button
                    type="button"
                    onClick={() => onQuickDial(tenant)}
                    aria-label={`Call ${tenant.name}`}
                    className="inline-flex h-11 flex-1 min-w-[84px] items-center justify-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] transition-colors"
                  >
                    <Phone className="h-3.5 w-3.5 text-[#475569]" />
                    <span>Call</span>
                  </button>
                  {!isExTenant && unit ? (
                    <>
                      <button
                        type="button"
                        onClick={() => onOpenWhatsApp(unit, tenant)}
                        aria-label={`Message ${tenant.name} on WhatsApp`}
                        className="inline-flex h-11 flex-1 min-w-[100px] items-center justify-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12px] font-semibold text-[#059669] hover:bg-[#ECFDF5] transition-colors"
                      >
                        <MessageSquare className="h-3.5 w-3.5" />
                        <span>WhatsApp</span>
                      </button>
                      {onAcceptAdvanceRent && (
                        <button
                          type="button"
                          onClick={() => onAcceptAdvanceRent(unit)}
                          aria-label={`Accept advance rent from ${tenant.name}`}
                          className="inline-flex h-11 flex-1 min-w-[120px] items-center justify-center gap-1.5 rounded-[8px] border border-[#C7D2FE] bg-[#EEF2FF] px-3 text-[12px] font-semibold text-[#3730A3] hover:bg-[#E0E7FF] transition-colors whitespace-nowrap"
                        >
                          <CalendarClock className="h-3.5 w-3.5" />
                          <span>Advance Rent</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onSelectUnit(unit)}
                        className="inline-flex h-11 items-center justify-center rounded-[8px] px-3 text-[12px] font-semibold text-[#1D4ED8] hover:bg-[#EFF6FF] transition-colors"
                      >
                        Lease
                      </button>
                    </>
                  ) : (() => {
                    const waUrl = buildWhatsAppClickToChatUrl(
                      tenant.phone,
                      `Namaste ${tenant.name.split(/\s+/)[0] || tenant.name},`
                    );
                    return waUrl ? (
                      <a
                        href={waUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Message ${tenant.name} on WhatsApp`}
                        className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12px] font-semibold text-[#059669] hover:bg-[#ECFDF5] transition-colors"
                      >
                        <MessageSquare className="h-3.5 w-3.5" />
                        <span>WhatsApp</span>
                      </a>
                    ) : null;
                  })()}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};

