import {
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
  LandlordProfile,
  LedgerEntry,
  LocalNotificationPreferences,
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
  AAD_BACKUP_V2,
  AAD_DOC_PREFIX,
  AAD_VAULT_STATE,
  AesGcmEnvelope,
  base64ToBytes,
  bytesToBase64,
  constantTimeEqualString,
  decryptBytesWithKey,
  decryptJsonWithKey,
  deriveAesGcmKekFromSecret,
  encryptBytesWithKey,
  encryptJsonWithKey,
  getRandomBytes,
  hasActiveSessionDek,
  makeSecureRandomId,
  PBKDF2_BACKUP_ITERATIONS,
  requireActiveSessionDek,
  sha256Base64,
  toArrayBuffer,
} from './cryptoVault';
import { purgeLegacyAuthLocalStorage } from './localAuth';
import {
  checkStorageQuotaForWrite,
  ENCRYPTED_VAULT_RECORD_KEY,
  hasIndexedDb,
  idbClearStore,
  idbDelete,
  idbGet,
  idbGetAllKeys,
  idbPut,
  idbPutBatch,
  LEGACY_VAULT_RECORD_KEY,
  MIGRATION_STATUS_KEY,
  requireIndexedDb,
  STORE_ENCRYPTED_DOCS,
  STORE_VAULT_STATE,
  withVaultWriteLock,
} from './vaultDb';

export interface LocalReceiptDocument {
  docId: string;
  fileName: string;
  mimeType: string;
  byteSize: number;
  dataUrl: string;
  createdAtIso: string;
}

export interface LocalVaultSnapshot {
  version: 1;
  updatedAtIso: string;
  lastBackupAtIso?: string;
  notificationPreferences?: LocalNotificationPreferences;
  profile: LandlordProfile;
  properties: Property[];
  units: Unit[];
  tenants: Tenant[];
  exTenants: Tenant[];
  obligations: RentObligation[];
  ledger: LedgerEntry[];
  reminderLogs: ReminderLogEntry[];
  activityEvents: ActivityAuditRecord[];
  receiptDocs: Record<string, LocalReceiptDocument>;
}

interface EncryptedVaultRecord {
  format: 'asset-track-vault';
  version: 2;
  updatedAtIso: string;
  envelope: AesGcmEnvelope;
}

export interface VaultMigrationStatus {
  state: 'idle' | 'in_progress' | 'verified' | 'error';
  startedAtIso?: string;
  completedAtIso?: string;
  migratedDocuments: number;
  totalDocuments: number;
  lastError?: string;
}

export interface EncryptedBackupManifest {
  portfolioName: string;
  propertyCount: number;
  unitCount: number;
  tenantCount: number;
  exTenantCount: number;
  ledgerCount: number;
  documentCount: number;
  payloadSha256B64: string;
}

export interface EncryptedBackupFileV2 {
  format: 'asset-track-encrypted-backup';
  version: 2;
  exportedAtIso: string;
  kdf: {
    name: 'PBKDF2';
    hash: 'SHA-256';
    iterations: number;
    saltB64: string;
  };
  cipher: {
    name: 'AES-256-GCM';
    ivB64: string;
    aad: string;
    tagLength: 128;
  };
  manifest: EncryptedBackupManifest;
  envelopeSha256B64: string;
  ciphertextB64: string;
}

export type InspectedBackupInfo =
  | {
      kind: 'encrypted_v2';
      exportedAtIso: string;
      manifest: EncryptedBackupManifest;
    }
  | {
      kind: 'legacy_plaintext_v1';
      exportedAtIso?: string;
      portfolioName: string;
      propertyCount: number;
      unitCount: number;
      tenantCount: number;
      ledgerCount: number;
      documentCount: number;
    };

const LEGACY_FALLBACK_STORAGE_KEY = 'asset_track_vault_fallback_v1';

const DEFAULT_SNAPSHOT: LocalVaultSnapshot = {
  version: 1,
  updatedAtIso: new Date(0).toISOString(),
  profile: {
    name: 'My Rental Portfolio',
    upiId: '',
  },
  properties: [],
  units: [],
  tenants: [],
  exTenants: [],
  obligations: [],
  ledger: [],
  reminderLogs: [],
  activityEvents: [],
  receiptDocs: {},
};

let memorySnapshot: LocalVaultSnapshot | null = null;
const listeners = new Set<(snapshot: LocalVaultSnapshot) => void>();

function cloneSnapshot(s: LocalVaultSnapshot): LocalVaultSnapshot {
  return JSON.parse(JSON.stringify(s)) as LocalVaultSnapshot;
}

function normalizeSnapshot(val: Partial<LocalVaultSnapshot> | null | undefined): LocalVaultSnapshot {
  if (val && val.version === 1) {
    return {
      ...cloneSnapshot(DEFAULT_SNAPSHOT),
      ...val,
      ...(val.lastBackupAtIso ? { lastBackupAtIso: val.lastBackupAtIso } : {}),
      ...(val.notificationPreferences
        ? { notificationPreferences: val.notificationPreferences }
        : {}),
      profile: {
        name: val.profile?.name || DEFAULT_SNAPSHOT.profile.name,
        upiId: val.profile?.upiId || '',
      },
      properties: Array.isArray(val.properties) ? val.properties : [],
      units: Array.isArray(val.units) ? val.units : [],
      tenants: Array.isArray(val.tenants) ? val.tenants : [],
      exTenants: Array.isArray(val.exTenants) ? val.exTenants : [],
      obligations: Array.isArray(val.obligations) ? val.obligations : [],
      ledger: Array.isArray(val.ledger) ? val.ledger : [],
      reminderLogs: Array.isArray(val.reminderLogs) ? val.reminderLogs : [],
      activityEvents: Array.isArray(val.activityEvents) ? val.activityEvents : [],
      receiptDocs:
        val.receiptDocs && typeof val.receiptDocs === 'object' ? val.receiptDocs : {},
    };
  }
  return cloneSnapshot(DEFAULT_SNAPSHOT);
}

function readLegacyFallbackStorageOnce(): LocalVaultSnapshot | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(LEGACY_FALLBACK_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<LocalVaultSnapshot>;
        if (parsed && parsed.version === 1) {
          return normalizeSnapshot(parsed);
        }
      }
    }
  } catch {
    // ignore invalid legacy JSON
  }
  return null;
}

