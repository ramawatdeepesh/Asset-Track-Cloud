import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  Compass,
  Home,
  MoreHorizontal,
  Plus,
  ReceiptIndianRupee,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { NavTab } from '../types/assetTrack';

const TOUR_STORAGE_PREFIX = 'asset_track_tour_seen_v1:';

export function hasSeenAppTour(uid: string): boolean {
  if (!uid || typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(`${TOUR_STORAGE_PREFIX}${uid}`) === '1';
  } catch {
    return false;
  }
}

export function markAppTourSeen(uid: string): void {
  if (!uid || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`${TOUR_STORAGE_PREFIX}${uid}`, '1');
  } catch {
    // ignore storage errors
  }
}

interface TourStep {
  id: string;
  tab: NavTab;
  tabLabel: string;
  title: string;
  description: string;
  highlights: string[];
  icon: React.FC<{ className?: string }>;
  accentBg: string;
  accentText: string;
  accentBorder: string;
}

const TOUR_STEPS: TourStep[] = [
  {
    id: 'home',
    tab: 'home',
    tabLabel: 'Portfolio Home',
    title: 'Welcome to Asset Track Cloud',
    description:
      'Your command centre for monthly rent collection, pending dues, occupancy, and 6-month cashflow trends across all your properties.',
    highlights: [
      'Switch between current and past months to review historical rent books.',
      'Use Privacy Mode to mask rupee amounts when showing your screen.',
      'See overdue follow-ups, vacant units, and upcoming 60-day lease renewals at a glance.',
    ],
    icon: Home,
    accentBg: 'bg-[#EFF6FF]',
    accentText: 'text-[#1D4ED8]',
    accentBorder: 'border-[#BFDBFE]',
  },
  {
    id: 'properties',
    tab: 'properties',
    tabLabel: 'Properties Tab',
    title: 'Manage Properties, Units & Enquiry Kits',
    description:
      'Organise every building and rental unit with monthly rent, deposit terms, and photos — ready to share when a unit becomes vacant.',
    highlights: [
      'Add multiple rental units under each property estate.',
      'Attach cover and interior photos directly from your phone or computer.',
      'Send ready-to-share WhatsApp or PDF Enquiry Kits to prospective tenants.',
    ],
    icon: Building2,
    accentBg: 'bg-[#ECFDF5]',
    accentText: 'text-[#059669]',
    accentBorder: 'border-[#A7F3D0]',
  },
  {
    id: 'tenants',
    tab: 'tenants',
    tabLabel: 'Tenants Tab',
    title: 'Onboard Tenants & Pick Phone Contacts',
    description:
      'Keep complete lease profiles, tenant documents, and move-out settlement history in one place.',
    highlights: [
      'Tap Contacts in phone fields to pick numbers directly from your phone address book.',
      'Store lease start/end dates, escalation rules, and compressed agreement or ID copies.',
      'One-tap call, WhatsApp rent reminders, lease extensions, and deposit settlements.',
    ],
    icon: Users,
    accentBg: 'bg-[#FEF3C7]',
    accentText: 'text-[#B45309]',
    accentBorder: 'border-[#FDE68A]',
  },
  {
    id: 'payments',
    tab: 'payments',
    tabLabel: 'Payments Tab',
    title: 'Record Rent, Expenses & HRA Receipts',
    description:
      'Log rent collections and maintenance costs effortlessly, and generate professional Indian HRA rent receipts in seconds.',
    highlights: [
      'Tap the blue Record button in the top bar anytime to log UPI, bank, or cash payments.',
      'Supports partial payments, late adjustments, and payment reversals with full audit trail.',
      'Download or share Section 10(13A) HRA PDF rent receipts directly with tenants.',
    ],
    icon: ReceiptIndianRupee,
    accentBg: 'bg-[#EFF6FF]',
    accentText: 'text-[#1D4ED8]',
    accentBorder: 'border-[#BFDBFE]',
  },
  {
    id: 'more',
    tab: 'more',
    tabLabel: 'More & Settings',
    title: 'Monthly Books, Alerts & Encrypted Backups',
    description:
      'Customise your landlord billing profile, schedule rent due reminders, and export monthly reports or encrypted backups.',
    highlights: [
      'Save your Collection UPI ID and optional Landlord PAN for automatic HRA receipts.',
      'Export Monthly PDF & CSV financial books for tax filing and accounting.',
      'Enable device alerts and create password-protected .atbak backups anytime.',
    ],
    icon: MoreHorizontal,
    accentBg: 'bg-[#F1F5F9]',
    accentText: 'text-[#334155]',
    accentBorder: 'border-[#CBD5E1]',
  },
  {
    id: 'ready',
    tab: 'home',
    tabLabel: 'All Set',
    title: 'You’re Ready to Get Started',
    description:
      'Your private Cloud workspace is synced and ready. Start by adding your first property estate, or explore the app at your own pace.',
    highlights: [
      'Everything syncs automatically across your phone and desktop with your Google account.',
      'You can replay this Application Tour anytime from Portfolio Home or More & Settings.',
    ],
    icon: Sparkles,
    accentBg: 'bg-[#EFF6FF]',
    accentText: 'text-[#1D4ED8]',
    accentBorder: 'border-[#BFDBFE]',
  },
];

