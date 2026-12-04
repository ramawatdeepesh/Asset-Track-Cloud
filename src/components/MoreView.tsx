import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Award,
  Bell,
  CalendarClock,
  CheckCircle2,
  Cloud,
  Compass,
  Download,
  FileSpreadsheet,
  FileText,
  LogOut,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Smartphone,
  Upload,
  UserCheck,
} from 'lucide-react';
import {
  ActivityAuditRecord,
  GstRateOption,
  LandlordProfile,
  LocalNotificationPreferences,
} from '../types/assetTrack';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  getNotificationPermissionStatus,
  NotificationPermissionStatus,
  requestNotificationPermission,
  ScheduledOfflineAlertPreview,
  sendTestOfflineNotification,
} from '../services/localNotifications';
import { formatIndianDate } from '../utils/formatters';
import {
  formatGstinInput,
  GST_DROPDOWN_OPTIONS,
  isValidGstin,
  normalizeGstRate,
} from '../utils/gst';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { forceCleanReload } from '../services/sessionRefresh';
import { PWAInstallButton } from './PWAInstallBanner';
import { FieldError, PermissionDeniedState } from './StateViews';

interface MoreViewProps {
  profile: LandlordProfile;
  userEmail: string;
  userDisplayName: string;
  userPhotoUrl?: string | null;
  activityEvents: ActivityAuditRecord[];
  lastBackupAtIso?: string;
  propertyCount: number;
  unitCount: number;
  onOpenMonthlyReport?: () => void;
  notificationPreferences?: LocalNotificationPreferences;
  scheduledAlerts?: ScheduledOfflineAlertPreview[];
  onUpdateNotificationPreferences: (
    prefs: LocalNotificationPreferences
  ) => Promise<void> | void;
  onUpdateProfile: (profile: LandlordProfile) => Promise<void> | void;
  onSignOut: () => Promise<void> | void;
  onExportBackup: () => Promise<void> | void;
  onImportBackup: (rawText: string) => Promise<void> | void;
  onRequestResetAppData: () => void;
  onOpenLegalDoc?: (tab: 'privacy' | 'terms') => void;
  onOpenTour?: () => void;
  onInstalledToast: () => void;
  onToast: (message: string, tone?: 'success' | 'info' | 'error') => void;
}

