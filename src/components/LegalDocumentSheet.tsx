import React from 'react';
import { FileText, ShieldCheck } from 'lucide-react';
import { BottomSheet } from './BottomSheet';

interface LegalDocumentSheetProps {
  isOpen: boolean;
  activeTab: 'privacy' | 'terms';
  onTabChange: (tab: 'privacy' | 'terms') => void;
  onClose: () => void;
}

export const LegalDocumentSheet: React.FC<LegalDocumentSheetProps> = ({
  isOpen,
  activeTab,
  onTabChange,
  onClose,
}) => {
  return (
    <BottomSheet
      isOpen={isOpen}
      onClose={onClose}
      title={activeTab === 'privacy' ? 'Privacy Policy' : 'Terms & Disclaimers'}
      subtitle="Asset Track Cloud · Effective 28 Nov 2026"
    >
      <div className="space-y-4">
        {/* Switcher */}
        <div className="grid grid-cols-2 rounded-[10px] border border-[#E2E8F0] bg-[#F8F9FB] p-1">
          <button
            type="button"
            onClick={() => onTabChange('privacy')}
            className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-[8px] text-[12px] font-semibold transition-colors ${
              activeTab === 'privacy'
                ? 'bg-white text-[#1D4ED8] shadow-xs'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>Privacy Policy</span>
          </button>
          <button
            type="button"
            onClick={() => onTabChange('terms')}
            className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-[8px] text-[12px] font-semibold transition-colors ${
              activeTab === 'terms'
                ? 'bg-white text-[#1D4ED8] shadow-xs'
                : 'text-[#475569] hover:text-[#0F172A]'
            }`}
          >
            <FileText className="h-3.5 w-3.5" />
            <span>Terms &amp; Disclaimers</span>
          </button>
        </div>

        {activeTab === 'privacy' ? (
          <div className="space-y-3 text-[12.5px] leading-5 text-[#334155]">
            <div className="rounded-[12px] border border-[#BFDBFE] bg-[#EFF6FF] p-3 text-[#1E3A8A]">
              <strong className="font-semibold">Private Cloud Isolation:</strong> Your properties,
              units, tenants, payment ledger, expenses, photos, and compressed document attachments
              are stored inside your private Google-authenticated Firestore workspace. Only your
              verified account can access your portfolio.
            </div>

            <div>
              <h3 className="text-[13px] font-bold text-[#0F172A]">1. Data You Store</h3>
              <p className="mt-1">
                Property details, unit rent schedules, tenant contact numbers, optional PAN numbers,
                compressed agreement/ID copies, payment records, and reminders are synced securely
                to your private Cloud workspace so you can manage your portfolio across phone and
                desktop.
              </p>
            </div>

            <div>
              <h3 className="text-[13px] font-bold text-[#0F172A]">
                2. Document Sync &amp; Local Caching
              </h3>
              <p className="mt-1">
                Compressed photos and PDFs up to ~300 KB sync automatically across your devices and
                cache locally in your browser for fast previews. Larger PDF files stay stored
                locally on the device where they were uploaded and are included in encrypted{' '}
                <code className="font-mono">.atbak</code> backup exports.
              </p>
            </div>

            <div>
              <h3 className="text-[13px] font-bold text-[#0F172A]">
                3. India DPDP Act (2023) Guidance
              </h3>
              <p className="mt-1">
                When recording tenant personal information (phone, PAN, ID proofs, agreements), you
                act as the Data Fiduciary and are responsible for obtaining lawful tenant consent
                and protecting access to your Google account.
              </p>
            </div>

            <div>
              <h3 className="text-[13px] font-bold text-[#0F172A]">
                4. Export &amp; Complete Deletion
              </h3>
              <p className="mt-1">
                You may export an AES-256-GCM encrypted backup or permanently wipe all Cloud data at
                any time from <em>More &amp; Settings &rarr; Reset Cloud Portfolio Data</em>.
                Questions? Contact{' '}
                <a
                  href="mailto:support@trytastytrek.com"
                  className="font-semibold text-[#1D4ED8] underline"
                >
                  support@trytastytrek.com
                </a>
                .
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-3 text-[12.5px] leading-5 text-[#334155]">
            <div>
              <h3 className="text-[13px] font-bold text-[#0F172A]">
                1. Free Cloud Workspace &amp; Backups
              </h3>
              <p className="mt-1">
                Asset Track Cloud is 100% free with unlimited properties, units, Cloud sync, HRA
                receipts, and Monthly Financial Books. Exporting periodic encrypted{' '}
                <code className="font-mono">.atbak</code> backups is recommended for your personal
                archival records.
              </p>
            </div>

            <div>
              <h3 className="text-[13px] font-bold text-[#0F172A]">
                2. Bookkeeping &amp; HRA Receipt Disclaimer
              </h3>
              <p className="mt-1">
                Section 10(13A) HRA rent receipts, expense vouchers, prorated rent calculations,
                deposit settlements, and Monthly Books (PDF/CSV) are personal recordkeeping tools
                and do not constitute legal, tax, or Chartered Accountant advice. Verify all figures
                before tax filing.
              </p>
            </div>

            <div>
              <h3 className="text-[13px] font-bold text-[#0F172A]">
                3. Tenant Reminders &amp; Communications
              </h3>
              <p className="mt-1">
                WhatsApp reminders and property enquiry kits are only drafted when you explicitly
                tap to share. You are responsible for ensuring tenant consent for communications.
              </p>
            </div>

            <div>
              <h3 className="text-[13px] font-bold text-[#0F172A]">4. Support</h3>
              <p className="mt-1">
                For questions regarding these terms, write to{' '}
                <a
                  href="mailto:support@trytastytrek.com"
                  className="font-semibold text-[#1D4ED8] underline"
                >
                  support@trytastytrek.com
                </a>
                .
              </p>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={onClose}
          className="h-11 w-full rounded-[8px] bg-[#1D4ED8] text-[13px] font-semibold text-white hover:bg-[#1E40AF] transition-colors"
        >
          Close
        </button>
      </div>
    </BottomSheet>
  );
};
