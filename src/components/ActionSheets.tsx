import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Award,
  CalendarClock,
  Camera,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileText,
  History,
  ImagePlus,
  Info,
  KeyRound,
  LogOut,
  MapPin,
  MessageSquare,
  Paperclip,
  Pencil,
  Phone,
  Printer,
  RefreshCw,
  RotateCw,
  Share2,
  ShieldCheck,
  Smartphone,
  Trash2,
  UploadCloud,
  UserPlus,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  buildGoogleMapsSearchUrl,
  isValidOptionalGoogleMapsUrl,
  normalizeGoogleMapsUrl,
} from '../utils/googleMaps';
import {
  getLocalReceiptDocument,
  type LocalReceiptDocument,
} from '../services/localVaultStore';
import { makeSecureRandomId } from '../services/cryptoVault';
import {
  activateOfflineLicenseKey,
  fetchStoreProProducts,
  FREE_TIER_MAX_PROPERTIES,
  FREE_TIER_MAX_UNITS,
  getDefaultProOffers,
  isStoreDistributionBuild,
  type ProEntitlement,
  purchaseProOffer,
  recoverLicenseWithCode,
  restoreProStorePurchases,
  type StoreProProductOffer,
  transferLicenseToCurrentDevice,
} from '../services/localLicense';
import {
  addMonthsDateOnly,
  buildAdvanceRentSchedule,
  buildUpiPaymentLink,
  buildWhatsAppClickToChatUrl,
  buildWhatsAppReminderDraft,
  buildWhatsAppRentReceiptDraft,
  buildWhatsAppShareUrl,
  calculateProratedRentForMoveIn,
  detectDuplicateOrLikelyDuplicatePayment,
  formatBillingCycleLabel,
  formatInternationalPhoneForWaMe,
  resolveCycleDueDate,
  resolvePreferredTenantWhatsAppPhone,
  selectPaymentTargetObligation,
  shiftBillingCycle,
  toDateOnlyInTimeZone,
  validateDueDayOfMonth,
} from '../domain/rentWorkflow';

const DEFAULT_LANDLORD_PROFILE: LandlordProfile = {
  name: 'Property Owner',
  upiId: '',
};

function getTodayIstIso(): string {
  return toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
}

function addMonthsIso(iso: string, months: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  try {
    return addMonthsDateOnly(iso, months);
  } catch {
    return iso;
  }
}
import {
  GstCalculationMode,
  GstRateOption,
  LandlordProfile,
  LedgerEntry,
  MediaPhoto,
  MoveOutSettlement,
  PaymentMode,
  Property,
  ReminderLogEntry,
  RentObligation,
  Tenant,
  TenantContactNumber,
  Unit,
} from '../types/assetTrack';
import {
  MAX_UNIT_PHOTOS,
  UNIT_PHOTO_CAPTION_PRESETS,
} from '../utils/imageCompression';
import {
  formatDisplayINR,
  formatIndianDate,
  formatIndianPhone,
  formatINR,
} from '../utils/formatters';
import {
  calculateGstBreakdown,
  entryHasGst,
  getEntryGstAmount,
  getEntryWithoutGstAmount,
  GST_CALCULATION_MODE_OPTIONS,
  GST_DROPDOWN_OPTIONS,
  normalizeGstCalculationMode,
  normalizeGstRate,
  parseEscalationPercent,
  sanitizeEscalationInput,
  splitTaxablePaymentComponents,
} from '../utils/gst';
import { BottomSheet } from './BottomSheet';
import { IndianCurrencyInput, IndianPhoneInput } from './IndianInputs';
import { FieldError } from './StateViews';
import { StatusBadge } from './StatusBadge';
import { generateRentReceiptPdf, numberToIndianWords } from '../utils/receiptPdf';

const ALLOWED_RECEIPT_MIMES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
]);
const MAX_RECEIPT_BYTES = 15 * 1024 * 1024; // 15 MiB

function makeSubmissionId(): string {
  return makeSecureRandomId('sub').replace(/[^a-zA-Z0-9_-]/g, '_');
}

/* ============================================================================
 * 1. RECORD PAYMENT SHEET
 * ========================================================================== */
interface RecordPaymentSheetProps {
  isOpen: boolean;
  onClose: () => void;
  units: Unit[];
  tenants: Tenant[];
  properties?: Property[];
  obligations?: RentObligation[];
  existingEntries?: LedgerEntry[];
  landlordProfile?: LandlordProfile;
  initialUnit: Unit | null;
  initialMode?: 'regular' | 'advance';
  defaultGstRate?: GstRateOption;
  referenceDateIso?: string;
  onOpenReceipt?: (entry: LedgerEntry) => void;
  onSubmit: (payload: {
    unitId: string;
    obligationId?: string;
    rentAmount: number;
    utilityAmount: number;
    gstRate: GstRateOption;
    gstMode: GstCalculationMode;
    mode: PaymentMode;
    referenceId: string;
    notes: string;
    date: string;
    submissionId: string;
    receiptFile?: File;
    isAdvanceRent?: boolean;
    advanceStartCycle?: string;
    advanceMonthsCount?: number;
  }) => Promise<LedgerEntry | void> | LedgerEntry | void;
}

const BRD_PAYMENT_MODES: ReadonlyArray<PaymentMode> = [
  'UPI',
  'Bank Transfer',
  'Cash',
  'Other',
];

export const RecordPaymentSheet: React.FC<RecordPaymentSheetProps> = ({
  isOpen,
  onClose,
  units,
  tenants,
  properties = [],
  obligations = [],
  existingEntries = [],
  landlordProfile = DEFAULT_LANDLORD_PROFILE,
  initialUnit,
  initialMode = 'regular',
  defaultGstRate = 0,
  referenceDateIso,
  onOpenReceipt,
  onSubmit,
}) => {
  const effectiveRefDate = referenceDateIso ?? getTodayIstIso();
  const occupiedUnits = useMemo(
    () => units.filter((u) => u.status !== 'vacant'),
    [units]
  );

  const findUnitObligation = (unitId: string, cycleIso: string): RentObligation | undefined =>
    selectPaymentTargetObligation({ obligations, unitId, selectedCycleIso: cycleIso }) ?? undefined;

  const computeDefaultAdvanceStartCycle = (
    unitId: string | undefined,
    todayCycle: string
  ): string => {
    const fallbackNext = shiftBillingCycle(todayCycle, 1);
    if (!unitId) return fallbackNext;
    let latestCoveredCycle: string | null = null;
    for (const entry of existingEntries) {
      if (
        entry.unitId !== unitId ||
        entry.entryKind === 'reversal' ||
        entry.entryKind === 'expense' ||
        entry.receiptStatus === 'reversed'
      ) {
        continue;
      }
      if (entry.entryType !== 'Rent & Utility' && entry.entryType !== 'Advance Rent') continue;
      const c =
        entry.billingCycleIso && /^\d{4}-\d{2}$/.test(entry.billingCycleIso)
          ? entry.billingCycleIso
          : /^\d{4}-\d{2}/.test(entry.date)
            ? entry.date.slice(0, 7)
            : '';
      if (c && c >= todayCycle && (!latestCoveredCycle || c > latestCoveredCycle)) {
        latestCoveredCycle = c;
      }
    }
    for (const obl of obligations) {
      if (
        obl.unitId === unitId &&
        obl.obligationStatus === 'paid' &&
        /^\d{4}-\d{2}$/.test(obl.billingCycle) &&
        obl.billingCycle >= todayCycle &&
        (!latestCoveredCycle || obl.billingCycle > latestCoveredCycle)
      ) {
        latestCoveredCycle = obl.billingCycle;
      }
    }
    return latestCoveredCycle ? shiftBillingCycle(latestCoveredCycle, 1) : fallbackNext;
  };

  const getExpectedWithoutDeposit = (target: Unit, cycleIso: string) => {
    const unitTenant = target.tenantId
      ? tenants.find((t) => t.id === target.tenantId)
      : undefined;
    const proratedRent = calculateProratedRentForMoveIn({
      monthlyRentRupees: target.monthlyRent,
      billingCycle: cycleIso,
      leaseStartIso: unitTenant?.leaseStart,
    }).effectiveRentRupees;
    return proratedRent + target.monthlyMaintenance + target.utilityPending;
  };

  const defaultUnit =
    initialUnit ??
    occupiedUnits.find((u) => u.status === 'overdue' || u.status === 'due_soon') ??
    occupiedUnits[0] ??
    null;

  const [paymentMode, setPaymentMode] = useState<'regular' | 'advance'>(initialMode);
  const [advanceStartCycle, setAdvanceStartCycle] = useState<string>(() =>
    shiftBillingCycle(effectiveRefDate.slice(0, 7), 1)
  );
  const [advanceMonthsCount, setAdvanceMonthsCount] = useState<number>(1);
  const [selectedUnitId, setSelectedUnitId] = useState<string>(defaultUnit?.id ?? '');
  const [rentAmount, setRentAmount] = useState<number>(defaultUnit?.monthlyRent ?? 0);
  const [utilityAmount, setUtilityAmount] = useState<number>(defaultUnit?.utilityPending ?? 0);
  const [gstRate, setGstRate] = useState<GstRateOption>(normalizeGstRate(defaultGstRate));
  const [gstMode, setGstMode] = useState<GstCalculationMode>('exclusive');
  const [mode, setMode] = useState<PaymentMode>('UPI');
  const [referenceId, setReferenceId] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [date, setDate] = useState<string>(effectiveRefDate);
  const [submissionId, setSubmissionId] = useState<string>(() => makeSubmissionId());
  const [duplicateAcknowledged, setDuplicateAcknowledged] = useState(false);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [recordedReceipt, setRecordedReceipt] = useState<{
    entry: LedgerEntry;
    unit?: Unit;
    property?: Property;
    tenant?: Tenant;
  } | null>(null);
  const [copiedReceiptText, setCopiedReceiptText] = useState(false);
  const [errors, setErrors] = useState<{
    amount?: string;
    date?: string;
    advanceCycle?: string;
    file?: string;
    duplicate?: string;
  }>({});

  const targetCycle = /^\d{4}-\d{2}/.test(date) ? date.slice(0, 7) : effectiveRefDate.slice(0, 7);

  const resolveUnitGstConfig = (target: Unit | undefined) => {
    const unitTenant = target?.tenantId
      ? tenants.find((t) => t.id === target.tenantId)
      : undefined;
    const rate: GstRateOption =
      unitTenant?.gstRate !== undefined
        ? normalizeGstRate(unitTenant.gstRate)
        : normalizeGstRate(defaultGstRate);
    const calcMode: GstCalculationMode = normalizeGstCalculationMode(unitTenant?.gstMode);
    return { rate, calcMode, unitTenant };
  };

  const applyAdvanceDefaults = (target: Unit | undefined, monthsCount: number) => {
    if (!target) {
      setRentAmount(0);
      setUtilityAmount(0);
      return;
    }
    const { rate, calcMode } = resolveUnitGstConfig(target);
    const safeMonths = Math.max(1, Math.min(12, Math.round(monthsCount)));
    const monthlyBase = Math.max(0, target.monthlyRent) + Math.max(0, target.monthlyMaintenance || 0);
    const totalBase = monthlyBase * safeMonths;
    setUtilityAmount(0);
    if (calcMode === 'inclusive' && rate > 0) {
      setRentAmount(calculateGstBreakdown(totalBase, rate, 'exclusive').totalWithGst);
    } else {
      setRentAmount(totalBase);
    }
  };

  const applyDefaultsForUnit = (target: Unit | undefined, cycleIso = targetCycle) => {
    if (!target) {
      setSelectedUnitId('');
      setRentAmount(0);
      setUtilityAmount(0);
      setGstRate(normalizeGstRate(defaultGstRate));
      setGstMode('exclusive');
      return;
    }
    setSelectedUnitId(target.id);
    const { rate, calcMode, unitTenant } = resolveUnitGstConfig(target);
    setGstRate(rate);
    setGstMode(calcMode);

    const obl = findUnitObligation(target.id, cycleIso);
    let baseRent = 0;
    let baseUtil = 0;
    if (obl && obl.balance > 0) {
      baseUtil = Math.min(target.utilityPending, obl.balance);
      baseRent = Math.max(0, obl.balance - baseUtil);
    } else {
      const proratedRent = calculateProratedRentForMoveIn({
        monthlyRentRupees: target.monthlyRent,
        billingCycle: cycleIso,
        leaseStartIso: unitTenant?.leaseStart,
      }).effectiveRentRupees;
      baseRent = proratedRent + (target.monthlyMaintenance || 0);
      baseUtil = target.utilityPending;
    }

    if (calcMode === 'inclusive' && rate > 0) {
      const grossUtil = calculateGstBreakdown(baseUtil, rate, 'exclusive').totalWithGst;
      const grossTotal = calculateGstBreakdown(baseRent + baseUtil, rate, 'exclusive').totalWithGst;
      setRentAmount(Math.max(0, grossTotal - grossUtil));
      setUtilityAmount(grossUtil);
    } else {
      setRentAmount(baseRent);
      setUtilityAmount(baseUtil);
    }
  };

  // Guard initialization per open session so background Firestore sync never wipes user input
  const initSessionRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isOpen) {
      initSessionRef.current = null;
      return;
    }
    const key = `${initialUnit?.id ?? 'default'}|${initialMode}|${effectiveRefDate}`;
    if (initSessionRef.current === key) return;
    initSessionRef.current = key;

    const todayCycle = effectiveRefDate.slice(0, 7);
    const target =
      initialUnit ??
      occupiedUnits.find((u) => u.status === 'overdue' || u.status === 'due_soon') ??
      occupiedUnits[0];
    setDate(effectiveRefDate);
    setPaymentMode(initialMode);
    const defaultStart = computeDefaultAdvanceStartCycle(target?.id, todayCycle);
    setAdvanceStartCycle(defaultStart);
    setAdvanceMonthsCount(1);
    applyDefaultsForUnit(target, todayCycle);
    if (initialMode === 'advance') {
      applyAdvanceDefaults(target, 1);
    }
    setMode('UPI');
    setReferenceId('');
    setNotes('');
    setSubmissionId(makeSubmissionId());
    setDuplicateAcknowledged(false);
    setReceiptFile(null);
    setIsSubmitting(false);
    setRecordedReceipt(null);
    setCopiedReceiptText(false);
    setErrors({});
  }, [isOpen, initialUnit, initialMode, occupiedUnits, effectiveRefDate, defaultGstRate]);

  const handleUnitChange = (newId: string) => {
    const u = units.find((item) => item.id === newId);
    applyDefaultsForUnit(u);
    if (paymentMode === 'advance') {
      setAdvanceStartCycle(computeDefaultAdvanceStartCycle(u?.id, effectiveRefDate.slice(0, 7)));
      applyAdvanceDefaults(u, advanceMonthsCount);
    }
    setDuplicateAcknowledged(false);
    setErrors({});
  };

  const handlePaymentModeChange = (nextMode: 'regular' | 'advance') => {
    if (nextMode === paymentMode) return;
    setPaymentMode(nextMode);
    setDuplicateAcknowledged(false);
    setErrors({});
    if (nextMode === 'advance') {
      const nextStart = computeDefaultAdvanceStartCycle(
        selectedUnit?.id,
        effectiveRefDate.slice(0, 7)
      );
      setAdvanceStartCycle(nextStart);
      setAdvanceMonthsCount(1);
      applyAdvanceDefaults(selectedUnit, 1);
    } else {
      applyDefaultsForUnit(selectedUnit, targetCycle);
    }
  };

  const handleAdvanceMonthsChange = (nextMonths: number) => {
    const clamped = Math.max(1, Math.min(12, Math.round(nextMonths)));
    setAdvanceMonthsCount(clamped);
    applyAdvanceDefaults(selectedUnit, clamped);
    setDuplicateAcknowledged(false);
    setErrors((prev) => ({ ...prev, amount: undefined }));
  };

  const selectedUnit = units.find((u) => u.id === selectedUnitId);
  const tenant = selectedUnit?.tenantId
    ? tenants.find((t) => t.id === selectedUnit.tenantId)
    : undefined;
  const activeObligation = selectedUnit
    ? findUnitObligation(selectedUnit.id, targetCycle)
    : undefined;

  const isAdvanceMode = paymentMode === 'advance';
  const effectiveUtilityAmount = isAdvanceMode ? 0 : Math.max(0, utilityAmount);
  const totalPaymentAmount = Math.max(0, rentAmount) + effectiveUtilityAmount;
  const paymentSplit = useMemo(
    () =>
      splitTaxablePaymentComponents({
        rentInput: rentAmount,
        utilityInput: effectiveUtilityAmount,
        gstRate,
        gstMode,
      }),
    [rentAmount, effectiveUtilityAmount, gstRate, gstMode]
  );
  const gstBreakdown = paymentSplit.breakdown;

  const advanceSchedule = useMemo(() => {
    if (!isAdvanceMode) return [];
    const safeStart = /^\d{4}-\d{2}$/.test(advanceStartCycle)
      ? advanceStartCycle
      : shiftBillingCycle(effectiveRefDate.slice(0, 7), 1);
    return buildAdvanceRentSchedule({
      startCycleIso: safeStart,
      monthsCount: advanceMonthsCount,
      totalEnteredAmount: gstBreakdown.totalWithGst,
    });
  }, [isAdvanceMode, advanceStartCycle, advanceMonthsCount, gstBreakdown.totalWithGst, effectiveRefDate]);

  const obligationDue = activeObligation
    ? activeObligation.amountDue
    : selectedUnit
      ? getExpectedWithoutDeposit(selectedUnit, targetCycle)
      : 0;
  const previouslyReceived = activeObligation ? activeObligation.amountReceived : 0;
  const currentBalance = activeObligation
    ? activeObligation.balance
    : selectedUnit?.status === 'paid'
      ? 0
      : obligationDue;
  const projectedReceived = previouslyReceived + gstBreakdown.baseAmountWithoutGst;
  const projectedBalance = Math.max(0, obligationDue - projectedReceived);
  const projectedOverpayment = Math.max(0, projectedReceived - obligationDue);

  const duplicateCheck = useMemo(() => {
    if (!selectedUnitId || totalPaymentAmount <= 0) {
      return { kind: 'none' as const, shouldBlock: false };
    }
    return detectDuplicateOrLikelyDuplicatePayment({
      submissionId,
      unitId: selectedUnitId,
      obligationId: activeObligation?.id,
      amountRupees: gstBreakdown.totalWithGst,
      mode,
      paidOnDate: date,
      referenceId,
      existingEntries,
    });
  }, [
    submissionId,
    selectedUnitId,
    activeObligation?.id,
    totalPaymentAmount,
    gstBreakdown.totalWithGst,
    mode,
    date,
    referenceId,
    existingEntries,
  ]);

  const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    if (!file) {
      setReceiptFile(null);
      setErrors((prev) => ({ ...prev, file: undefined }));
      return;
    }
    if (!ALLOWED_RECEIPT_MIMES.has(file.type)) {
      setReceiptFile(null);
      setErrors((prev) => ({
        ...prev,
        file: 'Unsupported file type. Upload a PDF, JPEG, PNG, or WEBP receipt.',
      }));
      return;
    }
    if (file.size <= 0 || file.size > MAX_RECEIPT_BYTES) {
      setReceiptFile(null);
      setErrors((prev) => ({
        ...prev,
        file: 'Receipt file must be greater than 0 bytes and at most 15 MiB.',
      }));
      return;
    }
    setReceiptFile(file);
    setErrors((prev) => ({ ...prev, file: undefined }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    const nextErrors: typeof errors = {};
    if (totalPaymentAmount <= 0) {
      nextErrors.amount = 'Total payment amount must be greater than ₹0.';
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      nextErrors.date = 'Select a valid payment date.';
    }
    if (isAdvanceMode && !/^\d{4}-\d{2}$/.test(advanceStartCycle)) {
      nextErrors.advanceCycle = 'Select a valid starting billing month.';
    }
    if (duplicateCheck.shouldBlock) {
      nextErrors.duplicate = duplicateCheck.reason;
    } else if (duplicateCheck.kind !== 'none' && !duplicateAcknowledged) {
      nextErrors.duplicate = 'Acknowledge the duplicate warning below before continuing.';
    }

    setErrors((prev) => ({ ...prev, ...nextErrors }));
    if (!selectedUnitId || Object.keys(nextErrors).length > 0 || errors.file) return;

    setIsSubmitting(true);
    try {
      const savedEntry = await onSubmit({
        unitId: selectedUnitId,
        obligationId: isAdvanceMode ? undefined : activeObligation?.id,
        rentAmount: Math.max(0, rentAmount),
        utilityAmount: effectiveUtilityAmount,
        gstRate,
        gstMode,
        mode,
        referenceId: referenceId.trim(),
        notes: notes.trim(),
        date,
        submissionId,
        receiptFile: receiptFile ?? undefined,
        isAdvanceRent: isAdvanceMode,
        advanceStartCycle: isAdvanceMode ? advanceStartCycle : undefined,
        advanceMonthsCount: isAdvanceMode ? advanceMonthsCount : undefined,
      });
      setSubmissionId(makeSubmissionId());
      if (savedEntry) {
        const matchedProp = properties.find((p) => p.id === (selectedUnit?.propertyId ?? savedEntry.propertyId));
        setRecordedReceipt({
          entry: savedEntry,
          unit: selectedUnit,
          property: matchedProp,
          tenant,
        });
      } else {
        onClose();
      }
    } catch {
      // Parent displays error toast; keep sheet open for user correction
    } finally {
      setIsSubmitting(false);
    }
  };

  const requiresManualVerificationDisclosure =
    mode === 'UPI' || mode === 'Bank Transfer';

  if (recordedReceipt) {
    const waReceiptText = buildWhatsAppRentReceiptDraft({
      entry: recordedReceipt.entry,
      unit: recordedReceipt.unit,
      property: recordedReceipt.property,
      tenantName: recordedReceipt.tenant?.name,
      landlordProfile,
    });
    const preferredPhone = resolvePreferredTenantWhatsAppPhone(recordedReceipt.tenant);
    const waReceiptUrl = buildWhatsAppShareUrl(preferredPhone, waReceiptText);

    return (
      <BottomSheet
        isOpen={isOpen}
        onClose={onClose}
        title="Payment Recorded"
        subtitle={`${recordedReceipt.entry.tenantName} · ${recordedReceipt.unit?.unitCode ?? 'Unit'}`}
        footer={
          <div className="space-y-2.5">
            <a
              href={waReceiptUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-[8px] bg-[#059669] px-4 text-[14px] font-semibold text-white hover:bg-[#047857] transition-colors"
            >
              <MessageSquare className="h-4 w-4" />
              <span>Send Rent Receipt on WhatsApp</span>
            </a>
            <div className="flex items-center gap-2.5">
              {onOpenReceipt && (
                <button
                  type="button"
                  onClick={() => {
                    const target = recordedReceipt.entry;
                    onClose();
                    onOpenReceipt(target);
                  }}
                  className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[13px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] transition-colors"
                >
                  <FileText className="h-4 w-4 text-[#475569]" />
                  <span>PDF Receipt</span>
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="inline-flex h-11 flex-1 items-center justify-center rounded-[8px] border border-[#E2E8F0] bg-[#F8F9FB] px-3 text-[13px] font-semibold text-[#0F172A] hover:bg-[#F1F4F8] transition-colors"
              >
                Done
              </button>
            </div>
          </div>
        }
      >
        <div className="space-y-4">
          <div className="rounded-[12px] border border-[#A7F3D0] bg-[#ECFDF5] p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#059669] text-white">
                <Check className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[#065F46]">
                  {recordedReceipt.entry.entryType}
                </div>
                <div className="text-[20px] font-bold text-[#0F172A] tabular-nums">
                  {formatINR(recordedReceipt.entry.totalAmount)}
                </div>
              </div>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2 border-t border-[#A7F3D0] pt-3 text-[12px] text-[#065F46]">
              <div>
                <div className="text-[10.5px] opacity-80">Billing Cycle</div>
                <div className="font-semibold text-[#0F172A]">{recordedReceipt.entry.billingCycle}</div>
              </div>
              <div>
                <div className="text-[10.5px] opacity-80">Payment Mode</div>
                <div className="font-semibold text-[#0F172A]">{recordedReceipt.entry.mode}</div>
              </div>
              <div>
                <div className="text-[10.5px] opacity-80">Date</div>
                <div className="font-semibold text-[#0F172A] tabular-nums">
                  {formatIndianDate(recordedReceipt.entry.date)}
                </div>
              </div>
              <div>
                <div className="text-[10.5px] opacity-80">Reference</div>
                <div className="font-semibold text-[#0F172A] truncate">
                  {recordedReceipt.entry.referenceId || 'Logged'}
                </div>
              </div>
            </div>
          </div>

          <div className="rounded-[12px] border border-[#E2E8F0] bg-[#F8F9FB] p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-[#0F172A]">
                WhatsApp Receipt Preview
              </span>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(waReceiptText);
                    setCopiedReceiptText(true);
                    setTimeout(() => setCopiedReceiptText(false), 2000);
                  } catch {
                    // ignore clipboard fallback
                  }
                }}
                className="inline-flex h-7 items-center gap-1 rounded-[6px] border border-[#E2E8F0] bg-white px-2 text-[11px] font-semibold text-[#475569] hover:text-[#0F172A]"
              >
                {copiedReceiptText ? (
                  <>
                    <Check className="h-3 w-3 text-[#059669]" />
                    <span className="text-[#059669]">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3 w-3" />
                    <span>Copy Text</span>
                  </>
                )}
              </button>
            </div>
            <pre className="whitespace-pre-wrap break-words font-sans text-[12px] leading-5 text-[#334155]">
              {waReceiptText}
            </pre>
          </div>
        </div>
      </BottomSheet>
    );
  }

  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title={isAdvanceMode ? 'Accept Advance Rent' : 'Record Rent Payment'}
      subtitle={
        tenant
          ? `${tenant.name} · ${selectedUnit?.unitCode}`
          : isAdvanceMode
            ? 'Collect upcoming billing months in advance'
            : 'Log full, partial, or multi-tranche receipt'
      }
      footer={
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onClose}
            className="h-12 flex-1 rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] transition-colors"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="record-payment-form"
            disabled={isSubmitting || !selectedUnitId || duplicateCheck.shouldBlock}
            className="h-12 flex-1 rounded-[8px] bg-[#1D4ED8] px-4 text-[14px] font-semibold text-white hover:bg-[#1E40AF] disabled:bg-[#F1F4F8] disabled:text-[#94A3B8] transition-colors"
          >
            {isSubmitting
              ? 'Saving...'
              : isAdvanceMode
                ? `Accept Advance ${formatINR(gstBreakdown.totalWithGst)}`
                : `Record ${formatINR(gstBreakdown.totalWithGst)}`}
          </button>
        </div>
      }
    >
      <form id="record-payment-form" onSubmit={handleSubmit} noValidate className="space-y-4">
        {occupiedUnits.length === 0 && (
          <div className="rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] p-3 text-[12px] text-[#92400E]">
            <strong>No occupied units available.</strong> Onboard a tenant to a rental unit first before recording rent payments.
          </div>
        )}

        {/* Payment Type Switcher: Regular Rent vs Advance Rent */}
        <div className="grid grid-cols-2 gap-1 rounded-[10px] bg-[#F1F4F8] p-1">
          <button
            type="button"
            onClick={() => handlePaymentModeChange('regular')}
            className={`min-h-[38px] rounded-[7px] px-3 text-[12.5px] font-semibold transition-colors ${
              !isAdvanceMode
                ? 'bg-white text-[#0F172A] elevation-tier-1'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            Regular Rent
          </button>
          <button
            type="button"
            onClick={() => handlePaymentModeChange('advance')}
            className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-[7px] px-3 text-[12.5px] font-semibold transition-colors ${
              isAdvanceMode
                ? 'bg-white text-[#3730A3] elevation-tier-1'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            <CalendarClock className="h-3.5 w-3.5" />
            <span>Advance Rent</span>
          </button>
        </div>
        <div>
          <label htmlFor="pay-unit" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Unit &amp; Tenant
          </label>
          <select
            id="pay-unit"
            value={selectedUnitId}
            disabled={occupiedUnits.length === 0}
            onChange={(e) => handleUnitChange(e.target.value)}
            className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] font-medium text-[#0F172A] disabled:bg-[#F8F9FB] disabled:text-[#94A3B8]"
          >
            {occupiedUnits.length === 0 ? (
              <option value="">No occupied units</option>
            ) : (
              occupiedUnits.map((u) => {
                const t = tenants.find((ten) => ten.id === u.tenantId);
                const obl = findUnitObligation(u.id, targetCycle);
                const bal = obl ? obl.balance : getExpectedWithoutDeposit(u, targetCycle);
                return (
                  <option key={u.id} value={u.id}>
                    {u.unitCode} — {t?.name ?? 'Tenant'} ({bal === 0 ? 'Settled' : `Bal ${formatINR(bal)}`})
                  </option>
                );
              })
            )}
          </select>
        </div>

        {/* Obligation Snapshot (Regular Rent) OR Advance Rent Period Selector */}
        {selectedUnit && !isAdvanceMode && (
          <div className="rounded-[12px] border border-[#E2E8F0] bg-[#F8F9FB] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-[12px] font-semibold text-[#0F172A]">
                Obligation · Due {formatIndianDate(activeObligation?.dueDate ?? resolveCycleDueDate(targetCycle, selectedUnit.dueDayOfMonth))}
              </div>
              <StatusBadge
                status={activeObligation?.uiStatus ?? selectedUnit.status}
                dueInDays={selectedUnit.dueInDays}
                overdueDays={selectedUnit.overdueDays}
              />
            </div>

            <div className="grid grid-cols-3 gap-2 text-[12px]">
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">Due</div>
                <div className="font-bold text-[#0F172A] tabular-nums">{formatINR(obligationDue)}</div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">Received</div>
                <div className="font-bold text-[#059669] tabular-nums">{formatINR(previouslyReceived)}</div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">Balance</div>
                <div className="font-bold text-[#DC2626] tabular-nums">{formatINR(currentBalance)}</div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-[#E2E8F0] pt-2.5 text-[11px] text-[#475569]">
              <span>
                Cycle: <strong className="text-[#0F172A]">{formatBillingCycleLabel(activeObligation?.billingCycle ?? targetCycle)}</strong>
              </span>
              {currentBalance > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    const utilBal = Math.min(selectedUnit.utilityPending, currentBalance);
                    const rentBal = Math.max(0, currentBalance - utilBal);
                    if (gstMode === 'inclusive' && gstRate > 0) {
                      const grossUtil = calculateGstBreakdown(utilBal, gstRate, 'exclusive').totalWithGst;
                      const grossTotal = calculateGstBreakdown(currentBalance, gstRate, 'exclusive').totalWithGst;
                      setRentAmount(Math.max(0, grossTotal - grossUtil));
                      setUtilityAmount(grossUtil);
                    } else {
                      setRentAmount(rentBal);
                      setUtilityAmount(utilBal);
                    }
                    setDuplicateAcknowledged(false);
                    setErrors((prev) => ({ ...prev, amount: undefined }));
                  }}
                  className="inline-flex h-7 items-center gap-1 rounded-[6px] border border-[#BFDBFE] bg-[#EFF6FF] px-2.5 text-[11px] font-semibold text-[#1D4ED8] hover:bg-[#DBEAFE] transition-colors"
                >
                  <CheckCircle2 className="h-3 w-3" />
                  <span>
                    Fill Full Balance (
                    {formatINR(
                      gstMode === 'inclusive' && gstRate > 0
                        ? calculateGstBreakdown(currentBalance, gstRate, 'exclusive').totalWithGst
                        : currentBalance
                    )}
                    )
                  </span>
                </button>
              )}
            </div>
          </div>
        )}

        {selectedUnit && isAdvanceMode && (
          <div className="rounded-[12px] border border-[#C7D2FE] bg-[#EEF2FF]/70 p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#312E81]">
                <CalendarClock className="h-4 w-4 text-[#4338CA]" />
                <span>Advance Rent Period</span>
              </div>
              <span className="text-[11px] font-semibold text-[#4338CA] tabular-nums">
                {formatINR(selectedUnit.monthlyRent + (selectedUnit.monthlyMaintenance || 0))}/mo
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label
                  htmlFor="adv-start-month"
                  className="mb-1 block text-[11.5px] font-semibold text-[#312E81]"
                >
                  Starting Month
                </label>
                <input
                  id="adv-start-month"
                  type="month"
                  value={advanceStartCycle}
                  onChange={(e) => {
                    setAdvanceStartCycle(e.target.value);
                    setErrors((prev) => ({ ...prev, advanceCycle: undefined }));
                  }}
                  className="asset-input-field h-10 w-full rounded-[8px] border border-[#C7D2FE] bg-white px-3 text-[13px] font-semibold text-[#0F172A] tabular-nums"
                />
                <FieldError error={errors.advanceCycle} />
              </div>

              <div>
                <label
                  htmlFor="adv-months-count"
                  className="mb-1 block text-[11.5px] font-semibold text-[#312E81]"
                >
                  Months Covered
                </label>
                <select
                  id="adv-months-count"
                  value={advanceMonthsCount}
                  onChange={(e) => handleAdvanceMonthsChange(Number(e.target.value))}
                  className="asset-input-field h-10 w-full rounded-[8px] border border-[#C7D2FE] bg-white px-3 text-[13px] font-semibold text-[#0F172A]"
                >
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((m) => (
                    <option key={m} value={m}>
                      {m} {m === 1 ? 'Month' : 'Months'}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {[1, 2, 3, 6].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => handleAdvanceMonthsChange(preset)}
                  className={`h-7 rounded-[6px] border px-2.5 text-[11px] font-semibold transition-colors ${
                    advanceMonthsCount === preset
                      ? 'border-[#4338CA] bg-[#4338CA] text-white'
                      : 'border-[#C7D2FE] bg-white text-[#3730A3] hover:bg-[#E0E7FF]'
                  }`}
                >
                  {preset} {preset === 1 ? 'Mo' : 'Mos'}
                </button>
              ))}
            </div>

            {advanceSchedule.length > 0 && (
              <div className="border-t border-[#C7D2FE] pt-2.5">
                <div className="text-[10.5px] font-semibold uppercase tracking-wide text-[#4338CA]">
                  Months Settled in Advance
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {advanceSchedule.map((slot) => (
                    <span
                      key={slot.billingCycle}
                      className="inline-flex items-center gap-1 rounded-[6px] border border-[#C7D2FE] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#312E81] tabular-nums"
                    >
                      <span>{slot.billingCycleLabel}</span>
                      <span className="text-[#4338CA]">· {formatINR(slot.enteredAmount)}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {isAdvanceMode ? (
          <div>
            <IndianCurrencyInput
              id="pay-rent"
              label={
                gstRate > 0 && gstMode === 'inclusive'
                  ? `Total Advance Rent (${advanceMonthsCount} ${advanceMonthsCount === 1 ? 'Mo' : 'Mos'}, Incl. GST)`
                  : `Total Advance Rent (${advanceMonthsCount} ${advanceMonthsCount === 1 ? 'Mo' : 'Mos'}, Excl. GST)`
              }
              value={rentAmount}
              onChange={(val) => {
                setRentAmount(val);
                setDuplicateAcknowledged(false);
                if (val > 0) setErrors((prev) => ({ ...prev, amount: undefined }));
              }}
              required
            />
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <IndianCurrencyInput
              id="pay-rent"
              label={gstRate > 0 && gstMode === 'inclusive' ? 'Rent (Incl. GST)' : 'Rent (Excl. GST)'}
              value={rentAmount}
              onChange={(val) => {
                setRentAmount(val);
                setDuplicateAcknowledged(false);
                if (val + utilityAmount > 0) setErrors((prev) => ({ ...prev, amount: undefined }));
              }}
              required
            />
            <IndianCurrencyInput
              id="pay-utility"
              label={gstRate > 0 && gstMode === 'inclusive' ? 'Utility (Incl. GST)' : 'Utility (Excl. GST)'}
              value={utilityAmount}
              onChange={(val) => {
                setUtilityAmount(val);
                setDuplicateAcknowledged(false);
                if (rentAmount + val > 0) setErrors((prev) => ({ ...prev, amount: undefined }));
              }}
            />
          </div>
        )}
        <FieldError error={errors.amount} />

        {/* GST Rate Dropdown, Inclusive/Exclusive Mode & Live Breakdown */}
        <div className="space-y-2.5">
          <div>
            <label htmlFor="pay-gst-rate" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
              GST Applicable
            </label>
            <select
              id="pay-gst-rate"
              value={gstRate}
              onChange={(e) => {
                setGstRate(normalizeGstRate(e.target.value));
                setDuplicateAcknowledged(false);
              }}
              className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] font-medium text-[#0F172A]"
            >
              {GST_DROPDOWN_OPTIONS.map((opt) => (
                <option key={opt.rate} value={opt.rate}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {gstRate > 0 && (
            <div>
              <label className="mb-1.5 block text-[12px] font-semibold text-[#0F172A]">
                Amount Calculation Mode
              </label>
              <div className="grid grid-cols-2 gap-2">
                {GST_CALCULATION_MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => {
                      setGstMode(opt.value);
                      setDuplicateAcknowledged(false);
                    }}
                    className={`rounded-[8px] border px-3 py-2 text-left transition-colors ${
                      gstMode === opt.value
                        ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]'
                        : 'border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F8F9FB]'
                    }`}
                  >
                    <div className="text-[12.5px] font-semibold">{opt.label}</div>
                    <div className="text-[10.5px] opacity-80">{opt.hint}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {totalPaymentAmount > 0 && (
            <div className="rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FB] p-3 text-[12px] tabular-nums space-y-2">
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                    Without GST
                  </div>
                  <div className="mt-0.5 font-bold text-[#0F172A]">
                    {formatINR(gstBreakdown.baseAmountWithoutGst)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                    GST ({gstBreakdown.gstRate}%)
                  </div>
                  <div className="mt-0.5 font-bold text-[#1D4ED8]">
                    {formatINR(gstBreakdown.gstAmount)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                    With GST Total
                  </div>
                  <div className="mt-0.5 font-bold text-[#059669]">
                    {formatINR(gstBreakdown.totalWithGst)}
                  </div>
                </div>
              </div>
              {gstBreakdown.gstApplicable && (
                <div className="border-t border-[#E2E8F0] pt-1.5 text-[11px] text-[#64748B]">
                  CGST ({gstBreakdown.gstRate / 2}%): {formatINR(gstBreakdown.cgstAmount)} · SGST ({gstBreakdown.gstRate / 2}%): {formatINR(gstBreakdown.sgstAmount)}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Live Partial / Paid / Overpayment Projection (Regular Rent only) */}
        {!isAdvanceMode && totalPaymentAmount > 0 && (
          <div
            className={`rounded-[10px] border px-3 py-2 text-[12px] leading-5 tabular-nums ${
              projectedOverpayment > 0
                ? 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]'
                : projectedBalance === 0
                  ? 'border-[#A7F3D0] bg-[#ECFDF5] text-[#065F46]'
                  : 'border-[#BFDBFE] bg-[#EFF6FF] text-[#1E3A8A]'
            }`}
          >
            {projectedOverpayment > 0 ? (
              <span>
                <strong>Overpayment credit +{formatINR(projectedOverpayment)}:</strong> Obligation marks <strong>Paid</strong> and excess is tracked as overpayment credit.
              </span>
            ) : projectedBalance === 0 ? (
              <span>
                <strong>Full settlement:</strong> Total received meets amount due ({formatINR(obligationDue)}). Obligation will mark <strong>Paid</strong>.
              </span>
            ) : (
              <span>
                <strong>Partial payment:</strong> Remaining balance of <strong>{formatINR(projectedBalance)}</strong> stays open until fully settled.
              </span>
            )}
          </div>
        )}

        <div>
          <span className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Payment Method
          </span>
          <div className="grid grid-cols-4 gap-1.5">
            {BRD_PAYMENT_MODES.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setMode(m);
                  setDuplicateAcknowledged(false);
                }}
                className={`h-11 rounded-[8px] border px-1.5 text-[12px] font-semibold transition-colors whitespace-nowrap ${
                  mode === m
                    ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]'
                    : 'border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F8F9FB]'
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          {requiresManualVerificationDisclosure && (
            <div className="mt-2 flex items-start gap-2 rounded-[8px] border border-[#E2E8F0] bg-[#F8F9FB] px-3 py-2 text-[11px] leading-4 text-[#475569]">
              <Info className="h-3.5 w-3.5 shrink-0 text-[#1D4ED8] mt-0.5" />
              <span>
                Add the {mode} UTR or reference number below if you want it printed on the HRA rent receipt.
              </span>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3">
          <div>
            <label htmlFor="pay-utr" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
              Reference / UTR <span className="font-normal text-[#64748B]">(Optional)</span>
            </label>
            <input
              id="pay-utr"
              type="text"
              maxLength={80}
              value={referenceId}
              onChange={(e) => {
                setReferenceId(e.target.value);
                setDuplicateAcknowledged(false);
              }}
              placeholder="e.g. UPI/631904821509 or IMPS ref"
              className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A] tabular-nums"
            />
          </div>

          <div>
            <label htmlFor="pay-date" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
              Payment Date
            </label>
            <input
              id="pay-date"
              type="date"
              value={date}
              onChange={(e) => {
                const nextDate = e.target.value;
                const prevCycle = date.slice(0, 7);
                const nextCycle = /^\d{4}-\d{2}/.test(nextDate) ? nextDate.slice(0, 7) : prevCycle;
                setDate(nextDate);
                setDuplicateAcknowledged(false);
                if (!isAdvanceMode && nextCycle !== prevCycle && selectedUnit) {
                  applyDefaultsForUnit(selectedUnit, nextCycle);
                }
              }}
              className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A] tabular-nums"
            />
            <FieldError error={errors.date} />
          </div>

          <div>
            <label htmlFor="pay-notes" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
              Notes <span className="font-normal text-[#64748B]">(Optional)</span>
            </label>
            <input
              id="pay-notes"
              type="text"
              maxLength={500}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Tranche 1 via Google Pay, balance next week"
              className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A]"
            />
          </div>

          {/* Optional Private Receipt Upload */}
          <div>
            <label className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
              Receipt Attachment <span className="font-normal text-[#64748B]">(Optional · Private Storage)</span>
            </label>
            {receiptFile ? (
              <div className="flex items-center justify-between gap-2 rounded-[8px] border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-2.5 text-[12px] text-[#065F46]">
                <div className="flex items-center gap-2 min-w-0">
                  <Paperclip className="h-4 w-4 shrink-0" />
                  <span className="truncate font-semibold">{receiptFile.name}</span>
                  <span className="shrink-0 text-[11px] tabular-nums">
                    ({Math.max(1, Math.round(receiptFile.size / 1024))} KB)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setReceiptFile(null)}
                  aria-label="Remove receipt attachment"
                  className="rounded p-1 hover:bg-[#D1FAE5]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <label
                htmlFor="pay-receipt-file"
                className="flex min-h-[48px] cursor-pointer items-center justify-center gap-2 rounded-[8px] border border-dashed border-[#CBD5E1] bg-[#F8F9FB] px-3 py-2 text-[12px] font-semibold text-[#475569] hover:border-[#1D4ED8] hover:text-[#1D4ED8] transition-colors"
              >
                <UploadCloud className="h-4 w-4" />
                <span>Attach UPI screenshot or PDF receipt (max 15 MiB)</span>
                <input
                  id="pay-receipt-file"
                  type="file"
                  accept="application/pdf,image/jpeg,image/png,image/webp"
                  onChange={handleFilePick}
                  className="sr-only"
                />
              </label>
            )}
            <FieldError error={errors.file} />
          </div>
        </div>

        {/* Duplicate / Likely Duplicate Protection */}
        {duplicateCheck.kind !== 'none' && (
          <div
            className={`rounded-[10px] border p-3 text-[12px] space-y-2 ${
              duplicateCheck.shouldBlock
                ? 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]'
                : 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]'
            }`}
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold">
                  {duplicateCheck.shouldBlock
                    ? 'Duplicate Submission Blocked'
                    : duplicateCheck.kind === 'duplicate_reference'
                      ? 'Duplicate Reference Detected'
                      : 'Likely Duplicate Payment Detected'}
                </div>
                <p className="mt-0.5 leading-4">{duplicateCheck.reason}</p>
              </div>
            </div>
            {!duplicateCheck.shouldBlock && (
              <label className="flex items-center gap-2 pt-1 font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={duplicateAcknowledged}
                  onChange={(e) => {
                    setDuplicateAcknowledged(e.target.checked);
                    if (e.target.checked) {
                      setErrors((prev) => ({ ...prev, duplicate: undefined }));
                    }
                  }}
                  className="h-4 w-4 rounded border-[#D97706] text-[#1D4ED8]"
                />
                <span>Record this as a separate payment entry anyway</span>
              </label>
            )}
          </div>
        )}
        <FieldError error={errors.duplicate} />
      </form>
    </BottomSheet>
  );
};

