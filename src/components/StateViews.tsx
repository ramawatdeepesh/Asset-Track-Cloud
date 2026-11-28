import React from 'react';
import { AlertCircle, CheckCircle2, RefreshCw, ShieldAlert } from 'lucide-react';

interface EmptyStateProps {
  headline: string;
  description: string;
  actionLabel?: string;
  onAction?: () => void;
  icon?: React.ReactNode;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  headline,
  description,
  actionLabel,
  onAction,
  icon,
}) => {
  return (
    <div className="flex flex-col items-center justify-center rounded-[16px] border border-[#E2E8F0] bg-white px-5 py-10 text-center elevation-tier-1">
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-[#F1F4F8] text-[#94A3B8]">
        {icon ?? <CheckCircle2 className="h-6 w-6 stroke-[1.75]" />}
      </div>
      <h3 className="text-[16px] font-semibold text-[#0F172A]">{headline}</h3>
      <p className="mt-1 max-w-xs text-[13px] leading-5 text-[#475569]">{description}</p>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="mt-5 inline-flex h-11 items-center justify-center rounded-[8px] bg-[#1D4ED8] px-4 text-[13px] font-semibold text-white hover:bg-[#1E40AF] transition-colors whitespace-nowrap shrink-0"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
};

interface ErrorStateProps {
  title?: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
}

export const ErrorState: React.FC<ErrorStateProps> = ({
  title = 'Could not load records',
  message,
  onRetry,
  retryLabel = 'Try Again',
}) => {
  return (
    <div
      role="alert"
      className="flex flex-col items-center justify-center rounded-[16px] border border-[#FECACA] bg-[#FEF2F2] px-5 py-8 text-center"
    >
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-white text-[#DC2626] border border-[#FECACA]">
        <AlertCircle className="h-5 w-5" />
      </div>
      <h3 className="text-[15px] font-semibold text-[#991B1B]">{title}</h3>
      <p className="mt-1 max-w-xs text-[13px] leading-5 text-[#7F1D1D]">{message}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-4 inline-flex h-11 items-center justify-center gap-2 rounded-[8px] border border-[#FECACA] bg-white px-4 text-[13px] font-semibold text-[#DC2626] hover:bg-[#FFF5F5] transition-colors"
        >
          <RefreshCw className="h-4 w-4" />
          <span>{retryLabel}</span>
        </button>
      )}
    </div>
  );
};

interface PermissionDeniedStateProps {
  permissionName: string;
  description: string;
  steps: string[];
  onRetryCheck?: () => void;
}

export const PermissionDeniedState: React.FC<PermissionDeniedStateProps> = ({
  permissionName,
  description,
  steps,
  onRetryCheck,
}) => {
  return (
    <div
      role="alert"
      className="rounded-[16px] border border-[#FDE68A] bg-[#FFFBEB] p-4 text-left"
    >
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white border border-[#FDE68A] text-[#D97706]">
          <ShieldAlert className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="text-[14px] font-semibold text-[#92400E]">
            {permissionName} Permission Blocked
          </h3>
          <p className="mt-1 text-[12px] leading-4 text-[#78350F]">{description}</p>
        </div>
      </div>

      <ul className="mt-3 space-y-1.5 border-t border-[#FDE68A]/70 pt-3 text-[12px] text-[#78350F]">
        {steps.map((step, idx) => (
          <li key={idx} className="flex items-start gap-2">
            <span className="font-bold text-[#92400E]">{idx + 1}.</span>
            <span>{step}</span>
          </li>
        ))}
      </ul>

      {onRetryCheck && (
        <button
          type="button"
          onClick={onRetryCheck}
          className="mt-3.5 inline-flex h-10 w-full items-center justify-center rounded-[8px] border border-[#FDE68A] bg-white px-3 text-[13px] font-semibold text-[#92400E] hover:bg-[#FEF3C7] transition-colors"
        >
          Re-check Permission Status
        </button>
      )}
    </div>
  );
};

export const FieldError: React.FC<{ id?: string; error?: string }> = ({ id, error }) => {
  if (!error) return null;
  return (
    <p
      id={id}
      role="alert"
      className="mt-1.5 flex items-center gap-1 text-[12px] font-medium text-[#DC2626]"
    >
      <AlertCircle className="h-3.5 w-3.5 shrink-0" />
      <span>{error}</span>
    </p>
  );
};

export const LedgerSkeletonRows: React.FC<{ count?: number }> = ({ count = 5 }) => {
  return (
    <div className="divide-y divide-[#EDF2F7] rounded-[16px] border border-[#E2E8F0] bg-white overflow-hidden">
      {Array.from({ length: count }).map((_, idx) => (
        <div key={idx} className="flex items-center justify-between gap-4 px-4 py-4 animate-pulse">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="h-9 w-9 shrink-0 rounded-full bg-[#F1F4F8]" />
            <div className="space-y-2 flex-1 max-w-[190px]">
              <div className="h-3.5 w-3/4 rounded bg-[#E2E8F0]" />
              <div className="h-3 w-1/2 rounded bg-[#F1F4F8]" />
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="h-4 w-16 rounded bg-[#E2E8F0]" />
            <div className="h-6 w-14 rounded-full bg-[#F1F4F8]" />
          </div>
        </div>
      ))}
    </div>
  );
};
