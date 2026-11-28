export const VAULT_DB_NAME = 'asset_track_vault_db';
export const VAULT_DB_VERSION = 2;

export const STORE_VAULT_STATE = 'vault_state';
export const STORE_ENCRYPTED_DOCS = 'encrypted_docs';
export const STORE_VAULT_KEYRING = 'vault_keyring';

export const LEGACY_VAULT_RECORD_KEY = 'primary_vault';
export const ENCRYPTED_VAULT_RECORD_KEY = 'primary_vault_v2';
export const MIGRATION_STATUS_KEY = 'migration_status_v2';

export const KEYRING_AUTH_META_KEY = 'auth_metadata_v2';
export const KEYRING_LOCKOUT_KEY = 'auth_lockout_v2';
export const KEYRING_HMAC_KEY = 'auth_hmac_key_v2';
export const KEYRING_WEBAUTHN_DEK_KEY = 'webauthn_dek_wrap_v2';
export const KEYRING_LICENSE_DEVICE_KEY = 'license_device_id_v2';
export const KEYRING_LICENSE_ENTITLEMENT_KEY = 'license_entitlement_v2';

let writeQueueTail: Promise<unknown> = Promise.resolve();

/**
 * Serializes all read-modify-write IndexedDB vault mutations in FIFO order
 * to prevent concurrent lost updates across rapid UI actions.
 */
export function withVaultWriteLock<T>(operation: () => Promise<T>): Promise<T> {
  const next = writeQueueTail.then(operation, operation);
  writeQueueTail = next.catch(() => undefined);
  return next;
}

export function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined';
}

export function requireIndexedDb(): void {
  if (!hasIndexedDb()) {
    throw new Error(
      'Secure IndexedDB storage is unavailable in this environment. Asset Track refuses insecure plaintext fallbacks.'
    );
  }
}

export function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: string }).name || '';
  const message = (err as { message?: string }).message || '';
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    /quota/i.test(message)
  );
}

export function formatStorageError(err: unknown, context: string): Error {
  if (isQuotaExceededError(err)) {
    return new Error(
      'Device storage quota is full. Export a backup and remove old attachments to free space before continuing.'
    );
  }
  if (err instanceof Error) {
    return new Error(`${context}: ${err.message}`);
  }
  return new Error(context);
}

export async function checkStorageQuotaForWrite(
  estimatedAdditionalBytes = 0
): Promise<{
  supported: boolean;
  usageBytes?: number;
  quotaBytes?: number;
  availableBytes?: number;
}> {
  try {
    if (
      typeof navigator !== 'undefined' &&
      navigator.storage &&
      typeof navigator.storage.estimate === 'function'
    ) {
      const est = await navigator.storage.estimate();
      const usageBytes = typeof est.usage === 'number' ? est.usage : undefined;
      const quotaBytes = typeof est.quota === 'number' ? est.quota : undefined;
      if (usageBytes !== undefined && quotaBytes !== undefined && quotaBytes > 0) {
        const availableBytes = Math.max(0, quotaBytes - usageBytes);
        if (estimatedAdditionalBytes > 0 && estimatedAdditionalBytes > availableBytes) {
          throw new Error(
            `Not enough device storage space (${Math.ceil(availableBytes / 1024)} KB available, ${Math.ceil(estimatedAdditionalBytes / 1024)} KB needed).`
          );
        }
        return { supported: true, usageBytes, quotaBytes, availableBytes };
      }
    }
  } catch (err) {
    if (err instanceof Error && /Not enough device storage space/.test(err.message)) {
      throw err;
    }
  }
  return { supported: false };
}

export function openVaultDatabase(): Promise<IDBDatabase> {
  requireIndexedDb();
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(VAULT_DB_NAME, VAULT_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_VAULT_STATE)) {
        db.createObjectStore(STORE_VAULT_STATE);
      }
      if (!db.objectStoreNames.contains(STORE_ENCRYPTED_DOCS)) {
        db.createObjectStore(STORE_ENCRYPTED_DOCS);
      }
      if (!db.objectStoreNames.contains(STORE_VAULT_KEYRING)) {
        db.createObjectStore(STORE_VAULT_KEYRING);
      }
      // Important: Never delete LEGACY_VAULT_RECORD_KEY ('primary_vault') here.
      // Migration verifies encrypted writes before removing legacy records.
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        try {
          db.close();
        } catch {
          // ignore close errors
        }
      };
      resolve(db);
    };
    req.onerror = () =>
      reject(formatStorageError(req.error, 'Failed to open encrypted device database'));
    req.onblocked = () =>
      reject(new Error('Database upgrade blocked by another open tab. Close other tabs and retry.'));
  });
}