/* ============================================================================
 * 2. WHATSAPP REMINDER SHEET
 * ========================================================================== */
interface WhatsAppReminderSheetProps {
  isOpen: boolean;
  onClose: () => void;
  unit: Unit | null;
  tenant: Tenant | null;
  property?: Property | null;
  obligation?: RentObligation | null;
  recentLogs?: ReminderLogEntry[];
  landlordProfile?: LandlordProfile;
  onMarkUserReported: (payload: {
    unit: Unit;
    tenant: Tenant;
    selectedPhoneE164: string;
    contactLabel: string;
    message: string;
  }) => Promise<void> | void;
}

export const WhatsAppReminderSheet: React.FC<WhatsAppReminderSheetProps> = ({
  isOpen,
  onClose,
  unit,
  tenant,
  property = null,
  obligation = null,
  recentLogs = [],
  landlordProfile = DEFAULT_LANDLORD_PROFILE,
  onMarkUserReported,
}) => {
  const contactOptions = useMemo<TenantContactNumber[]>(() => {
    if (!tenant) return [];
    if (tenant.contactNumbers && tenant.contactNumbers.length > 0) {
      return tenant.contactNumbers;
    }
    const intl = formatInternationalPhoneForWaMe(tenant.phone) ?? `91${tenant.phone}`;
    return [
      {
        id: `cnt_${tenant.id}_fallback`,
        label: 'Primary',
        phoneE164: `+${intl}`,
        isPrimary: true,
      },
    ];
  }, [tenant]);

  const [selectedContactId, setSelectedContactId] = useState<string>('');
  const [message, setMessage] = useState('');
  const [copied, setCopied] = useState(false);
  const [copiedUpiLink, setCopiedUpiLink] = useState(false);
  const [openedWhatsApp, setOpenedWhatsApp] = useState(false);
  const [isSavingLog, setIsSavingLog] = useState(false);

  const selectedContact =
    contactOptions.find((c) => c.id === selectedContactId) ?? contactOptions[0] ?? null;

  const currentCycle = getTodayIstIso().slice(0, 7);
  const reminderBalanceRupees = obligation
    ? obligation.balance
    : unit
      ? unit.status === 'paid'
        ? 0
        : unit.monthlyRent + unit.utilityPending
      : 0;
  const reminderCycleLabel = obligation
    ? formatBillingCycleLabel(obligation.billingCycle)
    : formatBillingCycleLabel(currentCycle);

  const upiPaymentLink = useMemo(() => {
    if (!unit) return null;
    return buildUpiPaymentLink({
      upiId: landlordProfile.upiId,
      payeeName: landlordProfile.name,
      amountRupees: reminderBalanceRupees,
      transactionNote: `Rent ${unit.unitCode} ${reminderCycleLabel}`,
    });
  }, [unit, landlordProfile.upiId, landlordProfile.name, reminderBalanceRupees, reminderCycleLabel]);

  useEffect(() => {
    if (!unit || !tenant || !isOpen) return;
    const defaultContact =
      contactOptions.find((c) => c.label === 'WhatsApp') ??
      contactOptions.find((c) => c.isPrimary) ??
      contactOptions[0];
    if (defaultContact) setSelectedContactId(defaultContact.id);

    const dueDateIso =
      obligation?.dueDate ?? resolveCycleDueDate(currentCycle, unit.dueDayOfMonth);

    setMessage(
      buildWhatsAppReminderDraft({
        tenantName: tenant.name,
        propertyName: property?.name ?? 'Property Estate',
        unitCode: unit.unitCode,
        unitTitle: unit.title,
        dueDateIso,
        balanceRupees: reminderBalanceRupees,
        billingCycleLabel: reminderCycleLabel,
        landlordName: landlordProfile.name,
        upiId: landlordProfile.upiId,
      })
    );
    setCopied(false);
    setCopiedUpiLink(false);
    setOpenedWhatsApp(false);
    setIsSavingLog(false);
  }, [
    unit,
    tenant,
    property,
    obligation,
    isOpen,
    landlordProfile,
    currentCycle,
    reminderBalanceRupees,
    reminderCycleLabel,
  ]);

  if (!unit || !tenant) return null;

  const waUrl = selectedContact
    ? buildWhatsAppClickToChatUrl(selectedContact.phoneE164, message)
    : null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleCopyUpiLink = async () => {
    if (!upiPaymentLink) return;
    try {
      await navigator.clipboard.writeText(upiPaymentLink);
      setCopiedUpiLink(true);
      setTimeout(() => setCopiedUpiLink(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleRecordUserReported = async () => {
    if (!selectedContact || isSavingLog) return;
    setIsSavingLog(true);
    try {
      await onMarkUserReported({
        unit,
        tenant,
        selectedPhoneE164: selectedContact.phoneE164,
        contactLabel: selectedContact.label,
        message,
      });
      onClose();
    } catch {
      // Error toast displayed by parent
    } finally {
      setIsSavingLog(false);
    }
  };

  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title="WhatsApp Rent Reminder"
      subtitle={`${tenant.name} · ${unit.unitCode}`}
      footer={
        <div className="space-y-2.5">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex h-11 items-center justify-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-3.5 text-[13px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] transition-colors"
            >
              {copied ? <Check className="h-4 w-4 text-[#059669]" /> : <Copy className="h-4 w-4 text-[#475569]" />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
            {waUrl ? (
              <a
                href={waUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setOpenedWhatsApp(true)}
                className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-[8px] bg-[#059669] px-4 text-[13px] font-semibold text-white hover:bg-[#047857] transition-colors"
              >
                <MessageSquare className="h-4 w-4" />
                <span>Open WhatsApp</span>
              </a>
            ) : (
              <span className="flex-1 text-center text-[12px] font-semibold text-[#DC2626]">
                Invalid phone number for wa.me
              </span>
            )}
          </div>

          <button
            type="button"
            disabled={isSavingLog}
            onClick={handleRecordUserReported}
            className={`inline-flex h-11 w-full items-center justify-center gap-2 rounded-[8px] border px-4 text-[13px] font-semibold transition-colors disabled:opacity-60 ${
              openedWhatsApp
                ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8] hover:bg-[#DBEAFE]'
                : 'border-[#E2E8F0] bg-[#F8F9FB] text-[#0F172A] hover:bg-[#F1F4F8]'
            }`}
          >
            <Check className="h-4 w-4" />
            <span>{isSavingLog ? 'Saving...' : 'Mark Sent (User-Reported)'}</span>
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Saved Number Selector */}
        <div>
          <span className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Select Saved Tenant Number
          </span>
          <div className="space-y-1.5">
            {contactOptions.map((c) => {
              const intlDigits = formatInternationalPhoneForWaMe(c.phoneE164);
              const isSelected = selectedContact?.id === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setSelectedContactId(c.id)}
                  className={`flex w-full items-center justify-between rounded-[10px] border px-3 py-2.5 text-left transition-colors ${
                    isSelected
                      ? 'border-[#1D4ED8] bg-[#EFF6FF]'
                      : 'border-[#E2E8F0] bg-white hover:bg-[#F8F9FB]'
                  }`}
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-semibold text-[#0F172A] tabular-nums">
                        {c.phoneE164.startsWith('+91')
                          ? `+91 ${formatIndianPhone(c.phoneE164.slice(3))}`
                          : c.phoneE164}
                      </span>
                      <span className="rounded-[5px] bg-[#F1F4F8] px-1.5 py-0.5 text-[10px] font-semibold text-[#475569]">
                        {c.label}
                      </span>
                    </div>
                    {intlDigits && (
                      <div className="mt-0.5 text-[11px] text-[#64748B] tabular-nums">
                        wa.me/{intlDigits}
                      </div>
                    )}
                  </div>
                  <div
                    className={`h-4 w-4 rounded-full border flex items-center justify-center ${
                      isSelected ? 'border-[#1D4ED8] bg-[#1D4ED8]' : 'border-[#CBD5E1]'
                    }`}
                  >
                    {isSelected && <div className="h-1.5 w-1.5 rounded-full bg-white" />}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Prefilled UPI Payment Link Card */}
        {upiPaymentLink ? (
          <div className="rounded-[12px] border border-[#BFDBFE] bg-[#EFF6FF] p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[12px] font-semibold text-[#1E3A8A]">
                  Prefilled UPI Payment Link Attached
                </div>
                <div className="mt-0.5 text-[11px] text-[#1D4ED8] truncate tabular-nums">
                  {landlordProfile.upiId} · {formatINR(reminderBalanceRupees)}
                </div>
              </div>
              <button
                type="button"
                onClick={handleCopyUpiLink}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-[7px] border border-[#93C5FD] bg-white px-2.5 text-[11.5px] font-semibold text-[#1D4ED8] hover:bg-[#DBEAFE] transition-colors"
              >
                {copiedUpiLink ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-[#059669]" />
                    <span className="text-[#059669]">Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy Link</span>
                  </>
                )}
              </button>
            </div>
            <div className="rounded-[7px] bg-white/80 px-2.5 py-1.5 font-mono text-[10.5px] text-[#334155] break-all select-all">
              {upiPaymentLink}
            </div>
          </div>
        ) : (
          <div className="flex items-start gap-2 rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] p-2.5 text-[11.5px] leading-4 text-[#92400E]">
            <Info className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            <span>
              Add your <strong>UPI ID</strong> in <strong>More → Landlord Profile</strong> to automatically include a one-tap UPI payment link in reminders.
            </span>
          </div>
        )}

        {/* Editable Prefilled Message */}
        <div>
          <label htmlFor="wa-msg" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Editable Reminder Draft
          </label>
          <textarea
            id="wa-msg"
            rows={9}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className="asset-input-field w-full rounded-[8px] border border-[#E2E8F0] bg-white p-3.5 text-[13px] leading-5 text-[#0F172A]"
          />
        </div>

        {/* Manual Send & No Delivery Claim Notice */}
        <div className="flex items-start gap-2 rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FB] p-3 text-[11px] leading-4 text-[#475569]">
          <Info className="h-3.5 w-3.5 shrink-0 text-[#1D4ED8] mt-0.5" />
          <span>
            Review and tap Send manually inside WhatsApp. Asset Track cannot verify WhatsApp delivery or read receipts; logged confirmations are labeled <strong>user-reported</strong>.
          </span>
        </div>

        {recentLogs.length > 0 && (
          <div className="border-t border-[#EDF2F7] pt-3 space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">
              Recent User-Reported Reminders
            </div>
            {recentLogs.slice(0, 3).map((log) => (
              <div
                key={log.id}
                className="flex items-center justify-between text-[12px] text-[#475569]"
              >
                <span className="truncate">
                  {log.contactLabel}: {log.selectedPhoneE164}
                </span>
                <span className="rounded-[5px] border border-[#E2E8F0] bg-[#F8F9FB] px-1.5 py-0.5 text-[10px] font-semibold text-[#475569] shrink-0">
                  User-Reported
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </BottomSheet>
  );
};

/* ============================================================================
 * 3. RENT RECEIPT (HRA) SHEET
 * ========================================================================== */
interface RentReceiptSheetProps {
  isOpen: boolean;
  onClose: () => void;
  entry: LedgerEntry | null;
  unit: Unit | null;
  property: Property | null;
  tenant: Tenant | null;
  landlordProfile?: LandlordProfile;
  onCopied: () => void;
  onPdfGenerated: (fileName: string) => void;
}

export const RentReceiptSheet: React.FC<RentReceiptSheetProps> = ({
  isOpen,
  onClose,
  entry,
  unit,
  property,
  tenant,
  landlordProfile = DEFAULT_LANDLORD_PROFILE,
  onCopied,
  onPdfGenerated,
}) => {
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);
  const [copied, setCopied] = useState(false);

  if (!entry) return null;

  const amountInWords = numberToIndianWords(entry.totalAmount);

  const lineItems: { label: string; meta: string; amount: number }[] = [];
  if (entry.rentAmount > 0) {
    lineItems.push({
      label: `Monthly Lease Rent (${unit?.unitCode ?? 'Unit'})`,
      meta: entry.billingCycle,
      amount: entry.rentAmount,
    });
  }
  if (entry.utilityAmount > 0) {
    lineItems.push({
      label:
        entry.entryType === 'Maintenance Expense'
          ? 'Society Maintenance & Upkeep'
          : entry.entryType === 'Utility Bill'
          ? 'Electricity / Water Utility Bill'
          : 'Electricity & Utility Share',
      meta: unit?.meterNumber ? `Elec. Meter ${unit.meterNumber}` : entry.billingCycle,
      amount: entry.utilityAmount,
    });
  }
  if (lineItems.length === 0) {
    lineItems.push({
      label: entry.entryType,
      meta: entry.billingCycle,
      amount: entry.totalAmount,
    });
  }

  const isReversalEntry = entry.entryKind === 'reversal';
  const isExpenseEntry =
    entry.entryKind === 'expense' ||
    entry.entryType === 'Maintenance Expense' ||
    entry.entryType === 'Utility Bill';
  const isVoidedReceipt = !isReversalEntry && !isExpenseEntry && entry.receiptStatus === 'reversed';
  const isVoidOrReversal = isReversalEntry || isVoidedReceipt;

  const hasGst = entryHasGst(entry);
  const gstAmountAbs = Math.abs(getEntryGstAmount(entry));
  const withoutGstAbs = Math.abs(getEntryWithoutGstAmount(entry));
  const gstRateVal = entry.gstRate ?? 0;
  const cgstAmount = Math.round(gstAmountAbs / 2);
  const sgstAmount = gstAmountAbs - cgstAmount;

  const tenantPan =
    !isExpenseEntry && tenant?.panNumber && tenant.panNumber !== 'RESTRICTED'
      ? tenant.panNumber
      : '';
  const landlordPan =
    !isExpenseEntry && landlordProfile.pan && landlordProfile.pan.trim()
      ? landlordProfile.pan.trim().toUpperCase()
      : '';
  const landlordGstin =
    landlordProfile.gstin && landlordProfile.gstin.trim()
      ? landlordProfile.gstin.trim().toUpperCase()
      : '';
  const landlordTradeName =
    landlordProfile.gstLegalName && landlordProfile.gstLegalName.trim()
      ? landlordProfile.gstLegalName.trim()
      : '';

  const gstSummaryLines = hasGst
    ? [
        `Taxable Value (Without GST): ${formatINR(withoutGstAbs)}`,
        `CGST @ ${gstRateVal / 2}%: ${formatINR(cgstAmount)} | SGST @ ${gstRateVal / 2}%: ${formatINR(sgstAmount)}`,
      ]
    : [];

  const receiptText = isExpenseEntry
    ? [
        'PROPERTY EXPENSE VOUCHER',
        `Voucher Ref: ${entry.referenceId || entry.id}`,
        `Date: ${formatIndianDate(entry.date)}`,
        `Paid By: ${landlordProfile.name}${landlordGstin ? ` (GSTIN: ${landlordGstin})` : ''}`,
        `Paid To: ${entry.tenantName}`,
        `Premises: ${unit?.title ?? ''}, ${property?.address ?? ''}`,
        ...lineItems.map((item) => `- ${item.label}: ${formatINR(item.amount)}`),
        ...gstSummaryLines,
        `Total Paid${hasGst ? ' (With GST)' : ''}: ${formatINR(entry.totalAmount)} (${amountInWords}) via ${entry.mode}`,
      ].join('\n')
    : [
        isVoidOrReversal
          ? 'VOIDED / REVERSED RENT RECEIPT (NOT VALID FOR HRA)'
          : 'RENT RECEIPT & INVOICE (HRA Sec. 10(13A))',
        `Receipt Ref: ${entry.referenceId || entry.id}`,
        `Settlement Date: ${formatIndianDate(entry.date)}`,
        `Billing Cycle: ${entry.billingCycle}`,
        `Issued By: ${landlordTradeName || landlordProfile.name}${landlordPan ? ` (PAN: ${landlordPan})` : ''}${landlordGstin ? ` (GSTIN: ${landlordGstin})` : ''}`,
        `Received From: ${entry.tenantName}${tenantPan ? ` (PAN: ${tenantPan})` : ''}`,
        `Premises: ${unit?.title ?? ''}, ${property?.address ?? ''}`,
        ...lineItems.map((item) => `- ${item.label}: ${formatINR(item.amount)}`),
        ...gstSummaryLines,
        `Total Paid${hasGst ? ' (With GST)' : ''}: ${formatINR(entry.totalAmount)} (${amountInWords}) via ${entry.mode}`,
      ].join('\n');

  const preferredWhatsAppPhone = resolvePreferredTenantWhatsAppPhone(tenant);
  const whatsappReceiptDraft =
    !isExpenseEntry && !isVoidOrReversal
      ? buildWhatsAppRentReceiptDraft({
          entry,
          unit: unit ?? undefined,
          property: property ?? undefined,
          tenantName: tenant?.name,
          landlordProfile,
        })
      : '';
  const whatsappReceiptUrl =
    !isExpenseEntry && !isVoidOrReversal
      ? buildWhatsAppShareUrl(preferredWhatsAppPhone, whatsappReceiptDraft)
      : null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(receiptText);
    } catch {
      // ignore clipboard fallback
    }
    setCopied(true);
    onCopied();
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownloadPdf = async () => {
    setIsGeneratingPdf(true);
    try {
      const fileName = await generateRentReceiptPdf({
        entry,
        unit,
        property,
        tenant,
        landlordProfile,
      });
      onPdfGenerated(fileName);
    } catch {
      // Cancelled share or browser download notice handled safely
    } finally {
      setTimeout(() => setIsGeneratingPdf(false), 250);
    }
  };

  const sheetTitle = isReversalEntry
    ? 'Payment Reversal Note'
    : isVoidedReceipt
      ? 'Voided Rent Receipt'
      : isExpenseEntry
        ? 'Expense Voucher'
        : 'HRA Rent Receipt & Invoice';

  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title={sheetTitle}
      subtitle={`Ref ${entry.referenceId || entry.id} · ${entry.billingCycle}`}
      maxWidthClass="md:max-w-[660px]"
      footer={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex h-11 md:h-10 items-center justify-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12.5px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] transition-colors whitespace-nowrap"
          >
            {copied ? (
              <Check className="h-4 w-4 text-[#059669]" />
            ) : (
              <Copy className="h-4 w-4 text-[#475569]" />
            )}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>

          {whatsappReceiptUrl && (
            <a
              href={whatsappReceiptUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-11 md:h-10 items-center justify-center gap-1.5 rounded-[8px] border border-[#A7F3D0] bg-[#ECFDF5] px-3 text-[12.5px] font-semibold text-[#065F46] hover:bg-[#D1FAE5] transition-colors whitespace-nowrap"
            >
              <MessageSquare className="h-4 w-4" />
              <span>WhatsApp</span>
            </a>
          )}

          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex h-11 md:h-10 items-center justify-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12.5px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] transition-colors whitespace-nowrap"
          >
            <Printer className="h-4 w-4 text-[#475569]" />
            <span>Print</span>
          </button>

          <button
            type="button"
            onClick={handleDownloadPdf}
            disabled={isGeneratingPdf}
            className="inline-flex h-11 md:h-10 flex-1 items-center justify-center gap-2 rounded-[8px] bg-[#1D4ED8] px-4 text-[13px] font-semibold text-white hover:bg-[#1E40AF] disabled:opacity-75 transition-colors whitespace-nowrap"
          >
            <Download className="h-4 w-4" />
            <span>{isGeneratingPdf ? 'Generating PDF...' : 'Download PDF'}</span>
          </button>
        </div>
      }
    >
      {/* Printer-friendly formatted invoice layout */}
      <div
        id="printable-rent-receipt"
        className="overflow-hidden rounded-[12px] border border-[#E2E8F0] bg-white"
      >
        {/* Top Accent Bar */}
        <div
          className={`h-1.5 w-full ${
            isVoidOrReversal
              ? 'bg-[#B91C1C]'
              : isExpenseEntry
                ? 'bg-[#334155]'
                : 'bg-[#1D4ED8]'
          }`}
        />

        <div className="p-4 sm:p-6 space-y-5">
          {isVoidOrReversal && (
            <div className="rounded-[10px] border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-[12px] font-semibold text-[#991B1B]">
              {isReversalEntry
                ? 'PAYMENT REVERSAL AUDIT NOTE — Not valid for Section 10(13A) HRA tax claims.'
                : 'VOIDED / REVERSED RECEIPT — This payment was reversed and is NOT valid for HRA claims.'}
            </div>
          )}

          {/* Invoice Header */}
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between border-b border-[#EDF2F7] pb-4">
            <div>
              <div
                className={`flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.02em] ${
                  isVoidOrReversal
                    ? 'text-[#B91C1C]'
                    : isExpenseEntry
                      ? 'text-[#334155]'
                      : 'text-[#1D4ED8]'
                }`}
              >
                <FileText className="h-3.5 w-3.5" />
                <span>
                  {isVoidOrReversal
                    ? 'Voided / Audit Record'
                    : isExpenseEntry
                      ? 'Property Expense Record (Non-HRA)'
                      : 'Section 10(13A) HRA Compliant Invoice'}
                </span>
              </div>
              <h3 className="mt-1 text-[18px] font-bold tracking-[-0.01em] text-[#0F172A]">
                {isReversalEntry
                  ? 'Payment Reversal Note'
                  : isVoidedReceipt
                    ? 'Voided Rent Receipt'
                    : isExpenseEntry
                      ? 'Expense Voucher'
                      : 'Rent Receipt'}
              </h3>
              <p className="mt-0.5 text-[12px] text-[#475569] tabular-nums">
                {isExpenseEntry ? 'Voucher Ref: ' : 'Receipt Ref: '}
                <span className="font-semibold text-[#0F172A]">{entry.referenceId || entry.id}</span>
              </p>
            </div>

            <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2">
              {isVoidOrReversal ? (
                <span className="inline-flex items-center rounded-[6px] border border-[#FECACA] bg-[#FEF2F2] px-2.5 py-1 text-[11px] font-bold text-[#B91C1C]">
                  {isReversalEntry ? 'REVERSAL' : 'VOIDED'}
                </span>
              ) : (
                <StatusBadge status={entry.status} />
              )}
              <div className="text-right text-[12px] text-[#475569] tabular-nums">
                Date: <span className="font-semibold text-[#0F172A]">{formatIndianDate(entry.date)}</span>
              </div>
            </div>
          </div>

          {/* Landlord & Tenant / Vendor Parties */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[13px]">
            <div className="rounded-[8px] bg-[#F8F9FB] p-3.5">
              <div className="text-[11px] font-semibold text-[#64748B]">
                {isExpenseEntry ? 'Paid By (Landlord)' : 'Issued By (Landlord)'}
              </div>
              <div className="mt-1 font-bold text-[#0F172A]">{landlordProfile.name}</div>
              {landlordTradeName && landlordTradeName !== landlordProfile.name && (
                <div className="text-[12px] font-medium text-[#334155]">
                  Trade Name: {landlordTradeName}
                </div>
              )}
              {landlordPan && (
                <div className="mt-1 text-[12px] text-[#475569] tabular-nums">
                  Landlord PAN: {landlordPan}
                </div>
              )}
              {landlordGstin && (
                <div className="text-[12px] font-medium text-[#1D4ED8] tabular-nums">
                  GSTIN: {landlordGstin}
                </div>
              )}
              {landlordProfile.upiId && (
                <div className="text-[12px] text-[#475569]">UPI: {landlordProfile.upiId}</div>
              )}
            </div>

            <div className="rounded-[8px] bg-[#F8F9FB] p-3.5">
              <div className="text-[11px] font-semibold text-[#64748B]">
                {isExpenseEntry ? 'Paid To (Vendor / Payee)' : 'Received From (Tenant)'}
              </div>
              <div className="mt-1 font-bold text-[#0F172A]">{entry.tenantName}</div>
              {isExpenseEntry ? (
                <div className="mt-1 text-[12px] text-[#475569]">
                  Category:{' '}
                  {entry.vendorCategory === 'Other' && entry.vendorCategoryComments
                    ? `Other (${entry.vendorCategoryComments})`
                    : entry.vendorCategory || entry.entryType}
                </div>
              ) : (
                <>
                  {tenantPan && (
                    <div className="mt-1 text-[12px] text-[#475569] tabular-nums">
                      Tenant PAN: {tenantPan}
                    </div>
                  )}
                  {tenant?.phone && (
                    <div className="text-[12px] text-[#475569] tabular-nums">
                      +91 {formatIndianPhone(tenant.phone)}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Premises Address */}
          <div className="border-y border-[#EDF2F7] py-3 text-[13px]">
            <div className="text-[11px] font-semibold text-[#64748B]">
              {isExpenseEntry ? 'Property / Unit' : 'Demised Premises Address'}
            </div>
            <div className="mt-0.5 font-medium text-[#0F172A]">
              {unit?.title ?? 'Unit'}
              {property?.address ? ` — ${property.address}` : ''}
            </div>
          </div>

          {/* Itemized Breakdown Table */}
          <div className="overflow-hidden rounded-[8px] border border-[#E2E8F0]">
            <table className="w-full border-collapse text-left text-[12px]">
              <thead>
                <tr className="border-b border-[#E2E8F0] bg-[#F8F9FB] text-[11px] font-semibold text-[#475569]">
                  <th className="py-2.5 pl-3 pr-2">Particulars</th>
                  <th className="py-2.5 px-2">Cycle</th>
                  <th className="py-2.5 pl-2 pr-3 text-right">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EDF2F7]">
                {lineItems.map((item, idx) => (
                  <tr key={idx}>
                    <td className="py-2.5 pl-3 pr-2 font-medium text-[#0F172A]">
                      {item.label}
                    </td>
                    <td className="py-2.5 px-2 text-[11px] text-[#475569] tabular-nums">
                      {item.meta}
                    </td>
                    <td className="py-2.5 pl-2 pr-3 text-right font-semibold text-[#0F172A] tabular-nums whitespace-nowrap">
                      {formatINR(item.amount)}
                    </td>
                  </tr>
                ))}
                {hasGst && (
                  <>
                    <tr className="bg-[#F8FAFC]">
                      <td className="py-2 pl-3 pr-2 font-semibold text-[#334155]">
                        Taxable Value (Without GST)
                      </td>
                      <td className="py-2 px-2 text-[11px] text-[#64748B]">Subtotal</td>
                      <td className="py-2 pl-2 pr-3 text-right font-semibold text-[#334155] tabular-nums whitespace-nowrap">
                        {formatINR(withoutGstAbs)}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 pl-3 pr-2 text-[#475569]">
                        CGST @ {gstRateVal / 2}%
                      </td>
                      <td className="py-2 px-2 text-[11px] text-[#64748B]">Central GST</td>
                      <td className="py-2 pl-2 pr-3 text-right font-medium text-[#0F172A] tabular-nums whitespace-nowrap">
                        {formatINR(cgstAmount)}
                      </td>
                    </tr>
                    <tr>
                      <td className="py-2 pl-3 pr-2 text-[#475569]">
                        SGST @ {gstRateVal / 2}%
                      </td>
                      <td className="py-2 px-2 text-[11px] text-[#64748B]">State GST</td>
                      <td className="py-2 pl-2 pr-3 text-right font-medium text-[#0F172A] tabular-nums whitespace-nowrap">
                        {formatINR(sgstAmount)}
                      </td>
                    </tr>
                  </>
                )}
              </tbody>
              <tfoot>
                <tr
                  className={`border-t border-[#E2E8F0] ${
                    isVoidOrReversal ? 'bg-[#FEF2F2]' : 'bg-[#FAF8FF]'
                  }`}
                >
                  <td colSpan={2} className="py-3 pl-3 pr-2 font-semibold text-[#0F172A]">
                    {isReversalEntry
                      ? `Reversed Amount (${entry.mode})`
                      : isVoidedReceipt
                        ? `Voided Amount (${entry.mode})`
                        : isExpenseEntry
                          ? `Total Expense Paid${hasGst ? ' (With GST)' : ''} (${entry.mode})`
                          : `Total Settled${hasGst ? ' (With GST)' : ''} (${entry.mode})`}
                  </td>
                  <td
                    className={`py-3 pl-2 pr-3 text-right text-[15px] font-bold tabular-nums whitespace-nowrap ${
                      isVoidOrReversal
                        ? 'text-[#B91C1C] line-through'
                        : isExpenseEntry
                          ? 'text-[#334155]'
                          : 'text-[#1D4ED8]'
                    }`}
                  >
                    {formatINR(entry.totalAmount)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          {/* Amount in Words & Notes */}
          <div className="space-y-1.5 text-[12px]">
            <div>
              <span className="font-semibold text-[#64748B]">Amount in Words: </span>
              <span className="font-semibold text-[#0F172A]">{amountInWords}</span>
            </div>
            {entry.notes && (
              <div>
                <span className="font-semibold text-[#64748B]">Remarks: </span>
                <span className="text-[#475569]">{entry.notes}</span>
              </div>
            )}
          </div>

          {/* Declaration & Signatory Footer */}
          <div className="flex flex-col gap-3 border-t border-[#EDF2F7] pt-3.5 text-[11px] text-[#64748B]">
            <p className="leading-4">
              {isVoidOrReversal
                ? 'This payment was reversed in Asset Track Cloud and is retained for audit history only. Not valid for Income Tax HRA claims.'
                : isExpenseEntry
                  ? 'Personal bookkeeping voucher for property operating/maintenance expenses. Not a tenant HRA rent receipt.'
                  : 'Valid for Income Tax HRA exemption claims under Section 10(13A) of the Income Tax Act, 1961.'}
            </p>
            <div>
              <div className="font-semibold text-[#0F172A]">{landlordProfile.name}</div>
              <div>Authorized Landlord / Property Manager</div>
            </div>
          </div>
        </div>
      </div>
    </BottomSheet>
  );
};

/* ============================================================================
 * 4. UNIT DETAIL SHEET
 * ========================================================================== */
interface UnitDetailSheetProps {
  isOpen: boolean;
  onClose: () => void;
  unit: Unit | null;
  property: Property | null;
  tenant: Tenant | null;
  obligation?: RentObligation | null;
  reminderLogs?: ReminderLogEntry[];
  unitLedger: LedgerEntry[];
  photos?: MediaPhoto[];
  onRecordPayment: (unit: Unit) => void;
  onAcceptAdvanceRent?: (unit: Unit) => void;
  onAssignTenant: (unit: Unit) => void;
  onQuickDial: (tenant: Tenant) => void;
  onEditUnit?: (unit: Unit) => void;
  onDeleteUnit?: (unit: Unit) => void;
  onViewUnitHistory?: (unit: Unit, property?: Property | null) => void;
  onMoveOutTenant?: (tenant: Tenant, unit: Unit) => void;
  onOpenTenantDoc?: (docId: string, fileName?: string) => void;
  loadTenantDoc?: (docId: string) => Promise<LocalReceiptDocument | null>;
  onShareEnquiry?: (property: Property, unit: Unit) => void;
  onAddUnitPhotos?: (
    unit: Unit,
    items: Array<{ file: File; caption?: string }>
  ) => Promise<void>;
  onDeletePhoto?: (photo: MediaPhoto) => Promise<void>;
  defaultGstRate?: GstRateOption;
  privacyMode?: boolean;
}

function isImageDocument(doc: LocalReceiptDocument | null, fallbackName?: string): boolean {
  if (!doc) return false;
  if (doc.mimeType.startsWith('image/') || doc.dataUrl.startsWith('data:image/')) {
    return true;
  }
  const name = (doc.fileName || fallbackName || '').toLowerCase();
  return /\.(png|jpe?g|webp|gif)$/.test(name);
}

export const UnitDetailSheet: React.FC<UnitDetailSheetProps> = ({
  isOpen,
  onClose,
  unit,
  property,
  tenant,
  obligation = null,
  reminderLogs = [],
  unitLedger,
  photos = [],
  onRecordPayment,
  onAcceptAdvanceRent,
  onAssignTenant,
  onQuickDial,
  onEditUnit,
  onDeleteUnit,
  onViewUnitHistory,
  onMoveOutTenant,
  onOpenTenantDoc,
  loadTenantDoc = getLocalReceiptDocument,
  onShareEnquiry,
  onAddUnitPhotos,
  onDeletePhoto,
  defaultGstRate = 0,
  privacyMode = false,
}) => {
  const [agreementDoc, setAgreementDoc] = useState<LocalReceiptDocument | null>(null);
  const [idProofDoc, setIdProofDoc] = useState<LocalReceiptDocument | null>(null);
  const [isLoadingDocs, setIsLoadingDocs] = useState(false);
  const [isUploadingPhotos, setIsUploadingPhotos] = useState(false);
  const [deletingPhotoId, setDeletingPhotoId] = useState<string | null>(null);
  const [zoomedDoc, setZoomedDoc] = useState<{
    label: string;
    doc: LocalReceiptDocument;
  } | null>(null);
  const [zoomScale, setZoomScale] = useState<number>(1);
  const [rotationDeg, setRotationDeg] = useState<number>(0);

  const agreementDocId = tenant?.agreementDocId;
  const idProofDocId = tenant?.idProofDocId;

  useEffect(() => {
    if (!isOpen) {
      setZoomedDoc(null);
      setZoomScale(1);
      setRotationDeg(0);
      return;
    }

    let cancelled = false;
    if (!agreementDocId && !idProofDocId) {
      setAgreementDoc(null);
      setIdProofDoc(null);
      setIsLoadingDocs(false);
      return;
    }

    setIsLoadingDocs(true);
    Promise.all([
      agreementDocId ? loadTenantDoc(agreementDocId).catch(() => null) : Promise.resolve(null),
      idProofDocId ? loadTenantDoc(idProofDocId).catch(() => null) : Promise.resolve(null),
    ])
      .then(([agr, idp]) => {
        if (cancelled) return;
        setAgreementDoc(agr);
        setIdProofDoc(idp);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingDocs(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, agreementDocId, idProofDocId, loadTenantDoc]);

  useEffect(() => {
    if (!zoomedDoc) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        e.preventDefault();
        setZoomedDoc(null);
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [zoomedDoc]);

  if (!unit) return null;

  const openDocumentOrZoom = (
    label: string,
    docId: string,
    doc: LocalReceiptDocument | null,
    fallbackName?: string
  ) => {
    if (doc && isImageDocument(doc, fallbackName)) {
      setZoomScale(1);
      setRotationDeg(0);
      setZoomedDoc({ label, doc });
      return;
    }
    onOpenTenantDoc?.(docId, fallbackName);
  };

  const unitPhotos = photos.filter((p) => p.targetType === 'unit' && p.targetId === unit.id);
  const propertyCoverPhoto = property
    ? (property.photoId
        ? photos.find((p) => p.id === property.photoId)
        : photos.find((p) => p.targetType === 'property' && p.targetId === property.id)) ?? null
    : null;
  const galleryPhotos: MediaPhoto[] = [
    ...(propertyCoverPhoto ? [propertyCoverPhoto] : []),
    ...unitPhotos,
  ];
  const canAddMoreUnitPhotos = Boolean(onAddUnitPhotos) && unitPhotos.length < MAX_UNIT_PHOTOS;

  const handleUnitPhotoFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0 || !onAddUnitPhotos) return;
    const remaining = Math.max(0, MAX_UNIT_PHOTOS - unitPhotos.length);
    if (remaining <= 0) return;
    setIsUploadingPhotos(true);
    try {
      await onAddUnitPhotos(
        unit,
        files.slice(0, remaining).map((file, idx) => ({
          file,
          caption:
            UNIT_PHOTO_CAPTION_PRESETS[(unitPhotos.length + idx) % UNIT_PHOTO_CAPTION_PRESETS.length],
        }))
      );
    } catch {
      // Error toast displayed by parent
    } finally {
      setIsUploadingPhotos(false);
    }
  };

  return (
    <>
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title={unit.title}
      subtitle={[property?.name, property?.locality, property?.city].filter(Boolean).join(' · ')}
      footer={
        <div className="space-y-2.5">
          <div className="flex items-center gap-2.5">
            {tenant ? (
              <>
                <button
                  type="button"
                  onClick={() => onQuickDial(tenant)}
                  className="inline-flex h-12 md:h-10 flex-1 items-center justify-center gap-2 rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] transition-colors"
                >
                  <Phone className="h-4 w-4 text-[#475569]" />
                  <span>Call Tenant</span>
                </button>
                {unit.status !== 'paid' ? (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onRecordPayment(unit);
                    }}
                    className="inline-flex h-12 md:h-10 flex-1 items-center justify-center rounded-[8px] bg-[#1D4ED8] px-4 text-[14px] font-semibold text-white hover:bg-[#1E40AF] transition-colors"
                  >
                    Record Rent
                  </button>
                ) : onAcceptAdvanceRent ? (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onAcceptAdvanceRent(unit);
                    }}
                    className="inline-flex h-12 md:h-10 flex-1 items-center justify-center gap-1.5 rounded-[8px] bg-[#3730A3] px-4 text-[14px] font-semibold text-white hover:bg-[#312E81] transition-colors whitespace-nowrap"
                  >
                    <CalendarClock className="h-4 w-4" />
                    <span>Advance Rent</span>
                  </button>
                ) : null}
              </>
            ) : (
              <>
                {property && onShareEnquiry && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onShareEnquiry(property, unit);
                    }}
                    className="inline-flex h-12 md:h-10 flex-1 items-center justify-center gap-1.5 rounded-[8px] border border-[#BFDBFE] bg-[#EFF6FF] px-3 text-[13px] font-semibold text-[#1D4ED8] hover:bg-[#DBEAFE] transition-colors whitespace-nowrap"
                  >
                    <Share2 className="h-4 w-4" />
                    <span>Send Photos</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onAssignTenant(unit);
                  }}
                  className="inline-flex h-12 md:h-10 flex-1 items-center justify-center gap-1.5 rounded-[8px] bg-[#1D4ED8] px-3 text-[13px] font-semibold text-white hover:bg-[#1E40AF] transition-colors whitespace-nowrap"
                >
                  <UserPlus className="h-4 w-4" />
                  <span>Assign Tenant</span>
                </button>
              </>
            )}
          </div>
          {(onViewUnitHistory || onEditUnit || onDeleteUnit || (tenant && onMoveOutTenant) || (tenant && property && onShareEnquiry) || (tenant && unit.status !== 'paid' && onAcceptAdvanceRent)) && (
            <div className="flex flex-wrap items-center gap-2">
              {tenant && unit.status !== 'paid' && onAcceptAdvanceRent && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onAcceptAdvanceRent(unit);
                  }}
                  className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-[8px] border border-[#C7D2FE] bg-[#EEF2FF] px-3 text-[12px] font-semibold text-[#3730A3] hover:bg-[#E0E7FF] transition-colors whitespace-nowrap"
                >
                  <CalendarClock className="h-3.5 w-3.5" />
                  <span>Advance Rent</span>
                </button>
              )}
              {onViewUnitHistory && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onViewUnitHistory(unit, property);
                  }}
                  className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-[#F8F9FB] px-3 text-[12px] font-semibold text-[#0F172A] hover:border-[#BFDBFE] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] transition-colors whitespace-nowrap"
                >
                  <History className="h-3.5 w-3.5 text-[#1D4ED8]" />
                  <span>History</span>
                </button>
              )}
              {tenant && property && onShareEnquiry && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onShareEnquiry(property, unit);
                  }}
                  className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-[8px] border border-[#BFDBFE] bg-[#EFF6FF] px-3 text-[12px] font-semibold text-[#1D4ED8] hover:bg-[#DBEAFE] transition-colors whitespace-nowrap"
                >
                  <Share2 className="h-3.5 w-3.5" />
                  <span>Share Photos</span>
                </button>
              )}
              {tenant && onMoveOutTenant && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onMoveOutTenant(tenant, unit);
                  }}
                  className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-[8px] border border-[#FCD34D] bg-[#FFFBEB] px-3 text-[12px] font-semibold text-[#92400E] hover:bg-[#FEF3C7] transition-colors whitespace-nowrap"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>Move Out &amp; Settle</span>
                </button>
              )}
              {onEditUnit && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onEditUnit(unit);
                  }}
                  className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-[#F8F9FB] px-3 text-[12px] font-semibold text-[#0F172A] hover:bg-[#F1F4F8] transition-colors whitespace-nowrap"
                >
                  <Pencil className="h-3.5 w-3.5 text-[#475569]" />
                  <span>Edit Unit</span>
                </button>
              )}
              {onDeleteUnit && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onDeleteUnit(unit);
                  }}
                  className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-[8px] border border-[#FECACA] bg-[#FEF2F2] px-3 text-[12px] font-semibold text-[#DC2626] hover:bg-[#FEE2E2] transition-colors whitespace-nowrap"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete Unit</span>
                </button>
              )}
            </div>
          )}
        </div>
      }
    >
      <div className="space-y-5">
        {/* Status & Core Numbers */}
        <div className="border-b border-[#EDF2F7] pb-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-[12px] font-medium text-[#475569]">Monthly Rent (Without GST)</div>
              <div className="mt-0.5 text-[24px] font-bold text-[#0F172A] tabular-nums">
                {formatDisplayINR(unit.monthlyRent, privacyMode)}
              </div>
            </div>
            <StatusBadge
              status={unit.status}
              dueInDays={unit.dueInDays}
              overdueDays={unit.overdueDays}
              vacantDays={unit.vacantDays}
            />
          </div>
          {(() => {
            const effectiveRate =
              tenant?.gstRate !== undefined
                ? normalizeGstRate(tenant.gstRate)
                : normalizeGstRate(defaultGstRate);
            if (effectiveRate <= 0 || unit.monthlyRent <= 0) return null;
            const unitRentGst = calculateGstBreakdown(unit.monthlyRent, effectiveRate, 'exclusive');
            const modeLabel =
              normalizeGstCalculationMode(tenant?.gstMode) === 'inclusive'
                ? 'Incl. GST'
                : 'Excl. GST';
            return (
              <div className="rounded-[10px] border border-[#DBEAFE] bg-[#EFF6FF]/60 p-2.5 text-[11.5px] tabular-nums">
                <div className="flex items-center justify-between text-[10.5px] font-semibold text-[#1E40AF]">
                  <span>Monthly Rent GST Calculation</span>
                  <span>GST {unitRentGst.gstRate}% · {modeLabel}</span>
                </div>
                <div className="mt-1.5 grid grid-cols-3 gap-2">
                  <div>
                    <div className="text-[10px] text-[#475569]">Without GST</div>
                    <div className="font-bold text-[#0F172A]">
                      {formatDisplayINR(unitRentGst.baseAmountWithoutGst, privacyMode)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#475569]">GST ({unitRentGst.gstRate}%)</div>
                    <div className="font-bold text-[#1D4ED8]">
                      {formatDisplayINR(unitRentGst.gstAmount, privacyMode)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-[#475569]">With GST Total</div>
                    <div className="font-bold text-[#059669]">
                      {formatDisplayINR(unitRentGst.totalWithGst, privacyMode)}
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}
        </div>

        {/* Active Cycle Obligation */}
        {obligation && (
          <div className="rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FB] p-3 grid grid-cols-3 gap-2 text-[12px]">
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">Due ({formatIndianDate(obligation.dueDate)})</div>
              <div className="font-bold text-[#0F172A] tabular-nums">{formatDisplayINR(obligation.amountDue, privacyMode)}</div>
            </div>
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">Received</div>
              <div className="font-bold text-[#059669] tabular-nums">{formatDisplayINR(obligation.amountReceived, privacyMode)}</div>
            </div>
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                {obligation.overpaymentCredit > 0 ? 'Credit' : 'Balance'}
              </div>
              <div
                className={`font-bold tabular-nums ${
                  obligation.overpaymentCredit > 0
                    ? 'text-[#1D4ED8]'
                    : obligation.balance > 0
                      ? 'text-[#DC2626]'
                      : 'text-[#059669]'
                }`}
              >
                {obligation.overpaymentCredit > 0
                  ? `+${formatDisplayINR(obligation.overpaymentCredit, privacyMode)}`
                  : formatDisplayINR(obligation.balance, privacyMode)}
              </div>
            </div>
          </div>
        )}

        {/* Unit Specifications */}
        <div className="grid grid-cols-2 gap-3.5 text-[13px]">
          <div>
            <div className="text-[11px] font-semibold text-[#64748B]">Security Deposit</div>
            <div className="mt-0.5 font-semibold text-[#0F172A] tabular-nums">
              {unit.securityDeposit > 0 ? formatDisplayINR(unit.securityDeposit, privacyMode) : '—'}
            </div>
          </div>
          <div>
            <div className="text-[11px] font-semibold text-[#64748B]">Society Maintenance</div>
            <div className="mt-0.5 font-semibold text-[#0F172A] tabular-nums">
              {formatDisplayINR(unit.monthlyMaintenance, privacyMode)}/mo
            </div>
          </div>
          <div>
            <div className="text-[11px] font-semibold text-[#64748B]">Electricity Meter Number</div>
            <div className="mt-0.5 font-semibold text-[#0F172A] tabular-nums">
              {unit.meterNumber || 'Not specified'}
            </div>
          </div>
          <div>
            <div className="text-[11px] font-semibold text-[#64748B]">Due Date</div>
            <div className="mt-0.5 font-semibold text-[#0F172A] tabular-nums">
              Day {unit.dueDayOfMonth} of every month
            </div>
          </div>
        </div>

        {/* Unit & Property Photos Gallery */}
        <div className="border-t border-[#EDF2F7] pt-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-[13px] font-semibold text-[#0F172A]">
                Unit &amp; Property Photos ({galleryPhotos.length})
              </div>
              <div className="text-[11px] text-[#64748B]">
                Up to {MAX_UNIT_PHOTOS} unit photos · Synced to Cloud for tenant enquiries
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {canAddMoreUnitPhotos && (
                <label className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-[7px] border border-[#BFDBFE] bg-[#EFF6FF] px-2.5 text-[11px] font-semibold text-[#1D4ED8] hover:bg-[#DBEAFE] transition-colors">
                  <ImagePlus className="h-3.5 w-3.5" />
                  <span>{isUploadingPhotos ? 'Adding...' : 'Add'}</span>
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    disabled={isUploadingPhotos}
                    onChange={handleUnitPhotoFilesSelected}
                    className="hidden"
                  />
                </label>
              )}
              {property && onShareEnquiry && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onShareEnquiry(property, unit);
                  }}
                  className="inline-flex h-8 items-center gap-1 rounded-[7px] bg-[#1D4ED8] px-2.5 text-[11px] font-semibold text-white hover:bg-[#1E40AF] transition-colors"
                >
                  <Share2 className="h-3.5 w-3.5" />
                  <span>Enquiry</span>
                </button>
              )}
            </div>
          </div>

          {galleryPhotos.length === 0 ? (
            <div className="flex items-center justify-between gap-3 rounded-[10px] border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-3.5 py-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <Camera className="h-5 w-5 shrink-0 text-[#94A3B8]" />
                <span className="text-[12px] text-[#475569]">
                  Add photos of rooms &amp; exterior to send to prospective tenants.
                </span>
              </div>
              {canAddMoreUnitPhotos && (
                <label className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-[7px] bg-white border border-[#E2E8F0] px-2.5 text-[11px] font-semibold text-[#1D4ED8] hover:bg-[#EFF6FF]">
                  <ImagePlus className="h-3.5 w-3.5" />
                  <span>Upload</span>
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    disabled={isUploadingPhotos}
                    onChange={handleUnitPhotoFilesSelected}
                    className="hidden"
                  />
                </label>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-2">
              {galleryPhotos.map((photo) => {
                const isUnitPhoto = photo.targetType === 'unit';
                return (
                  <div
                    key={photo.id}
                    className="group relative overflow-hidden rounded-[10px] border border-[#E2E8F0] bg-[#F8FAFC]"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setZoomScale(1);
                        setRotationDeg(0);
                        setZoomedDoc({
                          label:
                            photo.caption ||
                            (photo.targetType === 'property' ? 'Property Cover' : unit.unitCode),
                          doc: {
                            docId: photo.id,
                            fileName: photo.fileName,
                            mimeType: photo.mimeType,
                            byteSize: photo.dataUrl.length,
                            dataUrl: photo.dataUrl,
                            createdAtIso: photo.createdAtIso || new Date().toISOString(),
                          },
                        });
                      }}
                      className="block w-full text-left"
                    >
                      <div className="aspect-[4/3] w-full bg-[#F1F5F9]">
                        <img
                          src={photo.dataUrl}
                          alt={photo.caption || 'Unit photo'}
                          className="h-full w-full object-cover"
                        />
                      </div>
                      <div className="truncate bg-white px-1.5 py-1 text-[10px] font-semibold text-[#334155]">
                        {photo.caption || (isUnitPhoto ? 'Unit' : 'Property')}
                      </div>
                    </button>
                    {isUnitPhoto && onDeletePhoto && (
                      <button
                        type="button"
                        disabled={deletingPhotoId === photo.id}
                        aria-label={`Remove ${photo.caption || 'unit photo'}`}
                        onClick={async () => {
                          setDeletingPhotoId(photo.id);
                          try {
                            await onDeletePhoto(photo);
                          } finally {
                            setDeletingPhotoId(null);
                          }
                        }}
                        className="absolute top-1 right-1 inline-flex h-6 w-6 items-center justify-center rounded-full bg-slate-900/70 text-white hover:bg-[#DC2626] transition-colors disabled:opacity-50"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Tenant Profile if occupied */}
        {tenant && (
          <div className="border-t border-[#EDF2F7] pt-4 space-y-2.5">
            <div className="text-[13px] font-semibold text-[#0F172A]">Active Leaseholder</div>
            <div className="text-[14px] font-semibold text-[#0F172A]">{tenant.name}</div>
            <div className="text-[13px] text-[#475569] tabular-nums">
              +91 {formatIndianPhone(tenant.phone)}
              {tenant.panNumber && tenant.panNumber !== 'RESTRICTED'
                ? ` · PAN ${tenant.panNumber}`
                : ''}
            </div>
            {tenant.leaseStart && tenant.leaseEnd && (
              <div className="text-[12px] text-[#475569] tabular-nums">
                Lease: {formatIndianDate(tenant.leaseStart)} → {formatIndianDate(tenant.leaseEnd)} · {tenant.escalationPercent}% annual escalation
              </div>
            )}
            {(tenant.agreementDocId || tenant.idProofDocId) && (
              <div className="space-y-2 pt-2">
                <div className="text-[12px] font-semibold text-[#64748B]">
                  Tenant Documents
                </div>
                <div className="grid grid-cols-2 gap-3">
                  {tenant.agreementDocId && (() => {
                    const isImg = isImageDocument(agreementDoc, tenant.agreementFileName);
                    return (
                      <button
                        type="button"
                        onClick={() =>
                          openDocumentOrZoom(
                            'Agreement Copy',
                            tenant.agreementDocId!,
                            agreementDoc,
                            tenant.agreementFileName
                          )
                        }
                        className="group flex flex-col overflow-hidden rounded-[12px] border border-[#E2E8F0] bg-[#F8F9FB] text-left transition-colors hover:border-[#1D4ED8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]"
                      >
                        <div className="relative flex h-28 w-full items-center justify-center overflow-hidden border-b border-[#E2E8F0] bg-white">
                          {isLoadingDocs ? (
                            <div className="h-full w-full animate-pulse bg-[#F1F4F8]" />
                          ) : isImg && agreementDoc ? (
                            <>
                              <img
                                src={agreementDoc.dataUrl}
                                alt={`Agreement Copy — ${tenant.name}`}
                                className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                              />
                              <span
                                aria-hidden="true"
                                className="absolute bottom-1.5 right-1.5 inline-flex items-center gap-1 rounded-[6px] bg-[#0F172A]/75 px-1.5 py-1 text-[10px] font-semibold text-white backdrop-blur-sm"
                              >
                                <ZoomIn className="h-3 w-3" />
                                <span>Zoom</span>
                              </span>
                            </>
                          ) : (
                            <div className="flex flex-col items-center gap-1.5 px-2 text-center">
                              <div className="flex h-10 w-10 items-center justify-center rounded-[10px] bg-[#EFF6FF] text-[#1D4ED8]">
                                <FileText className="h-5 w-5" />
                              </div>
                              <span className="text-[11px] font-semibold text-[#1D4ED8]">
                                {agreementDoc?.mimeType === 'application/pdf'
                                  ? 'PDF Document'
                                  : 'Open Document'}
                              </span>
                            </div>
                          )}
                        </div>
                        <div className="px-2.5 py-2">
                          <div className="text-[11px] font-semibold text-[#0F172A]">
                            Agreement Copy
                          </div>
                          <div className="mt-0.5 truncate text-[10px] text-[#64748B]">
                            {tenant.agreementFileName || 'Uploaded file'}
                          </div>
                        </div>
                      </button>
                    );
                  })()}

                  {tenant.idProofDocId && (() => {
                    const isImg = isImageDocument(idProofDoc, tenant.idProofFileName);
                    return (
                      <button
                        type="button"
                        onClick={() =>
                          openDocumentOrZoom(
                            'Tenant ID Proof',
                            tenant.idProofDocId!,
                            idProofDoc,
                            tenant.idProofFileName
                          )
                        }
                        className="group flex flex-col overflow-hidden rounded-[12px] border border-[#E2E8F0] bg-[#F8F9FB] text-left transition-colors hover:border-[#1D4ED8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8]"
                      >
                        <div className="relative flex h-28 w-full items-center justify-center overflow-hidden border-b border-[#E2E8F0] bg-white">
                          {isLoadingDocs ? (
                            <div className="h-full w-full animate-pulse bg-[#F1F4F8]" />
                          ) : isImg && idProofDoc ? (
                            <>
                              <img
                                src={idProofDoc.dataUrl}
                                alt={`Tenant ID Proof — ${tenant.name}`}
                                className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                              />
                              <span
                                aria-hidden="true"
                                className="absolute bottom-1.5 right-1.5 inline-flex items-center gap-1 rounded-[6px] bg-[#0F172A]/75 px-1.5 py-1 text-[10px] font-semibold text-white backdrop-blur-sm"
                              >
                                <ZoomIn className="h-3 w-3" />
                                <span>Zoom</span>
                              </span>
                            </>
                          ) : (
                            <div className="flex flex-col items-center gap-1.5 px-2 text-center">
                              <div className="flex h-10 w-10 items-center justify-center rounded-[10px] bg-[#EFF6FF] text-[#1D4ED8]">
                                <Paperclip className="h-5 w-5" />
                              </div>
                              <span className="text-[11px] font-semibold text-[#1D4ED8]">
                                {idProofDoc?.mimeType === 'application/pdf'
                                  ? 'PDF Document'
                                  : 'Open Document'}
                              </span>
                            </div>
                          )}
                        </div>
                        <div className="px-2.5 py-2">
                          <div className="text-[11px] font-semibold text-[#0F172A]">
                            Tenant ID Proof
                          </div>
                          <div className="mt-0.5 truncate text-[10px] text-[#64748B]">
                            {tenant.idProofFileName || 'Uploaded file'}
                          </div>
                        </div>
                      </button>
                    );
                  })()}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Recent Reminder Logs */}
        {reminderLogs.length > 0 && (
          <div className="border-t border-[#EDF2F7] pt-4 space-y-2">
            <h4 className="text-[13px] font-semibold text-[#0F172A]">WhatsApp Reminder History</h4>
            {reminderLogs.slice(0, 3).map((log) => (
              <div key={log.id} className="flex items-center justify-between text-[12px] text-[#475569]">
                <span className="truncate">
                  {log.contactLabel} · {log.selectedPhoneE164}
                </span>
                <span className="rounded-[5px] border border-[#E2E8F0] bg-[#F8F9FB] px-1.5 py-0.5 text-[10px] font-semibold text-[#475569] shrink-0">
                  User-Reported
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Recent Ledger Entries */}
        <div className="border-t border-[#EDF2F7] pt-4">
          <h4 className="text-[13px] font-semibold text-[#0F172A] mb-2.5">
            Recent Unit Ledger
          </h4>
          {unitLedger.length === 0 ? (
            <p className="text-[13px] text-[#64748B]">No recent transactions logged for this unit.</p>
          ) : (
            <div className="divide-y divide-[#EDF2F7]">
              {unitLedger.slice(0, 4).map((item) => (
                <div key={item.id} className="flex items-center justify-between py-2.5 text-[13px]">
                  <div>
                    <div className="font-medium text-[#0F172A]">{item.billingCycle} · {item.mode}</div>
                    <div className="text-[11px] text-[#64748B] tabular-nums">{formatIndianDate(item.date)}</div>
                  </div>
                  <div className="text-right">
                    <div className="font-semibold text-[#0F172A] tabular-nums">
                      {formatDisplayINR(item.totalAmount, privacyMode)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </BottomSheet>

    {zoomedDoc && (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${zoomedDoc.label} preview`}
        className="fixed inset-0 z-[70] flex flex-col bg-[#0B1120]/95 backdrop-blur-sm"
        onClick={() => setZoomedDoc(null)}
      >
        {/* Lightbox Top Header */}
        <div
          className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3 text-white"
          style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top, 0px))' }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="min-w-0">
            <div className="text-[14px] font-semibold truncate">{zoomedDoc.label}</div>
            <div className="text-[11px] text-white/70 truncate tabular-nums">
              {zoomedDoc.doc.fileName} · {Math.max(1, Math.round(zoomedDoc.doc.byteSize / 1024))} KB
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onOpenTenantDoc && (
              <button
                type="button"
                onClick={() =>
                  onOpenTenantDoc(zoomedDoc.doc.docId, zoomedDoc.doc.fileName)
                }
                aria-label="Download image"
                className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 transition-colors"
              >
                <Download className="h-5 w-5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setZoomedDoc(null)}
              aria-label="Close image preview"
              className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 transition-colors"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Scrollable / Pan-Ready Image Viewport */}
        <div
          className="flex-1 overflow-auto p-4 flex items-center justify-center"
          onClick={(e) => e.stopPropagation()}
        >
          <img
            src={zoomedDoc.doc.dataUrl}
            alt={zoomedDoc.label}
            onClick={() =>
              setZoomScale((prev) => (prev > 1 ? 1 : 2))
            }
            style={{
              width: zoomScale === 1 ? undefined : `${zoomScale * 100}%`,
              maxWidth: zoomScale === 1 ? '100%' : 'none',
              maxHeight: zoomScale === 1 ? '72vh' : 'none',
              transform: rotationDeg ? `rotate(${rotationDeg}deg)` : undefined,
            }}
            className={`rounded-[10px] object-contain shadow-2xl select-none transition-[transform] duration-200 ${
              zoomScale > 1 ? 'cursor-zoom-out' : 'cursor-zoom-in'
            }`}
          />
        </div>

        {/* Thumb-Zone Zoom & Rotate Controls */}
        <div
          className="flex items-center justify-center gap-2 border-t border-white/10 bg-[#0F172A]/90 px-4 py-3"
          style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom, 0px))' }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            disabled={zoomScale <= 1}
            onClick={() =>
              setZoomScale((prev) => Math.max(1, Number((prev - 0.5).toFixed(1))))
            }
            aria-label="Zoom out"
            className="inline-flex h-11 min-w-[44px] items-center justify-center rounded-[10px] bg-white/10 px-3 text-white hover:bg-white/20 disabled:opacity-40 transition-colors"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setZoomScale(1)}
            className="inline-flex h-11 min-w-[68px] items-center justify-center rounded-[10px] bg-white/10 px-3 text-[12px] font-semibold text-white tabular-nums hover:bg-white/20 transition-colors"
          >
            {Math.round(zoomScale * 100)}%
          </button>
          <button
            type="button"
            disabled={zoomScale >= 3}
            onClick={() =>
              setZoomScale((prev) => Math.min(3, Number((prev + 0.5).toFixed(1))))
            }
            aria-label="Zoom in"
            className="inline-flex h-11 min-w-[44px] items-center justify-center rounded-[10px] bg-white/10 px-3 text-white hover:bg-white/20 disabled:opacity-40 transition-colors"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setRotationDeg((prev) => (prev + 90) % 360)}
            aria-label="Rotate image 90 degrees"
            className="inline-flex h-11 min-w-[44px] items-center justify-center gap-1.5 rounded-[10px] bg-white/10 px-3 text-[12px] font-semibold text-white hover:bg-white/20 transition-colors"
          >
            <RotateCw className="h-4 w-4" />
            <span className="hidden sm:inline">Rotate</span>
          </button>
        </div>
      </div>
    )}
    </>
  );
};

/* ============================================================================
 * 5. ADD PROPERTY / UNIT SHEET
 * ========================================================================== */
const CITY_OPTIONS = [
  'Bengaluru',
  'Mumbai',
  'Pune',
  'Hyderabad',
  'Delhi NCR',
  'Chennai',
  'Kolkata',
  'Ahmedabad',
  'Other',
];

interface AddPropertyUnitSheetProps {
  isOpen: boolean;
  onClose: () => void;
  properties: Property[];
  initialPropertyId?: string | null;
  canAddUnit?: boolean;
  canAddProperty?: boolean;
  onRequestUpgrade?: (reason: 'unit_limit' | 'property_limit') => void;
  onAddUnit: (payload: {
    propertyId: string;
    unitCode: string;
    title: string;
    monthlyRent: number;
    monthlyMaintenance: number;
    meterNumber: string;
    dueDayOfMonth: number;
    photoFiles?: Array<{ file: File; caption?: string }>;
  }) => Promise<void> | void;
  onAddProperty?: (payload: {
    name: string;
    propertyType: Property['propertyType'];
    locality: string;
    city: Property['city'];
    address: string;
    googleMapsUrl?: string;
    coverPhotoFile?: File;
  }) => Promise<void> | void;
}

export const AddPropertyUnitSheet: React.FC<AddPropertyUnitSheetProps> = ({
  isOpen,
  onClose,
  properties,
  initialPropertyId = null,
  canAddUnit = true,
  canAddProperty = true,
  onRequestUpgrade,
  onAddUnit,
  onAddProperty,
}) => {
  const [entryMode, setEntryMode] = useState<'unit' | 'property'>(
    properties.length === 0 ? 'property' : 'unit'
  );
  const [propertyId, setPropertyId] = useState(initialPropertyId ?? properties[0]?.id ?? '');
  const [unitCode, setUnitCode] = useState('');
  const [monthlyRent, setMonthlyRent] = useState(0);
  const [monthlyMaintenance, setMonthlyMaintenance] = useState(0);
  const [meterNumber, setMeterNumber] = useState('');
  const [dueDayInput, setDueDayInput] = useState('5');
  const [unitPhotoDrafts, setUnitPhotoDrafts] = useState<
    Array<{ id: string; file: File; previewUrl: string; caption: string }>
  >([]);

  const [propName, setPropName] = useState('');
  const [propLocality, setPropLocality] = useState('');
  const [propCity, setPropCity] = useState<Property['city']>('Bengaluru');
  const [propType, setPropType] = useState<Property['propertyType']>('Residential');
  const [propAddress, setPropAddress] = useState('');
  const [propGoogleMapsUrl, setPropGoogleMapsUrl] = useState('');
  const [propPhotoDraft, setPropPhotoDraft] = useState<{
    file: File;
    previewUrl: string;
  } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [errors, setErrors] = useState<{
    unitCode?: string;
    rent?: string;
    dueDay?: string;
    propName?: string;
    propLocality?: string;
    propAddress?: string;
    propGoogleMapsUrl?: string;
  }>({});

  const initPropUnitRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isOpen) {
      initPropUnitRef.current = null;
      return;
    }
    const key = `${initialPropertyId ?? 'default'}|${properties.length > 0 ? 'has_props' : 'empty'}`;
    if (initPropUnitRef.current === key) return;
    initPropUnitRef.current = key;

    if (properties.length === 0) {
      setEntryMode('property');
      setPropertyId('');
    } else {
      setEntryMode('unit');
      setPropertyId(
        initialPropertyId && properties.some((p) => p.id === initialPropertyId)
          ? initialPropertyId
          : properties[0].id
      );
    }
    setUnitCode('');
    setMonthlyRent(0);
    setMonthlyMaintenance(0);
    setMeterNumber('');
    setDueDayInput('5');
    setUnitPhotoDrafts((prev) => {
      prev.forEach((d) => URL.revokeObjectURL(d.previewUrl));
      return [];
    });
    setPropName('');
    setPropLocality('');
    setPropAddress('');
    setPropGoogleMapsUrl('');
    setPropPhotoDraft((prev) => {
      if (prev) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
    setIsSubmitting(false);
    setErrors({});
  }, [isOpen, properties, initialPropertyId]);

  const handleSelectPropertyCoverPhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setPropPhotoDraft((prev) => {
      if (prev) URL.revokeObjectURL(prev.previewUrl);
      return { file, previewUrl: URL.createObjectURL(file) };
    });
  };

  const handleSelectUnitDraftPhotos = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;
    setUnitPhotoDrafts((prev) => {
      const remaining = Math.max(0, MAX_UNIT_PHOTOS - prev.length);
      if (remaining <= 0) return prev;
      const additions = files.slice(0, remaining).map((file, idx) => ({
        id: `${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
        file,
        previewUrl: URL.createObjectURL(file),
        caption:
          UNIT_PHOTO_CAPTION_PRESETS[(prev.length + idx) % UNIT_PHOTO_CAPTION_PRESETS.length],
      }));
      return [...prev, ...additions];
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    if (entryMode === 'property') {
      const nextErrors: typeof errors = {};
      if (propName.trim().length < 2) nextErrors.propName = 'Enter estate name (min 2 chars).';
      if (propLocality.trim().length < 2) nextErrors.propLocality = 'Enter locality.';
      if (propAddress.trim().length < 5) nextErrors.propAddress = 'Enter full postal address.';
      if (!isValidOptionalGoogleMapsUrl(propGoogleMapsUrl)) {
        nextErrors.propGoogleMapsUrl = 'Enter a valid Google Maps link (starting with https://).';
      }
      setErrors(nextErrors);
      if (Object.keys(nextErrors).length > 0 || !onAddProperty) return;

      setIsSubmitting(true);
      try {
        const normalizedMapUrl = normalizeGoogleMapsUrl(propGoogleMapsUrl);
        await onAddProperty({
          name: propName.trim(),
          propertyType: propType,
          locality: propLocality.trim(),
          city: propCity,
          address: propAddress.trim(),
          googleMapsUrl: normalizedMapUrl || undefined,
          coverPhotoFile: propPhotoDraft?.file,
        });
        onClose();
      } catch {
        // Error toast shown by parent; keep sheet open
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    const nextErrors: typeof errors = {};
    if (unitCode.trim().length < 2) {
      nextErrors.unitCode = 'Enter a unit code (e.g. BLR-304).';
    }
    if (monthlyRent <= 0) {
      nextErrors.rent = 'Asking rent must be greater than ₹0.';
    }
    let validatedDueDay = 5;
    try {
      const parsedDay = Number(dueDayInput);
      if (dueDayInput.trim() === '' || Number.isNaN(parsedDay)) {
        throw new Error('Enter a valid day of the month (1–31).');
      }
      validatedDueDay = validateDueDayOfMonth(parsedDay);
    } catch (err) {
      nextErrors.dueDay =
        err instanceof Error ? err.message : 'Monthly rent due day must be between 1 and 31.';
    }

    setErrors(nextErrors);
    if (!propertyId || Object.keys(nextErrors).length > 0) return;

    const prop = properties.find((p) => p.id === propertyId);
    const shortName = prop ? prop.name.split(',')[0] : 'Estate';
    setIsSubmitting(true);
    try {
      await onAddUnit({
        propertyId,
        unitCode: unitCode.trim().toUpperCase(),
        title: `Unit ${unitCode.trim().toUpperCase()} · ${shortName}`,
        monthlyRent,
        monthlyMaintenance,
        meterNumber: meterNumber.trim(),
        dueDayOfMonth: validatedDueDay,
        photoFiles: unitPhotoDrafts.map((d) => ({ file: d.file, caption: d.caption })),
      });
      onClose();
    } catch {
      // Error toast shown by parent; keep sheet open
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title={entryMode === 'property' ? 'Add Estate / Property' : 'Add Rental Unit'}
      subtitle={
        entryMode === 'property'
          ? 'Create a physical estate in your organisation'
          : 'Register a new residential or commercial unit to an estate'
      }
      footer={
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onClose}
            className="h-12 flex-1 rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB]"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="add-unit-form"
            disabled={isSubmitting || (entryMode === 'unit' && !propertyId)}
            className="h-12 flex-1 rounded-[8px] bg-[#1D4ED8] px-4 text-[14px] font-semibold text-white hover:bg-[#1E40AF] disabled:bg-[#F1F4F8] disabled:text-[#94A3B8]"
          >
            {isSubmitting
              ? 'Saving...'
              : entryMode === 'property'
                ? 'Save Estate'
                : 'Add Unit'}
          </button>
        </div>
      }
    >
      <form id="add-unit-form" onSubmit={handleSubmit} noValidate className="space-y-4">
        {onAddProperty && (
          <div className="grid grid-cols-2 gap-1 rounded-[10px] bg-[#F1F4F8] p-1">
            <button
              type="button"
              disabled={properties.length === 0}
              onClick={() => {
                if (!canAddUnit && onRequestUpgrade) {
                  onClose();
                  onRequestUpgrade('unit_limit');
                  return;
                }
                setEntryMode('unit');
              }}
              className={`min-h-[38px] rounded-[7px] text-[12px] font-semibold transition-colors disabled:opacity-50 ${
                entryMode === 'unit'
                  ? 'bg-white text-[#0F172A] elevation-tier-1'
                  : 'text-[#475569]'
              }`}
            >
              Add Unit
            </button>
            <button
              type="button"
              onClick={() => {
                if (!canAddProperty && onRequestUpgrade) {
                  onClose();
                  onRequestUpgrade('property_limit');
                  return;
                }
                setEntryMode('property');
              }}
              className={`min-h-[38px] rounded-[7px] text-[12px] font-semibold transition-colors ${
                entryMode === 'property'
                  ? 'bg-white text-[#0F172A] elevation-tier-1'
                  : 'text-[#475569]'
              }`}
            >
              New Property Estate
            </button>
          </div>
        )}

        {entryMode === 'property' ? (
          <>
            <div>
              <label htmlFor="prop-name" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
                Estate Name <span className="text-[#DC2626]">*</span>
              </label>
              <input
                id="prop-name"
                type="text"
                value={propName}
                onChange={(e) => setPropName(e.target.value)}
                placeholder="e.g. The Veranda, 100ft Road"
                className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A]"
              />
              <FieldError error={errors.propName} />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="prop-city" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
                  City
                </label>
                <select
                  id="prop-city"
                  value={propCity}
                  onChange={(e) => setPropCity(e.target.value)}
                  className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[14px] text-[#0F172A]"
                >
                  {CITY_OPTIONS.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="prop-type" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
                  Type
                </label>
                <select
                  id="prop-type"
                  value={propType}
                  onChange={(e) => setPropType(e.target.value as Property['propertyType'])}
                  className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[14px] text-[#0F172A]"
                >
                  {(['Residential', 'Commercial', 'Mixed-Use'] as const).map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="prop-locality" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
                Locality <span className="text-[#DC2626]">*</span>
              </label>
              <input
                id="prop-locality"
                type="text"
                value={propLocality}
                onChange={(e) => setPropLocality(e.target.value)}
                placeholder="e.g. Indiranagar"
                className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A]"
              />
              <FieldError error={errors.propLocality} />
            </div>

            <div>
              <label htmlFor="prop-address" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
                Postal Address <span className="text-[#DC2626]">*</span>
              </label>
              <input
                id="prop-address"
                type="text"
                value={propAddress}
                onChange={(e) => setPropAddress(e.target.value)}
                placeholder="No. 42, 12th Main, Bengaluru 560038"
                className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A]"
              />
              <FieldError error={errors.propAddress} />
            </div>

            {/* Optional Google Maps Location Link */}
            <div>
              <label
                htmlFor="prop-google-maps"
                className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]"
              >
                Google Maps Location Link{' '}
                <span className="font-normal text-[#64748B]">(Optional · Share on WhatsApp)</span>
              </label>
              <input
                id="prop-google-maps"
                type="url"
                value={propGoogleMapsUrl}
                onChange={(e) => {
                  setPropGoogleMapsUrl(e.target.value);
                  if (errors.propGoogleMapsUrl) {
                    setErrors((prev) => ({ ...prev, propGoogleMapsUrl: undefined }));
                  }
                }}
                placeholder="https://maps.app.goo.gl/... or Google Maps link"
                className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[13.5px] text-[#0F172A]"
              />
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const generated = buildGoogleMapsSearchUrl({
                      name: propName,
                      address: propAddress,
                      locality: propLocality,
                      city: propCity,
                    });
                    setPropGoogleMapsUrl(generated);
                    setErrors((prev) => ({ ...prev, propGoogleMapsUrl: undefined }));
                  }}
                  className="inline-flex items-center gap-1 rounded-[7px] border border-[#BFDBFE] bg-[#EFF6FF] px-2.5 py-1 text-[11.5px] font-semibold text-[#1D4ED8] hover:bg-[#DBEAFE] transition-colors"
                >
                  <MapPin className="h-3 w-3" />
                  <span>Auto-fill from Address</span>
                </button>
                <a
                  href={buildGoogleMapsSearchUrl({
                    name: propName,
                    address: propAddress,
                    locality: propLocality,
                    city: propCity,
                  })}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-[7px] border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11.5px] font-semibold text-[#475569] hover:bg-[#F8F9FB] hover:text-[#0F172A] transition-colors"
                >
                  <span>Find Pin on Google Maps</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
              <FieldError error={errors.propGoogleMapsUrl} />
              <p className="mt-1 text-[11px] text-[#64748B]">
                Paste a Google Maps share link or auto-fill from address to share the location directly on WhatsApp.
              </p>
            </div>

            {/* Optional Property Cover Photo */}
            <div>
              <span className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
                Property Cover Photo <span className="font-normal text-[#64748B]">(Optional)</span>
              </span>
              {propPhotoDraft ? (
                <div className="relative overflow-hidden rounded-[12px] border border-[#E2E8F0]">
                  <img
                    src={propPhotoDraft.previewUrl}
                    alt="Property cover preview"
                    className="h-36 w-full object-cover"
                  />
                  <div className="flex items-center justify-between gap-2 bg-[#F8FAFC] px-3 py-2">
                    <span className="truncate text-[12px] font-medium text-[#334155]">
                      {propPhotoDraft.file.name}
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <label className="cursor-pointer rounded-[6px] border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#1D4ED8] hover:bg-[#EFF6FF]">
                        Change
                        <input
                          type="file"
                          accept="image/*"
                          onChange={handleSelectPropertyCoverPhoto}
                          className="hidden"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          URL.revokeObjectURL(propPhotoDraft.previewUrl);
                          setPropPhotoDraft(null);
                        }}
                        className="rounded-[6px] border border-[#FECACA] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#DC2626] hover:bg-[#FEF2F2]"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <label className="flex cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-4 py-4 text-[13px] font-semibold text-[#1D4ED8] hover:bg-[#EFF6FF] transition-colors">
                  <Camera className="h-4 w-4" />
                  <span>Add Property Exterior Photo</span>
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleSelectPropertyCoverPhoto}
                    className="hidden"
                  />
                </label>
              )}
              <p className="mt-1 text-[11px] text-[#64748B]">
                Shown on property cards and ready to attach when replying to tenant enquiries.
              </p>
            </div>
          </>
        ) : (
          <>
            <div>
              <label htmlFor="unit-prop" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
                Estate / Property
              </label>
              <select
                id="unit-prop"
                value={propertyId}
                onChange={(e) => setPropertyId(e.target.value)}
                className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A]"
              >
                {properties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.city})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="unit-code" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
                Unit Code <span className="text-[#DC2626]">*</span>
              </label>
              <input
                id="unit-code"
                type="text"
                value={unitCode}
                onChange={(e) => {
                  setUnitCode(e.target.value);
                  if (e.target.value.trim().length >= 2) {
                    setErrors((prev) => ({ ...prev, unitCode: undefined }));
                  }
                }}
                placeholder="e.g. BLR-304"
                aria-invalid={Boolean(errors.unitCode)}
                className={`asset-input-field h-12 w-full rounded-[8px] border bg-white px-4 text-[14px] text-[#0F172A] ${
                  errors.unitCode ? 'border-[#DC2626]' : 'border-[#E2E8F0]'
                }`}
              />
              <FieldError error={errors.unitCode} />
            </div>

            <IndianCurrencyInput
              id="unit-rent"
              label="Asking Monthly Rent"
              value={monthlyRent}
              onChange={(val) => {
                setMonthlyRent(val);
                if (val > 0) setErrors((prev) => ({ ...prev, rent: undefined }));
              }}
              required
              error={errors.rent}
            />

            <IndianCurrencyInput
              id="unit-maint"
              label="Society Maintenance"
              value={monthlyMaintenance}
              onChange={setMonthlyMaintenance}
            />

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="unit-meter" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
                  Electricity Meter Number
                </label>
                <input
                  id="unit-meter"
                  type="text"
                  value={meterNumber}
                  onChange={(e) => setMeterNumber(e.target.value)}
                  placeholder="Optional meter ID"
                  className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A]"
                />
              </div>
              <div>
                <label htmlFor="unit-due-day" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
                  Monthly Rent Due Day (1–31)
                </label>
                <input
                  id="unit-due-day"
                  type="number"
                  min={1}
                  max={31}
                  value={dueDayInput}
                  onChange={(e) => {
                    setDueDayInput(e.target.value);
                    setErrors((prev) => ({ ...prev, dueDay: undefined }));
                  }}
                  aria-invalid={Boolean(errors.dueDay)}
                  className={`asset-input-field h-12 w-full rounded-[8px] border bg-white px-4 text-[14px] text-[#0F172A] tabular-nums ${
                    errors.dueDay ? 'border-[#DC2626]' : 'border-[#E2E8F0]'
                  }`}
                />
                <FieldError error={errors.dueDay} />
              </div>
            </div>

            {/* Optional Unit Photos */}
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[#0F172A]">
                  Unit Photos{' '}
                  <span className="font-normal text-[#64748B]">
                    (Optional · {unitPhotoDrafts.length}/{MAX_UNIT_PHOTOS})
                  </span>
                </span>
                {unitPhotoDrafts.length < MAX_UNIT_PHOTOS && (
                  <label className="inline-flex cursor-pointer items-center gap-1 text-[12px] font-semibold text-[#1D4ED8] hover:underline">
                    <ImagePlus className="h-3.5 w-3.5" />
                    <span>Add Photos</span>
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={handleSelectUnitDraftPhotos}
                      className="hidden"
                    />
                  </label>
                )}
              </div>

              {unitPhotoDrafts.length === 0 ? (
                <label className="flex cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-4 py-4 text-[13px] font-semibold text-[#1D4ED8] hover:bg-[#EFF6FF] transition-colors">
                  <ImagePlus className="h-4 w-4" />
                  <span>Upload Unit Room Photos (Up to {MAX_UNIT_PHOTOS})</span>
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    onChange={handleSelectUnitDraftPhotos}
                    className="hidden"
                  />
                </label>
              ) : (
                <div className="grid grid-cols-2 gap-2.5">
                  {unitPhotoDrafts.map((draft) => (
                    <div
                      key={draft.id}
                      className="relative overflow-hidden rounded-[10px] border border-[#E2E8F0] bg-white"
                    >
                      <div className="aspect-[4/3] w-full bg-[#F1F5F9]">
                        <img
                          src={draft.previewUrl}
                          alt={draft.caption}
                          className="h-full w-full object-cover"
                        />
                      </div>
                      <button
                        type="button"
                        aria-label="Remove photo"
                        onClick={() => {
                          URL.revokeObjectURL(draft.previewUrl);
                          setUnitPhotoDrafts((prev) => prev.filter((x) => x.id !== draft.id));
                        }}
                        className="absolute top-1.5 right-1.5 inline-flex h-6 w-6 items-center justify-center rounded-full bg-slate-900/70 text-white hover:bg-[#DC2626]"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                      <div className="p-1.5">
                        <input
                          type="text"
                          value={draft.caption}
                          onChange={(e) =>
                            setUnitPhotoDrafts((prev) =>
                              prev.map((x) =>
                                x.id === draft.id ? { ...x, caption: e.target.value } : x
                              )
                            )
                          }
                          placeholder="Room label"
                          className="h-8 w-full rounded-[6px] border border-[#E2E8F0] bg-[#F8FAFC] px-2 text-[11px] font-medium text-[#0F172A]"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <p className="mt-1 text-[11px] text-[#64748B]">
                Share these photos directly via WhatsApp or Photo Brochure PDF with prospective tenants.
              </p>
            </div>
          </>
        )}
      </form>
    </BottomSheet>
  );
};

/* ============================================================================
 * 6. ADD EXPENSE / UTILITY BILL SHEET
 * ========================================================================== */
const VENDOR_CATEGORIES = [
  'Paint',
  'Electrical',
  'Electricity Bill',
  'Plumbing',
  'Society Maintenance',
  'Other',
] as const;

interface AddExpenseSheetProps {
  isOpen: boolean;
  onClose: () => void;
  units: Unit[];
  defaultGstRate?: GstRateOption;
  onSubmit: (payload: {
    unitId: string;
    entryType: 'Utility Bill' | 'Maintenance Expense';
    payee: string;
    vendorCategory: string;
    vendorCategoryComments: string;
    amount: number;
    gstRate: GstRateOption;
    gstMode: GstCalculationMode;
    mode: PaymentMode;
    notes: string;
  }) => Promise<void> | void;
}

export const AddExpenseSheet: React.FC<AddExpenseSheetProps> = ({
  isOpen,
  onClose,
  units,
  defaultGstRate = 0,
  onSubmit,
}) => {
  const [unitId, setUnitId] = useState(units[0]?.id ?? '');
  const [entryType, setEntryType] = useState<'Utility Bill' | 'Maintenance Expense'>('Utility Bill');
  const [vendorCategory, setVendorCategory] = useState<string>('Electricity Bill');
  const [vendorCategoryComments, setVendorCategoryComments] = useState('');
  const [payee, setPayee] = useState('');
  const [amount, setAmount] = useState(0);
  const [gstRate, setGstRate] = useState<GstRateOption>(normalizeGstRate(defaultGstRate));
  const [gstMode, setGstMode] = useState<GstCalculationMode>('exclusive');
  const [mode, setMode] = useState<PaymentMode>('UPI');
  const [notes, setNotes] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errors, setErrors] = useState<{
    payee?: string;
    categoryComments?: string;
    amount?: string;
  }>({});

  const initExpenseRef = useRef(false);
  useEffect(() => {
    if (!isOpen) {
      initExpenseRef.current = false;
      return;
    }
    if (initExpenseRef.current) return;
    initExpenseRef.current = true;

    setUnitId(units[0]?.id ?? '');
    setEntryType('Utility Bill');
    setVendorCategory('Electricity Bill');
    setVendorCategoryComments('');
    setPayee('');
    setAmount(0);
    setGstRate(normalizeGstRate(defaultGstRate));
    setGstMode('exclusive');
    setNotes('');
    setMode('UPI');
    setIsSubmitting(false);
    setErrors({});
  }, [isOpen, units, defaultGstRate]);

  const expenseGstBreakdown = useMemo(
    () => calculateGstBreakdown(amount, gstRate, gstMode),
    [amount, gstRate, gstMode]
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    const nextErrors: { payee?: string; categoryComments?: string; amount?: string } = {};
    if (payee.trim().length < 2) {
      nextErrors.payee = 'Enter payee or vendor name.';
    }
    if (vendorCategory === 'Other' && vendorCategoryComments.trim().length < 2) {
      nextErrors.categoryComments = 'Please specify the category in comments.';
    }
    if (amount <= 0) {
      nextErrors.amount = 'Bill amount must be greater than ₹0.';
    }
    setErrors(nextErrors);
    if (!unitId || Object.keys(nextErrors).length > 0) return;

    setIsSubmitting(true);
    try {
      await onSubmit({
        unitId,
        entryType,
        payee: payee.trim(),
        vendorCategory,
        vendorCategoryComments:
          vendorCategory === 'Other' ? vendorCategoryComments.trim() : '',
        amount,
        gstRate,
        gstMode,
        mode,
        notes: notes.trim(),
      });
      onClose();
    } catch {
      // Error toast shown by parent
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title="Log Utility or Expense"
      subtitle="Track electricity bills, paint, electrical, plumbing, or maintenance"
      footer={
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onClose}
            className="h-12 flex-1 rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] font-semibold text-[#0F172A]"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="add-expense-form"
            disabled={isSubmitting || !unitId}
            className="h-12 flex-1 rounded-[8px] bg-[#1D4ED8] px-4 text-[14px] font-semibold text-white hover:bg-[#1E40AF] disabled:bg-[#F1F4F8] disabled:text-[#94A3B8]"
          >
            {isSubmitting
              ? 'Saving...'
              : amount > 0
                ? `Save ${formatINR(expenseGstBreakdown.totalWithGst)}`
                : 'Save Entry'}
          </button>
        </div>
      }
    >
      <form id="add-expense-form" onSubmit={handleSubmit} noValidate className="space-y-4">
        {units.length === 0 && (
          <div className="rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] p-3 text-[12px] text-[#92400E]">
            <strong>No rental units found.</strong> Add a property and rental unit first before logging expenses.
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          {(['Utility Bill', 'Maintenance Expense'] as const).map((type) => (
            <button
              key={type}
              type="button"
              onClick={() => {
                setEntryType(type);
                if (type === 'Utility Bill') {
                  setVendorCategory('Electricity Bill');
                } else if (vendorCategory === 'Electricity Bill') {
                  setVendorCategory('Plumbing');
                }
              }}
              className={`h-11 rounded-[8px] border text-[13px] font-semibold transition-colors ${
                entryType === type
                  ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]'
                  : 'border-[#E2E8F0] bg-white text-[#475569]'
              }`}
            >
              {type}
            </button>
          ))}
        </div>

        <div>
          <label htmlFor="exp-unit" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Unit
          </label>
          <select
            id="exp-unit"
            value={unitId}
            disabled={units.length === 0}
            onChange={(e) => setUnitId(e.target.value)}
            className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A] disabled:bg-[#F8F9FB] disabled:text-[#94A3B8]"
          >
            {units.length === 0 ? (
              <option value="">No units available</option>
            ) : (
              units.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.unitCode} — {u.title}
                </option>
              ))
            )}
          </select>
        </div>

        <div>
          <label htmlFor="exp-category" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Payee / Vendor Category
          </label>
          <select
            id="exp-category"
            value={vendorCategory}
            onChange={(e) => {
              setVendorCategory(e.target.value);
              if (e.target.value !== 'Other') {
                setErrors((prev) => ({ ...prev, categoryComments: undefined }));
              }
            }}
            className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A]"
          >
            {VENDOR_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>
        </div>

        {vendorCategory === 'Other' && (
          <div>
            <label htmlFor="exp-category-comments" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
              Comments (Specify Category) <span className="text-[#DC2626]">*</span>
            </label>
            <input
              id="exp-category-comments"
              type="text"
              value={vendorCategoryComments}
              onChange={(e) => {
                setVendorCategoryComments(e.target.value);
                if (e.target.value.trim().length >= 2) {
                  setErrors((prev) => ({ ...prev, categoryComments: undefined }));
                }
              }}
              placeholder="e.g. Carpentry, Pest Control, Elevator Repair"
              aria-invalid={Boolean(errors.categoryComments)}
              className={`asset-input-field h-12 w-full rounded-[8px] border bg-white px-4 text-[14px] text-[#0F172A] ${
                errors.categoryComments ? 'border-[#DC2626]' : 'border-[#E2E8F0]'
              }`}
            />
            <FieldError error={errors.categoryComments} />
          </div>
        )}

        <div>
          <label htmlFor="exp-payee" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Payee / Vendor Name <span className="text-[#DC2626]">*</span>
          </label>
          <input
            id="exp-payee"
            type="text"
            value={payee}
            placeholder={
              entryType === 'Utility Bill'
                ? 'e.g. BESCOM Electricity'
                : 'e.g. Rajesh Plumbing Services'
            }
            onChange={(e) => {
              setPayee(e.target.value);
              if (e.target.value.trim().length >= 2) {
                setErrors((prev) => ({ ...prev, payee: undefined }));
              }
            }}
            aria-invalid={Boolean(errors.payee)}
            className={`asset-input-field h-12 w-full rounded-[8px] border bg-white px-4 text-[14px] text-[#0F172A] ${
              errors.payee ? 'border-[#DC2626]' : 'border-[#E2E8F0]'
            }`}
          />
          <FieldError error={errors.payee} />
        </div>

        <IndianCurrencyInput
          id="exp-amount"
          label={
            gstRate > 0 && gstMode === 'inclusive'
              ? 'Bill Amount (Including GST)'
              : 'Base Amount (Excluding GST)'
          }
          value={amount}
          onChange={(val) => {
            setAmount(val);
            if (val > 0) setErrors((prev) => ({ ...prev, amount: undefined }));
          }}
          required
          error={errors.amount}
        />

        <div className="space-y-2.5">
          <div>
            <label htmlFor="exp-gst-rate" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
              GST Applicable
            </label>
            <select
              id="exp-gst-rate"
              value={gstRate}
              onChange={(e) => setGstRate(normalizeGstRate(e.target.value))}
              className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] font-medium text-[#0F172A]"
            >
              {GST_DROPDOWN_OPTIONS.map((opt) => (
                <option key={opt.rate} value={opt.rate}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {gstRate > 0 && (
            <div>
              <label className="mb-1.5 block text-[12px] font-semibold text-[#0F172A]">
                Amount Calculation Mode
              </label>
              <div className="grid grid-cols-2 gap-2">
                {GST_CALCULATION_MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setGstMode(opt.value)}
                    className={`rounded-[8px] border px-3 py-2 text-left transition-colors ${
                      gstMode === opt.value
                        ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]'
                        : 'border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F8F9FB]'
                    }`}
                  >
                    <div className="text-[12.5px] font-semibold">{opt.label}</div>
                    <div className="text-[10.5px] opacity-80">{opt.hint}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {amount > 0 && (
            <div className="grid grid-cols-3 gap-2 rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FB] p-3 text-[12px] tabular-nums">
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                  Without GST
                </div>
                <div className="mt-0.5 font-bold text-[#0F172A]">
                  {formatINR(expenseGstBreakdown.baseAmountWithoutGst)}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                  GST ({expenseGstBreakdown.gstRate}%)
                </div>
                <div className="mt-0.5 font-bold text-[#1D4ED8]">
                  {formatINR(expenseGstBreakdown.gstAmount)}
                </div>
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                  With GST Total
                </div>
                <div className="mt-0.5 font-bold text-[#DC2626]">
                  {formatINR(expenseGstBreakdown.totalWithGst)}
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="exp-mode" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
              Mode
            </label>
            <select
              id="exp-mode"
              value={mode}
              onChange={(e) => setMode(e.target.value as PaymentMode)}
              className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A]"
            >
              <option value="UPI">UPI</option>
              <option value="Bank Transfer">Bank Transfer</option>
              <option value="Cash">Cash</option>
              <option value="Other">Other</option>
              <option value="NEFT">NEFT</option>
              <option value="IMPS">IMPS</option>
              <option value="Cheque">Cheque</option>
            </select>
          </div>
          <div>
            <label htmlFor="exp-notes" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
              Notes
            </label>
            <input
              id="exp-notes"
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional bill details"
              className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A]"
            />
          </div>
        </div>
      </form>
    </BottomSheet>
  );
};

/* ============================================================================
 * 7. ONBOARD TENANT SHEET
 * ========================================================================== */
interface OnboardTenantSheetProps {
  isOpen: boolean;
  onClose: () => void;
  units: Unit[];
  initialUnit: Unit | null;
  defaultGstRate?: GstRateOption;
  onSubmit: (payload: {
    name: string;
    phone: string;
    email: string;
    panNumber: string;
    occupation: string;
    unitId: string;
    monthlyRent: number;
    securityDeposit: number;
    leaseStart: string;
    leaseEnd: string;
    escalationPercent: number;
    gstRate: GstRateOption;
    gstMode: GstCalculationMode;
    agreementFile?: File;
    idProofFile?: File;
  }) => Promise<void> | void;
}

export const OnboardTenantSheet: React.FC<OnboardTenantSheetProps> = ({
  isOpen,
  onClose,
  units,
  initialUnit,
  defaultGstRate = 0,
  onSubmit,
}) => {
  const vacantUnits = useMemo(
    () => units.filter((u) => u.status === 'vacant' && !u.tenantId),
    [units]
  );
  const occupiedInitialUnit = Boolean(
    initialUnit && (initialUnit.status !== 'vacant' || initialUnit.tenantId)
  );
  const defaultUnit =
    initialUnit && initialUnit.status === 'vacant' && !initialUnit.tenantId
      ? initialUnit
      : vacantUnits[0];
  const todayIst = getTodayIstIso();

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [panNumber, setPanNumber] = useState('');
  const [occupation, setOccupation] = useState('');
  const [unitId, setUnitId] = useState(defaultUnit?.id ?? '');
  const [monthlyRent, setMonthlyRent] = useState(defaultUnit?.monthlyRent ?? 0);
  const [gstRate, setGstRate] = useState<GstRateOption>(normalizeGstRate(defaultGstRate));
  const [gstMode, setGstMode] = useState<GstCalculationMode>('exclusive');
  const [securityDeposit, setSecurityDeposit] = useState((defaultUnit?.monthlyRent ?? 0) * 6);
  const [leaseStart, setLeaseStart] = useState(todayIst);
  const [leaseEnd, setLeaseEnd] = useState(addMonthsIso(todayIst, 11));
  const [escalationInput, setEscalationInput] = useState('5');
  const [agreementFile, setAgreementFile] = useState<File | null>(null);
  const [idProofFile, setIdProofFile] = useState<File | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errors, setErrors] = useState<{
    unit?: string;
    name?: string;
    phone?: string;
    email?: string;
    pan?: string;
    rent?: string;
    dates?: string;
    agreement?: string;
    idProof?: string;
  }>({});

  const initOnboardRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isOpen) {
      initOnboardRef.current = null;
      return;
    }
    const key = initialUnit?.id ?? 'default';
    if (initOnboardRef.current === key) return;
    initOnboardRef.current = key;

    const today = getTodayIstIso();
    const target =
      initialUnit && initialUnit.status === 'vacant' && !initialUnit.tenantId
        ? initialUnit
        : vacantUnits[0];
    if (target) {
      setUnitId(target.id);
      setMonthlyRent(target.monthlyRent);
      setSecurityDeposit(target.monthlyRent * 6);
    } else {
      setUnitId('');
      setMonthlyRent(0);
      setSecurityDeposit(0);
    }
    setName('');
    setPhone('');
    setEmail('');
    setPanNumber('');
    setOccupation('');
    setGstRate(normalizeGstRate(defaultGstRate));
    setGstMode('exclusive');
    setLeaseStart(today);
    setLeaseEnd(addMonthsIso(today, 11));
    setEscalationInput('5');
    setAgreementFile(null);
    setIdProofFile(null);
    setIsSubmitting(false);
    setErrors({});
  }, [isOpen, initialUnit, vacantUnits, defaultGstRate]);

  const handleUnitSelect = (id: string) => {
    setUnitId(id);
    setErrors((prev) => ({ ...prev, unit: undefined }));
    const u = vacantUnits.find((item) => item.id === id);
    if (u) {
      setMonthlyRent(u.monthlyRent);
      setSecurityDeposit(u.monthlyRent * 6);
    }
  };

  const rentGstBreakdown = useMemo(
    () => calculateGstBreakdown(monthlyRent, gstRate, gstMode),
    [monthlyRent, gstRate, gstMode]
  );

  const prorationPreview = useMemo(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(leaseStart) || rentGstBreakdown.baseAmountWithoutGst <= 0) {
      return null;
    }
    const cycle = leaseStart.slice(0, 7);
    const res = calculateProratedRentForMoveIn({
      monthlyRentRupees: rentGstBreakdown.baseAmountWithoutGst,
      billingCycle: cycle,
      leaseStartIso: leaseStart,
    });
    if (!res.isProrated) return null;
    const proratedGst = calculateGstBreakdown(res.effectiveRentRupees, gstRate, 'exclusive');
    return { ...res, cycle, proratedGst };
  }, [leaseStart, rentGstBreakdown.baseAmountWithoutGst, gstRate]);

  const handleDocPick = (
    file: File | null,
    setter: (f: File | null) => void,
    field: 'agreement' | 'idProof',
    label: string
  ) => {
    if (!file) {
      setter(null);
      setErrors((prev) => ({ ...prev, [field]: undefined }));
      return;
    }
    if (!ALLOWED_RECEIPT_MIMES.has(file.type)) {
      setter(null);
      setErrors((prev) => ({
        ...prev,
        [field]: `${label} must be a PDF, JPEG, PNG, or WEBP file.`,
      }));
      return;
    }
    if (file.size <= 0 || file.size > MAX_RECEIPT_BYTES) {
      setter(null);
      setErrors((prev) => ({
        ...prev,
        [field]: `${label} must be at most 15 MiB.`,
      }));
      return;
    }
    setter(file);
    setErrors((prev) => ({ ...prev, [field]: undefined }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    const nextErrors: typeof errors = {};

    const selectedVacantUnit = vacantUnits.find((u) => u.id === unitId);
    if (!selectedVacantUnit) {
      nextErrors.unit =
        'Only vacant units can be assigned to a new tenant. Complete Move-Out for occupied units first.';
    }

    if (name.trim().length < 2) {
      nextErrors.name = 'Enter the tenant full name.';
    }
    if (!/^[6-9]\d{9}$/.test(phone)) {
      nextErrors.phone = 'Enter a valid 10-digit Indian mobile number starting with 6–9.';
    }
    const cleanEmail = email.trim();
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      nextErrors.email = 'Enter a valid email address or leave blank.';
    }
    const cleanPan = panNumber.trim().toUpperCase();
    if (cleanPan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(cleanPan)) {
      nextErrors.pan = 'Invalid PAN format (expected e.g. ABCDE1234F).';
    }
    if (monthlyRent <= 0) {
      nextErrors.rent = 'Monthly rent must be greater than ₹0.';
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(leaseStart) || !/^\d{4}-\d{2}-\d{2}$/.test(leaseEnd)) {
      nextErrors.dates = 'Select valid lease start and end dates.';
    } else if (leaseEnd <= leaseStart) {
      nextErrors.dates = 'Lease end date must be after lease start date.';
    }

    setErrors((prev) => ({ ...prev, ...nextErrors }));
    if (!selectedVacantUnit || Object.keys(nextErrors).length > 0 || errors.agreement || errors.idProof) {
      return;
    }

    setIsSubmitting(true);
    try {
      await onSubmit({
        name: name.trim(),
        phone,
        email: cleanEmail,
        panNumber: cleanPan,
        occupation: occupation.trim() || 'Resident',
        unitId: selectedVacantUnit.id,
        monthlyRent: rentGstBreakdown.baseAmountWithoutGst,
        securityDeposit,
        leaseStart,
        leaseEnd,
        escalationPercent: parseEscalationPercent(escalationInput, 100),
        gstRate,
        gstMode,
        agreementFile: agreementFile ?? undefined,
        idProofFile: idProofFile ?? undefined,
      });
      onClose();
    } catch {
      // Error toast shown by parent
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title="Onboard Tenant"
      subtitle="Execute lease, upload agreement copy & ID proof on device"
      footer={
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onClose}
            className="h-12 flex-1 rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] font-semibold text-[#0F172A]"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="onboard-tenant-form"
            disabled={isSubmitting || !unitId || vacantUnits.length === 0}
            className="h-12 flex-1 rounded-[8px] bg-[#1D4ED8] px-4 text-[14px] font-semibold text-white hover:bg-[#1E40AF] disabled:bg-[#F1F4F8] disabled:text-[#94A3B8]"
          >
            {isSubmitting ? 'Saving...' : 'Activate Lease'}
          </button>
        </div>
      }
    >
      <form id="onboard-tenant-form" onSubmit={handleSubmit} noValidate className="space-y-4">
        {units.length === 0 ? (
          <div className="rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] p-3 text-[12px] text-[#92400E]">
            <strong>No rental units available.</strong> Add a property and rental unit first before onboarding a tenant.
          </div>
        ) : vacantUnits.length === 0 ? (
          <div className="rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] p-3 text-[12px] text-[#92400E]">
            <strong>All units are currently rented.</strong> To onboard a new tenant into an occupied unit, complete <strong>Move-Out</strong> for the existing tenant first (or add a new unit).
          </div>
        ) : occupiedInitialUnit && initialUnit ? (
          <div className="rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] p-3 text-[12px] text-[#92400E]">
            <strong>{initialUnit.unitCode} is already rented.</strong> Complete Move-Out for its current tenant first, or choose one of your available vacant units below.
          </div>
        ) : null}

        <div>
          <label htmlFor="ten-unit" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Assign Vacant Unit
          </label>
          <select
            id="ten-unit"
            value={unitId}
            disabled={vacantUnits.length === 0}
            onChange={(e) => handleUnitSelect(e.target.value)}
            className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A] disabled:bg-[#F8F9FB] disabled:text-[#94A3B8]"
          >
            {vacantUnits.length === 0 ? (
              <option value="">No vacant units available</option>
            ) : (
              vacantUnits.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.unitCode} — {u.title} (Vacant)
                </option>
              ))
            )}
          </select>
          <FieldError error={errors.unit} />
          {units.length > vacantUnits.length && vacantUnits.length > 0 && (
            <p className="mt-1 text-[11px] text-[#64748B]">
              Already rented units are hidden so existing leases cannot be overwritten.
            </p>
          )}
        </div>

        <div>
          <label htmlFor="ten-name" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Full Name <span className="text-[#DC2626]">*</span>
          </label>
          <input
            id="ten-name"
            type="text"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (e.target.value.trim().length >= 2) {
                setErrors((prev) => ({ ...prev, name: undefined }));
              }
            }}
            placeholder="e.g. Meenakshi Iyer"
            aria-invalid={Boolean(errors.name)}
            className={`asset-input-field h-12 w-full rounded-[8px] border bg-white px-4 text-[14px] text-[#0F172A] ${
              errors.name ? 'border-[#DC2626]' : 'border-[#E2E8F0]'
            }`}
          />
          <FieldError error={errors.name} />
        </div>

        <IndianPhoneInput
          id="ten-phone"
          label="Mobile Number"
          value={phone}
          onChange={(digits) => {
            setPhone(digits);
            if (/^[6-9]\d{9}$/.test(digits)) {
              setErrors((prev) => ({ ...prev, phone: undefined }));
            }
          }}
          onContactPicked={(contact) => {
            if (!name.trim() && contact.name) {
              setName(contact.name);
              setErrors((prev) => ({ ...prev, name: undefined }));
            }
            if (!email.trim() && contact.email) {
              setEmail(contact.email);
              setErrors((prev) => ({ ...prev, email: undefined }));
            }
          }}
          required
          error={errors.phone}
        />

        <div>
          <label htmlFor="ten-email" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Email Address <span className="font-normal text-[#64748B]">(Optional)</span>
          </label>
          <input
            id="ten-email"
            type="email"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              setErrors((prev) => ({ ...prev, email: undefined }));
            }}
            placeholder="e.g. meenakshi@example.com"
            aria-invalid={Boolean(errors.email)}
            className={`asset-input-field h-12 w-full rounded-[8px] border bg-white px-4 text-[14px] text-[#0F172A] ${
              errors.email ? 'border-[#DC2626]' : 'border-[#E2E8F0]'
            }`}
          />
          <FieldError error={errors.email} />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="ten-pan" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
              PAN Number
            </label>
            <input
              id="ten-pan"
              type="text"
              maxLength={10}
              value={panNumber}
              onChange={(e) => {
                const next = e.target.value.toUpperCase();
                setPanNumber(next);
                if (!next || /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(next)) {
                  setErrors((prev) => ({ ...prev, pan: undefined }));
                }
              }}
              placeholder="ABCDE1234F"
              aria-invalid={Boolean(errors.pan)}
              className={`asset-input-field h-12 w-full rounded-[8px] border bg-white px-3.5 text-[14px] text-[#0F172A] uppercase tabular-nums ${
                errors.pan ? 'border-[#DC2626]' : 'border-[#E2E8F0]'
              }`}
            />
            <FieldError error={errors.pan} />
          </div>

          <div>
            <label htmlFor="ten-occ" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
              Occupation
            </label>
            <input
              id="ten-occ"
              type="text"
              value={occupation}
              onChange={(e) => setOccupation(e.target.value)}
              placeholder="e.g. Architect"
              className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3.5 text-[14px] text-[#0F172A]"
            />
          </div>
        </div>

        <IndianCurrencyInput
          id="ten-rent"
          label={
            gstRate > 0 && gstMode === 'inclusive'
              ? 'Agreed Monthly Rent (Including GST)'
              : 'Agreed Monthly Rent (Excluding GST)'
          }
          value={monthlyRent}
          onChange={(val) => {
            setMonthlyRent(val);
            if (val > 0) setErrors((prev) => ({ ...prev, rent: undefined }));
          }}
          required
          error={errors.rent}
        />

        {/* Tenant GST Rate & Including/Excluding Mode */}
        <div className="space-y-2.5">
          <div>
            <label htmlFor="ten-gst-rate" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
              GST Applicable on Rent
            </label>
            <select
              id="ten-gst-rate"
              value={gstRate}
              onChange={(e) => setGstRate(normalizeGstRate(e.target.value))}
              className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] font-medium text-[#0F172A]"
            >
              {GST_DROPDOWN_OPTIONS.map((opt) => (
                <option key={opt.rate} value={opt.rate}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {gstRate > 0 && (
            <div>
              <label className="mb-1.5 block text-[12px] font-semibold text-[#0F172A]">
                Rent GST Calculation Mode
              </label>
              <div className="grid grid-cols-2 gap-2">
                {GST_CALCULATION_MODE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setGstMode(opt.value)}
                    className={`rounded-[8px] border px-3 py-2 text-left transition-colors ${
                      gstMode === opt.value
                        ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]'
                        : 'border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F8F9FB]'
                    }`}
                  >
                    <div className="text-[12.5px] font-semibold">{opt.label}</div>
                    <div className="text-[10.5px] opacity-80">{opt.hint}</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {monthlyRent > 0 && (
            <div className="rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FB] p-3 text-[12px] tabular-nums space-y-1.5">
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                    Without GST
                  </div>
                  <div className="mt-0.5 font-bold text-[#0F172A]">
                    {formatINR(rentGstBreakdown.baseAmountWithoutGst)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                    GST ({rentGstBreakdown.gstRate}%)
                  </div>
                  <div className="mt-0.5 font-bold text-[#1D4ED8]">
                    {formatINR(rentGstBreakdown.gstAmount)}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                    With GST Total
                  </div>
                  <div className="mt-0.5 font-bold text-[#059669]">
                    {formatINR(rentGstBreakdown.totalWithGst)}
                  </div>
                </div>
              </div>
              {rentGstBreakdown.gstApplicable && (
                <div className="border-t border-[#E2E8F0] pt-1.5 text-[11px] text-[#64748B]">
                  CGST ({rentGstBreakdown.gstRate / 2}%): {formatINR(rentGstBreakdown.cgstAmount)} · SGST ({rentGstBreakdown.gstRate / 2}%): {formatINR(rentGstBreakdown.sgstAmount)}
                </div>
              )}
            </div>
          )}
        </div>

        <div>
          <IndianCurrencyInput
            id="ten-dep"
            label="Security Deposit"
            value={securityDeposit}
            onChange={setSecurityDeposit}
            required
          />
          <p className="mt-1 text-[11px] text-[#64748B]">
            Held separately as a refundable deposit — excluded from monthly rent dues.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="ten-start" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
              Move-In / Lease Start
            </label>
            <input
              id="ten-start"
              type="date"
              value={leaseStart}
              onChange={(e) => {
                setLeaseStart(e.target.value);
                setErrors((prev) => ({ ...prev, dates: undefined }));
              }}
              className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[13px] text-[#0F172A] tabular-nums"
            />
          </div>
          <div>
            <label htmlFor="ten-end" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
              Lease End
            </label>
            <input
              id="ten-end"
              type="date"
              value={leaseEnd}
              onChange={(e) => {
                setLeaseEnd(e.target.value);
                setErrors((prev) => ({ ...prev, dates: undefined }));
              }}
              className={`asset-input-field h-12 w-full rounded-[8px] border bg-white px-3 text-[13px] text-[#0F172A] tabular-nums ${
                errors.dates ? 'border-[#DC2626]' : 'border-[#E2E8F0]'
              }`}
            />
          </div>
        </div>
        <FieldError error={errors.dates} />

        {prorationPreview && (
          <div className="flex items-start gap-2 rounded-[10px] border border-[#BFDBFE] bg-[#EFF6FF] p-3 text-[12px] text-[#1E3A8A] tabular-nums">
            <Info className="h-4 w-4 shrink-0 text-[#1D4ED8] mt-0.5" />
            <span>
              <strong>Prorated First Month ({formatBillingCycleLabel(prorationPreview.cycle)}):</strong>{' '}
              {prorationPreview.occupiedDays} of {prorationPreview.totalDaysInCycle} days ={' '}
              <strong>{formatINR(prorationPreview.effectiveRentRupees)}</strong> base rent
              {prorationPreview.proratedGst.gstApplicable
                ? ` + ${formatINR(prorationPreview.proratedGst.gstAmount)} GST (${prorationPreview.proratedGst.gstRate}%) = ${formatINR(prorationPreview.proratedGst.totalWithGst)} total.`
                : ' due.'}
            </span>
          </div>
        )}

        <div>
          <label htmlFor="ten-esc" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Annual Escalation (%)
          </label>
          <input
            id="ten-esc"
            type="text"
            inputMode="decimal"
            value={escalationInput}
            onChange={(e) => setEscalationInput(sanitizeEscalationInput(e.target.value))}
            placeholder="e.g. 5 or 10"
            className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A] tabular-nums"
          />
        </div>

        {/* Agreement Copy Upload */}
        <div>
          <label className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Agreement Copy <span className="font-normal text-[#64748B]">(Optional · On-device)</span>
          </label>
          {agreementFile ? (
            <div className="flex items-center justify-between gap-2 rounded-[8px] border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-2.5 text-[12px] text-[#065F46]">
              <div className="flex items-center gap-2 min-w-0">
                <FileText className="h-4 w-4 shrink-0" />
                <span className="truncate font-semibold">{agreementFile.name}</span>
              </div>
              <button
                type="button"
                onClick={() => setAgreementFile(null)}
                aria-label="Remove agreement copy"
                className="rounded p-1 hover:bg-[#D1FAE5]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <label
              htmlFor="ten-agreement-file"
              className="flex min-h-[48px] cursor-pointer items-center justify-center gap-2 rounded-[8px] border border-dashed border-[#CBD5E1] bg-[#F8F9FB] px-3 py-2 text-[12px] font-semibold text-[#475569] hover:border-[#1D4ED8] hover:text-[#1D4ED8] transition-colors"
            >
              <UploadCloud className="h-4 w-4" />
              <span>Upload Agreement Copy (PDF, JPG, PNG · max 15 MiB)</span>
              <input
                id="ten-agreement-file"
                type="file"
                accept="application/pdf,image/jpeg,image/png,image/webp"
                onChange={(e) =>
                  handleDocPick(e.target.files?.[0] ?? null, setAgreementFile, 'agreement', 'Agreement Copy')
                }
                className="sr-only"
              />
            </label>
          )}
          <FieldError error={errors.agreement} />
        </div>

        {/* Tenant ID Proof Upload */}
        <div>
          <label className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Tenant ID Proof <span className="font-normal text-[#64748B]">(Optional · On-device)</span>
          </label>
          {idProofFile ? (
            <div className="flex items-center justify-between gap-2 rounded-[8px] border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-2.5 text-[12px] text-[#065F46]">
              <div className="flex items-center gap-2 min-w-0">
                <Paperclip className="h-4 w-4 shrink-0" />
                <span className="truncate font-semibold">{idProofFile.name}</span>
              </div>
              <button
                type="button"
                onClick={() => setIdProofFile(null)}
                aria-label="Remove tenant ID proof"
                className="rounded p-1 hover:bg-[#D1FAE5]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : (
            <label
              htmlFor="ten-idproof-file"
              className="flex min-h-[48px] cursor-pointer items-center justify-center gap-2 rounded-[8px] border border-dashed border-[#CBD5E1] bg-[#F8F9FB] px-3 py-2 text-[12px] font-semibold text-[#475569] hover:border-[#1D4ED8] hover:text-[#1D4ED8] transition-colors"
            >
              <UploadCloud className="h-4 w-4" />
              <span>Upload Tenant ID Proof (PDF, JPG, PNG · max 15 MiB)</span>
              <input
                id="ten-idproof-file"
                type="file"
                accept="application/pdf,image/jpeg,image/png,image/webp"
                onChange={(e) =>
                  handleDocPick(e.target.files?.[0] ?? null, setIdProofFile, 'idProof', 'Tenant ID Proof')
                }
                className="sr-only"
              />
            </label>
          )}
          <FieldError error={errors.idProof} />
        </div>
      </form>
    </BottomSheet>
  );
};

/* ============================================================================
 * 8. CONFIRM DESTRUCTIVE ACTION SHEET
 * ========================================================================== */
interface ConfirmActionSheetProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  message: string;
  detailNote?: string;
  confirmLabel?: string;
  confirmingLabel?: string;
  onConfirm: () => Promise<void> | void;
}

export const ConfirmActionSheet: React.FC<ConfirmActionSheetProps> = ({
  isOpen,
  onClose,
  title,
  subtitle,
  message,
  detailNote,
  confirmLabel = 'Delete',
  confirmingLabel = 'Removing...',
  onConfirm,
}) => {
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (isOpen) setIsSubmitting(false);
  }, [isOpen]);

  const handleConfirm = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await onConfirm();
      onClose();
    } catch {
      // Parent toast shows error
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      subtitle={subtitle}
      footer={
        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            className="h-12 flex-1 rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] disabled:opacity-60 transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={handleConfirm}
            className="inline-flex h-12 flex-1 items-center justify-center gap-1.5 rounded-[8px] bg-[#DC2626] px-4 text-[14px] font-semibold text-white hover:bg-[#B91C1C] disabled:opacity-60 transition-colors"
          >
            <Trash2 className="h-4 w-4" />
            <span>{isSubmitting ? confirmingLabel : confirmLabel}</span>
          </button>
        </div>
      }
    >
      <div className="space-y-3">
        <div className="flex items-start gap-3 rounded-[12px] border border-[#FECACA] bg-[#FEF2F2] p-3.5 text-[13px] leading-5 text-[#991B1B]">
          <AlertTriangle className="h-5 w-5 shrink-0 text-[#DC2626] mt-0.5" />
          <p className="font-medium">{message}</p>
        </div>
        {detailNote && (
          <div className="flex items-start gap-2 rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FB] p-3 text-[12px] leading-4 text-[#475569]">
            <Info className="h-4 w-4 shrink-0 text-[#1D4ED8] mt-0.5" />
            <span>{detailNote}</span>
          </div>
        )}
      </div>
    </BottomSheet>
  );
};

/* ============================================================================
 * 9. EDIT PROPERTY SHEET
 * ========================================================================== */
interface EditPropertySheetProps {
  isOpen: boolean;
  onClose: () => void;
  property: Property | null;
  currentPhoto?: MediaPhoto | null;
  onSubmit: (payload: {
    propertyId: string;
    name: string;
    propertyType: Property['propertyType'];
    locality: string;
    city: Property['city'];
    address: string;
    googleMapsUrl?: string;
    existingPhotoId?: string;
    coverPhotoFile?: File;
    removeCoverPhoto?: boolean;
  }) => Promise<void> | void;
}

export const EditPropertySheet: React.FC<EditPropertySheetProps> = ({
  isOpen,
  onClose,
  property,
  currentPhoto = null,
  onSubmit,
}) => {
  const [name, setName] = useState('');
  const [propertyType, setPropertyType] = useState<Property['propertyType']>('Residential');
  const [city, setCity] = useState<Property['city']>('Bengaluru');
  const [locality, setLocality] = useState('');
  const [address, setAddress] = useState('');
  const [googleMapsUrl, setGoogleMapsUrl] = useState('');
  const [newCoverDraft, setNewCoverDraft] = useState<{ file: File; previewUrl: string } | null>(
    null
  );
  const [removeExistingPhoto, setRemoveExistingPhoto] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errors, setErrors] = useState<{
    name?: string;
    locality?: string;
    address?: string;
    googleMapsUrl?: string;
  }>({});

  const initEditPropRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isOpen || !property) {
      initEditPropRef.current = null;
      return;
    }
    if (initEditPropRef.current === property.id) return;
    initEditPropRef.current = property.id;

    setName(property.name);
    setPropertyType(property.propertyType);
    setCity(CITY_OPTIONS.includes(property.city) ? property.city : 'Other');
    setLocality(property.locality);
    setAddress(property.address);
    setGoogleMapsUrl(property.googleMapsUrl ?? '');
    setNewCoverDraft((prev) => {
      if (prev) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
    setRemoveExistingPhoto(false);
    setIsSubmitting(false);
    setErrors({});
  }, [isOpen, property]);

  if (!property) return null;

  const activePreviewUrl = newCoverDraft
    ? newCoverDraft.previewUrl
    : removeExistingPhoto
      ? ''
      : currentPhoto?.dataUrl || property.imageUrl || '';

  const handleSelectEditCover = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setRemoveExistingPhoto(false);
    setNewCoverDraft((prev) => {
      if (prev) URL.revokeObjectURL(prev.previewUrl);
      return { file, previewUrl: URL.createObjectURL(file) };
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    const nextErrors: typeof errors = {};
    if (name.trim().length < 2) nextErrors.name = 'Enter estate name (min 2 chars).';
    if (locality.trim().length < 2) nextErrors.locality = 'Enter locality.';
    if (address.trim().length < 5) nextErrors.address = 'Enter full postal address.';
    if (!isValidOptionalGoogleMapsUrl(googleMapsUrl)) {
      nextErrors.googleMapsUrl = 'Enter a valid Google Maps link (starting with https://).';
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setIsSubmitting(true);
    try {
      const normalizedMapUrl = normalizeGoogleMapsUrl(googleMapsUrl);
      await onSubmit({
        propertyId: property.id,
        name: name.trim(),
        propertyType,
        locality: locality.trim(),
        city,
        address: address.trim(),
        googleMapsUrl: normalizedMapUrl,
        existingPhotoId: currentPhoto?.id || property.photoId,
        coverPhotoFile: newCoverDraft?.file,
        removeCoverPhoto: removeExistingPhoto && !newCoverDraft,
      });
      onClose();
    } catch {
      // Error toast displayed by parent
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title="Edit Property Estate"
      subtitle={property.name}
      footer={
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onClose}
            className="h-12 flex-1 rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB]"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="edit-property-form"
            disabled={isSubmitting}
            className="h-12 flex-1 rounded-[8px] bg-[#1D4ED8] px-4 text-[14px] font-semibold text-white hover:bg-[#1E40AF] disabled:bg-[#F1F4F8] disabled:text-[#94A3B8]"
          >
            {isSubmitting ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      }
    >
      <form id="edit-property-form" onSubmit={handleSubmit} noValidate className="space-y-4">
        {/* Property Cover Photo */}
        <div>
          <span className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Property Cover Photo
          </span>
          {activePreviewUrl ? (
            <div className="overflow-hidden rounded-[12px] border border-[#E2E8F0]">
              <img
                src={activePreviewUrl}
                alt={`${property.name} cover`}
                className="h-36 w-full object-cover"
              />
              <div className="flex items-center justify-between gap-2 bg-[#F8FAFC] px-3 py-2">
                <span className="truncate text-[12px] font-medium text-[#334155]">
                  {newCoverDraft ? newCoverDraft.file.name : currentPhoto?.caption || 'Property Photo'}
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <label className="cursor-pointer rounded-[6px] border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#1D4ED8] hover:bg-[#EFF6FF]">
                    Replace
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleSelectEditCover}
                      className="hidden"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      if (newCoverDraft) {
                        URL.revokeObjectURL(newCoverDraft.previewUrl);
                        setNewCoverDraft(null);
                      }
                      setRemoveExistingPhoto(true);
                    }}
                    className="rounded-[6px] border border-[#FECACA] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#DC2626] hover:bg-[#FEF2F2]"
                  >
                    Remove
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-4 py-4 text-[13px] font-semibold text-[#1D4ED8] hover:bg-[#EFF6FF] transition-colors">
              <Camera className="h-4 w-4" />
              <span>Upload Property Photo</span>
              <input
                type="file"
                accept="image/*"
                onChange={handleSelectEditCover}
                className="hidden"
              />
            </label>
          )}
        </div>

        <div>
          <label htmlFor="edit-prop-name" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Estate Name <span className="text-[#DC2626]">*</span>
          </label>
          <input
            id="edit-prop-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A]"
          />
          <FieldError error={errors.name} />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="edit-prop-city" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
              City
            </label>
            <select
              id="edit-prop-city"
              value={city}
              onChange={(e) => setCity(e.target.value)}
              className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[14px] text-[#0F172A]"
            >
              {CITY_OPTIONS.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="edit-prop-type" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
              Type
            </label>
            <select
              id="edit-prop-type"
              value={propertyType}
              onChange={(e) => setPropertyType(e.target.value as Property['propertyType'])}
              className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[14px] text-[#0F172A]"
            >
              {(['Residential', 'Commercial', 'Mixed-Use'] as const).map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label htmlFor="edit-prop-locality" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Locality <span className="text-[#DC2626]">*</span>
          </label>
          <input
            id="edit-prop-locality"
            type="text"
            value={locality}
            onChange={(e) => setLocality(e.target.value)}
            className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A]"
          />
          <FieldError error={errors.locality} />
        </div>

        <div>
          <label htmlFor="edit-prop-address" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Postal Address <span className="text-[#DC2626]">*</span>
          </label>
          <input
            id="edit-prop-address"
            type="text"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A]"
          />
          <FieldError error={errors.address} />
        </div>

        <div>
          <label
            htmlFor="edit-prop-google-maps"
            className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]"
          >
            Google Maps Location Link{' '}
            <span className="font-normal text-[#64748B]">(Optional · Share on WhatsApp)</span>
          </label>
          <input
            id="edit-prop-google-maps"
            type="url"
            value={googleMapsUrl}
            onChange={(e) => {
              setGoogleMapsUrl(e.target.value);
              if (errors.googleMapsUrl) {
                setErrors((prev) => ({ ...prev, googleMapsUrl: undefined }));
              }
            }}
            placeholder="https://maps.app.goo.gl/... or Google Maps link"
            className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[13.5px] text-[#0F172A]"
          />
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const generated = buildGoogleMapsSearchUrl({
                  name,
                  address,
                  locality,
                  city,
                });
                setGoogleMapsUrl(generated);
                setErrors((prev) => ({ ...prev, googleMapsUrl: undefined }));
              }}
              className="inline-flex items-center gap-1 rounded-[7px] border border-[#BFDBFE] bg-[#EFF6FF] px-2.5 py-1 text-[11.5px] font-semibold text-[#1D4ED8] hover:bg-[#DBEAFE] transition-colors"
            >
              <MapPin className="h-3 w-3" />
              <span>Auto-fill from Address</span>
            </button>
            <a
              href={buildGoogleMapsSearchUrl({
                name,
                address,
                locality,
                city,
              })}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-[7px] border border-[#E2E8F0] bg-white px-2.5 py-1 text-[11.5px] font-semibold text-[#475569] hover:bg-[#F8F9FB] hover:text-[#0F172A] transition-colors"
            >
              <span>Find Pin on Google Maps</span>
              <ExternalLink className="h-3 w-3" />
            </a>
          </div>
          <FieldError error={errors.googleMapsUrl} />
          <p className="mt-1 text-[11px] text-[#64748B]">
            Shared automatically as a clickable Google Maps link on WhatsApp and enquiry brochures.
          </p>
        </div>
      </form>
    </BottomSheet>
  );
};

/* ============================================================================
 * 10. EDIT UNIT SHEET
 * ========================================================================== */
interface EditUnitSheetProps {
  isOpen: boolean;
  onClose: () => void;
  unit: Unit | null;
  propertyName?: string;
  existingPhotos?: MediaPhoto[];
  onSubmit: (payload: {
    unit: Unit;
    title: string;
    monthlyRent: number;
    monthlyMaintenance: number;
    meterNumber: string;
    dueDayOfMonth: number;
    newPhotoFiles?: Array<{ file: File; caption?: string }>;
    removePhotoIds?: string[];
  }) => Promise<void> | void;
}

export const EditUnitSheet: React.FC<EditUnitSheetProps> = ({
  isOpen,
  onClose,
  unit,
  propertyName,
  existingPhotos = [],
  onSubmit,
}) => {
  const [title, setTitle] = useState('');
  const [monthlyRent, setMonthlyRent] = useState(0);
  const [monthlyMaintenance, setMonthlyMaintenance] = useState(0);
  const [meterNumber, setMeterNumber] = useState('');
  const [dueDayInput, setDueDayInput] = useState('5');
  const [removedPhotoIds, setRemovedPhotoIds] = useState<string[]>([]);
  const [newPhotoDrafts, setNewPhotoDrafts] = useState<
    Array<{ id: string; file: File; previewUrl: string; caption: string }>
  >([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errors, setErrors] = useState<{ title?: string; rent?: string; dueDay?: string }>({});

  const initEditUnitRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isOpen || !unit) {
      initEditUnitRef.current = null;
      return;
    }
    if (initEditUnitRef.current === unit.id) return;
    initEditUnitRef.current = unit.id;

    setTitle(unit.title);
    setMonthlyRent(unit.monthlyRent);
    setMonthlyMaintenance(unit.monthlyMaintenance);
    setMeterNumber(unit.meterNumber);
    setDueDayInput(String(unit.dueDayOfMonth || 5));
    setRemovedPhotoIds([]);
    setNewPhotoDrafts((prev) => {
      prev.forEach((d) => URL.revokeObjectURL(d.previewUrl));
      return [];
    });
    setIsSubmitting(false);
    setErrors({});
  }, [isOpen, unit]);

  if (!unit) return null;

  const keptExistingPhotos = existingPhotos.filter((p) => !removedPhotoIds.includes(p.id));
  const totalPhotoCount = keptExistingPhotos.length + newPhotoDrafts.length;

  const handleSelectEditUnitPhotos = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;
    setNewPhotoDrafts((prev) => {
      const remaining = Math.max(0, MAX_UNIT_PHOTOS - keptExistingPhotos.length - prev.length);
      if (remaining <= 0) return prev;
      const additions = files.slice(0, remaining).map((file, idx) => ({
        id: `${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
        file,
        previewUrl: URL.createObjectURL(file),
        caption:
          UNIT_PHOTO_CAPTION_PRESETS[
            (keptExistingPhotos.length + prev.length + idx) % UNIT_PHOTO_CAPTION_PRESETS.length
          ],
      }));
      return [...prev, ...additions];
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    const nextErrors: typeof errors = {};
    if (title.trim().length < 2) nextErrors.title = 'Enter a unit title (min 2 chars).';
    if (monthlyRent <= 0) nextErrors.rent = 'Monthly rent must be greater than ₹0.';

    let validatedDueDay = 5;
    try {
      const parsedDay = Number(dueDayInput);
      if (dueDayInput.trim() === '' || Number.isNaN(parsedDay)) {
        throw new Error('Enter a valid day of the month (1–31).');
      }
      validatedDueDay = validateDueDayOfMonth(parsedDay);
    } catch (err) {
      nextErrors.dueDay =
        err instanceof Error ? err.message : 'Monthly rent due day must be between 1 and 31.';
    }

    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setIsSubmitting(true);
    try {
      await onSubmit({
        unit,
        title: title.trim(),
        monthlyRent,
        monthlyMaintenance,
        meterNumber: meterNumber.trim(),
        dueDayOfMonth: validatedDueDay,
        newPhotoFiles: newPhotoDrafts.map((d) => ({ file: d.file, caption: d.caption })),
        removePhotoIds: removedPhotoIds,
      });
      onClose();
    } catch {
      // Error toast displayed by parent
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title="Edit Rental Unit"
      subtitle={`${unit.unitCode}${propertyName ? ` · ${propertyName}` : ''}`}
      footer={
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onClose}
            className="h-12 flex-1 rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB]"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="edit-unit-form"
            disabled={isSubmitting}
            className="h-12 flex-1 rounded-[8px] bg-[#1D4ED8] px-4 text-[14px] font-semibold text-white hover:bg-[#1E40AF] disabled:bg-[#F1F4F8] disabled:text-[#94A3B8]"
          >
            {isSubmitting ? 'Saving...' : 'Save Unit'}
          </button>
        </div>
      }
    >
      <form id="edit-unit-form" onSubmit={handleSubmit} noValidate className="space-y-4">
        <div className="flex items-center justify-between rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FB] px-3.5 py-2.5">
          <span className="text-[12px] font-semibold text-[#475569]">Unit Code (Locked)</span>
          <span className="rounded-[6px] bg-white px-2.5 py-1 text-[12px] font-bold text-[#0F172A] border border-[#E2E8F0] tabular-nums">
            {unit.unitCode}
          </span>
        </div>

        <div>
          <label htmlFor="edit-unit-title" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Unit Display Title <span className="text-[#DC2626]">*</span>
          </label>
          <input
            id="edit-unit-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A]"
          />
          <FieldError error={errors.title} />
        </div>

        <IndianCurrencyInput
          id="edit-unit-rent"
          label="Monthly Rent"
          value={monthlyRent}
          onChange={(val) => {
            setMonthlyRent(val);
            if (val > 0) setErrors((prev) => ({ ...prev, rent: undefined }));
          }}
          required
          error={errors.rent}
        />

        <IndianCurrencyInput
          id="edit-unit-maint"
          label="Society Maintenance"
          value={monthlyMaintenance}
          onChange={setMonthlyMaintenance}
        />

        <div>
          <label htmlFor="edit-unit-meter" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Electricity Meter Number
          </label>
          <input
            id="edit-unit-meter"
            type="text"
            value={meterNumber}
            onChange={(e) => setMeterNumber(e.target.value)}
            placeholder="Optional meter ID"
            className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A]"
          />
        </div>

        <div>
          <label htmlFor="edit-unit-due-day" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Monthly Rent Due Day (1–31)
          </label>
          <input
            id="edit-unit-due-day"
            type="number"
            min={1}
            max={31}
            value={dueDayInput}
            onChange={(e) => {
              setDueDayInput(e.target.value);
              setErrors((prev) => ({ ...prev, dueDay: undefined }));
            }}
            aria-invalid={Boolean(errors.dueDay)}
            className={`asset-input-field h-12 w-full rounded-[8px] border bg-white px-4 text-[14px] text-[#0F172A] tabular-nums ${
              errors.dueDay ? 'border-[#DC2626]' : 'border-[#E2E8F0]'
            }`}
          />
          <FieldError error={errors.dueDay} />
        </div>

        {/* Unit Photos Manager */}
        <div className="border-t border-[#EDF2F7] pt-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[13px] font-semibold text-[#0F172A]">
              Unit Photos ({totalPhotoCount}/{MAX_UNIT_PHOTOS})
            </span>
            {totalPhotoCount < MAX_UNIT_PHOTOS && (
              <label className="inline-flex cursor-pointer items-center gap-1 text-[12px] font-semibold text-[#1D4ED8] hover:underline">
                <ImagePlus className="h-3.5 w-3.5" />
                <span>Add Photos</span>
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  onChange={handleSelectEditUnitPhotos}
                  className="hidden"
                />
              </label>
            )}
          </div>

          {totalPhotoCount === 0 ? (
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-[10px] border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-4 py-4 text-[13px] font-semibold text-[#1D4ED8] hover:bg-[#EFF6FF] transition-colors">
              <ImagePlus className="h-4 w-4" />
              <span>Add Unit Photos for Tenant Enquiries</span>
              <input
                type="file"
                accept="image/*"
                multiple
                onChange={handleSelectEditUnitPhotos}
                className="hidden"
              />
            </label>
          ) : (
            <div className="grid grid-cols-2 gap-2.5">
              {keptExistingPhotos.map((photo) => (
                <div
                  key={photo.id}
                  className="relative overflow-hidden rounded-[10px] border border-[#E2E8F0] bg-white"
                >
                  <div className="aspect-[4/3] w-full bg-[#F1F5F9]">
                    <img
                      src={photo.dataUrl}
                      alt={photo.caption || 'Unit photo'}
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove ${photo.caption || 'photo'}`}
                    onClick={() => setRemovedPhotoIds((prev) => [...prev, photo.id])}
                    className="absolute top-1.5 right-1.5 inline-flex h-6 w-6 items-center justify-center rounded-full bg-slate-900/70 text-white hover:bg-[#DC2626]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                  <div className="truncate px-2 py-1.5 text-[11px] font-medium text-[#334155]">
                    {photo.caption || 'Unit Photo'}
                  </div>
                </div>
              ))}

              {newPhotoDrafts.map((draft) => (
                <div
                  key={draft.id}
                  className="relative overflow-hidden rounded-[10px] border border-[#BFDBFE] bg-[#EFF6FF]/40"
                >
                  <div className="aspect-[4/3] w-full bg-[#F1F5F9]">
                    <img
                      src={draft.previewUrl}
                      alt={draft.caption}
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <button
                    type="button"
                    aria-label="Remove new photo"
                    onClick={() => {
                      URL.revokeObjectURL(draft.previewUrl);
                      setNewPhotoDrafts((prev) => prev.filter((x) => x.id !== draft.id));
                    }}
                    className="absolute top-1.5 right-1.5 inline-flex h-6 w-6 items-center justify-center rounded-full bg-slate-900/70 text-white hover:bg-[#DC2626]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                  <div className="p-1.5">
                    <input
                      type="text"
                      value={draft.caption}
                      onChange={(e) =>
                        setNewPhotoDrafts((prev) =>
                          prev.map((x) =>
                            x.id === draft.id ? { ...x, caption: e.target.value } : x
                          )
                        )
                      }
                      placeholder="Room label"
                      className="h-8 w-full rounded-[6px] border border-[#E2E8F0] bg-white px-2 text-[11px] font-medium text-[#0F172A]"
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </form>
    </BottomSheet>
  );
};

/* ============================================================================
 * 11. EDIT TENANT & LEASE SHEET
 * ========================================================================== */
interface EditTenantSheetProps {
  isOpen: boolean;
  onClose: () => void;
  tenant: Tenant | null;
  unit: Unit | null;
  defaultGstRate?: GstRateOption;
  loadPrivateDetails?: (tenantId: string) => Promise<{ panNumber: string; email: string } | null>;
  onOpenTenantDoc?: (docId: string, fileName?: string) => void;
  onSubmit: (payload: {
    tenant: Tenant;
    unit: Unit | null;
    name: string;
    phone: string;
    email: string;
    panNumber: string;
    occupation: string;
    monthlyRent: number;
    securityDeposit: number;
    leaseStart: string;
    leaseEnd: string;
    escalationPercent: number;
    gstRate: GstRateOption;
    gstMode: GstCalculationMode;
    agreementFile?: File;
    idProofFile?: File;
    removeAgreementDoc?: boolean;
    removeIdProofDoc?: boolean;
  }) => Promise<void> | void;
}

export const EditTenantSheet: React.FC<EditTenantSheetProps> = ({
  isOpen,
  onClose,
  tenant,
  unit,
  defaultGstRate = 0,
  loadPrivateDetails,
  onOpenTenantDoc,
  onSubmit,
}) => {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [panNumber, setPanNumber] = useState('');
  const [occupation, setOccupation] = useState('');
  const [monthlyRent, setMonthlyRent] = useState(0);
  const [gstRate, setGstRate] = useState<GstRateOption>(0);
  const [gstMode, setGstMode] = useState<GstCalculationMode>('exclusive');
  const [securityDeposit, setSecurityDeposit] = useState(0);
  const [leaseStart, setLeaseStart] = useState('');
  const [leaseEnd, setLeaseEnd] = useState('');
  const [escalationInput, setEscalationInput] = useState('5');
  const [agreementFile, setAgreementFile] = useState<File | null>(null);
  const [idProofFile, setIdProofFile] = useState<File | null>(null);
  const [removeAgreementDoc, setRemoveAgreementDoc] = useState(false);
  const [removeIdProofDoc, setRemoveIdProofDoc] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errors, setErrors] = useState<{
    name?: string;
    phone?: string;
    email?: string;
    pan?: string;
    rent?: string;
    dates?: string;
    agreement?: string;
    idProof?: string;
  }>({});

  const initEditTenantRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isOpen || !tenant) {
      initEditTenantRef.current = null;
      return;
    }
    if (initEditTenantRef.current === tenant.id) return;
    initEditTenantRef.current = tenant.id;

    setName(tenant.name);
    setPhone(tenant.phone.replace(/\D/g, '').slice(-10));
    const initialPan =
      tenant.panNumber && tenant.panNumber !== 'RESTRICTED' && tenant.panNumber !== 'NOTSET000X'
        ? tenant.panNumber
        : '';
    setPanNumber(initialPan);
    setEmail(tenant.email || '');
    setOccupation(tenant.occupation || '');
    const initRate: GstRateOption =
      tenant.gstRate !== undefined
        ? normalizeGstRate(tenant.gstRate)
        : normalizeGstRate(defaultGstRate);
    const initMode: GstCalculationMode = normalizeGstCalculationMode(tenant.gstMode);
    setGstRate(initRate);
    setGstMode(initMode);
    const baseUnitRent = unit?.monthlyRent ?? 0;
    setMonthlyRent(
      initMode === 'inclusive' && initRate > 0 && baseUnitRent > 0
        ? calculateGstBreakdown(baseUnitRent, initRate, 'exclusive').totalWithGst
        : baseUnitRent
    );
    setSecurityDeposit(unit?.securityDeposit ?? 0);
    setLeaseStart(tenant.leaseStart || '');
    setLeaseEnd(tenant.leaseEnd || '');
    setEscalationInput(String(tenant.escalationPercent ?? 5));
    setAgreementFile(null);
    setIdProofFile(null);
    setRemoveAgreementDoc(false);
    setRemoveIdProofDoc(false);
    setIsSubmitting(false);
    setErrors({});

    let cancelled = false;
    if (loadPrivateDetails) {
      loadPrivateDetails(tenant.id).then((details) => {
        if (cancelled || !details) return;
        if (details.panNumber) setPanNumber(details.panNumber);
        if (details.email) setEmail(details.email);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [isOpen, tenant, unit, defaultGstRate, loadPrivateDetails]);

  const editRentGstBreakdown = useMemo(
    () => calculateGstBreakdown(monthlyRent, gstRate, gstMode),
    [monthlyRent, gstRate, gstMode]
  );

  const editProrationPreview = useMemo(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(leaseStart) || editRentGstBreakdown.baseAmountWithoutGst <= 0) {
      return null;
    }
    const cycle = leaseStart.slice(0, 7);
    const res = calculateProratedRentForMoveIn({
      monthlyRentRupees: editRentGstBreakdown.baseAmountWithoutGst,
      billingCycle: cycle,
      leaseStartIso: leaseStart,
    });
    if (!res.isProrated) return null;
    const proratedGst = calculateGstBreakdown(res.effectiveRentRupees, gstRate, 'exclusive');
    return { ...res, cycle, proratedGst };
  }, [leaseStart, editRentGstBreakdown.baseAmountWithoutGst, gstRate]);

  if (!tenant) return null;

  const handleDocPick = (
    file: File | null,
    setter: (f: File | null) => void,
    clearRemoveFlag: () => void,
    field: 'agreement' | 'idProof',
    label: string
  ) => {
    if (!file) {
      setter(null);
      setErrors((prev) => ({ ...prev, [field]: undefined }));
      return;
    }
    if (!ALLOWED_RECEIPT_MIMES.has(file.type)) {
      setter(null);
      setErrors((prev) => ({
        ...prev,
        [field]: `${label} must be a PDF, JPEG, PNG, or WEBP file.`,
      }));
      return;
    }
    if (file.size <= 0 || file.size > MAX_RECEIPT_BYTES) {
      setter(null);
      setErrors((prev) => ({
        ...prev,
        [field]: `${label} must be at most 15 MiB.`,
      }));
      return;
    }
    setter(file);
    clearRemoveFlag();
    setErrors((prev) => ({ ...prev, [field]: undefined }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    const nextErrors: typeof errors = {};
    if (name.trim().length < 2) nextErrors.name = 'Enter the tenant full name.';
    if (!/^[6-9]\d{9}$/.test(phone)) {
      nextErrors.phone = 'Enter a valid 10-digit Indian mobile number starting with 6–9.';
    }
    const cleanEmail = email.trim();
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      nextErrors.email = 'Enter a valid email address or leave blank.';
    }
    const cleanPan = panNumber.trim().toUpperCase();
    if (cleanPan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(cleanPan)) {
      nextErrors.pan = 'Invalid PAN format (expected e.g. ABCDE1234F).';
    }
    if (unit && monthlyRent <= 0) {
      nextErrors.rent = 'Monthly rent must be greater than ₹0.';
    }
    const hasStart = leaseStart.trim().length > 0;
    const hasEnd = leaseEnd.trim().length > 0;
    if (unit && (!hasStart || !hasEnd)) {
      nextErrors.dates = 'Select both move-in / lease start and lease end dates.';
    } else if (
      (hasStart && !/^\d{4}-\d{2}-\d{2}$/.test(leaseStart)) ||
      (hasEnd && !/^\d{4}-\d{2}-\d{2}$/.test(leaseEnd))
    ) {
      nextErrors.dates = 'Select valid lease start and end dates.';
    } else if (hasStart && hasEnd && leaseEnd <= leaseStart) {
      nextErrors.dates = 'Lease end date must be after move-in / lease start date.';
    }

    setErrors((prev) => ({ ...prev, ...nextErrors }));
    if (Object.keys(nextErrors).length > 0 || errors.agreement || errors.idProof) return;

    setIsSubmitting(true);
    try {
      await onSubmit({
        tenant,
        unit,
        name: name.trim(),
        phone,
        email: cleanEmail,
        panNumber: cleanPan,
        occupation: occupation.trim() || 'Resident',
        monthlyRent: editRentGstBreakdown.baseAmountWithoutGst,
        securityDeposit,
        leaseStart,
        leaseEnd,
        escalationPercent: parseEscalationPercent(escalationInput, 100),
        gstRate,
        gstMode,
        agreementFile: agreementFile ?? undefined,
        idProofFile: idProofFile ?? undefined,
        removeAgreementDoc,
        removeIdProofDoc,
      });
      onClose();
    } catch {
      // Error toast displayed by parent
    } finally {
      setIsSubmitting(false);
    }
  };

  const hasSavedAgreement = Boolean(tenant.agreementDocId && !removeAgreementDoc && !agreementFile);
  const hasSavedIdProof = Boolean(tenant.idProofDocId && !removeIdProofDoc && !idProofFile);

  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title="Edit Tenant & Lease"
      subtitle={`${tenant.name}${unit ? ` · ${unit.unitCode}` : ''}`}
      footer={
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onClose}
            className="h-12 flex-1 rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB]"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="edit-tenant-form"
            disabled={isSubmitting}
            className="h-12 flex-1 rounded-[8px] bg-[#1D4ED8] px-4 text-[14px] font-semibold text-white hover:bg-[#1E40AF] disabled:bg-[#F1F4F8] disabled:text-[#94A3B8]"
          >
            {isSubmitting ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      }
    >
      <form id="edit-tenant-form" onSubmit={handleSubmit} noValidate className="space-y-4">
        <div>
          <label htmlFor="edit-ten-name" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Full Name <span className="text-[#DC2626]">*</span>
          </label>
          <input
            id="edit-ten-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A]"
          />
          <FieldError error={errors.name} />
        </div>

        <IndianPhoneInput
          id="edit-ten-phone"
          label="Mobile Number"
          value={phone}
          onChange={(digits) => {
            setPhone(digits);
            if (/^[6-9]\d{9}$/.test(digits)) {
              setErrors((prev) => ({ ...prev, phone: undefined }));
            }
          }}
          onContactPicked={(contact) => {
            if (!name.trim() && contact.name) {
              setName(contact.name);
              setErrors((prev) => ({ ...prev, name: undefined }));
            }
            if (!email.trim() && contact.email) {
              setEmail(contact.email);
              setErrors((prev) => ({ ...prev, email: undefined }));
            }
          }}
          required
          error={errors.phone}
        />

        <div>
          <label htmlFor="edit-ten-occ" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Occupation
          </label>
          <input
            id="edit-ten-occ"
            type="text"
            value={occupation}
            onChange={(e) => setOccupation(e.target.value)}
            className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3.5 text-[14px] text-[#0F172A]"
          />
        </div>

        <div>
          <label htmlFor="edit-ten-email" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Email Address <span className="font-normal text-[#64748B]">(Optional)</span>
          </label>
          <input
            id="edit-ten-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="tenant@example.com"
            className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A]"
          />
          <FieldError error={errors.email} />
        </div>

        <div>
          <label htmlFor="edit-ten-pan" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            PAN Number <span className="font-normal text-[#64748B]">(Optional)</span>
          </label>
          <input
            id="edit-ten-pan"
            type="text"
            maxLength={10}
            value={panNumber}
            onChange={(e) => setPanNumber(e.target.value.toUpperCase())}
            placeholder="ABCDE1234F"
            className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] uppercase text-[#0F172A] tabular-nums"
          />
          <FieldError error={errors.pan} />
        </div>

        {/* Agreement Copy */}
        <div>
          <label className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Agreement Copy
          </label>
          {agreementFile ? (
            <div className="flex items-center justify-between gap-2 rounded-[8px] border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-2.5 text-[12px] text-[#065F46]">
              <div className="flex items-center gap-2 min-w-0">
                <FileText className="h-4 w-4 shrink-0" />
                <span className="truncate font-semibold">{agreementFile.name}</span>
              </div>
              <button
                type="button"
                onClick={() => setAgreementFile(null)}
                aria-label="Remove selected agreement copy"
                className="rounded p-1 hover:bg-[#D1FAE5]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : hasSavedAgreement ? (
            <div className="flex items-center justify-between gap-2 rounded-[8px] border border-[#E2E8F0] bg-[#F8F9FB] px-3 py-2.5 text-[12px]">
              <button
                type="button"
                onClick={() =>
                  onOpenTenantDoc?.(tenant.agreementDocId!, tenant.agreementFileName)
                }
                className="flex items-center gap-2 min-w-0 font-semibold text-[#1D4ED8] hover:underline"
              >
                <FileText className="h-4 w-4 shrink-0" />
                <span className="truncate">{tenant.agreementFileName || 'Agreement Copy'}</span>
              </button>
              <button
                type="button"
                onClick={() => setRemoveAgreementDoc(true)}
                aria-label="Delete saved agreement copy"
                className="rounded p-1 text-[#DC2626] hover:bg-[#FEE2E2]"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <label
              htmlFor="edit-ten-agreement-file"
              className="flex min-h-[48px] cursor-pointer items-center justify-center gap-2 rounded-[8px] border border-dashed border-[#CBD5E1] bg-[#F8F9FB] px-3 py-2 text-[12px] font-semibold text-[#475569] hover:border-[#1D4ED8] hover:text-[#1D4ED8] transition-colors"
            >
              <UploadCloud className="h-4 w-4" />
              <span>Upload Agreement Copy (PDF, JPG, PNG · max 15 MiB)</span>
              <input
                id="edit-ten-agreement-file"
                type="file"
                accept="application/pdf,image/jpeg,image/png,image/webp"
                onChange={(e) =>
                  handleDocPick(
                    e.target.files?.[0] ?? null,
                    setAgreementFile,
                    () => setRemoveAgreementDoc(false),
                    'agreement',
                    'Agreement Copy'
                  )
                }
                className="sr-only"
              />
            </label>
          )}
          <FieldError error={errors.agreement} />
        </div>

        {/* Tenant ID Proof */}
        <div>
          <label className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
            Tenant ID Proof
          </label>
          {idProofFile ? (
            <div className="flex items-center justify-between gap-2 rounded-[8px] border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-2.5 text-[12px] text-[#065F46]">
              <div className="flex items-center gap-2 min-w-0">
                <Paperclip className="h-4 w-4 shrink-0" />
                <span className="truncate font-semibold">{idProofFile.name}</span>
              </div>
              <button
                type="button"
                onClick={() => setIdProofFile(null)}
                aria-label="Remove selected ID proof"
                className="rounded p-1 hover:bg-[#D1FAE5]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          ) : hasSavedIdProof ? (
            <div className="flex items-center justify-between gap-2 rounded-[8px] border border-[#E2E8F0] bg-[#F8F9FB] px-3 py-2.5 text-[12px]">
              <button
                type="button"
                onClick={() =>
                  onOpenTenantDoc?.(tenant.idProofDocId!, tenant.idProofFileName)
                }
                className="flex items-center gap-2 min-w-0 font-semibold text-[#1D4ED8] hover:underline"
              >
                <Paperclip className="h-4 w-4 shrink-0" />
                <span className="truncate">{tenant.idProofFileName || 'Tenant ID Proof'}</span>
              </button>
              <button
                type="button"
                onClick={() => setRemoveIdProofDoc(true)}
                aria-label="Delete saved ID proof"
                className="rounded p-1 text-[#DC2626] hover:bg-[#FEE2E2]"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <label
              htmlFor="edit-ten-idproof-file"
              className="flex min-h-[48px] cursor-pointer items-center justify-center gap-2 rounded-[8px] border border-dashed border-[#CBD5E1] bg-[#F8F9FB] px-3 py-2 text-[12px] font-semibold text-[#475569] hover:border-[#1D4ED8] hover:text-[#1D4ED8] transition-colors"
            >
              <UploadCloud className="h-4 w-4" />
              <span>Upload Tenant ID Proof (PDF, JPG, PNG · max 15 MiB)</span>
              <input
                id="edit-ten-idproof-file"
                type="file"
                accept="application/pdf,image/jpeg,image/png,image/webp"
                onChange={(e) =>
                  handleDocPick(
                    e.target.files?.[0] ?? null,
                    setIdProofFile,
                    () => setRemoveIdProofDoc(false),
                    'idProof',
                    'Tenant ID Proof'
                  )
                }
                className="sr-only"
              />
            </label>
          )}
          <FieldError error={errors.idProof} />
        </div>

        {unit && (
          <>
            <IndianCurrencyInput
              id="edit-ten-rent"
              label={
                gstRate > 0 && gstMode === 'inclusive'
                  ? 'Agreed Monthly Rent (Including GST)'
                  : 'Agreed Monthly Rent (Excluding GST)'
              }
              value={monthlyRent}
              onChange={(val) => {
                setMonthlyRent(val);
                if (val > 0) setErrors((prev) => ({ ...prev, rent: undefined }));
              }}
              required
              error={errors.rent}
            />

            <div className="space-y-2.5">
              <div>
                <label htmlFor="edit-ten-gst-rate" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
                  GST Applicable on Rent
                </label>
                <select
                  id="edit-ten-gst-rate"
                  value={gstRate}
                  onChange={(e) => setGstRate(normalizeGstRate(e.target.value))}
                  className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] font-medium text-[#0F172A]"
                >
                  {GST_DROPDOWN_OPTIONS.map((opt) => (
                    <option key={opt.rate} value={opt.rate}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {gstRate > 0 && (
                <div>
                  <label className="mb-1.5 block text-[12px] font-semibold text-[#0F172A]">
                    Rent GST Calculation Mode
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    {GST_CALCULATION_MODE_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setGstMode(opt.value)}
                        className={`rounded-[8px] border px-3 py-2 text-left transition-colors ${
                          gstMode === opt.value
                            ? 'border-[#1D4ED8] bg-[#EFF6FF] text-[#1D4ED8]'
                            : 'border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F8F9FB]'
                        }`}
                      >
                        <div className="text-[12.5px] font-semibold">{opt.label}</div>
                        <div className="text-[10.5px] opacity-80">{opt.hint}</div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {monthlyRent > 0 && (
                <div className="rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FB] p-3 text-[12px] tabular-nums space-y-1.5">
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                        Without GST
                      </div>
                      <div className="mt-0.5 font-bold text-[#0F172A]">
                        {formatINR(editRentGstBreakdown.baseAmountWithoutGst)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                        GST ({editRentGstBreakdown.gstRate}%)
                      </div>
                      <div className="mt-0.5 font-bold text-[#1D4ED8]">
                        {formatINR(editRentGstBreakdown.gstAmount)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">
                        With GST Total
                      </div>
                      <div className="mt-0.5 font-bold text-[#059669]">
                        {formatINR(editRentGstBreakdown.totalWithGst)}
                      </div>
                    </div>
                  </div>
                  {editRentGstBreakdown.gstApplicable && (
                    <div className="border-t border-[#E2E8F0] pt-1.5 text-[11px] text-[#64748B]">
                      CGST ({editRentGstBreakdown.gstRate / 2}%): {formatINR(editRentGstBreakdown.cgstAmount)} · SGST ({editRentGstBreakdown.gstRate / 2}%): {formatINR(editRentGstBreakdown.sgstAmount)}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div>
              <IndianCurrencyInput
                id="edit-ten-dep"
                label="Security Deposit"
                value={securityDeposit}
                onChange={setSecurityDeposit}
              />
              <p className="mt-1 text-[11px] text-[#64748B]">
                Held separately — excluded from monthly rent dues.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="edit-ten-start" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
                  Move-In / Lease Start
                </label>
                <input
                  id="edit-ten-start"
                  type="date"
                  value={leaseStart}
                  onChange={(e) => {
                    setLeaseStart(e.target.value);
                    setErrors((prev) => ({ ...prev, dates: undefined }));
                  }}
                  className={`asset-input-field h-12 w-full rounded-[8px] border bg-white px-3 text-[13px] text-[#0F172A] tabular-nums ${
                    errors.dates ? 'border-[#DC2626]' : 'border-[#E2E8F0]'
                  }`}
                />
              </div>
              <div>
                <label htmlFor="edit-ten-end" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
                  Lease End Date
                </label>
                <input
                  id="edit-ten-end"
                  type="date"
                  value={leaseEnd}
                  onChange={(e) => {
                    setLeaseEnd(e.target.value);
                    setErrors((prev) => ({ ...prev, dates: undefined }));
                  }}
                  className={`asset-input-field h-12 w-full rounded-[8px] border bg-white px-3 text-[13px] text-[#0F172A] tabular-nums ${
                    errors.dates ? 'border-[#DC2626]' : 'border-[#E2E8F0]'
                  }`}
                />
              </div>
            </div>
            <FieldError error={errors.dates} />

            {editProrationPreview && (
              <div className="flex items-start gap-2 rounded-[10px] border border-[#BFDBFE] bg-[#EFF6FF] p-3 text-[12px] text-[#1E3A8A] tabular-nums">
                <Info className="h-4 w-4 shrink-0 text-[#1D4ED8] mt-0.5" />
                <span>
                  <strong>Prorated First Month ({formatBillingCycleLabel(editProrationPreview.cycle)}):</strong>{' '}
                  {editProrationPreview.occupiedDays} of {editProrationPreview.totalDaysInCycle} days ={' '}
                  <strong>{formatINR(editProrationPreview.effectiveRentRupees)}</strong> base rent
                  {editProrationPreview.proratedGst.gstApplicable
                    ? ` + ${formatINR(editProrationPreview.proratedGst.gstAmount)} GST (${editProrationPreview.proratedGst.gstRate}%) = ${formatINR(editProrationPreview.proratedGst.totalWithGst)} total.`
                    : ' due.'}
                </span>
              </div>
            )}

            <div>
              <label htmlFor="edit-ten-esc" className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
                Annual Escalation (%)
              </label>
              <input
                id="edit-ten-esc"
                type="text"
                inputMode="decimal"
                value={escalationInput}
                onChange={(e) => setEscalationInput(sanitizeEscalationInput(e.target.value))}
                placeholder="e.g. 5 or 10"
                className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[14px] text-[#0F172A] tabular-nums"
              />
            </div>
          </>
        )}
      </form>
    </BottomSheet>
  );
};

/* ============================================================================
 * MOVE-OUT & SECURITY DEPOSIT SETTLEMENT SHEET
 * ========================================================================== */
interface MoveOutSettlementSheetProps {
  isOpen: boolean;
  onClose: () => void;
  tenant: Tenant | null;
  unit: Unit | null;
  property: Property | null;
  openRentBalance?: number;
  onConfirmMoveOut: (params: {
    tenant: Tenant;
    settlement: MoveOutSettlement;
  }) => Promise<void> | void;
}

export const MoveOutSettlementSheet: React.FC<MoveOutSettlementSheetProps> = ({
  isOpen,
  onClose,
  tenant,
  unit,
  property,
  openRentBalance = 0,
  onConfirmMoveOut,
}) => {
  const [moveOutDateIso, setMoveOutDateIso] = useState(getTodayIstIso());
  const [unpaidRentDeduction, setUnpaidRentDeduction] = useState(0);
  const [utilityDeduction, setUtilityDeduction] = useState(0);
  const [damagePaintingDeduction, setDamagePaintingDeduction] = useState(0);
  const [otherDeduction, setOtherDeduction] = useState(0);
  const [settlementMode, setSettlementMode] = useState<PaymentMode>('UPI');
  const [settlementRef, setSettlementRef] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const securityDepositHeld = unit?.securityDeposit ?? 0;

  const initMoveOutRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isOpen || !tenant) {
      initMoveOutRef.current = null;
      return;
    }
    if (initMoveOutRef.current === tenant.id) return;
    initMoveOutRef.current = tenant.id;

    setMoveOutDateIso(getTodayIstIso());
    setUnpaidRentDeduction(Math.max(0, Math.round(openRentBalance)));
    setUtilityDeduction(Math.max(0, Math.round(unit?.utilityPending ?? 0)));
    setDamagePaintingDeduction(0);
    setOtherDeduction(0);
    setSettlementMode('UPI');
    setSettlementRef('');
    setNotes('');
    setError(null);
    setIsSubmitting(false);
  }, [isOpen, tenant, unit, openRentBalance]);

  if (!tenant) return null;

  const totalDeductions =
    Math.max(0, Math.round(unpaidRentDeduction)) +
    Math.max(0, Math.round(utilityDeduction)) +
    Math.max(0, Math.round(damagePaintingDeduction)) +
    Math.max(0, Math.round(otherDeduction));

  const netRefundableAmount = Math.max(0, securityDepositHeld - totalDeductions);
  const balanceOwedByTenant = Math.max(0, totalDeductions - securityDepositHeld);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(moveOutDateIso)) {
      setError('Select a valid move-out date.');
      return;
    }

    setError(null);
    setIsSubmitting(true);
    try {
      const settlement: MoveOutSettlement = {
        moveOutDateIso,
        securityDepositHeld,
        unpaidRentDeduction: Math.max(0, Math.round(unpaidRentDeduction)),
        utilityDeduction: Math.max(0, Math.round(utilityDeduction)),
        damagePaintingDeduction: Math.max(0, Math.round(damagePaintingDeduction)),
        otherDeduction: Math.max(0, Math.round(otherDeduction)),
        totalDeductions,
        netRefundableAmount,
        balanceOwedByTenant,
        settlementMode,
        ...(settlementRef.trim() ? { settlementRef: settlementRef.trim() } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        settledAtIso: new Date().toISOString(),
      };
      await onConfirmMoveOut({ tenant, settlement });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to complete move-out settlement.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title="Move-Out & Deposit Settlement"
      subtitle={[tenant.name, unit?.unitCode, property?.name].filter(Boolean).join(' · ')}
      footer={
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="inline-flex h-11 flex-1 items-center justify-center rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[13px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB]"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="move-out-settlement-form"
            disabled={isSubmitting}
            className="inline-flex h-11 flex-[1.5] items-center justify-center gap-1.5 rounded-[8px] bg-[#1D4ED8] px-4 text-[13px] font-semibold text-white hover:bg-[#1E40AF] disabled:opacity-60"
          >
            <LogOut className="h-4 w-4" />
            <span>{isSubmitting ? 'Settling...' : 'Complete Move-Out'}</span>
          </button>
        </div>
      }
    >
      <form id="move-out-settlement-form" onSubmit={handleSubmit} className="space-y-4">
        {/* Held Security Deposit Banner */}
        <div className="rounded-[12px] border border-[#E2E8F0] bg-[#F8F9FB] p-3.5 flex items-center justify-between gap-3">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">
              Security Deposit Held
            </div>
            <div className="mt-0.5 text-[20px] font-bold text-[#0F172A] tabular-nums">
              {formatINR(securityDepositHeld)}
            </div>
          </div>
          <div className="text-right">
            <label
              htmlFor="moveout-date"
              className="block text-[11px] font-semibold text-[#475569] mb-1"
            >
              Move-Out Date
            </label>
            <input
              id="moveout-date"
              type="date"
              value={moveOutDateIso}
              onChange={(e) => setMoveOutDateIso(e.target.value)}
              className="asset-input-field h-9 rounded-[8px] border border-[#E2E8F0] bg-white px-2.5 text-[12px] font-semibold text-[#0F172A] tabular-nums"
            />
          </div>
        </div>

        {/* Deductions Breakdown */}
        <div className="space-y-3">
          <div className="text-[12px] font-semibold text-[#0F172A]">
            Final Deductions from Deposit
          </div>

          <div className="grid grid-cols-2 gap-3">
            <IndianCurrencyInput
              id="settle-rent-due"
              label="Unpaid Rent"
              value={unpaidRentDeduction}
              onChange={setUnpaidRentDeduction}
            />
            <IndianCurrencyInput
              id="settle-utility-due"
              label="Electricity / Utility"
              value={utilityDeduction}
              onChange={setUtilityDeduction}
            />
            <IndianCurrencyInput
              id="settle-damage"
              label="Painting / Repairs"
              value={damagePaintingDeduction}
              onChange={setDamagePaintingDeduction}
            />
            <IndianCurrencyInput
              id="settle-other"
              label="Other Charges"
              value={otherDeduction}
              onChange={setOtherDeduction}
            />
          </div>
        </div>

        {/* Live Refund / Balance Calculation */}
        <div
          className={`rounded-[12px] border p-3.5 space-y-2 ${
            balanceOwedByTenant > 0
              ? 'border-[#FECACA] bg-[#FEF2F2]'
              : 'border-[#A7F3D0] bg-[#ECFDF5]'
          }`}
        >
          <div className="flex items-center justify-between text-[12px] text-[#475569] tabular-nums">
            <span>Security Deposit Held</span>
            <span className="font-semibold text-[#0F172A]">{formatINR(securityDepositHeld)}</span>
          </div>
          <div className="flex items-center justify-between text-[12px] text-[#475569] tabular-nums">
            <span>Total Deductions</span>
            <span className="font-semibold text-[#DC2626]">- {formatINR(totalDeductions)}</span>
          </div>
          <div className="border-t border-black/10 pt-2 flex items-center justify-between">
            <span className="text-[13px] font-bold text-[#0F172A]">
              {balanceOwedByTenant > 0 ? 'Balance Owed by Tenant' : 'Net Refund to Tenant'}
            </span>
            <span
              className={`text-[18px] font-bold tabular-nums ${
                balanceOwedByTenant > 0 ? 'text-[#DC2626]' : 'text-[#059669]'
              }`}
            >
              {balanceOwedByTenant > 0
                ? formatINR(balanceOwedByTenant)
                : formatINR(netRefundableAmount)}
            </span>
          </div>
        </div>

        {/* Refund / Settlement Mode */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label
              htmlFor="settle-mode"
              className="mb-1 block text-[12px] font-semibold text-[#0F172A]"
            >
              Settlement Mode
            </label>
            <select
              id="settle-mode"
              value={settlementMode}
              onChange={(e) => setSettlementMode(e.target.value as PaymentMode)}
              className="asset-input-field h-11 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[13px] text-[#0F172A]"
            >
              <option value="UPI">UPI</option>
              <option value="Bank Transfer">Bank Transfer</option>
              <option value="Cash">Cash</option>
              <option value="NEFT">NEFT</option>
              <option value="IMPS">IMPS</option>
              <option value="Cheque">Cheque</option>
            </select>
          </div>
          <div>
            <label
              htmlFor="settle-ref"
              className="mb-1 block text-[12px] font-semibold text-[#0F172A]"
            >
              Ref / UPI Txn ID <span className="font-normal text-[#64748B]">(Optional)</span>
            </label>
            <input
              id="settle-ref"
              type="text"
              value={settlementRef}
              onChange={(e) => setSettlementRef(e.target.value)}
              placeholder="e.g. UTR or Cheque #"
              className="asset-input-field h-11 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[13px] text-[#0F172A]"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="settle-notes"
            className="mb-1 block text-[12px] font-semibold text-[#0F172A]"
          >
            Inspection &amp; Handover Notes <span className="font-normal text-[#64748B]">(Optional)</span>
          </label>
          <input
            id="settle-notes"
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="e.g. Keys returned, full painting deducted, deposit transferred"
            className="asset-input-field h-11 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3.5 text-[13px] text-[#0F172A]"
          />
        </div>

        <p className="text-[11px] leading-4 text-[#64748B]">
          Completing move-out marks the unit <strong>Vacant</strong> and archives {tenant.name} along with this deposit settlement and uploaded documents inside <strong>Ex-Tenants</strong>.
        </p>

        {error && <FieldError error={error} />}
      </form>
    </BottomSheet>
  );
};

/* ============================================================================
 * 12. ASSET TRACK PRO UPGRADE & OFFLINE LICENSE SHEET
 * ========================================================================== */
export type UpgradeTriggerReason =
  | 'upgrade'
  | 'unit_limit'
  | 'property_limit'
  | 'monthly_report';

interface UpgradeProSheetProps {
  isOpen: boolean;
  onClose: () => void;
  reason: UpgradeTriggerReason;
  propertyCount: number;
  unitCount: number;
  entitlement: ProEntitlement;
  deviceInstallId: string;
  onEntitlementUpdated: (next: ProEntitlement) => void;
  onToast: (message: string, tone?: 'success' | 'info' | 'error') => void;
}

export const UpgradeProSheet: React.FC<UpgradeProSheetProps> = ({
  isOpen,
  onClose,
  reason,
  propertyCount,
  unitCount,
  entitlement,
  deviceInstallId,
  onEntitlementUpdated,
  onToast,
}) => {
  const [offers, setOffers] = useState<StoreProProductOffer[]>(() =>
    getDefaultProOffers()
  );
  const [isNativeBillingAvailable, setIsNativeBillingAvailable] = useState(false);
  const [isLoadingStore, setIsLoadingStore] = useState(false);
  const [isPurchasing, setIsPurchasing] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);

  const [issuedRecovery, setIssuedRecovery] = useState<{
    licenseId: string;
    recoveryCode: string;
  } | null>(null);
  const [copiedRecovery, setCopiedRecovery] = useState(false);

  const [showTransferForm, setShowTransferForm] = useState(false);
  const [transferLicenseId, setTransferLicenseId] = useState('');
  const [transferRecoveryCode, setTransferRecoveryCode] = useState('');
  const [transferError, setTransferError] = useState<string | null>(null);
  const [isTransferring, setIsTransferring] = useState(false);

  const [showKeyEntry, setShowKeyEntry] = useState(false);
  const [licenseKeyInput, setLicenseKeyInput] = useState('');
  const [keyError, setKeyError] = useState<string | null>(null);
  const [isActivatingKey, setIsActivatingKey] = useState(false);
  const [copiedDeviceId, setCopiedDeviceId] = useState(false);

  const storeOnlyBuild = isStoreDistributionBuild();

  useEffect(() => {
    if (!isOpen) return;
    setKeyError(null);
    setLicenseKeyInput('');
    setShowKeyEntry(false);
    setCopiedDeviceId(false);
    setIssuedRecovery(null);
    setCopiedRecovery(false);
    setShowTransferForm(false);
    setTransferLicenseId('');
    setTransferRecoveryCode('');
    setTransferError(null);

    let cancelled = false;
    setIsLoadingStore(true);
    fetchStoreProProducts()
      .then((res) => {
        if (cancelled) return;
        setOffers(res.offers);
        setIsNativeBillingAvailable(res.isNativeBillingAvailable);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingStore(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  const activeOffer = offers[0] ?? getDefaultProOffers()[0];

  const handleCopyDeviceId = async () => {
    try {
      await navigator.clipboard.writeText(deviceInstallId);
      setCopiedDeviceId(true);
      onToast('Copied Device Installation Code', 'info');
      setTimeout(() => setCopiedDeviceId(false), 2000);
    } catch {
      onToast('Copy manually: ' + deviceInstallId, 'info');
    }
  };

  const handlePurchaseStorePlan = async () => {
    if (isPurchasing || !activeOffer) return;
    setIsPurchasing(true);
    try {
      const result = await purchaseProOffer(activeOffer);
      onEntitlementUpdated(result.entitlement);
      if (result.recoveryCode && result.entitlement.licenseId) {
        setIssuedRecovery({
          licenseId: result.entitlement.licenseId,
          recoveryCode: result.recoveryCode,
        });
        onToast('Unlocked Asset Track Pro Lifetime — Save your Recovery Code');
      } else {
        onToast('Unlocked Asset Track Pro Lifetime');
        onClose();
      }
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Purchase could not be completed.',
        'error'
      );
    } finally {
      setIsPurchasing(false);
    }
  };

  const handleRestorePurchases = async () => {
    if (isRestoring) return;
    setIsRestoring(true);
    try {
      const updated = await restoreProStorePurchases();
      onEntitlementUpdated(updated);
      onToast('Restored Asset Track Pro Lifetime from store');
      onClose();
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'No active purchase found.',
        'error'
      );
    } finally {
      setIsRestoring(false);
    }
  };

  const handleTransferOrRecover = async (mode: 'transfer' | 'recover') => {
    if (isTransferring) return;
    const cleanId = transferLicenseId.trim().toUpperCase();
    const cleanCode = transferRecoveryCode.trim().toUpperCase();
    if (!cleanId || !cleanCode) {
      setTransferError('Enter both your License ID (LIC-...) and Recovery Code (ATR-...).');
      return;
    }

    setTransferError(null);
    setIsTransferring(true);
    try {
      const updated =
        mode === 'transfer'
          ? await transferLicenseToCurrentDevice({
              licenseId: cleanId,
              recoveryCode: cleanCode,
            })
          : await recoverLicenseWithCode({
              licenseId: cleanId,
              recoveryCode: cleanCode,
            });
      onEntitlementUpdated(updated);
      onToast(
        mode === 'transfer'
          ? 'Transferred Lifetime License to this device'
          : 'Recovered Lifetime License on this device'
      );
      onClose();
    } catch (err) {
      setTransferError(
        err instanceof Error ? err.message : 'Unable to transfer or recover license.'
      );
    } finally {
      setIsTransferring(false);
    }
  };

  const handleActivateOfflineKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isActivatingKey || storeOnlyBuild) return;
    if (!licenseKeyInput.trim()) {
      setKeyError('Paste your signed ATPRO1/ATPRO2 license key.');
      return;
    }

    setKeyError(null);
    setIsActivatingKey(true);
    try {
      const updated = await activateOfflineLicenseKey(licenseKeyInput);
      onEntitlementUpdated(updated);
      onToast('Verified & unlocked Asset Track Pro Lifetime');
      onClose();
    } catch (err) {
      setKeyError(
        err instanceof Error
          ? err.message
          : 'License key could not be verified on this device.'
      );
    } finally {
      setIsActivatingKey(false);
    }
  };

  const reasonHeadline =
    reason === 'unit_limit'
      ? `Starter Free includes up to ${FREE_TIER_MAX_UNITS} rental units`
      : reason === 'property_limit'
        ? `Starter Free includes ${FREE_TIER_MAX_PROPERTIES} property estate`
        : reason === 'monthly_report'
          ? 'Monthly Offline Books (PDF & CSV) require Pro Lifetime'
          : 'Unlock unlimited estates & rental units forever';

  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title={entitlement.isPro ? 'Asset Track Pro Lifetime Active' : 'Upgrade to Pro Lifetime'}
      subtitle={
        entitlement.isPro
          ? 'One-time lifetime license · 1 active device + 1 free transfer'
          : '₹1,999 one-time payment · Zero annual subscriptions'
      }
      footer={
        entitlement.isPro ? (
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-11 w-full items-center justify-center rounded-[8px] bg-[#1D4ED8] px-4 text-[13px] font-semibold text-white hover:bg-[#1E40AF]"
          >
            Done
          </button>
        ) : (
          <div className="space-y-2">
            {isNativeBillingAvailable && (storeOnlyBuild || activeOffer?.isLiveStorePrice) ? (
              <button
                type="button"
                disabled={isPurchasing || isLoadingStore}
                onClick={handlePurchaseStorePlan}
                className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-[8px] bg-[#1D4ED8] px-4 text-[14px] font-semibold text-white hover:bg-[#1E40AF] disabled:opacity-60"
              >
                <Award className="h-4 w-4" />
                <span>
                  {isPurchasing
                    ? 'Verifying Purchase...'
                    : `Buy Pro Lifetime (${activeOffer?.priceString ?? '₹1,999 once'})`}
                </span>
              </button>
            ) : !storeOnlyBuild ? (
              <button
                type="button"
                onClick={() => {
                  setShowKeyEntry(true);
                  setTimeout(() => {
                    const input = document.getElementById('offline-license-key');
                    input?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    input?.focus();
                  }, 50);
                }}
                className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-[8px] bg-[#1D4ED8] px-4 text-[14px] font-semibold text-white hover:bg-[#1E40AF]"
              >
                <KeyRound className="h-4 w-4" />
                <span>Activate License Key</span>
              </button>
            ) : null}
            <div className="flex items-center gap-2">
              {isNativeBillingAvailable && (
                <button
                  type="button"
                  disabled={isRestoring}
                  onClick={handleRestorePurchases}
                  className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] disabled:opacity-60"
                >
                  <RefreshCw className="h-3.5 w-3.5 text-[#475569]" />
                  <span>{isRestoring ? 'Checking...' : 'Restore Purchase'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="inline-flex h-11 flex-1 items-center justify-center rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12px] font-semibold text-[#475569] hover:bg-[#F8F9FB]"
              >
                Stay on Starter Free
              </button>
            </div>
          </div>
        )
      }
    >
      <div className="space-y-4">
        {issuedRecovery && (
          <div className="rounded-[12px] border border-[#F59E0B] bg-[#FFFBEB] p-3.5 space-y-2">
            <div className="text-[13px] font-bold text-[#92400E]">
              Save Your Lifetime Recovery Credentials
            </div>
            <p className="text-[12px] leading-5 text-[#78350F]">
              Because Asset Track protects 1 active device + 1 free device transfer without storing customer profiles, copy this License ID and Recovery Code now in case you switch phones:
            </p>
            <div className="rounded-[8px] border border-[#FDE68A] bg-white p-2.5 font-mono text-[12px] text-[#0F172A] space-y-1">
              <div>License ID: {issuedRecovery.licenseId}</div>
              <div>Recovery Code: {issuedRecovery.recoveryCode}</div>
            </div>
            <button
              type="button"
              onClick={async () => {
                const payload = `Asset Track Pro Lifetime\nLicense ID: ${issuedRecovery.licenseId}\nRecovery Code: ${issuedRecovery.recoveryCode}`;
                try {
                  await navigator.clipboard.writeText(payload);
                  setCopiedRecovery(true);
                  onToast('Copied License ID & Recovery Code');
                } catch {
                  onToast('Write down your Recovery Code safely', 'info');
                }
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-[6px] bg-[#92400E] px-3 text-[12px] font-semibold text-white"
            >
              {copiedRecovery ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copiedRecovery ? 'Copied' : 'Copy Credentials'}</span>
            </button>
          </div>
        )}

        {!entitlement.isPro ? (
          <>
            <div className="rounded-[12px] border border-[#BFDBFE] bg-[#EFF6FF] p-3.5 space-y-1">
              <div className="text-[13px] font-bold text-[#1E3A8A]">{reasonHeadline}</div>
              <p className="text-[12px] leading-5 text-[#1E40AF]">
                You are currently using{' '}
                <span className="font-semibold tabular-nums">
                  {propertyCount}/{FREE_TIER_MAX_PROPERTIES} estate
                </span>{' '}
                and{' '}
                <span className="font-semibold tabular-nums">
                  {unitCount}/{FREE_TIER_MAX_UNITS} units
                </span>
                . Your existing records and encrypted backups always remain accessible.
              </p>
            </div>

            <div className="rounded-[12px] border border-[#1D4ED8] bg-[#EFF6FF]/60 p-4 space-y-2.5 ring-1 ring-[#1D4ED8]/30">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className="inline-block text-[11px] font-bold uppercase tracking-[0.06em] text-[#1D4ED8]">
                    One-Time Lifetime Plan
                  </span>
                  <div className="mt-0.5 text-[16px] font-bold text-[#0F172A]">
                    Asset Track Pro — Lifetime
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-[20px] font-bold text-[#1D4ED8] tabular-nums">
                    {activeOffer?.priceString ?? '₹1,999 once'}
                  </div>
                  <div className="text-[11px] font-medium text-[#475569]">
                    No annual subscription
                  </div>
                </div>
              </div>

              <ul className="space-y-1.5 text-[12px] text-[#334155]">
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#059669]" />
                  <span>Unlimited property estates &amp; residential/commercial units</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#059669]" />
                  <span>Monthly Offline Books — neat A4 PDF &amp; CSV accounting reports</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#059669]" />
                  <span>1 active device per licence + 1 free device transfer included</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#059669]" />
                  <span>100% offline AES-256-GCM vault &amp; password-protected backups</span>
                </li>
              </ul>
            </div>

            {!isNativeBillingAvailable && (
              <div className="flex items-start gap-2 rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FB] px-3 py-2.5 text-[11.5px] leading-4 text-[#475569]">
                <Smartphone className="mt-0.5 h-4 w-4 shrink-0 text-[#1D4ED8]" />
                <span>
                  Google Play &amp; Apple App Store ₹1,999 Lifetime purchase activates directly inside the installed mobile app. If switching phones, transfer or recover your licence below.
                </span>
              </div>
            )}
          </>
        ) : (
          <div className="rounded-[12px] border border-[#A7F3D0] bg-[#ECFDF5] p-3.5 space-y-2">
            <div className="flex items-center gap-2 text-[14px] font-bold text-[#065F46]">
              <ShieldCheck className="h-5 w-5 shrink-0" />
              <span>Asset Track Pro — Lifetime</span>
            </div>
            <p className="text-[12px] text-[#047857]">
              Unlimited estates and rental units unlocked via{' '}
              {entitlement.source === 'play_billing'
                ? 'Google Play Billing'
                : entitlement.source === 'app_store'
                  ? 'Apple App Store'
                  : 'Cryptographic Offline License'}
              .
              {entitlement.holderName ? ` Licensed to ${entitlement.holderName}.` : ''}
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[#065F46]">
              <span>
                {entitlement.licenseId
                  ? `License: ${entitlement.licenseId}`
                  : entitlement.licensePreview}
              </span>
              <span>
                1 active device · {entitlement.transfersRemaining ?? 1} free transfer remaining
              </span>
            </div>
          </div>
        )}

        <div className="rounded-[12px] border border-[#E2E8F0] bg-[#F8F9FB] p-3.5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[11px] font-semibold text-[#64748B]">
              Device Installation Code (1 Active Device Binding)
            </div>
            <div className="mt-0.5 font-mono text-[14px] font-bold tracking-wider text-[#0F172A] tabular-nums truncate">
              {deviceInstallId}
            </div>
          </div>
          <button
            type="button"
            onClick={handleCopyDeviceId}
            className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12px] font-semibold text-[#0F172A] hover:bg-[#F1F4F8]"
          >
            {copiedDeviceId ? (
              <Check className="h-3.5 w-3.5 text-[#059669]" />
            ) : (
              <Copy className="h-3.5 w-3.5 text-[#475569]" />
            )}
            <span>{copiedDeviceId ? 'Copied' : 'Copy'}</span>
          </button>
        </div>

        {/* Device Transfer & Recovery Section */}
        <div className="border-t border-[#EDF2F7] pt-3">
          <button
            type="button"
            onClick={() => {
              setShowTransferForm((prev) => !prev);
              setTransferError(null);
            }}
            className="inline-flex min-h-[44px] w-full items-center justify-between rounded-[8px] px-1 text-[13px] font-semibold text-[#1D4ED8] hover:underline"
          >
            <span>Transfer or Recover Lifetime Licence to This Device</span>
            <RefreshCw className="h-4 w-4 shrink-0" />
          </button>

          {showTransferForm && (
            <div className="mt-2 space-y-2.5 rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FB] p-3">
              <p className="text-[11.5px] leading-4 text-[#475569]">
                Switching phones? Each Lifetime licence includes 1 active device and 1 free transfer. Enter your License ID and Recovery Code saved at purchase time.
              </p>
              <input
                type="text"
                value={transferLicenseId}
                onChange={(e) => {
                  setTransferLicenseId(e.target.value.toUpperCase());
                  if (transferError) setTransferError(null);
                }}
                placeholder="License ID (e.g. LIC-ABCD1234EF)"
                className="asset-input-field h-10 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 font-mono text-[12px] text-[#0F172A]"
              />
              <input
                type="text"
                value={transferRecoveryCode}
                onChange={(e) => {
                  setTransferRecoveryCode(e.target.value.toUpperCase());
                  if (transferError) setTransferError(null);
                }}
                placeholder="Recovery Code (e.g. ATR-XXXX-XXXX-XXXX)"
                className="asset-input-field h-10 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 font-mono text-[12px] text-[#0F172A]"
              />
              <FieldError error={transferError ?? undefined} />
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={isTransferring}
                  onClick={() => handleTransferOrRecover('transfer')}
                  className="h-10 rounded-[8px] bg-[#1D4ED8] px-3 text-[12px] font-semibold text-white hover:bg-[#1E40AF] disabled:opacity-60"
                >
                  {isTransferring ? 'Processing...' : 'Use Free Transfer'}
                </button>
                <button
                  type="button"
                  disabled={isTransferring}
                  onClick={() => handleTransferOrRecover('recover')}
                  className="h-10 rounded-[8px] border border-[#CBD5E1] bg-white px-3 text-[12px] font-semibold text-[#0F172A] hover:bg-[#F1F4F8] disabled:opacity-60"
                >
                  Recover Device
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Non-store sideload / direct signed key activation (hidden in Play/App Store distribution builds) */}
        {!storeOnlyBuild && (
          <div className="border-t border-[#EDF2F7] pt-3">
            <button
              type="button"
              onClick={() => {
                setShowKeyEntry((prev) => !prev);
                setKeyError(null);
              }}
              className="inline-flex min-h-[44px] w-full items-center justify-between rounded-[8px] px-1 text-[13px] font-semibold text-[#475569] hover:text-[#1D4ED8] hover:underline"
            >
              <span>
                {entitlement.isPro
                  ? 'Replace with Signed Offline Key'
                  : 'Have a Direct Signed License Key (ATPRO1 / ATPRO2)?'}
              </span>
              <KeyRound className="h-4 w-4 shrink-0" />
            </button>

            {showKeyEntry && (
              <form onSubmit={handleActivateOfflineKey} className="mt-2 space-y-2.5">
                <div>
                  <label
                    htmlFor="offline-license-key"
                    className="mb-1 block text-[12px] font-semibold text-[#0F172A]"
                  >
                    Signed License Key for {deviceInstallId}
                  </label>
                  <textarea
                    id="offline-license-key"
                    rows={3}
                    value={licenseKeyInput}
                    onChange={(e) => {
                      setLicenseKeyInput(e.target.value);
                      if (keyError) setKeyError(null);
                    }}
                    placeholder="ATPRO1.eyJ2Ijox..."
                    className="asset-input-field w-full rounded-[8px] border border-[#E2E8F0] bg-white p-3 font-mono text-[12px] text-[#0F172A]"
                  />
                  <FieldError error={keyError ?? undefined} />
                </div>
                <button
                  type="submit"
                  disabled={isActivatingKey}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-[8px] bg-[#0F172A] px-4 text-[13px] font-semibold text-white hover:bg-[#1E293B] disabled:opacity-60"
                >
                  <ShieldCheck className="h-4 w-4" />
                  <span>{isActivatingKey ? 'Verifying Signature...' : 'Verify & Unlock Offline'}</span>
                </button>
              </form>
            )}
          </div>
        )}
      </div>
    </BottomSheet>
  );
};




