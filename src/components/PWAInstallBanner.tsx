import React, { useState } from 'react';
import { Download, Smartphone, WifiOff, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

export const PWAInstallButton: React.FC<{
  variant?: 'compact' | 'full';
  onInstalled?: () => void;
}> = ({ variant = 'compact', onInstalled }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();

  if (isInstalled || isIOS || !isInstallable) {
    return null;
  }

  const handleInstallClick = async () => {
    const accepted = await install();
    if (accepted) onInstalled?.();
  };

  return (
    <button
      type="button"
      onClick={handleInstallClick}
      className={
        variant === 'full'
          ? 'inline-flex h-11 w-full items-center justify-center gap-2 rounded-[8px] bg-[#1D4ED8] px-4 text-[13px] font-semibold text-white hover:bg-[#1E40AF] transition-colors'
          : 'inline-flex h-10 items-center justify-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12px] font-semibold text-[#1D4ED8] hover:bg-[#EFF6FF] transition-colors whitespace-nowrap shrink-0'
      }
    >
      <Download className="h-4 w-4 shrink-0" />
      <span>{variant === 'full' ? 'Install Asset Track App' : 'Install'}</span>
    </button>
  );
};

export const PWAInstallPromptCard: React.FC<{
  onInstalled?: () => void;
}> = ({ onInstalled }) => {
  const { isInstallable, isInstalled, isIOS } = usePWAInstall();
  const [dismissed, setDismissed] = useState(false);

  if (isInstalled || isIOS || !isInstallable || dismissed) return null;

  return (
    <div className="rounded-[16px] border border-[#E2E8F0] bg-white p-4 elevation-tier-1">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] bg-[#1D4ED8] text-white">
            <Smartphone className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-[14px] font-semibold text-[#0F172A]">
              Install Asset Track
            </h3>
            <p className="mt-0.5 text-[12px] leading-4 text-[#475569]">
              Fast home-screen launch &amp; offline access to your rent ledger.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label="Dismiss install prompt"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#94A3B8] hover:bg-[#F1F4F8] hover:text-[#475569]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="mt-3">
        <PWAInstallButton variant="full" onInstalled={onInstalled} />
      </div>
    </div>
  );
};

export const OfflineBanner: React.FC<{ forceOfflinePreview?: boolean }> = ({
  forceOfflinePreview = false,
}) => {
  const isOnline = useOnlineStatus();

  if (isOnline && !forceOfflinePreview) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center justify-between gap-2 rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-2.5 text-[12px] font-semibold text-[#92400E]"
    >
      <div className="flex items-center gap-2 min-w-0">
        <WifiOff className="h-4 w-4 shrink-0 text-[#D97706]" />
        <span className="truncate">
          Offline Mode — Viewing cached portfolio &amp; local ledger
        </span>
      </div>
    </div>
  );
};
