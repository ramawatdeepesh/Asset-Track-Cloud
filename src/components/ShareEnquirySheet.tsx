import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookUser,
  Camera,
  Check,
  Copy,
  Download,
  FileText,
  ImagePlus,
  MessageSquare,
  Share2,
  Upload,
  X,
} from 'lucide-react';
import { formatInternationalPhoneForWaMe } from '../domain/rentWorkflow';
import type { LandlordProfile, MediaPhoto, Property, Unit } from '../types/assetTrack';
import {
  normalizeToIndianMobileDigits,
  parseVCardContact,
  pickContactFromDevice,
  type PickedPhoneContact,
} from '../utils/contactPicker';
import {
  buildEnquiryListingText,
  generateEnquiryBrochurePdf,
} from '../utils/enquiryBrochurePdf';
import { formatINR } from '../utils/formatters';
import { dataUrlToImageFile, MAX_UNIT_PHOTOS } from '../utils/imageCompression';
import { saveOrShareExportFile } from '../utils/mobileDownload';

interface ShareEnquirySheetProps {
  isOpen: boolean;
  onClose: () => void;
  property: Property | null;
  unit?: Unit | null;
  unitsInProperty?: Unit[];
  photos: MediaPhoto[];
  landlordProfile: LandlordProfile;
  onQuickAddPropertyPhoto?: (property: Property, file: File) => Promise<void>;
  onQuickAddUnitPhotos?: (
    unit: Unit,
    items: Array<{ file: File; caption?: string }>
  ) => Promise<void>;
  onToast?: (message: string, tone?: 'success' | 'info' | 'error') => void;
}

