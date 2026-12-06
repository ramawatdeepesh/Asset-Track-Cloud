export type RentStatus = 'paid' | 'due_soon' | 'overdue' | 'vacant';

export type ObligationLifecycleStatus =
  | 'upcoming'
  | 'due'
  | 'partially_paid'
  | 'paid'
  | 'overdue';

export type PaymentMode =
  | 'UPI'
  | 'Bank Transfer'
  | 'Cash'
  | 'Other'
  | 'NEFT'
  | 'RTGS'
  | 'IMPS'
  | 'Cheque'
  | 'Pending';

export type NavTab = 'home' | 'properties' | 'tenants' | 'payments' | 'more';

export type CityFilter = 'All' | string;

export type GstRateOption = 0 | 5 | 12 | 18 | 28;

export type GstCalculationMode = 'exclusive' | 'inclusive';

export type GstFilterMode = 'all' | 'with_gst' | 'without_gst';

export interface LandlordProfile {
  name: string;
  upiId: string;
  /** Optional Landlord PAN for Section 10(13A) HRA Rent Receipts (required in India when annual rent > ₹1,00,000) */
  pan?: string;
  /** Optional 15-character Indian GSTIN for GST-registered commercial / residential landlords */
  gstin?: string;
  /** Optional Registered Business / Trade Name displayed on GST invoices */
  gstLegalName?: string;
  /** Optional default GST rate pre-selected when recording payments or bills (0 = Without GST) */
  defaultGstRate?: GstRateOption;
}

export interface CloudAttachmentDoc {
  id: string;
  fileName: string;
  mimeType: 'image/jpeg' | 'image/webp' | 'image/png' | 'application/pdf';
  dataUrl: string;
  createdAtIso?: string;
}

export interface Property {
  id: string;
  name: string;
  locality: string;
  city: string;
  address: string;
  /** Optional Google Maps location link (https://...) shareable via WhatsApp */
  googleMapsUrl?: string;
  imageUrl: string;
  photoId?: string;
  propertyType: 'Residential' | 'Commercial' | 'Mixed-Use';
  /** @deprecated Legacy field kept optional only for migration compatibility */
  estimatedValuation?: number;
}

export interface MediaPhoto {
  id: string;
  targetType: 'property' | 'unit';
  targetId: string;
  propertyId: string;
  caption: string;
  fileName: string;
  mimeType: 'image/jpeg' | 'image/webp' | 'image/png';
  dataUrl: string;
  createdAtIso?: string;
}

export interface TenantContactNumber {
  id: string;
  label: 'Primary' | 'WhatsApp' | 'Alternate' | 'Emergency';
  phoneE164: string; // e.g. +919845042190
  isPrimary?: boolean;
}

export interface MoveOutSettlement {
  moveOutDateIso: string; // YYYY-MM-DD
  securityDepositHeld: number;
  unpaidRentDeduction: number;
  utilityDeduction: number;
  damagePaintingDeduction: number;
  otherDeduction: number;
  totalDeductions: number;
  netRefundableAmount: number;
  balanceOwedByTenant: number;
  settlementMode: PaymentMode;
  settlementRef?: string;
  notes?: string;
  settledAtIso: string;
}

export interface LocalNotificationPreferences {
  enabled: boolean;
  rentDueAlerts: boolean;
  overdueAlerts: boolean;
  leaseExpiryAlerts: boolean;
  reminderHour: number; // 0..23, default 9
}

export interface Tenant {
  id: string;
  name: string;
  phone: string; // 10-digit Indian mobile number without +91
  contactNumbers?: TenantContactNumber[];
  email: string;
  panNumber: string;
  occupation: string;
  unitId: string;
  leaseStart: string; // YYYY-MM-DD
  leaseEnd: string;   // YYYY-MM-DD
  escalationPercent: number;
  /** Optional GST slab applied to this tenant's rent (0 = Without GST) */
  gstRate?: GstRateOption;
  /** Whether entered rent/payments for this tenant exclude GST (add on top) or include GST */
  gstMode?: GstCalculationMode;
  agreementDocId?: string;
  agreementFileName?: string;
  idProofDocId?: string;
  idProofFileName?: string;
  status?: 'active' | 'ex_tenant';
  vacatedAtIso?: string;
  lastUnitId?: string;
  lastUnitCode?: string;
  lastPropertyName?: string;
  settlement?: MoveOutSettlement;
  /** @deprecated Legacy field kept optional only for migration compatibility */
  kycStatus?: 'Verified' | 'Pending Police KYC';
}

