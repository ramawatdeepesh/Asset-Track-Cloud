import React, { useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Building2,
  Home,
  MoreHorizontal,
  Plus,
  ReceiptIndianRupee,
  Users,
} from 'lucide-react';
import {
  auth,
  formatGoogleSignInError,
  signInWithGoogle,
  signOutCloud,
} from './services/firebase';
import {
  addCloudExpense,
  addCloudUnit,
  addCloudUnitPhotos,
  archiveCloudProperty,
  archiveCloudUnit,
  type CloudPortfolioState,
  createCloudObligationFromLease,
  createCloudProperty,
  deleteCloudExpense,
  deleteCloudPhoto,
  ensureCloudWorkspace,
  exportCloudEncryptedBackup,
  getCloudAttachmentDoc,
  importBackupToCloud,
  logCloudReminder,
  onboardCloudTenant,
  recordCloudPayment,
  removeCloudTenant,
  renewCloudLease,
  resetCloudApplicationData,
  reverseCloudPayment,
  setCloudPropertyPhoto,
  subscribeCloudPortfolio,
  updateCloudExpense,
  updateCloudNotificationPreferences,
  updateCloudProfile,
  updateCloudProperty,
  updateCloudTenant,
  updateCloudUnit,
} from './services/cloudPortfolioStore';
import {
  inspectBackupFile,
  type InspectedBackupInfo,
} from './services/localVaultStore';
import {
  buildOfflineAlertPlan,
  DEFAULT_NOTIFICATION_PREFERENCES,
  syncOfflineNotifications,
} from './services/localNotifications';
import {
  addMonthsDateOnly,
  computePortfolioCycleMetrics,
  formatBillingCycleLabel,
  resolveReceiptTenant,
  selectPaymentTargetObligation,
  toDateOnlyInTimeZone,
} from './domain/rentWorkflow';
import {
  ActivityAuditRecord,
  GstCalculationMode,
  GstRateOption,
  LandlordProfile,
  LedgerEntry,
  LocalNotificationPreferences,
  MediaPhoto,
  MonthlyCashflow,
  MoveOutSettlement,
  NavTab,
  PaymentMode,
  Property,
  ReminderLogEntry,
  RentObligation,
  Tenant,
  Unit,
} from './types/assetTrack';
import { formatIndianPhone, formatINR } from './utils/formatters';
import {
  buildScopedAuditHistory,
  calculateGstBreakdown,
  splitTaxablePaymentComponents,
} from './utils/gst';
import { saveOrShareExportFile } from './utils/mobileDownload';
import { getStoredUserConsent, type UserConsentRecord } from './utils/userConsent';
import { OverviewView } from './components/OverviewView';
import {
  AppTourGuideModal,
  hasSeenAppTour,
  markAppTourSeen,
} from './components/AppTourGuideModal';
import { PropertiesView } from './components/PropertiesView';
import { LedgerFilter, LedgersView } from './components/LedgersView';
import { TenantsView } from './components/TenantsView';
import { MoreView } from './components/MoreView';
import { BrandMark, LoginView } from './components/LoginView';
import { PWAInstallButton } from './components/PWAInstallBanner';
import { Toast, ToastMessage } from './components/Toast';
import {
  ExportEncryptedBackupSheet,
  RestoreEncryptedBackupSheet,
} from './components/BackupSheets';
import { MonthlyReportSheet } from './components/MonthlyReportSheet';
import { ShareEnquirySheet } from './components/ShareEnquirySheet';
import { LegalDocumentSheet } from './components/LegalDocumentSheet';
import { EditExpenseSheet } from './components/EditExpenseSheet';
import { HistorySheet } from './components/HistorySheet';
import {
  AddExpenseSheet,
  AddPropertyUnitSheet,
  ConfirmActionSheet,
  EditPropertySheet,
  EditTenantSheet,
  EditUnitSheet,
  MoveOutSettlementSheet,
  OnboardTenantSheet,
  RecordPaymentSheet,
  RentReceiptSheet,
  UnitDetailSheet,
  WhatsAppReminderSheet,
} from './components/ActionSheets';

const PRIVACY_MODE_STORAGE_KEY = 'asset_track_privacy_mode_v1';

function readInitialPrivacyMode(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      window.localStorage?.getItem(PRIVACY_MODE_STORAGE_KEY) === 'true'
    );
  } catch {
    return false;
  }
}

const DEFAULT_PROFILE: LandlordProfile = {
  name: 'My Rental Portfolio',
  upiId: '',
};

const EMPTY_CLOUD_STATE: CloudPortfolioState = {
  profile: DEFAULT_PROFILE,
  properties: [],
  units: [],
  tenants: [],
  exTenants: [],
  obligations: [],
  ledger: [],
  reminderLogs: [],
  activityEvents: [],
  photos: [],
  lastBackupAtIso: undefined,
  notificationPreferences: DEFAULT_NOTIFICATION_PREFERENCES,
};

function getLastSixCycleMonths(currentCycleIso: string): string[] {
  const [y, m] = currentCycleIso.split('-').map(Number);
  const baseYear = Number.isFinite(y) ? y : new Date().getUTCFullYear();
  const baseMonth = Number.isFinite(m) ? m - 1 : new Date().getUTCMonth();
  const months: string[] = [];
  for (let offset = 5; offset >= 0; offset -= 1) {
    const dt = new Date(Date.UTC(baseYear, baseMonth - offset, 1));
    months.push(
      `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`
    );
  }
  return months;
}

