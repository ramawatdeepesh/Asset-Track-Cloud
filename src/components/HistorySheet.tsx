import React, { useMemo, useState } from 'react';
import {
  Building2,
  CalendarClock,
  FileDown,
  FileText,
  History,
  IndianRupee,
  MessageSquare,
  RefreshCw,
  UserPlus,
  Wrench,
} from 'lucide-react';
import {
  HistoryEvent,
  HistoryEventType,
  LedgerEntry,
  Property,
  Unit,
} from '../types/assetTrack';
import { formatDisplayINR, formatIndianDate } from '../utils/formatters';
import { entryHasGst, getEntryWithoutGstAmount } from '../utils/gst';
import { BottomSheet } from './BottomSheet';
import { StatusBadge } from './StatusBadge';

interface HistorySheetProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  ledgerEntries: LedgerEntry[];
  historyEvents: HistoryEvent[];
  units: Unit[];
  properties: Property[];
  onViewReceipt: (entry: LedgerEntry) => void;
  defaultTab?: 'payments' | 'activity';
  privacyMode?: boolean;
}

function formatEventTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getEventIcon(type: HistoryEventType) {
  switch (type) {
    case 'payment':
      return <IndianRupee className="h-4 w-4 text-[#059669]" />;
    case 'receipt':
      return <FileDown className="h-4 w-4 text-[#1D4ED8]" />;
    case 'reminder':
      return <MessageSquare className="h-4 w-4 text-[#059669]" />;
    case 'renewal':
      return <CalendarClock className="h-4 w-4 text-[#D97706]" />;
    case 'expense':
      return <Wrench className="h-4 w-4 text-[#DC2626]" />;
    case 'lease':
      return <UserPlus className="h-4 w-4 text-[#1D4ED8]" />;
    case 'unit':
      return <Building2 className="h-4 w-4 text-[#1D4ED8]" />;
    case 'sync':
      return <RefreshCw className="h-4 w-4 text-[#475569]" />;
  }
}