export const MoreView: React.FC<MoreViewProps> = ({
  profile,
  userEmail,
  userDisplayName,
  userPhotoUrl,
  activityEvents,
  lastBackupAtIso,
  propertyCount,
  unitCount,
  onOpenMonthlyReport,
  notificationPreferences = DEFAULT_NOTIFICATION_PREFERENCES,
  scheduledAlerts = [],
  onUpdateNotificationPreferences,
  onUpdateProfile,
  onSignOut,
  onExportBackup,
  onImportBackup,
  onRequestResetAppData,
  onOpenLegalDoc,
  onOpenTour,
  onInstalledToast,
  onToast,
}) => {
  const [name, setName] = useState(profile.name);
  const [upiId, setUpiId] = useState(profile.upiId);
  const [pan, setPan] = useState(profile.pan ?? '');
  const [gstin, setGstin] = useState(profile.gstin ?? '');
  const [gstLegalName, setGstLegalName] = useState(profile.gstLegalName ?? '');
  const [defaultGstRate, setDefaultGstRate] = useState<GstRateOption>(
    normalizeGstRate(profile.defaultGstRate ?? 0)
  );
  const [errors, setErrors] = useState<{
    name?: string;
    upiId?: string;
    pan?: string;
    gstin?: string;
  }>({});
  const [isSavingProfile, setIsSavingProfile] = useState(false);

  const [isExporting, setIsExporting] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isSendingTestAlert, setIsSendingTestAlert] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [isRefreshingSession, setIsRefreshingSession] = useState(false);

  const restoreInputRef = useRef<HTMLInputElement | null>(null);
  const syncedProfileRef = useRef<string>(
    `${profile.name}|${profile.upiId}|${profile.pan ?? ''}|${profile.gstin ?? ''}|${profile.gstLegalName ?? ''}|${profile.defaultGstRate ?? 0}`
  );

  useEffect(() => {
    const nextSig = `${profile.name}|${profile.upiId}|${profile.pan ?? ''}|${profile.gstin ?? ''}|${profile.gstLegalName ?? ''}|${profile.defaultGstRate ?? 0}`;
    if (syncedProfileRef.current !== nextSig) {
      syncedProfileRef.current = nextSig;
      setName(profile.name);
      setUpiId(profile.upiId);
      setPan(profile.pan ?? '');
      setGstin(profile.gstin ?? '');
      setGstLegalName(profile.gstLegalName ?? '');
      setDefaultGstRate(normalizeGstRate(profile.defaultGstRate ?? 0));
    }
  }, [
    profile.name,
    profile.upiId,
    profile.pan,
    profile.gstin,
    profile.gstLegalName,
    profile.defaultGstRate,
  ]);

  const [notifPerm, setNotifPerm] = useState<NotificationPermissionStatus>('prompt');
  const { isInstallable, isInstalled, isIOS } = usePWAInstall();

  useEffect(() => {
    getNotificationPermissionStatus().then(setNotifPerm).catch(() => {});
  }, []);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingProfile) return;

    const nextErrors: {
      name?: string;
      upiId?: string;
      pan?: string;
      gstin?: string;
    } = {};
    if (name.trim().length < 3) {
      nextErrors.name = 'Enter landlord or portfolio name (at least 3 characters).';
    }
    const cleanUpi = upiId.trim();
    if (cleanUpi && !/^[\w.-]+@[\w.-]+$/.test(cleanUpi)) {
      nextErrors.upiId = 'Enter a valid UPI VPA (e.g. landlord@icici).';
    }
    const cleanPan = pan.trim().toUpperCase();
    if (cleanPan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(cleanPan)) {
      nextErrors.pan = 'Enter a valid 10-character PAN (e.g. ABCDE1234F) or leave blank.';
    }
    const cleanGstin = formatGstinInput(gstin);
    if (cleanGstin && !isValidGstin(cleanGstin)) {
      nextErrors.gstin = 'Enter a valid 15-character GSTIN (e.g. 29ABCDE1234F1Z5) or leave blank.';
    }

    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setIsSavingProfile(true);
    try {
      await onUpdateProfile({
        name: name.trim(),
        upiId: cleanUpi,
        pan: cleanPan || undefined,
        gstin: cleanGstin || undefined,
        gstLegalName: gstLegalName.trim() || undefined,
        defaultGstRate,
      });
    } catch {
      // Toast handled by parent
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleBackupUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setIsImporting(true);
    try {
      const text = await file.text();
      await onImportBackup(text);
    } catch (err) {
      onToast(
        err instanceof Error ? err.message : 'Failed to read backup file',
        'error'
      );
    } finally {
      setIsImporting(false);
    }
  };

  const handleRequestNotifications = async () => {
    const result = await requestNotificationPermission();
    setNotifPerm(result);
    if (result === 'granted') {
      onToast('Device rent & lease alerts enabled');
    } else if (result === 'denied') {
      onToast('Notifications blocked by device settings', 'error');
    }
  };

  const handleToggleAlertPref = async (
    field: 'enabled' | 'rentDueAlerts' | 'overdueAlerts' | 'leaseExpiryAlerts'
  ) => {
    const nextPrefs: LocalNotificationPreferences = {
      ...notificationPreferences,
      [field]: !notificationPreferences[field],
    };
    await onUpdateNotificationPreferences(nextPrefs);
  };

  const isDenied = notifPerm === 'denied';
  const initials = (userDisplayName || userEmail || 'U').trim().charAt(0).toUpperCase();

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-[22px] font-bold leading-7 tracking-[-0.015em] text-[#0F172A]">
          More &amp; Settings
        </h1>
        <p className="text-[12px] text-[#475569]">
          Cloud sync, free Pro tools, encrypted backups &amp; HRA profile
        </p>
      </div>

      {/* Cloud Account & 100% Free Pro Plan */}
      <section className="rounded-[16px] border border-[#E2E8F0] bg-white p-4 elevation-tier-1 space-y-3">
        <div className="flex items-center justify-between gap-2 border-b border-[#EDF2F7] pb-3">
          <div className="flex items-center gap-2">
            <Cloud className="h-4 w-4 text-[#1D4ED8]" />
            <h2 className="text-[15px] font-semibold text-[#0F172A]">
              Cloud Account &amp; Pro Plan
            </h2>
          </div>
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#059669]">
            <Award className="h-3.5 w-3.5" />
            <span>Cloud Pro · 100% Free</span>
          </span>
        </div>

        <div className="flex items-center justify-between gap-3 rounded-[10px] border border-[#EDF2F7] bg-[#F8F9FB] px-3 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            {userPhotoUrl ? (
              <img
                src={userPhotoUrl}
                alt={userDisplayName || 'Google account avatar'}
                referrerPolicy="no-referrer"
                className="h-9 w-9 shrink-0 rounded-full border border-[#E2E8F0] object-cover"
              />
            ) : (
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#1D4ED8] text-[13px] font-bold text-white">
                {initials}
              </div>
            )}
            <div className="min-w-0">
              <div className="truncate text-[13px] font-semibold text-[#0F172A]">
                {userDisplayName || profile.name}
              </div>
              <div className="truncate text-[11px] text-[#475569]">
                {userEmail}
              </div>
            </div>
          </div>

          {!confirmSignOut ? (
            <button
              type="button"
              disabled={isSigningOut}
              onClick={() => setConfirmSignOut(true)}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12px] font-semibold text-[#0F172A] hover:bg-[#F1F4F8] disabled:opacity-60"
            >
              <LogOut className="h-3.5 w-3.5 text-[#475569]" />
              <span>Sign Out</span>
            </button>
          ) : (
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={isSigningOut}
                onClick={() => setConfirmSignOut(false)}
                className="inline-flex h-9 items-center rounded-[8px] border border-[#E2E8F0] bg-white px-2.5 text-[11.5px] font-semibold text-[#475569]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSigningOut}
                onClick={async () => {
                  setIsSigningOut(true);
                  try {
                    await onSignOut();
                  } finally {
                    setIsSigningOut(false);
                    setConfirmSignOut(false);
                  }
                }}
                className="inline-flex h-9 items-center rounded-[8px] bg-[#DC2626] px-2.5 text-[11.5px] font-semibold text-white hover:bg-[#B91C1C] disabled:opacity-60"
              >
                {isSigningOut ? 'Signing out...' : 'Confirm'}
              </button>
            </div>
          )}
        </div>

        <div className="rounded-[10px] border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-2.5 space-y-1">
          <div className="flex items-center justify-between gap-2 text-[12.5px] font-semibold text-[#065F46]">
            <span>All Pro Features Unlocked Forever</span>
            <span className="tabular-nums">₹0 / Free</span>
          </div>
          <p className="text-[11.5px] text-[#047857] tabular-nums">
            Active portfolio: {propertyCount} {propertyCount === 1 ? 'property' : 'properties'} · {unitCount} {unitCount === 1 ? 'unit' : 'units'} · Unlimited properties, units, cloud sync &amp; monthly books.
          </p>
        </div>

        <button
          type="button"
          disabled={isRefreshingSession}
          onClick={async () => {
            setIsRefreshingSession(true);
            await forceCleanReload();
          }}
          className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-[8px] border border-[#E2E8F0] bg-[#F8F9FB] px-3 text-[12px] font-semibold text-[#0F172A] hover:bg-[#F1F4F8] transition-colors disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 text-[#1D4ED8] ${isRefreshingSession ? 'animate-spin' : ''}`} />
          <span>{isRefreshingSession ? 'Refreshing cache & cookies...' : 'Refresh App Cache & Cookies'}</span>
        </button>
      </section>

      {/* Monthly Books & Accounting Reports (Always Unlocked Free) */}
      {onOpenMonthlyReport && (
        <section className="rounded-[16px] border border-[#E2E8F0] bg-white p-4 elevation-tier-1 space-y-3">
          <div className="flex items-center justify-between gap-2 border-b border-[#EDF2F7] pb-3">
            <div className="flex items-center gap-2">
              <FileSpreadsheet className="h-4 w-4 text-[#1D4ED8]" />
              <h2 className="text-[15px] font-semibold text-[#0F172A]">
                Monthly Books &amp; Financial Reports
              </h2>
            </div>
            <span className="text-[11px] font-semibold text-[#059669]">
              Included Free
            </span>
          </div>

          <p className="text-[12px] leading-5 text-[#475569]">
            Generate clean monthly financial statements — property P&amp;L, unit rent roll, operating expenses, separate escrow deposits, and transaction register as A4 PDF or accountant CSV.
          </p>

          <button
            type="button"
            onClick={onOpenMonthlyReport}
            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-[8px] bg-[#1D4ED8] px-4 text-[13px] font-semibold text-white hover:bg-[#1E40AF] transition-colors whitespace-nowrap"
          >
            <FileSpreadsheet className="h-4 w-4 shrink-0" />
            <span>Generate Monthly Report (PDF / CSV)</span>
          </button>
        </section>
      )}

      {/* Cloud Backup Export & Restore */}
      <section className="rounded-[16px] border border-[#E2E8F0] bg-white p-4 elevation-tier-1 space-y-3">
        <div className="flex items-center justify-between gap-2 border-b border-[#EDF2F7] pb-3">
          <div className="flex items-center gap-2">
            <Download className="h-4 w-4 text-[#1D4ED8]" />
            <h2 className="text-[15px] font-semibold text-[#0F172A]">
              Cloud Archive &amp; Backup Restore
            </h2>
          </div>
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#059669]">
            <CheckCircle2 className="h-3.5 w-3.5" />
            <span>Live Synced</span>
          </span>
        </div>
        <p className="text-[12px] leading-5 text-[#475569]">
          Your portfolio syncs continuously to your private Cloud workspace. You can also download a password-encrypted <code className="font-mono">.atbak</code> archive or import an existing backup file directly into your Cloud account.
          {lastBackupAtIso ? ` Last archive exported on ${formatIndianDate(lastBackupAtIso.slice(0, 10))}.` : ''}
        </p>
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={isExporting}
            onClick={async () => {
              setIsExporting(true);
              try {
                await onExportBackup();
              } finally {
                setIsExporting(false);
              }
            }}
            className="inline-flex h-11 items-center justify-center gap-1.5 rounded-[8px] bg-[#1D4ED8] px-3 text-[12.5px] font-semibold text-white hover:bg-[#1E40AF] disabled:opacity-60"
          >
            <Download className="h-4 w-4 shrink-0" />
            <span>{isExporting ? 'Preparing...' : 'Export Encrypted'}</span>
          </button>

          <input
            ref={restoreInputRef}
            type="file"
            accept=".atbak,application/json,.json"
            onChange={handleBackupUpload}
            className="hidden"
          />
          <button
            type="button"
            disabled={isImporting}
            onClick={() => restoreInputRef.current?.click()}
            className="inline-flex h-11 items-center justify-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12.5px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] disabled:opacity-60"
          >
            <Upload className="h-4 w-4 shrink-0 text-[#475569]" />
            <span>{isImporting ? 'Reading...' : 'Import Backup'}</span>
          </button>
        </div>
      </section>

      {/* Install App Card (Browser/PWA only; hidden in native installed app) */}
      {isInstallable && !isInstalled && !isIOS && (
        <section className="rounded-[16px] border border-[#E2E8F0] bg-white p-4 elevation-tier-1 space-y-3">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] bg-[#EFF6FF] text-[#1D4ED8]">
              <Smartphone className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold text-[#0F172A]">Install App</h2>
              <p className="mt-0.5 text-[12px] leading-4 text-[#475569]">
                Install Asset Track Cloud on your device for instant standalone launch.
              </p>
            </div>
          </div>
          <PWAInstallButton variant="full" onInstalled={onInstalledToast} />
        </section>
      )}

      {/* Landlord, HRA & GST Profile */}
      <section className="rounded-[16px] border border-[#E2E8F0] bg-white p-4 elevation-tier-1">
        <div className="flex items-center gap-2 border-b border-[#EDF2F7] pb-3">
          <UserCheck className="h-4 w-4 text-[#1D4ED8]" />
          <h2 className="text-[15px] font-semibold text-[#0F172A]">
            Landlord, HRA &amp; GST Profile
          </h2>
        </div>

        <form onSubmit={handleSaveProfile} noValidate className="mt-3.5 space-y-3.5">
          <div>
            <label htmlFor="profile-name" className="mb-1 block text-[12px] font-semibold text-[#0F172A]">
              Landlord / Portfolio Name
            </label>
            <input
              id="profile-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              aria-invalid={Boolean(errors.name)}
              className={`asset-input-field h-12 w-full rounded-[8px] border bg-white px-3.5 text-[14px] text-[#0F172A] ${
                errors.name ? 'border-[#DC2626]' : 'border-[#E2E8F0]'
              }`}
            />
            <FieldError error={errors.name} />
          </div>

          <div>
            <label htmlFor="profile-upi" className="mb-1 block text-[12px] font-semibold text-[#0F172A]">
              Collection UPI ID
            </label>
            <input
              id="profile-upi"
              type="text"
              value={upiId}
              onChange={(e) => setUpiId(e.target.value)}
              placeholder="e.g. landlord@icici"
              aria-invalid={Boolean(errors.upiId)}
              className={`asset-input-field h-12 w-full rounded-[8px] border bg-white px-3.5 text-[14px] text-[#0F172A] ${
                errors.upiId ? 'border-[#DC2626]' : 'border-[#E2E8F0]'
              }`}
            />
            <FieldError error={errors.upiId} />
          </div>

          <div>
            <label htmlFor="profile-pan" className="mb-1 block text-[12px] font-semibold text-[#0F172A]">
              Landlord PAN <span className="font-normal text-[#64748B]">(Optional · printed on HRA receipts &gt; ₹1L/yr)</span>
            </label>
            <input
              id="profile-pan"
              type="text"
              maxLength={10}
              value={pan}
              onChange={(e) => setPan(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
              placeholder="e.g. ABCDE1234F"
              aria-invalid={Boolean(errors.pan)}
              className={`asset-input-field h-12 w-full rounded-[8px] border bg-white px-3.5 text-[14px] uppercase tracking-wider text-[#0F172A] tabular-nums ${
                errors.pan ? 'border-[#DC2626]' : 'border-[#E2E8F0]'
              }`}
            />
            <FieldError error={errors.pan} />
          </div>

          {/* GST Details Block */}
          <div className="rounded-[12px] border border-[#E2E8F0] bg-[#F8F9FB] p-3.5 space-y-3">
            <div>
              <h3 className="text-[12.5px] font-semibold text-[#0F172A]">
                GST Billing Details <span className="font-normal text-[#64748B]">(Optional)</span>
              </h3>
              <p className="mt-0.5 text-[11px] leading-4 text-[#64748B]">
                Printed on GST rent receipts &amp; Monthly Books. Set a default GST slab to pre-fill when recording payments.
              </p>
            </div>

            <div>
              <label htmlFor="profile-gstin" className="mb-1 block text-[12px] font-semibold text-[#0F172A]">
                Landlord GSTIN
              </label>
              <input
                id="profile-gstin"
                type="text"
                maxLength={15}
                value={gstin}
                onChange={(e) => setGstin(formatGstinInput(e.target.value))}
                placeholder="e.g. 29ABCDE1234F1Z5"
                aria-invalid={Boolean(errors.gstin)}
                className={`asset-input-field h-11 w-full rounded-[8px] border bg-white px-3 text-[13.5px] uppercase tracking-wider text-[#0F172A] tabular-nums ${
                  errors.gstin ? 'border-[#DC2626]' : 'border-[#E2E8F0]'
                }`}
              />
              <FieldError error={errors.gstin} />
            </div>

            <div>
              <label htmlFor="profile-gst-legal" className="mb-1 block text-[12px] font-semibold text-[#0F172A]">
                Registered Business / Trade Name
              </label>
              <input
                id="profile-gst-legal"
                type="text"
                maxLength={140}
                value={gstLegalName}
                onChange={(e) => setGstLegalName(e.target.value)}
                placeholder="e.g. Sharma Estates Pvt. Ltd."
                className="asset-input-field h-11 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[13.5px] text-[#0F172A]"
              />
            </div>

            <div>
              <label htmlFor="profile-default-gst" className="mb-1 block text-[12px] font-semibold text-[#0F172A]">
                Default GST Dropdown Rate
              </label>
              <select
                id="profile-default-gst"
                value={defaultGstRate}
                onChange={(e) => setDefaultGstRate(normalizeGstRate(e.target.value))}
                className="asset-input-field h-11 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[13.5px] font-medium text-[#0F172A]"
              >
                {GST_DROPDOWN_OPTIONS.map((opt) => (
                  <option key={opt.rate} value={opt.rate}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <button
            type="submit"
            disabled={isSavingProfile}
            className="h-11 w-full rounded-[8px] bg-[#1D4ED8] text-[13px] font-semibold text-white hover:bg-[#1E40AF] transition-colors disabled:opacity-50"
          >
            {isSavingProfile ? 'Saving...' : 'Save Profile & GST Details'}
          </button>
        </form>
      </section>

      {/* Activity Log */}
      <section className="rounded-[16px] border border-[#E2E8F0] bg-white p-4 elevation-tier-1 space-y-3">
        <div className="flex items-center gap-2 border-b border-[#EDF2F7] pb-3">
          <Activity className="h-4 w-4 text-[#1D4ED8]" />
          <h2 className="text-[15px] font-semibold text-[#0F172A]">
            Recent Activity Log
          </h2>
        </div>

        {activityEvents.length === 0 ? (
          <p className="text-[12px] text-[#64748B]">No activity recorded yet.</p>
        ) : (
          <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
            {activityEvents.slice(0, 10).map((evt) => (
              <div
                key={evt.id}
                className="rounded-[10px] border border-[#EDF2F7] bg-[#F8F9FB] px-3 py-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold text-[#0F172A]">{evt.action}</span>
                  <span className="text-[10px] text-[#64748B] tabular-nums">
                    {evt.createdAtIso.slice(0, 10)}
                  </span>
                </div>
                <div className="mt-0.5 text-[12px] text-[#475569]">{evt.summary}</div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Rent & Lease Alerts */}
      <section className="rounded-[16px] border border-[#E2E8F0] bg-white p-4 elevation-tier-1 space-y-3.5">
        <div className="flex items-center justify-between gap-2 border-b border-[#EDF2F7] pb-3">
          <div className="flex items-center gap-2">
            <Bell className="h-4 w-4 text-[#1D4ED8]" />
            <h2 className="text-[15px] font-semibold text-[#0F172A]">
              Rent &amp; Lease Alerts
            </h2>
          </div>
          <span className="text-[11px] font-semibold text-[#475569] capitalize">
            {isDenied ? 'Blocked' : notifPerm}
          </span>
        </div>

        <p className="text-[12px] leading-5 text-[#475569]">
          Schedule device alerts for monthly rent due days, overdue follow-ups, and 30d/7d lease expiries.
        </p>

        {isDenied ? (
          <PermissionDeniedState
            permissionName="Device Notifications"
            description="Rent due-date and lease alerts are currently blocked by your OS settings."
            steps={[
              'Open your device Settings -> Apps -> Asset Track -> Notifications.',
              'Allow notifications and return to Asset Track.',
              'Tap Re-check Permission Status below.',
            ]}
            onRetryCheck={() => {
              getNotificationPermissionStatus().then(setNotifPerm).catch(() => {});
            }}
          />
        ) : notifPerm !== 'granted' ? (
          <button
            type="button"
            onClick={handleRequestNotifications}
            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[13px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] transition-colors"
          >
            <ShieldCheck className="h-4 w-4 text-[#1D4ED8]" />
            <span>Allow Device Notifications</span>
          </button>
        ) : (
          <div className="flex items-center justify-between gap-2 rounded-[10px] border border-[#A7F3D0] bg-[#ECFDF5] px-3.5 py-2.5 text-[12px] font-semibold text-[#065F46]">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>Device notifications authorized</span>
            </div>
            <button
              type="button"
              disabled={isSendingTestAlert}
              onClick={async () => {
                setIsSendingTestAlert(true);
                try {
                  const res = await sendTestOfflineNotification();
                  onToast(res.message, res.ok ? 'success' : 'error');
                } finally {
                  setIsSendingTestAlert(false);
                }
              }}
              className="rounded-[6px] border border-[#6EE7B7] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#065F46] hover:bg-[#D1FAE5]"
            >
              {isSendingTestAlert ? 'Sending...' : 'Test Alert'}
            </button>
          </div>
        )}

        {/* Alert Rule Toggles */}
        <div className="divide-y divide-[#EDF2F7] rounded-[12px] border border-[#E2E8F0] bg-[#F8F9FB]">
          {(
            [
              {
                key: 'enabled',
                label: 'Enable Device Alerts',
                desc: 'Master toggle for scheduled reminders',
              },
              {
                key: 'rentDueAlerts',
                label: 'Rent Due Day Alerts',
                desc: 'Morning alert (9 AM) on unit due date',
              },
              {
                key: 'overdueAlerts',
                label: 'Overdue Rent Alerts',
                desc: 'Follow-up when rent remains unpaid past due date',
              },
              {
                key: 'leaseExpiryAlerts',
                label: 'Lease Expiry Alerts',
                desc: '30 days and 7 days before lease ends',
              },
            ] as const
          ).map((item) => {
            const checked = notificationPreferences[item.key];
            const disabled = item.key !== 'enabled' && !notificationPreferences.enabled;
            return (
              <button
                key={item.key}
                type="button"
                role="switch"
                aria-checked={checked}
                disabled={disabled}
                onClick={() => handleToggleAlertPref(item.key)}
                className="flex min-h-[48px] w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left disabled:opacity-50"
              >
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-[#0F172A]">{item.label}</div>
                  <div className="text-[11px] text-[#64748B]">{item.desc}</div>
                </div>
                <span
                  aria-hidden="true"
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                    checked ? 'bg-[#1D4ED8]' : 'bg-[#CBD5E1]'
                  }`}
                >
                  <span
                    className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                      checked ? 'translate-x-[22px]' : 'translate-x-[2px]'
                    }`}
                  />
                </span>
              </button>
            );
          })}
        </div>

        {/* Upcoming Scheduled Alerts Preview */}
        {notificationPreferences.enabled && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[12px]">
              <span className="font-semibold text-[#0F172A]">Upcoming Alert Schedule</span>
              <span className="font-semibold text-[#475569] tabular-nums">
                {scheduledAlerts.length} queued
              </span>
            </div>
            {scheduledAlerts.length === 0 ? (
              <p className="text-[11px] text-[#64748B]">
                No upcoming due, overdue, or expiring lease alerts queued yet.
              </p>
            ) : (
              <div className="space-y-1.5">
                {scheduledAlerts.slice(0, 4).map((alert) => (
                  <div
                    key={alert.id}
                    className="flex items-start justify-between gap-2 rounded-[10px] border border-[#EDF2F7] bg-[#F8F9FB] px-3 py-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#0F172A]">
                        <CalendarClock className="h-3.5 w-3.5 shrink-0 text-[#1D4ED8]" />
                        <span className="truncate">{alert.title}</span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-[#475569] line-clamp-1">
                        {alert.body}
                      </p>
                    </div>
                    <span className="text-[10px] font-semibold text-[#475569] tabular-nums whitespace-nowrap shrink-0">
                      {formatIndianDate(alert.scheduledDateIso)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Application Tour Guide */}
      {onOpenTour && (
        <section className="rounded-[16px] border border-[#E2E8F0] bg-white p-4 elevation-tier-1 space-y-3">
          <div className="flex items-center justify-between gap-2 border-b border-[#EDF2F7] pb-3">
            <div className="flex items-center gap-2">
              <Compass className="h-4 w-4 text-[#1D4ED8]" />
              <h2 className="text-[15px] font-semibold text-[#0F172A]">
                Application Tour Guide
              </h2>
            </div>
          </div>
          <p className="text-[12px] leading-5 text-[#475569]">
            Take a quick guided walkthrough of Properties, Tenants, Rent Payments, HRA Receipts, and Monthly Books.
          </p>
          <button
            type="button"
            onClick={onOpenTour}
            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-[8px] border border-[#BFDBFE] bg-[#EFF6FF] px-4 text-[13px] font-semibold text-[#1D4ED8] hover:bg-[#DBEAFE] transition-colors"
          >
            <Compass className="h-4 w-4" />
            <span>Replay App Tour</span>
          </button>
        </section>
      )}

      {/* Privacy Policy & Terms */}
      {onOpenLegalDoc && (
        <section className="rounded-[16px] border border-[#E2E8F0] bg-white p-4 elevation-tier-1 space-y-3">
          <div className="flex items-center justify-between gap-2 border-b border-[#EDF2F7] pb-3">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[#1D4ED8]" />
              <h2 className="text-[15px] font-semibold text-[#0F172A]">
                Privacy &amp; Terms
              </h2>
            </div>
          </div>

          <p className="text-[12px] leading-5 text-[#475569]">
            Review Asset Track’s Privacy Policy, DPDP tenant data guidance, and bookkeeping disclaimers.
          </p>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => onOpenLegalDoc('privacy')}
              className="inline-flex h-11 items-center justify-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12.5px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] whitespace-nowrap"
            >
              <ShieldCheck className="h-3.5 w-3.5 text-[#1D4ED8]" />
              <span>Privacy Policy</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenLegalDoc('terms')}
              className="inline-flex h-11 items-center justify-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12.5px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] whitespace-nowrap"
            >
              <FileText className="h-3.5 w-3.5 text-[#1D4ED8]" />
              <span>Terms &amp; Disclaimers</span>
            </button>
          </div>
        </section>
      )}

      {/* Reset Cloud Application Data */}
      <section className="rounded-[16px] border border-[#FECACA] bg-white p-4 elevation-tier-1 space-y-3">
        <div className="flex items-center gap-2 border-b border-[#FEE2E2] pb-3">
          <RotateCcw className="h-4 w-4 text-[#DC2626]" />
          <h2 className="text-[15px] font-semibold text-[#0F172A]">Reset Cloud Data</h2>
        </div>
        <p className="text-[12px] leading-5 text-[#475569]">
          Clear all properties, rental units, tenants, leases, rent dues, payments, expenses, reminders, and activity history stored in your Cloud workspace to start fresh.
        </p>
        <button
          type="button"
          onClick={onRequestResetAppData}
          className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-[8px] border border-[#FCA5A5] bg-[#FEF2F2] px-4 text-[13px] font-semibold text-[#DC2626] hover:bg-[#FEE2E2] transition-colors"
        >
          <RotateCcw className="h-4 w-4" />
          <span>Reset Cloud Portfolio Data</span>
        </button>
      </section>
    </div>
  );
};
