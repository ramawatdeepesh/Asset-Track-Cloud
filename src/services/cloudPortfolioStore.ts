import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type WriteBatch,
} from 'firebase/firestore';
import {
  buildAdvanceRentSchedule,
  buildRentObligationFromLease,
  calculateProratedRentForMoveIn,
  diffDaysDateOnly,
  evaluateRentDueStatus,
  formatBillingCycleLabel,
  formatInternationalPhoneForWaMe,
  reconcileObligationWithPayments,
  resolveCycleDueDate,
  toDateOnlyInTimeZone,
  validateDueDayOfMonth,
} from '../domain/rentWorkflow';
import {
  ActivityAuditRecord,
  GstCalculationMode,
  GstRateOption,
  LandlordProfile,
  LedgerEntry,
  LocalNotificationPreferences,
  MediaPhoto,
  MoveOutSettlement,
  PaymentMode,
  Property,
  ReminderLogEntry,
  RentObligation,
  Tenant,
  TenantContactNumber,
  Unit,
} from '../types/assetTrack';
import {
  compressImageFileToDataUrl,
  MAX_UNIT_PHOTOS,
} from '../utils/imageCompression';
import {
  calculateGstBreakdown,
  formatGstinInput,
  normalizeGstCalculationMode,
  normalizeGstRate,
  splitTaxablePaymentComponents,
} from '../utils/gst';
import { normalizeGoogleMapsUrl } from '../utils/googleMaps';
import {
  AAD_BACKUP_V2,
  bytesToBase64,
  constantTimeEqualString,
  decryptBytesWithKey,
  deriveAesGcmKekFromSecret,
  encryptBytesWithKey,
  getRandomBytes,
  makeSecureRandomId,
  PBKDF2_BACKUP_ITERATIONS,
  sha256Base64,
} from './cryptoVault';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import type {
  EncryptedBackupFileV2,
  EncryptedBackupManifest,
  LocalReceiptDocument,
  LocalVaultSnapshot,
} from './localVaultStore';
import { inspectBackupFile } from './localVaultStore';
import { DEFAULT_NOTIFICATION_PREFERENCES } from './localNotifications';
import { hasIndexedDb, idbDelete, idbGet, idbGetAllKeys, idbPut, STORE_ENCRYPTED_DOCS } from './vaultDb';
import { getStoredUserConsent, type UserConsentRecord } from '../utils/userConsent';

export interface CloudPortfolioState {
  profile: LandlordProfile;
  properties: Property[];
  units: Unit[];
  tenants: Tenant[];
  exTenants: Tenant[];
  obligations: RentObligation[];
  ledger: LedgerEntry[];
  reminderLogs: ReminderLogEntry[];
  activityEvents: ActivityAuditRecord[];
  photos: MediaPhoto[];
  lastBackupAtIso?: string;
  workspaceCreatedAtIso?: string;
  notificationPreferences: LocalNotificationPreferences;
}

const ALLOWED_DOC_MIMES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
]);
const MAX_DOC_BYTES = 15 * 1024 * 1024;
const CLOUD_DOC_KEY_PREFIX = 'cloud_doc:';

function clampStr(val: string | undefined | null, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

function sanitizeId(raw: string | undefined | null, fallbackPrefix: string): string {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_\-]/g, '_')
    .slice(0, 128);
  return cleaned.length >= 1 ? cleaned : makeSecureRandomId(fallbackPrefix);
}

function clampNum(val: number | undefined | null, min: number, max: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function billingCycleFromIso(dateIso: string): string {
  if (/^\d{4}-\d{2}/.test(dateIso)) return dateIso.slice(0, 7);
  return toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata').slice(0, 7);
}

function normalizeDateIso(raw: string | undefined | null): string {
  if (raw && /^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  return toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
}

function normalizeCycleIso(raw: string | undefined | null): string {
  if (raw && /^\d{4}-\d{2}$/.test(raw)) return raw;
  return toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata').slice(0, 7);
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out as T;
}

function timestampToIso(ts: unknown): string | undefined {
  if (!ts) return undefined;
  if (typeof ts === 'string') return ts;
  if (typeof ts === 'object' && ts !== null && 'toDate' in ts && typeof (ts as { toDate: () => Date }).toDate === 'function') {
    return (ts as { toDate: () => Date }).toDate().toISOString();
  }
  return undefined;
}

function recomputeUnitStatuses(params: {
  units: Unit[];
  tenants: Tenant[];
  obligations: RentObligation[];
  ledger: LedgerEntry[];
}): Unit[] {
  const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
  const currentCycle = todayIso.slice(0, 7);
  const tenantsById = new Map(params.tenants.map((t) => [t.id, t]));

  return params.units.map((u) => {
    const unitObs = params.obligations.filter((o) => o.unitId === u.id);
    const activeOb =
      unitObs.find((o) => o.billingCycle === currentCycle) ??
      unitObs.find((o) => o.balance > 0) ??
      null;

    if (!u.tenantId) {
      return {
        ...u,
        status: 'vacant',
        dueInDays: undefined,
        overdueDays: undefined,
      };
    }

    const tenant = tenantsById.get(u.tenantId);
    const proratedFallbackRent = calculateProratedRentForMoveIn({
      monthlyRentRupees: u.monthlyRent,
      billingCycle: currentCycle,
      leaseStartIso: tenant?.leaseStart,
    }).effectiveRentRupees;

    const totalExpected =
      activeOb?.amountDue ?? proratedFallbackRent + u.monthlyMaintenance + u.utilityPending;
    const totalPaid = activeOb?.amountReceived ?? 0;
    const dueDateIso =
      activeOb?.dueDate ?? resolveCycleDueDate(currentCycle, u.dueDayOfMonth || 5);

    const evalRes = evaluateRentDueStatus({
      dueDateIso,
      referenceDateIso: todayIso,
      principalPaise: Math.round(totalExpected * 100),
      receivedPaise: Math.round(totalPaid * 100),
    });

    const daysUntilDue = diffDaysDateOnly(dueDateIso, todayIso);
    const overdueDays =
      evalRes.uiStatus === 'overdue'
        ? Math.max(1, diffDaysDateOnly(todayIso, dueDateIso))
        : undefined;
    const dueInDays = evalRes.uiStatus === 'due_soon' ? Math.max(0, daysUntilDue) : undefined;

    const unitPayments = params.ledger
      .filter(
        (l) =>
          l.unitId === u.id &&
          l.entryKind === 'payment' &&
          l.receiptStatus !== 'reversed' &&
          l.totalAmount > 0
      )
      .sort((a, b) => b.date.localeCompare(a.date));

    return {
      ...u,
      status: evalRes.uiStatus,
      dueInDays,
      overdueDays,
      vacantDays: undefined,
      lastPaidDate: unitPayments[0]?.date ?? u.lastPaidDate,
      activeLeaseId: u.activeLeaseId || (tenant ? `lease_${u.id}_${tenant.id}` : undefined),
    };
  });
}

function buildActivityPayload(
  uid: string,
  action: string,
  targetType: string,
  targetId: string,
  summary: string,
  propertyId?: string,
  unitId?: string
): { id: string; data: Record<string, unknown> } {
  const id = makeSecureRandomId('evt');
  const data = stripUndefined({
    id,
    ownerId: uid,
    action: clampStr(action, 80) || 'event',
    targetType: clampStr(targetType, 40) || 'workspace',
    targetId: clampStr(targetId, 128) || uid,
    summary: clampStr(summary, 400) || action,
    actorUid: uid,
    propertyId: propertyId ? clampStr(propertyId, 128) : undefined,
    unitId: unitId ? clampStr(unitId, 128) : undefined,
    createdAtIso: new Date().toISOString(),
    createdAt: serverTimestamp(),
  });
  return { id, data };
}

function queueActivity(
  batch: WriteBatch,
  uid: string,
  action: string,
  targetType: string,
  targetId: string,
  summary: string,
  propertyId?: string,
  unitId?: string
): void {
  const { id, data } = buildActivityPayload(
    uid,
    action,
    targetType,
    targetId,
    summary,
    propertyId,
    unitId
  );
  batch.set(doc(db, 'users', uid, 'activity', id), data);
}

async function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read attachment file.'));
    reader.readAsDataURL(file);
  });
}

const MAX_CLOUD_ATTACHMENT_DATA_URL_LEN = 430_000;

async function storeCloudAttachmentLocally(
  uid: string,
  file: File,
  prefix: string,
  label: string
): Promise<LocalReceiptDocument> {
  if (file.type && !ALLOWED_DOC_MIMES.has(file.type)) {
    throw new Error(`${label} must be a PDF, JPEG, PNG, or WEBP file.`);
  }
  if (file.size <= 0 || file.size > MAX_DOC_BYTES) {
    throw new Error(`${label} exceeds 15 MB limit.`);
  }

  let dataUrl: string;
  let mimeType = file.type || 'application/pdf';
  let fileName = clampStr(file.name, 200) || `${prefix}.pdf`;

  if (file.type && file.type.startsWith('image/')) {
    try {
      const compressed = await compressImageFileToDataUrl(file);
      dataUrl = compressed.dataUrl;
      mimeType = compressed.mimeType;
      fileName = clampStr(compressed.fileName || file.name, 200) || `${prefix}.jpg`;
    } catch {
      dataUrl = await readFileAsDataUrl(file);
    }
  } else {
    dataUrl = await readFileAsDataUrl(file);
  }

  const docId = makeSecureRandomId(prefix);
  const createdAtIso = new Date().toISOString();
  const record: LocalReceiptDocument = {
    docId,
    fileName,
    mimeType,
    byteSize: dataUrl.length,
    dataUrl,
    createdAtIso,
  };

  if (hasIndexedDb()) {
    await idbPut(STORE_ENCRYPTED_DOCS, `${CLOUD_DOC_KEY_PREFIX}${uid}:${docId}`, record).catch(
      () => {}
    );
  }

  // Sync compressed images and PDFs within Firestore doc limits to Cloud so every device can preview them
  if (
    dataUrl.length >= 24 &&
    dataUrl.length <= MAX_CLOUD_ATTACHMENT_DATA_URL_LEN &&
    ALLOWED_DOC_MIMES.has(mimeType)
  ) {
    try {
      await setDoc(doc(db, 'users', uid, 'attachments', docId), {
        id: docId,
        ownerId: uid,
        fileName,
        mimeType,
        dataUrl,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Keep local IndexedDB copy if offline or cloud attachment write fails
    }
  }

  return record;
}

export async function getCloudAttachmentDoc(
  uid: string,
  docId: string
): Promise<LocalReceiptDocument | null> {
  if (!docId) return null;
  if (hasIndexedDb()) {
    const found = await idbGet<LocalReceiptDocument>(
      STORE_ENCRYPTED_DOCS,
      `${CLOUD_DOC_KEY_PREFIX}${uid}:${docId}`
    ).catch(() => null);
    if (found) return found;
  }

  // Fallback to Cloud Firestore attachments subcollection for cross-device sync
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'attachments', docId));
    if (!snap.exists()) return null;
    const data = snap.data() as DocumentData;
    const dataUrl = typeof data.dataUrl === 'string' ? data.dataUrl : '';
    if (!dataUrl) return null;
    const rec: LocalReceiptDocument = {
      docId: String(data.id || snap.id),
      fileName: String(data.fileName || 'document'),
      mimeType: String(data.mimeType || 'application/pdf'),
      byteSize: dataUrl.length,
      dataUrl,
      createdAtIso: timestampToIso(data.createdAt) || new Date().toISOString(),
    };
    if (hasIndexedDb()) {
      await idbPut(STORE_ENCRYPTED_DOCS, `${CLOUD_DOC_KEY_PREFIX}${uid}:${docId}`, rec).catch(
        () => {}
      );
    }
    return rec;
  } catch {
    return null;
  }
}

async function loadAllCloudAttachmentsLocally(
  uid: string
): Promise<Record<string, LocalReceiptDocument>> {
  if (!hasIndexedDb()) return {};
  const prefix = `${CLOUD_DOC_KEY_PREFIX}${uid}:`;
  const keys = await idbGetAllKeys(STORE_ENCRYPTED_DOCS).catch(() => [] as string[]);
  const out: Record<string, LocalReceiptDocument> = {};
  for (const key of keys) {
    if (!key.startsWith(prefix)) continue;
    const rec = await idbGet<LocalReceiptDocument>(STORE_ENCRYPTED_DOCS, key).catch(() => null);
    if (rec?.docId) {
      out[rec.docId] = rec;
    }
  }
  return out;
}

async function clearCloudAttachmentsLocally(uid: string): Promise<void> {
  if (!hasIndexedDb()) return;
  const prefix = `${CLOUD_DOC_KEY_PREFIX}${uid}:`;
  const keys = await idbGetAllKeys(STORE_ENCRYPTED_DOCS).catch(() => [] as string[]);
  for (const key of keys) {
    if (key.startsWith(prefix)) {
      await idbDelete(STORE_ENCRYPTED_DOCS, key).catch(() => {});
    }
  }
}

const inFlightEnsureWorkspace = new Map<string, Promise<void>>();

