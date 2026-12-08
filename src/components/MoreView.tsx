import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  BellOff,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Download,
  FileBarChart2,
  FileSpreadsheet,
  FileText,
  LogOut,
  RotateCcw,
  Shield,
  Upload,
  UserCircle2,
} from 'lucide-react';
import {
  ActivityAuditRecord,
  GstRateOption,
  LandlordProfile,
  LocalNotificationPreferences,
} from '../types/assetTrack';
import {
  getNotificationPermissionStatus,
  requestNotificationPermission,
  type NotificationPermissionStatus,
  type ScheduledOfflineAlertPreview,
} from '../services/localNotifications';
import {
  formatGstinInput,
  GST_RATE_OPTIONS,
  isValidGstin,
  normalizeGstRate,
} from '../utils/gst';
import { PWAInstallPromptCard } from './PWAInstallBanner';

interface MoreViewProps {
  profile: LandlordProfile;
  userEmail: string;
  userDisplayName: string;
  userPhotoUrl?: string | null;
  activityEvents?: ActivityAuditRecord[];
  lastBackupAtIso?: string;
  propertyCount: number;
  unitCount: number;
  onOpenMonthlyReport: () => void;
  onOpenAnnualTaxReport?: () => void;
  notificationPreferences: LocalNotificationPreferences;
  scheduledAlerts?: ScheduledOfflineAlertPreview[];
  onUpdateNotificationPreferences: (
    next: LocalNotificationPreferences
  ) => Promise<void> | void;
  onUpdateProfile: (next: LandlordProfile) => Promise<void> | void;
  onSignOut: () => Promise<void> | void;
  onExportBackup: () => void;
  onImportBackup: (rawText: string) => Promise<void> | void;
  onRequestResetAppData: () => void;
  onOpenLegalDoc: (tab: 'privacy' | 'terms') => void;
  onOpenTour?: () => void;
  onInstalledToast?: () => void;
  onToast: (msg: string, tone?: 'success' | 'info' | 'error') => void;
}