export const HistorySheet: React.FC<HistorySheetProps> = ({
  isOpen,
  onClose,
  title,
  subtitle,
  ledgerEntries,
  historyEvents,
  units,
  properties,
  onViewReceipt,
  defaultTab = 'activity',
  privacyMode = false,
}) => {
  const [tab, setTab] = useState<'payments' | 'activity'>(defaultTab);

  React.useEffect(() => {
    if (isOpen) setTab(defaultTab);
  }, [isOpen, defaultTab]);

  const unitMap = useMemo(() => new Map(units.map((u) => [u.id, u])), [units]);
  const propertyMap = useMemo(() => new Map(properties.map((p) => [p.id, p])), [properties]);

  const sortedPayments = useMemo(
    () => [...ledgerEntries].sort((a, b) => b.date.localeCompare(a.date)),
    [ledgerEntries]
  );

  const sortedEvents = useMemo(
    () => [...historyEvents].sort((a, b) => b.timestamp.localeCompare(a.timestamp)),
    [historyEvents]
  );

  const totalSettled = useMemo(
    () =>
      sortedPayments
        .filter(
          (e) =>
            e.status === 'paid' &&
            e.entryKind !== 'expense' &&
            e.entryKind !== 'reversal' &&
            e.receiptStatus !== 'reversed' &&
            e.entryType !== 'Maintenance Expense' &&
            e.entryType !== 'Utility Bill'
        )
        .reduce((sum, e) => sum + e.totalAmount, 0),
    [sortedPayments]
  );

  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      subtitle={subtitle}
      maxWidthClass="md:max-w-[660px]"
      footer={
        <button
          type="button"
          onClick={onClose}
          className="h-11 md:h-10 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[13px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] transition-colors"
        >
          Close History
        </button>
      }
    >
      <div className="space-y-4">
        {/* Compact Summary Strip */}
        <div className="grid grid-cols-3 gap-2.5">
          <div className="rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FB] px-3 py-2.5">
            <div className="text-[11px] font-medium text-[#64748B]">Settled Total</div>
            <div className="mt-0.5 text-[15px] font-bold text-[#059669] tabular-nums">
              {formatDisplayINR(totalSettled, privacyMode)}
            </div>
          </div>
          <div className="rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FB] px-3 py-2.5">
            <div className="text-[11px] font-medium text-[#64748B]">Transactions</div>
            <div className="mt-0.5 text-[15px] font-bold text-[#0F172A] tabular-nums">
              {sortedPayments.length}
            </div>
          </div>
          <div className="rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FB] px-3 py-2.5">
            <div className="text-[11px] font-medium text-[#64748B]">Activity Events</div>
            <div className="mt-0.5 text-[15px] font-bold text-[#0F172A] tabular-nums">
              {sortedEvents.length}
            </div>
          </div>
        </div>

        {/* Segmented Tab Switcher */}
        <div className="grid grid-cols-2 gap-1 rounded-[10px] bg-[#F1F4F8] p-1">
          <button
            type="button"
            onClick={() => setTab('payments')}
            className={`min-h-[38px] rounded-[7px] text-[13px] font-semibold transition-colors ${
              tab === 'payments'
                ? 'bg-white text-[#0F172A] elevation-tier-1'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            Payment History ({sortedPayments.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('activity')}
            className={`min-h-[38px] rounded-[7px] text-[13px] font-semibold transition-colors ${
              tab === 'activity'
                ? 'bg-white text-[#0F172A] elevation-tier-1'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            Activity Log ({sortedEvents.length})
          </button>
        </div>

        {/* Tab 1: Multi-Month Payment History */}
        {tab === 'payments' && (
          <div>
            {sortedPayments.length === 0 ? (
              <div className="rounded-[12px] border border-[#E2E8F0] bg-[#FAF8FF] p-8 text-center">
                <History className="mx-auto h-6 w-6 text-[#94A3B8]" />
                <div className="mt-2 text-[14px] font-semibold text-[#0F172A]">
                  No Payment History Yet
                </div>
                <p className="mt-1 text-[13px] text-[#475569]">
                  Recorded rent payments and utility settlements will appear here chronologically.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-[#EDF2F7] rounded-[12px] border border-[#E2E8F0] bg-white overflow-hidden">
                {sortedPayments.map((entry) => {
                  const unit = unitMap.get(entry.unitId);
                  const prop = propertyMap.get(entry.propertyId);
                  return (
                    <div
                      key={entry.id}
                      className="flex flex-col gap-2.5 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between hover:bg-[#FAF8FF] transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[14px] font-semibold text-[#0F172A]">
                            {entry.billingCycle}
                          </span>
                          <StatusBadge status={entry.status} />
                          <span className="text-[12px] font-medium text-[#475569]">
                            {unit?.unitCode ?? ''}
                            {prop ? ` · ${prop.city}` : ''}
                          </span>
                        </div>
                        <div className="mt-1 text-[12px] text-[#475569] tabular-nums truncate">
                          {formatIndianDate(entry.date)} · {entry.mode} · {entry.referenceId}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-3 sm:justify-end">
                        <div className="text-right">
                          <div className="text-[15px] font-bold text-[#0F172A] tabular-nums">
                            {formatDisplayINR(entry.totalAmount, privacyMode)}
                          </div>
                          {entryHasGst(entry) && (
                            <div className="text-[10.5px] font-medium text-[#64748B] tabular-nums">
                              Excl. GST {formatDisplayINR(getEntryWithoutGstAmount(entry), privacyMode)} · {entry.gstRate ?? 0}%
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => onViewReceipt(entry)}
                          className="inline-flex h-9 items-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12px] font-semibold text-[#1D4ED8] hover:bg-[#EFF6FF] transition-colors whitespace-nowrap"
                        >
                          <FileText className="h-3.5 w-3.5" />
                          <span>Receipt / PDF</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Tab 2: Activity Audit Log */}
        {tab === 'activity' && (
          <div>
            {sortedEvents.length === 0 ? (
              <div className="rounded-[12px] border border-[#E2E8F0] bg-[#FAF8FF] p-8 text-center">
                <History className="mx-auto h-6 w-6 text-[#94A3B8]" />
                <div className="mt-2 text-[14px] font-semibold text-[#0F172A]">
                  No Activity Recorded Yet
                </div>
                <p className="mt-1 text-[13px] text-[#475569]">
                  Actions such as recording rent, downloading PDF receipts, or sending reminders appear here.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-[#EDF2F7] rounded-[12px] border border-[#E2E8F0] bg-white overflow-hidden">
                {sortedEvents.map((ev) => (
                  <div key={ev.id} className="flex items-start gap-3 px-4 py-3.5">
                    <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#F1F4F8]">
                      {getEventIcon(ev.type)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-[14px] font-semibold text-[#0F172A]">
                          {ev.title}
                        </span>
                        {ev.amount !== undefined && ev.amount !== 0 && (
                          <span className="text-[13px] font-bold text-[#0F172A] tabular-nums whitespace-nowrap">
                            {formatDisplayINR(ev.amount, privacyMode)}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[13px] text-[#475569]">{ev.description}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] font-medium text-[#64748B] tabular-nums">
                        <span>{formatEventTimestamp(ev.timestamp)}</span>
                        {ev.referenceId && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>Ref {ev.referenceId}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </BottomSheet>
  );
};