function removeLegacyFallbackStorage(): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(LEGACY_FALLBACK_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

function makeSafeId(prefix: string): string {
  return makeSecureRandomId(prefix);
}

function billingCycleFromIso(dateIso: string): string {
  if (/^\d{4}-\d{2}/.test(dateIso)) return dateIso.slice(0, 7);
  return toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata').slice(0, 7);
}

function stripDocsForCoreSnapshot(snapshot: LocalVaultSnapshot): LocalVaultSnapshot {
  return {
    ...snapshot,
    receiptDocs: {},
  };
}

export function clearInMemoryVaultCache(): void {
  memorySnapshot = null;
}

async function readEncryptedSnapshotFromStorage(): Promise<LocalVaultSnapshot> {
  requireIndexedDb();
  const dek = requireActiveSessionDek();

  const encryptedRecord = await idbGet<EncryptedVaultRecord>(
    STORE_VAULT_STATE,
    ENCRYPTED_VAULT_RECORD_KEY
  );

  if (encryptedRecord && encryptedRecord.format === 'asset-track-vault' && encryptedRecord.version === 2) {
    const decrypted = await decryptJsonWithKey<Partial<LocalVaultSnapshot>>(
      dek,
      encryptedRecord.envelope,
      AAD_VAULT_STATE
    );
    const normalized = normalizeSnapshot(decrypted);
    memorySnapshot = cloneSnapshot(normalized);
    return normalized;
  }

  // Fresh workspace that hasn't written encrypted snapshot yet
  const fresh = cloneSnapshot(DEFAULT_SNAPSHOT);
  memorySnapshot = cloneSnapshot(fresh);
  return fresh;
}

async function writeEncryptedSnapshotToStorage(
  snapshot: LocalVaultSnapshot,
  extraEncryptedDocs: LocalReceiptDocument[] = []
): Promise<LocalVaultSnapshot> {
  requireIndexedDb();
  const dek = requireActiveSessionDek();

  const withStatuses = recomputeAllUnitStatuses({
    ...snapshot,
    updatedAtIso: new Date().toISOString(),
  });

  // Any inline receiptDocs still present on snapshot get separated & encrypted into STORE_ENCRYPTED_DOCS
  const inlineDocs = Object.values(withStatuses.receiptDocs || {});
  const docsToPersistMap = new Map<string, LocalReceiptDocument>();
  for (const d of inlineDocs) {
    docsToPersistMap.set(d.docId, d);
  }
  for (const d of extraEncryptedDocs) {
    docsToPersistMap.set(d.docId, d);
  }

  const coreSnapshot = stripDocsForCoreSnapshot(withStatuses);
  const coreJsonBytesEst = JSON.stringify(coreSnapshot).length;
  let docsBytesEst = 0;
  for (const d of docsToPersistMap.values()) {
    docsBytesEst += d.byteSize + 512;
  }

  // Account for ~1.4x base64/AES envelope overhead
  await checkStorageQuotaForWrite(Math.ceil((coreJsonBytesEst + docsBytesEst) * 1.4));

  const vaultEnvelope = await encryptJsonWithKey(dek, coreSnapshot, AAD_VAULT_STATE);
  const record: EncryptedVaultRecord = {
    format: 'asset-track-vault',
    version: 2,
    updatedAtIso: withStatuses.updatedAtIso,
    envelope: vaultEnvelope,
  };

  const batchOps: Array<{ storeName: string; key: string; value: unknown }> = [
    {
      storeName: STORE_VAULT_STATE,
      key: ENCRYPTED_VAULT_RECORD_KEY,
      value: record,
    },
  ];

  for (const doc of docsToPersistMap.values()) {
    const docEnvelope = await encryptJsonWithKey(
      dek,
      doc,
      `${AAD_DOC_PREFIX}${doc.docId}`
    );
    batchOps.push({
      storeName: STORE_ENCRYPTED_DOCS,
      key: doc.docId,
      value: docEnvelope,
    });
  }

  await idbPutBatch(batchOps);
  memorySnapshot = cloneSnapshot(coreSnapshot);

  const broadcast = cloneSnapshot(coreSnapshot);
  listeners.forEach((cb) => cb(broadcast));
  return coreSnapshot;
}

async function computeSnapshotVerificationSummary(
  snapshot: LocalVaultSnapshot,
  docIds: string[]
): Promise<{ counts: Record<string, number>; digestB64: string }> {
  const counts = {
    properties: snapshot.properties.length,
    units: snapshot.units.length,
    tenants: snapshot.tenants.length,
    exTenants: snapshot.exTenants.length,
    obligations: snapshot.obligations.length,
    ledger: snapshot.ledger.length,
    reminderLogs: snapshot.reminderLogs.length,
    activityEvents: snapshot.activityEvents.length,
    documents: docIds.length,
  };
  const digestB64 = await sha256Base64(
    JSON.stringify({
      counts,
      profileName: snapshot.profile.name,
      propertyIds: snapshot.properties.map((p) => p.id).sort(),
      unitIds: snapshot.units.map((u) => u.id).sort(),
      ledgerIds: snapshot.ledger.map((l) => l.id).sort(),
      docIds: [...docIds].sort(),
    })
  );
  return { counts, digestB64 };
}

export async function getVaultMigrationStatus(): Promise<VaultMigrationStatus> {
  if (!hasIndexedDb()) {
    return { state: 'idle', migratedDocuments: 0, totalDocuments: 0 };
  }
  const status = await idbGet<VaultMigrationStatus>(STORE_VAULT_STATE, MIGRATION_STATUS_KEY).catch(
    () => null
  );
  return status ?? { state: 'idle', migratedDocuments: 0, totalDocuments: 0 };
}

export async function detectPendingLegacyVaultData(): Promise<{
  hasLegacyIdb: boolean;
  hasLegacyLocalStorage: boolean;
  requiresMigration: boolean;
}> {
  const hasLegacyLocalStorage = readLegacyFallbackStorageOnce() !== null;
  let hasLegacyIdb = false;
  if (hasIndexedDb()) {
    const legacyRec = await idbGet<Partial<LocalVaultSnapshot>>(
      STORE_VAULT_STATE,
      LEGACY_VAULT_RECORD_KEY
    ).catch(() => null);
    hasLegacyIdb = Boolean(legacyRec && legacyRec.version === 1);
  }
  return {
    hasLegacyIdb,
    hasLegacyLocalStorage,
    requiresMigration: hasLegacyIdb || hasLegacyLocalStorage,
  };
}

/**
 * Phase 2: Atomic, idempotent, verifiable migration from v1 plaintext storage
 * (IndexedDB 'primary_vault' and/or legacy localStorage fallback) into AES-256-GCM
 * encrypted v2 vault_state & encrypted_docs stores.
 * Legacy plaintext records are NEVER deleted until full read-back verification passes.
 */
export async function runVaultMigrationToEncryptedV2(): Promise<{
  migrated: boolean;
  status: VaultMigrationStatus;
}> {
  return withVaultWriteLock(async () => {
    requireIndexedDb();
    const dek = requireActiveSessionDek();

    const legacyFromIdb = await idbGet<Partial<LocalVaultSnapshot>>(
      STORE_VAULT_STATE,
      LEGACY_VAULT_RECORD_KEY
    );
    const legacyFromLocal = readLegacyFallbackStorageOnce();
    const sourceRaw =
      legacyFromIdb && legacyFromIdb.version === 1
        ? normalizeSnapshot(legacyFromIdb)
        : legacyFromLocal;

    if (!sourceRaw) {
      const existingStatus = await getVaultMigrationStatus();
      return { migrated: false, status: existingStatus };
    }

    const sourceDocs = Object.values(sourceRaw.receiptDocs || {});
    const startedAtIso = new Date().toISOString();
    await idbPut<VaultMigrationStatus>(STORE_VAULT_STATE, MIGRATION_STATUS_KEY, {
      state: 'in_progress',
      startedAtIso,
      migratedDocuments: 0,
      totalDocuments: sourceDocs.length,
    });

    try {
      const expected = await computeSnapshotVerificationSummary(
        sourceRaw,
        sourceDocs.map((d) => d.docId)
      );

      // Idempotent check: if v2 encrypted data already matches expected digest (e.g. crash before cleanup)
      let alreadyEncryptedAndValid = false;
      const existingV2 = await idbGet<EncryptedVaultRecord>(
        STORE_VAULT_STATE,
        ENCRYPTED_VAULT_RECORD_KEY
      ).catch(() => null);

      if (existingV2?.envelope) {
        try {
          const decryptedV2 = normalizeSnapshot(
            await decryptJsonWithKey<Partial<LocalVaultSnapshot>>(
              dek,
              existingV2.envelope,
              AAD_VAULT_STATE
            )
          );
          let docsValid = true;
          for (const doc of sourceDocs) {
            const docEnv = await idbGet<AesGcmEnvelope>(STORE_ENCRYPTED_DOCS, doc.docId);
            if (!docEnv) {
              docsValid = false;
              break;
            }
            const decDoc = await decryptJsonWithKey<LocalReceiptDocument>(
              dek,
              docEnv,
              `${AAD_DOC_PREFIX}${doc.docId}`
            );
            if (decDoc.docId !== doc.docId) {
              docsValid = false;
              break;
            }
          }
          if (docsValid) {
            const actualSummary = await computeSnapshotVerificationSummary(
              decryptedV2,
              sourceDocs.map((d) => d.docId)
            );
            const v2PropIds = new Set(decryptedV2.properties.map((p) => p.id));
            const v2UnitIds = new Set(decryptedV2.units.map((u) => u.id));
            const v2TenantIds = new Set(decryptedV2.tenants.map((t) => t.id));
            const v2LedgerIds = new Set(decryptedV2.ledger.map((l) => l.id));
            const isVerifiedSuperset =
              sourceRaw.properties.every((p) => v2PropIds.has(p.id)) &&
              sourceRaw.units.every((u) => v2UnitIds.has(u.id)) &&
              sourceRaw.tenants.every((t) => v2TenantIds.has(t.id)) &&
              sourceRaw.ledger.every((l) => v2LedgerIds.has(l.id));
            if (actualSummary.digestB64 === expected.digestB64 || isVerifiedSuperset) {
              alreadyEncryptedAndValid = true;
            }
          }
        } catch {
          alreadyEncryptedAndValid = false;
        }
      }

      if (!alreadyEncryptedAndValid) {
        await writeEncryptedSnapshotToStorage(sourceRaw, sourceDocs);
      }

      // Mandatory read-back verification before touching legacy plaintext
      const verifyRecord = await idbGet<EncryptedVaultRecord>(
        STORE_VAULT_STATE,
        ENCRYPTED_VAULT_RECORD_KEY
      );
      if (!verifyRecord?.envelope) {
        throw new Error('Encrypted vault record missing during post-migration verification.');
      }
      const verifiedSnapshot = normalizeSnapshot(
        await decryptJsonWithKey<Partial<LocalVaultSnapshot>>(
          dek,
          verifyRecord.envelope,
          AAD_VAULT_STATE
        )
      );

      let verifiedDocsCount = 0;
      for (const doc of sourceDocs) {
        const encDoc = await idbGet<AesGcmEnvelope>(STORE_ENCRYPTED_DOCS, doc.docId);
        if (!encDoc) {
          throw new Error(`Encrypted document "${doc.fileName}" missing after migration write.`);
        }
        const decDoc = await decryptJsonWithKey<LocalReceiptDocument>(
          dek,
          encDoc,
          `${AAD_DOC_PREFIX}${doc.docId}`
        );
        if (decDoc.docId !== doc.docId || decDoc.dataUrl !== doc.dataUrl) {
          throw new Error(`Encrypted document integrity mismatch for "${doc.fileName}".`);
        }
        verifiedDocsCount += 1;
      }

      if (!alreadyEncryptedAndValid) {
        const verifiedSummary = await computeSnapshotVerificationSummary(
          verifiedSnapshot,
          sourceDocs.map((d) => d.docId)
        );
        if (verifiedSummary.digestB64 !== expected.digestB64) {
          throw new Error('Migrated record counts or checksum did not match original vault.');
        }
      }

      const completedStatus: VaultMigrationStatus = {
        state: 'verified',
        startedAtIso,
        completedAtIso: new Date().toISOString(),
        migratedDocuments: verifiedDocsCount,
        totalDocuments: sourceDocs.length,
      };
      await idbPut(STORE_VAULT_STATE, MIGRATION_STATUS_KEY, completedStatus);

      // Safe to purge original plaintext only now that verification passed 100%
      await idbDelete(STORE_VAULT_STATE, LEGACY_VAULT_RECORD_KEY).catch(() => {});
      removeLegacyFallbackStorage();
      purgeLegacyAuthLocalStorage();

      return { migrated: true, status: completedStatus };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Migration failed unexpectedly.';
      const errorStatus: VaultMigrationStatus = {
        state: 'error',
        startedAtIso,
        migratedDocuments: 0,
        totalDocuments: sourceDocs.length,
        lastError: message,
      };
      await idbPut(STORE_VAULT_STATE, MIGRATION_STATUS_KEY, errorStatus).catch(() => {});
      throw new Error(`Encrypted storage migration failed safely (original data preserved): ${message}`);
    }
  });
}

function recomputeAllUnitStatuses(snapshot: LocalVaultSnapshot): LocalVaultSnapshot {
  const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
  const currentCycle = todayIso.slice(0, 7);
  const tenantsById = new Map(snapshot.tenants.map((t) => [t.id, t]));

  const nextUnits: Unit[] = snapshot.units.map((u) => {
    const unitObs = snapshot.obligations.filter((o) => o.unitId === u.id);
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

    // Security deposit is strictly excluded from rent dues.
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

    const unitPayments = snapshot.ledger
      .filter(
        (l) =>
          l.unitId === u.id &&
          l.entryKind === 'payment' &&
          l.receiptStatus !== 'reversed' &&
          l.totalAmount > 0
      )
      .sort((a, b) => b.date.localeCompare(a.date));
    const latestPaidDate = unitPayments[0]?.date;

    return {
      ...u,
      status: evalRes.uiStatus,
      dueInDays,
      overdueDays,
      vacantDays: undefined,
      lastPaidDate: latestPaidDate,
      activeLeaseId: u.activeLeaseId || (tenant ? `lease_${u.id}_${tenant.id}` : undefined),
    };
  });

  return {
    ...snapshot,
    units: nextUnits,
  };
}

function appendAudit(
  snapshot: LocalVaultSnapshot,
  action: string,
  targetType: string,
  targetId: string,
  summary: string,
  propertyId?: string
): ActivityAuditRecord[] {
  const evt: ActivityAuditRecord = {
    id: makeSafeId('evt'),
    action,
    targetType,
    targetId,
    summary,
    actorUid: 'local_device_owner',
    ...(propertyId ? { propertyId } : {}),
    createdAtIso: new Date().toISOString(),
  };
  return [evt, ...snapshot.activityEvents].slice(0, 200);
}

export function subscribeLocalVault(
  onSnapshot: (snapshot: LocalVaultSnapshot) => void,
  onError?: (err: Error) => void
): () => void {
  let active = true;
  const wrapped = (snap: LocalVaultSnapshot) => {
    if (active) onSnapshot(snap);
  };
  listeners.add(wrapped);

  readEncryptedSnapshotFromStorage()
    .then((snap) => {
      const normalized = recomputeAllUnitStatuses(snap);
      memorySnapshot = cloneSnapshot(normalized);
      if (active) onSnapshot(normalized);
    })
    .catch((err) => {
      if (active && onError) {
        onError(err instanceof Error ? err : new Error('Failed to decrypt local vault'));
      }
    });

  return () => {
    active = false;
    listeners.delete(wrapped);
  };
}

export async function loadLocalVaultSnapshot(): Promise<LocalVaultSnapshot> {
  const snap = await readEncryptedSnapshotFromStorage();
  return recomputeAllUnitStatuses(snap);
}

async function mutateVaultSnapshot(
  mutator: (
    current: LocalVaultSnapshot
  ) => Promise<{ next: LocalVaultSnapshot; newDocs?: LocalReceiptDocument[] }> | {
    next: LocalVaultSnapshot;
    newDocs?: LocalReceiptDocument[];
  }
): Promise<LocalVaultSnapshot> {
  return withVaultWriteLock(async () => {
    const current = await readEncryptedSnapshotFromStorage();
    const { next, newDocs = [] } = await mutator(current);
    return writeEncryptedSnapshotToStorage(next, newDocs);
  });
}

export async function initializeLocalWorkspace(params: {
  orgName: string;
  defaultUpiId?: string;
}): Promise<LocalVaultSnapshot> {
  const saved = await mutateVaultSnapshot((current) => ({
    next: {
      ...current,
      profile: {
        name: params.orgName.trim().slice(0, 120) || current.profile.name,
        upiId: (params.defaultUpiId || '').trim(),
      },
      activityEvents: appendAudit(
        current,
        'vault.initialized',
        'workspace',
        'local_vault_primary',
        `Initialized encrypted on-device vault "${params.orgName.trim()}"`
      ),
    },
  }));
  return recomputeAllUnitStatuses(saved);
}

export async function updateLocalProfile(profile: LandlordProfile): Promise<void> {
  await mutateVaultSnapshot((current) => ({
    next: {
      ...current,
      profile: {
        name: profile.name.trim(),
        upiId: profile.upiId.trim(),
      },
      activityEvents: appendAudit(
        current,
        'profile.updated',
        'workspace',
        'local_vault_primary',
        `Updated landlord HRA profile (${profile.name.trim()})`
      ),
    },
  }));
}

export async function updateLocalNotificationPreferences(
  prefs: LocalNotificationPreferences
): Promise<void> {
  await mutateVaultSnapshot((current) => ({
    next: {
      ...current,
      notificationPreferences: prefs,
      activityEvents: appendAudit(
        current,
        'notifications.updated',
        'workspace',
        'local_vault_primary',
        prefs.enabled
          ? 'Enabled offline rent & lease notifications'
          : 'Disabled offline notifications'
      ),
    },
  }));
}

export async function createLocalProperty(params: {
  name: string;
  propertyType: Property['propertyType'];
  locality: string;
  city: Property['city'];
  address: string;
}): Promise<string> {
  const propId = makeSafeId('prop');
  await mutateVaultSnapshot((current) => {
    const prop: Property = {
      id: propId,
      name: params.name.trim().slice(0, 140),
      propertyType: params.propertyType,
      locality: params.locality.trim().slice(0, 100),
      city: params.city,
      address: params.address.trim().slice(0, 300),
      imageUrl: '',
    };
    return {
      next: {
        ...current,
        properties: [prop, ...current.properties],
        activityEvents: appendAudit(
          current,
          'property.created',
          'property',
          propId,
          `Added estate "${prop.name}" (${prop.city})`,
          propId
        ),
      },
    };
  });
  return propId;
}

export async function updateLocalProperty(params: {
  propertyId: string;
  name: string;
  propertyType: Property['propertyType'];
  locality: string;
  city: Property['city'];
  address: string;
}): Promise<void> {
  await mutateVaultSnapshot((current) => {
    const exists = current.properties.some((p) => p.id === params.propertyId);
    if (!exists) throw new Error('Property not found on device.');
    return {
      next: {
        ...current,
        properties: current.properties.map((p) =>
          p.id === params.propertyId
            ? {
                ...p,
                name: params.name.trim().slice(0, 140),
                propertyType: params.propertyType,
                locality: params.locality.trim().slice(0, 100),
                city: params.city,
                address: params.address.trim().slice(0, 300),
              }
            : p
        ),
        activityEvents: appendAudit(
          current,
          'property.updated',
          'property',
          params.propertyId,
          `Updated estate "${params.name.trim()}"`,
          params.propertyId
        ),
      },
    };
  });
}

export async function archiveLocalProperty(params: {
  property: Property;
}): Promise<void> {
  await mutateVaultSnapshot((current) => {
    const targetUnits = current.units.filter((u) => u.propertyId === params.property.id);
    const removedUnitIds = new Set(targetUnits.map((u) => u.id));
    const unitById = new Map(targetUnits.map((u) => [u.id, u]));
    const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');

    const movedExTenants: Tenant[] = current.tenants
      .filter((t) => removedUnitIds.has(t.unitId))
      .map((t) => ({
        ...t,
        status: 'ex_tenant' as const,
        vacatedAtIso: todayIso,
        lastUnitId: t.unitId,
        lastUnitCode: unitById.get(t.unitId)?.unitCode,
        lastPropertyName: params.property.name,
        unitId: '',
      }));

    return {
      next: {
        ...current,
        properties: current.properties.filter((p) => p.id !== params.property.id),
        units: current.units.filter((u) => u.propertyId !== params.property.id),
        tenants: current.tenants.filter((t) => !removedUnitIds.has(t.unitId)),
        exTenants: [...movedExTenants, ...current.exTenants],
        obligations: current.obligations.filter((o) => !removedUnitIds.has(o.unitId)),
        activityEvents: appendAudit(
          current,
          'property.deleted',
          'property',
          params.property.id,
          `Deleted estate "${params.property.name}" (${targetUnits.length} units removed)`,
          params.property.id
        ),
      },
    };
  });
}

export async function addLocalUnit(params: {
  propertyId: string;
  unitCode: string;
  title: string;
  monthlyRent: number;
  monthlyMaintenance: number;
  meterNumber: string;
  dueDayOfMonth?: number;
}): Promise<string> {
  const validDueDay = validateDueDayOfMonth(
    params.dueDayOfMonth !== undefined ? Number(params.dueDayOfMonth) : 5
  );
  const unitId = makeSafeId('unit');
  await mutateVaultSnapshot((current) => {
    const unit: Unit = {
      id: unitId,
      propertyId: params.propertyId,
      unitCode: params.unitCode.trim(),
      title: params.title.trim(),
      monthlyRent: Math.max(0, Math.round(params.monthlyRent)),
      monthlyMaintenance: Math.max(0, Math.round(params.monthlyMaintenance)),
      utilityPending: 0,
      meterNumber: params.meterNumber.trim(),
      securityDeposit: 0,
      dueDayOfMonth: validDueDay,
      status: 'vacant',
      vacantDays: 0,
      tenantId: null,
    };
    return {
      next: {
        ...current,
        units: [unit, ...current.units],
        activityEvents: appendAudit(
          current,
          'unit.created',
          'unit',
          unitId,
          `Added unit ${unit.unitCode} (${unit.title})`,
          params.propertyId
        ),
      },
    };
  });
  return unitId;
}

function syncUnpaidCurrentCycleObligation(
  current: LocalVaultSnapshot,
  updatedUnit: Unit
): RentObligation[] {
  if (!updatedUnit.tenantId || updatedUnit.status === 'vacant') {
    return current.obligations;
  }
  const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
  const currentCycle = todayIso.slice(0, 7);
  const tenant = current.tenants.find((t) => t.id === updatedUnit.tenantId);

  return current.obligations.map((ob) => {
    if (
      ob.unitId !== updatedUnit.id ||
      ob.billingCycle !== currentCycle ||
      ob.paymentCount > 0 ||
      ob.amountReceived > 0
    ) {
      return ob;
    }
    return buildRentObligationFromLease({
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
      leaseStartIso: tenant?.leaseStart,
      referenceDateIso: todayIso,
    });
  });
}

export async function updateLocalUnit(params: {
  unit: Unit;
  title: string;
  monthlyRent: number;
  monthlyMaintenance: number;
  meterNumber: string;
  dueDayOfMonth: number;
}): Promise<void> {
  const validDueDay = validateDueDayOfMonth(Number(params.dueDayOfMonth));
  await mutateVaultSnapshot((current) => {
    let updatedUnit: Unit | null = null;
    const nextUnits = current.units.map((u) => {
      if (u.id !== params.unit.id) return u;
      updatedUnit = {
        ...u,
        title: params.title.trim(),
        monthlyRent: Math.max(0, Math.round(params.monthlyRent)),
        monthlyMaintenance: Math.max(0, Math.round(params.monthlyMaintenance)),
        meterNumber: params.meterNumber.trim(),
        dueDayOfMonth: validDueDay,
      };
      return updatedUnit;
    });
    const nextObligations = updatedUnit
      ? syncUnpaidCurrentCycleObligation(current, updatedUnit)
      : current.obligations;

    return {
      next: {
        ...current,
        units: nextUnits,
        obligations: nextObligations,
        activityEvents: appendAudit(
          current,
          'unit.updated',
          'unit',
          params.unit.id,
          `Updated unit ${params.unit.unitCode}`,
          params.unit.propertyId
        ),
      },
    };
  });
}

export async function archiveLocalUnit(params: { unit: Unit }): Promise<void> {
  await mutateVaultSnapshot((current) => {
    const prop = current.properties.find((p) => p.id === params.unit.propertyId);
    const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');

    const movedExTenants: Tenant[] = current.tenants
      .filter((t) => t.unitId === params.unit.id)
      .map((t) => ({
        ...t,
        status: 'ex_tenant' as const,
        vacatedAtIso: todayIso,
        lastUnitId: params.unit.id,
        lastUnitCode: params.unit.unitCode,
        lastPropertyName: prop?.name,
        unitId: '',
      }));

    return {
      next: {
        ...current,
        units: current.units.filter((u) => u.id !== params.unit.id),
        tenants: current.tenants.filter((t) => t.unitId !== params.unit.id),
        exTenants: [...movedExTenants, ...current.exTenants],
        obligations: current.obligations.filter((o) => o.unitId !== params.unit.id),
        activityEvents: appendAudit(
          current,
          'unit.deleted',
          'unit',
          params.unit.id,
          `Deleted unit ${params.unit.unitCode}`,
          params.unit.propertyId
        ),
      },
    };
  });
}

const ALLOWED_LOCAL_DOC_MIMES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
]);
const MAX_LOCAL_DOC_BYTES = 15 * 1024 * 1024;

