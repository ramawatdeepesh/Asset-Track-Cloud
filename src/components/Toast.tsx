import React from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

export interface ToastMessage {
  id: string;
  message: string;
  tone?: 'success' | 'info' | 'error';
  actionLabel?: string;
  onAction?: () => void;
}

interface ToastProps {
  toast: ToastMessage | null;
  onDismiss: () => void;
}

export const Toast: React.FC<ToastProps> = ({ toast, onDismiss }) => {
  if (!toast) return null;

  return (
    <div
      className="fixed left-0 right-0 z-[60] mx-auto max-w-[460px] lg:left-auto lg:right-6 lg:mx-0 lg:bottom-6 px-4 lg:px-0 pointer-events-none"
      style={{ bottom: 'calc(76px + env(safe-area-inset-bottom, 0px))' }}
      role="status"
      aria-live="polite"
    >
      <div className="pointer-events-auto flex w-full items-center justify-between gap-2.5 rounded-full bg-[#0F172A] px-4 py-2.5 text-[13px] font-medium text-white elevation-tier-3">
        <div className="flex items-center gap-2.5 min-w-0">
          {toast.tone === 'error' ? (
            <AlertCircle className="h-4 w-4 shrink-0 text-[#F87171]" />
          ) : toast.tone === 'info' ? (
            <Info className="h-4 w-4 shrink-0 text-[#93C5FD]" />
          ) : (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[#34D399]" />
          )}
          <span className="truncate">{toast.message}</span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {toast.actionLabel && toast.onAction && (
            <button
              type="button"
              onClick={() => {
                const fn = toast.onAction;
                onDismiss();
                fn?.();
              }}
              className="rounded-full bg-[#1D4ED8] px-3 py-1 text-[11.5px] font-semibold text-white hover:bg-[#2563EB] transition-colors whitespace-nowrap"
            >
              {toast.actionLabel}
            </button>
          )}
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss notification"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#94A3B8] hover:bg-white/10 hover:text-white transition-colors"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
