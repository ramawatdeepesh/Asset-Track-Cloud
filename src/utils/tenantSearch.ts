import { Property, Tenant, Unit } from '../types/assetTrack';

function normalizeCompactAlnum(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function matchesPhoneQuery(
  rawPhone: string | undefined,
  rawQuery: string,
  queryDigits: string
): boolean {
  if (!rawPhone) return false;
  const phoneDigits = rawPhone.replace(/\D/g, '');
  if (!phoneDigits) return false;

  if (queryDigits.length >= 2) {
    const with91 = phoneDigits.length === 10 ? `91${phoneDigits}` : phoneDigits;
    const strippedQuery =
      queryDigits.length > 10 && queryDigits.startsWith('91')
        ? queryDigits.slice(2)
        : queryDigits.length === 11 && queryDigits.startsWith('0')
          ? queryDigits.slice(1)
          : queryDigits;

    if (
      phoneDigits.includes(queryDigits) ||
      with91.includes(queryDigits) ||
      (strippedQuery.length >= 2 && phoneDigits.includes(strippedQuery))
    ) {
      return true;
    }
  }

  return rawPhone.toLowerCase().includes(rawQuery);
}

/**
 * Filters active or former tenants by name, unit code (including hyphen-insensitive
 * matches such as "a101" -> "A-101"), phone number (supporting +91, spaces, hyphens,
 * leading 0, partial digits, and alternate contact numbers), PAN, or property/city.
 */
export function filterTenantsByQuery(params: {
  tenants: ReadonlyArray<Tenant>;
  query: string;
  unitMap: ReadonlyMap<string, Unit>;
  propertyMap: ReadonlyMap<string, Property>;
}): Tenant[] {
  const { tenants, query, unitMap, propertyMap } = params;
  const q = query.trim().toLowerCase();
  if (!q) return [...tenants];

  const qCompact = normalizeCompactAlnum(q);
  const qDigits = q.replace(/\D/g, '');

  return tenants.filter((tenant) => {
    const unit = unitMap.get(tenant.unitId);
    const prop = unit ? propertyMap.get(unit.propertyId) : undefined;

    // 1. Name match
    if (tenant.name.toLowerCase().includes(q)) return true;

    // 2. Unit code match (active unit & ex-tenant lastUnitCode, with hyphen-insensitive match)
    const unitCodes = [unit?.unitCode, tenant.lastUnitCode].filter(Boolean) as string[];
    for (const code of unitCodes) {
      if (code.toLowerCase().includes(q)) return true;
      if (qCompact.length >= 2 && normalizeCompactAlnum(code).includes(qCompact)) return true;
    }

    // 3. Phone match (primary phone & alternate/WhatsApp contactNumbers)
    if (matchesPhoneQuery(tenant.phone, q, qDigits)) return true;
    if (
      tenant.contactNumbers?.some((c) => matchesPhoneQuery(c.phoneE164, q, qDigits))
    ) {
      return true;
    }

    // 4. Helpful secondary matches (PAN, unit title, property name/city)
    if ((tenant.panNumber || '').toLowerCase().includes(q)) return true;
    if (unit?.title.toLowerCase().includes(q)) return true;
    if (prop?.name.toLowerCase().includes(q)) return true;
    if (prop?.city.toLowerCase().includes(q)) return true;
    if (tenant.lastPropertyName?.toLowerCase().includes(q)) return true;

    return false;
  });
}
