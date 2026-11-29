export interface PickedPhoneContact {
  phoneDigits: string;
  rawPhone: string;
  name?: string;
  email?: string;
}

export type ContactPickResult =
  | { status: 'selected'; contact: PickedPhoneContact }
  | { status: 'cancelled' }
  | { status: 'unsupported'; reason: string }
  | { status: 'error'; message: string };

interface NativeContactRecord {
  name?: string[];
  tel?: string[];
  email?: string[];
}

interface NavigatorContactsApi {
  select: (
    properties: string[],
    options?: { multiple?: boolean }
  ) => Promise<NativeContactRecord[]>;
  getProperties?: () => Promise<string[]>;
}

/**
 * Normalizes raw phonebook strings (e.g. "+91 98450-42190", "09845042190", "0091 98450 42190")
 * into a clean 10-digit Indian mobile number string when possible.
 */
export function normalizeToIndianMobileDigits(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 14 && digits.startsWith('0091')) {
    return digits.slice(4);
  }
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return digits.slice(1);
  }
  if (digits.length > 10) {
    return digits.slice(-10);
  }
  return digits;
}

function isLikelyIndianStdLandline(raw: string): boolean {
  const trimmed = String(raw || '').trim();
  // Matches Indian STD landline formats such as "080-23456789", "079 26543210", "(080) 23456789"
  return /^\(?0[1-9]\d{1,3}\)?[\s\-]/.test(trimmed);
}

function scorePhoneCandidate(raw: string, phoneDigits: string): number {
  const isMobile = /^[6-9]\d{9}$/.test(phoneDigits);
  if (!isMobile) return 1;

  const trimmed = raw.trim();
  const digitsOnly = trimmed.replace(/\D/g, '');
  if (isLikelyIndianStdLandline(trimmed)) {
    return 2;
  }
  // Explicit +91 / 0091 mobile or clean 10-digit mobile without trunk 0
  if (
    /^\+?91/.test(trimmed) ||
    digitsOnly.startsWith('0091') ||
    digitsOnly.length === 10
  ) {
    return 4;
  }
  // 0-prefixed mobile (e.g. 09845042190)
  return 3;
}

/**
 * Picks the strongest Indian mobile candidate (10 digits starting with 6–9) from a contact's
 * phone list, deprioritizing STD landlines (e.g. 080-...) and falling back to the first
 * non-empty phone entry if none match mobile format.
 */
export function selectBestPhoneNumber(
  candidates: string[]
): { phoneDigits: string; rawPhone: string } | null {
  const cleaned = candidates
    .map((raw) => {
      const rawPhone = String(raw || '').trim();
      const phoneDigits = normalizeToIndianMobileDigits(rawPhone);
      return {
        rawPhone,
        phoneDigits,
        score: scorePhoneCandidate(rawPhone, phoneDigits),
      };
    })
    .filter((item) => item.phoneDigits.length > 0);

  if (cleaned.length === 0) return null;

  let best = cleaned[0];
  for (let i = 1; i < cleaned.length; i += 1) {
    if (cleaned[i].score > best.score) {
      best = cleaned[i];
    }
  }
  return { phoneDigits: best.phoneDigits, rawPhone: best.rawPhone };
}

function getContactsApi(): NavigatorContactsApi | null {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as Navigator & { contacts?: NavigatorContactsApi };
  if (nav.contacts && typeof nav.contacts.select === 'function') {
    return nav.contacts;
  }
  return null;
}

export function isNativeContactPickerSupported(): boolean {
  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    return false;
  }
  return getContactsApi() !== null;
}