async function readFileAsDataUrl(file: File): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read attachment file.'));
      reader.readAsDataURL(file);
    });
  }
  const buf = Buffer.from(await file.arrayBuffer());
  const mime = file.type || 'application/octet-stream';
  return `data:${mime};base64,${buf.toString('base64')}`;
}

async function prepareEncryptedDocumentAttachment(
  file: File,
  prefix: string,
  label: string
): Promise<LocalReceiptDocument> {
  if (file.type && !ALLOWED_LOCAL_DOC_MIMES.has(file.type)) {
    throw new Error(`${label} must be a PDF, JPEG, PNG, or WEBP file.`);
  }
  if (file.size <= 0 || file.size > MAX_LOCAL_DOC_BYTES) {
    throw new Error(`${label} exceeds 15 MB limit.`);
  }
  const dataUrl = await readFileAsDataUrl(file);
  const docId = makeSafeId(prefix);
  return {
    docId,
    fileName: file.name,
    mimeType: file.type || 'application/octet-stream',
    byteSize: file.size,
    dataUrl,
    createdAtIso: new Date().toISOString(),
  };
}

export async function onboardLocalTenant(params: {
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
  agreementFile?: File;
  idProofFile?: File;
}): Promise<string> {
  const newDocs: LocalReceiptDocument[] = [];
  let agreementDocId: string | undefined;
  let agreementFileName: string | undefined;
  let idProofDocId: string | undefined;
  let idProofFileName: string | undefined;

  if (params.agreementFile) {
    const doc = await prepareEncryptedDocumentAttachment(
      params.agreementFile,
      'agr',
      'Agreement Copy'
    );
    agreementDocId = doc.docId;
    agreementFileName = doc.fileName;
    newDocs.push(doc);
  }

  if (params.idProofFile) {
    const doc = await prepareEncryptedDocumentAttachment(
      params.idProofFile,
      'idp',
      'Tenant ID Proof'
    );
    idProofDocId = doc.docId;
    idProofFileName = doc.fileName;
    newDocs.push(doc);
  }

  const tenantId = makeSafeId('tenant');
  const leaseId = makeSafeId('lease');
  const digits = params.phone.replace(/\D/g, '').slice(-10);
  const phoneE164 = formatInternationalPhoneForWaMe(digits) || `+91${digits}`;

  const contactNumbers: TenantContactNumber[] = [
    {
      id: 'primary',
      label: 'Primary',
      phoneE164,
      isPrimary: true,
    },
  ];

  await mutateVaultSnapshot((current) => {
    const tenant: Tenant = {
      id: tenantId,
      name: params.name.trim(),
      phone: digits,
      contactNumbers,
      email: params.email.trim(),
      panNumber: params.panNumber.trim().toUpperCase(),
      occupation: params.occupation.trim(),
      unitId: params.unit.id,
      leaseStart: params.leaseStart,
      leaseEnd: params.leaseEnd,
      escalationPercent: params.escalationPercent,
      status: 'active',
      ...(agreementDocId ? { agreementDocId, agreementFileName } : {}),
      ...(idProofDocId ? { idProofDocId, idProofFileName } : {}),
    };

    const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
    const currentCycle = todayIso.slice(0, 7);
    const startCycle = billingCycleFromIso(params.leaseStart);
    const obligationCycle = startCycle > currentCycle ? startCycle : currentCycle;

    const newObligation = buildRentObligationFromLease({
      id: `ob_${params.unit.id}_${obligationCycle}`,
      propertyId: params.unit.propertyId,
      unitId: params.unit.id,
      leaseId,
      tenantId,
      billingCycle: obligationCycle,
      dueDayOfMonth: params.unit.dueDayOfMonth || 5,
      monthlyRentRupees: Math.max(0, Math.round(params.monthlyRent)),
      utilityShareRupees: Math.max(0, Math.round(params.unit.utilityPending)),
      maintenanceRupees: Math.max(0, Math.round(params.unit.monthlyMaintenance)),
      leaseStartIso: params.leaseStart,
      referenceDateIso: todayIso,
    });

    const prop = current.properties.find((p) => p.id === params.unit.propertyId);
    const displacedTenants = current.tenants
      .filter((t) => t.unitId === params.unit.id)
      .map((t) => ({
        ...t,
        status: 'ex_tenant' as const,
        vacatedAtIso: todayIso,
        lastUnitId: params.unit.id,
        lastUnitCode: params.unit.unitCode,
        lastPropertyName: prop?.name,
        unitId: '',
      }));

    return {
      newDocs,
      next: {
        ...current,
        tenants: [tenant, ...current.tenants.filter((t) => t.unitId !== params.unit.id)],
        exTenants: [...displacedTenants, ...current.exTenants],
        units: current.units.map((u) =>
          u.id === params.unit.id
            ? {
                ...u,
                tenantId,
                activeLeaseId: leaseId,
                monthlyRent: Math.max(0, Math.round(params.monthlyRent)),
                securityDeposit: Math.max(0, Math.round(params.securityDeposit)),
              }
            : u
        ),
        obligations: [
          newObligation,
          ...current.obligations.filter((o) => o.id !== newObligation.id),
        ],
        activityEvents: appendAudit(
          current,
          'tenant.onboarded',
          'tenant',
          tenantId,
          `Onboarded ${tenant.name} to ${params.unit.unitCode}`,
          params.unit.propertyId
        ),
      },
    };
  });

  return tenantId;
}