export interface Unit {
  id: string;
  propertyId: string;
  unitCode: string;
  title: string;
  monthlyRent: number;
  monthlyMaintenance: number;
  utilityPending: number;
  meterNumber: string; // Electricity Meter Number
  securityDeposit: number;
  dueDayOfMonth: number; // Valid integer 1..31
  status: RentStatus;
  dueInDays?: number;
  overdueDays?: number;
  vacantDays?: number;
  lastPaidDate?: string;
  tenantId: string | null;
  activeLeaseId?: string;
  photoIds?: string[];
  /** @deprecated Legacy fields kept optional only for migration compatibility */
  configuration?: string;
  utilityProvider?: string;
}

export interface RentObligation {
  id: string;
  organisationId?: string;
  propertyId: string;
  unitId: string;
  leaseId: string;
  tenantId: string;
  billingCycle: string; // YYYY-MM
  dueDate: string; // YYYY-MM-DD
  amountDue: number; // INR (excludes security deposit)
  amountReceived: number; // INR
  balance: number; // INR (>= 0)
  overpaymentCredit: number; // INR (>= 0)
  obligationStatus: ObligationLifecycleStatus;
  uiStatus: RentStatus;
  paymentCount: number;
  isProrated?: boolean;
}

export type VendorCategoryOption =
  | 'Paint'
  | 'Electrical'
  | 'Electricity Bill'
  | 'Plumbing'
  | 'Society Maintenance'
  | 'Other';

export interface LedgerEntry {
  id: string;
  unitId: string;
  propertyId: string;
  tenantId?: string;
  tenantName: string;
  billingCycle: string; // e.g. "Nov 2026"
  billingCycleIso?: string; // e.g. "2026-11"
  date: string;         // YYYY-MM-DD
  entryType: 'Rent & Utility' | 'Advance Rent' | 'Utility Bill' | 'Maintenance Expense';
  vendorCategory?: string;
  vendorCategoryComments?: string;
  rentAmount: number;
  utilityAmount: number;
  totalAmount: number;
  /** True when GST was applied to this rent receipt or expense */
  gstApplicable?: boolean;
  /** GST rate slab in percent (0, 5, 12, 18, 28) */
  gstRate?: number;
  /** Signed GST tax amount in INR (positive for payments/expenses, negative for reversals) */
  gstAmount?: number;
  mode: PaymentMode;
  referenceId: string;
  status: RentStatus;
  notes?: string;
  entryKind?: 'payment' | 'expense' | 'reversal' | 'adjustment';
  receiptStatus?: 'posted' | 'reversed';
  verificationStatus?: 'manual_unverified' | 'verified_integration';
  submissionId?: string;
  receiptDocId?: string;
  receiptFileName?: string;
  recordedByName?: string;
  recordedAtIso?: string;
  reversesId?: string;
  obligationId?: string;
}

export interface ReminderLogEntry {
  id: string;
  unitId: string;
  tenantId: string;
  selectedPhoneE164: string;
  contactLabel: string;
  messagePreview: string;
  status: 'user_reported';
  reportedAtIso: string;
}

export interface MonthlyCashflow {
  month: string;
  monthIso?: string;
  collected: number;
  expected: number;
  expenses: number;
}

export type OrgRole =
  | 'owner'
  | 'admin'
  | 'property_manager'
  | 'accountant'
  | 'read_only';

export type PlatformRole = 'super_admin';

export type MembershipStatus = 'invited' | 'active' | 'suspended' | 'revoked';

export interface OrgMembershipSummary {
  organisationId: string;
  orgName: string;
  role: OrgRole;
  status: MembershipStatus;
}

export interface OrganisationMember {
  uid: string;
  organisationId: string;
  memberEmail?: string;
  memberName?: string;
  role: OrgRole;
  status: MembershipStatus;
  scopeType: 'all_properties' | 'assigned_properties';
  assignedPropertyIds: string[];
}

export interface ActivityAuditRecord {
  id: string;
  action: string;
  targetType: string;
  targetId: string;
  summary: string;
  actorUid: string;
  propertyId?: string;
  unitId?: string;
  createdAtIso: string;
}

export interface SupportAccessRecord {
  id: string;
  supportActorId: string;
  supportActorEmail?: string;
  approvedByUid: string;
  ticketRef: string;
  reasonCode: string;
  scope: 'read_only_financials' | 'read_only_full';
  status: 'active' | 'expired' | 'revoked';
  grantedAtIso: string;
  expiresAtIso: string;
}

export type HistoryEventType =
  | 'payment'
  | 'receipt'
  | 'reminder'
  | 'renewal'
  | 'expense'
  | 'lease'
  | 'unit'
  | 'sync';

export interface HistoryEvent {
  id: string;
  timestamp: string;
  type: HistoryEventType;
  title: string;
  description: string;
  unitId: string;
  propertyId: string;
  amount: number;
  referenceId: string;
}