export async function idbGet<T>(storeName: string, key: string): Promise<T | null> {
  const db = await openVaultDatabase();
  try {
    return await new Promise<T | null>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.get(key);
      let result: T | null = null;
      req.onsuccess = () => {
        result = req.result === undefined ? null : (req.result as T);
      };
      req.onerror = () =>
        reject(formatStorageError(req.error, `Failed reading ${storeName}/${key}`));
      tx.oncomplete = () => resolve(result);
      tx.onabort = () =>
        reject(formatStorageError(tx.error, `Read transaction aborted for ${storeName}/${key}`));
      tx.onerror = () =>
        reject(formatStorageError(tx.error, `Read transaction failed for ${storeName}/${key}`));
    });
  } finally {
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}

export async function idbPut<T>(storeName: string, key: string, value: T): Promise<void> {
  const db = await openVaultDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const req = store.put(value, key);
      req.onerror = () =>
        reject(formatStorageError(req.error, `Failed writing ${storeName}/${key}`));
      tx.oncomplete = () => resolve();
      tx.onabort = () =>
        reject(formatStorageError(tx.error, `Write transaction aborted for ${storeName}/${key}`));
      tx.onerror = () =>
        reject(formatStorageError(tx.error, `Write transaction failed for ${storeName}/${key}`));
    });
  } finally {
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}

export async function idbDelete(storeName: string, key: string): Promise<void> {
  const db = await openVaultDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const req = store.delete(key);
      req.onerror = () =>
        reject(formatStorageError(req.error, `Failed deleting ${storeName}/${key}`));
      tx.oncomplete = () => resolve();
      tx.onabort = () =>
        reject(formatStorageError(tx.error, `Delete transaction aborted for ${storeName}/${key}`));
      tx.onerror = () =>
        reject(formatStorageError(tx.error, `Delete transaction failed for ${storeName}/${key}`));
    });
  } finally {
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}

export async function idbPutBatch(
  operations: Array<{ storeName: string; key: string; value: unknown }>
): Promise<void> {
  if (operations.length === 0) return;
  const storeNames = Array.from(new Set(operations.map((o) => o.storeName)));
  const db = await openVaultDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeNames, 'readwrite');
      for (const op of operations) {
        const store = tx.objectStore(op.storeName);
        const req = store.put(op.value, op.key);
        req.onerror = () =>
          reject(formatStorageError(req.error, `Batch write failed on ${op.storeName}/${op.key}`));
      }
      tx.oncomplete = () => resolve();
      tx.onabort = () =>
        reject(formatStorageError(tx.error, 'Batch write transaction aborted'));
      tx.onerror = () =>
        reject(formatStorageError(tx.error, 'Batch write transaction failed'));
    });
  } finally {
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}

export async function idbGetAllKeys(storeName: string): Promise<string[]> {
  const db = await openVaultDatabase();
  try {
    return await new Promise<string[]>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.getAllKeys();
      let keys: string[] = [];
      req.onsuccess = () => {
        keys = Array.isArray(req.result) ? req.result.map((k) => String(k)) : [];
      };
      req.onerror = () =>
        reject(formatStorageError(req.error, `Failed listing keys for ${storeName}`));
      tx.oncomplete = () => resolve(keys);
      tx.onabort = () =>
        reject(formatStorageError(tx.error, `Key list aborted for ${storeName}`));
      tx.onerror = () =>
        reject(formatStorageError(tx.error, `Key list failed for ${storeName}`));
    });
  } finally {
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}

export async function idbClearStore(storeName: string): Promise<void> {
  const db = await openVaultDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);
      const req = store.clear();
      req.onerror = () =>
        reject(formatStorageError(req.error, `Failed clearing store ${storeName}`));
      tx.oncomplete = () => resolve();
      tx.onabort = () =>
        reject(formatStorageError(tx.error, `Clear transaction aborted for ${storeName}`));
      tx.onerror = () =>
        reject(formatStorageError(tx.error, `Clear transaction failed for ${storeName}`));
    });
  } finally {
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}
