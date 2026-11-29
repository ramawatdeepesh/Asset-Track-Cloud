import React, { useEffect, useRef, useState } from 'react';
import { BookUser, Upload, X } from 'lucide-react';
import {
  parseVCardContact,
  pickContactFromDevice,
  type PickedPhoneContact,
} from '../utils/contactPicker';
import { formatIndianComma, formatIndianPhone, parseIndianNumber } from '../utils/formatters';
import { FieldError } from './StateViews';

interface IndianPhoneInputProps {
  id?: string;
  label: string;
  value: string; // raw 10 digits
  onChange: (digits: string) => void;
  onContactPicked?: (contact: PickedPhoneContact) => void;
  enableContactPicker?: boolean;
  placeholder?: string;
  required?: boolean;
  error?: string;
}

export const IndianPhoneInput: React.FC<IndianPhoneInputProps> = ({
  id = 'indian-phone',
  label,
  value,
  onChange,
  onContactPicked,
  enableContactPicker = true,
  placeholder = '98450 42190',
  required,
  error,
}) => {
  const formatted = formatIndianPhone(value);
  const errorId = `${id}-error`;
  const [isPickingContact, setIsPickingContact] = useState(false);
  const [pickerNotice, setPickerNotice] = useState<string | null>(null);
  const [showVCardFallback, setShowVCardFallback] = useState(false);
  const vcardInputRef = useRef<HTMLInputElement | null>(null);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const digits = e.target.value.replace(/\D/g, '').slice(0, 10);
    onChange(digits);
    if (pickerNotice) setPickerNotice(null);
  };

  const applyPickedContact = (contact: PickedPhoneContact) => {
    onChange(contact.phoneDigits);
    onContactPicked?.(contact);
    setPickerNotice(null);
    setShowVCardFallback(false);
  };

  const handlePickFromContacts = async () => {
    if (isPickingContact) return;
    setIsPickingContact(true);
    setPickerNotice(null);
    try {
      const result = await pickContactFromDevice();
      if (result.status === 'selected') {
        applyPickedContact(result.contact);
      } else if (result.status === 'unsupported') {
        setPickerNotice(result.reason);
        setShowVCardFallback(true);
      } else if (result.status === 'error') {
        setPickerNotice(result.message);
        setShowVCardFallback(false);
      }
    } finally {
      setIsPickingContact(false);
    }
  };

  const handleVCardFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseVCardContact(text);
      if (!parsed) {
        setPickerNotice('No valid phone number was found in that .vcf contact card.');
        return;
      }
      applyPickedContact(parsed);
    } catch {
      setPickerNotice('Unable to read the selected .vcf contact file.');
    }
  };

  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
        {label}
        {required && <span className="ml-0.5 text-[#DC2626]">*</span>}
      </label>
      <div
        className={`asset-input flex h-12 w-full items-center rounded-[8px] border bg-white transition-all ${
          error ? 'border-[#DC2626]' : 'border-[#E2E8F0]'
        }`}
      >
        <span className="flex h-full items-center border-r border-[#E2E8F0] bg-[#F8F9FB] px-3.5 text-[14px] font-semibold text-[#475569] rounded-l-[7px] tabular-nums select-none">
          +91
        </span>
        <input
          id={id}
          type="tel"
          inputMode="numeric"
          autoComplete="tel-national"
          value={formatted}
          onChange={handleChange}
          placeholder={placeholder}
          required={required}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          className="h-full min-w-0 flex-1 bg-transparent px-3.5 text-[15px] font-medium text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none tabular-nums"
        />
        {enableContactPicker && (
          <button
            type="button"
            disabled={isPickingContact}
            onClick={() => void handlePickFromContacts()}
            title="Pick from phone contacts"
            aria-label="Pick phone number from phone contacts"
            className="inline-flex h-full shrink-0 items-center gap-1.5 rounded-r-[7px] border-l border-[#E2E8F0] bg-[#F8F9FB] px-3 text-[12px] font-semibold text-[#1D4ED8] hover:bg-[#EFF6FF] active:bg-[#DBEAFE] transition-colors disabled:opacity-60 cursor-pointer"
          >
            <BookUser className="h-4 w-4 shrink-0" />
            <span>Contacts</span>
          </button>
        )}
      </div>

      {pickerNotice && (
        <div className="mt-2 rounded-[10px] border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-2 text-[11.5px] leading-4 text-[#1E3A8A]">
          <div className="flex items-start justify-between gap-2">
            <span>{pickerNotice}</span>
            <button
              type="button"
              onClick={() => {
                setPickerNotice(null);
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
        onChange={(e) => void handleVCardFileChange(e)}
        className="hidden"
      />

      <FieldError id={errorId} error={error} />
    </div>
  );
};

interface IndianCurrencyInputProps {
  id?: string;
  label: string;
  value: number;
  onChange: (amount: number) => void;
  placeholder?: string;
  required?: boolean;
  error?: string;
}

export const IndianCurrencyInput: React.FC<IndianCurrencyInputProps> = ({
  id = 'indian-currency',
  label,
  value,
  onChange,
  placeholder = '45,000',
  required,
  error,
}) => {
  const [display, setDisplay] = useState<string>(value > 0 ? formatIndianComma(value) : '');
  const errorId = `${id}-error`;

  useEffect(() => {
    setDisplay(value > 0 ? formatIndianComma(value) : '');
  }, [value]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value.replace(/[^0-9.]/g, '');
    setDisplay(raw);
    onChange(parseIndianNumber(raw));
  };

  const handleBlur = () => {
    if (!display) {
      onChange(0);
      return;
    }
    const num = parseIndianNumber(display);
    onChange(num);
    setDisplay(num > 0 ? formatIndianComma(num) : '');
  };

  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-[13px] font-semibold text-[#0F172A]">
        {label}
        {required && <span className="ml-0.5 text-[#DC2626]">*</span>}
      </label>
      <div
        className={`asset-input flex h-12 w-full items-center rounded-[8px] border bg-white transition-all ${
          error ? 'border-[#DC2626]' : 'border-[#E2E8F0]'
        }`}
      >
        <span className="pl-4 pr-2 text-[16px] font-medium text-[#64748B] select-none">₹</span>
        <input
          id={id}
          type="text"
          inputMode="decimal"
          value={display}
          onChange={handleChange}
          onBlur={handleBlur}
          placeholder={placeholder}
          required={required}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          className="h-full w-full bg-transparent pr-4 text-[15px] font-semibold text-[#0F172A] placeholder:text-[#94A3B8] placeholder:font-normal focus:outline-none tabular-nums"
        />
      </div>
      <FieldError id={errorId} error={error} />
    </div>
  );
};