function formatShortDate(iso?: string): string {
  if (!iso) return 'Not backed up yet';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Not backed up yet';
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export const MoreView: React.FC<MoreViewProps> = ({
  profile,
  userEmail,
  userDisplayName,
  userPhotoUrl,
  lastBackupAtIso,
  propertyCount,
  unitCount,
  onOpenMonthlyReport,
  onOpenAnnualTaxReport,
  notificationPreferences,
  onUpdateNotificationPreferences,
  onUpdateProfile,
  onSignOut,
  onExportBackup,
  onImportBackup,
  onRequestResetAppData,
  onOpenLegalDoc,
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
  const [showGstSection, setShowGstSection] = useState(
    Boolean(profile.gstin || profile.gstLegalName || (profile.defaultGstRate ?? 0) > 0)
  );
  const [isProfileExpanded, setIsProfileExpanded] = useState(
    !Boolean(profile.upiId || profile.pan || profile.gstin)
  );
  const [profileError, setProfileError] = useState<string | null>(null);
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [savedFlag, setSavedFlag] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [isSigningOut, setIsSigningOut] = useState(false);

  const [permState, setPermState] = useState<NotificationPermissionStatus>('prompt');

  useEffect(() => {
    let active = true;
    getNotificationPermissionStatus()
      .then((status) => {
        if (active) setPermState(status);
      })
      .catch(() => {
        if (active) setPermState('unsupported');
      });
    return () => {
      active = false;
    };
  }, []);

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setName(profile.name);
    setUpiId(profile.upiId);
    setPan(profile.pan ?? '');
    setGstin(profile.gstin ?? '');
    setGstLegalName(profile.gstLegalName ?? '');
    setDefaultGstRate(normalizeGstRate(profile.defaultGstRate ?? 0));
  }, [
    profile.name,
    profile.upiId,
    profile.pan,
    profile.gstin,
    profile.gstLegalName,
    profile.defaultGstRate,
  ]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingProfile) return;

    const cleanName = name.trim();
    const cleanUpi = upiId.trim();
    const cleanPan = pan.trim().toUpperCase();
    const cleanGstin = formatGstinInput(gstin);
    const cleanGstLegalName = gstLegalName.trim();

    if (cleanName.length < 2) {
      setProfileError('Enter your name (at least 2 characters).');
      return;
    }
    if (cleanUpi && !/^[a-zA-Z0-9._-]{2,}@[a-zA-Z]{2,}$/.test(cleanUpi)) {
      setProfileError('Enter a valid UPI ID (e.g. yourname@okicici) or leave it blank.');
      return;
    }
    if (cleanPan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(cleanPan)) {
      setProfileError('Enter a valid 10-character PAN (e.g. ABCDE1234F) or leave it blank.');
      return;
    }
    if (cleanGstin && !isValidGstin(cleanGstin)) {
      setProfileError('Enter a valid 15-character GSTIN (e.g. 29ABCDE1234F1Z5) or leave it blank.');
      return;
    }

    setProfileError(null);
    setIsSavingProfile(true);
    try {
      await onUpdateProfile({
        name: cleanName,
        upiId: cleanUpi,
        pan: cleanPan || undefined,
        gstin: cleanGstin || undefined,
        gstLegalName: cleanGstLegalName || undefined,
        defaultGstRate,
      });
      setSavedFlag(true);
      setIsProfileExpanded(false);
      window.setTimeout(() => setSavedFlag(false), 2600);
    } catch {
      setProfileError('Could not save profile right now. Please try again.');
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleToggleNotifPref = async (
    patch: Partial<LocalNotificationPreferences>
  ) => {
    const next: LocalNotificationPreferences = {
      ...notificationPreferences,
      ...patch,
    };

    if (patch.enabled === true && permState === 'prompt') {
      const granted = await requestNotificationPermission();
      setPermState(granted);
    }

    try {
      await onUpdateNotificationPreferences(next);
    } catch {
      onToast('Failed to update reminder settings', 'error');
    }
  };

  const handleRequestBrowserAlerts = async () => {
    const res = await requestNotificationPermission();
    setPermState(res);
    if (res === 'granted') {
      onToast('Browser notifications enabled', 'success');
    } else if (res === 'denied') {
      onToast('Notifications are blocked in browser settings', 'info');
    }
  };

  const handleConfirmSignOut = async () => {
    if (isSigningOut) return;
    setIsSigningOut(true);
    try {
      await onSignOut();
    } finally {
      setIsSigningOut(false);
      setConfirmSignOut(false);
    }
  };

  const userInitial = (userDisplayName || userEmail || profile.name || 'U')
    .trim()
    .charAt(0)
    .toUpperCase();

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-[22px] font-bold leading-7 tracking-[-0.015em] text-[#0F172A]">
          Settings
        </h1>
        <p className="text-[12px] text-[#475569]">
          Manage your account, landlord details, reminders, and data
        </p>
      </div>

      {/* 1. Account Card */}
      <section className="rounded-[16px] border border-[#E2E8F0] bg-white p-4 elevation-tier-1 space-y-3.5">
        <div className="flex items-center gap-3">
          {userPhotoUrl ? (
            <img
              src={userPhotoUrl}
              alt={userDisplayName || 'Account avatar'}
              referrerPolicy="no-referrer"
              className="h-12 w-12 shrink-0 rounded-full border border-[#E2E8F0] object-cover"
            />
          ) : (
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[#1D4ED8] text-[16px] font-bold text-white">
              {userInitial}
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15px] font-semibold text-[#0F172A]">
              {userDisplayName || profile.name}
            </div>
            <div className="truncate text-[12px] text-[#475569]">{userEmail}</div>
            <div className="mt-0.5 text-[11.5px] font-medium text-[#64748B] tabular-nums">
              {propertyCount} {propertyCount === 1 ? 'property' : 'properties'} · {unitCount}{' '}
              {unitCount === 1 ? 'unit' : 'units'}
            </div>
          </div>

          {!confirmSignOut && (
            <button
              type="button"
              onClick={() => setConfirmSignOut(true)}
              className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12.5px] font-semibold text-[#475569] hover:border-[#FECACA] hover:bg-[#FEF2F2] hover:text-[#DC2626] transition-colors"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
          )}
        </div>

        {confirmSignOut && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#FECACA] bg-[#FEF2F2] px-3 py-2.5">
            <span className="text-[12px] font-semibold text-[#991B1B]">
              Sign out of this account?
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmSignOut(false)}
                disabled={isSigningOut}
                className="h-9 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmSignOut}
                disabled={isSigningOut}
                className="h-9 rounded-[8px] bg-[#DC2626] px-3 text-[12px] font-semibold text-white hover:bg-[#B91C1C] disabled:opacity-60"
              >
                {isSigningOut ? 'Signing out...' : 'Sign Out'}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Install App Prompt (only shown when browser supports installing) */}
      <PWAInstallPromptCard onInstalled={onInstalledToast} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:items-start">
        {/* 2. Landlord Profile & Receipt Details */}
        <section className="rounded-[16px] border border-[#E2E8F0] bg-white p-4 elevation-tier-1 space-y-3.5">
          <button
            type="button"
            onClick={() => setIsProfileExpanded((prev) => !prev)}
            aria-expanded={isProfileExpanded}
            className="flex w-full items-center justify-between gap-2 text-left"
          >
            <div className="flex items-center gap-2 min-w-0">
              <UserCircle2 className="h-4 w-4 shrink-0 text-[#1D4ED8]" />
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-[15px] font-semibold text-[#0F172A]">
                    Landlord Profile
                  </h2>
                  {savedFlag && (
                    <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[#059669]">
                      <Check className="h-3.5 w-3.5" />
                      <span>Saved</span>
                    </span>
                  )}
                </div>
                <p className="truncate text-[12px] text-[#64748B]">
                  {isProfileExpanded
                    ? 'Used on rent receipts, WhatsApp reminders, and reports'
                    : [profile.name, profile.upiId, profile.pan].filter(Boolean).join(' · ') ||
                      'Tap to add landlord name, UPI ID, and PAN'}
                </p>
              </div>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1 text-[12px] font-semibold text-[#1D4ED8]">
              <span>{isProfileExpanded ? 'Hide' : 'Edit'}</span>
              {isProfileExpanded ? (
                <ChevronUp className="h-4 w-4" />
              ) : (
                <ChevronDown className="h-4 w-4" />
              )}
            </span>
          </button>

          {isProfileExpanded && (
          <form onSubmit={handleSaveProfile} noValidate className="space-y-3 border-t border-[#EDF2F7] pt-3">
            <div>
              <label
                htmlFor="profile-name"
                className="mb-1 block text-[12.5px] font-semibold text-[#0F172A]"
              >
                Your Name
              </label>
              <input
                id="profile-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Rajesh Sharma"
                className="asset-input-field h-11 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3.5 text-[13.5px] text-[#0F172A]"
              />
            </div>

            <div>
              <label
                htmlFor="profile-upi"
                className="mb-1 block text-[12.5px] font-semibold text-[#0F172A]"
              >
                UPI ID <span className="font-normal text-[#64748B]">(Optional · for rent requests)</span>
              </label>
              <input
                id="profile-upi"
                type="text"
                value={upiId}
                onChange={(e) => setUpiId(e.target.value)}
                placeholder="e.g. yourname@okicici"
                className="asset-input-field h-11 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3.5 text-[13.5px] text-[#0F172A]"
              />
            </div>

            <div>
              <label
                htmlFor="profile-pan"
                className="mb-1 block text-[12.5px] font-semibold text-[#0F172A]"
              >
                PAN Number <span className="font-normal text-[#64748B]">(Optional · for HRA receipts)</span>
              </label>
              <input
                id="profile-pan"
                type="text"
                value={pan}
                maxLength={10}
                onChange={(e) => setPan(e.target.value.toUpperCase())}
                placeholder="e.g. ABCDE1234F"
                className="asset-input-field h-11 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3.5 text-[13.5px] uppercase tracking-wide text-[#0F172A]"
              />
            </div>

            {/* Collapsible Optional GST Billing Details */}
            <div className="rounded-[10px] border border-[#EDF2F7] bg-[#F8FAFC]">
              <button
                type="button"
                onClick={() => setShowGstSection((prev) => !prev)}
                className="flex w-full items-center justify-between px-3 py-2.5 text-left text-[12.5px] font-semibold text-[#334155] hover:text-[#0F172A]"
              >
                <span>GST Details (Optional)</span>
                {showGstSection ? (
                  <ChevronUp className="h-4 w-4 text-[#64748B]" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-[#64748B]" />
                )}
              </button>

              {showGstSection && (
                <div className="space-y-3 border-t border-[#E2E8F0] px-3 py-3">
                  <div>
                    <label
                      htmlFor="profile-gstin"
                      className="mb-1 block text-[12px] font-semibold text-[#0F172A]"
                    >
                      GSTIN
                    </label>
                    <input
                      id="profile-gstin"
                      type="text"
                      value={gstin}
                      maxLength={15}
                      onChange={(e) => setGstin(formatGstinInput(e.target.value))}
                      placeholder="e.g. 29ABCDE1234F1Z5"
                      className="asset-input-field h-10 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[13px] uppercase tracking-wide text-[#0F172A]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="profile-gst-legal"
                      className="mb-1 block text-[12px] font-semibold text-[#0F172A]"
                    >
                      Registered Business Name
                    </label>
                    <input
                      id="profile-gst-legal"
                      type="text"
                      value={gstLegalName}
                      onChange={(e) => setGstLegalName(e.target.value)}
                      placeholder="e.g. Sharma Commercial Estates"
                      className="asset-input-field h-10 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[13px] text-[#0F172A]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="profile-gst-rate"
                      className="mb-1 block text-[12px] font-semibold text-[#0F172A]"
                    >
                      Default GST Rate
                    </label>
                    <select
                      id="profile-gst-rate"
                      value={defaultGstRate}
                      onChange={(e) => setDefaultGstRate(normalizeGstRate(Number(e.target.value)))}
                      className="asset-input-field h-10 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[13px] text-[#0F172A]"
                    >
                      {GST_RATE_OPTIONS.map((rate) => (
                        <option key={rate} value={rate}>
                          {rate === 0 ? 'No GST (0%)' : `${rate}% GST`}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}
            </div>

            {profileError && (
              <p className="text-[12px] font-medium text-[#DC2626]">{profileError}</p>
            )}

            <button
              type="submit"
              disabled={isSavingProfile}
              className="inline-flex h-11 w-full items-center justify-center gap-1.5 rounded-[8px] bg-[#1D4ED8] px-4 text-[13px] font-semibold text-white hover:bg-[#1E40AF] disabled:opacity-60 transition-colors"
            >
              <span>{isSavingProfile ? 'Saving...' : 'Save Profile'}</span>
            </button>
          </form>
          )}
        </section>

        {/* Right Column on Desktop: Reminders + Reports & Backup */}
        <div className="space-y-4">
          {/* 3. Rent & Lease Reminders */}
          <section className="rounded-[16px] border border-[#E2E8F0] bg-white p-4 elevation-tier-1 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {notificationPreferences.enabled ? (
                  <Bell className="h-4 w-4 text-[#1D4ED8]" />
                ) : (
                  <BellOff className="h-4 w-4 text-[#64748B]" />
                )}
                <div>
                  <h2 className="text-[15px] font-semibold text-[#0F172A]">
                    Reminders
                  </h2>
                  <p className="text-[12px] text-[#64748B]">
                    Rent due, overdue, and lease renewal alerts
                  </p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={notificationPreferences.enabled}
                aria-label="Toggle reminders"
                onClick={() =>
                  handleToggleNotifPref({ enabled: !notificationPreferences.enabled })
                }
                className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${
                  notificationPreferences.enabled ? 'bg-[#1D4ED8]' : 'bg-[#CBD5E1]'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-xs transition-transform ${
                    notificationPreferences.enabled ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            {notificationPreferences.enabled && (
              <div className="space-y-2 border-t border-[#EDF2F7] pt-3">
                {(
                  [
                    { key: 'rentDueAlerts', label: 'Upcoming rent due alerts' },
                    { key: 'overdueAlerts', label: 'Overdue rent alerts' },
                    { key: 'leaseExpiryAlerts', label: 'Lease renewal reminders' },
                  ] as const
                ).map((item) => (
                  <label
                    key={item.key}
                    className="flex cursor-pointer items-center justify-between py-1 text-[13px] text-[#334155]"
                  >
                    <span>{item.label}</span>
                    <input
                      type="checkbox"
                      checked={notificationPreferences[item.key]}
                      onChange={(e) =>
                        handleToggleNotifPref({ [item.key]: e.target.checked })
                      }
                      className="h-4 w-4 rounded border-[#CBD5E1] text-[#1D4ED8] focus:ring-[#1D4ED8]"
                    />
                  </label>
                ))}

                <div className="flex items-center justify-between gap-2 pt-1">
                  <label htmlFor="reminder-hour" className="text-[12.5px] font-medium text-[#475569]">
                    Preferred reminder time
                  </label>
                  <select
                    id="reminder-hour"
                    value={notificationPreferences.reminderHour}
                    onChange={(e) =>
                      handleToggleNotifPref({ reminderHour: Number(e.target.value) })
                    }
                    className="h-9 rounded-[8px] border border-[#E2E8F0] bg-white px-2.5 text-[12.5px] font-semibold text-[#0F172A]"
                  >
                    {[8, 9, 10, 11, 12, 16, 18, 20].map((hr) => (
                      <option key={hr} value={hr}>
                        {hr === 12
                          ? '12:00 PM'
                          : hr > 12
                            ? `${hr - 12}:00 PM`
                            : `${hr}:00 AM`}
                      </option>
                    ))}
                  </select>
                </div>

                {permState === 'prompt' && (
                  <button
                    type="button"
                    onClick={handleRequestBrowserAlerts}
                    className="mt-1 inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-[8px] border border-[#BFDBFE] bg-[#EFF6FF] px-3 text-[12px] font-semibold text-[#1D4ED8] hover:bg-[#DBEAFE] transition-colors"
                  >
                    <Bell className="h-3.5 w-3.5" />
                    <span>Allow Device Notifications</span>
                  </button>
                )}
              </div>
            )}
          </section>

          {/* 4. Reports & Data Backup */}
          <section className="rounded-[16px] border border-[#E2E8F0] bg-white elevation-tier-1 overflow-hidden">
            <div className="border-b border-[#EDF2F7] px-4 py-3">
              <h2 className="text-[15px] font-semibold text-[#0F172A]">
                Reports &amp; Backup
              </h2>
            </div>

            <div className="divide-y divide-[#EDF2F7]">
              <button
                type="button"
                onClick={onOpenMonthlyReport}
                className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left hover:bg-[#F8F9FB] transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] bg-[#EFF6FF] text-[#1D4ED8]">
                    <FileBarChart2 className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-semibold text-[#0F172A]">
                      Monthly Financial Report
                    </div>
                    <div className="text-[11.5px] text-[#64748B]">
                      Download PDF or CSV summary of rent &amp; expenses
                    </div>
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-[#94A3B8]" />
              </button>

              {onOpenAnnualTaxReport && (
                <button
                  type="button"
                  onClick={onOpenAnnualTaxReport}
                  className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left hover:bg-[#F8F9FB] transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] bg-[#EEF2FF] text-[#4338CA]">
                      <FileSpreadsheet className="h-4 w-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-semibold text-[#0F172A]">
                        Annual CA / Tax Export (Apr–Mar)
                      </div>
                      <div className="text-[11.5px] text-[#64748B]">
                        Financial Year PDF &amp; CSV statement for ITR &amp; Chartered Accountant
                      </div>
                    </div>
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-[#94A3B8]" />
                </button>
              )}

              <button
                type="button"
                onClick={onExportBackup}
                className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left hover:bg-[#F8F9FB] transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] bg-[#ECFDF5] text-[#059669]">
                    <Download className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-semibold text-[#0F172A]">
                      Export Backup
                    </div>
                    <div className="text-[11.5px] text-[#64748B]">
                      Last backup: {formatShortDate(lastBackupAtIso)}
                    </div>
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-[#94A3B8]" />
              </button>

              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left hover:bg-[#F8F9FB] transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[9px] bg-[#F1F5F9] text-[#475569]">
                    <Upload className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-semibold text-[#0F172A]">
                      Restore Backup
                    </div>
                    <div className="text-[11.5px] text-[#64748B]">
                      Import a previously saved backup file
                    </div>
                  </div>
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-[#94A3B8]" />
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".atbak,.json,application/json"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  try {
                    const text = await file.text();
                    await onImportBackup(text);
                  } catch {
                    onToast('Could not read the selected backup file', 'error');
                  }
                }}
                className="hidden"
              />
            </div>
          </section>
        </div>
      </div>

      {/* 5. Legal & Reset */}
      <section className="rounded-[16px] border border-[#E2E8F0] bg-white elevation-tier-1 overflow-hidden">
        <div className="divide-y divide-[#EDF2F7]">
          <button
            type="button"
            onClick={() => onOpenLegalDoc('privacy')}
            className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-[#F8F9FB] transition-colors"
          >
            <span className="inline-flex items-center gap-2.5 text-[13px] font-medium text-[#334155]">
              <Shield className="h-4 w-4 text-[#64748B]" />
              <span>Privacy Policy</span>
            </span>
            <ChevronRight className="h-4 w-4 text-[#94A3B8]" />
          </button>

          <button
            type="button"
            onClick={() => onOpenLegalDoc('terms')}
            className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-[#F8F9FB] transition-colors"
          >
            <span className="inline-flex items-center gap-2.5 text-[13px] font-medium text-[#334155]">
              <FileText className="h-4 w-4 text-[#64748B]" />
              <span>Terms of Use</span>
            </span>
            <ChevronRight className="h-4 w-4 text-[#94A3B8]" />
          </button>

          <button
            type="button"
            onClick={onRequestResetAppData}
            className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-[#FEF2F2] transition-colors"
          >
            <span className="inline-flex items-center gap-2.5 text-[13px] font-semibold text-[#DC2626]">
              <RotateCcw className="h-4 w-4" />
              <span>Reset All Portfolio Data</span>
            </span>
            <ChevronRight className="h-4 w-4 text-[#F87171]" />
          </button>
        </div>
      </section>
    </div>
  );
};