export async function ensureCloudWorkspace(
  user: User,
  consentOverride?: UserConsentRecord | null
): Promise<void> {
  const existing = inFlightEnsureWorkspace.get(user.uid);
  if (existing) {
    return existing;
  }

  const run = (async () => {
    const path = `users/${user.uid}`;
    const ref = doc(db, 'users', user.uid);
    const consent = consentOverride ?? getStoredUserConsent();
    try {
      const snap = await getDoc(ref);
      if (!snap.exists()) {
        const defaultName =
          clampStr(user.displayName ? `${user.displayName}'s Portfolio` : 'My Rental Portfolio', 140) ||
          'My Rental Portfolio';
        await setDoc(
          ref,
          stripUndefined({
            ownerId: user.uid,
            name: defaultName,
            upiId: '',
            email: clampStr(user.email, 160),
            consentVersion: consent ? clampStr(consent.version, 40) : undefined,
            consentAcceptedAtIso: consent ? clampStr(consent.acceptedAtIso, 64) : undefined,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
      } else if (consent) {
        const existingData = snap.data() as DocumentData;
        if (existingData.consentVersion !== consent.version) {
          await updateDoc(ref, {
            consentVersion: clampStr(consent.version, 40),
            consentAcceptedAtIso: clampStr(consent.acceptedAtIso, 64),
            updatedAt: serverTimestamp(),
          });
        }
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  })().finally(() => {
    if (inFlightEnsureWorkspace.get(user.uid) === run) {
      inFlightEnsureWorkspace.delete(user.uid);
    }
  });

  inFlightEnsureWorkspace.set(user.uid, run);
  return run;
}

export function subscribeCloudPortfolio(
  uid: string,
  onUpdate: (state: CloudPortfolioState) => void,
  onError?: (err: Error) => void
): () => void {
  let active = true;

  let profile: LandlordProfile = { name: 'My Rental Portfolio', upiId: '' };
  let lastBackupAtIso: string | undefined;
  let workspaceCreatedAtIso: string | undefined;
  let notificationPreferences: LocalNotificationPreferences = DEFAULT_NOTIFICATION_PREFERENCES;
  let properties: Property[] = [];
  let rawUnits: Unit[] = [];
  let allTenants: Tenant[] = [];
  let obligations: RentObligation[] = [];
  let ledger: LedgerEntry[] = [];
  let reminderLogs: ReminderLogEntry[] = [];
  let activityEvents: ActivityAuditRecord[] = [];
  let photos: MediaPhoto[] = [];

  const emit = () => {
    if (!active) return;
    const activeTenants = allTenants.filter((t) => t.status !== 'ex_tenant');
    const exTenants = allTenants
      .filter((t) => t.status === 'ex_tenant')
      .sort((a, b) => (b.vacatedAtIso || '').localeCompare(a.vacatedAtIso || ''));

    const computedUnits = recomputeUnitStatuses({
      units: rawUnits,
      tenants: activeTenants,
      obligations,
      ledger,
    });

    onUpdate({
      profile,
      properties,
      units: computedUnits,
      tenants: activeTenants,
      exTenants,
      obligations,
      ledger,
      reminderLogs,
      activityEvents,
      photos,
      lastBackupAtIso,
      workspaceCreatedAtIso,
      notificationPreferences,
    });
  };

  const handleListenerError = (op: OperationType, path: string) => (error: unknown) => {
    try {
      handleFirestoreError(error, op, path);
    } catch (wrapped) {
      if (active && onError) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    }
  };

  const unsubs: Array<() => void> = [];

  unsubs.push(
    onSnapshot(
      doc(db, 'users', uid),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data() as DocumentData;
          profile = {
            name: typeof data.name === 'string' && data.name ? data.name : 'My Rental Portfolio',
            upiId: typeof data.upiId === 'string' ? data.upiId : '',
            pan: typeof data.pan === 'string' && data.pan.trim() ? data.pan.trim().toUpperCase() : undefined,
            gstin:
              typeof data.gstin === 'string' && data.gstin.trim()
                ? formatGstinInput(data.gstin)
                : undefined,
            gstLegalName:
              typeof data.gstLegalName === 'string' && data.gstLegalName.trim()
                ? data.gstLegalName.trim()
                : undefined,
            defaultGstRate:
              typeof data.defaultGstRate === 'number'
                ? normalizeGstRate(data.defaultGstRate)
                : undefined,
          };
          lastBackupAtIso = typeof data.lastBackupAtIso === 'string' ? data.lastBackupAtIso : undefined;
          workspaceCreatedAtIso = timestampToIso(data.createdAt);
          if (data.notificationPreferences && typeof data.notificationPreferences === 'object') {
            notificationPreferences = {
              ...DEFAULT_NOTIFICATION_PREFERENCES,
              ...data.notificationPreferences,
            };
          }
          emit();
        }
      },
      handleListenerError(OperationType.GET, `users/${uid}`)
    )
  );

  const ownedQuery = (subcollection: string) =>
    query(collection(db, 'users', uid, subcollection), where('ownerId', '==', uid));

  unsubs.push(
    onSnapshot(
      ownedQuery('properties'),
      (snap) => {
        properties = snap.docs
          .map((d) => {
            const data = d.data() as DocumentData;
            return {
              id: String(data.id || d.id),
              name: String(data.name || ''),
              locality: String(data.locality || ''),
              city: String(data.city || ''),
              address: String(data.address || ''),
              googleMapsUrl:
                typeof data.googleMapsUrl === 'string' && data.googleMapsUrl
                  ? normalizeGoogleMapsUrl(data.googleMapsUrl) || undefined
                  : undefined,
              imageUrl: String(data.imageUrl || ''),
              photoId: typeof data.photoId === 'string' && data.photoId ? data.photoId : undefined,
              propertyType: (data.propertyType || 'Residential') as Property['propertyType'],
              _sort: timestampToIso(data.createdAt) || '',
            };
          })
          .sort((a, b) => b._sort.localeCompare(a._sort))
          .map(({ _sort: _ignored, ...prop }) => prop);
        emit();
      },
      handleListenerError(OperationType.LIST, `users/${uid}/properties`)
    )
  );

  unsubs.push(
    onSnapshot(
      ownedQuery('units'),
      (snap) => {
        rawUnits = snap.docs
          .map((d) => {
            const data = d.data() as DocumentData;
            return {
              id: String(data.id || d.id),
              propertyId: String(data.propertyId || ''),
              unitCode: String(data.unitCode || ''),
              title: String(data.title || ''),
              monthlyRent: Number(data.monthlyRent || 0),
              monthlyMaintenance: Number(data.monthlyMaintenance || 0),
              utilityPending: Number(data.utilityPending || 0),
              meterNumber: String(data.meterNumber || ''),
              securityDeposit: Number(data.securityDeposit || 0),
              dueDayOfMonth: Number(data.dueDayOfMonth || 5),
              status: (data.status || 'vacant') as Unit['status'],
              tenantId: typeof data.tenantId === 'string' && data.tenantId ? data.tenantId : null,
              activeLeaseId: typeof data.activeLeaseId === 'string' ? data.activeLeaseId : undefined,
              lastPaidDate: typeof data.lastPaidDate === 'string' ? data.lastPaidDate : undefined,
              vacantDays: typeof data.vacantDays === 'number' ? data.vacantDays : undefined,
              dueInDays: typeof data.dueInDays === 'number' ? data.dueInDays : undefined,
              overdueDays: typeof data.overdueDays === 'number' ? data.overdueDays : undefined,
              photoIds: Array.isArray(data.photoIds)
                ? (data.photoIds as unknown[]).filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, MAX_UNIT_PHOTOS)
                : undefined,
              _sort: timestampToIso(data.createdAt) || '',
            };
          })
          .sort((a, b) => b._sort.localeCompare(a._sort))
          .map(({ _sort: _ignored, ...unit }) => unit);
        emit();
      },
      handleListenerError(OperationType.LIST, `users/${uid}/units`)
    )
  );

  unsubs.push(
    onSnapshot(
      ownedQuery('tenants'),
      (snap) => {
        allTenants = snap.docs
          .map((d) => {
            const data = d.data() as DocumentData;
            return {
              id: String(data.id || d.id),
              name: String(data.name || ''),
              phone: String(data.phone || ''),
              contactNumbers: Array.isArray(data.contactNumbers)
                ? (data.contactNumbers as TenantContactNumber[])
                : undefined,
              email: String(data.email || ''),
              panNumber: String(data.panNumber || ''),
              occupation: String(data.occupation || ''),
              unitId: String(data.unitId || ''),
              leaseStart: String(data.leaseStart || ''),
              leaseEnd: String(data.leaseEnd || ''),
              escalationPercent: Number(data.escalationPercent || 0),
              gstRate:
                data.gstRate !== undefined ? normalizeGstRate(data.gstRate) : undefined,
              gstMode:
                data.gstMode !== undefined
                  ? normalizeGstCalculationMode(data.gstMode)
                  : undefined,
              status: (data.status === 'ex_tenant' ? 'ex_tenant' : 'active') as Tenant['status'],
              agreementDocId: typeof data.agreementDocId === 'string' ? data.agreementDocId : undefined,
              agreementFileName:
                typeof data.agreementFileName === 'string' ? data.agreementFileName : undefined,
              idProofDocId: typeof data.idProofDocId === 'string' ? data.idProofDocId : undefined,
              idProofFileName:
                typeof data.idProofFileName === 'string' ? data.idProofFileName : undefined,
              vacatedAtIso: typeof data.vacatedAtIso === 'string' ? data.vacatedAtIso : undefined,
              lastUnitId: typeof data.lastUnitId === 'string' ? data.lastUnitId : undefined,
              lastUnitCode: typeof data.lastUnitCode === 'string' ? data.lastUnitCode : undefined,
              lastPropertyName:
                typeof data.lastPropertyName === 'string' ? data.lastPropertyName : undefined,
              settlement: data.settlement as MoveOutSettlement | undefined,
              _sort: timestampToIso(data.createdAt) || '',
            };
          })
          .sort((a, b) => b._sort.localeCompare(a._sort))
          .map(({ _sort: _ignored, ...ten }) => ten);
        emit();
      },
      handleListenerError(OperationType.LIST, `users/${uid}/tenants`)
    )
  );

  unsubs.push(
    onSnapshot(
      ownedQuery('obligations'),
      (snap) => {
        obligations = snap.docs
          .map((d) => {
            const data = d.data() as DocumentData;
            return {
              id: String(data.id || d.id),
              propertyId: String(data.propertyId || ''),
              unitId: String(data.unitId || ''),
              leaseId: String(data.leaseId || ''),
              tenantId: String(data.tenantId || ''),
              billingCycle: String(data.billingCycle || ''),
              dueDate: String(data.dueDate || ''),
              amountDue: Number(data.amountDue || 0),
              amountReceived: Number(data.amountReceived || 0),
              balance: Number(data.balance || 0),
              overpaymentCredit: Number(data.overpaymentCredit || 0),
              obligationStatus: data.obligationStatus as RentObligation['obligationStatus'],
              uiStatus: data.uiStatus as RentObligation['uiStatus'],
              paymentCount: Number(data.paymentCount || 0),
              isProrated: typeof data.isProrated === 'boolean' ? data.isProrated : undefined,
            };
          })
          .sort((a, b) => b.billingCycle.localeCompare(a.billingCycle));
        emit();
      },
      handleListenerError(OperationType.LIST, `users/${uid}/obligations`)
    )
  );

  unsubs.push(
    onSnapshot(
      ownedQuery('ledger'),
      (snap) => {
        ledger = snap.docs
          .map((d) => {
            const data = d.data() as DocumentData;
            return {
              id: String(data.id || d.id),
              unitId: String(data.unitId || ''),
              propertyId: String(data.propertyId || ''),
              tenantId: typeof data.tenantId === 'string' && data.tenantId ? data.tenantId : undefined,
              tenantName: String(data.tenantName || ''),
              billingCycle: String(data.billingCycle || ''),
              billingCycleIso:
                typeof data.billingCycleIso === 'string' ? data.billingCycleIso : undefined,
              date: String(data.date || ''),
              entryType: data.entryType as LedgerEntry['entryType'],
              vendorCategory:
                typeof data.vendorCategory === 'string' ? data.vendorCategory : undefined,
              vendorCategoryComments:
                typeof data.vendorCategoryComments === 'string'
                  ? data.vendorCategoryComments
                  : undefined,
              rentAmount: Number(data.rentAmount || 0),
              utilityAmount: Number(data.utilityAmount || 0),
              totalAmount: Number(data.totalAmount || 0),
              gstApplicable:
                typeof data.gstApplicable === 'boolean' ? data.gstApplicable : undefined,
              gstRate: typeof data.gstRate === 'number' ? Number(data.gstRate) : undefined,
              gstAmount: typeof data.gstAmount === 'number' ? Number(data.gstAmount) : undefined,
              mode: data.mode as PaymentMode,
              referenceId: String(data.referenceId || ''),
              status: data.status as LedgerEntry['status'],
              notes: typeof data.notes === 'string' ? data.notes : undefined,
              entryKind: data.entryKind as LedgerEntry['entryKind'],
              receiptStatus: data.receiptStatus as LedgerEntry['receiptStatus'],
              verificationStatus: data.verificationStatus as LedgerEntry['verificationStatus'],
              submissionId: typeof data.submissionId === 'string' ? data.submissionId : undefined,
              receiptDocId: typeof data.receiptDocId === 'string' ? data.receiptDocId : undefined,
              receiptFileName:
                typeof data.receiptFileName === 'string' ? data.receiptFileName : undefined,
              recordedByName:
                typeof data.recordedByName === 'string' ? data.recordedByName : undefined,
              recordedAtIso:
                typeof data.recordedAtIso === 'string' ? data.recordedAtIso : undefined,
              reversesId: typeof data.reversesId === 'string' ? data.reversesId : undefined,
              obligationId: typeof data.obligationId === 'string' ? data.obligationId : undefined,
            };
          })
          .sort((a, b) => {
            const dCmp = b.date.localeCompare(a.date);
            if (dCmp !== 0) return dCmp;
            return (b.recordedAtIso || '').localeCompare(a.recordedAtIso || '');
          });
        emit();
      },
      handleListenerError(OperationType.LIST, `users/${uid}/ledger`)
    )
  );

  unsubs.push(
    onSnapshot(
      ownedQuery('reminders'),
      (snap) => {
        reminderLogs = snap.docs
          .map((d) => {
            const data = d.data() as DocumentData;
            return {
              id: String(data.id || d.id),
              unitId: String(data.unitId || ''),
              tenantId: String(data.tenantId || ''),
              selectedPhoneE164: String(data.selectedPhoneE164 || ''),
              contactLabel: String(data.contactLabel || ''),
              messagePreview: String(data.messagePreview || ''),
              status: 'user_reported' as const,
              reportedAtIso: String(data.reportedAtIso || ''),
            };
          })
          .sort((a, b) => b.reportedAtIso.localeCompare(a.reportedAtIso));
        emit();
      },
      handleListenerError(OperationType.LIST, `users/${uid}/reminders`)
    )
  );

  unsubs.push(
    onSnapshot(
      ownedQuery('activity'),
      (snap) => {
        activityEvents = snap.docs
          .map((d) => {
            const data = d.data() as DocumentData;
            return {
              id: String(data.id || d.id),
              action: String(data.action || ''),
              targetType: String(data.targetType || ''),
              targetId: String(data.targetId || ''),
              summary: String(data.summary || ''),
              actorUid: String(data.actorUid || uid),
              propertyId: typeof data.propertyId === 'string' ? data.propertyId : undefined,
              unitId: typeof data.unitId === 'string' ? data.unitId : undefined,
              createdAtIso: String(data.createdAtIso || ''),
            };
          })
          .sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso))
          .slice(0, 200);
        emit();
      },
      handleListenerError(OperationType.LIST, `users/${uid}/activity`)
    )
  );

  unsubs.push(
    onSnapshot(
      ownedQuery('photos'),
      (snap) => {
        photos = snap.docs
          .map((d) => {
            const data = d.data() as DocumentData;
            const createdAtIso = timestampToIso(data.createdAt) || '';
            return {
              id: String(data.id || d.id),
              targetType: (data.targetType === 'property' ? 'property' : 'unit') as MediaPhoto['targetType'],
              targetId: String(data.targetId || ''),
              propertyId: String(data.propertyId || ''),
              caption: String(data.caption || ''),
              fileName: String(data.fileName || 'photo.jpg'),
              mimeType: (
                data.mimeType === 'image/png' || data.mimeType === 'image/webp'
                  ? data.mimeType
                  : 'image/jpeg'
              ) as MediaPhoto['mimeType'],
              dataUrl: String(data.dataUrl || ''),
              createdAtIso,
            };
          })
          .sort((a, b) => (a.createdAtIso || '').localeCompare(b.createdAtIso || ''));
        emit();
      },
      handleListenerError(OperationType.LIST, `users/${uid}/photos`)
    )
  );

  return () => {
    active = false;
    unsubs.forEach((u) => u());
  };
}