function addMonthsIso(iso: string, months: number): string {
  try {
    return addMonthsDateOnly(iso, months);
  } catch {
    return iso;
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('home');
  const [isRefreshingLedger, setIsRefreshingLedger] = useState(false);
  const [ledgerError, setLedgerError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  // Firebase Cloud Auth State
  const [authReady, setAuthReady] = useState(false);
  const [cloudUser, setCloudUser] = useState<User | null>(null);
  const [isAuthBusy, setIsAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [cloudRefreshTick, setCloudRefreshTick] = useState(0);
  const authSignInInFlightRef = useRef(false);

  // Live Cloud Portfolio State
  const portfolioStateRef = useRef<CloudPortfolioState>(EMPTY_CLOUD_STATE);
  const [liveProperties, setLiveProperties] = useState<Property[]>([]);
  const [liveUnits, setLiveUnits] = useState<Unit[]>([]);
  const [liveTenants, setLiveTenants] = useState<Tenant[]>([]);
  const [liveExTenants, setLiveExTenants] = useState<Tenant[]>([]);
  const [liveLedger, setLiveLedger] = useState<LedgerEntry[]>([]);
  const [liveObligations, setLiveObligations] = useState<RentObligation[]>([]);
  const [liveReminderLogs, setLiveReminderLogs] = useState<ReminderLogEntry[]>([]);
  const [liveProfile, setLiveProfile] = useState<LandlordProfile>(DEFAULT_PROFILE);
  const [activityEvents, setActivityEvents] = useState<ActivityAuditRecord[]>([]);
  const [livePhotos, setLivePhotos] = useState<MediaPhoto[]>([]);
  const [lastBackupAtIso, setLastBackupAtIso] = useState<string | undefined>(undefined);
  const [notificationPreferences, setNotificationPreferences] =
    useState<LocalNotificationPreferences>(DEFAULT_NOTIFICATION_PREFERENCES);
  const [privacyMode, setPrivacyMode] = useState<boolean>(readInitialPrivacyMode);

  // Sheet states
  const [paymentSheetUnit, setPaymentSheetUnit] = useState<Unit | null>(null);
  const [paymentSheetMode, setPaymentSheetMode] = useState<'regular' | 'advance'>('regular');
  const [isPaymentSheetOpen, setIsPaymentSheetOpen] = useState(false);
  const [waContext, setWaContext] = useState<{ unit: Unit; tenant: Tenant } | null>(null);
  const [receiptEntry, setReceiptEntry] = useState<LedgerEntry | null>(null);
  const [detailUnit, setDetailUnit] = useState<Unit | null>(null);
  const [enquiryContext, setEnquiryContext] = useState<{
    propertyId: string;
    unitId?: string | null;
  } | null>(null);
  const [isAddUnitOpen, setIsAddUnitOpen] = useState(false);
  const [addSheetInitPropId, setAddSheetInitPropId] = useState<string | null>(null);
  const [isAddExpenseOpen, setIsAddExpenseOpen] = useState(false);
  const [onboardUnit, setOnboardUnit] = useState<Unit | null>(null);
  const [isOnboardOpen, setIsOnboardOpen] = useState(false);

  // Encrypted Backup Export / Restore & Monthly Report Modals
  const [isExportBackupOpen, setIsExportBackupOpen] = useState(false);
  const [pendingRestoreModal, setPendingRestoreModal] = useState<{
    rawText: string;
    inspected: InspectedBackupInfo;
  } | null>(null);
  const [isMonthlyReportOpen, setIsMonthlyReportOpen] = useState(false);
  const [monthlyReportInitMonth, setMonthlyReportInitMonth] = useState<string | undefined>(undefined);

  // Edit / Delete / Move-Out sheets & filters
  const [editingProperty, setEditingProperty] = useState<Property | null>(null);
  const [deletingProperty, setDeletingProperty] = useState<Property | null>(null);
  const [editingUnit, setEditingUnit] = useState<Unit | null>(null);
  const [deletingUnit, setDeletingUnit] = useState<Unit | null>(null);
  const [editingTenant, setEditingTenant] = useState<Tenant | null>(null);
  const [moveOutTenant, setMoveOutTenant] = useState<Tenant | null>(null);
  const [editingExpense, setEditingExpense] = useState<LedgerEntry | null>(null);
  const [historyTarget, setHistoryTarget] = useState<
    | { type: 'property'; property: Property }
    | { type: 'unit'; unit: Unit; property?: Property | null }
    | null
  >(null);
  const [legalDocTab, setLegalDocTab] = useState<'privacy' | 'terms' | null>(null);
  const [isTourOpen, setIsTourOpen] = useState(false);
  const [loadedSnapshotUid, setLoadedSnapshotUid] = useState<string | null>(null);
  const autoTourCheckedUidRef = useRef<string | null>(null);
  const [isResetAppConfirmOpen, setIsResetAppConfirmOpen] = useState(false);
  const [ledgerMonthFilter, setLedgerMonthFilter] = useState<string>('all');
  const [ledgerStatusFilter, setLedgerStatusFilter] = useState<LedgerFilter>('all');
  const [selectedPropertyId, setSelectedPropertyId] = useState<string | null>(null);
  const [propertiesOccupancyFilter, setPropertiesOccupancyFilter] = useState<
    'all' | 'occupied' | 'vacant'
  >('all');

  const showToast = (
    message: string,
    tone: 'success' | 'info' | 'error' = 'success',
    action?: { label: string; onAction: () => void }
  ) => {
    setToast({
      id: String(Date.now()),
      message,
      tone,
      actionLabel: action?.label,
      onAction: action?.onAction,
    });
  };

  const resetOpenSheets = () => {
    setDetailUnit(null);
    setEnquiryContext(null);
    setReceiptEntry(null);
    setWaContext(null);
    setPaymentSheetUnit(null);
    setIsPaymentSheetOpen(false);
    setEditingProperty(null);
    setDeletingProperty(null);
    setEditingUnit(null);
    setDeletingUnit(null);
    setEditingTenant(null);
    setMoveOutTenant(null);
    setEditingExpense(null);
    setHistoryTarget(null);
    setLegalDocTab(null);
    setIsTourOpen(false);
    setIsExportBackupOpen(false);
    setPendingRestoreModal(null);
    setIsMonthlyReportOpen(false);
    setMonthlyReportInitMonth(undefined);
    setIsResetAppConfirmOpen(false);
  };

  const handleTogglePrivacyMode = () => {
    setPrivacyMode((prev) => {
      const next = !prev;
      try {
        window.localStorage?.setItem(PRIVACY_MODE_STORAGE_KEY, String(next));
      } catch {
        // ignore storage errors
      }
      showToast(
        next ? 'Privacy Mode on — ₹ amounts hidden' : 'Privacy Mode off — ₹ amounts visible',
        'info'
      );
      return next;
    });
  };

  // Subscribe to Firebase Google Auth state
  useEffect(() => {
    let active = true;
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (!active) return;
      if (user) {
        try {
          await ensureCloudWorkspace(user, getStoredUserConsent());
          if (!active) return;
          setAuthError(null);
          setCloudUser(user);
        } catch (err) {
          if (!active) return;
          setAuthError(
            err instanceof Error
              ? err.message
              : 'Unable to initialize your Cloud workspace.'
          );
          setCloudUser(null);
        }
      } else {
        portfolioStateRef.current = EMPTY_CLOUD_STATE;
        setLiveProfile(DEFAULT_PROFILE);
        setLiveProperties([]);
        setLiveUnits([]);
        setLiveTenants([]);
        setLiveExTenants([]);
        setLiveObligations([]);
        setLiveLedger([]);
        setLiveReminderLogs([]);
        setActivityEvents([]);
        setLivePhotos([]);
        setLastBackupAtIso(undefined);
        setNotificationPreferences(DEFAULT_NOTIFICATION_PREFERENCES);
        setLoadedSnapshotUid(null);
        autoTourCheckedUidRef.current = null;
        setCloudUser(null);
        resetOpenSheets();
      }
      if (active) {
        setAuthReady(true);
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  // Subscribe to Cloud Firestore portfolio in real time once authenticated
  useEffect(() => {
    if (!authReady || !cloudUser) return;
    return subscribeCloudPortfolio(
      cloudUser.uid,
      (snap) => {
        portfolioStateRef.current = snap;
        setLiveProfile(snap.profile);
        setLiveProperties(snap.properties);
        setLiveUnits(snap.units);
        setLiveTenants(snap.tenants);
        setLiveExTenants(snap.exTenants ?? []);
        setLiveObligations(snap.obligations);
        setLiveLedger(snap.ledger);
        setLiveReminderLogs(snap.reminderLogs);
        setActivityEvents(snap.activityEvents);
        setLivePhotos(snap.photos ?? []);
        setLastBackupAtIso(snap.lastBackupAtIso);
        setNotificationPreferences(
          snap.notificationPreferences ?? DEFAULT_NOTIFICATION_PREFERENCES
        );
        setLoadedSnapshotUid(cloudUser.uid);
      },
      (err) => {
        setLedgerError(err.message);
      }
    );
  }, [authReady, cloudUser, cloudRefreshTick]);

  // Auto-launch the interactive Application Tour once for brand-new empty portfolios
  useEffect(() => {
    if (!authReady || !cloudUser || loadedSnapshotUid !== cloudUser.uid) return;
    if (autoTourCheckedUidRef.current === cloudUser.uid) return;
    autoTourCheckedUidRef.current = cloudUser.uid;
    if (liveProperties.length === 0 && !hasSeenAppTour(cloudUser.uid)) {
      setIsTourOpen(true);
    }
  }, [authReady, cloudUser, loadedSnapshotUid, liveProperties.length]);

  const scheduledOfflineAlerts = useMemo(
    () =>
      buildOfflineAlertPlan({
        units: liveUnits,
        tenants: liveTenants,
        properties: liveProperties,
        obligations: liveObligations,
        preferences: notificationPreferences,
      }),
    [liveUnits, liveTenants, liveProperties, liveObligations, notificationPreferences]
  );

  // Sync device notifications whenever portfolio state or preferences update
  useEffect(() => {
    if (!cloudUser) return;
    syncOfflineNotifications({
      units: liveUnits,
      tenants: liveTenants,
      properties: liveProperties,
      obligations: liveObligations,
      preferences: notificationPreferences,
    }).catch(() => {});
  }, [cloudUser, liveUnits, liveTenants, liveProperties, liveObligations, notificationPreferences]);

  useEffect(() => {
    if (!toast) return;
    const ms = toast.actionLabel ? 6500 : 3800;
    const timer = setTimeout(() => setToast(null), ms);
    return () => clearTimeout(timer);
  }, [toast]);

  const cashflow = useMemo<MonthlyCashflow[]>(() => {
    const currentCycleIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata').slice(0, 7);
    const cycles = getLastSixCycleMonths(currentCycleIso);

    return cycles.map((cycleIso) => {
      const unified = computePortfolioCycleMetrics({
        monthIso: cycleIso,
        currentCycleIso,
        units: liveUnits,
        tenants: liveTenants,
        obligations: liveObligations,
      });

      const monthEntries = liveLedger.filter(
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
  }, [liveObligations, liveLedger, liveUnits, liveTenants]);

  const handleSignInWithGoogle = async (consent?: UserConsentRecord) => {
    if (isAuthBusy || authSignInInFlightRef.current) return;
    const verifiedConsent = consent ?? getStoredUserConsent();
    if (!verifiedConsent) {
      setAuthError(
        'Please review and accept the first-time user consent before signing in.'
      );
      return;
    }
    authSignInInFlightRef.current = true;
    setIsAuthBusy(true);
    setAuthError(null);
    try {
      // Call signInWithGoogle synchronously before any await to preserve the browser user gesture
      const user = await signInWithGoogle();
      if (!user) {
        setAuthError(null);
        return;
      }
      await ensureCloudWorkspace(user, verifiedConsent);
      showToast('Signed in to Asset Track Cloud');
    } catch (err) {
      if (auth.currentUser) {
        await ensureCloudWorkspace(auth.currentUser, verifiedConsent);
        setAuthError(null);
        showToast('Signed in to Asset Track Cloud');
      } else {
        setAuthError(formatGoogleSignInError(err));
      }
    } finally {
      authSignInInFlightRef.current = false;
      setIsAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    try {
      await signOutCloud();
      setActiveTab('home');
      resetOpenSheets();
      showToast('Signed out of Cloud workspace', 'info');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Unable to sign out right now',
        'error'
      );
    }
  };

  const handlePerformEncryptedExport = async (password: string) => {
    if (!cloudUser) return;
    const encryptedContent = await exportCloudEncryptedBackup(
      cloudUser.uid,
      password,
      portfolioStateRef.current
    );
    const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
    const result = await saveOrShareExportFile({
      content: encryptedContent,
      fileName: `asset-track-cloud-backup-${todayIso}.atbak`,
      mimeType: 'application/json;charset=utf-8',
    });
    showToast(
      result === 'shared'
        ? 'Encrypted backup (.atbak) shared cleanly'
        : 'Exported encrypted backup (.atbak)'
    );
  };

  const handleSelectBackupFileInApp = async (rawText: string) => {
    const inspected = await inspectBackupFile(rawText);
    setPendingRestoreModal({ rawText, inspected });
  };

  const handleConfirmRestoreInApp = async (rawText: string, backupPassword?: string) => {
    if (!cloudUser) return;
    const restored = await importBackupToCloud(
      cloudUser.uid,
      rawText,
      backupPassword,
      portfolioStateRef.current
    );
    showToast(
      `Imported ${restored.propertyCount} properties & ${restored.ledgerCount} entries to Cloud`
    );
  };

  const handleOpenRecordPayment = (
    unit: Unit | null = null,
    mode: 'regular' | 'advance' = 'regular'
  ) => {
    setPaymentSheetUnit(unit);
    setPaymentSheetMode(mode);
    setIsPaymentSheetOpen(true);
  };

  const handleRecordPaymentSubmit = async (payload: {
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
  }) => {
    if (!cloudUser) return;
    const targetUnit = liveUnits.find((u) => u.id === payload.unitId);
    if (!targetUnit) {
      showToast('Select a valid unit before recording payment', 'error');
      throw new Error('Invalid unit');
    }

    const tenant = liveTenants.find((t) => t.id === targetUnit.tenantId);
    const {
      taxableRent,
      taxableUtility,
      breakdown: gstBreakdown,
    } = splitTaxablePaymentComponents({
      rentInput: payload.rentAmount,
      utilityInput: payload.utilityAmount,
      gstRate: payload.gstRate,
      gstMode: payload.gstMode,
    });
    const isAdvance = Boolean(payload.isAdvanceRent);
    const cycleIso = payload.date.slice(0, 7);
    const matchedObligation = isAdvance
      ? undefined
      : (payload.obligationId
          ? liveObligations.find((o) => o.id === payload.obligationId)
          : undefined) ??
        selectPaymentTargetObligation({
          obligations: liveObligations,
          unitId: targetUnit.id,
          selectedCycleIso: cycleIso,
        }) ??
        undefined;

    try {
      const paymentId = await recordCloudPayment(
        cloudUser.uid,
        {
          unit: targetUnit,
          tenantId: tenant?.id || targetUnit.tenantId || 'tenant_walkin',
          leaseId: targetUnit.activeLeaseId || `lease_${targetUnit.id}`,
          obligationId: matchedObligation?.id,
          rentRupees: payload.rentAmount,
          utilityRupees: payload.utilityAmount,
          gstRate: payload.gstRate,
          gstMode: payload.gstMode,
          mode: payload.mode,
          referenceId: payload.referenceId,
          notes: payload.notes,
          submissionId: payload.submissionId,
          paidOnDate: payload.date,
          receiptFile: payload.receiptFile,
          isAdvanceRent: isAdvance,
          advanceStartCycle: payload.advanceStartCycle,
          advanceMonthsCount: payload.advanceMonthsCount,
        },
        portfolioStateRef.current
      );
      const effectiveCycleIso =
        isAdvance && payload.advanceStartCycle
          ? payload.advanceStartCycle
          : matchedObligation?.billingCycle ?? cycleIso;
      const fallbackEntry: LedgerEntry = {
        id: paymentId,
        unitId: targetUnit.id,
        propertyId: targetUnit.propertyId,
        tenantId: tenant?.id || targetUnit.tenantId || undefined,
        tenantName: tenant?.name ?? targetUnit.title,
        billingCycle: formatBillingCycleLabel(effectiveCycleIso),
        billingCycleIso: effectiveCycleIso,
        date: payload.date,
        entryType: isAdvance ? 'Advance Rent' : 'Rent & Utility',
        rentAmount: taxableRent,
        utilityAmount: taxableUtility,
        totalAmount: gstBreakdown.totalWithGst,
        gstApplicable: gstBreakdown.gstApplicable,
        gstRate: gstBreakdown.gstRate,
        gstAmount: gstBreakdown.gstAmount,
        mode: payload.mode,
        referenceId: payload.referenceId.trim() || `${payload.mode}-${payload.date}`,
        status: 'paid',
        notes: payload.notes.trim(),
        entryKind: 'payment',
        receiptStatus: 'posted',
        obligationId: matchedObligation?.id,
      };
      const monthsCount = Math.max(1, Math.min(12, payload.advanceMonthsCount ?? 1));
      const toastText = isAdvance
        ? `Recorded ${formatINR(gstBreakdown.totalWithGst)} advance rent (${monthsCount} ${monthsCount === 1 ? 'month' : 'months'}) for ${targetUnit.unitCode}`
        : `Saved ${formatINR(gstBreakdown.totalWithGst)}${gstBreakdown.gstApplicable ? ` (incl. ${gstBreakdown.gstRate}% GST)` : ''} for ${targetUnit.unitCode}`;
      showToast(
        toastText,
        'success',
        {
          label: 'Share Receipt',
          onAction: () => {
            const liveFound = portfolioStateRef.current.ledger.find((e) => e.id === paymentId);
            setReceiptEntry(liveFound ?? fallbackEntry);
          },
        }
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to save payment';
      showToast(msg.slice(0, 140), 'error');
      throw error;
    }
  };

  const handleReversePayment = async (entry: LedgerEntry, reason: string) => {
    if (!cloudUser) return;
    try {
      await reverseCloudPayment(
        cloudUser.uid,
        {
          paymentId: entry.id,
          reason,
        },
        portfolioStateRef.current
      );
      showToast(`Posted reversal for ${entry.referenceId || entry.unitId}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Reversal failed';
      showToast(msg.slice(0, 140), 'error');
      throw error;
    }
  };

  const handleGenerateObligations = async () => {
    if (!cloudUser) return;
    const occupied = liveUnits.filter((u) => u.tenantId);
    if (occupied.length === 0) {
      showToast('No active occupied leases found to generate rent obligations', 'info');
      return;
    }

    const cycle = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata').slice(0, 7);
    let createdCount = 0;
    try {
      for (const u of occupied) {
        const alreadyExists = liveObligations.some(
          (o) => o.unitId === u.id && o.billingCycle === cycle
        );
        if (!alreadyExists && u.tenantId) {
          await createCloudObligationFromLease(
            cloudUser.uid,
            {
              unit: u,
              tenantId: u.tenantId,
              leaseId: u.activeLeaseId || `lease_${u.id}`,
              billingCycle: cycle,
            },
            portfolioStateRef.current
          );
          createdCount += 1;
        }
      }
      showToast(
        createdCount > 0
          ? `Generated ${createdCount} rent obligations for ${formatBillingCycleLabel(cycle)}`
          : `All occupied units already have ${formatBillingCycleLabel(cycle)} obligations`,
        createdCount > 0 ? 'success' : 'info'
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Failed to generate cycle obligations',
        'error'
      );
    }
  };

  const handleOpenLocalDoc = async (docId: string, fallbackName = 'document') => {
    if (!cloudUser) return;
    try {
      const doc = await getCloudAttachmentDoc(cloudUser.uid, docId);
      if (!doc) {
        showToast('Document file not found on this device', 'error');
        return;
      }
      const link = document.createElement('a');
      link.href = doc.dataUrl;
      link.download = doc.fileName || fallbackName;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      showToast(`Opened file "${doc.fileName || fallbackName}"`, 'info');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Could not open attachment',
        'error'
      );
    }
  };

  const handleOpenPrivateReceiptDoc = async (entry: LedgerEntry) => {
    if (!entry.receiptDocId) return;
    await handleOpenLocalDoc(entry.receiptDocId, entry.receiptFileName || 'receipt');
  };

  const handleQuickDial = (tenant: Tenant) => {
    const formatted = `+91 ${formatIndianPhone(tenant.phone)}`;
    showToast(`Dialing ${tenant.name} (${formatted})`, 'info');
    window.location.href = `tel:+91${tenant.phone}`;
  };

  // All Pro features are 100% free — unlimited properties, units, and monthly reports
  const handleOpenMonthlyReport = (monthIso?: string) => {
    setMonthlyReportInitMonth(
      monthIso && /^\d{4}-\d{2}$/.test(monthIso) ? monthIso : undefined
    );
    setIsMonthlyReportOpen(true);
  };

  const handleOpenAddPropertyOrUnit = (targetPropertyId: string | null = null) => {
    setAddSheetInitPropId(targetPropertyId);
    setIsAddUnitOpen(true);
  };

  const handleAddUnit = async (payload: {
    propertyId: string;
    unitCode: string;
    title: string;
    monthlyRent: number;
    monthlyMaintenance: number;
    meterNumber: string;
    dueDayOfMonth: number;
    photoFiles?: Array<{ file: File; caption?: string }>;
  }) => {
    if (!cloudUser) return;
    try {
      await addCloudUnit(cloudUser.uid, payload);
      showToast(`Added ${payload.unitCode} to Cloud portfolio`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to add unit';
      showToast(msg.slice(0, 120), 'error');
      throw error;
    }
  };

  const handleAddProperty = async (payload: {
    name: string;
    propertyType: Property['propertyType'];
    locality: string;
    city: Property['city'];
    address: string;
    coverPhotoFile?: File;
  }) => {
    if (!cloudUser) return;
    try {
      await createCloudProperty(cloudUser.uid, payload);
      showToast(`Saved estate "${payload.name}"`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to create estate';
      showToast(msg.slice(0, 120), 'error');
      throw error;
    }
  };

  const handleQuickAddPropertyPhoto = async (property: Property, file: File) => {
    if (!cloudUser) return;
    try {
      await setCloudPropertyPhoto(cloudUser.uid, property, file);
      showToast(`Saved cover photo for "${property.name}"`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to upload property photo';
      showToast(msg.slice(0, 120), 'error');
      throw error;
    }
  };

  const handleQuickAddUnitPhotos = async (
    unit: Unit,
    items: Array<{ file: File; caption?: string }>
  ) => {
    if (!cloudUser) return;
    try {
      const added = await addCloudUnitPhotos(cloudUser.uid, unit, items);
      if (added.length > 0) {
        showToast(`Uploaded ${added.length} photo(s) for ${unit.unitCode}`);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to upload unit photos';
      showToast(msg.slice(0, 120), 'error');
      throw error;
    }
  };

  const handleDeletePhoto = async (photo: MediaPhoto) => {
    if (!cloudUser) return;
    try {
      await deleteCloudPhoto(cloudUser.uid, photo, portfolioStateRef.current);
      showToast('Removed photo', 'info');
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to delete photo';
      showToast(msg.slice(0, 120), 'error');
      throw error;
    }
  };

  const handleAddExpense = async (payload: {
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
  }) => {
    if (!cloudUser) return;
    const unit = liveUnits.find((u) => u.id === payload.unitId);
    if (!unit) {
      showToast('Select a unit before logging a bill', 'error');
      throw new Error('Unit required');
    }

    const gstBreakdown = calculateGstBreakdown(payload.amount, payload.gstRate, payload.gstMode);

    try {
      await addCloudExpense(
        cloudUser.uid,
        {
          unit,
          entryType: payload.entryType,
          payee: payload.payee,
          vendorCategory: payload.vendorCategory,
          vendorCategoryComments: payload.vendorCategoryComments,
          amount: payload.amount,
          gstRate: payload.gstRate,
          gstMode: payload.gstMode,
          mode: payload.mode,
          notes: payload.notes,
        },
        portfolioStateRef.current
      );
      showToast(
        `Logged ${formatINR(gstBreakdown.totalWithGst)}${gstBreakdown.gstApplicable ? ` (incl. ${gstBreakdown.gstRate}% GST)` : ''} for ${unit.unitCode}`
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to log expense';
      showToast(msg.slice(0, 120), 'error');
      throw error;
    }
  };

  const handleUpdateExpense = async (payload: {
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
  }) => {
    if (!cloudUser) return;
    const gstBreakdown = calculateGstBreakdown(
      payload.amount,
      payload.gstRate ?? 0,
      payload.gstMode ?? 'exclusive'
    );
    try {
      await updateCloudExpense(cloudUser.uid, payload);
      showToast(
        `Updated expense to ${formatINR(gstBreakdown.totalWithGst)}${gstBreakdown.gstApplicable ? ` (incl. ${gstBreakdown.gstRate}% GST)` : ''}`
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to update expense';
      showToast(msg.slice(0, 120), 'error');
      throw error;
    }
  };

  const handleDeleteExpense = async (entry: LedgerEntry) => {
    if (!cloudUser) return;
    try {
      await deleteCloudExpense(cloudUser.uid, entry);
      showToast('Deleted expense entry', 'info');
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to delete expense';
      showToast(msg.slice(0, 120), 'error');
      throw error;
    }
  };

  const handleOnboardTenant = async (payload: {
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
  }) => {
    if (!cloudUser) return;
    const targetUnit = liveUnits.find((u) => u.id === payload.unitId);
    if (!targetUnit) {
      showToast('Select a unit before onboarding tenant', 'error');
      throw new Error('Unit required');
    }

    try {
      await onboardCloudTenant(
        cloudUser.uid,
        {
          unit: targetUnit,
          ...payload,
        },
        portfolioStateRef.current
      );
      showToast(`Onboarded ${payload.name} to ${targetUnit.unitCode}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to onboard tenant';
      showToast(msg.slice(0, 120), 'error');
      throw error;
    }
  };

  const handleApplyRenewal = async (tenant: Tenant, unit: Unit) => {
    if (!cloudUser) return;
    if (!tenant.leaseEnd) {
      showToast('Lease end date not available for renewal', 'error');
      return;
    }
    const nextEndDate = addMonthsIso(tenant.leaseEnd, 11);
    const nextMonthlyRent = Math.round(
      unit.monthlyRent * (1 + tenant.escalationPercent / 100)
    );

    try {
      await renewCloudLease(
        cloudUser.uid,
        {
          unit,
          tenant,
          nextEndDate,
          nextMonthlyRent,
        },
        portfolioStateRef.current
      );
      showToast(
        `Extended ${unit.unitCode} lease by 11 months at ${formatINR(nextMonthlyRent)}/mo`
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to renew lease';
      showToast(msg.slice(0, 120), 'error');
    }
  };

  const handleUpdateProperty = async (payload: {
    propertyId: string;
    name: string;
    propertyType: Property['propertyType'];
    locality: string;
    city: Property['city'];
    address: string;
    existingPhotoId?: string;
    coverPhotoFile?: File;
    removeCoverPhoto?: boolean;
  }) => {
    if (!cloudUser) return;
    try {
      await updateCloudProperty(cloudUser.uid, payload);
      showToast(`Updated "${payload.name}"`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to update property';
      showToast(msg.slice(0, 120), 'error');
      throw error;
    }
  };

  const handleConfirmDeleteProperty = async () => {
    if (!cloudUser || !deletingProperty) return;
    const target = deletingProperty;
    try {
      await archiveCloudProperty(
        cloudUser.uid,
        { property: target },
        portfolioStateRef.current
      );
      if (detailUnit && detailUnit.propertyId === target.id) {
        setDetailUnit(null);
      }
      showToast(`Deleted property "${target.name}"`, 'info');
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to delete property';
      showToast(msg.slice(0, 120), 'error');
      throw error;
    }
  };

  const handleUpdateUnit = async (payload: {
    unit: Unit;
    title: string;
    monthlyRent: number;
    monthlyMaintenance: number;
    meterNumber: string;
    dueDayOfMonth: number;
    newPhotoFiles?: Array<{ file: File; caption?: string }>;
    removePhotoIds?: string[];
  }) => {
    if (!cloudUser) return;
    try {
      await updateCloudUnit(cloudUser.uid, payload, portfolioStateRef.current);
      showToast(`Updated unit ${payload.unit.unitCode}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to update unit';
      showToast(msg.slice(0, 120), 'error');
      throw error;
    }
  };

  const handleConfirmDeleteUnit = async () => {
    if (!cloudUser || !deletingUnit) return;
    const target = deletingUnit;
    try {
      await archiveCloudUnit(
        cloudUser.uid,
        { unit: target },
        portfolioStateRef.current
      );
      if (detailUnit?.id === target.id) {
        setDetailUnit(null);
      }
      showToast(`Deleted unit ${target.unitCode}`, 'info');
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to delete unit';
      showToast(msg.slice(0, 120), 'error');
      throw error;
    }
  };

  const handleUpdateTenant = async (payload: {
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
  }) => {
    if (!cloudUser) return;
    try {
      await updateCloudTenant(cloudUser.uid, payload, portfolioStateRef.current);
      showToast(`Updated tenant "${payload.name}"`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to update tenant';
      showToast(msg.slice(0, 120), 'error');
      throw error;
    }
  };

  const handleConfirmMoveOutTenant = async (params: {
    tenant: Tenant;
    settlement: MoveOutSettlement;
  }) => {
    if (!cloudUser) return;
    try {
      await removeCloudTenant(
        cloudUser.uid,
        {
          tenant: params.tenant,
          settlement: params.settlement,
        },
        portfolioStateRef.current
      );
      if (detailUnit && detailUnit.tenantId === params.tenant.id) {
        setDetailUnit(null);
      }
      const refundMsg =
        params.settlement.balanceOwedByTenant > 0
          ? `Balance owed ${formatINR(params.settlement.balanceOwedByTenant)}`
          : `Refund ${formatINR(params.settlement.netRefundableAmount)}`;
      showToast(`Settled ${params.tenant.name} (${refundMsg}) & moved to Ex-Tenants`, 'info');
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : 'Failed to complete move-out settlement';
      showToast(msg.slice(0, 120), 'error');
      throw error;
    }
  };

  const handleConfirmResetAppData = async () => {
    if (!cloudUser) return;
    try {
      await resetCloudApplicationData(cloudUser.uid, portfolioStateRef.current);
      resetOpenSheets();
      setLedgerMonthFilter('all');
      setActiveTab('home');
      showToast('All Cloud portfolio data reset cleanly');
    } catch (error) {
      const msg =
        error instanceof Error ? error.message : 'Failed to reset Cloud portfolio data';
      showToast(msg.slice(0, 140), 'error');
      throw error;
    }
  };

  const handleRefreshLedger = () => {
    setLedgerError(null);
    setIsRefreshingLedger(true);
    setCloudRefreshTick((t) => t + 1);
    setTimeout(() => {
      setIsRefreshingLedger(false);
      showToast('Cloud ledger synced');
    }, 350);
  };

  const navItems: {
    id: NavTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'home', label: 'Home', icon: Home },
    { id: 'properties', label: 'Properties', icon: Building2 },
    { id: 'tenants', label: 'Tenants', icon: Users },
    { id: 'payments', label: 'Payments', icon: ReceiptIndianRupee },
    { id: 'more', label: 'More', icon: MoreHorizontal },
  ];

  const receiptUnit = receiptEntry
    ? liveUnits.find((u) => u.id === receiptEntry.unitId) ?? null
    : null;
  const receiptProperty = receiptEntry
    ? liveProperties.find((p) => p.id === receiptEntry.propertyId) ?? null
    : null;
  const receiptTenant = receiptEntry
    ? resolveReceiptTenant({
        entry: receiptEntry,
        unit: receiptUnit,
        tenants: liveTenants,
        exTenants: liveExTenants,
      })
    : null;

  const detailUnitLive = detailUnit
    ? liveUnits.find((u) => u.id === detailUnit.id) ?? detailUnit
    : null;
  const detailProperty = detailUnitLive
    ? liveProperties.find((p) => p.id === detailUnitLive.propertyId) ?? null
    : null;
  const detailTenant = detailUnitLive?.tenantId
    ? liveTenants.find((t) => t.id === detailUnitLive.tenantId) ?? null
    : null;
  const detailLedger = detailUnitLive
    ? liveLedger.filter((l) => l.unitId === detailUnitLive.id)
    : [];
  const detailObligation = detailUnitLive
    ? liveObligations.find((o) => o.unitId === detailUnitLive.id && o.balance > 0) ??
      liveObligations.find((o) => o.unitId === detailUnitLive.id) ??
      null
    : null;
  const detailReminderLogs = detailUnitLive
    ? liveReminderLogs.filter((r) => r.unitId === detailUnitLive.id)
    : [];

  const enquiryProperty = enquiryContext
    ? liveProperties.find((p) => p.id === enquiryContext.propertyId) ?? null
    : null;
  const enquiryUnit = enquiryContext?.unitId
    ? liveUnits.find((u) => u.id === enquiryContext.unitId) ?? null
    : null;
  const enquiryUnitsInProperty = enquiryProperty
    ? liveUnits.filter((u) => u.propertyId === enquiryProperty.id)
    : [];

  const waProperty = waContext
    ? liveProperties.find((p) => p.id === waContext.unit.propertyId) ?? null
    : null;
  const waObligation = waContext
    ? liveObligations.find((o) => o.unitId === waContext.unit.id && o.balance > 0) ??
      liveObligations.find((o) => o.unitId === waContext.unit.id) ??
      null
    : null;
  const waRecentLogs = waContext
    ? liveReminderLogs.filter((r) => r.unitId === waContext.unit.id)
    : [];

  const scopedHistory = useMemo(() => {
    if (!historyTarget) {
      return { ledgerEntries: [] as LedgerEntry[], historyEvents: [] };
    }
    return buildScopedAuditHistory({
      scope:
        historyTarget.type === 'property'
          ? { type: 'property', propertyId: historyTarget.property.id }
          : {
              type: 'unit',
              unitId: historyTarget.unit.id,
              propertyId: historyTarget.unit.propertyId,
              unitCode: historyTarget.unit.unitCode,
            },
      activityEvents,
      reminderLogs: liveReminderLogs,
      ledger: liveLedger,
      units: liveUnits,
      tenants: liveTenants,
      exTenants: liveExTenants,
    });
  }, [
    historyTarget,
    activityEvents,
    liveReminderLogs,
    liveLedger,
    liveUnits,
    liveTenants,
    liveExTenants,
  ]);

  // 1. Cloud Auth Initialization Gate
  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#F1F4F8] flex flex-col items-center justify-center px-6 text-center">
        <div className="flex flex-col items-center space-y-4">
          <BrandMark className="h-12 w-12 shadow-sm animate-pulse" />
          <div className="space-y-1">
            <h1 className="text-[20px] font-bold tracking-[-0.02em] text-[#0F172A]">
              Asset Track Cloud
            </h1>
            <p className="text-[13px] font-medium text-[#475569]">
              Connecting to your Cloud workspace...
            </p>
          </div>
        </div>
      </div>
    );
  }

  // 2. Cloud Google Sign-In Gate
  if (!cloudUser) {
    return (
      <LoginView
        isBusy={isAuthBusy}
        authError={authError}
        onSignInWithGoogle={handleSignInWithGoogle}
        toast={toast}
        onDismissToast={() => setToast(null)}
        onInstalledToast={() => showToast('Asset Track Cloud installed to home screen')}
      />
    );
  }

  // 3. Active Cloud Workspace Shell (Responsive Mobile + Desktop Sidebar)
  const userInitial = (cloudUser.displayName || cloudUser.email || liveProfile.name || 'U')
    .trim()
    .charAt(0)
    .toUpperCase();

  return (
    <div className="min-h-[100dvh] w-full max-w-full overflow-x-clip bg-[#F1F4F8]">
      <div className="mx-auto flex min-h-[100dvh] w-full max-w-[460px] lg:max-w-[1280px] flex-col lg:flex-row overflow-x-clip bg-[#F8F9FB] text-[#0F172A] sm:border-x sm:border-[#E2E8F0] lg:border-x lg:border-[#E2E8F0]">
        {/* Desktop Persistent Left Navigation Sidebar */}
        <aside className="hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col lg:border-r lg:border-[#E2E8F0] lg:bg-white lg:sticky lg:top-0 lg:h-[100dvh]">
          <div className="flex h-16 items-center gap-2.5 border-b border-[#EDF2F7] px-5">
            <button
              type="button"
              onClick={() => setActiveTab('home')}
              className="flex items-center gap-2.5 text-[18px] font-bold tracking-[-0.02em] text-[#0F172A] focus-visible:outline-2 focus-visible:outline-[#1D4ED8] rounded"
            >
              <BrandMark className="h-8 w-8 shrink-0" />
              <span>Asset Track</span>
            </button>
          </div>

          {activeTab !== 'home' && (
            <div className="p-4">
              <button
                type="button"
                onClick={() => handleOpenRecordPayment(null)}
                className="inline-flex h-11 w-full items-center justify-center gap-1.5 rounded-[10px] bg-[#1D4ED8] px-4 text-[13px] font-semibold text-white hover:bg-[#1E40AF] transition-colors shadow-xs"
              >
                <Plus className="h-4 w-4" />
                <span>Record Payment</span>
              </button>
            </div>
          )}

          <nav
            aria-label="Desktop navigation"
            className={`flex-1 space-y-1 px-3 ${activeTab === 'home' ? 'pt-3' : ''}`}
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`flex h-11 w-full items-center gap-3 rounded-[10px] px-3.5 text-[13.5px] font-semibold transition-colors ${
                    isActive
                      ? 'bg-[#EFF6FF] text-[#1D4ED8]'
                      : 'text-[#475569] hover:bg-[#F8F9FB] hover:text-[#0F172A]'
                  }`}
                >
                  <Icon className="h-[18px] w-[18px] stroke-[2]" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="border-t border-[#EDF2F7] p-3">
            <button
              type="button"
              onClick={() => setActiveTab('more')}
              className="flex w-full items-center gap-2.5 rounded-[10px] p-2 text-left hover:bg-[#F8F9FB] transition-colors"
            >
              {cloudUser.photoURL ? (
                <img
                  src={cloudUser.photoURL}
                  alt={cloudUser.displayName || 'Account avatar'}
                  referrerPolicy="no-referrer"
                  className="h-9 w-9 shrink-0 rounded-full border border-[#E2E8F0] object-cover"
                />
              ) : (
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#1D4ED8] text-[13px] font-bold text-white">
                  {userInitial}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12.5px] font-semibold text-[#0F172A]">
                  {liveProfile.name}
                </div>
                <div className="truncate text-[11px] text-[#64748B]">
                  {cloudUser.email}
                </div>
              </div>
            </button>
          </div>
        </aside>

        {/* Main Column */}
        <div className="flex min-w-0 flex-1 flex-col">
        {/* Top App Bar (Mobile + Compact Desktop Utility Header) */}
        <header
          className="sticky top-0 z-30 w-full border-b border-[#E2E8F0] bg-white/95 backdrop-blur-md elevation-tier-2 lg:hidden"
          style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 4px)' }}
        >
          <div className="flex h-14 min-w-0 items-center justify-between gap-2 px-4">
            <button
              type="button"
              onClick={() => setActiveTab('home')}
              className="flex min-w-0 items-center gap-2 text-[18px] font-bold tracking-[-0.02em] text-[#0F172A] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#1D4ED8] rounded"
            >
              <BrandMark className="h-7 w-7 shrink-0" />
              <span>Asset Track</span>
            </button>

            <div className="flex items-center gap-2 shrink-0">
              <PWAInstallButton
                variant="compact"
                onInstalled={() => showToast('Asset Track Cloud installed to home screen')}
              />
              <button
                type="button"
                onClick={() => setActiveTab('more')}
                aria-label="Open account & settings"
                title="Account & Settings"
                className="inline-flex h-10 w-10 items-center justify-center overflow-hidden rounded-full border border-[#E2E8F0] bg-white text-[13px] font-bold text-[#1D4ED8] hover:border-[#BFDBFE] transition-colors"
              >
                {cloudUser.photoURL ? (
                  <img
                    src={cloudUser.photoURL}
                    alt={cloudUser.displayName || 'Account'}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <span>{userInitial}</span>
                )}
              </button>
              {activeTab !== 'home' && (
                <button
                  type="button"
                  onClick={() => handleOpenRecordPayment(null)}
                  className="inline-flex h-10 items-center justify-center gap-1 rounded-[8px] bg-[#1D4ED8] px-3 text-[13px] font-semibold text-white hover:bg-[#1E40AF] active:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0"
                >
                  <Plus className="h-4 w-4" />
                  <span>Record</span>
                </button>
              )}
            </div>
          </div>
        </header>

        {/* Scrollable Content Area */}
        <main className="flex-1 min-w-0 w-full px-4 lg:px-8 pt-4 lg:pt-6 pb-pwa-safe lg:pb-10 space-y-4">
          {activeTab === 'home' && (
            <OverviewView
              properties={liveProperties}
              units={liveUnits}
              tenants={liveTenants}
              obligations={liveObligations}
              ledger={liveLedger}
              cashflow={cashflow}
              onRecordPayment={(unit) => handleOpenRecordPayment(unit)}
              onOpenWhatsApp={(unit, tenant) => setWaContext({ unit, tenant })}
              onQuickDial={handleQuickDial}
              onSelectUnit={(unit) => setDetailUnit(unit)}
              onAssignTenant={(unit) => {
                setOnboardUnit(unit);
                setIsOnboardOpen(true);
              }}
              onNavigateTab={(tab) => {
                if (tab === 'properties') setSelectedPropertyId(null);
                setActiveTab(tab);
              }}
              onSelectProperty={(propertyId) => {
                setSelectedPropertyId(propertyId);
                setPropertiesOccupancyFilter('all');
                setActiveTab('properties');
              }}
              onViewVacantUnits={() => {
                setSelectedPropertyId(null);
                setPropertiesOccupancyFilter('vacant');
                setActiveTab('properties');
              }}
              onInspectMonthInPayments={(monthIso, statusFilter) => {
                setLedgerMonthFilter(monthIso);
                setLedgerStatusFilter(statusFilter ?? 'all');
                setActiveTab('payments');
              }}
              onApplyRenewal={handleApplyRenewal}
              onGenerateObligations={handleGenerateObligations}
              onAddProperty={() => handleOpenAddPropertyOrUnit(null)}
              onInstalledToast={() => showToast('Asset Track Cloud installed to home screen')}
              privacyMode={privacyMode}
              onTogglePrivacyMode={handleTogglePrivacyMode}
              isPro={true}
              onOpenMonthlyReport={handleOpenMonthlyReport}
            />
          )}

          {activeTab === 'properties' && (
            <PropertiesView
              properties={liveProperties}
              units={liveUnits}
              tenants={liveTenants}
              photos={livePhotos}
              onSelectUnit={(unit) => setDetailUnit(unit)}
              onRecordPayment={(unit) => handleOpenRecordPayment(unit)}
              onQuickDial={handleQuickDial}
              onOpenWhatsApp={(unit, tenant) => setWaContext({ unit, tenant })}
              onAssignTenant={(unit) => {
                setOnboardUnit(unit);
                setIsOnboardOpen(true);
              }}
              onAddProperty={() => handleOpenAddPropertyOrUnit(null)}
              onAddUnitForProperty={(propertyId) => handleOpenAddPropertyOrUnit(propertyId)}
              onEditProperty={(p) => setEditingProperty(p)}
              onDeleteProperty={(p) => setDeletingProperty(p)}
              onEditUnit={(u) => setEditingUnit(u)}
              onDeleteUnit={(u) => setDeletingUnit(u)}
              onViewPropertyHistory={(property) =>
                setHistoryTarget({ type: 'property', property })
              }
              onViewUnitHistory={(unit, property) =>
                setHistoryTarget({ type: 'unit', unit, property })
              }
              onShareEnquiry={(property, unit) =>
                setEnquiryContext({ propertyId: property.id, unitId: unit?.id ?? null })
              }
              onQuickAddPropertyPhoto={handleQuickAddPropertyPhoto}
              occupancyFilter={propertiesOccupancyFilter}
              onOccupancyFilterChange={setPropertiesOccupancyFilter}
              selectedPropertyId={selectedPropertyId}
              onClearSelectedProperty={() => setSelectedPropertyId(null)}
              privacyMode={privacyMode}
            />
          )}

          {activeTab === 'tenants' && (
            <TenantsView
              tenants={liveTenants}
              exTenants={liveExTenants}
              units={liveUnits}
              properties={liveProperties}
              ledger={liveLedger}
              onQuickDial={handleQuickDial}
              onOpenWhatsApp={(unit, tenant) => setWaContext({ unit, tenant })}
              onSelectUnit={(unit) => setDetailUnit(unit)}
              onAcceptAdvanceRent={(unit) => handleOpenRecordPayment(unit, 'advance')}
              onOnboardTenant={() => {
                setOnboardUnit(null);
                setIsOnboardOpen(true);
              }}
              onEditTenant={(t) => setEditingTenant(t)}
              onDeleteTenant={(t) => setMoveOutTenant(t)}
              onOpenTenantDoc={handleOpenLocalDoc}
              defaultGstRate={liveProfile.defaultGstRate}
              privacyMode={privacyMode}
            />
          )}

          {activeTab === 'payments' && (
            <LedgersView
              ledger={liveLedger}
              units={liveUnits}
              properties={liveProperties}
              obligations={liveObligations}
              tenants={liveTenants}
              selectedMonth={ledgerMonthFilter}
              onSelectMonth={setLedgerMonthFilter}
              statusFilter={ledgerStatusFilter}
              onStatusFilterChange={setLedgerStatusFilter}
              isRefreshing={isRefreshingLedger}
              ledgerError={ledgerError}
              onRefreshLedger={handleRefreshLedger}
              onClearError={() => {
                setLedgerError(null);
                handleRefreshLedger();
              }}
              onAddExpense={() => setIsAddExpenseOpen(true)}
              onEditExpense={(entry) => setEditingExpense(entry)}
              onRecordForUnit={(unit) => handleOpenRecordPayment(unit)}
              onViewReceipt={(entry) => setReceiptEntry(entry)}
              onOpenPrivateReceiptDoc={handleOpenPrivateReceiptDoc}
              onReversePayment={handleReversePayment}
              onExportSuccess={() => showToast('Exported payments CSV')}
              privacyMode={privacyMode}
              isPro={true}
              onOpenMonthlyReport={handleOpenMonthlyReport}
            />
          )}

          {activeTab === 'more' && (
            <MoreView
              profile={liveProfile}
              userEmail={cloudUser.email || ''}
              userDisplayName={cloudUser.displayName || liveProfile.name}
              userPhotoUrl={cloudUser.photoURL}
              activityEvents={activityEvents}
              lastBackupAtIso={lastBackupAtIso}
              propertyCount={liveProperties.length}
              unitCount={liveUnits.length}
              onOpenMonthlyReport={() => handleOpenMonthlyReport()}
              notificationPreferences={notificationPreferences}
              scheduledAlerts={scheduledOfflineAlerts}
              onUpdateNotificationPreferences={async (prefs) => {
                await updateCloudNotificationPreferences(cloudUser.uid, prefs);
                showToast(
                  prefs.enabled ? 'Alert preferences saved to Cloud' : 'Device alerts paused',
                  'info'
                );
              }}
              onUpdateProfile={async (next) => {
                await updateCloudProfile(cloudUser.uid, next, cloudUser.email);
                showToast('Saved HRA profile to Cloud');
              }}
              onSignOut={handleSignOut}
              onExportBackup={() => setIsExportBackupOpen(true)}
              onImportBackup={handleSelectBackupFileInApp}
              onRequestResetAppData={() => setIsResetAppConfirmOpen(true)}
              onOpenLegalDoc={(tab) => setLegalDocTab(tab)}
              onOpenTour={() => setIsTourOpen(true)}
              onInstalledToast={() => showToast('Asset Track Cloud installed to home screen')}
              onToast={showToast}
            />
          )}
        </main>
        </div>

        {/* Fixed 5-Tab Mobile Bottom Navigation (Hidden on Desktop) */}
        <nav
          aria-label="Mobile bottom navigation"
          className="fixed bottom-0 left-0 right-0 z-40 mx-auto w-full max-w-[460px] border-t border-[#E2E8F0] bg-white/95 backdrop-blur-md lg:hidden"
          style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
        >
          <div className="grid h-16 grid-cols-5">
            {navItems.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`flex min-h-[44px] flex-col items-center justify-center gap-1 transition-colors ${
                    isActive ? 'text-[#1D4ED8]' : 'text-[#64748B] hover:text-[#0F172A]'
                  }`}
                >
                  <Icon className="h-[20px] w-[20px] stroke-[2]" />
                  <span className="text-[10px] font-semibold leading-none tracking-[0.01em] whitespace-nowrap">
                    {item.label}
                  </span>
                </button>
              );
            })}
          </div>
        </nav>

        {/* Interactive Mobile Bottom Action Sheets */}
        <RecordPaymentSheet
          isOpen={isPaymentSheetOpen}
          onClose={() => setIsPaymentSheetOpen(false)}
          units={liveUnits}
          tenants={liveTenants}
          obligations={liveObligations}
          existingEntries={liveLedger}
          initialUnit={paymentSheetUnit}
          initialMode={paymentSheetMode}
          defaultGstRate={liveProfile.defaultGstRate}
          referenceDateIso={toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata')}
          onSubmit={handleRecordPaymentSubmit}
        />

        <WhatsAppReminderSheet
          isOpen={Boolean(waContext)}
          onClose={() => setWaContext(null)}
          unit={waContext?.unit ?? null}
          tenant={waContext?.tenant ?? null}
          property={waProperty}
          obligation={waObligation}
          recentLogs={waRecentLogs}
          landlordProfile={liveProfile}
          onMarkUserReported={async ({
            unit,
            tenant,
            selectedPhoneE164,
            contactLabel,
          }) => {
            try {
              await logCloudReminder(cloudUser.uid, {
                unit,
                tenant,
                obligationId: waObligation?.id,
                selectedPhone: selectedPhoneE164,
                contactLabel,
              });
              showToast(`Logged WhatsApp reminder for ${tenant.name}`);
            } catch (err) {
              showToast(
                err instanceof Error ? err.message : 'Failed to log reminder',
                'error'
              );
              throw err;
            }
          }}
        />

        <RentReceiptSheet
          isOpen={Boolean(receiptEntry)}
          onClose={() => setReceiptEntry(null)}
          entry={receiptEntry}
          unit={receiptUnit}
          property={receiptProperty}
          tenant={receiptTenant}
          landlordProfile={liveProfile}
          onCopied={() => showToast('HRA rent receipt copied to clipboard')}
          onPdfGenerated={(fileName) => showToast(`Downloaded ${fileName}`)}
        />

        <UnitDetailSheet
          isOpen={Boolean(detailUnitLive)}
          onClose={() => setDetailUnit(null)}
          unit={detailUnitLive}
          property={detailProperty}
          tenant={detailTenant}
          obligation={detailObligation}
          reminderLogs={detailReminderLogs}
          unitLedger={detailLedger}
          photos={livePhotos}
          onRecordPayment={(u) => handleOpenRecordPayment(u)}
          onAcceptAdvanceRent={(u) => handleOpenRecordPayment(u, 'advance')}
          onAssignTenant={(u) => {
            setOnboardUnit(u);
            setIsOnboardOpen(true);
          }}
          onQuickDial={handleQuickDial}
          onEditUnit={(u) => setEditingUnit(u)}
          onDeleteUnit={(u) => setDeletingUnit(u)}
          onViewUnitHistory={(u, prop) =>
            setHistoryTarget({ type: 'unit', unit: u, property: prop })
          }
          onMoveOutTenant={(t) => setMoveOutTenant(t)}
          onOpenTenantDoc={handleOpenLocalDoc}
          loadTenantDoc={(docId) =>
            cloudUser ? getCloudAttachmentDoc(cloudUser.uid, docId) : Promise.resolve(null)
          }
          onShareEnquiry={(property, unit) =>
            setEnquiryContext({ propertyId: property.id, unitId: unit.id })
          }
          onAddUnitPhotos={handleQuickAddUnitPhotos}
          onDeletePhoto={handleDeletePhoto}
          defaultGstRate={liveProfile.defaultGstRate}
          privacyMode={privacyMode}
        />

        <ShareEnquirySheet
          isOpen={Boolean(enquiryProperty)}
          onClose={() => setEnquiryContext(null)}
          property={enquiryProperty}
          unit={enquiryUnit}
          unitsInProperty={enquiryUnitsInProperty}
          photos={livePhotos}
          landlordProfile={liveProfile}
          onQuickAddPropertyPhoto={handleQuickAddPropertyPhoto}
          onQuickAddUnitPhotos={handleQuickAddUnitPhotos}
          onToast={showToast}
        />

        <AddPropertyUnitSheet
          isOpen={isAddUnitOpen}
          onClose={() => {
            setIsAddUnitOpen(false);
            setAddSheetInitPropId(null);
          }}
          properties={liveProperties}
          initialPropertyId={addSheetInitPropId}
          canAddUnit={true}
          canAddProperty={true}
          onAddUnit={handleAddUnit}
          onAddProperty={handleAddProperty}
        />

        <AddExpenseSheet
          isOpen={isAddExpenseOpen}
          onClose={() => setIsAddExpenseOpen(false)}
          units={liveUnits}
          defaultGstRate={liveProfile.defaultGstRate}
          onSubmit={handleAddExpense}
        />

        <OnboardTenantSheet
          isOpen={isOnboardOpen}
          onClose={() => setIsOnboardOpen(false)}
          units={liveUnits}
          initialUnit={onboardUnit}
          defaultGstRate={liveProfile.defaultGstRate}
          onSubmit={handleOnboardTenant}
        />

        <EditPropertySheet
          isOpen={Boolean(editingProperty)}
          onClose={() => setEditingProperty(null)}
          property={editingProperty}
          currentPhoto={
            editingProperty
              ? (editingProperty.photoId
                  ? livePhotos.find((p) => p.id === editingProperty.photoId)
                  : livePhotos.find(
                      (p) => p.targetType === 'property' && p.targetId === editingProperty.id
                    )) ?? null
              : null
          }
          onSubmit={handleUpdateProperty}
        />

        <EditUnitSheet
          isOpen={Boolean(editingUnit)}
          onClose={() => setEditingUnit(null)}
          unit={editingUnit}
          propertyName={
            editingUnit
              ? liveProperties.find((p) => p.id === editingUnit.propertyId)?.name
              : undefined
          }
          existingPhotos={
            editingUnit
              ? livePhotos.filter(
                  (p) => p.targetType === 'unit' && p.targetId === editingUnit.id
                )
              : []
          }
          onSubmit={handleUpdateUnit}
        />

        <EditTenantSheet
          isOpen={Boolean(editingTenant)}
          onClose={() => setEditingTenant(null)}
          tenant={editingTenant}
          unit={
            editingTenant
              ? liveUnits.find((u) => u.id === editingTenant.unitId) ?? null
              : null
          }
          defaultGstRate={liveProfile.defaultGstRate}
          loadPrivateDetails={async (tenantId) => {
            const found =
              liveTenants.find((t) => t.id === tenantId) ??
              liveExTenants.find((t) => t.id === tenantId);
            if (!found) return null;
            return {
              panNumber: found.panNumber ?? '',
              email: found.email ?? '',
            };
          }}
          onOpenTenantDoc={handleOpenLocalDoc}
          onSubmit={handleUpdateTenant}
        />

        <ConfirmActionSheet
          isOpen={Boolean(deletingProperty)}
          onClose={() => setDeletingProperty(null)}
          title="Delete Property Estate"
          subtitle={deletingProperty?.name}
          message={`Remove "${deletingProperty?.name ?? ''}" and its units from your active properties?`}
          detailNote="Past rent receipts and expense ledger entries are preserved for tax & audit history."
          confirmLabel="Delete Estate"
          onConfirm={handleConfirmDeleteProperty}
        />

        <ConfirmActionSheet
          isOpen={Boolean(deletingUnit)}
          onClose={() => setDeletingUnit(null)}
          title="Delete Rental Unit"
          subtitle={deletingUnit?.unitCode}
          message={`Remove unit ${deletingUnit?.unitCode ?? ''} (${deletingUnit?.title ?? ''}) from your portfolio?`}
          detailNote="Any active lease on this unit will be closed and historical payment records remain preserved in your ledger."
          confirmLabel="Delete Unit"
          onConfirm={handleConfirmDeleteUnit}
        />

        <MoveOutSettlementSheet
          isOpen={Boolean(moveOutTenant)}
          onClose={() => setMoveOutTenant(null)}
          tenant={moveOutTenant}
          unit={
            moveOutTenant
              ? liveUnits.find(
                  (u) => u.id === moveOutTenant.unitId || u.tenantId === moveOutTenant.id
                ) ?? null
              : null
          }
          property={
            moveOutTenant
              ? (() => {
                  const matchedUnit = liveUnits.find(
                    (u) => u.id === moveOutTenant.unitId || u.tenantId === moveOutTenant.id
                  );
                  return matchedUnit
                    ? liveProperties.find((p) => p.id === matchedUnit.propertyId) ?? null
                    : null;
                })()
              : null
          }
          openRentBalance={
            moveOutTenant
              ? liveObligations
                  .filter((o) => o.tenantId === moveOutTenant.id && o.balance > 0)
                  .reduce((sum, o) => sum + o.balance, 0)
              : 0
          }
          onConfirmMoveOut={handleConfirmMoveOutTenant}
        />

        <ConfirmActionSheet
          isOpen={isResetAppConfirmOpen}
          onClose={() => setIsResetAppConfirmOpen(false)}
          title="Reset Cloud Portfolio Data"
          subtitle={liveProfile.name}
          message="Clear every property, rental unit, tenant, lease, rent obligation, payment ledger entry, expense, reminder log, and activity event stored in your Cloud workspace?"
          detailNote="Your Google account and Landlord HRA profile remain intact so you can immediately add fresh estates."
          confirmLabel="Reset Cloud Data"
          confirmingLabel="Resetting..."
          onConfirm={handleConfirmResetAppData}
        />

        <ExportEncryptedBackupSheet
          isOpen={isExportBackupOpen}
          onClose={() => setIsExportBackupOpen(false)}
          onExport={handlePerformEncryptedExport}
        />

        <RestoreEncryptedBackupSheet
          isOpen={Boolean(pendingRestoreModal)}
          onClose={() => setPendingRestoreModal(null)}
          inspected={pendingRestoreModal?.inspected ?? null}
          rawText={pendingRestoreModal?.rawText ?? ''}
          hasExistingData={
            liveProperties.length > 0 ||
            liveUnits.length > 0 ||
            liveTenants.length > 0 ||
            liveLedger.length > 0
          }
          onConfirmRestore={handleConfirmRestoreInApp}
        />

        <MonthlyReportSheet
          isOpen={isMonthlyReportOpen}
          onClose={() => setIsMonthlyReportOpen(false)}
          initialMonthIso={monthlyReportInitMonth}
          properties={liveProperties}
          units={liveUnits}
          tenants={liveTenants}
          exTenants={liveExTenants}
          obligations={liveObligations}
          ledger={liveLedger}
          landlordProfile={liveProfile}
          privacyMode={privacyMode}
          onToast={showToast}
        />

        <EditExpenseSheet
          isOpen={Boolean(editingExpense)}
          entry={editingExpense}
          units={liveUnits}
          properties={liveProperties}
          onClose={() => setEditingExpense(null)}
          onUpdate={handleUpdateExpense}
          onDelete={handleDeleteExpense}
        />

        <HistorySheet
          isOpen={Boolean(historyTarget)}
          onClose={() => setHistoryTarget(null)}
          title={
            historyTarget?.type === 'property'
              ? `${historyTarget.property.name} — Audit History`
              : historyTarget?.type === 'unit'
                ? `${historyTarget.unit.unitCode} — Audit History`
                : 'Audit History'
          }
          subtitle={
            historyTarget?.type === 'property'
              ? `${historyTarget.property.locality}, ${historyTarget.property.city}`
              : historyTarget?.type === 'unit'
                ? [
                    historyTarget.unit.title,
                    historyTarget.property?.name ??
                      liveProperties.find((p) => p.id === historyTarget.unit.propertyId)?.name,
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : undefined
          }
          ledgerEntries={scopedHistory.ledgerEntries}
          historyEvents={scopedHistory.historyEvents}
          units={liveUnits}
          properties={liveProperties}
          onViewReceipt={(entry) => {
            setHistoryTarget(null);
            setReceiptEntry(entry);
          }}
          defaultTab="activity"
          privacyMode={privacyMode}
        />

        <LegalDocumentSheet
          isOpen={Boolean(legalDocTab)}
          activeTab={legalDocTab ?? 'privacy'}
          onTabChange={(tab) => setLegalDocTab(tab)}
          onClose={() => setLegalDocTab(null)}
        />

        <AppTourGuideModal
          isOpen={isTourOpen}
          hasProperties={liveProperties.length > 0}
          onNavigateTab={(tab) => {
            if (tab === 'properties') setSelectedPropertyId(null);
            setActiveTab(tab);
          }}
          onClose={() => {
            if (cloudUser) markAppTourSeen(cloudUser.uid);
            setIsTourOpen(false);
          }}
          onAddFirstProperty={() => {
            if (cloudUser) markAppTourSeen(cloudUser.uid);
            setIsTourOpen(false);
            setActiveTab('properties');
            handleOpenAddPropertyOrUnit(null);
          }}
        />

        <Toast toast={toast} onDismiss={() => setToast(null)} />
      </div>
    </div>
  );
}
