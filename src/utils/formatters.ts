/**
 * Formats numbers using Indian numbering system (Lakhs & Crores: ₹12,45,000).
 */
export function formatINR(
  amount: number,
  options?: { decimals?: number; showPlus?: boolean }
): string {
  const decimals = options?.decimals ?? 0;
  const absValue = Math.abs(amount);
  const formatted = new Intl.NumberFormat('en-IN', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(absValue);

  const prefix = amount < 0 ? '-' : options?.showPlus && amount > 0 ? '+' : '';
  return `${prefix}₹${formatted}`;
}

/**
 * Formats raw numeric string into Indian comma grouping without currency symbol.
 * Preserves leading negative sign when present.
 */
export function formatIndianComma(raw: string | number): string {
  const str = String(raw ?? '').trim();
  if (!str) return '';
  const isNegative = str.startsWith('-');
  const cleaned = str.replace(/[^0-9.]/g, '');
  if (!cleaned) return '';
  const [intPart, ...decParts] = cleaned.split('.');
  const normalized = decParts.length > 0 ? `${intPart}.${decParts.join('')}` : intPart;
  const num = Number(normalized);
  if (!Number.isFinite(num)) return '';
  const formatted = new Intl.NumberFormat('en-IN', {
    maximumFractionDigits: 2,
  }).format(Math.abs(num));
  return isNegative && num !== 0 ? `-${formatted}` : formatted;
}

/**
 * Parses an Indian-formatted comma string into a safe non-negative number.
 * Safely collapses multiple decimal points instead of silently returning 0.
 */
export function parseIndianNumber(formatted: string): number {
  const cleaned = String(formatted ?? '').replace(/[^0-9.]/g, '');
  if (!cleaned) return 0;
  const firstDot = cleaned.indexOf('.');
  const normalized =
    firstDot === -1
      ? cleaned
      : `${cleaned.slice(0, firstDot + 1)}${cleaned.slice(firstDot + 1).replace(/\./g, '')}`;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Formats a 10-digit Indian phone number as "XXXXX XXXXX".
 */
export function formatIndianPhone(digits: string): string {
  const clean = digits.replace(/\D/g, '').slice(0, 10);
  if (clean.length <= 5) return clean;
  return `${clean.slice(0, 5)} ${clean.slice(5)}`;
}

function parseStrictUtcCalendarDate(isoDate: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return dt;
}

/**
 * Formats ISO date (YYYY-MM-DD) into readable Indian date (e.g., 15 Nov 2026)
 * using UTC calendar fields so non-IST timezones never shift the day.
 */
export function formatIndianDate(isoDate?: string): string {
  if (!isoDate) return '—';
  const strictUtc = parseStrictUtcCalendarDate(isoDate);
  if (strictUtc) {
    return strictUtc.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
  }
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  return parsed.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
}

/**
 * Calculates calendar days remaining from reference date (default: today IST) to target date
 * using DST-safe UTC midnight arithmetic.
 */
export function daysUntilDate(targetIso: string, referenceIso?: string): number {
  const refStr =
    referenceIso ??
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  const refUtc = parseStrictUtcCalendarDate(refStr);
  const targetUtc = parseStrictUtcCalendarDate(targetIso);
  if (!refUtc || !targetUtc) return Number.NaN;
  return Math.round((targetUtc.getTime() - refUtc.getTime()) / (1000 * 60 * 60 * 24));
}

/**
 * Returns initials for clean avatar badges.
 */
export function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] ?? ''}${parts[parts.length - 1][0] ?? ''}`.toUpperCase();
}

/**
 * Formats INR or masks currency digits with bullets when Privacy Mode is active.
 */
export function formatDisplayINR(
  amount: number,
  privacyMode?: boolean,
  options?: { decimals?: number; showPlus?: boolean }
): string {
  if (privacyMode) {
    const sign = amount < 0 ? '-' : options?.showPlus && amount > 0 ? '+' : '';
    return `${sign}₹ ••••`;
  }
  return formatINR(amount, options);
}

export interface BackupFreshnessSummary {
  status: 'fresh' | 'overdue' | 'never_new';
  daysSinceBackup: number | null;
  daysSinceAnchor: number;
  isReminderDue: boolean;
  label: string;
}

/**
 * Evaluates backup freshness against a 14-day threshold for offline-only vaults.
 */
export function computeBackupFreshness(params: {
  lastBackupAtIso?: string;
  workspaceCreatedAtIso?: string;
  nowMs?: number;
}): BackupFreshnessSummary {
  const now = params.nowMs ?? Date.now();
  const msPerDay = 1000 * 60 * 60 * 24;

  if (params.lastBackupAtIso) {
    const backupMs = Date.parse(params.lastBackupAtIso);
    if (Number.isFinite(backupMs)) {
      const days = Math.max(0, Math.floor((now - backupMs) / msPerDay));
      const isOverdue = days >= 14;
      const label =
        days === 0
          ? 'Backed up today'
          : days === 1
            ? 'Backed up yesterday'
            : `Backed up ${days} days ago`;
      return {
        status: isOverdue ? 'overdue' : 'fresh',
        daysSinceBackup: days,
        daysSinceAnchor: days,
        isReminderDue: isOverdue,
        label,
      };
    }
  }

  const createdMs = params.workspaceCreatedAtIso ? Date.parse(params.workspaceCreatedAtIso) : NaN;
  const daysSinceCreation = Number.isFinite(createdMs)
    ? Math.max(0, Math.floor((now - createdMs) / msPerDay))
    : 0;
  const isOverdue = daysSinceCreation >= 14;

  return {
    status: isOverdue ? 'overdue' : 'never_new',
    daysSinceBackup: null,
    daysSinceAnchor: daysSinceCreation,
    isReminderDue: isOverdue,
    label: isOverdue
      ? `No backup in ${daysSinceCreation}+ days`
      : 'Not backed up yet',
  };
}