export async function updateCloudProfile(
  uid: string,
  profile: LandlordProfile,
  userEmail?: string | null
): Promise<void> {
  const path = `users/${uid}`;
  try {
    const cleanPan = clampStr((profile.pan ?? '').toUpperCase(), 24);
    const cleanGstin = clampStr(formatGstinInput(profile.gstin ?? ''), 20);
    const cleanGstLegalName = clampStr(profile.gstLegalName ?? '', 140);
    const cleanDefaultGstRate = normalizeGstRate(profile.defaultGstRate ?? 0);
    const batch = writeBatch(db);
    batch.update(doc(db, 'users', uid), {
      name: clampStr(profile.name, 140) || 'My Rental Portfolio',
      upiId: clampStr(profile.upiId, 120),
      pan: cleanPan,
      gstin: cleanGstin,
      gstLegalName: cleanGstLegalName,
      defaultGstRate: cleanDefaultGstRate,
      email: clampStr(userEmail ?? '', 160),
      updatedAt: serverTimestamp(),
    });
    queueActivity(
      batch,
      uid,
      'profile.updated',
      'workspace',
      uid,
      `Updated landlord profile (${clampStr(profile.name, 100)}${cleanGstin ? ` · GSTIN ${cleanGstin}` : ''})`
    );
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateCloudNotificationPreferences(
  uid: string,
  prefs: LocalNotificationPreferences
): Promise<void> {
  const path = `users/${uid}`;
  try {
    const cleanPrefs: LocalNotificationPreferences = {
      enabled: Boolean(prefs.enabled),
      rentDueAlerts: Boolean(prefs.rentDueAlerts),
      overdueAlerts: Boolean(prefs.overdueAlerts),
      leaseExpiryAlerts: Boolean(prefs.leaseExpiryAlerts),
      reminderHour: clampNum(prefs.reminderHour, 0, 23),
    };
    const batch = writeBatch(db);
    batch.update(doc(db, 'users', uid), {
      notificationPreferences: cleanPrefs,
      updatedAt: serverTimestamp(),
    });
    queueActivity(
      batch,
      uid,
      'notifications.updated',
      'workspace',
      uid,
      cleanPrefs.enabled ? 'Enabled rent & lease reminders' : 'Paused rent & lease reminders'
    );
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function createCloudProperty(
  uid: string,
  params: {
    name: string;
    propertyType: Property['propertyType'];
    locality: string;
    city: Property['city'];
    address: string;
    googleMapsUrl?: string;
    coverPhotoFile?: File;
    coverPhotoCaption?: string;
  }
): Promise<string> {
  const propId = makeSecureRandomId('prop');
  const path = `users/${uid}/properties/${propId}`;

  let compressedCover: Awaited<ReturnType<typeof compressImageFileToDataUrl>> | null = null;
  let coverPhotoId: string | undefined;
  if (params.coverPhotoFile) {
    compressedCover = await compressImageFileToDataUrl(params.coverPhotoFile);
    coverPhotoId = makeSecureRandomId('photo');
  }

  try {
    const cleanName = clampStr(params.name, 140);
    const cleanCity = clampStr(params.city, 80) || 'Bengaluru';
    const safeGoogleMapsUrl = normalizeGoogleMapsUrl(params.googleMapsUrl);
    const batch = writeBatch(db);
    batch.set(
      doc(db, 'users', uid, 'properties', propId),
      stripUndefined({
        id: propId,
        ownerId: uid,
        name: cleanName,
        propertyType: params.propertyType,
        locality: clampStr(params.locality, 120),
        city: cleanCity,
        address: clampStr(params.address, 320),
        googleMapsUrl: safeGoogleMapsUrl || undefined,
        imageUrl: '',
        photoId: coverPhotoId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    if (compressedCover && coverPhotoId) {
      batch.set(doc(db, 'users', uid, 'photos', coverPhotoId), {
        id: coverPhotoId,
        ownerId: uid,
        targetType: 'property',
        targetId: propId,
        propertyId: propId,
        caption: clampStr(params.coverPhotoCaption || 'Property Exterior', 80),
        fileName: clampStr(compressedCover.fileName, 160) || 'property-cover.jpg',
        mimeType: compressedCover.mimeType,
        dataUrl: compressedCover.dataUrl,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    queueActivity(
      batch,
      uid,
      'property.created',
      'property',
      propId,
      `Added estate "${cleanName}" (${cleanCity})`,
      propId
    );
    await batch.commit();
    return propId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateCloudProperty(
  uid: string,
  params: {
    propertyId: string;
    name: string;
    propertyType: Property['propertyType'];
    locality: string;
    city: Property['city'];
    address: string;
    googleMapsUrl?: string;
    existingPhotoId?: string;
    coverPhotoFile?: File;
    coverPhotoCaption?: string;
    removeCoverPhoto?: boolean;
  }
): Promise<void> {
  const path = `users/${uid}/properties/${params.propertyId}`;

  let compressedCover: Awaited<ReturnType<typeof compressImageFileToDataUrl>> | null = null;
  let newPhotoId: string | undefined;
  if (params.coverPhotoFile) {
    compressedCover = await compressImageFileToDataUrl(params.coverPhotoFile);
    newPhotoId = makeSecureRandomId('photo');
  }

  try {
    const cleanName = clampStr(params.name, 140);
    const safeGoogleMapsUrl = normalizeGoogleMapsUrl(params.googleMapsUrl);
    const batch = writeBatch(db);
    const propPatch: Record<string, unknown> = {
      name: cleanName,
      propertyType: params.propertyType,
      locality: clampStr(params.locality, 120),
      city: clampStr(params.city, 80) || 'Bengaluru',
      address: clampStr(params.address, 320),
      googleMapsUrl: safeGoogleMapsUrl,
      updatedAt: serverTimestamp(),
    };

    if (compressedCover && newPhotoId) {
      propPatch.photoId = newPhotoId;
      batch.set(doc(db, 'users', uid, 'photos', newPhotoId), {
        id: newPhotoId,
        ownerId: uid,
        targetType: 'property',
        targetId: params.propertyId,
        propertyId: params.propertyId,
        caption: clampStr(params.coverPhotoCaption || 'Property Exterior', 80),
        fileName: clampStr(compressedCover.fileName, 160) || 'property-cover.jpg',
        mimeType: compressedCover.mimeType,
        dataUrl: compressedCover.dataUrl,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      if (params.existingPhotoId) {
        batch.delete(doc(db, 'users', uid, 'photos', params.existingPhotoId));
      }
    } else if (params.removeCoverPhoto) {
      propPatch.photoId = '';
      if (params.existingPhotoId) {
        batch.delete(doc(db, 'users', uid, 'photos', params.existingPhotoId));
      }
    }

    batch.update(doc(db, 'users', uid, 'properties', params.propertyId), propPatch);
    queueActivity(
      batch,
      uid,
      'property.updated',
      'property',
      params.propertyId,
      `Updated estate "${cleanName}"`,
      params.propertyId
    );
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function setCloudPropertyPhoto(
  uid: string,
  property: Property,
  file: File,
  caption = 'Property Exterior'
): Promise<string> {
  const compressed = await compressImageFileToDataUrl(file);
  const newPhotoId = makeSecureRandomId('photo');
  const path = `users/${uid}/photos/${newPhotoId}`;
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', uid, 'photos', newPhotoId), {
      id: newPhotoId,
      ownerId: uid,
      targetType: 'property',
      targetId: property.id,
      propertyId: property.id,
      caption: clampStr(caption, 80),
      fileName: clampStr(compressed.fileName, 160) || 'property-cover.jpg',
      mimeType: compressed.mimeType,
      dataUrl: compressed.dataUrl,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'users', uid, 'properties', property.id), {
      photoId: newPhotoId,
      updatedAt: serverTimestamp(),
    });
    if (property.photoId) {
      batch.delete(doc(db, 'users', uid, 'photos', property.photoId));
    }
    queueActivity(
      batch,
      uid,
      'property.photo_updated',
      'property',
      property.id,
      `Updated cover photo for "${property.name}"`,
      property.id
    );
    await batch.commit();
    return newPhotoId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function archiveCloudProperty(
  uid: string,
  params: { property: Property },
  current: CloudPortfolioState
): Promise<void> {
  const path = `users/${uid}/properties/${params.property.id}`;
  const targetUnits = current.units.filter((u) => u.propertyId === params.property.id);
  const removedUnitIds = new Set(targetUnits.map((u) => u.id));
  const unitById = new Map(targetUnits.map((u) => [u.id, u]));
  const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');

  const ops: Array<(batch: WriteBatch) => void> = [];
  ops.push((b) => b.delete(doc(db, 'users', uid, 'properties', params.property.id)));

  for (const u of targetUnits) {
    ops.push((b) => b.delete(doc(db, 'users', uid, 'units', u.id)));
  }

  for (const t of current.tenants) {
    if (removedUnitIds.has(t.unitId)) {
      ops.push((b) =>
        b.update(
          doc(db, 'users', uid, 'tenants', t.id),
          stripUndefined({
            status: 'ex_tenant',
            unitId: '',
            vacatedAtIso: todayIso,
            lastUnitId: t.unitId,
            lastUnitCode: clampStr(unitById.get(t.unitId)?.unitCode, 60) || undefined,
            lastPropertyName: clampStr(params.property.name, 140) || undefined,
            updatedAt: serverTimestamp(),
          })
        )
      );
    }
  }

  for (const ob of current.obligations) {
    if (removedUnitIds.has(ob.unitId)) {
      ops.push((b) => b.delete(doc(db, 'users', uid, 'obligations', ob.id)));
    }
  }

  for (const photo of current.photos) {
    if (photo.propertyId === params.property.id) {
      ops.push((b) => b.delete(doc(db, 'users', uid, 'photos', photo.id)));
    }
  }

  ops.push((b) =>
    queueActivity(
      b,
      uid,
      'property.deleted',
      'property',
      params.property.id,
      `Deleted property "${params.property.name}" (${targetUnits.length} units removed)`,
      params.property.id
    )
  );

  await commitInChunks(ops, OperationType.DELETE, path);
}

export async function addCloudUnit(
  uid: string,
  params: {
    propertyId: string;
    unitCode: string;
    title: string;
    monthlyRent: number;
    monthlyMaintenance: number;
    meterNumber: string;
    dueDayOfMonth?: number;
    photoFiles?: Array<{ file: File; caption?: string }>;
  }
): Promise<string> {
  const validDueDay = validateDueDayOfMonth(
    params.dueDayOfMonth !== undefined ? Number(params.dueDayOfMonth) : 5
  );
  const unitId = makeSecureRandomId('unit');
  const path = `users/${uid}/units/${unitId}`;

  const preparedPhotos: Array<{
    id: string;
    caption: string;
    fileName: string;
    mimeType: 'image/jpeg';
    dataUrl: string;
  }> = [];

  if (params.photoFiles && params.photoFiles.length > 0) {
    const capped = params.photoFiles.slice(0, MAX_UNIT_PHOTOS);
    for (let i = 0; i < capped.length; i += 1) {
      const item = capped[i];
      const compressed = await compressImageFileToDataUrl(item.file);
      preparedPhotos.push({
        id: makeSecureRandomId('photo'),
        caption: clampStr(item.caption || `Unit Photo ${i + 1}`, 80),
        fileName: clampStr(compressed.fileName, 160) || `unit-photo-${i + 1}.jpg`,
        mimeType: compressed.mimeType,
        dataUrl: compressed.dataUrl,
      });
    }
  }

  try {
    const cleanCode = clampStr(params.unitCode, 60);
    const cleanTitle = clampStr(params.title, 140);
    const batch = writeBatch(db);
    batch.set(
      doc(db, 'users', uid, 'units', unitId),
      stripUndefined({
        id: unitId,
        ownerId: uid,
        propertyId: params.propertyId,
        unitCode: cleanCode,
        title: cleanTitle,
        monthlyRent: clampNum(params.monthlyRent, 0, 100000000),
        monthlyMaintenance: clampNum(params.monthlyMaintenance, 0, 100000000),
        utilityPending: 0,
        meterNumber: clampStr(params.meterNumber, 80),
        securityDeposit: 0,
        dueDayOfMonth: validDueDay,
        status: 'vacant',
        tenantId: null,
        vacantDays: 0,
        photoIds: preparedPhotos.length > 0 ? preparedPhotos.map((p) => p.id) : undefined,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    for (const p of preparedPhotos) {
      batch.set(doc(db, 'users', uid, 'photos', p.id), {
        id: p.id,
        ownerId: uid,
        targetType: 'unit',
        targetId: unitId,
        propertyId: params.propertyId,
        caption: p.caption,
        fileName: p.fileName,
        mimeType: p.mimeType,
        dataUrl: p.dataUrl,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    queueActivity(
      batch,
      uid,
      'unit.created',
      'unit',
      unitId,
      `Added unit ${cleanCode} (${cleanTitle})`,
      params.propertyId
    );
    await batch.commit();
    return unitId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

function queueUnpaidCurrentCycleObligationUpdates(
  batch: WriteBatch,
  uid: string,
  current: CloudPortfolioState,
  updatedUnit: Unit,
  overrideLeaseStartIso?: string
): void {
  if (!updatedUnit.tenantId || updatedUnit.status === 'vacant') return;
  const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
  const currentCycle = todayIso.slice(0, 7);
  const tenant = current.tenants.find((t) => t.id === updatedUnit.tenantId);
  const effectiveLeaseStart = overrideLeaseStartIso ?? tenant?.leaseStart;

  for (const ob of current.obligations) {
    if (
      ob.unitId !== updatedUnit.id ||
      ob.billingCycle !== currentCycle ||
      ob.paymentCount > 0 ||
      ob.amountReceived > 0
    ) {
      continue;
    }
    const recomputed = buildRentObligationFromLease({
      id: ob.id,
      propertyId: updatedUnit.propertyId,
      unitId: updatedUnit.id,
      leaseId: ob.leaseId,
      tenantId: ob.tenantId,
      billingCycle: ob.billingCycle,
      dueDayOfMonth: updatedUnit.dueDayOfMonth || 5,
      monthlyRentRupees: updatedUnit.monthlyRent,
      utilityShareRupees: updatedUnit.utilityPending,
      maintenanceRupees: updatedUnit.monthlyMaintenance,
      leaseStartIso: effectiveLeaseStart,
      referenceDateIso: todayIso,
    });
    batch.update(
      doc(db, 'users', uid, 'obligations', ob.id),
      stripUndefined({
        dueDate: recomputed.dueDate,
        amountDue: recomputed.amountDue,
        amountReceived: recomputed.amountReceived,
        balance: recomputed.balance,
        overpaymentCredit: recomputed.overpaymentCredit,
        obligationStatus: recomputed.obligationStatus,
        uiStatus: recomputed.uiStatus,
        paymentCount: recomputed.paymentCount,
        isProrated: recomputed.isProrated,
        updatedAt: serverTimestamp(),
      })
    );
  }
}

export async function updateCloudUnit(
  uid: string,
  params: {
    unit: Unit;
    title: string;
    monthlyRent: number;
    monthlyMaintenance: number;
    meterNumber: string;
    dueDayOfMonth: number;
    newPhotoFiles?: Array<{ file: File; caption?: string }>;
    removePhotoIds?: string[];
  },
  current: CloudPortfolioState
): Promise<void> {
  const validDueDay = validateDueDayOfMonth(Number(params.dueDayOfMonth));
  const path = `users/${uid}/units/${params.unit.id}`;

  const removeSet = new Set(params.removePhotoIds ?? []);
  const keptPhotoIds = (params.unit.photoIds ?? []).filter((id) => !removeSet.has(id));
  const remainingSlots = Math.max(0, MAX_UNIT_PHOTOS - keptPhotoIds.length);
  const newInputs = (params.newPhotoFiles ?? []).slice(0, remainingSlots);

  const preparedPhotos: Array<{
    id: string;
    caption: string;
    fileName: string;
    mimeType: 'image/jpeg';
    dataUrl: string;
  }> = [];

  for (let i = 0; i < newInputs.length; i += 1) {
    const item = newInputs[i];
    const compressed = await compressImageFileToDataUrl(item.file);
    preparedPhotos.push({
      id: makeSecureRandomId('photo'),
      caption: clampStr(item.caption || `Unit Photo ${keptPhotoIds.length + i + 1}`, 80),
      fileName: clampStr(compressed.fileName, 160) || `unit-photo-${keptPhotoIds.length + i + 1}.jpg`,
      mimeType: compressed.mimeType,
      dataUrl: compressed.dataUrl,
    });
  }

  const photosChanged = removeSet.size > 0 || preparedPhotos.length > 0;
  const nextPhotoIds = [...keptPhotoIds, ...preparedPhotos.map((p) => p.id)].slice(
    0,
    MAX_UNIT_PHOTOS
  );

  try {
    const nextRent = clampNum(params.monthlyRent, 0, 100000000);
    const nextMaint = clampNum(params.monthlyMaintenance, 0, 100000000);
    const updatedUnit: Unit = {
      ...params.unit,
      title: clampStr(params.title, 140),
      monthlyRent: nextRent,
      monthlyMaintenance: nextMaint,
      meterNumber: clampStr(params.meterNumber, 80),
      dueDayOfMonth: validDueDay,
      photoIds: photosChanged ? nextPhotoIds : params.unit.photoIds,
    };

    const batch = writeBatch(db);
    const unitPatch: Record<string, unknown> = {
      title: updatedUnit.title,
      monthlyRent: updatedUnit.monthlyRent,
      monthlyMaintenance: updatedUnit.monthlyMaintenance,
      meterNumber: updatedUnit.meterNumber,
      dueDayOfMonth: updatedUnit.dueDayOfMonth,
      updatedAt: serverTimestamp(),
    };
    if (photosChanged) {
      unitPatch.photoIds = nextPhotoIds;
    }

    batch.update(doc(db, 'users', uid, 'units', params.unit.id), unitPatch);

    for (const p of preparedPhotos) {
      batch.set(doc(db, 'users', uid, 'photos', p.id), {
        id: p.id,
        ownerId: uid,
        targetType: 'unit',
        targetId: params.unit.id,
        propertyId: params.unit.propertyId,
        caption: p.caption,
        fileName: p.fileName,
        mimeType: p.mimeType,
        dataUrl: p.dataUrl,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    for (const rmId of removeSet) {
      batch.delete(doc(db, 'users', uid, 'photos', rmId));
    }

    queueUnpaidCurrentCycleObligationUpdates(batch, uid, current, updatedUnit);
    queueActivity(
      batch,
      uid,
      'unit.updated',
      'unit',
      params.unit.id,
      `Updated unit ${params.unit.unitCode}`,
      params.unit.propertyId
    );
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function addCloudUnitPhotos(
  uid: string,
  unit: Unit,
  items: Array<{ file: File; caption?: string }>
): Promise<string[]> {
  const existingIds = unit.photoIds ?? [];
  const remainingSlots = Math.max(0, MAX_UNIT_PHOTOS - existingIds.length);
  if (remainingSlots <= 0) {
    throw new Error(`Maximum ${MAX_UNIT_PHOTOS} photos per unit reached. Remove one to add more.`);
  }
  const toProcess = items.slice(0, remainingSlots);
  if (toProcess.length === 0) return [];

  const prepared: Array<{
    id: string;
    caption: string;
    fileName: string;
    mimeType: 'image/jpeg';
    dataUrl: string;
  }> = [];

  for (let i = 0; i < toProcess.length; i += 1) {
    const compressed = await compressImageFileToDataUrl(toProcess[i].file);
    prepared.push({
      id: makeSecureRandomId('photo'),
      caption: clampStr(toProcess[i].caption || `Unit Photo ${existingIds.length + i + 1}`, 80),
      fileName: clampStr(compressed.fileName, 160) || `unit-photo-${existingIds.length + i + 1}.jpg`,
      mimeType: compressed.mimeType,
      dataUrl: compressed.dataUrl,
    });
  }

  const nextPhotoIds = [...existingIds, ...prepared.map((p) => p.id)].slice(0, MAX_UNIT_PHOTOS);
  const path = `users/${uid}/units/${unit.id}`;

  try {
    const batch = writeBatch(db);
    for (const p of prepared) {
      batch.set(doc(db, 'users', uid, 'photos', p.id), {
        id: p.id,
        ownerId: uid,
        targetType: 'unit',
        targetId: unit.id,
        propertyId: unit.propertyId,
        caption: p.caption,
        fileName: p.fileName,
        mimeType: p.mimeType,
        dataUrl: p.dataUrl,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    batch.update(doc(db, 'users', uid, 'units', unit.id), {
      photoIds: nextPhotoIds,
      updatedAt: serverTimestamp(),
    });
    queueActivity(
      batch,
      uid,
      'unit.photos_added',
      'unit',
      unit.id,
      `Added ${prepared.length} photo(s) to ${unit.unitCode}`,
      unit.propertyId
    );
    await batch.commit();
    return prepared.map((p) => p.id);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteCloudPhoto(
  uid: string,
  photo: MediaPhoto,
  current: CloudPortfolioState
): Promise<void> {
  const path = `users/${uid}/photos/${photo.id}`;
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'users', uid, 'photos', photo.id));

    if (photo.targetType === 'property') {
      const prop = current.properties.find((p) => p.id === photo.targetId);
      if (prop && prop.photoId === photo.id) {
        batch.update(doc(db, 'users', uid, 'properties', prop.id), {
          photoId: '',
          updatedAt: serverTimestamp(),
        });
      }
    } else {
      const unit = current.units.find((u) => u.id === photo.targetId);
      if (unit && unit.photoIds?.includes(photo.id)) {
        batch.update(doc(db, 'users', uid, 'units', unit.id), {
          photoIds: unit.photoIds.filter((id) => id !== photo.id),
          updatedAt: serverTimestamp(),
        });
      }
    }

    queueActivity(
      batch,
      uid,
      'photo.deleted',
      photo.targetType,
      photo.targetId,
      `Removed photo "${photo.caption || photo.fileName}"`,
      photo.propertyId
    );
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function archiveCloudUnit(
  uid: string,
  params: { unit: Unit },
  current: CloudPortfolioState
): Promise<void> {
  const path = `users/${uid}/units/${params.unit.id}`;
  const prop = current.properties.find((p) => p.id === params.unit.propertyId);
  const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');

  const ops: Array<(batch: WriteBatch) => void> = [];
  ops.push((b) => b.delete(doc(db, 'users', uid, 'units', params.unit.id)));

  for (const t of current.tenants) {
    if (t.unitId === params.unit.id) {
      ops.push((b) =>
        b.update(
          doc(db, 'users', uid, 'tenants', t.id),
          stripUndefined({
            status: 'ex_tenant',
            unitId: '',
            vacatedAtIso: todayIso,
            lastUnitId: params.unit.id,
            lastUnitCode: clampStr(params.unit.unitCode, 60) || undefined,
            lastPropertyName: clampStr(prop?.name, 140) || undefined,
            updatedAt: serverTimestamp(),
          })
        )
      );
    }
  }

  for (const ob of current.obligations) {
    if (ob.unitId === params.unit.id) {
      ops.push((b) => b.delete(doc(db, 'users', uid, 'obligations', ob.id)));
    }
  }

  for (const photo of current.photos) {
    if (photo.targetType === 'unit' && photo.targetId === params.unit.id) {
      ops.push((b) => b.delete(doc(db, 'users', uid, 'photos', photo.id)));
    }
  }

  ops.push((b) =>
    queueActivity(
      b,
      uid,
      'unit.deleted',
      'unit',
      params.unit.id,
      `Deleted unit ${params.unit.unitCode}`,
      params.unit.propertyId
    )
  );

  await commitInChunks(ops, OperationType.DELETE, path);
}

export async function onboardCloudTenant(
  uid: string,
  params: {
    unit: Unit;
    name: string;
    phone: string;
    email: string;
    panNumber: string;
    occupation: string;
    monthlyRent: number;
    securityDeposit: number;
    leaseStart: string;
    leaseEnd: string;
    escalationPercent: number;
    gstRate?: GstRateOption;
    gstMode?: GstCalculationMode;
    agreementFile?: File;
    idProofFile?: File;
  },
  current: CloudPortfolioState
): Promise<string> {
  // Prevent overwriting or silently displacing an active tenant on an already rented unit
  const liveUnit = current.units.find((u) => u.id === params.unit.id) ?? params.unit;
  const activeTenantOnUnit = current.tenants.find(
    (t) => t.status !== 'ex_tenant' && (t.unitId === liveUnit.id || t.id === liveUnit.tenantId)
  );
  if (liveUnit.tenantId || liveUnit.status !== 'vacant' || activeTenantOnUnit) {
    const occupantLabel = activeTenantOnUnit ? ` by ${activeTenantOnUnit.name}` : '';
    throw new Error(
      `Unit ${liveUnit.unitCode} is already rented${occupantLabel}. Complete Move-Out for the current tenant before onboarding a new tenant.`
    );
  }

  let agreementDocId: string | undefined;
  let agreementFileName: string | undefined;
  let idProofDocId: string | undefined;
  let idProofFileName: string | undefined;

  if (params.agreementFile) {
    const savedDoc = await storeCloudAttachmentLocally(
      uid,
      params.agreementFile,
      'agr',
      'Agreement Copy'
    );
    agreementDocId = savedDoc.docId;
    agreementFileName = savedDoc.fileName;
  }

  if (params.idProofFile) {
    const savedDoc = await storeCloudAttachmentLocally(
      uid,
      params.idProofFile,
      'idp',
      'Tenant ID Proof'
    );
    idProofDocId = savedDoc.docId;
    idProofFileName = savedDoc.fileName;
  }

  const tenantId = makeSecureRandomId('tenant');
  const leaseId = makeSecureRandomId('lease');
  const digits = params.phone.replace(/\D/g, '').slice(-10);
  const phoneE164 = formatInternationalPhoneForWaMe(digits) || `+91${digits}`;
  const path = `users/${uid}/tenants/${tenantId}`;

  try {
    const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
    const currentCycle = todayIso.slice(0, 7);
    const startCycle = billingCycleFromIso(params.leaseStart);
    const obligationCycle = startCycle > currentCycle ? startCycle : currentCycle;
    const obId = `ob_${params.unit.id}_${obligationCycle}`;
    const existingOb = current.obligations.find((o) => o.id === obId);

    const cleanRent = clampNum(params.monthlyRent, 0, 100000000);
    const cleanDeposit = clampNum(params.securityDeposit, 0, 1000000000);

    const newObligation = buildRentObligationFromLease({
      id: obId,
      propertyId: params.unit.propertyId,
      unitId: params.unit.id,
      leaseId,
      tenantId,
      billingCycle: obligationCycle,
      dueDayOfMonth: params.unit.dueDayOfMonth || 5,
      monthlyRentRupees: cleanRent,
      utilityShareRupees: Math.max(0, Math.round(params.unit.utilityPending)),
      maintenanceRupees: Math.max(0, Math.round(params.unit.monthlyMaintenance)),
      leaseStartIso: params.leaseStart,
      referenceDateIso: todayIso,
    });

    const batch = writeBatch(db);

    batch.set(
      doc(db, 'users', uid, 'tenants', tenantId),
      stripUndefined({
        id: tenantId,
        ownerId: uid,
        name: clampStr(params.name, 140),
        phone: clampStr(digits, 24),
        contactNumbers: [
          {
            id: 'primary',
            label: 'Primary',
            phoneE164: clampStr(phoneE164, 32),
            isPrimary: true,
          },
        ],
        email: clampStr(params.email, 160),
        panNumber: clampStr(params.panNumber.toUpperCase(), 24),
        occupation: clampStr(params.occupation, 120),
        unitId: params.unit.id,
        leaseStart: clampStr(params.leaseStart, 32),
        leaseEnd: clampStr(params.leaseEnd, 32),
        escalationPercent: clampNum(params.escalationPercent, 0, 100),
        gstRate: normalizeGstRate(params.gstRate ?? 0),
        gstMode: normalizeGstCalculationMode(params.gstMode ?? 'exclusive'),
        status: 'active',
        agreementDocId,
        agreementFileName,
        idProofDocId,
        idProofFileName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    batch.update(doc(db, 'users', uid, 'units', params.unit.id), {
      tenantId,
      activeLeaseId: leaseId,
      monthlyRent: cleanRent,
      securityDeposit: cleanDeposit,
      status: newObligation.uiStatus,
      vacantDays: deleteField(),
      updatedAt: serverTimestamp(),
    });

    if (existingOb) {
      batch.update(
        doc(db, 'users', uid, 'obligations', obId),
        stripUndefined({
          leaseId: newObligation.leaseId,
          tenantId: newObligation.tenantId,
          dueDate: newObligation.dueDate,
          amountDue: newObligation.amountDue,
          amountReceived: newObligation.amountReceived,
          balance: newObligation.balance,
          overpaymentCredit: newObligation.overpaymentCredit,
          obligationStatus: newObligation.obligationStatus,
          uiStatus: newObligation.uiStatus,
          paymentCount: newObligation.paymentCount,
          isProrated: newObligation.isProrated,
          updatedAt: serverTimestamp(),
        })
      );
    } else {
      batch.set(
        doc(db, 'users', uid, 'obligations', obId),
        stripUndefined({
          id: newObligation.id,
          ownerId: uid,
          propertyId: newObligation.propertyId,
          unitId: newObligation.unitId,
          leaseId: newObligation.leaseId,
          tenantId: newObligation.tenantId,
          billingCycle: newObligation.billingCycle,
          dueDate: newObligation.dueDate,
          amountDue: newObligation.amountDue,
          amountReceived: newObligation.amountReceived,
          balance: newObligation.balance,
          overpaymentCredit: newObligation.overpaymentCredit,
          obligationStatus: newObligation.obligationStatus,
          uiStatus: newObligation.uiStatus,
          paymentCount: newObligation.paymentCount,
          isProrated: newObligation.isProrated,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    }

    queueActivity(
      batch,
      uid,
      'tenant.onboarded',
      'tenant',
      tenantId,
      `Onboarded ${clampStr(params.name, 100)} to ${params.unit.unitCode}`,
      params.unit.propertyId,
      params.unit.id
    );
    await batch.commit();
    return tenantId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateCloudTenant(
  uid: string,
  params: {
    tenant: Tenant;
    unit: Unit | null;
    name: string;
    phone: string;
    email: string;
    panNumber: string;
    occupation: string;
    monthlyRent: number;
    securityDeposit: number;
    leaseStart: string;
    leaseEnd: string;
    escalationPercent: number;
    gstRate?: GstRateOption;
    gstMode?: GstCalculationMode;
    agreementFile?: File;
    idProofFile?: File;
    removeAgreementDoc?: boolean;
    removeIdProofDoc?: boolean;
  },
  current: CloudPortfolioState
): Promise<void> {
  const cleanLeaseStart = clampStr(params.leaseStart || params.tenant.leaseStart, 32);
  const cleanLeaseEnd = clampStr(params.leaseEnd, 32);
  if (cleanLeaseStart && cleanLeaseEnd && cleanLeaseEnd <= cleanLeaseStart) {
    throw new Error('Lease end date must be after the move-in / lease start date.');
  }

  let agreementDocId = params.removeAgreementDoc ? null : params.tenant.agreementDocId;
  let agreementFileName = params.removeAgreementDoc ? null : params.tenant.agreementFileName;
  let idProofDocId = params.removeIdProofDoc ? null : params.tenant.idProofDocId;
  let idProofFileName = params.removeIdProofDoc ? null : params.tenant.idProofFileName;

  if (params.agreementFile) {
    const savedDoc = await storeCloudAttachmentLocally(
      uid,
      params.agreementFile,
      'agr',
      'Agreement Copy'
    );
    agreementDocId = savedDoc.docId;
    agreementFileName = savedDoc.fileName;
  }

  if (params.idProofFile) {
    const savedDoc = await storeCloudAttachmentLocally(
      uid,
      params.idProofFile,
      'idp',
      'Tenant ID Proof'
    );
    idProofDocId = savedDoc.docId;
    idProofFileName = savedDoc.fileName;
  }

  const digits = params.phone.replace(/\D/g, '').slice(-10);
  const phoneE164 = formatInternationalPhoneForWaMe(digits) || `+91${digits}`;
  const path = `users/${uid}/tenants/${params.tenant.id}`;
  const tenantRef = doc(db, 'users', uid, 'tenants', params.tenant.id);

  const liveTenantSnap = await getDoc(tenantRef).catch((error) => {
    handleFirestoreError(error, OperationType.GET, path);
  });
  if (!liveTenantSnap.exists()) {
    throw new Error('Tenant record was not found. Refresh and try again.');
  }
  if ((liveTenantSnap.data() as DocumentData).status === 'ex_tenant') {
    throw new Error('Archived ex-tenant records cannot be edited.');
  }

  const tenantUpdate: Record<string, unknown> = {
    name: clampStr(params.name, 140) || clampStr(params.tenant.name, 140) || 'Tenant',
    phone: clampStr(digits, 24),
    contactNumbers: [
      {
        id: 'primary',
        label: 'Primary',
        phoneE164: clampStr(phoneE164, 32),
        isPrimary: true,
      },
    ],
    email: clampStr(params.email, 160),
    panNumber: clampStr(params.panNumber.toUpperCase(), 24),
    occupation: clampStr(params.occupation, 120),
    leaseStart: cleanLeaseStart,
    leaseEnd: cleanLeaseEnd,
    escalationPercent: clampNum(params.escalationPercent, 0, 100),
    gstRate: normalizeGstRate(params.gstRate ?? params.tenant.gstRate ?? 0),
    gstMode: normalizeGstCalculationMode(params.gstMode ?? params.tenant.gstMode ?? 'exclusive'),
    updatedAt: serverTimestamp(),
  };

  if (agreementDocId === null) {
    tenantUpdate.agreementDocId = deleteField();
    tenantUpdate.agreementFileName = deleteField();
  } else if (agreementDocId) {
    tenantUpdate.agreementDocId = agreementDocId;
    tenantUpdate.agreementFileName = clampStr(agreementFileName, 200);
  }

  if (idProofDocId === null) {
    tenantUpdate.idProofDocId = deleteField();
    tenantUpdate.idProofFileName = deleteField();
  } else if (idProofDocId) {
    tenantUpdate.idProofDocId = idProofDocId;
    tenantUpdate.idProofFileName = clampStr(idProofFileName, 200);
  }

  const nextRent = params.unit ? clampNum(params.monthlyRent, 0, 100000000) : 0;
  const nextDeposit = params.unit ? clampNum(params.securityDeposit, 0, 1000000000) : 0;

  try {
    const batch = writeBatch(db);
    batch.update(tenantRef, tenantUpdate);

    if (params.unit) {
      batch.update(doc(db, 'users', uid, 'units', params.unit.id), {
        monthlyRent: nextRent,
        securityDeposit: nextDeposit,
        updatedAt: serverTimestamp(),
      });
      queueUnpaidCurrentCycleObligationUpdates(
        batch,
        uid,
        current,
        {
          ...params.unit,
          monthlyRent: nextRent,
          securityDeposit: nextDeposit,
        },
        cleanLeaseStart
      );
    }

    queueActivity(
      batch,
      uid,
      'tenant.updated',
      'tenant',
      params.tenant.id,
      `Updated tenant "${clampStr(params.name, 100)}"${params.unit ? ` (${params.unit.unitCode})` : ''}`,
      params.unit?.propertyId,
      params.unit?.id
    );
    await batch.commit();
  } catch {
    // Fallback to per-document execution so any secondary failure does not block valid updates
    // and reports the exact failing collection/document path.
    try {
      await updateDoc(tenantRef, tenantUpdate);
    } catch (tenantErr) {
      handleFirestoreError(tenantErr, OperationType.UPDATE, path);
    }

    if (params.unit) {
      const unitPath = `users/${uid}/units/${params.unit.id}`;
      try {
        await updateDoc(doc(db, 'users', uid, 'units', params.unit.id), {
          monthlyRent: nextRent,
          securityDeposit: nextDeposit,
          updatedAt: serverTimestamp(),
        });
      } catch (unitErr) {
        handleFirestoreError(unitErr, OperationType.UPDATE, unitPath);
      }
    }

    const act = buildActivityPayload(
      uid,
      'tenant.updated',
      'tenant',
      params.tenant.id,
      `Updated tenant "${clampStr(params.name, 100)}"${params.unit ? ` (${params.unit.unitCode})` : ''}`,
      params.unit?.propertyId,
      params.unit?.id
    );
    await setDoc(doc(db, 'users', uid, 'activity', act.id), act.data).catch(() => {});
  }
}

export async function removeCloudTenant(
  uid: string,
  params: {
    tenant: Tenant;
    settlement?: MoveOutSettlement;
  },
  current: CloudPortfolioState
): Promise<void> {
  const path = `users/${uid}/tenants/${params.tenant.id}`;
  const tenantRef = doc(db, 'users', uid, 'tenants', params.tenant.id);

  const liveTenantSnap = await getDoc(tenantRef).catch((error) => {
    handleFirestoreError(error, OperationType.GET, path);
  });
  if (!liveTenantSnap.exists()) {
    throw new Error('Tenant record was not found. Refresh and try again.');
  }
  const liveTenantData = liveTenantSnap.data() as DocumentData;
  const isAlreadyExTenant = liveTenantData.status === 'ex_tenant';

  const unit = current.units.find(
    (u) => u.id === params.tenant.unitId || u.tenantId === params.tenant.id
  );
  const prop = unit ? current.properties.find((p) => p.id === unit.propertyId) : undefined;
  const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
  const settlement = params.settlement;

  const cleanSettlement = settlement
    ? stripUndefined({
        moveOutDateIso: normalizeDateIso(settlement.moveOutDateIso),
        securityDepositHeld: clampNum(settlement.securityDepositHeld, 0, 1000000000),
        unpaidRentDeduction: clampNum(settlement.unpaidRentDeduction, 0, 1000000000),
        utilityDeduction: clampNum(settlement.utilityDeduction, 0, 1000000000),
        damagePaintingDeduction: clampNum(settlement.damagePaintingDeduction, 0, 1000000000),
        otherDeduction: clampNum(settlement.otherDeduction, 0, 1000000000),
        totalDeductions: clampNum(settlement.totalDeductions, 0, 1000000000),
        netRefundableAmount: clampNum(settlement.netRefundableAmount, 0, 1000000000),
        balanceOwedByTenant: clampNum(settlement.balanceOwedByTenant, 0, 1000000000),
        settlementMode: clampStr(settlement.settlementMode, 40) || 'Bank Transfer',
        settlementRef: settlement.settlementRef ? clampStr(settlement.settlementRef, 120) : undefined,
        notes: settlement.notes ? clampStr(settlement.notes, 500) : undefined,
        settledAtIso: clampStr(settlement.settledAtIso, 64) || new Date().toISOString(),
      })
    : undefined;

  const buildTenantMoveOutPatch = () =>
    stripUndefined({
      status: 'ex_tenant',
      unitId: '',
      vacatedAtIso: cleanSettlement?.moveOutDateIso || todayIso,
      lastUnitId: clampStr(unit?.id || params.tenant.unitId, 128) || undefined,
      lastUnitCode: clampStr(unit?.unitCode || params.tenant.lastUnitCode, 60) || undefined,
      lastPropertyName: clampStr(prop?.name || params.tenant.lastPropertyName, 140) || undefined,
      settlement: cleanSettlement ? { ...cleanSettlement } : undefined,
      updatedAt: serverTimestamp(),
    });

  const matchingUnits = current.units.filter((u) => u.tenantId === params.tenant.id);
  const buildUnitVacatePatch = () => ({
    tenantId: null,
    activeLeaseId: deleteField(),
    status: 'vacant',
    securityDeposit: 0,
    utilityPending: 0,
    vacantDays: 0,
    dueInDays: deleteField(),
    overdueDays: deleteField(),
    updatedAt: serverTimestamp(),
  });

  const deductionAppliedByObId = new Map<string, number>();
  const isFullDepositSettlement = Boolean(
    settlement &&
      settlement.unpaidRentDeduction > 0 &&
      settlement.balanceOwedByTenant <= 0
  );
  if (settlement && settlement.unpaidRentDeduction > 0 && !isFullDepositSettlement) {
    let remainingRecovered = Math.max(
      0,
      Math.round(settlement.unpaidRentDeduction - settlement.balanceOwedByTenant)
    );
    const openTenantObs = current.obligations
      .filter((o) => o.tenantId === params.tenant.id && o.balance > 0)
      .sort((a, b) => a.billingCycle.localeCompare(b.billingCycle));
    for (const ob of openTenantObs) {
      if (remainingRecovered <= 0) break;
      const applied = Math.min(ob.balance, remainingRecovered);
      if (applied > 0) {
        deductionAppliedByObId.set(ob.id, applied);
        remainingRecovered -= applied;
      }
    }
  }

  type ObligationMoveOutOp =
    | { kind: 'update'; id: string; buildPatch: () => Record<string, unknown> }
    | { kind: 'delete'; id: string };

  const obligationOps: ObligationMoveOutOp[] = [];
  for (const o of current.obligations) {
    if (o.tenantId !== params.tenant.id) continue;
    if (isFullDepositSettlement && o.balance > 0) {
      obligationOps.push({
        kind: 'update',
        id: o.id,
        buildPatch: () => ({
          balance: 0,
          obligationStatus: 'paid',
          uiStatus: 'paid',
          updatedAt: serverTimestamp(),
        }),
      });
      continue;
    }
    const applied = deductionAppliedByObId.get(o.id) ?? 0;
    if (applied > 0) {
      const nextBalance = clampNum(o.balance - applied, 0, 100000000);
      if (nextBalance === 0) {
        obligationOps.push({
          kind: 'update',
          id: o.id,
          buildPatch: () => ({
            balance: 0,
            obligationStatus: 'paid',
            uiStatus: 'paid',
            updatedAt: serverTimestamp(),
          }),
        });
      } else {
        obligationOps.push({
          kind: 'update',
          id: o.id,
          buildPatch: () => ({
            balance: nextBalance,
            obligationStatus: 'partially_paid',
            updatedAt: serverTimestamp(),
          }),
        });
      }
      continue;
    }
    if (
      o.amountReceived === 0 &&
      !(settlement && settlement.balanceOwedByTenant > 0 && o.balance > 0)
    ) {
      obligationOps.push({ kind: 'delete', id: o.id });
    }
  }

  const auditSummary = settlement
    ? settlement.balanceOwedByTenant > 0
      ? `Settled & moved out "${params.tenant.name}" (${unit?.unitCode ?? 'unit'}) · Deposit ₹${settlement.securityDepositHeld.toLocaleString('en-IN')}, Deductions ₹${settlement.totalDeductions.toLocaleString('en-IN')}, Balance Owed ₹${settlement.balanceOwedByTenant.toLocaleString('en-IN')}`
      : `Settled & moved out "${params.tenant.name}" (${unit?.unitCode ?? 'unit'}) · Deposit ₹${settlement.securityDepositHeld.toLocaleString('en-IN')}, Refunded ₹${settlement.netRefundableAmount.toLocaleString('en-IN')}`
    : `Moved "${params.tenant.name}" to Ex-Tenants (${unit?.unitCode ?? 'unassigned'})`;

  const auditAction = settlement ? 'tenant.moved_out_settled' : 'tenant.archived_ex_tenant';

  try {
    const batch = writeBatch(db);

    if (!isAlreadyExTenant) {
      batch.update(tenantRef, buildTenantMoveOutPatch());
    }

    for (const u of matchingUnits) {
      batch.update(doc(db, 'users', uid, 'units', u.id), buildUnitVacatePatch());
    }

    for (const op of obligationOps) {
      const obRef = doc(db, 'users', uid, 'obligations', op.id);
      if (op.kind === 'update') {
        batch.update(obRef, op.buildPatch());
      } else {
        batch.delete(obRef);
      }
    }

    queueActivity(
      batch,
      uid,
      auditAction,
      'tenant',
      params.tenant.id,
      auditSummary,
      unit?.propertyId,
      unit?.id
    );
    await batch.commit();
  } catch {
    // Fallback to per-document execution so a stale obligation or audit write
    // never blocks move-out and any real permission failure reports its exact document path.
    let workspaceExists: boolean | null = null;
    try {
      const workspaceSnap = await getDoc(doc(db, 'users', uid));
      workspaceExists = workspaceSnap.exists();
      if (!workspaceExists && auth.currentUser?.uid === uid) {
        await ensureCloudWorkspace(auth.currentUser);
        workspaceExists = true;
      }
    } catch {
      workspaceExists = null;
    }

    if (!isAlreadyExTenant) {
      const retryPatch = buildTenantMoveOutPatch();
      try {
        await updateDoc(tenantRef, retryPatch);
      } catch (tenantErr) {
        const diagnostic = {
          existingKeys: Object.keys(liveTenantData).sort(),
          existingStatus:
            typeof liveTenantData.status === 'string'
              ? liveTenantData.status
              : liveTenantData.status === null
                ? 'null'
                : typeof liveTenantData.status,
          hasId: 'id' in liveTenantData,
          idMatches: liveTenantData.id === params.tenant.id,
          ownerMatches: liveTenantData.ownerId === uid,
          createdAtType:
            liveTenantData.createdAt == null ? 'missing' : typeof liveTenantData.createdAt,
          patchKeys: Object.keys(retryPatch).sort(),
          settlementKeys: cleanSettlement ? Object.keys(cleanSettlement).sort() : [],
          workspaceExists,
        };
        console.error('Move-out tenant update diagnostic (no PII):', JSON.stringify(diagnostic));
        handleFirestoreError(tenantErr, OperationType.UPDATE, path);
      }
    }

    for (const u of matchingUnits) {
      const unitPath = `users/${uid}/units/${u.id}`;
      try {
        await updateDoc(doc(db, 'users', uid, 'units', u.id), buildUnitVacatePatch());
      } catch (unitErr) {
        handleFirestoreError(unitErr, OperationType.UPDATE, unitPath);
      }
    }

    for (const op of obligationOps) {
      const obPath = `users/${uid}/obligations/${op.id}`;
      const obRef = doc(db, 'users', uid, 'obligations', op.id);
      try {
        if (op.kind === 'update') {
          await updateDoc(obRef, op.buildPatch());
        } else {
          await deleteDoc(obRef);
        }
      } catch (obErr) {
        const code =
          obErr && typeof obErr === 'object' && 'code' in obErr
            ? String((obErr as { code?: unknown }).code)
            : '';
        if (code === 'not-found') continue;
        handleFirestoreError(
          obErr,
          op.kind === 'delete' ? OperationType.DELETE : OperationType.UPDATE,
          obPath
        );
      }
    }

    const act = buildActivityPayload(
      uid,
      auditAction,
      'tenant',
      params.tenant.id,
      auditSummary,
      unit?.propertyId,
      unit?.id
    );
    await setDoc(doc(db, 'users', uid, 'activity', act.id), act.data).catch(() => {});
  }
}

export async function createCloudObligationFromLease(
  uid: string,
  params: {
    unit: Unit;
    tenantId: string;
    leaseId: string;
    billingCycle: string;
  },
  current: CloudPortfolioState
): Promise<string> {
  const obId = `ob_${params.unit.id}_${params.billingCycle}`;
  if (current.obligations.some((o) => o.id === obId)) return obId;

  const path = `users/${uid}/obligations/${obId}`;
  try {
    const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
    const tenant = current.tenants.find((t) => t.id === params.tenantId);

    const ob = buildRentObligationFromLease({
      id: obId,
      propertyId: params.unit.propertyId,
      unitId: params.unit.id,
      leaseId: params.leaseId,
      tenantId: params.tenantId,
      billingCycle: params.billingCycle,
      dueDayOfMonth: params.unit.dueDayOfMonth || 5,
      monthlyRentRupees: params.unit.monthlyRent,
      utilityShareRupees: params.unit.utilityPending,
      maintenanceRupees: params.unit.monthlyMaintenance,
      leaseStartIso: tenant?.leaseStart,
      referenceDateIso: todayIso,
    });

    await setDoc(
      doc(db, 'users', uid, 'obligations', obId),
      stripUndefined({
        id: ob.id,
        ownerId: uid,
        propertyId: ob.propertyId,
        unitId: ob.unitId,
        leaseId: ob.leaseId,
        tenantId: ob.tenantId,
        billingCycle: ob.billingCycle,
        dueDate: ob.dueDate,
        amountDue: ob.amountDue,
        amountReceived: ob.amountReceived,
        balance: ob.balance,
        overpaymentCredit: ob.overpaymentCredit,
        obligationStatus: ob.obligationStatus,
        uiStatus: ob.uiStatus,
        paymentCount: ob.paymentCount,
        isProrated: ob.isProrated,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
    return obId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function recordCloudPayment(
  uid: string,
  params: {
    unit: Unit;
    tenantId: string;
    leaseId: string;
    obligationId?: string;
    rentRupees: number;
    utilityRupees: number;
    gstRate?: number;
    gstMode?: GstCalculationMode;
    isAdvanceRent?: boolean;
    advanceStartCycle?: string;
    advanceMonthsCount?: number;
    mode: PaymentMode;
    referenceId: string;
    notes: string;
    submissionId: string;
    paidOnDate: string;
    receiptFile?: File;
  },
  current: CloudPortfolioState
): Promise<string> {
  if (
    !Number.isFinite(params.rentRupees) ||
    !Number.isFinite(params.utilityRupees) ||
    params.rentRupees < 0 ||
    params.utilityRupees < 0
  ) {
    throw new Error('Rent and utility payment amounts must be valid non-negative numbers.');
  }
  const enteredRent = Math.round(params.rentRupees);
  const enteredUtility = Math.round(params.utilityRupees);
  if (enteredRent + enteredUtility <= 0) {
    throw new Error('Payment amount must be greater than ₹0.');
  }
  if (
    current.ledger.some(
      (l) =>
        l.submissionId === params.submissionId ||
        l.submissionId === `${params.submissionId}_m1`
    )
  ) {
    throw new Error('This payment was already recorded.');
  }

  let receiptDocId: string | undefined;
  let receiptFileName: string | undefined;
  if (params.receiptFile) {
    const savedDoc = await storeCloudAttachmentLocally(
      uid,
      params.receiptFile,
      'doc',
      'Receipt attachment'
    );
    receiptDocId = savedDoc.docId;
    receiptFileName = savedDoc.fileName;
  }

  // Advance Rent Flow: allocate across 1..12 consecutive future cycles atomically
  if (params.isAdvanceRent) {
    const tenant = current.tenants.find((t) => t.id === params.tenantId);
    const paidDateIso = normalizeDateIso(params.paidOnDate);
    const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
    const currentCycleIso = todayIso.slice(0, 7);
    const startCycle =
      params.advanceStartCycle && /^\d{4}-\d{2}$/.test(params.advanceStartCycle)
        ? params.advanceStartCycle
        : billingCycleFromIso(paidDateIso);
    const monthsCount = Math.max(1, Math.min(12, Math.round(params.advanceMonthsCount ?? 1)));
    const schedule = buildAdvanceRentSchedule({
      startCycleIso: startCycle,
      monthsCount,
      totalEnteredAmount: enteredRent + enteredUtility,
    });

    const firstPaymentId = makeSecureRandomId('pay');
    const path = `users/${uid}/ledger/${firstPaymentId}`;

    try {
      const batch = writeBatch(db);
      const ledgerWorkingCopy = [...current.ledger];
      let grandTotalWithGst = 0;
      let updatedCurrentMonthUiStatus: Unit['status'] | undefined;

      for (let idx = 0; idx < schedule.length; idx += 1) {
        const slot = schedule[idx];
        const slotPaymentId = idx === 0 ? firstPaymentId : makeSecureRandomId('pay');
        const slotUtilityInput = idx === 0 ? Math.min(enteredUtility, slot.enteredAmount) : 0;
        const slotRentInput = Math.max(0, slot.enteredAmount - slotUtilityInput);

        const {
          taxableRent: cleanRent,
          taxableUtility: cleanUtility,
          breakdown: gstBreakdown,
        } = splitTaxablePaymentComponents({
          rentInput: slotRentInput,
          utilityInput: slotUtilityInput,
          gstRate: params.gstRate ?? 0,
          gstMode: params.gstMode ?? 'exclusive',
        });
        grandTotalWithGst += gstBreakdown.totalWithGst;

        const targetObId = `ob_${params.unit.id}_${slot.billingCycle}`;
        const existingObInDb = current.obligations.find((o) => o.id === targetObId);
        const baseOb =
          existingObInDb ??
          buildRentObligationFromLease({
            id: targetObId,
            propertyId: params.unit.propertyId,
            unitId: params.unit.id,
            leaseId: params.leaseId,
            tenantId: params.tenantId,
            billingCycle: slot.billingCycle,
            dueDayOfMonth: params.unit.dueDayOfMonth || 5,
            monthlyRentRupees: params.unit.monthlyRent,
            utilityShareRupees: idx === 0 && slot.billingCycle === currentCycleIso ? params.unit.utilityPending : 0,
            maintenanceRupees: params.unit.monthlyMaintenance,
            leaseStartIso: tenant?.leaseStart,
            referenceDateIso: todayIso,
          });

        const advanceTag =
          schedule.length > 1
            ? `Advance rent (${idx + 1}/${schedule.length} · ${slot.billingCycleLabel})`
            : `Advance rent (${slot.billingCycleLabel})`;
        const combinedNotes = params.notes.trim()
          ? `${advanceTag} · ${params.notes.trim()}`
          : advanceTag;

        const newEntry: LedgerEntry = {
          id: slotPaymentId,
          unitId: params.unit.id,
          propertyId: params.unit.propertyId,
          tenantId: params.tenantId || tenant?.id || undefined,
          tenantName: clampStr(tenant?.name || 'Tenant', 140),
          billingCycle: slot.billingCycleLabel,
          billingCycleIso: slot.billingCycle,
          date: paidDateIso,
          entryType: 'Advance Rent',
          rentAmount: cleanRent,
          utilityAmount: cleanUtility,
          totalAmount: gstBreakdown.totalWithGst,
          gstApplicable: gstBreakdown.gstApplicable,
          gstRate: gstBreakdown.gstRate,
          gstAmount: gstBreakdown.gstAmount,
          mode: params.mode,
          referenceId: clampStr(params.referenceId, 120),
          status: 'paid',
          notes: clampStr(combinedNotes, 500),
          entryKind: 'payment',
          receiptStatus: 'posted',
          verificationStatus: 'manual_unverified',
          submissionId: clampStr(
            schedule.length > 1 ? `${params.submissionId}_m${idx + 1}` : params.submissionId,
            128
          ),
          receiptDocId,
          receiptFileName,
          recordedByName: clampStr(current.profile.name || 'Owner (Cloud)', 140),
          recordedAtIso: new Date().toISOString(),
          obligationId: baseOb.id,
        };

        ledgerWorkingCopy.unshift(newEntry);

        const { obligation: updatedOb } = reconcileObligationWithPayments({
          obligation: baseOb,
          entries: ledgerWorkingCopy,
          referenceDateIso: todayIso,
        });

        if (slot.billingCycle === currentCycleIso) {
          updatedCurrentMonthUiStatus = updatedOb.uiStatus;
        }

        batch.set(
          doc(db, 'users', uid, 'ledger', slotPaymentId),
          stripUndefined({
            ...newEntry,
            ownerId: uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );

        if (existingObInDb) {
          batch.update(
            doc(db, 'users', uid, 'obligations', updatedOb.id),
            stripUndefined({
              leaseId: updatedOb.leaseId,
              tenantId: updatedOb.tenantId,
              dueDate: updatedOb.dueDate,
              amountDue: updatedOb.amountDue,
              amountReceived: updatedOb.amountReceived,
              balance: updatedOb.balance,
              overpaymentCredit: updatedOb.overpaymentCredit,
              obligationStatus: updatedOb.obligationStatus,
              uiStatus: updatedOb.uiStatus,
              paymentCount: updatedOb.paymentCount,
              isProrated: updatedOb.isProrated,
              updatedAt: serverTimestamp(),
            })
          );
        } else {
          batch.set(
            doc(db, 'users', uid, 'obligations', updatedOb.id),
            stripUndefined({
              id: updatedOb.id,
              ownerId: uid,
              propertyId: updatedOb.propertyId,
              unitId: updatedOb.unitId,
              leaseId: updatedOb.leaseId,
              tenantId: updatedOb.tenantId,
              billingCycle: updatedOb.billingCycle,
              dueDate: updatedOb.dueDate,
              amountDue: updatedOb.amountDue,
              amountReceived: updatedOb.amountReceived,
              balance: updatedOb.balance,
              overpaymentCredit: updatedOb.overpaymentCredit,
              obligationStatus: updatedOb.obligationStatus,
              uiStatus: updatedOb.uiStatus,
              paymentCount: updatedOb.paymentCount,
              isProrated: updatedOb.isProrated,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            })
          );
        }
      }

      batch.update(
        doc(db, 'users', uid, 'units', params.unit.id),
        stripUndefined({
          lastPaidDate: paidDateIso,
          status: updatedCurrentMonthUiStatus,
          updatedAt: serverTimestamp(),
        })
      );

      const cycleRangeLabel =
        schedule.length === 1
          ? schedule[0].billingCycleLabel
          : `${schedule[0].billingCycleLabel} – ${schedule[schedule.length - 1].billingCycleLabel}`;

      queueActivity(
        batch,
        uid,
        'payment.advance_recorded',
        'payment',
        firstPaymentId,
        `Accepted advance rent ₹${grandTotalWithGst.toLocaleString('en-IN')} (${schedule.length} ${schedule.length === 1 ? 'month' : 'months'}: ${cycleRangeLabel}) from ${tenant?.name || 'Tenant'} for ${params.unit.unitCode}`,
        params.unit.propertyId,
        params.unit.id
      );

      await batch.commit();
      return firstPaymentId;
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  const {
    taxableRent: cleanRent,
    taxableUtility: cleanUtility,
    breakdown: gstBreakdown,
  } = splitTaxablePaymentComponents({
    rentInput: enteredRent,
    utilityInput: enteredUtility,
    gstRate: params.gstRate ?? 0,
    gstMode: params.gstMode ?? 'exclusive',
  });
  const validatedTotal = gstBreakdown.totalWithGst;

  const paymentId = makeSecureRandomId('pay');
  const path = `users/${uid}/ledger/${paymentId}`;

  try {
    const tenant = current.tenants.find((t) => t.id === params.tenantId);
    const paidDateIso = normalizeDateIso(params.paidOnDate);
    const paidCycleIso = billingCycleFromIso(paidDateIso);
    const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');

    const requestedOb = params.obligationId
      ? current.obligations.find((o) => o.id === params.obligationId)
      : undefined;
    const cycleIso = requestedOb?.billingCycle || paidCycleIso;
    const targetObId = requestedOb?.id || params.obligationId || `ob_${params.unit.id}_${cycleIso}`;
    const existingObInDb = current.obligations.find((o) => o.id === targetObId);

    const baseOb =
      existingObInDb ??
      buildRentObligationFromLease({
        id: targetObId,
        propertyId: params.unit.propertyId,
        unitId: params.unit.id,
        leaseId: params.leaseId,
        tenantId: params.tenantId,
        billingCycle: cycleIso,
        dueDayOfMonth: params.unit.dueDayOfMonth || 5,
        monthlyRentRupees: params.unit.monthlyRent,
        utilityShareRupees: params.unit.utilityPending,
        maintenanceRupees: params.unit.monthlyMaintenance,
        leaseStartIso: tenant?.leaseStart,
        referenceDateIso: todayIso,
      });

    const newEntry: LedgerEntry = {
      id: paymentId,
      unitId: params.unit.id,
      propertyId: params.unit.propertyId,
      tenantId: params.tenantId || tenant?.id || undefined,
      tenantName: clampStr(tenant?.name || 'Tenant', 140),
      billingCycle: formatBillingCycleLabel(baseOb.billingCycle),
      billingCycleIso: baseOb.billingCycle,
      date: paidDateIso,
      entryType: 'Rent & Utility',
      rentAmount: cleanRent,
      utilityAmount: cleanUtility,
      totalAmount: validatedTotal,
      gstApplicable: gstBreakdown.gstApplicable,
      gstRate: gstBreakdown.gstRate,
      gstAmount: gstBreakdown.gstAmount,
      mode: params.mode,
      referenceId: clampStr(params.referenceId, 120),
      status: 'paid',
      notes: clampStr(params.notes, 500),
      entryKind: 'payment',
      receiptStatus: 'posted',
      verificationStatus: 'manual_unverified',
      submissionId: clampStr(params.submissionId, 128),
      receiptDocId,
      receiptFileName,
      recordedByName: clampStr(current.profile.name || 'Owner (Cloud)', 140),
      recordedAtIso: new Date().toISOString(),
      obligationId: baseOb.id,
    };

    const { obligation: updatedOb } = reconcileObligationWithPayments({
      obligation: baseOb,
      entries: [newEntry, ...current.ledger],
      referenceDateIso: todayIso,
    });

    const batch = writeBatch(db);
    batch.set(
      doc(db, 'users', uid, 'ledger', paymentId),
      stripUndefined({
        ...newEntry,
        ownerId: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    if (existingObInDb) {
      batch.update(
        doc(db, 'users', uid, 'obligations', updatedOb.id),
        stripUndefined({
          leaseId: updatedOb.leaseId,
          tenantId: updatedOb.tenantId,
          dueDate: updatedOb.dueDate,
          amountDue: updatedOb.amountDue,
          amountReceived: updatedOb.amountReceived,
          balance: updatedOb.balance,
          overpaymentCredit: updatedOb.overpaymentCredit,
          obligationStatus: updatedOb.obligationStatus,
          uiStatus: updatedOb.uiStatus,
          paymentCount: updatedOb.paymentCount,
          isProrated: updatedOb.isProrated,
          updatedAt: serverTimestamp(),
        })
      );
    } else {
      batch.set(
        doc(db, 'users', uid, 'obligations', updatedOb.id),
        stripUndefined({
          id: updatedOb.id,
          ownerId: uid,
          propertyId: updatedOb.propertyId,
          unitId: updatedOb.unitId,
          leaseId: updatedOb.leaseId,
          tenantId: updatedOb.tenantId,
          billingCycle: updatedOb.billingCycle,
          dueDate: updatedOb.dueDate,
          amountDue: updatedOb.amountDue,
          amountReceived: updatedOb.amountReceived,
          balance: updatedOb.balance,
          overpaymentCredit: updatedOb.overpaymentCredit,
          obligationStatus: updatedOb.obligationStatus,
          uiStatus: updatedOb.uiStatus,
          paymentCount: updatedOb.paymentCount,
          isProrated: updatedOb.isProrated,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    }

    batch.update(doc(db, 'users', uid, 'units', params.unit.id), {
      utilityPending: Math.max(0, params.unit.utilityPending - cleanUtility),
      lastPaidDate: paidDateIso,
      status: updatedOb.uiStatus,
      updatedAt: serverTimestamp(),
    });

    queueActivity(
      batch,
      uid,
      'payment.recorded',
      'payment',
      paymentId,
      `Recorded ₹${validatedTotal.toLocaleString('en-IN')}${gstBreakdown.gstApplicable ? ` (incl. ${gstBreakdown.gstRate}% GST)` : ''} (${params.mode}) for ${params.unit.unitCode}`,
      params.unit.propertyId,
      params.unit.id
    );
    await batch.commit();
    return paymentId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function reverseCloudPayment(
  uid: string,
  params: { paymentId: string; reason: string },
  current: CloudPortfolioState
): Promise<string> {
  const cleanReason = clampStr(params.reason, 400);
  if (cleanReason.length < 3) {
    throw new Error('Enter a reversal reason (at least 3 characters).');
  }
  const target = current.ledger.find((l) => l.id === params.paymentId);
  if (!target) throw new Error('Payment entry not found.');
  if (
    target.entryKind === 'expense' ||
    target.entryType === 'Maintenance Expense' ||
    target.entryType === 'Utility Bill'
  ) {
    throw new Error('Expense entries cannot be reversed as tenant rent payments.');
  }
  if (target.receiptStatus === 'reversed' || target.entryKind === 'reversal') {
    throw new Error('This payment has already been reversed.');
  }

  const reversalId = makeSecureRandomId('rev');
  const path = `users/${uid}/ledger/${reversalId}`;

  try {
    const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
    const matchedOb =
      (target.obligationId
        ? current.obligations.find((o) => o.id === target.obligationId)
        : undefined) ??
      (target.billingCycleIso
        ? current.obligations.find(
            (o) => o.unitId === target.unitId && o.billingCycle === target.billingCycleIso
          )
        : undefined);

    const reversalEntry: LedgerEntry = {
      id: reversalId,
      unitId: target.unitId,
      propertyId: target.propertyId,
      tenantId: target.tenantId,
      tenantName: clampStr(target.tenantName, 140),
      billingCycle: clampStr(target.billingCycle, 40),
      billingCycleIso: target.billingCycleIso,
      date: todayIso,
      entryType: target.entryType,
      rentAmount: -Math.abs(target.rentAmount),
      utilityAmount: -Math.abs(target.utilityAmount),
      totalAmount: -Math.abs(target.totalAmount),
      gstApplicable: target.gstApplicable,
      gstRate: target.gstRate,
      gstAmount: target.gstAmount ? -Math.abs(target.gstAmount) : undefined,
      mode: target.mode,
      referenceId: clampStr(
        target.referenceId ? `REV-${target.referenceId}` : `REV-${target.id.slice(-6)}`,
        120
      ),
      status: 'paid',
      notes: clampStr(`Reversal: ${cleanReason}`, 500),
      entryKind: 'reversal',
      receiptStatus: 'posted',
      reversesId: target.id,
      obligationId: matchedOb?.id ?? target.obligationId,
      recordedByName: clampStr(current.profile.name || 'Owner (Cloud)', 140),
      recordedAtIso: new Date().toISOString(),
    };

    const nextLedger = [
      reversalEntry,
      ...current.ledger.map((l) =>
        l.id === target.id ? { ...l, receiptStatus: 'reversed' as const } : l
      ),
    ];

    const batch = writeBatch(db);
    batch.update(doc(db, 'users', uid, 'ledger', target.id), {
      receiptStatus: 'reversed',
      updatedAt: serverTimestamp(),
    });
    batch.set(
      doc(db, 'users', uid, 'ledger', reversalId),
      stripUndefined({
        ...reversalEntry,
        ownerId: uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    let nextUnitStatus: Unit['status'] | undefined;
    if (matchedOb) {
      const { obligation: reconciledOb } = reconcileObligationWithPayments({
        obligation: matchedOb,
        entries: nextLedger,
        referenceDateIso: todayIso,
      });
      nextUnitStatus = reconciledOb.uiStatus;
      batch.update(
        doc(db, 'users', uid, 'obligations', matchedOb.id),
        stripUndefined({
          amountReceived: reconciledOb.amountReceived,
          balance: reconciledOb.balance,
          overpaymentCredit: reconciledOb.overpaymentCredit,
          obligationStatus: reconciledOb.obligationStatus,
          uiStatus: reconciledOb.uiStatus,
          paymentCount: reconciledOb.paymentCount,
          updatedAt: serverTimestamp(),
        })
      );
    }

    const restoredUtility = Math.abs(Math.round(target.utilityAmount || 0));
    const unit = current.units.find((u) => u.id === target.unitId);
    if (unit) {
      const remainingSettledPayments = nextLedger
        .filter(
          (l) =>
            l.unitId === unit.id &&
            l.entryKind === 'payment' &&
            l.receiptStatus !== 'reversed' &&
            l.totalAmount > 0
        )
        .sort((a, b) => b.date.localeCompare(a.date));
      const nextLastPaidDate = remainingSettledPayments[0]?.date ?? '';

      const unitPatch: Record<string, unknown> = {
        utilityPending: unit.utilityPending + restoredUtility,
        lastPaidDate: nextLastPaidDate,
        updatedAt: serverTimestamp(),
      };
      if (nextUnitStatus && unit.status !== 'vacant') {
        unitPatch.status = nextUnitStatus;
      }
      batch.update(doc(db, 'users', uid, 'units', unit.id), unitPatch);
    }

    queueActivity(
      batch,
      uid,
      'payment.reversed',
      'payment',
      reversalId,
      `Reversed ₹${Math.abs(target.totalAmount).toLocaleString('en-IN')} (${cleanReason})`,
      target.propertyId,
      target.unitId
    );
    await batch.commit();
    return reversalId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function addCloudExpense(
  uid: string,
  params: {
    unit: Unit;
    entryType: 'Utility Bill' | 'Maintenance Expense';
    payee: string;
    vendorCategory?: string;
    vendorCategoryComments?: string;
    amount: number;
    gstRate?: number;
    gstMode?: GstCalculationMode;
    mode: PaymentMode;
    notes: string;
  },
  current: CloudPortfolioState
): Promise<string> {
  const cleanPayee = clampStr(params.payee, 140);
  if (!cleanPayee) {
    throw new Error('Enter a payee or vendor name.');
  }
  if (!Number.isFinite(params.amount) || Math.round(params.amount) <= 0) {
    throw new Error('Expense amount must be greater than ₹0.');
  }
  const cleanCategory = params.vendorCategory ? clampStr(params.vendorCategory, 80) : undefined;
  const cleanComments = params.vendorCategoryComments
    ? clampStr(params.vendorCategoryComments, 240)
    : undefined;
  if (cleanCategory === 'Other' && (!cleanComments || cleanComments.length < 2)) {
    throw new Error('Enter category details in the comments field when "Other" is selected.');
  }

  const expenseId = makeSecureRandomId('exp');
  const path = `users/${uid}/ledger/${expenseId}`;
  try {
    const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
    const cycleIso = todayIso.slice(0, 7);
    const cleanEnteredAmount = clampNum(params.amount, 1, 100000000);
    const gstBreakdown = calculateGstBreakdown(
      cleanEnteredAmount,
      params.gstRate ?? 0,
      params.gstMode ?? 'exclusive'
    );

    const batch = writeBatch(db);
    batch.set(
      doc(db, 'users', uid, 'ledger', expenseId),
      stripUndefined({
        id: expenseId,
        ownerId: uid,
        unitId: params.unit.id,
        propertyId: params.unit.propertyId,
        tenantName: cleanPayee,
        billingCycle: formatBillingCycleLabel(cycleIso),
        billingCycleIso: cycleIso,
        date: todayIso,
        entryType: params.entryType,
        vendorCategory: cleanCategory,
        vendorCategoryComments: cleanComments,
        rentAmount: 0,
        utilityAmount: gstBreakdown.baseAmountWithoutGst,
        totalAmount: gstBreakdown.totalWithGst,
        gstApplicable: gstBreakdown.gstApplicable,
        gstRate: gstBreakdown.gstRate,
        gstAmount: gstBreakdown.gstAmount,
        mode: params.mode,
        referenceId: cleanPayee.slice(0, 32),
        status: 'paid',
        notes: clampStr(params.notes, 500),
        entryKind: 'expense',
        receiptStatus: 'posted',
        recordedByName: clampStr(current.profile.name || 'Owner (Cloud)', 140),
        recordedAtIso: new Date().toISOString(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );

    queueActivity(
      batch,
      uid,
      'expense.logged',
      'expense',
      expenseId,
      `Logged ${cleanCategory ? `${cleanCategory} · ` : ''}${params.entryType} ₹${gstBreakdown.totalWithGst.toLocaleString('en-IN')}${gstBreakdown.gstApplicable ? ` (incl. ${gstBreakdown.gstRate}% GST)` : ''} for ${params.unit.unitCode}`,
      params.unit.propertyId,
      params.unit.id
    );
    await batch.commit();
    return expenseId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateCloudExpense(
  uid: string,
  params: {
    entry: LedgerEntry;
    unit: Unit;
    entryType: 'Utility Bill' | 'Maintenance Expense';
    payee: string;
    vendorCategory?: string;
    vendorCategoryComments?: string;
    amount: number;
    gstRate?: number;
    gstMode?: GstCalculationMode;
    mode: PaymentMode;
    date: string;
    notes: string;
  }
): Promise<void> {
  const cleanPayee = clampStr(params.payee, 140);
  if (!cleanPayee) {
    throw new Error('Enter a payee or vendor name.');
  }
  if (!Number.isFinite(params.amount) || Math.round(params.amount) <= 0) {
    throw new Error('Expense amount must be greater than ₹0.');
  }
  const cleanCategory = params.vendorCategory ? clampStr(params.vendorCategory, 80) : '';
  const cleanComments =
    cleanCategory === 'Other' && params.vendorCategoryComments
      ? clampStr(params.vendorCategoryComments, 240)
      : '';
  if (cleanCategory === 'Other' && cleanComments.length < 2) {
    throw new Error('Enter category details in the comments field when "Other" is selected.');
  }

  const path = `users/${uid}/ledger/${params.entry.id}`;
  try {
    const cleanDate = normalizeDateIso(params.date);
    const cycleIso = cleanDate.slice(0, 7);
    const cleanEnteredAmount = clampNum(params.amount, 1, 100000000);
    const gstBreakdown = calculateGstBreakdown(
      cleanEnteredAmount,
      params.gstRate ?? 0,
      params.gstMode ?? 'exclusive'
    );

    const batch = writeBatch(db);
    batch.update(doc(db, 'users', uid, 'ledger', params.entry.id), {
      unitId: params.unit.id,
      propertyId: params.unit.propertyId,
      tenantName: cleanPayee,
      entryType: params.entryType,
      vendorCategory: cleanCategory,
      vendorCategoryComments: cleanComments,
      date: cleanDate,
      billingCycle: formatBillingCycleLabel(cycleIso),
      billingCycleIso: cycleIso,
      utilityAmount: gstBreakdown.baseAmountWithoutGst,
      totalAmount: gstBreakdown.totalWithGst,
      gstApplicable: gstBreakdown.gstApplicable,
      gstRate: gstBreakdown.gstRate,
      gstAmount: gstBreakdown.gstAmount,
      mode: params.mode,
      referenceId: cleanPayee.slice(0, 32),
      notes: clampStr(params.notes, 500),
      updatedAt: serverTimestamp(),
    });

    queueActivity(
      batch,
      uid,
      'expense.updated',
      'expense',
      params.entry.id,
      `Updated ${cleanCategory ? `${cleanCategory} · ` : ''}${params.entryType} to ₹${gstBreakdown.totalWithGst.toLocaleString('en-IN')}${gstBreakdown.gstApplicable ? ` (incl. ${gstBreakdown.gstRate}% GST)` : ''} (${params.unit.unitCode})`,
      params.unit.propertyId,
      params.unit.id
    );
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteCloudExpense(
  uid: string,
  entry: LedgerEntry
): Promise<void> {
  if (
    entry.entryKind !== 'expense' &&
    entry.entryType !== 'Maintenance Expense' &&
    entry.entryType !== 'Utility Bill'
  ) {
    throw new Error('Only expense entries can be deleted directly. Use Reversal for rent payments.');
  }
  const path = `users/${uid}/ledger/${entry.id}`;
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'users', uid, 'ledger', entry.id));
    queueActivity(
      batch,
      uid,
      'expense.deleted',
      'expense',
      entry.id,
      `Deleted ${entry.entryType} ₹${Math.abs(entry.totalAmount).toLocaleString('en-IN')} (${entry.tenantName})`,
      entry.propertyId
    );
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function renewCloudLease(
  uid: string,
  params: {
    unit: Unit;
    tenant: Tenant;
    nextEndDate: string;
    nextMonthlyRent: number;
  },
  current: CloudPortfolioState
): Promise<void> {
  const path = `users/${uid}/units/${params.unit.id}`;
  try {
    const cleanRent = clampNum(params.nextMonthlyRent, 0, 100000000);
    const batch = writeBatch(db);
    batch.update(doc(db, 'users', uid, 'tenants', params.tenant.id), {
      leaseEnd: clampStr(params.nextEndDate, 32),
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'users', uid, 'units', params.unit.id), {
      monthlyRent: cleanRent,
      updatedAt: serverTimestamp(),
    });
    queueUnpaidCurrentCycleObligationUpdates(batch, uid, current, {
      ...params.unit,
      monthlyRent: cleanRent,
    });
    queueActivity(
      batch,
      uid,
      'lease.renewed',
      'unit',
      params.unit.id,
      `Renewed ${params.unit.unitCode} lease until ${params.nextEndDate}`,
      params.unit.propertyId
    );
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function logCloudReminder(
  uid: string,
  params: {
    unit: Unit;
    tenant: Tenant;
    obligationId?: string;
    selectedPhone: string;
    contactLabel: string;
  }
): Promise<void> {
  const reminderId = makeSecureRandomId('rem');
  const path = `users/${uid}/reminders/${reminderId}`;
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', uid, 'reminders', reminderId), {
      id: reminderId,
      ownerId: uid,
      unitId: params.unit.id,
      tenantId: params.tenant.id,
      selectedPhoneE164: clampStr(params.selectedPhone, 32) || '+91',
      contactLabel: clampStr(params.contactLabel, 40) || 'Primary',
      messagePreview: clampStr(`WhatsApp rent reminder sent for ${params.unit.unitCode}`, 300),
      status: 'user_reported',
      reportedAtIso: new Date().toISOString(),
      createdAt: serverTimestamp(),
    });
    queueActivity(
      batch,
      uid,
      'reminder.logged',
      'unit',
      params.unit.id,
      `Logged WhatsApp reminder for ${params.tenant.name} (${params.unit.unitCode})`,
      params.unit.propertyId
    );
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

async function commitInChunks(
  ops: Array<(batch: WriteBatch) => void>,
  opType: OperationType,
  path: string
): Promise<void> {
  const CHUNK_SIZE = 350;
  for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
    const slice = ops.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const fn of slice) {
      fn(batch);
    }
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, opType, path);
    }
  }
}

export async function resetCloudApplicationData(
  uid: string,
  _current?: CloudPortfolioState
): Promise<void> {
  const subcollections = [
    'properties',
    'units',
    'tenants',
    'obligations',
    'ledger',
    'reminders',
    'activity',
    'photos',
    'attachments',
  ] as const;

  const ops: Array<(batch: WriteBatch) => void> = [];
  for (const sub of subcollections) {
    try {
      const snap = await getDocs(
        query(collection(db, 'users', uid, sub), where('ownerId', '==', uid))
      );
      for (const docSnap of snap.docs) {
        ops.push((b) => b.delete(doc(db, 'users', uid, sub, docSnap.id)));
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, `users/${uid}/${sub}`);
    }
  }
  await commitInChunks(ops, OperationType.DELETE, `users/${uid}`);
  await clearCloudAttachmentsLocally(uid);
}

function buildBackupEnvelopeCanonicalString(params: {
  format: string;
  version: number;
  exportedAtIso: string;
  saltB64: string;
  ivB64: string;
  manifest: EncryptedBackupManifest;
  ciphertextB64: string;
}): string {
  return [
    params.format,
    String(params.version),
    params.exportedAtIso,
    params.saltB64,
    params.ivB64,
    JSON.stringify(params.manifest),
    params.ciphertextB64,
  ].join('|');
}

export async function exportCloudEncryptedBackup(
  uid: string,
  password: string,
  current: CloudPortfolioState
): Promise<string> {
  if (!password || password.length < 8) {
    throw new Error('Enter a backup password of at least 8 characters.');
  }

  const exportedAtIso = new Date().toISOString();
  const allDocs = await loadAllCloudAttachmentsLocally(uid);

  const fullSnapshot: LocalVaultSnapshot = {
    version: 1,
    updatedAtIso: exportedAtIso,
    lastBackupAtIso: exportedAtIso,
    notificationPreferences: current.notificationPreferences,
    profile: current.profile,
    properties: current.properties,
    units: current.units,
    tenants: current.tenants,
    exTenants: current.exTenants,
    obligations: current.obligations,
    ledger: current.ledger,
    reminderLogs: current.reminderLogs,
    activityEvents: current.activityEvents,
    receiptDocs: allDocs,
  };

  const plaintextObj = {
    format: 'asset-track-decrypted-payload',
    version: 2,
    exportedAtIso,
    vault: fullSnapshot,
  };
  const plaintextBytes = new TextEncoder().encode(JSON.stringify(plaintextObj));
  const payloadSha256B64 = await sha256Base64(plaintextBytes);

  const saltB64 = bytesToBase64(getRandomBytes(16));
  const backupKey = await deriveAesGcmKekFromSecret({
    secret: password,
    saltB64,
    iterations: PBKDF2_BACKUP_ITERATIONS,
    usages: ['encrypt'],
  });
  const encryptedEnvelope = await encryptBytesWithKey(backupKey, plaintextBytes, AAD_BACKUP_V2);

  const manifest: EncryptedBackupManifest = {
    portfolioName: fullSnapshot.profile.name || 'My Rental Portfolio',
    propertyCount: fullSnapshot.properties.length,
    unitCount: fullSnapshot.units.length,
    tenantCount: fullSnapshot.tenants.length,
    exTenantCount: fullSnapshot.exTenants.length,
    ledgerCount: fullSnapshot.ledger.length,
    documentCount: Object.keys(allDocs).length,
    payloadSha256B64,
  };

  const envelopeSha256B64 = await sha256Base64(
    buildBackupEnvelopeCanonicalString({
      format: 'asset-track-encrypted-backup',
      version: 2,
      exportedAtIso,
      saltB64,
      ivB64: encryptedEnvelope.ivB64,
      manifest,
      ciphertextB64: encryptedEnvelope.ciphertextB64,
    })
  );

  const backupFile: EncryptedBackupFileV2 = {
    format: 'asset-track-encrypted-backup',
    version: 2,
    exportedAtIso,
    kdf: {
      name: 'PBKDF2',
      hash: 'SHA-256',
      iterations: PBKDF2_BACKUP_ITERATIONS,
      saltB64,
    },
    cipher: {
      name: 'AES-256-GCM',
      ivB64: encryptedEnvelope.ivB64,
      aad: AAD_BACKUP_V2,
      tagLength: 128,
    },
    manifest,
    envelopeSha256B64,
    ciphertextB64: encryptedEnvelope.ciphertextB64,
  };

  try {
    await updateDoc(doc(db, 'users', uid), {
      lastBackupAtIso: exportedAtIso,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
  }

  return JSON.stringify(backupFile, null, 2);
}

export async function importBackupToCloud(
  uid: string,
  rawText: string,
  password: string | undefined,
  current: CloudPortfolioState
): Promise<{ propertyCount: number; ledgerCount: number }> {
  const inspection = await inspectBackupFile(rawText);
  let vault: Partial<LocalVaultSnapshot>;

  if (inspection.kind === 'legacy_plaintext_v1') {
    const parsed = JSON.parse(rawText) as { vault?: Partial<LocalVaultSnapshot> };
    vault =
      parsed.vault && typeof parsed.vault === 'object'
        ? parsed.vault
        : (parsed as Partial<LocalVaultSnapshot>);
  } else {
    if (!password) {
      throw new Error('Enter the backup password to decrypt and restore this file.');
    }
    const parsed = JSON.parse(rawText) as EncryptedBackupFileV2;
    const backupKey = await deriveAesGcmKekFromSecret({
      secret: password,
      saltB64: parsed.kdf.saltB64,
      iterations: parsed.kdf.iterations,
      usages: ['decrypt'],
    });
    let plaintextBytes: Uint8Array;
    try {
      plaintextBytes = await decryptBytesWithKey(
        backupKey,
        {
          v: 2,
          alg: 'AES-256-GCM',
          ivB64: parsed.cipher.ivB64,
          aad: parsed.cipher.aad || AAD_BACKUP_V2,
          ciphertextB64: parsed.ciphertextB64,
        },
        AAD_BACKUP_V2
      );
    } catch {
      throw new Error('Incorrect backup password. Unable to decrypt backup file.');
    }
    const actualSha = await sha256Base64(plaintextBytes);
    if (!constantTimeEqualString(actualSha, parsed.manifest.payloadSha256B64)) {
      throw new Error('Decrypted backup failed integrity checksum verification.');
    }
    const decryptedObj = JSON.parse(new TextDecoder().decode(plaintextBytes)) as {
      vault?: Partial<LocalVaultSnapshot>;
    };
    if (!decryptedObj.vault || decryptedObj.vault.version !== 1) {
      throw new Error('Unsupported decrypted backup structure.');
    }
    vault = decryptedObj.vault;
  }

  await resetCloudApplicationData(uid, current);

  const restoredProps = Array.isArray(vault.properties) ? vault.properties : [];
  const restoredUnits = Array.isArray(vault.units) ? vault.units : [];
  const restoredTenants = Array.isArray(vault.tenants) ? vault.tenants : [];
  const restoredExTenants = Array.isArray(vault.exTenants) ? vault.exTenants : [];
  const restoredObs = Array.isArray(vault.obligations) ? vault.obligations : [];
  const restoredLedger = Array.isArray(vault.ledger) ? vault.ledger : [];
  const restoredReminders = Array.isArray(vault.reminderLogs) ? vault.reminderLogs : [];

  // 1. Update workspace profile first
  try {
    const workspacePatch: Record<string, unknown> = {
      name: clampStr(vault.profile?.name, 140) || current.profile.name || 'My Rental Portfolio',
      upiId: clampStr(vault.profile?.upiId, 120),
      pan: clampStr((vault.profile?.pan ?? '').toUpperCase(), 24),
      gstin: clampStr(formatGstinInput(vault.profile?.gstin ?? ''), 20),
      gstLegalName: clampStr(vault.profile?.gstLegalName ?? '', 140),
      defaultGstRate: normalizeGstRate(vault.profile?.defaultGstRate ?? 0),
      lastBackupAtIso: new Date().toISOString(),
      updatedAt: serverTimestamp(),
    };
    if (vault.notificationPreferences) {
      workspacePatch.notificationPreferences = {
        enabled: Boolean(vault.notificationPreferences.enabled),
        rentDueAlerts: Boolean(vault.notificationPreferences.rentDueAlerts),
        overdueAlerts: Boolean(vault.notificationPreferences.overdueAlerts),
        leaseExpiryAlerts: Boolean(vault.notificationPreferences.leaseExpiryAlerts),
        reminderHour: clampNum(vault.notificationPreferences.reminderHour, 0, 23),
      };
    }
    await updateDoc(doc(db, 'users', uid), workspacePatch);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
  }

  // 2. Write properties first so unit parent existence check always passes
  const propIdMap = new Map<string, string>();
  const propOps: Array<(batch: WriteBatch) => void> = [];
  for (const p of restoredProps) {
    const cleanId = sanitizeId(p.id, 'prop');
    propIdMap.set(p.id, cleanId);
    const propType =
      p.propertyType === 'Commercial' || p.propertyType === 'Mixed-Use'
        ? p.propertyType
        : 'Residential';
    const rawImageUrl = clampStr(p.imageUrl, 500);
    const safeImageUrl = /^https:\/\//i.test(rawImageUrl) ? rawImageUrl : '';
    const safeGoogleMapsUrl = normalizeGoogleMapsUrl(p.googleMapsUrl);
    propOps.push((b) =>
      b.set(
        doc(db, 'users', uid, 'properties', cleanId),
        stripUndefined({
          id: cleanId,
          ownerId: uid,
          name: clampStr(p.name, 140) || 'Property',
          locality: clampStr(p.locality, 120),
          city: clampStr(p.city, 80) || 'Bengaluru',
          address: clampStr(p.address, 320),
          googleMapsUrl: safeGoogleMapsUrl || undefined,
          imageUrl: safeImageUrl,
          propertyType: propType,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      )
    );
  }
  await commitInChunks(propOps, OperationType.CREATE, `users/${uid}/properties`);

  // 3. Write units, tenants, obligations, ledger, reminders
  const unitIdMap = new Map<string, string>();
  const tenantIdMap = new Map<string, string>();
  for (const t of [...restoredTenants, ...restoredExTenants]) {
    tenantIdMap.set(t.id, sanitizeId(t.id, 'tenant'));
  }

  const secondaryOps: Array<(batch: WriteBatch) => void> = [];
  for (const u of restoredUnits) {
    const mappedPropId = propIdMap.get(u.propertyId);
    if (!mappedPropId) continue;
    const cleanId = sanitizeId(u.id, 'unit');
    unitIdMap.set(u.id, cleanId);
    const mappedTenantId = u.tenantId ? tenantIdMap.get(u.tenantId) ?? sanitizeId(u.tenantId, 'tenant') : null;
    const validStatus =
      u.status === 'paid' || u.status === 'due_soon' || u.status === 'overdue' || u.status === 'vacant'
        ? u.status
        : 'vacant';

    secondaryOps.push((b) =>
      b.set(
        doc(db, 'users', uid, 'units', cleanId),
        stripUndefined({
          id: cleanId,
          ownerId: uid,
          propertyId: mappedPropId,
          unitCode: clampStr(u.unitCode, 60) || 'UNIT-1',
          title: clampStr(u.title, 140) || 'Rental Unit',
          monthlyRent: clampNum(u.monthlyRent, 0, 100000000),
          monthlyMaintenance: clampNum(u.monthlyMaintenance, 0, 100000000),
          utilityPending: clampNum(u.utilityPending, 0, 100000000),
          meterNumber: clampStr(u.meterNumber, 80),
          securityDeposit: clampNum(u.securityDeposit, 0, 1000000000),
          dueDayOfMonth: clampNum(u.dueDayOfMonth || 5, 1, 31),
          status: validStatus,
          tenantId: mappedTenantId,
          activeLeaseId: u.activeLeaseId ? clampStr(u.activeLeaseId, 128) : undefined,
          lastPaidDate: u.lastPaidDate ? clampStr(u.lastPaidDate, 32) : undefined,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      )
    );
  }

  for (const t of [...restoredTenants, ...restoredExTenants]) {
    const cleanId = tenantIdMap.get(t.id) ?? sanitizeId(t.id, 'tenant');
    const isEx = t.status === 'ex_tenant' || restoredExTenants.includes(t);
    const mappedUnitId = t.unitId ? unitIdMap.get(t.unitId) ?? '' : '';
    const contacts = Array.isArray(t.contactNumbers)
      ? t.contactNumbers.slice(0, 5).map((c) => ({
          id: clampStr(c.id, 40) || 'primary',
          label:
            c.label === 'WhatsApp' || c.label === 'Alternate' || c.label === 'Emergency'
              ? c.label
              : ('Primary' as const),
          phoneE164: clampStr(c.phoneE164, 32) || '+91',
          isPrimary: Boolean(c.isPrimary),
        }))
      : undefined;

    secondaryOps.push((b) =>
      b.set(
        doc(db, 'users', uid, 'tenants', cleanId),
        stripUndefined({
          id: cleanId,
          ownerId: uid,
          name: clampStr(t.name, 140) || 'Tenant',
          phone: clampStr(t.phone, 24),
          contactNumbers: contacts,
          email: clampStr(t.email, 160),
          panNumber: clampStr(t.panNumber, 24),
          occupation: clampStr(t.occupation, 120),
          unitId: isEx ? '' : mappedUnitId,
          leaseStart: clampStr(t.leaseStart, 32),
          leaseEnd: clampStr(t.leaseEnd, 32),
          escalationPercent: clampNum(t.escalationPercent, 0, 100),
          gstRate: t.gstRate !== undefined ? normalizeGstRate(t.gstRate) : undefined,
          gstMode: t.gstMode !== undefined ? normalizeGstCalculationMode(t.gstMode) : undefined,
          status: isEx ? 'ex_tenant' : 'active',
          agreementDocId: t.agreementDocId ? clampStr(t.agreementDocId, 128) : undefined,
          agreementFileName: t.agreementFileName ? clampStr(t.agreementFileName, 200) : undefined,
          idProofDocId: t.idProofDocId ? clampStr(t.idProofDocId, 128) : undefined,
          idProofFileName: t.idProofFileName ? clampStr(t.idProofFileName, 200) : undefined,
          vacatedAtIso: t.vacatedAtIso ? clampStr(t.vacatedAtIso, 64) : undefined,
          lastUnitId: t.lastUnitId ? clampStr(t.lastUnitId, 128) : undefined,
          lastUnitCode: t.lastUnitCode ? clampStr(t.lastUnitCode, 60) : undefined,
          lastPropertyName: t.lastPropertyName ? clampStr(t.lastPropertyName, 140) : undefined,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      )
    );
  }

  for (const o of restoredObs) {
    const cleanId = sanitizeId(o.id, 'ob');
    const mappedPropId = propIdMap.get(o.propertyId) ?? sanitizeId(o.propertyId, 'prop');
    const mappedUnitId = unitIdMap.get(o.unitId) ?? sanitizeId(o.unitId, 'unit');
    const mappedTenantId = tenantIdMap.get(o.tenantId) ?? sanitizeId(o.tenantId, 'tenant');

    secondaryOps.push((b) =>
      b.set(
        doc(db, 'users', uid, 'obligations', cleanId),
        stripUndefined({
          id: cleanId,
          ownerId: uid,
          propertyId: mappedPropId,
          unitId: mappedUnitId,
          leaseId: clampStr(o.leaseId, 128) || `lease_${mappedUnitId}`,
          tenantId: mappedTenantId,
          billingCycle: normalizeCycleIso(o.billingCycle),
          dueDate: normalizeDateIso(o.dueDate),
          amountDue: clampNum(o.amountDue, 0, 100000000),
          amountReceived: clampNum(o.amountReceived, 0, 100000000),
          balance: clampNum(o.balance, 0, 100000000),
          overpaymentCredit: clampNum(o.overpaymentCredit, 0, 100000000),
          obligationStatus: o.obligationStatus || 'due',
          uiStatus: o.uiStatus || 'due_soon',
          paymentCount: clampNum(o.paymentCount, 0, 10000),
          isProrated: typeof o.isProrated === 'boolean' ? o.isProrated : undefined,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      )
    );
  }

  for (const l of restoredLedger) {
    const cleanId = sanitizeId(l.id, 'pay');
    const mappedPropId = propIdMap.get(l.propertyId) ?? sanitizeId(l.propertyId, 'prop');
    const mappedUnitId = unitIdMap.get(l.unitId) ?? sanitizeId(l.unitId, 'unit');
    const entryType =
      l.entryType === 'Utility Bill' ||
      l.entryType === 'Maintenance Expense' ||
      l.entryType === 'Advance Rent'
        ? l.entryType
        : 'Rent & Utility';
    const validStatus =
      l.status === 'paid' || l.status === 'due_soon' || l.status === 'overdue' || l.status === 'vacant'
        ? l.status
        : 'paid';

    secondaryOps.push((b) =>
      b.set(
        doc(db, 'users', uid, 'ledger', cleanId),
        stripUndefined({
          id: cleanId,
          ownerId: uid,
          unitId: mappedUnitId,
          propertyId: mappedPropId,
          tenantId: l.tenantId ? tenantIdMap.get(l.tenantId) ?? sanitizeId(l.tenantId, 'tenant') : undefined,
          tenantName: clampStr(l.tenantName, 140) || 'Tenant',
          billingCycle: clampStr(l.billingCycle, 40) || formatBillingCycleLabel(normalizeCycleIso(l.billingCycleIso)),
          billingCycleIso: l.billingCycleIso ? clampStr(l.billingCycleIso, 16) : undefined,
          date: normalizeDateIso(l.date),
          entryType,
          vendorCategory: l.vendorCategory ? clampStr(l.vendorCategory, 80) : undefined,
          vendorCategoryComments: l.vendorCategoryComments
            ? clampStr(l.vendorCategoryComments, 240)
            : undefined,
          rentAmount: clampNum(l.rentAmount, -100000000, 100000000),
          utilityAmount: clampNum(l.utilityAmount, -100000000, 100000000),
          totalAmount: clampNum(l.totalAmount, -100000000, 100000000),
          gstApplicable: typeof l.gstApplicable === 'boolean' ? l.gstApplicable : undefined,
          gstRate:
            typeof l.gstRate === 'number' ? clampNum(l.gstRate, 0, 28) : undefined,
          gstAmount:
            typeof l.gstAmount === 'number'
              ? clampNum(l.gstAmount, -100000000, 100000000)
              : undefined,
          mode: clampStr(l.mode, 40) || 'UPI',
          referenceId: clampStr(l.referenceId, 120),
          status: validStatus,
          notes: l.notes ? clampStr(l.notes, 500) : undefined,
          entryKind: l.entryKind,
          receiptStatus: l.receiptStatus,
          verificationStatus: l.verificationStatus,
          submissionId: l.submissionId ? clampStr(l.submissionId, 128) : undefined,
          receiptDocId: l.receiptDocId ? clampStr(l.receiptDocId, 128) : undefined,
          receiptFileName: l.receiptFileName ? clampStr(l.receiptFileName, 200) : undefined,
          recordedByName: l.recordedByName ? clampStr(l.recordedByName, 140) : undefined,
          recordedAtIso: l.recordedAtIso ? clampStr(l.recordedAtIso, 64) : undefined,
          reversesId: l.reversesId ? clampStr(l.reversesId, 128) : undefined,
          obligationId: l.obligationId ? clampStr(l.obligationId, 128) : undefined,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      )
    );
  }

  for (const r of restoredReminders) {
    const cleanId = sanitizeId(r.id, 'rem');
    secondaryOps.push((b) =>
      b.set(doc(db, 'users', uid, 'reminders', cleanId), {
        id: cleanId,
        ownerId: uid,
        unitId: unitIdMap.get(r.unitId) ?? sanitizeId(r.unitId, 'unit'),
        tenantId: tenantIdMap.get(r.tenantId) ?? sanitizeId(r.tenantId, 'tenant'),
        selectedPhoneE164: clampStr(r.selectedPhoneE164, 32) || '+91',
        contactLabel: clampStr(r.contactLabel, 40) || 'Primary',
        messagePreview: clampStr(r.messagePreview, 300) || 'WhatsApp reminder',
        status: 'user_reported',
        reportedAtIso: clampStr(r.reportedAtIso, 64) || new Date().toISOString(),
        createdAt: serverTimestamp(),
      })
    );
  }

  const auditItem = buildActivityPayload(
    uid,
    'cloud.backup_restored',
    'workspace',
    uid,
    `Restored ${restoredProps.length} estates & ${restoredLedger.length} ledger entries into Cloud`
  );
  secondaryOps.push((b) =>
    b.set(doc(db, 'users', uid, 'activity', auditItem.id), auditItem.data)
  );

  await commitInChunks(secondaryOps, OperationType.CREATE, `users/${uid}`);

  if (vault.receiptDocs && typeof vault.receiptDocs === 'object' && hasIndexedDb()) {
    for (const rec of Object.values(vault.receiptDocs)) {
      if (rec?.docId && rec.dataUrl) {
        await idbPut(
          STORE_ENCRYPTED_DOCS,
          `${CLOUD_DOC_KEY_PREFIX}${uid}:${rec.docId}`,
          rec
        ).catch(() => {});
      }
    }
  }

  return {
    propertyCount: restoredProps.length,
    ledgerCount: restoredLedger.length,
  };
}
