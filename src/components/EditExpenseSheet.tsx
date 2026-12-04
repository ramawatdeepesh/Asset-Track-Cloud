import React, { useEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import {
  GstCalculationMode,
  GstRateOption,
  LedgerEntry,
  PaymentMode,
  Property,
  Unit,
  VendorCategoryOption,
} from '../types/assetTrack';
import { formatINR } from '../utils/formatters';
import {
  calculateGstBreakdown,
  getEntryWithoutGstAmount,
  GST_CALCULATION_MODE_OPTIONS,
  GST_DROPDOWN_OPTIONS,
  normalizeGstRate,
} from '../utils/gst';
import { BottomSheet } from './BottomSheet';
import { IndianCurrencyInput } from './IndianInputs';
import { FieldError } from './StateViews';

const VENDOR_CATEGORIES: VendorCategoryOption[] = [
  'Paint',
  'Electrical',
  'Electricity Bill',
  'Plumbing',
  'Society Maintenance',
  'Other',
];

const EXPENSE_MODES: PaymentMode[] = ['UPI', 'Bank Transfer', 'Cash', 'Other'];

interface EditExpenseSheetProps {
  isOpen: boolean;
  entry: LedgerEntry | null;
  units: Unit[];
  properties: Property[];
  onClose: () => void;
  onUpdate: (payload: {
    entry: LedgerEntry;
    unit: Unit;
    entryType: 'Utility Bill' | 'Maintenance Expense';
    payee: string;
    vendorCategory: string;
    vendorCategoryComments?: string;
    amount: number;
    gstRate?: GstRateOption;
    gstMode?: GstCalculationMode;
    mode: PaymentMode;
    date: string;
    notes: string;
  }) => Promise<void> | void;
  onDelete: (entry: LedgerEntry) => Promise<void> | void;
}

export const EditExpenseSheet: React.FC<EditExpenseSheetProps> = ({
  isOpen,
  entry,
  units,
  properties,
  onClose,
  onUpdate,
  onDelete,
}) => {
  const [unitId, setUnitId] = useState('');
  const [entryType, setEntryType] = useState<'Maintenance Expense' | 'Utility Bill'>(
    'Maintenance Expense'
  );
  const [vendorCategory, setVendorCategory] = useState<string>('Plumbing');
  const [vendorCategoryComments, setVendorCategoryComments] = useState('');
  const [payee, setPayee] = useState('');
  const [amount, setAmount] = useState(0);
  const [gstRate, setGstRate] = useState<GstRateOption>(0);
  const [gstMode, setGstMode] = useState<GstCalculationMode>('exclusive');
  const [mode, setMode] = useState<PaymentMode>('UPI');
  const [date, setDate] = useState('');
  const [notes, setNotes] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [isSaving, setIsSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  // Initialize form strictly once per open/entry ID so background Firestore refreshes never wipe edits
  const initKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isOpen || !entry) {
      initKeyRef.current = null;
      return;
    }
    const key = entry.id;
    if (initKeyRef.current === key) return;
    initKeyRef.current = key;

    setUnitId(entry.unitId || units[0]?.id || '');
    setEntryType(
      entry.entryType === 'Utility Bill' ? 'Utility Bill' : 'Maintenance Expense'
    );
    setVendorCategory(entry.vendorCategory || 'Plumbing');
    setVendorCategoryComments(entry.vendorCategoryComments || '');
    setPayee(entry.tenantName || '');
    setAmount(Math.abs(getEntryWithoutGstAmount(entry)));
    setGstRate(normalizeGstRate(entry.gstRate ?? 0));
    setGstMode('exclusive');
    setMode(entry.mode || 'UPI');
    setDate(entry.date || '');
    setNotes(entry.notes || '');
    setErrors({});
    setConfirmDelete(false);
  }, [isOpen, entry, units]);

  if (!entry) return null;

  const gstBreakdown = calculateGstBreakdown(amount, gstRate, gstMode);

  const propMap = new Map(properties.map((p) => [p.id, p]));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving || isDeleting) return;

    const nextErrors: Record<string, string> = {};
    const targetUnit = units.find((u) => u.id === unitId);
    if (!targetUnit) nextErrors.unitId = 'Select a unit.';
    if (!payee.trim()) nextErrors.payee = 'Enter payee or vendor name.';
    if (!Number.isFinite(amount) || amount <= 0) {
      nextErrors.amount = 'Enter a valid expense amount above ₹0.';
    }
    if (vendorCategory === 'Other' && vendorCategoryComments.trim().length < 2) {
      nextErrors.vendorCategoryComments = 'Specify the category details.';
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      nextErrors.date = 'Choose a valid expense date.';
    }

    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0 || !targetUnit) return;

    setIsSaving(true);
    try {
      await onUpdate({
        entry,
        unit: targetUnit,
        entryType,
        payee: payee.trim(),
        vendorCategory,
        vendorCategoryComments:
          vendorCategory === 'Other' ? vendorCategoryComments.trim() : undefined,
        amount: Math.round(amount),
        gstRate,
        gstMode,
        mode,
        date,
        notes: notes.trim(),
      });
      onClose();
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (isDeleting || isSaving) return;
    setIsDeleting(true);
    try {
      await onDelete(entry);
      onClose();
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title="Edit Expense"
      subtitle={`${entry.entryType} · ${formatINR(Math.abs(entry.totalAmount))}`}
    >
      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        <div className="grid grid-cols-2 gap-2">
          {(['Maintenance Expense', 'Utility Bill'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setEntryType(t)}
              className={`h-10 rounded-[8px] border text-[12px] font-semibold transition-colors ${
                entryType === t
                  ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]'
                  : 'border-[#E2E8F0] bg-white text-[#475569]'
              }`}
            >
              {t}
            </button>
          ))}
        </div>

        <div>
          <label htmlFor="edit-exp-unit" className="mb-1 block text-[12px] font-semibold text-[#0F172A]">
            Property &amp; Unit
          </label>
          <select
            id="edit-exp-unit"
            value={unitId}
            onChange={(e) => setUnitId(e.target.value)}
            className="asset-input-field h-11 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[13px] text-[#0F172A]"
          >
            {units.map((u) => {
              const p = propMap.get(u.propertyId);
              return (
                <option key={u.id} value={u.id}>
                  {u.unitCode} · {p?.name ?? 'Property'} ({u.title})
                </option>
              );
            })}
          </select>
          <FieldError error={errors.unitId} />
        </div>

        <div>
          <label className="mb-1 block text-[12px] font-semibold text-[#0F172A]">Category</label>
          <div className="grid grid-cols-3 gap-1.5">
            {VENDOR_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setVendorCategory(cat)}
                className={`h-9 rounded-[8px] border px-2 text-[11.5px] font-semibold transition-colors truncate ${
                  vendorCategory === cat
                    ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]'
                    : 'border-[#E2E8F0] bg-white text-[#475569]'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        {vendorCategory === 'Other' && (
          <div>
            <label htmlFor="edit-exp-other" className="mb-1 block text-[12px] font-semibold text-[#0F172A]">
              Category Details
            </label>
            <input
              id="edit-exp-other"
              type="text"
              value={vendorCategoryComments}
              onChange={(e) => setVendorCategoryComments(e.target.value)}
              placeholder="e.g. Pest control, Carpenter"
              className="asset-input-field h-11 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[13px] text-[#0F172A]"
            />
            <FieldError error={errors.vendorCategoryComments} />
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="edit-exp-payee" className="mb-1 block text-[12px] font-semibold text-[#0F172A]">
              Vendor / Payee
            </label>
            <input
              id="edit-exp-payee"
              type="text"
              value={payee}
              onChange={(e) => setPayee(e.target.value)}
              className="asset-input-field h-11 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[13px] text-[#0F172A]"
            />
            <FieldError error={errors.payee} />
          </div>

          <div>
            <label htmlFor="edit-exp-date" className="mb-1 block text-[12px] font-semibold text-[#0F172A]">
              Expense Date
            </label>
            <input
              id="edit-exp-date"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="asset-input-field h-11 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[13px] text-[#0F172A]"
            />
            <FieldError error={errors.date} />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <IndianCurrencyInput
            id="edit-exp-amount"
            label={
              gstRate > 0 && gstMode === 'inclusive'
                ? 'Bill Amount (Including GST)'
                : 'Base Amount (Excluding GST)'
            }
            value={amount}
            onChange={setAmount}
            error={errors.amount}
          />
          <div>
            <label htmlFor="edit-exp-gst" className="mb-1 block text-[12px] font-semibold text-[#0F172A]">
              GST Applicable
            </label>
            <select
              id="edit-exp-gst"
              value={gstRate}
              onChange={(e) => setGstRate(normalizeGstRate(e.target.value))}
              className="asset-input-field h-11 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[13px] font-medium text-[#0F172A]"
            >
              {GST_DROPDOWN_OPTIONS.map((opt) => (
                <option key={opt.rate} value={opt.rate}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {gstRate > 0 && (
          <div>
            <label className="mb-1 block text-[12px] font-semibold text-[#0F172A]">
              GST Calculation Mode
            </label>
            <div className="grid grid-cols-2 gap-2">
              {GST_CALCULATION_MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setGstMode(opt.value)}
                  className={`h-10 rounded-[8px] border px-2.5 text-[12px] font-semibold transition-colors ${
                    gstMode === opt.value
                      ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]'
                      : 'border-[#E2E8F0] bg-white text-[#475569]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FB] px-3 py-2.5 text-[12px]">
          <div className="flex items-center justify-between text-[#475569]">
            <span>Without GST</span>
            <span className="font-semibold text-[#0F172A] tabular-nums">
              {formatINR(gstBreakdown.baseAmountWithoutGst)}
            </span>
          </div>
          {gstBreakdown.gstApplicable && (
            <div className="mt-1 flex items-center justify-between text-[#475569]">
              <span>GST ({gstBreakdown.gstRate}%)</span>
              <span className="font-semibold text-[#0F172A] tabular-nums">
                + {formatINR(gstBreakdown.gstAmount)}
              </span>
            </div>
          )}
          <div className="mt-1.5 flex items-center justify-between border-t border-[#E2E8F0] pt-1.5 font-semibold text-[#0F172A]">
            <span>Total With GST</span>
            <span className="text-[13.5px] font-bold text-[#1D4ED8] tabular-nums">
              {formatINR(gstBreakdown.totalWithGst)}
            </span>
          </div>
        </div>

        <div>
          <label className="mb-1 block text-[12px] font-semibold text-[#0F172A]">Payment Mode</label>
          <div className="grid grid-cols-4 gap-1.5">
            {EXPENSE_MODES.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={`h-9 rounded-[8px] border text-[11.5px] font-semibold ${
                  mode === m
                    ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]'
                    : 'border-[#E2E8F0] bg-white text-[#475569]'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label htmlFor="edit-exp-notes" className="mb-1 block text-[12px] font-semibold text-[#0F172A]">
            Notes (Optional)
          </label>
          <textarea
            id="edit-exp-notes"
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Work description or invoice number"
            className="asset-input-field w-full rounded-[8px] border border-[#E2E8F0] bg-white p-3 text-[13px] text-[#0F172A]"
          />
        </div>

        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="h-11 flex-1 rounded-[8px] border border-[#E2E8F0] bg-white text-[13px] font-semibold text-[#475569] hover:bg-[#F8F9FB]"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isSaving || isDeleting}
            className="h-11 flex-[1.5] rounded-[8px] bg-[#1D4ED8] text-[13px] font-semibold text-white hover:bg-[#1E40AF] disabled:opacity-60"
          >
            {isSaving ? 'Saving...' : 'Save Changes'}
          </button>
        </div>

        <div className="border-t border-[#EDF2F7] pt-3">
          {!confirmDelete ? (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-[8px] border border-[#FECACA] bg-[#FEF2F2] text-[12.5px] font-semibold text-[#DC2626] hover:bg-[#FEE2E2]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Delete Expense Entry</span>
            </button>
          ) : (
            <div className="rounded-[10px] border border-[#FECACA] bg-[#FEF2F2] p-3 space-y-2">
              <p className="text-[12px] font-semibold text-[#991B1B]">
                Permanently delete this {formatINR(Math.abs(entry.totalAmount))} expense?
              </p>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="h-9 rounded-[8px] border border-[#E2E8F0] bg-white text-[12px] font-semibold text-[#475569]"
                >
                  Keep Expense
                </button>
                <button
                  type="button"
                  disabled={isDeleting}
                  onClick={handleConfirmDelete}
                  className="h-9 rounded-[8px] bg-[#DC2626] text-[12px] font-semibold text-white hover:bg-[#B91C1C] disabled:opacity-60"
                >
                  {isDeleting ? 'Deleting...' : 'Confirm Delete'}
                </button>
              </div>
            </div>
          )}
        </div>
      </form>
    </BottomSheet>
  );
};
