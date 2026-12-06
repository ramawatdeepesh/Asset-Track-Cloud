import { Property } from '../types/assetTrack';

const MAX_GOOGLE_MAPS_URL_LEN = 500;

/**
 * Normalizes and validates a user-supplied Google Maps location link.
 * Only permits safe https:// URLs (automatically upgrading http:// to https://)
 * within the 500-character Firestore schema limit. Returns '' for blank or invalid inputs.
 */
export function normalizeGoogleMapsUrl(raw: string | undefined | null): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';

  let candidate = trimmed;
  if (/^http:\/\//i.test(candidate)) {
    candidate = `https://${candidate.slice('http://'.length)}`;
  } else if (/^(maps\.app\.goo\.gl|goo\.gl\/maps|maps\.google\.|www\.google\.[a-z.]+\/maps|google\.[a-z.]+\/maps)/i.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:') return '';
    const href = parsed.toString();
    if (!href.startsWith('https://') || href.length > MAX_GOOGLE_MAPS_URL_LEN) {
      return '';
    }
    return href;
  } catch {
    return '';
  }
}

/**
 * Validates form input for an optional Google Maps link.
 * Blank input is valid (optional field); non-blank must normalize to a valid https:// URL.
 */
export function isValidOptionalGoogleMapsUrl(raw: string | undefined | null): boolean {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return true;
  return normalizeGoogleMapsUrl(trimmed).length > 0;
}

/**
 * Builds a clean, shareable Google Maps search URL from property address details.
 */
export function buildGoogleMapsSearchUrl(parts: {
  name?: string;
  address?: string;
  locality?: string;
  city?: string;
}): string {
  const query = [parts.name, parts.address, parts.locality, parts.city]
    .map((part) => String(part ?? '').trim())
    .filter(Boolean)
    .join(', ');

  if (!query) return 'https://maps.google.com/';
  const url = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
  return url.slice(0, MAX_GOOGLE_MAPS_URL_LEN);
}

/**
 * Returns a safe, normalized Google Maps link stored on a property (or '' if not set).
 */
export function getShareablePropertyMapUrl(
  property: Pick<Property, 'googleMapsUrl'> | null | undefined
): string {
  if (!property?.googleMapsUrl) return '';
  return normalizeGoogleMapsUrl(property.googleMapsUrl);
}