export async function getLocalTenantDetails(
  tenantId: string
): Promise<{ panNumber: string; email: string } | null> {
  const current = await readEncryptedSnapshotFromStorage();
  const t =
    current.tenants.find((x) => x.id === tenantId) ??
    current.exTenants.find((x) => x.id === tenantId);
  if (!t) return null;
  return { panNumber: t.panNumber || '', email: t.email || '' };
}

export async function updateLocalTenant(params: {
  tenant: Tenant;
  unit: Unit | null;
  name: string;
  phone: string;
  email: string;
  panNumber: string;
  occupation: string;
  monthlyRent: number;
  securityDeposit: number;
  leaseEnd: string;
  escalationPercent: number;
  agreementFile?: File;
  idProofFile?: File;
  removeAgreementDoc?: boolean;
  removeIdProofDoc?: boolean;
}): Promise<void> {
  const newDocs: LocalReceiptDocument[] = [];
  let agreementDocId = params.removeAgreementDoc ? undefined : params.tenant.agreementDocId;
  let agreementFileName = params.removeAgreementDoc ? undefined : params.tenant.agreementFileName;
  let idProofDocId = params.removeIdProofDoc ? undefined : params.tenant.idProofDocId;
  let idProofFileName = params.removeIdProofDoc ? undefined : params.tenant.idProofFileName;

  if (params.agreementFile) {
    const doc = await prepareEncryptedDocumentAttachment(
      params.agreementFile,
      'agr',
      'Agreement Copy'
    );
    agreementDocId = doc.docId;
    agreementFileName = doc.fileName;
    newDocs.push(doc);
  }

  if (params.idProofFile) {
    const doc = await prepareEncryptedDocumentAttachment(
      params.idProofFile,
      'idp',
      'Tenant ID Proof'
    );
    idProofDocId = doc.docId;
    idProofFileName = doc.fileName;
    newDocs.push(doc);
  }

  const digits = params.phone.replace(/\D/g, '').slice(-10);
  const phoneE164 = formatInternationalPhoneForWaMe(digits) || `+91${digits}`;

  await mutateVaultSnapshot((current) => {
    let updatedUnit: Unit | null = null;
    const nextUnits = params.unit
      ? current.units.map((u) => {
          if (u.id !== params.unit!.id) return u;
          updatedUnit = {
            ...u,
            monthlyRent: Math.max(0, Math.round(params.monthlyRent)),
            securityDeposit: Math.max(0, Math.round(params.securityDeposit)),
          };
          return updatedUnit;
        })
      : current.units;

    const nextObligations = updatedUnit
      ? syncUnpaidCurrentCycleObligation(current, updatedUnit)
      : current.obligations;

    return {
      newDocs,
      next: {
        ...current,
        tenants: current.tenants.map((t) =>
          t.id === params.tenant.id
            ? {
                ...t,
                name: params.name.trim(),
                phone: digits,
                contactNumbers: [
                  { id: 'primary', label: 'Primary', phoneE164, isPrimary: true },
                ],
                email: params.email.trim(),
                panNumber: params.panNumber.trim().toUpperCase(),
                occupation: params.occupation.trim(),
                leaseEnd: params.leaseEnd,
                escalationPercent: params.escalationPercent,
                agreementDocId,
                agreementFileName,
                idProofDocId,
                idProofFileName,
              }
            : t
        ),
        units: nextUnits,
        obligations: nextObligations,
        activityEvents: appendAudit(
          current,
          'tenant.updated',
          'tenant',
          params.tenant.id,
          `Updated tenant "${params.name.trim()}"`,
          params.unit?.propertyId
        ),
      },
    };
  });
}