interface AppTourGuideModalProps {
  isOpen: boolean;
  hasProperties: boolean;
  onNavigateTab: (tab: NavTab) => void;
  onClose: () => void;
  onAddFirstProperty: () => void;
}

export const AppTourGuideModal: React.FC<AppTourGuideModalProps> = ({
  isOpen,
  hasProperties,
  onNavigateTab,
  onClose,
  onAddFirstProperty,
}) => {
  const [stepIndex, setStepIndex] = useState(0);

  useEffect(() => {
    if (!isOpen) return;
    setStepIndex(0);
    onNavigateTab(TOUR_STEPS[0].tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setStepIndex((prev) => {
          const next = Math.min(TOUR_STEPS.length - 1, prev + 1);
          if (next !== prev) onNavigateTab(TOUR_STEPS[next].tab);
          return next;
        });
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setStepIndex((prev) => {
          const next = Math.max(0, prev - 1);
          if (next !== prev) onNavigateTab(TOUR_STEPS[next].tab);
          return next;
        });
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose, onNavigateTab]);

  if (!isOpen) return null;

  const step = TOUR_STEPS[stepIndex];
  const StepIcon = step.icon;
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === TOUR_STEPS.length - 1;
  const progressPct = Math.round(((stepIndex + 1) / TOUR_STEPS.length) * 100);

  const goToStep = (nextIdx: number) => {
    const clamped = Math.max(0, Math.min(TOUR_STEPS.length - 1, nextIdx));
    setStepIndex(clamped);
    onNavigateTab(TOUR_STEPS[clamped].tab);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#0F172A]/45 backdrop-blur-[2px] p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-tour-title"
      aria-describedby="app-tour-description"
    >
      <div className="w-full max-w-[460px] overflow-hidden rounded-[20px] border border-[#E2E8F0] bg-white shadow-[0_24px_64px_rgba(15,23,42,0.22)]">
        {/* Progress bar */}
        <div className="h-1.5 w-full bg-[#EDF2F7]">
          <div
            className="h-full bg-[#1D4ED8] transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {/* Top Bar */}
        <div className="flex items-center justify-between gap-2 border-b border-[#EDF2F7] px-5 py-3.5">
          <div className="flex items-center gap-2 min-w-0">
            <span className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] bg-[#EFF6FF] text-[#1D4ED8]">
              <Compass className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="text-[12px] font-bold tracking-[0.01em] text-[#0F172A]">
                Application Tour
              </div>
              <div className="text-[11px] font-medium text-[#64748B] tabular-nums">
                Step {stepIndex + 1} of {TOUR_STEPS.length} · {step.tabLabel}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {!isLast && (
              <button
                type="button"
                onClick={onClose}
                className="rounded-[8px] px-2.5 py-1.5 text-[12px] font-semibold text-[#64748B] hover:bg-[#F8F9FB] hover:text-[#0F172A] transition-colors"
              >
                Skip
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close application tour"
              className="inline-flex h-8 w-8 items-center justify-center rounded-[8px] border border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F8F9FB] hover:text-[#0F172A] transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="px-5 py-5 space-y-4">
          <div className="flex items-start gap-3.5">
            <div
              className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-[14px] border ${step.accentBg} ${step.accentText} ${step.accentBorder}`}
            >
              <StepIcon className="h-6 w-6" />
            </div>
            <div className="min-w-0">
              <h2
                id="app-tour-title"
                className="text-[17px] font-bold leading-6 tracking-[-0.01em] text-[#0F172A]"
              >
                {step.title}
              </h2>
              <p
                id="app-tour-description"
                className="mt-1.5 text-[13px] leading-5 text-[#475569]"
              >
                {step.description}
              </p>
            </div>
          </div>

          <ul className="space-y-2 rounded-[12px] border border-[#E2E8F0] bg-[#F8F9FB] p-3.5">
            {step.highlights.map((item) => (
              <li
                key={item}
                className="flex items-start gap-2.5 text-[12.5px] leading-[18px] text-[#334155]"
              >
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#1D4ED8]" />
                <span>{item}</span>
              </li>
            ))}
          </ul>

          {/* Clickable Step Indicators */}
          <div
            className="flex items-center justify-center gap-1.5 pt-1"
            role="tablist"
            aria-label="Tour steps"
          >
            {TOUR_STEPS.map((s, idx) => {
              const active = idx === stepIndex;
              return (
                <button
                  key={s.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-label={`Go to step ${idx + 1}: ${s.title}`}
                  onClick={() => goToStep(idx)}
                  className={`h-2 rounded-full transition-all ${
                    active
                      ? 'w-6 bg-[#1D4ED8]'
                      : idx < stepIndex
                      ? 'w-2 bg-[#93C5FD] hover:bg-[#60A5FA]'
                      : 'w-2 bg-[#CBD5E1] hover:bg-[#94A3B8]'
                  }`}
                />
              );
            })}
          </div>
        </div>

        {/* Footer Controls */}
        <div className="flex items-center justify-between gap-2.5 border-t border-[#EDF2F7] bg-[#F8F9FB] px-5 py-3.5">
          {isFirst ? (
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-11 items-center justify-center rounded-[10px] border border-[#E2E8F0] bg-white px-4 text-[13px] font-semibold text-[#475569] hover:bg-[#F1F5F9] hover:text-[#0F172A] transition-colors"
            >
              Skip Tour
            </button>
          ) : (
            <button
              type="button"
              onClick={() => goToStep(stepIndex - 1)}
              className="inline-flex h-11 items-center justify-center gap-1.5 rounded-[10px] border border-[#E2E8F0] bg-white px-4 text-[13px] font-semibold text-[#0F172A] hover:bg-[#F1F5F9] transition-colors"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>Back</span>
            </button>
          )}

          {isLast ? (
            <div className="flex items-center gap-2">
              {!hasProperties && (
                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex h-11 items-center justify-center rounded-[10px] border border-[#E2E8F0] bg-white px-3.5 text-[13px] font-semibold text-[#0F172A] hover:bg-[#F1F5F9] transition-colors whitespace-nowrap"
                >
                  Explore App
                </button>
              )}
              {!hasProperties ? (
                <button
                  type="button"
                  onClick={onAddFirstProperty}
                  className="inline-flex h-11 items-center justify-center gap-1.5 rounded-[10px] bg-[#1D4ED8] px-4 text-[13px] font-semibold text-white hover:bg-[#1E40AF] transition-colors whitespace-nowrap"
                >
                  <Plus className="h-4 w-4" />
                  <span>Add First Property</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex h-11 items-center justify-center gap-1.5 rounded-[10px] bg-[#1D4ED8] px-5 text-[13px] font-semibold text-white hover:bg-[#1E40AF] transition-colors whitespace-nowrap"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  <span>Done</span>
                </button>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => goToStep(stepIndex + 1)}
              className="inline-flex h-11 items-center justify-center gap-1.5 rounded-[10px] bg-[#1D4ED8] px-5 text-[13px] font-semibold text-white hover:bg-[#1E40AF] transition-colors whitespace-nowrap"
            >
              <span>Next</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
