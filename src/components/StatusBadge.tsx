import React from 'react';
import { RentStatus } from '../types/assetTrack';

interface StatusBadgeProps {
  status: RentStatus;
  dueInDays?: number;
  overdueDays?: number;
  vacantDays?: number;
  labelOverride?: string;
}

export const StatusBadge: React.FC<StatusBadgeProps> = ({
  status,
  dueInDays,
  overdueDays,
  vacantDays,
  labelOverride,
}) => {
  if (status === 'paid') {
    return (
      <span className="inline-flex h-6 items-center rounded-full border border-[#A7F3D0] bg-[#ECFDF5] px-2.5 text-[12px] font-semibold leading-none text-[#065F46] whitespace-nowrap shrink-0">
        {labelOverride ?? 'Paid'}
      </span>
    );
  }

  if (status === 'due_soon') {
    const label = labelOverride ?? (dueInDays !== undefined ? `Due in ${dueInDays}d` : 'Due Soon');
    return (
      <span className="inline-flex h-6 items-center rounded-full border border-[#FDE68A] bg-[#FFFBEB] px-2.5 text-[12px] font-semibold leading-none text-[#92400E] whitespace-nowrap shrink-0">
        {label}
      </span>
    );
  }

  if (status === 'overdue') {
    const label = labelOverride ?? (overdueDays !== undefined ? `Overdue · ${overdueDays}d` : 'Overdue');
    return (
      <span className="inline-flex h-6 items-center rounded-full border border-[#FECACA] bg-[#FEF2F2] px-2.5 text-[12px] font-semibold leading-none text-[#991B1B] whitespace-nowrap shrink-0">
        {label}
      </span>
    );
  }

  const label = labelOverride ?? (vacantDays !== undefined ? `Vacant · ${vacantDays}d` : 'Vacant');
  return (
    <span className="inline-flex h-6 items-center rounded-full border border-[#E2E8F0] bg-[#F1F4F8] px-2.5 text-[12px] font-semibold leading-none text-[#475569] whitespace-nowrap shrink-0">
      {label}
    </span>
  );
};