export async function removeLocalTenant(params: {
  tenant: Tenant;
  settlement?: MoveOutSettlement;
}): Promise<void> {
  await mutateVaultSnapshot((current) => {
    const unit = current.units.find(
      (u) => u.id === params.tenant.unitId || u.tenantId === params.tenant.id
    );
    const prop = unit ? current.properties.find((p) => p.id === unit.propertyId) : undefined;
    const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
    const settlement = params.settlement;

    const archivedRecord: Tenant = {
      ...params.tenant,
      status: 'ex_tenant',
      vacatedAtIso: settlement?.moveOutDateIso || todayIso,
      lastUnitId: unit?.id || params.tenant.unitId,
      lastUnitCode: unit?.unitCode || params.tenant.lastUnitCode,
      lastPropertyName: prop?.name || params.tenant.lastPropertyName,
      ...(settlement ? { settlement } : {}),
      unitId: '',
    };

    // Allocate rent recovered from deposit across open obligations (oldest cycle first).
    // - If balanceOwedByTenant === 0, the deposit fully covered the agreed final settlement
    //   (including any mid-month move-out proration), so open tenant obligations close cleanly.
    // - If balanceOwedByTenant > 0, the deposit was exhausted; apply only the actually recovered
    //   rent amount oldest-first so remaining unpaid arrears are never silently erased.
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

    const nextObligations = current.obligations
      .map((o) => {
        if (o.tenantId !== params.tenant.id) return o;
        if (isFullDepositSettlement && o.balance > 0) {
          return {
            ...o,
            balance: 0,
            obligationStatus: 'paid' as const,
            uiStatus: 'paid' as const,
          };
        }
        const applied = deductionAppliedByObId.get(o.id) ?? 0;
        if (applied <= 0) return o;
        const nextBalance = Math.max(0, o.balance - applied);
        if (nextBalance === 0) {
          return {
            ...o,
            balance: 0,
            obligationStatus: 'paid' as const,
            uiStatus: 'paid' as const,
          };
        }
        return {
          ...o,
          balance: nextBalance,
          obligationStatus: 'partially_paid' as const,
        };
      })
      .filter((o) => {
        if (o.tenantId !== params.tenant.id) return true;
        if (isFullDepositSettlement) return true;
        const applied = deductionAppliedByObId.get(o.id) ?? 0;
        if (o.amountReceived === 0 && applied === 0) {
          if (settlement && settlement.balanceOwedByTenant > 0 && o.balance > 0) {
            return true;
          }
          return false;
        }
        return true;
      });

    const auditSummary = settlement
      ? settlement.balanceOwedByTenant > 0
        ? `Settled & moved out "${params.tenant.name}" (${unit?.unitCode ?? 'unit'}) · Deposit ₹${settlement.securityDepositHeld.toLocaleString('en-IN')}, Deductions ₹${settlement.totalDeductions.toLocaleString('en-IN')}, Balance Owed ₹${settlement.balanceOwedByTenant.toLocaleString('en-IN')}`
        : `Settled & moved out "${params.tenant.name}" (${unit?.unitCode ?? 'unit'}) · Deposit ₹${settlement.securityDepositHeld.toLocaleString('en-IN')}, Refunded ₹${settlement.netRefundableAmount.toLocaleString('en-IN')}`
      : `Moved "${params.tenant.name}" to Ex-Tenants (${unit?.unitCode ?? 'unassigned'})`;

    return {
      next: {
        ...current,
        tenants: current.tenants.filter((t) => t.id !== params.tenant.id),
        exTenants: [
          archivedRecord,
          ...current.exTenants.filter((t) => t.id !== archivedRecord.id),
        ],
        units: current.units.map((u) =>
          u.tenantId === params.tenant.id
            ? {
                ...u,
                tenantId: null,
                activeLeaseId: undefined,
                status: 'vacant',
                securityDeposit: 0,
                utilityPending: 0,
                vacantDays: 0,
                dueInDays: undefined,
                overdueDays: undefined,
              }
            : u
        ),
        obligations: nextObligations,
        activityEvents: appendAudit(
          current,
          settlement ? 'tenant.moved_out_settled' : 'tenant.archived_ex_tenant',
          'tenant',
          params.tenant.id,
          auditSummary,
          unit?.propertyId
        ),
      },
    };
  });
}

