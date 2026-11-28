import React, { useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Building2,
  Home,
  LogOut,
  MoreHorizontal,
  Plus,
  ReceiptIndianRupee,
  Users,
} from 'lucide-react';
import {
  auth,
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
  calculateProratedRentForMoveIn,
  formatBillingCycleLabel,
  toDateOnlyInTimeZone,
} from './domain/rentWorkflow';
import {
  ActivityAuditRecord,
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
import { saveOrShareExportFile } from './utils/mobileDownload';
import { OverviewView } from './components/OverviewView';
import { PropertiesView } from './components/PropertiesView';
import { LedgersView } from './components/LedgersView';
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
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const [y, m, d] = iso.split('-').map(Number);
  const targetStart = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(
    Date.UTC(targetStart.getUTCFullYear(), targetStart.getUTCMonth() + 1, 0)
  ).getUTCDate();
  const clampedDay = Math.min(d, lastDay);
  return `${targetStart.getUTCFullYear()}-${String(targetStart.getUTCMonth() + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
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
  const [isResetAppConfirmOpen, setIsResetAppConfirmOpen] = useState(false);
  const [ledgerMonthFilter, setLedgerMonthFilter] = useState<string>('all');
  const [propertiesOccupancyFilter, setPropertiesOccupancyFilter] = useState<
    'all' | 'occupied' | 'vacant'
  >('all');

  const showToast = (message: string, tone: 'success' | 'info' | 'error' = 'success') => {
    setToast({ id: String(Date.now()), message, tone });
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
          await ensureCloudWorkspace(user);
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
      },
      (err) => {
        setLedgerError(err.message);
      }
    );
  }, [authReady, cloudUser, cloudRefreshTick]);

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
    const timer = setTimeout(() => setToast(null), 3800);
    return () => clearTimeout(timer);
  }, [toast]);

  const cashflow = useMemo<MonthlyCashflow[]>(() => {
    const currentCycleIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata').slice(0, 7);
    const cycles = getLastSixCycleMonths(currentCycleIso);

    return cycles.map((cycleIso) => {
      const cycleObs = liveObligations.filter((o) => o.billingCycle === cycleIso);
      const expectedFromObs = cycleObs.reduce((sum, o) => sum + o.amountDue, 0);

      let expected = expectedFromObs;
      if (cycleIso === currentCycleIso) {
        const coveredUnitIds = new Set(cycleObs.map((o) => o.unitId));
        const tenantById = new Map(liveTenants.map((t) => [t.id, t]));
        const uncoveredRent = liveUnits
          .filter((u) => u.status !== 'vacant' && !coveredUnitIds.has(u.id))
          .reduce((sum, u) => {
            const ten = u.tenantId ? tenantById.get(u.tenantId) : undefined;
            return (
              sum +
              calculateProratedRentForMoveIn({
                monthlyRentRupees: u.monthlyRent,
                billingCycle: cycleIso,
                leaseStartIso: ten?.leaseStart,
              }).effectiveRentRupees
            );
          }, 0);
        expected += uncoveredRent;
      }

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
        expected,
        collected,
        expenses,
      };
    });
  }, [liveObligations, liveLedger, liveUnits, liveTenants]);

  const handleSignInWithGoogle = async () => {
    if (isAuthBusy) return;
    setIsAuthBusy(true);
    setAuthError(null);
    try {
      const user = await signInWithGoogle();
      await ensureCloudWorkspace(user);
      showToast('Signed in to Asset Track Cloud');
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setAuthError(null);
      } else {
        setAuthError(
          err instanceof Error
            ? err.message
            : 'Unable to sign in with Google right now. Please try again.'
        );
      }
    } finally {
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

  const handleOpenRecordPayment = (unit: Unit | null = null) => {
    setPaymentSheetUnit(unit);
    setIsPaymentSheetOpen(true);
  };

  const handleRecordPaymentSubmit = async (payload: {
    unitId: string;
    obligationId?: string;
    rentAmount: number;
    utilityAmount: number;
    mode: PaymentMode;
    referenceId: string;
    notes: string;
    date: string;
    submissionId: string;
    receiptFile?: File;
  }) => {
    if (!cloudUser) return;
    const targetUnit = liveUnits.find((u) => u.id === payload.unitId);
    if (!targetUnit) {
      showToast('Select a valid unit before recording payment', 'error');
      throw new Error('Invalid unit');
    }

    const tenant = liveTenants.find((t) => t.id === targetUnit.tenantId);
    const totalAmount = payload.rentAmount + payload.utilityAmount;
    const cycleIso = payload.date.slice(0, 7);
    const matchedObligation =
      (payload.obligationId
        ? liveObligations.find((o) => o.id === payload.obligationId)
        : undefined) ??
      liveObligations.find((o) => o.unitId === targetUnit.id && o.balance > 0) ??
      liveObligations.find(
        (o) => o.unitId === targetUnit.id && o.billingCycle === cycleIso
      );

    try {
      await recordCloudPayment(
        cloudUser.uid,
        {
          unit: targetUnit,
          tenantId: tenant?.id || targetUnit.tenantId || 'tenant_walkin',
          leaseId: targetUnit.activeLeaseId || `lease_${targetUnit.id}`,
          obligationId: matchedObligation?.id,
          rentRupees: payload.rentAmount,
          utilityRupees: payload.utilityAmount,
          mode: payload.mode,
          referenceId: payload.referenceId,
          notes: payload.notes,
          submissionId: payload.submissionId,
          paidOnDate: payload.date,
          receiptFile: payload.receiptFile,
        },
        portfolioStateRef.current
      );
      showToast(`Saved ${formatINR(totalAmount)} for ${targetUnit.unitCode}`);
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
    mode: PaymentMode;
    notes: string;
  }) => {
    if (!cloudUser) return;
    const unit = liveUnits.find((u) => u.id === payload.unitId);
    if (!unit) {
      showToast('Select a unit before logging a bill', 'error');
      throw new Error('Unit required');
    }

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
          mode: payload.mode,
          notes: payload.notes,
        },
        portfolioStateRef.current
      );
      showToast(`Logged ${formatINR(payload.amount)} for ${unit.unitCode}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Failed to log expense';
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
    leaseEnd: string;
    escalationPercent: number;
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
  const receiptTenant = receiptUnit?.tenantId
    ? liveTenants.find((t) => t.id === receiptUnit.tenantId) ?? null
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

  // 3. Active Cloud Workspace Shell (100% Free Pro)
  return (
    <div className="min-h-[100dvh] w-full max-w-full overflow-x-clip bg-[#F1F4F8]">
      <div className="mx-auto flex min-h-[100dvh] w-full max-w-[430px] flex-col overflow-x-clip bg-[#F8F9FB] text-[#0F172A] sm:border-x sm:border-[#E2E8F0]">
        {/* Mobile Top App Bar */}
        <header
          className="sticky top-0 z-30 w-full border-b border-[#E2E8F0] bg-white/95 backdrop-blur-md elevation-tier-2"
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
                onClick={handleSignOut}
                aria-label="Sign out of Cloud account"
                title="Sign Out"
                className="inline-flex h-10 w-10 items-center justify-center rounded-[8px] border border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F1F4F8] hover:text-[#0F172A] transition-colors"
              >
                <LogOut className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => handleOpenRecordPayment(null)}
                className="inline-flex h-10 items-center justify-center gap-1 rounded-[8px] bg-[#1D4ED8] px-3 text-[13px] font-semibold text-white hover:bg-[#1E40AF] active:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="h-4 w-4" />
                <span>Record</span>
              </button>
            </div>
          </div>
        </header>

        {/* Scrollable Mobile Content Area */}
        <main className="flex-1 min-w-0 w-full px-4 pt-4 pb-pwa-safe space-y-4">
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
              onNavigateTab={(tab) => setActiveTab(tab)}
              onViewVacantUnits={() => {
                setPropertiesOccupancyFilter('vacant');
                setActiveTab('properties');
              }}
              onInspectMonthInPayments={(monthIso) => {
                setLedgerMonthFilter(monthIso);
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
              onShareEnquiry={(property, unit) =>
                setEnquiryContext({ propertyId: property.id, unitId: unit?.id ?? null })
              }
              onQuickAddPropertyPhoto={handleQuickAddPropertyPhoto}
              occupancyFilter={propertiesOccupancyFilter}
              onOccupancyFilterChange={setPropertiesOccupancyFilter}
              privacyMode={privacyMode}
            />
          )}

          {activeTab === 'tenants' && (
            <TenantsView
              tenants={liveTenants}
              exTenants={liveExTenants}
              units={liveUnits}
              properties={liveProperties}
              onQuickDial={handleQuickDial}
              onOpenWhatsApp={(unit, tenant) => setWaContext({ unit, tenant })}
              onSelectUnit={(unit) => setDetailUnit(unit)}
              onOnboardTenant={() => {
                setOnboardUnit(null);
                setIsOnboardOpen(true);
              }}
              onEditTenant={(t) => setEditingTenant(t)}
              onDeleteTenant={(t) => setMoveOutTenant(t)}
              onOpenTenantDoc={handleOpenLocalDoc}
              privacyMode={privacyMode}
            />
          )}

          {activeTab === 'payments' && (
            <LedgersView
              ledger={liveLedger}
              units={liveUnits}
              properties={liveProperties}
              obligations={liveObligations}
              selectedMonth={ledgerMonthFilter}
              onSelectMonth={setLedgerMonthFilter}
              isRefreshing={isRefreshingLedger}
              ledgerError={ledgerError}
              onRefreshLedger={handleRefreshLedger}
              onClearError={() => {
                setLedgerError(null);
                handleRefreshLedger();
              }}
              onAddExpense={() => setIsAddExpenseOpen(true)}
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
              onInstalledToast={() => showToast('Asset Track Cloud installed to home screen')}
              onToast={showToast}
            />
          )}
        </main>

        {/* Fixed 5-Tab Mobile Bottom Navigation */}
        <nav
          aria-label="Mobile bottom navigation"
          className="fixed bottom-0 left-0 right-0 z-40 mx-auto w-full max-w-[430px] border-t border-[#E2E8F0] bg-white/95 backdrop-blur-md"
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
          onAssignTenant={(u) => {
            setOnboardUnit(u);
            setIsOnboardOpen(true);
          }}
          onQuickDial={handleQuickDial}
          onEditUnit={(u) => setEditingUnit(u)}
          onDeleteUnit={(u) => setDeletingUnit(u)}
          onMoveOutTenant={(t) => setMoveOutTenant(t)}
          onOpenTenantDoc={handleOpenLocalDoc}
          onShareEnquiry={(property, unit) =>
            setEnquiryContext({ propertyId: property.id, unitId: unit.id })
          }
          onAddUnitPhotos={handleQuickAddUnitPhotos}
          onDeletePhoto={handleDeletePhoto}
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
          onSubmit={handleAddExpense}
        />

        <OnboardTenantSheet
          isOpen={isOnboardOpen}
          onClose={() => setIsOnboardOpen(false)}
          units={liveUnits}
          initialUnit={onboardUnit}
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

        <Toast toast={toast} onDismiss={() => setToast(null)} />
      </div>
    </div>
  );
}
