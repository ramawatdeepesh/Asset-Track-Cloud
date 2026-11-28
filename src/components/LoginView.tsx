import React from 'react';
import {
  Cloud,
  FileCheck2,
  FileSpreadsheet,
  IndianRupee,
  Loader2,
  MessageSquare,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import heroResidenceImg from '../assets/images/prop_bengaluru_indiranagar_1794744185468.jpg';
import {
  PWAInstallButton,
  PWAInstallPromptCard,
} from './PWAInstallBanner';
import { FieldError } from './StateViews';
import { Toast, ToastMessage } from './Toast';

interface LoginViewProps {
  isBusy: boolean;
  authError: string | null;
  onSignInWithGoogle: () => Promise<void>;
  toast: ToastMessage | null;
  onDismissToast: () => void;
  onInstalledToast: () => void;
}

export const BrandMark: React.FC<{ className?: string }> = ({
  className = 'h-9 w-9',
}) => (
  <svg
    viewBox="0 0 512 512"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className={className}
    aria-hidden="true"
  >
    <rect width="512" height="512" rx="112" fill="#1D4ED8" />
    <rect
      x="44"
      y="44"
      width="424"
      height="424"
      rx="88"
      stroke="#93C5FD"
      strokeOpacity="0.24"
      strokeWidth="6"
    />
    <path
      d="M132 224L256 128L380 224"
      stroke="#FFFFFF"
      strokeWidth="28"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <rect x="164" y="232" width="38" height="142" rx="10" fill="#FFFFFF" />
    <rect x="237" y="196" width="38" height="178" rx="10" fill="#FFFFFF" />
    <rect x="310" y="232" width="38" height="142" rx="10" fill="#82F5C1" />
    <path
      d="M132 374H380"
      stroke="#FFFFFF"
      strokeWidth="24"
      strokeLinecap="round"
    />
  </svg>
);

const GoogleLogo: React.FC<{ className?: string }> = ({ className = 'h-5 w-5' }) => (
  <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
    <path
      fill="#4285F4"
      d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47a5.53 5.53 0 0 1-2.4 3.63v3.01h3.88c2.27-2.09 3.54-5.17 3.54-8.88z"
    />
    <path
      fill="#34A853"
      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.01c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.11A11.99 11.99 0 0 0 12 24z"
    />
    <path
      fill="#FBBC05"
      d="M5.28 14.28A7.21 7.21 0 0 1 4.9 12c0-.79.14-1.56.38-2.28V6.61H1.29A11.99 11.99 0 0 0 0 12c0 1.94.46 3.77 1.29 5.39l3.99-3.11z"
    />
    <path
      fill="#EA4335"
      d="M12 4.76c1.76 0 3.34.61 4.59 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0 7.31 0 3.25 2.69 1.29 6.61l3.99 3.11c.95-2.85 3.6-4.96 6.72-4.96z"
    />
  </svg>
);

const CAPABILITIES = [
  {
    icon: Cloud,
    title: 'Real-time Cloud Sync across devices',
    detail: 'Access your estates, units, tenants, and ledger from phone or desktop.',
  },
  {
    icon: Sparkles,
    title: '100% Free Pro — Unlimited estates & units',
    detail: 'Zero paywalls, zero subscriptions, and full Monthly PDF/CSV books included.',
  },
  {
    icon: IndianRupee,
    title: 'Rent ledger, partial dues & reversals',
    detail: 'Record UPI/cash payments, security deposits, and immutable audit reversals.',
  },
  {
    icon: FileCheck2,
    title: 'HRA PDF receipts & WhatsApp reminders',
    detail: 'Generate instant HRA rent receipts and pre-filled tenant reminders.',
  },
] as const;

export const LoginView: React.FC<LoginViewProps> = ({
  isBusy,
  authError,
  onSignInWithGoogle,
  toast,
  onDismissToast,
  onInstalledToast,
}) => {
  return (
    <div className="min-h-[100dvh] w-full max-w-full overflow-x-clip bg-[#F1F4F8] text-[#0F172A] lg:flex lg:items-center lg:justify-center lg:bg-[radial-gradient(ellipse_at_top_left,_rgba(29,78,216,0.08)_0%,_rgba(241,244,248,1)_52%)] lg:p-8">
      <div className="mx-auto flex min-h-[100dvh] w-full max-w-[430px] flex-col overflow-x-clip bg-[#F8F9FB] sm:border-x sm:border-[#E2E8F0] lg:min-h-[620px] lg:max-w-[980px] lg:grid lg:grid-cols-12 lg:overflow-hidden lg:rounded-[24px] lg:border lg:border-[#E2E8F0] lg:bg-white lg:elevation-tier-3">
        {/* Compact Sticky Mobile Header */}
        <header
          className="sticky top-0 z-20 w-full border-b border-[#E2E8F0]/80 bg-white/95 backdrop-blur-md lg:hidden"
          style={{ paddingTop: 'env(safe-area-inset-top, 0px)' }}
        >
          <div className="flex h-14 min-w-0 items-center justify-between gap-2 px-4">
            <div className="flex min-w-0 items-center gap-2.5">
              <BrandMark className="h-8 w-8 shrink-0" />
              <span className="truncate text-[17px] font-bold tracking-[-0.02em] text-[#0F172A]">
                Asset Track Cloud
              </span>
            </div>
            <PWAInstallButton variant="compact" onInstalled={onInstalledToast} />
          </div>
        </header>

        {/* Left Column on Desktop / Top Editorial Banner on Mobile */}
        <aside className="relative overflow-hidden bg-[#0B1736] lg:col-span-6 lg:flex lg:flex-col lg:justify-between">
          <div className="relative h-44 w-full overflow-hidden sm:h-48 lg:absolute lg:inset-0 lg:h-full">
            <img
              src={heroResidenceImg}
              alt="Modern residential apartment building facade"
              className="h-full w-full object-cover object-center"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-[#F8F9FB] via-[#0B1736]/25 to-transparent lg:hidden" />
            <div className="hidden lg:block lg:absolute lg:inset-0 lg:bg-gradient-to-t lg:from-[#091534]/95 lg:via-[#0F172A]/65 lg:to-[#0F172A]/30" />
          </div>

          <div className="relative z-10 hidden h-full flex-col justify-between p-10 text-white lg:flex">
            <div className="flex items-center gap-3">
              <BrandMark className="h-10 w-10 shrink-0 shadow-md shadow-black/20" />
              <div>
                <p className="text-[19px] font-bold tracking-[-0.02em] text-white">
                  Asset Track Cloud
                </p>
                <p className="text-[11px] font-medium tracking-[0.06em] uppercase text-white/75">
                  Estate Portfolio &amp; Rent Ledger
                </p>
              </div>
            </div>

            <div className="space-y-6">
              <div className="space-y-2.5">
                <p className="text-[11px] font-bold tracking-[0.1em] uppercase text-[#82F5C1]">
                  Cloud Sync · 100% Free Pro Forever
                </p>
                <h2 className="text-[28px] font-bold leading-[1.2] tracking-[-0.025em] text-white text-balance">
                  Your rental portfolio, synced securely in the cloud.
                </h2>
              </div>

              <div className="divide-y divide-white/15 border-t border-white/15 pt-1">
                {CAPABILITIES.map(({ icon: Icon, title }) => (
                  <div key={title} className="flex items-center gap-3 py-3">
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px] bg-white/10 text-[#82F5C1]">
                      <Icon className="h-3.5 w-3.5" />
                    </div>
                    <span className="text-[13px] font-medium text-white/90">
                      {title}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </aside>

        {/* Right Panel / Mobile Main */}
        <main
          className="flex min-w-0 w-full flex-1 flex-col justify-between px-4 pt-3 sm:px-6 lg:col-span-6 lg:bg-white lg:p-10"
          style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 24px)' }}
        >
          <div className="flex min-w-0 w-full flex-1 flex-col justify-between space-y-6">
            <div className="min-w-0 space-y-5">
              <div className="hidden items-center justify-between lg:flex">
                <span className="text-[11px] font-bold tracking-[0.09em] uppercase text-[#1D4ED8]">
                  Cloud Workspace · All Pro Included
                </span>
                <PWAInstallButton
                  variant="compact"
                  onInstalled={onInstalledToast}
                />
              </div>

              <div className="space-y-2">
                <p className="text-[11px] font-bold tracking-[0.09em] uppercase text-[#1D4ED8] lg:hidden">
                  Cloud Sync · 100% Free Pro
                </p>
                <h1 className="text-[26px] font-bold leading-[1.18] tracking-[-0.025em] text-[#0F172A] text-balance lg:text-[28px]">
                  Sign in to your rental ledger
                </h1>
                <p className="text-[14px] leading-[1.55] text-[#475569]">
                  Sync unlimited properties, rental units, tenant leases, HRA receipts, and monthly financial books across all your devices — completely free.
                </p>
              </div>

              {/* Included Pro Capabilities Grid */}
              <div className="space-y-2.5 rounded-[14px] border border-[#E2E8F0] bg-[#F8F9FB] p-4">
                <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2.5">
                  <span className="text-[12px] font-bold uppercase tracking-[0.06em] text-[#0F172A]">
                    Included Free With Cloud Pro
                  </span>
                  <span className="text-[11px] font-bold text-[#059669]">
                    ₹0 Forever
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-2.5 pt-0.5">
                  <div className="flex items-start gap-2.5">
                    <Cloud className="mt-0.5 h-4 w-4 shrink-0 text-[#1D4ED8]" />
                    <div className="text-[12.5px] leading-4 text-[#334155]">
                      <strong className="font-semibold text-[#0F172A]">Live Cloud Sync:</strong>{' '}
                      Private Firestore workspace protected by your Google account.
                    </div>
                  </div>
                  <div className="flex items-start gap-2.5">
                    <FileSpreadsheet className="mt-0.5 h-4 w-4 shrink-0 text-[#1D4ED8]" />
                    <div className="text-[12.5px] leading-4 text-[#334155]">
                      <strong className="font-semibold text-[#0F172A]">Monthly Books (PDF &amp; CSV):</strong>{' '}
                      Full P&amp;L, rent roll, escrow summary, and transaction register.
                    </div>
                  </div>
                  <div className="flex items-start gap-2.5">
                    <MessageSquare className="mt-0.5 h-4 w-4 shrink-0 text-[#1D4ED8]" />
                    <div className="text-[12.5px] leading-4 text-[#334155]">
                      <strong className="font-semibold text-[#0F172A]">Unlimited Portfolio:</strong>{' '}
                      Unlimited estates, units, HRA PDF receipts &amp; WhatsApp reminders.
                    </div>
                  </div>
                </div>
              </div>

              <FieldError error={authError ?? undefined} />
            </div>

            <div className="space-y-3 pt-2">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => void onSignInWithGoogle()}
                className="inline-flex h-[54px] w-full items-center justify-center gap-3 rounded-[12px] border border-[#CBD5E1] bg-white px-5 text-[15px] font-semibold text-[#0F172A] elevation-tier-2 transition-all hover:bg-[#F8F9FB] hover:border-[#94A3B8] active:scale-[0.99] disabled:opacity-70 cursor-pointer"
              >
                {isBusy ? (
                  <Loader2 className="h-5 w-5 animate-spin text-[#1D4ED8]" />
                ) : (
                  <GoogleLogo className="h-5 w-5 shrink-0" />
                )}
                <span>{isBusy ? 'Signing in...' : 'Continue with Google'}</span>
              </button>

              <PWAInstallPromptCard onInstalled={onInstalledToast} />

              <div className="flex items-center justify-center gap-1.5 text-center text-[11.5px] font-medium text-[#64748B]">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[#059669]" />
                <span>Private per-user cloud database · Import existing .atbak backups after sign-in</span>
              </div>
            </div>
          </div>
        </main>
      </div>

      <Toast toast={toast} onDismiss={onDismissToast} />
    </div>
  );
};