export async function createLocalObligationFromLease(params: {
  unit: Unit;
  tenantId: string;
  leaseId: string;
  billingCycle: string;
}): Promise<string> {
  const obId = `ob_${params.unit.id}_${params.billingCycle}`;
  await mutateVaultSnapshot((current) => {
    const existing = current.obligations.find((o) => o.id === obId);
    if (existing) return { next: current };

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

    return {
      next: {
        ...current,
        obligations: [ob, ...current.obligations],
      },
    };
  });
  return obId;
}

export async function recordLocalPayment(params: {
  unit: Unit;
  tenantId: string;
  leaseId: string;
  obligationId?: string;
  rentRupees: number;
  utilityRupees: number;
  mode: PaymentMode;
  referenceId: string;
  notes: string;
  submissionId: string;
  paidOnDate: string;
  receiptFile?: File;
}): Promise<string> {
  const newDocs: LocalReceiptDocument[] = [];
  let receiptDocId: string | undefined;
  let receiptFileName: string | undefined;

  if (params.receiptFile) {
    const doc = await prepareEncryptedDocumentAttachment(
      params.receiptFile,
      'doc',
      'Receipt attachment'
    );
    receiptDocId = doc.docId;
    receiptFileName = doc.fileName;
    newDocs.push(doc);
  }

  if (
    !Number.isFinite(params.rentRupees) ||
    !Number.isFinite(params.utilityRupees) ||
    params.rentRupees < 0 ||
    params.utilityRupees < 0
  ) {
    throw new Error('Rent and utility payment amounts must be valid non-negative numbers.');
  }
  const cleanRentRupees = Math.round(params.rentRupees);
  const cleanUtilityRupees = Math.round(params.utilityRupees);
  const validatedTotalAmount = cleanRentRupees + cleanUtilityRupees;
  if (validatedTotalAmount <= 0) {
    throw new Error('Payment amount must be greater than ₹0.');
  }

  const paymentId = makeSafeId('pay');

  await mutateVaultSnapshot((current) => {
    if (current.ledger.some((l) => l.submissionId === params.submissionId)) {
      throw new Error('This payment was already recorded.');
    }

    const tenant = current.tenants.find((t) => t.id === params.tenantId);
    const paidCycleIso = billingCycleFromIso(params.paidOnDate);
    const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');

    // Resolve target obligation first so late/cross-month settlements preserve the obligation's billing cycle
    const requestedOb = params.obligationId
      ? current.obligations.find((o) => o.id === params.obligationId)
      : undefined;
    const cycleIso = requestedOb?.billingCycle || paidCycleIso;
    const targetObId = requestedOb?.id || params.obligationId || `ob_${params.unit.id}_${cycleIso}`;
    let existingOb = requestedOb ?? current.obligations.find((o) => o.id === targetObId);
    if (!existingOb) {
      existingOb = buildRentObligationFromLease({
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
    }

    const effectiveCycleIso = existingOb.billingCycle;

    const newEntry: LedgerEntry = {
      id: paymentId,
      unitId: params.unit.id,
      propertyId: params.unit.propertyId,
      tenantName: tenant?.name || 'Tenant',
      billingCycle: formatBillingCycleLabel(effectiveCycleIso),
      billingCycleIso: effectiveCycleIso,
      date: params.paidOnDate,
      entryType: 'Rent & Utility',
      rentAmount: cleanRentRupees,
      utilityAmount: cleanUtilityRupees,
      totalAmount: validatedTotalAmount,
      mode: params.mode,
      referenceId: params.referenceId.trim(),
      status: 'paid',
      notes: params.notes.trim(),
      entryKind: 'payment',
      receiptStatus: 'posted',
      verificationStatus: 'manual_unverified',
      submissionId: params.submissionId,
      ...(receiptDocId ? { receiptDocId, receiptFileName } : {}),
      recordedByName: current.profile.name || 'Owner (Device)',
      recordedAtIso: new Date().toISOString(),
      obligationId: existingOb.id,
    };

    const nextLedger = [newEntry, ...current.ledger];

    const { obligation: updatedOb } = reconcileObligationWithPayments({
      obligation: existingOb,
      entries: nextLedger,
      referenceDateIso: todayIso,
    });

    const nextObligations = current.obligations.some((o) => o.id === updatedOb.id)
      ? current.obligations.map((o) => (o.id === updatedOb.id ? updatedOb : o))
      : [updatedOb, ...current.obligations];

    const nextUnits = current.units.map((u) =>
      u.id === params.unit.id
        ? {
            ...u,
            utilityPending: Math.max(0, u.utilityPending - cleanUtilityRupees),
            lastPaidDate: params.paidOnDate,
          }
        : u
    );

    return {
      newDocs,
      next: {
        ...current,
        ledger: nextLedger,
        obligations: nextObligations,
        units: nextUnits,
        activityEvents: appendAudit(
          current,
          'payment.recorded',
          'payment',
          paymentId,
          `Recorded ₹${validatedTotalAmount.toLocaleString('en-IN')} (${params.mode}) for ${params.unit.unitCode}`,
          params.unit.propertyId
        ),
      },
    };
  });

  return paymentId;
}

export async function reverseLocalPayment(params: {
  paymentId: string;
  reason: string;
}): Promise<string> {
  const cleanReason = params.reason.trim();
  if (cleanReason.length < 3) {
    throw new Error('Enter a reversal reason (at least 3 characters).');
  }
  const reversalId = makeSafeId('rev');

  await mutateVaultSnapshot((current) => {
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

    const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');

    const reversalEntry: LedgerEntry = {
      id: reversalId,
      unitId: target.unitId,
      propertyId: target.propertyId,
      tenantName: target.tenantName,
      billingCycle: target.billingCycle,
      billingCycleIso: target.billingCycleIso,
      date: todayIso,
      entryType: target.entryType,
      rentAmount: -Math.abs(target.rentAmount),
      utilityAmount: -Math.abs(target.utilityAmount),
      totalAmount: -Math.abs(target.totalAmount),
      mode: target.mode,
      referenceId: target.referenceId ? `REV-${target.referenceId}` : `REV-${target.id.slice(-6)}`,
      status: 'due_soon',
      notes: `Reversal: ${cleanReason}`,
      entryKind: 'reversal',
      receiptStatus: 'posted',
      reversesId: target.id,
      obligationId: target.obligationId,
      recordedByName: current.profile.name || 'Owner (Device)',
      recordedAtIso: new Date().toISOString(),
    };

    const nextLedger = [
      reversalEntry,
      ...current.ledger.map((l) =>
        l.id === target.id ? { ...l, receiptStatus: 'reversed' as const } : l
      ),
    ];

    let nextObligations = current.obligations;
    if (target.obligationId) {
      const ob = current.obligations.find((o) => o.id === target.obligationId);
      if (ob) {
        const { obligation: reconciledOb } = reconcileObligationWithPayments({
          obligation: ob,
          entries: nextLedger,
          referenceDateIso: todayIso,
        });
        nextObligations = current.obligations.map((o) =>
          o.id === ob.id ? reconciledOb : o
        );
      }
    }

    const restoredUtility = Math.abs(Math.round(target.utilityAmount || 0));
    const nextUnits =
      restoredUtility > 0
        ? current.units.map((u) =>
            u.id === target.unitId
              ? { ...u, utilityPending: u.utilityPending + restoredUtility }
              : u
          )
        : current.units;

    return {
      next: {
        ...current,
        ledger: nextLedger,
        obligations: nextObligations,
        units: nextUnits,
        activityEvents: appendAudit(
          current,
          'payment.reversed',
          'payment',
          reversalId,
          `Reversed ₹${Math.abs(target.totalAmount).toLocaleString('en-IN')} (${cleanReason})`,
          target.propertyId
        ),
      },
    };
  });

  return reversalId;
}

export async function addLocalExpense(params: {
  unit: Unit;
  entryType: 'Utility Bill' | 'Maintenance Expense';
  payee: string;
  vendorCategory?: string;
  vendorCategoryComments?: string;
  amount: number;
  mode: PaymentMode;
  notes: string;
}): Promise<string> {
  const cleanPayee = params.payee.trim();
  if (!cleanPayee) {
    throw new Error('Enter a payee or vendor name.');
  }
  if (!Number.isFinite(params.amount) || Math.round(params.amount) <= 0) {
    throw new Error('Expense amount must be greater than ₹0.');
  }

  const cleanCategory = params.vendorCategory?.trim() || undefined;
  const cleanComments = params.vendorCategoryComments?.trim() || undefined;

  if (cleanCategory === 'Other' && (!cleanComments || cleanComments.length < 2)) {
    throw new Error('Enter category details in the comments field when "Other" is selected.');
  }

  const expenseId = makeSafeId('exp');
  await mutateVaultSnapshot((current) => {
    const todayIso = toDateOnlyInTimeZone(new Date(), 'Asia/Kolkata');
    const cycleIso = todayIso.slice(0, 7);
    const cleanAmount = Math.round(params.amount);

    const entry: LedgerEntry = {
      id: expenseId,
      unitId: params.unit.id,
      propertyId: params.unit.propertyId,
      tenantName: cleanPayee,
      billingCycle: formatBillingCycleLabel(cycleIso),
      billingCycleIso: cycleIso,
      date: todayIso,
      entryType: params.entryType,
      ...(cleanCategory ? { vendorCategory: cleanCategory } : {}),
      ...(cleanComments ? { vendorCategoryComments: cleanComments } : {}),
      rentAmount: 0,
      utilityAmount: cleanAmount,
      totalAmount: cleanAmount,
      mode: params.mode,
      referenceId: cleanPayee.slice(0, 32),
      status: 'paid',
      notes: params.notes.trim(),
      entryKind: 'expense',
      receiptStatus: 'posted',
      recordedByName: current.profile.name || 'Owner (Device)',
      recordedAtIso: new Date().toISOString(),
    };

    return {
      next: {
        ...current,
        ledger: [entry, ...current.ledger],
        activityEvents: appendAudit(
          current,
          'expense.logged',
          'expense',
          expenseId,
          `Logged ${cleanCategory ? `${cleanCategory} · ` : ''}${params.entryType} ₹${cleanAmount.toLocaleString('en-IN')} for ${params.unit.unitCode}`,
          params.unit.propertyId
        ),
      },
    };
  });

  return expenseId;
}

export async function renewLocalLease(params: {
  unit: Unit;
  tenant: Tenant;
  nextEndDate: string;
  nextMonthlyRent: number;
}): Promise<void> {
  await mutateVaultSnapshot((current) => {
    let updatedUnit: Unit | null = null;
    const nextUnits = current.units.map((u) => {
      if (u.id !== params.unit.id) return u;
      updatedUnit = { ...u, monthlyRent: Math.max(0, Math.round(params.nextMonthlyRent)) };
      return updatedUnit;
    });
    const nextObligations = updatedUnit
      ? syncUnpaidCurrentCycleObligation(current, updatedUnit)
      : current.obligations;

    return {
      next: {
        ...current,
        tenants: current.tenants.map((t) =>
          t.id === params.tenant.id ? { ...t, leaseEnd: params.nextEndDate } : t
        ),
        units: nextUnits,
        obligations: nextObligations,
        activityEvents: appendAudit(
          current,
          'lease.renewed',
          'unit',
          params.unit.id,
          `Renewed ${params.unit.unitCode} lease until ${params.nextEndDate}`,
          params.unit.propertyId
        ),
      },
    };
  });
}

export async function logLocalReminder(params: {
  unit: Unit;
  tenant: Tenant;
  obligationId?: string;
  selectedPhone: string;
  contactLabel: string;
}): Promise<void> {
  await mutateVaultSnapshot((current) => {
    const entry: ReminderLogEntry = {
      id: makeSafeId('rem'),
      unitId: params.unit.id,
      tenantId: params.tenant.id,
      selectedPhoneE164: params.selectedPhone,
      contactLabel: params.contactLabel,
      messagePreview: `WhatsApp rent reminder sent for ${params.unit.unitCode}`,
      status: 'user_reported',
      reportedAtIso: new Date().toISOString(),
    };

    return {
      next: {
        ...current,
        reminderLogs: [entry, ...current.reminderLogs],
        activityEvents: appendAudit(
          current,
          'reminder.logged',
          'unit',
          params.unit.id,
          `Logged WhatsApp reminder for ${params.tenant.name} (${params.unit.unitCode})`,
          params.unit.propertyId
        ),
      },
    };
  });
}

export async function getLocalReceiptDocument(
  docId: string
): Promise<LocalReceiptDocument | null> {
  requireIndexedDb();
  const dek = requireActiveSessionDek();
  const env = await idbGet<AesGcmEnvelope>(STORE_ENCRYPTED_DOCS, docId);
  if (!env) return null;
  return decryptJsonWithKey<LocalReceiptDocument>(dek, env, `${AAD_DOC_PREFIX}${docId}`);
}

async function loadAllDecryptedDocuments(): Promise<Record<string, LocalReceiptDocument>> {
  const dek = requireActiveSessionDek();
  const keys = await idbGetAllKeys(STORE_ENCRYPTED_DOCS);
  const docs: Record<string, LocalReceiptDocument> = {};
  for (const docId of keys) {
    const env = await idbGet<AesGcmEnvelope>(STORE_ENCRYPTED_DOCS, docId);
    if (env) {
      docs[docId] = await decryptJsonWithKey<LocalReceiptDocument>(
        dek,
        env,
        `${AAD_DOC_PREFIX}${docId}`
      );
    }
  }
  return docs;
}

export async function resetLocalApplicationData(): Promise<void> {
  await withVaultWriteLock(async () => {
    const current = await readEncryptedSnapshotFromStorage();
    await idbClearStore(STORE_ENCRYPTED_DOCS);
    const next: LocalVaultSnapshot = {
      ...cloneSnapshot(DEFAULT_SNAPSHOT),
      profile: current.profile,
      ...(current.notificationPreferences
        ? { notificationPreferences: current.notificationPreferences }
        : {}),
      activityEvents: [],
    };
    await writeEncryptedSnapshotToStorage(next);
  });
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

export async function exportEncryptedBackup(password: string): Promise<string> {
  const cleanPassword = password;
  if (!cleanPassword || cleanPassword.length < 8) {
    throw new Error('Enter a backup password of at least 8 characters.');
  }

  return withVaultWriteLock(async () => {
    const exportedAtIso = new Date().toISOString();
    const current = await readEncryptedSnapshotFromStorage();
    const updatedCore: LocalVaultSnapshot = {
      ...current,
      lastBackupAtIso: exportedAtIso,
      activityEvents: appendAudit(
        current,
        'vault.backup_exported',
        'workspace',
        'local_vault_primary',
        'Exported password-encrypted offline backup (.atbak)'
      ),
    };
    await writeEncryptedSnapshotToStorage(updatedCore);

    const allDocs = await loadAllDecryptedDocuments();
    const fullSnapshot: LocalVaultSnapshot = {
      ...updatedCore,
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
      secret: cleanPassword,
      saltB64,
      iterations: PBKDF2_BACKUP_ITERATIONS,
      usages: ['encrypt'],
    });
    const encryptedEnvelope = await encryptBytesWithKey(
      backupKey,
      plaintextBytes,
      AAD_BACKUP_V2
    );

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

    return JSON.stringify(backupFile, null, 2);
  });
}

export async function inspectBackupFile(rawText: string): Promise<InspectedBackupInfo> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Selected backup file is corrupted or not valid JSON.');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Selected file is not a valid Asset Track backup.');
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.format === 'asset-track-encrypted-backup') {
    if (obj.version !== 2) {
      throw new Error(`Unsupported encrypted backup version (${String(obj.version)}).`);
    }
    const candidate = parsed as Partial<EncryptedBackupFileV2>;
    if (
      !candidate.kdf?.saltB64 ||
      !candidate.cipher?.ivB64 ||
      !candidate.manifest ||
      typeof candidate.ciphertextB64 !== 'string' ||
      typeof candidate.envelopeSha256B64 !== 'string' ||
      typeof candidate.exportedAtIso !== 'string'
    ) {
      throw new Error('Encrypted backup file is missing required cryptographic metadata.');
    }
    const computedEnvelopeDigest = await sha256Base64(
      buildBackupEnvelopeCanonicalString({
        format: candidate.format!,
        version: candidate.version!,
        exportedAtIso: candidate.exportedAtIso,
        saltB64: candidate.kdf.saltB64,
        ivB64: candidate.cipher.ivB64,
        manifest: candidate.manifest,
        ciphertextB64: candidate.ciphertextB64,
      })
    );
    if (!constantTimeEqualString(computedEnvelopeDigest, candidate.envelopeSha256B64)) {
      throw new Error('Backup file is corrupted or modified (envelope integrity check failed).');
    }
    return {
      kind: 'encrypted_v2',
      exportedAtIso: candidate.exportedAtIso,
      manifest: candidate.manifest,
    };
  }

  // Legacy unencrypted v1 backup read-only detection for upgrading old exports
  const legacyCandidate =
    'vault' in obj && obj.vault && typeof obj.vault === 'object'
      ? (obj.vault as Partial<LocalVaultSnapshot>)
      : (obj as Partial<LocalVaultSnapshot>);

  if (
    legacyCandidate &&
    legacyCandidate.version === 1 &&
    Array.isArray(legacyCandidate.properties)
  ) {
    return {
      kind: 'legacy_plaintext_v1',
      exportedAtIso: typeof obj.exportedAtIso === 'string' ? obj.exportedAtIso : undefined,
      portfolioName: legacyCandidate.profile?.name || 'Restored Portfolio',
      propertyCount: legacyCandidate.properties.length,
      unitCount: Array.isArray(legacyCandidate.units) ? legacyCandidate.units.length : 0,
      tenantCount: Array.isArray(legacyCandidate.tenants) ? legacyCandidate.tenants.length : 0,
      ledgerCount: Array.isArray(legacyCandidate.ledger) ? legacyCandidate.ledger.length : 0,
      documentCount:
        legacyCandidate.receiptDocs && typeof legacyCandidate.receiptDocs === 'object'
          ? Object.keys(legacyCandidate.receiptDocs).length
          : 0,
    };
  }

  throw new Error('Selected file is not a supported Asset Track backup.');
}