export const ShareEnquirySheet: React.FC<ShareEnquirySheetProps> = ({
  isOpen,
  onClose,
  property,
  unit = null,
  unitsInProperty = [],
  photos,
  landlordProfile,
  onQuickAddPropertyPhoto,
  onQuickAddUnitPhotos,
  onToast,
}) => {
  const [prospectName, setProspectName] = useState('');
  const [prospectPhone, setProspectPhone] = useState('');
  const [customNote, setCustomNote] = useState('');
  const [selectedPhotoIds, setSelectedPhotoIds] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);
  const [isBusyAction, setIsBusyAction] = useState<
    null | 'share' | 'pdf' | 'download' | 'upload'
  >(null);
  const [isPickingContact, setIsPickingContact] = useState(false);
  const [contactPickerNotice, setContactPickerNotice] = useState<string | null>(null);
  const [showVCardFallback, setShowVCardFallback] = useState(false);
  const quickPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const vcardInputRef = useRef<HTMLInputElement | null>(null);

  const relevantPhotos = useMemo(() => {
    if (!property) return [];
    const propCover = property.photoId
      ? photos.find((p) => p.id === property.photoId)
      : photos.find((p) => p.targetType === 'property' && p.targetId === property.id);

    const list: MediaPhoto[] = [];
    if (propCover) list.push(propCover);

    if (unit) {
      const unitPhotos = photos.filter(
        (p) => p.targetType === 'unit' && p.targetId === unit.id
      );
      for (const up of unitPhotos) {
        if (!list.some((x) => x.id === up.id)) list.push(up);
      }
    } else {
      const propertyUnitPhotos = photos.filter(
        (p) => p.targetType === 'unit' && p.propertyId === property.id
      );
      for (const up of propertyUnitPhotos) {
        if (!list.some((x) => x.id === up.id)) list.push(up);
      }
    }
    return list;
  }, [property, unit, photos]);

  // Reset form when opening a new target
  useEffect(() => {
    if (!isOpen) return;
    setProspectName('');
    setProspectPhone('');
    setCustomNote('');
    setCopied(false);
    setIsBusyAction(null);
    setContactPickerNotice(null);
    setShowVCardFallback(false);
  }, [isOpen, property?.id, unit?.id]);

  // Keep newly added photos selected automatically
  useEffect(() => {
    if (!isOpen) return;
    setSelectedPhotoIds((prev) => {
      const validIds = new Set(relevantPhotos.map((p) => p.id));
      const stillValid = prev.filter((id) => validIds.has(id));
      if (stillValid.length === 0) {
        return relevantPhotos.map((p) => p.id);
      }
      // Also auto-select newly uploaded photos
      const prevSet = new Set(prev);
      const newlyAdded = relevantPhotos
        .filter((p) => !prevSet.has(p.id))
        .map((p) => p.id);
      return prev.length === 0 ? relevantPhotos.map((p) => p.id) : [...stillValid, ...newlyAdded];
    });
  }, [isOpen, relevantPhotos]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen || !property) return null;

  const selectedPhotos = relevantPhotos.filter((p) => selectedPhotoIds.includes(p.id));

  const listingText = buildEnquiryListingText({
    property,
    unit,
    unitsInProperty,
    landlordProfile,
    prospectName,
    customNote,
    photoCount: selectedPhotos.length,
  });

  const normalizedPhoneDigits = prospectPhone.replace(/\D/g, '').slice(0, 10);
  const hasIncompletePhone =
    normalizedPhoneDigits.length > 0 && normalizedPhoneDigits.length < 10;
  const cleanWaDigits =
    normalizedPhoneDigits.length === 10
      ? formatInternationalPhoneForWaMe(normalizedPhoneDigits)
      : '';
  const waUrl = cleanWaDigits
    ? `https://wa.me/${cleanWaDigits}?text=${encodeURIComponent(listingText)}`
    : `https://wa.me/?text=${encodeURIComponent(listingText)}`;

  const togglePhoto = (id: string) => {
    setSelectedPhotoIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleCopyText = async () => {
    try {
      await navigator.clipboard.writeText(listingText);
      setCopied(true);
      onToast?.('Enquiry details copied to clipboard');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      onToast?.('Could not access clipboard on this browser', 'error');
    }
  };

  const handleNativeShareWithPhotos = async () => {
    if (isBusyAction) return;
    setIsBusyAction('share');
    try {
      const files = selectedPhotos.map((p, idx) =>
        dataUrlToImageFile(
          p.dataUrl,
          p.fileName || `${property.name.replace(/\s+/g, '-')}-photo-${idx + 1}.jpg`,
          p.mimeType
        )
      );

      if (
        typeof navigator !== 'undefined' &&
        typeof navigator.share === 'function'
      ) {
        if (
          files.length > 0 &&
          (!navigator.canShare || navigator.canShare({ files }))
        ) {
          await navigator.share({
            title: unit ? `${property.name} — ${unit.unitCode}` : property.name,
            text: listingText,
            files,
          });
          onToast?.(`Shared ${files.length} photo(s) & enquiry details`);
          return;
        }
        // Fallback to sharing brochure PDF if browser supports PDF file share
        if (selectedPhotos.length > 0) {
          const { file } = await generateEnquiryBrochurePdf({
            property,
            unit,
            unitsInProperty,
            photos: selectedPhotos,
            landlordProfile,
            prospectName,
            customNote,
          });
          if (!navigator.canShare || navigator.canShare({ files: [file] })) {
            await navigator.share({
              title: unit ? `${property.name} — ${unit.unitCode}` : property.name,
              text: listingText,
              files: [file],
            });
            onToast?.('Shared rental photo brochure');
            return;
          }
        }
        // Text-only native share fallback
        await navigator.share({
          title: unit ? `${property.name} — ${unit.unitCode}` : property.name,
          text: listingText,
        });
        onToast?.('Shared listing details');
        return;
      }

      // Desktop browser fallback: generate and download the Photo Brochure PDF + copy listing text
      const { blob, fileName } = await generateEnquiryBrochurePdf({
        property,
        unit,
        unitsInProperty,
        photos: selectedPhotos,
        landlordProfile,
        prospectName,
        customNote,
      });
      await saveOrShareExportFile({
        content: blob,
        fileName,
        mimeType: 'application/pdf',
      });
      try {
        await navigator.clipboard.writeText(listingText);
      } catch {
        // ignore
      }
      onToast?.('Downloaded Photo Brochure PDF & copied enquiry text for WhatsApp');
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return;
      }
      onToast?.(
        err instanceof Error ? err.message : 'Unable to share right now',
        'error'
      );
    } finally {
      setIsBusyAction(null);
    }
  };

  const handleShareBrochurePdf = async () => {
    if (isBusyAction) return;
    setIsBusyAction('pdf');
    try {
      const { blob, fileName } = await generateEnquiryBrochurePdf({
        property,
        unit,
        unitsInProperty,
        photos: selectedPhotos,
        landlordProfile,
        prospectName,
        customNote,
      });
      const res = await saveOrShareExportFile({
        content: blob,
        fileName,
        mimeType: 'application/pdf',
      });
      onToast?.(
        res === 'shared'
          ? 'Shared Photo Brochure PDF'
          : `Downloaded ${fileName}`
      );
    } catch (err) {
      onToast?.(
        err instanceof Error ? err.message : 'Failed to generate brochure PDF',
        'error'
      );
    } finally {
      setIsBusyAction(null);
    }
  };

  const handleDownloadPhotos = async () => {
    if (selectedPhotos.length === 0 || isBusyAction) return;
    setIsBusyAction('download');
    try {
      for (let i = 0; i < selectedPhotos.length; i += 1) {
        const p = selectedPhotos[i];
        const link = document.createElement('a');
        link.href = p.dataUrl;
        link.download = p.fileName || `photo-${i + 1}.jpg`;
        link.rel = 'noopener';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        if (i < selectedPhotos.length - 1) {
          await new Promise((r) => setTimeout(r, 160));
        }
      }
      onToast?.(`Saved ${selectedPhotos.length} photo(s) to device`);
    } catch {
      onToast?.('Could not download photos', 'error');
    } finally {
      setIsBusyAction(null);
    }
  };

  const handleQuickUploadFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length === 0) return;

    setIsBusyAction('upload');
    try {
      if (unit && onQuickAddUnitPhotos) {
        const currentUnitPhotoCount = photos.filter(
          (p) => p.targetType === 'unit' && p.targetId === unit.id
        ).length;
        const allowed = Math.max(0, MAX_UNIT_PHOTOS - currentUnitPhotoCount);
        if (allowed <= 0) {
          onToast?.(`Maximum ${MAX_UNIT_PHOTOS} photos allowed per unit`, 'info');
          return;
        }
        await onQuickAddUnitPhotos(
          unit,
          files.slice(0, allowed).map((file, idx) => ({
            file,
            caption: `Photo ${currentUnitPhotoCount + idx + 1}`,
          }))
        );
      } else if (onQuickAddPropertyPhoto) {
        await onQuickAddPropertyPhoto(property, files[0]);
      }
    } catch {
      // Error toast already shown by parent
    } finally {
      setIsBusyAction(null);
    }
  };

  const unitPhotoCount = unit
    ? photos.filter((p) => p.targetType === 'unit' && p.targetId === unit.id).length
    : 0;
  const canQuickAdd = unit
    ? Boolean(onQuickAddUnitPhotos) && unitPhotoCount < MAX_UNIT_PHOTOS
    : Boolean(onQuickAddPropertyPhoto);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/45 backdrop-blur-[2px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Send Photos to Tenant Enquiry"
    >
      <div
        className="flex max-h-[92dvh] w-full max-w-[430px] flex-col rounded-t-[20px] bg-white shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#E2E8F0] px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-[17px] font-bold text-[#0F172A] leading-6">
              Send Photos to Enquiry
            </h2>
            <p className="mt-0.5 text-[12px] text-[#475569] truncate">
              {unit
                ? `${unit.unitCode} · ${property.name} (${formatINR(unit.monthlyRent)}/mo)`
                : `${property.name} · ${property.locality}, ${property.city}`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close enquiry share sheet"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#F1F4F8] text-[#475569] hover:bg-[#E2E8F0] hover:text-[#0F172A]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* Photo Selector Section */}
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-[#0F172A]">
                Select Photos ({selectedPhotos.length}/{relevantPhotos.length})
              </span>
              {canQuickAdd && (
                <>
                  <input
                    ref={quickPhotoInputRef}
                    type="file"
                    accept="image/*"
                    multiple={Boolean(unit)}
                    onChange={handleQuickUploadFiles}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={isBusyAction === 'upload'}
                    onClick={() => quickPhotoInputRef.current?.click()}
                    className="inline-flex items-center gap-1 rounded-[7px] border border-[#BFDBFE] bg-[#EFF6FF] px-2.5 py-1 text-[11px] font-semibold text-[#1D4ED8] hover:bg-[#DBEAFE] disabled:opacity-50"
                  >
                    <ImagePlus className="h-3.5 w-3.5" />
                    <span>
                      {isBusyAction === 'upload'
                        ? 'Uploading...'
                        : unit
                          ? '+ Add Unit Photos'
                          : '+ Property Photo'}
                    </span>
                  </button>
                </>
              )}
            </div>

            {relevantPhotos.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-[12px] border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-4 py-6 text-center">
                <Camera className="h-7 w-7 text-[#94A3B8]" />
                <p className="mt-2 text-[13px] font-semibold text-[#0F172A]">
                  No photos uploaded yet
                </p>
                <p className="mt-0.5 text-[11.5px] text-[#64748B]">
                  Add a property cover photo or unit interior photos to attach with this tenant enquiry.
                </p>
                {canQuickAdd && (
                  <button
                    type="button"
                    disabled={isBusyAction === 'upload'}
                    onClick={() => quickPhotoInputRef.current?.click()}
                    className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-[8px] bg-[#1D4ED8] px-3.5 text-[12px] font-semibold text-white hover:bg-[#1E40AF]"
                  >
                    <ImagePlus className="h-3.5 w-3.5" />
                    <span>Upload Photos Now</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-2">
                {relevantPhotos.map((photo) => {
                  const isSelected = selectedPhotoIds.includes(photo.id);
                  return (
                    <button
                      key={photo.id}
                      type="button"
                      onClick={() => togglePhoto(photo.id)}
                      className={`group relative overflow-hidden rounded-[10px] border-2 text-left transition-all ${
                        isSelected
                          ? 'border-[#1D4ED8] ring-2 ring-[#1D4ED8]/20'
                          : 'border-[#E2E8F0] opacity-65'
                      }`}
                    >
                      <div className="aspect-[4/3] w-full bg-[#F1F5F9]">
                        <img
                          src={photo.dataUrl}
                          alt={photo.caption || 'Property photo'}
                          className="h-full w-full object-cover"
                        />
                      </div>
                      <span
                        className={`absolute top-1.5 right-1.5 flex h-5 w-5 items-center justify-center rounded-full border text-white ${
                          isSelected
                            ? 'border-[#1D4ED8] bg-[#1D4ED8]'
                            : 'border-white/90 bg-slate-900/45'
                        }`}
                      >
                        {isSelected && <Check className="h-3 w-3 stroke-[3]" />}
                      </span>
                      <div className="truncate bg-white px-1.5 py-1 text-[10px] font-semibold text-[#334155]">
                        {photo.caption ||
                          (photo.targetType === 'property' ? 'Exterior' : 'Unit')}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Prospective Tenant Details (Optional) */}
          <div className="space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label
                  htmlFor="enquiry-prospect-name"
                  className="mb-1 block text-[12px] font-semibold text-[#0F172A]"
                >
                  Prospect Name
                </label>
                <input
                  id="enquiry-prospect-name"
                  type="text"
                  value={prospectName}
                  onChange={(e) => setProspectName(e.target.value)}
                  placeholder="e.g. Rohan Sharma"
                  className="asset-input-field h-10 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[13px] text-[#0F172A]"
                />
              </div>
              <div>
                <label
                  htmlFor="enquiry-prospect-phone"
                  className="mb-1 block text-[12px] font-semibold text-[#0F172A]"
                >
                  WhatsApp Number <span className="font-normal text-[#64748B]">(+91)</span>
                </label>
                <div
                  className={`asset-input flex h-10 w-full items-center rounded-[8px] border bg-white ${
                    hasIncompletePhone ? 'border-[#D97706]' : 'border-[#E2E8F0]'
                  }`}
                >
                  <input
                    id="enquiry-prospect-phone"
                    type="tel"
                    inputMode="numeric"
                    autoComplete="tel-national"
                    maxLength={10}
                    pattern="[0-9]{10}"
                    value={prospectPhone}
                    onChange={(e) => {
                      const digits = e.target.value.replace(/\D/g, '').slice(0, 10);
                      setProspectPhone(digits);
                      if (contactPickerNotice) setContactPickerNotice(null);
                    }}
                    onPaste={(e) => {
                      const pasted = e.clipboardData?.getData('text') ?? '';
                      if (!pasted) return;
                      e.preventDefault();
                      const normalized = normalizeToIndianMobileDigits(pasted).slice(0, 10);
                      setProspectPhone(normalized);
                      if (contactPickerNotice) setContactPickerNotice(null);
                    }}
                    placeholder="10-digit mobile"
                    aria-invalid={hasIncompletePhone}
                    className="h-full min-w-0 flex-1 bg-transparent px-2.5 text-[13px] text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none tabular-nums"
                  />
                  <button
                    type="button"
                    disabled={isPickingContact}
                    onClick={async () => {
                      if (isPickingContact) return;
                      setIsPickingContact(true);
                      setContactPickerNotice(null);
                      try {
                        const res = await pickContactFromDevice();
                        if (res.status === 'selected') {
                          const applyPicked = (c: PickedPhoneContact) => {
                            setProspectPhone(c.phoneDigits.replace(/\D/g, '').slice(0, 10));
                            if (!prospectName.trim() && c.name) {
                              setProspectName(c.name);
                            }
                            setContactPickerNotice(null);
                            setShowVCardFallback(false);
                          };
                          applyPicked(res.contact);
                        } else if (res.status === 'unsupported') {
                          setContactPickerNotice(res.reason);
                          setShowVCardFallback(true);
                        } else if (res.status === 'error') {
                          setContactPickerNotice(res.message);
                          setShowVCardFallback(false);
                        }
                      } finally {
                        setIsPickingContact(false);
                      }
                    }}
                    title="Pick from phone contacts"
                    aria-label="Pick WhatsApp number from phone contacts"
                    className="inline-flex h-full shrink-0 items-center gap-1 rounded-r-[7px] border-l border-[#E2E8F0] bg-[#F8F9FB] px-2.5 text-[11.5px] font-semibold text-[#1D4ED8] hover:bg-[#EFF6FF] active:bg-[#DBEAFE] transition-colors disabled:opacity-60 cursor-pointer"
                  >
                    <BookUser className="h-3.5 w-3.5 shrink-0" />
                    <span>Contacts</span>
                  </button>
                </div>
                {hasIncompletePhone && (
                  <p className="mt-1 text-[11px] font-medium text-[#B45309] tabular-nums">
                    Enter 10 digits ({normalizedPhoneDigits.length}/10)
                  </p>
                )}
              </div>
            </div>

            {contactPickerNotice && (
              <div className="rounded-[10px] border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-2 text-[11.5px] leading-4 text-[#1E3A8A]">
                <div className="flex items-start justify-between gap-2">
                  <span>{contactPickerNotice}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setContactPickerNotice(null);
                      setShowVCardFallback(false);
                    }}
                    aria-label="Dismiss contact picker notice"
                    className="rounded p-0.5 text-[#1D4ED8] hover:bg-[#DBEAFE] shrink-0"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                {showVCardFallback && (
                  <div className="mt-2">
                    <button
                      type="button"
                      onClick={() => vcardInputRef.current?.click()}
                      className="inline-flex h-8 items-center gap-1.5 rounded-[7px] border border-[#93C5FD] bg-white px-2.5 text-[11.5px] font-semibold text-[#1D4ED8] hover:bg-[#F8FAFC] cursor-pointer"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      <span>Import Contact (.vcf)</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            <input
              ref={vcardInputRef}
              type="file"
              accept=".vcf,text/vcard,text/x-vcard"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                try {
                  const text = await file.text();
                  const parsed = parseVCardContact(text);
                  if (!parsed) {
                    setContactPickerNotice('No valid phone number was found in that .vcf contact card.');
                    return;
                  }
                  setProspectPhone(parsed.phoneDigits.replace(/\D/g, '').slice(0, 10));
                  if (!prospectName.trim() && parsed.name) {
                    setProspectName(parsed.name);
                  }
                  setContactPickerNotice(null);
                  setShowVCardFallback(false);
                } catch {
                  setContactPickerNotice('Unable to read the selected .vcf contact file.');
                }
              }}
              className="hidden"
            />
          </div>

          {/* Custom Note */}
          <div>
            <label
              htmlFor="enquiry-custom-note"
              className="mb-1 block text-[12px] font-semibold text-[#0F172A]"
            >
              Visit / Availability Note (Optional)
            </label>
            <input
              id="enquiry-custom-note"
              type="text"
              value={customNote}
              onChange={(e) => setCustomNote(e.target.value)}
              placeholder="e.g. Available for site visit this weekend 11 AM – 6 PM"
              className="asset-input-field h-10 w-full rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[13px] text-[#0F172A]"
            />
          </div>

          {/* Message Preview */}
          <div className="rounded-[12px] border border-[#E2E8F0] bg-[#F8FAFC] p-3">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">
                Enquiry Message Preview
              </span>
              <button
                type="button"
                onClick={handleCopyText}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#1D4ED8] hover:underline"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-[#059669]" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copied ? 'Copied' : 'Copy Text'}</span>
              </button>
            </div>
            <pre className="whitespace-pre-wrap font-sans text-[12px] leading-relaxed text-[#334155]">
              {listingText}
            </pre>
          </div>
        </div>

        {/* Footer Actions */}
        <div
          className="border-t border-[#E2E8F0] bg-white px-5 py-3.5 space-y-2"
          style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 14px)' }}
        >
          <button
            type="button"
            disabled={isBusyAction !== null}
            onClick={handleNativeShareWithPhotos}
            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-[8px] bg-[#1D4ED8] px-4 text-[13px] font-semibold text-white hover:bg-[#1E40AF] disabled:opacity-60 transition-colors"
          >
            <Share2 className="h-4 w-4" />
            <span>
              {isBusyAction === 'share'
                ? 'Preparing Photos...'
                : selectedPhotos.length > 0
                  ? `Share ${selectedPhotos.length} ${selectedPhotos.length === 1 ? 'Photo' : 'Photos'} & Listing`
                  : 'Share Rental Listing'}
            </span>
          </button>

          <div className="grid grid-cols-2 gap-2">
            <a
              href={waUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-10 items-center justify-center gap-1.5 rounded-[8px] bg-[#059669] px-3 text-[12px] font-semibold text-white hover:bg-[#047857] transition-colors"
            >
              <MessageSquare className="h-3.5 w-3.5" />
              <span>WhatsApp Text</span>
            </a>
            <button
              type="button"
              disabled={isBusyAction !== null}
              onClick={handleShareBrochurePdf}
              className="inline-flex h-10 items-center justify-center gap-1.5 rounded-[8px] border border-[#E2E8F0] bg-white px-3 text-[12px] font-semibold text-[#0F172A] hover:bg-[#F8F9FB] disabled:opacity-60 transition-colors"
            >
              <FileText className="h-3.5 w-3.5 text-[#1D4ED8]" />
              <span>{isBusyAction === 'pdf' ? 'Building PDF...' : 'Photo Brochure PDF'}</span>
            </button>
          </div>

          {selectedPhotos.length > 0 && (
            <button
              type="button"
              disabled={isBusyAction !== null}
              onClick={handleDownloadPhotos}
              className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-[8px] bg-[#F1F5F9] px-3 text-[12px] font-semibold text-[#334155] hover:bg-[#E2E8F0] disabled:opacity-60 transition-colors"
            >
              <Download className="h-3.5 w-3.5" />
              <span>
                {isBusyAction === 'download'
                  ? 'Saving Photos...'
                  : `Save ${selectedPhotos.length} Selected Photo(s) to Device`}
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