export async function pickContactFromDevice(): Promise<ContactPickResult> {
  const api = getContactsApi();
  if (!api || (typeof window !== 'undefined' && window.isSecureContext === false)) {
    return {
      status: 'unsupported',
      reason:
        'Direct phonebook picker works on Android Chrome (HTTPS). On iPhone or desktop, import a .vcf contact card or use keyboard AutoFill.',
    };
  }

  try {
    let propsToRequest = ['name', 'tel', 'email'];
    if (typeof api.getProperties === 'function') {
      const supported = await api.getProperties();
      if (!supported.includes('tel')) {
        return {
          status: 'unsupported',
          reason:
            'This browser does not allow selecting phone numbers from contacts. Import a .vcf contact card instead.',
        };
      }
      propsToRequest = propsToRequest.filter((p) => supported.includes(p));
    }

    const results = await api.select(propsToRequest, { multiple: false });
    if (!Array.isArray(results) || results.length === 0) {
      return { status: 'cancelled' };
    }

    const chosen = results[0];
    const tels = Array.isArray(chosen.tel) ? chosen.tel : [];
    const bestPhone = selectBestPhoneNumber(tels);
    if (!bestPhone) {
      return {
        status: 'error',
        message: 'The selected contact does not have a phone number saved.',
      };
    }

    const name = Array.isArray(chosen.name)
      ? chosen.name.find((n) => typeof n === 'string' && n.trim().length > 0)?.trim()
      : undefined;
    const email = Array.isArray(chosen.email)
      ? chosen.email.find((e) => typeof e === 'string' && e.trim().length > 0)?.trim()
      : undefined;

    return {
      status: 'selected',
      contact: {
        phoneDigits: bestPhone.phoneDigits,
        rawPhone: bestPhone.rawPhone,
        name,
        email,
      },
    };
  } catch (err) {
    const errName = err instanceof Error ? err.name : '';
    if (errName === 'AbortError') {
      return { status: 'cancelled' };
    }
    if (errName === 'SecurityError' || errName === 'InvalidStateError') {
      return {
        status: 'unsupported',
        reason:
          'Open Asset Track directly in your mobile browser (or installed app) for native phonebook access, or import a .vcf contact card below.',
      };
    }
    return {
      status: 'error',
      message: 'Could not read contact from device. You can type or paste the number directly.',
    };
  }
}

function unescapeVCardValue(val: string): string {
  return val
    .replace(/\\n/gi, ' ')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

/**
 * Parses a standard .vcf (vCard 2.1 / 3.0 / 4.0) text into a PickedPhoneContact
 * for iOS Safari / desktop fallback contact selection.
 */
export function parseVCardContact(vcfText: string): PickedPhoneContact | null {
  if (!vcfText || typeof vcfText !== 'string') return null;

  // Unfold RFC 6350 / 2426 folded lines (CRLF/LF followed by a single space or tab)
  const unfolded = vcfText.replace(/\r?\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);

  let fullName = '';
  let structuredName = '';
  let email = '';
  const tels: string[] = [];

  for (const rawLine of lines) {
    const colonIdx = rawLine.indexOf(':');
    if (colonIdx <= 0) continue;

    const header = rawLine.slice(0, colonIdx).toUpperCase();
    const rawVal = rawLine.slice(colonIdx + 1).trim();
    if (!rawVal) continue;

    const propKey = header.split(';')[0].replace(/^[^.]+\./, '');

    if (propKey === 'FN' && !fullName) {
      fullName = unescapeVCardValue(rawVal);
    } else if (propKey === 'N' && !structuredName) {
      const parts = rawVal.split(';').map((p) => unescapeVCardValue(p));
      const given = parts[1] || '';
      const family = parts[0] || '';
      const combined = `${given} ${family}`.trim();
      if (combined) structuredName = combined;
    } else if (propKey === 'TEL') {
      const cleanTel = rawVal.replace(/^tel:/i, '').trim();
      if (cleanTel) tels.push(cleanTel);
    } else if (propKey === 'EMAIL' && !email) {
      email = unescapeVCardValue(rawVal);
    }
  }

  const bestPhone = selectBestPhoneNumber(tels);
  if (!bestPhone) return null;

  const resolvedName = (fullName || structuredName).trim() || undefined;
  return {
    phoneDigits: bestPhone.phoneDigits,
    rawPhone: bestPhone.rawPhone,
    name: resolvedName,
    email: email || undefined,
  };
}