async function applyVerifiedRestoredSnapshot(
  restoredRaw: Partial<LocalVaultSnapshot>,
  fallbackExportedAt?: string
): Promise<LocalVaultSnapshot> {
  const restoredDocsObj =
    restoredRaw.receiptDocs && typeof restoredRaw.receiptDocs === 'object'
      ? restoredRaw.receiptDocs
      : {};
  const docsList = Object.values(restoredDocsObj);

  const normalizedCore: LocalVaultSnapshot = {
    version: 1,
    updatedAtIso: new Date().toISOString(),
    lastBackupAtIso: restoredRaw.lastBackupAtIso || fallbackExportedAt || new Date().toISOString(),
    ...(restoredRaw.notificationPreferences
      ? { notificationPreferences: restoredRaw.notificationPreferences }
      : {}),
    profile: {
      name: restoredRaw.profile?.name || 'Restored Portfolio',
      upiId: restoredRaw.profile?.upiId || '',
    },
    properties: Array.isArray(restoredRaw.properties) ? restoredRaw.properties : [],
    units: Array.isArray(restoredRaw.units) ? restoredRaw.units : [],
    tenants: Array.isArray(restoredRaw.tenants) ? restoredRaw.tenants : [],
    exTenants: Array.isArray(restoredRaw.exTenants) ? restoredRaw.exTenants : [],
    obligations: Array.isArray(restoredRaw.obligations) ? restoredRaw.obligations : [],
    ledger: Array.isArray(restoredRaw.ledger) ? restoredRaw.ledger : [],
    reminderLogs: Array.isArray(restoredRaw.reminderLogs) ? restoredRaw.reminderLogs : [],
    activityEvents: Array.isArray(restoredRaw.activityEvents) ? restoredRaw.activityEvents : [],
    receiptDocs: {},
  };

  return withVaultWriteLock(async () => {
    const existingDocKeys = await idbGetAllKeys(STORE_ENCRYPTED_DOCS).catch(() => [] as string[]);
    const restoredDocIds = new Set(docsList.map((d) => d.docId));
    // Write new vault & restored documents FIRST (checks storage quota before deleting any existing docs)
    const saved = await writeEncryptedSnapshotToStorage(normalizedCore, docsList);
    // Only after restored vault is verified & committed, clean up orphaned document records
    for (const oldKey of existingDocKeys) {
      if (!restoredDocIds.has(oldKey)) {
        await idbDelete(STORE_ENCRYPTED_DOCS, oldKey).catch(() => {});
      }
    }
    return recomputeAllUnitStatuses(saved);
  });
}

