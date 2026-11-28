import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Download,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import type { InspectedBackupInfo } from '../services/localVaultStore';
import { formatIndianDate } from '../utils/formatters';
import { BottomSheet } from './BottomSheet';
import { FieldError } from './StateViews';

interface ExportEncryptedBackupSheetProps {
  isOpen: boolean;
  onClose: () => void;
  onExport: (password: string) => Promise<void>;
}

export const ExportEncryptedBackupSheet: React.FC<ExportEncryptedBackupSheetProps> = ({
  isOpen,
  onClose,
  onExport,
}) => {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setPassword('');
    setConfirmPassword('');
    setShowPassword(false);
    setError(null);
    setIsExporting(false);
  }, [isOpen]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isExporting) return;

    if (password.length < 8) {
      setError('Backup password must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Backup passwords do not match.');
      return;
    }

    setError(null);
    setIsExporting(true);
    try {
      await onExport(password);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to export encrypted backup.'
      );
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title="Export Encrypted Backup"
      subtitle="AES-256-GCM · PBKDF2-SHA256 protected (.atbak)"
      footer={
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            disabled={isExporting}
            onClick={onClose}
            className="h-11 flex-1 rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[13px] font-semibold text-[#475569] hover:bg-[#F8F9FB]"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="export-encrypted-backup-form"
            disabled={isExporting}
            className="inline-flex h-11 flex-[1.5] items-center justify-center gap-2 rounded-[8px] bg-[#1D4ED8] px-4 text-[13px] font-semibold text-white hover:bg-[#1E40AF] disabled:opacity-60"
          >
            {isExporting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Download className="h-4 w-4" />
            )}
            <span>{isExporting ? 'Encrypting...' : 'Encrypt & Export (.atbak)'}</span>
          </button>
        </div>
      }
    >
      <form
        id="export-encrypted-backup-form"
        onSubmit={handleSubmit}
        noValidate
        className="space-y-4"
      >
        <div className="rounded-[12px] border border-[#BFDBFE] bg-[#EFF6FF] p-3.5 text-[12px] leading-5 text-[#1E3A8A]">
          <strong>Password-Protected Archive:</strong> Your cloud properties, tenants, rent ledger, expenses, and attachments are encrypted inside one portable{' '}
          <code className="font-mono">.atbak</code> file using a password you choose.{' '}
          <strong>Keep this password safely</strong> — encrypted archives require it for decryption.
        </div>

        <div>
          <label
            htmlFor="backup-export-password"
            className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]"
          >
            Backup Password (min 8 characters)
          </label>
          <div className="relative">
            <input
              id="backup-export-password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Enter strong backup password"
              className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white pl-3.5 pr-11 text-[14px] text-[#0F172A]"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? 'Hide backup password' : 'Show backup password'}
              className="absolute right-2 top-1/2 -translate-y-1/2 flex h-9 w-9 items-center justify-center rounded-[6px] text-[#64748B] hover:bg-[#F1F4F8]"
            >
              {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <div>
          <label
            htmlFor="backup-export-confirm"
            className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]"
          >
            Confirm Backup Password
          </label>
          <input
            id="backup-export-confirm"
            type={showPassword ? 'text' : 'password'}
            value={confirmPassword}
            onChange={(e) => {
              setConfirmPassword(e.target.value);
              if (error) setError(null);
            }}
            placeholder="Re-enter backup password"
            className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3.5 text-[14px] text-[#0F172A]"
          />
        </div>

        <FieldError error={error ?? undefined} />
      </form>
    </BottomSheet>
  );
};

interface RestoreEncryptedBackupSheetProps {
  isOpen: boolean;
  onClose: () => void;
  inspected: InspectedBackupInfo | null;
  rawText: string;
  hasExistingData: boolean;
  onConfirmRestore: (rawText: string, backupPassword?: string) => Promise<void>;
}

