import React, { useEffect, useState } from 'react';
import { formatIndianComma, formatIndianPhone, parseIndianNumber } from '../utils/formatters';
import { FieldError } from './StateViews';

interface IndianPhoneInputProps {
  id?: string;
  label: string;
  value: string; // raw 10 digits
  onChange: (digits: string) => void;
  placeholder?: string;
  required?: boolean;
  error?: string;
}

export const IndianPhoneInput: React.FC<IndianPhoneInputProps> = ({
  id = 'indian-phone',
  label,
  value,
  onChange,
  placeholder = '98450 42190',
  required,
  error,
}) => {
  const formatted = formatIndianPhone(value);
  const errorId = `${id}-error`;

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const digits = e.target.value.replace(/\D/g, '').slice(0, 10);
    onChange(digits);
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
          value={formatted}
          onChange={handleChange}
          placeholder={placeholder}
          required={required}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
          className="h-full w-full bg-transparent px-4 text-[15px] font-medium text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none tabular-nums"
        />
      </div>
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