export async function importEncryptedBackup(
  rawText: string,
  password?: string
): Promise<LocalVaultSnapshot> {
  const inspection = await inspectBackupFile(rawText);

  if (inspection.kind === 'legacy_plaintext_v1') {
    const parsed = JSON.parse(rawText) as {
      vault?: Partial<LocalVaultSnapshot>;
      exportedAtIso?: string;
    };
    const legacy = parsed.vault && typeof parsed.vault === 'object' ? parsed.vault : (parsed as Partial<LocalVaultSnapshot>);
    return applyVerifiedRestoredSnapshot(legacy, parsed.exportedAtIso);
  }

  if (!password) {
    throw new Error('Enter the backup password to decrypt and restore this file.');
  }

  const parsed = JSON.parse(rawText) as EncryptedBackupFileV2;
  if (
    parsed.kdf.name !== 'PBKDF2' ||
    parsed.kdf.hash !== 'SHA-256' ||
    parsed.kdf.iterations < 100_000
  ) {
    throw new Error('Backup uses unsupported or weak key derivation settings.');
  }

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

  const actualPayloadSha = await sha256Base64(plaintextBytes);
  if (!constantTimeEqualString(actualPayloadSha, parsed.manifest.payloadSha256B64)) {
    throw new Error('Decrypted backup failed integrity checksum verification.');
  }

  let decryptedObj: {
    version?: number;
    vault?: Partial<LocalVaultSnapshot>;
  };
  try {
    decryptedObj = JSON.parse(new TextDecoder().decode(plaintextBytes)) as {
      version?: number;
      vault?: Partial<LocalVaultSnapshot>;
    };
  } catch {
    throw new Error('Decrypted backup payload is corrupted.');
  }

  if (!decryptedObj.vault || decryptedObj.vault.version !== 1) {
    throw new Error('Unsupported decrypted backup vault structure.');
  }

  return applyVerifiedRestoredSnapshot(decryptedObj.vault, parsed.exportedAtIso);
}

export async function resetEntireLocalVault(): Promise<void> {
  removeLegacyFallbackStorage();
  memorySnapshot = null;
  if (hasIndexedDb()) {
    await idbClearStore(STORE_ENCRYPTED_DOCS).catch(() => {});
    await idbDelete(STORE_VAULT_STATE, LEGACY_VAULT_RECORD_KEY).catch(() => {});
    await idbDelete(STORE_VAULT_STATE, ENCRYPTED_VAULT_RECORD_KEY).catch(() => {});
    await idbDelete(STORE_VAULT_STATE, MIGRATION_STATUS_KEY).catch(() => {});
  }
  const emptyBroadcast = cloneSnapshot(DEFAULT_SNAPSHOT);
  listeners.forEach((cb) => cb(emptyBroadcast));
}

export async function wipeLocalVaultForTestsOnly(): Promise<void> {
  await resetEntireLocalVault();
}

export {
  base64ToBytes,
  toArrayBuffer,
};