export const RestoreEncryptedBackupSheet: React.FC<RestoreEncryptedBackupSheetProps> = ({
  isOpen,
  onClose,
  inspected,
  rawText,
  hasExistingData,
  onConfirmRestore,
}) => {
  const [backupPassword, setBackupPassword] = useState('');
  const [overwriteConfirmed, setOverwriteConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setBackupPassword('');
    setOverwriteConfirmed(!hasExistingData);
    setError(null);
    setIsRestoring(false);
  }, [isOpen, hasExistingData]);

  if (!inspected) return null;

  const isEncrypted = inspected.kind === 'encrypted_v2';
  const portfolioName =
    inspected.kind === 'encrypted_v2'
      ? inspected.manifest.portfolioName
      : inspected.portfolioName;
  const propertyCount =
    inspected.kind === 'encrypted_v2'
      ? inspected.manifest.propertyCount
      : inspected.propertyCount;
  const unitCount =
    inspected.kind === 'encrypted_v2'
      ? inspected.manifest.unitCount
      : inspected.unitCount;
  const tenantCount =
    inspected.kind === 'encrypted_v2'
      ? inspected.manifest.tenantCount
      : inspected.tenantCount;
  const ledgerCount =
    inspected.kind === 'encrypted_v2'
      ? inspected.manifest.ledgerCount
      : inspected.ledgerCount;
  const documentCount =
    inspected.kind === 'encrypted_v2'
      ? inspected.manifest.documentCount
      : inspected.documentCount;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isRestoring) return;
    if (hasExistingData && !overwriteConfirmed) {
      setError('Confirm replacing current cloud portfolio data before restoring.');
      return;
    }
    if (isEncrypted && !backupPassword) {
      setError('Enter the password used when exporting this backup.');
      return;
    }

    setError(null);
    setIsRestoring(true);
    try {
      await onConfirmRestore(rawText, isEncrypted ? backupPassword : undefined);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to decrypt and restore backup file.'
      );
    } finally {
      setIsRestoring(false);
    }
  };

  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title="Import Backup to Cloud"
      subtitle={
        isEncrypted
          ? 'Encrypted .atbak verified · Password required'
          : 'Legacy v1 backup · Will import directly into your Cloud workspace'
      }
      footer={
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            disabled={isRestoring}
            onClick={onClose}
            className="h-11 flex-1 rounded-[8px] border border-[#E2E8F0] bg-white px-4 text-[13px] font-semibold text-[#475569] hover:bg-[#F8F9FB]"
          >
            Cancel
          </button>
          <button
            type="submit"
            form="restore-encrypted-backup-form"
            disabled={isRestoring}
            className="inline-flex h-11 flex-[1.5] items-center justify-center gap-2 rounded-[8px] bg-[#1D4ED8] px-4 text-[13px] font-semibold text-white hover:bg-[#1E40AF] disabled:opacity-60"
          >
            {isRestoring ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Upload className="h-4 w-4" />
            )}
            <span>{isRestoring ? 'Importing to Cloud...' : 'Import to Cloud'}</span>
          </button>
        </div>
      }
    >
      <form
        id="restore-encrypted-backup-form"
        onSubmit={handleSubmit}
        noValidate
        className="space-y-4"
      >
        <div className="rounded-[12px] border border-[#A7F3D0] bg-[#ECFDF5] p-3.5 space-y-1">
          <div className="flex items-center gap-2 text-[13px] font-bold text-[#065F46]">
            <ShieldCheck className="h-4 w-4 shrink-0" />
            <span>{portfolioName}</span>
          </div>
          <p className="text-[12px] text-[#047857] tabular-nums">
            {propertyCount} properties · {unitCount} units · {tenantCount} tenants · {ledgerCount} ledger entries · {documentCount} attachments
          </p>
          {inspected.exportedAtIso && (
            <p className="text-[11px] text-[#047857]/80 tabular-nums">
              Exported on {formatIndianDate(inspected.exportedAtIso.slice(0, 10))}
            </p>
          )}
        </div>

        {isEncrypted ? (
          <div>
            <label
              htmlFor="backup-restore-password"
              className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]"
            >
              Backup Decryption Password
            </label>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]" />
              <input
                id="backup-restore-password"
                type="password"
                value={backupPassword}
                onChange={(e) => {
                  setBackupPassword(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="Enter password used during export"
                className="asset-input-field h-12 w-full rounded-[8px] border border-[#E2E8F0] bg-white pl-9 pr-3.5 text-[14px] text-[#0F172A]"
              />
            </div>
          </div>
        ) : (
          <div className="rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] p-3 text-[12px] text-[#92400E]">
            Legacy JSON backup detected. Upon import, all records will be synced to your private Cloud workspace.
          </div>
        )}

        {hasExistingData && (
          <label className="flex items-start gap-2.5 rounded-[10px] border border-[#FECACA] bg-[#FEF2F2] p-3 text-[12px] text-[#991B1B] cursor-pointer">
            <input
              type="checkbox"
              checked={overwriteConfirmed}
              onChange={(e) => {
                setOverwriteConfirmed(e.target.checked);
                if (e.target.checked && error) setError(null);
              }}
              className="mt-0.5 h-4 w-4 shrink-0 accent-[#DC2626]"
            />
            <span>
              <strong className="inline-flex items-center gap-1">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> Replace Current Cloud Portfolio:
              </strong>{' '}
              Importing replaces your current cloud properties, tenants, ledger, and attached documents.
            </span>
          </label>
        )}

        <FieldError error={error ?? undefined} />
      </form>
    </BottomSheet>
  );
};
